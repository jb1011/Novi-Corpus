import { type Address, type Hex, getAddress, isAddressEqual, zeroAddress } from "viem";
import { opsLog } from "../observability/opsLog";
import type {
  CharterGrantChangeRepository,
  CharterGrantChangeRow,
  GrantChangeKind,
} from "../persistence/charterGrantChangeRepository";
import type { CharterGrantRepository } from "../persistence/charterGrantRepository";
import type { CharterPublicationRepository } from "../persistence/charterPublicationRepository";
import type { DocumentStore } from "../persistence/documentStore";
import type { LegalBodyRepository } from "../persistence/legalBodyRepository";
import { AGENT_ACT_FORM } from "./agentAct";
import { agreementNotice, readVerifiedAgreement } from "./agreement";
import {
  GRANT_LINES,
  type GrantChoices,
  type GrantLine,
  SCHEDULE_A_DECLARED_SENTENCE,
  grantEndedAt,
} from "./grant";
import { type StoredGrant, type StoredGrantVersion, readStoredGrant } from "./orderGrant";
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
 * (`readVerifiedAgreement`); the grant is read with its whole lineage, every version and every
 * change of the Guardian's, each change's signature checked again (`readStoredGrant`).
 *
 * THE TEXT IS SHOWN ONLY WHERE THE STATEMENT SHOWS THE COMPANY'S NAME. The Charter names the
 * company, so it follows the rule the statement applies to the name. The first answer that shows a
 * text writes when it did (`charter_publications`), once; every later answer serves that first
 * time. An answer that does not show it writes nothing, and says whether the record ever showed it.
 *
 * THE GRANT IS SHOWN AS IT STANDS (section 5.8 of the Charter): its top-level values are the
 * current version's, the last the Guardian narrowed it to, or version 1; the earlier versions
 * follow, oldest first, each with the time it stopped applying, and each change with the Guardian's
 * signature, so anyone can check that the Guardian made it. A change shows from the second it was
 * written. The text itself is the adopted one, and never changes.
 *
 * A GRANT READS `revoked` once the Guardian revoked it, whatever its end or the standing; else
 * `ended` once its last day (UTC) is over, whatever the standing; else `in_force` only beside a
 * standing that reads `active`. Every limit of a grant is labelled `declared`: nothing of Novi
 * Corpus's stops the agent from exceeding it.
 *
 * THE AGENT KEY follows the identity registry at the statement's block: nothing stores the key a
 * body was linked with. An address is served only for a wallet that is neither the zero address
 * nor the Guardian Wallet, in any letter case.
 *
 * THE GUARDIAN WALLET is the row's, checksummed: the wallet section 2 of the Charter's text names,
 * and the manifest's `guardian`, which the statement commits to through its manifest hash. It is a
 * key of the block so that every value a counterparty checks an agent's act against is in the
 * public answer.
 *
 * THE FORM OF AN AGENT'S SIGNED ACT (`novi.agent-act/1`, sections 5.4 and 5.6 of the Charter) is
 * published wherever the block reads `published`: the block names the form, the address it is
 * published at, and the address an act of this agent states as its `record`, the agent's lookup by
 * agent, whichever lookup serves the block. It does not look at the Agent Key or the grant's state:
 * whether an act can be made is read in `agentKey` and in the grant's `state`. This record keeps no
 * act and checks none: a counterparty checks an act against this record itself
 * (`agentActCheck.ts`).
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

export type PublishedGrantState = "in_force" | "standing_not_active" | "ended" | "revoked";

/**
 * A change of a grant the Guardian signed, as the block shows it: `signature` over `signedDigest`
 * recovers to `guardian`, the Guardian Wallet. `signedDigest` is the EIP-712 digest of the message
 * of its kind (`grantChange.ts`), and every value that message names is in the public answer: the
 * words (`statement`), the legal body's contract, chain and factory (the signed statement), its
 * public id (the lookup), the grant, the version changed and its digest and the version a
 * narrowing makes and its digest (this block's versions), the Guardian and `issuedAt` (here). So
 * anyone can rebuild the message, hash it to `signedDigest`, and recover the Guardian from it.
 */
export interface PublishedGrantChange {
  kind: GrantChangeKind;
  /** The words the Guardian signed, as stored with the change. */
  statement: string;
  /** Unix seconds: when the change was written, and took effect. */
  at: number;
  /** Unix seconds: when the message the Guardian signed was issued. */
  issuedAt: number;
  /** The Guardian Wallet that signed. */
  guardian: Address;
  /** The EIP-712 digest the signature covers. */
  signedDigest: Hex;
  /** 65 bytes. */
  signature: Hex;
}

