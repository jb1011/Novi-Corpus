/**
 * The fixed sentences of the legal-body flow: every code a door of the flow or the link check can
 * answer has one, and each one is plain text a customer can read as it is.
 *
 * The codes are collected from the code itself: every `refusal("…")` and `sentenceFor("…")` call,
 * and every `code: "…"` a refusal is returned with, in the modules that answer them and in the
 * doors' route file; and every member of `LinkRefusalCode`, in a list the compiler holds to the
 * type. A code added to the flow is walked without an edit here. The codes the flow answers by
 * name are listed only to prove that the walk finds them.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Address } from "viem";
import { describe, expect, test } from "vitest";
import { ACCEPTED_CREDENTIALS } from "../../src/adapters/worldid/guardianGate";
import { readJson } from "../../src/api/errors";
import { type WorldIdDeps, assertRealHuman } from "../../src/api/routes/worldId";
import { ApiError } from "../../src/errors";
import type { LinkRefusalCode } from "../../src/legalBody/checkLink";
import { GRANT_VERSIONS_MAX } from "../../src/legalBody/grantChangeDoors";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import type { GuardianVerification } from "../../src/persistence/worldStore";
import { ANVIL_ACCOUNT_2 } from "../helpers/customerCompanyFixtures";

const SRC = join(import.meta.dirname, "..", "..", "src");

/** The modules that answer a code of the flow, relative to `src`: the domain modules, the link
 *  check, the doors' route file and the MCP server, whose tools answer the same codes. */
const ANSWERING_MODULES = [
  "legalBody/orders.ts",
  "legalBody/orderGrant.ts",
  "legalBody/grantDoors.ts",
  "legalBody/adoption.ts",
  "legalBody/factoryAdoption.ts",
  "legalBody/grantSafetyDoors.ts",
  "legalBody/grantPresenceDoors.ts",
  "legalBody/grantChange.ts",
  "legalBody/grantChangeDoors.ts",
  "legalBody/linkDoor.ts",
  "legalBody/create.ts",
  "legalBody/resolver.ts",
  "legalBody/binding.ts",
  "legalBody/checkLink.ts",
  "legalBody/gasSeed.ts",
  "legalBody/treasury.ts",
  "legalBody/pot.ts",
  "legalBody/draftTextRefusal.ts",
  "legalBody/guardianEmail.ts",
  "legalBody/grantNoticeLink.ts",
  "formation/company.ts",
  "workflow/formationPayment.ts",
  "api/routes/legalBodyOrders.ts",
  "api/routes/guardianEmail.ts",
  "api/routes/legalBodyNotices.ts",
  "mcp/server.ts",
  "screening/screen.ts",
  "identity/residence.ts",
  "identity/residenceDoors.ts",
  "api/routes/guardianResidence.ts",
  "access/access.ts",
  "founder/faceIdDoors.ts",
  "founder/signInCheck.ts",
  "founder/finishSignIn.ts",
  "founder/turnkeyLimits.ts",
  "founder/recoveryKit.ts",
  "founder/guardianAccounts.ts",
];

/** Every member of `LinkRefusalCode`: a member missing here, or a key that is not one, does not
 *  compile. */
const LINK_REFUSAL_CODES: Record<LinkRefusalCode, true> = {
  malformed_link: true,
  guardian_mismatch: true,
  agreement_mismatch: true,
  delay_mismatch: true,
  deadline_out_of_window: true,
  identity_not_found: true,
  agent_wallet_required: true,
  unsupported_signer: true,
  bad_signature: true,
  already_created: true,
  gas_too_high: true,
  create_would_revert: true,
  adoption_not_accepted: true,
  adoption_expired: true,
  adoption_already_used: true,
  start_version_not_offered: true,
};

