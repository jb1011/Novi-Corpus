const chains = new Map<string, Promise<unknown>>();

/** How many keys have work running or waiting. */
export const keysHeld = (): number => chains.size;

/** Serialize async work per key within this process. Single-process only (single-VPS/SQLite);
 *  a multi-process deployment would need an on-chain/db lock — superseded by Tier-0 batching. */
export function withKeyedLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const run = prev.then(
    () => fn(),
    () => fn(),
  ); // run regardless of the prior task's outcome
  const tail = run.then(
    () => undefined,
    () => undefined,
  ); // stored tail never rejects
  chains.set(key, tail);
  // The last one out forgets the key: some keys are a caller's own words, on an open door.
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return run;
}
