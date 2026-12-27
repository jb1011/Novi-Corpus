/**
 * THE ACCOUNT AN OPERATOR NAMES (`resolveAccountArg`, src/cli/accountArg.ts): a value shaped as an
 * address is read as a wallet, the account that holds it now or else the account that ever held
 * it; a value shaped as a new id is read as an id. Anything else, and a wallet or an id no account
 * answers to, is refused in one of three sentences, as every operator command refuses.
 *
 * And the repository every such command resolves with (`accountRepositoryOf`): on a database of an
 * earlier build, which has no accounts tables until the API of this build starts on it, each of
 * those commands is refused with one sentence before anything else is read; and so are the two
 * commands of the World ID exception list that write, after their own table check.
 *
 * Over a real database. Every address is a placeholder; none is anybody's wallet.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type AccountId, newAccountId } from "../../src/accounts/accountId";
import { endAccountSessions, showAccount } from "../../src/cli/account";
import { accountRepositoryOf, resolveAccountArg } from "../../src/cli/accountArg";
import { sendIdentityLink } from "../../src/cli/email";
import {
  correctIdentityName,
  recordIdentity,
  reviewIdentity,
  revokeIdentity,
  showIdentity,
  showIdentitySession,
} from "../../src/cli/identity";
import { decideResidence, exceptResidence } from "../../src/cli/identityResidence";
import { buildCli } from "../../src/cli/index";
import { listScreenings, runScreening } from "../../src/cli/screening";
import { type Config, loadConfig } from "../../src/config/env";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { seedLegacyAccount } from "../helpers/accounts";
import { EARLIER_SHAPES, earlierShapeDb, seedEarlierShape } from "../helpers/earlierShapeDb";

/** A placeholder wallet with letters for the checksum to case. */
const wallet = (n: number): Address =>
  getAddress(`0x${"ab".repeat(18)}${n.toString(16).padStart(4, "0")}`);
const LEGACY = wallet(1);
const W1 = wallet(2);
const W2 = wallet(3);
const NOBODY = wallet(4);
const T = 1_797_000_000_000;

let db: Database.Database;
let accounts: SqliteAccountRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  accounts = new SqliteAccountRepository(db);
});
afterEach(() => db.close());

/** The account a first sign-in of `w` opens: a new-style id. */
function signedIn(w: Address): AccountId {
  const opened = accounts.openForSignIn(w, T);
  if ("refused" in opened) throw new Error("refused");
  return opened.account.accountId;
}

