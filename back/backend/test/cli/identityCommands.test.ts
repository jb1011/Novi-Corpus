/**
 * The operator's commands over the guardian's identity record: `identity:record`, `identity:accept`,
 * `identity:refuse`, `identity:revoke`, `identity:correct-name`, `identity:show`, `identity:sweep`
 * and `identity:session` (the automatic check's session, read only); and the commands of where the
 * Guardian lives: `identity:residences`, the decisions on a held answer, and an operator's
 * exception for a named account and its withdrawal.
 *
 * Each command opens the database through the configuration, so every test works in a temporary
 * data directory and writes its World rows through its own connection over the same file. With
 * ARC_NETWORK unset the deployment is a sandbox; the production rules are exercised through the
 * exported functions, handed a configuration whose network is mainnet.
 *
 * Every name is a made-up fixture, the PII key a constant test key, and every tenant one of anvil's
 * published test accounts, never a real wallet.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type Database from "better-sqlite3";
import { Command } from "commander";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newAccountId } from "../../src/accounts/accountId";
import { buildWorldIdDeps } from "../../src/api/routes/worldId";
import {
  correctIdentityName,
  recordIdentity,
  registerIdentityCommands,
  reviewIdentity,
  showIdentity,
} from "../../src/cli/identity";
import { exceptResidence } from "../../src/cli/identityResidence";
import { buildCli } from "../../src/cli/index";
import { addWorldException } from "../../src/cli/worldException";
import { type Config, loadConfig } from "../../src/config/env";
import { ApiError } from "../../src/errors";
import { encryptText, nameHmac, parsePiiKey } from "../../src/formation/pii";
import {
  assertResidenceAtIdentityStart,
  logPartyAddress,
  residenceServed,
} from "../../src/identity/residence";
import { IDENTITY_SESSION_AAD } from "../../src/identity/sessions";
import { sweepIdentityNames } from "../../src/identity/sweep";
import { guardianScopeMode } from "../../src/legalBody/guardianScope";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { GUARDIAN_RESIDENCE_DECLARATION } from "../../src/legalBody/texts/residenceDeclaration";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import {
  type GuardianIdentityCheck,
  type NewGuardianIdentityCheck,
  SqliteIdentityRepository,
} from "../../src/persistence/identityRepository";
import {
  SqliteIdentitySessionRepository,
  type TypedNames,
} from "../../src/persistence/identitySessionRepository";
import {
  type NewResidenceDeclaration,
  type ResidenceDeclaration,
  SqliteResidenceRepository,
} from "../../src/persistence/residenceRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { seedLegacyAccount } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  passedIdentityRow,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { recordException } from "../helpers/residenceFixtures";

const DAY = 86_400_000;
const OPERATOR = "ops.example";
/** The fixture's names as a passport prints them: the surname in capitals. */
const FIRST = "Jean";
const LAST_PRINTED = "DUPONT";
const LAST = "Dupont";
/** The surname in any case: no ops line may hold it. */
const SURNAME = /dupont/i;
const PII_KEY = Buffer.alloc(32, 7).toString("base64");
/** The key a rotation moves to; `PII_KEY` is then the previous one. */
const NEW_PII_KEY = Buffer.alloc(32, 9).toString("base64");
/** The name fingerprint's own secret, as `IDENTITY_NAME_HMAC_KEY` holds it: a constant test key. */
const NAME_HMAC_KEY = Buffer.alloc(32, 5).toString("hex");
const FINGERPRINT = Buffer.from(NAME_HMAC_KEY, "hex");
const RESERVED_SYSTEM =
  "refusing: --operator system is reserved for the retention sweep's own erasures";

/** anvil's published accounts #2, #3 and #4: test keys, never real wallets. */
const guardian = ANVIL_ACCOUNT_2.address;
const second = ANVIL_ACCOUNT_3.address;
const third = ANVIL_ACCOUNT_4.address;

let dir: string;
let db: Database.Database;
let repo: SqliteIdentityRepository;
let residences: SqliteResidenceRepository;
let store: SqliteWorldStore;
/** Every line written to standard output, the commands' and the ops lines alike. */
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "identity-commands-"));
  // The commands find the database through the configuration.
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  // The names are encrypted under it. A box whose doola block is in sandbox refuses the key, so
  // this deployment has no doola block at all.
  process.env.FORMATION_PII_KEY = PII_KEY;
  // The duplicate check's fingerprint secret, required with the PII key.
  process.env.IDENTITY_NAME_HMAC_KEY = NAME_HMAC_KEY;
  // World ID wired, so the guardian action's rows are read under its action.
  process.env.WORLD_APP_ID = "app_test";
  process.env.WORLD_RP_ID = "rp_test";
  process.env.WORLD_RP_SIGNING_KEY = `0x${"1".repeat(64)}`;
  for (const name of [
    "ARC_NETWORK",
    "DOOLA_API_KEY",
    "DOOLA_WEBHOOK_SECRET",
    "DOOLA_ENVIRONMENT",
    "FORMATION_PII_KEY_PREVIOUS",
    "IDENTITY_REVERIFY_YEARS",
    "IDENTITY_UNUSED_RETENTION_DAYS",
    "IDENTITY_FAILED_RETENTION_DAYS",
    "LEGAL_BODY_AGREEMENT_VERSION",
    "LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX",
    "SCREENING_BLOCKED_COUNTRIES",
    "WORLD_ACTION",
    "WORLD_ENVIRONMENT",
  ])
    Reflect.deleteProperty(process.env, name);
  db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  repo = new SqliteIdentityRepository(db);
  residences = new SqliteResidenceRepository(db);
  store = new SqliteWorldStore(db);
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

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────

/** A verified human's World row for the tenant; a waiver row with `credential = "waiver"`. */
function human(tenantId: `0x${string}`, nullifier: string, credential = "proof_of_human"): void {
  recordHuman(store, tenantId, nullifier, Date.now(), credential);
}

/** The deployment's configuration as the commands read it, on another network if asked. */
function config(over: Partial<Config> = {}): Config {
  return { ...loadConfig(), ...over };
}

type Options = Record<string, string | null>;

/** The options as a command line; an option given as null is left out. */
const flags = (options: Options): string[] =>
  Object.entries(options).flatMap(([name, value]) => (value === null ? [] : [name, value]));

const RECORD_DEFAULTS: Options = {
  "--provider": "stripe",
  "--provider-ref": "vs_test_0001",
  "--result": "passed",
  "--name-first": FIRST,
  "--name-last": LAST_PRINTED,
  "--country": "FRA",
  "--document-type": "passport",
  "--liveness": "passed",
  "--watchlist": "clear",
  "--operator": OPERATOR,
  "--expect-latest": "none",
};

function recordLine(tenantId: string, over: Options = {}, extra: string[] = ["--yes"]): string[] {
  return ["identity:record", tenantId, ...flags({ ...RECORD_DEFAULTS, ...over }), ...extra];
}

/** The options of `recordIdentity`, as commander hands them over. */
const recordOpts = (over: Record<string, unknown> = {}) => ({
  provider: "stripe",
  providerRef: "vs_test_0001",
  result: "passed",
  nameFirst: FIRST,
  nameLast: LAST_PRINTED,
  country: "FRA",
  documentType: "passport",
  liveness: "passed",
  watchlist: "clear",
  operator: OPERATOR,
  expectLatest: "none",
  yes: true,
  ...over,
});

const REASON = "Checked against the provider's session and the sanctions search.";

function decisionLine(
  command: string,
  tenantId: string,
  expectLatest: number | string,
  reasonCode: string,
  over: Options = {},
  yes = true,
): string[] {
  return [
    command,
    tenantId,
    ...flags({
      "--operator": OPERATOR,
      "--expect-latest": String(expectLatest),
      "--reason-code": reasonCode,
      "--reason": REASON,
      ...over,
    }),
    ...(yes ? ["--yes"] : []),
  ];
}

const noChain = () => {
  throw new Error("this command must not build a chain context");
};

const isOpsLine = (line: string): boolean => {
  try {
    const parsed = JSON.parse(line) as unknown;
    return typeof parsed === "object" && parsed !== null && "opslog" in parsed;
  } catch {
    return false;
  }
};

interface Run<T> {
  /** The one JSON object the command printed. */
  output: T;
  /** The ops lines it wrote, parsed. */
  ops: Record<string, unknown>[];
}

