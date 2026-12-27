/**
 * ONE START, ONE TRANSACTION (`migrate`): the six rebuilds, the accounts' tables and the accounts'
 * backfill run in one IMMEDIATE transaction, opened only when one of them has something to do.
 * A start that fails in any of them leaves the schema and every row exactly as they were, and
 * writes no ops line about a change it undid; the next start makes the whole move, as a start
 * that never failed does; a start after it writes nothing.
 *
 * Over real databases of each earlier build's shape, seeded. Every address is a placeholder.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import { EARLIER_SHAPES, earlierShapeDb, seedEarlierShape } from "../helpers/earlierShapeDb";

/** The steps of the one transaction, in their order, as `migrate` names them to its seam. */
const STEPS = [
  "legal_bodies",
  "agreement_adoptions",
  "charter_grant_changes",
  "tenant_first_seen",
  "pot_declarations",
  "grant_presence_checks",
  "accounts",
  "accounts_backfill",
] as const;

/** The clock of every run here, so two runs of one shape write the same times. */
const NOW = 1_798_000_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The ops lines `fn` wrote, parsed; what it threw, if it threw. */
function linesOf(fn: () => void): { lines: Record<string, unknown>[]; thrown: unknown } {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  const lines = log.mock.calls
    .map((c) => String(c[0]))
    .filter((l) => l.startsWith('{"opslog"'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  log.mockRestore();
  return { lines, thrown };
}

/** Every schema object, in the order SQLite keeps them, and every row of every table, with its
 *  rowid where the table has one. */
function everything(db: Database.Database): Record<string, unknown> {
  const tables = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string; sql: string }[];
  const out: Record<string, unknown> = {
    schema: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid").all(),
  };
  for (const { name, sql } of tables) {
    const columns = (db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).map(
      (c) => `quote("${c.name}")`,
    );
    const rowid = /WITHOUT ROWID\s*$/i.test(sql.trim()) ? [] : ["rowid"];
    out[name] = (
      db
        .prepare(`SELECT ${[...rowid, ...columns].join(" || ',' || ")} FROM "${name}"`)
        .pluck()
        .all() as string[]
    ).sort();
  }
  return out;
}

const failAfter = (step: string) => ({
  afterStep: (at: string) => {
    if (at === step) throw new Error(`injected after ${step}`);
  },
});

/** A copy of a serialized database, opened as `openDatabase` opens one: foreign keys on. */
function copyOf(bytes: Buffer): Database.Database {
  const db = new Database(bytes);
  db.pragma("foreign_keys = ON");
  return db;
}

describe.each(EARLIER_SHAPES)("on the shape at %s, seeded", (shape) => {
  /** The shape seeded once (a column SQLite fills with its own clock is the same in each copy). */
  let seeded: Buffer;
  /** The seeded shape migrated once, never failed: what every recovered start must equal. */
  let reference: Record<string, unknown>;
  beforeEach(() => {
    const seed = earlierShapeDb(shape);
    try {
      seedEarlierShape(seed);
      seeded = seed.serialize();
    } finally {
      seed.close();
    }
    const db = copyOf(seeded);
    try {
      linesOf(() => migrate(db));
      reference = everything(db);
    } finally {
      db.close();
    }
  });

  test.each(STEPS)(
    "a start that fails after the step %s leaves the schema and every row as they were; the next start makes the whole move; a start after it writes nothing",
    (step) => {
      const db = copyOf(seeded);
      try {
        const before = everything(db);

        const failed = linesOf(() => migrate(db, failAfter(step)));
        expect(String(failed.thrown)).toContain(`injected after ${step}`);
        expect(db.inTransaction).toBe(false);
        expect(everything(db)).toEqual(before);
        // No line tells of a change the failed start undid.
        expect(failed.lines.map((l) => l.opslog)).not.toContain("accounts_backfilled");
        expect(failed.lines.map((l) => l.opslog)).not.toContain(
          "legal_body_schema_triggers_restored",
        );

        const recovered = linesOf(() => migrate(db));
        expect(recovered.thrown).toBeUndefined();
        expect(everything(db)).toEqual(reference);
        expect(db.pragma("foreign_key_check")).toEqual([]);

        const changes = db.prepare("SELECT total_changes()").pluck();
        const n = changes.get();
        const again = linesOf(() => migrate(db));
        expect(again.thrown).toBeUndefined();
        expect(again.lines).toEqual([]);
        expect(changes.get()).toBe(n);
        expect(everything(db)).toEqual(reference);
      } finally {
        db.close();
      }
    },
  );

  test("a failure inside a step, not between two, is undone the same way: the rebuilds before it with it", () => {
    const db = copyOf(seeded);
    try {
      const before = everything(db);
      // The backfill's own insert fails: the last step, after every rebuild.
      const prepare = db.prepare.bind(db);
      vi.spyOn(db, "prepare").mockImplementation(((source: string) => {
        if (/^\s*INSERT INTO accounts \(account_id, origin, created_at\)/.test(source))
          throw new Error("injected in the backfill");
        return prepare(source);
      }) as typeof db.prepare);
      const failed = linesOf(() => migrate(db));
      vi.restoreAllMocks();
      expect(String(failed.thrown)).toContain("injected in the backfill");
      expect(everything(db)).toEqual(before);
      expect(linesOf(() => migrate(db)).thrown).toBeUndefined();
      expect(everything(db)).toEqual(reference);
    } finally {
      db.close();
    }
  });
});

describe("a start with nothing to do", () => {
  test("takes no write lock: it does not wait for another process's write", () => {
    const dir = mkdtempSync(join(tmpdir(), "migrate-one-"));
    try {
      const path = join(dir, "copy.db");
      const seed = earlierShapeDb("fd12acea");
      try {
        seedEarlierShape(seed);
        linesOf(() => migrate(seed));
        writeFileSync(path, seed.serialize());
      } finally {
        seed.close();
      }
      const first = openDatabase(path);
      const second = openDatabase(path);
      try {
        second.pragma("busy_timeout = 0");
        first.exec("BEGIN IMMEDIATE");
        try {
          expect(() => second.exec("BEGIN IMMEDIATE")).toThrow(/database is locked/);
          const { thrown } = linesOf(() => migrate(second));
          expect(thrown).toBeUndefined();
          expect(second.inTransaction).toBe(false);
        } finally {
          first.exec("COMMIT");
        }
      } finally {
        first.close();
        second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
