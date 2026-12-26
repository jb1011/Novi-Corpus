import { agreementCompanyName } from "../legalBody/agreement";
import type { Grant } from "../legalBody/grant";
import { opsLog } from "../observability/opsLog";
import type { GrantNoticeLinkRepository } from "../persistence/grantNoticeLinkRepository";
import type {
  GuardianEmailRecipients,
  GuardianEmailRepository,
} from "../persistence/guardianEmailRepository";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import type { EmailDeps, EmailOutbox, OutboxKind, OutboxRow } from "./outbox";
import {
  grantSignatureNoticeEmail,
  grantSignatureNoticeIdempotencyKey,
} from "./templates/grantSignatureNotice";

/**
 * THE QUEUE OF THE NOTICE AT THE GRANT. Before a grant is served for the Guardian Wallet's
 * signature, the Guardian's recorded email address is told (`grant_signature_notice`): by the
 * adoption doors, and by any later door that serves a grant for signature, each through this one
 * function. It queues the email; the outbox's job sends it, and the doors read the row it answers
 * (pending, sent, failed) to know whether the notice has left.
 *
 * Who is told: the address recorded when the notice is queued, and the address it replaced while
 * that one's seven days run (`GuardianEmailRepository.recipientsAt`). Both emails carry the same
 * words and the same link: one notice, one link (`grant_notice_links`, kind `signature`), whose
 * token lives only in the bodies and whose SHA-256 only is stored.
 *
 * Once per order and per recorded address: the key holds the order's public id and the address's
 * version (`grantSignatureNoticeIdempotencyKey`). Asked again for the same version, it writes
 * nothing, mints no link and writes no line, and answers the row as it stands. A changed address
 * is its next version, so it is told under a key of its own, with a link of its own. The rows and
 * the link are written in one transaction: a notice is written whole, or not at all, so no link is
 * left that no email carries.
 *
 * The words (`templates/grantSignatureNotice.ts`) are taken from the order, never restated: the
 * company's name as the order's agreement prints it (`agreementCompanyName`), and the grant's
 * Schedule A as the grant read back from its row and checked whole against that agreement
 * (`readDraftGrant`, through `assertOpenDraft`) states it.
 *
 * NEVER THROWS. A door decides what a notice that is not queued means for it. Each outcome is at
 * most one line, naming the order by its public id and never an address or a token:
 * `grant_notice_queued` (info), `grant_notice_skipped` with its reason (info: no email system on
 * this deployment, or no address recorded), `grant_notice_enqueue_failed` (error). A repeat writes
 * none.
 *
 * The notice of a narrowing or a revocation (`grantChangeNotice.ts`) shares these deps and the
 * writer of a notice's emails and link (`writeNoticeEmails`). The notice of a change recorded on a
 * legal body (`legalBodyChangeNotice.ts`) shares the deps and the writer of the emails alone
 * (`enqueueNoticeEmails`): it carries no link.
 */

export interface GrantNoticeDeps {
  outbox: EmailOutbox;
  /** The Guardians' recorded addresses: who a notice goes to. */
  emails: Pick<GuardianEmailRepository, "recipientsAt">;
  links: Pick<GrantNoticeLinkRepository, "mint">;
  /** The app's public origin, no trailing slash. */
  publicAppUrl: string;
  postalAddress: string;
  /** One IMMEDIATE transaction on the database the outbox and the links write to. */
  transaction: <T>(fn: () => T) => T;
}

/** The queue's deps over a deployment's email system; undefined where it has none. */
export function grantNoticeDepsOf(
  email: EmailDeps | undefined,
  stores: Pick<GrantNoticeDeps, "emails" | "links" | "transaction">,
): GrantNoticeDeps | undefined {
  if (email === undefined) return undefined;
  return {
    outbox: email.outbox,
    emails: stores.emails,
    links: stores.links,
    transaction: stores.transaction,
    publicAppUrl: email.publicAppUrl,
    postalAddress: email.postalAddress,
  };
}

/** The page a notice's link opens. */
export const GRANT_NOTICE_PATH = "/legal-body/notice";

/** A notice's link: the page, with the token after the `#`, so it is never sent to a server
 *  inside an address. */
export function grantNoticeUrl(publicAppUrl: string, token: string): string {
  return `${publicAppUrl}${GRANT_NOTICE_PATH}#t=${token}`;
}

/**
 * Writes one notice, inside the caller's transaction, its key found free under that transaction's
 * lock: mints its link (`input.link`), then writes its emails (`enqueueNoticeEmails`) with the words
 * `input.words` gives for the link. One notice, one link, whatever the number of emails. Throws when
 * the current key is taken: the row there is not this call's, and the link would be no one's, so
 * the caller's transaction takes the link back. Answers the email to the current address as anyone
 * may read it, and the other email's id.
 */
export function writeNoticeEmails(
  deps: Pick<GrantNoticeDeps, "outbox" | "links" | "publicAppUrl">,
  input: {
    kind: Extract<OutboxKind, "grant_signature_notice" | "grant_change_notice">;
    /** The legal body's public id. */
    subjectRef: string;
    link: Parameters<GrantNoticeLinkRepository["mint"]>[0];
    to: Pick<GuardianEmailRecipients, "current" | "previous">;
    keys: { current: string; previous: string };
    /** The email's words, given the notice's link, token included. */
    words: (link: string) => { subject: string; text: string; html: string };
  },
): { email: OutboxRow; previousEmailId: string | null } {
  const { token } = deps.links.mint(input.link);
  return enqueueNoticeEmails(deps, {
    kind: input.kind,
    subjectRef: input.subjectRef,
    to: input.to,
    keys: input.keys,
    words: input.words(grantNoticeUrl(deps.publicAppUrl, token)),
  });
}

