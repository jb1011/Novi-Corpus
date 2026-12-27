/**
 * Where the Guardian lives, at the declared door's two entries (the statement message and the
 * create) and at the order door.
 *
 * Each asks the Guardian's current declaration at step 1c, right after the identity gate and before
 * the wording's draft check and the door checks (`assertGuardianResidenceAtDoor`), where the pair's
 * needs and the switch say so: on production with the Charter pair it asks; with the October pair,
 * or on a test deployment without the switch, it reads nothing. A refused call writes nothing and
 * never asks a screener.
 *
 * Everything that exists stays when the Guardian moves out of the beta's scope: a Guardian with a
 * company, an order and a legal body who then declares another country is refused a new order,
 * while the narrowing and the revocation of the legal body's grant, the adoption of the open order
 * and its link go on. An operator's exception lets the account through at the three for its exact
 * place, and its withdrawal acts as a move out does.
 *
 * The database is real (in memory); the chain is a fake one where a link needs it. Every name,
 * company and filing number is an invention, the PII key a constant test key, every key one of
 * anvil's published test accounts, every place a code and every reason a made-up one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { ApiError } from "../../src/errors";
import type { IdentityDeps } from "../../src/identity/state";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import {
  type CustomerCompanyDeps,
  type CustomerCompanyInput,
  type CustomerStatementInput,
  createCustomerCompany,
  prepareCustomerStatement,
} from "../../src/legalBody/customerCompany";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { LegalTextNotApprovedError } from "../../src/legalBody/texts/index";
import { CHARTER_LEGAL_TEXTS, type LegalTextSet } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { SqliteResidenceRepository } from "../../src/persistence/residenceRepository";
import { withScreening } from "../../src/screening/screen";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { acct, legacyCaller, sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  SANDBOX_TYPED,
  customerCompanyDeps,
  identityOver,
  recordHuman,
  recordIdentity,
  sandboxCustomerCompanyDeps,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  JWT_SECRET,
  type LegalBodyStores,
  answerOf,
  approvedCharterTexts,
  asChainPort,
  call,
  customerCompany,
  fakeLinkChainMembers,
  headFollowing,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  linkFor,
  noChain,
  openLegalBodyStores,
  signedLink,
} from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";
import {
  type DeclaredPlace,
  decideResidence,
  declareResidence,
  recordException,
  unreadResidences,
} from "../helpers/residenceFixtures";
import { clearScreening } from "../helpers/screeningFixtures";

/** anvil's published account #2: the Guardian, a verified human. A test key, never a real wallet. */
const guardian = ANVIL_ACCOUNT_2;
const NULLIFIER = "3001";
/** The nullifier of the human record of the account a case through the API signs in to: one
 *  human, one account, so not the legacy id's. */
const SIGNED_IN_NULLIFIER = "3011";
const DAY_MS = 24 * 60 * 60 * 1000;

const TX: DeclaredPlace = { country: "USA", region: "TX" };
const NC: DeclaredPlace = { country: "USA", region: "NC" };
const GBR: DeclaredPlace = { country: "GBR" };
const ESP: DeclaredPlace = { country: "ESP" };

/** The Charter pair's declaration, approved: a production deployment serves it once it may. */
const APPROVED_CHARTER_DECLARATION = {
  ...CHARTER_LEGAL_TEXTS.declaration,
  status: "approved" as const,
};

/** A declaration as a production client sends it now: no declarant name, the title typed. */
const DECLARED: CustomerStatementInput = {
  declarantTitle: "Managing Member",
  companyName: "Example Holdings LLC",
  filingNumber: "TEST-0001",
};
/** A declaration as a test deployment's caller sends it, under a test number of its own. */
const SANDBOX_DECLARED: CustomerStatementInput = { ...SANDBOX_TYPED, filingNumber: "TEST-9001" };
/** The same with a signature of the accepted shape, issued now, that is nobody's signature of
 *  it: a refused create never reaches its check, and one that does is refused there. */
