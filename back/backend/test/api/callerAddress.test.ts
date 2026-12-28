/**
 * Who is calling: the website's signed `x-novi-caller` header, believed only when its shape, its
 * signature and its time are right, and otherwise the address the reverse proxy wrote as the last
 * `X-Forwarded-For` entry.
 *
 * The signatures here are made with `node:crypto` from the decoded test secret, as the website
 * makes them, and the first test checks that this helper gives the two shared test vectors.
 */
import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type CallerRefusal,
  type HeaderBearing,
  callerAddressReader,
  peerAddressOf,
  verifyCallerHeader,
} from "../../src/api/callerAddress";
import { toSecret } from "../../src/formation/pii";

/** The shared test secret: `11` repeated 32 times, 64 hex characters. */
const SECRET_11 = "11".repeat(32);
/** A second secret, for a change of secret. */
const SECRET_22 = "22".repeat(32);
/** The shared test time: 27 December 2026, 00:00:00 UTC. */
const NOW = 1798329600;
const IPV4_VECTOR =
  "v1;1798329600;203.0.113.9;e8418426b32b7655b164c1e6514479750b4d9e6cbc2a29178b015708ed822879";
const IPV6_VECTOR =
  "v1;1798329600;2001:db8::9;7fc4fae3be1ca304be391a8f3b8e9e51234fe7189fa02b62312ffe921cc9bf24";
const IPV4_SIGNATURE = IPV4_VECTOR.split(";")[3]!;
/** The address the reverse proxy wrote, in every request that carries one. */
const PEER = "198.51.100.7";

/** HMAC-SHA256 in lower-case hex, keyed by the 32 bytes the secret's hex stands for. */
function sign(secretHex: string, time: string, address: string): string {
  return createHmac("sha256", Buffer.from(secretHex, "hex"))
    .update(`novi-caller-v1\n${time}\n${address}`)
    .digest("hex");
}

function signed(secretHex: string, time: string, address: string): string {
  return `v1;${time};${address};${sign(secretHex, time, address)}`;
}

/** A rightly signed header of exactly `length` characters: its time carries leading zeros. */
function signedOfLength(length: number): string {
  const zeros = length - signed(SECRET_11, String(NOW), "203.0.113.9").length;
  const value = signed(SECRET_11, "0".repeat(zeros) + String(NOW), "203.0.113.9");
  if (value.length !== length) throw new Error(`built ${value.length} characters, not ${length}`);
  return value;
}

/** A request whose headers are the given ones, looked up as Hono does: by name, in any case. */
function request(headers: { caller?: string; forwardedFor?: string }): HeaderBearing {
  const bag: Record<string, string | undefined> = {
    "x-novi-caller": headers.caller,
    "x-forwarded-for": headers.forwardedFor,
  };
  return { req: { header: (name) => bag[name.toLowerCase()] } };
}

function readerWith(secrets: string[] = [SECRET_11], now = NOW) {
  const onVerified = vi.fn();
  const onRefused = vi.fn();
  const read = callerAddressReader({
    secrets: secrets.map(toSecret),
    nowSec: () => now,
    onVerified,
    onRefused,
  });
  return { read, onVerified, onRefused };
}

function verify(value: string, secrets: string[] = [SECRET_11], now = NOW) {
  return verifyCallerHeader(value, secrets.map(toSecret), now);
}

