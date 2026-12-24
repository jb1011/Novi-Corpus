/**
 * Drift guard: the interface's copies of the legal-body views against this backend's own types.
 *
 * The interface never imports backend code, so it carries its own copy of every union and view the
 * legal-body flow reads: the order, its binding, the link message, the statement message, the
 * agreement, the grant's doors, the grant's steps before its signature, the presence check's two
 * doors, the Guardian's email address, `/config.legalBodies`, the transparency rows, the
 * Guardian's identity record as `/world-id/me` serves it and the identity check's session view.
 * Beside each copy it keeps a runtime list, its members or its keys, written `as const` so this
 * guard has something unambiguous to read. Nothing in either compiler ties the two packages
 * together: a state added here would still build and render there, with no branch for it.
 *
 * Each union and each view is written out ONCE below as an exhaustive record. A
 * `Record<Union, true>` or a `Record<keyof View, true>` cannot be short a key, nor carry one too
 * many: changing the backend's type fails to compile here until the record follows, and the record
 * is then compared with the interface's list, so the change fails CI until the interface's copy
 * follows too.
 *
 * The identity check card also copies four of this backend's values: the return flag the provider
 * sends the person back with, the renewal window, the sync's interval and the typed name's limit.
 * Each is compared with the backend's own, so a change on either side fails CI.
 *
 * Text-parsed rather than imported, like `formationStatusUnion.test.ts`: the interface package has
 * its own tsconfig and module resolution.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ISO3166_ALPHA2_TO_ALPHA3 } from "../../src/adapters/stripe/countries";
import type { LegalBodyConfig } from "../../src/api/app";
import type { StatementMessageAnswer } from "../../src/api/routes/customerCompanies";
import { IDENTITY_SYNC_MIN_INTERVAL_MS } from "../../src/api/routes/identityCheck";
import type { LegalBodyAgreementAnswer } from "../../src/api/routes/legalBodyOrders";
import { ApiError } from "../../src/errors";
import { US_STATE_CODES } from "../../src/identity/residence";
import type {
  DeclaredResidence,
  DeclaredResidenceAnswer,
  GuardianResidenceView,
  ResidenceWording,
} from "../../src/identity/residenceDoors";
import {
  IDENTITY_RETURN_PARAM,
  IDENTITY_RETURN_VALUE,
  NAME_MAX_CODE_POINTS,
  RENEWAL_WINDOW_MS,
  type SessionHold,
  type SessionView,
} from "../../src/identity/sessions";
import type { IdentityView } from "../../src/identity/state";
import type { IdentityState } from "../../src/identity/types";
import { ADOPTION_FIELDS, CHARTER_ADOPTION_FIELDS } from "../../src/legalBody/adoption";
import type { VerificationState } from "../../src/legalBody/attestation";
import type { BindingView } from "../../src/legalBody/binding";
import type { FilingStatus } from "../../src/legalBody/filings";
import { grantFormWords } from "../../src/legalBody/grant";
import { GRANT_REVOCATION_FIELDS } from "../../src/legalBody/grantChange";
import type {
  GrantRevocationMessageResult,
  GrantRevocationResult,
} from "../../src/legalBody/grantChangeDoors";
import type { GrantFormView, GrantView, OrderGrantView } from "../../src/legalBody/grantDoors";
import type {
  GrantNoticeGrant,
  GrantNoticeState,
  GrantNoticeView,
} from "../../src/legalBody/grantNoticeLink";
import type {
  PresenceCheckStatus,
  PresenceRequestAnswer,
} from "../../src/legalBody/grantPresenceDoors";
import type { GrantSafetyView } from "../../src/legalBody/grantSafetyDoors";
import type { GuardianEmailView, RecordedGuardianEmail } from "../../src/legalBody/guardianEmail";
import type { ServedGuardianNotice } from "../../src/legalBody/guardianScope";
import { LINK_FIELDS } from "../../src/legalBody/link";
import type { LinkMessageResult } from "../../src/legalBody/linkDoor";
import { grantOfNewOrder } from "../../src/legalBody/orderGrant";
import type { LegalBodyOrderView } from "../../src/legalBody/orders";
import {
  type OrderPotView,
  POT_DECLARATION,
  type PotBirth,
  type PotBirthNote,
  type PotBlock,
} from "../../src/legalBody/pot";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import type { Standing } from "../../src/legalBody/standing";
import type { TransparencyLegalBody } from "../../src/legalBody/statements";
import type { CheckReasonCode } from "../../src/persistence/companyCheckRepository";
import type {
  AbandonReason,
  BindingState,
  BrokenReason,
  LapseReason,
} from "../../src/persistence/legalBodyRepository";
import { A } from "../helpers/grantFixtures";

const INTERFACE_SRC = join(import.meta.dirname, "..", "..", "..", "..", "interface", "src", "lib");
const INTERFACE_TYPES = join(INTERFACE_SRC, "api", "types.ts");
/** The website's copy, and the pot screens' view model. */
const INTERFACE_COPY = join(INTERFACE_SRC, "legalBody", "copy.ts");
const INTERFACE_POT_STEP = join(INTERFACE_SRC, "legalBody", "safePotStep.ts");
/** The residence step's lists of places. */
const INTERFACE_RESIDENCE = join(INTERFACE_SRC, "legalBody", "residence.ts");
/** The presence check's step, which names the server codes it reads the steps again after. */
const INTERFACE_PRESENCE_STEP = join(INTERFACE_SRC, "legalBody", "presenceStep.ts");

