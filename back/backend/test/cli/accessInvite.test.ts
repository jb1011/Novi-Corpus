/**
 * `access:invite`: the operator's command that makes an invitation to sign up with Face ID. The
 * code is shown once, on the terminal; the database and the ops line never hold it.
 *
 * As `accessCommands.test.ts`: a temporary data directory, migrated, and the rows read through the
 * test's own connection.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { inviteAccess } from "../../src/cli/access";
import { buildCli } from "../../src/cli/index";
import { osUser } from "../../src/cli/operator";
import { addWorldException } from "../../src/cli/worldException";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { founderHarness } from "../helpers/founderFakes";

const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const ON = { accessList: { required: true } };

let dir: string;
let db: Database.Database;
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "access-invite-"));
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  for (const name of ["ARC_NETWORK", "ACCESS_LIST_REQUIRED", "DOOLA_API_KEY", "OPERATOR_NAME"])
    Reflect.deleteProperty(process.env, name);
  db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...savedEnv };
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const rows = () => db.prepare("SELECT * FROM access_invites").all() as Record<string, unknown>[];
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const run = (yes = true, label = "pilot-a", operator = "op-a") =>
  inviteAccess(db, ON, { label, operator, yes }, () => T0);

describe("access:invite", () => {
  test("without --yes prints what it would write and writes nothing", () => {
    expect(run(false)).toEqual({
      written: false,
      wouldInvite: { label: "pilot-a" },
      note: "nothing was written: run the same command with --yes to make this invitation",
      required: true,
    });
    expect(rows()).toEqual([]);
    expect(printed).toEqual([]);
  });

  test("prints a code of 20 characters once, and keeps its hash only", () => {
    const out = run();
    expect(out).toEqual({
      written: true,
      code: expect.stringMatching(/^[a-z2-9]{20}$/),
      label: "pilot-a",
      createdAt: "2026-12-07T10:00:00.000Z",
      operator: "op-a",
      note: expect.stringMatching(/not kept/),
      required: true,
    });
    const code = out.code as string;
    expect(rows()).toEqual([
      {
        code_hash: sha256(code),
        label: "pilot-a",
        created_by: "op-a",
        created_os_user: osUser(),
        created_at: T0,
        used_at: null,
        account_id: null,
      },
    ]);
    // One ops line, with neither the code, its hash nor the label.
    expect(printed.map((line) => JSON.parse(line))).toEqual([
      {
        opslog: "access_invite_created",
        at: expect.any(String),
        operator: "op-a",
        osUser: osUser(),
      },
    ]);
    const other = run().code;
    expect(other).not.toBe(code);
  });

  test("the label and the operator keep the access list's rules", () => {
    expect(() => run(true, "Marie Dupont")).toThrow(/^refusing: --label must match/);
    expect(() => run(true, "pilot-a", "Op A")).toThrow(/^refusing: --operator must match/);
    expect(rows()).toEqual([]);
  });

  test("says so on a database this build has not started on", () => {
    const old = openDatabase(":memory:");
    expect(() => inviteAccess(old, ON, { label: "pilot-a", operator: "op-a", yes: true })).toThrow(
      "refusing: the invitations table is not here yet: start the API of this build once, then run this again",
    );
    old.close();
  });

  test("runs through the command line: the code is in the one JSON object printed", async () => {
    await buildCli().parseAsync(
      ["access:invite", "--label", "pilot-a", "--operator", "op-a", "--yes"],
      { from: "user" },
    );
    const out = JSON.parse(printed.at(-1) as string) as { code: string };
    expect(rows()).toEqual([expect.objectContaining({ code_hash: sha256(out.code) })]);
    expect(printed.filter((line) => line.includes(out.code))).toHaveLength(1);
  });

  test("the code opens the challenge door", async () => {
    const h = founderHarness();
    try {
      const { code } = inviteAccess(h.db, ON, { label: "pilot-a", operator: "op-a", yes: true });
      expect((await h.askChallenge(code as string)).status).toBe(200);
      expect((await h.askChallenge(` ${code}\n`)).status).toBe(200);
    } finally {
      h.close();
    }
  });
});

describe("the command that opens an account for a wallet", () => {
  const CFG = {
    accessList: { required: false },
    arcNetwork: "testnet",
    world: { action: "novi-guardian", environment: "staging" },
  } as never;
  const except = (database: Database.Database, address: string, yes: boolean, cfg = CFG) =>
    addWorldException(database, cfg, address, {
      label: "pilot-a",
      reason: "known",
      operator: "op-a",
      yes,
    });

  test("refuses an owner wallet, with or without --yes, and opens nothing", async () => {
    const h = founderHarness();
    try {
      const { org } = await h.signUp();
      for (const yes of [false, true])
        expect(() => except(h.db, org.keys[1]!.address, yes)).toThrow(
          `refusing: ${org.keys[1]!.address} is not a sign-in wallet: it is an owner wallet kept for a company`,
        );
      expect(h.count("accounts")).toBe(1);
      expect(h.count("world_id_exceptions")).toBe(0);
      // The founder's own sign-in wallet is one.
      expect(except(h.db, org.keys[0]!.address, true)).toMatchObject({ written: true });
    } finally {
      h.close();
    }
  });

  test("refuses the platform's own addresses and an agent's wallet", () => {
    const registry = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
    const cfg = { ...(CFG as object), identityRegistry: registry } as never;
    expect(() => except(db, registry, true, cfg)).toThrow(/is not a sign-in wallet/);
    db.pragma("foreign_keys = OFF");
    const agent = "0x00000000000000000000000000000000000abc01";
    db.prepare(
      `INSERT INTO entities (idempotency_key, name, status, manager, guardian, operator,
         amendment_delay, ein, formation_date)
       VALUES ('e', 'Example', 'translating', ?, ?, ?, '0', '', 0)`,
    ).run(registry, registry, agent);
    expect(() => except(db, agent, true)).toThrow(/is not a sign-in wallet/);
    expect(new SqliteAccountRepository(db).findByWalletEver(agent)).toBeUndefined();
  });

  test("takes a wallet with no role, and one an account holds", () => {
    const wallet = "0xacce550000000000000000000000000000a0001a";
    expect(except(db, wallet, true)).toMatchObject({ written: true });
  });
});
