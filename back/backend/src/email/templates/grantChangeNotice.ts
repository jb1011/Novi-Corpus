import { escapeHtml } from "./identityLink";

/**
 * THE NOTICE OF A CHANGE OF A GRANT: sent to the Guardian's recorded email address (and, inside its
 * seven days, to the address it replaced) each time the grant of the agent of a legal body is
 * narrowed or revoked with the Guardian Wallet's signature, right after the change is written. It
 * is told, never waited for: the change is in force from the second it is written. Transactional:
 * always sent, with no consent condition and no unsubscribe link, as the filing email.
 *
 * What it says, and what it never says:
 *  - the subject names no one and no company: the outbox keeps a sent row's subject, and a
 *    company's name can carry its founder's name. The name is in the body, which the outbox clears
 *    on send;
 *  - the company's name as the order's agreement prints it; the change and the second it was
 *    written, in UTC (`changeTimeWords`); for a revocation, the version revoked and its digest; for
 *    a narrowing, the two versions and the new version's Schedule A, whole, as the stored grant
 *    states it, so the email restates nothing in words of its own; what the public record shows
 *    from then, and that nothing done within the grant is undone;
 *  - when a pot was noted for the legal body, one more paragraph: the server cannot read whether
 *    the pot's allowance is stopped, so its sentence is true either way, and it is followed by the
 *    legal body's page;
 *  - the link, shown in full, how to copy it, that it works for 30 days; that the notice is sent
 *    each time; the postal address.
 *
 * The link carries a token that can only tell Novi Corpus: it lives in the body only (the key holds
 * none, and the outbox clears the body once sent).
 *
 * A text and an HTML version, the same words. The HTML escapes everything it interpolates, and
 * keeps the Schedule A's lines as they are written.
 */

export const GRANT_REVOKED_NOTICE_SUBJECT =
  "A grant of your agent was revoked with your Guardian Wallet";
export const GRANT_NARROWED_NOTICE_SUBJECT =
  "A grant of your agent was narrowed with your Guardian Wallet";

/** The pot's sentence after a revocation, followed by the legal body's page. True whether or not
 *  the allowance is still on: the server cannot read it. */
export const POT_AFTER_REVOCATION =
  "A company pot was noted for this legal body. Revoking the grant does not stop the pot's allowance. If the allowance is still on, stop the allowance too, from the legal body's page:";
/** The pot's sentence after a narrowing, followed by the legal body's page. */
export const POT_AFTER_NARROWING =
  "A company pot was noted for this legal body. Narrowing the grant does not change the pot's allowance. If the pot's ceiling is above what the grant now allows, change the allowance too, from the legal body's page:";

const GREETING = "Hello,";
const REVOKED_RECORD =
  "From that time Novi Corpus's public record shows the grant as revoked. The revocation does not undo an act that was within the grant when it was made. Giving the agent authority again is an amendment of the Charter under its section 5.3(b).";
const NARROWED_RECORD =
  "From that time Novi Corpus's public record shows this version. The narrowing does not undo an act that was within the grant when it was made. Widening the grant again is an amendment of the Charter under its section 5.3(b).";
const NOW_READS = "The grant now reads:";
const IF_YOU = "If this was you, you have nothing else to do here.";
const IF_NOT_YOU =
  "If this was not you, someone else can sign with your Guardian Wallet. Tell Novi Corpus from this page:";
const COPY_LINK = "If the link does not open, copy this link into your browser.";
const HOW_LONG = "The link works for 30 days.";
const EACH_TIME =
  "Novi Corpus sends this notice each time a grant is narrowed or revoked with your Guardian Wallet. It is not a marketing email and has no unsubscribe link.";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * The second a change was written (unix seconds), in UTC, to the minute: "December 5, 2026 at
 * 14:03 UTC". The month in English, the day with no leading zero, the time on 24 hours. Written
 * here rather than by `Intl`, whose words between the date and the time differ from one version of
 * its locale data to the next.
 */
