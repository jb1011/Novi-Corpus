/**
 * The formed door's checks, in the order of the customer's path:
 *
 * - the two party doors refuse an address in a country this deployment does not serve
 *   (`country_not_served`, 403), on a production door only, before the party is written;
 * - the create checks the Guardian's wallet and the three names, each as it would be filed, before
 *   anything is minted, and the route runs it through its two passes (`withScreening`);
 * - an edit of the names checks the new names before it writes;
 * - the payment checks the wallet and the names again, and any open hold of the account, before
 *   any money moves: REST answers the code, the MCP tool the fixed sentence;
 * - the filing step parks while the account is held, burns no attempt, and files once it is not.
 *
 * Each door on production (doola's production pin and the production network), with a real World
 * row and identity record, over a real in-memory database, with fake screeners that count their
 * calls and answer clear unless a test names what they hit. Every account, name and address is
 * made up.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type DatabaseType from "better-sqlite3";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Caller } from "../../src/accounts/caller";
import { buildApiApp } from "../../src/api/app";
import { ApiError } from "../../src/api/errors";
import {
  type CompanyIntakeInput,
  type CreateCompanyDeps,
  createCompany,
  createFormationParty,
  updateCompanyIntake,
  updateCompanyParty,
} from "../../src/formation/company";
import { DEFAULT_INDUSTRY } from "../../src/formation/intake";
import {
  FORMATION_PRODUCT,
  type FormationPaymentConfig,
  quoteOf,
} from "../../src/formation/payment";
import { parsePiiKey } from "../../src/formation/pii";
import { guardianFactsOf } from "../../src/founder/wiring";
import type { IdentityDeps } from "../../src/identity/state";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteDocumentIndexRepository } from "../../src/persistence/documentIndexRepository";
import { SqliteDoolaEventRepository } from "../../src/persistence/doolaEventRepository";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository, parseDetail } from "../../src/persistence/formationRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { FormationPartySchema } from "../../src/policy/agentSpec";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import { assertCountryServed, ensureScreened, withScreening } from "../../src/screening/screen";
import type { NameScreener, WalletScreener } from "../../src/screening/screeners";
import type { ScreeningDeps } from "../../src/screening/wiring";
import type { Hex } from "../../src/types";
import {
  type FormationPaymentDeps,
  settleFormationPayment,
} from "../../src/workflow/formationPayment";
import { runFormationCreateProvider } from "../../src/workflow/formationProvider";
import { FormationSweeper } from "../../src/workflow/formationSweeper";
import { OPEN_ACCESS } from "../helpers/accessFixtures";
import { JWT_SECRET, legacyCaller, sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  identityOver,
  recordHuman,
  recordIdentity,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { MemoryDocumentStore, fakeSandboxDoola } from "../helpers/formationFakes";
import { USDC_DOMAIN, fakeChain, paymentCfg } from "../helpers/formationPayment";
import { legalTextsWithStatus } from "../helpers/legalBodyFixtures";
import { startMcpTestClient } from "../mcp/helpers";

const NOW = Date.parse("2026-11-10T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const RING = { current: parsePiiKey(Buffer.alloc(32, 4).toString("base64"), "FORMATION_PII_KEY") };

/** The Guardian: a key of our own, so a payment can be signed as the served quote asks. */
const guardian = privateKeyToAccount(`0x${"7".repeat(64)}`);
const T = guardian.address;
const NULLIFIER = "5001";
/** The countries this deployment does not serve, as `SCREENING_BLOCKED_COUNTRIES` parses them. */
const BLOCKED = new Set(["CUB", "IRN", "PRK"]);

const NAMES = ["Acme One", "Acme Two", "Acme Three"];
/** The candidates as each would be filed: what the name screener is asked. */
const FILED = ["Acme One LLC", "Acme Two LLC", "Acme Three LLC"];

