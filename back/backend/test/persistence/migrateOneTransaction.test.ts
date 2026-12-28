/**
 * ONE START, ONE TRANSACTION (`migrate`): the six rebuilds, the accounts' tables, the accounts'
 * backfill and the seven older tables brought to their definitions run in one IMMEDIATE
 * transaction, opened only when one of them has something to do. A start that fails in any of
 * them, or that finds in one of the seven a column, an index or a table rule its definition does
 * not have, leaves the schema and every row exactly as they were, and writes no ops line about a
 * change it undid; the next start makes the whole move, as a start that never failed does; a
 * start after it writes nothing.
 *
 * Over real databases of each earlier build's shape and of a database with history, seeded. Every
 * address is a placeholder.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { schemaDifferences } from "../../src/cli/dbRehearse";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  BOX_SHAPE,
  EARLIER_SHAPES,
  OLDER_TABLES,
  type SchemaShape,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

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
  "aligned_companies",
  "aligned_formation_parties",
  "aligned_formation_payments",
  "aligned_entities",
  "aligned_documents",
  "aligned_jobs",
  "aligned_world_usage",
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
      // The backfill's own insert fails. The backfill runs after the six rebuild steps and the
      // accounts' tables, and before the steps that bring the seven older tables to their
      // definitions.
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

/** The bytes of `shape` seeded, once a start has migrated it. */
function seededAndMigrated(shape: SchemaShape): Buffer {
  const seed = earlierShapeDb(shape);
  try {
    seedEarlierShape(seed);
    linesOf(() => migrate(seed));
    return seed.serialize();
  } finally {
    seed.close();
  }
}

/** The bytes of a fresh database: one this build's start made. */
function freshBytes(): Buffer {
  const fresh = openDatabase(":memory:");
  try {
    linesOf(() => migrate(fresh));
    return fresh.serialize();
  } finally {
    fresh.close();
  }
}

