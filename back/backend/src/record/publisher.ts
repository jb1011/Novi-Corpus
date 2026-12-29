import {
  type Abi,
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  type Hex,
  type PublicClient,
  bytesToHex,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseAbiParameters,
} from "viem";
import { treasuryRecordAbi } from "../abis/generated";
import type { ArcAdapter } from "../adapters/arc/arcAdapter";
import { opsLog } from "../observability/opsLog";
import { withKeyedLock } from "../payments/keyedMutex";

/**
 * PUBLISHING A TEXT ON CHAIN, part by part, in the Treasury Record. The platform's key pays for
 * every send, and a published text can never be changed or removed.
 *
 * A text of one part is one `publish`. A longer one is staged part by part in a draft, then sealed
 * by `publishStaged`. A draft only grows: a part sent twice spoils it for good, and the text starts
 * again in the draft of the next attempt.
 *
 * `publishText` makes one pass and keeps nothing between two passes. The chain says where the work
 * stands: a draft's fingerprint shows how many of the text's parts it holds. What the caller kept
 * is only a floor: it tells a node that answers from behind from a part that was never mined. So a
 * pass can stop anywhere, and the next one goes on from there.
 *
 * The seal is sent only once the chain's own answer to it, asked as a call, is the fingerprint of
 * the whole text.
 */

/** One of the three calls that publish a text, with the arguments of the contract's own function. */
export interface RecordCall {
  fn: "publish" | "stagePart" | "publishStaged";
  args: readonly unknown[];
}

/** What `publishText` asks of the chain. Any of these may throw: the node did not answer. */
export interface PublisherChain {
  isPublished(fingerprint: Hex): Promise<boolean>;
  /** The fingerprint of the sending key's draft: what sealing it would publish. `null` when it
   *  holds no part. */
  stagedFingerprint(draft: Hex): Promise<Hex | null>;
  /** Whether the node holds a transaction of the sending key that is not mined yet, whatever it is
   *  for. */
  hasUnminedSends(): Promise<boolean>;
  gasPrice(): Promise<bigint>;
  /** The gas limit to send the call with. `null` when the call would revert. */
  estimate(call: RecordCall): Promise<bigint | null>;
  send(
    call: RecordCall,
    gas: bigint,
    fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint },
  ): Promise<Hex>;
  outcome(txHash: Hex): Promise<"success" | "reverted" | "absent">;
}

/** Why a pass stopped before the text was published. */
export type PublishWait =
  | "time"
  | "gas_price"
  | "unmined"
  | "node_behind"
  | "chain"
  | "reverted"
  | "sends"
  | "attempts";

export type PublishOutcome =
  | { status: "published"; fingerprint: Hex; sent: number }
  | { status: "pending"; why: PublishWait; at: PublishProgress };

/** `staged`: parts seen mined in the draft of `attempt`, parts only: a short text has 0, and the
 *  `gives` of a seal repeats the full count. `of`: the sends the text needs, the seal included (1
 *  for a short text). */
export interface PublishProgress {
  attempt: number;
  staged: number;
  of: number;
}

/** What the caller stored: `at`, the furthest point seen mined; `lastSend`, the last transaction
 *  sent and the point it gives once mined. */
export interface PublishKnown {
  at: PublishProgress | null;
  lastSend: { hash: Hex; sentAtMs: number; gives: PublishProgress } | null;
}

/** How long a transaction the node does not know may still be mined. */
export const PUBLISH_SEND_SETTLES_MS = 120_000;
/** Above this gas price nothing is sent: 100 gwei. */
export const PUBLISH_MAX_GAS_PRICE_WEI = 100_000_000_000n;
/** The tip of every send: 5 gwei, always. A tool's own choice once paid 71. */
export const PUBLISH_TIP_WEI = 5_000_000_000n;
/** The most drafts one text is staged in. */
export const PUBLISH_MAX_ATTEMPTS = 10;

/** The limits of `TextStore.sol`. */
const MAX_PART_BYTES = 8_192;
const MAX_PARTS = 16;
/** The most gas one transaction may use on the chain. */
const MAX_TX_GAS = 16_777_216n;
/** A read that answers from behind is made again this many times, one second apart. */
const READ_AGAIN_TIMES = 5;
const ONE_SECOND_MS = 1_000;

/** The name of the draft of one attempt at one text. */
export function draftIdOf(fingerprint: Hex, attempt: number): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("string, bytes32, uint256"), [
      "novi.record-draft/1",
      fingerprint,
      BigInt(attempt),
    ]),
  );
}

/** The parts a text is staged in: 8,192 bytes each, the rest last. A text the contract cannot hold
 *  is refused. */
