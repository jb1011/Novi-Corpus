/**
 * The access list at the four doors that start something: the declared company (its statement
 * message and its creation), the order, the formed company and a new party of a formed company.
 *
 * Where the list is required, the list is the first gate of each: an account that is not on it is
 * answered `access_by_invitation`, 403, with the table's sentence, before World ID, the identity
 * record, the texts or the checks are read, and nothing of its request is written. Where it is not
 * required, no door reads it. A removal stops what is new and touches nothing that exists: the
 * edit of an existing company's party and the read of an existing order go on as before. And the
 * app refuses to build when a mounted door (the four above, or the identity check) does not hold
 * the app's own list where either of the two is required.
 *
 * Each door on production (and the party door on a sandbox too), with real World rows and
 * identity records, the approved texts, over a real in-memory database. Every key is one of
 * anvil's published test accounts, never a real wallet, and every name and number is made up.
 */
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccessDeps } from "../../src/access/access";
import type { IdentityProviderClient } from "../../src/adapters/stripe/identityClient";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { ApiError } from "../../src/errors";
import {
  type CompanyIntakeInput,
  type CreateCompanyDeps,
  createCompany,
  createFormationParty,
  updateCompanyParty,
} from "../../src/formation/company";
import { DEFAULT_INDUSTRY } from "../../src/formation/intake";
import { guardianFactsOf } from "../../src/founder/wiring";
import type { IdentitySessionDeps } from "../../src/identity/sessions";
import type { IdentityDeps } from "../../src/identity/state";
import {
  type CustomerCompanyDeps,
  type CustomerCompanyInput,
  createCustomerCompany,
  prepareCustomerStatement,
} from "../../src/legalBody/customerCompany";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { buildStatementMessage, statementTypedDataWire } from "../../src/legalBody/statement";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteIdentitySessionRepository } from "../../src/persistence/identitySessionRepository";
import type { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import { FormationPartySchema } from "../../src/policy/agentSpec";
import { withScreening } from "../../src/screening/screen";
import { subjectKey } from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { TaskTracker } from "../../src/util/taskTracker";
import { listedOnly } from "../helpers/accessFixtures";
import { legacyCaller, sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  APPROVED,
  CHAIN_ID,
  DECLARANT_OF_RECORD,
  FACTORY,
  type Signer,
  TEST_PII_RING,
  customerCompanyDeps,
  identityOver,
  recordHuman,
  recordIdentity,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { paymentCfg } from "../helpers/formationPayment";
import {
  JWT_SECRET,
  type LegalBodyStores,
  answerOf,
  appendCheck,
  call,
  customerCompany,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { clearScreening, runWithClearChecks } from "../helpers/screeningFixtures";

const DAY = 24 * 60 * 60 * 1000;

/** The account on the list, and the one that is not: anvil's published accounts #2 and #3. */
const LISTED_SIGNER = ANVIL_ACCOUNT_2;
const UNLISTED_SIGNER = ANVIL_ACCOUNT_3;
const LISTED = LISTED_SIGNER.address;
const UNLISTED = UNLISTED_SIGNER.address;
const NULLIFIER: Record<Address, string> = { [LISTED]: "7001", [UNLISTED]: "7002" };

/** A declaration as a production caller types it: the title, never the declarant's name. */
const TYPED = {
  declarantTitle: "Manager",
  companyName: "Example Holdings LLC",
  filingNumber: "TEST-0001",
};

/** Three name options of a formed company, without an entity ending. */
const NAMES = ["Example Works", "Example Labs", "Example Studio"];

/** A party body as a production caller sends it: everything but the names. */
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
/** The same body as a sandbox door takes it: the names typed. */
const SANDBOX_PARTY = { ...PARTY, legalFirstName: "Ada", legalLastName: "Example" };

const REFUSED = {
  code: "access_by_invitation",
  status: 403,
  message: LEGAL_BODY_SENTENCES.access_by_invitation,
};

let s: LegalBodyStores;
let clock: { now: number };
let parties: SqliteFormationPartyRepository;
let requests: SqliteFormationRepository;
let payments: SqliteFormationPaymentRepository;
let identityRepo: SqliteIdentityRepository;
let identity: IdentityDeps;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  // The real time, to the second: the database's own clock dates the rows the caps count.
  clock = { now: Math.floor(Date.now() / 1000) * 1000 };
  parties = new SqliteFormationPartyRepository(db);
  requests = new SqliteFormationRepository(db);
  payments = new SqliteFormationPaymentRepository(db);
  identityRepo = new SqliteIdentityRepository(db);
  identity = identityOver(identityRepo, () => clock.now);
  // A created company and a written party each write an ops line: kept off stdout here.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

/** The account of `wallet` (its legacy id unless `account` is given) is a real human with a
 *  passed identity record. */
function verified(wallet: Address, account: string = wallet): void {
  recordHuman(s.store, account, NULLIFIER[wallet]!, clock.now - DAY);
  recordIdentity(identityRepo, account, {
    at: clock.now - 30 * DAY,
    expiresAt: clock.now + 3 * 365 * DAY,
    nullifier: NULLIFIER[wallet]!,
  });
}

/** The declared door of a production deployment that charges, the checks answering clear. */
function declaredDeps(
  access: AccessDeps | undefined,
  over: Partial<CustomerCompanyDeps> = {},
): CustomerCompanyDeps {
  return customerCompanyDeps(s, () => clock.now, { identity, access, ...over });
}

/** The order door of a production deployment serving an approved agreement. */
function orderDeps(
  access: AccessDeps | undefined,
  over: Partial<LegalBodyOrderDeps> = {},
): LegalBodyOrderDeps {
  return legalBodyOrderDeps(s, {
    environment: "production",
    identity,
    texts: legalTextsWithStatus({ agreement: "approved" }),
    now: () => clock.now,
    access,
    ...over,
  });
}

/** The formed door and the party doors of a production deployment that charges. */
function formedDeps(
  access: AccessDeps | undefined,
  over: Partial<CreateCompanyDeps> = {},
): CreateCompanyDeps {
  return {
    companies: s.companies,
    parties,
    requests,
    pin: { provider: "doola", environment: "production" },
    guardianFacts: guardianFactsOf(s.db),
    legalBodyEnvironment: "production",
    legalTexts: legalTextsWithStatus({ agreement: "approved" }),
    sandboxSyntheticPii: false,
    maxPerTenant: 10,
    dailyCeiling: 100,
    pii: TEST_PII_RING,
    world: worldFor(s.store),
    identity,
    payment: paymentCfg(payments),
    screening: clearScreening(s.db, () => clock.now),
    access,
    transaction: (fn) => s.db.transaction(fn)(),
    now: () => clock.now,
    ...over,
  };
}

/** The same doors on a test box: doola's sandbox, the testnet network, real bodies. */
function sandboxFormedDeps(access: AccessDeps | undefined): CreateCompanyDeps {
  return formedDeps(access, {
    pin: { provider: "doola", environment: "sandbox" },
    legalBodyEnvironment: "sandbox",
    pii: undefined,
    identity: undefined,
    payment: undefined,
    screening: undefined,
  });
}

/** The account's signature over the statement of `TYPED`, issued now, under the served wording. */
async function productionBody(signer: Signer): Promise<CustomerCompanyInput> {
  const issuedAt = BigInt(Math.floor(clock.now / 1000));
  const message = buildStatementMessage(
    { ...TYPED, declarantName: DECLARANT_OF_RECORD, jurisdiction: "WY", guardian: signer.address },
    APPROVED,
    issuedAt,
  );
  const served = statementTypedDataWire(CHAIN_ID, FACTORY, message);
  const signature = (await signer.signTypedData(JSON.parse(JSON.stringify(served)))) as Hex;
  return { ...TYPED, issuedAt: issuedAt.toString(), signature };
}

/** A party of the account, written straight to its table. */
function newParty(tenantId: string): string {
  return parties.create({
    tenantId,
    legalFirstName: "Ada",
    legalLastName: "Example",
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

const formedIntake = (partyId: string): CompanyIntakeInput => ({
  partyId,
  names: NAMES,
  businessPurpose: "Operating software agents.",
  industryLabel: DEFAULT_INDUSTRY,
  for: "legal_body",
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
  (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** An `isListed` that fails the test if it is ever called. */
const unread = () =>
  vi.fn((_address: string): boolean => {
    throw new Error("the list was read");
  });

/** The list, not required, with an `isListed` that throws if it is read. */
const notRequired = (): AccessDeps & { isListed: ReturnType<typeof unread> } => ({
  required: false,
  isListed: unread(),
});

/** An open hold on the account: its wallet a possible match, as a door's check writes one. */
function held(screening: ScreeningDeps, tenantId: Address): void {
  screening.repo.appendScreened({
    tenantId,
    kind: "wallet",
    key: subjectKey({ kind: "wallet", address: tenantId }),
    moment: "door",
    provider: "sandbox",
    providerScope: null,
    result: "hit",
    matches: [{ id: "entry-1", score: 0.93 }],
    partial: false,
    environment: "production",
    at: clock.now,
  });
}

/** Production's checks over this database, with screeners that fail the test if asked. */
function screenersNeverAsked(): ScreeningDeps & {
  repo: SqliteScreeningRepository;
  asked: ReturnType<typeof vi.fn>;
} {
  const asked = vi.fn();
  const base = clearScreening(s.db, () => clock.now);
  return {
    ...base,
    asked,
    names: {
      provider: "sandbox",
      scope: null,
      screenName: async () => {
        asked();
        throw new Error("the name screener was asked");
      },
    },
    wallets: {
      provider: "sandbox",
      scope: null,
      screenWallet: async () => {
        asked();
        throw new Error("the wallet screener was asked");
      },
    },
  };
}

// ── the declared company ─────────────────────────────────────────────────────────────────────

describe("the declared company", () => {
  test("an unlisted account is answered access_by_invitation at the statement message and at the creation, and no company row is written", async () => {
    verified(UNLISTED);
    const deps = declaredDeps(listedOnly([LISTED]));
    expect(
      thrown(() => prepareCustomerStatement(deps, legacyCaller(UNLISTED), TYPED)),
    ).toMatchObject(REFUSED);
    const body = await productionBody(UNLISTED_SIGNER);
    await expect(
      withScreening(deps.screening, UNLISTED, () =>
        createCustomerCompany(deps, legacyCaller(UNLISTED), body),
      ),
    ).rejects.toMatchObject(REFUSED);
    expect(count("companies")).toBe(0);
    expect(count("company_declarations")).toBe(0);
  });

  test("a listed account is served", async () => {
    verified(LISTED);
    const deps = declaredDeps(listedOnly([LISTED]));
    const { fields } = runWithClearChecks(deps.screening, LISTED, () =>
      prepareCustomerStatement(deps, legacyCaller(LISTED), TYPED),
    );
    expect(fields).toMatchObject({ companyName: TYPED.companyName, guardian: LISTED });
    const body = await productionBody(LISTED_SIGNER);
    const out = await withScreening(deps.screening, LISTED, () =>
      createCustomerCompany(deps, legacyCaller(LISTED), body),
    );
    expect(out.created).toBe(true);
    expect(count("companies")).toBe(1);
  });
});

// ── the order ────────────────────────────────────────────────────────────────────────────────

describe("the order", () => {
  test("an unlisted account is answered access_by_invitation and no order row is written", async () => {
    verified(UNLISTED);
    const companyId = customerCompany(s, UNLISTED, { humanNullifier: NULLIFIER[UNLISTED] });
    const deps = orderDeps(listedOnly([LISTED]));
    await expect(
      withScreening(deps.screening, UNLISTED, () =>
        createOrder(deps, legacyCaller(UNLISTED), { companyId }),
      ),
    ).rejects.toMatchObject(REFUSED);
    expect(count("legal_bodies")).toBe(0);
    expect(s.docStore.files.size).toBe(0);
  });

  test("a listed account's order is placed", async () => {
    verified(LISTED);
    const companyId = customerCompany(s, LISTED, { humanNullifier: NULLIFIER[LISTED] });
    const deps = orderDeps(listedOnly([LISTED]));
    const view = await withScreening(deps.screening, LISTED, () =>
      createOrder(deps, legacyCaller(LISTED), { companyId }),
    );
    expect(view.state).toBe("draft");
    expect(s.repo.listByTenant(LISTED)).toHaveLength(1);
  });
});

// ── the formed company ───────────────────────────────────────────────────────────────────────

describe("the formed company", () => {
  test("an unlisted account is answered access_by_invitation, before World ID", () => {
    // No World row: without the list, the door's first gate answers guardian_not_verified.
    const partyId = newParty(UNLISTED);
    expect(
      thrown(() =>
        createCompany(formedDeps(undefined), legacyCaller(UNLISTED), formedIntake(partyId)),
      ),
    ).toMatchObject({ code: "guardian_not_verified", status: 403 });
    expect(
      thrown(() =>
        createCompany(
          formedDeps(listedOnly([LISTED])),
          legacyCaller(UNLISTED),
          formedIntake(partyId),
        ),
      ),
    ).toMatchObject(REFUSED);
    expect(count("companies")).toBe(0);
    expect(parties.findOwned(UNLISTED, partyId)!.companyId).toBeNull();
  });

  test("a listed account's company is created", async () => {
    verified(LISTED);
    const deps = formedDeps(listedOnly([LISTED]));
    const result = await withScreening(deps.screening, LISTED, () =>
      createCompany(deps, legacyCaller(LISTED), formedIntake(newParty(LISTED))),
    );
    if (!("companyId" in result)) throw new Error(result.error);
    expect(s.companies.find(result.companyId)).toMatchObject({
      purposeKind: "legal_body",
      environment: "production",
    });
  });

  test("on production with the list not required, or not wired: formed_door_not_offered, as before", () => {
    verified(LISTED);
    const off = notRequired();
    const partyId = newParty(LISTED);
    for (const access of [off, undefined])
      expect(
        thrown(() =>
          createCompany(formedDeps(access), legacyCaller(LISTED), formedIntake(partyId)),
        ),
      ).toMatchObject({
        code: "formed_door_not_offered",
        status: 403,
        message: LEGAL_BODY_SENTENCES.formed_door_not_offered,
      });
    expect(off.isListed).not.toHaveBeenCalled();
    expect(count("companies")).toBe(0);
  });
});

// ── a new party ──────────────────────────────────────────────────────────────────────────────

describe("a new party", () => {
  test("an unlisted account is answered access_by_invitation and no party row is written, on a production door and on a sandbox door", () => {
    verified(UNLISTED);
    const list = listedOnly([LISTED]);
    expect(
      thrown(() =>
        createFormationParty(formedDeps(list), UNLISTED, {
          parsed: FormationPartySchema.parse(PARTY),
        }),
      ),
    ).toMatchObject(REFUSED);
    expect(
      thrown(() =>
        createFormationParty(sandboxFormedDeps(list), UNLISTED, {
          parsed: FormationPartySchema.parse(SANDBOX_PARTY),
        }),
      ),
    ).toMatchObject(REFUSED);
    expect(count("formation_parties")).toBe(0);

    // The listed account, at the same two doors, is written.
    verified(LISTED);
    const production = createFormationParty(formedDeps(list), LISTED, {
      parsed: FormationPartySchema.parse(PARTY),
    });
    const sandbox = createFormationParty(sandboxFormedDeps(list), LISTED, {
      parsed: FormationPartySchema.parse(SANDBOX_PARTY),
    });
    expect("partyId" in production && "partyId" in sandbox).toBe(true);
    expect(count("formation_parties")).toBe(2);
  });
});

// ── the order of the gates ───────────────────────────────────────────────────────────────────

test("the list is first at every door", async () => {
  // No World row, no identity record, and an open hold on the account's wallet: every later gate
  // would refuse too. The screeners fail the test if they are asked.
  const screening = screenersNeverAsked();
  held(screening, UNLISTED);
  const list = listedOnly([LISTED]);
  const declared = declaredDeps(list, { screening });
  const formed = formedDeps(list, { screening });
  const companyId = customerCompany(s, UNLISTED, { humanNullifier: NULLIFIER[UNLISTED] });
  const body = await productionBody(UNLISTED_SIGNER);

  expect(
    thrown(() => prepareCustomerStatement(declared, legacyCaller(UNLISTED), TYPED)),
  ).toMatchObject(REFUSED);
  await expect(
    withScreening(screening, UNLISTED, () =>
      createCustomerCompany(declared, legacyCaller(UNLISTED), body),
    ),
  ).rejects.toMatchObject(REFUSED);
  await expect(
    withScreening(screening, UNLISTED, () =>
      createOrder(orderDeps(list, { screening }), legacyCaller(UNLISTED), { companyId }),
    ),
  ).rejects.toMatchObject(REFUSED);
  await expect(
    withScreening(screening, UNLISTED, () =>
      createCompany(formed, legacyCaller(UNLISTED), formedIntake(newParty(UNLISTED))),
    ),
  ).rejects.toMatchObject(REFUSED);
  expect(
    thrown(() =>
      createFormationParty(formed, UNLISTED, { parsed: FormationPartySchema.parse(PARTY) }),
    ),
  ).toMatchObject(REFUSED);

  expect(screening.asked).not.toHaveBeenCalled();
  expect(count("legal_bodies")).toBe(0);
  // The company the order named and its declaration, written above by the test, and none other.
  expect(s.companies.listByTenant(UNLISTED)).toHaveLength(1);
  expect(count("company_declarations")).toBe(1);
  // The party the formed create named, written above by the test, and none other.
  expect(count("formation_parties")).toBe(1);
});

test("not required: none of the four doors reads the list", async () => {
  verified(LISTED);
  const off = notRequired();

  const declared = declaredDeps(off);
  const { fields } = runWithClearChecks(declared.screening, LISTED, () =>
    prepareCustomerStatement(declared, legacyCaller(LISTED), TYPED),
  );
  expect(fields.companyName).toBe(TYPED.companyName);
  const created = await withScreening(declared.screening, LISTED, async () =>
    createCustomerCompany(declared, legacyCaller(LISTED), await productionBody(LISTED_SIGNER)),
  );
  expect(created.created).toBe(true);

  const orders = orderDeps(off);
  const companyId = customerCompany(s, LISTED, {
    companyName: "Example Other Holdings LLC",
    humanNullifier: NULLIFIER[LISTED],
  });
  const view = await withScreening(orders.screening, LISTED, () =>
    createOrder(orders, legacyCaller(LISTED), { companyId }),
  );
  expect(view.state).toBe("draft");

  // The formed door: on production its placeholder answers, on a sandbox it creates.
  expect(
    thrown(() =>
      createCompany(formedDeps(off), legacyCaller(LISTED), formedIntake(newParty(LISTED))),
    ),
  ).toMatchObject({ code: "formed_door_not_offered" });
  const sandbox = createCompany(
    sandboxFormedDeps(off),
    legacyCaller(LISTED),
    formedIntake(newParty(LISTED)),
  );
  expect("companyId" in sandbox).toBe(true);

  const party = createFormationParty(formedDeps(off), LISTED, {
    parsed: FormationPartySchema.parse(PARTY),
  });
  expect("partyId" in party).toBe(true);

  expect(off.isListed).not.toHaveBeenCalled();
});

// ── a removal ────────────────────────────────────────────────────────────────────────────────

/** The formation deps the app mounts, over the create door's own deps. */
function formationOf(deps: CreateCompanyDeps): NonNullable<ApiDeps["formation"]> {
  const { transaction: _transaction, ...companyDeps } = deps;
  return {
    environment: "production",
    required: true,
    sandboxSyntheticPii: false,
    maxPerTenant: 10,
    dailyCeiling: 100,
    maxAgentsPerCompany: 10,
    parties,
    requests,
    companies: s.companies,
    pin: { provider: "doola", environment: "production" },
    companyDeps,
    payment: deps.payment,
    feeUsdc: 399,
  };
}

/** The identity check of a production deployment, built with `access`. The app's build reads only
 *  the list it holds, so every provider member throws. */
function identityCheckWith(access: AccessDeps | undefined): IdentitySessionDeps {
  const never = (member: string) => async (): Promise<never> => {
    throw new Error(`the provider was asked for ${member}`);
  };
  const provider: IdentityProviderClient = {
    createSession: never("createSession"),
    retrieveSession: never("retrieveSession"),
    retrieveStatus: never("retrieveStatus"),
    cancelSession: never("cancelSession"),
    redactSession: never("redactSession"),
  };
  return {
    identity: { ...identity, nameHmacKey: Buffer.alloc(32, 5) },
    world: worldFor(s.store),
    sessions: new SqliteIdentitySessionRepository(s.db),
    provider,
    screener: undefined,
    environment: "production",
    webOrigin: "https://app.example.test",
    limits: { sessionDays: 14, maxPerDay: 3, attemptsPerSession: 3, redactAfterDays: 7 },
    tasks: new TaskTracker("identity_session"),
    access,
  };
}

/** The app with the doors given, and the list given to the app itself. */
function appOf(access: AccessDeps | undefined, doors: Partial<ApiDeps>) {
  return buildApiApp({
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(s.db),
    repo: new SqliteEntityRepository(s.db),
    companies: s.companies,
    apiKeys: new SqliteApiKeyStore(s.db),
    access,
    ...doors,
  } as ApiDeps);
}

describe("a removed account", () => {
  test("a removed account: its next new request is refused at the four doors, while its company's party is edited and its order read without the list", async () => {
    // The account signs in first, and everything of it is made under the account it gets.
    const { token, accountId } = await signInAs(sessionDepsOf(s.db), LISTED_SIGNER);
    const caller = { accountId, wallet: LISTED };
    verified(LISTED, accountId);
    const listed = listedOnly([accountId]);

    // While listed: a declared company, checked, and an order for it; a formed company.
    const declared = declaredDeps(listed);
    const { companyId: declaredId } = await withScreening(declared.screening, accountId, async () =>
      createCustomerCompany(declared, caller, await productionBody(LISTED_SIGNER)),
    );
    appendCheck(s.checks, declaredId, "passed");
    const ordered = orderDeps(listed);
    const order = await withScreening(ordered.screening, accountId, () =>
      createOrder(ordered, caller, { companyId: declaredId }),
    );
    const formedWhileListed = formedDeps(listed);
    const party = createFormationParty(formedWhileListed, accountId, {
      parsed: FormationPartySchema.parse(PARTY),
    });
    if (!("partyId" in party)) throw new Error(party.error);
    const formed = await withScreening(formedWhileListed.screening, accountId, () =>
      createCompany(formedWhileListed, caller, formedIntake(party.partyId)),
    );
    if (!("companyId" in formed)) throw new Error(formed.error);

    // Removed: the list no longer holds the account.
    const isListed = vi.fn(listedOnly([]).isListed);
    const removed: AccessDeps = { required: true, isListed };

    expect(
      thrown(() => prepareCustomerStatement(declaredDeps(removed), caller, TYPED)),
    ).toMatchObject(REFUSED);
    await expect(
      createCustomerCompany(declaredDeps(removed), caller, await productionBody(LISTED_SIGNER)),
    ).rejects.toMatchObject(REFUSED);
    expect(
      thrown(() => createOrder(orderDeps(removed), caller, { companyId: declaredId })),
    ).toMatchObject(REFUSED);
    expect(
      thrown(() => createCompany(formedDeps(removed), caller, formedIntake(newParty(accountId)))),
    ).toMatchObject(REFUSED);
    expect(
      thrown(() =>
        createFormationParty(formedDeps(removed), accountId, {
          parsed: FormationPartySchema.parse(PARTY),
        }),
      ),
    ).toMatchObject(REFUSED);
    expect(s.repo.listByTenant(accountId)).toHaveLength(1);

    // What exists goes on as before, and reads nothing of the list.
    isListed.mockClear();
    const edited = updateCompanyParty(formedDeps(removed), accountId, formed.companyId, {
      email: "other@example.com",
      phone: PARTY.phone,
      line1: PARTY.address.line1,
      line2: null,
      city: PARTY.address.city,
      region: PARTY.address.region,
      postalCode: PARTY.address.postalCode,
      country: PARTY.address.country,
    });
    expect(edited).toEqual({ partyId: party.partyId });

    const app = appOf(removed, {
      customerCompanies: declaredDeps(removed) as ApiDeps["customerCompanies"],
      legalBodyOrders: orderDeps(removed),
      formation: formationOf(formedDeps(removed)),
    });
    const read = await answerOf(await call(app, "GET", `/legal-body-orders/${order.id}`, token));
    expect(read.status).toBe(200);
    expect(read.body.id).toBe(order.id);
    expect(isListed).not.toHaveBeenCalled();
  });
});

// ── the app's build ──────────────────────────────────────────────────────────────────────────

describe("the app and the list", () => {
  /** The four doors that hold the gate, each built with `access`. */
  const doorsWith = (access: AccessDeps | undefined) => ({
    customerCompanies: declaredDeps(access) as ApiDeps["customerCompanies"],
    legalBodyOrders: orderDeps(access),
    formation: formationOf(formedDeps(access)),
    identityCheck: identityCheckWith(access),
  });

  /** Each door alone built with `door`, the others with `others`, by the name the build names. */
  const eachDoorWith = (
    door: AccessDeps | undefined,
    others: AccessDeps | undefined,
  ): [name: string, doors: Partial<ApiDeps>][] => [
    [
      "customerCompanies",
      { ...doorsWith(others), customerCompanies: doorsWith(door).customerCompanies },
    ],
    ["legalBodyOrders", { ...doorsWith(others), legalBodyOrders: doorsWith(door).legalBodyOrders }],
    ["formation.companyDeps", { ...doorsWith(others), formation: doorsWith(door).formation }],
    ["identityCheck", { ...doorsWith(others), identityCheck: doorsWith(door).identityCheck }],
  ];

  test("buildApiApp throws when the list is required and a mounted door was built without it", () => {
    const list = listedOnly([LISTED]);
    const cases: [door: string, doors: Partial<ApiDeps>][] = [
      [
        "customerCompanies",
        { ...doorsWith(list), customerCompanies: doorsWith(undefined).customerCompanies },
      ],
      [
        "legalBodyOrders",
        { ...doorsWith(list), legalBodyOrders: doorsWith(undefined).legalBodyOrders },
      ],
      ["formation.companyDeps", { ...doorsWith(list), formation: doorsWith(undefined).formation }],
      ["identityCheck", { ...doorsWith(list), identityCheck: doorsWith(undefined).identityCheck }],
      // Another list, even one that answers the same, is not the app's.
      ["legalBodyOrders", { ...doorsWith(list), legalBodyOrders: orderDeps(listedOnly([LISTED])) }],
    ];
    for (const [door, doors] of cases) expect(() => appOf(list, doors), door).toThrow(door);
  });

  test("buildApiApp throws when a mounted door holds a required list and the app has none", () => {
    const list = listedOnly([LISTED]);
    for (const [door, doors] of eachDoorWith(list, undefined))
      expect(() => appOf(undefined, doors), door).toThrow(
        `access list: the list is required, and the door ${door} was built without this list`,
      );
  });

  test("buildApiApp throws when a mounted door holds a required list and the app holds another", () => {
    const list = listedOnly([LISTED]);
    // The app's list not required, or required and another object, even one that answers the same.
    const off = notRequired();
    for (const appList of [off, listedOnly([LISTED])])
      for (const [door, doors] of eachDoorWith(list, appList))
        expect(() => appOf(appList, doors), door).toThrow(door);
    expect(off.isListed).not.toHaveBeenCalled();
  });

  test("it builds when every mounted door holds the same list, and when the list is not required", () => {
    const list = listedOnly([LISTED]);
    expect(() => appOf(list, doorsWith(list))).not.toThrow();
    // A door that is not mounted asks nothing.
    expect(() => appOf(list, { legalBodyOrders: orderDeps(list) })).not.toThrow();
    const off = notRequired();
    expect(() => appOf(off, doorsWith(undefined))).not.toThrow();
    expect(() => appOf(off, doorsWith(off))).not.toThrow();
    expect(() => appOf(undefined, doorsWith(undefined))).not.toThrow();
    // A door that holds a list that is not required, on an app with none, asks nothing either.
    expect(() => appOf(undefined, doorsWith(off))).not.toThrow();
    expect(off.isListed).not.toHaveBeenCalled();
  });
});
