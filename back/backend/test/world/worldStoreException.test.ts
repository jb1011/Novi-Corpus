/**
 * The store follows the World ID exception list: a human record of an account Novi Corpus admits
 * without World ID (credential `novi_exception`, nullifier the list entry's reference) is served by
 * `findByTenant` only while the account's entry is active. Every other record is served as before,
 * list entry or none.
 *
 * Every address is invented, never a real wallet.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import {
  EXCEPTION_CREDENTIAL,
  SqliteWorldStore,
  newExceptionReference,
} from "../../src/persistence/worldStore";
import { seedLegacyAccount } from "../helpers/accounts";

const ACTION = "guardian-verification";
/** Invented accounts, in lower case. */
const A = "0xe8ce990000000000000000000000000000a0001a";
const B = "0xe8ce990000000000000000000000000000b0002b";
const R1 = `exception:${"1".repeat(64)}`;
const R2 = `exception:${"2".repeat(64)}`;

/** 2026-12-23T10:00:00Z. */
const T0 = Date.parse("2026-12-23T10:00:00.000Z");
const HOUR = 3_600_000;

let db: Database.Database;
let store: SqliteWorldStore;
let list: SqliteWorldIdExceptionRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  // Both accounts of before, as the backfill writes them: an exception record is served through
  // the wallet table.
  seedLegacyAccount(db, getAddress(A));
  seedLegacyAccount(db, getAddress(B));
  store = new SqliteWorldStore(db);
  list = new SqliteWorldIdExceptionRepository(db);
});
afterEach(() => {
  db.close();
});

function exceptionRow(address: string, reference: string, at: number) {
  return store.recordVerification({
    nullifier: reference,
    action: ACTION,
    tenantId: getAddress(address),
    issuerSchemaId: null,
    credential: EXCEPTION_CREDENTIAL,
    environment: "sandbox",
    verifiedAt: at,
    expiresAtMin: null,
  });
}

function addEntry(address: string, reference: string, at: number) {
  return list.add({
    address,
    reference,
    environment: "sandbox",
    label: "entry-a",
    reason: "no World ID path",
    at,
    operator: "op-a",
    osUser: "deploy",
  });
}

function removeEntry(address: string, at: number) {
  return list.remove({ address, reason: "pilot over", at, operator: "op-b", osUser: "root" });
}

test("newExceptionReference is exception: and 64 lower-case hexadecimal characters, new each call", () => {
  const first = newExceptionReference();
  const second = newExceptionReference();
  expect(first).toMatch(/^exception:[0-9a-f]{64}$/);
  expect(second).toMatch(/^exception:[0-9a-f]{64}$/);
  expect(first).not.toBe(second);
  expect(EXCEPTION_CREDENTIAL).toBe("novi_exception");
});

test("an exception record with no list entry is not served", () => {
  expect(exceptionRow(A, R1, T0)).toBe(true);
  expect(store.findByTenant(getAddress(A), ACTION)).toBeUndefined();
});

test("an exception record is served while its entry, added in lower case, is active", () => {
  exceptionRow(A, R1, T0);
  // The entry is added with the lower-case spelling; the record carries the checksummed one.
  expect(getAddress(A)).not.toBe(A);
  addEntry(A, R1, T0);
  const served = store.findByTenant(getAddress(A), ACTION);
  expect(served?.credential).toBe("novi_exception");
  expect(served?.nullifier).toBe(R1);
});

test("a removal stops the record being served, and a new add serves the same record again", () => {
  exceptionRow(A, R1, T0);
  addEntry(A, R1, T0);
  expect(store.findByTenant(getAddress(A), ACTION)?.nullifier).toBe(R1);

  removeEntry(A, T0 + HOUR);
  expect(store.findByTenant(getAddress(A), ACTION)).toBeUndefined();

  // The new add offers another reference; the row keeps its own, so the first record is served.
  addEntry(A, R2, T0 + 2 * HOUR);
  const served = store.findByTenant(getAddress(A), ACTION);
  expect(served?.credential).toBe(EXCEPTION_CREDENTIAL);
  expect(served?.nullifier).toBe(R1);
});

test("an exception record newer than a waiver row is served while active, and the waiver row after the removal", () => {
  const waiverNullifier = `waiver:${"a".repeat(64)}`;
  store.recordVerification({
    nullifier: waiverNullifier,
    action: ACTION,
    tenantId: getAddress(A),
    issuerSchemaId: null,
    credential: "waiver",
    environment: null,
    verifiedAt: T0,
    expiresAtMin: null,
  });
  exceptionRow(A, R1, T0 + 1);
  addEntry(A, R1, T0);
  expect(store.findByTenant(getAddress(A), ACTION)).toMatchObject({
    nullifier: R1,
    credential: EXCEPTION_CREDENTIAL,
  });

  removeEntry(A, T0 + HOUR);
  expect(store.findByTenant(getAddress(A), ACTION)).toMatchObject({
    nullifier: waiverNullifier,
    credential: "waiver",
  });
});

test("an orb row is served whether or not the account has a list entry", () => {
  const orb = {
    nullifier: `0x${"b".repeat(64)}`,
    action: ACTION,
    tenantId: getAddress(A),
    issuerSchemaId: null,
    credential: "orb",
    environment: "production",
    verifiedAt: T0,
    expiresAtMin: null,
  };
  store.recordVerification(orb);
  expect(store.findByTenant(getAddress(A), ACTION)).toEqual(orb);
  addEntry(A, R1, T0 + HOUR);
  expect(store.findByTenant(getAddress(A), ACTION)).toEqual(orb);
  removeEntry(A, T0 + 2 * HOUR);
  expect(store.findByTenant(getAddress(A), ACTION)).toEqual(orb);
});

test("an exception record is not served under an entry whose reference or account is not its own", () => {
  // A's entry holds R1; the record under A carries R2.
  exceptionRow(A, R2, T0);
  addEntry(A, R1, T0);
  expect(store.findByTenant(getAddress(A), ACTION)).toBeUndefined();
  // B's record carries R1, the reference of A's entry; B has no entry.
  exceptionRow(B, R1, T0);
  expect(store.findByTenant(getAddress(B), ACTION)).toBeUndefined();
});

test("countCompaniesForNullifier answers 0 for an exception reference, and does not throw", () => {
  exceptionRow(A, R1, T0);
  addEntry(A, R1, T0);
  expect(store.countCompaniesForNullifier(R1, ACTION)).toBe(0);
});
