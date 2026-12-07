/**
 * The access list (`access_list`, `accessListRepository.ts`): one row per sign-in wallet, stored
 * checksummed, on the list while it has no removal. A removal is kept with when, who and why, and
 * an address added again reuses its row. A value that is not an address is never listed, and is
 * never written.
 *
 * Every address is one of anvil's published test accounts, never a real wallet.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { migrate, openDatabase } from "../../src/persistence/db";

/** anvil's published accounts 1 to 5, in lower case. */
const A = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const B = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
const C = "0x90f79bf6eb2c4f870365e785982e1f101e93b906";
const D = "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65";
const E = "0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc";

/** 2026-12-07T10:00:00Z. */
const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const HOUR = 3_600_000;

let db: Database.Database;
let repo: SqliteAccessListRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteAccessListRepository(db);
});
afterEach(() => {
  db.close();
});

function add(address: string, label: string, at: number, operator = "op-a", osUser = "deploy") {
  return repo.add({ address, label, at, operator, osUser });
}

function remove(address: string, reason: string, at: number, operator = "op-b", osUser = "root") {
  return repo.remove({ address, reason, at, operator, osUser });
}

function rowCount(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM access_list").get() as { n: number }).n;
}

test("an address added in lower case is listed under its checksummed spelling, and found by either", () => {
  // The two spellings differ, so the test says something.
  expect(getAddress(A)).not.toBe(A);
  const result = add(A, "pilot-a", T0);
  const entry = {
    address: getAddress(A),
    label: "pilot-a",
    addedAt: T0,
    addedBy: "op-a",
    addedOsUser: "deploy",
    removed: null,
  };
  expect(result).toEqual({ written: true, entry, previous: null });
  // Stored checksummed: the spelling of the session's account id.
  expect(db.prepare("SELECT address FROM access_list").all()).toEqual([{ address: getAddress(A) }]);
  expect(repo.isListed(getAddress(A))).toBe(true);
  expect(repo.isListed(A)).toBe(true);
  expect(repo.find(getAddress(A))).toEqual(entry);
  expect(repo.find(A)).toEqual(entry);
});

test("isListed is false for an unknown address, for a removed one and for text that is no address", () => {
  add(A, "pilot-a", T0);
  add(B, "pilot-b", T0);
  remove(B, "pilot over", T0 + HOUR);
  expect(repo.isListed(A)).toBe(true);
  expect(repo.isListed(C)).toBe(false);
  expect(repo.isListed(getAddress(B))).toBe(false);
  for (const text of ["", "pilot-a", "0x1234", `${A}00`, A.slice(2), `0x${"g".repeat(40)}`]) {
    expect(repo.isListed(text), text).toBe(false);
    expect(repo.find(text), text).toBeUndefined();
  }
});

test("add and remove throw on text that is no address, and write nothing", () => {
  for (const text of ["", "pilot-a", "0x1234", `${A}00`]) {
    expect(() => add(text, "pilot-a", T0), text).toThrow(/address/);
    expect(() => remove(text, "pilot over", T0), text).toThrow(/address/);
  }
  expect(rowCount()).toBe(0);
});

test("add on a listed address writes nothing and returns the row as it stands", () => {
  const first = add(A, "pilot-a", T0);
  const again = add(getAddress(A), "pilot-z", T0 + HOUR, "op-c", "admin");
  expect(again).toEqual({ written: false, entry: first.entry });
  expect(repo.find(A)).toEqual(first.entry);
  expect(rowCount()).toBe(1);
});

test("remove sets the four removal fields and the row is no longer listed", () => {
  const added = add(A, "pilot-a", T0);
  const removed = remove(A, "pilot over", T0 + HOUR);
  const entry = {
    ...added.entry,
    removed: { at: T0 + HOUR, by: "op-b", osUser: "root", reason: "pilot over" },
  };
  expect(removed).toEqual({ written: true, entry });
  expect(repo.isListed(A)).toBe(false);
  expect(repo.find(getAddress(A))).toEqual(entry);
  expect(
    db
      .prepare(
        "SELECT removed_at, removed_by, removed_os_user, removed_reason FROM access_list WHERE address = ?",
      )
      .get(getAddress(A)),
  ).toEqual({
    removed_at: T0 + HOUR,
    removed_by: "op-b",
    removed_os_user: "root",
    removed_reason: "pilot over",
  });
});