/** The identity check card's rules, where the interface keeps its copies of the four values. */
const INTERFACE_IDENTITY_CHECK = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "interface",
  "src",
  "lib",
  "legalBody",
  "identityCheck.ts",
);

// ---------------------------------------------------------------------------------------------
// This backend's unions, each written out once.
// ---------------------------------------------------------------------------------------------

const VERIFICATION_STATES: Record<VerificationState, true> = {
  awaiting_check: true,
  verified: true,
  failed: true,
  revoked: true,
};

const CHECK_REASON_CODES: Record<CheckReasonCode, true> = {
  name_mismatch: true,
  filing_not_found: true,
  not_active: true,
  control_not_shown: true,
  other: true,
};

const BINDING_STATES: Record<BindingState, true> = {
  draft: true,
  reserved: true,
  deployed: true,
  linked: true,
  broken: true,
  lapsed: true,
  superseded: true,
  abandoned: true,
};

const LAPSE_REASONS: Record<LapseReason, true> = {
  deadline_passed: true,
  foreign_body: true,
  owner_changed: true,
  refused_before_send: true,
};

const ABANDON_REASONS: Record<AbandonReason, true> = {
  tenant_request: true,
  expired: true,
  guardian_notice_link: true,
};

const BROKEN_REASONS: Record<BrokenReason, true> = {
  not_linked: true,
  winding_down: true,
  dissolved: true,
  replaced: true,
};

const STANDINGS: Record<Standing, true> = {
  pending: true,
  active: true,
  unknown: true,
  inactive: true,
};

const FILING_STATUSES: Record<FilingStatus, true> = {
  not_yet_due: true,
  filed: true,
  past_due_unverified: true,
  unverified: true,
};

const GUARDIAN_IDENTITY_STATES: Record<IdentityState, true> = {
  none: true,
  pending: true,
  needs_review: true,
  failed: true,
  verified: true,
  expired: true,
  revoked: true,
};

const IDENTITY_SESSION_HOLDS: Record<SessionHold, true> = {
  system: true,
  operator: true,
};

const POT_BLOCK_STATES: Record<PotBlock["state"], true> = {
  ceiling_read: true,
  stopped: true,
  limits_not_read: true,
  former: true,
  unavailable: true,
};

/** Where the notice to the recorded email address stands, as the grant's steps answer it. */
const GRANT_SAFETY_NOTICE_STATUSES: Record<GrantSafetyView["notice"]["status"], true> = {
  none: true,
  queued: true,
  sent: true,
  failed: true,
  skipped: true,
};

/** The presence check in the grant's steps: of the check the doors would take, else of the newest
 *  of the order's own grant. */
const GRANT_SAFETY_PRESENCE_STATUSES: Record<GrantSafetyView["presence"]["status"], true> = {
  none: true,
  pending: true,
  passed: true,
  expired: true,
  used: true,
};

/** One presence check, as its status door answers it. */
const PRESENCE_CHECK_STATUSES: Record<PresenceCheckStatus["status"], true> = {
  pending: true,
  passed: true,
  failed: true,
  expired: true,
};

// ---------------------------------------------------------------------------------------------
// This backend's views, each written out once by its keys.
// ---------------------------------------------------------------------------------------------

const ORDER_VIEW_KEYS: Record<keyof LegalBodyOrderView, true> = {
  id: true,
  publicId: true,
  companyId: true,
  state: true,
  chainId: true,
  factory: true,
  guardian: true,
  amendmentDelay: true,
  agreement: true,
  agentId: true,
  identityOwner: true,
  bodyAddress: true,
  linkDeadline: true,
  createTxHash: true,
  deployedAt: true,
  pointerSeenAt: true,
  createdAt: true,
  lapseReason: true,
  abandonReason: true,
  brokenReason: true,
  revoked: true,
  supersededBy: true,
  replacedBy: true,
  companyName: true,
  adoptedAt: true,
  potNoted: true,
};

const BINDING_VIEW_KEYS: Record<keyof BindingView, true> = {
  state: true,
  agentId: true,
  bodyAddress: true,
  intent: true,
  pointerSeenAt: true,
  nextCheckAt: true,
  brokenReason: true,
  revoked: true,
  supersededBy: true,
  replacedBy: true,
};

/** The answer of a deployment that offers legal bodies: the other arm is `{ available: false }`. */
type AvailableLegalBodyConfig = Extract<LegalBodyConfig, { available: true }>;

const LEGAL_BODY_CONFIG_KEYS: Record<keyof AvailableLegalBodyConfig, true> = {
  available: true,
  declarations: true,
  statements: true,
  environment: true,
  chainId: true,
  identityRegistry: true,
  factory: true,
  gasSeedOffered: true,
  paymentRequired: true,
  declaredCompanyFeeUsdc: true,
  identityRequired: true,
  identityCheckAutomatic: true,
  accessListRequired: true,
  pot: true,
  formedDoor: true,
  filingWorkingDays: true,
  linkTtl: true,
};

