import { createHash } from "node:crypto";
import {
  type Address,
  type Hex,
  bytesToHex,
  concat,
  hexToBytes,
  keccak256,
  pad,
  toHex,
} from "viem";
import { afterEach, beforeEach, expect, vi } from "vitest";
import {
  nextSenderNonce,
  noteSenderBroadcast,
  resetSenderNonces,
  withSenderLock,
} from "../../src/adapters/arc/senderLock";
import {
  type PublishOutcome,
  type PublishProgress,
  type PublisherChain,
  type RecordCall,
  type RecordSend,
  type RecordState,
  draftIdOf,
  partsOfText,
  publishText,
} from "../../src/record/publisher";

/** The limits of `TextStore.sol`. */
const MAX_PART_BYTES = 8_192;
const MAX_PARTS = 16;

/** What the fake answers to every estimate of a call that would pass. */
export const FAKE_GAS = 1_000_000n;
/** What every failure of a node says. It must never reach an outcome or a log line. */
export const NODE_WORDS = "node-words-that-stay-inside";
/** How many transactions the sending key had made before the test starts. */
export const FIRST_NONCE = 7;

/** The texts of one contract, as `TextStore.sol` keeps them. Never changed: a call makes others. */
interface Texts {
  drafts: ReadonlyMap<string, { parts: readonly Uint8Array[]; sealed: boolean }>;
  published: ReadonlyMap<Hex, Uint8Array>;
}

/** The words of a draft and their fingerprint. A draft's parts never change, so each is joined and
 *  hashed once: the hash is most of what a test costs. */
const joined = new WeakMap<readonly Uint8Array[], { text: Uint8Array; fingerprint: Hex }>();
function wordsOf(parts: readonly Uint8Array[]): { text: Uint8Array; fingerprint: Hex } {
  let words = joined.get(parts);
  if (!words) {
    const text = concat([...parts]);
    words = { text, fingerprint: keccak256(text) };
    joined.set(parts, words);
  }
  return words;
}

/** The contract refuses the call. */
class Refusal extends Error {}

/** What `sender`'s call makes of `texts`, as `TextStore.sol` runs it. */
function run(texts: Texts, sender: string, { fn, args }: RecordCall): Texts {
  const { drafts, published } = texts;
  const sized = (hex: Hex) => {
    const bytes = hexToBytes(hex);
    if (bytes.length === 0 || bytes.length > MAX_PART_BYTES) throw new Refusal("BadPart");
    return bytes;
  };
  if (fn === "publish") {
    const text = sized(args[0] as Hex);
    const fingerprint = keccak256(text);
    if (published.has(fingerprint)) return texts;
    return { drafts, published: new Map(published).set(fingerprint, text) };
  }
  const key = `${sender}/${args[0]}`;
  const { parts, sealed } = drafts.get(key) ?? { parts: [], sealed: false };
  if (fn === "stagePart") {
    const part = sized(args[1] as Hex);
    if (sealed) throw new Refusal("DraftSealed");
    if (parts.length >= MAX_PARTS) throw new Refusal("TooManyParts");
    return { drafts: new Map(drafts).set(key, { parts: [...parts, part], sealed }), published };
  }
  if (parts.length === 0) throw new Refusal("EmptyText");
  const { text, fingerprint } = wordsOf(parts);
  if (published.has(fingerprint)) return texts;
  return {
    drafts: new Map(drafts).set(key, { parts, sealed: true }),
    published: new Map(published).set(fingerprint, text),
  };
}

/** One request to a node. */
export type Asked =
  | "blockNumber"
  | "isPublished"
  | "nonceAt"
  | "stagedFingerprint"
  | "gasPrice"
  | "estimate"
  | "pendingNonce"
  | "broadcast"
  | "receipt";

interface Transaction {
  hash: Hex;
  nonce: number;
  /** `undefined`: a send of the platform for something else. */
  call: RecordCall | undefined;
  takenAtMs: number;
  /** The node it was given to. The others hear of it as late as they hear of a block. */
  takenBy: number;
  /** The first block that can hold it. Infinity: never. */
  readyAt: number;
  /** The node forgot it: it is in no pool, and is never mined. */
  lost: boolean;
  outOfGas: boolean;
}

/**
 * A chain with a clock of its own, and the nodes that answer for it. The contract behaves as the
 * real one, and the sending key's transactions run in the order of their nonces, one per nonce.
 * Blocks come at a steady pace; a transaction is in the first block after it was taken.
 *
 * Each request goes to one node. A node sees the chain as it was `lag` ago, answers at any block it
 * has, and fails when it is asked about one it does not have. As built there is one node, up to
 * date, and a transaction is mined before the next request.
 */
