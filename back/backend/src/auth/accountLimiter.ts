import { TokenBucket } from "../api/routes/agentBook";

/** How many new accounts one network may open before its bucket has to refill. */
export const NEW_ACCOUNT_BURST = 10;
/** Ten new accounts an hour, spread across the hour. */
export const NEW_ACCOUNT_REFILL_PER_SECOND = NEW_ACCOUNT_BURST / 3600;
/** The most networks kept at once; the least recently used is dropped first. */
export const NEW_ACCOUNT_MAX_KEYS = 10_000;

/**
 * THE NEW ACCOUNTS A NETWORK MAY OPEN: one bucket per caller key, bounded and least-recently-used,
 * built as `foundingLimiter` (`src/founding/config.ts`) is. `POST /auth/verify` takes a token only
 * for a wallet no account holds, before it opens one; a wallet that has an account never takes
 * one. The key is the last `X-Forwarded-For` entry (`callerKey`), never stored.
 */
export function newAccountLimiter(): (callerKey: string) => boolean {
  const clients = new Map<string, TokenBucket>();
  return (callerKey) => {
    const found = clients.get(callerKey);
    if (found) {
      clients.delete(callerKey);
      clients.set(callerKey, found);
      return found.take();
    }
    const fresh = new TokenBucket(NEW_ACCOUNT_BURST, NEW_ACCOUNT_REFILL_PER_SECOND);
    clients.set(callerKey, fresh);
    while (clients.size > NEW_ACCOUNT_MAX_KEYS) {
      const oldest = clients.keys().next().value;
      if (oldest === undefined) break;
      clients.delete(oldest);
    }
    return fresh.take();
  };
}
