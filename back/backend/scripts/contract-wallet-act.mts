/**
 * A SAFE AS THE AGENT KEY: makes a real Safe v1.4.1 sign what a contract wallet must sign, the
 * identity registry's wallet message and then an act in the form `novi.agent-act/1`, so that a
 * person can run the live test on Arc testnet, and rehearse it first on a local fork with no person.
 *
 *   npx tsx scripts/contract-wallet-act.mts <command> --rpc <url> [--state <dir>] [options]
 *
 *   create-safe                    a new owner key and a Safe with that one owner, threshold 1, the
 *                                  compatibility fallback handler set. With no fee money on the owner
 *                                  key, it prints the owner's address to fund and stops (exit 2); a
 *                                  second run, once funded, creates the Safe and prints its address.
 *   sign-message --file <json>     the Safe's signature over the wallet message the website's
 *                                  agent-wallet step shows for copying, saved to a file. Printed
 *                                  only after the Safe itself accepted it on the node, and the
 *                                  registry's `setAgentWallet` from the identity's owner was
 *                                  simulated with it.
 *   build-act --record-base <url> --agent <id> --kind <kind> --amount <usd> --content <file>
 *             --out <file> [--counterparty <address>] [--with-guardian] [--sign-within <seconds>]
 *                                  an act's typed data, for `sign-act`, built from the agent's
 *                                  lookup (`<record-base>/legal-bodies/by-agent/<id>`, read as
 *                                  `act:check` reads it: https, or http on this machine only) with
 *                                  the form's own builder (`buildAgentAct`). Refused unless the
 *                                  statement is for this node's chain and names this Safe as the
 *                                  agent's wallet, and the Charter block reads `published`, shows
 *                                  the Agent Key `separate` at this Safe and publishes the form at
 *                                  the address read. Only the act's own choices are given: the
 *                                  kind, the amount, the content's file (its keccak256 is signed),
 *                                  the counterparty's legal body, whether the record's Guardian
 *                                  Wallet signs beside, and the seconds the signer has (3600 when
 *                                  not given, at most 259200). Issued at this machine's clock.
 *                                  Written to --out (never over a file that exists); nothing is
 *                                  signed or sent.
 *   sign-act --file <json> --out <file>
 *                                  the same signing as sign-message over an act's typed data (the
 *                                  `typedData` of the act's wire form, as build-act writes it);
 *                                  writes the act's wire form, the Agent Key's signature beside it
 *                                  and no Guardian signature, to --out (never over a file that
 *                                  exists).
 *   rehearse                       on a local anvil fork of Arc testnet only: every step above with
 *                                  fresh keys funded by `anvil_setBalance`, a fresh identity on the
 *                                  live registry, the wallet written on it, and the act read
 *                                  through the check's own node reader.
 *
 * ARC TESTNET ONLY. Every command reads the chain id from the node first and refuses any but
 * 5042002, before a key is made or anything is sent. `rehearse` then refuses a node that does not
 * answer `anvil_setBalance`: it never runs on a real network. Before it creates or signs, a command
 * checks the code at Safe's singleton, proxy factory and fallback handler against the hashes
 * `safePot.ts` pins.
 *
 * WHAT A SAFE SIGNS. A Safe answers `isValidSignature(hash, signature)` through its fallback
 * handler, which checks the signature over the Safe's own message hash for `hash`, never over
 * `hash` itself (`src/legalBody/safeMessage.ts`). Before each signature the script reads that hash
 * on the node twice, from the handler (`getMessageHashForSafe`) and through the Safe
 * (`getMessageHash`), with the Safe's `domainSeparator()`, and refuses to sign unless all three
 * agree with its own computation. After it signs, it asks the Safe through the check's own node
 * reader (`agentActNodeReader`, as `npm run act:check -- --rpc` does), and prints or writes the
 * signature only on `accepted: true`.
 *
 * THE STATE. `--state` (default `~/.cache/novi-contract-wallet-act`) holds `owner.key`, the Safe
 * owner's key, written once with mode 600 and never printed, and `safe.json`, what `create-safe`
 * created. A command refuses a key file that others can read. The rehearsal works in a folder of
 * its own under `--state` (`rehearsal-<time>`), so it never touches the live owner key, and
 * leaves there its two keys (`owner.key`, `identity.key`), `safe.json`, the wallet message
 * (`wallet-message.json`), the act's typed data (`act-typed-data.json`) and the signed act
 * (`act.json`). No `.env` file is read.
 *
 * WHAT IT PRINTS. One JSON object on standard output; why it refused or failed on standard error,
 * in one sentence (with the usage, for a command line that is not well formed). The node's
 * address, which may hold a key, is never printed. Exit codes: 0 done,
 * 1 refused or failed, 2 `create-safe` waits for fee money on the owner key.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  http,
  type Address,
  BaseError,
  type Hex,
  type PublicClient,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  hashTypedData,
  keccak256,
  parseAbi,
  parseEventLogs,
  stringToBytes,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, sign } from "viem/accounts";
import { iIdentityRegistryAbi } from "../src/abis/generated";
import { buildWalletSetTypedData } from "../src/adapters/arc/walletSet";
import { chainFor } from "../src/chains";
import {
  AGENT_ACT_AMOUNT_NOT_STATED,
  AGENT_ACT_DOMAIN_NAME,
  AGENT_ACT_DOMAIN_VERSION,
  AGENT_ACT_FORM,
  AGENT_ACT_KINDS,
  AGENT_ACT_MAX_WINDOW_SECONDS,
  AGENT_ACT_PRIMARY_TYPE,
  type AgentActKind,
  type AgentActTypedData,
  agentActDigest,
  agentActWire,
  buildAgentAct,
  isAgentActAmount,
  readAgentAct,
} from "../src/legalBody/agentAct";
import { agentActNodeReader } from "../src/legalBody/agentActNode";
import {
  safeDomainSeparator,
  safeMessageHash,
  safeSignatureOf,
} from "../src/legalBody/safeMessage";
import {
  POT_CODE_HASHES,
  type PotAddresses,
  SAFE_FALLBACK_HANDLER_SLOT,
  SAFE_PROXY_RUNTIME_CODE_HASH,
  potAddresses,
  predictPotAddress,
  safeAbi,
} from "../src/legalBody/safePot";
import { EIP712_DOMAIN_FIELDS } from "../src/legalBody/statement";

// ── Constants ─────────────────────────────────────────────────────────────────────────────────

/** Arc testnet: the one chain this script runs on. */
const ARC_TESTNET = 5042002;
/** Safe's contracts on Arc testnet, as `safePot.ts` names them. */
const SAFE_CONTRACTS = potAddresses(ARC_TESTNET) as PotAddresses;
/** The live ERC-8004 identity registry on Arc testnet: where the rehearsal registers its agent. */
const LIVE_IDENTITY_REGISTRY: Address = "0x8004A818BFB912233c491871b3d84c89A494BD9e";

const DEFAULT_STATE = join(homedir(), ".cache", "novi-contract-wallet-act");
const OWNER_KEY_FILE = "owner.key";
const IDENTITY_KEY_FILE = "identity.key";
const SAFE_FILE = "safe.json";

/** The Safe's salt nonce: 0. Each owner key is new, so its Safe's address is its own, and a second
 *  run of `create-safe` predicts the same address and finds the Safe an earlier run created. */
const SALT_NONCE = 0n;
/** How long the wallet message the rehearsal prepares lives: the website's 270 seconds, inside
 *  the registry's 300. */