/** The codes the flow answers by name, beside the link check's: the walk must find each one. */
const NAMED_CODES = [
  "agent_in_flight",
  "legal_body_cap",
  "legal_body_orders",
  "legal_body_attempts",
  "busy",
  "rate_limited",
  "company_not_eligible",
  "company_name_unusable",
  "order_expired",
  "order_revoked",
  "order_closed",
  "order_lapsed",
  "link_already_used",
  "agreement_outdated",
  "agreement_not_adopted",
  "adoption_stale",
  "adoption_not_valid",
  "start_version_not_offered",
  "agent_differs_from_adoption",
  "agent_key_changed",
  "adoption_expired",
  "grant_change_not_valid",
  "grant_change_expired",
  "agreement_unreadable",
  "other_deployment",
  "chain_unavailable",
  "internal_error",
  "legal_text_not_approved",
  "malformed_link",
  "identity_not_found",
  "gas_seed_disabled",
  "gas_seed_used",
  "owner_pays_own_gas",
  "not_needed",
  "gas_seed_unconfirmed",
  "treasury_invalid",
  "treasury_wallet_mismatch",
  "legal_body_revoked",
  "guardian_wallet_changed",
  "grant_not_valid",
  "grant_not_taken",
  "grant_ends_too_soon",
  "link_outlasts_grant",
  "grant_unreadable",
  "grant_revoked",
  "grant_none",
  "legal_body_not_created",
  "grant_ended",
  "grant_versions_exhausted",
  "grant_change_allows_nothing",
  "grant_change_same",
  "grant_change_not_narrower",
  "grant_changed_meanwhile",
  "declaration_outdated",
  "pot_not_offered",
  "pot_invalid",
  "pot_declaration_required",
  "pot_chain_unsupported",
  "ceiling_above_grant",
  "grant_allows_no_spending",
  "pot_grant_ended",
  "pot_address_mismatch",
  "pot_exists",
  "pot_taken",
  "pot_pending",
  "pot_not_on_record",
  "pot_not_declared",
  "pot_not_readable",
  "pot_take_invalid",
  "pot_take_over_ceiling",
  "pot_take_over_balance",
  "pot_take_how",
  "pot_take_low_fee_money",
  "pot_take_body_not_in_force",
  "pot_take_bad_payee",
  "pot_take_grant_not_in_force",
  "pot_take_grant_allows_no_spending",
  "request_under_review",
  "request_not_served",
  "request_check_pending",
  "guardian_email_not_valid",
  "guardian_email_too_many_changes",
  "guardian_email_missing",
  "grant_notice_pending",
  "grant_notice_failed",
  "notice_not_found",
  "notice_cannot_cancel",
  "residence_not_served",
  "residence_under_review",
  "residence_not_declared",
  "residence_to_confirm",
  "residence_not_valid",
  "residence_declared_too_often",
  "residence_wording_outdated",
  "residence_not_asked",
  "guardian_notice_required",
  "guardian_notice_outdated",
  "guardian_notice_not_shown",
  "presence_not_needed",
  "presence_not_enrolled",
  "presence_unavailable",
  "presence_request_lost",
  "presence_required",
  "presence_expired",
  "face_id_not_offered",
  "invite_required",
  "invite_used",
  "sign_in_exists",
  "passkey_not_accepted",
  "sign_in_not_finished",
  "sign_in_provider_changed",
  "sign_in_check_unavailable",
  "owner_wallet_does_not_sign_in",
  "kit_address_does_not_sign_in",
  "guardian_accounts_closed",
  "recovery_kit_required",
  "kit_approval_not_valid",
  "kit_not_accepted",
  "kit_in_use",
  "owner_wallet_needed",
  "orders_not_open",
];

const CODE = "([a-z][a-z0-9_]*)";
/** How a module answers a code: a refusal, a sentence, or a refusal it returns. */
const ANSWERED = [
  new RegExp(`\\brefusal\\(\\s*"${CODE}"`, "g"),
  new RegExp(`\\bsentenceFor\\(\\s*"${CODE}"`, "g"),
  new RegExp(`\\bcode:\\s*"${CODE}"`, "g"),
  new RegExp(`\\.code\\s*\\?\\?\\s*"${CODE}"`, "g"),
];

