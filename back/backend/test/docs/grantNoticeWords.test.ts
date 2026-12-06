/**
 * The words on the Guardian's notice by email that the public page, the two runbooks, the settings
 * example and three comments must say, word for word, and the earlier words that said more than
 * the code does: one change of address keeps the address it replaced told, not two; the email to
 * the replaced address is waited for while it is on its way; the link's doors answer any origin,
 * and behind the website's proxy every reader shares one bucket; the outbox holds the link's token
 * while the email waits or after it failed.
 *
 * Each file is read as text and its line breaks folded, so a sentence wrapped anew still matches.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/** This file is back/backend/test/docs; the repository's root is four levels up. */
const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const BACKEND = join(ROOT, "back", "backend");

/** A markdown file's words: every run of white space folded to one space. */
function prose(...path: string[]): string {
  return readFileSync(join(ROOT, ...path), "utf8").replace(/\s+/g, " ");
}

/** A source file's or the settings example's words: each line's comment marker (`*`, `#` or `//`)
 *  dropped, then every run of white space folded to one space. */
function commented(...path: string[]): string {
  return readFileSync(join(BACKEND, ...path), "utf8")
    .split("\n")
    .map((line) => line.replace(/^\s*(?:\/\*\*|\*\/|\*|#|\/\/)?\s?/, ""))
    .join(" ")
    .replace(/\s+/g, " ");
}

describe("the public page (docs/src/content/docs/live/guardian.md)", () => {
  const page = () => prose("docs", "src", "content", "docs", "live", "guardian.md");

  test("a new address: one change keeps the replaced address told, and a second one keeps the first", () => {
    expect(page()).toContain(
      "- **A new address.** The address it replaces is told too, for seven days. Change it on a Monday: a grant asked for that Wednesday is told to both. So one change of address does not cut off the address you had. If it is changed again within those seven days, the address that stays told is the one from before the first change.",
    );
    expect(page()).not.toContain("cannot silence your earlier address");
  });
});

describe("the legal-body runbook (back/docs/runbooks/legal-body-check.md)", () => {
  const runbook = () => prose("back", "docs", "runbooks", "legal-body-check.md");

  test.each([
    [
      "the replaced address's email at the doors",
      "The row for the replaced address is waited for while it is `pending` (409 `grant_notice_pending`); one that failed for good does not hold the doors.",
    ],
    [
      "an adoption of a cancelled draft",
      "An adoption already signed for it leads nowhere: the link door refuses an abandoned order, so no legal body is created for it.",
    ],
    [
      "where the page is served",
      "**Where the page is served, and how it reaches the doors.** The email's link is built on `PUBLIC_APP_URL`: it must be the website's own address. The three doors answer any origin (`Access-Control-Allow-Origin: *`, as the public lookups do): they take no session and no cookie, only the token in the body. Set the website's `NEXT_PUBLIC_PUBLIC_API_ORIGIN` to the API's own origin, as for the public reads: the browser then calls the API itself and each reader spends a bucket of their own. Without it the page calls through the website's `/backend` proxy and every reader shares one bucket: one caller sending a request every 6 seconds then keeps every Guardian's page at 429, the cancel included. A production deployment that serves the Charter must not run that way. After a deploy, from any machine (it spends one token of the budget):",
    ],
    [
      "the check after a deploy",
      '# HTTP/1.1 404 ..., access-control-allow-origin: *, and "code":"notice_not_found"',
    ],
    [
      "a second change, and the budget of changes",
      "A second change inside those seven days keeps the oldest replaced address and moves the end to seven days from the new change. The address replaced by that second change is then no longer told. A change (not a first recording, not the same address again) also spends a budget of its own, three in a burst and one more every hour per Guardian: an empty one is 429 `guardian_email_too_many_changes`.",
    ],
    [
      "a draft already adopted, at the view",
      "For a draft already adopted, `ready` is true and the message door serves with no new notice.",
    ],
    [
      "who to write to after a report",
      "2. **Reach the Guardian**, the same day: at the recorded address and, while the record still holds one, at the replaced address too (inside its seven days it got the same link, and the report may have come from it; the recorded address may not be the Guardian's), and through the identity record",
    ],
    [
      "the read door's grant",
      "A link of kind `signature` shows the grant as it was asked for; `changedAt` and `grant.revokedAt` say whether the Guardian changed it since.",
    ],
  ])("%s", (_what, words) => {
    expect(runbook()).toContain(words);
  });

  test("the earlier words are gone", () => {
    for (const words of [
      "binds nothing",
      "The row for the replaced address is never waited for.",
      "doors answer CORS for `WEB_ORIGIN` only",
      "access-control-allow-origin: <WEB_ORIGIN>",
    ])
      expect(runbook(), words).not.toContain(words);
  });
});

describe("the email runbook (back/docs/runbooks/email.md)", () => {
  const runbook = () => prose("back", "docs", "runbooks", "email.md");

  test("the replaced address's row is waited for while pending, and the console sender's line holds the token", () => {
    expect(runbook()).toContain(
      "The row for the replaced address has a key that ends `:previous`, and the adoption doors wait for it only while it is `pending`.",
    );
    expect(runbook()).toContain(
      "On a deployment with the console sender and `EMAIL_CONSOLE_SHOW_BODY`, the `email_console` line prints the text body, the token with it: set it on a test deployment only. Never copy a notice's body out of the outbox, and never print it.",
    );
    expect(runbook()).not.toContain("`:previous`, and nothing waits for it");
  });
});

describe("the settings example and the comments", () => {
  test(".env.example names the email system's three settings", () => {
    expect(commented(".env.example")).toContain(
      "(PUBLIC_APP_URL, EMAIL_FROM, EMAIL_POSTAL_ADDRESS; the console sender is enough)",
    );
    expect(commented(".env.example")).not.toContain("(PUBLIC_APP_URL and the settings above;");
  });

  test("the links' table and repository say where the token is kept, and the link module what an adoption of a cancelled draft does", () => {
    expect(commented("src", "persistence", "db.ts")).toContain(
      "The token is not kept in this table: it lives in the email's body, which the outbox holds while the email waits or after it failed and clears once sent, and after the `#` of the link. This table keeps its SHA-256 only, so a raw token (43 characters of base64url) can never be stored here by mistake: the key is 64 lower-case hex characters.",
    );
    expect(commented("src", "persistence", "grantNoticeLinkRepository.ts")).toContain(
      "The table keeps its SHA-256 only (`grantNoticeTokenHash`), so this table alone lets no one act with a link (the outbox holds the email's body, and so the token, while the email waits or after it failed), and a token is found again only by hashing the one a page posts.",
    );
    // A list item of the module's header, so it ends with the list's semicolon.
    expect(commented("src", "legalBody", "grantNoticeLink.ts")).toContain(
      "An adoption already signed for it leads nowhere: the link door refuses an abandoned order, so no legal body is created for it;",
    );
    for (const [file, words] of [
      [["src", "persistence", "db.ts"], "The token itself is never stored"],
      [["src", "persistence", "grantNoticeLinkRepository.ts"], "whoever reads the database"],
      [["src", "legalBody", "grantNoticeLink.ts"], "binds nothing"],
    ] as const)
      expect(commented(...file), words).not.toContain(words);
  });
});
