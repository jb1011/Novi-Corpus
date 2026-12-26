/**
 * The World ID exception list (`world_id_exceptions`, `worldIdExceptionRepository.ts`): the
 * accounts Novi Corpus admits without World ID, one row per sign-in wallet, stored checksummed,
 * active while it has no removal. A removal is kept with when, who and why; an address added again
 * reuses its row and keeps the reference drawn at its first add. Every write that changes the list
 * leaves its line in `world_id_exception_changes`, in the same transaction.
 *
 * Every address is invented, never a real wallet.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  type ExceptionEnvironment,
  SqliteWorldIdExceptionRepository,
} from "../../src/persistence/worldIdExceptionRepository";

/** Invented accounts, in lower case. */
const A = "0xe8ce990000000000000000000000000000a0001a";
const B = "0xe8ce990000000000000000000000000000b0002b";
const C = "0xe8ce990000000000000000000000000000c0003c";
const R1 = `exception:${"1".repeat(64)}`;
const R2 = `exception:${"2".repeat(64)}`;
const R3 = `exception:${"3".repeat(64)}`;

/** 2026-12-23T10:00:00Z. */
const T0 = Date.parse("2026-12-23T10:00:00.000Z");
const HOUR = 3_600_000;

let db: Database.Database;
let repo: SqliteWorldIdExceptionRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteWorldIdExceptionRepository(db);
});
afterEach(() => {
  db.close();
});

function add(
  address: string,
  reference: string,
  at: number,
  over: Partial<{
    environment: ExceptionEnvironment;
    label: string;
    reason: string;
    operator: string;
    osUser: string;
  }> = {},
) {
  return repo.add({
    address,
    reference,
    environment: over.environment ?? "sandbox",
    label: over.label ?? "entry-a",
    reason: over.reason ?? "no World ID path",
    at,
    operator: over.operator ?? "op-a",
    osUser: over.osUser ?? "deploy",
  });
}

function remove(address: string, reason: string, at: number, operator = "op-b", osUser = "root") {
  return repo.remove({ address, reason, at, operator, osUser });
}

function rowCount(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM world_id_exceptions").get() as { n: number }).n;
}

function changeCount(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM world_id_exception_changes").get() as { n: number })
    .n;
}

test("an address added in lower case is active under its checksummed spelling, and found by either", () => {
  // The two spellings differ, so the test says something.
  expect(getAddress(A)).not.toBe(A);
  const result = add(A, R1, T0, { reason: "no World ID path" });
  const entry = {
    address: getAddress(A),
    reference: R1,
    environment: "sandbox",
    label: "entry-a",
    reason: "no World ID path",
    addedAt: T0,
    addedBy: "op-a",
    addedOsUser: "deploy",
    removed: null,
  };
  expect(result).toEqual({ written: true, entry, previous: null });
  expect(db.prepare("SELECT address FROM world_id_exceptions").all()).toEqual([
    { address: getAddress(A) },
  ]);
  expect(repo.isActive(A)).toBe(true);
  expect(repo.isActive(getAddress(A))).toBe(true);
  expect(repo.find(A)).toEqual(entry);
  expect(repo.find(getAddress(A))).toEqual(entry);
});

test("add on an active address writes nothing and returns the row as it stands", () => {
  const first = add(A, R1, T0);
  const again = add(getAddress(A), R2, T0 + HOUR, {
    environment: "production",
    label: "entry-z",
    reason: "other",
    operator: "op-c",
    osUser: "admin",
  });
  expect(again).toEqual({ written: false, entry: first.entry });
  expect(repo.find(A)).toEqual(first.entry);
  expect(rowCount()).toBe(1);
});

test("remove sets the four removal fields and the row is no longer active; a second remove writes nothing", () => {
  const added = add(A, R1, T0);
  const removed = remove(A, "pilot over", T0 + HOUR);
  const entry = {
    ...added.entry,
    removed: { at: T0 + HOUR, by: "op-b", osUser: "root", reason: "pilot over" },
  };
  expect(removed).toEqual({ written: true, entry });
  expect(repo.isActive(A)).toBe(false);
  expect(repo.find(A)?.removed).toEqual({
    at: T0 + HOUR,
    by: "op-b",
    osUser: "root",
    reason: "pilot over",
  });

  const again = remove(getAddress(A), "again", T0 + 2 * HOUR, "op-c", "admin");
  expect(again).toEqual({ written: false, entry });
  expect(repo.find(A)).toEqual(entry);
  expect(remove(C, "never listed", T0)).toEqual({ written: false, entry: undefined });
  expect(rowCount()).toBe(1);
});

test("add after a removal reuses the row: new environment, removal cleared, and the first reference kept", () => {
  add(A, R1, T0, { environment: "sandbox", label: "entry-a" });
  const removed = remove(A, "pilot over", T0 + HOUR);
  const again = add(getAddress(A), R2, T0 + 2 * HOUR, {
    environment: "production",
    label: "entry-b",
    reason: "back on the list",
    operator: "op-c",
    osUser: "admin",
  });
  const entry = {
    address: getAddress(A),
    reference: R1,
    environment: "production",
    label: "entry-b",
    reason: "back on the list",
    addedAt: T0 + 2 * HOUR,
    addedBy: "op-c",
    addedOsUser: "admin",
    removed: null,
  };
  expect(again).toEqual({ written: true, entry, previous: removed.entry });
  if (!again.written) throw new Error("unreachable");
  expect(again.previous?.removed).not.toBeNull();
  const row = repo.find(A);
  expect(row?.removed).toBeNull();
  expect(row?.environment).toBe("production");
  // The reference drawn at the first add, never the one this add offered.
  expect(row?.reference).toBe(R1);
  expect(repo.isActive(A)).toBe(true);
  expect(rowCount()).toBe(1);
});

