/**
 * The operator's commands over the World ID exception list: `world-exception:add`,
 * `world-exception:remove` and `world-exception:list`; the boot line on production; and the refusal
 * `identity:record` holds on production for an account Novi Corpus admits without World ID.
 *
 * Each command opens the database through the configuration, so every test works in a temporary
 * data directory, migrated, and reads the rows through its own connection over the same file. The
 * exported functions are called with a configuration of the test's own (a testnet unless the case
 * says mainnet) and a fixed clock; one run through `buildCli` proves the registration.
 *
 * Every address is an invention, never a real wallet, and every name a made-up fixture.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ACCEPTED_CREDENTIALS } from "../../src/adapters/worldid/guardianGate";
import { recordIdentity } from "../../src/cli/identity";
import { buildCli } from "../../src/cli/index";
import { osUser } from "../../src/cli/operator";
import {
  addWorldException,
  listWorldExceptions,
  removeWorldException,
  worldExceptionBootLine,
} from "../../src/cli/worldException";
import { type Config, loadConfig } from "../../src/config/env";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteLegalBodyRepository } from "../../src/persistence/legalBodyRepository";
import { SqliteTenantFirstSeenRepository } from "../../src/persistence/tenantFirstSeenRepository";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { acct, seedLegacyAccount } from "../helpers/accounts";
import { seedCompany } from "../helpers/formationFakes";

/** Invented addresses, in lower case: each one's checksummed spelling has capital letters. */
const A = "0xacce550000000000000000000000000000a0001a";
const B = "0xacce550000000000000000000000000000b0002b";

const ACTION = "guardian-verification";
const REASON = "admitted by hand";

/** 2026-12-23T10:00:00Z. */
const T0 = Date.parse("2026-12-23T10:00:00.000Z");
const HOUR = 3_600_000;
const clock = (ms: number) => () => ms;
const iso = (ms: number) => new Date(ms).toISOString();

type Cfg = Pick<Config, "world" | "accessList" | "arcNetwork">;
const WORLD: NonNullable<Config["world"]> = {
  appId: "app_test",
  rpId: "rp_test",
  rpSigningKey: `0x${"1".repeat(64)}`,
  action: ACTION,
  requireGuardian: true,
  environment: "production",
  attestMinAge: 18,
};
const TESTNET: Cfg = { world: WORLD, accessList: { required: false }, arcNetwork: "testnet" };
const MAINNET: Cfg = { world: WORLD, accessList: { required: true }, arcNetwork: "mainnet" };
const NO_WORLD: Cfg = { ...TESTNET, world: undefined };

const VOUCH =
  "Adding this address says: Novi Corpus knows the person behind this wallet, that person is one person, and no other account on this list or with a World ID is theirs.";
const REMOVED_NOTE =
  "From this account's next request the legal body doors refuse it: it cannot start, sign, narrow or revoke anything there, and its legal bodies' statements read guardianHumanVerified false. Sessions, API keys and agent connections of the account are not ended by this command. Nothing on chain changed.";
const REVOKE_ADVICE =
  "Its grants stay in force until an operator stops them: run legal-body:revoke for each legal body listed here with revoked false.";
const NO_WORLD_NOTE =
  "World ID is not configured on this server, so what else is on record for this account was not read.";
const WAIVER_NOTE =
  "A waiver code is still on record for this account: a door that accepts a waiver still accepts it.";
const WORLD_ID_STANDS_NOTE =
  "This account has its own World ID verification on record, which stands: this removal changes nothing it can do, and its statements read as before.";
const NOTHING_ADDED = "nothing was written: run the same command with --yes to add this address";
const NOTHING_REMOVED =
  "nothing was written: run the same command with --yes to remove this address";
const NOT_HERE =
  "refusing: the World ID exception table is not here yet: start the API of this build once, then run this again";
const NO_WORLD_REFUSAL =
  "refusing: World ID is not configured on this server, so there is no check to except an account from";

let dir: string;
let db: Database.Database;
let list: SqliteWorldIdExceptionRepository;
/** Every line written to standard output, the commands' and the ops lines alike. */
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "world-exception-commands-"));
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  // No World ID configured through the environment: the run through `buildCli` needs none.
  for (const name of [
    "ARC_NETWORK",
    "ACCESS_LIST_REQUIRED",
    "DOOLA_API_KEY",
    "OPERATOR_NAME",
    "WORLD_APP_ID",
    "WORLD_RP_ID",
    "WORLD_RP_SIGNING_KEY",
    "WORLD_ACTION",
    "WORLD_ENVIRONMENT",
  ])
    Reflect.deleteProperty(process.env, name);
  db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  // The commands find each wallet's account in the wallet table: A's and B's, as the backfill
  // writes them for accounts of before.
  for (const address of [A, B]) seedLegacyAccount(db, getAddress(address));
  list = new SqliteWorldIdExceptionRepository(db);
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

