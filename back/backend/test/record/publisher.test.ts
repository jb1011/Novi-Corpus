/**
 * Publishing a text part by part, on a fake chain that keeps texts as the contract does and that
 * can lag, fail at any call, lose a transaction or raise its price. The caller is a small store in
 * memory. What the contract itself does with these calls is in `publisher.int.test.ts`.
 */
import {
  type Address,
  type Hex,
  bytesToHex,
  createPublicClient,
  createWalletClient,
  encodeErrorResult,
  encodeFunctionData,
  keccak256,
  pad,
  parseTransaction,
  toFunctionSelector,
  toHex,
} from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { treasuryRecordAbi } from "../../src/abis/generated";
import { ArcAdapter } from "../../src/adapters/arc/arcAdapter";
import { resetSenderNonces } from "../../src/adapters/arc/senderLock";
import {
  PUBLISH_MAX_GAS_PRICE_WEI,
  PUBLISH_TIP_WEI,
  type PublishOutcome,
  type RecordCall,
  draftIdOf,
  partsOfText,
  publishText,
  publisherChainOf,
} from "../../src/record/publisher";
import {
  FAKE_GAS,
  FakeProgressStore,
  FakePublisherChain,
  NODE_WORDS,
  inShort,
  sendsOf,
  textOfLength,
} from "../helpers/fakePublisherChain";
import {
  FAKE_NODE_CHAIN,
  type FakeRpcNode,
  LOCAL_TEST_ACCOUNT,
  type NodeAnswer,
  fakeRpcNode,
  nodeRevert,
} from "../helpers/fakeRpcNode";
import { fillLikeArc, fillUnavailable } from "../helpers/nodeTransport";

/** The length of the Charter once filled in: 11 parts and a seal. */
const CHARTER = textOfLength(83_500);
const CHARTER_ID = keccak256(CHARTER);
/** Two parts and a seal. */
const TWO_PARTS = textOfLength(8_193);
const GWEI = 1_000_000_000n;

/** One pass over `text`, which may last `forMs` on the chain's clock. */
function pass(
  chain: FakePublisherChain,
  store: FakeProgressStore,
  text: Uint8Array = CHARTER,
  forMs = 600_000,
): Promise<PublishOutcome> {
  return publishText(chain, text, {
    known: store.known,
    beforeSend: store.beforeSend,
    onSent: store.onSent,
    onProgress: store.onProgress,
    until: chain.nowMs + forMs,
    now: () => chain.nowMs,
    sleep: chain.sleep,
  });
}

/** `text`, and nothing else, is published. */
function expectPublished(chain: FakePublisherChain, text: Uint8Array = CHARTER): void {
  const texts = chain.texts();
  expect(texts).toHaveLength(1);
  expect(Buffer.compare(texts[0]!, text)).toBe(0);
}

let lines: string[];
beforeEach(() => {
  lines = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
});
afterEach(() => {
  // No text of a node in a log line, whatever the test.
  expect(lines.join("\n")).not.toContain(NODE_WORDS);
  vi.restoreAllMocks();
});

