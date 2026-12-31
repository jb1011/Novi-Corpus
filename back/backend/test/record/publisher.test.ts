/**
 * Publishing a text part by part, on a fake chain that keeps texts, nonces and blocks as the real
 * one does, and whose nodes can lag, fail at any request, lose an answer or forget a transaction.
 * The caller is a small store in memory. What the contract itself does with these calls is in
 * `publisher.int.test.ts`.
 */
import {
  type Address,
  type Hex,
  bytesToHex,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  keccak256,
  parseTransaction,
  toFunctionSelector,
  toHex,
} from "viem";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { treasuryRecordAbi } from "../../src/abis/generated";
import { ArcAdapter } from "../../src/adapters/arc/arcAdapter";
import { resetSenderNonces } from "../../src/adapters/arc/senderLock";
import {
  PUBLISH_MAX_GAS_PRICE_WEI,
  type PublishProgress,
  type RecordCall,
  draftIdOf,
  partsOfText,
  publishText,
  publisherChainOf,
} from "../../src/record/publisher";
import {
  type Asked,
  FAKE_GAS,
  FIRST_NONCE,
  FakeProgressStore,
  type FakePublisherChain,
  FakeWorld,
  NODE_WORDS,
  expectPublished,
  fail,
  inShort,
  pass,
  sendsOf,
  textOfLength,
  watchLog,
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
const GWEI = 1_000_000_000n;
const START = { attempt: 1, staged: 0, of: 12 };

/** One pass on its own, to its end. */
const onePass = (
  chain: FakePublisherChain,
  store = new FakeProgressStore(),
  text = CHARTER,
  forMs?: number,
) => chain.world.run(pass(chain, text, { store, forMs }));

/** Runs `act` once, at the first request that is `asked`. */
function once(world: FakeWorld, asked: Asked, act: () => void | Promise<void>): void {
  world.before = async (now) => {
    if (now !== asked) return;
    world.before = () => {};
    await act();
  };
}

const { lines } = watchLog();

describe("the parts of a text", () => {
  test("8,192 bytes each, in order, the rest last", () => {
    const sizes = (length: number) => partsOfText(textOfLength(length)).map((part) => part.length);
    expect(sizes(1)).toEqual([1]);
    expect(sizes(8_192)).toEqual([8_192]);
    expect(sizes(8_193)).toEqual([8_192, 1]);
    expect(sizes(83_500)).toEqual([...Array<number>(10).fill(8_192), 1_580]);
    expect(Buffer.concat(partsOfText(CHARTER)).equals(CHARTER)).toBe(true);
  });

  test("a text the contract cannot hold is refused before anything is asked", async () => {
    expect(partsOfText(textOfLength(131_072))).toHaveLength(16);
    for (const length of [0, 131_073]) {
      const chain = new FakeWorld().server();
      expect(() => partsOfText(textOfLength(length))).toThrow("1 to 131072 bytes");
      await expect(onePass(chain, undefined, textOfLength(length))).rejects.toThrow(
        "1 to 131072 bytes",
      );
      expect(chain.world.asked).toEqual([]);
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
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    const text = textOfLength(8_192);
    expect(await onePass(world.server(), store, text)).toEqual({
      status: "published",
      fingerprint: keccak256(text),
      sent: 1,
    });
    expect(inShort(world.mined, text)).toEqual(["publish"]);
    // No draft was asked about, and there is no point between nothing and published.
    expect(world.asked).not.toContain("stagedFingerprint");
    expect(store.told).toEqual([]);
    expectPublished(world, text);
  });

  test("8,193 bytes: two parts and a seal", async () => {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    const text = textOfLength(8_193);
    expect(await onePass(world.server(), store, text)).toMatchObject({
      status: "published",
      sent: 3,
    });
    expect(inShort(world.mined, text)).toEqual(["1:1", "1:2", "1:seal"]);
    expect(store.told).toEqual([1, 2].map((staged) => ({ attempt: 1, staged, of: 3 })));
    expectPublished(world, text);
  });

  test("83,500 bytes: 11 parts in order and a seal, each hash and nonce kept before its send", async () => {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    expect(await onePass(world.server(), store)).toEqual({
      status: "published",
      fingerprint: CHARTER_ID,
      sent: 12,
    });
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
    expect(world.mined.map(({ nonce }) => nonce)).toEqual(
      Array.from({ length: 12 }, (_, i) => FIRST_NONCE + i),
    );
    expect(store.hashes).toEqual(world.mined.map(({ hash }) => hash));
    expect(store.nonces).toEqual(world.mined.map(({ nonce }) => nonce));
    expect(store.told).toEqual(Array.from({ length: 11 }, (_, i) => ({ ...START, staged: i + 1 })));
    expectPublished(world, CHARTER);
  });

  test("every send carries the estimate as its gas, 100 gwei at most, and a tip of 5", async () => {
    const world = new FakeWorld();
    world.price = 1n;
    await onePass(world.server());
    expect(world.offers).toEqual(
      Array(12).fill({
        gas: FAKE_GAS,
        maxFeePerGas: 100n * GWEI,
        maxPriorityFeePerGas: 5n * GWEI,
      }),
    );
  });

  test("a text already published, by us or by another address: nothing", async () => {
    const world = new FakeWorld();
    await onePass(world.server());
    const published = { status: "published", fingerprint: CHARTER_ID, sent: 0 };
    expect(await onePass(world.server())).toEqual(published);
    expect(world.mined).toHaveLength(12);

    const other = new FakeWorld();
    other.publishedByAnother(CHARTER);
    await other.run(other.sleep(1));
    expect(await onePass(other.server())).toEqual(published);
    expect(other.mined).toEqual([]);
  });

  test("published by another address on the way: the rest is not sent", async () => {
    const world = new FakeWorld();
    const store = new FakeProgressStore();
    const { beforeSend } = store;
    const publishing = Object.assign(store, {
      beforeSend: (hash: Hex, nonce: number) => {
        if (store.hashes.length === 3) world.publishedByAnother(CHARTER);
        return beforeSend(hash, nonce);
      },
    });
    expect(await onePass(world.server(), publishing)).toMatchObject({
      status: "published",
      sent: 4,
    });
    expect(inShort(world.mined, CHARTER)).toEqual(["1:1", "1:2", "1:3", "1:4"]);
  });

  test("two calls at once for one text: 12 sends in all", async () => {
    const world = new FakeWorld();
    const chain = world.server();
    const both = await world.run(Promise.all([pass(chain, CHARTER), pass(chain, CHARTER)]));
    expect(both).toEqual([
      { status: "published", fingerprint: CHARTER_ID, sent: 12 },
      { status: "published", fingerprint: CHARTER_ID, sent: 0 },
    ]);
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
    // The second waited for the first, and then read the state once.
    const alone = new FakeWorld();
    await onePass(alone.server());
    expect(world.asked.slice(0, alone.asked.length)).toEqual(alone.asked);
    expect(world.asked).toHaveLength(alone.asked.length + 4);
  });
});

describe("what the caller changes during a pass changes nothing", () => {
  const change = (text: Uint8Array) => void text.fill(0);
  const published = { status: "published", fingerprint: CHARTER_ID, sent: 12 };

  // A Buffer too: its `slice` is a view, not a copy.
  describe.each([
    ["a Uint8Array", (text: Uint8Array) => Uint8Array.from(text)],
    ["a Buffer", (text: Uint8Array) => Buffer.from(text)],
  ])("%s", (_, copyOf) => {
    test.each([
      ["while the state is first read", "isPublished", 1],
      ["at the second estimate", "estimate", 2],
      ["when the seal is estimated", "estimate", 12],
    ] as const)("its bytes, %s", async (_, when, nth) => {
      const [world, text] = [new FakeWorld(), copyOf(CHARTER)];
      let seen = 0;
      world.before = (asked) => {
        if (asked === when && ++seen === nth) change(text);
      };
      expect(await onePass(world.server(), undefined, text, 60_000)).toEqual(published);
      expect(text).not.toEqual(copyOf(CHARTER));
      expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
      expectPublished(world, CHARTER);
    });

    test("its bytes, while the pass waits for another of the same text", async () => {
      const [world, text] = [new FakeWorld(), copyOf(CHARTER)];
      const chain = world.server();
      once(world, "broadcast", () => change(text));
      const first = pass(chain, CHARTER, { store: new FakeProgressStore(4) });
      const second = pass(chain, text, { forMs: 60_000 });
      expect(await world.run(Promise.all([first, second]))).toMatchObject([
        { status: "pending", why: "sends" },
        { ...published, sent: 8 },
      ]);
      expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
      expectPublished(world, CHARTER);
    });

    test("the bytes of a text of one part", async () => {
      const short = textOfLength(900);
      const [world, text] = [new FakeWorld(), copyOf(short)];
      once(world, "isPublished", () => change(text));
      expect(await onePass(world.server(), undefined, text, 60_000)).toEqual({
        status: "published",
        fingerprint: keccak256(short),
        sent: 1,
      });
      expectPublished(world, short);
    });
  });

  test("the progress it is told", async () => {
    const world = new FakeWorld();
    const store = Object.assign(new FakeProgressStore(), {
      onProgress: (at: PublishProgress) => {
        Object.assign(at, { attempt: 7, staged: 0, of: 1 });
      },
    });
    expect(await onePass(world.server(), store, CHARTER, 60_000)).toEqual(published);
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
  });
});

describe("where a pass goes on", () => {
  const parts = partsOfText(CHARTER);
  /** Part 4 twice in the draft of `attempt`. */
  const spoil = (world: FakeWorld, attempt: number) =>
    world.stage(draftIdOf(CHARTER_ID, attempt), [...parts.slice(0, 4), parts[3]!]);

  test("after a stop at part 4: parts 5 to 11 and the seal, and nothing else", async () => {
    const world = new FakeWorld();
    const at = { attempt: 1, staged: 4, of: 12 };
    const stopped = await onePass(world.server(), new FakeProgressStore(4));
    expect(stopped).toEqual({ status: "pending", why: "sends", at });
    // Another server, which was told nothing: the chain says where the text stands.
    const store = new FakeProgressStore();
    expect(await onePass(world.server(), store)).toMatchObject({ status: "published", sent: 8 });
    expect(store.told[0]).toEqual(at);
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
    expectPublished(world, CHARTER);
  });

  test("a draft with part 4 twice: it is left, and attempt 2 publishes", async () => {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    spoil(world, 1);
    expect(await onePass(world.server(), store)).toMatchObject({ status: "published", sent: 12 });
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(2, 11));
    expect(store.told.slice(0, 2)).toEqual([
      { attempt: 2, staged: 0, of: 12 },
      { attempt: 2, staged: 1, of: 12 },
    ]);
    expectPublished(world, CHARTER);
  });

  test("ten spoiled drafts: nothing more is sent", async () => {
    const world = new FakeWorld();
    for (let attempt = 1; attempt <= 10; attempt++) spoil(world, attempt);
    expect(await onePass(world.server())).toEqual({
      status: "pending",
      why: "attempts",
      at: { attempt: 10, staged: 0, of: 12 },
    });
    expect(world.offers).toEqual([]);
  });

  test("the whole text and one part more is never sealed", async () => {
    const world = new FakeWorld();
    world.stage(draftIdOf(CHARTER_ID, 1), [...parts, parts[10]!]);
    await onePass(world.server());
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(2, 11));
    expectPublished(world, CHARTER);
  });
});

