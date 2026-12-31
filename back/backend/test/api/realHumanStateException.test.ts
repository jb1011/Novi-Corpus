/**
 * The real-human check, for an account Novi Corpus admits without World ID.
 *
 * Such an account has a human record of its own kind (credential `novi_exception`, nullifier its
 * list entry's reference), and the store serves that record only while the entry is active.
 * `realHumanState` accepts it beside the credentials of the verification path, and holds it to the
 * same environment checks as any other row: on production, the World configuration and the
 * record's own environment, which is that of the deployment its entry was added on.
 * `assertRealHuman` answers the same, with the refusals it has always thrown.
 *
 * Every address is invented, never a real wallet.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { WorldIdConfig } from "../../src/adapters/worldid/guardianGate";
import { ApiError } from "../../src/api/errors";
import {
  type WorldIdDeps,
  assertRealHuman,
  buildWorldIdDeps,
  realHumanState,
} from "../../src/api/routes/worldId";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import {
  EXCEPTION_CREDENTIAL,
  type GuardianVerification,
  SqliteWorldStore,
  newExceptionReference,
} from "../../src/persistence/worldStore";
import { seedLegacyAccount } from "../helpers/accounts";

const ACTION = "guardian-verification";
const ENVIRONMENTS = ["sandbox", "production"] as const;
type Environment = (typeof ENVIRONMENTS)[number];
type Refusal = { code: string; status: number; message: string };

/** An invented account, checksummed like the session's tenant. */
const TENANT = getAddress("0xe8ce990000000000000000000000000000a0001a");

/** 2026-12-23T10:00:00Z. */
const T0 = Date.parse("2026-12-23T10:00:00.000Z");
const HOUR = 3_600_000;

let db: Database.Database;
let store: SqliteWorldStore;
let list: SqliteWorldIdExceptionRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  // The account of before, as the backfill writes it: an exception record is served through the
  // wallet table.
  seedLegacyAccount(db, TENANT);
  store = new SqliteWorldStore(db);
  list = new SqliteWorldIdExceptionRepository(db);
});
afterEach(() => db.close());

/** World ID wired the way the API wires it, through its one builder. */
function world(environment: WorldIdConfig["environment"] = "production"): WorldIdDeps {
  return buildWorldIdDeps(
    {
      appId: "app_test",
      rpId: "rp_test",
      rpSigningKey: `0x${"1".repeat(64)}`,
      action: ACTION,
      environment,
      attestMinAge: 18,
      requireGuardian: true,
    },
    store,
  );
}

/** The account's human record as an account Novi Corpus admits without World ID: the exception
 *  credential, the list entry's reference as its nullifier, no schema, and the environment of the
 *  deployment it is added on. */
function exceptionRecord(
  reference: string,
  environment: Environment,
  at: number = T0,
): GuardianVerification {
  const row: GuardianVerification = {
    nullifier: reference,
    action: ACTION,
    tenantId: TENANT,
    issuerSchemaId: null,
    credential: EXCEPTION_CREDENTIAL,
    environment,
    verifiedAt: at,
    expiresAtMin: null,
  };
  expect(store.recordVerification(row)).toBe(true);
  return row;
}

/** The account's entry on the list, active from `at`, under `reference`. */
function addEntry(reference: string, environment: Environment, at: number = T0): void {
  const added = list.add({
    address: TENANT,
    reference,
    environment,
    label: "entry-a",
    reason: "no World ID path",
    at,
    operator: "op-a",
    osUser: "deploy",
  });
  expect(added.written).toBe(true);
}

/** The account's entry, removed at `at`. */
function removeEntry(at: number = T0 + HOUR): void {
  const removed = list.remove({
    address: TENANT,
    reason: "entry closed",
    at,
    operator: "op-b",
    osUser: "root",
  });
  expect(removed.written).toBe(true);
}

