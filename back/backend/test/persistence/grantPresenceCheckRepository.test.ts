/**
 * The presence checks before a grant is served for signature (`grant_presence_checks`): opened
 * pending with an end 300 seconds later, settled once (passed with the session nullifier, written
 * under its UNIQUE in the pass's own transaction, or failed with a code), used once when passed,
 * and every pending one failed as the process starts; or, for an account Novi Corpus admits without
 * World ID, written passed at once with the reference of its entry on the list. Each move, and
 * each refusal of the table's triggers and CHECKs.
 *
 * Over a real in-memory database. Every account is one of anvil's published test accounts; every
 * nullifier is made up.
 */
import { randomUUID } from "node:crypto";
import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  GRANT_PRESENCE_REPLAYED,
  GRANT_PRESENCE_REQUEST_SECONDS,
  type NewGrantPresenceCheck,
  SqliteGrantPresenceCheckRepository,
} from "../../src/persistence/grantPresenceCheckRepository";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { EXCEPTION_CREDENTIAL } from "../../src/persistence/worldStore";
import { acct } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  CHAIN_ID,
  FACTORY,
} from "../helpers/customerCompanyFixtures";
import {
  type LegalBodyStores,
  customerCompany,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

const guardian = ANVIL_ACCOUNT_2.address;
const other = ANVIL_ACCOUNT_3.address;
/** Unix seconds: a check's opening second. */
const T = 1_800_000_000;
const hex32 = (digit: string) => `0x${digit.repeat(64)}` as Hex;
/** Made-up session nullifiers, in decimal. */
const NULLIFIER_1 = "4242424242424242424242424242424242424242";
const NULLIFIER_2 = "5353535353535353535353535353535353535353";
const PASS = { credential: "proof_of_human", worldEnvironment: "staging" } as const;
/** Made-up references of entries on the list of accounts Novi Corpus admits without World ID. */
const REFERENCE_1 = `exception:${"a1".repeat(32)}`;
const REFERENCE_2 = `exception:${"b2".repeat(32)}`;

let s: LegalBodyStores;
let checks: SqliteGrantPresenceCheckRepository;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  checks = new SqliteGrantPresenceCheckRepository(db);
});
afterEach(() => {
  s.db.close();
});

/** A draft legal body of `tenant`: a check's foreign key needs a body of its own tenant. */
function body(tenant = guardian): LegalBodyRecord {
  return s.repo.create({
    tenantId: acct(tenant),
    guardian: tenant,
    companyId: customerCompany(s, tenant),
    chainId: CHAIN_ID,
    factory: FACTORY,
    amendmentDelay: 172_800,
  });
}

let nonceCount = 0;
/** A check to open for `b`, a nonce of its own each time. */
function newCheck(
  b: LegalBodyRecord,
  over: Partial<NewGrantPresenceCheck> = {},
): NewGrantPresenceCheck {
  nonceCount += 1;
  return {
    checkId: randomUUID(),
    legalBodyId: b.legalBodyId,
    tenantId: b.tenantId,
    manifestHash: hex32("5"),
    grantNumber: 1,
    grantVersion: 1,
    grantDigest: hex32("7"),
    nonce: `0x${nonceCount.toString(16).padStart(64, "0")}` as Hex,
    signal: hex32("9"),
    at: T,
    ...over,
  };
}

const rows = () =>
  s.db.prepare("SELECT * FROM grant_presence_checks ORDER BY created_at, check_id").all() as Record<
    string,
    unknown
  >[];

