import type { Address, Hex } from "viem";
import { type AccessDeps, assertListed } from "../access/access";
import type { AccountId } from "../accounts/accountId";
import type { Caller } from "../accounts/caller";
import type { LegalBodyChainPort } from "../adapters/arc/legalBodyChain";
import { type WorldIdDeps, assertRealHuman } from "../api/routes/worldId";
import { ApiError } from "../errors";
import { companyFiled } from "../formation/status";
import { type GuardianScopeDoorDeps, assertGuardianResidenceAtDoor } from "../identity/residence";
import { type IdentityDeps, assertIdentityVerified } from "../identity/state";
import { opsLog } from "../observability/opsLog";
import { withKeyedLock } from "../payments/keyedMutex";
import type { CharterGrantChangeRepository } from "../persistence/charterGrantChangeRepository";
import type { CharterGrantRepository } from "../persistence/charterGrantRepository";
import type { CompanyCheckRepository } from "../persistence/companyCheckRepository";
import type { CompanyDeclarationRepository } from "../persistence/companyDeclarationRepository";
import type { CompanyRepository } from "../persistence/companyRepository";
import type { DocumentStore } from "../persistence/documentStore";
import type { FormationRequestRecord } from "../persistence/formationRepository";
import type { LegalBodyAdoptionRepository } from "../persistence/legalBodyAdoptionRepository";
import type { LegalBodyPotRepository } from "../persistence/legalBodyPotRepository";
import type {
  AbandonReason,
  BindingState,
  BrokenReason,
  Deployment,
  LapseReason,
  LegalBodyActor,
  LegalBodyReasonReads,
  LegalBodyRecord,
  LegalBodyRepository,
} from "../persistence/legalBodyRepository";
import { assertScreeningClear } from "../screening/screen";
import type { ScreeningDeps } from "../screening/wiring";
import { type BuiltAgreement, buildAgreement, storeAgreement } from "./agreement";
import { filedCompanyNames, publicCompanyNames } from "./attestation";
import { filedNamesPrintable, isStandInFilingNumber } from "./companyFields";
import { assertDraftsServable } from "./draftTextRefusal";
import type { Grant } from "./grant";
import type { GrantSafetyDeps } from "./grantSafety";
import { grantOfNewOrder } from "./orderGrant";
import { CUSTOMER_PROVIDER, companySourceOf } from "./provider";
import { refusal } from "./sentences";
import type { AgreementFields } from "./texts/operatingAgreement";
import { type LegalTextSet, declarationAccepted } from "./texts/sets";

/**
 * LEGAL-BODY ORDERS: what a guardian orders, and the rules every door of the flow shares.
 *
 * An order is a `legal_bodies` row. It is born a `draft` for a company of its tenant, with its
 * operating agreement built, stored and frozen in the same transaction, so no draft ever exists
 * without the agreement the identity owner's link will sign. From there the link door reserves
 * it, the create deploys it and the binding check links it; this module holds what they all use:
 *  - the deps of every door (`LegalBodyOrderDeps`);
 *  - the one boundary between a door and the chain (`chainCall`);
 *  - the doors' throttles (`takeDoorTokens`);
 *  - the one rule of which company may stand behind a body (`companyEligible`), and of the names
 *    its agreement prints (`companyNamesForOrder`);
 *  - the order's view, which serialises as it is (no bigint), and the facts it carries beside the
 *    row (`orderViewFacts`).
 *
 * A row made under another factory or chain than this deployment's is read-only here: it is
 * served, and every action on it answers 409 `other_deployment`.
 */

