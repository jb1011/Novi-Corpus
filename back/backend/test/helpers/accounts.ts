/**
 * ACCOUNTS IN TESTS. A test that goes through the API signs in first with `signInAs`, as the API
 * signs a wallet in (its account found, or opened with an id that is not an address), and seeds
 * its rows under the account id that returns. A test that calls a door or a repository without a
 * sign-in names the account with `acct(wallet)`: the legacy id of that wallet, which is the id
 * every account made before the accounts table has; one that mints a credential names its caller
 * with `legacyCaller(wallet)`. A test whose door reads the wallet table seeds the account's rows
 * first with `seedLegacyAccount`, as the backfill writes them.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { type AccountId, legacyAccountIdOf } from "../../src/accounts/accountId";
import type { Caller } from "../../src/accounts/caller";
import { type SessionStores, openSession } from "../../src/auth/session";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { SqliteSessionStore } from "../../src/persistence/sessionStore";

/** The session secret of the tests' apps, unless a test names its own. */
export const JWT_SECRET = "test-jwt-secret-that-is-long-enough-to-be-plausible";

/**
 * What a test app needs to sign a wallet in and to read its sessions: the accounts and the
 * sessions over the test's database, and a limiter of new accounts that always answers true. A
 * test of the limiter passes its own. The same object is the `SessionStores` of `signInAs`.
 */
export function sessionDepsOf(db: Database.Database): SessionStores & {
  newAccountLimiter: (callerKey: string) => boolean;
} {
  return {
    accounts: new SqliteAccountRepository(db),
    sessions: new SqliteSessionStore(db),
    newAccountLimiter: () => true,
  };
}

/**
 * Signs in as the API does: opens or finds the account, opens a session. The token is signed with
 * `secret` (the tests' `JWT_SECRET` unless given), for an hour from now. Throws for a wallet that
 * no longer signs in.
 */
export async function signInAs(
  stores: SessionStores,
  who: { address: Address },
  secret: string = JWT_SECRET,
): Promise<{ token: string; accountId: AccountId }> {
  const wallet = getAddress(who.address);
  const opened = stores.accounts.openForSignIn(wallet, Date.now());
  if ("refused" in opened) throw new Error(`signInAs: ${wallet} no longer signs in`);
  const { accountId } = opened.account;
  const { token } = await openSession(
    stores,
    { accountId, wallet },
    secret,
    3600,
    Math.floor(Date.now() / 1000),
  );
  return { token, accountId };
}

/**
 * The account `wallet` signed in to (`signInAs`): for a fixture that seeds rows under the account
 * of a wallet the test signed in first. Throws for a wallet that holds no account now, so no row
 * is seeded before its sign-in.
 */
export function signedInAccountOf(db: Database.Database, wallet: string): AccountId {
  const account = new SqliteAccountRepository(db).findByCurrentWallet(wallet);
  if (account === undefined) throw new Error(`${wallet} has not signed in`);
  return account.accountId;
}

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
