/**
 * The words of the notice sent before a grant is served for the Guardian Wallet's signature
 * (`src/email/templates/grantSignatureNotice.ts`): a grant was asked for, nothing is in force yet,
 * it can be within minutes, the grant as the Charter states it, and what the link does. Pinned
 * character for character, in text and in HTML, on the fixtures' company and grant `A`.
 *
 * Every name and address here is an invention; the token is made up, of the token's shape.
 */
import { describe, expect, test } from "vitest";
import {
  GRANT_SIGNATURE_NOTICE_SUBJECT,
  grantSignatureNoticeEmail,
  grantSignatureNoticeIdempotencyKey,
} from "../../src/email/templates/grantSignatureNotice";
import { buildGrant } from "../../src/legalBody/grant";
import { A } from "../helpers/grantFixtures";

/** Grant `A`, number 1, version 1, as the Charter states it in its Schedule A: written out. */
const SCHEDULE_A_OF_A = `Grant 1, version 1. Digest 0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1. In force from the time stated in section 5.3(a) until revoked. Counterparties: anyone.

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

const LINK =
  "https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const INPUT = {
  legalName: "Example Holdings LLC",
  scheduleA: SCHEDULE_A_OF_A,
  link: LINK,
  postalAddress: "1 Example Street, Suite 100, Dover, DE 19901, USA",
};

const EXPECTED_TEXT = `Hello,

Someone signed in to Novi Corpus with your Guardian Wallet and asked to give an agent authority to act for Example Holdings LLC.

Nothing is in force yet. The grant comes into force only when the Guardian Wallet signs the adoption and the legal body is then created. Both can happen within minutes of this email.

The grant that was asked for:
${SCHEDULE_A_OF_A}

If this was you, you have nothing to do here.

If this was not you, open this page now:
https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE
If the link does not open, copy this link into your browser.

The page shows where the request stands. Until the creation of the legal body starts, the page lets you cancel the request. Once the legal body is created, only the Guardian Wallet's signature can revoke the grant: the page shows how, and lets you tell Novi Corpus if you cannot sign.

The link works for 30 days. Anyone who holds it can cancel the request, so do not forward this email.

Novi Corpus sends this notice each time a grant is asked for with your Guardian Wallet. It is not a marketing email and has no unsubscribe link.

1 Example Street, Suite 100, Dover, DE 19901, USA
`;

/** The Schedule A of `A` as the HTML carries it: escaped, its lines kept. */
const SCHEDULE_A_OF_A_HTML = SCHEDULE_A_OF_A.replaceAll("'", "&#39;");

const EXPECTED_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>A grant of authority to an agent was asked for with your Guardian Wallet</title></head>
<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">
<p>Hello,</p>
<p>Someone signed in to Novi Corpus with your Guardian Wallet and asked to give an agent authority to act for Example Holdings LLC.</p>
<p>Nothing is in force yet. The grant comes into force only when the Guardian Wallet signs the adoption and the legal body is then created. Both can happen within minutes of this email.</p>
<p>The grant that was asked for:</p>
<pre style="font-family: Arial, Helvetica, sans-serif; white-space: pre-wrap;">${SCHEDULE_A_OF_A_HTML}</pre>
<p>If this was you, you have nothing to do here.</p>
<p>If this was not you, open this page now:<br><a href="https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE">https://www.example.com/legal-body/notice#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE</a><br>If the link does not open, copy this link into your browser.</p>
<p>The page shows where the request stands. Until the creation of the legal body starts, the page lets you cancel the request. Once the legal body is created, only the Guardian Wallet&#39;s signature can revoke the grant: the page shows how, and lets you tell Novi Corpus if you cannot sign.</p>
<p>The link works for 30 days. Anyone who holds it can cancel the request, so do not forward this email.</p>
<p>Novi Corpus sends this notice each time a grant is asked for with your Guardian Wallet. It is not a marketing email and has no unsubscribe link.</p>
<p style="color: #666666; font-size: 12px;">1 Example Street, Suite 100, Dover, DE 19901, USA</p>
</body>
</html>
`;

