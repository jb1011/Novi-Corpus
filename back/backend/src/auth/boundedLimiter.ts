import { TokenBucket } from "../api/routes/agentBook";

/**
 * ONE BUCKET PER KEY, BOUNDED AND LEAST RECENTLY USED: the limiter the public doors share (the new
 * accounts', `accountLimiter.ts`; the founding form's, `founding/config.ts`; the public legal-body
 * reads', `createClientLimiter`; the legal body doors' buckets, `bucketsByKey` in
 * `api/routes/legalBodyOrders.ts`), each with its own numbers.
 *
 * A key seen for the first time gets a full bucket of `burst` tokens, refilled at
 * `refillPerSecond`. Every use of a key moves it to the back of the map, so its order is the order
 * of last use: past `maxKeys`, the key dropped is the one used longest ago, never a caller still
 * spending, and a dropped key comes back with a full bucket. Answers the key's bucket; `take()` on
 * it is the allowance.
 */
export function boundedLimiter(
  burst: number,
  refillPerSecond: number,
  maxKeys: number,
): (key: string) => TokenBucket {
  const buckets = new Map<string, TokenBucket>();
  return (key) => {
    const found = buckets.get(key);
    if (found !== undefined) {
      buckets.delete(key);
      buckets.set(key, found);
      return found;
    }
    const fresh = new TokenBucket(burst, refillPerSecond);
    buckets.set(key, fresh);
    while (buckets.size > maxKeys) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
    return fresh;
  };
}
