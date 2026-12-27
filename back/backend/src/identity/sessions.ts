import { randomBytes } from "node:crypto";
import { type AccessDeps, assertListed } from "../access/access";
import { accountTag } from "../accounts/accountId";
import {
  type CreatedSession,
  type IdentityProviderClient,
  StripeError,
  StripeKeyRejected,
  StripeNotFound,
  StripeUnavailable,
} from "../adapters/stripe/identityClient";
import {
  type ProviderOutcome,
  type ProviderSession,
  type ProviderStatusRead,
  type StatusOutcome,
  UnreadableSession,
  outcomeOf,
  statusOf,
  statusOutcomeOf,
} from "../adapters/stripe/mapSession";
import { type WorldIdDeps, realHumanState } from "../api/routes/worldId";
import { ApiError } from "../errors";
import { type PiiKeyring, decryptText, encryptText } from "../formation/pii";
import { guardianScopeMode } from "../legalBody/guardianScope";
import type { LegalTextSet } from "../legalBody/texts/sets";
import { opsLog } from "../observability/opsLog";
import type {
  GuardianIdentityCheck,
  NewGuardianIdentityCheck,
  NewIdentityEvent,
} from "../persistence/identityRepository";
import {
  type IdentitySession,
  type IdentitySessionRepository,
  RETURN_PATH,
  type SessionRead,
  type TypedNames,
} from "../persistence/identitySessionRepository";
import type { PersonScreener } from "../screening/personScreener";
import type { TaskTracker } from "../util/taskTracker";
import { nameOfRecord } from "./names";
import { type CheckDeps, CheckRefused, namesAgree, planCheck } from "./record";
import {
  type GuardianScopeDoorDeps,
  type ResidenceDeps,
  assertResidenceAtIdentityStart,
  logResidenceDiffers,
} from "./residence";
import { type IdentityDeps, agreesWithWorld, currentRecord, identityState } from "./state";
import { SYSTEM_ACTOR } from "./sweep";
import type { FailureReasonCode, IdentityState, Watchlist } from "./types";

/**
 * THE AUTOMATIC IDENTITY CHECK (identity check plan, Task 7): a guardian starts a check, is sent
 * to the provider, and the server writes the identity record itself from the provider's result,
 * read back over TLS with our key, after screening the person against the sanctions lists; later
 * it asks the provider to delete the session.
 *
 * World ID proves one real person; the identity check says who.
 *
 * Four entry points: `startSession` (the guardian's request), `sessionView` (what the card
 * shows), `syncSession` (a read of one session: the return from the provider, the card's check,
 * the webhook's wake-up), and `sweepSessions` (the scheduler: sessions nobody read lately, the
 * abandoned ones, the redactions due).
 *
 * The rules a provider result obeys to become a row are `identity/record.ts`'s (`planCheck`),
 * shared with the operator's `identity:record`. What is this module's own:
 *
 * - The name of record is the guardian's own: typed at the start, sealed in the session row
 *   (under the PII keyring, bound to the session and the field), compared with the document's at
 *   the completion (`namesAgree`; a difference is `name_mismatch`), and recorded as typed. The
 *   provider's extracted names are compared and dropped. On a sandbox, whose provider's test mode
 *   returns one sample person for everyone, neither the names are compared nor the duplicate rule
 *   run (ruling F4).
 * - The sanctions screen runs on the typed name and the birth date, which is read once, handed to
 *   the screen, and never stored or logged. A screen that errors is not a result: the session
 *   waits and the sweep reads it again.
 * - A session is read for its status alone (no expand, nothing of the person's) until the
 *   provider has verified it; only then is it read again for its outputs, its report and the birth
 *   date (`syncAt`). A redaction due is asked after a status read too.
 * - A session is read as the deployment's mode, under our reference: a read in the other mode, or
 *   naming another session, is dropped. A session under redaction has no outcome.
 * - Three failed attempts, a final code, a cancellation or the session's days running out write a
 *   failed row and close the session; a completion closes it with its row. A closed session takes
 *   no write: two reads racing to close one session leave one row, the other answering
 *   `unchanged`.
 * - An operator's row written while a session is open stands: the session's next completion,
 *   failure, abandon or reuse closes it without a row of its own (`writtenOver`), its redaction due
 *   at once (unless the operator's row is a review, which keeps the usual delay for the operator).
 *   The adapter never writes over an operator's row.
 * - A revocation is never undone without an operator: a result for a tenant whose latest pass has
 *   a revocation after it lands in review (`provider_flag`), never `passed`; the start stays open.
 * - The provider is asked to delete a session `redactAfterDays` after its row, or after the
 *   operator's decision when the row went to review.
 * - Where the deployment asks where the Guardian lives (`guardianScope`), the start reads the
 *   Guardian's declaration once rule 2 has been read and before the names (rule 1b), and a
 *   completion compares the document's country with it: one warning when they differ, the row
 *   unchanged.
 *
 * What never leaves this module: a name, a birth date, an email, a nullifier, the provider's
 * session id in an answer, or the provider's error sentence. An ops line carries our session id,
 * the tenant as its first ten characters, statuses and codes. A refusal is an `ApiError` whose
 * message is one string literal in its throwing function. The rows carry `operator: null` and
 * their events `actor: system`.
 *
 * The identity record and the sessions table must share one database: a completion writes the
 * row and closes the session in one transaction.
 */

/**
 * Where the Guardian lives and the Guardian's notice, as the identity check reads them: the
 * Guardian's declarations (the residence doors' record, read with the check's `environment`), and
 * the pair's needs and LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX, which decide what the start asks
 * (`guardianScopeMode` over the check's `environment`). The record and the switch are the ones
 * every door that creates a company or an order holds (`GuardianScopeDoorDeps`): `main.ts` hands
 * them this one object.
 */
export interface IdentityGuardianScopeDeps extends GuardianScopeDoorDeps {
  texts: Pick<LegalTextSet, "productionNeeds">;
}

export interface IdentitySessionDeps {
  identity: IdentityDeps & { nameHmacKey: Buffer };
  world: WorldIdDeps | undefined;
  /**
   * Where the Guardian lives, for the start's rule 1b and the completion's comparison of the
   * document's country. The wiring builds it wherever it builds the check, over the one record of
   * declarations the residence doors read. Absent (a test's deps), the start asks nothing of where
   * the Guardian lives and no country is compared.
   */
  guardianScope?: IdentityGuardianScopeDeps;
  sessions: IdentitySessionRepository;
  provider: IdentityProviderClient;
  /** Always set on production (the boot rule); absent on a sandbox, the search is not run. */
  screener: PersonScreener | undefined;
  environment: "sandbox" | "production";
  /** Our site's origin: the person comes back to a path on it. */
  webOrigin: string;
  /**
   * Records a screen that gave a verdict (`clear` or `hit`) in the screenings table, as a record
   * only: the account, the verdict and the completion's instant, never the name. Set by the
   * identity wiring where the screener is built; absent, nothing is recorded. A throw here never
   * fails the check: one warning, `identity_screen_not_recorded { sessionId }`.
   */
  recordScreen?: (entry: { tenantId: string; verdict: "clear" | "hit"; at: number }) => void;
  limits: {
    sessionDays: number;
    maxPerDay: number;
    attemptsPerSession: number;
    redactAfterDays: number;
  };
  /** The background tasks a webhook starts (the receiver's), carried with the service. */
  tasks: TaskTracker;
  /**
   * The access list (`src/access/access.ts`), the one object the app holds: where it is required,
   * a start by an account not on it is refused before anything else (`startSession`). A check
   * already started is read to its end: the view, the sync, the sweep and the webhook never read
   * it. Absent, no start reads it.
   */
  access?: AccessDeps;
  /** Unix milliseconds; `Date.now` when absent. */
  now?: () => number;
}

/**
 * Who a verified session waits on: `system` while our screen has given no verdict (the sweep
 * reads it again by itself), `operator` once its result waits for a person (`waitsForOperator`).
 * The words say who acts, never why.
 */
export type SessionHold = "system" | "operator";

export type SessionView =
  | { status: "none" }
  | {
      status: "open";
      sessionId: string;
      startedAt: number;
      attemptsLeft: number;
      lastErrorCode: string | null;
      /** The provider is processing the person's attempt. Never true while the session is held. */
      reading: boolean;
      /** Who a verified session waits on; null unless the provider verified it. */
      held: SessionHold | null;
    };

export type SyncOutcome =
  | "unchanged"
  | "processing"
  | "attempt_failed"
  | "completed"
  | "closed"
  | "screen_pending"
  | "redacted"
  | "dropped";

export interface StartedSession {
  /** Ours, never the provider's. */
  sessionId: string;
  /** The provider's page the person is sent to. */
  url: string;
  expiresAt: number;
}