async function run<T = Record<string, unknown>>(args: string[]): Promise<Run<T>> {
  const from = printed.length;
  await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  const lines = printed.slice(from);
  const outputs = lines.filter((line) => !isOpsLine(line));
  expect(outputs).toHaveLength(1);
  return {
    output: JSON.parse(outputs[0] as string) as T,
    ops: lines.filter(isOpsLine).map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

/** The refusal's message. A refusal writes no ops line. */
async function refusal(args: string[]): Promise<string> {
  const from = printed.length;
  let message: string | undefined;
  try {
    await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  if (message === undefined) throw new Error(`expected ${args[0]} to be refused`);
  expect(printed.slice(from).filter(isOpsLine)).toEqual([]);
  return message;
}

/** The message `fn` throws. */
function thrownBy(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected a refusal");
}

interface Recorded {
  recorded: true;
  checkId: number;
  tenantId: string;
  status: string;
  reviewReasons: string[];
  expiresAt: number | null;
  duplicateOf?: number[];
}
interface Shown {
  tenantId: string;
  state: string;
  latestCheckId: number | null;
  expectLatest: string;
  latest: {
    checkId: number;
    status: string;
    names: { first: string; last: string; full: string | null } | null;
  } | null;
  history: {
    checkId: number;
    status: string;
    reviewReasons: string[];
    events: { kind: string; actor: string; reasonCode: string | null }[];
  }[];
}

function latestOf(tenantId: string): GuardianIdentityCheck {
  const latest = repo.latest(tenantId);
  if (latest === undefined) throw new Error("no identity row");
  return latest;
}

/** A recorded check, through the command; returns its check id. */
async function recorded(tenantId: string, over: Options = {}): Promise<Recorded> {
  return (await run<Recorded>(recordLine(tenantId, over))).output;
}

/** The automatic check's renewal attempt, begun as it writes one when a session opens: no names
 *  and no result yet. `over` replaces any field, the status among them. */
function renewalBegun(
  tenantId: `0x${string}`,
  nullifier: string,
  over: Partial<NewGuardianIdentityCheck> = {},
): GuardianIdentityCheck {
  return repo.append(
    {
      nullifier,
      tenantId,
      provider: "stripe",
      providerRef: "vs_test_0002",
      subject: "session-example",
      status: "started",
      supersedesCheckId: null,
      startedAt: Date.now(),
      completedAt: null,
      expiresAt: null,
      names: null,
      nameHmac: null,
      documentCountry: null,
      documentType: null,
      documentExpired: null,
      liveness: null,
      watchlist: null,
      reviewReasons: [],
      environment: "sandbox",
      synthetic: true,
      operator: null,
      operatorOsUser: null,
      ...over,
    },
    {
      kind: "recorded",
      at: Date.now(),
      actor: "system",
      actorOsUser: null,
      reasonCode: "session_started",
      reason: null,
    },
  );
}

// ── identity:record ───────────────────────────────────────────────────────────────────────────

describe("identity:record", () => {
  test("record without --yes writes nothing and prints the plan", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    const { output, ops } = await run<{
      recorded: boolean;
      latestCheckId: number | null;
      wouldRecord: { status: string; reviewReasons: string[]; provider: string };
      next: string;
    }>(recordLine(guardian, {}, []));

    expect(output.recorded).toBe(false);
    expect(output.latestCheckId).toBeNull();
    expect(output.wouldRecord).toMatchObject({
      status: "passed",
      reviewReasons: [],
      provider: "stripe",
    });
    expect(output.next).toMatch(/--yes/);
    expect(JSON.stringify(output)).not.toMatch(SURNAME);
    expect(ops).toEqual([]);
    expect(repo.list(guardian)).toEqual([]);
  });

  test("record passed stores passed with expires_at three calendar years later (2026-11-10T12:00Z → 2029-11-10T12:00Z)", async () => {
    seedLegacyAccount(db, guardian);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 10, 13) });
    human(guardian, "1001");

    const { output, ops } = await run<Recorded>(
      recordLine(guardian, { "--completed-at": "2026-11-10T12:00Z" }),
    );

    expect(output).toMatchObject({
      recorded: true,
      tenantId: guardian,
      status: "passed",
      reviewReasons: [],
      expiresAt: Date.UTC(2029, 10, 10, 12),
    });
    const row = latestOf(guardian);
    expect(row).toMatchObject({
      checkId: output.checkId,
      status: "passed",
      completedAt: Date.UTC(2026, 10, 10, 12),
      expiresAt: Date.UTC(2029, 10, 10, 12),
      nullifier: "1001",
      provider: "stripe",
      providerRef: "vs_test_0001",
      documentCountry: "FRA",
      documentType: "passport",
      documentExpired: false,
      liveness: "passed",
      watchlist: "clear",
      operator: OPERATOR,
      operatorOsUser: userInfo().username,
    });
    expect(repo.events(output.checkId)).toMatchObject([
      { kind: "recorded", actor: OPERATOR, reasonCode: null },
    ]);
    expect(ops).toEqual([
      expect.objectContaining({
        opslog: "identity_recorded",
        checkId: output.checkId,
        tenant: guardian.slice(0, 10),
        provider: "stripe",
        status: "passed",
        watchlist: "clear",
        country: "FRA",
        operator: OPERATOR,
      }),
    ]);
  });

  test("record refuses a completion time in the future, or one that is not a time with its zone", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const tomorrow = new Date(Date.now() + DAY).toISOString();

    expect(await refusal(recordLine(guardian, { "--completed-at": tomorrow }))).toMatch(
      /^refusing: --completed-at is in the future/,
    );
    expect(await refusal(recordLine(guardian, { "--completed-at": "2026-11-10 12:00" }))).toMatch(
      /^refusing: --completed-at must be an ISO-8601 time/,
    );
    expect(await refusal(recordLine(guardian, { "--completed-at": "2026-02-30T12:00Z" }))).toMatch(
      /^refusing: --completed-at must be an ISO-8601 time/,
    );
    expect(repo.list(guardian)).toEqual([]);
  });

  test('record with a watchlist hit stores needs_review with ["watchlist_hit"]', async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    const output = await recorded(guardian, { "--watchlist": "hit" });

    expect(output).toMatchObject({ status: "needs_review", reviewReasons: ["watchlist_hit"] });
    expect(latestOf(guardian)).toMatchObject({
      status: "needs_review",
      reviewReasons: ["watchlist_hit"],
    });
  });

  test("record with an expired document and a blocked country stores needs_review with both codes", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    const output = await run<Recorded>(
      recordLine(guardian, { "--country": "prk" }, ["--document-expired", "--yes"]),
    );

    expect(output.output).toMatchObject({
      status: "needs_review",
      reviewReasons: ["document_expired", "country_blocked"],
    });
    expect(latestOf(guardian)).toMatchObject({ documentCountry: "PRK", documentExpired: true });
  });

  test("record with --result needs_review stores the provider's flag", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    const output = await recorded(guardian, { "--result": "needs_review" });

    expect(output).toMatchObject({ status: "needs_review", reviewReasons: ["provider_flag"] });
  });

  test('record with an all-capitals surname stores the title-cased name (identity:show prints "Dupont")', async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    await recorded(guardian, { "--name-full": "JEAN PIERRE DUPONT" });

    const { output, ops } = await run<Shown>(["identity:show", guardian]);

    expect(output.state).toBe("verified");
    expect(output.latest?.names).toEqual({
      first: FIRST,
      last: LAST,
      full: "Jean Pierre Dupont",
    });
    // The only command that prints a name writes no ops line.
    expect(ops).toEqual([]);
  });

  test("an empty or blank --name-full keeps no full name, as the prompt does: record and correct-name", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    await recorded(guardian, { "--name-full": "" });
    await recorded(second, { "--name-full": "   " });
    for (const tenant of [guardian, second])
      expect((await run<Shown>(["identity:show", tenant])).output.latest?.names).toEqual({
        first: FIRST,
        last: LAST,
        full: null,
      });

    await run(
      decisionLine(
        "identity:correct-name",
        guardian,
        latestOf(guardian).checkId,
        "transliteration",
        {
          "--name-first": "Jean-Pierre",
          "--name-last": LAST,
          "--name-full": " ",
        },
      ),
    );
    expect((await run<Shown>(["identity:show", guardian])).output.latest?.names).toEqual({
      first: "Jean-Pierre",
      last: LAST,
      full: null,
    });
  });

  test('record with a CJK name stores needs_review with ["name_rule_failed"]', async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    const output = await recorded(guardian, { "--name-first": "伟", "--name-last": "王" });

    expect(output).toMatchObject({ status: "needs_review", reviewReasons: ["name_rule_failed"] });
  });

  test('record with an empty first name stores needs_review with ["name_rule_failed"]', async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    const output = await recorded(guardian, { "--name-first": "  " });

    expect(output).toMatchObject({ status: "needs_review", reviewReasons: ["name_rule_failed"] });
  });

  test('record with the same hmac and country as another tenant\'s passed row stores needs_review with ["duplicate_identity"]', async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const first = await recorded(guardian);

    const { output } = await run<Recorded>(
      // The same person, the surname typed in another case: the hmac reads the normalised name.
      recordLine(second, { "--name-last": LAST, "--provider-ref": "vs_test_0002" }),
    );

    expect(output).toMatchObject({
      status: "needs_review",
      reviewReasons: ["duplicate_identity"],
      duplicateOf: [first.checkId],
    });
    expect(JSON.stringify(output)).not.toMatch(SURNAME);
  });

  test("a PII key rotation changes no fingerprint: a pass sealed under the old key is found as a duplicate after it, the old key no longer configured", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const first = await recorded(guardian);
    expect(latestOf(guardian).nameHmac).toBe(nameHmac(FINGERPRINT, FIRST, LAST));
    // The rotation, and the old key dropped altogether: the lookup reads no PII key.
    process.env.FORMATION_PII_KEY = NEW_PII_KEY;

    const { output } = await run<Recorded>(
      recordLine(second, { "--name-last": LAST, "--provider-ref": "vs_test_0002" }),
    );

    expect(output).toMatchObject({
      status: "needs_review",
      reviewReasons: ["duplicate_identity"],
      duplicateOf: [first.checkId],
    });
    // One fingerprint per name, before and after the rotation.
    expect(latestOf(second).nameHmac).toBe(latestOf(guardian).nameHmac);
    expect(latestOf(second).names?.keyId).toBe(parsePiiKey(NEW_PII_KEY, "FORMATION_PII_KEY").id);
  });

  test("record with --expect-latest none when a row exists refuses", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const first = await recorded(guardian, { "--watchlist": "hit" });

    expect(await refusal(recordLine(guardian, { "--provider-ref": "vs_test_0002" }))).toBe(
      `refusing: the latest identity check of ${guardian} is ${first.checkId}, not none: another operator has written since, or this command came from the shell history. Run identity:show ${guardian} and decide again`,
    );
    expect(repo.list(guardian)).toHaveLength(1);
  });

  test("the same record line replayed after success refuses (expect-latest is stale)", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const line = recordLine(guardian);
    await run(line);

    expect(await refusal(line)).toMatch(
      /^refusing: the latest identity check of .* is 1, not none/,
    );
    expect(repo.list(guardian)).toHaveLength(1);
  });

  test("a renewal pass on a verified guardian is recorded, the guardian stays verified and the expiry moves", async () => {
    seedLegacyAccount(db, guardian);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 5, 1, 13) });
    human(guardian, "1001");
    const first = await recorded(guardian, { "--completed-at": "2026-11-10T12:00Z" });
    expect(first.expiresAt).toBe(Date.UTC(2029, 10, 10, 12));

    const renewal = await recorded(guardian, {
      "--provider-ref": "vs_test_0002",
      "--completed-at": "2027-06-01T12:00Z",
      "--expect-latest": String(first.checkId),
    });

    expect(renewal).toMatchObject({
      status: "passed",
      reviewReasons: [],
      // From the new completion, three calendar years on.
      expiresAt: Date.UTC(2030, 5, 1, 12),
    });
    expect(latestOf(guardian)).toMatchObject({
      checkId: renewal.checkId,
      providerRef: "vs_test_0002",
      // The renewal names the pass it replaces; a first check names none.
      supersedesCheckId: first.checkId,
    });
    expect(repo.findById(first.checkId)?.supersedesCheckId).toBeNull();
    expect(showIdentity(db, config(), guardian)).toMatchObject({
      state: "verified",
      latestCheckId: renewal.checkId,
    });
  });

  test("a renewal must complete after the current pass: the same time or an earlier one is refused", async () => {
    seedLegacyAccount(db, guardian);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 5, 1, 13) });
    human(guardian, "1001");
    const first = await recorded(guardian, { "--completed-at": "2026-11-10T12:00Z" });
    const AFTER =
      "refusing: a renewal must complete after the current pass (2026-11-10T12:00:00.000Z)";

    for (const completedAt of ["2026-11-10T12:00Z", "2026-11-10T13:00+02:00", "2026-06-01T12:00Z"])
      expect(
        await refusal(
          recordLine(guardian, {
            "--provider-ref": "vs_test_0002",
            "--completed-at": completedAt,
            "--expect-latest": String(first.checkId),
          }),
        ),
        completedAt,
      ).toBe(AFTER);
    // The dry run refuses what the write would.
    expect(
      await refusal(
        recordLine(
          guardian,
          {
            "--provider-ref": "vs_test_0002",
            "--completed-at": "2026-11-10T12:00Z",
            "--expect-latest": String(first.checkId),
          },
          [],
        ),
      ),
    ).toBe(AFTER);
    expect(repo.list(guardian)).toHaveLength(1);
  });

  test("no pass is recorded already expired: a completion three years or more ago is refused", async () => {
    seedLegacyAccount(db, guardian);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2029, 10, 10, 12) });
    human(guardian, "1001");
    const EXPIRED = "refusing: --completed-at is so old that this pass would already be expired";

    // Three calendar years to the millisecond: the expiry is now, not in the future.
    expect(await refusal(recordLine(guardian, { "--completed-at": "2026-11-10T12:00Z" }))).toBe(
      EXPIRED,
    );
    expect(await refusal(recordLine(guardian, { "--completed-at": "2025-01-01T00:00Z" }))).toBe(
      EXPIRED,
    );
    // Held to it whatever the pass lands as: a watchlist hit too.
    expect(
      await refusal(
        recordLine(guardian, { "--completed-at": "2026-11-10T12:00Z", "--watchlist": "hit" }),
      ),
    ).toBe(EXPIRED);
    expect(repo.list(guardian)).toEqual([]);
    // A millisecond later the pass is in date for a millisecond, and is recorded.
    const recordedPass = await recorded(guardian, { "--completed-at": "2026-11-10T12:00:00.001Z" });
    expect(recordedPass).toMatchObject({ status: "passed" });
  });

  test("a renewal pass is held to every rule of a pass, the duplicate check included", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 5, 1, 13) });
    human(guardian, "1001");
    human(second, "1002");
    const held = await recorded(guardian);
    const own = await recorded(second, {
      "--name-first": "Ana",
      "--name-last": "Example",
      "--completed-at": "2026-11-10T12:00Z",
    });

    // The second guardian renews under the name another account's current pass holds.
    const renewal = await recorded(second, {
      "--provider-ref": "vs_test_0002",
      "--completed-at": "2027-06-01T12:00Z",
      "--expect-latest": String(own.checkId),
    });

    expect(renewal).toMatchObject({
      status: "needs_review",
      reviewReasons: ["duplicate_identity"],
      duplicateOf: [held.checkId],
    });
  });

  test("a failed or needs_review result on a verified guardian is refused", async () => {
    seedLegacyAccount(db, guardian);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 10, 13) });
    human(guardian, "1001");
    const first = await recorded(guardian, { "--completed-at": "2026-11-10T12:00Z" });
    const VERIFIED =
      "refusing: the guardian is verified until 2029-11-10; a renewal records --result passed; use identity:correct-name for a name, or identity:revoke first for a failed check or a review";

    expect(
      await refusal(
        recordLine(guardian, {
          "--provider-ref": "vs_test_0002",
          "--result": "needs_review",
          "--expect-latest": String(first.checkId),
        }),
      ),
    ).toBe(VERIFIED);
    expect(
      await refusal(
        recordLine(guardian, {
          "--provider-ref": "vs_test_0002",
          "--result": "failed",
          "--name-first": null,
          "--name-last": null,
          "--watchlist": null,
          "--reason-code": "selfie_mismatch",
          "--reason": REASON,
          "--expect-latest": String(first.checkId),
        }),
      ),
    ).toBe(VERIFIED);
    expect(repo.list(guardian)).toHaveLength(1);
  });

  test("while a renewal is under way the guardian is still verified, and the refusal names the pass's expiry", async () => {
    seedLegacyAccount(db, guardian);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 10, 13) });
    human(guardian, "1001");
    await recorded(guardian, { "--completed-at": "2026-11-10T12:00Z" });
    const begun = renewalBegun(guardian, "1001");

    expect(
      await refusal(
        recordLine(guardian, {
          "--provider-ref": "vs_test_0003",
          "--result": "needs_review",
          "--expect-latest": String(begun.checkId),
        }),
      ),
    ).toBe(
      "refusing: the guardian is verified until 2029-11-10; a renewal records --result passed; use identity:correct-name for a name, or identity:revoke first for a failed check or a review",
    );
    expect(repo.list(guardian)).toHaveLength(2);
  });

  test("record failed with --name-first refuses", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    expect(
      await refusal(
        recordLine(guardian, {
          "--result": "failed",
          "--name-last": null,
          "--reason-code": "other",
          "--reason": REASON,
        }),
      ),
    ).toMatch(/^refusing: --name-first is not taken with --result failed/);
    expect(repo.list(guardian)).toEqual([]);
  });

  test("record failed stores failed without names, its reason code on the event; without --reason-code it refuses", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const failedLine = (over: Options) =>
      recordLine(guardian, {
        "--result": "failed",
        "--name-first": null,
        "--name-last": null,
        "--watchlist": null,
        "--reason-code": "document_expired",
        "--reason": REASON,
        ...over,
      });

    expect(await refusal(failedLine({ "--reason-code": null }))).toBe(
      "refusing: --result failed needs --reason-code",
    );
    const { output } = await run<Recorded>(failedLine({}));

    expect(output).toMatchObject({ status: "failed", reviewReasons: [], expiresAt: null });
    const row = latestOf(guardian);
    expect(row).toMatchObject({ status: "failed", names: null, nameHmac: null });
    expect(repo.events(row.checkId)).toMatchObject([
      { kind: "recorded", reasonCode: "document_expired", reason: REASON },
    ]);
  });

  test("record without a World row for the guardian action refuses", async () => {
    seedLegacyAccount(db, guardian);
    expect(await refusal(recordLine(guardian))).toBe(
      "refusing: the account has no World ID verification",
    );
  });

  test("a tenant id that is not an address is refused; a lower-case one is recorded under its checksummed spelling", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    expect(await refusal(recordLine("not-an-address"))).toBe(
      "refusing: not-an-address is neither a wallet address nor an account id",
    );
    const { output } = await run<Recorded>(recordLine(guardian.toLowerCase()));

    expect(output.tenantId).toBe(guardian);
    expect(latestOf(guardian).checkId).toBe(output.checkId);
  });

  test("on a sandbox database record writes synthetic = 1", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    await recorded(guardian);

    expect(db.prepare("SELECT environment, synthetic FROM guardian_identity_checks").all()).toEqual(
      [{ environment: "sandbox", synthetic: 1 }],
    );
  });

  test("on production a tenant whose World row is a waiver is refused", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001", "waiver");
    const production = config({ arcNetwork: "mainnet" });

    expect(thrownBy(() => recordIdentity(db, production, guardian, recordOpts()))).toBe(
      "refusing: the account has no production World ID verification",
    );
    expect(repo.list(guardian)).toEqual([]);
  });

  test("on production a verified human's check is recorded as production, not synthetic; the sandbox provider is refused", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const production = config({ arcNetwork: "mainnet" });

    expect(
      thrownBy(() => recordIdentity(db, production, guardian, recordOpts({ provider: "sandbox" }))),
    ).toBe("refusing: --provider sandbox is not taken on production");
    recordIdentity(db, production, guardian, recordOpts());

    expect(latestOf(guardian)).toMatchObject({
      status: "passed",
      environment: "production",
      synthetic: false,
      nullifier: "1001",
    });
  });

  test("on production a passed check needs the sanctions search and the face match; a review does not", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const production = config({ arcNetwork: "mainnet" });
    const NEEDS_SEARCH =
      "refusing: on production a passed check needs the sanctions search: --watchlist clear or hit";
    const NEEDS_LIVENESS = "refusing: on production a passed check needs --liveness passed";

    expect(
      thrownBy(() =>
        recordIdentity(db, production, guardian, recordOpts({ watchlist: "not_run" })),
      ),
    ).toBe(NEEDS_SEARCH);
    for (const liveness of [undefined, "failed", "not_run"])
      expect(
        thrownBy(() => recordIdentity(db, production, guardian, recordOpts({ liveness }))),
      ).toBe(NEEDS_LIVENESS);
    expect(repo.list(guardian)).toEqual([]);

    recordIdentity(
      db,
      production,
      guardian,
      recordOpts({ result: "needs_review", liveness: "not_run", watchlist: "not_run" }),
    );
    expect(latestOf(guardian)).toMatchObject({
      status: "needs_review",
      reviewReasons: ["provider_flag"],
    });
  });

  test("on a sandbox deployment a passed check needs neither", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    const output = await recorded(guardian, { "--liveness": null, "--watchlist": "not_run" });

    expect(output).toMatchObject({ status: "passed", reviewReasons: [] });
  });

  test("record failed takes only a failure reason code", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const failedLine = (reasonCode: string) =>
      recordLine(guardian, {
        "--result": "failed",
        "--name-first": null,
        "--name-last": null,
        "--reason-code": reasonCode,
        "--reason": "stripe requires_input: selfie_face_mismatch",
      });

    expect(await refusal(failedLine("watchlist_confirmed"))).toBe(
      "refusing: --reason-code must be one of document_unverified, document_expired, selfie_mismatch, consent_declined, abandoned, other",
    );
    await run(failedLine("selfie_mismatch"));

    expect(repo.events(latestOf(guardian).checkId)).toMatchObject([
      { kind: "recorded", reasonCode: "selfie_mismatch" },
    ]);
  });

  test("no operator may write under the name the sweep writes under", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");

    expect(await refusal(recordLine(guardian, { "--operator": "system" }))).toBe(RESERVED_SYSTEM);
    const review = await recorded(guardian, { "--watchlist": "hit" });
    expect(
      await refusal(
        decisionLine("identity:refuse", guardian, review.checkId, "watchlist_confirmed", {
          "--operator": "system",
        }),
      ),
    ).toBe(RESERVED_SYSTEM);
  });

  test("every command that encrypts or decrypts refuses without FORMATION_PII_KEY", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    await recorded(guardian, { "--watchlist": "hit" });
    Reflect.deleteProperty(process.env, "FORMATION_PII_KEY");
    const NO_KEY = "refusing: FORMATION_PII_KEY is not set on this deployment";

    expect(await refusal(recordLine(second))).toBe(NO_KEY);
    expect(await refusal(["identity:show", guardian])).toBe(NO_KEY);
    expect(
      await refusal(decisionLine("identity:accept", guardian, 1, "watchlist_false_positive")),
    ).toBe(NO_KEY);
    expect(
      await refusal(
        decisionLine("identity:correct-name", guardian, 1, "transliteration", {
          "--name-first": FIRST,
          "--name-last": LAST,
        }),
      ),
    ).toBe(NO_KEY);
  });
});

test("the commands that fingerprint a name refuse without the fingerprint key in the configuration", () => {
  seedLegacyAccount(db, guardian);
  human(guardian, "1001");
  // A configuration the boot would refuse: the PII key without the fingerprint key.
  const loaded = config();
  const noFingerprint = config({ identity: { ...loaded.identity, nameHmacKey: undefined } });

  expect(thrownBy(() => recordIdentity(db, noFingerprint, guardian, recordOpts()))).toBe(
    "refusing: IDENTITY_NAME_HMAC_KEY is not set on this deployment",
  );
  expect(repo.list(guardian)).toEqual([]);
});

// ── identity:accept, identity:refuse, identity:revoke ─────────────────────────────────────────

describe("the decisions", () => {
  test("accept from needs_review appends passed and show reads verified", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--watchlist": "hit" });

    const { output, ops } = await run<Recorded & { supersedesCheckId: number }>(
      decisionLine("identity:accept", guardian, review.checkId, "watchlist_false_positive"),
    );

    expect(output).toMatchObject({
      recorded: true,
      status: "passed",
      supersedesCheckId: review.checkId,
      reviewReasons: [],
    });
    const before = repo.findById(review.checkId) as GuardianIdentityCheck;
    const row = latestOf(guardian);
    expect(row).toMatchObject({
      status: "passed",
      supersedesCheckId: review.checkId,
      providerRef: before.providerRef,
      completedAt: before.completedAt,
      expiresAt: before.expiresAt,
      documentCountry: "FRA",
      watchlist: "hit",
      nameHmac: before.nameHmac,
      operator: OPERATOR,
    });
    // Sealed again: a new IV, the same names.
    expect(row.names?.first.iv.equals(before.names?.first.iv as Buffer)).toBe(false);
    expect(repo.events(row.checkId)).toMatchObject([
      { kind: "accepted", actor: OPERATOR, reasonCode: "watchlist_false_positive", reason: REASON },
    ]);
    expect(ops).toEqual([
      expect.objectContaining({
        opslog: "identity_accepted",
        checkId: row.checkId,
        supersedes: review.checkId,
        status: "passed",
        reasonCode: "watchlist_false_positive",
        operator: OPERATOR,
      }),
    ]);

    const shown = (await run<Shown>(["identity:show", guardian])).output;
    expect(shown.state).toBe("verified");
    expect(shown.latest?.names).toEqual({ first: FIRST, last: LAST, full: null });
    expect(shown.history.map((h) => [h.checkId, h.status, h.reviewReasons])).toEqual([
      [review.checkId, "needs_review", ["watchlist_hit"]],
      [row.checkId, "passed", []],
    ]);
  });

  test("accept refuses a reason code outside the list, and a latest row that is not a review", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--watchlist": "hit" });

    expect(
      await refusal(decisionLine("identity:accept", guardian, review.checkId, "fraud")),
    ).toMatch(/^refusing: --reason-code must be one of provider_flag_cleared, /);
    await run(
      decisionLine("identity:accept", guardian, review.checkId, "watchlist_false_positive"),
    );
    expect(
      await refusal(
        decisionLine("identity:accept", guardian, review.checkId + 1, "watchlist_false_positive"),
      ),
    ).toBe(
      `refusing: the latest identity check of ${guardian} is passed: only a needs_review check is accepted`,
    );
  });

  test("accept is refused while another account's passed check holds the same name and document country", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const review = await recorded(guardian, { "--watchlist": "hit" });
    // A review is no one's verified identity, so the second account passes clean.
    const clean = await recorded(second, { "--provider-ref": "vs_test_0002" });
    expect(clean.status).toBe("passed");

    const refused = await refusal(
      decisionLine("identity:accept", guardian, review.checkId, "watchlist_false_positive"),
    );

    expect(refused).toBe(
      `refusing: another account holds a verified identity with the same name and document country (checks ${clean.checkId}): refuse this one with duplicate_identity, or revoke the other first`,
    );
    expect(refused).not.toMatch(SURNAME);
    expect(latestOf(guardian).checkId).toBe(review.checkId);
    await run(decisionLine("identity:refuse", guardian, review.checkId, "duplicate_identity"));
    expect(latestOf(guardian).status).toBe("failed");
  });

  test("accept and refuse each take only their own decision codes", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--watchlist": "hit" });

    expect(
      await refusal(
        decisionLine("identity:accept", guardian, review.checkId, "watchlist_confirmed"),
      ),
    ).toBe(
      "refusing: --reason-code must be one of provider_flag_cleared, watchlist_false_positive, other",
    );
    expect(
      await refusal(
        decisionLine("identity:refuse", guardian, review.checkId, "watchlist_false_positive"),
      ),
    ).toBe(
      "refusing: --reason-code must be one of watchlist_confirmed, country_blocked, document_expired, duplicate_identity, name_rule_failed, other",
    );
    expect(repo.list(guardian)).toHaveLength(1);
  });

  test("accept after a key rotation seals the names under the new key, and the fingerprint is the same", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--watchlist": "hit" });
    const before = latestOf(guardian);
    const oldKey = parsePiiKey(PII_KEY, "FORMATION_PII_KEY");
    const newKey = parsePiiKey(NEW_PII_KEY, "FORMATION_PII_KEY");
    expect(before.names?.keyId).toBe(oldKey.id);
    process.env.FORMATION_PII_KEY = NEW_PII_KEY;
    process.env.FORMATION_PII_KEY_PREVIOUS = PII_KEY;

    await run(
      decisionLine("identity:accept", guardian, review.checkId, "watchlist_false_positive"),
    );

    const row = latestOf(guardian);
    expect(row.names?.keyId).toBe(newKey.id);
    // Computed again from the decrypted names, under the fingerprint secret: the same digest.
    expect(row.nameHmac).toBe(nameHmac(FINGERPRINT, FIRST, LAST));
    expect(row.nameHmac).toBe(before.nameHmac);
    expect((await run<Shown>(["identity:show", guardian])).output).toMatchObject({
      state: "verified",
      latest: { names: { first: FIRST, last: LAST, full: null } },
    });
  });

  test("accept after a key rotation finds a pass sealed under the previous key as a duplicate: the fingerprint did not change", async () => {
    seedLegacyAccount(db, second);
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    human(second, "1002");
    // The review comes first, so the other account's pass is recorded clean.
    const review = await recorded(second, {
      "--watchlist": "hit",
      "--provider-ref": "vs_test_0002",
    });
    const held = await recorded(guardian);
    expect(held.status).toBe("passed");
    process.env.FORMATION_PII_KEY = NEW_PII_KEY;
    process.env.FORMATION_PII_KEY_PREVIOUS = PII_KEY;

    expect(
      await refusal(
        decisionLine("identity:accept", second, review.checkId, "watchlist_false_positive"),
      ),
    ).toMatch(
      new RegExp(
        `^refusing: another account holds a verified identity .*\\(checks ${held.checkId}\\)`,
      ),
    );
    expect(latestOf(second).checkId).toBe(review.checkId);
  });

  test("refuse appends failed without names", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--watchlist": "hit" });

    const { output } = await run<Recorded>(
      decisionLine("identity:refuse", guardian, review.checkId, "watchlist_confirmed"),
    );

    expect(output).toMatchObject({ status: "failed" });
    const row = latestOf(guardian);
    expect(row).toMatchObject({
      status: "failed",
      supersedesCheckId: review.checkId,
      names: null,
      nameHmac: null,
      expiresAt: null,
    });
    expect(repo.events(row.checkId)).toMatchObject([
      { kind: "refused", reasonCode: "watchlist_confirmed" },
    ]);
    expect((await run<Shown>(["identity:show", guardian])).output).toMatchObject({
      state: "failed",
      latest: { names: null },
    });
  });

  test("revoke from passed appends revoked", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const passed = await recorded(guardian);

    const { output, ops } = await run<Recorded>(
      decisionLine("identity:revoke", guardian, passed.checkId, "fraud"),
    );

    expect(output).toMatchObject({ status: "revoked" });
    expect(latestOf(guardian)).toMatchObject({
      status: "revoked",
      supersedesCheckId: passed.checkId,
      names: null,
    });
    expect(ops).toEqual([
      expect.objectContaining({ opslog: "identity_revoked", reasonCode: "fraud" }),
    ]);
    // Revoked: a new check may now be recorded.
    expect(
      await refusal(decisionLine("identity:revoke", guardian, passed.checkId + 1, "fraud")),
    ).toBe(
      `refusing: the latest identity check of ${guardian} is revoked: only a passed check, or the pass a renewal under way still counts, is revoked`,
    );
  });

  test("revoke during a renewal under way revokes the pass the renewal rule still counts: the state reads revoked", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const passed = await recorded(guardian);
    const begun = renewalBegun(guardian, "1001");
    expect((await run<Shown>(["identity:show", guardian])).output.state).toBe("verified");

    // --expect-latest still names the latest row, the attempt: the pass's id is a stale view.
    expect(
      await refusal(decisionLine("identity:revoke", guardian, passed.checkId, "fraud")),
    ).toMatch(/^refusing: the latest identity check of .* is \d+, not \d+/);
    const { output, ops } = await run<Recorded>(
      decisionLine("identity:revoke", guardian, begun.checkId, "fraud"),
    );

    expect(output).toMatchObject({ status: "revoked", supersedesCheckId: passed.checkId });
    expect(latestOf(guardian)).toMatchObject({
      status: "revoked",
      supersedesCheckId: passed.checkId,
      providerRef: "vs_test_0001",
      names: null,
    });
    expect(ops).toEqual([
      expect.objectContaining({
        opslog: "identity_revoked",
        supersedes: passed.checkId,
        reasonCode: "fraud",
      }),
    ]);
    expect((await run<Shown>(["identity:show", guardian])).output.state).toBe("revoked");
  });

  test("revoke during a renewal refuses when no pass counts: the pass expired, or the review found a sanctions hit", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 10, 13) });
    human(guardian, "1001");
    human(second, "1002");
    await recorded(guardian, { "--completed-at": "2026-11-10T12:00Z" });
    await recorded(second, {
      "--name-first": "Ana",
      "--name-last": "Example",
      "--completed-at": "2026-11-10T12:00Z",
    });
    // The second guardian's renewal went to review for a sanctions hit: it decides.
    const hit = renewalBegun(second, "1002", {
      status: "needs_review",
      completedAt: Date.now(),
      watchlist: "hit",
      reviewReasons: ["watchlist_hit"],
    });
    expect(
      await refusal(decisionLine("identity:revoke", second, hit.checkId, "watchlist_confirmed")),
    ).toBe(
      `refusing: the latest identity check of ${second} is needs_review: only a passed check, or the pass a renewal under way still counts, is revoked`,
    );

    // The first guardian's pass expires while an attempt is open.
    vi.setSystemTime(Date.UTC(2029, 10, 10, 13));
    const begun = renewalBegun(guardian, "1001");
    expect((await run<Shown>(["identity:show", guardian])).output.state).toBe("pending");
    expect(await refusal(decisionLine("identity:revoke", guardian, begun.checkId, "fraud"))).toBe(
      `refusing: the latest identity check of ${guardian} is started: only a passed check, or the pass a renewal under way still counts, is revoked`,
    );
    expect(repo.list(guardian)).toHaveLength(2);
    expect(repo.list(second)).toHaveLength(2);
  });

  test("a decision without --yes writes nothing", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--watchlist": "hit" });

    const { output, ops } = await run<{ recorded: boolean; wouldRecord: { status: string } }>(
      decisionLine("identity:refuse", guardian, review.checkId, "watchlist_confirmed", {}, false),
    );

    expect(output).toMatchObject({ recorded: false, wouldRecord: { status: "failed" } });
    expect(ops).toEqual([]);
    expect(repo.list(guardian)).toHaveLength(1);
  });
});

