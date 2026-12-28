import { createHmac } from "node:crypto";
import { isIP } from "node:net";

/**
 * WHO IS CALLING, said by the website's server to the API.
 *
 * Every request the `/backend` proxy forwards reaches the API from the website's server, so the
 * network address the API sees is that server's, for every visitor alike. The proxy therefore
 * reads the visitor's address from the two headers the platform sets, takes it only when both
 * name the same address (`platformCallerAddress`), and says it in one header of its own, signed
 * with a secret that only it and the API hold:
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
 * headers itself (`platformSetsTheAddress`), and only when that host's two address headers agree,
 * so a browser would have to choose both, one of which the host documents that it overwrites.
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
/**
 * The host's two address headers. The host documents that it overwrites the first, so that a
 * caller cannot choose it, and says the second is identical to it; it does not say what it does
 * with a second one that a browser sends. The proxy therefore takes an address only when both are
 * there and name the same one: a browser would have to choose both.
 */
const PLATFORM_HEADERS = ["x-forwarded-for", "x-vercel-forwarded-for"] as const;

/**
 * Whether the website runs on the host that is known to set the visitor's address: Vercel, where
 * the platform's own system setting `VERCEL` is `1` at run time (when the project exposes its
 * system environment variables). Exactly `"1"`: any other value, or none, is `false`.
 *
 * There the platform writes `x-forwarded-for` and `x-vercel-forwarded-for` itself. Anywhere else
 * nothing overwrites them (and Next's own server fills `x-forwarded-for` from the socket when it is
 * absent), so a browser could choose the address that gets signed. The proxy therefore signs only
 * when this is `true`, and otherwise sends no `x-novi-caller`, as when the platform gives no
 * address.
 */
export function platformSetsTheAddress(env: { VERCEL?: string }): boolean {
  return env.VERCEL === "1";
}

/**
 * The visitor's address as the platform gives it: the last non-empty entry of `x-forwarded-for`
 * and the last non-empty entry of `x-vercel-forwarded-for`, each trimmed and in lower case, when
 * both headers are there, both entries are IP addresses (`isCallerAddress`: one with a zone id is
 * not) and the two are the same text; else `null`, and the proxy then sends no `x-novi-caller`.
 *
 * Both, because the host documents that it overwrites the first and says nothing of a second one
 * a browser sends (`PLATFORM_HEADERS`): a browser would have to choose both for its choice to be
 * signed. A header that is missing or empty, an entry that is not an address, or two different
 * addresses: no address. Last, because every entry before it is one the caller was free to write.
 * Non-empty, because a trailing comma is legal there. Trimmed and in lower case, so that one
 * visitor is not two callers by the spelling of its address; changed in no other way (an IPv6
 * address is neither expanded nor shortened).
 */
export function platformCallerAddress(headers: {
  get(name: string): string | null;
}): string | null {
  const [general, own] = PLATFORM_HEADERS.map((name) => lastEntryOf(headers.get(name)));
  if (general === undefined || own === undefined || general !== own) return null;
  return isCallerAddress(general) ? general : null;
}

/**
 * Whether `text` is a caller's address: an IP address, and not one with a zone id
 * (`fe80::1%eth0`). `isIP` accepts a zone id, of any length; a zone id names a network interface
 * of the machine that wrote it, and is never a public caller. The API's reader holds the same rule.
 */
function isCallerAddress(text: string): boolean {
  return isIP(text) !== 0 && !text.includes("%");
}

/** A header's last non-empty entry, trimmed and in lower case; none for no header, or no entry. */
function lastEntryOf(value: string | null): string | undefined {
  return value
    ?.split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "")
    .pop();
}

/**
 * The `x-novi-caller` value for `address` at `nowSec`, signed with the secret whose 64 hex
 * characters are `secretHex`. The address and the time are signed exactly as given.
 *
 * Throws, naming neither the secret nor the address, when the secret is not 64 hex characters,
 * the address is not an IP address (`isCallerAddress`: one with a zone id is not), or the time is
 * not a whole, non-negative number of seconds: each would make a header the API refuses, or a key
 * that is not the secret.
 */
export function signCaller(address: string, secretHex: string, nowSec: number): string {
  if (!SECRET_HEX.test(secretHex))
    throw new Error("signCaller: the secret is not 64 hex characters.");
  if (!isCallerAddress(address)) throw new Error("signCaller: the address is not an IP address.");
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
