/**
 * The calls the legal-body flow makes.
 *
 * Every authenticated door goes through `request` and `API_URL`, the site's proxy by default, with
 * the session's bearer token, and fails the way every other call of this client fails: an
 * `ApiError` carrying the house code. Two answers are read here instead, because they are not
 * failures:
 *
 *  - the link door's flat 422, a refusal that carries the order as it now stands (still `draft`
 *    before the reservation, `lapsed` after it), which the screen needs in order to continue;
 *  - the public by-agent read, which goes to the API's own origin (`PUBLIC_API_ORIGIN`). A session
 *    bearer is sent when the caller has one, so an owner's read of their own page counts as
 *    owner. A missing token sends no header. It never throws and never turns a failure into a
 *    negative: a 429 is "could not check", not "no legal body".
 */
import { clientBudgetMs } from "./budgets";
import { request, throwIfNotOk } from "./client";
import { API_URL, PUBLIC_API_ORIGIN } from "./config";
import { fetchWithTimeout, readJsonBounded, TIMEOUT_CODE } from "./timeout";
import type {
  Address,
  BindingView,
  AdoptionMessageResult,
  AdoptionResult,
  CustomerCompanyInput,
  CustomerStatementInput,
  DeclaredResidenceAnswer,
  GrantNoticeReported,
  GrantNoticeView,
  GrantRequestCancelled,
  GrantRevocationResult,
  GrantSafetyView,
  GuardianEmailView,
  GuardianNoticeEcho,
  GuardianResidenceDeclaration,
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
  LinkSubmitAnswer,
  LinkTypedDataWire,
  OrderGrantView,
  OrderPotView,
  PresenceCheckStatus,
  PresenceRequestAnswer,
  PublicRefusal,
  RecordedGuardianEmail,
  StatementMessageAnswer,
} from "./types";
import { ApiError } from "./types";

const orderPath = (id: string) => `/legal-body-orders/${encodeURIComponent(id)}`;

/**
 * One of the three doors of the link in a notice to the Guardian's recorded email address, asked of
 * the API's own origin (`PUBLIC_API_ORIGIN`), as the public reads are, so the browser is its own
 * caller to the doors' budget by caller address. No session: the token is the one credential, and
 * it travels in the JSON body only, never in the address. Fails like `request`: an `ApiError`
 * carrying the house code and the server's sentence (`notice_not_found`, `notice_cannot_cancel`,
 * `rate_limited`).
 */
