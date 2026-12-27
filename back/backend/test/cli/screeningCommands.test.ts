/**
 * The operator's commands over the checks of names and wallets: `screening:list`, `screening:show`,
 * `screening:clear`, `screening:confirm` and `screening:run`.
 *
 * Each command opens the database through the configuration, so every test works in a temporary
 * data directory and writes its rows through its own connection over the same file. With
 * ARC_NETWORK unset the deployment is a sandbox; `SCREENING_ON_SANDBOX=true` gives it the test
 * screeners, which call nobody. The exported functions are called with that configuration, and
 * `screening:run` with screeners of the test's own where it counts their calls.
 *
 * The tenant is one of anvil's published test accounts, every other address a placeholder, every
 * name and entry id an invention.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newAccountId } from "../../src/accounts/accountId";
import { buildCli } from "../../src/cli/index";
import { osUser } from "../../src/cli/operator";
import {
  CLEAR_REASON_CODES,
  CONFIRM_REASON_CODES,
  decideScreening,
  listScreenings,
  runScreening,
  showScreening,
} from "../../src/cli/screening";
import { type Config, loadConfig } from "../../src/config/env";
import { parsePiiKey } from "../../src/formation/pii";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import {
  type NewScreened,
  SqliteScreeningRepository,
} from "../../src/persistence/screeningRepository";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import { sealCheckedName } from "../../src/screening/sealedName";
import { subjectKey } from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { seedLegacyAccount } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  FORMATION_PROVIDER,
  TEST_PII_RING,
  recordIdentity,
} from "../helpers/customerCompanyFixtures";
import {
  type LegalBodyStores,
  customerCompany,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";

const DAY = 24 * 60 * 60 * 1000;
/** The Guardian: anvil's published account #2, stored checksummed in the source tables. */
const T = ANVIL_ACCOUNT_2.address;
const OTHER = ANVIL_ACCOUNT_3.address;
/** A placeholder wallet, and one the sandbox's test screener holds (it ends in 0000dead). */
const WALLET = getAddress("0x00000000000000000000000000000000000c0de1");
const HELD_WALLET = getAddress("0x0000000000000000000000000000000c0000dead");
const COMPANY_NAME = "Example Holdings LLC";
const SCOPE = "default/logic-v2/0.8";

let dir: string;
let db: Database.Database;
let repo: SqliteScreeningRepository;
let s: LegalBodyStores;
/** Every line written to standard output, the commands' and the ops lines alike. */
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "screening-commands-"));
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  for (const name of [
    "ARC_NETWORK",
    "DOOLA_API_KEY",
    "DOOLA_WEBHOOK_SECRET",
    "DOOLA_ENVIRONMENT",
    "OPERATOR_NAME",
    "SCREENING_WALLET_PROVIDER",
    "TRM_API_KEY",
    "SCREENING_NAME_RECHECK_DAYS",
    "SCREENING_WALLET_RECHECK_DAYS",
    // No PII key unless a test hands one: the box of `config()` cannot open a sealed name.
    "FORMATION_PII_KEY",
    "FORMATION_PII_KEY_PREVIOUS",
  ])
    Reflect.deleteProperty(process.env, name);
  // The test screeners, which call nobody: the sandbox's switch.
  process.env.SCREENING_ON_SANDBOX = "true";
  db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  repo = new SqliteScreeningRepository(db);
  s = openLegalBodyStores(db);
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

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────

const config = (): Config => loadConfig();
/** The same box, holding the PII key the names are sealed under. */
const withKey = (): Config => ({ ...config(), pii: TEST_PII_RING });

const isOpsLine = (line: string): boolean => {
  try {
    const parsed = JSON.parse(line) as unknown;
    return typeof parsed === "object" && parsed !== null && "opslog" in parsed;
  } catch {
    return false;
  }
};

/** The ops lines written since `from`, parsed. */
const opsSince = (from: number): Record<string, unknown>[] =>
  printed
    .slice(from)
    .filter(isOpsLine)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const nameKey = (name: string): string => subjectKey({ kind: "company_name", name });

/** A verdict of the account T, a possible match on WALLET at a door unless told otherwise. */
function screened(over: Partial<NewScreened> = {}) {
  return repo.appendScreened({
    tenantId: T,
    kind: "wallet",
    key: WALLET,
    moment: "door",
    provider: "opensanctions",
    providerScope: SCOPE,
    result: "hit",
    matches: [{ id: "NK-example-1", score: 0.91 }],
    partial: false,
    environment: "sandbox",
    at: Date.now(),
    ...over,
  });
}

/** A wallet no account holds or held. */
const NO_ACCOUNT = getAddress("0x00000000000000000000000000000000000c0de9");

/** The new-style account the first sign-in of `wallet` opens. */
function newStyleAccount(wallet: string): string {
  const opened = new SqliteAccountRepository(db).openForSignIn(getAddress(wallet), Date.now());
  if ("refused" in opened) throw new Error(`${wallet} no longer signs in`);
  return opened.account.accountId;
}

/** A company name no company of the account holds: the door refused the act before storing it. */
const UNHELD = "Northwind Example Trading LLC";

/** A possible match on a company name, with the name it checked sealed as a door seals it. */
const sealedHit = (name: string, over: Partial<NewScreened> = {}) =>
  screened({
    kind: "company_name",
    key: nameKey(name),
    sealedName: sealCheckedName(TEST_PII_RING, T, { kind: "company_name", name }),
    ...over,
  });

const CLEAR_OPTS = {
  reasonCode: "not_the_listed_party",
  reason: "another country and another date of birth",
  operator: "martin",
};
const CONFIRM_OPTS = {
  reasonCode: "listed_party",
  reason: "same entry, same dates",
  operator: "martin",
};