describe("why nothing more is sent", () => {
  test.each([
    ["blockNumber", "stateOf"],
    ["isPublished", "stateOf"],
    ["nonceAt", "stateOf"],
    ["stagedFingerprint", "stateOf"],
    ["gasPrice", "gasPrice"],
    ["estimate", "estimate"],
    ["pendingNonce", "send"],
    ["broadcast", "send"],
    ["receipt", "outcome"],
  ] as const)("the node fails at %s: chain, and one line names %s", async (asked, call) => {
    const world = new FakeWorld();
    const stopAt = vi.fn(fail);
    once(world, asked, stopAt);
    expect(await onePass(world.server())).toEqual({ status: "pending", why: "chain", at: START });
    expect(stopAt).toHaveBeenCalledOnce();
    // Nothing is asked after it, but for the reads made at the same time.
    const after = world.asked.slice(world.asked.indexOf(asked) + 1);
    expect(after.filter((one) => !["nonceAt", "stagedFingerprint"].includes(one))).toEqual([]);
    expect(world.mined).toHaveLength(asked === "receipt" ? 1 : 0);
    expect(lines()).toEqual([
      {
        opslog: "record_text_chain_call_failed",
        at: expect.any(String),
        level: "warn",
        fingerprint: CHARTER_ID,
        call,
        errorName: "Error",
      },
    ]);
  });

  test("a node that does not have the block yet, once, in the middle: the next pass goes on", async () => {
    const world = new FakeWorld({ lags: [0, 60_000] });
    // Of the state after part 5, one value is asked of a node that is behind.
    let states = 0;
    world.pick = (asked) => (asked === "nonceAt" && ++states === 6 ? 1 : 0);
    const [chain, store] = [world.server(), new FakeProgressStore()];
    const at = { attempt: 1, staged: 4, of: 12 };
    expect(await onePass(chain, store)).toEqual({ status: "pending", why: "chain", at });
    expect(lines()).toMatchObject([{ call: "stateOf" }]);
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11).slice(0, 5));

    expect(await onePass(chain, store)).toMatchObject({ status: "published", sent: 7 });
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
    expect(new Set(store.hashes).size).toBe(12);
    expectPublished(world, CHARTER);
  });

  test("the caller's ceiling is reached: signed, never sent, and the nonce stays free", async () => {
    const world = new FakeWorld();
    const store = new FakeProgressStore(0);
    const chain = world.server();
    expect(await onePass(chain, store)).toEqual({ status: "pending", why: "sends", at: START });
    expect(world.asked).not.toContain("broadcast");
    store.limit = 12;
    expect(await onePass(chain, store)).toMatchObject({ status: "published", sent: 12 });
    expect(world.mined[0]!.nonce).toBe(FIRST_NONCE);
  });

  describe("a callback of the caller throws: its own error comes out, and no line blames the node", () => {
    const fault = new Error("the caller's own table");

    test("beforeSend: nothing leaves, and the nonce stays free", async () => {
      const [world, store] = [new FakeWorld(), new FakeProgressStore()];
      const chain = world.server();
      const { beforeSend } = store;
      const failing = Object.assign(store, {
        beforeSend: (hash: Hex, nonce: number) => {
          if (store.hashes.length === 2) throw fault;
          return beforeSend(hash, nonce);
        },
      });
      await expect(onePass(chain, failing)).rejects.toBe(fault);
      expect(world.asked.filter((asked) => asked === "broadcast")).toHaveLength(2);
      expect(lines()).toEqual([]);

      // At once, on the same server: its send lock counts no third send.
      expect(await onePass(chain)).toMatchObject({ status: "published", sent: 10 });
      expect(world.mined.map(({ nonce }) => nonce)).toEqual(
        Array.from({ length: 12 }, (_, i) => FIRST_NONCE + i),
      );
    });

    test("onProgress: what was sent stays, and the next pass goes on", async () => {
      const world = new FakeWorld();
      const chain = world.server();
      const store = Object.assign(new FakeProgressStore(), {
        onProgress: () => {
          throw fault;
        },
      });
      await expect(onePass(chain, store)).rejects.toBe(fault);
      expect(lines()).toEqual([]);
      expect(await onePass(chain)).toMatchObject({ status: "published", sent: 11 });
      expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
    });
  });

  test("another send of the key between the state and each of ours: the pass reads again and goes on", async () => {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    const chain = world.server();
    let estimates = 0;
    world.before = async (asked) => {
      if (asked === "estimate" && estimates++ % 2 === 0) await chain.otherSend();
    };
    expect(await onePass(chain, store)).toMatchObject({ status: "published", sent: 12 });
    const ours = sendsOf(1, 11);
    expect(inShort(world.mined, CHARTER)).toEqual(ours.flatMap((send) => ["other", send]));
    // Each send names its own nonce, not a place in the text.
    expect(store.nonces).toEqual(ours.map((_, i) => FIRST_NONCE + 2 * i + 1));
  });

  test("a transaction of the key that stays unmined: unmined, and nothing is signed", async () => {
    for (const text of [CHARTER, textOfLength(900)]) {
      const [world, store] = [new FakeWorld(), new FakeProgressStore()];
      const chain = world.server();
      world.next = "stuck";
      await world.run(chain.otherSend());
      const from = world.nowMs;
      expect(await onePass(chain, store, text)).toMatchObject({
        status: "pending",
        why: "unmined",
      });
      // Tried once, then five times more, one second apart.
      expect(world.asked.filter((asked) => asked === "pendingNonce")).toHaveLength(1 + 6);
      expect(world.nowMs - from).toBeGreaterThanOrEqual(5_000);
      expect(world.nowMs - from).toBeLessThan(6_000);
      expect(store.hashes).toEqual([]);
      expect(world.mined).toEqual([]);
    }
  });

  test("a price of 101 gwei: nothing is sent, and at 100 it is", async () => {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    const chain = world.server();
    for (const price of [101n * GWEI, PUBLISH_MAX_GAS_PRICE_WEI + 1n]) {
      world.price = price;
      expect(await onePass(chain, store)).toEqual({
        status: "pending",
        why: "gas_price",
        at: START,
      });
    }
    expect(store.hashes).toEqual([]);
    world.price = 100n * GWEI;
    expect(await onePass(chain, store)).toMatchObject({ status: "published", sent: 12 });
  });

  test("a price that jumps on the way: the pass waits where it is", async () => {
    const world = new FakeWorld();
    const chain = world.server();
    const store = Object.assign(new FakeProgressStore(), {
      onProgress: ({ staged }: { staged: number }) => {
        if (staged === 3) world.price = 101n * GWEI;
      },
    });
    const at = { attempt: 1, staged: 3, of: 12 };
    expect(await onePass(chain, store)).toEqual({ status: "pending", why: "gas_price", at });
    world.price = 20n * GWEI;
    expect(await onePass(chain)).toMatchObject({ status: "published", sent: 9 });
  });

  test.each([
    ["publish", 900, 0],
    ["stagePart", 8_200, 1],
    ["publishStaged", 8_200, 2],
  ] as const)(
    "the chain would refuse %s: reverted, one line names it, and no send is counted",
    async (fn, length, staged) => {
      const [world, store, text] = [new FakeWorld(), new FakeProgressStore(), textOfLength(length)];
      const fingerprint = keccak256(text);
      world.stage(draftIdOf(fingerprint, 1), partsOfText(text).slice(0, staged));
      const chain = world.server();
      vi.spyOn(chain, "estimate").mockResolvedValue(null);
      expect(await onePass(chain, store, text)).toMatchObject({
        status: "pending",
        why: "reverted",
      });
      expect(store.hashes).toEqual([]);
      // Not the line of a send that was mined and refused: that one names its transaction.
      expect(lines()).toEqual([
        {
          opslog: "record_text_call_refused",
          at: expect.any(String),
          level: "error",
          fingerprint,
          fn,
        },
      ]);
    },
  );

  test("the estimate is asked at the block the state was read at", async () => {
    const world = new FakeWorld();
    const chain = world.server();
    const blocks: bigint[] = [];
    const { stateOf, estimate } = chain;
    vi.spyOn(chain, "stateOf").mockImplementation(async (...args) => {
      const state = await stateOf.apply(chain, args);
      blocks.push(state.block);
      return state;
    });
    vi.spyOn(chain, "estimate").mockImplementation((call, block) => {
      expect(block).toBe(blocks.at(-1));
      return estimate.call(chain, call, block);
    });
    await onePass(chain);
    expect(blocks).toHaveLength(13);
    expect(new Set(blocks).size).toBe(13);
  });

  test("a send refused when it is mined: reverted, with one line that names it", async () => {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    const chain = world.server();
    world.next = "out of gas";
    expect(await onePass(chain, store)).toEqual({ status: "pending", why: "reverted", at: START });
    expect(lines()).toEqual([
      {
        opslog: "record_text_send_reverted",
        at: expect.any(String),
        level: "error",
        fingerprint: CHARTER_ID,
        txHash: store.hashes[0],
      },
    ]);
    expect(await onePass(chain, store)).toMatchObject({ status: "published", sent: 12 });
    expect(inShort(world.mined, CHARTER)).toEqual(["1:1!", ...sendsOf(1, 11)]);
  });

  test("the time is up after part 2: time. While part 3 is not mined yet: not_mined", async () => {
    for (const [forMs, sent, why] of [
      [20_000, 2, "time"],
      [25_000, 3, "not_mined"],
    ] as const) {
      const [world, store] = [new FakeWorld({ blockMs: 10_000 }), new FakeProgressStore()];
      expect(await onePass(world.server(), store, CHARTER, forMs)).toEqual({
        status: "pending",
        why,
        at: { attempt: 1, staged: 2, of: 12 },
      });
      expect(store.hashes).toHaveLength(sent);
    }
  });

  test("our own send stays unmined: not_mined, the caller has its nonce, and the key's next send waits", async () => {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    const chain = world.server();
    world.next = "stuck";
    expect(await onePass(chain, store, textOfLength(900), 20_000)).toMatchObject({
      status: "pending",
      why: "not_mined",
    });
    expect(store.nonces).toEqual([FIRST_NONCE]);
    await world.run(chain.otherSend());
    await world.run(world.sleep(60_000));
    expect(world.texts()).toEqual([]);
    expect(world.mined).toEqual([]);
  });
});