describe("the parts of a text", () => {
  test("8,192 bytes each, in order, the rest last", () => {
    expect(partsOfText(textOfLength(1)).map((part) => part.length)).toEqual([1]);
    expect(partsOfText(textOfLength(8_192)).map((part) => part.length)).toEqual([8_192]);
    expect(partsOfText(TWO_PARTS).map((part) => part.length)).toEqual([8_192, 1]);
    expect(partsOfText(CHARTER).map((part) => part.length)).toEqual([
      ...Array<number>(10).fill(8_192),
      1_580,
    ]);
    expect(Buffer.concat(partsOfText(CHARTER)).equals(CHARTER)).toBe(true);
  });

  test("a text the contract cannot hold is refused before anything is asked", async () => {
    expect(partsOfText(textOfLength(131_072))).toHaveLength(16);
    for (const length of [0, 131_073]) {
      const chain = new FakePublisherChain();
      expect(() => partsOfText(textOfLength(length))).toThrow("1 to 131072 bytes");
      await expect(pass(chain, new FakeProgressStore(), textOfLength(length))).rejects.toThrow(
        "1 to 131072 bytes",
      );
      expect(chain.calls).toEqual([]);
    }
  });

  test("a draft's name comes from the text and the attempt", () => {
    // keccak256(abi.encode("novi.record-draft/1", fingerprint, uint256(attempt))), written out.
    const word = (n: number) => n.toString(16).padStart(64, "0");
    const name = Buffer.from("novi.record-draft/1").toString("hex").padEnd(64, "0");
    const encoded = `0x${word(0x60)}${CHARTER_ID.slice(2)}${word(2)}${word(19)}${name}` as Hex;
    expect(draftIdOf(CHARTER_ID, 2)).toBe(keccak256(encoded));
    expect(draftIdOf(CHARTER_ID, 1)).not.toBe(draftIdOf(CHARTER_ID, 2));
  });
});

describe("what is sent", () => {
  test("8,192 bytes: one publish", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    const text = textOfLength(8_192);
    expect(await pass(chain, store, text)).toEqual({
      status: "published",
      fingerprint: keccak256(text),
      sent: 1,
    });
    expect(inShort(chain.sent, text)).toEqual(["publish"]);
    expect(store.lastSend?.gives).toEqual({ attempt: 1, staged: 0, of: 1 });
    expectPublished(chain, text);
  });

  test("8,193 bytes: two parts and a seal", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    expect(await pass(chain, store, TWO_PARTS)).toMatchObject({ status: "published", sent: 3 });
    expect(inShort(chain.sent, TWO_PARTS)).toEqual(["1:1", "1:2", "1:seal"]);
    expect(store.at).toEqual({ attempt: 1, staged: 2, of: 3 });
    expectPublished(chain, TWO_PARTS);
  });

  test("83,500 bytes: 11 parts in order and a seal", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    expect(await pass(chain, store)).toEqual({
      status: "published",
      fingerprint: CHARTER_ID,
      sent: 12,
    });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(1, 11));
    expect(store.counted).toBe(12);
    // The seal's own point repeats the full count.
    expect(store.lastSend?.gives).toEqual({ attempt: 1, staged: 11, of: 12 });
    expectPublished(chain);
  });

  test("every send carries the estimate as its gas, 100 gwei at most, and a tip of 5", async () => {
    const chain = new FakePublisherChain();
    chain.price = 1n;
    await pass(chain, new FakeProgressStore());
    expect(chain.sent).toHaveLength(12);
    expect(PUBLISH_TIP_WEI).toBe(5n * GWEI);
    for (const { gas, fees } of chain.sent) {
      expect(gas).toBe(FAKE_GAS);
      expect(fees).toEqual({ maxFeePerGas: 100n * GWEI, maxPriorityFeePerGas: 5n * GWEI });
    }
  });

  test("a text already published, by us or by another address: nothing", async () => {
    const chain = new FakePublisherChain();
    await pass(chain, new FakeProgressStore());
    const published = { status: "published", fingerprint: CHARTER_ID, sent: 0 };
    expect(await pass(chain, new FakeProgressStore())).toEqual(published);
    expect(chain.sent).toHaveLength(12);

    const other = new FakePublisherChain();
    other.publishedByAnother(CHARTER);
    expect(await pass(other, new FakeProgressStore())).toEqual(published);
    expect(other.sent).toEqual([]);
  });

  test("two calls at once for one text: 12 sends in all", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    const both = await Promise.all([pass(chain, store), pass(chain, store)]);
    expect(both).toEqual([
      { status: "published", fingerprint: CHARTER_ID, sent: 12 },
      { status: "published", fingerprint: CHARTER_ID, sent: 0 },
    ]);
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(1, 11));
  });

  test("the second of two calls reads what is known once the first is done", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    // The first ends at its limit of time, with part 3 taken and not mined.
    chain.minedAfterMs = 10_000;
    const [first, second] = await Promise.all([
      pass(chain, store, CHARTER, 25_000),
      pass(chain, store),
    ]);
    expect(first).toEqual({
      status: "pending",
      why: "time",
      at: { attempt: 1, staged: 2, of: 12 },
    });
    // Had it read before the lock, it would not know of the third send.
    expect(second).toMatchObject({ status: "pending", why: "unmined" });
    expect(inShort(chain.sent, CHARTER)).toEqual(["1:1", "1:2", "1:3"]);
  });
});

