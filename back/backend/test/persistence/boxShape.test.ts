/**
 * THE SCHEMA OF A DATABASE WITH HISTORY, KEPT AS A FIXTURE
 * (`test/fixtures/schema/at-fd12acea-box.sql`, opened as `BOX_SHAPE`). A fresh database gets every
 * column of a table in the order the code lists them today; a database that ran the builds one
 * after another got some of them one build at a time, each added last. Seven tables
 * (`OLDER_TABLES`) read that way in this one, and it holds the two tables of Litestream, its
 * backup service.
 *
 * Pinned here: the fixture opens to the schema it was read with; the seven differ from a fresh
 * database of `fd12acea`, the build that database ran, in their layout only; the seed writes the
 * same rows on it as on the other shapes, with empty values, binary values and a gap in the row
 * numbers of each of the seven; and what a `migrate` leaves different from a fresh database of
 * this build.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { schemaDifferences } from "../../src/cli/dbRehearse";
import { migrate, normalizeSchemaSql, openDatabase } from "../../src/persistence/db";
import {
  BOX_SHAPE,
  EARLIER_SHAPES,
  OLDER_TABLES,
  type SchemaShape,
  earlierShapeDb,
  earlierShapeSql,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

/** Litestream's own tables, which only the database with history holds. */
const LITESTREAM = ["_litestream_lock", "_litestream_seq"];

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
function shapeDb(shape: SchemaShape): Database.Database {
  const db = earlierShapeDb(shape);
  open.push(db);
  return db;
}
function freshDb(): Database.Database {
  const db = openDatabase(":memory:");
  open.push(db);
  migrate(db);
  return db;
}

/** A value as `dump-schema.mts` writes it. */
function literal(value: unknown): string {
  if (value === null) return "NULL";
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`no literal for ${typeof value}`);
}

/** Every object of the schema, by type and name. */
const objectsOf = (db: Database.Database): string[] =>
  (
    db.prepare("SELECT type, name FROM sqlite_master ORDER BY type, name").all() as {
      type: string;
      name: string;
    }[]
  ).map((o) => `${o.type} ${o.name}`);

const tablesOf = (db: Database.Database): string[] =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .pluck()
    .all() as string[];

/** A table's columns in their order: name, type, not null, default and key. */
const columnsOf = (db: Database.Database, table: string): string[] =>
  (
    db.prepare(`PRAGMA table_info("${table}")`).all() as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }[]
  ).map((c) => `${c.name} ${c.type} ${c.notnull} ${c.dflt_value} ${c.pk}`);

const storedText = (db: Database.Database, table: string): string =>
  db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .pluck()
    .get(table) as string;

describe("the fixture of a database with history", () => {
  test("loads, and holds the 67 tables of fd12acea and the two of Litestream, with every other object of fd12acea and nothing else", () => {
    const box = shapeDb(BOX_SHAPE);
    const fresh = shapeDb("fd12acea");

    const tables = tablesOf(box);
    expect(tables).toHaveLength(69);
    expect(tables.filter((t) => t.startsWith("_litestream_"))).toEqual(LITESTREAM);
    const ours = tables.filter((t) => !LITESTREAM.includes(t));
    expect(ours).toHaveLength(67);
    expect(ours).toEqual(tablesOf(fresh));
    expect(objectsOf(box)).toEqual(
      [...objectsOf(fresh), ...LITESTREAM.map((t) => `table ${t}`)].sort(),
    );
    expect(box.prepare("SELECT key, value FROM meta ORDER BY rowid").all()).toEqual(
      fresh.prepare("SELECT key, value FROM meta ORDER BY rowid").all(),
    );
    expect(box.pragma("foreign_key_check")).toEqual([]);
    expect(box.pragma("integrity_check", { simple: true })).toBe("ok");
  });

  test("holds exactly the file's sqlite_master rows and meta rows: written back the way dump-schema.mts writes them, they give the file byte for byte", () => {
    const box = shapeDb(BOX_SHAPE);
    const lines = (
      box.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all() as {
        sql: string;
      }[]
    ).map((r) => `${r.sql};`);
    for (const row of box.prepare("SELECT key, value FROM meta ORDER BY rowid").all() as {
      key: string;
      value: string;
    }[])
      lines.push(
        `INSERT INTO meta ("key", "value") VALUES (${literal(row.key)}, ${literal(row.value)});`,
      );
    expect(`${lines.join("\n")}\n`).toBe(earlierShapeSql(BOX_SHAPE));
  });

  test("against a fresh database of fd12acea, six of the seven older tables hold the same columns in another order, and companies the same columns in the same order under another stored text", () => {
    const box = shapeDb(BOX_SHAPE);
    const fresh = shapeDb("fd12acea");
    for (const table of OLDER_TABLES) {
      const ours = columnsOf(box, table);
      const theirs = columnsOf(fresh, table);
      expect([...ours].sort(), table).toEqual([...theirs].sort());
      expect(ours.length, table).toBeGreaterThan(0);
      if (table === "companies") expect(ours, table).toEqual(theirs);
      else expect(ours, table).not.toEqual(theirs);
      expect(normalizeSchemaSql(storedText(box, table)), table).not.toBe(
        normalizeSchemaSql(storedText(fresh, table)),
      );
    }
  });
});

