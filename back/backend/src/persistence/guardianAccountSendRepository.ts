import type Database from "better-sqlite3";
import type { Hex } from "viem";

/**
 * WHAT OUR RELAY SIGNED TO CREATE A GUARDIAN ACCOUNT (`guardian_account_sends` in db.ts, whose
 * triggers hold the rules whatever writes them). A row is written before its bytes are sent, for a
 * planned account in use whose company goes on, and holds everything a later pass needs to send the
 * very same transaction again. It is LIVE until its `deadAt` is set: until then it can still land,
 * and nothing else is signed for the account.
 *
 * `rawTx` spells out the owner and the kit address: it goes into no log line and no answer. Times
 * are unix milliseconds.
 */
export interface GuardianAccountSend {
  txHash: Hex;
  guardianAccountId: string;
  nonce: number;
  rawTx: Hex;
  gas: number;
  signedAt: number;
  /** When the bytes last left; null until they have. */
  lastBroadcastAt: number | null;
  /** Its nonce passed and no account came of it. */
  deadAt: number | null;
}

export interface GuardianAccountSendRepository {
  /** Stores what was just signed. Throws, by the table's own rules, for an account that is not
   *  planned, in use and of a company that goes on, or that has a live send. */
  insert(
    i: Pick<
      GuardianAccountSend,
      "txHash" | "guardianAccountId" | "nonce" | "rawTx" | "gas" | "signedAt"
    >,
  ): void;
  /** The one send of the account that can still land. */
  live(guardianAccountId: string): GuardianAccountSend | undefined;
  /** Every send of the account, newest first, the dead ones too. */
  list(guardianAccountId: string): GuardianAccountSend[];
  /** The bytes left at `at`. */
  noteBroadcast(txHash: Hex, at: number): void;
  /** Dead, once: false for one that already is. */
  markDead(txHash: Hex, at: number): boolean;
  /** How many were signed at `since` or later, for one account or for all of them. */
  countSince(since: number, guardianAccountId?: string): number;
}

interface Row {
  tx_hash: string;
  guardian_account_id: string;
  nonce: number;
  raw_tx: string;
  gas: number;
  signed_at: number;
  last_broadcast_at: number | null;
  dead_at: number | null;
}

const toSend = (r: Row): GuardianAccountSend => ({
  txHash: r.tx_hash as Hex,
  guardianAccountId: r.guardian_account_id,
  nonce: r.nonce,
  rawTx: r.raw_tx as Hex,
  gas: r.gas,
  signedAt: r.signed_at,
  lastBroadcastAt: r.last_broadcast_at,
  deadAt: r.dead_at,
});

export class SqliteGuardianAccountSendRepository implements GuardianAccountSendRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      insert: db.prepare(
        `INSERT INTO guardian_account_sends
           (tx_hash, guardian_account_id, nonce, raw_tx, gas, signed_at)
         VALUES (@txHash, @guardianAccountId, @nonce, @rawTx, @gas, @signedAt)`,
      ),
      live: db.prepare(
        "SELECT * FROM guardian_account_sends WHERE guardian_account_id = ? AND dead_at IS NULL",
      ),
      list: db.prepare(
        `SELECT * FROM guardian_account_sends WHERE guardian_account_id = ?
          ORDER BY signed_at DESC, nonce DESC`,
      ),
      noteBroadcast: db.prepare(
        "UPDATE guardian_account_sends SET last_broadcast_at = ? WHERE tx_hash = ?",
      ),
      markDead: db.prepare(
        "UPDATE guardian_account_sends SET dead_at = ? WHERE tx_hash = ? AND dead_at IS NULL",
      ),
      countAll: db
        .prepare("SELECT count(*) FROM guardian_account_sends WHERE signed_at >= ?")
        .pluck(),
      countOf: db
        .prepare(
          `SELECT count(*) FROM guardian_account_sends
            WHERE signed_at >= ? AND guardian_account_id = ?`,
        )
        .pluck(),
    };
  }

  insert(i: Parameters<GuardianAccountSendRepository["insert"]>[0]): void {
    this.stmts.insert.run(i);
  }

  live(guardianAccountId: string): GuardianAccountSend | undefined {
    const row = this.stmts.live.get(guardianAccountId) as Row | undefined;
    return row && toSend(row);
  }

  list(guardianAccountId: string): GuardianAccountSend[] {
    return (this.stmts.list.all(guardianAccountId) as Row[]).map(toSend);
  }

  noteBroadcast(txHash: Hex, at: number): void {
    this.stmts.noteBroadcast.run(at, txHash);
  }

  markDead(txHash: Hex, at: number): boolean {
    return this.stmts.markDead.run(at, txHash).changes === 1;
  }

  countSince(since: number, guardianAccountId?: string): number {
    const { countAll, countOf } = this.stmts;
    return (
      guardianAccountId === undefined ? countAll.get(since) : countOf.get(since, guardianAccountId)
    ) as number;
  }
}
