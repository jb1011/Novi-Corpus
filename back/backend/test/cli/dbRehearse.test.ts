/**
 * `db:rehearse <copy>`: this build's `migrate` on a copy of a database file, with every table's
 * rows before and after, the tables rebuilt, the foreign key check and the integrity check, in one
 * JSON object. It exits 1 when a count moved, a key dangles or the file is not intact, and refuses
 * the deployment's own database before it opens anything.
 *
 * The copies are the earlier shapes (`earlierShapeDb`), the database with history among them,
 * seeded (`seedEarlierShape`), written to a file. The live database is the one the configuration
 * names, in its own data directory.
 *
 * And what the rehearsal looks at beyond the counts: the schema against a fresh database's, the
 * kept content of every table but `meta`, the account ids with no account and the values that are no
 * account id, the rows the backfill left without a wallet or a payer, the integrity of the file,
 * and a second run, which must write nothing. A copy is made to show each one by plain SQL, or,
 * for what only a faulty migration could do, by a `migrate` that a test hands the rehearsal.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newAccountId } from "../../src/accounts/accountId";
import {
  LIVE_DATABASE_REFUSAL,
  type RehearsalReport,
  rehearsalFailed,
  rehearse,
  schemaDifferences,
  schemaDiffersOf,
} from "../../src/cli/dbRehearse";
import { buildCli } from "../../src/cli/index";
import { type MigrationReport, migrate, openDatabase } from "../../src/persistence/db";
import {
  BOX_SHAPE,
  EARLIER_SHAPES,
  type EarlierShape,
  OLDER_TABLES,
  SEED_MS,
  type SeededShape,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

let dir: string;
let liveDir: string;
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "db-rehearse-"));
  liveDir = join(dir, "live");
  mkdirSync(liveDir);
  process.env.DATA_DIR = liveDir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  Reflect.deleteProperty(process.env, "ARC_NETWORK");
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...savedEnv };
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const noChain = () => {
  throw new Error("this command must not build a chain context");
};

/** A seeded shape, written to `path` byte for byte. */
function seededFile(shape: EarlierShape, path: string): SeededShape {
  const db = earlierShapeDb(shape);
  try {
    const seeded = seedEarlierShape(db);
    writeFileSync(path, db.serialize());
    return seeded;
  } finally {
    db.close();
  }
}

/** The tables of this build's schema that `shape` does not have. */
function tablesNewTo(shape: EarlierShape): string[] {
  const names = (db: Database.Database) =>
    new Set(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) != 'sqlite_'",
        )
        .pluck()
        .all() as string[],
    );
  const fresh = openDatabase(":memory:");
  const old = earlierShapeDb(shape);
  try {
    migrate(fresh);
    const had = names(old);
    return [...names(fresh)].filter((n) => !had.has(n)).sort();
  } finally {
    fresh.close();
    old.close();
  }
}

/** The command on `path`: the one JSON object it printed (ops lines aside). */
async function rehearsed(path: string): Promise<RehearsalReport> {
  await buildCli(noChain).parseAsync(["node", "cli", "db:rehearse", path]);
  const lines = printed.filter((line) => {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    return !("opslog" in parsed);
  });
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] as string) as RehearsalReport;
}