export interface SweepCounts {
  synced: number;
  abandoned: number;
  redactRequested: number;
  redacted: number;
  errors: number;
}

/** The AAD of one typed name in the sessions table: the session and the field, so a ciphertext
 *  moved to another session or another field fails to decrypt. */
export const IDENTITY_SESSION_AAD = (sessionId: string, field: "first" | "last") =>
  `identity-session|${sessionId}|${field}`;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** How long the provider's page stays open for the person, as the answer states it. */
const URL_LIFETIME_MS = 48 * HOUR_MS;
/** A verified guardian may renew within this window before the expiry. The site's card copies it
 *  (the drift guard, `legalBodyInterfaceTypes.test.ts`, holds the two equal). */
export const RENEWAL_WINDOW_MS = 90 * DAY_MS;
/** The window of the daily cap on sessions started. */
const DAILY_WINDOW_MS = DAY_MS;
/** The sweep reads again an open session nobody read for this long. */
const REREAD_AFTER_MS = 2 * 60_000;
const SWEEP_BATCH = 50;
/** A screen pending longer than this raises a CRITICAL line at each sweep (ruling F5). */
const SCREEN_PENDING_ALARM_MS = 24 * HOUR_MS;
/** Reviews waiting for a decision are few (an operator decides each); read many at once. */
const DECISION_BATCH = 500;
/** A review undecided longer than this raises a warning at each sweep (ruling F7). */
const REVIEW_WAITING_ALARM_MS = 7 * DAY_MS;
/** The longest typed name, in code points. The site's card copies it (the drift guard). */
export const NAME_MAX_CODE_POINTS = 100;
/** Control, format, surrogate, private-use and unassigned characters. */
const OTHER_CHARACTER = /\p{C}/u;
const DEFAULT_RETURN_PATH = "/legal-body";
/** The query the provider sends the person back with, `?identityCheck=returned`, read by the
 *  site's card (the drift guard holds its copy equal). */
export const IDENTITY_RETURN_PARAM = "identityCheck";
export const IDENTITY_RETURN_VALUE = "returned";
/** The decisions that settle a review: the operator's acceptance, refusal or name correction. */
const DECISIONS: ReadonlySet<NewIdentityEvent["kind"]> = new Set([
  "accepted",
  "refused",
  "name_corrected",
]);

const clockOf = (deps: IdentitySessionDeps): number => (deps.now ?? Date.now)();
const tenantTag = (tenantId: string): string => accountTag(tenantId);
const days = (n: number): number => n * DAY_MS;
/** The provider's mode a session of this deployment must read. */
const livemodeOf = (deps: IdentitySessionDeps): boolean => deps.environment === "production";
/**
 * The level of a session parked for an operator (`waitsForOperator`): CRITICAL on production,
 * where the guardian cannot pass the gate until a person acts; a warning on a sandbox (decided 24
 * November).
 */
const parkedLevel = (
  deps: IdentitySessionDeps,
): { level: "error"; severity: "CRITICAL" } | { level: "warn" } =>
  deps.environment === "production" ? { level: "error", severity: "CRITICAL" } : { level: "warn" };

// ── the refusals ────────────────────────────────────────────────────────────────────────────

function alreadyVerified(): never {
  throw new ApiError(
    "identity_already_verified",
    409,
    "the guardian's identity is already verified: a renewal opens 90 days before it is due",
  );
}

function underReview(): never {
  throw new ApiError(
    "identity_under_review",
    409,
    "the guardian's identity check is being reviewed: the result will show here once it is decided",
  );
}

/**
 * A start waits while the tenant's latest row is a review, whatever the state reads (a renewal's
 * review over a pass that still counts reads `verified`): a session opened over it would bury it,
 * and a buried review is never decided (ruling F7).
 */
function assertNoReviewStanding(deps: IdentitySessionDeps, tenantId: string): void {
  if (deps.identity.repo.latest(tenantId)?.status === "needs_review") underReview();
}

/**
 * Start rule 2, as the tenant's rows read now: the latest row a review (`assertNoReviewStanding`),
 * or a pass with more than 90 days left, refuses the start 409. Read at the start, and again once
 * the reuse of an open session is done, before the provider session is made.
 */
function assertMayStart(deps: IdentitySessionDeps, tenantId: string, now: number): void {
  assertNoReviewStanding(deps, tenantId);
  const standing = standingAtStart(deps, tenantId, now);
  if (standing.state === "verified" && (standing.expiresAt ?? 0) - now > RENEWAL_WINDOW_MS)
    alreadyVerified();
  if (standing.state === "needs_review") underReview();
}

// ── where the Guardian lives ────────────────────────────────────────────────────────────────

/** The Guardian's declarations, read with the check's environment; undefined where not wired. */
function residenceDepsOf(deps: IdentitySessionDeps): ResidenceDeps | undefined {
  const scope = deps.guardianScope;
  return scope === undefined
    ? undefined
    : { repo: scope.residences, environment: deps.environment };
}

/** Start rule 1b (`assertResidenceAtIdentityStart`), on the mode the check's environment, the
 *  pair's needs and the switch give. Nothing where `guardianScope` is not wired. */
function assertResidenceAtStart(deps: IdentitySessionDeps, tenantId: string): void {
  const scope = deps.guardianScope;
  if (scope === undefined) return;
  const mode = guardianScopeMode(scope.texts, deps.environment, scope.onSandbox);
  const residence = { repo: scope.residences, environment: deps.environment };
  assertResidenceAtIdentityStart(residence, deps.world, deps.identity.repo, tenantId, mode);
}

function providerUnavailable(): never {
  throw new ApiError(
    "identity_provider_unavailable",
    503,
    "identity verification is unavailable at the moment: try again in a few minutes",
  );
}

type ProviderOp = "create" | "retrieve" | "cancel" | "redact";

/**
 * A provider call that failed: one ops line by its class (a refused key CRITICAL), with the HTTP
 * status, the provider's machine code and its request id, never its sentence; then 503. Anything
 * that is not the provider's error is thrown on as it is.
 */
function providerFailed(op: ProviderOp, err: unknown, ids: Record<string, string>): never {
  if (!(err instanceof StripeError)) throw err;
  const fields = { op, status: err.status, code: err.code, requestId: err.requestId, ...ids };
  if (err instanceof StripeKeyRejected)
    opsLog("identity_provider_key_rejected", { level: "error", severity: "CRITICAL", ...fields });
  else if (err instanceof StripeUnavailable)
    opsLog("identity_provider_unavailable", { level: "warn", ...fields });
  else opsLog("identity_provider_error", { level: "error", ...fields });
  providerUnavailable();
}

// ── the guardian ────────────────────────────────────────────────────────────────────────────

/**
 * The guardian's World row for the guardian action, whose nullifier the session and its rows
 * copy. On production it must be a real human's (`realHumanState`); a sandbox takes any row. Else
 * 403 with the gate's sentence.
 */
function guardianNullifier(deps: IdentitySessionDeps, tenantId: string): string {
  if (deps.environment === "production") {
    const state = realHumanState(deps.world, tenantId, "production");
    if (state.ok) return state.verification.nullifier;
  } else {
    const row = deps.world?.store.findByTenant(tenantId, deps.world.cfg.action);
    if (row !== undefined) return row.nullifier;
  }
  throw new ApiError(
    "guardian_not_verified",
    403,
    "the guardian must complete World ID verification first",
  );
}

/**
 * The tenant's identity as a start reads it: as the deployment reads it, and as `/me` shows it,
 * so a record of another person than the account's current World row (`agreesWithWorld`) reads
 * as none and does not stand in the way of the account's own check. The expiry is the counting
 * pass's, when verified.
 */
function standingAtStart(
  deps: IdentitySessionDeps,
  tenantId: string,
  now: number,
): { state: IdentityState; expiresAt: number | null } {
  const { repo } = deps.identity;
  const state = identityState(repo, tenantId, now, deps.environment);
  const record =
    state === "verified"
      ? currentRecord(repo, tenantId, now, deps.environment)
      : repo.latest(tenantId);
  if (record !== undefined && !agreesWithWorld(record, deps.world, tenantId))
    return { state: "none", expiresAt: null };
  return { state, expiresAt: state === "verified" ? (record?.expiresAt ?? null) : null };
}

// ── the typed names ─────────────────────────────────────────────────────────────────────────

/** One typed name: trimmed, 1 to 100 code points, no character of class `\p{C}`. */
function typedName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const length = [...trimmed].length;
  if (length < 1 || length > NAME_MAX_CODE_POINTS || OTHER_CHARACTER.test(trimmed))
    return undefined;
  return trimmed;
}