describe("open, find and newestOf", () => {
  test("a check is opened pending, its end 300 seconds after its opening second, and read back as stored", () => {
    const b = body();
    const opened = checks.open(newCheck(b, { manifestHash: hex32("A"), grantDigest: hex32("B") }));
    expect(GRANT_PRESENCE_REQUEST_SECONDS).toBe(300);
    expect(opened).toEqual({
      checkId: opened.checkId,
      legalBodyId: b.legalBodyId,
      tenantId: guardian,
      manifestHash: hex32("a"),
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: hex32("b"),
      nonce: opened.nonce,
      signal: hex32("9"),
      status: "pending",
      failureCode: null,
      sessionNullifier: null,
      credential: null,
      worldEnvironment: null,
      exceptionReference: null,
      passedAt: null,
      createdAt: T,
      expiresAt: T + 300,
      usedAt: null,
    });
    expect(checks.find(opened.checkId)).toEqual(opened);
    expect(checks.find(randomUUID())).toBeUndefined();
    expect(checks.find("")).toBeUndefined();
  });

  test("a value no row may hold throws before anything is written", () => {
    const b = body();
    for (const over of [
      { checkId: "not a uuid" },
      { checkId: randomUUID().toUpperCase() },
      { tenantId: "0x1234" },
      { manifestHash: "0x55" },
      { grantDigest: hex32("g") },
      { nonce: `0x${"00".repeat(31)}` },
      { signal: "" },
      { grantNumber: 0 },
      { grantVersion: 1.5 },
      { at: T * 1000 },
      { legalBodyId: "" },
    ] as Partial<NewGrantPresenceCheck>[])
      expect(() => checks.open(newCheck(b, over)), JSON.stringify(over)).toThrow(
        LegalBodyInputError,
      );
    expect(rows()).toEqual([]);
  });

  test("a legal body that does not exist, or is another tenant's, is refused; the database refuses a check id or a nonce stored before", () => {
    const b = body();
    const theirs = body(other);
    expect(() => checks.open(newCheck(b, { legalBodyId: randomUUID() }))).toThrow(
      LegalBodyInputError,
    );
    expect(() => checks.open(newCheck(theirs, { tenantId: acct(guardian) }))).toThrow(
      LegalBodyInputError,
    );
    expect(rows()).toEqual([]);
    const first = checks.open(newCheck(b));
    expect(() => checks.open(newCheck(b, { checkId: first.checkId }))).toThrow(
      /born pending, once/,
    );
    expect(() => checks.open(newCheck(b, { nonce: first.nonce }))).toThrow(/born pending, once/);
    expect(rows()).toHaveLength(1);
  });

  test("the newest check of a legal body, whatever its status: by its opening second, then by its id", () => {
    const b = body();
    expect(checks.newestOf(b.legalBodyId)).toBeUndefined();
    const first = checks.open(newCheck(b, { at: T }));
    checks.fail(first.checkId, "presence_not_approved");
    const later = checks.open(newCheck(b, { at: T + 10 }));
    checks.open(newCheck(body(other), { at: T + 20 }));
    expect(checks.newestOf(b.legalBodyId)?.checkId).toBe(later.checkId);
    // Two in the same second: the greater id, the same on every read.
    const ids = [randomUUID(), randomUUID()].sort();
    for (const checkId of ids) checks.open(newCheck(b, { checkId, at: T + 30 }));
    expect(checks.newestOf(b.legalBodyId)?.checkId).toBe(ids[1]);
  });
});

describe("the checks of one grant: the one the adoption doors take, and the one the screen reads", () => {
  /** The binding every check of `newCheck` carries unless told otherwise. */
  const OWN = { manifestHash: hex32("5"), grantDigest: hex32("7") };

  test("the adoption doors take the newest passed check of the binding not used yet: newest by its pass, never a pending, failed or used one, nor one of another binding or body", () => {
    const b = body();
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)).toBeUndefined();
    const pending = checks.open(newCheck(b, { at: T + 50 }));
    const failed = checks.open(newCheck(b, { at: T + 60 }));
    checks.fail(failed.checkId, "presence_not_approved");
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)).toBeUndefined();

    // Opened first and passed last: newest by its pass, not by its opening.
    const early = checks.open(newCheck(b, { at: T }));
    const later = checks.open(newCheck(b, { at: T + 10 }));
    checks.pass(later.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 20 });
    checks.pass(early.checkId, { sessionNullifier: NULLIFIER_2, ...PASS, at: T + 30 });
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)?.checkId).toBe(early.checkId);

    // Used, it is never taken again: the next one is.
    expect(checks.markUsed(early.checkId, T + 40)).toBe(true);
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)?.checkId).toBe(later.checkId);
    expect(checks.markUsed(later.checkId, T + 40)).toBe(true);
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)).toBeUndefined();

    // Passed checks of another manifest hash, another grant digest, or another body: none counts.
    for (const [i, over] of [{ manifestHash: hex32("a") }, { grantDigest: hex32("b") }].entries()) {
      const c = checks.open(newCheck(b, { at: T + 70, ...over }));
      checks.pass(c.checkId, { sessionNullifier: `1${i}${NULLIFIER_1}`, ...PASS, at: T + 71 });
    }
    const theirs = checks.open(newCheck(body(other), { at: T + 70 }));
    checks.pass(theirs.checkId, { sessionNullifier: `9${NULLIFIER_1}`, ...PASS, at: T + 71 });
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)).toBeUndefined();
    // Asked for that other binding, in either letter case, its check is the one.
    expect(checks.newestUnusedPassOf(b.legalBodyId, { ...OWN, manifestHash: hex32("A") })).toEqual(
      expect.objectContaining({ manifestHash: hex32("a"), status: "passed" }),
    );
    expect(checks.find(pending.checkId)?.status).toBe("pending");
    // A value that is not a hash finds nothing.
    expect(
      checks.newestUnusedPassOf(b.legalBodyId, {
        manifestHash: undefined as unknown as Hex,
        grantDigest: OWN.grantDigest,
      }),
    ).toBeUndefined();
  });

  test("the screen reads the newest check of the binding, whatever its status, until one is used: then that one", () => {
    const b = body();
    expect(checks.newestBoundTo(b.legalBodyId, OWN)).toBeUndefined();
    const passed = checks.open(newCheck(b, { at: T }));
    checks.pass(passed.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 5 });
    expect(checks.newestBoundTo(b.legalBodyId, OWN)?.checkId).toBe(passed.checkId);
    // A newer one, pending or failed, is the newest; one of another binding is not read.
    const newer = checks.open(newCheck(b, { at: T + 10 }));
    checks.open(newCheck(b, { at: T + 20, grantDigest: hex32("b") }));
    expect(checks.newestBoundTo(b.legalBodyId, OWN)?.checkId).toBe(newer.checkId);
    checks.fail(newer.checkId, "presence_not_approved");
    expect(checks.newestBoundTo(b.legalBodyId, OWN)?.checkId).toBe(newer.checkId);
    // Once one is used, the used one, however old.
    checks.markUsed(passed.checkId, T + 30);
    checks.open(newCheck(b, { at: T + 40 }));
    expect(checks.newestBoundTo(b.legalBodyId, OWN)).toMatchObject({
      checkId: passed.checkId,
      usedAt: T + 30,
    });
    expect(checks.newestBoundTo(body(other).legalBodyId, OWN)).toBeUndefined();
  });
});

