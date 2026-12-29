/**
 * The three grant doors on REST, which only read: what the form of a grant must hold on this
 * deployment, a grant as the Charter would state it, and an order's grant. Beside them, the order
 * door's own grant: placed with the order, and read back. Mounted with the other order doors,
 * under the session protection, each starting with the real-human check.
 *
 * Three apps: one whose order doors serve the Charter pair (`CHARTER_LEGAL_TEXTS`), one on the
 * October pair, the pair a deployment serves when it names none, and, for the draft rule, a
 * production deployment on the Charter pair. The database is real (in memory) and the chain is
 * never called: every member of the chain port throws. Every amount is a made-up fixture; every
 * name, company and filing number is an invention, and every key is one of anvil's published test
 * accounts.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import { agreementDocNames } from "../../src/legalBody/agreement";
import { type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import { toGrantView } from "../../src/legalBody/grantDoors";
import type { LegalBodyOrderDeps } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1 } from "../../src/legalBody/texts/adoptionStatement";
import { GRANT_CHANGE_STATEMENTS } from "../../src/legalBody/texts/grantChangeStatement";
import { CHARTER_LEGAL_TEXTS, type LegalTextSet } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  FACTORY,
  type Signer,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A } from "../helpers/grantFixtures";
import {
  H,
  JWT_SECRET,
  type LegalBodyStores,
  answerOf,
  call,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";

/** anvil's published accounts #2, #3 and #4: test keys, never real wallets. The guardian and a
 *  stranger are verified humans; #4 holds a waiver. */
const guardian = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
const waived = ANVIL_ACCOUNT_4;
/** anvil's published account #1: a test key, signed in and never verified here. */
const unverified = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);

const ORDERS = "/legal-body-orders";
const FORM = `${ORDERS}/grant-form`;
const PREVIEW = `${ORDERS}/grant-preview`;
const grantPath = (id: string) => `${ORDERS}/${id}/grant`;
const agreementPath = (id: string) => `${ORDERS}/${id}/agreement`;
/** The keys of the order's grant door's answer, in their order. */
const ANSWER_KEYS = ["grant", "revokedAt", "ended"];

/** The fingerprint of fixture `A` as grant 1, version 1. */
const DIGEST_A = "0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1";
/** sha256 of the Schedule A of fixture `A` as grant 1, version 1. */
const SCHEDULE_A_SHA256 = "738f0a878a3e630e697d9b670bab395e80dbfa241fcdb22eed9338c21d509685";
/** The notice Charter draft 6 states before its first section, written out here on its own. */
const NOTICE =
  "Notice: this document is a fixed form. It is not a substitute for the advice of an attorney. Novi Corpus is not a law firm and does not give legal advice (section 12).";

/** The names of the form's lines, settings and counterparties, each as Schedule A writes it,
 *  written out here on their own. */
const WORDS = {
  lines: {
    "acts.provideServices": "entering agreements for services the Company provides",
    "acts.acceptEngagement": "accepting engagements",
    "acts.issueInvoice": "issuing invoices in the Company's name",
    "acts.receivePayment": "receiving payment to the wallet named in Schedule B",
    "acts.buy": "buying goods or services",
    "acts.pay": "paying",
    "acts.engageContractor": "engaging a contractor for work",
    "heavyActs.employ": "employing a person",
    "heavyActs.borrow": "borrowing",
    "heavyActs.guarantee": "guaranteeing anyone's obligation",
    "heavyActs.transferProperty":
      "transferring or encumbering the Company's property, other than paying within this grant",
  },
  settings: {
    not_allowed: "not allowed",
    guardian_signature: "only with the Guardian Wallet's signature beside the agent's",
    alone: "the agent alone",
  },
  counterparties: {
    anyone: "anyone",
    active_legal_body:
      "only a party whose own legal body reads active in Novi Corpus's record at the time of the act",
  },
};

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Choices with every line not allowed: no kind of section 5.2 and no act of section 5.6. */
const none: GrantChoices = {
  acts: {
    provideServices: { allowed: false },
    acceptEngagement: { allowed: false },
    issueInvoice: { allowed: false },
    receivePayment: { allowed: false },
    buy: { allowed: false },
    pay: { allowed: false },
    engageContractor: { allowed: false },
  },
  heavyActs: {
    employ: { mode: "not_allowed" },
    borrow: { mode: "not_allowed" },
    guarantee: { mode: "not_allowed" },
    transferProperty: { mode: "not_allowed" },
  },
  counterparties: "anyone",
  endsOn: null,
};