async function refusal(path: string): Promise<string> {
  try {
    await buildCli(noChain).parseAsync(["node", "cli", "db:rehearse", path]);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("the command did not refuse");
}

/** The tables `migrate` rebuilds in place, in its order, where a database holds them. */
const REBUILT = [
  "legal_bodies",
  "agreement_adoptions",
  "charter_grant_changes",
  "tenant_first_seen",
  "pot_declarations",
  "grant_presence_checks",
];

/** What `migrate` rebuilds on the seeded database with history, in its order: the five it rebuilds
 *  on the shape at fd12acea, then the seven older tables. */
const REBUILT_ON_THE_BOX = [...REBUILT.slice(0, 5), ...OLDER_TABLES];

/** The backup service's own tables, which only the database with history holds. */
const LITESTREAM = ["_litestream_lock", "_litestream_seq"];

/** The accounts the backfill opens on a seeded shape: A, B and C, and E where the shape has it. */
const accountsOf = (seeded: SeededShape): number => (seeded.worldNullifiers.E === null ? 3 : 4);

describe.each(EARLIER_SHAPES)("on a copy of the shape at %s, seeded", (shape) => {
  test("it exits 0, every count kept, and the tables this build adds have no before", async () => {
    const copy = join(dir, "copy.db");
    const seeded = seededFile(shape, copy);

    const report = await rehearsed(copy);

    expect(process.exitCode).toBeUndefined();
    expect(Object.keys(report)).toEqual([
      "tables",
      "rebuilt",
      "schemaDiffers",
      "notOurs",
      "contentKept",
      "accountsBackfilled",
      "credentialsWithoutWallet",
      "quotesWithoutPayer",
      "idsWithoutAccount",
      "valuesNotAnId",
      "foreignKeyCheck",
      "integrityCheck",
      "secondRunWrote",
    ]);
    // The six tables this build rebuilds, in the order `migrate` rebuilds them: those the shape
    // holds. A shape without the presence checks gets that table new, in its lasting shape. On the
    // database with history, the seven older tables after them.
    expect(report.rebuilt).toEqual([
      ...REBUILT.filter((t) => !tablesNewTo(shape).includes(t)),
      ...(shape === BOX_SHAPE ? OLDER_TABLES : []),
    ]);
    expect(report.rebuilt).toHaveLength(
      { fd12acea: 5, c51924dd: 5, "6470356c": 6, "fd12acea-box": 12 }[shape],
    );
    expect(report.accountsBackfilled).toBe(accountsOf(seeded));
    expect(report.credentialsWithoutWallet).toEqual({ total: 0, ids: [] });
    expect(report.quotesWithoutPayer).toEqual({ total: 0, ids: [] });
    expect(report.foreignKeyCheck).toEqual([]);
    expect(report.integrityCheck).toBe("ok");
    // `meta` is reported, not compared: the backfill adds its key there.
    const meta = report.tables.meta;
    expect(meta?.after).toBe((meta?.before ?? Number.NaN) + 1);
    for (const [name, counts] of Object.entries(report.tables))
      if (counts.before !== undefined && name !== "meta")
        expect(counts.after, name).toBe(counts.before);
    const created = Object.entries(report.tables)
      .filter(([, counts]) => counts.before === undefined)
      .map(([name]) => name)
      .sort();
    expect(created).toEqual(tablesNewTo(shape));
    // The accounts the copy already knew, each with its first wallet; no session yet.
    const filled: Record<string, number> = {
      accounts: accountsOf(seeded),
      account_wallets: accountsOf(seeded),
    };
    for (const name of created)
      expect(report.tables[name], name).toEqual({ after: filled[name] ?? 0 });
    for (const [table, n] of Object.entries(seeded.rows))
      expect(report.tables[table], table).toEqual({ before: n, after: n });
  });
});

describe("on a copy of the seeded database with history", () => {
  test("it exits 0: the backup service's two tables are listed apart, no object of the schema differs, the twelve tables are rebuilt, every table kept its content, and a second run writes nothing", async () => {
    const copy = join(dir, "copy.db");
    seededFile(BOX_SHAPE, copy);

    const report = await rehearsed(copy);

    expect(process.exitCode).toBeUndefined();
    expect(report.notOurs).toEqual(LITESTREAM);
    expect(report.schemaDiffers).toEqual([]);
    expect(report.rebuilt).toEqual(REBUILT_ON_THE_BOX);
    expect(report.rebuilt).toHaveLength(12);
    expect(tablesNewTo(BOX_SHAPE)).toEqual(tablesNewTo("fd12acea"));
    expect(Object.keys(report.contentKept)).toEqual(
      expect.arrayContaining([...REBUILT_ON_THE_BOX, ...LITESTREAM]),
    );
    for (const [table, kept] of Object.entries(report.contentKept))
      expect(kept.after, table).toBe(kept.before);
    // The backup service's tables are counted and compared as every other table is.
    for (const table of LITESTREAM) {
      expect(report.tables[table], table).toEqual({ before: 0, after: 0 });
      expect(report.contentKept[table]?.columns, table).toContain("id");
    }
    expect(report.secondRunWrote).toBe(false);
  });
});

describe("the exit rule", () => {
  /** A report with every check passed and `tables` as given. */
  const reportWith = (tables: RehearsalReport["tables"]): RehearsalReport => ({
    tables,
    rebuilt: [],
    schemaDiffers: [],
    notOurs: [],
    contentKept: {},
    accountsBackfilled: 0,
    credentialsWithoutWallet: { total: 0, ids: [] },
    quotesWithoutPayer: { total: 0, ids: [] },
    idsWithoutAccount: {},
    valuesNotAnId: {},
    foreignKeyCheck: [],
    integrityCheck: "ok",
    secondRunWrote: false,
  });

  test("the rows of meta are reported and not compared; any other count that moved fails", () => {
    expect(rehearsalFailed(reportWith({ meta: { before: 5, after: 6 } }))).toBe(false);
    expect(rehearsalFailed(reportWith({ meta: { before: 6, after: 5 } }))).toBe(false);
    expect(
      rehearsalFailed(
        reportWith({ meta: { before: 5, after: 6 }, api_keys: { before: 2, after: 2 } }),
      ),
    ).toBe(false);
    expect(
      rehearsalFailed(
        reportWith({ meta: { before: 5, after: 6 }, api_keys: { before: 2, after: 1 } }),
      ),
    ).toBe(true);
    expect(rehearsalFailed(reportWith({ api_keys: { before: 2 } }))).toBe(true);
    expect(rehearsalFailed(reportWith({ accounts: { after: 4 } }))).toBe(false);
    expect(
      rehearsalFailed({ ...reportWith({}), integrityCheck: ["row 1 missing from index"] }),
    ).toBe(true);
  });

  test("a copy rehearsed twice: the second finds the accounts filled in and counts nothing", async () => {
    const copy = join(dir, "copy.db");
    seededFile("6470356c", copy);
    await rehearsed(copy);
    printed = [];

    const again = await rehearsed(copy);

    expect(process.exitCode).toBeUndefined();
    expect(again.rebuilt).toEqual([]);
    expect(again.accountsBackfilled).toBeNull();
    expect(again.credentialsWithoutWallet).toBeNull();
    expect(again.quotesWithoutPayer).toBeNull();
    expect(again.tables.meta?.after).toBe(again.tables.meta?.before);
    expect(again.tables.accounts).toEqual({ before: 4, after: 4 });
  });

  test("a dangling key in the copy exits 1, and the report still prints", async () => {
    const copy = join(dir, "copy.db");
    seededFile("6470356c", copy);
    const raw = new Database(copy);
    raw.pragma("foreign_keys = OFF");
    raw
      .prepare(
        "INSERT INTO events (idempotency_key, step, status) VALUES ('no-such-entity', 'x', 'y')",
      )
      .run();
    raw.close();

    const report = await rehearsed(copy);

    expect(report.foreignKeyCheck).toEqual([
      expect.objectContaining({ table: "events", parent: "entities" }),
    ]);
    expect(process.exitCode).toBe(1);
  });
});

describe("what the rehearsal looks at", () => {
  /** A seeded copy of the shape at 6470356c, changed by `change` over a plain connection (foreign
   *  keys off, as an old file could hold anything), then rehearsed through the command. */
  async function rehearsedAfter(
    change: (raw: Database.Database) => void,
  ): Promise<RehearsalReport> {
    const copy = join(dir, "copy.db");
    seededFile("6470356c", copy);
    const raw = new Database(copy);
    raw.pragma("foreign_keys = OFF");
    try {
      change(raw);
    } finally {
      raw.close();
    }
    return rehearsed(copy);
  }

  /** A row of `table` copied under the values `changes` gives, by plain SQL. */
  function copyRow(
    raw: Database.Database,
    table: string,
    where: string,
    changes: Record<string, unknown>,
  ): void {
    const columns = (raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
      (c) => c.name,
    );
    const values = columns.map((c) => (c in changes ? `@${c}` : `"${c}"`));
    const info = raw
      .prepare(
        `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")})
         SELECT ${values.join(", ")} FROM ${table} WHERE ${where}`,
      )
      .run(changes);
    expect(info.changes, table).toBe(1);
  }

  test.each(EARLIER_SHAPES)(
    "on the seeded shape at %s: no object differs, every table but meta kept its content, rebuilt or not, every id has its account, and the second run writes nothing",
    async (shape) => {
      const copy = join(dir, "copy.db");
      seededFile(shape, copy);

      const report = await rehearsed(copy);

      expect(process.exitCode).toBeUndefined();
      expect(report.schemaDiffers).toEqual([]);
      // Every table the copy had before, rebuilt or not, but `meta`.
      expect(Object.keys(report.contentKept).sort()).toEqual(
        Object.entries(report.tables)
          .filter(([name, t]) => t.before !== undefined && name !== "meta")
          .map(([name]) => name)
          .sort(),
      );
      for (const table of [...report.rebuilt, "email_outbox", "access_list", "api_keys"])
        expect(report.contentKept[table], table).toBeDefined();
      // `meta` is reported and not compared; a table this build makes had nothing before.
      expect(report.contentKept.meta).toBeUndefined();
      expect(report.contentKept.accounts).toBeUndefined();
      for (const [table, kept] of Object.entries(report.contentKept)) {
        expect(kept.after, table).toBe(kept.before);
        expect(kept.before, table).toMatch(/^[0-9a-f]{64}$/);
      }
      // The first sign-ins keep their rowid and their time, and the renamed column its values.
      expect(report.contentKept.tenant_first_seen?.columns).toEqual([
        "first_seen_at",
        "rowid",
        "address→account_id",
      ]);
      for (const [table, kept] of Object.entries(report.contentKept))
        expect(kept.dropped, table).toEqual([]);
      expect(report.contentKept.legal_bodies?.columns).toContain("guardian");
      expect(report.idsWithoutAccount).toEqual({});
      expect(report.valuesNotAnId).toEqual({});
      expect(report.credentialsWithoutWallet).toEqual({ total: 0, ids: [] });
      expect(report.quotesWithoutPayer).toEqual({ total: 0, ids: [] });
      expect(report.secondRunWrote).toBe(false);
    },
  );

  test("a table whose name starts with _litestream_ that only the copy has is listed apart and does not fail the run: its rows are counted and its content compared", async () => {
    const report = await rehearsedAfter((raw) => {
      raw.exec("CREATE TABLE _litestream_x (id INTEGER)");
      raw.exec("INSERT INTO _litestream_x (id) VALUES (7)");
    });

    expect(report.notOurs).toEqual(["_litestream_x"]);
    expect(report.schemaDiffers).toEqual([]);
    expect(report.tables._litestream_x).toEqual({ before: 1, after: 1 });
    expect(report.contentKept._litestream_x?.columns).toEqual(["id", "rowid"]);
    expect(report.contentKept._litestream_x?.after).toBe(report.contentKept._litestream_x?.before);
    expect(process.exitCode).toBeUndefined();
  });

  test.each(["litestream_x", "_other", "xlitestream_y"])(
    "a table named %s that only the copy has is an object of the schema that differs, and exits 1",
    async (name) => {
      const report = await rehearsedAfter((raw) => {
        raw.exec(`CREATE TABLE "${name}" (id INTEGER)`);
      });

      expect(report.notOurs).toEqual([]);
      expect(report.schemaDiffers).toEqual([{ type: "table", name, in: "copy" }]);
      expect(process.exitCode).toBe(1);
    },
  );

  test("a table of the backup service whose content a migration changed fails the run, on its content", () => {
    const db = earlierShapeDb(BOX_SHAPE);
    try {
      seedEarlierShape(db);
      db.prepare("INSERT INTO _litestream_seq (id, seq) VALUES (1, 41)").run();
      let runs = 0;
      // A faulty migration: on its first run only, the backup service's sequence reads one more.
      const faulty = (d: Database.Database): MigrationReport => {
        const done = migrate(d);
        runs += 1;
        if (runs === 1)
          expect(
            d.prepare("UPDATE _litestream_seq SET seq = seq + 1 WHERE id = 1").run().changes,
          ).toBe(1);
        return done;
      };

      const report = rehearse(db, faulty);

      expect(runs).toBe(2);
      expect(report.notOurs).toEqual(LITESTREAM);
      expect(report.schemaDiffers).toEqual([]);
      expect(report.tables._litestream_seq).toEqual({ before: 1, after: 1 });
      const kept = report.contentKept._litestream_seq;
      expect(kept?.after).not.toBe(kept?.before);
      for (const [table, k] of Object.entries(report.contentKept))
        if (table !== "_litestream_seq") expect(k.after, table).toBe(k.before);
      expect(report.secondRunWrote).toBe(false);
      expect(rehearsalFailed(report)).toBe(true);
      // On its content alone: the same report with that one digest kept passes.
      if (kept === undefined) throw new Error("no content of _litestream_seq");
      expect(
        rehearsalFailed({
          ...report,
          contentKept: { ...report.contentKept, _litestream_seq: { ...kept, after: kept.before } },
        }),
      ).toBe(false);
    } finally {
      db.close();
    }
  });

  test.each([
    ["a text, only after a NUL character", "'a' || char(0) || 'b'", "'a' || char(0) || 'c'"],
    ["a text to the number it reads as", "'1'", "1"],
    ["a text to the number its bytes read as in hex", "'1'", "31"],
    ["a text to a binary value of the same bytes", "'1'", "x'31'"],
  ])(
    "a migration that changes %s, in a table that is not rebuilt, fails the run on its content alone",
    (_, before, after) => {
      const db = earlierShapeDb(BOX_SHAPE);
      try {
        seedEarlierShape(db);
        // A column with no type stores each value in the class it is written in.
        db.exec(`CREATE TABLE _litestream_x (v); INSERT INTO _litestream_x (v) VALUES (${before})`);
        let runs = 0;
        // A faulty migration: on its first run only, it writes the other value.
        const faulty = (d: Database.Database): MigrationReport => {
          const done = migrate(d);
          runs += 1;
          if (runs === 1) d.exec(`UPDATE _litestream_x SET v = ${after}`);
          return done;
        };

        const report = rehearse(db, faulty);

        expect(runs).toBe(2);
        expect(report.rebuilt).not.toContain("_litestream_x");
        const kept = report.contentKept._litestream_x;
        if (kept === undefined) throw new Error("no content of _litestream_x");
        expect(kept.after).not.toBe(kept.before);
        expect(rehearsalFailed(report)).toBe(true);
        expect(
          rehearsalFailed({
            ...report,
            contentKept: { ...report.contentKept, _litestream_x: { ...kept, after: kept.before } },
          }),
        ).toBe(false);
      } finally {
        db.close();
      }
    },
  );

  test("a table of the backup service whose stored text a migration changed is not set apart: it stays in schemaDiffers, and the run fails", () => {
    const db = earlierShapeDb(BOX_SHAPE);
    try {
      seedEarlierShape(db);
      let runs = 0;
      // A faulty migration: on its first run only, the backup service's sequence gains a column.
      const faulty = (d: Database.Database): MigrationReport => {
        const done = migrate(d);
        runs += 1;
        if (runs === 1) d.exec("ALTER TABLE _litestream_seq ADD COLUMN added_by_migrate TEXT");
        return done;
      };

      const report = rehearse(db, faulty);

      expect(runs).toBe(2);
      expect(report.schemaDiffers).toEqual([
        { type: "table", name: "_litestream_seq", in: "copy" },
      ]);
      expect(report.notOurs).toEqual(["_litestream_lock"]);
      for (const [table, k] of Object.entries(report.contentKept))
        expect(k.after, table).toBe(k.before);
      expect(report.secondRunWrote).toBe(false);
      expect(rehearsalFailed(report)).toBe(true);
      // On its schema alone: the same report with no object of the schema named passes.
      expect(rehearsalFailed({ ...report, schemaDiffers: [] })).toBe(false);
    } finally {
      db.close();
    }
  });

  test("a table under the backup service's names that a migration made is not set apart: it stays in schemaDiffers, and the run fails", () => {
    const db = earlierShapeDb(BOX_SHAPE);
    try {
      seedEarlierShape(db);
      let runs = 0;
      // A faulty migration: on its first run only, it makes a table the copy did not hold.
      const faulty = (d: Database.Database): MigrationReport => {
        const done = migrate(d);
        runs += 1;
        if (runs === 1) d.exec("CREATE TABLE _litestream_made (id INTEGER)");
        return done;
      };

      const report = rehearse(db, faulty);

      expect(runs).toBe(2);
      expect(report.schemaDiffers).toEqual([
        { type: "table", name: "_litestream_made", in: "copy" },
      ]);
      expect(report.notOurs).toEqual(LITESTREAM);
      expect(report.tables._litestream_made).toEqual({ after: 0 });
      for (const [table, k] of Object.entries(report.contentKept))
        expect(k.after, table).toBe(k.before);
      expect(report.secondRunWrote).toBe(false);
      expect(rehearsalFailed(report)).toBe(true);
      // On its schema alone: the same report with no object of the schema named passes.
      expect(rehearsalFailed({ ...report, schemaDiffers: [] })).toBe(false);
    } finally {
      db.close();
    }
  });

  test("an object of the copy's own, and one of this build stored with another definition, are named and exit 1", async () => {
    const report = await rehearsedAfter((raw) => {
      raw.exec("CREATE INDEX idx_rehearsal_own ON api_keys(label)");
      raw.exec("DROP INDEX idx_api_keys_hash");
      raw.exec("CREATE INDEX idx_api_keys_hash ON api_keys(hash, owner_tenant)");
    });

    expect(report.schemaDiffers).toEqual([
      { type: "index", name: "idx_api_keys_hash", in: "both" },
      { type: "index", name: "idx_rehearsal_own", in: "copy" },
    ]);
    expect(report.integrityCheck).toBe("ok");
    expect(process.exitCode).toBe(1);
  });

  test("the schemas compare as the earlier-shape tests compare them: a table's spacing is no difference, a trigger's is, and an object a fresh database has and the copy lacks is named", () => {
    const fresh = openDatabase(":memory:");
    const copy = openDatabase(":memory:");
    try {
      migrate(fresh);
      migrate(copy);
      expect(schemaDifferences(copy, fresh)).toEqual([]);
      // A table under another spacing: the same definition.
      copy.exec("CREATE TABLE rehearsal_probe (a TEXT, b TEXT)");
      fresh.exec("CREATE TABLE rehearsal_probe (\n  a TEXT ,\n  b TEXT\n)");
      expect(schemaDifferences(copy, fresh)).toEqual([]);
      // A trigger's text is compared as it is.
      const trigger = fresh
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name LIMIT 1")
        .get() as { name: string; sql: string };
      copy.exec(`DROP TRIGGER "${trigger.name}"`);
      copy.exec(trigger.sql.replace(/\bBEGIN\b/, " BEGIN"));
      copy.exec("DROP INDEX idx_api_keys_hash");
      expect(schemaDifferences(copy, fresh)).toEqual([
        { type: "index", name: "idx_api_keys_hash", in: "fresh" },
        { type: "trigger", name: trigger.name, in: "both" },
      ]);
    } finally {
      fresh.close();
      copy.close();
    }
  });

  test("a table whose name starts with _litestream_ is set apart only where the copy alone holds it: one a fresh database also has under another text, and one only a fresh database has, are named", () => {
    const fresh = openDatabase(":memory:");
    const copy = openDatabase(":memory:");
    try {
      migrate(fresh);
      migrate(copy);
      // The copy's two tables, with the texts they had before the migration: it left both alone.
      const before = new Map([
        ["_litestream_x", "CREATE TABLE _litestream_x (id INTEGER)"],
        ["_litestream_seq", "CREATE TABLE _litestream_seq (id INTEGER PRIMARY KEY, seq INTEGER)"],
      ]);
      for (const sql of before.values()) copy.exec(sql);
      fresh.exec("CREATE TABLE _litestream_seq (id INTEGER, seq INTEGER)");
      fresh.exec("CREATE TABLE _litestream_lock (id INTEGER)");
      const all = [
        { type: "table", name: "_litestream_lock", in: "fresh" },
        { type: "table", name: "_litestream_seq", in: "both" },
        { type: "table", name: "_litestream_x", in: "copy" },
      ];
      expect(schemaDifferences(copy, fresh)).toEqual(all);
      expect(schemaDiffersOf(copy, fresh, before)).toEqual(all.slice(0, 2));
    } finally {
      fresh.close();
      copy.close();
    }
  });

  test("a rebuilt table whose kept content a migration changed fails, and so does a second run that writes", () => {
    const db = earlierShapeDb("6470356c");
    try {
      seedEarlierShape(db);
      let runs = 0;
      // A faulty migration: on its first run it moves one first sign-in by a millisecond, on its
      // second it writes a key of its own.
      const faulty = (d: Database.Database): MigrationReport => {
        const done = migrate(d);
        runs += 1;
        if (runs === 1)
          d.prepare(
            "UPDATE tenant_first_seen SET first_seen_at = first_seen_at + 1 WHERE rowid = (SELECT min(rowid) FROM tenant_first_seen)",
          ).run();
        else d.prepare("INSERT INTO meta (key, value) VALUES ('rehearsal_probe', '1')").run();
        return done;
      };

      const report = rehearse(db, faulty);

      expect(runs).toBe(2);
      const kept = report.contentKept.tenant_first_seen;
      expect(kept?.after).not.toBe(kept?.before);
      for (const [table, k] of Object.entries(report.contentKept))
        if (table !== "tenant_first_seen") expect(k.after, table).toBe(k.before);
      expect(report.secondRunWrote).toBe(true);
      expect(rehearsalFailed(report)).toBe(true);
      expect(rehearsalFailed({ ...report, secondRunWrote: false })).toBe(true);
      expect(
        rehearsalFailed({
          ...report,
          contentKept: {
            tenant_first_seen: { columns: [], dropped: [], before: "a", after: "a" },
          },
        }),
      ).toBe(true);
    } finally {
      db.close();
    }
  });

  test.each(EARLIER_SHAPES)(
    "on the seeded shape at %s, every column of every table but meta is compared, under its own name or renamed, or named as dropped: none goes uncompared unnamed",
    (shape) => {
      const db = earlierShapeDb(shape);
      try {
        seedEarlierShape(db);
        /** The columns of `table` as the file holds it now, its rowid among them where it has one. */
        const columnsOf = (table: string): string[] => {
          const listed = db
            .prepare("SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?")
            .get(table) as { wr: number } | undefined;
          const names = (
            db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]
          ).map((c) => c.name);
          return [...(listed !== undefined && listed.wr === 0 ? ["rowid"] : []), ...names].sort();
        };
        const tables = (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) != 'sqlite_'",
            )
            .pluck()
            .all() as string[]
        ).sort();
        const before = new Map(tables.map((t) => [t, columnsOf(t)]));

        const report = rehearse(db);

        expect(report.rebuilt.length).toBeGreaterThan(0);
        expect(Object.keys(report.contentKept).sort()).toEqual(tables.filter((t) => t !== "meta"));
        for (const table of tables.filter((t) => t !== "meta")) {
          const kept = report.contentKept[table];
          expect(kept, table).toBeDefined();
          const named = [
            ...(kept?.columns ?? []).map((label) => label.split("→")[0] as string),
            ...(kept?.dropped ?? []),
          ].sort();
          expect(named, table).toEqual(before.get(table));
        }
      } finally {
        db.close();
      }
    },
  );

  test("a faulty migration that changes one value of the renamed column makes the content differ, and the rehearsal fails", () => {
    const db = earlierShapeDb("6470356c");
    try {
      seedEarlierShape(db);
      let runs = 0;
      // On its first run only: one first sign-in's account id comes back in another spelling (the
      // same account, so no other finding moves).
      const faulty = (d: Database.Database): MigrationReport => {
        const done = migrate(d);
        runs += 1;
        if (runs === 1) {
          const changed = d
            .prepare(
              `UPDATE tenant_first_seen SET account_id = lower(account_id)
                WHERE rowid = (SELECT min(rowid) FROM tenant_first_seen
                                WHERE account_id <> lower(account_id))`,
            )
            .run().changes;
          if (changed !== 1) throw new Error("the seed holds no first sign-in to change");
        }
        return done;
      };

      const report = rehearse(db, faulty);

      const kept = report.contentKept.tenant_first_seen;
      expect(kept?.columns).toContain("address→account_id");
      expect(kept?.after).not.toBe(kept?.before);
      for (const [table, k] of Object.entries(report.contentKept))
        if (table !== "tenant_first_seen") expect(k.after, table).toBe(k.before);
      expect(report.idsWithoutAccount).toEqual({});
      expect(report.schemaDiffers).toEqual([]);
      expect(report.secondRunWrote).toBe(false);
      expect(rehearsalFailed(report)).toBe(true);
    } finally {
      db.close();
    }
  });

  test("a faulty migration that changes one value of a table no rebuild names (the outbox, remade on the shape at fd12acea) fails, and the report names that table", () => {
    /** The seeded shape at fd12acea with one sent email in its outbox, which that shape's kinds
     *  make `migrate` remake. */
    const withOneEmail = (): Database.Database => {
      const db = earlierShapeDb("fd12acea");
      seedEarlierShape(db);
      db.prepare(
        `INSERT INTO email_outbox (email_id, kind, subject_ref, idempotency_key, subject, status,
           attempts, provider_message_id, created_at, sent_at)
         VALUES ('email-seed-1', 'grant_change_notice', NULL, 'grant_change_notice:seed:1',
           'A grant changed', 'sent', 1, 'message-seed-1', ?, ?)`,
      ).run(SEED_MS, SEED_MS + 1000);
      return db;
    };
    /** The tables whose kept content differs. */
    const differing = (report: RehearsalReport): string[] =>
      Object.entries(report.contentKept)
        .filter(([, k]) => k.before !== k.after)
        .map(([table]) => table);

    // This build's own migrate remakes the outbox and keeps its row as it was.
    const kept = withOneEmail();
    try {
      const report = rehearse(kept);
      expect(report.rebuilt).not.toContain("email_outbox");
      expect(report.contentKept.email_outbox?.columns).toContain("attempts");
      expect(differing(report)).toEqual([]);
      expect(rehearsalFailed(report)).toBe(false);
    } finally {
      kept.close();
    }

    const db = withOneEmail();
    try {
      let runs = 0;
      // On its first run only: the email reads one more attempt than it had.
      const faulty = (d: Database.Database): MigrationReport => {
        const done = migrate(d);
        runs += 1;
        if (runs === 1)
          expect(
            d
              .prepare(
                "UPDATE email_outbox SET attempts = attempts + 1 WHERE email_id = 'email-seed-1'",
              )
              .run().changes,
          ).toBe(1);
        return done;
      };

      const report = rehearse(db, faulty);

      expect(differing(report)).toEqual(["email_outbox"]);
      expect(report.tables.email_outbox).toEqual({ before: 1, after: 1 });
      expect(report.schemaDiffers).toEqual([]);
      expect(report.idsWithoutAccount).toEqual({});
      expect(report.secondRunWrote).toBe(false);
      expect(rehearsalFailed(report)).toBe(true);
    } finally {
      db.close();
    }
  });

  test("an account id with no account fails, counted in full and named twenty at most; the rows it holds are named by their row", async () => {
    const ids = Array.from({ length: 25 }, () => newAccountId()).sort();
    const report = await rehearsedAfter((raw) => {
      const add = raw.prepare(
        "INSERT INTO link_codes (code, owner_tenant, issued_at, expires_at) VALUES (?, ?, ?, ?)",
      );
      ids.forEach((id, i) => add.run(`rehearsal-code-${i}`, id, SEED_MS, SEED_MS + 600_000));
    });

    expect(report.idsWithoutAccount).toEqual({
      "link_codes.owner_tenant": { count: 25, ids: ids.slice(0, 20) },
    });
    expect(report.valuesNotAnId).toEqual({});
    // No wallet for a code whose owner is no address: by its rowid, never its code.
    expect(report.credentialsWithoutWallet?.total).toBe(25);
    expect(report.credentialsWithoutWallet?.ids).toHaveLength(20);
    for (const row of report.credentialsWithoutWallet?.ids ?? []) {
      expect(row.table).toBe("link_codes");
      expect(typeof row.id).toBe("number");
    }
    expect(JSON.stringify(report)).not.toContain("rehearsal-code-");
    expect(process.exitCode).toBe(1);
  });

  test("a value that is no account id is reported and does not fail; a column read under its condition reads no other row", async () => {
    let quotedPayment = "";
    const report = await rehearsedAfter((raw) => {
      const company = raw
        .prepare("SELECT company_id FROM companies LIMIT 1")
        .pluck()
        .get() as string;
      // A company of a test tenant, with a quote of its own.
      copyRow(raw, "companies", `company_id = '${company}'`, {
        company_id: "rehearsal-company",
        tenant_id: "test-tenant",
      });
      quotedPayment = raw
        .prepare("SELECT payment_id FROM formation_payments WHERE status = 'quoted'")
        .pluck()
        .get() as string;
      copyRow(raw, "formation_payments", `payment_id = '${quotedPayment}'`, {
        payment_id: "rehearsal-payment",
        company_id: "rehearsal-company",
        nonce: `0x${"ee".repeat(32)}`,
      });
      // An API key of the zero address.
      const key = raw.prepare("SELECT id FROM api_keys LIMIT 1").pluck().get() as string;
      copyRow(raw, "api_keys", `id = '${key}'`, {
        id: "rehearsal-key",
        owner_tenant: `0x${"0".repeat(40)}`,
        hash: "ab".repeat(32),
      });
      // An identity link of a test value, and a notice whose subject is no account at all.
      const email = (kind: string, ref: string, key: string) =>
        raw
          .prepare(
            `INSERT INTO email_outbox (email_id, kind, subject_ref, idempotency_key, subject, text,
               html, status, attempts, created_at, failed_at)
             VALUES (?, ?, ?, ?, 's', 't', 'h', 'failed', 1, ?, ?)`,
          )
          .run(`rehearsal-${key}`, kind, ref, `rehearsal-${key}`, SEED_MS, SEED_MS);
      email("identity_link", "guardian-test", "link");
      email("invite_code", "not-an-account", "invite");
    });

    expect(report.valuesNotAnId).toEqual({
      "companies.tenant_id": { count: 1, values: ["test-tenant"] },
      "api_keys.owner_tenant": { count: 1, values: [`0x${"0".repeat(40)}`] },
      "email_outbox.subject_ref": { count: 1, values: ["guardian-test"] },
    });
    expect(report.idsWithoutAccount).toEqual({});
    expect(report.credentialsWithoutWallet).toEqual({
      total: 1,
      ids: [{ table: "api_keys", id: "rehearsal-key" }],
    });
    expect(report.quotesWithoutPayer).toEqual({ total: 1, ids: ["rehearsal-payment"] });
    expect(JSON.stringify(report)).not.toContain("ab".repeat(32));
    expect(process.exitCode).toBeUndefined();
  });

  test("a copy that is not intact: the integrity check's words are printed, and it exits 1", async () => {
    const report = await rehearsedAfter((raw) => {
      raw.exec(
        "CREATE TABLE rehearsal_probe (a INTEGER, b INTEGER); CREATE INDEX rehearsal_probe_a ON rehearsal_probe(a);",
      );
      raw.exec("INSERT INTO rehearsal_probe VALUES (1, 10), (2, 20), (3, 30)");
      // The index's definition is changed under it: its entries no longer match the table. The
      // stored schema is written only with the connection's defensive guard lifted.
      raw.unsafeMode(true);
      raw.pragma("writable_schema = ON");
      raw
        .prepare(
          "UPDATE sqlite_master SET sql = 'CREATE INDEX rehearsal_probe_a ON rehearsal_probe(b)' WHERE name = 'rehearsal_probe_a'",
        )
        .run();
      raw.pragma("writable_schema = OFF");
    });

    expect(Array.isArray(report.integrityCheck)).toBe(true);
    expect((report.integrityCheck as string[]).join(" ")).toContain("rehearsal_probe_a");
    expect(rehearsalFailed({ ...report, schemaDiffers: [] })).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  test("the exit rule, one finding at a time: each fails alone, and a value that is no account id does not", () => {
    const passing: RehearsalReport = {
      tables: { meta: { before: 5, after: 6 } },
      rebuilt: ["tenant_first_seen"],
      schemaDiffers: [],
      notOurs: [...LITESTREAM],
      contentKept: {
        tenant_first_seen: { columns: ["rowid"], dropped: [], before: "a", after: "a" },
      },
      accountsBackfilled: 0,
      credentialsWithoutWallet: { total: 3, ids: [] },
      quotesWithoutPayer: { total: 2, ids: [] },
      idsWithoutAccount: {},
      valuesNotAnId: { "companies.tenant_id": { count: 1, values: ["test-tenant"] } },
      foreignKeyCheck: [],
      integrityCheck: "ok",
      secondRunWrote: false,
    };
    expect(rehearsalFailed(passing)).toBe(false);
    for (const [name, failing] of [
      ["schemaDiffers", { schemaDiffers: [{ type: "index", name: "i", in: "copy" }] }],
      [
        "contentKept",
        { contentKept: { t: { columns: ["rowid"], dropped: [], before: "a", after: "b" } } },
      ],
      ["idsWithoutAccount", { idsWithoutAccount: { "a.b": { count: 1, ids: ["x"] } } }],
      ["foreignKeyCheck", { foreignKeyCheck: [{ table: "t" }] }],
      ["integrityCheck", { integrityCheck: ["row 1 missing from index i"] }],
      ["secondRunWrote", { secondRunWrote: true }],
      ["tables", { tables: { api_keys: { before: 2, after: 1 } } }],
    ] as [string, Partial<RehearsalReport>][])
      expect(rehearsalFailed({ ...passing, ...failing }), name).toBe(true);
  });

  test("the command's description says how to go back", () => {
    const command = buildCli(noChain).commands.find((c) => c.name() === "db:rehearse");
    expect(command?.description()).toContain(
      "Going back: a start that fails undoes the migration's one transaction; on a database of main at fd12acea (23 December 2026) that leaves the file as it was; an older database keeps every change the builds in between make before that transaction, so there going back is the copy taken before the deploy; once this build has started on the file, going back is the earlier build on the copy taken before the deploy, never on the migrated file, and what was written since the deploy is lost",
    );
  });

  test("the command's description says what notOurs is", () => {
    const command = buildCli(noChain).commands.find((c) => c.name() === "db:rehearse");
    expect(command?.description()).toContain(
      "notOurs lists the tables of Litestream, the backup service (their names start with _litestream_), that only the copy holds and whose definition the migration left as it was: they are not this build's, so they are not compared as schema.",
    );
    expect(command?.description()).toContain(
      "Their rows are still counted and their content still compared.",
    );
  });
});

