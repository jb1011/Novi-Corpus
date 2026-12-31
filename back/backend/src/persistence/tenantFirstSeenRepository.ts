import type Database from "better-sqlite3";
import { type AccountId, accountIdFromStored } from "../accounts/accountId";

/**
 * AN ACCOUNT'S FIRST SIGN-IN: the funnel's "signed in" stage (`funnel:export`, design §6.14). One
 * row per account, written by every door that opens a session (`api/firstSignIn.ts`): once the SIWE
 * signature has been checked, or once a Face ID sign-up made the account. With INSERT OR IGNORE: a
 * later sign-in writes nothing, so the time is the first one for good.
 * `auth_nonces` holds no address and the sign-in's ops line lives only on the box, so without this
 * table the funnel has no first stage.
 *
 * The table is `tenant_first_seen` in db.ts, whose column `account_id` holds the account id.
 * Nothing but the funnel reads it.
 */

export interface TenantFirstSeen {
  /** The account id; a legacy one checksummed. */
  address: AccountId;
  /** Unix milliseconds. */
  firstSeenAt: number;
}

export interface TenantFirstSeenRepository {
  /**
   * Records the account's first sign-in at `at` (unix milliseconds) unless it has one. True when
   * this call wrote the row. Throws, before writing, for a value that is not an account id or not
   * a time in milliseconds.
   */
  recordFirstSeen(accountId: string, at: number): boolean;
  find(accountId: string): TenantFirstSeen | undefined;
}

/** The smallest time in milliseconds the table takes: past the largest the seconds columns do. */
const MIN_MILLIS = 100_000_000_000;

function accountOf(value: string): AccountId {
  const id = accountIdFromStored(value);
  if (id === null) throw new Error("tenant_first_seen: the account must be an account id");
  return id;
}

export class SqliteTenantFirstSeenRepository implements TenantFirstSeenRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      insert: db.prepare(
        "INSERT OR IGNORE INTO tenant_first_seen (account_id, first_seen_at) VALUES (?, ?)",
      ),
      find: db.prepare(
        "SELECT account_id AS address, first_seen_at FROM tenant_first_seen WHERE account_id = ?",
      ),
    };
  }

  recordFirstSeen(accountId: string, at: number): boolean {
    const account = accountOf(accountId);
    if (!Number.isSafeInteger(at) || at < MIN_MILLIS)
      throw new Error("tenant_first_seen: the time must be whole unix milliseconds");
    return this.stmts.insert.run(account, at).changes === 1;
  }

  find(accountId: string): TenantFirstSeen | undefined {
    const row = this.stmts.find.get(accountOf(accountId)) as
      | { address: string; first_seen_at: number }
      | undefined;
    return row === undefined
      ? undefined
      : { address: accountOf(row.address), firstSeenAt: row.first_seen_at };
  }
}
