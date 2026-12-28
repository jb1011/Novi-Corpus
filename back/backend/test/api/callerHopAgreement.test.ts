/**
 * The two sides agree: what the website's proxy signs (`interface/src/lib/callerHop.ts`), this
 * API's reader accepts (`src/api/callerAddress.ts`), and it gives back the same address, in lower
 * case.
 *
 * The website's module is imported as it stands, never copied. It is imported at run time, by its
 * URL from this file: a static import of a file of the other package fails this package's type
 * check (TS6059: `rootDir` is this package), so the part of it called here is typed here instead.
 * The module imports `node:crypto` and `node:net` and nothing else, so it loads here as it does
 * there.
 *
 * The values are the shared test values: the test secret (`11` repeated 32 times), the test time
 * (27 December 2026, 00:00:00 UTC) and the two vectors. Every address is a documentation address
 * (RFC 5737, RFC 3849).
 */
import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import { callerAddressReader, verifyCallerHeader } from "../../src/api/callerAddress";
import { toSecret } from "../../src/formation/pii";

/** The part of the website's module this test calls, as that module declares it. */
type WebsiteCallerHop = {
  CALLER_HEADER: string;
  signCaller: (address: string, secretHex: string, nowSec: number) => string;
  platformCallerAddress: (headers: { get(name: string): string | null }) => string | null;
  callerSecret: (env: { WEBSITE_CALLER_SECRET?: string; NODE_ENV?: string }) => string | null;
};

const website = (await import(
  new URL("../../../../interface/src/lib/callerHop.ts", import.meta.url).href
)) as WebsiteCallerHop;

/** The shared test secret: `11` repeated 32 times. */
const SECRET_11 = "11".repeat(32);
/** A second secret, for a change of secret. */
const SECRET_22 = "22".repeat(32);
/** The shared test time: 27 December 2026, 00:00:00 UTC. */
const NOW = 1798329600;
const VECTOR_V4 =
  "v1;1798329600;203.0.113.9;e8418426b32b7655b164c1e6514479750b4d9e6cbc2a29178b015708ed822879";
const VECTOR_V6 =
  "v1;1798329600;2001:db8::9;7fc4fae3be1ca304be391a8f3b8e9e51234fe7189fa02b62312ffe921cc9bf24";

/** The API's reader holds each secret as its configuration gives it: one `Secret` per setting. */
const api = (secrets: string[]) => secrets.map(toSecret);

/** Ten addresses, five of each family, some written in upper case. */
const ADDRESSES = [
  "203.0.113.9",
  "203.0.113.10",
  "198.51.100.7",
  "192.0.2.1",
  "192.0.2.255",
  "2001:db8::9",
  "2001:DB8::A",
  "2001:db8:0:0:0:0:0:1",
  "2001:DB8:85A3::8A2E:370:7334",
  // The longest spelling an address has: six groups and an IPv4 address.
  "2001:db8:ffff:ffff:ffff:ffff:255.255.255.255",
];
/** Three times: the test time, one second on, and a year on. */
const TIMES = [NOW, NOW + 1, NOW + 365 * 86_400];

const CASES = ADDRESSES.flatMap((address) => TIMES.map((time) => [address, time] as const));

test("the website's module is loaded as it stands", () => {
  expect(website.CALLER_HEADER).toBe("x-novi-caller");
  for (const name of ["signCaller", "platformCallerAddress", "callerSecret"] as const)
    expect(typeof website[name], name).toBe("function");
});

