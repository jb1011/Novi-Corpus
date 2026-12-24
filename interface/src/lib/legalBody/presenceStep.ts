/**
 * The presence check in World App, before the signature of a grant: what its card shows and offers,
 * read from the order's steps (`GET /legal-body-orders/:id/grant-safety`, its `presence` block and
 * `ready`) and from the check this visit opened (`POST /legal-body-orders/:id/presence`) as its
 * status door last answered it (`GET /legal-body-orders/:id/presence/:checkId`); how the email card
 * sends the notice where the check is required; when the signature is offered; and which refusals
 * send the screen back to the steps.
 *
 * The server's rule, so the card is read against it: where the deployment requires the check, both
 * adoption doors answer 409 `presence_required` until a check of the order's own grant has passed,
 * and 409 `presence_expired` once it passed more than 15 minutes ago. The request door answers 409
 * `presence_not_enrolled` where the Guardian's World ID check holds no session; where the notice by
 * email is required, it queues the notice before it opens the check; while the order's request is
 * open, it answers that same check again. The view reads first the check the doors would take, so
 * while a confirmation is in time this card offers no new check. A message served before a newer
 * confirmation is refused `adoption_stale` by the acting door: the next adopt click asks for a new
 * one, as for any message that went stale.
 *
 * For an account Novi Corpus admits without World ID (the view's `presence.admitted`), the request
 * door passes the check at once, with no World App: the card is never `not_enrolled`, its `start`
 * and `passed` steps are marked `admitted`, and the screen opens no wait for such an answer (no QR
 * code, no poll); it reads the steps again, which then say passed.
 *
 * Pure: nothing here reads a clock or sends a request; the screen's clock comes in as `nowMs`. The
 * sentence of a refusal or of a failed check is the server's, as served; the card's own line
 * stands only where no answer of the API's came back, or where the answer carried no sentence.
 */
import {
  ApiError,
  type GrantSafetyView,
  type PresenceCheckStatus,
  type PresenceRequestAnswer,
} from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "./copy";
import { beforeSignature, type NoticeEmailStep } from "./grantSafetyStep";
import { presenceWaitOver } from "./polling";

const P = LEGAL_BODY_COPY.agreement.presence;

/** The check this visit opened in World App: the request door's answer, its link (null where the
 *  server served none), its link's QR code as an image's address (null where none could be
 *  drawn), and when the click got the answer, by the screen's clock. `expiresAt` is the end of its
 *  request, in unix seconds. */
export type OpenPresenceCheck = {
  checkId: string;
  connectorURI: string | null;
  expiresAt: number;
  qr: string | null;
  openedAtMs: number;
};

/** Why a check can be asked for: none was yet; this visit's check failed (the server's sentence);
 *  its request ended before World App answered; or the last confirmation, of `passedAt`, is more
 *  than 15 minutes old. */
export type PresenceBefore =
  | { kind: "none" }
  | { kind: "failed"; sentence: string }
  | { kind: "request_ended" }
  | { kind: "pass_expired"; passedAt: number | null };

export type PresenceStep =
  /** Not asked on this order, or not read yet (the email card says so). */
  | { kind: "hidden" }
  /** The account's World ID check holds no session: the server's sentence, nothing to press. */
  | { kind: "not_enrolled" }
  /** A check can be asked for. `addressFirst`: the notice by email is required and no address is
   *  recorded, so the request would be refused: the button waits for the address. `admitted`: the
   *  account is one Novi Corpus admits without World ID, whose check passes with no World App. */
  | { kind: "start"; before: PresenceBefore; addressFirst: boolean; admitted: boolean }
  /** This visit's check waits for World App: its link (null where it is not one this page opens),
   *  the link's QR code, the seconds left by the screen's clock, and the server's sentence of the
   *  last read where it failed, else null. */
  | {
      kind: "waiting";
      link: string | null;
      qr: string | null;
      secondsLeft: number;
      sentence: string | null;
    }
  /** Confirmed, and in time: when, and until when the doors take it (unix seconds). `admitted`:
   *  passed with no World App, for an account Novi Corpus admits without World ID. */
  | { kind: "passed"; passedAt: number | null; validUntil: number | null; admitted: boolean };

