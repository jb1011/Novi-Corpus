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
import { classOf } from "./errorClass";

/**
 * PUBLISHING A TEXT ON CHAIN, part by part, in the Treasury Record. The platform's key pays for
 * every send, and a published text can never be changed or removed.
 *
 * A text of one part is one `publish`. A longer one is staged part by part in a draft, then sealed
 * by `publishStaged`. A draft only grows: one that is no beginning of the text is left for good,
 * and the text starts again in the draft of the next attempt.
 *
 * THE RULE THAT CARRIES EVERYTHING: a send is signed with nonce `N` only when, at one block, the
 * key had used exactly `N` nonces and the text stood as that send needs it. Only the sending key
 * can change its own drafts, and its transactions run in the order of their nonces. So at that
 * block every earlier transaction of the key has run, and nothing of the key can run between that
 * block and our send. A part is then never added twice, and a seal never closes other words. Two
 * transactions with one nonce cannot both be mined, so an answer that was lost, a node that is
 * behind, a crash or a second server change nothing of that.
 *
 * It rests on three things. A mined block is never taken back: true on Arc by its design, and on a
 * chain that can take one back this file would not be safe. The node answers at the block it is
 * asked about, or fails. And only this code stages in these drafts with this key.
 *
 * So `publishText` keeps nothing between two passes and asks its caller for nothing it kept: after
 * each send it reads the state again, and the state alone decides what comes next.
 */

/** One of the three calls that publish a text, with the arguments of the contract's own function. */
export interface RecordCall {
  fn: "publish" | "stagePart" | "publishStaged";
  args: readonly unknown[];
}

/** What the chain held at ONE block, the node's latest: every value is read at `block`. */
export interface RecordState {
  block: bigint;
  published: boolean;
  /** The sending key's transaction count at `block`. */
  nonce: number;
  /** The fingerprint of the sending key's draft: what sealing it would publish. `null` when it
   *  holds no part, or when no draft was asked for. */
  staged: Hex | null;
}

export type RecordSend =
  | { status: "sent"; hash: Hex }
  /** The key's next nonce is not the one asked for: nothing signed. */
  | { status: "moved" }
  /** `leaves` said no: signed, never sent. */
  | { status: "held" };

/** What `publishText` asks of the chain. Any of these may throw: the node did not answer. */
export interface PublisherChain {
  stateOf(fingerprint: Hex, draft: Hex | null): Promise<RecordState>;
  gasPrice(): Promise<bigint>;
  /** The gas limit to send the call with, as things stood at `block`. `null` when the call would
   *  revert. */
  estimate(call: RecordCall, block: bigint): Promise<bigint | null>;
  /** In the key's send lock: takes the next nonce, answers `moved` unless it is `nonce`, signs,
   *  asks `leaves(hash)`, sends. */
  send(
    call: RecordCall,
    p: {
      nonce: number;
      gas: bigint;
      maxFeePerGas: bigint;
      maxPriorityFeePerGas: bigint;
      leaves: (hash: Hex) => boolean;
    },
  ): Promise<RecordSend>;
  outcome(txHash: Hex): Promise<"success" | "reverted" | "absent">;
}

/** Why a pass stopped before the text was published. */
export type PublishWait =
  | "time"
  /** Our own send has no receipt by `until`: it holds every later send of the platform's key until
   *  it is mined or the node forgets it. After `time`, this pass left nothing out; an earlier send
   *  of the key can still be. */
  | "not_mined"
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

/** `staged`: parts the draft of `attempt` holds, parts only: a short text has 0. `of`: the sends
 *  the text needs, the seal included (1 for a short text). */
export interface PublishProgress {
  attempt: number;
  staged: number;
  of: number;
}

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
/** A state that cannot be used yet is read again this many times in a row, one second apart. */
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

/**
 * One pass at publishing `text`. It ends `published`, or `pending` with the reason and the point
 * the text stands at. The caller makes another pass later.
 *
 * One pass at a time per text in this process, so that two orders of one text do not race for one
 * nonce. That spares sends that would be refused; what is right does not depend on it.
 *
 * What the caller throws from one of its two callbacks comes out as it is, never as a `chain` stop:
 * it is no fault of a node.
 */