describe("the moves", () => {
  test("fail settles a pending check with its code, once", () => {
    const c = checks.open(newCheck(body()));
    expect(checks.fail(c.checkId, "presence_not_approved")).toBe(true);
    expect(checks.find(c.checkId)).toMatchObject({
      status: "failed",
      failureCode: "presence_not_approved",
      passedAt: null,
    });
    expect(checks.fail(c.checkId, "presence_verify_failed")).toBe(false);
    expect(checks.find(c.checkId)?.failureCode).toBe("presence_not_approved");
    expect(checks.fail(randomUUID(), "presence_not_approved")).toBe(false);
    expect(() => checks.fail(c.checkId, "Not A Code")).toThrow(LegalBodyInputError);
    expect(() => checks.fail(c.checkId, "")).toThrow(LegalBodyInputError);
  });

  test("pass settles a pending check with the session nullifier, the credential, World's environment and its second, once", () => {
    const c = checks.open(newCheck(body()));
    expect(checks.pass(c.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 42 })).toBe(
      "passed",
    );
    const passed = checks.find(c.checkId);
    expect(passed).toMatchObject({
      status: "passed",
      failureCode: null,
      sessionNullifier: NULLIFIER_1,
      credential: "proof_of_human",
      worldEnvironment: "staging",
      passedAt: T + 42,
      usedAt: null,
    });
    expect(checks.pass(c.checkId, { sessionNullifier: NULLIFIER_2, ...PASS, at: T + 50 })).toBe(
      "not_pending",
    );
    expect(checks.fail(c.checkId, "presence_not_approved")).toBe(false);
    expect(checks.find(c.checkId)).toEqual(passed);
  });

  test("a failed check is never passed", () => {
    const c = checks.open(newCheck(body()));
    checks.fail(c.checkId, "presence_not_approved");
    expect(checks.pass(c.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 1 })).toBe(
      "not_pending",
    );
    expect(checks.find(c.checkId)).toMatchObject({ status: "failed", sessionNullifier: null });
  });

  test("a session nullifier that passed a check before fails the second check presence_replayed, in the pass's own transaction", () => {
    const b = body();
    const first = checks.open(newCheck(b));
    const second = checks.open(newCheck(b, { at: T + 5 }));
    expect(GRANT_PRESENCE_REPLAYED).toBe("presence_replayed");
    checks.pass(first.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 10 });
    expect(
      checks.pass(second.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 20 }),
    ).toBe("replayed");
    expect(checks.find(second.checkId)).toMatchObject({
      status: "failed",
      failureCode: "presence_replayed",
      sessionNullifier: null,
      passedAt: null,
    });
    // The first check is as it was; the replayed one is settled.
    expect(checks.find(first.checkId)).toMatchObject({
      status: "passed",
      sessionNullifier: NULLIFIER_1,
    });
    expect(
      checks.pass(second.checkId, { sessionNullifier: NULLIFIER_2, ...PASS, at: T + 30 }),
    ).toBe("not_pending");
  });

  test("a pass's values no row may hold throw before anything is written", () => {
    const c = checks.open(newCheck(body()));
    for (const over of [
      { sessionNullifier: "0x2a" },
      { sessionNullifier: "042" },
      { sessionNullifier: "" },
      { sessionNullifier: "1".repeat(79) },
      { credential: "" },
      { credential: "c".repeat(65) },
      { worldEnvironment: "" },
      { at: (T + 1) * 1000 },
    ])
      expect(
        () =>
          checks.pass(c.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 1, ...over }),
        JSON.stringify(over),
      ).toThrow(LegalBodyInputError);
    expect(checks.find(c.checkId)?.status).toBe("pending");
  });

  test("markUsed sets a passed check's used_at once, and touches no other check", () => {
    const b = body();
    const passed = checks.open(newCheck(b));
    checks.pass(passed.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 10 });
    const pending = checks.open(newCheck(b));
    const failed = checks.open(newCheck(b));
    checks.fail(failed.checkId, "presence_not_approved");
    expect(checks.markUsed(passed.checkId, T + 100)).toBe(true);
    expect(checks.find(passed.checkId)?.usedAt).toBe(T + 100);
    expect(checks.markUsed(passed.checkId, T + 200)).toBe(false);
    expect(checks.find(passed.checkId)?.usedAt).toBe(T + 100);
    expect(checks.markUsed(pending.checkId, T + 100)).toBe(false);
    expect(checks.markUsed(failed.checkId, T + 100)).toBe(false);
    expect(checks.markUsed(randomUUID(), T + 100)).toBe(false);
    expect(checks.find(pending.checkId)?.usedAt).toBeNull();
    expect(checks.find(failed.checkId)?.usedAt).toBeNull();
    expect(() => checks.markUsed(passed.checkId, (T + 300) * 1000)).toThrow(LegalBodyInputError);
  });

  test("a use before the pass is refused by the table", () => {
    const c = checks.open(newCheck(body()));
    checks.pass(c.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 10 });
    expect(() => checks.markUsed(c.checkId, T + 9)).toThrow(/CHECK constraint failed/);
    expect(checks.find(c.checkId)?.usedAt).toBeNull();
  });

  test("failPending fails every pending check with the code, and answers how many", () => {
    const b = body();
    const pendingA = checks.open(newCheck(b));
    const pendingB = checks.open(newCheck(body(other)));
    const passed = checks.open(newCheck(b));
    checks.pass(passed.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 10 });
    const failed = checks.open(newCheck(b));
    checks.fail(failed.checkId, "presence_not_approved");
    expect(checks.failPending("presence_request_lost")).toBe(2);
    for (const id of [pendingA.checkId, pendingB.checkId])
      expect(checks.find(id)).toMatchObject({
        status: "failed",
        failureCode: "presence_request_lost",
      });
    expect(checks.find(passed.checkId)?.status).toBe("passed");
    expect(checks.find(failed.checkId)?.failureCode).toBe("presence_not_approved");
    expect(checks.failPending("presence_request_lost")).toBe(0);
    expect(() => checks.failPending("Lost!")).toThrow(LegalBodyInputError);
  });
});

