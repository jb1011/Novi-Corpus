/**
 * `createCompany` — the ONE domain function every company creation goes through (design §7).
 *
 * It is where the money is spent, so it is where the spend controls live: the per-tenant quota,
 * the platform daily ceiling, the World-ID personhood gate at COMPANY scope, the synthetic-PII
 * refusals and the party bind. Three doors call it — REST, MCP and the A1 shim — and the point of
 * this file is that none of them can disagree about what a company costs, because none of them
 * gets to decide.
 *
 * Everything refuses BEFORE a row is minted, and the mint itself is one transaction.
 */
import type DatabaseType from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DOOLA_DESCRIPTION_MAX_LENGTH } from "../../src/adapters/doola/types";
import { ApiError } from "../../src/api/errors";
import { type WorldIdDeps, buildWorldIdDeps } from "../../src/api/routes/worldId";
import { loadConfig } from "../../src/config/env";
import { companyForAgentsUnavailableMessage } from "../../src/custody";
import {
  businessPurposeRequiredMessage,
  businessPurposeTooLongMessage,
  companyNameBlankMessage,
  companyNameCharsetMessage,
  companyNameDuplicateMessage,
  companyNameEndingOnlyMessage,
  companyNameRestrictedMessage,
  companyNameTooLongMessage,
  companyNamesRequiredMessage,
  formationCeilingReachedMessage,
  formationPartyUnavailableMessage,
  formationQuotaExhaustedMessage,
  industryLabelRequiredMessage,
  industryLabelUnknownMessage,
  sqliteUtcTimestamp,
  ssnFormatMessage,
  ssnRefusedHereMessage,
  ssnUnavailableMessage,
  syntheticPiiRefusedMessage,
  syntheticPiiRequiredMessage,
} from "../../src/formation";
import { type CreateCompanyDeps, createCompany } from "../../src/formation/company";
import { DEFAULT_INDUSTRY, NAME_MAX_LENGTH, PURPOSE_MAX_LENGTH } from "../../src/formation/intake";
import { decryptSsn, parsePiiKey } from "../../src/formation/pii";
import { hasLivePayment } from "../../src/formation/status";
import { planGuardianAccount } from "../../src/founder/guardianAccounts";
import { guardianFactsOf } from "../../src/founder/wiring";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { octoberLegalTexts } from "../../src/legalBody/texts/sets";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { ScreeningPending } from "../../src/screening/screen";
import { listedOnly } from "../helpers/accessFixtures";
import { callerOfTenant, legacyCaller } from "../helpers/accounts";
import {
  identityOver,
  recordHuman,
  recordIdentity,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { paymentCfg } from "../helpers/formationPayment";
import { type FounderHarness, founderHarness } from "../helpers/founderFakes";
import { type TestFounder, founderKits, kit } from "../helpers/founderKits";
import { legalTextsWithStatus } from "../helpers/legalBodyFixtures";
import { runWithClearChecks } from "../helpers/screeningFixtures";

const TENANT = "0x000000000000000000000000000000000000000A";
const OTHER = "0x000000000000000000000000000000000000000B";
const NOW = Date.parse("2026-08-26T12:00:00Z");

let db: DatabaseType.Database;
let companies: SqliteCompanyRepository;
let parties: SqliteFormationPartyRepository;
let requests: SqliteFormationRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  companies = new SqliteCompanyRepository(db);
  parties = new SqliteFormationPartyRepository(db);
  requests = new SqliteFormationRepository(db);
});
afterEach(() => {
  db.close();
});

function deps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
  return {
    companies,
    parties,
    requests,
    pin: { provider: "doola", environment: "sandbox" },
    sandboxSyntheticPii: false,
    maxPerTenant: 3,
    dailyCeiling: 10,
    transaction: (fn) => db.transaction(fn)(),
    guardianFacts: guardianFactsOf(db),
    now: () => NOW,
    ...over,
  };
}

const SSN = "123-45-6789";
const RING = { current: parsePiiKey(Buffer.alloc(32, 4).toString("base64"), "FORMATION_PII_KEY") };

/**
 * A PRODUCTION deployment: the only one that may be handed an SSN (§4.1), and therefore the only
 * one carrying a keyring. `deps()` above stays sandbox, so every test that does not say
 * "production" is exercising the deployment that must REFUSE the field.
 */
function prodDeps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
  return deps({ pin: { provider: "doola", environment: "production" }, pii: RING, ...over });
}

function newParty(over: { tenantId?: string; synthetic?: boolean } = {}): string {
  return parties.create({
    tenantId: over.tenantId ?? TENANT,
    legalFirstName: "Ada",
    legalLastName: "Lovelace",
    email: "ada@example.com",
    phone: "+12125550100",
    line1: "1 Analytical Way",
    line2: null,
    city: "Cheyenne",
    region: "WY",
    postalCode: "82001",
    country: "USA",
    synthetic: over.synthetic ?? false,
  });
}

/**
 * The PRODUCTION intake (A2 §5) — what REST and MCP send. Three ranked candidates, the company's
 * own purpose, a listed industry.
 */
const intake = (partyId: string, over: Record<string, unknown> = {}) => ({
  partyId,
  names: ["Acme Robotics LLC", "Acme Automata", "Acme Mechanicals"],
  businessPurpose: "Operating autonomous software agents.",
  industryLabel: DEFAULT_INDUSTRY,
  ...over,
});

/** A second, distinct set of candidates, for the tests that mint twice. */
const SECOND_NAMES = ["Beta Works", "Beta Systems", "Beta Foundry"];

// ── the happy path ─────────────────────────────────────────────────────────────────────────

test("A2 mints a READY company from the REAL intake, in the canonical shape", () => {
  const partyId = newParty();
  const result = createCompany(deps(), legacyCaller(TENANT), intake(partyId));
  expect("companyId" in result).toBe(true);
  const company = companies.find((result as { companyId: string }).companyId)!;

  // `ready`, never `draft`: payment is off in A1/A2, so a draft would owe a step that does not
  // exist and would never be filed.
  expect(company.status).toBe("ready");
  // A HUMAN typed this one.
  expect(company.intakeSynthesized).toBe(false);
  // ONE canonical shape, three positions, with the entity ending split off — "Acme Robotics LLC"
  // must not be filed as "Acme Robotics LLC LLC".
  expect(company.nameOptions).toEqual([
    { name: "Acme Robotics", entityTypeEnding: "LLC", position: 1 },
    { name: "Acme Automata", entityTypeEnding: "LLC", position: 2 },
    { name: "Acme Mechanicals", entityTypeEnding: "LLC", position: 3 },
  ]);
  // The company's OWN purpose, not the agent's description and not the default.
  expect(company.businessPurpose).toBe("Operating autonomous software agents.");
  expect(company.industryLabel).toBe(DEFAULT_INDUSTRY);
  // The pin comes from the DEPLOYMENT and is copied onto every agent that attaches later.
  expect([company.provider, company.environment]).toEqual(["doola", "sandbox"]);
  // …and the party is SPENT: bound to this company, inside the same transaction.
  expect(parties.findOwned(TENANT, partyId)!.companyId).toBe(company.companyId);
});

