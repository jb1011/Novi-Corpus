import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type Database from "better-sqlite3";
import type { Command } from "commander";
import { accountIdFromStored } from "../accounts/accountId";
import { ACCOUNT_TABLES, accountRowsWhere } from "../accounts/accountTables";
import { type MigrationReport, migrate, normalizeSchemaSql, openDatabase } from "../persistence/db";
import { operatorConfig, print, refuse } from "./operator";

/**
 * `db:rehearse <copy>`: THE MIGRATION OF THIS BUILD, RUN ON A COPY OF A DATABASE FILE before it
 * runs on the deployment's own. It opens the copy as the API opens its file (`openDatabase`:
 * foreign keys on), counts the rows of every table and takes a digest of every column, runs
 * `migrate`, looks at what it left, runs `migrate` a second time, and prints one JSON object:
 *
 *  - `tables`: per table, the rows it held `before` and holds `after`; a table `migrate` created
 *    has no `before`, one it dropped no `after`;
 *  - `rebuilt`: the tables `migrate` rebuilt in place (`tableRebuild.ts`), in the order it rebuilt
 *    them; empty when the copy was in this build's shape already;
 *  - `schemaDiffers`: every table, index and trigger whose stored text differs from what a fresh
 *    database of this build stores, compared as the earlier-shape tests compare them (a table's
 *    or an index's text normalised, `normalizeSchemaSql`; a trigger's exact), each with where it
 *    stands: `both` (another text), `copy` (only the copy has it) or `fresh` (only a fresh
 *    database has it); the tables listed in `notOurs` are left out of it (`schemaDiffersOf`);
 *  - `notOurs`: by name, the tables of Litestream, the backup service (`NOT_OURS_PREFIX`), that the
 *    copy alone holds and whose stored text `migrate` left exactly as it was (read before the first
 *    `migrate` and after it). Only those are not compared as schema: a table of the backup service
 *    that a fresh database also holds, or whose stored text `migrate` made or changed, stays in
 *    `schemaDiffers`, and the run fails. Their rows are counted in `tables` and their content
 *    compared in `contentKept`, as every other table's;
 *  - `contentKept`: per table the copy had before but `meta`, rebuilt or not, the columns it
 *    compared, a digest of their values `before` and `after`, and the columns it `dropped` on
 *    purpose. A column of before is kept under its own name (its rowid among them, where it has
 *    one before and after), renamed (`REBUILT_COLUMNS`: digested under its old name before and its
 *    new name after, and named `old→new`), or dropped on purpose (`REBUILT_COLUMNS`, named in
 *    `dropped`). What a column is after is read from a fresh database of this build. The rows are
 *    read in rowid order where the table has a rowid before and after, else in the order of its
 *    primary key, else in the order of all its compared columns;
 *  - `accountsBackfilled`: the accounts the backfill of the accounts (`backfillAccounts`) opened;
 *    `credentialsWithoutWallet`: the API keys, passkeys and link codes left with no wallet, their
 *    `total` and up to 20 of them by their row (an API key's or a passkey's id, a link code's
 *    rowid: never a key, a code, a name or an email); `quotesWithoutPayer`: the formation quotes
 *    left with no payer, their `total` and up to 20 payment ids. Null when the copy had been
 *    backfilled before;
 *  - `idsWithoutAccount`: per `ACCOUNT_TABLES` column (under its condition, where it has one)
 *    that holds an account id with no `accounts` row, how many and up to 20 of them;
 *  - `valuesNotAnId`: per such column that holds a value that is no account id at all (a test
 *    value, the zero address), how many distinct values and up to 20 of them;
 *  - `foreignKeyCheck`: every row `PRAGMA foreign_key_check` finds after `migrate`;
 *  - `integrityCheck`: `ok`, or what `PRAGMA integrity_check` reports;
 *  - `secondRunWrote`: whether the second `migrate` wrote a row or changed the schema.
 *
 * It exits 1 when a table that existed before holds another number of rows after, when an object
 * of the schema differs, when a table's kept content differs, when an account id has no
 * account, when the foreign key check finds a row, when the integrity check is not `ok`, or when
 * the second run wrote. The rows of `meta` are reported and not compared: a healthy run adds a
 * key there for each one-shot step it takes. `valuesNotAnId` and `notOurs` are reported and do not
 * fail.
 *
 * The copy is changed: that is the point, and why the command refuses, before it opens anything,
 * the path of the deployment's own database (`cfg.dbPath`, or another name for the same file). It
 * writes nothing else and never opens the live database.
 *
 * GOING BACK. A start of this build that fails undoes `migrate`'s one transaction. On a database of
 * the shapes the tests hold (`EARLIER_SHAPES`), that leaves the file as it was. On an older
 * database, every change the builds in between make before that transaction stays after a failed
 * start: there too, going back is the copy taken before the deploy. Once this build has started on
 * the deployment's file, going back is the earlier build on the copy taken before the deploy, never
 * the earlier build on the migrated file: what was written since the deploy is lost.
 */