async function noticeDoor<T>(door: "read" | "cancel" | "report", token: string): Promise<T> {
  const path = `/legal-body-notices/${door}`;
  const res = await fetchWithTimeout(
    `${PUBLIC_API_ORIGIN}${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      cache: "no-store",
    },
    clientBudgetMs("POST", path),
  );
  await throwIfNotOk(res);
  return (await readJsonBounded<T>(res)) as T;
}

/** `POST /legal-body-notices/read`: where the notice stands, and what its link can still do. */
export function readGrantNotice(token: string): Promise<GrantNoticeView> {
  return noticeDoor("read", token);
}

/** `POST /legal-body-notices/cancel`: the request cancelled, its draft abandoned. A second cancel
 *  answers the first. */
export function cancelGrantRequest(token: string): Promise<GrantRequestCancelled> {
  return noticeDoor("cancel", token);
}

/** `POST /legal-body-notices/report`: Novi Corpus told, once. */
export function reportGrantNotice(token: string): Promise<GrantNoticeReported> {
  return noticeDoor("report", token);
}

/** `POST /companies/customer/statement-message`: the statement to sign. Writes nothing. */
export function requestStatementMessage(
  token: string,
  input: CustomerStatementInput,
): Promise<StatementMessageAnswer> {
  return request("/companies/customer/statement-message", { method: "POST", token, body: input });
}

/** `POST /companies/customer`: the company, from the signed statement. A retry of the same signed
 *  statement answers the same id. */
export function createCustomerCompany(
  token: string,
  input: CustomerCompanyInput,
): Promise<{ companyId: string }> {
  return request("/companies/customer", { method: "POST", token, body: input });
}

/** `POST /companies/:id/abandon`: 204. The door reads no body, so none is sent. */
export async function abandonCompany(token: string, companyId: string): Promise<void> {
  await request(`/companies/${encodeURIComponent(companyId)}/abandon`, { method: "POST", token });
}

export function listLegalBodyOrders(token: string): Promise<{ orders: LegalBodyOrderView[] }> {
  return request("/legal-body-orders", { token });
}

/** `POST /legal-body-orders`: the order, with its grant where the agreement takes one. No `grant`
 *  key is sent without one: a deployment whose agreement takes none refuses the key. */
export function createLegalBodyOrder(
  token: string,
  companyId: string,
  grant?: Record<string, unknown>,
): Promise<LegalBodyOrderView> {
  const body = grant === undefined ? { companyId } : { companyId, grant };
  return request("/legal-body-orders", { method: "POST", token, body });
}

export function getLegalBodyOrder(token: string, id: string): Promise<LegalBodyOrderView> {
  return request(orderPath(id), { token });
}

export function getLegalBodyAgreement(token: string, id: string): Promise<LegalBodyAgreement> {
  return request(`${orderPath(id)}/agreement`, { token });
}

/**
 * `POST /legal-body-orders/:id/adoption-message`: the adoption to sign. Writes nothing. Where the
 * agreement's answer carried the Guardian's notice, the version it carried is sent and nothing
 * else; otherwise no body, as the door takes a message request without one.
 */
export function adoptionMessage(
  token: string,
  id: string,
  echo?: GuardianNoticeEcho,
): Promise<AdoptionMessageResult> {
  const path = `${orderPath(id)}/adoption-message`;
  if (echo === undefined) return request(path, { method: "POST", token });
  return request(path, {
    method: "POST",
    token,
    body: { guardianNoticeVersion: echo.guardianNoticeVersion },
  });
}

/** `POST /legal-body-orders/:id/adoption`: the guardian's signature. A repeat answers the stored
 *  time. The two fields, and the notice's version only where it is given. */
export function adoptOrder(
  token: string,
  id: string,
  body: { issuedAt: string; signature: Hex; guardianNoticeVersion?: string },
): Promise<AdoptionResult> {
  const sent: { issuedAt: string; signature: Hex; guardianNoticeVersion?: string } = {
    issuedAt: body.issuedAt,
    signature: body.signature,
  };
  if (body.guardianNoticeVersion !== undefined) sent.guardianNoticeVersion = body.guardianNoticeVersion;
  return request(`${orderPath(id)}/adoption`, { method: "POST", token, body: sent });
}

/* ── Where the Guardian lives ────────────────────────────────────────────────────────────── */

/** `GET /guardian-residence`: whether the deployment asks, its words, the Guardian's notice and
 *  the current declaration. Writes nothing. */
export function getGuardianResidence(token: string): Promise<GuardianResidenceView> {
  return request("/guardian-residence", { token });
}

/** `POST /guardian-residence`: one declaration. The door reads these four fields and no other, so
 *  exactly these leave, the notice's version only where it is given. A place the beta does not
 *  serve is an answer too (200, `served: false`, with its sentence). */
export function declareGuardianResidence(
  token: string,
  body: GuardianResidenceDeclaration,
): Promise<DeclaredResidenceAnswer> {
  const sent: GuardianResidenceDeclaration = {
    country: body.country,
    region: body.region,
    wordingVersion: body.wordingVersion,
  };
  if (body.guardianNoticeVersion !== undefined) sent.guardianNoticeVersion = body.guardianNoticeVersion;
  return request("/guardian-residence", { method: "POST", token, body: sent });
}

/** `POST /legal-body-orders/:id/abandon`: the order as abandoned. Reads no body. */
export function abandonLegalBodyOrder(token: string, id: string): Promise<LegalBodyOrderView> {
  return request(`${orderPath(id)}/abandon`, { method: "POST", token });
}

/** `POST /legal-body-orders/:id/link-message`: the link to sign. `ttlSeconds` is sent only when
 *  given, so the server's own default applies otherwise. */
export function requestLinkMessage(
  token: string,
  id: string,
  body: { agentId: string; ttlSeconds?: number },
): Promise<LinkMessageResult> {
  const sent: { agentId: string; ttlSeconds?: number } = { agentId: body.agentId };
  if (body.ttlSeconds !== undefined) sent.ttlSeconds = body.ttlSeconds;
  return request(`${orderPath(id)}/link-message`, { method: "POST", token, body: sent });
}

/**
 * `POST /legal-body-orders/:id/link`: the signed link.
 *
 * 200 is the order with its body deployed, 202 the order still `reserved` while the create is not
 * confirmed; both are answers with the order as served. A 422 whose JSON carries a top-level
 * string `code` AND an `order` object (`isFlatRefusal`) is the door's flat refusal, also an answer,
 * with the order it carries. Anything else that is not a success, a 422 in the house envelope or
 * one without an order included, is the house error.
 */
export async function submitLink(
  token: string,
  id: string,
  body: { message: LinkTypedDataWire["message"]; signature: Hex },
): Promise<LinkSubmitAnswer> {
  const path = `${orderPath(id)}/link`;
  const res = await fetchWithTimeout(
    `${API_URL}${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: body.message, signature: body.signature }),
    },
    clientBudgetMs("POST", path),
  );

  if (res.status === 200 || res.status === 202) {
    const order = (await readJsonBounded<LegalBodyOrderView>(res)) as LegalBodyOrderView;
    return { status: res.status, body: order };
  }
  if (res.status === 422) {
    // Read from a copy: a 422 that is not the flat refusal is handed on whole to `throwIfNotOk`.
    const refusal = await readJsonBounded<unknown>(res.clone());
    if (isFlatRefusal(refusal)) return { status: 422, body: refusal };
  }
  await throwIfNotOk(res);
  // A success the door never answers: not an order, so not something to continue from.
  throw new ApiError(res.status, {
    code: "http_error",
    message: `Unexpected answer from the link door (HTTP ${res.status})`,
  });
}

