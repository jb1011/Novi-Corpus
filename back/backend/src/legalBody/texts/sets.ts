import type { Address } from "viem";
import {
  MAX_ADOPTION_STATEMENT_BYTES,
  MAX_ADOPTION_STATEMENT_CHARACTERS,
  characterLength,
  utf8ByteLength,
} from "../../persistence/legalBodyInput";
import { SCHEDULE_A_WORDING } from "../grant";
import {
  CHARTER_ADOPTION_RULE_2026_11_DRAFT_1,
  CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
  CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2,
} from "./adoptionStatement";
import type { LegalText } from "./index";
import {
  type CharterFields,
  LEGAL_BODY_CHARTER_2026_11_DRAFT_6,
  LEGAL_BODY_CHARTER_2026_12_DRAFT_8,
} from "./legalBodyCharter";
import {
  type AgreementFields,
  LEGAL_BODY_OPERATING_AGREEMENT,
  LEGAL_BODY_OPERATING_AGREEMENT_VERSIONS,
} from "./operatingAgreement";
import {
  DECLARATION_OF_AUTHORITY_2026_11_DRAFT_3,
  DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4,
  STATEMENT_OF_AUTHORITY,
  type StatementFields,
} from "./statementOfAuthority";

/**
 * THE PAIRS OF TEXTS: each version of the agreement, tagged by its name with what it takes to
 * render, and the two texts a deployment serves together, the agreement and the declaration.
 *
 * A pair is written here by naming its two texts, never found by matching version names: the
 * Charter's version and the declaration's are not the same name. Every door reads the pair its
 * dependencies hold, never a constant, so the composition chooses it once.
 */

/** A version of the agreement text, tagged by what it takes to render. */
export type AgreementText =
  | { readonly kind: "plain"; readonly text: LegalText<AgreementFields> }
  | {
      readonly kind: "charter";
      readonly text: LegalText<CharterFields>;
      /** The Schedule A wording this version is written with, or null: a version no order is
       *  placed on. */
      readonly scheduleAWording: string | null;
      /** The words its adoption is signed with, or null: a version no order is placed on. */
      readonly adoptionStatement: string | null;
    };

/** What a version's tag holds: its kind, and for a Charter its Schedule A wording and its words of
 *  adoption. */
type Tag =
  | { readonly kind: "plain" }
  | {
      readonly kind: "charter";
      readonly scheduleAWording: string | null;
      readonly adoptionStatement: string | null;
    };

/**
 * The tag of each version of the agreement, by its version name. The name decides the tag, and the
 * template is held to it when this module loads: a version of the list with no entry here, a
 * `plain` version whose template takes a Schedule A, or a `charter` version whose template takes
 * none, stops this module from loading.
 */
const TAG_OF_VERSION: ReadonlyMap<string, Tag> = new Map<string, Tag>([
  ["2026-10-draft-1", { kind: "plain" }],
  ["2026-11-draft-1", { kind: "charter", scheduleAWording: null, adoptionStatement: null }],
  ["2026-11-draft-2", { kind: "charter", scheduleAWording: null, adoptionStatement: null }],
  ["2026-11-draft-4", { kind: "charter", scheduleAWording: null, adoptionStatement: null }],
  [
    "2026-11-draft-5",
    {
      kind: "charter",
      scheduleAWording: SCHEDULE_A_WORDING,
      adoptionStatement: CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
    },
  ],
  [
    "2026-11-draft-6",
    {
      kind: "charter",
      scheduleAWording: SCHEDULE_A_WORDING,
      adoptionStatement: CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
    },
  ],
  [
    "2026-12-draft-8",
    {
      kind: "charter",
      scheduleAWording: SCHEDULE_A_WORDING,
      adoptionStatement: CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2,
    },
  ],
]);

/** A version whose template has no `{scheduleA}` renders from the agreement's fields alone. The
 *  compiler's proof for the `plain` arm: the tag decides the kind, this guard only checks it. */
function rendersWithoutScheduleA(
  text: LegalText<CharterFields>,
): text is LegalText<AgreementFields> {
  return !text.template.includes("{scheduleA}");
}