describe("openPassedByException: a check passed by Novi Corpus's exception, for an account it admits without World ID", () => {
  test("one row, passed at its opening second, credential novi_exception, the entry's reference, no session nullifier and no World environment; read back as stored", () => {
    const b = body();
    const written = checks.openPassedByException({
      ...newCheck(b, { manifestHash: hex32("A"), grantDigest: hex32("B") }),
      exceptionReference: REFERENCE_1,
    });
    expect(EXCEPTION_CREDENTIAL).toBe("novi_exception");
    expect(written).toEqual({
      checkId: written.checkId,
      legalBodyId: b.legalBodyId,
      tenantId: guardian,
      manifestHash: hex32("a"),
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: hex32("b"),
      nonce: written.nonce,
      signal: hex32("9"),
      status: "passed",
      failureCode: null,
      sessionNullifier: null,
      credential: EXCEPTION_CREDENTIAL,
      worldEnvironment: null,
      exceptionReference: REFERENCE_1,
      passedAt: T,
      createdAt: T,
      expiresAt: T + 300,
      usedAt: null,
    });
    expect(checks.find(written.checkId)).toEqual(written);
    expect(rows()).toEqual([
      expect.objectContaining({
        status: "passed",
        credential: "novi_exception",
        exception_reference: REFERENCE_1,
        session_nullifier: null,
        world_environment: null,
        passed_at: T,
        created_at: T,
      }),
    ]);
  });

  test("the readers and markUsed take it as any passed check: the doors' check, the screen's, used once; pass and fail leave it as it is", () => {
    const b = body();
    const OWN = { manifestHash: hex32("5"), grantDigest: hex32("7") };
    const written = checks.openPassedByException({
      ...newCheck(b),
      exceptionReference: REFERENCE_1,
    });
    expect(checks.newestOf(b.legalBodyId)?.checkId).toBe(written.checkId);
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)?.checkId).toBe(written.checkId);
    expect(checks.newestBoundTo(b.legalBodyId, OWN)?.checkId).toBe(written.checkId);
    expect(
      checks.pass(written.checkId, { sessionNullifier: NULLIFIER_1, ...PASS, at: T + 1 }),
    ).toBe("not_pending");
    expect(checks.fail(written.checkId, "presence_not_approved")).toBe(false);
    expect(checks.failPending("presence_request_lost")).toBe(0);
    expect(checks.find(written.checkId)).toEqual(written);
    expect(checks.markUsed(written.checkId, T + 60)).toBe(true);
    expect(checks.markUsed(written.checkId, T + 61)).toBe(false);
    expect(checks.find(written.checkId)).toEqual({ ...written, usedAt: T + 60 });
    expect(checks.newestUnusedPassOf(b.legalBodyId, OWN)).toBeUndefined();
  });

  test("the same refusals as open: a legal body that does not exist, or is another tenant's; and a reference of another shape throws before anything is written", () => {
    const b = body();
    const theirs = body(other);
    expect(() =>
      checks.openPassedByException({
        ...newCheck(b, { legalBodyId: randomUUID() }),
        exceptionReference: REFERENCE_1,
      }),
    ).toThrow(LegalBodyInputError);
    expect(() =>
      checks.openPassedByException({
        ...newCheck(theirs, { tenantId: acct(guardian) }),
        exceptionReference: REFERENCE_1,
      }),
    ).toThrow(LegalBodyInputError);
    for (const exceptionReference of [
      "",
      "a1".repeat(32),
      `exception:${"A1".repeat(32)}`,
      `exception:${"a1".repeat(31)}`,
      `exception:${"a1".repeat(32)}0`,
      `Exception:${"a1".repeat(32)}`,
      "4242424242424242424242424242424242424242",
      undefined,
    ])
      expect(
        () =>
          checks.openPassedByException({
            ...newCheck(b),
            exceptionReference: exceptionReference as string,
          }),
        String(exceptionReference),
      ).toThrow(LegalBodyInputError);
    expect(() =>
      checks.openPassedByException({
        ...newCheck(b, { checkId: "not a uuid" }),
        exceptionReference: REFERENCE_1,
      }),
    ).toThrow(LegalBodyInputError);
    expect(rows()).toEqual([]);
  });

  test("a pass with novi_exception as its credential is refused by the table: the row stays pending", () => {
    const c = checks.open(newCheck(body()));
    expect(() =>
      checks.pass(c.checkId, {
        sessionNullifier: NULLIFIER_1,
        credential: EXCEPTION_CREDENTIAL,
        worldEnvironment: "staging",
        at: T + 1,
      }),
    ).toThrow(/CHECK constraint failed/);
    expect(checks.find(c.checkId)).toMatchObject({ status: "pending", credential: null });
  });
});