// ── identity:correct-name ─────────────────────────────────────────────────────────────────────

describe("identity:correct-name", () => {
  test("correct-name from a name_rule_failed review lands passed", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--name-first": "伟", "--name-last": "王" });

    const { output } = await run<Recorded>(
      decisionLine("identity:correct-name", guardian, review.checkId, "other_script", {
        "--name-first": "Wei",
        "--name-last": "WANG",
      }),
    );

    expect(output).toMatchObject({ status: "passed", reviewReasons: [] });
    const row = latestOf(guardian);
    expect(row.nameHmac).not.toBe(
      (repo.findById(review.checkId) as GuardianIdentityCheck).nameHmac,
    );
    expect(repo.events(row.checkId)).toMatchObject([
      { kind: "name_corrected", reasonCode: "other_script" },
    ]);
    expect((await run<Shown>(["identity:show", guardian])).output.latest?.names).toEqual({
      first: "Wei",
      last: "Wang",
      full: null,
    });
  });

  test("correct-name keeps the review's other reasons, and refuses a name that breaks the rule", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, {
      "--name-first": "伟",
      "--name-last": "王",
      "--watchlist": "hit",
    });

    expect(
      await refusal(
        decisionLine("identity:correct-name", guardian, review.checkId, "other_script", {
          "--name-first": "Wei",
          "--name-last": "Wang3",
        }),
      ),
    ).toMatch(/^refusing: the corrected name breaks the name rule: name /);
    const { output } = await run<Recorded>(
      decisionLine("identity:correct-name", guardian, review.checkId, "other_script", {
        "--name-first": "Wei",
        "--name-last": "Wang",
      }),
    );

    expect(output).toMatchObject({ status: "needs_review", reviewReasons: ["watchlist_hit"] });
  });

  test("correct-name to a name another tenant's passed check holds lands needs_review with duplicate_identity", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    await recorded(guardian);
    const typo = await recorded(second, {
      "--name-last": "Dupond",
      "--provider-ref": "vs_test_0002",
    });

    const { output } = await run<Recorded>(
      decisionLine("identity:correct-name", second, typo.checkId, "transliteration", {
        "--name-first": FIRST,
        "--name-last": LAST,
      }),
    );

    expect(output).toMatchObject({ status: "needs_review", reviewReasons: ["duplicate_identity"] });
  });

  test("a correction of a valid pass that lands in review ends the pass: show reads needs_review, and the refusal of that review reads failed", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    await recorded(guardian);
    const pass = await recorded(second, {
      "--name-last": "Dupond",
      "--provider-ref": "vs_test_0002",
    });
    expect((await run<Shown>(["identity:show", second])).output.state).toBe("verified");

    const { output } = await run<Recorded>(
      decisionLine("identity:correct-name", second, pass.checkId, "transliteration", {
        "--name-first": FIRST,
        "--name-last": LAST,
      }),
    );
    expect(output).toMatchObject({
      status: "needs_review",
      reviewReasons: ["duplicate_identity"],
      supersedesCheckId: pass.checkId,
    });
    expect((await run<Shown>(["identity:show", second])).output).toMatchObject({
      state: "needs_review",
      countsAtTheDoors: false,
    });

    await run(decisionLine("identity:refuse", second, output.checkId, "duplicate_identity"));
    expect((await run<Shown>(["identity:show", second])).output).toMatchObject({
      state: "failed",
      countsAtTheDoors: false,
    });
  });

  test("correct-name after a key rotation finds a pass sealed under the old key as a duplicate, the old key no longer configured", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    await recorded(guardian);
    const typo = await recorded(second, {
      "--name-last": "Dupond",
      "--provider-ref": "vs_test_0002",
    });
    // The rotation, the old key dropped: correct-name decrypts nothing, and the lookup reads no
    // PII key.
    process.env.FORMATION_PII_KEY = NEW_PII_KEY;

    const { output } = await run<Recorded>(
      decisionLine("identity:correct-name", second, typo.checkId, "transliteration", {
        "--name-first": FIRST,
        "--name-last": LAST,
      }),
    );

    expect(output).toMatchObject({ status: "needs_review", reviewReasons: ["duplicate_identity"] });
  });

  test("correct-name without --name-full keeps no full name", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const passed = await recorded(guardian, { "--name-full": "JEAN PIERRE DUPONT" });

    await run(
      decisionLine("identity:correct-name", guardian, passed.checkId, "transliteration", {
        "--name-first": "Jean-Pierre",
        "--name-last": LAST,
      }),
    );

    expect((await run<Shown>(["identity:show", guardian])).output.latest?.names).toEqual({
      first: "Jean-Pierre",
      last: LAST,
      full: null,
    });
  });

  test("correct-name refuses a check whose names were erased", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const passed = await recorded(guardian);
    repo.eraseNames(passed.checkId, Date.now(), {
      kind: "names_erased",
      at: Date.now(),
      actor: "system",
      actorOsUser: null,
      reasonCode: "unused",
      reason: null,
    });

    expect(
      await refusal(
        decisionLine("identity:correct-name", guardian, passed.checkId, "transliteration", {
          "--name-first": FIRST,
          "--name-last": LAST,
        }),
      ),
    ).toBe(
      `refusing: the names of check ${passed.checkId} were erased: record a new check instead`,
    );
  });
});

// ── no pass lands already expired ─────────────────────────────────────────────────────────────

test("identity:accept and identity:correct-name never land a pass that is already expired; a correction that stays in review still goes through", async () => {
  seedLegacyAccount(db, guardian);
  seedLegacyAccount(db, second);
  seedLegacyAccount(db, third);
  const RECORDED_AT = Date.UTC(2026, 10, 10, 12);
  /** Every check below is recorded at RECORDED_AT and expires three calendar years later. */
  const EXPIRY = Date.UTC(2029, 10, 10, 12);
  const EXPIRED = "refusing: this check would already be expired: record a new check";
  vi.useFakeTimers({ toFake: ["Date"], now: RECORDED_AT });
  human(guardian, "1001");
  human(second, "1002");
  human(third, "1003");
  // A review on two reasons, a review on the name alone, and a pass.
  const review = await recorded(guardian, {
    "--name-first": "伟",
    "--name-last": "王",
    "--watchlist": "hit",
  });
  expect(review).toMatchObject({
    reviewReasons: ["watchlist_hit", "name_rule_failed"],
    expiresAt: EXPIRY,
  });
  const nameReview = await recorded(second, { "--name-first": "明", "--name-last": "李" });
  expect(nameReview).toMatchObject({ reviewReasons: ["name_rule_failed"], expiresAt: EXPIRY });
  const pass = await recorded(third);
  expect(pass).toMatchObject({ status: "passed", expiresAt: EXPIRY });

  // One millisecond before the expiry, a correction still lands passed.
  vi.setSystemTime(EXPIRY - 1);
  const corrected = await run<Recorded>(
    decisionLine("identity:correct-name", third, pass.checkId, "transliteration", {
      "--name-first": FIRST,
      "--name-last": "DUPONT-EXAMPLE",
    }),
  );
  expect(corrected.output).toMatchObject({ status: "passed", expiresAt: EXPIRY });

  // At the expiry, no decision lands a pass: the dry run refuses what the write would.
  vi.setSystemTime(EXPIRY);
  const rowsBefore = [guardian, second, third].map((t) => repo.list(t).length);
  expect(
    await refusal(
      decisionLine("identity:accept", guardian, review.checkId, "watchlist_false_positive"),
    ),
  ).toBe(EXPIRED);
  expect(
    await refusal(
      decisionLine(
        "identity:accept",
        guardian,
        review.checkId,
        "watchlist_false_positive",
        {},
        false,
      ),
    ),
  ).toBe(EXPIRED);
  expect(
    await refusal(
      decisionLine("identity:correct-name", second, nameReview.checkId, "other_script", {
        "--name-first": "Ming",
        "--name-last": "LI",
      }),
    ),
  ).toBe(EXPIRED);
  expect(
    await refusal(
      decisionLine("identity:correct-name", third, corrected.output.checkId, "transliteration", {
        "--name-first": FIRST,
        "--name-last": LAST,
      }),
    ),
  ).toBe(EXPIRED);
  expect([guardian, second, third].map((t) => repo.list(t).length)).toEqual(rowsBefore);

  // A correction that leaves the review open lands no pass, and is taken; its acceptance is not.
  const stillInReview = await run<Recorded>(
    decisionLine("identity:correct-name", guardian, review.checkId, "other_script", {
      "--name-first": "Wei",
      "--name-last": "WANG",
    }),
  );
  expect(stillInReview.output).toMatchObject({
    status: "needs_review",
    reviewReasons: ["watchlist_hit"],
  });
  expect(
    await refusal(
      decisionLine(
        "identity:accept",
        guardian,
        stillInReview.output.checkId,
        "watchlist_false_positive",
      ),
    ),
  ).toBe(EXPIRED);
  expect(latestOf(guardian).checkId).toBe(stillInReview.output.checkId);
});

// ── the guardian's name, confirmed against the document ──────────────────────────────────────

describe("a name that differs from the document's", () => {
  test("record --name-mismatch stores needs_review with name_mismatch, for a pass or a review; a failed check refuses it", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    seedLegacyAccount(db, third);
    human(guardian, "1001");
    human(second, "1002");

    const passed = await run<Recorded>(recordLine(guardian, {}, ["--name-mismatch", "--yes"]));
    expect(passed.output).toMatchObject({
      status: "needs_review",
      reviewReasons: ["name_mismatch"],
    });
    const review = await run<Recorded>(
      recordLine(second, { "--result": "needs_review", "--name-first": "Ana" }, [
        "--name-mismatch",
        "--yes",
      ]),
    );
    expect(review.output).toMatchObject({
      status: "needs_review",
      reviewReasons: ["provider_flag", "name_mismatch"],
    });
    expect(
      await refusal(
        recordLine(
          third,
          {
            "--result": "failed",
            "--name-first": null,
            "--name-last": null,
            "--watchlist": null,
            "--reason-code": "other",
            "--reason": REASON,
          },
          ["--name-mismatch", "--yes"],
        ),
      ),
    ).toBe(
      "refusing: --name-mismatch is not taken with --result failed: a failed check keeps no name",
    );
  });

  test("on production identity:correct-name resolves a mismatch to passed when every other rule holds", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const cfg = config({ arcNetwork: "mainnet" });
    recordIdentity(db, cfg, guardian, recordOpts({ nameMismatch: true }));
    const review = latestOf(guardian);
    expect(review).toMatchObject({
      status: "needs_review",
      reviewReasons: ["name_mismatch"],
      environment: "production",
    });

    correctIdentityName(db, cfg, guardian, {
      operator: OPERATOR,
      expectLatest: String(review.checkId),
      reasonCode: "other",
      reason: REASON,
      yes: true,
      nameFirst: FIRST,
      nameLast: "DUPONT-EXAMPLE",
      watchlist: "clear",
    });

    expect(latestOf(guardian)).toMatchObject({
      status: "passed",
      reviewReasons: [],
      supersedesCheckId: review.checkId,
      environment: "production",
    });
  });

  test("identity:accept refuses a name_mismatch review on every environment, writing nothing; identity:correct-name settles it to passed", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const settledElsewhere =
      "refusing: a name_mismatch review is settled with identity:correct-name, after asking the guardian";

    const review = (await run<Recorded>(recordLine(guardian, {}, ["--name-mismatch", "--yes"])))
      .output;
    expect(review.reviewReasons).toEqual(["name_mismatch"]);
    for (const code of ["provider_flag_cleared", "other"])
      expect(
        await refusal(decisionLine("identity:accept", guardian, review.checkId, code)),
        code,
      ).toBe(settledElsewhere);
    expect(repo.list(guardian).map((row) => [row.checkId, row.status])).toEqual([
      [review.checkId, "needs_review"],
    ]);

    // Settled the one way, the guardian asked: every other rule holds, so it lands passed.
    const corrected = await run<Recorded>(
      decisionLine("identity:correct-name", guardian, review.checkId, "other", {
        "--name-first": FIRST,
        "--name-last": LAST_PRINTED,
      }),
    );
    expect(corrected.output).toMatchObject({
      status: "passed",
      reviewReasons: [],
      supersedesCheckId: review.checkId,
    });
    expect(showIdentity(db, config(), guardian)).toMatchObject({ state: "verified" });

    // On production the same refusal, before anything is written.
    const cfg = config({ arcNetwork: "mainnet" });
    recordIdentity(db, cfg, second, recordOpts({ nameMismatch: true, nameFirst: "Ana" }));
    const held = latestOf(second);
    expect(held).toMatchObject({ reviewReasons: ["name_mismatch"], environment: "production" });
    expect(
      thrownBy(() =>
        reviewIdentity(db, cfg, "accept", second, {
          operator: OPERATOR,
          expectLatest: String(held.checkId),
          reasonCode: "other",
          reason: REASON,
          yes: true,
        }),
      ),
    ).toBe(settledElsewhere);
    expect(repo.list(second)).toHaveLength(1);
  });

  test("identity:correct-name drops name_rule_failed and name_mismatch together, and keeps any other reason", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const both = await run<Recorded>(
      recordLine(guardian, { "--name-first": "伟", "--name-last": "王" }, [
        "--name-mismatch",
        "--yes",
      ]),
    );
    expect(both.output.reviewReasons).toEqual(["name_rule_failed", "name_mismatch"]);
    const corrected = await run<Recorded>(
      decisionLine("identity:correct-name", guardian, both.output.checkId, "other_script", {
        "--name-first": "Wei",
        "--name-last": "WANG",
      }),
    );
    expect(corrected.output).toMatchObject({ status: "passed", reviewReasons: [] });

    const held = await run<Recorded>(
      recordLine(second, { "--watchlist": "hit", "--name-first": "Ana" }, [
        "--name-mismatch",
        "--yes",
      ]),
    );
    const kept = await run<Recorded>(
      decisionLine("identity:correct-name", second, held.output.checkId, "other", {
        "--name-first": "Ana",
        "--name-last": LAST,
      }),
    );
    expect(kept.output).toMatchObject({ status: "needs_review", reviewReasons: ["watchlist_hit"] });
  });

  test("on production identity:correct-name needs the sanctions search on the corrected name, --watchlist clear or hit; without it nothing is written", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const cfg = config({ arcNetwork: "mainnet" });
    recordIdentity(db, cfg, guardian, recordOpts({ nameMismatch: true }));
    const review = latestOf(guardian);
    const correction = (over: Record<string, unknown>) => ({
      operator: OPERATOR,
      expectLatest: String(review.checkId),
      reasonCode: "other",
      reason: REASON,
      yes: true,
      nameFirst: FIRST,
      nameLast: "DUPONT-EXAMPLE",
      ...over,
    });

    expect(thrownBy(() => correctIdentityName(db, cfg, guardian, correction({})))).toBe(
      "refusing: on production identity:correct-name needs the sanctions search on the corrected name: --watchlist clear or hit",
    );
    expect(
      thrownBy(() => correctIdentityName(db, cfg, guardian, correction({ watchlist: "not_run" }))),
    ).toBe("refusing: --watchlist must be one of clear, hit");
    expect(repo.list(guardian)).toHaveLength(1);

    correctIdentityName(db, cfg, guardian, correction({ watchlist: "clear" }));
    expect(latestOf(guardian)).toMatchObject({
      status: "passed",
      watchlist: "clear",
      reviewReasons: [],
    });
  });

  test("a hit on the corrected name lands the correction in review with watchlist_hit, the search written", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const cfg = config({ arcNetwork: "mainnet" });
    recordIdentity(db, cfg, guardian, recordOpts({ nameMismatch: true, result: "needs_review" }));
    const review = latestOf(guardian);
    expect(review).toMatchObject({ reviewReasons: ["provider_flag", "name_mismatch"] });

    correctIdentityName(db, cfg, guardian, {
      operator: OPERATOR,
      expectLatest: String(review.checkId),
      reasonCode: "other",
      reason: REASON,
      yes: true,
      nameFirst: FIRST,
      nameLast: "DUPONT-EXAMPLE",
      watchlist: "hit",
    });
    expect(latestOf(guardian)).toMatchObject({
      status: "needs_review",
      watchlist: "hit",
      reviewReasons: ["provider_flag", "watchlist_hit"],
    });
  });

  test("on a sandbox --watchlist is optional: without it the check's search is carried over, with it the search is written", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const carried = await recorded(guardian, { "--watchlist": "not_run" });
    const settled = await run<Recorded>(
      decisionLine("identity:correct-name", guardian, carried.checkId, "transliteration", {
        "--name-first": FIRST,
        "--name-last": "Dupont-Example",
      }),
    );
    expect(latestOf(guardian)).toMatchObject({ status: "passed", watchlist: "not_run" });
    expect(settled.output.status).toBe("passed");

    const passed = await recorded(second, { "--name-first": "Ana" });
    await run(
      decisionLine("identity:correct-name", second, passed.checkId, "transliteration", {
        "--name-first": "Ana",
        "--name-last": "Dupont-Example",
        "--watchlist": "hit",
      }),
    );
    expect(latestOf(second)).toMatchObject({
      status: "needs_review",
      watchlist: "hit",
      reviewReasons: ["watchlist_hit"],
    });
  });

  test("identity:correct-name's --watchlist says it is the search on the corrected name, required on production", () => {
    const program = buildCli(noChain);
    const options = program.commands.find((c) => c.name() === "identity:correct-name")?.options;
    const help = options?.find((o) => o.long === "--watchlist")?.description ?? "";
    expect(help).toContain("the sanctions search on the corrected name");
    expect(help).toContain("required on production");
  });

  test("the name flags say the name is the guardian's, confirmed against the document", () => {
    const program = buildCli(noChain);
    for (const command of ["identity:record", "identity:correct-name"]) {
      const options = program.commands.find((c) => c.name() === command)?.options ?? [];
      for (const flag of ["--name-first", "--name-last", "--name-full"]) {
        const help = options.find((o) => o.long === flag)?.description ?? "";
        expect(help, `${command} ${flag}`).toContain(
          "as the guardian gave it, confirmed against the document",
        );
      }
    }
  });
});

