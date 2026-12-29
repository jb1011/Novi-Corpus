/**
 * THE ACCOUNTS, THEIR WALLETS AND THEIR SESSIONS (`accounts`, `account_wallets`, `auth_sessions`):
 * what the tables refuse on their own, whatever writes them, and what the repository answers.
 *
 * A wallet belongs to one account; a row of it only ends, once; a wallet ended because its empty
 * account was closed is free again, one retired, replaced in a recovery or that failed its
 * screening is not; an account keeps one wallet that can sign in, unless its last one fails its
 * screening. A sign-in finds the account of its wallet or opens one; an operator finds the account
 * of a wallet that ever held one.
 *
 * Over a real database. Every address is a placeholder; none is anybody's wallet.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type AccountId, NEW_ACCOUNT_ID, newAccountId } from "../../src/accounts/accountId";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";

/** A placeholder wallet with letters for the checksum to case, in EIP-55. */
const wallet = (n: number): Address =>
  getAddress(`0x${"ab".repeat(18)}${n.toString(16).padStart(4, "0")}`);
const W1 = wallet(1);
const W2 = wallet(2);
const W3 = wallet(3);
/** 20 December 2026 in unix milliseconds, and an hour. */
const T = 1_797_000_000_000;
const HOUR = 3_600_000;

const ONE_ACCOUNT = "account_wallets: a wallet belongs to one account";
const ONLY_ENDS = "account_wallets: a row only ends, once";
const KEEPS_ONE = "account_wallets: an account keeps one wallet that can sign in";
const NEVER_REMOVED = "account_wallets: a row is never removed";
const WRITTEN_ONCE = "accounts: a row is written once";
const NEVER_DELETED = "accounts: a row is never deleted";
const SESSION_ONLY_ENDS = "auth_sessions: a session only ends, once";
const IN_ORDER = "account_wallets: a wallet's rows are written in order";

let db: Database.Database;
let accounts: SqliteAccountRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  accounts = new SqliteAccountRepository(db);
});
afterEach(() => db.close());

// ── Plain SQL, as anything other than the repository would write ──

function addAccount(id: string, origin?: string, createdAt = T): void {
  db.prepare("INSERT INTO accounts (account_id, origin, created_at) VALUES (?, ?, ?)").run(
    id,
    origin ?? (id.startsWith("0x") ? "backfill" : "sign_in"),
    createdAt,
  );
}

function addWallet(
  accountId: string,
  address: string,
  over: { provenBy?: string; startedAt?: number } = {},
): number {
  return Number(
    db
      .prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(accountId, address, over.provenBy ?? "statement", over.startedAt ?? T).lastInsertRowid,
  );
}

/** Closes `accountId` as plain SQL would: the table ends every current wallet of it as `account_closed`. */
function closeAccount(accountId: string, at = T + HOUR): void {
  db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(at, accountId);
}

function endRow(rowId: number, reason: string, at = T + HOUR): void {
  db.prepare("UPDATE account_wallets SET ended_at = ?, end_reason = ? WHERE wallet_row_id = ?").run(
    at,
    reason,
    rowId,
  );
}

/** The row of `address` under `accountId`. */
function rowOf(accountId: string, address: string): number {
  return db
    .prepare("SELECT wallet_row_id FROM account_wallets WHERE account_id = ? AND wallet = ?")
    .pluck()
    .get(accountId, address) as number;
}

/** A new-style account with `first` as its first wallet. */
function accountWith(first: Address): AccountId {
  const id = newAccountId();
  addAccount(id, "sign_in");
  addWallet(id, first, { provenBy: "sign_in" });
  return id;
}

/** A legacy account as the backfill writes one: its wallet's address as its id. */
function legacyAccount(address: Address, createdAt = T): AccountId {
  addAccount(address, "backfill", createdAt);
  addWallet(address, address, { provenBy: "backfill", startedAt: createdAt });
  return address as string as AccountId;
}

/**
 * `w` held twice by a new account beside a second key wallet, `other`: retired, started again
 * there, then the account closed, which ends both current wallets as `account_closed`. Its latest
 * row frees it; an older row of it was retired.
 */
function closedAfterRetired(w: Address, other: Address): AccountId {
  const id = accountWith(other);
  endRow(addWallet(id, w), "retired");
  addWallet(id, w, { startedAt: T + 2 * HOUR });
  closeAccount(id, T + 3 * HOUR);
  return id;
}

const count = (table: string) =>
  db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;

// ── 2.3: the table rules ──