let db: Database.Database;
let s: LegalBodyStores;
/** Every console line written in the test: the ops lines among them. */
let lines: string[];
let filings = 0;
/** The account of each signer, opened by its sign-in before each test (`signInAs`). */
let guardianAccount: AccountId;
let strangerAccount: AccountId;
let waivedAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: Signer) => (await signInAs(sessionDepsOf(db), who)).token;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  guardianAccount = (await signInAs(sessionDepsOf(db), guardian)).accountId;
  strangerAccount = (await signInAs(sessionDepsOf(db), stranger)).accountId;
  waivedAccount = (await signInAs(sessionDepsOf(db), waived)).accountId;
  recordHuman(s.store, guardianAccount, "3001", Date.now());
  recordHuman(s.store, strangerAccount, "3002", Date.now());
  recordHuman(s.store, waivedAccount, "3003", Date.now(), "waiver");
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** The API over this test's database, its order doors those of a sandbox deployment with room in
 *  every throttle, on the pair of texts `over` gives (the October pair unless told otherwise). */
function makeApp(over: Partial<LegalBodyOrderDeps> = {}) {
  const requests = new SqliteFormationRepository(db);
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    chainId: CHAIN_ID,
    repo: new SqliteEntityRepository(db),
    companies: s.companies,
    docStore: s.docStore,
    formationSteps: (id: string) => requests.stepsOf(id),
    customerFacts: {
      declarations: s.declarations,
      checks: s.checks,
      hasLinkedLegalBody: (companyId) => s.repo.hasLinkedForCompany(companyId),
    },
    legalBodyOrders: legalBodyOrderDeps(s, over),
    apiKeys: new SqliteApiKeyStore(db),
    passkeys: new SqlitePasskeyStore(db),
    jobs: new SqliteJobRepository(db),
    runner: {} as never,
    platformManagerAddress: "0x000000000000000000000000000000000000000A",
    walletProviderDefault: "turnkey",
    circleCustodyAvailable: false,
    fullProductAvailable: true,
    turnkeyCustodyAvailable: true,
  };
  return buildApiApp(deps as ApiDeps);
}
type App = ReturnType<typeof makeApp>;

/** The app whose order doors serve Charter draft 6 with declaration draft 3. */
const charterApp = (over: Partial<LegalBodyOrderDeps> = {}) =>
  makeApp({ texts: CHARTER_LEGAL_TEXTS, ...over });
/** The app whose order doors serve the October pair. */
const octoberApp = (over: Partial<LegalBodyOrderDeps> = {}) => makeApp(over);

/** A checked company of the account `owner`, with a filing number no other company of the test
 *  holds. */
const company = (owner: AccountId, opts: Parameters<typeof customerCompany>[2] = {}) =>
  customerCompany(s, owner, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    ...opts,
  });

/** The rows a table holds, for every order. */
const rowsOf = (table: "legal_bodies" | "charter_grants") =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** An order placed through the door: its id. */
async function ordered(app: App, token: string, body: object): Promise<string> {
  const res = await answerOf(await call(app, "POST", ORDERS, token, body));
  expect(res.status).toBe(201);
  return res.body.id as string;
}

/** The refusal envelope of a code, with its sentence and, when given, its problems. */
const refused = (code: string, details?: { field: string; problem: string }[]) => ({
  error: {
    code,
    message: LEGAL_BODY_SENTENCES[code],
    ...(details === undefined ? {} : { details }),
  },
});

// ── The form ────────────────────────────────────────────────────────────────────────────────

