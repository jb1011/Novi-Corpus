import { escapeHtml } from "./identityLink";

/**
 * THE NOTICE AT THE GRANT: sent to the Guardian's recorded email address (and, inside its seven
 * days, to the address it replaced) before a grant of authority to the agent is served for the
 * Guardian Wallet's signature. It is sent each time a grant is asked for, whoever asked, so a
 * request the Guardian did not make is told too. Transactional: always sent, with no consent
 * condition and no unsubscribe link, as the filing email.
 *
 * What it says, and what it never says:
 *  - the subject names no one and no company: the outbox keeps a sent row's subject, and a
 *    company's name can carry its founder's name. The name is in the body, which the outbox clears
 *    on send;
 *  - that a grant was asked for, that nothing is in force yet, and that it can be within minutes;
 *    the company's name as the order's agreement prints it; the grant as the Charter states it in
 *    its Schedule A, whole, digest line included, so the email restates nothing in words of its
 *    own; the link, shown in full, how to copy it, what its page does, that it works for 30 days
 *    and must not be forwarded; that the notice is sent each time; the postal address;
 *  - not the agent's number: at the adoption the order may not hold one yet.
 *
 * The link carries a token that can cancel the request: it lives in the body only (the key holds
 * none, and the outbox clears the body once sent).
 *
 * A text and an HTML version, the same words. The HTML escapes everything it interpolates, and
 * keeps the Schedule A's lines as they are written.
 */

export const GRANT_SIGNATURE_NOTICE_SUBJECT =
  "A grant of authority to an agent was asked for with your Guardian Wallet";

const GREETING = "Hello,";
const IN_FORCE =
  "Nothing is in force yet. The grant comes into force only when the Guardian Wallet signs the adoption and the legal body is then created. Both can happen within minutes of this email.";
const ASKED = "The grant that was asked for:";
const IF_YOU = "If this was you, you have nothing to do here.";
const IF_NOT_YOU = "If this was not you, open this page now:";
const COPY_LINK = "If the link does not open, copy this link into your browser.";
const THE_PAGE =
  "The page shows where the request stands. Until the creation of the legal body starts, the page lets you cancel the request. Once the legal body is created, only the Guardian Wallet's signature can revoke the grant: the page shows how, and lets you tell Novi Corpus if you cannot sign.";
const HOW_LONG =
  "The link works for 30 days. Anyone who holds it can cancel the request, so do not forward this email.";
const EACH_TIME =
  "Novi Corpus sends this notice each time a grant is asked for with your Guardian Wallet. It is not a marketing email and has no unsubscribe link.";

/** The opening sentence, naming the company. */
const asked = (legalName: string) =>
  `Someone signed in to Novi Corpus with your Guardian Wallet and asked to give an agent authority to act for ${legalName}.`;

/**
 * The notice's idempotency key: one notice per order and per recorded address, so a repeat writes
 * nothing and a changed address (its next version) is told under a key of its own. The order's
 * public id and the address's version; the copy to the previous address, inside its seven days,
 * adds `:previous`. Never an address or a token.
 */
export function grantSignatureNoticeIdempotencyKey(
  publicId: string,
  addressVersion: number,
  recipient: "current" | "previous" = "current",
): string {
  if (typeof publicId !== "string" || publicId === "")
    throw new Error("grant signature notice: the order's public id is missing");
  if (!Number.isSafeInteger(addressVersion) || addressVersion < 1)
    throw new Error(
      `grant signature notice: the address's version must be a whole number from 1, not ${addressVersion}`,
    );
  const key = `grant_signature_notice:${publicId}:${addressVersion}`;
  return recipient === "previous" ? `${key}:previous` : key;
}

export function grantSignatureNoticeEmail(input: {
  /** The company's name as the order's agreement prints it. */
  legalName: string;
  /** The grant's Schedule A as the order's frozen agreement states it, whole. */
  scheduleA: string;
  /** The notice's link, token included. */
  link: string;
  /** One line. */
  postalAddress: string;
}): { subject: string; text: string; html: string } {
  const text = [
    GREETING,
    "",
    asked(input.legalName),
    "",
    IN_FORCE,
    "",
    ASKED,
    input.scheduleA,
    "",
    IF_YOU,
    "",
    IF_NOT_YOU,
    input.link,
    COPY_LINK,
    "",
    THE_PAGE,
    "",
    HOW_LONG,
    "",
    EACH_TIME,
    "",
    input.postalAddress,
    "",
  ].join("\n");

  const link = escapeHtml(input.link);
  const html = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    `<head><meta charset="utf-8"><title>${escapeHtml(GRANT_SIGNATURE_NOTICE_SUBJECT)}</title></head>`,
    '<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">',
    `<p>${escapeHtml(GREETING)}</p>`,
    `<p>${escapeHtml(asked(input.legalName))}</p>`,
    `<p>${escapeHtml(IN_FORCE)}</p>`,
    `<p>${escapeHtml(ASKED)}</p>`,
    `<pre style="font-family: Arial, Helvetica, sans-serif; white-space: pre-wrap;">${escapeHtml(input.scheduleA)}</pre>`,
    `<p>${escapeHtml(IF_YOU)}</p>`,
    `<p>${escapeHtml(IF_NOT_YOU)}<br><a href="${link}">${link}</a><br>${escapeHtml(COPY_LINK)}</p>`,
    `<p>${escapeHtml(THE_PAGE)}</p>`,
    `<p>${escapeHtml(HOW_LONG)}</p>`,
    `<p>${escapeHtml(EACH_TIME)}</p>`,
    `<p style="color: #666666; font-size: 12px;">${escapeHtml(input.postalAddress)}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

  return { subject: GRANT_SIGNATURE_NOTICE_SUBJECT, text, html };
}