const WALLET_SET_TTL_SECONDS = 270n;
/** The gas estimate of the Safe's creation, raised by a quarter: room for the node's estimate. */
const GAS_MARGIN_NUMERATOR = 5n;
const GAS_MARGIN_DENOMINATOR = 4n;
/** The fee money the rehearsal gives the identity's key: 1 USDC, in native wei. */
const REHEARSAL_IDENTITY_FUNDS = 10n ** 18n;

const EXIT = Object.freeze({ done: 0, refused: 1, fund: 2 });

const USAGE = [
  "Usage: npx tsx scripts/contract-wallet-act.mts <command> --rpc <url> [--state <dir>]",
  "  create-safe",
  "  sign-message --file <json>",
  "  build-act --record-base <url> --agent <id> --kind <kind> --amount <usd> --content <file> --out <file>",
  "            [--counterparty <address>] [--with-guardian] [--sign-within <seconds>]",
  "  sign-act --file <json> --out <file>",
  "  rehearse",
].join("\n");

/** SafeProxyFactory v1.4.1: the creation. */
const proxyFactoryAbi = parseAbi([
  "function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)",
]);
/** CompatibilityFallbackHandler v1.4.1: the Safe's message hash, asked of the handler for a Safe,
 *  and through the Safe itself (its fallback passes the call to the handler). One overload per
 *  list, so viem never picks an overload by the shape of an argument. */