function typedNamesOf(input: { firstName: string; lastName: string }): {
  first: string;
  last: string;
} {
  const first = typedName(input.firstName);
  const last = typedName(input.lastName);
  if (first === undefined || last === undefined)
    throw new ApiError(
      "validation_error",
      400,
      "the first and the last name must each be 1 to 100 characters, as printed on the document, with no control or invisible character",
    );
  return { first, last };
}

function returnPathOf(value: string | undefined): string {
  const path = value ?? DEFAULT_RETURN_PATH;
  if (typeof path !== "string" || !RETURN_PATH.test(path))
    throw new ApiError(
      "validation_error",
      400,
      "returnPath must be a path on this site: a / then up to 200 letters, digits, -, _ or /",
    );
  return path;
}

function sealTyped(
  pii: PiiKeyring,
  sessionId: string,
  names: { first: string; last: string },
): TypedNames {
  const seal = (field: "first" | "last", value: string) => {
    const { ciphertext, iv } = encryptText(pii, value, IDENTITY_SESSION_AAD(sessionId, field));
    return { ciphertext, iv };
  };
  return {
    first: seal("first", names.first),
    last: seal("last", names.last),
    keyId: pii.current.id,
  };
}

/**
 * The session's typed names, decrypted; null when it holds none. Names that cannot be read (a key
 * this deployment no longer holds, or damaged) write one CRITICAL ops line, ids only, and answer
 * 503 rather than a bare 500.
 */
function openTyped(
  deps: IdentitySessionDeps,
  session: IdentitySession,
): { first: string; last: string } | null {
  const sealed = session.typedNames;
  if (sealed === null) return null;
  const { pii } = deps.identity;
  try {
    const open = (field: "first" | "last") =>
      decryptText(
        pii,
        { ...sealed[field], keyId: sealed.keyId },
        IDENTITY_SESSION_AAD(session.sessionId, field),
      );
    return { first: open("first"), last: open("last") };
  } catch {
    opsLog("identity_session_names_unreadable", {
      level: "error",
      severity: "CRITICAL",
      sessionId: session.sessionId,
      keyId: sealed.keyId,
    });
    throw new ApiError(
      "identity_unavailable",
      503,
      "identity verification is unavailable on this deployment at the moment",
    );
  }
}

/** The same sealed names: a person who started again in between typed new ones. */
function sameSealed(a: TypedNames | null, b: TypedNames | null): boolean {
  if (a === null || b === null) return false;
  return (
    a.keyId === b.keyId &&
    a.first.ciphertext.equals(b.first.ciphertext) &&
    a.last.ciphertext.equals(b.last.ciphertext)
  );
}

// ── start ───────────────────────────────────────────────────────────────────────────────────

/**
 * Starts the guardian's identity check, or reuses the one under way. The rules, numbered as the
 * plan numbers them (rule 5 is checked before rule 3, which may seal the names):
 *
 * 0. The access list, where it is required: an account not on it is refused 403
 *    `access_by_invitation` before anything is read, the provider asked or a row written.
 * 1. A World row for the guardian action (on production a real human's), else 403
 *    `guardian_not_verified`.
 * 2. The latest row a review, whatever the state reads: 409 `identity_under_review`. Verified
 *    with more than 90 days left: 409 `identity_already_verified`; under review: 409
 *    `identity_under_review`; anything else goes on. Read again once rule 3 is done, over the
 *    latest row as it then stands (`assertMayStart`).
 * 1b. Read after rule 2's first read, so a Guardian already verified is told that first, and
 *    before the names: where the deployment asks where the Guardian lives, the Guardian's current
 *    declaration, in scope, not held, newer than the tenant's pass, and made with the notice
 *    served (`assertResidenceAtIdentityStart`: 409 `residence_not_declared`, 403
 *    `residence_not_served`, 409 `residence_under_review`, 409 `residence_to_confirm`, 409
 *    `guardian_notice_outdated`). The start's body does not change: what the screen showed is on
 *    the declaration's row.
 * 3. An open session: past its days, or canceled or redacted at the provider, it is closed as
 *    abandoned and a new one opens; a result that has come is read first (409
 *    `identity_already_verified` on a pass, 409 `identity_under_review` on a review or a result
 *    still being read); a session waiting for the person, under the attempt limit once its last
 *    attempt is counted, takes the new typed names and answers its fresh URL.
 * 4. The daily cap, closed sessions counted: 429 `identity_session_limit`.
 * 5. The names (each trimmed, 1 to 100 code points, no `\p{C}` character) and the return path (a
 *    path on our site, `/legal-body` by default), else 400 `validation_error`.
 * 6. The provider session, created under our session id (its reference and idempotency key): a
 *    mode that is not the deployment's, an unavailable provider or a refused key answer 503.
 * 7. In one transaction, the `started` row by the system and the session, the typed names sealed
 *    to it, held to the tenant's latest row as read before rule 2's second read. A session
 *    another start opened meanwhile, or a row written meanwhile (an operator's), cancels the
 *    provider session just created, and the start runs once more, every rule read again: the open
 *    session is reused, the row refuses the start or lets it go on. A second change answers 503.
 * 8. Our session id, the provider's URL and its expiry 48 hours on.
 */
export async function startSession(
  deps: IdentitySessionDeps,
  tenantId: string,
  input: { firstName: string; lastName: string; returnPath?: string },
): Promise<StartedSession> {
  assertListed(deps.access, tenantId);
  return start(deps, tenantId, input, true);
}

async function start(
  deps: IdentitySessionDeps,
  tenantId: string,
  input: { firstName: string; lastName: string; returnPath?: string },
  mayRetry: boolean,
): Promise<StartedSession> {
  const now = clockOf(deps);
  const nullifier = guardianNullifier(deps, tenantId);
  assertMayStart(deps, tenantId, now);
  assertResidenceAtStart(deps, tenantId);
  const typed = typedNamesOf(input);
  const returnPath = returnPathOf(input.returnPath);

  const open = deps.sessions.openForTenant(tenantId);
  if (open !== undefined) {
    const reused = await reuseOpen(deps, open, typed, now);
    if (reused !== undefined) return reused;
  }

  const { repo } = deps.identity;
  // The row the start holds itself to, then rule 2 read again over it: the reuse awaited the
  // provider and may have closed the session, and an operator's row may land at any moment (its
  // command is another process). A row written before this read, the guards see; one written
  // after it, the opening transaction does (decided 24 November).
  const latestRead = repo.latest(tenantId)?.checkId ?? null;
  assertMayStart(deps, tenantId, now);

  if (deps.sessions.countCreatedSince(tenantId, now - DAILY_WINDOW_MS) >= deps.limits.maxPerDay)
    throw new ApiError(
      "identity_session_limit",
      429,
      "too many identity checks were started on this account today: try again tomorrow",
    );

  const sessionId = randomBytes(16).toString("hex");
  const origin = deps.webOrigin.replace(/\/+$/, "");
  const created = await createAtProvider(
    deps,
    tenantId,
    sessionId,
    `${origin}${returnPath}?${IDENTITY_RETURN_PARAM}=${IDENTITY_RETURN_VALUE}`,
  );

  const opened = repo.transaction(() => {
    // Another start of this tenant may have opened a session while the provider answered, or an
    // operator written a row (a review with a sanctions hit, a pass): a `started` row over it would
    // bury it, so the start reads its rules again (decided 24 November).
    if (deps.sessions.openForTenant(tenantId) !== undefined) return false;
    if ((repo.latest(tenantId)?.checkId ?? null) !== latestRead) return false;
    const startedRow = repo.append(
      {
        nullifier,
        tenantId,
        provider: "stripe",
        providerRef: created.providerRef,
        subject: sessionId,
        status: "started",
        supersedesCheckId: null,
        startedAt: now,
        completedAt: null,
        expiresAt: null,
        names: null,
        nameHmac: null,
        documentCountry: null,
        documentType: null,
        documentExpired: null,
        liveness: null,
        watchlist: null,
        reviewReasons: [],
        environment: deps.environment,
        synthetic: deps.environment === "sandbox",
        operator: null,
        operatorOsUser: null,
      },
      {
        kind: "recorded",
        at: now,
        actor: SYSTEM_ACTOR,
        actorOsUser: null,
        reasonCode: "session_started",
        reason: null,
      },
    );
    deps.sessions.insert({
      sessionId,
      tenantId,
      nullifier,
      provider: "stripe",
      providerRef: created.providerRef,
      environment: deps.environment,
      livemode: livemodeOf(deps),
      returnPath,
      createdAt: now,
      startedCheckId: startedRow.checkId,
      typedNames: sealTyped(deps.identity.pii, sessionId, typed),
    });
    return true;
  });
  if (!opened) {
    await cancelOrphan(deps, created.providerRef, sessionId);
    if (mayRetry) return start(deps, tenantId, input, false);
    providerUnavailable();
  }
  opsLog("identity_session_started", { tenant: tenantTag(tenantId), sessionId });
  return { sessionId, url: created.url, expiresAt: now + URL_LIFETIME_MS };
}

