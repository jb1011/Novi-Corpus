/**
 * The Guardian's notice has one public page on the docs site, at the address the identity-link
 * email already names (`policies/guardian-notice`). Its body is one status line, a blank line, then
 * the notice the server serves, character for character: the page and the public door
 * (`GET /legal-bodies/texts/guardian-notice`) show the same text, so a new version of the notice
 * fails here until the page follows.
 *
 * Read as text, like `test/api/legalBodyInterfaceTypes.test.ts` reads the website's files: the docs
 * site is its own package.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { GUARDIAN_NOTICE_URL } from "../../src/email/templates/identityLink";
import { servedGuardianNotice } from "../../src/legalBody/guardianScope";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";

/** The page, found from this file: back/backend/test/docs, up to the docs site's pages. */
const PAGE = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "docs",
  "src",
  "content",
  "docs",
  "policies",
  "guardian-notice.md",
);

/** The status line above the notice, while the notice is a draft. */
const STATUS_LINE =
  "Draft, December 2026. This is the notice the production service shows a Guardian. The production service is not open yet, and this text can change before it opens.";

/** The page split at the end of its front matter. */
function pageParts(): { frontMatter: string; body: string } {
  const page = readFileSync(PAGE, "utf8");
  const end = /^---\n[\s\S]*?\n---\n/.exec(page);
  expect(end, "the page opens with its front matter").not.toBeNull();
  const frontMatter = (end as RegExpExecArray)[0];
  return { frontMatter, body: page.slice(frontMatter.length) };
}

/** The notice the server serves where it shows one. */
function servedText(): string {
  const notice = servedGuardianNotice({ notice: true });
  expect(notice).not.toBeNull();
  return (notice as NonNullable<typeof notice>).text;
}

test("the page's body is the status line, a blank line, then the served notice, character for character", () => {
  const { body } = pageParts();
  expect(body).toBe(`\n${STATUS_LINE}\n\n${servedText()}`);
});

test("the served notice is the notice's own text, with nothing filled in", () => {
  expect(servedText()).toBe(GUARDIAN_PRIVACY_NOTICE.template);
  expect(servedText()).toBe(GUARDIAN_PRIVACY_NOTICE.render({}));
});

test("the status line says draft exactly while the served notice is a draft", () => {
  expect(STATUS_LINE.startsWith("Draft, ")).toBe(GUARDIAN_PRIVACY_NOTICE.status === "draft");
});

test("the page's front matter holds what the docs site's check asks, and it is the address the identity-link email names", () => {
  const { frontMatter } = pageParts();
  for (const key of ["title", "description", "section", "register", "reviewed"])
    expect(frontMatter, key).toMatch(new RegExp(`\\n${key}: \\S`));
  expect(GUARDIAN_NOTICE_URL).toBe("https://docs.novicorpus.com/policies/guardian-notice/");
  expect(PAGE.endsWith(join("policies", "guardian-notice.md"))).toBe(true);
});
