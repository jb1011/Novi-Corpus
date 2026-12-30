import { type Address, type Hex, getAddress, zeroAddress } from "viem";
import { changeTimeWords } from "./grantChangeNotice";
import { escapeHtml } from "./identityLink";

/**
 * THE NOTICE TO THE GUARDIAN OF A CHANGE RECORDED ON A LEGAL BODY: sent to the Guardian's recorded
 * email address (and, inside its seven days, to the address it replaced) for each change the
 * factory records on a legal body this deployment created, whoever sent it. Six kinds: an
 * amendment recorded and waiting; a change of Guardian Wallet, or a recovery, scheduled and
 * waiting; the recovery wallet set; a re-link the factory recorded after the agent's identity
 * moved to another owner; a change of Guardian Wallet completed. During the wait it is the
 * Guardian's warning of a change made with a stolen key, while a cancel is still possible.
 * Transactional: always sent, with no consent condition and no unsubscribe link, as the grant
 * notices.
 *
 * What it says:
 *  - a subject that is a constant of the change's kind and form, "Guardian notice: " and what
 *    happened. Subjects carry no personal data: the outbox keeps a sent row's subject, and the
 *    body, which names the company and the agent, is cleared after the send;
 *  - the change, in its kind's sentences: the company's name as the order's agreement prints it,
 *    the agent's number, the block's time and any time the change waits for, in UTC as the grant
 *    notices print them (`changeTimeWords`), the addresses (checksummed) and the new text's
 *    fingerprint in full. An amendment names its sender and says that, whoever sends it, the
 *    factory records it only with the approval of the Guardian Wallet. A completed change of
 *    Guardian Wallet says that it removes the recovery wallet, if the legal body had one, and that
 *    the public statement says the guardian is verified only while the Guardian Wallet is the one
 *    the legal body was created with;
 *  - the transaction's hash in full; why the address receives it, in the words of the address it
 *    is written for (`recipient`): the recorded address's sentence, or the previous address's two,
 *    which say it was the contact before it was changed, and that for seven days after a change of
 *    contact notices also go to an earlier address; and that Novi Corpus cannot amend the legal
 *    body or change its Guardian Wallet without the approval of the Guardian Wallet, or of the
 *    recovery wallet the Guardian Wallet named;
 *  - the postal address.
 * No link and no token: there is nothing to click.
 *
 * The recovery wallet's email takes one of five forms, by the event's two wallets, each with its
 * own subject:
 *  - from none to a wallet: "set to" the wallet;
 *  - the same wallet again (the factory takes it): "set again to" the wallet, "the wallet it
 *    already was";
 *  - from one wallet to another: "changed from" the one "to" the other;
 *  - from a wallet to none: "removed", naming the wallet it was;
 *  - from none to none (the factory takes it, with the Guardian Wallet's approval, and it uses up
 *    the guardian's approval number): its own words, that the call left the legal body with no
 *    recovery wallet, as before, and voided the approvals signed before it and not yet sent.
 * Every call of the factory that sets a recovery wallet cancels a pending recovery, so the three
 * forms that had a wallet before say "If a recovery was waiting, this cancelled it.": true whether
 * one was waiting or not.
 *
 * A text and an HTML version, the same paragraphs. The HTML escapes everything it interpolates.
 */

/** A change recorded on a legal body, as the factory's event states it. Times are unix seconds. */
export type LegalBodyChange =
  | {
      kind: "amendment_scheduled";
      /** The fingerprint of the new text. */
      newHash: Hex;
      /** Who sent the amendment to the factory. */
      recordedBy: Address;
      executableAt: number;
    }
  | {
      kind: "guardian_change_scheduled";
      currentGuardian: Address;
      newGuardian: Address;
      executableAt: number;
    }
  | {
      kind: "guardian_recovery_scheduled";
      currentGuardian: Address;
      recoveryWallet: Address;
      executableAt: number;
    }
  /** The zero address as `previousWallet`: none was set; as `wallet`: it was removed; in both: a
   *  call that left none, as before. The same wallet in both: it was set again. */
  | { kind: "recovery_wallet_set"; previousWallet: Address; wallet: Address }
  | { kind: "relinked"; previousOwner: Address; newOwner: Address }
  | {
      kind: "guardian_changed";
      previousGuardian: Address;
      newGuardian: Address;
      byRecovery: boolean;
    };