function tagged(text: LegalText<CharterFields>): AgreementText {
  const { version } = text;
  const tag = TAG_OF_VERSION.get(version);
  if (tag === undefined)
    throw new Error(`legal texts: version "${version}" of the agreement has no tag`);
  if (tag.kind === "plain") {
    if (!rendersWithoutScheduleA(text))
      throw new Error(
        `legal texts: version "${version}" of the agreement is tagged plain and its template takes a Schedule A`,
      );
    return Object.freeze({ kind: "plain", text });
  }
  if (rendersWithoutScheduleA(text))
    throw new Error(
      `legal texts: version "${version}" of the agreement is tagged charter and its template takes no Schedule A`,
    );
  return Object.freeze({
    kind: "charter",
    text,
    scheduleAWording: tag.scheduleAWording,
    adoptionStatement: tag.adoptionStatement,
  });
}

/** Every version, oldest first: the entries of LEGAL_BODY_OPERATING_AGREEMENT_VERSIONS, tagged. */
export const AGREEMENT_TEXTS: readonly AgreementText[] = Object.freeze(
  LEGAL_BODY_OPERATING_AGREEMENT_VERSIONS.map(tagged),
);

export function agreementTextOfVersion(version: string): AgreementText | undefined {
  return AGREEMENT_TEXTS.find((entry) => entry.text.version === version);
}

/** The words the adoption of a text of this version is signed with, or null: a version adopted by
 *  the adoption's fields alone, or one this build does not know. */
export function adoptionStatementOfVersion(version: string): string | null {
  const entry = agreementTextOfVersion(version);
  return entry?.kind === "charter" ? entry.adoptionStatement : null;
}

/** The words of adoption that ask what CHARTER_ADOPTION_RULE_2026_11_DRAFT_1 says: both sentences
 *  ask the same of the company. */
const WORDS_OF_THE_ADOPTION_RULE: ReadonlySet<string> = new Set([
  CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
  CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2,
]);

/** What the adoption of a text of this version asks of the company, or null: its adoption asks
 *  nothing in words, or this build does not know the version. */
export function adoptionRuleOfVersion(version: string): string | null {
  // The rule belongs to the words of adoption: other words bring their own rule, or none.
  const words = adoptionStatementOfVersion(version);
  return words !== null && WORDS_OF_THE_ADOPTION_RULE.has(words)
    ? CHARTER_ADOPTION_RULE_2026_11_DRAFT_1
    : null;
}

/**
 * What an agreement says of the legal body's contract, by name. Proved on chain at start.
 *
 * - `fixed_copy_cancellable_dissolution`: each legal body is a fixed copy of one code, which
 *   nothing can replace. Charter draft 5 says so, and no pair a deployment can name holds it.
 * - `guardian_signed_upgrades_cancellable_dissolution`: the facts of the earlier upgradeable
 *   contract, before the change of guardian wallet, the recovery wallet and the adoption on
 *   chain: each legal body keeps one address, is created on the first version of a list its
 *   factory keeps, and moves to a later one only with its Guardian Wallet's signature. Charter
 *   draft 6, the Charter of that earlier contract, says so. This build serves the factory of the
 *   later contract and refuses this name at start, whatever the factory answers.
 * - `guardian_signed_changes_adoption_on_chain`: the facts of the later contract. Each legal body
 *   keeps one address, is created from the code of the first version of its factory's list and
 *   starts on the version its Guardian Wallet adopted, and moves to a later one only with that
 *   wallet's signature. The factory creates it only from that adoption, with its words, and
 *   checks it. The Guardian Wallet can be changed after a wait it can cancel, and a recovery
 *   wallet it names can take its place after thirty days, which it can cancel too. The factory's
 *   owner can take a legal body back only in its first fourteen days. Charter draft 8 says so.
 *
 * Each says the amendment delay's bounds, and that the wallet that started a dissolution can
 * cancel it. An agreement states one of them: a factory satisfies at most one.
 */
export type LegalBodyContractFacts =
  | "fixed_copy_cancellable_dissolution"
  | "guardian_signed_upgrades_cancellable_dissolution"
  | "guardian_signed_changes_adoption_on_chain";