const isOpsLine = (line: string): boolean => {
  try {
    const parsed = JSON.parse(line) as unknown;
    return typeof parsed === "object" && parsed !== null && "opslog" in parsed;
  } catch {
    return false;
  }
};

/** The ops lines written so far, parsed. */
const opsLines = (): Record<string, unknown>[] =>
  printed.filter(isOpsLine).map((line) => JSON.parse(line) as Record<string, unknown>);

/** The rows of the list, its history and the human records. */
const rowsOf = () => ({
  exceptions: db.prepare("SELECT * FROM world_id_exceptions ORDER BY address").all(),
  changes: db.prepare("SELECT * FROM world_id_exception_changes ORDER BY change_id").all(),
  verifications: db.prepare("SELECT * FROM guardian_verifications ORDER BY nullifier").all(),
});
const NO_ROWS = { exceptions: [], changes: [], verifications: [] };

const totalChanges = (): number =>
  (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;

/** The refusal's message: the call must throw. */
function refusalOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

function added(
  address: string,
  at: number,
  cfg: Cfg = TESTNET,
  label = "entry-a",
  operator = "op-a",
) {
  return addWorldException(
    db,
    cfg,
    address,
    { label, reason: REASON, operator, yes: true },
    clock(at),
  );
}

function removed(
  address: string,
  at: number,
  cfg: Cfg = TESTNET,
  reason = "entry ended",
  operator = "op-b",
) {
  return removeWorldException(db, cfg, address, { reason, operator, yes: true }, clock(at));
}

/** The record the store serves the account for the guardian action, as every door reads it. */
const served = (address: string) =>
  new SqliteWorldStore(db).findByTenant(getAddress(address), ACTION);

/** A World row of the account, as the World ID routes or the waiver route record one, under
 *  World's production environment unless the case names another. */
function worldRow(
  address: string,
  credential: string,
  nullifier: string,
  at: number,
  environment = "production",
): void {
  const recorded = new SqliteWorldStore(db).recordVerification({
    nullifier,
    action: ACTION,
    tenantId: getAddress(address),
    issuerSchemaId: 1,
    credential,
    environment,
    verifiedAt: at,
    expiresAtMin: null,
  });
  if (!recorded) throw new Error("the World row was not recorded");
}

/** Puts the account on the access list, as `access:add` would, without its ops line. */
function onAccessList(address: string): void {
  new SqliteAccessListRepository(db).add({
    address,
    label: "entry-a",
    at: T0 - HOUR,
    operator: "op-a",
    osUser: osUser(),
  });
}

/** Two draft legal bodies of the account, as the order door's first write leaves each one. */
function twoLegalBodies(address: string): void {
  const tenantId = getAddress(address);
  const companyId = seedCompany(new SqliteCompanyRepository(db), {
    companyId: "company-a",
    tenantId,
  });
  const bodies = new SqliteLegalBodyRepository(db);
  for (let i = 0; i < 2; i++)
    bodies.create({
      tenantId: acct(tenantId),
      guardian: tenantId,
      companyId,
      chainId: 5_042_002,
      factory: getAddress("0x00000000000000000000000000000000000fac70"),
      amendmentDelay: 172_800,
    });
}

/** The account's legal bodies as the removal prints them: each row of `listByTenant`, and whether
 *  it has a revoked event. */
const legalBodiesOf = (address: string) => {
  const bodies = new SqliteLegalBodyRepository(db);
  return bodies.listByTenant(getAddress(address)).map((b) => ({
    legalBodyId: b.legalBodyId,
    status: b.bindingState,
    revoked: bodies.listEvents(b.legalBodyId).some((e) => e.kind === "revoked"),
  }));
};

/** Revokes the legal body as `legal-body:revoke` does: one revoked event, through the repository. */
function revokedBody(legalBodyId: string): void {
  new SqliteLegalBodyRepository(db).recordEvent(legalBodyId, "revoked", "operator:op-a", null, {
    reason: "revoked first",
  });
}

// ── world-exception:add ───────────────────────────────────────────────────────────────────────

describe("world-exception:add", () => {
  test("without --yes it prints what it would write and the sentence it vouches for, and writes nothing, no ops line", () => {
    const changes = totalChanges();

    expect(
      addWorldException(
        db,
        TESTNET,
        A,
        { label: "entry-a", reason: REASON, operator: "op-a" },
        clock(T0),
      ),
    ).toEqual({
      written: false,
      wouldAdd: {
        address: getAddress(A),
        label: "entry-a",
        reason: REASON,
        environment: "sandbox",
      },
      previous: null,
      everSignedIn: false,
      onAccessList: false,
      vouch: VOUCH,
      next: NOTHING_ADDED,
    });
    expect(rowsOf()).toEqual(NO_ROWS);
    expect(totalChanges()).toBe(changes);
    expect(opsLines()).toEqual([]);
  });

  test("the dry run says whether the wallet ever signed in, and when it first did", () => {
    new SqliteTenantFirstSeenRepository(db).recordFirstSeen(A, T0 - 2 * HOUR);

    expect(
      addWorldException(
        db,
        TESTNET,
        A,
        { label: "entry-a", reason: REASON, operator: "op-a" },
        clock(T0),
      ),
    ).toMatchObject({ written: false, everSignedIn: true, firstSeenAt: iso(T0 - 2 * HOUR) });
  });

  test("with --yes, the address in lower case: the entry under the checksummed address, and a human record of the exception kind under a random reference that no output holds", () => {
    // The two spellings differ, so the test says something.
    expect(getAddress(A)).not.toBe(A);

    const out = added(A, T0);

    expect(out).toEqual({
      written: true,
      address: getAddress(A),
      label: "entry-a",
      reason: REASON,
      environment: "sandbox",
      addedAt: iso(T0),
      operator: "op-a",
      previous: null,
      onAccessList: false,
    });
    const entry = list.find(A);
    expect(entry).toMatchObject({
      address: getAddress(A),
      environment: "sandbox",
      label: "entry-a",
      reason: REASON,
      addedAt: T0,
      addedBy: "op-a",
      addedOsUser: osUser(),
      removed: null,
    });
    expect(listWorldExceptions(db, TESTNET, {})).toMatchObject({
      listed: [{ address: getAddress(A), label: "entry-a" }],
    });
    // The session carries the checksummed spelling: the store serves the record under it.
    const record = served(A);
    expect(record).toMatchObject({
      tenantId: getAddress(A),
      credential: "novi_exception",
      environment: "sandbox",
      verifiedAt: T0,
    });
    const reference = entry?.reference as string;
    expect(record?.nullifier).toMatch(/^exception:[0-9a-f]{64}$/);
    expect(record?.nullifier).toBe(reference);
    expect(reference.toLowerCase()).not.toContain(A.slice(2).toLowerCase());
    // Never printed: not in the output, not on the ops line.
    expect(JSON.stringify(out)).not.toContain(reference);
    expect(printed.join("\n")).not.toContain(reference);
    expect(JSON.stringify(out)).not.toContain("exception:");
  });

  test("each write writes one world_id_exception_changed line with the first ten characters of the address, the operator and the OS user, never the label, the reason or the reference", () => {
    added(A, T0, TESTNET, "entry-a", "op-a");
    const reference = list.find(A)?.reference as string;
    removed(A, T0 + HOUR, TESTNET, "entry ended", "op-b");

    expect(opsLines()).toEqual([
      {
        opslog: "world_id_exception_changed",
        at: expect.any(String),
        act: "added",
        tenant: "0xACcE5500…",
        operator: "op-a",
        osUser: osUser(),
      },
      {
        opslog: "world_id_exception_changed",
        at: expect.any(String),
        act: "removed",
        tenant: "0xACcE5500…",
        operator: "op-b",
        osUser: osUser(),
      },
    ]);
    const lines = printed.filter(isOpsLine).join("\n");
    for (const text of ["entry-a", REASON, "entry ended", reference, "exception:"])
      expect(lines).not.toContain(text);
  });
});

// ── On mainnet an account is on the access list before it is added ───────────────────────────

describe("the access list, on mainnet and on testnet", () => {
  test("on mainnet a wallet not on the access list is refused, with or without --yes, and nothing is written", () => {
    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          addWorldException(
            db,
            MAINNET,
            A,
            { label: "entry-a", reason: REASON, operator: "op-a", yes },
            clock(T0),
          ),
        ),
      ).toBe(
        `refusing: ${getAddress(A)} is not on the access list: on a production deployment an account is put on the access list first (access:add)`,
      );
    expect(rowsOf()).toEqual(NO_ROWS);
    expect(opsLines()).toEqual([]);
  });

  test("on mainnet a wallet on the access list is added, its entry and its record under the production environment", () => {
    onAccessList(A);

    expect(
      addWorldException(
        db,
        MAINNET,
        A,
        { label: "entry-a", reason: REASON, operator: "op-a" },
        clock(T0),
      ),
    ).toMatchObject({
      written: false,
      wouldAdd: { environment: "production" },
      onAccessList: true,
    });
    expect(added(A, T0, MAINNET)).toMatchObject({
      written: true,
      environment: "production",
      onAccessList: true,
    });
    expect(list.find(A)?.environment).toBe("production");
    expect(served(A)).toMatchObject({ credential: "novi_exception", environment: "production" });
  });

  test("on testnet a wallet not on the access list is added, and the output says it is not on it; one on it says so", () => {
    expect(added(A, T0)).toMatchObject({
      written: true,
      environment: "sandbox",
      onAccessList: false,
    });
    onAccessList(B);
    expect(added(B, T0)).toMatchObject({ written: true, onAccessList: true });
  });
});

