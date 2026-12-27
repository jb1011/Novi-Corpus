/**
 * THE RULES THE ACCOUNTS' TABLES HOLD ON THEIR OWN, written by plain SQL as anything other than
 * the repository would write them (`accounts`, `account_wallets`, `auth_sessions` in db.ts):
 *
 *  - a wallet row is born current, so a current row is always a wallet's latest;
 *  - a wallet's history never overlaps: no row of it starts before the previous one ended;
 *  - an account is born open and closed once, never before one of its current wallets started,
 *    and that ends every current wallet of it as `account_closed`; only a closed account ends a
 *    wallet so, and a closed account takes no wallet and no session;
 *  - a session's id is never written again, and a session never ends before it was issued;
 *  - an account's id is never the zero address; the repository finds an id in any letter case.
 *
 * Each sequence of statements is run on a fresh database of this build, foreign keys on. Every
 * address is a placeholder; none is anybody's wallet.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { NEW_ACCOUNT_ID } from "../../src/accounts/accountId";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";

/** Unix milliseconds of every write. */
const T = 1_798_300_000_000;
const X = "acct_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const Y = "acct_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const Z = "acct_cccccccccccccccccccccccccccccccc";
const W = "0x00000000000000000000000000000000000000A1";
const W2 = "0x00000000000000000000000000000000000000B2";
const W3 = "0x00000000000000000000000000000000000000C3";

const BORN_CURRENT = "account_wallets: a row is born current";
const ONE_ACCOUNT = "account_wallets: a wallet belongs to one account";
const KEEPS_ONE = "account_wallets: an account keeps one wallet that can sign in";
const ONLY_ENDS = "account_wallets: a row only ends, once";
const IN_ORDER = "account_wallets: a wallet's rows are written in order";
const CLOSED_ONLY = "account_wallets: only a closed account ends a wallet as account_closed";
const WALLET_CLOSED = "account_wallets: the account is closed";
const SESSION_CLOSED = "auth_sessions: the account is closed";
const SESSION_ONLY_ENDS = "auth_sessions: a session only ends, once";
const WRITTEN_ONCE = "accounts: a row is written once";
const BORN_OPEN = "accounts: a row is born open";
const CLOSED_BEFORE_A_WALLET =
  "accounts: an account is not closed before one of its current wallets started";

let db: Database.Database;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
});
afterEach(() => db.close());

function account(id: string, createdAt = T): void {
  db.prepare("INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'sign_in', ?)").run(
    id,
    createdAt,
  );
}

