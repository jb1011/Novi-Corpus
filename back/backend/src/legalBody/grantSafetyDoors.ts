import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
import { assertRealHuman } from "../api/routes/worldId";
import { queueGrantSignatureNotice } from "../email/grantNotice";
import type { DeliveryState, OutboxRow } from "../email/outbox";
import { grantSignatureNoticeIdempotencyKey } from "../email/templates/grantSignatureNotice";
import type { GrantPresenceCheck } from "../persistence/grantPresenceCheckRepository";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { EXCEPTION_CREDENTIAL, type GuardianVerification } from "../persistence/worldStore";
import { assertScreeningClear } from "../screening/screen";
import type { Grant } from "./grant";
import { GRANT_PRESENCE_VALID_SECONDS, type GrantPresenceDeps } from "./grantPresence";
import { grantNeedsSafety, grantSafetyMode } from "./grantSafety";
import { assertOpenDraft } from "./linkDoor";
import { type LegalBodyOrderDeps, requireOwnedOrder } from "./orders";
import { refusal } from "./sentences";

/**
 * THE STEPS BEFORE A GRANT IS SERVED FOR SIGNATURE, AT THE ADOPTION DOORS: the one check both
 * adoption doors make (`assertGrantSafety`), and the view the Guardian's screen reads
 * (`grantSafetyView`, `GET /legal-body-orders/:id/grant-safety`). The rule and the mode are
 * `grantSafety.ts`'s; the notice's queue is `email/grantNotice.ts`; the presence check's own doors,
 * which open and settle a check in World App, are `grantPresenceDoors.ts`.
 *
 * Wherever the order's grant needs the steps, both doors first read the account's hold of the door
 * checks (`assertScreeningClear` with no subject): an account with a match an operator has not
 * decided is 409 `request_under_review`, one with a confirmed match 403 `request_not_served`, and
 * nothing is queued. A test deployment whose checks do not enforce reads no hold; a production
 * deployment with no checks wired answers 503 `request_check_pending`, as every gated door does.
 *
 * Where the steps are required (a production deployment, or a test deployment with
 * LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX) and the order's grant needs them (`grantNeedsSafety`), both
 * doors, in this order: a recorded email address, else 409 `guardian_email_missing`; then the
 * presence check: the newest passed check of the order whose manifest hash and grant are the
 * order's own and that no adoption used, else 409 `presence_required`, and one that passed more
 * than 900 seconds ago is 409 `presence_expired` (900 exactly is served). A check passed by Novi
 * Corpus's exception, for an account it admits without World ID, counts only while the account's
 * human record, as the door's real-human check read it, is still that same exception, and only if
 * it passed no earlier than the second that record was last written (`presenceCheckCounts`), so a
 * removal from the list ends it even if the account is listed again; one that does not count is as
 * none. The doors never skip the check themselves: the presence check's request door writes such a
 * check. Then the notice, queued here if it is not yet: until the provider took the email to the
 * recorded address (its outbox row `sent`), 409 `grant_notice_pending`, which the routes send with
 * `Retry-After: 5`; an email to that address that failed for good, 409 `grant_notice_failed` (the
 * Guardian corrects the address, and its next version is told under a key of its own). The email to
 * the replaced address, inside its seven days, is waited for while it is on its way; one that
 * failed for good does not hold the doors. The second the notice was sent is then the later of the
 * two sends. A notice that cannot be queued at all (no email system, which the start refuses where
 * the notice is required, or a queue that failed and wrote its error line) is the 500
 * `internal_error`: the message is never served without the notice. So, where a check is missing or
 * expired, nothing is queued here: the presence check's request door queues the notice before it
 * opens a check. The acting door holds the adoption's `issuedAt` to the later of the second the
 * check passed and the second the notice was sent, and marks the check used in the adoption's own
 * transaction (`adoption.ts`).
 *
 * Where the steps are not required (a test deployment without that setting), the doors do not look
 * for a presence check; the message door queues the notice when the deployment has an email system
 * and the Guardian a recorded address, and serves the message at once; the acting door does not
 * look. Where the grant needs no step (an agreement that takes no grant), neither door looks.
 */

