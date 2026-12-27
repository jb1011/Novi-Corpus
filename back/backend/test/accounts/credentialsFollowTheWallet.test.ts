/**
 * WHAT A WALLET MADE FOLLOWS THE WALLET.
 *
 * - The credentials (an API key, a passkey, a link code) name the wallet they were made with, and
 *   count only while that wallet is a current wallet of their account: once it ends, they stop,
 *   and a key made with the account's other wallet works.
 * - The access list names wallets: an account is on it while the list names a wallet the account
 *   holds or held, and an entry counts from the account's next request.
 * - The World ID exception list names wallets too. Its command finds the wallet's account, or
 *   opens one, and writes the person's record under it; the record is served while the entry is
 *   active and names a wallet its account holds or held (`FIND_BY_TENANT_SQL`).
 *
 * Over real databases, those of earlier builds among them (`earlierShapeDb`). Every key is a
 * fresh test key, every address a placeholder; none is anybody's wallet.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { accessDepsOf, assertListed } from "../../src/access/access";
import { type AccountId, NEW_ACCOUNT_ID, newAccountId } from "../../src/accounts/accountId";
import { buildApiApp } from "../../src/api/app";
import { SqliteNonceStore } from "../../src/auth/nonceStore";
import { addWorldException, removeWorldException } from "../../src/cli/worldException";
import type { Config } from "../../src/config/env";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteLinkCodeStore } from "../../src/persistence/linkCodeStore";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { EXCEPTION_CREDENTIAL, SqliteWorldStore } from "../../src/persistence/worldStore";
import { acct, seedLegacyAccount, sessionDepsOf, signInAs } from "../helpers/accounts";
import { worldFor } from "../helpers/customerCompanyFixtures";
import {
  EARLIER_SHAPES,
  SEED_MS,
  SEED_WORLD_ACTION,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";
import { JWT_SECRET, legalBodyOrderDeps, openLegalBodyStores } from "../helpers/legalBodyFixtures";

/** A placeholder wallet. */
const wallet = (n: number): Address =>
  getAddress(`0x${"ef".repeat(18)}${n.toString(16).padStart(4, "0")}`);

let db: Database.Database;
let printed: string[];

