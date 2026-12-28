/**
 * The databases of three earlier builds and of a database with history (`earlierShapeDb`) and the
 * rows of every kind each could hold (`seedEarlierShape`).
 *
 * A shape's database holds what its file holds: every `sql` of `sqlite_master` in rowid order and
 * every `meta` row, written back the way `scripts/dump-schema.mts` writes them, give the file byte
 * for byte. The seed commits on every shape with no foreign key left dangling, and each account and
 * wallet appears where the list puts it and nowhere else.
 */
import type Database from "better-sqlite3";
import { afterEach, describe, expect, test } from "vitest";
import {
  EARLIER_SHAPES,
  type EarlierShape,
  OLDER_TABLES,
  type SeededShape,
  earlierShapeDb,
  earlierShapeSql,
  seedEarlierShape,
} from "./earlierShapeDb";

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});
function shapeDb(shape: EarlierShape): Database.Database {
  const db = earlierShapeDb(shape);
  open.push(db);
  return db;
}

/** A value as `dump-schema.mts` writes it. */
function literal(value: unknown): string {
  if (value === null) return "NULL";
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`no literal for ${typeof value}`);
}

/** The database written back in the file's own form. */
function dumpOf(db: Database.Database): string {
  const lines = (
    db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all() as {
      sql: string;
    }[]
  ).map((r) => `${r.sql};`);
  for (const row of db.prepare("SELECT key, value FROM meta ORDER BY rowid").all() as {
    key: string;
    value: string;
  }[])
    lines.push(
      `INSERT INTO meta ("key", "value") VALUES (${literal(row.key)}, ${literal(row.value)});`,
    );
  return `${lines.join("\n")}\n`;
}

/** Every table and column whose value, in lower case, is `value`, with its count of rows. */
function whereFound(db: Database.Database, value: string): Record<string, number> {
  const found: Record<string, number> = {};
  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
  ).map((t) => t.name);
  for (const table of tables)
    for (const { name } of db.prepare(`PRAGMA table_info("${table}")`).all() as {
      name: string;
    }[]) {
      const { n } = db
        .prepare(
          `SELECT count(*) AS n FROM "${table}" WHERE typeof("${name}") = 'text' AND lower("${name}") = ?`,
        )
        .get(value.toLowerCase()) as { n: number };
      if (n > 0) found[`${table}.${name}`] = n;
    }
  return found;
}

describe.each(EARLIER_SHAPES)("the shape at %s", (shape) => {
  test("holds exactly the file's sqlite_master rows and meta rows, and no dangling key", () => {
    const db = shapeDb(shape);
    expect(dumpOf(db)).toBe(earlierShapeSql(shape));
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  test("the seed commits, with no dangling key and an intact file", () => {
    const db = shapeDb(shape);
    const seeded = seedEarlierShape(db);
    expect(db.inTransaction).toBe(false);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    for (const [table, n] of Object.entries(seeded.rows)) {
      const { count } = db.prepare(`SELECT count(*) AS count FROM "${table}"`).get() as {
        count: number;
      };
      expect(count, table).toBe(n);
    }
    expect(Object.keys(seeded.older)).toEqual([...OLDER_TABLES]);
  });

  test("each account and wallet is where the list puts it, and nowhere else", () => {
    const db = shapeDb(shape);
    const s: SeededShape = seedEarlierShape(db);
    const states = Object.fromEntries(
      (
        db.prepare("SELECT legal_body_id, binding_state FROM legal_bodies").all() as {
          legal_body_id: string;
          binding_state: string;
        }[]
      ).map((r) => [r.legal_body_id, r.binding_state]),
    );
    expect(states).toEqual({
      [s.legalBodies.draft]: "draft",
      [s.legalBodies.linked]: "linked",
      [s.legalBodies.abandoned]: "abandoned",
    });

    expect(whereFound(db, s.accounts.B.session)).toEqual({ "tenant_first_seen.address": 1 });
    expect(whereFound(db, s.accounts.C.session)).toEqual({
      "api_keys.owner_tenant": 1,
      "passkeys.owner_tenant": 1,
      "link_codes.owner_tenant": 1,
    });
    expect(whereFound(db, s.wallets.F.session)).toEqual({ "access_list.address": 1 });
    const e = whereFound(db, s.wallets.E.session);
    if (shape === "c51924dd") {
      expect(e).toEqual({});
      expect(s.worldNullifiers.E).toBeNull();
    } else
      expect(e).toEqual({
        "guardian_verifications.tenant_id": 1,
        "world_id_exceptions.address": 1,
        "world_id_exception_changes.address": 1,
      });
    expect(s.presenceCheck === null).toBe(shape !== "6470356c");
    expect(s.omitted.length).toBe(
      { fd12acea: 1, c51924dd: 2, "6470356c": 0, "fd12acea-box": 1 }[shape],
    );

    // A, in the spelling each table keeps: checksummed, or lower case.
    const spellings = (
      db
        .prepare(
          `SELECT tenant_id AS v FROM companies UNION ALL SELECT tenant_id FROM legal_bodies
           UNION ALL SELECT tenant_id FROM guardian_emails UNION ALL SELECT tenant_id FROM screenings
           UNION ALL SELECT owner_tenant FROM api_keys WHERE id = ?`,
        )
        .all(s.apiKeys.A.id) as { v: string }[]
    ).map((r) => r.v);
    expect(new Set(spellings)).toEqual(new Set([s.accounts.A.session, s.accounts.A.lower]));
    expect(s.accounts.A.session).toBe("0x00000000000000000000000000000000000000A1");
  });
});
