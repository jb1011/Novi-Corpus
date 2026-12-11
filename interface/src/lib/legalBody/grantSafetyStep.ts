/**
 * The notice by email, before the signature of an agreement adopted in words: what the card shows,
 * read from the order's steps (`GET /legal-body-orders/:id/grant-safety`) and the address on
 * record (`GET /guardian-email`); whether the signature is offered; and what a refusal at the
 * adoption-message door means for the card.
 *
 * The server's rule, so the card is read against it: for an order whose grant needs the steps, on
 * a deployment where the notice is required, the adoption-message door answers 409
 * `guardian_email_missing` until an address is recorded; then it queues the notice and answers 409
 * `grant_notice_pending` until the notice is sent (a job sends it every 30 seconds); 409
 * `grant_notice_failed` where the sending failed for good. The website's client does not carry the
 * answer's headers, so the wait is read from the steps, which write nothing.
 *
 * Pure: nothing here reads a clock or sends a request. Every sentence is the server's, as served;
 * the card's own line stands only where no answer of the API's came back.
 */
import { ApiError, type GrantSafetyView, type GuardianEmailView } from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "./copy";

const E = LEGAL_BODY_COPY.agreement.email;

export type NoticeEmailStep =
  /** Not asked on this order. */
  | { kind: "hidden" }
  | { kind: "reading" }
  | { kind: "unreadable"; sentence: string }
  /** No address recorded: the address the server proposes, or null. */
  | { kind: "address"; proposed: string | null }
  /** `alsoUntil`: until when the earlier address is told too, in unix seconds. */
  | { kind: "to_send"; email: string | null; alsoUntil: number | null }
  /** Queued. */
  | { kind: "sending"; email: string | null }
  | { kind: "failed"; email: string | null }
  /** `sentAt`: the second the server holds the adoption's time to, in unix seconds. */
  | { kind: "sent"; email: string | null; sentAt: number | null };

/** The server's sentence, as served; with no answer of the API's, the card's own line. */
export function noticeSentenceOf(e: unknown): string {
  return e instanceof ApiError ? e.message : E.noAnswer;
}

/**
 * The card's step, in this order: an agreement not adopted in words, or an order adopted, is
 * `hidden` (its two reads are not even enabled); the steps' read in flight, `reading`; failed,
 * `unreadable` with the server's sentence; a grant that needs no step or a deployment that does
 * not require the notice, `hidden`; `ready`, `sent`; no address recorded, `address`; then by the
 * notice's status. `email` is the address on record from the other read, or null while that read
 * is not back (the card then names no address).
 */
export function noticeEmailStep(p: {
  inWords: boolean;
  adopted: boolean;
  safety: { data: GrantSafetyView | undefined; error: unknown; pending: boolean };
  email: GuardianEmailView | undefined;
}): NoticeEmailStep {
  if (!p.inWords || p.adopted) return { kind: "hidden" };
  const { data, error, pending } = p.safety;
  if (pending) return { kind: "reading" };
  if (error !== null && error !== undefined)
    return { kind: "unreadable", sentence: noticeSentenceOf(error) };
  if (data === undefined) return { kind: "reading" };
  const { notice } = data;
  if (!data.needed || !notice.required) return { kind: "hidden" };
  const email = p.email?.email ?? null;
  if (data.ready) return { kind: "sent", email, sentAt: notice.sentAt };
  if (notice.address === "missing") return { kind: "address", proposed: p.email?.proposed ?? null };
  switch (notice.status) {
    case "queued":
      return { kind: "sending", email };
    case "failed":
      return { kind: "failed", email };
    case "sent":
      return { kind: "sent", email, sentAt: notice.sentAt };
    case "none":
    case "skipped":
      return { kind: "to_send", email, alsoUntil: p.email?.alsoNotifiedUntil ?? null };
  }
}

/** The signature is offered: nothing is asked here, or the notice was sent. */
export function signatureOpen(step: NoticeEmailStep): boolean {
  return step.kind === "hidden" || step.kind === "sent";
}

/**
 * Where the step stands before the signature. The card is shown once the draft is read and the
 * Guardian's notice continued, the moment the signature is offered today, and never for a step
 * that asks nothing. The adopt button is open once the draft is read, as today, and the steps let
 * the signature through (`signatureOpen`).
 */
export function beforeSignature(p: {
  read: boolean;
  noticePending: boolean;
  step: NoticeEmailStep;
}): { card: boolean; adopt: boolean } {
  return {
    card: p.read && !p.noticePending && p.step.kind !== "hidden",
    adopt: p.read && signatureOpen(p.step),
  };
}

export type NoticeDoorOutcome =
  /** `grant_notice_pending`: start the wait. */
  | { kind: "wait"; sentence: string }
  /** `guardian_email_missing`: read the address again. */
  | { kind: "address"; sentence: string }
  /** `guardian_notice_outdated`, `guardian_notice_required`: the Guardian's notice is read again. */
  | { kind: "notice_again"; sentence: string }
  /** Anything else: the server's sentence, nothing more. */
  | { kind: "said"; sentence: string };

/** What a refusal at an adoption door means for the card. The code is matched by equality; every
 *  sentence is the server's, and an error that is not the API's gives the card's own line. */
export function noticeDoorOutcome(e: unknown): NoticeDoorOutcome {
  const sentence = noticeSentenceOf(e);
  if (!(e instanceof ApiError)) return { kind: "said", sentence };
  switch (e.code) {
    case "grant_notice_pending":
      return { kind: "wait", sentence };
    case "guardian_email_missing":
      return { kind: "address", sentence };
    case "guardian_notice_outdated":
    case "guardian_notice_required":
      return { kind: "notice_again", sentence };
    default:
      return { kind: "said", sentence };
  }
}
