/**
 * The presence check's two doors: the request door opens a check of the draft's grant with World,
 * in its order, each refusal at its step, and answers the open check again while it lives; the
 * status door reads a check and settles it once World answered. World sits behind its two seams,
 * an opener and a settler, which these tests replace: nothing here talks to World.
 *
 * For an account Novi Corpus admits without World ID, the request door skips World: it writes a
 * check passed at once, of the account's reference, and answers it as admitted, with no link.
 *
 * The database is real (in memory). Every name, company and filing number is an invention, every
 * key one of anvil's published test accounts, and every session id, nullifier, reference, link and
 * answer of World made up, in World's shapes.
 */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SqliteEmailOutbox } from "../../src/email/outbox";
import { grantSignatureNoticeIdempotencyKey } from "../../src/email/templates/grantSignatureNotice";
import { ApiError } from "../../src/errors";
import { orderGuardianNotice } from "../../src/legalBody/adoption";
import {
  GrantPresenceRequests,
  type GrantPresenceWorld,
  type PresenceOutcome,
  type PresenceVerdict,
  grantPresenceSignal,
  startGrantPresence,
} from "../../src/legalBody/grantPresence";
import {
  type PresenceCheckStatus,
  presenceCheckStatus,
  requestPresenceCheck,
} from "../../src/legalBody/grantPresenceDoors";
import type { GrantSafetyDeps } from "../../src/legalBody/grantSafety";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteGrantPresenceCheckRepository } from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteGuardianWorldSessionRepository } from "../../src/persistence/guardianWorldSessionRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import { EXCEPTION_CREDENTIAL } from "../../src/persistence/worldStore";
import { acct, legacyCaller, seedLegacyAccount } from "../helpers/accounts";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  ANVIL_ACCOUNT_5,
  CHAIN_ID,
  FACTORY,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  type LegalBodyStores,
  admitWithoutWorldId,
  adoptFor,
  approvedCharterTexts,
  customerCompany,
  exceptionUnderNewReference,
  grantSafetyDepsOf,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
  passPresenceCheck,
} from "../helpers/legalBodyFixtures";

/**
 * The Guardian's notice, approved: a production deployment serves it once its words are approved,
 * so this file's production doors serve a copy marked approved, as the adoption doors' tests do.
 */
vi.mock("../../src/legalBody/texts/guardianNotice", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/legalBody/texts/guardianNotice")>();
  return {
    ...real,
    GUARDIAN_PRIVACY_NOTICE: Object.freeze({
      ...real.GUARDIAN_PRIVACY_NOTICE,
      status: "approved" as const,
    }),
  };
});

const guardian = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
const waived = ANVIL_ACCOUNT_4;
/** The Guardian's verification, and the session World ID created inside it: made up. */
const NULLIFIER = "3001";
const SESSION_ID = `session_${"5a".repeat(64)}`;
/** Session nullifiers World would answer for a passed check: made up, in decimal. */
const SESSION_NULLIFIER_1 = "9876543210987654321098765432109876543210";
const SESSION_NULLIFIER_2 = "1234567890123456789012345678901234567890";
const ADDRESS = "guardian.one@example.test";
/** What a screen posts back of the Guardian's notice on a production deployment. */
const SHOWN = { guardianNoticeVersion: GUARDIAN_PRIVACY_NOTICE.version };

let db: Database.Database;
let s: LegalBodyStores;
let sessions: SqliteGuardianWorldSessionRepository;
let outbox: SqliteEmailOutbox;
/** The server's clock, in milliseconds, on a whole second: each test moves it. */
let clock: number;
let filings = 0;

beforeEach(() => {
  clock = Math.floor(Date.now() / 1000) * 1000;
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  sessions = new SqliteGuardianWorldSessionRepository(db);
  outbox = new SqliteEmailOutbox(db, { now: () => clock });
  recordHuman(s.store, guardian.address, NULLIFIER, clock);
  recordHuman(s.store, stranger.address, "3002", clock);
  recordHuman(s.store, waived.address, "3003", clock, "waiver");
});
afterEach(() => {
  db.close();
});

const seconds = () => Math.floor(clock / 1000);
/** Lets the held completions settle. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The Guardian's session, as the Guardian gate will write it. */
function enrol(sessionId = SESSION_ID, nullifier = NULLIFIER): void {
  sessions.record({
    nullifier,
    action: ACTION,
    tenantId: guardian.address,
    sessionId,
    environment: "staging",
    createdAt: seconds(),
  });
}
const recordAddress = () =>
  new SqliteGuardianEmailRepository(db).record(guardian.address, ADDRESS, seconds());

