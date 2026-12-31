/**
 * The operator's commands over one account: `account:show`, what the account is, the wallets it
 * holds and held with each one's screening, its open sessions and how many rows each table keeps
 * under it; and `account:sessions-end`, which ends every open session of the account, with one ops
 * line. Both name the account by its id or by a wallet it holds or held.
 *
 * `account:show` is read on the seeded shape of an earlier build, migrated (the backfill gives A its
 * account and its one wallet), through the exported function; the rest runs through `buildCli`
 * over a temporary data directory, as the operator types it.
 *
 * Every address is a placeholder or one of anvil's published test accounts, never a real wallet.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { ACCOUNT_TABLES } from "../../src/accounts/accountTables";
import { showAccount } from "../../src/cli/account";
import { buildCli } from "../../src/cli/index";
import { osUser } from "../../src/cli/operator";
import { type Config, loadConfig } from "../../src/config/env";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import { SqliteSessionStore } from "../../src/persistence/sessionStore";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, ANVIL_ACCOUNT_3 } from "../helpers/customerCompanyFixtures";
import {
  SEED_MS,
  type SeededShape,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

const DAY = 86_400_000;
/** A and B sign in; W2 is a second key of A's, and NOBODY holds no account. */
const A = ANVIL_ACCOUNT_2.address;
const B = ANVIL_ACCOUNT_3.address;
const W2 = getAddress("0x00000000000000000000000000000000000ab0c2");
const NOBODY = getAddress("0x00000000000000000000000000000000000ab0c9");
const REASON = "the founder reported a lost laptop";

let dir: string;
let db: Database.Database;
/** Every line written to standard output, the commands' and the ops lines alike. */
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "account-commands-"));
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  for (const name of [
    "ARC_NETWORK",
    "DOOLA_API_KEY",
    "DOOLA_WEBHOOK_SECRET",
    "DOOLA_ENVIRONMENT",
    "SCREENING_ON_SANDBOX",
    "SCREENING_WALLET_PROVIDER",
    "SCREENING_NAME_RECHECK_DAYS",
    "SCREENING_WALLET_RECHECK_DAYS",
  ])
    Reflect.deleteProperty(process.env, name);
  db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env = { ...savedEnv };
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const config = (): Config => loadConfig();

const isOpsLine = (line: string): boolean => {
  try {
    const parsed = JSON.parse(line) as unknown;
    return typeof parsed === "object" && parsed !== null && "opslog" in parsed;
  } catch {
    return false;
  }
};

const noChain = () => {
  throw new Error("this command must not build a chain context");
};

interface Run {
  output: Record<string, unknown>;
  ops: Record<string, unknown>[];
}

