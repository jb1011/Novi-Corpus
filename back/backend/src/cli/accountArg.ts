import type Database from "better-sqlite3";
import { checksumAddress } from "viem";
import { type AccountId, NEW_ACCOUNT_ID, hasAddressShape } from "../accounts/accountId";
import { type AccountRepository, SqliteAccountRepository } from "../persistence/accountRepository";
import { hasTables, refuse } from "./operator";

/**
 * THE ACCOUNT AN OPERATOR NAMES, on every command that takes one: by its id, or by a wallet it
 * holds or held (`accounts` and `account_wallets`, `accountRepository.ts`).
 *
 * A value in the shape of an address (`0x` and 40 hex digits, any letter case) is read as a
 * wallet: the account that holds it now, else the account of the latest row that names it, ended
 * or not. So an account of before, whose id is its first wallet, is found by that address in any
 * spelling. A value in the shape of a new id (`acct_` and 32 lower-case hex digits) is read as an
 * id. Anything else is neither.
 *
 * The three refusals go through the commands' `refuse`, so they print as `refusing: ...`. A command
 * builds the repository it resolves with through `accountRepositoryOf`, which refuses first, with
 * one sentence, on a database the API of this build has not migrated yet.
 */

/** What makes the tables a command does not find: the operator's commands never migrate. */
export const START_ONCE = "start the API of this build once, then run this again";

/** The accounts' own tables, which `migrate` makes together. */
const ACCOUNTS_OWN_TABLES = ["accounts", "account_wallets", "auth_sessions"] as const;

/**
 * The account repository of `db`, for a command that names an account. Before the repository is
 * built (its statements read the accounts' tables), a database without those tables is refused:
 * the operator's commands never migrate, and the API of this build makes them at its start.
 */
export function accountRepositoryOf(db: Database.Database): SqliteAccountRepository {
  if (!hasTables(db, ACCOUNTS_OWN_TABLES))
    refuse(`the accounts tables are not here yet: ${START_ONCE}`);
  return new SqliteAccountRepository(db);
}

/** The help of every option or argument that takes an account. */
export const ACCOUNT_ARG_HELP = "the account: its id, or a wallet it holds or held";

export function resolveAccountArg(accounts: AccountRepository, value: string): AccountId {
  if (hasAddressShape(value)) {
    const account = accounts.findByCurrentWallet(value) ?? accounts.findByWalletEver(value);
    if (account === undefined) refuse(`no account holds the wallet ${checksumAddress(value)}`);
    return account.accountId;
  }
  if (NEW_ACCOUNT_ID.test(value)) {
    const account = accounts.find(value);
    if (account === undefined) refuse(`no account ${value}`);
    return account.accountId;
  }
  return refuse(`${value} is neither a wallet address nor an account id`);
}
