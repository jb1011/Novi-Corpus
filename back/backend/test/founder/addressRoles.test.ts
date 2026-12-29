/**
 * What an address already is to us: one role per address, the first found in a fixed order. The
 * sign-in and the operator's command that opens an account both read it, so a role that is missed
 * lets one address be two things.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, test } from "vitest";
import { loadConfig } from "../../src/config/env";
import { addressRolesOf, platformAddresses } from "../../src/founder/addressRoles";
import { accountAddresses } from "../../src/guardianAccount/safeAccount";
import { potAddresses } from "../../src/legalBody/safePot";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";

const T0 = 1_800_000_000_000;
const address = (n: number): Address =>
  getAddress(`0x${(0xabcde00 + n).toString(16).padStart(40, "0")}`);
const PLATFORM = address(99);

let db: Database.Database;
beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  // The rows below are read by one column each; what they refer to is not the subject.
  db.pragma("foreign_keys = OFF");
  return () => db.close();
});

/** The role of `n`, by its address in lower case and checksummed: one answer. */
function roleOf(n: number): string | null {
  const roles = addressRolesOf(db, [PLATFORM]);
  const role = roles.roleOf(address(n));
  expect(roles.roleOf(address(n).toLowerCase())).toBe(role);
  return role;
}

const accountOf = (n: number): string => {
  const opened = new SqliteAccountRepository(db).openForSignIn(address(n), T0);
  if ("refused" in opened) throw new Error("refused");
  return opened.account.accountId;
};

/** A reserved owner wallet, under a sign-in of the account of `signsIn`. */
function reserve(n: number, signsIn: number): string {
  const accountId = accountOf(signsIn);
  db.prepare(
    `INSERT INTO founder_sign_ins (credential_id, state, challenge, rp_id, kept_on, noted_at)
     VALUES ('cred', 'noted', 'c', 'r', 'this_device', ?)`,
  ).run(T0);
  db.prepare(
    `UPDATE founder_sign_ins SET state = 'ready', account_id = ?, sub_organization_id = 'org',
       user_id = 'u', wallet_id = 'w', sign_in_wallet = ?, ready_at = ?`,
  ).run(accountId, address(signsIn), T0);
  db.prepare(
    `INSERT INTO reserved_owner_wallets (sub_organization_id, key_index, account_id, wallet, reserved_at)
     VALUES ('org', 1, ?, ?, ?)`,
  ).run(accountId, address(n), T0);
  return accountId;
}

describe("the role of an address", () => {
  test("an address nobody knows, and a value that is no address, have none", () => {
    expect(roleOf(1)).toBeNull();
    expect(addressRolesOf(db, [PLATFORM]).roleOf("nothing")).toBeNull();
  });

  test("a wallet of an account, held now or once", () => {
    const accountId = accountOf(1);
    expect(roleOf(1)).toBe("account_wallet");
    db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(T0 + 1, accountId);
    expect(roleOf(1)).toBe("account_wallet");
  });

  test("an owner wallet kept for a company, until it joins its account's list", () => {
    const accountId = reserve(2, 1);
    expect(roleOf(2)).toBe("owner_wallet");
    db.prepare(
      `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
       VALUES (?, ?, 'statement', ?)`,
    ).run(accountId, address(2), T0 + 1);
    expect(roleOf(2)).toBe("account_wallet");
  });

  test("an agent's wallet, by each column that names one, in any letter case", () => {
    // Written past the tables' own rules: only the column that is read matters here.
    db.pragma("ignore_check_constraints = ON");
    for (const trigger of db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'trigger'
          AND tbl_name IN ('agreement_adoptions', 'legal_bodies', 'pot_declarations', 'entities')`,
      )
      .pluck()
      .all() as string[])
      db.exec(`DROP TRIGGER ${trigger}`);
    const columns = [
      ["agreement_adoptions", "agent_key"],
      ["legal_bodies", "identity_owner"],
      ["pot_declarations", "address"],
      ["entities", "operator"],
      ["entities", "previous_operator"],
      ["entities", "pocket_address"],
    ] as const;
    columns.forEach(([table, column], i) => {
      const n = 10 + i;
      expect(roleOf(n), `${table}.${column} before`).toBeNull();
      const others = (
        db.prepare(`PRAGMA table_info(${table})`).all() as {
          name: string;
          notnull: number;
          dflt_value: string | null;
          pk: number;
        }[]
      ).filter((c) => c.name !== column && c.notnull === 1 && c.dflt_value === null);
      const names = [column, ...others.map((c) => c.name)];
      // Half of them as a table keeps them in lower case, half checksummed.
      const value = i % 2 === 0 ? address(n) : address(n).toLowerCase();
      db.prepare(
        `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      ).run(value, ...others.map((_, k) => 1000 * i + k));
      expect(roleOf(n), `${table}.${column}`).toBe("agent_wallet");
    });
  });

  test("the platform's own", () => {
    expect(roleOf(99)).toBe("platform");
  });

  test("the first in the order wins: a wallet of an account, then an owner wallet, then the platform's", () => {
    reserve(2, 1);
    const roles = addressRolesOf(db, [address(1), address(2)]);
    expect(roles.roleOf(address(1))).toBe("account_wallet");
    expect(roles.roleOf(address(2))).toBe("owner_wallet");
  });
});

describe("the platform's own addresses", () => {
  const PLATFORM_KEY = `0x${"a".repeat(64)}` as const;
  const SUBMITTER_KEY = `0x${"c".repeat(64)}` as const;
  const cfg = {
    ...loadConfig({
      ARC_TESTNET_RPC_URL: "https://rpc.example",
      PLATFORM_PRIVATE_KEY: PLATFORM_KEY,
    }),
    controllerAddress: address(1),
    legalBodyFactory: address(2),
    factoryAddress: address(3),
    formation: { payment: { revenueAddress: address(4), submitterKey: SUBMITTER_KEY } },
  };

  test("the platform's key, its contracts, the payment's two wallets and every pinned piece", () => {
    const all = platformAddresses(cfg);
    const expected = [
      privateKeyToAccount(PLATFORM_KEY).address,
      privateKeyToAccount(SUBMITTER_KEY).address,
      address(1),
      address(2),
      address(3),
      address(4),
      cfg.identityRegistry,
      ...Object.values(potAddresses(cfg.chainId) ?? {}),
      ...Object.values(accountAddresses(cfg.chainId) ?? {}),
    ];
    expect(expected.length).toBeGreaterThan(15);
    for (const one of expected) {
      expect(all, one).toContain(one);
      expect(addressRolesOf(db, all).roleOf(one), one).toBe("platform");
    }
  });

  test("what a deployment does not set is left out", () => {
    expect(platformAddresses({})).toEqual([]);
  });
});