export async function publishText(
  chain: PublisherChain,
  text: Uint8Array,
  p: {
    /** The caller stores the hash and the nonce and counts the send, before the bytes leave. False:
     *  its ceiling is reached, and they never do. When it throws they never do either, the nonce
     *  stays free, and `publishText` rejects with that error. */
    beforeSend: (hash: Hex, nonce: number) => boolean;
    /** For the order's view and the operator; never read back to decide a send. When it throws,
     *  `publishText` rejects with that error; what was sent stays, and a next pass goes on. */
    onProgress: (at: PublishProgress) => void;
    /** In milliseconds, on the clock of `now`: from then on no send is prepared, and no receipt is
     *  waited for. One already being prepared may still leave. */
    until: number;
    /** That clock, in milliseconds. */
    now: () => number;
    /** Waits this many milliseconds. */
    sleep: (ms: number) => Promise<void>;
  },
): Promise<PublishOutcome> {
  // A copy, made before anything is waited for: the array is still the caller's to change. The
  // fingerprint, the parts and every send come from this one copy.
  const bytes = new Uint8Array(text);
  const parts = partsOfText(bytes);
  const fingerprint = keccak256(bytes);
  return withKeyedLock(`record-text:${fingerprint}`, async () => {
    const short = parts.length === 1;
    /** Which draft holds how many parts: worked out once, and not for a text already published. */
    let beginnings: ReadonlyMap<Hex | null, number> | undefined;
    let at: PublishProgress = { attempt: 1, staged: 0, of: short ? 1 : parts.length + 1 };
    let sent = 0;
    /** The nonce of the last send of this pass that was mined. */
    let minedNonce = -1;
    /** In a row: states from before that send, and sends the key's next nonce did not allow. */
    let behind = 0;
    let moved = 0;
    /** What the caller's `beforeSend` threw. */
    let callersOwn: { error: unknown } | undefined;

    const reach = (attempt: number, staged: number) => {
      if (attempt === at.attempt && staged === at.staged) return;
      at = { ...at, attempt, staged };
      // A copy: `at` says which draft the next send writes in.
      p.onProgress({ ...at });
    };

    /** One question to the chain. Whatever it throws ends the pass; the line says which question
     *  and what class of error, never its text. */
    const ask = async <T>(name: keyof PublisherChain, question: () => Promise<T>): Promise<T> => {
      try {
        return await question();
      } catch (err) {
        if (callersOwn) throw callersOwn.error;
        opsLog("record_text_chain_call_failed", {
          level: "warn",
          fingerprint,
          call: name,
          errorName: classOf(err),
        });
        throw new Stop("chain");
      }
    };

    /** `beforeSend`, asked in the middle of a call to the chain: what it throws is kept apart from
     *  what the chain throws. */
    const leavesWith = (nonce: number) => (hash: Hex) => {
      try {
        return p.beforeSend(hash, nonce);
      } catch (error) {
        callersOwn = { error };
        throw error;
      }
    };

    /** The one call the text asks for, when `draft` holds `staged` of its parts and sealing it would
     *  publish `held`. */
    const callAt = (draft: Hex | null, held: Hex | null, staged: number): RecordCall => {
      if (draft === null) return { fn: "publish", args: [bytesToHex(bytes)] };
      // The one step that cannot be undone: only when it publishes the very text asked for.
      if (held === fingerprint) return { fn: "publishStaged", args: [draft] };
      return { fn: "stagePart", args: [draft, bytesToHex(parts[staged]!)] };
    };

    const mined = async (hash: Hex) => {
      for (;;) {
        const outcome = await ask("outcome", () => chain.outcome(hash));
        if (outcome === "success") return;
        if (outcome === "reverted") {
          opsLog("record_text_send_reverted", { level: "error", fingerprint, txHash: hash });
          throw new Stop("reverted");
        }
        if (p.now() >= p.until) throw new Stop("not_mined");
        await p.sleep(ONE_SECOND_MS);
      }
    };

    try {
      for (;;) {
        const draft = short ? null : draftIdOf(fingerprint, at.attempt);
        const state = await ask("stateOf", () => chain.stateOf(fingerprint, draft));
        if (state.published) return { status: "published", fingerprint, sent };
        if (state.nonce <= minedNonce) {
          if (behind++ === READ_AGAIN_TIMES) throw new Stop("node_behind");
          await p.sleep(ONE_SECOND_MS);
          continue;
        }
        behind = 0;

        beginnings ??= beginningsOf(bytes, fingerprint, short ? 0 : parts.length);
        const staged = beginnings.get(state.staged);
        if (staged === undefined) {
          if (at.attempt >= PUBLISH_MAX_ATTEMPTS) throw new Stop("attempts");
          reach(at.attempt + 1, 0);
          continue;
        }
        reach(at.attempt, staged);
        const call = callAt(draft, state.staged, staged);

        if (p.now() >= p.until) throw new Stop("time");
        if ((await ask("gasPrice", () => chain.gasPrice())) > PUBLISH_MAX_GAS_PRICE_WEI)
          throw new Stop("gas_price");
        const gas = await ask("estimate", () => chain.estimate(call, state.block));
        if (gas === null) {
          opsLog("record_text_call_refused", { level: "error", fingerprint, fn: call.fn });
          throw new Stop("reverted");
        }
        const send = await ask("send", () =>
          chain.send(call, {
            nonce: state.nonce,
            gas,
            // The ceiling, never the price of the moment: a send stuck below a price that rises
            // would hold every later send of the same key.
            maxFeePerGas: PUBLISH_MAX_GAS_PRICE_WEI,
            maxPriorityFeePerGas: PUBLISH_TIP_WEI,
            leaves: leavesWith(state.nonce),
          }),
        );
        if (send.status === "held") throw new Stop("sends");
        if (send.status === "moved") {
          // Another send of the key is on its way, or was mined since: the state is out of date.
          if (moved++ === READ_AGAIN_TIMES) throw new Stop("unmined");
          await p.sleep(ONE_SECOND_MS);
          continue;
        }
        moved = 0;
        sent++;
        await mined(send.hash);
        minedNonce = state.nonce;
      }
    } catch (err) {
      if (err instanceof Stop) return { status: "pending", why: err.why, at };
      throw err;
    }
  });
}

