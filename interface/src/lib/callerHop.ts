import { createHmac } from "node:crypto";
import { isIP } from "node:net";

/**
 * WHO IS CALLING, said by the website's server to the API.
 *
 * Every request the `/backend` proxy forwards reaches the API from the website's server, so the
 * network address the API sees is that server's, for every visitor alike. The proxy therefore
 * reads the visitor's address from the header the platform sets, and says it in one header of its
 * own, signed with a secret that only it and the API hold:
 *
 *     x-novi-caller: v1;<unix time in seconds>;<the visitor's address>;<signature>
 *
 * The signature is HMAC-SHA256, in lower-case hex, over `novi-caller-v1`, a line feed, the time as
 * written, a line feed and the address as written. Its key is the 32 bytes the secret's 64 hex
 * characters stand for, never the 64 characters themselves. The API's reader is
 * `back/backend/src/api/callerAddress.ts`: it believes the header only when the signature matches
 * and the time is within 300 seconds of its own clock, and otherwise reads the caller as if the
 * header had not been sent.
 *
 * A browser cannot choose this header: the proxy builds its outgoing headers from an allowlist
 * (`./proxyHeaders`) that does not name it, and it never forwards `x-forwarded-for` at all. Nor
 * can it choose the address in it: the proxy signs only on the host that writes the address
 * headers itself (`platformSetsTheAddress`).
 *
 * Neither the secret nor the address is ever logged, or put in an error.
 *
 * This file imports `node:crypto` and `node:net` and nothing else, so that a test of the other
 * package can import it as it stands.
 */

export const CALLER_HEADER = "x-novi-caller";

const VERSION = "v1";
/** The first line of the signed text. */
const SIGNED_TAG = "novi-caller-v1";
/** A secret as the setting holds it: 32 bytes written as 64 hex characters. */
const SECRET_HEX = /^[0-9a-fA-F]{64}$/;
/** The platform's own header first, then the general one. */
const PLATFORM_HEADERS = ["x-vercel-forwarded-for", "x-forwarded-for"] as const;

/**
 * Whether the website runs on the host that is known to set the visitor's address: Vercel, where
 * the platform's own system setting `VERCEL` is `1` at run time (when the project exposes its
 * system environment variables). Exactly `"1"`: any other value, or none, is `false`.
 *
 * There the platform writes `x-vercel-forwarded-for` and `x-forwarded-for` itself. Anywhere else
 * nothing overwrites them (and Next's own server fills `x-forwarded-for` from the socket when it is
 * absent), so a browser could choose the address that gets signed. The proxy therefore signs only
 * when this is `true`, and otherwise sends no `x-novi-caller`, as when the platform gives no
 * address.
 */
export function platformSetsTheAddress(env: { VERCEL?: string }): boolean {
  return env.VERCEL === "1";
}

/**
 * The visitor's address as the platform gives it: the last non-empty entry of
 * `x-vercel-forwarded-for`, else of `x-forwarded-for`, trimmed and in lower case, when it is an IP
 * address; else `null`.
 *
 * The platform's own header wins whenever it holds an entry, even one that is not an address: the
 * other header is then not read in its place. Last, because every entry before it is one the
 * caller was free to write. Non-empty, because a trailing comma is legal there. Trimmed and in
 * lower case, so that one visitor is not two callers by the spelling of its address; changed in
 * no other way (an IPv6 address is neither expanded nor shortened).
 */
export function platformCallerAddress(headers: {
  get(name: string): string | null;
}): string | null {
  for (const name of PLATFORM_HEADERS) {
    const last = headers
      .get(name)
      ?.split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry !== "")
      .pop();
    if (last !== undefined) return isIP(last) === 0 ? null : last;
  }
  return null;
}

/**
 * The `x-novi-caller` value for `address` at `nowSec`, signed with the secret whose 64 hex
 * characters are `secretHex`. The address and the time are signed exactly as given.
 *
 * Throws, naming neither the secret nor the address, when the secret is not 64 hex characters,
 * the address is not an IP address, or the time is not a whole, non-negative number of seconds:
 * each would make a header the API refuses, or a key that is not the secret.
 */
export function signCaller(address: string, secretHex: string, nowSec: number): string {
  if (!SECRET_HEX.test(secretHex))
    throw new Error("signCaller: the secret is not 64 hex characters.");
  if (isIP(address) === 0) throw new Error("signCaller: the address is not an IP address.");
  if (!Number.isSafeInteger(nowSec) || nowSec < 0)
    throw new Error("signCaller: the time is not a whole, non-negative number of seconds.");
  const time = String(nowSec);
  const signature = createHmac("sha256", Buffer.from(secretHex, "hex"))
    .update(`${SIGNED_TAG}\n${time}\n${address}`, "utf8")
    .digest("hex");
  return `${VERSION};${time};${address};${signature}`;
}

/**
 * `WEBSITE_CALLER_SECRET`, the secret the website's server and the API share: trimmed and in
 * lower case, as the API reads it.
 *
 * A blank value is not set. Not set, it is `null` outside production, and the proxy then sends no
 * `x-novi-caller` (the API sees the website's server as the caller). In production it throws:
 * without it the API sees every visitor as one caller, and a proxy that then sent nothing would
 * fail without a sound. Set to anything but 64 hex characters, it throws anywhere. No message
 * holds the value.
 */
export function callerSecret(env: {
  WEBSITE_CALLER_SECRET?: string;
  NODE_ENV?: string;
}): string | null {
  const value = env.WEBSITE_CALLER_SECRET?.trim();
  if (value) {
    if (!SECRET_HEX.test(value))
      throw new Error(
        "WEBSITE_CALLER_SECRET must be 32 bytes written as 64 hex characters: the same value the API holds.",
      );
    return value.toLowerCase();
  }
  if (env.NODE_ENV === "production")
    throw new Error(
      "WEBSITE_CALLER_SECRET is required in production: without it the API sees every visitor as one caller.",
    );
  return null;
}
