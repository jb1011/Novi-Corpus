/**
 * The presence check at the two adoption doors, and in the view the Guardian's screen reads: where
 * the deployment requires the check, both doors take only a passed check of the order's own
 * manifest hash and grant that no adoption used, passed no more than 900 seconds ago; the acting
 * door holds the adoption's time to the second the check passed, and marks it used in the
 * adoption's own transaction, beside the one note of the steps; the view reads the check as it
 * stands. Where the check is not required, the doors and the view do not look. For an account
 * Novi Corpus admits without World ID, the doors take the check its request door passed with no
 * World App as any other, only while the account's human record is still that exception, and only
 * if it was written no earlier than the second that record was last written.
 *
 * World is not here: the checks are written through the checks' record, as the two presence doors
 * write them (`openPresenceCheck`, `passPresenceCheck`). The database is real (in memory). Every
 * name, company and filing number is an invention, every key one of anvil's published test
 * accounts, and every session id, nullifier and link made up.
 */
import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SqliteEmailOutbox } from "../../src/email/outbox";
import { ConsoleEmailSender } from "../../src/email/sender";
import { grantSignatureNoticeIdempotencyKey } from "../../src/email/templates/grantSignatureNotice";
import { ApiError } from "../../src/errors";
import { adoptAgreement, adoptionMessage } from "../../src/legalBody/adoption";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import {
  buildFactoryAdoption,
  factoryAdoptionTypedDataWire,
} from "../../src/legalBody/factoryAdoption";
import {
  GRANT_PRESENCE_VALID_SECONDS,
  type PresenceOutcome,
} from "../../src/legalBody/grantPresence";
import { requestPresenceCheck } from "../../src/legalBody/grantPresenceDoors";
import type { GrantSafetyDeps } from "../../src/legalBody/grantSafety";
import { grantSafetyView } from "../../src/legalBody/grantSafetyDoors";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { CHARTER_LEGAL_TEXTS, adoptionStatementOfVersion } from "../../src/legalBody/texts/sets";
import { migrate, openDatabase } from "../../src/persistence/db";
import type { GrantPresenceCheck } from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteGuardianWorldSessionRepository } from "../../src/persistence/guardianWorldSessionRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import { EXCEPTION_CREDENTIAL } from "../../src/persistence/worldStore";
import { acct, legacyCaller, seedLegacyAccount } from "../helpers/accounts";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_5,
  type Signer,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  AGENT_WALLET,
  type FakeLinkChainMembers,
  H,
  type LegalBodyStores,
  START_VERSION,
  TEST_ADOPTION_WORDS,
  admitWithoutWorldId,
  adoptFor,
  approvedCharterTexts,
  asChainPort,
  customerCompany,
  exceptionUnderNewReference,
  fakeLinkChainMembers,
  grantSafetyDepsOf,
  headFollowing,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
  openPresenceCheck,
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
const NULLIFIER = "3001";
/** The Guardian's World ID session, and the link World App would open: made up. */
const SESSION_ID = `session_${"3e".repeat(64)}`;
const CONNECTOR = "https://world.org/verify?t=wld&i=made-up";
const ADDRESS = "guardian.one@example.test";
/** What a screen posts back of the Guardian's notice on a production deployment. */
const SHOWN = { guardianNoticeVersion: GUARDIAN_PRIVACY_NOTICE.version };
/** The agent every adoption here is for: the one the fake registry knows. */
const AGENT_ID = "42";

let db: Database.Database;
let s: LegalBodyStores;
let outbox: SqliteEmailOutbox;
let safety: GrantSafetyDeps;
/** The server's clock, in milliseconds, on a whole second: each test moves it. It starts two
 *  seconds after the real time, the one a draft is stamped with, so the fake chain's head, which
 *  follows it and dates the adoption, is never before the second a draft was placed. */
let clock: number;
let filings = 0;
/** The fake chain of the adoption doors: its head follows the server's clock. */
let chain: FakeLinkChainMembers;

beforeEach(() => {
  clock = (Math.floor(Date.now() / 1000) + 2) * 1000;
  chain = fakeLinkChainMembers();
  chain.head.mockImplementation(headFollowing(() => clock));
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  outbox = new SqliteEmailOutbox(db, { now: () => clock });
  safety = grantSafetyDepsOf(db, outbox);
  recordHuman(s.store, guardian.address, NULLIFIER, clock);
});
afterEach(() => {
  db.close();
});

const seconds = () => Math.floor(clock / 1000);
const record = (owner: Address = guardian.address, email = ADDRESS) =>
  new SqliteGuardianEmailRepository(db).record(owner, email, seconds());
/** One run of the delivery job at this test's clock. */
const deliver = () => outbox.deliverDue(new ConsoleEmailSender(), clock);
/** The Guardian's session, as the Guardian gate will write it beside its verification. */
const enrol = () =>
  new SqliteGuardianWorldSessionRepository(db).record({
    nullifier: NULLIFIER,
    action: ACTION,
    tenantId: guardian.address,
    sessionId: SESSION_ID,
    environment: "staging",
    createdAt: seconds(),
  });