test("A3: there is NO derived-name path left — the shim's field does not exist", () => {
  // A2 kept `synthesizedName` as a structurally distinct shape so no production door could fall
  // into the derived path by leaving a field out. A3 removed the shim, so the safest version of
  // that rule is that the field is not a field: an object carrying it is an object with three
  // name candidates missing, and the door says exactly that.
  const result = createCompany(deps(), legacyCaller(TENANT), {
    partyId: newParty(),
    ...({ synthesizedName: "Acme Robotics LLC" } as unknown as Record<string, never>),
  });
  expect(result).toEqual({ error: companyNamesRequiredMessage() });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

test("A3: an intake a HUMAN typed is never marked synthesized", () => {
  // `intake_synthesized = 1` now means exactly one thing: the MIGRATION derived this row. With
  // the shim gone nothing else can write it, which is what makes the column readable.
  const result = createCompany(deps(), legacyCaller(TENANT), intake(newParty()));
  expect(companies.find((result as { companyId: string }).companyId)!.intakeSynthesized).toBe(
    false,
  );
});

// ── what the company is for ────────────────────────────────────────────────────────────────

/** Three candidates without an entity ending: the formed door refuses a candidate typed with
 *  one. */
const BARE_NAMES = ["Acme Robotics", "Acme Automata", "Acme Mechanicals"];

/** The formed door's World gate met: a real human's row for TENANT. */
function realHuman(): WorldIdDeps {
  const store = new SqliteWorldStore(db);
  recordHuman(store, TENANT, "1001", NOW);
  return worldFor(store);
}

test("`for: legal_body` mints a legal-body company; without `for`, a company for agents", () => {
  const lb = createCompany(
    deps({ world: realHuman(), legalTexts: octoberLegalTexts() }),
    legacyCaller(TENANT),
    intake(newParty(), { for: "legal_body", names: BARE_NAMES }),
  );
  expect(companies.find((lb as { companyId: string }).companyId)!.purposeKind).toBe("legal_body");

  const agent = createCompany(
    deps(),
    legacyCaller(TENANT),
    intake(newParty(), { names: SECOND_NAMES }),
  );
  expect(companies.find((agent as { companyId: string }).companyId)!.purposeKind).toBe("agent");
});

test("PRODUCTION refuses `for: legal_body` at the formed door's last gate where the access list is not required, and writes nothing", () => {
  // Every earlier gate met (test/formation/formedDoorGates.test.ts walks them in order): a real
  // human, the guardian identity record, and the agreement of the door's pair read as approved.
  const legalTexts = legalTextsWithStatus({ agreement: "approved" });
  const world = realHuman();
  const identityRepo = new SqliteIdentityRepository(db);
  recordIdentity(identityRepo, TENANT, {
    at: NOW - 24 * 60 * 60 * 1000,
    expiresAt: NOW + 365 * 24 * 60 * 60 * 1000,
    nullifier: "1001",
  });
  const gates = { world, identity: identityOver(identityRepo, () => NOW), legalTexts };

  const partyId = newParty();
  let refused: unknown;
  try {
    createCompany(
      prodDeps(gates),
      legacyCaller(TENANT),
      intake(partyId, { for: "legal_body", names: BARE_NAMES }),
    );
  } catch (err) {
    refused = err;
  }
  expect(refused).toBeInstanceOf(ApiError);
  expect(refused).toMatchObject({
    code: "formed_door_not_offered",
    status: 403,
    message: LEGAL_BODY_SENTENCES.formed_door_not_offered,
  });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
  expect(parties.findOwned(TENANT, partyId)!.companyId).toBeNull();

  // The same deployment still creates a company for agents, and a sandbox one a legal-body one.
  const agent = createCompany(prodDeps(gates), legacyCaller(TENANT), intake(partyId));
  expect(companies.find((agent as { companyId: string }).companyId)!.purposeKind).toBe("agent");
  const sandbox = createCompany(deps({ world, legalTexts }), legacyCaller(TENANT), {
    ...intake(newParty(), { for: "legal_body" }),
    names: SECOND_NAMES,
  });
  expect(companies.find((sandbox as { companyId: string }).companyId)!.purposeKind).toBe(
    "legal_body",
  );
});

test("the door names the POSITION — three candidates, three places to be wrong", () => {
  // "names[1]" is exactly what a caller filling in three fields needs to hear. (The shim had its
  // own softer sentences for a caller who had never seen a `names` array; those went with it.)
  expect(
    createCompany(
      deps(),
      legacyCaller(TENANT),
      intake(newParty(), { names: ["Acme One", "  ", "Acme Three"] }),
    ),
  ).toEqual({ error: companyNameBlankMessage(2) });
});

test("the doors REQUIRE the full shape — no defaults, no single name", () => {
  // A door that could fall back to a derived name is a door that files a company nobody
  // described, under a purpose nobody wrote.
  expect(
    createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { names: undefined })),
  ).toEqual({
    error: companyNamesRequiredMessage(),
  });
  expect(
    createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { businessPurpose: undefined })),
  ).toEqual({ error: businessPurposeRequiredMessage() });
  expect(
    createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { industryLabel: undefined })),
  ).toEqual({
    error: industryLabelRequiredMessage(),
  });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