type SafetyRead = { data: GrantSafetyView | undefined; error: unknown; pending: boolean };

/** The step's read has come back with the order's steps. */
function viewOf(safety: SafetyRead): GrantSafetyView | undefined {
  if (safety.pending || (safety.error !== null && safety.error !== undefined)) return undefined;
  return safety.data;
}

/**
 * Whether the presence check is asked on this order now: an agreement adopted in words, not
 * adopted; the steps read, and read without a failure (the email card says the read's state); a
 * grant that needs the steps, on a deployment that requires the check; and no check used yet (a
 * check is used by the adoption it served, which the doors then answer as stored).
 */
export function presenceAsked(p: { inWords: boolean; adopted: boolean; safety: SafetyRead }): boolean {
  if (!p.inWords || p.adopted) return false;
  const view = viewOf(p.safety);
  return (
    view !== undefined && view.needed && view.presence.required && view.presence.status !== "used"
  );
}

/** A link this page opens and draws: an `https:` address, else null (and null for no link). */
export function presenceLink(uri: string | null): string | null {
  if (uri === null) return null;
  try {
    return new URL(uri).protocol === "https:" ? uri : null;
  } catch {
    return null;
  }
}

/**
 * What the screen follows of the request door's answer: the check in World App, its link drawn as
 * a QR code by `draw` (only a link this page opens, `presenceLink`), timed by `now` once drawn; or
 * null for an account Novi Corpus admits without World ID (`admitted`), whose check passed at once:
 * nothing to follow, so no wait, no QR code and no poll. The screen then reads the steps again.
 * The drawing and the clock come in as arguments.
 */
export async function openedPresenceCheck(
  answer: PresenceRequestAnswer,
  draw: (link: string) => Promise<string | null>,
  now: () => number,
): Promise<OpenPresenceCheck | null> {
  if (answer.admitted) return null;
  const link = presenceLink(answer.connectorURI);
  const qr = link === null ? null : await draw(link);
  return {
    checkId: answer.checkId,
    connectorURI: answer.connectorURI,
    expiresAt: answer.expiresAt,
    qr,
    openedAtMs: now(),
  };
}

/** The server's sentence, as served; with no answer of the API's, the card's own line. */
export function presenceSentenceOf(e: unknown): string {
  return e instanceof ApiError ? e.message : P.noAnswer;
}

/** A refusal the server answered (a 4xx): its last word on the check. */
function refused(e: unknown): e is ApiError {
  return e instanceof ApiError && e.status >= 400 && e.status < 500;
}

/**
 * The card's step, in this order: not asked (`presenceAsked`), `hidden`; a confirmation the doors
 * would take, in time (the view's `passed`), `passed`, and no new check is offered while it is;
 * then this visit's check, as its status door last answered: passed, `passed` with its times (the
 * view is read again as it settles), unless the view already says that confirmation is more than
 * 15 minutes old; failed, `start` with the server's sentence; expired, `start` after a request
 * that ended; a read refused (a 4xx), `start` with that refusal's sentence; else, until its wait is
 * over by the screen's clock (`presenceWaitOver`, the poll's own rule), `waiting`, and after it,
 * `start` after a request that ended. With no check of this visit: a confirmation more than 15
 * minutes old, `start` after it; a Guardian whose World ID check holds no session, `not_enrolled`,
 * unless the account is one Novi Corpus admits without World ID (the view's `admitted`), which is
 * never enrolled and starts; else `start`. A request still open from before this visit (the view's
 * `pending`) is answered again by the request door, so it starts the same way. Every `start` and
 * `passed` is marked with the view's `admitted`.
 */
