/**
 * The legal-body calls, against a stubbed `fetch`.
 *
 * Every authenticated door goes through `API_URL` (the site's proxy by default) with the session's
 * bearer token. The two public reads, the by-agent record and the transparency page, go to the
 * API's own origin with no header at all: the browser is then its own caller to the public
 * limiter, and the read stays a simple cross-origin GET with nothing to preflight.
 *
 * The config module reads the environment once, when it is first imported. Each test stubs the
 * public origin to a host that differs from `API_URL`, drops the module cache and imports fresh
 * copies of what it calls, `ApiError` included, so `instanceof` compares a class with itself.
 * Every stub, of the environment and of `fetch`, is removed after its test.
 *
 * The hooks over the grant's doors and the Guardian's email address are rendered once on the
 * server, under a signed-in session and a fresh query client: their keys and options are read from
 * the client's cache, and a mutation is called through the object the hook returned.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";

// The hooks read the session's token; a signed-in session, for the hooks' tests at the end.
vi.mock("@/components/onboarding/AuthProvider", () => ({
  useAuth: () => ({ session: { token: "t", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", expiresAt: 0 } }),
}));

import { apiKeys } from "@/lib/api/keys";
import {
  useCreateLegalBodyOrderMutation,
  useGrantFormQuery,
  useGrantPreviewMutation,
  useGrantRevocationMessageMutation,
  useGrantSafetyQuery,
  useGuardianEmailQuery,
  usePresenceCheckQuery,
  useReadOrderGrantNow,
  useRecordGuardianEmailMutation,
  useRequestPresenceMutation,
  useRevokeOrderGrantMutation,
} from "@/lib/api/legalBodyHooks";
import { PRESENCE_POLL_MS } from "@/lib/legalBody/polling";
import type { PublicRead } from "@/lib/api/legalBodyClient";
import type {
  Address,
  AdoptionMessageResult,
  BindingView,
  DeclaredResidenceAnswer,
  GrantFormTaken,
  GrantSafetyView,
  GrantView,
  GuardianEmailView,
  GuardianResidenceView,
  Hex,
  IdentityCheckStarted,
  IdentityCheckSync,
  IdentitySessionView,
  LegalBodyAgreement,
  LegalBodyByAgent,
  LegalBodyOrderView,
  LinkMessageResult,
  LinkRefusal,
  LinkTypedDataWire,
  OrderGrantView,
  OrderPotView,
  PresenceCheckStatus,
  PresenceRequestAnswer,
  RecordedGuardianEmail,
  StatementMessageAnswer,
  TransparencyView,
} from "@/lib/api/types";

/** An invented host: the public origin as an operator would set it, with a trailing slash. */
const PUBLIC_ORIGIN = "https://api.example.test";
const TOKEN = "session-token-for-tests";

/** The testnet factory, anvil's first account as the guardian, the live test body. */
const FACTORY: Address = "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456";
const GUARDIAN: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const BODY: Address = "0x5969B48ff7A3a4c6689366a9a6D7AA24b0C4b5EE";
const AGENT = "897126";
const SIGNATURE: Hex = `0x${"11".repeat(65)}`;
const TX_HASH: Hex = `0x${"cd".repeat(32)}`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** Fresh modules under a public origin that is not `API_URL`. */
async function load() {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_API_URL", undefined);
  vi.stubEnv("NEXT_PUBLIC_PUBLIC_API_ORIGIN", `${PUBLIC_ORIGIN}/`);
  const config = await import("@/lib/api/config");
  const calls = await import("@/lib/api/legalBodyClient");
  const client = await import("@/lib/api/client");
  const { ApiError } = await import("@/lib/api/types");
  return {
    API_URL: config.API_URL,
    PUBLIC_API_ORIGIN: config.PUBLIC_API_ORIGIN,
    calls,
    client,
    ApiError,
  };
}

type Seen = { url: string; init: RequestInit };

/** Installs a `fetch` that records each request and answers with `answer()`. */
function stubFetch(answer: () => Response | Promise<Response>): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      seen.push({ url: String(url), init });
      return answer();
    }),
  );
  return seen;
}

/** Installs a `fetch` that throws `error` instead of answering. */
function stubFetchThrowing(error: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw error;
    }),
  );
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function headersOf(seen: Seen): Headers {
  return new Headers(seen.init.headers);
}

function bodyOf(seen: Seen): unknown {
  return seen.init.body === undefined ? undefined : JSON.parse(String(seen.init.body));
}

/** An order view: a draft unless the overrides say otherwise. */
const view = (over: Partial<LegalBodyOrderView> = {}): LegalBodyOrderView => ({
  id: "ord_1",
  publicId: "pub_1",
  companyId: "co_a",
  state: "draft",
  chainId: 5042002,
  factory: FACTORY,
  guardian: GUARDIAN,
  amendmentDelay: 172_800,
  agreement: { hash: `0x${"ab".repeat(32)}`, version: 1 },
  agentId: null,
  identityOwner: null,
  bodyAddress: null,
  linkDeadline: null,
  createTxHash: null,
  deployedAt: null,
  pointerSeenAt: null,
  createdAt: "2026-10-15T09:00:00.000Z",
  lapseReason: null,
  brokenReason: null,
  revoked: false,
  supersededBy: null,
  replacedBy: null,
  companyName: "Example Test Holdings LLC",
  ...over,
});

const RESERVED = view({
  state: "reserved",
  agentId: AGENT,
  identityOwner: GUARDIAN,
  linkDeadline: 1_760_522_400,
});
const DEPLOYED = view({
  ...RESERVED,
  state: "deployed",
  bodyAddress: BODY,
  createTxHash: TX_HASH,
  deployedAt: 1_760_519_000,
});

const LINK_MESSAGE: LinkTypedDataWire["message"] = {
  agentId: AGENT,
  guardian: GUARDIAN,
  amendmentDelay: "172800",
  operatingAgreementHash: `0x${"ab".repeat(32)}`,
  deadline: "1760522400",
};

const BINDING: BindingView = {
  state: "deployed",
  agentId: AGENT,
  bodyAddress: BODY,
  intent: { action: "setLegalBodyPointer", agentId: AGENT, body: BODY, chainId: 5042002 },
  pointerSeenAt: null,
  nextCheckAt: 1_760_519_060_000,
  brokenReason: null,
  revoked: false,
  supersededBy: null,
  replacedBy: null,
};

const AGREEMENT: LegalBodyAgreement = {
  termsDoc: "terms",
  manifest: "{}",
  manifestHash: `0x${"ab".repeat(32)}`,
  textId: "operating-agreement",
  textVersion: "1",
  textStatus: "draft",
};

const STATEMENT_INPUT = { companyName: "Example Test Holdings LLC", filingNumber: "TEST-0001" };

/** Only the parts of the answers these calls pass through untouched. */
const STATEMENT_ANSWER = {
  typedData: { primaryType: "StatementOfAuthority" },
  wordingVersion: "1",
  textStatus: "draft",
} as unknown as StatementMessageAnswer;
const LINK_MESSAGE_ANSWER = {
  typedData: { primaryType: "LegalBodyLink", message: LINK_MESSAGE },
  identityOwner: GUARDIAN,
  deadline: 1_760_522_400,
} as unknown as LinkMessageResult;