/** A party body as a production caller sends it: everything but the names. */
const BODY = {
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

const CLEAR: MatchOutcome = { verdict: "clear", matches: [], partial: false };
const HIT: MatchOutcome = {
  verdict: "hit",
  matches: [{ id: "entry-1", score: 0.93 }],
  partial: false,
};

/** A name screener that counts its calls, and hits a name that contains `hitOn`. */
function fakeNames() {
  const fake = {
    provider: "opensanctions" as const,
    scope: "default@logic-v2@0.8",
    calls: 0,
    hitOn: undefined as string | undefined,
    asked: [] as string[],
    async screenName(q: { schema: "Company" | "Person"; name: string }): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.asked.push(q.name);
      return fake.hitOn !== undefined && q.name.includes(fake.hitOn) ? HIT : CLEAR;
    },
  };
  return fake satisfies NameScreener;
}

/** A wallet screener that counts its calls, and hits the address `hitOn` (any case). */
function fakeWallets() {
  const fake = {
    provider: "opensanctions" as const,
    scope: "default@logic-v2@0.8",
    calls: 0,
    hitOn: undefined as string | undefined,
    asked: [] as string[],
    async screenWallet(address: string): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.asked.push(address);
      return fake.hitOn?.toLowerCase() === address.toLowerCase() ? HIT : CLEAR;
    },
  };
  return fake satisfies WalletScreener;
}

let db: DatabaseType.Database;
let clock: { now: number };
let companies: SqliteCompanyRepository;
let parties: SqliteFormationPartyRepository;
let requests: SqliteFormationRepository;
let payments: SqliteFormationPaymentRepository;
let entities: SqliteEntityRepository;
let store: SqliteWorldStore;
let identityRepo: SqliteIdentityRepository;
let identity: IdentityDeps;
let fake: { names: ReturnType<typeof fakeNames>; wallets: ReturnType<typeof fakeWallets> };
let screening: ScreeningDeps & { repo: SqliteScreeningRepository };
let payment: FormationPaymentConfig;
/** Every console line written in the test. */
let printed: string[];

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  clock = { now: NOW };
  companies = new SqliteCompanyRepository(db);
  parties = new SqliteFormationPartyRepository(db);
  requests = new SqliteFormationRepository(db);
  payments = new SqliteFormationPaymentRepository(db);
  entities = new SqliteEntityRepository(db);
  store = new SqliteWorldStore(db);
  identityRepo = new SqliteIdentityRepository(db);
  identity = { ...identityOver(identityRepo, () => clock.now), blockedCountries: BLOCKED };
  fake = { names: fakeNames(), wallets: fakeWallets() };
  screening = {
    repo: new SqliteScreeningRepository(db),
    names: fake.names,
    wallets: fake.wallets,
    environment: "production",
    enforce: true,
    recheckMs: { name: 30 * DAY, wallet: DAY },
    maxAgeMs: { name: 36 * DAY, wallet: 7 * DAY },
    now: () => clock.now,
  };
  payment = paymentCfg(payments);
  printed = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** A production deployment that charges, every gate of the formed door met, the checks wired. */
function deps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
  return {
    companies,
    parties,
    requests,
    pin: { provider: "doola", environment: "production" },
    guardianFacts: guardianFactsOf(db),
    legalBodyEnvironment: "production",
    legalTexts: legalTextsWithStatus({ agreement: "approved" }),
    sandboxSyntheticPii: false,
    maxPerTenant: 10,
    dailyCeiling: 100,
    pii: RING,
    world: worldFor(store),
    identity,
    access: OPEN_ACCESS,
    payment,
    screening,
    transaction: (fn) => db.transaction(fn)(),
    now: () => clock.now,
    ...over,
  };
}

/** The testnet box: doola's sandbox, the testnet network, real bodies (names typed), no World. */
function sandboxDeps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
  return deps({
    pin: { provider: "doola", environment: "sandbox" },
    legalBodyEnvironment: "sandbox",
    pii: undefined,
    world: undefined,
    access: undefined,
    payment: undefined,
    ...over,
  });
}

