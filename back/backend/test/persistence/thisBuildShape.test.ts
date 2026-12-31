/**
 * THE SCHEMA OF THIS BUILD, KEPT AS A FIXTURE (`test/fixtures/schema/at-part-1a.sql`, opened as
 * `THIS_BUILD_SHAPE`): what `scripts/dump-schema.mts` wrote for this build's `migrate`. A later
 * build tests its migration from this shape as this build tests its own from the shapes before it.
 *
 * Schema only: the seed writes rows of the shapes before this build. Three things are pinned: the
 * fixture opens to the schema of a fresh database (compared as the earlier-shape tests compare
 * one), a `migrate` on it writes nothing, and the file is this build's (a fresh dump by the
 * script reads the same, but for the times `meta` keeps).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { migrate, normalizeSchemaSql, openDatabase } from "../../src/persistence/db";
import { THIS_BUILD_SHAPE, earlierShapeDb, earlierShapeSql } from "../helpers/earlierShapeDb";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every row of `sqlite_master`: type, name, table, and the text normalised (a trigger's exact),
 *  as `schemaRebuilds.test.ts` 3.1 reads a schema. */
function schemaOf(db: Database.Database): unknown[] {
  return (
    db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all() as {
      type: string;
      name: string;
      tbl_name: string;
      sql: string | null;
    }[]
  ).map((o) => ({
    type: o.type,
    name: o.name,
    table: o.tbl_name,
    sql: o.sql === null || o.type === "trigger" ? o.sql : normalizeSchemaSql(o.sql),
  }));
}

/** The rows written on the connection, and the schema's version. */
const writesOf = (db: Database.Database): [number, number] => [
  Number(db.prepare("SELECT total_changes()").pluck().get()),
  Number(db.pragma("schema_version", { simple: true })),
];

test("the fixture of this build opens to the schema of a fresh database", () => {
  const fresh = openDatabase(":memory:");
  const shape = earlierShapeDb(THIS_BUILD_SHAPE);
  try {
    migrate(fresh);
    expect(schemaOf(shape)).toEqual(schemaOf(fresh));
  } finally {
    fresh.close();
    shape.close();
  }
});

test("a migrate on the fixture of this build writes nothing: no row, no change of schema, no ops line", () => {
  const db = earlierShapeDb(THIS_BUILD_SHAPE);
  try {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const before = writesOf(db);

    const report = migrate(db);

    expect(writesOf(db)).toEqual(before);
    expect(report).toEqual({ accountsBackfill: undefined, rebuilt: [] });
    expect(lines).toEqual([]);
  } finally {
    db.close();
  }
});

// Until this build has started on a deployment, a change to its schema text rewrites the fixture
// with the script. From the first start on any deployment, the file is frozen: never dump it again.
// Add `part-1a` to EARLIER_SHAPES with a seed, delete this test, and write the migration.
test("the fixture is this build's: the script's dump of a fresh migrate reads the same, line for line, but for the times meta keeps", () => {
  const dir = mkdtempSync(join(tmpdir(), "dump-schema-"));
  try {
    const out = join(dir, "dumped.sql");
    const backend = fileURLToPath(new URL("../../", import.meta.url));
    execFileSync(
      join(backend, "node_modules", ".bin", "tsx"),
      [join(backend, "scripts", "dump-schema.mts"), out],
      { cwd: backend, stdio: ["ignore", "ignore", "pipe"] },
    );
    const dumped = readFileSync(out, "utf8").split("\n");
    const kept = earlierShapeSql(THIS_BUILD_SHAPE).split("\n");
    expect(dumped).toHaveLength(kept.length);
    // A row of `meta` whose value is a time in milliseconds holds the moment of its run: the two
    // rows name the same key, and each holds a time.
    const timeRow = /^INSERT INTO meta \("key", "value"\) VALUES \('([a-z0-9_]+)', '\d{13}'\);$/;
    dumped.forEach((line, i) => {
      const other = kept[i] as string;
      if (line === other) return;
      const a = timeRow.exec(line);
      const b = timeRow.exec(other);
      expect(a !== null && b !== null && a[1] === b[1], `line ${i + 1}: ${line} / ${other}`).toBe(
        true,
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
