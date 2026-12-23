/**
 * The public page a third party reads to check a legal-body statement must give the type and the
 * domain exactly as the code signs them, and the time window as the code checks it: a verifier
 * copies them from there. The same holds for what the Guardian signs to narrow or revoke a grant:
 * the two types, their domain and the words, and the sentences the record serves beside a change.
 * And for the page of an agent's signed act: the form's type, its domain, its words, its fields,
 * its rules and its time, the check's reasons and sentences, what a check does not tell, and the
 * worked example with its digest. And for what `guardianHumanVerified` means: the summary, the
 * row and the sandbox note. A change to any of them, in the code or on a page, fails here until the
 * two agree again.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  AGENT_ACT_DOMAIN_NAME,
  AGENT_ACT_DOMAIN_VERSION,
  AGENT_ACT_FORM,
  AGENT_ACT_FORM_DOCUMENT,
  AGENT_ACT_MAX_AHEAD_SECONDS,
  AGENT_ACT_MAX_WINDOW_SECONDS,
  AGENT_ACT_PRIMARY_TYPE,
  AGENT_ACT_TYPE_STRING,
  type AgentActTypedData,
  agentActDigest,
  readAgentAct,
} from "../../src/legalBody/agentAct";
import {
  ACT_CHECK_NOT_TOLD,
  ACT_CHECK_NOT_TOLD_ALWAYS,
  ACT_CHECK_REASONS,
  ACT_CHECK_REASON_VERDICTS,
  ACT_CHECK_SENTENCES,
} from "../../src/legalBody/agentActCheck";
import { CHARTER_RECORD_NOTES } from "../../src/legalBody/charterRecord";
import {
  GRANT_CHANGE_DOMAIN_NAME,
  GRANT_CHANGE_DOMAIN_VERSION,
  GRANT_NARROWING_FIELDS,
  GRANT_NARROWING_PRIMARY_TYPE,
  GRANT_REVOCATION_FIELDS,
  GRANT_REVOCATION_PRIMARY_TYPE,
} from "../../src/legalBody/grantChange";
import type { PotBlock } from "../../src/legalBody/pot";
import {
  GUARDIAN_HUMAN_VERIFIED_MEANING,
  GUARDIAN_HUMAN_VERIFIED_SANDBOX,
  GUARDIAN_HUMAN_VERIFIED_SUMMARY,
  LEGAL_BODY_STATEMENT_TYPE_STRING,
  PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS,
  PUBLIC_STATEMENT_DOMAIN_NAME,
  PUBLIC_STATEMENT_DOMAIN_VERSION,
  PUBLIC_STATEMENT_TTL_SECONDS,
} from "../../src/legalBody/publicStatement";
import { AGENT_ACT_STATEMENT_2026_12_DRAFT_1 } from "../../src/legalBody/texts/agentActStatement";
import {
  GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1,
  GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1,
} from "../../src/legalBody/texts/grantChangeStatement";

/** The docs site's pages, found from this file: back/backend/test/docs, up to the repository's docs
 *  site (Astro Starlight since PR #201: its pages live under docs/src/content/docs). */
const PAGES = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "docs",
  "src",
  "content",
  "docs",
  "identity",
);
const PAGE = join(PAGES, "legal-body-statement.md");
/** The page of an agent's signed act. */
const ACT_PAGE = join(PAGES, "agent-act.md");

const page = (): string => readFileSync(PAGE, "utf8");
const actPage = (): string => readFileSync(ACT_PAGE, "utf8");

test("the page carries the exact EIP-712 type string, and every type string on it is that one", () => {
  const text = page();
  expect(text).toContain(LEGAL_BODY_STATEMENT_TYPE_STRING);
  // The page may write the type more than once (beside the fields, in an example): each copy is
  // the code's, so a reader can take any of them.
  for (const written of text.match(/LegalBodyStatement\([^)]*\)/g) ?? [])
    expect(written).toBe(LEGAL_BODY_STATEMENT_TYPE_STRING);
});

test("the page writes the domain as the code builds it: its name, its version, the chain id and no contract", () => {
  expect(page()).toContain(
    `{ name: "${PUBLIC_STATEMENT_DOMAIN_NAME}", version: "${PUBLIC_STATEMENT_DOMAIN_VERSION}", chainId }`,
  );
});

