/**
 * WHAT THE WEBSITE RUNS OF THE CHECK OF AN AGENT'S SIGNED ACT: the page where the Guardian signs
 * beside the agent checks the document in the browser with this backend's own reference check, so
 * the check is written once. This module names what that page needs, and holds no code: the check
 * with every reason it found, the reasons, what each answers and its sentence (from the check);
 * the strict reader of the wire form, the digest, the type's fields and the form's name (from the
 * form); the node reader for an Agent Key that is an account holding code; the verifier of the
 * record's signed statement.
 *
 * `npm run gen:act-check` bundles this module, with `viem` left as an import, into
 * `interface/src/lib/legalBody/actCheck/reference.gen.js`, which follows it and is never edited by
 * hand. `test/api/agentActWebsiteCopy.test.ts` builds it again and compares: a change here, or to
 * anything these read, fails until the command is run and the new file committed.
 */
export {
  ACT_CHECK_REASONS,
  ACT_CHECK_REASON_VERDICTS,
  ACT_CHECK_SENTENCES,
  checkAgentActWithReasons,
} from "./agentActCheck";
export { AGENT_ACT_FIELDS, AGENT_ACT_FORM, agentActDigest, readAgentAct } from "./agentAct";
export { agentActNodeReader } from "./agentActNode";
export { verifyPublicStatement } from "./publicStatement";