describe("accounts: the rows", () => {
  test("an id of the address shape is a backfill's, and only a backfill's", () => {
    expect(() => addAccount(W1, "sign_in")).toThrow(/CHECK constraint failed/);
    expect(() => addAccount(W1, "operator")).toThrow(/CHECK constraint failed/);
    expect(() => addAccount(newAccountId(), "backfill")).toThrow(/CHECK constraint failed/);
    addAccount(W1, "backfill");
    addAccount(newAccountId(), "sign_in");
    addAccount(newAccountId(), "operator");
    expect(count("accounts")).toBe(3);
  });

  test("an id of neither shape, an unknown origin and a time not in milliseconds are refused", () => {
    for (const id of [
      `acct_${"a".repeat(31)}`,
      `acct_${"A".repeat(32)}`,
      `ACCT_${"a".repeat(32)}`,
      `0x${"a".repeat(39)}`,
      `acct_${"a".repeat(31)}\u00e9`,
      "",
    ])
      expect(() => addAccount(id, "sign_in"), id).toThrow(/CHECK constraint failed/);
    expect(() =>
      db
        .prepare("INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'sign_in', ?)")
        .run(Buffer.from(`acct_${"a".repeat(32)}`), T),
    ).toThrow(/CHECK constraint failed/);
    expect(() => addAccount(newAccountId(), "invited")).toThrow(/CHECK constraint failed/);
    expect(() => addAccount(newAccountId(), "sign_in", 1_797_000_000)).toThrow(
      /CHECK constraint failed/,
    );
    expect(count("accounts")).toBe(0);
  });

  test("a row is written once: no update, no delete, no insert over it", () => {
    const id = accountWith(W1);
    const rowid = db.prepare("SELECT rowid FROM accounts WHERE account_id = ?").pluck().get(id);
    expect(() =>
      db.prepare("UPDATE accounts SET created_at = created_at + 1 WHERE account_id = ?").run(id),
    ).toThrow(WRITTEN_ONCE);
    expect(() =>
      db.prepare("UPDATE accounts SET created_at = created_at WHERE account_id = ?").run(id),
    ).toThrow(WRITTEN_ONCE);
    expect(() => db.prepare("DELETE FROM accounts WHERE account_id = ?").run(id)).toThrow(
      NEVER_DELETED,
    );
    expect(() =>
      db
        .prepare(
          "INSERT OR REPLACE INTO accounts (account_id, origin, created_at) VALUES (?, 'operator', ?)",
        )
        .run(id, T + 1),
    ).toThrow(WRITTEN_ONCE);
    expect(() =>
      db
        .prepare(
          "INSERT OR REPLACE INTO accounts (rowid, account_id, origin, created_at) VALUES (?, ?, 'sign_in', ?)",
        )
        .run(rowid, newAccountId(), T),
    ).toThrow(WRITTEN_ONCE);
    expect(db.prepare("SELECT origin, created_at FROM accounts").all()).toEqual([
      { origin: "sign_in", created_at: T },
    ]);
  });

  test("an id has one spelling: the same legacy id in another letter case is refused", () => {
    const legacy = legacyAccount(W1);
    for (const spelling of [W1.toLowerCase(), `0x${W1.slice(2).toUpperCase()}`]) {
      expect(() => addAccount(spelling, "backfill"), spelling).toThrow(WRITTEN_ONCE);
      // REPLACE would delete the stored spelling to make room for the new one.
      expect(
        () =>
          db
            .prepare(
              "INSERT OR REPLACE INTO accounts (account_id, origin, created_at) VALUES (?, 'backfill', ?)",
            )
            .run(spelling, T + 1),
        spelling,
      ).toThrow(WRITTEN_ONCE);
    }
    // Beneath the insert guard, the index refuses it on its own.
    db.exec("DROP TRIGGER trg_accounts_no_replace");
    expect(() => addAccount(W1.toLowerCase(), "backfill")).toThrow(
      "UNIQUE constraint failed: index 'idx_accounts_one_spelling'",
    );
    expect(db.prepare("SELECT account_id, created_at FROM accounts").all()).toEqual([
      { account_id: legacy, created_at: T },
    ]);
  });
});

