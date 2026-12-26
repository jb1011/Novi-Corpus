/**
 * `db:rehearse <copy>`: this build's `migrate` on a copy of a database file, with every table's
 * rows before and after, the tables rebuilt, the foreign key check and the integrity check, in one
 * JSON object. It exits 1 when a count moved, a key dangles or the file is not intact, and refuses
 * the deployment's own database before it opens anything.
 *
 * The copies are the three earlier shapes (`earlierShapeDb`), seeded (`seedEarlierShape`), written
 * to a file. The live database is the one the configuration names, in its own data directory.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  LIVE_DATABASE_REFUSAL,
  type RehearsalReport,
  rehearsalFailed,
} from "../../src/cli/dbRehearse";
import { buildCli } from "../../src/cli/index";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  EARLIER_SHAPES,
  type EarlierShape,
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
      "accountsBackfilled",
      "credentialsWithoutWallet",
      "quotesWithoutPayer",
      "foreignKeyCheck",
      "integrityCheck",
    ]);
    // The six tables this build rebuilds, in the order `migrate` rebuilds them: those the shape
    // holds. A shape without the presence checks gets that table new, in its lasting shape.
    expect(report.rebuilt).toEqual(REBUILT.filter((t) => !tablesNewTo(shape).includes(t)));
    expect(report.rebuilt).toHaveLength(shape === "6470356c" ? 6 : 5);
    expect(report.accountsBackfilled).toBe(accountsOf(seeded));
    expect(report.credentialsWithoutWallet).toBe(0);
    expect(report.quotesWithoutPayer).toBe(0);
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

describe("the exit rule", () => {
  /** A report with every check passed and `tables` as given. */
  const reportWith = (tables: RehearsalReport["tables"]): RehearsalReport => ({
    tables,
    rebuilt: [],
    accountsBackfilled: 0,
    credentialsWithoutWallet: 0,
    quotesWithoutPayer: 0,
    foreignKeyCheck: [],
    integrityCheck: "ok",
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