test("a LOST bind CAS rolls the company INSERT back — against a real transaction", () => {
  // The race step 3 cannot close: another request takes this party between the ownership check
  // and the CAS. Simulated at the ONE seam that produces it — a `bindToCompany` that loses —
  // with the real `companies` repository and the real better-sqlite3 transaction, because the
  // bug was precisely that better-sqlite3 commits a callback which merely RETURNS false.
  const partyId = newParty();
  // The real repository with ONE method overridden — prototype-delegating, so every other read
  // (the ownership check in step 3 above all) still goes to the real rows.
  const losingParties: SqliteFormationPartyRepository = Object.create(parties);
  losingParties.bindToCompany = () => false;
  const result = createCompany(
    deps({ parties: losingParties }),
    legacyCaller(TENANT),
    intake(partyId),
  );
  expect(result).toEqual({ error: formationPartyUnavailableMessage() });
  // Zero rows. An orphan here would count against the tenant's quota forever, be attachable, and
  // sit inside `listUnopened`'s reach with no party to file with.
  expect((db.prepare("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n).toBe(0);
});

test("the party bind is a CAS: a second company cannot reuse one person's consent", () => {
  const partyId = newParty();
  expect("companyId" in createCompany(deps(), legacyCaller(TENANT), intake(partyId))).toBe(true);
  const second = createCompany(
    deps(),
    legacyCaller(TENANT),
    intake(partyId, { names: SECOND_NAMES }),
  );
  expect(second).toEqual({ error: formationPartyUnavailableMessage() });
  // And the rollback is complete: the refused create left NO company behind.
  expect(companies.listByTenant(TENANT)).toHaveLength(1);
});

test("a party belonging to another tenant is refused with the SAME message", () => {
  const theirs = newParty({ tenantId: OTHER });
  expect(createCompany(deps(), legacyCaller(TENANT), intake(theirs))).toEqual({
    error: formationPartyUnavailableMessage(),
  });
  expect(
    createCompany(deps(), legacyCaller(TENANT), intake("00000000-0000-4000-8000-000000000000")),
  ).toEqual({
    error: formationPartyUnavailableMessage(),
  });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

// ── the spend controls ─────────────────────────────────────────────────────────────────────

test("the per-tenant quota counts CHARGEABLE companies and refuses before a row is minted", () => {
  const d = deps({ maxPerTenant: 2 });
  expect("companyId" in createCompany(d, legacyCaller(TENANT), intake(newParty()))).toBe(true);
  expect("companyId" in createCompany(d, legacyCaller(TENANT), intake(newParty()))).toBe(true);
  expect(createCompany(d, legacyCaller(TENANT), intake(newParty()))).toEqual({
    error: formationQuotaExhaustedMessage(2),
  });
  expect(companies.listByTenant(TENANT)).toHaveLength(2);
  // Another tenant is unaffected — the quota is per tenant, not per deployment.
  expect(
    "companyId" in createCompany(d, callerOfTenant(OTHER), intake(newParty({ tenantId: OTHER }))),
  ).toBe(true);
});

test("a DRAFT company does not consume the quota — only spent or committed ones do", () => {
  // With payment on (B1) a company can sit in draft for days. Counting drafts would let an
  // abandoned form exhaust a real quota.
  companies.create({
    tenantId: TENANT,
    status: "draft",
    provider: "doola",
    environment: "sandbox",
    synthetic: false,
    nameOptions: [],
    businessPurpose: "p",
    industryLabel: "i",
    intakeSynthesized: true,
    purposeKind: "agent",
  });
  expect(companies.countChargeableByTenant(TENANT)).toBe(0);
  expect(
    "companyId" in
      createCompany(deps({ maxPerTenant: 1 }), legacyCaller(TENANT), intake(newParty())),
  ).toBe(true);
});

test("the platform DAILY ceiling counts create_provider rows, where the fee is incurred", () => {
  // A company row is not a fee. The `create_provider` row is: it is the request that costs money.
  for (const c of ["c1", "c2"]) {
    db.prepare(
      `INSERT INTO companies (company_id, tenant_id, status, provider, environment,
                              name_options, business_purpose, industry_label)
       VALUES (?, ?, 'ready', 'doola', 'sandbox', '[]', 'p', 'i')`,
    ).run(c, OTHER);
    db.prepare(
      "INSERT INTO formation_requests (company_id, step, state, created_at) VALUES (?,?,?,?)",
    ).run(c, "create_provider", "confirmed", sqliteUtcTimestamp(NOW - 60_000));
  }
  expect(
    createCompany(deps({ dailyCeiling: 2 }), legacyCaller(TENANT), intake(newParty())),
  ).toEqual({
    error: formationCeilingReachedMessage(2),
  });
  // …and it EXPIRES: a row from before the window does not count.
  db.prepare("UPDATE formation_requests SET created_at = ?").run(
    sqliteUtcTimestamp(NOW - 25 * 60 * 60 * 1000),
  );
  expect(
    "companyId" in
      createCompany(deps({ dailyCeiling: 2 }), legacyCaller(TENANT), intake(newParty())),
  ).toBe(true);
});

/**
 * BOTH near-limit warnings, because they warn different people about different things.
 *
 * The quota is one tenant approaching their own ceiling. The DAILY CEILING is the PLATFORM
 * approaching a limit that will then refuse every tenant at once — and its warning was written by
 * the door gate A3 deleted, and not carried over with the quota's. The only remaining signal for
 * it was `formation_ceiling_rejected`, which fires once the platform has already stopped forming
 * companies: an alert that arrives after the outage rather than before it.
 */
test("both near-limit warnings fire while there is still headroom", () => {
  const printed: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
  try {
    // One `create_provider` row already in the window, and a ceiling of 2: this create takes the
    // platform to the limit, which is "within 20% after this request".
    db.prepare(
      `INSERT INTO companies (company_id, tenant_id, status, provider, environment,
                              name_options, business_purpose, industry_label)
       VALUES ('c1', ?, 'ready', 'doola', 'sandbox', '[]', 'p', 'i')`,
    ).run(OTHER);
    db.prepare(
      "INSERT INTO formation_requests (company_id, step, state, created_at) VALUES (?,?,?,?)",
    ).run("c1", "create_provider", "confirmed", sqliteUtcTimestamp(NOW - 60_000));

    expect(
      "companyId" in
        createCompany(
          deps({ dailyCeiling: 2, maxPerTenant: 1 }),
          legacyCaller(TENANT),
          intake(newParty()),
        ),
    ).toBe(true);

    const lines = printed.map((l) => JSON.parse(l) as Record<string, unknown>);
    const quota = lines.find((l) => l.opslog === "formation_quota_warning");
    const ceiling = lines.find((l) => l.opslog === "formation_ceiling_warning");
    expect(quota).toMatchObject({ level: "warn", used: 1, limit: 1, remaining: 0 });
    expect(ceiling).toMatchObject({ level: "warn", used: 2, limit: 2, remaining: 0 });
    // The ceiling is a PLATFORM condition: naming the tenant that happened to trip it would read
    // as blame for something no tenant caused.
    expect(ceiling).not.toHaveProperty("tenantId");
    // …and the quota's does name one, because that one is exactly who it is about.
    expect(quota).toHaveProperty("tenantId");
  } finally {
    spy.mockRestore();
  }
});

test("the lines of what was made go to the caller that says when they are written, all of them together", () => {
  const events: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((line: string) => {
    events.push((JSON.parse(line) as { opslog: string }).opslog);
  });
  try {
    const waiting: (() => void)[] = [];
    const payment = paymentCfg(new SqliteFormationPaymentRepository(db));
    /** Room for `companies`, so the last of them is near both limits. */
    const roomFor = (companies: number, over: Partial<CreateCompanyDeps> = {}) =>
      deps({ dailyCeiling: 1, maxPerTenant: companies, payment, ...over });
    const later = { afterCommit: (write: () => void) => waiting.push(write) };
    const caller = legacyCaller(TENANT);
    expect(createCompany(roomFor(1, later), caller, intake(newParty()))).toHaveProperty("quote");
    expect([events, waiting.length]).toEqual([[], 1]);
    waiting[0]?.();
    const all = [
      "company_created",
      "formation_quota_warning",
      "formation_ceiling_warning",
      "formation_payment_quoted",
    ];
    expect(events).toEqual(all);
    // With nobody to wait for, at once.
    events.length = 0;
    createCompany(roomFor(2), caller, intake(newParty(), { names: SECOND_NAMES }));
    expect(events).toEqual(all);
    // A create that is refused leaves nothing to write.
    expect(createCompany(roomFor(3, later), caller, intake("none"))).toHaveProperty("error");
    expect(waiting).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});

test("neither warning fires while both limits have real headroom", () => {
  const printed: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
  try {
    expect(
      "companyId" in
        createCompany(
          deps({ dailyCeiling: 100, maxPerTenant: 100 }),
          legacyCaller(TENANT),
          intake(newParty()),
        ),
    ).toBe(true);
    expect(printed.join("\n")).not.toContain("formation_quota_warning");
    expect(printed.join("\n")).not.toContain("formation_ceiling_warning");
  } finally {
    spy.mockRestore();
  }
});

// ── the synthetic-PII refusals, in BOTH directions ─────────────────────────────────────────

test("a SANDBOX deployment refuses real intake, and a production one refuses synthetic", () => {
  // Never a substitution: quietly swapping in a fixture would leave the caller believing their
  // data had been filed, and quietly accepting `synthetic` in production would file a real
  // Wyoming LLC naming a person who does not exist.
  const sandbox = deps({ sandboxSyntheticPii: true });
  expect(
    createCompany(sandbox, legacyCaller(TENANT), intake(newParty({ synthetic: true }))),
  ).toEqual({
    error: syntheticPiiRequiredMessage(),
  });
  expect(
    createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { synthetic: true })),
  ).toEqual({
    error: syntheticPiiRefusedMessage(),
  });
});

test("`synthetic` is written from the DEPLOYMENT, never from the caller's claim", () => {
  const result = createCompany(
    deps({ sandboxSyntheticPii: true }),
    legacyCaller(TENANT),
    intake(newParty({ synthetic: true }), { synthetic: true }),
  );
  const company = companies.find((result as { companyId: string }).companyId)!;
  expect(company.synthetic).toBe(true);
});

test("a party whose synthetic flag disagrees with the deployment is refused", () => {
  // The party was minted through the same gate, so a mismatch is a bug — but it would be a bug
  // that files the wrong KIND of company.
  expect(
    createCompany(
      deps({ sandboxSyntheticPii: true }),
      legacyCaller(TENANT),
      intake(newParty(), {
        synthetic: true,
      }),
    ),
  ).toEqual({ error: syntheticPiiRequiredMessage() });
});

// ── intake validation (A2 §5) ──────────────────────────────────────────────────────────────
//
// Every refusal NAMES the field and, where there is one, the offending value. That is the design
// of them: the alternative is a caller who cannot proceed and cannot tell why, on a form whose
// next step spends real money.

test("names must be EXACTLY three — not one, not two, not four", () => {
  // Wyoming refuses a name that is already taken, and a second attempt is a second fee. The
  // alternates are what let one filing succeed.
  for (const names of [[], ["One"], ["One", "Two"], ["One", "Two", "Three", "Four"]])
    expect(
      createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { names })),
      String(names),
    ).toEqual({
      error: companyNamesRequiredMessage(),
    });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

test("each candidate is checked in POSITION order, and the message names the position", () => {
  const at = (i: number, value: unknown) => {
    const names = ["Alpha Works", "Beta Works", "Gamma Works"];
    names[i] = value as string;
    return intake(newParty(), { names });
  };
  expect(createCompany(deps(), legacyCaller(TENANT), at(1, "   "))).toEqual({
    error: companyNameBlankMessage(2),
  });
  expect(createCompany(deps(), legacyCaller(TENANT), at(2, "x".repeat(200)))).toEqual({
    error: companyNameTooLongMessage(3, NAME_MAX_LENGTH),
  });
  // The ending is a separate field on the wire; a candidate that is nothing else has no name.
  for (const ending of ["LLC", " L.L.C. ", "llc", ",llc"])
    expect(createCompany(deps(), legacyCaller(TENANT), at(0, ending)), ending).toEqual({
      error: companyNameEndingOnlyMessage(1),
    });
});

test("the charset refusal NAMES the character, so the caller can act on it", () => {
  // "invalid characters" on a form is not something anyone can act on.
  const withChar = (ch: string) =>
    intake(newParty(), { names: [`Acme${ch}Works`, "Beta Works", "Gamma Works"] });
  expect(createCompany(deps(), legacyCaller(TENANT), withChar("™"))).toEqual({
    error: companyNameCharsetMessage(1, "™"),
  });
  // Accented letters are out too: the Secretary of State's standard is English letters, and a
  // canonicalized "Café" would be FILED as typed.
  expect(createCompany(deps(), legacyCaller(TENANT), withChar("é"))).toEqual({
    error: companyNameCharsetMessage(1, "é"),
  });
  // …while the punctuation Wyoming does accept passes.
  const ok = createCompany(
    deps(),
    legacyCaller(TENANT),
    intake(newParty(), { names: ["Acme & Co.", "Beta-Works, Inc", "Gamma (Works) +1"] }),
  );
  expect("companyId" in ok).toBe(true);
});

test("a Wyoming RESTRICTED word is refused at the door, before the fee", () => {
  // It would come back `rejected` after the filing fee was paid, and park the company.
  expect(
    createCompany(
      deps(),
      legacyCaller(TENANT),
      intake(newParty(), { names: ["Acme Bank", "Beta Works", "Gamma Works"] }),
    ),
  ).toEqual({ error: companyNameRestrictedMessage(1, "bank") });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

test("DUPLICATE candidates are refused, in the form Wyoming would compare them", () => {
  // Three candidates that are really one leave the filing with no fallback at all — which is the
  // entire reason three are demanded.
  for (const names of [
    ["Acme Works", "Acme Works", "Gamma Works"],
    ["Acme Works", "acme  works", "Gamma Works"], // case + whitespace
    ["Acme Works", "Acme Works LLC", "Gamma Works"], // …and the entity ending
  ])
    expect(
      createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { names })),
      String(names),
    ).toEqual({
      error: companyNameDuplicateMessage(2),
    });
});

test("purpose and industry are required, bounded, and the industry must be a LISTED label", () => {
  expect(
    createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { businessPurpose: "  " })),
  ).toEqual({
    error: businessPurposeRequiredMessage(),
  });
  expect(
    createCompany(
      deps(),
      legacyCaller(TENANT),
      intake(newParty(), { businessPurpose: "x".repeat(600) }),
    ),
  ).toEqual({ error: businessPurposeTooLongMessage(PURPOSE_MAX_LENGTH) });
  // An unlisted label reaches doola and comes back rejected on a real fee.
  expect(
    createCompany(
      deps(),
      legacyCaller(TENANT),
      intake(newParty(), { industryLabel: "Interpretive Dance" }),
    ),
  ).toEqual({ error: industryLabelUnknownMessage("Interpretive Dance") });
});

test("the purpose is held to doola's 50-character `description` limit, at the boundary", () => {
  // The purpose is filed verbatim as doola's `description`, whose published maximum is 50. The
  // door used to allow 500, so a 109-character purpose passed it and was refused by doola after
  // the customer was created, parking the filing. Refused HERE now, in the door's own sentence.
  expect(PURPOSE_MAX_LENGTH).toBe(DOOLA_DESCRIPTION_MAX_LENGTH);
  expect(businessPurposeTooLongMessage(PURPOSE_MAX_LENGTH)).toBe(
    "businessPurpose is longer than 50 characters",
  );

  const over = "Operates software agents for the owner's own sales."; // 51
  expect(over).toHaveLength(51);
  expect(
    createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { businessPurpose: over })),
  ).toEqual({
    error: businessPurposeTooLongMessage(PURPOSE_MAX_LENGTH),
  });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);

  // Exactly 50 is doola's own maximum, and is accepted.
  const max = "Operates software agents for the owner's own sales"; // 50
  expect(max).toHaveLength(50);
  const ok = createCompany(
    deps(),
    legacyCaller(TENANT),
    intake(newParty(), { businessPurpose: max }),
  );
  expect("companyId" in ok).toBe(true);
  expect(companies.find((ok as { companyId: string }).companyId)!.businessPurpose).toBe(max);

  // The length is judged AFTER canonicalization, so padding around a purpose that fits is not
  // what refuses it: the stored (and sent) value is the trimmed one.
  const padded = createCompany(
    deps(),
    legacyCaller(TENANT),
    intake(newParty(), { businessPurpose: `   ${max}   `, names: SECOND_NAMES }),
  );
  expect("companyId" in padded).toBe(true);
});

