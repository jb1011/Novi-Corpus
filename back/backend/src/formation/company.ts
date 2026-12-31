import { randomUUID } from "node:crypto";
import type { Address } from "viem";
import { type AccessDeps, assertListed } from "../access/access";
import type { Caller } from "../accounts/caller";
import {
  assertGuardianAllowed,
  assertHumanCompanyCap,
  assertRealHuman,
} from "../api/routes/worldId";
import { companyForAgentsUnavailableMessage } from "../custody";
import {
  businessPurposeRequiredMessage,
  businessPurposeTooLongMessage,
  companyIntakeFrozenMessage,
  companyNameBlankMessage,
  companyNameCharsetMessage,
  companyNameDuplicateMessage,
  companyNameEndingOnlyMessage,
  companyNameEndingRefusedMessage,
  companyNameRestrictedMessage,
  companyNameTooLongMessage,
  companyNamesRequiredMessage,
  companyUnavailableMessage,
  formationCeilingReachedMessage,
  formationPartyUnavailableMessage,
  formationQuotaExhaustedMessage,
  industryLabelRequiredMessage,
  industryLabelUnknownMessage,
  partyBodyNamesThePerson,
  partyFieldsOf,
  partyFrozenMessage,
  partyNamesRequiredMessage,
  partyUnchangedMessage,
  sqliteUtcTimestamp,
  ssnFormatMessage,
  ssnRefusedHereMessage,
  ssnUnavailableMessage,
  syntheticFormationParty,
  syntheticPiiRefusedMessage,
  syntheticPiiRequiredMessage,
  truncateTenant,
  warnIfNearLimit,
} from "../formation";
import type { FounderDeps } from "../founder/finishSignIn";
import { assertAccountsOpen, ownerToPlan, planGuardianAccount } from "../founder/guardianAccounts";
import {
  type GuardianScopeDoorDeps,
  type ResidenceDeclaration,
  assertGuardianResidenceAtDoor,
  logPartyAddress,
} from "../identity/residence";
import { type IdentityDeps, assertIdentityVerified, namesOfRecordAtDoor } from "../identity/state";
import { assertDraftsServable } from "../legalBody/draftTextRefusal";
import type { GuardianFacts } from "../legalBody/orders";
import { refusal } from "../legalBody/sentences";
import type { LegalTextSet } from "../legalBody/texts/sets";
import { opsLog } from "../observability/opsLog";
import type { TransferAuthorizationDomain } from "../payments/transferAuthorization";
import type { CompanyRepository, CompanyStatus } from "../persistence/companyRepository";
import type {
  EditablePartyFields,
  FormationPartyRepository,
} from "../persistence/formationPartyRepository";
import { parseDetail } from "../persistence/formationRepository";
import type { GuardianIdentityCheck } from "../persistence/identityRepository";
import type { FormationPartyInput } from "../policy/agentSpec";
import { ScreeningPending, assertCountryServed, assertScreeningClear } from "../screening/screen";
import { type Subject, formedNamesOf } from "../screening/subjects";
import type { ScreeningDeps } from "../screening/wiring";
import {
  formedCapReached,
  formedDoorEnvironmentOf,
  legalBodyEnvironmentOf,
  logFormedCapReached,
} from "./formedDoor";
import { partyEditAllowed } from "./freeze";
import type { CompanyIntake, CompanyNameOption, CompanyPin } from "./intake";
import {
  NAME_MAX_LENGTH,
  NAME_OPTION_COUNT,
  PURPOSE_MAX_LENGTH,
  canonicalizeIntakeText,
  companyNameOptions,
  duplicateKey,
  firstIllegalNameChar,
  hasEntityEnding,
  stripEntityEnding,
} from "./intake";
import { isKnownIndustryLabel } from "./naicsLabels";
import { feeAtomicFor, insertQuote, quoteOf } from "./payment";
import { type PiiKeyring, encryptSsn, isWellFormedSsn } from "./pii";
import { eraseSsnLogged } from "./ssnErasure";
import { findRestrictedWord } from "./wyRestrictedWords";

/**
 * `createCompany` — THE domain function every company creation goes through (design §7).
 *
 * Three doors call it: REST `POST /companies`, MCP `create_company`, and the A1 shim inside the
 * onboarding claim. One function because the SPEND CONTROLS live here: the tenant quota, the
 * platform daily ceiling, the World-ID gate on the door that spends the money, the synthetic-PII
 * refusals and the party bind. Three copies of that order is three ways for the surfaces to
 * disagree about what a company costs, and this is real money in production.
 *
 * Everything refuses BEFORE any row is minted (the `formationDoorRefusal` "cannot drift"
 * precedent), and the mint itself — the company INSERT and the party bind CAS — is one
 * transaction: a party that loses the CAS rolls the company back with it, so a person's identity
 * can never end up spent on two companies.
 *
 * ⚠ It deliberately imports the World gates from the API layer: `assertGuardianAllowed` for a
 * company for agents, `assertRealHuman` and `assertHumanCompanyCap` for the formed door. The rule
 * the design gives is "the gate is on the doors that spend the money", and the gate's
 * implementation is a request refusal (an `ApiError`). Re-implementing it here would be a second
 * personhood check, which is exactly the drift this module exists to prevent. The layering test
 * forbids `src/workflow` → `src/api`; this is `src/formation`, which is the door layer's own
 * domain module.
 */

/** What the formed door needs where a company's Guardian is an account of its own, planned for its
 *  founder (`src/founder/guardianAccounts.ts`). */
export interface CompanyAccounts {
  founder: FounderDeps;
  /** Whether this process has verified the contracts such an account is built from. */
  offered: () => boolean;
}

