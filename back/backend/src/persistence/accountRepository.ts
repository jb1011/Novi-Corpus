import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import {
  type AccountId,
  accountIdFromStored,
  accountIdLower,
  hasAddressShape,
  newAccountId,
} from "../accounts/accountId";

/**
 * THE ACCOUNTS AND THEIR WALLETS (`accounts` and `account_wallets` in db.ts, whose triggers hold
 * the rules whatever writes them): an account is found by its id or by a wallet it holds or held,
 * and opened at the first sign-in of a wallet no account holds, or by an operator who names one.
 *
 * A wallet is stored checksummed and compared in lower case. A value that is not an address, or
 * not an account id, makes every finder answer `undefined`, `[]` or `false`, never a throw. An
 * account id is read in any spelling a table keeps (`accountIdFromStored`).
 *
 * A wallet's standing is read from its LATEST row (the highest `wallet_row_id`): current, it is
 * that account's; ended as `retired`, `recovery` or `screening`, it stays tied to that account for
 * good; ended as `account_closed`, or never held, it is free.
 *
 * An account is closed when its `closed_at` is set, once (the table refuses any other change of
 * the row): the table then ends every current wallet of it as `account_closed`. This repository
 * reads `closed_at` and never writes it.
 */

export interface Account {
  accountId: AccountId;
  origin: "backfill" | "sign_in" | "operator";
  createdAt: number;
  /** When the account was closed, unix milliseconds; null while it is open. */
  closedAt: number | null;
}
export type WalletProof =
  | "backfill"
  | "sign_in"
  | "operator"
  | "statement"
  | "chain_backed"
  | "recovery";
export type WalletEndReason = "retired" | "recovery" | "screening" | "account_closed";
export interface AccountWallet {
  accountId: AccountId;
  wallet: Address;
  provenBy: WalletProof;
  startedAt: number;
  endedAt: number | null;
  endReason: WalletEndReason | null;
}

export interface AccountRepository {
  find(accountId: string): Account | undefined;
  /** The account that holds `wallet` now. */
  findByCurrentWallet(wallet: string): Account | undefined;
  /** The account of the latest row that names `wallet`, ended or not. */
  findByWalletEver(wallet: string): Account | undefined;
  /** Every wallet row of the account, oldest first. */
  wallets(accountId: string): AccountWallet[];
  currentWallets(accountId: string): AccountWallet[];
  holdsCurrent(accountId: string, wallet: string): boolean;
  /**
   * True when the wallet's latest row ended as `retired`, `recovery` or `screening`: tied to that
   * account for good, it no longer signs in. `screening` counts as `retired` does, and the answer
   * does not say which it was. A current wallet, one whose account was closed, one never held, or
   * a value that is not an address: false.
   */
  isRetired(wallet: string): boolean;
  /**
   * The account of a wallet that signs in: found, or opened with this wallet as its first. A wallet
   * `isRetired` answers true for is refused as `wallet_retired`, one that ended as `screening`
   * included: the refusal does not say why.
   */
  openForSignIn(
    wallet: Address,
    atMs: number,
  ): { account: Account; opened: boolean } | { refused: "wallet_retired" };
  /** The account of a wallet an operator names: found (ever), or opened. It does not look whether
   *  the address holds a contract's code: the caller must, before it opens an account. */
  openForOperator(wallet: Address, atMs: number): { account: Account; opened: boolean };
  /**
   * Ends a current wallet of the account, as `retired`, `recovery` or `screening`: true once, false
   * for a wallet the account does not hold now. A wallet ends as `screening` once an operator has
   * confirmed that it fails the sanctions screening: a first hit ends nothing. The account's last
   * current wallet can end as `screening`, and the account then holds none; as `retired` or
   * `recovery` it throws the table's own error, `account_wallets: an account keeps one wallet that
   * can sign in`, and ends nothing.
   */
  endWallet(
    accountId: AccountId,
    wallet: Address,
    reason: "retired" | "recovery" | "screening",
    atMs: number,
  ): boolean;
}

interface AccountRow {
  account_id: string;
  origin: Account["origin"];
  created_at: number;
  closed_at: number | null;
}

interface WalletRow {
  wallet_row_id: number;
  account_id: string;
  wallet: string;
  proven_by: WalletProof;
  started_at: number;
  ended_at: number | null;
  end_reason: WalletEndReason | null;
}

const toAccount = (r: AccountRow): Account => ({
  accountId: r.account_id as AccountId,
  origin: r.origin,
  createdAt: r.created_at,
  closedAt: r.closed_at,
});

const toWallet = (r: WalletRow): AccountWallet => ({
  accountId: r.account_id as AccountId,
  wallet: r.wallet as Address,
  provenBy: r.proven_by,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  endReason: r.end_reason,
});

/** The lower-case form a wallet is compared in, or null for a value that is not an address. */
const walletKey = (value: unknown): string | null =>
  hasAddressShape(value) ? value.toLowerCase() : null;

/** The origin of a new account, and the proof of its first wallet: one word for both. */
type Opener = "sign_in" | "operator";