/** The Guardian is a real human with a passed identity record, under `tenant`'s account. */
function everyGateMet(tenant: string = T): void {
  recordHuman(store, tenant, NULLIFIER, NOW - DAY);
  recordIdentity(identityRepo, tenant, {
    at: NOW - 30 * DAY,
    expiresAt: NOW + 3 * 365 * DAY,
    nullifier: NULLIFIER,
  });
}

function newParty(tenant: string = T): string {
  return parties.create({
    tenantId: tenant,
    legalFirstName: "Ada",
    legalLastName: "Example",
    email: "person@example.com",
    phone: "+12125550100",
    line1: "1 Example Way",
    line2: null,
    city: "Cheyenne",
    region: "WY",
    postalCode: "82001",
    country: "USA",
    synthetic: false,
  });
}

const formedIntake = (partyId: string, over: Partial<CompanyIntakeInput> = {}) => ({
  partyId,
  names: NAMES,
  businessPurpose: "Operating software agents.",
  industryLabel: DEFAULT_INDUSTRY,
  for: "legal_body" as const,
  ...over,
});

/** The ApiError a call throws, or null when it returns. */
function thrown(fn: () => unknown): ApiError | null {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
}

const count = (table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** The ops lines written during the test, parsed. */
function opsLines(): Record<string, unknown>[] {
  return printed
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => typeof l.opslog === "string");
}

/** A legal-body company of `caller` created through the door's two passes, with its quote. */
async function formedCompany(caller: Caller = legacyCaller(T)): Promise<string> {
  const res = await withScreening(screening, caller.accountId, () =>
    createCompany(deps(), caller, formedIntake(newParty(caller.accountId))),
  );
  if (!("companyId" in res)) throw new Error(res.error);
  return res.companyId;
}

/** The Guardian's signature over the quote the company was served. */
async function signServed(companyId: string): Promise<Hex> {
  const row = payments.findLive(companyId, FORMATION_PRODUCT)!;
  const served = quoteOf(row, USDC_DOMAIN).typedData;
  return (await guardian.signTypedData({
    domain: served.domain,
    types: served.types,
    primaryType: served.primaryType,
    message: {
      from: served.message.from,
      to: served.message.to,
      value: BigInt(served.message.value),
      validAfter: BigInt(served.message.validAfter),
      validBefore: BigInt(served.message.validBefore),
      nonce: served.message.nonce,
    },
  })) as Hex;
}

/** The settle doors' deps over a fake chain wound to the test's clock. */
function payer(over: Partial<FormationPaymentDeps> = {}) {
  const chain = fakeChain({ blockTimestamp: Math.floor(clock.now / 1000) });
  const runner: FormationPaymentDeps = {
    companies,
    entities,
    payment,
    executor: chain.executor,
    transaction: <T>(fn: () => T) => db.transaction(fn)(),
    companyDeps: deps(),
    now: () => clock.now,
    ...over,
  };
  return { runner, chain };
}

// ── the party doors: the country rule ───────────────────────────────────────────────────────

describe("the party doors: the country rule", () => {
  test("assertCountryServed refuses a blocked country, in any case, and passes the others", () => {
    expect(thrown(() => assertCountryServed(BLOCKED, "IRN"))).toMatchObject({
      code: "country_not_served",
      status: 403,
      message: LEGAL_BODY_SENTENCES.country_not_served,
    });
    expect(thrown(() => assertCountryServed(BLOCKED, "prk"))?.code).toBe("country_not_served");
    expect(thrown(() => assertCountryServed(BLOCKED, "USA"))).toBeNull();
    expect(thrown(() => assertCountryServed(new Set(), "IRN"))).toBeNull();
  });

  test("a party with an address in a blocked country is refused, and no party is written", () => {
    everyGateMet();
    const parsed = FormationPartySchema.parse({
      ...BODY,
      address: { ...BODY.address, country: "IRN" },
    });
    expect(thrown(() => createFormationParty(deps(), T, { parsed }))).toMatchObject({
      code: "country_not_served",
      status: 403,
      message: LEGAL_BODY_SENTENCES.country_not_served,
    });
    expect(count("formation_parties")).toBe(0);
    // The same body in a country served is written.
    const served = createFormationParty(deps(), T, { parsed: FormationPartySchema.parse(BODY) });
    expect("partyId" in served).toBe(true);
    expect(count("formation_parties")).toBe(1);
  });

  test("a sandbox party door reads no country rule", () => {
    const parsed = FormationPartySchema.parse({
      ...BODY,
      legalFirstName: "Ada",
      legalLastName: "Example",
      address: { ...BODY.address, country: "IRN" },
    });
    const created = createFormationParty(sandboxDeps(), T, { parsed });
    expect("partyId" in created).toBe(true);
    expect(count("formation_parties")).toBe(1);
  });

  test("the edit door refuses a move to a blocked country, and the party keeps its address", async () => {
    everyGateMet();
    const companyId = await formedCompany();
    const before = parties.findByCompanyId(companyId)!;
    const err = thrown(() =>
      updateCompanyParty(deps(), T, companyId, {
        email: "other@example.com",
        phone: "+12125550199",
        line1: "2 Example Way",
        line2: null,
        city: "Example City",
        region: null,
        postalCode: "00000",
        country: "PRK",
      }),
    );
    expect(err).toMatchObject({ code: "country_not_served", status: 403 });
    expect(parties.findByCompanyId(companyId)).toEqual(before);
  });
});