/** A redeemed waiver, recorded as the waiver route records one: no schema and no environment. */
function waived(at: number = T0): GuardianVerification {
  const codeHash = createHash("sha256").update(`example-waiver-code-${TENANT}`).digest("hex");
  const row: GuardianVerification = {
    nullifier: `waiver:${codeHash}`,
    action: ACTION,
    tenantId: TENANT,
    issuerSchemaId: null,
    credential: "waiver",
    environment: null,
    verifiedAt: at,
    expiresAtMin: null,
  };
  expect(store.recordVerification(row)).toBe(true);
  return row;
}

/** The refusal `fn` throws, or undefined when it throws none. */
function refusalOf(fn: () => unknown): Refusal | undefined {
  try {
    fn();
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return { code: err.code, status: err.status, message: err.message };
  }
  return undefined;
}

describe.each(ENVIRONMENTS)(
  "realHumanState on a %s deployment, World configured for production",
  (environment: Environment) => {
    test("an exception record with an active entry is ok, with that record, and assertRealHuman returns it", () => {
      const reference = newExceptionReference();
      const row = exceptionRecord(reference, environment);
      addEntry(reference, environment);

      const state = realHumanState(world(), TENANT, environment);
      expect(state).toStrictEqual({ ok: true, verification: row });
      expect(state.ok ? state.verification.credential : state.reason).toBe("novi_exception");
      expect(refusalOf(() => assertRealHuman(world(), TENANT, environment))).toBeUndefined();
      expect(assertRealHuman(world(), TENANT, environment)).toStrictEqual(row);
    });

    test("an exception record whose entry is removed is not_verified, and assertRealHuman refuses it as guardian_not_verified", () => {
      const reference = newExceptionReference();
      exceptionRecord(reference, environment);
      addEntry(reference, environment);
      removeEntry();

      expect(realHumanState(world(), TENANT, environment)).toStrictEqual({
        ok: false,
        reason: "not_verified",
      });
      expect(refusalOf(() => assertRealHuman(world(), TENANT, environment))).toStrictEqual({
        code: "guardian_not_verified",
        status: 403,
        message: "the guardian must complete World ID verification first",
      });
    });

    test("an exception record that was never listed is not_verified", () => {
      exceptionRecord(newExceptionReference(), environment);
      expect(realHumanState(world(), TENANT, environment)).toStrictEqual({
        ok: false,
        reason: "not_verified",
      });
    });

    test("a waiver row alone is waiver, as before", () => {
      waived();
      expect(realHumanState(world(), TENANT, environment)).toStrictEqual({
        ok: false,
        reason: "waiver",
      });
    });

    test("a waiver row and a newer exception record: ok while the entry is active, waiver once it is removed", () => {
      waived(T0);
      const reference = newExceptionReference();
      const row = exceptionRecord(reference, environment, T0 + 1);
      addEntry(reference, environment);
      expect(realHumanState(world(), TENANT, environment)).toStrictEqual({
        ok: true,
        verification: row,
      });

      // The removal does not leave the account verified: the store serves the waiver row again,
      // and the waiver is refused as it always was.
      removeEntry();
      expect(realHumanState(world(), TENANT, environment)).toStrictEqual({
        ok: false,
        reason: "waiver",
      });
    });
  },
);

describe("realHumanState on a production deployment, for an exception with an active entry", () => {
  test("not_production: World configured for staging", () => {
    const reference = newExceptionReference();
    exceptionRecord(reference, "production");
    addEntry(reference, "production");
    expect(realHumanState(world("staging"), TENANT, "production")).toStrictEqual({
      ok: false,
      reason: "not_production",
    });
  });

  test("row_not_production: a record and an entry made on a sandbox deployment do not count on production", () => {
    const reference = newExceptionReference();
    exceptionRecord(reference, "sandbox");
    addEntry(reference, "sandbox");
    expect(realHumanState(world(), TENANT, "production")).toStrictEqual({
      ok: false,
      reason: "row_not_production",
    });
  });
});