describe("a state older than the last send of the pass", () => {
  /** The state comes from a node that is `lagMs` behind, everything else from one that is not. */
  const withState = (lagMs: number) =>
    new FakeWorld({
      lags: [0, lagMs],
      pick: (asked) =>
        ["blockNumber", "isPublished", "nonceAt", "stagedFingerprint"].includes(asked) ? 1 : 0,
    });

  test("it is read again until it is newer: no part twice, no seal twice", async () => {
    const world = withState(2_500);
    const from = world.nowMs;
    expect(await onePass(world.server())).toMatchObject({ status: "published", sent: 12 });
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
    // Three more reads after each of the 12 sends.
    expect(Math.floor((world.nowMs - from) / 1_000)).toBe(12 * 3);
    expectPublished(world, CHARTER);
  });

  test("a lag that lasts: node_behind after five more reads", async () => {
    const world = withState(60_000);
    expect(await onePass(world.server())).toEqual({
      status: "pending",
      why: "node_behind",
      at: START,
    });
    expect(world.asked.filter((asked) => asked === "blockNumber")).toHaveLength(1 + 6);
    // A next pass reads the old state too. The key's next nonce says so, on this server and on
    // another, and the part is not sent again.
    for (const chain of [world.server(), world.server()])
      expect(await onePass(chain)).toMatchObject({ status: "pending", why: "unmined" });
    expect(inShort(world.mined, CHARTER)).toEqual(["1:1"]);
  });
});