/** What a production deployment must have built before it serves a pair. */
export const PRODUCTION_NEEDS = [
  "presence_check_at_grant",
  "email_notice_at_grant",
  "guardian_notice_before_adoption",
  "guardian_residence_scope",
  "narrowing_and_revocation",
  "act_form_published",
] as const;
export type ProductionNeed = (typeof PRODUCTION_NEEDS)[number];

/** The needs this build has built, in the list's order: the step that builds one adds its name
 *  here. The notice by email before a grant is served for signature is built: the Guardian's
 *  recorded email address (`guardianEmail.ts`), the notice and its link (`email/grantNotice.ts`),
 *  the adoption doors that serve the grant only once the notice was sent (`grantSafetyDoors.ts`),
 *  and the link's doors (`grantNoticeLink.ts`). The Guardian's notice shown before the adoption is
 *  built: the notice as a text the server holds (`texts/guardianNotice.ts`), the residence door
 *  that shows it before the identity check and keeps its version on the declaration
 *  (`identity/residenceDoors.ts`), the adoption doors that take its version back before the steps
 *  (`adoption.ts`), and the adoption's column that keeps it (`guardian_notice_version`). The check
 *  of where the Guardian lives is built: the scope, the declarations and the hold
 *  (`identity/residence.ts`), the door where the Guardian declares (`identity/residenceDoors.ts`),
 *  the gate at the formed door and its party doors, the declared door and the order door, and the
 *  identity check's start (`identity/sessions.ts`). The Guardian's narrowing and revocation of a
 *  grant is built (`grantChangeDoors.ts`, and the record that shows each change). The form of an
 *  agent's signed act is published: the form's module (`agentAct.ts`), the form's address
 *  (`api/routes/legalBodyActForm.ts`), and the Charter block's `actForm`, which names it
 *  (`charterRecord.ts`). */
export const PRODUCTION_NEEDS_BUILT: ReadonlySet<ProductionNeed> = new Set<ProductionNeed>([
  "email_notice_at_grant",
  "guardian_notice_before_adoption",
  "guardian_residence_scope",
  "narrowing_and_revocation",
  "act_form_published",
]);

/** How a refusal names each need a production deployment has not built. */
const PHRASE_OF_NEED: Readonly<Record<ProductionNeed, string>> = Object.freeze({
  presence_check_at_grant: "the presence check before a grant is served for signature",
  email_notice_at_grant: "the notice by email before a grant is served for signature",
  guardian_notice_before_adoption: "the Guardian's notice shown before the adoption",
  guardian_residence_scope: "the check of where the Guardian lives",
  narrowing_and_revocation: "the Guardian's narrowing and revocation of a grant",
  act_form_published: "the published form of an agent's signed act",
});

/** The two texts a deployment serves together. Paired here by name, never by equal version
 *  names. */
export interface LegalTextSet {
  readonly agreement: AgreementText;
  readonly declaration: LegalText<StatementFields>;
  /** What the agreement says of the legal body's contract, or null: nothing a start check reads. */
  readonly contractFacts: LegalBodyContractFacts | null;
  /** What a production deployment must have built before it serves this pair. */
  readonly productionNeeds: readonly ProductionNeed[];
  /** The one code version this text describes a start on, or null: any. */
  readonly onlyStartVersion: number | null;
}

/** Whether the pair `set` takes an order on a declaration made under `wordingVersion`: the version
 *  is the one of the pair's declaration. It says nothing else of the company. The order door and
 *  the company view read this rule here; the cap on a tenant's open declared companies applies it
 *  in its count (`countCustomerOpenByTenant`). */
export function declarationAccepted(set: LegalTextSet, wordingVersion: string): boolean {
  return wordingVersion === set.declaration.version;
}

/** The October agreement and the October statement: the pair a deployment serves when it names none. */
export function octoberLegalTexts(): LegalTextSet {
  return Object.freeze({
    agreement: Object.freeze({ kind: "plain", text: LEGAL_BODY_OPERATING_AGREEMENT }),
    declaration: STATEMENT_OF_AUTHORITY,
    contractFacts: null,
    productionNeeds: Object.freeze([]),
    onlyStartVersion: null,
  });
}