export class SqliteAccountRepository implements AccountRepository {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      // In lower case, which the index of one spelling serves: a legacy id is found whatever
      // letter case its row keeps.
      find: db.prepare(
        `SELECT account_id, origin, created_at, closed_at FROM accounts
          WHERE lower(account_id) = ?`,
      ),
      current: db.prepare(
        `SELECT a.account_id, a.origin, a.created_at, a.closed_at
           FROM account_wallets w JOIN accounts a ON a.account_id = w.account_id
          WHERE lower(w.wallet) = ? AND w.ended_at IS NULL`,
      ),
      latest: db.prepare(
        `SELECT * FROM account_wallets WHERE lower(wallet) = ?
          ORDER BY wallet_row_id DESC LIMIT 1`,
      ),
      wallets: db.prepare(
        "SELECT * FROM account_wallets WHERE account_id = ? ORDER BY wallet_row_id",
      ),
      currentWallets: db.prepare(
        `SELECT * FROM account_wallets WHERE account_id = ? AND ended_at IS NULL
          ORDER BY wallet_row_id`,
      ),
      holds: db.prepare(
        `SELECT 1 FROM account_wallets
          WHERE account_id = ? AND lower(wallet) = ? AND ended_at IS NULL`,
      ),
      insertAccount: db.prepare(
        "INSERT INTO accounts (account_id, origin, created_at) VALUES (?, ?, ?)",
      ),
      insertWallet: db.prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         VALUES (?, ?, ?, ?)`,
      ),
      end: db.prepare(
        `UPDATE account_wallets SET ended_at = ?, end_reason = ?
          WHERE account_id = ? AND lower(wallet) = ? AND ended_at IS NULL`,
      ),
    };
  }

  find(accountId: string): Account | undefined {
    const id = accountIdFromStored(accountId);
    if (id === null) return undefined;
    const row = this.stmts.find.get(accountIdLower(id)) as AccountRow | undefined;
    return row === undefined ? undefined : toAccount(row);
  }

  findByCurrentWallet(wallet: string): Account | undefined {
    const key = walletKey(wallet);
    if (key === null) return undefined;
    const row = this.stmts.current.get(key) as AccountRow | undefined;
    return row === undefined ? undefined : toAccount(row);
  }

  findByWalletEver(wallet: string): Account | undefined {
    const key = walletKey(wallet);
    if (key === null) return undefined;
    const latest = this.stmts.latest.get(key) as WalletRow | undefined;
    return latest === undefined ? undefined : this.accountOf(latest.account_id);
  }

  wallets(accountId: string): AccountWallet[] {
    const id = accountIdFromStored(accountId);
    if (id === null) return [];
    return (this.stmts.wallets.all(id) as WalletRow[]).map(toWallet);
  }

  currentWallets(accountId: string): AccountWallet[] {
    const id = accountIdFromStored(accountId);
    if (id === null) return [];
    return (this.stmts.currentWallets.all(id) as WalletRow[]).map(toWallet);
  }

  holdsCurrent(accountId: string, wallet: string): boolean {
    const id = accountIdFromStored(accountId);
    const key = walletKey(wallet);
    if (id === null || key === null) return false;
    return this.stmts.holds.get(id, key) !== undefined;
  }

  isRetired(wallet: string): boolean {
    const key = walletKey(wallet);
    if (key === null) return false;
    const latest = this.stmts.latest.get(key) as WalletRow | undefined;
    return (
      latest !== undefined && latest.ended_at !== null && latest.end_reason !== "account_closed"
    );
  }

  openForSignIn(
    wallet: Address,
    atMs: number,
  ): { account: Account; opened: boolean } | { refused: "wallet_retired" } {
    const address = getAddress(wallet);
    return this.db
      .transaction(() => {
        const latest = this.latestOf(address);
        if (latest !== undefined && latest.ended_at === null)
          return { account: this.accountOf(latest.account_id), opened: false };
        if (latest !== undefined && latest.end_reason !== "account_closed")
          return { refused: "wallet_retired" as const };
        return { account: this.open(address, "sign_in", atMs), opened: true };
      })
      .immediate();
  }

  openForOperator(wallet: Address, atMs: number): { account: Account; opened: boolean } {
    const address = getAddress(wallet);
    return this.db
      .transaction(() => {
        const latest = this.latestOf(address);
        if (latest !== undefined && latest.end_reason !== "account_closed")
          return { account: this.accountOf(latest.account_id), opened: false };
        return { account: this.open(address, "operator", atMs), opened: true };
      })
      .immediate();
  }

  endWallet(
    accountId: AccountId,
    wallet: Address,
    reason: "retired" | "recovery" | "screening",
    atMs: number,
  ): boolean {
    const id = accountIdFromStored(accountId);
    const key = walletKey(wallet);
    if (id === null || key === null) return false;
    return this.stmts.end.run(atMs, reason, id, key).changes === 1;
  }

  /** The latest row that names the wallet, ended or not. */
  private latestOf(address: Address): WalletRow | undefined {
    return this.stmts.latest.get(address.toLowerCase()) as WalletRow | undefined;
  }

  /** The account a wallet row names: there is one, by the row's foreign key. */
  private accountOf(accountId: string): Account {
    const row = this.stmts.find.get(accountId.toLowerCase()) as AccountRow | undefined;
    if (row === undefined) throw new Error(`accounts: no account ${accountId}`);
    return toAccount(row);
  }

  /** A new account with `address` as its first wallet, both written by `by`. */
  private open(address: Address, by: Opener, atMs: number): Account {
    const accountId = newAccountId();
    this.stmts.insertAccount.run(accountId, by, atMs);
    this.stmts.insertWallet.run(accountId, address, by, atMs);
    return { accountId, origin: by, createdAt: atMs, closedAt: null };
  }
}
