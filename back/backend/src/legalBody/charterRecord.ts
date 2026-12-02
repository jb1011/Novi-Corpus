import { type Address, type Hex, isAddressEqual, zeroAddress } from "viem";
import { opsLog } from "../observability/opsLog";
import type { CharterGrantChangeRepository } from "../persistence/charterGrantChangeRepository";
import type { CharterGrantRepository } from "../persistence/charterGrantRepository";
import type { CharterPublicationRepository } from "../persistence/charterPublicationRepository";
import type { DocumentStore } from "../persistence/documentStore";
import type { LegalBodyRepository } from "../persistence/legalBodyRepository";
import { agreementNotice, readVerifiedAgreement } from "./agreement";
import {
  GRANT_LINES,
  type Grant,
  type GrantChoices,
  type GrantLine,
  SCHEDULE_A_DECLARED_SENTENCE,
  grantLastDayStartsAt,
} from "./grant";
import { storedOrderGrant } from "./orderGrant";
import type { SignedStatementJson } from "./publicStatement";
import type { Standing } from "./standing";
import type { LegalTextStatus } from "./texts/index";
import { agreementTextOfVersion } from "./texts/sets";

/**
 * THE CHARTER IN THE PUBLIC RECORD: where the Legal Body Charter of a stated legal body stands in
 * this record, served unsigned beside the signed statement as the `charter` block of the two public
 * lookup answers, and the text the record shows while the block reads `published`.
 *
 * IT READS THE STATEMENT'S OWN FACTS. No chain read: the standing, the agent's wallet, the block it
 * was read at and whether the company's name is shown are the ones the statement beside it signs.
 * The agreement is read from its stored files and checked against the row's frozen manifest hash
 * (`readVerifiedAgreement`); the grant is read from its row and checked against that text
 * (`storedOrderGrant`).
 *
 * THE TEXT IS SHOWN ONLY WHERE THE STATEMENT SHOWS THE COMPANY'S NAME. The Charter names the
 * company, so it follows the rule the statement applies to the name. The first answer that shows a
 * text writes when it did (`charter_publications`), once; every later answer serves that first
 * time. An answer that does not show it writes nothing, and says whether the record ever showed it.
 *
 * A GRANT READS `in_force` ONLY BESIDE A STANDING THAT READS `active`, and only until its last day
 * (UTC) is over; from then on it reads `ended`, whatever the standing. Every limit of a grant is
 * labelled `declared`: nothing of Novi Corpus's stops the agent from exceeding it.
 *
 * THE AGENT KEY follows the identity registry at the statement's block: nothing stores the key a
 * body was linked with. An address is served only for a wallet that is neither the zero address
 * nor the Guardian Wallet, in any letter case.
 *
 * A text or a grant that no longer checks reads `unavailable`, and the statement beside it is
 * served as before. A failed database read or write throws.
 *
 * Ops lines carry the body's id and a fixed reason only: never a name, an address, a hash or a
 * text.
 */

/** The lines of a grant, each a limit the record labels. They live in `grant.ts`, and are
 *  exported here as well, where the record first named them. */
export { GRANT_LINES, type GrantLine } from "./grant";
/** How a line is held. One value today: nothing of Novi Corpus's stops the agent. */
export type GrantLimitLabel = "declared";

export type PublishedGrantState = "in_force" | "standing_not_active" | "ended";

export interface PublishedGrant {
  number: number;
  version: number;
  digest: Hex;
  /** The id of the Schedule A wording, as the grant's row holds it. */
  wording: string;
  state: PublishedGrantState;
  /** The sentence of the state, or null for `in_force`. */
  stateNote: string | null;
  /** Unix seconds: when this record first showed this version of the grant. */
  publishedAt: number;
  choices: GrantChoices;
  limits: Record<GrantLine, GrantLimitLabel>;
  limitsNote: string;
  /** The text the digest is taken over: keccak256 of its UTF-8 bytes is `digest`. */
  canonical: string;
  /** Schedule A as the Charter states it, word for word. */
  scheduleA: string;
}

