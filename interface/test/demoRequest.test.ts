import { describe, expect, test } from "vitest";
import { demoMessage, parseDemoRequest } from "@/lib/home/demoRequest";

const base = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  jobTitle: "Founder",
  companyName: "Example",
  companySize: "Just me",
};

describe("demo request message", () => {
  test("a missing message is accepted and left out of the mail", () => {
    const parsed = parseDemoRequest(base);
    expect(parsed).toMatchObject({ message: "" });
    if (parsed === null || parsed === "bot") throw new Error("expected a request");
    expect(demoMessage(parsed).text).not.toContain("Message:");
  });

  test("a filled message is kept, including its line breaks", () => {
    const parsed = parseDemoRequest({ ...base, message: "We run two agents.\nPlease call next week." });
    expect(parsed).toMatchObject({ message: "We run two agents.\nPlease call next week." });
    if (parsed === null || parsed === "bot") throw new Error("expected a request");
    expect(demoMessage(parsed).text).toContain("We run two agents.\nPlease call next week.");
  });

  test("a message over the limit is refused", () => {
    expect(parseDemoRequest({ ...base, message: "x".repeat(2001) })).toBeNull();
  });
});
