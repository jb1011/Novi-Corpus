/**
 * Where the Guardian lives, at the formed door, its two party doors and the payment of a formed
 * company.
 *
 * Each of the three asks the Guardian's current declaration right after the identity gate
 * (`assertGuardianResidenceAtDoor`): the formed door at step 0, after the access list and the
 * identity record and before the agreement's draft check and the access list's switch; the party
 * doors in their gates, before the body is read. Whether a door asks is `guardianScopeMode` over the
 * pair it serves, the mode it hands the identity gate (`formedDoorEnvironmentOf`) and the switch: on
 * production with the Charter pair it asks; with the October pair, or on a test deployment without
 * the switch, it reads nothing. On a test deployment with the switch the three ask, while the
 * identity gate stays skipped. The rows are read on the deployment's own environment, so a box with
 * the formation provider's production pin on a test network is refused at the identity gate, and the
 * record of declarations is never read there.
 *
 * The payment of a formed company (its settle and its re-quote) asks the same gate first, with the
 * formed door's mode and pair; the cancel never asks.
 *
 * An operator's live exception for a named account lets it through the three doors for exactly the
 * place it names, and for no other.
 *
 * Once a party door has written the party, the address typed is read against the declaration its
 * gate returned (`logPartyAddress`): an address in the declared place writes no line, whatever the
 * place, one in another served place the warning, one in a place not served the CRITICAL line,
 * each with ids only; the answer and the party written are as without the reading. A test fixture
 * party is never read, and where the door asks nothing, nothing is read and nothing is written.
 *
 * The database is real (in memory). Every name, address and nullifier is an invention, the PII key
 * a constant test key, every place a code and every reason a made-up one.
 */