describe("account_wallets: one account per wallet", () => {
  test("a second row of one wallet under another account is refused, in any letter case", () => {
    accountWith(W1);
    const other = newAccountId();
    addAccount(other, "sign_in");
    for (const spelling of [W1, W1.toLowerCase(), `0x${W1.slice(2).toUpperCase()}`])
      expect(() => addWallet(other, spelling), spelling).toThrow(ONE_ACCOUNT);
    expect(count("account_wallets")).toBe(1);
  });

  test("the same wallet can start again in its own account after it ended", () => {
    const id = accountWith(W1);
    const second = addWallet(id, W2);
    endRow(second, "retired");
    addWallet(id, W2.toLowerCase(), { startedAt: T + 2 * HOUR });
    expect(
      db
        .prepare(
          "SELECT wallet, ended_at FROM account_wallets WHERE lower(wallet) = ? ORDER BY 1, 2",
        )
        .all(W2.toLowerCase()),
    ).toHaveLength(2);
  });

  test("a wallet ended as account_closed is free for another account; retired or recovery is not", () => {
    const closed = accountWith(W1);
    closeAccount(closed);
    const next = newAccountId();
    addAccount(next, "sign_in");
    addWallet(next, W1, { startedAt: T + HOUR });
    expect(accounts.findByCurrentWallet(W1)?.accountId).toBe(next);

    for (const [reason, tied] of [
      ["retired", W2],
      ["recovery", W3],
    ] as const) {
      const holder = accountWith(wallet(reason === "retired" ? 10 : 11));
      endRow(addWallet(holder, tied), reason);
      const elsewhere = newAccountId();
      addAccount(elsewhere, "sign_in");
      for (const spelling of [tied, tied.toLowerCase()])
        expect(() => addWallet(elsewhere, spelling), `${reason} ${spelling}`).toThrow(ONE_ACCOUNT);
      expect(accounts.findByWalletEver(tied)?.accountId).toBe(holder);
    }
  });

  test("the latest row decides: closed after it was once retired, a wallet is free elsewhere", () => {
    const held = closedAfterRetired(W1, W2);
    const next = newAccountId();
    addAccount(next, "sign_in");
    addWallet(next, W1.toLowerCase(), { startedAt: T + 4 * HOUR });
    expect(accounts.findByCurrentWallet(W1)?.accountId).toBe(next);
    expect(accounts.findByWalletEver(W1)?.accountId).toBe(next);
    expect(accounts.wallets(held).map((w) => [w.wallet, w.endReason])).toEqual([
      [W2, "account_closed"],
      [W1, "retired"],
      [W1, "account_closed"],
    ]);
  });

  test("the latest row decides: retired or recovery after it was once closed, a wallet is not free", () => {
    for (const [reason, tied, key] of [
      ["retired", wallet(20), wallet(21)],
      ["recovery", wallet(30), wallet(31)],
    ] as const) {
      const closed = accountWith(tied);
      closeAccount(closed);
      const holder = accountWith(key);
      const row = addWallet(holder, tied, { startedAt: T + 2 * HOUR });
      // Current there, it is refused under the account it was closed in, as under any other.
      expect(() => addWallet(closed, tied, { startedAt: T + 2 * HOUR }), reason).toThrow(
        ONE_ACCOUNT,
      );
      endRow(row, reason, T + 3 * HOUR);
      const elsewhere = newAccountId();
      addAccount(elsewhere, "sign_in");
      for (const [into, spelling] of [
        [elsewhere, tied],
        [elsewhere, tied.toLowerCase()],
        [closed, tied],
      ] as const)
        expect(
          () => addWallet(into, spelling, { startedAt: T + 4 * HOUR }),
          `${reason} ${spelling}`,
        ).toThrow(ONE_ACCOUNT);
      expect(accounts.findByWalletEver(tied)?.accountId).toBe(holder);
    }
  });

  test("the list holds single keys: no column says a wallet is a contract, and no proof claims one", () => {
    const id = accountWith(W1);
    const columns = db
      .prepare("SELECT name FROM pragma_table_info('account_wallets')")
      .pluck()
      .all();
    expect(columns).toEqual([
      "wallet_row_id",
      "account_id",
      "wallet",
      "proven_by",
      "started_at",
      "ended_at",
      "end_reason",
    ]);
    for (const provenBy of ["contract_claim", "guess"])
      expect(() => addWallet(id, W2, { provenBy }), provenBy).toThrow(/CHECK constraint failed/);
    addWallet(id, W2, { provenBy: "chain_backed" });
    expect(count("account_wallets")).toBe(2);
  });

  test("the zero address, a value that is not an address and a time in seconds are refused", () => {
    const id = newAccountId();
    addAccount(id, "sign_in");
    for (const value of [
      "0x0000000000000000000000000000000000000000",
      `0x${"g".repeat(40)}`,
      W1.slice(0, 41),
      ` ${W1.slice(1)}`,
    ])
      expect(() => addWallet(id, value), value).toThrow(/CHECK constraint failed/);
    expect(() => addWallet(id, W1, { startedAt: 1_797_000_000 })).toThrow(
      /CHECK constraint failed/,
    );
    expect(() => addWallet(newAccountId(), W1)).toThrow(/FOREIGN KEY constraint failed/);
    expect(count("account_wallets")).toBe(0);
  });

  test("an end has both its time and its reason, no earlier than the start", () => {
    const id = accountWith(W1);
    const row = addWallet(id, W2);
    for (const [at, reason] of [
      [T + HOUR, null],
      [null, "retired"],
      [T - 1, "retired"],
      [T + HOUR, "lost"],
    ] as const)
      expect(
        () =>
          db
            .prepare(
              "UPDATE account_wallets SET ended_at = ?, end_reason = ? WHERE wallet_row_id = ?",
            )
            .run(at, reason, row),
        `${at} ${reason}`,
      ).toThrow(/CHECK constraint failed|a row only ends, once/);
    expect(accounts.holdsCurrent(id, W2)).toBe(true);
  });
});