/** The seconds a door's 409 `grant_notice_pending` asks the Guardian to wait before trying again
 *  (`Retry-After`): the delivery job runs every 30 seconds, so the wait is short. */
export const GRANT_NOTICE_RETRY_AFTER_SECONDS = 5;

/** The notice a door found sent: the outbox row of the email to the recorded address, and the
 *  second the provider took it, in unix seconds (the outbox keeps milliseconds); when the email to
 *  the replaced address was sent too, the later of the two sends. */
export interface GrantNoticeSent {
  emailId: string;
  sentAt: number;
}

/** The presence check a door found passed and in time: its id, and the second it passed (unix
 *  seconds). */
export interface GrantPresencePassed {
  checkId: string;
  passedAt: number;
}

/** The steps a door found taken, where one was required: the presence check and the notice, each
 *  null where this deployment does not require it. The acting door holds the adoption's time to
 *  them (`grantSafetyNotBefore`) and notes them beside it. */
export interface GrantSafetyTaken {
  presence: GrantPresencePassed | null;
  notice: GrantNoticeSent | null;
}

/** What a door holds of the draft whose grant it is about to serve, or whose adoption it is about
 *  to store: the order, the frozen text as it re-verified, and the grant read back. */
export interface GrantSafetyDraft {
  row: LegalBodyRecord;
  termsDoc: string;
  grant: Grant | null;
}

/** How this deployment takes the notice (`grantSafetyMode`, its notice half). The presence check's
 *  request door reads it too. */
export function noticeMode(deps: LegalBodyOrderDeps): "required" | "when_possible" {
  return grantSafetyMode(deps.environment, deps.grantSafety?.onSandbox ?? false).notice;
}

/** How this deployment takes the presence check (`grantSafetyMode`, its presence half). */
export function presenceMode(deps: LegalBodyOrderDeps): "required" | "not_required" {
  return grantSafetyMode(deps.environment, deps.grantSafety?.onSandbox ?? false).presence;
}

/** 409 `guardian_email_missing` unless the Guardian has a recorded email address. Without the
 *  record of the addresses, none can be read: as none recorded. */
function assertAddressRecorded(deps: LegalBodyOrderDeps, row: LegalBodyRecord): void {
  const safety = deps.grantSafety;
  if (safety === undefined || safety.emails.find(row.tenantId) === undefined)
    throw refusal("guardian_email_missing", 409);
}

/**
 * Whether the passed check `check` counts for the account whose human record is `human`: the one
 * rule both adoption doors, the view and the presence check's request door read, so they cannot
 * disagree. A check passed in World App counts. A check passed by Novi Corpus's exception counts
 * only while all three hold: the account's human record is still an exception (its credential
 * `EXCEPTION_CREDENTIAL`), its nullifier is the check's reference, and the check passed no earlier
 * than the second the record was last written (`verifiedAt`, in milliseconds, floored to the
 * second; `passedAt` is in seconds). So an account removed from the list and verified with World
 * ID since, or under another reference, has no check from it; nor has one removed and listed
 * again, since the list keeps its reference but the add writes its record again, later.
 */
export function presenceCheckCounts(
  check: GrantPresenceCheck,
  human: GuardianVerification,
): boolean {
  if (check.exceptionReference === null) return true;
  return (
    human.credential === EXCEPTION_CREDENTIAL &&
    human.nullifier === check.exceptionReference &&
    check.passedAt !== null &&
    check.passedAt >= Math.floor(human.verifiedAt / 1000)
  );
}

/** The check the adoption doors take for the draft's grant, for the account whose human record is
 *  `human`: the newest passed check of the order whose manifest hash and grant digest are the
 *  order's own and that no adoption used, where it counts (`presenceCheckCounts`); undefined when
 *  there is none, it does not count, or no record of the checks is wired. Whether it is in time is
 *  the caller's (`passedInTime`). */