import type DatabaseType from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "../../src/api/errors";
import {
  type CreateCompanyDeps,
  createCompany,
  createFormationParty,
  updateCompanyParty,
} from "../../src/formation/company";
import { DEFAULT_INDUSTRY, companyNameOptions } from "../../src/formation/intake";
import { FORMATION_PRODUCT } from "../../src/formation/payment";
import { parsePiiKey } from "../../src/formation/pii";
import { guardianFactsOf } from "../../src/founder/wiring";
import type { IdentityDeps } from "../../src/identity/state";
import { CUSTOMER_PROVIDER } from "../../src/legalBody/provider";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_LEGAL_TEXTS, type LegalTextSet } from "../../src/legalBody/texts/sets";
import {
  type CompanyRecord,
  SqliteCompanyRepository,
} from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import type { IdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteResidenceRepository } from "../../src/persistence/residenceRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { type FormationPartyInput, FormationPartySchema } from "../../src/policy/agentSpec";
import { withScreening } from "../../src/screening/screen";
import type { ScreeningDeps } from "../../src/screening/wiring";
import type { Hex } from "../../src/types";
import {
  type FormationPaymentDeps,
  cancelFormationPayment,
  requoteFormationPayment,
  settleFormationPayment,
} from "../../src/workflow/formationPayment";
import { OPEN_ACCESS } from "../helpers/accessFixtures";
import { legacyCaller } from "../helpers/accounts";
import {
  identityOver,
  passedIdentityRow,
  recordHuman,
  recordIdentity,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { fakeChain, paymentCfg } from "../helpers/formationPayment";
import { approvedCharterTexts, legalTextsWithStatus } from "../helpers/legalBodyFixtures";
import {
  type DeclaredPlace,
  decideResidence,
  declareResidence,
  recordException,
  unreadResidences,
} from "../helpers/residenceFixtures";
import { clearScreening, clearedAtDoor, formedCreateSubjects } from "../helpers/screeningFixtures";

const TENANT = "0x000000000000000000000000000000000000000A" as const;
const NULLIFIER = "1001";
const NOW = Date.parse("2026-12-07T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const RING = { current: parsePiiKey(Buffer.alloc(32, 4).toString("base64"), "FORMATION_PII_KEY") };
const NAMES = ["Example Works", "Example Labs", "Example Studio"];

const TX: DeclaredPlace = { country: "USA", region: "TX" };
const NC: DeclaredPlace = { country: "USA", region: "NC" };
const GBR: DeclaredPlace = { country: "GBR" };
const ESP: DeclaredPlace = { country: "ESP" };
const FRA: DeclaredPlace = { country: "FRA" };

let db: DatabaseType.Database;
let companies: SqliteCompanyRepository;
let parties: SqliteFormationPartyRepository;
let requests: SqliteFormationRepository;
let payments: SqliteFormationPaymentRepository;
let store: SqliteWorldStore;
let identityRepo: SqliteIdentityRepository;
let identity: IdentityDeps;
let residences: SqliteResidenceRepository;
/** The residence clock: each declaration and decision a minute after the one before. */
let clock: number;
/** Every line written to the console in this test, in the order written. */
let output: string[];

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  companies = new SqliteCompanyRepository(db);
  parties = new SqliteFormationPartyRepository(db);
  requests = new SqliteFormationRepository(db);
  payments = new SqliteFormationPaymentRepository(db);
  store = new SqliteWorldStore(db);
  identityRepo = new SqliteIdentityRepository(db);
  // The blocked set SCREENING_BLOCKED_COUNTRIES defaults to, which the party doors' country rule
  // reads.
  identity = {
    ...identityOver(identityRepo, () => NOW),
    blockedCountries: new Set(["CUB", "IRN", "PRK"]),
  };
  residences = new SqliteResidenceRepository(db);
  clock = NOW - DAY_MS;
  output = [];
  const capture = (...args: unknown[]): void => {
    output.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** A test deployment: the formation provider's sandbox and a test network, the Charter pair, the
 *  record of declarations wired with the switch off, World set for staging, no identity record. */
function sandboxDeps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
  return {
    companies,
    parties,
    requests,
    pin: { provider: "doola", environment: "sandbox" },
    guardianFacts: guardianFactsOf(db),
    legalBodyEnvironment: "sandbox",
    legalTexts: CHARTER_LEGAL_TEXTS,
    guardianScope: { residences, onSandbox: false },
    world: worldFor(store, { environment: "staging" }),
    sandboxSyntheticPii: false,
    maxPerTenant: 10,
    dailyCeiling: 100,
    transaction: (fn) => db.transaction(fn)(),
    now: () => NOW,
    ...over,
  };
}

/** A production deployment that charges, on the Charter pair (its agreement a draft, as built),
 *  with World, the identity record, the record of declarations and the door checks wired. No
 *  access list is wired unless a test passes one, so the formed door ends
 *  `formed_door_not_offered`. */
function prodDeps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
  return sandboxDeps({
    pin: { provider: "doola", environment: "production" },
    legalBodyEnvironment: "production",
    pii: RING,
    world: worldFor(store),
    identity,
    payment: paymentCfg(payments),
    screening: clearScreening(db, () => NOW),
    ...over,
  });
}

/** The same deployment with the pair given in place of the Charter. */
const prodOn = (legalTexts: LegalTextSet, over: Partial<CreateCompanyDeps> = {}) =>
  prodDeps({ legalTexts, ...over });

/** A party of the tenant, as the intake on a test deployment writes one. */
function newParty(): string {
  return parties.create({
    tenantId: TENANT,
    legalFirstName: "Ada",
    legalLastName: "Example",
    email: "ada@example.com",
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

/** The party body a production caller sends: everything but the names, as the schema parses it. */
const PARTY_BODY: FormationPartyInput = FormationPartySchema.parse({
  email: "ada@example.com",
  phone: "+12125550100",
  address: {
    line1: "1 Example Way",
    city: "Cheyenne",
    region: "WY",
    postalCode: "82001",
    country: "USA",
  },
});
/** The same body with typed names, as a test deployment takes it. */
const TYPED_PARTY_BODY: FormationPartyInput = FormationPartySchema.parse({
  ...PARTY_BODY,
  legalFirstName: "Ada",
  legalLastName: "Example",
});
/** The edit a party door writes: another email. */
const EDIT = {
  email: "other@example.com",
  phone: "+12125550100",
  line1: "1 Example Way",
  line2: null,
  city: "Cheyenne",
  region: "WY",
  postalCode: "82001",
  country: "USA",
};

const intake = (partyId: string) => ({
  partyId,
  names: NAMES,
  businessPurpose: "Operating software agents.",
  industryLabel: DEFAULT_INDUSTRY,
  for: "legal_body" as const,
});

/** A legal-body company of the tenant with its party bound (a new one unless given), as the edit
 *  door finds one. */
function formedCompany(partyId: string = newParty()): { companyId: string; partyId: string } {
  const companyId = companies.create({
    tenantId: TENANT,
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
  expect(parties.bindToCompany(partyId, companyId, TENANT)).toBe(true);
  return { companyId, partyId };
}

/** The Guardian's World row: a real credential. */
const human = (): void => recordHuman(store, TENANT, NULLIFIER, NOW - DAY_MS);

/** A passed identity record of the Guardian, written on `environment` (production unless told
 *  otherwise), due for renewal in three years. */
function identified(environment: "sandbox" | "production" = "production"): void {
  if (environment === "production") {
    recordIdentity(identityRepo, TENANT, {
      at: NOW - 30 * DAY_MS,
      expiresAt: NOW + 3 * 365 * DAY_MS,
      nullifier: NULLIFIER,
    });
    return;
  }
  const row = passedIdentityRow(TENANT, {
    at: NOW - 30 * DAY_MS,
    expiresAt: NOW + 3 * 365 * DAY_MS,
    nullifier: NULLIFIER,
  });
  identityRepo.append(
    { ...row, environment: "sandbox" },
    {
      kind: "recorded",
      at: NOW - 30 * DAY_MS,
      actor: "ops.example",
      actorOsUser: "ops",
      reasonCode: null,
      reason: null,
    },
  );
}

/** A verified Guardian: a real human with a passed identity record. */
const verified = (): void => {
  human();
  identified();
};

/** The Guardian declares `place`, on production unless told otherwise. */
function declare(place: DeclaredPlace, environment: "sandbox" | "production" = "production") {
  clock += 60_000;
  return declareResidence(residences, TENANT, place, {
    nullifier: NULLIFIER,
    at: clock,
    environment,
  });
}

/** An operator's decision on the Guardian's latest declaration. */
function decide(decision: "accepted" | "refused") {
  clock += 60_000;
  return decideResidence(residences, TENANT, decision, clock);
}

/** An identity record every read of which throws: the gate on a sandbox never reads it. */
const unreadIdentity = (): IdentityDeps =>
  identityOver(
    new Proxy({} as IdentityRepository, {
      get: (_target, member) => {
        throw new Error(`the identity record was read: ${String(member)}`);
      },
    }),
    () => NOW,
  );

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

/** The refusal of `code`, with its status and its fixed sentence. */
const refusalOf = (code: string, status: number) => ({
  code,
  status,
  message: LEGAL_BODY_SENTENCES[code],
});
const NOT_DECLARED = refusalOf("residence_not_declared", 409);
const NOT_SERVED = refusalOf("residence_not_served", 403);
const UNDER_REVIEW = refusalOf("residence_under_review", 409);
const DRAFT = refusalOf("legal_text_not_approved", 503);
const NOT_OFFERED = refusalOf("formed_door_not_offered", 403);

const idOf = (result: ReturnType<typeof createCompany>): string => {
  if ("error" in result) throw new Error(result.error);
  return result.companyId;
};
const partyIdOf = (result: { partyId: string } | { error: string }): string => {
  if ("error" in result) throw new Error(result.error);
  return result.partyId;
};

const count = (table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Nothing was written by the formed door: no company, no payment, the party still unbound. */
function nothingFormed(partyId: string): void {
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
  expect(count("formation_payments")).toBe(0);
  expect(parties.findOwned(TENANT, partyId)!.companyId).toBeNull();
}

/** The three doors on `deps`, each refused or passed: the formed door's create, the intake of a
 *  party and the edit of a bound party's. What each throws, or `passed`. */
function atTheThreeDoors(deps: CreateCompanyDeps): Record<string, unknown> {
  const partyId = newParty();
  const { companyId } = formedCompany();
  const answer = (fn: () => unknown) => {
    const err = thrown(fn);
    return err === null ? "passed" : { code: err.code, status: err.status, message: err.message };
  };
  const sandbox = deps.pin.environment === "sandbox" && deps.legalBodyEnvironment === "sandbox";
  return {
    formed: answer(() => idOf(createCompany(deps, legacyCaller(TENANT), intake(partyId)))),
    intake: answer(() =>
      partyIdOf(
        createFormationParty(deps, TENANT, { parsed: sandbox ? TYPED_PARTY_BODY : PARTY_BODY }),
      ),
    ),
    edit: answer(() => partyIdOf(updateCompanyParty(deps, TENANT, companyId, EDIT))),
  };
}

// ── production, the Charter pair ─────────────────────────────────────────────────────────────

describe("the formed door on production, on the Charter pair", () => {
  test("a verified Guardian with no declaration: 409 residence_not_declared, nothing written", () => {
    verified();
    const partyId = newParty();
    expect(
      thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
    ).toMatchObject(NOT_DECLARED);
    nothingFormed(partyId);
  });

  test("declared NC: 403 residence_not_served, nothing written", () => {
    verified();
    declare(NC);
    const partyId = newParty();
    expect(
      thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
    ).toMatchObject(NOT_SERVED);
    nothingFormed(partyId);
  });

  test("declared NC then TX: residence_under_review until an operator accepts, then the next check; residence_not_served once refused", () => {
    verified();
    declare(NC);
    declare(TX);
    const partyId = newParty();
    expect(
      thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
    ).toMatchObject(UNDER_REVIEW);
    nothingFormed(partyId);

    decide("accepted");
    expect(
      thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
    ).toMatchObject(DRAFT);

    // Out of scope again, then served again: held again, and this time refused.
    declare(NC);
    declare(TX);
    expect(
      thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
    ).toMatchObject(UNDER_REVIEW);
    decide("refused");
    expect(
      thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
    ).toMatchObject(NOT_SERVED);
    nothingFormed(partyId);
  });

  test("declared TX, or GBR: the next check answers, the draft's 503; with the Charter approved the door still ends formed_door_not_offered; with the access list required, the company is created", () => {
    verified();
    for (const place of [TX, GBR]) {
      declare(place);
      const partyId = newParty();
      expect(
        thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
      ).toMatchObject(DRAFT);
      expect(
        thrown(() =>
          createCompany(prodOn(approvedCharterTexts()), legacyCaller(TENANT), intake(partyId)),
        ),
      ).toMatchObject(NOT_OFFERED);
      nothingFormed(partyId);
    }
    // Every gate met and the access list required with the tenant on it, the door checks'
    // verdicts on the wallet and the names clear: created.
    clearedAtDoor(
      clearScreening(db, () => NOW),
      TENANT,
      formedCreateSubjects(TENANT, NAMES),
    );
    const partyId = newParty();
    const created = createCompany(
      prodOn(approvedCharterTexts(), { access: OPEN_ACCESS }),
      legacyCaller(TENANT),
      intake(partyId),
    );
    expect(companies.find(idOf(created))).toMatchObject({
      purposeKind: "legal_body",
      environment: "production",
      status: "draft",
    });
  });

  test("the order of the gates: not verified is answered before not declared, and not declared before the draft's 503 and before the door checks, whose screeners are never asked", async () => {
    // A real human with no identity record and no declaration: the identity gate answers.
    human();
    const partyId = newParty();
    expect(
      thrown(() => createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId))),
    ).toMatchObject({
      code: "guardian_identity_not_verified",
      status: 403,
    });

    // Verified, the agreement a draft, and the door checks with no verdict yet: run as the route
    // runs the door, through the checks' two passes.
    identified();
    const checks = clearScreening(db, () => NOW);
    const { names, wallets } = checks;
    if (!names || !wallets) throw new Error("clearScreening builds both screeners");
    const screenName = vi.fn(names.screenName);
    const screenWallet = vi.fn(wallets.screenWallet);
    const screening: ScreeningDeps = {
      ...checks,
      names: { ...names, screenName },
      wallets: { ...wallets, screenWallet },
    };
    const run = (deps: CreateCompanyDeps) =>
      withScreening(screening, TENANT, () =>
        createCompany(deps, legacyCaller(TENANT), intake(partyId)),
      );
    await expect(run(prodDeps({ screening }))).rejects.toMatchObject(NOT_DECLARED);
    await expect(
      run(prodOn(approvedCharterTexts(), { screening, access: OPEN_ACCESS })),
    ).rejects.toMatchObject(NOT_DECLARED);
    expect(screenName).not.toHaveBeenCalled();
    expect(screenWallet).not.toHaveBeenCalled();
    nothingFormed(partyId);

    // Declared: the same call goes on to the checks, which ask the screeners, and creates.
    declare(TX);
    const created = await run(prodOn(approvedCharterTexts(), { screening, access: OPEN_ACCESS }));
    expect(companies.find(idOf(created))?.purposeKind).toBe("legal_body");
    expect(screenWallet).toHaveBeenCalled();
    expect(screenName).toHaveBeenCalled();
  });
});

describe("the party doors on production, on the Charter pair", () => {
  test("the intake: no declaration, NC, NC then TX are refused and write no party; accepted, TX and GBR create one with the record's names", () => {
    verified();
    const intakeOf = () =>
      thrown(() => createFormationParty(prodDeps(), TENANT, { parsed: PARTY_BODY }));
    expect(intakeOf()).toMatchObject(NOT_DECLARED);
    declare(NC);
    expect(intakeOf()).toMatchObject(NOT_SERVED);
    declare(TX);
    expect(intakeOf()).toMatchObject(UNDER_REVIEW);
    expect(count("formation_parties")).toBe(0);

    decide("accepted");
    const accepted = partyIdOf(createFormationParty(prodDeps(), TENANT, { parsed: PARTY_BODY }));
    expect(parties.findOwned(TENANT, accepted)).toMatchObject({
      legalFirstName: "Ada",
      legalLastName: "Example",
    });
    for (const place of [TX, GBR]) {
      declare(place);
      expect(intakeOf()).toBeNull();
    }
    expect(count("formation_parties")).toBe(3);
  });

  test("the intake once refused by an operator: 403 residence_not_served, no party written", () => {
    verified();
    declare(NC);
    declare(TX);
    decide("refused");
    expect(
      thrown(() => createFormationParty(prodDeps(), TENANT, { parsed: PARTY_BODY })),
    ).toMatchObject(NOT_SERVED);
    expect(count("formation_parties")).toBe(0);
  });

  test("the edit: no declaration, NC, and NC then TX are refused and nothing moves; TX accepted, and GBR, move the party", () => {
    verified();
    const { companyId, partyId } = formedCompany();
    const editOf = () => thrown(() => updateCompanyParty(prodDeps(), TENANT, companyId, EDIT));
    expect(editOf()).toMatchObject(NOT_DECLARED);
    declare(NC);
    expect(editOf()).toMatchObject(NOT_SERVED);
    declare(TX);
    expect(editOf()).toMatchObject(UNDER_REVIEW);
    expect(parties.findOwned(TENANT, partyId)!.email).toBe("ada@example.com");

    decide("accepted");
    expect(partyIdOf(updateCompanyParty(prodDeps(), TENANT, companyId, EDIT))).toBe(partyId);
    expect(parties.findOwned(TENANT, partyId)!.email).toBe(EDIT.email);
    declare(GBR);
    expect(
      partyIdOf(
        updateCompanyParty(prodDeps(), TENANT, companyId, { ...EDIT, email: "third@example.com" }),
      ),
    ).toBe(partyId);
    expect(parties.findOwned(TENANT, partyId)!.email).toBe("third@example.com");
  });

  test("the order of the gates at both: not verified before not declared; not declared before the body is read", () => {
    human();
    const { companyId, partyId } = formedCompany();
    expect(
      thrown(() => createFormationParty(prodDeps(), TENANT, { parsed: PARTY_BODY })),
    ).toMatchObject({ code: "guardian_identity_not_verified", status: 403 });
    expect(thrown(() => updateCompanyParty(prodDeps(), TENANT, companyId, EDIT))).toMatchObject({
      code: "guardian_identity_not_verified",
      status: 403,
    });

    identified();
    // A body the intake would refuse (typed names) and an address in a blocked country: the
    // declaration is asked first.
    const blocked = { ...EDIT, country: "IRN" };
    expect(
      thrown(() => createFormationParty(prodDeps(), TENANT, { parsed: TYPED_PARTY_BODY })),
    ).toMatchObject(NOT_DECLARED);
    expect(
      thrown(() =>
        createFormationParty(prodDeps(), TENANT, {
          parsed: { ...PARTY_BODY, address: { ...PARTY_BODY.address, country: "IRN" } },
        }),
      ),
    ).toMatchObject(NOT_DECLARED);
    expect(thrown(() => updateCompanyParty(prodDeps(), TENANT, companyId, blocked))).toMatchObject(
      NOT_DECLARED,
    );
    expect(count("formation_parties")).toBe(1);
    expect(parties.findOwned(TENANT, partyId)!.country).toBe("USA");

    // Declared in scope: the country rule of the screening answers the blocked address.
    declare(TX);
    expect(thrown(() => updateCompanyParty(prodDeps(), TENANT, companyId, blocked))).toMatchObject({
      code: "country_not_served",
      status: 403,
    });
  });
});

describe("an operator's exception for a named account, on production, on the Charter pair", () => {
  test("an exception for ESP and a declaration of FRA: the three doors answer residence_not_served; a declaration of ESP goes on to each door's next check", () => {
    verified();
    recordException(residences, TENANT, ESP);
    declare(FRA);
    expect(atTheThreeDoors(prodDeps())).toEqual({
      formed: NOT_SERVED,
      intake: NOT_SERVED,
      edit: NOT_SERVED,
    });
    declare(ESP);
    expect(atTheThreeDoors(prodDeps())).toEqual({
      formed: DRAFT,
      intake: "passed",
      edit: "passed",
    });
    // Withdrawn: from the next request, nothing new starts from that place.
    recordException(residences, TENANT, ESP, "withdrawn");
    expect(atTheThreeDoors(prodDeps())).toEqual({
      formed: NOT_SERVED,
      intake: NOT_SERVED,
      edit: NOT_SERVED,
    });
  });
});

// ── where nothing is asked ───────────────────────────────────────────────────────────────────

describe("where the door asks nothing, the record of declarations is never read", () => {
  test("production deps on the October pair (its agreement approved): the three doors go on as before, with a record that throws on any read", () => {
    verified();
    expect(
      atTheThreeDoors(
        prodOn(legalTextsWithStatus({ agreement: "approved" }), {
          guardianScope: { residences: unreadResidences(), onSandbox: false },
        }),
      ),
    ).toEqual({ formed: NOT_OFFERED, intake: "passed", edit: "passed" });
  });

  test("a test deployment without the switch, on the Charter pair: the three doors go on as before", () => {
    human();
    expect(
      atTheThreeDoors(
        sandboxDeps({ guardianScope: { residences: unreadResidences(), onSandbox: false } }),
      ),
    ).toEqual({ formed: "passed", intake: "passed", edit: "passed" });
  });

  test("a party door on a production door handed no pair throws the wiring fault, as the formed door does; on a test deployment without the switch it asks nothing", () => {
    verified();
    const fault = "formation: the party doors need the pair of legal texts this deployment serves";
    const deps = prodDeps({
      legalTexts: undefined,
      guardianScope: { residences: unreadResidences(), onSandbox: false },
    });
    const { companyId } = formedCompany();
    expect(() => createFormationParty(deps, TENANT, { parsed: PARTY_BODY })).toThrow(fault);
    expect(() => updateCompanyParty(deps, TENANT, companyId, EDIT)).toThrow(fault);
    // No party written, the bound one unchanged.
    expect(count("formation_parties")).toBe(1);
    expect(parties.findByCompanyId(companyId)!.email).toBe("ada@example.com");
    expect(() => createCompany(deps, legacyCaller(TENANT), intake(newParty()))).toThrow(
      "formation: the formed door needs the pair of legal texts this deployment serves",
    );

    // A test deployment without the switch: both party doors pass, the record never read.
    const off = sandboxDeps({
      legalTexts: undefined,
      guardianScope: { residences: unreadResidences(), onSandbox: false },
    });
    expect(
      partyIdOf(createFormationParty(off, TENANT, { parsed: TYPED_PARTY_BODY })),
    ).toBeDefined();
    expect(partyIdOf(updateCompanyParty(off, TENANT, companyId, EDIT))).toBeDefined();

    // The same with the switch: both throw.
    const on = sandboxDeps({
      legalTexts: undefined,
      guardianScope: { residences: unreadResidences(), onSandbox: true },
    });
    expect(() => createFormationParty(on, TENANT, { parsed: TYPED_PARTY_BODY })).toThrow(fault);
    expect(() =>
      updateCompanyParty(on, TENANT, companyId, { ...EDIT, email: "third@example.com" }),
    ).toThrow(fault);
  });
});

// ── a test deployment with the switch ────────────────────────────────────────────────────────

describe("a test deployment with LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX", () => {
  test("the formed door and the two party doors ask the declaration, while the identity gate stays skipped", () => {
    human();
    const deps = sandboxDeps({
      identity: unreadIdentity(),
      guardianScope: { residences, onSandbox: true },
    });
    expect(atTheThreeDoors(deps)).toEqual({
      formed: NOT_DECLARED,
      intake: NOT_DECLARED,
      edit: NOT_DECLARED,
    });

    // A declaration written on a test deployment is read there.
    declare(NC, "sandbox");
    expect(atTheThreeDoors(deps)).toEqual({
      formed: NOT_SERVED,
      intake: NOT_SERVED,
      edit: NOT_SERVED,
    });
    declare(TX, "sandbox");
    decide("accepted");
    expect(atTheThreeDoors(deps)).toEqual({ formed: "passed", intake: "passed", edit: "passed" });
  });

  test("a declaration written on production is not the test deployment's", () => {
    human();
    declare(TX, "production");
    const deps = sandboxDeps({ guardianScope: { residences, onSandbox: true } });
    expect(atTheThreeDoors(deps)).toEqual({
      formed: NOT_DECLARED,
      intake: NOT_DECLARED,
      edit: NOT_DECLARED,
    });
  });
});

// ── the formation provider's production pin on a test network ────────────────────────────────

describe("a box with the formation provider's production pin on a test network", () => {
  test("its formed door and party doors run as production and are refused at the identity gate: a record written there is a test record, and the declarations are never read", () => {
    human();
    // The identity record of this box is written as its deployment's: a test record.
    identified("sandbox");
    for (const onSandbox of [false, true]) {
      const deps = sandboxDeps({
        pin: { provider: "doola", environment: "production" },
        legalBodyEnvironment: "sandbox",
        pii: RING,
        world: worldFor(store),
        identity,
        payment: paymentCfg(payments),
        screening: clearScreening(db, () => NOW),
        legalTexts: approvedCharterTexts(),
        guardianScope: { residences: unreadResidences(), onSandbox },
      });
      const refused = {
        code: "guardian_identity_not_verified",
        status: 403,
        message: "the guardian must complete identity verification first, in the browser",
      };
      expect(atTheThreeDoors(deps), `switch ${onSandbox}`).toEqual({
        formed: refused,
        intake: refused,
        edit: refused,
      });
    }
  });
});

// ── a wiring fault ───────────────────────────────────────────────────────────────────────────

describe("a door that asks and holds no record of declarations", () => {
  test("is a wiring fault: the three doors throw rather than let anyone through, and write nothing", () => {
    verified();
    const deps = prodDeps({ guardianScope: undefined });
    const partyId = newParty();
    const { companyId } = formedCompany();
    for (const run of [
      () => createCompany(deps, legacyCaller(TENANT), intake(partyId)),
      () => createFormationParty(deps, TENANT, { parsed: PARTY_BODY }),
      () => updateCompanyParty(deps, TENANT, companyId, EDIT),
    ])
      expect(run).toThrow(/holds no record of the declarations/);
    // The two parties of the fixture, the party still unbound, the bound one unchanged, and the
    // fixture's company alone.
    expect(count("formation_parties")).toBe(2);
    expect(parties.findOwned(TENANT, partyId)!.companyId).toBeNull();
    expect(parties.findByCompanyId(companyId)!.email).toBe("ada@example.com");
    expect(companies.listByTenant(TENANT).map((c) => c.companyId)).toEqual([companyId]);
    expect(count("formation_payments")).toBe(0);
  });
});

// ── the payment of a formed company ──────────────────────────────────────────────────────────

describe("the payment of a formed company", () => {
  /** Two days after the create: the wallet's verdict is due again, so a payment that reached the
   *  door checks would ask the wallet screener. */
  const LATER = NOW + 2 * DAY_MS;
  /** A signature no case here reads: each is answered before it, or by the quote's clock. */
  const SIGNED = { signature: `0x${"11".repeat(65)}` as Hex, from: TENANT };

  /** The production deps of the create door the payment reads: the Charter approved, the access
   *  list on with everyone on it. */
  const charterDeps = (over: Partial<CreateCompanyDeps> = {}) =>
    prodOn(approvedCharterTexts(), { access: OPEN_ACCESS, ...over });

  /** The door checks of the payment, on the later clock, their two screeners counted. */
  function countedScreening(): { screening: ScreeningDeps; asked: () => number } {
    const checks = clearScreening(db, () => LATER);
    const { names, wallets } = checks;
    if (!names || !wallets) throw new Error("clearScreening builds both screeners");
    const screenName = vi.fn(names.screenName);
    const screenWallet = vi.fn(wallets.screenWallet);
    return {
      screening: {
        ...checks,
        names: { ...names, screenName },
        wallets: { ...wallets, screenWallet },
      },
      asked: () => screenName.mock.calls.length + screenWallet.mock.calls.length,
    };
  }

  /** The payment doors' deps over a fake chain, as `payer` builds them in
   *  test/screening/doorsFormed.test.ts, with `companyDeps` the test's own, on the later clock. */
  function payer(companyDeps: FormationPaymentDeps["companyDeps"]) {
    const chain = fakeChain({ blockTimestamp: Math.floor(LATER / 1000) });
    const runner: FormationPaymentDeps = {
      companies,
      payment: paymentCfg(payments),
      executor: chain.executor,
      transaction: <T>(fn: () => T) => db.transaction(fn)(),
      companyDeps,
      now: () => LATER,
    };
    return { runner, chain };
  }

  /** A verified Guardian who declared TX and created a formed company through the door: a draft
   *  with a live quote. */
  function createdInScope(): CompanyRecord {
    verified();
    declare(TX);
    clearedAtDoor(
      clearScreening(db, () => NOW),
      TENANT,
      formedCreateSubjects(TENANT, NAMES),
    );
    const company = companies.find(
      idOf(createCompany(charterDeps(), legacyCaller(TENANT), intake(newParty()))),
    );
    if (company === undefined) throw new Error("the company was not created");
    expect(company.status).toBe("draft");
    expect(payments.findLive(company.companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
    return company;
  }

  /** A draft company of the tenant written by the fixture, with no quote: a formed legal-body
   *  company on production unless told otherwise. */
  function writtenCompany(
    over: Partial<Pick<CompanyRecord, "provider" | "purposeKind" | "environment">> = {},
  ): CompanyRecord {
    const companyId = companies.create({
      tenantId: TENANT,
      status: "draft",
      provider: "doola",
      environment: "production",
      synthetic: false,
      nameOptions: companyNameOptions(...NAMES),
      businessPurpose: "Operating software agents.",
      industryLabel: DEFAULT_INDUSTRY,
      intakeSynthesized: false,
      purposeKind: "legal_body",
      ...over,
    });
    return companies.find(companyId)!;
  }

  const NO_PAYMENT = { ok: false, reason: "no live payment for this company" };
  const NOT_CHECKED = { ok: false, reason: "this company has not passed its check yet" };

  test("a Guardian who created the company in scope and has since declared NC: the settle and the re-quote answer 403 residence_not_served before the door checks, and nothing moves", async () => {
    const company = createdInScope();
    declare(NC);
    const { screening, asked } = countedScreening();
    const { runner, chain } = payer(charterDeps({ screening }));

    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).rejects.toMatchObject(NOT_SERVED);
    expect(
      thrown(() => requoteFormationPayment(runner, company, legacyCaller(TENANT))),
    ).toMatchObject(NOT_SERVED);
    expect(payments.findLive(company.companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
    expect(companies.find(company.companyId)?.status).toBe("draft");
    expect(asked()).toBe(0);
    expect(chain.sent).toHaveLength(0);
  });

  test("then TX again: held, 409 residence_under_review at both; once an operator accepts, the settle goes on to the door checks and its next answer, and the re-quote to its own", async () => {
    const company = createdInScope();
    declare(NC);
    declare(TX);
    const { screening, asked } = countedScreening();
    const { runner, chain } = payer(charterDeps({ screening }));

    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).rejects.toMatchObject(UNDER_REVIEW);
    expect(
      thrown(() => requoteFormationPayment(runner, company, legacyCaller(TENANT))),
    ).toMatchObject(UNDER_REVIEW);
    expect(asked()).toBe(0);

    decide("accepted");
    // The door checks ask the wallet again (its verdict is two days old), then the quote's own
    // clock answers: no residence code.
    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).resolves.toMatchObject({
      ok: false,
      reason: expect.stringContaining("this quote has expired"),
    });
    expect(asked()).toBeGreaterThan(0);
    expect(requoteFormationPayment(runner, company, legacyCaller(TENANT))).toEqual({
      ok: false,
      reason: "this company already has a live quote",
    });
    expect(chain.sent).toHaveLength(0);
  });

  test("a Guardian who created the company in scope and has since declared ESP, let through for ESP by an operator's exception: the settle goes on to the door checks and its next answer, and the re-quote to its own; once withdrawn, 403 residence_not_served at both", async () => {
    const company = createdInScope();
    declare(ESP);
    recordException(residences, TENANT, ESP);
    const { screening, asked } = countedScreening();
    const { runner, chain } = payer(charterDeps({ screening }));

    // The door checks ask the wallet again (its verdict is two days old), then the quote's own
    // clock answers: no residence code.
    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).resolves.toMatchObject({
      ok: false,
      reason: expect.stringContaining("this quote has expired"),
    });
    expect(asked()).toBeGreaterThan(0);
    expect(requoteFormationPayment(runner, company, legacyCaller(TENANT))).toEqual({
      ok: false,
      reason: "this company already has a live quote",
    });

    // Withdrawn: from the next request, neither settles nor takes a new quote.
    recordException(residences, TENANT, ESP, "withdrawn");
    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).rejects.toMatchObject(NOT_SERVED);
    expect(
      thrown(() => requoteFormationPayment(runner, company, legacyCaller(TENANT))),
    ).toMatchObject(NOT_SERVED);
    expect(payments.findLive(company.companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
    expect(chain.sent).toHaveLength(0);
  });

  test("no declaration at all, a company row written by the fixture: both answer 409 residence_not_declared", async () => {
    verified();
    const company = writtenCompany();
    const { runner } = payer(charterDeps());

    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).rejects.toMatchObject(NOT_DECLARED);
    expect(
      thrown(() => requoteFormationPayment(runner, company, legacyCaller(TENANT))),
    ).toMatchObject(NOT_DECLARED);
  });

  test("production deps on the October pair, with a record that throws on any read: both go on as before", async () => {
    verified();
    const company = writtenCompany();
    const { runner } = payer(
      prodOn(legalTextsWithStatus({ agreement: "approved" }), {
        access: OPEN_ACCESS,
        guardianScope: { residences: unreadResidences(), onSandbox: false },
      }),
    );

    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).resolves.toEqual(NO_PAYMENT);
    expect(requoteFormationPayment(runner, company, legacyCaller(TENANT))).toMatchObject({
      ok: true,
    });
  });

  test("a company for agents and a customer's own company, on the Charter with a record that throws on any read: never asked", async () => {
    verified();
    const forAgents = writtenCompany({ purposeKind: "agent" });
    const customers = writtenCompany({ provider: CUSTOMER_PROVIDER });
    const { runner } = payer(
      charterDeps({ guardianScope: { residences: unreadResidences(), onSandbox: false } }),
    );

    await expect(
      settleFormationPayment(runner, forAgents, legacyCaller(TENANT), SIGNED),
    ).resolves.toEqual(NO_PAYMENT);
    expect(requoteFormationPayment(runner, forAgents, legacyCaller(TENANT))).toMatchObject({
      ok: true,
    });
    await expect(
      settleFormationPayment(runner, customers, legacyCaller(TENANT), SIGNED),
    ).resolves.toEqual(NOT_CHECKED);
    expect(requoteFormationPayment(runner, customers, legacyCaller(TENANT))).toEqual(NOT_CHECKED);
  });

  test("the cancel never asks: for the Guardian of the first case after NC, it gives its own answer", async () => {
    const company = createdInScope();
    declare(NC);
    const { runner } = payer(charterDeps());

    const answer = await cancelFormationPayment(runner, company, { signature: SIGNED.signature });
    expect(answer).toEqual({
      ok: false,
      reason: "the cancellation must be signed by this company's guardian wallet",
    });
    expect(payments.findLive(company.companyId, FORMATION_PRODUCT)?.status).toBe("quoted");
  });

  test("a test deployment: with the switch, both ask (409 residence_not_declared); without it, and a record that throws on any read, neither asks", async () => {
    human();
    const company = writtenCompany({ environment: "sandbox" });

    const asking = payer(sandboxDeps({ guardianScope: { residences, onSandbox: true } })).runner;
    await expect(
      settleFormationPayment(asking, company, legacyCaller(TENANT), SIGNED),
    ).rejects.toMatchObject(NOT_DECLARED);
    expect(
      thrown(() => requoteFormationPayment(asking, company, legacyCaller(TENANT))),
    ).toMatchObject(NOT_DECLARED);

    const off = payer(
      sandboxDeps({ guardianScope: { residences: unreadResidences(), onSandbox: false } }),
    ).runner;
    await expect(
      settleFormationPayment(off, company, legacyCaller(TENANT), SIGNED),
    ).resolves.toEqual(NO_PAYMENT);
    expect(requoteFormationPayment(off, company, legacyCaller(TENANT))).toMatchObject({ ok: true });
  });

  test("the create door's deps with a production pin and no pair: both throw the wiring fault, never a silent pass", async () => {
    verified();
    const company = writtenCompany();
    const { runner } = payer(prodDeps({ legalTexts: undefined }));
    const fault =
      "formation: the payment of a formed company needs the pair of legal texts this deployment serves";

    await expect(
      settleFormationPayment(runner, company, legacyCaller(TENANT), SIGNED),
    ).rejects.toThrow(fault);
    expect(() => requoteFormationPayment(runner, company, legacyCaller(TENANT))).toThrow(fault);
  });
});

// ── the address typed for a filing, read against where the Guardian lives ───────────────────

describe("the address typed for a filing, read against where the Guardian lives", () => {
  /** An address as a caller types it for a filing: the party body's `address`. */
  interface TypedAddress {
    line1: string;
    line2?: string;
    city: string;
    region?: string;
    postalCode: string;
    country: string;
  }

  /** Each address a door reads against a declared TX, and the line it writes. */
  const READINGS: { reading: string; address: TypedAddress; line: "none" | LineOf }[] = [
    {
      reading: "same: the state in full",
      address: {
        line1: "12 Pecan Street",
        line2: "Unit 4",
        city: "Austin",
        region: "Texas",
        postalCode: "73301",
        country: "USA",
      },
      line: "none",
    },
    {
      reading: "differs: another state",
      address: {
        line1: "9 Larkspur Lane",
        city: "Laramie",
        region: "wy",
        postalCode: "82070",
        country: "USA",
      },
      line: "differs",
    },
    {
      reading: "differs: another country",
      address: { line1: "7 Harbour Row", city: "Bristol", postalCode: "BS9 9ZZ", country: "GBR" },
      line: "differs",
    },
    {
      reading: "not_served: a state left out",
      address: {
        line1: "3 Magnolia Court",
        city: "Raleigh",
        region: "N.C.",
        postalCode: "27601",
        country: "USA",
      },
      line: "not_served",
    },
    {
      reading: "not_served: a state that cannot be read",
      address: {
        line1: "5 Maple Crescent",
        city: "Kingsford",
        region: "Ontario",
        postalCode: "73344",
        country: "USA",
      },
      line: "not_served",
    },
  ];

  type LineOf = "differs" | "not_served";

  /** The line of each reading, as written: the event, the time, the level, the tenant cut to ten
   *  characters and the party's id. Nothing else. */
  const LINES: Record<LineOf, (partyId: string) => Record<string, unknown>> = {
    differs: (partyId) => ({
      opslog: "guardian_residence_party_differs",
      at: expect.any(String),
      level: "warn",
      tenant: TENANT.slice(0, 10),
      partyId,
    }),
    not_served: (partyId) => ({
      opslog: "guardian_residence_party_not_served",
      at: expect.any(String),
      level: "error",
      severity: "CRITICAL",
      tenant: TENANT.slice(0, 10),
      partyId,
    }),
  };

  /** The places in play, as codes: the one declared and every one an address here reads. */
  const PLACE_CODES = ["USA", "GBR", "TX", "WY", "NC"];

  /** An id the doors write (a party's, a company's): never a word of an address. */
  const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

  /** What `fn` answers, and the lines written while it ran. */
  function written<T>(fn: () => T): { answer: T; lines: string[] } {
    const from = output.length;
    const answer = fn();
    return { answer, lines: output.slice(from) };
  }

  /** The reading's lines among `lines`. */
  const readingLines = (lines: string[]): Record<string, unknown>[] =>
    lines
      .filter((line) => line.startsWith('{"opslog":"guardian_residence_party'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  /** The party's columns a door writes from `address`. */
  const fieldsOf = (address: TypedAddress) => ({
    email: "ada@example.com",
    phone: "+12125550100",
    line1: address.line1,
    line2: address.line2 ?? null,
    city: address.city,
    region: address.region ?? null,
    postalCode: address.postalCode,
    country: address.country,
  });

  /** `lines` hold the reading's line for `partyId` (none for `none`) and nothing else of it, and
   *  no line holds a place's code, a value typed or a word of one, once its time and ids are
   *  set aside. */
  function expectRead(
    lines: string[],
    partyId: string,
    line: "none" | LineOf,
    address: TypedAddress,
    reading: string,
  ): void {
    expect(readingLines(lines), reading).toEqual(line === "none" ? [] : [LINES[line](partyId)]);
    const typed = Object.values(address);
    const words = typed.flatMap((value) => value.split(/\s+/)).filter((word) => word.length >= 3);
    for (const text of lines) {
      const bare = text.replace(/"at":"[^"]*"/g, "").replace(ID, "");
      for (const value of [...PLACE_CODES, ...typed, ...words])
        expect(bare, `${reading}: ${value}`).not.toContain(value);
    }
  }

  /** Each address of READINGS at the intake and at the edit of a bound party, on `deps`: the
   *  answer and the party written are the door's, and the lines are `read`'s (the reading's, or
   *  none at all). `typedNames`: the intake's body carries the names, as a test deployment
   *  takes it. */
  function readAtBothDoors(
    deps: CreateCompanyDeps,
    o: { typedNames: boolean; read: boolean },
  ): void {
    for (const { reading, address, line } of READINGS) {
      const expected = o.read ? line : "none";
      const body = FormationPartySchema.parse({
        email: "ada@example.com",
        phone: "+12125550100",
        address,
        ...(o.typedNames ? { legalFirstName: "Ada", legalLastName: "Example" } : {}),
      });
      const intake = written(() => createFormationParty(deps, TENANT, { parsed: body }));
      expect(intake.answer, reading).toEqual({ partyId: expect.any(String) });
      const partyId = partyIdOf(intake.answer);
      // The address is written as it was typed.
      expect(parties.findOwned(TENANT, partyId), reading).toMatchObject(fieldsOf(address));
      expectRead(intake.lines, partyId, expected, address, reading);

      const { companyId, partyId: bound } = formedCompany();
      const edit = written(() => updateCompanyParty(deps, TENANT, companyId, fieldsOf(address)));
      expect(edit.answer, reading).toEqual({ partyId: bound });
      expect(parties.findOwned(TENANT, bound), reading).toMatchObject(fieldsOf(address));
      expectRead(edit.lines, bound, expected, address, reading);
    }
  }

  test("on production, on the Charter pair: at the intake and the edit, an address in the declared place writes no line, one in another served place the warning, one in a place not served the CRITICAL line, ids only; the answer and the party written are the door's", () => {
    verified();
    declare(TX);
    readAtBothDoors(prodDeps(), { typedNames: false, read: true });
  });

  test("with an operator's live exception and a declaration of ESP: an address in ESP is written with no line; one in FRA writes the CRITICAL line as before; one in GBR the warning", () => {
    verified();
    recordException(residences, TENANT, ESP);
    declare(ESP);
    const spain: TypedAddress = {
      line1: "4 Calle Ejemplo",
      city: "Madrid",
      region: "Madrid",
      postalCode: "28001",
      country: "ESP",
    };
    const france: TypedAddress = {
      line1: "8 Rue Exemple",
      city: "Lyon",
      postalCode: "69001",
      country: "FRA",
    };
    const britain: TypedAddress = {
      line1: "7 Harbour Row",
      city: "Bristol",
      postalCode: "BS9 9ZZ",
      country: "GBR",
    };
    for (const [address, line] of [
      [spain, "none"],
      [france, "not_served"],
      [britain, "differs"],
    ] as const) {
      const body = FormationPartySchema.parse({
        email: "ada@example.com",
        phone: "+12125550100",
        address,
      });
      const intake = written(() => createFormationParty(prodDeps(), TENANT, { parsed: body }));
      const partyId = partyIdOf(intake.answer);
      expect(parties.findOwned(TENANT, partyId), address.country).toMatchObject(fieldsOf(address));
      expect(readingLines(intake.lines), address.country).toEqual(
        line === "none" ? [] : [LINES[line](partyId)],
      );

      const { companyId, partyId: bound } = formedCompany();
      const edit = written(() =>
        updateCompanyParty(prodDeps(), TENANT, companyId, fieldsOf(address)),
      );
      expect(edit.answer, address.country).toEqual({ partyId: bound });
      expect(parties.findOwned(TENANT, bound), address.country).toMatchObject(fieldsOf(address));
      expect(readingLines(edit.lines), address.country).toEqual(
        line === "none" ? [] : [LINES[line](bound)],
      );
    }
  });

  test("on a test deployment with the switch: the same, the identity record never read", () => {
    human();
    declare(TX, "sandbox");
    readAtBothDoors(
      sandboxDeps({ identity: unreadIdentity(), guardianScope: { residences, onSandbox: true } }),
      { typedNames: true, read: true },
    );
  });

  test("a test fixture party writes nothing: the shortcut of a deployment that takes test parties is not read, and the edit of a fixture is refused as before", () => {
    human();
    declare(TX, "sandbox");
    const fixtures = sandboxDeps({
      sandboxSyntheticPii: true,
      identity: unreadIdentity(),
      guardianScope: { residences, onSandbox: true },
    });
    // The fixture's address is in WY: read against TX, it would differ.
    const shortcut = written(() => createFormationParty(fixtures, TENANT, { synthetic: true }));
    const partyId = partyIdOf(shortcut.answer);
    expect(parties.findOwned(TENANT, partyId)).toMatchObject({
      synthetic: true,
      region: "WY",
      country: "USA",
    });
    expect(readingLines(shortcut.lines)).toEqual([]);

    // The fixture bound to a company: its edit is refused, on either kind of test deployment, and
    // nothing is read or written.
    const { companyId } = formedCompany(partyId);
    const edit = READINGS[1]!.address;
    for (const deps of [fixtures, { ...fixtures, sandboxSyntheticPii: false }]) {
      const refused = written(() => updateCompanyParty(deps, TENANT, companyId, fieldsOf(edit)));
      expect(refused.answer).toHaveProperty("error");
      expect(readingLines(refused.lines)).toEqual([]);
    }
    expect(parties.findByCompanyId(companyId)).toMatchObject({ region: "WY", synthetic: true });
  });

  test("where the door asks nothing, nothing is read and nothing is written: production deps on the October pair, and a test deployment without the switch, each with a record that throws on any read", () => {
    verified();
    readAtBothDoors(
      prodOn(legalTextsWithStatus({ agreement: "approved" }), {
        guardianScope: { residences: unreadResidences(), onSandbox: false },
      }),
      { typedNames: false, read: false },
    );
    readAtBothDoors(
      sandboxDeps({ guardianScope: { residences: unreadResidences(), onSandbox: false } }),
      { typedNames: true, read: false },
    );
  });
});