/** A completion the test settles by hand. */
function deferred() {
  let resolve: (v: PresenceOutcome) => void = () => {};
  const promise = new Promise<PresenceOutcome>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** World, faked behind its two seams: each request opened is recorded with its completion, and
 *  each settling with what it was handed; the settler answers `verdict`. */
function fakeWorld() {
  const opened: { sessionId: string; signal: Hex; expiresAt: number }[] = [];
  const completions: ReturnType<typeof deferred>[] = [];
  const settled: Parameters<GrantPresenceWorld["settle"]>[0][] = [];
  const fake = {
    opened,
    completions,
    settled,
    verdict: async (): Promise<PresenceVerdict> => ({
      passed: true,
      sessionNullifier: SESSION_NULLIFIER_1,
      credential: "proof_of_human",
      worldEnvironment: "staging",
    }),
    world: {
      open: async (input) => {
        opened.push(input);
        const completion = deferred();
        completions.push(completion);
        return {
          connectorURI: `https://world.org/verify?t=wld&i=made-up-${opened.length}`,
          completion: completion.promise,
        };
      },
      settle: async (input) => {
        settled.push(input);
        return fake.verdict();
      },
    } as GrantPresenceWorld,
  };
  return fake;
}

/** A draft of `owner` (the guardian unless told otherwise) on the Charter pair with grant `A`,
 *  placed through the order door of a test deployment, for its own company. */
function charterDraft(owner: Address = guardian.address): LegalBodyRecord {
  const companyId = customerCompany(s, owner, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    wordingVersion: "2026-11-draft-3",
  });
  const door = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 10 });
  const id = createOrder(door, legacyCaller(owner), { companyId, grant: structuredClone(A) }).id;
  return s.repo.findById(id) as LegalBodyRecord;
}

/** A draft of `owner` (the guardian unless told otherwise) on the October pair, whose agreement
 *  takes no grant. */
function octoberDraft(owner: Address = guardian.address): LegalBodyRecord {
  const companyId = customerCompany(s, owner, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
  });
  const id = createOrder(legalBodyOrderDeps(s, { maxOpenPerTenant: 10 }), legacyCaller(owner), {
    companyId,
  }).id;
  return s.repo.findById(id) as LegalBodyRecord;
}

/** The order deps of a production deployment on the Charter pair (approved), with `safety`. */
const production = (safety: GrantSafetyDeps, over: Partial<LegalBodyOrderDeps> = {}) =>
  legalBodyOrderDeps(s, {
    environment: "production",
    texts: approvedCharterTexts(),
    grantSafety: safety,
    now: () => clock,
    ...over,
  });
/** The same on a test deployment, which serves the Charter pair as a draft. */
const sandbox = (safety: GrantSafetyDeps, over: Partial<LegalBodyOrderDeps> = {}) =>
  legalBodyOrderDeps(s, {
    texts: CHARTER_LEGAL_TEXTS,
    grantSafety: safety,
    now: () => clock,
    ...over,
  });

async function refusedAs(run: () => unknown, code: string, status: number): Promise<void> {
  let caught: unknown;
  try {
    await run();
  } catch (err) {
    caught = err;
  }
  expect(caught, `expected the refusal ${code}`).toBeInstanceOf(ApiError);
  const err = caught as ApiError;
  expect({ code: err.code, status: err.status }).toEqual({ code, status });
  if (Object.hasOwn(LEGAL_BODY_SENTENCES, code))
    expect(err.message).toBe(LEGAL_BODY_SENTENCES[code]);
}

const checkRows = () =>
  db.prepare("SELECT * FROM grant_presence_checks ORDER BY created_at, check_id").all() as Record<
    string,
    unknown
  >[];
const outboxRows = () =>
  db.prepare("SELECT idempotency_key, status FROM email_outbox ORDER BY idempotency_key").all();

/** A hit on the Guardian's wallet no operator has decided: the account is held. */
function holdUnderReview(tenant: Address = guardian.address): number {
  return new SqliteScreeningRepository(db).appendScreened({
    tenantId: tenant,
    kind: "wallet",
    key: tenant,
    moment: "recheck",
    provider: "sandbox",
    providerScope: null,
    result: "hit",
    matches: [],
    partial: false,
    environment: "production",
    at: clock,
  }).screeningId;
}
function clearHold(decides: number): void {
  new SqliteScreeningRepository(db).appendDecision({
    decides,
    result: "cleared",
    reasonCode: "different_party",
    reason: "Decided for a test.",
    operator: "ops.example",
    operatorOsUser: "ops",
    at: clock,
  });
}