describe("the live database", () => {
  test("its path is refused before anything is opened, and the file keeps its bytes", async () => {
    const live = join(liveDir, "legalbody.db");
    seededFile("6470356c", live);
    const bytes = readFileSync(live);

    expect(await refusal(live)).toBe(LIVE_DATABASE_REFUSAL);
    // Another spelling of the same path, and another name for the same file.
    expect(await refusal(relative(process.cwd(), live))).toBe(LIVE_DATABASE_REFUSAL);
    const link = join(dir, "link.db");
    symlinkSync(live, link);
    expect(await refusal(link)).toBe(LIVE_DATABASE_REFUSAL);

    expect(readFileSync(live).equals(bytes)).toBe(true);
    expect(printed).toEqual([]);
    expect(LIVE_DATABASE_REFUSAL).toBe(
      "db:rehearse works on a copy: this path is the live database",
    );
  });

  test("the live path is refused even where no file is there yet", async () => {
    expect(await refusal(join(liveDir, "legalbody.db"))).toBe(LIVE_DATABASE_REFUSAL);
  });

  test("a path with no file is refused, and no database is made there", async () => {
    const missing = join(dir, "missing.db");
    expect(await refusal(missing)).toBe(`refusing: there is no database file at ${missing}`);
    expect(() => readFileSync(missing)).toThrow();
  });
});
