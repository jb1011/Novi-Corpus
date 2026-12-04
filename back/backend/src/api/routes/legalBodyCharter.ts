import type { Context, Hono } from "hono";
import type { Hex } from "viem";
import type { AuthVars } from "../../auth/middleware";
import {
  type CharterBlock,
  type PublishedCharterText,
  charterOfStatement,
} from "../../legalBody/charterRecord";
import {
  type StatementOutcome,
  isCanonicalAgentId,
  statementForAgent,
} from "../../legalBody/statements";
import type { LegalTextStatus } from "../../legalBody/texts/index";
import { opsLog } from "../../observability/opsLog";
import type { ApiDeps } from "../app";
import {
  NO_STORE,
  RATE_LIMITED_BODY,
  THROTTLE_LOG_WINDOW_MS,
  UNAVAILABLE_BODY,
  createClientLimiter,
  errorNameOf,
} from "./legalBodies";

/**
 * GET /legal-bodies/by-agent/:agentId/charter: the adopted Legal Body Charter of an agent's legal
 * body, as the two files this record stores for it, served while the `charter` block of the lookup
 * by agent reads `published`. The block names this path as its text's `url`. Anyone can hash the
 * manifest and compare it with the `oaManifestHash` the signed statement carries, then hash the
 * terms and compare them with the manifest's `terms.hash`.
 *
 * PUBLIC and unauthenticated, like the two lookups beside it, and covered by their CORS rule. Each
 * request is answered from a statement made for it by the statement service and the block the
 * Charter record gives beside that statement (`legalBody/charterRecord.ts`), so the door shows the
 * text exactly when a fresh answer of the lookup by agent at the same instant shows it. A first
 * answer that shows the text writes when the record first showed it, as the lookups' first answer
 * does.
 *
 * IN THIS ORDER:
 *  1. an agent id that is not canonical: 400, the lookup by agent's own body;
 *  2. one token of the caller's own bucket (the lookups' per-client limiter, so an allowance spent
 *     on either lookup is spent here too), then one of the shared read budget (the lookups'). ON
 *     EVERY REQUEST: the door keeps no memo, and each answer costs a statement.
 *     Refused: 429, with at most one ops line a minute naming the bucket, never the caller;
 *  3. the statement, then the block. A thrown failure (a database read or write) is 503, with an
 *     ops line naming the error;
 *  4. a chain that could not be read (`unknown`) is 503 too: no answer here says "could not tell";
 *  5. no legal body, or a block that does not read `published`: 404, one body for all of them;
 *  6. 200: the stored manifest and terms, decoded as UTF-8 with nothing added or trimmed, the
 *     facts of the text, under the names the order's own agreement door gives them, and
 *     `grantNote`: the sentence that says Schedule A in the text is the grant as adopted, once the
 *     Guardian has narrowed or revoked it (section 5.8 of the Charter), else null.
 *
 * Every answer of the door is `no-store`: the text is the adopted one and never changes, but
 * `grantNote` says whether the Guardian has changed the grant since, and no cache may hold an
 * answer older than a change.
 *
 * NOTHING ELSE IS SERVED: the two stored files of the agreement and the facts above, never the
 * declaration of authority, its declarant, the adoption's signature or the identity record. The
 * door records no read in the funnel's table, which counts the answers that are a signed
 * statement. No error text reaches an answer or an ops line.
 */

/** The door's 404: the same for an agent with no legal body and for a Charter not shown. */
export const CHARTER_NOT_PUBLISHED_BODY = {
  error: "not_published",
  message: "This record publishes no Charter for this agent at this time.",
} as const;

/** The 400 of the lookup by agent, word for word. */
const VALIDATION_BODY = {
  error: "validation_error",
  message: "agentId must be a decimal token id of at most 78 digits, without leading zeros",
} as const;