/** Screeners that count their calls and answer clear. */
function countingScreening(): ScreeningDeps & { calls: () => number } {
  let calls = 0;
  const clear: MatchOutcome = { verdict: "clear", matches: [], partial: false };
  return {
    repo,
    names: {
      provider: "sandbox",
      scope: null,
      screenName: async () => {
        calls += 1;
        return clear;
      },
    },
    wallets: {
      provider: "sandbox",
      scope: null,
      screenWallet: async () => {
        calls += 1;
        return clear;
      },
    },
    environment: "sandbox",
    enforce: true,
    recheckMs: { name: 30 * DAY, wallet: DAY },
    maxAgeMs: { name: 36 * DAY, wallet: 7 * DAY },
    calls: () => calls,
  };
}

const noChain = () => {
  throw new Error("this command must not build a chain context");
};

async function cli(args: string[]): Promise<Record<string, unknown>> {
  const from = printed.length;
  await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  const outputs = printed.slice(from).filter((line) => !isOpsLine(line));
  expect(outputs).toHaveLength(1);
  return JSON.parse(outputs[0] as string) as Record<string, unknown>;
}

async function cliRefusal(args: string[]): Promise<string> {
  try {
    await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error(`expected ${args[0]} to be refused`);
}

// ── screening:list ────────────────────────────────────────────────────────────────────────────

describe("screening:list", () => {
  test("the list prints ids, kinds and states, never an address or a name", () => {
    customerCompany(s, T, { companyName: COMPANY_NAME });
    screened({ result: "clear", matches: [] });
    const hit = screened({ kind: "company_name", key: nameKey(COMPANY_NAME) });
    decideScreening(db, config(), "cleared", hit.screeningId, { ...CLEAR_OPTS, yes: true });

    const out = listScreenings(db, config(), {});

    expect(out.screenings).toHaveLength(3);
    for (const row of out.screenings)
      expect(Object.keys(row).sort()).toEqual(
        [
          "act",
          "at",
          "carried",
          "decides",
          "decision",
          "kind",
          "moment",
          "partial",
          "result",
          "screeningId",
        ].sort(),
      );
    // Newest first: the decision, the hit it decided, the clear verdict.
    expect(out.screenings[0]).toMatchObject({
      act: "decided",
      result: "cleared",
      decides: hit.screeningId,
    });
    expect(out.screenings[1]).toMatchObject({
      screeningId: hit.screeningId,
      act: "screened",
      kind: "company_name",
      moment: "door",
      result: "hit",
      partial: false,
      decision: "cleared",
      carried: null,
    });
    const text = JSON.stringify(out).toLowerCase();
    expect(text).not.toContain(WALLET.toLowerCase());
    expect(text).not.toContain(T.toLowerCase());
    expect(text).not.toContain("example holdings");
    expect(text).not.toContain(nameKey(COMPANY_NAME));
  });

  test("--open lists the hits that hold, and no identity check's hit", () => {
    seedLegacyAccount(db, OTHER);
    seedLegacyAccount(db, T);
    const open = screened();
    const cleared = screened({ key: getAddress("0x00000000000000000000000000000000000c0de2") });
    repo.appendDecision({
      decides: cleared.screeningId,
      result: "cleared",
      reasonCode: "not_the_listed_party",
      reason: "another country",
      operator: "martin",
      operatorOsUser: "ops",
      at: Date.now(),
    });
    screened({ kind: "person", key: "guardian", moment: "identity_check" });

    const out = listScreenings(db, config(), { open: true });

    expect(out.screenings).toHaveLength(1);
    expect(out.screenings[0]).toMatchObject({ screeningId: open.screeningId, decision: null });
    // Another account holds nothing.
    expect(listScreenings(db, config(), { open: true, tenant: OTHER }).screenings).toEqual([]);
    expect(listScreenings(db, config(), { open: true, tenant: T }).screenings).toHaveLength(1);
  });

  test("a partial hit says so", () => {
    screened({ partial: true });
    expect(listScreenings(db, config(), { open: true }).screenings[0]).toMatchObject({
      partial: true,
    });
  });

  test("--tenant names an account of before by its address in any case and a new-style account by its id or its wallet, open or not", () => {
    seedLegacyAccount(db, T);
    const account = newStyleAccount(OTHER);
    const mine = screened();
    const theirs = screened({ tenantId: account });
    const ids = (out: { screenings: Record<string, unknown>[] }) =>
      out.screenings.map((r) => r.screeningId);

    for (const tenant of [T, T.toLowerCase()]) {
      expect(ids(listScreenings(db, config(), { tenant })), tenant).toEqual([mine.screeningId]);
      expect(ids(listScreenings(db, config(), { open: true, tenant })), tenant).toEqual([
        mine.screeningId,
      ]);
    }
    for (const tenant of [account, OTHER]) {
      expect(ids(listScreenings(db, config(), { tenant })), tenant).toEqual([theirs.screeningId]);
      expect(ids(listScreenings(db, config(), { open: true, tenant })), tenant).toEqual([
        theirs.screeningId,
      ]);
    }
    expect(() => listScreenings(db, config(), { tenant: NO_ACCOUNT })).toThrow(
      `refusing: no account holds the wallet ${NO_ACCOUNT}`,
    );
  });
});

// ── screening:show ────────────────────────────────────────────────────────────────────────────

describe("screening:show", () => {
  test("show prints the subject and writes no ops line", () => {
    const companyId = customerCompany(s, T, { companyName: COMPANY_NAME });
    const hit = screened({
      kind: "company_name",
      key: nameKey(COMPANY_NAME),
      matches: [
        { id: "NK-example-1", score: 0.91 },
        { id: "NK-example-2", score: 0.84 },
      ],
      partial: true,
    });
    const from = printed.length;

    const out = showScreening(db, config(), hit.screeningId);

    expect(out).toMatchObject({
      screeningId: hit.screeningId,
      act: "screened",
      kind: "company_name",
      moment: "door",
      result: "hit",
      partial: true,
      tenantId: T,
      subject: { companyId, name: COMPANY_NAME },
      provider: "opensanctions",
      providerScope: SCOPE,
      matches: [
        { id: "NK-example-1", score: 0.91 },
        { id: "NK-example-2", score: 0.84 },
      ],
      decisions: [],
      sealedName: "none",
    });
    expect(opsSince(from)).toEqual([]);
  });

  test("show of a name no company holds any more prints null", () => {
    customerCompany(s, T, { companyName: COMPANY_NAME });
    // The names were edited since: no company of the account holds this one now.
    const hit = screened({ kind: "company_name", key: nameKey("Former Example Name LLC") });
    expect(showScreening(db, config(), hit.screeningId).subject).toBeNull();
  });

  test("show prints a wallet's address, only a pointer for the Guardian's name, and each decision", () => {
    const hit = screened();
    decideScreening(db, config(), "confirmed", hit.screeningId, { ...CONFIRM_OPTS, yes: true });
    decideScreening(db, config(), "cleared", hit.screeningId, { ...CLEAR_OPTS, yes: true });

    const out = showScreening(db, config(), hit.screeningId);

    expect(out.subject).toBe(WALLET);
    expect(out.decision).toBe("cleared");
    expect(out.decisions).toEqual([
      expect.objectContaining({
        result: "confirmed",
        reasonCode: "listed_party",
        operator: "martin",
      }),
      expect.objectContaining({
        result: "cleared",
        reasonCode: "not_the_listed_party",
        reason: CLEAR_OPTS.reason,
        operator: "martin",
      }),
    ]);

    const person = screened({ kind: "person", key: "guardian", moment: "recheck", matches: [] });
    expect(showScreening(db, config(), person.screeningId).subject).toBe(
      "the Guardian's name of record",
    );
  });

  test("an id that names no row is refused", () => {
    expect(() => showScreening(db, config(), 99)).toThrow(/^refusing: there is no screening 99$/);
  });

  test("show prints an account id that is not an address as it is, and a legacy one checksummed", () => {
    const account = newAccountId();
    const theirs = screened({ tenantId: account });
    const legacy = screened();
    // Both rows keep the account in lower case.
    expect(db.prepare("SELECT tenant_id FROM screenings ORDER BY screening_id").all()).toEqual([
      { tenant_id: account },
      { tenant_id: T.toLowerCase() },
    ]);

    expect(showScreening(db, config(), theirs.screeningId)).toMatchObject({
      tenantId: account,
      subject: WALLET,
    });
    expect(showScreening(db, config(), legacy.screeningId)).toMatchObject({
      tenantId: T,
      subject: WALLET,
    });
  });

  describe("--name: the name the customer says they tried, against a hit no company holds", () => {
    /** The door refused the act before any company held the name: the hit's subject is null. */
    const unheldHit = () =>
      screened({ kind: "company_name", key: nameKey("Northwind Example Trading LLC") });

    test("the hit's own name answers nameMatches true", () => {
      const hit = unheldHit();
      const out = showScreening(db, config(), hit.screeningId, {
        name: "Northwind Example Trading LLC",
      });
      expect(out.subject).toBeNull();
      expect(out.nameMatches).toBe(true);
    });

    test("another name answers nameMatches false", () => {
      const hit = unheldHit();
      expect(
        showScreening(db, config(), hit.screeningId, { name: "Southwind Example Trading LLC" })
          .nameMatches,
      ).toBe(false);
    });

    test("the same name in another case, with extra spaces, answers true", () => {
      const hit = unheldHit();
      expect(
        showScreening(db, config(), hit.screeningId, {
          name: "  northwind   EXAMPLE trading\tLLC ",
        }).nameMatches,
      ).toBe(true);
    });

    test("on a row that is not a company name it is refused", () => {
      const wallet = screened();
      expect(() =>
        showScreening(db, config(), wallet.screeningId, { name: "Northwind Example Trading LLC" }),
      ).toThrow(/^refusing: --name is taken on a company name's row only$/);
      const person = screened({ kind: "person", key: "guardian", moment: "recheck", matches: [] });
      expect(() =>
        showScreening(db, config(), person.screeningId, { name: "Northwind Example Trading LLC" }),
      ).toThrow(/^refusing: --name is taken on a company name's row only$/);
      const hit = unheldHit();
      expect(() => showScreening(db, config(), hit.screeningId, { name: "   " })).toThrow(
        /^refusing: --name must not be empty$/,
      );
    });

    test("the output never holds the typed name, writes no ops line, and is unchanged without it", async () => {
      const hit = unheldHit();
      const without = showScreening(db, config(), hit.screeningId);
      expect(without).not.toHaveProperty("nameMatches");
      const from = printed.length;
      const typed = "Southwind Example Trading LLC";
      const out = await cli(["screening:show", String(hit.screeningId), "--name", typed]);
      expect(out).toEqual({ ...without, nameMatches: false });
      expect(JSON.stringify(out).toLowerCase()).not.toContain("southwind");
      expect(printed.slice(from).join("\n").toLowerCase()).not.toContain("southwind");
      expect(opsSince(from)).toEqual([]);
      expect(repo.list({ limit: 10 })).toHaveLength(1);
    });
  });
});

// ── screening:clear, screening:confirm ───────────────────────────────────────────────────────

describe("screening:clear and screening:confirm", () => {
  test("the reason codes are the closed lists", () => {
    expect(CLEAR_REASON_CODES).toEqual([
      "not_the_listed_party",
      "list_entry_removed",
      "test_subject",
    ]);
    expect(CONFIRM_REASON_CODES).toEqual(["listed_party", "controlled_by_listed_party"]);
  });

  test("clear without --yes writes nothing", () => {
    const hit = screened();
    const from = printed.length;

    const out = decideScreening(db, config(), "cleared", hit.screeningId, CLEAR_OPTS);

    expect(out).toMatchObject({
      recorded: false,
      wouldWrite: {
        decides: hit.screeningId,
        result: "cleared",
        reasonCode: "not_the_listed_party",
        reason: CLEAR_OPTS.reason,
        operator: "martin",
      },
      wouldEraseName: false,
    });
    expect(repo.latestDecision(hit.screeningId)).toBeUndefined();
    expect(repo.tenantHold(T)).toBe("under_review");
    expect(opsSince(from)).toEqual([]);
  });

  test("clear lifts the hold and writes one line with ids only", () => {
    const hit = screened();
    const id = hit.screeningId;
    expect(repo.tenantHold(T)).toBe("under_review");
    const from = printed.length;

    const out = decideScreening(db, config(), "cleared", id, {
      reasonCode: "not_the_listed_party",
      reason: "another country",
      operator: "martin",
      yes: true,
    });

    expect(repo.tenantHold(T)).toBe("none");
    const lines = opsSince(from);
    expect(lines).toEqual([
      expect.objectContaining({
        opslog: "screening_decided",
        screeningId: id,
        decision: "cleared",
        reasonCode: "not_the_listed_party",
        operator: "martin",
      }),
    ]);
    const text = JSON.stringify(lines).toLowerCase();
    expect(text).not.toContain(T.toLowerCase());
    expect(text).not.toContain(WALLET.toLowerCase());
    expect(text).not.toContain("another country");
    expect(out).toMatchObject({
      recorded: true,
      decision: { decides: id, result: "cleared", operator: "martin" },
      hold: "none",
      nameErased: false,
    });
    expect(out).not.toHaveProperty("next");
  });

  test("the same command typed twice is refused, its dry run too", () => {
    const hit = screened();
    decideScreening(db, config(), "cleared", hit.screeningId, { ...CLEAR_OPTS, yes: true });
    const again = new RegExp(`^refusing: hit ${hit.screeningId} is already cleared$`);
    expect(() =>
      decideScreening(db, config(), "cleared", hit.screeningId, { ...CLEAR_OPTS, yes: true }),
    ).toThrow(again);
    expect(() => decideScreening(db, config(), "cleared", hit.screeningId, CLEAR_OPTS)).toThrow(
      again,
    );
    // A clear verdict is no hit.
    const clear = screened({ result: "clear", matches: [] });
    expect(() => decideScreening(db, config(), "cleared", clear.screeningId, CLEAR_OPTS)).toThrow(
      new RegExp(`^refusing: screening ${clear.screeningId} is not a hit$`),
    );
  });

  test("a reason code of the other decision is refused", () => {
    const hit = screened();
    expect(() =>
      decideScreening(db, config(), "confirmed", hit.screeningId, {
        ...CONFIRM_OPTS,
        reasonCode: "not_the_listed_party",
        yes: true,
      }),
    ).toThrow(/^refusing: --reason-code must be one of listed_party, controlled_by_listed_party$/);
    expect(() =>
      decideScreening(db, config(), "cleared", hit.screeningId, {
        ...CLEAR_OPTS,
        reasonCode: "listed_party",
        yes: true,
      }),
    ).toThrow(
      /^refusing: --reason-code must be one of not_the_listed_party, list_entry_removed, test_subject$/,
    );
    expect(repo.latestDecision(hit.screeningId)).toBeUndefined();
  });

  test("an operator's name off the rule is refused", () => {
    const hit = screened();
    expect(() =>
      decideScreening(db, config(), "cleared", hit.screeningId, {
        ...CLEAR_OPTS,
        operator: "Martin B",
        yes: true,
      }),
    ).toThrow(/^refusing: --operator must match/);
  });

  test("confirm prints the revoke lines for what the account holds", () => {
    // A company and the legal body linked over it, a company abandoned, and a passed identity.
    const body = potBody(s, { tenant: T });
    const abandoned = customerCompany(s, T, { filingNumber: "TEST-0009" });
    expect(s.companies.setStatus(abandoned, "ready", "abandoned")).toBe(true);
    recordIdentity(new SqliteIdentityRepository(db), T, {
      at: Date.now(),
      expiresAt: Date.now() + 365 * DAY,
    });
    const hit = screened();

    const out = decideScreening(db, config(), "confirmed", hit.screeningId, {
      ...CONFIRM_OPTS,
      yes: true,
    });

    expect(out).toMatchObject({ recorded: true, hold: "not_served" });
    expect(out.next).toEqual([
      `company:revoke ${body.companyId}`,
      `legal-body:revoke ${body.legalBodyId}`,
      `identity:revoke ${T}`,
    ]);
    expect(repo.tenantHold(T)).toBe("not_served");
  });

  test("a confirmation on an account that holds nothing prints no line to run", () => {
    const hit = screened();
    const out = decideScreening(db, config(), "confirmed", hit.screeningId, {
      ...CONFIRM_OPTS,
      yes: true,
    });
    expect(out.next).toEqual([]);
  });

  test("confirm on one of two hits of one subject: the account is not served, and the other stays open until it is decided", () => {
    const earlier = screened();
    const later = screened();
    const open = () =>
      listScreenings(db, config(), { open: true }).screenings.map((r) => [
        r.screeningId,
        r.decision,
      ]);

    const out = decideScreening(db, config(), "confirmed", later.screeningId, {
      ...CONFIRM_OPTS,
      yes: true,
    });
    expect(out).toMatchObject({ recorded: true, hold: "not_served" });
    expect(open()).toEqual([
      [earlier.screeningId, null],
      [later.screeningId, "confirmed"],
    ]);

    const cleared = decideScreening(db, config(), "cleared", earlier.screeningId, {
      ...CLEAR_OPTS,
      yes: true,
    });
    expect(cleared).toMatchObject({ recorded: true, hold: "not_served" });
    expect(open()).toEqual([[later.screeningId, "confirmed"]]);
  });
});

// ── screening:run ─────────────────────────────────────────────────────────────────────────────

describe("screening:run", () => {
  test("run checks one wallet at the moment operator", async () => {
    seedLegacyAccount(db, T);
    const out = await runScreening(db, config(), {
      tenant: T,
      wallet: WALLET,
      operator: "martin",
      yes: true,
    });

    expect(out).toMatchObject({
      ran: true,
      kind: "wallet",
      screened: 1,
      hits: 0,
      errors: 0,
      state: "clear",
    });
    expect(
      repo.latestScreened({ tenantId: T, kind: "wallet", key: WALLET }, "sandbox"),
    ).toMatchObject({
      moment: "operator",
      provider: "sandbox",
      result: "clear",
    });
    // Never the address it checked.
    expect(JSON.stringify(out).toLowerCase()).not.toContain(WALLET.toLowerCase());
  });

  test("run is never skipped for age: a verdict of a minute ago is asked again", async () => {
    seedLegacyAccount(db, T);
    const screening = countingScreening();
    screened({ result: "clear", matches: [], at: Date.now() - 60_000 });
    const out = await runScreening(
      db,
      config(),
      { tenant: T, wallet: WALLET, operator: "martin", yes: true },
      screening,
    );
    expect(screening.calls()).toBe(1);
    expect(out).toMatchObject({ screened: 1, state: "clear" });
  });

  test("run on a held subject calls nobody and prints its state", async () => {
    seedLegacyAccount(db, T);
    const screening = countingScreening();
    const hit = screened();
    const opts = { tenant: T, wallet: WALLET, operator: "martin", yes: true };

    expect(await runScreening(db, config(), opts, screening)).toMatchObject({
      screened: 0,
      hits: 0,
      errors: 0,
      state: "under_review",
    });
    decideScreening(db, config(), "confirmed", hit.screeningId, { ...CONFIRM_OPTS, yes: true });
    expect(await runScreening(db, config(), opts, screening)).toMatchObject({
      screened: 0,
      hits: 0,
      errors: 0,
      state: "not_served",
    });
    expect(screening.calls()).toBe(0);
  });

  test("run checks a company's names, and a hit holds the account with one CRITICAL line", async () => {
    seedLegacyAccount(db, T);
    const companyId = customerCompany(s, T, { companyName: "Reviewtest Holdings LLC" });
    const from = printed.length;

    const out = await runScreening(db, config(), {
      tenant: T,
      company: companyId,
      operator: "martin",
      yes: true,
    });

    expect(out).toMatchObject({
      ran: true,
      kind: "company_name",
      companyId,
      screened: 1,
      hits: 1,
      errors: 0,
      state: "under_review",
    });
    expect(JSON.stringify(out).toLowerCase()).not.toContain("reviewtest");
    expect(repo.tenantHold(T)).toBe("under_review");
    expect(opsSince(from)).toEqual([
      expect.objectContaining({
        opslog: "screening_hit",
        severity: "CRITICAL",
        kind: "company_name",
        moment: "operator",
      }),
      expect.objectContaining({ opslog: "screening_run", kind: "company_name", hits: 1 }),
    ]);
  });

  test("a run with --yes writes one screening_run line with the operator and the OS user, never the subject or the account", async () => {
    seedLegacyAccount(db, T);
    const from = printed.length;
    await runScreening(db, config(), { tenant: T, wallet: WALLET, operator: "martin", yes: true });

    expect(opsSince(from)).toEqual([
      {
        opslog: "screening_run",
        at: expect.any(String),
        kind: "wallet",
        screened: 1,
        hits: 0,
        errors: 0,
        operator: "martin",
        operatorOsUser: osUser(),
      },
    ]);
    const line = JSON.stringify(opsSince(from)).toLowerCase();
    expect(line).not.toContain(WALLET.toLowerCase());
    expect(line).not.toContain(T.toLowerCase());
    expect(line).not.toContain(T.toLowerCase().slice(2, 10));
  });

  test("every verdict a run writes carries the operator and the OS user, and screening:show prints them", async () => {
    seedLegacyAccount(db, T);
    // A formed company with two candidate names, both checked by the run.
    const companyId = s.companies.create({
      tenantId: T,
      status: "ready",
      provider: FORMATION_PROVIDER,
      environment: "sandbox",
      synthetic: true,
      nameOptions: [
        { name: "Example One", entityTypeEnding: "LLC", position: 1 },
        { name: "Example Two", entityTypeEnding: "LLC", position: 2 },
      ],
      businessPurpose: "Operating software agents.",
      industryLabel: "Software development",
      intakeSynthesized: false,
      purposeKind: "legal_body",
    });
    await runScreening(
      db,
      config(),
      { tenant: T, company: companyId, operator: "martin", yes: true },
      countingScreening(),
    );

    const rows = repo.list({ limit: 10 }).filter((r) => r.moment === "operator");
    expect(rows).toHaveLength(2);
    for (const r of rows)
      expect(r).toMatchObject({ operator: "martin", operatorOsUser: expect.any(String) });
    expect(rows[0]?.operatorOsUser).toBe(osUser());
    expect(showScreening(db, config(), rows[0]!.screeningId)).toMatchObject({
      operator: "martin",
      operatorOsUser: rows[0]!.operatorOsUser,
    });
  });

  test("a run whose write fails still writes its screening_run line, then throws", async () => {
    seedLegacyAccount(db, T);
    const screening = countingScreening();
    const failing = Object.create(repo, {
      appendScreened: {
        value: () => {
          throw new Error("database is locked");
        },
      },
    }) as SqliteScreeningRepository;
    const from = printed.length;

    await expect(
      runScreening(
        db,
        config(),
        { tenant: T, wallet: WALLET, operator: "martin", yes: true },
        { ...screening, repo: failing },
      ),
    ).rejects.toThrow("database is locked");
    expect(opsSince(from)).toEqual([
      {
        opslog: "screening_run",
        at: expect.any(String),
        kind: "wallet",
        failed: true,
        operator: "martin",
        operatorOsUser: osUser(),
      },
    ]);
  });

  test("run without --yes sends nothing and writes no line", async () => {
    seedLegacyAccount(db, T);
    const screening = countingScreening();
    const from = printed.length;
    const out = await runScreening(
      db,
      config(),
      { tenant: T, wallet: WALLET, operator: "martin" },
      screening,
    );
    expect(out).toMatchObject({ ran: false, wouldCheck: { kind: "wallet", subjects: 1 } });
    expect(screening.calls()).toBe(0);
    expect(repo.list({ limit: 10 })).toEqual([]);
    expect(opsSince(from)).toEqual([]);
  });

  test("run refuses both or neither of --wallet and --company", async () => {
    seedLegacyAccount(db, T);
    const companyId = customerCompany(s, T, { companyName: COMPANY_NAME });
    const both = { tenant: T, wallet: WALLET, company: companyId, operator: "martin", yes: true };
    const neither = { tenant: T, operator: "martin", yes: true };
    await expect(runScreening(db, config(), both)).rejects.toThrow(
      /^refusing: give exactly one of --wallet and --company$/,
    );
    await expect(runScreening(db, config(), neither)).rejects.toThrow(
      /^refusing: give exactly one of --wallet and --company$/,
    );
  });

  test("run refuses a company of another account, and an address that is not one", async () => {
    seedLegacyAccount(db, T);
    const companyId = customerCompany(s, OTHER, { companyName: COMPANY_NAME });
    await expect(
      runScreening(db, config(), { tenant: T, company: companyId, operator: "martin", yes: true }),
    ).rejects.toThrow(new RegExp(`^refusing: no company ${companyId} of this account$`));
    await expect(
      runScreening(db, config(), { tenant: T, wallet: "0x1234", operator: "martin", yes: true }),
    ).rejects.toThrow(/^refusing: --wallet must be a wallet address$/);
  });

  test("run refuses on a deployment that checks nothing", async () => {
    seedLegacyAccount(db, T);
    process.env.SCREENING_ON_SANDBOX = "false";
    await expect(
      runScreening(db, config(), { tenant: T, wallet: WALLET, operator: "martin", yes: true }),
    ).rejects.toThrow(/^refusing: this deployment checks nothing$/);
    expect(repo.list({ limit: 10 })).toEqual([]);
  });

  test("--tenant names an account of before by its address and a new-style account by its id or its wallet; a wallet with no account is refused with the resolver's sentence", async () => {
    seedLegacyAccount(db, T);
    const account = newStyleAccount(OTHER);
    const verdicts = (tenantId: string) =>
      repo.list({ tenantId, limit: 10 }).filter((r) => r.act === "screened").length;
    const opts = { wallet: WALLET, operator: "martin", yes: true };

    await runScreening(db, config(), { ...opts, tenant: T.toLowerCase() });
    expect(
      repo.latestScreened({ tenantId: T, kind: "wallet", key: WALLET }, "sandbox"),
    ).toMatchObject({ tenantId: T.toLowerCase(), moment: "operator" });
    expect(verdicts(account)).toBe(0);

    await runScreening(db, config(), { ...opts, tenant: account });
    expect(verdicts(account)).toBe(1);
    await cli([
      "screening:run",
      "--tenant",
      OTHER,
      "--wallet",
      WALLET,
      "--operator",
      "martin",
      "--yes",
    ]);
    expect(verdicts(account)).toBe(2);
    expect(
      repo.latestScreened({ tenantId: account, kind: "wallet", key: WALLET }, "sandbox"),
    ).toMatchObject({ tenantId: account, moment: "operator" });
    // A's verdict stays A's alone.
    expect(verdicts(T)).toBe(1);

    await expect(runScreening(db, config(), { ...opts, tenant: NO_ACCOUNT })).rejects.toThrow(
      new RegExp(`^refusing: no account holds the wallet ${NO_ACCOUNT}$`),
    );
    expect(
      await cliRefusal([
        "screening:run",
        "--tenant",
        NO_ACCOUNT,
        "--wallet",
        WALLET,
        "--operator",
        "martin",
      ]),
    ).toBe(`refusing: no account holds the wallet ${NO_ACCOUNT}`);
    expect(verdicts(T) + verdicts(account)).toBe(3);
  });
});

// ── The name a company-name hit checked, sealed ───────────────────────────────────────────────

describe("the sealed name on screening:show, clear and confirm", () => {
  test("show prints the name a door checked when no company holds it, and writes no ops line", () => {
    const hit = sealedHit(UNHELD);
    const from = printed.length;

    const out = showScreening(db, withKey(), hit.screeningId);

    expect(out.subject).toEqual({ companyId: null, name: UNHELD });
    expect(out.sealedName).toBe("shown");
    expect(opsSince(from)).toEqual([]);
    expect(printed.slice(from).join("\n").toLowerCase()).not.toContain("northwind");
  });

  test("show names the company too when one holds the name", () => {
    const companyId = customerCompany(s, T, { companyName: COMPANY_NAME });
    const hit = sealedHit(COMPANY_NAME);
    const out = showScreening(db, withKey(), hit.screeningId);
    expect(out.subject).toEqual({ companyId, name: COMPANY_NAME });
    expect(out.sealedName).toBe("shown");
  });

  test("with no sealed copy show reads as before, and says none", () => {
    const companyId = customerCompany(s, T, { companyName: COMPANY_NAME });
    const held = screened({ kind: "company_name", key: nameKey(COMPANY_NAME) });
    const unheld = screened({ kind: "company_name", key: nameKey(UNHELD) });
    for (const cfg of [withKey(), config()]) {
      const heldOut = showScreening(db, cfg, held.screeningId);
      expect(heldOut.subject).toEqual({ companyId, name: COMPANY_NAME });
      expect(heldOut.sealedName).toBe("none");
      const unheldOut = showScreening(db, cfg, unheld.screeningId);
      expect(unheldOut.subject).toBeNull();
      expect(unheldOut.sealedName).toBe("none");
    }
  });

  test("a clearance erases the name: show prints it no more, and --name still answers; a confirmation keeps it", () => {
    const hit = sealedHit(UNHELD);
    const out = decideScreening(db, withKey(), "cleared", hit.screeningId, {
      ...CLEAR_OPTS,
      yes: true,
    });
    expect(out.nameErased).toBe(true);
    const shown = showScreening(db, withKey(), hit.screeningId);
    expect(shown.subject).toBeNull();
    expect(shown.sealedName).toBe("none");
    expect(showScreening(db, withKey(), hit.screeningId, { name: UNHELD }).nameMatches).toBe(true);

    const second = sealedHit("Eastwind Example Trading LLC");
    const confirmed = decideScreening(db, withKey(), "confirmed", second.screeningId, {
      ...CONFIRM_OPTS,
      yes: true,
    });
    expect(confirmed).toMatchObject({ nameErased: false, nameKept: true });
    expect(repo.sealedNameOf(second.screeningId)).toBeDefined();

    const walletHit = screened();
    expect(
      decideScreening(db, withKey(), "cleared", walletHit.screeningId, {
        ...CLEAR_OPTS,
        yes: true,
      }).nameErased,
    ).toBe(false);
    // The decision's line names no name.
    expect(printed.join("\n").toLowerCase()).not.toContain("eastwind");
  });

  test("clear without --yes erases nothing and says it would; a confirmation's dry run says it would not", () => {
    const hit = sealedHit(UNHELD);
    const dry = decideScreening(db, withKey(), "cleared", hit.screeningId, { ...CLEAR_OPTS });
    expect(dry).toMatchObject({ recorded: false, wouldEraseName: true });
    const out = showScreening(db, withKey(), hit.screeningId);
    expect(out.subject).toEqual({ companyId: null, name: UNHELD });
    expect(out.sealedName).toBe("shown");
    expect(
      decideScreening(db, withKey(), "confirmed", hit.screeningId, { ...CONFIRM_OPTS })
        .wouldEraseName,
    ).toBe(false);
    expect(repo.sealedNameOf(hit.screeningId)).toBeDefined();
  });

  test("a confirmation keeps the name: its dry run would erase nothing, the written one prints nameKept, and show prints a confirmed hit's name whatever its age", () => {
    // The file keeps the real clock: the hit is written forty days back instead.
    const hit = sealedHit(UNHELD, { at: Date.now() - 40 * DAY });
    // Undecided, a copy that old is not printed.
    expect(showScreening(db, withKey(), hit.screeningId).sealedName).toBe("expired");
    const from = printed.length;

    expect(
      decideScreening(db, withKey(), "confirmed", hit.screeningId, { ...CONFIRM_OPTS }),
    ).toMatchObject({ recorded: false, wouldEraseName: false });
    const written = decideScreening(db, withKey(), "confirmed", hit.screeningId, {
      ...CONFIRM_OPTS,
      yes: true,
    });
    expect(written).toMatchObject({
      recorded: true,
      nameErased: false,
      nameKept: true,
      hold: "not_served",
    });
    expect(showScreening(db, withKey(), hit.screeningId)).toMatchObject({
      sealedName: "shown",
      subject: { companyId: null, name: UNHELD },
    });
    // Neither the decision's output nor its line holds the name.
    expect(JSON.stringify(written).toLowerCase()).not.toContain("northwind");
    expect(JSON.stringify(opsSince(from)).toLowerCase()).not.toContain("northwind");
  });

  test("a clearance that corrects a confirmation erases the name", () => {
    const hit = sealedHit(UNHELD);
    decideScreening(db, withKey(), "confirmed", hit.screeningId, { ...CONFIRM_OPTS, yes: true });
    expect(
      decideScreening(db, withKey(), "cleared", hit.screeningId, { ...CLEAR_OPTS }),
    ).toMatchObject({ recorded: false, wouldEraseName: true });

    const out = decideScreening(db, withKey(), "cleared", hit.screeningId, {
      ...CLEAR_OPTS,
      yes: true,
    });

    expect(out).toMatchObject({ recorded: true, nameErased: true, hold: "none" });
    // A clearance prints what it printed before: no nameKept.
    expect(out).not.toHaveProperty("nameKept");
    expect(repo.sealedNameOf(hit.screeningId)).toBeUndefined();
    expect(showScreening(db, withKey(), hit.screeningId)).toMatchObject({
      sealedName: "none",
      subject: null,
    });
  });

  test("show never prints the name of a cleared hit, even when a copy is still there", () => {
    const hit = sealedHit(UNHELD);
    // A clearance written while the clearance's trigger is missing leaves the copy in place.
    db.exec("DROP TRIGGER trg_screenings_cleared_erases_name");
    decideScreening(db, withKey(), "cleared", hit.screeningId, { ...CLEAR_OPTS, yes: true });
    migrate(db);
    expect(repo.sealedNameOf(hit.screeningId)).toBeDefined();
    const from = printed.length;

    const out = showScreening(db, withKey(), hit.screeningId);

    expect(out).toMatchObject({ sealedName: "none", subject: null });
    expect(JSON.stringify(out).toLowerCase()).not.toContain("northwind");
    expect(printed.slice(from).join("\n").toLowerCase()).not.toContain("northwind");
  });

  test("on a box without the key show says unreadable, falls back, and does not throw", () => {
    const hit = sealedHit(UNHELD);
    const out = showScreening(db, config(), hit.screeningId);
    expect(out.sealedName).toBe("unreadable");
    expect(out.subject).toBeNull();
    const otherKey: Config = {
      ...config(),
      pii: { current: parsePiiKey(Buffer.alloc(32, 9).toString("base64"), "FORMATION_PII_KEY") },
    };
    expect(showScreening(db, otherKey, hit.screeningId)).toMatchObject({
      sealedName: "unreadable",
      subject: null,
    });

    const companyId = customerCompany(s, T, { companyName: COMPANY_NAME });
    const held = sealedHit(COMPANY_NAME);
    const heldOut = showScreening(db, config(), held.screeningId);
    expect(heldOut.sealedName).toBe("unreadable");
    expect(heldOut.subject).toEqual({ companyId, name: COMPANY_NAME });
  });

  test("an undecided hit's copy older than thirty days is still not printed", () => {
    const hit = sealedHit(UNHELD, { at: Date.now() - 31 * DAY });
    const out = showScreening(db, withKey(), hit.screeningId);
    expect(out.sealedName).toBe("expired");
    expect(out.subject).toBeNull();
    // Another hit of the same name, confirmed, changes nothing for this one: its own decision does.
    const sibling = sealedHit(UNHELD, {
      matches: [{ id: "NK-example-2", score: 0.9 }],
      at: Date.now() - 31 * DAY,
    });
    decideScreening(db, withKey(), "confirmed", sibling.screeningId, {
      ...CONFIRM_OPTS,
      yes: true,
    });
    expect(showScreening(db, withKey(), hit.screeningId)).toMatchObject({
      sealedName: "expired",
      subject: null,
    });
    // Younger than the limit, it is.
    const young = sealedHit("Eastwind Example Trading LLC", { at: Date.now() - 29 * DAY });
    expect(showScreening(db, withKey(), young.screeningId).sealedName).toBe("shown");
  });

  test("two hits on one name: both are open, show prints the name for each, and each takes its own decision", () => {
    const earlier = sealedHit(UNHELD);
    const later = sealedHit(UNHELD, { matches: [{ id: "NK-example-2", score: 0.9 }] });
    const ids = [earlier.screeningId, later.screeningId];
    expect(
      listScreenings(db, withKey(), { open: true }).screenings.map((r) => r.screeningId),
    ).toEqual(ids);
    for (const id of ids)
      expect(showScreening(db, withKey(), id)).toMatchObject({
        sealedName: "shown",
        subject: { companyId: null, name: UNHELD },
      });

    const first = decideScreening(db, withKey(), "cleared", later.screeningId, {
      ...CLEAR_OPTS,
      yes: true,
    });
    expect(first).toMatchObject({ nameErased: true, hold: "under_review" });
    expect(showScreening(db, withKey(), earlier.screeningId).sealedName).toBe("shown");
    expect(showScreening(db, withKey(), later.screeningId).sealedName).toBe("none");

    const second = decideScreening(db, withKey(), "cleared", earlier.screeningId, {
      ...CLEAR_OPTS,
      yes: true,
    });
    expect(second).toMatchObject({ nameErased: true, hold: "none" });
    for (const id of ids) expect(showScreening(db, withKey(), id).sealedName).toBe("none");
  });

  test("a sealed copy moved under another hit is not printed", () => {
    const a = sealedHit(UNHELD);
    const b = screened({ kind: "company_name", key: nameKey("Southwind Example Trading LLC") });
    const copy = repo.sealedNameOf(a.screeningId);
    if (copy === undefined) throw new Error("no sealed copy");
    db.prepare(
      `INSERT INTO screening_names (screening_id, ciphertext, iv, key_id, sealed_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(b.screeningId, copy.sealed.ciphertext, copy.sealed.iv, copy.sealed.keyId, copy.sealedAt);

    const out = showScreening(db, withKey(), b.screeningId);

    expect(out.sealedName).toBe("unreadable");
    expect(out.subject).toBeNull();
  });

  test("the list never holds the name, and a wallet's or a person's row has no sealedName", () => {
    sealedHit(UNHELD);
    expect(JSON.stringify(listScreenings(db, withKey(), {})).toLowerCase()).not.toContain(
      "northwind",
    );
    expect(
      JSON.stringify(listScreenings(db, withKey(), { open: true })).toLowerCase(),
    ).not.toContain("northwind");
    const wallet = screened();
    const person = screened({ kind: "person", key: "guardian", moment: "recheck", matches: [] });
    expect(showScreening(db, withKey(), wallet.screeningId)).not.toHaveProperty("sealedName");
    expect(showScreening(db, withKey(), person.screeningId)).not.toHaveProperty("sealedName");
  });

  test("a check run by hand that hits keeps the name", async () => {
    seedLegacyAccount(db, T);
    const companyName = "Reviewtest Holdings LLC";
    const companyId = customerCompany(s, T, { companyName });
    const from = printed.length;

    await runScreening(db, withKey(), {
      tenant: T,
      company: companyId,
      operator: "martin",
      yes: true,
    });

    const open = repo.listOpen();
    expect(open).toHaveLength(1);
    const hit = open[0] as (typeof open)[number];
    expect(repo.sealedNameOf(hit.screeningId)).toBeDefined();
    const run = opsSince(from).filter((l) => l.opslog === "screening_run");
    expect(run).toHaveLength(1);
    expect(JSON.stringify(opsSince(from)).toLowerCase()).not.toContain("reviewtest");
    expect(showScreening(db, withKey(), hit.screeningId)).toMatchObject({
      sealedName: "shown",
      subject: { companyId, name: companyName },
    });
  });
});

// ── The commands as an operator types them ────────────────────────────────────────────────────

describe("the commands", () => {
  test("each prints one JSON object", async () => {
    seedLegacyAccount(db, T);
    const hit = screened();
    const id = String(hit.screeningId);

    expect(await cli(["screening:list", "--open"])).toMatchObject({
      screenings: [{ screeningId: hit.screeningId }],
    });
    expect(await cli(["screening:show", id])).toMatchObject({ subject: WALLET });
    expect(
      await cli([
        "screening:clear",
        id,
        "--reason-code",
        "test_subject",
        "--reason",
        "a test account",
        "--operator",
        "martin",
      ]),
    ).toMatchObject({ recorded: false });
    expect(
      await cli([
        "screening:confirm",
        id,
        "--reason-code",
        "listed_party",
        "--reason",
        "same entry",
        "--operator",
        "martin",
        "--yes",
      ]),
    ).toMatchObject({ recorded: true, next: [] });
    expect(
      await cli([
        "screening:run",
        "--tenant",
        T,
        "--wallet",
        WALLET,
        "--operator",
        "martin",
        "--yes",
      ]),
    ).toMatchObject({ ran: true, state: "not_served" });
  });

  test("an id that is not a number is refused", async () => {
    expect(await cliRefusal(["screening:show", "12a"])).toBe(
      "refusing: <screeningId> must be a screening id, as screening:list prints it",
    );
  });

  test("on a database the API of this build has not migrated, each command says so", async () => {
    db.exec("DROP TABLE screenings");
    const NOT_HERE =
      "refusing: the screenings table is not here yet: start the API of this build once, then check again";
    expect(await cliRefusal(["screening:list"])).toBe(NOT_HERE);
    expect(await cliRefusal(["screening:show", "1"])).toBe(NOT_HERE);
    for (const [command, code] of [
      ["screening:clear", "test_subject"],
      ["screening:confirm", "listed_party"],
    ])
      expect(
        await cliRefusal([
          command as string,
          "1",
          "--reason-code",
          code as string,
          "--reason",
          "r",
          "--operator",
          "martin",
        ]),
      ).toBe(NOT_HERE);
    expect(
      await cliRefusal([
        "screening:run",
        "--tenant",
        T,
        "--wallet",
        WALLET,
        "--operator",
        "martin",
      ]),
    ).toBe(NOT_HERE);
  });
});