describe("the form of a grant", () => {
  test("the form's rules are served, and they propose no value", async () => {
    const token = await tokenOf(guardian);

    const charter = await answerOf(await call(charterApp(), "GET", FORM, token));
    expect(charter.status).toBe(200);
    expect(charter.body).toEqual({
      takesGrant: true,
      text: { id: "legal-body-operating-agreement", version: "2026-11-draft-6", status: "draft" },
      schema: "novi.legal-body-grant/1",
      amountMax: 1000000000,
      heavyActModes: {
        employ: ["not_allowed", "guardian_signature"],
        borrow: ["not_allowed", "guardian_signature", "alone"],
        guarantee: ["not_allowed", "guardian_signature", "alone"],
        transferProperty: ["not_allowed", "guardian_signature"],
      },
      notice: NOTICE,
      words: WORDS,
    });

    const october = await answerOf(await call(octoberApp(), "GET", FORM, token));
    expect(october.status).toBe(200);
    expect(october.body).toEqual({ takesGrant: false });
  });

  test("grant-form is never read as an order's id", async () => {
    // A tenant with no order at all: the read door would answer its uniform 404.
    const token = await tokenOf(stranger);
    expect(s.repo.listByTenant(strangerAccount)).toEqual([]);
    for (const app of [charterApp(), octoberApp()]) {
      const res = await answerOf(await call(app, "GET", FORM, token));
      expect(res.status).not.toBe(404);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("takesGrant");
    }
  });
});

// ── The preview ─────────────────────────────────────────────────────────────────────────────

describe("the preview of a grant", () => {
  test("the preview answers the grant as the order would state it, and writes nothing", async () => {
    const token = await tokenOf(guardian);
    const res = await answerOf(await call(charterApp(), "POST", PREVIEW, token, { grant: A }));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["grant"]);
    const { grant } = res.body;
    expect(Object.keys(grant).sort()).toEqual(
      ["choices", "digest", "number", "scheduleA", "version", "wording"].sort(),
    );
    expect(grant.number).toBe(1);
    expect(grant.version).toBe(1);
    expect(grant.digest).toBe(DIGEST_A);
    expect(grant.wording).toBe("2026-11-draft-4");
    expect(grant.choices).toEqual(A);
    expect(sha256(grant.scheduleA)).toBe(SCHEDULE_A_SHA256);

    expect(rowsOf("legal_bodies")).toBe(0);
    expect(rowsOf("charter_grants")).toBe(0);
    expect(s.docStore.files.size).toBe(0);
  });

  test("a preview that is not valid is the order's own refusal", async () => {
    const app = charterApp();
    const token = await tokenOf(guardian);

    const nothingAllowed = await answerOf(await call(app, "POST", PREVIEW, token, { grant: none }));
    expect(nothingAllowed.status).toBe(400);
    expect(nothingAllowed.body).toEqual(
      refused("grant_not_valid", [{ field: "grant", problem: "must allow at least one act" }]),
    );

    const absent = await answerOf(await call(app, "POST", PREVIEW, token, {}));
    expect(absent.status).toBe(400);
    expect(absent.body).toEqual(
      refused("grant_not_valid", [{ field: "grant", problem: "must be an object" }]),
    );

    const notJson = await answerOf(await call(app, "POST", PREVIEW, token, "{not json"));
    expect(notJson.status).toBe(400);
    expect(notJson.body).toEqual({
      error: { code: "validation_error", message: "invalid JSON body" },
    });
  });

  test("the preview is refused where the agreement takes no grant", async () => {
    const app = octoberApp();
    const token = await tokenOf(guardian);
    for (const body of [{ grant: A }, {}]) {
      const res = await answerOf(await call(app, "POST", PREVIEW, token, body));
      expect(res.status).toBe(400);
      expect(res.body).toEqual(refused("grant_not_taken"));
    }
  });
});

// ── An order's grant ────────────────────────────────────────────────────────────────────────