// ── names read at a prompt, never on the command line ─────────────────────────────────────────

describe("--names-prompt", () => {
  /** Standard input, not a terminal: the lines given, then its end. */
  function piped(text: string): void {
    vi.spyOn(process, "stdin", "get").mockReturnValue(
      Readable.from([text]) as unknown as typeof process.stdin,
    );
  }

  test("identity:record reads the first, last and full names from standard input, one per line, and no ops line or output holds them", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    piped(`${FIRST}\n${LAST_PRINTED}\nJEAN PIERRE DUPONT\n`);

    const { output, ops } = await run<Recorded>(
      recordLine(guardian, { "--name-first": null, "--name-last": null }, [
        "--names-prompt",
        "--yes",
      ]),
    );

    expect(output).toMatchObject({ status: "passed", reviewReasons: [] });
    expect(showIdentity(db, config(), guardian)).toMatchObject({
      latest: { names: { first: FIRST, last: LAST, full: "Jean Pierre Dupont" } },
    });
    for (const text of [JSON.stringify(output), ...ops.map((o) => JSON.stringify(o))])
      expect(text).not.toMatch(SURNAME);
  });

  test("an empty or missing third line keeps no full name; fewer than two lines is refused", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    human(second, "1002");
    piped(`${FIRST}\n${LAST_PRINTED}\n\n`);
    await run(
      recordLine(guardian, { "--name-first": null, "--name-last": null }, [
        "--names-prompt",
        "--yes",
      ]),
    );
    expect(showIdentity(db, config(), guardian)).toMatchObject({
      latest: { names: { first: FIRST, last: LAST, full: null } },
    });

    piped(`${FIRST}`);
    expect(
      await refusal(
        recordLine(second, { "--name-first": null, "--name-last": null }, [
          "--names-prompt",
          "--yes",
        ]),
      ),
    ).toBe("refusing: --names-prompt needs the first name and the last name, one per line");
    expect(repo.list(second)).toEqual([]);
  });

  test("it cannot be combined with a name flag, nor with --result failed", async () => {
    human(guardian, "1001");
    piped(`${FIRST}\n${LAST_PRINTED}\n`);
    for (const [flag, over] of [
      ["--name-first", { "--name-last": null }],
      ["--name-last", { "--name-first": null }],
      ["--name-full", { "--name-first": null, "--name-last": null, "--name-full": "Jean Dupont" }],
    ] as const)
      expect(await refusal(recordLine(guardian, over, ["--names-prompt", "--yes"])), flag).toBe(
        `refusing: --names-prompt cannot be combined with ${flag}: the names are read at the prompt`,
      );
    expect(
      await refusal(
        recordLine(
          guardian,
          {
            "--result": "failed",
            "--name-first": null,
            "--name-last": null,
            "--watchlist": null,
            "--reason-code": "other",
            "--reason": REASON,
          },
          ["--names-prompt", "--yes"],
        ),
      ),
    ).toBe(
      "refusing: --names-prompt is not taken with --result failed: a failed check keeps no name",
    );
    expect(repo.list(guardian)).toEqual([]);
  });

  test("a configuration that refuses is reported before anything is read at the prompt", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--name-first": "伟", "--name-last": "王" });
    const stdin = vi.spyOn(process, "stdin", "get").mockImplementation(() => {
      throw new Error("standard input was read");
    });
    const promptedRecord = recordLine(second, { "--name-first": null, "--name-last": null }, [
      "--names-prompt",
      "--yes",
    ]);
    const promptedCorrection = [
      ...decisionLine("identity:correct-name", guardian, review.checkId, "other_script"),
      "--names-prompt",
    ];

    // No PII key: the commands that seal a name refuse.
    Reflect.deleteProperty(process.env, "FORMATION_PII_KEY");
    const NO_KEY = "refusing: FORMATION_PII_KEY is not set on this deployment";
    expect(await refusal(promptedRecord)).toBe(NO_KEY);
    expect(await refusal(promptedCorrection)).toBe(NO_KEY);
    // A configuration that does not load at all: the PII key without the fingerprint key.
    process.env.FORMATION_PII_KEY = PII_KEY;
    Reflect.deleteProperty(process.env, "IDENTITY_NAME_HMAC_KEY");
    const NO_FINGERPRINT =
      "Invalid config: IDENTITY_NAME_HMAC_KEY is required with FORMATION_PII_KEY: the identity record's duplicate check uses it";
    expect(await refusal(promptedRecord)).toBe(NO_FINGERPRINT);
    expect(await refusal(promptedCorrection)).toBe(NO_FINGERPRINT);

    expect(stdin).not.toHaveBeenCalled();
    expect(repo.list(second)).toEqual([]);
    expect(latestOf(guardian).checkId).toBe(review.checkId);
  });

  test("identity:correct-name reads the corrected names from standard input; without them or the prompt it refuses", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--name-first": "伟", "--name-last": "王" });
    const correctLine = (over: Options, extra: string[]) => [
      ...decisionLine(
        "identity:correct-name",
        guardian,
        review.checkId,
        "other_script",
        over,
        false,
      ),
      ...extra,
    ];

    expect(await refusal(correctLine({}, ["--yes"]))).toBe(
      "refusing: --name-first and --name-last are required, or --names-prompt",
    );
    piped("Wei\nWANG\n");
    expect(await refusal(correctLine({ "--name-first": "Wei" }, ["--names-prompt", "--yes"]))).toBe(
      "refusing: --names-prompt cannot be combined with --name-first: the names are read at the prompt",
    );
    piped("Wei\nWANG\n");
    const { output, ops } = await run<Recorded>(correctLine({}, ["--names-prompt", "--yes"]));

    expect(output).toMatchObject({ status: "passed", reviewReasons: [] });
    expect(showIdentity(db, config(), guardian)).toMatchObject({
      latest: { names: { first: "Wei", last: "Wang", full: null } },
    });
    for (const o of ops) expect(JSON.stringify(o)).not.toMatch(/wei|wang/i);
  });
});

// ── the production pass, however the row is built ─────────────────────────────────────────────

describe("on production a passed row needs the face match, the sanctions search and the name rule, however it is built", () => {
  const production = () => config({ arcNetwork: "mainnet" });
  /** The options of a decision, as commander hands them over. */
  const decided = (expectLatest: number, reasonCode: string) => ({
    operator: OPERATOR,
    expectLatest: String(expectLatest),
    reasonCode,
    reason: REASON,
    yes: true,
  });
  const NO_FACE_MATCH =
    "refusing: on production a passed check needs the face match (--liveness passed), and this check has none: refuse it with identity:refuse and record a new check";
  const NO_SEARCH =
    "refusing: on production a passed check needs the sanctions search (--watchlist clear or hit), and this check has none: refuse it with identity:refuse and record a new check";

  test("accept of a production review recorded with --liveness not_run, or without the sanctions search, is refused", () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const cfg = production();
    recordIdentity(db, cfg, guardian, recordOpts({ result: "needs_review", liveness: "not_run" }));
    recordIdentity(
      db,
      cfg,
      second,
      recordOpts({ result: "needs_review", watchlist: "not_run", nameFirst: "Ana" }),
    );
    const noFace = latestOf(guardian);
    const noSearch = latestOf(second);
    expect(noFace).toMatchObject({ status: "needs_review", environment: "production" });

    expect(
      thrownBy(() =>
        reviewIdentity(
          db,
          cfg,
          "accept",
          guardian,
          decided(noFace.checkId, "provider_flag_cleared"),
        ),
      ),
    ).toBe(NO_FACE_MATCH);
    expect(
      thrownBy(() =>
        reviewIdentity(
          db,
          cfg,
          "accept",
          second,
          decided(noSearch.checkId, "provider_flag_cleared"),
        ),
      ),
    ).toBe(NO_SEARCH);
    // The dry run refuses what the write would.
    expect(
      thrownBy(() =>
        reviewIdentity(db, cfg, "accept", guardian, {
          ...decided(noFace.checkId, "provider_flag_cleared"),
          yes: false,
        }),
      ),
    ).toBe(NO_FACE_MATCH);
    expect(latestOf(guardian).checkId).toBe(noFace.checkId);
    expect(latestOf(second).checkId).toBe(noSearch.checkId);
    // The way out the refusal names.
    reviewIdentity(db, cfg, "refuse", guardian, decided(noFace.checkId, "other"));
    expect(latestOf(guardian).status).toBe("failed");
  });

  test("accept of a name_rule_failed review is refused until identity:correct-name", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const cfg = production();
    recordIdentity(
      db,
      cfg,
      guardian,
      recordOpts({ nameFirst: "伟", nameLast: "王", watchlist: "hit" }),
    );
    const review = latestOf(guardian);
    expect(review.reviewReasons).toEqual(["watchlist_hit", "name_rule_failed"]);

    const refused = thrownBy(() =>
      reviewIdentity(
        db,
        cfg,
        "accept",
        guardian,
        decided(review.checkId, "watchlist_false_positive"),
      ),
    );
    expect(refused).toBe(
      "refusing: on production a passed check needs a name that passes the name rule (name must be written in the Latin script): correct it with identity:correct-name first",
    );
    expect(latestOf(guardian).checkId).toBe(review.checkId);

    correctIdentityName(db, cfg, guardian, {
      ...decided(review.checkId, "other_script"),
      nameFirst: "Wei",
      nameLast: "WANG",
      watchlist: "clear",
    });
    const corrected = latestOf(guardian);
    expect(corrected).toMatchObject({ status: "needs_review", reviewReasons: ["watchlist_hit"] });
    reviewIdentity(
      db,
      cfg,
      "accept",
      guardian,
      decided(corrected.checkId, "watchlist_false_positive"),
    );
    expect(latestOf(guardian)).toMatchObject({ status: "passed", environment: "production" });
  });

  test("correct-name onto passed on production with liveness not_run is refused", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const cfg = production();
    recordIdentity(
      db,
      cfg,
      guardian,
      recordOpts({ result: "needs_review", liveness: "not_run", nameFirst: "伟", nameLast: "王" }),
    );
    const recordedRow = latestOf(guardian);
    expect(recordedRow.reviewReasons).toEqual(["provider_flag", "name_rule_failed"]);
    // A review whose one reason is the name, its face match not run: no command writes it today
    // (such a review carries provider_flag), so it is written straight into the table, as an
    // earlier version could have written it. Its names stay sealed to this tenant.
    const { checkId: _checkId, namesErasedAt: _erased, ...facts } = recordedRow;
    const review = repo.append(
      { ...facts, supersedesCheckId: recordedRow.checkId, reviewReasons: ["name_rule_failed"] },
      {
        kind: "recorded",
        at: Date.now(),
        actor: OPERATOR,
        actorOsUser: null,
        reasonCode: null,
        reason: null,
      },
    );

    expect(
      thrownBy(() =>
        correctIdentityName(db, cfg, guardian, {
          ...decided(review.checkId, "other_script"),
          nameFirst: "Wei",
          nameLast: "Wang",
          watchlist: "clear",
        }),
      ),
    ).toBe(NO_FACE_MATCH);
    expect(latestOf(guardian).checkId).toBe(review.checkId);
  });

  test("on a sandbox nothing changes: a review without the face match or the search is accepted", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, {
      "--result": "needs_review",
      "--liveness": "not_run",
      "--watchlist": "not_run",
    });

    await run(decisionLine("identity:accept", guardian, review.checkId, "provider_flag_cleared"));

    expect(latestOf(guardian)).toMatchObject({ status: "passed", environment: "sandbox" });
  });
});

// ── a decision by hand on an account Novi Corpus admits without World ID ───────────────────────

describe("identity:accept and identity:correct-name on an account Novi Corpus admits without World ID", () => {
  const WARNING =
    "This account is admitted without World ID. After this decision its legal bodies read guardianHumanVerified false: on production that flag counts an identity record only when the provider wrote it.";

  // Both accounts of before, as the backfill writes them: the exception command writes under the
  // wallet's account, and the human record is served through the wallet table.
  beforeEach(() => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
  });

  /** The account admitted as the operator admits it, on production put on the access list first.
   *  Answers the entry's reference, the nullifier of its human record. */
  function admitted(tenantId: `0x${string}`, cfg: Config): string {
    if (cfg.arcNetwork === "mainnet")
      new SqliteAccessListRepository(db).add({
        address: tenantId,
        label: "entry-a",
        at: Date.now() - DAY,
        operator: OPERATOR,
        osUser: "ops",
      });
    addWorldException(db, cfg, tenantId, {
      label: "entry-a",
      reason: "admitted by hand",
      operator: OPERATOR,
      yes: true,
    });
    const reference = store.findByTenant(tenantId, cfg.world?.action ?? "")?.nullifier;
    if (reference === undefined) throw new Error("the account's human record is not served");
    return reference;
  }

  /** The identity row the automatic check's adapter writes (no operator), on `environment`: a
   *  pass, or a review the provider flagged. Its names are the fixture's, sealed under the PII key
   *  this deployment holds. */
  function automaticRow(
    tenantId: `0x${string}`,
    nullifier: string,
    status: "passed" | "needs_review",
    environment: "sandbox" | "production",
  ): GuardianIdentityCheck {
    const at = Date.now() - 30 * DAY;
    return repo.append(
      {
        ...passedIdentityRow(tenantId, { at, expiresAt: Date.now() + 365 * DAY, nullifier }),
        status,
        reviewReasons: status === "needs_review" ? ["provider_flag"] : [],
        environment,
        operator: null,
        operatorOsUser: null,
      },
      { kind: "recorded", at, actor: "system", actorOsUser: null, reasonCode: null, reason: null },
    );
  }

  /** `identity:accept` and `identity:correct-name` over the two rows, each as a dry run then as
   *  the write: the four outputs. */
  function decided(
    cfg: Config,
    review: GuardianIdentityCheck,
    pass: GuardianIdentityCheck,
  ): Record<string, unknown>[] {
    const opts = (row: GuardianIdentityCheck, reasonCode: string, yes: boolean) => ({
      operator: OPERATOR,
      expectLatest: String(row.checkId),
      reasonCode,
      reason: REASON,
      yes,
    });
    return [false, true].flatMap((yes) => [
      reviewIdentity(
        db,
        cfg,
        "accept",
        review.tenantId,
        opts(review, "provider_flag_cleared", yes),
      ),
      correctIdentityName(db, cfg, pass.tenantId, {
        ...opts(pass, "transliteration", yes),
        nameFirst: FIRST,
        nameLast: LAST_PRINTED,
        watchlist: "clear",
      }),
    ]);
  }

  test("on production, both commands warn that the account's legal bodies will read guardianHumanVerified false, in the dry run and in the write", () => {
    const cfg = config({ arcNetwork: "mainnet" });
    const review = automaticRow(guardian, admitted(guardian, cfg), "needs_review", "production");
    const pass = automaticRow(second, admitted(second, cfg), "passed", "production");

    const outputs = decided(cfg, review, pass);

    expect(outputs.map((o) => [o.recorded, o.warning])).toEqual([
      [false, WARNING],
      [false, WARNING],
      [true, WARNING],
      [true, WARNING],
    ]);
    expect(latestOf(guardian)).toMatchObject({ status: "passed", operator: OPERATOR });
    expect(latestOf(second)).toMatchObject({ status: "passed", operator: OPERATOR });
  });

  test("on a sandbox, neither command warns", () => {
    const cfg = config();
    const review = automaticRow(guardian, admitted(guardian, cfg), "needs_review", "sandbox");
    const pass = automaticRow(second, admitted(second, cfg), "passed", "sandbox");

    const outputs = decided(cfg, review, pass);

    expect(outputs.map((o) => o.recorded)).toEqual([false, false, true, true]);
    for (const output of outputs) expect(output).not.toHaveProperty("warning");
  });

  test("on production, for an account that passed World ID, neither command warns", () => {
    const cfg = config({ arcNetwork: "mainnet" });
    human(guardian, "1001");
    human(second, "1002");
    const review = automaticRow(guardian, "1001", "needs_review", "production");
    const pass = automaticRow(second, "1002", "passed", "production");

    const outputs = decided(cfg, review, pass);

    expect(outputs.map((o) => o.recorded)).toEqual([false, false, true, true]);
    for (const output of outputs) expect(output).not.toHaveProperty("warning");
  });
});

// ── identity:show ─────────────────────────────────────────────────────────────────────────────

test("identity:show on a row whose key this deployment no longer holds prints names: null, the key id and a note", async () => {
  seedLegacyAccount(db, guardian);
  human(guardian, "1001");
  await recorded(guardian);
  const oldKeyId = parsePiiKey(PII_KEY, "FORMATION_PII_KEY").id;
  // The key the names were sealed under is gone: another key is the only one configured.
  process.env.FORMATION_PII_KEY = NEW_PII_KEY;

  const { output, ops } = await run<Shown & { latest: Record<string, unknown> }>([
    "identity:show",
    guardian,
  ]);

  expect(output.state).toBe("verified");
  expect(output.latest).toMatchObject({
    names: null,
    nameKeyId: oldKeyId,
    namesNote: `the names are sealed under key ${oldKeyId}, which this deployment does not hold: configure it again (FORMATION_PII_KEY_PREVIOUS) to read them`,
  });
  expect(ops).toEqual([]);
});