export function takeablePresenceCheck(
  presence: GrantPresenceDeps | undefined,
  row: LegalBodyRecord,
  grant: Grant,
  human: GuardianVerification,
): GrantPresenceCheck | undefined {
  if (presence === undefined || row.oaManifestHash === null) return undefined;
  const check = presence.checks.newestUnusedPassOf(row.legalBodyId, {
    manifestHash: row.oaManifestHash,
    grantDigest: grant.digest,
  });
  return check !== undefined && presenceCheckCounts(check, human) ? check : undefined;
}

/** Whether `check` passed no more than 900 seconds before `nowSec` (900 exactly is in time). */
export function passedInTime(check: GrantPresenceCheck, nowSec: number): boolean {
  return check.passedAt !== null && nowSec - check.passedAt <= GRANT_PRESENCE_VALID_SECONDS;
}

/** The presence step of both doors, at `nowSec`, for the account whose human record is `human`:
 *  the check they take (`takeablePresenceCheck`), else 409 `presence_required`; one that passed
 *  more than 900 seconds ago, 409 `presence_expired`. */
function assertPresencePassed(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  grant: Grant,
  nowSec: number,
  human: GuardianVerification,
): GrantPresencePassed {
  const check = takeablePresenceCheck(deps.grantSafety?.presence, row, grant, human);
  if (check === undefined || check.passedAt === null) throw refusal("presence_required", 409);
  if (!passedInTime(check, nowSec)) throw refusal("presence_expired", 409);
  return { checkId: check.checkId, passedAt: check.passedAt };
}

/** The second the acting door holds the adoption's `issuedAt` to: the later of the second the
 *  presence check passed and the second the notice was sent, of the steps taken; undefined where
 *  none was required. */
export function grantSafetyNotBefore(taken: GrantSafetyTaken | null): number | undefined {
  const seconds = [taken?.presence?.passedAt, taken?.notice?.sentAt].filter(
    (s): s is number => s !== undefined,
  );
  return seconds.length === 0 ? undefined : Math.max(...seconds);
}

/**
 * Queues the notice of the draft's grant where the notice is required, at `nowSec`, if it is not
 * queued yet, and answers the address's version it is keyed on and its outbox row: the one queue
 * both adoption doors (`assertGrantSafety`) and the presence check's request door
 * (`grantPresenceDoors.ts`) go through, so the notice is written the same way whichever door comes
 * first, and once per version of the address. In this order: a recorded email address, else 409
 * `guardian_email_missing`; then the queue, whose skip for no address is the same 409, and whose
 * other skip or failure (no email system, or a queue that failed and wrote its error line) is the
 * 500 `internal_error`. It reads nothing of the email's delivery: each caller does what it needs.
 */
export function queueRequiredNotice(
  deps: LegalBodyOrderDeps,
  draft: GrantSafetyDraft & { grant: Grant },
  nowSec: number,
): { version: number; email: OutboxRow } {
  const { row, termsDoc, grant } = draft;
  assertAddressRecorded(deps, row);
  const queued = queueGrantSignatureNotice(
    deps.grantSafety?.notice,
    { order: row, termsDoc, grant },
    nowSec,
  );
  if (queued.status === "skipped") {
    if (queued.reason === "no_address") throw refusal("guardian_email_missing", 409);
    throw refusal("internal_error", 500);
  }
  if (queued.status === "failed") throw refusal("internal_error", 500);
  return { version: queued.version, email: queued.email };
}

/**
 * The check both adoption doors make, at `nowSec`, after the grant's end and before the message is
 * built or the signature read: `door` is the message door or the acting door. In this order: the
 * account's hold; where the notice is required, the address; where the presence check is required,
 * the check; where the notice is required, the notice. Answers the steps found taken, which the
 * acting door holds the adoption's time to, notes beside it, and whose check it marks used; null
 * where no step is required. `human` is the human record the door's real-human check answered:
 * the one read that decides which check counts (`presenceCheckCounts`). Each refusal as this
 * module's header says.
 */
