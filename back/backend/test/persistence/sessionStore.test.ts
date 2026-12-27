/**
 * THE SESSIONS (`auth_sessions`, `sessionStore.ts`): one row per session, naming its account and
 * the wallet it was made with. A row is found by its id; it only ends, once, signed out or by an
 * operator; a sign-in clears the rows that expired more than a day before it.
 *
 * Over a real database. Every address is a placeholder; none is anybody's wallet.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteSessionStore } from "../../src/persistence/sessionStore";

/** A placeholder wallet with letters for the checksum to case. */
const wallet = (n: number): Address =>
  getAddress(`0x${"cd".repeat(18)}${n.toString(16).padStart(4, "0")}`);
const W1 = wallet(1);
const W2 = wallet(2);
/** 20 December 2026 in unix seconds, and an hour. */
const S = 1_797_000_000;
const HOUR = 3600;

let db: Database.Database;
let sessions: SqliteSessionStore;
let accounts: SqliteAccountRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  sessions = new SqliteSessionStore(db);
  accounts = new SqliteAccountRepository(db);
});
afterEach(() => db.close());

/** The account a first sign-in of `w` opens. */
function accountOf(w: Address): AccountId {
  const opened = accounts.openForSignIn(w, S * 1000);
  if ("refused" in opened) throw new Error("refused");
  return opened.account.accountId;
}

const count = () => db.prepare("SELECT count(*) FROM auth_sessions").pluck().get() as number;

