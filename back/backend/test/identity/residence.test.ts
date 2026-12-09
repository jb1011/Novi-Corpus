/**
 * Where the Guardian lives: the places the beta serves, the Guardian's current declaration, the
 * hold on a served answer that follows one that was not, an operator's exception for a named
 * account and its exact place, the one gate the doors call, and the address typed for a filing
 * read against the declaration.
 *
 * The database is real (in memory), and so is the World store the declarations are held to. Every
 * tenant is an invented address, and every reason a made-up one that names nobody.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { WorldIdDeps } from "../../src/api/routes/worldId";
import { ApiError } from "../../src/errors";
import {
  RESIDENCE_EXCLUDED_REGIONS,
  RESIDENCE_SERVED_COUNTRIES,
  type ResidenceDeps,
  US_STATE_CODES,
  US_STATE_CODE_BY_NAME,
  assertGuardianResidence,
  assertResidenceAtIdentityStart,
  currentDeclaration,
  declarationStanding,
  readPartyAddress,
  readUsState,
  residenceException,
  residenceServed,
  residenceStanding,
  residenceToConfirm,
} from "../../src/identity/residence";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { migrate, openDatabase } from "../../src/persistence/db";
import type { GuardianIdentityCheck } from "../../src/persistence/identityRepository";
import {
  type ResidenceDeclaration,
  type ResidenceRepository,
  SqliteResidenceRepository,
} from "../../src/persistence/residenceRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { recordHuman, worldFor } from "../helpers/customerCompanyFixtures";
import { recordException } from "../helpers/residenceFixtures";

const DAY = 86_400_000;
/** 7 December 2026, 12:00 UTC. */
const T0 = Date.UTC(2026, 11, 7, 12);
/** A tenant id as the session spells it: EIP-55 checksummed. */
const tenant = (n: number): Address =>
  getAddress(`0x${"ef".repeat(18)}${n.toString(16).padStart(4, "0")}`);
/** The nullifier of the World row `recordHuman` writes for a tenant in `beforeEach`. */
const nullifierOf = (tenantId: string) => `0xnullifier-${tenantId}`;

const NOT_SERVED = "During the beta, we do not offer this service where you live.";
const UNDER_REVIEW =
  "We are checking by hand what you told us about where you live, which can take up to two working days. Nothing was changed.";
const NOT_DECLARED =
  "Tell us where you live before this step. It is asked with the identity check.";

let db: Database.Database;
let repo: SqliteResidenceRepository;
let store: SqliteWorldStore;
let world: WorldIdDeps;
/** A production deployment's deps. */
let production: ResidenceDeps;
/** A test deployment's deps, the switch on. */
let sandbox: ResidenceDeps;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteResidenceRepository(db);
  store = new SqliteWorldStore(db);
  world = worldFor(store);
  production = { repo, environment: "production" };
  sandbox = { repo, environment: "sandbox" };
  for (const n of [1, 2, 3]) recordHuman(store, tenant(n), nullifierOf(tenant(n)), T0);
});
afterEach(() => db.close());

let clock = T0;
/** A declaration as the residence door writes it: the place, its flag by this build's scope, the
 *  nullifier of the tenant's World row, a minute after the one before. */
function declare(
  tenantId: string,
  country: string,
  region: string | null = null,
  over: {
    environment?: "sandbox" | "production";
    nullifier?: string | null;
    noticeVersion?: string;
  } = {},
): ResidenceDeclaration {
  clock += 60_000;
  return repo.appendDeclaration({
    tenantId,
    nullifier: over.nullifier === undefined ? nullifierOf(tenantId) : over.nullifier,
    country,
    region,
    served: residenceServed(country, region),
    wordingVersion: "wording-1",
    noticeVersion: over.noticeVersion ?? "notice-1",
    environment: over.environment ?? "production",
    declaredAt: clock,
  });
}

/** An operator's decision on the tenant's latest declaration, as the two commands write it. */
function decide(tenantId: string, decision: "accepted" | "refused") {
  const latest = repo.declarations(tenantId).at(-1);
  if (latest === undefined) throw new Error("no declaration to decide on");
  clock += 60_000;
  return repo.appendDecision({
    tenantId,
    declarationId: latest.declarationId,
    decision,
    reason: decision === "accepted" ? "a slip in the first answer" : "the answers do not agree",
    operator: "ops.example",
    operatorOsUser: "ops",
    decidedAt: clock,
  });
}