export const LIVE_DATABASE_REFUSAL = "db:rehearse works on a copy: this path is the live database";

/** How many rows, ids or values a list of the report names at most; its count is the whole. */
const LISTED = 20;

/**
 * The tables of Litestream, the backup service that runs beside the API: it writes its own tables
 * (`_litestream_seq`, `_litestream_lock`) into the database file it copies. They are not this
 * build's: no build defines them and a fresh database never has them, so they are no difference
 * of the schema, and the report lists them apart (`notOurs`). `migrate` has no business with
 * them: the report checks that it left the stored text of each as it was (one whose text it
 * changed is a difference of the schema), and their rows are still counted and their content
 * still compared.
 */
const NOT_OURS_PREFIX = "_litestream_";

/** True for the name of a table that belongs to the backup service (`NOT_OURS_PREFIX`). */
const isNotOurs = (table: string): boolean => table.startsWith(NOT_OURS_PREFIX);

/** One object of the schema whose stored text differs from a fresh database's. */
export interface SchemaDifference {
  type: string;
  name: string;
  /** `both`: another text; `copy`: only the copy has it; `fresh`: only a fresh database does. */
  in: "both" | "copy" | "fresh";
}

/** One credential left with no wallet, by its row: never its key, its code or its name. */
export interface CredentialRow {
  table: "api_keys" | "passkeys" | "link_codes";
  /** An API key's or a passkey's id; a link code's rowid. */
  id: string | number;
}

export type RehearsalReport = {
  tables: Record<string, { before?: number; after?: number }>;
  rebuilt: string[];
  schemaDiffers: SchemaDifference[];
  /** The tables that belong to the backup service, by name (`NOT_OURS_PREFIX`): those the copy
   *  alone holds and whose stored text `migrate` left as it was. */
  notOurs: string[];
  contentKept: Record<
    string,
    { columns: string[]; dropped: string[]; before: string; after: string }
  >;
  accountsBackfilled: number | null;
  credentialsWithoutWallet: { total: number; ids: CredentialRow[] } | null;
  quotesWithoutPayer: { total: number; ids: string[] } | null;
  idsWithoutAccount: Record<string, { count: number; ids: string[] }>;
  valuesNotAnId: Record<string, { count: number; values: unknown[] }>;
  foreignKeyCheck: unknown[];
  integrityCheck: "ok" | string[];
  secondRunWrote: boolean;
};