describe("what the website signs, the API accepts", () => {
  test("the two fixed vectors, signed on the website's side, are accepted on the API's", () => {
    expect(website.signCaller("203.0.113.9", SECRET_11, NOW)).toBe(VECTOR_V4);
    expect(website.signCaller("2001:db8::9", SECRET_11, NOW)).toBe(VECTOR_V6);
    expect(verifyCallerHeader(VECTOR_V4, api([SECRET_11]), NOW)).toEqual({
      address: "203.0.113.9",
    });
    expect(verifyCallerHeader(VECTOR_V6, api([SECRET_11]), NOW)).toEqual({
      address: "2001:db8::9",
    });
  });

  test.each(CASES)("%s at %i: accepted, and the same address in lower case", (address, time) => {
    const value = website.signCaller(address, SECRET_11, time);
    expect(value.length).toBeLessThanOrEqual(200);
    expect(verifyCallerHeader(value, api([SECRET_11]), time)).toEqual({
      address: address.toLowerCase(),
    });
  });

  test("the header the website names is the one the API reads", () => {
    const value = website.signCaller("203.0.113.9", SECRET_11, NOW);
    // Looked up by name in any case, as Hono does.
    const bag = new Map([
      [website.CALLER_HEADER.toLowerCase(), value],
      ["x-forwarded-for", "198.51.100.8"],
    ]);
    const read = callerAddressReader({ secrets: api([SECRET_11]), nowSec: () => NOW });
    expect(read({ req: { header: (name) => bag.get(name.toLowerCase()) } })).toBe("203.0.113.9");
  });

  test("an upper-case IPv6 address, as the website's proxy reads it from the platform, is accepted", () => {
    // The platform's two address headers, naming the same address: the one case the proxy signs.
    const visitor = website.platformCallerAddress(
      new Headers({ "x-forwarded-for": "2001:DB8::9", "x-vercel-forwarded-for": "2001:DB8::9" }),
    );
    expect(visitor).toBe("2001:db8::9");
    const value = website.signCaller(visitor as string, SECRET_11, NOW);
    expect(value).toBe(VECTOR_V6);
    expect(verifyCallerHeader(value, api([SECRET_11]), NOW)).toEqual({ address: "2001:db8::9" });
  });

  test("a secret written in upper-case hex on the website is the one the API holds in lower case", () => {
    // The website's reader, `callerSecret`, trims its setting and puts it in lower case: that is
    // the form the proxy signs with.
    const websiteForm = website.callerSecret({ WEBSITE_CALLER_SECRET: "AB".repeat(32) });
    expect(websiteForm).toBe("ab".repeat(32));
    // The API's reader (`loadConfig`, `src/config/env.ts`) trims its setting and puts it in lower
    // case too: for a setting written in lower case, that is the same text.
    const holds = api(["ab".repeat(32)]);
    const signed = website.signCaller("203.0.113.9", websiteForm as string, NOW);
    expect(verifyCallerHeader(signed, holds, NOW)).toEqual({ address: "203.0.113.9" });
    // The upper-case text as it stands signs the same header: the key is the 32 bytes either way.
    expect(website.signCaller("203.0.113.9", "AB".repeat(32), NOW)).toBe(signed);
  });

  test("an address with a zone id: the website refuses to sign it, and one hand-signed for it is malformed on the API", () => {
    const zoned = "fe80::1%eth0";
    expect(
      website.platformCallerAddress(
        new Headers({ "x-forwarded-for": zoned, "x-vercel-forwarded-for": zoned }),
      ),
    ).toBeNull();
    expect(() => website.signCaller(zoned, SECRET_11, NOW)).toThrow(
      "signCaller: the address is not an IP address.",
    );
    // Signed by hand with the test secret, as the website would sign it if it did.
    const signature = createHmac("sha256", Buffer.from(SECRET_11, "hex"))
      .update(`novi-caller-v1\n${NOW}\n${zoned}`)
      .digest("hex");
    expect(verifyCallerHeader(`v1;${NOW};${zoned};${signature}`, api([SECRET_11]), NOW)).toEqual({
      refused: "malformed",
    });
  });

  test("during a change of secret, a header signed with either one is accepted", () => {
    // The API holds the new secret first, then the previous one (`WEBSITE_CALLER_SECRET_PREVIOUS`).
    const holds = api([SECRET_22, SECRET_11]);
    for (const secret of [SECRET_22, SECRET_11])
      expect(
        verifyCallerHeader(website.signCaller("203.0.113.9", secret, NOW), holds, NOW),
      ).toEqual({ address: "203.0.113.9" });
    // Once the previous one is removed, a header signed with it is no longer believed.
    expect(
      verifyCallerHeader(website.signCaller("203.0.113.9", SECRET_11, NOW), api([SECRET_22]), NOW),
    ).toEqual({ refused: "bad_signature" });
  });
});