test("changes keeps every write, oldest first, each with its own fields", () => {
  add(A, R1, T0, {
    environment: "sandbox",
    label: "entry-a",
    reason: "first reason",
    operator: "op-a",
    osUser: "deploy",
  });
  remove(A, "pilot over", T0 + HOUR, "op-b", "root");
  add(A, R2, T0 + 2 * HOUR, {
    environment: "production",
    label: "entry-b",
    reason: "second reason",
    operator: "op-c",
    osUser: "admin",
  });
  const lines = [
    {
      address: getAddress(A),
      act: "added",
      at: T0,
      by: "op-a",
      osUser: "deploy",
      label: "entry-a",
      reason: "first reason",
      environment: "sandbox",
    },
    {
      address: getAddress(A),
      act: "removed",
      at: T0 + HOUR,
      by: "op-b",
      osUser: "root",
      label: null,
      reason: "pilot over",
      // The environment of the row the removal removes.
      environment: "sandbox",
    },
    {
      address: getAddress(A),
      act: "added",
      at: T0 + 2 * HOUR,
      by: "op-c",
      osUser: "admin",
      label: "entry-b",
      reason: "second reason",
      environment: "production",
    },
  ];
  expect(repo.changes(A)).toEqual(lines);
  expect(repo.changes(getAddress(A))).toEqual(lines);

  // Without an address: every address, in the order of the writes.
  add(B, R3, T0 + 3 * HOUR, { label: "entry-c", reason: "third reason" });
  const all = repo.changes();
  expect(all).toHaveLength(4);
  expect(all.slice(0, 3)).toEqual(lines);
  expect(all[3]).toMatchObject({ address: getAddress(B), act: "added", label: "entry-c" });
  expect(repo.changes(B)).toEqual([all[3]]);
  expect(repo.changes(C)).toEqual([]);
  expect(repo.changes("not-an-address")).toEqual([]);
});

test("a write that answers written: false adds no change line", () => {
  add(A, R1, T0);
  expect(changeCount()).toBe(1);
  expect(add(A, R2, T0 + HOUR).written).toBe(false);
  expect(changeCount()).toBe(1);
  expect(remove(C, "never listed", T0 + HOUR).written).toBe(false);
  expect(changeCount()).toBe(1);
  remove(A, "pilot over", T0 + 2 * HOUR);
  expect(changeCount()).toBe(2);
  expect(remove(A, "again", T0 + 3 * HOUR).written).toBe(false);
  expect(changeCount()).toBe(2);
});

test("list is the active rows oldest first, with includeRemoved the removed rows after them; countActive counts the active", () => {
  expect(repo.list()).toEqual([]);
  expect(repo.countActive()).toBe(0);
  // Written C, A, B; dated A, B, C (oldest first); C removed.
  add(C, R3, T0 + 2 * HOUR, { label: "entry-c" });
  add(A, R1, T0, { label: "entry-a" });
  add(B, R2, T0 + HOUR, { label: "entry-b" });
  remove(C, "pilot over", T0 + 3 * HOUR);

  const addresses = (entries: { address: string }[]) => entries.map((e) => e.address);
  const active = [A, B].map((a) => getAddress(a));
  expect(addresses(repo.list())).toEqual(active);
  expect(addresses(repo.list({ includeRemoved: false }))).toEqual(active);
  expect(addresses(repo.list({ includeRemoved: true }))).toEqual([...active, getAddress(C)]);
  expect(repo.list({ includeRemoved: true })[2]).toEqual(repo.find(C));
  expect(repo.countActive()).toBe(2);
});

test("a value that is not an address is never active and never written; two addresses cannot hold one reference", () => {
  expect(repo.isActive("not-an-address")).toBe(false);
  expect(repo.find("not-an-address")).toBeUndefined();
  expect(() => add("not-an-address", R1, T0)).toThrow(/address/);
  expect(() => remove("not-an-address", "pilot over", T0)).toThrow(/address/);
  expect(rowCount()).toBe(0);
  expect(changeCount()).toBe(0);

  add(A, R1, T0);
  expect(() => add(B, R1, T0 + HOUR)).toThrow(/UNIQUE/);
  expect(repo.find(B)).toBeUndefined();
  expect(repo.isActive(B)).toBe(false);
  // The refused add left no change line either: its transaction rolled back.
  expect(changeCount()).toBe(1);
});

test("migrate twice keeps the rows and their history", () => {
  add(A, R1, T0);
  add(B, R2, T0 + HOUR);
  remove(B, "pilot over", T0 + 2 * HOUR);
  const before = repo.list({ includeRemoved: true });
  const history = repo.changes();
  migrate(db);
  const again = new SqliteWorldIdExceptionRepository(db);
  expect(again.list({ includeRemoved: true })).toEqual(before);
  expect(again.changes()).toEqual(history);
});