export interface LegalBodyOrderDeps {
  repo: LegalBodyRepository & LegalBodyReasonReads;
  /** The guardians' adoptions of their orders' agreements: the link doors require one. */
  adoptions: LegalBodyAdoptionRepository;
  /** The grants of orders placed on the Charter, written in the same transaction as the order. */
  grants: CharterGrantRepository;
  /** The changes of those grants, the Guardian's narrowings and revocations: every reader of a
   *  created legal body's grant reads them with its versions. */
  grantChanges: CharterGrantChangeRepository;
  /** The notes of the company's pot, the same repository the pot's doors write through: the
   *  order's view says whether a pot was ever noted for a body (`potNoted`). Without it, no body's
   *  view says one was. */
  pots?: Pick<LegalBodyPotRepository, "latest">;
  companies: CompanyRepository;
  declarations: CompanyDeclarationRepository;
  checks: CompanyCheckRepository;
  /** A company's formation steps, as the attestation reads them: whether the state has filed a
   *  formed company is `companyFiled` of these. A customer's company has none, and they are never
   *  read for one. */
  formationSteps: (companyId: string) => FormationRequestRecord[];
  world: WorldIdDeps | undefined;
  /** The guardian identity record. Production requires a verified one before an order is written
   *  (absent there, the order door answers 503 `identity_unavailable`); a sandbox never reads it. */
  identity: IdentityDeps | undefined;
  chain: LegalBodyChainPort;
  docStore: DocumentStore;
  /** The factory and chain new orders are made for, and the only ones an action may touch. */
  deployment: Deployment;
  /** The ERC-8004 identity registry the agreement names. */
  identityRegistry: Address;
  /** The pair of texts this deployment serves: every door reads this one, never a constant. */
  texts: LegalTextSet;
  environment: "sandbox" | "production";
  /**
   * Where the Guardian lives (`identity/residence.ts`): the record of declarations and the switch
   * LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX. The order door asks the Guardian's declaration at step
   * 1c where the pair's needs and the switch say so; asked and absent, a wiring fault. No other
   * door of an order reads the declarations: the adoption, the link, the pot, a narrowing, a
   * revocation and the abandon go on wherever the Guardian has moved. The agreement's answer and
   * the two adoption doors read the switch alone, for the Guardian's notice
   * (`orderGuardianNotice`); absent, it is off.
   */
  guardianScope?: GuardianScopeDoorDeps;
  /** Seconds: the amendment delay of every new order. */
  amendmentDelaySeconds: number;
  maxOpenPerTenant: number;
  maxOrdersPerTenantPerDay: number;
  maxCreatesPerTenantPerDay: number;
  maxCreatesPerDay: number;
  /** Seconds: how long after it was issued a signed adoption is still accepted. */
  adoptionMaxAgeSeconds: number;
  /** The steps before a grant is served for signature, at the adoption doors: the Guardians'
   *  recorded addresses and the notice's queue (`grantSafetyDoors.ts`). Absent, no address can be
   *  read: where the notice is required, both doors refuse `guardian_email_missing`, and where it
   *  is sent when possible, none is sent. The change doors tell of a narrowing or a revocation
   *  through the same queue (`notice`); absent, none is told. */
  grantSafety?: GrantSafetyDeps;
  /** The legal-body doors' own budget, shared with nothing else. */
  doorBudget: { take(): boolean };
  tenantBucket: (tenantId: string) => { take(): boolean };
  identityBucket: (key: string) => { take(): boolean };
  /** One IMMEDIATE transaction on the database the repositories write to. */
  transaction: <T>(fn: () => T) => T;
  /** Unix milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /** Defaults to a `setTimeout`. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * The door checks (`src/screening/wiring.ts`): the order gates on the guardian's wallet and the
   * name its agreement will print. Absent: a sandbox door checks nothing, and a production one
   * answers 503 rather than going on.
   */
  screening?: ScreeningDeps;
  /** True where a company's Guardian is an account of its own (GUARDIAN_ACCOUNTS): no new order is
   *  taken, since an order still names the session's wallet, and a legal body keeps the Guardian it
   *  is born with. */
  ordersNotOpen: boolean;
  /** Read for each new order whatever `ordersNotOpen` says: the setting may be off again once
   *  founders have such accounts, and an order would then name the wrong Guardian. */
  guardianFacts: GuardianFacts;
  /** The access list (`src/access/access.ts`): where it is required, a new order is refused for an
   *  account not on it, first. Only the order reads it: the later steps of an order never do.
   *  Absent or not required: nothing is read. */
  access?: AccessDeps;
}

