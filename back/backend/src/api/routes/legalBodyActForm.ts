import type { Hono } from "hono";
import type { AuthVars } from "../../auth/middleware";
import { AGENT_ACT_FORM_DOCUMENT } from "../../legalBody/agentAct";
import type { ApiDeps } from "../app";
import { NO_STORE } from "./legalBodies";

/**
 * GET /legal-bodies/act-form/1: the form of an agent's signed act, `novi.agent-act/1` (sections 5.4
 * and 5.6 of the Charter), at its own public address. The `charter` block of the two lookups names
 * this address as its `actForm.url`. It serves one fixed document, built once from the constants of
 * the form's module (`AGENT_ACT_FORM_DOCUMENT`): its words, its typed data, the table of its fields,
 * its eleven kinds of act and its rules. With it and the lookup by agent, anyone can make an act in
 * the form and check one, from public data alone.
 *
 * PUBLIC and unauthenticated, like the lookups, and covered by their CORS rule. It reads no
 * database, no chain and no key, so it takes no token of any budget. Its answer is public for an
 * hour: the form does not change. A later form gets the next number and its own address, and this
 * one keeps being served.
 *
 * Any other number after `/act-form/` is the record's 404, no-store. The path has two segments
 * after `/legal-bodies/` on purpose: the lookup by address has one, so the two cannot meet, and
 * `/legal-bodies/act-form` alone is the lookup's own 400 for a value that is not an address where
 * that lookup is mounted, and a 404 where it is not.
 *
 * MOUNTED wherever the Charter record is wired: the deployments whose lookups carry a `charter`
 * key, the ones on the October texts included, where no legal body has a Charter. Elsewhere the
 * path is a 404. The record stores no act and checks none: a counterparty checks an act against the
 * record itself (`legalBody/agentActCheck.ts`).
 */

/** The one number this record publishes a form under. */
const ACT_FORM_NUMBER = "1";

/** The form's answer is public for an hour: the form does not change. */
export const ACT_FORM_CACHE_CONTROL = "public, max-age=3600";

/** The 404 for a number under which this record publishes no form. */
export const ACT_FORM_NOT_FOUND_BODY = {
  error: "not_found",
  message: "This record publishes no form under that number.",
} as const;

/** Mounts nothing unless both the statement and the Charter record are wired: the path is then a
 *  404. */
export function mountLegalBodyActFormRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: ApiDeps,
): void {
  if (!deps.legalBodyStatements || !deps.legalBodyCharter) return;

  app.get("/legal-bodies/act-form/:number", (c) => {
    if (c.req.param("number") !== ACT_FORM_NUMBER) {
      c.header("Cache-Control", NO_STORE);
      return c.json(ACT_FORM_NOT_FOUND_BODY, 404);
    }
    c.header("Cache-Control", ACT_FORM_CACHE_CONTROL);
    return c.json(AGENT_ACT_FORM_DOCUMENT);
  });
}
