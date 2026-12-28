/**
 * A SIGN-IN OPENS THE ACCOUNT (`POST /auth/verify`), AND A SESSION CAN BE ENDED
 * (`POST /auth/sign-out`).
 *
 * - A wallet no account holds gets a new account, whose id is not an address, and the answer
 *   names it; the same wallet again finds the same account, and each sign-in is a session of its
 *   own. A wallet retired from its account is refused, and nothing is opened; one whose account
 *   was closed opens a new one.
 * - A session made before this build (`{ sub, exp }`) no longer counts, anywhere.
 * - On a database of an earlier build, after `migrate`, a wallet that held rows signs in to its
 *   legacy account and finds them all; one that held only a first sign-in finds its account and
 *   keeps its first time; one only invited gets a new account, on the list.
 * - New accounts are limited per network (`newAccountLimiter`); a wallet that has an account is
 *   never counted.
 *
 * The SIWE check is real for every wallet with a key here. The wallets of the earlier build's seed
 * are placeholders with no key: for those, the check is a stand-in that answers the wallet given,
 * as a verified signature would. Every key is a fresh test key, every address a placeholder.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { sign } from "hono/jwt";
import { type Address, getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { accessDepsOf } from "../../src/access/access";
import { type AccountId, NEW_ACCOUNT_ID } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { TokenBucket } from "../../src/api/routes/agentBook";
import {
  NEW_ACCOUNT_BURST,
  NEW_ACCOUNT_MAX_KEYS,
  newAccountLimiter,
} from "../../src/auth/accountLimiter";
import { SqliteNonceStore } from "../../src/auth/nonceStore";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { SqliteStatementReadRepository } from "../../src/persistence/statementReadRepository";
import { SqliteTenantFirstSeenRepository } from "../../src/persistence/tenantFirstSeenRepository";
import { acct, sessionDepsOf, signInAs } from "../helpers/accounts";
import { worldFor } from "../helpers/customerCompanyFixtures";
import { SEED_MS, earlierShapeDb, seedEarlierShape } from "../helpers/earlierShapeDb";
import { legalBodyOrderDeps, openLegalBodyStores } from "../helpers/legalBodyFixtures";
import {
  CLOCK_MS,
  FakeStatementChain,
  TENANT,
  bodyIn,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";

/** The SIWE check: real, unless a test names the wallet a placeholder of the seed signs as. */
const siwe = vi.hoisted(() => ({ as: undefined as `0x${string}` | undefined }));
vi.mock("../../src/auth/siwe", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/auth/siwe")>();
  return {
    ...real,
    verifySiwe: (args: Parameters<typeof real.verifySiwe>[0]) =>
      siwe.as === undefined ? real.verifySiwe(args) : Promise.resolve(siwe.as),
  };
});

const SECRET = "test-secret";
const DOMAIN = "wizard.local";
const CHAIN = 5042002;
const RETIRED = "this wallet was retired from its account and no longer signs in";
const INVALID = "invalid or expired session";
const TOO_MANY = "Too many new accounts from this network";

type Limiter = (callerKey: string) => boolean;

let db: Database.Database;

beforeEach(() => {
  siwe.as = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  db?.close();
});

/** The API over `db`, with the doors these tests read and every limiter open unless given. */
function appOf(over: Partial<ApiDeps> = {}) {
  return buildApiApp({
    webOrigin: "*",
    nonceStore: new SqliteNonceStore(db),
    siweDomain: DOMAIN,
    chainId: CHAIN,
    jwtSecret: SECRET,
    jwtTtlSec: 3600,
    ...sessionDepsOf(db),
    tenantFirstSeen: new SqliteTenantFirstSeenRepository(db),
    repo: new SqliteEntityRepository(db),
    apiKeys: new SqliteApiKeyStore(db),
    passkeys: new SqlitePasskeyStore(db),
    ...over,
  } as never);
}
type App = ReturnType<typeof appOf>;

/** A fresh wallet with a key. */
const newKey = () => privateKeyToAccount(generatePrivateKey());
type Key = ReturnType<typeof newKey>;