describe("a pass that stopped", () => {
  test("after part 4: parts 5 to 11 and the seal, and nothing else", async () => {
    const chain = new FakePublisherChain();
    const store = new FakeProgressStore(4);
    const at = { attempt: 1, staged: 4, of: 12 };
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "sends", at });
    expect(store.at).toEqual(at);
    store.limit = 12;
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 8 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(1, 11));
    expectPublished(chain);
  });

  test("with nothing kept at all: the chain says where the work stands", async () => {
    const chain = new FakePublisherChain();
    await pass(chain, new FakeProgressStore(4));
    expect(await pass(chain, new FakeProgressStore())).toMatchObject({ sent: 8 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(1, 11));
    expectPublished(chain);
  });

  /**
   * The pass stopped at each of its calls of the chain in turn, and at each send once more with
   * the node keeping the transaction and only its answer lost. Then passes, with what the store
   * kept, until the text is published. Gives the sends of each case.
   */
  async function* everyStop(text: Uint8Array, setup: Partial<FakePublisherChain> = {}) {
    const newChain = () => Object.assign(new FakePublisherChain(), setup);
    const whole = newChain();
    await pass(whole, new FakeProgressStore(), text);
    const stops = whole.calls.flatMap((name, i) =>
      (name === "send" ? [false, true] : [false]).map((taken) => ({ name, at: i + 1, taken })),
    );
    for (const { name, at, taken } of stops) {
      const [chain, store] = [newChain(), new FakeProgressStore()];
      chain.fail = { at, taken };
      expect(await pass(chain, store, text)).toMatchObject({ status: "pending", why: "chain" });
      expect(chain.calls).toHaveLength(at);
      for (let passes = 1; (await pass(chain, store, text)).status !== "published"; passes++)
        if (passes === 10) throw new Error(`stopped at call ${at}, never published`);
      expectPublished(chain, text);
      const which = `stopped at call ${at}, ${name}${taken ? ", its answer lost" : ""}`;
      yield { which, name, sends: inShort(chain.sent, text) };
    }
  }

  test("at any call of the chain, in turn: published word for word, no send paid twice", async () => {
    const stops: Record<string, number> = {};
    for await (const { which, name, sends } of everyStop(CHARTER)) {
      expect(sends, which).toEqual(sendsOf(1, 11));
      stops[name] = (stops[name] ?? 0) + 1;
    }
    expect(stops).toEqual({
      isPublished: 2,
      hasUnminedSends: 1,
      stagedFingerprint: 12,
      gasPrice: 12,
      estimate: 12,
      send: 24,
      outcome: 12,
    });
  });

  test("the same while calls take time and a transaction is mined later: no part paid twice", async () => {
    // The closing send is left out: a seal mined between the first read of a pass and the next one
    // is sent again. It changes nothing on chain, and costs its gas.
    const text = textOfLength(20_000);
    for await (const { which, sends } of everyStop(text, { callMs: 100, minedAfterMs: 250 }))
      expect(
        sends.filter((send) => send !== "1:seal"),
        which,
      ).toEqual(["1:1", "1:2", "1:3"]);
  });
});