/** The pot of V3 with salt 1, as the note door answers it. */
const POT_VIEW: OrderPotView = {
  address: "0x4A13bC20E8596009CA37B897Aaf654C5e0b8e87D",
  onRecord: true,
  declaredAt: 1_764_000_000,
  birth: {
    saltNonce: "1",
    agentWallet: "0x2dDcf8da463526614b9FA5E87Db259a3Bf06667C",
    ceilingUnits: "50000000",
  },
};
const POT_NOTE = {
  address: POT_VIEW.address,
  saltNonce: "1",
  ceilingUnits: "50000000",
  agentWallet: POT_VIEW.birth.agentWallet,
  declarationVersion: "pot-declaration-1",
};
/** The order's grant, as its door answers. The Schedule A is made up: the call passes it through. */
const GRANT: OrderGrantView = {
  grant: {
    number: 1,
    version: 1,
    digest: `0x${"9a".repeat(32)}`,
    wording: "wording-for-tests",
    scheduleA: "Grant 1, version 1. A made-up Schedule A for this test.",
    choices: {
      acts: {
        buy: { allowed: true, perAct: 50, per30Days: 200, above: "not_allowed" },
        pay: { allowed: false },
        engageContractor: { allowed: true, perAct: 100, per30Days: 150, above: "guardian_signature" },
      },
      endsOn: null,
    },
  },
  revokedAt: null,
  ended: false,
};

/** Where the Guardian lives, as the residence doors answer it. */
const RESIDENCE: GuardianResidenceView = {
  required: true,
  wording: {
    id: "guardian-residence-declaration",
    version: "2026-12-draft-1",
    status: "draft",
    question: "Where do you live?",
    help: "Choose the country where you have your home.",
    statement: "I live in the country that I have chosen here.",
  },
  guardianNotice: { id: "guardian-privacy-notice", version: "2026-12-draft-2", status: "draft", text: "Notice." },
  declared: null,
};
const DECLARED: DeclaredResidenceAnswer = {
  country: "USA",
  region: "TX",
  declaredAt: 1_796_000_000_000,
  served: true,
  held: false,
  sentence: null,
};
const DECLARATION = { country: "USA", region: "TX", wordingVersion: "2026-12-draft-1" };
const ADOPTION = { issuedAt: "1796000000", signature: SIGNATURE };
const ADOPTION_MESSAGE = {
  typedData: { primaryType: "OperatingAgreementAdoption" },
  issuedAt: "1796000000",
} as unknown as AdoptionMessageResult;

/** The grant's doors, as they answer. Every id, text and amount here is made up for these tests:
 *  the calls pass them through untouched. */
const GRANT_FORM: GrantFormTaken = {
  takesGrant: true,
  text: { id: "agreement-for-tests", version: "test-1", status: "draft" },
  schema: "grant-schema-for-tests/1",
  amountMax: 1_000,
  heavyActModes: { employ: ["not_allowed", "guardian_signature"] },
  notice: null,
};
const GRANT_INPUT = {
  acts: { buy: { allowed: true, perAct: 10, per30Days: 20, above: "not_allowed" } },
  endsOn: null,
};
const GRANT_VIEW: GrantView = {
  number: 1,
  version: 1,
  digest: `0x${"ef".repeat(32)}`,
  wording: "schedule-a-for-tests",
  choices: GRANT_INPUT,
  scheduleA: "Schedule A, made up for this test.",
};
/** The two doors of a grant's revocation, as they answer. The words, the time and the grant are
 *  made up for these tests: the calls pass them through untouched. */
const REVOCATION = { issuedAt: "1796000000", signature: SIGNATURE };
const REVOCATION_MESSAGE = {
  typedData: {
    primaryType: "GrantRevocation",
    message: { statement: "Words of a revocation, made up for this test." },
  },
  issuedAt: "1796000000",
  from: GRANT_VIEW,
};
const REVOKED_AT = 1_796_000_001;
const GRANT_SAFETY: GrantSafetyView = {
  needed: true,
  presence: { required: false, enrolled: false, admitted: false, status: "none", passedAt: null, validUntil: null },
  notice: { required: true, address: "recorded", status: "queued", sentAt: null, delivery: null },
  ready: false,
};
/** An address on a domain reserved for tests. */
const GUARDIAN_EMAIL = "guardian@example.test";
const EMAIL_VIEW: GuardianEmailView = {
  email: null,
  recordedAt: null,
  alsoNotifiedUntil: null,
  proposed: GUARDIAN_EMAIL,
};
const RECORDED_EMAIL: RecordedGuardianEmail = {
  email: GUARDIAN_EMAIL,
  recordedAt: 1_796_000_000,
  alsoNotifiedUntil: null,
};

/** A presence check as the two doors answer it: made-up id, link and times. */
const CHECK_ID = "4c0f3a39-1d0e-4f5a-9b7e-made0up00001";
const PRESENCE_OPENED: PresenceRequestAnswer = {
  checkId: CHECK_ID,
  connectorURI: "https://world.example.test/verify?t=made-up&i=made-up-request",
  expiresAt: 1_796_000_300,
  admitted: false,
};
/** The same door's answer for an account Novi Corpus admits without World ID: passed at once, no
 *  link. */
const PRESENCE_ADMITTED: PresenceRequestAnswer = {
  checkId: CHECK_ID,
  connectorURI: null,
  expiresAt: 1_796_000_300,
  admitted: true,
};
const PRESENCE_PASSED: PresenceCheckStatus = {
  status: "passed",
  code: null,
  message: null,
  passedAt: 1_796_000_040,
  validUntil: 1_796_000_940,
};

type Calls = Awaited<ReturnType<typeof load>>["calls"];

/** One row per authenticated door: what is called, what must leave, and what comes back. */
type DoorCase = {
  name: string;
  call: (c: Calls) => Promise<unknown>;
  method: "GET" | "POST" | "PUT";
  path: string;
  /** The JSON body sent, or `undefined` for a door that reads none. */
  body: unknown;
  answer: () => Response;
  result: unknown;
};