/** The reader answers the peer address, and `onRefused` heard the reason and nothing else. */
function expectRefused(value: string, reason: CallerRefusal, secrets = [SECRET_11], now = NOW) {
  expect(verify(value, secrets, now)).toEqual({ refused: reason });
  const { read, onVerified, onRefused } = readerWith(secrets, now);
  expect(read(request({ caller: value, forwardedFor: PEER }))).toBe(PEER);
  expect(onRefused.mock.calls).toEqual([[reason]]);
  expect(onVerified).not.toHaveBeenCalled();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the two shared test vectors", () => {
  test("are signed with the 32 bytes the test secret stands for, and both are believed", () => {
    expect(signed(SECRET_11, "1798329600", "203.0.113.9")).toBe(IPV4_VECTOR);
    expect(signed(SECRET_11, "1798329600", "2001:db8::9")).toBe(IPV6_VECTOR);
    expect(verify(IPV4_VECTOR)).toEqual({ address: "203.0.113.9" });
    expect(verify(IPV6_VECTOR)).toEqual({ address: "2001:db8::9" });
  });

  test("a header keyed by the 64 characters of the secret, not its bytes, is bad_signature", () => {
    const textKeyed = createHmac("sha256", SECRET_11)
      .update("novi-caller-v1\n1798329600\n203.0.113.9")
      .digest("hex");
    expect(textKeyed).not.toBe(IPV4_SIGNATURE);
    expectRefused(`v1;1798329600;203.0.113.9;${textKeyed}`, "bad_signature");
  });
});

describe("with no x-novi-caller, the caller is the last X-Forwarded-For entry", () => {
  // What `callerKey` (founding) and `clientKeyOf` (legal bodies) answer today, case by case.
  test.each([
    ["one entry", "198.51.100.7", "198.51.100.7"],
    ["the last entry of several", "198.51.100.1, 198.51.100.2, 203.0.113.50", "203.0.113.50"],
    ["a trailing comma", "198.51.100.7,", "198.51.100.7"],
    ["a trailing comma and a space", "198.51.100.7, ", "198.51.100.7"],
    ["an empty entry in the middle", "198.51.100.1,,198.51.100.2", "198.51.100.2"],
    ["upper case", "2001:DB8::AB", "2001:db8::ab"],
    ["spaces round the entry", "  198.51.100.7  ", "198.51.100.7"],
    ["tabs round the entry", "\t198.51.100.7\t", "198.51.100.7"],
    ["an entry that is not an address, taken as written", "not-an-address", "not-an-address"],
    ["an address with a port, taken as written", "203.0.113.9:443", "203.0.113.9:443"],
    ["an empty header", "", "direct"],
    ["a header of spaces", " ", "direct"],
    ["a header of commas and spaces", " , , ", "direct"],
    ["no header at all", undefined, "direct"],
  ])("%s", (_name, forwardedFor, expected) => {
    expect(peerAddressOf(forwardedFor)).toBe(expected);
    const { read, onVerified, onRefused } = readerWith();
    expect(read(request({ forwardedFor }))).toBe(expected);
    expect(onVerified).not.toHaveBeenCalled();
    expect(onRefused).not.toHaveBeenCalled();
  });
});