const SIGNED: CustomerCompanyInput = {
  ...DECLARED,
  issuedAt: String(Math.floor(Date.now() / 1000)),
  signature: `0x${"11".repeat(65)}` as Hex,
};
/** The create's answer to that signature. */
const SIGNATURE_REFUSED = {
  code: "statement_not_valid",
  status: 400,
  message: "the signature is not the guardian's over this statement",
};

let s: LegalBodyStores;
let identityRepo: SqliteIdentityRepository;
let identity: IdentityDeps;
let residences: SqliteResidenceRepository;
/** The doors' clock, in milliseconds: the real time, as a draft's `createdAt` is stamped. */
let nowMs: number;
/** The residence clock: each declaration and decision a minute after the one before. */
let clock: number;
/** The Guardian's account and its human record's nullifier, which the fixtures below write under:
 *  the legacy id and NULLIFIER, unless a case through the API signed in first (`signIn`). */
let me: { account: AccountId; nullifier: string };

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  identityRepo = new SqliteIdentityRepository(db);
  nowMs = Date.now();
  identity = identityOver(identityRepo, () => nowMs);
  residences = new SqliteResidenceRepository(db);
  clock = nowMs - DAY_MS;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  me = { account: acct(guardian.address), nullifier: NULLIFIER };
  recordHuman(s.store, me.account, me.nullifier, nowMs - DAY_MS);
});

/** The Guardian signs in, as a case through the API does first: the fixtures then write under
 *  the account it got, with a human record of its own. */
async function signIn(): Promise<void> {
  const { accountId } = await signInAs(sessionDepsOf(s.db), guardian);
  me = { account: accountId, nullifier: SIGNED_IN_NULLIFIER };
  recordHuman(s.store, me.account, me.nullifier, nowMs - DAY_MS);
}
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

/** A verified Guardian: a passed identity record due for renewal in three years. */
const verified = (): void => {
  recordIdentity(identityRepo, me.account, {
    at: nowMs - 30 * DAY_MS,
    expiresAt: nowMs + 3 * 365 * DAY_MS,
    nullifier: me.nullifier,
  });
};

/** The Guardian declares `place`, on production unless told otherwise. */
function declare(place: DeclaredPlace, environment: "sandbox" | "production" = "production") {
  clock += 60_000;
  return declareResidence(residences, me.account, place, {
    nullifier: me.nullifier,
    at: clock,
    environment,
  });
}

/** An operator's decision on the Guardian's latest declaration. */
function decide(decision: "accepted" | "refused") {
  clock += 60_000;
  return decideResidence(residences, me.account, decision, clock);
}

/** The declared doors of a production deployment that serves the Charter pair (its declaration a
 *  draft, as built), the identity record and the record of declarations wired. */
function declaredDoors(over: Partial<CustomerCompanyDeps> = {}): CustomerCompanyDeps {
  return customerCompanyDeps(s, () => nowMs, {
    identity,
    text: CHARTER_LEGAL_TEXTS.declaration,
    productionNeeds: CHARTER_LEGAL_TEXTS.productionNeeds,
    guardianScope: { residences, onSandbox: false },
    ...over,
  });
}

/** The order doors of a production deployment that serves the Charter pair (its agreement a
 *  draft, as built), the identity record and the record of declarations wired; the chain is
 *  never called. */
function orderDoors(over: Partial<LegalBodyOrderDeps> = {}): LegalBodyOrderDeps {
  return legalBodyOrderDeps(s, {
    chain: noChain,
    environment: "production",
    identity,
    texts: CHARTER_LEGAL_TEXTS,
    guardianScope: { residences, onSandbox: false },
    now: () => nowMs,
    ...over,
  });
}

let filings = 0;
/** A checked company of the Guardian's own, declared under the Charter pair's declaration. */
const company = (): string =>
  customerCompany(s, me.account, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    humanNullifier: me.nullifier,
    wordingVersion: CHARTER_LEGAL_TEXTS.declaration.version,
  });

