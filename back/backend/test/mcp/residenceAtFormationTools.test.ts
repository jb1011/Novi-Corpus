/**
 * Where the Guardian lives, on the surfaces of the formed door and its party doors: REST and the
 * agent tools answer the same code and the same fixed sentence.
 *
 * On a production deployment serving the Charter pair, `POST /formation-party` and the
 * `create_formation_party` tool, `PATCH /companies/:companyId/party` and the `update_company_party`
 * tool, and `POST /companies` for a legal body each refuse a Guardian without a current
 * declaration in scope with the gate's code and sentence (REST: `{ error: { code, message } }`; a
 * tool: the code and the sentence as one JSON object), and write nothing. The `create_company`
 * tool creates companies for agents only and refuses `for` before anything else, so it never
 * reaches the formed door's gate: its answer is its own, declaration or none. Where the deployment
 * charges, the `submit_company_payment` and `requote_company_payment` tools answer the gate's
 * sentence for a formed company whose Guardian has since declared a place out of scope.
 *
 * The `create_formation_party` and `update_company_party` tools write the party doors' line once
 * the party is written: none for an address in the declared place, the warning for another served
 * place, the CRITICAL line for a place not served, ids only, and the answer is the handle.
 *
 * Every tenant, name and id here is an invention, the PII key a constant test key, every place a
 * code.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { SqliteNonceStore } from "../../src/auth/nonceStore";
import { DEFAULT_INDUSTRY, companyNameOptions } from "../../src/formation/intake";
import { FORMATION_PRODUCT, insertQuote } from "../../src/formation/payment";
import { parsePiiKey } from "../../src/formation/pii";
import { guardianFactsOf } from "../../src/founder/wiring";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { SqliteResidenceRepository } from "../../src/persistence/residenceRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  NAMES_OF_RECORD,
  identityOver,
  recordHuman,
  recordIdentity,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { fakeChain, paymentCfg } from "../helpers/formationPayment";
import {
  type DeclaredPlace,
  decideResidence,
  declareResidence,
} from "../helpers/residenceFixtures";
import { startMcpTestClient } from "./helpers";

const TENANT = getAddress("0x00000000000000000000000000000000000000f1");
const NULLIFIER = "5001";
const DAY_MS = 24 * 60 * 60 * 1000;
const JWT_SECRET = "s";
const RING = { current: parsePiiKey(Buffer.alloc(32, 4).toString("base64"), "FORMATION_PII_KEY") };
const NAMES = ["Example Works", "Example Labs", "Example Studio"];

const NC: DeclaredPlace = { country: "USA", region: "NC" };
const TX: DeclaredPlace = { country: "USA", region: "TX" };

/** A party as a production caller sends it: everything but the names. */
const PARTY = {
  email: "person@example.com",
  phone: "+12125550100",
  address: {
    line1: "1 Example Way",
    city: "Cheyenne",
    region: "WY",
    postalCode: "82001",
    country: "USA",
  },
};
const EDIT = { ...PARTY, email: "other@example.com" };

let db: Database.Database;
let parties: SqliteFormationPartyRepository;
let companies: SqliteCompanyRepository;
let apiKeys: SqliteApiKeyStore;
let store: SqliteWorldStore;
let identityRepo: SqliteIdentityRepository;
let residences: SqliteResidenceRepository;
let payments: SqliteFormationPaymentRepository;
let clock: number;
/** The account the Guardian's wallet signed in to: its records and rows are under it. */
let account: AccountId;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  account = (await signInAs(sessionDepsOf(db), { address: TENANT }, JWT_SECRET)).accountId;
  parties = new SqliteFormationPartyRepository(db);
  companies = new SqliteCompanyRepository(db);
  apiKeys = new SqliteApiKeyStore(db);
  store = new SqliteWorldStore(db);
  identityRepo = new SqliteIdentityRepository(db);
  residences = new SqliteResidenceRepository(db);
  payments = new SqliteFormationPaymentRepository(db);
  clock = Date.now() - DAY_MS;
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** The API of a production deployment serving the Charter pair, with formation on: World, the
 *  identity record and the record of declarations wired, the switch off. With `charging`, the
 *  deployment takes formation payments, over a fake chain. */
