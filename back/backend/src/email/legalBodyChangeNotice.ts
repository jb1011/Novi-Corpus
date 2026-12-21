import { type Hex, zeroAddress } from "viem";
import { agreementCompanyName } from "../legalBody/agreement";
import { opsLog } from "../observability/opsLog";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import {
  type GrantNoticeDeps,
  type GrantNoticeSkipReason,
  enqueueNoticeEmails,
} from "./grantNotice";
import {
  type LegalBodyChange,
  legalBodyChangeNoticeEmail,
  legalBodyChangeNoticeIdempotencyKey,
} from "./templates/legalBodyChangeNotice";

export type { LegalBodyChange } from "./templates/legalBodyChangeNotice";

/**
 * THE QUEUE OF THE NOTICE TO THE GUARDIAN OF A CHANGE RECORDED ON A LEGAL BODY. The reader of the
 * factory's changes calls this for each change it finds on a legal body this deployment created,
 * whoever sent the transaction: an amendment recorded, a change or a recovery of the Guardian
 * Wallet scheduled, the recovery wallet set, changed or removed, the legal body linked again to its
 * agent, a change of Guardian Wallet completed (`LegalBodyChange`). It is sent on every deployment
 * where it can be, with no mode and no setting.
 *
 * Who is told, and how, as the notice of a change of a grant (`grantChangeNotice.ts`, whose deps it
 * shares): the address recorded for the order's tenant, read at the block's second, and the address
 * it replaced while that one's seven days run (`recipientsAt`), both with the same words. After a
 * completed change of Guardian Wallet the address is still the one of the person who created the
 * order, and the notices keep going to it: that person is the one a theft would hurt. No link and
 * no token: there is nothing to click, so no row in `grant_notice_links`. The emails are written in
 * one transaction (`enqueueNoticeEmails`): both, or none. `subject_ref` is the legal body's public
 * id.
 *
 * Once per change: the key holds the legal body's public id, the transaction's hash and the log's
 * index (`legalBodyChangeNoticeIdempotencyKey`). Asked again for the same change, as when a window
 * of blocks is read twice, it writes nothing and no line, and answers that the notice is queued.
 *
 * The words (`templates/legalBodyChangeNotice.ts`) are taken from the record and the chain, never
 * restated: the company's name as the order's agreement prints it (`agreementCompanyName`), the
 * agent's number the order holds, the block's time, the change's own addresses, fingerprint and
 * times, and the transaction's hash.
 *
 * NEVER THROWS. Each outcome is at most one line, naming the legal body by its public id and the
 * change by its kind, never an email address, a wallet address, a hash or a token:
 *  - `legal_body_change_notice_queued` (info);
 *  - `legal_body_change_notice_skipped` with its reason (`LegalBodyChangeNoticeSkipReason`): no
 *    email system on this deployment, or no address recorded, an info line, and on a production
 *    deployment a CRITICAL one, since there the guardian is then never told; a recovery wallet set
 *    from none to none, a warn line on every deployment, with its own code
 *    (`recovery_wallet_none_to_none`), and no email: nothing changed and no sentence is true of
 *    it, so it is asked about first;
 *  - `legal_body_change_notice_enqueue_failed` (error) with the failure's class, never the error's
 *    text, CRITICAL for the words.
 * A repeat writes none.
 *
 * A FAILURE SAYS ITS CLASS (`failed`), because the reader of the factory's changes answers the two
 * differently:
 *  - `"words"`: what cannot be told truthfully. The key or the words refuse their input: an
 *    agreement that prints no company name, an order with no agent, a hash, an address or a log's
 *    index of the wrong shape. Asked again, the same change fails the same way, so the reader
 *    notes it and moves on: holding it would hold every change after it, for good. The notice is
 *    then lost for good, so its line is CRITICAL.
 *  - `"store"`: a fault of a read or a write of the database: the repeat check (`findByKey`), the
 *    read of the recorded address (`recipientsAt`), the write transaction. It may pass (a busy
 *    database, a full disk put right), so the reader stops and reads the window again later,
 *    which the key makes safe; moving on would lose the notice for good. The reader's stop line
 *    is the CRITICAL one; this line stays an error, so one fault pages once.
 */

/** The change as the reader found it on chain, with the order's agreement. */
export interface LegalBodyChangeNoticeEvent {
  change: LegalBodyChange;
  /** The transaction that recorded the change, and the index of its log in the block. */
  txHash: Hex;
  logIndex: number;
  /** The time of the block, unix seconds. */
  blockTime: number;
  /** The order's frozen agreement, as read and checked (`readVerifiedAgreement`). */
  termsDoc: string;
}

/** The class of a failure: what cannot be told truthfully, or a fault of the database. */
export type LegalBodyChangeNoticeFailure = "words" | "store";

