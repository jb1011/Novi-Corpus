import type { LegalTextStatus } from "./index";

/**
 * The words of an agent's signed act: the `statement` of the form `novi.agent-act/1`
 * (`agentAct.ts`), what the Agent Key signs, and the Guardian Wallet beside it where the document
 * names one. Both sign the same words, so they say what the document is and give neither signer a
 * sentence of its own. A draft, like the Charter it acts under.
 *
 * THE RULE FOR A LATER DRAFT. A changed sentence is a new constant under a new name. Add it to
 * `AGENT_ACT_STATEMENTS_ACCEPTED` first, then make it the words served (`AGENT_ACT_WORDS`): the
 * words served are always in the list. A document lives at most 72 hours after its issue
 * (`AGENT_ACT_MAX_WINDOW_SECONDS`), so the old words can leave the list in a release made at least
 * 72 hours after the new ones became the ones served, and not before: until then, a document
 * signed in the old words may still be within its time. Nothing about an act is stored, so no
 * stored row can turn unreadable when old words leave the list.
 */

/** The words of an act in the form: one sentence set, with no field. The document names the
 *  Company, the agent, the grant, the Legal Body, the Guardian Wallet if any, the time and the
 *  record. */
export const AGENT_ACT_STATEMENT_2026_12_DRAFT_1: string =
  "This document is an act made in the name of the Company named here, through the agent named here, under the grant whose digest is recited here, in the form of sections 5.4 and 5.6 of the Legal Body Charter of the Legal Body named here. It is signed with the Agent Key. Where a Guardian Wallet is named here, it is signed with the Guardian Wallet too: each signs this same document before the time stated here, a signature given after that time has no effect, and an act so signed binds the Company where a grant in force calls for that signature. A signature on this document counts for no other document. What the agent may do is read in the record named here.";

/** The words served: the ones the form's document publishes and a document is built in, with
 *  their version and status as the form's document names them. */
export const AGENT_ACT_WORDS: Readonly<{
  statement: string;
  version: string;
  status: LegalTextStatus;
}> = Object.freeze({
  statement: AGENT_ACT_STATEMENT_2026_12_DRAFT_1,
  version: "2026-12-draft-1",
  status: "draft",
});

/** The words a check accepts in a document's `statement`: the words served, and, for 72 hours
 *  after a later draft is served, the words before it (the rule above). */
export const AGENT_ACT_STATEMENTS_ACCEPTED: readonly string[] = Object.freeze([
  AGENT_ACT_STATEMENT_2026_12_DRAFT_1,
]);