describe("POST presence: the request door, in its order", () => {
  test("a waiver, another tenant's order and a token spent are each refused before the order is read", async () => {
    const world = fakeWorld();
    const row = charterDraft();
    enrol();
    const deps = sandbox(grantSafetyDepsOf(db, undefined, false, world.world));
    await refusedAs(
      () => requestPresenceCheck(deps, acct(waived.address), row.legalBodyId),
      "waiver_not_accepted",
      403,
    );
    await refusedAs(
      () =>
        requestPresenceCheck(
          sandbox(grantSafetyDepsOf(db, undefined, false, world.world), {
            tenantBucket: () => ({ take: () => false }),
          }),
          acct(guardian.address),
          row.legalBodyId,
        ),
      "rate_limited",
      429,
    );
    await refusedAs(
      () => requestPresenceCheck(deps, acct(stranger.address), row.legalBodyId),
      "not_found",
      404,
    );
    expect(world.opened).toEqual([]);
    expect(checkRows()).toEqual([]);
  });

  test("an order whose agreement takes no grant (the October pair), on a test or a production deployment, is presence_not_needed", async () => {
    const world = fakeWorld();
    enrol();
    const row = octoberDraft();
    await refusedAs(
      () =>
        requestPresenceCheck(
          legalBodyOrderDeps(s, {
            grantSafety: grantSafetyDepsOf(db, outbox, false, world.world),
            now: () => clock,
          }),
          acct(guardian.address),
          row.legalBodyId,
        ),
      "presence_not_needed",
      409,
    );
    recordAddress();
    await refusedAs(
      () =>
        requestPresenceCheck(
          legalBodyOrderDeps(s, {
            environment: "production",
            texts: legalTextsWithStatus({ agreement: "approved", declaration: "approved" }),
            grantSafety: grantSafetyDepsOf(db, outbox, false, world.world),
            now: () => clock,
          }),
          acct(guardian.address),
          row.legalBodyId,
          SHOWN,
        ),
      "presence_not_needed",
      409,
    );
    expect(world.opened).toEqual([]);
    expect(checkRows()).toEqual([]);
    expect(outboxRows()).toEqual([]);
  });

  test("a draft already adopted is presence_not_needed, and nothing is queued or opened", async () => {
    const world = fakeWorld();
    enrol();
    recordAddress();
    const row = charterDraft();
    adoptFor(s, row, clock);
    await refusedAs(
      () =>
        requestPresenceCheck(
          production(grantSafetyDepsOf(db, outbox, false, world.world)),
          acct(guardian.address),
          row.legalBodyId,
          SHOWN,
        ),
      "presence_not_needed",
      409,
    );
    expect(world.opened).toEqual([]);
    expect(outboxRows()).toEqual([]);
  });

  test("the draft rule comes before: an order that is not a draft is refused as at the adoption doors", async () => {
    const world = fakeWorld();
    enrol();
    const row = charterDraft();
    expect(s.repo.abandon(row.legalBodyId, "tenant_request", "tenant")).toBe(true);
    await refusedAs(
      () =>
        requestPresenceCheck(
          sandbox(grantSafetyDepsOf(db, undefined, false, world.world)),
          acct(guardian.address),
          row.legalBodyId,
        ),
      "order_closed",
      409,
    );
  });

  test("on production, each step refuses in turn: the Guardian's notice, the account's hold, the session, the address, then World; the notice is queued only once the address is there, and no check is written until World opens one", async () => {
    const world = fakeWorld();
    const row = charterDraft();
    const hit = holdUnderReview();
    const unwired = production(grantSafetyDepsOf(db, outbox));
    const post = (deps: LegalBodyOrderDeps, body: object = SHOWN) =>
      requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId, body);

    // The version of the Guardian's notice the screen showed: none, then an outdated one.
    await refusedAs(() => post(unwired, {}), "guardian_notice_required", 409);
    await refusedAs(
      () => post(unwired, { guardianNoticeVersion: "older" }),
      "guardian_notice_outdated",
      409,
    );
    // The account's hold of the door checks.
    await refusedAs(() => post(unwired), "request_under_review", 409);
    clearHold(hit);
    // The Guardian's World ID session.
    await refusedAs(() => post(unwired), "presence_not_enrolled", 409);
    enrol();
    // The recorded address, where the notice is required.
    await refusedAs(() => post(unwired), "guardian_email_missing", 409);
    expect(outboxRows()).toEqual([]);
    recordAddress();
    // No opener wired: World cannot be reached. The notice was queued first, through the adoption
    // doors' own queue, under its key; no check is written.
    await refusedAs(() => post(unwired), "presence_unavailable", 503);
    const key = grantSignatureNoticeIdempotencyKey(row.publicId, 1);
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    expect(checkRows()).toEqual([]);
    // A second try queues nothing more.
    await refusedAs(() => post(unwired), "presence_unavailable", 503);
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);

    // World wired: the check is opened.
    const answer = await post(production(grantSafetyDepsOf(db, outbox, false, world.world)));
    expect(answer).toEqual({
      checkId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      connectorURI: "https://world.org/verify?t=wld&i=made-up-1",
      expiresAt: seconds() + 300,
      admitted: false,
    });
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    expect(checkRows()).toHaveLength(1);
  });

  test("no record of the addresses or the sessions wired: no session can be read", async () => {
    enrol();
    const row = charterDraft();
    await refusedAs(
      () =>
        requestPresenceCheck(
          sandbox(grantSafetyDepsOf(db, undefined), { grantSafety: undefined }),
          acct(guardian.address),
          row.legalBodyId,
        ),
      "presence_not_enrolled",
      409,
    );
  });

  test("the session read is the one of the account's current verification: a second World ID verified since holds none", async () => {
    const world = fakeWorld();
    enrol();
    const row = charterDraft();
    clock += 60_000;
    recordHuman(s.store, guardian.address, "3009", clock);
    await refusedAs(
      () =>
        requestPresenceCheck(
          sandbox(grantSafetyDepsOf(db, undefined, false, world.world)),
          acct(guardian.address),
          row.legalBodyId,
        ),
      "presence_not_enrolled",
      409,
    );
    expect(world.opened).toEqual([]);
  });

  test("World not reachable: 503 presence_unavailable, and no check written", async () => {
    const world = fakeWorld();
    world.world.open = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    enrol();
    const row = charterDraft();
    await refusedAs(
      () =>
        requestPresenceCheck(
          sandbox(grantSafetyDepsOf(db, undefined, false, world.world)),
          acct(guardian.address),
          row.legalBodyId,
        ),
      "presence_unavailable",
      503,
    );
    expect(checkRows()).toEqual([]);
  });
});

