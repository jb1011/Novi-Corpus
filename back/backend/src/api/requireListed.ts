import type { MiddlewareHandler } from "hono";
import { type AccessDeps, assertListed } from "../access/access";
import type { AuthVars } from "../auth/middleware";

/**
 * The access list's gate (`assertListed`) as a route middleware, placed after the session and
 * before the handler: where the list is required, an account that is not on it is answered 403
 * `access_by_invitation` before its body is read and before anything is asked or stored. Where the
 * list is not required, or no list is wired, it reads nothing.
 *
 * The list is read on every request, never cached, so an `access:add` or `access:remove` counts
 * from the account's next request.
 *
 * Used on the routes that start a World ID verification (`POST /world-id/request`,
 * `GET /world-id/context`, `POST /world-id/verify`, `POST /world-id/waiver`, in `worldId.ts`) and
 * on the five that create a credential: `POST /api-keys` (`apiKeys.ts`), `GET /passkey/challenge`
 * and `POST /passkey` (`passkey.ts`), `POST /connection-package` and `POST /bootstrap-connection`
 * (`connection.ts`), and on the five of a founder's recovery kit and guardian accounts
 * (`founder.ts`). Listing and revoking API keys and passkeys stay open, and those already made keep
 * working.
 */
export function requireListed(
  access: AccessDeps | undefined,
): MiddlewareHandler<{ Variables: AuthVars }> {
  return async (c, next) => {
    assertListed(access, c.get("tenantId"));
    await next();
  };
}
