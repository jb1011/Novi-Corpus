/**
 * THE SESSION TOKEN: an HS256 token naming the account (`sub`), the wallet it was made with
 * (`wal`), the session's row (`sid`), its expiry (`exp`) and its version (`v`, 2). It counts only
 * while its row is held, open and unexpired, with the same account and wallet, and while that
 * wallet is a current wallet of the account. Every failure is the one answer:
 * `invalid or expired session`.
 *
 * Over a real database. Every address is a placeholder; none is anybody's wallet.
 */
import type Database from "better-sqlite3";
import { Hono } from "hono";
import { sign } from "hono/jwt";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type AccountId, NEW_ACCOUNT_ID } from "../../src/accounts/accountId";
import { apiOnError } from "../../src/api/errors";
import { type AuthVars, requireAuth } from "../../src/auth/middleware";
import { type SessionStores, openSession, verifySession } from "../../src/auth/session";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteSessionStore } from "../../src/persistence/sessionStore";

const SECRET = "test-secret";
const INVALID = "invalid or expired session";
const W = getAddress("0x000000000000000000000000000000000000aaaa");
const OTHER = getAddress("0x000000000000000000000000000000000000bbbb");
const nowSec = () => Math.floor(Date.now() / 1000);

let db: Database.Database;
let stores: SessionStores;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  stores = { accounts: new SqliteAccountRepository(db), sessions: new SqliteSessionStore(db) };
});
afterEach(() => db.close());

/** The account a first sign-in of `w` opens, or finds. */
function accountOf(w: Address): AccountId {
  const opened = stores.accounts.openForSignIn(w, Date.now());
  if ("refused" in opened) throw new Error("refused");
  return opened.account.accountId;
}

/** A session of `w`'s account, opened now for an hour. */
async function sessionOf(w: Address) {
  const accountId = accountOf(w);
  const opened = await openSession(stores, { accountId, wallet: w }, SECRET, 3600, nowSec());
  return { accountId, ...opened };
}

