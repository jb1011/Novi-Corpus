import type { Hono } from "hono";
import { type AuthVars, requireAuth, sessionAuthOf } from "../../auth/middleware";
import { openSession } from "../../auth/session";
import { AuthError, verifySiwe } from "../../auth/siwe";
import { founderSignInCheck } from "../../founder/signInCheck";
import { opsLog } from "../../observability/opsLog";
import { UUID } from "../../util/uuid";
import type { ApiDeps } from "../app";
import { ApiError } from "../errors";
import { noteFirstSignIn } from "../firstSignIn";
import { callerKey } from "./founding";

const NONCE_TTL_MS = 600_000; // 10 min

/** The answer to a wallet that left its account (its latest row ended as `retired`, `recovery` or
 *  `screening`): it no longer signs in, and no account is opened for it. One sentence for the
 *  three: the refusal does not say why. */
const RETIRED = "this wallet was retired from its account and no longer signs in";

export function mountAuthRoutes(app: Hono<{ Variables: AuthVars }>, deps: ApiDeps) {
  const now = () => (deps.now ? deps.now() : Date.now());

  app.get("/auth/nonce", (c) => c.json({ nonce: deps.nonceStore.issue(now(), NONCE_TTL_MS) }));

  app.post("/auth/verify", async (c) => {
    let body: { message?: unknown; signature?: unknown; subOrganizationId?: unknown };
    try {
      body = await c.req.json();
    } catch {
      throw new ApiError("validation_error", 400, "invalid JSON body");
    }
    if (typeof body.message !== "string" || typeof body.signature !== "string")
      throw new ApiError("validation_error", 400, "message and signature are required");
    // The founder's Turnkey organization, which the page sends when they signed in with Face ID.
    let subOrganizationId: string | undefined;
    if (body.subOrganizationId !== undefined) {
      if (typeof body.subOrganizationId !== "string" || !UUID.test(body.subOrganizationId))
        throw new ApiError("validation_error", 400, "subOrganizationId must be a UUID");
      subOrganizationId = body.subOrganizationId.toLowerCase();
    }

    const address = await verifySiwe({
      message: body.message,
      signature: body.signature as `0x${string}`,
      nonceStore: deps.nonceStore,
      domain: deps.siweDomain,
      chainId: deps.chainId,
      now: now(),
    });
    // The account of the wallet: found, or opened. A wallet its account holds takes no token of
    // the new accounts' limiter; one retired from its account is refused before any token is
    // taken and before anything is written; any other is a new account, one token of its
    // network's bucket (`newAccountLimiter`), and with none left nothing is written.
    const caller = callerKey(c.req.header("x-forwarded-for"));
    const admit = () => {
      if (deps.accounts.findByCurrentWallet(address) !== undefined) return;
      if (deps.accounts.isRetired(address)) throw new AuthError(RETIRED);
      if (!deps.newAccountLimiter(caller)) {
        // Counted, never named: no address, wallet or network in the line.
        opsLog("new_account_limited", {});
        throw new ApiError("rate_limited", 429, "Too many new accounts from this network");
      }
    };
    const open = () => deps.accounts.openForSignIn(address, now());
    // A founder's wallets are asked more before the account is opened (`founderSignInCheck`).
    let signedIn: ReturnType<typeof open>;
    if (deps.founder === undefined) {
      admit();
      signedIn = open();
    } else
      signedIn = await founderSignInCheck(deps.founder, {
        address,
        subOrganizationId,
        callerKey: caller,
        admit,
        open,
      });
    const at = now();
    if ("refused" in signedIn) throw new AuthError(RETIRED);
    const { accountId } = signedIn.account;
    noteFirstSignIn(deps, accountId, at);
    const { token, expiresAt } = await openSession(
      deps,
      { accountId, wallet: address },
      deps.jwtSecret,
      deps.jwtTtlSec,
      Math.floor(at / 1000),
    );
    return c.json({ token, address, expiresAt, accountId });
  });

  // Ends the caller's session: the same token is then refused like any expired one. Other
  // sessions of the account are not ended.
  app.post("/auth/sign-out", requireAuth(sessionAuthOf(deps)), (c) => {
    deps.sessions.end(c.get("sessionId"), "signed_out", Math.floor(now() / 1000));
    return c.body(null, 204);
  });
}