/** True when `path` names the live database: the same path once resolved, or the same file. */
export function isLiveDatabase(path: string, livePath: string): boolean {
  const copy = resolve(path);
  const live = resolve(livePath);
  if (copy === live) return true;
  if (!existsSync(copy) || !existsSync(live)) return false;
  const a = statSync(copy);
  const b = statSync(live);
  return a.dev === b.dev && a.ino === b.ino;
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Every table but SQLite's own, by name. */
function tableNames(db: Database.Database): string[] {
  return db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
        ORDER BY name`,
    )
    .pluck()
    .all() as string[];
}

/** The rows of every table but SQLite's own, by name. */
function rowCounts(db: Database.Database): Map<string, number> {
  return new Map(
    tableNames(db).map((name) => [
      name,
      Number(
        db
          .prepare(`SELECT count(*) FROM ${quoted(name)}`)
          .pluck()
          .get(),
      ),
    ]),
  );
}

/** A table's columns by name, whether it has a rowid, and its primary key in key order. */
interface TableShape {
  columns: Set<string>;
  rowid: boolean;
  primaryKey: string[];
}

/** The shape of every table but SQLite's own, by name. */
function tableShapes(db: Database.Database): Map<string, TableShape> {
  const out = new Map<string, TableShape>();
  for (const table of tableNames(db)) {
    const info = db.prepare(`PRAGMA table_info(${quoted(table)})`).all() as {
      name: string;
      pk: number;
    }[];
    const listed = db
      .prepare("SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?")
      .get(table) as { wr: number } | undefined;
    out.set(table, {
      columns: new Set(info.map((c) => c.name)),
      rowid: listed !== undefined && Number(listed.wr) === 0,
      primaryKey: info
        .filter((c) => Number(c.pk) > 0)
        .sort((a, b) => Number(a.pk) - Number(b.pk))
        .map((c) => c.name),
    });
  }
  return out;
}

/** One compared column of a table: its label in the report, and its name before and after. */
interface ComparedColumn {
  label: string;
  before: string;
  after: string;
}

/** What the rehearsal compares of one table, and the order it reads the rows in on each side. */
interface ContentPlan {
  compared: ComparedColumn[];
  dropped: string[];
  order: { before: string[]; after: string[] };
}

/**
 * The plan of one table, from its shape before (`was`) and the shape it will have (`will`: a fresh
 * database's). A column of before is kept under its name where `will` has it, renamed or dropped
 * where `REBUILT_COLUMNS` says so; one that is none of these is left out of the plan, and the
 * rehearsal's test names it. The rows are read in rowid order where both shapes have a rowid; else
 * in the order of `will`'s primary key where every column of it is compared; else in the order of
 * all the compared columns.
 */
function contentPlan(table: string, was: TableShape, will: TableShape): ContentPlan {
  const changes = REBUILT_COLUMNS[table] ?? {};
  const kept = [...was.columns]
    .filter((c) => will.columns.has(c))
    .concat(was.rowid && will.rowid ? ["rowid"] : [])
    .sort();
  const renamed = Object.entries(changes.renamed ?? {}).filter(
    ([old, now]) =>
      was.columns.has(old) &&
      !will.columns.has(old) &&
      will.columns.has(now) &&
      !was.columns.has(now),
  );
  const compared: ComparedColumn[] = [
    ...kept.map((c) => ({ label: c, before: c, after: c })),
    ...renamed.map(([old, now]) => ({ label: `${old}→${now}`, before: old, after: now })),
  ];
  const beforeOf = new Map(compared.map((c) => [c.after, c.before]));
  const columns = compared.filter((c) => c.label !== "rowid");
  const order =
    was.rowid && will.rowid
      ? { before: ["rowid"], after: ["rowid"] }
      : will.primaryKey.length > 0 && will.primaryKey.every((c) => beforeOf.has(c))
        ? { before: will.primaryKey.map((c) => beforeOf.get(c) as string), after: will.primaryKey }
        : { before: columns.map((c) => c.before), after: columns.map((c) => c.after) };
  return {
    compared,
    dropped: (changes.dropped ?? []).filter((c) => was.columns.has(c) && !will.columns.has(c)),
    order,
  };
}

/**
 * A digest of each compared column of `table` on one side of the run, the table being of `shape`
 * there, in the plan's order: a text as `T` and its bytes in hex, which reads past a NUL character
 * where `quote` stops, and every other value as SQLite's own literal (`quote`). No literal starts
 * with T, so a value that changed its storage class reads differently. A column the table lacks on
 * that side, or a table that is not there, has no digest.
 */
function columnDigests(
  db: Database.Database,
  table: string,
  shape: TableShape | undefined,
  plan: ContentPlan,
  side: "before" | "after",
): (string | undefined)[] {
  const has = (c: string) =>
    shape !== undefined && (c === "rowid" ? shape.rowid : shape.columns.has(c));
  const order = plan.order[side];
  const ordered = order.every(has)
    ? order.map((c) => (c === "rowid" ? "rowid" : quoted(c))).join(", ")
    : "";
  return plan.compared.map((column) => {
    const name = column[side];
    if (!has(name)) return undefined;
    const value = name === "rowid" ? "rowid" : quoted(name);
    const hash = createHash("sha256");
    for (const literal of db
      .prepare(
        `SELECT CASE typeof(${value}) WHEN 'text' THEN 'T' || hex(${value}) ELSE quote(${value}) END
           FROM ${quoted(table)}${ordered === "" ? "" : ` ORDER BY ${ordered}`}`,
      )
      .pluck()
      .iterate() as IterableIterator<string>)
      hash.update(`${literal}\n`);
    return hash.digest("hex");
  });
}

/** One digest of a table's compared columns, from each column's label and its digest. */
const digestOf = (columns: [label: string, digest: string | undefined][]): string =>
  createHash("sha256")
    .update(columns.map(([label, digest]) => `${label}=${digest}`).join("\n"))
    .digest("hex");

/**
 * What each rebuild of an earlier shape does to a column of before that it does not keep under its
 * own name: `renamed` (old → new, the value copied as it was) or `dropped` on purpose. The
 * rehearsal compares a renamed column under its old name before and its new name after. A
 * migration that renames or drops a column, of any table, names it here in the same change: the
 * rehearsal's test reads every column of every table of before against what the report names
 * (`test/cli/dbRehearse.test.ts`).
 *
 * No migration of this build changes the spelling of a value it keeps, in any table. One that did
 * (an address lowered, say) would have that column digested as `lower(value)` on both sides, said
 * here with the migration's name.
 */
const REBUILT_COLUMNS: Readonly<
  Record<string, { renamed?: Readonly<Record<string, string>>; dropped?: readonly string[] }>
> = {
  // `migrateFirstSeenAccountId`: `address` is `account_id`, every value as it was.
  tenant_first_seen: { renamed: { address: "account_id" } },
};

interface SchemaObject {
  type: string;
  name: string;
  table: string;
  sql: string | null;
}

/** Every row of `sqlite_master`, its text normalised for a table or an index, exact for a
 *  trigger: as the earlier-shape tests read a schema. */
function schemaObjects(db: Database.Database): Map<string, SchemaObject> {
  const rows = db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
    .all() as { type: string; name: string; tbl_name: string; sql: string | null }[];
  return new Map(
    rows.map((o) => [
      `${o.type} ${o.name}`,
      {
        type: o.type,
        name: o.name,
        table: o.tbl_name,
        sql: o.sql === null || o.type === "trigger" ? o.sql : normalizeSchemaSql(o.sql),
      },
    ]),
  );
}

/** The objects of `copy`'s schema that differ from `fresh`'s, by type and name. */
export function schemaDifferences(
  copy: Database.Database,
  fresh: Database.Database,
): SchemaDifference[] {
  const ours = schemaObjects(copy);
  const theirs = schemaObjects(fresh);
  const out: SchemaDifference[] = [];
  for (const key of [...new Set([...ours.keys(), ...theirs.keys()])].sort()) {
    const a = ours.get(key);
    const b = theirs.get(key);
    if (a !== undefined && b !== undefined) {
      if (a.table !== b.table || a.sql !== b.sql)
        out.push({ type: a.type, name: a.name, in: "both" });
    } else if (a !== undefined) out.push({ type: a.type, name: a.name, in: "copy" });
    else if (b !== undefined) out.push({ type: b.type, name: b.name, in: "fresh" });
  }
  return out;
}

/** The stored text (the `sql` of `sqlite_master`) of each table of the backup service
 *  (`isNotOurs`) that `db` holds, by name. */
function backupTableTexts(db: Database.Database): Map<string, string> {
  const texts = new Map<string, string>();
  for (const { name, sql } of db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string; sql: string | null }[])
    if (isNotOurs(name) && sql !== null) texts.set(name, sql);
  return texts;
}

/**
 * The tables the report sets apart as the backup service's (`notOurs`), by name: each table of
 * `copy` whose name starts with `NOT_OURS_PREFIX`, that `fresh` does not hold and whose stored text
 * is still exactly the one it had before `migrate` ran (`before`: `backupTableTexts` of the copy,
 * read then). One that `migrate` made, or whose stored text it changed, is not set apart.
 */
function notOursOf(
  copy: Database.Database,
  fresh: Database.Database,
  before: ReadonlyMap<string, string>,
): string[] {
  const freshTables = new Set(tableNames(fresh));
  return [...backupTableTexts(copy)]
    .filter(([name, sql]) => !freshTables.has(name) && before.get(name) === sql)
    .map(([name]) => name)
    .sort();
}

/**
 * The objects of `copy`'s schema that differ from `fresh`'s (`schemaDifferences`), as the report
 * names them: every one but a table the report sets apart as the backup service's (`notOursOf`,
 * with the same `before`). Such a table that a fresh database also has, or that only a fresh
 * database has, is named: no build defines one, so it is a difference of the schema like any
 * other; and so is one whose stored text `migrate` made or changed.
 */
export function schemaDiffersOf(
  copy: Database.Database,
  fresh: Database.Database,
  before: ReadonlyMap<string, string>,
): SchemaDifference[] {
  const apart = new Set(notOursOf(copy, fresh, before));
  return schemaDifferences(copy, fresh).filter(
    (d) => !(d.type === "table" && d.in === "copy" && apart.has(d.name)),
  );
}

const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

/** True for a value that is an account id the accounts table could hold: a new id, or an address
 *  in any spelling that is not the zero address. */
const isAccountIdValue = (value: unknown): value is string => {
  const id = accountIdFromStored(value);
  return id !== null && id.toLowerCase() !== ZERO_ADDRESS;
};

/** A value as the report prints it. */
const printable = (value: unknown): unknown =>
  typeof value === "string" || typeof value === "number" ? value : String(value);

/** The `ACCOUNT_TABLES` columns that hold an account id with no account, and those that hold a
 *  value that is no account id at all. */
function accountColumns(db: Database.Database): {
  idsWithoutAccount: RehearsalReport["idsWithoutAccount"];
  valuesNotAnId: RehearsalReport["valuesNotAnId"];
} {
  const idsWithoutAccount: RehearsalReport["idsWithoutAccount"] = {};
  const valuesNotAnId: RehearsalReport["valuesNotAnId"] = {};
  const tables = new Set(tableNames(db));
  const accounts = new Set(
    tables.has("accounts")
      ? (db.prepare("SELECT lower(account_id) FROM accounts").pluck().all() as string[])
      : [],
  );
  for (const entry of ACCOUNT_TABLES) {
    if (!tables.has(entry.table)) continue;
    const columns = (
      db.prepare(`PRAGMA table_info(${quoted(entry.table)})`).all() as { name: string }[]
    ).map((c) => c.name);
    if (!columns.includes(entry.column)) continue;
    const values = db
      .prepare(
        `SELECT DISTINCT ${quoted(entry.column)} FROM ${quoted(entry.table)}
          WHERE ${quoted(entry.column)} IS NOT NULL AND ${accountRowsWhere(entry)}`,
      )
      .pluck()
      .all() as unknown[];
    const without = new Map<string, string>();
    const notAnId: unknown[] = [];
    for (const value of values) {
      if (isAccountIdValue(value)) {
        const lower = value.toLowerCase();
        if (!accounts.has(lower) && !without.has(lower)) without.set(lower, value);
      } else notAnId.push(printable(value));
    }
    const key = `${entry.table}.${entry.column}`;
    if (without.size > 0)
      idsWithoutAccount[key] = {
        count: without.size,
        ids: [...without.values()].sort().slice(0, LISTED),
      };
    if (notAnId.length > 0)
      valuesNotAnId[key] = { count: notAnId.length, values: notAnId.slice(0, LISTED) };
  }
  return { idsWithoutAccount, valuesNotAnId };
}

/** The credentials and the quotes the backfill left without a wallet or a payer, by their row. */
function leftWithout(db: Database.Database): {
  credentials: { total: number; ids: CredentialRow[] };
  quotes: { total: number; ids: string[] };
} {
  const ids: CredentialRow[] = [];
  let total = 0;
  for (const [table, id] of [
    ["api_keys", "id"],
    ["passkeys", "id"],
    ["link_codes", "rowid"],
  ] as const) {
    total += Number(db.prepare(`SELECT count(*) FROM ${table} WHERE wallet IS NULL`).pluck().get());
    const room = LISTED - ids.length;
    if (room > 0)
      for (const value of db
        .prepare(`SELECT ${id} FROM ${table} WHERE wallet IS NULL ORDER BY ${id} LIMIT ?`)
        .pluck()
        .all(room) as (string | number)[])
        ids.push({ table, id: typeof value === "number" ? value : String(value) });
  }
  const quotes = {
    total: Number(
      db.prepare("SELECT count(*) FROM formation_payments WHERE quote_payer IS NULL").pluck().get(),
    ),
    ids: db
      .prepare(
        "SELECT payment_id FROM formation_payments WHERE quote_payer IS NULL ORDER BY payment_id LIMIT ?",
      )
      .pluck()
      .all(LISTED) as string[],
  };
  return { credentials: { total, ids }, quotes };
}

/** What a second run must leave as it found it: the rows written, and the schema's version. */
const writesOf = (db: Database.Database): [number, number] => [
  Number(db.prepare("SELECT total_changes()").pluck().get()),
  Number(db.pragma("schema_version", { simple: true })),
];

/** The tables whose rows are reported and never compared: `meta` gains a key at each one-shot
 *  step a healthy run takes. */
const NOT_COMPARED = new Set(["meta"]);

/**
 * `migrate` on `db`, with what it changed and what it left; then `migrate` again, which must
 * change nothing. `run` is `migrate`, unless a test hands another. What `db` must come to is read
 * from a fresh database of this build, made by `migrate` itself.
 */
export function rehearse(
  db: Database.Database,
  run: (db: Database.Database) => MigrationReport = migrate,
): RehearsalReport {
  const fresh = openDatabase(":memory:");
  try {
    migrate(fresh);
    return rehearseAgainst(db, fresh, run);
  } finally {
    fresh.close();
  }
}

/** `rehearse`, `fresh` being a database of this build that `migrate` made. */
function rehearseAgainst(
  db: Database.Database,
  fresh: Database.Database,
  run: (db: Database.Database) => MigrationReport,
): RehearsalReport {
  const before = rowCounts(db);
  const freshShapes = tableShapes(fresh);
  const shapesBefore = tableShapes(db);
  // Every table of before but `meta`; one this build no longer defines is compared with itself.
  const plans = new Map(
    [...shapesBefore]
      .filter(([table]) => !NOT_COMPARED.has(table))
      .map(([table, was]) => [table, contentPlan(table, was, freshShapes.get(table) ?? was)]),
  );
  const digestsBefore = new Map(
    [...plans].map(([table, plan]) => [
      table,
      columnDigests(db, table, shapesBefore.get(table), plan, "before"),
    ]),
  );
  // What the backup service's tables store before `migrate` runs: one it changes is not set apart.
  const backupTextsBefore = backupTableTexts(db);
  const { accountsBackfill, rebuilt } = run(db);
  const after = rowCounts(db);

  const tables: RehearsalReport["tables"] = {};
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const counts: { before?: number; after?: number } = {};
    const b = before.get(name);
    const a = after.get(name);
    if (b !== undefined) counts.before = b;
    if (a !== undefined) counts.after = a;
    tables[name] = counts;
  }

  const contentKept: RehearsalReport["contentKept"] = {};
  const shapesAfter = tableShapes(db);
  for (const [table, plan] of plans) {
    const was = digestsBefore.get(table) ?? [];
    const is = columnDigests(db, table, shapesAfter.get(table), plan, "after");
    const labels = plan.compared.map((c) => c.label);
    contentKept[table] = {
      columns: labels,
      dropped: plan.dropped,
      before: digestOf(labels.map((label, i) => [label, was[i]])),
      after: digestOf(labels.map((label, i) => [label, is[i]])),
    };
  }

  const left = accountsBackfill === undefined ? undefined : leftWithout(db);
  const integrity = db.pragma("integrity_check", { simple: false }) as {
    integrity_check: string;
  }[];
  const messages = integrity.map((r) => r.integrity_check);
  const report: Omit<RehearsalReport, "secondRunWrote"> = {
    tables,
    rebuilt,
    schemaDiffers: schemaDiffersOf(db, fresh, backupTextsBefore),
    notOurs: notOursOf(db, fresh, backupTextsBefore),
    contentKept,
    accountsBackfilled: accountsBackfill?.accounts ?? null,
    credentialsWithoutWallet: left?.credentials ?? null,
    quotesWithoutPayer: left?.quotes ?? null,
    ...accountColumns(db),
    foreignKeyCheck: db.pragma("foreign_key_check") as unknown[],
    integrityCheck: messages.length === 1 && messages[0] === "ok" ? "ok" : messages,
  };

  const [changes, schemaVersion] = writesOf(db);
  run(db);
  const [changesAgain, schemaVersionAgain] = writesOf(db);
  return {
    ...report,
    secondRunWrote: changesAgain !== changes || schemaVersionAgain !== schemaVersion,
  };
}

/**
 * The exit rule: a count that moved, an object of the schema that differs, a table whose kept
 * content differs, an account id with no account, a dangling key, a file that is not intact,
 * or a second run that wrote.
 */
export function rehearsalFailed(report: RehearsalReport): boolean {
  const moved = Object.entries(report.tables).some(
    ([name, t]) => !NOT_COMPARED.has(name) && t.before !== undefined && t.after !== t.before,
  );
  const contentChanged = Object.values(report.contentKept).some((t) => t.before !== t.after);
  return (
    moved ||
    report.schemaDiffers.length > 0 ||
    contentChanged ||
    Object.keys(report.idsWithoutAccount).length > 0 ||
    report.foreignKeyCheck.length > 0 ||
    report.integrityCheck !== "ok" ||
    report.secondRunWrote
  );
}

export function registerDbRehearseCommand(program: Command): void {
  program
    .command("db:rehearse")
    .argument("<copy>", "a copy of the database file (SQLite's .backup), never the live file")
    .description(
      "run this build's migrate on a COPY of a database file, then a second time, and print, per table, the rows before and after, the tables rebuilt, the objects of the schema that differ from a fresh database, a digest of each table's kept columns before and after (meta's aside), the counts of the accounts' backfill with the rows it left without a wallet or a payer, the account ids with no account and the values that are no account id, the foreign key check, the integrity check and whether the second run wrote. notOurs lists the tables of Litestream, the backup service (their names start with _litestream_), that only the copy holds and whose definition the migration left as it was: they are not this build's, so they are not compared as schema. Their rows are still counted and their content still compared. Exits 1 when a count moved (meta's aside), an object differs, kept content differs, an account id has no account, a key dangles, the file is not intact or the second run wrote. Refuses the deployment's own database. Going back: a start that fails undoes the migration's one transaction; on a database of main at fd12acea (23 December 2026) that leaves the file as it was; an older database keeps every change the builds in between make before that transaction, so there going back is the copy taken before the deploy; once this build has started on the file, going back is the earlier build on the copy taken before the deploy, never on the migrated file, and what was written since the deploy is lost",
    )
    .action((copy: string) => {
      const cfg = operatorConfig();
      // Before anything is opened: the live database is never the one migrated here.
      if (isLiveDatabase(copy, cfg.dbPath)) throw new Error(LIVE_DATABASE_REFUSAL);
      // `openDatabase` would make an empty database where there is none, and rehearse on it.
      if (!existsSync(copy) || !statSync(copy).isFile())
        refuse(`there is no database file at ${copy}`);
      const db = openDatabase(copy);
      try {
        const report = rehearse(db);
        print(report);
        if (rehearsalFailed(report)) process.exitCode = 1;
      } finally {
        db.close();
      }
    });
}
