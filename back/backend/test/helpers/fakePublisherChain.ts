import { type Hex, bytesToHex, concat, hexToBytes, keccak256, pad, toHex } from "viem";
import type {
  PublishKnown,
  PublishProgress,
  PublisherChain,
  RecordCall,
} from "../../src/record/publisher";
import { draftIdOf, partsOfText } from "../../src/record/publisher";

/** The limits of `TextStore.sol`. */
const MAX_PART_BYTES = 8_192;
const MAX_PARTS = 16;

/** What the fake answers to every `estimate` of a call that would pass. */
export const FAKE_GAS = 1_000_000n;
/** What every failure of the fake says. It must never reach an outcome or a log line. */
export const NODE_WORDS = "node-words-that-stay-inside";

/** The texts of one contract, as `TextStore.sol` keeps them. */
interface Texts {
  drafts: Map<string, { parts: Uint8Array[]; sealed: boolean }>;
  published: Map<Hex, Uint8Array>;
}

/** The contract refuses the call. */
class Refusal extends Error {}

/** The bytes a call carries, decoded once: the chain is run again from its start at each read. */
const decoded = new WeakMap<RecordCall, Uint8Array>();

/** One call on `texts`, by `sender`, as `TextStore.sol` runs it. Returns the text it is about. */
function run(texts: Texts, sender: string, call: RecordCall): Uint8Array {
  const { fn, args } = call;
  const sized = (hex: Hex) => {
    const bytes = decoded.get(call) ?? hexToBytes(hex);
    decoded.set(call, bytes);
    if (bytes.length === 0 || bytes.length > MAX_PART_BYTES) throw new Refusal("BadPart");
    return bytes;
  };
  if (fn === "publish") {
    const text = sized(args[0] as Hex);
    if (!texts.published.has(keccak256(text))) texts.published.set(keccak256(text), text);
    return text;
  }
  const key = `${sender}/${args[0]}`;
  const draft = texts.drafts.get(key) ?? { parts: [], sealed: false };
  if (fn === "stagePart") {
    const part = sized(args[1] as Hex);
    if (draft.sealed) throw new Refusal("DraftSealed");
    if (draft.parts.length >= MAX_PARTS) throw new Refusal("TooManyParts");
    texts.drafts.set(key, { ...draft, parts: [...draft.parts, part] });
    return part;
  }
  if (draft.parts.length === 0) throw new Refusal("EmptyText");
  const text = concat(draft.parts);
  if (!texts.published.has(keccak256(text))) {
    texts.published.set(keccak256(text), text);
    texts.drafts.set(key, { ...draft, sealed: true });
  }
  return text;
}

interface Taken {
  hash: Hex;
  sender: "us" | "other";
  call: RecordCall;
  /** Infinity: never. */
  minedAtMs: number;
  /** The node holds it until it is mined. False for a transaction the node lost. */
  held: boolean;
  outOfGas: boolean;
}

/**
 * The chain as `publishText` sees it, with a clock of its own. The contract behaves as the real
 * one; the node can lag, fail at a call, lose a transaction, hold one for ever, and change its
 * price. As built, every answer is up to date and a transaction is mined as it is taken.
 */
export class FakePublisherChain implements PublisherChain {
  nowMs = 1_800_000_000_000;
  /** How long each call takes, and how long after it was taken a transaction is mined. */
  callMs = 0;
  minedAfterMs = 0;
  /** How old the state is that `isPublished`, `stagedFingerprint` and `estimate` read. */
  behindMs = 0;
  price = 20_000_000_000n;
  /** What happens to the next transaction taken, instead of being mined. */
  next: "lost" | "stuck" | "out of gas" | undefined;
  /** The call that throws, once: the n-th of all, or the first of that name. A `send` that throws
   *  has reached the node when `taken` is set: only its answer is lost. */
  fail: { at?: number; on?: keyof PublisherChain; taken?: boolean } | undefined;

  /** Every call, in order. */
  readonly calls: (keyof PublisherChain)[] = [];
  /** Every transaction the node took from us, in order: what the platform pays for. */
  readonly sent: { call: RecordCall; gas: bigint; fees: Parameters<PublisherChain["send"]>[2] }[] =
    [];
  private readonly taken: Taken[] = [];

  /** Time passes. */
  readonly sleep = async (ms: number): Promise<void> => {
    this.nowMs += ms;
  };

  /** Mined before the test starts: a draft of the sending key, or a text of another address. */
  stage(draft: Hex, parts: readonly Uint8Array[]): void {
    for (const part of parts)
      this.take("us", { fn: "stagePart", args: [draft, bytesToHex(part)] }, this.nowMs);
  }
  publishedByAnother(text: Uint8Array): void {
    for (const part of partsOfText(text))
      this.take("other", { fn: "stagePart", args: [pad("0x1"), bytesToHex(part)] }, this.nowMs);
    this.take("other", { fn: "publishStaged", args: [pad("0x1")] }, this.nowMs);
  }

  /** Every text published by now, whoever published it. */
  texts(): Uint8Array[] {
    return [...this.at(this.nowMs).texts.published.values()];
  }

