/**
 * `/config.legalBodies.formedDoor` and `/config.legalBodies.filingWorkingDays`: whether the web app
 * shows the door that forms a company through doola, and how many working days its waiting screen
 * says a filing usually takes.
 *
 * `formedDoor` is one of three words. On a sandbox deployment the door is `offered` wherever doola
 * and World ID are both configured, and `hidden` otherwise: the door's first gate is a real human,
 * so without World every create would answer 503. On a production deployment it is `offered` only
 * when every gate holds: doola pinned to production, a deployment that charges, both legal texts
 * approved, the guardian identity record wired, the access list required, and the formed legal
 * bodies below the total cap (FORMATION_MAX_TOTAL, read by `formedCapReached`, the rule the create
 * door applies). When the cap is the only gate that fails it reads `cap_reached`; otherwise
 * `hidden`. The cap is a production rule: a sandbox is never capped. Where the access list is not
 * required or not wired, on production the door stays hidden, as the create door refuses it.
 *
 * Both legal texts are drafts today, so a production deployment that offers the door can only be
 * shown with them approved: the order doors are given a copy of the October pair whose statuses
 * each test sets (`legalTextsWithStatus`), the pair `/config` reads. The database is real (in
 * memory); every address is a placeholder and every name an invention.
 *
 * Also `/config.legalBodies.declaredCompanyFeeUsdc`: what a declared company costs, in whole USDC,
 * read from the payment config its quote reads. Null where no price is set or there is no payment
 * config, served whether or not the deployment charges, and absent where the feature is off.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DoolaEnvironment } from "../../src/adapters/doola/types";
import { type ApiDeps, buildApiApp, legalBodyConfigOf } from "../../src/api/app";
import { type WorldIdDeps, buildWorldIdDeps } from "../../src/api/routes/worldId";
import { loadConfig } from "../../src/config/env";
import { companyNameOptions } from "../../src/formation/intake";
import { parsePiiKey } from "../../src/formation/pii";
import { guardianFactsOf } from "../../src/founder/wiring";
import type { IdentityDeps } from "../../src/identity/state";
import type { CustomerCompanyDeps } from "../../src/legalBody/customerCompany";
import type { LegalTextSet } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import type { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteDocumentIndexRepository } from "../../src/persistence/documentIndexRepository";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { OPEN_ACCESS } from "../helpers/accessFixtures";
import {
  customerCompanyDeps,
  sandboxCustomerCompanyDeps,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { DeletableMemoryDocumentStore } from "../helpers/deletableDocumentStore";
import { paymentCfg } from "../helpers/formationPayment";
import {
  type LegalBodyStores,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

/** The pair a test's order doors serve unless it says otherwise: both texts approved. */
const APPROVED = legalTextsWithStatus({ agreement: "approved", declaration: "approved" });

const JWT_SECRET = "test-jwt-secret-that-is-long-enough-to-be-plausible";
/** The least a config needs to load: the settings below are read on top of it. */
const BASE = {
  ARC_TESTNET_RPC_URL: "https://rpc.example",
  PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
};
const TENANT = "0x00000000000000000000000000000000000000a1";
const OTHER_TENANT = "0x00000000000000000000000000000000000000a2";

/** A constant test key: the identity deps are only ever checked for presence here. */
const RING = { current: parsePiiKey(Buffer.alloc(32, 7).toString("base64"), "FORMATION_PII_KEY") };

let db: Database.Database;
let s: LegalBodyStores;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

interface FormationOptions {
  /** The environment doola is pinned to. */
  pin: DoolaEnvironment;
  /** Whether the deployment charges. Absent: no payment config at all. */
  paymentRequired?: boolean;
  /** The declared company's fee, in atomic USDC. Absent: none set. */
  byoFeeAtomic?: bigint;
  /** FORMATION_MAX_TOTAL, on the create door's deps, where `/config` reads it too. Absent:
   *  nothing caps the door. */
  maxTotal?: number;
  /** FORMATION_FILING_WORKING_DAYS. */
  filingWorkingDays?: number;
  /** World ID, as the create door's deps carry it. Absent: the box has no World block. */
  world?: WorldIdDeps;
}