describe("a start with nothing to do", () => {
  test.each([
    ["the seeded shape at fd12acea, migrated", () => seededAndMigrated("fd12acea")],
    ["a fresh database", freshBytes],
    ["the seeded database with history, migrated", () => seededAndMigrated(BOX_SHAPE)],
  ] as const)(
    "takes no write lock on %s: it does not wait for another process's write",
    (_, bytesOf) => {
      const dir = mkdtempSync(join(tmpdir(), "migrate-one-"));
      try {
        const path = join(dir, "copy.db");
        writeFileSync(path, bytesOf());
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
    },
  );
});

describe("a start on the seeded database with history that holds what no definition has", () => {
  /** The seeded database with history, with `change` made to it by hand. */
  function changedByHand(change: (db: Database.Database) => void): Database.Database {
    const db = earlierShapeDb(BOX_SHAPE);
    try {
      seedEarlierShape(db);
      change(db);
    } catch (e) {
      db.close();
      throw e;
    }
    return db;
  }

  test("a column added to jobs by hand: the start stops, naming jobs and the column, and the schema and every row are as they were", () => {
    const db = changedByHand((d) => {
      d.exec("ALTER TABLE jobs ADD COLUMN note_by_hand TEXT");
      d.exec("UPDATE jobs SET note_by_hand = 'written by hand'");
    });
    try {
      const before = everything(db);
      const failed = linesOf(() => migrate(db));
      expect(String(failed.thrown)).toContain(
        "rebuildTable: the column note_by_hand of jobs has no place in the new definition and is not listed as dropped",
      );
      expect(db.inTransaction).toBe(false);
      expect(everything(db)).toEqual(before);
      expect(failed.lines.map((l) => l.opslog)).not.toContain("accounts_backfilled");
    } finally {
      db.close();
    }
  });

  test("an index made on entities by hand: the start stops, naming the index, and the schema and every row are as they were", () => {
    const db = changedByHand((d) => {
      d.exec("CREATE INDEX idx_entities_by_hand ON entities(name)");
    });
    try {
      const before = everything(db);
      const failed = linesOf(() => migrate(db));
      expect(String(failed.thrown)).toContain(
        "rebuildTable: the index idx_entities_by_hand stands on entities and is not in the spec; the rebuild would drop it",
      );
      expect(db.inTransaction).toBe(false);
      expect(everything(db)).toEqual(before);
      expect(failed.lines.map((l) => l.opslog)).not.toContain("accounts_backfilled");
    } finally {
      db.close();
    }
  });
});

describe("a start whose only work is one of the seven older tables", () => {
  test("makes it in the one transaction: a start that fails after the last step leaves the table as it was; the next start rebuilds it alone, every row kept", () => {
    const db = openDatabase(":memory:");
    const fresh = openDatabase(":memory:");
    try {
      linesOf(() => migrate(db));
      linesOf(() => migrate(fresh));
      // `world_usage` as the database with history stores it: `paid_attempts` after `updated_at`.
      const box = earlierShapeDb(BOX_SHAPE);
      let text: string;
      try {
        text = box
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'world_usage'")
          .pluck()
          .get() as string;
      } finally {
        box.close();
      }
      db.exec(`DROP TABLE world_usage; ${text};`);
      const write = db.prepare(
        "INSERT INTO world_usage (human_id, resource, used, paid_attempts, updated_at) VALUES (?, ?, ?, ?, ?)",
      );
      write.run("human-1", "resource-1", 3, 1, NOW - 1000);
      write.run("human-1", "resource-2", 0, 0, NOW - 500);
      write.run("human-2", "resource-1", 7, 2, NOW);
      db.exec("DELETE FROM world_usage WHERE resource = 'resource-2'");
      write.run("human-3", "resource-3", 1, 0, NOW);
      const rows = () =>
        db
          .prepare(
            "SELECT rowid, human_id, resource, used, paid_attempts, updated_at FROM world_usage ORDER BY rowid",
          )
          .all();
      const rowsBefore = rows();
      const before = everything(db);
      expect(schemaDifferences(db, fresh)).toEqual([
        { type: "table", name: "world_usage", in: "both" },
      ]);

      const failed = linesOf(() => migrate(db, failAfter("aligned_world_usage")));
      expect(String(failed.thrown)).toContain("injected after aligned_world_usage");
      expect(db.inTransaction).toBe(false);
      expect(everything(db)).toEqual(before);

      let rebuilt: string[] = [];
      const recovered = linesOf(() => {
        rebuilt = migrate(db).rebuilt;
      });
      expect(recovered.thrown).toBeUndefined();
      expect(rebuilt).toEqual(["world_usage"]);
      expect(rows()).toEqual(rowsBefore);
      expect(schemaDifferences(db, fresh)).toEqual([]);
    } finally {
      db.close();
      fresh.close();
    }
  });
});

describe("the ops line of a start that rebuilds tables", () => {
  /** What one start rebuilds on the seeded database with history, in its order: the five tables it
   *  rebuilds on a database of fd12acea, then the seven older tables. */
  const REBUILT_ON_THE_BOX = [
    "legal_bodies",
    "agreement_adoptions",
    "charter_grant_changes",
    "tenant_first_seen",
    "pot_declarations",
    ...OLDER_TABLES,
  ];
  /** The `tables_rebuilt` lines among `lines`. */
  const tablesRebuilt = (lines: Record<string, unknown>[]) =>
    lines.filter((l) => l.opslog === "tables_rebuilt");
  /** The one line a start that rebuilt `tables` writes about them. */
  const lineOf = (tables: string[]) => ({
    opslog: "tables_rebuilt",
    at: new Date(NOW).toISOString(),
    tables,
  });

  /** The seeded database with history, in memory. */
  function seededBox(): Database.Database {
    const db = earlierShapeDb(BOX_SHAPE);
    try {
      seedEarlierShape(db);
    } catch (e) {
      db.close();
      throw e;
    }
    return db;
  }

  test("one start on the seeded database with history writes exactly one tables_rebuilt line, naming the twelve tables in the order it rebuilt them; a second start writes none", () => {
    const db = seededBox();
    try {
      let rebuilt: string[] = [];
      const start = linesOf(() => {
        rebuilt = migrate(db).rebuilt;
      });
      expect(start.thrown).toBeUndefined();
      expect(rebuilt).toEqual(REBUILT_ON_THE_BOX);
      expect(tablesRebuilt(start.lines)).toEqual([lineOf(REBUILT_ON_THE_BOX)]);

      const again = linesOf(() => {
        rebuilt = migrate(db).rebuilt;
      });
      expect(again.thrown).toBeUndefined();
      expect(rebuilt).toEqual([]);
      expect(tablesRebuilt(again.lines)).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("a start on a fresh database rebuilds nothing and writes no tables_rebuilt line", () => {
    const db = openDatabase(":memory:");
    try {
      let rebuilt: string[] = ["not read"];
      const start = linesOf(() => {
        rebuilt = migrate(db).rebuilt;
      });
      expect(start.thrown).toBeUndefined();
      expect(rebuilt).toEqual([]);
      expect(tablesRebuilt(start.lines)).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("a start that fails after the step aligned_jobs, its rebuilds undone, writes no tables_rebuilt line; the next start names the twelve", () => {
    const db = seededBox();
    try {
      const failed = linesOf(() => migrate(db, failAfter("aligned_jobs")));
      expect(String(failed.thrown)).toContain("injected after aligned_jobs");
      expect(db.inTransaction).toBe(false);
      expect(tablesRebuilt(failed.lines)).toEqual([]);

      const recovered = linesOf(() => migrate(db));
      expect(recovered.thrown).toBeUndefined();
      expect(tablesRebuilt(recovered.lines)).toEqual([lineOf(REBUILT_ON_THE_BOX)]);
    } finally {
      db.close();
    }
  });
});