async function createAtProvider(
  deps: IdentitySessionDeps,
  tenantId: string,
  sessionId: string,
  returnUrl: string,
): Promise<CreatedSession> {
  const ids = { tenant: tenantTag(tenantId), sessionId };
  let created: CreatedSession;
  try {
    created = await deps.provider.createSession({
      clientReferenceId: sessionId,
      returnUrl,
      idempotencyKey: sessionId,
    });
  } catch (e) {
    providerFailed("create", e, ids);
  }
  // The boot rules hold the key to the deployment's mode; a session in the other mode means they
  // did not, and nothing is written from it.
  if (created.livemode !== livemodeOf(deps)) {
    opsLog("identity_provider_mode_mismatch", {
      level: "error",
      severity: "CRITICAL",
      ...ids,
      livemode: created.livemode,
      environment: deps.environment,
    });
    providerUnavailable();
  }
  // The session would check less, or other, than the document settings sent (the client compares
  // Stripe's answer with them): it is canceled before its URL reaches anyone, and nothing is
  // written from it.
  if (created.settingsMismatch !== null) {
    opsLog("identity_provider_settings_mismatch", {
      level: "error",
      severity: "CRITICAL",
      ...ids,
      field: created.settingsMismatch,
    });
    await cancelOrphan(deps, created.providerRef, sessionId);
    providerUnavailable();
  }
  return created;
}

/** A provider session no row points at (a start lost the race to another, or Stripe made it with
 *  settings other than those sent): canceled, best effort. */
async function cancelOrphan(
  deps: IdentitySessionDeps,
  providerRef: string,
  sessionId: string,
): Promise<void> {
  try {
    await deps.provider.cancelSession(providerRef);
  } catch (e) {
    opsLog("identity_session_orphan_not_canceled", {
      level: "warn",
      sessionId,
      status: e instanceof StripeError ? e.status : null,
    });
  }
}

/**
 * Start rule 3, an open session: the answer that reuses it, or undefined once it is closed and a
 * new session may open. Throws the refusals a result read here decides (ruling R6).
 */
async function reuseOpen(
  deps: IdentitySessionDeps,
  open: IdentitySession,
  typed: { first: string; last: string },
  now: number,
): Promise<StartedSession | undefined> {
  const { sessionId } = open;
  if (now - open.createdAt >= days(deps.limits.sessionDays)) {
    const redactionRequested = await endAtProvider(deps, open);
    closeAbandoned(deps, open, now, "expired");
    if (redactionRequested) deps.sessions.markRedactionRequested(sessionId, now);
    return undefined;
  }
  // An operator's row written over the session closes it: a new session opens.
  if (closedIfWrittenOver(deps, sessionId, now)) return undefined;
  // The status alone: nothing of the person's is asked of a session that may only be waiting.
  const read = await retrievedStatus(deps, open);
  if (read.redaction === null && (read.status === "verified" || read.status === "processing")) {
    // A result has come, or is being processed: read on as a sync reads it, from this status.
    if ((await syncAt(deps, sessionId, now, read)) === "dropped") providerUnavailable();
    const fresh = deps.sessions.byId(sessionId);
    if (fresh !== undefined && fresh.closedAt === null) underReview();
    assertNoReviewStanding(deps, open.tenantId);
    const { state } = standingAtStart(deps, open.tenantId, now);
    if (state === "verified") alreadyVerified();
    if (state === "needs_review") underReview();
    return undefined;
  }
  // Waiting for the person, canceled, or redacted: the read counts an attempt not yet counted and
  // may close the session (the limit reached, a final code, a cancellation). A verified status was
  // taken above.
  const outcome = applyStatus(deps, open, read, now);
  if (outcome === "dropped" || outcome === "verified") providerUnavailable();
  if (outcome === "redacted") {
    closeAbandoned(deps, open, now, "redacted");
    return undefined;
  }
  const fresh = deps.sessions.byId(sessionId);
  if (fresh === undefined || fresh.closedAt !== null) return undefined;
  if (read.url === null) providerUnavailable();
  const replaced = deps.identity.repo.transaction(() => {
    const current = deps.sessions.byId(sessionId);
    if (current === undefined || current.closedAt !== null) return false;
    deps.sessions.setTypedNames(sessionId, sealTyped(deps.identity.pii, sessionId, typed), now);
    return true;
  });
  if (!replaced) return undefined;
  opsLog("identity_session_reused", { tenant: tenantTag(open.tenantId), sessionId });
  return { sessionId, url: read.url, expiresAt: now + URL_LIFETIME_MS };
}

// ── view ────────────────────────────────────────────────────────────────────────────────────

/** What the card shows: the tenant's open session, ids and counts only, or none. */
export function sessionView(deps: IdentitySessionDeps, tenantId: string): SessionView {
  const open = deps.sessions.openForTenant(tenantId);
  if (open === undefined) return { status: "none" };
  return {
    status: "open",
    sessionId: open.sessionId,
    startedAt: open.createdAt,
    attemptsLeft: Math.max(0, deps.limits.attemptsPerSession - open.failedAttempts),
    lastErrorCode: open.lastErrorCode,
    reading: open.lastStatus === "processing",
    held:
      open.lastStatus !== "verified"
        ? null
        : open.screenPendingSince !== null
          ? "system"
          : "operator",
  };
}

// ── sync ────────────────────────────────────────────────────────────────────────────────────

/**
 * Reads one session at the provider and acts on what it finds:
 *
 * - closed already, or unknown: `unchanged`, nothing read;
 * - under redaction: `redacted` (marked once the provider says it is), nothing recorded;
 * - in the other mode, or naming another session: `dropped`, one ops line, nothing written;
 * - waiting, or being read: `processing`;
 * - a failed attempt: counted once per provider report (ruling R5), `attempt_failed`; the one
 *   that reaches the limit, or a final code, writes the failed row and closes: `closed`;
 * - canceled: the failed row, abandoned, `closed`;
 * - verified: the screen, then the row (`completed`), or `screen_pending` when the screen errored
 *   (no row; the sweep reads it again). A result the record's rules refuse leaves the session
 *   open for an operator, with one ops line (CRITICAL on production): `unchanged`;
 * - an operator's row written since the session's `started` row, met where the session would
 *   write its own (a completion, the failure that closes, a cancellation): the session closes
 *   without a row, its redaction due at once, one ops line (`identity_session_superseded`):
 *   `closed`.
 *
 * The provider's errors answer 503 `identity_provider_unavailable` after their ops line.
 */
export function syncSession(deps: IdentitySessionDeps, sessionId: string): Promise<SyncOutcome> {
  return syncAt(deps, sessionId, clockOf(deps));
}

async function syncAt(
  deps: IdentitySessionDeps,
  sessionId: string,
  now: number,
  known?: ProviderStatusRead,
): Promise<SyncOutcome> {
  const session = deps.sessions.byId(sessionId);
  if (session === undefined || session.closedAt !== null) return "unchanged";
  if (waitsForOperator(session) && !rowWrittenSince(deps, session, session.lastReadAt as number))
    return lookedAt(deps, session, now);
  // The status first, with nothing of the person's in it; the outputs only once the provider has
  // verified the session. A session read verified before (its screen pending, or an operator's
  // row since) goes straight to its outputs: a verified session is final at the provider.
  if (session.lastStatus !== "verified") {
    const settled = applyStatus(
      deps,
      session,
      known ?? (await retrievedStatus(deps, session)),
      now,
    );
    if (settled !== "verified") return settled;
  }
  const { read, dobRefused } = await readWithDob(deps, session);
  return applyRead(deps, session, read, dobRefused, now);
}

/**
 * A verified result the record's rules refused (or one without typed names) waits for an
 * operator: open, its last read verified, no screen pending. A verified session is final at the
 * provider, so nothing there can change the plan; only an operator's row can (`rowWrittenSince`),
 * and the read it wakes closes the session without a row (`writtenOver`).
 */
function waitsForOperator(session: IdentitySession): boolean {
  return (
    session.lastStatus === "verified" &&
    session.screenPendingSince === null &&
    session.lastReadAt !== null
  );
}

/**
 * Whether a row of the tenant was written after the session's `started` row, with an event since
 * `sinceMs`: the system writes no other row for a tenant while its session is open, so this is an
 * operator's.
 */
