/**
 * The four tables of a founder's Face ID sign-in: the invitations, the challenges, the sign-ins and
 * the owner wallets reserved with them. The rules here are the database's own, whatever writes, so
 * most cases are plain SQL; the repositories are read against them.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { beforeEach, describe, expect, test } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import {
  SqliteAccessInviteRepository,
  inviteCodeHash,
  newInviteCode,
} from "../../src/persistence/accessInviteRepository";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteFounderSignInRepository } from "../../src/persistence/founderSignInRepository";
import { SqliteReservedOwnerWalletRepository } from "../../src/persistence/reservedOwnerWalletRepository";

const T0 = 1_800_000_000_000;
const wallet = (n: number): Address =>
  getAddress(`0x${(0xfade00 + n).toString(16).padStart(40, "0")}`);
const HASH = inviteCodeHash("code-one");
const HASH_2 = inviteCodeHash("code-two");

let db: Database.Database;
let invites: SqliteAccessInviteRepository;
let signIns: SqliteFounderSignInRepository;
let reserved: SqliteReservedOwnerWalletRepository;
let accounts: SqliteAccountRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  invites = new SqliteAccessInviteRepository(db);
  signIns = new SqliteFounderSignInRepository(db);
  reserved = new SqliteReservedOwnerWalletRepository(db);
  accounts = new SqliteAccountRepository(db);
  return () => db.close();
});

function open(address: Address): AccountId {
  const opened = accounts.openForSignIn(address, T0);
  if ("refused" in opened) throw new Error("refused");
  return opened.account.accountId;
}
/** Closes an account, as the joining of two accounts does. */
const close = (accountId: AccountId) =>
  db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(T0 + 9, accountId);

function invite(codeHash = HASH) {
  invites.create({ codeHash, label: "pilot-a", operator: "op-a", osUser: "os-a", at: T0 });
}
function note(credentialId = "cred-1", inviteHash: string | null = null) {
  signIns.note({
    credentialId,
    challenge: "challenge-1",
    inviteHash,
    rpId: "app.example.com",
    keptOn: "this_device",
    at: T0,
  });
}
/** A `ready` sign-in of a new account whose key 0 is `wallet(n)`. */
function ready(n = 0, credentialId = `cred-${n}`, inviteHash: string | null = null): AccountId {
  note(credentialId, inviteHash);
  const accountId = open(wallet(n));
  signIns.markReady(credentialId, {
    accountId,
    subOrganizationId: `org-${n}`,
    userId: "user",
    walletId: "wallet",
    signInWallet: wallet(n),
    at: T0 + 1,
  });
  return accountId;
}
const rows = (table: string) => db.prepare(`SELECT * FROM ${table}`).all();
/** `INSERT OR REPLACE` of the table's first row, with some columns changed. */
function replaceFirst(table: string, change: Record<string, unknown> = {}) {
  const row = { ...(rows(table)[0] as Record<string, unknown>), ...change };
  const columns = Object.keys(row);
  db.prepare(
    `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((c) => `@${c}`).join(", ")})`,
  ).run(row);
}