export class FakeWorld {
  nowMs = 1_800_000_000_000;
  /** How long each request takes, and the time between two blocks. */
  requestMs = 1;
  blockMs = 1;
  /** Each node's lag, and which node answers the next request. */
  lags: readonly number[] = [0];
  pick: (asked: Asked) => number = () => 0;
  price = 20_000_000_000n;
  /** What happens to the next transaction taken, instead of being mined. */
  next: "lost" | "stuck" | "out of gas" | undefined;
  /** Called when a request arrives, and once it is served and its answer not given yet. One that
   *  throws is a request that failed, or an answer that was lost. */
  before: (asked: Asked) => void | Promise<void> = () => {};
  after: (asked: Asked) => void | Promise<void> = () => {};

  /** Every request, in order. */
  readonly asked: Asked[] = [];
  /** What each send of a text offered to pay, in order, mined or not. */
  readonly offers: { gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }[] = [];
  /** Every transaction of the sending key that was mined, in order: what the platform paid for. */
  readonly mined: { nonce: number; call: RecordCall | undefined; reverted: boolean; hash: Hex }[] =
    [];

  private readonly pool: Transaction[] = [];
  private readonly timers: { at: number; wake: () => void }[] = [];
  /** The texts after each change, and how many transactions of the key had run. */
  private readonly history: { block: number; nonce: number; texts: Texts }[] = [
    { block: 0, nonce: FIRST_NONCE, texts: { drafts: new Map(), published: new Map() } },
  ];

  constructor(setup: Partial<Pick<FakeWorld, "requestMs" | "blockMs" | "lags" | "pick">> = {}) {
    Object.assign(this, setup);
    // The floors of the send lock are of this process: none from another world, on this clock.
    resetSenderNonces(() => this.nowMs);
  }

  /** Runs the clock until `work` is done, with every block due by then made. Time passes only when
   *  everything waits. */
  async run<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const end = () => {
      done = true;
    };
    work.then(end, end);
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve));
      if (done) {
        this.mine();
        return work;
      }
      const first = this.timers.reduce((a, b) => (b.at < a.at ? b : a), this.timers[0]!);
      if (!first) throw new Error("nothing left to wait for, and the work is not done");
      this.timers.splice(this.timers.indexOf(first), 1);
      this.nowMs = Math.max(this.nowMs, first.at);
      first.wake();
    }
  }

  readonly sleep = (ms: number): Promise<void> =>
    new Promise((wake) => this.timers.push({ at: this.nowMs + ms, wake }));

  /** A server that sends with the key. Each has a send lock and a floor of its own. */
  server(): FakePublisherChain {
    return new FakePublisherChain(this, pad(toHex(++servers), { size: 20 }));
  }

  /** Mined before the test starts, and known to every node: a draft of the sending key. */
  stage(draft: Hex, parts: readonly Uint8Array[]): void {
    for (const part of parts)
      this.runNow("us", { fn: "stagePart", args: [draft, bytesToHex(part)] }, 0);
  }
  /** Published by another address, in the next block. */
  publishedByAnother(text: Uint8Array): void {
    const block = this.latest() + 1;
    for (const part of partsOfText(text))
      this.runNow("other", { fn: "stagePart", args: [pad("0x1"), bytesToHex(part)] }, block);
    this.runNow("other", { fn: "publishStaged", args: [pad("0x1")] }, block);
  }

  /** Every text published by now, whoever published it. */
  texts(): Uint8Array[] {
    this.mine();
    return [...this.history.at(-1)!.texts.published.values()];
  }

  /** One request: it takes its time, reaches a node, and its answer comes back. */
  async ask<T>(asked: Asked, answer: (node: number) => T): Promise<T> {
    this.asked.push(asked);
    await this.sleep(this.requestMs);
    await this.before(asked);
    this.mine();
    const given = answer(this.pick(asked));
    await this.after(asked);
    return given;
  }

  /** The number of the last block `node` has. */
  latest(node?: number): number {
    return Math.floor((this.nowMs - (node === undefined ? 0 : this.lags[node]!)) / this.blockMs);
  }

  /** The chain at `block`, as `node` answers. */
  at(block: number, node: number): { nonce: number; texts: Texts } {
    if (block > this.latest(node)) throw new Error(`${NODE_WORDS}: no block ${block}`);
    return this.history.filter((then) => then.block <= block).at(-1)!;
  }

  /** What a new transaction would be numbered, as `node` answers. */
  pendingNonce(node: number): number {
    let { nonce } = this.at(this.latest(node), node);
    while (this.pool.some((tx) => tx.nonce === nonce && this.knows(node, tx))) nonce++;
    return nonce;
  }

  /** `node` is handed a transaction. */
  take(node: number, tx: Pick<Transaction, "hash" | "nonce" | "call">): void {
    if (tx.nonce < this.at(this.latest(node), node).nonce)
      throw new Error(`${NODE_WORDS}: nonce too low`);
    const known = this.pool.filter((other) => this.knows(node, other));
    if (known.some((other) => other.hash === tx.hash))
      throw new Error(`${NODE_WORDS}: already known`);
    if (known.some((other) => other.nonce === tx.nonce))
      throw new Error(`${NODE_WORDS}: replacement transaction underpriced`);
    const { next } = this;
    this.next = undefined;
    this.pool.push({
      ...tx,
      takenAtMs: this.nowMs,
      takenBy: node,
      readyAt: next === "stuck" ? Number.POSITIVE_INFINITY : this.latest() + 1,
      lost: next === "lost",
      outOfGas: next === "out of gas",
    });
  }

  receipt(hash: Hex, node: number): "success" | "reverted" | "absent" {
    const tx = this.mined.find((one) => one.hash === hash);
    if (!tx || this.at(this.latest(node), node).nonce <= tx.nonce) return "absent";
    return tx.reverted ? "reverted" : "success";
  }

  private knows(node: number, tx: Transaction): boolean {
    return !tx.lost && (tx.takenBy === node || tx.takenAtMs <= this.nowMs - this.lags[node]!);
  }

  /** Every block due by now is made. Of two transactions with one nonce, the first ready is mined
   *  and the other never is. */
  private mine(): void {
    for (;;) {
      const { block, nonce } = this.history.at(-1)!;
      const ready = this.pool
        .filter((tx) => tx.nonce === nonce && !tx.lost && tx.readyAt <= this.latest())
        .sort((a, b) => a.readyAt - b.readyAt)[0];
      if (!ready) return;
      const { hash, call, outOfGas, readyAt } = ready;
      const reverted = this.runNow("us", outOfGas ? null : call, Math.max(readyAt, block));
      this.mined.push({ nonce, call, reverted, hash });
    }
  }

  /** A call runs in `block`. `null`: it runs out of gas. Whether it was refused. */
  private runNow(sender: "us" | "other", call: RecordCall | undefined | null, block: number) {
    const last = this.history.at(-1)!;
    const nonce = last.nonce + (sender === "us" ? 1 : 0);
    let { texts } = last;
    let reverted = call === null;
    try {
      if (call) texts = run(texts, sender, call);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      reverted = true;
    }
    this.history.push({ block: Math.max(block, last.block), nonce, texts });
    return reverted;
  }
}