const handlerAbi = parseAbi([
  "function getMessageHashForSafe(address safe, bytes message) view returns (bytes32)",
]);
const throughSafeAbi = parseAbi([
  "function getMessageHash(bytes message) view returns (bytes32)",
  "function domainSeparator() view returns (bytes32)",
]);
/** ERC-5267: the registry's own EIP-712 domain. */
const eip5267Abi = parseAbi([
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);
/** ERC-721's mint, as the registry emits it when an identity is registered. */
const transferEvent = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

// ── Refusals ──────────────────────────────────────────────────────────────────────────────────

/** A plain sentence that stops the command: exit 1, the sentence on standard error. */
export class Refusal extends Error {}

function refuse(sentence: string): never {
  throw new Refusal(sentence);
}

// ── The node ──────────────────────────────────────────────────────────────────────────────────

interface Node {
  rpc: string;
  pub: PublicClient;
  chainId: number;
}

/** The node at `rpc`, once it has answered chain id 5042002. Nothing is made or sent before. */
async function arcTestnetNode(rpc: string): Promise<Node> {
  const pub = createPublicClient({
    chain: chainFor(ARC_TESTNET, rpc),
    transport: http(rpc),
    ccipRead: false,
  });
  const chainId = await pub.getChainId();
  if (chainId !== ARC_TESTNET)
    refuse(
      `The node answers chain id ${chainId}. This script runs on Arc testnet only (chain id ${ARC_TESTNET}): nothing was created, signed or sent.`,
    );
  return { rpc, pub: pub as PublicClient, chainId };
}

/** The node answers `anvil_setBalance`: asked to set an address's balance to what it already is,
 *  so the call changes nothing. A real network's node does not know the method. */
async function assertAnvil(node: Node): Promise<void> {
  const probe = zeroAddress;
  const balance = await node.pub.getBalance({ address: probe });
  try {
    await setBalance(node, probe, balance);
  } catch {
    refuse(
      "This node does not answer anvil_setBalance: rehearse runs on a local anvil fork of Arc testnet only. Nothing was created, signed or sent.",
    );
  }
}

/** anvil's own `anvil_setBalance`: fee money for a fresh key on the fork. */
async function setBalance(node: Node, address: Address, wei: bigint): Promise<void> {
  await createTestClient({ mode: "anvil", transport: http(node.rpc) }).setBalance({
    address,
    value: wei,
  });
}

/** The code at Safe's singleton, proxy factory and fallback handler is the code `safePot.ts`
 *  pins: keccak256 of `eth_getCode`, as the pot's start-up check reads it. */
async function assertSafeContracts(node: Node): Promise<void> {
  for (const name of ["safeSingleton", "proxyFactory", "fallbackHandler"] as const) {
    const address = SAFE_CONTRACTS[name];
    const code = await node.pub.getCode({ address });
    const hash = code === undefined || code === "0x" ? null : keccak256(code);
    if (hash !== POT_CODE_HASHES[name])
      refuse(
        `Safe's ${name} at ${address} does not hold the pinned code on this node (code hash ${hash ?? "none"}): nothing was created or signed.`,
      );
  }
}

// ── The state ─────────────────────────────────────────────────────────────────────────────────

const KEY_SPELLING = /^0x[0-9a-fA-F]{64}$/;

/** A new key, written to `dir/name` with mode 600, never over a file that exists. Never printed. */
function writeNewKey(dir: string, name: string): Hex {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  const key = generatePrivateKey();
  writeFileSync(path, `${key}\n`, { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
  return key;
}

/** The key in `dir/name`, or null when there is no such file. Refused when others can read the
 *  file or it does not hold one key; the sentence never quotes the file. */
function readKey(dir: string, name: string): Hex | null {
  const path = join(dir, name);
  if (!existsSync(path)) return null;
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0)
    refuse(`${path} can be read by others (mode ${mode.toString(8)}): run chmod 600 on it first.`);
  const key = readFileSync(path, "utf8").trim();
  if (!KEY_SPELLING.test(key)) refuse(`${path} does not hold one key.`);
  return key as Hex;
}

/** What `create-safe` created, as `safe.json` keeps it. */
interface SafeRecord {
  chainId: number;
  owner: Address;
  safe: Address;
  saltNonce: string;
  singleton: Address;
  proxyFactory: Address;
  fallbackHandler: Address;
  /** The creation's transaction, null when a run found the Safe already on the chain. */
  txHash: Hex | null;
  block: string | null;
}

/** `safe.json` of `dir`, or null when there is none. A file that is not JSON, or not a Safe this
 *  script wrote (the chain, the two addresses, and the creation's transaction and block, both
 *  null or a hash and a block number), is refused with a sentence that names it. */
function readSafeRecord(dir: string): SafeRecord | null {
  const path = join(dir, SAFE_FILE);
  if (!existsSync(path)) return null;
  const value = readJson(path);
  if (
    !isObject(value) ||
    value.chainId !== ARC_TESTNET ||
    readAddress(value.owner) === null ||
    readAddress(value.safe) === null ||
    !isCreation(value.txHash, value.block)
  )
    refuse(`${path} is not a Safe this script created on Arc testnet.`);
  return value as unknown as SafeRecord;
}

/** The creation as `safe.json` keeps it: both null (a run found the Safe on the chain), or a
 *  transaction hash and its block number in canonical decimal. */
function isCreation(txHash: unknown, block: unknown): boolean {
  if (txHash === null && block === null) return true;
  return typeof txHash === "string" && HASH_SPELLING.test(txHash) && readUint(block) !== null;
}

/** The owner's key and the Safe of `dir`, the Safe and Safe's contracts checked on the node. */
async function loadSafe(node: Node, dir: string): Promise<{ ownerKey: Hex; safe: Address }> {
  const record = readSafeRecord(dir);
  if (record === null) refuse(`${dir} holds no Safe: run create-safe with the same --state first.`);
  const ownerKey = readKey(dir, OWNER_KEY_FILE);
  if (ownerKey === null) refuse(`${dir} holds a Safe but not its owner's key (${OWNER_KEY_FILE}).`);
  await assertSafeContracts(node);
  const owner = privateKeyToAccount(ownerKey).address;
  if (!sameAddress(owner, record.owner))
    refuse(`${join(dir, OWNER_KEY_FILE)} is not the key of the owner ${SAFE_FILE} names.`);
  await assertTheSafe(node, record.safe, owner);
  return { ownerKey, safe: getAddress(record.safe) };
}

// ── The Safe ──────────────────────────────────────────────────────────────────────────────────

/** Safe.setup([owner], 1, no call, no data, the compatibility fallback handler, no payment): one
 *  owner, one signature enough, and the handler that answers `isValidSignature`. */
function safeInitializer(owner: Address): Hex {
  return encodeFunctionData({
    abi: safeAbi,
    functionName: "setup",
    args: [
      [owner],
      1n,
      zeroAddress,
      "0x",
      SAFE_CONTRACTS.fallbackHandler,
      zeroAddress,
      0n,
      zeroAddress,
    ],
  });
}

/** The Safe at `safe` is a Safe v1.4.1 proxy of the pinned singleton, whose only owner is `owner`,
 *  threshold 1, with the pinned fallback handler. */
async function assertTheSafe(node: Node, safe: Address, owner: Address): Promise<void> {
  const code = await node.pub.getCode({ address: safe });
  if (code === undefined || code === "0x") refuse(`There is no Safe at ${safe} on this node.`);
  if (keccak256(code) !== SAFE_PROXY_RUNTIME_CODE_HASH)
    refuse(`The code at ${safe} is not a Safe v1.4.1 proxy.`);
  const read = { address: safe, abi: safeAbi } as const;
  const singleton = await node.pub.readContract({ ...read, functionName: "masterCopy" });
  const owners = await node.pub.readContract({ ...read, functionName: "getOwners" });
  const threshold = await node.pub.readContract({ ...read, functionName: "getThreshold" });
  const handlerWord = await node.pub.readContract({
    ...read,
    functionName: "getStorageAt",
    args: [BigInt(SAFE_FALLBACK_HANDLER_SLOT), 1n],
  });
  const handler = `0x${handlerWord.slice(-40)}`;
  if (!sameAddress(singleton, SAFE_CONTRACTS.safeSingleton))
    refuse(`The Safe at ${safe} runs another singleton (${singleton}).`);
  if (owners.length !== 1 || !sameAddress(owners[0], owner) || threshold !== 1n)
    refuse(`The Safe at ${safe} is not owned by ${owner} alone with threshold 1.`);
  if (!sameAddress(handler, SAFE_CONTRACTS.fallbackHandler))
    refuse(`The Safe at ${safe} does not have the compatibility fallback handler set.`);
}

type CreateSafeResult =
  | {
      state: "created" | "found";
      safe: Address;
      owner: Address;
      txHash: Hex | null;
      block: bigint | null;
    }
  | { state: "fund"; owner: Address; needWei: bigint; balanceWei: bigint };

/**
 * `create-safe` in `dir`. A Safe `safe.json` already names is checked and answered `found`. Else
 * the owner key (made now, or kept from a run that asked for fee money), the Safe's predicted
 * address, and: the Safe already there (an earlier run sent the creation and stopped before
 * writing `safe.json`): `found`; not enough fee money for the creation's estimate at the node's
 * fees: `fund`, and nothing is sent; else the creation, sent from the owner key, the Safe checked,
 * `created`.
 */
async function createSafe(node: Node, dir: string): Promise<CreateSafeResult> {
  await assertSafeContracts(node);
  const existing = readSafeRecord(dir);
  if (existing !== null) {
    const { safe } = await loadSafe(node, dir);
    return {
      state: "found",
      safe,
      owner: getAddress(existing.owner),
      txHash: existing.txHash,
      block: existing.block === null ? null : BigInt(existing.block),
    };
  }
  const ownerKey = readKey(dir, OWNER_KEY_FILE) ?? writeNewKey(dir, OWNER_KEY_FILE);
  const owner = privateKeyToAccount(ownerKey);
  const initializer = safeInitializer(owner.address);
  const safe = predictPotAddress(SAFE_CONTRACTS, initializer, SALT_NONCE);
  const record = (txHash: Hex | null, block: bigint | null): void => {
    const value: SafeRecord = {
      chainId: ARC_TESTNET,
      owner: owner.address,
      safe,
      saltNonce: SALT_NONCE.toString(),
      singleton: SAFE_CONTRACTS.safeSingleton,
      proxyFactory: SAFE_CONTRACTS.proxyFactory,
      fallbackHandler: SAFE_CONTRACTS.fallbackHandler,
      txHash,
      block: block === null ? null : block.toString(),
    };
    writeFileSync(join(dir, SAFE_FILE), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  };

  const there = await node.pub.getCode({ address: safe });
  if (there !== undefined && there !== "0x") {
    await assertTheSafe(node, safe, owner.address);
    record(null, null);
    return { state: "found", safe, owner: owner.address, txHash: null, block: null };
  }

  // A creation sent by an earlier run and not yet in a block would make a second one revert.
  const sent = await node.pub.getTransactionCount({ address: owner.address, blockTag: "latest" });
  const pending = await node.pub.getTransactionCount({
    address: owner.address,
    blockTag: "pending",
  });
  if (pending > sent)
    refuse(
      `A transaction from the owner ${owner.address} is still pending: wait for it, then run create-safe again.`,
    );

  const create = {
    address: SAFE_CONTRACTS.proxyFactory,
    abi: proxyFactoryAbi,
    functionName: "createProxyWithNonce",
    args: [SAFE_CONTRACTS.safeSingleton, initializer, SALT_NONCE],
  } as const;
  // Estimated from the owner's address, not its key, so no fee is put on the estimate and an
  // unfunded key can be estimated for.
  const estimate = await node.pub.estimateContractGas({ ...create, account: owner.address });
  const gas = (estimate * GAS_MARGIN_NUMERATOR) / GAS_MARGIN_DENOMINATOR;
  const fees = await node.pub.estimateFeesPerGas();
  const needWei = gas * fees.maxFeePerGas;
  const balanceWei = await node.pub.getBalance({ address: owner.address });
  if (balanceWei < needWei) return { state: "fund", owner: owner.address, needWei, balanceWei };

  const wallet = createWalletClient({
    account: owner,
    chain: chainFor(ARC_TESTNET, node.rpc),
    transport: http(node.rpc),
  });
  const txHash = await wallet.writeContract({
    ...create,
    gas,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
  const receipt = await node.pub.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success")
    refuse(`The Safe's creation ${txHash} reverted: no Safe was created.`);
  await assertTheSafe(node, safe, owner.address);
  record(txHash, receipt.blockNumber);
  return { state: "created", safe, owner: owner.address, txHash, block: receipt.blockNumber };
}

// ── Signing as the Safe ───────────────────────────────────────────────────────────────────────

/** What the node answered about the Safe's message hash for one digest, at one block. */
interface PinnedHash {
  block: bigint;
  safeMessageHash: Hex;
  domainSeparator: Hex;
}

/**
 * Step 1 of every signature: the Safe's message hash for `digest`, read on the node from the
 * handler (`getMessageHashForSafe(safe, abi.encode(digest))`) and through the Safe
 * (`getMessageHash(abi.encode(digest))`), and the Safe's `domainSeparator()`, at one block, each
 * equal to this script's own computation. Anything else is refused before a key signs.
 */
async function pinSafeMessageHash(node: Node, safe: Address, digest: Hex): Promise<PinnedHash> {
  const block = await node.pub.getBlockNumber({ cacheTime: 0 });
  const message = encodeAbiParameters([{ type: "bytes32" }], [digest]);
  const computed = safeMessageHash(node.chainId, safe, digest);
  const domain = safeDomainSeparator(node.chainId, safe);
  const fromHandler = await node.pub.readContract({
    address: SAFE_CONTRACTS.fallbackHandler,
    abi: handlerAbi,
    functionName: "getMessageHashForSafe",
    args: [safe, message],
    blockNumber: block,
  });
  const throughSafe = await node.pub.readContract({
    address: safe,
    abi: throughSafeAbi,
    functionName: "getMessageHash",
    args: [message],
    blockNumber: block,
  });
  const domainOnChain = await node.pub.readContract({
    address: safe,
    abi: throughSafeAbi,
    functionName: "domainSeparator",
    blockNumber: block,
  });
  if (
    !sameHex(fromHandler, computed) ||
    !sameHex(throughSafe, computed) ||
    !sameHex(domainOnChain, domain)
  )
    refuse(
      `The Safe's message hash read on this node at block ${block} is not the one computed here: nothing was signed.`,
    );
  return { block, safeMessageHash: computed, domainSeparator: domain };
}

/** The Safe's answer to a signature, read by the check's own node reader, as act:check reads it. */
async function askTheSafe(node: Node, safe: Address, digest: Hex, signature: Hex) {
  const answer = await agentActNodeReader(http(node.rpc)).erc1271(safe, digest, signature);
  if (answer.chainId !== ARC_TESTNET)
    refuse(
      `The node answered chain id ${answer.chainId} while the Safe was asked: nothing is kept.`,
    );
  return answer;
}

interface SafeSignature {
  digest: Hex;
  safeMessageHash: Hex;
  signature: Hex;
  /** The block the Safe's message hash was read at. */
  pinnedAt: bigint;
  /** The block the Safe accepted the signature at. */
  acceptedAt: bigint;
}

/** The Safe's signature for `digest`: the hash pinned on the node, the owner's signature of the
 *  Safe's own message hash, and the Safe's acceptance. Refused unless the Safe accepted it. */
async function signAsSafe(
  node: Node,
  ownerKey: Hex,
  safe: Address,
  digest: Hex,
): Promise<SafeSignature> {
  const pinned = await pinSafeMessageHash(node, safe, digest);
  const signature = await safeSignatureOf(ownerKey, node.chainId, safe, digest);
  const answer = await askTheSafe(node, safe, digest, signature);
  if (!answer.hasCode || !answer.accepted)
    refuse(
      `The Safe ${safe} did not accept the signature for ${digest} at block ${answer.block}: nothing is printed or written.`,
    );
  return {
    digest,
    safeMessageHash: pinned.safeMessageHash,
    signature,
    pinnedAt: pinned.block,
    acceptedAt: answer.block,
  };
}

// ── sign-message ──────────────────────────────────────────────────────────────────────────────

/** The four fields of the registry's `AgentWalletSet`, in its order. */
const WALLET_SET_FIELDS = [
  { name: "agentId", type: "uint256" },
  { name: "newWallet", type: "address" },
  { name: "owner", type: "address" },
  { name: "deadline", type: "uint256" },
] as const;

/** The wallet message, read: the registry's domain and the four values, the uint256 as bigints. */
interface WalletMessage {
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  agentId: bigint;
  newWallet: Address;
  owner: Address;
  deadline: bigint;
}

const WALLET_MESSAGE_SHAPE =
  "The file is not the wallet message the website's agent-wallet step shows for copying: one JSON object with exactly domain (name, version, chainId, verifyingContract), types (EIP712Domain and AgentWalletSet), primaryType AgentWalletSet, and message (agentId and deadline as decimal strings, newWallet and owner as addresses).";

/**
 * The wallet message as the website's copy box writes it (`walletSetText` in
 * `interface/src/lib/legalBody/agentWallet.ts`), read strictly, or null: exactly its four keys; a
 * domain of exactly a name, a version, a chain id that is a whole JSON number and a contract
 * address; the two type lists field for field; the primary type `AgentWalletSet`; a message of
 * exactly `agentId` and `deadline` as canonical decimal strings and `newWallet` and `owner` as
 * addresses. Nothing else is taken.
 */
function readWalletMessage(value: unknown): WalletMessage | null {
  if (!hasExactly(value, ["domain", "types", "primaryType", "message"])) return null;
  if (value.primaryType !== "AgentWalletSet") return null;
  const types = value.types;
  if (
    !hasExactly(types, ["EIP712Domain", "AgentWalletSet"]) ||
    !sameFields(types.EIP712Domain, EIP712_DOMAIN_FIELDS) ||
    !sameFields(types.AgentWalletSet, WALLET_SET_FIELDS)
  )
    return null;
  const d = value.domain;
  if (!hasExactly(d, ["name", "version", "chainId", "verifyingContract"])) return null;
  const verifyingContract = readAddress(d.verifyingContract);
  if (
    typeof d.name !== "string" ||
    typeof d.version !== "string" ||
    typeof d.chainId !== "number" ||
    !Number.isSafeInteger(d.chainId) ||
    d.chainId < 1 ||
    verifyingContract === null
  )
    return null;
  const m = value.message;
  if (!hasExactly(m, ["agentId", "newWallet", "owner", "deadline"])) return null;
  const agentId = readUint(m.agentId);
  const deadline = readUint(m.deadline);
  const newWallet = readAddress(m.newWallet);
  const owner = readAddress(m.owner);
  if (agentId === null || deadline === null || newWallet === null || owner === null) return null;
  return {
    domain: { name: d.name, version: d.version, chainId: d.chainId, verifyingContract },
    agentId,
    newWallet,
    owner,
    deadline,
  };
}

/** The EIP-712 digest of the wallet message: what the registry hands the Safe. */
function walletMessageDigest(m: WalletMessage): Hex {
  return hashTypedData({
    domain: m.domain,
    types: { AgentWalletSet: WALLET_SET_FIELDS },
    primaryType: "AgentWalletSet",
    message: { agentId: m.agentId, newWallet: m.newWallet, owner: m.owner, deadline: m.deadline },
  });
}

/**
 * `sign-message --file`. The message must be for this chain and name this Safe as the new wallet;
 * its domain must be the one its contract answers (ERC-5267); its deadline must be ahead of the
 * head's time. Then the Safe signs it, and the registry's `setAgentWallet` from the identity's
 * owner is simulated with the signature: a read, nothing sent. The signature is answered only when
 * both said yes.
 */
async function signMessage(node: Node, dir: string, file: string) {
  const { ownerKey, safe } = await loadSafe(node, dir);
  const m = readWalletMessage(readJson(file)) ?? refuse(WALLET_MESSAGE_SHAPE);
  if (m.domain.chainId !== node.chainId)
    refuse(`The message is for chain id ${m.domain.chainId}, not this node's (${node.chainId}).`);
  if (!sameAddress(m.newWallet, safe))
    refuse(`The message names the wallet ${m.newWallet}, not this Safe (${safe}).`);
  const registry = m.domain.verifyingContract;
  const [fields, name, version, chainId, contract, , extensions] = await node.pub.readContract({
    address: registry,
    abi: eip5267Abi,
    functionName: "eip712Domain",
  });
  if (
    fields !== "0x0f" ||
    name !== m.domain.name ||
    version !== m.domain.version ||
    chainId !== BigInt(node.chainId) ||
    !sameAddress(contract, registry) ||
    extensions.length !== 0
  )
    refuse(`The message's domain is not the one the contract at ${registry} answers.`);
  const head = await node.pub.getBlock({ blockTag: "latest" });
  if (head.timestamp >= m.deadline)
    refuse(
      "The message's deadline has passed on this chain's clock: prepare a new message on the website.",
    );

  const signed = await signAsSafe(node, ownerKey, safe, walletMessageDigest(m));
  try {
    await node.pub.simulateContract({
      account: m.owner,
      address: registry,
      abi: iIdentityRegistryAbi,
      functionName: "setAgentWallet",
      args: [m.agentId, safe, m.deadline, signed.signature],
    });
  } catch (e) {
    refuse(
      `The Safe accepted the signature, but the registry would refuse setAgentWallet from ${m.owner} with it (${shortReason(e)}): prepare a new message on the website.`,
    );
  }
  const now = await node.pub.getBlock({ blockTag: "latest" });
  return {
    safe,
    registry,
    agentId: m.agentId,
    identityOwner: m.owner,
    deadline: m.deadline,
    secondsLeft: m.deadline > now.timestamp ? m.deadline - now.timestamp : 0n,
    digest: signed.digest,
    safeMessageHash: signed.safeMessageHash,
    hashPinnedAtBlock: signed.pinnedAt,
    acceptedAtBlock: signed.acceptedAt,
    registrySimulated: true,
    signature: signed.signature,
  };
}

// ── build-act ─────────────────────────────────────────────────────────────────────────────────

/** The hosts of this machine, the only ones a plain http record base is taken for: the rule of
 *  `act:check` (`src/cli/actCheck.ts`). */
const THIS_MACHINE: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];
/** How long one read of the record may take: as `act:check` waits. */
const RECORD_TIMEOUT_MS = 30_000;
/** The seconds an act built here gives its signer when `--sign-within` is not given. */
const DEFAULT_SIGN_WITHIN_SECONDS = 3_600n;

/**
 * `--record-base` read by the rule of `act:check`: an http or https address with no user, no
 * password, no query and no fragment; https, or plain http to a host of this machine only. Its
 * origin and path, with no slash at the end: each read adds a path to it.
 */
function recordBaseOf(value: string): string {
  let url: URL | null;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (
    url === null ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    refuse(
      "--record-base must be the http or https address the record is served at, with no query.",
    );
  if (url.protocol !== "https:" && !THIS_MACHINE.includes(url.hostname))
    refuse(
      "--record-base must be an https address; plain http is taken only for a record on this machine (localhost).",
    );
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** What an act is built from: the act's own choices, and what the record must name. */
export interface ActFromRecordInput {
  /** `--record-base`, as given. */
  recordBase: string;
  agentId: bigint;
  /** One of the form's eleven kinds. */
  kind: string;
  /** US dollars with two decimals, or the words `not stated`. */
  amountUsd: string;
  /** The bytes of what the act is about: the act signs their keccak256. */
  content: Uint8Array;
  /** The counterparty's own legal body, or null when the act names none. */
  counterparty: Address | null;
  /** The act names the record's Guardian Wallet, which then signs beside the agent. */
  withGuardian: boolean;
  /** The seconds from the act's issue to the time before which it is signed. */
  signWithinSeconds: bigint;
  /** The account the record must name as the agent's wallet: the Safe of `--state`. */
  wallet: Address;
  /** The node's chain id, which the statement must name. */
  chainId: number;
  /** The act's issue time, in unix seconds. */
  nowSeconds: bigint;
  /** Reads an address of the record: the global fetch, or a test app's requests. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

/**
 * The act's typed data, built from the agent's lookup at `<record-base>/legal-bodies/by-agent/<id>`
 * with the form's own builder, and the address read. Every value that is not the act's own choice
 * is the record's: the statement's chain, factory, legal name, filing number and legal body; the
 * Charter block's record address, the digest of its grant as it stands, and its Guardian Wallet
 * when asked for. Refused, with a sentence, unless the statement is for `chainId` and names
 * `wallet` as the agent's wallet, and the Charter block reads `published`, shows the Agent Key
 * `separate` at `wallet`, and publishes the form `novi.agent-act/1` at the address read. The
 * statement's signature is not verified here: `act:check` does that against its attestor.
 */
export async function actFromRecord(i: ActFromRecordInput): Promise<{
  typedData: AgentActTypedData;
  record: string;
}> {
  const base = recordBaseOf(i.recordBase);
  if (!(AGENT_ACT_KINDS as readonly string[]).includes(i.kind))
    refuse(`--kind must be one of the form's kinds: ${AGENT_ACT_KINDS.join(", ")}.`);
  if (!isAgentActAmount(i.amountUsd))
    refuse(
      `--amount must be US dollars with two decimals (150.00), or the words "${AGENT_ACT_AMOUNT_NOT_STATED}".`,
    );
  if (i.signWithinSeconds < 1n || i.signWithinSeconds > BigInt(AGENT_ACT_MAX_WINDOW_SECONDS))
    refuse(`--sign-within must be 1 to ${AGENT_ACT_MAX_WINDOW_SECONDS} seconds.`);
  const url = `${base}/legal-bodies/by-agent/${i.agentId}`;
  const answer = await readLookup(i.fetch, url);

  if (answer.legalBody !== true)
    refuse(`The record names no legal body for agent ${i.agentId} at ${url}.`);
  if (answer.statement === null)
    refuse(
      `The record could not read the chain just now: its answer at ${url} carries no statement. Try again.`,
    );
  const m = isObject(answer.statement) ? answer.statement.message : undefined;
  if (!isObject(m)) refuse(`The record's answer at ${url} carries no statement to build from.`);
  if (m.chainId !== String(i.chainId))
    refuse(
      `The record's statement is for chain id ${JSON.stringify(m.chainId)}, not this node's (${i.chainId}).`,
    );
  if (m.agentId !== i.agentId.toString())
    refuse(`The record's statement at ${url} is about another agent.`);
  const agentWallet = readAddress(m.agentWallet);
  if (agentWallet === null || !sameAddress(agentWallet, i.wallet))
    refuse(
      `The record names ${agentWallet ?? "no address"} as the agent's wallet, not ${i.wallet}: write the wallet on the identity first, and wait for the legal body to read active.`,
    );
  const factory = readAddress(m.factory);
  const legalBody = readAddress(m.legalBody);
  const { legalName, filingNumber } = m;
  if (
    factory === null ||
    legalBody === null ||
    typeof legalName !== "string" ||
    typeof filingNumber !== "string"
  )
    refuse(
      `The record's statement at ${url} does not state a factory, a legal body, a legal name and a filing number.`,
    );

  const charter = answer.charter;
  if (!isObject(charter) || charter.status !== "published")
    refuse(
      `The record's Charter block at ${url} does not read published: the act form exists only there.`,
    );
  const agentKey = charter.agentKey;
  if (
    !isObject(agentKey) ||
    agentKey.state !== "separate" ||
    !sameAddress(readAddress(agentKey.address), i.wallet)
  )
    refuse(`The record's Charter block does not show the Agent Key separate, at ${i.wallet}.`);
  const actForm = charter.actForm;
  if (!isObject(actForm) || actForm.status !== "published" || actForm.form !== AGENT_ACT_FORM)
    refuse(`The record's Charter block does not publish the form ${AGENT_ACT_FORM}.`);
  if (actForm.record !== url)
    refuse(
      `The record names its lookup at ${JSON.stringify(actForm.record)}, not at the address read (${url}): give --record-base as the record names it.`,
    );
  const grant: unknown = Array.isArray(charter.grants) ? charter.grants[0] : undefined;
  const grantDigest =
    isObject(grant) && typeof grant.digest === "string" && HASH_SPELLING.test(grant.digest)
      ? (grant.digest as Hex)
      : refuse("The record's Charter block shows no grant to make the act under.");
  let guardianWallet: Address = zeroAddress;
  if (i.withGuardian) {
    const named = readAddress(charter.guardianWallet);
    if (named === null || sameAddress(named, zeroAddress))
      refuse("The record's Charter block names no Guardian Wallet.");
    guardianWallet = named;
  }

  const typedData = buildAgentAct({
    chainId: i.chainId,
    factory,
    legalName,
    filingNumber,
    agentId: i.agentId,
    legalBody,
    record: url,
    grantDigest,
    kind: i.kind as AgentActKind,
    amountUsd: i.amountUsd,
    counterpartyLegalBody: i.counterparty ?? zeroAddress,
    contentHash: keccak256(i.content),
    guardianWallet,
    issuedAt: i.nowSeconds,
    signBefore: i.nowSeconds + i.signWithinSeconds,
  });
  return { typedData, record: url };
}

/** The lookup's JSON answer at `url`, read as `act:check` reads it: no redirect followed, 30
 *  seconds at most; anything but a 200 with a JSON object is refused. */
async function readLookup(
  fetchFn: ActFromRecordInput["fetch"],
  url: string,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(RECORD_TIMEOUT_MS),
    });
  } catch (e) {
    refuse(`The record could not be read: GET ${url} failed (${shortReason(e)}).`);
  }
  if (res.status !== 200)
    refuse(`The record could not be read: GET ${url} answered ${res.status}.`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    refuse(`The record could not be read: GET ${url} answered no JSON.`);
  }
  if (!isObject(body)) refuse(`The record could not be read: GET ${url} answered no lookup.`);
  return body;
}

/** The options of `build-act`, read from the command line. */
interface BuildActOptions {
  recordBase: string;
  agentId: bigint;
  kind: string;
  amountUsd: string;
  content: string;
  out: string;
  counterparty: Address | null;
  withGuardian: boolean;
  signWithinSeconds: bigint;
}

/**
 * `build-act`. The Safe of `dir` is checked on the node (Safe's contracts, the proxy, its one
 * owner); `--out` must not exist; then the act is built from the record (`actFromRecord`), issued
 * at this machine's clock, and its typed data written to `--out`. Nothing is signed or sent.
 */
async function buildAct(node: Node, dir: string, o: BuildActOptions) {
  const kept = readSafeRecord(dir);
  if (kept === null) refuse(`${dir} holds no Safe: run create-safe with the same --state first.`);
  await assertSafeContracts(node);
  const safe = getAddress(kept.safe);
  await assertTheSafe(node, safe, getAddress(kept.owner));
  if (existsSync(o.out)) refuse(`${o.out} exists: give --out a file that does not exist yet.`);
  let content: Uint8Array;
  try {
    content = readFileSync(o.content);
  } catch {
    refuse(`${o.content} cannot be read.`);
  }
  const { typedData, record } = await actFromRecord({
    recordBase: o.recordBase,
    agentId: o.agentId,
    kind: o.kind,
    amountUsd: o.amountUsd,
    content,
    counterparty: o.counterparty,
    withGuardian: o.withGuardian,
    signWithinSeconds: o.signWithinSeconds,
    wallet: safe,
    chainId: node.chainId,
    nowSeconds: BigInt(Math.floor(Date.now() / 1_000)),
    fetch: (url, init) => fetch(url, init),
  });
  writeFileSync(o.out, `${JSON.stringify(typedData, null, 2)}\n`, { flag: "wx" });
  const a = typedData.message;
  return {
    safe,
    record,
    agentId: a.agentId,
    legalBody: a.legalBody,
    grantDigest: a.grantDigest,
    kind: a.kind,
    amountUsd: a.amountUsd,
    counterpartyLegalBody: a.counterpartyLegalBody,
    guardianWallet: a.guardianWallet,
    contentHash: a.contentHash,
    issuedAt: a.issuedAt,
    signBefore: a.signBefore,
    digest: agentActDigest(typedData),
    out: o.out,
  };
}

// ── sign-act ──────────────────────────────────────────────────────────────────────────────────

const ACT_SHAPE =
  "The file is not an act's typed data in the form novi.agent-act/1: one JSON object with exactly domain, types (EIP712Domain and AgentAct), primaryType and message, spelled as the act's wire form spells its typedData.";

/**
 * `sign-act --file --out`. The file is the act's typed data alone, read by the form's own strict
 * reader (`readAgentAct`); its primary type, domain name and version must be the form's, and its
 * chain the node's. The Safe signs its digest (`agentActDigest`), and the wire form, the Agent
 * Key's signature beside the document and no Guardian signature, is written to `out` only after
 * the Safe accepted it, never over a file that exists.
 */
async function signAct(node: Node, dir: string, file: string, out: string) {
  const { ownerKey, safe } = await loadSafe(node, dir);
  if (existsSync(out)) refuse(`${out} exists: give --out a file that does not exist yet.`);
  const value = readJson(file);
  if (hasExactly(value, ["typedData", "signatures"]))
    refuse(
      "The file is a signed act's wire form: give the act's typed data alone (its typedData).",
    );
  const read = readAgentAct({
    typedData: value,
    signatures: { agentKey: null, guardianWallet: null },
  });
  if (read === null) refuse(ACT_SHAPE);
  const typedData: AgentActTypedData = read.typedData;
  if (
    typedData.primaryType !== AGENT_ACT_PRIMARY_TYPE ||
    typedData.domain.name !== AGENT_ACT_DOMAIN_NAME ||
    typedData.domain.version !== AGENT_ACT_DOMAIN_VERSION
  )
    refuse(
      `The act's primary type or domain is not the form's (${AGENT_ACT_PRIMARY_TYPE}, "${AGENT_ACT_DOMAIN_NAME}" version ${AGENT_ACT_DOMAIN_VERSION}).`,
    );
  if (typedData.domain.chainId !== node.chainId)
    refuse(
      `The act is for chain id ${typedData.domain.chainId}, not this node's (${node.chainId}).`,
    );

  const signed = await signAsSafe(node, ownerKey, safe, agentActDigest(typedData));
  const wire = agentActWire(typedData, { agentKey: signed.signature, guardianWallet: null });
  if (readAgentAct(wire) === null) throw new Error("the signed act does not read back");
  writeFileSync(out, `${JSON.stringify(wire, null, 2)}\n`, { flag: "wx" });
  return {
    safe,
    agentId: typedData.message.agentId,
    digest: signed.digest,
    safeMessageHash: signed.safeMessageHash,
    hashPinnedAtBlock: signed.pinnedAt,
    acceptedAtBlock: signed.acceptedAt,
    out,
  };
}

// ── rehearse ──────────────────────────────────────────────────────────────────────────────────

/** A step of the rehearsal that did not come out as it must. */
function rehearsalFailed(sentence: string): never {
  refuse(`The rehearsal failed: ${sentence}`);
}

/** The wallet message as the website's copy box writes it: two-space JSON, `EIP712Domain`
 *  declared, every uint256 of the message a decimal string, the chain id a JSON number. */
function walletMessageText(p: {
  agentId: bigint;
  safe: Address;
  owner: Address;
  deadline: bigint;
  registry: Address;
  domainName: string;
  domainVersion: string;
}): string {
  const typed = buildWalletSetTypedData({
    agentId: p.agentId,
    newWallet: p.safe,
    owner: p.owner,
    deadline: p.deadline,
    chainId: ARC_TESTNET,
    registry: p.registry,
    domainName: p.domainName,
    domainVersion: p.domainVersion,
  });
  return `${JSON.stringify(typed, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`;
}

/**
 * `rehearse`, on a local anvil fork of Arc testnet. In order: `create-safe` twice, as a person
 * runs it (the first asks for fee money, `anvil_setBalance` gives it, the second creates); a fresh
 * identity registered on the live registry, owned by a second fresh key; the wallet message as the
 * website shows it, deadline 270 seconds after the head, through `sign-message`; the owner's plain
 * signature of the message's digest, which the Safe must refuse; `setAgentWallet` sent from the
 * identity's owner, and `getAgentWallet` read back: the Safe. Then an act's typed data for that
 * agent through `sign-act`, read back from its file through the check's own node reader:
 * `hasCode: true, accepted: true`; and the same reader with the owner's plain signature of the
 * act's digest: `accepted: false`.
 */
async function rehearse(node: Node, stateRoot: string) {
  await assertAnvil(node);
  await assertSafeContracts(node);
  const dir = join(stateRoot, `rehearsal-${new Date().toISOString().replace(/[-:.]/g, "")}`);

  const first = await createSafe(node, dir);
  if (first.state !== "fund")
    rehearsalFailed(`the first create-safe answered ${first.state}, not a request for fee money.`);
  await setBalance(node, first.owner, first.needWei * 2n);
  const second = await createSafe(node, dir);
  if (second.state !== "created")
    rehearsalFailed(`the second create-safe answered ${second.state}, not created.`);
  const safe = second.safe;
  const ownerKey = readKey(dir, OWNER_KEY_FILE) ?? rehearsalFailed("the owner key file is gone.");

  // A fresh identity on the live registry, owned by a second fresh key.
  const identity = privateKeyToAccount(writeNewKey(dir, IDENTITY_KEY_FILE));
  await setBalance(node, identity.address, REHEARSAL_IDENTITY_FUNDS);
  const wallet = createWalletClient({
    account: identity,
    chain: chainFor(ARC_TESTNET, node.rpc),
    transport: http(node.rpc),
  });
  const registry = LIVE_IDENTITY_REGISTRY;
  const registerHash = await wallet.writeContract({
    address: registry,
    abi: iIdentityRegistryAbi,
    functionName: "register",
    args: ["https://example.test/contract-wallet-act/rehearsal-agent.json"],
  });
  const registered = await node.pub.waitForTransactionReceipt({ hash: registerHash });
  const mints = parseEventLogs({ abi: transferEvent, logs: registered.logs }).filter(
    (log) =>
      sameAddress(log.address, registry) &&
      sameAddress(log.args.from, zeroAddress) &&
      sameAddress(log.args.to, identity.address),
  );
  const mint = mints[0];
  if (registered.status !== "success" || mints.length !== 1 || mint === undefined)
    rehearsalFailed("the identity's registration did not mint exactly one identity.");
  const agentId = mint.args.tokenId;

  // The wallet message, as the website's step prepares it, signed as the Safe.
  const [, domainName, domainVersion] = await node.pub.readContract({
    address: registry,
    abi: eip5267Abi,
    functionName: "eip712Domain",
  });
  const head = await node.pub.getBlock({ blockTag: "latest" });
  const deadline = head.timestamp + WALLET_SET_TTL_SECONDS;
  const messageFile = join(dir, "wallet-message.json");
  writeFileSync(
    messageFile,
    walletMessageText({
      agentId,
      safe,
      owner: identity.address,
      deadline,
      registry,
      domainName,
      domainVersion,
    }),
    { flag: "wx" },
  );
  const message = await signMessage(node, dir, messageFile);
  const plainOnMessage = await askTheSafe(
    node,
    safe,
    message.digest,
    await sign({ hash: message.digest, privateKey: ownerKey, to: "hex" }),
  );
  if (!plainOnMessage.hasCode || plainOnMessage.accepted !== false)
    rehearsalFailed(
      "the Safe accepted its owner's plain signature of the wallet message's digest.",
    );

  // The wallet written on the identity, from its owner, and read back.
  const setHash = await wallet.writeContract({
    address: registry,
    abi: iIdentityRegistryAbi,
    functionName: "setAgentWallet",
    args: [agentId, safe, deadline, message.signature],
  });
  const set = await node.pub.waitForTransactionReceipt({ hash: setHash });
  if (set.status !== "success") rehearsalFailed(`setAgentWallet ${setHash} reverted.`);
  const registryWallet = await node.pub.readContract({
    address: registry,
    abi: iIdentityRegistryAbi,
    functionName: "getAgentWallet",
    args: [agentId],
  });
  if (!sameAddress(registryWallet, safe))
    rehearsalFailed(`the registry names ${registryWallet} as the agent's wallet, not the Safe.`);

  // An act for that agent. No legal body exists on this path, so only the signature is under
  // test: the amounts, the names, the record and the factory the domain names (a placeholder) are
  // inventions, and the check as a whole is not run.
  const now = (await node.pub.getBlock({ blockTag: "latest" })).timestamp;
  const typedData = buildAgentAct({
    chainId: ARC_TESTNET,
    factory: "0x00000000000000000000000000000000000000f1",
    legalName: "Fork Rehearsal Company",
    filingNumber: "0000000",
    agentId,
    legalBody: "0x00000000000000000000000000000000000000f2",
    record: `https://api.example.test/legal-bodies/by-agent/${agentId}`,
    grantDigest: keccak256(stringToBytes("contract-wallet-act rehearsal: the grant")),
    kind: "buy",
    amountUsd: "150.00",
    counterpartyLegalBody: zeroAddress,
    contentHash: keccak256(stringToBytes("contract-wallet-act rehearsal: two hours of compute")),
    guardianWallet: zeroAddress,
    issuedAt: now,
    signBefore: now + 3600n,
  });
  const actFile = join(dir, "act-typed-data.json");
  const actOut = join(dir, "act.json");
  writeFileSync(actFile, `${JSON.stringify(typedData, null, 2)}\n`, { flag: "wx" });
  const act = await signAct(node, dir, actFile, actOut);

  // The signed act, read back from its file, through the check's own reader.
  const wire = readAgentAct(readJson(actOut)) ?? rehearsalFailed("act.json does not read back.");
  const agentKey = wire.signatures.agentKey ?? rehearsalFailed("act.json carries no signature.");
  const digest = agentActDigest(wire.typedData);
  if (digest !== act.digest) rehearsalFailed("act.json's digest is not the one signed.");
  const reader = agentActNodeReader(http(node.rpc));
  const accepted = await reader.erc1271(safe, digest, agentKey);
  if (accepted.chainId !== ARC_TESTNET || !accepted.hasCode || accepted.accepted !== true)
    rehearsalFailed("the check's reader did not read the Safe's signature of the act as accepted.");
  const plain = await reader.erc1271(
    safe,
    digest,
    await sign({ hash: digest, privateKey: ownerKey, to: "hex" }),
  );
  if (!plain.hasCode || plain.accepted !== false)
    rehearsalFailed("the check's reader read the owner's plain signature of the act as accepted.");

  return {
    ok: true,
    chainId: node.chainId,
    block: plain.block,
    safe,
    owner: second.owner,
    agentId,
    identityOwner: identity.address,
    safeCreated: { txHash: second.txHash, block: second.block, feeMoneyAskedWei: first.needWei },
    walletMessage: {
      digest: message.digest,
      safeMessageHash: message.safeMessageHash,
      hashPinnedAtBlock: message.hashPinnedAtBlock,
      acceptedAtBlock: message.acceptedAtBlock,
      ownerPlainSignatureAccepted: plainOnMessage.accepted,
      setAgentWalletTx: setHash,
      registryWallet,
    },
    act: {
      digest,
      safeMessageHash: act.safeMessageHash,
      hashPinnedAtBlock: act.hashPinnedAtBlock,
      reader: { block: accepted.block, hasCode: accepted.hasCode, accepted: accepted.accepted },
      ownerPlainSignature: { block: plain.block, hasCode: plain.hasCode, accepted: plain.accepted },
    },
    files: dir,
  };
}

// ── Small readers ─────────────────────────────────────────────────────────────────────────────

const ADDRESS_SPELLING = /^0x[0-9a-fA-F]{40}$/;
/** 32 bytes of hex, in any letter case. */
const HASH_SPELLING = /^0x[0-9a-fA-F]{64}$/;
/** A uint256 in canonical decimal: digits only, no leading zero but "0" itself. */
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
const UINT256_MAX = 2n ** 256n - 1n;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `v` is an object, not an array, whose own keys are exactly `keys`. */
function hasExactly(v: unknown, keys: readonly string[]): v is Record<string, unknown> {
  return (
    isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k))
  );
}

/** A list of type fields equal to `fields`, field for field, each exactly a name and a type. */
function sameFields(v: unknown, fields: readonly { name: string; type: string }[]): boolean {
  if (!Array.isArray(v) || v.length !== fields.length) return false;
  return fields.every((f, i) => {
    const given: unknown = v[i];
    return hasExactly(given, ["name", "type"]) && given.name === f.name && given.type === f.type;
  });
}

/** An address read back checksummed: 40 hex digits, and a mixed-case spelling must carry its
 *  EIP-55 checksum. */
function readAddress(v: unknown): Address | null {
  if (typeof v !== "string" || !ADDRESS_SPELLING.test(v)) return null;
  const checksummed = getAddress(v.toLowerCase());
  const digits = v.slice(2);
  const mixedCase = /[a-f]/.test(digits) && /[A-F]/.test(digits);
  return mixedCase && checksummed !== v ? null : checksummed;
}

function readUint(v: unknown): bigint | null {
  if (typeof v !== "string" || !CANONICAL_DECIMAL.test(v)) return null;
  const n = BigInt(v);
  return n <= UINT256_MAX ? n : null;
}

const sameAddress = (a: unknown, b: unknown): boolean =>
  typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

const sameHex = (a: unknown, b: Hex): boolean =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** A file's JSON; a file that cannot be read or is not JSON is refused. */
function readJson(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    refuse(`${file} cannot be read.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    refuse(`${file} is not JSON.`);
  }
}

/** What a failed call says, in one line, without the node's address. */
function shortReason(e: unknown): string {
  if (e instanceof BaseError) {
    const reverted = e.walk((c) => c instanceof BaseError && "reason" in c && !!c.reason) as
      | (BaseError & { reason?: string })
      | null;
    return reverted?.reason ?? e.shortMessage;
  }
  return e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e);
}

// ── The command ───────────────────────────────────────────────────────────────────────────────

const COMMANDS = ["create-safe", "sign-message", "build-act", "sign-act", "rehearse"] as const;
type CommandName = (typeof COMMANDS)[number];

const OPTIONS = {
  rpc: { type: "string" },
  state: { type: "string" },
  file: { type: "string" },
  out: { type: "string" },
  "record-base": { type: "string" },
  agent: { type: "string" },
  kind: { type: "string" },
  amount: { type: "string" },
  content: { type: "string" },
  counterparty: { type: "string" },
  "with-guardian": { type: "boolean" },
  "sign-within": { type: "string" },
} as const;

/** The flags a command may take beside --rpc and --state. */
type Flag = Exclude<keyof typeof OPTIONS, "rpc" | "state">;
const FLAGS = Object.keys(OPTIONS).filter((f) => f !== "rpc" && f !== "state") as Flag[];

/** The flags each command needs, and the ones it may take. */
const FLAGS_OF: Record<CommandName, { needs: readonly Flag[]; may: readonly Flag[] }> = {
  "create-safe": { needs: [], may: [] },
  "sign-message": { needs: ["file"], may: [] },
  "build-act": {
    needs: ["record-base", "agent", "kind", "amount", "content", "out"],
    may: ["counterparty", "with-guardian", "sign-within"],
  },
  "sign-act": { needs: ["file", "out"], may: [] },
  rehearse: { needs: [], may: [] },
};

function print(value: unknown): void {
  process.stdout.write(
    `${JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`,
  );
}

/** The command line, read strictly: an unknown flag, or a flag without its value, is refused. */
function readCommandLine(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    refuse(`${(e as Error).message}\n${USAGE}`);
  }
}

/** The flags of `build-act`, read before the node is asked anything: the agent's number in
 *  canonical decimal, a counterparty that is an address other than zero, the seconds to sign
 *  within in canonical decimal. The kind, the amount and the base are read by `actFromRecord`. */
function readBuildActOptions(
  values: ReturnType<typeof readCommandLine>["values"],
): BuildActOptions {
  const agentId = readUint(values.agent);
  if (agentId === null) refuse("--agent must be the agent's number, in decimal.");
  let counterparty: Address | null = null;
  if (values.counterparty !== undefined) {
    counterparty = readAddress(values.counterparty);
    if (counterparty === null || sameAddress(counterparty, zeroAddress))
      refuse(
        "--counterparty must be the address of the counterparty's own legal body; leave it out when the act names none.",
      );
  }
  const signWithin =
    values["sign-within"] === undefined
      ? DEFAULT_SIGN_WITHIN_SECONDS
      : readUint(values["sign-within"]);
  if (signWithin === null) refuse("--sign-within must be a number of seconds, in decimal.");
  return {
    recordBase: values["record-base"] as string,
    agentId,
    kind: values.kind as string,
    amountUsd: values.amount as string,
    content: resolve(values.content as string),
    out: resolve(values.out as string),
    counterparty,
    withGuardian: values["with-guardian"] === true,
    signWithinSeconds: signWithin,
  };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = readCommandLine(argv);
  const command = positionals[0] as CommandName | undefined;
  if (positionals.length !== 1 || command === undefined || !COMMANDS.includes(command))
    refuse(`Name one command.\n${USAGE}`);
  const { needs, may } = FLAGS_OF[command];
  for (const flag of needs)
    if (values[flag] === undefined) refuse(`${command} needs --${flag}.\n${USAGE}`);
  for (const flag of FLAGS)
    if (!needs.includes(flag) && !may.includes(flag) && values[flag] !== undefined)
      refuse(`${command} takes no --${flag}.\n${USAGE}`);
  const buildOptions = command === "build-act" ? readBuildActOptions(values) : null;
  const rpc = values.rpc ?? refuse(`Give the node with --rpc.\n${USAGE}`);
  let protocol = "";
  try {
    protocol = new URL(rpc).protocol;
  } catch {
    refuse("--rpc is not a URL.");
  }
  if (protocol !== "http:" && protocol !== "https:") refuse("--rpc is not an http or https URL.");
  const state = resolve(values.state ?? DEFAULT_STATE);

  const node = await arcTestnetNode(rpc);
  switch (command) {
    case "create-safe": {
      const result = await createSafe(node, state);
      if (result.state === "fund") {
        print({
          state: "fund",
          owner: result.owner,
          needUsdc: formatEther(result.needWei),
          balanceUsdc: formatEther(result.balanceWei),
          next: `Send at least ${formatEther(result.needWei)} USDC of fee money to ${result.owner} on Arc testnet, then run create-safe again with the same --state.`,
        });
        return EXIT.fund;
      }
      print(result);
      return EXIT.done;
    }
    case "sign-message":
      print(await signMessage(node, state, values.file as string));
      return EXIT.done;
    case "build-act":
      print(await buildAct(node, state, buildOptions as BuildActOptions));
      return EXIT.done;
    case "sign-act":
      print(await signAct(node, state, values.file as string, resolve(values.out as string)));
      return EXIT.done;
    case "rehearse":
      print(await rehearse(node, state));
      return EXIT.done;
  }
}

// Run as a command only: a test imports `actFromRecord` and `Refusal` without running anything.
const isEntryPoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      const sentence = e instanceof Refusal ? e.message : `failed: ${shortReason(e)}`;
      process.stderr.write(`contract-wallet-act: ${sentence}\n`);
      process.exit(EXIT.refused);
    },
  );