export interface LegalBodyChangeNoticeInput {
  change: LegalBodyChange;
  /** The company's name as the order's agreement prints it. */
  legalName: string;
  /** The agent's number, a uint256 in canonical decimal. */
  agentId: string;
  /** The time of the block that recorded the change, unix seconds. */
  recordedAt: number;
  /** The transaction that recorded it. */
  txHash: Hex;
  /** One line. */
  postalAddress: string;
  /** The address the email is written for: the Guardian's recorded address (the default), or the
   *  address it replaced, inside its seven days. Only the sentences of why it is received differ. */
  recipient?: "current" | "previous";
}

/** Why the address receives the email, by the address it is written for. */
const WHY_RECEIVED = {
  current:
    "You receive this because this address is recorded as the Guardian's contact for this legal body.",
  // No count of days since this address was replaced: after two changes in a row the oldest
  // address is kept, and the reader may run after a change of contact later than the block.
  previous:
    "You receive this because this address was the Guardian's contact for this legal body before it was changed. For seven days after a change of contact, notices also go to an earlier address.",
} as const;

/** The last sentence of every email: it names the approval, not who holds which key. */
const CANNOT_WITHOUT_APPROVAL =
  "Novi Corpus cannot amend this legal body or change its Guardian Wallet without the approval of the Guardian Wallet, or of the recovery wallet the Guardian Wallet named.";

const HASH = /^0x[0-9a-fA-F]{64}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;

/** A transaction's hash or a text's fingerprint, in lower case; throws on any other shape. */
function hashWords(value: Hex, what: string): string {
  if (typeof value !== "string" || !HASH.test(value))
    throw new Error(`legal body change notice: the ${what} is not a 32-byte hash`);
  return value.toLowerCase();
}

/**
 * The notice's idempotency key: one notice per change, and a log of a transaction is one change,
 * so the transaction's hash (in lower case) and the log's index name it. The legal body's public id
 * first; the copy to the previous address, inside its seven days, adds `:previous`. Never an
 * email address or a token.
 */
export function legalBodyChangeNoticeIdempotencyKey(
  publicId: string,
  txHash: Hex,
  logIndex: number,
  recipient: "current" | "previous" = "current",
): string {
  if (typeof publicId !== "string" || publicId === "")
    throw new Error("legal body change notice: the legal body's public id is missing");
  if (!Number.isSafeInteger(logIndex) || logIndex < 0)
    throw new Error(`legal body change notice: a log's index is a whole number, not ${logIndex}`);
  const key = `legal-body-change:${publicId}:${hashWords(txHash, "transaction's hash")}:${logIndex}`;
  return recipient === "previous" ? `${key}:previous` : key;
}