const DOORS: DoorCase[] = [
  {
    name: "requestStatementMessage",
    call: (c) => c.requestStatementMessage(TOKEN, STATEMENT_INPUT),
    method: "POST",
    path: "/companies/customer/statement-message",
    body: STATEMENT_INPUT,
    answer: () => json(200, STATEMENT_ANSWER),
    result: STATEMENT_ANSWER,
  },
  {
    name: "createCustomerCompany",
    call: (c) =>
      c.createCustomerCompany(TOKEN, {
        ...STATEMENT_INPUT,
        issuedAt: "1760519000",
        signature: SIGNATURE,
      }),
    method: "POST",
    path: "/companies/customer",
    body: { ...STATEMENT_INPUT, issuedAt: "1760519000", signature: SIGNATURE },
    answer: () => json(201, { companyId: "co_a" }),
    result: { companyId: "co_a" },
  },
  {
    name: "abandonCompany",
    call: (c) => c.abandonCompany(TOKEN, "co_a"),
    method: "POST",
    path: "/companies/co_a/abandon",
    body: undefined,
    answer: () => new Response(null, { status: 204 }),
    result: undefined,
  },
  {
    name: "listLegalBodyOrders",
    call: (c) => c.listLegalBodyOrders(TOKEN),
    method: "GET",
    path: "/legal-body-orders",
    body: undefined,
    answer: () => json(200, { orders: [view()] }),
    result: { orders: [view()] },
  },
  {
    name: "createLegalBodyOrder",
    call: (c) => c.createLegalBodyOrder(TOKEN, "co_a"),
    method: "POST",
    path: "/legal-body-orders",
    body: { companyId: "co_a" },
    answer: () => json(201, view()),
    result: view(),
  },
  {
    name: "getLegalBodyOrder",
    call: (c) => c.getLegalBodyOrder(TOKEN, "ord_1"),
    method: "GET",
    path: "/legal-body-orders/ord_1",
    body: undefined,
    answer: () => json(200, RESERVED),
    result: RESERVED,
  },
  {
    name: "getLegalBodyAgreement",
    call: (c) => c.getLegalBodyAgreement(TOKEN, "ord_1"),
    method: "GET",
    path: "/legal-body-orders/ord_1/agreement",
    body: undefined,
    answer: () => json(200, AGREEMENT),
    result: AGREEMENT,
  },
  {
    name: "abandonLegalBodyOrder",
    call: (c) => c.abandonLegalBodyOrder(TOKEN, "ord_1"),
    method: "POST",
    path: "/legal-body-orders/ord_1/abandon",
    body: undefined,
    answer: () => json(200, view({ state: "abandoned" })),
    result: view({ state: "abandoned" }),
  },
  {
    name: "requestLinkMessage with a lifetime",
    call: (c) => c.requestLinkMessage(TOKEN, "ord_1", { agentId: AGENT, ttlSeconds: 21_600 }),
    method: "POST",
    path: "/legal-body-orders/ord_1/link-message",
    body: { agentId: AGENT, ttlSeconds: 21_600 },
    answer: () => json(200, LINK_MESSAGE_ANSWER),
    result: LINK_MESSAGE_ANSWER,
  },
  {
    name: "requestLinkMessage without one",
    call: (c) => c.requestLinkMessage(TOKEN, "ord_1", { agentId: AGENT }),
    method: "POST",
    path: "/legal-body-orders/ord_1/link-message",
    body: { agentId: AGENT },
    answer: () => json(200, LINK_MESSAGE_ANSWER),
    result: LINK_MESSAGE_ANSWER,
  },
  {
    name: "submitLink",
    call: (c) => c.submitLink(TOKEN, "ord_1", { message: LINK_MESSAGE, signature: SIGNATURE }),
    method: "POST",
    path: "/legal-body-orders/ord_1/link",
    body: { message: LINK_MESSAGE, signature: SIGNATURE },
    answer: () => json(200, DEPLOYED),
    result: { status: 200, body: DEPLOYED },
  },
  {
    name: "getBinding",
    call: (c) => c.getBinding(TOKEN, "ord_1"),
    method: "GET",
    path: "/legal-body-orders/ord_1/binding",
    body: undefined,
    answer: () => json(200, BINDING),
    result: BINDING,
  },
  {
    name: "refreshBinding",
    call: (c) => c.refreshBinding(TOKEN, "ord_1"),
    method: "POST",
    path: "/legal-body-orders/ord_1/binding/refresh",
    body: undefined,
    answer: () => json(200, BINDING),
    result: BINDING,
  },
  {
    name: "requestGasSeed",
    call: (c) => c.requestGasSeed(TOKEN, "ord_1"),
    method: "POST",
    path: "/legal-body-orders/ord_1/gas-seed",
    body: undefined,
    answer: () => json(200, { status: "sent", txHash: TX_HASH }),
    result: { status: "sent", txHash: TX_HASH },
  },
  {
    name: "getOrderPot",
    call: (c) => c.getOrderPot(TOKEN, "ord_1"),
    method: "GET",
    path: "/legal-body-orders/ord_1/pot",
    body: undefined,
    answer: () => json(200, { pot: POT_VIEW }),
    result: { pot: POT_VIEW },
  },
  {
    name: "declareOrderPot, the five fields and no other",
    // A field the caller adds never leaves: the door takes these five and no other.
    call: (c) =>
      c.declareOrderPot(TOKEN, "ord_1", { ...POT_NOTE, extra: "x" } as typeof POT_NOTE),
    method: "POST",
    path: "/legal-body-orders/ord_1/pot",
    body: POT_NOTE,
    answer: () => json(200, POT_VIEW),
    result: POT_VIEW,
  },
  {
    name: "takePotOffRecord",
    call: (c) => c.takePotOffRecord(TOKEN, "ord_1"),
    method: "POST",
    path: "/legal-body-orders/ord_1/pot/off-record",
    body: undefined,
    answer: () => json(200, { ...POT_VIEW, onRecord: false }),
    result: { ...POT_VIEW, onRecord: false },
  },
  {
    name: "getGuardianResidence",
    call: (c) => c.getGuardianResidence(TOKEN),
    method: "GET",
    path: "/guardian-residence",
    body: undefined,
    answer: () => json(200, RESIDENCE),
    result: RESIDENCE,
  },
  {
    name: "declareGuardianResidence where the notice is shown: the four fields and no other",
    call: (c) =>
      c.declareGuardianResidence(TOKEN, {
        ...DECLARATION,
        guardianNoticeVersion: "2026-12-draft-2",
        extra: "x",
      } as Parameters<Calls["declareGuardianResidence"]>[1]),
    method: "POST",
    path: "/guardian-residence",
    body: { ...DECLARATION, guardianNoticeVersion: "2026-12-draft-2" },
    answer: () => json(200, DECLARED),
    result: DECLARED,
  },
  {
    name: "declareGuardianResidence where it is not: no notice version",
    call: (c) => c.declareGuardianResidence(TOKEN, { country: "GBR", region: null, wordingVersion: "2026-12-draft-1" }),
    method: "POST",
    path: "/guardian-residence",
    body: { country: "GBR", region: null, wordingVersion: "2026-12-draft-1" },
    answer: () => json(200, { ...DECLARED, country: "GBR", region: null }),
    result: { ...DECLARED, country: "GBR", region: null },
  },
  {
    name: "adoptionMessage without the notice: no body, as before",
    call: (c) => c.adoptionMessage(TOKEN, "ord_1"),
    method: "POST",
    path: "/legal-body-orders/ord_1/adoption-message",
    body: undefined,
    answer: () => json(200, ADOPTION_MESSAGE),
    result: ADOPTION_MESSAGE,
  },
  {
    name: "adoptionMessage with the notice: its version and nothing else",
    call: (c) =>
      c.adoptionMessage(TOKEN, "ord_1", {
        guardianNoticeVersion: "2026-12-draft-2",
        extra: "x",
      } as { guardianNoticeVersion: string }),
    method: "POST",
    path: "/legal-body-orders/ord_1/adoption-message",
    body: { guardianNoticeVersion: "2026-12-draft-2" },
    answer: () => json(200, ADOPTION_MESSAGE),
    result: ADOPTION_MESSAGE,
  },
  {
    name: "adoptOrder without the notice: the two fields",
    call: (c) => c.adoptOrder(TOKEN, "ord_1", ADOPTION),
    method: "POST",
    path: "/legal-body-orders/ord_1/adoption",
    body: ADOPTION,
    answer: () => json(200, { adoptedAt: 1_796_000_001 }),
    result: { adoptedAt: 1_796_000_001 },
  },
  {
    name: "adoptOrder with the notice: the three fields and no other",
    call: (c) =>
      c.adoptOrder(TOKEN, "ord_1", {
        ...ADOPTION,
        guardianNoticeVersion: "2026-12-draft-2",
        extra: "x",
      } as Parameters<Calls["adoptOrder"]>[2]),
    method: "POST",
    path: "/legal-body-orders/ord_1/adoption",
    body: { ...ADOPTION, guardianNoticeVersion: "2026-12-draft-2" },
    answer: () => json(200, { adoptedAt: 1_796_000_001 }),
    result: { adoptedAt: 1_796_000_001 },
  },
  {
    name: "getOrderGrant",
    call: (c) => c.getOrderGrant(TOKEN, "ord_1"),
    method: "GET",
    path: "/legal-body-orders/ord_1/grant",
    body: undefined,
    answer: () => json(200, GRANT),
    result: GRANT,
  },
  {
    name: "getGrantForm",
    call: (c) => c.getGrantForm(TOKEN),
    method: "GET",
    path: "/legal-body-orders/grant-form",
    body: undefined,
    answer: () => json(200, GRANT_FORM),
    result: GRANT_FORM,
  },
  {
    name: "previewGrant: the grant under its key",
    call: (c) => c.previewGrant(TOKEN, GRANT_INPUT),
    method: "POST",
    path: "/legal-body-orders/grant-preview",
    body: { grant: GRANT_INPUT },
    answer: () => json(200, { grant: GRANT_VIEW }),
    result: { grant: GRANT_VIEW },
  },
  {
    name: "createLegalBodyOrder with a grant: the company and the grant",
    call: (c) => c.createLegalBodyOrder(TOKEN, "co_a", GRANT_INPUT),
    method: "POST",
    path: "/legal-body-orders",
    body: { companyId: "co_a", grant: GRANT_INPUT },
    answer: () => json(201, view()),
    result: view(),
  },
  {
    name: "getGrantSafety",
    call: (c) => c.getGrantSafety(TOKEN, "ord_1"),
    method: "GET",
    path: "/legal-body-orders/ord_1/grant-safety",
    body: undefined,
    answer: () => json(200, GRANT_SAFETY),
    result: GRANT_SAFETY,
  },
  {
    name: "getGuardianEmail: the order's id in the query",
    call: (c) => c.getGuardianEmail(TOKEN, "lb_1"),
    method: "GET",
    path: "/guardian-email?orderId=lb_1",
    body: undefined,
    answer: () => json(200, EMAIL_VIEW),
    result: EMAIL_VIEW,
  },
  {
    name: "recordGuardianEmail: the address and nothing else",
    call: (c) => c.recordGuardianEmail(TOKEN, GUARDIAN_EMAIL),
    method: "PUT",
    path: "/guardian-email",
    body: { email: GUARDIAN_EMAIL },
    answer: () => json(200, RECORDED_EMAIL),
    result: RECORDED_EMAIL,
  },
  {
    name: "requestPresenceCheck without the notice: no body",
    call: (c) => c.requestPresenceCheck(TOKEN, "ord_1"),
    method: "POST",
    path: "/legal-body-orders/ord_1/presence",
    body: undefined,
    answer: () => json(200, PRESENCE_OPENED),
    result: PRESENCE_OPENED,
  },
  {
    name: "requestPresenceCheck with the notice: its version and nothing else",
    call: (c) =>
      c.requestPresenceCheck(TOKEN, "ord_1", {
        guardianNoticeVersion: "2026-12-draft-2",
        extra: "x",
      } as { guardianNoticeVersion: string }),
    method: "POST",
    path: "/legal-body-orders/ord_1/presence",
    body: { guardianNoticeVersion: "2026-12-draft-2" },
    answer: () => json(200, PRESENCE_OPENED),
    result: PRESENCE_OPENED,
  },
  {
    name: "requestPresenceCheck for an account Novi Corpus admits without World ID: the answer passed through, no link and admitted",
    call: (c) => c.requestPresenceCheck(TOKEN, "ord_1"),
    method: "POST",
    path: "/legal-body-orders/ord_1/presence",
    body: undefined,
    answer: () => json(200, PRESENCE_ADMITTED),
    result: PRESENCE_ADMITTED,
  },
  {
    name: "getPresenceCheck: the check's id in the path",
    call: (c) => c.getPresenceCheck(TOKEN, "ord_1", CHECK_ID),
    method: "GET",
    path: `/legal-body-orders/ord_1/presence/${CHECK_ID}`,
    body: undefined,
    answer: () => json(200, PRESENCE_PASSED),
    result: PRESENCE_PASSED,
  },
];