export function partsOfText(bytes: Uint8Array): Uint8Array[] {
  const most = MAX_PART_BYTES * MAX_PARTS;
  if (bytes.length === 0 || bytes.length > most)
    throw new Error(`a text on chain has 1 to ${most} bytes, not ${bytes.length}`);
  return Array.from({ length: Math.ceil(bytes.length / MAX_PART_BYTES) }, (_, i) =>
    bytes.subarray(i * MAX_PART_BYTES, (i + 1) * MAX_PART_BYTES),
  );
}

/** Ends a pass. It never leaves `publishText`. */
class Stop extends Error {
  constructor(readonly why: PublishWait) {
    super(why);
  }
}

/** One question to the chain. Whatever it throws ends the pass, and its text goes nowhere. */
async function ask<T>(question: () => Promise<T>): Promise<T> {
  try {
    return await question();
  } catch {
    throw new Stop("chain");
  }
}

/**
 * One pass at publishing `bytes`. It ends `published`, or `pending` with the reason and the
 * furthest point it saw. The caller makes another pass later.
 *
 * One pass at a time per text: two orders of one company publish the same Charter, and would
 * otherwise write in one draft.
 */
export async function publishText(
  chain: PublisherChain,
  bytes: Uint8Array,
  p: {
    /** Read once, inside the lock. It covers every order of this text and this sending address. */
    known: () => PublishKnown;
    /** The caller counts the send in its table first. False: its ceiling is reached. */
    beforeSend: () => boolean;
    /** Stored as soon as `send` returns. */
    onSent: (send: { hash: Hex; sentAtMs: number; gives: PublishProgress }) => void;
    onProgress: (at: PublishProgress) => void;
    until: number;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
  },
): Promise<PublishOutcome> {
  const parts = partsOfText(bytes);
  const fingerprint = keccak256(bytes);
  return withKeyedLock(`record-text:${fingerprint}`, async () => {
    const known = p.known();
    const of = parts.length === 1 ? 1 : parts.length + 1;
    let at: PublishProgress = known.at ?? { attempt: 1, staged: 0, of };
    let sent = 0;

    const reached = (point: PublishProgress) => {
      at = point;
      p.onProgress(point);
    };

    /** Reads until the answer is not behind what was seen mined. */
    const caughtUp = async <T>(read: () => Promise<T>, behind: (answer: T) => boolean) => {
      for (let again = 0; ; again++) {
        const answer = await ask(read);
        if (!behind(answer)) return answer;
        if (again === READ_AGAIN_TIMES) throw new Stop("node_behind");
        await p.sleep(ONE_SECOND_MS);
      }
    };

    /** Sends one call and waits until it is mined. `gives`: the point it gives. */
    const send = async (call: RecordCall, gives: PublishProgress) => {
      if (p.now() >= p.until) throw new Stop("time");
      if ((await ask(() => chain.gasPrice())) > PUBLISH_MAX_GAS_PRICE_WEI)
        throw new Stop("gas_price");
      const gas = await ask(() => chain.estimate(call));
      if (gas === null) throw new Stop("reverted");
      if (!p.beforeSend()) throw new Stop("sends");
      // The ceiling as its maximum, never the price of the moment: a send stuck below a price that
      // rises would hold every later send of the same key.
      const hash = await ask(() =>
        chain.send(call, gas, {
          maxFeePerGas: PUBLISH_MAX_GAS_PRICE_WEI,
          maxPriorityFeePerGas: PUBLISH_TIP_WEI,
        }),
      );
      sent++;
      p.onSent({ hash, sentAtMs: p.now(), gives });
      for (;;) {
        const outcome = await ask(() => chain.outcome(hash));
        if (outcome === "success") break;
        if (outcome === "reverted") {
          opsLog("record_text_send_reverted", { level: "error", fingerprint, txHash: hash });
          throw new Stop("reverted");
        }
        if (p.now() >= p.until) throw new Stop("time");
        await p.sleep(ONE_SECOND_MS);
      }
      reached(gives);
    };

    /** How many of the text's parts the draft of the attempt holds, after leaving every draft
     *  that is no beginning of the text. */
    const stagedParts = async (countOf: ReadonlyMap<Hex | null, number>): Promise<number> => {
      for (;;) {
        const held = await caughtUp(
          () => chain.stagedFingerprint(draftIdOf(fingerprint, at.attempt)),
          (answer) => (countOf.get(answer) ?? Number.POSITIVE_INFINITY) < at.staged,
        );
        const count = countOf.get(held);
        if (count !== undefined) return count;
        if (at.attempt >= PUBLISH_MAX_ATTEMPTS) throw new Stop("attempts");
        at = { attempt: at.attempt + 1, staged: 0, of };
      }
    };

    try {
      if (await ask(() => chain.isPublished(fingerprint)))
        return { status: "published", fingerprint, sent };

      const { lastSend } = known;
      if (lastSend) {
        const outcome = await ask(() => chain.outcome(lastSend.hash));
        if (outcome === "success" && isFurther(lastSend.gives, at)) reached(lastSend.gives);
        if (outcome === "absent" && p.now() - lastSend.sentAtMs < PUBLISH_SEND_SETTLES_MS)
          throw new Stop("unmined");
      }
      if (await ask(() => chain.hasUnminedSends())) throw new Stop("unmined");

      if (parts.length === 1) await send({ fn: "publish", args: [bytesToHex(bytes)] }, at);
      else {
        const countOf = beginningsOf(bytes, parts.length);
        for (;;) {
          const staged = await stagedParts(countOf);
          if (staged > at.staged) reached({ ...at, staged });
          const draft = draftIdOf(fingerprint, at.attempt);
          if (staged === parts.length) {
            // All the parts, so the draft's fingerprint is the whole text's.
            await send({ fn: "publishStaged", args: [draft] }, at);
            break;
          }
          const part = bytesToHex(parts[staged]!);
          await send({ fn: "stagePart", args: [draft, part] }, { ...at, staged: staged + 1 });
        }
      }

      await caughtUp(
        () => chain.isPublished(fingerprint),
        (published) => !published,
      );
      return { status: "published", fingerprint, sent };
    } catch (err) {
      if (err instanceof Stop) return { status: "pending", why: err.why, at };
      throw err;
    }
  });
}

