import { randomUUID } from "node:crypto";
import type { Address, Hex } from "viem";
import type { AccountId } from "../accounts/accountId";
import { legacyWalletOf } from "../accounts/legacyWallet";
import { assertRealHuman } from "../api/routes/worldId";
import { opsLog } from "../observability/opsLog";
import { withKeyedLock } from "../payments/keyedMutex";
import {
  GRANT_PRESENCE_REQUEST_SECONDS,
  type GrantPresenceCheck,
} from "../persistence/grantPresenceCheckRepository";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { EXCEPTION_CREDENTIAL, type GuardianVerification } from "../persistence/worldStore";
import { assertScreeningClear } from "../screening/screen";
import { assertGuardianNoticeShown } from "./adoption";
import type { Grant } from "./grant";
import {
  GRANT_PRESENCE_VALID_SECONDS,
  type GrantPresenceDeps,
  type OpenedPresenceRequest,
  type PresenceVerdict,
  grantPresenceSignal,
  newGrantPresenceNonce,
} from "./grantPresence";
import { grantNeedsSafety } from "./grantSafety";
import {
  adoptedOwnAgreement,
  noticeMode,
  passedInTime,
  queueRequiredNotice,
  takeablePresenceCheck,
} from "./grantSafetyDoors";
import { assertOpenDraft } from "./linkDoor";
import { assertGrantOutlasts } from "./orderGrant";
import { type LegalBodyOrderDeps, requireOwnedOrder, takeDoorTokens } from "./orders";
import { refusal, sentenceFor } from "./sentences";

/**
 * THE PRESENCE CHECK'S TWO DOORS: `POST /legal-body-orders/:id/presence` opens a check of the
 * draft's grant with World (`requestPresenceCheck`), and `GET /legal-body-orders/:id/presence/:checkId`
 * reads it, settling it once World answered (`presenceCheckStatus`). What they share, the signal,
 * the times, World's two seams and the requests this process holds, is `grantPresence.ts`.
 *
 * The request door, in this order: a real human (never a waiver); the doors' tokens; the tenant's
 * order (the uniform 404); the draft rule (`assertOpenDraft`, each refusal as at the adoption
 * doors); an order whose agreement sets out no grant, or a draft already adopted, 409
 * `presence_not_needed`; the grant's end (`assertGrantOutlasts`); where the deployment shows the
 * Guardian's notice, the version the screen showed (`assertGuardianNoticeShown`); the account's
 * hold of the door checks (`assertScreeningClear`, as at the adoption doors); the Guardian's World
 * ID session, the one of the account's current verification, else 409 `presence_not_enrolled`;
 * where the notice to the Guardian's recorded email address is required, the notice, queued
 * through the adoption doors' own queue (`queueRequiredNotice`: no address is 409
 * `guardian_email_missing`); then the request, opened with World, under the order's own lock for
 * the check: while the order's newest check is pending, not past its end, and held by this
 * process, it is answered again and nothing new is opened; else a new check is opened, and World
 * not wired or not reachable is 503 `presence_unavailable`, with no check written. No access list
 * is read, as at the adoption doors. The check is opened on any deployment with World wired and a
 * session, whether or not the adoption doors require it there.
 *
 * For an account Novi Corpus admits without World ID (its human record's credential is
 * `EXCEPTION_CREDENTIAL`), the check is skipped and its row says so. Every step up to the account's
 * hold is the same; then no World ID session is looked for; without the record of the checks, 503
 * `presence_unavailable`, nothing written; the notice where it is required, as above; then, under
 * the order's lock, the check the adoption doors would take now (`takeablePresenceCheck`, in time)
 * is answered again where it is one of this same reference, else a new check is written passed at
 * once (`openPassedByException`), its signal made as for World, with one `grant_presence_skipped`
 * line. World is never called, and the door needs none wired. The answer says `admitted`, with no
 * link. The Guardian Wallet's signature is still required at the adoption doors, which take such
 * a check as any other only while the account's human record is still that exception, and only if
 * the check passed no earlier than the second that record was last written
 * (`presenceCheckCounts`). The same rule decides which check is answered again: after a removal
 * from the list and a new listing, a click writes a new check.
 *
 * The status door, in this order: a real human; the tenant's order; the check, of that order (else
 * the uniform 404). A pending check is settled under a lock keyed by its id, its row read again
 * first, so two polls landing together settle it once: one World answered before its end goes to
 * the settler, whose verdict is written once (a pass's session nullifier under the table's UNIQUE,
 * a clash failing it `presence_replayed`); one with no answer before its end is `expired` once the
 * end is past, and before it `pending` while this process holds its request, else failed
 * `presence_request_lost`. A settler that cannot reach World is 503 `presence_unavailable`, and the
 * check stays pending with its answer held. It takes no token: the Guardian's screen asks every few
 * seconds.
 *
 * Neither door serves, logs or stores World's answer or the session id: the session id is handed
 * to the opener and to the settler only, and the ops lines carry ids, numbers and codes.
 */