/** The order deps of a production deployment on the Charter pair (approved), on this test's clock
 *  and fake chain: the presence check and the notice are required. */
const production = (over: Partial<LegalBodyOrderDeps> = {}) =>
  legalBodyOrderDeps(s, {
    environment: "production",
    texts: approvedCharterTexts(),
    grantSafety: safety,
    chain: asChainPort(chain),
    now: () => clock,
    ...over,
  });
/** The same on a test deployment, which serves the Charter pair as a draft: with `onSandbox` (the
 *  setting LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX) the steps are required, without it they are not. */
const sandbox = (onSandbox: boolean) =>
  legalBodyOrderDeps(s, {
    texts: CHARTER_LEGAL_TEXTS,
    grantSafety: { ...safety, onSandbox },
    chain: asChainPort(chain),
    now: () => clock,
  });

/** A draft of `owner` (the guardian unless told otherwise) on the Charter pair with grant `A`,
 *  placed through the order door of a test deployment, for its own company. */
function charterDraft(owner: Address = guardian.address): LegalBodyRecord {
  const companyId = customerCompany(s, owner, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    wordingVersion: "2026-11-draft-3",
  });
  const door = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 20 });
  const id = createOrder(door, legacyCaller(owner), { companyId, grant: structuredClone(A) }).id;
  return s.repo.findById(id) as LegalBodyRecord;
}

/** The signature of the order's adoption issued at `issuedAt` by `signer` (the guardian unless told
 *  otherwise), in the factory's form, for agent 42 and the wallet the fake registry names, on the
 *  version the fake factory offers, as a wallet signs the served typed data, with the agent and
 *  what a production screen posts back of the Guardian's notice. A text with no words of its own
 *  is signed with the test's words: no door adopts it. */
async function signedAt(row: LegalBodyRecord, issuedAt: number, signer: Signer = guardian) {
  if (row.oaManifestHash === null) throw new Error("no agreement");
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error("unreadable agreement");
  const message = buildFactoryAdoption(row, {
    statement: adoptionStatementOfVersion(verified.terms.textVersion) ?? TEST_ADOPTION_WORDS,
    agentId: BigInt(AGENT_ID),
    agentKey: AGENT_WALLET,
    version: START_VERSION.version,
    implementation: START_VERSION.implementation,
    issuedAt: BigInt(issuedAt),
  });
  const wire = JSON.parse(
    JSON.stringify(factoryAdoptionTypedDataWire(row.chainId, row.factory, message)),
  );
  return {
    agentId: AGENT_ID,
    issuedAt: String(issuedAt),
    signature: (await signer.signTypedData(wire)) as Hex,
    ...SHOWN,
  };
}

async function refusedAs(run: () => unknown, code: string, status: number): Promise<void> {
  let caught: unknown;
  try {
    await run();
  } catch (err) {
    caught = err;
  }
  expect(caught, `expected the refusal ${code}`).toBeInstanceOf(ApiError);
  const err = caught as ApiError;
  expect({ code: err.code, status: err.status, message: err.message }).toEqual({
    code,
    status,
    message: LEGAL_BODY_SENTENCES[code],
  });
}

/** Both doors on `row` with `deps`, each refused with `code`, for `signer` (the guardian unless
 *  told otherwise); the acting door with a signature of a message issued now. No adoption is
 *  stored. */
async function bothRefuse(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  code: string,
  signer: Signer = guardian,
) {
  await refusedAs(
    () => adoptionMessage(deps, acct(signer.address), row.legalBodyId, SHOWN),
    code,
    409,
  );
  const posted = await signedAt(row, seconds(), signer);
  await refusedAs(
    () => adoptAgreement(deps, acct(signer.address), row.legalBodyId, posted),
    code,
    409,
  );
  expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
}

/** The message door, then the acting door with the served message signed by `signer` (the
 *  guardian unless told otherwise): the adoption's time. */
async function adopt(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  signer: Signer = guardian,
): Promise<number> {
  const served = await adoptionMessage(deps, acct(signer.address), row.legalBodyId, {
    ...SHOWN,
    agentId: AGENT_ID,
  });
  const { adoptedAt } = await adoptAgreement(
    deps,
    acct(signer.address),
    row.legalBodyId,
    await signedAt(row, Number(served.issuedAt), signer),
  );
  return adoptedAt;
}

/** Gets the order's notice sent, the address recorded and a check found: the message door queues
 *  it (answering grant_notice_pending), and the delivery job sends it a second later. Answers the
 *  second it was sent. */
