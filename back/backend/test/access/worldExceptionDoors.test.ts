/**
 * An account Novi Corpus admits without World ID, at the three legal body doors that start
 * something: the statement message of a declared company, its creation, and the order.
 *
 * The account's only human record is the one the operator's command writes (`world-exception:add`,
 * `addWorldException`), on a production deployment after the account was put on the access list
 * (`access:add`). While its entry is on the list the doors serve it as they serve an account that
 * passed World ID: on a sandbox at once; on production once its automatic identity check stands
 * under the entry's reference, and without a standing identity record it is refused there as any
 * Guardian is. After `world-exception:remove` (`removeWorldException`) each door refuses it as an
 * account with no World ID, and writes nothing. A company cap of one per human counts its
 * companies.
 *
 * The real operator's commands, the real exception list, access list and World store, identity
 * records, the approved texts on production, over a real in-memory database. Every key is one of
 * anvil's published test accounts, never a real wallet, and every name and number is made up.
 */
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type AccessDeps, accessDepsOf } from "../../src/access/access";
import { addAccess } from "../../src/cli/access";
import { addWorldException, removeWorldException } from "../../src/cli/worldException";
import type { Config } from "../../src/config/env";
import { ApiError } from "../../src/errors";
import {
  IDENTITY_NOT_VERIFIED_MESSAGE,
  type IdentityDeps,
  currentRecord,
} from "../../src/identity/state";
import type {
  CustomerCompanyDeps,
  CustomerCompanyInput,
  CustomerStatementInput,
} from "../../src/legalBody/customerCompany";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { buildStatementMessage, statementTypedDataWire } from "../../src/legalBody/statement";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import { EXCEPTION_CREDENTIAL } from "../../src/persistence/worldStore";
import { withScreening } from "../../src/screening/screen";
import { legacyCaller, seedLegacyAccount } from "../helpers/accounts";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  APPROVED,
  CHAIN_ID,
  DECLARANT_OF_RECORD,
  FACTORY,
  SANDBOX_TYPED,
  type Signer,
  createThroughChecks,
  customerCompanyDeps,
  identityOver,
  passedIdentityRow,
  prepareThroughChecks,
  recordHuman,
  sandboxCustomerCompanyDeps,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import {
  type LegalBodyStores,
  appendCheck,
  customerCompany,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

const DAY = 24 * 60 * 60 * 1000;
const YEAR = 365 * DAY;

/** The account Novi Corpus admits without World ID, and an account that passed World ID: anvil's
 *  published accounts #2 and #3. */
const ADMITTED_SIGNER = ANVIL_ACCOUNT_2;
const WORLD_ID_SIGNER = ANVIL_ACCOUNT_3;
const ADMITTED = ADMITTED_SIGNER.address;
const WORLD_ID = WORLD_ID_SIGNER.address;
const WORLD_ID_NULLIFIER = "7002";

type Environment = "sandbox" | "production";
const ENVIRONMENTS: readonly Environment[] = ["sandbox", "production"];

/** What the operator's commands read of the configuration: a testnet's, and a mainnet's, where
 *  the access list is required. World ID records under the doors' own action. */
type Cfg = Pick<Config, "world" | "accessList" | "arcNetwork">;
const WORLD: NonNullable<Config["world"]> = {
  appId: "app_test",
  rpId: "rp_test",
  rpSigningKey: `0x${"1".repeat(64)}`,
  action: ACTION,
  requireGuardian: true,
  environment: "production",
  attestMinAge: 18,
};
const CFG: Record<Environment, Cfg> = {
  sandbox: { world: WORLD, accessList: { required: false }, arcNetwork: "testnet" },
  production: { world: WORLD, accessList: { required: true }, arcNetwork: "mainnet" },
};

/** Two declarations on each deployment, as its caller types them: on a sandbox a test name and
 *  number, each number its own; on production the title, never the declarant's name. */
const TYPED: Record<Environment, readonly [CustomerStatementInput, CustomerStatementInput]> = {
  sandbox: [
    SANDBOX_TYPED,
    { companyName: "Example Other Test Holdings LLC", filingNumber: "TEST-0002", synthetic: true },
  ],
  production: [
    { declarantTitle: "Manager", companyName: "Example Holdings LLC", filingNumber: "TEST-0001" },
    {
      declarantTitle: "Manager",
      companyName: "Example Other Holdings LLC",
      filingNumber: "TEST-0002",
    },
  ],
};

/** What a door answers: served, or its refusal. */
type DoorAnswer = "served" | { code: string; status: number; message: string };

const NOT_VERIFIED: DoorAnswer = {
  code: "guardian_not_verified",
  status: 403,
  message: "the guardian must complete World ID verification first",
};
const IDENTITY_NOT_VERIFIED: DoorAnswer = {
  code: "guardian_identity_not_verified",
  status: 403,
  message: IDENTITY_NOT_VERIFIED_MESSAGE,
};

let s: LegalBodyStores;
let clock: { now: number };
let identityRepo: SqliteIdentityRepository;
let identity: IdentityDeps;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  // The access list, the exception command and its record read the wallet table: both accounts
  // of before, as the backfill writes them.
  seedLegacyAccount(db, ADMITTED);
  seedLegacyAccount(db, WORLD_ID);
  s = openLegalBodyStores(db);
  // The real time, to the second: the database's own clock dates the rows the caps count.
  clock = { now: Math.floor(Date.now() / 1000) * 1000 };
  identityRepo = new SqliteIdentityRepository(db);
  identity = identityOver(identityRepo, () => clock.now);
  // The commands and a created company each write an ops line: kept off stdout here.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

// ── The accounts ─────────────────────────────────────────────────────────────────────────────

const accessList = () => new SqliteAccessListRepository(s.db);

/** The human records of the account, as the table holds them. */
const humanRecordsOf = (tenantId: Address) =>
  s.db
    .prepare(
      "SELECT credential, nullifier, environment FROM guardian_verifications WHERE tenant_id = ?",
    )
    .all(tenantId);

/**
 * The account admitted on `environment` as the operator admits it: on production put on the access
 * list first, then on the exception list. Answers the entry's reference, the nullifier of the one
 * human record the account holds.
 */
function admit(environment: Environment): string {
  if (environment === "production")
    addAccess(
      s.db,
      CFG.production,
      ADMITTED,
      { label: "entry-a", operator: "op-a", yes: true },
      () => clock.now - 2 * DAY,
    );
  addWorldException(
    s.db,
    CFG[environment],
    ADMITTED,
    { label: "entry-a", reason: "admitted by hand", operator: "op-a", yes: true },
    () => clock.now - DAY,
  );
  const entry = new SqliteWorldIdExceptionRepository(s.db).find(ADMITTED);
  if (entry === undefined) throw new Error("the account is not on the exception list");
  expect(humanRecordsOf(ADMITTED)).toEqual([
    { credential: EXCEPTION_CREDENTIAL, nullifier: entry.reference, environment },
  ]);
  return entry.reference;
}

/** An account that passed World ID, on production put on the access list too. */
function worldIdAccount(environment: Environment): void {
  if (environment === "production")
    addAccess(
      s.db,
      CFG.production,
      WORLD_ID,
      { label: "entry-b", operator: "op-a", yes: true },
      () => clock.now - 2 * DAY,
    );
  recordHuman(s.store, WORLD_ID, WORLD_ID_NULLIFIER, clock.now - DAY);
}

/** The account's passed identity record as the automatic check's adapter writes one (no
 *  operator): completed a month ago, due at `expiresAt`, naming the human record `nullifier`. */
function automaticRecord(tenantId: Address, nullifier: string, expiresAt: number): void {
  const at = clock.now - 30 * DAY;
  identityRepo.append(
    {
      ...passedIdentityRow(tenantId, { at, expiresAt, nullifier }),
      operator: null,
      operatorOsUser: null,
    },
    { kind: "recorded", at, actor: "system", actorOsUser: null, reasonCode: null, reason: null },
  );
}

// ── The doors ────────────────────────────────────────────────────────────────────────────────

/** The deployment's access list, as the composition root wires it: required on production. */
const accessOf = (environment: Environment): AccessDeps =>
  accessDepsOf(
    CFG[environment].accessList.required,
    accessList(),
    new SqliteAccountRepository(s.db),
  );

/** The declared doors of `environment`: on production a deployment that charges, the checks
 *  answering clear, the identity record read on the test's clock; on a sandbox no identity record
 *  and no checks, as on the testnet box. */
function declaredDeps(
  environment: Environment,
  over: Partial<CustomerCompanyDeps> = {},
): CustomerCompanyDeps {
  const access = accessOf(environment);
  return environment === "production"
    ? customerCompanyDeps(s, () => clock.now, { identity, access, ...over })
    : sandboxCustomerCompanyDeps(s, () => clock.now, { access, ...over });
}

/** The order door of `environment`: on production serving an approved agreement. */
function orderDeps(environment: Environment): LegalBodyOrderDeps {
  const access = accessOf(environment);
  return environment === "production"
    ? legalBodyOrderDeps(s, {
        environment: "production",
        identity,
        texts: legalTextsWithStatus({ agreement: "approved" }),
        now: () => clock.now,
        access,
      })
    : legalBodyOrderDeps(s, { now: () => clock.now, access });
}

/** The World deps with a company cap of one per human, on `environment`'s World configuration. */
const cappedWorld = (environment: Environment) =>
  worldFor(s.store, {
    environment: environment === "sandbox" ? "staging" : "production",
    maxCompaniesPerHuman: 1,
  });

/** The statement door's answer to `typed`, and the body the signer then sends to the create door:
 *  the sentence it was served, signed. */
async function served(deps: CustomerCompanyDeps, signer: Signer, typed: CustomerStatementInput) {
  const statement = prepareThroughChecks(deps, signer.address, typed);
  const issuedAt = BigInt(Math.floor(clock.now / 1000));
  const wire = statementTypedDataWire(
    deps.chainId,
    deps.factory,
    buildStatementMessage(statement.fields, deps.text, issuedAt),
  );
  const signature = (await signer.signTypedData(JSON.parse(JSON.stringify(wire)))) as Hex;
  const body: CustomerCompanyInput = { ...typed, issuedAt: issuedAt.toString(), signature };
  return { statement, body };
}

/** A production body signed over the sentence of `typed` with the declarant of record, built here:
 *  for a door that refuses before it serves a sentence. */
async function signedByHand(
  signer: Signer,
  typed: CustomerStatementInput,
): Promise<CustomerCompanyInput> {
  const issuedAt = BigInt(Math.floor(clock.now / 1000));
  const message = buildStatementMessage(
    {
      declarantName: DECLARANT_OF_RECORD,
      declarantTitle: typed.declarantTitle ?? "",
      companyName: typed.companyName,
      filingNumber: typed.filingNumber,
      jurisdiction: "WY",
      guardian: signer.address,
    },
    APPROVED,
    issuedAt,
  );
  const wire = statementTypedDataWire(CHAIN_ID, FACTORY, message);
  const signature = (await signer.signTypedData(JSON.parse(JSON.stringify(wire)))) as Hex;
  return { ...typed, issuedAt: issuedAt.toString(), signature };
}

/** A company of `signer` declared through the statement door and the create door, then checked:
 *  by its operator on production, by the sandbox itself there. */
async function declared(
  environment: Environment,
  signer: Signer,
  typed: CustomerStatementInput,
  deps: CustomerCompanyDeps = declaredDeps(environment),
) {
  const { statement, body } = await served(deps, signer, typed);
  const out = await createThroughChecks(deps, signer.address, body);
  if (environment === "production") appendCheck(s.checks, out.companyId, "passed");
  return { statement, ...out };
}

/** The order door, through its checks, for `signer`'s company. */
function ordered(environment: Environment, signer: Signer, companyId: string) {
  const deps = orderDeps(environment);
  return withScreening(deps.screening, signer.address, () =>
    createOrder(deps, legacyCaller(signer.address), { companyId }),
  );
}

/** The three doors, in the order a Guardian meets them, and what the way through leaves, without
 *  what names the account. */
async function throughTheDoors(
  environment: Environment,
  signer: Signer,
  typed: CustomerStatementInput,
) {
  const run = await declared(environment, signer, typed);
  const order = await ordered(environment, signer, run.companyId);
  return {
    ...run,
    outcome: {
      created: run.created,
      check: s.checks.latest(run.companyId)?.result,
      order: { ofItsCompany: order.companyId === run.companyId, state: order.state },
      orders: s.repo.listByTenant(signer.address).length,
    },
  };
}

/** What a door answers to `run`: served, or its refusal. */
async function answerOf(run: () => unknown): Promise<DoorAnswer> {
  try {
    await run();
    return "served";
  } catch (err) {
    if (err instanceof ApiError)
      return { code: err.code, status: err.status, message: err.message };
    throw err;
  }
}

/** What each of the three doors answers `signer` now, through its checks: the statement message
 *  for `typed`, the creation from `body`, the order for `companyId`. */
async function answersAt(
  environment: Environment,
  signer: Signer,
  request: { typed: CustomerStatementInput; body: CustomerCompanyInput; companyId: string },
): Promise<DoorAnswer[]> {
  const declaredDoors = declaredDeps(environment);
  return [
    await answerOf(() => prepareThroughChecks(declaredDoors, signer.address, request.typed)),
    await answerOf(() => createThroughChecks(declaredDoors, signer.address, request.body)),
    await answerOf(() => ordered(environment, signer, request.companyId)),
  ];
}

const count = (table: string): number =>
  (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** The rows of every table the three doors write (their checks' verdicts included), and the
 *  agreements stored. */
const rowsOfTheDoors = () => ({
  companies: count("companies"),
  company_declarations: count("company_declarations"),
  company_checks: count("company_checks"),
  legal_bodies: count("legal_bodies"),
  legal_body_events: count("legal_body_events"),
  charter_grants: count("charter_grants"),
  screenings: count("screenings"),
  agreements: s.docStore.files.size,
});

/** Those rows, and every change the connection has made to any table. */
const written = () => ({
  ...rowsOfTheDoors(),
  changes: (s.db.prepare("SELECT total_changes() AS n").get() as { n: number }).n,
});

// ── Served ───────────────────────────────────────────────────────────────────────────────────

describe("on a sandbox", () => {
  test("an account Novi Corpus admits without World ID is served at the statement message, the creation and the order, as an account that passed World ID is", async () => {
    const reference = admit("sandbox");
    worldIdAccount("sandbox");

    const admitted = await throughTheDoors("sandbox", ADMITTED_SIGNER, TYPED.sandbox[0]);
    const worldId = await throughTheDoors("sandbox", WORLD_ID_SIGNER, TYPED.sandbox[1]);

    // The statement door served it on the exception's record, and the declaration names it.
    expect(admitted.statement.verification).toMatchObject({
      tenantId: ADMITTED,
      credential: EXCEPTION_CREDENTIAL,
      nullifier: reference,
    });
    expect(admitted.statement.fields.guardian).toBe(ADMITTED);
    expect(s.declarations.find(admitted.companyId)?.humanNullifier).toBe(reference);
    expect(admitted.outcome).toEqual({
      created: true,
      check: "passed",
      order: { ofItsCompany: true, state: "draft" },
      orders: 1,
    });
    expect(admitted.outcome).toEqual(worldId.outcome);
  });
});

describe("on production, the access list required", () => {
  test("on both lists, its automatic identity check standing under the entry's reference: served at the three doors, as an account that passed World ID is", async () => {
    const reference = admit("production");
    automaticRecord(ADMITTED, reference, clock.now + 3 * YEAR);
    worldIdAccount("production");
    automaticRecord(WORLD_ID, WORLD_ID_NULLIFIER, clock.now + 3 * YEAR);
    expect([accessList().isListed(ADMITTED), accessList().isListed(WORLD_ID)]).toEqual([
      true,
      true,
    ]);

    const admitted = await throughTheDoors("production", ADMITTED_SIGNER, TYPED.production[0]);
    const worldId = await throughTheDoors("production", WORLD_ID_SIGNER, TYPED.production[1]);

    // Served on the exception's record, recorded under production, and the declarant's name is the
    // identity record's.
    expect(admitted.statement.verification).toMatchObject({
      tenantId: ADMITTED,
      credential: EXCEPTION_CREDENTIAL,
      nullifier: reference,
      environment: "production",
    });
    expect(admitted.statement.fields).toMatchObject({
      declarantName: DECLARANT_OF_RECORD,
      guardian: ADMITTED,
    });
    expect(s.declarations.find(admitted.companyId)?.humanNullifier).toBe(reference);
    expect(admitted.outcome).toEqual({
      created: true,
      check: "passed",
      order: { ofItsCompany: true, state: "draft" },
      orders: 1,
    });
    expect(admitted.outcome).toEqual(worldId.outcome);
  });

  /** A request of `signer` at each door: a declaration, a body signed over its sentence, and a
   *  checked company of the account written straight to its table. */
  async function requestOf(signer: Signer, humanNullifier: string) {
    const typed = TYPED.production[0];
    return {
      typed,
      body: await signedByHand(signer, typed),
      companyId: customerCompany(s, signer.address, { humanNullifier }),
    };
  }

  test("with no identity record: each door answers guardian_identity_not_verified, the refusal an account that passed World ID gets there, and writes nothing", async () => {
    const reference = admit("production");
    worldIdAccount("production");
    const admittedRequest = await requestOf(ADMITTED_SIGNER, reference);
    const worldIdRequest = await requestOf(WORLD_ID_SIGNER, WORLD_ID_NULLIFIER);
    const before = written();

    const refused = [IDENTITY_NOT_VERIFIED, IDENTITY_NOT_VERIFIED, IDENTITY_NOT_VERIFIED];
    expect(await answersAt("production", ADMITTED_SIGNER, admittedRequest)).toEqual(refused);
    expect(await answersAt("production", WORLD_ID_SIGNER, worldIdRequest)).toEqual(refused);
    expect(written()).toEqual(before);
  });

  test("with its automatic identity record expired: the same refusal, as for an account that passed World ID, and nothing is written", async () => {
    const reference = admit("production");
    automaticRecord(ADMITTED, reference, clock.now - DAY);
    worldIdAccount("production");
    automaticRecord(WORLD_ID, WORLD_ID_NULLIFIER, clock.now - DAY);
    const admittedRequest = await requestOf(ADMITTED_SIGNER, reference);
    const worldIdRequest = await requestOf(WORLD_ID_SIGNER, WORLD_ID_NULLIFIER);
    const before = written();

    const refused = [IDENTITY_NOT_VERIFIED, IDENTITY_NOT_VERIFIED, IDENTITY_NOT_VERIFIED];
    expect(await answersAt("production", ADMITTED_SIGNER, admittedRequest)).toEqual(refused);
    expect(await answersAt("production", WORLD_ID_SIGNER, worldIdRequest)).toEqual(refused);
    expect(written()).toEqual(before);
  });
});

// ── After a removal ──────────────────────────────────────────────────────────────────────────

describe.each(ENVIRONMENTS)("after world-exception:remove, on %s", (environment) => {
  test("each of the three doors answers guardian_not_verified, and nothing is written", async () => {
    const reference = admit(environment);
    if (environment === "production") automaticRecord(ADMITTED, reference, clock.now + 3 * YEAR);
    // While on the list: a company declared and checked, and the sentence of a second one served
    // and signed.
    const first = await declared(environment, ADMITTED_SIGNER, TYPED[environment][0]);
    expect(first.created).toBe(true);
    const second = await served(declaredDeps(environment), ADMITTED_SIGNER, TYPED[environment][1]);

    expect(
      removeWorldException(
        s.db,
        CFG[environment],
        ADMITTED,
        { reason: "entry ended", operator: "op-b", yes: true },
        () => clock.now,
      ),
    ).toMatchObject({ written: true });
    // On production the account is still on the access list, and its identity record stands: what
    // the doors refuse is the human record.
    if (environment === "production") {
      expect(accessList().isListed(ADMITTED)).toBe(true);
      expect(currentRecord(identityRepo, ADMITTED, clock.now, "production")).toMatchObject({
        status: "passed",
        nullifier: reference,
      });
    }
    const before = written();

    expect(
      await answersAt(environment, ADMITTED_SIGNER, {
        typed: TYPED[environment][1],
        body: second.body,
        companyId: first.companyId,
      }),
    ).toEqual([NOT_VERIFIED, NOT_VERIFIED, NOT_VERIFIED]);
    expect(written()).toEqual(before);
    expect(s.repo.listByTenant(ADMITTED)).toHaveLength(0);
  });
});

// ── The company cap ──────────────────────────────────────────────────────────────────────────

describe.each(ENVIRONMENTS)("with a company cap of one per human, on %s", (environment) => {
  test("the account's second company is refused guardian_company_cap, and is not written", async () => {
    const reference = admit(environment);
    if (environment === "production") automaticRecord(ADMITTED, reference, clock.now + 3 * YEAR);
    const capped = declaredDeps(environment, { world: cappedWorld(environment) });

    const first = await declared(environment, ADMITTED_SIGNER, TYPED[environment][0], capped);
    expect(first.created).toBe(true);
    // The cap is counted at the creation: the second sentence is still served.
    const second = await served(capped, ADMITTED_SIGNER, TYPED[environment][1]);
    const before = rowsOfTheDoors();

    await expect(createThroughChecks(capped, ADMITTED, second.body)).rejects.toMatchObject({
      code: "guardian_company_cap",
      status: 403,
      message: "this human already controls 1 companies (max 1)",
    });
    expect(rowsOfTheDoors()).toEqual(before);
    expect(s.companies.listByTenant(ADMITTED)).toHaveLength(1);
  });
});
