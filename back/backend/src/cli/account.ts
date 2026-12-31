import type Database from "better-sqlite3";
import type { Command } from "commander";
import { type AccountId, accountIdLower } from "../accounts/accountId";
import { ACCOUNT_TABLES, accountRowsWhere } from "../accounts/accountTables";
import type { Config } from "../config/env";
import { opsLog } from "../observability/opsLog";
import {
  SqliteScreeningRepository,
  type SubjectRef,
  type SubjectState,
} from "../persistence/screeningRepository";
import { SqliteSessionStore } from "../persistence/sessionStore";
import { screeningReadOf } from "../screening/wiring";
import { ACCOUNT_ARG_HELP, START_ONCE, accountRepositoryOf, resolveAccountArg } from "./accountArg";
import { hasTables, osUser, parseReason, print, refuse, withDatabase } from "./operator";

/**
 * THE OPERATOR'S COMMANDS OVER ONE ACCOUNT, named by its id or by a wallet it holds or held
 * (`resolveAccountArg`):
 *
 *  - `account:show` prints the account (its id, its origin, when it was opened, and when it was
 *    closed, null while it is open), every wallet it holds or held, oldest first, with its start,
 *    its end and why, how it was proven and its screening, the number of its open sessions, and
 *    how many rows each table that keeps an account id (`ACCOUNT_TABLES`) holds under it, under
 *    the entry's condition, the tables with none left out. A table this database does not have yet
 *    is named instead (`tablesNotHere`), with what makes it. A wallet's screening is its state as
 *    this deployment's doors read it (`subjectState`: `clear`, `pending`, `under_review` or
 *    `not_served`), read from the screenings under the account, the kind `wallet` and the
 *    address, on this deployment's environment; `none` when no screening of that wallet under the
 *    account was ever written there. It builds no screener, so it reads on a deployment whose
 *    provider is a paid one. It writes nothing and no ops line, and prints no name, no email, no
 *    key, no token and no session id.
 *  - `account:sessions-end` ends every open session of the account (not ended, not expired), as
 *    ended by an `operator`. `--reason` is required, held to the operator commands' rule
 *    (`parseReason`), and not blank. Without `--yes` it prints how many are open and ends
 *    nothing. With it: the sessions ended, and one `account_sessions_ended` line with the account
 *    id, their number, the reason and the OS user running the command. From the next request a
 *    token of an ended session counts for nothing; the account's API keys and passkeys are not
 *    touched.
 *
 * An open session is one with no end and an expiry still ahead (`SessionStore.countOpenOf`, the
 * sessions `endAllOf` ends). Every command opens the database itself, through the configuration,
 * prints ONE JSON object and throws on a refusal (`refusing: ...`).
 */

const NOTHING_ENDED = "nothing was written: run the same command with --yes to end them";

/** A wallet's screening as `account:show` prints it: the doors' state, or `none`. */
type WalletScreening = SubjectState | "none";

/**
 * The screening of each of the account's wallets: what the doors of this deployment read, on its
 * environment, with its wallets' max age (`screeningReadOf`, which builds no screener, so a
 * deployment whose provider is a paid one reads it as any other does).
 */
function screeningOf(
  db: Database.Database,
  cfg: Config,
  accountId: AccountId,
): (wallet: string) => WalletScreening {
  const { environment, maxAgeMs } = screeningReadOf(cfg);
  const repo = new SqliteScreeningRepository(db);
  const nowMs = Date.now();
  return (wallet) => {
    const ref: SubjectRef = { tenantId: accountId, kind: "wallet", key: wallet.toLowerCase() };
    // No verdict on this deployment's environment: nothing was ever written for this wallet of
    // the account here (a hit is a verdict, so a held wallet has one). A verdict of the other
    // environment is not this deployment's.
    if (repo.latestScreened(ref, environment) === undefined) return "none";
    return repo.subjectState(ref, environment, nowMs, maxAgeMs.wallet);
  };
}

/** The rows each `ACCOUNT_TABLES` column holds under the account, in either spelling it keeps,
 *  under the entry's condition; the columns with none left out. The commands never migrate, so a
 *  build that was installed and not started yet finds a database without its newest tables: those
 *  are skipped and named. */
