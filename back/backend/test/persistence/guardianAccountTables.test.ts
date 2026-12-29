/**
 * The four tables of a founder's recovery kit and guardian accounts: the kits, their addresses, the
 * accounts planned with them and what was sent for each. The rules here are the database's own,
 * whatever writes, so most cases are plain SQL. A rule two objects hold (a guard against a REPLACE
 * and a unique index) is tested on each alone.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { beforeEach, describe, expect, test } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteGuardianAccountRepository } from "../../src/persistence/guardianAccountRepository";
import {
  type RecoveryKit,
  SqliteRecoveryKitRepository,
} from "../../src/persistence/recoveryKitRepository";
import { seedLegacyAccount } from "../helpers/accounts";
import { accountStates } from "../helpers/founderKits";

const T0 = 1_800_000_000_000;
/** Addresses with eighteen letters in a row, so that their checksummed form has capital ones and a
 *  letter case can differ. */
const at = (n: number): Address =>
  getAddress(`0x${"abcdef".repeat(3)}${n.toString(16).padStart(22, "0")}`);
/** The first address of the kit number `n`, whose hundred follow. */
const kitFrom = (n: number) => 1_000 * (n + 1);
const hash32 = (digit: string) => `0x${digit.repeat(64)}`;

let db: Database.Database;
let kits: SqliteRecoveryKitRepository;
let accounts: SqliteGuardianAccountRepository;
let s: ReturnType<typeof accountStates>;
let me: AccountId;
let other: AccountId;
let kit: RecoveryKit;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  kits = new SqliteRecoveryKitRepository(db);
  accounts = new SqliteGuardianAccountRepository(db);
  s = accountStates(db, () => T0 + 50);
  me = open(1);
  other = open(3);
  kit = keep(me, 0);
  return () => db.close();
});

function open(n: number): AccountId {
  const opened = new SqliteAccountRepository(db).openForSignIn(at(n), T0);
  if ("refused" in opened) throw new Error("refused");
  return opened.account.accountId;
}
const keep = (accountId: AccountId, n: number, at0 = T0 + n) =>
  kits.keep({
    accountId,
    addressesHash: hash32(String(n % 10)) as `0x${string}`,
    addresses: Array.from({ length: 100 }, (_, i) => at(kitFrom(n) + i)),
    at: at0,
  });
/** A new row's values by column: an unbound account of `me`, on number `i` of the kit. */
let made = 0;
const row = (i = 0, change: Record<string, unknown> = {}) => {
  made += 1;
  return {
    guardian_account_id: `ga_${made.toString(16).padStart(32, "0")}`,
    account_id: me,
    company_id: null,
    chain_id: 5042002,
    address: at(500_000 + made),
    owner: at(1),
    owner_kind: "sign_in_wallet",
    kit_id: kit.kitId,
    kit_index: i,
    kit_address: at(kitFrom(0) + i),
    salt_nonce: String(made),
    state: "planned",
    planned_at: T0 + 10,
    bound_at: null,
    created_at: null,
    created_block: null,
    create_tx_hash: null,
    code_seen_at: null,
    out_of_use_at: null,
    next_check_at: T0 + 10,
    checks: 0,
    ...change,
  };
};
function insert(table: string, values: Record<string, unknown>, or = "ABORT"): void {
  const columns = Object.keys(values);
  db.prepare(
    `INSERT OR ${or} INTO ${table} (${columns.join(", ")})
     VALUES (${columns.map((c) => `@${c}`).join(", ")})`,
  ).run(values);
}
/** Writes an account and answers its id. */
function planned(i = 0, change: Record<string, unknown> = {}): string {
  const values = row(i, change);
  insert("guardian_accounts", values);
  return values.guardian_account_id;
}
const bound = (i = 0, change: Record<string, unknown> = {}) =>
  planned(i, { company_id: s.company(me), bound_at: T0 + 10, ...change });
const update = (table: string, set: string, where = "1", or = "ABORT") =>
  db.prepare(`UPDATE OR ${or} ${table} SET ${set} WHERE ${where}`).run().changes;
const change = (id: string, set: string, or?: string) =>
  update("guardian_accounts", set, `guardian_account_id = '${id}'`, or);
const drop = (...triggers: string[]) => {
  for (const name of triggers) db.exec(`DROP TRIGGER ${name}`);
};
/** An owner wallet of a Face ID sign-in of `accountId`, reserved. */
function reserve(accountId: AccountId, n: number): void {
  signedUp(accountId, at(900_000 + n));
  db.prepare(
    `INSERT INTO reserved_owner_wallets (sub_organization_id, key_index, account_id, wallet, reserved_at)
     VALUES ('org', 1, ?, ?, ?)`,
  ).run(accountId, at(n), T0);
}
/** A ready Face ID sign-in of `accountId`, whose first wallet is `wallet`. */
function signedUp(accountId: AccountId, wallet: string): void {
  db.prepare(
    `INSERT INTO founder_sign_ins (credential_id, state, challenge, rp_id, kept_on, noted_at)
     VALUES ('cred', 'noted', 'c', 'r', 'this_device', ?)`,
  ).run(T0);
  db.prepare(
    `UPDATE founder_sign_ins SET state = 'ready', account_id = ?, sub_organization_id = 'org',
       user_id = 'u', wallet_id = 'w', sign_in_wallet = ?, ready_at = ?`,
  ).run(accountId, wallet, T0);
}
/** One more wallet on the account's list. */
const addWallet = (accountId: AccountId, n: number) =>
  db
    .prepare(
      `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
       VALUES (?, ?, 'statement', ?)`,
    )
    .run(accountId, at(n), T0);
