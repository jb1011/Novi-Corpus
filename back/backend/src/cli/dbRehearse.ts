import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type Database from "better-sqlite3";
import type { Command } from "commander";
import { migrate, openDatabase } from "../persistence/db";
import { operatorConfig, print, refuse } from "./operator";

/**
 * `db:rehearse <copy>`: THE MIGRATION OF THIS BUILD, RUN ON A COPY OF A DATABASE FILE before it
 * runs on the deployment's own. It opens the copy as the API opens its file (`openDatabase`:
 * foreign keys on), counts the rows of every table, runs `migrate`, counts them again, and prints
 * one JSON object:
 *
 *  - `tables`: per table, the rows it held `before` and holds `after`; a table `migrate` created
 *    has no `before`, one it dropped no `after`;
 *  - `rebuilt`: the tables `migrate` rebuilt in place (`tableRebuild.ts`), in the order it rebuilt
 *    them; empty when the copy was in this build's shape already;
 *  - `accountsBackfilled`, `credentialsWithoutWallet` and `quotesWithoutPayer`: the counts of the
 *    backfill of the accounts (`backfillAccounts`): the accounts it opened, the API keys, passkeys
 *    and link codes left with no wallet, and the formation quotes left with no payer. Null when the
 *    copy had been backfilled before;
 *  - `foreignKeyCheck`: every row `PRAGMA foreign_key_check` finds after `migrate`;
 *  - `integrityCheck`: `ok`, or what `PRAGMA integrity_check` reports.
 *
 * It exits 1 when a table that existed before holds another number of rows after, when the
 * foreign key check finds a row, or when the integrity check is not `ok`. The rows of `meta` are
 * reported and not compared: a healthy run adds a key there for each one-shot step it takes. The
 * copy is changed:
 * that is the point, and why the command refuses, before it opens anything, the path of the
 * deployment's own database (`cfg.dbPath`, or another name for the same file). It writes nothing
 * else and never opens the live database.
 */

export const LIVE_DATABASE_REFUSAL = "db:rehearse works on a copy: this path is the live database";

export type RehearsalReport = {
  tables: Record<string, { before?: number; after?: number }>;
  rebuilt: string[];
  accountsBackfilled: number | null;
  credentialsWithoutWallet: number | null;
  quotesWithoutPayer: number | null;
  foreignKeyCheck: unknown[];
  integrityCheck: "ok" | string[];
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

/** The rows of every table but SQLite's own, by name. */
function rowCounts(db: Database.Database): Map<string, number> {
  const names = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
        ORDER BY name`,
    )
    .pluck()
    .all() as string[];
  return new Map(
    names.map((name) => [
      name,
      db
        .prepare(`SELECT count(*) FROM "${name.replaceAll('"', '""')}"`)
        .pluck()
        .get() as number,
    ]),
  );
}

/** `migrate` on `db`, with what it changed and what it left. */
export function rehearse(db: Database.Database): RehearsalReport {
  const before = rowCounts(db);
  const { accountsBackfill, rebuilt } = migrate(db);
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
  const integrity = db.pragma("integrity_check", { simple: false }) as {
    integrity_check: string;
  }[];
  const messages = integrity.map((r) => r.integrity_check);
  return {
    tables,
    rebuilt,
    accountsBackfilled: accountsBackfill?.accounts ?? null,
    credentialsWithoutWallet: accountsBackfill?.credentialsWithoutWallet ?? null,
    quotesWithoutPayer: accountsBackfill?.quotesWithoutPayer ?? null,
    foreignKeyCheck: db.pragma("foreign_key_check") as unknown[],
    integrityCheck: messages.length === 1 && messages[0] === "ok" ? "ok" : messages,
  };
}

/** The tables whose rows are reported and never compared: `meta` gains a key at each one-shot
 *  step a healthy run takes. */
const NOT_COMPARED = new Set(["meta"]);

/** The exit rule: a count that moved, a dangling key, or a file that is not intact. */
export function rehearsalFailed(report: RehearsalReport): boolean {
  const moved = Object.entries(report.tables).some(
    ([name, t]) => !NOT_COMPARED.has(name) && t.before !== undefined && t.after !== t.before,
  );
  return moved || report.foreignKeyCheck.length > 0 || report.integrityCheck !== "ok";
}

export function registerDbRehearseCommand(program: Command): void {
  program
    .command("db:rehearse")
    .argument("<copy>", "a copy of the database file (SQLite's .backup), never the live file")
    .description(
      "run this build's migrate on a COPY of a database file and print, per table, the rows before and after, the tables rebuilt, the counts of the accounts' backfill, the foreign key check and the integrity check. Exits 1 when a count moved (meta's aside), a key dangles or the file is not intact. Refuses the deployment's own database",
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
