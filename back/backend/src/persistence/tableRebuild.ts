import Database from "better-sqlite3";
import { normalizeSchemaSql } from "./schemaSql";

/**
 * A REBUILD IN PLACE: the one way to change a column's definition, a table-level CHECK or a list
 * of allowed values on a table SQLite cannot ALTER, when other tables point at it and it carries
 * triggers (the method `db.ts` writes down for `legal_bodies`, coded once for every table).
 *
 * A copy into a new table that is then renamed into place does not do: SQLite rewrites the
 * references to a renamed table, and the rows that pointed at the old one are left pointing at a
 * name that no longer exists. So the table is dropped and created again under its own name:
 *
 *  1. `PRAGMA defer_foreign_keys = ON`, which ends with the transaction. `PRAGMA foreign_keys`
 *     does nothing inside a transaction, so the keys stay on and are checked at the commit.
 *  2. The rows are copied to `temp.rebuild_<table>`, a table whose columns have no type, so no
 *     value changes its storage class on the way. A table with a rowid gives the copy its rowid;
 *     one without is copied in the order of its primary key.
 *  3. `DROP TABLE`. With foreign keys on, SQLite first deletes every row without firing a trigger,
 *     and each row that pointed at one of them raises a deferred violation.
 *  4. `createTable`, under the table's own name.
 *  5. The rows are copied back, rowid kept, in rowid order. Each row copied back settles the
 *     violations its children raised at the drop. A new column takes its `fill` expression over
 *     the old row (alias `o`), else the old column of the same name, else its DEFAULT. A
 *     sequence of AUTOINCREMENT is set back to where it stood, so no id is given out twice.
 *  6. The indexes, then the triggers: after the rows, so that a trigger that refuses a row not
 *     born in its first state (`trg_legal_bodies_insert`) never sees the copy.
 *  7. The copy is dropped.
 *
 * Then three checks, each a throw from inside the caller's transaction, which rolls everything
 * back: the table holds the number of rows it started with; `PRAGMA foreign_key_check` finds no
 * row of the table that points at nothing, and no row of another table that points at the table
 * and finds nothing there; and the table, its indexes and the triggers on it read back as
 * `definedFor` gives the spec's statements (a table and an index once normalised by
 * `normalizeSchemaSql`, a trigger by its exact text). Before anything is written, it refuses a
 * call outside a transaction, a table that is not stored under that exact name, a table that a
 * foreign key with an action (ON DELETE or ON UPDATE other than NO ACTION) points at, since the
 * drop would fire it, a table that already has such a broken key (its rows, or the rows that point
 * at it: they are to be repaired first, and the check after the rebuild then speaks only of what
 * the rebuild did), a table that carries an index or a trigger the spec does not name, since the
 * drop would take it and nothing would make it again, and an old column that has no place in the
 * new definition under its own name and is not in `dropColumns`, since its values would be lost.
 * A row elsewhere that points at nothing is no work of this rebuild, and stops it neither before
 * nor after.
 */
export interface TableRebuildSpec {
  /** The table, under its exact stored name. */
  table: string;
  /** The one CREATE TABLE statement of the new definition, for `table`. */
  createTable: string;
  indexes: readonly string[];
  /** The triggers that stand ON `table`. Created after the rows are back. */
  triggers: readonly string[];
  /** New column -> SQL expression over the old row, whose alias is `o`. A new column with
   *  no entry takes the old column of the same name, or its DEFAULT when there is none. */
  fill?: Readonly<Record<string, string>>;
  /** The old columns this rebuild leaves behind on purpose (a renamed column's old name). Any
   *  other old column must have a place in the new definition under its own name. A name the
   *  stored table does not have is ignored: another shape, or a second run. */
  dropColumns?: readonly string[];
}

interface Named {
  name: string;
  sql: string;
}

/** What one database stores for one table. */
interface TableSchema {
  createTable: string | undefined;
  indexes: Named[];
  triggers: Named[];
}

/**
 * The table under its exact name, its indexes and the triggers ON it, in the order they were
 * made; the indexes SQLite makes by itself (no text) are left out. SQLite matches table names
 * without regard to case and stores a trigger's table as the statement wrote it, so the indexes
 * and triggers are found whatever the letter case.
 */
function schemaOf(db: Database.Database, table: string): TableSchema {
  const createTable = db
    .prepare("SELECT sql FROM main.sqlite_master WHERE type = 'table' AND name = ?")
    .pluck()
    .get(table) as string | undefined;
  const of = (type: "index" | "trigger") =>
    db
      .prepare(
        `SELECT name, sql FROM main.sqlite_master
          WHERE type = ? AND tbl_name = ? COLLATE NOCASE AND sql IS NOT NULL ORDER BY rowid`,
      )
      .all(type, table) as Named[];
  return { createTable, indexes: of("index"), triggers: of("trigger") };
}