async function noticeSent(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  signer: Signer = guardian,
): Promise<number> {
  await refusedAs(
    () => adoptionMessage(deps, acct(signer.address), row.legalBodyId, SHOWN),
    "grant_notice_pending",
    409,
  );
  clock += 1_000;
  await deliver();
  const sent = outbox.findByKey(grantSignatureNoticeIdempotencyKey(row.publicId, 1));
  if (sent?.sentAt == null) throw new Error("the notice is not sent");
  return Math.floor(sent.sentAt / 1000);
}

/** Holds a request for `check` in this process, as the request door does once World opened it;
 *  answers the hand that settles its completion. */
function holdRequest(check: GrantPresenceCheck): (outcome: PresenceOutcome) => void {
  let answer: (outcome: PresenceOutcome) => void = () => {};
  const completion = new Promise<PresenceOutcome>((resolve) => {
    answer = resolve;
  });
  safety.presence.requests.hold(
    check.checkId,
    { connectorURI: CONNECTOR, completion },
    check.expiresAt,
    () => clock,
  );
  return answer;
}

const checkOf = (checkId: string) => safety.presence.checks.find(checkId) as GrantPresenceCheck;
const outboxRows = () =>
  db.prepare("SELECT idempotency_key, status FROM email_outbox ORDER BY idempotency_key").all();
const linkCount = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM grant_notice_links").get() as { n: number }).n;
const safetyNotes = (id: string) =>
  s.repo
    .listEvents(id)
    .filter((e) => e.kind === "note" && (e.detail as { act?: string })?.act === "grant_safety");