/** The formation deps of a deployment where doola is configured, over this test's database. */
function formationDeps(o: FormationOptions): NonNullable<ApiDeps["formation"]> {
  const parties = new SqliteFormationPartyRepository(db);
  const requests = new SqliteFormationRepository(db);
  const payment =
    o.paymentRequired === undefined
      ? undefined
      : paymentCfg(new SqliteFormationPaymentRepository(db), {
          required: o.paymentRequired,
          byoFeeAtomic: o.byoFeeAtomic,
        });
  const pin = { provider: "doola", environment: o.pin } as const;
  const limits = { maxPerTenant: 3, dailyCeiling: 10 };
  return {
    environment: o.pin,
    required: true,
    sandboxSyntheticPii: o.pin === "sandbox",
    ...limits,
    maxAgentsPerCompany: 10,
    parties,
    requests,
    companies: s.companies,
    pin,
    companyDeps: {
      companies: s.companies,
      parties,
      requests,
      pin,
      guardianFacts: guardianFactsOf(db),
      sandboxSyntheticPii: o.pin === "sandbox",
      ...limits,
      payment,
      world: o.world,
      ...(o.maxTotal === undefined ? {} : { maxTotal: o.maxTotal }),
    },
    payment,
    feeUsdc: 399,
    ...(o.filingWorkingDays === undefined ? {} : { filingWorkingDays: o.filingWorkingDays }),
  };
}

/** The guardian identity record's deps: wired wherever the PII key is set. */
function identityDeps(): IdentityDeps {
  return {
    repo: new SqliteIdentityRepository(db),
    pii: RING,
    reverifyYears: 3,
    blockedCountries: new Set(["CUB", "IRN", "PRK"]),
  };
}

interface Deployment {
  environment: "sandbox" | "production";
  formation?: NonNullable<ApiDeps["formation"]>;
  identity?: IdentityDeps;
  access?: ApiDeps["access"];
  /** The pair the order doors serve, which `/config` reads. Absent: both texts approved. */
  texts?: LegalTextSet;
  /** The customer company doors, whose `paymentRequired` `/config` reads. Absent: not mounted. */
  customerCompanies?: CustomerCompanyDeps;
  /** The legal-body feature off: no order deps. */
  featureOff?: true;
}

/** Every gate of a production deployment met: the starting point each production test takes one
 *  thing away from. */
function productionWithEveryGate(over: Partial<Deployment> = {}): Deployment {
  return {
    environment: "production",
    formation: formationDeps({ pin: "production", paymentRequired: true, maxTotal: 2 }),
    identity: identityDeps(),
    access: OPEN_ACCESS,
    ...over,
  };
}

/** The API over this test's database with the legal-body feature on in `d.environment`, unless
 *  `d.featureOff`. The access list goes to the app and, as the same object, to each door it
 *  mounts. */
function makeApp(d: Deployment) {
  const documents = new SqliteDocumentIndexRepository(db);
  const docStore = new DeletableMemoryDocumentStore();
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    repo: new SqliteEntityRepository(db),
    companies: s.companies,
    documents,
    docStore,
    customerFacts: { declarations: s.declarations, checks: s.checks },
    customerCompanies: d.customerCompanies && {
      ...d.customerCompanies,
      documents,
      docStore,
      access: d.access,
    },
    legalBodyOrders: d.featureOff
      ? undefined
      : legalBodyOrderDeps(s, {
          environment: d.environment,
          texts: d.texts ?? APPROVED,
          access: d.access,
        }),
    formation: d.formation && {
      ...d.formation,
      companyDeps: { ...d.formation.companyDeps, access: d.access },
    },
    identity: d.identity,
    access: d.access,
    apiKeys: new SqliteApiKeyStore(db),
    passkeys: new SqlitePasskeyStore(db),
    runner: {} as never,
    platformManagerAddress: "0x000000000000000000000000000000000000000A",
    walletProviderDefault: "turnkey",
    circleCustodyAvailable: false,
    fullProductAvailable: true,
    turnkeyCustodyAvailable: true,
  };
  return buildApiApp(deps as ApiDeps);
}