describe("an order's grant", () => {
  test("an order is placed with its grant, and its grant is read back", async () => {
    const app = charterApp();
    const token = await tokenOf(guardian);
    const placed = await answerOf(
      await call(app, "POST", ORDERS, token, {
        companyId: company(guardianAccount, { wordingVersion: "2026-11-draft-3" }),
        grant: A,
      }),
    );
    expect(placed.status).toBe(201);
    const id = placed.body.id as string;

    const preview = await answerOf(await call(app, "POST", PREVIEW, token, { grant: A }));
    expect(preview.status).toBe(200);
    const read = await answerOf(await call(app, "GET", grantPath(id), token));
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ grant: preview.body.grant, revokedAt: null, ended: false });
    // In the order the website's `ORDER_GRANT_VIEW_KEYS` lists them (legalBodyInterfaceTypes).
    expect(Object.keys(read.body)).toEqual(ANSWER_KEYS);
    expect(read.body.grant.digest).toBe(DIGEST_A);
    expect(sha256(read.body.grant.scheduleA)).toBe(SCHEDULE_A_SHA256);

    const agreement = await answerOf(await call(app, "GET", agreementPath(id), token));
    expect(agreement.status).toBe(200);
    expect(agreement.body.textVersion).toBe("2026-11-draft-6");
    expect(agreement.body.termsDoc).toContain(read.body.grant.scheduleA);
    // The notice its stored terms state, and the words its adoption is signed with.
    expect(agreement.body.notice).toBe(NOTICE);
    expect(agreement.body.adoptionStatement).toBe(CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1);

    // The order's view is the one an October order has: no new key.
    const october = await answerOf(
      await call(octoberApp(), "POST", ORDERS, token, { companyId: company(guardianAccount) }),
    );
    expect(october.status).toBe(201);
    expect(Object.keys(placed.body)).toEqual(Object.keys(october.body));
  });

  test("an order with a grant that is not valid is refused with its problems", async () => {
    const token = await tokenOf(guardian);
    const res = await answerOf(
      await call(charterApp(), "POST", ORDERS, token, {
        companyId: company(guardianAccount, { wordingVersion: "2026-11-draft-3" }),
        grant: { ...A, endsOn: "1999-01-01" },
      }),
    );
    expect(res.status).toBe(400);
    expect(res.body).toEqual(
      refused("grant_not_valid", [{ field: "endsOn", problem: "must be after today (UTC)" }]),
    );
    expect(rowsOf("legal_bodies")).toBe(0);
    expect(rowsOf("charter_grants")).toBe(0);
  });

  test("an order on the October pair has no grant", async () => {
    const app = octoberApp();
    const token = await tokenOf(guardian);
    const id = await ordered(app, token, { companyId: company(guardianAccount) });

    const read = await answerOf(await call(app, "GET", grantPath(id), token));
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ grant: null, revokedAt: null, ended: false });
    expect(Object.keys(read.body)).toEqual(ANSWER_KEYS);
    // Never ended, whatever the server's clock: there is no grant to end.
    const later = octoberApp({ now: () => Date.parse("2099-12-31T23:59:59.000Z") });
    expect(await answerOf(await call(later, "GET", grantPath(id), token))).toMatchObject({
      status: 200,
      body: { grant: null, revokedAt: null, ended: false },
    });

    const res = await answerOf(
      await call(app, "POST", ORDERS, token, { companyId: company(guardianAccount), grant: A }),
    );
    expect(res.status).toBe(400);
    expect(res.body).toEqual(refused("grant_not_taken"));
    expect(rowsOf("legal_bodies")).toBe(1);
    expect(rowsOf("charter_grants")).toBe(0);
  });

  test("another tenant's order has no grant to show", async () => {
    const app = charterApp();
    const id = await ordered(app, await tokenOf(guardian), {
      companyId: company(guardianAccount, { wordingVersion: "2026-11-draft-3" }),
      grant: A,
    });
    const theirs = await tokenOf(stranger);

    const res = await answerOf(await call(app, "GET", grantPath(id), theirs));
    expect(res.status).toBe(404);
    expect(res.body).toEqual(refused("not_found"));
    // An unknown id gets the very same answer.
    const unknown = await answerOf(await call(app, "GET", grantPath("lb_unknown"), theirs));
    expect(unknown).toMatchObject({ status: res.status, body: res.body });
  });

  test("an order with no frozen agreement has no grant to show", async () => {
    // Written through the repository: no door would make it, and its agreement is never frozen.
    const own = s.repo.create({
      tenantId: guardianAccount,
      guardian: guardian.address,
      companyId: company(guardianAccount),
      chainId: CHAIN_ID,
      factory: FACTORY,
      amendmentDelay: 172_800,
    });
    expect(own.oaManifestHash).toBeNull();

    const res = await answerOf(
      await call(charterApp(), "GET", grantPath(own.legalBodyId), await tokenOf(guardian)),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ grant: null, revokedAt: null, ended: false });
  });

  test("an order whose stored agreement does not read back shows no grant", async () => {
    const app = charterApp();
    const token = await tokenOf(guardian);
    const id = await ordered(app, token, {
      companyId: company(guardianAccount, { wordingVersion: "2026-11-draft-3" }),
      grant: A,
    });
    s.docStore.put(agreementDocNames(id).terms, "Terms that were never frozen.\n");

    const res = await answerOf(await call(app, "GET", grantPath(id), token));
    expect(res.status).toBe(500);
    expect(res.body).toEqual(refused("agreement_unreadable"));
  });
});