export interface CreateCompanyDeps {
  companies: CompanyRepository;
  parties: FormationPartyRepository;
  /**
   * The sub-saga rows. Narrow on purpose — the door needs exactly three things from them:
   *
   *  - `createRequestsSince` for the platform DAILY ceiling, which still counts `create_provider`
   *    rows because that is where the fee is actually incurred (with payment on, a company can
   *    sit in draft for days before its create fires);
   *  - `find` + `transition` so a successful edit-and-retry can RE-ARM the filing step it just
   *    unblocked, in the same transaction as the edit (§4.7 — see `updateCompanyIntake`);
   *  - `stepsOf` + `transition` for the tenant's abandon of a formed company
   *    (`abandonFormedCompany`), which reads every row and closes each one.
   */
  requests: Pick<
    import("../persistence/formationRepository").FormationRepository,
    "createRequestsSince" | "find" | "transition" | "stepsOf"
  >;
  /** What this deployment pins a company to. Never caller input. */
  pin: CompanyPin;
  /** True = this deployment files with a labeled sandbox identity and refuses real PII. */
  sandboxSyntheticPii: boolean;
  maxPerTenant: number;
  dailyCeiling: number;
  /**
   * FORMATION_MAX_TOTAL: how many formed legal-body companies the formed door takes in all, on
   * production only (`formedCapReached`). `/config.legalBodies.formedDoor` reads this field, on
   * `ApiDeps.formation.companyDeps`, so the door and the config cannot hold two figures. Absent =
   * no cap. A company for agents is never counted and never refused.
   */
  maxTotal?: number;
  /**
   * The SSN encryption keyring (§4.2). Absent on every deployment that does not collect one —
   * which is every deployment except production doola, where it is a BOOT invariant.
   *
   * Its absence is never a reason to store plaintext: the door refuses the field instead.
   */
  pii?: PiiKeyring;
  /** The company INSERT, the party bind CAS and the SSN write commit together, or not at all. */
  transaction: <T>(fn: () => T) => T;
  /**
   * Given the ops lines of a company that was made, to write once it is committed: for a caller whose
   * own transaction is around `transaction`, which may still roll the company back. It writes them
   * after its commit, or never. Absent: `transaction` is the whole of it, and they are written as
   * soon as it returns.
   */
  afterCommit?: (writeLines: () => void) => void;
  /** The World gate. Absent (or unwired) = no personhood check at the agent door, exactly as on
   *  every other door — which is why production formation has a BOOT invariant that this is
   *  constructed. The formed door refuses without it (503 `unavailable`). */
  world?: import("../api/routes/worldId").WorldIdDeps;
  /** The guardian identity record; the formed door's identity gate reads it on production. */
  identity?: import("../identity/state").IdentityDeps;
  /** `legalBodyEnvironment(cfg)`: the network's environment. Absent reads as the pin's. */
  legalBodyEnvironment?: "sandbox" | "production";
  /** The pair of texts this deployment serves: the formed door's draft gate reads its agreement,
   *  and the formed door and the party doors read its needs to know whether they ask where the
   *  Guardian lives. A company for agents never reads it. Without it the formed door throws: a
   *  wiring fault; a party door that could ask (a production door, or a test deployment with the
   *  switch) and is handed none throws too; on a test deployment without the switch it asks
   *  nothing. */
  legalTexts?: LegalTextSet;
  /**
   * Where the Guardian lives (`identity/residence.ts`): the record of declarations and the switch
   * LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX. The formed door and the party doors ask the Guardian's
   * declaration right after the identity gate where the pair's needs and the switch say so
   * (`assertGuardianResidenceAtDoor`); asked and absent, a wiring fault.
   */
  guardianScope?: GuardianScopeDoorDeps;
  /**
   * The access list (`src/access/access.ts`), the same object as `ApiDeps.access`. Where it is
   * required, the formed door and the party intake refuse an account not on it, first (step 0a,
   * `createFormationParty`). Its switch is also the formed door's last gate on production: where
   * the list is not required or not wired, a production formed door refuses with
   * `formed_door_not_offered` after every other gate, so the door is never open to everyone.
   */
  access?: AccessDeps;
  /**
   * FORMATION PAYMENTS (§6.1). Present on every deployment that can quote; `required` inside it
   * is the switch.
   *
   * It is one object rather than a scattering of knobs because the quote is written in the SAME
   * TRANSACTION as the company (below), and a half-configured payment would mean a company that
   * lands `draft` with nothing to leave it by — permanently unfileable, and counted against its
   * tenant's quota forever.
   */
  payment?: import("./payment").FormationPaymentConfig;
  /**
   * The door checks (`src/screening/wiring.ts`): the formed door's create and its edit of the
   * names gate on the Guardian's wallet and the names, and the payment reads them from here too.
   * Absent: a sandbox door checks nothing, and a production one answers 503 rather than going on.
   */
  screening?: ScreeningDeps;
  /**
   * GUARDIAN_ACCOUNTS: the formed door binds a guardian account to each company it creates, in the
   * transaction that creates it, on the database of `founder`. Absent: nothing of an account is
   * read or written. A company for agents never has one.
   */
  guardianAccounts?: CompanyAccounts;
  /** What the order door reads of the founders (`LegalBodyOrderDeps.guardianFacts`), the same here:
   *  read by the formed door where `guardianAccounts` is absent, since the setting may be off again
   *  once founders have signed up with Face ID. */
  guardianFacts: GuardianFacts;
  /** False on a deployment without the full product (no FACTORY_ADDRESS): a company for agents is
   *  refused there, since no agent can ever be attached to it. Absent reads as true. */
  fullProductAvailable?: boolean;
  now?: () => number;
}

/**
 * The intake, in the ONE shape that exists (design §5) since A3 removed the shim.
 *
 * Three validated name candidates, a purpose of the COMPANY's own — the agent's description is
 * not doola-visible — and an industry from the shipped reference list. A2 kept a second,
 * structurally distinct shape (`synthesizedName`) for the A1 shim, so that no production door
 * could fall into the derived-name path by leaving a field out; with the shim gone the derived
 * path has no callers at all, and the safest version of that rule is that the field does not
 * exist. `intake_synthesized = 1` survives only on rows the MIGRATION wrote, which is exactly
 * what it was for.
 */
export interface CompanyIntakeInput {
  partyId: string;
  /** Exactly three ranked candidates. */
  names?: string[];
  /** Required, and the company's own — never the agent's description. */
  businessPurpose?: string;
  /** One of the shipped NAICS labels. */
  industryLabel?: string;
  /**
   * The responsible party's SSN, in doola's `XXX-XX-XXXX` (§4.1).
   *
   * REST, production, and optional even there. It rides THIS request because the AAD it is
   * sealed under is `party_id || company_id`, and the company id does not exist until this
   * function mints it. MCP never passes it and sandbox deployments refuse it outright.
   */
  ssn?: string;
  /**
   * "File without one" — the §4.6a decision, and the OTHER way out of the park a TTL erasure
   * causes (`updateCompanyIntake` only).
   *
   * It is a deliberate statement rather than the absence of one, because an omitted `ssn` on a
   * PATCH already means something else (see the erase in `updateCompanyIntake`). This is the
   * caller saying: the number I gave you was destroyed by the retention clock, I am not
   * supplying another, file the SS-4 route instead.
   */
  proceedWithoutSsn?: boolean;
  /** The caller's CLAIM about the deployment, checked against it — never the stored value. */
  synthetic?: boolean;
  /**
   * What the company is FOR. `"legal_body"`: it will stand behind a legal body and never takes an
   * agent (`companyAcceptsAgents`). Absent: a company for agents of the full product. REST only:
   * MCP `create_company` declares no such field, so it always creates a company for agents.
   */
  for?: "legal_body";
}

/**
 * What a door gets back.
 *
 * `quote` is present exactly when payment is on: the company then lands `draft` and owes the fee,
 * and the caller needs the typed data to put in front of the guardian's wallet. With payment off
 * the field does not exist at all rather than being null — an optional that is always absent is
 * the shape a reader mistakes for a live capability (A3's own `/config` finding).
 *
 * `guardianAccount` is there exactly when an account was bound to the company: its address, which
 * may be another one than the page showed before.
 */