/** The whole `/config` body of the deployment, read without a session. */
async function configOf(d: Deployment) {
  const res = await makeApp(d).request("/config", { method: "GET" });
  expect(res.status).toBe(200);
  return await res.json();
}

/** `/config.legalBodies` of the deployment, read without a session. */
async function legalBodiesOf(d: Deployment) {
  return (await configOf(d)).legalBodies;
}

const formedDoorOf = async (d: Deployment) => (await legalBodiesOf(d)).formedDoor;

/** One formed legal-body company that takes a place under the total cap: provider doola, purpose
 *  legal_body, ready. */
function formedLegalBody(companies: SqliteCompanyRepository, tenantId = TENANT): string {
  return companies.create({
    tenantId,
    status: "ready",
    provider: "doola",
    environment: "production",
    synthetic: false,
    nameOptions: companyNameOptions("Example Works", "Example Labs", "Example Studio"),
    businessPurpose: "Example purpose.",
    industryLabel: "Software development",
    intakeSynthesized: false,
    purposeKind: "legal_body",
  });
}

// ── formedDoor ───────────────────────────────────────────────────────────────────────────────

describe("formedDoor on a sandbox deployment", () => {
  test("offered where doola and World are configured, hidden where doola is not", async () => {
    const world = worldFor(new SqliteWorldStore(db));
    expect(
      await formedDoorOf({
        environment: "sandbox",
        formation: formationDeps({ pin: "sandbox", world }),
      }),
    ).toBe("offered");
    expect(await formedDoorOf({ environment: "sandbox" })).toBe("hidden");
  });

  test("doola configured without a World block: hidden, since every create would answer 503", async () => {
    expect(
      await formedDoorOf({ environment: "sandbox", formation: formationDeps({ pin: "sandbox" }) }),
    ).toBe("hidden");
  });

  test("a testnet box's World block, read from its config, offers the door", async () => {
    // The shape of the testnet box (.env.sandbox.example): doola's sandbox, the testnet network
    // and a World block on World's sandbox; the credentials here are placeholders.
    const BOX = {
      ARC_TESTNET_RPC_URL: "https://rpc.example",
      PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
      WORLD_ACTION: "guardian-sandbox",
      WORLD_REQUIRE_GUARDIAN: "true",
      WORLD_ENVIRONMENT: "sandbox",
    };
    const WORLD_BLOCK = {
      WORLD_APP_ID: "app_example",
      WORLD_RP_ID: "rp_example",
      WORLD_RP_SIGNING_KEY: `0x${"1".repeat(64)}`,
    };
    const store = new SqliteWorldStore(db);
    const doorOf = async (env: Record<string, string>) => {
      const cfg = loadConfig(env);
      const world = cfg.world ? buildWorldIdDeps(cfg.world, store) : undefined;
      return formedDoorOf({
        environment: "sandbox",
        formation: formationDeps({ pin: "sandbox", world }),
      });
    };
    expect(await doorOf({ ...BOX, ...WORLD_BLOCK })).toBe("offered");
    // Without the credentials there is no World block, and the door is hidden.
    expect(await doorOf(BOX)).toBe("hidden");
  });

  test("a sandbox past its maxTotal still reads offered: the cap is a production rule", async () => {
    const world = worldFor(new SqliteWorldStore(db));
    const formation = formationDeps({ pin: "sandbox", maxTotal: 1, world });
    for (let i = 0; i < 3; i++) formedLegalBody(s.companies);
    expect(s.companies.countChargeableFormedLegalBodies()).toBe(3);
    expect(await formedDoorOf({ environment: "sandbox", formation })).toBe("offered");
  });

  test("a sandbox serves draft texts, takes no identity record nor the access list, and reads no count", async () => {
    const texts = legalTextsWithStatus({ agreement: "draft", declaration: "draft" });
    const world = worldFor(new SqliteWorldStore(db));
    const formation = formationDeps({ pin: "sandbox", maxTotal: 1, world });
    formedLegalBody(s.companies);
    const count = vi.spyOn(s.companies, "countChargeableFormedLegalBodies");
    expect(await formedDoorOf({ environment: "sandbox", formation, texts })).toBe("offered");
    expect(count).not.toHaveBeenCalled();
  });

  test("doola pinned to production on a sandbox network is held to the production rule (formedDoorEnvironment)", async () => {
    const productionPin = formationDeps({ pin: "production" });
    expect(await formedDoorOf({ environment: "sandbox", formation: productionPin })).toBe("hidden");
    // …the production rule, not a sandbox that hides: with every production gate met it is offered.
    expect(
      await formedDoorOf({
        ...productionWithEveryGate(),
        environment: "sandbox",
      }),
    ).toBe("offered");
  });
});