function rowWrittenSince(
  deps: IdentitySessionDeps,
  session: IdentitySession,
  sinceMs: number,
): boolean {
  const { repo } = deps.identity;
  return repo
    .list(session.tenantId)
    .some(
      (row) =>
        row.checkId > session.startedCheckId &&
        repo.events(row.checkId).some((e) => e.at > sinceMs),
    );
}

/**
 * A session waiting for an operator, looked at and not read: no provider read, no birth date, no
 * screen, no ops line. Its read time moves to now, so the sweep's queue (least recently read
 * first) moves past it, and an operator's row written after this look is the next look's signal.
 */
function lookedAt(deps: IdentitySessionDeps, session: IdentitySession, now: number): SyncOutcome {
  onOpenSession(deps, session.sessionId, (fresh) => {
    deps.sessions.recordRead(fresh.sessionId, {
      at: now,
      status: fresh.lastStatus ?? "verified",
      lastErrorCode: fresh.lastErrorCode,
      failedAttempts: fresh.failedAttempts,
      reportId: fresh.reportId,
    });
  });
  return "unchanged";
}

/** One read at the provider; its failure is the provider's (`providerFailed`). */
async function retrieved(
  deps: IdentitySessionDeps,
  session: IdentitySession,
  opts: { withDob: boolean },
): Promise<ProviderSession> {
  try {
    return await deps.provider.retrieveSession(session.providerRef, opts);
  } catch (e) {
    providerFailed("retrieve", e, { sessionId: session.sessionId });
  }
}

/** One read of the status alone; its failure is the provider's (`providerFailed`). */
async function retrievedStatus(
  deps: IdentitySessionDeps,
  session: IdentitySession,
): Promise<ProviderStatusRead> {
  try {
    return await deps.provider.retrieveStatus(session.providerRef);
  } catch (e) {
    providerFailed("retrieve", e, { sessionId: session.sessionId });
  }
}

/**
 * The read with the birth date (rulings R3 and R11): the provider serves it only under the recent
 * detailed results permission and within 48 hours of processing, and refuses the read otherwise
 * (400, or 403 as a refused key). A refusal is read again once without it, and the key is
 * reported CRITICAL only if that read is refused too.
 */
async function readWithDob(
  deps: IdentitySessionDeps,
  session: IdentitySession,
): Promise<{ read: ProviderSession; dobRefused: boolean }> {
  try {
    return {
      read: await deps.provider.retrieveSession(session.providerRef, { withDob: true }),
      dobRefused: false,
    };
  } catch (e) {
    if (!(e instanceof StripeError) || (e.status !== 400 && e.status !== 403))
      providerFailed("retrieve", e, { sessionId: session.sessionId });
  }
  return { read: await retrieved(deps, session, { withDob: false }), dobRefused: true };
}

/**
 * `fn` over the session as it stands, in one transaction of the identity record and the sessions
 * table: a session closed meanwhile (another read completed it) is left as it is, `unchanged`.
 */
function onOpenSession<T>(
  deps: IdentitySessionDeps,
  sessionId: string,
  fn: (fresh: IdentitySession) => T,
): T | "unchanged" {
  return deps.identity.repo.transaction(() => {
    const fresh = deps.sessions.byId(sessionId);
    if (fresh === undefined || fresh.closedAt !== null) return "unchanged";
    return fn(fresh);
  });
}

/**
 * Whether a row of the tenant was written over the session while it was open, by someone else
 * than this session: a row newer than its `started` row that is not the session's own (the
 * session's rows carry `operator: null` and its id as their subject, and it writes no other row
 * before it closes), so an operator's. Such a session writes no row of its own any more: the
 * operator's row stands, and the adapter never writes over it.
 */
function writtenOver(deps: IdentitySessionDeps, session: IdentitySession): boolean {
  return deps.identity.repo
    .list(session.tenantId)
    .some(
      (row) =>
        row.checkId > session.startedCheckId &&
        !(row.operator === null && row.subject === session.sessionId),
    );
}

/**
 * Inside the caller's transaction, on a session `writtenOver`: closed without a row (its typed
 * names erased with the close), its redaction due at once (`supersededRedactDue`). The caller
 * writes the ops line (`logSuperseded`) once the transaction is done.
 */
function closeSuperseded(
  deps: IdentitySessionDeps,
  fresh: IdentitySession,
  now: number,
  reportId: string | null,
): "superseded" {
  deps.sessions.close(fresh.sessionId, {
    at: now,
    completedCheckId: null,
    reportId,
    redactDueAt: supersededRedactDue(deps, fresh.tenantId, now),
  });
  return "superseded";
}

/**
 * When a superseded session's redaction falls due: at its close, so the job's next pass (or the
 * pass that closed it) asks the provider to delete it. Nothing of ours needs the session at the
 * provider any more: the operator's row stands. Except when that row is a review: the operator
 * may still read the session at the provider to decide it, so it keeps `redactAfterDays`.
 */
function supersededRedactDue(deps: IdentitySessionDeps, tenantId: string, now: number): number {
  return deps.identity.repo.latest(tenantId)?.status === "needs_review"
    ? now + days(deps.limits.redactAfterDays)
    : now;
}

/** `identity_session_superseded { sessionId, redaction }`: `now` when the redaction fell due at
 *  the close, `later` when it waits for the operator's review. Read from the closed row. */
function logSuperseded(deps: IdentitySessionDeps, sessionId: string): void {
  const closed = deps.sessions.byId(sessionId);
  const redaction =
    closed !== undefined && closed.redactDueAt !== null && closed.redactDueAt === closed.closedAt
      ? "now"
      : "later";
  opsLog("identity_session_superseded", { sessionId, redaction });
}

/**
 * The session closed without a row when an operator's row was written over it (`writtenOver`), in
 * a transaction of its own: true when it closed so here.
 */
function closedIfWrittenOver(
  deps: IdentitySessionDeps,
  sessionId: string,
  now: number,
  reportId?: string | null,
): boolean {
  const result = onOpenSession(deps, sessionId, (fresh) =>
    writtenOver(deps, fresh)
      ? closeSuperseded(deps, fresh, now, reportId === undefined ? fresh.reportId : reportId)
      : ("open" as const),
  );
  if (result !== "superseded") return false;
  logSuperseded(deps, sessionId);
  return true;
}

/**
 * The read as the sessions table records it. The report id stays the stored one: it moves only
 * with a failed attempt counted (`attemptFailed`) and with the completion, so a report a read
 * names while its attempt is still being processed is counted once that attempt fails, and never
 * twice.
 */
function readOf(
  fresh: IdentitySession,
  read: Pick<ProviderStatusRead, "status" | "lastErrorCode">,
  now: number,
  dobNotRead: boolean,
): SessionRead {
  return {
    at: now,
    status: read.status,
    lastErrorCode: read.lastErrorCode,
    failedAttempts: fresh.failedAttempts,
    reportId: fresh.reportId,
    ...(dobNotRead ? { dobUnavailable: true } : {}),
  };
}

/** The outcome of a read; one the session cannot have is the provider's failure, said once. */
function outcomeFor<T>(read: () => T, sessionId: string): T {
  try {
    return read();
  } catch (e) {
    if (!(e instanceof UnreadableSession)) throw e;
    opsLog("identity_session_unreadable", { level: "error", sessionId, field: e.field });
    providerUnavailable();
  }
}

/**
 * What a status read decides, with nothing of the person's: a redaction (recorded once the
 * provider says it is done), a read dropped (the other mode, another session), a session waiting,
 * a failed attempt (counted by its report's id), a cancellation. `verified` when only the read of
 * the outputs can decide.
 */
function applyStatus(
  deps: IdentitySessionDeps,
  session: IdentitySession,
  status: ProviderStatusRead,
  now: number,
): SyncOutcome | "verified" {
  const { sessionId } = session;
  if (status.redaction !== null) {
    if (status.redaction === "redacted") deps.sessions.markRedacted(sessionId, now);
    return "redacted";
  }
  const dropped =
    status.livemode !== livemodeOf(deps)
      ? "mode"
      : status.clientReferenceId !== sessionId || status.id !== session.providerRef
        ? "reference"
        : null;
  if (dropped !== null) {
    opsLog("identity_session_dropped", { sessionId, reason: dropped });
    return "dropped";
  }
  const outcome: StatusOutcome = outcomeFor(() => statusOutcomeOf(status), sessionId);
  switch (outcome.kind) {
    case "pending":
      return onOpenSession(deps, sessionId, (fresh) => {
        deps.sessions.recordRead(sessionId, readOf(fresh, status, now, false));
        return "processing" as const;
      });
    case "canceled": {
      const closed = closeAbandoned(deps, session, now, "canceled", (fresh) =>
        readOf(fresh, status, now, false),
      );
      return closed === "superseded" ? "closed" : closed;
    }
    case "attempt_failed":
      return attemptFailed(deps, session, status, outcome, now);
    case "verified":
      return "verified";
  }
}