const endWallet = (accountId: AccountId, n: number) =>
  new SqliteAccountRepository(db).endWallet(accountId, at(n), "screening", T0 + 5);

describe("recovery_kits", () => {
  test("a kit is kept current with its hundred addresses, and reads back", () => {
    expect(kit).toEqual({
      kitId: expect.stringMatching(/^kit_[0-9a-f]{32}$/),
      accountId: me,
      state: "current",
      addressesHash: hash32("0"),
      keptAt: T0,
      replacedAt: null,
    });
    expect(kits.current(me)).toEqual(kit);
    expect(kits.current(other)).toBeUndefined();
    expect(s.rows("recovery_kit_addresses")).toHaveLength(100);
    expect(kits.firstFree(kit.kitId)).toEqual({ kitIndex: 0, address: at(kitFrom(0)) });
    expect(kits.countUsed(kit.kitId)).toBe(0);
  });

  test("is replaced once, and nothing else of it ever changes", () => {
    for (const set of [
      `kit_id = 'kit_${"a".repeat(32)}'`,
      `account_id = '${other}'`,
      `addresses_hash = '${hash32("9")}'`,
      "kept_at = kept_at + 1",
    ]) {
      expect(() => update("recovery_kits", set), set).toThrow(/only replaced, once/);
      expect(
        () => update("recovery_kits", `state = 'replaced', replaced_at = ${T0 + 5}, ${set}`),
        set,
      ).toThrow(/only replaced, once/);
    }
    expect(kits.replacedAt(me, T0 + 5)).toBe(false);
    expect(kits.replace(kit.kitId, T0 + 5)).toBe(true);
    expect(kits.replace(kit.kitId, T0 + 6)).toBe(false);
    expect([kits.replacedAt(me, T0 + 5), kits.replacedAt(other, T0 + 5)]).toEqual([true, false]);
    expect(kits.current(me)).toBeUndefined();
    expect(() => update("recovery_kits", `replaced_at = ${T0 + 6}`)).toThrow(/only replaced/);
    expect(() => update("recovery_kits", "state = 'current', replaced_at = NULL")).toThrow(
      /only replaced/,
    );
  });

  test("replaced says when, or neither", () => {
    expect(() => update("recovery_kits", "state = 'replaced'")).toThrow(/CHECK/);
    drop("trg_recovery_kits_replaced_once");
    expect(() => update("recovery_kits", `replaced_at = ${T0 + 5}`)).toThrow(/CHECK/);
  });

  test("an account has one current kit, by the index and by the guard of a REPLACE", () => {
    expect(() => keep(me, 1)).toThrow(/never written over/);
    const second = { ...s.rows("recovery_kits")[0], kit_id: `kit_${"b".repeat(32)}` };
    expect(() => insert("recovery_kits", second, "REPLACE")).toThrow(/never written over/);
    drop("trg_recovery_kits_no_replace");
    expect(() => keep(me, 1)).toThrow(/UNIQUE/);
    // Another account's kit, and one after the first was replaced, are kept.
    keep(other, 2);
    kits.replace(kit.kitId, T0 + 5);
    keep(me, 1);
    expect(kits.countKeptSince(me, T0 - 1)).toBe(2);
    expect(kits.countKeptSince(me, T0)).toBe(1);
    expect(kits.countKeptSince(me, T0 + 1)).toBe(0);
  });

  test("a stored kit is never written over by its own id, nor deleted", () => {
    kits.replace(kit.kitId, T0 + 5);
    const first = { ...s.rows("recovery_kits")[0], account_id: other };
    for (const or of ["ABORT", "REPLACE"])
      expect(() => insert("recovery_kits", first, or)).toThrow(/never written over/);
    db.pragma("foreign_keys = OFF");
    expect(() => db.prepare("DELETE FROM recovery_kits").run()).toThrow(/never deleted/);
  });

  test("an id, a hash and a time have one form", () => {
    expect(() => update("recovery_kits", `state = 'replaced', replaced_at = ${T0 / 1000}`)).toThrow(
      /CHECK/,
    );
    const base = { ...s.rows("recovery_kits")[0], account_id: other };
    const id = `kit_${"b".repeat(32)}`;
    for (const wrong of [
      { kit_id: "kit_1" },
      { kit_id: `kit_${"B".repeat(32)}` },
      { kit_id: `ga_${"b".repeat(33)}` },
      { kit_id: id, addresses_hash: "0x12" },
      { kit_id: id, kept_at: T0 / 1000 },
      { kit_id: id, state: "kept" },
    ])
      expect(() => insert("recovery_kits", { ...base, ...wrong }), JSON.stringify(wrong)).toThrow(
        /CHECK/,
      );
  });
});