/** The subject and the body of the change, in its kind's words. */
function changeWords(input: LegalBodyChangeNoticeInput): { subject: string; body: string } {
  const { change } = input;
  const company = input.legalName;
  const agent = input.agentId;
  const time = changeTimeWords(input.recordedAt);
  const a = (address: Address) => getAddress(address);
  switch (change.kind) {
    case "amendment_scheduled":
      return {
        subject: "Guardian notice: an amendment is waiting on a legal body",
        body: `An amendment to the Charter of the legal body of ${company} (agent ${agent}) was recorded on chain on ${time}. It was recorded by ${a(change.recordedBy)}. Whoever sends an amendment, the factory records it only with the approval of the Guardian Wallet. The new text's fingerprint is ${hashWords(change.newHash, "new text's fingerprint")}. It can take effect from ${changeTimeWords(change.executableAt)}. Until then the Guardian Wallet can cancel it. If you did not approve this amendment, cancel it now and treat the Guardian Wallet's key as stolen.`,
      };
    case "guardian_change_scheduled":
      return {
        subject: "Guardian notice: a change of Guardian Wallet is waiting on a legal body",
        body: `A change of the Guardian Wallet of the legal body of ${company} (agent ${agent}) was recorded on chain on ${time}: from ${a(change.currentGuardian)} to ${a(change.newGuardian)}. It can be completed from ${changeTimeWords(change.executableAt)}. Until then the current Guardian Wallet can cancel it. After it is completed, the new wallet controls the legal body and the current one no longer does. If you did not ask for this change, cancel it now.`,
      };
    case "guardian_recovery_scheduled":
      return {
        subject: "Guardian notice: a recovery of the Guardian Wallet is waiting on a legal body",
        body: `The recovery wallet ${a(change.recoveryWallet)} started a recovery of the legal body of ${company} (agent ${agent}) on ${time}. From ${changeTimeWords(change.executableAt)} it can become the Guardian Wallet in place of ${a(change.currentGuardian)}. Until then the Guardian Wallet can cancel the recovery, and can remove the recovery wallet at once. If you did not start this recovery, do both now.`,
      };
    case "recovery_wallet_set": {
      // Checksummed, so the two compare whatever letter case they came in.
      const previous = a(change.previousWallet);
      const wallet = a(change.wallet);
      const notYou = "If you did not do this, the Guardian Wallet's key is in other hands.";
      if (previous === zeroAddress && wallet === zeroAddress)
        return {
          subject: "Guardian notice: a call left a legal body with no recovery wallet, as before",
          body: `On ${time} the Guardian Wallet approved a call to remove the recovery wallet of the legal body of ${company} (agent ${agent}). The legal body had no recovery wallet before the call and none after it. The call voided the approvals for a change of Guardian Wallet or for a recovery wallet that were signed before it and not yet sent. ${notYou}`,
        };
      // From none: set. The same wallet again: set again. Two different wallets: changed. To
      // none: removed. A recovery can be waiting only where there was a wallet before.
      const { what, form } =
        previous === zeroAddress
          ? { what: "set", form: `set to ${wallet}` }
          : previous === wallet
            ? { what: "set again", form: `set again to ${wallet}, the wallet it already was` }
            : wallet !== zeroAddress
              ? { what: "changed", form: `changed from ${previous} to ${wallet}` }
              : { what: "removed", form: `removed (it was ${previous})` };
      const cancelled =
        previous === zeroAddress ? "" : "If a recovery was waiting, this cancelled it. ";
      return {
        subject: `Guardian notice: the recovery wallet of a legal body was ${what}`,
        body: `On ${time} the recovery wallet of the legal body of ${company} (agent ${agent}) was ${form}. A recovery wallet can do one thing: start a change of Guardian Wallet to itself, which waits 30 days and which the Guardian Wallet can cancel. ${cancelled}${notYou}`,
      };
    }
    case "relinked":
      return {
        subject: "Guardian notice: a re-link of a legal body was recorded",
        body: `On ${time} the factory recorded a re-link of the legal body of ${company} (agent ${agent}): the owner it records for the agent's identity changed from ${a(change.previousOwner)} to ${a(change.newOwner)}, after the identity moved to that wallet. The transfer cleared the agent's wallet in the identity registry. A re-link needs the approval of the Guardian Wallet and of the identity's new owner. If you did not approve this, the Guardian Wallet's key is in other hands.`,
      };
    case "guardian_changed": {
      const previous = a(change.previousGuardian);
      return {
        subject: "Guardian notice: the Guardian Wallet of a legal body has changed",
        body: `On ${time} the Guardian Wallet of the legal body of ${company} (agent ${agent}) changed from ${previous} to ${a(change.newGuardian)}${change.byRecovery ? ", by recovery" : ""}. The wallet ${previous} no longer controls the legal body. A completed change removes the recovery wallet, if the legal body had one. Novi Corpus's public statement says the guardian is verified only while the Guardian Wallet is the wallet this legal body was created with.`,
      };
    }
    default:
      throw new Error(
        `legal body change notice: no words for a change of kind ${String((change as { kind?: unknown }).kind)}`,
      );
  }
}

export function legalBodyChangeNoticeEmail(input: LegalBodyChangeNoticeInput): {
  subject: string;
  text: string;
  html: string;
} {
  if (typeof input.legalName !== "string" || input.legalName === "")
    throw new Error("legal body change notice: the company's name is missing");
  if (typeof input.agentId !== "string" || !DECIMAL.test(input.agentId))
    throw new Error("legal body change notice: the agent's number is not a canonical decimal");
  const recipient = input.recipient ?? "current";
  if (recipient !== "current" && recipient !== "previous")
    throw new Error(
      "legal body change notice: the address it is written for is neither the current nor the previous one",
    );
  const { subject, body } = changeWords(input);
  const ending = `Transaction: ${hashWords(input.txHash, "transaction's hash")}. ${WHY_RECEIVED[recipient]} ${CANNOT_WITHOUT_APPROVAL}`;

  const text = [body, "", ending, "", input.postalAddress, ""].join("\n");

  const html = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    `<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>`,
    '<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">',
    `<p>${escapeHtml(body)}</p>`,
    `<p>${escapeHtml(ending)}</p>`,
    `<p style="color: #666666; font-size: 12px;">${escapeHtml(input.postalAddress)}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

  return { subject, text, html };
}
