import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AuthVars } from "../../auth/middleware";
import {
  type GrantNoticeLinkDeps,
  cancelGrantRequest,
  readGrantNotice,
  reportGrantNotice,
} from "../../legalBody/grantNoticeLink";
import { refusal } from "../../legalBody/sentences";
import type { ApiDeps } from "../app";
import { LEGAL_BODY_DOOR_MAX_BODY_BYTES, door } from "./legalBodyOrders";

/**
 * THE LINK IN A NOTICE TO THE GUARDIAN'S RECORDED EMAIL ADDRESS: the three doors the page
 * `/legal-body/notice` calls with the token it reads after the `#` of the link. Each takes
 * `{ token }` in its body and nothing else:
 *
 *  - `POST /legal-body-notices/read`: 200 with `{ kind, state, company, grant, askedAt, changedAt,
 *    can, cancelledAt, reportedAt, expiresAt }` (`GrantNoticeView`);
 *  - `POST /legal-body-notices/cancel`: 200 with `{ state: "cancelled", cancelledAt }`, the request's
 *    draft abandoned; a second cancel answers the first; 409 `notice_cannot_cancel` with the state
 *    once the order is no longer a draft, and from a change notice's link;
 *  - `POST /legal-body-notices/report`: 200 with `{ reportedAt }`, Novi Corpus told, once.
 *
 * A token that is missing, not of a link's form, unknown, or whose link is 30 days old or more is
 * one 404 `notice_not_found`, a body that is not JSON included. Every rule lives in the domain
 * (`legalBody/grantNoticeLink.ts`).
 *
 * Public, outside the session protection, beside the public lookups (`app.ts`): the token is the
 * one credential. They have a budget of their own, one bucket per caller address, read as the
 * public lookups read theirs (`callerAddress`, the app's `deps.callerAddress`), shared by the three
 * doors and with nothing else, and spent before the body is read: an empty bucket is 429
 * `rate_limited`. Every answer is `Cache-Control: no-store`. An error a door did not choose
 * answers 500 `internal_error`, as at the order doors. No line holds the token or the caller's
 * address.
 */

/** The doors' deps: the link's (`GrantNoticeLinkDeps`) and their budget, one bucket per caller. */
export interface GrantNoticeDoorDeps extends GrantNoticeLinkDeps {
  callerBucket: (caller: string) => { take(): boolean };
}

/** The `token` of a JSON body, as given; undefined for a body that is not JSON. */
async function tokenOf(c: Context): Promise<unknown> {
  try {
    const body: unknown = await c.req.json();
    return typeof body === "object" && body !== null
      ? (body as { token?: unknown }).token
      : undefined;
  } catch {
    return undefined;
  }
}

export function mountLegalBodyNoticeRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: GrantNoticeDoorDeps | undefined,
  callerAddress: ApiDeps["callerAddress"],
): void {
  if (deps === undefined) return;
  // The order doors' bound on a body, refused before a byte is read when the declared length is
  // over it.
  const limit = bodyLimit({
    maxSize: LEGAL_BODY_DOOR_MAX_BODY_BYTES,
    onError: () => {
      throw refusal("payload_too_large", 413);
    },
  });

  /** One door: no-store, the caller's token from the budget, then the domain on the body's token. */
  const notice = <T>(c: Context, name: string, run: (token: unknown) => T | Promise<T>) =>
    door(name, async () => {
      c.header("Cache-Control", "no-store");
      if (!deps.callerBucket(callerAddress(c)).take()) throw refusal("rate_limited", 429);
      return c.json(await run(await tokenOf(c)));
    });

  app.post("/legal-body-notices/read", limit, (c) =>
    notice(c, "notice_read", (token) => readGrantNotice(deps, token)),
  );
  app.post("/legal-body-notices/cancel", limit, (c) =>
    notice(c, "notice_cancel", (token) => cancelGrantRequest(deps, token)),
  );
  app.post("/legal-body-notices/report", limit, (c) =>
    notice(c, "notice_report", (token) => reportGrantNotice(deps, token)),
  );
}