export type AgentKeyView =
  | { state: "separate"; address: Address; readAtBlock: string; note: null }
  | { state: "none" | "same_as_guardian"; address: null; readAtBlock: string; note: string };

/** NOT SIGNED. Where the Legal Body Charter of the stated legal body stands in this record. */
export type CharterBlock =
  | { status: "no_charter"; asOf: number; note: string }
  | { status: "unavailable"; asOf: number; note: string }
  | { status: "not_published"; asOf: number; firstPublishedAt: number | null; note: string }
  | {
      status: "published";
      asOf: number;
      publishedAt: number;
      legalBodyCreatedAt: number;
      text: {
        id: string;
        version: string;
        status: LegalTextStatus;
        manifestHash: Hex;
        url: string;
      };
      grants: PublishedGrant[];
      agentKey: AgentKeyView;
      actForm: { status: "not_published"; url: null; note: string };
    };

/** What the text door serves, held only beside a block that reads `published`. */
export interface PublishedCharterText {
  publishedAt: number;
  manifestHash: Hex;
  manifest: string;
  termsDoc: string;
  textId: string;
  textVersion: string;
  textStatus: LegalTextStatus;
  notice: string | null;
}

export interface CharterRecordDeps {
  bodies: Pick<LegalBodyRepository, "findById">;
  grants: Pick<CharterGrantRepository, "list">;
  /** The Guardian's narrowings and revocations of the grants. */
  grantChanges: Pick<CharterGrantChangeRepository, "list">;
  publications: CharterPublicationRepository;
  docStore: DocumentStore;
}

/** The sentences the block serves, each where its key says. */
export const CHARTER_RECORD_NOTES = Object.freeze({
  /** `note` of `no_charter`. */
  noCharter:
    "This legal body was not created under a Legal Body Charter. Its agreement sets out no grant, and this record shows none.",
  /** `note` of `unavailable`. */
  unavailable:
    "This record cannot show the Charter of this legal body right now. It shows no grant as in force.",
  /** `note` of `not_published`, when the record never showed the text. */
  neverPublished:
    "The Charter of this legal body has not been published in this record. No grant set out in it is in force (section 5.3 of the Charter).",
  /** `note` of `not_published`, when the record showed the text before. */
  notShownNow:
    "This record does not show the Charter of this legal body at this time. Before it gives value, a counterparty is expected to check that the grant is published in the record (section 5.4 of the Charter).",
  /** `stateNote` of `standing_not_active`. */
  standingNotActive:
    "The standing of this legal body does not read active. A counterparty must not rely on any grant while the standing is not active (section 5.8 of the Charter).",
  /** `stateNote` of `ended`. */
  ended: "The last day of this grant has passed.",
  /** `agentKey.note` of `none`. */
  noAgentKey:
    "The identity registry names no wallet for this agent. Section 4 of the Charter: while no Agent Key distinct from the Guardian Wallet is recorded, the agent can make no act under this Charter, whatever Schedule A says.",
  /** `agentKey.note` of `same_as_guardian`. */
  agentKeyIsGuardian:
    "The wallet the identity registry names for this agent is the Guardian Wallet. Section 4 of the Charter: while no Agent Key distinct from the Guardian Wallet is recorded, the agent can make no act under this Charter, whatever Schedule A says.",
  /** `actForm.note`. */
  actFormNotPublished:
    "The form of an agent's signed act (section 5.4 of the Charter) is not published in this record yet. Until it is, no act can be made in that form.",
});

/** Why the block reads `unavailable`, where no other line says so: the one fixed word its error
 *  line holds. */
type CharterUnavailable = "row_incomplete" | "version_unknown" | "rows_unknown";

const DAY_SECONDS = 86_400;