test("the page states the time window with the code's numbers: the grace before issuedAt and the lifetime, in the rule and in its example", () => {
  const text = page();
  expect(text).toContain(`issuedAt - ${PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS} <= now <= expiresAt`);
  expect(text).toContain(`issuedAt - ${PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS}n`);
  expect(text).toContain(`expiresAt - issuedAt !== ${PUBLIC_STATEMENT_TTL_SECONDS}n`);
  expect(text).toContain(`\`expiresAt - issuedAt\` is ${PUBLIC_STATEMENT_TTL_SECONDS}`);
});

/** A type string, from its name and its fields in order, as EIP-712 encodes it. */
const typeString = (name: string, fields: readonly { name: string; type: string }[]): string =>
  `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;

test("the page carries the two types of a change of a grant exactly as the code signs them, and every copy of either is that one", () => {
  const text = page();
  for (const [name, fields] of [
    [GRANT_NARROWING_PRIMARY_TYPE, GRANT_NARROWING_FIELDS],
    [GRANT_REVOCATION_PRIMARY_TYPE, GRANT_REVOCATION_FIELDS],
  ] as const) {
    const exact = typeString(name, fields);
    expect(text).toContain(exact);
    for (const written of text.match(new RegExp(`${name}\\([^)]*\\)`, "g")) ?? [])
      expect(written).toBe(exact);
  }
});

test("the page writes the domain of a change of a grant as the code builds it: its name, its version, the chain id and the factory", () => {
  const text = page();
  expect(text).toContain(
    `{ name: "${GRANT_CHANGE_DOMAIN_NAME}", version: "${GRANT_CHANGE_DOMAIN_VERSION}", chainId, verifyingContract: <the factory> }`,
  );
  // And in the page's example of the check, where the factory is the statement's.
  expect(text).toContain(
    `name: "${GRANT_CHANGE_DOMAIN_NAME}",\n    version: "${GRANT_CHANGE_DOMAIN_VERSION}",\n    chainId: Number(statement.chainId),\n    verifyingContract: statement.factory,`,
  );
});

test("the page prints the words the Guardian signs, and the record's sentences of a change, word for word", () => {
  const text = page();
  expect(text).toContain(`> ${GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1}\n`);
  expect(text).toContain(`> ${GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1}\n`);
  expect(text).toContain(`> ${CHARTER_RECORD_NOTES.revoked}\n`);
  expect(text).toContain(`> ${CHARTER_RECORD_NOTES.narrowed}\n`);
  expect(text).toContain(`> ${CHARTER_RECORD_NOTES.textAsAdopted}\n`);
});

// ── The company's pot ──────────────────────────────────────────────────────────────────────

/** The states of the record's pot block, written out once: the compiler stops here when the block
 *  gains or loses one, and the page's table must then name it too. */
const POT_BLOCK_STATES: Record<PotBlock["state"], true> = {
  ceiling_read: true,
  stopped: true,
  limits_not_read: true,
  former: true,
  unavailable: true,
};

/** The page's section "The company's pot", from its heading to the next section of its level. */
function potSection(): string {
  const text = page();
  const from = text.indexOf("\n## The company's pot\n");
  expect(from).toBeGreaterThan(-1);
  const to = text.indexOf("\n## ", from + 1);
  expect(to).toBeGreaterThan(from);
  return text.slice(from, to);
}

test("the pot's section says the stopped sentence word for word, that the pot is read from the chain, the block's five states in its table, and none of the words a pot's ceiling never takes", () => {
  const section = potSection();
  expect(section).toContain(
    "| `stopped` | The agent's key cannot take from it: its allowance is switched off. ",
  );
  expect(section).toContain("read from the chain");
  expect(section).toContain(
    "The periods are fixed, one after the other, from the minute the allowance was last set up: when the pot was created, or when the Guardian set the allowance up again, after a stop or for a new key of the agent. Changing the ceiling starts no new period.",
  );
  const states = Object.keys(POT_BLOCK_STATES);
  expect(states).toHaveLength(5);
  // The table's first column: its heading, then one row for each state, in the block's order.
  const column = [...section.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]);
  expect(column).toEqual(["state", ...states]);
  for (const word of ["enforced", "guarantee", "per thirty days"])
    expect(section.toLowerCase()).not.toContain(word);
});

test("the pot's section says the grant and the pot are two things, and that only the Guardian stops the allowance", () => {
  const section = potSection();
  expect(section).toContain("\n### The pot and the grant\n");
  expect(section).toContain("The grant and the pot are two things.");
  expect(section).toContain(
    "Once a grant is revoked, its last day has passed, or it allows no buying, paying or engaging of contractors, Novi's own tool prepares no take from the pot for the agent, and the web app sets up no pot for that legal body. The agent's key can still call the allowance contract itself until the Guardian stops the allowance.",
  );
});

// ── The page of an agent's signed act ──────────────────────────────────────────────────────

/** The digest of the worked example, copied from the form's own test (`agentAct.test.ts`), where
 *  it is computed by the code, by viem as a wallet receives the document, and by hand. */
const WORKED_EXAMPLE_DIGEST = "0x9ba36addb37a2b5213d220f035a96aa530ba00a12d655f96c5fbb898afe7d66a";

/** The script's own refusal when a statement does not verify, as `cli/actCheck.ts` prints it. */
const STATEMENT_NOT_VERIFIED_SENTENCE =
  "The record's statement is not signed by the attestor given, or is not valid now.";

test("the act page carries the form's exact EIP-712 type string, and every copy of it on either page is that one", () => {
  const act = actPage();
  expect(act).toContain(AGENT_ACT_TYPE_STRING);
  for (const text of [act, page()])
    for (const written of text.match(new RegExp(`${AGENT_ACT_PRIMARY_TYPE}\\([^)]*\\)`, "g")) ?? [])
      expect(written).toBe(AGENT_ACT_TYPE_STRING);
});

test("the act page writes the form's domain as the code builds it: its name, its version, the chain id and the factory", () => {
  expect(actPage()).toContain(
    `{ name: "${AGENT_ACT_DOMAIN_NAME}", version: "${AGENT_ACT_DOMAIN_VERSION}", chainId, verifyingContract }`,
  );
});

test("the act page prints the words of the form word for word", () => {
  expect(actPage()).toContain(`> ${AGENT_ACT_STATEMENT_2026_12_DRAFT_1}\n`);
});

test("the act page states the time with the code's numbers: 259200 seconds, 72 hours, and 60 seconds ahead", () => {
  const text = actPage();
  expect(AGENT_ACT_MAX_WINDOW_SECONDS).toBe(259200);
  expect(text).toContain(`signBefore - issuedAt <= ${AGENT_ACT_MAX_WINDOW_SECONDS}`);
  expect(text).toContain(`${AGENT_ACT_MAX_WINDOW_SECONDS} seconds (72 hours)`);
  expect(text).toContain("72 hours");
  expect(text).toContain(`issuedAt <= now + ${AGENT_ACT_MAX_AHEAD_SECONDS}`);
});

test("the act page's table of the form gives each field, its type and what it states, as the form's document serves them", () => {
  const text = actPage();
  AGENT_ACT_FORM_DOCUMENT.fields.forEach((f, i) => {
    expect(text).toContain(`| ${i + 1} | \`${f.name}\` | \`${f.type}\` | ${f.states} |`);
  });
  expect(
    text.match(/^\| \d+ \| `[A-Za-z]+` \| `(?:string|uint256|address|bytes32)` \|/gm),
  ).toHaveLength(AGENT_ACT_FORM_DOCUMENT.fields.length);
});