/** The order the Guardian asks for on `companyId`: grant A, as the Charter requires. */
const orderOn = (companyId: string) => ({ companyId, grant: structuredClone(A) });

/** The refusal of `code`, with its status and its fixed sentence. */
const refusalOf = (code: string, status: number) => ({
  code,
  status,
  message: LEGAL_BODY_SENTENCES[code],
});

/** A refusal as a door's route answers it: its code, status and message. The declared door's
 *  check of the wording throws its own error, which its routes answer 503 legal_text_not_approved
 *  with the fixed sentence. */
function answered(err: unknown): unknown {
  if (err instanceof ApiError) return { code: err.code, status: err.status, message: err.message };
  if (err instanceof LegalTextNotApprovedError) return refusalOf("legal_text_not_approved", 503);
  throw err;
}

/** What a call threw, answered as its route answers it; `passed` when it returned. */
function outcome(run: () => unknown): unknown {
  try {
    run();
    return "passed";
  } catch (err) {
    return answered(err);
  }
}
async function outcomeOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return "passed";
  } catch (err) {
    return answered(err);
  }
}
const NOT_DECLARED = refusalOf("residence_not_declared", 409);
const NOT_SERVED = refusalOf("residence_not_served", 403);
const UNDER_REVIEW = refusalOf("residence_under_review", 409);
const DRAFT = refusalOf("legal_text_not_approved", 503);