/** The sentence of each state of a grant. */
const STATE_NOTES: Readonly<Record<PublishedGrantState, string | null>> = Object.freeze({
  in_force: null,
  standing_not_active: CHARTER_RECORD_NOTES.standingNotActive,
  ended: CHARTER_RECORD_NOTES.ended,
});

/**
 * The state of a grant at `asOf` (unix seconds), beside a statement whose standing is `standing`:
 * `ended` once its last day (UTC) is over, whatever the standing; else `in_force` only beside
 * `active`; else `standing_not_active`.
 */
function grantState(choices: GrantChoices, standing: Standing, asOf: number): PublishedGrantState {
  const lastDayStartsAt = grantLastDayStartsAt(choices);
  if (lastDayStartsAt !== null && asOf >= lastDayStartsAt + DAY_SECONDS) return "ended";
  return standing === "active" ? "in_force" : "standing_not_active";
}

/** Every line of a grant, labelled `declared`, in the order of `GRANT_LINES`. */
function declaredLimits(): Record<GrantLine, GrantLimitLabel> {
  return Object.fromEntries(
    GRANT_LINES.map((line): [GrantLine, GrantLimitLabel] => [line, "declared"]),
  ) as Record<GrantLine, GrantLimitLabel>;
}

/** The grant as the block serves it: the rebuilt grant's values, the row's wording, its state and
 *  the block's time of publication. */
function publishedGrant(
  grant: Grant,
  wording: string,
  state: PublishedGrantState,
  publishedAt: number,
): PublishedGrant {
  return {
    number: grant.value.number,
    version: grant.value.version,
    digest: grant.digest,
    wording,
    state,
    stateNote: STATE_NOTES[state],
    publishedAt,
    choices: grant.value.choices,
    limits: declaredLimits(),
    limitsNote: SCHEDULE_A_DECLARED_SENTENCE,
    canonical: grant.canonical,
    scheduleA: grant.scheduleA,
  };
}

/**
 * The Agent Key, from the wallet the statement names for the agent and the row's Guardian Wallet,
 * compared in any letter case: `none` for the zero address, `same_as_guardian` for the Guardian
 * Wallet, else `separate` with the wallet as the statement writes it. Only `separate` carries an
 * address, so no reader can take the Guardian Wallet for the agent's key.
 */
function agentKeyOf(wallet: Address, guardian: Address, readAtBlock: string): AgentKeyView {
  if (isAddressEqual(wallet, zeroAddress))
    return { state: "none", address: null, readAtBlock, note: CHARTER_RECORD_NOTES.noAgentKey };
  if (isAddressEqual(wallet, guardian))
    return {
      state: "same_as_guardian",
      address: null,
      readAtBlock,
      note: CHARTER_RECORD_NOTES.agentKeyIsGuardian,
    };
  return { state: "separate", address: wallet, readAtBlock, note: null };
}

/**
 * The block an answer carrying a signed statement serves, and the text when the block reads
 * `published`. No chain read: the statement's own reading is the one used. A failed database
 * read or write throws, and the lookups answer it as they answer any: their 503.
 *
 * `asOf` is the statement's `issuedAt`. In this order:
 *  1. the row: missing, or without its manifest hash or its creation time, is `unavailable`;
 *  2. the agreement, checked against the row's hash: one that does not check is `unavailable`
 *     (its reader wrote the line);
 *  3. the kind of text: a version this build does not know is `unavailable`; a plain text, which
 *     takes no grant, is `no_charter`, and nothing more is read;
 *  4. the grant: exactly one row and no change, each store read once, checked against the text; a
 *     second row, any change (a revocation writes no row), or a grant that does not check, is
 *     `unavailable`;
 *  5. the text is shown exactly when the statement shows the company's name;
 *  6. not shown: `not_published`, with the first time the record showed it, or null. Nothing is
 *     written;
 *  7. shown: the first publication is written if there is none (one ops line when it is), and the
 *     block is `published` with that first time.
 * Each `unavailable` of steps 1, 3 and 4 writes one error line with the body's id and the reason.
 */