/** The fingerprint of the first `k` parts of a text, for every `k`, with `k`. A draft with no part
 *  has none. All the parts are the text itself: its own `fingerprint`, not worked out again. */
function beginningsOf(
  bytes: Uint8Array,
  fingerprint: Hex,
  parts: number,
): ReadonlyMap<Hex | null, number> {
  const beginnings = new Map<Hex | null, number>([[null, 0]]);
  for (let k = 1; k <= parts; k++)
    beginnings.set(k === parts ? fingerprint : keccak256(bytes.subarray(0, k * MAX_PART_BYTES)), k);
  return beginnings;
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

  const stagedAt = async (draft: Hex, blockNumber: bigint): Promise<Hex | null> => {
    try {
      const { result } = await client.simulateContract({
        ...record,
        functionName: "publishStaged",
        args: [draft],
        account,
        blockNumber,
      });
      return result;
    } catch (err) {
      const revert =
        err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError);
      if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName === "EmptyText")
        return null;
      throw err;
    }
  };

  return {
    async stateOf(fingerprint, draft) {
      // Never viem's cached number: it can be older than the send just made.
      const block = await client.getBlockNumber({ cacheTime: 0 });
      const [published, nonce, staged] = await Promise.all([
        client.readContract({
          ...record,
          functionName: "isPublished",
          args: [fingerprint],
          blockNumber: block,
        }),
        client.getTransactionCount({ address: account, blockNumber: block }),
        draft === null ? null : stagedAt(draft, block),
      ]);
      return { block, published, nonce, staged };
    },
    gasPrice: () => client.getGasPrice(),
    async estimate(call, block) {
      let gas: bigint;
      try {
        gas = await client.estimateGas({
          account,
          to: treasuryRecord,
          data: dataOf(call),
          blockNumber: block,
        });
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
    async send(call, { nonce, leaves, ...costs }) {
      const prepared = await arc.prepareRecordCall({
        to: treasuryRecord,
        data: dataOf(call),
        ...costs,
      });
      return arc.sendRecordCall(prepared, { nonce, leaves });
    },
    outcome: (txHash) => arc.receiptOutcome(txHash),
  };
}