function buildTestApp({ charging = false }: { charging?: boolean } = {}) {
  const requests = new SqliteFormationRepository(db);
  const pin = { provider: "doola", environment: "production" } as const;
  const payment = charging ? paymentCfg(payments) : undefined;
  const companyDeps = {
    companies,
    parties,
    requests,
    pin,
    guardianFacts: guardianFactsOf(db),
    legalBodyEnvironment: "production" as const,
    sandboxSyntheticPii: false,
    maxPerTenant: 3,
    dailyCeiling: 10,
    pii: RING,
    world: worldFor(store),
    identity: identityOver(identityRepo, () => Date.now()),
    legalTexts: CHARTER_LEGAL_TEXTS,
    guardianScope: { residences, onSandbox: false },
    payment,
  };
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    nonceStore: new SqliteNonceStore(db),
    siweDomain: "wizard.local",
    chainId: 5042002,
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    jwtTtlSec: 3600,
    repo: new SqliteEntityRepository(db),
    passkeyRpId: "wizard.local",
    apiKeys,
    passkeys: new SqlitePasskeyStore(db),
    jobs: new SqliteJobRepository(db),
    platformManagerAddress: "0x000000000000000000000000000000000000000E",
    walletProviderDefault: "turnkey",
    circleCustodyAvailable: true,
    turnkeyCustodyAvailable: true,
    fullProductAvailable: true,
    formation: {
      environment: "production",
      required: true,
      sandboxSyntheticPii: false,
      maxPerTenant: 3,
      dailyCeiling: 10,
      maxAgentsPerCompany: 10,
      parties,
      requests,
      companies,
      pin,
      companyDeps,
      feeUsdc: 399,
      payment,
      paymentExecutor: charging ? fakeChain().executor : undefined,
    },
    companies,
  };
  return buildApiApp(deps as ApiDeps);
}
type App = ReturnType<typeof buildTestApp>;

/** The Guardian is a real human with a passed identity record. */
function verified(): void {
  recordHuman(store, account, NULLIFIER, Date.now() - DAY_MS);
  recordIdentity(identityRepo, account, {
    at: Date.now() - 30 * DAY_MS,
    expiresAt: Date.now() + 3 * 365 * DAY_MS,
    nullifier: NULLIFIER,
  });
}

/** The Guardian declares `place` on production. */
function declare(place: DeclaredPlace): void {
  clock += 60_000;
  declareResidence(residences, account, place, { nullifier: NULLIFIER, at: clock });
}

/** A legal-body company of the tenant, its party bound and named from the record. */
function formedCompany(): { companyId: string; partyId: string } {
  const partyId = parties.create({
    tenantId: account,
    legalFirstName: NAMES_OF_RECORD.first,
    legalLastName: NAMES_OF_RECORD.last,
    email: PARTY.email,
    phone: PARTY.phone,
    line1: PARTY.address.line1,
    line2: null,
    city: PARTY.address.city,
    region: PARTY.address.region,
    postalCode: PARTY.address.postalCode,
    country: PARTY.address.country,
    synthetic: false,
  });
  const companyId = companies.create({
    tenantId: account,
    status: "ready",
    provider: "doola",
    environment: "production",
    synthetic: false,
    nameOptions: companyNameOptions(...NAMES),
    businessPurpose: "Operating software agents.",
    industryLabel: DEFAULT_INDUSTRY,
    intakeSynthesized: false,
    purposeKind: "legal_body",
  });
  expect(parties.bindToCompany(partyId, companyId, account)).toBe(true);
  return { companyId, partyId };
}

/** A party of the tenant, unbound, as the formed door takes one. */
function unboundParty(): string {
  return parties.create({
    tenantId: account,
    legalFirstName: NAMES_OF_RECORD.first,
    legalLastName: NAMES_OF_RECORD.last,
    email: PARTY.email,
    phone: PARTY.phone,
    line1: PARTY.address.line1,
    line2: null,
    city: PARTY.address.city,
    region: PARTY.address.region,
    postalCode: PARTY.address.postalCode,
    country: PARTY.address.country,
    synthetic: false,
  });
}

