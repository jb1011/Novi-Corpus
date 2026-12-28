/**
 * A DATABASE OLDER THAN THE FIXTURES ENDS AS A FRESH ONE. `OLDER_THAN_THE_FIXTURES` is the schema
 * `migrate` of `4bb56601` made in an empty database: the first build with all seven older tables
 * (`OLDER_TABLES`), older than every shape of `EARLIER_SHAPES`. The seed does not fit it, so the
 * test writes its own rows into the seven, by named columns: a company with its party and its
 * quote, an entity with no formation state, a document and a job on that entity, and a
 * `world_usage` row written after a gap in that table's row numbers.
 *
 * Pinned here: the fixture loads, and the seven differ from a fresh database's; one start of this
 * build completes on it, rebuilding the seven, and the schema is then a fresh database's under the
 * rehearsal's own comparison (`schemaDifferences`); every row the test wrote reads back under its
 * row number with every value, and its storage class, in every column its table had before; the
 * foreign key check and the integrity check are clean; and a second start writes nothing. Every
 * address is a placeholder.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { schemaDifferences } from "../../src/cli/dbRehearse";
import { migrate, openDatabase } from "../../src/persistence/db";
import { OLDER_TABLES, OLDER_THAN_THE_FIXTURES, earlierShapeDb } from "../helpers/earlierShapeDb";

const placeholder = (tail: string) => getAddress(`0x${tail.padStart(40, "0")}`);
/** The account every row of the test belongs to. */
const OWNER = placeholder("a1");
const COMPANY = "00000000-0000-4000-8000-00000000c001";
const ENTITY = "entity-of-the-older-build";

let open: Database.Database[] = [];
beforeEach(() => {
  // `migrate` writes its ops lines to the console.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  for (const db of open) db.close();
  open = [];
  vi.restoreAllMocks();
});
function olderDb(): Database.Database {
  const db = earlierShapeDb(OLDER_THAN_THE_FIXTURES);
  open.push(db);
  return db;
}
function freshDb(): Database.Database {
  const db = openDatabase(":memory:");
  open.push(db);
  migrate(db);
  return db;
}

/** The rows of the test, one in each of the seven, written by named columns. */
function writeRows(db: Database.Database): void {
  db.prepare(
    `INSERT INTO companies (company_id, tenant_id, status, provider, environment, synthetic,
       name_options, business_purpose, industry_label)
     VALUES (?, ?, 'draft', 'doola', 'sandbox', 1, ?, 'agent services', 'Software')`,
  ).run(
    COMPANY,
    OWNER,
    JSON.stringify([{ name: "Older Agent", entityTypeEnding: "DAO LLC", position: 1 }]),
  );
  db.prepare(
    `INSERT INTO formation_parties (party_id, tenant_id, legal_first_name, legal_last_name, email,
       country, synthetic, company_id, ssn_ciphertext, ssn_iv, ssn_key_id)
     VALUES ('party-of-the-older-build', ?, 'Test', 'Person', 'person@example.test', 'USA', 1, ?,
       ?, ?, 'key-1')`,
  ).run(OWNER, COMPANY, Buffer.from([0, 1, 2, 255, 0]), Buffer.alloc(12, 7));
  db.prepare(
    `INSERT INTO formation_payments (payment_id, company_id, product, status, amount_usdc, nonce,
       valid_before)
     VALUES ('payment-of-the-older-build', ?, 'formation', 'quoted', '249000000', ?, 1790000000)`,
  ).run(COMPANY, `0x${"0b".repeat(32)}`);
  db.prepare(
    `INSERT INTO entities (idempotency_key, name, status, manager, guardian, owner_tenant_id,
       amendment_delay, ein, formation_date)
     VALUES (?, 'agent-of-the-older-build', 'pending', ?, ?, ?, '172800', '00-0000000',
       1790000000)`,
  ).run(ENTITY, placeholder("3a1"), placeholder("6a1"), OWNER);
  db.prepare(
    `INSERT INTO documents (id, path, entity_key, doc_type, sha256, content_type, size)
     VALUES ('document-of-the-older-build', '/documents/older.pdf', ?, 'oa', ?, 'application/pdf',
       1234)`,
  ).run(ENTITY, "ab".repeat(32));
  db.prepare(
    `INSERT INTO jobs (job_key, entity_key, owner_tenant_id, status, client_address,
       evaluator_address, provider_address, budget_amount, description, error)
     VALUES ('job-of-the-older-build', ?, ?, 'failed', ?, ?, ?, '1000000',
       'a job of the older build', 'it failed')`,
  ).run(ENTITY, OWNER, placeholder("c1a1"), placeholder("e7b1"), placeholder("9ea1"));
  const usage = db.prepare(
    `INSERT INTO world_usage (human_id, resource, used, updated_at)
     VALUES (?, 'resource-1', ?, 1790000000)`,
  );
  usage.run("human-deleted", 0);
  usage.run("human-of-the-older-build", 2);
  db.prepare("DELETE FROM world_usage WHERE human_id = 'human-deleted'").run();
}