describe("the session store", () => {
  test("a row is found after open: its account, its wallet checksummed, its times, not ended", () => {
    const id = accountOf(W1);
    const opened = sessions.open({
      accountId: id,
      wallet: W1.toLowerCase() as Address,
      issuedAt: S,
      expiresAt: S + HOUR,
    });
    expect(opened.sessionId).toMatch(/^[0-9a-f]{32}$/);
    const expected = {
      sessionId: opened.sessionId,
      accountId: id,
      wallet: W1,
      issuedAt: S,
      expiresAt: S + HOUR,
      endedAt: null,
      endReason: null,
    };
    expect(opened).toEqual(expected);
    expect(sessions.find(opened.sessionId)).toEqual(expected);
    expect(sessions.find("0".repeat(32))).toBeUndefined();
    expect(sessions.find("not-a-session")).toBeUndefined();
    // Two sessions of one account are two rows, with two ids.
    const second = sessions.open({ accountId: id, wallet: W1, issuedAt: S, expiresAt: S + HOUR });
    expect(second.sessionId).not.toBe(opened.sessionId);
    expect(count()).toBe(2);
  });

  test("end returns true once and false the second time; the row keeps when and why", () => {
    const id = accountOf(W1);
    const { sessionId } = sessions.open({
      accountId: id,
      wallet: W1,
      issuedAt: S,
      expiresAt: S + HOUR,
    });
    expect(sessions.end(sessionId, "signed_out", S + 10)).toBe(true);
    expect(sessions.end(sessionId, "operator", S + 20)).toBe(false);
    expect(sessions.end("0".repeat(32), "signed_out", S + 30)).toBe(false);
    expect(sessions.find(sessionId)).toMatchObject({ endedAt: S + 10, endReason: "signed_out" });
  });

  test("an update of anything else is refused by the trigger", () => {
    const id = accountOf(W1);
    const other = accountOf(W2);
    const { sessionId } = sessions.open({
      accountId: id,
      wallet: W1,
      issuedAt: S,
      expiresAt: S + HOUR,
    });
    for (const [column, value] of [
      ["account_id", other],
      ["wallet", W2],
      ["issued_at", S + 1],
      ["expires_at", S + 2 * HOUR],
    ] as const)
      expect(
        () =>
          db
            .prepare(`UPDATE auth_sessions SET ${column} = ? WHERE session_id = ?`)
            .run(value, sessionId),
        column,
      ).toThrow("auth_sessions: a session only ends, once");
    expect(sessions.find(sessionId)).toMatchObject({
      accountId: id,
      wallet: W1,
      issuedAt: S,
      endedAt: null,
    });

    // Ended once, a row is not ended again by plain SQL, at another time or for another reason.
    expect(sessions.end(sessionId, "signed_out", S + 10)).toBe(true);
    for (const [at, reason] of [
      [S + 20, "operator"],
      [S + 10, "operator"],
      [S + 20, "signed_out"],
    ] as const)
      expect(
        () =>
          db
            .prepare("UPDATE auth_sessions SET ended_at = ?, end_reason = ? WHERE session_id = ?")
            .run(at, reason, sessionId),
        `${at} ${reason}`,
      ).toThrow("auth_sessions: a session only ends, once");
    expect(sessions.find(sessionId)).toMatchObject({ endedAt: S + 10, endReason: "signed_out" });
  });

  test("open deletes a row that expired 25 hours before it, and keeps one that expired 23 hours before", () => {
    const id = accountOf(W1);
    const old = sessions.open({
      accountId: id,
      wallet: W1,
      issuedAt: S - 26 * HOUR,
      expiresAt: S - 25 * HOUR,
    });
    const recent = sessions.open({
      accountId: id,
      wallet: W1,
      issuedAt: S - 24 * HOUR,
      expiresAt: S - 23 * HOUR,
    });
    expect(count()).toBe(2);
    const fresh = sessions.open({ accountId: id, wallet: W1, issuedAt: S, expiresAt: S + HOUR });
    expect(sessions.find(old.sessionId)).toBeUndefined();
    expect(sessions.find(recent.sessionId)).toBeDefined();
    expect(sessions.find(fresh.sessionId)).toBeDefined();
    expect(count()).toBe(2);
  });

  test("endAllOf ends only that account's open sessions and returns their number", () => {
    const mine = accountOf(W1);
    const theirs = accountOf(W2);
    const open = (accountId: AccountId, w: Address, expiresAt = S + HOUR) =>
      sessions.open({ accountId, wallet: w, issuedAt: S, expiresAt }).sessionId;
    const a = open(mine, W1);
    const b = open(mine, W1);
    const signedOut = open(mine, W1);
    sessions.end(signedOut, "signed_out", S + 5);
    const other = open(theirs, W2);
    expect(sessions.endAllOf(mine, "operator", S + 10)).toBe(2);
    for (const sid of [a, b])
      expect(sessions.find(sid)).toMatchObject({ endedAt: S + 10, endReason: "operator" });
    expect(sessions.find(signedOut)).toMatchObject({ endedAt: S + 5, endReason: "signed_out" });
    expect(sessions.find(other)).toMatchObject({ endedAt: null, endReason: null });
    expect(sessions.endAllOf(mine, "operator", S + 20)).toBe(0);
  });

  test("countOpenOf counts the sessions endAllOf would end, and ends none", () => {
    const mine = accountOf(W1);
    const theirs = accountOf(W2);
    const open = (accountId: AccountId, w: Address, expiresAt = S + HOUR) =>
      sessions.open({ accountId, wallet: w, issuedAt: S, expiresAt }).sessionId;
    open(mine, W1);
    open(mine, W1);
    // Expires exactly at the moment asked: no longer open then.
    open(mine, W1, S + 10);
    const signedOut = open(mine, W1);
    sessions.end(signedOut, "signed_out", S + 5);
    open(theirs, W2);

    expect(sessions.countOpenOf(mine, S + 10)).toBe(2);
    expect(sessions.countOpenOf(mine, S + 9)).toBe(3);
    expect(sessions.countOpenOf(theirs, S + 10)).toBe(1);
    expect(sessions.countOpenOf("not-an-account" as AccountId, S + 10)).toBe(0);
    // Counting ends nothing.
    expect(sessions.countOpenOf(mine, S + 10)).toBe(2);
    expect(sessions.endAllOf(mine, "operator", S + 10)).toBe(2);
    expect(sessions.countOpenOf(mine, S + 10)).toBe(0);
    expect(sessions.countOpenOf(theirs, S + 10)).toBe(1);
  });
});