export function presenceStep(p: {
  inWords: boolean;
  adopted: boolean;
  safety: SafetyRead;
  check: OpenPresenceCheck | null;
  status: { data: PresenceCheckStatus | undefined; error: unknown };
  nowMs: number;
}): PresenceStep {
  if (!presenceAsked(p)) return { kind: "hidden" };
  const view = viewOf(p.safety) as GrantSafetyView;
  const { presence } = view;
  const addressFirst = view.notice.required && view.notice.address === "missing";
  const { admitted } = presence;
  const start = (before: PresenceBefore): PresenceStep => ({
    kind: "start",
    before,
    addressFirst,
    admitted,
  });
  const lapsed = start({ kind: "pass_expired", passedAt: presence.passedAt });

  if (presence.status === "passed")
    return {
      kind: "passed",
      passedAt: presence.passedAt,
      validUntil: presence.validUntil,
      admitted,
    };

  if (p.check !== null) {
    const answer = p.status.data;
    const error = p.status.error;
    if (answer !== undefined && answer.status === "passed")
      return presence.status === "expired"
        ? lapsed
        : { kind: "passed", passedAt: answer.passedAt, validUntil: answer.validUntil, admitted };
    if (answer !== undefined && answer.status === "failed")
      return start({ kind: "failed", sentence: answer.message ?? P.failed });
    if (answer !== undefined && answer.status === "expired") return start({ kind: "request_ended" });
    // Pending, or not read yet.
    if (refused(error)) return start({ kind: "failed", sentence: error.message });
    if (presenceWaitOver(p.check.expiresAt, p.nowMs)) return start({ kind: "request_ended" });
    const link = presenceLink(p.check.connectorURI);
    return {
      kind: "waiting",
      link,
      qr: link === null ? null : p.check.qr,
      secondsLeft: Math.max(0, p.check.expiresAt - Math.floor(p.nowMs / 1000)),
      sentence: error instanceof ApiError ? error.message : null,
    };
  }

  if (presence.status === "expired") return lapsed;
  if (!admitted && !presence.enrolled) return { kind: "not_enrolled" };
  return start({ kind: "none" });
}

/**
 * Where the steps stand before the signature, the presence check beside the notice by email. The
 * presence card is shown at the moment the email card is (`beforeSignature`: the draft read and
 * the Guardian's notice continued), wherever the check is asked (`presenceAsked`). The adopt button
 * is open where `beforeSignature` opens it and, wherever a step is asked on this order, only once
 * the server says `ready`: a notice sent with no confirmation in time does not open it, nor a
 * confirmation whose notice is not sent. Where no step is asked, the button is today's.
 */
export function signatureGate(p: {
  read: boolean;
  noticePending: boolean;
  notice: NoticeEmailStep;
  presence: boolean;
  ready: boolean;
}): { presenceCard: boolean; adopt: boolean } {
  const email = beforeSignature({ read: p.read, noticePending: p.noticePending, step: p.notice });
  const asked = p.notice.kind !== "hidden" || p.presence;
  return {
    presenceCard: p.read && !p.noticePending && p.presence,
    adopt: email.adopt && (!asked || p.ready),
  };
}

/**
 * How the email card sends the notice. `own`: today's card, where its own button sends the notice
 * and, once it is sent, says the Guardian can sign. `presence`, where the check is required: the
 * request in World App sends the notice, so the card's own button is offered only while a
 * confirmation is in time (`send`; the adoption-message door then queues it, as for an address
 * changed after the confirmation), and the card says the Guardian can sign only where the server
 * says `ready` (`canSign`). `admitted`: the account is one Novi Corpus admits without World ID,
 * whose request sends the notice with no World App.
 */
export type NoticeCardMode =
  | { kind: "own" }
  | { kind: "presence"; send: boolean; canSign: boolean; admitted: boolean };

export function noticeCardMode(view: GrantSafetyView | undefined): NoticeCardMode {
  if (view === undefined || !view.needed || !view.presence.required) return { kind: "own" };
  return {
    kind: "presence",
    send: view.presence.status === "passed",
    canSign: view.ready,
    admitted: view.presence.admitted,
  };
}

/**
 * The codes after which the screen reads the order's steps again, its card then following the
 * server: the adoption doors' two refusals of the presence step, a message made stale by a newer
 * confirmation, and the request door's two that the view says too. Each is a code the server
 * answers (the backend's drift test holds the list to its sentences). Matched by a list, never by
 * indexing an object.
 */
export const PRESENCE_SERVER_CODES = [
  "presence_required",
  "presence_expired",
  "adoption_stale",
  "presence_not_enrolled",
  "presence_not_needed",
] as const;

export function readsStepsAgain(e: unknown): boolean {
  return e instanceof ApiError && (PRESENCE_SERVER_CODES as readonly string[]).includes(e.code);
}
