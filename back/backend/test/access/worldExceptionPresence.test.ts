/**
 * The presence check of an account Novi Corpus admits without World ID, over the real exception
 * list: the operator's commands put the account on the list (`addAccess`, then
 * `addWorldException`), the request door passes the check with no World App, under the entry's
 * reference, and the two adoption doors take it with the Guardian Wallet's signature. Taken off the
 * list after the request (`removeWorldException`), the account holds no human record the doors
 * serve: both adoption doors refuse it as an account with no World ID, and the check stays unused.
 * Listed again inside the check's 900 seconds, the list keeps the account's reference and the add
 * writes its human record again, later: the check written before the removal no longer counts, and
 * a new click writes a new one.
 *
 * The real operator's commands, the real exception list, access list and World store, the approved
 * Charter pair on production, World not wired, over a real in-memory database. Every key is one of
 * anvil's published test accounts, never a real wallet, and every name, filing number and address
 * is made up.
 */
import type Database from "better-sqlite3";
import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addAccess } from "../../src/cli/access";
import { addWorldException, removeWorldException } from "../../src/cli/worldException";
import type { Config } from "../../src/config/env";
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
import { requestPresenceCheck } from "../../src/legalBody/grantPresenceDoors";
import type { GrantSafetyDeps } from "../../src/legalBody/grantSafety";
import { grantSafetyView } from "../../src/legalBody/grantSafetyDoors";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { CHARTER_LEGAL_TEXTS, adoptionStatementOfVersion } from "../../src/legalBody/texts/sets";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteGrantPresenceCheckRepository } from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import { EXCEPTION_CREDENTIAL } from "../../src/persistence/worldStore";
import { acct, legacyCaller, seedLegacyAccount } from "../helpers/accounts";
import { ACTION, ANVIL_ACCOUNT_2, type Signer } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  AGENT_WALLET,
  type FakeLinkChainMembers,
  type LegalBodyStores,
  START_VERSION,
  approvedCharterTexts,
  asChainPort,
  customerCompany,
  fakeLinkChainMembers,
  grantSafetyDepsOf,
  headFollowing,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

/** The Guardian's notice, approved: a production deployment serves it once its words are approved,
 *  so this file's doors serve a copy marked approved, as the adoption doors' tests do. */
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

const DAY = 24 * 60 * 60 * 1000;

/** The account Novi Corpus admits without World ID: anvil's published account #2. */
const ADMITTED_SIGNER: Signer = ANVIL_ACCOUNT_2;
const ADMITTED = ADMITTED_SIGNER.address;
const EMAIL = "guardian.one@example.test";
/** What a screen posts back of the Guardian's notice on a production deployment. */
const SHOWN = { guardianNoticeVersion: GUARDIAN_PRIVACY_NOTICE.version };
/** The agent every adoption here is for: the one the fake registry knows. */
const AGENT_ID = "42";

/** What the operator's commands read of a mainnet's configuration, where the access list is
 *  required. World ID records under the doors' own action. */
const CFG: Pick<Config, "world" | "accessList" | "arcNetwork"> = {
  world: {
    appId: "app_test",
    rpId: "rp_test",
    rpSigningKey: `0x${"1".repeat(64)}`,
    action: ACTION,
    requireGuardian: true,
    environment: "production",
    attestMinAge: 18,
  },
  accessList: { required: true },
  arcNetwork: "mainnet",
};

let db: Database.Database;
let s: LegalBodyStores;
let outbox: SqliteEmailOutbox;
let safety: GrantSafetyDeps;
/** The server's clock, in milliseconds, on a whole second: each test moves it. */
let clock: number;
/** The fake chain of the adoption doors: its head follows the server's clock. */
let chain: FakeLinkChainMembers;

