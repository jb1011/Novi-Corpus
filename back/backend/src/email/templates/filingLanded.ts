import { escapeHtml } from "./identityLink";

/**
 * THE FILING EMAIL (formed door, PR N-A): sent once per company, when the State of Wyoming has
 * filed a company formed through the formed door for an agent's legal body, so the guardian
 * knows it is done and comes back to finish the legal body. Transactional: always sent, with no
 * consent condition and no unsubscribe line (decision F19, as amended on 4 November).
 *
 * What it says, and what it never says:
 *  - the subject names no company: the outbox keeps a sent row's subject, and a company's name
 *    can carry its founder's name. The name is in the body, which the outbox clears on send;
 *  - the guardian's first name; the company's name as the State filed it, its filing number and,
 *    when known, its filing day (the filing's own UTC day, as `filingDateToUnix` stored it); the
 *    link back; that the EIN comes later from the IRS and is not needed to finish the legal body;
 *    the postal address;
 *  - no price, and no "DAO": at this step the company is filed, and what it becomes for the legal
 *    body is said on the site.
 *
 * A text and an HTML version, the same words. The HTML escapes everything it interpolates.
 */

export const FILING_LANDED_SUBJECT = "Your company is filed";

const COPY_LINK = "If the link does not open, copy this link into your browser.";
const EIN =
  "Your company's EIN comes from the IRS later. You do not need it to finish your agent's legal body.";

/** The filing's day in words, read in UTC: the State's date, whatever the reader's clock. */
const FILING_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "long",
  day: "numeric",
});

/** One filing email per company, ever: the key holds our company id and nothing else. */
export function filingLandedIdempotencyKey(companyId: string): string {
  return `filing_landed:${companyId}`;
}

export function filingLandedEmail(input: {
  /** The guardian's first name, as the company's party holds it. */
  firstName: string;
  /** The company's name as the State filed it (`legal_name_filed`). */
  legalName: string;
  filingNumber: string;
  /** The filing day, unix seconds at 00:00 UTC; null when the State's day is not known yet. */
  filedAt: number | null;
  /** Where the guardian finishes the legal body. */
  link: string;
  /** One line. */
  postalAddress: string;
}): { subject: string; text: string; html: string } {
  const on =
    input.filedAt === null ? "" : `, on ${FILING_DAY.format(new Date(input.filedAt * 1000))}`;
  const first = input.firstName.trim();
  const greeting = first === "" ? "Hello," : `Hello ${first},`;
  const filed = (name: string, number: string) =>
    `The State of Wyoming filed your company, ${name}${on}. Its filing number is ${number}.`;
  const finish = "Come back to finish your agent's legal body";

  const text = [
    greeting,
    "",
    filed(input.legalName, input.filingNumber),
    "",
    `${finish}:`,
    input.link,
    COPY_LINK,
    "",
    EIN,
    "",
    input.postalAddress,
    "",
  ].join("\n");

  const link = escapeHtml(input.link);
  const html = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    `<head><meta charset="utf-8"><title>${escapeHtml(FILING_LANDED_SUBJECT)}</title></head>`,
    '<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">',
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${filed(escapeHtml(input.legalName), escapeHtml(input.filingNumber))}</p>`,
    `<p>${escapeHtml(finish)}:<br><a href="${link}">${link}</a></p>`,
    `<p>${escapeHtml(COPY_LINK)}</p>`,
    `<p>${escapeHtml(EIN)}</p>`,
    `<p style="color: #666666; font-size: 12px;">${escapeHtml(input.postalAddress)}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

  return { subject: FILING_LANDED_SUBJECT, text, html };
}
