import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { Secret } from "../formation/pii";

/**
 * WHO IS CALLING: the one reader of a caller's network address, for the limits kept per caller and
 * the count of a statement's distinct readers.
 *
 * A request reaches the API in one of two ways. Straight from its caller (an agent, a script): the
 * reverse proxy in front of the API then writes the caller's address as the last `X-Forwarded-For`
 * entry. Through the website: that entry is then the website's server, for every visitor alike, so
 * the website's server says which visitor it calls for, in a header signed with a secret only it
 * and this API hold:
 *
 *     x-novi-caller: v1;<unix time in seconds>;<the visitor's address>;<signature>
 *
 * The signature is HMAC-SHA256, in lower-case hex, over `novi-caller-v1`, a line feed, the time as
 * written, a line feed and the address as written. Its key is the 32 bytes the secret's 64 hex
 * characters stand for, never the 64 characters themselves.
 *
 * The header is believed only when it is at most 200 characters of four parts, its version is
 * `v1`, its time is decimal digits within 300 seconds of this API's clock, its address is an IP
 * address without a zone id, and its signature matches one of the secrets (the current one, or the
 * previous one during a change of secret). Anything else is refused, and a refusal never refuses
 * the request: the caller is then the address the reverse proxy wrote, as if the header had not
 * been sent. A caller who writes its own `x-novi-caller` straight to the API holds no secret, so
 * it gains nothing by it.
 *
 * The address is never logged and never put in an error. The two callbacks hear that a header was
 * believed, or why one was refused, and nothing more.
 */

/** Anything with a request header bag: a Hono `Context`, and nothing more than that. */
export type HeaderBearing = { req: { header(name: string): string | undefined } };

/**
 * Why a header was not believed: this API holds no secret, the header is not of the shape above,
 * its time is more than 300 seconds from this API's clock, or no secret signed it.
 */
export type CallerRefusal = "not_configured" | "malformed" | "stale" | "bad_signature";

const CALLER_HEADER = "x-novi-caller";
const VERSION = "v1";
/** The first line of the signed text. */
const SIGNED_TAG = "novi-caller-v1";
const LONGEST_HEADER = 200;
const WINDOW_SEC = 300;
/** Decimal digits only: no sign, no decimal point, no exponent, no space. */
const TIME = /^[0-9]+$/;
/** HMAC-SHA256 in lower-case hex: 32 bytes. */
const SIGNATURE = /^[0-9a-f]{64}$/;
/** A secret as the configuration holds it: 32 bytes written as 64 hex characters. */
const SECRET_HEX = /^[0-9a-fA-F]{64}$/;

/**
 * The reader of who is calling, for one deployment: hand it a request, get the caller's address.
 *
 * A request without `x-novi-caller` is answered by `peerAddressOf`, and neither callback is called.
 * With one, the header is checked against `secrets` at `nowSec()`, read on every request: believed,
 * the answer is its address in lower case and `onVerified` is called; refused, the answer is
 * `peerAddressOf` and `onRefused` hears the reason.
 */
export function callerAddressReader(options: {
  secrets: readonly Secret[];
  nowSec: () => number;
  onVerified?: () => void;
  onRefused?: (reason: CallerRefusal) => void;
}): (c: HeaderBearing) => string {
  const { secrets, nowSec, onVerified, onRefused } = options;
  return (c) => {
    const value = c.req.header(CALLER_HEADER);
    if (value !== undefined) {
      const verdict = verifyCallerHeader(value, secrets, nowSec());
      if ("address" in verdict) {
        onVerified?.();
        return verdict.address;
      }
      onRefused?.(verdict.refused);
    }
    return peerAddressOf(c.req.header("x-forwarded-for"));
  };
}

/**
 * One `x-novi-caller` value -> the address it carries, in lower case, or why it is not believed.
 * Never throws, whatever the value.
 *
 * The checks run in this order: a secret to check with (`not_configured`), the shape
 * (`malformed`), the signature (`bad_signature`), then the time (`stale`). The time comes after
 * the signature, so `stale` is only ever said of a header the website really signed: one that
 * arrived late, or a clock that is off.
 */
export function verifyCallerHeader(
  value: string,
  secrets: readonly Secret[],
  nowSec: number,
): { address: string } | { refused: CallerRefusal } {
  const keys = secrets.map(keyOf).filter((key): key is Buffer => key !== undefined);
  if (keys.length === 0) return { refused: "not_configured" };

  if (value.length > LONGEST_HEADER) return { refused: "malformed" };
  const parts = value.split(";");
  if (parts.length !== 4) return { refused: "malformed" };
  const [version, time, address, signature] = parts as [string, string, string, string];
  if (version !== VERSION || !TIME.test(time) || !isCallerAddress(address))
    return { refused: "malformed" };

  // A signature of any other length or alphabet is refused here, so the two buffers compared below
  // are always 32 bytes each: `timingSafeEqual` throws on buffers of unequal length.
  if (!SIGNATURE.test(signature)) return { refused: "bad_signature" };
  const given = Buffer.from(signature, "hex");
  const text = `${SIGNED_TAG}\n${time}\n${address}`;
  let matched = false;
  for (const key of keys) {
    const expected = createHmac("sha256", key).update(text, "utf8").digest();
    // No early return: during a change of secret both are always tried, so the time taken does not
    // tell which one matched.
    if (timingSafeEqual(given, expected)) matched = true;
  }
  if (!matched) return { refused: "bad_signature" };

  // Written so that a clock which reads NaN is stale, never fresh.
  const fresh = Math.abs(nowSec - Number(time)) <= WINDOW_SEC;
  if (!fresh) return { refused: "stale" };
  return { address: address.toLowerCase() };
}

/**
 * The address the reverse proxy in front of the API wrote: the LAST non-empty `X-Forwarded-For`
 * entry, trimmed and in lower case, or `direct` for a request with none.
 *
 * Last, because every entry before it is one the caller was free to write. Non-empty, because a
 * trailing comma is legal there and is what a proxy appending to an empty inbound value leaves
 * behind. Trimmed and in lower case, so one caller cannot hold two allowances by spelling itself
 * two ways. No header, or a header with no non-empty entry, is `direct`.
 */
export function peerAddressOf(header: string | undefined): string {
  const appended = header
    ?.split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "")
    .pop();
  return appended ?? "direct";
}

/**
 * Whether `text` is a caller's address: an IP address, and not one with a zone id
 * (`fe80::1%eth0`). `isIP` accepts a zone id, of any length; a zone id names a network interface
 * of the machine that wrote it, and is never a public caller. The website's signer holds the same
 * rule, so it never signs one.
 */
function isCallerAddress(text: string): boolean {
  return isIP(text) !== 0 && !text.includes("%");
}

/**
 * A secret's key: the 32 bytes its 64 hex characters stand for. The one place a secret's value is
 * taken out. A value of any other shape is no key, so a blank secret can never sign.
 */
function keyOf(secret: Secret): Buffer | undefined {
  const hex = secret.reveal();
  return SECRET_HEX.test(hex) ? Buffer.from(hex, "hex") : undefined;
}