describe("recovery_kit_addresses", () => {
  /** One more address for the kit of `other`, which holds none. */
  const one = (address: string, change: Record<string, unknown> = {}) => ({
    kit_id: `kit_${"c".repeat(32)}`,
    kit_index: 0,
    address,
    ...change,
  });
  beforeEach(() => {
    insert("recovery_kits", {
      kit_id: `kit_${"c".repeat(32)}`,
      account_id: other,
      state: "current",
      addresses_hash: hash32("c"),
      kept_at: T0,
      replaced_at: null,
    });
  });
  const put = (values: Record<string, unknown>, or?: string) => () =>
    insert("recovery_kit_addresses", values, or);

  test("never changes and never leaves", () => {
    for (const set of ["kit_index = 7", `address = '${at(77)}'`, "address = lower(address)"])
      expect(() => update("recovery_kit_addresses", set, "kit_index = 99"), set).toThrow(
        /written once/,
      );
    expect(() => db.prepare("DELETE FROM recovery_kit_addresses").run()).toThrow(/never deleted/);
  });

  test("its number is a whole one of a hundred", () => {
    for (const kit_index of [1.5, 100, -1, "1st"])
      expect(put(one(at(77), { kit_index })), String(kit_index)).toThrow(/CHECK/);
    put(one(at(77), { kit_index: 99 }))();
  });

  test("is an address, and not the zero one", () => {
    for (const address of ["0x12", `0x${"0".repeat(40)}`, "none"])
      expect(put(one(address)), address).toThrow(/CHECK/);
  });

  test("is in one kit, once, in any letter case: by the index, and by the guard of a REPLACE", () => {
    const taken = at(kitFrom(0) + 3);
    expect(taken).not.toBe(taken.toLowerCase());
    for (const or of ["ABORT", "REPLACE"])
      expect(put(one(taken.toLowerCase()), or)).toThrow(/never written over/);
    // A kit that was replaced keeps its addresses.
    kits.replace(kit.kitId, T0 + 5);
    expect(put(one(taken))).toThrow(/never written over/);
    drop("trg_recovery_kit_addresses_no_replace");
    expect(put(one(taken.toLowerCase()))).toThrow(/UNIQUE/);
  });

  test("a number is written once: by the key, and by the guard of a REPLACE", () => {
    put(one(at(77)))();
    for (const or of ["ABORT", "REPLACE"])
      expect(put(one(at(78)), or)).toThrow(/never written over/);
    drop("trg_recovery_kit_addresses_no_replace");
    expect(put(one(at(78)))).toThrow(/UNIQUE/);
  });

  test("is no wallet of an account, held now or once, no owner wallet and no guardian account", () => {
    const account = at(501);
    addWallet(me, 502);
    planned(0, { address: account, owner: at(502) });
    reserve(other, 503);
    endWallet(open(504), 504);
    const taken: [string, Address][] = [
      ["a wallet held now", at(3)],
      ["a wallet held once", at(504)],
      ["an owner wallet kept for a founder", at(503)],
      ["a guardian account", account],
      ["an owner of a guardian account", at(502)],
    ];
    for (const [why, address] of taken)
      for (const typed of [address, address.toLowerCase()])
        expect(put(one(typed)), why).toThrow(/has another role/);
    put(one(at(505)))();
    // An owner by the account's row alone.
    drop("trg_guardian_accounts_owner");
    bound(1, { owner: at(506) });
    for (const typed of [at(506), at(506).toLowerCase()])
      expect(put(one(typed, { kit_index: 1 }))).toThrow(/has another role/);
  });
});