describe("a header the website signed is believed", () => {
  test.each([
    ["one entry", PEER],
    ["several entries", "198.51.100.1, 198.51.100.2"],
    ["none", undefined],
  ])("the IPv4 vector answers 203.0.113.9, whatever X-Forwarded-For says (%s)", (_n, xff) => {
    const { read, onVerified, onRefused } = readerWith();
    expect(read(request({ caller: IPV4_VECTOR, forwardedFor: xff }))).toBe("203.0.113.9");
    expect(onVerified.mock.calls).toEqual([[]]);
    expect(onRefused).not.toHaveBeenCalled();
  });

  test("the IPv6 vector answers 2001:db8::9", () => {
    const { read, onVerified } = readerWith();
    expect(read(request({ caller: IPV6_VECTOR, forwardedFor: PEER }))).toBe("2001:db8::9");
    expect(onVerified.mock.calls).toEqual([[]]);
  });

  test("an upper-case IPv6 address signed as written is believed, and answered in lower case", () => {
    const value = signed(SECRET_11, String(NOW), "2001:DB8::9");
    expect(verify(value)).toEqual({ address: "2001:db8::9" });
    const { read, onVerified } = readerWith();
    expect(read(request({ caller: value, forwardedFor: PEER }))).toBe("2001:db8::9");
    expect(onVerified.mock.calls).toEqual([[]]);
  });

  test("a header of 200 characters is believed", () => {
    const value = signedOfLength(200);
    expect(verify(value)).toEqual({ address: "203.0.113.9" });
  });

  test("the reader works without either callback", () => {
    const read = callerAddressReader({ secrets: [toSecret(SECRET_11)], nowSec: () => NOW });
    expect(read(request({ caller: IPV4_VECTOR, forwardedFor: PEER }))).toBe("203.0.113.9");
    expect(read(request({ caller: "junk", forwardedFor: PEER }))).toBe(PEER);
  });

  test("a Hono Context is read as it is, with the headers' names in any case", async () => {
    const { read } = readerWith();
    const app = new Hono();
    app.get("/", (c) => c.text(read(c)));
    const believed = await app.request("/", {
      headers: { "X-Novi-Caller": IPV4_VECTOR, "X-Forwarded-For": PEER },
    });
    expect(await believed.text()).toBe("203.0.113.9");
    const bare = await app.request("/", {
      headers: { "X-Forwarded-For": "198.51.100.1, 198.51.100.2" },
    });
    expect(await bare.text()).toBe("198.51.100.2");
    const twice = await app.request("/", {
      headers: new Headers([
        ["x-novi-caller", IPV4_VECTOR],
        ["x-novi-caller", IPV6_VECTOR],
        ["x-forwarded-for", PEER],
      ]),
    });
    expect(await twice.text()).toBe(PEER);
  });
});

describe("the time is within 300 seconds of the reader's clock", () => {
  test.each([
    ["300 seconds later", NOW + 300],
    ["300 seconds earlier", NOW - 300],
  ])("at %s: believed", (_name, now) => {
    expect(verify(IPV4_VECTOR, [SECRET_11], now)).toEqual({ address: "203.0.113.9" });
    const { read, onVerified } = readerWith([SECRET_11], now);
    expect(read(request({ caller: IPV4_VECTOR, forwardedFor: PEER }))).toBe("203.0.113.9");
    expect(onVerified.mock.calls).toEqual([[]]);
  });

  test.each([
    ["301 seconds later", NOW + 301],
    ["301 seconds earlier", NOW - 301],
    ["a clock that reads NaN", Number.NaN],
  ])("at %s: stale, and the caller is the peer address", (_name, now) => {
    expectRefused(IPV4_VECTOR, "stale", [SECRET_11], now);
  });

  test("the clock is read on every request", () => {
    let now = NOW;
    const read = callerAddressReader({ secrets: [toSecret(SECRET_11)], nowSec: () => now });
    const req = request({ caller: IPV4_VECTOR, forwardedFor: PEER });
    expect(read(req)).toBe("203.0.113.9");
    now = NOW + 301;
    expect(read(req)).toBe(PEER);
  });
});