test("identity:show says whether the record counts at the doors: after a second person verifies World ID on the account it reads verified, countsAtTheDoors false", async () => {
  seedLegacyAccount(db, guardian);
  human(guardian, "1001");
  expect((await run(["identity:show", guardian])).output).toMatchObject({
    state: "none",
    countsAtTheDoors: false,
  });
  await recorded(guardian);
  expect((await run(["identity:show", guardian])).output).toMatchObject({
    state: "verified",
    countsAtTheDoors: true,
  });
  // The same person verifying again keeps the record theirs.
  recordHuman(store, guardian, "1001", Date.now() + 1_000);
  expect((await run(["identity:show", guardian])).output).toMatchObject({
    state: "verified",
    countsAtTheDoors: true,
  });

  // Another person verifies World ID on the same account, after the record was written.
  recordHuman(store, guardian, "2002", Date.now() + 2_000);
  const { output, ops } = await run(["identity:show", guardian]);

  expect(output).toMatchObject({ state: "verified", countsAtTheDoors: false });
  expect(ops).toEqual([]);
});

test("identity:show reads the record the doors read: a pass under a renewal begun counts at the doors, a review that found a sanctions hit does not", async () => {
  seedLegacyAccount(db, guardian);
  human(guardian, "1001");
  const passed = await recorded(guardian);
  const begun = renewalBegun(guardian, "1001");
  expect((await run<Shown>(["identity:show", guardian])).output).toMatchObject({
    state: "verified",
    countsAtTheDoors: true,
    latestCheckId: begun.checkId,
    latest: { checkId: begun.checkId, status: "started" },
  });
  expect(passed.checkId).toBeLessThan(begun.checkId);

  // The renewal's review found a sanctions hit: nothing counts at the doors.
  renewalBegun(guardian, "1001", {
    status: "needs_review",
    completedAt: Date.now(),
    watchlist: "hit",
    reviewReasons: ["watchlist_hit"],
  });
  expect((await run<Shown>(["identity:show", guardian])).output).toMatchObject({
    state: "needs_review",
    countsAtTheDoors: false,
  });
});

test("identity:show reads the state as the deployment does: on production a record written on a sandbox reads none", async () => {
  seedLegacyAccount(db, guardian);
  human(guardian, "1001");
  await recorded(guardian);
  expect(latestOf(guardian)).toMatchObject({ environment: "sandbox", synthetic: true });

  expect(showIdentity(db, config(), guardian)).toMatchObject({ state: "verified" });
  expect(showIdentity(db, config({ arcNetwork: "mainnet" }), guardian)).toMatchObject({
    state: "none",
  });
});

// ── identity:sweep ────────────────────────────────────────────────────────────────────────────

describe("identity:sweep", () => {
  test("sweep erases a superseded row's names after 30 days, never the current verified row, never a needs_review row", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    human(second, "1002");
    const review = await recorded(guardian, { "--watchlist": "hit" });
    await run(
      decisionLine("identity:accept", guardian, review.checkId, "watchlist_false_positive"),
    );
    const accepted = latestOf(guardian);
    const waiting = await recorded(second, {
      "--watchlist": "hit",
      "--name-first": "Ana",
      "--name-last": "Example",
    });

    // The database writes `created_at` on its own clock; the sweep reads the window from ours.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * DAY });
    const dry = await run<{ erased: boolean; count: number; rules: Record<string, number> }>([
      "identity:sweep",
    ]);
    expect(dry.output).toMatchObject({
      erased: false,
      count: 1,
      rules: { superseded: 1, abandoned: 0, unused: 0 },
    });
    expect(dry.ops).toEqual([]);
    expect(repo.findById(review.checkId)?.names).not.toBeNull();

    const { output, ops } = await run<{ erased: boolean; count: number }>([
      "identity:sweep",
      "--yes",
    ]);

    expect(output).toMatchObject({ erased: true, count: 1 });
    expect(ops).toEqual([
      expect.objectContaining({
        opslog: "identity_names_erased",
        count: 1,
        rules: { superseded: 1, abandoned: 0, unused: 0 },
      }),
    ]);
    expect(repo.findById(review.checkId)).toMatchObject({ names: null });
    expect(repo.events(review.checkId).at(-1)).toMatchObject({
      kind: "names_erased",
      actor: "system",
      reasonCode: "superseded",
    });
    expect(repo.findById(accepted.checkId)?.names).not.toBeNull();
    expect(repo.findById(waiting.checkId)?.names).not.toBeNull();
    expect(showIdentity(db, config(), guardian)).toMatchObject({ state: "verified" });
  });

  test("the exported sweep reads the clock it is handed, as the scheduler hands it, and logs every run", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const review = await recorded(guardian, { "--watchlist": "hit" });
    await run(decisionLine("identity:refuse", guardian, review.checkId, "watchlist_confirmed"));

    const from = printed.length;
    expect(sweepIdentityNames(db, config(), { yes: true, nowMs: Date.now() + DAY })).toMatchObject({
      count: 0,
    });
    // A run with --yes says it ran, none erased included.
    expect(
      printed
        .slice(from)
        .filter(isOpsLine)
        .map((line) => JSON.parse(line)),
    ).toEqual([
      expect.objectContaining({
        opslog: "identity_names_erased",
        count: 0,
        rules: { superseded: 0, abandoned: 0, unused: 0 },
      }),
    ]);
    expect(
      sweepIdentityNames(db, config(), { yes: true, nowMs: Date.now() + 31 * DAY }),
    ).toMatchObject({ erased: true, count: 1, rules: { superseded: 1 } });
    expect(repo.findById(review.checkId)?.names).toBeNull();
  });
});

// ── identity:session ──────────────────────────────────────────────────────────────────────────

describe("identity:session", () => {
  /** A nullifier no timestamp or id could contain, so a match in the output is a leak. */
  const NULLIFIER = "0x5eed00d4";
  /** Our session ids: 32 lower-case hex digits. */
  const FIRST_SESSION = "ab".repeat(16);
  const SECOND_SESSION = "cd".repeat(16);

  /** The typed names as the automatic check seals them: the fixture's, under the PII key. */
  function typedNames(sessionId: string): TypedNames {
    const ring = { current: parsePiiKey(PII_KEY, "FORMATION_PII_KEY") };
    const seal = (field: "first" | "last", value: string) => {
      const { ciphertext, iv } = encryptText(ring, value, IDENTITY_SESSION_AAD(sessionId, field));
      return { ciphertext, iv };
    };
    return { first: seal("first", FIRST), last: seal("last", LAST), keyId: ring.current.id };
  }

  /** A session opened for the guardian as the automatic check opens one, beside its started row. */
  function opened(sessionId: string, providerRef: string, createdAt: number): TypedNames {
    const started = renewalBegun(guardian, NULLIFIER, { providerRef, subject: sessionId });
    const typed = typedNames(sessionId);
    new SqliteIdentitySessionRepository(db).insert({
      sessionId,
      tenantId: guardian,
      nullifier: NULLIFIER,
      provider: "stripe",
      providerRef,
      environment: "sandbox",
      livemode: false,
      returnPath: "/legal-body",
      createdAt,
      startedCheckId: started.checkId,
      typedNames: typed,
    });
    return typed;
  }

  /** Neither a name, the nullifier nor a byte of the sealed names, in any spelling. */
  function holdsNothingSealed(output: unknown, typed: TypedNames): void {
    const text = JSON.stringify(output);
    expect(text).not.toMatch(SURNAME);
    expect(text).not.toMatch(new RegExp(FIRST, "i"));
    expect(text).not.toContain(NULLIFIER);
    expect(text).not.toMatch(/ciphertext|"iv"|Buffer/);
    for (const name of [typed.first, typed.last])
      for (const bytes of [name.ciphertext, name.iv])
        for (const spelling of [bytes.toString("base64"), bytes.toString("hex")])
          expect(text).not.toContain(spelling);
  }

  test("prints the open session's ids, dates, status, attempts and redaction fields; never a name or a ciphertext; writes no ops line", async () => {
    seedLegacyAccount(db, guardian);
    const createdAt = Date.now() - DAY;
    const typed = opened(FIRST_SESSION, "vs_test_0011", createdAt);
    const started = latestOf(guardian);
    const sessions = new SqliteIdentitySessionRepository(db);
    sessions.recordRead(FIRST_SESSION, {
      at: createdAt + 60_000,
      status: "requires_input",
      lastErrorCode: "document_unverified_other",
      failedAttempts: 1,
      reportId: "vr_test_0011",
      dobUnavailable: true,
      screenPendingSince: createdAt + 30_000,
    });

    const { output, ops } = await run(["identity:session", guardian.toLowerCase()]);

    expect(ops).toEqual([]);
    expect(output).toEqual({
      tenantId: guardian,
      shown: "open",
      session: {
        sessionId: FIRST_SESSION,
        provider: "stripe",
        providerRef: "vs_test_0011",
        reportId: "vr_test_0011",
        startedCheckId: started.checkId,
        completedCheckId: null,
        environment: "sandbox",
        livemode: false,
        returnPath: "/legal-body",
        createdAt,
        lastReadAt: createdAt + 60_000,
        closedAt: null,
        updatedAt: createdAt + 60_000,
        lastStatus: "requires_input",
        lastErrorCode: "document_unverified_other",
        failedAttempts: 1,
        attemptsPerSession: 3,
        dobUnavailable: true,
        screenPendingSince: createdAt + 30_000,
        typedNamesHeld: true,
        typedErasedAt: null,
        redactDueAt: null,
        redactionRequestedAt: null,
        redactedAt: null,
      },
    });
    holdsNothingSealed(output, typed);
  });

  test("with no open session it prints the newest closed one and says so; with none at all, none", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    const empty = await run(["identity:session", guardian]);
    expect(empty.output).toEqual({ tenantId: guardian, shown: "none", session: null });

    const sessions = new SqliteIdentitySessionRepository(db);
    const createdAt = Date.now() - 3 * DAY;
    opened(FIRST_SESSION, "vs_test_0011", createdAt);
    sessions.close(FIRST_SESSION, {
      at: createdAt + DAY,
      completedCheckId: null,
      reportId: null,
      redactDueAt: createdAt + 8 * DAY,
    });
    const typed = opened(SECOND_SESSION, "vs_test_0012", createdAt + DAY);
    sessions.close(SECOND_SESSION, {
      at: createdAt + 2 * DAY,
      completedCheckId: null,
      reportId: "vr_test_0012",
      redactDueAt: createdAt + 9 * DAY,
    });
    sessions.markRedactionRequested(SECOND_SESSION, createdAt + 2 * DAY + 1);

    const closed = await run(["identity:session", guardian]);
    expect(closed.ops).toEqual([]);
    expect(closed.output).toMatchObject({
      tenantId: guardian,
      shown: "newest_closed",
      session: {
        sessionId: SECOND_SESSION,
        providerRef: "vs_test_0012",
        reportId: "vr_test_0012",
        closedAt: createdAt + 2 * DAY,
        typedNamesHeld: false,
        typedErasedAt: createdAt + 2 * DAY,
        redactDueAt: createdAt + 9 * DAY,
        redactionRequestedAt: createdAt + 2 * DAY + 1,
        redactedAt: null,
      },
    });
    holdsNothingSealed(closed.output, typed);

    // Another tenant's sessions are not this one's.
    expect((await run(["identity:session", second])).output).toEqual({
      tenantId: second,
      shown: "none",
      session: null,
    });
  });

  test("a tenant that is not a wallet address is refused", async () => {
    expect(await refusal(["identity:session", "not-a-wallet"])).toBe(
      "refusing: not-a-wallet is neither a wallet address nor an account id",
    );
  });
});

// ── where the Guardian lives ──────────────────────────────────────────────────────────────────

/** An invented tenant, EIP-55 checksummed: an address no key stands behind, for the listings. */
const invented = (n: number): `0x${string}` =>
  getAddress(`0x${"cd".repeat(18)}${n.toString(16).padStart(4, "0")}`);

/**
 * The Guardian's declaration of where they live, as the residence door writes it: the place's flag
 * by this build's scope, the words and the notice served, on the sandbox, now. No nullifier unless
 * given: such a row is held to its own state alone.
 */
function declared(
  tenantId: string,
  country: string,
  region: string | null = null,
  over: Partial<NewResidenceDeclaration> = {},
): ResidenceDeclaration {
  return residences.appendDeclaration({
    tenantId,
    nullifier: null,
    country,
    region,
    served: residenceServed(country, region),
    wordingVersion: GUARDIAN_RESIDENCE_DECLARATION.version,
    noticeVersion: GUARDIAN_PRIVACY_NOTICE.version,
    environment: "sandbox",
    declaredAt: Date.now(),
    ...over,
  });
}

/** A held answer: a place out of scope, then a served one. Returns the served one. */
function heldAnswer(tenantId: string): ResidenceDeclaration {
  declared(tenantId, "FRA");
  return declared(tenantId, "USA", "TX");
}

/** An operator's decision on the tenant's latest declaration, written straight to the record. */
function decidedBy(tenantId: string, decision: "accepted" | "refused"): void {
  residences.appendDecision({
    tenantId,
    declarationId: residences.declarations(tenantId).at(-1)?.declarationId as number,
    decision,
    reason: REASON,
    operator: OPERATOR,
    operatorOsUser: "ops",
    decidedAt: Date.now(),
  });
}

/** A test deployment that asks where the Guardian lives and shows the notice: the Charter pair
 *  and the switch on. */
const asking = (over: Partial<Config> = {}): Config =>
  config({
    legalBodyAgreementVersion: "2026-11-draft-6",
    legalBodyGuardianScopeOnSandbox: true,
    ...over,
  });

/** The same deployment, through the environment, for a command run from its command line. */
function askingFromTheEnvironment(): void {
  process.env.LEGAL_BODY_AGREEMENT_VERSION = "2026-11-draft-6";
  process.env.LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX = "true";
}

/** The identity check's start, its rule on where the Guardian lives, on that deployment. */
function startRule(tenantId: string): void {
  const cfg = asking();
  assertResidenceAtIdentityStart(
    { repo: residences, environment: "sandbox" },
    cfg.world ? buildWorldIdDeps(cfg.world, store) : undefined,
    repo,
    tenantId,
    guardianScopeMode(CHARTER_LEGAL_TEXTS, "sandbox", true),
  );
}

/** The code and status the start's rule refuses with. */
function startRefusal(tenantId: string): [string, number] {
  try {
    startRule(tenantId);
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return [(err as ApiError).code, (err as ApiError).status];
  }
  throw new Error("expected the start to be refused");
}

const NOT_DECLARED_LINE =
  "refusing: this Guardian has not declared where they live, or lives where the service is not offered: the declaration comes first, in the browser";
const HELD_LINE =
  "refusing: this Guardian's declaration waits for an operator's decision (identity:residence-accept or identity:residence-refuse)";

/** A decision's command line. */
function residenceDecisionLine(
  command: "identity:residence-accept" | "identity:residence-refuse",
  tenantId: string,
  expectLatest: number | string,
  over: Options = {},
  yes = true,
): string[] {
  return [
    command,
    tenantId,
    ...flags({
      "--operator": OPERATOR,
      "--expect-latest": String(expectLatest),
      "--reason": REASON,
      ...over,
    }),
    ...(yes ? ["--yes"] : []),
  ];
}

/** The reason an operator gives for an exception in these tests: no name, no place. */
const EXCEPTION_REASON = "Let through for its own place by the operators' decision.";
const NOTHING_WRITTEN = "nothing was written: run the same command with --yes to record this";
/** What a withdrawal's output says of what stays. */
const WITHDRAWAL_NOTE =
  "what this account already made stays as it is; from its next request it starts nothing new from that place";
/** The refusal of a place that is not one, as `residencePlaceOf` reads it. */
const NOT_A_PLACE =
  "refusing: --country and --region must name a place: --country one of the 249 assigned ISO 3166-1 alpha-3 codes, and --region one of the 51 codes of the states and DC, given with USA and only with USA";
const SERVED_PLACE = "refusing: this build already serves that place: no exception is needed";
const BLOCKED_COUNTRY =
  "refusing: that country is on the blocked list: no exception is recorded for it";

/** An operator's exception's command line, or its withdrawal's: for ESP unless told otherwise. */
function exceptionLine(
  command: "identity:residence-exception" | "identity:residence-exception-withdraw",
  tenantId: string,
  over: Options = {},
  yes = true,
): string[] {
  return [
    command,
    tenantId,
    ...flags({
      "--country": "ESP",
      "--operator": OPERATOR,
      "--reason": EXCEPTION_REASON,
      ...over,
    }),
    ...(yes ? ["--yes"] : []),
  ];
}

/** A command line commander itself refuses (a required option missing): its message. */
async function commanderRefusal(args: string[]): Promise<string> {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  registerIdentityCommands(program);
  const from = printed.length;
  try {
    await program.parseAsync(["node", "cli", ...args]);
  } catch (err) {
    expect(printed.slice(from)).toEqual([]);
    return (err as Error).message;
  }
  throw new Error(`expected ${args[0]} to be refused`);
}

/** What a declaration shows as, in `identity:show` and a dry run. */
const shownDeclaration = (d: ResidenceDeclaration) => ({
  declarationId: d.declarationId,
  country: d.country,
  region: d.region,
  declaredAt: d.declaredAt,
  served: d.served,
  wordingVersion: d.wordingVersion,
  noticeVersion: d.noticeVersion,
  environment: d.environment,
});