// ── the create ──────────────────────────────────────────────────────────────────────────────

describe("the create", () => {
  test("the create checks the Guardian's wallet and the three names, then creates", async () => {
    everyGateMet();
    const res = await withScreening(screening, T, () =>
      createCompany(deps(), legacyCaller(T), formedIntake(newParty())),
    );
    expect("companyId" in res).toBe(true);
    expect(
      screening.repo
        .list({ limit: 10 })
        .map((r) => r.kind)
        .sort(),
    ).toEqual(["company_name", "company_name", "company_name", "wallet"]);
    // Each name as it would be filed, the wallet as the account's address.
    expect(fake.names.asked.sort()).toEqual([...FILED].sort());
    expect(fake.wallets.asked).toEqual([T]);
  });

  test("one name is a possible match: no company, no quote, the party stays free", async () => {
    everyGateMet();
    const partyId = newParty();
    fake.names.hitOn = "Acme Two";
    await expect(
      withScreening(screening, T, () =>
        createCompany(deps(), legacyCaller(T), formedIntake(partyId)),
      ),
    ).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: LEGAL_BODY_SENTENCES.request_under_review,
    });
    expect(companies.listByTenant(T)).toEqual([]);
    expect(count("formation_payments")).toBe(0);
    expect(parties.findOwned(T, partyId)?.companyId ?? null).toBeNull();
    // The hit is on the record, and said on the CRITICAL channel without the name or the account.
    const hit = opsLines().find((l) => l.opslog === "screening_hit");
    expect(hit).toMatchObject({ kind: "company_name", moment: "door" });
    expect(JSON.stringify(hit).toLowerCase()).not.toContain("acme");
    expect(JSON.stringify(hit).toLowerCase()).not.toContain(T.toLowerCase());
  });

  test("the create called without its wrapper fails closed", () => {
    everyGateMet();
    const partyId = newParty();
    expect(
      thrown(() => createCompany(deps(), legacyCaller(T), formedIntake(partyId))),
    ).toMatchObject({
      code: "request_check_pending",
      status: 503,
    });
    expect(companies.listByTenant(T)).toEqual([]);
    expect(parties.findOwned(T, partyId)?.companyId ?? null).toBeNull();
  });

  test("a production create with no checks wired fails closed, and says so", async () => {
    everyGateMet();
    await expect(
      withScreening(undefined, T, () =>
        createCompany(deps({ screening: undefined }), legacyCaller(T), formedIntake(newParty())),
      ),
    ).rejects.toMatchObject({ code: "request_check_pending", status: 503 });
    expect(companies.listByTenant(T)).toEqual([]);
    expect(opsLines().some((l) => l.opslog === "screening_not_wired")).toBe(true);
  });

  test("a company for agents is not checked", async () => {
    everyGateMet();
    const res = await withScreening(screening, T, () =>
      createCompany(deps(), legacyCaller(T), formedIntake(newParty(), { for: undefined })),
    );
    expect("companyId" in res).toBe(true);
    expect(screening.repo.list({ limit: 10 })).toEqual([]);
    expect(fake.names.calls + fake.wallets.calls).toBe(0);
  });

  test("a create two days after the party was made asks for the Guardian's wallet again", async () => {
    everyGateMet();
    const partyId = newParty();
    // The wallet was cleared at a door when the party was made.
    await ensureScreened(screening, T, [{ kind: "wallet", address: T }], "door");
    expect(fake.wallets.calls).toBe(1);
    clock.now = NOW + 2 * DAY;
    const res = await withScreening(screening, T, () =>
      createCompany(deps(), legacyCaller(T), formedIntake(partyId)),
    );
    expect("companyId" in res).toBe(true);
    expect(fake.wallets.calls).toBe(2);
  });
});

