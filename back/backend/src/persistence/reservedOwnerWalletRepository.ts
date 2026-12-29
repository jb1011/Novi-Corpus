import type Database from "better-sqlite3";
import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";

/**
 * THE OWNER WALLETS OF A FACE ID SIGN-IN (`reserved_owner_wallets` in db.ts, whose triggers hold
 * the rules): the keys of the founder's wallet after the first, each kept to own what one company
 * is given. They come from Turnkey's own answer for that founder, never from an address somebody
 * typed. A wallet is compared in lower case. Times are unix milliseconds.
 */

export interface ReservedOwnerWallet {
  subOrganizationId: string;
  /** The key's place on the wallet's path, from 1. */
  keyIndex: number;
  accountId: AccountId;
  wallet: Address;
  reservedAt: number;
}

export interface ReservedOwnerWalletRepository {
  /** Throws, by the table's own rules, for a wallet an account ever held, a wallet or a place that
   *  is reserved, and an organization with no ready sign-in of this account. */
  reserve(i: {
    subOrganizationId: string;
    keyIndex: number;
    accountId: AccountId;
    wallet: Address;
    at: number;
  }): void;
  find(wallet: string): ReservedOwnerWallet | undefined;
}

interface Row {
  sub_organization_id: string;
  key_index: number;
  account_id: string;
  wallet: string;
  reserved_at: number;
}

export class SqliteReservedOwnerWalletRepository implements ReservedOwnerWalletRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      reserve: db.prepare(
        `INSERT INTO reserved_owner_wallets
           (sub_organization_id, key_index, account_id, wallet, reserved_at)
         VALUES (@subOrganizationId, @keyIndex, @accountId, @wallet, @at)`,
      ),
      find: db.prepare("SELECT * FROM reserved_owner_wallets WHERE lower(wallet) = ?"),
    };
  }

  reserve(i: {
    subOrganizationId: string;
    keyIndex: number;
    accountId: AccountId;
    wallet: Address;
    at: number;
  }): void {
    this.stmts.reserve.run(i);
  }

  find(wallet: string): ReservedOwnerWallet | undefined {
    const r = this.stmts.find.get(wallet.toLowerCase()) as Row | undefined;
    return r === undefined
      ? undefined
      : {
          subOrganizationId: r.sub_organization_id,
          keyIndex: r.key_index,
          accountId: r.account_id as AccountId,
          wallet: r.wallet as Address,
          reservedAt: r.reserved_at,
        };
  }
}