export function charterOfStatement(
  deps: CharterRecordDeps,
  stated: { legalBodyId: string; statement: SignedStatementJson },
  links: { textUrl: string },
): { block: CharterBlock; text: PublishedCharterText | null } {
  const { legalBodyId } = stated;
  const m = stated.statement.message;
  const asOf = Number(m.issuedAt);
  const unavailable = (reason: CharterUnavailable | null): { block: CharterBlock; text: null } => {
    if (reason !== null)
      opsLog("legal_body_charter_unavailable", { level: "error", legalBodyId, reason });
    return {
      block: { status: "unavailable", asOf, note: CHARTER_RECORD_NOTES.unavailable },
      text: null,
    };
  };

  // 1.
  const row = deps.bodies.findById(legalBodyId);
  const hash = row?.oaManifestHash ?? null;
  const createdAt = row?.deployedAt ?? null;
  if (row === undefined || hash === null || createdAt === null)
    return unavailable("row_incomplete");

  // 2. The hash is the row's, held in lower case: the key `charter_publications` is read by.
  const verified = readVerifiedAgreement(deps.docStore, legalBodyId, hash);
  if (verified === undefined) return unavailable(null);

  // 3.
  const agreement = agreementTextOfVersion(verified.terms.textVersion);
  if (agreement === undefined) return unavailable("version_unknown");
  if (agreement.kind === "plain")
    return {
      block: { status: "no_charter", asOf, note: CHARTER_RECORD_NOTES.noCharter },
      text: null,
    };

  // 4. The rows and the changes are read once, so the count and the grant come from the same
  //    read. A revocation writes no grant row: without the second count, a revoked grant would read
  //    in force.
  const rows = deps.grants.list(legalBodyId);
  const changes = deps.grantChanges.list(legalBodyId);
  if (rows.length > 1 || changes.length > 0) return unavailable("rows_unknown");
  const stored = storedOrderGrant(
    { grants: { list: () => rows }, grantChanges: { list: () => changes } },
    row,
    verified.termsDoc,
  );
  if ("problem" in stored) {
    opsLog("legal_body_grant_unverifiable", {
      level: "error",
      legalBodyId,
      reason: stored.problem,
    });
    return unavailable(null);
  }

  // 5. and 6.
  if (m.legalName === "") {
    const first = deps.publications.find(legalBodyId, hash);
    return {
      block: {
        status: "not_published",
        asOf,
        firstPublishedAt: first?.publishedAt ?? null,
        note:
          first === undefined
            ? CHARTER_RECORD_NOTES.neverPublished
            : CHARTER_RECORD_NOTES.notShownNow,
      },
      text: null,
    };
  }

  // 7.
  const { publication, written } = deps.publications.publishOnce(legalBodyId, hash, asOf);
  if (written) opsLog("legal_body_charter_published", { legalBodyId });
  const { publishedAt } = publication;
  const { terms } = verified;
  const { grant, row: grantRow } = stored.current;
  const state = grantState(grant.value.choices, m.standing, asOf);
  return {
    block: {
      status: "published",
      asOf,
      publishedAt,
      legalBodyCreatedAt: createdAt,
      text: {
        id: terms.textId,
        version: terms.textVersion,
        status: terms.textStatus,
        manifestHash: hash,
        url: links.textUrl,
      },
      grants: [publishedGrant(grant, grantRow.wording, state, publishedAt)],
      agentKey: agentKeyOf(m.agentWallet, row.guardian, m.observedAtBlock),
      actForm: {
        status: "not_published",
        url: null,
        note: CHARTER_RECORD_NOTES.actFormNotPublished,
      },
    },
    text: {
      publishedAt,
      manifestHash: hash,
      manifest: verified.manifest,
      termsDoc: verified.termsDoc,
      textId: terms.textId,
      textVersion: terms.textVersion,
      textStatus: terms.textStatus,
      notice: agreementNotice(verified.termsDoc),
    },
  };
}