describe.each([...EARLIER_SHAPES, BOX_SHAPE])("the seed's older rows on %s", (shape) => {
  test("the seed commits, with no dangling key and an intact file, and writes the rows it writes on fd12acea into the seven and into events and job_events (on a database with history, into every table)", () => {
    const db = shapeDb(shape);
    const seeded = seedEarlierShape(db);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    for (const [table, n] of Object.entries(seeded.rows))
      expect(db.prepare(`SELECT count(*) FROM "${table}"`).pluck().get(), table).toBe(n);
    const onFd12acea = seedEarlierShape(shapeDb("fd12acea")).rows;
    for (const table of OLDER_TABLES) expect(seeded.rows[table], table).toBeGreaterThanOrEqual(3);
    for (const table of [...OLDER_TABLES, "events", "job_events"])
      expect(seeded.rows[table], table).toBe(onFd12acea[table]);
    if (shape === BOX_SHAPE) expect(seeded.rows).toEqual(onFd12acea);
  });

  test("each of the seven holds a row with every optional column empty, one with every column set, and one after a deleted row, whose number leaves a gap", () => {
    const db = shapeDb(shape);
    const seeded = seedEarlierShape(db);
    for (const table of OLDER_TABLES) {
      const rows = seeded.older[table];
      const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as {
        name: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }[];
      const rowOf = (rowid: number) =>
        db.prepare(`SELECT * FROM "${table}" WHERE rowid = ?`).get(rowid) as
          | Record<string, unknown>
          | undefined;
      const empty = rowOf(rows.empty);
      const set = rowOf(rows.set);
      expect(empty, table).toBeDefined();
      expect(set, table).toBeDefined();
      // The rows of an account table are A's, the empty row's too.
      const kept = new Set(table === "entities" || table === "jobs" ? ["owner_tenant_id"] : []);
      for (const c of columns) {
        const optional = c.notnull === 0 && c.dflt_value === null && c.pk === 0;
        if (optional && !kept.has(c.name)) expect(empty?.[c.name], `${table}.${c.name}`).toBeNull();
        expect(set?.[c.name], `${table}.${c.name} set`).not.toBeNull();
      }
      expect(rowOf(rows.gap), table).toBeUndefined();
      expect(rows.afterGap, table).toBe(rows.gap + 1);
      expect(rowOf(rows.afterGap), table).toBeDefined();
      expect(rows.empty < rows.set && rows.set < rows.gap, table).toBe(true);
    }
    expect(
      db
        .prepare("SELECT owner_tenant_id FROM entities UNION SELECT owner_tenant_id FROM jobs")
        .pluck()
        .all(),
    ).toEqual([seeded.accounts.A.session]);
  });

  test("the sealed formation party keeps 64 bytes of ciphertext, as a blob", () => {
    const db = shapeDb(shape);
    const { sealedParty } = seedEarlierShape(db);
    expect(sealedParty.ssnCiphertext).toHaveLength(64);
    expect(new Set(sealedParty.ssnCiphertext).size).toBeGreaterThan(32);
    const row = db
      .prepare(
        "SELECT typeof(ssn_ciphertext) AS kind, ssn_ciphertext AS bytes FROM formation_parties WHERE party_id = ?",
      )
      .get(sealedParty.partyId) as { kind: string; bytes: Buffer };
    expect(row.kind).toBe("blob");
    expect(row.bytes.equals(sealedParty.ssnCiphertext)).toBe(true);
  });
});

describe("migrate on the seeded fixture of a database with history", () => {
  test("rebuilds the five tables it rebuilds on fd12acea, and leaves nine tables different from a fresh database: Litestream's two and the seven older tables", () => {
    const copy = shapeDb(BOX_SHAPE);
    seedEarlierShape(copy);
    const report = migrate(copy);
    expect(report.rebuilt).toEqual([
      "legal_bodies",
      "agreement_adoptions",
      "charter_grant_changes",
      "tenant_first_seen",
      "pot_declarations",
    ]);
    // The goal is Litestream's two alone; the seven differ until they take their definitions.
    expect(schemaDifferences(copy, freshDb())).toEqual([
      { type: "table", name: "_litestream_lock", in: "copy" },
      { type: "table", name: "_litestream_seq", in: "copy" },
      ...[...OLDER_TABLES].sort().map((name) => ({ type: "table", name, in: "both" })),
    ]);
  });
});