export type CreateCompanyResult =
  | { companyId: string; quote?: import("./payment").FormationQuote; guardianAccount?: Address }
  | { error: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The party-bind CAS lost, expressed as an exception because that is the only thing better-sqlite3
 * treats as a rollback.
 *
 * Private to this module and never surfaced: the caller sees `formationPartyUnavailableMessage()`,
 * the same sentence every other arm of the single-use rule returns.
 */
class PartyBindLost extends Error {}

/**
 * The total cap reached inside the mint: another create took the last place between step 4b and
 * the mint. Thrown so the transaction rolls back, before anything in it was written; private to
 * this module and converted back into the same refusal step 4b answers.
 */
class CapReached extends Error {}

/** The planned account was no longer free when the company took it: thrown so the company rolls back
 *  with it. Private to this module; the door answers `recovery_kit_required`. */
class AccountBindLost extends Error {}

/** The wallet that will own the account of the caller's next company, or the refusal: the contracts
 *  not verified, no kit kept, no wallet left. Reads only. */
export function companyAccountOwner(accounts: CompanyAccounts, caller: Caller): Address {
  assertAccountsOpen(accounts.offered());
  return ownerToPlan(accounts.founder, caller);
}

export function createCompany(
  deps: CreateCompanyDeps,
  caller: Caller,
  intake: CompanyIntakeInput,
): CreateCompanyResult {
  const now = deps.now ?? Date.now;
  // Every rule below reads the account; the checks screen, and the quote names, the caller's
  // wallet.
  const tenantId = caller.accountId;

  // 0. THE FORMED DOOR's gates, for a company that will stand behind a legal body, in this order
  //    and before anything is written. It runs under production when the doola pin OR the network
  //    is production (`formedDoorEnvironment`, the rule `/config.legalBodies.formedDoor` reads
  //    too).
  //     a. The access list, first (`assertListed`): where it is required, an account not on it is
  //        refused before World ID or anything else is read. Not required: nothing is read.
  //    a2. Where the Guardian is to be an account of its own, that one can be planned
  //        (`companyAccountOwner`): the contracts verified, the founder's kit kept, a wallet left to
  //        own it. Elsewhere, a founder whose wallet only signs in is refused, as by the order door
  //        (`createOrder` step 0a): their company is given no account later, so it could never have
  //        a Guardian, and it would be paid for and filed all the same. Of any other founder
  //        nothing is read but that.
  //     b. A REAL human, whatever the enforcement switch says: a waiver is refused on both
  //        environments, and a box with no World block answers 503 rather than filing.
  //     c. The per-human company cap, counted as the agent door counts it.
  //     d. The guardian identity record (production only: a sandbox returns at once).
  //    d2. Where the Guardian lives, where the pair's needs and the switch ask it
  //        (`assertGuardianResidenceAtDoor`: on production, and on a sandbox with the switch,
  //        while the identity gate above stays skipped there), the rows read on the network's
  //        environment.
  //     e. The agreement of the pair this deployment serves (`deps.legalTexts`) approved
  //        (production only: a sandbox serves a draft).
  //     f. On production, the list's switch, last: where the list is not required or not wired,
  //        the door is not offered (`formed_door_not_offered`), after every gate above.
  //    A company for agents keeps step 1, the agent door's own gate, unchanged. The formed door's
  //    total cap is step 4b, after the per-tenant quota. Where the full product is off
  //    (`deps.fullProductAvailable === false`), a company for agents is refused first, before
  //    step 1 and before anything is written.
  const formed = intake.for === "legal_body";
  const door = formedDoorEnvironmentOf(deps);
  let accountOwner: Address | undefined;
  if (formed) {
    assertListed(deps.access, tenantId);
    if (deps.guardianAccounts !== undefined)
      accountOwner = companyAccountOwner(deps.guardianAccounts, caller);
    else if (deps.guardianFacts.walletOnlySignsIn(caller.wallet))
      throw refusal("guardian_accounts_closed", 503);
    const verification = assertRealHuman(deps.world, tenantId, door);
    assertHumanCompanyCap(deps.world, verification);
    assertIdentityVerified(deps.identity, deps.world, tenantId, door);
    if (deps.legalTexts === undefined)
      throw new Error(
        "formation: the formed door needs the pair of legal texts this deployment serves",
      );
    assertGuardianResidenceAtDoor(deps.guardianScope, deps.legalTexts, deps.world, tenantId, {
      door,
      environment: legalBodyEnvironmentOf(deps),
    });
    assertDraftsServable(door, [deps.legalTexts.agreement.text]);
    if (door === "production" && deps.access?.required !== true)
      throw refusal("formed_door_not_offered", 403);
  } else {
    if (deps.fullProductAvailable === false) return { error: companyForAgentsUnavailableMessage() };
    // 1. PERSONHOOD, first, and on this door specifically (§6.7): `POST /companies` is where the
    //    money is spent, and an anonymous caller with a wallet must not be able to buy real
    //    Wyoming LLCs. Throws (403) rather than returning a message — it is the same refusal
    //    onboard makes, and both surfaces already render it.
    assertGuardianAllowed(deps.world, tenantId, { scope: "company" });
  }

  // 2. The synthetic-PII refusals, in BOTH directions and never as a substitution (§3, audit H7).
  //    Keyed on the DEPLOYMENT: quietly swapping in a fixture would leave the caller believing
  //    their data had been filed, and quietly accepting `synthetic` in production would file a
  //    real Wyoming LLC naming a person who does not exist.
  if (intake.synthetic === true && !deps.sandboxSyntheticPii)
    return { error: syntheticPiiRefusedMessage() };
  if (intake.synthetic !== true && deps.sandboxSyntheticPii)
    return { error: syntheticPiiRequiredMessage() };

  // 3. The party: owned, alive, and NOT already spent on a company (the single-use rule). One
  //    message for unknown / not-yours / already-bound, so the door is not an existence oracle
  //    over other tenants' party ids.
  const party = deps.parties.findOwned(tenantId, intake.partyId);
  if (!party || party.companyId) return { error: formationPartyUnavailableMessage() };
  // A real identity on a synthetic deployment (or the reverse) is the same refusal as above, one
  // layer down: the party row was minted through the same gate, so a mismatch is a bug, not a
  // request — but it would be a bug that files the wrong kind of company.
  if (party.synthetic !== deps.sandboxSyntheticPii)
    return {
      error: party.synthetic ? syntheticPiiRefusedMessage() : syntheticPiiRequiredMessage(),
    };

  // 4. The per-tenant quota, which SURVIVES payment (§6.7 — payment is a price, not a brake).
  //    It counts companies this tenant has spent or committed on (`ready`, or carrying a live
  //    payment) and never drafts: with payment on a company can sit in draft for days.
  const used = deps.companies.countChargeableByTenant(tenantId);
  if (used >= deps.maxPerTenant) {
    opsLog("formation_quota_rejected", {
      reason: "tenant-company-quota",
      tenantId: truncateTenant(tenantId),
      used,
      limit: deps.maxPerTenant,
    });
    return { error: formationQuotaExhaustedMessage(deps.maxPerTenant) };
  }

  // 4b. THE TOTAL CAP (FORMATION_MAX_TOTAL), for a legal-body company on production only: the
  //     early-access beta takes so many formed companies in all, over every tenant. A sandbox
  //     forms demo companies without number, and a company for agents is never counted or capped.
  //     Asked again inside the mint (step 8), where two people creating at once meet.
  if (formed && formedCapReached(deps.companies, deps.maxTotal, door)) {
    logFormedCapReached(deps.companies, deps.maxTotal, "count");
    throw refusal("formation_cap_reached", 409);
  }

  // 5. The platform daily ceiling, still on `create_provider` rows.
  const inWindow = deps.requests.createRequestsSince(sqliteUtcTimestamp(now() - DAY_MS));
  if (inWindow >= deps.dailyCeiling) {
    opsLog("formation_ceiling_rejected", {
      reason: "platform-formation-ceiling",
      windowCount: inWindow,
      limit: deps.dailyCeiling,
    });
    return { error: formationCeilingReachedMessage(deps.dailyCeiling) };
  }

  // 6. THE SSN GATE (§4.1), before any validation that could accept it. ONE helper, shared with
  //    the §4.7 re-capture door — see `gateSsn`. The environment here is the DEPLOYMENT's pin,
  //    because the company being gated does not exist yet.
  const ssn = intake.ssn;
  const gated = gateSsn(ssn, deps.pin.environment, deps);
  if ("error" in gated) return gated;
  const sealed = gated.sealed;

  // 7. Intake validation (§5), with the formed door's own name rule for a legal-body company.
  const validated = validateIntake(intake, { forLegalBody: formed });
  if ("error" in validated) return validated;
  const built = validated.intake;

  // 7b. THE CHECKS, for a company that will stand behind a legal body: the Guardian's wallet (the
  //     caller's, recorded under the account), the wallet that will own the company's account where
  //     it is to have one, and each candidate as it would be filed, in one gate, before anything is
  //     minted. Synchronous: the doors run this function through `withScreening`, which asks the
  //     screeners between its two passes. Nothing above writes, so a second pass repeats nothing.
  if (formed)
    assertScreeningClear(deps.screening, door, tenantId, [
      { kind: "wallet", address: caller.wallet },
      ...(accountOwner === undefined ? [] : [{ kind: "wallet" as const, address: accountOwner }]),
      ...formedNameSubjects(built.nameOptions),
    ]);

  // 8. The mint. The INSERT, the bind CAS and the SSN write are ONE transaction (§4.2):
  //    losing the CAS — another request took this party between step 3 and here — rolls all
  //    three back, and an SSN can never outlive the company row it was sealed against.
  //
  //    ⚠ AND, with payment ON, the QUOTE (§6.1). The company lands `draft` and the `quoted` row
  //    that is its only way out is written in the SAME transaction — because the alternative,
  //    inserting the quote afterwards, has a crash window in which a company exists in `draft`
  //    owing a fee nothing can ever ask for: unfileable, unpayable, and counted against its
  //    tenant's quota forever (`countChargeableByTenant` counts drafts with a live payment, and
  //    this one would have none). The live-rows unique index makes a second live quote a
  //    constraint violation rather than a race this code has to reason about.
  //
  //    With payment OFF the status is `ready` exactly as A1 wrote it and no payment row is ever
  //    touched: `hasLivePayment` keeps answering false, and every surface behaves as it does today.
  const paying = deps.payment?.required === true;
  const status: CompanyStatus = paying ? "draft" : "ready";
  let companyId: string;
  let guardianAccount: Address | undefined;
  let paymentId: string | undefined;
  try {
    companyId = deps.transaction(() => {
      // Step 4b again, first and inside: a create that passed the count above while another
      // person's create minted the last place in between is refused here, before any write, and
      // the sentinel rolls the transaction back (the `PartyBindLost` rule below).
      if (formed && formedCapReached(deps.companies, deps.maxTotal, door)) throw new CapReached();
      const id = deps.companies.create({
        tenantId,
        status,
        provider: deps.pin.provider,
        environment: deps.pin.environment,
        // From the DEPLOYMENT, never from caller input — the caller only gets to be WRONG about it.
        synthetic: deps.sandboxSyntheticPii,
        nameOptions: built.nameOptions,
        businessPurpose: built.businessPurpose,
        industryLabel: built.industryLabel,
        intakeSynthesized: built.synthesized,
        purposeKind: formed ? "legal_body" : "agent",
      });
      if (deps.guardianAccounts !== undefined && accountOwner !== undefined)
        guardianAccount = bindAccount(deps.guardianAccounts, caller, accountOwner, id, now());
      // THROWN, not returned. better-sqlite3 rolls a transaction back on an EXCEPTION and on
      // nothing else: a callback that returns `false` COMMITS, and the company row it just
      // inserted survives — orphaned, with no party, counting against the tenant's quota and
      // sitting in `listUnopened`'s reach forever. The sentinel is caught immediately below and
      // converted back into the door's one refusal message.
      if (!deps.parties.bindToCompany(intake.partyId, id, tenantId)) throw new PartyBindLost();
      // The SSN, encrypted HERE because the AAD is `party_id || company_id` and the company id
      // did not exist a line ago. A failed write is a thrown sentinel for the same reason the
      // bind is: an accepted SSN that silently did not persist would leave the caller believing
      // the fast EIN route was in play and the filer sending a body without it.
      if (sealed) {
        const bind = { partyId: intake.partyId, companyId: id };
        if (!deps.parties.storeSsn(intake.partyId, id, encryptSsn(sealed.pii, sealed.ssn, bind)))
          throw new PartyBindLost();
      }
      // The quote, last and inside: a company that is `draft` because it owes a fee, and the row
      // that says what the fee is, are one fact. Priced by the provider the row was just given,
      // and made for the caller's wallet, the one that may sign it.
      if (paying && deps.payment)
        paymentId = insertQuote(
          deps.payment,
          id,
          caller.wallet,
          now(),
          feeAtomicFor(deps.payment, deps.pin.provider),
        );
      return id;
    });
  } catch (e) {
    if (e instanceof PartyBindLost) return { error: formationPartyUnavailableMessage() };
    if (e instanceof AccountBindLost) throw refusal("recovery_kit_required", 409);
    if (e instanceof CapReached) {
      logFormedCapReached(deps.companies, deps.maxTotal, "mint");
      throw refusal("formation_cap_reached", 409);
    }
    throw e;
  }

  // Defensive rather than expected: the row was inserted in the transaction above. Reading it back
  // rather than reconstructing the quote from what we passed in is the anti-drift rule of §6.1 —
  // the quote a caller signs is built from THE ROW, always, so the settle route and this door
  // cannot disagree about what was promised.
  const payment = paymentId === undefined ? undefined : deps.payment?.payments.find(paymentId);

  const writeLines = () => {
    // The ops line carries WHETHER an SSN was taken, never the value and never a fragment of it —
    // "did this filing take the fast EIN route?" is an operational question, and the answer is a
    // boolean. (test/formation/ssnNeverLogged.test.ts asserts the whole create path.)
    opsLog("company_created", {
      companyId,
      tenantId: truncateTenant(tenantId),
      environment: deps.pin.environment,
      synthetic: deps.sandboxSyntheticPii,
      intakeSynthesized: built.synthesized,
      ssnCaptured: ssn !== undefined,
    });
    // The door gate's own rule, at company scope — the SAME function, so "near" cannot mean two
    // different things on two doors that spend the same money.
    //
    // BOTH limits, because they warn different people about different things: the quota is one
    // tenant approaching their own ceiling, and the DAILY CEILING is the PLATFORM approaching a
    // limit that will then refuse every tenant at once. The second was written by the door gate
    // A3 deleted and was not carried over with the first, so the only remaining signal for it was
    // `formation_ceiling_rejected` — which fires when the platform has already stopped forming
    // companies, i.e. after the outage rather than before it.
    warnIfNearLimit("formation_quota_warning", used + 1, deps.maxPerTenant, {
      tenantId: truncateTenant(tenantId),
    });
    // No tenant in the fields: this limit is not about one, and naming the tenant that happened to
    // trip it would read as blame for a platform-wide condition.
    warnIfNearLimit("formation_ceiling_warning", inWindow + 1, deps.dailyCeiling, {});
    // The amount and the payer, never the nonce: a nonce is not a secret, but an ops line is
    // read by people reconciling a Ledger statement, and the two numbers that matter there are
    // how much and for which company.
    if (payment)
      opsLog("formation_payment_quoted", {
        companyId,
        paymentId,
        product: payment.product,
        amountUsdc: payment.amountUsdc.toString(),
        validBefore: payment.validBefore,
      });
  };
  if (deps.afterCommit) deps.afterCommit(writeLines);
  else writeLines();

  const made = { companyId, ...(guardianAccount === undefined ? {} : { guardianAccount }) };
  if (payment === undefined) return made;
  return {
    ...made,
    // Non-null by the boot invariant: a deployment that charges reads the token's domain at
    // boot or does not start (§6.1).
    quote: quoteOf(payment, deps.payment?.domain as TransferAuthorizationDomain),
  };
}

/**
 * Gives the company just created the founder's planned guardian account, in the caller's
 * transaction, and answers its address. The plan is made again here, since it reads whether its
 * owner is still one the caller can have; `checked` is the wallet the door's checks passed, so with
 * another one the company rolls back and that wallet is asked about first.
 */
function bindAccount(
  { founder }: CompanyAccounts,
  caller: Caller,
  checked: Address,
  companyId: string,
  nowMs: number,
): Address {
  const { guardianAccountId, owner, address } = planGuardianAccount(founder, caller, nowMs);
  if (owner.toLowerCase() !== checked.toLowerCase())
    throw new ScreeningPending([{ kind: "wallet", address: owner }]);
  if (!founder.guardianAccounts.bind(guardianAccountId, companyId, nowMs))
    throw new AccountBindLost();
  return address;
}

/** Each candidate as it would be filed (`formedNamesOf`), as a subject of the door's checks. */
function formedNameSubjects(options: readonly CompanyNameOption[]): Subject[] {
  return formedNamesOf(options).map((name) => ({ kind: "company_name", name }));
}

/**
 * EDIT-AND-RETRY (design 2026-08-26 §4.7) — re-open a frozen intake, with a fresh SSN capture.
 *
 * The rule is one sentence: intake is FROZEN once the first create has been sent, and re-openable
 * only in the case where the provider REJECTED it. That is not a UX preference, it is the
 * idempotency contract: a `rejected` create is the one failure that releases doola's key (and the
 * only one that burns our attempt — C1), so it is the only one after which a NEW body may be sent
 * at all. Everything else parks with the SAME key, and a changed body under a live key is a 409.
 *
 * The predicate itself lives in `companies.updateIntake`'s WHERE clause, NOT here: three surfaces
 * can reach a company, and a route-level check is a check one more door can forget. This function
 * owns what a repository cannot — ownership, validation, and the SSN re-capture — and reads the
 * repository's answer for the freeze.
 *
 * The whole thing is ONE transaction: a re-opened intake with the old SSN still attached, or a
 * new SSN attached to un-rewritten names, are both worse than either half failing.
 *
 * ⚠ THE STORED SSN IS ERASED UNCONDITIONALLY on a successful re-open, and that is a decision, not
 * a side effect. A `rejected` filing is often rejected BECAUSE of the number — a typo, an ITIN
 * where doola wanted an SSN, a person who turns out not to be a US taxpayer — and "correct it by
 * leaving it out" is the most natural thing a caller can do. If the old value survived an
 * omission, that gesture would silently re-send the very number doola refused. So the retried
 * body carries an SSN only if THIS request supplied one.
 */
export function updateCompanyIntake(
  deps: CreateCompanyDeps,
  tenantId: string,
  companyId: string,
  intake: Omit<CompanyIntakeInput, "partyId">,
): { companyId: string } | { error: string } {
  // Ownership first, and the same not-an-oracle rule the rest of the door follows: an unknown id
  // and somebody else's id get one answer.
  const company = deps.companies.findOwned(tenantId, companyId);
  if (!company) return { error: companyUnavailableMessage() };

  const party = deps.parties.findByCompanyId(companyId);
  if (!party) return { error: formationPartyUnavailableMessage() };

  // The SSN gate — the SAME function the create runs, so the two doors refuse the same things in
  // the same words. The environment is the COMPANY's pin rather than the deployment's: the pin is
  // stamped at claim and immutable after (audit M5), it is what actually routes the filing, and a
  // company pinned to sandbox on a box that has since been re-pointed at production must still
  // refuse the field.
  const ssn = intake.ssn;
  const gated = gateSsn(ssn, company.environment, deps);
  if ("error" in gated) return gated;
  const sealed = gated.sealed;

  // The rules the company was created under: a legal-body company keeps the formed door's.
  const validated = validateIntake(intake, { forLegalBody: company.purposeKind === "legal_body" });
  if ("error" in validated) return validated;
  const built = validated.intake;
  // A re-opened intake is typed by a human, so the synthesized path has no business here: it
  // would silently discard the three candidates the caller just supplied.
  if (built.synthesized) return { error: companyNamesRequiredMessage() };
  // THE CHECKS on the new names of a legal-body company, as the create runs them, before the
  // write: a name that is held or unchecked is never written. The doors run this through
  // `withScreening` too.
  if (company.purposeKind === "legal_body")
    assertScreeningClear(
      deps.screening,
      formedDoorEnvironmentOf(deps),
      tenantId,
      formedNameSubjects(built.nameOptions),
    );

  let frozen = false;
  try {
    deps.transaction(() => {
      if (!deps.companies.updateIntake(companyId, built)) {
        frozen = true;
        return;
      }
      // Erase FIRST and ALWAYS — see the ⚠ above. `storeSsn` is write-once while a ciphertext
      // exists, so this is also what makes room for a replacement, and it clears `ssn_deleted_at`
      // so the row never holds a live ciphertext under a deletion stamp.
      eraseSsnLogged(deps.parties, companyId, "intake_reopened", company.environment);
      if (sealed) {
        const bind = { partyId: party.partyId, companyId };
        if (
          !deps.parties.storeSsn(party.partyId, companyId, encryptSsn(sealed.pii, sealed.ssn, bind))
        )
          throw new PartyBindLost();
      } else if (intake.proceedWithoutSsn === true) {
        // §4.6a's second exit: the clock took their number and they have decided to file without
        // one. Recorded as a FACT on the row, which is what lets the parked filing resume.
        deps.parties.proceedWithoutSsn(companyId);
      }
      // …and RE-ARM the filing step this edit exists to unblock, in the same transaction as the
      // edit. A `rejected` create parks for a human precisely so it is never retried with the body
      // doola already refused; the successful PATCH is the evidence that the body has changed, and
      // therefore the only thing that may put the row back in the sweeper's reach.
      //
      // THIS flag and no other: a rejected `createCustomer` parks under `awaitingPartyEdit`, and
      // none of the four fields this door rewrites is one `createCustomer` reads.
      rearmAfterEdit(deps, companyId, "awaitingIntakeEdit");
    });
  } catch (e) {
    // SYMMETRY with the create, which has caught this since A2's first commit. The sentinel is
    // thrown rather than returned because better-sqlite3 rolls back on an EXCEPTION and on
    // nothing else — and an uncaught one leaves the door answering 500 to a race the create door
    // answers with a sentence. It is not reachable through the normal path (the party was read
    // and the freeze checked moments earlier), which is exactly why it must not be the one arm
    // that behaves differently.
    if (e instanceof PartyBindLost) return { error: formationPartyUnavailableMessage() };
    throw e;
  }
  if (frozen) return { error: companyIntakeFrozenMessage() };

  opsLog("company_intake_updated", {
    companyId,
    tenantId: truncateTenant(tenantId),
    environment: company.environment,
    ssnCaptured: ssn !== undefined,
    proceedWithoutSsn: intake.proceedWithoutSsn === true,
  });
  return { companyId };
}

// ── THE PARTY DOORS: the intake and the edit of the responsible person (design §3/§5/§7) ────

/**
 * What the intake reads: the party store, the synthetic rule, the access list, and the formed
 * door's environment and its two gates. The composition root's `companyDeps` is one, so both doors
 * pass it as it is.
 */
export type FormationPartyIntakeDeps = Pick<
  CreateCompanyDeps,
  | "parties"
  | "sandboxSyntheticPii"
  | "world"
  | "identity"
  | "pin"
  | "legalBodyEnvironment"
  | "legalTexts"
  | "guardianScope"
  | "access"
  | "now"
>;

/** Either the handle, or the single-sourced refusal both surfaces render. */
export type FormationPartyIntakeResult = { partyId: string } | { error: string };

/**
 * THE PARTY DOORS' GATES. On a production door: a real human (strict World: a waiver is refused,
 * an unwired World is 503), then the guardian's identity record (`assertIdentityVerified`). Then,
 * on either door, where the Guardian lives, where the pair's needs and the switch ask it
 * (`assertGuardianResidenceAtDoor`): on a sandbox with LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX it is
 * asked while the identity gate stays skipped. A party door that could ask and is handed no pair
 * throws, a wiring fault, as the formed door does; on a test deployment without the switch it asks
 * nothing. Returns, as `ofRecord`, the record and the identity deps it was read with, so the intake
 * can write its names (on a sandbox door undefined, the identity record never read); and, as
 * `declaration`, the Guardian's current declaration where the door asked where they live (else
 * undefined), so both doors read the address they write against it (`logPartyAddress`). Each gate
 * throws its own `ApiError`, which both surfaces answer as it is.
 */
function partyDoorGates(
  deps: Pick<
    CreateCompanyDeps,
    "world" | "identity" | "pin" | "legalBodyEnvironment" | "legalTexts" | "guardianScope"
  >,
  tenantId: string,
): {
  ofRecord: { identity: IdentityDeps; record: GuardianIdentityCheck } | undefined;
  declaration: ResidenceDeclaration | undefined;
} {
  const door = formedDoorEnvironmentOf(deps);
  let ofRecord: { identity: IdentityDeps; record: GuardianIdentityCheck } | undefined;
  if (door === "production") {
    assertRealHuman(deps.world, tenantId, door);
    const record = assertIdentityVerified(deps.identity, deps.world, tenantId, door);
    // `assertIdentityVerified` answers 503 without the identity deps and returns the record on
    // production; this states it for the compiler, and refuses rather than writes if it ever fails.
    if (deps.identity === undefined || record === undefined)
      throw new Error("the identity gate passed without a record");
    ofRecord = { identity: deps.identity, record };
  }
  // A door that could ask (production, or a test deployment with the switch) and holds no pair
  // cannot know whether it asks: a wiring fault, as at the formed door, never a silent pass.
  if (deps.legalTexts === undefined) {
    if (door === "production" || deps.guardianScope?.onSandbox === true)
      throw new Error(
        "formation: the party doors need the pair of legal texts this deployment serves",
      );
    return { ofRecord, declaration: undefined };
  }
  const declaration = assertGuardianResidenceAtDoor(
    deps.guardianScope,
    deps.legalTexts,
    deps.world,
    tenantId,
    { door, environment: legalBodyEnvironmentOf(deps) },
  );
  return { ofRecord, declaration };
}

/**
 * Whether a party door must refuse this body because it names the person: on a production door, a
 * `legalFirstName` or a `legalLastName` key, whatever its value (`partyBodyNamesThePerson`). Asked
 * of the body as the caller sent it, before anything else, by both party doors on both surfaces,
 * so REST and MCP refuse it at the same point; the MCP tools answer it with the table's sentence.
 */
export function typedPartyNamesRefused(
  deps: Pick<CreateCompanyDeps, "pin" | "legalBodyEnvironment">,
  body: unknown,
): boolean {
  return formedDoorEnvironmentOf(deps) === "production" && partyBodyNamesThePerson(body);
}

/** `typedPartyNamesRefused`, as the REST doors answer it: 400 `party_name_is_written_by_novi`. */
export function refuseTypedPartyNames(
  deps: Pick<CreateCompanyDeps, "pin" | "legalBodyEnvironment">,
  body: unknown,
): void {
  if (typedPartyNamesRefused(deps, body)) throw refusal("party_name_is_written_by_novi", 400);
}

/**
 * Create a formation party from a validated body, or from the sandbox shortcut.
 *
 * Shared by `POST /formation-party` and the `create_formation_party` MCP tool so the two intake
 * surfaces cannot accept different things — the same reason the door gate is one function.
 *
 * ON EVERY DOOR, first: where the access list is required, an account not on it is refused
 * (`assertListed`), before anything is read or written. Not required: nothing is read.
 *
 * ON A PRODUCTION DOOR (`formedDoorEnvironment`: doola's pin or the network production), before
 * anything is read of the body: the strict World gate, then the identity record, then where the
 * Guardian lives where the pair asks it (`partyDoorGates`).
 * The NAMES are then the record's (`namesOfRecordAtDoor`; a record whose names cannot be read is
 * 503 `identity_unavailable`), never typed: a body that carries `legalFirstName` or
 * `legalLastName`, whatever its value, is refused 400 `party_name_is_written_by_novi`. The two
 * doors refuse such a body before calling here too, so both surfaces answer it first; this check
 * holds for any other caller. The mainnet box runs the legal-body product only (decided 9
 * November), so every production party is a legal-body party and the rule is unconditional there.
 * An address in a country this deployment does not serve is refused 403 `country_not_served`
 * (`assertCountryServed`), before the party is written.
 * `marketingConsent: true` stores `marketing_consent_at` (now); false or absent stores null.
 * Nothing is sent or queued for it: the email outbox that adds the address to the campaign
 * contacts is not on this branch.
 *
 * ON A SANDBOX DOOR, as before: no World gate (the full product's pilots use this door with
 * waivers), the record never read, the names typed (both required on a box that takes test
 * bodies), no consent stored. With LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX and a pair that asks it,
 * where the Guardian lives is asked first, as on production.
 *
 * ONCE THE PARTY IS WRITTEN, on either door where the gates asked where the Guardian lives, the
 * address typed is read against the declaration (`logPartyAddress`): one line, ids only, when it
 * is in another place than the declared one or in a place not served. The address stays as typed,
 * the answer is the same, and the sandbox shortcut's test fixture is never read.
 *
 * The synthetic rule is a REFUSAL in both directions, never a substitution (§3, audit H7):
 *  - on a sandbox deployment, real names and addresses are refused outright and never reach
 *    doola's development environment. Quietly swapping in a fixture would leave the caller
 *    believing their data had been filed, and would still have accepted (and stored) it;
 *  - on a production deployment, the synthetic shortcut is refused because it would file a real
 *    Wyoming LLC naming a person who does not exist.
 */
export function createFormationParty(
  deps: FormationPartyIntakeDeps,
  tenantId: string,
  body: { synthetic?: unknown; parsed?: FormationPartyInput },
): FormationPartyIntakeResult {
  // The gates first, before the body is read: the access list, then, on production, the guardian
  // checks, since a production intake is a legal identity and only a verified guardian may give one.
  assertListed(deps.access, tenantId);
  const { ofRecord, declaration } = partyDoorGates(deps, tenantId);
  if (body.synthetic === true) {
    if (!deps.sandboxSyntheticPii) return { error: syntheticPiiRefusedMessage() };
    // The id is minted HERE rather than by the repository because the fixture's email embeds it
    // (`sandbox+<partyId>@novicorpus.com`) — which is what keeps each sandbox filing
    // distinguishable in doola's portal, and unmistakably ours. A test fixture's address is ours,
    // so it is never read against where the Guardian lives.
    const partyId = randomUUID();
    deps.parties.create({
      tenantId,
      ...syntheticFormationParty(partyId),
      synthetic: true,
      partyId,
    });
    return { partyId };
  }
  if (deps.sandboxSyntheticPii) return { error: syntheticPiiRequiredMessage() };
  const parsed = body.parsed;
  if (!parsed) return { error: "a formation party body is required" };

  // The SAME mapping the edit doors use — see `partyFieldsOf`. `synthetic` is the deployment's,
  // never the caller's, which is why it is added here rather than being part of the shape.
  const fields = partyFieldsOf(parsed);
  let partyId: string;
  if (ofRecord !== undefined) {
    if (partyBodyNamesThePerson(parsed)) throw refusal("party_name_is_written_by_novi", 400);
    // The country rule, before the party is written: an address in a country this deployment
    // does not serve is refused (403 `country_not_served`).
    assertCountryServed(ofRecord.identity.blockedCountries, parsed.address.country);
    const names = namesOfRecordAtDoor(ofRecord.identity, ofRecord.record);
    partyId = deps.parties.create({
      tenantId,
      legalFirstName: names.first,
      legalLastName: names.last,
      ...fields,
      synthetic: false,
      marketingConsentAt: parsed.marketingConsent === true ? (deps.now ?? Date.now)() : null,
    });
  } else {
    if (parsed.legalFirstName === undefined || parsed.legalLastName === undefined)
      return { error: partyNamesRequiredMessage() };
    partyId = deps.parties.create({
      tenantId,
      legalFirstName: parsed.legalFirstName,
      legalLastName: parsed.legalLastName,
      ...fields,
      synthetic: false,
      // A sandbox stores no consent: nobody there is a contact of ours.
      marketingConsentAt: null,
    });
  }
  // The party is written: its address is read against where the Guardian lives, where the gates
  // asked it, and one line written when it is not the declared place. Ids only; the answer is
  // the same.
  logPartyAddress(declaration, tenantId, {
    partyId,
    synthetic: false,
    country: fields.country,
    region: fields.region,
  });
  return { partyId };
}

/**
 * THE PARTY-EDIT DOOR (design §7, A3) — correct the responsible person doola refused, ADDRESSED
 * BY COMPANY.
 *
 * A2 left a company that doola rejected on its PARTY parked with no exit at all: the flag was
 * written, `rearmAfterPartyEdit` was exported, and the note on both operator surfaces said
 * "correcting a party is not yet self-service". This is that door.
 *
 * It lives beside `updateCompanyIntake` because it is the same shape and the same three
 * obligations — ownership, validation, and a RE-ARM in the transaction that made the edit — and
 * because the two are the only writes in the system that reopen a parked filing. What differs is
 * WHICH flag it clears, and that is the whole of A2's finding 5b: `PATCH /companies/:id` rewrites
 * names, purpose, industry and the SSN, none of which is what a rejected `createCustomer`
 * objected to. Each door clears its own, and neither touches the other's.
 *
 * ⚠ THE ADDRESS IS THE COMPANY, and that is a security property rather than a convenience. The
 * first version took a `partyId`, which made the door capable of touching ANY party the tenant
 * owns — including the one bound to a DIFFERENT company, mid-filing — with only a
 * `partyEditAllowed` check standing between a mistyped handle and an identity swap on the wrong
 * Wyoming LLC. It also forced the UI to ask a human to paste a uuid that no surface serves, which
 * is a field people get wrong. Addressed by company, the party is RESOLVED (`findByCompanyId`, a
 * UNIQUE column), so touching another company's party is not a rule this function enforces — it
 * is a sentence that cannot be expressed.
 *
 * The cost, stated: an UNBOUND party — created by `POST /formation-party` and never spent on a
 * company — has no edit door. It also has no filing, no park and nothing to correct, and the C7
 * sweep erases it after seven days; the caller's move is to register a new identity.
 *
 * ⚠ NO `ssn`, structurally. The party's SSN is written by `POST /companies` (which mints the AAD
 * the ciphertext is sealed under) and re-captured by `PATCH /companies/:companyId`. There is no
 * field for one here, on either surface, so an SSN cannot arrive at a door that would then have
 * to decide what to do with it.
 *
 * ⚠ It DOES carry the synthetic-PII gate, in both directions, because it is a PII INTAKE and was
 * the one that did not run it. `createFormationParty` refuses real personal data on a
 * `sandboxSyntheticPii` deployment and refuses the synthetic shortcut on a production one, and
 * `createCompany` re-asserts the same rule against the party ROW. This door rewrote the ten
 * identity columns with neither check: on a sandbox box a real name, email, phone and home
 * address could be written over a labeled fixture and then filed to doola's DEVELOPMENT
 * environment as the responsible person — the precise harm the sandbox refusal exists to prevent.
 *
 * ⚠ ON A PRODUCTION DOOR it runs the intake's gates, the strict World gate, the identity record
 * and where the Guardian lives, right after the ownership check (`partyDoorGates`); on a sandbox,
 * where the switch asks it, only the last. The NAMES are never edited here: `fields` cannot carry
 * them, by type, and the two doors refuse a body that does, with
 * `party_name_is_written_by_novi` on production. The repository's UPDATE does not name them.
 * An address in a country this deployment does not serve is refused there too, 403
 * `country_not_served`, before anything is written. Once the party is rewritten, its address is
 * read against where the Guardian lives as the intake reads it (`logPartyAddress`).
 */
export function updateCompanyParty(
  deps: Pick<
    CreateCompanyDeps,
    | "companies"
    | "parties"
    | "requests"
    | "transaction"
    | "sandboxSyntheticPii"
    | "world"
    | "identity"
    | "pin"
    | "legalBodyEnvironment"
    | "legalTexts"
    | "guardianScope"
  >,
  tenantId: string,
  companyId: string,
  fields: EditablePartyFields,
): { partyId: string } | { error: string } {
  // The DEPLOYMENT's half of the gate, first and without a lookup — `createCompany`'s order, and
  // the same words. This door has no synthetic shortcut (the labeled fixture is ours to generate,
  // never a caller's to re-type), so every body reaching it is real personal data and a sandbox
  // deployment refuses all of them.
  if (deps.sandboxSyntheticPii) return { error: syntheticPiiRequiredMessage() };

  // Ownership of the COMPANY, exactly as `updateCompanyIntake` checks it, and with the same
  // not-an-oracle rule: an unknown id and somebody else's get ONE answer.
  const company = deps.companies.findOwned(tenantId, companyId);
  if (!company) return { error: companyUnavailableMessage() };
  // The intake's gates, on a production door: the person behind this edit is the verified guardian,
  // who lives where the beta is offered. Then the intake's country rule on the address the edit
  // would write.
  const { ofRecord, declaration } = partyDoorGates(deps, tenantId);
  if (ofRecord) assertCountryServed(ofRecord.identity.blockedCountries, fields.country);
  // The party is RESOLVED from the company, never named by the caller — `company_id` is UNIQUE on
  // `formation_parties`, so this is the one identity that filing was opened with.
  const party = deps.parties.findByCompanyId(companyId);
  if (!party) return { error: formationPartyUnavailableMessage() };
  // …and the ROW's half of the synthetic gate. A synthetic party on a production box is a bug
  // rather than a request — the row was minted through the same gate — but it is the bug that
  // would put a real person's identity onto a filing labeled synthetic on every surface.
  if (party.synthetic) return { error: syntheticPiiRefusedMessage() };

  // The TypeScript twin of the predicate the UPDATE itself carries (`PARTY_EDIT_ALLOWED_SQL`).
  // Asked here so the caller gets the ACTIONABLE refusal rather than a bare "nothing moved"; the
  // statement's own copy is what holds for any caller that reaches `parties.update` another way.
  const step = deps.requests.find(companyId, "create_provider");
  if (!partyEditAllowed(step)) return { error: partyFrozenMessage() };

  let moved = false;
  let unchanged = false;
  deps.transaction(() => {
    // RE-READ inside the transaction and compare, because SQLite's `changes` counts rows MATCHED
    // rather than rows whose values differ: an UPDATE setting every column to the value it already
    // held reports 1, and the re-arm below would then hand a parked filing a retry of the exact
    // body doola refused. The comparison is over the eight editable columns and nothing else.
    const current = deps.parties.findByCompanyId(companyId);
    if (!current) return;
    if (samePartyFields(current, fields)) {
      unchanged = true;
      return;
    }
    moved = deps.parties.update(party.partyId, tenantId, companyId, fields);
    if (!moved) return;
    // …and RE-ARM the filing step this edit exists to unblock, in the SAME transaction as the
    // edit — `updateCompanyIntake`'s rule with the other flag. The edit IS the evidence that the
    // next body will be different, and it is the only thing that may put the row back in the
    // sweeper's reach. A no-op for a row that is not parked.
    rearmAfterPartyEdit(deps, companyId);
  });
  // …and the caller is TOLD, rather than given a success that will change nothing: from a form's
  // side "saved" and "saved, and nothing will happen" look identical, and the second is the one
  // that leaves somebody waiting on a filing that has already given up.
  if (unchanged) return { error: partyUnchangedMessage() };
  // The row vanished between the read and the write (an erasure sweep), or the freeze in the
  // statement's own WHERE clause caught a race the read above did not. Same sentence as above.
  if (!moved) return { error: formationPartyUnavailableMessage() };

  // The ONLY trail this leaves, exactly as the create's: which tenant edited which handle. No
  // name, no address, no email — and no diff, which would be the whole identity in a log line.
  opsLog("formation_party_updated", {
    tenantId: truncateTenant(tenantId),
    partyId: party.partyId,
    companyId,
  });
  // The party is rewritten: the address it now holds is read against where the Guardian lives,
  // as the intake reads it (`logPartyAddress`). Ids only; the answer is the same.
  logPartyAddress(declaration, tenantId, {
    partyId: party.partyId,
    synthetic: party.synthetic,
    country: fields.country,
    region: fields.region,
  });
  return { partyId: party.partyId };
}

/**
 * IS THIS EDIT A NO-OP? — the eight editable columns, compared field for field.
 *
 * Its own function rather than an inline `every`, because the LIST is the thing that has to stay
 * right: `EditablePartyFields` is a positive list somebody wrote down, and a comparison that
 * missed one of its keys would report "unchanged" for an edit that changed exactly that field —
 * refusing a correction the caller had actually made. `Object.keys(fields)` reads the list off
 * the value being written, so the two cannot disagree.
 */
function samePartyFields(current: EditablePartyFields, submitted: EditablePartyFields): boolean {
  return (Object.keys(submitted) as (keyof EditablePartyFields)[]).every(
    (key) => current[key] === submitted[key],
  );
}

/**
 * THE SSN GATE (§4.1), as ONE function for the two doors that can carry one.
 *
 * Three refusals in a fixed order, and every one of them is a REFUSAL rather than a quiet drop:
 *
 *  1. a sandbox or synthetic deployment refuses the FIELD. Quietly dropping it leaves a caller
 *     believing they supplied one; quietly accepting it puts a real person's Social Security
 *     Number in a partner's DEVELOPMENT environment;
 *  2. a malformed value is a specific 400, not a blob nobody can inspect and a `rejected` filing
 *     on a real fee;
 *  3. no keyring is a refusal, not a plaintext write. Unreachable on a correctly-booted
 *     production box — `FORMATION_PII_KEY` is a boot invariant (§4.2) — which is exactly why it
 *     must be here: the failure mode it guards is a misconfiguration.
 *
 * It had two copies, and they had already drifted on the one input that is genuinely different
 * between the doors: WHICH environment is authoritative. That argument is therefore the caller's,
 * and each call site states its reasoning.
 *
 * The success value is a PAIR, narrowed here, so no caller can reach an SSN without the key that
 * seals it — a non-null assertion at the write would be the same claim, unchecked.
 */
function gateSsn(
  ssn: string | undefined,
  environment: string,
  deps: Pick<CreateCompanyDeps, "sandboxSyntheticPii" | "pii">,
): { sealed?: { ssn: string; pii: PiiKeyring } } | { error: string } {
  if (ssn === undefined) return {};
  if (deps.sandboxSyntheticPii || environment !== "production")
    return { error: ssnRefusedHereMessage() };
  if (!isWellFormedSsn(ssn)) return { error: ssnFormatMessage() };
  if (!deps.pii) return { error: ssnUnavailableMessage() };
  return { sealed: { ssn, pii: deps.pii } };
}

/**
 * Put a create step that is PARKED AWAITING AN EDIT back in the sweeper's reach (§4.7).
 *
 * A `rejected` create marks itself parked and the sweeper skips it: re-sending a body doola has
 * already looked at and refused cannot succeed, and the eight backoff retries it used to burn
 * ended in `abandonFormation` — which erases the responsible party's data overnight and forecloses
 * the edit-and-retry the design offers.
 *
 * Clearing the flag is therefore not bookkeeping, it is the whole point of the door: the edit IS
 * the evidence that the next body will be different. It is a CAS from `failed` onto itself, so a
 * row another driver has since moved is left alone, and the error text is preserved — the operator
 * trail should still say what doola refused.
 *
 * ⚠ THE FLAG IS AN ARGUMENT, and each door clears ITS OWN. `create_provider` sends two bodies —
 * the responsible party to `createCustomer`, then the intake to `createCompany` — and either can
 * be the one doola refused. `PATCH /companies/:companyId` changes names, purpose, industry and
 * the SSN; NONE of those is what a rejected `createCustomer` objected to. A door that cleared
 * both flags would re-arm a retry of a customer body that had not changed at all, which is the
 * exact loop this park exists to stop.
 */
function rearmAfterEdit(
  deps: Pick<CreateCompanyDeps, "requests">,
  companyId: string,
  flag: "awaitingIntakeEdit" | "awaitingPartyEdit",
): void {
  const row = deps.requests.find(companyId, "create_provider");
  if (!row || row.state !== "failed") return;
  const detail = parseDetail<Record<string, unknown>>(row.detail);
  if (detail[flag] !== true) return;
  // The refused field paths come off WITH the flag: they describe the park this edit ends, and
  // left behind they would point the next reader at a refusal that is no longer in place. The
  // error column keeps naming them, which is the operator's trail.
  const { [flag]: _cleared, refusedFields: _refused, ...rest } = detail;
  deps.requests.transition(companyId, "create_provider", "failed", "failed", {
    detail: JSON.stringify(rest),
    error: row.error ?? null,
    // Nothing about the WORLD moved — a flag came off a row. Moving `facts_updated_at` here
    // would re-derive and re-hash the manifest of every agent attached to this company.
    touchFacts: false,
  });
}

/**
 * The PARTY half of the same hook (review 5b).
 *
 * A `createCustomer` rejection parks under `awaitingPartyEdit`, and its exit is
 * `updateCompanyParty` — `PATCH /companies/:companyId/party` and MCP `update_company_party`.
 *
 * This lives here, beside the intake's, so that the party-edit door is one call rather than a
 * second opinion about the CAS, the preserved error text and the `touchFacts: false` — every one
 * of which is a decision the intake door had to get right and would otherwise be re-derived. It
 * is called inside the transaction that actually rewrote the party, exactly as
 * `updateCompanyIntake` calls the intake one: the edit is the evidence.
 */
export function rearmAfterPartyEdit(
  deps: Pick<CreateCompanyDeps, "requests">,
  companyId: string,
): void {
  rearmAfterEdit(deps, companyId, "awaitingPartyEdit");
}

/**
 * The intake validator (§5) — ONE function, used by the create and by the §4.7 re-capture.
 *
 * Exported because edit-and-retry writes the same three fields under the same rules, and two
 * validators is how a company ends up holding a name the create door would have refused. It is
 * pure: it canonicalizes and judges, and it touches no repository.
 *
 * Order matters and is deliberate: the SHAPE first (three candidates, present), then each
 * candidate in position order, then the cross-candidate rule (duplicates), then purpose, then
 * industry. A caller fixing a form gets the first thing wrong with it, in the order they typed.
 *
 * `forLegalBody`: the company is (or will be) one for a legal body, formed at the formed door.
 * There a candidate typed with its entity ending is refused, right after the blank check: the
 * filing adds the one ending itself. The agent door keeps stripping a single LLC ending.
 */
export function validateIntake(
  intake: Pick<CompanyIntakeInput, "names" | "businessPurpose" | "industryLabel">,
  opts: { forLegalBody: boolean },
): { intake: CompanyIntake } | { error: string } {
  const raw = intake.names;
  if (!Array.isArray(raw) || raw.length !== NAME_OPTION_COUNT)
    return { error: companyNamesRequiredMessage() };

  const names: string[] = [];
  const seen = new Map<string, number>();
  for (const [i, candidate] of raw.entries()) {
    const position = i + 1;
    if (typeof candidate !== "string") return { error: companyNameBlankMessage(position) };
    const name = canonicalizeIntakeText(candidate);
    if (!name) return { error: companyNameBlankMessage(position) };
    if (opts.forLegalBody && hasEntityEnding(name))
      return { error: companyNameEndingRefusedMessage(position) };
    if (name.length > NAME_MAX_LENGTH)
      return { error: companyNameTooLongMessage(position, NAME_MAX_LENGTH) };
    const illegal = firstIllegalNameChar(name);
    if (illegal) return { error: companyNameCharsetMessage(position, illegal) };
    // The ending is a separate field on the wire; a name that is nothing else has no name in it.
    if (!stripEntityEnding(name)) return { error: companyNameEndingOnlyMessage(position) };
    const restricted = findRestrictedWord(name);
    if (restricted) return { error: companyNameRestrictedMessage(position, restricted) };
    // Compared in the form Wyoming would compare them: three candidates that are really one
    // leave the filing with no fallback when the first is taken.
    const key = duplicateKey(name);
    if (seen.has(key)) return { error: companyNameDuplicateMessage(position) };
    seen.set(key, position);
    names.push(name);
  }

  const businessPurpose = canonicalizeIntakeText(intake.businessPurpose ?? "");
  if (!businessPurpose) return { error: businessPurposeRequiredMessage() };
  if (businessPurpose.length > PURPOSE_MAX_LENGTH)
    return { error: businessPurposeTooLongMessage(PURPOSE_MAX_LENGTH) };

  const industryLabel = canonicalizeIntakeText(intake.industryLabel ?? "");
  if (!industryLabel) return { error: industryLabelRequiredMessage() };
  // An unlisted label reaches doola and comes back rejected on a real fee.
  if (!isKnownIndustryLabel(industryLabel))
    return { error: industryLabelUnknownMessage(industryLabel) };

  return {
    intake: {
      // ONE producer of the stored shape, exactly as A1 left it: positions 1-3, the ending split
      // off, and the §5 matcher comparing against these rows.
      nameOptions: companyNameOptions(...names),
      businessPurpose,
      industryLabel,
      synthesized: false,
    },
  };
}
