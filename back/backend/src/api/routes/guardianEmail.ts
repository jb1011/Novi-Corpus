import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AuthVars } from "../../auth/middleware";
import {
  type GuardianEmailDeps,
  readGuardianEmail,
  recordGuardianEmail,
} from "../../legalBody/guardianEmail";
import type { LegalBodyOrderDeps } from "../../legalBody/orders";
import { refusal } from "../../legalBody/sentences";
import { readJson } from "../errors";
import { LEGAL_BODY_DOOR_MAX_BODY_BYTES, door } from "./legalBodyOrders";

/**
 * THE GUARDIAN'S RECORDED EMAIL ADDRESS, where the notice sent before a grant is served for the
 * Guardian Wallet's signature goes:
 *
 *  - `GET /guardian-email?orderId=<id>` reads it: `{ email, recordedAt, alsoNotifiedUntil,
 *    proposed }`, each null while none is recorded but `proposed`, the address a formed company's
 *    party holds, offered for the tenant's own order only;
 *  - `PUT /guardian-email` with `{ email }` records it: 200 with `{ email, recordedAt,
 *    alsoNotifiedUntil }`. The same address again writes nothing; an address that replaces another
 *    keeps the replaced one told for seven days.
 *
 * Every rule lives in the domain (`legalBody/guardianEmail.ts`), which makes the real-human check
 * first at both doors and takes the doors' tokens at the recording. Mounted beside the order doors,
 * over their deps, under a session protection of its own (`app.ts`), and only where the deployment
 * wires both. An error a door did not choose answers 500 `internal_error`, as at the order doors.
 */
export function mountGuardianEmailRoutes(
  app: Hono<{ Variables: AuthVars }>,
  orders: LegalBodyOrderDeps,
  deps: GuardianEmailDeps,
): void {
  // The order doors' bound on a body, refused before a byte is read when the declared length is
  // over it.
  const limit = bodyLimit({
    maxSize: LEGAL_BODY_DOOR_MAX_BODY_BYTES,
    onError: () => {
      throw refusal("payload_too_large", 413);
    },
  });

  app.get("/guardian-email", (c) =>
    door("guardian_email_read", () =>
      c.json(readGuardianEmail(orders, deps, c.get("tenantId"), c.req.query("orderId"))),
    ),
  );

  // Any body that is JSON is handed to the domain, which reads `email` and nothing else.
  app.put("/guardian-email", limit, (c) =>
    door("guardian_email_record", async () => {
      const body = await readJson(c);
      return c.json(recordGuardianEmail(orders, deps, c.get("tenantId"), body));
    }),
  );
}
