/**
 * ONE BUCKET PER KEY, BOUNDED AND LEAST RECENTLY USED (`boundedLimiter`): what the new accounts'
 * limiter, the founding form's and the public legal-body reads' share. A key seen first gets a
 * full bucket; every use of a key moves it to the back; past the bound the key used longest ago
 * is dropped, and comes back with a full bucket.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { boundedLimiter } from "../../src/auth/boundedLimiter";

const T = 1_797_000_000_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T);
});
afterEach(() => vi.useRealTimers());

describe("boundedLimiter", () => {
  test("one bucket per key: the same key answers the same bucket, another key its own", () => {
    const bucketOf = boundedLimiter(2, 0, 10);
    const a = bucketOf("a");
    expect(bucketOf("a")).toBe(a);
    expect(bucketOf("b")).not.toBe(a);
    expect(a.take()).toBe(true);
    expect(a.take()).toBe(true);
    expect(bucketOf("a").take()).toBe(false);
    expect(bucketOf("b").take()).toBe(true);
  });

  test("the key dropped past the bound is the least recently USED, not the first made", () => {
    const bucketOf = boundedLimiter(1, 0, 2);
    const first = bucketOf("first");
    const second = bucketOf("second");
    expect(first.take()).toBe(true);
    expect(second.take()).toBe(true);
    // The first key is used again after the second: the second is now the one used longest ago.
    expect(bucketOf("first")).toBe(first);
    bucketOf("third");
    // The first is kept, its bucket still spent; the second was dropped and starts anew.
    expect(bucketOf("first")).toBe(first);
    expect(first.take()).toBe(false);
    const again = bucketOf("second");
    expect(again).not.toBe(second);
    expect(again.take()).toBe(true);
  });

  test("a bucket refills at its rate, never above its burst", () => {
    const bucketOf = boundedLimiter(2, 0.5, 10);
    const bucket = bucketOf("a");
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
    // Half a token a second: a whole token only past two seconds.
    vi.setSystemTime(T + 1000);
    expect(bucket.take()).toBe(false);
    vi.setSystemTime(T + 2500);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
    // An hour on, it holds its burst and no more.
    vi.setSystemTime(T + 3_604_000);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });
});