const STATEMENT_MESSAGE_ANSWER_KEYS: Record<keyof StatementMessageAnswer, true> = {
  typedData: true,
  wordingVersion: true,
  textStatus: true,
  adoptionRule: true,
};

const LEGAL_BODY_AGREEMENT_KEYS: Record<keyof LegalBodyAgreementAnswer, true> = {
  termsDoc: true,
  manifest: true,
  manifestHash: true,
  textId: true,
  textVersion: true,
  textStatus: true,
  notice: true,
  adoptionStatement: true,
  guardianNotice: true,
};

/** The Guardian's notice as the agreement's answer carries it (`guardianNotice`). */
const GUARDIAN_NOTICE_KEYS: Record<keyof ServedGuardianNotice, true> = {
  id: true,
  version: true,
  status: true,
  text: true,
};

/** `GET /guardian-residence`. */
const GUARDIAN_RESIDENCE_VIEW_KEYS: Record<keyof GuardianResidenceView, true> = {
  required: true,
  wording: true,
  guardianNotice: true,
  declared: true,
};

/** The declaration's words in that answer. */
const RESIDENCE_WORDING_KEYS: Record<keyof ResidenceWording, true> = {
  id: true,
  version: true,
  status: true,
  question: true,
  help: true,
  statement: true,
};

/** The Guardian's current declaration in that answer. */
const DECLARED_RESIDENCE_KEYS: Record<keyof DeclaredResidence, true> = {
  country: true,
  region: true,
  declaredAt: true,
  served: true,
  held: true,
  sentence: true,
  noticeCurrent: true,
  toConfirm: true,
};

/** `POST /guardian-residence`, for a declaration it took. */
const DECLARED_RESIDENCE_ANSWER_KEYS: Record<keyof DeclaredResidenceAnswer, true> = {
  country: true,
  region: true,
  declaredAt: true,
  served: true,
  held: true,
  sentence: true,
};

const LINK_MESSAGE_RESULT_KEYS: Record<keyof LinkMessageResult, true> = {
  typedData: true,
  identityOwner: true,
  deadline: true,
};

const POT_BIRTH_NOTE_KEYS: Record<keyof PotBirthNote, true> = {
  saltNonce: true,
  agentWallet: true,
  ceilingUnits: true,
};

const ORDER_POT_VIEW_KEYS: Record<keyof OrderPotView, true> = {
  address: true,
  onRecord: true,
  declaredAt: true,
  birth: true,
};

/** `GET /legal-body-orders/:id/grant`, written in the order the door answers its keys. */
const ORDER_GRANT_VIEW_KEYS: Record<keyof OrderGrantView, true> = {
  grant: true,
  revokedAt: true,
  ended: true,
};

/** `POST /legal-body-orders/:id/grant/revocation-message`, written in the order the door answers
 *  its keys: the typed data and its time, then the grant as it stands. */
const GRANT_REVOCATION_MESSAGE_KEYS: Record<keyof GrantRevocationMessageResult, true> = {
  typedData: true,
  issuedAt: true,
  from: true,
};

/** `POST /legal-body-orders/:id/grant/revocation`. */
const GRANT_REVOCATION_RESULT_KEYS: Record<keyof GrantRevocationResult, true> = {
  revokedAt: true,
};

/** Where a notice to the Guardian's recorded email address stands, as its link's read door says. */
const GRANT_NOTICE_STATES: Record<GrantNoticeState, true> = {
  waiting: true,
  adopted: true,
  creating: true,
  created: true,
  cancelled: true,
  closed: true,
  narrowed: true,
  revoked: true,
};

/** `POST /legal-body-notices/read`, written in the order the door answers its keys. */
const GRANT_NOTICE_VIEW_KEYS: Record<keyof GrantNoticeView, true> = {
  kind: true,
  state: true,
  company: true,
  grant: true,
  askedAt: true,
  changedAt: true,
  can: true,
  cancelledAt: true,
  reportedAt: true,
  expiresAt: true,
};

/** The grant in that answer, written in the order the door answers its keys. */
const GRANT_NOTICE_GRANT_KEYS: Record<keyof GrantNoticeGrant, true> = {
  number: true,
  version: true,
  digest: true,
  scheduleA: true,
  revokedAt: true,
};

const POT_BIRTH_KEYS: Record<keyof PotBirth, true> = {
  guardian: true,
  agentWallet: true,
  token: true,
  ceilingUnits: true,
  periodMinutes: true,
  saltNonce: true,
  proxyFactory: true,
  singleton: true,
  fallbackHandler: true,
  multiSendCallOnly: true,
  allowanceModule: true,
};

const TRANSPARENCY_LEGAL_BODY_KEYS: Record<keyof TransparencyLegalBody, true> = {
  agentId: true,
  publicId: true,
  legalBody: true,
  chainId: true,
  legalName: true,
  filingNumber: true,
  jurisdiction: true,
  entityType: true,
  source: true,
  environment: true,
  standing: true,
  linkedSince: true,
  links: true,
};

/** `GET /legal-body-orders/grant-form`, where the agreement takes a grant: the other arm is
 *  `{ takesGrant: false }` alone. */
const GRANT_FORM_KEYS: Record<keyof Extract<GrantFormView, { takesGrant: true }>, true> = {
  takesGrant: true,
  text: true,
  schema: true,
  amountMax: true,
  heavyActModes: true,
  notice: true,
  words: true,
};