/** The fingerprint of the first `k` parts of a text, for every `k`, with `k`. A draft with no part
 *  has none. */
function beginningsOf(bytes: Uint8Array, parts: number): ReadonlyMap<Hex | null, number> {
  const countOf = new Map<Hex | null, number>([[null, 0]]);
  for (let k = 1; k <= parts; k++) countOf.set(keccak256(bytes.subarray(0, k * MAX_PART_BYTES)), k);
  return countOf;
}

function isFurther(a: PublishProgress, b: PublishProgress): boolean {
  return a.attempt > b.attempt || (a.attempt === b.attempt && a.staged > b.staged);
}

/** The chain production publishes on: reads over `client`, sends over the platform's key. */
export function publisherChainOf(d: {
  arc: ArcAdapter;
  client: PublicClient;
  treasuryRecord: Address;
}): PublisherChain {
  const { arc, client, treasuryRecord } = d;
  // The address, not the account: given a local account, viem estimates with fees, and the key's
  // balance then shapes the answer.
  const account = arc.platformAddress;
  if (!account) throw new Error("publisherChainOf: the adapter has no sending key");
  const record = { address: treasuryRecord, abi: treasuryRecordAbi } as const;
  const dataOf = ({ fn, args }: RecordCall): Hex =>
    encodeFunctionData({ abi: treasuryRecordAbi as Abi, functionName: fn, args });

  return {
    isPublished: (fingerprint) =>
      client.readContract({ ...record, functionName: "isPublished", args: [fingerprint] }),
    async stagedFingerprint(draft) {
      try {
        const { result } = await client.simulateContract({
          ...record,
          functionName: "publishStaged",
          args: [draft],
          account,
        });
        return result;
      } catch (err) {
        const revert =
          err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError);
        if (
          revert instanceof ContractFunctionRevertedError &&
          revert.data?.errorName === "EmptyText"
        )
          return null;
        throw err;
      }
    },
    // The pending count first: a send mined between the two reads is then not counted as unmined.
    async hasUnminedSends() {
      const pending = await arc.platformPendingNonce();
      return pending > (await arc.platformNonce());
    },
    gasPrice: () => client.getGasPrice(),
    async estimate(call) {
      let gas: bigint;
      try {
        gas = await client.estimateGas({ account, to: treasuryRecord, data: dataOf(call) });
      } catch (err) {
        // A revert, or more gas than the node allows any call: no fee is named, so that limit is
        // never the key's balance.
        if (err instanceof BaseError && err.walk((e) => e instanceof ExecutionRevertedError))
          return null;
        throw err;
      }
      const limit = gas + gas / 10n;
      return limit > MAX_TX_GAS ? null : limit;
    },
    async send(call, gas, fees) {
      return arc.sendPreparedAsPlatform(
        await arc.prepareRecordCall({ to: treasuryRecord, data: dataOf(call), gas, ...fees }),
      );
    },
    outcome: (txHash) => arc.receiptOutcome(txHash),
  };
}
