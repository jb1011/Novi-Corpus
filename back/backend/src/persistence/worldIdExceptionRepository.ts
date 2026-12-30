import type Database from "better-sqlite3";
import { type Address, getAddress, isAddress } from "viem";

/**
 * THE WORLD ID EXCEPTION LIST: the wallets whose account Novi Corpus admits without World ID, put
 * on the list by an operator. One row per wallet, never an account id, stored and compared
 * checksummed through viem's `getAddress`, as the access list's (`accessListRepository.ts`), so an
 * address pasted in lower case is the same wallet. The exception serves the account that holds or
 * held the wallet (`worldStore.ts`). A row is active while it has no removal; a removal is kept,
 * with when, who and why, and an address added again reuses its row.
 *
 * `reference` is the nullifier of the human record of the wallet's account (`EXCEPTION_CREDENTIAL`
 * in `worldStore.ts`). It is stored at the first add and kept by the row through a removal and a
 * new add, so the record written at the first add is served again once the wallet is back on the
 * list.
 *
 * Every write that changes the list inserts its line in `world_id_exception_changes`, in the same
 * immediate transaction; a write that changes nothing inserts none.
 *
 * The tables are `world_id_exceptions` and `world_id_exception_changes` in db.ts. Times are unix
 * milliseconds.
 */

export type ExceptionEnvironment = "sandbox" | "production";

export interface WorldIdException {
  /** Checksummed. */
  address: Address;
  /** Drawn at the first add, kept across a removal and a new add. */
  reference: string;
  /** Of the latest add. */
  environment: ExceptionEnvironment;
  label: string;
  reason: string;
  addedAt: number;
  addedBy: string;
  addedOsUser: string;
  removed: { at: number; by: string; osUser: string; reason: string } | null;
}

/** One line of the history: an add or a removal, as it was written. */
export interface WorldIdExceptionChange {
  address: Address;
  act: "added" | "removed";
  at: number;
  by: string;
  osUser: string;
  /** Null on a removal. */
  label: string | null;
  reason: string;
  /** On a removal, the environment of the row it removed. */
  environment: ExceptionEnvironment;
}

type AddInput = {
  address: string;
  reference: string;
  environment: ExceptionEnvironment;
  label: string;
  reason: string;
  at: number;
  operator: string;
  osUser: string;
};
type AddResult =
  | { written: true; entry: WorldIdException; previous: WorldIdException | null }
  | { written: false; entry: WorldIdException };
type RemoveInput = {
  address: string;
  reason: string;
  at: number;
  operator: string;
  osUser: string;
};
type RemoveResult =
  | { written: true; entry: WorldIdException }
  | { written: false; entry: WorldIdException | undefined };

export interface WorldIdExceptionRepository {
  /** On the list now: a row with no removal. A value that is not an address is not active. */
  isActive(address: string): boolean;
  /** The row, removed or not; undefined when there is none, or when the value is not an address. */
  find(address: string): WorldIdException | undefined;
  /** One immediate transaction, with its change line. Already active: writes nothing. A removed
   *  row is reused: its entry is replaced but for its reference, its removal cleared, and it is
   *  returned as `previous`. `reference` is stored only when the address has no row yet; a reused
   *  row keeps its own. Throws, before writing, for a value that is not an address; throws, and
   *  writes nothing, when a new row's reference is another row's (UNIQUE). */
  add(i: AddInput): AddResult;
  /** One immediate transaction, with its change line. No row, or already removed: writes nothing.
   *  Throws, before writing, for a value that is not an address. */
  remove(i: RemoveInput): RemoveResult;
  /** Active rows, oldest first; with `includeRemoved`, the removed rows after them. Each group is
   *  in the order its rows were added. */
  list(opts?: { includeRemoved?: boolean }): WorldIdException[];
  /** Every change, oldest first; of one address when given. A value that is not an address has
   *  none. */
  changes(address?: string): WorldIdExceptionChange[];
  /** How many rows are active. */
  countActive(): number;
}

interface Row {
  address: string;
  reference: string;
  environment: string;
  label: string;
  reason: string;
  added_at: number;
  added_by: string;
  added_os_user: string;
  removed_at: number | null;
  removed_by: string | null;
  removed_os_user: string | null;
  removed_reason: string | null;
}

interface ChangeRow {
  change_id: number;
  address: string;
  act: string;
  at: number;
  by: string;
  os_user: string;
  label: string | null;
  reason: string;
  environment: string;
}