function rowsOf(
  db: Database.Database,
  accountId: AccountId,
): { rows: Record<string, number>; tablesNotHere: string[] } {
  const rows: Record<string, number> = {};
  const tablesNotHere = new Set<string>();
  const lower = accountIdLower(accountId);
  for (const entry of ACCOUNT_TABLES) {
    const { table, column } = entry;
    if (!hasTables(db, [table])) {
      tablesNotHere.add(table);
      continue;
    }
    const n = db
      .prepare(
        `SELECT count(*) FROM "${table}" WHERE lower("${column}") = ? AND ${accountRowsWhere(entry)}`,
      )
      .pluck()
      .get(lower) as number;
    if (n > 0) rows[`${table}.${column}`] = n;
  }
  return { rows, tablesNotHere: [...tablesNotHere] };
}

/** What `account:show` prints for the account `value` names. */
export function showAccount(
  db: Database.Database,
  cfg: Config,
  value: string,
): Record<string, unknown> {
  const accounts = accountRepositoryOf(db);
  // One read, so the wallets, the sessions and the rows are of one moment.
  return db.transaction(() => {
    const accountId = resolveAccountArg(accounts, value);
    const account = accounts.find(accountId);
    // Unreachable: the resolver answers an account it found.
    if (account === undefined) throw new Error(`account:show: no account ${accountId}`);
    const screening = screeningOf(db, cfg, accountId);
    const { rows, tablesNotHere } = rowsOf(db, accountId);
    return {
      accountId: account.accountId,
      origin: account.origin,
      createdAt: account.createdAt,
      closedAt: account.closedAt,
      wallets: accounts.wallets(accountId).map((w) => ({
        wallet: w.wallet,
        provenBy: w.provenBy,
        startedAt: w.startedAt,
        endedAt: w.endedAt,
        endReason: w.endReason,
        screening: screening(w.wallet),
      })),
      openSessions: new SqliteSessionStore(db).countOpenOf(
        accountId,
        Math.floor(Date.now() / 1000),
      ),
      rows,
      ...(tablesNotHere.length === 0 ? {} : { tablesNotHere, next: START_ONCE }),
    };
  })();
}

interface SessionsEndOptions {
  reason?: string;
  yes?: boolean;
}

/** `account:sessions-end`: the account's open sessions, counted, or ended with `--yes`. */
export function endAccountSessions(
  db: Database.Database,
  value: string,
  opts: SessionsEndOptions,
): Record<string, unknown> {
  // The operator commands' rule first (`parseReason`), then a value of spaces only is blank.
  const reason = parseReason(opts.reason ?? "");
  if (reason.trim().length === 0) refuse("--reason must not be blank");
  const accountId = resolveAccountArg(accountRepositoryOf(db), value);
  const sessions = new SqliteSessionStore(db);
  const nowSec = Math.floor(Date.now() / 1000);
  if (opts.yes !== true)
    return {
      ended: false,
      accountId,
      openSessions: sessions.countOpenOf(accountId, nowSec),
      next: NOTHING_ENDED,
    };
  // Read before anything is ended: a run that cannot record who ran it ends nothing.
  const operatorOsUser = osUser();
  const ended = sessions.endAllOf(accountId, "operator", nowSec);
  opsLog("account_sessions_ended", { accountId, ended, reason, osUser: operatorOsUser });
  return { ended: true, accountId, sessionsEnded: ended };
}

export function registerAccountCommands(program: Command): void {
  program
    .command("account:show")
    .argument("<wallet-or-account>", ACCOUNT_ARG_HELP)
    .description(
      "show an account: its id, origin and opening, every wallet it holds or held with its start, end, proof and screening, its open sessions, and how many rows each table keeps under it. Never a name, an email or a key. Writes no ops line",
    )
    .action((value: string) =>
      withDatabase((db, _docStoreDir, cfg) => print(showAccount(db, cfg, value))),
    );

  program
    .command("account:sessions-end")
    .argument("<wallet-or-account>", ACCOUNT_ARG_HELP)
    .description(
      "end every open session of an account, as ended by an operator: its tokens count for nothing from the next request (API keys and passkeys are not touched). With --yes, writes one account_sessions_ended ops line; without, prints how many are open and ends nothing",
    )
    .requiredOption("--reason <text>", "why; written in the ops line, so no personal data")
    .option("--yes", "confirm: end the sessions")
    .action((value: string, opts: SessionsEndOptions) =>
      withDatabase((db) => print(endAccountSessions(db, value, opts))),
    );
}
