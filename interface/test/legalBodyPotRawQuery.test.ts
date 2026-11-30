/**
 * The raw pot query's options (`potRawQueryOptions`): its data says what it was read for, and while
 * a key named since is read, the read before it stays as the query's data, so the done page's card
 * stays where it is (with a refusal's sentence, or a typed ceiling) instead of leaving the page and
 * coming back empty. Found in the live run on Arc testnet of 30 November 2026: after a key change
 * in another tab, "Start again" was refused with nothing sent, but its sentence vanished.
 */
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { potRawQueryOptions, type PotRawRead } from "@/lib/api/legalBodyHooks";
import { potAddresses, type PotAddresses } from "@/lib/legalBody/safePot";
import type { PotRaw } from "@/lib/legalBody/safePotRules";

const reads = vi.hoisted(() => ({
  calls: [] as { pot: string; agentWallet: string }[],
  after: [] as { pot: string; agentWallet: string; notBefore: bigint | null; alive: boolean }[],
  answer: (() => Promise.reject(new Error("not set"))) as (p: {
    pot: string;
    agentWallet: string;
  }) => Promise<unknown>,
}));

vi.mock("@/lib/legalBody/safePotRules", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/legalBody/safePotRules")>()),
  readPotRaw: (_client: unknown, _a: unknown, p: { pot: string; agentWallet: string }) => {
    reads.calls.push(p);
    return reads.answer(p);
  },
  readPotRawAfter: (
    _client: unknown,
    _a: unknown,
    p: { pot: string; agentWallet: string; notBefore: bigint | null },
    o: { alive: () => boolean },
  ) => {
    reads.after.push({ ...p, alive: o.alive() });
    return reads.answer(p);
  },
}));

const CHAIN = 5042002;
const T = potAddresses(CHAIN) as PotAddresses;
const POT = "0xB81f87236f98b916dB33D43Cc5BA89DeEFc09834" as const;
const OTHER_POT = "0xEE5335fA0390EcF8A3aD1E4E0d6c1A01142496E0" as const;
const P = "0x8fc8577bc0Ab3E01C7003f56Dc80a5621a515fE7" as const;
const Q = "0x52F78065c3dA03f92132a2Bd3fb51AEac4eFFaB9" as const;
/** Two reads told apart by their counter: only the shape of the data matters here. */
const RAW_FOR_P = { allowance: [BigInt(1), BigInt(0), BigInt(0), BigInt(0), BigInt(1)] } as unknown as PotRaw;
const RAW_FOR_Q = { allowance: [BigInt(2), BigInt(0), BigInt(0), BigInt(0), BigInt(2)] } as unknown as PotRaw;
const CLIENT = {} as Parameters<typeof potRawQueryOptions>[0]["client"];

const options = (
  pot: `0x${string}` | null,
  agentWallet: `0x${string}` | null,
  notBefore: bigint | null = null,
) => potRawQueryOptions({ chainId: CHAIN, pot, agentWallet, client: CLIENT, addresses: T, notBefore });

let client: QueryClient;
beforeEach(() => {
  reads.calls = [];
  reads.after = [];
  client = new QueryClient();
});
afterEach(() => client.clear());