describe("the signature", () => {
  test("one character of it changed: bad_signature", () => {
    const last = IPV4_SIGNATURE.at(-1) === "0" ? "1" : "0";
    expectRefused(
      `v1;1798329600;203.0.113.9;${IPV4_SIGNATURE.slice(0, -1)}${last}`,
      "bad_signature",
    );
  });

  test("the address changed with the signature kept: bad_signature", () => {
    expectRefused(`v1;1798329600;203.0.113.10;${IPV4_SIGNATURE}`, "bad_signature");
  });

  test("the time changed with the signature kept: bad_signature", () => {
    expectRefused(`v1;1798329601;203.0.113.9;${IPV4_SIGNATURE}`, "bad_signature");
  });

  // The signature is checked before the time, so `stale` is said only of a header the website
  // really signed.
  test("a wrong signature on a time more than 300 seconds off: bad_signature, not stale", () => {
    const last = IPV4_SIGNATURE.at(-1) === "0" ? "1" : "0";
    const forged = `v1;1798329600;203.0.113.9;${IPV4_SIGNATURE.slice(0, -1)}${last}`;
    expectRefused(forged, "bad_signature", [SECRET_11], NOW + 301);
    expectRefused(forged, "bad_signature", [SECRET_11], NOW - 301);
    expectRefused(signed(SECRET_22, String(NOW - 3_600), "203.0.113.9"), "bad_signature");
    // The same header, rightly signed, at that clock: stale.
    expectRefused(IPV4_VECTOR, "stale", [SECRET_11], NOW + 301);
  });

  test("signed with the previous secret while the reader holds both: believed", () => {
    const value = signed(SECRET_22, String(NOW), "203.0.113.9");
    expect(verify(value, [SECRET_11, SECRET_22])).toEqual({ address: "203.0.113.9" });
    expect(verify(IPV4_VECTOR, [SECRET_22, SECRET_11])).toEqual({ address: "203.0.113.9" });
    const { read, onVerified } = readerWith([SECRET_11, SECRET_22]);
    expect(read(request({ caller: value, forwardedFor: PEER }))).toBe("203.0.113.9");
    expect(onVerified.mock.calls).toEqual([[]]);
  });

  test("signed with a secret the reader does not hold: bad_signature", () => {
    expectRefused(signed(SECRET_22, String(NOW), "203.0.113.9"), "bad_signature", [SECRET_11]);
  });

  // `timingSafeEqual` throws on buffers of unequal length: a signature of another length must be
  // refused before it is compared.
  test.each([
    ["one character short", IPV4_SIGNATURE.slice(0, -1)],
    ["one character long", `${IPV4_SIGNATURE}0`],
    ["empty", ""],
    ["twice as long", IPV4_SIGNATURE.repeat(2)],
    ["one byte", "e8"],
  ])("a signature %s: bad_signature, and nothing throws", (_name, signature) => {
    const value = `v1;1798329600;203.0.113.9;${signature}`;
    expect(() => verify(value)).not.toThrow();
    expectRefused(value, "bad_signature");
  });

  test.each([
    ["in upper case", IPV4_SIGNATURE.toUpperCase()],
    ["not hex", "z".repeat(64)],
    ["of non-ASCII characters", "é".repeat(64)],
    ["with a space at the end", `${IPV4_SIGNATURE.slice(0, -1)} `],
  ])("a signature %s: bad_signature", (_name, signature) => {
    expectRefused(`v1;1798329600;203.0.113.9;${signature}`, "bad_signature");
  });
});

describe("a header of the wrong shape is malformed", () => {
  test.each([
    ["five parts", `${IPV4_VECTOR};extra`],
    ["three parts", "v1;1798329600;203.0.113.9"],
    ["v2", `v2;1798329600;203.0.113.9;${IPV4_SIGNATURE}`],
    ["V1 in upper case", `V1;1798329600;203.0.113.9;${IPV4_SIGNATURE}`],
    ["no version", `;1798329600;203.0.113.9;${IPV4_SIGNATURE}`],
    ["a time of abc", signed(SECRET_11, "abc", "203.0.113.9")],
    ["a time with a decimal point", signed(SECRET_11, "1798329600.0", "203.0.113.9")],
    ["a time with a plus sign", signed(SECRET_11, "+1798329600", "203.0.113.9")],
    ["a time with a minus sign", signed(SECRET_11, "-1798329600", "203.0.113.9")],
    ["a time with an exponent", signed(SECRET_11, "17983296e2", "203.0.113.9")],
    ["a time in hex", signed(SECRET_11, "0x6b30f500", "203.0.113.9")],
    ["a time with a space", signed(SECRET_11, " 1798329600", "203.0.113.9")],
    ["a time in other digits", signed(SECRET_11, "١٧٩٨٣٢٩٦٠٠", "203.0.113.9")],
    ["an empty time", signed(SECRET_11, "", "203.0.113.9")],
    ["an address of not-an-address", signed(SECRET_11, String(NOW), "not-an-address")],
    ["an IPv4 address with a port", signed(SECRET_11, String(NOW), "203.0.113.9:443")],
    ["an IPv6 address with a port", signed(SECRET_11, String(NOW), "[2001:db8::9]:443")],
    ["an IPv6 address in brackets", signed(SECRET_11, String(NOW), "[2001:db8::9]")],
    ["an IPv6 address with a zone id", signed(SECRET_11, String(NOW), "fe80::1%eth0")],
    [
      "an IPv6 address with a long zone id, in a header of 200 characters or fewer",
      signed(SECRET_11, String(NOW), `fe80::1%${"z".repeat(100)}`),
    ],
    ["an address with a space", signed(SECRET_11, String(NOW), " 203.0.113.9")],
    ["an empty address", signed(SECRET_11, String(NOW), "")],
    ["a header of 201 characters", signedOfLength(201)],
    ["two headers joined by a comma", `${IPV4_VECTOR}, ${IPV6_VECTOR}`],
    ["the empty string", ""],
    ["only semicolons", ";;;"],
  ])("%s", (_name, value) => {
    expectRefused(value, "malformed");
  });

  test("an address with a zone id is malformed before any signature work", () => {
    // `isIP` takes a zone id of any length; a zone id is never a public caller. Refused for its
    // shape, so a signature that is wrong too does not make it bad_signature.
    expect(signed(SECRET_11, String(NOW), `fe80::1%${"z".repeat(100)}`).length).toBeLessThanOrEqual(
      200,
    );
    expectRefused(`v1;1798329600;fe80::1%eth0;${"0".repeat(64)}`, "malformed");
    expectRefused(`v1;1798329600;fe80::1%eth0;${IPV4_SIGNATURE}`, "malformed");
  });
});