/** A grant as a door shows it: the preview's, and the order's. */
const GRANT_VIEW_KEYS: Record<keyof GrantView, true> = {
  number: true,
  version: true,
  digest: true,
  wording: true,
  choices: true,
  scheduleA: true,
};

/** `GET /legal-body-orders/:id/grant-safety`. */
const GRANT_SAFETY_VIEW_KEYS: Record<keyof GrantSafetyView, true> = {
  needed: true,
  presence: true,
  notice: true,
  ready: true,
};

/** The notice to the recorded email address in that answer. */
const GRANT_SAFETY_NOTICE_KEYS: Record<keyof GrantSafetyView["notice"], true> = {
  required: true,
  address: true,
  status: true,
  sentAt: true,
  delivery: true,
};

/** The presence check in that answer. */
const GRANT_SAFETY_PRESENCE_KEYS: Record<keyof GrantSafetyView["presence"], true> = {
  required: true,
  enrolled: true,
  admitted: true,
  status: true,
  passedAt: true,
  validUntil: true,
};

/** `POST /legal-body-orders/:id/presence`. */
const PRESENCE_REQUEST_ANSWER_KEYS: Record<keyof PresenceRequestAnswer, true> = {
  checkId: true,
  connectorURI: true,
  expiresAt: true,
  admitted: true,
};

/** `GET /legal-body-orders/:id/presence/:checkId`. */
const PRESENCE_CHECK_STATUS_KEYS: Record<keyof PresenceCheckStatus, true> = {
  status: true,
  code: true,
  message: true,
  passedAt: true,
  validUntil: true,
};

/** `GET /guardian-email?orderId=<id>`. */
const GUARDIAN_EMAIL_VIEW_KEYS: Record<keyof GuardianEmailView, true> = {
  email: true,
  recordedAt: true,
  alsoNotifiedUntil: true,
  proposed: true,
};

/** `PUT /guardian-email`, for an address it recorded. */
const RECORDED_GUARDIAN_EMAIL_KEYS: Record<keyof RecordedGuardianEmail, true> = {
  email: true,
  recordedAt: true,
  alsoNotifiedUntil: true,
};

const GUARDIAN_IDENTITY_VIEW_KEYS: Record<keyof IdentityView, true> = {
  required: true,
  automatic: true,
  state: true,
  firstName: true,
  lastName: true,
  verifiedAt: true,
  expiresAt: true,
};

/** The open session: the other arm is `{ status: "none" }`. */
type OpenSessionView = Extract<SessionView, { status: "open" }>;

const IDENTITY_SESSION_VIEW_KEYS: Record<keyof OpenSessionView, true> = {
  status: true,
  sessionId: true,
  startedAt: true,
  attemptsLeft: true,
  lastErrorCode: true,
  reading: true,
  held: true,
};

// ---------------------------------------------------------------------------------------------
// The interface's lists, read as text.
// ---------------------------------------------------------------------------------------------

/** The text between `export const NAME = [` and the `] as const` that closes it. */
function interfaceListBody(name: string, file: string = INTERFACE_TYPES): string {
  const source = readFileSync(file, "utf8");
  const opening = `export const ${name} = [`;
  const start = source.indexOf(opening);
  expect(start, `${name} must exist in ${file}`).toBeGreaterThan(-1);
  expect(source.indexOf(opening, start + 1), `${name} must be declared once`).toBe(-1);
  const end = source.indexOf("] as const", start);
  expect(end, `${name} must close with "] as const"`).toBeGreaterThan(start);
  return source.slice(start + opening.length, end);
}

/** The quoted words of an interface list, in their order. */
function interfaceList(name: string, file: string = INTERFACE_TYPES): string[] {
  return [...interfaceListBody(name, file).matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1] ?? "");
}

/** The `{ name, type }` entries of an interface list, in their order. */
function interfaceFields(name: string): { name: string; type: string }[] {
  return [
    ...interfaceListBody(name).matchAll(
      /\{\s*name:\s*"([A-Za-z0-9_]+)",\s*type:\s*"([A-Za-z0-9_]+)",?\s*\}/g,
    ),
  ].map((m) => ({ name: m[1] ?? "", type: m[2] ?? "" }));
}

/**
 * The value of `export const NAME = <literal>;` in the interface's identity check module: a quoted
 * string, or a number written as integer literals multiplied together (`90 * 86_400_000`).
 * Anything else fails, so a value the guard cannot read is never passed over.
 */
function interfaceConstant(name: string): string | number {
  const source = readFileSync(INTERFACE_IDENTITY_CHECK, "utf8");
  const opening = `export const ${name} = `;
  const start = source.indexOf(opening);
  expect(start, `${name} must exist in ${INTERFACE_IDENTITY_CHECK}`).toBeGreaterThan(-1);
  expect(source.indexOf(opening, start + 1), `${name} must be declared once`).toBe(-1);
  const end = source.indexOf(";", start);
  const literal = source.slice(start + opening.length, end).trim();
  const quoted = /^"([^"\\]*)"$/.exec(literal);
  if (quoted) return quoted[1] ?? "";
  const factors = literal.split("*").map((part) => part.trim());
  for (const factor of factors)
    expect(factor, `${name} = ${literal}: a string or integers multiplied`).toMatch(/^\d[\d_]*$/);
  return factors.reduce((product, factor) => product * Number(factor.replace(/_/g, "")), 1);
}