// ── the edit of the names ───────────────────────────────────────────────────────────────────

describe("the edit of the names", () => {
  const edit = (names: string[]) => ({
    names,
    businessPurpose: "Operating software agents, corrected.",
    industryLabel: DEFAULT_INDUSTRY,
  });

  test("an edit to the names checks the new names before it writes", async () => {
    everyGateMet();
    const companyId = await formedCompany();
    fake.names.hitOn = "Acme Five";
    await expect(
      withScreening(screening, T, () =>
        updateCompanyIntake(deps(), T, companyId, edit(["Acme Four", "Acme Five", "Acme Six"])),
      ),
    ).rejects.toMatchObject({ code: "request_under_review", status: 409 });
    expect(companies.find(companyId)!.nameOptions.map((o) => o.name)).toEqual(NAMES);
  });

  test("a clear edit asks only the new names, then writes them", async () => {
    everyGateMet();
    const companyId = await formedCompany();
    const asked = { names: fake.names.calls, wallets: fake.wallets.calls };
    const res = await withScreening(screening, T, () =>
      updateCompanyIntake(deps(), T, companyId, edit(["Acme Four", "Acme Five", "Acme Six"])),
    );
    expect(res).toEqual({ companyId });
    expect(fake.names.calls - asked.names).toBe(3);
    expect(fake.names.asked.slice(-3).sort()).toEqual(
      ["Acme Five LLC", "Acme Four LLC", "Acme Six LLC"].sort(),
    );
    expect(fake.wallets.calls).toBe(asked.wallets);
    expect(companies.find(companyId)!.nameOptions.map((o) => o.name)).toEqual([
      "Acme Four",
      "Acme Five",
      "Acme Six",
    ]);
  });

  test("the edit called without its wrapper fails closed, and changes nothing", async () => {
    everyGateMet();
    const companyId = await formedCompany();
    expect(
      thrown(() =>
        updateCompanyIntake(deps(), T, companyId, edit(["Acme Four", "Acme Five", "Acme Six"])),
      ),
    ).toMatchObject({ code: "request_check_pending", status: 503 });
    expect(companies.find(companyId)!.nameOptions.map((o) => o.name)).toEqual(NAMES);
  });
});

// ── the payment ─────────────────────────────────────────────────────────────────────────────

