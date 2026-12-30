import { type Address, type Hex, type PublicClient, isAddressEqual, zeroAddress } from "viem";
import {
  ACCOUNT_CODE_HASHES,
  type AccountAddresses,
  type GuardianAccountReading,
  multicall3BlockAbi,
  recoveryModuleAbi,
  safeNonceAbi,
} from "../../guardianAccount/safeAccount";
import {
  SAFE_FALLBACK_HANDLER_SLOT,
  SAFE_GUARD_SLOT,
  SAFE_PROXY_RUNTIME_CODE_HASH,
  SAFE_SENTINEL,
  safeAbi,
} from "../../legalBody/safePot";
import {
  type PinnedCodeFault,
  addressInWord,
  checksummed,
  firstPinnedCodeFault,
  hashOfCode,
} from "./pinnedCode";

/**
 * A company's guardian account on chain, as the server reads it: an account at one block (`read`),
 * the code hash at an address (`codeHash`), and the check of the seven contracts an account is
 * built from (`assertAccountContracts`). Reads only: nothing here signs or sends. The reads work as
 * the pot's do (`safePotChain.ts`). A code hash is keccak256 of `eth_getCode`: Arc's nodes refuse
 * `eth_getProof`.
 */

/** The reads of a guardian account. Any failed read throws: a failure is never an answer. */
export interface GuardianAccountChainPort {
  /** The account at `blockNumber` (the latest block, read first and fresh, when absent). */
  read(account: Address, blockNumber?: bigint): Promise<GuardianAccountReading>;
  /** keccak256 of the code at an address at `blockNumber` (the latest block when absent), null for
   *  no code. */
  codeHash(address: Address, blockNumber?: bigint): Promise<Hex | null>;
}

/** The first page of the Safe's module list. A page that is not the end says so. */
const PAGE = 10n;

export class GuardianAccountChain implements GuardianAccountChainPort {
  constructor(
    private readonly d: {
      publicClient: PublicClient;
      addresses: AccountAddresses;
      chainId: number;
    },
  ) {}

  /**
   * The reads, all at one block. `getCode` first; then, only when its hash is the proxy's, one
   * `multicall` through the table's Multicall3 with `allowFailure: false`: the Safe's
   * `masterCopy()` (the proxy answers it itself), `getOwners()`, `getThreshold()`,
   * `getModulesPaginated(sentinel, 10)`, its guard and fallback handler slots by
   * `getStorageAt(slot, 1)` and `nonce()`; the recovery add-on's `getGuardians(account)` and
   * `threshold(account)`: the account's kits, and how many a recovery needs; and Multicall3's own
   * `getBlockNumber()`. The reading of an account is kept as evidence of what it was at its block,
   * so the block the node answered from is part of that answer: another one fails the read. Where
   * the code is not the proxy's, or there is none, no second read is made: `block` is then the
   * block that was asked for, and nothing shows which one the node answered from.
   */
  async read(account: Address, blockNumber?: bigint): Promise<GuardianAccountReading> {
    const client = this.d.publicClient;
    const a = this.d.addresses;
    const address = checksummed(account);
    // Read fresh: viem otherwise serves a cached head for its polling interval, and a read right
    // after the account's own creation could see an older block.
    const block = blockNumber ?? (await client.getBlockNumber({ cacheTime: 0 }));
    const codeHash = hashOfCode(await client.getCode({ address, blockNumber: block }));
    const at = { chainId: this.d.chainId, block, account: address, codeHash };
    if (codeHash !== SAFE_PROXY_RUNTIME_CODE_HASH)
      return {
        ...at,
        masterCopy: null,
        owners: [],
        threshold: 0n,
        modules: [],
        modulesComplete: false,
        guard: zeroAddress,
        fallbackHandler: zeroAddress,
        nonce: 0n,
        kits: [],
        kitThreshold: 0n,
      };

    const safe = { address, abi: safeAbi } as const;
    const multicall3 = checksummed(a.multicall3);
    const recovery = { address: checksummed(a.recoveryModule), abi: recoveryModuleAbi } as const;
    const [
      masterCopy,
      owners,
      threshold,
      [modules, nextModule],
      guardWord,
      handlerWord,
      nonce,
      kits,
      kitThreshold,
      blockRead,
    ] = await client.multicall({
      contracts: [
        { ...safe, functionName: "masterCopy" },
        { ...safe, functionName: "getOwners" },
        { ...safe, functionName: "getThreshold" },
        { ...safe, functionName: "getModulesPaginated", args: [SAFE_SENTINEL, PAGE] },
        { ...safe, functionName: "getStorageAt", args: [BigInt(SAFE_GUARD_SLOT), 1n] },
        { ...safe, functionName: "getStorageAt", args: [BigInt(SAFE_FALLBACK_HANDLER_SLOT), 1n] },
        { address, abi: safeNonceAbi, functionName: "nonce" },
        { ...recovery, functionName: "getGuardians", args: [address] },
        { ...recovery, functionName: "threshold", args: [address] },
        { address: multicall3, abi: multicall3BlockAbi, functionName: "getBlockNumber" },
      ],
      multicallAddress: multicall3,
      allowFailure: false,
      blockNumber: block,
    });
    if (blockRead !== block)
      throw new Error(
        `The guardian account was read at block ${blockRead}, not at block ${block}.`,
      );
    return {
      ...at,
      masterCopy,
      owners: [...owners],
      threshold,
      modules: [...modules],
      modulesComplete: isAddressEqual(nextModule, SAFE_SENTINEL),
      guard: addressInWord(guardWord, "guardian account's guard slot"),
      fallbackHandler: addressInWord(handlerWord, "guardian account's fallback handler slot"),
      nonce,
      kits: [...kits],
      kitThreshold,
    };
  }