/** A current row of `wallet` under `accountId`, a key unless told; its row id. */
function hold(
  accountId: string,
  wallet: string,
  over: { kind?: string; startedAt?: number; provenBy?: string } = {},
): number {
  return Number(
    db
      .prepare(
        `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(accountId, wallet, over.kind ?? "key", over.provenBy ?? "sign_in", over.startedAt ?? T)
      .lastInsertRowid,
  );
}

/** A row of `wallet` under `accountId` born already ended. */
function bornEnded(accountId: string, wallet: string, reason: string, at = T): void {
  db.prepare(
    `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at, ended_at, end_reason)
     VALUES (?, ?, 'key', 'statement', ?, ?, ?)`,
  ).run(accountId, wallet, at, at, reason);
}

function end(where: string, reason: string, at = T, ...args: unknown[]): void {
  db.prepare(`UPDATE account_wallets SET ended_at = ?, end_reason = ? WHERE ${where}`).run(
    at,
    reason,
    ...args,
  );
}

function close(accountId: string, at: number): void {
  db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(at, accountId);
}

const rows = () =>
  db
    .prepare(
      "SELECT wallet_row_id, account_id, wallet, ended_at, end_reason FROM account_wallets ORDER BY 1",
    )
    .all();

const closedAtOf = (accountId: string) =>
  db.prepare("SELECT closed_at FROM accounts WHERE account_id = ?").pluck().get(accountId);

// ── A wallet row is born current ──

describe("a wallet row is born current", () => {
  test("a wallet is not taken from its account, and its current row is not deleted, by a row born ended and a REPLACE", () => {
    account(X);
    account(Z);
    hold(X, W);
    expect(() => bornEnded(X, W, "account_closed")).toThrow(BORN_CURRENT);
    // The wallet, current in X, given to Z: refused by a trigger, with or without REPLACE.
    expect(() => hold(Z, W.toLowerCase())).toThrow(ONE_ACCOUNT);
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
           VALUES (?, ?, 'key', 'sign_in', ?)`,
        )
        .run(Z, W.toLowerCase(), T),
    ).toThrow(ONE_ACCOUNT);
    expect(rows()).toEqual([
      { wallet_row_id: 1, account_id: X, wallet: W, ended_at: null, end_reason: null },
    ]);
  });

  test("a row born ended as retired cannot sit above a current row, so the repository agrees with itself", () => {
    account(X);
    hold(X, W);
    expect(() => bornEnded(X, W, "retired")).toThrow(BORN_CURRENT);
    const accounts = new SqliteAccountRepository(db);
    expect(accounts.findByCurrentWallet(W)?.accountId).toBe(X);
    expect(accounts.holdsCurrent(X, W)).toBe(true);
    expect(accounts.isRetired(W)).toBe(false);
    expect(accounts.openForSignIn(W as Address, T + 1)).toMatchObject({
      account: { accountId: X },
      opened: false,
    });
  });

  test("a retired wallet is not freed by a row born ended as account_closed under its own account", () => {
    account(X);
    account(Y);
    hold(X, W);
    hold(X, W2, { provenBy: "statement" });
    // Both key wallets ended in one statement: the whole statement is undone.
    expect(() => end("account_id = ?", "retired", T, X)).toThrow(KEEPS_ONE);
    end("wallet = ?", "retired", T, W);
    expect(() => hold(Y, W, { provenBy: "statement" })).toThrow(ONE_ACCOUNT);
    expect(() => bornEnded(Y, W, "account_closed")).toThrow(BORN_CURRENT);
    expect(() => bornEnded(X, W, "account_closed")).toThrow(BORN_CURRENT);
    expect(() => hold(Y, W, { provenBy: "statement" })).toThrow(ONE_ACCOUNT);
    // The two guards beside it still hold.
    expect(() =>
      db
        .prepare(
          `UPDATE OR REPLACE account_wallets SET wallet_row_id = 1, ended_at = ?, end_reason = 'retired'
            WHERE wallet_row_id = 2`,
        )
        .run(T),
    ).toThrow(ONLY_ENDS);
    expect(() => end("wallet_row_id = 2", "retired", T - 5)).toThrow(KEEPS_ONE);
    expect(rows()).toEqual([
      { wallet_row_id: 1, account_id: X, wallet: W, ended_at: T, end_reason: "retired" },
      { wallet_row_id: 2, account_id: X, wallet: W2, ended_at: null, end_reason: null },
    ]);
  });
});

// ── A wallet's history never overlaps ──

describe("a wallet's history never overlaps", () => {
  test("no row of a wallet starts before the previous row of it ended, in its own account or another", () => {
    account(X);
    account(Y);
    hold(X, W2);
    hold(X, W);
    end("wallet = ?", "retired", T + 10, W);
    // In its own account again: from its end on, not before.
    expect(() => hold(X, W, { startedAt: T + 5, provenBy: "statement" })).toThrow(IN_ORDER);
    hold(X, W, { startedAt: T + 10, provenBy: "statement" });

    // Freed by its account's closing, it may start elsewhere, from that time on.
    account(Z);
    hold(Z, W3);
    close(Z, T + 20);
    expect(() => hold(Y, W3, { startedAt: T + 19 })).toThrow(IN_ORDER);
    hold(Y, W3, { startedAt: T + 20 });
    expect(new SqliteAccountRepository(db).findByCurrentWallet(W3)?.accountId).toBe(Y);
  });
});

// ── Closing an account ──