test("values are CANONICALIZED (NFC + trim) at intake and stored canonical", () => {
  // Two spellings of one string must not become two candidates, and the stored value is the value
  // SENT — the filer forwards `name_options` verbatim and the §5 matcher compares against them.
  const decomposed = "AcmeÅ"; // "AcmeÅ" as A + combining ring
  const result = createCompany(
    deps(),
    legacyCaller(TENANT),
    intake(newParty(), {
      names: ["  Acme Works  ", "Beta Works", "Gamma Works"],
      businessPurpose: "  Building agents.  ",
      industryLabel: `  ${DEFAULT_INDUSTRY}  `,
    }),
  );
  const company = companies.find((result as { companyId: string }).companyId)!;
  expect(company.nameOptions[0]!.name).toBe("Acme Works");
  expect(company.businessPurpose).toBe("Building agents.");
  expect(company.industryLabel).toBe(DEFAULT_INDUSTRY);
  // NFC composes the decomposed form — and the composed result then fails the ASCII charset,
  // which is the deliberate narrow rule, not an accident of ordering.
  expect(
    createCompany(
      deps(),
      legacyCaller(TENANT),
      intake(newParty(), { names: [decomposed, "B Works", "C Works"] }),
    ),
  ).toEqual({ error: companyNameCharsetMessage(1, "Å") });
});