/** What is stored of the founders' guardian accounts and of their sign-ins with Face ID
 *  (`guardianFactsOf` in `founder/wiring.ts`). */
export interface GuardianFacts {
  /** Whether the company has a guardian account in use: that account is its Guardian. */
  companyHasAccount(companyId: string): boolean;
  /** Whether the wallet, in any letter case, is one of a Face ID founder: the one that signs them
   *  in, which is only that, or one kept to own a company's account. Neither is ever a Guardian. */
  walletOnlySignsIn(wallet: string): boolean;
}

/** The key of an order's lock: the doors and the sweeper take this one, so each order has one
 *  writer at a time. */
export const orderLockKey = (legalBodyId: string) => `legal-body:${legalBodyId}`;

/**
 * The one boundary between a door and the chain.
 *
 * An `ApiError` passes as it is: it is an answer the door chose. Any other throw becomes the 503
 * `chain_unavailable`, after one log line that names the order, the stage and the error's NAME.
 * Never its message: a transport error's message can carry the node's URL, and an error with a
 * numeric `status` would otherwise be rendered with that message by the app's error handler.
 */
export async function chainCall<T>(
  orderId: string | undefined,
  stage: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    opsLog("legal_body_chain_unavailable", {
      level: "warn",
      orderId: orderId ?? null,
      stage,
      errorName: err instanceof Error ? err.name : "not_an_error",
    });
    throw refusal("chain_unavailable", 503);
  }
}

/** Tenant bucket, then the doors' budget; either empty is a 429. */
export function takeDoorTokens(deps: LegalBodyOrderDeps, tenantId: string): void {
  // In this order, and the second only when the first gave a token: a tenant that has spent its
  // own bucket does not spend the budget every other tenant shares.
  if (!deps.tenantBucket(tenantId).take() || !deps.doorBudget.take())
    throw refusal("rate_limited", 429);
}

/**
 * What the event log and the company say about an order, beside its row: why it is in its state,
 * and which company it is for. Each fact is read only for the states it can describe
 * (`orderViewFacts`).
 */
export interface OrderViewFacts {
  /** Why the reservation was closed without a body, for a `lapsed` order; null otherwise. */
  lapseReason: LapseReason | null;
  /**
   * Why the draft was abandoned, for an `abandoned` order: its tenant's own abandon, the
   * housekeeping of a draft past its 24 hours, or the link in the notice to the Guardian's recorded
   * email address. Null otherwise, and null for a stored reason this version does not know.
   */
  abandonReason: AbandonReason | null;
  /**
   * The reason of the latest break, for a body that is broken, or that was superseded after a
   * break; null otherwise, and null for a stored reason this version does not know.
   */
  brokenReason: BrokenReason | null;
  /** Whether an operator revoked the body. A revocation is never undone. */
  revoked: boolean;
  /** The id of the order that superseded this one, for a `superseded` order; null otherwise. */
  supersededBy: string | null;
  /** The id of the order whose body was linked in this one's place, when the latest break is
   *  `replaced`; null otherwise. */
  replacedBy: string | null;
  /** The company's name: for a customer's own company, the one its declaration states; for a
   *  company Novi formed, the filed name its row holds. Null when there is none (no declaration, or
   *  no filed name written yet). */
  companyName: string | null;
  /** When the guardian adopted the order's agreement, in unix seconds; null until then. The link
   *  doors require it. */
  adoptedAt: number | null;
  /**
   * Whether the Guardian ever noted a pot for this body, on the record or off it: true when the
   * pot's notes hold one for a `linked`, `broken` or `superseded` body; false for every other
   * state, and where the deps hold no pot notes. Read from the notes alone, never from the chain:
   * a pot noted and never created reads true.
   */
  potNoted: boolean;
}

/** The states a body can have had its pot noted in, or have fallen to since: a pot is noted only
 *  for a body linked, and a linked body later breaks or is superseded. */
const POT_STATES: ReadonlySet<BindingState> = new Set(["linked", "broken", "superseded"]);