/** The door's 200, its keys in this order. */
export interface CharterTextAnswer {
  agentId: string;
  publicId: string;
  /** Unix seconds: the `issuedAt` of the statement the text is shown beside. */
  asOf: number;
  /** Unix seconds: when this record first showed the text. */
  publishedAt: number;
  manifestHash: Hex;
  manifest: string;
  termsDoc: string;
  textId: string;
  textVersion: string;
  textStatus: LegalTextStatus;
  /** The notice the stored terms state before their first section, word for word, or null. */
  notice: string | null;
  /** Once the Guardian has narrowed or revoked the grant: the sentence that says Schedule A in this
   *  text is the grant as adopted, and the lookup by agent shows it as it stands. Else null. */
  grantNote: string | null;
}

/** Mounts nothing unless both the statement and the Charter record are wired: the path is then a
 *  404. */
export function mountLegalBodyCharterRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: ApiDeps,
): void {
  const st = deps.legalBodyStatements;
  const record = deps.legalBodyCharter;
  if (!st || !record) return;
  const now = () => (deps.now ?? Date.now)();
  const clientBucket = createClientLimiter(deps);
  /** When the last throttle line was written, so a sustained drain costs one line per minute. */
  let throttleLoggedAt: number | undefined;

  /** The same refusal whichever budget ran out, plus at most one ops line per window naming
   *  WHICH budget, never who asked. */
  const throttled = (c: Context, bucket: "client" | "shared") => {
    const at = now();
    if (throttleLoggedAt === undefined || at - throttleLoggedAt >= THROTTLE_LOG_WINDOW_MS) {
      throttleLoggedAt = at;
      opsLog("legal_body_charter_text_throttled", { bucket });
    }
    c.header("Cache-Control", NO_STORE);
    return c.json(RATE_LIMITED_BODY, 429);
  };

  const unavailable = (c: Context) => {
    c.header("Cache-Control", NO_STORE);
    return c.json(UNAVAILABLE_BODY, 503);
  };

  app.get("/legal-bodies/by-agent/:agentId/charter", async (c) => {
    const agentId = c.req.param("agentId");
    // 1.
    if (!isCanonicalAgentId(agentId)) {
      c.header("Cache-Control", NO_STORE);
      return c.json(VALIDATION_BODY, 400);
    }
    // 2. The caller's own allowance first, so a scanner runs itself out before the shared one.
    if (!clientBucket(c).take()) return throttled(c, "client");
    if (!st.readBudget.take()) return throttled(c, "shared");

    // 3. The block is read only beside a statement, with the link the lookup by agent gives it.
    let outcome: StatementOutcome;
    let read: { block: CharterBlock; text: PublishedCharterText | null } | undefined;
    try {
      outcome = await statementForAgent(st, agentId);
      if (outcome.kind === "statement")
        read = await charterOfStatement(record, outcome, {
          textUrl: `${st.links.statementBase}${agentId}/charter`,
          actFormUrl: st.links.actForm,
          recordUrl: `${st.links.statementBase}${agentId}`,
        });
    } catch (e) {
      opsLog("legal_body_charter_text_db_failed", { errorName: errorNameOf(e) });
      return unavailable(c);
    }
    // 4.
    if (outcome.kind === "unknown") return unavailable(c);
    // 5.
    if (outcome.kind === "none" || read?.block.status !== "published" || read.text === null) {
      c.header("Cache-Control", NO_STORE);
      return c.json(CHARTER_NOT_PUBLISHED_BODY, 404);
    }
    // 6.
    const { block, text } = read;
    const answer: CharterTextAnswer = {
      agentId,
      publicId: outcome.publicId,
      asOf: block.asOf,
      publishedAt: text.publishedAt,
      manifestHash: text.manifestHash,
      manifest: text.manifest,
      termsDoc: text.termsDoc,
      textId: text.textId,
      textVersion: text.textVersion,
      textStatus: text.textStatus,
      notice: text.notice,
      grantNote: text.grantNote,
    };
    c.header("Cache-Control", NO_STORE);
    return c.json(answer);
  });
}