describe("access_invites", () => {
  test("an invitation is used once, by one account, and nothing else of it ever changes", () => {
    invite();
    const accountId = open(wallet(0));
    const other = open(wallet(1));
    expect(invites.use(HASH, accountId, T0 + 5)).toBe(true);
    expect(invites.use(HASH, other, T0 + 6)).toBe(false);
    expect(invites.find(HASH)).toEqual({
      codeHash: HASH,
      label: "pilot-a",
      createdBy: "op-a",
      createdOsUser: "os-a",
      createdAt: T0,
      usedAt: T0 + 5,
      accountId,
    });
    const update = (sql: string) => () => db.prepare(`UPDATE access_invites SET ${sql}`).run();
    expect(update("used_at = NULL, account_id = NULL")).toThrow(/used once/);
    expect(update(`account_id = '${other}'`)).toThrow(/used once/);
    invite(HASH_2);
    expect(update("label = 'pilot-b' WHERE used_at IS NULL")).toThrow(/used once/);
    // Nor with the use itself.
    for (const change of [
      "label = 'pilot-b'",
      `code_hash = '${inviteCodeHash("code-three")}'`,
      "created_by = 'op-b'",
      "created_os_user = 'os-b'",
      "created_at = created_at + 1",
    ])
      expect(
        update(`used_at = ${T0 + 6}, account_id = '${other}', ${change} WHERE used_at IS NULL`),
        change,
      ).toThrow(/used once/);
    expect(() => db.prepare("DELETE FROM access_invites WHERE used_at IS NOT NULL").run()).toThrow(
      /used once/,
    );
  });

  test("used says when and by whom, or neither", () => {
    invite();
    expect(() => db.prepare("UPDATE access_invites SET used_at = ?").run(T0)).toThrow(/CHECK/);
  });

  test("a used invitation is not made new again by a second insert, a REPLACE included", () => {
    invite();
    invites.use(HASH, open(wallet(0)), T0 + 5);
    expect(() => invite()).toThrow();
    expect(() => replaceFirst("access_invites", { used_at: null, account_id: null })).toThrow(
      /used once/,
    );
    expect(invites.find(HASH)?.usedAt).toBe(T0 + 5);
  });

  test("only a code's hash is a row's name, and the label keeps the access list's rule", () => {
    const create = (codeHash: string, label: string) =>
      invites.create({ codeHash, label, operator: "op-a", osUser: "os-a", at: T0 });
    expect(() => create("code-one", "pilot-a")).toThrow(/CHECK/);
    expect(() => create(HASH, "Marie Dupont")).toThrow(/CHECK/);
    expect(() => create(HASH, "a")).toThrow(/CHECK/);
  });

  test("a new code is 20 random characters", () => {
    const codes = Array.from({ length: 200 }, newInviteCode);
    for (const code of codes) expect(code).toMatch(/^[a-z2-9]{20}$/);
    expect(new Set(codes).size).toBe(200);
  });
});

describe("founder_challenges", () => {
  const issue = (challenge: string, boundTo = "open") =>
    signIns.issueChallenge({ challenge, boundTo, at: T0, expiresAt: T0 + 1000 });

  test("a challenge is taken once, for what it was bound to, before it expires", () => {
    issue("c-1", `invite:${HASH}`);
    issue("c-2");
    expect(signIns.consumeChallenge("c-1", "open", T0 + 1)).toBe(false);
    expect(signIns.consumeChallenge("c-1", `invite:${HASH_2}`, T0 + 1)).toBe(false);
    expect(signIns.consumeChallenge("c-1", `invite:${HASH}`, T0 + 999)).toBe(true);
    expect(signIns.consumeChallenge("c-1", `invite:${HASH}`, T0 + 999)).toBe(false);
    expect(signIns.consumeChallenge("c-2", "open", T0 + 1000)).toBe(false);
  });

  test("an expired one is swept when the next is given", () => {
    issue("c-1");
    signIns.issueChallenge({
      challenge: "c-3",
      boundTo: "open",
      at: T0 + 1000,
      expiresAt: T0 + 2000,
    });
    expect(rows("founder_challenges")).toHaveLength(1);
  });

  test("a challenge that is over when it is given is none", () => {
    expect(() =>
      signIns.issueChallenge({ challenge: "c-1", boundTo: "open", at: T0, expiresAt: T0 }),
    ).toThrow(/CHECK/);
  });

  test("a challenge is never written over, a REPLACE included", () => {
    issue("c-1", `invite:${HASH}`);
    expect(() => issue("c-1")).toThrow();
    expect(() => replaceFirst("founder_challenges", { bound_to: "open" })).toThrow(/written once/);
  });
});