/**
 * A full read, made once the session is verified: its status decides first (`applyStatus`: a
 * redaction or a dropped read found by this read), then the completion. The birth date not read
 * is said once per session, on a verified read only.
 */
async function applyRead(
  deps: IdentitySessionDeps,
  session: IdentitySession,
  read: ProviderSession,
  dobRefused: boolean,
  now: number,
): Promise<SyncOutcome> {
  const first = applyStatus(deps, session, statusOf(read), now);
  if (first !== "verified") return first;
  const outcome = outcomeFor(() => outcomeOf(read), session.sessionId);
  if (outcome.kind !== "verified") return providerUnavailable();
  const dobNotRead = dobRefused || outcome.dob === null;
  if (dobNotRead && !session.dobUnavailable)
    opsLog("identity_dob_not_read", { sessionId: session.sessionId });
  return completeVerified(deps, session, read, outcome, dobNotRead, now);
}

/** The failed row's reason code, by the operator's table (I-0) for the provider's codes. */
function failureReasonOf(code: string): FailureReasonCode {
  if (code === "consent_declined") return "consent_declined";
  if (code === "document_expired") return "document_expired";
  if (code.startsWith("document_")) return "document_unverified";
  if (code.startsWith("selfie_")) return "selfie_mismatch";
  return "other";
}

function attemptFailed(
  deps: IdentitySessionDeps,
  session: IdentitySession,
  read: ProviderStatusRead,
  outcome: Extract<StatusOutcome, { kind: "attempt_failed" }>,
  now: number,
): SyncOutcome {
  const reasonCode = failureReasonOf(outcome.code);
  const result = onOpenSession(deps, session.sessionId, (fresh) => {
    // Each attempt makes a new report: a report already counted is the same failure read again.
    const reportId = read.reportId;
    const counted = reportId !== null && reportId !== fresh.reportId;
    const attempts = fresh.failedAttempts + (counted ? 1 : 0);
    deps.sessions.recordRead(session.sessionId, {
      ...readOf(fresh, read, now, false),
      failedAttempts: attempts,
      reportId: reportId ?? fresh.reportId,
    });
    if (!outcome.final && attempts < deps.limits.attemptsPerSession)
      return "attempt_failed" as const;
    if (writtenOver(deps, fresh))
      return closeSuperseded(deps, fresh, now, reportId ?? fresh.reportId);
    writeFailed(deps, fresh, now, reportId ?? fresh.reportId, {
      reasonCode,
      reason: `stripe requires_input: ${outcome.code}`,
      providerEventId: `${fresh.providerRef}:failed:${attempts}`,
    });
    return "closed" as const;
  });
  if (result === "superseded") {
    logSuperseded(deps, session.sessionId);
    return "closed";
  }
  if (result === "closed") logClosed(session, reasonCode);
  return result;
}

async function completeVerified(
  deps: IdentitySessionDeps,
  session: IdentitySession,
  read: ProviderSession,
  outcome: Extract<ProviderOutcome, { kind: "verified" }>,
  dobNotRead: boolean,
  now: number,
): Promise<SyncOutcome> {
  const { sessionId } = session;
  const typed = openTyped(deps, session);
  if (typed === null) {
    // An open session always holds them; without them there is no name of record to write.
    const result = onOpenSession(deps, sessionId, (fresh) => {
      deps.sessions.recordRead(sessionId, readOf(fresh, read, now, dobNotRead));
      return "unchanged" as const;
    });
    opsLog("identity_session_refused", {
      ...parkedLevel(deps),
      sessionId,
      reason: "no_typed_names",
    });
    return result;
  }
  // An operator's row written over the session stands: nobody is screened for a row not written.
  if (closedIfWrittenOver(deps, sessionId, now, outcome.reportId)) return "closed";
  const names = { first: nameOfRecord(typed.first), last: nameOfRecord(typed.last) };
  const watchlist = await screen(deps, names, outcome.dob);
  if (watchlist === "error") {
    const result = onOpenSession(deps, sessionId, (fresh) => {
      deps.sessions.recordRead(sessionId, {
        ...readOf(fresh, read, now, dobNotRead),
        screenPendingSince: fresh.screenPendingSince ?? now,
      });
      return "screen_pending" as const;
    });
    if (result === "screen_pending") opsLog("identity_screen_pending", { sessionId });
    return result;
  }
  if (watchlist !== "not_run") {
    try {
      deps.recordScreen?.({ tenantId: session.tenantId, verdict: watchlist, at: now });
    } catch {
      // The row is a record only (the identity record decides this screen): a write that fails
      // (a busy database) never fails a check that is otherwise done. The error's text may name
      // the account, so only the session is said.
      opsLog("identity_screen_not_recorded", { level: "warn", sessionId });
    }
  }

  const result = onOpenSession(deps, sessionId, (fresh) => {
    // An operator's row written while the screen ran stands as well.
    if (writtenOver(deps, fresh)) return closeSuperseded(deps, fresh, now, outcome.reportId);
    // The name screened is the name recorded: names typed again since are read on the next sync.
    if (!sameSealed(fresh.typedNames, session.typedNames)) return "unchanged" as const;
    deps.sessions.recordRead(sessionId, {
      ...readOf(fresh, read, now, false),
      reportId: outcome.reportId,
      screenPendingSince: null,
      dobUnavailable: dobNotRead,
    });
    // A sandbox runs on the provider's test mode, which returns one sample person for everyone
    // (ruling F4): the typed name is recorded without comparing it with the sample's, and the
    // duplicate rule does not run. Production compares and runs both.
    const testMode = deps.environment === "sandbox";
    const flagged = providerFlagCause(deps, fresh.tenantId, outcome.country);
    let row: NewGuardianIdentityCheck;
    try {
      row = planCheck(checkDeps(deps, now), {
        ...checkBase(deps, fresh),
        // A country outside ISO 3166-1 cannot pass (ruling R12), nor a result after a revocation
        // (`revokedSinceLastPass`): an operator reviews it (`provider_flag`).
        result: flagged === null ? "passed" : "needs_review",
        names: { ...names, full: null },
        nameMismatch: !testMode && !namesAgree(typed, outcome.names),
        country: outcome.country,
        documentType: outcome.documentType,
        documentExpired: false,
        liveness: outcome.liveness,
        watchlist,
        completedAt: outcome.completedAt,
        ...(testMode ? { providerTestMode: true } : {}),
      }).row;
    } catch (e) {
      // The rules' sentences name the operator's flags: they stay out of every answer and line.
      if (e instanceof CheckRefused) return "refused" as const;
      throw e;
    }
    // The event names why the adapter flagged the review itself, which `provider_flag` alone does
    // not say; `identity:show` prints it.
    const check = deps.identity.repo.append(
      row,
      systemEvent(now, { reasonCode: flagged, reason: null, providerEventId: outcome.reportId }),
    );
    deps.sessions.close(sessionId, {
      at: now,
      completedCheckId: check.checkId,
      reportId: outcome.reportId,
      // A review is redacted once the operator has decided it (`sweepSessions`).
      redactDueAt: check.status === "needs_review" ? null : now + days(deps.limits.redactAfterDays),
    });
    return check;
  });
  if (result === "unchanged") return "unchanged";
  if (result === "superseded") {
    logSuperseded(deps, sessionId);
    return "closed";
  }
  if (result === "refused") {
    opsLog("identity_session_refused", { ...parkedLevel(deps), sessionId, reason: "plan_refused" });
    return "unchanged";
  }
  opsLog("identity_session_completed", {
    tenant: tenantTag(session.tenantId),
    sessionId,
    status: result.status,
    reviewReasons: result.reviewReasons,
  });
  // The document's country against where the Guardian declared they live: a line, nothing more.
  const residence = residenceDepsOf(deps);
  if (residence !== undefined) logResidenceDiffers(residence, deps.world, session.tenantId, result);
  return "completed";
}

/**
 * Whether the tenant holds a revocation newer than its last pass (to be confirmed: the
 * controller's ruling F3). A revocation, for fraud or a court order, is never undone without an
 * operator: a result after it lands in review with `provider_flag`, never `passed`, and the start
 * stays open (the person may try; an operator decides). A pass written after the revocation, an
 * operator's, lifts it.
 */
function revokedSinceLastPass(deps: IdentitySessionDeps, tenantId: string): boolean {
  const { repo } = deps.identity;
  const lastPass = repo.latestPassed(tenantId)?.checkId ?? 0;
  return repo.list(tenantId).some((row) => row.status === "revoked" && row.checkId > lastPass);
}

