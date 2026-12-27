/**
 * The schema one build's `migrate` makes, written to a file: run from `back/backend`, it opens an
 * in-memory database with foreign keys on, runs `migrate`, and writes to the path given as its
 * one argument every `sql` of `sqlite_master` that is not null, in `rowid` order, each ended by
 * `;`, then one `INSERT INTO meta` per row of `meta`. Definitions only: `migrate` writes no row
 * outside `meta`, and the file holds no data and no secret.
 *
 *   ./node_modules/.bin/tsx scripts/dump-schema.mts test/fixtures/schema/at-<commit>.sql
 *
 * It imports nothing but `migrate`, so the same file runs on the source of an earlier build
 * (`test/fixtures/schema/` holds those snapshots; `test/helpers/earlierShapeDb.ts` reads them).
 */
import { writeFileSync } from "node:fs";
import Database from "better-sqlite3";
import { migrate } from "../src/persistence/db";

/** A value as an SQL literal that gives back the same value and the same storage class. */
function literal(value: unknown): string {
  if (value === null) return "NULL";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`dump-schema: ${value} has no SQL literal`);
    // A REAL: its text as JavaScript writes it reads back as a REAL when it holds a point or an
    // exponent, and needs one added when it does not.
    const text = String(value);
    return /[.eE]/.test(text) ? text : `${text}.0`;
  }
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  if (Buffer.isBuffer(value)) return `X'${value.toString("hex")}'`;
  throw new Error(`dump-schema: a ${typeof value} has no SQL literal`);
}

const target = process.argv[2];
if (target === undefined || process.argv.length !== 3)
  throw new Error("usage: tsx scripts/dump-schema.mts <file>");

const db = new Database(":memory:");
db.pragma("foreign_keys = ON");
// `migrate` runs as the API runs it, its integers read as numbers.
migrate(db);

const lines: string[] = [];
for (const row of db
  .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid")
  .all() as { sql: string }[])
  lines.push(`${row.sql};`);

const columns = (db.prepare("PRAGMA table_info(meta)").all() as { name: string }[]).map(
  (c) => c.name,
);
const names = columns.map((c) => `"${c.replaceAll('"', '""')}"`).join(", ");
// The rows of `meta` only are read with their integers as bigints, so an INTEGER is written as one
// and a REAL is told apart by its own literal (`1.0`), whatever its value.
for (const row of db
  .prepare(`SELECT ${names} FROM meta ORDER BY rowid`)
  .safeIntegers(true)
  .raw()
  .all() as unknown[][])
  lines.push(`INSERT INTO meta (${names}) VALUES (${row.map(literal).join(", ")});`);

db.close();
writeFileSync(target, `${lines.join("\n")}\n`);