describe("the notice's words", () => {
  const email = grantSignatureNoticeEmail(INPUT);

  test("the fixture's Schedule A is grant A's, as the grant writes it", () => {
    expect(buildGrant(A, { number: 1, version: 1 }).scheduleA).toBe(SCHEDULE_A_OF_A);
  });

  test("the subject, character for character: no name and no company", () => {
    expect(GRANT_SIGNATURE_NOTICE_SUBJECT).toBe(
      "A grant of authority to an agent was asked for with your Guardian Wallet",
    );
    expect(email.subject).toBe(GRANT_SIGNATURE_NOTICE_SUBJECT);
    expect(email.subject).not.toContain(INPUT.legalName);
  });

  test("the text, character for character", () => {
    expect(email.text).toBe(EXPECTED_TEXT);
  });

  test("the HTML, character for character: the same words", () => {
    expect(email.html).toBe(EXPECTED_HTML);
  });

  test.each(["text", "html"] as const)(
    "the %s version is ASCII (so no em dash), with no placeholder left and none of the words the product never uses",
    (part) => {
      const body = email[part];
      expect(/^[\x20-\x7e\n]*$/.test(body), "ASCII only").toBe(true);
      expect(body).not.toContain("manager");
      expect(body).not.toContain("enforced");
      expect(body).not.toMatch(/\{[a-zA-Z]+\}/);
    },
  );

  test("the HTML escapes every value it is given; the text holds them as they are", () => {
    const odd = grantSignatureNoticeEmail({
      legalName: 'Smith & "Sons" <Holdings> LLC',
      scheduleA: "Grant 1, version 1. <b>bold</b> & more",
      link: 'https://www.example.com/legal-body/notice#t="><script>',
      postalAddress: "1 <Main> Street & Co",
    });
    expect(odd.html).toContain("act for Smith &amp; &quot;Sons&quot; &lt;Holdings&gt; LLC.</p>");
    expect(odd.html).toContain("Grant 1, version 1. &lt;b&gt;bold&lt;/b&gt; &amp; more</pre>");
    expect(odd.html).toContain(
      '<a href="https://www.example.com/legal-body/notice#t=&quot;&gt;&lt;script&gt;">',
    );
    expect(odd.html).toContain("1 &lt;Main&gt; Street &amp; Co</p>");
    for (const raw of ["<Holdings>", "<b>", "<script>", "<Main>", '"Sons"'])
      expect(odd.html).not.toContain(raw);
    expect(odd.text).toContain('act for Smith & "Sons" <Holdings> LLC.\n');
    expect(odd.subject).toBe(GRANT_SIGNATURE_NOTICE_SUBJECT);
  });
});

describe("the notice's key", () => {
  const PUBLIC_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

  test("one per order and per recorded address: the public id and the address's version", () => {
    expect(grantSignatureNoticeIdempotencyKey(PUBLIC_ID, 1)).toBe(
      `grant_signature_notice:${PUBLIC_ID}:1`,
    );
    expect(grantSignatureNoticeIdempotencyKey(PUBLIC_ID, 3, "current")).toBe(
      `grant_signature_notice:${PUBLIC_ID}:3`,
    );
  });

  test("the previous address's copy, inside its seven days, under the same version", () => {
    expect(grantSignatureNoticeIdempotencyKey(PUBLIC_ID, 2, "previous")).toBe(
      `grant_signature_notice:${PUBLIC_ID}:2:previous`,
    );
  });

  test.each([0, -1, 1.5, Number.NaN])("a version of %s is a bug in the caller", (version) => {
    expect(() => grantSignatureNoticeIdempotencyKey(PUBLIC_ID, version)).toThrow(/whole number/);
  });

  test("an empty public id is a bug in the caller", () => {
    expect(() => grantSignatureNoticeIdempotencyKey("", 1)).toThrow(/public id/);
  });
});