export function assertGrantSafety(
  deps: LegalBodyOrderDeps,
  door: "message" | "adoption",
  draft: GrantSafetyDraft,
  nowSec: number,
  human: GuardianVerification,
): GrantSafetyTaken | null {
  const { row, termsDoc, grant } = draft;
  if (grant === null || !grantNeedsSafety(grant)) return null;
  // A held account gets no notice and no grant served for signature, so the notice's "within
  // minutes" stays true: the account's hold only, as the gas seed reads it (`screening/screen.ts`).
  assertScreeningClear(deps.screening, deps.environment, row.tenantId, []);
  const safety = deps.grantSafety;
  const noticeRequired = noticeMode(deps) === "required";
  if (noticeRequired) assertAddressRecorded(deps, row);
  const presence =
    presenceMode(deps) === "required"
      ? assertPresencePassed(deps, row, grant, nowSec, human)
      : null;
  if (!noticeRequired) {
    // Sent when it can be, and waited for by no one. The queue writes its own line for a skip.
    if (door === "message")
      queueGrantSignatureNotice(safety?.notice, { order: row, termsDoc, grant }, nowSec);
    return presence === null ? null : { presence, notice: null };
  }
  const { version, email } = queueRequiredNotice(deps, { row, termsDoc, grant }, nowSec);
  if (email.status === "failed") throw refusal("grant_notice_failed", 409);
  if (email.status !== "sent" || email.sentAt === null) throw refusal("grant_notice_pending", 409);
  // The email to the replaced address of the same version, inside its seven days: while it is on
  // its way the doors wait for it too, since in the case the seven days exist for, the recorded
  // address is the taker's own. Failed for good, or never written, it does not hold them.
  const sent = laterSend(email.sentAt, previousNotice(safety, row.publicId, version));
  if (sent === "pending") throw refusal("grant_notice_pending", 409);
  return { presence, notice: { emailId: email.emailId, sentAt: Math.floor(sent / 1000) } };
}

/** The outbox row of the notice to the replaced address, under the version of the recorded one;
 *  undefined when none was written (no replaced address inside its seven days at the queue). */
function previousNotice(
  safety: LegalBodyOrderDeps["grantSafety"],
  publicId: string,
  version: number,
): OutboxRow | undefined {
  return safety?.notice?.outbox.findByKey(
    grantSignatureNoticeIdempotencyKey(publicId, version, "previous"),
  );
}

/** The send the doors hold the adoption's time to, in unix milliseconds, once the email to the
 *  recorded address was sent at `currentSentMs`: `pending` while the email to the replaced address
 *  is on its way; the later of the two sends once it was sent; else the first. */
function laterSend(currentSentMs: number, previous: OutboxRow | undefined): number | "pending" {
  if (previous?.status === "pending") return "pending";
  if (previous?.status === "sent" && previous.sentAt !== null)
    return Math.max(currentSentMs, previous.sentAt);
  return currentSentMs;
}

/** What `GET /legal-body-orders/:id/grant-safety` answers. Times are unix seconds. */
export interface GrantSafetyView {
  /** Whether the adoption of this order serves a grant for signature (`grantNeedsSafety`). */
  needed: boolean;
  /** The presence check, in World App. `required`: the grant needs the steps and the deployment
   *  requires the check; where it is not required the view does not look, and the block reads
   *  not required, not enrolled, not admitted, `none`. `enrolled`: whether the account's current
   *  World ID verification holds a session to check presence against. `admitted`: where the check
   *  is required, whether the account's human record is that of an account Novi Corpus admits
   *  without World ID, whose check passes at the request door with no World App (never enrolled).
   *  `status`, of the check the doors would take, else of the newest check of the order's own
   *  manifest hash and grant (once an adoption used one, that one), by the doors' rule of which
   *  check counts (`presenceCheckCounts`): `pending` while its request is open, `passed` inside its
   *  900 seconds, `expired` after them, `used` once adopted, `none` otherwise (no check, a failed
   *  one, a request never answered, a check that does not count). `passedAt` and `validUntil`
   *  (`passedAt` plus 900): of a check that passed, else null. */
  presence: {
    required: boolean;
    enrolled: boolean;
    admitted: boolean;
    status: "none" | "pending" | "passed" | "expired" | "used";
    passedAt: number | null;
    validUntil: number | null;
  };
  /** The notice to the recorded email address. `status`: `none` while no notice to the recorded
   *  address is queued, `queued` until the provider takes it (and, where the notice is required,
   *  until it took the email to the replaced address too, unless that one failed for good), `sent`
   *  once it did, `failed` when it failed for good, and `skipped` where it is sent when possible
   *  and cannot be (no email system, or no address). `sentAt`: the second the doors hold the
   *  adoption's time to, the later of the two sends where both were sent; null until then.
   *  `delivery`: what the provider said since about the email to the recorded address, or null. */
  notice: {
    required: boolean;
    address: "recorded" | "missing";
    status: "none" | "queued" | "sent" | "failed" | "skipped";
    sentAt: number | null;
    delivery: DeliveryState | null;
  };
  /** Whether the adoption message would be served now, as far as the steps go: a draft already
   *  adopted, which the message door serves with no new step; else, of the steps required, a
   *  passed check in time and the notice sent (which needs the address recorded). The account's
   *  hold of the door checks is not read here: the website reads it from `GET /world-id/me`
   *  (`review.state`). */
  ready: boolean;
}

