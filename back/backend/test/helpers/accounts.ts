/**
 * ACCOUNTS IN TESTS. A test that calls a door or a repository without a sign-in names the account
 * with `acct(wallet)`: the legacy id of that wallet, which is the id every account made before
 * the accounts table has; one that mints a credential names its caller with `legacyCaller(wallet)`.
 * A test whose door reads the wallet table seeds the account's rows first with
 * `seedLegacyAccount`, as the backfill writes them.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { type AccountId, legacyAccountIdOf } from "../../src/accounts/accountId";
import type { Caller } from "../../src/accounts/caller";

/** The legacy id of `wallet`: the address in EIP-55. Throws for a value that is not an address. */
export function acct(wallet: string): AccountId {
  return legacyAccountIdOf(getAddress(wallet));
}

/**
 * The caller of a session made with `wallet` by an account of before: its account is the legacy
 * id of that wallet. For tests that mint a credential without a sign-in.
 */
export function legacyCaller(wallet: string): Caller {
  const address = getAddress(wallet);
  return { accountId: legacyAccountIdOf(address), wallet: address };
}

/**
 * The caller a door of before read from a plain tenant: that text, as it is, both as the account
 * id and as the wallet. Only for the tests that name their tenant in a spelling no session gives
 * (an address not in EIP-55), whose stored values a door's new caller argument must not move;
 * every other test names its caller with `legacyCaller`, which gives the same values for an
 * EIP-55 address.
 */
export function callerOfTenant(tenantId: string): Caller {
  return { accountId: tenantId as AccountId, wallet: tenantId as Address };
}

/**
 * The rows the backfill writes for one address that a table knows: its account, of origin
 * `backfill`, and its one wallet, of kind `key`, proven by `backfill`, current. Returns the id.
 */
export function seedLegacyAccount(
  db: Database.Database,
  address: Address,
  atMs: number = Date.now(),
): AccountId {
  const accountId = legacyAccountIdOf(address);
  db.prepare("INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'backfill', ?)").run(
    accountId,
    atMs,
  );
  db.prepare(
    `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
     VALUES (?, ?, 'key', 'backfill', ?)`,
  ).run(accountId, accountId, atMs);
  return accountId;
}