describe("an order's grant as it stands, after the Guardian narrowed or revoked it", () => {
  /** The Guardian of a legal body created here, whose key this run makes, so its changes are
   *  signed for real. */
  const keyed = privateKeyToAccount(generatePrivateKey());
  /** 2026-12-01T12:00:00Z: when the order of every legal body here is placed. */
  const PLACED_MS = Date.parse("2026-12-01T12:00:00.000Z");
  /** 2026-12-02T00:00:00Z, in unix seconds: when every change here is issued. */
  const AT = Date.parse("2026-12-02T00:00:00.000Z") / 1000;
  const v1 = buildGrant(A, { number: 1, version: 1 });
  const v2 = buildGrant({ ...A, counterparties: "active_legal_body" }, { number: 1, version: 2 });
  /** Grant A with a last day of 31 December 2026: ended from 1 January 2027, 00:00:00 UTC. */
  const ENDING: GrantChoices = { ...A, endsOn: "2026-12-31" };

  /** A legal body of `keyed`, created under the Charter with `grant` (grant A unless told
   *  otherwise), and the Guardian's session. */
  async function created(grant: GrantChoices = A) {
    const { token, accountId } = await signInAs(sessionDepsOf(db), keyed);
    const row = potBody(s, {
      tenant: keyed.address,
      account: accountId,
      grant: structuredClone(grant),
      nowMs: PLACED_MS,
    });
    return { row, token };
  }

  /** The order's grant as the door answers it when the server's clock reads `iso`. */
  const readAt = async (id: string, token: string, iso: string) =>
    answerOf(await call(charterApp({ now: () => Date.parse(iso) }), "GET", grantPath(id), token));

  test("the current version is served as the grant, and the revocation's time as revokedAt", async () => {
    const { row, token } = await created();
    const app = charterApp();
    const read = async () => answerOf(await call(app, "GET", grantPath(row.legalBodyId), token));

    expect(await read()).toMatchObject({
      status: 200,
      body: { grant: toGrantView(v1), revokedAt: null, ended: false },
    });
    await signedChange(s.grantChanges, row, v1, v2, {
      signer: keyed,
      issuedAt: AT,
      changedAt: AT + 1,
    });
    const narrowed = await read();
    expect(narrowed.status).toBe(200);
    expect(narrowed.body).toEqual({ grant: toGrantView(v2), revokedAt: null, ended: false });
    await signedChange(s.grantChanges, row, v2, null, {
      signer: keyed,
      issuedAt: AT,
      changedAt: AT + 2,
    });
    const revoked = await read();
    expect(revoked.status).toBe(200);
    // The grant as it stood when it was revoked, and when.
    expect(revoked.body).toEqual({ grant: toGrantView(v2), revokedAt: AT + 2, ended: false });
  });

  test("a grant with no end is never ended, whatever the server's clock", async () => {
    const { row, token } = await created();

    const res = await readAt(row.legalBodyId, token, "2099-12-31T23:59:59.000Z");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ grant: toGrantView(v1), revokedAt: null, ended: false });
  });

  test("ended is false through the last second of the grant's last day (23:59:59 UTC), and true from the next second", async () => {
    const { row, token } = await created(ENDING);
    const grant = toGrantView(buildGrant(ENDING, { number: 1, version: 1 }));

    for (const [at, ended] of [
      ["2026-12-31T00:00:00.000Z", false],
      ["2026-12-31T23:59:59.000Z", false],
      // The clock is read in whole seconds, as the record and the pot's take tool read it.
      ["2026-12-31T23:59:59.999Z", false],
      ["2027-01-01T00:00:00.000Z", true],
      ["2027-06-01T12:00:00.000Z", true],
    ] as const) {
      const res = await readAt(row.legalBodyId, token, at);
      expect(res.status, at).toBe(200);
      expect(res.body, at).toEqual({ grant, revokedAt: null, ended });
    }
  });

  test("ended reads the current version: a grant with no end, narrowed to a last day, is ended after that day", async () => {
    const { row, token } = await created();
    const v2Ending = buildGrant(ENDING, { number: 1, version: 2 });
    await signedChange(s.grantChanges, row, v1, v2Ending, {
      signer: keyed,
      issuedAt: AT,
      changedAt: AT + 1,
    });

    const res = await readAt(row.legalBodyId, token, "2027-01-01T00:00:00.000Z");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ grant: toGrantView(v2Ending), revokedAt: null, ended: true });
  });

  test("a revoked grant past its last day answers both its revocation's time and ended", async () => {
    const { row, token } = await created(ENDING);
    const v1Ending = buildGrant(ENDING, { number: 1, version: 1 });
    await signedChange(s.grantChanges, row, v1Ending, null, {
      signer: keyed,
      issuedAt: AT,
      changedAt: AT + 2,
    });

    // On its last day the revocation alone: ended is never read from the revocation.
    const lastDay = await readAt(row.legalBodyId, token, "2026-12-31T23:59:59.000Z");
    expect(lastDay.status).toBe(200);
    expect(lastDay.body).toEqual({ grant: toGrantView(v1Ending), revokedAt: AT + 2, ended: false });
    const after = await readAt(row.legalBodyId, token, "2027-01-01T00:00:00.000Z");
    expect(after.status).toBe(200);
    expect(after.body).toEqual({ grant: toGrantView(v1Ending), revokedAt: AT + 2, ended: true });
  });

  test("a change the Guardian did not sign is never served: 500 grant_unreadable, after one error line", async () => {
    const { row, token } = await created();
    // Written through the repository, as no guard of the database reads a signature.
    s.grantChanges.narrow(row.legalBodyId, v2, {
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      guardian: keyed.address,
      signer: { kind: "key", key: keyed.address },
      issuedAt: AT,
      signature: `0x${"ab".repeat(65)}` as Hex,
      signedDigest: H("5"),
      statement: GRANT_CHANGE_STATEMENTS.narrowed,
      changedAt: AT + 1,
    });
    lines = [];

    const res = await answerOf(await call(charterApp(), "GET", grantPath(row.legalBodyId), token));
    expect(res.status).toBe(500);
    expect(res.body).toEqual(refused("grant_unreadable"));
    expect(
      lines
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line))
        .filter((line) => line.opslog === "legal_body_grant_unverifiable"),
    ).toEqual([
      {
        opslog: "legal_body_grant_unverifiable",
        at: expect.any(String),
        level: "error",
        legalBodyId: row.legalBodyId,
        reason: "change_not_signed",
      },
    ]);
  });
});