/**
 * Charter draft 6 with declaration draft 3: the Charter of a legal body whose code its Guardian
 * Wallet can move to a later version, and the declaration that authorises that wallet to do so.
 * Selected only by its agreement's version, at start.
 *
 * It is the Charter of the earlier contract: a deployment can name it, and with a legal-body
 * factory this build refuses it at start, as it serves the factory of the later contract. Draft 5,
 * written for legal bodies that are fixed copies, stays in the list of versions and is paired with
 * nothing.
 */
export const CHARTER_LEGAL_TEXTS: LegalTextSet = Object.freeze({
  agreement: tagged(LEGAL_BODY_CHARTER_2026_11_DRAFT_6),
  declaration: DECLARATION_OF_AUTHORITY_2026_11_DRAFT_3,
  contractFacts: "guardian_signed_upgrades_cancellable_dissolution",
  productionNeeds: Object.freeze([...PRODUCTION_NEEDS]),
  onlyStartVersion: null,
});

/**
 * Charter draft 8 with declaration draft 4: the Charter of the later contract, a legal body whose
 * Guardian Wallet can be changed and whose adoption is written on chain, and the declaration that
 * authorises that wallet for it. Selected only by its agreement's version, at start. It is the
 * Charter this build serves. It describes a legal body created and started on version 1 of its
 * code, so it is served only where new legal bodies start on that version.
 */
export const CHARTER_LEGAL_TEXTS_2026_12: LegalTextSet = Object.freeze({
  agreement: tagged(LEGAL_BODY_CHARTER_2026_12_DRAFT_8),
  declaration: DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4,
  contractFacts: "guardian_signed_changes_adoption_on_chain",
  productionNeeds: Object.freeze([...PRODUCTION_NEEDS]),
  onlyStartVersion: 1,
});

/**
 * The pairs a deployment can name, by their agreement's version, in the list's order. A later pair
 * is one more entry.
 */
const PAIR_OF_VERSION: ReadonlyMap<string, () => LegalTextSet> = new Map<
  string,
  () => LegalTextSet
>([
  ["2026-10-draft-1", octoberLegalTexts],
  ["2026-11-draft-6", () => CHARTER_LEGAL_TEXTS],
  ["2026-12-draft-8", () => CHARTER_LEGAL_TEXTS_2026_12],
]);

/** The agreement versions a deployment can name, in the list's order. */
export const SELECTABLE_AGREEMENT_VERSIONS: readonly string[] = Object.freeze([
  ...PAIR_OF_VERSION.keys(),
]);

/** The pair a deployment serves: the one whose agreement has this version; the October pair when
 *  no version is named. Throws for any other name. */
export function legalTextsOf(version: string | undefined): LegalTextSet {
  if (version === undefined) return octoberLegalTexts();
  const pair = PAIR_OF_VERSION.get(version);
  if (pair === undefined)
    throw new Error(
      `Invalid config: LEGAL_BODY_AGREEMENT_VERSION must be one of: ${SELECTABLE_AGREEMENT_VERSIONS.join(", ")}`,
    );
  return pair();
}

/** Throws unless `environment` may serve `set`: a production deployment needs every one of the
 *  pair's production needs built. */
export function assertProductionNeedsBuilt(
  set: LegalTextSet,
  environment: "sandbox" | "production",
  built: ReadonlySet<ProductionNeed>,
): void {
  if (environment !== "production") return;
  const missing = set.productionNeeds.filter((need) => !built.has(need));
  if (missing.length === 0) return;
  throw new Error(
    `Invalid config: LEGAL_BODY_AGREEMENT_VERSION ${set.agreement.text.version} cannot be served on a production deployment yet. Not built: ${missing.map((need) => PHRASE_OF_NEED[need]).join("; ")}`,
  );
}

/** Throws when `set` states facts of the legal body's contract and the deployment names no
 *  legal-body factory: there is nothing to prove them against, so the pair is not served. */
