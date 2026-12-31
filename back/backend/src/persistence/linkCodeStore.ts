import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import type { Caller } from "../accounts/caller";
import { walletIsCurrent } from "./walletIsCurrent";

export interface LinkCodeStore {
  /** A code of the caller's account, naming the caller's wallet. */
  issue(caller: Caller, now: number, ttlMs: number): string;
  consume(tenantId: string, code: string, now: number): boolean;
}

/** Single-use, TTL-bounded, tenant-scoped agent-first bootstrap link codes. Each names the wallet
 *  of the session that issued it, and counts only while that wallet is a current wallet of its
 *  account (`walletIsCurrent`). */
export class SqliteLinkCodeStore implements LinkCodeStore {
  constructor(private readonly db: Database.Database) {}

  issue(caller: Caller, now: number, ttlMs: number): string {
    const code = randomBytes(32).toString("base64url");
    this.db
      .prepare(
        "INSERT INTO link_codes (code, owner_tenant, wallet, issued_at, expires_at) VALUES (?,?,?,?,?)",
      )
      .run(code, caller.accountId, getAddress(caller.wallet), now, now + ttlMs);
    return code;
  }

  /** True iff the code existed for this tenant, named a current wallet of it, and was unexpired;
   *  deletes it if the tenant matches (single-use, so a wrong-tenant attempt never burns the
   *  owner's code). A code whose wallet ended is not consumed, and stays as it is. */
  consume(tenantId: string, code: string, now: number): boolean {
    const row = this.db
      .prepare(
        `SELECT l.owner_tenant, l.expires_at FROM link_codes l
          WHERE l.code = ? AND ${walletIsCurrent("l")}`,
      )
      .get(code) as { owner_tenant: string; expires_at: number } | undefined;
    if (row && row.owner_tenant === tenantId) {
      this.db.prepare("DELETE FROM link_codes WHERE code = ?").run(code);
      return row.expires_at > now;
    }
    return false;
  }
}