describe("the authenticated doors go through API_URL with the bearer token", () => {
  test.each(DOORS)("$name: $method $path", async (door) => {
    const { API_URL, calls } = await load();
    const seen = stubFetch(door.answer);

    await expect(door.call(calls)).resolves.toEqual(door.result);

    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request!.url).toBe(`${API_URL}${door.path}`);
    expect(request!.init.method).toBe(door.method);
    const headers = headersOf(request!);
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(bodyOf(request!)).toEqual(door.body);
    // A JSON content type only where there is JSON to read.
    expect(headers.get("content-type")).toBe(door.body === undefined ? null : "application/json");
  });

  test("the doors are not the public origin", async () => {
    const { API_URL, PUBLIC_API_ORIGIN } = await load();
    expect(PUBLIC_API_ORIGIN).toBe(PUBLIC_ORIGIN);
    expect(API_URL).not.toBe(PUBLIC_API_ORIGIN);
  });

  test("an id is encoded into its path segment", async () => {
    const { API_URL, calls } = await load();
    const seen = stubFetch(() => json(200, view()));
    await calls.getLegalBodyOrder(TOKEN, "ord/1?x");
    expect(seen[0]!.url).toBe(`${API_URL}/legal-body-orders/ord%2F1%3Fx`);
  });

  test("the email read's order id is encoded into its query", async () => {
    const { API_URL, calls } = await load();
    const seen = stubFetch(() => json(200, EMAIL_VIEW));
    await calls.getGuardianEmail(TOKEN, "lb/1?x&y=z");
    expect(seen[0]!.url).toBe(`${API_URL}/guardian-email?orderId=lb%2F1%3Fx%26y%3Dz`);
  });

  test("a presence check's id is encoded into its path segment, beside the order's", async () => {
    const { API_URL, calls } = await load();
    const seen = stubFetch(() => json(200, PRESENCE_PASSED));
    await calls.getPresenceCheck(TOKEN, "ord/1", "chk/1?x");
    expect(seen[0]!.url).toBe(`${API_URL}/legal-body-orders/ord%2F1/presence/chk%2F1%3Fx`);
  });

  test("an order without a grant sends no grant key: a deployment whose agreement takes none refuses it", async () => {
    const { calls } = await load();
    const seen = stubFetch(() => json(201, view()));
    await calls.createLegalBodyOrder(TOKEN, "co_a");
    await calls.createLegalBodyOrder(TOKEN, "co_a", undefined);
    // The text as sent, not its parse: a key is there or not.
    expect(seen.map((s) => s.init.body)).toEqual([
      JSON.stringify({ companyId: "co_a" }),
      JSON.stringify({ companyId: "co_a" }),
    ]);
  });

  test("the address is sent as exactly { email }", async () => {
    const { calls } = await load();
    const seen = stubFetch(() => json(200, RECORDED_EMAIL));
    await calls.recordGuardianEmail(TOKEN, GUARDIAN_EMAIL);
    expect(seen[0]!.init.body).toBe(JSON.stringify({ email: GUARDIAN_EMAIL }));
  });

  test("a refusal in the house envelope is an ApiError with its code", async () => {
    const { calls, ApiError } = await load();
    stubFetch(() =>
      json(403, { error: { code: "real_human_required", message: "A verified human is needed." } }),
    );
    const err = await calls.listLegalBodyOrders(TOKEN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).code).toBe("real_human_required");
    expect((err as InstanceType<typeof ApiError>).status).toBe(403);
  });
});