describe("the payment", () => {
  test("a hold raised after the create stops the payment", async () => {
    everyGateMet();
    const companyId = await formedCompany();
    const company = companies.find(companyId)!;
    const signed = { signature: await signServed(companyId), from: T };
    // The wallet was cleared at the create; an operator's check now finds it.
    fake.wallets.hitOn = T;
    expect(
      await ensureScreened(screening, T, [{ kind: "wallet", address: T }], "operator"),
    ).toEqual({ screened: 1, hits: 1, errors: 0 });
    const { runner, chain } = payer();
    await expect(
      settleFormationPayment(runner, company, legacyCaller(T), signed),
    ).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
    });
    expect(payments.findLive(companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
    expect(chain.sent).toHaveLength(0);
  });

  test("with no hold, the same signature settles, on the create's fresh verdicts", async () => {
    everyGateMet();
    const companyId = await formedCompany();
    const asked = fake.names.calls + fake.wallets.calls;
    const { runner, chain } = payer();
    const result = await settleFormationPayment(
      runner,
      companies.find(companyId)!,
      legacyCaller(T),
      {
        signature: await signServed(companyId),
        from: T,
      },
    );
    expect(result).toMatchObject({ ok: true, status: "settled" });
    expect(chain.sent).toHaveLength(1);
    // Nothing older than a day: nothing asked again.
    expect(fake.names.calls + fake.wallets.calls).toBe(asked);
  });

  test("a payment more than a day after the create asks for the wallet and the names again", async () => {
    payment = paymentCfg(payments, { quoteTtlMs: 3 * DAY });
    everyGateMet();
    const companyId = await formedCompany();
    clock.now = NOW + 2 * DAY;
    const { runner } = payer();
    const result = await settleFormationPayment(
      runner,
      companies.find(companyId)!,
      legacyCaller(T),
      {
        signature: await signServed(companyId),
        from: T,
      },
    );
    expect(result).toMatchObject({ ok: true, status: "settled" });
    expect(fake.wallets.calls).toBe(2);
    expect(fake.names.calls).toBe(6);
  });

  test("a production payment with no checks wired fails closed", async () => {
    everyGateMet();
    const companyId = await formedCompany();
    for (const over of [
      { companyDeps: undefined },
      { companyDeps: deps({ screening: undefined }) },
    ]) {
      const { runner, chain } = payer(over);
      await expect(
        settleFormationPayment(runner, companies.find(companyId)!, legacyCaller(T), {
          signature: await signServed(companyId),
          from: T,
        }),
      ).rejects.toMatchObject({ code: "request_check_pending", status: 503 });
      expect(chain.sent).toHaveLength(0);
    }
    expect(payments.findLive(companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
  });

  test("a company for agents pays without a check", async () => {
    everyGateMet();
    const res = await withScreening(screening, T, () =>
      createCompany(deps(), legacyCaller(T), formedIntake(newParty(), { for: undefined })),
    );
    if (!("companyId" in res)) throw new Error(res.error);
    const { runner } = payer({ companyDeps: deps({ screening: undefined }) });
    const result = await settleFormationPayment(
      runner,
      companies.find(res.companyId)!,
      legacyCaller(T),
      {
        signature: await signServed(res.companyId),
        from: T,
      },
    );
    expect(result).toMatchObject({ ok: true, status: "settled" });
    expect(fake.names.calls + fake.wallets.calls).toBe(0);
  });
});

// ── the doors as the routes and the tools answer them ───────────────────────────────────────

describe("the routes and the payment tool", () => {
  /** The account the Guardian signed in to, and its session. */
  let caller: Caller;
  let token: string;

  // The Guardian signs in first: its World row, identity record, parties, companies and checks
  // are under the account it opens.
  beforeEach(async () => {
    const signedIn = await signInAs(sessionDepsOf(db), guardian);
    caller = { accountId: signedIn.accountId, wallet: T };
    token = signedIn.token;
  });

  function app() {
    const { transaction: _transaction, ...companyDeps } = deps();
    const chain = fakeChain({ blockTimestamp: Math.floor(clock.now / 1000) });
    return buildApiApp({
      webOrigin: "*",
      jwtSecret: JWT_SECRET,
      repo: entities,
      companies,
      apiKeys: new SqliteApiKeyStore(db),
      formationSteps: (id: string) => requests.stepsOf(id),
      company: (id: string) => companies.find(id),
      companyAgents: companies,
      // The access list, the same object the create door's deps carry.
      access: companyDeps.access,
      formation: {
        environment: "production",
        required: true,
        sandboxSyntheticPii: false,
        maxPerTenant: 10,
        dailyCeiling: 100,
        maxAgentsPerCompany: 10,
        parties,
        requests,
        companies,
        pin: { provider: "doola", environment: "production" },
        companyDeps,
        payment,
        feeUsdc: 399,
        paymentExecutor: chain.executor,
      },
      now: () => clock.now,
      ...sessionDepsOf(db),
      // biome-ignore lint/suspicious/noExplicitAny: the app deps are wider than this file needs
    } as any);
  }

  async function bearer(): Promise<Record<string, string>> {
    return { authorization: `Bearer ${token}`, "content-type": "application/json" };
  }

  test("POST /companies runs the create through its two passes: 201 when clear, 409 on a possible match", async () => {
    everyGateMet(caller.accountId);
    const application = app();
    const post = async (partyId: string) =>
      application.request("/companies", {
        method: "POST",
        headers: await bearer(),
        body: JSON.stringify(formedIntake(partyId)),
      });

    const created = await post(newParty(caller.accountId));
    expect(created.status).toBe(201);
    expect(fake.wallets.calls).toBe(1);
    expect(fake.names.calls).toBe(3);

    // A second company, a name now a possible match: refused with its code and sentence.
    fake.names.hitOn = "Acme Three";
    clock.now = NOW + 2 * DAY;
    const refused = await post(newParty(caller.accountId));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: {
        code: "request_under_review",
        message: LEGAL_BODY_SENTENCES.request_under_review,
      },
    });
    expect(companies.listByTenant(caller.accountId)).toHaveLength(1);
  });

  test("PATCH /companies/:companyId checks the new names before it writes", async () => {
    everyGateMet(caller.accountId);
    const companyId = await formedCompany(caller);
    fake.names.hitOn = "Acme Five";
    const res = await app().request(`/companies/${companyId}`, {
      method: "PATCH",
      headers: await bearer(),
      body: JSON.stringify({
        names: ["Acme Four", "Acme Five", "Acme Six"],
        businessPurpose: "Operating software agents, corrected.",
        industryLabel: DEFAULT_INDUSTRY,
      }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "request_under_review",
    );
    expect(companies.find(companyId)!.nameOptions.map((o) => o.name)).toEqual(NAMES);
  });

  test("a held payment: REST answers the code, the MCP tool the fixed sentence, and nothing is paid", async () => {
    everyGateMet(caller.accountId);
    const companyId = await formedCompany(caller);
    const signature = await signServed(companyId);
    fake.wallets.hitOn = T;
    await ensureScreened(screening, caller.accountId, [{ kind: "wallet", address: T }], "operator");
    const application = app();

    const rest = await application.request(`/companies/${companyId}/payment/settle`, {
      method: "POST",
      headers: await bearer(),
      body: JSON.stringify({ signature, from: T }),
    });
    expect(rest.status).toBe(409);
    expect(((await rest.json()) as { error: { code: string } }).error.code).toBe(
      "request_under_review",
    );

    const apiKeys = new SqliteApiKeyStore(db);
    const { key } = apiKeys.mint(caller, { capability: "provision" });
    const mcp = await startMcpTestClient(application, key);
    try {
      const out = (await mcp.client.callTool({
        name: "submit_company_payment",
        arguments: { companyId, signature, from: T },
      })) as { content: { text: string }[]; isError?: boolean };
      expect(out.isError).toBe(true);
      expect(out.content[0]!.text).toBe(LEGAL_BODY_SENTENCES.request_under_review);
    } finally {
      await mcp.close();
    }
    expect(payments.findLive(companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
  });
});

// ── the filing step ─────────────────────────────────────────────────────────────────────────

describe("the filing step", () => {
  /** A ready production company for a legal body, its party bound, as a paid create leaves it. */
  function readyCompany(): string {
    const companyId = companies.create({
      tenantId: T,
      status: "ready",
      provider: "doola",
      environment: "production",
      synthetic: false,
      nameOptions: [
        { name: "Acme One", entityTypeEnding: "LLC", position: 1 },
        { name: "Acme Two", entityTypeEnding: "LLC", position: 2 },
        { name: "Acme Three", entityTypeEnding: "LLC", position: 3 },
      ],
      businessPurpose: "Operating software agents.",
      industryLabel: DEFAULT_INDUSTRY,
      intakeSynthesized: false,
      purposeKind: "legal_body",
    });
    expect(parties.bindToCompany(newParty(), companyId, T)).toBe(true);
    return companyId;
  }

  test("the filing step parks while the account is held, burns no attempt, and files once the hold is lifted", async () => {
    const companyId = readyCompany();
    const doola = fakeSandboxDoola();
    const run = (held: boolean) =>
      runFormationCreateProvider({
        company: companies.find(companyId)!,
        companies,
        repo: entities,
        requests,
        parties,
        doola: doola.api,
        environment: "production",
        filingHeld: (tenantId) => {
          expect(tenantId).toBe(T);
          return held;
        },
      });

    requests.claimAllSteps(companyId);
    const attempt = requests.find(companyId, "create_provider")!.attempt;
    await run(true);
    expect(doola.calls).toEqual([]);
    const row = requests.find(companyId, "create_provider")!;
    expect(row.state).toBe("failed");
    expect(row.attempt).toBe(attempt);
    expect(row.error).toBe("the filing waits for a manual review");
    expect(typeof parseDetail<{ nextRetryAt?: number }>(row.detail).nextRetryAt).toBe("number");
    // One warning, the company id only.
    const waits = opsLines().filter((l) => l.opslog === "formation_waits_review");
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({ level: "warn", companyId });
    expect(JSON.stringify(waits[0]).toLowerCase()).not.toContain(T.toLowerCase());

    await run(false);
    expect(doola.calls[0]).toBe("createCustomer:cus-1");
  });

  test("the sweeper hands the filing step the hold", async () => {
    const companyId = readyCompany();
    const doola = fakeSandboxDoola();
    const sweeper = new FormationSweeper({
      repo: entities,
      companies,
      requests,
      documents: new SqliteDocumentIndexRepository(db),
      parties,
      docStore: new MemoryDocumentStore(),
      events: new SqliteDoolaEventRepository(db),
      doola: doola.api,
      environment: "production",
      fetchImpl: doola.fetchImpl,
      lookupImpl: doola.lookupImpl,
      intervalMs: 60_000,
      now: () => clock.now,
      filingHeld: () => true,
    });
    await sweeper.tick();
    expect(doola.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(requests.find(companyId, "create_provider")).toMatchObject({
      state: "failed",
      error: "the filing waits for a manual review",
    });
  });
});

// ── the composition root ────────────────────────────────────────────────────────────────────

/**
 * main.ts boots against a chain and has no injectable seam, so this reads the file, as the other
 * composition guards do: the checks are built once beside the identity wiring, their boot line is
 * logged, the create door's deps carry them, and both filers are handed the account's hold.
 */
test("the composition root builds the checks once and hands them to the doors and the filers", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  expect(main.split("screeningWiringOf(")).toHaveLength(2);
  const builtAt = main.indexOf("const screening = screeningWiringOf(cfg, db);");
  expect(builtAt, "the wiring was not found").toBeGreaterThan(0);
  expect(main.indexOf("identityWiringOf(")).toBeLessThan(builtAt);
  expect(builtAt).toBeLessThan(main.indexOf("const companyDeps = formationDeployment"));
  expect(builtAt).toBeLessThan(main.indexOf("const legalBodyOrders ="));
  expect(main).toContain('opsLog("screening_configured", screeningBootLine(cfg));');
  expect(main).toMatch(
    /const filingHeld = \(tenantId: string\): boolean =>\s+tenantHoldOf\(screening, screening\.environment, tenantId\) !== "none";/,
  );

  const block = (start: string, end: string) => {
    const at = main.indexOf(start);
    expect(at, start).toBeGreaterThan(0);
    return main.slice(at, main.indexOf(end, at));
  };
  expect(block("const companyDeps = formationDeployment", "\n    : undefined;")).toMatch(
    /^\s+screening,$/m,
  );
  expect(block("const formationDeps = doolaApi && {", "\n  };")).toMatch(/^\s+filingHeld,$/m);
  expect(block("formation: doolaApi\n", "\n        : undefined,")).toMatch(/^\s+filingHeld,$/m);
});