// ── THE SSN (§4.1/§4.2) ────────────────────────────────────────────────────────────────────

test("a production REST create takes an SSN, encrypts it, and stores it in the SAME transaction", () => {
  const partyId = newParty();
  const result = createCompany(prodDeps(), legacyCaller(TENANT), intake(partyId, { ssn: SSN }));
  const companyId = (result as { companyId: string }).companyId;

  const stored = parties.findSsnByCompanyId(companyId)!;
  expect(stored.partyId).toBe(partyId);
  expect(stored.keyId).toBe(RING.current.id);
  // Sealed under the (party, company) AAD — which is why it had to ride THIS request: the
  // company id did not exist a moment earlier.
  expect(decryptSsn(RING, stored, { partyId, companyId }).reveal()).toBe(SSN);
  // Not in the row in clear, anywhere.
  const raw = JSON.stringify(
    db.prepare("SELECT * FROM formation_parties WHERE party_id = ?").get(partyId),
  );
  expect(raw).not.toContain(SSN);
  expect(raw).not.toContain("123456789");
});

test("the SSN is OPTIONAL — a non-US applicant files without one", () => {
  const result = createCompany(prodDeps(), legacyCaller(TENANT), intake(newParty()));
  expect("companyId" in result).toBe(true);
  expect(parties.findSsnByCompanyId((result as { companyId: string }).companyId)).toBeUndefined();
});