describe("the two doors of a grant's revocation", () => {
  test("the message is a POST to the order's encoded path, with the bearer token, no body and no content type", async () => {
    const { API_URL, calls } = await load();
    const seen = stubFetch(() => json(200, REVOCATION_MESSAGE));

    await expect(calls.grantRevocationMessage(TOKEN, "ord/1?x")).resolves.toEqual(
      REVOCATION_MESSAGE,
    );

    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request!.url).toBe(`${API_URL}/legal-body-orders/ord%2F1%3Fx/grant/revocation-message`);
    expect(request!.init.method).toBe("POST");
    const headers = headersOf(request!);
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(request!.init.body).toBeUndefined();
    expect(headers.get("content-type")).toBeNull();
  });

  test("the revocation sends exactly { issuedAt, signature }, whatever else the caller's object carries", async () => {
    const { API_URL, calls } = await load();
    const seen = stubFetch(() => json(200, { revokedAt: REVOKED_AT }));
    const carried = { ...REVOCATION, extra: "x" } as Parameters<Calls["revokeOrderGrant"]>[2];

    await expect(calls.revokeOrderGrant(TOKEN, "ord/1?x", carried)).resolves.toEqual({
      revokedAt: REVOKED_AT,
    });

    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request!.url).toBe(`${API_URL}/legal-body-orders/ord%2F1%3Fx/grant/revocation`);
    expect(request!.init.method).toBe("POST");
    const headers = headersOf(request!);
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("content-type")).toBe("application/json");
    // The text as sent, not its parse: these two keys and no other.
    expect(request!.init.body).toBe(`{"issuedAt":"1796000000","signature":"${SIGNATURE}"}`);
  });

  const refusals: [door: string, call: (c: Calls) => Promise<unknown>, code: string][] = [
    ["the message", (c) => c.grantRevocationMessage(TOKEN, "ord_1"), "grant_revoked"],
    ["the revocation", (c) => c.revokeOrderGrant(TOKEN, "ord_1", REVOCATION), "grant_changed_meanwhile"],
  ];
  test.each(refusals)(
    "%s: a 409 in the house envelope is an ApiError with the code and the server's sentence",
    async (_door, call, code) => {
      const { calls, ApiError } = await load();
      const sentence = "A refusal's sentence, made up for this test.";
      stubFetch(() => json(409, { error: { code, message: sentence } }));
      const err = await call(calls).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 409, code, message: sentence });
    },
  );
});

describe("submitLink reads the link door's own answers", () => {
  const submit = (c: Calls) =>
    c.submitLink(TOKEN, "ord_1", { message: LINK_MESSAGE, signature: SIGNATURE });

  test("a 200 is the order as the door left it", async () => {
    const { calls } = await load();
    stubFetch(() => json(200, DEPLOYED));
    await expect(submit(calls)).resolves.toEqual({ status: 200, body: DEPLOYED });
  });

  test("a 202 keeps the order's state: reserved while the create is not confirmed", async () => {
    const { calls } = await load();
    stubFetch(() => json(202, RESERVED));
    const answer = await submit(calls);
    expect(answer).toEqual({ status: 202, body: RESERVED });
    expect(answer.status === 202 && answer.body.state).toBe("reserved");
  });

  test("a flat 422 is an answer, with the order it carries", async () => {
    const { calls } = await load();
    const refusal: LinkRefusal = {
      code: "bad_signature",
      message: "The signature does not match the identity's owner.",
      detail: {},
      order: view(),
    };
    stubFetch(() => json(422, refusal));
    await expect(submit(calls)).resolves.toEqual({ status: 422, body: refusal });
  });

  test("a 422 in the house envelope is an ApiError with its code, not a refusal", async () => {
    const { calls, ApiError } = await load();
    stubFetch(() =>
      json(422, { error: { code: "validation_error", message: "The body is not valid." } }),
    );
    const err = await submit(calls).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).code).toBe("validation_error");
    expect((err as InstanceType<typeof ApiError>).status).toBe(422);
  });

  test("a flat 422 with a code but no order is an ApiError, never a refusal to read an order from", async () => {
    const { calls, ApiError } = await load();
    stubFetch(() =>
      json(422, { code: "bad_signature", message: "The signature does not match.", detail: {} }),
    );
    const err = await submit(calls).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).status).toBe(422);
  });

  test("a 409 in the house envelope is an ApiError with code order_expired", async () => {
    const { calls, ApiError } = await load();
    stubFetch(() =>
      json(409, { error: { code: "order_expired", message: "This order has expired." } }),
    );
    const err = await submit(calls).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).code).toBe("order_expired");
    expect((err as InstanceType<typeof ApiError>).status).toBe(409);
  });

  test("a 429 is an ApiError with code rate_limited", async () => {
    const { calls, ApiError } = await load();
    stubFetch(() =>
      json(429, { error: { code: "rate_limited", message: "Too many requests. Try again soon." } }),
    );
    const err = await submit(calls).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).code).toBe("rate_limited");
    expect((err as InstanceType<typeof ApiError>).status).toBe(429);
  });

  test("only the message and the signature leave", async () => {
    const { calls } = await load();
    const seen = stubFetch(() => json(200, DEPLOYED));
    const extra = { message: LINK_MESSAGE, signature: SIGNATURE, ttlSeconds: 600 };
    await calls.submitLink(TOKEN, "ord_1", extra);
    expect(bodyOf(seen[0]!)).toEqual({ message: LINK_MESSAGE, signature: SIGNATURE });
  });
});

