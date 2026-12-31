/**
 * The table of first publications: one row per legal body and text, saying when the record first
 * showed that text, written once.
 *
 * A real in-memory database, and an order placed through the order door for a checked company: its
 * frozen manifest hash is read back from its row, so no hash is pinned here. Every key is one of
 * anvil's published test accounts, every name, company and filing number an invention.
 */
import type Database from "better-sqlite3";
import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createOrder } from "../../src/legalBody/orders";
import { SqliteCharterPublicationRepository } from "../../src/persistence/charterPublicationRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import { legacyCaller } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, recordHuman } from "../helpers/customerCompanyFixtures";
import {
  H,
  type LegalBodyStores,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

const guardian = ANVIL_ACCOUNT_2;
/** A legal body id of the right shape that no order holds. */
const NO_ORDER = "lb_00000000-0000-4000-8000-000000000000";
const WRITTEN_ONCE = "charter_publications is written once";
const SQLITE_UTC = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
/** 2026-12-01T00:00:00Z, in unix seconds. */
const AT = Date.parse("2026-12-01T00:00:00.000Z") / 1000;
/** Another text of the same legal body: a placeholder hash. */
const AMENDED = H("c");

let db: Database.Database;
let s: LegalBodyStores;
let publications: SqliteCharterPublicationRepository;
let id: string;
let manifestHash: Hex;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  recordHuman(s.store, guardian.address, "3001", Date.now());
  const companyId = customerCompany(s, guardian.address);
  id = createOrder(legalBodyOrderDeps(s), legacyCaller(guardian.address), { companyId }).id;
  const frozen = s.repo.findById(id)?.oaManifestHash;
  if (!frozen) throw new Error("the order froze no agreement");
  manifestHash = frozen;
  publications = new SqliteCharterPublicationRepository(db);
});
afterEach(() => db.close());

/** Every row, but its `created_at`. */
const rows = () =>
  db
    .prepare(
      `SELECT legal_body_id, manifest_hash, published_at FROM charter_publications
        ORDER BY legal_body_id, manifest_hash`,
    )
    .all();

const rawInsert = (over: Record<string, unknown> = {}) =>
  db
    .prepare(
      `INSERT INTO charter_publications (legal_body_id, manifest_hash, published_at)
       VALUES (@legal_body_id, @manifest_hash, @published_at)`,
    )
    .run({ legal_body_id: id, manifest_hash: manifestHash, published_at: AT, ...over });

describe("charter_publications", () => {
  test("the first publication of a text is written with the time given, and read back", () => {
    expect(publications.find(id, manifestHash)).toBeUndefined();
    const first = publications.publishOnce(id, manifestHash, AT);
    expect(first).toEqual({
      publication: { legalBodyId: id, manifestHash, publishedAt: AT },
      written: true,
    });
    expect(publications.find(id, manifestHash)).toEqual(first.publication);
    expect(rows()).toEqual([{ legal_body_id: id, manifest_hash: manifestHash, published_at: AT }]);
    expect(db.prepare("SELECT created_at FROM charter_publications").pluck().get()).toMatch(
      SQLITE_UTC,
    );
    expect(publications.find(NO_ORDER, manifestHash)).toBeUndefined();
  });

  test("a later publication of the same text keeps the first time, and writes nothing", () => {
    const first = publications.publishOnce(id, manifestHash, AT).publication;
    expect(publications.publishOnce(id, manifestHash, AT + 3_600)).toEqual({
      publication: first,
      written: false,
    });
    // A clock that went back moves nothing either.
    expect(publications.publishOnce(id, manifestHash, AT - 3_600)).toEqual({
      publication: first,
      written: false,
    });
    expect(publications.find(id, manifestHash)?.publishedAt).toBe(AT);
    expect(rows()).toHaveLength(1);
  });

  test("another text of the same legal body is a row of its own", () => {
    publications.publishOnce(id, manifestHash, AT);
    expect(publications.find(id, AMENDED)).toBeUndefined();
    expect(publications.publishOnce(id, AMENDED, AT + 60)).toEqual({
      publication: { legalBodyId: id, manifestHash: AMENDED, publishedAt: AT + 60 },
      written: true,
    });
    expect(publications.find(id, manifestHash)?.publishedAt).toBe(AT);
    expect(rows()).toEqual([
      { legal_body_id: id, manifest_hash: manifestHash, published_at: AT },
      { legal_body_id: id, manifest_hash: AMENDED, published_at: AT + 60 },
    ]);
  });

  test("a row is never changed, removed or replaced", () => {
    publications.publishOnce(id, manifestHash, AT);
    const stored = rows();
    expect(() =>
      db.prepare("UPDATE charter_publications SET published_at = published_at + 1").run(),
    ).toThrow(WRITTEN_ONCE);
    expect(() => db.prepare("DELETE FROM charter_publications").run()).toThrow(WRITTEN_ONCE);
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO charter_publications (legal_body_id, manifest_hash, published_at)
           VALUES (?, ?, ?)`,
        )
        .run(id, manifestHash, AT + 1),
    ).toThrow(WRITTEN_ONCE);
    expect(() => rawInsert({ published_at: AT + 1 })).toThrow(WRITTEN_ONCE);
    expect(rows()).toEqual(stored);
  });

  test("a legal body that does not exist has no publication", () => {
    expect(() => publications.publishOnce(NO_ORDER, manifestHash, AT)).toThrow(/FOREIGN KEY/);
    expect(rows()).toEqual([]);
  });

  test("the database refuses a shape the repository never writes", () => {
    for (const over of [
      { published_at: AT * 1000 },
      { manifest_hash: manifestHash.toUpperCase().replace("0X", "0x") },
    ])
      expect(() => rawInsert(over), JSON.stringify(over)).toThrow(/CHECK constraint failed/);
    expect(rows()).toEqual([]);
    // The same row with every value in shape is taken.
    rawInsert();
    expect(rows()).toHaveLength(1);
  });

  test("a value no row may hold is refused before anything is written", () => {
    const upper = manifestHash.toUpperCase().replace("0X", "0x") as Hex;
    expect(upper).not.toBe(manifestHash);
    for (const [legalBodyId, hash, at] of [
      [id, upper, AT],
      [id, "0x01", AT],
      ["", manifestHash, AT],
      [42, manifestHash, AT],
      [id, manifestHash, AT * 1000],
      [id, manifestHash, AT + 0.5],
      [id, manifestHash, 0],
    ] as const)
      expect(
        () => publications.publishOnce(legalBodyId as string, hash as Hex, at),
        `${String(legalBodyId)} ${hash} ${at}`,
      ).toThrow(LegalBodyInputError);
    // The upper-case spelling is refused, never lowered: nothing is stored under either.
    expect(publications.find(id, manifestHash)).toBeUndefined();
    expect(rows()).toEqual([]);
  });

  test("migrate run again leaves the table and its row as they were", () => {
    publications.publishOnce(id, manifestHash, AT);
    const state = () => ({
      schema: db
        .prepare(
          `SELECT type, name, sql FROM sqlite_master
            WHERE tbl_name = 'charter_publications' AND sql IS NOT NULL ORDER BY type, name`,
        )
        .all(),
      rows: db.prepare("SELECT * FROM charter_publications").all(),
    });
    const before = state();
    expect(before.schema.map((o) => (o as { name: string }).name)).toEqual([
      "charter_publications",
      "trg_charter_publications_no_delete",
      "trg_charter_publications_no_replace",
      "trg_charter_publications_no_update",
    ]);
    migrate(db);
    expect(state()).toEqual(before);
    expect(publications.find(id, manifestHash)?.publishedAt).toBe(AT);
  });
});