/** Why the adapter itself sends a verified result to review (`provider_flag`), as the completion
 *  event's reason code says it; null when it does not. */
type ProviderFlagCause = "after_revocation" | "country_outside_iso";

/**
 * The cause of the adapter's own `provider_flag`, or null: a revocation since the last pass, or a
 * document country outside ISO 3166-1. When both hold, the revocation is named: the empty
 * `documentCountry` of the row shows the other, while only the history shows a revocation.
 */
function providerFlagCause(
  deps: IdentitySessionDeps,
  tenantId: string,
  country: string | null,
): ProviderFlagCause | null {
  if (revokedSinceLastPass(deps, tenantId)) return "after_revocation";
  return country === null ? "country_outside_iso" : null;
}

/** The sanctions screen on the name of record and the birth date; `not_run` without a screener
 *  (a sandbox), `error` when no verdict came. */
async function screen(
  deps: IdentitySessionDeps,
  names: { first: string; last: string },
  birthDate: string | null,
): Promise<Watchlist | "error"> {
  if (deps.screener === undefined) return "not_run";
  try {
    return await deps.screener.screenPerson({ name: `${names.first} ${names.last}`, birthDate });
  } catch {
    // The screener answers its errors; a throw is no verdict either.
    return "error";
  }
}

function checkDeps(deps: IdentitySessionDeps, now: number): CheckDeps {
  const { repo, pii, nameHmacKey, reverifyYears, blockedCountries } = deps.identity;
  return { repo, pii, nameHmacKey, reverifyYears, blockedCountries, nowMs: now };
}

/** What every row of a session carries: the system wrote it, from the session. */
function checkBase(deps: IdentitySessionDeps, session: IdentitySession) {
  return {
    tenantId: session.tenantId,
    nullifier: session.nullifier,
    provider: "stripe" as const,
    providerRef: session.providerRef,
    subject: session.sessionId,
    startedAt: session.createdAt,
    environment: deps.environment,
    synthetic: deps.environment === "sandbox",
    operator: null,
    operatorOsUser: null,
  };
}

function systemEvent(
  now: number,
  e: { reasonCode: string | null; reason: string | null; providerEventId: string },
): NewIdentityEvent {
  return {
    kind: "recorded",
    at: now,
    actor: SYSTEM_ACTOR,
    actorOsUser: null,
    reasonCode: e.reasonCode,
    reason: e.reason,
    provider: "stripe",
    providerEventId: e.providerEventId,
  };
}

interface Failure {
  reasonCode: FailureReasonCode;
  /** Ids and codes, never a person's data. */
  reason: string;
  providerEventId: string;
}

/** Inside the caller's transaction: the failed row by the system, and the session closed with it,
 *  its redaction due. */
function writeFailed(
  deps: IdentitySessionDeps,
  fresh: IdentitySession,
  now: number,
  reportId: string | null,
  failure: Failure,
): GuardianIdentityCheck {
  const { row } = planCheck(checkDeps(deps, now), {
    ...checkBase(deps, fresh),
    result: "failed",
    names: null,
    nameMismatch: false,
    country: null,
    documentType: null,
    documentExpired: false,
    liveness: null,
    watchlist: null,
    completedAt: now,
  });
  const check = deps.identity.repo.append(row, systemEvent(now, failure));
  deps.sessions.close(fresh.sessionId, {
    at: now,
    completedCheckId: check.checkId,
    reportId,
    redactDueAt: now + days(deps.limits.redactAfterDays),
  });
  return check;
}

/** Why a session is abandoned: its days ran out, or the provider canceled or redacted it. */
type Abandon = "expired" | "canceled" | "redacted";

/**
 * Why an open session verified at the provider never completed: its screen gave no verdict, or
 * it waits for an operator (`waitsForOperator`), the record's rules having refused its result or
 * its typed names missing.
 */
function verifiedButOpen(
  session: IdentitySession,
): "screen_pending" | "plan_refused" | "no_typed_names" {
  if (session.screenPendingSince !== null) return "screen_pending";
  return session.typedNames === null ? "no_typed_names" : "plan_refused";
}

/**
 * The failed row's reason of an abandon. A session whose days ran out after the provider verified
 * the person was not left unfinished by them: its row says `other` and why it was not completed,
 * never `abandoned` (decided 24 November; rows are kept for ever).
 */
function abandonFailure(deps: IdentitySessionDeps, fresh: IdentitySession, why: Abandon): Failure {
  const ref = fresh.providerRef;
  if (why === "canceled")
    return {
      reasonCode: "abandoned",
      reason: "stripe canceled",
      providerEventId: `${ref}:canceled`,
    };
  if (why === "redacted")
    return {
      reasonCode: "abandoned",
      reason: "stripe redacted the session before a result",
      providerEventId: `${ref}:redacted`,
    };
  if (fresh.lastStatus === "verified")
    return {
      reasonCode: "other",
      reason: `verified at the provider; not completed within ${deps.limits.sessionDays} days (${verifiedButOpen(fresh)})`,
      providerEventId: `${ref}:abandoned`,
    };
  return {
    reasonCode: "abandoned",
    reason: `no result within ${deps.limits.sessionDays} days`,
    providerEventId: `${ref}:abandoned`,
  };
}

/**
 * The session closed with a failed row (`abandonFailure`); with `readFirst`, the read recorded
 * too. A session an operator's row was written over (`writtenOver`) closes without a row of its
 * own: `superseded`.
 */
function closeAbandoned(
  deps: IdentitySessionDeps,
  session: IdentitySession,
  now: number,
  why: Abandon,
  readFirst?: (fresh: IdentitySession) => SessionRead,
): "closed" | "superseded" | "unchanged" {
  const result = onOpenSession(deps, session.sessionId, (fresh) => {
    // The reason is read from the session as it stands, before the read `readFirst` records.
    const failure = abandonFailure(deps, fresh, why);
    if (readFirst !== undefined) deps.sessions.recordRead(fresh.sessionId, readFirst(fresh));
    if (writtenOver(deps, fresh)) return closeSuperseded(deps, fresh, now, fresh.reportId);
    writeFailed(deps, fresh, now, fresh.reportId, failure);
    return failure;
  });
  if (result === "unchanged") return "unchanged";
  if (result === "superseded") {
    logSuperseded(deps, session.sessionId);
    return "superseded";
  }
  logClosed(session, result.reasonCode);
  return "closed";
}

function logClosed(session: IdentitySession, reasonCode: FailureReasonCode): void {
  opsLog("identity_session_closed", {
    tenant: tenantTag(session.tenantId),
    sessionId: session.sessionId,
    reasonCode,
  });
}

/**
 * A refusal about this session that asking again will not change: 404, or a 4xx other than 429.
 * A refused key (401, 403) is the deployment's, not the session's: it stays an error, CRITICAL.
 */
function refusedForGood(e: unknown): e is StripeError {
  if (!(e instanceof StripeError) || e instanceof StripeKeyRejected) return false;
  if (e instanceof StripeUnavailable || e.status === null) return false;
  return e.status >= 400 && e.status < 500 && e.status !== 429;
}

function redactionRefused(op: "retrieve" | "redact", e: StripeError, sessionId: string): void {
  opsLog("identity_redaction_refused", {
    level: "warn",
    sessionId,
    op,
    status: e.status,
    code: e.code,
  });
}

/**
 * Ends a session at the provider before it is abandoned; true when its redaction was requested.
 * A session the provider redacts (waiting for the person, `requires_input`, which a session never
 * read still is; or verified) is redacted, which cancels a waiting one too. Any other, or one whose
 * redaction is refused (its status moved since the last read), is canceled. One the provider no
 * longer has, or can no longer cancel (a 400), closes all the same; one already redacted is not
 * asked.
 */
async function endAtProvider(
  deps: IdentitySessionDeps,
  session: IdentitySession,
): Promise<boolean> {
  if (session.redactedAt !== null) return false;
  const ids = { sessionId: session.sessionId };
  const { lastStatus } = session;
  if (lastStatus === null || lastStatus === "requires_input" || lastStatus === "verified") {
    try {
      await deps.provider.redactSession(session.providerRef);
      return true;
    } catch (e) {
      if (!refusedForGood(e)) providerFailed("redact", e, ids);
      redactionRefused("redact", e, session.sessionId);
    }
  }
  try {
    await deps.provider.cancelSession(session.providerRef);
  } catch (e) {
    if (e instanceof StripeNotFound || (e instanceof StripeError && e.status === 400)) return false;
    providerFailed("cancel", e, ids);
  }
  return false;
}

/**
 * One redaction due: `redacted` when the provider says so; else the provider is asked,
 * `requested`. A refusal for good (`refusedForGood`) at the read or at the request is `refused`,
 * with one ops line: the caller marks it requested all the same, so it is asked again only a week
 * later and never holds the batch. Any other failure throws (`providerFailed`).
 */