/** What the request door answers: the check, the link World App opens, and the check's end (unix
 *  seconds). */
export interface PresenceRequestAnswer {
  checkId: string;
  /** The link World App opens; null where the check passed with no World App. */
  connectorURI: string | null;
  /** The end of the check's request (unix seconds). For an admitted account it is the row's request
   *  end, which may be past when the same check is answered again: the times that matter there are
   *  the view's `passedAt` and `validUntil`. */
  expiresAt: number;
  /** True where the account is one Novi Corpus admits without World ID: the check passed at once. */
  admitted: boolean;
}

/** What the status door answers. `code` and `message` (the code's sentence) are set when the check
 *  failed; `passedAt` and `validUntil` (`passedAt` plus 900) when it passed. Times are unix
 *  seconds. */
export interface PresenceCheckStatus {
  status: "pending" | "passed" | "failed" | "expired";
  code: string | null;
  message: string | null;
  passedAt: number | null;
  validUntil: number | null;
}

/** The lock under which an order's check is found or opened, its own: the order's lock is the
 *  sweeper's too, and is not held across a call to World. */
const orderPresenceLockKey = (legalBodyId: string) => `grant-presence:order:${legalBodyId}`;
/** The lock under which a check is settled. */
const checkLockKey = (checkId: string) => `grant-presence:check:${checkId}`;

const errorNameOf = (err: unknown) => (err instanceof Error ? err.name : "not_an_error");

/**
 * Opens a presence check of the draft's grant, or answers the one still open: each step and refusal
 * as this module's header says. `input.guardianNoticeVersion` is what the screen posts back of the
 * Guardian's notice.
 */
export async function requestPresenceCheck(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
  input: { guardianNoticeVersion?: unknown } = {},
): Promise<PresenceRequestAnswer> {
  const nowMs = (deps.now ?? Date.now)();
  const nowSec = Math.floor(nowMs / 1000);
  const verification = assertRealHuman(deps.world, tenantId, deps.environment);
  takeDoorTokens(deps, tenantId);
  const row = requireOwnedOrder(deps, tenantId, id);
  const { hash, grant, termsDoc } = assertOpenDraft(deps, row, nowMs);
  if (grant === null || !grantNeedsSafety(grant) || adoptedOwnAgreement(deps, row))
    throw refusal("presence_not_needed", 409);
  assertGrantOutlasts(grant, BigInt(nowSec));
  // Before the notice, which this door may queue: a screen that did not show the Guardian's
  // notice causes no email, and a held account gets none.
  assertGuardianNoticeShown(deps, input?.guardianNoticeVersion);
  assertScreeningClear(deps.screening, deps.environment, row.tenantId, []);
  const presence = deps.grantSafety?.presence;
  if (verification.credential === EXCEPTION_CREDENTIAL)
    return passByException(deps, presence, { row, hash, grant, termsDoc }, verification, nowSec);
  // Without the record of the sessions, none can be read: as none held.
  const session = presence?.sessions.findOf(verification);
  if (presence === undefined || session === undefined) throw refusal("presence_not_enrolled", 409);
  if (noticeMode(deps) === "required") queueRequiredNotice(deps, { row, termsDoc, grant }, nowSec);
  return withKeyedLock(orderPresenceLockKey(row.legalBodyId), () =>
    openOrAnswer(deps, presence, { row, hash, grant }, session.sessionId),
  );
}

/** Under the order's lock for its check: the order's open check answered again, or a new one
 *  opened with World. */