export function changeTimeWords(atSec: number): string {
  if (!Number.isSafeInteger(atSec) || atSec < 0)
    throw new Error(`grant change notice: a time must be whole unix seconds, not ${atSec}`);
  const d = new Date(atSec * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()} at ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

/**
 * The notice's idempotency key: one notice per change, and a version of a grant is changed once, so
 * the grant's number and the version the change was made from name it. The legal body's public id
 * first; the copy to the previous address, inside its seven days, adds `:previous`. Never an
 * address or a token.
 */
export function grantChangeNoticeIdempotencyKey(
  publicId: string,
  grantNumber: number,
  fromVersion: number,
  recipient: "current" | "previous" = "current",
): string {
  if (typeof publicId !== "string" || publicId === "")
    throw new Error("grant change notice: the legal body's public id is missing");
  for (const [name, n] of [
    ["grant's number", grantNumber],
    ["version changed", fromVersion],
  ] as const)
    if (!Number.isSafeInteger(n) || n < 1)
      throw new Error(`grant change notice: the ${name} must be a whole number from 1, not ${n}`);
  const key = `grant_change_notice:${publicId}:${grantNumber}:${fromVersion}`;
  return recipient === "previous" ? `${key}:previous` : key;
}

/** What both notices are written from. */
interface GrantChangeNoticeCommon {
  /** The company's name as the order's agreement prints it. */
  legalName: string;
  /** The second the change was written, unix seconds. */
  changedAt: number;
  /** The legal body's page, when a pot was noted for the legal body: the pot's paragraph names it.
   *  Null: no pot was noted, and the email has no such paragraph. */
  potPage: string | null;
  /** The notice's link, token included. */
  link: string;
  /** One line. */
  postalAddress: string;
}

export type GrantChangeNoticeInput =
  | (GrantChangeNoticeCommon & {
      kind: "revoked";
      grantNumber: number;
      /** The version revoked, and its digest. */
      fromVersion: number;
      fromDigest: string;
    })
  | (GrantChangeNoticeCommon & {
      kind: "narrowed";
      fromVersion: number;
      toVersion: number;
      /** The new version's Schedule A, whole, as the stored grant states it. */
      scheduleA: string;
    });

export function grantChangeNoticeEmail(input: GrantChangeNoticeInput): {
  subject: string;
  text: string;
  html: string;
} {
  const time = changeTimeWords(input.changedAt);
  const revoked = input.kind === "revoked";
  const subject = revoked ? GRANT_REVOKED_NOTICE_SUBJECT : GRANT_NARROWED_NOTICE_SUBJECT;
  const opening = revoked
    ? `The grant of the agent of ${input.legalName} was revoked on ${time}, with your Guardian Wallet's signature.`
    : `The grant of the agent of ${input.legalName} was narrowed on ${time}, with your Guardian Wallet's signature, from version ${input.fromVersion} to version ${input.toVersion}.`;
  const record = revoked ? REVOKED_RECORD : NARROWED_RECORD;
  const potSentence = revoked ? POT_AFTER_REVOCATION : POT_AFTER_NARROWING;
  // The version revoked, by its digest line; or the version made, under its heading, by its
  // Schedule A, whole.
  const grant =
    input.kind === "revoked"
      ? {
          heading: null,
          words: `Grant ${input.grantNumber}, version ${input.fromVersion}. Digest ${input.fromDigest}.`,
        }
      : { heading: NOW_READS, words: input.scheduleA };

  const text = [
    GREETING,
    "",
    opening,
    "",
    ...(grant.heading === null ? [grant.words] : [grant.heading, grant.words]),
    "",
    record,
    "",
    ...(input.potPage === null ? [] : [potSentence, input.potPage, ""]),
    IF_YOU,
    "",
    IF_NOT_YOU,
    input.link,
    COPY_LINK,
    "",
    HOW_LONG,
    "",
    EACH_TIME,
    "",
    input.postalAddress,
    "",
  ].join("\n");

  const anchor = (url: string) => {
    const escaped = escapeHtml(url);
    return `<a href="${escaped}">${escaped}</a>`;
  };
  const html = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    `<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>`,
    '<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">',
    `<p>${escapeHtml(GREETING)}</p>`,
    `<p>${escapeHtml(opening)}</p>`,
    ...(grant.heading === null
      ? [`<p>${escapeHtml(grant.words)}</p>`]
      : [
          `<p>${escapeHtml(grant.heading)}</p>`,
          `<pre style="font-family: Arial, Helvetica, sans-serif; white-space: pre-wrap;">${escapeHtml(grant.words)}</pre>`,
        ]),
    `<p>${escapeHtml(record)}</p>`,
    ...(input.potPage === null
      ? []
      : [`<p>${escapeHtml(potSentence)}<br>${anchor(input.potPage)}</p>`]),
    `<p>${escapeHtml(IF_YOU)}</p>`,
    `<p>${escapeHtml(IF_NOT_YOU)}<br>${anchor(input.link)}<br>${escapeHtml(COPY_LINK)}</p>`,
    `<p>${escapeHtml(HOW_LONG)}</p>`,
    `<p>${escapeHtml(EACH_TIME)}</p>`,
    `<p style="color: #666666; font-size: 12px;">${escapeHtml(input.postalAddress)}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

  return { subject, text, html };
}
