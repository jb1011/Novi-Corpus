import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type AccessDeps, assertListed } from "../../access/access";
import type { AuthVars } from "../../auth/middleware";
import {
  type GuardianResidenceDoorDeps,
  declareGuardianResidence,
  readGuardianResidence,
  shownGuardianNotice,
} from "../../identity/residenceDoors";
import { refusal } from "../../legalBody/sentences";
import { readJson } from "../errors";
import { NO_STORE } from "./legalBodies";
import { LEGAL_BODY_DOOR_MAX_BODY_BYTES, door } from "./legalBodyOrders";

/**
 * WHERE THE GUARDIAN LIVES, and the Guardian's notice:
 *
 *  - `GET /guardian-residence` reads the declaration's words, the notice and the Guardian's current
 *    declaration, with the sentence the post answers for its standing: `{ required, wording,
 *    guardianNotice, declared }`;
 *  - `POST /guardian-residence` with `{ country, region?, wordingVersion, guardianNoticeVersion? }`
 *    declares where the Guardian lives: 200 with `{ country, region, declaredAt, served, held,
 *    sentence }`, a place out of scope included;
 *  - `GET /legal-bodies/texts/guardian-notice` serves the notice those doors show, to anyone:
 *    `{ id, version, status, text }`.
 *
 * Every rule lives in the domain (`identity/residenceDoors.ts`), but the access list, which the
 * `POST` reads first from the app's own list. The two residence doors are mounted under a session
 * protection of their own (`app.ts`) and answer with `Cache-Control: private, no-store`, their
 * refusals too. The notice's door is public, beside the act form's, under the lookups' CORS rule,
 * and public for five minutes; a refusal there is not stored. Two path segments after
 * `/legal-bodies/` on purpose: the lookup by address has one. An error a door did not choose
 * answers 500 `internal_error`, as at the order doors.
 */

/** The notice's answer is public for five minutes: a new version reaches a reader within them. */
export const GUARDIAN_NOTICE_CACHE_CONTROL = "public, max-age=300";

type ResidenceContext = Context<{ Variables: AuthVars }>;

/** A residence door: private and not stored, set first so a refusal carries it too. */
function residenceDoor(c: ResidenceContext, name: string, run: () => Promise<Response> | Response) {
  c.header("Cache-Control", "private, no-store");
  return door(name, run);
}

/** The two residence doors. Mounted by the app under the protection of `/guardian-residence`. */
export function mountGuardianResidenceRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: GuardianResidenceDoorDeps,
  access?: AccessDeps,
): void {
  // The order doors' bound on a body, refused before a byte is read when the declared length is
  // over it.
  const limit = bodyLimit({
    maxSize: LEGAL_BODY_DOOR_MAX_BODY_BYTES,
    onError: () => {
      throw refusal("payload_too_large", 413);
    },
  });

  app.get("/guardian-residence", (c) =>
    residenceDoor(c, "guardian_residence_read", () =>
      c.json(readGuardianResidence(deps, c.get("tenantId"))),
    ),
  );

  // The access list first (`assertListed`), inside the door so its refusal is private and not
  // stored too: where the list is required, an account that is not on it is answered 403
  // `access_by_invitation` before its body is read and before a row is written. The read stays
  // open, as every read does.
  // Any body that is JSON is handed to the domain, which reads the four fields and nothing else.
  app.post("/guardian-residence", limit, (c) =>
    residenceDoor(c, "guardian_residence_declare", async () => {
      assertListed(access, c.get("tenantId"));
      const body = await readJson(c);
      return c.json(declareGuardianResidence(deps, c.get("tenantId"), body));
    }),
  );
}

/** The notice's public door. Mounts nothing without the residence doors' deps: the path is then a
 *  404. */
export function mountGuardianNoticeRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: GuardianResidenceDoorDeps | undefined,
): void {
  if (deps === undefined) return;
  app.get("/legal-bodies/texts/guardian-notice", (c) =>
    door("guardian_notice_read", () => {
      c.header("Cache-Control", NO_STORE);
      const notice = shownGuardianNotice(deps);
      c.header("Cache-Control", GUARDIAN_NOTICE_CACHE_CONTROL);
      return c.json(notice);
    }),
  );
}