/** What `ddl` makes for `table` in a scratch database, after `prelude`, with what the rebuild
 *  needs to know of the new table. */
function scratchSchema(
  ddl: string,
  table: string,
  prelude?: string,
): TableSchema & {
  createTable: string;
  columns: string[];
  hasRowid: boolean;
  autoincrement: boolean;
} {
  const scratch = new Database(":memory:");
  try {
    if (prelude !== undefined) scratch.exec(prelude);
    scratch.exec(ddl);
    const schema = schemaOf(scratch, table);
    if (schema.createTable === undefined)
      throw new Error(`definedFor: the DDL defines no table ${table}`);
    return {
      ...schema,
      createTable: schema.createTable,
      columns: columnsOf(scratch, table),
      hasRowid: hasRowid(scratch, table),
      // SQLite makes `sqlite_sequence` with the first AUTOINCREMENT table: in a scratch database
      // that holds nothing but this definition, it exists only if this table is one.
      autoincrement:
        prelude === undefined &&
        scratch
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
          .get() !== undefined,
    };
  } finally {
    scratch.close();
  }
}

/** The statements `ddl` defines for `table`: run in a scratch database, after `prelude`. */
export function definedFor(
  ddl: string,
  table: string,
  prelude?: string,
): { createTable: string; indexes: string[]; triggers: string[] } {
  const defined = scratchSchema(ddl, table, prelude);
  return {
    createTable: defined.createTable,
    indexes: defined.indexes.map((i) => i.sql),
    triggers: defined.triggers.map((t) => t.sql),
  };
}

/** The objects that differ between a stored schema and a defined one, by name. */
function differences(
  stored: TableSchema,
  defined: TableSchema & { createTable: string },
): string[] {
  const out: string[] = [];
  if (
    stored.createTable === undefined ||
    normalizeSchemaSql(stored.createTable) !== normalizeSchemaSql(defined.createTable)
  )
    out.push("the table");
  const compare = (
    kind: string,
    a: Named[],
    b: Named[],
    same: (x: string, y: string) => boolean,
  ) => {
    const byName = new Map(b.map((o) => [o.name, o.sql]));
    for (const o of a) {
      const other = byName.get(o.name);
      if (other === undefined || !same(o.sql, other)) out.push(`${kind} ${o.name}`);
      byName.delete(o.name);
    }
    for (const name of byName.keys()) out.push(`${kind} ${name}`);
  };
  compare(
    "index",
    stored.indexes,
    defined.indexes,
    (x, y) => normalizeSchemaSql(x) === normalizeSchemaSql(y),
  );
  compare("trigger", stored.triggers, defined.triggers, (x, y) => x === y);
  return out;
}