describe("the adoption doors, where the presence check is required", () => {
  test("the sentences of the two refusals, word for word", () => {
    expect(LEGAL_BODY_SENTENCES.presence_required).toBe(
      "Confirm in World App that you are present before the grant is served for your signature.",
    );
    expect(LEGAL_BODY_SENTENCES.presence_expired).toBe(
      "Your presence check is more than 15 minutes old: make it again.",
    );
    expect(GRANT_PRESENCE_VALID_SECONDS).toBe(900);
  });

  test("with no passed check, both doors answer 409 presence_required, after the address and before the notice: nothing is queued, linked or stored; a pending or a failed check does not count", async () => {
    const row = charterDraft();
    // The address comes first: with none recorded, guardian_email_missing.
    await bothRefuse(production(), row, "guardian_email_missing");
    record();
    await bothRefuse(production(), row, "presence_required");
    const pending = openPresenceCheck(production(), row, seconds());
    holdRequest(pending);
    const failed = openPresenceCheck(production(), row, seconds());
    safety.presence.checks.fail(failed.checkId, "presence_not_approved");
    await bothRefuse(production(), row, "presence_required");
    expect(outboxRows()).toEqual([]);
    expect(linkCount()).toBe(0);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("a passed check of another manifest hash or another grant digest does not count, nor one of another order", async () => {
    const row = charterDraft();
    record();
    passPresenceCheck(production(), row, seconds(), { manifestHash: H("a") });
    passPresenceCheck(production(), row, seconds(), { grantDigest: H("b") });
    passPresenceCheck(production(), charterDraft(), seconds());
    await bothRefuse(production(), row, "presence_required");
    expect(outboxRows()).toEqual([]);
    // A check of its own grant: the doors go on to the notice.
    passPresenceCheck(production(), row, seconds());
    await bothRefuse(production(), row, "grant_notice_pending");
  });

  test("900 seconds after the pass both doors serve, and the adoption is stored; at 901 both answer 409 presence_expired, the notice sent or not", async () => {
    record();
    const served = charterDraft();
    const late = charterDraft();
    const passedAt = seconds();
    const first = passPresenceCheck(production(), served, passedAt);
    passPresenceCheck(production(), late, passedAt);
    await noticeSent(production(), served);
    await noticeSent(production(), late);

    clock = (passedAt + 900) * 1000;
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), served.legalBodyId, {
          ...SHOWN,
          agentId: AGENT_ID,
        })
      ).issuedAt,
    ).toBe(String(passedAt + 900));
    await expect(
      adoptAgreement(
        production(),
        acct(guardian.address),
        served.legalBodyId,
        await signedAt(served, passedAt + 900),
      ),
    ).resolves.toEqual({ adoptedAt: passedAt + 900 });
    expect(checkOf(first.checkId).usedAt).toBe(passedAt + 900);

    clock = (passedAt + 901) * 1000;
    const rows = outboxRows();
    await bothRefuse(production(), late, "presence_expired");
    // A failed check opened since, of the same grant: still expired.
    const since = openPresenceCheck(production(), late, seconds());
    safety.presence.checks.fail(since.checkId, "presence_not_approved");
    await bothRefuse(production(), late, "presence_expired");
    expect(outboxRows()).toEqual(rows);
    // A new pass: served again.
    passPresenceCheck(production(), late, seconds());
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), late.legalBodyId, {
          ...SHOWN,
          agentId: AGENT_ID,
        })
      ).issuedAt,
    ).toBe(String(seconds()));

    // Expired before the notice is even queued: the notice waits, nothing is queued.
    const early = charterDraft();
    passPresenceCheck(production(), early, seconds());
    clock += 901_000;
    await bothRefuse(production(), early, "presence_expired");
    expect(outbox.findByKey(grantSignatureNoticeIdempotencyKey(early.publicId, 1))).toBeUndefined();
  });

  test("the acting door holds the times: an issuedAt one second before the check passed is 400 adoption_stale, though after the notice was sent; the same second is taken, with the newest check passed", async () => {
    const row = charterDraft();
    record();
    const older = passPresenceCheck(production(), row, seconds());
    const sentAt = await noticeSent(production(), row);
    clock += 9_000;
    const newer = passPresenceCheck(production(), row, seconds());
    const passedAt = newer.passedAt as number;
    expect(passedAt).toBeGreaterThan(sentAt);
    clock += 5_000;

    // A message the client built itself, dated before the check passed: signed by the guardian,
    // inside the adoption's window, after the notice, and still refused.
    let caught: unknown;
    try {
      await adoptAgreement(
        production(),
        acct(guardian.address),
        row.legalBodyId,
        await signedAt(row, passedAt - 1),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect({
      code: (caught as ApiError).code,
      status: (caught as ApiError).status,
      message: (caught as ApiError).message,
    }).toEqual({
      code: "adoption_stale",
      status: 400,
      message: LEGAL_BODY_SENTENCES.adoption_stale,
    });
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    expect(checkOf(newer.checkId).usedAt).toBeNull();
    expect(safetyNotes(row.legalBodyId)).toEqual([]);

    await expect(
      adoptAgreement(
        production(),
        acct(guardian.address),
        row.legalBodyId,
        await signedAt(row, passedAt),
      ),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(passedAt);
    // The newest check passed is the one used; the older one stays as it was.
    expect(checkOf(newer.checkId).usedAt).toBe(seconds());
    expect(checkOf(older.checkId).usedAt).toBeNull();
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toEqual([
      expect.objectContaining({ presenceCheckId: newer.checkId, presencePassedAt: passedAt }),
    ]);
  });

  test("the adoption marks the check used and writes the one note of the steps, in its transaction; the agreement_adopted event keeps its one field; after it the view reads used", async () => {
    const row = charterDraft();
    record();
    const check = passPresenceCheck(production(), row, seconds());
    const sentAt = await noticeSent(production(), row);
    clock += 2_000;
    const adoptedAt = await adopt(production(), row);
    expect(adoptedAt).toBe(seconds());
    expect(checkOf(check.checkId)).toMatchObject({ status: "passed", usedAt: adoptedAt });

    const adopted = s.repo
      .listEvents(row.legalBodyId)
      .filter((e) => e.kind === "agreement_adopted");
    expect(adopted).toHaveLength(1);
    expect(Object.keys((adopted[0]?.detail ?? {}) as object)).toEqual(["digest"]);
    const notes = safetyNotes(row.legalBodyId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ actor: "system", txHash: null });
    const sent = outbox.findByKey(grantSignatureNoticeIdempotencyKey(row.publicId, 1));
    expect(notes[0]?.detail).toStrictEqual({
      act: "grant_safety",
      presenceCheckId: check.checkId,
      presencePassedAt: check.passedAt,
      noticeEmailId: sent?.emailId,
      noticeSentAt: sentAt,
    });

    // Asked again, either door answers the adoption as stored, with no check: nothing more is
    // used or noted.
    clock += 60_000;
    await expect(
      adoptAgreement(
        production(),
        acct(guardian.address),
        row.legalBodyId,
        await signedAt(row, seconds()),
      ),
    ).resolves.toEqual({ adoptedAt });
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
    expect(safetyNotes(row.legalBodyId)).toHaveLength(1);

    const view = grantSafetyView(production(), acct(guardian.address), row.legalBodyId);
    expect(view.presence).toStrictEqual({
      required: true,
      enrolled: false,
      admitted: false,
      status: "used",
      passedAt: check.passedAt,
      validUntil: (check.passedAt as number) + 900,
    });
    expect(view.ready).toBe(true);
  });

  test("a failure after the check is marked used, inside the adoption's transaction, leaves neither the use, nor the note, nor the adoption; the next post takes the same check", async () => {
    const row = charterDraft();
    record();
    const check = passPresenceCheck(production(), row, seconds());
    await noticeSent(production(), row);
    clock += 1_000;
    // The note, the write after the check's use, cannot be written.
    const noteFails = Object.assign(Object.create(s.repo), {
      recordEvent: (...args: Parameters<typeof s.repo.recordEvent>) => {
        if (args[1] === "note") throw new Error("disk full");
        return s.repo.recordEvent(...args);
      },
    }) as typeof s.repo;
    const posted = await signedAt(row, seconds());
    await expect(
      adoptAgreement(
        production({ repo: noteFails }),
        acct(guardian.address),
        row.legalBodyId,
        posted,
      ),
    ).rejects.toThrow("disk full");
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    expect(checkOf(check.checkId).usedAt).toBeNull();
    expect(s.repo.listEvents(row.legalBodyId).map((e) => e.kind)).not.toContain(
      "agreement_adopted",
    );
    expect(safetyNotes(row.legalBodyId)).toEqual([]);

    await expect(
      adoptAgreement(production(), acct(guardian.address), row.legalBodyId, posted),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(checkOf(check.checkId).usedAt).toBe(seconds());
    expect(safetyNotes(row.legalBodyId)).toHaveLength(1);
  });

  test("a check the record will not mark used in the adoption's transaction is 409 presence_required there, and nothing is written", async () => {
    const row = charterDraft();
    record();
    const check = passPresenceCheck(production(), row, seconds());
    await noticeSent(production(), row);
    clock += 1_000;
    // The record answers the check as the doors read it, and refuses its use, as it would a check
    // used meanwhile: no door reaches that, a check being its order's own and an order adopting
    // once.
    const checks = Object.assign(Object.create(safety.presence.checks), {
      markUsed: () => false,
    }) as GrantSafetyDeps["presence"]["checks"];
    const refusesUse = production({
      grantSafety: { ...safety, presence: { ...safety.presence, checks } },
    });
    const posted = await signedAt(row, seconds());
    await refusedAs(
      () => adoptAgreement(refusesUse, acct(guardian.address), row.legalBodyId, posted),
      "presence_required",
      409,
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    expect(s.repo.listEvents(row.legalBodyId).map((e) => e.kind)).not.toContain(
      "agreement_adopted",
    );
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
    expect(checkOf(check.checkId).usedAt).toBeNull();
  });

  test("an order that already holds its adoption is answered as before, with no check at all", async () => {
    const row = charterDraft();
    const adoptedAt = adoptFor(s, row, clock);
    clock += 60_000;
    expect(db.prepare("SELECT COUNT(*) AS n FROM grant_presence_checks").get()).toEqual({ n: 0 });
    await expect(
      adoptAgreement(
        production(),
        acct(guardian.address),
        row.legalBodyId,
        await signedAt(row, seconds()),
      ),
    ).resolves.toEqual({ adoptedAt });
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
    expect(outboxRows()).toEqual([]);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("a test deployment with LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX requires the check as production does", async () => {
    const on = sandbox(true);
    const row = charterDraft();
    record();
    await refusedAs(
      () => adoptionMessage(on, acct(guardian.address), row.legalBodyId),
      "presence_required",
      409,
    );
    const posted = await signedAt(row, seconds());
    await refusedAs(
      () => adoptAgreement(on, acct(guardian.address), row.legalBodyId, posted),
      "presence_required",
      409,
    );
    expect(outboxRows()).toEqual([]);
    const check = passPresenceCheck(on, row, seconds());
    await noticeSent(on, row);
    await adopt(on, row);
    expect(checkOf(check.checkId).usedAt).toBe(seconds());
    expect(safetyNotes(row.legalBodyId)).toHaveLength(1);
  });
});

describe("where the presence check is not required, the doors and the view do not look", () => {
  test("a test deployment without the setting: with no check, the message is served and the adoption stored with no note; a passed check there is never used, and the view does not read it", async () => {
    const off = sandbox(false);
    const bare = charterDraft();
    await expect(adopt(off, bare)).resolves.toBe(seconds());
    expect(safetyNotes(bare.legalBodyId)).toEqual([]);

    // A Guardian enrolled, with a passed check of the grant: the view's block reads as it read
    // before the check existed, and the adoption leaves the check as it was.
    enrol();
    const row = charterDraft();
    const check = passPresenceCheck(off, row, seconds());
    const view = grantSafetyView(off, acct(guardian.address), row.legalBodyId);
    expect(view.presence).toStrictEqual({
      required: false,
      enrolled: false,
      admitted: false,
      status: "none",
      passedAt: null,
      validUntil: null,
    });
    expect(view.ready).toBe(true);
    await adopt(off, row);
    expect(checkOf(check.checkId).usedAt).toBeNull();
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("a production deployment on the October texts: no grant, so no presence step, no check used and no note, and the view needs nothing; the text has no words of adoption, so neither door adopts it on this factory", async () => {
    const companyId = customerCompany(s, guardian.address, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    });
    const id = createOrder(
      legalBodyOrderDeps(s, { maxOpenPerTenant: 20 }),
      legacyCaller(guardian.address),
      {
        companyId,
      },
    ).id;
    const row = s.repo.findById(id) as LegalBodyRecord;
    const october = production({ texts: legalTextsWithStatus({ agreement: "approved" }) });
    // Past every step, both doors reach the text's words of adoption, and it has none.
    await expect(
      adoptionMessage(october, acct(guardian.address), id, { agentId: AGENT_ID }),
    ).rejects.toThrow(/no words of adoption/);
    const signedNow = await signedAt(row, seconds());
    await expect(adoptAgreement(october, acct(guardian.address), id, signedNow)).rejects.toThrow(
      /no words of adoption/,
    );
    expect(s.adoptions.find(id)).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM grant_presence_checks").get()).toEqual({ n: 0 });
    expect(safetyNotes(id)).toEqual([]);
    expect(grantSafetyView(october, acct(guardian.address), id)).toMatchObject({
      needed: false,
      presence: { required: false, enrolled: false, status: "none" },
      ready: true,
    });
  });
});

describe("the view's presence block, where the check is required", () => {
  const view = (row: LegalBodyRecord) =>
    grantSafetyView(production(), acct(guardian.address), row.legalBodyId);
  const NONE = {
    required: true,
    enrolled: false,
    admitted: false,
    status: "none",
    passedAt: null,
    validUntil: null,
  };

  test("none with no check; enrolled once the account's current verification holds a session, never the session itself", () => {
    const row = charterDraft();
    expect(view(row).presence).toStrictEqual(NONE);
    enrol();
    const enrolled = view(row);
    expect(enrolled.presence).toStrictEqual({ ...NONE, enrolled: true });
    expect(JSON.stringify(enrolled)).not.toContain(SESSION_ID);
    // A second World ID verified on the account since holds no session: not enrolled.
    clock += 60_000;
    recordHuman(s.store, guardian.address, "3009", clock);
    expect(view(row).presence.enrolled).toBe(false);
  });

  test("pending while its request is open in this process; none once it is past its end unanswered, held by no process, or failed: read off the clock, never the row's status alone; the view writes nothing", () => {
    const row = charterDraft();
    const check = openPresenceCheck(production(), row, seconds());
    // Held by no process (a restart, before the start fails it): none, the row still pending.
    expect(view(row).presence).toStrictEqual(NONE);
    holdRequest(check);
    expect(view(row).presence).toStrictEqual({ ...NONE, status: "pending" });
    expect(view(row).ready).toBe(false);
    clock = (check.expiresAt - 1) * 1000;
    expect(view(row).presence.status).toBe("pending");
    // Its end, unanswered: none, though the row still reads pending.
    clock = check.expiresAt * 1000;
    expect(view(row).presence).toStrictEqual(NONE);
    expect(checkOf(check.checkId).status).toBe("pending");
    // Failed: none.
    clock = (check.expiresAt - 1) * 1000;
    safety.presence.checks.fail(check.checkId, "presence_not_approved");
    expect(view(row).presence).toStrictEqual(NONE);
  });

  test("pending past its end while World's answer, come before it, waits for the status door; the view settles nothing", async () => {
    const row = charterDraft();
    const check = openPresenceCheck(production(), row, seconds());
    const answer = holdRequest(check);
    clock += 10_000;
    answer({ success: true, result: { made: "up" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    clock = (check.expiresAt + 30) * 1000;
    expect(view(row).presence.status).toBe("pending");
    expect(checkOf(check.checkId).status).toBe("pending");
  });

  test("passed inside its 900 seconds, with its second and its end; expired after them; ready only once the check is in time and the notice sent", async () => {
    const row = charterDraft();
    record();
    const check = passPresenceCheck(production(), row, seconds());
    const passedAt = check.passedAt as number;
    const passed = { ...NONE, status: "passed", passedAt, validUntil: passedAt + 900 };
    expect(view(row)).toMatchObject({
      presence: passed,
      notice: { status: "none" },
      ready: false,
    });
    await noticeSent(production(), row);
    expect(view(row)).toMatchObject({ presence: passed, notice: { status: "sent" }, ready: true });
    clock = (passedAt + 900) * 1000;
    expect(view(row).presence).toStrictEqual(passed);
    expect(view(row).ready).toBe(true);
    clock = (passedAt + 901) * 1000;
    expect(view(row).presence).toStrictEqual({ ...passed, status: "expired" });
    expect(view(row).ready).toBe(false);
    // A pass of another binding is not read.
    passPresenceCheck(production(), row, seconds(), { grantDigest: H("b") });
    expect(view(row).presence.status).toBe("expired");
    // A new pass of its own: passed and ready again.
    const again = passPresenceCheck(production(), row, seconds());
    expect(view(row).presence).toMatchObject({ status: "passed", passedAt: again.passedAt });
    expect(view(row).ready).toBe(true);
  });

  test("the check the doors would take reads first: a request opened after a pass still in time reads passed, and ready; once that pass is past its 900 seconds, the newer check reads as it stands", async () => {
    const row = charterDraft();
    record();
    const check = passPresenceCheck(production(), row, seconds());
    await noticeSent(production(), row);
    clock += 1_000;
    holdRequest(openPresenceCheck(production(), row, seconds()));
    expect(view(row)).toMatchObject({
      presence: { status: "passed", passedAt: check.passedAt },
      ready: true,
    });
    clock = ((check.passedAt as number) + 901) * 1000;
    expect(view(row).presence).toStrictEqual(NONE);
    expect(view(row).ready).toBe(false);
  });
});

describe("an account Novi Corpus admits without World ID: the adoption doors take the check its request door passed with no World App, as any other", () => {
  /** The admitted account: anvil's published account #5, on the list, with no World ID. */
  const admitted = ANVIL_ACCOUNT_5;
  const ADMITTED_ADDRESS = "guardian.two@example.test";
  let reference: string;

  beforeEach(() => {
    // The exception record is served through the wallet table: the account of before, as the
    // backfill writes it.
    seedLegacyAccount(db, admitted.address);
    reference = admitWithoutWorldId(s, admitted.address, clock);
    record(admitted.address, ADMITTED_ADDRESS);
  });

  const view = (row: LegalBodyRecord) =>
    grantSafetyView(production(), acct(admitted.address), row.legalBodyId);
  /** The request door's click, on production, World not wired: answers the check written. */
  async function skipped(row: LegalBodyRecord): Promise<GrantPresenceCheck> {
    const answer = await requestPresenceCheck(
      production(),
      acct(admitted.address),
      row.legalBodyId,
      SHOWN,
    );
    expect(answer).toMatchObject({ connectorURI: null, admitted: true });
    return checkOf(answer.checkId);
  }
  /** The notice the request door queued, sent by the delivery job a second later. */
  async function delivered(row: LegalBodyRecord): Promise<number> {
    clock += 1_000;
    await deliver();
    const sent = outbox.findByKey(grantSignatureNoticeIdempotencyKey(row.publicId, 1));
    if (sent?.sentAt == null) throw new Error("the notice is not sent");
    return Math.floor(sent.sentAt / 1000);
  }
  const ADMITTED_NONE = {
    required: true,
    enrolled: false,
    admitted: true,
    status: "none",
    passedAt: null,
    validUntil: null,
  };
  /** The account's human record written again under its reference at `atMs` (unix milliseconds),
   *  as the operator's add writes it when the account is listed again. */
  function recordedAgain(atMs: number): void {
    const written = s.store.recordVerification({
      nullifier: reference,
      action: ACTION,
      tenantId: admitted.address,
      issuerSchemaId: null,
      credential: EXCEPTION_CREDENTIAL,
      environment: "production",
      verifiedAt: atMs,
      expiresAtMin: null,
    });
    expect(written).toBe(true);
    expect(s.store.findByTenant(admitted.address, ACTION)?.verifiedAt).toBe(atMs);
  }

  test("with no request made first, both doors answer presence_required: the doors never skip by themselves; the view says admitted, not enrolled, none", async () => {
    const row = charterDraft(admitted.address);
    expect(view(row).presence).toStrictEqual(ADMITTED_NONE);
    await bothRefuse(production(), row, "presence_required", admitted);
    expect(db.prepare("SELECT COUNT(*) AS n FROM grant_presence_checks").get()).toEqual({ n: 0 });
    expect(outboxRows()).toEqual([]);
    expect(view(row)).toMatchObject({ presence: ADMITTED_NONE, ready: false });
  });

  test("with the skipped check the message door serves and the acting door stores the adoption, marks the check used, names its id in the grant_safety note, and holds the adoption's time to the second the check was written; the view reads passed, then used", async () => {
    const row = charterDraft(admitted.address);
    // A first click, its notice sent; past its 900 seconds, a second click: its check is written
    // after the notice was sent, so the second it was written is the one the adoption is held to.
    await skipped(row);
    const sentAt = await delivered(row);
    clock += 901_000;
    const check = await skipped(row);
    const writtenAt = check.passedAt as number;
    expect(check).toMatchObject({
      status: "passed",
      credential: "novi_exception",
      exceptionReference: reference,
      sessionNullifier: null,
      createdAt: writtenAt,
    });
    expect(writtenAt).toBeGreaterThan(sentAt);
    const passed = {
      ...ADMITTED_NONE,
      status: "passed",
      passedAt: writtenAt,
      validUntil: writtenAt + 900,
    };
    expect(view(row)).toMatchObject({ presence: passed, notice: { status: "sent" }, ready: true });
    expect(view(row).presence).toStrictEqual(passed);

    clock += 5_000;
    // A message dated one second before the check was written: signed by the Guardian Wallet,
    // after the notice, inside the adoption's window, and refused.
    let caught: unknown;
    try {
      await adoptAgreement(
        production(),
        acct(admitted.address),
        row.legalBodyId,
        await signedAt(row, writtenAt - 1, admitted),
      );
    } catch (err) {
      caught = err;
    }
    expect({ code: (caught as ApiError).code, status: (caught as ApiError).status }).toEqual({
      code: "adoption_stale",
      status: 400,
    });
    expect(checkOf(check.checkId).usedAt).toBeNull();
    // Another wallet's signature of the served message adopts nothing: the signature is still
    // required.
    const served = await adoptionMessage(production(), acct(admitted.address), row.legalBodyId, {
      ...SHOWN,
      agentId: AGENT_ID,
    });
    await expect(
      adoptAgreement(
        production(),
        acct(admitted.address),
        row.legalBodyId,
        await signedAt(row, Number(served.issuedAt), guardian),
      ),
    ).rejects.toMatchObject({ code: "adoption_not_valid", status: 400 });
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();

    const adoptedAt = await adopt(production(), row, admitted);
    expect(adoptedAt).toBe(seconds());
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(seconds());
    expect(checkOf(check.checkId)).toMatchObject({ status: "passed", usedAt: adoptedAt });
    const sent = outbox.findByKey(grantSignatureNoticeIdempotencyKey(row.publicId, 1));
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toStrictEqual([
      {
        act: "grant_safety",
        presenceCheckId: check.checkId,
        presencePassedAt: writtenAt,
        noticeEmailId: sent?.emailId,
        noticeSentAt: sentAt,
      },
    ]);
    expect(view(row).presence).toStrictEqual({ ...passed, status: "used" });
  });

  test("past its 900 seconds, both doors answer presence_expired; the view reads expired", async () => {
    const row = charterDraft(admitted.address);
    const check = await skipped(row);
    await delivered(row);
    const writtenAt = check.passedAt as number;
    clock = (writtenAt + 900) * 1000;
    expect(view(row)).toMatchObject({ presence: { status: "passed" }, ready: true });
    clock = (writtenAt + 901) * 1000;
    await bothRefuse(production(), row, "presence_expired", admitted);
    expect(view(row).presence).toStrictEqual({
      ...ADMITTED_NONE,
      status: "expired",
      passedAt: writtenAt,
      validUntil: writtenAt + 900,
    });
    expect(checkOf(check.checkId).usedAt).toBeNull();
  });

  test("the check does not count once the account's human record is a World ID record: removed from the list and verified with World ID inside the 900 seconds, both doors answer presence_required", async () => {
    const row = charterDraft(admitted.address);
    const check = await skipped(row);
    await delivered(row);
    clock += 5_000;
    new SqliteWorldIdExceptionRepository(db).remove({
      address: admitted.address,
      reason: "entry ended",
      at: clock,
      operator: "op-b",
      osUser: "ops",
    });
    recordHuman(s.store, admitted.address, "3101", clock);
    await bothRefuse(production(), row, "presence_required", admitted);
    expect(view(row)).toMatchObject({
      presence: { ...ADMITTED_NONE, admitted: false },
      ready: false,
    });
    expect(checkOf(check.checkId).usedAt).toBeNull();
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("the check does not count once the account's human record is the exception of a new reference: both doors answer presence_required; a new click writes a check of that reference, which they take", async () => {
    const row = charterDraft(admitted.address);
    const first = await skipped(row);
    await delivered(row);
    clock += 5_000;
    const next = exceptionUnderNewReference(s, admitted.address, clock);
    await bothRefuse(production(), row, "presence_required", admitted);
    expect(view(row)).toMatchObject({ presence: ADMITTED_NONE, ready: false });

    const again = await skipped(row);
    expect(again.checkId).not.toBe(first.checkId);
    expect(again.exceptionReference).toBe(next);
    clock += 1_000;
    await adopt(production(), row, admitted);
    expect(checkOf(again.checkId).usedAt).toBe(seconds());
    expect(checkOf(first.checkId).usedAt).toBeNull();
  });

  test("a check written in the very second the account's record was last written counts (the record's milliseconds, floored to the second): both doors take it", async () => {
    const row = charterDraft(admitted.address);
    const check = await skipped(row);
    await delivered(row);
    const writtenAt = check.passedAt as number;
    recordedAgain(writtenAt * 1000 + 999);
    expect(view(row)).toMatchObject({
      presence: {
        ...ADMITTED_NONE,
        status: "passed",
        passedAt: writtenAt,
        validUntil: writtenAt + 900,
      },
      ready: true,
    });
    clock += 1_000;
    const adoptedAt = await adopt(production(), row, admitted);
    expect(checkOf(check.checkId).usedAt).toBe(adoptedAt);
  });

  test("a check written one second before the account's record was last written does not count: both doors answer presence_required; the view reads none", async () => {
    const row = charterDraft(admitted.address);
    const check = await skipped(row);
    await delivered(row);
    const writtenAt = check.passedAt as number;
    recordedAgain((writtenAt + 1) * 1000);
    await bothRefuse(production(), row, "presence_required", admitted);
    expect(view(row)).toMatchObject({ presence: ADMITTED_NONE, ready: false });
    expect(checkOf(check.checkId).usedAt).toBeNull();
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });
});