/** How many servers were made: each is a lock of its own in `senderLock.ts`. */
let servers = 0;

/** What `publishText` runs on: one server's view of a {@link FakeWorld}, over the real send lock and
 *  its floor. It makes the requests of `publisherChainOf` and the adapter in their order, but for
 *  the one that prepares a transaction before the lock is taken: that one is not here. */
export class FakePublisherChain implements PublisherChain {
  constructor(
    readonly world: FakeWorld,
    /** Names this server's send lock. The key is the same for every server. */
    private readonly lock: Address,
  ) {}

  async stateOf(fingerprint: Hex, draft: Hex | null): Promise<RecordState> {
    const { world } = this;
    const block = await world.ask("blockNumber", (node) => world.latest(node));
    const [published, nonce, staged] = await Promise.all([
      world.ask("isPublished", (node) => world.at(block, node).texts.published.has(fingerprint)),
      world.ask("nonceAt", (node) => world.at(block, node).nonce),
      draft === null
        ? null
        : world.ask("stagedFingerprint", (node) => {
            const held = world.at(block, node).texts.drafts.get(`us/${draft}`);
            return held ? wordsOf(held.parts).fingerprint : null;
          }),
    ]);
    return { block: BigInt(block), published, nonce, staged };
  }
  gasPrice(): Promise<bigint> {
    return this.world.ask("gasPrice", () => this.world.price);
  }
  estimate(call: RecordCall, block: bigint): Promise<bigint | null> {
    return this.world.ask("estimate", (node) => {
      try {
        run(this.world.at(Number(block), node).texts, "us", call);
        return FAKE_GAS;
      } catch (err) {
        if (err instanceof Refusal) return null;
        throw err;
      }
    });
  }
  async send(call: RecordCall, p: Parameters<PublisherChain["send"]>[1]): Promise<RecordSend> {
    const { nonce, leaves, ...offer } = p;
    return this.locked(async (next) => {
      if (next !== nonce) return { status: "moved" };
      // The same call with the same nonce and the same costs is the same transaction.
      const bytes = JSON.stringify([nonce, call, Object.values(offer).map(String)]);
      const hash: Hex = `0x${createHash("sha256").update(bytes).digest("hex")}`;
      if (!leaves(hash)) return { status: "held" };
      this.world.offers.push(offer);
      await this.broadcast({ hash, nonce, call });
      return { status: "sent", hash };
    });
  }
  outcome(txHash: Hex): Promise<"success" | "reverted" | "absent"> {
    return this.world.ask("receipt", (node) => this.world.receipt(txHash, node));
  }