describe("closing an account", () => {
  test("ends every current wallet of it as account_closed, at the time it was closed; an ended row keeps its end", () => {
    account(X);
    hold(X, W);
    hold(X, W2, { provenBy: "statement" });
    hold(X, W3, { kind: "contract", provenBy: "chain_backed" });
    end("wallet = ?", "retired", T + 1, W2);

    close(X, T + 2);

    expect(closedAtOf(X)).toBe(T + 2);
    expect(rows()).toEqual([
      { wallet_row_id: 1, account_id: X, wallet: W, ended_at: T + 2, end_reason: "account_closed" },
      { wallet_row_id: 2, account_id: X, wallet: W2, ended_at: T + 1, end_reason: "retired" },
      {
        wallet_row_id: 3,
        account_id: X,
        wallet: W3,
        ended_at: T + 2,
        end_reason: "account_closed",
      },
    ]);
  });

  test("an account with one wallet loses it when closed: the rule of the last key wallet does not stop it", () => {
    account(X);
    hold(X, W);
    close(X, T + 1);
    expect(rows()).toEqual([
      { wallet_row_id: 1, account_id: X, wallet: W, ended_at: T + 1, end_reason: "account_closed" },
    ]);
  });

  test("a second close, a re-open and any other update are refused; the time is milliseconds, no earlier than the opening", () => {
    account(X);
    account(Y);
    hold(X, W);
    // X's wallet started at T: a close before it meets that rule first. Y holds no wallet, so its
    // close meets the column's own check.
    expect(() => close(X, T - 1)).toThrow(CLOSED_BEFORE_A_WALLET);
    expect(() => close(X, 1_798_300_000)).toThrow(CLOSED_BEFORE_A_WALLET);
    expect(() => close(Y, T - 1)).toThrow(/CHECK constraint failed/);
    expect(() => close(Y, 1_798_300_000)).toThrow(/CHECK constraint failed/);
    expect(() =>
      db
        .prepare("UPDATE accounts SET closed_at = ?, origin = 'operator' WHERE account_id = ?")
        .run(T + 1, X),
    ).toThrow(WRITTEN_ONCE);
    expect(() =>
      db
        .prepare("UPDATE accounts SET closed_at = ?, created_at = ? WHERE account_id = ?")
        .run(T + 1, T + 1, X),
    ).toThrow(WRITTEN_ONCE);
    expect(() =>
      db.prepare("UPDATE accounts SET closed_at = NULL WHERE account_id = ?").run(X),
    ).toThrow(WRITTEN_ONCE);
    expect(closedAtOf(X)).toBeNull();
    expect(rows()).toEqual([
      { wallet_row_id: 1, account_id: X, wallet: W, ended_at: null, end_reason: null },
    ]);

    close(X, T + 1);
    expect(() => close(X, T + 2)).toThrow(WRITTEN_ONCE);
    expect(() => close(X, T + 1)).toThrow(WRITTEN_ONCE);
    expect(() =>
      db.prepare("UPDATE accounts SET closed_at = NULL WHERE account_id = ?").run(X),
    ).toThrow(WRITTEN_ONCE);
    expect(() =>
      db.prepare("UPDATE accounts SET account_id = ? WHERE account_id = ?").run(Z, Y),
    ).toThrow(WRITTEN_ONCE);
    expect(() =>
      db.prepare("UPDATE accounts SET rowid = 99, closed_at = ? WHERE account_id = ?").run(T, Y),
    ).toThrow(WRITTEN_ONCE);
    expect(closedAtOf(X)).toBe(T + 1);
    expect(closedAtOf(Y)).toBeNull();
  });

  describe("is never done before one of its current wallets started, whatever the statement's conflict clause", () => {
    /** X holds W from T and W2 from T + 100, in this row order or the other. */
    function twoWallets(laterFirst = false): void {
      account(X);
      if (laterFirst) hold(X, W2, { startedAt: T + 100, provenBy: "statement" });
      hold(X, W);
      if (!laterFirst) hold(X, W2, { startedAt: T + 100, provenBy: "statement" });
    }
    const bothCurrent = () =>
      db.prepare("SELECT wallet, ended_at, end_reason FROM account_wallets ORDER BY wallet").all();
    const BOTH_CURRENT = [
      { wallet: W, ended_at: null, end_reason: null },
      { wallet: W2, ended_at: null, end_reason: null },
    ];
    const closeWith = (verb: string, at: number) =>
      db.prepare(`${verb} accounts SET closed_at = ? WHERE account_id = ?`).run(at, X);

    test.each([
      ["UPDATE", false],
      ["UPDATE OR IGNORE", false],
      ["UPDATE OR FAIL", false],
      ["UPDATE OR FAIL", true],
      ["UPDATE OR REPLACE", false],
      ["UPDATE OR ROLLBACK", false],
      ["UPDATE OR ABORT", false],
    ] as const)(
      "%s, the later wallet first in row order: %s; the account stays open and both wallets current",
      (verb, laterFirst) => {
        twoWallets(laterFirst);
        expect(() => closeWith(verb, T + 50)).toThrow(CLOSED_BEFORE_A_WALLET);
        expect(closedAtOf(X)).toBeNull();
        expect(bothCurrent()).toEqual(BOTH_CURRENT);
      },
    );

    test("UPDATE OR FAIL inside a transaction that then commits keeps nothing of the close", () => {
      twoWallets();
      db.exec("BEGIN");
      expect(() => closeWith("UPDATE OR FAIL", T + 50)).toThrow(CLOSED_BEFORE_A_WALLET);
      db.exec("COMMIT");
      expect(closedAtOf(X)).toBeNull();
      expect(bothCurrent()).toEqual(BOTH_CURRENT);
    });

    test("a close at exactly the latest start is taken, and ends both wallets then", () => {
      twoWallets();
      closeWith("UPDATE OR IGNORE", T + 100);
      expect(closedAtOf(X)).toBe(T + 100);
      expect(bothCurrent()).toEqual([
        { wallet: W, ended_at: T + 100, end_reason: "account_closed" },
        { wallet: W2, ended_at: T + 100, end_reason: "account_closed" },
      ]);
    });
  });

  test("an account is born open: a row born closed is refused, by OR IGNORE and OR REPLACE too", () => {
    for (const verb of ["INSERT", "INSERT OR IGNORE", "INSERT OR REPLACE", "INSERT OR ABORT"])
      expect(
        () =>
          db
            .prepare(
              `${verb} INTO accounts (account_id, origin, created_at, closed_at) VALUES (?, 'sign_in', ?, ?)`,
            )
            .run(X, T, T),
        verb,
      ).toThrow(BORN_OPEN);
    expect(db.prepare("SELECT count(*) FROM accounts").pluck().get()).toBe(0);
    // Born open, with the column named: taken.
    db.prepare(
      "INSERT INTO accounts (account_id, origin, created_at, closed_at) VALUES (?, 'sign_in', ?, NULL)",
    ).run(X, T);
    expect(closedAtOf(X)).toBeNull();
  });

  test("in a live account with two wallets, one cannot end as account_closed, and so cannot join another account", () => {
    account(X);
    account(Y);
    hold(X, W);
    hold(X, W2, { provenBy: "statement" });
    expect(() => end("lower(wallet) = lower(?)", "account_closed", T, W)).toThrow(CLOSED_ONLY);
    // Nor the last one: closing is the account's, never a row's.
    end("wallet = ?", "retired", T, W2);
    expect(() => end("wallet = ?", "account_closed", T, W)).toThrow(CLOSED_ONLY);
    expect(() => hold(Y, W, { provenBy: "statement" })).toThrow(ONE_ACCOUNT);
    expect(rows()).toEqual([
      { wallet_row_id: 1, account_id: X, wallet: W, ended_at: null, end_reason: null },
      { wallet_row_id: 2, account_id: X, wallet: W2, ended_at: T, end_reason: "retired" },
    ]);
  });

  test("a closed account takes no wallet and no session", () => {
    account(X);
    hold(X, W);
    close(X, T);
    expect(() => hold(X, W)).toThrow(WALLET_CLOSED);
    expect(() => hold(X, W2)).toThrow(WALLET_CLOSED);
    expect(() =>
      db
        .prepare(
          `INSERT INTO auth_sessions (session_id, account_id, wallet, issued_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run("0".repeat(32), X, W, 1_798_300_000, 1_798_303_600),
    ).toThrow(SESSION_CLOSED);
    expect(rows()).toEqual([
      { wallet_row_id: 1, account_id: X, wallet: W, ended_at: T, end_reason: "account_closed" },
    ]);
    expect(db.prepare("SELECT count(*) FROM auth_sessions").pluck().get()).toBe(0);
  });

  test("the freed wallet signs in and gets a NEW account; a wallet retired before the close is still refused", () => {
    account(X);
    hold(X, W);
    hold(X, W2, { provenBy: "statement" });
    end("wallet = ?", "retired", T, W2);
    close(X, T + 1);
    const accounts = new SqliteAccountRepository(db);

    const opened = accounts.openForSignIn(W as Address, T + 2);
    if (!("account" in opened)) throw new Error("refused");
    expect(opened.opened).toBe(true);
    expect(opened.account.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(opened.account.accountId).not.toBe(X);
    expect(accounts.findByCurrentWallet(W)?.accountId).toBe(opened.account.accountId);
    expect(accounts.openForSignIn(W2 as Address, T + 2)).toEqual({ refused: "wallet_retired" });
    expect(accounts.isRetired(W2)).toBe(true);
  });

  test("the repository reads when an account was closed", () => {
    account(X);
    hold(X, W);
    const accounts = new SqliteAccountRepository(db);
    expect(accounts.find(X)?.closedAt).toBeNull();
    close(X, T + 5);
    expect(accounts.find(X)?.closedAt).toBe(T + 5);
  });
});

// ── The sessions ──

describe("a session row", () => {
  const S = "11111111111111111111111111111111";
  const insert = (sql = "INSERT") =>
    db
      .prepare(
        `${sql} INTO auth_sessions (session_id, account_id, wallet, issued_at, expires_at)
         VALUES (?, ?, ?, 1798300000, 1798303600)`,
      )
      .run(S, X, W);
  const endAs = (at: number | null, reason: string | null) =>
    db
      .prepare("UPDATE auth_sessions SET ended_at = ?, end_reason = ? WHERE session_id = ?")
      .run(at, reason, S);
  const stored = () => db.prepare("SELECT * FROM auth_sessions").all();

  test("an ended session is not brought back by a REPLACE, and a session id is not written twice", () => {
    account(X);
    hold(X, W);
    insert();
    endAs(1_798_300_100, "operator");
    expect(() => endAs(1_798_300_200, "signed_out")).toThrow(SESSION_ONLY_ENDS);
    expect(() => endAs(null, null)).toThrow(SESSION_ONLY_ENDS);
    expect(() => insert("INSERT OR REPLACE")).toThrow(SESSION_ONLY_ENDS);
    expect(() => insert()).toThrow(SESSION_ONLY_ENDS);
    expect(stored()).toEqual([
      {
        session_id: S,
        account_id: X,
        wallet: W,
        issued_at: 1_798_300_000,
        expires_at: 1_798_303_600,
        ended_at: 1_798_300_100,
        end_reason: "operator",
      },
    ]);
    // A delete stays open, for the pruning of expired rows.
    db.prepare("DELETE FROM auth_sessions WHERE session_id = ?").run(S);
    expect(stored()).toEqual([]);
  });

  test("a session never ends before it was issued", () => {
    account(X);
    hold(X, W);
    insert();
    expect(() => endAs(5, "operator")).toThrow(/CHECK constraint failed/);
    expect(() => endAs(1_798_299_999, "operator")).toThrow(/CHECK constraint failed/);
    endAs(1_798_300_000, "operator");
    expect(stored()).toMatchObject([{ ended_at: 1_798_300_000, end_reason: "operator" }]);
  });
});

// ── The account id ──

describe("an account id", () => {
  test("is never the zero address", () => {
    expect(() =>
      db
        .prepare("INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'backfill', ?)")
        .run("0x0000000000000000000000000000000000000000", T),
    ).toThrow(/CHECK constraint failed/);
    expect(db.prepare("SELECT count(*) FROM accounts").pluck().get()).toBe(0);
  });

  test("is found by the repository whatever letter case the row keeps it in", () => {
    const legacy = getAddress(`0x${"ab".repeat(18)}00a1`);
    const stored = legacy.toLowerCase();
    expect(stored).not.toBe(legacy);
    db.prepare(
      "INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'backfill', ?)",
    ).run(stored, T);
    const accounts = new SqliteAccountRepository(db);
    for (const asked of [legacy, stored, `0x${stored.slice(2).toUpperCase()}`])
      expect(accounts.find(asked)?.accountId, asked).toBe(stored);
  });
});
