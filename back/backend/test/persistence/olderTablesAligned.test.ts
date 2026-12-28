/**
 * THE SEVEN OLDER TABLES TAKE THEIR DEFINITIONS (`OLDER_TABLE_DDL`), in the last steps of
 * `migrate`'s one transaction. A database with history got some of their columns one build at a
 * time, each added last, so it may store them in another layout than a fresh database's: a table
 * stored otherwise than its definition is rebuilt (`rebuildTable`), every row kept, and one stored
 * as defined is left alone.
 *
 * Pinned here, over the seeded fixture of a database with history (`BOX_SHAPE`): one start keeps
 * the content of every table, under the rehearsal's own digests (`db:rehearse`), with its row
 * numbers, its empty values and its binary values; a second start writes nothing; and two
 * connections that start together on one file both finish, one of them making the move. Over the
 * three earlier shapes and a fresh database: none of the seven is rebuilt. A database no build
 * made, whose job points at no entity, gets a stop that names the table; so does one that holds a
 * value a definition would store otherwise, in a column kept or renamed, and it is byte for byte
 * as it was. A start that fails, or that finds what no definition has, is in
 * `migrateOneTransaction.test.ts`. Every address is a placeholder.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rehearse, schemaDifferences } from "../../src/cli/dbRehearse";
import {
  type MigrationReport,
  OLDER_TABLE_DDL,
  migrate,
  openDatabase,
} from "../../src/persistence/db";
import { storedAs } from "../../src/persistence/tableRebuild";
import {
  BOX_SHAPE,
  OLDER_TABLES,
  type SchemaShape,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

/** What one start rebuilds on the seeded database with history, in its order: the five tables it
 *  rebuilds on a database of fd12acea, then the seven. */
const REBUILT_ON_THE_BOX = [
  "legal_bodies",
  "agreement_adoptions",
  "charter_grant_changes",
  "tenant_first_seen",
  "pot_declarations",
  ...OLDER_TABLES,
];

/** Litestream's own tables, which only the database with history holds. */
const LITESTREAM = [
  { type: "table", name: "_litestream_lock", in: "copy" },
  { type: "table", name: "_litestream_seq", in: "copy" },
];

const isOlder = (table: string): boolean => (OLDER_TABLES as readonly string[]).includes(table);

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

/** True when the database stores `table`, one of the seven, as its definition. */
function storedAsDefined(db: Database.Database, table: string): boolean {
  const definition = OLDER_TABLE_DDL[table];
  if (definition === undefined) throw new Error(`OLDER_TABLE_DDL has no ${table}`);
  return storedAs(db, definition.ddl, table, definition.prelude);
}

const columnNames = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);

const UNOWNED_ENTITY = "entity-of-no-account";
const UNOWNED_JOB = "job-of-no-account";

/**
 * One entity and one job of no account (`owner_tenant_id` empty), the job on the entity, written
 * by hand with their required columns only. The seed keeps account A as the owner of every entity
 * and every job.
 */
function writeUnownedRows(db: Database.Database): void {
  const placeholder = (tail: string) => getAddress(`0x${tail.padStart(40, "0")}`);
  db.prepare(
    `INSERT INTO entities (idempotency_key, name, status, manager, guardian, amendment_delay, ein,
       formation_date)
     VALUES (?, ?, 'pending', ?, ?, '172800', '00-0000000', 1790000000)`,
  ).run(UNOWNED_ENTITY, "agent-of-no-account", placeholder("3aa1"), placeholder("6aa1"));
  db.prepare(
    `INSERT INTO jobs (job_key, entity_key, status, client_address, evaluator_address,
       provider_address, budget_amount, description)
     VALUES (?, ?, 'pending', ?, ?, ?, '1000000', 'job of no account')`,
  ).run(UNOWNED_JOB, UNOWNED_ENTITY, placeholder("c1a1"), placeholder("e7b1"), placeholder("9ea1"));
}

/** The two rows of no account, each whole, with its row number. */
const unownedRowsOf = (db: Database.Database) => ({
  entity: db
    .prepare("SELECT rowid AS row_number, * FROM entities WHERE idempotency_key = ?")
    .get(UNOWNED_ENTITY) as Record<string, unknown> | undefined,
  job: db.prepare("SELECT rowid AS row_number, * FROM jobs WHERE job_key = ?").get(UNOWNED_JOB) as
    | Record<string, unknown>
    | undefined,
});