function refusalOf(run: () => unknown): ApiError {
  try {
    run();
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("no refusal");
}

/** The gate on production deps, required. */
const gate = (tenantId: string) => assertGuardianResidence(production, world, tenantId, true);

function expectRefused(tenantId: string, code: string, status: number, message: string): void {
  const err = refusalOf(() => gate(tenantId));
  expect({ code: err.code, status: err.status, message: err.message }).toEqual({
    code,
    status,
    message,
  });
}

const count = (table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** The identity record's one read here: the tenant's latest passed row, completed at `at`, or
 *  none. */
const passedAt = (at: number | undefined) => ({
  latestPassed: (tenantId: string) =>
    at === undefined
      ? undefined
      : ({ tenantId, status: "passed", startedAt: at - 60_000, completedAt: at } as Pick<
          GuardianIdentityCheck,
          "tenantId" | "status" | "startedAt" | "completedAt"
        > as GuardianIdentityCheck),
});

describe("the scope", () => {
  test("the beta serves the United States but North Carolina, and the United Kingdom", () => {
    expect([...RESIDENCE_SERVED_COUNTRIES].sort()).toEqual(["GBR", "USA"]);
    expect(Object.keys(RESIDENCE_EXCLUDED_REGIONS)).toEqual(["USA"]);
    expect([...(RESIDENCE_EXCLUDED_REGIONS.USA ?? [])]).toEqual(["NC"]);
    expect(Object.isFrozen(RESIDENCE_EXCLUDED_REGIONS)).toBe(true);
  });

  test("residenceServed: a state of the United States but North Carolina, and the United Kingdom; no territory, Crown dependency or overseas territory", () => {
    expect(residenceServed("USA", "TX")).toBe(true);
    expect(residenceServed("USA", "DC")).toBe(true);
    expect(residenceServed("USA", "NC")).toBe(false);
    expect(residenceServed("GBR", null)).toBe(true);
    // Spain; Puerto Rico; the United States Minor Outlying Islands; Jersey; Gibraltar; Iran.
    for (const country of ["ESP", "PRI", "UMI", "JEY", "GIB", "IRN"])
      expect(residenceServed(country, null), country).toBe(false);
    // The other territories and Crown dependencies are countries here too, and none is served.
    for (const country of ["GUM", "VIR", "ASM", "MNP", "GGY", "IMN", "BMU", "CYM"])
      expect(residenceServed(country, null), country).toBe(false);
  });

  test("residenceServed holds only a place a declaration may name: a state for the United States, none elsewhere", () => {
    expect(residenceServed("USA", null)).toBe(false);
    expect(residenceServed("USA", "ZZ")).toBe(false);
    expect(residenceServed("USA", "PR")).toBe(false);
    expect(residenceServed("GBR", "TX")).toBe(false);
    expect(residenceServed("usa", "TX")).toBe(false);
    expect(residenceServed("USA", "tx")).toBe(false);
    expect(residenceServed("gbr", null)).toBe(false);
  });

  test("the 51 codes: the fifty states and DC, written out", () => {
    expect(US_STATE_CODES.size).toBe(51);
    for (const code of ["NC", "DC", "TX", "WY"]) expect(US_STATE_CODES.has(code), code).toBe(true);
    for (const code of US_STATE_CODES) expect(code).toMatch(/^[A-Z]{2}$/);
    // The territories have country codes of their own.
    for (const code of ["PR", "GU", "VI", "AS", "MP", "UM"])
      expect(US_STATE_CODES.has(code), code).toBe(false);
  });
});

describe("the address typed for a filing, read against where the Guardian lives", () => {
  /** Declarations as a row spells them: a state for the United States, no region elsewhere.
   *  Frozen, as every address below: the reading changes nothing it is given. */
  const TEXAS = Object.freeze({ country: "USA", region: "TX" });
  const UNITED_KINGDOM = Object.freeze({ country: "GBR", region: null });
  /** An address as a party row holds it, frozen. */
  const typed = (country: string, region: string | null = null) =>
    Object.freeze({ country, region });

  test("the names' table: 52 entries for exactly the 51 codes, Washington DC the one second name", () => {
    expect(US_STATE_CODE_BY_NAME.size).toBe(52);
    expect(new Set(US_STATE_CODE_BY_NAME.values())).toEqual(US_STATE_CODES);
    const dc = [...US_STATE_CODE_BY_NAME].filter(([, code]) => code === "DC").map(([n]) => n);
    expect(dc.sort()).toEqual(["District of Columbia", "Washington DC"]);
    // Every name is plain A to Z and spaces, and every name and every code reads its own code: no
    // two names collide once read.
    for (const name of US_STATE_CODE_BY_NAME.keys()) expect(name).toMatch(/^[A-Za-z ]+$/);
    for (const [name, code] of US_STATE_CODE_BY_NAME) expect(readUsState(name), name).toBe(code);
    for (const code of US_STATE_CODES) expect(readUsState(code), code).toBe(code);
  });

  test("readUsState reads two letters of a code or a name in full, whatever the case, spaces or dots", () => {
    for (const region of ["TX", "tx", " T.X. ", "Texas", "TEXAS"])
      expect(readUsState(region), region).toBe("TX");
    for (const region of ["N.C.", "North Carolina"]) expect(readUsState(region), region).toBe("NC");
    for (const region of ["District of Columbia", "Washington DC"])
      expect(readUsState(region), region).toBe("DC");
  });

  test("readUsState reads nothing else: a territory, a blank, no region, a word it does not know", () => {
    for (const region of ["PR", "Puerto Rico", "", "  ", "Tex"])
      expect(readUsState(region), JSON.stringify(region)).toBeUndefined();
    expect(readUsState(null)).toBeUndefined();
  });

  test("readUsState decomposes the text first: a full-width form reads as its plain letter, a mark or a modifier letter is dropped", () => {
    // "Ｔｘ", full-width.
    expect(readUsState("Ｔｘ")).toBe("TX");
    // "Hawaiʻi" with the okina (U+02BB, a modifier letter), and with a left quote (U+2018).
    expect(readUsState("Hawaiʻi")).toBe("HI");
    expect(readUsState("Hawai‘i")).toBe("HI");
    // As built: a digit is not a letter, so it is dropped like a dot, and "T1X" reads TX.
    expect(readUsState("T1X")).toBe("TX");
  });

  test("readUsState reads nothing when a letter outside A to Z is left: a letter is never dropped", () => {
    // "ＮＣ TX", full-width NC: decomposed, it is "NC TX", which is no state.
    expect(readUsState("ＮＣ TX")).toBeUndefined();
    // A Cyrillic letter beside TX ("Ж TX").
    expect(readUsState("Ж TX")).toBeUndefined();
    // "TéX", precomposed (U+00E9) and decomposed (e, then U+0301): its accent dropped, it is "TEX",
    // which is no state.
    expect(readUsState("T\u00e9X")).toBeUndefined();
    expect(readUsState("Te\u0301X")).toBeUndefined();
    // Read against a declaration, each is not served.
    for (const region of ["ＮＣ TX", "Ж TX", "T\u00e9X"])
      expect(readPartyAddress(TEXAS, typed("USA", region)), region).toEqual({
        reading: "not_served",
        state: null,
      });
  });

  test("as built: a country in lower case is no country the scope reads, so the address is not served", () => {
    // The intake upper-cases the country before any row is written; this pins what the reading
    // gives one that was not.
    expect(readPartyAddress(TEXAS, typed("usa", "TX"))).toEqual({
      reading: "not_served",
      state: null,
    });
    expect(readPartyAddress(UNITED_KINGDOM, typed("gbr"))).toEqual({
      reading: "not_served",
      state: null,
    });
  });

  test("declared Texas: Texas is same; California and the United Kingdom differ; North Carolina, Spain, PR and an unread state are not served", () => {
    expect(readPartyAddress(TEXAS, typed("USA", "TX"))).toEqual({ reading: "same", state: "TX" });
    expect(readPartyAddress(TEXAS, typed("USA", "Texas"))).toEqual({
      reading: "same",
      state: "TX",
    });
    expect(readPartyAddress(TEXAS, typed("USA", "California"))).toEqual({
      reading: "differs",
      state: "CA",
    });
    expect(readPartyAddress(TEXAS, typed("GBR", "Greater London"))).toEqual({
      reading: "differs",
      state: null,
    });
    for (const region of ["NC", "North Carolina"])
      expect(readPartyAddress(TEXAS, typed("USA", region)), region).toEqual({
        reading: "not_served",
        state: "NC",
      });
    expect(readPartyAddress(TEXAS, typed("ESP", "Madrid"))).toEqual({
      reading: "not_served",
      state: null,
    });
    for (const region of ["PR", "Tex", "", null])
      expect(readPartyAddress(TEXAS, typed("USA", region)), String(region)).toEqual({
        reading: "not_served",
        state: null,
      });
  });

  test("declared the United Kingdom: the United Kingdom is same whatever region is typed; New York differs; Spain is not served", () => {
    for (const region of [null, "Greater London", "TX"])
      expect(readPartyAddress(UNITED_KINGDOM, typed("GBR", region)), String(region)).toEqual({
        reading: "same",
        state: null,
      });
    expect(readPartyAddress(UNITED_KINGDOM, typed("USA", "New York"))).toEqual({
      reading: "differs",
      state: "NY",
    });
    expect(readPartyAddress(UNITED_KINGDOM, typed("ESP", "Madrid"))).toEqual({
      reading: "not_served",
      state: null,
    });
  });

  test("not_served wins over differs", () => {
    // Each of these is in another place than the declared one, and in none this build serves.
    expect(readPartyAddress(UNITED_KINGDOM, typed("USA", "N.C."))).toEqual({
      reading: "not_served",
      state: "NC",
    });
    expect(readPartyAddress(UNITED_KINGDOM, typed("USA", "Puerto Rico"))).toEqual({
      reading: "not_served",
      state: null,
    });
    expect(readPartyAddress(TEXAS, typed("PRI"))).toEqual({ reading: "not_served", state: null });
  });

  test("an address in the declared place reads same, whatever the place: a declared Spain reads a Spanish address same, a French one not served, a British one differs", () => {
    // A declaration of a place the build does not serve reaches the reading only once the gate let
    // it through: an account's exception for exactly that place.
    const SPAIN = Object.freeze({ country: "ESP", region: null });
    for (const region of [null, "Madrid"])
      expect(readPartyAddress(SPAIN, typed("ESP", region)), String(region)).toEqual({
        reading: "same",
        state: null,
      });
    expect(readPartyAddress(SPAIN, typed("FRA", "Paris"))).toEqual({
      reading: "not_served",
      state: null,
    });
    expect(readPartyAddress(SPAIN, typed("GBR"))).toEqual({ reading: "differs", state: null });
    expect(readPartyAddress(SPAIN, typed("USA", "Texas"))).toEqual({
      reading: "differs",
      state: "TX",
    });
  });

  test("declared North Carolina: an address there reads same with its state; one whose state cannot be read is not served; Texas differs", () => {
    const NORTH_CAROLINA = Object.freeze({ country: "USA", region: "NC" });
    for (const region of ["North Carolina", "NC", "n.c."])
      expect(readPartyAddress(NORTH_CAROLINA, typed("USA", region)), region).toEqual({
        reading: "same",
        state: "NC",
      });
    for (const region of ["Ontario", "PR", "", null])
      expect(readPartyAddress(NORTH_CAROLINA, typed("USA", region)), String(region)).toEqual({
        reading: "not_served",
        state: null,
      });
    expect(readPartyAddress(NORTH_CAROLINA, typed("USA", "Texas"))).toEqual({
      reading: "differs",
      state: "TX",
    });
    expect(readPartyAddress(NORTH_CAROLINA, typed("ESP"))).toEqual({
      reading: "not_served",
      state: null,
    });
  });

  test("a country of three letters that is no country is not served", () => {
    for (const country of ["ZZZ", "XXX"]) {
      expect(readPartyAddress(TEXAS, typed(country)), country).toEqual({
        reading: "not_served",
        state: null,
      });
      expect(readPartyAddress(UNITED_KINGDOM, typed(country, "TX")), country).toEqual({
        reading: "not_served",
        state: null,
      });
    }
  });
});

describe("the current declaration", () => {
  test("is the tenant's latest row, its wallet stored in lower case", () => {
    expect(currentDeclaration(production, world, tenant(1))).toBeUndefined();
    declare(tenant(1), "ESP");
    const latest = declare(tenant(1), "USA", "TX");
    declare(tenant(2), "GBR");
    expect(currentDeclaration(production, world, tenant(1))).toEqual(latest);
    expect(latest.tenantId).toBe(tenant(1).toLowerCase());
  });

  test("a row written on a sandbox reads as none on production, and as itself on a sandbox", () => {
    const row = declare(tenant(1), "USA", "TX", { environment: "sandbox" });
    expect(currentDeclaration(production, world, tenant(1))).toBeUndefined();
    expect(currentDeclaration(sandbox, world, tenant(1))).toEqual(row);
    // A production row is not read on a sandbox either: each deployment reads its own.
    declare(tenant(2), "GBR");
    expect(currentDeclaration(sandbox, world, tenant(2))).toBeUndefined();
  });

  test("a row whose nullifier is not the tenant's current World row's reads as none; one with no nullifier counts", () => {
    declare(tenant(1), "USA", "TX", { nullifier: "0xnullifier-someone-else" });
    expect(currentDeclaration(production, world, tenant(1))).toBeUndefined();
    const plain = declare(tenant(2), "GBR", null, { nullifier: null });
    expect(currentDeclaration(production, world, tenant(2))).toEqual(plain);
    // Without World wired, a row that holds a nullifier agrees with no World row.
    const own = declare(tenant(3), "GBR");
    expect(currentDeclaration(production, world, tenant(3))).toEqual(own);
    expect(currentDeclaration(production, undefined, tenant(3))).toBeUndefined();
  });

  test("a second person who verified World ID on the account since did not make the first person's declaration", () => {
    declare(tenant(1), "USA", "TX");
    recordHuman(store, tenant(1), "0xnullifier-second-human", T0 + DAY);
    expect(currentDeclaration(production, world, tenant(1))).toBeUndefined();
    expectRefused(tenant(1), "residence_not_declared", 409, NOT_DECLARED);
  });
});

describe("the gate", () => {
  test("not required, it reads nothing and returns undefined", () => {
    const untouchable = new Proxy({} as ResidenceRepository, {
      get: () => {
        throw new Error("the gate read the repository");
      },
    });
    const deps: ResidenceDeps = { repo: untouchable, environment: "production" };
    expect(assertGuardianResidence(deps, undefined, tenant(1), false)).toBeUndefined();
    expect(assertGuardianResidence(deps, world, tenant(1), false)).toBeUndefined();
  });

  test("no current declaration is residence_not_declared, 409", () => {
    expectRefused(tenant(1), "residence_not_declared", 409, NOT_DECLARED);
  });

  test("a place out of scope is residence_not_served, 403, with the one sentence", () => {
    for (const [country, region] of [
      ["ESP", null],
      ["USA", "NC"],
      ["PRI", null],
      ["IRN", null],
    ] as const) {
      declare(tenant(1), country, region);
      expectRefused(tenant(1), "residence_not_served", 403, NOT_SERVED);
    }
  });

  test("a place in scope returns the current declaration, and the gate writes nothing", () => {
    const tx = declare(tenant(1), "USA", "TX");
    const gbr = declare(tenant(2), "GBR");
    const before = [
      count("guardian_residence_declarations"),
      count("guardian_residence_decisions"),
    ];
    expect(gate(tenant(1))).toEqual(tx);
    expect(gate(tenant(2))).toEqual(gbr);
    expect([
      count("guardian_residence_declarations"),
      count("guardian_residence_decisions"),
    ]).toEqual(before);
  });

  test("a row stored served for a place the scope no longer serves is refused: the gate reads the scope, not the flag", () => {
    // As an earlier build, whose scope served North Carolina, would have written it.
    db.prepare(
      `INSERT INTO guardian_residence_declarations
         (tenant_id, nullifier, country, region, served, wording_version, notice_version,
          environment, declared_at)
       VALUES (?, ?, 'USA', 'NC', 1, 'wording-1', 'notice-1', 'production', ?)`,
    ).run(tenant(1).toLowerCase(), nullifierOf(tenant(1)), T0);
    expect(currentDeclaration(production, world, tenant(1))?.served).toBe(true);
    expectRefused(tenant(1), "residence_not_served", 403, NOT_SERVED);
  });

  test("on a test deployment with the switch, the gate reads the sandbox's rows", () => {
    const row = declare(tenant(1), "USA", "TX", { environment: "sandbox" });
    expect(assertGuardianResidence(sandbox, world, tenant(1), true)).toEqual(row);
    declare(tenant(2), "ESP", null, { environment: "sandbox" });
    const err = refusalOf(() => assertGuardianResidence(sandbox, world, tenant(2), true));
    expect([err.code, err.status]).toEqual(["residence_not_served", 403]);
  });
});

describe("the hold", () => {
  test("a served answer after one that was not, with no decision, is residence_under_review, 409", () => {
    declare(tenant(1), "USA", "NC");
    declare(tenant(1), "USA", "TX");
    expectRefused(tenant(1), "residence_under_review", 409, UNDER_REVIEW);
    expect(residenceStanding(production, world, tenant(1)).state).toBe("held");
  });

  test("accepted, the gate returns the row, and a later move from Texas to London passes with no new decision", () => {
    declare(tenant(1), "USA", "NC");
    const tx = declare(tenant(1), "USA", "TX");
    decide(tenant(1), "accepted");
    expect(gate(tenant(1))).toEqual(tx);
    const gbr = declare(tenant(1), "GBR");
    expect(gate(tenant(1))).toEqual(gbr);
  });

  test("refused, the gate answers residence_not_served until an acceptance follows, and then passes", () => {
    declare(tenant(1), "USA", "NC");
    const tx = declare(tenant(1), "USA", "TX");
    decide(tenant(1), "refused");
    expectRefused(tenant(1), "residence_not_served", 403, NOT_SERVED);
    expect(residenceStanding(production, world, tenant(1)).state).toBe("refused");
    decide(tenant(1), "accepted");
    expect(gate(tenant(1))).toEqual(tx);
  });

  test("accepted, then a place not served, then a served one again: held again", () => {
    declare(tenant(1), "USA", "NC");
    declare(tenant(1), "USA", "TX");
    decide(tenant(1), "accepted");
    declare(tenant(1), "USA", "NC");
    expectRefused(tenant(1), "residence_not_served", 403, NOT_SERVED);
    declare(tenant(1), "USA", "TX");
    expectRefused(tenant(1), "residence_under_review", 409, UNDER_REVIEW);
  });

  test("a decision on the answer that was not served itself, taken before the served one, decides nothing", () => {
    declare(tenant(1), "USA", "NC");
    decide(tenant(1), "accepted");
    declare(tenant(1), "USA", "TX");
    expectRefused(tenant(1), "residence_under_review", 409, UNDER_REVIEW);
  });

  test("a served first answer, and a move between served places, are never held", () => {
    const tx = declare(tenant(1), "USA", "TX");
    expect(gate(tenant(1))).toEqual(tx);
    expect(residenceStanding(production, world, tenant(1)).state).toBe("served");
    const gbr = declare(tenant(1), "GBR");
    expect(gate(tenant(1))).toEqual(gbr);
    // A repeat of the same place, as at a renewal, is no new hold either.
    const again = declare(tenant(1), "GBR");
    expect(gate(tenant(1))).toEqual(again);
  });

  test("an answer not served written on a sandbox holds nothing on production", () => {
    declare(tenant(1), "USA", "NC", { environment: "sandbox" });
    const tx = declare(tenant(1), "USA", "TX");
    expect(gate(tenant(1))).toEqual(tx);
    // On the sandbox itself, the sandbox's own answers hold.
    declare(tenant(2), "USA", "NC", { environment: "sandbox" });
    declare(tenant(2), "USA", "TX", { environment: "sandbox" });
    const err = refusalOf(() => assertGuardianResidence(sandbox, world, tenant(2), true));
    expect([err.code, err.status]).toEqual(["residence_under_review", 409]);
  });

  test("an earlier answer stored served, for a place this build no longer serves, holds nothing: the hold reads the stored flag", () => {
    // As an earlier build, whose scope served North Carolina, would have written it.
    db.prepare(
      `INSERT INTO guardian_residence_declarations
         (tenant_id, nullifier, country, region, served, wording_version, notice_version,
          environment, declared_at)
       VALUES (?, ?, 'USA', 'NC', 1, 'wording-1', 'notice-1', 'production', ?)`,
    ).run(tenant(1).toLowerCase(), nullifierOf(tenant(1)), T0);
    const tx = declare(tenant(1), "USA", "TX");
    expect(assertGuardianResidence(production, world, tenant(1), true)).toEqual(tx);
  });

  test("each tenant's answers and decisions are its own", () => {
    declare(tenant(1), "USA", "NC");
    declare(tenant(2), "USA", "NC");
    declare(tenant(2), "USA", "TX");
    decide(tenant(2), "accepted");
    const tx = declare(tenant(1), "USA", "TX");
    expectRefused(tenant(1), "residence_under_review", 409, UNDER_REVIEW);
    decide(tenant(1), "accepted");
    expect(gate(tenant(1))).toEqual(tx);
    declare(tenant(3), "USA", "TX");
    expect(residenceStanding(production, world, tenant(3)).state).toBe("served");
  });

  test("the standing names each state the gate answers, and with no exception none is excepted", () => {
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "none",
      declaration: undefined,
    });
    const esp = declare(tenant(1), "ESP");
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "not_served",
      declaration: esp,
      excepted: false,
    });
    const tx = declare(tenant(1), "USA", "TX");
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "held",
      declaration: tx,
      excepted: false,
    });
    decide(tenant(1), "accepted");
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "served",
      declaration: tx,
      excepted: false,
    });
  });
});

