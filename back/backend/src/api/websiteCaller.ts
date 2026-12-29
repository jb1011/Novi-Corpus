import type { Secret } from "../formation/pii";
import { opsLog } from "../observability/opsLog";
import { type CallerRefusal, type HeaderBearing, callerAddressReader } from "./callerAddress";

/** One `website_caller_refused` line for each reason in this many seconds, at most. */
const REFUSED_LINE_EVERY_SEC = 60;

/**
 * WHO IS CALLING, FOR ONE START OF THE API: the reader of `callerAddress.ts` over this deployment's
 * secrets, with the three ops lines by which an operator sees the website's signed hop work or
 * fail:
 *
 *  - `website_caller_configured` `{ configured, previous }`, once, as the reader is built: whether
 *    this API holds a secret, and whether it holds a previous one beside it (a change of secret
 *    under way);
 *  - `website_caller_seen` `{}`, the first time a header is believed, once for each reader built,
 *    so once per start: if it never comes once the website has been used, the hop is not working;
 *  - `website_caller_refused` `{ reason }`, when a header is not believed, at most once a minute
 *    for each reason, by `nowSec`: a `malformed` header in the minute of a `bad_signature` one
 *    writes its own line, and a clock that reads earlier than a reason's last line writes a new
 *    one at once.
 *
 * No line holds an address or a header's value: the reader hands its callbacks neither.
 */
export function websiteCallerAddress(options: {
  /** The current secret first, then the previous one during a change (`cfg.websiteCaller`). */
  secrets: readonly Secret[];
  /** The clock in seconds, read by the reader on every request and by the refusal lines. */
  nowSec: () => number;
}): (c: HeaderBearing) => string {
  const { secrets, nowSec } = options;
  opsLog("website_caller_configured", {
    configured: secrets.length > 0,
    previous: secrets.length > 1,
  });
  let seen = false;
  /** When each reason's last line was written. */
  const refusedAt = new Map<CallerRefusal, number>();
  return callerAddressReader({
    secrets,
    nowSec,
    onVerified: () => {
      if (seen) return;
      seen = true;
      opsLog("website_caller_seen", {});
    },
    onRefused: (reason) => {
      const at = nowSec();
      const last = refusedAt.get(reason);
      // A line when this reason has none yet, when a minute or more has passed since its last one,
      // or when the clock reads earlier than that last one (a clock stepped back, which would
      // otherwise keep the reason quiet for the step and a minute). Written so that a clock which
      // reads NaN keeps a reason quiet after its first line: both comparisons are then false.
      if (last !== undefined && !(at - last >= REFUSED_LINE_EVERY_SEC || at < last)) return;
      refusedAt.set(reason, at);
      opsLog("website_caller_refused", { reason });
    },
  });
}

/**
 * The reader of an app built without one, as a test builds it: it holds no secret, so every
 * caller is the address the reverse proxy wrote, and it writes no line. The API's start never uses
 * it: it builds its own with `websiteCallerAddress`.
 */
export const callerAddressWithoutSecret: (c: HeaderBearing) => string = callerAddressReader({
  secrets: [],
  nowSec: () => Math.floor(Date.now() / 1000),
});