async function openOrAnswer(
  deps: LegalBodyOrderDeps,
  presence: GrantPresenceDeps,
  draft: { row: LegalBodyRecord; hash: Hex; grant: Grant },
  sessionId: string,
): Promise<PresenceRequestAnswer> {
  const { row, hash, grant } = draft;
  const clock = deps.now ?? Date.now;
  const at = Math.floor(clock() / 1000);
  const newest = presence.checks.newestOf(row.legalBodyId);
  if (newest?.status === "pending" && at < newest.expiresAt) {
    const held = presence.requests.peek(newest.checkId);
    if (held !== undefined)
      return {
        checkId: newest.checkId,
        connectorURI: held.connectorURI,
        expiresAt: newest.expiresAt,
        admitted: false,
      };
  }
  const world = presence.world;
  if (world === undefined) {
    opsLog("grant_presence_unavailable", {
      level: "warn",
      orderId: row.legalBodyId,
      stage: "not_wired",
    });
    throw refusal("presence_unavailable", 503);
  }
  const nonce = newGrantPresenceNonce();
  const signal = signalOf(deps, draft, nonce);
  const checkId = randomUUID();
  const expiresAt = at + GRANT_PRESENCE_REQUEST_SECONDS;
  let opened: OpenedPresenceRequest;
  try {
    opened = await world.open({ sessionId, signal, expiresAt });
  } catch (err) {
    opsLog("grant_presence_unavailable", {
      level: "warn",
      orderId: row.legalBodyId,
      stage: "open",
      errorName: errorNameOf(err),
    });
    throw refusal("presence_unavailable", 503);
  }
  const check = presence.checks.open({
    checkId,
    legalBodyId: row.legalBodyId,
    tenantId: row.tenantId,
    manifestHash: hash,
    grantNumber: grant.value.number,
    grantVersion: grant.value.version,
    grantDigest: grant.digest,
    nonce,
    signal,
    at,
  });
  presence.requests.hold(check.checkId, opened, check.expiresAt, clock);
  opsLog("grant_presence_opened", {
    level: "info",
    orderId: row.legalBodyId,
    checkId: check.checkId,
    grantNumber: check.grantNumber,
    grantVersion: check.grantVersion,
  });
  return {
    checkId: check.checkId,
    connectorURI: opened.connectorURI,
    expiresAt: check.expiresAt,
    admitted: false,
  };
}

/** The signal of a new check of the draft's grant, with its `nonce`: the same for a check in World
 *  App and for one passed by Novi Corpus's exception. */
function signalOf(
  deps: LegalBodyOrderDeps,
  draft: { row: LegalBodyRecord; hash: Hex; grant: Grant },
  nonce: Hex,
): Hex {
  const { row, hash, grant } = draft;
  return grantPresenceSignal({
    chainId: deps.deployment.chainId,
    factory: deps.deployment.factory,
    publicId: row.publicId,
    manifestHash: hash,
    grantNumber: grant.value.number,
    grantVersion: grant.value.version,
    grantDigest: grant.digest,
    guardian: legacyWalletOf(row.tenantId),
    nonce,
  });
}

/**
 * The request door's last steps for an account Novi Corpus admits without World ID, whose human
 * record is `human`: no session is looked for and World is never called. Without the record of the
 * checks, 503 `presence_unavailable` and nothing written; the notice where it is required; then,
 * under the order's lock, the check the adoption doors would take now, answered again where it is
 * one of this same reference and in time, else a new one written passed at once, of the record's
 * reference.
 */
async function passByException(
  deps: LegalBodyOrderDeps,
  presence: GrantPresenceDeps | undefined,
  draft: { row: LegalBodyRecord; hash: Hex; grant: Grant; termsDoc: string },
  human: GuardianVerification,
  nowSec: number,
): Promise<PresenceRequestAnswer> {
  const { row, grant, termsDoc } = draft;
  if (presence === undefined) throw refusal("presence_unavailable", 503);
  if (noticeMode(deps) === "required") queueRequiredNotice(deps, { row, termsDoc, grant }, nowSec);
  return withKeyedLock(orderPresenceLockKey(row.legalBodyId), async () => {
    const at = Math.floor((deps.now ?? Date.now)() / 1000);
    const taken = takeablePresenceCheck(presence, row, grant, human);
    if (taken?.exceptionReference === human.nullifier && passedInTime(taken, at))
      return {
        checkId: taken.checkId,
        connectorURI: null,
        expiresAt: taken.expiresAt,
        admitted: true,
      };
    const nonce = newGrantPresenceNonce();
    const check = presence.checks.openPassedByException({
      checkId: randomUUID(),
      legalBodyId: row.legalBodyId,
      tenantId: row.tenantId,
      manifestHash: draft.hash,
      grantNumber: grant.value.number,
      grantVersion: grant.value.version,
      grantDigest: grant.digest,
      nonce,
      signal: signalOf(deps, draft, nonce),
      at,
      exceptionReference: human.nullifier,
    });
    // The order, the check and the grant: never the reference, never the address.
    opsLog("grant_presence_skipped", {
      level: "info",
      orderId: row.legalBodyId,
      checkId: check.checkId,
      grantNumber: check.grantNumber,
      grantVersion: check.grantVersion,
    });
    return {
      checkId: check.checkId,
      connectorURI: null,
      expiresAt: check.expiresAt,
      admitted: true,
    };
  });
}