beforeEach(() => {
  clock = Math.floor(Date.now() / 1000) * 1000;
  chain = fakeLinkChainMembers();
  chain.head.mockImplementation(headFollowing(() => clock));
  db = openDatabase(":memory:");
  migrate(db);
  // The account of before, as the backfill writes it: the commands write its records under it, and
  // its exception record is served through the wallet table.
  seedLegacyAccount(db, ADMITTED);
  s = openLegalBodyStores(db);
  outbox = new SqliteEmailOutbox(db, { now: () => clock });
  // World is not wired: the request door never calls it for this account.
  safety = grantSafetyDepsOf(db, outbox);
  // The commands and the skipped check each write an ops line: kept off stdout here.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const seconds = () => Math.floor(clock / 1000);

/** The account admitted as the operator admits it on production: on the access list first, then
 *  on the exception list. Answers the entry's reference. */
function admit(): string {
  addAccess(
    db,
    CFG,
    ADMITTED,
    { label: "entry-a", operator: "op-a", yes: true },
    () => clock - 2 * DAY,
  );
  addWorldException(
    db,
    CFG,
    ADMITTED,
    { label: "entry-a", reason: "admitted by hand", operator: "op-a", yes: true },
    () => clock - DAY,
  );
  const entry = new SqliteWorldIdExceptionRepository(db).find(ADMITTED);
  if (entry === undefined) throw new Error("the account is not on the exception list");
  return entry.reference;
}

/** The order doors of a production deployment on the Charter pair (approved), on this test's
 *  clock and fake chain: the presence check and the notice are required. */
const production = (): LegalBodyOrderDeps =>
  legalBodyOrderDeps(s, {
    environment: "production",
    texts: approvedCharterTexts(),
    grantSafety: safety,
    chain: asChainPort(chain),
    now: () => clock,
  });

/** A draft of the account on the Charter pair with grant `A`, placed through the order door of a
 *  test deployment, for its own company. */
function charterDraft(): LegalBodyRecord {
  const companyId = customerCompany(s, ADMITTED, {
    filingNumber: "TEST-0001",
    wordingVersion: "2026-11-draft-3",
  });
  const door = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS });
  const id = createOrder(door, legacyCaller(ADMITTED), { companyId, grant: structuredClone(A) }).id;
  return s.repo.findById(id) as LegalBodyRecord;
}

/** The signature of the order's adoption issued at `issuedAt`, in the factory's form, for agent 42
 *  and the wallet the fake registry names, on the version the fake factory offers, as the Guardian
 *  Wallet signs the served typed data, with the agent and what a production screen posts back of
 *  the Guardian's notice. */