async function run(args: string[]): Promise<Run> {
  const from = printed.length;
  await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  const lines = printed.slice(from);
  const outputs = lines.filter((line) => !isOpsLine(line));
  expect(outputs).toHaveLength(1);
  return {
    output: JSON.parse(outputs[0] as string) as Record<string, unknown>,
    ops: lines.filter(isOpsLine).map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

async function refusal(args: string[]): Promise<string> {
  try {
    await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error(`expected ${args[0]} to be refused`);
}

/** A second key of the account, written as an operator would add it. */
function addKey(accountId: AccountId, wallet: Address, atMs: number): void {
  db.prepare(
    `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
     VALUES (?, ?, 'operator', ?)`,
  ).run(accountId, wallet, atMs);
}

/** A wallet verdict of the account, on the sandbox, now unless told. */
function walletVerdict(accountId: AccountId, wallet: Address, result: "clear" | "hit") {
  return new SqliteScreeningRepository(db).appendScreened({
    tenantId: accountId,
    kind: "wallet",
    key: wallet,
    moment: "door",
    provider: "sandbox",
    providerScope: null,
    result,
    matches: result === "hit" ? [{ id: "example-entry-1", score: 0.9 }] : [],
    partial: false,
    environment: "sandbox",
    at: Date.now(),
  });
}

// ── account:show ─────────────────────────────────────────────────────────────────────────────

describe("account:show on the seeded shape of an earlier build, migrated", () => {
  let seeded: SeededShape;
  let earlier: Database.Database;

  beforeEach(() => {
    earlier = earlierShapeDb("6470356c");
    seeded = seedEarlierShape(earlier);
    migrate(earlier);
  });
  afterEach(() => earlier.close());

  /** What the command prints, read a day after the seed's clock. */
  function shown(value: string): Record<string, unknown> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SEED_MS + DAY);
    try {
      return showAccount(earlier, config(), value);
    } finally {
      vi.useRealTimers();
    }
  }

  test("A's one wallet, its screening, no open session, and a count for each table A has rows in", () => {
    const { A: seedA } = seeded.accounts;
    const out = shown(seedA.session);

    expect(out).toEqual({
      accountId: seedA.session,
      origin: "backfill",
      createdAt: SEED_MS,
      closedAt: null,
      wallets: [
        {
          wallet: seedA.session,
          provenBy: "backfill",
          startedAt: SEED_MS,
          endedAt: null,
          endReason: null,
          // The seed's clear verdict of A's wallet, a day old.
          screening: "clear",
        },
      ],
      openSessions: 0,
      rows: {
        "entities.owner_tenant_id": 4,
        "companies.tenant_id": 4,
        "legal_bodies.tenant_id": 3,
        "company_declarations.tenant_id": 1,
        "guardian_identity_checks.tenant_id": 1,
        "formation_parties.tenant_id": 3,
        "jobs.owner_tenant_id": 4,
        "guardian_verifications.tenant_id": 1,
        "grant_presence_checks.tenant_id": 1,
        "api_keys.owner_tenant": 1,
        "passkeys.owner_tenant": 1,
        "link_codes.owner_tenant": 1,
        "tenant_first_seen.account_id": 1,
        "guardian_emails.tenant_id": 1,
        "guardian_residence_declarations.tenant_id": 1,
        "screenings.tenant_id": 2,
      },
    });
    // The same account by its id in lower case is read as a wallet, and is the same account.
    expect(shown(seedA.lower)).toEqual(out);
  });

  test("the counts of A, B, C and E add up to the rows the seed wrote in every account table", () => {
    const { A: seedA, B: seedB, C: seedC } = seeded.accounts;
    const accountTables = new Set(ACCOUNT_TABLES.map((e) => e.table));
    const totals: Record<string, number> = {};
    for (const who of [seedA, seedB, seedC, seeded.wallets.E]) {
      const { rows } = shown(who.session) as { rows: Record<string, number> };
      for (const [column, n] of Object.entries(rows)) {
        expect(n, column).toBeGreaterThan(0);
        const table = column.split(".")[0] as string;
        totals[table] = (totals[table] ?? 0) + n;
      }
    }
    const written = Object.fromEntries(
      Object.entries(seeded.rows).filter(([table]) => accountTables.has(table)),
    );
    expect(totals).toEqual(written);
  });

  test("on a database the API of this build has not started on: the tables it does not have are skipped and named, with what to do, and the rest is as before", () => {
    const { A: seedA } = seeded.accounts;
    const whole = shown(seedA.session);
    const missing = [
      "access_invites",
      "founder_sign_ins",
      "reserved_owner_wallets",
      "recovery_kits",
      "guardian_accounts",
    ];
    earlier.pragma("foreign_keys = OFF");
    for (const table of missing) earlier.exec(`DROP TABLE ${table}`);
    expect(shown(seedA.session)).toEqual({
      ...whole,
      tablesNotHere: missing,
      next: "start the API of this build once, then run this again",
    });
  });

  test("an account with no screening of its wallet says none", () => {
    const { B: seedB } = seeded.accounts;
    const out = shown(seedB.session) as { wallets: { screening: string }[] };
    expect(out.wallets).toHaveLength(1);
    expect(out.wallets[0]?.screening).toBe("none");
  });

  test("it prints no name, no email and no key", () => {
    const text = JSON.stringify(shown(seeded.accounts.A.session)).toLowerCase();
    expect(text).not.toContain("@example.com");
    expect(text).not.toContain("seed customer");
    expect(text).not.toContain("seed declarant");
    expect(text).not.toContain(seeded.apiKeys.A.key.toLowerCase());
    expect(text).not.toContain(seeded.linkCodes.A.toLowerCase());
  });
});

describe("account:show on a new-style account", () => {
  test("by its id and by each wallet it holds or held: the same object, every wallet with its screening, the open sessions only", async () => {
    const deps = sessionDepsOf(db);
    const first = await signInAs(deps, { address: A });
    await signInAs(deps, { address: A });
    const { accountId } = first;
    expect(accountId).toMatch(/^acct_[0-9a-f]{32}$/);
    const now = Date.now();
    addKey(accountId, W2, now);
    // A's first wallet retired: the account keeps W2.
    expect(new SqliteAccountRepository(db).endWallet(accountId, A, "retired", now + 1)).toBe(true);
    // A third session, ended: not open.
    const sessions = new SqliteSessionStore(db);
    const nowSec = Math.floor(now / 1000);
    const ended = sessions.open({
      accountId,
      wallet: W2,
      issuedAt: nowSec,
      expiresAt: nowSec + 3600,
    });
    sessions.end(ended.sessionId, "signed_out", nowSec + 1);
    // A fourth, expired: not open either.
    sessions.open({ accountId, wallet: W2, issuedAt: nowSec - 7200, expiresAt: nowSec - 3600 });
    walletVerdict(accountId, A, "clear");
    walletVerdict(accountId, W2, "hit");

    const byId = await run(["account:show", accountId]);
    expect(byId.ops).toEqual([]);
    expect(byId.output).toEqual({
      accountId,
      origin: "sign_in",
      createdAt: expect.any(Number),
      closedAt: null,
      wallets: [
        {
          wallet: A,
          provenBy: "sign_in",
          startedAt: expect.any(Number),
          endedAt: now + 1,
          endReason: "retired",
          screening: "clear",
        },
        {
          wallet: W2,
          provenBy: "operator",
          startedAt: now,
          endedAt: null,
          endReason: null,
          // An undecided hit holds the wallet.
          screening: "under_review",
        },
      ],
      openSessions: 2,
      rows: { "screenings.tenant_id": 2 },
    });
    for (const value of [A, A.toLowerCase(), W2])
      expect((await run(["account:show", value])).output, value).toEqual(byId.output);
    // Never a session id or a token.
    const text = JSON.stringify(byId.output);
    expect(text).not.toContain(ended.sessionId);
    expect(text).not.toContain(first.token);
  });

  test("an account closed by plain SQL shows when it was closed, right after when it was opened, and its wallet ended as account_closed", async () => {
    const { accountId } = await signInAs(sessionDepsOf(db), { address: A });
    const open = (await run(["account:show", accountId])).output;
    expect(open.closedAt).toBeNull();
    const closedAt = (open.createdAt as number) + 1;
    db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(closedAt, accountId);

    const { output } = await run(["account:show", A]);
    expect(Object.keys(output).slice(0, 4)).toEqual([
      "accountId",
      "origin",
      "createdAt",
      "closedAt",
    ]);
    expect(output).toMatchObject({
      accountId,
      closedAt,
      wallets: [{ wallet: A, endedAt: closedAt, endReason: "account_closed" }],
    });
  });

  /** A clear verdict of `wallet` under the account, on `environment`, at `at`. */
  const clearOn = (
    accountId: AccountId,
    wallet: Address,
    environment: "sandbox" | "production",
    at: number,
  ) =>
    new SqliteScreeningRepository(db).appendScreened({
      tenantId: accountId,
      kind: "wallet",
      key: wallet,
      moment: "door",
      provider: environment === "sandbox" ? "sandbox" : "opensanctions",
      providerScope: null,
      result: "clear",
      matches: [],
      partial: false,
      environment,
      at,
    });
  const DAY_MS = 86_400_000;

  test("a clear verdict older than the wallets' max age reads pending, as the doors read it", async () => {
    const { accountId } = await signInAs(sessionDepsOf(db), { address: A });
    // This deployment's wallets: a re-check a day, and six days of grace.
    clearOn(accountId, A, "sandbox", Date.now() - 8 * DAY_MS);
    const { output } = await run(["account:show", accountId]);
    expect(output.wallets).toEqual([expect.objectContaining({ wallet: A, screening: "pending" })]);
  });

  test("a wallet screened on the other environment only says none: nothing was written for it on this one", async () => {
    const { accountId } = await signInAs(sessionDepsOf(db), { address: A });
    clearOn(accountId, A, "production", Date.now());
    const { output } = await run(["account:show", accountId]);
    expect(output.wallets).toEqual([expect.objectContaining({ wallet: A, screening: "none" })]);
  });

  test("on a deployment whose wallet provider is the paid one, it reads the state without building or calling any screener", async () => {
    const { accountId } = await signInAs(sessionDepsOf(db), { address: A });
    clearOn(accountId, A, "production", Date.now());
    // A production deployment naming the paid wallet provider, with no names' key: the wiring
    // would refuse to build its screeners; the read needs none.
    const cfg: Config = {
      ...config(),
      arcNetwork: "mainnet",
      screening: undefined,
      doorScreening: {
        walletProvider: "trm",
        nameRecheckDays: 30,
        walletRecheckDays: 1,
        onSandbox: false,
      },
    };
    const fetched = vi.spyOn(globalThis, "fetch");
    const out = showAccount(db, cfg, accountId) as { wallets: { screening: string }[] };
    expect(out.wallets.map((w) => w.screening)).toEqual(["clear"]);
    expect(fetched).not.toHaveBeenCalled();
  });

  test("an identity link names the account in its subject and is counted; an email of another kind with the same subject is not", async () => {
    const { accountId } = await signInAs(sessionDepsOf(db), { address: A });
    const email = db.prepare(
      `INSERT INTO email_outbox (email_id, kind, subject_ref, idempotency_key, to_address, subject,
         text, html, status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, 'x@example.com', 's', 't', 'h', 'pending', 0, ?, ?)`,
    );
    const now = Date.now();
    email.run("em-link", "identity_link", accountId, "identity_link:one", now, now);
    email.run("em-invite", "invite_code", accountId, "invite_code:one", now, now);

    const { output } = await run(["account:show", accountId]);
    expect(output.rows).toMatchObject({ "email_outbox.subject_ref": 1 });
  });

  test("a wallet no account holds is refused with the resolver's sentence", async () => {
    expect(await refusal(["account:show", NOBODY])).toBe(
      `refusing: no account holds the wallet ${NOBODY}`,
    );
    expect(await refusal(["account:show", "not-an-account"])).toBe(
      "refusing: not-an-account is neither a wallet address nor an account id",
    );
  });
});

// ── account:sessions-end ─────────────────────────────────────────────────────────────────────

describe("account:sessions-end", () => {
  /** A signed in twice, B once: the open sessions of each account. */
  async function signedIn(): Promise<{ a: AccountId; b: AccountId; tokens: string[] }> {
    const deps = sessionDepsOf(db);
    const one = await signInAs(deps, { address: A });
    const two = await signInAs(deps, { address: A });
    const other = await signInAs(deps, { address: B });
    expect(two.accountId).toBe(one.accountId);
    return { a: one.accountId, b: other.accountId, tokens: [one.token, two.token, other.token] };
  }

  const openOf = (accountId: AccountId) =>
    db
      .prepare(
        "SELECT session_id FROM auth_sessions WHERE account_id = ? AND ended_at IS NULL ORDER BY session_id",
      )
      .pluck()
      .all(accountId) as string[];

  test("without --yes it prints the number and ends nothing, with no ops line", async () => {
    const { a, b } = await signedIn();
    const { output, ops } = await run(["account:sessions-end", A, "--reason", REASON]);

    expect(output).toEqual({
      ended: false,
      accountId: a,
      openSessions: 2,
      next: "nothing was written: run the same command with --yes to end them",
    });
    expect(ops).toEqual([]);
    expect(openOf(a)).toHaveLength(2);
    expect(openOf(b)).toHaveLength(1);
  });

  test("with --yes it ends A's two sessions and not B's, and writes one line with the account, the number, the reason and the OS user", async () => {
    const { a, b, tokens } = await signedIn();
    const sessionIds = openOf(a);
    const { output, ops } = await run(["account:sessions-end", a, "--reason", REASON, "--yes"]);

    expect(output).toEqual({ ended: true, accountId: a, sessionsEnded: 2 });
    expect(openOf(a)).toEqual([]);
    expect(openOf(b)).toHaveLength(1);
    for (const sid of sessionIds)
      expect(new SqliteSessionStore(db).find(sid)).toMatchObject({ endReason: "operator" });
    expect(ops).toHaveLength(1);
    const [line] = ops;
    expect(Object.keys(line ?? {}).sort()).toEqual(
      ["accountId", "at", "ended", "opslog", "osUser", "reason"].sort(),
    );
    expect(line).toMatchObject({
      opslog: "account_sessions_ended",
      accountId: a,
      ended: 2,
      reason: REASON,
      osUser: osUser(),
    });
    // Never a session id or a token, in the output or the line.
    const text = JSON.stringify([output, ops]);
    for (const secret of [...sessionIds, ...tokens]) expect(text).not.toContain(secret);

    // Run again: nothing is open, the line says 0.
    const again = await run(["account:sessions-end", A, "--reason", REASON, "--yes"]);
    expect(again.output).toEqual({ ended: true, accountId: a, sessionsEnded: 0 });
    expect(again.ops).toMatchObject([{ opslog: "account_sessions_ended", ended: 0 }]);
  });

  test("a reason is held to the operator commands' rule, then refused when blank, with --yes or without, and nothing is ended", async () => {
    const { a } = await signedIn();
    for (const [reason, sentence] of [
      ["", "--reason must not be empty"],
      ["x".repeat(301), "--reason must be at most 300 characters"],
      ["\t  ", "--reason must not hold a control, format or other invisible character"],
      ["wallet\u200blost", "--reason must not hold a control, format or other invisible character"],
      [" ", "--reason must not be blank"],
      ["   ", "--reason must not be blank"],
    ] as const)
      for (const yes of [[], ["--yes"]])
        expect(
          await refusal(["account:sessions-end", A, "--reason", reason, ...yes]),
          JSON.stringify([reason, yes]),
        ).toBe(`refusing: ${sentence}`);
    expect(openOf(a)).toHaveLength(2);
    expect(printed.filter(isOpsLine)).toEqual([]);
  });

  test("a wallet no account holds is refused with the resolver's sentence, and nothing is ended", async () => {
    const { a } = await signedIn();
    expect(await refusal(["account:sessions-end", NOBODY, "--reason", REASON, "--yes"])).toBe(
      `refusing: no account holds the wallet ${NOBODY}`,
    );
    expect(openOf(a)).toHaveLength(2);
    expect(printed.filter(isOpsLine)).toEqual([]);
  });
});