const countRows = (table: string): number =>
  (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Nothing of a company or an order was written beyond `companies` companies. */
function nothingWritten(companies = 0): void {
  expect(countRows("companies")).toBe(companies);
  expect(countRows("company_declarations")).toBe(companies);
  expect(countRows("legal_bodies")).toBe(0);
  expect(countRows("legal_body_events")).toBe(0);
  expect(s.docStore.files.size).toBe(0);
}

/** The door checks, every answer clear, each screener a spy. */
function spiedScreening() {
  const checks = clearScreening(s.db, () => nowMs);
  const { names, wallets } = checks;
  if (!names || !wallets) throw new Error("clearScreening builds both screeners");
  const screenName = vi.fn(names.screenName);
  const screenWallet = vi.fn(wallets.screenWallet);
  const screening: ScreeningDeps = {
    ...checks,
    names: { ...names, screenName },
    wallets: { ...wallets, screenWallet },
  };
  return { screening, screenName, screenWallet };
}

/** The three entries on production deps, each answered as its route answers it, run as the route
 *  runs it: through the door checks' two passes (`withScreening`). The statement, the create, the
 *  order. */
async function atTheThreeEntries(
  declared: CustomerCompanyDeps,
  orders: LegalBodyOrderDeps,
  companyId: string,
): Promise<Record<string, unknown>> {
  const tenant = guardian.address;
  return {
    statement: await outcomeOf(() =>
      withScreening(declared.screening, tenant, () =>
        prepareCustomerStatement(declared, legacyCaller(tenant), DECLARED),
      ),
    ),
    create: await outcomeOf(() =>
      withScreening(declared.screening, tenant, () =>
        createCustomerCompany(declared, legacyCaller(tenant), SIGNED),
      ),
    ),
    order: await outcomeOf(() =>
      withScreening(orders.screening, tenant, () =>
        createOrder(orders, legacyCaller(tenant), orderOn(companyId)),
      ),
    ),
  };
}

// ── production, the Charter pair ─────────────────────────────────────────────────────────────

describe("the declared door's two entries and the order door on production, on the Charter pair", () => {
  test("a verified Guardian with no declaration: 409 residence_not_declared at the three, nothing written", async () => {
    verified();
    const companyId = company();
    expect(await atTheThreeEntries(declaredDoors(), orderDoors(), companyId)).toEqual({
      statement: NOT_DECLARED,
      create: NOT_DECLARED,
      order: NOT_DECLARED,
    });
    nothingWritten(1);
  });

  test("declared NC: 403 residence_not_served at the three, nothing written", async () => {
    verified();
    declare(NC);
    const companyId = company();
    expect(await atTheThreeEntries(declaredDoors(), orderDoors(), companyId)).toEqual({
      statement: NOT_SERVED,
      create: NOT_SERVED,
      order: NOT_SERVED,
    });
    nothingWritten(1);
  });

  test("declared NC then TX: residence_under_review until an operator accepts, then the next check; residence_not_served once refused", async () => {
    verified();
    const companyId = company();
    declare(NC);
    declare(TX);
    const held = await atTheThreeEntries(declaredDoors(), orderDoors(), companyId);
    expect(held).toEqual({ statement: UNDER_REVIEW, create: UNDER_REVIEW, order: UNDER_REVIEW });

    decide("accepted");
    expect(await atTheThreeEntries(declaredDoors(), orderDoors(), companyId)).toEqual({
      statement: DRAFT,
      create: DRAFT,
      order: DRAFT,
    });

    declare(NC);
    declare(TX);
    decide("refused");
    expect(await atTheThreeEntries(declaredDoors(), orderDoors(), companyId)).toEqual({
      statement: NOT_SERVED,
      create: NOT_SERVED,
      order: NOT_SERVED,
    });
    nothingWritten(1);
  });

  test("declared TX, or GBR: the three go on to the next check, the drafts' 503; with the texts approved the statement is served and the order placed", async () => {
    verified();
    const companyId = company();
    for (const place of [TX, GBR]) {
      declare(place);
      expect(await atTheThreeEntries(declaredDoors(), orderDoors(), companyId)).toEqual({
        statement: DRAFT,
        create: DRAFT,
        order: DRAFT,
      });
    }
    nothingWritten(1);

    // The texts approved: the statement is served and the order placed, the door checks asking
    // the screeners on the way.
    const { screening, screenName, screenWallet } = spiedScreening();
    const statement = await withScreening(screening, guardian.address, () =>
      prepareCustomerStatement(
        declaredDoors({ text: APPROVED_CHARTER_DECLARATION, screening }),
        legacyCaller(guardian.address),
        DECLARED,
      ),
    );
    expect(statement.fields.companyName).toBe(DECLARED.companyName);
    const view = await withScreening(screening, guardian.address, () =>
      createOrder(
        orderDoors({ texts: approvedCharterTexts(), screening }),
        legacyCaller(guardian.address),
        orderOn(companyId),
      ),
    );
    expect(view.state).toBe("draft");
    expect(screenName).toHaveBeenCalled();
    expect(screenWallet).toHaveBeenCalled();
  });

  test("the order of the gates: not verified is answered before not declared, and not declared before the drafts' 503 and before the door checks, whose screeners are never asked", async () => {
    const companyId = company();
    // A real human with no identity record and no declaration: the identity gate answers.
    const notVerified = await atTheThreeEntries(declaredDoors(), orderDoors(), companyId);
    for (const entry of Object.values(notVerified))
      expect(entry).toMatchObject({ code: "guardian_identity_not_verified", status: 403 });

    // Verified, with the door checks holding no verdict yet: the drafts as built, then the texts
    // approved.
    verified();
    const { screening, screenName, screenWallet } = spiedScreening();
    for (const [declared, orders] of [
      [declaredDoors({ screening }), orderDoors({ screening })],
      [
        declaredDoors({ text: APPROVED_CHARTER_DECLARATION, screening }),
        orderDoors({ texts: approvedCharterTexts(), screening }),
      ],
    ] as const)
      expect(await atTheThreeEntries(declared, orders, companyId)).toEqual({
        statement: NOT_DECLARED,
        create: NOT_DECLARED,
        order: NOT_DECLARED,
      });
    expect(screenName).not.toHaveBeenCalled();
    expect(screenWallet).not.toHaveBeenCalled();
    nothingWritten(1);
  });
});

// ── an operator's exception ──────────────────────────────────────────────────────────────────

describe("an operator's exception for a named account, on production, on the Charter pair", () => {
  test("declared ESP: 403 residence_not_served at the three; let through for ESP, the three go on to the next check, the drafts' 503; nothing written", async () => {
    verified();
    const companyId = company();
    declare(ESP);
    expect(await atTheThreeEntries(declaredDoors(), orderDoors(), companyId)).toEqual({
      statement: NOT_SERVED,
      create: NOT_SERVED,
      order: NOT_SERVED,
    });

    recordException(residences, guardian.address, ESP);
    expect(await atTheThreeEntries(declaredDoors(), orderDoors(), companyId)).toEqual({
      statement: DRAFT,
      create: DRAFT,
      order: DRAFT,
    });
    nothingWritten(1);
  });
});

// ── where nothing is asked ───────────────────────────────────────────────────────────────────

describe("where the door asks nothing, the record of declarations is never read", () => {
  test("production deps on the October pair: the three go on as before, with a record that throws on any read", async () => {
    verified();
    const companyId = customerCompany(s, guardian.address, { humanNullifier: NULLIFIER });
    const unread = { residences: unreadResidences(), onSandbox: false };
    const october: LegalTextSet = legalTextsWithStatus({ agreement: "draft" });
    expect(
      await atTheThreeEntries(
        customerCompanyDeps(s, () => nowMs, { identity, guardianScope: unread }),
        orderDoors({ texts: october, guardianScope: unread }),
        companyId,
      ),
    ).toEqual({
      statement: "passed",
      // The signature is no one's: the create goes on to its check of the signature.
      create: SIGNATURE_REFUSED,
      order: DRAFT,
    });
  });

  test("a test deployment without the switch, on the Charter pair: the statement is served and the order placed", () => {
    const unread = { residences: unreadResidences(), onSandbox: false };
    const declared = sandboxCustomerCompanyDeps(s, () => nowMs, {
      productionNeeds: CHARTER_LEGAL_TEXTS.productionNeeds,
      guardianScope: unread,
    });
    expect(
      outcome(() =>
        prepareCustomerStatement(declared, legacyCaller(guardian.address), SANDBOX_DECLARED),
      ),
    ).toBe("passed");
    const orders = legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      guardianScope: unread,
      now: () => nowMs,
    });
    expect(
      outcome(() => createOrder(orders, legacyCaller(guardian.address), orderOn(company()))),
    ).toBe("passed");
  });
});

