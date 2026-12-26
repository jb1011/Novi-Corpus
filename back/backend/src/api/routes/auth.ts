import type { Hono } from "hono";
import { accessView } from "../../access/access";
import type { AuthVars } from "../../auth/middleware";
import { signSession } from "../../auth/session";
import { verifySiwe } from "../../auth/siwe";
import { opsLog } from "../../observability/opsLog";
import type { ApiDeps } from "../app";
import { ApiError } from "../errors";
import { errorNameOf } from "./legalBodies";

const NONCE_TTL_MS = 600_000; // 10 min

export function mountAuthRoutes(app: Hono<{ Variables: AuthVars }>, deps: ApiDeps) {
  const now = () => (deps.now ? deps.now() : Date.now());

  app.get("/auth/nonce", (c) => c.json({ nonce: deps.nonceStore.issue(now(), NONCE_TTL_MS) }));

  app.post("/auth/verify", async (c) => {
    let body: { message?: unknown; signature?: unknown };
    try {
      body = await c.req.json();
    } catch {
      throw new ApiError("validation_error", 400, "invalid JSON body");
    }
    if (typeof body.message !== "string" || typeof body.signature !== "string")
      throw new ApiError("validation_error", 400, "message and signature are required");

    const address = await verifySiwe({
      message: body.message,
      signature: body.signature as `0x${string}`,
      nonceStore: deps.nonceStore,
      domain: deps.siweDomain,
      chainId: deps.chainId,
      now: now(),
    });
    // The funnel's first stage, once the signature is checked: the account's first sign-in, kept
    // for good (a later one writes nothing). A record that fails never fails the sign-in, and its
    // ops line names the error only, never the account.
    //
    // Where the access list is required, a wallet not on it signs in all the same but is not
    // noted: one ops line, with no address, counts it instead; once listed, its next sign-in notes
    // it. A list that cannot be read notes nothing, and never fails the sign-in either: its own
    // line, `access_list_unreadable`, names the error only, so the operator looks at the list.
    let listed: boolean | undefined;
    try {
      listed = accessView(deps.access, address).listed;
    } catch (e) {
      opsLog("access_list_unreadable", { errorName: errorNameOf(e) });
    }
    try {
      if (listed === false) opsLog("sign_in_not_listed", {});
      else if (listed === true) deps.tenantFirstSeen?.recordFirstSeen(address, now());
    } catch (e) {
      opsLog("tenant_first_seen_failed", { errorName: errorNameOf(e) });
    }
    const { token, expiresAt } = await signSession(
      address,
      deps.jwtSecret,
      deps.jwtTtlSec,
      Math.floor(now() / 1000),
    );
    return c.json({ token, address, expiresAt });
  });
}
