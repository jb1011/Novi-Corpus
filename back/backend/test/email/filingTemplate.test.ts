/**
 * The filing email's words (`src/email/templates/filingLanded.ts`): the guardian learns that the
 * State filed their company, under which name and number, on which day, and where to finish the
 * agent's legal body. Every name and number here is an invention.
 */
import { describe, expect, test, vi } from "vitest";

// West of UTC, before the template builds its formatter: a day read in the machine's own zone
// would print the day before, so the test holds the UTC day (a UTC or European machine would not).
vi.hoisted(() => {
  process.env.TZ = "America/Denver";
});
import {
  FILING_LANDED_SUBJECT,
  filingLandedEmail,
  filingLandedIdempotencyKey,
} from "../../src/email/templates/filingLanded";

const INPUT = {
  firstName: "Avery",
  legalName: "Example Holdings LLC",
  filingNumber: "2027-000123456",
  // 12 January 2027, 00:00 UTC: how `filingDateToUnix` stores a filing date.
  filedAt: Date.UTC(2027, 0, 12) / 1000,
  link: "https://www.example.com/legal-body",
  postalAddress: "1 Example Street, Suite 100, Dover, DE 19901, USA",
};

describe("the filing email's words", () => {
  const email = filingLandedEmail(INPUT);

  test("the subject names no company: a sent row keeps its subject, and a name can be a person's", () => {
    expect(email.subject).toBe(FILING_LANDED_SUBJECT);
    expect(email.subject).toBe("Your company is filed");
    expect(email.subject).not.toContain(INPUT.legalName);
  });

  test.each(["text", "html"] as const)(
    "the %s version names the person, the company, its number, its day, the link and the postal address",
    (part) => {
      const body = email[part];
      expect(body).toContain("Avery");
      expect(body).toContain("Example Holdings LLC");
      expect(body).toContain("2027-000123456");
      expect(body).toContain("January 12, 2027");
      expect(body).toContain("https://www.example.com/legal-body");
      expect(body).toContain("1 Example Street, Suite 100, Dover, DE 19901, USA");
      expect(body).toContain("State of Wyoming");
      expect(body).toContain(
        part === "text"
          ? "Your company's EIN comes from the IRS later. You do not need it to finish your agent's legal body."
          : "You do not need it to finish your agent&#39;s legal body.",
      );
    },
  );

  test("without a filing day the email names none, and says the rest", () => {
    const noDay = filingLandedEmail({ ...INPUT, filedAt: null });
    expect(noDay.text).toContain(
      "The State of Wyoming filed your company, Example Holdings LLC. Its filing number is 2027-000123456.",
    );
    expect(noDay.text).not.toMatch(/Example Holdings LLC, on /);
  });

  test("a blank first name greets without one", () => {
    expect(filingLandedEmail({ ...INPUT, firstName: "  " }).text.startsWith("Hello,\n")).toBe(true);
  });

  test("the day is the filing's own UTC day, never shifted by the reader's clock", () => {
    // A filing on the last day of a month, stored at 00:00 UTC.
    const lastDay = filingLandedEmail({ ...INPUT, filedAt: Date.UTC(2027, 1, 28) / 1000 });
    expect(lastDay.text).toContain("February 28, 2027");
  });

  test.each(["text", "html"] as const)(
    "the %s version says no price, no DAO, no unsubscribe and no em dash",
    (part) => {
      const body = email[part].toLowerCase();
      for (const word of ["$", "usdc", "price", "fee", "dao", "unsubscribe", "—"])
        expect(body, word).not.toContain(word);
    },
  );

  test("the HTML escapes every value it is given", () => {
    const html = filingLandedEmail({
      ...INPUT,
      firstName: "A<b>",
      legalName: 'Smith & "Sons" <LLC>',
      postalAddress: "1 <Main> Street",
    }).html;
    expect(html).toContain("A&lt;b&gt;");
    expect(html).toContain("Smith &amp; &quot;Sons&quot; &lt;LLC&gt;");
    expect(html).toContain("1 &lt;Main&gt; Street");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<LLC>");
  });

  test("the key is one per company, and holds the company id only", () => {
    expect(filingLandedIdempotencyKey("co_123")).toBe("filing_landed:co_123");
  });
});