describe("formedDoor on a production deployment", () => {
  test("every gate met, below the cap: offered", async () => {
    formedLegalBody(s.companies);
    expect(await formedDoorOf(productionWithEveryGate())).toBe("offered");
  });

  test("a draft agreement or a draft statement of authority: hidden", async () => {
    const draftAgreement = legalTextsWithStatus({ agreement: "draft", declaration: "approved" });
    expect(await formedDoorOf(productionWithEveryGate({ texts: draftAgreement }))).toBe("hidden");
    const draftStatement = legalTextsWithStatus({ agreement: "approved", declaration: "draft" });
    expect(await formedDoorOf(productionWithEveryGate({ texts: draftStatement }))).toBe("hidden");
  });

  test("at the cap, with every other gate met: cap_reached", async () => {
    formedLegalBody(s.companies);
    formedLegalBody(s.companies, OTHER_TENANT);
    expect(await formedDoorOf(productionWithEveryGate())).toBe("cap_reached");
  });

  test("at the cap with another gate failing too: hidden, never cap_reached", async () => {
    formedLegalBody(s.companies);
    formedLegalBody(s.companies);
    const texts = legalTextsWithStatus({ agreement: "approved", declaration: "draft" });
    expect(await formedDoorOf(productionWithEveryGate({ texts }))).toBe("hidden");
  });

  test("without the access list required or wired, every other gate met: hidden", async () => {
    expect(await formedDoorOf(productionWithEveryGate({ access: undefined }))).toBe("hidden");
    expect(
      await formedDoorOf(
        productionWithEveryGate({ access: { required: false, isListed: () => true } }),
      ),
    ).toBe("hidden");
  });

  test("each other gate missing on its own: hidden", async () => {
    const missing: [gate: string, deployment: Deployment][] = [
      ["doola not configured", productionWithEveryGate({ formation: undefined })],
      [
        "doola pinned to its sandbox",
        productionWithEveryGate({
          formation: formationDeps({ pin: "sandbox", paymentRequired: true, maxTotal: 2 }),
        }),
      ],
      [
        "a deployment that does not charge",
        productionWithEveryGate({
          formation: formationDeps({ pin: "production", paymentRequired: false, maxTotal: 2 }),
        }),
      ],
      [
        "no payment config",
        productionWithEveryGate({
          formation: formationDeps({ pin: "production", maxTotal: 2 }),
        }),
      ],
      ["no identity record", productionWithEveryGate({ identity: undefined })],
    ];
    for (const [gate, deployment] of missing)
      expect(await formedDoorOf(deployment), gate).toBe("hidden");
  });

  test("the count is read only once every other gate holds", async () => {
    const count = vi.spyOn(s.companies, "countChargeableFormedLegalBodies");
    expect(await formedDoorOf(productionWithEveryGate({ identity: undefined }))).toBe("hidden");
    expect(count).not.toHaveBeenCalled();
    expect(await formedDoorOf(productionWithEveryGate())).toBe("offered");
    expect(count).toHaveBeenCalledTimes(1);
  });

  test("the cap is read from the create door's deps: companyDeps.maxTotal reached reads cap_reached", async () => {
    formedLegalBody(s.companies);
    const uncapped = formationDeps({ pin: "production", paymentRequired: true });
    const capped = { ...uncapped, companyDeps: { ...uncapped.companyDeps, maxTotal: 1 } };
    expect(await formedDoorOf(productionWithEveryGate({ formation: capped }))).toBe("cap_reached");
    expect(await formedDoorOf(productionWithEveryGate({ formation: uncapped }))).toBe("offered");
  });

  test("with no maxTotal in the deps, nothing caps the door", async () => {
    for (let i = 0; i < 3; i++) formedLegalBody(s.companies);
    const uncapped = formationDeps({ pin: "production", paymentRequired: true });
    expect(await formedDoorOf(productionWithEveryGate({ formation: uncapped }))).toBe("offered");
  });

  test("past the cap, as when FORMATION_MAX_TOTAL is lowered under what is formed: cap_reached", async () => {
    for (let i = 0; i < 3; i++) formedLegalBody(s.companies);
    expect(await formedDoorOf(productionWithEveryGate())).toBe("cap_reached");
  });

  test("FORMATION_MAX_TOTAL's default, ten: offered with nine formed, cap_reached at ten", async () => {
    const maxTotal = loadConfig({
      ARC_TESTNET_RPC_URL: "https://rpc.example",
      PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
    }).formation?.maxTotal;
    expect(maxTotal).toBe(10);
    const formation = formationDeps({ pin: "production", paymentRequired: true, maxTotal });
    for (let i = 0; i < 9; i++) formedLegalBody(s.companies, i % 2 === 0 ? TENANT : OTHER_TENANT);
    expect(await formedDoorOf(productionWithEveryGate({ formation }))).toBe("offered");
    formedLegalBody(s.companies, OTHER_TENANT);
    expect(await formedDoorOf(productionWithEveryGate({ formation }))).toBe("cap_reached");
  });

  test("legalBodyConfigOf is what /config serves", async () => {
    const d = productionWithEveryGate();
    expect(await legalBodiesOf(d)).toEqual(
      legalBodyConfigOf({
        legalBodyOrders: legalBodyOrderDeps(s, { environment: "production", texts: APPROVED }),
        formation: d.formation,
        identity: d.identity,
        access: d.access,
      }),
    );
  });
});

