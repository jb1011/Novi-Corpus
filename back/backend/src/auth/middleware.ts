import type { MiddlewareHandler } from "hono";
import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
import { verifySession } from "./session";
import { AuthError } from "./siwe";

/** Hono context vars set by requireAuth: the session's account, and the wallet it was made with. */
export type AuthVars = { tenantId: AccountId; wallet: Address };

/** Require a valid Bearer session; sets c.get("tenantId") and c.get("wallet"). Throws AuthError
 *  (401) otherwise. */
export function requireAuth(secret: string): MiddlewareHandler<{ Variables: AuthVars }> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) throw new AuthError("missing Bearer token");
    const { tenantId, wallet } = await verifySession(token, secret);
    c.set("tenantId", tenantId);
    c.set("wallet", wallet);
    await next();
  };
}