// ── The operator's slips ─────────────────────────────────────────────────────────────────────

describe("what an add refuses", () => {
  test("an address already on the exception list is refused, naming when and by whom it was added", () => {
    added(A, T0);
    const before = rowsOf();

    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          addWorldException(
            db,
            TESTNET,
            A,
            { label: "entry-b", reason: REASON, operator: "op-c", yes },
            clock(T0 + HOUR),
          ),
        ),
      ).toBe(
        `refusing: ${getAddress(A)} is already on the exception list: added ${iso(T0)} by op-a`,
      );

    expect(rowsOf()).toEqual(before);
    expect(opsLines()).toHaveLength(1);
  });

  test("an account with a World ID verification on record is refused: there is nothing to except", () => {
    expect(ACCEPTED_CREDENTIALS.has("orb")).toBe(true);
    worldRow(A, "orb", `0x${"4".repeat(64)}`, T0 - HOUR);
    const before = rowsOf();

    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          addWorldException(
            db,
            TESTNET,
            A,
            { label: "entry-a", reason: REASON, operator: "op-a", yes },
            clock(T0),
          ),
        ),
      ).toBe(
        `refusing: ${getAddress(A)} already has a World ID verification on record (orb): there is nothing to except`,
      );
    expect(rowsOf()).toEqual(before);
    expect(list.find(A)).toBeUndefined();
    expect(opsLines()).toEqual([]);
  });

  test("each credential World ID verifies with is refused the same way", () => {
    [...ACCEPTED_CREDENTIALS].forEach((credential, i) => {
      const account = getAddress(`0xacce55${"0".repeat(32)}${String(i).padStart(2, "0")}`);
      seedLegacyAccount(db, account);
      worldRow(account, credential, `0x${String(i).padStart(64, "5")}`, T0 - HOUR);
      expect(
        refusalOf(() =>
          addWorldException(
            db,
            TESTNET,
            account,
            { label: "entry-a", reason: REASON, operator: "op-a", yes: true },
            clock(T0),
          ),
        ),
      ).toBe(
        `refusing: ${account} already has a World ID verification on record (${credential}): there is nothing to except`,
      );
    });
    expect(list.list({ includeRemoved: true })).toEqual([]);
  });

  test("on production, an accepted-grade row recorded under World's test environment does not count: the add is not refused, and the exception record is served after it; on a sandbox the same row refuses the add", () => {
    worldRow(A, "orb", `0x${"4".repeat(64)}`, T0 - HOUR, "staging");
    onAccessList(A);

    expect(
      addWorldException(
        db,
        MAINNET,
        A,
        { label: "entry-a", reason: REASON, operator: "op-a" },
        clock(T0),
      ),
    ).toMatchObject({ written: false, wouldAdd: { environment: "production" } });
    expect(
      refusalOf(() =>
        addWorldException(
          db,
          TESTNET,
          A,
          { label: "entry-a", reason: REASON, operator: "op-a", yes: true },
          clock(T0),
        ),
      ),
    ).toBe(
      `refusing: ${getAddress(A)} already has a World ID verification on record (orb): there is nothing to except`,
    );
    expect(list.find(A)).toBeUndefined();

    expect(added(A, T0, MAINNET)).toMatchObject({ written: true, environment: "production" });
    expect(served(A)).toMatchObject({ credential: "novi_exception", environment: "production" });
  });

  test("an account with a waiver on record is added, and its exception record is the one served", () => {
    worldRow(A, "waiver", "waiver:0001", T0 - HOUR);

    expect(added(A, T0)).toMatchObject({ written: true });
    expect(served(A)?.credential).toBe("novi_exception");
  });

  test("on a server whose World ID is not configured, an add is refused and nothing is written", () => {
    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          addWorldException(
            db,
            NO_WORLD,
            A,
            { label: "entry-a", reason: REASON, operator: "op-a", yes },
            clock(T0),
          ),
        ),
      ).toBe(NO_WORLD_REFUSAL);
    expect(rowsOf()).toEqual(NO_ROWS);
  });

  test("on a database never migrated each command refuses, and none migrates", () => {
    const fresh = openDatabase(join(dir, "never-migrated.db"));
    try {
      for (const yes of [false, true]) {
        expect(
          refusalOf(() =>
            addWorldException(
              fresh,
              TESTNET,
              A,
              { label: "entry-a", reason: REASON, operator: "op-a", yes },
              clock(T0),
            ),
          ),
        ).toBe(NOT_HERE);
        expect(
          refusalOf(() =>
            removeWorldException(
              fresh,
              TESTNET,
              A,
              { reason: "entry ended", operator: "op-a", yes },
              clock(T0),
            ),
          ),
        ).toBe(NOT_HERE);
      }
      expect(refusalOf(() => listWorldExceptions(fresh, TESTNET, {}))).toBe(NOT_HERE);
      expect(
        refusalOf(() => listWorldExceptions(fresh, TESTNET, { all: true, history: true })),
      ).toBe(NOT_HERE);
      expect(fresh.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
    } finally {
      fresh.close();
    }
  });
});