/** Compared sorted, so a duplicate on either side fails too. */
const sorted = (words: Iterable<string>): string[] => [...words].sort();

test("the interface's types module is where this guard expects it", () => {
  // If this fails the module moved, and the assertions below would fail for the wrong reason.
  expect(existsSync(INTERFACE_TYPES), INTERFACE_TYPES).toBe(true);
  expect(existsSync(INTERFACE_IDENTITY_CHECK), INTERFACE_IDENTITY_CHECK).toBe(true);
});

describe("each union the interface copies has exactly this backend's members", () => {
  const unions: [list: string, backend: Record<string, true>][] = [
    ["VERIFICATION_STATES", VERIFICATION_STATES],
    ["CHECK_REASON_CODES", CHECK_REASON_CODES],
    ["BINDING_STATES", BINDING_STATES],
    ["LAPSE_REASONS", LAPSE_REASONS],
    ["ABANDON_REASONS", ABANDON_REASONS],
    ["BROKEN_REASONS", BROKEN_REASONS],
    ["STANDINGS", STANDINGS],
    ["FILING_STATUSES", FILING_STATUSES],
    ["GUARDIAN_IDENTITY_STATES", GUARDIAN_IDENTITY_STATES],
    ["IDENTITY_SESSION_HOLDS", IDENTITY_SESSION_HOLDS],
    ["POT_BLOCK_STATES", POT_BLOCK_STATES],
    ["GRANT_NOTICE_STATES", GRANT_NOTICE_STATES],
    ["GRANT_SAFETY_NOTICE_STATUSES", GRANT_SAFETY_NOTICE_STATUSES],
    ["GRANT_SAFETY_PRESENCE_STATUSES", GRANT_SAFETY_PRESENCE_STATUSES],
    ["PRESENCE_CHECK_STATUSES", PRESENCE_CHECK_STATUSES],
  ];
  test.each(unions)("%s", (list, backend) => {
    expect(sorted(interfaceList(list))).toEqual(sorted(Object.keys(backend)));
  });
});

describe("each view the interface copies has exactly this backend's keys", () => {
  const views: [list: string, backend: Record<string, true>][] = [
    ["LEGAL_BODY_ORDER_VIEW_KEYS", ORDER_VIEW_KEYS],
    ["BINDING_VIEW_KEYS", BINDING_VIEW_KEYS],
    ["LEGAL_BODY_CONFIG_KEYS", LEGAL_BODY_CONFIG_KEYS],
    ["STATEMENT_MESSAGE_ANSWER_KEYS", STATEMENT_MESSAGE_ANSWER_KEYS],
    ["LEGAL_BODY_AGREEMENT_KEYS", LEGAL_BODY_AGREEMENT_KEYS],
    ["GUARDIAN_NOTICE_KEYS", GUARDIAN_NOTICE_KEYS],
    ["GUARDIAN_RESIDENCE_VIEW_KEYS", GUARDIAN_RESIDENCE_VIEW_KEYS],
    ["RESIDENCE_WORDING_KEYS", RESIDENCE_WORDING_KEYS],
    ["DECLARED_RESIDENCE_KEYS", DECLARED_RESIDENCE_KEYS],
    ["DECLARED_RESIDENCE_ANSWER_KEYS", DECLARED_RESIDENCE_ANSWER_KEYS],
    ["LINK_MESSAGE_RESULT_KEYS", LINK_MESSAGE_RESULT_KEYS],
    ["TRANSPARENCY_LEGAL_BODY_KEYS", TRANSPARENCY_LEGAL_BODY_KEYS],
    ["GUARDIAN_IDENTITY_VIEW_KEYS", GUARDIAN_IDENTITY_VIEW_KEYS],
    ["IDENTITY_SESSION_VIEW_KEYS", IDENTITY_SESSION_VIEW_KEYS],
    ["POT_BIRTH_NOTE_KEYS", POT_BIRTH_NOTE_KEYS],
    ["ORDER_POT_VIEW_KEYS", ORDER_POT_VIEW_KEYS],
    ["POT_BIRTH_KEYS", POT_BIRTH_KEYS],
    ["GRANT_NOTICE_VIEW_KEYS", GRANT_NOTICE_VIEW_KEYS],
    ["GRANT_NOTICE_GRANT_KEYS", GRANT_NOTICE_GRANT_KEYS],
    ["GRANT_FORM_KEYS", GRANT_FORM_KEYS],
    ["GRANT_VIEW_KEYS", GRANT_VIEW_KEYS],
    ["GRANT_SAFETY_VIEW_KEYS", GRANT_SAFETY_VIEW_KEYS],
    ["GRANT_SAFETY_NOTICE_KEYS", GRANT_SAFETY_NOTICE_KEYS],
    ["GUARDIAN_EMAIL_VIEW_KEYS", GUARDIAN_EMAIL_VIEW_KEYS],
    ["RECORDED_GUARDIAN_EMAIL_KEYS", RECORDED_GUARDIAN_EMAIL_KEYS],
    ["GRANT_SAFETY_PRESENCE_KEYS", GRANT_SAFETY_PRESENCE_KEYS],
    ["PRESENCE_REQUEST_ANSWER_KEYS", PRESENCE_REQUEST_ANSWER_KEYS],
    ["PRESENCE_CHECK_STATUS_KEYS", PRESENCE_CHECK_STATUS_KEYS],
  ];
  test.each(views)("%s", (list, backend) => {
    expect(sorted(interfaceList(list))).toEqual(sorted(Object.keys(backend)));
  });
});

