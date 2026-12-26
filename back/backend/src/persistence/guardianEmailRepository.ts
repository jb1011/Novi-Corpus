import type Database from "better-sqlite3";
import { accountIdFromStored, accountIdLower, requireAccountId } from "../accounts/accountId";
import { LegalBodyInputError, requireSeconds } from "./legalBodyInput";

/**
 * THE GUARDIAN'S RECORDED EMAIL ADDRESS: one address per Guardian, the Guardian being the tenant's
 * wallet, stored in lower case. The notice sent before a grant is served for the Guardian Wallet's
 * signature goes to it. The table, and the guards the database itself holds (a first row is
 * version 1, a change moves the version by one, a clear drops only the previous address, no row is
 * deleted), are `guardian_emails` in db.ts.
 *
 * A change cannot silence the notice. When an address replaces another, the replaced one becomes
 * the previous address, told too until seven days after the change. A further change inside those
 * seven days keeps the oldest previous address and moves its time to seven days after that change:
 * so whoever changes the address first still cannot keep the earlier address from hearing of a
 * grant. The address replaced by that further change is then no longer told. The address is the
 * Guardian's own entry; nothing here confirms it.
 *
 * The previous address is kept for those seven days only: once they are over, the legal-body
 * sweeper's hourly housekeeping clears it (`clearExpiredPrevious`), keeping the address, its
 * version and its time.
 *
 * Like the legal-body repositories, and by the same rules (`legalBodyInput.ts`), a value no row may
 * hold (a tenant that is not a wallet, a time that is not unix seconds, an address that is not a
 * string) throws a `LegalBodyInputError` before anything is written: a bug in the caller. Whether
 * an address is one is the door's rule (`legalBody/guardianEmail.ts`); the table holds its length.
 */

/** How long a replaced address is still told, in seconds: seven days. */
export const GUARDIAN_EMAIL_PREVIOUS_SECONDS = 604_800;

/** A Guardian's recorded address, as stored. Times are unix seconds. */
export interface GuardianEmail {
  /** The Guardian Wallet, in lower case. */
  tenantId: string;
  email: string;
  /** 1 at the first recording, plus one at each change. */
  version: number;
  /** When the address now recorded was recorded. */
  recordedAt: number;
  /** The address the last change replaced (or, inside seven days of an earlier change, the oldest
   *  one), or null when the address was never changed. */
  previousEmail: string | null;
  /** Until when the previous address is told, the second itself excluded; null with it. */
  previousUntil: number | null;
}

/** Who the notice of a grant goes to at a given second. */
export interface GuardianEmailRecipients {
  /** The recorded address's version: a notice's key carries it, so each address is told once. */
  version: number;
  /** The recorded address. */
  current: string;
  /** The previous address while its seven days run, and only when it is not the recorded one;
   *  else null. */
  previous: string | null;
}

/**
 * The previous address of `row`, while it is still told at `at` (unix seconds): until its time,
 * that second excluded, and only when it is not the address recorded now, which is told anyway.
 * Null otherwise. The one rule both the recipients of a notice and the Guardian's screen read.
 */
export function previousAddressAt(row: GuardianEmail, at: number): string | null {
  return row.previousEmail !== null &&
    row.previousUntil !== null &&
    row.previousUntil > at &&
    row.previousEmail !== row.email
    ? row.previousEmail
    : null;
}

export interface GuardianEmailRepository {
  /** The Guardian's recorded address, under its wallet in any letter case; undefined when none is
   *  recorded, or when the value is not a wallet. */
  find(tenantId: string): GuardianEmail | undefined;
  /**
   * Records `email` as the Guardian's address at `at` (unix seconds), in one immediate transaction,
   * and returns the row as it then stands, with whether anything was written. The first recording is
   * version 1 with no previous address. The address already recorded, given again, writes nothing.
   * Any other address is a change: the version moves by one, and the previous address becomes the
   * one it replaced, or stays the oldest one when the earlier change's seven days still run at
   * `at`; either way it is told until seven days after `at`.
   */
  record(tenantId: string, email: string, at: number): { row: GuardianEmail; written: boolean };
  /** Who a notice at `at` (unix seconds) goes to: the recorded address and its version, and the
   *  previous address while it is still told (`previousAddressAt`); undefined when none is
   *  recorded. */
  recipientsAt(tenantId: string, at: number): GuardianEmailRecipients | undefined;
  /**
   * Clears, at most `limit` of them, the previous addresses whose seven days are over at `at` (unix
   * seconds): `previous_until` at or before `at`, the second from which `previousAddressAt` no
   * longer names them. Each row keeps its address, its version and its time, so no notice's key
   * moves. Answers how many were cleared.
   */
  clearExpiredPrevious(at: number, limit: number): number;
}