beforeEach(() => {
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** A second wallet of `accountId`, by plain SQL, then `ended` ended as retired, both now. */
function retireInFavourOf(accountId: AccountId, ended: Address, second: Address): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
     VALUES (?, ?, 'key', 'statement', ?)`,
  ).run(accountId, second, now);
  const changes = db
    .prepare(
      `UPDATE account_wallets SET ended_at = ?, end_reason = 'retired'
        WHERE account_id = ? AND lower(wallet) = lower(?) AND ended_at IS NULL`,
    )
    .run(now + 1, accountId, ended).changes;
  expect(changes).toBe(1);
}

// ── 8.6: the credentials ─────────────────────────────────────────────────────────────────────

describe("the credentials follow the wallet they were made with", () => {
  let seed: ReturnType<typeof seedEarlierShape>;
  let apiKeys: SqliteApiKeyStore;
  let passkeys: SqlitePasskeyStore;
  let linkCodes: SqliteLinkCodeStore;
  /** Inside the seed's link codes' ten minutes. */
  const AT = SEED_MS + 5_000;

  beforeEach(() => {
    db = earlierShapeDb("6470356c");
    seed = seedEarlierShape(db);
    migrate(db);
    apiKeys = new SqliteApiKeyStore(db);
    passkeys = new SqlitePasskeyStore(db);
    linkCodes = new SqliteLinkCodeStore(db);
  });

  /** The API over the seeded database, with its key doors. */
  const appOf = () =>
    buildApiApp({
      webOrigin: "*",
      nonceStore: new SqliteNonceStore(db),
      siweDomain: "wizard.local",
      chainId: 5042002,
      jwtSecret: JWT_SECRET,
      jwtTtlSec: 3600,
      ...sessionDepsOf(db),
      repo: new SqliteEntityRepository(db),
      apiKeys,
      passkeys,
    } as never);

  test("A's credentials work while A's wallet is current, and stop once it ends; a key minted by the second wallet's session verifies", async () => {
    const A = seed.accounts.A.session;
    expect(apiKeys.verify(seed.apiKeys.A.key)).toMatchObject({
      tenantId: A,
      wallet: A,
      id: seed.apiKeys.A.id,
    });
    expect(passkeys.get(A, seed.passkeys.A)).not.toBeNull();
    expect(passkeys.list(A).map((p) => p.id)).toEqual([seed.passkeys.A]);
    expect(linkCodes.consume(A, seed.linkCodes.A, AT)).toBe(true);
    expect(linkCodes.consume(A, seed.linkCodes.A, AT)).toBe(false);
    const fresh = linkCodes.issue({ accountId: acct(A), wallet: A }, AT, 600_000);

    const second = wallet(0xa2);
    retireInFavourOf(acct(A), A, second);

    expect(apiKeys.verify(seed.apiKeys.A.key)).toBeNull();
    expect(passkeys.get(A, seed.passkeys.A)).toBeNull();
    expect(passkeys.list(A)).toEqual([]);
    expect(linkCodes.consume(A, fresh, AT)).toBe(false);

    // The second wallet signs in to A's account, and mints a key through the door.
    const stores = sessionDepsOf(db);
    const { token, accountId } = await signInAs(stores, { address: second });
    expect(accountId).toBe(A);
    const res = await appOf().request("/api-keys", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ label: "second" }),
    });
    expect(res.status).toBe(201);
    const { key } = (await res.json()) as { key: string };
    expect(apiKeys.verify(key)).toMatchObject({ tenantId: A, wallet: second });
  });

  test("the account's API keys are listed only while the wallet each was minted with is current, as verify counts them", () => {
    const A = seed.accounts.A.session;
    expect(apiKeys.list(A).map((k) => k.id)).toEqual([seed.apiKeys.A.id]);
    const second = wallet(0xa2);
    retireInFavourOf(acct(A), A, second);
    expect(apiKeys.verify(seed.apiKeys.A.key)).toBeNull();
    expect(apiKeys.list(A)).toEqual([]);
    const minted = apiKeys.mint({ accountId: acct(A), wallet: second }, { label: "second" });
    expect(apiKeys.list(A).map((k) => [k.id, k.label])).toEqual([[minted.id, "second"]]);
  });

  test("C's credentials, with no other row, work the same way as A's did", () => {
    const C = seed.accounts.C.session;
    expect(apiKeys.verify(seed.apiKeys.C.key)).toMatchObject({ tenantId: C, wallet: C });
    expect(passkeys.get(C, seed.passkeys.C)).not.toBeNull();
    expect(passkeys.list(C).map((p) => p.id)).toEqual([seed.passkeys.C]);
    expect(linkCodes.consume(C, seed.linkCodes.C, AT)).toBe(true);
    expect(linkCodes.consume(C, seed.linkCodes.C, AT)).toBe(false);
  });

  test("a credential stored with no wallet counts for nothing", () => {
    const C = seed.accounts.C.session;
    for (const table of ["api_keys", "passkeys", "link_codes"])
      db.prepare(`UPDATE ${table} SET wallet = NULL WHERE owner_tenant = ?`).run(C);
    expect(apiKeys.verify(seed.apiKeys.C.key)).toBeNull();
    expect(passkeys.get(C, seed.passkeys.C)).toBeNull();
    expect(passkeys.list(C)).toEqual([]);
    expect(linkCodes.consume(C, seed.linkCodes.C, AT)).toBe(false);
  });

  test("a passkey and a link code made by a caller name its wallet", () => {
    const owner = wallet(0xc1);
    const accounts = new SqliteAccountRepository(db);
    const opened = accounts.openForSignIn(owner, Date.now());
    if ("refused" in opened) throw new Error("refused");
    const caller = { accountId: opened.account.accountId, wallet: owner };
    const id = passkeys.store(caller, {
      challenge: "Y2hhbGxlbmdl",
      attestation: {
        credentialId: "Y3JlZA",
        clientDataJson: "e30",
        attestationObject: "YQ",
        transports: ["internal"],
      },
    });
    const code = linkCodes.issue(caller, AT, 600_000);
    expect(db.prepare("SELECT owner_tenant, wallet FROM passkeys WHERE id = ?").get(id)).toEqual({
      owner_tenant: caller.accountId,
      wallet: owner,
    });
    expect(
      db.prepare("SELECT owner_tenant, wallet FROM link_codes WHERE code = ?").get(code),
    ).toEqual({ owner_tenant: caller.accountId, wallet: owner });
    expect(passkeys.get(caller.accountId, id)).not.toBeNull();
    expect(linkCodes.consume(caller.accountId, code, AT)).toBe(true);
  });
});

// ── 8.7: the access list ─────────────────────────────────────────────────────────────────────

describe("the access list names wallets, and an account is on it through any wallet it holds or held", () => {
  let list: SqliteAccessListRepository;
  let accounts: SqliteAccountRepository;

  beforeEach(() => {
    db = openDatabase(":memory:");
    migrate(db);
    list = new SqliteAccessListRepository(db);
    accounts = new SqliteAccountRepository(db);
  });

  const listWallet = (w: Address) =>
    expect(
      list.add({ address: w, label: "invited", at: Date.now(), operator: "ops", osUser: "ops" })
        .written,
    ).toBe(true);
  const opened = (w: Address): AccountId => {
    const r = accounts.openForSignIn(w, Date.now());
    if ("refused" in r) throw new Error("refused");
    return r.account.accountId;
  };

  test("listed when the list names its current wallet, or a wallet it held and ended; not listed when it names only another account's wallet", () => {
    const access = accessDepsOf(true, list, accounts);
    const first = wallet(1);
    const second = wallet(2);
    const id = opened(first);
    const other = opened(wallet(3));
    listWallet(first);
    expect(access.isListed(id)).toBe(true);
    retireInFavourOf(id, first, second);
    expect(access.isListed(id)).toBe(true);
    expect(access.isListed(other)).toBe(false);
    expect(() => assertListed(access, other)).toThrow();
    // The list naming the other account's wallet does not make this one listed, nor the reverse.
    const third = opened(wallet(4));
    listWallet(wallet(3));
    expect(access.isListed(other)).toBe(true);
    expect(access.isListed(third)).toBe(false);
    expect(access.isListed(newAccountId())).toBe(false);
  });

  test("an entry added after the sign-in counts at the account's next request", async () => {
    const access = accessDepsOf(true, list, accounts);
    const store = new SqliteWorldStore(db);
    const app = buildApiApp({
      webOrigin: "*",
      jwtSecret: JWT_SECRET,
      ...sessionDepsOf(db),
      repo: new SqliteEntityRepository(db),
      worldId: worldFor(store),
      access,
    } as never);
    const w = wallet(9);
    const { token } = await signInAs(sessionDepsOf(db), { address: w });
    const me = async () =>
      (
        (await (
          await app.request("/world-id/me", { headers: { authorization: `Bearer ${token}` } })
        ).json()) as { access: unknown }
      ).access;
    expect(await me()).toEqual({ required: true, listed: false });
    listWallet(w);
    expect(await me()).toEqual({ required: true, listed: true });
  });
});

// ── 8.8: the exception command, and the record it writes (place 45) ─────────────────────────

type Cfg = Pick<Config, "world" | "accessList" | "arcNetwork">;
const TESTNET: Cfg = {
  world: {
    appId: "app_test",
    rpId: "rp_test",
    rpSigningKey: `0x${"1".repeat(64)}`,
    action: SEED_WORLD_ACTION,
    requireGuardian: true,
    environment: "production",
    attestMinAge: 18,
  },
  accessList: { required: false },
  arcNetwork: "testnet",
};
const OPTS = { label: "entry-x", reason: "admitted by hand", operator: "op-a", yes: true };

describe("the World ID exception command finds or opens the wallet's account", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "credentials-follow-the-wallet-"));
    db = openDatabase(join(dir, "legalbody.db"));
    migrate(db);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const counts = () =>
    ["accounts", "account_wallets", "guardian_verifications", "world_id_exceptions"].map(
      (t) => db.prepare(`SELECT count(*) FROM ${t}`).pluck().get() as number,
    );

  test("add for a wallet with no account opens one, of origin operator, with the record under it; that wallet's first sign-in lands in the same account and passes the World ID gate", async () => {
    const key = privateKeyToAccount(generatePrivateKey());
    addWorldException(db, TESTNET, key.address.toLowerCase(), OPTS);
    const accounts = new SqliteAccountRepository(db);
    const account = accounts.findByCurrentWallet(key.address);
    expect(account?.origin).toBe("operator");
    expect(account?.accountId).toMatch(NEW_ACCOUNT_ID);
    const id = account?.accountId as AccountId;
    const store = new SqliteWorldStore(db);
    expect(store.findByTenant(id, SEED_WORLD_ACTION)).toMatchObject({
      tenantId: id,
      credential: EXCEPTION_CREDENTIAL,
    });

    const s = openLegalBodyStores(db);
    const app = buildApiApp({
      webOrigin: "*",
      nonceStore: new SqliteNonceStore(db),
      siweDomain: "wizard.local",
      chainId: 5042002,
      jwtSecret: JWT_SECRET,
      jwtTtlSec: 3600,
      ...sessionDepsOf(db),
      repo: new SqliteEntityRepository(db),
      legalBodyOrders: legalBodyOrderDeps(s),
    } as never);
    const nonce = ((await (await app.request("/auth/nonce")).json()) as { nonce: string }).nonce;
    const message = createSiweMessage({
      address: key.address,
      chainId: 5042002,
      domain: "wizard.local",
      nonce,
      uri: "https://wizard.local",
      version: "1",
    });
    const signedIn = (await (
      await app.request("/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, signature: await key.signMessage({ message }) }),
      })
    ).json()) as { token: string; accountId: string };
    expect(signedIn.accountId).toBe(id);
    // The order doors' real-human gate: the list of orders answers, empty.
    const orders = await app.request("/legal-body-orders", {
      headers: { authorization: `Bearer ${signedIn.token}` },
    });
    expect(orders.status).toBe(200);
    expect(await orders.json()).toEqual({ orders: [] });
  });

  test("add for a wallet of a legacy account writes under that account; add twice changes nothing the second time", () => {
    const w = wallet(0x1e);
    const legacy = seedLegacyAccount(db, w);
    addWorldException(db, TESTNET, w, OPTS);
    expect(new SqliteWorldStore(db).findByTenant(legacy, SEED_WORLD_ACTION)).toMatchObject({
      tenantId: legacy,
      credential: EXCEPTION_CREDENTIAL,
    });
    const before = counts();
    expect(() => addWorldException(db, TESTNET, w, OPTS)).toThrow(/already on the exception list/);
    expect(counts()).toEqual(before);
  });

  /** A list entry by plain SQL, as no command of this build writes one: `address` and its
   *  reference, active. */
  const entryBySql = (address: Address, reference: string) =>
    db
      .prepare(
        `INSERT INTO world_id_exceptions (address, reference, environment, label, reason, added_at, added_by, added_os_user)
         VALUES (?, ?, 'sandbox', 'entry-x', 'admitted by hand', ?, 'op-a', 'ops')`,
      )
      .run(address, reference, Date.now());
  /** A human record of the exception kind under `accountId`, by plain SQL. */
  const recordBySql = (accountId: AccountId, reference: string) =>
    db
      .prepare(
        `INSERT INTO guardian_verifications (nullifier, action, tenant_id, issuer_schema_id, credential, environment, verified_at, expires_at_min)
         VALUES (?, ?, ?, NULL, ?, 'sandbox', ?, NULL)`,
      )
      .run(reference, SEED_WORLD_ACTION, accountId, EXCEPTION_CREDENTIAL, Date.now());

  test("remove for a wallet on the list that has no account: no record to remove, said with the sentence of a wallet never added; nothing is written", () => {
    const w = wallet(0x2e);
    entryBySql(w, `exception:${"2e".repeat(32)}`);
    const before = counts();
    expect(() => removeWorldException(db, TESTNET, w, OPTS)).toThrow(
      `${w} is not on the exception list: it was never added`,
    );
    expect(counts()).toEqual(before);
    expect(
      db.prepare("SELECT removed_at FROM world_id_exceptions WHERE address = ?").pluck().get(w),
    ).toBeNull();
  });

  test("a record whose list entry names a wallet of ANOTHER account is not served", () => {
    const accounts = new SqliteAccountRepository(db);
    const opened = (w: Address): AccountId => {
      const r = accounts.openForSignIn(w, Date.now());
      if ("refused" in r) throw new Error("refused");
      return r.account.accountId;
    };
    const mine = opened(wallet(0x3e));
    opened(wallet(0x4e));
    const reference = `exception:${"3e".repeat(32)}`;
    recordBySql(mine, reference);
    entryBySql(wallet(0x4e), reference);
    expect(new SqliteWorldStore(db).findByTenant(mine, SEED_WORLD_ACTION)).toBeUndefined();
  });

  test("add for a wallet whose account was closed reads no account, as for a wallet never held: its rules and its dry run agree with the write, which opens a NEW account", () => {
    const accounts = new SqliteAccountRepository(db);
    const w = wallet(0x7e);
    const r = accounts.openForSignIn(w, Date.now());
    if ("refused" in r) throw new Error("refused");
    const closed = r.account.accountId;
    // A verification that stands, under the account, then the account closed by plain SQL.
    db.prepare(
      `INSERT INTO guardian_verifications (nullifier, action, tenant_id, issuer_schema_id, credential, environment, verified_at, expires_at_min)
       VALUES (?, ?, ?, NULL, 'orb', 'production', ?, NULL)`,
    ).run(`0x${"7e".repeat(32)}`, SEED_WORLD_ACTION, closed, Date.now());
    db.prepare("INSERT INTO tenant_first_seen (account_id, first_seen_at) VALUES (?, ?)").run(
      closed,
      Date.now(),
    );
    db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(Date.now(), closed);

    const dry = addWorldException(db, TESTNET, w, { ...OPTS, yes: false });
    expect(dry).toMatchObject({ written: false, everSignedIn: false });
    expect(dry).not.toHaveProperty("firstSeenAt");

    addWorldException(db, TESTNET, w, OPTS);
    const reopened = accounts.findByCurrentWallet(w);
    expect(reopened?.origin).toBe("operator");
    expect(reopened?.accountId).not.toBe(closed);
    expect(
      new SqliteWorldStore(db).findByTenant(reopened?.accountId as AccountId, SEED_WORLD_ACTION),
    ).toMatchObject({
      credential: EXCEPTION_CREDENTIAL,
    });
  });

  test("the record is still served after the wallet its entry names was retired in its account", () => {
    const accounts = new SqliteAccountRepository(db);
    const store = new SqliteWorldStore(db);
    const named = wallet(0x5e);
    addWorldException(db, TESTNET, named, OPTS);
    const id = accounts.findByCurrentWallet(named)?.accountId as AccountId;
    expect(id).toMatch(NEW_ACCOUNT_ID);
    expect(store.findByTenant(id, SEED_WORLD_ACTION)?.credential).toBe(EXCEPTION_CREDENTIAL);
    retireInFavourOf(id, named, wallet(0x6e));
    expect(accounts.findByCurrentWallet(named)).toBeUndefined();
    expect(store.findByTenant(id, SEED_WORLD_ACTION)?.credential).toBe(EXCEPTION_CREDENTIAL);
  });
});

describe("place 45, on each earlier shape that has the exception list, after migrate", () => {
  test.each(EARLIER_SHAPES.filter((shape) => shape !== "c51924dd"))(
    "%s: E's record is served for E's account while its entry is active, and no longer once the entry is removed",
    (shape) => {
      db = earlierShapeDb(shape);
      const seed = seedEarlierShape(db);
      migrate(db);
      const store = new SqliteWorldStore(db);
      const E = seed.wallets.E.session;
      expect(new SqliteAccountRepository(db).findByCurrentWallet(E)?.accountId).toBe(E);
      expect(store.findByTenant(E, SEED_WORLD_ACTION)).toMatchObject({
        tenantId: E,
        nullifier: seed.worldNullifiers.E,
        credential: EXCEPTION_CREDENTIAL,
      });
      db.prepare(
        "UPDATE world_id_exceptions SET removed_at = ?, removed_by = 'ops', removed_os_user = 'ops', removed_reason = 'seed' WHERE address = ?",
      ).run(SEED_MS + 30_000, E);
      expect(store.findByTenant(E, SEED_WORLD_ACTION)).toBeUndefined();
    },
  );
});