  /** The platform sends something else with the same key, through the same lock. */
  async otherSend(): Promise<void> {
    await this.locked((nonce) =>
      this.broadcast({
        hash: keccak256(toHex(`other ${this.lock} ${nonce}`)),
        nonce,
        call: undefined,
      }),
    );
  }

  private locked<T>(fn: (next: number) => Promise<T>): Promise<T> {
    return withSenderLock(this.lock, async () =>
      fn(
        await nextSenderNonce(this.lock, () =>
          this.world.ask("pendingNonce", (node) => this.world.pendingNonce(node)),
        ),
      ),
    );
  }
  private async broadcast(tx: Pick<Transaction, "hash" | "nonce" | "call">): Promise<void> {
    await this.world.ask("broadcast", (node) => this.world.take(node, tx));
    noteSenderBroadcast(this.lock, tx.nonce);
  }
}

/** What the caller of `publishText` keeps, in memory: the hash and the nonce of each send it let go,
 *  and what it was last told. `limit`: the most sends it allows. */
export class FakeProgressStore {
  readonly hashes: Hex[] = [];
  readonly nonces: number[] = [];
  readonly told: PublishProgress[] = [];
  constructor(public limit = Number.POSITIVE_INFINITY) {}

  readonly beforeSend = (hash: Hex, nonce: number): boolean => {
    if (this.hashes.length >= this.limit) return false;
    this.hashes.push(hash);
    this.nonces.push(nonce);
    return true;
  };
  readonly onProgress = (at: PublishProgress): void => {
    this.told.push(at);
  };
}

/** One pass of `publishText` over `text`, which may last `forMs` on the chain's clock. `publish`:
 *  another process's copy of it. */
export function pass(
  chain: FakePublisherChain,
  text: Uint8Array,
  {
    store = new FakeProgressStore(),
    forMs = 600_000,
    publish = publishText,
  }: {
    store?: Pick<FakeProgressStore, "beforeSend" | "onProgress">;
    forMs?: number;
    publish?: typeof publishText;
  } = {},
): Promise<PublishOutcome> {
  const { world } = chain;
  return publish(chain, text, {
    beforeSend: store.beforeSend,
    onProgress: store.onProgress,
    until: world.nowMs + forMs,
    now: () => world.nowMs,
    sleep: world.sleep,
  });
}

/** What goes wrong at a node. */
export const fail = () => {
  throw new Error(NODE_WORDS);
};

/** Draws that are the same at each run: a number under `n`. */
export function drawing(seed: number): (n: number) => number {
  let state = seed + 1;
  return (n) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % n;
  };
}

/** `text`, and nothing else, is published. */
export function expectPublished(world: FakeWorld, text: Uint8Array): void {
  const texts = world.texts();
  expect(texts).toHaveLength(1);
  expect(Buffer.compare(texts[0]!, text)).toBe(0);
}

/** For a whole test file: keeps what the server logs, and holds that no text of a node is in it. */
export function watchLog(): { lines: () => unknown[] } {
  let lines: string[] = [];
  beforeEach(() => {
    lines = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
  });
  afterEach(() => {
    expect(lines.join("\n")).not.toContain(NODE_WORDS);
    vi.restoreAllMocks();
  });
  return { lines: () => lines.map((line) => JSON.parse(line)) };
}

/** A text of `length` bytes whose parts all differ. */
export function textOfLength(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, i) => (i * 7 + (i >>> 13)) & 0xff);
}

/** Each call in short: `publish`, `2:5` for part 5 in the draft of attempt 2, `2:seal`. A refused
 *  one ends with `!`. */
export function inShort(
  sends: readonly { call: RecordCall | undefined; reverted?: boolean }[],
  text: Uint8Array,
): string[] {
  const drafts = Array.from({ length: 10 }, (_, i) => draftIdOf(keccak256(text), i + 1));
  const parts = partsOfText(text).map((part) => bytesToHex(part));
  const nameOf = ({ fn, args }: RecordCall) => {
    if (fn === "publish") return args[0] === parts[0] && !parts[1] ? "publish" : "other words";
    const attempt = drafts.indexOf(args[0] as Hex) + 1;
    return `${attempt}:${fn === "publishStaged" ? "seal" : parts.indexOf(args[1] as Hex) + 1}`;
  };
  return sends.map(
    ({ call, reverted }) => `${call ? nameOf(call) : "other"}${reverted ? "!" : ""}`,
  );
}

/** The sends of one attempt from part `from` on, its seal last, as {@link inShort} writes them. */
export function sendsOf(attempt: number, parts: number, from = 1): string[] {
  const staged = Array.from({ length: parts - from + 1 }, (_, i) => `${attempt}:${from + i}`);
  return [...staged, `${attempt}:seal`];
}