interface Row {
  tenant_id: string;
  email: string;
  version: number;
  recorded_at: number;
  previous_email: string | null;
  previous_until: number | null;
}

function toRecord(r: Row): GuardianEmail {
  return {
    tenantId: r.tenant_id,
    email: r.email,
    version: r.version,
    recordedAt: r.recorded_at,
    previousEmail: r.previous_email,
    previousUntil: r.previous_until,
  };
}

/** The account id in the spelling rows store it: lower case. Undefined when it is not one. */
const storedTenant = (tenantId: string): string | undefined => {
  const id = accountIdFromStored(tenantId);
  return id === null ? undefined : accountIdLower(id);
};

export class SqliteGuardianEmailRepository implements GuardianEmailRepository {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      find: db.prepare("SELECT * FROM guardian_emails WHERE tenant_id = ?"),
      insert: db.prepare(
        `INSERT INTO guardian_emails (tenant_id, email, version, recorded_at)
         VALUES (@tenant_id, @email, 1, @recorded_at)`,
      ),
      // Guarded on the version read in the same transaction: the write lock is held from that read.
      change: db.prepare(
        `UPDATE guardian_emails
            SET email = @email, version = @version, recorded_at = @recorded_at,
                previous_email = @previous_email, previous_until = @previous_until
          WHERE tenant_id = @tenant_id AND version = @version - 1`,
      ),
      // One statement: the pairs it picks are the ones it clears. The trigger takes a clear that
      // drops the pair and changes nothing else; the time is this statement's condition.
      clearExpired: db.prepare(
        `UPDATE guardian_emails SET previous_email = NULL, previous_until = NULL
          WHERE tenant_id IN (SELECT tenant_id FROM guardian_emails
                               WHERE previous_until IS NOT NULL AND previous_until <= @at
                               ORDER BY previous_until LIMIT @limit)`,
      ),
    };
  }

  clearExpiredPrevious(at: number, limit: number): number {
    requireSeconds("at", at);
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new LegalBodyInputError(`limit must be a whole number from 1, got ${String(limit)}`);
    return this.stmts.clearExpired.run({ at, limit }).changes;
  }

  find(tenantId: string): GuardianEmail | undefined {
    const tenant = typeof tenantId === "string" ? storedTenant(tenantId) : undefined;
    if (tenant === undefined) return undefined;
    const r = this.stmts.find.get(tenant) as Row | undefined;
    return r ? toRecord(r) : undefined;
  }

  record(tenantId: string, email: string, at: number): { row: GuardianEmail; written: boolean } {
    const tenant = accountIdLower(requireAccountId("tenantId", tenantId));
    requireSeconds("at", at);
    if (typeof email !== "string") throw new LegalBodyInputError("email must be a string");
    // IMMEDIATE: the write lock is held from the read of the row, so no other writer can change the
    // address between the read the rule is decided on and the write.
    return this.db
      .transaction((): { row: GuardianEmail; written: boolean } => {
        const current = this.stmts.find.get(tenant) as Row | undefined;
        if (current === undefined) {
          const first: Row = {
            tenant_id: tenant,
            email,
            version: 1,
            recorded_at: at,
            previous_email: null,
            previous_until: null,
          };
          this.stmts.insert.run({ tenant_id: tenant, email, recorded_at: at });
          return { row: toRecord(first), written: true };
        }
        if (current.email === email) return { row: toRecord(current), written: false };
        // Inside the earlier change's seven days, its previous address is the oldest one and stays.
        const keepsOldest =
          current.previous_email !== null &&
          current.previous_until !== null &&
          current.previous_until > at;
        const next: Row = {
          tenant_id: tenant,
          email,
          version: current.version + 1,
          recorded_at: at,
          previous_email: keepsOldest ? current.previous_email : current.email,
          previous_until: at + GUARDIAN_EMAIL_PREVIOUS_SECONDS,
        };
        if (this.stmts.change.run(next).changes !== 1)
          throw new Error("guardian_emails: the row changed under the write lock");
        return { row: toRecord(next), written: true };
      })
      .immediate();
  }

  recipientsAt(tenantId: string, at: number): GuardianEmailRecipients | undefined {
    const row = this.find(tenantId);
    if (row === undefined) return undefined;
    return { version: row.version, current: row.email, previous: previousAddressAt(row, at) };
  }
}