function isFlatRefusal(value: unknown): value is LinkRefusal {
  if (typeof value !== "object" || value === null) return false;
  const { code, order } = value as { code?: unknown; order?: unknown };
  // The refusal carries the order it leaves behind; one without it is not an answer to read.
  return typeof code === "string" && typeof order === "object" && order !== null;
}

export function getBinding(token: string, id: string): Promise<BindingView> {
  return request(`${orderPath(id)}/binding`, { token });
}

/** `POST /legal-body-orders/:id/binding/refresh`: one check now. Reads no body. */
export function refreshBinding(token: string, id: string): Promise<BindingView> {
  return request(`${orderPath(id)}/binding/refresh`, { method: "POST", token });
}

/** `POST /legal-body-orders/:id/gas-seed`: a little native gas for the identity's owner. Reads no
 *  body. */
export function requestGasSeed(token: string, id: string): Promise<{ status: "sent"; txHash: Hex }> {
  return request(`${orderPath(id)}/gas-seed`, { method: "POST", token });
}

/* The identity check. World ID proves one real person; the identity check says who. */

/** `POST /identity-check/sessions`: starts the guardian's identity check, or reuses the one under
 *  way. The two names and the return path are sent field by field, so nothing else a caller holds
 *  leaves with them; the names are never kept here. */
export function startIdentityCheck(
  token: string,
  input: { firstName: string; lastName: string; returnPath: string },
): Promise<IdentityCheckStarted> {
  const body = {
    firstName: input.firstName,
    lastName: input.lastName,
    returnPath: input.returnPath,
  };
  return request("/identity-check/sessions", { method: "POST", token, body });
}

/** `GET /identity-check/session`: the tenant's open session, ids and counts only, or
 *  `{ status: "none" }`. */
export function getIdentityCheckSession(token: string): Promise<IdentitySessionView> {
  return request("/identity-check/session", { token });
}

/** `POST /identity-check/sync`: reads the open session back from the provider. The door reads no
 *  body, and an empty object is sent so the request is plain JSON. */
export function syncIdentityCheck(token: string): Promise<IdentityCheckSync> {
  return request("/identity-check/sync", { method: "POST", token, body: {} });
}

/* ── The company's pot ───────────────────────────────────────────────────────────────────── */