describe("openSession and verifySession", () => {
  test("the round trip gives the account, the wallet and the session id", async () => {
    const { accountId, token, sessionId, expiresAt } = await sessionOf(W);
    expect(accountId).toMatch(NEW_ACCOUNT_ID);
    expect(sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(stores.sessions.find(sessionId)).toMatchObject({ accountId, wallet: W, expiresAt });
    expect(await verifySession(stores, token, SECRET, nowSec())).toEqual({
      tenantId: accountId,
      wallet: W,
      sessionId,
    });
  });

  /** A token signed with the session's secret and these claims. */
  const forged = (claims: Record<string, unknown>) => sign(claims, SECRET, "HS256");

  const refused: [string, () => Promise<string>][] = [
    [
      "a token past exp",
      async () => {
        const accountId = accountOf(W);
        const at = nowSec() - 7200;
        return (await openSession(stores, { accountId, wallet: W }, SECRET, 3600, at)).token;
      },
    ],
    [
      "a wrong secret",
      async () => {
        const accountId = accountOf(W);
        return (await openSession(stores, { accountId, wallet: W }, "another", 3600, nowSec()))
          .token;
      },
    ],
    [
      "v missing",
      async () => {
        const { accountId, sessionId, expiresAt } = await sessionOf(W);
        return forged({ sub: accountId, wal: W, sid: sessionId, exp: expiresAt });
      },
    ],
    [
      "sid unknown",
      async () => {
        const { accountId, expiresAt } = await sessionOf(W);
        return forged({ sub: accountId, wal: W, sid: "0".repeat(32), exp: expiresAt, v: 2 });
      },
    ],
    [
      "a row that was ended",
      async () => {
        const { token, sessionId } = await sessionOf(W);
        expect(stores.sessions.end(sessionId, "signed_out", nowSec())).toBe(true);
        return token;
      },
    ],
    [
      "a wal that differs from the row's",
      async () => {
        const { accountId, sessionId, expiresAt } = await sessionOf(W);
        return forged({ sub: accountId, wal: OTHER, sid: sessionId, exp: expiresAt, v: 2 });
      },
    ],
    [
      "a sub that differs from the row's",
      async () => {
        const { sessionId, expiresAt } = await sessionOf(W);
        const other = accountOf(OTHER);
        return forged({ sub: other, wal: W, sid: sessionId, exp: expiresAt, v: 2 });
      },
    ],
    [
      "a session whose wallet was ended in account_wallets after it was opened",
      async () => {
        const { accountId, token } = await sessionOf(W);
        // A second wallet first: an account keeps one that can sign in.
        db.prepare(
          `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
           VALUES (?, ?, 'key', 'statement', ?)`,
        ).run(accountId, OTHER, Date.now());
        expect(stores.accounts.endWallet(accountId, W, "retired", Date.now())).toBe(true);
        return token;
      },
    ],
  ];

  test.each(refused)("refused with exactly the one sentence: %s", async (_name, tokenOf) => {
    const token = await tokenOf();
    await expect(verifySession(stores, token, SECRET, nowSec())).rejects.toMatchObject({
      message: INVALID,
      code: "unauthorized",
      status: 401,
    });
  });
});

describe("each check of a token pinned on its own", () => {
  /** A token signed with the session's secret and these claims. */
  const forged = (claims: Record<string, unknown>) => sign(claims, SECRET, "HS256");
  /** A wallet whose checksum has capitals, so its lower-case spelling is another string. */
  const CASED = getAddress(`0x${"ab".repeat(18)}c0de`);

  const refusedWith = async (token: string) =>
    expect(verifySession(stores, token, SECRET, nowSec())).rejects.toMatchObject({
      message: INVALID,
      code: "unauthorized",
      status: 401,
    });

  test("a wal that is another CURRENT wallet of the same account is refused by the row's wallet alone", async () => {
    const { accountId, sessionId, expiresAt } = await sessionOf(W);
    db.prepare(
      `INSERT INTO account_wallets (account_id, wallet, kind, proven_by, started_at)
       VALUES (?, ?, 'key', 'statement', ?)`,
    ).run(accountId, OTHER, Date.now());
    // The account holds both wallets now: only the row says the session was made with W.
    expect(stores.accounts.holdsCurrent(accountId, OTHER)).toBe(true);
    await refusedWith(
      await forged({ sub: accountId, wal: OTHER, sid: sessionId, exp: expiresAt, v: 2 }),
    );
  });

  test("a sub that is another account holding the session's wallet now is refused by the row's account alone", async () => {
    const { accountId, sessionId, expiresAt } = await sessionOf(W);
    // The account is closed, which frees its wallet; another account opens with it. The closed
    // account's session row stays as it was.
    db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(Date.now(), accountId);
    const other = accountOf(W);
    expect(other).not.toBe(accountId);
    expect(stores.accounts.holdsCurrent(other, W)).toBe(true);
    expect(stores.sessions.find(sessionId)).toMatchObject({ accountId, endedAt: null });
    await refusedWith(await forged({ sub: other, wal: W, sid: sessionId, exp: expiresAt, v: 2 }));
  });

  test("a session of an account closed by plain SQL counts for nothing", async () => {
    const { accountId, token } = await sessionOf(W);
    db.prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?").run(Date.now(), accountId);
    await refusedWith(token);
  });

  test("a wal that is not checksummed, a sub that is not a strict account id, a sid that is not a string", async () => {
    const opened = await sessionOf(CASED);
    expect(CASED.toLowerCase()).not.toBe(CASED);
    const claims = {
      sub: opened.accountId,
      wal: CASED,
      sid: opened.sessionId,
      exp: opened.expiresAt,
      v: 2,
    };
    await expect(
      verifySession(stores, await forged(claims), SECRET, nowSec()),
    ).resolves.toMatchObject({
      tenantId: opened.accountId,
    });
    await refusedWith(await forged({ ...claims, wal: CASED.toLowerCase() }));
    await refusedWith(await forged({ ...claims, sub: opened.accountId.toUpperCase() }));
    await refusedWith(await forged({ ...claims, sub: ` ${opened.accountId}` }));
    await refusedWith(await forged({ ...claims, sid: 12345 }));
    await refusedWith(await forged({ ...claims, sid: [opened.sessionId] }));
  });

  test("a row past its expiry under a token that has not expired", async () => {
    const accountId = accountOf(W);
    const past = nowSec() - 7200;
    const old = await openSession(stores, { accountId, wallet: W }, SECRET, 3600, past);
    expect(stores.sessions.find(old.sessionId)?.expiresAt).toBeLessThan(nowSec());
    await refusedWith(
      await forged({ sub: accountId, wal: W, sid: old.sessionId, exp: nowSec() + 3600, v: 2 }),
    );
  });
});

describe("requireAuth", () => {
  function appOf() {
    const app = new Hono<{ Variables: AuthVars }>();
    app.onError(apiOnError);
    app.use("*", requireAuth({ secret: SECRET, stores }));
    app.get("/me", (c) =>
      c.json({
        tenantId: c.get("tenantId"),
        wallet: c.get("wallet"),
        sessionId: c.get("sessionId"),
      }),
    );
    return app;
  }

  test("sets the account, the wallet and the session id of a valid Bearer", async () => {
    const { accountId, token, sessionId } = await sessionOf(W);
    const res = await appOf().request("/me", { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tenantId: accountId, wallet: W, sessionId });
  });

  test("answers 401 unauthorized without a token, and with the one sentence for a token that does not count", async () => {
    const missing = await appOf().request("/me");
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
    const res = await appOf().request("/me", { headers: { authorization: "Bearer not.a.jwt" } });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthorized", message: INVALID } });
  });
});
