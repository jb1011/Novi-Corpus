import type { Address } from "viem";
import { assertRealHuman } from "../api/routes/worldId";
import { queueGrantSignatureNotice } from "../email/grantNotice";
import type { DeliveryState, OutboxRow } from "../email/outbox";
import { grantSignatureNoticeIdempotencyKey } from "../email/templates/grantSignatureNotice";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { assertScreeningClear } from "../screening/screen";
import type { Grant } from "./grant";
import { grantNeedsSafety, grantSafetyMode } from "./grantSafety";
import { assertOpenDraft } from "./linkDoor";
import { type LegalBodyOrderDeps, requireOwnedOrder } from "./orders";
import { refusal } from "./sentences";

/**
 * THE STEPS BEFORE A GRANT IS SERVED FOR SIGNATURE, AT THE ADOPTION DOORS: the one check both
 * adoption doors make (`assertGrantSafety`), and the view the Guardian's screen reads
 * (`grantSafetyView`, `GET /legal-body-orders/:id/grant-safety`). The rule and the mode are
 * `grantSafety.ts`'s; the notice's queue is `email/grantNotice.ts`.
 *
 * In this build the doors and the view read the notice's half of the mode only: the presence check
 * is not built, so it is required on no deployment, and the view says so.
 *
 * Wherever the order's grant needs the steps, both doors first read the account's hold of the door
 * checks (`assertScreeningClear` with no subject): an account with a match an operator has not
 * decided is 409 `request_under_review`, one with a confirmed match 403 `request_not_served`, and
 * nothing is queued. A test deployment whose checks do not enforce reads no hold; a production
 * deployment with no checks wired answers 503 `request_check_pending`, as every gated door does.
 *
 * Where the notice is required (a production deployment, or a test deployment with
 * LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX) and the order's grant needs it (`grantNeedsSafety`), both
 * doors, in this order: a recorded email address, else 409 `guardian_email_missing`; then the
 * notice, queued here if it is not yet: until the provider took the email to the recorded address
 * (its outbox row `sent`), 409 `grant_notice_pending`, which the routes send with `Retry-After: 5`;
 * an email to that address that failed for good, 409 `grant_notice_failed` (the Guardian corrects
 * the address, and its next version is told under a key of its own). The email to the replaced
 * address, inside its seven days, is waited for while it is on its way; one that failed for good
 * does not hold the doors. The second a door answers is then the later of the two sends. A notice
 * that cannot be queued at all (no email system, which the start refuses where the notice is
 * required, or a queue that failed and wrote its error line) is the 500 `internal_error`: the
 * message is never served without the notice.
 *
 * Where the notice is sent when possible (a test deployment without that setting), the message door
 * queues it when the deployment has an email system and the Guardian a recorded address, and serves
 * the message at once; the acting door does not look. Where the grant needs no step (an agreement
 * that takes no grant), neither door looks.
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
  const safety = deps.grantSafety;
  // Without the record, no address can be read: as none recorded.
  if (safety === undefined || safety.emails.find(row.tenantId) === undefined)
    throw refusal("guardian_email_missing", 409);
  const queued = queueGrantSignatureNotice(safety.notice, { order: row, termsDoc, grant }, nowSec);
  if (queued.status === "skipped") {
    if (queued.reason === "no_address") throw refusal("guardian_email_missing", 409);
    throw refusal("internal_error", 500);
  }
  if (queued.status === "failed") throw refusal("internal_error", 500);
  return { version: queued.version, email: queued.email };
}

/**
 * The check both adoption doors make, at `nowSec`, after the grant's end and before the message is
 * built or the signature read: `door` is the message door or the acting door. Answers the notice
 * found sent, which the acting door holds the adoption's time to and notes beside it; null where no
 * step is required. Each refusal as this module's header says.
 */
export function assertGrantSafety(
  deps: LegalBodyOrderDeps,
  door: "message" | "adoption",
  draft: GrantSafetyDraft,
  nowSec: number,
): GrantNoticeSent | null {
  const { row, termsDoc, grant } = draft;
  if (grant === null || !grantNeedsSafety(grant)) return null;
  // A held account gets no notice and no grant served for signature, so the notice's "within
  // minutes" stays true: the account's hold only, as the gas seed reads it (`screening/screen.ts`).
  assertScreeningClear(deps.screening, deps.environment, row.tenantId, []);
  const safety = deps.grantSafety;
  if (noticeMode(deps) === "when_possible") {
    // Sent when it can be, and waited for by no one. The queue writes its own line for a skip.
    if (door === "message")
      queueGrantSignatureNotice(safety?.notice, { order: row, termsDoc, grant }, nowSec);
    return null;
  }
  const { version, email } = queueRequiredNotice(deps, { row, termsDoc, grant }, nowSec);
  if (email.status === "failed") throw refusal("grant_notice_failed", 409);
  if (email.status !== "sent" || email.sentAt === null) throw refusal("grant_notice_pending", 409);
  // The email to the replaced address of the same version, inside its seven days: while it is on
  // its way the doors wait for it too, since in the case the seven days exist for, the recorded
  // address is the taker's own. Failed for good, or never written, it does not hold them.
  const sent = laterSend(email.sentAt, previousNotice(safety, row.publicId, version));
  if (sent === "pending") throw refusal("grant_notice_pending", 409);
  return { emailId: email.emailId, sentAt: Math.floor(sent / 1000) };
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
  /** The presence check, in World App: not built, so required on no deployment. */
  presence: {
    required: boolean;
    enrolled: boolean;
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
  /** Whether the adoption message would be served now, as far as the steps go: true too for a
   *  draft already adopted, which the message door serves with no new notice. The account's hold
   *  of the door checks is not read here: the website reads it from `GET /world-id/me`
   *  (`review.state`). */
  ready: boolean;
}

/**
 * The steps of the tenant's draft as they stand, read: a real human (never a waiver), the tenant's
 * order (the uniform 404), and the draft rule the adoption doors apply (`assertOpenDraft`, each
 * refusal as at the doors), then the notice to the recorded address as the outbox holds it under
 * its key, never queued from here. A draft already adopted is `ready`, as the message door serves
 * it with no new notice. It writes nothing and takes no token. The address itself is never in it.
 */
export function grantSafetyView(
  deps: LegalBodyOrderDeps,
  tenantId: Address,
  id: string,
): GrantSafetyView {
  const nowMs = (deps.now ?? Date.now)();
  assertRealHuman(deps.world, tenantId, deps.environment);
  const row = requireOwnedOrder(deps, tenantId, id);
  const { grant } = assertOpenDraft(deps, row, nowMs);
  const needed = grant !== null && grantNeedsSafety(grant);
  const mode = noticeMode(deps);
  const required = needed && mode === "required";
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
    presence: {
      required: false,
      enrolled: false,
      status: "none",
      passedAt: null,
      validUntil: null,
    },
    notice: {
      required,
      address: recorded === undefined ? "missing" : "recorded",
      status,
      sentAt: sent === null || sent === "pending" ? null : Math.floor(sent / 1000),
      delivery: email?.deliveryState ?? null,
    },
    ready: !required || status === "sent" || adoptedOwnAgreement(deps, row),
  };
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