/** `GET /legal-body-orders/:id/pot`: the body's noted pot, or none. The server reads no chain. */
export function getOrderPot(token: string, id: string): Promise<{ pot: OrderPotView | null }> {
  return request(`${orderPath(id)}/pot`, { token });
}

/** `POST /legal-body-orders/:id/pot`: the guardian notes the pot before its setup transaction.
 *  The door takes these five fields and no other, so exactly these five leave. A repeat of the
 *  same note answers the same view. */
export function declareOrderPot(
  token: string,
  id: string,
  body: {
    address: Address;
    saltNonce: string;
    ceilingUnits: string;
    agentWallet: Address;
    declarationVersion: string;
  },
): Promise<OrderPotView> {
  const sent = {
    address: body.address,
    saltNonce: body.saltNonce,
    ceilingUnits: body.ceilingUnits,
    agentWallet: body.agentWallet,
    declarationVersion: body.declarationVersion,
  };
  return request(`${orderPath(id)}/pot`, { method: "POST", token, body: sent });
}

/** `POST /legal-body-orders/:id/pot/off-record`: the pot off the public record; the pot itself,
 *  its money and its allowance are untouched. Reads no body. */
export function takePotOffRecord(token: string, id: string): Promise<OrderPotView> {
  return request(`${orderPath(id)}/pot/off-record`, { method: "POST", token });
}

/** `GET /legal-body-orders/:id/grant`: the order's grant as its frozen agreement states it, or
 *  none. */
export function getOrderGrant(token: string, id: string): Promise<OrderGrantView> {
  return request(`${orderPath(id)}/grant`, { token });
}

/** `POST /legal-body-orders/:id/grant/revocation-message`: the revocation of the order's grant as
 *  it stands, to sign. No body, and it writes nothing. Read as untrusted JSON before anything of it
 *  is shown or signed. */
export function grantRevocationMessage(token: string, id: string): Promise<unknown> {
  return request(`${orderPath(id)}/grant/revocation-message`, { method: "POST", token });
}

/** `POST /legal-body-orders/:id/grant/revocation`: the Guardian's signature. The door takes these
 *  two fields and no other, so exactly these two leave. The same post again answers the stored
 *  time. */
export function revokeOrderGrant(
  token: string,
  id: string,
  body: { issuedAt: string; signature: Hex },
): Promise<GrantRevocationResult> {
  const sent = { issuedAt: body.issuedAt, signature: body.signature };
  return request(`${orderPath(id)}/grant/revocation`, { method: "POST", token, body: sent });
}

/* ── The grant at the order, and the steps before its signature ──────────────────────────── */

/** `GET /legal-body-orders/grant-form`: whether this deployment's agreement takes a grant, and the
 *  form's rules. Read as untrusted JSON by `readGrantForm`. Writes nothing. */
export function getGrantForm(token: string): Promise<unknown> {
  return request("/legal-body-orders/grant-form", { token });
}

/** `POST /legal-body-orders/grant-preview`: the grant as the agreement would state it. Writes
 *  nothing. Read by `readServedGrant`. */
export function previewGrant(token: string, grant: Record<string, unknown>): Promise<unknown> {
  return request("/legal-body-orders/grant-preview", { method: "POST", token, body: { grant } });
}

/** `GET /legal-body-orders/:id/grant-safety`: the steps before the grant is served for signature,
 *  as they stand. Writes nothing and never names the address. */
export function getGrantSafety(token: string, id: string): Promise<GrantSafetyView> {
  return request(`${orderPath(id)}/grant-safety`, { token });
}

/** `GET /guardian-email?orderId=<id>`: the address for the Guardian's notices, and one the server
 *  offers while none is recorded. */
export function getGuardianEmail(token: string, orderId: string): Promise<GuardianEmailView> {
  return request(`/guardian-email?orderId=${encodeURIComponent(orderId)}`, { token });
}

/** `PUT /guardian-email`: the address recorded. The door reads `email` and nothing else. */
export function recordGuardianEmail(token: string, email: string): Promise<RecordedGuardianEmail> {
  return request("/guardian-email", { method: "PUT", token, body: { email } });
}