describe("a test deployment with LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX", () => {
  test("the statement and the order ask the declaration written there, while the identity gate stays skipped", () => {
    const scope = { residences, onSandbox: true };
    const declared = sandboxCustomerCompanyDeps(s, () => nowMs, {
      text: CHARTER_LEGAL_TEXTS.declaration,
      productionNeeds: CHARTER_LEGAL_TEXTS.productionNeeds,
      guardianScope: scope,
    });
    const orders = legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      guardianScope: scope,
      now: () => nowMs,
    });
    const companyId = company();
    const both = () => ({
      statement: outcome(() =>
        prepareCustomerStatement(declared, legacyCaller(guardian.address), SANDBOX_DECLARED),
      ),
      order: outcome(() => createOrder(orders, legacyCaller(guardian.address), orderOn(companyId))),
    });
    // No identity record anywhere: a sandbox never reads one.
    expect(both()).toEqual({ statement: NOT_DECLARED, order: NOT_DECLARED });
    declare(TX, "production");
    expect(both()).toEqual({ statement: NOT_DECLARED, order: NOT_DECLARED });
    declare(TX, "sandbox");
    expect(both()).toEqual({ statement: "passed", order: "passed" });
  });
});

// ── a wiring fault ───────────────────────────────────────────────────────────────────────────