async function rest(app: App, method: "POST" | "PATCH", path: string, body: object) {
  const { token } = await signInAs(sessionDepsOf(db), { address: TENANT }, JWT_SECRET);
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const textOf = (res: unknown) => (res as { content: { text: string }[] }).content[0]?.text ?? "";
const isError = (res: unknown) => (res as { isError?: boolean }).isError === true;
const partyRows = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM formation_parties").get() as { n: number }).n;

async function tool(app: App, name: string, args: Record<string, unknown>) {
  const { key } = apiKeys.mint({ accountId: account, wallet: TENANT }, { capability: "provision" });
  const { client, close } = await startMcpTestClient(app, key);
  try {
    return await client.callTool({ name, arguments: args });
  } finally {
    await close();
  }
}

/** The gate's refusal, its code and its fixed sentence. */
const refusalOf = (code: string) => ({ code, message: LEGAL_BODY_SENTENCES[code] });

describe("the intake of a party", () => {
  test("REST and create_formation_party answer residence_not_declared, then residence_not_served, with the same sentence, and write no party", async () => {
    verified();
    const app = buildTestApp();
    for (const [code, status] of [
      ["residence_not_declared", 409],
      ["residence_not_served", 403],
    ] as const) {
      if (code === "residence_not_served") declare(NC);
      const answer = await rest(app, "POST", "/formation-party", PARTY);
      expect(answer).toEqual({ status, body: { error: refusalOf(code) } });
      const res = await tool(app, "create_formation_party", PARTY);
      expect(isError(res)).toBe(true);
      expect(JSON.parse(textOf(res))).toEqual(refusalOf(code));
    }
    expect(partyRows()).toBe(0);
  });

  test("a held answer is residence_under_review on both; once in scope and not held, both create the party", async () => {
    verified();
    declare(NC);
    declare(TX);
    const app = buildTestApp();
    expect(await rest(app, "POST", "/formation-party", PARTY)).toEqual({
      status: 409,
      body: { error: refusalOf("residence_under_review") },
    });
    const held = await tool(app, "create_formation_party", PARTY);
    expect(JSON.parse(textOf(held))).toEqual(refusalOf("residence_under_review"));
    expect(partyRows()).toBe(0);

    // An operator accepts the served answer: both surfaces then create the party.
    clock += 60_000;
    decideResidence(residences, account, "accepted", clock);
    expect((await rest(app, "POST", "/formation-party", PARTY)).status).toBe(201);
    const created = await tool(app, "create_formation_party", PARTY);
    expect(isError(created)).toBe(false);
    expect(partyRows()).toBe(2);
  });
});

describe("the edit of a party", () => {
  test("REST and update_company_party answer the gate's code and sentence, and nothing moves", async () => {
    verified();
    const { companyId, partyId } = formedCompany();
    const app = buildTestApp();
    expect(await rest(app, "PATCH", `/companies/${companyId}/party`, EDIT)).toEqual({
      status: 409,
      body: { error: refusalOf("residence_not_declared") },
    });
    declare(NC);
    const res = await tool(app, "update_company_party", { companyId, ...EDIT });
    expect(isError(res)).toBe(true);
    expect(JSON.parse(textOf(res))).toEqual(refusalOf("residence_not_served"));
    expect(parties.findOwned(account, partyId)!.email).toBe(PARTY.email);
  });
});

describe("the formed door", () => {
  test("POST /companies for a legal body answers the gate's code and sentence, and writes nothing", async () => {
    verified();
    const partyId = unboundParty();
    const app = buildTestApp();
    const body = {
      partyId,
      names: NAMES,
      businessPurpose: "Operating software agents.",
      industryLabel: DEFAULT_INDUSTRY,
      for: "legal_body",
    };
    expect(await rest(app, "POST", "/companies", body)).toEqual({
      status: 409,
      body: { error: refusalOf("residence_not_declared") },
    });
    declare(NC);
    expect(await rest(app, "POST", "/companies", body)).toEqual({
      status: 403,
      body: { error: refusalOf("residence_not_served") },
    });
    expect(companies.listByTenant(account)).toHaveLength(0);
    expect(parties.findOwned(account, partyId)!.companyId).toBeNull();
  });

  test("the create_company tool never reaches it: it refuses a legal body's purpose first, with its own sentence, declaration or none", async () => {
    verified();
    const partyId = unboundParty();
    const app = buildTestApp();
    const args = {
      partyId,
      names: NAMES,
      businessPurpose: "Operating software agents.",
      industryLabel: DEFAULT_INDUSTRY,
      for: "legal_body",
    };
    const without = await tool(app, "create_company", args);
    declare(NC);
    const outOfScope = await tool(app, "create_company", args);
    for (const res of [without, outOfScope]) {
      expect(isError(res)).toBe(true);
      expect(textOf(res)).toBe(LEGAL_BODY_SENTENCES.create_company_agents_only);
    }
    expect(companies.listByTenant(account)).toHaveLength(0);
  });
});

describe("the payment of a formed company", () => {
  test("submit_company_payment and requote_company_payment, for a Guardian who created the company in scope and has since declared NC, answer the sentence of residence_not_served, and the quote stays as it was", async () => {
    verified();
    declare(TX);
    // A formed company, a draft with a live quote, as the formed door leaves one.
    const companyId = companies.create({
      tenantId: account,
      status: "draft",
      provider: "doola",
      environment: "production",
      synthetic: false,
      nameOptions: companyNameOptions(...NAMES),
      businessPurpose: "Operating software agents.",
      industryLabel: DEFAULT_INDUSTRY,
      intakeSynthesized: false,
      purposeKind: "legal_body",
    });
    insertQuote(paymentCfg(payments), companyId, TENANT, Date.now());
    declare(NC);
    const app = buildTestApp({ charging: true });

    const submitted = await tool(app, "submit_company_payment", {
      companyId,
      signature: `0x${"11".repeat(65)}`,
      from: TENANT,
    });
    const requoted = await tool(app, "requote_company_payment", { companyId });
    for (const res of [submitted, requoted]) {
      expect(isError(res)).toBe(true);
      expect(textOf(res)).toBe(LEGAL_BODY_SENTENCES.residence_not_served);
    }
    expect(payments.findLive(companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
    expect(companies.find(companyId)?.status).toBe("draft");
  });
});

describe("the address typed for a filing", () => {
  /** The ops lines written since the `from`-th, that name the party's address. */
  const readingLinesFrom = (from: number): Record<string, unknown>[] =>
    vi
      .mocked(console.log)
      .mock.calls.slice(from)
      .map((args) => String(args[0]))
      .filter((line) => line.startsWith('{"opslog":"guardian_residence_party'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  /** The line of a reading, as the party doors write it: ids only. */
  const lineOf = (reading: "same" | "differs" | "not_served", partyId: string) => {
    const tenant = account.slice(0, 13);
    if (reading === "same") return [];
    if (reading === "differs")
      return [
        {
          opslog: "guardian_residence_party_differs",
          at: expect.any(String),
          level: "warn",
          tenant,
          partyId,
        },
      ];
    return [
      {
        opslog: "guardian_residence_party_not_served",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        tenant,
        partyId,
      },
    ];
  };

  test("create_formation_party and update_company_party, for a Guardian who declared TX, write the party doors' line: none for TX, the warning for WY, the CRITICAL line for NC; the answer is the handle", async () => {
    verified();
    declare(TX);
    const app = buildTestApp();
    const typed = {
      same: { ...PARTY.address, city: "Austin", region: "tx", postalCode: "73301" },
      differs: PARTY.address,
      not_served: { ...PARTY.address, city: "Raleigh", region: "North Carolina" },
    };
    for (const reading of ["same", "differs", "not_served"] as const) {
      const address = typed[reading];
      let from = vi.mocked(console.log).mock.calls.length;
      const created = await tool(app, "create_formation_party", { ...PARTY, address });
      expect(isError(created), reading).toBe(false);
      const { partyId } = JSON.parse(textOf(created)) as { partyId: string };
      expect(JSON.parse(textOf(created))).toEqual({ partyId });
      expect(readingLinesFrom(from), reading).toEqual(lineOf(reading, partyId));

      const bound = formedCompany();
      from = vi.mocked(console.log).mock.calls.length;
      const edited = await tool(app, "update_company_party", {
        companyId: bound.companyId,
        ...EDIT,
        address,
      });
      expect(isError(edited), reading).toBe(false);
      expect(JSON.parse(textOf(edited))).toEqual({ partyId: bound.partyId });
      expect(parties.findOwned(account, bound.partyId)!.region).toBe(address.region);
      expect(readingLinesFrom(from), reading).toEqual(lineOf(reading, bound.partyId));
    }
  });
});