describe("POST presence: the check it opens", () => {
  test("the opener is handed the stored session, the check's signal and its end; the row binds the order's grant; the answer is the check, World's link and the end, and nothing else", async () => {
    const world = fakeWorld();
    enrol();
    const row = charterDraft();
    const deps = sandbox(grantSafetyDepsOf(db, undefined, false, world.world));
    const answer = await requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId);
    expect(Object.keys(answer).sort()).toEqual([
      "admitted",
      "checkId",
      "connectorURI",
      "expiresAt",
    ]);
    expect(answer.admitted).toBe(false);
    expect(JSON.stringify(answer)).not.toContain(SESSION_ID);

    const stored = new SqliteGrantPresenceCheckRepository(db).find(answer.checkId);
    const grant = s.grants.list(row.legalBodyId)[0];
    expect(stored).toMatchObject({
      legalBodyId: row.legalBodyId,
      tenantId: guardian.address,
      manifestHash: row.oaManifestHash?.toLowerCase(),
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: grant?.digest,
      status: "pending",
      createdAt: seconds(),
      expiresAt: seconds() + 300,
    });
    const signal = grantPresenceSignal({
      chainId: CHAIN_ID,
      factory: FACTORY,
      publicId: row.publicId,
      manifestHash: row.oaManifestHash as Hex,
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: grant?.digest as Hex,
      guardian: guardian.address,
      nonce: stored?.nonce as Hex,
    });
    expect(stored?.signal).toBe(signal);
    expect(world.opened).toEqual([{ sessionId: SESSION_ID, signal, expiresAt: seconds() + 300 }]);
  });

  test("a second press while the check is open answers the same check and opens nothing; once its end is past, a new one is opened", async () => {
    const world = fakeWorld();
    enrol();
    const row = charterDraft();
    const deps = sandbox(grantSafetyDepsOf(db, undefined, false, world.world));
    const first = await requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId);
    clock += 299_000;
    expect(await requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId)).toEqual(
      first,
    );
    // Two presses landing together: one check.
    const both = await Promise.all([
      requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId),
      requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId),
    ]);
    expect(both).toEqual([first, first]);
    expect(world.opened).toHaveLength(1);
    expect(checkRows()).toHaveLength(1);

    clock += 1_000;
    const second = await requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId);
    expect(second.checkId).not.toBe(first.checkId);
    expect(world.opened).toHaveLength(2);
    expect(checkRows()).toHaveLength(2);
  });

  test("a check that was settled is not answered again: a press after it opens a new one", async () => {
    const world = fakeWorld();
    enrol();
    const row = charterDraft();
    const deps = sandbox(grantSafetyDepsOf(db, undefined, false, world.world));
    const first = await requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId);
    world.completions[0]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    expect(
      (await presenceCheckStatus(deps, acct(guardian.address), row.legalBodyId, first.checkId))
        .status,
    ).toBe("passed");
    const next = await requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId);
    expect(next.checkId).not.toBe(first.checkId);
    expect(world.opened).toHaveLength(2);
  });

  test("a test deployment with World set and a session opens a check whether or not the check is required there; the notice is queued by this door only where it is required", async () => {
    const world = fakeWorld();
    enrol();
    recordAddress();
    // Not required (the switch off): opened, and nothing queued.
    const plain = charterDraft();
    const notRequired = sandbox(grantSafetyDepsOf(db, outbox, false, world.world));
    expect(
      (await requestPresenceCheck(notRequired, acct(guardian.address), plain.legalBodyId))
        .connectorURI,
    ).toBe("https://world.org/verify?t=wld&i=made-up-1");
    expect(outboxRows()).toEqual([]);
    // Required (the switch on): the notice queued, then opened.
    const switched = charterDraft();
    const required = sandbox(grantSafetyDepsOf(db, outbox, true, world.world));
    const shown = orderGuardianNotice(required);
    await requestPresenceCheck(
      required,
      acct(guardian.address),
      switched.legalBodyId,
      shown === null ? {} : { guardianNoticeVersion: shown.version },
    );
    expect(outboxRows()).toEqual([
      {
        idempotency_key: grantSignatureNoticeIdempotencyKey(switched.publicId, 1),
        status: "pending",
      },
    ]);
    expect(world.opened).toHaveLength(2);
    expect(checkRows()).toHaveLength(2);
  });
});

