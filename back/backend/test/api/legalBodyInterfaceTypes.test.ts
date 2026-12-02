/**
 * Drift guard: the interface's copies of the legal-body views against this backend's own types.
 *
 * The interface never imports backend code, so it carries its own copy of every union and view the
 * legal-body flow reads: the order, its binding, the link message, the statement message, the
 * agreement, `/config.legalBodies`, the transparency rows, the guardian's identity record as
 * `/world-id/me` serves it and the identity check's session view. Beside each copy it keeps a
 * runtime list, its members or its keys, written `as const` so this guard has something
 * unambiguous to read. Nothing in either compiler ties the two packages together: a state added
 * here would still build and render there, with no branch for it.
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
import type { LegalBodyConfig } from "../../src/api/app";
import type { StatementMessageAnswer } from "../../src/api/routes/customerCompanies";
import { IDENTITY_SYNC_MIN_INTERVAL_MS } from "../../src/api/routes/identityCheck";
import type { LegalBodyAgreementAnswer } from "../../src/api/routes/legalBodyOrders";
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
import { ADOPTION_FIELDS } from "../../src/legalBody/adoption";
import type { VerificationState } from "../../src/legalBody/attestation";
import type { BindingView } from "../../src/legalBody/binding";
import type { FilingStatus } from "../../src/legalBody/filings";
import { LINK_FIELDS } from "../../src/legalBody/link";
import type { LinkMessageResult } from "../../src/legalBody/linkDoor";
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
  BindingState,
  BrokenReason,
  LapseReason,
} from "../../src/persistence/legalBodyRepository";

const INTERFACE_SRC = join(import.meta.dirname, "..", "..", "..", "..", "interface", "src", "lib");
const INTERFACE_TYPES = join(INTERFACE_SRC, "api", "types.ts");
/** The website's copy, and the pot screens' view model. */
const INTERFACE_COPY = join(INTERFACE_SRC, "legalBody", "copy.ts");
const INTERFACE_POT_STEP = join(INTERFACE_SRC, "legalBody", "safePotStep.ts");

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
  brokenReason: true,
  revoked: true,
  supersededBy: true,
  replacedBy: true,
  companyName: true,
  adoptedAt: true,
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
  identityRequired: true,
  identityCheckAutomatic: true,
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
    ["BROKEN_REASONS", BROKEN_REASONS],
    ["STANDINGS", STANDINGS],
    ["FILING_STATUSES", FILING_STATUSES],
    ["GUARDIAN_IDENTITY_STATES", GUARDIAN_IDENTITY_STATES],
    ["IDENTITY_SESSION_HOLDS", IDENTITY_SESSION_HOLDS],
    ["POT_BLOCK_STATES", POT_BLOCK_STATES],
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
    ["LINK_MESSAGE_RESULT_KEYS", LINK_MESSAGE_RESULT_KEYS],
    ["TRANSPARENCY_LEGAL_BODY_KEYS", TRANSPARENCY_LEGAL_BODY_KEYS],
    ["GUARDIAN_IDENTITY_VIEW_KEYS", GUARDIAN_IDENTITY_VIEW_KEYS],
    ["IDENTITY_SESSION_VIEW_KEYS", IDENTITY_SESSION_VIEW_KEYS],
    ["POT_BIRTH_NOTE_KEYS", POT_BIRTH_NOTE_KEYS],
    ["ORDER_POT_VIEW_KEYS", ORDER_POT_VIEW_KEYS],
    ["POT_BIRTH_KEYS", POT_BIRTH_KEYS],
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