test("the table refuses a removal that is missing one of its four fields", () => {
  add(A, "pilot-a", T0);
  const set = (columns: string) =>
    db.prepare(`UPDATE access_list SET ${columns} WHERE address = ?`).run(getAddress(A));
  expect(() => set("removed_at = 1")).toThrow(/CHECK/);
  expect(() => set("removed_at = 1, removed_by = 'op-b', removed_os_user = 'root'")).toThrow(
    /CHECK/,
  );
  expect(() => set("removed_reason = 'pilot over'")).toThrow(/CHECK/);
  expect(repo.isListed(A)).toBe(true);
});

test("remove on an unknown or an already removed address writes nothing", () => {
  expect(remove(C, "pilot over", T0)).toEqual({ written: false, entry: undefined });
  expect(rowCount()).toBe(0);

  add(A, "pilot-a", T0);
  const first = remove(A, "pilot over", T0 + HOUR);
  const again = remove(getAddress(A), "again", T0 + 2 * HOUR, "op-c", "admin");
  expect(again).toEqual({ written: false, entry: first.entry });
  expect(repo.find(A)).toEqual(first.entry);
  expect(rowCount()).toBe(1);
});

test("add on a removed address reuses the row: new label, new times, removal cleared, and previous is the removed row", () => {
  add(A, "pilot-a", T0);
  const removed = remove(A, "pilot over", T0 + HOUR);
  const again = add(getAddress(A), "pilot-b", T0 + 2 * HOUR, "op-c", "admin");
  const entry = {
    address: getAddress(A),
    label: "pilot-b",
    addedAt: T0 + 2 * HOUR,
    addedBy: "op-c",
    addedOsUser: "admin",
    removed: null,
  };
  expect(again).toEqual({ written: true, entry, previous: removed.entry });
  expect(repo.isListed(A)).toBe(true);
  expect(repo.find(A)).toEqual(entry);
  expect(rowCount()).toBe(1);
});

test("list is the listed rows oldest first, and with includeRemoved the removed rows after them", () => {
  expect(repo.list()).toEqual([]);
  // Written C, D, B, A, E; dated C, E, B, A, D (oldest first); D then A removed.
  add(C, "pilot-c", T0);
  add(D, "pilot-d", T0 + 4 * HOUR);
  add(B, "pilot-b", T0 + 2 * HOUR);
  add(A, "pilot-a", T0 + 3 * HOUR);
  add(E, "pilot-e", T0 + HOUR);
  remove(D, "pilot over", T0 + 5 * HOUR);
  remove(A, "pilot over", T0 + 6 * HOUR);

  // The listed rows oldest first are C, E, B: not the order of their stored addresses (B, C, E),
  // nor of their writes (C, B, E), nor either reversed, so only a sort by date gives it.
  const listed = [C, E, B].map((a) => getAddress(a));
  const byAddress = [...listed].sort();
  const written = [C, B, E].map((a) => getAddress(a));
  for (const wrong of [byAddress, written]) {
    expect(listed).not.toEqual(wrong);
    expect(listed).not.toEqual([...wrong].reverse());
  }
  // The removed rows oldest first are A, D: their addresses, their writes and their removals all
  // run D, A.
  const removed = [A, D].map((a) => getAddress(a));
  expect([...removed].sort()).toEqual([getAddress(D), getAddress(A)]);

  const addresses = (entries: { address: string }[]) => entries.map((e) => e.address);
  expect(addresses(repo.list())).toEqual(listed);
  expect(addresses(repo.list({ includeRemoved: false }))).toEqual(listed);
  // Each group oldest first, by when the row was added.
  expect(addresses(repo.list({ includeRemoved: true }))).toEqual([...listed, ...removed]);
  expect(repo.list({ includeRemoved: true })[3]).toEqual(repo.find(A));
  expect(repo.list()[0]).toEqual(repo.find(C));
});

test("migrate twice keeps the rows", () => {
  add(A, "pilot-a", T0);
  add(B, "pilot-b", T0 + HOUR);
  remove(B, "pilot over", T0 + 2 * HOUR);
  const before = repo.list({ includeRemoved: true });
  expect(before).toHaveLength(2);
  migrate(db);
  expect(new SqliteAccessListRepository(db).list({ includeRemoved: true })).toEqual(before);
  expect(repo.isListed(A)).toBe(true);
  expect(repo.isListed(B)).toBe(false);
});