describe("a draft that no longer holds the text's beginning", () => {
  const parts = partsOfText(CHARTER);
  const spoil = (chain: FakePublisherChain, attempt: number) =>
    chain.stage(draftIdOf(CHARTER_ID, attempt), [...parts.slice(0, 4), parts[3]!]);

  test("part 4 twice: it is left, and attempt 2 publishes", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    spoil(chain, 1);
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 12 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(2, 11));
    expect(store.at).toEqual({ attempt: 2, staged: 11, of: 12 });
    expectPublished(chain);
  });

  test("with 4 parts seen mined in attempt 1: attempt 2, not a node that lags", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    spoil(chain, 1);
    store.at = { attempt: 1, staged: 4, of: 12 };
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 12 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(2, 11));
  });

  test("a pass goes on in the attempt that is known", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    chain.stage(draftIdOf(CHARTER_ID, 3), parts.slice(0, 2));
    store.at = { attempt: 3, staged: 2, of: 12 };
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 10 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(3, 11, 3));
  });

  test("ten spoiled drafts: nothing more is sent", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    for (let attempt = 1; attempt <= 10; attempt++) spoil(chain, attempt);
    expect(await pass(chain, store)).toEqual({
      status: "pending",
      why: "attempts",
      at: { attempt: 10, staged: 0, of: 12 },
    });
    expect(chain.sent).toEqual([]);
  });

  test("the whole text and one part more is never sealed", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    chain.stage(draftIdOf(CHARTER_ID, 1), [...parts, parts[10]!]);
    store.at = { attempt: 1, staged: 11, of: 12 };
    await pass(chain, store);
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(2, 11));
    expectPublished(chain);
  });
});

describe("a node that answers from behind", () => {
  test("after every part and before the seal: no part twice, the same attempt", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    chain.behindMs = 2_500;
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 12 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(1, 11));
    expect(store.at?.attempt).toBe(1);
    // Read again after each of the 12 sends, three times, one second apart.
    expect(chain.nowMs).toBe(new FakePublisherChain().nowMs + 12 * 3_000);
    expectPublished(chain);
  });

  test("a lag that lasts: node_behind after five more reads, and nothing sent on it", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    chain.behindMs = 60_000;
    const at = { attempt: 1, staged: 1, of: 12 };
    const reads = () => chain.calls.filter((name) => name === "stagedFingerprint").length;
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "node_behind", at });
    expect(reads()).toBe(1 + 6);
    // The next pass knows the part was mined, so the draft that reads empty is not started again.
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "node_behind", at });
    expect(reads()).toBe(1 + 6 + 6);
    expect(inShort(chain.sent, CHARTER)).toEqual(["1:1"]);

    chain.behindMs = 0;
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 11 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(1, 11));
  });

  test("after a publish: isPublished is read again the same way", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    const text = textOfLength(900);
    chain.behindMs = 2_500;
    expect(await pass(chain, store, text)).toMatchObject({ status: "published", sent: 1 });

    const slow = new FakePublisherChain();
    slow.behindMs = 60_000;
    expect(await pass(slow, new FakeProgressStore(), text)).toEqual({
      status: "pending",
      why: "node_behind",
      at: { attempt: 1, staged: 0, of: 1 },
    });
    expect(slow.calls.filter((name) => name === "isPublished")).toHaveLength(1 + 6);
    expect(inShort(slow.sent, text)).toEqual(["publish"]);
  });
});

