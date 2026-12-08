import type Database from "better-sqlite3";
import { type Address, getAddress, isAddress } from "viem";

/**
 * THE ACCESS LIST: the sign-in wallets an operator put on the list, read by the gate
 * (`src/access/access.ts`) where the list is required. One row per account, stored and compared
 * checksummed through viem's `getAddress`, so an address pasted in lower case is the account id a
 * session carries. A row is on the list while it has no removal; a removal is kept, with when, who
 * and why, and an address added again reuses its row.
 *
 * The table is `access_list` in db.ts. Times are unix milliseconds.
 */

export interface AccessEntry {
  /** Checksummed. */
  address: Address;
  label: string;
  addedAt: number;
  addedBy: string;
  addedOsUser: string;
  removed: { at: number; by: string; osUser: string; reason: string } | null;
}

type AddInput = { address: string; label: string; at: number; operator: string; osUser: string };
type AddResult =
  | { written: true; entry: AccessEntry; previous: AccessEntry | null }
  | { written: false; entry: AccessEntry };
type RemoveInput = {
  address: string;
  reason: string;
  at: number;
  operator: string;
  osUser: string;
};
type RemoveResult =
  | { written: true; entry: AccessEntry }
  | { written: false; entry: AccessEntry | undefined };

export interface AccessListRepository {
  /** On the list now: a row with no removal. A value that is not an address is not listed. */
  isListed(address: string): boolean;
  /** The row, removed or not; undefined when there is none, or when the value is not an address. */
  find(address: string): AccessEntry | undefined;
  /** One immediate transaction. Already listed: writes nothing. A removed row is reused: its
   *  entry is replaced, its removal cleared, and it is returned as `previous`. Throws, before
   *  writing, for a value that is not an address. */
  add(i: AddInput): AddResult;
  /** One immediate transaction. No row, or already removed: writes nothing. Throws, before
   *  writing, for a value that is not an address. */
  remove(i: RemoveInput): RemoveResult;
  /** Listed rows, oldest first; with `includeRemoved`, the removed rows after them. Each group is
   *  in the order its rows were added. */
  list(opts?: { includeRemoved?: boolean }): AccessEntry[];
}

interface Row {
  address: string;
  label: string;
  added_at: number;
  added_by: string;
  added_os_user: string;
  removed_at: number | null;
  removed_by: string | null;
  removed_os_user: string | null;
  removed_reason: string | null;
}

function toEntry(r: Row): AccessEntry {
  return {
    address: r.address as Address,
    label: r.label,
    addedAt: r.added_at,
    addedBy: r.added_by,
    addedOsUser: r.added_os_user,
    removed:
      r.removed_at === null
        ? null
        : {
            at: r.removed_at,
            by: r.removed_by as string,
            osUser: r.removed_os_user as string,
            reason: r.removed_reason as string,
          },
  };
}

/** The checksummed address, or undefined for a value that is not one. */
function addressOrUndefined(value: string): Address | undefined {
  return typeof value === "string" && isAddress(value, { strict: false })
    ? getAddress(value)
    : undefined;
}

/** The checksummed address; throws for a value that is not one. */
function addressOf(value: string): Address {
  const address = addressOrUndefined(value);
  if (address === undefined) throw new Error("access_list: the account must be a 0x address");
  return address;
}

export class SqliteAccessListRepository implements AccessListRepository {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      find: db.prepare("SELECT * FROM access_list WHERE address = ?"),
      listed: db.prepare(
        "SELECT 1 FROM access_list WHERE address = ? AND removed_at IS NULL LIMIT 1",
      ),
      insert: db.prepare(
        `INSERT INTO access_list (address, label, added_at, added_by, added_os_user)
         VALUES (@address, @label, @added_at, @added_by, @added_os_user)`,
      ),
      // Only a removed row is reused: a listed one is never overwritten.
      reuse: db.prepare(
        `UPDATE access_list
            SET label = @label, added_at = @added_at, added_by = @added_by,
                added_os_user = @added_os_user, removed_at = NULL, removed_by = NULL,
                removed_os_user = NULL, removed_reason = NULL
          WHERE address = @address AND removed_at IS NOT NULL`,
      ),
      remove: db.prepare(
        `UPDATE access_list
            SET removed_at = @removed_at, removed_by = @removed_by,
                removed_os_user = @removed_os_user, removed_reason = @removed_reason
          WHERE address = @address AND removed_at IS NULL`,
      ),
      listListed: db.prepare(
        "SELECT * FROM access_list WHERE removed_at IS NULL ORDER BY added_at, address",
      ),
      listAll: db.prepare(
        "SELECT * FROM access_list ORDER BY removed_at IS NOT NULL, added_at, address",
      ),
    };
  }

  isListed(address: string): boolean {
    const account = addressOrUndefined(address);
    if (account === undefined) return false;
    return this.stmts.listed.get(account) !== undefined;
  }

  find(address: string): AccessEntry | undefined {
    const account = addressOrUndefined(address);
    if (account === undefined) return undefined;
    const row = this.stmts.find.get(account) as Row | undefined;
    return row === undefined ? undefined : toEntry(row);
  }

  add(i: AddInput): AddResult {
    const address = addressOf(i.address);
    // IMMEDIATE: the write lock is held from the read of the row, so the row the decision is made
    // on is the row written over.
    return this.db
      .transaction((): AddResult => {
        const current = this.stmts.find.get(address) as Row | undefined;
        if (current !== undefined && current.removed_at === null)
          return { written: false, entry: toEntry(current) };
        const values = {
          address,
          label: i.label,
          added_at: i.at,
          added_by: i.operator,
          added_os_user: i.osUser,
        };
        if (current === undefined) this.stmts.insert.run(values);
        else if (this.stmts.reuse.run(values).changes !== 1)
          throw new Error("access_list: the row changed under the write lock");
        const entry: AccessEntry = {
          address,
          label: i.label,
          addedAt: i.at,
          addedBy: i.operator,
          addedOsUser: i.osUser,
          removed: null,
        };
        return {
          written: true,
          entry,
          previous: current === undefined ? null : toEntry(current),
        };
      })
      .immediate();
  }

  remove(i: RemoveInput): RemoveResult {
    const address = addressOf(i.address);
    return this.db
      .transaction((): RemoveResult => {
        const current = this.stmts.find.get(address) as Row | undefined;
        if (current === undefined) return { written: false, entry: undefined };
        if (current.removed_at !== null) return { written: false, entry: toEntry(current) };
        const removal = {
          address,
          removed_at: i.at,
          removed_by: i.operator,
          removed_os_user: i.osUser,
          removed_reason: i.reason,
        };
        if (this.stmts.remove.run(removal).changes !== 1)
          throw new Error("access_list: the row changed under the write lock");
        return {
          written: true,
          entry: {
            ...toEntry(current),
            removed: { at: i.at, by: i.operator, osUser: i.osUser, reason: i.reason },
          },
        };
      })
      .immediate();
  }

  list(opts?: { includeRemoved?: boolean }): AccessEntry[] {
    const statement = opts?.includeRemoved === true ? this.stmts.listAll : this.stmts.listListed;
    return (statement.all() as Row[]).map(toEntry);
  }
}