/**
 * The facts of `row`, read by state: the lapse only for `lapsed`, the abandon only for
 * `abandoned`, the latest break for `broken` and `superseded` (a superseded body that never broke
 * has no break to read), the superseding order only for `superseded`, the pot's latest note only
 * for `linked`, `broken` and `superseded` (`POT_STATES`) and only where the deps hold the notes;
 * the revocation, the declaration and the adoption always, and the company only when there is no
 * declaration (only a customer's own company has one). So at most three reads of the event log,
 * one of the pot's notes, one of the declarations, one of the adoptions and one of the companies
 * per row, and a declared company's row reads no company at all, which keeps a tenant's list cheap.
 */
export function orderViewFacts(
  deps: {
    repo: LegalBodyRepository & LegalBodyReasonReads;
    adoptions: LegalBodyAdoptionRepository;
    declarations: CompanyDeclarationRepository;
    companies: CompanyRepository;
    pots?: Pick<LegalBodyPotRepository, "latest">;
  },
  row: LegalBodyRecord,
): OrderViewFacts {
  const id = row.legalBodyId;
  const state = row.bindingState;
  // Gated on the state where the binding gates on the leg (`pointerSeenAt`): the same rows, as only
  // a row once linked holds a broken event and `pointer_seen_at` is never cleared.
  const lastBreak =
    state === "broken" || state === "superseded" ? deps.repo.brokenDetail(id) : null;
  return {
    lapseReason: state === "lapsed" ? deps.repo.lapseReason(id) : null,
    abandonReason: state === "abandoned" ? deps.repo.abandonReason(id) : null,
    brokenReason: lastBreak?.reason ?? null,
    revoked: deps.repo.isRevoked(id),
    supersededBy: state === "superseded" ? deps.repo.supersededBy(id) : null,
    replacedBy: lastBreak?.reason === "replaced" ? lastBreak.by : null,
    companyName: companyNameOf(deps, row.companyId),
    adoptedAt: deps.adoptions.find(id)?.adoptedAt ?? null,
    potNoted: potNotedOf(deps, row),
  };
}

/**
 * Whether the Guardian ever noted a pot for the body of `row` (`OrderViewFacts.potNoted`): the one
 * rule, which the order's view and the notice of a change of the body's grant both read. A pot's
 * latest note for a `linked`, `broken` or `superseded` body, where the deps hold the notes.
 */
export function potNotedOf(
  deps: { pots?: Pick<LegalBodyPotRepository, "latest"> },
  row: Pick<LegalBodyRecord, "legalBodyId" | "bindingState">,
): boolean {
  // The latest note says only that there is one: a `removed` note was a pot noted before it.
  return (
    POT_STATES.has(row.bindingState) &&
    deps.pots !== undefined &&
    deps.pots.latest(row.legalBodyId) !== undefined
  );
}

/** The declaration's company name; failing a declaration, a formed company's filed name. */
function companyNameOf(
  deps: { declarations: CompanyDeclarationRepository; companies: CompanyRepository },
  companyId: string,
): string | null {
  const declared = deps.declarations.find(companyId);
  if (declared !== undefined) return declared.companyName;
  const company = deps.companies.find(companyId);
  return company !== undefined && company.provider !== CUSTOMER_PROVIDER
    ? company.legalNameFiled
    : null;
}

/**
 * An order as the API shows it: ids, hex, decimals and numbers, never a bigint. The facts
 * (`OrderViewFacts`) follow `createdAt`, in their own order.
 */
export interface LegalBodyOrderView extends OrderViewFacts {
  id: string;
  publicId: string;
  companyId: string;
  state: BindingState;
  chainId: number;
  factory: Address;
  guardian: Address;
  /** Seconds. */
  amendmentDelay: number;
  agreement: { hash: Hex; version: number } | null;
  /** A uint256 in decimal. */
  agentId: string | null;
  identityOwner: Address | null;
  bodyAddress: Address | null;
  /** Unix seconds, like `deployedAt` and `pointerSeenAt`. */
  linkDeadline: number | null;
  createTxHash: Hex | null;
  deployedAt: number | null;
  pointerSeenAt: number | null;
  /** ISO 8601, in UTC and marked so: `YYYY-MM-DDTHH:MM:SSZ`. */
  createdAt: string;
}