describe("GET presence/:checkId: the status door", () => {
  let world: ReturnType<typeof fakeWorld>;
  let deps: LegalBodyOrderDeps;
  let row: LegalBodyRecord;
  let checkId: string;
  let openedAt: number;

  beforeEach(async () => {
    world = fakeWorld();
    enrol();
    row = charterDraft();
    deps = sandbox(grantSafetyDepsOf(db, undefined, false, world.world));
    openedAt = seconds();
    ({ checkId } = await requestPresenceCheck(deps, acct(guardian.address), row.legalBodyId));
  });

  const status = (over: LegalBodyOrderDeps = deps, id = checkId) =>
    presenceCheckStatus(over, acct(guardian.address), row.legalBodyId, id);
  const NONE = { code: null, message: null, passedAt: null, validUntil: null };

  test("pending while World has not answered, expired once the end is past; the row stays pending", async () => {
    expect(await status()).toEqual({ status: "pending", ...NONE });
    clock += 299_000;
    expect(await status()).toEqual({ status: "pending", ...NONE });
    clock += 1_000;
    expect(await status()).toEqual({ status: "expired", ...NONE });
    expect(world.settled).toEqual([]);
    expect(checkRows()[0]?.status).toBe("pending");
  });

  test("passed once World answered and the settler passed it: passedAt the second World's answer came, valid for 900 seconds after it", async () => {
    clock += 42_000;
    world.completions[0]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    clock += 5_000;
    const passed: PresenceCheckStatus = {
      status: "passed",
      code: null,
      message: null,
      passedAt: openedAt + 42,
      validUntil: openedAt + 42 + 900,
    };
    expect(await status()).toEqual(passed);
    // The settler was handed World's answer, the check, the session of the account's current
    // verification, and the deployment's environment.
    expect(world.settled).toEqual([
      {
        outcome: { success: true, result: { made: "up" } },
        check: expect.objectContaining({ checkId, status: "pending" }),
        sessionId: SESSION_ID,
        environment: "sandbox",
      },
    ]);
    expect(checkRows()[0]).toMatchObject({
      status: "passed",
      session_nullifier: SESSION_NULLIFIER_1,
      credential: "proof_of_human",
      world_environment: "staging",
      passed_at: openedAt + 42,
      used_at: null,
    });
    // Read again, and past the end of the request: as stored, with no second settling.
    clock += 600_000;
    expect(await status()).toEqual(passed);
    expect(world.settled).toHaveLength(1);
  });

  test("failed with its code and the code's sentence: a proof whose session nullifier passed a check before", async () => {
    world.completions[0]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    await status();
    // A second order of the Guardian's, whose proof World answers with the same session nullifier.
    const other = charterDraft();
    const second = await requestPresenceCheck(deps, acct(guardian.address), other.legalBodyId);
    world.completions[1]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    expect(
      await presenceCheckStatus(deps, acct(guardian.address), other.legalBodyId, second.checkId),
    ).toEqual({
      status: "failed",
      code: "presence_replayed",
      message: "This proof was already used. Start again.",
      passedAt: null,
      validUntil: null,
    });
    world.verdict = async () => ({
      passed: true,
      sessionNullifier: SESSION_NULLIFIER_2,
      credential: "proof_of_human",
      worldEnvironment: "staging",
    });
    // Settled: never settled again.
    expect(
      (await presenceCheckStatus(deps, acct(guardian.address), other.legalBodyId, second.checkId))
        .code,
    ).toBe("presence_replayed");
    expect(world.settled).toHaveLength(2);
  });

  test("lost where this process no longer holds the request: failed presence_request_lost, with its sentence", async () => {
    const safety = deps.grantSafety as GrantSafetyDeps;
    const anotherProcess = sandbox({
      ...safety,
      presence: { ...safety.presence, requests: new GrantPresenceRequests() },
    });
    const lost = {
      status: "failed",
      code: "presence_request_lost",
      message: "The request was lost when the service restarted. Start again.",
      passedAt: null,
      validUntil: null,
    };
    expect(await status(anotherProcess)).toEqual(lost);
    expect(checkRows()[0]).toMatchObject({
      status: "failed",
      failure_code: "presence_request_lost",
    });
    // The row is settled: the process that holds the request reads it as stored.
    world.completions[0]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    expect(await status()).toEqual(lost);
    expect(world.settled).toEqual([]);
  });

  test("at the start, every pending check is failed presence_request_lost", async () => {
    const restarted = startGrantPresence(
      {
        sessions: new SqliteGuardianWorldSessionRepository(db),
        checks: new SqliteGrantPresenceCheckRepository(db),
      },
      world.world,
    );
    const safety = deps.grantSafety as GrantSafetyDeps;
    expect(await status(sandbox({ ...safety, presence: restarted }))).toMatchObject({
      status: "failed",
      code: "presence_request_lost",
    });
  });

  test("World's answer after the request's end is not settled: expired", async () => {
    clock += 300_000;
    world.completions[0]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    expect(await status()).toEqual({ status: "expired", ...NONE });
    expect(world.settled).toEqual([]);
  });

  test("a settler that answers twice settles once: two reads landing together settle the check once, and read the same", async () => {
    world.completions[0]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const verdict = world.verdict;
    world.verdict = async () => {
      await gate;
      return verdict();
    };
    const reads = Promise.all([status(), status(), status()]);
    await flush();
    release();
    const [one, two, three] = await reads;
    expect(one?.status).toBe("passed");
    expect([two, three]).toEqual([one, one]);
    expect(world.settled).toHaveLength(1);
  });

  test("a settler that cannot reach World: 503 presence_unavailable, the check still pending with its answer held, settled at the next read", async () => {
    world.completions[0]?.resolve({ success: true, result: { made: "up" } });
    await flush();
    const verdict = world.verdict;
    world.verdict = async () => {
      throw new Error("verify endpoint unreachable");
    };
    await refusedAs(() => status(), "presence_unavailable", 503);
    expect(checkRows()[0]?.status).toBe("pending");
    world.verdict = verdict;
    expect((await status()).status).toBe("passed");
  });

  test("a check of another order, another tenant's order, or no check at all is the uniform 404; the door takes no token", async () => {
    const other = charterDraft();
    await refusedAs(
      () => presenceCheckStatus(deps, acct(guardian.address), other.legalBodyId, checkId),
      "not_found",
      404,
    );
    await refusedAs(
      () => presenceCheckStatus(deps, acct(stranger.address), row.legalBodyId, checkId),
      "not_found",
      404,
    );
    await refusedAs(() => status(deps, randomUUID()), "not_found", 404);
    await refusedAs(() => status(deps, "not a check"), "not_found", 404);
    await refusedAs(
      () => presenceCheckStatus(deps, acct(waived.address), row.legalBodyId, checkId),
      "waiver_not_accepted",
      403,
    );
    const noTokens = sandbox(deps.grantSafety as GrantSafetyDeps, {
      tenantBucket: () => ({ take: () => false }),
      doorBudget: { take: () => false },
    });
    expect((await status(noTokens)).status).toBe("pending");
  });
});