test("a SANDBOX or SYNTHETIC deployment REFUSES the field outright — never ignores it", () => {
  // Quietly dropping it leaves a caller believing they supplied one; quietly accepting it puts a
  // real person's SSN in a partner's DEVELOPMENT environment.
  expect(createCompany(deps(), legacyCaller(TENANT), intake(newParty(), { ssn: SSN }))).toEqual({
    error: ssnRefusedHereMessage(),
  });
  expect(
    createCompany(
      prodDeps({ sandboxSyntheticPii: true }),
      legacyCaller(TENANT),
      intake(newParty({ synthetic: true }), { ssn: SSN, synthetic: true }),
    ),
  ).toEqual({ error: ssnRefusedHereMessage() });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

test("a malformed SSN is a SPECIFIC refusal, and nothing is minted", () => {
  for (const bad of ["123456789", "123-45-678", "abc-de-fghi", ""])
    expect(
      createCompany(prodDeps(), legacyCaller(TENANT), intake(newParty(), { ssn: bad })),
      bad,
    ).toEqual({
      error: ssnFormatMessage(),
    });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

test("no keyring means REFUSE, never a plaintext write", () => {
  // Unreachable on a correctly-booted production box (FORMATION_PII_KEY is a boot invariant); it
  // exists so a misconfiguration is a refusal rather than an SSN in the clear.
  expect(
    createCompany(
      prodDeps({ pii: undefined }),
      legacyCaller(TENANT),
      intake(newParty(), { ssn: SSN }),
    ),
  ).toEqual({ error: ssnUnavailableMessage() });
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

test("a LOST bind CAS takes the SSN down with the company — one transaction", () => {
  const partyId = newParty();
  const losingParties: SqliteFormationPartyRepository = Object.create(parties);
  losingParties.bindToCompany = () => false;
  expect(
    createCompany(
      prodDeps({ parties: losingParties }),
      legacyCaller(TENANT),
      intake(partyId, { ssn: SSN }),
    ),
  ).toEqual({ error: formationPartyUnavailableMessage() });
  expect((db.prepare("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n).toBe(0);
  // An SSN that outlived the company row it was sealed against could never be decrypted again —
  // and would sit in the database with no filing to justify it.
  expect(
    (
      db
        .prepare("SELECT COUNT(*) AS n FROM formation_parties WHERE ssn_ciphertext IS NOT NULL")
        .get() as { n: number }
    ).n,
  ).toBe(0);
});

// ── the identity floor (§6.7) ──────────────────────────────────────────────────────────────

function worldDeps(over: Partial<WorldIdDeps> = {}): WorldIdDeps {
  return {
    cfg: { appId: "app", rpId: "rp", rpSigningKey: "k", action: "guardian-verification" },
    attestMinAge: 18,
    store: new SqliteWorldStore(db),
    requireGuardian: true,
    ...over,
  } as WorldIdDeps;
}

test("POST /companies is gated on PERSONHOOD — an unverified guardian cannot buy an LLC", () => {
  const world = worldDeps();
  expect(() => createCompany(deps({ world }), legacyCaller(TENANT), intake(newParty()))).toThrow(
    ApiError,
  );
  expect(() => createCompany(deps({ world }), legacyCaller(TENANT), intake(newParty()))).toThrow(
    /World ID verification/,
  );
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
});

// ── a deployment without the full product ──────────────────────────────────────────────────

test("on a deployment without the full product, a company for agents is refused first, before the personhood check, and nothing is created", () => {
  // The World gate requires a Guardian this tenant is not: the personhood check would throw, so
  // an answer at all says the refusal came before it.
  const world = worldDeps();
  const partyId = newParty();
  expect(
    createCompany(
      deps({ world, fullProductAvailable: false }),
      legacyCaller(TENANT),
      intake(partyId),
    ),
  ).toEqual({ error: companyForAgentsUnavailableMessage() });
  // No company row, the party still has no company, nothing counted against the quota, and no
  // request to the provider.
  expect(companies.listByTenant(TENANT)).toHaveLength(0);
  expect(parties.findOwned(TENANT, partyId)!.companyId).toBeNull();
  expect(companies.countChargeableByTenant(TENANT)).toBe(0);
  expect(
    (
      db
        .prepare("SELECT COUNT(*) AS n FROM formation_requests WHERE step = 'create_provider'")
        .get() as { n: number }
    ).n,
  ).toBe(0);
});

test("with the full product, or with the field absent, a company for agents is created as before", () => {
  const full = createCompany(
    deps({ fullProductAvailable: true }),
    legacyCaller(TENANT),
    intake(newParty()),
  );
  expect("companyId" in full).toBe(true);
  expect(companies.find((full as { companyId: string }).companyId)!.purposeKind).toBe("agent");

  const absent = createCompany(
    deps(),
    legacyCaller(TENANT),
    intake(newParty(), { names: SECOND_NAMES }),
  );
  expect("companyId" in absent).toBe(true);
  expect(companies.find((absent as { companyId: string }).companyId)!.purposeKind).toBe("agent");
});

test("the per-human ceiling counts COMPANIES, not agents — filings are the thing bounded", () => {
  const store = new SqliteWorldStore(db);
  store.recordVerification({
    nullifier: "null-1",
    action: "guardian-verification",
    tenantId: TENANT,
    credential: "orb",
    verifiedAt: NOW,
    issuerSchemaId: null,
    environment: "staging",
    expiresAtMin: null,
  });
  const world = worldDeps({ store, maxCompaniesPerHuman: 1 });
  expect(
    "companyId" in createCompany(deps({ world }), legacyCaller(TENANT), intake(newParty())),
  ).toBe(true);
  expect(() => createCompany(deps({ world }), legacyCaller(TENANT), intake(newParty()))).toThrow(
    /already controls 1 companies/,
  );
});

test("the COMPOSITION SEAM wires the company ceiling: config → deps → the door actually counts", () => {
  // The regression this exists for: `WORLD_MAX_COMPANIES_PER_HUMAN` parsed, the boot invariant
  // demanded it for production formation, `assertGuardianAllowed`'s company scope read it — and
  // `api/main.ts` built its `WorldIdDeps` literal WITHOUT it. Zero production callers, so a box
  // that believed it was bounded let one verified human buy unlimited Wyoming LLCs. Asserted
  // from `loadConfig` through the real builder, because a hand-written deps object in a test
  // proves only that the test wired it.
  const cfg = loadConfig({
    ARC_TESTNET_RPC_URL: "https://rpc.example",
    PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
    WORLD_APP_ID: "app_staging_1",
    WORLD_RP_ID: "app.example",
    WORLD_RP_SIGNING_KEY: "0xsigning",
    WORLD_REQUIRE_GUARDIAN: "true",
    WORLD_MAX_COMPANIES_PER_HUMAN: "2",
  });
  expect(cfg.world?.maxCompaniesPerHuman).toBe(2);

  const store = new SqliteWorldStore(db);
  store.recordVerification({
    nullifier: "null-seam",
    action: cfg.world!.action,
    tenantId: TENANT,
    credential: "orb",
    verifiedAt: NOW,
    issuerSchemaId: null,
    environment: "staging",
    expiresAtMin: null,
  });
  let counted = 0;
  const spy: SqliteWorldStore = Object.create(store);
  spy.countCompaniesForNullifier = (n: string, a: string) => {
    counted++;
    return store.countCompaniesForNullifier(n, a);
  };

  const world = buildWorldIdDeps(cfg.world!, spy);
  expect(world.maxCompaniesPerHuman).toBe(2);
  expect(
    "companyId" in createCompany(deps({ world }), legacyCaller(TENANT), intake(newParty())),
  ).toBe(true);
  // The ceiling was READ. Without it the company scope returns early and this stays 0.
  expect(counted).toBe(1);
});

test("an UNWIRED World block gates nothing — which is why production formation boot-fails", () => {
  // `assertGuardianAllowed` silently returns when `cfg.world` is undefined. That is the hole the
  // boot invariant closes; here it is, stated, so nobody mistakes it for a gate.
  expect(
    "companyId" in
      createCompany(deps({ world: undefined }), legacyCaller(TENANT), intake(newParty())),
  ).toBe(true);
});

// ── the derived paying predicate ───────────────────────────────────────────────────────────

test("hasLivePayment is FALSE until B1 writes a row, and true for a live quote only", () => {
  const id = (
    createCompany(deps(), legacyCaller(TENANT), intake(newParty())) as { companyId: string }
  ).companyId;
  expect(hasLivePayment(companies, id)).toBe(false);

  const quote = (status: string) =>
    db
      .prepare(
        `INSERT INTO formation_payments (payment_id, company_id, status, amount_usdc, nonce, valid_before)
         VALUES (?, ?, ?, '399000000', 'ff', 1)`,
      )
      .run(`pay-${status}`, id, status);

  quote("quoted");
  expect(hasLivePayment(companies, id)).toBe(true);
  // Terminal statuses are not live: a refund or an expired quote needs no second write anywhere,
  // which is the whole reason "paying" is derived rather than stored.
  db.prepare("UPDATE formation_payments SET status = 'refunded' WHERE company_id = ?").run(id);
  expect(hasLivePayment(companies, id)).toBe(false);
  // …and an absent reader answers false rather than throwing (the pre-B1 shape).
  expect(hasLivePayment(undefined, id)).toBe(false);
});

// ── the account its Guardian will be ───────────────────────────────────────────────────────

describe("where a company's Guardian is an account of its own", () => {
  let h: FounderHarness;
  let k: ReturnType<typeof founderKits>;
  let of: { companies: SqliteCompanyRepository; parties: SqliteFormationPartyRepository };

  beforeEach(() => {
    h = founderHarness({ invitationRequired: false });
    k = founderKits(h);
    of = {
      companies: new SqliteCompanyRepository(h.db),
      parties: new SqliteFormationPartyRepository(h.db),
    };
  });
  afterEach(() => h.close());

  /** The founders' database, every gate of the formed door met, the setting on. */
  function accountDeps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
    return deps({
      ...of,
      requests: new SqliteFormationRepository(h.db),
      transaction: (fn) => h.db.transaction(fn)(),
      world: worldFor(new SqliteWorldStore(h.db)),
      legalTexts: octoberLegalTexts(),
      screening: h.founder.screening,
      now: () => h.clock.ms,
      guardianFacts: guardianFactsOf(h.db),
      guardianAccounts: { founder: h.founder, offered: () => h.gate.offered },
      ...over,
    });
  }
  let humans = 0;
  /** A founder who is a real human, their kit kept, with no door's plan of an account. */
  async function founder(kept = true, how: "faceId" | "ownWallet" = "faceId") {
    const who = await k[how]();
    humans += 1;
    recordHuman(new SqliteWorldStore(h.db), who.accountId, `h${humans}`, h.clock.ms);
    if (kept) {
      const { hash, addresses } = kit(0);
      const { accountId } = who;
      h.founder.kits.keep({ accountId, addressesHash: hash, addresses, at: h.clock.ms });
    }
    return who;
  }
  const party = (who: TestFounder) =>
    of.parties.create({
      tenantId: who.accountId,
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
  const legalBody = (partyId: string) =>
    intake(partyId, { for: "legal_body", names: BARE_NAMES }) as Parameters<
      typeof createCompany
    >[2];
  const create = (who: TestFounder, d = accountDeps(), partyId = party(who)) =>
    runWithClearChecks(d.screening, who.accountId, () =>
      createCompany(d, who.caller, legalBody(partyId)),
    ) as { companyId: string; guardianAccount?: string };
  const rows = () => h.founder.guardianAccounts;
  const refusalOf = (run: () => unknown): unknown => {
    try {
      run();
    } catch (err) {
      return err;
    }
    throw new Error("expected a refusal");
  };
  const refused = (code: string, status: number) => ({
    code,
    status,
    message: LEGAL_BODY_SENTENCES[code as keyof typeof LEGAL_BODY_SENTENCES],
  });

  test("the company is born with its account bound to it, and the answer carries the account's address", async () => {
    const who = await founder();
    const made = create(who);
    const row = rows().inUseOf(made.companyId);
    expect(row).toMatchObject({
      companyId: made.companyId,
      accountId: who.accountId,
      state: "planned",
      boundAt: h.clock.ms,
      ownerKind: "owner_wallet",
      kitIndex: 0,
    });
    expect(made).toEqual({ companyId: made.companyId, guardianAccount: row?.address });
    // The wallet that owns it was checked, though it is not the one that signed in.
    expect(row?.owner).not.toBe(who.caller.wallet);
    expect(
      h.founder.screening.repo.latestScreened(
        { tenantId: who.accountId, kind: "wallet", key: row?.owner ?? "" },
        "production",
      )?.result,
    ).toBe("clear");
  });

  test("the account planned before is the one bound, and a second company has a second one with no door of the kit called", async () => {
    const who = await founder(false);
    const { planned } = (await k.keep(who, kit(0))).body;
    const first = create(who);
    expect(first.guardianAccount).toBe(planned.guardianAccount);
    const second = create(who, accountDeps({ maxPerTenant: 9 }));
    const [one, two] = [first, second].map((c) => rows().inUseOf(c.companyId));
    expect(two).toMatchObject({ companyId: second.companyId, kitIndex: 1 });
    expect(two?.address).toBe(second.guardianAccount);
    expect(two?.owner).not.toBe(one?.owner);
    expect(rows().list(who.accountId)).toHaveLength(2);
  });

  test("a founder with a wallet of their own: that wallet owns it", async () => {
    const who = await founder(true, "ownWallet");
    const made = create(who);
    expect(rows().inUseOf(made.companyId)).toMatchObject({
      owner: who.caller.wallet,
      ownerKind: "sign_in_wallet",
    });
  });

  test("no kit, no wallet left, or contracts not verified: refused before a row is written, the access list first", async () => {
    const none = await founder(false);
    const partyId = party(none);
    const attempt = (who: TestFounder, d = accountDeps()) =>
      refusalOf(() => createCompany(d, who.caller, legalBody(partyId)));
    expect(attempt(none)).toMatchObject(refused("recovery_kit_required", 409));

    h.gate.offered = false;
    expect(attempt(none)).toMatchObject(refused("guardian_accounts_closed", 503));
    // An account that is not on the list is told of the list and of nothing else, and World ID
    // comes after the kit.
    expect(attempt(none, accountDeps({ access: listedOnly([]) }))).toMatchObject(
      refused("access_by_invitation", 403),
    );
    h.gate.offered = true;
    expect(attempt(none, accountDeps({ world: undefined }))).toMatchObject(
      refused("recovery_kit_required", 409),
    );

    const full = await founder(false);
    const { hash, addresses } = kit(1);
    h.founder.kits.keep({
      accountId: full.accountId,
      addressesHash: hash,
      addresses,
      at: h.clock.ms,
    });
    for (let i = 0; i < 4; i += 1) {
      const { body } = await k.plan(full);
      k.bind(body.id, k.company(full.accountId));
    }
    expect(attempt(full)).toMatchObject(refused("owner_wallet_needed", 409));
    expect(of.companies.listByTenant(none.accountId)).toEqual([]);
    expect(of.parties.findOwned(none.accountId, partyId)?.companyId).toBeNull();
    expect(rows().list(none.accountId)).toEqual([]);
  });

  test("the wallet that will own it is checked with the one that signed in, before a row is written", async () => {
    const who = await founder();
    const d = accountDeps();
    const pending = refusalOf(() => createCompany(d, who.caller, legalBody(party(who))));
    expect(pending).toBeInstanceOf(ScreeningPending);
    const keys = (pending as ScreeningPending).subjects.flatMap((s) =>
      s.kind === "wallet" ? [s.address] : [],
    );
    // Both the session's wallet and the one that will own the account.
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(who.caller.wallet);
    expect(of.companies.listByTenant(who.accountId)).toEqual([]);
    expect(rows().list(who.accountId)).toEqual([]);
  });

  test("a bind that is lost rolls the company back with it, and asks for the kit", async () => {
    const who = await founder();
    const partyId = party(who);
    const { bind } = rows();
    rows().bind = () => false;
    expect(refusalOf(() => create(who, accountDeps(), partyId))).toMatchObject(
      refused("recovery_kit_required", 409),
    );
    expect(of.companies.listByTenant(who.accountId)).toEqual([]);
    expect(of.parties.findOwned(who.accountId, partyId)?.companyId).toBeNull();
    expect(rows().list(who.accountId)).toEqual([]);
    rows().bind = bind;
    expect(create(who, accountDeps(), partyId).guardianAccount).toMatch(/^0x/);
  });

  test("another wallet than the one that was checked: rolled back, and that one is to be checked", async () => {
    const who = await founder();
    const partyId = party(who);
    // Between the checks and the transaction, another company of theirs takes the first wallet.
    const taken: string[] = [];
    const d = accountDeps({
      transaction: (fn) =>
        h.db.transaction(() => {
          const other = k.company(who.accountId);
          const row = planGuardianAccount(h.founder, who.caller, h.clock.ms);
          rows().bind(row.guardianAccountId, other, h.clock.ms);
          taken.push(row.owner);
          return fn();
        })(),
    });
    const err = refusalOf(() => create(who, d, partyId));
    expect(err).toBeInstanceOf(ScreeningPending);
    const [subject, ...more] = (err as ScreeningPending).subjects;
    expect(more).toEqual([]);
    expect(subject).toMatchObject({ kind: "wallet" });
    expect(taken).not.toContain((subject as { address: string }).address);
    expect(of.companies.listByTenant(who.accountId)).toEqual([]);
    expect(of.parties.findOwned(who.accountId, partyId)?.companyId).toBeNull();
  });

  test("with the setting off nothing of an account is read or written, and the answer is today's, for a founder with a wallet of their own", async () => {
    const who = await founder(false, "ownWallet");
    const made = create(who, accountDeps({ guardianAccounts: undefined }));
    expect(made).toEqual({ companyId: made.companyId });
    expect(rows().list(who.accountId)).toEqual([]);
  });

  test("with the setting off, a founder whose wallet only signs in is refused before a row is written, right after the access list: their company could never have a Guardian", async () => {
    const who = await founder();
    const partyId = party(who);
    const off = { guardianAccounts: undefined, world: undefined };
    const attempt = (over: Partial<CreateCompanyDeps> = {}, caller = who.caller) =>
      refusalOf(() => createCompany(accountDeps({ ...off, ...over }), caller, legalBody(partyId)));
    expect(attempt()).toMatchObject(refused("guardian_accounts_closed", 503));
    // One of the wallets kept to own a company's account is no Guardian of an order either.
    const [kept] = h.founder.reserved.ofSignIn(
      h.sign_ins()[0]?.sub_organization_id as string,
      who.accountId,
    );
    expect(attempt({}, { ...who.caller, wallet: kept?.wallet as `0x${string}` })).toMatchObject(
      refused("guardian_accounts_closed", 503),
    );
    expect(attempt({ access: listedOnly([]) })).toMatchObject(refused("access_by_invitation", 403));
    expect(of.companies.listByTenant(who.accountId)).toEqual([]);
    expect(of.parties.findOwned(who.accountId, partyId)?.companyId).toBeNull();
    // A company for agents asks nothing of the wallet.
    const unasked = () => {
      throw new Error("nothing is read of the wallet");
    };
    const d = accountDeps({
      guardianAccounts: undefined,
      guardianFacts: { companyHasAccount: unasked, walletOnlySignsIn: unasked },
    });
    expect(createCompany(d, who.caller, intake(partyId))).toEqual({
      companyId: expect.any(String),
    });
  });

  test("nor for a company for agents, with the setting on", async () => {
    const who = await founder(false);
    h.gate.offered = false;
    const unread = new Proxy({} as FounderHarness["founder"], {
      get: () => {
        throw new Error("nothing of an account is read");
      },
    });
    const d = accountDeps({
      guardianAccounts: { founder: unread, offered: () => unread.kits && true },
    });
    const made = createCompany(d, who.caller, intake(party(who)));
    expect(made).toEqual({ companyId: expect.any(String) });
    expect(rows().list(who.accountId)).toEqual([]);
  });
});