// ── A draft text ────────────────────────────────────────────────────────────────────────────

describe("a draft text", () => {
  test("a draft Charter is not served by the form or the preview of a production deployment", async () => {
    const token = await tokenOf(guardian);
    const production = charterApp({ environment: "production" });

    const form = await answerOf(await call(production, "GET", FORM, token));
    expect(form.status).toBe(503);
    expect(form.body).toEqual(refused("legal_text_not_approved"));
    const preview = await answerOf(await call(production, "POST", PREVIEW, token, { grant: A }));
    expect(preview.status).toBe(503);
    expect(preview.body).toEqual(refused("legal_text_not_approved"));

    // The same deployment, the agreement's text copied as approved.
    const charter = CHARTER_LEGAL_TEXTS.agreement;
    if (charter.kind !== "charter") throw new Error("the Charter pair holds no Charter");
    const approved: LegalTextSet = {
      ...CHARTER_LEGAL_TEXTS,
      agreement: { ...charter, text: { ...charter.text, status: "approved" } },
    };
    const served = await answerOf(
      await call(charterApp({ environment: "production", texts: approved }), "GET", FORM, token),
    );
    expect(served.status).toBe(200);
    expect(served.body.text.status).toBe("approved");
  });
});

// ── The body limit ──────────────────────────────────────────────────────────────────────────