test("the act page prints the six rules the form's document serves, word for word, in their order", () => {
  const text = actPage();
  AGENT_ACT_FORM_DOCUMENT.rules.forEach((rule, i) => {
    expect(text).toContain(`${i + 1}. ${rule}\n`);
  });
});

test("the act page's table of the check gives the 39 reasons in their order, each with its answer and its sentence word for word", () => {
  const text = actPage();
  expect(ACT_CHECK_REASONS).toHaveLength(39);
  const rows = text.match(/^\| \d+ \| `[a-z_0-9]+` \| (?:fails|cannot tell) \| .*\|$/gm) ?? [];
  expect(rows).toHaveLength(ACT_CHECK_REASONS.length);
  ACT_CHECK_REASONS.forEach((reason, i) => {
    const answer = ACT_CHECK_REASON_VERDICTS[reason] === "fails" ? "fails" : "cannot tell";
    const row = rows[i] as string;
    expect(row.startsWith(`| ${i + 1} | \`${reason}\` | ${answer} | `)).toBe(true);
    expect(row.endsWith(` | ${ACT_CHECK_SENTENCES[reason]} |`)).toBe(true);
  });
  // Sentence 37 as reworded: a document that names the agent's own legal body names none.
  expect(text).toContain(
    "| The grant covers only a party whose own legal body reads active in the record, and the document names no legal body of the counterparty: it names none, or it names the agent's own. |",
  );
});