/** The view of `row` with the facts given: the builder reads nothing itself. */
export function toOrderView(row: LegalBodyRecord, facts: OrderViewFacts): LegalBodyOrderView {
  return {
    id: row.legalBodyId,
    publicId: row.publicId,
    companyId: row.companyId,
    state: row.bindingState,
    chainId: row.chainId,
    factory: row.factory,
    guardian: row.guardian,
    amendmentDelay: row.amendmentDelay,
    agreement:
      row.oaManifestHash !== null && row.oaManifestVersion !== null
        ? { hash: row.oaManifestHash, version: row.oaManifestVersion }
        : null,
    agentId: row.agentId,
    identityOwner: row.identityOwner,
    bodyAddress: row.bodyAddress,
    linkDeadline: row.linkDeadline,
    createTxHash: row.createTxHash,
    deployedAt: row.deployedAt,
    pointerSeenAt: row.pointerSeenAt,
    // The stored text is UTC with no zone marker, which a reader would take for local time.
    createdAt: `${row.createdAt.replace(" ", "T")}Z`,
    // Named one by one, not spread, so the view holds exactly these fields whatever object the
    // facts come in.
    lapseReason: facts.lapseReason,
    abandonReason: facts.abandonReason,
    brokenReason: facts.brokenReason,
    revoked: facts.revoked,
    supersededBy: facts.supersededBy,
    replacedBy: facts.replacedBy,
    companyName: facts.companyName,
    adoptedAt: facts.adoptedAt,
    potNoted: facts.potNoted,
  };
}

/**
 * The one rule of which company may stand behind a legal body: a company for a legal body (never
 * one for agents), not abandoned, and established:
 *  - a customer's own company, by its latest check, which passed. A failed, revoked or reinstated
 *    company waits for a new passed check;
 *  - a company filed through formation, by the state's confirmed filing, and only once its row
 *    carries the filed name and the filing number its agreement prints. A filed name that matched
 *    none of the company's options was never written, and an operator writes it. Never while its
 *    latest check is a revocation (`company:revoke` takes a company of any provider): it needs no
 *    check to stand, and a reinstatement falls back to its filing, as the attestation reads it.
 * Whose company it is, each door asks before.
 */
export function companyEligible(
  deps: Pick<LegalBodyOrderDeps, "companies" | "checks" | "formationSteps">,
  companyId: string,
): boolean {
  const company = deps.companies.find(companyId);
  if (company === undefined) return false;
  if (company.status === "abandoned" || company.purposeKind !== "legal_body") return false;
  if (company.provider === CUSTOMER_PROVIDER)
    return deps.checks.latest(companyId)?.result === "passed";
  return (
    deps.checks.latest(companyId)?.result !== "revoked" &&
    companyFiled(deps.formationSteps(companyId)) &&
    filedCompanyNames(company) !== null
  );
}

/**
 * The name and the filing number an order's agreement prints for a company, or null when there is
 * none to print:
 *  - a customer's company: the declared ones, once its latest check passed and only while its
 *    declaration stands (`publicCompanyNames`);
 *  - a company filed through formation: the filed ones, as its row holds them, once it holds both
 *    (`filedCompanyNames`).
 */
