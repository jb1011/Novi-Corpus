/**
 * The kind of a guardian's record, as a page shows it.
 *
 * An account Novi Corpus admits without World ID carries the kind `novi_exception`. It is not a
 * World ID kind, so no page prints it where a World ID kind goes: it reads as admitted by
 * Novi Corpus. Every other kind is printed as served, and a record with no kind named reads as
 * the page's own fallback.
 */
import { describe, expect, test } from "vitest";
import {
  ADMITTED_KIND,
  NOVI_EXCEPTION_CREDENTIAL,
  credentialKindLabel,
  isNoviException,
} from "@/lib/worldIdCredential";

describe("isNoviException", () => {
  test.each([
    ["novi_exception", true],
    ["orb", false],
    ["waiver", false],
    [null, false],
    [undefined, false],
  ] as const)("%s: %s", (credential, expected) => {
    expect(isNoviException(credential)).toBe(expected);
  });

  test("the kind is the server's string, exactly", () => {
    expect(NOVI_EXCEPTION_CREDENTIAL).toBe("novi_exception");
  });
});

describe("credentialKindLabel", () => {
  test("an exception reads as admitted by Novi Corpus, never as its stored kind", () => {
    expect(credentialKindLabel("novi_exception", "x")).toBe(ADMITTED_KIND);
    expect(credentialKindLabel("novi_exception", "x")).not.toContain("novi_exception");
  });

  test("a World ID kind is printed as served", () => {
    expect(credentialKindLabel("passport", "x")).toBe("passport");
  });

  test("no kind named: the page's fallback", () => {
    expect(credentialKindLabel(null, "verified")).toBe("verified");
  });
});
