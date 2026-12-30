/**
 * `rebuildTable`: a table that other tables point at, and that carries triggers, is rebuilt in
 * place. Its rows are copied aside, the table is dropped and created again under its own name,
 * the rows come back with their rowids, then its indexes, then its triggers. Then it checks: the
 * same number of rows, every kept value the one from before (`compareKeptValues`), no dangling
 * foreign key, and every object of the definition read back as `definedFor` gives it. A failed
 * check throws from inside the caller's transaction, so nothing stays. `storedAs` compares a stored
 * table with a definition the same way.
 *
 * Every test runs on the schema of `6470356c` (`earlierShapeDb`), with the rows `seedEarlierShape`
 * writes there: a draft, a linked and an abandoned legal body, and the eleven kinds of rows that
 * point at a legal body.
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  type RowPairing,
  type TableRebuildSpec,
  compareKeptValues,
  definedFor,
  rebuildTable,
  storedAs,
} from "../../src/persistence/tableRebuild";
import {
  EARLIER_SHAPES,
  type SeededShape,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

/** The eleven tables whose rows point at a legal body. */
const CHILDREN = [
  "statement_log",
  "legal_body_events",
  "agreement_adoptions",
  "charter_grants",
  "charter_publications",
  "charter_grant_changes",
  "statement_reads",
  "treasury_declarations",
  "pot_declarations",
  "grant_notice_links",
  "grant_presence_checks",
] as const;

let db: Database.Database;
let seeded: SeededShape;
beforeEach(() => {
  db = earlierShapeDb("6470356c");
  seeded = seedEarlierShape(db);
});
afterEach(() => db.close());

interface Stored {
  name: string;
  type: string;
  sql: string;
}

/** What the database stores for `table`: the table, its indexes and the triggers on it. */
function storedObjects(table: string): Stored[] {
  return db
    .prepare(
      `SELECT name, type, sql FROM sqlite_master
        WHERE tbl_name = ? COLLATE NOCASE AND sql IS NOT NULL ORDER BY type, name`,
    )
    .all(table) as Stored[];
}

/** The table's definition as the database stores it, as a spec. */
function ownSpec(table: string): TableRebuildSpec {
  const objects = storedObjects(table);
  const of = (type: string) => objects.filter((o) => o.type === type).map((o) => o.sql);
  const [createTable] = of("table");
  if (createTable === undefined) throw new Error(`no table ${table}`);
  return { table, createTable, indexes: of("index"), triggers: of("trigger") };
}

/** The definition written as one DDL text, as a schema constant would hold it. */
const ddlOf = (spec: TableRebuildSpec) =>
  [spec.createTable, ...spec.indexes, ...spec.triggers].map((s) => `${s};`).join("\n");

/** Every row of a table, its rowid first where it has one, in rowid or primary-key order. */
function rowsOf(table: string): unknown[] {
  const withoutRowid = (
    db
      .prepare("SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?")
      .get(table) as {
      wr: number;
    }
  ).wr;
  return db
    .prepare(
      withoutRowid ? `SELECT * FROM "${table}"` : `SELECT rowid, * FROM "${table}" ORDER BY rowid`,
    )
    .all();
}