const source = (module: string) => readFileSync(join(SRC, module), "utf8");

function answeredIn(module: string): string[] {
  const text = source(module);
  return ANSWERED.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => m[1] as string));
}

/** Every code collected from the answering modules, and every member of `LinkRefusalCode`. */
function answeredCodes(): Set<string> {
  return new Set([...ANSWERING_MODULES.flatMap(answeredIn), ...Object.keys(LINK_REFUSAL_CODES)]);
}

/** Every `.ts` file under `dir`, relative to `src`. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return name.endsWith(".ts") ? [relative(SRC, path).split("\\").join("/")] : [];
  });
}

/** The rules every fixed sentence keeps, one failure message per broken rule. */
function brokenRules(text: string): string[] {
  const broken: string[] = [];
  if (text.length >= 200) broken.push(`${text.length} characters`);
  if (/0x/i.test(text)) broken.push("a 0x");
  if (/https?:|:\/\/|www\./i.test(text)) broken.push("a URL");
  if (/[{}]/.test(text)) broken.push("a brace");
  return broken;
}

/** The words of a sentence that says the request changed nothing. */
const NOTHING_CHANGED = /nothing (?:was |has )?changed/i;

describe("a sentence for every code", () => {
  test("every code a door or the link check can answer has one sentence: under 200 characters, with no 0x, no URL and no brace", () => {
    const codes = answeredCodes();
    for (const code of codes) {
      expect(Object.hasOwn(LEGAL_BODY_SENTENCES, code), `${code} has a sentence`).toBe(true);
      const sentence = LEGAL_BODY_SENTENCES[code] as string;
      expect(sentence, code).toMatch(/^[A-Z].*\.$/);
      expect(brokenRules(sentence), code).toEqual([]);
    }
  });

  test("the walk finds every code the flow answers by name in the modules themselves", () => {
    const fromModules = new Set(ANSWERING_MODULES.flatMap(answeredIn));
    for (const code of NAMED_CODES) expect(fromModules.has(code), code).toBe(true);
  });

  test("every module that answers with the table is walked, and none builds a refusal of its own", () => {
    const importers = sourcesUnder(SRC).filter((module) =>
      /from\s+"(?:\.\/|(?:\.\.\/)+legalBody\/)sentences"/.test(source(module)),
    );
    // If this is ever empty the guard has stopped guarding anything.
    expect(importers.length).toBeGreaterThan(0);
    for (const module of importers) expect(ANSWERING_MODULES, module).toContain(module);
    for (const module of ANSWERING_MODULES) {
      const text = source(module);
      expect(text, `${module} builds an ApiError`).not.toMatch(/new\s+ApiError\s*\(/);
      // Every refusal names its code as written, so the walk above sees it.
      const calls = text.match(/\brefusal\(/g)?.length ?? 0;
      const named = text.match(new RegExp(`\\brefusal\\(\\s*"${CODE}"`, "g"))?.length ?? 0;
      expect(named, module).toBe(calls);
    }
  });
});

describe("what the sentences say", () => {
  test("unsupported_signer covers a signature the factory cannot use, and a wallet not deployed yet", () => {
    const sentence = LEGAL_BODY_SENTENCES.unsupported_signer;
    expect(sentence).toMatch(/no usable signature/i);
    expect(sentence).toContain(
      "this wallet is not deployed yet: send any transaction from it, then sign again",
    );
  });

  test("order_lapsed says the order is over and a new order is needed", () => {
    const sentence = LEGAL_BODY_SENTENCES.order_lapsed;
    expect(sentence).toMatch(/lapsed/);
    expect(sentence).toMatch(/no longer be linked/);
    expect(sentence).toMatch(/new order/);
  });

  test("the four sentences of the factory's refusals of an adoption or of a start version: words that hold in every case the factory refuses, each with the next step that works, under 200 characters", () => {
    const four = {
      start_version_not_offered:
        "The factory refuses the version of the legal body's code this order would start on. Try again later, with a new order if this one is adopted. If it stays refused, the operator must offer another.",
      adoption_expired:
        "The Guardian's adoption of this order is dated ahead of the chain's clock, or is older than the factory accepts by this link's deadline: start a new order.",
      adoption_not_accepted:
        "The factory does not accept the Guardian's signed adoption that this legal body would be created with, and nothing was sent. Start a new order: the Guardian signs a new adoption there.",
      adoption_already_used:
        "The Guardian's adoption was already used to create a legal body, and one adoption creates one legal body: nothing was sent. Start a new order: the Guardian signs a new adoption there.",
    };
    for (const [code, sentence] of Object.entries(four)) {
      expect(LEGAL_BODY_SENTENCES[code], code).toBe(sentence);
      expect(sentence.length, code).toBeLessThan(200);
    }
  });

  test("the nine sentences a founder reads when a Face ID sign-in is refused, word for word", () => {
    const nine = {
      face_id_not_offered: "Face ID sign-in is not offered here.",
      invite_required: "This beta is by invitation. Enter the invitation code you received.",
      invite_used:
        "This invitation code was already used. Sign in with the Face ID you made with it, or write to support@novicorpus.com.",
      sign_in_exists:
        "This Face ID sign-in already exists. Sign in with it. If you no longer have it, write to support@novicorpus.com.",
      passkey_not_accepted: "Your Face ID could not be registered. Start again and make a new one.",
      sign_in_not_finished:
        "A Face ID sign-in was started with this invitation and not finished. Wait ten minutes, then open the invitation again.",
      sign_in_provider_changed:
        "We could not confirm that only your Face ID opens your account, so we did not sign you in. Write to support@novicorpus.com.",
      sign_in_check_unavailable: "We could not check your sign-in just now. Try again in a minute.",
      owner_wallet_does_not_sign_in:
        "This wallet is kept for one of your companies and does not sign in. Sign in with Face ID.",
    };
    for (const [code, sentence] of Object.entries(nine))
      expect(LEGAL_BODY_SENTENCES[code], code).toBe(sentence);
  });

  test("the seven sentences a founder reads of their recovery kit and their accounts, word for word", () => {
    const seven = {
      kit_address_does_not_sign_in:
        "This address belongs to a recovery kit. A recovery kit is not a wallet and does not sign in.",
      guardian_accounts_closed:
        "Your account cannot be prepared just now. Try again in a few minutes.",
      recovery_kit_required: "Save your recovery kit before you pay.",
      kit_approval_not_valid:
        "The approval of your recovery kit is not valid. Approve it again with the wallet you signed in with.",
      kit_not_accepted: "This recovery kit cannot be used. Make a new one and try again.",
      kit_in_use:
        "Your recovery kit already protects a company. It is replaced from your security page.",
      owner_wallet_needed:
        "This sign-in has no wallet left for one more company. Write to support@novicorpus.com.",
    };
    for (const [code, sentence] of Object.entries(seven))
      expect(LEGAL_BODY_SENTENCES[code], code).toBe(sentence);
  });

  test("chain_unavailable: one sentence, true of every cause it answers (a node that could not be read, a head outside the times the door takes, a head still before the order's second), under 200 characters", () => {
    const sentence =
      "The chain could not give a usable answer just now, and nothing was changed: try again in a moment.";
    expect(LEGAL_BODY_SENTENCES.chain_unavailable).toBe(sentence);
    expect(sentence.length).toBeLessThan(200);
  });

  test("only codes never answered once anything changed say that nothing was changed", () => {
    const sayNothingChanged = Object.keys(LEGAL_BODY_SENTENCES)
      .filter((code) => NOTHING_CHANGED.test(LEGAL_BODY_SENTENCES[code] as string))
      .sort();
    // Each of these is answered only before any write, or by a pass that moved no state: the
    // checks' three answers come before every write of their door (the link's, before the
    // reserve), two from the gate and the day's count before anything is asked; the hold on where
    // the Guardian lives is answered by its gate, which writes nothing, before its door writes;
    // the residence door's day count is answered before its row. The residence door's own answer
    // for a held declaration it just wrote is not this sentence (`GUARDIAN_RESIDENCE_HELD_SENTENCE`).
    // World not reachable at the presence check writes no check and moves none: the one write
    // before it, where the notice is required, is the notice, queued once per version of the
    // address, so a second try writes nothing at all.
    expect(sayNothingChanged).toEqual([
      "chain_unavailable",
      "order_closed",
      "presence_unavailable",
      "request_check_pending",
      "request_too_many",
      "request_under_review",
      "residence_declared_too_often",
      "residence_under_review",
    ]);
    // A refusal of the link can follow the reserve, with the order lapsed; so can an error the
    // door did not choose.
    for (const code of [...Object.keys(LINK_REFUSAL_CODES), "order_lapsed", "internal_error"])
      expect(LEGAL_BODY_SENTENCES[code], code).not.toMatch(NOTHING_CHANGED);
  });

  test("guardian_wallet_changed: the Charter's rule in the plan's words, a capital, a final stop, under 200 characters, and no claim that nothing was changed", () => {
    const sentence = LEGAL_BODY_SENTENCES.guardian_wallet_changed as string;
    expect(sentence).toBe(
      "The Guardian Wallet of this legal body was changed on chain, so this service takes no further change or declaration for it.",
    );
    expect(sentence).toMatch(/^[A-Z].*\.$/);
    expect(brokenRules(sentence)).toEqual([]);
    // Answered at the four grant doors, the treasury's and the pot's: it says what the service
    // takes, not what a request changed.
    expect(sentence).not.toMatch(NOTHING_CHANGED);
    expect(sentence).not.toMatch(/manager|enforced|guarantee|our agents|\bLLC\b|\u2014/i);
  });

  test("the pot's sentences: the brief's words, and none that claims more than was read", () => {
    expect(LEGAL_BODY_SENTENCES.pot_invalid).toBe(
      "The pot's details are not ones the record takes: its address, its salt number, its first ceiling, its first key and the declaration's version, as the page sends them.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_declaration_required).toBe(
      "A pot is noted only with the guardian's declaration, in the version the page shows. Nothing was noted.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_chain_unsupported).toBe(
      "The pot is not offered on this deployment's chain.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_address_mismatch).toBe(
      "This address is not the one a pot with your wallet as only owner, this agent's wallet as only key and this ceiling would have. Nothing was noted.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_exists).toBe(
      "This legal body already has its pot, and a legal body keeps one pot for its whole life. Nothing was noted.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_not_on_record).toBe(
      "This legal body's pot is not on the public record, so nothing was taken off.",
    );
    // The agent's two tools.
    expect(LEGAL_BODY_SENTENCES.pot_not_declared).toBe(
      "No pot is noted for this legal body: its guardian creates one in the web app.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_not_readable).toBe(
      "The pot's ceiling cannot be read from the chain as it stands, so no take was prepared: the guardian checks the pot in the web app.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_invalid).toBe(
      "A take names who is paid, as an address that is not zero, and an amount above zero in millionths of a USDC, as a decimal string.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_over_ceiling).toBe(
      "This take is above what is left of the ceiling in the current thirty-day period. Nothing was prepared.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_over_balance).toBe(
      "This take is above what the pot holds. Nothing was prepared.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_how).toBe(
      "Send this transaction from the agent's own key, exactly as given, with no signature added. The key pays the network fee in USDC.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_low_fee_money).toBe(
      "The agent's key holds very little USDC for fees, so the network may refuse this transaction: send the key a little USDC first.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_body_not_in_force).toBe(
      "This legal body is not in force, so no take is prepared for its agent.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_bad_payee).toBe(
      "A take cannot pay the pot itself, the token's own contract or the allowance feature's contract. Nothing was prepared.",
    );
    // The take tool, once the grant as it stands holds the pot: revoked by the Guardian, or past
    // its last day; or allowing no buying, paying or engaging of contractors.
    expect(LEGAL_BODY_SENTENCES.pot_take_grant_not_in_force).toBe(
      "The Guardian revoked this legal body's grant, or the grant's last day has passed, so no take is prepared for its agent.",
    );
    expect(LEGAL_BODY_SENTENCES.pot_take_grant_allows_no_spending).toBe(
      "This legal body's grant allows no buying, no paying and no engaging of contractors, so no take is prepared for its agent.",
    );
    // Answered by the pot's note door for a NEW pot only: an address the body has not declared,
    // or one it declared that is not on the chain yet (a pot on the chain is answered as before);
    // and by the four doors that narrow or revoke a grant: true at each.
    expect(LEGAL_BODY_SENTENCES.grant_revoked).toBe(
      "The Guardian revoked this legal body's grant: a revoked grant takes no further change, and no new pot is noted under it. Nothing was written.",
    );
    // The pot's note door, for a NEW pot under a grant whose last day has passed: `grant_ended`
    // speaks of narrowing.
    expect(LEGAL_BODY_SENTENCES.pot_grant_ended).toBe(
      "The last day of your agent's grant has passed, so no pot is set up under it. Nothing was noted.",
    );
    const pot = [
      "pot_not_offered",
      "pot_invalid",
      "pot_declaration_required",
      "pot_chain_unsupported",
      "ceiling_above_grant",
      "grant_allows_no_spending",
      "grant_revoked",
      "pot_grant_ended",
      "pot_address_mismatch",
      "pot_exists",
      "pot_taken",
      "pot_pending",
      "pot_not_on_record",
      "pot_not_declared",
      "pot_not_readable",
      "pot_take_invalid",
      "pot_take_over_ceiling",
      "pot_take_over_balance",
      "pot_take_how",
      "pot_take_low_fee_money",
      "pot_take_body_not_in_force",
      "pot_take_bad_payee",
      "pot_take_grant_not_in_force",
      "pot_take_grant_allows_no_spending",
    ];
    for (const code of pot) {
      const sentence = LEGAL_BODY_SENTENCES[code] as string;
      expect(sentence, code).not.toMatch(
        /enforced|guarantee|free\b|our agents|per thirty days|\u2014/i,
      );
    }
    // The two that speak of the ceiling count fixed periods.
    for (const code of ["ceiling_above_grant", "grant_allows_no_spending"])
      expect(LEGAL_BODY_SENTENCES[code], code).toContain("in each thirty-day period");
    expect(LEGAL_BODY_SENTENCES.pot_take_over_ceiling).toContain("the current thirty-day period");
  });

  test("the sentences of the doors that narrow or revoke a grant: each answered before anything is written, none wider than what the door does", () => {
    expect(LEGAL_BODY_SENTENCES.grant_none).toBe(
      "This order's agreement sets out no grant, so there is none to narrow or revoke.",
    );
    expect(LEGAL_BODY_SENTENCES.legal_body_not_created).toBe(
      "This order's legal body has not been created, so there is no grant in force to narrow or revoke. A draft's grant is changed by abandoning it and placing a new order.",
    );
    expect(LEGAL_BODY_SENTENCES.grant_ended).toBe(
      "The last day of this grant has passed, so it can no longer be narrowed. It can still be revoked.",
    );
    expect(LEGAL_BODY_SENTENCES.grant_versions_exhausted).toBe(
      "This grant has reached the 50 versions this record keeps for one grant, so it can no longer be narrowed. It can still be revoked.",
    );
    // The figure in the sentence is the doors' limit.
    expect(LEGAL_BODY_SENTENCES.grant_versions_exhausted).toContain(
      `reached the ${GRANT_VERSIONS_MAX} versions`,
    );
    expect(LEGAL_BODY_SENTENCES.grant_change_allows_nothing).toBe(
      "A narrowed grant must still allow at least one act. To allow nothing, revoke the grant.",
    );
    expect(LEGAL_BODY_SENTENCES.grant_change_same).toBe(
      "These choices are the grant as it stands: a narrowing changes at least one line of it.",
    );
    expect(LEGAL_BODY_SENTENCES.grant_change_not_narrower).toBe(
      "This change is not a narrowing: each line named in the details would allow more than the grant as it stands, and a change that widens any line is not taken.",
    );
    expect(LEGAL_BODY_SENTENCES.grant_changed_meanwhile).toBe(
      "The grant changed after this message was served: ask for a new message and sign that.",
    );
    // The order door, the preview and the two narrowing doors: no word of an order.
    expect(LEGAL_BODY_SENTENCES.grant_not_valid).toBe(
      "The grant is not valid: each field named in the details breaks the rule given beside it. Nothing was written.",
    );
    for (const code of [
      "grant_none",
      "legal_body_not_created",
      "grant_ended",
      "grant_versions_exhausted",
      "grant_change_allows_nothing",
      "grant_change_same",
      "grant_change_not_narrower",
      "grant_changed_meanwhile",
      "grant_revoked",
      "grant_not_valid",
    ])
      expect(LEGAL_BODY_SENTENCES[code], code).not.toMatch(
        /manager|enforced|guarantee|our agents|\bLLC\b|\u2014/i,
      );
  });

  test("the sentences of where the Guardian lives: the words of the plan, and one refusal that names no place", () => {
    expect(LEGAL_BODY_SENTENCES.residence_not_served).toBe(
      "During the beta, we do not offer this service where you live.",
    );
    expect(LEGAL_BODY_SENTENCES.residence_under_review).toBe(
      "We are checking by hand what you told us about where you live, which can take up to two working days. Nothing was changed.",
    );
    expect(LEGAL_BODY_SENTENCES.residence_not_declared).toBe(
      "Tell us where you live before this step. It is asked with the identity check.",
    );
    // The identity check's start, at a renewal: the declaration is older than the pass.
    expect(LEGAL_BODY_SENTENCES.residence_to_confirm).toBe(
      "Confirm where you live before you start the identity check again.",
    );
    // The same at every door: no country, no state, no law.
    expect(LEGAL_BODY_SENTENCES.residence_not_served).not.toMatch(
      /united|kingdom|america|carolina|britain|\blaw|legal|regulat|sanction|\u2014/i,
    );
    expect(LEGAL_BODY_SENTENCES.residence_not_served).not.toMatch(/\b(?:US|UK|USA|GBR|NC)\b/);
    // The residence door and the notice's door.
    expect(LEGAL_BODY_SENTENCES.residence_not_valid).toBe(
      "Choose a country and, if it is the United States, a state.",
    );
    expect(LEGAL_BODY_SENTENCES.residence_declared_too_often).toBe(
      "You have told us where you live as often as you may in 24 hours, and nothing was changed: try again tomorrow.",
    );
    expect(LEGAL_BODY_SENTENCES.residence_wording_outdated).toBe(
      "The words of this declaration changed: read them again, then confirm.",
    );
    expect(LEGAL_BODY_SENTENCES.residence_not_asked).toBe(
      "This deployment does not ask where you live.",
    );
    expect(LEGAL_BODY_SENTENCES.guardian_notice_required).toBe(
      "Read the notice about what we hold about you before this step.",
    );
    expect(LEGAL_BODY_SENTENCES.guardian_notice_outdated).toBe(
      "The notice about what we hold about you changed: read it again before this step.",
    );
    expect(LEGAL_BODY_SENTENCES.guardian_notice_not_shown).toBe(
      "This deployment does not show the Guardian's notice: the notice is for the production service.",
    );
  });

  test("the sentences of the presence check, character for character, ASCII only, under the rules of every sentence", () => {
    expect(LEGAL_BODY_SENTENCES.presence_not_needed).toBe(
      "This order sets out no grant to sign, or its agreement is already adopted: no presence check is made for it.",
    );
    expect(LEGAL_BODY_SENTENCES.presence_not_enrolled).toBe(
      "Your World ID check holds no session to check your presence against. Write to Novi Corpus.",
    );
    expect(LEGAL_BODY_SENTENCES.presence_unavailable).toBe(
      "World ID could not be reached just now, and nothing was changed: try again in a moment.",
    );
    expect(LEGAL_BODY_SENTENCES.presence_request_lost).toBe(
      "The request was lost when the service restarted. Start again.",
    );
    expect(LEGAL_BODY_SENTENCES.presence_replayed).toBe(
      "This proof was already used. Start again.",
    );
    // The adoption doors' two.
    expect(LEGAL_BODY_SENTENCES.presence_required).toBe(
      "Confirm in World App that you are present before the grant is served for your signature.",
    );
    expect(LEGAL_BODY_SENTENCES.presence_expired).toBe(
      "Your presence check is more than 15 minutes old: make it again.",
    );
    for (const code of [
      "presence_not_needed",
      "presence_not_enrolled",
      "presence_unavailable",
      "presence_request_lost",
      "presence_replayed",
      "presence_required",
      "presence_expired",
    ]) {
      const sentence = LEGAL_BODY_SENTENCES[code] as string;
      expect(sentence, code).toMatch(/^[\x20-\x7e]+$/);
      expect(brokenRules(sentence), code).toEqual([]);
      expect(sentence, code).not.toMatch(/manager|enforced|guarantee|\bLLC\b/i);
    }
  });

  test("a sentence that can be followed by order_lapsed sends nobody back to the order it ends", () => {
    for (const code of Object.keys(LINK_REFUSAL_CODES))
      expect(LEGAL_BODY_SENTENCES[code], code).not.toMatch(/ask for a new link message/i);
  });
});

describe("the checks every door shares with the rest of the API", () => {
  const tenant: Address = ANVIL_ACCOUNT_2.address;
  const accepted = [...ACCEPTED_CREDENTIALS][0] as string;

  function worldWith(
    verification: Partial<GuardianVerification> | undefined,
    environment = "production",
  ): WorldIdDeps {
    return {
      cfg: { environment, action: "verify-guardian" },
      store: {
        findByTenant: () =>
          verification === undefined
            ? undefined
            : ({ environment: "production", ...verification } as GuardianVerification),
      },
    } as unknown as WorldIdDeps;
  }

  function refusalOf(run: () => unknown): ApiError {
    try {
      run();
    } catch (err) {
      if (err instanceof ApiError) return err;
      throw err;
    }
    throw new Error("no refusal");
  }

  test("the real-human check and the JSON read answer fixed messages under the same rules", async () => {
    const answers = [
      refusalOf(() => assertRealHuman(undefined, tenant, "production")),
      refusalOf(() => assertRealHuman(worldWith(undefined, "staging"), tenant, "production")),
      refusalOf(() => assertRealHuman(worldWith(undefined), tenant, "production")),
      refusalOf(() => assertRealHuman(worldWith({ credential: null }), tenant, "production")),
      refusalOf(() =>
        assertRealHuman(
          worldWith({ credential: accepted, environment: "staging" }),
          tenant,
          "production",
        ),
      ),
    ];
    let jsonRefusal: unknown;
    try {
      await readJson({ req: { json: () => Promise.reject(new SyntaxError("Unexpected token")) } });
    } catch (err) {
      jsonRefusal = err;
    }
    expect(jsonRefusal).toBeInstanceOf(ApiError);
    answers.push(jsonRefusal as ApiError);

    expect(answers.map((a) => a.code)).toEqual([
      "unavailable",
      "unavailable",
      "guardian_not_verified",
      "waiver_not_accepted",
      "guardian_not_verified",
      "validation_error",
    ]);
    for (const answer of answers) expect(brokenRules(answer.message), answer.code).toEqual([]);
  });
});