describe("founder_sign_ins", () => {
  test("a row is born noted and reads back", () => {
    invite();
    note("cred-1", HASH);
    expect(signIns.find("cred-1")).toMatchObject({
      credentialId: "cred-1",
      state: "noted",
      challenge: "challenge-1",
      inviteHash: HASH,
      rpId: "app.example.com",
      keptOn: "this_device",
      notedAt: T0,
      releasedAt: null,
      creationSentAt: null,
      accountId: null,
      signInWallet: null,
    });
    const accountId = open(wallet(0));
    expect(() =>
      db
        .prepare(
          `INSERT INTO founder_sign_ins (credential_id, state, challenge, rp_id, kept_on, noted_at,
             account_id, sub_organization_id, user_id, wallet_id, sign_in_wallet, ready_at)
           VALUES ('cred-2', 'ready', 'c', 'r', 'this_device', ?, ?, 'o', 'u', 'w', ?, ?)`,
        )
        .run(T0, accountId, wallet(0), T0),
    ).toThrow(/born noted/);
    const born = (keptOn: string, releasedAt: number | null) => () =>
      db
        .prepare(
          `INSERT INTO founder_sign_ins
             (credential_id, state, challenge, rp_id, kept_on, noted_at, released_at)
           VALUES ('cred-3', 'noted', 'c', 'r', ?, ?, ?)`,
        )
        .run(keptOn, T0, releasedAt);
    expect(born("this_device", T0)).toThrow(/born noted/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO founder_sign_ins
             (credential_id, state, challenge, rp_id, kept_on, noted_at, creation_sent_at)
           VALUES ('cred-3', 'noted', 'c', 'r', 'this_device', ?, ?)`,
        )
        .run(T0, T0),
    ).toThrow(/born noted/);
    expect(born("a_friend", null)).toThrow(/CHECK/);
    born("password_manager", null)();
  });

  test("a credential id has one form: base64url without padding", () => {
    for (const bad of ["", "cred=", "cred+1", "cred/1", "cred 1"])
      expect(() => note(bad), bad).toThrow(/CHECK/);
  });

  test("a row becomes ready once, whole, and stays so", () => {
    const accountId = ready(0);
    expect(signIns.find("cred-0")).toMatchObject({
      state: "ready",
      accountId,
      subOrganizationId: "org-0",
      userId: "user",
      walletId: "wallet",
      signInWallet: wallet(0),
      readyAt: T0 + 1,
      loginCheckedAt: T0 + 1,
      loginClean: true,
    });
    expect(signIns.findByWallet(wallet(0).toLowerCase())?.credentialId).toBe("cred-0");
    expect(signIns.findBySubOrganization("org-0")?.credentialId).toBe("cred-0");
    const again = {
      accountId,
      subOrganizationId: "org-0b",
      userId: "user",
      walletId: "wallet",
      signInWallet: wallet(0),
      at: T0 + 2,
    };
    expect(signIns.markReady("cred-0", again)).toBe(false);
    const set = (sql: string) => () => db.prepare(`UPDATE founder_sign_ins SET ${sql}`).run();
    for (const change of [
      "sign_in_wallet = '0x00000000000000000000000000000000000000aa'",
      "sub_organization_id = 'org-9'",
      "user_id = 'other'",
      "wallet_id = 'other'",
      "ready_at = ready_at + 1",
      `creation_sent_at = ${T0 + 5}`,
      "noted_at = noted_at + 1",
      "challenge = 'other'",
      "kept_on = 'password_manager'",
      "rp_id = 'other'",
      "credential_id = 'other'",
      "invite_hash = NULL, released_at = 1800000000005",
      `state = 'noted', account_id = NULL, sub_organization_id = NULL, user_id = NULL,
       wallet_id = NULL, sign_in_wallet = NULL, ready_at = NULL, login_checked_at = NULL,
       login_clean = NULL`,
    ])
      expect(set(change), change).toThrow();
    expect(set("state = 'noted'")).toThrow(/moves once/);
    expect(set("login_clean = NULL")).toThrow(/CHECK/);
  });

  test("when its creations left is kept, the last one, in unix milliseconds and on a noted row only", () => {
    note("cred-1");
    expect(signIns.creationSent("cred-1", T0 + 5, null)).toBe(true);
    expect(signIns.creationSent("cred-1", T0 + 6, T0 + 5)).toBe(true);
    expect(signIns.find("cred-1")?.creationSentAt).toBe(T0 + 6);
    expect(() => signIns.creationSent("cred-1", 1_800_000_000, T0 + 6)).toThrow(/CHECK/);
    expect(signIns.creationSent("cred-9", T0, null)).toBe(false);
    ready(0);
    expect(signIns.creationSent("cred-0", T0 + 5, null)).toBe(false);
  });

  test("a creation is kept only over the last one that was read: whoever read before another left keeps nothing", () => {
    note("cred-1");
    expect(signIns.creationSent("cred-1", T0 + 5, T0)).toBe(false);
    expect(signIns.creationSent("cred-1", T0 + 5, null)).toBe(true);
    expect(signIns.creationSent("cred-1", T0 + 6, null)).toBe(false);
    expect(signIns.creationSent("cred-1", T0 + 6, T0 + 4)).toBe(false);
    expect(signIns.find("cred-1")?.creationSentAt).toBe(T0 + 5);
  });

  test("the invitation is the row's word: none is released over a creation that left since the row was read, and no creation is kept for a released one", () => {
    invite();
    note("cred-1", HASH);
    signIns.creationSent("cred-1", T0 + 5, null);
    expect(signIns.release("cred-1", T0 + 9, null)).toBe(false);
    expect(signIns.release("cred-1", T0 + 9, T0 + 4)).toBe(false);
    expect(signIns.find("cred-1")?.releasedAt).toBeNull();
    expect(signIns.release("cred-1", T0 + 9, T0 + 5)).toBe(true);
    expect(signIns.creationSent("cred-1", T0 + 10, T0 + 5)).toBe(false);
    expect(signIns.find("cred-1")?.creationSentAt).toBe(T0 + 5);
    signIns.takeBack("cred-1");
    expect(signIns.creationSent("cred-1", T0 + 10, T0 + 5)).toBe(true);
  });

  test("a noted row changes in nothing but its release and its last creation", () => {
    invite();
    invite(HASH_2);
    note("cred-1", HASH);
    const set = (sql: string) => () => db.prepare(`UPDATE founder_sign_ins SET ${sql}`).run();
    for (const change of [
      `invite_hash = '${HASH_2}'`,
      "challenge = 'other'",
      "kept_on = 'password_manager'",
      "noted_at = noted_at + 1",
      "credential_id = 'other'",
    ])
      expect(set(change), change).toThrow(/moves once/);
    expect(set(`login_checked_at = ${T0}, login_clean = 1`)).toThrow(/CHECK/);
    expect(signIns.release("cred-1", T0 + 5, null)).toBe(true);
    expect(signIns.release("cred-1", T0 + 6, null)).toBe(false);
    expect(signIns.find("cred-1")?.releasedAt).toBe(T0 + 5);
    expect(signIns.takeBack("cred-1")).toBe(true);
    expect(signIns.find("cred-1")?.releasedAt).toBeNull();
  });

  test("a noted row can be deleted, a ready one never", () => {
    note("cred-1");
    expect(signIns.forget("cred-1", null)).toBe(true);
    expect(signIns.find("cred-1")).toBeUndefined();
    // Not when another creation left since the one that is given.
    note("cred-1");
    signIns.creationSent("cred-1", T0 + 5, null);
    expect(signIns.forget("cred-1", null)).toBe(false);
    expect(signIns.forget("cred-1", T0 + 4)).toBe(false);
    expect(signIns.forget("cred-1", T0 + 5)).toBe(true);
    ready(0);
    expect(signIns.forget("cred-0", null)).toBe(false);
    expect(() => db.prepare("DELETE FROM founder_sign_ins").run()).toThrow(/never deleted/);
  });

  test("one row holds an invitation; a released one does not", () => {
    invite();
    note("cred-1", HASH);
    expect(signIns.holderOf(HASH)?.credentialId).toBe("cred-1");
    expect(() => note("cred-2", HASH)).toThrow();
    signIns.release("cred-1", T0 + 5, null);
    expect(signIns.holderOf(HASH)).toBeUndefined();
    note("cred-2", HASH);
    expect(signIns.holderOf(HASH)?.credentialId).toBe("cred-2");
    expect(() => signIns.takeBack("cred-1")).toThrow();
  });

  test("no insert or update lands on a stored row, a REPLACE included", () => {
    invite();
    ready(0, "cred-0", HASH);
    const free = {
      state: "noted",
      invite_hash: null,
      account_id: null,
      sub_organization_id: null,
      user_id: null,
      wallet_id: null,
      sign_in_wallet: null,
      ready_at: null,
      login_checked_at: null,
      login_clean: null,
    };
    // The same credential, and another one that holds the same invitation.
    expect(() => replaceFirst("founder_sign_ins", free)).toThrow(/never written over/);
    expect(() =>
      replaceFirst("founder_sign_ins", { ...free, credential_id: "cred-9", invite_hash: HASH }),
    ).toThrow(/never written over/);
    // An update that would take a ready row's account, wallet or invitation, and so remove it.
    note("cred-1");
    const take = (org: string, signInWallet: Address) => () =>
      db
        .prepare(
          `UPDATE OR REPLACE founder_sign_ins SET state = 'ready', account_id = @account,
             sub_organization_id = @org, user_id = 'u', wallet_id = 'w', sign_in_wallet = @wallet,
             ready_at = @at WHERE credential_id = 'cred-1'`,
        )
        .run({ account: open(wallet(1)), org, wallet: signInWallet, at: T0 + 2 });
    expect(take("org-0", wallet(1))).toThrow(/never written over/);
    expect(take("org-1", wallet(0))).toThrow(/never written over/);
    // A released row that would take its invitation from the one that holds it now.
    db.prepare("DELETE FROM founder_sign_ins WHERE credential_id = 'cred-1'").run();
    invite(HASH_2);
    note("cred-2", HASH_2);
    signIns.release("cred-2", T0 + 5, null);
    note("cred-3", HASH_2);
    expect(() =>
      db
        .prepare(
          "UPDATE OR REPLACE founder_sign_ins SET released_at = NULL WHERE credential_id = 'cred-2'",
        )
        .run(),
    ).toThrow(/never written over/);
    expect(signIns.find("cred-3")).toBeDefined();
    expect(signIns.find("cred-0")?.state).toBe("ready");
  });

  test("an account changes only from a closed one to an open one", () => {
    const from = ready(0);
    const to = open(wallet(1));
    const move = (account: string) => () =>
      db.prepare("UPDATE founder_sign_ins SET account_id = ?").run(account);
    expect(move(to)).toThrow(/closed/);
    close(from);
    const closed = open(wallet(2));
    close(closed);
    expect(move(closed)).toThrow(/closed/);
    move(to)();
    expect(signIns.find("cred-0")?.accountId).toBe(to);
  });

  test("the login's check is kept with its time, and nothing is kept for a row that is not ready", () => {
    ready(0);
    expect(signIns.recordLogin("org-0", { at: T0 + 50, clean: false })).toBe(true);
    expect(signIns.find("cred-0")).toMatchObject({ loginCheckedAt: T0 + 50, loginClean: false });
    expect(signIns.recordLogin("org-7", { at: T0 + 50, clean: true })).toBe(false);
  });
});

describe("reserved_owner_wallets", () => {
  const reserve = (
    n: number,
    accountId: AccountId,
    more: Partial<{ org: string; index: number }> = {},
  ) =>
    reserved.reserve({
      subOrganizationId: more.org ?? "org-0",
      keyIndex: more.index ?? 1,
      accountId,
      wallet: wallet(n),
      at: T0,
    });

  test("a wallet is reserved for the account of a ready sign-in and found in any letter case", () => {
    const accountId = ready(0);
    reserve(11, accountId);
    expect(reserved.find(wallet(11).toLowerCase())).toEqual({
      subOrganizationId: "org-0",
      keyIndex: 1,
      accountId,
      wallet: wallet(11),
      reservedAt: T0,
    });
    expect(reserved.find(wallet(12))).toBeUndefined();
    expect(reserved.find("nothing")).toBeUndefined();
  });

  test("an account's wallet is never reserved, held now or once", () => {
    const accountId = ready(0);
    expect(() => reserve(0, accountId)).toThrow(/an account's wallet/);
    const other = open(wallet(5));
    close(other);
    expect(() => reserve(5, accountId)).toThrow(/an account's wallet/);
    expect(() =>
      reserved.reserve({
        subOrganizationId: "org-0",
        keyIndex: 1,
        accountId,
        wallet: wallet(5).toLowerCase() as Address,
        at: T0,
      }),
    ).toThrow(/an account's wallet/);
  });

  test("only under a ready sign-in of the same account", () => {
    const accountId = ready(0);
    const other = open(wallet(1));
    note("cred-2");
    expect(() => reserve(11, other)).toThrow(/ready sign-in/);
    expect(() => reserve(11, accountId, { org: "org-7" })).toThrow(/ready sign-in/);
  });

  test("key 0 is not reserved, a wallet is reserved once, and no row changes, leaves or is written over", () => {
    const accountId = ready(0);
    expect(() => reserve(11, accountId, { index: 0 })).toThrow(/CHECK/);
    expect(() => reserve(11, accountId, { index: 1.5 })).toThrow(/CHECK/);
    reserve(11, accountId);
    expect(() => reserve(12, accountId)).toThrow();
    expect(() => reserve(11, accountId, { index: 2 })).toThrow();
    expect(() => replaceFirst("reserved_owner_wallets", { wallet: wallet(12) })).toThrow(
      /never written over/,
    );
    expect(() => replaceFirst("reserved_owner_wallets", { key_index: 2 })).toThrow(
      /never written over/,
    );
    const set = (sql: string) => () => db.prepare(`UPDATE reserved_owner_wallets SET ${sql}`).run();
    for (const change of [
      `wallet = '${wallet(12)}'`,
      "key_index = 2",
      "reserved_at = reserved_at + 1",
      "sub_organization_id = 'org-9'",
    ])
      expect(set(change), change).toThrow(/in only its account/);
    expect(() => db.prepare("DELETE FROM reserved_owner_wallets").run()).toThrow(/never deleted/);
  });

  test("its account changes only from a closed one to an open one", () => {
    const from = ready(0);
    reserve(11, from);
    const to = open(wallet(1));
    const move = (account: string) => () =>
      db.prepare("UPDATE reserved_owner_wallets SET account_id = ?").run(account);
    expect(move(to)).toThrow(/closed/);
    close(from);
    const closed = open(wallet(2));
    close(closed);
    expect(move(closed)).toThrow(/closed/);
    move(to)();
    expect(reserved.find(wallet(11))?.accountId).toBe(to);
  });

  test("a reserved wallet can still join its account's list", () => {
    const accountId = ready(0);
    reserve(11, accountId);
    db.prepare(
      `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
       VALUES (?, ?, 'statement', ?)`,
    ).run(accountId, wallet(11), T0 + 3);
    expect(accounts.holdsCurrent(accountId, wallet(11))).toBe(true);
  });
});
