/**
 * When the legal-body screens ask the server again.
 *
 * Pure: every time comes in as a number, nothing here reads a clock, and nothing here sends a
 * request. A screen asks once per tick and does what the answer says. Only reads follow from
 * these answers, apart from the binding refresh after the pointer transaction, which continues a
 * click and is idempotent under the order's lock: no answer here ever starts a write on its own.
 */
import {
  ApiError,
  type BindingState,
  type CompanyState,
  type GrantSafetyView,
  type PresenceCheckStatus,
} from "@/lib/api/types";
import type { CompanyStep } from "@/lib/legalBody/flow";

/** The order, while the create it reserved is not confirmed. */
export const RESERVED_POLL_MS = 5_000;
/** The binding refresh after the pointer transaction, after the first one. */
export const REFRESH_RETRY_MS = 30_000;
/** How long after the pointer transaction the binding is refreshed at all. */
export const REFRESH_WINDOW_MS = 120_000;
/** The company, while it waits on the operator's check on a production deployment. */
export const COMPANY_POLL_MS = 60_000;

/** Every 5 s while the order is `reserved`; never otherwise. */
export function orderPollInterval(state: BindingState): number | false {
  return state === "reserved" ? RESERVED_POLL_MS : false;
}

export type RefreshAction = "refresh" | "wait" | "stop";

/** The two states whose body the pointer is written for: only they can become `linked`. */
function awaitsPointer(state: BindingState): boolean {
  return state === "deployed" || state === "broken";
}

/**
 * After the pointer transaction: refresh at once; then one every 30 s while not linked within 2 min;
 * then stop. Reads only; never a write before the first click.
 *
 * `refreshes` and `lastRefreshAtMs` are the refreshes already made and the time of the latest. A
 * refresh recorded but not yet counted (the second run of a StrictMode effect) answers `wait`, as
 * does a count with no time: an input that does not add up never yields another refresh. A state
 * other than `deployed` or `broken` stops at once, `linked` first among them.
 */
export function refreshPlan(p: {
  refreshes: number;
  startedAtMs: number;
  lastRefreshAtMs: number | null;
  nowMs: number;
  state: BindingState;
}): RefreshAction {
  if (!awaitsPointer(p.state)) return "stop";
  if (p.nowMs - p.startedAtMs >= REFRESH_WINDOW_MS) return "stop";
  if (p.refreshes === 0) return p.lastRefreshAtMs === null ? "refresh" : "wait";
  if (p.lastRefreshAtMs === null) return "wait";
  return p.nowMs - p.lastRefreshAtMs >= REFRESH_RETRY_MS ? "refresh" : "wait";
}

/** Every 60 s while the company waits on the operator's check on production; never otherwise. A
 *  sandbox company is checked at its declaration, so there is nothing to wait for. */
export function companyPollInterval(
  step: CompanyStep,
  environment: "sandbox" | "production",
): number | false {
  return step === "waiting" && environment === "production" ? COMPANY_POLL_MS : false;
}

/** Every 60s while a formed filing is open or waiting to open. A filed, failed, or abandoned
 *  company is not polled: the screen already has the fact, and a focus refetch covers the rest. */
export function filingPollInterval(state: CompanyState): number | false {
  return state === "in_progress" || state === "ready" ? COMPANY_POLL_MS : false;
}

/** How many times a failed read is asked again at most: TanStack Query's own default. */
export const READ_RETRIES = 3;

/**
 * Whether a failed read is asked again, as TanStack Query's `retry` (`failureCount` is the retries
 * already made). A refusal (any 4xx: a session that ended, an account the real-human check does
 * not accept, an id it does not know, too many requests) is the server's answer: asking again only
 * keeps the screen waiting for it, so it is said at once. No answer at all (the network, a
 * timeout) and a server error (5xx) are asked again, `READ_RETRIES` times at most.
 */
export function retryRead(failureCount: number, error: unknown): boolean {
  if (failureCount >= READ_RETRIES) return false;
  return !(error instanceof ApiError && error.status >= 400 && error.status < 500);
}

/* ── The wait for the notice of the grant by email ───────────────────────────────────────────── */

/** The notice is sent by a job that runs every 30 seconds: read every 5, for 3 minutes. */
export const NOTICE_POLL_MS = 5_000;
export const NOTICE_WAIT_MS = 180_000;

/** When the steps were last read, by the query's own clock: its last answer or its last failure,
 *  whichever is later; 0 before any. */
export function lastReadAtMs(q: { dataUpdatedAt: number; errorUpdatedAt: number }): number {
  return Math.max(q.dataUpdatedAt, q.errorUpdatedAt);
}

/** A wait this visit started is still running: the last read came back before its end. */
export function noticeWaiting(untilMs: number | null, readAtMs: number): boolean {
  return untilMs !== null && readAtMs < untilMs;
}

/**
 * The interval at which the steps are read again: only during a running wait, while the notice is
 * not sent and has not failed. The wait and the poll are judged by the same last read
 * (`noticeWaiting`), so the read that ends the poll is the one that ends the wait on screen.
 */
export function noticePollInterval(
  view: GrantSafetyView | undefined,
  untilMs: number | null,
  readAtMs: number,
): number | false {
  if (!noticeWaiting(untilMs, readAtMs)) return false;
  if (view?.ready === true) return false;
  if (view?.notice.status === "failed") return false;
  return NOTICE_POLL_MS;
}

/* ── The wait for the presence check in World App ──────────────────────────────────────────── */

/** A presence check's request is open for 300 seconds: its status is read every 2 seconds. */
export const PRESENCE_POLL_MS = 2_000;
/** How long after the request's end its status is still read while no read settled it. The status
 *  door says `expired` from the end on, and settles an answer World App gave before it, so this
 *  covers only reads that failed around the end. */
export const PRESENCE_GRACE_MS = 30_000;

/** The wait for one check is over by the screen's clock: the request's end (unix seconds) and the
 *  grace after it are behind `nowMs`. */
export function presenceWaitOver(expiresAt: number, nowMs: number): boolean {
  return nowMs >= expiresAt * 1000 + PRESENCE_GRACE_MS;
}

/**
 * The interval at which one presence check's status is read again: while it is `pending` or not
 * read yet, until its wait is over (`presenceWaitOver`, judged by the query's own last read, the
 * clock the screen judges the wait by). Never once the check is settled (passed, failed, expired),
 * and never after a refusal (a 4xx: the check is not this order's, the session ended): the server
 * said its last word on it. A read that got no answer or a 5xx is asked again on the same timer.
 */
export function presencePollInterval(p: {
  status: PresenceCheckStatus | undefined;
  error: unknown;
  expiresAt: number;
  readAtMs: number;
}): number | false {
  if (p.status !== undefined && p.status.status !== "pending") return false;
  if (p.error instanceof ApiError && p.error.status >= 400 && p.error.status < 500) return false;
  if (presenceWaitOver(p.expiresAt, p.readAtMs)) return false;
  return PRESENCE_POLL_MS;
}
