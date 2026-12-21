import {
  type Abi,
  type Address,
  BaseError,
  type ContractFunctionParameters,
  ContractFunctionRevertedError,
  type Hex,
  type Log,
  type PublicClient,
  type TransactionReceipt,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  decodeEventLog,
  formatLog,
  getAbiItem,
  isAddressEqual,
  numberToHex,
  parseEventLogs,
  toEventSelector,
  zeroAddress,
} from "viem";
import {
  iIdentityRegistryAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
  noviControllerAbi,
} from "../../abis/generated";
import type { LegalBodyChange } from "../../email/legalBodyChangeNotice";
import { ChainTxRevertedError, ChainTxUnconfirmedError } from "../../errors";
import type { LinkChainPort } from "../../legalBody/checkLink";
import type { LegalBodyLink } from "../../legalBody/link";
import { isRangeTooLargeError } from "../../monitor/scan";
import type { ArcAdapter, PreparedRelayedCall, RelayedCall } from "./arcAdapter";
import {
  type BodyCodeFault,
  ERC1967_IMPLEMENTATION_SLOT,
  bodyCodeFault,
} from "./legalBodyProxyCode";
import { RECEIPT_TIMEOUT_MS } from "./receipts";
import { ContractRevertError } from "./relay";
import { withSenderLock } from "./senderLock";

/**
 * The part of the ArcAdapter a LegalBodyChain uses: the relay seam a create goes through, the
 * executor that signs it, its mined and pending nonces, and the chain it signs for.
 */
export type RelaySeam = Pick<
  ArcAdapter,
  | "estimateRelayedCall"
  | "prepareRelayedCall"
  | "signRelayedCall"
  | "sendRawRelayedCall"
  | "platformAddress"
  | "platformNonce"
  | "platformPendingNonce"
  | "chainId"
>;

export interface LegalBodyChainDeps {
  publicClient: PublicClient;
  arc: RelaySeam;
  /** The chain the factory is on. It must be the chain the relay seam signs for. */
  chainId: number;
  factory: Address;
  identityRegistry: Address;
  /** Wall clock in milliseconds, for the head-age check. Defaults to `Date.now`. */
  now?: () => number;
  /** The oldest head, in seconds against `now()`, that {LegalBodyChain.head} believes. Unset: no
   *  check. Set, it must be a finite number above 0: the constructor refuses anything else. */
  maxHeadAgeSeconds?: number;
  /** The Multicall3 contract {LegalBodyChain.readStatementSnapshot} reads through. Unset: the
   *  snapshot reads each fact with a call of its own, every one at the same block. The other reads
   *  ignore it. */
  multicall3?: Address;
  /** Whether the factory lists versions of the legal body's code, as the start checks proved it
   *  ({assertLegalBodyFactoryWiring}). The start stops on a factory that lists none
   *  ({assertStartVersionOffered}), so a running deployment always passes `true`; `false` is
   *  for a reader of a factory of fixed copies built outside that start. The only answer
   *  {LegalBodyChain.bodyCode} uses: nothing guesses a factory's kind later, from a read that
   *  could fail for another reason. */
  factoryListsVersions: boolean;
  /** The version of the legal body's code new legal bodies are offered, by its number on the
   *  factory's list: the setting LEGAL_BODY_START_VERSION, checked at start
   *  ({assertStartVersionOffered}). {LegalBodyChain.startVersion} reads this version and no
   *  other: the version offered is never the latest one the factory lists. */
  startVersion: bigint;
  /** This deployment's NoviController, the factory's owner, through which the platform relays
   *  what it sends to the factory: an amendment whose `recordedBy` it is was sent by the platform
   *  ({LegalBodyChain.factoryChanges}). Unset, `factoryChanges` throws: it cannot say who
   *  recorded an amendment. No other read uses it. */
  controller?: Address;
}

/** Headroom added to the node's estimate to get the gas limit a create is sent with. */
export const CREATE_GAS_HEADROOM_PERCENT = 25n;
/**
 * The highest gas LIMIT a create may be sent with. The factory checks two signatures, the identity
 * owner's of the link and the guardian's of the adoption, and checks either one by calling the
 * signer when it is a contract (ERC-1271), so part of a create's gas is spent in code the platform
 * does not control; this ceiling and {CREATE_MAX_FEE_WEI} bound what one create can cost. It bounds
 * the limit, not the estimate: the limit is what the transaction may spend.
 *
 * How it was set: `(estimate + 380,000) × 125 / 100`, rounded up to the next 10,000, where the
 * estimate is the node's for a create through the real controller on version 1 with two signers
 * that sign with a key. Measured 2026-12-20 on a local chain, for a factory's first create (its
 * creation counters still zero, the dearest case): 444,490 gas with 38 bytes of words of adoption,
 * 455,617 with the Charter's 483 bytes, and 494,215 with 2,048 bytes, the longest words the
 * factory takes. The ceiling is set from that last one, so it holds for every adoption the factory
 * accepts: (494,215 + 380,000) × 125 / 100 is 1,092,768.75, rounded up to 1,100,000.
 *
 * What it leaves a signer that is a contract: the highest estimate the ceiling admits is 880,000,
 * so even with the longest words the two signature checks keep about 190,000 gas each, the room
 * one contract owner had when the create checked one signature. A create whose checks need more is
 * refused before anything is signed ({LegalBodyGasTooHighError}); raising the ceiling is the way to
 * admit it.
 *
 * The ceiling is not what bounds the money. At Arc's usual 20 gwei base fee a create at the full
 * ceiling costs about 0.022 USDC, and {CREATE_MAX_FEE_WEI} refuses any create above 0.25 USDC
 * whatever the gas.
 */
export const CREATE_GAS_CEILING = 1_100_000n;
/** The most a create's fee may reach, `gas × fee per gas`, in wei of the gas token: 0.25 USDC. */
export const CREATE_MAX_FEE_WEI = 250_000_000_000_000_000n;
/** How many blocks one search for a creation's log asks the node about. */
export const CREATION_LOG_WINDOW_BLOCKS = 5_000n;
/** The narrowest window a node's "range too large" answer halves {CREATION_LOG_WINDOW_BLOCKS} to.
 *  A node that refuses this many blocks is not refusing the width. */
const CREATION_LOG_WINDOW_FLOOR = 500n;

/** A legal body's own `status()`: LegalBody's `Status` enum, by its value (Active, WindingDown,
 *  Dissolved, in declaration order). */
const BODY_STATUSES = ["active", "winding_down", "dissolved"] as const;

/** The name of the `status()` value a body reports. A value outside the contract's enum throws: it
 *  is not a state this code knows. */
function bodyStatusName(body: Address, value: number): (typeof BODY_STATUSES)[number] {
  const status = BODY_STATUSES[value];
  if (status === undefined)
    throw new Error(
      `LegalBodyChain: the body at ${body} reports status ${value}, outside its contract's enum`,
    );
  return status;
}

/** The factory's event for a body it created. */
const LEGAL_BODY_CREATED = getAbiItem({ abi: legalBodyFactoryAbi, name: "LegalBodyCreated" });
const LEGAL_BODY_ADOPTED = getAbiItem({ abi: legalBodyFactoryAbi, name: "LegalBodyAdopted" });

/**
 * The factory's six events of a change its Guardian is told of ({LegalBodyChain.factoryChanges}):
 * an amendment recorded, by any sender; a change of guardian scheduled; a recovery scheduled; the
 * recovery wallet set, changed or removed; the body linked again to its agent; a change of
 * guardian completed. The factory's other events are not among them.
 */
const FACTORY_CHANGE_EVENTS = [
  getAbiItem({ abi: legalBodyFactoryAbi, name: "OperatingAgreementUpdateRecorded" }),
  getAbiItem({ abi: legalBodyFactoryAbi, name: "GuardianChangeScheduled" }),
  getAbiItem({ abi: legalBodyFactoryAbi, name: "GuardianRecoveryScheduled" }),
  getAbiItem({ abi: legalBodyFactoryAbi, name: "RecoveryWalletSet" }),
  getAbiItem({ abi: legalBodyFactoryAbi, name: "LegalBodyRelinked" }),
  getAbiItem({ abi: legalBodyFactoryAbi, name: "GuardianChanged" }),
] as const;
/** Their topics, one OR-list of a log's first topic. */
const FACTORY_CHANGE_TOPICS: Hex[] = FACTORY_CHANGE_EVENTS.map((event) => toEventSelector(event));

/** A time the factory records, unix seconds, as a number. One above what a number holds exactly
 *  throws: it is no time the factory sets. */