describe("account_wallets: a row only ends, once, and is never removed", () => {
  test("an update that changes anything but the end is refused", () => {
    const id = accountWith(W1);
    const other = accountWith(W3);
    const row = addWallet(id, W2);
    for (const [column, value] of [
      ["account_id", other],
      ["wallet", W2.toLowerCase()],
      ["proven_by", "recovery"],
      ["started_at", T + 1],
      ["wallet_row_id", 999],
    ] as const) {
      expect(
        () =>
          db
            .prepare(
              `UPDATE account_wallets SET ${column} = ?, ended_at = ?, end_reason = 'retired'
                WHERE wallet_row_id = ?`,
            )
            .run(value, T + HOUR, row),
        column,
      ).toThrow(ONLY_ENDS);
      expect(
        () =>
          db
            .prepare(`UPDATE account_wallets SET ${column} = ? WHERE wallet_row_id = ?`)
            .run(value, row),
        column,
      ).toThrow(ONLY_ENDS);
    }
    // No change at all is not an end either.
    expect(() =>
      db.prepare("UPDATE account_wallets SET wallet = wallet WHERE wallet_row_id = ?").run(row),
    ).toThrow(ONLY_ENDS);
    // On the account's only key wallet too: what is refused there is the change, not the end.
    const only = rowOf(other, W3);
    expect(() =>
      db
        .prepare("UPDATE account_wallets SET proven_by = 'recovery' WHERE wallet_row_id = ?")
        .run(only),
    ).toThrow(ONLY_ENDS);
    endRow(row, "retired");
    // An ended row does not end again, nor start again.
    expect(() => endRow(row, "recovery", T + 2 * HOUR)).toThrow(ONLY_ENDS);
    expect(() =>
      db
        .prepare(
          "UPDATE account_wallets SET ended_at = NULL, end_reason = NULL WHERE wallet_row_id = ?",
        )
        .run(row),
    ).toThrow(ONLY_ENDS);
    expect(accounts.wallets(id).map((w) => [w.wallet, w.endReason])).toEqual([
      [W1, null],
      [W2, "retired"],
    ]);
  });

  test("a delete is refused, and so is an insert that would replace a row", () => {
    const id = accountWith(W1);
    const row = addWallet(id, W2);
    expect(() =>
      db.prepare("DELETE FROM account_wallets WHERE wallet_row_id = ?").run(row),
    ).toThrow(NEVER_REMOVED);
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO account_wallets
             (wallet_row_id, account_id, wallet, proven_by, started_at)
           VALUES (?, ?, ?, 'statement', ?)`,
        )
        .run(row, id, W3, T),
    ).toThrow(NEVER_REMOVED);
    // The same wallet again in its own account, while its row is current: REPLACE would delete it.
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO account_wallets (account_id, wallet, proven_by, started_at)
           VALUES (?, ?, 'statement', ?)`,
        )
        .run(id, W2.toLowerCase(), T + 1),
    ).toThrow(NEVER_REMOVED);
    expect(accounts.wallets(id).map((w) => w.wallet)).toEqual([W1, W2]);
  });

  test("the one-wallet rule is read when a row ends, and only then", () => {
    const id = accountWith(W1);
    const only = rowOf(id, W1);
    // With the rule that a row only ends set aside, a change that is not an end passes this one.
    db.exec("DROP TRIGGER trg_account_wallets_only_ends");
    db.prepare("UPDATE account_wallets SET proven_by = 'statement' WHERE wallet_row_id = ?").run(
      only,
    );
    expect(() => endRow(only, "retired")).toThrow(KEEPS_ONE);
    expect(accounts.currentWallets(id).map((w) => [w.wallet, w.provenBy])).toEqual([
      [W1, "statement"],
    ]);
  });

  test("ending the only wallet that signs in is refused; closing the account is not", () => {
    const id = accountWith(W1);
    const first = rowOf(id, W1);
    for (const reason of ["retired", "recovery"])
      expect(() => endRow(first, reason), reason).toThrow(KEEPS_ONE);
    // With a second key wallet current, the first may end.
    const second = addWallet(id, W3);
    endRow(first, "retired");
    expect(() => endRow(second, "recovery")).toThrow(KEEPS_ONE);
    closeAccount(id);
    expect(accounts.currentWallets(id).map((w) => w.wallet)).toEqual([]);
    expect(accounts.wallets(id).map((w) => [w.wallet, w.endReason])).toEqual([
      [W1, "retired"],
      [W3, "account_closed"],
    ]);
  });
});