test("the interface's link fields are this backend's, by name and type, in order", () => {
  // The order is the contract's type string: a field moved changes the digest a wallet signs.
  expect(interfaceFields("LINK_FIELDS")).toEqual(
    LINK_FIELDS.map(({ name, type }) => ({ name, type })),
  );
});

test("the interface's adoption fields are this backend's, by name and type, in order", () => {
  // The six fields of the adoption a text without words is adopted with.
  expect(interfaceFields("ADOPTION_FIELDS")).toEqual(
    ADOPTION_FIELDS.map(({ name, type }) => ({ name, type })),
  );
});

test("the interface's Charter adoption fields are this backend's, by name and type, in order", () => {
  // The seven fields of the adoption in words: the words first, then the six above.
  expect(interfaceFields("CHARTER_ADOPTION_FIELDS")).toEqual(
    CHARTER_ADOPTION_FIELDS.map(({ name, type }) => ({ name, type })),
  );
});

test("the interface's grant revocation fields are this backend's, by name and type, in order", () => {
  // The order is the type string's: a field moved changes the digest a wallet signs.
  expect(interfaceFields("GRANT_REVOCATION_FIELDS")).toEqual(
    GRANT_REVOCATION_FIELDS.map(({ name, type }) => ({ name, type })),
  );
});

test("the website's ORDER_GRANT_VIEW_KEYS are the keys of the order's grant door's answer, in order", () => {
  // The door's own test pins its answer's keys in this order (legalBodyGrant.routes.test.ts).
  expect(interfaceList("ORDER_GRANT_VIEW_KEYS")).toEqual(Object.keys(ORDER_GRANT_VIEW_KEYS));
});

test("the website's keys of the two revocation doors' answers are this backend's, in order", () => {
  // The doors' own test pins both answers' keys (legalBodyGrantChange.routes.test.ts).
  expect(interfaceList("GRANT_REVOCATION_MESSAGE_KEYS")).toEqual(
    Object.keys(GRANT_REVOCATION_MESSAGE_KEYS),
  );
  expect(interfaceList("GRANT_REVOCATION_RESULT_KEYS")).toEqual(
    Object.keys(GRANT_REVOCATION_RESULT_KEYS),
  );
});

test("every start refusal the identity check card shows as served is a code with a sentence of this backend's", () => {
  // The card shows the server's own sentence for these codes and reads the residence or `/me`
  // again: a code the server does not answer with a sentence would show nothing it promised.
  const codes = [
    ...interfaceList("START_RESIDENCE_REFUSAL_CODES", INTERFACE_IDENTITY_CHECK),
    ...interfaceList("START_ACCESS_REFUSAL_CODES", INTERFACE_IDENTITY_CHECK),
  ];
  expect(codes).toHaveLength(6);
  for (const code of codes) expect(Object.keys(LEGAL_BODY_SENTENCES), code).toContain(code);
});

describe("each value the identity check card copies is this backend's", () => {
  const values: [name: string, backend: string | number][] = [
    // The provider sends the person back to `{origin}{returnPath}?identityCheck=returned`.
    ["IDENTITY_RETURN_PARAM", IDENTITY_RETURN_PARAM],
    ["IDENTITY_RETURN_VALUE", IDENTITY_RETURN_VALUE],
    // When the card offers "Renew now"; the server decides whether a renewal may start.
    ["RENEWAL_WINDOW_MS", RENEWAL_WINDOW_MS],
    // Check again and Try again wait this long after a read, or the server refuses as too soon.
    ["SYNC_MIN_INTERVAL_MS", IDENTITY_SYNC_MIN_INTERVAL_MS],
    // The browser refuses a name the server would refuse.
    ["NAME_MAX_CODE_POINTS", NAME_MAX_CODE_POINTS],
  ];
  test.each(values)("%s", (name, backend) => {
    expect(backend, `the backend's ${name} must be exported`).toBeDefined();
    expect(interfaceConstant(name)).toBe(backend);
  });
});

/**
 * The guardian ticks the pot's declaration on the website's review screen, and the server stores
 * its version: the website's copy must hold the same words and the same version, word for word.
 */
test("the website's copy holds POT_DECLARATION's text and version, word for word (interface/src/lib/legalBody/copy.ts)", () => {
  const source = readFileSync(INTERFACE_COPY, "utf8");
  const version = /export const POT_DECLARATION_VERSION = "([^"]*)";/.exec(source);
  expect(version?.[1], "POT_DECLARATION_VERSION must be exported by the copy").toBe(
    POT_DECLARATION.version,
  );
  // The pot section's tick box: the one `declaration:` key whose sentence starts "I declare".
  const declarations = [...source.matchAll(/declaration:\s*"(I declare[^"]*)"/g)].map((m) => m[1]);
  expect(declarations).toEqual([POT_DECLARATION.text]);
});