describe("identity:record and where the Guardian lives", () => {
  test("on a deployment that asks, a pass and a review are refused without a served declaration and with a held one, each with its own line, a dry run too; a failure is taken", () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const cfg = asking();
    const refused = (over: Record<string, unknown> = {}) =>
      thrownBy(() => recordIdentity(db, cfg, guardian, recordOpts(over)));
    const bothResults = () => [refused(), refused({ result: "needs_review" })];

    // No declaration, a dry run included.
    expect(bothResults()).toEqual([NOT_DECLARED_LINE, NOT_DECLARED_LINE]);
    expect(refused({ yes: false })).toBe(NOT_DECLARED_LINE);
    // A place out of scope.
    declared(guardian, "FRA");
    expect(bothResults()).toEqual([NOT_DECLARED_LINE, NOT_DECLARED_LINE]);
    // A served answer after it: held for an operator.
    declared(guardian, "USA", "TX");
    expect(bothResults()).toEqual([HELD_LINE, HELD_LINE]);
    expect(refused({ yes: false })).toBe(HELD_LINE);
    // An operator refused it: as a place out of scope.
    decidedBy(guardian, "refused");
    expect(bothResults()).toEqual([NOT_DECLARED_LINE, NOT_DECLARED_LINE]);
    expect(repo.list(guardian)).toEqual([]);

    // A failure keeps no name and is taken whatever the declaration.
    const failed = recordIdentity(
      db,
      cfg,
      guardian,
      recordOpts({
        result: "failed",
        nameFirst: undefined,
        nameLast: undefined,
        watchlist: undefined,
        reasonCode: "document_expired",
        reason: REASON,
      }),
    );
    expect(failed).toMatchObject({ recorded: true, status: "failed" });

    // An acceptance opens the operator's path as it opens the start.
    decidedBy(guardian, "accepted");
    expect(
      recordIdentity(db, cfg, guardian, recordOpts({ expectLatest: String(failed.checkId) })),
    ).toMatchObject({ recorded: true, status: "passed" });
  });

  test("where the deployment does not ask, nothing is read: a pass without any declaration is recorded", () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    expect(recordIdentity(db, config(), guardian, recordOpts())).toMatchObject({
      recorded: true,
      status: "passed",
    });
    human(second, "1002");
    const switchOff = config({ legalBodyAgreementVersion: "2026-11-draft-6" });
    // Another document country, so the first pass is no duplicate of it.
    expect(recordIdentity(db, switchOff, second, recordOpts({ country: "GBR" }))).toMatchObject({
      recorded: true,
      status: "passed",
    });
  });

  test("with a served declaration the dry run prints it, and --yes records the pass; a document of another country adds one warn line that names no country", async () => {
    seedLegacyAccount(db, guardian);
    askingFromTheEnvironment();
    human(guardian, "1001");
    const home = declared(guardian, "USA", "TX");

    const dry = await run<{ recorded: boolean; residence: unknown; wouldRecord: unknown }>(
      recordLine(guardian, {}, []),
    );
    expect(dry.output).toMatchObject({
      recorded: false,
      residence: shownDeclaration(home),
      wouldRecord: { status: "passed", documentCountry: "FRA" },
    });
    expect(dry.ops).toEqual([]);
    expect(repo.list(guardian)).toEqual([]);

    const { output, ops } = await run<Recorded>(recordLine(guardian));
    expect(output).toMatchObject({ recorded: true, status: "passed", reviewReasons: [] });
    expect(latestOf(guardian)).toMatchObject({ status: "passed", documentCountry: "FRA" });
    expect(ops.map((line) => line.opslog)).toEqual([
      "identity_recorded",
      "guardian_residence_differs",
    ]);
    expect(ops[1]).toEqual({
      opslog: "guardian_residence_differs",
      at: expect.any(String),
      level: "warn",
      tenant: guardian.slice(0, 10),
      checkId: output.checkId,
    });
    for (const line of ops) expect(JSON.stringify(line)).not.toMatch(/USA|"TX"/);
  });

  test("a document of the declared country writes no line, and neither does a tenant with no declaration", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    askingFromTheEnvironment();
    human(guardian, "1001");
    declared(guardian, "GBR");
    const same = await run<Recorded>(recordLine(guardian, { "--country": "GBR" }));
    expect(same.output).toMatchObject({ recorded: true, status: "passed" });
    expect(same.ops.map((line) => line.opslog)).toEqual(["identity_recorded"]);

    // A failure on a tenant with no declaration: nothing to compare.
    human(second, "1002");
    const none = await run<Recorded>(
      recordLine(second, {
        "--result": "failed",
        "--name-first": null,
        "--name-last": null,
        "--watchlist": null,
        "--reason-code": "document_expired",
        "--reason": REASON,
      }),
    );
    expect(none.ops.map((line) => line.opslog)).toEqual(["identity_recorded"]);
  });

  test("on a deployment that asks, a Guardian an operator's exception lets through is recordable; once it is withdrawn a pass is refused with the out-of-scope line", async () => {
    seedLegacyAccount(db, guardian);
    human(guardian, "1001");
    const cfg = asking();
    const spain = declared(guardian, "ESP");
    expect(thrownBy(() => recordIdentity(db, cfg, guardian, recordOpts({ yes: false })))).toBe(
      NOT_DECLARED_LINE,
    );

    await run(exceptionLine("identity:residence-exception", guardian));
    expect(recordIdentity(db, cfg, guardian, recordOpts({ yes: false }))).toMatchObject({
      recorded: false,
      residence: shownDeclaration(spain),
    });

    await run(exceptionLine("identity:residence-exception-withdraw", guardian));
    for (const yes of [false, true])
      expect(thrownBy(() => recordIdentity(db, cfg, guardian, recordOpts({ yes })))).toBe(
        NOT_DECLARED_LINE,
      );
    expect(repo.list(guardian)).toEqual([]);

    // Granted again: the pass is recorded.
    await run(exceptionLine("identity:residence-exception", guardian));
    expect(recordIdentity(db, cfg, guardian, recordOpts())).toMatchObject({
      recorded: true,
      status: "passed",
    });
  });
});

describe("identity:show and where the Guardian lives", () => {
  interface ShownResidence {
    declaration: Record<string, unknown> | null;
    standing: string;
    held: boolean;
    excepted: boolean;
    differsFromDocument: boolean | null;
    expectLatest: string;
    history: Record<string, unknown>[];
    decisions: Record<string, unknown>[];
    exceptions: Record<string, unknown>[];
  }
  const residenceOf = async (tenantId: string): Promise<ShownResidence> => {
    const { output, ops } = await run<{ residence: ShownResidence }>(["identity:show", tenantId]);
    expect(ops).toEqual([]);
    return output.residence;
  };

  test("prints the current declaration, whether it is held, the history oldest first and the decisions; with none, all empty", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    expect(await residenceOf(guardian)).toEqual({
      declaration: null,
      standing: "none",
      held: false,
      excepted: false,
      differsFromDocument: null,
      expectLatest: "none",
      history: [],
      decisions: [],
      exceptions: [],
      parties: [],
    });

    const away = declared(guardian, "FRA");
    expect(await residenceOf(guardian)).toMatchObject({
      declaration: shownDeclaration(away),
      standing: "not_served",
      held: false,
    });
    const home = declared(guardian, "USA", "TX");
    expect(await residenceOf(guardian)).toEqual({
      declaration: shownDeclaration(home),
      standing: "held",
      held: true,
      excepted: false,
      differsFromDocument: null,
      expectLatest: String(home.declarationId),
      history: [shownDeclaration(away), shownDeclaration(home)],
      decisions: [],
      exceptions: [],
      parties: [],
    });

    await run(residenceDecisionLine("identity:residence-refuse", guardian, home.declarationId));
    const refused = await residenceOf(guardian);
    expect(refused).toMatchObject({
      standing: "refused",
      held: false,
      declaration: shownDeclaration(home),
    });
    expect(refused.decisions).toEqual([
      {
        decisionId: 1,
        declarationId: home.declarationId,
        decision: "refused",
        reason: REASON,
        operator: OPERATOR,
        operatorOsUser: userInfo().username,
        decidedAt: expect.any(Number),
      },
    ]);

    // Accepted after the refusal: the latest decision decides, and the doors serve the answer.
    await run(residenceDecisionLine("identity:residence-accept", guardian, home.declarationId));
    expect(await residenceOf(guardian)).toMatchObject({
      standing: "served",
      held: false,
      declaration: shownDeclaration(home),
    });

    // A place in scope, with no earlier answer: served, and nothing held.
    const london = declared(second, "GBR");
    expect(await residenceOf(second)).toMatchObject({
      declaration: shownDeclaration(london),
      standing: "served",
      held: false,
    });
  });

  test("differsFromDocument: null without a document country, true for another country, false for the same", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    human(guardian, "1001");
    declared(guardian, "USA", "TX");
    expect((await residenceOf(guardian)).differsFromDocument).toBeNull();
    await recorded(guardian, { "--country": "FRA" });
    expect((await residenceOf(guardian)).differsFromDocument).toBe(true);

    human(second, "1002");
    declared(second, "GBR");
    await recorded(second, { "--country": "GBR", "--provider-ref": "vs_test_0002" });
    expect((await residenceOf(second)).differsFromDocument).toBe(false);
  });

  test("prints excepted, as the standing says it, and every exception of the tenant and every withdrawal, of every environment, oldest first, with its place, act, reason, operator, OS user and time", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    const spain = declared(guardian, "ESP");
    // Written on another environment: shown, and not read on this one.
    const elsewhere = recordException(residences, guardian, { country: "ESP" });
    expect(await residenceOf(guardian)).toMatchObject({
      declaration: shownDeclaration(spain),
      standing: "not_served",
      excepted: false,
    });

    await run(exceptionLine("identity:residence-exception", guardian));
    expect(await residenceOf(guardian)).toMatchObject({
      declaration: shownDeclaration(spain),
      standing: "served",
      held: false,
      excepted: true,
    });

    await run(exceptionLine("identity:residence-exception-withdraw", guardian));
    const shown = await residenceOf(guardian);
    expect(shown).toMatchObject({ standing: "not_served", excepted: false });
    const ours = {
      country: "ESP",
      region: null,
      reason: EXCEPTION_REASON,
      operator: OPERATOR,
      operatorOsUser: userInfo().username,
      environment: "sandbox",
      decidedAt: expect.any(Number),
    };
    expect(shown.exceptions).toEqual([
      {
        exceptionId: elsewhere.exceptionId,
        country: "ESP",
        region: null,
        act: "granted",
        reason: elsewhere.reason,
        operator: elsewhere.operator,
        operatorOsUser: elsewhere.operatorOsUser,
        environment: "production",
        decidedAt: elsewhere.decidedAt,
      },
      { exceptionId: elsewhere.exceptionId + 1, act: "granted", ...ours },
      { exceptionId: elsewhere.exceptionId + 2, act: "withdrawn", ...ours },
    ]);

    // A place the build leaves out of a served country: its state is shown.
    recordException(residences, second, { country: "USA", region: "NC" }, "granted", {
      environment: "sandbox",
    });
    declared(second, "USA", "NC");
    expect(await residenceOf(second)).toMatchObject({
      standing: "served",
      excepted: true,
      exceptions: [{ country: "USA", region: "NC", act: "granted", environment: "sandbox" }],
    });
  });
});

describe("identity:residences", () => {
  interface Listed {
    listed: string;
    environment: string;
    tenants: Record<string, unknown>[];
  }

  test("--flagged lists each of the four flags from the rows, ids, codes and times only, and nothing for a tenant with none; it writes nothing and no ops line", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, third);
    // differs_from_document: a home in Texas, a document of France.
    human(guardian, "1001");
    const texas = declared(guardian, "USA", "TX");
    await recorded(guardian, { "--country": "FRA" });
    // served_after_not_served: a place out of scope, then a served one.
    declared(invented(2), "FRA");
    const back = declared(invented(2), "USA", "TX");
    // The same when the earlier answer was served by the build that took it and is not by this one
    // (a place a later build dropped): written as an earlier build would have written it.
    db.prepare(
      `INSERT INTO guardian_residence_declarations
         (tenant_id, nullifier, country, region, served, wording_version, notice_version,
          environment, declared_at)
       VALUES (?, NULL, 'CAN', NULL, 1, ?, ?, 'sandbox', ?)`,
    ).run(
      invented(3).toLowerCase(),
      GUARDIAN_RESIDENCE_DECLARATION.version,
      GUARDIAN_PRIVACY_NOTICE.version,
      Date.now(),
    );
    const dropped = declared(invented(3), "USA", "NY");
    // not_served_after_served: a served place, then one out of scope.
    declared(invented(4), "USA", "TX");
    const moved = declared(invented(4), "FRA");
    // declared_blocked_country: a home in a country of the blocked list (CUB, IRN, PRK by default).
    const blocked = declared(invented(5), "PRK");
    // No flag: a served place alone, and a served place with a document of the same country.
    declared(invented(6), "USA", "TX");
    human(third, "1003");
    declared(third, "GBR");
    await recorded(third, { "--country": "GBR", "--provider-ref": "vs_test_0003" });

    const { output, ops } = await run<Listed>(["identity:residences", "--flagged"]);
    expect(ops).toEqual([]);
    expect(output).toEqual({
      listed: "flagged",
      environment: "sandbox",
      tenants: [
        {
          tenantId: guardian,
          declarationId: texas.declarationId,
          declaredAt: texas.declaredAt,
          flags: ["differs_from_document"],
        },
        {
          tenantId: invented(2),
          declarationId: back.declarationId,
          declaredAt: back.declaredAt,
          flags: ["served_after_not_served"],
        },
        {
          tenantId: invented(3),
          declarationId: dropped.declarationId,
          declaredAt: dropped.declaredAt,
          flags: ["served_after_not_served"],
        },
        {
          tenantId: invented(4),
          declarationId: moved.declarationId,
          declaredAt: moved.declaredAt,
          flags: ["not_served_after_served"],
        },
        {
          tenantId: invented(5),
          declarationId: blocked.declarationId,
          declaredAt: blocked.declaredAt,
          flags: ["declared_blocked_country"],
        },
      ],
    });
    // Ids, codes and times: never a place.
    expect(JSON.stringify(output)).not.toMatch(/USA|FRA|CAN|PRK|GBR|"TX"|"NY"/);
  });

  test("--held lists exactly the tenants whose answer waits for an operator's decision", async () => {
    const waiting = heldAnswer(guardian);
    heldAnswer(second);
    decidedBy(second, "refused");
    heldAnswer(third);
    decidedBy(third, "accepted");
    declared(invented(4), "USA", "TX");
    declared(invented(5), "FRA");

    const { output, ops } = await run<Listed>(["identity:residences", "--held"]);
    expect(ops).toEqual([]);
    expect(output).toEqual({
      listed: "held",
      environment: "sandbox",
      tenants: [
        {
          tenantId: guardian,
          declarationId: waiting.declarationId,
          declaredAt: waiting.declaredAt,
          notServedDeclarationId: waiting.declarationId - 1,
          expectLatest: String(waiting.declarationId),
        },
      ],
    });
  });

  test("--excepted lists each live exception of this environment with its id, time and operator, never a place; covers says whether it lets the account's current declaration through", async () => {
    const sandbox = { environment: "sandbox" } as const;
    // Covers: the current declaration is of the excepted place.
    declared(guardian, "ESP");
    const a = recordException(residences, guardian, { country: "ESP" }, "granted", sandbox);
    // Covers nothing: the current declaration is of another place.
    const b = recordException(residences, second, { country: "FRA" }, "granted", sandbox);
    declared(second, "ESP");
    // Withdrawn: not listed.
    recordException(residences, third, { country: "ESP" }, "granted", sandbox);
    recordException(residences, third, { country: "ESP" }, "withdrawn", sandbox);
    declared(third, "ESP");
    // Written on another environment: not listed.
    recordException(residences, invented(4), { country: "ESP" });
    declared(invented(4), "ESP");
    // Two live ones: each listed, and the one of the declared place covers.
    const e1 = recordException(residences, invented(5), { country: "ESP" }, "granted", sandbox);
    const e2 = recordException(residences, invented(5), { country: "FRA" }, "granted", sandbox);
    declared(invented(5), "FRA");
    // A state the build leaves out of a served country.
    const nc = recordException(
      residences,
      invented(6),
      { country: "USA", region: "NC" },
      "granted",
      sandbox,
    );
    declared(invented(6), "USA", "NC");
    // Granted, withdrawn and granted again: the last grant is the live one.
    recordException(residences, invented(7), { country: "ESP" }, "granted", sandbox);
    recordException(residences, invented(7), { country: "ESP" }, "withdrawn", sandbox);
    const again = recordException(residences, invented(7), { country: "ESP" }, "granted", sandbox);
    declared(invented(7), "ESP");
    // No declaration yet: listed, covering nothing.
    const early = recordException(residences, invented(8), { country: "ESP" }, "granted", sandbox);

    const { output, ops } = await run<Listed>(["identity:residences", "--excepted"]);
    expect(ops).toEqual([]);
    const entry = (
      tenantId: string,
      e: { exceptionId: number; decidedAt: number; operator: string },
      covers: boolean,
    ) => ({
      tenantId,
      exceptionId: e.exceptionId,
      decidedAt: e.decidedAt,
      operator: e.operator,
      covers,
    });
    expect(output).toEqual({
      listed: "excepted",
      environment: "sandbox",
      tenants: [
        entry(guardian, a, true),
        entry(second, b, false),
        entry(invented(5), e1, false),
        entry(invented(5), e2, true),
        entry(invented(6), nc, true),
        entry(invented(7), again, true),
        entry(invented(8), early, false),
      ],
    });
    // Ids, times and the operator: never a place.
    expect(JSON.stringify(output)).not.toMatch(/ESP|FRA|USA|"NC"/);
  });

  test("--held and --flagged list an account id that is not an address as it is, and a legacy one checksummed", async () => {
    const account = newAccountId();
    const legacy = heldAnswer(guardian);
    const theirs = heldAnswer(account);
    // The rows keep the account in lower case.
    expect(
      db
        .prepare(
          "SELECT DISTINCT tenant_id FROM guardian_residence_declarations ORDER BY declaration_id",
        )
        .all(),
    ).toEqual([{ tenant_id: guardian.toLowerCase() }, { tenant_id: account }]);

    const held = await run<Listed>(["identity:residences", "--held"]);
    expect(held.output.tenants).toEqual([
      expect.objectContaining({ tenantId: guardian, declarationId: legacy.declarationId }),
      expect.objectContaining({ tenantId: account, declarationId: theirs.declarationId }),
    ]);
    const flagged = await run<Listed>(["identity:residences", "--flagged"]);
    expect(flagged.output.tenants).toEqual([
      expect.objectContaining({ tenantId: guardian, flags: ["served_after_not_served"] }),
      expect.objectContaining({ tenantId: account, flags: ["served_after_not_served"] }),
    ]);
  });

  test("--excepted lists an account id that is not an address as it is, and a legacy one checksummed", async () => {
    const sandbox = { environment: "sandbox" } as const;
    const account = newAccountId();
    declared(guardian, "ESP");
    const a = recordException(residences, guardian, { country: "ESP" }, "granted", sandbox);
    declared(account, "ESP");
    const b = recordException(residences, account, { country: "ESP" }, "granted", sandbox);

    const { output } = await run<Listed>(["identity:residences", "--excepted"]);
    expect(output.tenants).toEqual([
      expect.objectContaining({ tenantId: guardian, exceptionId: a.exceptionId, covers: true }),
      expect.objectContaining({ tenantId: account, exceptionId: b.exceptionId, covers: true }),
    ]);
  });

  test("it takes exactly one of --flagged, --held and --excepted", async () => {
    const ONE_OF =
      "refusing: identity:residences takes exactly one of --flagged, --held and --excepted";
    for (const given of [
      [],
      ["--flagged", "--held"],
      ["--flagged", "--excepted"],
      ["--held", "--excepted"],
      ["--flagged", "--held", "--excepted"],
    ])
      expect(await refusal(["identity:residences", ...given]), given.join(" ")).toBe(ONE_OF);
  });
});