describe("account_wallets: a wallet's rows are written in order", () => {
  /** A row of `address` under `accountId` with the row id `rowId`, as plain SQL can name one. */
  function addWalletAt(rowId: number, accountId: string, address: string, startedAt = T): void {
    db.prepare(
      `INSERT INTO account_wallets (wallet_row_id, account_id, wallet, proven_by, started_at)
       VALUES (?, ?, ?, 'statement', ?)`,
    ).run(rowId, accountId, address, startedAt);
  }
  const rowIdsOf = (address: string) =>
    db
      .prepare("SELECT wallet_row_id FROM account_wallets WHERE lower(wallet) = ? ORDER BY 1")
      .pluck()
      .all(address.toLowerCase());

  test("a row below a row of the same wallet is refused, under the same account and under another", () => {
    // Under the same account: W2 at row 10, retired, then a row of it below 10.
    const id = accountWith(W1);
    addWalletAt(10, id, W2);
    endRow(10, "retired");
    for (const spelling of [W2, W2.toLowerCase()])
      expect(() => addWalletAt(5, id, spelling, T + 2 * HOUR), spelling).toThrow(IN_ORDER);
    expect(rowIdsOf(W2)).toEqual([10]);

    // Under another account: W3 at row 20, freed when its empty account was closed, so the rule of
    // one account lets a row of it start elsewhere; below 20 it is still refused.
    const closed = accountWith(wallet(4));
    addWalletAt(20, closed, W3);
    closeAccount(closed);
    const next = accountWith(wallet(5));
    expect(() => addWalletAt(15, next, W3, T + 2 * HOUR)).toThrow(IN_ORDER);
    expect(rowIdsOf(W3)).toEqual([20]);
    // Above it, the same row is taken.
    addWallet(next, W3, { startedAt: T + 2 * HOUR });
    expect(accounts.findByCurrentWallet(W3)?.accountId).toBe(next);
  });

  test("a row id below the table's highest is taken for a wallet with no higher row", () => {
    const id = accountWith(W1);
    addWalletAt(10, id, W2);
    addWalletAt(7, id, W3);
    expect(rowIdsOf(W3)).toEqual([7]);
    expect(accounts.currentWallets(id).map((w) => w.wallet)).toEqual([W1, W3, W2]);
  });

  test("the repository's own rows are written as before", () => {
    const id = accountWith(W1);
    addWalletAt(10, id, W2);
    closeAccount(id);
    // A wallet freed at row 10 opens a new account at the next row; a new wallet opens one too.
    const reopened = accounts.openForSignIn(W2, T + 2 * HOUR);
    if (!("account" in reopened)) throw new Error("refused");
    expect(reopened.opened).toBe(true);
    expect(rowIdsOf(W2)).toEqual([10, 11]);
    expect(accounts.openForOperator(W3, T + 2 * HOUR).opened).toBe(true);
    const fresh = accounts.openForSignIn(wallet(6), T + 3 * HOUR);
    expect("account" in fresh && fresh.opened).toBe(true);
    expect(count("account_wallets")).toBe(5);
  });
});

describe("auth_sessions", () => {
  const SID = "0123456789abcdef0123456789abcdef";
  const S = 1_797_000_000;
  const session = (accountId: string, over: Record<string, unknown> = {}) =>
    db
      .prepare(
        `INSERT INTO auth_sessions (session_id, account_id, wallet, issued_at, expires_at)
         VALUES (@sid, @account, @wallet, @issued, @expires)`,
      )
      .run({ sid: SID, account: accountId, wallet: W1, issued: S, expires: S + 3600, ...over });

  test("a session names an account, a wallet and its times, and only ends, once", () => {
    const id = accountWith(W1);
    for (const over of [
      { sid: SID.toUpperCase() },
      { sid: SID.slice(1) },
      { wallet: "not-a-wallet" },
      { issued: S * 1000 },
      { expires: S },
    ])
      expect(() => session(id, over), JSON.stringify(over)).toThrow(/CHECK constraint failed/);
    expect(() => session(newAccountId())).toThrow(/FOREIGN KEY constraint failed/);
    session(id);
    const end = (at: number | null, reason: string | null) =>
      db
        .prepare("UPDATE auth_sessions SET ended_at = ?, end_reason = ? WHERE session_id = ?")
        .run(at, reason, SID);
    expect(() => end(S + 10, "expired")).toThrow(/CHECK constraint failed/);
    expect(() =>
      db
        .prepare("UPDATE auth_sessions SET expires_at = expires_at + 1 WHERE session_id = ?")
        .run(SID),
    ).toThrow(SESSION_ONLY_ENDS);
    expect(() =>
      db
        .prepare(
          "UPDATE auth_sessions SET wallet = ?, ended_at = ?, end_reason = 'signed_out' WHERE session_id = ?",
        )
        .run(W2, S + 10, SID),
    ).toThrow(SESSION_ONLY_ENDS);
    end(S + 10, "signed_out");
    expect(() => end(S + 20, "operator")).toThrow(SESSION_ONLY_ENDS);
    expect(() => end(null, null)).toThrow(SESSION_ONLY_ENDS);
    expect(db.prepare("SELECT ended_at, end_reason FROM auth_sessions").get()).toEqual({
      ended_at: S + 10,
      end_reason: "signed_out",
    });
  });
});

// ── 2.4: the methods ──