describe("guardian_accounts", () => {
  test("a planned row reads back, unbound or bound from the start", () => {
    const base = {
      accountId: me,
      chainId: 5042002,
      owner: at(1),
      ownerKind: "sign_in_wallet" as const,
      kitId: kit.kitId,
      saltNonce: "340282366920938463463374607431768211455",
      plannedAt: T0 + 10,
    };
    const unbound = accounts.plan({
      ...base,
      companyId: null,
      address: at(601),
      kitIndex: 0,
      kitAddress: at(kitFrom(0)),
    });
    expect(unbound).toEqual({
      ...base,
      guardianAccountId: expect.stringMatching(/^ga_[0-9a-f]{32}$/),
      companyId: null,
      address: at(601),
      kitIndex: 0,
      kitAddress: at(kitFrom(0)),
      state: "planned",
      boundAt: null,
      createdAt: null,
      createdBlock: null,
      createTxHash: null,
      codeSeenAt: null,
      outOfUseAt: null,
      nextCheckAt: T0 + 10,
      checks: 0,
    });
    const companyId = s.company(me);
    const bound = accounts.plan({
      ...base,
      companyId,
      address: at(602),
      kitIndex: 1,
      kitAddress: at(kitFrom(0) + 1),
      plannedAt: T0 + 11,
    });
    expect(bound).toMatchObject({ companyId, boundAt: T0 + 11 });
    expect(accounts.unbound(me)).toEqual(unbound);
    expect(accounts.inUseOf(companyId)).toEqual(bound);
    expect(accounts.list(me)).toEqual([bound, unbound]);
    expect(accounts.list(other)).toEqual([]);
    expect(accounts.ofKit(kit.kitId)).toEqual([unbound, bound]);
    expect(kits.firstFree(kit.kitId)?.kitIndex).toBe(2);
    expect(kits.countUsed(kit.kitId)).toBe(2);
    expect(accounts.putOutOfUse(unbound.guardianAccountId, T0 + 20)).toBe(true);
    expect(accounts.putOutOfUse(unbound.guardianAccountId, T0 + 21)).toBe(false);
    expect(accounts.unbound(me)).toBeUndefined();
    expect(kits.firstFree(kit.kitId)?.kitIndex).toBe(0);
  });

  test("is born planned, in use, with nothing of a creation", () => {
    const company = { company_id: s.company(me), bound_at: T0 + 10 };
    for (const born of [
      { state: "created", created_at: T0 + 11, created_block: 7, ...company },
      { created_at: T0 + 11 },
      { created_block: 7 },
      { create_tx_hash: hash32("a") },
      { code_seen_at: T0 + 11 },
      { out_of_use_at: T0 + 11 },
      { checks: 1 },
    ])
      expect(() => planned(0, born), JSON.stringify(born)).toThrow(/born planned/);
  });

  test("an id, an address, a salt, a chain and a time have one form", () => {
    for (const wrong of [
      { guardian_account_id: "ga_1" },
      { guardian_account_id: `kit_${"a".repeat(31)}` },
      { address: "0x12" },
      { address: `0x${"0".repeat(40)}` },
      { owner_kind: "somebody" },
      { salt_nonce: "" },
      { salt_nonce: "0x1f" },
      { salt_nonce: "-1" },
      { salt_nonce: "007" },
      { salt_nonce: "1.5" },
      { salt_nonce: Buffer.from("12") },
      // 2^128, and one digit more than it has.
      { salt_nonce: "340282366920938463463374607431768211456" },
      { salt_nonce: "1000000000000000000000000000000000000000" },
      { chain_id: 0 },
      { chain_id: 1.5 },
      { planned_at: T0 / 1000 },
      { next_check_at: T0 / 1000 },
    ])
      expect(() => planned(0, wrong), JSON.stringify(wrong)).toThrow(/CHECK/);
    planned(0, { salt_nonce: "0" });
    const id = bound(1);
    for (const wrong of [
      `out_of_use_at = ${T0 / 1000}`,
      `code_seen_at = ${T0 / 1000}`,
      "code_seen_at = 'now'",
      "checks = -1",
      `state = 'created', created_at = ${T0 / 1000}, created_block = 7`,
      `state = 'created', created_at = ${T0 + 11}, created_block = -1`,
      `state = 'created', created_at = ${T0 + 11}, created_block = 7, create_tx_hash = '0x12'`,
    ])
      expect(() => change(id, wrong), wrong).toThrow(/CHECK/);
    expect(() => bound(2, { bound_at: T0 / 1000 })).toThrow(/CHECK/);
    // Nobody's wallet is the zero address, so its own rule is seen without that of the owners.
    drop("trg_guardian_accounts_owner");
    expect(() => bound(2, { owner: `0x${"0".repeat(40)}` })).toThrow(/CHECK/);
  });

  test("the account, its owner and its kit address are three addresses", () => {
    const own = at(1).toLowerCase();
    // An address of the kit that became a wallet of the account later.
    addWallet(me, kitFrom(0));
    // The other rules on these addresses aside.
    drop("trg_guardian_accounts_one_role", "trg_guardian_accounts_kit");
    const pairs: [string, Record<string, unknown>][] = [
      ["the account is its owner", { address: own }],
      ["the account is the kit", { address: at(kitFrom(0)).toLowerCase() }],
      ["the owner is the kit", { owner: at(kitFrom(0)).toLowerCase() }],
    ];
    for (const [why, same] of pairs) expect(() => planned(0, same), why).toThrow(/CHECK/);
  });

  test("a company and when it was bound come together; a creation has a company, a time and a block", () => {
    expect(() => planned(0, { company_id: s.company(me) })).toThrow(/CHECK/);
    expect(() => planned(0, { bound_at: T0 + 10 })).toThrow(/CHECK/);
    const unbound = planned(0);
    expect(() =>
      change(unbound, `state = 'created', created_at = ${T0 + 11}, created_block = 7`),
    ).toThrow(/CHECK/);
    const id = bound(1);
    expect(() => change(id, `state = 'created', created_at = ${T0 + 11}`)).toThrow(/CHECK/);
    expect(() => change(id, "state = 'created', created_block = 7")).toThrow(/CHECK/);
    expect(() => change(id, "state = 'gone'")).toThrow();
  });

  describe("each column is written once", () => {
    test("what the row was planned with, whatever else changes with it", () => {
      const id = planned(0);
      keep(other, 1);
      for (const set of [
        `guardian_account_id = 'ga_${"f".repeat(32)}'`,
        `account_id = '${other}'`,
        "chain_id = 1",
        `address = '${at(77)}'`,
        `owner = '${at(77)}'`,
        "owner_kind = 'owner_wallet'",
        "kit_index = 1",
        `kit_address = '${at(kitFrom(0) + 1)}'`,
        "salt_nonce = '77'",
        "planned_at = planned_at + 1",
      ])
        for (const more of ["", ", checks = 1", `, out_of_use_at = ${T0 + 11}`])
          expect(() => change(id, set + more), set + more).toThrow(/written once/);
      db.pragma("foreign_keys = OFF");
      expect(() => change(id, `kit_id = 'kit_${"d".repeat(32)}'`)).toThrow(/written once/);
      // The schedule is free.
      expect(change(id, `next_check_at = ${T0 + 60}, checks = checks + 1`)).toBe(1);
    });

    test("a company, once, on a planned row in use", () => {
      const [one, two] = [s.company(me), s.company(me)];
      const id = planned(0);
      s.bind(id, one);
      expect(s.account(id)).toMatchObject({ company_id: one, bound_at: T0 + 50 });
      expect(() => s.bind(id, two)).toThrow(/written once/);
      expect(() => change(id, "bound_at = bound_at + 1")).toThrow(/written once/);
      expect(() => change(id, "company_id = NULL, bound_at = NULL")).toThrow(/written once/);
      const gone = planned(1);
      s.putAway(gone);
      expect(() => s.bind(gone, two)).toThrow(/written once/);
      // Nor as it goes.
      const going = planned(1);
      expect(() =>
        change(going, `company_id = '${two}', bound_at = ${T0 + 11}, out_of_use_at = ${T0 + 11}`),
      ).toThrow(/written once/);
    });

    test("a creation, once, with its fields", () => {
      const id = bound(0);
      for (const set of [
        `created_at = ${T0 + 11}`,
        "created_block = 7",
        `create_tx_hash = '${hash32("a")}'`,
      ])
        expect(() => change(id, set), set).toThrow(/written once/);
      s.created(id);
      for (const set of [
        "state = 'planned', created_at = NULL, created_block = NULL",
        `created_at = ${T0 + 12}`,
        "created_block = 8",
        `create_tx_hash = '${hash32("a")}'`,
      ])
        expect(() => change(id, set), set).toThrow(/written once/);
    });

    test("when code was first read at its address, once, whatever becomes of the row", () => {
      const id = bound(0);
      expect(accounts.noteCode(id, T0 + 60)).toBe(true);
      expect(accounts.noteCode(id, T0 + 61)).toBe(false);
      expect(accounts.find(id)?.codeSeenAt).toBe(T0 + 60);
      for (const set of [`code_seen_at = ${T0 + 61}`, "code_seen_at = NULL"])
        expect(() => change(id, set), set).toThrow(/written once/);
      s.created(id);
      expect(() => change(id, "code_seen_at = NULL")).toThrow(/written once/);
      expect(change(id, `next_check_at = ${T0 + 70}`)).toBe(1);
      expect(s.account(id).code_seen_at).toBe(T0 + 60);
      // It is kept of a planned row in use, and of no other.
      const [gone, there] = [planned(1), bound(2)];
      s.putAway(gone);
      s.created(there);
      for (const other of [gone, there]) expect(accounts.noteCode(other, T0 + 60)).toBe(false);
    });

    test("out of use, once", () => {
      const id = planned(0);
      s.putAway(id);
      expect(() => change(id, `out_of_use_at = ${T0 + 12}`)).toThrow(/written once/);
      expect(() => change(id, "out_of_use_at = NULL")).toThrow(/written once/);
    });
  });

  test("is never deleted", () => {
    planned(0);
    expect(() => db.prepare("DELETE FROM guardian_accounts").run()).toThrow(/never deleted/);
  });

  describe("the company", () => {
    test("is one of the row's account, planned with it or bound later", () => {
      const theirs = s.company(other);
      expect(() => planned(0, { company_id: theirs, bound_at: T0 + 10 })).toThrow(
        /its own account/,
      );
      const id = planned(0);
      expect(() => s.bind(id, theirs)).toThrow(/its own account/);
      db.pragma("foreign_keys = OFF");
      expect(() => s.bind(id, "co_none")).toThrow(/its own account/);
      expect(() => planned(1, { company_id: "co_none", bound_at: T0 + 10 })).toThrow(
        /its own account/,
      );
    });

    test("of a legacy account is its own in any letter case", () => {
      const legacy = seedLegacyAccount(db, at(9), T0) as AccountId;
      kits.replace(kit.kitId, T0 + 1);
      const theirs = keep(legacy, 3);
      const on = (i: number) => ({
        account_id: legacy,
        owner: at(9),
        kit_id: theirs.kitId,
        kit_address: at(kitFrom(3) + i),
      });
      const company = s.company(legacy.toLowerCase());
      planned(0, { ...on(0), company_id: company, bound_at: T0 + 10 });
      s.bind(planned(1, on(1)), s.company(legacy.toUpperCase().replace("0X", "0x")));
    });

    test("may have another row once the first is put away, and either keeps its schedule", () => {
      const company_id = s.company(me);
      const first = planned(0, { company_id, bound_at: T0 + 10 });
      s.putAway(first);
      const second = planned(0, { company_id, bound_at: T0 + 10 });
      for (const id of [first, second])
        expect(change(id, `next_check_at = ${T0 + 60}, checks = checks + 1`)).toBe(1);
    });

    test("has one row in use: by the index, by the guard of a REPLACE, and when it is bound", () => {
      const company_id = s.company(me);
      const first = planned(0, { company_id, bound_at: T0 + 10 });
      const second = () => row(1, { company_id, bound_at: T0 + 10 });
      for (const or of ["ABORT", "REPLACE"])
        expect(() => insert("guardian_accounts", second(), or)).toThrow(/never written over/);
      const unbound = planned(1);
      for (const or of ["ABORT", "REPLACE"])
        expect(() =>
          change(unbound, `company_id = '${company_id}', bound_at = ${T0 + 11}`, or),
        ).toThrow(/never written over/);
      drop("trg_guardian_accounts_no_replace", "trg_guardian_accounts_no_replace_by_update");
      expect(() => s.bind(unbound, company_id)).toThrow(/UNIQUE/);
      s.putAway(unbound);
      expect(() => insert("guardian_accounts", second())).toThrow(/UNIQUE/);
      // Once the first is put away, there may be another.
      s.putAway(first);
      insert("guardian_accounts", second());
    });
  });

  test("an account has one unbound row in use: by the index, and by the guard of a REPLACE", () => {
    const first = planned(0);
    // Another account has its own.
    const theirs = keep(other, 1);
    planned(0, {
      account_id: other,
      owner: at(3),
      kit_id: theirs.kitId,
      kit_address: at(kitFrom(1)),
    });
    for (const or of ["ABORT", "REPLACE"])
      expect(() => insert("guardian_accounts", row(1), or)).toThrow(/never written over/);
    drop("trg_guardian_accounts_no_replace");
    expect(() => planned(1)).toThrow(/UNIQUE/);
    bound(1);
    s.putAway(first);
    planned(2);
  });

  test("an address is one row's, in any letter case, for good: by the index and by the guard", () => {
    const address = at(701);
    const first = planned(0, { address });
    s.putAway(first);
    const again = () => row(1, { address: address.toLowerCase() });
    for (const or of ["ABORT", "REPLACE"])
      expect(() => insert("guardian_accounts", again(), or)).toThrow(/never written over/);
    drop("trg_guardian_accounts_no_replace");
    expect(() => insert("guardian_accounts", again())).toThrow(/UNIQUE/);
  });

  test("a row is never written over by its own id", () => {
    const id = planned(0);
    s.putAway(id);
    expect(() =>
      insert("guardian_accounts", row(1, { guardian_account_id: id }), "REPLACE"),
    ).toThrow(/never written over/);
  });

  describe("the kit address", () => {
    test("is the one of its number, in the current kit of the row's account", () => {
      const theirs = keep(other, 1);
      const wrong: [string, Record<string, unknown>][] = [
        ["another number's", { kit_address: at(kitFrom(0) + 1) }],
        ["an address of no kit", { kit_address: at(77) }],
        ["another kit's id, with this kit's address", { kit_id: theirs.kitId }],
        [
          "another account's kit",
          { kit_id: theirs.kitId, kit_address: at(kitFrom(1)), account_id: me },
        ],
      ];
      for (const [why, values] of wrong)
        expect(() => planned(0, values), why).toThrow(/current kit/);
      kits.replace(kit.kitId, T0 + 5);
      expect(() => planned(0), "a kit that was replaced").toThrow(/current kit/);
      keep(me, 2);
      expect(() => planned(0), "the one before").toThrow(/current kit/);
    });

    test("in another letter case is the same", () => {
      planned(0, { kit_address: at(kitFrom(0)).toLowerCase() });
    });

    test("serves one row that counts: by the index and by the guards", () => {
      const first = bound(0);
      const second = () =>
        row(0, {
          company_id: s.company(me),
          bound_at: T0 + 10,
          kit_address: at(kitFrom(0)).toLowerCase(),
        });
      for (const or of ["ABORT", "REPLACE"])
        expect(() => insert("guardian_accounts", second(), or)).toThrow(/never written over/);
      // Put away, it is free again; the row that was put away cannot be created on it any more.
      s.putAway(first);
      const next = second();
      insert("guardian_accounts", next);
      const landed = `state = 'created', created_at = ${T0 + 60}, created_block = 7`;
      for (const or of ["ABORT", "REPLACE"])
        expect(() => change(first, landed, or)).toThrow(/never written over/);
      drop("trg_guardian_accounts_no_replace", "trg_guardian_accounts_no_replace_by_update");
      expect(() => change(first, landed)).toThrow(/UNIQUE/);
      expect(() => insert("guardian_accounts", second())).toThrow(/UNIQUE/);
    });

    test("of an account on chain is taken for good, for one that lands later too", () => {
      const early = bound(0);
      s.putAway(early);
      const next = bound(0);
      s.created(next);
      s.putAway(next);
      expect(() => s.created(early)).toThrow(/never written over/);
    });

    test("of an account on chain is not given to a new row", () => {
      const first = bound(0);
      s.created(first);
      s.putAway(first);
      expect(() => planned(0)).toThrow(/never written over/);
      drop("trg_guardian_accounts_no_replace");
      expect(() => planned(0)).toThrow(/UNIQUE/);
    });
  });

  test("an owner wallet owns one account that counts, a wallet of the founder's own any number", () => {
    reserve(me, 8);
    const owned = (i: number, owner = at(8)) => ({
      ...row(i, { company_id: s.company(me), bound_at: T0 + 10, owner }),
      owner_kind: "owner_wallet",
    });
    const first = owned(0);
    insert("guardian_accounts", first);
    for (const or of ["ABORT", "REPLACE"])
      expect(() =>
        insert("guardian_accounts", owned(1, at(8).toLowerCase() as Address), or),
      ).toThrow(/never written over/);
    bound(2);
    bound(3);
    s.putAway(first.guardian_account_id);
    const second = owned(1, at(8).toLowerCase() as Address);
    insert("guardian_accounts", second);
    const landed = `state = 'created', created_at = ${T0 + 60}, created_block = 7`;
    expect(() => change(first.guardian_account_id, landed, "REPLACE")).toThrow(
      /never written over/,
    );
    drop("trg_guardian_accounts_no_replace", "trg_guardian_accounts_no_replace_by_update");
    expect(() => change(first.guardian_account_id, landed)).toThrow(/UNIQUE/);
    s.created(second.guardian_account_id);
    s.putAway(second.guardian_account_id);
    expect(() => insert("guardian_accounts", owned(4, at(8).toLowerCase() as Address))).toThrow(
      /UNIQUE/,
    );
  });

  describe("whose wallet the owner is", () => {
    const REFUSED = /is not one its account may give/;
    const owned = (n: number, change: Record<string, unknown> = {}) => ({
      owner: at(n),
      owner_kind: "owner_wallet",
      ...change,
    });
    const lower = (n: number) => ({ owner: at(n).toLowerCase() });

    test("an owner wallet: one kept for the row's own account, in any letter case", () => {
      const theirs = keep(other, 1);
      const forOther = (i: number, values: Record<string, unknown>) => ({
        ...values,
        account_id: other,
        kit_id: theirs.kitId,
        kit_index: i,
        kit_address: at(kitFrom(1) + i),
      });
      reserve(other, 8);
      // Kept for another account, a wallet of the account that nobody kept, and nobody's.
      for (const n of [8, 1, 77])
        for (const values of [owned(n), owned(n, lower(n))])
          expect(() => planned(0, values), `${n}`).toThrow(REFUSED);
      s.putAway(planned(0, forOther(0, owned(8))));
      planned(0, forOther(0, owned(8, lower(8))));
    });

    test("a wallet of the founder's own: one of the row's own account, held now or once, in any letter case", () => {
      addWallet(me, 11);
      endWallet(me, 11);
      for (const n of [3, 77])
        for (const values of [{ owner: at(n) }, lower(n)])
          expect(() => planned(0, values), `${n}`).toThrow(REFUSED);
      for (const values of [{ owner: at(1) }, lower(1), { owner: at(11) }, lower(11)])
        s.putAway(planned(0, values));
    });

    test("not one kept for a founder's company, though it joined the account's list", () => {
      reserve(me, 8);
      addWallet(me, 8);
      for (const values of [{ owner: at(8) }, lower(8)])
        expect(() => planned(0, values)).toThrow(REFUSED);
      planned(0, owned(8));
    });

    test("not the wallet that signs in with Face ID, in any letter case", () => {
      signedUp(me, at(1).toLowerCase());
      for (const values of [{}, lower(1)]) {
        expect(() => planned(0, values)).toThrow(REFUSED);
        expect(() => bound(0, values)).toThrow(REFUSED);
      }
      // Another wallet of the same account owns as before.
      addWallet(me, 11);
      planned(0, { owner: at(11) });
    });

    test("unless its company has that owner already, from before the wallet was one of Face ID", () => {
      const company_id = s.company(me);
      const mine = { company_id, bound_at: T0 + 10 };
      s.putAway(planned(0));
      const first = planned(0, mine);
      signedUp(me, at(1));
      s.putAway(first);
      // Neither the account's next one nor another company.
      expect(() => planned(0)).toThrow(REFUSED);
      expect(() => bound(0)).toThrow(REFUSED);
      for (const values of [lower(1), {}]) s.putAway(planned(0, { ...mine, ...values }));
    });

    test.each([
      ["another wallet", { owner: at(11) }],
      ["the same as an owner wallet", { owner_kind: "owner_wallet" }],
      ["the same for another account", { account_id: "other" }],
    ])("a row of the company with %s is no such owner", (_, change) => {
      const company_id = s.company(me);
      const mine = { company_id, bound_at: T0 + 10 };
      const theirs = keep(other, 1);
      // A row the rules do not let in, to look at one of their conditions alone.
      drop("trg_guardian_accounts_owner", "trg_guardian_accounts_company");
      s.putAway(
        planned(0, {
          ...mine,
          ...change,
          ...("account_id" in change
            ? { account_id: other, kit_id: theirs.kitId, kit_address: at(kitFrom(1)) }
            : {}),
        }),
      );
      migrate(db);
      signedUp(me, at(1));
      expect(() => planned(0, mine)).toThrow(REFUSED);
    });

    test("the same is asked again when a company takes the row, and never after", () => {
      const own = planned(0);
      const kept = bound(1);
      signedUp(me, at(1));
      // Planned while the wallet was the founder's own; it is the one of their Face ID now.
      expect(() => s.bind(own, s.company(me))).toThrow(REFUSED);
      expect(s.account(own)).toMatchObject({ company_id: null, bound_at: null });
      s.putAway(own);
      // One a company has already goes on.
      expect(change(kept, "checks = 1")).toBe(1);
      expect(s.created(kept)).toBe(1);
    });

    test("an owner wallet the row's account no longer keeps takes no company", () => {
      reserve(me, 8);
      const id = planned(0, owned(8));
      drop("trg_reserved_owner_wallets_account_moves");
      update("reserved_owner_wallets", `account_id = '${other}'`);
      expect(() => s.bind(id, s.company(me))).toThrow(REFUSED);
      update("reserved_owner_wallets", `account_id = '${me}'`);
      expect(s.bind(id, s.company(me))).toBe(1);
    });
  });

  test("no wallet is an account or a kit address, and no kit address owns one", () => {
    reserve(other, 503);
    const theirs = keep(other, 1);
    // A wallet of the account, but an address of that kit first.
    addWallet(me, kitFrom(1) + 9);
    const wrong: [string, Record<string, unknown>][] = [
      ["the account is a wallet of an account", { address: at(3).toLowerCase() }],
      ["the account is an owner wallet", { address: at(503).toLowerCase() }],
      ["the owner is an address of a kit", { owner: at(kitFrom(1) + 9).toLowerCase() }],
    ];
    for (const [why, values] of wrong)
      expect(() => planned(0, values), why).toThrow(/has another role/);
    // An address of a kit that became a wallet later protects nothing.
    open(kitFrom(0));
    expect(() => planned(0)).toThrow(/has another role/);
    expect(theirs.state).toBe("current");
  });

  test("an address of a kit that became an owner wallet protects nothing", () => {
    reserve(other, kitFrom(0));
    expect(() => planned(0)).toThrow(/has another role/);
  });

  test("a planned row with something sent that can still land stays in use", () => {
    const id = bound(0);
    const hash = s.send(id);
    expect(() => s.putAway(id)).toThrow(/still land/);
    // It holds no other row.
    s.putAway(bound(2));
    s.dead(hash);
    s.putAway(id);
    // Created, it may go: there is nothing left to wait for.
    const onChain = bound(1);
    s.send(onChain);
    s.created(onChain);
    s.putAway(onChain);
  });
});

