import { type Address, type Hex, getAddress, zeroAddress } from "viem";
import { changeTimeWords } from "./grantChangeNotice";
import { escapeHtml } from "./identityLink";

/**
 * THE NOTICE TO THE GUARDIAN OF A CHANGE RECORDED ON A LEGAL BODY: sent to the Guardian's recorded
 * email address (and, inside its seven days, to the address it replaced) for each change the
 * factory records on a legal body this deployment created, whoever sent it. Six kinds: an
 * amendment recorded and waiting; a change of Guardian Wallet, or a recovery, scheduled and
 * waiting; the recovery wallet set, changed or removed; the legal body linked again to its agent
 * after the agent's identity changed owner; a change of Guardian Wallet completed. During the wait
 * it is the Guardian's warning of a change made with a stolen key, while a cancel is still
 * possible. Transactional: always sent, with no consent condition and no unsubscribe link, as the
 * grant notices.
 *
 * What it says:
 *  - a subject that names the kind of change and the company. Unlike the other notices' subjects,
 *    it holds the company's name, and the outbox keeps a sent row's subject: the name stays in the
 *    row after the send, while the body, which holds the rest, is cleared;
 *  - the change, in its kind's sentences: the company's name as the order's agreement prints it,
 *    the agent's number, the block's time and any time the change waits for, in UTC as the grant
 *    notices print them (`changeTimeWords`), the addresses (checksummed) and the new text's
 *    fingerprint in full;
 *  - the transaction's hash in full, why the address receives it, and that Novi Corpus sends no
 *    transaction for a legal body without a signature of its Guardian Wallet;
 *  - the postal address.
 * No link and no token: there is nothing to click.
 *
 * The recovery wallet's sentence takes one of three forms, by the event's two wallets:
 *  - from none to a wallet: "set to" the wallet;
 *  - the same wallet again (the factory takes it, and the call cancels a pending recovery): "set
 *    to" the wallet, since nothing changed;
 *  - from one wallet to another: "changed from" the one "to" the other;
 *  - from a wallet to none: "removed", naming the wallet it was.
 * From none to none (the factory allows it, and uses up the guardian's nonce) nothing changes and
 * nothing is cancelled, and no form is true of it: it throws, and no email is written.
 *
 * A text and an HTML version, the same paragraphs. The HTML escapes everything it interpolates.
 */

/** A change recorded on a legal body, as the factory's event states it. Times are unix seconds. */
export type LegalBodyChange =
  | {
      kind: "amendment_scheduled";
      /** The fingerprint of the new text. */
      newHash: Hex;
      recordedBy: Address;
      /** Whether `recordedBy` is this deployment's own sender. */
      byPlatform: boolean;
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
  /** The zero address as `previousWallet`: none was set; as `wallet`: it was removed. The same
   *  wallet in both: it was set again. */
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
}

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
        subject: `An amendment is waiting on the legal body of ${company}`,
        body: `An amendment to the Charter of the legal body of ${company} (agent ${agent}) was recorded on chain on ${time}. It was recorded by ${a(change.recordedBy)}${change.byPlatform ? ", the Novi Corpus relayer" : ", an address that is not Novi Corpus's"}. The new text's fingerprint is ${hashWords(change.newHash, "new text's fingerprint")}. It can take effect from ${changeTimeWords(change.executableAt)}. Until then the Guardian Wallet can cancel it. If you did not approve this amendment, cancel it now and treat the Guardian Wallet's key as stolen.`,
      };
    case "guardian_change_scheduled":
      return {
        subject: `A change of Guardian Wallet is waiting on the legal body of ${company}`,
        body: `A change of the Guardian Wallet of the legal body of ${company} (agent ${agent}) was recorded on chain on ${time}: from ${a(change.currentGuardian)} to ${a(change.newGuardian)}. It can be completed from ${changeTimeWords(change.executableAt)}. Until then the current Guardian Wallet can cancel it. After it is completed, the new wallet controls the legal body and the current one no longer does. If you did not ask for this change, cancel it now.`,
      };
    case "guardian_recovery_scheduled":
      return {
        subject: `A recovery of the Guardian Wallet is waiting on the legal body of ${company}`,
        body: `The recovery wallet ${a(change.recoveryWallet)} started a recovery of the legal body of ${company} (agent ${agent}) on ${time}. From ${changeTimeWords(change.executableAt)} it can become the Guardian Wallet in place of ${a(change.currentGuardian)}. Until then the Guardian Wallet can cancel the recovery, and can remove the recovery wallet at once. If you did not start this recovery, do both now.`,
      };
    case "recovery_wallet_set": {
      // Checksummed, so the two compare whatever letter case they came in.
      const previous = a(change.previousWallet);
      const wallet = a(change.wallet);
      // From none, or the same wallet again: set. Two different wallets: changed. To none:
      // removed. None to none: no form is true of it.
      const form =
        wallet !== zeroAddress && (previous === zeroAddress || previous === wallet)
          ? `set to ${wallet}`
          : wallet !== zeroAddress
            ? `changed from ${previous} to ${wallet}`
            : previous !== zeroAddress
              ? `removed (it was ${previous})`
              : null;
      if (form === null)
        throw new Error(
          "legal body change notice: a recovery wallet set from none to none has no words",
        );
      return {
        subject: `The recovery wallet of the legal body of ${company} changed`,
        body: `On ${time} the recovery wallet of the legal body of ${company} (agent ${agent}) was ${form}. A recovery wallet can do one thing: start a change of Guardian Wallet to itself, which waits 30 days and which the Guardian Wallet can cancel. If you did not do this, the Guardian Wallet's key is in other hands.`,
      };
    }
    case "relinked":
      return {
        subject: `The legal body of ${company} was linked again to its agent`,
        body: `On ${time} the legal body of ${company} was linked again to agent ${agent} after the agent's identity changed owner, from ${a(change.previousOwner)} to ${a(change.newOwner)}. The transfer cleared the agent's wallet in the identity registry: the agent has no key there until its owner sets one again.`,
      };
    case "guardian_changed": {
      const previous = a(change.previousGuardian);
      return {
        subject: `The Guardian Wallet of the legal body of ${company} has changed`,
        body: `On ${time} the Guardian Wallet of the legal body of ${company} (agent ${agent}) changed from ${previous} to ${a(change.newGuardian)}${change.byRecovery ? ", by recovery" : ""}. The wallet ${previous} no longer controls the legal body. Novi Corpus's public statement no longer says the guardian is verified until the new wallet's holder is checked.`,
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
  const { subject, body } = changeWords(input);
  const ending = `Transaction: ${hashWords(input.txHash, "transaction's hash")}. You receive this because this address is recorded as the Guardian's contact for this legal body. Novi Corpus sends no transaction for a legal body without a signature of its Guardian Wallet.`;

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