/** SIWE through the doors: a nonce, the signed message, the verify. */
async function signIn(app: App, key: Key, headers: Record<string, string> = {}) {
  const nonce = ((await (await app.request("/auth/nonce")).json()) as { nonce: string }).nonce;
  const message = createSiweMessage({
    address: key.address,
    chainId: CHAIN,
    domain: DOMAIN,
    nonce,
    uri: `https://${DOMAIN}`,
    version: "1",
  });
  const signature = await key.signMessage({ message });
  return app.request("/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ message, signature }),
  });
}

/** A sign-in of a placeholder wallet of the seed, whose SIWE check the stand-in answers. */
async function signInAsPlaceholder(app: App, wallet: Address) {
  siwe.as = wallet;
  try {
    return await app.request("/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "a message the stand-in does not read", signature: "0x01" }),
    });
  } finally {
    siwe.as = undefined;
  }
}

interface Answer {
  token: string;
  address: Address;
  expiresAt: number;
  accountId: AccountId;
}
const answerOf = async (res: Response) => (await res.json()) as Answer;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const count = (table: string) =>
  db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;

/** A new-style account by plain SQL, with `first` as its first wallet, and its id. */
function accountBySql(first: Address): AccountId {
  const id = `acct_${createHash("sha256").update(first).digest("hex").slice(0, 32)}` as AccountId;
  db.prepare("INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'sign_in', ?)").run(
    id,
    Date.now(),
  );
  addWalletBySql(id, first, "sign_in");
  return id;
}
function addWalletBySql(id: AccountId, w: Address, provenBy = "statement"): void {
  db.prepare(
    `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
     VALUES (?, ?, 'key', ?, ?)`,
  ).run(id, getAddress(w), provenBy, Date.now());
}
function endWalletBySql(id: AccountId, w: Address, reason: string): void {
  db.prepare(
    `UPDATE account_wallets SET ended_at = ?, end_reason = ?
      WHERE account_id = ? AND wallet = ? AND ended_at IS NULL`,
  ).run(Date.now(), reason, id, getAddress(w));
}

// ── 8.3: a sign-in opens the account ────────────────────────────────────────────────────────