describe("openForSignIn", () => {
  test("a new wallet opens an account; the same wallet again finds it", () => {
    const first = accounts.openForSignIn(W1, T);
    if (!("account" in first)) throw new Error("refused");
    expect(first.opened).toBe(true);
    expect(first.account.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(first.account).toEqual({
      accountId: first.account.accountId,
      origin: "sign_in",
      createdAt: T,
      closedAt: null,
    });
    expect(accounts.currentWallets(first.account.accountId)).toEqual([
      {
        accountId: first.account.accountId,
        wallet: W1,
        provenBy: "sign_in",
        startedAt: T,
        endedAt: null,
        endReason: null,
      },
    ]);

    const again = accounts.openForSignIn(W1.toLowerCase() as Address, T + HOUR);
    expect(again).toEqual({ account: first.account, opened: false });
    expect(count("accounts")).toBe(1);
    expect(count("account_wallets")).toBe(1);
  });

  test("the wallet is stored checksummed, whatever spelling it came in", () => {
    const opened = accounts.openForSignIn(W2.toLowerCase() as Address, T);
    if (!("account" in opened)) throw new Error("refused");
    expect(db.prepare("SELECT wallet FROM account_wallets").pluck().get()).toBe(W2);
  });

  test("a wallet of a legacy account finds that account", () => {
    const legacy = legacyAccount(W1, T - HOUR);
    const found = accounts.openForSignIn(W1, T);
    expect(found).toEqual({
      account: { accountId: legacy, origin: "backfill", createdAt: T - HOUR, closedAt: null },
      opened: false,
    });
    expect(count("accounts")).toBe(1);
  });

  test("a wallet ended as retired or recovery is refused, and still names its account", () => {
    for (const [reason, retired] of [
      ["retired", W2],
      ["recovery", W3],
    ] as const) {
      const id = accountWith(retired === W2 ? W1 : wallet(9));
      addWallet(id, retired);
      expect(accounts.endWallet(id, retired, reason, T + HOUR)).toBe(true);

      expect(accounts.openForSignIn(retired, T + 2 * HOUR), reason).toEqual({
        refused: "wallet_retired",
      });
      expect(accounts.holdsCurrent(id, retired)).toBe(false);
      expect(accounts.findByCurrentWallet(retired)).toBeUndefined();
      expect(accounts.findByWalletEver(retired)?.accountId).toBe(id);
      expect(accounts.wallets(id).at(-1)).toMatchObject({
        wallet: retired,
        endedAt: T + HOUR,
        endReason: reason,
      });
    }
    expect(count("accounts")).toBe(2);
  });

  test("a wallet whose only row ended as account_closed opens a NEW account", () => {
    const closed = legacyAccount(W1);
    closeAccount(closed);

    const opened = accounts.openForSignIn(W1, T + 2 * HOUR);
    if (!("account" in opened)) throw new Error("refused");
    expect(opened.opened).toBe(true);
    expect(opened.account.accountId).not.toBe(closed);
    expect(opened.account.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(accounts.findByWalletEver(W1)?.accountId).toBe(opened.account.accountId);
    expect(accounts.findByCurrentWallet(W1)?.accountId).toBe(opened.account.accountId);
    expect(accounts.wallets(closed).map((w) => w.endReason)).toEqual(["account_closed"]);
  });

  test("the latest row decides: a wallet closed after it was once retired opens a NEW account", () => {
    const held = closedAfterRetired(W1, W2);
    const opened = accounts.openForSignIn(W1, T + 4 * HOUR);
    if (!("account" in opened)) throw new Error("refused");
    expect(opened.opened).toBe(true);
    expect(opened.account.accountId).not.toBe(held);
    expect(opened.account.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(accounts.findByWalletEver(W1)?.accountId).toBe(opened.account.accountId);
    expect(accounts.findByCurrentWallet(W1)?.accountId).toBe(opened.account.accountId);
    expect(accounts.wallets(held).map((w) => w.endReason)).toEqual([
      "account_closed",
      "retired",
      "account_closed",
    ]);
  });

  test("the latest row decides: a wallet retired after it was once closed is refused", () => {
    const closed = legacyAccount(W1);
    closeAccount(closed);
    const holder = accountWith(W2);
    addWallet(holder, W1, { startedAt: T + 2 * HOUR });
    expect(accounts.endWallet(holder, W1, "retired", T + 3 * HOUR)).toBe(true);
    expect(accounts.openForSignIn(W1, T + 4 * HOUR)).toEqual({ refused: "wallet_retired" });
    expect(accounts.openForOperator(W1, T + 4 * HOUR)).toEqual({
      account: accounts.find(holder),
      opened: false,
    });
    expect(accounts.findByWalletEver(W1)?.accountId).toBe(holder);
    expect(count("accounts")).toBe(2);
  });

  test("two connections that open one new wallet give one account", () => {
    const dir = mkdtempSync(join(tmpdir(), "accounts-"));
    const path = join(dir, "accounts.db");
    const first = openDatabase(path);
    try {
      migrate(first);
      const second = openDatabase(path);
      try {
        const one = new SqliteAccountRepository(first).openForSignIn(W1, T);
        const two = new SqliteAccountRepository(second).openForSignIn(W1, T + 1);
        if (!("account" in one) || !("account" in two)) throw new Error("refused");
        expect(one.opened).toBe(true);
        expect(two).toEqual({ account: one.account, opened: false });
        expect(second.prepare("SELECT count(*) FROM accounts").pluck().get()).toBe(1);
      } finally {
        second.close();
      }
    } finally {
      first.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("it reads the wallet under the write lock: no other connection writes in between", () => {
    const dir = mkdtempSync(join(tmpdir(), "accounts-"));
    const path = join(dir, "accounts.db");
    const first = openDatabase(path);
    try {
      migrate(first);
      first.pragma("busy_timeout = 0");
      const second = openDatabase(path);
      try {
        // Each read the second connection makes of the wallet table, the first tries a write.
        const attempts: string[] = [];
        const prepare = second.prepare.bind(second);
        vi.spyOn(second, "prepare").mockImplementation(((sql: string) => {
          const stmt = prepare(sql);
          if (!/FROM account_wallets/.test(sql)) return stmt;
          const get = stmt.get.bind(stmt);
          return Object.assign(stmt, {
            get: (...args: unknown[]) => {
              try {
                first.exec("BEGIN IMMEDIATE; ROLLBACK;");
                attempts.push("the other connection got the write lock");
              } catch (e) {
                attempts.push((e as { code?: string }).code ?? String(e));
              }
              return get(...args);
            },
          });
        }) as typeof second.prepare);
        const repo = new SqliteAccountRepository(second);
        repo.openForSignIn(W1, T);
        repo.openForOperator(W2, T);
        expect(attempts.length).toBeGreaterThan(0);
        expect(new Set(attempts)).toEqual(new Set(["SQLITE_BUSY"]));
      } finally {
        second.close();
      }
    } finally {
      first.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("openForOperator", () => {
  test("a new wallet opens an account marked as opened by an operator", () => {
    const opened = accounts.openForOperator(W1, T);
    expect(opened.opened).toBe(true);
    expect(opened.account).toEqual({
      accountId: opened.account.accountId,
      origin: "operator",
      createdAt: T,
      closedAt: null,
    });
    expect(opened.account.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(accounts.wallets(opened.account.accountId)).toEqual([
      {
        accountId: opened.account.accountId,
        wallet: W1,
        provenBy: "operator",
        startedAt: T,
        endedAt: null,
        endReason: null,
      },
    ]);
    expect(accounts.openForOperator(W1, T + 1)).toEqual({ account: opened.account, opened: false });
    expect(accounts.openForSignIn(W1, T + 2)).toEqual({ account: opened.account, opened: false });
  });

  test("a retired wallet finds the account it was retired from; a closed one opens anew", () => {
    const id = accountWith(W1);
    addWallet(id, W2);
    accounts.endWallet(id, W2, "retired", T + HOUR);
    expect(accounts.openForOperator(W2, T + 2 * HOUR)).toEqual({
      account: accounts.find(id),
      opened: false,
    });

    const closed = legacyAccount(W3);
    closeAccount(closed);
    const reopened = accounts.openForOperator(W3, T + 2 * HOUR);
    expect(reopened.opened).toBe(true);
    expect(reopened.account.origin).toBe("operator");
    expect(reopened.account.accountId).not.toBe(closed);
  });

  test("the latest row decides: a wallet closed after it was once retired opens a NEW account", () => {
    const held = closedAfterRetired(W3, wallet(4));
    const opened = accounts.openForOperator(W3, T + 4 * HOUR);
    expect(opened.opened).toBe(true);
    expect(opened.account.origin).toBe("operator");
    expect(opened.account.accountId).not.toBe(held);
    expect(opened.account.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(accounts.findByWalletEver(W3)?.accountId).toBe(opened.account.accountId);
    expect(accounts.findByCurrentWallet(W3)?.accountId).toBe(opened.account.accountId);
  });
});

describe("isRetired", () => {
  test("true when the wallet's latest row ended as retired or recovery; false when current, closed, never held, or not an address", () => {
    const id = accountWith(W1);
    addWallet(id, W2);
    expect(accounts.isRetired(W1)).toBe(false);
    endRow(rowOf(id, W1), "retired");
    expect(accounts.isRetired(W1)).toBe(true);
    expect(accounts.isRetired(W1.toLowerCase())).toBe(true);

    const recovered = accountWith(W3);
    addWallet(recovered, wallet(4));
    endRow(rowOf(recovered, W3), "recovery");
    expect(accounts.isRetired(W3)).toBe(true);

    const closed = accountWith(wallet(5));
    closeAccount(closed);
    expect(accounts.isRetired(wallet(5))).toBe(false);
    // The latest row decides: closed after it was once retired, the wallet is free.
    closedAfterRetired(wallet(6), wallet(7));
    expect(accounts.isRetired(wallet(6))).toBe(false);

    expect(accounts.isRetired(W2)).toBe(false);
    expect(accounts.isRetired(wallet(8))).toBe(false);
    for (const value of ["", "not-an-address", 42, null] as unknown as string[])
      expect(accounts.isRetired(value)).toBe(false);
  });
});

describe("endWallet", () => {
  test("ends a current wallet of the account once; anything else is false", () => {
    const id = accountWith(W1);
    addWallet(id, W2);
    const other = accountWith(W3);
    expect(accounts.endWallet(other, W2, "retired", T + HOUR)).toBe(false);
    expect(accounts.endWallet(id, W3, "retired", T + HOUR)).toBe(false);
    expect(accounts.endWallet(id, W2.toLowerCase() as Address, "retired", T + HOUR)).toBe(true);
    expect(accounts.endWallet(id, W2, "recovery", T + 2 * HOUR)).toBe(false);
    expect(() => accounts.endWallet(id, W1, "retired", T + HOUR)).toThrow(KEEPS_ONE);
    expect(accounts.currentWallets(id).map((w) => w.wallet)).toEqual([W1]);
  });

  test("a wallet that fails its screening leaves the list, even the last one, and stays tied to its account", () => {
    const id = accountWith(W1);
    expect(() => accounts.endWallet(id, W1, "retired", T + HOUR)).toThrow(KEEPS_ONE);
    expect(() => accounts.endWallet(id, W1, "recovery", T + HOUR)).toThrow(KEEPS_ONE);
    expect(accounts.endWallet(id, W1, "screening", T + HOUR)).toBe(true);
    expect(accounts.currentWallets(id)).toEqual([]);
    expect(accounts.isRetired(W1)).toBe(true);
    expect(accounts.openForSignIn(W1, T + 2 * HOUR)).toEqual({ refused: "wallet_retired" });
    expect(() => addWallet(accountWith(W2), W1, { startedAt: T + 2 * HOUR })).toThrow(ONE_ACCOUNT);
    expect(accounts.find(id)?.closedAt).toBeNull();
  });
});

describe("the finders", () => {
  test("an account is found by its id in any spelling the stored tables keep", () => {
    const legacy = legacyAccount(W1);
    const fresh = accountWith(W2);
    expect(accounts.find(W1.toLowerCase())?.accountId).toBe(legacy);
    expect(accounts.find(legacy)).toEqual({
      accountId: legacy,
      origin: "backfill",
      createdAt: T,
      closedAt: null,
    });
    expect(accounts.find(fresh)?.accountId).toBe(fresh);
    expect(accounts.find(newAccountId())).toBeUndefined();
    expect(accounts.wallets(W1.toLowerCase()).map((w) => w.wallet)).toEqual([W1]);
    expect(accounts.holdsCurrent(W1.toLowerCase(), W1.toLowerCase())).toBe(true);
    expect(accounts.holdsCurrent(fresh, W1)).toBe(false);
  });

  test("the wallets of an account, oldest first, and the current ones", () => {
    const id = accountWith(W1);
    addWallet(id, W2, { startedAt: T + 1 });
    addWallet(id, W3, { provenBy: "chain_backed", startedAt: T + 2 });
    accounts.endWallet(id, W2, "retired", T + HOUR);
    expect(accounts.wallets(id).map((w) => [w.wallet, w.endReason])).toEqual([
      [W1, null],
      [W2, "retired"],
      [W3, null],
    ]);
    expect(accounts.currentWallets(id).map((w) => w.wallet)).toEqual([W1, W3]);
    expect(accounts.findByCurrentWallet(W3.toLowerCase())?.accountId).toBe(id);
  });

  test("a value that is not an address or an id is answered, never thrown", () => {
    accountWith(W1);
    for (const value of [
      "",
      "x",
      "not-an-address",
      `0x${"g".repeat(40)}`,
      `acct_${"a".repeat(31)}`,
    ])
      expect(() => {
        expect(accounts.find(value)).toBeUndefined();
        expect(accounts.findByCurrentWallet(value)).toBeUndefined();
        expect(accounts.findByWalletEver(value)).toBeUndefined();
        expect(accounts.wallets(value)).toEqual([]);
        expect(accounts.currentWallets(value)).toEqual([]);
        expect(accounts.holdsCurrent(value, W1)).toBe(false);
        expect(accounts.holdsCurrent(W1, value)).toBe(false);
      }, value).not.toThrow();
    for (const value of [42, null, undefined, { wallet: W1 }] as unknown as string[]) {
      expect(accounts.find(value)).toBeUndefined();
      expect(accounts.findByCurrentWallet(value)).toBeUndefined();
      expect(accounts.findByWalletEver(value)).toBeUndefined();
      expect(accounts.wallets(value)).toEqual([]);
      expect(accounts.currentWallets(value)).toEqual([]);
      expect(accounts.holdsCurrent(value, value)).toBe(false);
    }
  });
});