/** The presence block where the check is not required: the view does not look. */
const PRESENCE_NOT_REQUIRED: GrantSafetyView["presence"] = Object.freeze({
  required: false,
  enrolled: false,
  admitted: false,
  status: "none",
  passedAt: null,
  validUntil: null,
});

/**
 * The steps of the tenant's draft as they stand, read: a real human (never a waiver), the tenant's
 * order (the uniform 404), and the draft rule the adoption doors apply (`assertOpenDraft`, each
 * refusal as at the doors), then, where it is required, the presence check as the checks' record
 * and this process's open requests hold it, and the notice to the recorded address as the outbox
 * holds it under its key, never queued from here. A draft already adopted is `ready`, as the
 * message door serves it with no new step. It writes nothing, settles no check and takes no
 * token. The address and the session are never in it.
 */
export function grantSafetyView(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
): GrantSafetyView {
  const nowMs = (deps.now ?? Date.now)();
  const verification = assertRealHuman(deps.world, tenantId, deps.environment);
  const row = requireOwnedOrder(deps, tenantId, id);
  const { grant } = assertOpenDraft(deps, row, nowMs);
  const needed = grant !== null && grantNeedsSafety(grant);
  const mode = noticeMode(deps);
  const required = needed && mode === "required";
  const presence =
    needed && grant !== null && presenceMode(deps) === "required"
      ? presenceOf(deps.grantSafety?.presence, verification, row, grant, Math.floor(nowMs / 1000))
      : { block: PRESENCE_NOT_REQUIRED, inTime: false };
  const safety = deps.grantSafety;
  const recorded = safety?.emails.find(row.tenantId);
  const email =
    needed && recorded !== undefined
      ? safety?.notice?.outbox.findByKey(
          grantSignatureNoticeIdempotencyKey(row.publicId, recorded.version),
        )
      : undefined;
  const own = noticeStatus(email, needed && mode === "when_possible", {
    emailSystem: safety?.notice !== undefined,
    address: recorded !== undefined,
  });
  // Where the notice is required, the doors' own rule: the email to the replaced address is waited
  // for while it is on its way, and the second is the later of the two sends.
  const sent =
    email?.status === "sent" && email.sentAt !== null
      ? required && recorded !== undefined
        ? laterSend(email.sentAt, previousNotice(safety, row.publicId, recorded.version))
        : email.sentAt
      : null;
  const status = sent === "pending" ? "queued" : own;
  return {
    needed,
    presence: presence.block,
    notice: {
      required,
      address: recorded === undefined ? "missing" : "recorded",
      status,
      sentAt: sent === null || sent === "pending" ? null : Math.floor(sent / 1000),
      delivery: email?.deliveryState ?? null,
    },
    ready:
      adoptedOwnAgreement(deps, row) ||
      ((!required || status === "sent") && (!presence.block.required || presence.inTime)),
  };
}