describe("guardian_account_sends", () => {
  const values = (id: string, change: Record<string, unknown> = {}) => ({
    tx_hash: hash32("a"),
    guardian_account_id: id,
    nonce: 1,
    raw_tx: "0x02",
    gas: 400_000,
    signed_at: T0 + 20,
    last_broadcast_at: null,
    dead_at: null,
    ...change,
  });
  const put = (v: Record<string, unknown>, or?: string) => () =>
    insert("guardian_account_sends", v, or);
  const edit = (set: string) => () => update("guardian_account_sends", set);

  test("is written for a planned account in use, of a company that is not abandoned", () => {
    const unbound = planned(0);
    expect(put(values(unbound))).toThrow(/planned, in use/);
    s.putAway(unbound);
    expect(put(values(unbound))).toThrow(/planned, in use/);
    const gone = bound(0);
    s.putAway(gone);
    expect(put(values(gone))).toThrow(/planned, in use/);
    const onChain = bound(1);
    s.created(onChain);
    expect(put(values(onChain))).toThrow(/planned, in use/);
    const company_id = s.company(me);
    const dropped = planned(2, { company_id, bound_at: T0 + 10 });
    s.abandon(company_id);
    expect(put(values(dropped))).toThrow(/planned, in use/);
    put(values(bound(3)))();
  });

  test("is born before it is sent out, and not dead", () => {
    const id = bound(0);
    for (const born of [{ last_broadcast_at: T0 + 21 }, { dead_at: T0 + 21 }])
      expect(put(values(id, born)), JSON.stringify(born)).toThrow(/born before it is sent/);
    put(values(id))();
  });

  test("one at a time can still land", () => {
    const id = bound(0);
    put(values(id))();
    const next = values(id, { tx_hash: hash32("b") });
    expect(put(next)).toThrow(/planned, in use/);
    expect(accounts.hasLiveSend(id)).toBe(true);
    s.dead(hash32("a"));
    expect(accounts.hasLiveSend(id)).toBe(false);
    put(next)();
    // Another account has its own.
    put(values(bound(1), { tx_hash: hash32("c") }))();
  });

  test("only says when it was last sent out, and that it is dead, once", () => {
    put(values(bound(0)))();
    const second = bound(1);
    for (const set of [
      `tx_hash = '${hash32("b")}'`,
      `guardian_account_id = '${second}'`,
      "nonce = 2",
      "raw_tx = '0x03'",
      "gas = 1",
      "signed_at = signed_at + 1",
    ])
      for (const more of ["", `, last_broadcast_at = ${T0 + 21}`])
        expect(edit(set + more), set + more).toThrow(/written once/);
    edit(`last_broadcast_at = ${T0 + 21}`)();
    edit(`last_broadcast_at = ${T0 + 22}`)();
    edit(`dead_at = ${T0 + 23}`)();
    expect(edit(`dead_at = ${T0 + 24}`)).toThrow(/written once/);
    expect(edit("dead_at = NULL")).toThrow(/written once/);
  });

  test("is never deleted, nor written over", () => {
    const id = bound(0);
    put(values(id))();
    s.dead(hash32("a"));
    for (const or of ["ABORT", "REPLACE"])
      expect(put(values(id, { nonce: 2 }), or)).toThrow(/never written over/);
    expect(() => db.prepare("DELETE FROM guardian_account_sends").run()).toThrow(/never deleted/);
  });

  test("a hash, a number and a time have one form", () => {
    const id = bound(0);
    for (const wrong of [
      { tx_hash: "0x12" },
      { nonce: -1 },
      { nonce: 1.5 },
      { raw_tx: "0x" },
      { gas: 0 },
      { signed_at: T0 / 1000 },
    ])
      expect(put(values(id, wrong)), JSON.stringify(wrong)).toThrow(/CHECK/);
    put(values(id))();
    for (const set of [`last_broadcast_at = ${T0 / 1000}`, `dead_at = ${T0 / 1000}`])
      expect(edit(set), set).toThrow(/CHECK/);
  });
});