describe("the last send of an earlier pass", () => {
  /** A pass that stops with part 5 taken by the node and its outcome not read. */
  async function stoppedOnPart5(next?: FakePublisherChain["next"]) {
    const chain = new FakePublisherChain();
    chain.minedAfterMs = 1;
    const store = new FakeProgressStore(5);
    const { beforeSend } = store;
    const stopping = Object.assign(store, {
      beforeSend: () => {
        if (store.at?.staged === 4) {
          chain.next = next;
          chain.fail = { on: "outcome" };
        }
        return beforeSend();
      },
    });
    expect(await pass(chain, stopping)).toMatchObject({ status: "pending", why: "chain" });
    Object.assign(store, { beforeSend: () => true });
    expect(store.at).toEqual({ attempt: 1, staged: 4, of: 12 });
    expect(store.lastSend?.gives).toEqual({ attempt: 1, staged: 5, of: 12 });
    return { chain, store };
  }

  test("mined, while the draft reads one part short: that part is not sent again", async () => {
    const { chain, store } = await stoppedOnPart5();
    await chain.sleep(1_000);
    chain.behindMs = 2_500;
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 7 });
    expect(inShort(chain.sent, CHARTER)).toEqual(sendsOf(1, 11));
  });

  test("mined: the point it gives is kept before anything else is sent", async () => {
    const { chain, store } = await stoppedOnPart5();
    await chain.sleep(1_000);
    chain.price = 101n * GWEI;
    const at = { attempt: 1, staged: 5, of: 12 };
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "gas_price", at });
    expect(store.at).toEqual(at);
  });

  test("lost: held for 120 seconds, then the pass goes on from the chain", async () => {
    const { chain, store } = await stoppedOnPart5("lost");
    const at = { attempt: 1, staged: 4, of: 12 };
    const sentAtMs = store.lastSend!.sentAtMs;
    for (const after of [30_000, 119_999]) {
      chain.nowMs = sentAtMs + after;
      expect(await pass(chain, store)).toEqual({ status: "pending", why: "unmined", at });
    }
    expect(chain.sent).toHaveLength(5);
    chain.nowMs = sentAtMs + 121_000;
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 8 });
    // The node lost the first part 5, so the chain holds one.
    expect(inShort(chain.sent, CHARTER)).toEqual([
      ...sendsOf(1, 5).slice(0, 5),
      ...sendsOf(1, 11, 5),
    ]);
    expectPublished(chain);
  });

  test("not mined and still held by the node: it holds everything, however old", async () => {
    const { chain, store } = await stoppedOnPart5("stuck");
    for (const after of [30_000, 121_000, 86_400_000]) {
      chain.nowMs = store.lastSend!.sentAtMs + after;
      expect(await pass(chain, store)).toMatchObject({ status: "pending", why: "unmined" });
    }
    expect(chain.sent).toHaveLength(5);
  });

  test("refused when it was mined: the pass goes on from the chain", async () => {
    const { chain, store } = await stoppedOnPart5("out of gas");
    await chain.sleep(1_000);
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 8 });
    expectPublished(chain);
  });
});