// ── world-exception:remove ───────────────────────────────────────────────────────────────────

describe("world-exception:remove", () => {
  test("without --yes it prints the account's legal bodies and the note it would print, and writes nothing", () => {
    added(A, T0);
    twoLegalBodies(A);
    const before = rowsOf();
    const changes = totalChanges();
    const bodies = legalBodiesOf(A);
    expect(bodies).toHaveLength(2);
    expect(bodies.map((b) => [b.status, b.revoked])).toEqual([
      ["draft", false],
      ["draft", false],
    ]);

    expect(
      removeWorldException(
        db,
        TESTNET,
        A,
        { reason: "entry ended", operator: "op-b" },
        clock(T0 + HOUR),
      ),
    ).toEqual({
      written: false,
      wouldRemove: { address: getAddress(A), label: "entry-a", reason: "entry ended" },
      legalBodies: bodies,
      notRevoked: 2,
      note: `${REMOVED_NOTE} ${REVOKE_ADVICE}`,
      next: NOTHING_REMOVED,
    });
    expect(rowsOf()).toEqual(before);
    expect(totalChanges()).toBe(changes);
    expect(opsLines()).toHaveLength(1);
    expect(served(A)?.credential).toBe("novi_exception");
  });

  test("an account with no legal body prints an empty list", () => {
    added(A, T0);

    expect(
      removeWorldException(
        db,
        TESTNET,
        A,
        { reason: "entry ended", operator: "op-b" },
        clock(T0 + HOUR),
      ),
    ).toMatchObject({ written: false, legalBodies: [], notRevoked: 0, note: REMOVED_NOTE });
    expect(removed(A, T0 + HOUR)).toMatchObject({
      written: true,
      legalBodies: [],
      notRevoked: 0,
      note: REMOVED_NOTE,
    });
  });

  test("with --yes the entry is removed and the fixed note printed; the record is no longer served, and its row is kept", () => {
    added(A, T0);
    twoLegalBodies(A);
    const reference = list.find(A)?.reference;

    expect(removed(A, T0 + HOUR, TESTNET, "entry ended", "op-b")).toEqual({
      written: true,
      address: getAddress(A),
      removedAt: iso(T0 + HOUR),
      operator: "op-b",
      legalBodies: legalBodiesOf(A),
      notRevoked: 2,
      note: `${REMOVED_NOTE} ${REVOKE_ADVICE}`,
    });
    expect(list.find(A)?.removed).toEqual({
      at: T0 + HOUR,
      by: "op-b",
      osUser: osUser(),
      reason: "entry ended",
    });
    expect(served(A)).toBeUndefined();
    expect(
      db
        .prepare("SELECT nullifier, credential FROM guardian_verifications WHERE tenant_id = ?")
        .all(getAddress(A)),
    ).toEqual([{ nullifier: reference, credential: "novi_exception" }]);
  });

  test("a legal body revoked first reads revoked true; the note tells the operator to revoke only while one listed is not, in the dry run and in the write", () => {
    added(A, T0);
    twoLegalBodies(A);
    const [first, second] = legalBodiesOf(A);
    revokedBody(first?.legalBodyId as string);
    const oneLeft = [
      { legalBodyId: first?.legalBodyId, status: "draft", revoked: true },
      { legalBodyId: second?.legalBodyId, status: "draft", revoked: false },
    ];
    expect(legalBodiesOf(A)).toEqual(oneLeft);

    for (const yes of [false, true])
      expect(
        removeWorldException(
          db,
          TESTNET,
          A,
          { reason: "entry ended", operator: "op-b", yes },
          clock(T0 + HOUR),
        ),
        `yes: ${yes}`,
      ).toMatchObject({
        written: yes,
        legalBodies: oneLeft,
        notRevoked: 1,
        note: `${REMOVED_NOTE} ${REVOKE_ADVICE}`,
      });
  });

  test("every listed legal body revoked: notRevoked 0, and no advice to revoke, in the dry run and in the write", () => {
    added(A, T0);
    twoLegalBodies(A);
    for (const body of legalBodiesOf(A)) revokedBody(body.legalBodyId);
    const bodies = legalBodiesOf(A);
    expect(bodies.map((b) => b.revoked)).toEqual([true, true]);

    for (const yes of [false, true]) {
      const out = removeWorldException(
        db,
        TESTNET,
        A,
        { reason: "entry ended", operator: "op-b", yes },
        clock(T0 + HOUR),
      );
      expect(out, `yes: ${yes}`).toMatchObject({
        written: yes,
        legalBodies: bodies,
        notRevoked: 0,
        note: REMOVED_NOTE,
      });
      expect(out.note).not.toContain("legal-body:revoke");
    }
  });

  test("an account that also holds a waiver: the note adds that the waiver is still on record, in the dry run and in the write", () => {
    worldRow(A, "waiver", "waiver:0001", T0 - HOUR);
    added(A, T0);
    const note = `${REMOVED_NOTE} ${WAIVER_NOTE}`;

    expect(
      removeWorldException(
        db,
        TESTNET,
        A,
        { reason: "entry ended", operator: "op-b" },
        clock(T0 + HOUR),
      ),
    ).toMatchObject({ written: false, note });
    expect(removed(A, T0 + HOUR)).toMatchObject({ written: true, note });
    expect(served(A)?.credential).toBe("waiver");
  });

  test("removing an address never added, and one already removed, is refused", () => {
    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          removeWorldException(
            db,
            TESTNET,
            B,
            { reason: "entry ended", operator: "op-b", yes },
            clock(T0),
          ),
        ),
      ).toBe(
        `refusing: ${getAddress(B)} is not on the exception list: it was never added. Check that it is the address you meant: world-exception:list --all prints every address ever added`,
      );

    added(A, T0);
    removed(A, T0 + HOUR, TESTNET, "entry ended", "op-b");
    const before = rowsOf();
    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          removeWorldException(
            db,
            TESTNET,
            A,
            { reason: "again", operator: "op-c", yes },
            clock(T0 + 2 * HOUR),
          ),
        ),
      ).toBe(
        `refusing: ${getAddress(A)} is not on the exception list: it was removed ${iso(T0 + HOUR)} by op-b`,
      );
    expect(rowsOf()).toEqual(before);
    expect(opsLines()).toHaveLength(2);
  });

  test("on a server whose World ID is not configured, a removal still writes, with the note that says what else is on record was not read", () => {
    added(A, T0);

    expect(
      removeWorldException(
        db,
        NO_WORLD,
        A,
        { reason: "entry ended", operator: "op-b" },
        clock(T0 + HOUR),
      ),
    ).toMatchObject({ written: false, note: NO_WORLD_NOTE });
    expect(removed(A, T0 + HOUR, NO_WORLD)).toMatchObject({ written: true, note: NO_WORLD_NOTE });
    expect(list.isActive(A)).toBe(false);
  });

  test("on production, a removal over an accepted-grade row recorded under World's test environment prints the note of a removal, not the one of a World ID that stands, the same in the dry run and the write", () => {
    worldRow(A, "orb", `0x${"4".repeat(64)}`, T0 - HOUR, "staging");
    onAccessList(A);
    added(A, T0, MAINNET);

    expect(
      removeWorldException(
        db,
        MAINNET,
        A,
        { reason: "entry ended", operator: "op-b" },
        clock(T0 + HOUR),
      ),
    ).toMatchObject({ written: false, note: REMOVED_NOTE });
    expect(removed(A, T0 + HOUR, MAINNET)).toMatchObject({ written: true, note: REMOVED_NOTE });
    expect(served(A)).toMatchObject({ credential: "orb", environment: "staging" });
  });
});