describe("a transaction the node forgot", () => {
  /** Part 2 is taken, then forgotten: the pass waits for it until its time is up. */
  async function forgotten() {
    const [world, store] = [new FakeWorld(), new FakeProgressStore()];
    const chain = world.server();
    const { beforeSend } = store;
    const losing = Object.assign(store, {
      beforeSend: (hash: Hex, nonce: number) => {
        if (store.hashes.length === 1) world.next = "lost";
        return beforeSend(hash, nonce);
      },
    });
    expect(await onePass(chain, losing, CHARTER, 20_000)).toMatchObject({
      why: "not_mined",
      at: { staged: 1 },
    });
    Object.assign(store, { beforeSend });
    return { world, store, chain };
  }

  test("its nonce is held for the minute the send lock believes it, then used again", async () => {
    const { world, store, chain } = await forgotten();
    expect(await onePass(chain, store)).toMatchObject({ why: "unmined" });
    await world.run(world.sleep(40_000));
    expect(await onePass(chain, store)).toMatchObject({ status: "published", sent: 11 });
    expect(inShort(world.mined, CHARTER)).toEqual(sendsOf(1, 11));
    // The same call, nonce and costs: the same transaction, so the same hash, told twice.
    expect(store.hashes[2]).toBe(store.hashes[1]);
    expect(new Set(store.hashes).size).toBe(12);
  });

  test("a send of the platform waits behind it: the part fills the hole, and both are mined", async () => {
    const { world, store, chain } = await forgotten();
    await world.run(chain.otherSend());
    await world.run(world.sleep(30_000));
    // The other send renewed the lock's belief.
    expect(await onePass(chain, store)).toMatchObject({ why: "unmined" });
    await world.run(world.sleep(30_000));
    expect(await onePass(chain, store)).toMatchObject({ status: "published" });
    expect(inShort(world.mined, CHARTER)).toEqual(["1:1", "1:2", "other", ...sendsOf(1, 11, 3)]);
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

  describe("a send", () => {
    const leaving = () => vi.fn((_hash: Hex) => true);

    test.each([
      ["a node that fills transactions with fees of its own", fillLikeArc],
      ["a node that does not", fillUnavailable],
    ])("on %s: the call, its nonce, its gas and our two fees", async (_, node) => {
      const target = node({ pendingNonce: 7, lockKey: LOCAL_TEST_ACCOUNT.address });
      const { chain } = on(target);
      const leaves = leaving();
      const sent = await chain.send(PUBLISH, { nonce: 7, gas: 757_693n, ...FEES, leaves });
      expect(target.raw).toHaveLength(1);
      const hash = keccak256(target.raw[0]!);
      expect(sent).toEqual({ status: "sent", hash });
      expect(leaves.mock.calls).toEqual([[hash]]);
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
      // In the send lock: the nonce and the send, one read each, and nothing else.
      expect(target.requests.filter(({ locked }) => locked).map(({ method }) => method)).toEqual([
        "eth_getTransactionCount",
        "eth_sendRawTransaction",
      ]);
    });

    test("another nonce than the key's next, higher or lower: moved, and nothing is signed", async () => {
      const target = fillLikeArc({ pendingNonce: 7 });
      const { chain } = on(target);
      const leaves = leaving();
      for (const nonce of [6, 8])
        expect(await chain.send(PUBLISH, { nonce, gas: 1n, ...FEES, leaves })).toEqual({
          status: "moved",
        });
      expect(leaves).not.toHaveBeenCalled();
      expect(target.raw).toEqual([]);
    });

    test("the next nonce counts the sends of this server the node has not seen yet", async () => {
      const target = fillLikeArc({ pendingNonce: 7 });
      const { arc, chain } = on(target);
      const leaves = leaving();
      await arc.sendNativeAsPlatform(OTHER, 1n);
      expect(await chain.send(PUBLISH, { nonce: 7, gas: 1n, ...FEES, leaves })).toEqual({
        status: "moved",
      });
      expect(await chain.send(PUBLISH, { nonce: 8, gas: 1n, ...FEES, leaves })).toMatchObject({
        status: "sent",
      });
    });

    test("leaves says no, or throws: nothing is sent, and the nonce stays free", async () => {
      const target = fillLikeArc({ pendingNonce: 7 });
      const { chain } = on(target);
      const send = (leaves: () => boolean) =>
        chain.send(PUBLISH, { nonce: 7, gas: 1n, ...FEES, leaves });
      expect(await send(() => false)).toEqual({ status: "held" });
      await expect(send(fail)).rejects.toThrow();
      expect(target.raw).toEqual([]);
      expect(await send(() => true)).toMatchObject({ status: "sent" });
    });
  });

  describe("a prepared transaction that is not a call to the record", () => {
    const data = encodeFunctionData({
      abi: treasuryRecordAbi,
      functionName: "stagePart",
      args: [DRAFT, "0x01"],
    });
    const prepared = async () => {
      const target = fillLikeArc({ pendingNonce: 7 });
      const { arc } = on(target);
      const call = await arc.prepareRecordCall({ to: RECORD, data, gas: 6_500_000n, ...FEES });
      return { target, arc, call };
    };

    test("a native transfer, another address, another function: refused, and nothing is signed", async () => {
      const { target, arc, call } = await prepared();
      const leaves = vi.fn(() => true);
      const asked = target.calls.length;
      const natives = [
        await arc.prepareNativeAsPlatform(OTHER, 1n),
        await arc.prepareNativeAsPlatform(RECORD, 1n),
      ];
      expect(target.calls.length).toBeGreaterThan(asked);
      const others = [
        { ...call, to: OTHER },
        { ...call, to: undefined },
        { ...call, data: toFunctionSelector("transferOwnership(address)") },
      ];
      const before = target.calls.length;
      for (const bad of [...natives, ...others])
        await expect(arc.sendRecordCall(bad, { nonce: 7, leaves })).rejects.toThrow(
          "ArcAdapter: a record call",
        );
      expect(leaves).not.toHaveBeenCalled();
      expect(target.raw).toEqual([]);
      // Refused before the node is asked anything.
      expect(target.calls).toHaveLength(before);
    });

    test("what is checked is what is signed, whatever becomes of the object meanwhile", async () => {
      const { target, arc, call } = await prepared();
      const sending = arc.sendRecordCall(call, { nonce: 7, leaves: () => true });
      Object.assign(call, { to: OTHER, data: "0x", value: 1n });
      expect(await sending).toMatchObject({ status: "sent" });
      expect(parseTransaction(target.raw[0]!)).toMatchObject({ to: RECORD.toLowerCase(), data });
    });
  });

  test("the estimate has 10 percent more, and none above the most one transaction may use", async () => {
    const estimated = (gas: bigint): Promise<bigint | null> =>
      on(nodeWith("eth_estimateGas", { result: toHex(gas) })).chain.estimate(PUBLISH, 100n);
    expect(await estimated(1_000_000n)).toBe(1_100_000n);
    expect(await estimated(15_252_015n)).toBe(16_777_216n);
    expect(await estimated(15_252_016n)).toBeNull();
  });

  test("the estimate is asked at the block, and names no fee: the key's balance does not shape it", async () => {
    const node = nodeWith("eth_estimateGas", { result: "0x1" });
    await on(node).chain.estimate(PUBLISH, 100n);
    expect(node.requests.map(({ method }) => method)).toEqual(["eth_estimateGas"]);
    const [request, block] = node.requests[0]!.params;
    expect(Object.keys(request as object).sort()).toEqual(["data", "from", "to"]);
    expect(block).toBe(toHex(100));
  });

  test("a call that would revert has no estimate; a node that fails is not one", async () => {
    const refused = encodeErrorResult({ abi: treasuryRecordAbi, errorName: "DraftSealed" });
    for (const answer of [nodeRevert(refused), nodeRevert()])
      expect(
        await on(nodeWith("eth_estimateGas", answer)).chain.estimate(PUBLISH, 100n),
      ).toBeNull();
    const throttled = { httpStatus: 429, body: "slow down" };
    await expect(
      on(nodeWith("eth_estimateGas", throttled)).chain.estimate(PUBLISH, 100n),
    ).rejects.toThrow();
  });

  describe("the state", () => {
    const flag = (published: boolean) => encodeAbiParameters([{ type: "bool" }], [published]);
    const [isPublished, publishStaged] = (["isPublished", "publishStaged"] as const).map((name) =>
      toFunctionSelector(
        name === "isPublished" ? "isPublished(bytes32)" : "publishStaged(bytes32)",
      ),
    );
    /** A node at block 100, then 101 and so on, that answers the draft with `staged`. */
    const nodeAt100 = (staged: NodeAnswer = { result: CHARTER_ID }) => {
      let block = 100;
      return fakeRpcNode({
        answer: (method, params) => {
          if (method === "eth_blockNumber") return { result: toHex(block++) };
          if (method === "eth_getTransactionCount") return { result: "0x7" };
          if (method !== "eth_call") return undefined;
          const { data } = params[0] as { data: Hex };
          return data.startsWith(isPublished!) ? { result: flag(false) } : staged;
        },
      });
    };

    test("everything is read at one block, the latest, asked anew each time", async () => {
      const node = nodeAt100();
      const { chain } = on(node);
      const state = { published: false, nonce: 7, staged: CHARTER_ID };
      expect(await chain.stateOf(CHARTER_ID, DRAFT)).toEqual({ block: 100n, ...state });
      expect(await chain.stateOf(CHARTER_ID, DRAFT)).toEqual({ block: 101n, ...state });
      const asked = node.requests.map(({ method, params }) => [method, params.at(-1)]);
      for (const [i, block] of [toHex(100), toHex(101)].entries()) {
        const [first, ...reads] = asked.slice(i * 4, i * 4 + 4);
        expect(first![0]).toBe("eth_blockNumber");
        expect(reads.sort()).toEqual([
          ["eth_call", block],
          ["eth_call", block],
          ["eth_getTransactionCount", block],
        ]);
      }
    });

    test("the draft and the nonce are the sending key's", async () => {
      const node = nodeAt100();
      await on(node).chain.stateOf(CHARTER_ID, DRAFT);
      const [address] = node.requests.find(
        ({ method }) => method === "eth_getTransactionCount",
      )!.params;
      expect(address).toBe(LOCAL_TEST_ACCOUNT.address);
      const calls = node.requests.filter(({ method }) => method === "eth_call");
      const draft = calls
        .map(({ params }) => params[0] as { data: Hex })
        .find(({ data }) => data.startsWith(publishStaged!));
      expect(draft).toMatchObject({
        from: LOCAL_TEST_ACCOUNT.address,
        to: RECORD,
        data: `${publishStaged}${DRAFT.slice(2)}`,
      });
    });

    test("no draft asked for: none is read", async () => {
      const node = nodeAt100();
      expect(await on(node).chain.stateOf(CHARTER_ID, null)).toMatchObject({ staged: null });
      expect(node.calls.filter((method) => method === "eth_call")).toHaveLength(1);
    });

    test("only EmptyText means no part; any other failure is one", async () => {
      const revert = (errorName: "EmptyText" | "DraftSealed") =>
        nodeRevert(encodeErrorResult({ abi: treasuryRecordAbi, errorName }));
      const asked = (answer: NodeAnswer) => on(nodeAt100(answer)).chain.stateOf(CHARTER_ID, DRAFT);
      expect(await asked(revert("EmptyText"))).toMatchObject({ staged: null });
      for (const answer of [
        revert("DraftSealed"),
        nodeRevert(),
        { error: { code: -32603, message: "internal error" } },
        // What Arc's node says of a block it does not have.
        { error: { code: -32014, message: "block not found" } },
        { httpStatus: 429, body: "slow down" },
      ])
        await expect(asked(answer)).rejects.toThrow();
    });

    test("the line of a node that failed names the innermost class of viem's error", async () => {
      const node = nodeAt100({ httpStatus: 429, body: NODE_WORDS });
      const outcome = await publishText(on(node).chain, CHARTER, {
        beforeSend: () => true,
        onProgress: () => {},
        until: Number.POSITIVE_INFINITY,
        now: () => 0,
        sleep: async () => {},
      });
      expect(outcome).toMatchObject({ status: "pending", why: "chain" });
      expect(lines()).toMatchObject([{ call: "stateOf", errorName: "HttpRequestError" }]);
    });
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