async function requestRedaction(
  deps: IdentitySessionDeps,
  session: IdentitySession,
): Promise<"redacted" | "requested" | "refused"> {
  const ids = { sessionId: session.sessionId };
  let read: ProviderStatusRead;
  try {
    read = await deps.provider.retrieveStatus(session.providerRef);
  } catch (e) {
    if (!refusedForGood(e)) providerFailed("retrieve", e, ids);
    redactionRefused("retrieve", e, session.sessionId);
    return "refused";
  }
  if (read.redaction === "redacted") return "redacted";
  try {
    await deps.provider.redactSession(session.providerRef);
  } catch (e) {
    if (!refusedForGood(e)) providerFailed("redact", e, ids);
    redactionRefused("redact", e, session.sessionId);
    return "refused";
  }
  return "requested";
}

// ── sweep ───────────────────────────────────────────────────────────────────────────────────

/**
 * The scheduler's pass over the sessions, at `nowMs`:
 *
 * 1. Open sessions nobody read for two minutes (50 at a time): past their days, ended at the
 *    provider (redacted, or canceled when redaction does not take them: `endAtProvider`) and
 *    closed as abandoned, or without a row when an operator's row was written over them
 *    (`writtenOver`); else read (`syncSession`; a refused result waiting for an operator is only
 *    looked at). Then every open session, in that batch or not (one read in the last two minutes
 *    is not), raises its line at each pass: one waiting for an operator a line, one waiting for
 *    its screen more than 24 hours a CRITICAL line (`openSessionAlarm`).
 * 2. Closed sessions whose row went to review: once the operator has decided the review (an
 *    acceptance, a refusal, or a name correction that settles it), or once it is no longer the
 *    tenant's standing row (anything written over it), their redaction falls due; a review left
 *    undecided more than 7 days raises a warning (`reviewWaitingAlarm`).
 * 3. Sessions due for redaction (50 at a time): marked redacted when the provider says so, else
 *    the provider is asked (again, a week after a request it did not complete). A refusal for good
 *    counts as a request made: it is asked again a week later, and the batch moves on.
 *
 * Returns the counts. An error on one session is counted and logged, never thrown: the job's own
 * failure line is for a broken dependency, not one session.
 */
export async function sweepSessions(
  deps: IdentitySessionDeps,
  nowMs: number,
): Promise<SweepCounts> {
  const counts: SweepCounts = {
    synced: 0,
    abandoned: 0,
    redactRequested: 0,
    redacted: 0,
    errors: 0,
  };
  const failed = (step: string, sessionId: string, e: unknown) => {
    counts.errors += 1;
    opsLog("identity_sessions_sweep_error", {
      level: "warn",
      step,
      sessionId,
      // The class or the refusal's code, never a message.
      failure: e instanceof ApiError ? e.code : e instanceof Error ? e.name : "unknown",
    });
  };

  // The sessions this pass met in its read batch: they raise their line after their read.
  const met = new Set<string>();
  for (const session of deps.sessions.openOlderThan(nowMs - REREAD_AFTER_MS, SWEEP_BATCH)) {
    met.add(session.sessionId);
    try {
      if (nowMs - session.createdAt >= days(deps.limits.sessionDays)) {
        const redactionRequested = await endAtProvider(deps, session);
        if (closeAbandoned(deps, session, nowMs, "expired") === "closed") counts.abandoned += 1;
        if (redactionRequested) {
          deps.sessions.markRedactionRequested(session.sessionId, nowMs);
          counts.redactRequested += 1;
        }
      } else {
        await syncAt(deps, session.sessionId, nowMs);
        counts.synced += 1;
      }
    } catch (e) {
      failed("sync", session.sessionId, e);
    } finally {
      // Whatever the read did, a read that threw included (decided 24 November).
      openSessionAlarm(deps, deps.sessions.byId(session.sessionId), nowMs);
    }
  }
  // Every other open session raises its line too: a read just before the pass (the guardian's
  // card, the webhook) leaves a session out of the batch, never out of its line (ruling R35).
  for (const session of deps.sessions.allOpen())
    if (!met.has(session.sessionId)) openSessionAlarm(deps, session, nowMs);

  for (const session of deps.sessions.awaitingDecision(DECISION_BATCH)) {
    try {
      if (reviewDecided(deps, session))
        deps.sessions.setRedactDue(session.sessionId, nowMs + days(deps.limits.redactAfterDays));
      else reviewWaitingAlarm(session, nowMs);
    } catch (e) {
      failed("decision", session.sessionId, e);
    }
  }

  for (const session of deps.sessions.redactionDue(nowMs, SWEEP_BATCH)) {
    try {
      if ((await requestRedaction(deps, session)) === "redacted") {
        deps.sessions.markRedacted(session.sessionId, nowMs);
        counts.redacted += 1;
        continue;
      }
      deps.sessions.markRedactionRequested(session.sessionId, nowMs);
      counts.redactRequested += 1;
    } catch (e) {
      failed("redact", session.sessionId, e);
    }
  }
  return counts;
}

/**
 * The alarm of an open session, written at each pass for every open session in one of the two
 * states below, whatever read it lately: as it stands after the pass's read (or its failure) for
 * a session in the pass's batch, as stored for one the pass did not read (read in the two minutes
 * before it, by the guardian's card or the webhook). No read keeps a line quiet.
 *
 * - waiting for an operator (`waitsForOperator`): `identity_session_waiting_operator { sessionId,
 *   ageHours }`, CRITICAL on production and a warning on a sandbox (`parkedLevel`), until an
 *   operator's row closes it or its days run out. The age is the session's, from its start.
 * - waiting for its screen more than 24 hours after the screen first gave no verdict:
 *   `identity_screen_pending_stale { sessionId, hours }`, CRITICAL. The screener is down, or its
 *   key refused (`person_screen_error`), and on production no check completes until a person acts.
 */
function openSessionAlarm(
  deps: IdentitySessionDeps,
  after: IdentitySession | undefined,
  nowMs: number,
): void {
  if (after === undefined || after.closedAt !== null) return;
  if (waitsForOperator(after)) {
    opsLog("identity_session_waiting_operator", {
      ...parkedLevel(deps),
      sessionId: after.sessionId,
      ageHours: Math.floor((nowMs - after.createdAt) / HOUR_MS),
    });
    return;
  }
  if (after.screenPendingSince === null) return;
  const waited = nowMs - after.screenPendingSince;
  if (waited <= SCREEN_PENDING_ALARM_MS) return;
  opsLog("identity_screen_pending_stale", {
    level: "error",
    severity: "CRITICAL",
    sessionId: after.sessionId,
    hours: Math.floor(waited / HOUR_MS),
  });
}

/**
 * A review still waiting for the operator more than 7 days after its session wrote it: one
 * warning, `identity_review_waiting { sessionId, days }`, at each sweep. Its session is not
 * redacted at the provider until the review is decided.
 */
function reviewWaitingAlarm(session: IdentitySession, nowMs: number): void {
  if (session.closedAt === null) return;
  const waited = nowMs - session.closedAt;
  if (waited <= REVIEW_WAITING_ALARM_MS) return;
  opsLog("identity_review_waiting", {
    level: "warn",
    sessionId: session.sessionId,
    days: Math.floor(waited / DAY_MS),
  });
}

/**
 * Whether the review a session completed with waits no longer: a later row that supersedes it
 * under a decision (accepted, refused, name_corrected), followed through a correction that left it
 * in review, until a row that is not a review; or, once that chain ends in a review, any row
 * written over that review (a new check by `identity:record`, a started row): the review is no
 * longer the tenant's standing row, no decision will reach it, and its session is redacted as a
 * decided one is (ruling F7). A completion row that is not a review needs no decision.
 */
function reviewDecided(deps: IdentitySessionDeps, session: IdentitySession): boolean {
  const { repo } = deps.identity;
  const reviewId = session.completedCheckId;
  if (reviewId === null) return false;
  const review = repo.findById(reviewId);
  if (review === undefined) return false;
  if (review.status !== "needs_review") return true;
  let under = reviewId;
  // Oldest first: each decision follows the row it supersedes.
  for (const row of repo.list(session.tenantId)) {
    if (row.checkId <= under || row.supersedesCheckId !== under) continue;
    if (!repo.events(row.checkId).some((e) => DECISIONS.has(e.kind))) continue;
    if (row.status !== "needs_review") return true;
    under = row.checkId;
  }
  // The review the chain ends in is still waiting only while it is the tenant's latest row.
  return repo.latest(session.tenantId)?.checkId !== under;
}
