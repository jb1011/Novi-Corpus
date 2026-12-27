/**
 * THE ACCOUNT AN OPERATOR NAMES (`resolveAccountArg`, src/cli/accountArg.ts): a value shaped as an
 * address is read as a wallet, the account that holds it now or else the account that ever held
 * it; a value shaped as a new id is read as an id. Anything else, and a wallet or an id no account
 * answers to, is refused in one of three sentences, as every operator command refuses.
 *
 * Over a real database. Every address is a placeholder; none is anybody's wallet.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type AccountId, newAccountId } from "../../src/accounts/accountId";
import { resolveAccountArg } from "../../src/cli/accountArg";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { seedLegacyAccount } from "../helpers/accounts";

/** A placeholder wallet with letters for the checksum to case. */
const wallet = (n: number): Address =>
  getAddress(`0x${"ab".repeat(18)}${n.toString(16).padStart(4, "0")}`);
const LEGACY = wallet(1);
const W1 = wallet(2);
const W2 = wallet(3);
const NOBODY = wallet(4);
const T = 1_797_000_000_000;

let db: Database.Database;
let accounts: SqliteAccountRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  accounts = new SqliteAccountRepository(db);
});
afterEach(() => db.close());

/** The account a first sign-in of `w` opens: a new-style id. */
function signedIn(w: Address): AccountId {
  const opened = accounts.openForSignIn(w, T);
  if ("refused" in opened) throw new Error("refused");
  return opened.account.accountId;
}

/** The message `fn` throws. */
function thrown(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

/** The address with its hex digits in capitals: a spelling no checksum gives. */
const upper = (a: Address): string => `0x${a.slice(2).toUpperCase()}`;

describe("resolveAccountArg", () => {
  test("an account of before is found by its address in any letter case, and named by its id", () => {
    const id = seedLegacyAccount(db, LEGACY);
    for (const value of [LEGACY, LEGACY.toLowerCase(), upper(LEGACY)])
      expect(resolveAccountArg(accounts, value), value).toBe(id);
    expect(id).toBe(LEGACY);
  });

  test("a new-style account is found by its id and by its wallet in any letter case", () => {
    const id = signedIn(W1);
    expect(id).toMatch(/^acct_[0-9a-f]{32}$/);
    for (const value of [id, W1, W1.toLowerCase(), upper(W1)])
      expect(resolveAccountArg(accounts, value), value).toBe(id);
  });

  test("an account is found by a wallet it no longer holds", () => {
    const id = signedIn(W1);
    // A second key of the account, so the first can be retired.
    db.prepare(
      `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
       VALUES (?, ?, 'key', 'operator', ?)`,
    ).run(id, W2, T + 1);
    expect(accounts.endWallet(id, W1, "retired", T + 2)).toBe(true);
    expect(accounts.findByCurrentWallet(W1)).toBeUndefined();

    expect(resolveAccountArg(accounts, W1)).toBe(id);
    expect(resolveAccountArg(accounts, W1.toLowerCase())).toBe(id);
    expect(resolveAccountArg(accounts, W2)).toBe(id);
  });

  test("a wallet no account holds or held is refused, named in its checksummed spelling", () => {
    signedIn(W1);
    for (const value of [NOBODY, NOBODY.toLowerCase(), upper(NOBODY)])
      expect(
        thrown(() => resolveAccountArg(accounts, value)),
        value,
      ).toBe(`refusing: no account holds the wallet ${NOBODY}`);
  });

  test("an id of the new shape that no account has is refused", () => {
    signedIn(W1);
    const unknown = newAccountId();
    expect(thrown(() => resolveAccountArg(accounts, unknown))).toBe(
      `refusing: no account ${unknown}`,
    );
  });

  test("a value of neither shape is refused, repeated as it was given", () => {
    const id = signedIn(W1);
    for (const value of [
      "guardian-one",
      "0x1234",
      `${W1}0`,
      W1.slice(2),
      id.toUpperCase(),
      id.slice(0, -1),
      ` ${id}`,
      `${W1} `,
      "",
    ])
      expect(
        thrown(() => resolveAccountArg(accounts, value)),
        JSON.stringify(value),
      ).toBe(`refusing: ${value} is neither a wallet address nor an account id`);
  });
});