/** A version of a grant that a narrowing replaced. */
export interface PublishedGrantVersion {
  version: number;
  digest: Hex;
  choices: GrantChoices;
  /** The text the digest is taken over: keccak256 of its UTF-8 bytes is `digest`. */
  canonical: string;
  /** Schedule A of this version, word for word. */
  scheduleA: string;
  /** Unix seconds: when this record first showed this version. */
  publishedAt: number;
  /** Unix seconds: when this version stopped applying, the time of the change that replaced it. */
  until: number;
  /** The change that made this version; null for version 1. */
  change: PublishedGrantChange | null;
}

/** A grant as it stands: its top-level values are its current version's. */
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
  /** Schedule A of this version, word for word. */
  scheduleA: string;
  /** Unix seconds: when the Guardian revoked the grant, or null. */
  revokedAt: number | null;
  /** The narrowing that made this version; null for version 1. */
  change: PublishedGrantChange | null;
  /** The earlier versions, oldest first; empty for a grant never narrowed. */
  history: PublishedGrantVersion[];
  /** The Guardian's revocation of the grant, or null. */
  revocation: PublishedGrantChange | null;
  /** The sentence of a narrowed version; null for version 1. */
  versionNote: string | null;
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
      /** The Guardian Wallet of the legal body: its row's, checksummed. The wallet section 2 of the
       *  Charter's text names, and the manifest's `guardian`. */
      guardianWallet: Address;
      actForm: ActFormView;
    };

/** The form of an agent's signed act, as the block publishes it. */
export interface ActFormView {
  status: "published";
  /** The form's name. */
  form: typeof AGENT_ACT_FORM;
  /** Where the form is published: the form's address on this deployment. */
  url: string;
  /** What an act of this agent states as `record`: the address of this agent's lookup by agent. */
  record: string;
  note: string;
}

/** The addresses each caller gives the block, all on the deployment's public base. */
export interface CharterRecordLinks {
  /** The Charter's text door of this agent. */
  textUrl: string;
  /** The form's address. */
  actFormUrl: string;
  /** This agent's lookup by agent, whichever lookup serves the block. */
  recordUrl: string;
}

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
  /** The sentence that says Schedule A in the text is the grant as adopted, when the Guardian has
   *  narrowed or revoked it since; else null. */
  grantNote: string | null;
}

export interface CharterRecordDeps {
  bodies: Pick<LegalBodyRepository, "findById">;
  grants: Pick<CharterGrantRepository, "list">;
  /** The Guardian's narrowings and revocations of the grants. The record reads `list`; the two
   *  lookups' memos read `latestChangedAt`, so that no answer older than a change is replayed. */
  grantChanges: Pick<CharterGrantChangeRepository, "list" | "latestChangedAt">;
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
  actFormPublished:
    "The form of an agent's signed act (sections 5.4 and 5.6 of the Charter) is published at the address in this block. This record keeps no list of the acts an agent signs and checks none of them: a counterparty checks an act against this record itself.",
  /** `stateNote` of `revoked`. */
  revoked:
    "The Guardian revoked this grant. It gives the agent no authority from the time shown (section 5.8 of the Charter).",
  /** `versionNote` of a grant whose current version a narrowing made. */
  narrowed:
    "This is the grant as the Guardian last narrowed it. Earlier versions are listed with the time each one stopped applying (section 5.8 of the Charter).",
  /** `grantNote` of the text door, once the Guardian has narrowed or revoked the grant. */
  textAsAdopted:
    "Schedule A in this text is the grant as adopted. The Guardian has since narrowed or revoked it: the lookup of this agent shows the grant as it stands now (section 5.8 of the Charter).",
});

/** Why the block reads `unavailable`, where no other line says so: the one fixed word its error
 *  line holds. */
type CharterUnavailable = "row_incomplete" | "version_unknown";

/** The sentence of each state of a grant. */
const STATE_NOTES: Readonly<Record<PublishedGrantState, string | null>> = Object.freeze({
  in_force: null,
  standing_not_active: CHARTER_RECORD_NOTES.standingNotActive,
  ended: CHARTER_RECORD_NOTES.ended,
  revoked: CHARTER_RECORD_NOTES.revoked,
});

/**
 * The state of a grant at `asOf` (unix seconds), beside a statement whose standing is `standing`,
 * in this order: `revoked` once the Guardian revoked it, whatever its end or the standing; `ended`
 * once its last day (UTC) is over, whatever the standing; else `in_force` only beside `active`;
 * else `standing_not_active`.
 */
function grantState(stored: StoredGrant, standing: Standing, asOf: number): PublishedGrantState {
  if (stored.revocation !== null) return "revoked";
  if (grantEndedAt(stored.current.grant.value.choices, asOf)) return "ended";
  return standing === "active" ? "in_force" : "standing_not_active";
}

/** Every line of a grant, labelled `declared`, in the order of `GRANT_LINES`. */
function declaredLimits(): Record<GrantLine, GrantLimitLabel> {
  return Object.fromEntries(
    GRANT_LINES.map((line): [GrantLine, GrantLimitLabel] => [line, "declared"]),
  ) as Record<GrantLine, GrantLimitLabel>;
}

