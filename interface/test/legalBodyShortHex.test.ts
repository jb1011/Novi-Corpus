/**
 * Long hex on the done page is shortened the way the rest of the product shortens an address:
 * `0x` and the first four digits, an ellipsis, and the last four.
 */
import { describe, expect, test } from "vitest";
import { shortenHexInText } from "@/lib/legalBody/shortHex";

const DIGEST = `0x${"5e".repeat(32)}`;
const ADDRESS = "0x15D4EE6F84b6bf8ceE5A24cCb19FDF8257c22b0A";

describe("shortenHexInText", () => {
  test("a digest in a sentence is shortened; the rest of the sentence stays", () => {
    expect(shortenHexInText(`Grant 1, version 1. Digest ${DIGEST}. In force.`)).toBe(
      "Grant 1, version 1. Digest 0x5e5e…5e5e. In force.",
    );
  });

  test("an address is shortened the same way", () => {
    expect(shortenHexInText(`Legal body ${ADDRESS}.`)).toBe("Legal body 0x15D4…2b0A.");
  });

  test("a short 0x value stays as it is", () => {
    expect(shortenHexInText("code 0x1626ba7e")).toBe("code 0x1626ba7e");
  });
});