async function signedAt(row: LegalBodyRecord, issuedAt: number) {
  if (row.oaManifestHash === null) throw new Error("no agreement");
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error("unreadable agreement");
  const statement = adoptionStatementOfVersion(verified.terms.textVersion);
  if (statement === null) throw new Error("the text has no words of adoption");
  const message = buildFactoryAdoption(row, {
    statement,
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
    signature: (await ADMITTED_SIGNER.signTypedData(wire)) as Hex,
    ...SHOWN,
  };
}

/** The account's click on the request door, then its notice sent by the delivery job a second
 *  later. Answers the check's id. */
async function requested(row: LegalBodyRecord): Promise<string> {
  new SqliteGuardianEmailRepository(db).record(ADMITTED, EMAIL, seconds());
  const answer = await requestPresenceCheck(production(), acct(ADMITTED), row.legalBodyId, SHOWN);
  expect(answer).toMatchObject({ connectorURI: null, admitted: true });
  clock += 1_000;
  await outbox.deliverDue(new ConsoleEmailSender(), clock);
  const sent = outbox.findByKey(grantSignatureNoticeIdempotencyKey(row.publicId, 1));
  if (sent?.sentAt == null) throw new Error("the notice is not sent");
  return answer.checkId;
}

const checkOf = (checkId: string) => {
  const check = new SqliteGrantPresenceCheckRepository(db).find(checkId);
  if (check === undefined) throw new Error("no such check");
  return check;
};

/** The refusal `run` answers, without its message's wording. */
async function refusal(run: () => unknown): Promise<{ code: string; status: number }> {
  try {
    await run();
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return { code: (err as ApiError).code, status: (err as ApiError).status };
  }
  throw new Error("the door served");
}

describe("an account Novi Corpus admits without World ID, on the real list: the presence check", () => {
  test("listed: the request door passes the check with no World App, under the entry's reference, and the adoption doors take it with the Guardian Wallet's signature", async () => {
    const reference = admit();
    const row = charterDraft();
    const checkId = await requested(row);
    expect(checkOf(checkId)).toMatchObject({
      status: "passed",
      credential: EXCEPTION_CREDENTIAL,
      exceptionReference: reference,
      sessionNullifier: null,
      worldEnvironment: null,
      usedAt: null,
    });

    clock += 1_000;
    const served = await adoptionMessage(production(), acct(ADMITTED), row.legalBodyId, {
      ...SHOWN,
      agentId: AGENT_ID,
    });
    const { adoptedAt } = await adoptAgreement(
      production(),
      acct(ADMITTED),
      row.legalBodyId,
      await signedAt(row, Number(served.issuedAt)),
    );
    expect(adoptedAt).toBe(seconds());
    expect(s.adoptions.find(row.legalBodyId)).toBeDefined();
    expect(checkOf(checkId).usedAt).toBe(adoptedAt);
  });

  test("removed from the list after the request: both adoption doors refuse the account as one with no World ID, and the check stays unused", async () => {
    admit();
    const row = charterDraft();
    const checkId = await requested(row);
    clock += 1_000;
    expect(
      removeWorldException(
        db,
        CFG,
        ADMITTED,
        { reason: "entry ended", operator: "op-b", yes: true },
        () => clock,
      ),
    ).toMatchObject({ written: true });

    const notVerified = { code: "guardian_not_verified", status: 403 };
    expect(
      await refusal(() => adoptionMessage(production(), acct(ADMITTED), row.legalBodyId, SHOWN)),
    ).toEqual(notVerified);
    const posted = await signedAt(row, seconds());
    expect(
      await refusal(() => adoptAgreement(production(), acct(ADMITTED), row.legalBodyId, posted)),
    ).toEqual(notVerified);
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    expect(checkOf(checkId).usedAt).toBeNull();
  });

  test("removed, then listed again inside the 900 seconds: the check written before the removal does not count; both adoption doors answer presence_required and the view reads none; a new click writes a new check, which they take", async () => {
    const reference = admit();
    const row = charterDraft();
    const firstId = await requested(row);
    clock += 1_000;
    expect(
      removeWorldException(
        db,
        CFG,
        ADMITTED,
        { reason: "entry ended", operator: "op-b", yes: true },
        () => clock,
      ),
    ).toMatchObject({ written: true });
    clock += 1_000;
    addWorldException(
      db,
      CFG,
      ADMITTED,
      { label: "entry-a", reason: "admitted again", operator: "op-a", yes: true },
      () => clock,
    );
    // The list keeps the account's reference; its human record is written again under it, now.
    expect(new SqliteWorldIdExceptionRepository(db).find(ADMITTED)?.reference).toBe(reference);
    expect(s.store.findByTenant(ADMITTED, ACTION)).toMatchObject({
      credential: EXCEPTION_CREDENTIAL,
      nullifier: reference,
      verifiedAt: clock,
    });
    const first = checkOf(firstId);
    expect(first.passedAt).toBeLessThan(seconds());
    expect(seconds() - (first.passedAt as number)).toBeLessThan(900);

    const required = { code: "presence_required", status: 409 };
    expect(
      await refusal(() => adoptionMessage(production(), acct(ADMITTED), row.legalBodyId, SHOWN)),
    ).toEqual(required);
    const posted = await signedAt(row, seconds());
    expect(
      await refusal(() => adoptAgreement(production(), acct(ADMITTED), row.legalBodyId, posted)),
    ).toEqual(required);
    expect(grantSafetyView(production(), acct(ADMITTED), row.legalBodyId)).toMatchObject({
      presence: { admitted: true, status: "none", passedAt: null },
      ready: false,
    });

    const again = await requestPresenceCheck(production(), acct(ADMITTED), row.legalBodyId, SHOWN);
    expect(again).toMatchObject({ connectorURI: null, admitted: true });
    expect(again.checkId).not.toBe(firstId);
    expect(checkOf(again.checkId)).toMatchObject({
      status: "passed",
      exceptionReference: reference,
      passedAt: seconds(),
    });
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM grant_presence_checks").get() as { n: number }).n,
    ).toBe(2);

    clock += 1_000;
    const served = await adoptionMessage(production(), acct(ADMITTED), row.legalBodyId, {
      ...SHOWN,
      agentId: AGENT_ID,
    });
    const { adoptedAt } = await adoptAgreement(
      production(),
      acct(ADMITTED),
      row.legalBodyId,
      await signedAt(row, Number(served.issuedAt)),
    );
    expect(checkOf(again.checkId).usedAt).toBe(adoptedAt);
    expect(checkOf(firstId).usedAt).toBeNull();
  });
});
