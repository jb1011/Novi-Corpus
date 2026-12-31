/**
 * ONE DEFINITION FOR EACH OF THE SEVEN OLDER TABLES (`OLDER_TABLE_DDL`): what a fresh database
 * stores for the table, its indexes and its table rules, written once.
 *
 * Pinned here: a fresh database is unchanged by them (it reads as the committed fixture of this
 * build, `at-part-1a.sql`, under the rehearsal's own comparison); each definition runs alone in an
 * empty database and makes its table, its indexes and its table rules, and nothing else; a fresh
 * database stores each as defined; and the database with history (`BOX_SHAPE`), seeded, stores
 * none of the seven as defined until the migration's seven last steps, and each after them.
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { schemaDifferences } from "../../src/cli/dbRehearse";
import { OLDER_TABLE_DDL, migrate, openDatabase } from "../../src/persistence/db";
import { normalizeSchemaSql } from "../../src/persistence/schemaSql";
import { definedFor, storedAs } from "../../src/persistence/tableRebuild";
import {
  BOX_SHAPE,
  OLDER_TABLES,
  THIS_BUILD_SHAPE,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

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
function freshDb(): Database.Database {
  const db = openDatabase(":memory:");
  open.push(db);
  migrate(db);
  return db;
}

/** The definition of `table`, and what it needs to exist before it runs alone. */
function definitionOf(table: string): { ddl: string; prelude?: string } {
  const definition = OLDER_TABLE_DDL[table];
  if (definition === undefined) throw new Error(`OLDER_TABLE_DDL has no ${table}`);
  return definition;
}

interface StoredObject {
  type: string;
  name: string;
  table: string;
  sql: string | null;
}

/** Every row of `sqlite_master`, in the order the objects were made. */
const objectsOf = (db: Database.Database): StoredObject[] =>
  db
    .prepare('SELECT type, name, tbl_name AS "table", sql FROM sqlite_master ORDER BY rowid')
    .all() as StoredObject[];

/** What a database stores for `table`: its text, its indexes' and its table rules', by name, in the
 *  order they were made; the indexes SQLite makes by itself (no text) are left out. */
function storedFor(
  db: Database.Database,
  table: string,
): { createTable: string | null; indexes: [string, string][]; triggers: [string, string][] } {
  const of = objectsOf(db).filter((o) => o.table === table && o.sql !== null);
  const named = (type: string) =>
    of.filter((o) => o.type === type).map((o): [string, string] => [o.name, o.sql as string]);
  return {
    createTable: of.find((o) => o.type === "table")?.sql ?? null,
    indexes: named("index"),
    triggers: named("trigger"),
  };
}

test("a fresh database reads as the fixture of this build: nothing differs", () => {
  const shape = earlierShapeDb(THIS_BUILD_SHAPE);
  open.push(shape);
  expect(schemaDifferences(shape, freshDb())).toEqual([]);
});

test("the definitions are the seven older tables', in the order of their steps", () => {
  expect(Object.keys(OLDER_TABLE_DDL)).toEqual([...OLDER_TABLES]);
});

describe.each([...OLDER_TABLES])("the definition of %s", (table) => {
  test("runs alone in an empty database and makes the table, its indexes and its table rules, and nothing else", () => {
    const { ddl, prelude } = definitionOf(table);
    const scratch = new Database(":memory:");
    open.push(scratch);
    if (prelude !== undefined) scratch.exec(prelude);
    const before = new Set(objectsOf(scratch).map((o) => `${o.type} ${o.name}`));
    scratch.exec(ddl);
    const made = objectsOf(scratch).filter((o) => !before.has(`${o.type} ${o.name}`));
    expect(made.filter((o) => o.type === "table").map((o) => o.name)).toEqual([table]);
    expect(made.filter((o) => o.table !== table)).toEqual([]);

    // What it makes is what a fresh database stores for the table: the table and each index as
    // the comparison reads them, normalised, and each table rule exactly.
    const defined = definedFor(ddl, table, prelude);
    const fresh = storedFor(freshDb(), table);
    expect(fresh.createTable).not.toBeNull();
    expect(normalizeSchemaSql(defined.createTable)).toBe(
      normalizeSchemaSql(fresh.createTable as string),
    );
    expect(defined.indexes.map(normalizeSchemaSql)).toEqual(
      fresh.indexes.map(([, sql]) => normalizeSchemaSql(sql)),
    );
    expect(defined.triggers).toEqual(fresh.triggers.map(([, sql]) => sql));
    expect(storedFor(scratch, table).indexes.map(([name]) => name)).toEqual(
      fresh.indexes.map(([name]) => name),
    );
    expect(storedFor(scratch, table).triggers.map(([name]) => name)).toEqual(
      fresh.triggers.map(([name]) => name),
    );
  });

  test("a fresh database stores it as defined", () => {
    const { ddl, prelude } = definitionOf(table);
    expect(storedAs(freshDb(), ddl, table, prelude)).toBe(true);
  });

  test("the seeded database with history does not store it as defined before the migration's seven last steps, and stores it as defined after them", () => {
    const { ddl, prelude } = definitionOf(table);
    const copy = earlierShapeDb(BOX_SHAPE);
    open.push(copy);
    seedEarlierShape(copy);
    let beforeTheSeven: boolean | undefined;
    migrate(copy, {
      afterStep: (step) => {
        if (step === "accounts_backfill") beforeTheSeven = storedAs(copy, ddl, table, prelude);
      },
    });
    expect(beforeTheSeven).toBe(false);
    expect(storedAs(copy, ddl, table, prelude)).toBe(true);
  });
});