describe("one start on the seeded database with history", () => {
  test("rebuilds the five tables it rebuilds on fd12acea, then the seven, and keeps the content of every table, the seven included, under the rehearsal's own digests: every column of before, the row numbers among them", () => {
    const copy = shapeDb(BOX_SHAPE);
    seedEarlierShape(copy);
    writeUnownedRows(copy);
    const columnsBefore = new Map(OLDER_TABLES.map((t) => [t, columnNames(copy, t)]));

    const report = rehearse(copy);

    expect(report.rebuilt).toEqual(REBUILT_ON_THE_BOX);
    expect(Object.keys(report.contentKept)).toEqual(expect.arrayContaining([...OLDER_TABLES]));
    for (const [table, kept] of Object.entries(report.contentKept))
      expect(kept.after, table).toBe(kept.before);
    for (const table of OLDER_TABLES) {
      expect(report.contentKept[table]?.columns, table).toEqual(
        [...(columnsBefore.get(table) ?? []), "rowid"].sort(),
      );
      expect(report.contentKept[table]?.dropped, table).toEqual([]);
    }
    // The backup service's two tables are listed apart: no object of the schema differs.
    expect(report.schemaDiffers).toEqual([]);
    expect(report.notOurs).toEqual(LITESTREAM.map((d) => d.name));
  });

  test("gives back each row of the seed under its row number, the gap left as it was, the sealed SSN byte for byte, and an entity and a job of no account unchanged", () => {
    const copy = shapeDb(BOX_SHAPE);
    const seeded = seedEarlierShape(copy);
    writeUnownedRows(copy);
    const unowned = unownedRowsOf(copy);
    expect(unowned.entity?.owner_tenant_id).toBeNull();
    expect(unowned.job?.owner_tenant_id).toBeNull();

    expect(migrate(copy).rebuilt).toEqual(REBUILT_ON_THE_BOX);

    for (const table of OLDER_TABLES) {
      const { empty, set, gap, afterGap } = seeded.older[table];
      const at = (rowid: number) =>
        copy.prepare(`SELECT 1 FROM "${table}" WHERE rowid = ?`).pluck().get(rowid);
      for (const rowid of [empty, set, afterGap]) expect(at(rowid), `${table} ${rowid}`).toBe(1);
      expect(at(gap), `${table} ${gap}`).toBeUndefined();
    }
    const sealed = copy
      .prepare(
        "SELECT typeof(ssn_ciphertext) AS kind, ssn_ciphertext AS bytes FROM formation_parties WHERE party_id = ?",
      )
      .get(seeded.sealedParty.partyId) as { kind: string; bytes: Buffer };
    expect(sealed.kind).toBe("blob");
    expect(sealed.bytes.equals(seeded.sealedParty.ssnCiphertext)).toBe(true);
    expect(unownedRowsOf(copy)).toEqual(unowned);
  });

  test("a second start writes nothing: total_changes() and the schema version do not move", () => {
    const copy = shapeDb(BOX_SHAPE);
    seedEarlierShape(copy);
    expect(migrate(copy).rebuilt).toEqual(REBUILT_ON_THE_BOX);
    for (const table of OLDER_TABLES) expect(storedAsDefined(copy, table), table).toBe(true);
    const changes = () => Number(copy.prepare("SELECT total_changes()").pluck().get());
    const version = () => Number(copy.pragma("schema_version", { simple: true }));
    const [n, v] = [changes(), version()];

    expect(migrate(copy).rebuilt).toEqual([]);

    expect(changes()).toBe(n);
    expect(version()).toBe(v);
  });
});

describe("where the seven are stored as defined", () => {
  // The three earlier shapes made fresh, named here: `EARLIER_SHAPES` holds the database with
  // history too, which the start rebuilds the seven on.
  test.each(["fd12acea", "c51924dd", "6470356c"] as const)(
    "on the seeded shape at %s, a start rebuilds none of the seven, and each reads as its definition after it",
    (shape) => {
      const db = shapeDb(shape);
      seedEarlierShape(db);
      expect(migrate(db).rebuilt.filter(isOlder)).toEqual([]);
      for (const table of OLDER_TABLES) expect(storedAsDefined(db, table), table).toBe(true);
    },
  );

  test("on a fresh database, neither the start that makes it nor the next rebuilds a table, and each of the seven reads as its definition", () => {
    const db = openDatabase(":memory:");
    open.push(db);
    expect(migrate(db).rebuilt).toEqual([]);
    expect(migrate(db).rebuilt).toEqual([]);
    for (const table of OLDER_TABLES) expect(storedAsDefined(db, table), table).toBe(true);
  });
});