function secondsOf(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error(`LegalBodyChain: ${value} is not a time in seconds a number holds exactly`);
  return Number(value);
}

/** The gas limit a create is sent with: the estimate plus {CREATE_GAS_HEADROOM_PERCENT}. */
function createGasLimit(estimate: bigint): bigint {
  return estimate + (estimate * CREATE_GAS_HEADROOM_PERCENT) / 100n;
}

/** The create's gas limit would be above {CREATE_GAS_CEILING}. Nothing was signed. */
export class LegalBodyGasTooHighError extends Error {
  constructor(readonly estimate: bigint) {
    super(
      `createLegalBody: the node estimates ${estimate} gas, a limit of ${createGasLimit(estimate)} with ${CREATE_GAS_HEADROOM_PERCENT} % headroom, above the ${CREATE_GAS_CEILING} ceiling: refusing to send it`,
    );
    this.name = "LegalBodyGasTooHighError";
  }
}

/** The create's fee could be above {CREATE_MAX_FEE_WEI}. Nothing was signed. */
export class LegalBodyFeeTooHighError extends Error {
  constructor(
    readonly fee: bigint,
    priced: { gas: bigint; feePerGas: bigint },
  ) {
    super(
      `createLegalBody: the fee could reach ${fee} wei (${priced.gas} gas at ${priced.feePerGas} wei), above the ${CREATE_MAX_FEE_WEI} wei cap: refusing to sign it`,
    );
    this.name = "LegalBodyFeeTooHighError";
  }
}

/**
 * A body of a factory that lists versions whose own code is not what the factory records for it:
 * its code is not the standard ERC-1967 proxy (`runtime`), or its implementation slot names other
 * code than the version the factory records (`implementation`). No code is stated for such a body,
 * and so no statement is made about it.
 */
export class LegalBodyCodeMismatchError extends Error {
  constructor(
    readonly body: Address,
    readonly check: "runtime" | "implementation",
  ) {
    super(
      check === "runtime"
        ? `LegalBodyChain: the code at ${body} is not the standard ERC-1967 proxy the factory creates`
        : `LegalBodyChain: the implementation slot of ${body} does not name the code of the version the factory records for it`,
    );
    this.name = "LegalBodyCodeMismatchError";
  }
}

/**
 * The create's simulation was refused by the platform's own setup, not by anything in the
 * customer's link: the controller's grant to the executor, the factory's owner, or the factory's
 * deployment of the body. Ours to fix, and never a refusal of the link. `errorName` is the contract
 * error's name; the ContractRevertError it came from is the cause.
 */
export class LegalBodyChainFaultError extends Error {
  constructor(
    readonly errorName: string,
    options?: { cause?: unknown },
  ) {
    super(
      `createLegalBody reverted with ${errorName}: a fault in the platform's setup, not a refusal of the link`,
      options,
    );
    this.name = "LegalBodyChainFaultError";
  }
}

/**
 * The revert names that make a create's simulation a platform FAULT: every error the controller
 * declares (its grants, its target bindings, its checks of the relay bytes), the factory's
 * ownership errors (the controller must own it), and the factory's errors about the code behind a
 * body. Each of the four factory names is still declared in the factory's ABI as generated from
 * the contract that takes the guardian's adoption.
 *
 * The factory creates each body as a proxy of its own, with no deployment library in between: a
 * creation that fails at the CREATE2 itself reverts with no data and so no name, and cannot be
 * listed here. A revert inside the proxy's constructor would carry its own error, which the
 * factory's ABI does not declare; the factory's checks before the creation make neither reachable.
 *
 * Any other revert stays the ContractRevertError the relay seam built: the factory's refusals of
 * the link (`BadSignature`, `BadDeadline`, `LegalBodyExists`, `BadGuardian`, `BadDelay`), of the
 * adoption (`BadAdoptionSignature`, `BadAdoptionTime`, `AdoptionAlreadyUsed`, `BadAgentKey`,
 * `BadStatement`) and of the version it names, and a revert with any other name or none.
 *
 * BY NAME, and valid only with the FACTORY as the relay's target: a legal body declares errors of
 * its own, so a call relayed to a body needs its own list.
 */
const CREATE_FAULT_NAMES: ReadonlySet<string> = new Set([
  ...noviControllerAbi.flatMap((item) => (item.type === "error" ? [item.name] : [])),
  "OwnableUnauthorizedAccount",
  "OwnableInvalidOwner",
  "NotContract",
  "NotImplementation",
]);

/**
 * The guardian's adoption as the factory's `createLegalBody` takes it, beside the link: the words
 * it signed, the agent's key it adopted for, the number of the version the body starts on, the
 * time it was issued (unix seconds), and its signature. The factory takes the key as signed; it
 * does not ask the registry for it.
 */
export interface CreateAdoption {
  statement: string;
  agentKey: Address;
  version: bigint;
  issuedAt: bigint;
  signature: Hex;
}

/** A body the factory created, as its `LegalBodyCreated` log and that log's block tell it. */
export interface LegalBodyCreated {
  legalBody: Address;
  agentId: bigint;
  identityOwner: Address;
  guardian: Address;
  linkDigest: Hex;
  /** The transaction that created it. */
  txHash: Hex;
  blockNumber: number;
  /** The creating block's timestamp, in seconds. */
  deployedAt: number;
}

/** A change the factory recorded on a legal body, as its log and that log's block tell it
 *  ({LegalBodyChain.factoryChanges}). */
export interface FactoryChange {
  /** The legal body the change is on. */
  body: Address;
  change: LegalBodyChange;
  /** The transaction that recorded it, and the index of its log in the block. */
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  /** The time of the block, unix seconds. */
  blockTime: number;
}

/**
 * A creation the factory's log names ({LegalBodyChain.findCreation}), with the digest of the
 * adoption the factory used up for the body in the same transaction: its `LegalBodyAdopted` there,
 * or null when the node gives none.
 */
export interface FoundCreation {
  created: LegalBodyCreated;
  adoptionDigest: Hex | null;
}

/** What {LegalBodyChain.submitCreate} did with the create it signed. */
export type SubmitCreateResult =
  | { status: "sent"; txHash: Hex; rawTx: Hex; nonce: number }
  | { status: "unconfirmed"; txHash: Hex; rawTx: Hex; nonce: number; cause: unknown }
  | { status: "not_recorded" };

/** What the chain says, at the moment it is asked, about one create transaction
 *  ({LegalBodyChain.createOutcome}). `created` carries the digest of the guardian's adoption the
 *  factory used up for the body in that transaction (its `LegalBodyAdopted`). */
export type CreateOutcome =
  | { status: "created"; created: LegalBodyCreated; adoptionDigest: Hex }
  | { status: "reverted" }
  | { status: "absent" };

/**
 * Refuse a prepared create whose fee could be above {CREATE_MAX_FEE_WEI}. The most the transaction
 * can cost is `gas × (maxFeePerGas ?? gasPrice)` of the request that will be signed. A request
 * without both numbers is not signed either: its cost would not be bounded at all.
 */
function checkCreateFee(prepared: PreparedRelayedCall): void {
  const { gas, maxFeePerGas, gasPrice } = prepared.request as {
    gas?: unknown;
    maxFeePerGas?: unknown;
    gasPrice?: unknown;
  };
  const feePerGas = maxFeePerGas ?? gasPrice;
  if (typeof gas !== "bigint" || typeof feePerGas !== "bigint")
    throw new Error(
      `createLegalBody: the prepared transaction has no fee or no gas limit to bound its cost (gas ${String(gas)}, maxFeePerGas ${String(maxFeePerGas)}, gasPrice ${String(gasPrice)}): refusing to sign it`,
    );
  const fee = gas * feePerGas;
  if (fee > CREATE_MAX_FEE_WEI) throw new LegalBodyFeeTooHighError(fee, { gas, feePerGas });
}

function isThenable(x: unknown): boolean {
  return (
    (typeof x === "object" || typeof x === "function") &&
    x !== null &&
    typeof (x as { then?: unknown }).then === "function"
  );
}

/**
 * A node's answer to a re-send that means it already has these bytes, or that their nonce is spent.
 * Arc and geth say `already known`; anvil says `transaction already imported` while the transaction
 * is pending; after it is mined, `nonce too low`.
 */
const ALREADY_HAS_BYTES = /already known|already imported|nonce too low/i;

/** How far down a cause chain to look for the node's words. Cause chains can be cyclic. */
const MAX_CAUSE_HOPS = 8;