/**
 * Writes the emails of one notice to the Guardian, inside the caller's transaction: the email to
 * the current address under `keys.current` and, when there is one, the email to the previous
 * address under `keys.previous`, in `previousWords` when given and otherwise in the same words.
 * The notices with a link reach it through `writeNoticeEmails`, with one set of words; the notice
 * of a change recorded on a legal body, which carries no link, calls it directly, with a set of
 * words for each address. Throws when the current key is taken: the row there is not this call's.
 * Answers the email to the current address as anyone may read it, and the other email's id.
 */
export function enqueueNoticeEmails(
  deps: Pick<GrantNoticeDeps, "outbox">,
  input: {
    kind: Extract<
      OutboxKind,
      "grant_signature_notice" | "grant_change_notice" | "legal_body_change_notice"
    >;
    /** The legal body's public id. */
    subjectRef: string;
    to: Pick<GuardianEmailRecipients, "current" | "previous">;
    keys: { current: string; previous: string };
    words: { subject: string; text: string; html: string };
    /** The words of the email to the previous address; absent, they are `words`. */
    previousWords?: { subject: string; text: string; html: string };
  },
): { email: OutboxRow; previousEmailId: string | null } {
  const notice = { kind: input.kind, subjectRef: input.subjectRef };
  const current = deps.outbox.enqueue({
    ...notice,
    ...input.words,
    idempotencyKey: input.keys.current,
    to: input.to.current,
  });
  if (!current.inserted) throw new Error("notice: the key was taken under the lock");
  const previous =
    input.to.previous === null
      ? null
      : deps.outbox.enqueue({
          ...notice,
          ...(input.previousWords ?? input.words),
          idempotencyKey: input.keys.previous,
          to: input.to.previous,
        });
  const email = deps.outbox.find(current.emailId);
  if (email === undefined) throw new Error("notice: the row written is not found");
  return { email, previousEmailId: previous?.emailId ?? null };
}

/** What a door holds of the order whose grant it is about to serve for signature. */
export interface GrantSignatureNoticeRequest {
  /** The order: its public id names the notice, its tenant is the Guardian. */
  order: Pick<LegalBodyRecord, "legalBodyId" | "publicId" | "tenantId">;
  /** The order's frozen agreement, as read and checked (`readVerifiedAgreement`). */
  termsDoc: string;
  /** The grant asked for, read back from its row and checked whole against that agreement. */
  grant: Grant;
}

export type GrantNoticeSkipReason = "no_email_system" | "no_address";

export type GrantNoticeResult =
  | {
      status: "queued";
      /** The recorded address's version the notice is keyed on. */
      version: number;
      /** The notice to the recorded address, as anyone may read it (never the address or the
       *  words): whether it is `pending`, `sent` or `failed`, when it was sent, how it was
       *  delivered. */
      email: OutboxRow;
      /** True when this call wrote the notice; false when an earlier call had, for this version. */
      written: boolean;
    }
  | { status: "skipped"; reason: GrantNoticeSkipReason }
  | { status: "failed" };

/**
 * Queues the notice of the grant `request` names, at `nowSec` (unix seconds: the recipients are
 * read, and the link made, at that second). Undefined deps: the deployment has no email system.
 */
export function queueGrantSignatureNotice(
  deps: GrantNoticeDeps | undefined,
  request: GrantSignatureNoticeRequest,
  nowSec: number,
): GrantNoticeResult {
  const { legalBodyId, publicId, tenantId } = request.order;
  const skipped = (reason: GrantNoticeSkipReason): GrantNoticeResult => {
    opsLog("grant_notice_skipped", { level: "info", publicId, reason });
    return { status: "skipped", reason };
  };
  if (deps === undefined) return skipped("no_email_system");
  try {
    const to = deps.emails.recipientsAt(tenantId, nowSec);
    if (to === undefined) return skipped("no_address");
    const key = grantSignatureNoticeIdempotencyKey(publicId, to.version);
    const queued = (email: OutboxRow, written: boolean): GrantNoticeResult => ({
      status: "queued",
      version: to.version,
      email,
      written,
    });

    // A repeat reads, and takes no write lock: the doors ask on every attempt.
    const before = deps.outbox.findByKey(key);
    if (before !== undefined) return queued(before, false);

    const legalName = agreementCompanyName(request.termsDoc);
    if (legalName === null) throw new Error("grant notice: the agreement prints no company name");
    const { value, scheduleA } = request.grant;

    const written = deps.transaction(() => {
      // Asked again under the write lock: another process may have written it in between.
      const raced = deps.outbox.findByKey(key);
      if (raced !== undefined) return { email: raced, written: false, previousEmailId: null };
      const notice = writeNoticeEmails(deps, {
        kind: "grant_signature_notice",
        subjectRef: publicId,
        link: {
          legalBodyId,
          kind: "signature",
          grantNumber: value.number,
          grantVersion: value.version,
          at: nowSec,
        },
        to,
        keys: {
          current: key,
          previous: grantSignatureNoticeIdempotencyKey(publicId, to.version, "previous"),
        },
        words: (link) =>
          grantSignatureNoticeEmail({
            legalName,
            scheduleA,
            link,
            postalAddress: deps.postalAddress,
          }),
      });
      return { ...notice, written: true };
    });

    if (written.written)
      opsLog("grant_notice_queued", {
        level: "info",
        publicId,
        version: to.version,
        emailId: written.email.emailId,
        previousEmailId: written.previousEmailId,
      });
    return queued(written.email, written.written);
  } catch {
    // Never the error's text: it may quote an address.
    opsLog("grant_notice_enqueue_failed", { level: "error", publicId });
    return { status: "failed" };
  }
}