describe("a sign-in opens the account", () => {
  beforeEach(() => {
    db = openDatabase(":memory:");
    migrate(db);
  });

  test("a new wallet gets a new-style account, and the answer names it beside the token, the address and the expiry", async () => {
    const key = newKey();
    const res = await signIn(appOf(), key);
    expect(res.status).toBe(200);
    const body = await answerOf(res);
    expect(Object.keys(body).sort()).toEqual(["accountId", "address", "expiresAt", "token"]);
    expect(body.address).toBe(key.address);
    expect(body.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(db.prepare("SELECT account_id, origin FROM accounts").all()).toEqual([
      { account_id: body.accountId, origin: "sign_in" },
    ]);
    expect(
      db.prepare("SELECT account_id, wallet, kind, proven_by, ended_at FROM account_wallets").all(),
    ).toEqual([
      {
        account_id: body.accountId,
        wallet: key.address,
        kind: "key",
        proven_by: "sign_in",
        ended_at: null,
      },
    ]);
    expect(db.prepare("SELECT account_id, wallet, expires_at FROM auth_sessions").all()).toEqual([
      { account_id: body.accountId, wallet: key.address, expires_at: body.expiresAt },
    ]);
  });

  test("the same wallet again gets the same account and a second session, and both sessions count", async () => {
    const app = appOf();
    const key = newKey();
    const first = await answerOf(await signIn(app, key));
    const second = await answerOf(await signIn(app, key));
    expect(second.accountId).toBe(first.accountId);
    expect(second.token).not.toBe(first.token);
    expect(count("accounts")).toBe(1);
    expect(count("auth_sessions")).toBe(2);
    for (const token of [first.token, second.token])
      expect((await app.request("/api-keys", { headers: bearer(token) })).status).toBe(200);
  });

  test("sign-out answers 204, and that token then gets 401 while the other session still counts", async () => {
    const app = appOf();
    const key = newKey();
    const first = await answerOf(await signIn(app, key));
    const second = await answerOf(await signIn(app, key));
    const out = await app.request("/auth/sign-out", {
      method: "POST",
      headers: bearer(first.token),
    });
    expect(out.status).toBe(204);
    const after = await app.request("/api-keys", { headers: bearer(first.token) });
    expect(after.status).toBe(401);
    expect(await after.json()).toMatchObject({ error: { code: "unauthorized", message: INVALID } });
    // Signed out once: a second sign-out with the same token is refused like any expired session.
    expect(
      (await app.request("/auth/sign-out", { method: "POST", headers: bearer(first.token) }))
        .status,
    ).toBe(401);
    expect((await app.request("/api-keys", { headers: bearer(second.token) })).status).toBe(200);
    expect(
      db.prepare("SELECT end_reason FROM auth_sessions WHERE ended_at IS NOT NULL").all(),
    ).toEqual([{ end_reason: "signed_out" }]);
  });

  test("a wallet whose only row was ended as retired gets 401 with the retired sentence, and no account is opened", async () => {
    const key = newKey();
    const id = accountBySql(key.address);
    addWalletBySql(id, getAddress("0x00000000000000000000000000000000000c0de2"));
    endWalletBySql(id, key.address, "retired");
    const accounts = count("accounts");
    const wallets = count("account_wallets");
    const asked: string[] = [];
    const res = await signIn(
      appOf({
        newAccountLimiter: (callerKey: string) => {
          asked.push(callerKey);
          return true;
        },
      }),
      key,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthorized", message: RETIRED } });
    expect(count("accounts")).toBe(accounts);
    expect(count("account_wallets")).toBe(wallets);
    expect(count("auth_sessions")).toBe(0);
    // A retired wallet is refused before the new accounts' limiter is asked.
    expect(asked).toEqual([]);
  });

  test("a wallet whose only row was ended as account_closed signs in and gets a NEW account, with another id than the closed one", async () => {
    const key = newKey();
    const closed = accountBySql(key.address);
    db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(Date.now(), closed);
    const res = await signIn(appOf(), key);
    expect(res.status).toBe(200);
    const body = await answerOf(res);
    expect(body.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(body.accountId).not.toBe(closed);
    expect(count("accounts")).toBe(2);
  });
});

// ── 8.4: a session from before ──────────────────────────────────────────────────────────────

describe("a session from before", () => {
  /** A token made the old way: the subject an address, and an expiry, signed with `secret`. */
  const oldToken = (address: Address, secret = SECRET) =>
    sign({ sub: address, exp: Math.floor(Date.now() / 1000) + 3600 }, secret, "HS256");

  test("a token made the old way gets 401 unauthorized with the one sentence at a protected door", async () => {
    db = openDatabase(":memory:");
    migrate(db);
    const key = newKey();
    // Its wallet has an account: the token still does not count.
    await answerOf(await signIn(appOf(), key));
    const res = await appOf().request("/api-keys", {
      headers: bearer(await oldToken(key.address)),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthorized", message: INVALID } });
  });

  test("at the statements door a token made the old way is no session: the read is an anonymous one, where a session of the body's own account is the owner's", async () => {
    const s = openStatementStores();
    db = s.db;
    const chain = new FakeStatementChain();
    // The body's account: the shared tenant's, a legacy account, as one made before.
    const app = buildApiApp({
      webOrigin: "https://www.example.test",
      jwtSecret: SECRET,
      now: () => CLOCK_MS,
      ...sessionDepsOf(s.db),
      legalBodyStatements: statementDeps(s, chain, { now: () => CLOCK_MS }),
      statementReads: { repo: new SqliteStatementReadRepository(s.db), salt: "5a".repeat(32) },
    } as never);
    db.prepare(
      "INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'backfill', ?)",
    ).run(TENANT, Date.now());
    addWalletBySql(acct(TENANT), TENANT, "backfill");
    const companyId = readyCompany(s);
    s.checks.append(passedCheck(companyId));
    chain.link(bodyIn("linked", s, companyId, { agentId: "42" }));
    const read = async (authorization: string, client: string) => {
      const res = await app.request("/legal-bodies/by-agent/42", {
        headers: { authorization, "x-forwarded-for": client },
      });
      expect(res.status).toBe(200);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const { token } = await signInAs(sessionDepsOf(s.db), { address: TENANT }, SECRET);
    await read(`Bearer ${await oldToken(TENANT)}`, "192.0.2.10");
    await read(`Bearer ${token}`, "198.51.100.7");
    expect(
      db.prepare("SELECT caller_kind FROM statement_reads ORDER BY first_read_at, rowid").all(),
    ).toEqual([{ caller_kind: "anonymous" }, { caller_kind: "owner" }]);
  });
});

// ── 8.4 and 8.5: on the database of an earlier build ─────────────────────────────────────────

describe("on the database of the build before this one, after migrate", () => {
  let seed: ReturnType<typeof seedEarlierShape>;

  beforeEach(() => {
    db = earlierShapeDb("6470356c");
    seed = seedEarlierShape(db);
    migrate(db);
  });

  /** The API of a sandbox deployment over the seeded database, the legal-body doors mounted. */
  function seededApp(over: Partial<ApiDeps> = {}) {
    const s = openLegalBodyStores(db);
    return appOf({
      companies: s.companies,
      customerFacts: { declarations: s.declarations, checks: s.checks },
      legalBodyOrders: legalBodyOrderDeps(s, over.access ? { access: over.access } : {}),
      worldId: worldFor(s.store),
      ...over,
    });
  }

  test("A signs in to its legacy account, A's address checksummed, and through the API sees its three orders, its companies, its API key and its passkey", async () => {
    const app = seededApp();
    const res = await signInAsPlaceholder(app, seed.accounts.A.session);
    expect(res.status).toBe(200);
    const body = await answerOf(res);
    expect(body.accountId).toBe(seed.accounts.A.session);
    expect(body.address).toBe(seed.accounts.A.session);
    const get = async (path: string) => {
      const r = await app.request(path, { headers: bearer(body.token) });
      expect(r.status, path).toBe(200);
      return r.json() as Promise<unknown>;
    };
    const orders = (await get("/legal-body-orders")) as { orders: { id: string }[] };
    expect(orders.orders.map((o) => o.id).sort()).toEqual(
      [seed.legalBodies.draft, seed.legalBodies.linked, seed.legalBodies.abandoned].sort(),
    );
    const companies = (await get("/companies")) as { companies: { companyId: string }[] };
    const older = seed.older.companies;
    const olderCompanies = db
      .prepare("SELECT company_id FROM companies WHERE rowid IN (?, ?, ?)")
      .pluck()
      .all(older.empty, older.set, older.afterGap) as string[];
    expect(companies.companies.map((c) => c.companyId).sort()).toEqual(
      [seed.company, ...olderCompanies].sort(),
    );
    expect(((await get("/api-keys")) as { id: string }[]).map((k) => k.id)).toEqual([
      seed.apiKeys.A.id,
    ]);
    expect(((await get("/passkeys")) as { id: string }[]).map((p) => p.id)).toEqual([
      seed.passkeys.A,
    ]);
  });

  test("B, with a first sign-in row only, signs in to its legacy account, and its first sign-in keeps its one row and its time", async () => {
    const res = await signInAsPlaceholder(seededApp(), seed.accounts.B.session);
    expect(res.status).toBe(200);
    expect((await answerOf(res)).accountId).toBe(seed.accounts.B.session);
    expect(
      db
        .prepare(
          "SELECT account_id, first_seen_at FROM tenant_first_seen WHERE lower(account_id) = ?",
        )
        .all(seed.accounts.B.lower),
    ).toEqual([{ account_id: seed.accounts.B.session, first_seen_at: SEED_MS + 1000 }]);
  });

  test("with the list required: F, invited and never signed in, gets a new-style account, is listed, and one first sign-in row is written under the new id; a wallet nobody knows gets one too, is not listed, and no first sign-in row is written", async () => {
    const access = accessDepsOf(
      true,
      new SqliteAccessListRepository(db),
      sessionDepsOf(db).accounts,
    );
    const app = seededApp({ access });
    const firstSeen = () =>
      db.prepare("SELECT account_id FROM tenant_first_seen ORDER BY rowid").pluck().all();
    const before = firstSeen();

    const f = await answerOf(await signInAsPlaceholder(app, seed.wallets.F.session));
    expect(f.accountId).toMatch(NEW_ACCOUNT_ID);
    const me = async (token: string) =>
      (
        (await (await app.request("/world-id/me", { headers: bearer(token) })).json()) as {
          access: unknown;
        }
      ).access;
    expect(await me(f.token)).toEqual({ required: true, listed: true });
    expect(firstSeen()).toEqual([...before, f.accountId]);

    const stranger = await answerOf(await signIn(app, newKey()));
    expect(stranger.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(await me(stranger.token)).toEqual({ required: true, listed: false });
    expect(firstSeen()).toEqual([...before, f.accountId]);
  });
});

// ── 8.10: new accounts are limited ──────────────────────────────────────────────────────────

describe("new accounts are limited", () => {
  beforeEach(() => {
    db = openDatabase(":memory:");
    migrate(db);
  });

  /** A limiter of burst 2 per caller key that never refills, counting what it is asked. */
  function burstOfTwo() {
    const buckets = new Map<string, TokenBucket>();
    const asked: string[] = [];
    const take: Limiter = (key) => {
      asked.push(key);
      let bucket = buckets.get(key);
      if (bucket === undefined) {
        bucket = new TokenBucket(2, 0);
        buckets.set(key, bucket);
      }
      return bucket.take();
    };
    return { take, asked };
  }

  test("with a burst of 2, the third new wallet from one network gets 429 and nothing is written; another network still signs in; a wallet with an account signs in after the 429 with no token taken", async () => {
    const limiter = burstOfTwo();
    const app = appOf({ newAccountLimiter: limiter.take });
    const fromA = { "x-forwarded-for": "203.0.113.5, 192.0.2.10" };
    const fromB = { "x-forwarded-for": "198.51.100.7" };
    const first = newKey();
    expect((await signIn(app, first, fromA)).status).toBe(200);
    expect((await signIn(app, newKey(), fromA)).status).toBe(200);
    const rows = () => [count("accounts"), count("account_wallets"), count("auth_sessions")];
    const before = rows();

    const third = newKey();
    const refused = await signIn(app, third, fromA);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({
      error: { code: "rate_limited", message: TOO_MANY },
    });
    expect(rows()).toEqual(before);
    expect(db.prepare("SELECT 1 FROM account_wallets WHERE wallet = ?").get(third.address)).toBe(
      undefined,
    );

    expect((await signIn(app, newKey(), fromB)).status).toBe(200);
    // The limiter's key is the last X-Forwarded-For entry.
    expect(limiter.asked).toEqual(["192.0.2.10", "192.0.2.10", "192.0.2.10", "198.51.100.7"]);

    const again = await signIn(app, first, fromA);
    expect(again.status).toBe(200);
    expect(limiter.asked).toHaveLength(4);
  });

  test("each first sign-in the limit refuses writes one ops line, new_account_limited, with no address, wallet or key in it", async () => {
    const limiter = burstOfTwo();
    const app = appOf({ newAccountLimiter: limiter.take });
    const from = { "x-forwarded-for": "192.0.2.10" };
    expect((await signIn(app, newKey(), from)).status).toBe(200);
    expect((await signIn(app, newKey(), from)).status).toBe(200);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const refused = [newKey(), newKey()];
    for (const key of refused) expect((await signIn(app, key, from)).status).toBe(429);
    const written = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    const lines = written
      .filter((l) => l.startsWith('{"opslog"'))
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.opslog === "new_account_limited");
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(Object.keys(line).sort()).toEqual(["at", "opslog"]);
    const text = written.join("\n").toLowerCase();
    for (const key of refused) expect(text).not.toContain(key.address.toLowerCase().slice(2));
    expect(text).not.toContain("192.0.2.10");
  });

  test("the limiter of the deployment: a burst of 10 per caller key, another key apart, at most 10,000 keys with the least recently used dropped first", () => {
    expect(NEW_ACCOUNT_BURST).toBe(10);
    expect(NEW_ACCOUNT_MAX_KEYS).toBe(10_000);
    const take = newAccountLimiter();
    for (let i = 0; i < 10; i++) expect(take("192.0.2.10")).toBe(true);
    expect(take("192.0.2.10")).toBe(false);
    expect(take("198.51.100.7")).toBe(true);
    // 10,000 other keys: the first key, now the least recently used, is dropped, and starts anew.
    for (let i = 0; i < 10_000; i++) take(`key-${i}`);
    expect(take("192.0.2.10")).toBe(true);
  });
});