describe("each JSON door takes a body of at most 8 KiB", () => {
  test("a body over 8 KiB is refused before it is read", async () => {
    const app = charterApp();
    const token = await tokenOf(guardian);
    const companyId = company(guardianAccount);
    /** A grant holding one key of 9,000 characters. */
    const long = { ["k".repeat(9_000)]: true };
    const bodies = [
      { path: ORDERS, body: JSON.stringify({ companyId, grant: long }) },
      { path: PREVIEW, body: JSON.stringify({ grant: long }) },
      // Not JSON at all: a 413, not the reader's 400, since nothing of it was read.
      { path: PREVIEW, body: `{${"k".repeat(9_000)}` },
    ];
    for (const { path, body } of bodies) {
      const res = await answerOf(await call(app, "POST", path, token, body));
      expect(res, path).toMatchObject({ status: 413, body: refused("payload_too_large") });
    }
    expect(rowsOf("legal_bodies")).toBe(0);
    expect(rowsOf("charter_grants")).toBe(0);
    expect(s.docStore.files.size).toBe(0);
  });
});

// ── Who may use the doors ───────────────────────────────────────────────────────────────────

describe("who may use the grant doors", () => {
  /** Each of the three grant doors, with a body where it reads one. */
  const doors = (id: string) =>
    [
      { method: "GET", path: FORM },
      { method: "POST", path: PREVIEW, body: { grant: A } },
      { method: "GET", path: grantPath(id) },
    ] as const;

  test("every door starts with the session and the real human", async () => {
    for (const app of [charterApp(), octoberApp()]) {
      for (const door of doors("lb_any")) {
        const res = await call(
          app,
          door.method,
          door.path,
          undefined,
          "body" in door ? door.body : undefined,
        );
        expect(res.status, `${door.method} ${door.path} without a session`).toBe(401);
      }

      for (const who of [waived, unverified]) {
        const { token, accountId } = await signInAs(sessionDepsOf(db), who);
        // Its order is written through the repository: no door would make it.
        const own = s.repo.create({
          tenantId: accountId,
          guardian: who.address,
          companyId: company(accountId),
          chainId: CHAIN_ID,
          factory: FACTORY,
          amendmentDelay: 172_800,
        });
        const list = await answerOf(await call(app, "GET", ORDERS, token));
        expect(list.status).toBe(403);
        for (const door of doors(own.legalBodyId)) {
          const res = await answerOf(
            await call(app, door.method, door.path, token, "body" in door ? door.body : undefined),
          );
          expect(res.status, `${door.method} ${door.path} for ${who.address}`).toBe(list.status);
          expect(res.body.error.code, `${door.method} ${door.path} for ${who.address}`).toBe(
            list.body.error.code,
          );
        }
      }
    }
  });

  test("no door of the three takes a token", async () => {
    const empty = { take: () => false };
    const app = charterApp({
      doorBudget: empty,
      tenantBucket: () => empty,
      identityBucket: () => empty,
    });
    const token = await tokenOf(guardian);
    // Placed on an app with room in every throttle, then read on the one with none.
    const id = await ordered(charterApp(), token, {
      companyId: company(guardianAccount, { wordingVersion: "2026-11-draft-3" }),
      grant: A,
    });

    for (const door of doors(id)) {
      const res = await answerOf(
        await call(app, door.method, door.path, token, "body" in door ? door.body : undefined),
      );
      expect(res.status, `${door.method} ${door.path}`).toBe(200);
    }
  });
});