describe("getLegalBodyByAgent reads the public origin and never answers a negative it did not get", () => {
  const NO_BODY: LegalBodyByAgent = {
    agentId: AGENT,
    legalBody: false,
    standing: null,
    checkedAt: "2026-10-15T09:00:00.000Z",
  };

  test("it asks the API's own origin, with no header at all", async () => {
    const { PUBLIC_API_ORIGIN, calls } = await load();
    const seen = stubFetch(() => json(200, NO_BODY));
    await calls.getLegalBodyByAgent(AGENT);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(`${PUBLIC_API_ORIGIN}/legal-bodies/by-agent/897126`);
    expect(seen[0]!.url).toBe("https://api.example.test/legal-bodies/by-agent/897126");
    expect(seen[0]!.init.method).toBe("GET");
    expect(headersOf(seen[0]!).get("authorization")).toBeNull();
    expect([...headersOf(seen[0]!).keys()]).toEqual([]);
  });

  test("it never takes the browser's copy (the answer is public for 15 s): no-store, with or without a token, and no other header", async () => {
    const { calls } = await load();
    const seen = stubFetch(() => json(200, NO_BODY));
    await calls.getLegalBodyByAgent(AGENT);
    await calls.getLegalBodyByAgent(AGENT, TOKEN);
    expect(seen).toHaveLength(2);
    for (const call of seen) expect(call.init.cache).toBe("no-store");
    expect([...headersOf(seen[0]!).keys()]).toEqual([]);
    expect([...headersOf(seen[1]!).keys()]).toEqual(["authorization"]);
    expect(headersOf(seen[1]!).get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("a 200 is the answer, as served", async () => {
    const { calls } = await load();
    stubFetch(() => json(200, NO_BODY));
    const read: PublicRead<LegalBodyByAgent> = await calls.getLegalBodyByAgent(AGENT);
    expect(read).toEqual({ kind: "answer", body: NO_BODY });
  });

  test.each([
    [429, "rate_limited"],
    [503, "unavailable"],
    [400, "validation_error"],
  ] as const)("a flat %i is could_not_check: %s", async (status, error) => {
    const { calls } = await load();
    stubFetch(() => json(status, { error, message: "A sentence." }));
    await expect(calls.getLegalBodyByAgent(AGENT)).resolves.toEqual({
      kind: "could_not_check",
      reason: error,
    });
  });

  test("a fetch that throws is could_not_check: network", async () => {
    const { calls } = await load();
    stubFetchThrowing(new TypeError("fetch failed"));
    await expect(calls.getLegalBodyByAgent(AGENT)).resolves.toEqual({
      kind: "could_not_check",
      reason: "network",
    });
  });

  test("a request the runtime timed out is could_not_check: timeout", async () => {
    const { calls } = await load();
    stubFetchThrowing(new DOMException("The operation timed out.", "TimeoutError"));
    await expect(calls.getLegalBodyByAgent(AGENT)).resolves.toEqual({
      kind: "could_not_check",
      reason: "timeout",
    });
  });

  test.each([
    ["a 404 in the house envelope", () => json(404, { error: { code: "not_found", message: "x" } })],
    ["a 500 with an error string it does not know", () => json(500, { error: "internal_error" })],
    ["a 200 that is not JSON", () => new Response("<html></html>", { status: 200 })],
    ["a 200 that is not a record", () => json(200, { agentId: AGENT })],
    ["a 200 shaped like a refusal", () => json(200, { error: "rate_limited", message: "x" })],
    ["a 204", () => new Response(null, { status: 204 })],
  ])("%s is could_not_check: malformed", async (_name, answer) => {
    const { calls } = await load();
    stubFetch(answer);
    await expect(calls.getLegalBodyByAgent(AGENT)).resolves.toEqual({
      kind: "could_not_check",
      reason: "malformed",
    });
  });
});

describe("getTransparency reads the public origin", () => {
  const PAGE = { stats: {} } as unknown as TransparencyView;

  test("it asks the API's own origin, with no authorization header", async () => {
    const { PUBLIC_API_ORIGIN, client } = await load();
    const seen = stubFetch(() => json(200, PAGE));
    await expect(client.getTransparency()).resolves.toEqual(PAGE);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(`${PUBLIC_API_ORIGIN}/transparency`);
    expect(seen[0]!.url).toBe("https://api.example.test/transparency");
    expect(headersOf(seen[0]!).get("authorization")).toBeNull();
  });

  test("a failure still throws, so the page's one catch still shows it", async () => {
    const { client, ApiError } = await load();
    stubFetch(() => json(503, { error: { code: "unavailable", message: "Try again." } }));
    const err = await client.getTransparency().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).status).toBe(503);
  });
});

describe("the identity check", () => {
  /** What the start answers: our session id, the provider's page, and when that page closes. */
  const STARTED: IdentityCheckStarted = {
    sessionId: "ics_test_1",
    url: "https://verify.example.test/start/ics_test_1",
    expiresAt: 1_760_522_400_000,
  };
  const OPEN: IdentitySessionView = {
    status: "open",
    sessionId: "ics_test_1",
    startedAt: 1_760_519_000_000,
    attemptsLeft: 3,
    lastErrorCode: null,
    reading: false,
    held: null,
  };
  const SYNCED: IdentityCheckSync = { outcome: "unchanged", state: "pending" };
  const INPUT = { firstName: "Test", lastName: "Person", returnPath: "/start" };

  test("the identity check's three calls go through API_URL with the bearer token", async () => {
    const { API_URL, calls } = await load();
    const answers = [json(201, STARTED), json(200, OPEN), json(200, SYNCED)];
    const seen = stubFetch(() => answers.shift()!);

    await expect(calls.startIdentityCheck(TOKEN, INPUT)).resolves.toEqual(STARTED);
    await expect(calls.getIdentityCheckSession(TOKEN)).resolves.toEqual(OPEN);
    await expect(calls.syncIdentityCheck(TOKEN)).resolves.toEqual(SYNCED);

    expect(seen).toHaveLength(3);
    const [start, session, sync] = seen;

    expect(start!.url).toBe(`${API_URL}/identity-check/sessions`);
    expect(start!.init.method).toBe("POST");
    expect(start!.init.body).toBe('{"firstName":"Test","lastName":"Person","returnPath":"/start"}');
    expect(headersOf(start!).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headersOf(start!).get("content-type")).toBe("application/json");

    expect(session!.url).toBe(`${API_URL}/identity-check/session`);
    expect(session!.init.method).toBe("GET");
    expect(session!.init.body).toBeUndefined();
    expect(headersOf(session!).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headersOf(session!).get("content-type")).toBeNull();

    expect(sync!.url).toBe(`${API_URL}/identity-check/sync`);
    expect(sync!.init.method).toBe("POST");
    expect(sync!.init.body).toBe("{}");
    expect(headersOf(sync!).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headersOf(sync!).get("content-type")).toBe("application/json");
  });

  test("the start sends the two names and the return path, and nothing else a caller holds", async () => {
    const { calls } = await load();
    const seen = stubFetch(() => json(201, STARTED));
    const wider = { ...INPUT, email: "test.person@example.test" };
    await calls.startIdentityCheck(TOKEN, wider);
    expect(seen[0]!.init.body).toBe('{"firstName":"Test","lastName":"Person","returnPath":"/start"}');
  });

  test("a refusal of the start is an ApiError with its code", async () => {
    const { calls, ApiError } = await load();
    stubFetch(() =>
      json(409, { error: { code: "identity_under_review", message: "A review is under way." } }),
    );
    const err = await calls.startIdentityCheck(TOKEN, INPUT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).code).toBe("identity_under_review");
    expect((err as InstanceType<typeof ApiError>).status).toBe(409);
  });
});