/**
 * Did the node refuse a re-send because it already has these bytes, or because their nonce is
 * spent? Read from the node's WORDS: viem raises that answer in the same class as a real refusal,
 * with the words in `details`. So each error's `details`, `shortMessage` and `message` are read,
 * down the cause chain.
 */
function nodeAlreadyHasBytes(err: unknown): boolean {
  for (let e: unknown = err, hops = 0; e instanceof Error && hops < MAX_CAUSE_HOPS; hops++) {
    const { details, shortMessage } = e as { details?: unknown; shortMessage?: unknown };
    for (const text of [details, shortMessage, e.message])
      if (typeof text === "string" && ALREADY_HAS_BYTES.test(text)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** `ERC721NonexistentToken(uint256)`: the registry's `ownerOf` revert for an identity that does
 *  not exist. */
const NONEXISTENT_TOKEN_SELECTOR = "0x7e273289";

/**
 * True ONLY when the node answered with a revert whose bytes start with `ERC721NonexistentToken`.
 *
 * The error class is not evidence. viem raises a node's JSON-RPC `-32603` (an internal error, not
 * an answer) as a `ContractFunctionRevertedError` too, and a code-3 revert may carry no bytes at
 * all. So the revert bytes decide: `raw` holds them whether or not the ABI declares the error
 * (`signature` is set only when it does not, so it cannot be relied on).
 */
function isNonexistentToken(e: unknown): boolean {
  if (!(e instanceof BaseError)) return false;
  const reverted = e.walk((x) => x instanceof ContractFunctionRevertedError);
  if (!(reverted instanceof ContractFunctionRevertedError)) return false;
  return reverted.raw?.toLowerCase().startsWith(NONEXISTENT_TOKEN_SELECTOR) === true;
}

/** What an address holds at a block: no code, an EIP-7702 delegation, or a contract. */
export type CodeKind = "none" | "delegated" | "contract";

/** The code of an EIP-7702 delegated account: this prefix, then the delegate's 20 bytes. */
const DELEGATION_PREFIX = "0xef0100";
const DELEGATION_CODE_BYTES = 23;

/** "delegated" is code of exactly 23 bytes starting 0xef0100 (an EIP-7702 delegation): a key
 *  controls that address. */
export function codeKindOf(code: Hex | undefined): CodeKind {
  if (code === undefined || code === "0x") return "none";
  return code.length === 2 + 2 * DELEGATION_CODE_BYTES &&
    code.toLowerCase().startsWith(DELEGATION_PREFIX)
    ? "delegated"
    : "contract";
}

/** One agent of a statement snapshot, with the bodies to read for it. */
export interface SnapshotRequest {
  agentId: bigint;
  bodies: readonly Address[];
}

/** One body, as the chain stood at the snapshot's block. */
export interface BodySnapshot {
  body: Address;
  /** `factory.identityOwnerOf(body)`; the zero address is `undefined`. */
  creator: Address | undefined;
  /** The first value of `factory.bodyRecord(body)`: the guardian the factory records for the body,
   *  which a completed change of guardian replaces. The zero address for a body the factory did
   *  not create. */
  guardian: Address;
  status: "active" | "winding_down" | "dissolved";
  /** The body's own `agentId()`: the agent the body names itself. */
  bodyAgentId: bigint;
  /** The body's own `operatingAgreementHash()`, in lower case. */
  oaHash: Hex;
}

/** One agent, as the chain stood at the snapshot's block. */
export interface AgentSnapshot {
  agentId: bigint;
  /** `factory.linkedLegalBody(agentId)`; the zero address is `undefined`. */
  linked: Address | undefined;
  /** `registry.getAgentWallet(agentId)`: the zero address when the agent has none. */
  agentWallet: Address;
  /** The requested bodies, in the request's order. */
  bodies: BodySnapshot[];
}

/** Every chain fact of a statement, read at one block. */
export interface StatementSnapshot {
  blockNumber: bigint;
  blockTimestamp: bigint;
  /** The requested agents, in the requests' order. */
  agents: AgentSnapshot[];
}

/** The code a legal body runs, as its factory records it. */
export type BodyCode =
  /** A body of a factory that keeps no list of versions: a fixed copy, whose code nothing can
   *  replace. */
  | { kind: "fixed" }
  | {
      kind: "versioned";
      /** `factory.versionOf(body)`. */
      version: bigint;
      /** `factory.versionInfo(version).implementation`. */
      implementation: Address;
      /** The upgrade waiting for the body, or null when `factory.pendingUpgrade(body)` holds
       *  version 0. */
      pendingUpgrade: PendingBodyUpgrade | null;
    };

/**
 * The upgrade waiting for a body, as its factory records it. Recorded is not executable: the
 * factory keeps an upgrade whose window has passed, or whose version was withdrawn, until a new
 * schedule or a cancel replaces it, so a reader compares `executableAt`, `lapsesAt` and `withdrawn`
 * with the time itself.
 */
export interface PendingBodyUpgrade {
  version: bigint;
  /** `versionInfo(version).implementation`. */
  implementation: Address;
  /** Unix seconds, from `pendingUpgrade(body)`: the first second it may execute. */
  executableAt: bigint;
  /** Unix seconds: `executableAt + EXECUTION_WINDOW`, the last second it may execute. */
  lapsesAt: bigint;
  /** `versionInfo(version).withdrawn`: a withdrawn version can no longer be executed. */
  withdrawn: boolean;
}

/** One published version, as `versionInfo` returns it. */
type VersionInfo = {
  implementation: Address;
  publishedAt: bigint;
  withdrawn: boolean;
  codehash: Hex;
};

/** The most agents one snapshot reads. */
const SNAPSHOT_MAX_AGENTS = 100;
/** The most bodies one snapshot reads for one agent. */
const SNAPSHOT_MAX_BODIES_PER_AGENT = 4;
/** The most bodies one snapshot reads in all. */
const SNAPSHOT_MAX_BODIES = 100;
/** Through Multicall3, the most sub-call data, in bytes, one `aggregate3` carries (viem's
 *  `batchSize`): beyond it, viem starts another `eth_call`, at the same block. */
const SNAPSHOT_MULTICALL_BATCH_BYTES = 4096;
/** Without Multicall3, the most reads in flight at once. A snapshot of 100 agents with one body
 *  each is 700 reads (two per agent, five per body), which a rate-limited node would refuse if they
 *  all went at once. */
const SNAPSHOT_READS_IN_FLIGHT = 20;

/** Refuse a snapshot outside its bounds, before anything is read: 1 to {SNAPSHOT_MAX_AGENTS}
 *  agents, at most {SNAPSHOT_MAX_BODIES_PER_AGENT} bodies per agent and {SNAPSHOT_MAX_BODIES} in
 *  all. */
function checkSnapshotBounds(requests: readonly SnapshotRequest[]): void {
  if (requests.length < 1 || requests.length > SNAPSHOT_MAX_AGENTS)
    throw new Error(
      `LegalBodyChain: a statement snapshot reads 1 to ${SNAPSHOT_MAX_AGENTS} agents, not ${requests.length}`,
    );
  let bodies = 0;
  for (const r of requests) {
    if (r.bodies.length > SNAPSHOT_MAX_BODIES_PER_AGENT)
      throw new Error(
        `LegalBodyChain: a statement snapshot reads at most ${SNAPSHOT_MAX_BODIES_PER_AGENT} bodies per agent, not ${r.bodies.length} for agent ${r.agentId}`,
      );
    bodies += r.bodies.length;
  }
  if (bodies > SNAPSHOT_MAX_BODIES)
    throw new Error(
      `LegalBodyChain: a statement snapshot reads at most ${SNAPSHOT_MAX_BODIES} bodies in all, not ${bodies}`,
    );
}

/**
 * `read` applied to each item, at most `limit` at once, the results in the items' order. The first
 * failure rejects, and no read starts after it: reads already in flight finish, and their answers
 * are not used.
 */
async function mapInFlight<T, R>(
  items: readonly T[],
  limit: number,
  read: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await read(items[i] as T);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * The backend's reads of the LegalBodyFactory and of the ERC-8004 identity registry it reads
 * owners from.
 *
 * Every read that takes a `blockNumber` sends it to the node. A caller that checks several facts
 * about one link pins them all to one block, so they describe one state of the chain and cannot
 * disagree with each other. Without a block number, a read is at the latest block.
 *
 * A read that could not be made throws. It is never turned into an answer such as "no owner" or
 * "no body".
 *
 * The create is a call relayed through the controller and sent by the executor. It is simulated
 * and bounded before it is signed, and its signed bytes are recorded before they are sent
 * ({submitCreate}). Whether it created the body is the chain's to say, from its receipt
 * ({createOutcome}, {confirmCreate}) or, with no transaction to ask about, from the factory's
 * logs ({findCreation}). The changes the factory records on the bodies it created are read from
 * its logs too, a window of blocks at a time ({factoryChanges}).
 */
export class LegalBodyChain {
  constructor(private readonly d: LegalBodyChainDeps) {
    if (d.chainId !== d.arc.chainId)
      throw new Error(
        `LegalBodyChain: chain id ${d.chainId} differs from the relay seam's ${d.arc.chainId}: refusing to read one chain and sign for another`,
      );
    const maxAge = d.maxHeadAgeSeconds;
    if (maxAge !== undefined && !(Number.isFinite(maxAge) && maxAge > 0))
      throw new Error(
        `LegalBodyChain: maxHeadAgeSeconds must be a finite number of seconds above 0, not ${maxAge}`,
      );
  }

  get chainId(): number {
    return this.d.chainId;
  }
  get factory(): Address {
    return this.d.factory;
  }
  /** The address that signs and pays for a create: the relay seam's platform account. */
  get executor(): Address | undefined {
    return this.d.arc.platformAddress;
  }

  /**
   * The latest block's number and timestamp. With `maxHeadAgeSeconds` set, a head older than that
   * against `now()` throws: a node that has stopped following the chain must not be believed.
   */
  async head(): Promise<{ number: bigint; timestamp: bigint }> {
    const block = await this.d.publicClient.getBlock({ blockTag: "latest" });
    const maxAge = this.d.maxHeadAgeSeconds;
    if (maxAge !== undefined) {
      const ageSeconds = (this.d.now ?? Date.now)() / 1000 - Number(block.timestamp);
      if (ageSeconds > maxAge)
        throw new Error(
          `LegalBodyChain: the node's head (block ${block.number}) is ${ageSeconds} s old, above the ${maxAge} s limit: a stale node is not believed`,
        );
    }
    return { number: block.number, timestamp: block.timestamp };
  }

  async hasCode(address: Address, blockNumber?: bigint): Promise<boolean> {
    const code = await this.d.publicClient.getCode({ address, blockNumber });
    return code !== undefined && code !== "0x";
  }

  /** The identity's owner, or `undefined` when the registry says the identity does not exist.
   *  Every other failure throws (see {isNonexistentToken}). */
  async identityOwner(agentId: bigint, blockNumber?: bigint): Promise<Address | undefined> {
    try {
      return await this.d.publicClient.readContract({
        address: this.d.identityRegistry,
        abi: iIdentityRegistryAbi,
        functionName: "ownerOf",
        args: [agentId],
        blockNumber,
      });
    } catch (e) {
      if (isNonexistentToken(e)) return undefined;
      throw e;
    }
  }

  /** The wallet the registry names as the agent's (`getAgentWallet`): the zero address when the
   *  agent has none. Every failure throws. */
  agentWallet(agentId: bigint, blockNumber?: bigint): Promise<Address> {
    return this.d.publicClient.readContract({
      address: this.d.identityRegistry,
      abi: iIdentityRegistryAbi,
      functionName: "getAgentWallet",
      args: [agentId],
      blockNumber,
    });
  }

  /** The digest the identity owner signs for `link`, as the factory computes it. */
  linkDigest(link: LegalBodyLink, blockNumber?: bigint): Promise<Hex> {
    return this.d.publicClient.readContract({
      address: this.d.factory,
      abi: legalBodyFactoryAbi,
      functionName: "linkDigest",
      args: [
        link.agentId,
        link.guardian,
        link.amendmentDelay,
        link.operatingAgreementHash,
        link.deadline,
      ],
      blockNumber,
    });
  }

  /**
   * The digest the guardian signs to adopt the agreement of `link` for one agent, as the factory
   * computes it: the link's agent, guardian, delay and agreement (its deadline is not part of it),
   * the words, the agent's key, and the version the body starts on with that version's
   * implementation, issued at `issuedAt`.
   */
  adoptionDigest(
    link: LegalBodyLink,
    a: {
      statement: string;
      agentKey: Address;
      version: bigint;
      implementation: Address;
      issuedAt: bigint;
    },
    blockNumber?: bigint,
  ): Promise<Hex> {
    return this.d.publicClient.readContract({
      address: this.d.factory,
      abi: legalBodyFactoryAbi,
      functionName: "adoptionDigest",
      args: [
        {
          agentId: link.agentId,
          guardian: link.guardian,
          amendmentDelay: link.amendmentDelay,
          operatingAgreementHash: link.operatingAgreementHash,
          deadline: link.deadline,
        },
        a.statement,
        a.agentKey,
        a.version,
        a.implementation,
        a.issuedAt,
      ],
      blockNumber,
    });
  }

  /** The address the body for this link digest has, or will have. */
  predictLegalBody(linkDigest: Hex, blockNumber?: bigint): Promise<Address> {
    return this.d.publicClient.readContract({
      address: this.d.factory,
      abi: legalBodyFactoryAbi,
      functionName: "predictLegalBody",
      args: [linkDigest],
      blockNumber,
    });
  }

  /** The identity owner the factory records for this body (its `identityOwnerOf`): the owner whose
   *  signature created it, until a re-link moves the record to the identity's new owner; or
   *  `undefined` when the factory did not create it (the zero address). */
  async bodyCreator(legalBody: Address, blockNumber?: bigint): Promise<Address | undefined> {
    const creator = await this.d.publicClient.readContract({
      address: this.d.factory,
      abi: legalBodyFactoryAbi,
      functionName: "identityOwnerOf",
      args: [legalBody],
      blockNumber,
    });
    return isAddressEqual(creator, zeroAddress) ? undefined : creator;
  }

  /**
   * What the chain says about a body meant to be created at `bodyAddress` for `identityOwner`,
   * whatever became of the transaction: `absent` when the factory recorded no creator, `created`
   * when the creator is `identityOwner`, `foreign` when it is someone else.
   *
   * One read is the whole fact. Only the factory can put code at a predicted address, and it
   * records the creator in the same transaction.
   */
  async createdState(p: {
    bodyAddress: Address;
    identityOwner: Address;
    blockNumber?: bigint;
  }): Promise<"created" | "absent" | "foreign"> {
    const creator = await this.bodyCreator(p.bodyAddress, p.blockNumber);
    if (creator === undefined) return "absent";
    return isAddressEqual(creator, p.identityOwner) ? "created" : "foreign";
  }

  /** The body this agent is linked to, by the factory's own predicate, or `undefined`. */
  async linkedLegalBody(agentId: bigint, blockNumber?: bigint): Promise<Address | undefined> {
    const body = await this.d.publicClient.readContract({
      address: this.d.factory,
      abi: legalBodyFactoryAbi,
      functionName: "linkedLegalBody",
      args: [agentId],
      blockNumber,
    });
    return isAddressEqual(body, zeroAddress) ? undefined : body;
  }

  /**
   * The version new legal bodies are offered, as the factory lists it: one read,
   * `versionInfo(startVersion)`, of the configured number. `versionCount()` is never read, so a
   * version published later is never offered by this read. The answer says whether the version
   * is withdrawn and when it was published; the caller decides what that allows. A read that
   * fails throws, and so does a number the factory does not list (it reverts `UnknownVersion`).
   */
  async startVersion(blockNumber?: bigint): Promise<{
    version: bigint;
    implementation: Address;
    publishedAt: bigint;
    withdrawn: boolean;
  }> {
    const version = this.d.startVersion;
    const info = await this.d.publicClient.readContract({
      address: this.d.factory,
      abi: legalBodyFactoryAbi,
      functionName: "versionInfo",
      args: [version],
      blockNumber,
    });
    return {
      version,
      implementation: info.implementation,
      publishedAt: info.publishedAt,
      withdrawn: info.withdrawn,
    };
  }

  /**
   * The body's lifecycle, from its own `status()`: `active`, `winding_down` or `dissolved`. A value
   * outside the contract's enum throws: it is not a state this code knows.
   */
  async bodyStatus(
    body: Address,
    blockNumber?: bigint,
  ): Promise<"active" | "winding_down" | "dissolved"> {
    const value = await this.d.publicClient.readContract({
      address: body,
      abi: legalBodyAbi,
      functionName: "status",
      blockNumber,
    });
    return bodyStatusName(body, value);
  }

  /**
   * Every chain fact a statement rests on, read at ONE block: the head's, read once and refused
   * when stale, as {head} refuses it. Per agent, the factory's `linkedLegalBody` and the
   * registry's `getAgentWallet`; per body, the factory's `identityOwnerOf` and `bodyRecord` (of
   * whose three values the guardian is kept), and the body's own `status()`, `agentId()` and
   * `operatingAgreementHash()`. The identity's owner is not read on its own: `linkedLegalBody`
   * names a body only while the identity still belongs to the body's creator, the factory
   * comparing the two on chain.
   *
   * With `multicall3` set, the calls go through it, which viem cuts into `aggregate3` calls of at
   * most {SNAPSHOT_MULTICALL_BATCH_BYTES} bytes of sub-call data. Without it, each call is a read
   * of its own, at most {SNAPSHOT_READS_IN_FLIGHT} in flight at once. Either way every call is at
   * the head's block, and the answers are decoded the same way.
   *
   * The requests are bounded before anything is read (see {checkSnapshotBounds}). Any call that
   * fails throws, and so does a status outside the body's enum: nothing becomes an answer.
   */
  async readStatementSnapshot(requests: readonly SnapshotRequest[]): Promise<StatementSnapshot> {
    checkSnapshotBounds(requests);
    const head = await this.head();

    // Each fact's position in `calls`, which is its position in the answers. Agent by agent, in
    // the requests' order: its two reads, then its bodies' five each.
    const calls: ContractFunctionParameters[] = [];
    const slot = (call: ContractFunctionParameters): number => calls.push(call) - 1;
    const slots = requests.map(({ agentId, bodies }) => ({
      agentId,
      linked: slot({
        address: this.d.factory,
        abi: legalBodyFactoryAbi,
        functionName: "linkedLegalBody",
        args: [agentId],
      }),
      agentWallet: slot({
        address: this.d.identityRegistry,
        abi: iIdentityRegistryAbi,
        functionName: "getAgentWallet",
        args: [agentId],
      }),
      bodies: bodies.map((body) => ({
        body,
        creator: slot({
          address: this.d.factory,
          abi: legalBodyFactoryAbi,
          functionName: "identityOwnerOf",
          args: [body],
        }),
        record: slot({
          address: this.d.factory,
          abi: legalBodyFactoryAbi,
          functionName: "bodyRecord",
          args: [body],
        }),
        status: slot({ address: body, abi: legalBodyAbi, functionName: "status" }),
        agentId: slot({ address: body, abi: legalBodyAbi, functionName: "agentId" }),
        oaHash: slot({ address: body, abi: legalBodyAbi, functionName: "operatingAgreementHash" }),
      })),
    }));

    const answers = await this.readAtBlock(calls, head.number);

    const agents = slots.map((agent): AgentSnapshot => {
      const linked = answers[agent.linked] as Address;
      return {
        agentId: agent.agentId,
        linked: isAddressEqual(linked, zeroAddress) ? undefined : linked,
        agentWallet: answers[agent.agentWallet] as Address,
        bodies: agent.bodies.map((b): BodySnapshot => {
          const creator = answers[b.creator] as Address;
          // (guardian, delay, version): the statement reads the guardian only.
          const [guardian] = answers[b.record] as readonly [Address, bigint, number];
          return {
            body: b.body,
            creator: isAddressEqual(creator, zeroAddress) ? undefined : creator,
            guardian,
            status: bodyStatusName(b.body, answers[b.status] as number),
            bodyAgentId: answers[b.agentId] as bigint,
            oaHash: (answers[b.oaHash] as Hex).toLowerCase() as Hex,
          };
        }),
      };
    });
    return { blockNumber: head.number, blockTimestamp: head.timestamp, agents };
  }

  /**
   * Each call's answer, in the calls' order, at `blockNumber`: through Multicall3 when one is set,
   * otherwise a read per call, at most {SNAPSHOT_READS_IN_FLIGHT} in flight. Any failed call
   * throws: through Multicall3, viem sends every sub-call allowed to fail, and, told to allow no
   * failure, throws on the first one that failed.
   */
  private async readAtBlock(
    calls: ContractFunctionParameters[],
    blockNumber: bigint,
  ): Promise<readonly unknown[]> {
    const multicallAddress = this.d.multicall3;
    if (multicallAddress)
      return this.d.publicClient.multicall({
        contracts: calls,
        blockNumber,
        allowFailure: false,
        multicallAddress,
        batchSize: SNAPSHOT_MULTICALL_BATCH_BYTES,
      });
    return mapInFlight(calls, SNAPSHOT_READS_IN_FLIGHT, (call) =>
      this.d.publicClient.readContract({ ...call, blockNumber }),
    );
  }

  /** What `address` holds at `blockNumber`: no code, an EIP-7702 delegation, or a contract (see
   *  {codeKindOf}). A failed read throws. */
  async codeKind(address: Address, blockNumber: bigint): Promise<CodeKind> {
    return codeKindOf(await this.d.publicClient.getCode({ address, blockNumber }));
  }

  /**
   * The code `body` runs at `blockNumber`, as the factory records it.
   *
   * The factory's kind comes first, as the start checks proved it (`factoryListsVersions`): a
   * factory with no list of versions answers `fixed` with no read at all. A factory that lists versions is
   * read in two rounds, both at `blockNumber` and through the same path as the snapshot: first
   * `versionOf(body)`, `pendingUpgrade(body)` and `EXECUTION_WINDOW()`, then `versionInfo`
   * of the version the body runs and, when an upgrade is pending, of that version.
   *
   * With the second round, two reads of the body itself at the same block: its code and its
   * ERC-1967 implementation slot. The factory's record says which version a body runs; these say
   * the body really is the standard proxy and really runs that version's code. Either one off
   * throws {LegalBodyCodeMismatchError}, and nothing is stated.
   *
   * A read that fails throws. So does a body the factory records no version for: the factory did
   * not create it, and no code can be stated for it.
   */
  async bodyCode(body: Address, blockNumber: bigint): Promise<BodyCode> {
    if (!this.d.factoryListsVersions) return { kind: "fixed" };

    const factory = { address: this.d.factory, abi: legalBodyFactoryAbi } as const;
    const [versionOf, pending, window] = await this.readAtBlock(
      [
        { ...factory, functionName: "versionOf", args: [body] },
        { ...factory, functionName: "pendingUpgrade", args: [body] },
        { ...factory, functionName: "EXECUTION_WINDOW" },
      ],
      blockNumber,
    );
    const version = versionOf as bigint;
    if (version === 0n)
      throw new Error(
        `LegalBodyChain: the factory records no version for the body at ${body}, so it did not create it`,
      );
    const [pendingVersion, executableAt] = pending as readonly [bigint, bigint];
    const infoCalls: ContractFunctionParameters[] = [
      { ...factory, functionName: "versionInfo", args: [version] },
    ];
    if (pendingVersion !== 0n)
      infoCalls.push({ ...factory, functionName: "versionInfo", args: [pendingVersion] });
    const [infos, runtime, slot] = await Promise.all([
      this.readAtBlock(infoCalls, blockNumber),
      this.d.publicClient.getCode({ address: body, blockNumber }),
      this.d.publicClient.getStorageAt({
        address: body,
        slot: ERC1967_IMPLEMENTATION_SLOT,
        blockNumber,
      }),
    ]);
    const [running, waiting] = infos as readonly (VersionInfo | undefined)[];
    const fault = bodyCodeFault(runtime, slot, (running as VersionInfo).implementation);
    if (fault) throw new LegalBodyCodeMismatchError(body, fault.check);
    return {
      kind: "versioned",
      version,
      implementation: (running as VersionInfo).implementation,
      pendingUpgrade:
        pendingVersion === 0n
          ? null
          : {
              version: pendingVersion,
              implementation: (waiting as VersionInfo).implementation,
              executableAt,
              lapsesAt: executableAt + (window as bigint),
              withdrawn: (waiting as VersionInfo).withdrawn,
            },
    };
  }

  /**
   * The per-body code check of {bodyCode}, for many bodies at once at `blockNumber`: one entry per
   * body, in order, `undefined` when the body passes or the check that failed. For a list that
   * states several bodies, at about half the reads of {bodyCode} per body: `versionOf` of every
   * body in one round, `versionInfo` once per distinct version, then each body's code and
   * implementation slot, at most {SNAPSHOT_READS_IN_FLIGHT} reads in flight. A factory with no
   * list of versions answers every body `undefined` with no read.
   *
   * A failed read throws, and so does a body the factory records no version for: either way
   * nothing is known of the bodies, and the caller states none of them.
   */
  async bodyCodeFaults(
    bodies: readonly Address[],
    blockNumber: bigint,
  ): Promise<readonly (BodyCodeFault["check"] | undefined)[]> {
    if (!this.d.factoryListsVersions || bodies.length === 0) return bodies.map(() => undefined);
    const factory = { address: this.d.factory, abi: legalBodyFactoryAbi } as const;
    const versions = (await this.readAtBlock(
      bodies.map((body) => ({ ...factory, functionName: "versionOf", args: [body] })),
      blockNumber,
    )) as readonly bigint[];
    // Unreachable for the rows `/transparency` lists: a listed row passed `not_ours`, and the factory
    // records a body's creator and its version in the one transaction that creates it.
    versions.forEach((version, i) => {
      if (version === 0n)
        throw new Error(
          `LegalBodyChain: the factory records no version for the body at ${bodies[i]}, so it did not create it`,
        );
    });
    const distinct = [...new Set(versions)];
    const infos = (await this.readAtBlock(
      distinct.map((version) => ({ ...factory, functionName: "versionInfo", args: [version] })),
      blockNumber,
    )) as readonly VersionInfo[];
    const recorded = new Map(distinct.map((version, i) => [version, infos[i]!.implementation]));
    const reads = bodies.flatMap((body) => [
      { body, read: "code" as const },
      { body, read: "slot" as const },
    ]);
    const answers = await mapInFlight(reads, SNAPSHOT_READS_IN_FLIGHT, ({ body, read }) =>
      read === "code"
        ? this.d.publicClient.getCode({ address: body, blockNumber })
        : this.d.publicClient.getStorageAt({
            address: body,
            slot: ERC1967_IMPLEMENTATION_SLOT,
            blockNumber,
          }),
    );
    return bodies.map(
      (_, i) =>
        bodyCodeFault(answers[2 * i], answers[2 * i + 1], recorded.get(versions[i]!) as Address)
          ?.check,
    );
  }

  /** The exact pointer bytes the identity owner writes to link the agent to `legalBody`. */
  encodePointer(legalBody: Address): Promise<Hex> {
    return this.d.publicClient.readContract({
      address: this.d.factory,
      abi: legalBodyFactoryAbi,
      functionName: "encodePointer",
      args: [legalBody],
    });
  }

  /** The executor's MINED transaction count, never the pending one. */
  executorNonce(): Promise<number> {
    return this.d.arc.platformNonce();
  }

  /** The executor's PENDING transaction count: the node's own number, with no floor from this
   *  process's sends (see {ArcAdapter.platformPendingNonce}). */
  executorPendingNonce(): Promise<number> {
    return this.d.arc.platformPendingNonce();
  }

  /** The executor, or a throw: a create is signed and paid for by it, under its sender lock. */
  private requireExecutor(): Address {
    const executor = this.executor;
    if (!executor)
      throw new Error(
        "LegalBodyChain: no executor (the relay seam has no platform account): refusing to create a legal body",
      );
    return executor;
  }

  /** The factory's `createLegalBody` for `link`: three arguments in the contract's order, the link
   *  as its five fields, the identity owner's signature, and the guardian's adoption as its five
   *  fields. */
  private createCall(link: LegalBodyLink, signature: Hex, adoption: CreateAdoption): RelayedCall {
    return {
      target: this.d.factory,
      abi: legalBodyFactoryAbi as Abi,
      functionName: "createLegalBody",
      args: [
        {
          agentId: link.agentId,
          guardian: link.guardian,
          amendmentDelay: link.amendmentDelay,
          operatingAgreementHash: link.operatingAgreementHash,
          deadline: link.deadline,
        },
        signature,
        {
          statement: adoption.statement,
          agentKey: adoption.agentKey,
          version: adoption.version,
          issuedAt: adoption.issuedAt,
          signature: adoption.signature,
        },
      ],
    };
  }

  /**
   * Simulate the relayed create of the body for `link`, signed by `signature`, with the guardian's
   * `adoption`, and return the gas LIMIT to send it with: the estimate plus
   * {CREATE_GAS_HEADROOM_PERCENT}. A limit above {CREATE_GAS_CEILING} throws
   * {LegalBodyGasTooHighError}.
   *
   * The simulation is the contract's verdict on the link and on the adoption. A revert that names a
   * platform fault (see {CREATE_FAULT_NAMES}) becomes {LegalBodyChainFaultError}; any other revert,
   * the factory's refusals of the link and of the adoption included, is rethrown as the relay
   * seam's ContractRevertError. A failure that is not a revert, such as an RPC outage, is rethrown
   * untouched.
   */
  async estimateCreate(
    link: LegalBodyLink,
    signature: Hex,
    adoption: CreateAdoption,
  ): Promise<bigint> {
    this.requireExecutor();
    let estimate: bigint;
    try {
      estimate = await this.d.arc.estimateRelayedCall(this.createCall(link, signature, adoption));
    } catch (e) {
      if (e instanceof ContractRevertError && e.errorName && CREATE_FAULT_NAMES.has(e.errorName))
        throw new LegalBodyChainFaultError(e.errorName, { cause: e });
      throw e;
    }
    const limit = createGasLimit(estimate);
    if (limit > CREATE_GAS_CEILING) throw new LegalBodyGasTooHighError(estimate);
    return limit;
  }

  /**
   * Create the body for `link` with the guardian's `adoption`: simulate, bound, sign, record, send.
   *
   * Outside the executor's sender lock: a fresh simulation ({estimateCreate}; no gas figure can be
   * passed in, so it cannot be skipped), the preparation at that limit, then the fee cap
   * ({CREATE_MAX_FEE_WEI}, {LegalBodyFeeTooHighError}).
   *
   * Inside the lock, and nothing else: sign, hand the signed transaction to `record`, send. Nothing
   * goes on the wire that was not recorded first. `record` answers synchronously: `true` sends;
   * `false` sends nothing and the result is `not_recorded`; anything else, a promise included,
   * throws with nothing sent. A failed send does not throw, because the node may have the bytes:
   * the result is `unconfirmed`, with the hash, the bytes and the cause, and the chain settles it.
   *
   * So every throw from this call means nothing was sent.
   */
  async submitCreate(p: {
    link: LegalBodyLink;
    signature: Hex;
    adoption: CreateAdoption;
    record: (signed: { txHash: Hex; rawTx: Hex; nonce: number }) => boolean;
  }): Promise<SubmitCreateResult> {
    const executor = this.requireExecutor();
    const gas = await this.estimateCreate(p.link, p.signature, p.adoption);
    const prepared = await this.d.arc.prepareRelayedCall(
      this.createCall(p.link, p.signature, p.adoption),
      gas,
    );
    checkCreateFee(prepared);
    return withSenderLock(executor, async (): Promise<SubmitCreateResult> => {
      const { txHash, rawTx, nonce } = await this.d.arc.signRelayedCall(prepared);
      // `record` gets a copy: what is sent is what was signed, whatever it does with its argument.
      const recorded: unknown = p.record({ txHash, rawTx, nonce });
      if (recorded === false) return { status: "not_recorded" };
      if (recorded !== true) {
        // A promise that rejects after this throw must not become an unhandled rejection.
        if (isThenable(recorded)) (recorded as PromiseLike<unknown>).then(undefined, () => {});
        throw new Error(
          isThenable(recorded)
            ? "createLegalBody: record returned a promise; it must record synchronously and return true or false. Nothing was sent"
            : `createLegalBody: record returned ${String(recorded)}, not true or false. Nothing was sent`,
        );
      }
      try {
        await this.d.arc.sendRawRelayedCall(rawTx);
      } catch (cause) {
        return { status: "unconfirmed", txHash, rawTx, nonce, cause };
      }
      return { status: "sent", txHash, rawTx, nonce };
    });
  }

  /**
   * Send signed create bytes again, with the executor's sender lock held for the send. A re-send
   * is the same transaction, never a second one.
   *
   * A refusal that means the node already has these bytes, or that their nonce is spent, is
   * swallowed (see {nodeAlreadyHasBytes}): there is nothing more to send, and whether the body
   * exists is the chain's to say. Any other failure throws. With no executor, it throws before
   * taking any lock or sending.
   */
  async rebroadcastCreate(rawTx: Hex): Promise<void> {
    const executor = this.requireExecutor();
    await withSenderLock(executor, async () => {
      try {
        await this.d.arc.sendRawRelayedCall(rawTx);
      } catch (e) {
        if (!nodeAlreadyHasBytes(e)) throw e;
      }
    });
  }

  /**
   * What the chain says about the create `txHash`, asked once, without waiting:
   * - `absent`: the node has no receipt for it (viem's TransactionReceiptNotFoundError, and only
   *   that): not mined yet, or never;
   * - `reverted`: mined, and reverted;
   * - `created`: mined, with the factory's `LegalBodyCreated` for `expected.bodyAddress`, and the
   *   digest from the factory's `LegalBodyAdopted` for that body in the same receipt: the adoption
   *   the create used up.
   *
   * A successful receipt without either event throws, and so does any failure to read the receipt
   * (a rate limit, a timeout): neither is an answer about the transaction.
   */
  async createOutcome(txHash: Hex, expected: { bodyAddress: Address }): Promise<CreateOutcome> {
    let receipt: TransactionReceipt;
    try {
      receipt = await this.d.publicClient.getTransactionReceipt({ hash: txHash });
    } catch (e) {
      if (e instanceof TransactionReceiptNotFoundError) return { status: "absent" };
      throw e;
    }
    if (receipt.status !== "success") return { status: "reverted" };
    const created = await this.creationIn(txHash, receipt, expected.bodyAddress);
    return {
      status: "created",
      created,
      adoptionDigest: this.adoptionDigestIn(txHash, receipt, expected.bodyAddress),
    };
  }

  /**
   * Wait for the create `txHash`, for at most {RECEIPT_TIMEOUT_MS}, and read from that one receipt
   * the body it created at `expected.bodyAddress`.
   *
   * Running out of time throws ChainTxUnconfirmedError: the create may still be mined. So does a
   * receipt for another transaction: viem's wait follows a replacement at the same sender and
   * nonce and resolves with ITS receipt, and the record never names a hash that is not the
   * transaction it describes. A reverted receipt throws ChainTxRevertedError. A successful receipt
   * without the factory's `LegalBodyCreated` for the body throws. Any other failure is rethrown
   * untouched.
   */
  async confirmCreate(txHash: Hex, expected: { bodyAddress: Address }): Promise<LegalBodyCreated> {
    let receipt: TransactionReceipt;
    try {
      receipt = await this.d.publicClient.waitForTransactionReceipt({
        hash: txHash,
        timeout: RECEIPT_TIMEOUT_MS,
      });
    } catch (e) {
      if (e instanceof WaitForTransactionReceiptTimeoutError)
        throw new ChainTxUnconfirmedError("createLegalBody", txHash);
      throw e;
    }
    if (receipt.transactionHash.toLowerCase() !== txHash.toLowerCase())
      throw new ChainTxUnconfirmedError("createLegalBody", txHash);
    if (receipt.status !== "success") throw new ChainTxRevertedError("createLegalBody", txHash);
    return this.creationIn(txHash, receipt, expected.bodyAddress);
  }

  /**
   * The factory's creation of `bodyAddress`, searched for in its `LegalBodyCreated` logs by the
   * body's indexed topic, from `fromBlock` to `toBlock` (default: the head when called), forward,
   * one window of blocks at a time.
   *
   * A window is {CREATION_LOG_WINDOW_BLOCKS} wide, inclusive at both ends. A node's "range too
   * large" answer halves it for the rest of the search, down to {CREATION_LOG_WINDOW_FLOOR}; a
   * refusal at the floor throws. Any other failure to read throws. `undefined` means the whole range
   * was searched and the factory did not create the body in it. A log a reorg removed is ignored.
   *
   * A creation found comes with the digest of the adoption the factory used up for the body: its
   * `LegalBodyAdopted` in the creating transaction, read by the body's indexed topic in that one
   * block ({adoptedDigestLogged}). Without one, the creation is still found, and the digest is null:
   * the chain says the body was created.
   */
  async findCreation(p: {
    bodyAddress: Address;
    fromBlock: bigint;
    toBlock?: bigint;
  }): Promise<FoundCreation | undefined> {
    const toBlock = p.toBlock ?? (await this.head()).number;
    let window = CREATION_LOG_WINDOW_BLOCKS;
    let cursor = p.fromBlock;
    while (cursor <= toBlock) {
      const windowEnd = cursor + window - 1n;
      const end = windowEnd < toBlock ? windowEnd : toBlock;
      let logs: Awaited<ReturnType<LegalBodyChain["creationLogs"]>>;
      try {
        logs = await this.creationLogs(p.bodyAddress, cursor, end);
      } catch (e) {
        if (!isRangeTooLargeError(e)) throw e;
        if (window <= CREATION_LOG_WINDOW_FLOOR)
          throw new Error(
            `findCreation: the node refuses the factory's logs for blocks ${cursor} to ${end} as too wide a range, at the ${CREATION_LOG_WINDOW_FLOOR}-block floor: the search cannot go on`,
            { cause: e },
          );
        const halved = window / 2n;
        window = halved < CREATION_LOG_WINDOW_FLOOR ? CREATION_LOG_WINDOW_FLOOR : halved;
        continue;
      }
      const log = this.factoryCreation(logs, p.bodyAddress);
      if (log) {
        const at = { txHash: log.transactionHash, blockNumber: log.blockNumber };
        const created = await this.creationRecord(log.args, at);
        return { created, adoptionDigest: await this.adoptedDigestLogged(p.bodyAddress, at) };
      }
      cursor = end + 1n;
    }
    return undefined;
  }

  /**
   * The digest of the adoption the factory used up for `bodyAddress` in the transaction `at`, from
   * its `LegalBodyAdopted` logs for the body (by the body's indexed topic) in that transaction's one
   * block, or null when there is none. Only a log of that transaction counts, and among its logs
   * only one the factory emitted for the body, as in a receipt ({factoryAdoption}). A failure to
   * read throws.
   */
  private async adoptedDigestLogged(
    bodyAddress: Address,
    at: { txHash: Hex; blockNumber: bigint },
  ): Promise<Hex | null> {
    const logs = await this.d.publicClient.getLogs({
      address: this.d.factory,
      event: LEGAL_BODY_ADOPTED,
      args: { legalBody: bodyAddress },
      fromBlock: at.blockNumber,
      toBlock: at.blockNumber,
    });
    const ofTx = logs.filter((l) => l.transactionHash.toLowerCase() === at.txHash.toLowerCase());
    return this.factoryAdoption(ofTx, bodyAddress)?.args.adoptionDigest ?? null;
  }

  /** The factory's `LegalBodyCreated` logs for `bodyAddress` in blocks `fromBlock` to `toBlock`,
   *  inclusive, by the body's indexed topic. */
  private creationLogs(bodyAddress: Address, fromBlock: bigint, toBlock: bigint) {
    return this.d.publicClient.getLogs({
      address: this.d.factory,
      event: LEGAL_BODY_CREATED,
      args: { legalBody: bodyAddress },
      fromBlock,
      toBlock,
    });
  }

  /**
   * The factory's `LegalBodyCreated` for `bodyAddress` among `logs`, or `undefined`. Only a log
   * the FACTORY emitted counts: any contract can emit an event with the same signature, and a
   * relayed call's receipt holds other contracts' logs too. A log a reorg removed does not count.
   */
  private factoryCreation(logs: readonly Log<bigint, number, false>[], bodyAddress: Address) {
    const fromFactory = logs.filter((l) => !l.removed && isAddressEqual(l.address, this.d.factory));
    return parseEventLogs({
      abi: legalBodyFactoryAbi,
      eventName: "LegalBodyCreated",
      logs: fromFactory,
    }).find((l) => isAddressEqual(l.args.legalBody, bodyAddress));
  }

  /** The creation in a SUCCESSFUL receipt of the create `txHash`. Without the factory's event for
   *  `bodyAddress`, it throws: the transaction succeeded and the chain does not say it created
   *  that body. */
  private async creationIn(
    txHash: Hex,
    receipt: TransactionReceipt,
    bodyAddress: Address,
  ): Promise<LegalBodyCreated> {
    const log = this.factoryCreation(receipt.logs, bodyAddress);
    if (!log)
      throw new Error(
        `createLegalBody ${txHash} succeeded, but the factory emitted no LegalBodyCreated for ${bodyAddress} in it`,
      );
    return this.creationRecord(log.args, { txHash, blockNumber: receipt.blockNumber });
  }

  /**
   * The factory's `LegalBodyAdopted` for `bodyAddress` among `logs`, or `undefined`. As for the
   * creation ({factoryCreation}), only a log the FACTORY emitted counts, and not one a reorg
   * removed.
   */
  private factoryAdoption(logs: readonly Log<bigint, number, false>[], bodyAddress: Address) {
    const fromFactory = logs.filter((l) => !l.removed && isAddressEqual(l.address, this.d.factory));
    return parseEventLogs({
      abi: legalBodyFactoryAbi,
      eventName: "LegalBodyAdopted",
      logs: fromFactory,
    }).find((l) => isAddressEqual(l.args.legalBody, bodyAddress));
  }

  /** The digest of the adoption the factory used up for `bodyAddress` in a SUCCESSFUL receipt of
   *  the create `txHash`: its `LegalBodyAdopted` for the body ({factoryAdoption}). Without it, it
   *  throws: the factory emits it in every creation, beside `LegalBodyCreated`. */
  private adoptionDigestIn(txHash: Hex, receipt: TransactionReceipt, bodyAddress: Address): Hex {
    const log = this.factoryAdoption(receipt.logs, bodyAddress);
    if (!log)
      throw new Error(
        `createLegalBody ${txHash} succeeded, but the factory emitted no LegalBodyAdopted for ${bodyAddress} in it`,
      );
    return log.args.adoptionDigest;
  }

  /** A creation's record. `deployedAt` is the timestamp of the block it was mined in, read from
   *  the node by number; a failed read throws. */
  private async creationRecord(
    event: Pick<
      LegalBodyCreated,
      "legalBody" | "agentId" | "identityOwner" | "guardian" | "linkDigest"
    >,
    at: { txHash: Hex; blockNumber: bigint },
  ): Promise<LegalBodyCreated> {
    const block = await this.d.publicClient.getBlock({ blockNumber: at.blockNumber });
    return {
      legalBody: event.legalBody,
      agentId: event.agentId,
      identityOwner: event.identityOwner,
      guardian: event.guardian,
      linkDigest: event.linkDigest,
      txHash: at.txHash,
      blockNumber: Number(at.blockNumber),
      deployedAt: Number(block.timestamp),
    };
  }

  /**
   * The changes the factory recorded on legal bodies in blocks `fromBlock` to `toBlock`, inclusive:
   * its logs of the six events of {FACTORY_CHANGE_EVENTS}, asked in ONE `eth_getLogs` on the
   * factory's address with the six topics in one list, each decoded with the generated ABI into
   * its change, in the chain's order (by block, then by the log's index). An amendment's
   * `byPlatform` says whether its `recordedBy` is this deployment's controller. Each block's time
   * comes from one read of that block, however many changes it holds.
   *
   * Nothing is passed over: a log that does not decode, a log of another event or of another
   * address than the factory, a log that names no block, transaction or index, and any read that
   * fails, each throw, so the caller reads the window again. Every log is decoded before any block
   * is read. A log a reorg removed is not a change. Without this deployment's controller, and for
   * a window that holds no block, it throws before asking the node anything.
   */
  async factoryChanges(p: { fromBlock: bigint; toBlock: bigint }): Promise<FactoryChange[]> {
    const controller = this.d.controller;
    if (controller === undefined)
      throw new Error(
        "LegalBodyChain: factoryChanges needs this deployment's controller to say who recorded an amendment, and none is configured",
      );
    if (p.fromBlock > p.toBlock)
      throw new Error(
        `LegalBodyChain: factoryChanges reads a window of blocks, and fromBlock ${p.fromBlock} is after toBlock ${p.toBlock}`,
      );
    // The raw request, not `getLogs` with the events: that one drops a log it cannot decode.
    const logs = await this.d.publicClient.request({
      method: "eth_getLogs",
      params: [
        {
          address: this.d.factory,
          topics: [FACTORY_CHANGE_TOPICS],
          fromBlock: numberToHex(p.fromBlock),
          toBlock: numberToHex(p.toBlock),
        },
      ],
    });
    const changes = logs
      .map((raw) => formatLog(raw))
      .filter((log) => !log.removed)
      .map((log) => this.factoryChangeOf(log, controller))
      .sort((a, b) =>
        a.blockNumber === b.blockNumber
          ? a.logIndex - b.logIndex
          : a.blockNumber < b.blockNumber
            ? -1
            : 1,
      );
    const times = new Map<bigint, number>();
    for (const { blockNumber } of changes) {
      if (times.has(blockNumber)) continue;
      const block = await this.d.publicClient.getBlock({ blockNumber });
      times.set(blockNumber, secondsOf(block.timestamp));
    }
    return changes.map((c) => ({ ...c, blockTime: times.get(c.blockNumber) as number }));
  }

  /** One log of the factory's changes, decoded into its change; anything else throws
   *  ({factoryChanges}). */
  private factoryChangeOf(log: Log, controller: Address): Omit<FactoryChange, "blockTime"> {
    if (!isAddressEqual(log.address, this.d.factory))
      throw new Error(
        `LegalBodyChain: the node answered a read of the factory's changes with a log of ${log.address}, not the factory`,
      );
    const { blockNumber, transactionHash, logIndex } = log;
    if (blockNumber === null || transactionHash === null || logIndex === null)
      throw new Error(
        "LegalBodyChain: a log of the factory's changes names no block, transaction or index",
      );
    const at = { txHash: transactionHash, logIndex, blockNumber };
    const event = decodeEventLog({
      abi: FACTORY_CHANGE_EVENTS,
      data: log.data,
      topics: log.topics,
      strict: true,
    });
    switch (event.eventName) {
      case "OperatingAgreementUpdateRecorded": {
        const { legalBody, newHash, recordedBy, executableAt } = event.args;
        return {
          body: legalBody,
          change: {
            kind: "amendment_scheduled",
            newHash,
            recordedBy,
            byPlatform: isAddressEqual(recordedBy, controller),
            executableAt: secondsOf(executableAt),
          },
          ...at,
        };
      }
      case "GuardianChangeScheduled": {
        const { legalBody, currentGuardian, newGuardian, executableAt } = event.args;
        return {
          body: legalBody,
          change: {
            kind: "guardian_change_scheduled",
            currentGuardian,
            newGuardian,
            executableAt: secondsOf(executableAt),
          },
          ...at,
        };
      }
      case "GuardianRecoveryScheduled": {
        const { legalBody, currentGuardian, recoveryWallet, executableAt } = event.args;
        return {
          body: legalBody,
          change: {
            kind: "guardian_recovery_scheduled",
            currentGuardian,
            recoveryWallet,
            executableAt: secondsOf(executableAt),
          },
          ...at,
        };
      }
      case "RecoveryWalletSet": {
        const { legalBody, previousWallet, wallet } = event.args;
        return {
          body: legalBody,
          change: { kind: "recovery_wallet_set", previousWallet, wallet },
          ...at,
        };
      }
      case "LegalBodyRelinked": {
        const { legalBody, previousOwner, newOwner } = event.args;
        return { body: legalBody, change: { kind: "relinked", previousOwner, newOwner }, ...at };
      }
      case "GuardianChanged": {
        const { legalBody, previousGuardian, newGuardian, byRecovery } = event.args;
        return {
          body: legalBody,
          change: { kind: "guardian_changed", previousGuardian, newGuardian, byRecovery },
          ...at,
        };
      }
      default:
        throw new Error(
          `LegalBodyChain: no change is read from the factory's event ${String((event as { eventName?: unknown }).eventName)}`,
        );
    }
  }
}

/** What the create's caller needs of a LegalBodyChain. */
export type CreateChainPort = Pick<
  LegalBodyChain,
  | "chainId"
  | "factory"
  | "executor"
  | "head"
  | "createdState"
  | "executorNonce"
  | "submitCreate"
  | "rebroadcastCreate"
  | "createOutcome"
  | "confirmCreate"
  | "findCreation"
>;

/**
 * What the legal-body flow needs of a LegalBodyChain: the link check's reads, the create's calls,
 * the reads that settle an order and check its binding, and the version the adoption doors offer.
 * Built from public members only, so a plain object satisfies it.
 */
export type LegalBodyChainPort = LinkChainPort &
  CreateChainPort &
  Pick<LegalBodyChain, "linkedLegalBody" | "bodyStatus" | "executorPendingNonce" | "startVersion">;

/**
 * What a public statement about a legal body needs of a LegalBodyChain: the chain and factory it
 * reads, one block's facts, the kind of code an address holds, and the code a body runs. Built from
 * public members only, so a plain object satisfies it.
 */
export type StatementChainPort = Pick<
  LegalBodyChain,
  "chainId" | "factory" | "readStatementSnapshot" | "codeKind" | "bodyCode" | "bodyCodeFaults"
>;

/**
 * What the reader of the factory's changes needs of a LegalBodyChain: the chain and factory whose
 * changes it reads, the head, and the changes in a window of blocks. Built from public members
 * only, so a plain object satisfies it.
 */
export type ChangeNoticeChainPort = Pick<
  LegalBodyChain,
  "chainId" | "factory" | "head" | "factoryChanges"
>;
