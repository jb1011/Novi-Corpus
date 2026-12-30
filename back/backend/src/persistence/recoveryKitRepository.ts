import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import type { AccountId } from "../accounts/accountId";

/**
 * THE RECOVERY KITS AND THEIR ADDRESSES (`recovery_kits` and `recovery_kit_addresses` in db.ts,
 * whose triggers hold the rules whatever writes them). A founder's kit is twelve words we never
 * see; what is kept is the list of addresses they make, in order. An address, and its place in the
 * list, is never in an answer and never in a log line: together they link a founder's companies.
 * Times are unix milliseconds.
 */

export interface RecoveryKit {
  /** `kit_` and 32 hex digits. */
  kitId: string;
  accountId: AccountId;
  state: "current" | "replaced";
  /** keccak256 of the addresses, 20 bytes each, in order. */
  addressesHash: Hex;
  keptAt: number;
  replacedAt: number | null;
}

/** One address of a kit, and its place in the list, from 0. */
export interface KitAddress {
  kitIndex: number;
  address: Address;
}

export interface RecoveryKitRepository {
  current(accountId: AccountId): RecoveryKit | undefined;
  /** Writes the kit, `current`, and every address of it. Within the caller's transaction. Throws, by
   *  the tables' own rules, while the account has a current kit, and for an address that is one of
   *  any kit, a wallet, or a guardian account. */
  keep(i: {
    accountId: AccountId;
    addressesHash: Hex;
    addresses: readonly Address[];
    at: number;
  }): RecoveryKit;
  /** Current to replaced, once: false for a kit that is not current. */
  replace(kitId: string, at: number): boolean;
  /** Whether a kit of the account was replaced at `at`: whether the one kept then took its place. */
  replacedAt(accountId: AccountId, at: number): boolean;
  /** How many kits the account has kept since `sinceMs`, that moment left out. */
  countKeptSince(accountId: AccountId, sinceMs: number): number;
  /** Whether the address is one of a kit, of any account, one that was replaced included. */
  holds(address: string): boolean;
  /** The first address of the kit that no guardian account that counts names. */
  firstFree(kitId: string): KitAddress | undefined;
  /** How many addresses of the kit a guardian account that counts names. */
  countUsed(kitId: string): number;
}

interface Row {
  kit_id: string;
  account_id: string;
  state: RecoveryKit["state"];
  addresses_hash: string;
  kept_at: number;
  replaced_at: number | null;
}

const toKit = (r: Row): RecoveryKit => ({
  kitId: r.kit_id,
  accountId: r.account_id as AccountId,
  state: r.state,
  addressesHash: r.addresses_hash as Hex,
  keptAt: r.kept_at,
  replacedAt: r.replaced_at,
});

/** The guardian account `g` that counts and names the address `a` of a kit. */
const NAMED = `SELECT 1 FROM guardian_accounts g
                WHERE g.kit_id = a.kit_id AND g.kit_index = a.kit_index
                  AND (g.state = 'created' OR g.out_of_use_at IS NULL)`;

export class SqliteRecoveryKitRepository implements RecoveryKitRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      current: db.prepare("SELECT * FROM recovery_kits WHERE account_id = ? AND state = 'current'"),
      insertKit: db.prepare(
        `INSERT INTO recovery_kits (kit_id, account_id, state, addresses_hash, kept_at)
         VALUES (@kitId, @accountId, 'current', @addressesHash, @at)`,
      ),
      insertAddress: db.prepare(
        "INSERT INTO recovery_kit_addresses (kit_id, kit_index, address) VALUES (?, ?, ?)",
      ),
      replace: db.prepare(
        `UPDATE recovery_kits SET state = 'replaced', replaced_at = ?
          WHERE kit_id = ? AND state = 'current'`,
      ),
      replacedAt: db.prepare(
        "SELECT 1 FROM recovery_kits WHERE account_id = ? AND replaced_at = ? LIMIT 1",
      ),
      countKept: db
        .prepare("SELECT count(*) FROM recovery_kits WHERE account_id = ? AND kept_at > ?")
        .pluck(),
      holds: db.prepare(
        "SELECT 1 FROM recovery_kit_addresses WHERE lower(address) = lower(?) LIMIT 1",
      ),
      firstFree: db.prepare(
        `SELECT a.kit_index, a.address FROM recovery_kit_addresses a
          WHERE a.kit_id = ? AND NOT EXISTS (${NAMED})
          ORDER BY a.kit_index LIMIT 1`,
      ),
      countUsed: db
        .prepare(
          `SELECT count(*) FROM recovery_kit_addresses a WHERE a.kit_id = ? AND EXISTS (${NAMED})`,
        )
        .pluck(),
    };
  }

  current(accountId: AccountId): RecoveryKit | undefined {
    const row = this.stmts.current.get(accountId) as Row | undefined;
    return row === undefined ? undefined : toKit(row);
  }

  keep(i: {
    accountId: AccountId;
    addressesHash: Hex;
    addresses: readonly Address[];
    at: number;
  }): RecoveryKit {
    const { accountId, addressesHash, at } = i;
    const kitId = `kit_${randomBytes(16).toString("hex")}`;
    this.stmts.insertKit.run({ kitId, accountId, addressesHash, at });
    i.addresses.forEach((address, kitIndex) => {
      this.stmts.insertAddress.run(kitId, kitIndex, address);
    });
    return { kitId, accountId, state: "current", addressesHash, keptAt: at, replacedAt: null };
  }

  replace(kitId: string, at: number): boolean {
    return this.stmts.replace.run(at, kitId).changes === 1;
  }

  replacedAt(accountId: AccountId, at: number): boolean {
    return this.stmts.replacedAt.get(accountId, at) !== undefined;
  }

  countKeptSince(accountId: AccountId, sinceMs: number): number {
    return this.stmts.countKept.get(accountId, sinceMs) as number;
  }

  holds(address: string): boolean {
    return this.stmts.holds.get(address) !== undefined;
  }

  firstFree(kitId: string): KitAddress | undefined {
    const row = this.stmts.firstFree.get(kitId) as
      | { kit_index: number; address: string }
      | undefined;
    return row && { kitIndex: row.kit_index, address: row.address as Address };
  }

  countUsed(kitId: string): number {
    return this.stmts.countUsed.get(kitId) as number;
  }
}