/** The storage class of every column of every row, in rowid or primary-key order. */
function storageClassesOf(table: string): unknown[] {
  const cols = (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map(
    (c) => `typeof("${c.name}")`,
  );
  return db
    .prepare(`SELECT ${cols.join(", ")} FROM "${table}"`)
    .raw()
    .all();
}

const everyTable = () =>
  Object.fromEntries(["legal_bodies", ...CHILDREN].map((t) => [t, rowsOf(t)]));

const rebuildInTransaction = (spec: TableRebuildSpec) =>
  db.transaction(() => rebuildTable(db, spec)).immediate();

describe("rebuildTable", () => {
  test("1.1 the rows go back under the table's own name, and every row that points at them stays", () => {
    for (const child of CHILDREN) expect(rowsOf(child).length, child).toBeGreaterThan(0);
    const before = everyTable();

    const result = rebuildInTransaction(ownSpec("legal_bodies"));

    expect(result).toEqual({ rows: 3 });
    expect(db.inTransaction).toBe(false);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(everyTable()).toEqual(before);
    // No copy is left behind.
    expect(db.prepare("SELECT name FROM temp.sqlite_master WHERE type = 'table'").all()).toEqual(
      [],
    );
  });

  test("1.2 the triggers come back only after the copy", () => {
    rebuildInTransaction(ownSpec("legal_bodies"));

    const states = db
      .prepare("SELECT legal_body_id, binding_state FROM legal_bodies ORDER BY rowid")
      .all();
    expect(states).toEqual([
      { legal_body_id: seeded.legalBodies.draft, binding_state: "draft" },
      { legal_body_id: seeded.legalBodies.linked, binding_state: "linked" },
      { legal_body_id: seeded.legalBodies.abandoned, binding_state: "abandoned" },
    ]);
    expect(() =>
      db
        .prepare(
          `INSERT INTO legal_bodies (legal_body_id, public_id, tenant_id, company_id, chain_id,
             factory, guardian, amendment_delay, binding_state)
           SELECT ?, ?, tenant_id, company_id, chain_id, factory, guardian, amendment_delay, 'linked'
             FROM legal_bodies WHERE legal_body_id = ?`,
        )
        .run(`lb_${"9".repeat(36)}`, "9".repeat(36), seeded.legalBodies.linked),
    ).toThrow("legal_bodies: rows are born draft and never replaced");
  });

  test("1.3 rowids are kept", () => {
    const rowids = () =>
      db.prepare("SELECT rowid, legal_body_id FROM legal_bodies ORDER BY rowid").all();
    const before = rowids();
    expect(before).toHaveLength(3);

    rebuildInTransaction(ownSpec("legal_bodies"));

    expect(rowids()).toEqual(before);
  });

  test("1.4 a table without rowid keeps its rows in order", () => {
    const before = db.prepare("SELECT * FROM pot_declarations").all();
    expect(before.map((r) => (r as { act: string }).act)).toEqual([
      "declared",
      "removed",
      "declared",
    ]);

    expect(rebuildInTransaction(ownSpec("pot_declarations"))).toEqual({ rows: 3 });

    expect(db.prepare("SELECT * FROM pot_declarations").all()).toEqual(before);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  test("1.5 a failed check undoes everything", () => {
    const own = ownSpec("legal_bodies");
    const stricter: TableRebuildSpec = {
      ...own,
      createTable: own.createTable.replace(
        /\)\s*$/,
        ",\n    CHECK (binding_state != 'abandoned')\n  )",
      ),
    };
    expect(stricter.createTable).not.toBe(own.createTable);
    const objects = storedObjects("legal_bodies");
    const before = everyTable();

    expect(() => rebuildInTransaction(stricter)).toThrow(
      "CHECK constraint failed: binding_state != 'abandoned'",
    );

    expect(db.inTransaction).toBe(false);
    expect(storedObjects("legal_bodies")).toEqual(objects);
    expect(everyTable()).toEqual(before);
    expect(db.prepare("SELECT name FROM temp.sqlite_master").all()).toEqual([]);
  });

  describe("1.6 fill", () => {
    test("a new NOT NULL column takes the value of its expression over the old row", () => {
      const own = ownSpec("pot_declarations");
      const anchor = "    PRIMARY KEY (legal_body_id, declared_at)";
      expect(own.createTable).toContain(anchor);
      const before = db.prepare("SELECT * FROM pot_declarations").all();

      rebuildInTransaction({
        ...own,
        createTable: own.createTable.replace(anchor, `    guardian TEXT NOT NULL,\n${anchor}`),
        fill: {
          guardian: "(SELECT guardian FROM legal_bodies b WHERE b.legal_body_id = o.legal_body_id)",
        },
      });

      const after = db.prepare("SELECT * FROM pot_declarations").all() as Record<string, unknown>[];
      expect(after).toEqual(
        (before as Record<string, unknown>[]).map((r) => ({
          ...r,
          guardian: seeded.accounts.A.session,
        })),
      );
    });

    test("a renamed column takes the old column's values", () => {
      const own = ownSpec("pot_declarations");
      expect(own.createTable).toContain("salt_nonce");
      const before = db
        .prepare("SELECT legal_body_id, declared_at, salt_nonce FROM pot_declarations")
        .all() as { legal_body_id: string; declared_at: number; salt_nonce: string | null }[];
      expect(before.filter((r) => r.salt_nonce !== null)).toHaveLength(2);

      rebuildInTransaction({
        ...own,
        createTable: own.createTable.replaceAll("salt_nonce", "pot_salt_nonce"),
        fill: { pot_salt_nonce: "o.salt_nonce" },
        // The old name has no place in the new definition: left behind on purpose (1.13).
        dropColumns: ["salt_nonce"],
      });

      const columns = (
        db.prepare("PRAGMA table_info(pot_declarations)").all() as {
          name: string;
        }[]
      ).map((c) => c.name);
      expect(columns).toContain("pot_salt_nonce");
      expect(columns).not.toContain("salt_nonce");
      expect(
        db
          .prepare(
            "SELECT legal_body_id, declared_at, pot_salt_nonce AS salt_nonce FROM pot_declarations",
          )
          .all(),
      ).toEqual(before);
    });
  });

  test("1.7 outside a transaction it throws and changes nothing", () => {
    const objects = storedObjects("legal_bodies");
    const before = everyTable();

    expect(() => rebuildTable(db, ownSpec("legal_bodies"))).toThrow(
      "rebuildTable: call it inside the migration's transaction",
    );

    expect(storedObjects("legal_bodies")).toEqual(objects);
    expect(everyTable()).toEqual(before);
  });

  test("1.7 a table not stored under that exact name is refused, and nothing changes", () => {
    const objects = storedObjects("legal_bodies");
    const before = everyTable();

    expect(() =>
      rebuildInTransaction({ ...ownSpec("legal_bodies"), table: "Legal_Bodies" }),
    ).toThrow("rebuildTable: no table Legal_Bodies");

    expect(storedObjects("legal_bodies")).toEqual(objects);
    expect(everyTable()).toEqual(before);
  });

  test("1.8 storage classes are kept", () => {
    for (const table of ["legal_bodies", "pot_declarations", "legal_body_events"]) {
      const before = storageClassesOf(table);
      expect(before.length, table).toBeGreaterThan(0);

      rebuildInTransaction(ownSpec(table));

      expect(storageClassesOf(table), table).toEqual(before);
    }
  });

  test("an AUTOINCREMENT table keeps its sequence, so no id is given out twice", () => {
    const sequence = () =>
      db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'legal_body_events'").pluck().get();
    // The sequence stands above the last row, as after a row that was rolled back.
    db.prepare("UPDATE sqlite_sequence SET seq = seq + 5 WHERE name = 'legal_body_events'").run();
    const before = sequence();

    rebuildInTransaction(ownSpec("legal_body_events"));

    expect(sequence()).toBe(before);
  });

  test("1.15 on a connection that reads its integers as bigints, a table is rebuilt the same: its rowids kept, a key of two columns in its order, its row count checked", () => {
    db.exec(`
      CREATE TABLE rebuild_probe (k TEXT NOT NULL, v INTEGER);
      CREATE TABLE rebuild_probe_pairs (a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY (a, b))
        WITHOUT ROWID;
    `);
    const add = db.prepare("INSERT INTO rebuild_probe (k, v) VALUES (?, ?)");
    for (const [k, v] of [
      ["one", 1],
      ["two", 2],
      ["three", 3],
      ["four", 4],
      ["five", 5],
    ] as const)
      add.run(k, v);
    // Gaps in the rowids, which a rebuild that lost them would close.
    db.exec("DELETE FROM rebuild_probe WHERE k IN ('two', 'four')");
    db.exec(
      "INSERT INTO rebuild_probe_pairs (a, b) VALUES ('b', 'y'), ('a', 'z'), ('a', 'x'), ('b', 'w')",
    );
    const probe = () =>
      db.prepare("SELECT rowid, k, v FROM rebuild_probe ORDER BY rowid").raw().all() as unknown[][];
    const pairs = () => db.prepare("SELECT a, b FROM rebuild_probe_pairs").raw().all();
    const before = { probe: probe(), pairs: pairs() };
    expect(before.probe.map((r) => r[0])).toEqual([1, 3, 5]);

    db.defaultSafeIntegers(true);
    try {
      expect(rebuildInTransaction(ownSpec("rebuild_probe"))).toEqual({ rows: 3 });
      expect(rebuildInTransaction(ownSpec("rebuild_probe_pairs"))).toEqual({ rows: 4 });
    } finally {
      db.defaultSafeIntegers(false);
    }

    expect(probe()).toEqual(before.probe);
    expect(pairs()).toEqual(before.pairs);
    expect(storedAs(db, ddlOf(ownSpec("rebuild_probe")), "rebuild_probe")).toBe(true);
  });

  test("1.9 storedAs is true after a rebuild from the same definition, false when one CHECK differs", () => {
    const own = ownSpec("legal_bodies");
    rebuildInTransaction(own);

    expect(storedAs(db, ddlOf(own), "legal_bodies")).toBe(true);
    const other = ddlOf(own).replace(
      "amendment_delay BETWEEN 172800 AND 2592000",
      "amendment_delay BETWEEN 172800 AND 2592001",
    );
    expect(other).not.toBe(ddlOf(own));
    expect(storedAs(db, other, "legal_bodies")).toBe(false);
  });

  test("1.11 a trigger that stands on the table and is not in the spec refuses the rebuild, and nothing changes", () => {
    // DROP TABLE drops every trigger on the table, and the read-back compares only what the spec
    // names: a trigger left out of the spec would be gone without a word.
    const own = ownSpec("legal_bodies");
    const left = own.triggers.find((t) => t.includes("trg_legal_bodies_no_delete"));
    expect(left).toBeDefined();
    const objects = storedObjects("legal_bodies");
    const before = everyTable();

    expect(() =>
      rebuildInTransaction({ ...own, triggers: own.triggers.filter((t) => t !== left) }),
    ).toThrow(
      "rebuildTable: the trigger trg_legal_bodies_no_delete stands on legal_bodies and is not in the spec; the rebuild would drop it",
    );

    expect(db.inTransaction).toBe(false);
    expect(storedObjects("legal_bodies")).toEqual(objects);
    expect(everyTable()).toEqual(before);
    expect(db.prepare("SELECT name FROM temp.sqlite_master").all()).toEqual([]);
  });

  describe("1.12 the key check reads the rows of the table and the rows that point at it", () => {
    /** One row put in with the keys off, as an old database may hold it. */
    const putInDangling = (sql: string, ...values: unknown[]) => {
      db.pragma("foreign_keys = OFF");
      db.prepare(sql).run(...values);
      db.pragma("foreign_keys = ON");
    };

    test("a row elsewhere that points at nothing does not stop the rebuild", () => {
      putInDangling(
        "INSERT INTO events (idempotency_key, step, status) VALUES ('no-such-entity', 'x', 'y')",
      );
      expect(db.pragma("foreign_key_check")).toEqual([
        expect.objectContaining({ table: "events", parent: "entities" }),
      ]);
      const before = everyTable();

      expect(rebuildInTransaction(ownSpec("legal_bodies"))).toEqual({ rows: 3 });

      expect(everyTable()).toEqual(before);
      expect(db.pragma("foreign_key_check")).toEqual([
        expect.objectContaining({ table: "events", parent: "entities" }),
      ]);
    });

    test("a row that already points at the table and finds nothing there stops it before any write, and nothing changes", () => {
      putInDangling(
        `INSERT INTO statement_reads (legal_body_id, day, caller_kind, caller_day_hash,
           first_read_at) VALUES (?, '2026-09-22', 'owner', ?, ?)`,
        `lb_${"9".repeat(36)}`,
        `0x${"5f".repeat(32)}`,
        1_790_000_000_000,
      );
      const objects = storedObjects("legal_bodies");
      const before = everyTable();

      expect(() => rebuildInTransaction(ownSpec("legal_bodies"))).toThrow(
        /^rebuildTable: legal_bodies already has 1 broken foreign keys; repair them before the rebuild: \[\{"table":"statement_reads",.*"parent":"legal_bodies"/,
      );

      expect(db.inTransaction).toBe(false);
      expect(storedObjects("legal_bodies")).toEqual(objects);
      expect(everyTable()).toEqual(before);
    });
  });

  describe("1.13 a column of the stored table that the new definition has no place for", () => {
    const COLUMN_LEFT =
      "rebuildTable: the column note of legal_bodies has no place in the new definition and is not listed as dropped";
    /** The table's own definition, then a column added by hand with a value in one row. */
    function withNote(): TableRebuildSpec {
      const own = ownSpec("legal_bodies");
      db.exec("ALTER TABLE legal_bodies ADD COLUMN note TEXT");
      db.prepare("UPDATE legal_bodies SET note = 'kept by hand' WHERE legal_body_id = ?").run(
        seeded.legalBodies.draft,
      );
      return own;
    }

    test("refuses the rebuild, and nothing changes", () => {
      const own = withNote();
      const objects = storedObjects("legal_bodies");
      const before = everyTable();
      expect(
        db.prepare("SELECT count(*) FROM legal_bodies WHERE note IS NOT NULL").pluck().get(),
      ).toBe(1);

      expect(() => rebuildInTransaction(own)).toThrow(COLUMN_LEFT);

      expect(db.inTransaction).toBe(false);
      expect(storedObjects("legal_bodies")).toEqual(objects);
      expect(everyTable()).toEqual(before);
      expect(db.prepare("SELECT name FROM temp.sqlite_master").all()).toEqual([]);
    });

    test("listed in dropColumns, it goes, and every other value stays", () => {
      const own = withNote();
      const before = (rowsOf("legal_bodies") as Record<string, unknown>[]).map(
        ({ note: _, ...rest }) => rest,
      );

      // A name the table does not have is no harm: another shape, or a second run.
      expect(rebuildInTransaction({ ...own, dropColumns: ["note", "no_such_column"] })).toEqual({
        rows: 3,
      });

      const columns = (
        db.prepare("PRAGMA table_info(legal_bodies)").all() as { name: string }[]
      ).map((c) => c.name);
      expect(columns).not.toContain("note");
      expect(rowsOf("legal_bodies")).toEqual(before);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    });
  });

  test("1.14 an index that stands on the table and is not in the spec refuses the rebuild, and nothing changes", () => {
    // DROP TABLE drops every index on the table, and only the spec's are made again.
    const own = ownSpec("legal_bodies");
    db.exec("CREATE INDEX idx_legal_bodies_by_hand ON legal_bodies(chain_id)");
    const objects = storedObjects("legal_bodies");
    const before = everyTable();

    expect(() => rebuildInTransaction(own)).toThrow(
      "rebuildTable: the index idx_legal_bodies_by_hand stands on legal_bodies and is not in the spec; the rebuild would drop it",
    );

    expect(db.inTransaction).toBe(false);
    expect(storedObjects("legal_bodies")).toEqual(objects);
    expect(everyTable()).toEqual(before);
    expect(db.prepare("SELECT name FROM temp.sqlite_master").all()).toEqual([]);
  });

  describe("1.16 a value that would not be the one from before refuses the rebuild", () => {
    /** Four rows with a gap in their rowids. Under an INTEGER column, `'007'` and `'42'` would be
     *  stored as numbers, `'n/a'` and NULL as they are. */
    function probe(): TableRebuildSpec {
      db.exec(`
        CREATE TABLE rebuild_probe (k TEXT NOT NULL, v TEXT);
        INSERT INTO rebuild_probe (rowid, k, v)
          VALUES (1, 'one', '007'), (2, 'two', 'n/a'), (4, 'four', NULL), (7, 'seven', '42');
      `);
      return ownSpec("rebuild_probe");
    }
    /** The rebuild throws exactly `sentence`; the table, its rows and the schema are as before. */
    function refused(spec: TableRebuildSpec, sentence: string, values: readonly string[]) {
      const look = () => ({
        rows: rowsOf(spec.table),
        classes: storageClassesOf(spec.table),
        schema: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master").all(),
      });
      const before = look();

      let message = "";
      try {
        rebuildInTransaction(spec);
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toBe(sentence);
      for (const value of values) expect(message).not.toContain(value);
      expect(db.inTransaction).toBe(false);
      expect(look()).toEqual(before);
      expect(db.prepare("SELECT name FROM temp.sqlite_master").all()).toEqual([]);
    }

    test("a column whose type would change a stored value, and the message holds no value", () => {
      const own = probe();

      refused(
        { ...own, createTable: own.createTable.replace("v TEXT", "v INTEGER") },
        "rebuildTable: after its rebuild, rebuild_probe does not hold what it held before: v (2 rows)",
        ["007", "42"],
      );
    });

    test("every column that differs is named, in the new definition's order", () => {
      const own = probe();
      db.exec("UPDATE rebuild_probe SET k = '11' WHERE rowid = 4");

      refused(
        { ...own, createTable: "CREATE TABLE rebuild_probe (v INTEGER, k INTEGER NOT NULL)" },
        "rebuildTable: after its rebuild, rebuild_probe does not hold what it held before: v (2 rows), k (1 rows)",
        ["007", "42", "11"],
      );
    });

    // One old column and nothing else, in each way SQL can write it.
    const spellings = ["o.v", 'o."v"', "(o.v)", "o.[v]", "o.`v`", "o . v", '"o".v', "O.V", "v"];
    describe.each(spellings)("through a rename, `%s`", (source) => {
      const renamed = (own: TableRebuildSpec, type: string): TableRebuildSpec => ({
        ...own,
        createTable: own.createTable.replace("v TEXT", `w ${type}`),
        fill: { w: source },
        dropColumns: ["v"],
      });

      test("a value that would change refuses the rebuild, under the new name", () => {
        refused(
          renamed(probe(), "INTEGER"),
          "rebuildTable: after its rebuild, rebuild_probe does not hold what it held before: w (2 rows)",
          ["007", "42"],
        );
      });

      test("the values kept, it passes", () => {
        const own = probe();
        const before = db.prepare("SELECT rowid, k, v AS w FROM rebuild_probe").all();

        expect(rebuildInTransaction(renamed(own, "TEXT"))).toEqual({ rows: 4 });

        expect(rowsOf("rebuild_probe")).toEqual(before);
      });
    });

    test("a column filled by a computed expression over its own old values is not compared", () => {
      const own = probe();
      db.exec("UPDATE rebuild_probe SET k = upper(k)");

      expect(rebuildInTransaction({ ...own, fill: { k: "lower(o.k)" } })).toEqual({ rows: 4 });

      expect(db.prepare("SELECT k FROM rebuild_probe ORDER BY rowid").pluck().all()).toEqual([
        "one",
        "two",
        "four",
        "seven",
      ]);
    });

    // Each of them gives the new column a value that is not the old one, or not in its class: were
    // it taken for the old column, the rebuild would be refused.
    test.each([
      ["+o.v", "INTEGER", [7, "n/a", null, 42]],
      ["CAST(o.v AS TEXT)", "INTEGER", [7, "n/a", null, 42]],
      ["lower(o.v)", "INTEGER", [7, "n/a", null, 42]],
      ["CASE WHEN o.v <> 'n/a' THEN o.v END", "INTEGER", [7, null, null, 42]],
      ["o.rowid", "TEXT", ["1", "2", "4", "7"]],
      // The column of the same name of another table, beside the copy in `temp`…
      [
        "(SELECT x.v FROM temp.other AS x WHERE x.k = o.k)",
        "TEXT",
        ["other one", "other two", null, null],
      ],
      // …and of one under the copy's own name, in the database itself.
      [
        "(SELECT x.v FROM main.rebuild_rebuild_probe AS x WHERE x.k = o.k)",
        "TEXT",
        ["other one", "other two", null, null],
      ],
    ])("a rename that is computed, `%s`, is not compared", (source, type, values) => {
      const own = probe();
      for (const other of ["temp.other", "main.rebuild_rebuild_probe"])
        db.exec(`
          CREATE TABLE ${other} (k TEXT, v TEXT);
          INSERT INTO ${other} VALUES ('one', 'other one'), ('two', 'other two');
        `);

      expect(
        rebuildInTransaction({
          ...own,
          createTable: own.createTable.replace("v TEXT", `w ${type}`),
          fill: { w: source },
          dropColumns: ["v"],
        }),
      ).toEqual({ rows: 4 });

      expect(db.prepare("SELECT w FROM rebuild_probe ORDER BY rowid").pluck().all()).toEqual(
        values,
      );
    });

    test("a row that finds no row it came from is counted, and no value is spoken of", () => {
      // The rows are paired by rowid, and a column that becomes the rowid gives them others.
      db.exec(`
        CREATE TABLE rebuild_probe (n INTEGER NOT NULL, v TEXT);
        INSERT INTO rebuild_probe (rowid, n, v) VALUES (1, 1, '007'), (2, 20, 'y'), (3, 30, 'z');
      `);

      refused(
        {
          table: "rebuild_probe",
          createTable: "CREATE TABLE rebuild_probe (n INTEGER PRIMARY KEY, v INTEGER)",
          indexes: [],
          triggers: [],
        },
        "rebuildTable: after its rebuild, 2 rows of rebuild_probe have no row they came from",
        ["007", "30"],
      );
    });

    describe("in a table WITHOUT ROWID", () => {
      function pairs(): TableRebuildSpec {
        db.exec(`
          CREATE TABLE rebuild_probe (a TEXT NOT NULL, b TEXT NOT NULL, v TEXT, PRIMARY KEY (a, b))
            WITHOUT ROWID;
          INSERT INTO rebuild_probe (a, b, v)
            VALUES ('p', '7', '007'), ('p', 'y', 'n/a'), ('q', '08', 'n/a'), ('q', 'y', NULL);
        `);
        return ownSpec("rebuild_probe");
      }

      test("a value that would change refuses the rebuild", () => {
        const own = pairs();

        refused(
          { ...own, createTable: own.createTable.replace("v TEXT", "v INTEGER") },
          "rebuildTable: after its rebuild, rebuild_probe does not hold what it held before: v (1 rows)",
          ["007"],
        );
      });

      test("a key that would change refuses it too: the row is found under its new key", () => {
        const own = pairs();

        refused(
          { ...own, createTable: own.createTable.replace("b TEXT", "b INTEGER") },
          "rebuildTable: after its rebuild, rebuild_probe does not hold what it held before: b (2 rows)",
          ["08"],
        );

        db.exec(`
          DROP TABLE rebuild_probe;
          CREATE TABLE rebuild_probe (a INTEGER PRIMARY KEY, v TEXT) WITHOUT ROWID;
          INSERT INTO rebuild_probe (a, v) VALUES (71, 'x'), (72, 'y');
        `);
        refused(
          {
            ...own,
            createTable: "CREATE TABLE rebuild_probe (a TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
          },
          "rebuildTable: after its rebuild, rebuild_probe does not hold what it held before: a (2 rows)",
          ["71", "72"],
        );
      });

      test("a table that takes a rowid, then gives it up again, is checked the same", () => {
        const own = pairs();
        const withRowid = own.createTable.replace(/\)\s*WITHOUT ROWID/, ")");
        expect(withRowid).not.toBe(own.createTable);
        const before = db.prepare("SELECT a, b, v FROM rebuild_probe").raw().all();

        expect(rebuildInTransaction({ ...own, createTable: withRowid })).toEqual({ rows: 4 });

        // The rows went back in the order of the key, which is the rowid each one got.
        const now = db.prepare("SELECT rowid, a, b, v FROM rebuild_probe ORDER BY rowid").raw();
        expect(now.all()).toEqual(before.map((row, i) => [i + 1, ...(row as unknown[])]));
        for (const createTable of [withRowid, own.createTable])
          refused(
            { ...own, createTable: createTable.replace("v TEXT", "v INTEGER") },
            "rebuildTable: after its rebuild, rebuild_probe does not hold what it held before: v (1 rows)",
            ["007"],
          );

        expect(rebuildInTransaction(own)).toEqual({ rows: 4 });

        expect(db.prepare("SELECT a, b, v FROM rebuild_probe").raw().all()).toEqual(before);
      });

      test("a key renamed, computed or taking its DEFAULT still pairs the rows", () => {
        const own = pairs();

        expect(
          rebuildInTransaction({
            ...own,
            createTable: `CREATE TABLE rebuild_probe (c TEXT NOT NULL, b TEXT NOT NULL,
              kind TEXT NOT NULL DEFAULT 'key', v TEXT, PRIMARY KEY (kind, c, b)) WITHOUT ROWID`,
            fill: { c: "o.a", b: "upper(o.b)" },
            dropColumns: ["a"],
          }),
        ).toEqual({ rows: 4 });

        expect(db.prepare("SELECT kind, c, b, v FROM rebuild_probe").raw().all()).toEqual([
          ["key", "p", "7", "007"],
          ["key", "p", "Y", "n/a"],
          ["key", "q", "08", "n/a"],
          ["key", "q", "Y", null],
        ]);
      });
    });
  });

  describe("1.17 a generated column, neither copied nor compared, refuses the rebuild before anything is written", () => {
    const without = "CREATE TABLE rebuild_probe (id INTEGER PRIMARY KEY, a TEXT)";
    const plain = "CREATE TABLE rebuild_probe (id INTEGER PRIMARY KEY, a TEXT, b TEXT)";
    const generated = (kind: string) =>
      `CREATE TABLE rebuild_probe (id INTEGER PRIMARY KEY, a TEXT,
         b TEXT GENERATED ALWAYS AS (upper(a)) ${kind})`;

    describe.each(["VIRTUAL", "STORED"])("%s", (kind) => {
      test.each([
        ["made plain", generated(kind), plain],
        ["that stays generated", generated(kind), generated(kind)],
        ["that the new definition adds", without, generated(kind)],
        ["made of a plain one", plain, generated(kind)],
      ])("one %s", (_, before, createTable) => {
        db.exec(before);
        db.exec("INSERT INTO rebuild_probe (id, a) VALUES (1, 'x'), (5, 'y')");
        const look = () => ({
          rows: rowsOf("rebuild_probe"),
          classes: storageClassesOf("rebuild_probe"),
          schema: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master").all(),
          temp: db.prepare("SELECT name FROM temp.sqlite_master").all(),
          // Counts the rows a transaction wrote even once it is rolled back.
          written: db.prepare("SELECT total_changes()").pluck().get(),
        });
        const was = look();
        expect(was.temp).toEqual([]);

        expect(() =>
          rebuildInTransaction({
            table: "rebuild_probe",
            createTable,
            indexes: [],
            triggers: [],
          }),
        ).toThrow(
          /^rebuildTable: rebuild_probe has a generated column, b, which a rebuild neither copies nor compares$/,
        );

        expect(db.inTransaction).toBe(false);
        expect(look()).toEqual(was);
      });
    });
  });

  describe("1.10 a table that a foreign key with an action points at is refused", () => {
    /** A scratch pair: `child` points at `parent` with `action`, one row each. */
    function pair(action: string): Database.Database {
      const scratch = new Database(":memory:");
      scratch.pragma("foreign_keys = ON");
      scratch.exec(`
        CREATE TABLE parent (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
        CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) ${action});
        INSERT INTO parent (id, v) VALUES (1, 'p');
        INSERT INTO child (id, parent_id) VALUES (10, 1);
      `);
      return scratch;
    }
    const contents = (scratch: Database.Database) => ({
      schema: scratch.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all(),
      parent: scratch.prepare("SELECT rowid, * FROM parent").all(),
      child: scratch.prepare("SELECT rowid, * FROM child").all(),
    });

    test.each([
      ["ON DELETE CASCADE", "ON DELETE CASCADE"],
      ["ON DELETE SET NULL", "ON DELETE SET NULL"],
      ["ON UPDATE CASCADE", "ON UPDATE CASCADE"],
      ["ON DELETE RESTRICT", "ON DELETE RESTRICT"],
    ])("%s: the rebuild throws, and both tables and their rows are as before", (action, named) => {
      const scratch = pair(action);
      try {
        const before = contents(scratch);
        const createTable = scratch
          .prepare("SELECT sql FROM sqlite_master WHERE name = 'parent'")
          .pluck()
          .get() as string;

        expect(() =>
          scratch
            .transaction(() =>
              rebuildTable(scratch, { table: "parent", createTable, indexes: [], triggers: [] }),
            )
            .immediate(),
        ).toThrow(`rebuildTable: child points at parent with ${named}; this rebuild would fire it`);

        expect(scratch.inTransaction).toBe(false);
        expect(contents(scratch)).toEqual(before);
        expect(scratch.prepare("SELECT name FROM temp.sqlite_master").all()).toEqual([]);
      } finally {
        scratch.close();
      }
    });

    test("no foreign key of the earlier shapes has an action, so the guard refuses no rebuild of this plan", () => {
      for (const shape of EARLIER_SHAPES) {
        const earlier = earlierShapeDb(shape);
        try {
          const actions = (
            earlier
              .prepare(
                `SELECT m.name AS child, f."table" AS parent, f.on_delete, f.on_update
                   FROM sqlite_master m, pragma_foreign_key_list(m.name) f
                  WHERE m.type = 'table'`,
              )
              .all() as { on_delete: string; on_update: string }[]
          ).filter((f) => f.on_delete !== "NO ACTION" || f.on_update !== "NO ACTION");
          expect(actions, shape).toEqual([]);
        } finally {
          earlier.close();
        }
      }
    });
  });
});

describe("definedFor", () => {
  test("gives the table, its indexes and the triggers ON it, after the prelude", () => {
    const own = ownSpec("charter_grant_changes");
    const grants = ownSpec("charter_grants");
    // The DDL of the grant changes holds a trigger on the grants: it needs them, and is not theirs.
    const onGrants = grants.triggers.find((t) =>
      t.includes("trg_charter_grants_not_after_revocation"),
    );
    expect(onGrants).toBeDefined();
    const ddl = `${ddlOf(own)}\n${onGrants};`;

    const defined = definedFor(ddl, "charter_grant_changes", `${grants.createTable};`);

    expect(defined.createTable).toBe(own.createTable);
    expect(defined.indexes).toEqual(own.indexes);
    expect([...defined.triggers].sort()).toEqual([...own.triggers].sort());
    expect(storedAs(db, ddl, "charter_grant_changes", `${grants.createTable};`)).toBe(true);
  });
});

describe("compareKeptValues", () => {
  let scratch: Database.Database;
  beforeEach(() => {
    scratch = new Database(":memory:");
  });
  afterEach(() => scratch.close());

  /** The copy `was`, its columns without a type as the rebuild's copy has them, against `now`. */
  const compare = (pairing: RowPairing, ...columns: string[]) =>
    compareKeptValues(
      scratch,
      "main.now",
      "temp.was",
      pairing,
      columns.map((column) => ({ column, from: column })),
    );

  test("equal tables answer nothing changed, whatever a value is", () => {
    scratch.exec(`
      CREATE TABLE now (a TEXT COLLATE NOCASE, b BLOB, c INTEGER, d REAL);
      CREATE TABLE temp.was (a, b, c, d);
      INSERT INTO now (rowid, a, b, c, d)
        VALUES (1, 'Aa', x'00ff', 1, 1.0), (3, 'x' || char(0) || 'y', x'', -9007199254740993, 0.1),
               (8, '', NULL, NULL, NULL), (9, NULL, 'text', 'n/a', 'n/a');
      INSERT INTO was (rowid, a, b, c, d) SELECT rowid, a, b, c, d FROM now;
    `);

    expect(compare("rowid", "a", "b", "c", "d")).toEqual({ unpaired: 0, changed: [] });
    expect(compare("rowid")).toEqual({ unpaired: 0, changed: [] });
  });

  test.each([
    ["one letter in another case, in a NOCASE column", "TEXT COLLATE NOCASE", "'Name'", "'name'"],
    ["one byte of a blob", "BLOB", "x'00ff01'", "x'00ff02'"],
    [
      "a text that differs only after a NUL character",
      "TEXT",
      "'x' || char(0) || 'y'",
      "'x' || char(0) || 'z'",
    ],
    ["NULL against the empty text", "TEXT", "NULL", "''"],
    ["1 against 1.0", "", "1", "1.0"],
    ["the text '1' against the number 1", "", "'1'", "1"],
  ])("%s is found, with its column and its count", (_, type, was, now) => {
    scratch.exec(`
      CREATE TABLE now (same TEXT, x ${type});
      CREATE TABLE temp.was (same, x);
      INSERT INTO was (rowid, same, x)
        VALUES (1, 's', ${was}), (2, 's', ${was}), (5, 's', ${was}), (6, 's', NULL);
      INSERT INTO now (rowid, same, x)
        VALUES (1, 's', ${now}), (2, 's', ${was}), (5, 's', ${now}), (6, 's', NULL);
    `);

    const answer = { unpaired: 0, changed: [{ column: "x", rows: 2 }] };
    expect(compare("rowid", "same", "x")).toEqual(answer);
    // The same the other way round: neither side is the one that is trusted.
    scratch.exec("UPDATE was SET x = (SELECT x FROM now WHERE now.rowid = was.rowid)");
    scratch.exec(`UPDATE now SET x = ${was} WHERE rowid IN (1, 5)`);
    expect(compare("rowid", "same", "x")).toEqual(answer);
  });

  test("the values of two rows swapped are found, which no count and no sorted list shows", () => {
    scratch.exec(`
      CREATE TABLE now (x TEXT);
      CREATE TABLE temp.was (x);
      INSERT INTO was (rowid, x) VALUES (1, 'a'), (2, 'b'), (3, 'c');
      INSERT INTO now (rowid, x) VALUES (1, 'b'), (2, 'a'), (3, 'c');
    `);

    expect(compare("rowid", "x")).toEqual({ unpaired: 0, changed: [{ column: "x", rows: 2 }] });
  });

  test("a missing row is counted as unpaired, and its columns are not counted as changed", () => {
    scratch.exec(`
      CREATE TABLE now (x TEXT, y TEXT);
      CREATE TABLE temp.was (x, y);
      INSERT INTO was (rowid, x, y) VALUES (1, 'a', 'b'), (2, 'c', 'd'), (3, 'e', 'f');
      INSERT INTO now (rowid, x, y) VALUES (1, 'a', 'b'), (3, 'e', 'other');
    `);

    expect(compare("rowid", "x", "y")).toEqual({
      unpaired: 1,
      changed: [{ column: "y", rows: 1 }],
    });
  });

  test("a table WITHOUT ROWID is paired on every column of its key: one difference, under the right key", () => {
    scratch.exec(`
      CREATE TABLE now (a TEXT, b TEXT, x TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID;
      CREATE TABLE temp.was (old_a, b, x);
      INSERT INTO was (old_a, b, x)
        VALUES ('p', 'y', '1'), ('p', 'z', '2'), ('q', 'y', '3'), ('q', 'z', '4');
      INSERT INTO now (a, b, x)
        VALUES ('p', 'y', '1'), ('p', 'z', '1'), ('q', 'y', '3'), ('q', 'z', '4');
    `);
    const pairing = [
      { column: "a", value: "o.old_a" },
      { column: "b", value: "o.b" },
    ];

    expect(compare(pairing, "b", "x")).toEqual({
      unpaired: 0,
      changed: [{ column: "x", rows: 1 }],
    });
    scratch.exec("DELETE FROM now WHERE a = 'q' AND b = 'y'");
    expect(compare(pairing, "b", "x")).toEqual({
      unpaired: 1,
      changed: [{ column: "x", rows: 1 }],
    });
  });

  test("a renamed column is compared with the column it came from, and named as it is now", () => {
    scratch.exec(`
      CREATE TABLE now ("new ""name""" TEXT, x TEXT);
      CREATE TABLE temp.was ("old name", x);
      INSERT INTO was (rowid, "old name", x) VALUES (1, 'a', 'z'), (2, 'b', 'z');
      INSERT INTO now (rowid, "new ""name""", x) VALUES (1, 'a', 'a'), (2, 'c', 'b');
    `);

    expect(
      compareKeptValues(scratch, "main.now", "temp.was", "rowid", [
        { column: 'new "name"', from: "old name" },
      ]),
    ).toEqual({ unpaired: 0, changed: [{ column: 'new "name"', rows: 1 }] });
  });

  test("a connection that reads its integers as bigints gives the same answer, in numbers", () => {
    scratch.exec(`
      CREATE TABLE now (x INTEGER, y TEXT);
      CREATE TABLE temp.was (x, y);
      INSERT INTO was (rowid, x, y) VALUES (1, 1, 'a'), (2, 2, 'b'), (3, 3, 'c');
      INSERT INTO now (rowid, x, y) VALUES (1, 1, 'a'), (2, 20, 'b');
    `);
    const answer = { unpaired: 1, changed: [{ column: "x", rows: 1 }] };
    expect(compare("rowid", "x", "y")).toEqual(answer);

    scratch.defaultSafeIntegers(true);

    expect(compare("rowid", "x", "y")).toEqual(answer);
  });
});