/**
 * The check `checkId` of the tenant's order `id`, as it stands, settled first when World answered:
 * each step as this module's header says.
 */
export async function presenceCheckStatus(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
  checkId: string,
): Promise<PresenceCheckStatus> {
  const verification = assertRealHuman(deps.world, tenantId, deps.environment);
  const row = requireOwnedOrder(deps, tenantId, id);
  const presence = deps.grantSafety?.presence;
  const found = presence?.checks.find(checkId);
  if (presence === undefined || found === undefined || found.legalBodyId !== row.legalBodyId)
    throw refusal("not_found", 404);
  const clock = deps.now ?? Date.now;
  if (found.status !== "pending") return statusOf(found, Math.floor(clock() / 1000));
  return withKeyedLock(checkLockKey(checkId), () =>
    settleOnce(deps, presence, verification, checkId),
  );
}

/** Under the check's lock: the row read again, then settled at most once. */
async function settleOnce(
  deps: LegalBodyOrderDeps,
  presence: GrantPresenceDeps,
  verification: GuardianVerification,
  checkId: string,
): Promise<PresenceCheckStatus> {
  const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
  const check = presence.checks.find(checkId);
  if (check === undefined) throw refusal("not_found", 404);
  if (check.status !== "pending") return statusOf(check, nowSec);
  const held = presence.requests.peek(checkId);
  const answer = held?.answer ?? null;
  // No answer of World before the request's end: expired once the end is past, whether or not the
  // request is still held; before it, lost where this process no longer holds the request, and
  // pending where it does.
  if (answer === null || answer.atSec >= check.expiresAt) {
    if (nowSec >= check.expiresAt || held !== undefined) return statusOf(check, nowSec);
    return write(presence, check, { passed: false, code: "presence_request_lost" }, nowSec);
  }
  const world = presence.world;
  if (world === undefined) {
    opsLog("grant_presence_unavailable", { level: "warn", checkId, stage: "not_wired" });
    throw refusal("presence_unavailable", 503);
  }
  let verdict: PresenceVerdict;
  try {
    verdict = await world.settle({
      outcome: answer.outcome,
      check,
      sessionId: presence.sessions.findOf(verification)?.sessionId ?? null,
      environment: deps.environment,
    });
  } catch (err) {
    // The check stays pending, and its answer held: the next read settles it.
    opsLog("grant_presence_settle_failed", {
      level: "warn",
      orderId: check.legalBodyId,
      checkId,
      errorName: errorNameOf(err),
    });
    throw refusal("presence_unavailable", 503);
  }
  return write(presence, check, verdict, answer.atSec);
}

/** Writes the verdict on the pending check (a pass at `atSec`, the second World's answer came at),
 *  drops its request, and answers the check as it now stands. */
function write(
  presence: GrantPresenceDeps,
  check: GrantPresenceCheck,
  verdict: PresenceVerdict,
  atSec: number,
): PresenceCheckStatus {
  if (verdict.passed)
    presence.checks.pass(check.checkId, {
      sessionNullifier: verdict.sessionNullifier,
      credential: verdict.credential,
      worldEnvironment: verdict.worldEnvironment,
      at: atSec,
    });
  else {
    // A code with no sentence is a bug in the settler: thrown before anything is written.
    sentenceFor(verdict.code);
    presence.checks.fail(check.checkId, verdict.code);
  }
  presence.requests.drop(check.checkId);
  const settled = presence.checks.find(check.checkId) as GrantPresenceCheck;
  opsLog("grant_presence_settled", {
    level: "info",
    orderId: settled.legalBodyId,
    checkId: settled.checkId,
    status: settled.status,
    code: settled.failureCode,
  });
  return statusOf(settled, atSec);
}

/** The status door's answer for `check` as stored, at `nowSec`. */
function statusOf(check: GrantPresenceCheck, nowSec: number): PresenceCheckStatus {
  if (check.status === "passed" && check.passedAt !== null)
    return {
      status: "passed",
      code: null,
      message: null,
      passedAt: check.passedAt,
      validUntil: check.passedAt + GRANT_PRESENCE_VALID_SECONDS,
    };
  if (check.status === "failed" && check.failureCode !== null)
    return {
      status: "failed",
      code: check.failureCode,
      message: sentenceFor(check.failureCode),
      passedAt: null,
      validUntil: null,
    };
  return {
    status: nowSec >= check.expiresAt ? "expired" : "pending",
    code: null,
    message: null,
    passedAt: null,
    validUntil: null,
  };
}