describe("an operator's exception for a named account and its exact place", () => {
  const SPAIN = { country: "ESP" };
  const FRANCE = { country: "FRA" };
  const NORTH_CAROLINA = { country: "USA", region: "NC" };

  /** The standing of the tenant's latest declaration, read with `declarationStanding`. */
  const standingOf = (tenantId: string) => {
    const latest = repo.declarations(tenantId).at(-1);
    if (latest === undefined) throw new Error("no declaration");
    return declarationStanding(production, latest);
  };

  test("residenceException: the latest row for exactly the place on this environment, only while it is granted", () => {
    expect(
      residenceException(production, tenant(1), { country: "ESP", region: null }),
    ).toBeUndefined();
    const granted = recordException(repo, tenant(1), SPAIN);
    expect(residenceException(production, tenant(1), { country: "ESP", region: null })).toEqual(
      granted,
    );
    // Read under any spelling of the wallet, and only for its own place and its own account.
    expect(
      residenceException(production, tenant(1).toLowerCase(), { country: "ESP", region: null }),
    ).toEqual(granted);
    expect(
      residenceException(production, tenant(1), { country: "FRA", region: null }),
    ).toBeUndefined();
    expect(
      residenceException(production, tenant(2), { country: "ESP", region: null }),
    ).toBeUndefined();
    // Not on another environment.
    expect(
      residenceException(sandbox, tenant(1), { country: "ESP", region: null }),
    ).toBeUndefined();
    recordException(repo, tenant(1), SPAIN, "withdrawn");
    expect(
      residenceException(production, tenant(1), { country: "ESP", region: null }),
    ).toBeUndefined();
    const again = recordException(repo, tenant(1), SPAIN);
    expect(residenceException(production, tenant(1), { country: "ESP", region: null })).toEqual(
      again,
    );
  });

  test("declarationStanding: a place in scope reads as the hold says, never excepted", () => {
    const tx = declare(tenant(1), "USA", "TX");
    expect(declarationStanding(production, tx)).toStrictEqual({
      state: "served",
      excepted: false,
    });
    declare(tenant(2), "USA", "NC");
    declare(tenant(2), "USA", "TX");
    expect(standingOf(tenant(2))).toStrictEqual({ state: "held", excepted: false });
    decide(tenant(2), "accepted");
    expect(standingOf(tenant(2))).toStrictEqual({ state: "served", excepted: false });
    decide(tenant(2), "refused");
    expect(standingOf(tenant(2))).toStrictEqual({ state: "refused", excepted: false });
  });

  test("declarationStanding: Spain is not served with no exception, served and excepted with one, not served once withdrawn, served again once granted again", () => {
    declare(tenant(1), "ESP");
    expect(standingOf(tenant(1))).toStrictEqual({ state: "not_served", excepted: false });
    recordException(repo, tenant(1), SPAIN);
    expect(standingOf(tenant(1))).toStrictEqual({ state: "served", excepted: true });
    recordException(repo, tenant(1), SPAIN, "withdrawn");
    expect(standingOf(tenant(1))).toStrictEqual({ state: "not_served", excepted: false });
    recordException(repo, tenant(1), SPAIN);
    expect(standingOf(tenant(1))).toStrictEqual({ state: "served", excepted: true });
  });

  test("declarationStanding: an exception for France only does not let Spain through; one for North Carolina lets North Carolina through", () => {
    declare(tenant(1), "ESP");
    recordException(repo, tenant(1), FRANCE);
    expect(standingOf(tenant(1))).toStrictEqual({ state: "not_served", excepted: false });
    declare(tenant(2), "USA", "NC");
    recordException(repo, tenant(2), NORTH_CAROLINA);
    expect(standingOf(tenant(2))).toStrictEqual({ state: "served", excepted: true });
  });

  test("an exception for Spain and a declaration of France: not served, and the gate answers residence_not_served", () => {
    recordException(repo, tenant(1), SPAIN);
    const fra = declare(tenant(1), "FRA");
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "not_served",
      declaration: fra,
      excepted: false,
    });
    expectRefused(tenant(1), "residence_not_served", 403, NOT_SERVED);
  });

  test("Spain declared before the exception, then the exception, then Spain again: served and excepted, never held", () => {
    const first = declare(tenant(1), "ESP");
    expect(first.served).toBe(false);
    recordException(repo, tenant(1), SPAIN);
    const again = declare(tenant(1), "ESP");
    expect(again.served).toBe(false);
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "served",
      declaration: again,
      excepted: true,
    });
    expect(gate(tenant(1))).toEqual(again);
  });

  test("an operator's refusal recorded earlier on the account does not close an excepted place: the hold is not read", () => {
    declare(tenant(1), "USA", "NC");
    declare(tenant(1), "USA", "TX");
    decide(tenant(1), "refused");
    expect(residenceStanding(production, world, tenant(1)).state).toBe("refused");
    recordException(repo, tenant(1), SPAIN);
    const esp = declare(tenant(1), "ESP");
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "served",
      declaration: esp,
      excepted: true,
    });
    expect(gate(tenant(1))).toEqual(esp);
  });

  test("an exception written on a sandbox is not read by production deps, and is read by a sandbox's", () => {
    const esp = declare(tenant(1), "ESP");
    recordException(repo, tenant(1), SPAIN, "granted", { environment: "sandbox" });
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "not_served",
      declaration: esp,
      excepted: false,
    });
    expectRefused(tenant(1), "residence_not_served", 403, NOT_SERVED);
    const onSandbox = declare(tenant(1), "ESP", null, { environment: "sandbox" });
    expect(residenceStanding(sandbox, world, tenant(1))).toStrictEqual({
      state: "served",
      declaration: onSandbox,
      excepted: true,
    });
  });

  test("a second person who verified World ID on the account: none, exception or not", () => {
    declare(tenant(1), "ESP");
    recordException(repo, tenant(1), SPAIN);
    expect(residenceStanding(production, world, tenant(1)).state).toBe("served");
    recordHuman(store, tenant(1), "0xnullifier-second-human", T0 + DAY);
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "none",
      declaration: undefined,
    });
    expectRefused(tenant(1), "residence_not_declared", 409, NOT_DECLARED);
    // A declaration that holds another person's nullifier is no declaration of the account's either.
    declare(tenant(2), "ESP", null, { nullifier: "0xnullifier-someone-else" });
    recordException(repo, tenant(2), SPAIN);
    expect(residenceStanding(production, world, tenant(2)).state).toBe("none");
  });

  test("the exception follows the wallet, not the person: a second person who verified World ID on the account reads none, then declares Spain themselves and is served and excepted", () => {
    recordException(repo, tenant(1), SPAIN);
    declare(tenant(1), "ESP");
    recordHuman(store, tenant(1), "0xnullifier-second-human", T0 + DAY);
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "none",
      declaration: undefined,
    });
    // Their own declaration of the excepted place, under their own nullifier.
    const theirs = declare(tenant(1), "ESP", null, { nullifier: "0xnullifier-second-human" });
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "served",
      declaration: theirs,
      excepted: true,
    });
    expect(gate(tenant(1))).toEqual(theirs);
  });

  test("the gate returns an excepted declaration, and answers residence_not_served, 403, once the exception is withdrawn", () => {
    const esp = declare(tenant(1), "ESP");
    recordException(repo, tenant(1), SPAIN);
    expect(gate(tenant(1))).toEqual(esp);
    recordException(repo, tenant(1), SPAIN, "withdrawn");
    expectRefused(tenant(1), "residence_not_served", 403, NOT_SERVED);
  });

  test("a served declaration that follows an excepted Spain is held: the hold's rule is unchanged", () => {
    declare(tenant(1), "ESP");
    recordException(repo, tenant(1), SPAIN);
    expect(residenceStanding(production, world, tenant(1)).state).toBe("served");
    const tx = declare(tenant(1), "USA", "TX");
    expect(residenceStanding(production, world, tenant(1))).toStrictEqual({
      state: "held",
      declaration: tx,
      excepted: false,
    });
    expectRefused(tenant(1), "residence_under_review", 409, UNDER_REVIEW);
  });

  test("the identity check's start: an excepted declaration with the served notice passes; residence_to_confirm and guardian_notice_outdated by their own rules", () => {
    const mode = { residence: true, notice: true };
    const start = (identity: ReturnType<typeof passedAt>) =>
      assertResidenceAtIdentityStart(production, world, identity, tenant(1), mode);
    recordException(repo, tenant(1), SPAIN);
    const esp = declare(tenant(1), "ESP", null, { noticeVersion: GUARDIAN_PRIVACY_NOTICE.version });
    expect(start(passedAt(undefined))).toBeUndefined();
    expect(start(passedAt(esp.declaredAt - 1))).toBeUndefined();

    // A pass as new as the declaration: confirm again.
    const toConfirm = refusalOf(() => start(passedAt(esp.declaredAt)));
    expect([toConfirm.code, toConfirm.status]).toEqual(["residence_to_confirm", 409]);

    // Declared with a notice no longer served.
    declare(tenant(1), "ESP", null, { noticeVersion: "an-earlier-notice" });
    const outdated = refusalOf(() => start(passedAt(undefined)));
    expect([outdated.code, outdated.status]).toEqual(["guardian_notice_outdated", 409]);

    // Withdrawn: the gate answers first.
    recordException(repo, tenant(1), SPAIN, "withdrawn");
    const notServed = refusalOf(() => start(passedAt(undefined)));
    expect([notServed.code, notServed.status]).toEqual(["residence_not_served", 403]);
  });

  test("the gate writes nothing", () => {
    declare(tenant(1), "ESP");
    recordException(repo, tenant(1), SPAIN);
    const tables = [
      "guardian_residence_declarations",
      "guardian_residence_decisions",
      "guardian_residence_exceptions",
    ];
    const before = tables.map(count);
    gate(tenant(1));
    residenceStanding(production, world, tenant(1));
    expect(tables.map(count)).toEqual(before);
  });
});

describe("a declaration to confirm before the identity check starts again", () => {
  test("only when the tenant holds a passed check completed at or after the declaration", () => {
    const tx = declare(tenant(1), "USA", "TX");
    expect(residenceToConfirm(undefined, tx, tenant(1))).toBe(false);
    expect(residenceToConfirm(passedAt(undefined), tx, tenant(1))).toBe(false);
    expect(residenceToConfirm(passedAt(tx.declaredAt - 1), tx, tenant(1))).toBe(false);
    expect(residenceToConfirm(passedAt(tx.declaredAt), tx, tenant(1))).toBe(true);
    expect(residenceToConfirm(passedAt(tx.declaredAt + DAY), tx, tenant(1))).toBe(true);
  });
});