export function assertContractFactsProvable(set: LegalTextSet, factory: string | undefined): void {
  if (set.contractFacts === null || factory !== undefined) return;
  throw new Error(
    `Invalid config: LEGAL_BODY_AGREEMENT_VERSION ${set.agreement.text.version} needs LEGAL_BODY_FACTORY_ADDRESS: what this version says of the legal body's contract is proved against that factory at start`,
  );
}

/** A whole number with a comma between groups of three digits, as the start's sentences write
 *  it: `2,048`. Not `toLocaleString`, whose output depends on the machine's locale data. */
const groupDigits = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * Throws when the deployment names a legal-body factory and `set` cannot be adopted on it: that
 * factory creates a legal body only from an adoption that carries its words, of 1 to
 * `MAX_ADOPTION_STATEMENT_BYTES` bytes in UTF-8, and the words are the ones the agreement's version
 * is tagged with, which the agreement carries and the adoption doors read by its version
 * (`adoptionStatementOfVersion`). The adoption's row holds at most
 * `MAX_ADOPTION_STATEMENT_CHARACTERS` characters of them, counted as its column counts them
 * (`characterLength`). A text with none, with longer words in bytes, or with more characters than
 * the row holds, would fail every order at its adoption, so the pair is not served. With no
 * legal-body factory nothing is adopted on chain, and nothing is asked.
 */
export function assertAdoptionWordsServed(set: LegalTextSet, factory: Address | undefined): void {
  if (factory === undefined) return;
  const { agreement } = set;
  const words = agreement.kind === "charter" ? agreement.adoptionStatement : null;
  const bytes = words === null ? 0 : utf8ByteLength(words);
  const characters = words === null ? 0 : characterLength(words);
  if (
    bytes >= 1 &&
    bytes <= MAX_ADOPTION_STATEMENT_BYTES &&
    characters <= MAX_ADOPTION_STATEMENT_CHARACTERS
  )
    return;
  const refused = `boot: LEGAL_BODY_AGREEMENT_VERSION ${agreement.text.version} cannot be served with LEGAL_BODY_FACTORY_ADDRESS: this factory takes an adoption only with its words, and this text`;
  throw new Error(
    bytes === 0
      ? `${refused} has none`
      : bytes > MAX_ADOPTION_STATEMENT_BYTES
        ? `${refused} is one whose words are ${groupDigits(bytes)} bytes, over the factory's ${groupDigits(MAX_ADOPTION_STATEMENT_BYTES)}`
        : `${refused} is one whose words are ${groupDigits(characters)} characters, over the ${groupDigits(MAX_ADOPTION_STATEMENT_CHARACTERS)} an adoption's row holds`,
  );
}

/** Throws unless an order can be placed on `set`: a Charter must be written with
 *  SCHEDULE_A_WORDING, and must have words of adoption. */
export function assertSetUsable(set: LegalTextSet): void {
  const { agreement } = set;
  if (agreement.kind !== "charter") return;
  if (agreement.scheduleAWording !== SCHEDULE_A_WORDING)
    throw new Error(
      `legal texts: version "${agreement.text.version}" of the agreement has no Schedule A wording this deployment writes`,
    );
  if (agreement.adoptionStatement === null)
    throw new Error(
      `legal texts: version "${agreement.text.version}" of the agreement has no words of adoption`,
    );
}

/** Throws when `set` describes a start on one version of the legal body's code and the deployment
 *  starts new legal bodies on another (LEGAL_BODY_START_VERSION): the text would not describe the
 *  legal bodies it is served for. A pair that names no start version is not refused here. */
export function assertStartVersionAllowed(set: LegalTextSet, startVersion: number): void {
  const { onlyStartVersion } = set;
  if (onlyStartVersion === null || startVersion === onlyStartVersion) return;
  throw new Error(
    `boot: LEGAL_BODY_AGREEMENT_VERSION ${set.agreement.text.version} cannot be served with LEGAL_BODY_START_VERSION ${startVersion}: this text describes a legal body created and started on version ${onlyStartVersion} of its code, and no other start`,
  );
}