test("every server code the website's pot screens choose a next step for is one this backend answers", () => {
  // The website shows the sentence the server served; the code only decides the next step, so a
  // code it knows that the server never answers is a branch that never runs.
  const codes = interfaceList("POT_SERVER_CODES", INTERFACE_POT_STEP);
  expect(codes.length).toBeGreaterThan(0);
  for (const code of codes) expect(Object.keys(LEGAL_BODY_SENTENCES), code).toContain(code);
});

/**
 * The notice page shows its own words for a link that names no working notice (for a fragment
 * that holds no token it never asks the server): they must be the link doors' sentence, word for
 * word.
 */
test("the website's notice page says notice_not_found's sentence, word for word (interface/src/lib/legalBody/copy.ts)", () => {
  const source = readFileSync(INTERFACE_COPY, "utf8");
  const notFound = /\bnotFound:\s*"([^"]*)"/.exec(source);
  expect(notFound?.[1], "the grantNotice section must hold notFound").toBe(
    LEGAL_BODY_SENTENCES.notice_not_found,
  );
});

/**
 * The presence card says, before any request, that the Guardian's World ID check holds no session,
 * where the view says so: in the request door's own sentence for that refusal, word for word.
 */
test("the website's presence card says presence_not_enrolled's sentence, word for word (interface/src/lib/legalBody/copy.ts)", () => {
  const source = readFileSync(INTERFACE_COPY, "utf8");
  const said = [...source.matchAll(/\bnotEnrolled:\s*"([^"]*)"/g)].map((m) => m[1]);
  expect(said, "the presence section must hold notEnrolled, once").toEqual([
    LEGAL_BODY_SENTENCES.presence_not_enrolled,
  ]);
});

test("every server code the website's presence step reads the steps again after is one this backend answers", () => {
  const codes = interfaceList("PRESENCE_SERVER_CODES", INTERFACE_PRESENCE_STEP);
  expect(codes.length).toBeGreaterThan(0);
  for (const code of codes) expect(Object.keys(LEGAL_BODY_SENTENCES), code).toContain(code);
});

/**
 * The website says the access list's sentence above the flow and the agent pages, from its own
 * copy: it must be the doors' sentence, word for word, so a person reads one sentence wherever they
 * meet the list.
 */
test("the website's access line is access_by_invitation's sentence, word for word (interface/src/lib/legalBody/copy.ts)", () => {
  const source = readFileSync(INTERFACE_COPY, "utf8");
  const notListed = /\bnotListed:\s*"([^"]*)"/.exec(source);
  expect(notListed?.[1], "the access section must hold notListed").toBe(
    LEGAL_BODY_SENTENCES.access_by_invitation,
  );
});

/**
 * The residence step lists every place a declaration takes and no other: a country the website
 * lists that the door refuses would be an answer nobody can give, and one it leaves out would make
 * the list lead the answer (plan decision 3).
 */
test("the website's lists of places are the ones a declaration takes: the 249 country codes and the 51 states (interface/src/lib/legalBody/residence.ts)", () => {
  const countries = [
    ...interfaceListBody("RESIDENCE_COUNTRIES", INTERFACE_RESIDENCE).matchAll(
      /code:\s*"([A-Z]{3})"/g,
    ),
  ].map((m) => m[1] ?? "");
  expect(countries).toHaveLength(249);
  expect(sorted(countries)).toEqual(sorted(Object.values(ISO3166_ALPHA2_TO_ALPHA3)));
  const states = [
    ...interfaceListBody("US_STATES", INTERFACE_RESIDENCE).matchAll(/code:\s*"([A-Z]{2})"/g),
  ].map((m) => m[1] ?? "");
  expect(states).toHaveLength(51);
  expect(sorted(states)).toEqual(sorted(US_STATE_CODES));
});

// ---------------------------------------------------------------------------------------------
// The grant form's three fixed rules, against this backend's own check of a new order's grant.
// ---------------------------------------------------------------------------------------------

/** The website's grant form, which holds the three rules as `FIXED_RULES`. */
const INTERFACE_GRANT_FORM = join(INTERFACE_SRC, "legalBody", "grantForm.ts");

/**
 * The grant form shows three rules of a grant beside the fields they concern, in the words this
 * backend answers when one is broken: the server does not serve them. Each is read from the
 * website's `FIXED_RULES` as text (one `key: "words",` per line) and compared with the problem this
 * backend's own check of a new order's grant answers, at the field the website shows it beside,
 * for a grant that breaks that rule and no other. The amounts and the day are made up.
 */