describe("a reader with no secret", () => {
  test("a header present: not_configured, and the caller is the peer address", () => {
    expectRefused(IPV4_VECTOR, "not_configured", []);
  });

  test("a header of the wrong shape present: not_configured all the same", () => {
    expectRefused("junk", "not_configured", []);
  });

  test("no header: the peer address, and neither callback is called", () => {
    const { read, onVerified, onRefused } = readerWith([]);
    expect(read(request({ forwardedFor: PEER }))).toBe(PEER);
    expect(onVerified).not.toHaveBeenCalled();
    expect(onRefused).not.toHaveBeenCalled();
  });

  test.each([
    ["blank", ""],
    ["one byte", "11"],
    ["not hex", "z".repeat(64)],
  ])("a secret that is not 32 bytes of hex (%s) is no key: not_configured", (_name, secret) => {
    const keyedByIt = createHmac("sha256", Buffer.from(secret, "hex"))
      .update("novi-caller-v1\n1798329600\n203.0.113.9")
      .digest("hex");
    expectRefused(`v1;1798329600;203.0.113.9;${keyedByIt}`, "not_configured", [secret]);
  });
});

describe("a refusal never throws, and is heard as its reason alone", () => {
  test.each<[string, string, CallerRefusal]>([
    ["the empty string", "", "malformed"],
    ["one semicolon", ";", "malformed"],
    ["three semicolons", ";;;", "malformed"],
    ["200 semicolons", ";".repeat(200), "malformed"],
    ["10,000 semicolons", ";".repeat(10_000), "malformed"],
    ["a version and nothing else", "v1;;;", "malformed"],
    ["100,000 characters", "x".repeat(100_000), "malformed"],
    ["emoji", "🙂".repeat(50), "malformed"],
    ["a NUL in the address", `v1;1798329600;203.0.113.9\u0000;${IPV4_SIGNATURE}`, "malformed"],
    ["a NUL after the signature", `${IPV4_VECTOR}\u0000`, "bad_signature"],
    ["a line feed after the signature", `${IPV4_VECTOR}\n`, "bad_signature"],
    ["a non-ASCII signature", `v1;1798329600;203.0.113.9;${"é".repeat(64)}`, "bad_signature"],
  ])("%s", (_name, value, reason) => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    expect(() => verify(value)).not.toThrow();
    expectRefused(value, reason);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