// ── Added again after a removal, and a World ID verification recorded after the add ──────────

describe("added again, and a World ID that arrives later", () => {
  test("added again after a removal: previous holds both dates, the same reference is served again, and the history holds the three changes", () => {
    added(A, T0, TESTNET, "entry-a", "op-a");
    const reference = served(A)?.nullifier;
    removed(A, T0 + HOUR, TESTNET, "entry ended", "op-b");
    expect(served(A)).toBeUndefined();
    const previous = { addedAt: iso(T0), removedAt: iso(T0 + HOUR) };

    expect(
      addWorldException(
        db,
        TESTNET,
        A,
        { label: "entry-b", reason: REASON, operator: "op-c" },
        clock(T0 + 2 * HOUR),
      ),
    ).toMatchObject({ written: false, previous });
    expect(added(A, T0 + 2 * HOUR, TESTNET, "entry-b", "op-c")).toMatchObject({
      written: true,
      label: "entry-b",
      previous,
    });

    expect(served(A)).toMatchObject({
      credential: "novi_exception",
      nullifier: reference,
      verifiedAt: T0 + 2 * HOUR,
    });
    expect(list.find(A)?.reference).toBe(reference);
    expect(rowsOf().verifications).toHaveLength(1);
    const address = getAddress(A);
    expect(listWorldExceptions(db, TESTNET, { history: true })).toEqual({
      accessListRequired: false,
      listed: [
        {
          address,
          label: "entry-b",
          reason: REASON,
          environment: "sandbox",
          addedAt: iso(T0 + 2 * HOUR),
          addedBy: "op-c",
        },
      ],
      history: [
        {
          address,
          act: "added",
          at: iso(T0),
          by: "op-a",
          label: "entry-a",
          reason: REASON,
          environment: "sandbox",
        },
        {
          address,
          act: "removed",
          at: iso(T0 + HOUR),
          by: "op-b",
          label: null,
          reason: "entry ended",
          environment: "sandbox",
        },
        {
          address,
          act: "added",
          at: iso(T0 + 2 * HOUR),
          by: "op-c",
          label: "entry-b",
          reason: REASON,
          environment: "sandbox",
        },
      ],
    });
  });

  test("a World ID verification recorded after the add: the removal says it changes nothing, a new add is refused, and the World ID record is served throughout", () => {
    added(A, T0);
    worldRow(A, "orb", `0x${"4".repeat(64)}`, T0 + HOUR);
    expect(served(A)?.credential).toBe("orb");

    expect(
      removeWorldException(
        db,
        TESTNET,
        A,
        { reason: "entry ended", operator: "op-b" },
        clock(T0 + 2 * HOUR),
      ),
    ).toMatchObject({ written: false, note: WORLD_ID_STANDS_NOTE });
    expect(served(A)?.credential).toBe("orb");
    expect(removed(A, T0 + 2 * HOUR)).toMatchObject({
      written: true,
      note: WORLD_ID_STANDS_NOTE,
    });
    expect(served(A)?.credential).toBe("orb");

    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          addWorldException(
            db,
            TESTNET,
            A,
            { label: "entry-a", reason: REASON, operator: "op-a", yes },
            clock(T0 + 3 * HOUR),
          ),
        ),
      ).toBe(
        `refusing: ${getAddress(A)} already has a World ID verification on record (orb): there is nothing to except`,
      );
    expect(served(A)?.credential).toBe("orb");
    expect(list.isActive(A)).toBe(false);
  });
});

