import type { MiddlewareHandler } from "hono";
import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
import type { AccountRepository } from "../persistence/accountRepository";
import type { SessionStore } from "../persistence/sessionStore";
import { type SessionStores, verifySession } from "./session";
import { AuthError } from "./siwe";

/** Hono context vars set by requireAuth: the session's account, the wallet it was made with, and
 *  the session's id. */
export type AuthVars = { tenantId: AccountId; wallet: Address; sessionId: string };

/** What `requireAuth` reads a session with: the secret and the stores. It reads it on the real
 *  clock (`Date.now`), the one the token's `exp` is checked against (`hono/jwt`). */
export interface SessionAuth {
  secret: string;
  stores: SessionStores;
}

/** The `SessionAuth` of an app's deps: its secret, and its accounts and sessions. A session is
 *  read on the real clock, the one the token's `exp` is checked against (`hono/jwt`), whatever
 *  clock the app's doors are given. */
export function sessionAuthOf(deps: {
  jwtSecret: string;
  accounts: AccountRepository;
  sessions: SessionStore;
}): SessionAuth {
  return {
    secret: deps.jwtSecret,
    stores: { accounts: deps.accounts, sessions: deps.sessions },
  };
}

/** Require a Bearer session that counts (`verifySession`); sets c.get("tenantId"),
 *  c.get("wallet") and c.get("sessionId"). Throws AuthError (401) otherwise. */
export function requireAuth(session: SessionAuth): MiddlewareHandler<{ Variables: AuthVars }> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) throw new AuthError("missing Bearer token");
    const nowSec = Math.floor(Date.now() / 1000);
    const { tenantId, wallet, sessionId } = await verifySession(
      session.stores,
      token,
      session.secret,
      nowSec,
    );
    c.set("tenantId", tenantId);
    c.set("wallet", wallet);
    c.set("sessionId", sessionId);
    await next();
  };
}
