/**
 * The cursor of the reader of a factory's changes (`legal_body_notice_cursor`,
 * src/persistence/legalBodyNoticeCursorRepository.ts): one row per chain and factory, the next
 * block the reader reads. It is started once and never moved by a second start, and it moves only
 * forward, from the block a run read from: a run that finds it moved writes nothing.
 *
 * On a real in-memory database. The factories are placeholders.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { LEGAL_BODIES_DDL, migrate, openDatabase } from "../../src/persistence/db";
import { SqliteLegalBodyNoticeCursorRepository } from "../../src/persistence/legalBodyNoticeCursorRepository";

const CHAIN = 31_337;
const FACTORY = getAddress("0x00000000000000000000000000000000000fac70");
const OTHER_FACTORY = getAddress("0x00000000000000000000000000000000000fac71");

let db: Database.Database;
let cursor: SqliteLegalBodyNoticeCursorRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  cursor = new SqliteLegalBodyNoticeCursorRepository(db);
});
afterEach(() => db.close());

const rows = () =>
  db
    .prepare("SELECT * FROM legal_body_notice_cursor ORDER BY chain_id, factory")
    .safeIntegers(true)
    .all();

describe("the table", () => {
  test("migrate creates it, outside the legal-body schema's DDL, and running migrate again keeps its rows", () => {
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'legal_body_notice_cursor'",
        )
        .all(),
    ).toEqual([{ name: "legal_body_notice_cursor" }]);
    expect(LEGAL_BODIES_DDL).not.toContain("legal_body_notice_cursor");
    cursor.start(CHAIN, FACTORY, 10n);
    migrate(db);
    expect(cursor.get(CHAIN, FACTORY)).toBe(10n);
  });

  test("its checks refuse a factory that is not an address, a block below zero, and a block that is not a whole number", () => {
    const insert = db.prepare(
      "INSERT INTO legal_body_notice_cursor (chain_id, factory, next_block) VALUES (?, ?, ?)",
    );
    expect(() => insert.run(CHAIN, "0x1234", 1)).toThrow(/CHECK/);
    expect(() => insert.run(CHAIN, FACTORY, -1)).toThrow(/CHECK/);
    expect(() => insert.run(CHAIN, FACTORY, 1.5)).toThrow(/CHECK/);
    expect(() => insert.run(CHAIN, FACTORY, "ab")).toThrow(/CHECK/);
    expect(rows()).toEqual([]);
  });
});

describe("the cursor", () => {
  test("none is recorded at first", () => {
    expect(cursor.get(CHAIN, FACTORY)).toBeUndefined();
  });

  test("start records the first one; a second start leaves it where it is", () => {
    expect(cursor.start(CHAIN, FACTORY, 100n)).toBe(true);
    expect(cursor.start(CHAIN, FACTORY, 5n)).toBe(false);
    expect(cursor.get(CHAIN, FACTORY)).toBe(100n);
    expect(rows()).toEqual([{ chain_id: BigInt(CHAIN), factory: FACTORY, next_block: 100n }]);
  });

  test("advance moves it forward from the block it is at, and from no other", () => {
    cursor.start(CHAIN, FACTORY, 100n);
    expect(cursor.advance(CHAIN, FACTORY, 100n, 5_100n)).toBe(true);
    expect(cursor.get(CHAIN, FACTORY)).toBe(5_100n);
    // Another run read from 100 too: the cursor is no longer there, and nothing moves.
    expect(cursor.advance(CHAIN, FACTORY, 100n, 5_100n)).toBe(false);
    expect(cursor.advance(CHAIN, FACTORY, 4_000n, 9_000n)).toBe(false);
    expect(cursor.get(CHAIN, FACTORY)).toBe(5_100n);
  });

  test("advance never moves it back, nor keeps it in place, and moves nothing with no cursor", () => {
    expect(cursor.advance(CHAIN, FACTORY, 0n, 10n)).toBe(false);
    expect(cursor.get(CHAIN, FACTORY)).toBeUndefined();
    cursor.start(CHAIN, FACTORY, 100n);
    expect(() => cursor.advance(CHAIN, FACTORY, 100n, 100n)).toThrow(/forward/);
    expect(() => cursor.advance(CHAIN, FACTORY, 100n, 99n)).toThrow(/forward/);
    expect(cursor.get(CHAIN, FACTORY)).toBe(100n);
  });

  test("one cursor per chain and factory, whatever the letter case of the factory", () => {
    cursor.start(CHAIN, FACTORY, 100n);
    cursor.start(CHAIN, OTHER_FACTORY, 7n);
    cursor.start(CHAIN + 1, FACTORY, 3n);
    expect(cursor.get(CHAIN, FACTORY.toLowerCase() as Address)).toBe(100n);
    expect(cursor.start(CHAIN, FACTORY.toLowerCase() as Address, 1n)).toBe(false);
    expect(cursor.advance(CHAIN, FACTORY.toLowerCase() as Address, 100n, 200n)).toBe(true);
    expect(cursor.get(CHAIN, OTHER_FACTORY)).toBe(7n);
    expect(cursor.get(CHAIN + 1, FACTORY)).toBe(3n);
    expect(cursor.get(CHAIN, FACTORY)).toBe(200n);
    // The factory is stored checksummed: one spelling per factory. Rows come in the byte order of
    // the text, where "F" comes before "f".
    expect(rows()).toEqual([
      { chain_id: BigInt(CHAIN), factory: OTHER_FACTORY, next_block: 7n },
      { chain_id: BigInt(CHAIN), factory: FACTORY, next_block: 200n },
      { chain_id: BigInt(CHAIN + 1), factory: FACTORY, next_block: 3n },
    ]);
  });

  test("a block above the largest whole number a float holds exactly is kept exactly", () => {
    const far = 2n ** 53n + 1n;
    cursor.start(CHAIN, FACTORY, far);
    expect(cursor.get(CHAIN, FACTORY)).toBe(far);
    expect(cursor.advance(CHAIN, FACTORY, far, far + 2n)).toBe(true);
    expect(cursor.get(CHAIN, FACTORY)).toBe(far + 2n);
  });

  test("it refuses a chain id that is not a positive whole number, a factory that is not an address, and a block below zero or above what the table holds, before writing", () => {
    expect(() => cursor.get(0, FACTORY)).toThrow(/chain/);
    expect(() => cursor.start(1.5, FACTORY, 1n)).toThrow(/chain/);
    expect(() => cursor.get(CHAIN, "0x1234" as Address)).toThrow(/factory/);
    expect(() => cursor.start(CHAIN, FACTORY, -1n)).toThrow(/block/);
    expect(() => cursor.start(CHAIN, FACTORY, 2n ** 63n)).toThrow(/block/);
    expect(() => cursor.advance(CHAIN, FACTORY, 0n, 2n ** 63n)).toThrow(/block/);
    expect(rows()).toEqual([]);
  });
});