// ── filingWorkingDays ────────────────────────────────────────────────────────────────────────

describe("filingWorkingDays", () => {
  test("FORMATION_FILING_WORKING_DAYS is 5 unless set, and a whole number from 1 to 30", () => {
    expect(loadConfig(BASE).formation?.filingWorkingDays).toBe(5);
    expect(
      loadConfig({ ...BASE, FORMATION_FILING_WORKING_DAYS: "7" }).formation?.filingWorkingDays,
    ).toBe(7);
    expect(
      loadConfig({ ...BASE, FORMATION_FILING_WORKING_DAYS: "30" }).formation?.filingWorkingDays,
    ).toBe(30);
    for (const refused of ["0", "31", "2.5", "five"])
      expect(
        () => loadConfig({ ...BASE, FORMATION_FILING_WORKING_DAYS: refused }),
        refused,
      ).toThrow(/FORMATION_FILING_WORKING_DAYS/);
  });

  test("served from the setting where doola is configured", async () => {
    const formation = formationDeps({ pin: "sandbox", filingWorkingDays: 7 });
    expect((await legalBodiesOf({ environment: "sandbox", formation })).filingWorkingDays).toBe(7);
  });

  test("5 by default: with the setting not passed, and on a deployment with no doola", async () => {
    const formation = formationDeps({ pin: "sandbox" });
    expect((await legalBodiesOf({ environment: "sandbox", formation })).filingWorkingDays).toBe(5);
    expect((await legalBodiesOf({ environment: "sandbox" })).filingWorkingDays).toBe(5);
    expect((await legalBodiesOf(productionWithEveryGate())).filingWorkingDays).toBe(5);
  });
});