function toEntry(r: Row): WorldIdException {
  return {
    address: r.address as Address,
    reference: r.reference,
    environment: r.environment as ExceptionEnvironment,
    label: r.label,
    reason: r.reason,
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

function toChange(r: ChangeRow): WorldIdExceptionChange {
  return {
    address: r.address as Address,
    act: r.act as "added" | "removed",
    at: r.at,
    by: r.by,
    osUser: r.os_user,
    label: r.label,
    reason: r.reason,
    environment: r.environment as ExceptionEnvironment,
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
  if (address === undefined)
    throw new Error("world_id_exceptions: the wallet must be a 0x address");
  return address;
}

export class SqliteWorldIdExceptionRepository implements WorldIdExceptionRepository {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      find: db.prepare("SELECT * FROM world_id_exceptions WHERE address = ?"),
      active: db.prepare(
        "SELECT 1 FROM world_id_exceptions WHERE address = ? AND removed_at IS NULL LIMIT 1",
      ),
      insert: db.prepare(
        `INSERT INTO world_id_exceptions
           (address, reference, environment, label, reason, added_at, added_by, added_os_user)
         VALUES (@address, @reference, @environment, @label, @reason, @added_at, @added_by,
                 @added_os_user)`,
      ),
      // Only a removed row is reused: an active one is never overwritten. The reference is not
      // among the columns set: the row keeps the one drawn at its first add.
      reuse: db.prepare(
        `UPDATE world_id_exceptions
            SET environment = @environment, label = @label, reason = @reason,
                added_at = @added_at, added_by = @added_by, added_os_user = @added_os_user,
                removed_at = NULL, removed_by = NULL, removed_os_user = NULL,
                removed_reason = NULL
          WHERE address = @address AND removed_at IS NOT NULL`,
      ),
      remove: db.prepare(
        `UPDATE world_id_exceptions
            SET removed_at = @removed_at, removed_by = @removed_by,
                removed_os_user = @removed_os_user, removed_reason = @removed_reason
          WHERE address = @address AND removed_at IS NULL`,
      ),
      change: db.prepare(
        `INSERT INTO world_id_exception_changes
           (address, act, at, by, os_user, label, reason, environment)
         VALUES (@address, @act, @at, @by, @os_user, @label, @reason, @environment)`,
      ),
      listActive: db.prepare(
        "SELECT * FROM world_id_exceptions WHERE removed_at IS NULL ORDER BY added_at, address",
      ),
      listAll: db.prepare(
        "SELECT * FROM world_id_exceptions ORDER BY removed_at IS NOT NULL, added_at, address",
      ),
      changesAll: db.prepare("SELECT * FROM world_id_exception_changes ORDER BY change_id"),
      changesOf: db.prepare(
        "SELECT * FROM world_id_exception_changes WHERE address = ? ORDER BY change_id",
      ),
      countActive: db.prepare(
        "SELECT COUNT(*) AS n FROM world_id_exceptions WHERE removed_at IS NULL",
      ),
    };
  }

  isActive(address: string): boolean {
    const account = addressOrUndefined(address);
    if (account === undefined) return false;
    return this.stmts.active.get(account) !== undefined;
  }

  find(address: string): WorldIdException | undefined {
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
          environment: i.environment,
          label: i.label,
          reason: i.reason,
          added_at: i.at,
          added_by: i.operator,
          added_os_user: i.osUser,
        };
        if (current === undefined) this.stmts.insert.run({ ...values, reference: i.reference });
        else if (this.stmts.reuse.run(values).changes !== 1)
          throw new Error("world_id_exceptions: the row changed under the write lock");
        this.stmts.change.run({
          address,
          act: "added",
          at: i.at,
          by: i.operator,
          os_user: i.osUser,
          label: i.label,
          reason: i.reason,
          environment: i.environment,
        });
        const entry: WorldIdException = {
          address,
          reference: current === undefined ? i.reference : current.reference,
          environment: i.environment,
          label: i.label,
          reason: i.reason,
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
          throw new Error("world_id_exceptions: the row changed under the write lock");
        // The line carries the environment of the row it removes.
        this.stmts.change.run({
          address,
          act: "removed",
          at: i.at,
          by: i.operator,
          os_user: i.osUser,
          label: null,
          reason: i.reason,
          environment: current.environment,
        });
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

  list(opts?: { includeRemoved?: boolean }): WorldIdException[] {
    const statement = opts?.includeRemoved === true ? this.stmts.listAll : this.stmts.listActive;
    return (statement.all() as Row[]).map(toEntry);
  }

  changes(address?: string): WorldIdExceptionChange[] {
    if (address === undefined) return (this.stmts.changesAll.all() as ChangeRow[]).map(toChange);
    const account = addressOrUndefined(address);
    if (account === undefined) return [];
    return (this.stmts.changesOf.all(account) as ChangeRow[]).map(toChange);
  }

  countActive(): number {
    return (this.stmts.countActive.get() as { n: number }).n;
  }
}