  async codeHash(address: Address, blockNumber?: bigint): Promise<Hex | null> {
    const at = checksummed(address);
    return hashOfCode(
      await this.d.publicClient.getCode(
        blockNumber === undefined ? { address: at } : { address: at, blockNumber },
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// The start-up check
// ---------------------------------------------------------------------------------------------

/** The seven contracts by the names a person checks them by, in the order they are reported. */
const ACCOUNT_CONTRACT_NAMES: Readonly<Record<keyof AccountAddresses, string>> = {
  safeSingleton: "SafeL2 v1.4.1",
  proxyFactory: "SafeProxyFactory v1.4.1",
  fallbackHandler: "CompatibilityFallbackHandler v1.4.1",
  multicall3: "Multicall3",
  multiSend141: "MultiSend v1.4.1",
  safeModuleSetup: "SafeModuleSetup",
  recoveryModule: "Social Recovery Module v0.2.0",
};
const ACCOUNT_CONTRACTS = Object.keys(ACCOUNT_CONTRACT_NAMES) as (keyof AccountAddresses)[];

/**
 * The one error `assertAccountContracts` throws, whose `reason` says which: mismatch, or unreadable
 * with the read's own error as `cause` (`PinnedCodeFault`). `piece` is the table's name of the
 * contract at fault. The message is one line for the boot log: it names the contract, its address
 * and the hashes.
 */
export class AccountContractsNotVerifiedError extends Error {
  readonly reason: "mismatch" | "unreadable";
  readonly piece: keyof AccountAddresses;

  constructor(f: PinnedCodeFault<keyof AccountAddresses>) {
    super(
      AccountContractsNotVerifiedError.describe(f),
      "cause" in f ? { cause: f.cause } : undefined,
    );
    this.name = "AccountContractsNotVerifiedError";
    this.reason = f.reason;
    this.piece = f.contract;
  }

  private static describe(f: PinnedCodeFault<keyof AccountAddresses>): string {
    const which = `${f.reason}: the guardian account's ${ACCOUNT_CONTRACT_NAMES[f.contract]} (${f.contract})`;
    if ("unusable" in f) return `${which} has no address in the table`;
    if (f.reason === "unreadable") {
      const why = f.cause instanceof Error ? `: ${f.cause.message.split("\n")[0]}` : "";
      return `${which} at ${f.address} could not be read${why}`;
    }
    const found = f.actual === null ? "no code" : `code hashing to ${f.actual}`;
    return `${which} at ${f.address} holds ${found}, not the pinned ${f.expected}`;
  }
}

/** The check of the seven contracts on `a`, at the latest block, against `ACCOUNT_CODE_HASHES`:
 *  resolves when all seven hold the pinned code, throws `AccountContractsNotVerifiedError` for the
 *  first at fault otherwise (`firstPinnedCodeFault`). */
export async function assertAccountContracts(
  client: Pick<PublicClient, "getCode">,
  a: AccountAddresses,
): Promise<void> {
  const fault = await firstPinnedCodeFault(client, ACCOUNT_CONTRACTS, a, ACCOUNT_CODE_HASHES);
  if (fault !== null) throw new AccountContractsNotVerifiedError(fault);
}