/* ── The presence check in World App, before the grant is served for signature ─────────────── */

/**
 * `POST /legal-body-orders/:id/presence`: a presence check of the draft's grant, opened with World,
 * or the one whose request is still open, answered again. For an account Novi Corpus admits without
 * World ID, the check passed at once: `admitted`, with no link. Where the deployment requires the
 * notice by email, this request queues it. Where the agreement's answer carried the Guardian's
 * notice, the version it carried is sent and nothing else; otherwise no body, as the door takes one
 * without.
 */
export function requestPresenceCheck(
  token: string,
  id: string,
  echo?: GuardianNoticeEcho,
): Promise<PresenceRequestAnswer> {
  const path = `${orderPath(id)}/presence`;
  if (echo === undefined) return request(path, { method: "POST", token });
  return request(path, {
    method: "POST",
    token,
    body: { guardianNoticeVersion: echo.guardianNoticeVersion },
  });
}

/** `GET /legal-body-orders/:id/presence/:checkId`: one check of the order, as it stands, settled
 *  first where World App answered. The door counts nothing against the doors' budget: the screen
 *  asks every few seconds while the request waits. */
export function getPresenceCheck(
  token: string,
  id: string,
  checkId: string,
): Promise<PresenceCheckStatus> {
  return request(`${orderPath(id)}/presence/${encodeURIComponent(checkId)}`, { token });
}

/** A public read: the answer as served, or why it could not be made. There is no third case, and
 *  no failure is ever reported as an answer. */
export type PublicRead<T> =
  | { kind: "answer"; body: T }
  | {
      kind: "could_not_check";
      reason: "rate_limited" | "unavailable" | "validation_error" | "network" | "timeout" | "malformed";
    };

const PUBLIC_REFUSALS: readonly PublicRefusal["error"][] = [
  "rate_limited",
  "unavailable",
  "validation_error",
];

function couldNotCheck<T>(
  reason: Extract<PublicRead<T>, { kind: "could_not_check" }>["reason"],
): PublicRead<T> {
  return { kind: "could_not_check", reason };
}

function isTimeout(e: unknown): boolean {
  return e instanceof ApiError && e.code === TIMEOUT_CODE;
}

/** The flat refusal's `error`, when it is one of the three the public routes answer. */
function publicRefusalReason(value: unknown): PublicRefusal["error"] | null {
  if (typeof value !== "object" || value === null) return null;
  const error = (value as { error?: unknown }).error;
  return PUBLIC_REFUSALS.find((r) => r === error) ?? null;
}

/** Enough of a record to read: an object that says whether there is a legal body. */
function isByAgentRecord(value: unknown): value is LegalBodyByAgent {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { legalBody?: unknown }).legalBody === "boolean"
  );
}

/** `GET <PUBLIC_API_ORIGIN>/legal-bodies/by-agent/:agentId`. A session bearer, when the caller
 *  has one, lets an owner's read of their own page count as `owner`. A missing token sends no
 *  header, as a stranger's read. */
export async function getLegalBodyByAgent(
  agentId: string,
  token?: string | null,
): Promise<PublicRead<LegalBodyByAgent>> {
  const path = `/legal-bodies/by-agent/${encodeURIComponent(agentId)}`;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${PUBLIC_API_ORIGIN}${path}`,
      // Never the browser's copy: the answer is public for 15 s, and a page that has just written
      // the agent's wallet asks again for the record that names it (`useRecordAfterWallet`).
      { method: "GET", headers, cache: "no-store" },
      clientBudgetMs("GET", path),
    );
  } catch (e) {
    return couldNotCheck(isTimeout(e) ? "timeout" : "network");
  }

  let json: unknown;
  try {
    json = await readJsonBounded<unknown>(res);
  } catch (e) {
    return couldNotCheck(isTimeout(e) ? "timeout" : "malformed");
  }

  if (res.status === 200 && isByAgentRecord(json)) return { kind: "answer", body: json };
  if (!res.ok) {
    const reason = publicRefusalReason(json);
    if (reason !== null) return couldNotCheck(reason);
  }
  return couldNotCheck("malformed");
}