describe("the query keys", () => {
  test("the order, agreement and binding keys are scoped to the session's token", () => {
    const keys = [
      (t: string) => apiKeys.legalBodyOrders(t),
      (t: string) => apiKeys.legalBodyOrder(t, "ord_1"),
      (t: string) => apiKeys.legalBodyAgreement(t, "ord_1"),
      (t: string) => apiKeys.legalBodyBinding(t, "ord_1"),
      (t: string) => apiKeys.legalBodyOrderPot(t, "ord_1"),
      (t: string) => apiKeys.legalBodyOrderGrant(t, "ord_1"),
      (t: string) => apiKeys.guardianResidence(t),
      (t: string) => apiKeys.grantForm(t),
      (t: string) => apiKeys.grantSafety(t, "ord_1"),
      (t: string) => apiKeys.guardianEmail(t, "ord_1"),
      (t: string) => apiKeys.presenceCheck(t, "ord_1", CHECK_ID),
    ];
    for (const key of keys) {
      expect(key("token-a")).toContain("token-a");
      expect(key("token-a")).not.toEqual(key("token-b"));
    }
  });

  test("the session key is scoped by the token", () => {
    expect(apiKeys.identityCheckSession("a")).not.toEqual(apiKeys.identityCheckSession("b"));
    expect(apiKeys.identityCheckSession("token-a")).toEqual([
      "api",
      "identityCheckSession",
      "token-a",
    ]);
  });

  test("the two public reads carry no token, and each key names one thing", () => {
    expect(apiKeys.legalBodyByAgent(AGENT)).toEqual(["api", "legalBodyByAgent", AGENT]);
    expect(apiKeys.transparency()).toEqual(["api", "transparency"]);
    const all = [
      apiKeys.legalBodyOrders(TOKEN),
      apiKeys.legalBodyOrder(TOKEN, "ord_1"),
      apiKeys.legalBodyAgreement(TOKEN, "ord_1"),
      apiKeys.legalBodyBinding(TOKEN, "ord_1"),
      apiKeys.legalBodyOrderPot(TOKEN, "ord_1"),
      apiKeys.legalBodyOrderGrant(TOKEN, "ord_1"),
      apiKeys.guardianResidence(TOKEN),
      apiKeys.grantForm(TOKEN),
      apiKeys.grantSafety(TOKEN, "ord_1"),
      apiKeys.guardianEmail(TOKEN, "ord_1"),
      apiKeys.presenceCheck(TOKEN, "ord_1", CHECK_ID),
      apiKeys.legalBodyByAgent(AGENT),
      apiKeys.transparency(),
      apiKeys.identityCheckSession(TOKEN),
      apiKeys.worldIdMe(TOKEN),
    ].map((k) => k[1]);
    expect(new Set(all).size).toBe(all.length);
  });

  test("the email read's key names the order, whose company the offered address comes from", () => {
    expect(apiKeys.guardianEmail(TOKEN, "lb_1")).toEqual(["api", "guardianEmail", TOKEN, "lb_1"]);
    expect(apiKeys.guardianEmail(TOKEN, "lb_1")).not.toEqual(apiKeys.guardianEmail(TOKEN, "lb_2"));
  });
});

/** The session's token in the stand-in for the sign-in above. */
const SESSION = "t";

/** Renders `use` once on the server under a fresh query client: the client, and what the hook
 *  returned. */
