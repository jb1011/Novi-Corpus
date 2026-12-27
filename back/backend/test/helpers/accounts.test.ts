/**
 * The accounts helpers of the tests (`./accounts`): `seedLegacyAccount` writes the rows the
 * backfill writes, and `acct` and `legacyCaller` give what their comments say.
 */
import Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { isLegacyAccountId } from "../../src/accounts/accountId";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate } from "../../src/persistence/db";
import { acct, legacyCaller, seedLegacyAccount } from "./accounts";

/** A test address, written in lower case so that the helpers' checksumming shows. */
const LOWER = "0x00000000000000000000000000000000000a11ce";
const CHECKSUMMED = getAddress(LOWER);
const AT_MS = 1_790_000_000_000;

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  migrate(db);
});
afterEach(() => db.close());

describe("seedLegacyAccount", () => {
  test("on a fresh database it writes one account of origin backfill and its one current wallet, as the backfill does", () => {
    expect(CHECKSUMMED).not.toBe(LOWER);
    const id = seedLegacyAccount(db, LOWER, AT_MS);
    expect(id).toBe(CHECKSUMMED);

    expect(db.prepare("SELECT * FROM accounts").all()).toEqual([
      { account_id: CHECKSUMMED, origin: "backfill", created_at: AT_MS, closed_at: null },
    ]);
    expect(
      db
        .prepare(
          "SELECT account_id, wallet, kind, proven_by, started_at, ended_at, end_reason FROM account_wallets",
        )
        .all(),
    ).toEqual([
      {
        account_id: CHECKSUMMED,
        wallet: CHECKSUMMED,
        kind: "key",
        proven_by: "backfill",
        started_at: AT_MS,
        ended_at: null,
        end_reason: null,
      },
    ]);

    // The repository reads the same rows back: the account, and the wallet as its one current one.
    const accounts = new SqliteAccountRepository(db);
    expect(accounts.find(id)).toEqual({
      accountId: id,
      origin: "backfill",
      createdAt: AT_MS,
      closedAt: null,
    });
    expect(accounts.currentWallets(id)).toEqual([
      {
        accountId: id,
        wallet: CHECKSUMMED,
        kind: "key",
        provenBy: "backfill",
        startedAt: AT_MS,
        endedAt: null,
        endReason: null,
      },
    ]);
    expect(accounts.findByCurrentWallet(LOWER)).toEqual(accounts.find(id));
  });
});

describe("acct and legacyCaller", () => {
  test("acct gives the wallet's legacy id: the address in EIP-55", () => {
    expect(acct(LOWER)).toBe(CHECKSUMMED);
    expect(acct(CHECKSUMMED)).toBe(CHECKSUMMED);
    expect(isLegacyAccountId(acct(LOWER))).toBe(true);
    expect(() => acct("0x1234")).toThrow(/is invalid/);
  });

  test("legacyCaller gives a caller whose account is the wallet's legacy id and whose wallet is the wallet", () => {
    expect(legacyCaller(LOWER)).toEqual({ accountId: CHECKSUMMED, wallet: CHECKSUMMED });
    expect(legacyCaller(LOWER).accountId).toBe(acct(LOWER));
    expect(() => legacyCaller("0x1234")).toThrow(/is invalid/);
  });
});