const columnsOf = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);

/** Every row of `table`, by row number, each value of `columns` with its storage class. */
const rowsOf = (db: Database.Database, table: string, columns: string[]) =>
  db
    .prepare(
      `SELECT rowid AS row_number, ${columns
        .map((c) => `typeof("${c}") || ':' || quote("${c}") AS "${c}"`)
        .join(", ")} FROM "${table}" ORDER BY rowid`,
    )
    .all();

describe("a database older than the fixtures (the schema of 4bb56601)", () => {
  test("the fixture loads, with its meta rows, and each of the seven differs from a fresh database's", () => {
    const db = olderDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .pluck()
      .all() as string[];
    expect(tables).toEqual(expect.arrayContaining([...OLDER_TABLES]));
    expect(db.prepare("SELECT key FROM meta ORDER BY rowid").pluck().all()).toEqual([
      "formation_company_rekey_2026_08_26",
      "apikey_capability_provision_backfill",
    ]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    const differs = schemaDifferences(db, freshDb());
    for (const table of OLDER_TABLES)
      expect(differs, table).toContainEqual({ type: "table", name: table, in: "both" });
  });

  test("one start completes: it rebuilds the seven, the schema is then a fresh database's, every row written reads back with every value it had, and the foreign key and integrity checks are clean", () => {
    const db = olderDb();
    writeRows(db);
    const columnsBefore = new Map(OLDER_TABLES.map((t) => [t, columnsOf(db, t)]));
    const rowsBefore = new Map(
      OLDER_TABLES.map((t) => [t, rowsOf(db, t, columnsBefore.get(t) ?? [])]),
    );
    for (const table of OLDER_TABLES) expect(rowsBefore.get(table), table).toHaveLength(1);

    expect(migrate(db).rebuilt).toEqual([...OLDER_TABLES]);

    expect(schemaDifferences(db, freshDb())).toEqual([]);
    for (const table of OLDER_TABLES) {
      const before = columnsBefore.get(table) ?? [];
      // Every column the table had before is there after: the rows are compared on all of them.
      const kept = before.filter((c) => columnsOf(db, table).includes(c));
      expect(kept, table).toEqual(before);
      expect(rowsOf(db, table, kept), table).toEqual(rowsBefore.get(table));
    }
    expect(
      db
        .prepare("SELECT rowid FROM world_usage WHERE human_id = 'human-of-the-older-build'")
        .pluck()
        .get(),
    ).toBe(2);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  });

  test("a second start writes nothing: total_changes() and the schema version do not move", () => {
    const db = olderDb();
    writeRows(db);
    migrate(db);
    const changes = () => Number(db.prepare("SELECT total_changes()").pluck().get());
    const version = () => Number(db.pragma("schema_version", { simple: true }));
    const [n, v] = [changes(), version()];

    expect(migrate(db).rebuilt).toEqual([]);

    expect(changes()).toBe(n);
    expect(version()).toBe(v);
  });
});
