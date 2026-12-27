import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { type AccountId, accountIdFromStored } from "../accounts/accountId";

/**
 * THE SESSIONS (`auth_sessions` in db.ts, whose trigger holds the rule whatever writes it): one row
 * per sign-in, naming the account and the wallet the session was made with, its id 16 random
 * bytes as 32 lower-case hex digits. A row only ends, once: signed out by its holder, or ended by
 * an operator. Times are unix SECONDS, the unit of the session token's `exp`.
 *
 * A row is kept a day past its expiry, then the next sign-in deletes it: an expired session counts
 * for nothing, and a day is long enough to read why one stopped.
 */

export interface SessionRow {
  sessionId: string;
  accountId: AccountId;
  wallet: Address;
  issuedAt: number;
  expiresAt: number;
  endedAt: number | null;
  endReason: "signed_out" | "operator" | null;
}

export interface SessionStore {
  /** Writes the row. Also deletes rows that expired more than a day before `issuedAt`. */
  open(p: {
    accountId: AccountId;
    wallet: Address;
    issuedAt: number;
    expiresAt: number;
  }): SessionRow;
  find(sessionId: string): SessionRow | undefined;
  /** Ends the session if it is open: true once, false after that or for an unknown id. */
  end(sessionId: string, reason: "signed_out" | "operator", atSec: number): boolean;
  /** Ends every open session of the account (not ended, not expired at `atSec`): their number. */
  endAllOf(accountId: AccountId, reason: "operator", atSec: number): number;
  /** The number of the account's open sessions at `atSec`, the ones `endAllOf` would end. */
  countOpenOf(accountId: AccountId, atSec: number): number;
}

/** How long a row is kept past its expiry, in seconds. */
const KEPT_AFTER_EXPIRY_SEC = 86_400;

interface Row {
  session_id: string;
  account_id: string;
  wallet: string;
  issued_at: number;
  expires_at: number;
  ended_at: number | null;
  end_reason: SessionRow["endReason"];
}

const toSession = (r: Row): SessionRow => ({
  sessionId: r.session_id,
  accountId: r.account_id as AccountId,
  wallet: r.wallet as Address,
  issuedAt: r.issued_at,
  expiresAt: r.expires_at,
  endedAt: r.ended_at,
  endReason: r.end_reason,
});

export class SqliteSessionStore implements SessionStore {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      prune: db.prepare("DELETE FROM auth_sessions WHERE expires_at < ?"),
      insert: db.prepare(
        `INSERT INTO auth_sessions (session_id, account_id, wallet, issued_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      ),
      find: db.prepare("SELECT * FROM auth_sessions WHERE session_id = ?"),
      end: db.prepare(
        `UPDATE auth_sessions SET ended_at = ?, end_reason = ?
          WHERE session_id = ? AND ended_at IS NULL`,
      ),
      endAll: db.prepare(
        `UPDATE auth_sessions SET ended_at = ?, end_reason = ?
          WHERE account_id = ? AND ended_at IS NULL AND expires_at > ?`,
      ),
      countOpen: db
        .prepare(
          `SELECT count(*) FROM auth_sessions
            WHERE account_id = ? AND ended_at IS NULL AND expires_at > ?`,
        )
        .pluck(),
    };
  }

  open(p: {
    accountId: AccountId;
    wallet: Address;
    issuedAt: number;
    expiresAt: number;
  }): SessionRow {
    const row: SessionRow = {
      sessionId: randomBytes(16).toString("hex"),
      accountId: p.accountId,
      wallet: getAddress(p.wallet),
      issuedAt: p.issuedAt,
      expiresAt: p.expiresAt,
      endedAt: null,
      endReason: null,
    };
    this.db.transaction(() => {
      this.stmts.prune.run(p.issuedAt - KEPT_AFTER_EXPIRY_SEC);
      this.stmts.insert.run(row.sessionId, row.accountId, row.wallet, row.issuedAt, row.expiresAt);
    })();
    return row;
  }

  find(sessionId: string): SessionRow | undefined {
    if (typeof sessionId !== "string") return undefined;
    const row = this.stmts.find.get(sessionId) as Row | undefined;
    return row === undefined ? undefined : toSession(row);
  }

  end(sessionId: string, reason: "signed_out" | "operator", atSec: number): boolean {
    if (typeof sessionId !== "string") return false;
    return this.stmts.end.run(atSec, reason, sessionId).changes === 1;
  }

  endAllOf(accountId: AccountId, reason: "operator", atSec: number): number {
    const id = accountIdFromStored(accountId);
    if (id === null) return 0;
    return this.stmts.endAll.run(atSec, reason, id, atSec).changes;
  }

  countOpenOf(accountId: AccountId, atSec: number): number {
    const id = accountIdFromStored(accountId);
    if (id === null) return 0;
    return this.stmts.countOpen.get(id, atSec) as number;
  }
}