// ── declaredCompanyFeeUsdc ───────────────────────────────────────────────────────────────────

describe("declaredCompanyFeeUsdc", () => {
  test("no price set: null, whether or not the deployment charges", async () => {
    const free = await legalBodiesOf({
      environment: "sandbox",
      formation: formationDeps({ pin: "sandbox", paymentRequired: false }),
    });
    const charging = await legalBodiesOf(productionWithEveryGate());
    for (const legalBodies of [free, charging]) {
      expect("declaredCompanyFeeUsdc" in legalBodies).toBe(true);
      expect(legalBodies.declaredCompanyFeeUsdc).toBeNull();
    }
  });

  test("a price set on a deployment that does not charge: the number, and paymentRequired stays false", async () => {
    // The setting, loaded as the server loads it.
    const byoFeeAtomic = loadConfig({ ...BASE, BYO_ATTESTATION_FEE_USDC: "7" }).formation?.payment
      .byoFeeAtomic;
    const legalBodies = await legalBodiesOf({
      environment: "sandbox",
      formation: formationDeps({ pin: "sandbox", paymentRequired: false, byoFeeAtomic }),
      customerCompanies: sandboxCustomerCompanyDeps(s, () => Date.now(), {
        paymentRequired: false,
      }),
    });
    expect(legalBodies.declarations).toBe(true);
    expect(legalBodies.declaredCompanyFeeUsdc).toBe(7);
    expect(legalBodies.paymentRequired).toBe(false);
  });

  test("a deployment that charges: the declared company's price in its field beside paymentRequired true, the formed company's in its own", async () => {
    const body = await configOf(
      productionWithEveryGate({
        formation: formationDeps({
          pin: "production",
          paymentRequired: true,
          maxTotal: 2,
          byoFeeAtomic: 7_000_000n,
        }),
        // The customer company doors of a deployment that charges.
        customerCompanies: customerCompanyDeps(s, () => Date.now()),
      }),
    );
    expect(body.legalBodies.declarations).toBe(true);
    expect(body.legalBodies.declaredCompanyFeeUsdc).toBe(7);
    expect(body.legalBodies.paymentRequired).toBe(true);
    expect(body.formationFeeUsdc).toBe(399);
  });

  test("no payment config, no formation deps, or the feature off: no price", async () => {
    const noPayment = await legalBodiesOf({
      environment: "sandbox",
      formation: formationDeps({ pin: "sandbox" }),
    });
    expect(noPayment.declaredCompanyFeeUsdc).toBeNull();
    expect((await legalBodiesOf({ environment: "sandbox" })).declaredCompanyFeeUsdc).toBeNull();
    // Without the order deps the feature is off: the block carries nothing else, and no other
    // part of the body carries the price, though the payment config sets one.
    const off = await configOf({
      environment: "sandbox",
      featureOff: true,
      formation: formationDeps({
        pin: "sandbox",
        paymentRequired: false,
        byoFeeAtomic: 7_000_000n,
      }),
    });
    expect(off.legalBodies).toEqual({ available: false });
    expect(off.formationFeeUsdc).toBe(399);
    expect(JSON.stringify(off)).not.toContain("declaredCompanyFeeUsdc");
  });
});