describe("the addresses given for a filing, read against where the Guardian lives", () => {
  /** The address fixture's street, city, postal code and contact: none is ever printed. */
  const STREET = "1 Fixture Way";
  const SUITE = "Suite 9";
  const CITY = "Springfield";
  const POSTAL_CODE = "99999-0001";
  const EMAIL = "guardian@example.com";
  /** Every word of an address the commands must not print: the fixture's street, city, postal
   *  code and contact, the name, and each state as it was typed below. */
  const NEVER_PRINTED = [STREET, SUITE, CITY, POSTAL_CODE, EMAIL, FIRST, LAST];
  const TYPED_STATES = ["Texas", "California", "N.C.", "Tejas"];

  interface ShownParty {
    partyId: string;
    companyId: string | null;
    country: string;
    state: string | null;
    reading: string;
  }
  interface Listed {
    listed: string;
    environment: string;
    tenants: Record<string, unknown>[];
  }

  let parties: SqliteFormationPartyRepository;
  beforeEach(() => {
    parties = new SqliteFormationPartyRepository(db);
  });

  /** An address the Guardian gave for a filing, as the party door writes it: under the wallet as
   *  the session spells it, the country upper case as the intake schema leaves it, the state as
   *  typed. Returns its party id. */
  function addressOf(
    tenantId: string,
    country: string,
    region: string | null,
    synthetic = false,
  ): string {
    return parties.create({
      tenantId,
      legalFirstName: FIRST,
      legalLastName: LAST,
      email: EMAIL,
      phone: "+12125550100",
      line1: STREET,
      line2: SUITE,
      city: CITY,
      region,
      postalCode: POSTAL_CODE,
      country,
      synthetic,
    });
  }

  const partiesOf = async (tenantId: string): Promise<ShownParty[]> => {
    const { output, ops } = await run<{ residence: { parties: ShownParty[] } }>([
      "identity:show",
      tenantId,
    ]);
    expect(ops).toEqual([]);
    return output.residence.parties;
  };

  const expectNoAddressWords = (output: unknown): void => {
    const text = JSON.stringify(output);
    for (const word of [...NEVER_PRINTED, ...TYPED_STATES]) expect(text).not.toContain(word);
  };

  test("identity:show prints each address with its reading and the state's code, never a street, a city, a postal code or the typed state", async () => {
    seedLegacyAccount(db, guardian);
    declared(guardian, "USA", "TX");
    const same = addressOf(guardian, "USA", "Texas");
    expect(parties.bindToCompany(same, "company-a", guardian)).toBe(true);
    const otherState = addressOf(guardian, "USA", "California");
    const leftOut = addressOf(guardian, "USA", "N.C.");
    const unread = addressOf(guardian, "USA", "Tejas");
    const london = addressOf(guardian, "GBR", null);
    const paris = addressOf(guardian, "FRA", null);
    // Not read: an erased row, a test fixture, and another Guardian's address.
    expect(parties.erase(addressOf(guardian, "USA", "Tejas"))).toBe(true);
    addressOf(guardian, "USA", "Tejas", true);
    addressOf(second, "USA", "Tejas");

    const { output, ops } = await run<{ residence: { parties: ShownParty[] } }>([
      "identity:show",
      guardian,
    ]);
    expect(ops).toEqual([]);
    expect(output.residence.parties).toEqual([
      { partyId: same, companyId: "company-a", country: "USA", state: "TX", reading: "same" },
      { partyId: otherState, companyId: null, country: "USA", state: "CA", reading: "differs" },
      { partyId: leftOut, companyId: null, country: "USA", state: "NC", reading: "not_served" },
      { partyId: unread, companyId: null, country: "USA", state: null, reading: "not_served" },
      { partyId: london, companyId: null, country: "GBR", state: null, reading: "differs" },
      { partyId: paris, companyId: null, country: "FRA", state: null, reading: "not_served" },
    ]);
    expectNoAddressWords(output);
  });

  test("identity:show's parties are empty without a current declaration in the scope, and read while the place is served, held or refused", async () => {
    seedLegacyAccount(db, guardian);
    const otherState = addressOf(guardian, "USA", "California");
    expect(await partiesOf(guardian)).toEqual([]);
    declared(guardian, "FRA");
    expect(await partiesOf(guardian)).toEqual([]);

    // A served place after one out of scope: held, and the address is read against it.
    const home = declared(guardian, "USA", "TX");
    const read = [
      { partyId: otherState, companyId: null, country: "USA", state: "CA", reading: "differs" },
    ];
    expect(await partiesOf(guardian)).toEqual(read);
    await run(residenceDecisionLine("identity:residence-refuse", guardian, home.declarationId));
    expect(await partiesOf(guardian)).toEqual(read);
  });

  test("--flagged adds party_address_differs and party_address_not_served, from the rows alone, while the current declaration is of a served place; the listing prints no place", async () => {
    // same and not_served: party_address_not_served alone.
    const a = declared(guardian, "USA", "TX");
    addressOf(guardian, "USA", "Texas");
    addressOf(guardian, "USA", "Tejas");
    // differs: party_address_differs.
    const b = declared(second, "USA", "TX");
    addressOf(second, "USA", "California");
    // differs and not_served: both.
    const c = declared(third, "USA", "TX");
    addressOf(third, "USA", "California");
    addressOf(third, "USA", "N.C.");
    // A current declaration out of the scope: neither flag, whatever the addresses read.
    declared(invented(4), "USA", "TX");
    const moved = declared(invented(4), "FRA");
    addressOf(invented(4), "USA", "California");
    addressOf(invented(4), "USA", "Tejas");
    declared(invented(5), "FRA");
    addressOf(invented(5), "USA", "Tejas");
    // A held answer is of a served place: its addresses are read.
    const held = heldAnswer(invented(6));
    addressOf(invented(6), "USA", "California");
    // Only the same place, once an erased row and a test fixture are left out: no flag.
    declared(invented(7), "USA", "TX");
    addressOf(invented(7), "USA", "Texas");
    expect(parties.erase(addressOf(invented(7), "USA", "Tejas"))).toBe(true);
    addressOf(invented(7), "USA", "Tejas", true);

    const { output, ops } = await run<Listed>(["identity:residences", "--flagged"]);
    expect(ops).toEqual([]);
    const listedOf = (
      tenantId: string,
      d: { declarationId: number; declaredAt: number },
      flags: string[],
    ) => ({ tenantId, declarationId: d.declarationId, declaredAt: d.declaredAt, flags });
    expect(output).toEqual({
      listed: "flagged",
      environment: "sandbox",
      tenants: [
        listedOf(guardian, a, ["party_address_not_served"]),
        listedOf(second, b, ["party_address_differs"]),
        listedOf(third, c, ["party_address_differs", "party_address_not_served"]),
        listedOf(invented(4), moved, ["not_served_after_served"]),
        listedOf(invented(6), held, ["served_after_not_served", "party_address_differs"]),
      ],
    });
    // Ids, codes and times: never a place, and no word of an address.
    expect(JSON.stringify(output)).not.toMatch(/USA|FRA|GBR|"TX"|"CA"|"NC"/);
    expectNoAddressWords(output);
  });

  test("a Guardian who declared Texas, typed a Texas address and then declared the United Kingdom is listed party_address_differs, though no line was written", async () => {
    seedLegacyAccount(db, guardian);
    const texas = declared(guardian, "USA", "TX");
    const partyId = addressOf(guardian, "USA", "TX");
    // What the party door wrote then: nothing, the address being in the declared place.
    const from = printed.length;
    logPartyAddress(texas, guardian, { partyId, synthetic: false, country: "USA", region: "TX" });
    expect(printed.slice(from)).toEqual([]);

    const london = declared(guardian, "GBR");
    const { output, ops } = await run<Listed>(["identity:residences", "--flagged"]);
    expect(ops).toEqual([]);
    expect(output.tenants).toEqual([
      {
        tenantId: guardian,
        declarationId: london.declarationId,
        declaredAt: london.declaredAt,
        flags: ["party_address_differs"],
      },
    ]);
    expect(await partiesOf(guardian)).toEqual([
      { partyId, companyId: null, country: "USA", state: "TX", reading: "differs" },
    ]);
  });

  test("the addresses are read against a declaration an operator's exception lets through, an address in the declared place reading same, and --flagged reads them so; none once the exception is withdrawn", async () => {
    seedLegacyAccount(db, guardian);
    const spain = declared(guardian, "ESP");
    const madrid = addressOf(guardian, "ESP", null);
    const paris = addressOf(guardian, "FRA", null);
    const texas = addressOf(guardian, "USA", "Texas");
    const flaggedTenants = async (): Promise<Record<string, unknown>[]> => {
      const { output, ops } = await run<Listed>(["identity:residences", "--flagged"]);
      expect(ops).toEqual([]);
      expectNoAddressWords(output);
      expect(JSON.stringify(output)).not.toMatch(/ESP|FRA|USA|"TX"/);
      return output.tenants;
    };
    // Out of the scope, and no exception: not read, and no flag.
    expect(await partiesOf(guardian)).toEqual([]);
    expect(await flaggedTenants()).toEqual([]);

    await run(exceptionLine("identity:residence-exception", guardian));
    expect(await partiesOf(guardian)).toEqual([
      { partyId: madrid, companyId: null, country: "ESP", state: null, reading: "same" },
      { partyId: paris, companyId: null, country: "FRA", state: null, reading: "not_served" },
      { partyId: texas, companyId: null, country: "USA", state: "TX", reading: "differs" },
    ]);
    expect(await flaggedTenants()).toEqual([
      {
        tenantId: guardian,
        declarationId: spain.declarationId,
        declaredAt: spain.declaredAt,
        flags: ["party_address_differs", "party_address_not_served"],
      },
    ]);

    await run(exceptionLine("identity:residence-exception-withdraw", guardian));
    expect(await partiesOf(guardian)).toEqual([]);
    expect(await flaggedTenants()).toEqual([]);
  });
});

describe("identity:residence-accept and identity:residence-refuse", () => {
  test.each([
    ["identity:residence-accept", "accepted"],
    ["identity:residence-refuse", "refused"],
  ] as const)(
    "%s without --yes prints what it would write and writes nothing",
    async (command, decision) => {
      seedLegacyAccount(db, guardian);
      const held = heldAnswer(guardian);

      const { output, ops } = await run(
        residenceDecisionLine(command, guardian, held.declarationId, {}, false),
      );

      expect(output).toEqual({
        recorded: false,
        tenantId: guardian,
        latestDeclarationId: held.declarationId,
        wouldRecord: {
          tenantId: guardian,
          declarationId: held.declarationId,
          decision,
          reason: REASON,
          operator: OPERATOR,
          operatorOsUser: userInfo().username,
        },
        next: "nothing was written: run the same command with --yes to record this",
      });
      expect(ops).toEqual([]);
      expect(residences.decisions(guardian)).toEqual([]);
      expect(startRefusal(guardian)).toEqual(["residence_under_review", 409]);
    },
  );

  test("an acceptance writes one row with the operator and the OS user, and the start then passes", async () => {
    seedLegacyAccount(db, guardian);
    const held = heldAnswer(guardian);

    const { output, ops } = await run(
      residenceDecisionLine("identity:residence-accept", guardian, held.declarationId),
    );

    const rows = residences.decisions(guardian);
    expect(rows).toEqual([
      {
        decisionId: 1,
        tenantId: guardian.toLowerCase(),
        declarationId: held.declarationId,
        decision: "accepted",
        reason: REASON,
        operator: OPERATOR,
        operatorOsUser: userInfo().username,
        decidedAt: expect.any(Number),
      },
    ]);
    expect(output).toEqual({
      recorded: true,
      decisionId: 1,
      tenantId: guardian,
      declarationId: held.declarationId,
      decision: "accepted",
    });
    expect(ops).toEqual([
      {
        opslog: "guardian_residence_accepted",
        at: expect.any(String),
        decisionId: 1,
        declarationId: held.declarationId,
        tenant: guardian.slice(0, 10),
        operator: OPERATOR,
      },
    ]);
    expect(() => startRule(guardian)).not.toThrow();
  });

  test("a refusal writes one row, and the start then answers residence_not_served; an acceptance after it opens the gate", async () => {
    seedLegacyAccount(db, guardian);
    const held = heldAnswer(guardian);

    const refused = await run(
      residenceDecisionLine("identity:residence-refuse", guardian, held.declarationId),
    );
    expect(refused.output).toMatchObject({ recorded: true, decision: "refused" });
    expect(refused.ops).toMatchObject([{ opslog: "guardian_residence_refused", decisionId: 1 }]);
    expect(residences.decisions(guardian)).toMatchObject([
      { decision: "refused", operator: OPERATOR, operatorOsUser: userInfo().username },
    ]);
    expect(startRefusal(guardian)).toEqual(["residence_not_served", 403]);

    await run(residenceDecisionLine("identity:residence-accept", guardian, held.declarationId));
    expect(residences.decisions(guardian).map((d) => d.decision)).toEqual(["refused", "accepted"]);
    expect(() => startRule(guardian)).not.toThrow();
  });

  test.each(["identity:residence-accept", "identity:residence-refuse"] as const)(
    "%s refuses a tenant neither held nor refused, an --expect-latest that is not the latest declaration, a missing --reason and a missing --operator; nothing is written",
    async (command) => {
      seedLegacyAccount(db, guardian);
      seedLegacyAccount(db, second);
      seedLegacyAccount(db, third);
      seedLegacyAccount(db, invented(1));
      // Neither held nor refused: no declaration, a served one alone, one out of scope, one accepted.
      expect(await refusal(residenceDecisionLine(command, guardian, 1))).toBe(
        `refusing: the latest declaration of where ${guardian} lives is none, not 1: the Guardian has declared since, or this command came from the shell history. Run identity:show ${guardian} and decide again`,
      );
      const served = declared(guardian, "USA", "TX");
      expect(await refusal(residenceDecisionLine(command, guardian, served.declarationId))).toBe(
        `refusing: the answer of where ${guardian} lives is not waiting for a decision (it reads served): only an answer held for an operator, one an operator refused, or, to refuse it, one an operator accepted, is decided`,
      );
      const away = declared(second, "FRA");
      expect(await refusal(residenceDecisionLine(command, second, away.declarationId))).toBe(
        `refusing: the answer of where ${second} lives is not waiting for a decision (it reads not_served): only an answer held for an operator, one an operator refused, or, to refuse it, one an operator accepted, is decided`,
      );
      // One accepted: decided again only to refuse it, which takes the acceptance back (below).
      const accepted = heldAnswer(third);
      decidedBy(third, "accepted");
      if (command === "identity:residence-accept")
        expect(
          await refusal(residenceDecisionLine(command, third, accepted.declarationId)),
        ).toMatch(/it reads served\)/);

      // An --expect-latest that is not the latest declaration: the Guardian has answered since.
      const held = heldAnswer(invented(1));
      const earlier = held.declarationId - 1;
      expect(await refusal(residenceDecisionLine(command, invented(1), earlier))).toBe(
        `refusing: the latest declaration of where ${invented(1)} lives is ${held.declarationId}, not ${earlier}: the Guardian has declared since, or this command came from the shell history. Run identity:show ${invented(1)} and decide again`,
      );
      expect(await refusal(residenceDecisionLine(command, invented(1), "latest"))).toBe(
        "refusing: --expect-latest must be a declaration id, as identity:show prints it",
      );
      // The operator, and a reason, are the command's to give.
      expect(
        await commanderRefusal(
          residenceDecisionLine(command, invented(1), held.declarationId, { "--reason": null }),
        ),
      ).toBe("error: required option '--reason <text>' not specified");
      expect(
        await commanderRefusal(
          residenceDecisionLine(command, invented(1), held.declarationId, { "--operator": null }),
        ),
      ).toBe("error: required option '--operator <name>' not specified");
      expect(
        await refusal(
          residenceDecisionLine(command, invented(1), held.declarationId, { "--reason": "" }),
        ),
      ).toBe("refusing: --reason must not be empty");
      expect(
        await refusal(
          residenceDecisionLine(command, invented(1), held.declarationId, {
            "--operator": "Ops Example",
          }),
        ),
      ).toBe("refusing: --operator must match ^[a-z0-9._-]{2,40}$");

      expect(db.prepare("SELECT COUNT(*) AS n FROM guardian_residence_decisions").get()).toEqual({
        n: 1,
      });
    },
  );
});

describe("a refusal takes back an acceptance", () => {
  const NC = ["USA", "NC"] as const;
  const TX = ["USA", "TX"] as const;
  const standingOf = async (tenantId: string): Promise<string> =>
    (await run<{ residence: { standing: string } }>(["identity:show", tenantId])).output.residence
      .standing;
  /** A Guardian held after NC then TX, whose TX an operator accepted. Returns the TX row. */
  function accepted(tenantId: string): ResidenceDeclaration {
    declared(tenantId, ...NC);
    const home = declared(tenantId, ...TX);
    decidedBy(tenantId, "accepted");
    return home;
  }

  test("a Guardian accepted after NC then TX: the refusal records, identity:show reads refused and the gate answers residence_not_served; an acceptance then records and the standing reads served", async () => {
    seedLegacyAccount(db, guardian);
    const home = accepted(guardian);
    expect(await standingOf(guardian)).toBe("served");

    const refused = await run(
      residenceDecisionLine("identity:residence-refuse", guardian, home.declarationId),
    );
    expect(refused.output).toMatchObject({
      recorded: true,
      declarationId: home.declarationId,
      decision: "refused",
    });
    expect(refused.ops).toMatchObject([{ opslog: "guardian_residence_refused" }]);
    expect(await standingOf(guardian)).toBe("refused");
    expect(startRefusal(guardian)).toEqual(["residence_not_served", 403]);

    const again = await run(
      residenceDecisionLine("identity:residence-accept", guardian, home.declarationId),
    );
    expect(again.output).toMatchObject({ recorded: true, decision: "accepted" });
    expect(await standingOf(guardian)).toBe("served");
    expect(residences.decisions(guardian).map((d) => d.decision)).toEqual([
      "accepted",
      "refused",
      "accepted",
    ]);
  });

  test("the same Guardian after a later move from TX to GBR: the refusal with the GBR id records", async () => {
    seedLegacyAccount(db, guardian);
    accepted(guardian);
    const london = declared(guardian, "GBR");
    expect(await standingOf(guardian)).toBe("served");

    const { output } = await run(
      residenceDecisionLine("identity:residence-refuse", guardian, london.declarationId),
    );
    expect(output).toMatchObject({
      recorded: true,
      declarationId: london.declarationId,
      decision: "refused",
    });
    expect(await standingOf(guardian)).toBe("refused");
    expect(startRefusal(guardian)).toEqual(["residence_not_served", 403]);
  });

  test("a Guardian whose first answer is TX was never held: the refusal is refused, and nothing is written", async () => {
    seedLegacyAccount(db, guardian);
    const home = declared(guardian, ...TX);
    expect(
      await refusal(
        residenceDecisionLine("identity:residence-refuse", guardian, home.declarationId),
      ),
    ).toBe(
      `refusing: the answer of where ${guardian} lives is not waiting for a decision (it reads served): only an answer held for an operator, one an operator refused, or, to refuse it, one an operator accepted, is decided`,
    );
    expect(residences.decisions(guardian)).toEqual([]);
  });

  test("an acceptance of a Guardian already accepted is refused, and nothing is written", async () => {
    seedLegacyAccount(db, guardian);
    const home = accepted(guardian);
    expect(
      await refusal(
        residenceDecisionLine("identity:residence-accept", guardian, home.declarationId),
      ),
    ).toBe(
      `refusing: the answer of where ${guardian} lives is not waiting for a decision (it reads served): only an answer held for an operator, one an operator refused, or, to refuse it, one an operator accepted, is decided`,
    );
    expect(residences.decisions(guardian).map((d) => d.decision)).toEqual(["accepted"]);
  });

  test("an account let through by an operator's exception is decided by neither command: each refuses, with --yes or without, naming the withdrawal, and nothing is written", async () => {
    seedLegacyAccount(db, guardian);
    // TX, then ESP (not served), then TX held and accepted; then an exception for ESP, and ESP. The
    // hold of the last answer reads the acceptance, and the gate never reads it.
    declared(guardian, ...TX);
    declared(guardian, "ESP");
    declared(guardian, ...TX);
    decidedBy(guardian, "accepted");
    recordException(residences, guardian, { country: "ESP" }, "granted", {
      environment: "sandbox",
    });
    const spain = declared(guardian, "ESP");
    expect(await standingOf(guardian)).toBe("served");

    for (const command of ["identity:residence-refuse", "identity:residence-accept"] as const)
      for (const yes of [true, false])
        expect(
          await refusal(residenceDecisionLine(command, guardian, spain.declarationId, {}, yes)),
          `${command}${yes ? " --yes" : ""}`,
        ).toBe(
          `refusing: the place where ${guardian} lives is let through by an operator's exception, so a decision on a held answer changes nothing the doors read: identity:residence-exception-withdraw is the command that closes it`,
        );
    expect(residences.decisions(guardian).map((d) => d.decision)).toEqual(["accepted"]);
    expect(await standingOf(guardian)).toBe("served");
  });

  test("the refusal of an acceptance without --yes prints what it would write and writes nothing", async () => {
    seedLegacyAccount(db, guardian);
    const home = accepted(guardian);
    const { output, ops } = await run(
      residenceDecisionLine("identity:residence-refuse", guardian, home.declarationId, {}, false),
    );
    expect(output).toMatchObject({
      recorded: false,
      latestDeclarationId: home.declarationId,
      wouldRecord: { declarationId: home.declarationId, decision: "refused" },
    });
    expect(ops).toEqual([]);
    expect(residences.decisions(guardian).map((d) => d.decision)).toEqual(["accepted"]);
    expect(await standingOf(guardian)).toBe("served");
  });
});