describe("the table's own guards", () => {
  let b: LegalBodyRecord;
  beforeEach(() => {
    b = body();
  });

  const CHECK_ID = "6f1c2a3b-4d5e-4f60-8a71-9b2c3d4e5f60";
  const insert = (over: Record<string, unknown> = {}, verb = "INSERT") =>
    s.db
      .prepare(
        `${verb} INTO grant_presence_checks
           (check_id, legal_body_id, tenant_id, manifest_hash, grant_number, grant_version,
            grant_digest, nonce, signal, status, failure_code, session_nullifier, credential,
            world_environment, exception_reference, created_at, expires_at, passed_at, used_at)
         VALUES (@check_id, @legal_body_id, @tenant_id, @manifest_hash, @grant_number,
           @grant_version, @grant_digest, @nonce, @signal, @status, @failure_code,
           @session_nullifier, @credential, @world_environment, @exception_reference,
           @created_at, @expires_at, @passed_at, @used_at)`,
      )
      .run({
        check_id: CHECK_ID,
        legal_body_id: b.legalBodyId,
        tenant_id: b.tenantId,
        manifest_hash: hex32("5"),
        grant_number: 1,
        grant_version: 1,
        grant_digest: hex32("7"),
        nonce: hex32("1"),
        signal: hex32("9"),
        status: "pending",
        failure_code: null,
        session_nullifier: null,
        credential: null,
        world_environment: null,
        exception_reference: null,
        created_at: T,
        expires_at: T + 300,
        passed_at: null,
        used_at: null,
        ...over,
      });
  const set = (sql: string) =>
    s.db.prepare(`UPDATE grant_presence_checks SET ${sql} WHERE check_id = ?`).run(CHECK_ID);
  const PASS_SQL = `status = 'passed', session_nullifier = '${NULLIFIER_1}',
    credential = 'proof_of_human', world_environment = 'staging', passed_at = ${T + 10}`;

  test("a row of the right shape is taken", () => {
    expect(() => insert()).not.toThrow();
  });

  test.each([
    ["a check id that is not 36 characters", { check_id: "c1" }],
    ["a manifest hash in upper case", { manifest_hash: hex32("A") }],
    ["a grant digest of 31 bytes", { grant_digest: `0x${"77".repeat(31)}` }],
    ["a signal without 0x", { signal: "9".repeat(66) }],
    ["a grant number of 0", { grant_number: 0 }],
    ["a grant version as text", { grant_version: "v1" }],
    ["a time in milliseconds", { created_at: T * 1000, expires_at: T * 1000 + 300 }],
    ["an end that is not after the start", { expires_at: T }],
    ["a pending row with a failure code", { failure_code: "presence_not_approved" }],
    ["a pending row with a nullifier", { session_nullifier: NULLIFIER_1 }],
    ["a pending row with a credential", { credential: "proof_of_human" }],
    ["a pending row with World's environment", { world_environment: "staging" }],
    ["a pending row with a pass's second", { passed_at: T + 1 }],
    ["a pending row used", { used_at: T + 1 }],
  ])("%s is refused", (_what, over) => {
    expect(() => insert(over)).toThrow(/CHECK constraint failed/);
    expect(rows()).toEqual([]);
  });

  test("a row is born pending, once: never settled at birth, never replaced", () => {
    expect(() => insert({ status: "failed", failure_code: "presence_not_approved" })).toThrow(
      /born pending, once/,
    );
    // The birth trigger runs before the CHECKs: a status that is not one is refused there.
    expect(() => insert({ status: "expired" })).toThrow(/born pending, once/);
    expect(() => insert({ tenant_id: "0x1234" })).toThrow(/CHECK constraint failed/);
    expect(() => insert({ legal_body_id: "lb_none" })).toThrow(/FOREIGN KEY/);
    insert();
    expect(() => insert({ nonce: hex32("2") }, "INSERT OR REPLACE")).toThrow(/born pending, once/);
    expect(() =>
      insert({ check_id: "7f1c2a3b-4d5e-4f60-8a71-9b2c3d4e5f60" }, "INSERT OR REPLACE"),
    ).toThrow(/born pending, once/);
    expect(rows()).toEqual([expect.objectContaining({ check_id: CHECK_ID, nonce: hex32("1") })]);
  });

  test("the columns of a settlement are set exactly when its status says", () => {
    insert();
    for (const sql of [
      "status = 'failed'",
      `status = 'failed', failure_code = 'presence_not_approved', passed_at = ${T + 1}`,
      "status = 'passed', credential = 'proof_of_human'",
      `status = 'passed', session_nullifier = '${NULLIFIER_1}', credential = 'proof_of_human', world_environment = 'staging'`,
      `${PASS_SQL}, failure_code = 'presence_not_approved'`,
      `status = 'passed', session_nullifier = '0x2a', credential = 'proof_of_human', world_environment = 'staging', passed_at = ${T + 10}`,
      `status = 'passed', session_nullifier = '${NULLIFIER_1}', credential = 'proof_of_human', world_environment = 'staging', passed_at = ${T - 1}`,
      "status = 'failed', failure_code = 'Presence Lost'",
    ])
      expect(() => set(sql), sql).toThrow(/CHECK constraint failed/);
    expect(rows()[0]?.status).toBe("pending");
  });

  test("a pending row moves once, to passed or failed; a passed row is used once; nothing else moves", () => {
    insert();
    const moves =
      /a pending check is settled once, to passed or failed; a passed check is used once; nothing else moves/;
    // What a check is bound to never moves, pending or settled.
    for (const sql of [
      `signal = '${hex32("8")}'`,
      `nonce = '${hex32("2")}'`,
      `manifest_hash = '${hex32("6")}'`,
      `grant_digest = '${hex32("6")}'`,
      "grant_number = 2",
      "grant_version = 2",
      `expires_at = ${T + 600}`,
      `created_at = ${T + 1}`,
      `tenant_id = '${other}'`,
    ])
      expect(() => set(sql), sql).toThrow(moves);
    expect(() => set("status = 'pending'")).toThrow(moves);
    // Settled to passed: never back, never failed, never passed again with other values.
    set(PASS_SQL);
    expect(() =>
      set(
        "status = 'pending', session_nullifier = NULL, credential = NULL, world_environment = NULL, passed_at = NULL",
      ),
    ).toThrow(moves);
    expect(() =>
      set(
        "status = 'failed', failure_code = 'presence_replayed', session_nullifier = NULL, credential = NULL, world_environment = NULL, passed_at = NULL",
      ),
    ).toThrow(moves);
    expect(() => set(`passed_at = ${T + 11}`)).toThrow(moves);
    expect(() => set("credential = 'device'")).toThrow(moves);
    // Its use: once, and its pass's values unchanged with it.
    expect(() => set(`used_at = ${T + 20}, passed_at = ${T + 11}`)).toThrow(moves);
    set(`used_at = ${T + 20}`);
    expect(() => set(`used_at = ${T + 21}`)).toThrow(moves);
    expect(() => set("used_at = NULL")).toThrow(moves);
    expect(rows()[0]).toMatchObject({ status: "passed", passed_at: T + 10, used_at: T + 20 });
  });

  test("a failed row never moves again", () => {
    insert();
    set("status = 'failed', failure_code = 'presence_not_approved'");
    const moves = /nothing else moves/;
    expect(() => set("failure_code = 'presence_verify_failed'")).toThrow(moves);
    expect(() => set("status = 'pending', failure_code = NULL")).toThrow(moves);
    expect(() => set(`failure_code = NULL, ${PASS_SQL}`)).toThrow(moves);
    expect(rows()[0]).toMatchObject({ status: "failed", failure_code: "presence_not_approved" });
  });

  /** A row passed by Novi Corpus's exception, as the repository writes one. */
  const EXCEPTION_ROW = {
    status: "passed",
    credential: "novi_exception",
    exception_reference: REFERENCE_1,
    passed_at: T,
  };

  test("a row passed by the exception is taken at birth: passed at its opening second, novi_exception, its reference, no session nullifier, no World environment", () => {
    expect(() => insert(EXCEPTION_ROW)).not.toThrow();
    expect(rows()).toEqual([
      expect.objectContaining({
        status: "passed",
        credential: "novi_exception",
        exception_reference: REFERENCE_1,
        session_nullifier: null,
        world_environment: null,
        passed_at: T,
        used_at: null,
      }),
    ]);
  });

  test.each([
    ["a reference on a pending row", { exception_reference: REFERENCE_1 }],
    [
      "a reference on a pending row, with novi_exception",
      { exception_reference: REFERENCE_1, credential: "novi_exception" },
    ],
    [
      "a passed World row carrying a reference",
      {
        ...EXCEPTION_ROW,
        session_nullifier: NULLIFIER_1,
        credential: "proof_of_human",
        world_environment: "staging",
      },
    ],
    ["a reference and a session nullifier", { ...EXCEPTION_ROW, session_nullifier: NULLIFIER_1 }],
    ["a reference and World's environment", { ...EXCEPTION_ROW, world_environment: "staging" }],
    ["a reference passed after its opening second", { ...EXCEPTION_ROW, passed_at: T + 1 }],
    ["a reference with another credential", { ...EXCEPTION_ROW, credential: "proof_of_human" }],
    ["a reference with no credential", { ...EXCEPTION_ROW, credential: null }],
    [
      "a reference in upper case",
      { ...EXCEPTION_ROW, exception_reference: `exception:${"A1".repeat(32)}` },
    ],
    [
      "a reference of 63 hexadecimal characters",
      { ...EXCEPTION_ROW, exception_reference: `exception:${"a".repeat(63)}` },
    ],
    [
      "a reference of 65 hexadecimal characters",
      { ...EXCEPTION_ROW, exception_reference: `exception:${"a".repeat(65)}` },
    ],
    [
      "a reference without its prefix",
      { ...EXCEPTION_ROW, exception_reference: `exceptions${"a1".repeat(32)}` },
    ],
    ["an empty reference", { ...EXCEPTION_ROW, exception_reference: "" }],
    [
      "a reference in bytes, not text",
      { ...EXCEPTION_ROW, exception_reference: Buffer.from(REFERENCE_1) },
    ],
    [
      "a reference with a NUL inside",
      { ...EXCEPTION_ROW, exception_reference: `exception:${"a".repeat(32)}\0${"a".repeat(31)}` },
    ],
  ])("%s is refused", (_what, over) => {
    expect(() => insert(over)).toThrow(/CHECK constraint failed/);
    expect(rows()).toEqual([]);
  });

  test("born with a reference: never failed, never used at birth, never over a stored check", () => {
    const born = /born pending, once/;
    expect(() =>
      insert({
        status: "failed",
        failure_code: "presence_not_approved",
        exception_reference: REFERENCE_1,
      }),
    ).toThrow(born);
    expect(() => insert({ ...EXCEPTION_ROW, used_at: T + 1 })).toThrow(born);
    insert(EXCEPTION_ROW);
    expect(() => insert({ ...EXCEPTION_ROW, nonce: hex32("2") }, "INSERT OR REPLACE")).toThrow(
      born,
    );
    expect(rows()).toEqual([expect.objectContaining({ check_id: CHECK_ID, nonce: hex32("1") })]);
  });

  test("a World check never takes a reference, pending, passed or failed, and never passes with novi_exception", () => {
    insert();
    const moves = /nothing else moves/;
    expect(() => set(`exception_reference = '${REFERENCE_1}'`)).toThrow(moves);
    expect(() => set(`${PASS_SQL}, exception_reference = '${REFERENCE_1}'`)).toThrow(moves);
    expect(() =>
      set(
        `status = 'passed', credential = 'novi_exception', exception_reference = '${REFERENCE_1}', passed_at = ${T}`,
      ),
    ).toThrow(moves);
    expect(() =>
      set(
        `status = 'passed', session_nullifier = '${NULLIFIER_1}', credential = 'novi_exception', world_environment = 'staging', passed_at = ${T + 10}`,
      ),
    ).toThrow(/CHECK constraint failed/);
    set(PASS_SQL);
    expect(() => set(`exception_reference = '${REFERENCE_1}'`)).toThrow(moves);
    expect(rows()[0]).toMatchObject({
      status: "passed",
      credential: "proof_of_human",
      exception_reference: null,
    });
    // A failed one neither.
    const failedId = "7f1c2a3b-4d5e-4f60-8a71-9b2c3d4e5f60";
    insert({ check_id: failedId, nonce: hex32("2") });
    const update = (sql: string) =>
      s.db.prepare(`UPDATE grant_presence_checks SET ${sql} WHERE check_id = ?`).run(failedId);
    expect(() =>
      update(
        `status = 'failed', failure_code = 'presence_not_approved', exception_reference = '${REFERENCE_1}'`,
      ),
    ).toThrow(moves);
    update("status = 'failed', failure_code = 'presence_not_approved'");
    expect(() => update(`exception_reference = '${REFERENCE_1}'`)).toThrow(moves);
  });

  test("the reference never changes after the insert; the row is used once, and nothing else of it moves", () => {
    insert(EXCEPTION_ROW);
    const moves = /nothing else moves/;
    for (const sql of [
      `exception_reference = '${REFERENCE_2}'`,
      "exception_reference = NULL",
      `exception_reference = NULL, session_nullifier = '${NULLIFIER_1}', credential = 'proof_of_human', world_environment = 'staging'`,
      "credential = 'proof_of_human'",
      `passed_at = ${T + 1}`,
      "status = 'failed', failure_code = 'presence_replayed', credential = NULL, exception_reference = NULL, passed_at = NULL",
      `used_at = ${T + 20}, exception_reference = '${REFERENCE_2}'`,
    ])
      expect(() => set(sql), sql).toThrow(moves);
    set(`used_at = ${T + 20}`);
    expect(() => set(`exception_reference = '${REFERENCE_2}'`)).toThrow(moves);
    expect(() => set(`used_at = ${T + 21}`)).toThrow(moves);
    expect(rows()[0]).toMatchObject({
      status: "passed",
      exception_reference: REFERENCE_1,
      used_at: T + 20,
    });
  });

  test("no trigger of the table reads legal_bodies, so a migration can rebuild that table with checks stored", () => {
    insert();
    const triggers = s.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'grant_presence_checks'",
      )
      .all() as { sql: string }[];
    expect(triggers).toHaveLength(2);
    for (const t of triggers) expect(t.sql).not.toMatch(/legal_bodies/);
    // The rebuild a written migration makes: a new table, the rows copied, the old one dropped,
    // the new one renamed, with foreign keys off.
    const { sql } = s.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'legal_bodies'")
      .get() as { sql: string };
    s.db.pragma("foreign_keys = OFF");
    s.db.transaction(() => {
      s.db.exec(sql.replace(/\blegal_bodies\b/, "legal_bodies_new"));
      s.db.exec("INSERT INTO legal_bodies_new SELECT * FROM legal_bodies");
      s.db.exec("DROP TABLE legal_bodies");
      s.db.exec("ALTER TABLE legal_bodies_new RENAME TO legal_bodies");
    })();
    s.db.pragma("foreign_keys = ON");
    expect(s.db.pragma("foreign_key_check")).toEqual([]);
    expect(checks.find(CHECK_ID)?.legalBodyId).toBe(b.legalBodyId);
  });

  test("migrate run twice leaves the table, its index, its triggers and its rows as they were", () => {
    insert();
    const schema = () =>
      s.db
        .prepare(
          "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'grant_presence_checks' ORDER BY type, name",
        )
        .all();
    const before = { schema: schema(), rows: rows() };
    expect(before.schema.map((o) => (o as { name: string }).name)).toEqual([
      "idx_grant_presence_checks_body",
      "sqlite_autoindex_grant_presence_checks_2",
      "sqlite_autoindex_grant_presence_checks_3",
      "grant_presence_checks",
      "trg_grant_presence_checks_born_pending",
      "trg_grant_presence_checks_moves",
    ]);
    migrate(s.db);
    migrate(s.db);
    expect({ schema: schema(), rows: rows() }).toEqual(before);
  });
});