/**
 * The presence block of the view where the check is required, at `nowSec`, and whether the doors
 * would take a check now (`inTime`). Read off the clock, never off a row's status alone: a pending
 * row past its end that this process no longer holds stays pending in the record until the next
 * start fails it, and reads `none` here. The check the doors would take comes first, so the block
 * never says less than `ready`; a passed check that does not count for `verification`
 * (`presenceCheckCounts`) is as none, as at the doors.
 */
function presenceOf(
  presence: GrantPresenceDeps | undefined,
  verification: GuardianVerification,
  row: LegalBodyRecord,
  grant: Grant,
  nowSec: number,
): { block: GrantSafetyView["presence"]; inTime: boolean } {
  const admitted = verification.credential === EXCEPTION_CREDENTIAL;
  // An admitted account holds no session: the sessions' table refuses one on its record.
  const enrolled = presence?.sessions.findOf(verification) !== undefined;
  const takeable = takeablePresenceCheck(presence, row, grant, verification);
  const inTime = takeable !== undefined && passedInTime(takeable, nowSec);
  const newest =
    presence === undefined || row.oaManifestHash === null
      ? undefined
      : presence.checks.newestBoundTo(row.legalBodyId, {
          manifestHash: row.oaManifestHash,
          grantDigest: grant.digest,
        });
  const shown =
    newest !== undefined &&
    newest.usedAt === null &&
    newest.status === "passed" &&
    !presenceCheckCounts(newest, verification)
      ? undefined
      : newest;
  const block = (
    status: GrantSafetyView["presence"]["status"],
    check?: GrantPresenceCheck,
  ): GrantSafetyView["presence"] => {
    const passedAt = check?.passedAt ?? null;
    return {
      required: true,
      enrolled,
      admitted,
      status,
      passedAt,
      validUntil: passedAt === null ? null : passedAt + GRANT_PRESENCE_VALID_SECONDS,
    };
  };
  if (shown?.usedAt != null) return { block: block("used", shown), inTime };
  if (inTime) return { block: block("passed", takeable), inTime };
  if (shown === undefined) return { block: block("none"), inTime };
  if (shown.status === "passed") return { block: block("expired", shown), inTime };
  if (shown.status === "pending" && requestOpen(presence, shown, nowSec))
    return { block: block("pending"), inTime };
  return { block: block("none"), inTime };
}

/** Whether the request of the pending check `check` is open, at `nowSec`: this process holds it,
 *  and either its end is not past or World answered it before its end (the status door settles
 *  that answer at its next read). The status door's own rule (`grantPresenceDoors.ts`). */
function requestOpen(
  presence: GrantPresenceDeps | undefined,
  check: GrantPresenceCheck,
  nowSec: number,
): boolean {
  const held = presence?.requests.peek(check.checkId);
  if (held === undefined) return false;
  return nowSec < check.expiresAt || (held.answer !== null && held.answer.atSec < check.expiresAt);
}

/**
 * True when an adoption is stored for `row` over its own frozen agreement (the manifest hash the
 * link door compares too): the rule `storedAdoption` applies at the adoption doors, read here
 * through the adoptions' record itself, since `adoption.ts` imports this module. The presence
 * check's request door reads it too.
 */
export function adoptedOwnAgreement(deps: LegalBodyOrderDeps, row: LegalBodyRecord): boolean {
  const stored = deps.adoptions.find(row.legalBodyId);
  return (
    stored !== undefined &&
    row.oaManifestHash !== null &&
    stored.manifestHash.toLowerCase() === row.oaManifestHash.toLowerCase()
  );
}

/** The notice's status for the view: the row's own when one is queued; else skipped where it is
 *  sent when possible and the message door could not queue it now; else none. */
function noticeStatus(
  email: OutboxRow | undefined,
  whenPossible: boolean,
  can: { emailSystem: boolean; address: boolean },
): GrantSafetyView["notice"]["status"] {
  if (email !== undefined) return email.status === "pending" ? "queued" : email.status;
  if (whenPossible && !(can.emailSystem && can.address)) return "skipped";
  return "none";
}