/** The observer's result once `ok` holds of it. */
type Seen = { data?: PotRawRead; isError: boolean; isPlaceholderData: boolean };
async function until(observer: { getCurrentResult(): Seen }, ok: (r: Seen) => boolean) {
  for (let i = 0; i < 50; i += 1) {
    const r = observer.getCurrentResult();
    if (ok(r)) return r;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error("the query never got there");
}

describe("the raw pot query", () => {
  test("its data says the pot and the key it was read for, and when", async () => {
    reads.answer = async () => RAW_FOR_P;
    const observer = new QueryObserver(client, options(POT, P));
    const stop = observer.subscribe(() => {});
    const r = await until(observer, (x) => x.data !== undefined);
    expect(r.data).toMatchObject({ pot: POT, agentWallet: P, raw: RAW_FOR_P });
    expect(typeof r.data?.readAt).toBe("number");
    expect(reads.calls).toEqual([{ pot: POT, agentWallet: P }]);
    stop();
  });

  test("moved to a key named since, it keeps the last read (for the key it was made for) until the next one lands", async () => {
    reads.answer = async () => RAW_FOR_P;
    const observer = new QueryObserver(client, options(POT, P));
    const stop = observer.subscribe(() => {});
    await until(observer, (x) => x.data?.agentWallet === P);

    let land: (raw: PotRaw) => void = () => {};
    reads.answer = () => new Promise((done) => (land = done as (raw: PotRaw) => void));
    observer.setOptions(options(POT, Q));
    const waiting = observer.getCurrentResult();
    // The read for P stays, saying it is P's: a card drawn from it judges it against P, never Q.
    expect(waiting.data).toMatchObject({ pot: POT, agentWallet: P, raw: RAW_FOR_P });
    expect(waiting.isPlaceholderData).toBe(true);

    await until(observer, () => reads.calls.length === 2);
    land(RAW_FOR_Q);
    const landed = await until(observer, (x) => x.data?.agentWallet === Q);
    expect(landed.data).toMatchObject({ pot: POT, agentWallet: Q, raw: RAW_FOR_Q });
    expect(landed.isPlaceholderData).toBe(false);
    stop();
  });

  test("a read that fails is the query's error, never an answer, and it is not retried", async () => {
    reads.answer = async () => {
      throw new Error("the node did not answer");
    };
    const observer = new QueryObserver(client, options(POT, P));
    const stop = observer.subscribe(() => {});
    const r = await until(observer, (x) => x.isError);
    expect(r.data).toBeUndefined();
    expect(reads.calls).toHaveLength(1);
    stop();
  });

  test("after a transaction (its receipt's block given), the read is at or after that block through readPotRawAfter, under its own key; the card keeps the last read meanwhile", async () => {
    reads.answer = async () => RAW_FOR_P;
    const observer = new QueryObserver(client, options(POT, P));
    const stop = observer.subscribe(() => {});
    await until(observer, (x) => x.data !== undefined);
    expect(reads.after).toEqual([]);

    const BLOCK = BigInt(74_882_941);
    let land: (raw: PotRaw) => void = () => {};
    reads.answer = () => new Promise((done) => (land = done as (raw: PotRaw) => void));
    observer.setOptions(options(POT, P, BLOCK));
    expect(observer.getCurrentResult().data).toMatchObject({ agentWallet: P, raw: RAW_FOR_P });
    await until(observer, () => reads.after.length === 1);
    expect(reads.after[0]).toEqual({ pot: POT, agentWallet: P, notBefore: BLOCK, alive: true });
    land(RAW_FOR_Q);
    const landed = await until(observer, (x) => x.data?.raw === RAW_FOR_Q);
    expect(landed.isPlaceholderData).toBe(false);
    expect(reads.calls).toHaveLength(1);
    expect(options(POT, P, BLOCK).queryKey).not.toEqual(options(POT, P).queryKey);
    expect(options(POT, P, BLOCK).queryKey.at(-1)).toBe(BLOCK.toString());
    stop();
  });

  test("nothing is read until both addresses are given; the key names the chain and both, lowercased", () => {
    expect(options(null, P).enabled).toBe(false);
    expect(options(POT, null).enabled).toBe(false);
    expect(options(POT, P).enabled).toBe(true);
    expect(options(POT, P).queryKey).toEqual(options(POT.toLowerCase() as `0x${string}`, P.toLowerCase() as `0x${string}`).queryKey);
    expect(options(POT, P).queryKey).not.toEqual(options(OTHER_POT, P).queryKey);
    expect(options(POT, P).retry).toBe(false);
  });
});