function renderHookOnce<T>(use: () => T): { client: QueryClient; result: T } {
  const client = new QueryClient();
  let result: T | undefined;
  function Probe() {
    result = use();
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
  return { client, result: result as T };
}

describe("the hooks over the grant's doors and the Guardian's email address", () => {
  test("the form is read once a visit: never retried, never stale, never read again on focus", () => {
    const { client } = renderHookOnce(() => useGrantFormQuery());
    const query = client.getQueryCache().find({ queryKey: apiKeys.grantForm(SESSION) });
    expect(query?.options).toMatchObject({
      enabled: true,
      retry: false,
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: false,
    });
  });

  test("the steps are read under the order's id: never retried, read again on focus, on no timer without a wait", () => {
    const { client } = renderHookOnce(() =>
      useGrantSafetyQuery("lb_1", { enabled: true, pollUntilMs: null }),
    );
    const query = client.getQueryCache().find({ queryKey: apiKeys.grantSafety(SESSION, "lb_1") });
    expect(query?.options).toMatchObject({
      enabled: true,
      retry: false,
      refetchOnWindowFocus: true,
    });
    // The timer is the wait's (`noticePollInterval`, tested with the polling rules): none here.
    // The query keeps its observer's options, though its own type names only the query's.
    const interval = (query?.options as unknown as { refetchInterval?: unknown } | undefined)
      ?.refetchInterval;
    expect(typeof interval).toBe("function");
    if (query === undefined || typeof interval !== "function") return;
    expect((interval as (q: typeof query) => number | false | undefined)(query)).toBe(false);
  });

  test("the steps are not read while the screen says not to", () => {
    const { client } = renderHookOnce(() =>
      useGrantSafetyQuery("lb_1", { enabled: false, pollUntilMs: null }),
    );
    const query = client.getQueryCache().find({ queryKey: apiKeys.grantSafety(SESSION, "lb_1") });
    expect(query?.options).toMatchObject({ enabled: false });
  });

  test("the email read is kept under the order's id, and never retried", () => {
    const { client } = renderHookOnce(() => useGuardianEmailQuery("lb_1", true));
    const query = client
      .getQueryCache()
      .find({ queryKey: ["api", "guardianEmail", SESSION, "lb_1"], exact: true });
    expect(query?.options).toMatchObject({ enabled: true, retry: false });
  });

  test("recording the address reads again every order's email read of this session and this order's steps, taken or refused", async () => {
    const answers = [
      () => json(200, RECORDED_EMAIL),
      () => json(400, { error: { code: "guardian_email_not_valid", message: "Not an address." } }),
    ];
    for (const answer of answers) {
      stubFetch(answer);
      const { client, result } = renderHookOnce(() => useRecordGuardianEmailMutation("lb_1"));
      const kept = [
        apiKeys.guardianEmail(SESSION, "lb_1"),
        apiKeys.guardianEmail(SESSION, "lb_2"),
        apiKeys.grantSafety(SESSION, "lb_1"),
        apiKeys.grantSafety(SESSION, "lb_2"),
        apiKeys.guardianEmail("another-session", "lb_1"),
      ];
      for (const key of kept) client.setQueryData(key, {});
      await result.mutateAsync(GUARDIAN_EMAIL).catch(() => undefined);
      const invalidated = kept.map(
        (key) => client.getQueryCache().find({ queryKey: key })?.state.isInvalidated,
      );
      expect(invalidated).toEqual([true, true, true, false, false]);
    }
  });

  test("an order is placed with the company alone, or with its grant", async () => {
    const seen = stubFetch(() => json(201, view()));
    const { result } = renderHookOnce(() => useCreateLegalBodyOrderMutation());
    await result.mutateAsync({ companyId: "co_a" });
    await result.mutateAsync({ companyId: "co_a", grant: GRANT_INPUT });
    expect(seen.map((s) => s.init.body)).toEqual([
      JSON.stringify({ companyId: "co_a" }),
      JSON.stringify({ companyId: "co_a", grant: GRANT_INPUT }),
    ]);
  });

  test("a preview writes nothing, so nothing is read again", async () => {
    stubFetch(() => json(200, { grant: GRANT_VIEW }));
    const { client, result } = renderHookOnce(() => useGrantPreviewMutation());
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await expect(result.mutateAsync(GRANT_INPUT)).resolves.toEqual({ grant: GRANT_VIEW });
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("the hooks over the presence check", () => {
  test("asking for a check posts the notice's version, and reads this order's steps again, opened, passed at once for an account Novi Corpus admits without World ID, or refused", async () => {
    const answers = [
      () => json(200, PRESENCE_OPENED),
      () => json(200, PRESENCE_ADMITTED),
      () => json(409, { error: { code: "presence_not_enrolled", message: "A made-up refusal." } }),
    ];
    for (const answer of answers) {
      const seen = stubFetch(answer);
      const { client, result } = renderHookOnce(() => useRequestPresenceMutation("lb_1"));
      const kept = [
        apiKeys.grantSafety(SESSION, "lb_1"),
        apiKeys.grantSafety(SESSION, "lb_2"),
        apiKeys.guardianEmail(SESSION, "lb_1"),
        apiKeys.grantSafety("another-session", "lb_1"),
      ];
      for (const key of kept) client.setQueryData(key, {});
      await result.mutateAsync({ guardianNoticeVersion: "2026-12-draft-2" }).catch(() => undefined);
      expect(seen.map((s) => [s.init.method, s.url.endsWith("/legal-body-orders/lb_1/presence"), s.init.body])).toEqual([
        ["POST", true, JSON.stringify({ guardianNoticeVersion: "2026-12-draft-2" })],
      ]);
      const invalidated = kept.map((key) => client.getQueryCache().find({ queryKey: key })?.state.isInvalidated);
      expect(invalidated).toEqual([true, false, false, false]);
    }
  });

  test("with no check opened, nothing is read", () => {
    const { client } = renderHookOnce(() => usePresenceCheckQuery("lb_1", null));
    const query = client.getQueryCache().find({ queryKey: apiKeys.presenceCheck(SESSION, "lb_1", "") });
    expect(query?.options).toMatchObject({ enabled: false });
  });

  test("a check is read under the order's and its own id: never retried, never on focus, on the poll's timer alone", () => {
    const check = { checkId: CHECK_ID, expiresAt: PRESENCE_OPENED.expiresAt };
    const { client } = renderHookOnce(() => usePresenceCheckQuery("lb_1", check));
    const key = apiKeys.presenceCheck(SESSION, "lb_1", CHECK_ID);
    const query = client.getQueryCache().find({ queryKey: key });
    expect(query?.options).toMatchObject({ enabled: true, retry: false, refetchOnWindowFocus: false });
    const interval = (query?.options as unknown as { refetchInterval?: unknown } | undefined)?.refetchInterval;
    expect(typeof interval).toBe("function");
    if (query === undefined || typeof interval !== "function") return;
    const intervalNow = () => (interval as (q: typeof query) => number | false | undefined)(query);
    // Not read yet, then pending a second after the opening: read again on the timer.
    expect(intervalNow()).toBe(PRESENCE_POLL_MS);
    const pending: PresenceCheckStatus = { ...PRESENCE_PASSED, status: "pending", passedAt: null, validUntil: null };
    client.setQueryData(key, pending, { updatedAt: (PRESENCE_OPENED.expiresAt - 299) * 1000 });
    expect(intervalNow()).toBe(PRESENCE_POLL_MS);
    // Settled: never again.
    client.setQueryData(key, PRESENCE_PASSED, { updatedAt: (PRESENCE_OPENED.expiresAt - 298) * 1000 });
    expect(intervalNow()).toBe(false);
  });

  test("a read that finds the check settled reads this order's steps again; a pending one does not", async () => {
    const check = { checkId: CHECK_ID, expiresAt: PRESENCE_OPENED.expiresAt };
    for (const [answer, again] of [
      [{ ...PRESENCE_PASSED, status: "pending", passedAt: null, validUntil: null }, false],
      [PRESENCE_PASSED, true],
      [{ status: "failed", code: "presence_replayed", message: "A made-up sentence.", passedAt: null, validUntil: null }, true],
      [{ status: "expired", code: null, message: null, passedAt: null, validUntil: null }, true],
    ] as [PresenceCheckStatus, boolean][]) {
      const seen = stubFetch(() => json(200, answer));
      const { client } = renderHookOnce(() => usePresenceCheckQuery("lb_1", check));
      const steps = apiKeys.grantSafety(SESSION, "lb_1");
      client.setQueryData(steps, {});
      // The read as the hook wired it: the query kept in the cache holds the hook's own options.
      const query = client.getQueryCache().find({ queryKey: apiKeys.presenceCheck(SESSION, "lb_1", CHECK_ID) });
      if (query === undefined) throw new Error("the check's read is not in the cache");
      await expect(query.fetch()).resolves.toEqual(answer);
      expect(seen.map((s) => s.url.endsWith(`/legal-body-orders/lb_1/presence/${CHECK_ID}`))).toEqual([true]);
      expect([answer.status, client.getQueryCache().find({ queryKey: steps })?.state.isInvalidated]).toEqual([
        answer.status,
        again,
      ]);
    }
  });
});

describe("the hooks over the grant's revocation", () => {
  const KEY = apiKeys.legalBodyOrderGrant(SESSION, "lb_1");
  const NO_GRANT: OrderGrantView = { grant: null, revokedAt: null, ended: false };

  test("asking the message and sending the revocation read nothing again and write nothing kept", async () => {
    const message = renderHookOnce(() => useGrantRevocationMessageMutation("lb_1"));
    const revoke = renderHookOnce(() => useRevokeOrderGrantMutation("lb_1"));
    const spies = [message.client, revoke.client].flatMap((client) => [
      vi.spyOn(client, "invalidateQueries"),
      vi.spyOn(client, "setQueryData"),
    ]);

    const asked = stubFetch(() => json(200, REVOCATION_MESSAGE));
    await expect(message.result.mutateAsync()).resolves.toEqual(REVOCATION_MESSAGE);
    const sent = stubFetch(() => json(200, { revokedAt: REVOKED_AT }));
    await expect(revoke.result.mutateAsync(REVOCATION)).resolves.toEqual({ revokedAt: REVOKED_AT });

    expect(asked[0]!.url).toMatch(/\/legal-body-orders\/lb_1\/grant\/revocation-message$/);
    expect(sent[0]!.url).toMatch(/\/legal-body-orders\/lb_1\/grant\/revocation$/);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  test("the grant read now is a request of its own, and its answer becomes the grant query's data", async () => {
    const revoked: OrderGrantView = { ...GRANT, revokedAt: REVOKED_AT };
    const seen = stubFetch(() => json(200, revoked));
    const { client, result } = renderHookOnce(() => useReadOrderGrantNow("lb_1"));
    client.setQueryData(KEY, GRANT);

    await expect(result(REVOKED_AT)).resolves.toEqual(revoked);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toMatch(/\/legal-body-orders\/lb_1\/grant$/);
    expect(client.getQueryData(KEY)).toEqual(revoked);
  });

  const failures: [name: string, fail: () => void][] = [
    ["a refusal", () => void stubFetch(() => json(503, { error: { code: "unavailable", message: "Down." } }))],
    ["no answer", () => stubFetchThrowing(new TypeError("Failed to fetch"))],
  ];
  test.each(failures)(
    "%s: null, never a throw, and the door's time written into the kept grant",
    async (_name, fail) => {
      fail();
      const { client, result } = renderHookOnce(() => useReadOrderGrantNow("lb_1"));
      client.setQueryData(KEY, GRANT);

      await expect(result(REVOKED_AT)).resolves.toBeNull();

      expect(client.getQueryData(KEY)).toEqual({ ...GRANT, revokedAt: REVOKED_AT });
    },
  );

  test("a failed read writes nothing without a time, without a grant kept, or with nothing kept", async () => {
    const cases: [kept: OrderGrantView | undefined, fallback: number | null][] = [
      [GRANT, null],
      [NO_GRANT, REVOKED_AT],
      [undefined, REVOKED_AT],
    ];
    for (const [kept, fallback] of cases) {
      stubFetch(() => json(503, { error: { code: "unavailable", message: "Down." } }));
      const { client, result } = renderHookOnce(() => useReadOrderGrantNow("lb_1"));
      if (kept !== undefined) client.setQueryData(KEY, kept);

      await expect(result(fallback)).resolves.toBeNull();

      expect(client.getQueryData(KEY)).toEqual(kept);
    }
  });
});