describe("two connections that start together on one file of the seeded database with history", () => {
  /** A file holding the seeded database with history, in `dir`. */
  function seededFile(dir: string): string {
    const path = join(dir, "copy.db");
    const seed = earlierShapeDb(BOX_SHAPE);
    try {
      seedEarlierShape(seed);
      writeFileSync(path, seed.serialize());
    } finally {
      seed.close();
    }
    return path;
  }

  /** The transactions one start of it asks for while it holds none: the places another
   *  connection's start can come between two of its steps. */
  function transactionsOfOneStart(): number {
    const dir = mkdtempSync(join(tmpdir(), "older-tables-"));
    try {
      const db = openDatabase(seededFile(dir));
      try {
        let asked = 0;
        const transaction = db.transaction.bind(db);
        vi.spyOn(db, "transaction").mockImplementation(((fn: () => unknown) => {
          if (!db.inTransaction) asked += 1;
          return transaction(fn);
        }) as typeof db.transaction);
        migrate(db);
        return asked;
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const tablesOf = (db: Database.Database): string[] =>
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .pluck()
      .all() as string[];
  const countOf = (db: Database.Database, table: string): number =>
    Number(db.prepare(`SELECT count(*) FROM "${table}"`).pluck().get());

  test("whichever transaction of one start the other comes before, both finish, one of them rebuilds the seven, and the schema is a fresh database's but for Litestream's two tables", () => {
    const fresh = freshDb();
    const asks = transactionsOfOneStart();
    // At least its look at the one transaction, and the transaction itself.
    expect(asks).toBeGreaterThanOrEqual(2);
    vi.restoreAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (let at = 1; at <= asks; at += 1) {
      let dir: string | undefined;
      const connections: Database.Database[] = [];
      try {
        dir = mkdtempSync(join(tmpdir(), "older-tables-"));
        const path = seededFile(dir);
        const first = openDatabase(path);
        connections.push(first);
        const second = openDatabase(path);
        connections.push(second);
        const counts = new Map(tablesOf(first).map((t) => [t, countOf(first, t)]));
        // The first connection's start, whole, between two of the second's transactions.
        let asked = 0;
        let firstReport: MigrationReport | undefined;
        const transaction = second.transaction.bind(second);
        const spy = vi.spyOn(second, "transaction").mockImplementation(((fn: () => unknown) => {
          if (!second.inTransaction) asked += 1;
          if (firstReport === undefined && asked >= at && !second.inTransaction)
            firstReport = migrate(first);
          return transaction(fn);
        }) as typeof second.transaction);

        const secondReport = migrate(second);
        spy.mockRestore();

        if (firstReport === undefined) throw new Error(`at ${at}: the first start never ran`);
        const seven = [firstReport, secondReport].map((r) => r.rebuilt.filter(isOlder));
        expect(
          seven.filter((r) => r.length > 0),
          `at ${at}`,
        ).toEqual([[...OLDER_TABLES]]);
        expect(
          [...firstReport.rebuilt, ...secondReport.rebuilt].sort(),
          `at ${at}: each table rebuilt once`,
        ).toEqual([...REBUILT_ON_THE_BOX].sort());
        expect(schemaDifferences(second, fresh), `at ${at}`).toEqual(LITESTREAM);
        expect(second.pragma("foreign_key_check"), `at ${at}`).toEqual([]);
        for (const [table, n] of counts)
          if (table !== "meta") expect(countOf(second, table), `at ${at}: ${table}`).toBe(n);
      } finally {
        for (const db of connections) db.close();
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe("a database no build made", () => {
  /** A `jobs` table no build made: the table's columns of before its escrow columns, without the
   *  foreign key onto `entities` that every build's `jobs` has. */
  const JOBS_WITHOUT_ITS_FOREIGN_KEY = `
  CREATE TABLE jobs (
    job_key TEXT PRIMARY KEY,
    job_id TEXT,
    entity_key TEXT NOT NULL,
    owner_tenant_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending','created','funded','submitted','completed','reputed','failed')),
    client_address TEXT NOT NULL,
    evaluator_address TEXT NOT NULL,
    provider_address TEXT NOT NULL,
    budget_amount TEXT NOT NULL,
    description TEXT NOT NULL,
    deliverable_hash TEXT, deliverable_path TEXT,
    create_tx_hash TEXT, fund_tx_hash TEXT, submit_tx_hash TEXT, complete_tx_hash TEXT, sweep_tx_hash TEXT, reputation_tx_hash TEXT,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`;

  test("gets a stop that names the table, never a silent change: jobs without its foreign key, holding a job whose entity does not exist, stops the start, and the job reads back as it was in a table that still has no foreign key", () => {
    const db = new Database(":memory:");
    open.push(db);
    db.pragma("foreign_keys = OFF");
    db.exec(JOBS_WITHOUT_ITS_FOREIGN_KEY);
    db.prepare(
      `INSERT INTO jobs (job_key, job_id, entity_key, owner_tenant_id, status, client_address,
         evaluator_address, provider_address, budget_amount, description, fund_tx_hash, error)
       VALUES ('t:old', '7', 't:agent', '0xT', 'failed', '0xC', '0xE', '0xP', '500000', 'd', '0xf7',
         'died at submit')`,
    ).run();
    const named = columnNames(db, "jobs");
    const job = () =>
      db.prepare(`SELECT rowid AS row_number, ${named.join(", ")} FROM jobs`).all() as Record<
        string,
        unknown
      >[];
    const before = job();
    expect(before).toHaveLength(1);

    expect(() => migrate(db)).toThrow(
      "rebuildTable: after the rebuild of jobs, foreign_key_check finds 1 rows",
    );

    expect(db.inTransaction).toBe(false);
    expect(job()).toEqual(before);
    expect(db.pragma("foreign_key_list(jobs)")).toEqual([]);
  });

  /** The start of `db` stops with exactly `sentence`, and leaves the database byte for byte as it
   *  was, nothing in `temp` and no transaction open. */
  function stops(db: Database.Database, sentence: string) {
    const bytes = db.serialize();
    let message = "";
    try {
      migrate(db);
    } catch (error) {
      message = (error as Error).message;
    }
    vi.restoreAllMocks();

    expect(message).toBe(sentence);
    expect(db.serialize().equals(bytes)).toBe(true);
    expect(db.prepare("SELECT name FROM temp.sqlite_master").all()).toEqual([]);
    expect(db.inTransaction).toBe(false);
  }

  test("gets a stop that leaves it byte for byte as it was, when a definition would store a value otherwise: world_usage counting in a TEXT column", () => {
    const db = shapeDb(BOX_SHAPE);
    seedEarlierShape(db);
    db.exec(`
      DROP TABLE world_usage;
      CREATE TABLE world_usage (
        human_id TEXT NOT NULL, resource TEXT NOT NULL, used TEXT NOT NULL DEFAULT 0,
        paid_attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
        PRIMARY KEY (human_id, resource)
      );
      INSERT INTO world_usage (human_id, resource, used, updated_at)
        VALUES ('human-a', 'entity', '007', 1), ('human-b', 'entity', 'n/a', 1),
               ('human-c', 'entity', '42', 1);
    `);

    stops(
      db,
      "rebuildTable: after its rebuild, world_usage does not hold what it held before: used (2 rows)",
    );
  });

  test("the first sign-ins renamed from address to account_id are compared: under a planted definition that would store them otherwise, the start stops and names account_id", () => {
    // The real definition takes a text that is an account id and nothing else, so no value it
    // takes can change on the way: the definition is planted, and the rows are ones it changes.
    const db = shapeDb(BOX_SHAPE);
    seedEarlierShape(db);
    db.exec(`
      DROP TABLE tenant_first_seen;
      CREATE TABLE tenant_first_seen (address TEXT PRIMARY KEY NOT NULL, first_seen_at INTEGER NOT NULL);
      INSERT INTO tenant_first_seen (address, first_seen_at)
        VALUES ('007', 1790000000000), ('n/a', 1790000000001), ('42', 1790000000002);
    `);
    const planted: string[] = [];
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation(((source: string) => {
      if (!/^\s*CREATE TABLE tenant_first_seen\b/.test(source)) return prepare(source);
      planted.push(source);
      return prepare(`CREATE TABLE tenant_first_seen (
        account_id NUMERIC PRIMARY KEY NOT NULL, first_seen_at INTEGER NOT NULL)`);
    }) as typeof db.prepare);

    stops(
      db,
      "rebuildTable: after its rebuild, tenant_first_seen does not hold what it held before: account_id (2 rows)",
    );
    expect(planted).toHaveLength(1);
  });
});