test("the act page gives what a check does not tell, the ten sentences word for word, in the check's order, the five of every check first", () => {
  const text = actPage();
  const sentences = Object.values(ACT_CHECK_NOT_TOLD);
  expect(sentences).toHaveLength(10);
  expect(sentences.slice(0, 5)).toEqual(ACT_CHECK_NOT_TOLD_ALWAYS);
  for (const sentence of ACT_CHECK_NOT_TOLD_ALWAYS)
    expect(text).toContain(`| always | ${sentence} |`);
  const at = sentences.map((sentence) => text.indexOf(` | ${sentence} |`));
  for (const i of at) expect(i).toBeGreaterThan(-1);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  expect(text).toContain(
    "| The counterparty's legal body is the one the document states. The check tells whether it reads active in the record, not whether it is the legal body of the party the agent deals with: compare the two. |",
  );
});

test("the act page prints the worked example, whose document is in the wire form and hashes to the digest the form's test pins", () => {
  const text = actPage();
  expect(text).toContain(WORKED_EXAMPLE_DIGEST);
  const from = text.indexOf("### The worked example");
  expect(from).toBeGreaterThan(-1);
  const open = text.indexOf("```json\n", from);
  const close = text.indexOf("\n```", open + 1);
  expect(open).toBeGreaterThan(from);
  const typedData = JSON.parse(text.slice(open + "```json\n".length, close)) as AgentActTypedData;
  const read = readAgentAct({ typedData, signatures: { agentKey: null, guardianWallet: null } });
  expect(read).not.toBeNull();
  expect(read?.typedData).toStrictEqual(typedData);
  expect(agentActDigest(typedData)).toBe(WORKED_EXAMPLE_DIGEST);
  expect(typedData.message.statement).toBe(AGENT_ACT_STATEMENT_2026_12_DRAFT_1);
});

test("the act page prints the script's own refusal of a statement that does not verify, with its sentence", () => {
  const text = actPage();
  expect(text).toContain(
    `Result: FAILS (statement_not_verified)\n${STATEMENT_NOT_VERIFIED_SENTENCE}\n\`\`\``,
  );
});

test("the statement page shows the two new keys of the Charter block, the record's sentence of the form, and the lookup by a legal body's own address", () => {
  const text = page();
  expect(text).toContain(`"guardianWallet": "0x…",`);
  expect(text).toContain(`"actForm": { "status": "published", "form": "${AGENT_ACT_FORM}", `);
  expect(text).not.toContain(`"actForm": { "status": "not_published"`);
  expect(text).toContain(`> ${CHARTER_RECORD_NOTES.actFormPublished}\n`);
  expect(text).toContain("(/identity/agent-act/)");
  expect(text).toContain("the address is the agent's wallet or the legal body's own address");
});

test("the statement page says what guardianHumanVerified means in the code's words: in its summary, its row and its sandbox note, and none of the earlier words", () => {
  const text = page();
  expect(text).toContain(`\n* ${GUARDIAN_HUMAN_VERIFIED_SUMMARY}\n`);
  expect(text).toContain(
    `\n| \`guardianHumanVerified\` | ${GUARDIAN_HUMAN_VERIFIED_MEANING} | \`false\` |\n`,
  );
  expect(text).toContain(`\n${GUARDIAN_HUMAN_VERIFIED_SANDBOX}\n`);
  expect(text).not.toContain("(a waiver does not count). It never says who.");
  expect(text).not.toContain("whether the guardian completed World ID verification;");
});