/**
 * Why a notice of a change is not sent although nothing failed: the reasons of the grant notices
 * (no email system, no address recorded), and a recovery wallet set from none to none, a call the
 * factory takes that changes nothing and of which no sentence is true. Its own type, so the grant
 * notices' list stays as it is.
 */
export type LegalBodyChangeNoticeSkipReason =
  | GrantNoticeSkipReason
  | "recovery_wallet_none_to_none";

export interface LegalBodyChangeNoticeResult {
  /** True when the notice of this change is in the outbox: written now, or by an earlier call. */
  queued: boolean;
  skipped?: LegalBodyChangeNoticeSkipReason;
  /** Set when the notice was neither queued nor skipped. */
  failed?: LegalBodyChangeNoticeFailure;
}

/** A recovery wallet set from none to none: no wallet before, and none after. Compared as text,
 *  which never throws: a value that is no address is not the zero address, and the words refuse
 *  it as they refuse any shape they cannot tell. */
function isNoneToNone(change: LegalBodyChange): boolean {
  return (
    change.kind === "recovery_wallet_set" &&
    String(change.previousWallet).toLowerCase() === zeroAddress &&
    String(change.wallet).toLowerCase() === zeroAddress
  );
}

/** Queues the notice of the change `e` on the legal body `row`. Undefined deps: the deployment has
 *  no email system. `environment` is the deployment's: on production a skip for no email system
 *  or no address is a CRITICAL line. */
export function queueLegalBodyChangeNotice(
  deps: GrantNoticeDeps | undefined,
  row: Pick<LegalBodyRecord, "publicId" | "tenantId" | "agentId">,
  e: LegalBodyChangeNoticeEvent,
  environment: "sandbox" | "production",
): LegalBodyChangeNoticeResult {
  const { publicId } = row;
  const kind = e.change.kind;
  const skipped = (reason: LegalBodyChangeNoticeSkipReason): LegalBodyChangeNoticeResult => {
    // A change that changes nothing pages no one; a guardian left untold on production does.
    const level =
      reason === "recovery_wallet_none_to_none"
        ? { level: "warn" }
        : environment === "production"
          ? { level: "error", severity: "CRITICAL" }
          : { level: "info" };
    opsLog("legal_body_change_notice_skipped", { ...level, publicId, kind, reason });
    return { queued: false, skipped: reason };
  };
  if (isNoneToNone(e.change)) return skipped("recovery_wallet_none_to_none");
  if (deps === undefined) return skipped("no_email_system");
  // The class a throw from here on is answered with: each step says which it is before it runs.
  let failed: LegalBodyChangeNoticeFailure = "words";
  try {
    const keys = {
      current: legalBodyChangeNoticeIdempotencyKey(publicId, e.txHash, e.logIndex, "current"),
      previous: legalBodyChangeNoticeIdempotencyKey(publicId, e.txHash, e.logIndex, "previous"),
    };

    failed = "store";
    // A repeat reads, and takes no write lock: a window of blocks may be read again.
    if (deps.outbox.findByKey(keys.current) !== undefined) return { queued: true };
    const to = deps.emails.recipientsAt(row.tenantId, e.blockTime);
    if (to === undefined) return skipped("no_address");

    failed = "words";
    const legalName = agreementCompanyName(e.termsDoc);
    if (legalName === null)
      throw new Error("legal body change notice: the agreement prints no company name");
    if (row.agentId === null) throw new Error("legal body change notice: the order has no agent");
    const words = legalBodyChangeNoticeEmail({
      change: e.change,
      legalName,
      agentId: row.agentId,
      recordedAt: e.blockTime,
      txHash: e.txHash,
      postalAddress: deps.postalAddress,
    });

    failed = "store";
    const written = deps.transaction(() => {
      // Asked again under the write lock: another process may have written it in between.
      if (deps.outbox.findByKey(keys.current) !== undefined) return null;
      return enqueueNoticeEmails(deps, {
        kind: "legal_body_change_notice",
        subjectRef: publicId,
        to,
        keys,
        words,
      });
    });

    if (written !== null)
      opsLog("legal_body_change_notice_queued", {
        level: "info",
        publicId,
        kind,
        emailId: written.email.emailId,
        previousEmailId: written.previousEmailId,
      });
    return { queued: true };
  } catch {
    // Never the error's text: it may quote an address. A notice dropped for its words is lost for
    // good and pages; a fault of the store pages through the reader's stop line instead.
    opsLog("legal_body_change_notice_enqueue_failed", {
      level: "error",
      ...(failed === "words" ? { severity: "CRITICAL" } : {}),
      publicId,
      kind,
      failed,
    });
    return { queued: false, failed };
  }
}