/** The message `fn` throws. */
function thrown(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

/** The address with its hex digits in capitals: a spelling no checksum gives. */
const upper = (a: Address): string => `0x${a.slice(2).toUpperCase()}`;

describe("resolveAccountArg", () => {
  test("an account of before is found by its address in any letter case, and named by its id", () => {
    const id = seedLegacyAccount(db, LEGACY);
    for (const value of [LEGACY, LEGACY.toLowerCase(), upper(LEGACY)])
      expect(resolveAccountArg(accounts, value), value).toBe(id);
    expect(id).toBe(LEGACY);
  });

  test("a new-style account is found by its id and by its wallet in any letter case", () => {
    const id = signedIn(W1);
    expect(id).toMatch(/^acct_[0-9a-f]{32}$/);
    for (const value of [id, W1, W1.toLowerCase(), upper(W1)])
      expect(resolveAccountArg(accounts, value), value).toBe(id);
  });

  test("an account is found by a wallet it no longer holds", () => {
    const id = signedIn(W1);
    // A second key of the account, so the first can be retired.
    db.prepare(
      `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
       VALUES (?, ?, 'key', 'operator', ?)`,
    ).run(id, W2, T + 1);
    expect(accounts.endWallet(id, W1, "retired", T + 2)).toBe(true);
    expect(accounts.findByCurrentWallet(W1)).toBeUndefined();

    expect(resolveAccountArg(accounts, W1)).toBe(id);
    expect(resolveAccountArg(accounts, W1.toLowerCase())).toBe(id);
    expect(resolveAccountArg(accounts, W2)).toBe(id);
  });

  test("a wallet no account holds or held is refused, named in its checksummed spelling", () => {
    signedIn(W1);
    for (const value of [NOBODY, NOBODY.toLowerCase(), upper(NOBODY)])
      expect(
        thrown(() => resolveAccountArg(accounts, value)),
        value,
      ).toBe(`refusing: no account holds the wallet ${NOBODY}`);
  });

  test("an id of the new shape that no account has is refused", () => {
    signedIn(W1);
    const unknown = newAccountId();
    expect(thrown(() => resolveAccountArg(accounts, unknown))).toBe(
      `refusing: no account ${unknown}`,
    );
  });

  test("a value of neither shape is refused, repeated as it was given", () => {
    const id = signedIn(W1);
    for (const value of [
      "guardian-one",
      "0x1234",
      `${W1}0`,
      W1.slice(2),
      id.toUpperCase(),
      id.slice(0, -1),
      ` ${id}`,
      `${W1} `,
      "",
    ])
      expect(
        thrown(() => resolveAccountArg(accounts, value)),
        JSON.stringify(value),
      ).toBe(`refusing: ${value} is neither a wallet address nor an account id`);
  });
});

describe("accountRepositoryOf: a database without the accounts tables", () => {
  const NOT_HERE =
    "refusing: the accounts tables are not here yet: start the API of this build once, then run this again";
  const savedEnv = { ...process.env };
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "account-arg-"));
    process.env.DATA_DIR = dir;
    process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
    process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
    // The email system, with the console sender, so that the link command reaches the account.
    process.env.PUBLIC_APP_URL = "https://app.example";
    process.env.EMAIL_FROM = "Novi Corpus <hello@example.com>";
    process.env.EMAIL_POSTAL_ADDRESS = "1 Placeholder Street, Nowhere";
    for (const name of [
      "ARC_NETWORK",
      "DOOLA_API_KEY",
      "DOOLA_WEBHOOK_SECRET",
      "DOOLA_ENVIRONMENT",
      "EMAIL_PROVIDER",
      "RESEND_API_KEY",
      "RESEND_WEBHOOK_SECRET",
      "SCREENING_ON_SANDBOX",
      "SCREENING_WALLET_PROVIDER",
    ])
      Reflect.deleteProperty(process.env, name);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...savedEnv };
    rmSync(dir, { recursive: true, force: true });
  });

  /** The message a call throws or rejects with. */
  async function refusalOf(fn: () => unknown): Promise<string> {
    try {
      await fn();
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    throw new Error("expected a refusal");
  }

  /** Every command that resolves an account, as its function is called, on `db`. */
  const commands = (
    db: Database.Database,
    cfg: Config,
    value: string,
  ): [string, () => unknown][] => {
    const decision = {
      operator: "operator-one",
      expectLatest: "1",
      reasonCode: "other",
      reason: "a reason",
      yes: true,
    };
    return [
      ["account:show", () => showAccount(db, cfg, value)],
      ["account:sessions-end", () => endAccountSessions(db, value, { reason: "a reason" })],
      [
        "email:send-link",
        () =>
          sendIdentityLink(db, cfg, value, {
            url: "https://verify.example/session",
            to: "guardian@example.com",
            operator: "operator-one",
          }),
      ],
      [
        "identity:record",
        () =>
          recordIdentity(db, cfg, value, {
            provider: "manual",
            providerRef: "ref-1",
            result: "verified",
            operator: "operator-one",
            expectLatest: "none",
          }),
      ],
      ["identity:accept", () => reviewIdentity(db, cfg, "accept", value, decision)],
      ["identity:revoke", () => revokeIdentity(db, cfg, value, decision)],
      ["identity:correct-name", () => correctIdentityName(db, cfg, value, decision)],
      ["identity:show", () => showIdentity(db, cfg, value)],
      ["identity:session", () => showIdentitySession(db, cfg, value)],
      ["identity:residence-accept", () => decideResidence(db, cfg, "accepted", value, {})],
      ["identity:residence-exception", () => exceptResidence(db, cfg, "granted", value, {})],
      ["screening:list --tenant", () => listScreenings(db, cfg, { tenant: value })],
      ["screening:run", () => runScreening(db, cfg, { tenant: value, operator: "operator-one" })],
    ];
  };

  test.each(EARLIER_SHAPES)(
    "on the shape of %s, each of the thirteen commands is refused with the one sentence, by a wallet or by an id",
    async (shape) => {
      const db = earlierShapeDb(shape);
      try {
        const cfg = loadConfig();
        for (const value of [W1, newAccountId()]) {
          const all = commands(db, cfg, value);
          expect(all).toHaveLength(13);
          for (const [name, call] of all)
            expect(await refusalOf(call), `${name} ${value}`).toBe(NOT_HERE);
        }
        // Nothing was made: the commands never migrate.
        expect(
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE name IN ('accounts', 'account_wallets', 'auth_sessions')",
            )
            .all(),
        ).toEqual([]);
      } finally {
        db.close();
      }
    },
  );

  test("through the CLI, on the data directory's file of an earlier shape, as the operator types it", async () => {
    const earlier = earlierShapeDb(EARLIER_SHAPES[0]);
    writeFileSync(join(dir, "legalbody.db"), earlier.serialize());
    earlier.close();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const noChain = () => {
      throw new Error("this command must not build a chain context");
    };
    for (const args of [
      ["account:show", W1],
      ["account:sessions-end", W1, "--reason", "a reason", "--yes"],
      ["screening:list", "--tenant", W1],
      ["identity:show", W1],
    ])
      expect(
        await refusalOf(() => buildCli(noChain).parseAsync(["node", "cli", ...args])),
        args.join(" "),
      ).toBe(NOT_HERE);
  });

  test("world-exception:add and world-exception:remove, on the data directory's file of the seeded shape at fd12acea, are refused with the one sentence, with and without --yes, and the file keeps its bytes", async () => {
    const path = join(dir, "legalbody.db");
    const earlier = earlierShapeDb("fd12acea");
    const seeded = seedEarlierShape(earlier);
    writeFileSync(path, earlier.serialize());
    earlier.close();
    // As the API leaves its file: in WAL mode, so that the commands' own open writes nothing.
    openDatabase(path).close();
    const bytes = readFileSync(path);
    // World ID configured, so that an add reaches the accounts.
    process.env.WORLD_APP_ID = "app_test";
    process.env.WORLD_RP_ID = "rp_test";
    process.env.WORLD_RP_SIGNING_KEY = `0x${"1".repeat(64)}`;
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const noChain = () => {
      throw new Error("this command must not build a chain context");
    };
    // E is on the shape's exception list; NOBODY is on no list.
    const listed = seeded.wallets.E.session;
    for (const yes of [[], ["--yes"]]) {
      for (const args of [
        ["world-exception:add", NOBODY, "--label", "entry-x", "--reason", "a reason"],
        ["world-exception:add", listed, "--label", "entry-x", "--reason", "a reason"],
        ["world-exception:remove", listed, "--reason", "a reason"],
        ["world-exception:remove", NOBODY, "--reason", "a reason"],
      ])
        expect(
          await refusalOf(() =>
            buildCli(noChain).parseAsync([
              "node",
              "cli",
              ...args,
              "--operator",
              "operator-one",
              ...yes,
            ]),
          ),
          [...args, ...yes].join(" "),
        ).toBe(NOT_HERE);
    }
    expect(lines).toEqual([]);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });

  test("the repository is built where the three tables are, and refused where one is missing", () => {
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      expect(accountRepositoryOf(db)).toBeInstanceOf(SqliteAccountRepository);
      db.exec("DROP TABLE auth_sessions");
      expect(thrown(() => accountRepositoryOf(db))).toBe(NOT_HERE);
    } finally {
      db.close();
    }
  });
});