// ── world-exception:list ─────────────────────────────────────────────────────────────────────

describe("world-exception:list", () => {
  test("list prints the active entries, each with its reason and environment, never a reference; --all adds the removed ones; each says whether the access list is required", () => {
    added(A, T0, TESTNET, "entry-a", "op-a");
    added(B, T0 + HOUR, TESTNET, "entry-b", "op-b");
    removed(B, T0 + 2 * HOUR, TESTNET, "entry ended", "op-c");
    const listedA = {
      address: getAddress(A),
      label: "entry-a",
      reason: REASON,
      environment: "sandbox",
      addedAt: iso(T0),
      addedBy: "op-a",
    };

    const plain = listWorldExceptions(db, TESTNET, {});
    expect(plain).toEqual({ accessListRequired: false, listed: [listedA] });
    const all = listWorldExceptions(db, MAINNET, { all: true });
    expect(all).toEqual({
      accessListRequired: true,
      listed: [listedA],
      removed: [
        {
          address: getAddress(B),
          label: "entry-b",
          reason: REASON,
          environment: "sandbox",
          addedAt: iso(T0 + HOUR),
          addedBy: "op-b",
          removedAt: iso(T0 + 2 * HOUR),
          removedBy: "op-c",
          removedReason: "entry ended",
        },
      ],
    });
    const everything = JSON.stringify([
      plain,
      all,
      listWorldExceptions(db, TESTNET, { all: true, history: true }),
    ]);
    for (const entry of list.list({ includeRemoved: true }))
      expect(everything).not.toContain(entry.reference);
    expect(everything).not.toContain("exception:");
  });

  test("list writes nothing", () => {
    added(A, T0);
    added(B, T0 + HOUR);
    removed(B, T0 + 2 * HOUR);
    const before = rowsOf();
    const changes = totalChanges();
    const lines = opsLines().length;

    listWorldExceptions(db, TESTNET, {});
    listWorldExceptions(db, TESTNET, { all: true, history: true });

    expect(rowsOf()).toEqual(before);
    expect(totalChanges()).toBe(changes);
    expect(opsLines()).toHaveLength(lines);
  });

  test("world-exception:list is registered and runs against the configured database, with no World ID configured", async () => {
    added(A, T0);
    const noChain = () => {
      throw new Error("this command must not build a chain context");
    };
    const from = printed.length;

    await buildCli(noChain).parseAsync(["node", "cli", "world-exception:list"]);

    const outputs = printed.slice(from).filter((line) => !isOpsLine(line));
    expect(outputs).toHaveLength(1);
    expect(JSON.parse(outputs[0] as string)).toEqual({
      accessListRequired: false,
      listed: [
        {
          address: getAddress(A),
          label: "entry-a",
          reason: REASON,
          environment: "sandbox",
          addedAt: iso(T0),
          addedBy: "op-a",
        },
      ],
    });
  });
});