export function companyNamesForOrder(
  deps: Pick<LegalBodyOrderDeps, "companies" | "declarations" | "checks">,
  companyId: string,
): { legalName: string; filingNumber: string } | null {
  const company = deps.companies.find(companyId);
  if (company === undefined) return null;
  if (company.provider === CUSTOMER_PROVIDER)
    return publicCompanyNames(deps.declarations.find(companyId), deps.checks.latest(companyId));
  return filedCompanyNames(company);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Orders a legal body for a company of the caller's account. The order's Guardian Wallet is the
 * wallet the caller signed in with (`caller.wallet`): the agreement names it and the row stores it.
 * Every rule below reads the account (`caller.accountId`). In this order:
 *  0. where the access list is required, the account is on it (`assertListed`), before anything
 *     else is read;
 *  0a. orders are taken here (`deps.ordersNotOpen`), and the caller's wallet is not one that only
 *     signs in with Face ID or is kept to own a company's account, whatever the setting says;
 *  1. a real human: a verified credential, never a waiver;
 *  1b. on production, a verified guardian identity record (`assertIdentityVerified`), the record
 *     the declared door holds the guardian to: World ID proves one real person; the identity
 *     check says who. A sandbox reads nothing here;
 *  1c. where the Guardian lives, where the pair's needs and the switch ask it
 *     (`assertGuardianResidenceAtDoor`): a current declaration of a place the beta serves, not
 *     held for an operator;
 *  2. the agreement's wording, the one of the pair this deployment serves (`deps.texts`), can be
 *     served (a production deployment refuses a draft);
 *  3. the company is the tenant's (one 404 for unknown and not-yours), has no guardian account of
 *     its own (`orders_not_open`, as at step 0a), and is eligible;
 *  3a. a customer's own company was declared under the declaration of the pair this deployment
 *     serves: its declaration's wording version is the version of `deps.texts.declaration`, else
 *     `declaration_outdated`. A company filed through formation has no declaration, and none is
 *     read for it;
 *  3b. the grant, read only now, so only for a caller who could order: an agreement that takes no
 *     grant refuses a `grant` key whatever its value (`grant_not_taken`); the Charter requires one
 *     the form's rules and the product's offer take (`grantOfNewOrder`), number 1, version 1;
 *  4. the agreement is built, before anything is written. It names the company by the names
 *     `companyNamesForOrder` reads, and nothing else: a customer's company by the declared name
 *     and filing number its passed check stands behind; a formed company by the filed name and
 *     filing number its row holds, printed as they stand, so a filed fact the agreement cannot
 *     print (`filedNamesPrintable`) is refused, never cleaned. A production company whose filing
 *     number is in the sandbox stand-in space (`isStandInFilingNumber`) is refused, whatever its
 *     provider and whoever wrote the number. Its manifest states the company's source: `customer`
 *     or `novi` (`companySourceOf`). A Charter is built with the grant as its Schedule A;
 *  4a. the door checks (`assertScreeningClear`): the guardian's wallet and the name the agreement
 *     prints, in one gate. Synchronous: the route runs this function through `withScreening`,
 *     which asks the screeners between its two passes;
 *  5. one transaction: the names are read again and must be the ones the agreement prints (an
 *     operator's `company:filed-name --replace` committed after step 4 is answered
 *     `company_not_eligible`, never a draft printing the superseded name), the two caps are
 *     counted, the draft is created, the agreement is stored and frozen, the grant of a Charter is
 *     written (`deps.grants`), and the tenant's `ordered` note is written.
 * A throw anywhere in step 5 rolls the row, its frozen agreement and its grant back together. The
 * files are written inside it, so a failure after they were written leaves at most two orphan
 * files, named by an id no row holds.
 */
export function createOrder(
  deps: LegalBodyOrderDeps,
  caller: Caller,
  input: { companyId: string; grant?: unknown },
): LegalBodyOrderView {
  const tenantId = caller.accountId;
  const nowMs = (deps.now ?? Date.now)();

  // 0.
  assertListed(deps.access, tenantId);

  // 0a.
  if (deps.ordersNotOpen || deps.guardianFacts.walletOnlySignsIn(caller.wallet))
    throw refusal("orders_not_open", 503);

  // 1.
  assertRealHuman(deps.world, tenantId, deps.environment);

  // 1b.
  assertIdentityVerified(deps.identity, deps.world, tenantId, deps.environment);

  // 1c. On this deployment's own environment, before the wording's check and the door checks.
  assertGuardianResidenceAtDoor(deps.guardianScope, deps.texts, deps.world, tenantId, {
    door: deps.environment,
    environment: deps.environment,
  });

  // 2.
  assertDraftsServable(deps.environment, [deps.texts.agreement.text]);

  // 3.
  const companyId = typeof input?.companyId === "string" ? input.companyId : undefined;
  const owned = companyId === undefined ? undefined : deps.companies.findOwned(tenantId, companyId);
  if (companyId === undefined || owned === undefined) throw refusal("not_found", 404);
  if (deps.guardianFacts.companyHasAccount(companyId)) throw refusal("orders_not_open", 503);
  if (!companyEligible(deps, companyId)) throw refusal("company_not_eligible", 409);

  // 3a. Read on the company's own provider, as step 4 reads it: only a customer's own company has
  //     a declaration. One made under another wording version than the pair's declaration is
  //     refused here. A customer's company with no declaration names nothing: step 4 refuses it.
  const declared =
    owned.provider === CUSTOMER_PROVIDER ? deps.declarations.find(companyId) : undefined;
  if (declared !== undefined && !declarationAccepted(deps.texts, declared.wordingVersion))
    throw refusal("declaration_outdated", 409);

  // 3b. Any value under the key counts as given, `null` included: an agreement that takes no grant
  //     says so rather than ignore it. On the Charter an absent grant is a problem of its own.
  const agreement = deps.texts.agreement;
  const given = input?.grant !== undefined;
  if (agreement.kind === "plain" && given) throw refusal("grant_not_taken", 400);
  const grant: Grant | null =
    agreement.kind === "charter" ? grantOfNewOrder(input?.grant, nowMs) : null;

  // 4. A declaration erased, or paired with another company's check, names nothing. A filed
  //    name or number the agreement cannot print is for an operator to set; a declared company's
  //    names were held to the same field rules when they were declared.
  const names = companyNamesForOrder(deps, companyId);
  if (names === null) throw refusal("company_not_eligible", 409);
  if (owned.provider !== CUSTOMER_PROVIDER && !filedNamesPrintable(names))
    throw refusal("company_name_unusable", 409);
  //    A stand-in is a sandbox's test value, never a State filing number, and no agreement of a
  //    production company prints one, whoever wrote it: the processor never does there, but an
  //    operator's record or a declaration could. Every provider, since a declared company's
  //    agreement prints its declared number too. Read on the company's own pin, as every pin rule.
  if (owned.environment === "production" && isStandInFilingNumber(names.filingNumber))
    throw refusal("filing_number_reserved", 409);
  //    The agreement is the one of the pair this deployment serves. A Charter is rendered with
  //    its Schedule A, the order's grant.
  const fields: AgreementFields = {
    companyName: names.legalName,
    filingNumber: names.filingNumber,
    jurisdiction: "WY",
    guardian: caller.wallet,
    amendmentDelaySeconds: deps.amendmentDelaySeconds,
    chainId: deps.deployment.chainId,
    factory: deps.deployment.factory,
    identityRegistry: deps.identityRegistry,
  };
  const source = { source: companySourceOf(owned.provider) };
  let built: BuiltAgreement;
  if (agreement.kind === "plain") built = buildAgreement(fields, agreement.text, source);
  else {
    if (grant === null) throw new Error("legal body orders: an order on the Charter has no grant");
    built = buildAgreement({ ...fields, scheduleA: grant.scheduleA }, agreement.text, source);
  }

  // 4a. The checks, before anything is written: nothing above writes, so a second pass repeats
  //     nothing.
  assertScreeningClear(deps.screening, deps.environment, tenantId, [
    { kind: "wallet", address: caller.wallet },
    { kind: "company_name", name: names.legalName },
  ]);

  // 5. The names and the caps are read inside the transaction that writes, which holds the write
  //    lock from its first statement: another writer cannot change the names, or add an order,
  //    between these reads and the insert. A writer that committed before it (the operator's
  //    command, on its own connection) is seen here, and its names are not the agreement's.
  const row = deps.transaction((): LegalBodyRecord => {
    const current = companyNamesForOrder(deps, companyId);
    if (
      current === null ||
      current.legalName !== names.legalName ||
      current.filingNumber !== names.filingNumber
    )
      throw refusal("company_not_eligible", 409);
    if (deps.repo.countOpenByTenant(tenantId, nowMs) >= deps.maxOpenPerTenant)
      throw refusal("legal_body_cap", 409);
    if (
      deps.repo.countOrdersCreatedByTenant(tenantId, nowMs - DAY_MS) >=
      deps.maxOrdersPerTenantPerDay
    )
      throw refusal("legal_body_orders", 429);
    const created = deps.repo.create({
      tenantId,
      guardian: caller.wallet,
      companyId,
      chainId: deps.deployment.chainId,
      factory: deps.deployment.factory,
      amendmentDelay: deps.amendmentDelaySeconds,
    });
    const id = created.legalBodyId;
    storeAgreement(deps.docStore, id, built);
    if (!deps.repo.freezeAgreement(id, { hash: built.manifestHash, version: built.version }))
      throw new Error(`legal body ${id}: the new draft did not take its agreement`);
    if (grant !== null) deps.grants.insert(id, grant);
    deps.repo.recordEvent(id, "note", "tenant", null, { act: "ordered" });
    const frozen = deps.repo.findById(id);
    if (frozen === undefined) throw new Error(`legal body ${id} vanished inside its own order`);
    return frozen;
  });
  return toOrderView(row, orderViewFacts(deps, row));
}

/** The tenant's order, or the uniform 404: unknown and not-yours get one answer, so no door is an
 *  existence oracle over other tenants' ids. */
export function requireOwnedOrder(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
): LegalBodyRecord {
  const row = deps.repo.findOwned(tenantId, id);
  if (row === undefined) throw refusal("not_found", 404);
  return row;
}

/** A row made under another factory or chain is read-only here: 409 `other_deployment`. */
export function assertThisDeployment(
  deps: Pick<LegalBodyOrderDeps, "deployment">,
  row: LegalBodyRecord,
): void {
  if (
    row.chainId !== deps.deployment.chainId ||
    row.factory.toLowerCase() !== deps.deployment.factory.toLowerCase()
  )
    throw refusal("other_deployment", 409);
}

/**
 * The tenant abandons its draft, under the order's lock. Any other state is a 409
 * `order_closed`, and so is a draft that another writer moved first.
 */
export async function abandonOrder(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
): Promise<LegalBodyOrderView> {
  // Read once before the lock: an id that is not the tenant's order never gets a lock of its own.
  const owned = requireOwnedOrder(deps, tenantId, id);
  return withKeyedLock(orderLockKey(owned.legalBodyId), async () => {
    const row = requireOwnedOrder(deps, tenantId, owned.legalBodyId);
    const abandoned = abandonDraft(deps, row, { reason: "tenant_request", actor: "tenant" });
    if (abandoned === undefined) throw refusal("order_closed", 409);
    return toOrderView(abandoned, orderViewFacts(deps, abandoned));
  });
}

/**
 * The one way a draft is abandoned at a door: the tenant's own abandon (`abandonOrder`), and the
 * link of the notice to the Guardian's recorded email address (`grantNoticeLink.ts`), each with its
 * reason and its actor. The caller holds the order's lock and read `row` under it. A row of another
 * deployment is 409 `other_deployment`. A draft moves to `abandoned`, its event naming `by`, and
 * `alsoWrite`, when given, runs in the same transaction, only when this call made the move, so the
 * two are written all or nothing. Answers the row as abandoned, or undefined when `row` is not a
 * draft or another writer moved it first: nothing was written, and each caller answers its own
 * refusal.
 */
export function abandonDraft(
  deps: Pick<LegalBodyOrderDeps, "repo" | "deployment" | "transaction">,
  row: LegalBodyRecord,
  by: { reason: AbandonReason; actor: LegalBodyActor },
  alsoWrite?: () => void,
): LegalBodyRecord | undefined {
  assertThisDeployment(deps, row);
  if (row.bindingState !== "draft") return undefined;
  const moved = deps.transaction(() => {
    if (!deps.repo.abandon(row.legalBodyId, by.reason, by.actor)) return false;
    alsoWrite?.();
    return true;
  });
  if (!moved) return undefined;
  const abandoned = deps.repo.findById(row.legalBodyId);
  if (abandoned === undefined) throw new Error(`legal body ${row.legalBodyId} vanished`);
  return abandoned;
}