/** A stored change as the block serves it, the Guardian Wallet in its checksummed spelling. */
function publishedChange(change: CharterGrantChangeRow): PublishedGrantChange {
  return {
    kind: change.kind,
    statement: change.statement,
    at: change.changedAt,
    issuedAt: change.issuedAt,
    guardian: getAddress(change.guardian),
    signedDigest: change.signedDigest,
    signature: change.signature,
  };
}

/** When this record first showed a version: version 1 at the text's first publication; a later
 *  version at the later of the time of the change that made it and the text's first publication,
 *  since a change written while the text was not shown is first shown with the text. */
function versionPublishedAt(version: StoredGrantVersion, textPublishedAt: number): number {
  return version.change === null
    ? textPublishedAt
    : Math.max(version.change.changedAt, textPublishedAt);
}

/**
 * The grant as the block serves it, as it stands: the current version's values and its row's
 * wording, its state, when the record first showed that version, the change that made it, the
 * earlier versions oldest first, each until the time of the change that replaced it, and the
 * revocation, if any. `textPublishedAt` is the text's first publication.
 *
 * The times are the stored ones, served as they are. The reader of the lineage does not check that
 * the changes' times run in order, and nothing here adjusts one: a version whose `until` comes
 * before its `publishedAt` (a change written before the record first showed the text, or times
 * stored out of order) is served with both times as stored, never with a time made up.
 */
function publishedGrant(
  stored: StoredGrant,
  state: PublishedGrantState,
  textPublishedAt: number,
): PublishedGrant {
  const { versions, current, revocation } = stored;
  const { grant } = current;
  const history = versions.slice(0, -1).map((version, i): PublishedGrantVersion => {
    // The lineage holds a narrowing from each version below the current one into the next: the
    // change that made the next version is the one that replaced this one.
    const replacedBy = (versions[i + 1] as StoredGrantVersion).change as CharterGrantChangeRow;
    return {
      version: version.grant.value.version,
      digest: version.grant.digest,
      choices: version.grant.value.choices,
      canonical: version.grant.canonical,
      scheduleA: version.grant.scheduleA,
      publishedAt: versionPublishedAt(version, textPublishedAt),
      until: replacedBy.changedAt,
      change: version.change === null ? null : publishedChange(version.change),
    };
  });
  return {
    number: grant.value.number,
    version: grant.value.version,
    digest: grant.digest,
    wording: current.row.wording,
    state,
    stateNote: STATE_NOTES[state],
    publishedAt: versionPublishedAt(current, textPublishedAt),
    choices: grant.value.choices,
    limits: declaredLimits(),
    limitsNote: SCHEDULE_A_DECLARED_SENTENCE,
    canonical: grant.canonical,
    scheduleA: grant.scheduleA,
    revokedAt: revocation?.changedAt ?? null,
    change: current.change === null ? null : publishedChange(current.change),
    history,
    revocation: revocation === null ? null : publishedChange(revocation),
    versionNote: current.change === null ? null : CHARTER_RECORD_NOTES.narrowed,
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
 *  4. the grant's lineage, every version and every change, each store read once, checked against
 *     the text and each change's signature checked again (`readStoredGrant`): a lineage that does
 *     not check is `unavailable`, never the grant as it stood before;
 *  5. the text is shown exactly when the statement shows the company's name;
 *  6. not shown: `not_published`, with the first time the record showed it, or null. Nothing is
 *     written, and nothing of the grant is shown, changed or not;
 *  7. shown: the first publication is written if there is none (one ops line when it is), and the
 *     block is `published` with that first time, the grant as it stands, the Guardian Wallet and
 *     the form at the addresses of `links`.
 * Each `unavailable` of steps 1, 3 and 4 writes one error line with the body's id and the reason.
 */
export async function charterOfStatement(
  deps: CharterRecordDeps,
  stated: { legalBodyId: string; statement: SignedStatementJson },
  links: CharterRecordLinks,
): Promise<{ block: CharterBlock; text: PublishedCharterText | null }> {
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

  // 4. The rows and the changes are each read once, before any signature is checked, so the
  //    versions and the changes come from the same moment.
  const stored = await readStoredGrant(deps, row, verified.termsDoc);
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
  const state = grantState(stored, m.standing, asOf);
  const changed = stored.versions.length > 1 || stored.revocation !== null;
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
      grants: [publishedGrant(stored, state, publishedAt)],
      agentKey: agentKeyOf(m.agentWallet, row.guardian, m.observedAtBlock),
      guardianWallet: getAddress(row.guardian),
      actForm: {
        status: "published",
        form: AGENT_ACT_FORM,
        url: links.actFormUrl,
        record: links.recordUrl,
        note: CHARTER_RECORD_NOTES.actFormPublished,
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
      grantNote: changed ? CHARTER_RECORD_NOTES.textAsAdopted : null,
    },
  };
}