// ── The boot line ────────────────────────────────────────────────────────────────────────────

describe("the boot line", () => {
  test("a production deployment with accounts on the list says how many; none, or a sandbox, says nothing", () => {
    expect(worldExceptionBootLine("production", 2)).toBe(
      "⚠ 2 accounts are admitted without World ID on this production deployment (world-exception:list)",
    );
    expect(worldExceptionBootLine("production", 1)).toBe(
      "⚠ 1 account is admitted without World ID on this production deployment (world-exception:list)",
    );
    expect(worldExceptionBootLine("production", 0)).toBeUndefined();
    expect(worldExceptionBootLine("sandbox", 5)).toBeUndefined();
  });
});

// ── identity:record ──────────────────────────────────────────────────────────────────────────

describe("identity:record for an account on the list", () => {
  /** The deployment's whole configuration, with the keys the identity record needs: constant
   *  test keys. */
  function identityConfig(over: Partial<Config> = {}): Config {
    process.env.FORMATION_PII_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.IDENTITY_NAME_HMAC_KEY = Buffer.alloc(32, 5).toString("hex");
    process.env.WORLD_APP_ID = "app_test";
    process.env.WORLD_RP_ID = "rp_test";
    process.env.WORLD_RP_SIGNING_KEY = `0x${"1".repeat(64)}`;
    for (const name of [
      "DOOLA_WEBHOOK_SECRET",
      "DOOLA_ENVIRONMENT",
      "FORMATION_PII_KEY_PREVIOUS",
      "IDENTITY_REVERIFY_YEARS",
      "LEGAL_BODY_AGREEMENT_VERSION",
      "LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX",
      "SCREENING_BLOCKED_COUNTRIES",
    ])
      Reflect.deleteProperty(process.env, name);
    return { ...loadConfig(), ...over };
  }

  /** A pass typed in from the provider's dashboard, as commander hands the options over. */
  const recordOpts = (yes: boolean) => ({
    provider: "stripe",
    providerRef: "vs_test_0001",
    result: "passed",
    nameFirst: "Jean",
    nameLast: "DUPONT",
    country: "USA",
    documentType: "passport",
    liveness: "passed",
    watchlist: "clear",
    operator: "op-a",
    expectLatest: "none",
    yes,
  });

  test("on production it is refused, with or without --yes, and nothing is written", () => {
    const cfg = identityConfig({ arcNetwork: "mainnet" });
    expect(cfg.world?.action).toBe(ACTION);
    onAccessList(A);
    added(A, T0, cfg);
    expect(served(A)).toMatchObject({ credential: "novi_exception", environment: "production" });

    for (const yes of [false, true])
      expect(refusalOf(() => recordIdentity(db, cfg, A, recordOpts(yes)))).toBe(
        "refusing: this account is admitted without World ID: its identity check must be the automatic one, so no check is recorded by hand for it",
      );
    expect(new SqliteIdentityRepository(db).list(getAddress(A))).toEqual([]);
  });

  test("on a sandbox it is recorded as today, on the exception record", () => {
    const cfg = identityConfig();
    added(A, T0, cfg);

    expect(recordIdentity(db, cfg, A, recordOpts(true))).toMatchObject({
      recorded: true,
      tenantId: getAddress(A),
    });
    expect(new SqliteIdentityRepository(db).latest(getAddress(A))).toMatchObject({
      nullifier: list.find(A)?.reference,
      environment: "sandbox",
    });
  });
});