describe("the grant form's fixed rules are this backend's words, at their fields (interface/src/lib/legalBody/grantForm.ts)", () => {
  /** A fixed clock: noon (UTC) on a made-up day. */
  const NOW_MS = Date.UTC(2026, 10, 11, 12, 0, 0);
  const TODAY = "2026-11-11";

  /** The `key: "words",` entries of the website's `FIXED_RULES`, in their order. */
  function websiteFixedRules(): Record<string, string> {
    const source = readFileSync(INTERFACE_GRANT_FORM, "utf8");
    const opening = "export const FIXED_RULES = {";
    const start = source.indexOf(opening);
    expect(start, "FIXED_RULES must exist in grantForm.ts").toBeGreaterThan(-1);
    expect(source.indexOf(opening, start + 1), "FIXED_RULES must be declared once").toBe(-1);
    const end = source.indexOf("} as const;", start);
    expect(end, 'FIXED_RULES must close with "} as const;"').toBeGreaterThan(start);
    const body = source.slice(start + opening.length, end);
    return Object.fromEntries(
      [...body.matchAll(/^\s*([A-Za-z0-9_]+): "([^"]*)",$/gm)].map((m) => [m[1] ?? "", m[2] ?? ""]),
    );
  }

  /** The refusal this backend's check answers for `raw`, read at the fixed clock. */
  function refusalOf(raw: unknown): ApiError {
    try {
      grantOfNewOrder(raw, NOW_MS);
    } catch (e) {
      if (e instanceof ApiError) return e;
      throw e;
    }
    throw new Error("the grant was not refused");
  }

  test("the website holds exactly three, and the grant each is broken from is valid", () => {
    expect(Object.keys(websiteFixedRules())).toEqual(["receivePayment", "per30Days", "endsOn"]);
    expect(() => grantOfNewOrder(structuredClone(A), NOW_MS)).not.toThrow();
  });

  const breaks: [rule: string, field: string, grant: unknown][] = [
    [
      "receivePayment",
      "acts.receivePayment.allowed",
      { ...A, acts: { ...A.acts, receivePayment: { allowed: false } } },
    ],
    [
      "per30Days",
      "acts.buy.per30Days",
      {
        ...A,
        acts: {
          ...A.acts,
          buy: { allowed: true, perAct: 200, per30Days: 199, above: "guardian_signature" },
        },
      },
    ],
    ["endsOn", "endsOn", { ...A, endsOn: TODAY }],
  ];

  test.each(breaks)(
    "%s: a grant that breaks it alone is refused at %s, in the website's words",
    (rule, field, grant) => {
      const words = websiteFixedRules()[rule];
      expect(words, `FIXED_RULES.${rule}`).toBeDefined();
      const e = refusalOf(grant);
      expect(e.code).toBe("grant_not_valid");
      expect(e.details).toEqual([{ field, problem: words }]);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// The keys of the grant form's words, against the lines, settings and counterparties the website
// reads them by.
// ---------------------------------------------------------------------------------------------

/**
 * The website names a line of the grant form by the words this backend serves for its path, a
 * setting by those served for its mode and a counterparty by those served for its value. Served
 * words that do not name each of them do not read, and the form is not drawn: no order can be
 * placed. The three groups the website reads them from, and each list it reads them by, are read
 * from `grantForm.ts` as text and compared with the keys of `grantFormWords()`: a key renamed on
 * either side fails here, rather than on a deployment where no order can be placed.
 */
describe("the grant form's words are keyed as the website reads them (interface/src/lib/legalBody/grantForm.ts)", () => {
  /** The `key: "name"` entries of the website's `ACT_LINES`, in their order. */
  function websiteActKeys(): string[] {
    const body = interfaceListBody("ACT_LINES", INTERFACE_GRANT_FORM);
    const keys = [...body.matchAll(/\bkey:\s*"([A-Za-z0-9_]+)"/g)].map((m) => m[1] ?? "");
    const entries = body.match(/\{/g)?.length ?? 0;
    expect(entries, 'ACT_LINES must hold its lines as `{ key: "name", ... }`').toBeGreaterThan(0);
    expect(keys, 'each line of ACT_LINES must name its key as `key: "name"`').toHaveLength(entries);
    return keys;
  }

  /** The quoted words of a list of the website's grant form, failing when it holds none. */
  function websiteList(name: string): string[] {
    const words = interfaceList(name, INTERFACE_GRANT_FORM);
    expect(words.length, `${name} must hold its words as quoted names`).toBeGreaterThan(0);
    return words;
  }

  test("the three groups: each read by its key", () => {
    const source = readFileSync(INTERFACE_GRANT_FORM, "utf8");
    const read = [...source.matchAll(/\bnamesOf\(served\.([A-Za-z0-9_]+),/g)].map(
      (m) => m[1] ?? "",
    );
    expect(
      read.length,
      "readWords must read each group as `namesOf(served.<key>, ...)`",
    ).toBeGreaterThan(0);
    expect(sorted(read)).toEqual(sorted(Object.keys(grantFormWords())));
  });

  test("the lines: the seven of ACT_LINES under acts, and the four of HEAVY_ACTS under heavyActs", () => {
    const paths = [
      ...websiteActKeys().map((key) => `acts.${key}`),
      ...websiteList("HEAVY_ACTS").map((act) => `heavyActs.${act}`),
    ];
    expect(sorted(paths)).toEqual(sorted(Object.keys(grantFormWords().lines)));
  });

  test("the settings: HEAVY_MODES", () => {
    expect(sorted(websiteList("HEAVY_MODES"))).toEqual(
      sorted(Object.keys(grantFormWords().settings)),
    );
  });

  test("the counterparties: COUNTERPARTY_VALUES", () => {
    expect(sorted(websiteList("COUNTERPARTY_VALUES"))).toEqual(
      sorted(Object.keys(grantFormWords().counterparties)),
    );
  });
});