  isPublished(fingerprint: Hex): Promise<boolean> {
    return this.answer("isPublished", () => this.read().published.has(fingerprint));
  }
  stagedFingerprint(draft: Hex): Promise<Hex | null> {
    return this.answer("stagedFingerprint", () => {
      try {
        return keccak256(run(this.read(), "us", { fn: "publishStaged", args: [draft] }));
      } catch (err) {
        if (err instanceof Refusal && err.message === "EmptyText") return null;
        throw err;
      }
    });
  }
  hasUnminedSends(): Promise<boolean> {
    return this.answer("hasUnminedSends", () =>
      this.taken.some((tx) => tx.held && tx.minedAtMs > this.nowMs),
    );
  }
  gasPrice(): Promise<bigint> {
    return this.answer("gasPrice", () => this.price);
  }
  estimate(call: RecordCall): Promise<bigint | null> {
    return this.answer("estimate", () => {
      try {
        run(this.read(), "us", call);
        return FAKE_GAS;
      } catch (err) {
        if (err instanceof Refusal) return null;
        throw err;
      }
    });
  }
  send(
    call: RecordCall,
    gas: bigint,
    fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint },
  ): Promise<Hex> {
    const take = () => {
      this.sent.push({ call, gas, fees });
      const { next } = this;
      this.next = undefined;
      return this.take(
        "us",
        call,
        next === "lost" || next === "stuck"
          ? Number.POSITIVE_INFINITY
          : this.nowMs + this.minedAfterMs,
        next,
      );
    };
    const lost = this.fail?.taken ? take : undefined;
    return this.answer("send", take, lost);
  }
  outcome(txHash: Hex): Promise<"success" | "reverted" | "absent"> {
    return this.answer("outcome", () => this.at(this.nowMs).outcomes.get(txHash) ?? "absent");
  }

  /** One call: it takes its time, then answers, or throws when it is the one to fail. */
  private async answer<T>(
    name: keyof PublisherChain,
    give: () => T,
    beforeThrow?: () => unknown,
  ): Promise<T> {
    this.calls.push(name);
    this.nowMs += this.callMs;
    if (this.fail && (this.fail.at === this.calls.length || this.fail.on === name)) {
      this.fail = undefined;
      beforeThrow?.();
      throw new Error(NODE_WORDS);
    }
    return give();
  }

  private take(
    sender: Taken["sender"],
    call: RecordCall,
    minedAtMs: number,
    next?: FakePublisherChain["next"],
  ): Hex {
    const hash = pad(toHex(this.taken.length + 1));
    const [held, outOfGas] = [next !== "lost", next === "out of gas"];
    this.taken.push({ hash, sender, call, minedAtMs, held, outOfGas });
    return hash;
  }

  /** The texts as the node that answers reads sees them. */
  private read(): Texts {
    return this.at(this.nowMs - this.behindMs).texts;
  }

  /** The chain as it stood at `ms`: every transaction mined by then, run in order. */
  private at(ms: number): { texts: Texts; outcomes: Map<Hex, "success" | "reverted"> } {
    const texts: Texts = { drafts: new Map(), published: new Map() };
    const outcomes = new Map<Hex, "success" | "reverted">();
    for (const { hash, sender, call, minedAtMs, outOfGas } of this.taken) {
      if (minedAtMs > ms) continue;
      try {
        if (outOfGas) throw new Refusal("out of gas");
        run(texts, sender, call);
        outcomes.set(hash, "success");
      } catch (err) {
        if (!(err instanceof Refusal)) throw err;
        outcomes.set(hash, "reverted");
      }
    }
    return { texts, outcomes };
  }
}

/** What the caller of `publishText` keeps: the table of its orders, in memory. `limit`: the most
 *  sends it allows. */
export class FakeProgressStore {
  at: PublishProgress | null = null;
  lastSend: PublishKnown["lastSend"] = null;
  counted = 0;
  constructor(public limit = Number.POSITIVE_INFINITY) {}

  readonly known = (): PublishKnown => ({ at: this.at, lastSend: this.lastSend });
  readonly beforeSend = (): boolean => {
    if (this.counted >= this.limit) return false;
    this.counted++;
    return true;
  };
  readonly onSent = (send: NonNullable<PublishKnown["lastSend"]>): void => {
    this.lastSend = send;
  };
  readonly onProgress = (at: PublishProgress): void => {
    this.at = at;
  };
}

/** A text of `length` bytes whose parts all differ. */
export function textOfLength(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, i) => (i * 7 + (i >>> 13)) & 0xff);
}

/** Each call in short: `publish`, `2:5` for part 5 in the draft of attempt 2, `2:seal`. */
export function inShort(calls: readonly { call: RecordCall }[], text: Uint8Array): string[] {
  const drafts = Array.from({ length: 10 }, (_, i) => draftIdOf(keccak256(text), i + 1));
  const parts = partsOfText(text).map((part) => bytesToHex(part));
  return calls.map(({ call: { fn, args } }) => {
    if (fn === "publish")
      return args[0] === bytesToHex(text) ? "publish" : "publish of other words";
    const attempt = drafts.indexOf(args[0] as Hex) + 1;
    return `${attempt}:${fn === "publishStaged" ? "seal" : parts.indexOf(args[1] as Hex) + 1}`;
  });
}

/** The sends of one attempt from part `from` on, its seal last, as {@link inShort} writes them. */
export function sendsOf(attempt: number, parts: number, from = 1): string[] {
  const staged = Array.from({ length: parts - from + 1 }, (_, i) => `${attempt}:${from + i}`);
  return [...staged, `${attempt}:seal`];
}