describe("why nothing more is sent", () => {
  const start = { attempt: 1, staged: 0, of: 12 };

  test.each([
    "isPublished",
    "stagedFingerprint",
    "hasUnminedSends",
    "gasPrice",
    "estimate",
    "send",
    "outcome",
  ] as const)("%s throws: chain, and the pass ends there", async (name) => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    chain.fail = { on: name };
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "chain", at: start });
    expect(chain.calls.at(-1)).toBe(name);
    expect(chain.sent).toHaveLength(name === "outcome" ? 1 : 0);
    expect(lines).toEqual([]);
  });

  test("a last send that cannot be asked about: chain, and the rest is not asked", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    store.lastSend = { hash: pad("0x5"), sentAtMs: chain.nowMs, gives: { ...start, staged: 1 } };
    chain.fail = { on: "outcome" };
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "chain", at: start });
    expect(chain.calls).toEqual(["isPublished", "outcome"]);
  });

  test("a transaction of the sending key not mined yet, whatever it is for: unmined", async () => {
    for (const text of [CHARTER, textOfLength(900)]) {
      const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
      chain.next = "stuck";
      await chain.send({ fn: "publish", args: ["0x01"] }, FAKE_GAS, {
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      });
      expect(await pass(chain, store, text)).toMatchObject({ status: "pending", why: "unmined" });
      expect(chain.sent).toHaveLength(1);
      expect(store.counted).toBe(0);
    }
  });

  test("a price of 101 gwei: nothing is sent, and at 100 it is", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    chain.price = 101n * GWEI;
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "gas_price", at: start });
    chain.price = PUBLISH_MAX_GAS_PRICE_WEI + 1n;
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "gas_price", at: start });
    expect(chain.sent).toEqual([]);
    expect(store.counted).toBe(0);
    chain.price = 100n * GWEI;
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 12 });
  });

  test("a price that jumps on the way: the pass waits where it is", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    const { onProgress } = store;
    Object.assign(store, {
      onProgress: (at: Parameters<typeof onProgress>[0]) => {
        onProgress(at);
        if (at.staged === 3) chain.price = 101n * GWEI;
      },
    });
    const at = { attempt: 1, staged: 3, of: 12 };
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "gas_price", at });
    chain.price = 20n * GWEI;
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 9 });
  });

  test("a call that would revert, three times: reverted, and no send is counted", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    vi.spyOn(chain, "estimate").mockResolvedValue(null);
    for (let i = 0; i < 3; i++)
      expect(await pass(chain, store)).toEqual({ status: "pending", why: "reverted", at: start });
    expect(store.counted).toBe(0);
    expect(chain.sent).toEqual([]);
  });

  test("a send refused when it is mined: reverted, with one line that names it", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    chain.next = "out of gas";
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "reverted", at: start });
    expect(chain.sent).toHaveLength(1);
    expect(store.at).toBeNull();
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        opslog: "record_text_send_reverted",
        at: expect.any(String),
        level: "error",
        fingerprint: CHARTER_ID,
        txHash: store.lastSend!.hash,
      },
    ]);
  });

  test("the caller's ceiling is reached: sends", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore(0)];
    expect(await pass(chain, store)).toEqual({ status: "pending", why: "sends", at: start });
    expect(chain.sent).toEqual([]);
  });

  test("the time is up after part 2, or while part 3 is not mined yet", async () => {
    const at = { attempt: 1, staged: 2, of: 12 };
    for (const [forMs, sent] of [
      [20_000, 2],
      [25_000, 3],
    ] as const) {
      const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
      chain.minedAfterMs = 10_000;
      expect(await pass(chain, store, CHARTER, forMs)).toEqual({
        status: "pending",
        why: "time",
        at,
      });
      expect(chain.sent).toHaveLength(sent);
      expect(store.at).toEqual(at);
      expect(store.lastSend?.gives.staged).toBe(sent);
    }
  });

  test("a fault of the caller's own is thrown on, and frees the text for the next call", async () => {
    const [chain, store] = [new FakePublisherChain(), new FakeProgressStore()];
    const broken = Object.assign(new FakeProgressStore(), {
      onSent: () => {
        throw new Error("the table is locked");
      },
    });
    await expect(pass(chain, broken)).rejects.toThrow("the table is locked");
    expect(chain.sent).toHaveLength(1);
    expect(await pass(chain, store)).toMatchObject({ status: "published", sent: 11 });
  });
});