/** True when what the database stores for `table` equals what `ddl` defines for it. */
export function storedAs(
  db: Database.Database,
  ddl: string,
  table: string,
  prelude?: string,
): boolean {
  return differences(schemaOf(db, table), scratchSchema(ddl, table, prelude)).length === 0;
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

function columnsOf(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA main.table_info(${quoted(table)})`).all() as { name: string }[]).map(
    (c) => c.name,
  );
}

function hasRowid(db: Database.Database, table: string): boolean {
  const row = db
    .prepare("SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?")
    .get(table) as { wr: number | bigint } | undefined;
  // Through `Number`: a connection that reads its integers as bigints gives `0n`.
  return row !== undefined && Number(row.wr) === 0;
}

/** A column under one of these names hides the rowid from every query that names it. */
const ROWID_NAMES = new Set(["rowid", "oid", "_rowid_"]);

/** Rebuilds `spec.table` in place, as the comment of `TableRebuildSpec` says, inside the caller's
 *  transaction; answers the number of rows it copied back. */
export function rebuildTable(db: Database.Database, spec: TableRebuildSpec): { rows: number } {
  if (!db.inTransaction)
    throw new Error("rebuildTable: call it inside the migration's transaction");
  const { table } = spec;
  const exists = db
    .prepare("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  if (exists === undefined) throw new Error(`rebuildTable: no table ${table}`);

  // The DROP TABLE deletes every row first, and that delete fires the actions of the foreign keys
  // that point at the table: a CASCADE would delete the children, a SET NULL or a SET DEFAULT
  // change them, and neither the row count of this table nor `foreign_key_check` would show it.
  // So a foreign key onto the table with any action but NO ACTION refuses the rebuild, here,
  // before anything is written. SQLite matches a parent's name without regard to case.
  const actions = db
    .prepare(
      `SELECT m.name AS child, f.on_delete, f.on_update
         FROM main.sqlite_master m, pragma_foreign_key_list(m.name, 'main') f
        WHERE m.type = 'table' AND f."table" = ? COLLATE NOCASE
          AND (f.on_delete <> 'NO ACTION' OR f.on_update <> 'NO ACTION')
        ORDER BY m.name, f.id`,
    )
    .all(table) as { child: string; on_delete: string; on_update: string }[];
  const [acting] = actions;
  if (acting !== undefined) {
    const action =
      acting.on_delete !== "NO ACTION"
        ? `ON DELETE ${acting.on_delete}`
        : `ON UPDATE ${acting.on_update}`;
    throw new Error(
      `rebuildTable: ${acting.child} points at ${table} with ${action}; this rebuild would fire it`,
    );
  }

  // The foreign keys of the table's rows, and of the rows that point at it, that find nothing:
  // SQLite matches both names without regard to case. A row elsewhere that points at nothing is
  // no work of this rebuild, and is left to the check of its own table.
  const ofThisTable = (name: string) => name.toLowerCase() === table.toLowerCase();
  const brokenKeys = () =>
    (db.pragma("foreign_key_check") as { table: string; parent: string }[]).filter(
      (row) => ofThisTable(row.table) || ofThisTable(row.parent),
    );
  // Read before anything is written, so that the check after the rebuild can only mean the
  // rebuild itself broke a key.
  const brokenBefore = brokenKeys();
  if (brokenBefore.length > 0)
    throw new Error(
      `rebuildTable: ${table} already has ${brokenBefore.length} broken foreign keys; repair them before the rebuild: ${JSON.stringify(brokenBefore.slice(0, 5))}`,
    );

  // The definition, made in a scratch database before anything here is written: what the table
  // must read back as, and the columns the rows go back into.
  const defined = scratchSchema(
    [spec.createTable, ...spec.indexes, ...spec.triggers].join("\n;\n"),
    table,
  );
  // The drop takes every index and every trigger on the table, and only the spec's are made
  // again: one it does not name would be gone without a word. The indexes SQLite makes by itself
  // (`sqlite_autoindex_`, with no text) come back with the table. SQLite matches index and trigger
  // names without regard to case.
  const stored = schemaOf(db, table);
  const namedIn = (objects: Named[]) => new Set(objects.map((o) => o.name.toLowerCase()));
  const specifiedIndexes = namedIn(defined.indexes);
  const unnamedIndex = stored.indexes.find(
    (i) =>
      !i.name.toLowerCase().startsWith("sqlite_autoindex_") &&
      !specifiedIndexes.has(i.name.toLowerCase()),
  );
  if (unnamedIndex !== undefined)
    throw new Error(
      `rebuildTable: the index ${unnamedIndex.name} stands on ${table} and is not in the spec; the rebuild would drop it`,
    );
  const specifiedTriggers = namedIn(defined.triggers);
  const unnamed = stored.triggers.find((t) => !specifiedTriggers.has(t.name.toLowerCase()));
  if (unnamed !== undefined)
    throw new Error(
      `rebuildTable: the trigger ${unnamed.name} stands on ${table} and is not in the spec; the rebuild would drop it`,
    );
  const fill = spec.fill ?? {};
  const newColumns = new Map(defined.columns.map((c) => [c.toLowerCase(), c]));
  for (const column of Object.keys(fill))
    if (!newColumns.has(column.toLowerCase()))
      throw new Error(`rebuildTable: fill names ${column}, which the new ${table} does not have`);
  const oldColumns = columnsOf(db, table);
  // Only the new definition's columns are copied back: an old column with no place there would
  // lose its values without a word, unless the spec says it is left behind on purpose. SQLite
  // matches column names without regard to case.
  const dropped = new Set((spec.dropColumns ?? []).map((c) => c.toLowerCase()));
  const homeless = oldColumns.find(
    (c) => !newColumns.has(c.toLowerCase()) && !dropped.has(c.toLowerCase()),
  );
  if (homeless !== undefined)
    throw new Error(
      `rebuildTable: the column ${homeless} of ${table} has no place in the new definition and is not listed as dropped`,
    );
  const hidden = oldColumns.find((c) => ROWID_NAMES.has(c.toLowerCase()));
  if (hidden !== undefined)
    throw new Error(`rebuildTable: ${table} has a column named ${hidden}, which hides its rowid`);
  const oldByName = new Map(oldColumns.map((c) => [c.toLowerCase(), c]));
  const oldHasRowid = hasRowid(db, table);
  // The numbers read here go through `Number`, so that a connection that reads its integers as
  // bigints compares and orders them the same.
  const pk = (
    db.prepare(`PRAGMA main.table_info(${quoted(table)})`).all() as {
      name: string;
      pk: number | bigint;
    }[]
  )
    .filter((c) => Number(c.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((c) => quoted(c.name));
  const count = (): number =>
    Number(
      db
        .prepare(`SELECT count(*) FROM main.${quoted(table)}`)
        .pluck()
        .get(),
    );
  const hasSequenceTable =
    db
      .prepare("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
      .get() !== undefined;
  const sequence = (): number | undefined => {
    if (!hasSequenceTable) return undefined;
    const seq = db
      .prepare("SELECT seq FROM main.sqlite_sequence WHERE name = ?")
      .pluck()
      .get(table) as number | bigint | undefined;
    return seq === undefined ? undefined : Number(seq);
  };

  const aside = `temp.${quoted(`rebuild_${table}`)}`;
  const main = `main.${quoted(table)}`;
  const old = oldColumns.map(quoted).join(", ");

  // 1. Every foreign key is checked at the commit, not at each statement.
  db.pragma("defer_foreign_keys = ON");
  const rows = count();
  const sequenceBefore = sequence();

  // 2. The rows aside, with their rowid, or in the order of their primary key.
  db.exec(`CREATE TABLE ${aside} (${old})`);
  if (oldHasRowid)
    db.exec(
      `INSERT INTO ${aside} (rowid, ${old}) SELECT rowid, ${old} FROM ${main} ORDER BY rowid`,
    );
  else
    db.exec(
      `INSERT INTO ${aside} (${old}) SELECT ${old} FROM ${main}${pk.length > 0 ? ` ORDER BY ${pk.join(", ")}` : ""}`,
    );

  // 3, 4. The table goes, and comes back under its own name.
  db.exec(`DROP TABLE ${main}`);
  db.prepare(spec.createTable).run();

  // 5. The rows back. The rowid comes first in the list, so that a column that is the new rowid
  //    (INTEGER PRIMARY KEY) is the one that decides it.
  const fillByName = new Map(Object.entries(fill).map(([c, e]) => [c.toLowerCase(), e]));
  const targets: string[] = [];
  const values: string[] = [];
  if (oldHasRowid && defined.hasRowid) {
    targets.push("rowid");
    values.push("o.rowid");
  }
  for (const column of defined.columns) {
    const expression = fillByName.get(column.toLowerCase());
    const same = oldByName.get(column.toLowerCase());
    if (expression !== undefined) values.push(`(${expression})`);
    else if (same !== undefined) values.push(`o.${quoted(same)}`);
    else continue;
    targets.push(quoted(column));
  }
  db.exec(
    `INSERT INTO ${main} (${targets.join(", ")}) SELECT ${values.join(", ")} FROM ${aside} AS o ORDER BY o.rowid`,
  );
  if (defined.autoincrement && sequenceBefore !== undefined) {
    const now = sequence();
    if (now === undefined)
      db.prepare("INSERT INTO main.sqlite_sequence (name, seq) VALUES (?, ?)").run(
        table,
        sequenceBefore,
      );
    else if (now < sequenceBefore)
      db.prepare("UPDATE main.sqlite_sequence SET seq = ? WHERE name = ?").run(
        sequenceBefore,
        table,
      );
  }

  // 6, 7. The indexes, the triggers, and the copy dropped.
  for (const index of spec.indexes) db.prepare(index).run();
  for (const trigger of spec.triggers) db.prepare(trigger).run();
  db.exec(`DROP TABLE ${aside}`);

  // The checks, inside the transaction: a throw rolls the caller's transaction back.
  const after = count();
  if (after !== rows)
    throw new Error(`rebuildTable: ${table} holds ${after} rows after its rebuild, ${rows} before`);
  const dangling = brokenKeys();
  if (dangling.length > 0)
    throw new Error(
      `rebuildTable: after the rebuild of ${table}, foreign_key_check finds ${dangling.length} rows: ${JSON.stringify(dangling.slice(0, 5))}`,
    );
  const differing = differences(schemaOf(db, table), defined);
  if (differing.length > 0)
    throw new Error(
      `rebuildTable: ${table} does not read back as its definition: ${differing.join(", ")}`,
    );
  return { rows };
}