describe("a door that asks and holds no record of declarations", () => {
  test("is a wiring fault: the three throw rather than let anyone through, and write nothing", async () => {
    verified();
    declare(TX);
    const companyId = company();
    const declared = declaredDoors({ guardianScope: undefined });
    const orders = orderDoors({ guardianScope: undefined });
    const fault = /holds no record of the declarations/;
    expect(() =>
      prepareCustomerStatement(declared, legacyCaller(guardian.address), DECLARED),
    ).toThrow(fault);
    await expect(
      createCustomerCompany(declared, legacyCaller(guardian.address), SIGNED),
    ).rejects.toThrow(fault);
    expect(() => createOrder(orders, legacyCaller(guardian.address), orderOn(companyId))).toThrow(
      fault,
    );
    nothingWritten(1);
  });
});

// ── what stays when the Guardian moves ───────────────────────────────────────────────────────

describe("a Guardian with a company, an order and a legal body who then declares ESP", () => {
  beforeEach(async () => {
    await signIn();
  });
  /** The API over this test's database, its order doors those of a test deployment on the Charter
   *  pair with LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX, on this test's clock, with a fake chain on
   *  which a link is valid, its head five seconds after the clock, so the adoption it dates comes
   *  after the order placed in the test and within what the adoption door takes. */
  function makeApp() {
    const chain = fakeLinkChainMembers();
    chain.head.mockImplementation(headFollowing(() => nowMs, 5));
    const requests = new SqliteFormationRepository(s.db);
    const deps: Partial<ApiDeps> = {
      webOrigin: "*",
      jwtSecret: JWT_SECRET,
      ...sessionDepsOf(s.db),
      chainId: legalBodyOrderDeps(s).deployment.chainId,
      repo: new SqliteEntityRepository(s.db),
      companies: s.companies,
      docStore: s.docStore,
      formationSteps: (id: string) => requests.stepsOf(id),
      customerFacts: {
        declarations: s.declarations,
        checks: s.checks,
        hasLinkedLegalBody: (companyId) => s.repo.hasLinkedForCompany(companyId),
      },
      legalBodyOrders: legalBodyOrderDeps(s, {
        texts: CHARTER_LEGAL_TEXTS,
        guardianScope: { residences, onSandbox: true },
        chain: asChainPort(chain),
        world: worldFor(s.store),
        now: () => nowMs,
      }),
      apiKeys: new SqliteApiKeyStore(s.db),
      passkeys: new SqlitePasskeyStore(s.db),
      jobs: new SqliteJobRepository(s.db),
      runner: {} as never,
      platformManagerAddress: "0x000000000000000000000000000000000000000A",
      walletProviderDefault: "turnkey",
      circleCustodyAvailable: false,
      fullProductAvailable: true,
      turnkeyCustodyAvailable: true,
    };
    return buildApiApp(deps as ApiDeps);
  }

  const ORDERS = "/legal-body-orders";
  /** A session of `who`, signed in as the API signs a wallet in. */
  const tokenOf = async (who: { address: Address }) =>
    (await signInAs(sessionDepsOf(s.db), who)).token;
  const post = async (app: ReturnType<typeof makeApp>, path: string, body?: object) =>
    answerOf(await call(app, "POST", path, await tokenOf(guardian), body));
  const signed = async (typedData: unknown): Promise<Hex> =>
    (await guardian.signTypedData(
      typedData as Parameters<typeof guardian.signTypedData>[0],
    )) as Hex;

  test("a new order is refused, and the narrowing, the revocation, the adoption of the open order and its link still pass", async () => {
    const app = makeApp();
    declare(TX, "sandbox");
    // The company, the open order on it (placed while the Guardian lived in Texas), and a legal body
    // created on the Charter with grant A.
    const placed = await post(app, ORDERS, orderOn(company()));
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const open = placed.body.id as string;
    const body = potBody(s, {
      tenant: guardian.address,
      account: me.account,
      grant: structuredClone(A),
      nowMs,
    });
    const another = company();

    declare(ESP, "sandbox");
    const before = countRows("legal_bodies");
    const refused = await post(app, ORDERS, orderOn(another));
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      error: { code: "residence_not_served", message: LEGAL_BODY_SENTENCES.residence_not_served },
    });
    expect(countRows("legal_bodies")).toBe(before);

    // The narrowing of the legal body's grant: only counterparties with an active legal body.
    const narrowing = await post(app, `${ORDERS}/${body.legalBodyId}/grant/narrowing-message`, {
      grant: { ...A, counterparties: "active_legal_body" },
    });
    expect(narrowing.status, JSON.stringify(narrowing.body)).toBe(200);
    const narrowed = await post(app, `${ORDERS}/${body.legalBodyId}/grant/narrowing`, {
      grant: { ...A, counterparties: "active_legal_body" },
      issuedAt: narrowing.body.issuedAt,
      signature: await signed(narrowing.body.typedData),
    });
    expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);

    // Its revocation.
    const revocation = await post(app, `${ORDERS}/${body.legalBodyId}/grant/revocation-message`);
    expect(revocation.status, JSON.stringify(revocation.body)).toBe(200);
    const revoked = await post(app, `${ORDERS}/${body.legalBodyId}/grant/revocation`, {
      issuedAt: revocation.body.issuedAt,
      signature: await signed(revocation.body.typedData),
    });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);

    // The adoption of the open order for agent 42, the screen posting back the version of the
    // Guardian's notice the agreement's answer carried: with the switch, this test deployment shows
    // the notice.
    const agreement = await answerOf(
      await call(app, "GET", `${ORDERS}/${open}/agreement`, await tokenOf(guardian)),
    );
    expect(agreement.status, JSON.stringify(agreement.body)).toBe(200);
    const shown = { agentId: "42", guardianNoticeVersion: agreement.body.guardianNotice.version };
    const adoption = await post(app, `${ORDERS}/${open}/adoption-message`, shown);
    expect(adoption.status, JSON.stringify(adoption.body)).toBe(200);
    const adopted = await post(app, `${ORDERS}/${open}/adoption`, {
      issuedAt: adoption.body.issuedAt,
      signature: await signed(adoption.body.typedData),
      ...shown,
    });
    expect(adopted.status, JSON.stringify(adopted.body)).toBe(200);

    // Its link.
    const served = await post(app, `${ORDERS}/${open}/link-message`, { agentId: "42" });
    expect(served.status, JSON.stringify(served.body)).toBe(200);
    const row = s.repo.findById(open);
    if (row === undefined) throw new Error("the open order is not stored");
    const link = await signedLink(linkFor(row, { deadline: BigInt(served.body.deadline) }));
    const linked = await post(app, `${ORDERS}/${open}/link`, link);
    expect(linked.status, JSON.stringify(linked.body)).toBe(202);
    expect(s.repo.findById(open)?.bindingState).toBe("reserved");

    // And the declaration stands as written: nothing above wrote a row of it.
    expect(residences.declarations(me.account).map((d) => d.country)).toEqual(["USA", "ESP"]);
  });

  test("let through for ESP by an operator's exception, then withdrawn: a new order is refused, and the narrowing, the adoption of the open order and its link still pass", async () => {
    const app = makeApp();
    // A test deployment with the switch: the declaration and the exception are its environment's.
    declare(ESP, "sandbox");
    recordException(residences, me.account, ESP, "granted", { environment: "sandbox" });
    // The order placed under the exception, and a legal body created on the Charter with grant A.
    const placed = await post(app, ORDERS, orderOn(company()));
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const open = placed.body.id as string;
    const body = potBody(s, {
      tenant: guardian.address,
      account: me.account,
      grant: structuredClone(A),
      nowMs,
    });
    const another = company();

    recordException(residences, me.account, ESP, "withdrawn", { environment: "sandbox" });
    const before = countRows("legal_bodies");
    const refused = await post(app, ORDERS, orderOn(another));
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      error: { code: "residence_not_served", message: LEGAL_BODY_SENTENCES.residence_not_served },
    });
    expect(countRows("legal_bodies")).toBe(before);

    // The narrowing of the legal body's grant: only counterparties with an active legal body.
    const narrowing = await post(app, `${ORDERS}/${body.legalBodyId}/grant/narrowing-message`, {
      grant: { ...A, counterparties: "active_legal_body" },
    });
    expect(narrowing.status, JSON.stringify(narrowing.body)).toBe(200);
    const narrowed = await post(app, `${ORDERS}/${body.legalBodyId}/grant/narrowing`, {
      grant: { ...A, counterparties: "active_legal_body" },
      issuedAt: narrowing.body.issuedAt,
      signature: await signed(narrowing.body.typedData),
    });
    expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);

    // The adoption of the open order for agent 42, the screen posting back the version of the
    // Guardian's notice the agreement's answer carried.
    const agreement = await answerOf(
      await call(app, "GET", `${ORDERS}/${open}/agreement`, await tokenOf(guardian)),
    );
    expect(agreement.status, JSON.stringify(agreement.body)).toBe(200);
    const shown = { agentId: "42", guardianNoticeVersion: agreement.body.guardianNotice.version };
    const adoption = await post(app, `${ORDERS}/${open}/adoption-message`, shown);
    expect(adoption.status, JSON.stringify(adoption.body)).toBe(200);
    const adopted = await post(app, `${ORDERS}/${open}/adoption`, {
      issuedAt: adoption.body.issuedAt,
      signature: await signed(adoption.body.typedData),
      ...shown,
    });
    expect(adopted.status, JSON.stringify(adopted.body)).toBe(200);

    // Its link.
    const served = await post(app, `${ORDERS}/${open}/link-message`, { agentId: "42" });
    expect(served.status, JSON.stringify(served.body)).toBe(200);
    const row = s.repo.findById(open);
    if (row === undefined) throw new Error("the open order is not stored");
    const link = await signedLink(linkFor(row, { deadline: BigInt(served.body.deadline) }));
    const linked = await post(app, `${ORDERS}/${open}/link`, link);
    expect(linked.status, JSON.stringify(linked.body)).toBe(202);
    expect(s.repo.findById(open)?.bindingState).toBe("reserved");

    // The record stands as written: the declaration, the grant and its withdrawal.
    expect(residences.declarations(me.account).map((d) => d.country)).toEqual(["ESP"]);
    expect(residences.exceptions(me.account).map((e) => e.act)).toEqual(["granted", "withdrawn"]);
  });
});

