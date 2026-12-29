import { boundedLimiter } from "./boundedLimiter";

/** How many new accounts one network may open before its bucket has to refill. */
export const NEW_ACCOUNT_BURST = 10;
/** Ten new accounts an hour, spread across the hour. */
export const NEW_ACCOUNT_REFILL_PER_SECOND = NEW_ACCOUNT_BURST / 3600;
/** The most networks kept at once; the least recently used is dropped first. */
export const NEW_ACCOUNT_MAX_KEYS = 10_000;

/**
 * THE NEW ACCOUNTS A NETWORK MAY OPEN: one bucket per caller key, bounded and least recently used
 * (`boundedLimiter`). `POST /auth/verify` takes a token only for a wallet no account holds, before
 * it opens one; a wallet that has an account never takes one. The key is the caller's address as
 * `callerAddress` reads it (`deps.callerAddress`), never stored.
 */
export function newAccountLimiter(): (caller: string) => boolean {
  const bucketOf = boundedLimiter(
    NEW_ACCOUNT_BURST,
    NEW_ACCOUNT_REFILL_PER_SECOND,
    NEW_ACCOUNT_MAX_KEYS,
  );
  return (caller) => bucketOf(caller).take();
}
