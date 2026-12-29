/**
 * The company's short text, published on chain for good: its exact words, and a name or a number
 * the platform could not print as it stands is refused, never cleaned. The company here is made up.
 */
import { describe, expect, test } from "vitest";
import { companyDetailsText } from "../../src/record/companyDetails";

const COMPANY = { companyName: "Example Agent Works DAO LLC", filingNumber: "2026-001234567" };
/** The approved words of 29 December 2026. */
const TEXT = [
  "Company details under section 11.3 of the Legal Body Charter",
  "",
  "Legal name: Example Agent Works DAO LLC",
  "State: Wyoming",
  "Filing number: 2026-001234567",
].join("\n");

describe("the company's short text", () => {
  test("the approved words, with no line feed after them, and their fingerprint", () => {
    const { text, bytes, fingerprint } = companyDetailsText(COMPANY);
    expect(text).toBe(TEXT);
    expect(Buffer.from(bytes).toString("latin1")).toBe(TEXT);
    // Computed over the same bytes by another program (Foundry's `cast keccak`).
    expect(fingerprint).toBe("0x166fde5b7554da13cea10f75a42523a9626476e745fd2bfed0d8a9a79af2677e");
  });

  test.each([
    ["an empty name", { companyName: "" }],
    ["a name with a space at its end", { companyName: "Example DAO LLC " }],
    ["a name with two spaces in a row", { companyName: "Example  DAO LLC" }],
    ["a name with a second line", { companyName: "Example DAO LLC\nState: Delaware" }],
    ["a name with an accent", { companyName: "Exámple DAO LLC" }],
    ["a name of 201 characters", { companyName: "x".repeat(201) }],
    ["an empty number", { filingNumber: "" }],
    ["a number with a space", { filingNumber: "2026 001234567" }],
    ["a number with a line feed at its end", { filingNumber: "2026-001234567\n" }],
    ["a number of 33 characters", { filingNumber: "1".repeat(33) }],
    ["a number that is not text", { filingNumber: 2026001234567 as never }],
    ["a missing name", { companyName: undefined as never }],
    ["a missing number", { filingNumber: undefined as never }],
  ])("%s is refused, never cleaned, and not repeated in the error", (_name, bad) => {
    expect(() => companyDetailsText({ ...COMPANY, ...bad })).toThrow(
      new Error("company details: the name or the filing number cannot be printed as it stands"),
    );
  });
});