// ── the composition root ─────────────────────────────────────────────────────────────────────

/**
 * The composition root boots against a chain and has no injectable seam, so this reads the file,
 * as the other composition guards do.
 */
test("main.ts hands every door that creates a company or an order the record and the switch the identity check reads, and the declared door the pair's needs", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  const block = (start: string): string => {
    const at = main.indexOf(start);
    expect(at, start).toBeGreaterThan(-1);
    return main.slice(at, main.indexOf(": undefined;", at));
  };
  const scopeAt = main.indexOf("const identityGuardianScope: IdentityGuardianScopeDeps = {");
  expect(scopeAt).toBeGreaterThan(-1);
  for (const start of [
    "const companyDeps = formationDeployment",
    "const legalBodyOrders =",
    "const customerCompanies =",
  ]) {
    expect(block(start), start).toContain("guardianScope: identityGuardianScope,");
    expect(main.indexOf(start)).toBeGreaterThan(scopeAt);
  }
  expect(block("const companyDeps = formationDeployment")).toContain("legalTexts,");
  expect(block("const legalBodyOrders =")).toContain("texts: legalTexts,");
  expect(block("const customerCompanies =")).toContain(
    "productionNeeds: legalTexts.productionNeeds,",
  );
  expect(main.match(/guardianScope: identityGuardianScope,/g)).toHaveLength(3);
});
