import { agreementCompanyName } from "../legalBody/agreement";
import type { Grant } from "../legalBody/grant";
import { opsLog } from "../observability/opsLog";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { type GrantNoticeDeps, type GrantNoticeSkipReason, writeNoticeEmails } from "./grantNotice";
import type { OutboxRow } from "./outbox";
import {
  grantChangeNoticeEmail,
  grantChangeNoticeIdempotencyKey,
} from "./templates/grantChangeNotice";

/**
 * THE QUEUE OF THE NOTICE OF A CHANGE OF A GRANT. Each time the Guardian narrows or revokes the
 * grant of a legal body's agent, the two change doors call this right after the change is written,
 * and only then: never on a post of a change already applied. The change never waits for it and is
 * never held by it: the safe direction does not wait for an email. It is sent on every deployment
 * where it can be, with no mode and no setting: the Guardian is told, and nothing requires it.
 *
 * Who is told, and how, as the notice at the grant (`grantNotice.ts`, whose writer and deps it
 * shares): the address recorded at the change's second, and the address it replaced while that
 * one's seven days run; one link for both emails (`grant_notice_links`, kind `narrowed` or
 * `revoked`, minted with the version the change was made from, which the link's page reads the
 * change by), whose token lives only in the bodies and whose SHA-256 only is stored; the rows and
 * the link in one transaction.
 *
 * Once per change: the key holds the legal body's public id, the grant's number and the version the
 * change was made from (`grantChangeNoticeIdempotencyKey`), and a version is changed once. Asked
 * again for the same change, it writes nothing, mints no link and writes no line.
 *
 * The words (`templates/grantChangeNotice.ts`) are taken from the record, never restated: the
 * company's name as the order's agreement prints it (`agreementCompanyName`), the change's own
 * second, the version revoked and its digest, or the version made and its Schedule A as the grant
 * the change wrote states it. When a pot was noted for the legal body, by the order view's own rule
 * (`potNotedOf`, read here, inside the queue, only once an address is found), the email carries the
 * pot's paragraph, followed by the legal body's page.
 *
 * NEVER THROWS. Each outcome is at most one line, naming the legal body by its public id and never
 * an address or a token: `grant_change_notice_queued` (info), `grant_change_notice_skipped` with its
 * reason (info: no email system on this deployment, or no address recorded),
 * `grant_change_notice_enqueue_failed` (error). A repeat writes none.
 */

/** The legal body's page on the website, which the pot's paragraph names: where the Guardian stops
 *  or changes the pot's allowance. */
export const LEGAL_BODY_PAGE_PATH = "/legal-body";

/** The change the notice tells of, as the door wrote it. */
export type GrantChangeNoticeChange =
  | {
      kind: "revoked";
      grantNumber: number;
      /** The version revoked, and its digest. */
      fromVersion: number;
      fromDigest: string;
      /** The second the change was written, unix seconds. */
      changedAt: number;
    }
  | {
      kind: "narrowed";
      grantNumber: number;
      fromVersion: number;
      changedAt: number;
      /** The version the narrowing made, as it was written. */
      grant: Grant;
    };

/** What a change door holds of the legal body whose grant it has just changed. */
export interface GrantChangeNoticeRequest {
  /** The legal body: its public id names the notice, its tenant is the Guardian. */
  order: Pick<LegalBodyRecord, "legalBodyId" | "publicId" | "tenantId">;
  /** The order's frozen agreement, as read and checked (`readVerifiedAgreement`). */
  termsDoc: string;
  change: GrantChangeNoticeChange;
  /** Whether a pot was noted for the legal body (`potNotedOf`): read inside the queue, so a read
   *  that fails is the notice's failure, never the change's. */
  potNoted: () => boolean;
}

export type GrantChangeNoticeResult =
  | {
      status: "queued";
      /** The notice to the recorded address, as anyone may read it (never the address or the
       *  words). */
      email: OutboxRow;
      /** True when this call wrote the notice; false when an earlier call had, for this change. */
      written: boolean;
    }
  | { status: "skipped"; reason: GrantNoticeSkipReason }
  | { status: "failed" };

/** Queues the notice of the change `request` names, at the change's own second. Undefined deps:
 *  the deployment has no email system. */
export function queueGrantChangeNotice(
  deps: GrantNoticeDeps | undefined,
  request: GrantChangeNoticeRequest,
): GrantChangeNoticeResult {
  const { legalBodyId, publicId, tenantId } = request.order;
  const { change } = request;
  const skipped = (reason: GrantNoticeSkipReason): GrantChangeNoticeResult => {
    opsLog("grant_change_notice_skipped", { level: "info", publicId, reason });
    return { status: "skipped", reason };
  };
  if (deps === undefined) return skipped("no_email_system");
  try {
    const to = deps.emails.recipientsAt(tenantId, change.changedAt);
    if (to === undefined) return skipped("no_address");
    const legalName = agreementCompanyName(request.termsDoc);
    if (legalName === null)
      throw new Error("grant change notice: the agreement prints no company name");
    const potPage = request.potNoted() ? `${deps.publicAppUrl}${LEGAL_BODY_PAGE_PATH}` : null;
    const key = (recipient: "current" | "previous") =>
      grantChangeNoticeIdempotencyKey(publicId, change.grantNumber, change.fromVersion, recipient);
    const common = {
      legalName,
      changedAt: change.changedAt,
      potPage,
      postalAddress: deps.postalAddress,
    };

    const written = deps.transaction(() => {
      // Asked under the write lock: a notice already written for this change is not written again.
      const before = deps.outbox.findByKey(key("current"));
      if (before !== undefined) return { email: before, written: false, previousEmailId: null };
      const notice = writeNoticeEmails(deps, {
        kind: "grant_change_notice",
        subjectRef: publicId,
        link: {
          legalBodyId,
          kind: change.kind,
          grantNumber: change.grantNumber,
          grantVersion: change.fromVersion,
          at: change.changedAt,
        },
        to,
        keys: { current: key("current"), previous: key("previous") },
        words: (link) =>
          grantChangeNoticeEmail(
            change.kind === "revoked"
              ? {
                  ...common,
                  link,
                  kind: "revoked",
                  grantNumber: change.grantNumber,
                  fromVersion: change.fromVersion,
                  fromDigest: change.fromDigest,
                }
              : {
                  ...common,
                  link,
                  kind: "narrowed",
                  fromVersion: change.fromVersion,
                  toVersion: change.grant.value.version,
                  scheduleA: change.grant.scheduleA,
                },
          ),
      });
      return { ...notice, written: true };
    });

    if (written.written)
      opsLog("grant_change_notice_queued", {
        level: "info",
        publicId,
        kind: change.kind,
        grantNumber: change.grantNumber,
        fromVersion: change.fromVersion,
        emailId: written.email.emailId,
        previousEmailId: written.previousEmailId,
      });
    return { status: "queued", email: written.email, written: written.written };
  } catch {
    // Never the error's text: it may quote an address.
    opsLog("grant_change_notice_enqueue_failed", { level: "error", publicId });
    return { status: "failed" };
  }
}
