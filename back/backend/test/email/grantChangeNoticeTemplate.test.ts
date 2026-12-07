/**
 * The words of the notice sent when the Guardian narrows or revokes a grant
 * (`src/email/templates/grantChangeNotice.ts`): what changed and when, the version revoked by its
 * digest or the version made by its Schedule A, what the public record shows from then, the pot's
 * paragraph when a pot was noted, and what the link does. Pinned character for character, in text
 * and in HTML, with and without the pot's paragraph, on the fixtures' company and grant `A`
 * narrowed into `Y`.
 *
 * Every name and address here is an invention; the token is made up, of the token's shape.
 */
import { describe, expect, test } from "vitest";
import {
  GRANT_NARROWED_NOTICE_SUBJECT,
  GRANT_REVOKED_NOTICE_SUBJECT,
  type GrantChangeNoticeInput,
  POT_AFTER_NARROWING,
  POT_AFTER_REVOCATION,
  changeTimeWords,
  grantChangeNoticeEmail,
  grantChangeNoticeIdempotencyKey,
} from "../../src/email/templates/grantChangeNotice";
import { type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import { A } from "../helpers/grantFixtures";

/** Grant A narrowed: only counterparties with an active legal body. */
const Y: GrantChoices = { ...A, counterparties: "active_legal_body" };

/** Grant `Y` as version 2 of grant 1, as the Charter states it in its Schedule A: written out. */
const SCHEDULE_A_OF_Y2 = `Grant 1, version 2. Digest 0xe6f8b2e2ce25a41de840db20aaf3914cf6312f689417fc480603e4577801d950. In force from the time stated in section 5.3(a) until revoked. Counterparties: only a party whose own legal body reads active in Novi Corpus's record at the time of the act.

Acts of section 5.2:

- (a) entering agreements for services the Company provides: the agent alone, up to USD 2,000 per agreement; above that amount, only with the Guardian Wallet's signature beside the agent's;
- (b) accepting engagements: the agent alone, up to USD 2,000 per engagement; above that amount, only with the Guardian Wallet's signature beside the agent's;
- (c) issuing invoices in the Company's name: the agent alone, up to USD 2,000 per invoice, payable only to the wallet named in Schedule B; above that amount, not allowed;
- (d) receiving payment to the wallet named in Schedule B: allowed;
- (e) buying goods or services: the agent alone, up to USD 200 per purchase and USD 1,000 per thirty days; above those amounts, only with the Guardian Wallet's signature beside the agent's;
- (f) paying: the agent alone, up to USD 200 per payment and USD 1,000 per thirty days; above those amounts, not allowed;
- (g) engaging a contractor for work: the agent alone, up to USD 500 per engagement and USD 1,000 per thirty days; above those amounts, only with the Guardian Wallet's signature beside the agent's.

Acts of section 5.6:

- (h) employing a person: not allowed;
- (i) borrowing: not allowed;
- (j) guaranteeing anyone's obligation: not allowed;
- (k) transferring or encumbering the Company's property, other than paying within this grant: only with the Guardian Wallet's signature beside the agent's.

Amounts are in US dollars (USD); one USDC counts as one US dollar (section 5.2). Every limit in this grant is declared (section 5.5): nothing of Novi Corpus's stops the agent from exceeding it.`;

/** Grant A's digest, as version 1 of grant 1. */
const DIGEST_OF_A1 = "0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1";

/** 2026-12-05T14:03:27Z: the change's own second. */
const CHANGED_AT = Date.UTC(2026, 11, 5, 14, 3, 27) / 1000;
const LINK =
  "https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const POT_PAGE = "https://www.example.com/legal-body";
const POSTAL = "1 Example Street, Suite 100, Dover, DE 19901, USA";

const REVOKED: GrantChangeNoticeInput = {
  kind: "revoked",
  legalName: "Example Holdings LLC",
  changedAt: CHANGED_AT,
  grantNumber: 1,
  fromVersion: 1,
  fromDigest: DIGEST_OF_A1,
  potPage: null,
  link: LINK,
  postalAddress: POSTAL,
};
const NARROWED: GrantChangeNoticeInput = {
  kind: "narrowed",
  legalName: "Example Holdings LLC",
  changedAt: CHANGED_AT,
  fromVersion: 1,
  toVersion: 2,
  scheduleA: SCHEDULE_A_OF_Y2,
  potPage: null,
  link: LINK,
  postalAddress: POSTAL,
};

/** The two texts' common end: from "If this was you" to the postal address. */
const TEXT_END = `If this was you, you have nothing else to do here.

If this was not you, someone else can sign with your Guardian Wallet. Tell Novi Corpus from this page:
https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE
If the link does not open, copy this link into your browser.

The link works for 30 days.

Novi Corpus sends this notice each time a grant is narrowed or revoked with your Guardian Wallet. It is not a marketing email and has no unsubscribe link.

1 Example Street, Suite 100, Dover, DE 19901, USA
`;

const REVOKED_TEXT = `Hello,

The grant of the agent of Example Holdings LLC was revoked on December 5, 2026 at 14:03 UTC, with your Guardian Wallet's signature.

Grant 1, version 1. Digest 0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1.

From that time Novi Corpus's public record shows the grant as revoked. The revocation does not undo an act that was within the grant when it was made. Giving the agent authority again is an amendment of the Charter under its section 5.3(b).

${TEXT_END}`;

const REVOKED_TEXT_WITH_POT = `Hello,

The grant of the agent of Example Holdings LLC was revoked on December 5, 2026 at 14:03 UTC, with your Guardian Wallet's signature.

Grant 1, version 1. Digest 0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1.

From that time Novi Corpus's public record shows the grant as revoked. The revocation does not undo an act that was within the grant when it was made. Giving the agent authority again is an amendment of the Charter under its section 5.3(b).

A company pot was noted for this legal body. Revoking the grant does not stop the pot's allowance. If the allowance is still on, stop the allowance too, from the legal body's page:
https://www.example.com/legal-body

${TEXT_END}`;

const NARROWED_TEXT = `Hello,

The grant of the agent of Example Holdings LLC was narrowed on December 5, 2026 at 14:03 UTC, with your Guardian Wallet's signature, from version 1 to version 2.

The grant now reads:
${SCHEDULE_A_OF_Y2}

From that time Novi Corpus's public record shows this version. The narrowing does not undo an act that was within the grant when it was made. Widening the grant again is an amendment of the Charter under its section 5.3(b).

${TEXT_END}`;

const NARROWED_TEXT_WITH_POT = `Hello,

The grant of the agent of Example Holdings LLC was narrowed on December 5, 2026 at 14:03 UTC, with your Guardian Wallet's signature, from version 1 to version 2.

The grant now reads:
${SCHEDULE_A_OF_Y2}

From that time Novi Corpus's public record shows this version. The narrowing does not undo an act that was within the grant when it was made. Widening the grant again is an amendment of the Charter under its section 5.3(b).

A company pot was noted for this legal body. Narrowing the grant does not change the pot's allowance. If the pot's ceiling is above what the grant now allows, change the allowance too, from the legal body's page:
https://www.example.com/legal-body

${TEXT_END}`;

const HTML_HEAD = (subject: string) => `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${subject}</title></head>
<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">
<p>Hello,</p>`;

const HTML_END = `<p>If this was you, you have nothing else to do here.</p>
<p>If this was not you, someone else can sign with your Guardian Wallet. Tell Novi Corpus from this page:<br><a href="https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE">https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE</a><br>If the link does not open, copy this link into your browser.</p>
<p>The link works for 30 days.</p>
<p>Novi Corpus sends this notice each time a grant is narrowed or revoked with your Guardian Wallet. It is not a marketing email and has no unsubscribe link.</p>
<p style="color: #666666; font-size: 12px;">1 Example Street, Suite 100, Dover, DE 19901, USA</p>
</body>
</html>
`;

const REVOKED_HTML = `${HTML_HEAD("A grant of your agent was revoked with your Guardian Wallet")}
<p>The grant of the agent of Example Holdings LLC was revoked on December 5, 2026 at 14:03 UTC, with your Guardian Wallet&#39;s signature.</p>
<p>Grant 1, version 1. Digest 0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1.</p>
<p>From that time Novi Corpus&#39;s public record shows the grant as revoked. The revocation does not undo an act that was within the grant when it was made. Giving the agent authority again is an amendment of the Charter under its section 5.3(b).</p>
${HTML_END}`;

const REVOKED_HTML_WITH_POT = `${HTML_HEAD("A grant of your agent was revoked with your Guardian Wallet")}
<p>The grant of the agent of Example Holdings LLC was revoked on December 5, 2026 at 14:03 UTC, with your Guardian Wallet&#39;s signature.</p>
<p>Grant 1, version 1. Digest 0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1.</p>
<p>From that time Novi Corpus&#39;s public record shows the grant as revoked. The revocation does not undo an act that was within the grant when it was made. Giving the agent authority again is an amendment of the Charter under its section 5.3(b).</p>
<p>A company pot was noted for this legal body. Revoking the grant does not stop the pot&#39;s allowance. If the allowance is still on, stop the allowance too, from the legal body&#39;s page:<br><a href="https://www.example.com/legal-body">https://www.example.com/legal-body</a></p>
${HTML_END}`;

/** The Schedule A of `Y` as the HTML carries it: escaped, its lines kept. */
const SCHEDULE_A_OF_Y2_HTML = SCHEDULE_A_OF_Y2.replaceAll("'", "&#39;");

const NARROWED_HTML = `${HTML_HEAD("A grant of your agent was narrowed with your Guardian Wallet")}
<p>The grant of the agent of Example Holdings LLC was narrowed on December 5, 2026 at 14:03 UTC, with your Guardian Wallet&#39;s signature, from version 1 to version 2.</p>
<p>The grant now reads:</p>
<pre style="font-family: Arial, Helvetica, sans-serif; white-space: pre-wrap;">${SCHEDULE_A_OF_Y2_HTML}</pre>
<p>From that time Novi Corpus&#39;s public record shows this version. The narrowing does not undo an act that was within the grant when it was made. Widening the grant again is an amendment of the Charter under its section 5.3(b).</p>
${HTML_END}`;

const NARROWED_HTML_WITH_POT = `${HTML_HEAD("A grant of your agent was narrowed with your Guardian Wallet")}
<p>The grant of the agent of Example Holdings LLC was narrowed on December 5, 2026 at 14:03 UTC, with your Guardian Wallet&#39;s signature, from version 1 to version 2.</p>
<p>The grant now reads:</p>
<pre style="font-family: Arial, Helvetica, sans-serif; white-space: pre-wrap;">${SCHEDULE_A_OF_Y2_HTML}</pre>
<p>From that time Novi Corpus&#39;s public record shows this version. The narrowing does not undo an act that was within the grant when it was made. Widening the grant again is an amendment of the Charter under its section 5.3(b).</p>
<p>A company pot was noted for this legal body. Narrowing the grant does not change the pot&#39;s allowance. If the pot&#39;s ceiling is above what the grant now allows, change the allowance too, from the legal body&#39;s page:<br><a href="https://www.example.com/legal-body">https://www.example.com/legal-body</a></p>
${HTML_END}`;

describe("the fixtures", () => {
  test("the Schedule A is Y's as version 2 of grant 1, and the digest A's as version 1, as the grant writes them", () => {
    expect(buildGrant(Y, { number: 1, version: 2 }).scheduleA).toBe(SCHEDULE_A_OF_Y2);
    expect(buildGrant(A, { number: 1, version: 1 }).digest).toBe(DIGEST_OF_A1);
  });
});

describe("the subjects, character for character: no name and no company", () => {
  test("revoked and narrowed", () => {
    expect(GRANT_REVOKED_NOTICE_SUBJECT).toBe(
      "A grant of your agent was revoked with your Guardian Wallet",
    );
    expect(GRANT_NARROWED_NOTICE_SUBJECT).toBe(
      "A grant of your agent was narrowed with your Guardian Wallet",
    );
    expect(grantChangeNoticeEmail(REVOKED).subject).toBe(GRANT_REVOKED_NOTICE_SUBJECT);
    expect(grantChangeNoticeEmail(NARROWED).subject).toBe(GRANT_NARROWED_NOTICE_SUBJECT);
    for (const input of [REVOKED, NARROWED])
      expect(grantChangeNoticeEmail(input).subject).not.toContain(input.legalName);
  });
});

describe("the pot's two sentences, character for character", () => {
  test("after a revocation, and after a narrowing", () => {
    expect(POT_AFTER_REVOCATION).toBe(
      "A company pot was noted for this legal body. Revoking the grant does not stop the pot's allowance. If the allowance is still on, stop the allowance too, from the legal body's page:",
    );
    expect(POT_AFTER_NARROWING).toBe(
      "A company pot was noted for this legal body. Narrowing the grant does not change the pot's allowance. If the pot's ceiling is above what the grant now allows, change the allowance too, from the legal body's page:",
    );
  });
});

describe("the revocation's words", () => {
  test("the text, character for character, without the pot's paragraph", () => {
    expect(grantChangeNoticeEmail(REVOKED).text).toBe(REVOKED_TEXT);
  });

  test("the HTML, character for character, without the pot's paragraph: the same words", () => {
    expect(grantChangeNoticeEmail(REVOKED).html).toBe(REVOKED_HTML);
  });

  test("the text, character for character, with the pot's paragraph and the legal body's page", () => {
    expect(grantChangeNoticeEmail({ ...REVOKED, potPage: POT_PAGE }).text).toBe(
      REVOKED_TEXT_WITH_POT,
    );
  });

  test("the HTML, character for character, with the pot's paragraph and the legal body's page", () => {
    expect(grantChangeNoticeEmail({ ...REVOKED, potPage: POT_PAGE }).html).toBe(
      REVOKED_HTML_WITH_POT,
    );
  });
});

describe("the narrowing's words", () => {
  test("the text, character for character, without the pot's paragraph: the new version's Schedule A, whole", () => {
    expect(grantChangeNoticeEmail(NARROWED).text).toBe(NARROWED_TEXT);
  });

  test("the HTML, character for character, without the pot's paragraph: the same words", () => {
    expect(grantChangeNoticeEmail(NARROWED).html).toBe(NARROWED_HTML);
  });

  test("the text, character for character, with the pot's paragraph and the legal body's page", () => {
    expect(grantChangeNoticeEmail({ ...NARROWED, potPage: POT_PAGE }).text).toBe(
      NARROWED_TEXT_WITH_POT,
    );
  });

  test("the HTML, character for character, with the pot's paragraph and the legal body's page", () => {
    expect(grantChangeNoticeEmail({ ...NARROWED, potPage: POT_PAGE }).html).toBe(
      NARROWED_HTML_WITH_POT,
    );
  });
});

describe("every version of both notices", () => {
  const all = [REVOKED, NARROWED].flatMap((input) => [
    input,
    { ...input, potPage: POT_PAGE } as GrantChangeNoticeInput,
  ]);

  test.each(all.flatMap((input) => (["text", "html"] as const).map((part) => [input, part])))(
    "is ASCII (so no em dash), with no placeholder left and none of the words the product never uses (%#)",
    (input, part) => {
      const body = grantChangeNoticeEmail(input as GrantChangeNoticeInput)[part as "text" | "html"];
      expect(/^[\x20-\x7e\n]*$/.test(body), "ASCII only").toBe(true);
      expect(body).not.toContain("manager");
      expect(body).not.toContain("enforced");
      expect(body).not.toMatch(/\{[a-zA-Z]+\}/);
    },
  );

  test("the HTML escapes every value it is given; the text holds them as they are", () => {
    const odd = {
      legalName: 'Smith & "Sons" <Holdings> LLC',
      link: 'https://www.example.com/legal-body/notice#t="><script>',
      potPage: "https://www.example.com/legal-body?<x>",
      postalAddress: "1 <Main> Street & Co",
    };
    const revoked = grantChangeNoticeEmail({ ...REVOKED, ...odd, fromDigest: "0x<b>" });
    const narrowed = grantChangeNoticeEmail({
      ...NARROWED,
      ...odd,
      scheduleA: "Grant 1, version 2. <b>bold</b> & more",
    });
    for (const email of [revoked, narrowed]) {
      expect(email.html).toContain(
        "agent of Smith &amp; &quot;Sons&quot; &lt;Holdings&gt; LLC was",
      );
      expect(email.html).toContain(
        '<a href="https://www.example.com/legal-body/notice#t=&quot;&gt;&lt;script&gt;">',
      );
      expect(email.html).toContain('<a href="https://www.example.com/legal-body?&lt;x&gt;">');
      expect(email.html).toContain("1 &lt;Main&gt; Street &amp; Co</p>");
      for (const raw of ["<Holdings>", "<b>", "<script>", "<Main>", '"Sons"', "<x>"])
        expect(email.html).not.toContain(raw);
      expect(email.text).toContain('agent of Smith & "Sons" <Holdings> LLC was ');
    }
    expect(revoked.html).toContain("Digest 0x&lt;b&gt;.</p>");
    expect(narrowed.html).toContain("Grant 1, version 2. &lt;b&gt;bold&lt;/b&gt; &amp; more</pre>");
  });
});

describe("the change's time, in UTC, to the minute", () => {
  test("a fixed second: the month in English, the day with no leading zero, the time on 24 hours", () => {
    expect(changeTimeWords(CHANGED_AT)).toBe("December 5, 2026 at 14:03 UTC");
    // 2027-01-09T09:05:59Z: the minute the second falls in, the hour on two digits.
    expect(changeTimeWords(Date.UTC(2027, 0, 9, 9, 5, 59) / 1000)).toBe(
      "January 9, 2027 at 09:05 UTC",
    );
    // 2026-12-31T23:59:59Z, and the next second.
    expect(changeTimeWords(Date.UTC(2026, 11, 31, 23, 59, 59) / 1000)).toBe(
      "December 31, 2026 at 23:59 UTC",
    );
    expect(changeTimeWords(Date.UTC(2027, 0, 1, 0, 0, 0) / 1000)).toBe(
      "January 1, 2027 at 00:00 UTC",
    );
  });

  test.each([1.5, -1, Number.NaN])("a time of %s is a bug in the caller", (at) => {
    expect(() => changeTimeWords(at)).toThrow(/whole unix seconds/);
  });
});

describe("the notice's key", () => {
  const PUBLIC_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

  test("one per change: the public id, the grant's number and the version changed", () => {
    expect(grantChangeNoticeIdempotencyKey(PUBLIC_ID, 1, 1)).toBe(
      `grant_change_notice:${PUBLIC_ID}:1:1`,
    );
    expect(grantChangeNoticeIdempotencyKey(PUBLIC_ID, 1, 3, "current")).toBe(
      `grant_change_notice:${PUBLIC_ID}:1:3`,
    );
  });

  test("the previous address's copy, inside its seven days", () => {
    expect(grantChangeNoticeIdempotencyKey(PUBLIC_ID, 1, 2, "previous")).toBe(
      `grant_change_notice:${PUBLIC_ID}:1:2:previous`,
    );
  });

  test.each([0, -1, 1.5, Number.NaN])("a number or version of %s is a bug in the caller", (n) => {
    expect(() => grantChangeNoticeIdempotencyKey(PUBLIC_ID, n, 1)).toThrow(/whole number/);
    expect(() => grantChangeNoticeIdempotencyKey(PUBLIC_ID, 1, n)).toThrow(/whole number/);
  });

  test("an empty public id is a bug in the caller", () => {
    expect(() => grantChangeNoticeIdempotencyKey("", 1, 1)).toThrow(/public id/);
  });
});
