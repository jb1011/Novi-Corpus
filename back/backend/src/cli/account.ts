import type Database from "better-sqlite3";
import type { Command } from "commander";
import { type AccountId, accountIdLower } from "../accounts/accountId";
import { ACCOUNT_TABLES } from "../accounts/accountTables";
import type { Config } from "../config/env";
import { opsLog } from "../observability/opsLog";
import { SqliteAccountRepository } from "../persistence/accountRepository";
import type { SubjectRef, SubjectState } from "../persistence/screeningRepository";
import { SqliteSessionStore } from "../persistence/sessionStore";
import { screeningWiringOf } from "../screening/wiring";
import { ACCOUNT_ARG_HELP, resolveAccountArg } from "./accountArg";
import { osUser, print, refuse, withDatabase } from "./operator";

/**
 * THE OPERATOR'S COMMANDS OVER ONE ACCOUNT, named by its id or by a wallet it holds or held
 * (`resolveAccountArg`):
 *
 *  - `account:show` prints the account (its id, its origin, when it was opened), every wallet it
 *    holds or held, oldest first, with its start, its end and why, how it was proven and its
 *    screening, the number of its open sessions, and how many rows each table that keeps an
 *    account id (`ACCOUNT_TABLES`) holds under it, the tables with none left out. A wallet's
 *    screening is its state as this deployment's doors read it (`subjectState`: `clear`,
 *    `pending`, `under_review` or `not_served`), read from the screenings under the account, the
 *    kind `wallet` and the address; `none` when no screening of that wallet under the account was
 *    ever written. It writes nothing and no ops line, and prints no name, no email, no key, no
 *    token and no session id.
 *  - `account:sessions-end` ends every open session of the account (not ended, not expired), as
 *    ended by an `operator`. `--reason` is required and not blank. Without `--yes` it prints how
 *    many are open and ends nothing. With it: the sessions ended, and one `account_sessions_ended`
 *    line with the account id, their number, the reason and the OS user running the command.
 *    From the next request a token of an ended session counts for nothing; the account's API
 *    keys and passkeys are not touched.
 *
 * An open session is one with no end and an expiry still ahead (`SessionStore.countOpenOf`, the
 * sessions `endAllOf` ends). Every command opens the database itself, through the configuration,
 * prints ONE JSON object and throws on a refusal (`refusing: ...`).
 */

const NOTHING_ENDED = "nothing was written: run the same command with --yes to end them";

/** A wallet's screening as `account:show` prints it: the doors' state, or `none`. */
type WalletScreening = SubjectState | "none";

/** The screening of each of the account's wallets: what the doors of this deployment read. */
function screeningOf(
  db: Database.Database,
  cfg: Config,
  accountId: AccountId,
): (wallet: string) => WalletScreening {
  const screening = screeningWiringOf(cfg, db);
  const nowMs = (screening.now ?? Date.now)();
  return (wallet) => {
    const ref: SubjectRef = { tenantId: accountId, kind: "wallet", key: wallet.toLowerCase() };
    // No verdict of either deployment: nothing was ever written for this wallet of the account
    // (a hit is a verdict, so a held wallet has one).
    const never =
      screening.repo.latestScreened(ref, "sandbox") === undefined &&
      screening.repo.latestScreened(ref, "production") === undefined;
    if (never) return "none";
    return screening.repo.subjectState(
      ref,
      screening.environment,
      nowMs,
      screening.maxAgeMs.wallet,
    );
  };
}

/** The rows each `ACCOUNT_TABLES` column holds under the account, in either spelling it keeps;
 *  the columns with none left out. */
function rowsOf(db: Database.Database, accountId: AccountId): Record<string, number> {
  const rows: Record<string, number> = {};
  const lower = accountIdLower(accountId);
  for (const { table, column } of ACCOUNT_TABLES) {
    const n = db
      .prepare(`SELECT count(*) FROM "${table}" WHERE lower("${column}") = ?`)
      .pluck()
      .get(lower) as number;
    if (n > 0) rows[`${table}.${column}`] = n;
  }
  return rows;
}

/** What `account:show` prints for the account `value` names. */
export function showAccount(
  db: Database.Database,
  cfg: Config,
  value: string,
): Record<string, unknown> {
  const accounts = new SqliteAccountRepository(db);
  // One read, so the wallets, the sessions and the rows are of one moment.
  return db.transaction(() => {
    const accountId = resolveAccountArg(accounts, value);
    const account = accounts.find(accountId);
    // Unreachable: the resolver answers an account it found.
    if (account === undefined) throw new Error(`account:show: no account ${accountId}`);
    const screening = screeningOf(db, cfg, accountId);
    return {
      accountId: account.accountId,
      origin: account.origin,
      createdAt: account.createdAt,
      wallets: accounts.wallets(accountId).map((w) => ({
        wallet: w.wallet,
        kind: w.kind,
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
      rows: rowsOf(db, accountId),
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
  if (opts.reason === undefined || opts.reason.trim().length === 0)
    refuse("--reason must not be blank");
  const reason = opts.reason;
  const accountId = resolveAccountArg(new SqliteAccountRepository(db), value);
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