describe("the chain production runs on", () => {
  const RECORD = "0x00000000000000000000000000000000000000D1" as Address;
  const OTHER = "0x00000000000000000000000000000000000000D2" as Address;
  const DRAFT = draftIdOf(CHARTER_ID, 1);
  const FEES = { maxFeePerGas: 100n * GWEI, maxPriorityFeePerGas: 5n * GWEI };
  const PUBLISH: RecordCall = { fn: "publish", args: [bytesToHex(textOfLength(900))] };

  beforeEach(() => resetSenderNonces());

  function on(node: FakeRpcNode, recordCallTarget: Address | undefined = RECORD) {
    const client = createPublicClient({ chain: FAKE_NODE_CHAIN, transport: node.transport });
    const arc = new ArcAdapter({
      publicClient: client,
      managerWallet: createWalletClient({
        account: LOCAL_TEST_ACCOUNT,
        chain: FAKE_NODE_CHAIN,
        transport: node.transport,
      }),
      chainId: FAKE_NODE_CHAIN.id,
      identityRegistry: OTHER,
      recordCallTarget,
    });
    return { arc, chain: publisherChainOf({ arc, client, treasuryRecord: RECORD }) };
  }

  /** A node that gives `answer` to `method`. */
  const nodeWith = (method: string, answer: NodeAnswer | ((params: unknown[]) => NodeAnswer)) =>
    fakeRpcNode({
      answer: (asked, params) =>
        asked === method ? (typeof answer === "function" ? answer(params) : answer) : undefined,
    });

  describe("a call to the record", () => {
    const data = encodeFunctionData({
      abi: treasuryRecordAbi,
      functionName: "stagePart",
      args: [DRAFT, "0x01"],
    });
    const gas = 6_500_000n;

    test("only to the configured record", async () => {
      const node = fillUnavailable();
      const { arc } = on(node);
      await expect(
        arc.prepareRecordCall({ to: RECORD, data, gas, ...FEES }),
      ).resolves.toMatchObject({ to: RECORD, data, gas, ...FEES });
      const asked = node.calls.length;
      await expect(arc.prepareRecordCall({ to: OTHER, data, gas, ...FEES })).rejects.toThrow(
        "goes to the configured Treasury Record and nowhere else",
      );
      const unset = new ArcAdapter({
        publicClient: createPublicClient({ chain: FAKE_NODE_CHAIN, transport: node.transport }),
        managerWallet: createWalletClient({
          account: LOCAL_TEST_ACCOUNT,
          chain: FAKE_NODE_CHAIN,
          transport: node.transport,
        }),
        chainId: FAKE_NODE_CHAIN.id,
        identityRegistry: OTHER,
      });
      await expect(unset.prepareRecordCall({ to: RECORD, data, gas, ...FEES })).rejects.toThrow(
        "goes to the configured Treasury Record and nowhere else",
      );
      // Refused before the node is asked anything.
      expect(node.calls).toHaveLength(asked);
    });

    test("only to publish, stagePart and publishStaged", async () => {
      const { arc } = on(fillUnavailable());
      const allowed = [
        data,
        encodeFunctionData({ abi: treasuryRecordAbi, functionName: "publish", args: ["0x01"] }),
        encodeFunctionData({
          abi: treasuryRecordAbi,
          functionName: "publishStaged",
          args: [DRAFT],
        }),
      ];
      for (const good of allowed)
        await expect(
          arc.prepareRecordCall({ to: RECORD, data: good, gas, ...FEES }),
        ).resolves.toMatchObject({ data: good });

      // Every other write of the contract, and bytes that name no function.
      const others = treasuryRecordAbi.flatMap((item) =>
        item.type === "function" &&
        item.stateMutability === "nonpayable" &&
        !["publish", "stagePart", "publishStaged"].includes(item.name)
          ? [toFunctionSelector(item)]
          : [],
      );
      expect(others.length).toBeGreaterThan(0);
      for (const bad of [...others, "0x", "0x01", data.slice(0, 8)] as Hex[])
        await expect(
          arc.prepareRecordCall({ to: RECORD, data: bad, gas, ...FEES }),
        ).rejects.toThrow("only publishes texts");
    });
  });

  test.each([
    ["a node that fills transactions with fees of its own", fillLikeArc],
    ["a node that does not", fillUnavailable],
  ])("a send, on %s: the call, its gas and our two fees", async (_, node) => {
    const target = node({ pendingNonce: 7 });
    const { chain } = on(target);
    const hash = await chain.send(PUBLISH, 757_693n, FEES);
    expect(target.raw).toHaveLength(1);
    expect(hash).toBe(keccak256(target.raw[0]!));
    const { to, data, gas, maxFeePerGas, maxPriorityFeePerGas, nonce, value } = parseTransaction(
      target.raw[0]!,
    );
    expect({ to, data, gas, maxFeePerGas, maxPriorityFeePerGas, nonce, value }).toEqual({
      to: RECORD.toLowerCase(),
      data: encodeFunctionData({
        abi: treasuryRecordAbi,
        functionName: "publish",
        args: [PUBLISH.args[0] as Hex],
      }),
      gas: 757_693n,
      ...FEES,
      nonce: 7,
      value: undefined,
    });
  });

  test("the estimate has 10 percent more, and none above the most one transaction may use", async () => {
    const estimated = (gas: bigint): Promise<bigint | null> =>
      on(nodeWith("eth_estimateGas", { result: toHex(gas) })).chain.estimate(PUBLISH);
    expect(await estimated(1_000_000n)).toBe(1_100_000n);
    expect(await estimated(15_252_015n)).toBe(16_777_216n);
    expect(await estimated(15_252_016n)).toBeNull();
  });

  test("the estimate names no fee, so the balance of the key does not shape it", async () => {
    const node = nodeWith("eth_estimateGas", { result: "0x1" });
    await on(node).chain.estimate(PUBLISH);
    expect(node.requests.map(({ method }) => method)).toEqual(["eth_estimateGas"]);
    expect(Object.keys(node.requests[0]!.params[0] as object).sort()).toEqual([
      "data",
      "from",
      "to",
    ]);
  });

  test("a call that would revert has no estimate; a node that fails is not one", async () => {
    const refused = encodeErrorResult({ abi: treasuryRecordAbi, errorName: "DraftSealed" });
    for (const answer of [nodeRevert(refused), nodeRevert()])
      expect(await on(nodeWith("eth_estimateGas", answer)).chain.estimate(PUBLISH)).toBeNull();
    const throttled = { httpStatus: 429, body: "slow down" };
    await expect(
      on(nodeWith("eth_estimateGas", throttled)).chain.estimate(PUBLISH),
    ).rejects.toThrow();
  });

  test("a draft's fingerprint is asked as the sending key, and only EmptyText means none", async () => {
    const node = nodeWith("eth_call", { result: CHARTER_ID });
    expect(await on(node).chain.stagedFingerprint(DRAFT)).toBe(CHARTER_ID);
    expect(node.requests[0]!.params[0]).toMatchObject({
      from: LOCAL_TEST_ACCOUNT.address,
      to: RECORD,
      data: encodeFunctionData({
        abi: treasuryRecordAbi,
        functionName: "publishStaged",
        args: [DRAFT],
      }),
    });

    const revert = (errorName: "EmptyText" | "DraftSealed") =>
      nodeRevert(encodeErrorResult({ abi: treasuryRecordAbi, errorName }));
    const asked = (answer: NodeAnswer) =>
      on(nodeWith("eth_call", answer)).chain.stagedFingerprint(DRAFT);
    expect(await asked(revert("EmptyText"))).toBeNull();
    for (const answer of [
      revert("DraftSealed"),
      nodeRevert(),
      { error: { code: -32603, message: "internal error" } },
      { httpStatus: 429, body: "slow down" },
    ])
      await expect(asked(answer)).rejects.toThrow();
  });

  test("the key has a send not mined yet when its pending count is above its latest", async () => {
    const unmined = (pending: number, latest: number) =>
      on(
        nodeWith("eth_getTransactionCount", ([address, tag]) => {
          expect(address).toBe(LOCAL_TEST_ACCOUNT.address);
          return { result: toHex(tag === "pending" ? pending : latest) };
        }),
      ).chain.hasUnminedSends();
    expect(await unmined(8, 7)).toBe(true);
    expect(await unmined(7, 7)).toBe(false);
  });

  test("the price is the node's eth_gasPrice", async () => {
    const node = nodeWith("eth_gasPrice", { result: toHex(20n * GWEI) });
    expect(await on(node).chain.gasPrice()).toBe(20n * GWEI);
  });

  test("an adapter with no key of its own is refused", () => {
    const client = createPublicClient({
      chain: FAKE_NODE_CHAIN,
      transport: fillUnavailable().transport,
    });
    const arc = { platformAddress: undefined } as unknown as ArcAdapter;
    expect(() => publisherChainOf({ arc, client, treasuryRecord: RECORD })).toThrow(
      "no sending key",
    );
  });
});