describe("identity:residence-exception and identity:residence-exception-withdraw", () => {
  const GRANT = "identity:residence-exception";
  const WITHDRAW = "identity:residence-exception-withdraw";
  const sandbox = { environment: "sandbox" } as const;
  const exceptionRows = () =>
    db.prepare("SELECT COUNT(*) AS n FROM guardian_residence_exceptions").get();
  const wouldRecord = (tenantId: string, act: "granted" | "withdrawn") => ({
    tenantId,
    country: "ESP",
    region: null,
    act,
    reason: EXCEPTION_REASON,
    operator: OPERATOR,
    operatorOsUser: userInfo().username,
    // The environment the row counts on, the only one that reads it: this deployment's.
    environment: "sandbox",
  });

  test("a grant without --yes prints what it would write, whether the deployment asks and the account's standing now; it writes nothing and no ops line", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    askingFromTheEnvironment();
    const { output, ops } = await run(exceptionLine(GRANT, guardian, {}, false));
    expect(output).toEqual({
      recorded: false,
      asked: true,
      tenantId: guardian,
      wouldRecord: wouldRecord(guardian, "granted"),
      standing: "none",
      next: NOTHING_WRITTEN,
    });
    expect(ops).toEqual([]);
    expect(residences.exceptions(guardian)).toEqual([]);

    // A state the build leaves out of a served country, typed in lower case: the place as stored.
    declared(second, "USA", "NC");
    const nc = await run(
      exceptionLine(GRANT, second, { "--country": "usa", "--region": "nc" }, false),
    );
    expect(nc.output).toMatchObject({
      recorded: false,
      wouldRecord: { country: "USA", region: "NC", act: "granted" },
      standing: "not_served",
    });
    expect(exceptionRows()).toEqual({ n: 0 });
  });

  test("with --yes a grant writes one row with the operator and the OS user, and one ops line of ids; the account's declaration of that place then reads served and the start passes", async () => {
    seedLegacyAccount(db, guardian);
    askingFromTheEnvironment();
    const spain = declared(guardian, "ESP");
    expect(startRefusal(guardian)).toEqual(["residence_not_served", 403]);

    const { output, ops } = await run(exceptionLine(GRANT, guardian));

    expect(residences.exceptions(guardian)).toEqual([
      {
        exceptionId: 1,
        tenantId: guardian.toLowerCase(),
        country: "ESP",
        region: null,
        act: "granted",
        reason: EXCEPTION_REASON,
        operator: OPERATOR,
        operatorOsUser: userInfo().username,
        environment: "sandbox",
        decidedAt: expect.any(Number),
      },
    ]);
    expect(output).toEqual({
      recorded: true,
      exceptionId: 1,
      tenantId: guardian,
      act: "granted",
      country: "ESP",
      region: null,
      // The row's environment, the only one that reads it.
      environment: "sandbox",
      asked: true,
      standing: "served",
    });
    expect(ops).toEqual([
      {
        opslog: "guardian_residence_exception_granted",
        at: expect.any(String),
        exceptionId: 1,
        tenant: guardian.slice(0, 10),
        operator: OPERATOR,
      },
    ]);
    // No country, no region, no reason and no full wallet in the line.
    expect(JSON.stringify(ops)).not.toMatch(/ESP|own place/);
    expect(JSON.stringify(ops)).not.toContain(guardian);
    expect(() => startRule(guardian)).not.toThrow();
    // The declaration is as it was: the row keeps what the build answered for the place.
    expect(residences.declarations(guardian)).toEqual([spain]);
  });

  test("a grant refuses a missing --country, a place that is not one, a place the build serves, a country on the blocked list, a live exception for that place, the reserved operator name, and a missing reason or operator; nothing is written", async () => {
    seedLegacyAccount(db, guardian);
    seedLegacyAccount(db, second);
    seedLegacyAccount(db, third);
    // A missing --country: commander's refusal on the command line, the command's own in the
    // function.
    expect(await commanderRefusal(exceptionLine(GRANT, guardian, { "--country": null }))).toBe(
      "error: required option '--country <code>' not specified",
    );
    expect(
      thrownBy(() =>
        exceptResidence(db, config(), "granted", guardian, {
          reason: EXCEPTION_REASON,
          operator: OPERATOR,
          yes: true,
        }),
      ),
    ).toBe("refusing: --country is required");

    // Not a place: a code that is no country, a region with another country than USA, USA alone,
    // and a territory's code as a state.
    for (const place of [
      { "--country": "XYZ" },
      { "--country": "SPAIN" },
      { "--country": "esp ", "--region": "" },
      { "--country": "ESP", "--region": "TX" },
      { "--country": "USA" },
      { "--country": "USA", "--region": "PR" },
    ] as Options[])
      expect(await refusal(exceptionLine(GRANT, guardian, place)), JSON.stringify(place)).toBe(
        NOT_A_PLACE,
      );

    // A place the build serves needs none.
    const served: Options[] = [{ "--country": "GBR" }, { "--country": "USA", "--region": "TX" }];
    for (const place of served)
      for (const yes of [false, true])
        expect(await refusal(exceptionLine(GRANT, guardian, place, yes))).toBe(SERVED_PLACE);

    // The blocked list is the deployment's (CUB, IRN, PRK unless configured), read as configured.
    expect(await refusal(exceptionLine(GRANT, guardian, { "--country": "PRK" }))).toBe(
      BLOCKED_COUNTRY,
    );
    process.env.SCREENING_BLOCKED_COUNTRIES = "CUB,IRN,PRK,ESP";
    for (const yes of [false, true])
      expect(await refusal(exceptionLine(GRANT, guardian, {}, yes))).toBe(BLOCKED_COUNTRY);
    Reflect.deleteProperty(process.env, "SCREENING_BLOCKED_COUNTRIES");

    // A live exception for that place on this environment: its date in UTC and its operator.
    const live = recordException(residences, guardian, { country: "ESP" }, "granted", sandbox);
    for (const yes of [false, true])
      expect(await refusal(exceptionLine(GRANT, guardian, {}, yes))).toBe(
        `refusing: ${guardian} already holds a live exception for that place, granted 2026-12-08 12:00 UTC by ops.example (exception ${live.exceptionId}): a second one is not recorded`,
      );
    // One written on another environment is not this one's: a grant here is taken.
    recordException(residences, second, { country: "ESP" });
    expect((await run(exceptionLine(GRANT, second, {}, false))).output).toMatchObject({
      recorded: false,
      wouldRecord: { act: "granted" },
    });

    // The operator and the reason.
    expect(await refusal(exceptionLine(GRANT, third, { "--operator": "system" }))).toBe(
      "refusing: --operator system is reserved for the system's own rows, and a decision is an operator's",
    );
    expect(await refusal(exceptionLine(GRANT, third, { "--operator": "Ops Example" }))).toBe(
      "refusing: --operator must match ^[a-z0-9._-]{2,40}$",
    );
    expect(await refusal(exceptionLine(GRANT, third, { "--reason": "" }))).toBe(
      "refusing: --reason must not be empty",
    );
    expect(await commanderRefusal(exceptionLine(GRANT, third, { "--reason": null }))).toBe(
      "error: required option '--reason <text>' not specified",
    );
    expect(await commanderRefusal(exceptionLine(GRANT, third, { "--operator": null }))).toBe(
      "error: required option '--operator <name>' not specified",
    );
    expect(
      thrownBy(() =>
        exceptResidence(db, config(), "granted", third, {
          country: "ESP",
          reason: EXCEPTION_REASON,
          yes: true,
        }),
      ),
    ).toBe("refusing: --operator is required");
    expect(
      thrownBy(() =>
        exceptResidence(db, config(), "granted", third, {
          country: "ESP",
          operator: OPERATOR,
          yes: true,
        }),
      ),
    ).toBe("refusing: --reason is required");
    expect(await refusal(exceptionLine(GRANT, "0x1234"))).toBe(
      "refusing: 0x1234 is neither a wallet address nor an account id",
    );

    // The two fixture rows, and nothing else.
    expect(exceptionRows()).toEqual({ n: 2 });
  });

  test("a withdrawal: without --yes it writes nothing; with --yes one withdrawn row, one ops line of ids and a note of what stays, and the start then answers residence_not_served; granted again, served", async () => {
    seedLegacyAccount(db, guardian);
    askingFromTheEnvironment();
    declared(guardian, "ESP");
    await run(exceptionLine(GRANT, guardian));

    const dry = await run(exceptionLine(WITHDRAW, guardian, {}, false));
    expect(dry.output).toEqual({
      recorded: false,
      asked: true,
      tenantId: guardian,
      wouldRecord: wouldRecord(guardian, "withdrawn"),
      standing: "served",
      note: WITHDRAWAL_NOTE,
      next: NOTHING_WRITTEN,
    });
    expect(dry.ops).toEqual([]);
    expect(residences.exceptions(guardian).map((e) => e.act)).toEqual(["granted"]);

    const { output, ops } = await run(exceptionLine(WITHDRAW, guardian));
    expect(output).toEqual({
      recorded: true,
      exceptionId: 2,
      tenantId: guardian,
      act: "withdrawn",
      country: "ESP",
      region: null,
      environment: "sandbox",
      asked: true,
      standing: "not_served",
      note: WITHDRAWAL_NOTE,
    });
    expect(ops).toEqual([
      {
        opslog: "guardian_residence_exception_withdrawn",
        at: expect.any(String),
        exceptionId: 2,
        tenant: guardian.slice(0, 10),
        operator: OPERATOR,
      },
    ]);
    expect(JSON.stringify(ops)).not.toMatch(/ESP|own place/);
    expect(residences.exceptions(guardian)).toMatchObject([
      { exceptionId: 1, act: "granted" },
      {
        exceptionId: 2,
        act: "withdrawn",
        country: "ESP",
        region: null,
        reason: EXCEPTION_REASON,
        operator: OPERATOR,
        operatorOsUser: userInfo().username,
        environment: "sandbox",
      },
    ]);
    expect(startRefusal(guardian)).toEqual(["residence_not_served", 403]);

    // Granted again: let through again.
    expect((await run(exceptionLine(GRANT, guardian))).output).toMatchObject({
      recorded: true,
      exceptionId: 3,
      standing: "served",
    });
    expect(() => startRule(guardian)).not.toThrow();
  });

  test("a withdrawal refuses where no exception is live for that place, saying whether one was withdrawn before, when and by whom; a country put on the blocked list since its grant is withdrawn", async () => {
    seedLegacyAccount(db, guardian);
    // None on this environment for that place: one on another environment, and one for another
    // place, do not count.
    recordException(residences, guardian, { country: "ESP" });
    recordException(residences, guardian, { country: "FRA" }, "granted", sandbox);
    for (const yes of [false, true])
      expect(await refusal(exceptionLine(WITHDRAW, guardian, {}, yes))).toBe(
        `refusing: ${guardian} has never held an exception for that place on sandbox: there is nothing to withdraw`,
      );

    // Granted, then withdrawn: the withdrawal is named.
    recordException(residences, guardian, { country: "ESP" }, "granted", sandbox);
    const gone = recordException(residences, guardian, { country: "ESP" }, "withdrawn", {
      ...sandbox,
      at: Date.UTC(2026, 11, 9, 9, 30),
    });
    for (const yes of [false, true])
      expect(await refusal(exceptionLine(WITHDRAW, guardian, {}, yes))).toBe(
        `refusing: ${guardian} holds no live exception for that place: the last one was withdrawn 2026-12-09 09:30 UTC by ops.example (exception ${gone.exceptionId})`,
      );

    // A place that is not one is refused as a grant refuses it.
    expect(await refusal(exceptionLine(WITHDRAW, guardian, { "--country": "USA" }))).toBe(
      NOT_A_PLACE,
    );
    expect(exceptionRows()).toEqual({ n: 4 });

    // The scope and the blocked list are a grant's checks: a country put on the list since its
    // grant is withdrawn.
    process.env.SCREENING_BLOCKED_COUNTRIES = "CUB,IRN,PRK,FRA";
    const { output } = await run(exceptionLine(WITHDRAW, guardian, { "--country": "FRA" }));
    expect(output).toMatchObject({ recorded: true, act: "withdrawn", country: "FRA" });
    expect(exceptionRows()).toEqual({ n: 5 });
  });

  test("where the deployment does not ask where the Guardian lives, both commands still write, and print asked: false", async () => {
    seedLegacyAccount(db, guardian);
    // A sandbox with the switch off: the row can be ready before the deployment asks.
    const granted = await run(exceptionLine(GRANT, guardian));
    expect(granted.output).toEqual({
      recorded: true,
      exceptionId: 1,
      tenantId: guardian,
      act: "granted",
      country: "ESP",
      region: null,
      environment: "sandbox",
      asked: false,
      standing: "none",
    });
    expect(granted.ops).toMatchObject([{ opslog: "guardian_residence_exception_granted" }]);

    expect((await run(exceptionLine(WITHDRAW, guardian, {}, false))).output).toMatchObject({
      recorded: false,
      asked: false,
    });
    const withdrawn = await run(exceptionLine(WITHDRAW, guardian));
    expect(withdrawn.output).toMatchObject({ recorded: true, act: "withdrawn", asked: false });
    expect(withdrawn.ops).toMatchObject([{ opslog: "guardian_residence_exception_withdrawn" }]);
    expect(residences.exceptions(guardian).map((e) => e.act)).toEqual(["granted", "withdrawn"]);
  });

  test("on a database the API of this build has not started on, both commands refuse with the sentence, with --yes or without, and nothing is written; the reads refuse the same", async () => {
    seedLegacyAccount(db, guardian);
    const NOT_HERE =
      "refusing: the tables of where the Guardian lives are not here yet: start the API of this build once, then run this again";
    // Each of the three tables missing in turn: the exceptions' alone is a box between a pull of
    // this build and the API's start, the three a new box before its first start.
    for (const table of [
      "guardian_residence_declarations",
      "guardian_residence_decisions",
      "guardian_residence_exceptions",
    ]) {
      db.exec(`ALTER TABLE ${table} RENAME TO moved_aside`);
      for (const yes of [false, true]) {
        expect(await refusal(exceptionLine(GRANT, guardian, {}, yes)), table).toBe(NOT_HERE);
        expect(await refusal(exceptionLine(WITHDRAW, guardian, {}, yes)), table).toBe(NOT_HERE);
      }
      expect(await refusal(["identity:residences", "--excepted"]), table).toBe(NOT_HERE);
      expect(await refusal(["identity:show", guardian]), table).toBe(NOT_HERE);
      // No command migrates.
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = ?").all(table)).toEqual([]);
      db.exec(`ALTER TABLE moved_aside RENAME TO ${table}`);
    }
    expect(exceptionRows()).toEqual({ n: 0 });
  });
});

test("no ops line holds where the Guardian declared they live, and the lines of where they live hold no country at all", async () => {
  seedLegacyAccount(db, guardian);
  askingFromTheEnvironment();
  human(guardian, "1001");
  const held = heldAnswer(guardian);
  await run(residenceDecisionLine("identity:residence-refuse", guardian, held.declarationId));
  await run(residenceDecisionLine("identity:residence-accept", guardian, held.declarationId));
  // An operator's exception for another place, and its withdrawal: ids and the operator only.
  await run(exceptionLine("identity:residence-exception", guardian));
  await run(exceptionLine("identity:residence-exception-withdraw", guardian));
  await run(["identity:residences", "--flagged"]);
  await run(["identity:residences", "--held"]);
  await run(["identity:residences", "--excepted"]);
  await run(["identity:show", guardian]);
  // A document of another country than the one declared: the line says so, and names neither.
  await recorded(guardian, { "--country": "GBR" });

  const ops = printed.filter(isOpsLine).map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(ops.map((line) => line.opslog)).toEqual([
    "guardian_residence_refused",
    "guardian_residence_accepted",
    "guardian_residence_exception_granted",
    "guardian_residence_exception_withdrawn",
    "identity_recorded",
    "guardian_residence_differs",
  ]);
  // The declared places and the excepted one, in any line, and the exception's reason.
  // (`identity_recorded` names the document's country, GBR here, as it always has: the document,
  // not where the Guardian lives.)
  for (const line of ops) {
    expect(JSON.stringify(line)).not.toMatch(/USA|FRA|ESP|"TX"/);
    expect(JSON.stringify(line)).not.toContain(EXCEPTION_REASON);
  }
  for (const line of ops.filter((l) => String(l.opslog).startsWith("guardian_residence_")))
    for (const value of Object.values(line))
      expect(String(value), JSON.stringify(line)).not.toMatch(/^[A-Z]{2,3}$/);
});

// ── personal data ─────────────────────────────────────────────────────────────────────────────

test("no ops line of any command contains the name", async () => {
  seedLegacyAccount(db, guardian);
  seedLegacyAccount(db, third);
  seedLegacyAccount(db, second);
  // Nullifiers no timestamp or id could contain, so a match is a leak.
  const nullifiers = ["0x5eed00a1", "0x5eed00b2", "0x5eed00c3"] as const;
  human(guardian, nullifiers[0]);
  human(second, nullifiers[1]);
  human(third, nullifiers[2]);
  // A review accepted, then its name corrected, then revoked.
  const review = await recorded(guardian, { "--watchlist": "hit" });
  await run(decisionLine("identity:accept", guardian, review.checkId, "watchlist_false_positive"));
  await run(
    decisionLine("identity:correct-name", guardian, review.checkId + 1, "transliteration", {
      "--name-first": FIRST,
      "--name-last": "DUPONT-EXAMPLE",
    }),
  );
  await run(decisionLine("identity:revoke", guardian, review.checkId + 2, "fraud"));
  // A duplicate, refused.
  await recorded(third, { "--provider-ref": "vs_test_0003" });
  const duplicate = await recorded(second, { "--provider-ref": "vs_test_0002" });
  await run(decisionLine("identity:refuse", second, duplicate.checkId, "duplicate_identity"));
  await run(["identity:show", guardian]);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * DAY });
  await run(["identity:sweep", "--yes"]);

  const ops = printed.filter(isOpsLine);
  expect(ops.map((line) => (JSON.parse(line) as { opslog: string }).opslog)).toEqual([
    "identity_recorded",
    "identity_accepted",
    "identity_name_corrected",
    "identity_revoked",
    "identity_recorded",
    "identity_recorded",
    "identity_refused",
    "identity_names_erased",
  ]);
  // Nor any event the commands wrote.
  const events = JSON.stringify(db.prepare("SELECT * FROM identity_check_events").all());
  for (const text of [...ops, events]) {
    expect(text).not.toMatch(SURNAME);
    expect(text).not.toMatch(new RegExp(FIRST));
    for (const nullifier of nullifiers) expect(text).not.toContain(nullifier);
  }
});