describe("an account Novi Corpus admits without World ID: the request door passes the check with no World App", () => {
  /** The admitted account: anvil's published account #5, on the list, with no World ID. */
  const admitted = ANVIL_ACCOUNT_5;
  const ADMITTED_ADDRESS = "guardian.two@example.test";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  let reference: string;
  let lines: string[];

  beforeEach(() => {
    // The exception record is served through the wallet table: the account of before, as the
    // backfill writes it.
    seedLegacyAccount(db, admitted.address);
    reference = admitWithoutWorldId(s, admitted.address, clock);
    lines = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const recordAdmittedAddress = () =>
    new SqliteGuardianEmailRepository(db).record(admitted.address, ADMITTED_ADDRESS, seconds());
  const post = (deps: LegalBodyOrderDeps, row: LegalBodyRecord, body: object = SHOWN) =>
    requestPresenceCheck(deps, acct(admitted.address), row.legalBodyId, body);
  /** The record of the World ID sessions, which no step of the door may read for this account. */
  const noSessionRead = (safety: GrantSafetyDeps): GrantSafetyDeps => ({
    ...safety,
    presence: {
      ...safety.presence,
      sessions: {
        findOf: () => {
          throw new Error("no World ID session is looked for");
        },
      },
    },
  });
  const skippedLines = () => lines.filter((l) => l.includes('"opslog":"grant_presence_skipped"'));
  /** What a test deployment that requires the check posts back of the Guardian's notice. */
  const shownOn = (deps: LegalBodyOrderDeps) => {
    const shown = orderGuardianNotice(deps);
    return shown === null ? {} : { guardianNoticeVersion: shown.version };
  };

  test("on production with World wired: the opener is never called and no session is looked for; the row is passed at once, of the record's reference; the answer says admitted, with no link; the notice is queued", async () => {
    const world = fakeWorld();
    recordAdmittedAddress();
    const row = charterDraft(admitted.address);
    const deps = production(noSessionRead(grantSafetyDepsOf(db, outbox, false, world.world)));
    expect(s.store.findByTenant(admitted.address, ACTION)).toMatchObject({
      credential: EXCEPTION_CREDENTIAL,
      nullifier: reference,
    });

    const answer = await post(deps, row);
    expect(answer).toEqual({
      checkId: expect.stringMatching(UUID),
      connectorURI: null,
      expiresAt: seconds() + 300,
      admitted: true,
    });
    expect(world.opened).toEqual([]);
    expect(world.settled).toEqual([]);

    const stored = new SqliteGrantPresenceCheckRepository(db).find(answer.checkId);
    const grant = s.grants.list(row.legalBodyId)[0];
    expect(stored).toEqual({
      checkId: answer.checkId,
      legalBodyId: row.legalBodyId,
      tenantId: admitted.address,
      manifestHash: row.oaManifestHash?.toLowerCase(),
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: grant?.digest,
      nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      signal: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      status: "passed",
      failureCode: null,
      sessionNullifier: null,
      credential: EXCEPTION_CREDENTIAL,
      worldEnvironment: null,
      exceptionReference: reference,
      passedAt: seconds(),
      createdAt: seconds(),
      expiresAt: seconds() + 300,
      usedAt: null,
    });
    // The signal is computed exactly as for a check in World App.
    expect(stored?.signal).toBe(
      grantPresenceSignal({
        chainId: CHAIN_ID,
        factory: FACTORY,
        publicId: row.publicId,
        manifestHash: row.oaManifestHash as Hex,
        grantNumber: 1,
        grantVersion: 1,
        grantDigest: grant?.digest as Hex,
        guardian: admitted.address,
        nonce: stored?.nonce as Hex,
      }),
    );
    // The notice, queued through the adoption doors' own queue, under its key.
    expect(outboxRows()).toEqual([
      { idempotency_key: grantSignatureNoticeIdempotencyKey(row.publicId, 1), status: "pending" },
    ]);
    expect(checkRows()).toHaveLength(1);
  });

  test("with World not wired, on a test deployment where the check is required and on one where it is not: passed at once all the same; the notice queued only where it is required", async () => {
    recordAdmittedAddress();
    const required = sandbox(noSessionRead(grantSafetyDepsOf(db, outbox, true)));
    const switched = charterDraft(admitted.address);
    expect(await post(required, switched, shownOn(required))).toMatchObject({
      connectorURI: null,
      admitted: true,
    });
    expect(outboxRows()).toEqual([
      {
        idempotency_key: grantSignatureNoticeIdempotencyKey(switched.publicId, 1),
        status: "pending",
      },
    ]);
    const notRequired = sandbox(noSessionRead(grantSafetyDepsOf(db, outbox, false)));
    const plain = charterDraft(admitted.address);
    expect(await post(notRequired, plain, {})).toMatchObject({
      connectorURI: null,
      admitted: true,
    });
    expect(outboxRows()).toHaveLength(1);
    expect(checkRows().map((r) => [r.legal_body_id, r.status, r.exception_reference])).toEqual(
      expect.arrayContaining([
        [switched.legalBodyId, "passed", reference],
        [plain.legalBodyId, "passed", reference],
      ]),
    );
    expect(checkRows()).toHaveLength(2);
  });

  test("a second click answers the same check and writes no row, up to 900 seconds after it; two clicks landing together write one; a click after the 900 seconds writes a new one", async () => {
    const row = charterDraft(admitted.address);
    const deps = sandbox(grantSafetyDepsOf(db, undefined));
    const first = await post(deps, row, {});
    clock += 900_000;
    expect(await post(deps, row, {})).toEqual(first);
    const both = await Promise.all([post(deps, row, {}), post(deps, row, {})]);
    expect(both).toEqual([first, first]);
    expect(checkRows()).toHaveLength(1);
    expect(skippedLines()).toHaveLength(1);

    clock += 1_000;
    const second = await post(deps, row, {});
    expect(second).toEqual({
      checkId: expect.stringMatching(UUID),
      connectorURI: null,
      expiresAt: seconds() + 300,
      admitted: true,
    });
    expect(second.checkId).not.toBe(first.checkId);
    expect(checkRows()).toHaveLength(2);
    expect(new SqliteGrantPresenceCheckRepository(db).find(second.checkId)).toMatchObject({
      status: "passed",
      passedAt: seconds(),
      exceptionReference: reference,
    });
    expect(skippedLines()).toHaveLength(2);
  });

  test("only a check of the same reference is answered again: under a new reference a new one is written; a check of another order is that order's", async () => {
    const row = charterDraft(admitted.address);
    const other = charterDraft(admitted.address);
    const deps = sandbox(grantSafetyDepsOf(db, undefined));
    const first = await post(deps, row, {});
    const ofOther = await post(deps, other, {});
    expect(ofOther.checkId).not.toBe(first.checkId);
    clock += 10_000;
    const next = exceptionUnderNewReference(s, admitted.address, clock);
    const again = await post(deps, row, {});
    expect(again.checkId).not.toBe(first.checkId);
    expect(new SqliteGrantPresenceCheckRepository(db).find(again.checkId)).toMatchObject({
      status: "passed",
      exceptionReference: next,
      passedAt: seconds(),
    });
    expect(checkRows()).toHaveLength(3);
  });

  test("a check passed in World App and in time, for an account whose record is now the exception: the door does not answer it as admitted; it writes a new check by exception", async () => {
    const row = charterDraft(admitted.address);
    const deps = sandbox(grantSafetyDepsOf(db, undefined));
    // Written through the checks' record, as the status door writes a pass from World App.
    const world = passPresenceCheck(deps, row, seconds());
    const checks = new SqliteGrantPresenceCheckRepository(db);
    expect(
      checks.newestUnusedPassOf(row.legalBodyId, {
        manifestHash: row.oaManifestHash as Hex,
        grantDigest: s.grants.list(row.legalBodyId)[0]?.digest as Hex,
      })?.checkId,
    ).toBe(world.checkId);
    clock += 1_000;

    const answer = await post(deps, row, {});
    expect(answer.checkId).not.toBe(world.checkId);
    expect(answer).toEqual({
      checkId: expect.stringMatching(UUID),
      connectorURI: null,
      expiresAt: seconds() + 300,
      admitted: true,
    });
    expect(checks.find(answer.checkId)).toMatchObject({
      status: "passed",
      credential: EXCEPTION_CREDENTIAL,
      exceptionReference: reference,
      passedAt: seconds(),
    });
    expect(checks.find(world.checkId)).toMatchObject({ exceptionReference: null, usedAt: null });
    expect(checkRows()).toHaveLength(2);
    expect(skippedLines()).toHaveLength(1);
  });

  test("each earlier refusal still holds, and none writes a check, queues a notice or calls World: the tokens, another tenant's order, presence_not_needed, the Guardian's notice not shown, the account's hold, the address", async () => {
    const world = fakeWorld();
    const row = charterDraft(admitted.address);
    const hit = holdUnderReview(admitted.address);
    const onSandbox = sandbox(grantSafetyDepsOf(db, undefined, false, world.world));
    await refusedAs(
      () =>
        post(
          sandbox(grantSafetyDepsOf(db, undefined, false, world.world), {
            tenantBucket: () => ({ take: () => false }),
          }),
          row,
          {},
        ),
      "rate_limited",
      429,
    );
    await refusedAs(() => post(onSandbox, charterDraft(), {}), "not_found", 404);
    const october = legalBodyOrderDeps(s, {
      grantSafety: grantSafetyDepsOf(db, undefined, false, world.world),
      now: () => clock,
    });
    await refusedAs(
      () => post(october, octoberDraft(admitted.address), {}),
      "presence_not_needed",
      409,
    );
    const adopted = charterDraft(admitted.address);
    adoptFor(s, adopted, clock);
    await refusedAs(() => post(onSandbox, adopted, {}), "presence_not_needed", 409);

    // On production: the Guardian's notice, the account's hold, then the address.
    const unwired = production(grantSafetyDepsOf(db, outbox));
    await refusedAs(() => post(unwired, row, {}), "guardian_notice_required", 409);
    await refusedAs(
      () => post(unwired, row, { guardianNoticeVersion: "older" }),
      "guardian_notice_outdated",
      409,
    );
    await refusedAs(() => post(unwired, row), "request_under_review", 409);
    clearHold(hit);
    await refusedAs(() => post(unwired, row), "guardian_email_missing", 409);
    expect(checkRows()).toEqual([]);
    expect(outboxRows()).toEqual([]);
    expect(world.opened).toEqual([]);
    expect(skippedLines()).toEqual([]);

    // The address recorded: never presence_not_enrolled, and passed with World not wired.
    recordAdmittedAddress();
    expect(await post(unwired, row)).toMatchObject({ connectorURI: null, admitted: true });
    expect(checkRows()).toHaveLength(1);
  });

  test("the ops line: grant_presence_skipped, info, with the order, the check and the grant; never the reference, never the address; none when the check is answered again", async () => {
    const row = charterDraft(admitted.address);
    const deps = sandbox(grantSafetyDepsOf(db, undefined));
    lines.length = 0;
    const answer = await post(deps, row, {});
    await post(deps, row, {});
    expect(skippedLines().map((l) => JSON.parse(l))).toEqual([
      {
        opslog: "grant_presence_skipped",
        at: expect.any(String),
        level: "info",
        orderId: row.legalBodyId,
        checkId: answer.checkId,
        grantNumber: 1,
        grantVersion: 1,
      },
    ]);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain(reference.slice("exception:".length));
      expect(line.toLowerCase()).not.toContain(admitted.address.toLowerCase());
      expect(line).not.toContain("grant_presence_opened");
    }
  });

  test("with the record of the checks not wired: 503 presence_unavailable, and nothing written, never presence_not_enrolled", async () => {
    recordAdmittedAddress();
    const row = charterDraft(admitted.address);
    for (const deps of [
      production(grantSafetyDepsOf(db, outbox), { grantSafety: undefined }),
      sandbox(grantSafetyDepsOf(db, undefined), { grantSafety: undefined }),
    ])
      await refusedAs(() => post(deps, row), "presence_unavailable", 503);
    expect(checkRows()).toEqual([]);
    expect(outboxRows()).toEqual([]);
    expect(skippedLines()).toEqual([]);
  });

  test("the status door reads the check passed, with its times, and settles nothing: past the 900 seconds too", async () => {
    const world = fakeWorld();
    const row = charterDraft(admitted.address);
    const deps = sandbox(grantSafetyDepsOf(db, undefined, false, world.world));
    const answer = await post(deps, row, {});
    const passed: PresenceCheckStatus = {
      status: "passed",
      code: null,
      message: null,
      passedAt: seconds(),
      validUntil: seconds() + 900,
    };
    const read = () =>
      presenceCheckStatus(deps, acct(admitted.address), row.legalBodyId, answer.checkId);
    expect(await read()).toEqual(passed);
    clock += 1_000_000;
    expect(await read()).toEqual(passed);
    expect(world.settled).toEqual([]);
    // Another tenant's read of it is the uniform 404.
    await refusedAs(
      () => presenceCheckStatus(deps, acct(guardian.address), row.legalBodyId, answer.checkId),
      "not_found",
      404,
    );
  });

  test("beside it: a World ID Guardian's answer carries admitted: false, World's link and its end, and its check is a World check, as before", async () => {
    const world = fakeWorld();
    enrol();
    const row = charterDraft();
    const answer = await requestPresenceCheck(
      sandbox(grantSafetyDepsOf(db, undefined, false, world.world)),
      acct(guardian.address),
      row.legalBodyId,
    );
    expect(answer).toEqual({
      checkId: expect.stringMatching(UUID),
      connectorURI: "https://world.org/verify?t=wld&i=made-up-1",
      expiresAt: seconds() + 300,
      admitted: false,
    });
    expect(world.opened).toHaveLength(1);
    expect(new SqliteGrantPresenceCheckRepository(db).find(answer.checkId)).toMatchObject({
      status: "pending",
      credential: null,
      exceptionReference: null,
    });
    expect(skippedLines()).toEqual([]);
  });
});
