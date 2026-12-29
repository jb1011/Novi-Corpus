import {
  type Address,
  type Hex,
  type PublicClient,
  getAddress,
  isAddressEqual,
  keccak256,
  zeroAddress,
} from "viem";
import {
  ACCOUNT_CODE_HASHES,
  type AccountAddresses,
  type GuardianAccountReading,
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
/** An address in a storage word: 12 bytes of zeros, then its 20 bytes. */
const ADDRESS_WORD = /^0x0{24}[0-9a-fA-F]{40}$/;
/** Code as a node answers it: whole bytes in hex. */
const CODE = /^0x(?:[0-9a-fA-F]{2})+$/;

/** The address in a Safe's storage word, checksummed. Anything else in the word fails the read. */
function addressInWord(word: Hex, slot: string): Address {
  if (!ADDRESS_WORD.test(word))
    throw new Error(`The guardian account's ${slot} slot does not hold an address.`);
  return getAddress(`0x${word.slice(26).toLowerCase()}`);
}

/** An address as the reads send it: checksummed from lower case, so any letter case is taken. */
const checksummed = (x: Address): Address => getAddress(x.toLowerCase());

/** viem's getCode answers undefined for no code; a node may answer `0x`. */
const hashOf = (code: Hex | undefined): Hex | null =>
  code === undefined || code === "0x" ? null : keccak256(code);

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
   * `getStorageAt(slot, 1)` and `nonce()`, and the recovery add-on's `getGuardians(account)` and
   * `threshold(account)`: the account's kits, and how many a recovery needs.
   */
  async read(account: Address, blockNumber?: bigint): Promise<GuardianAccountReading> {
    const client = this.d.publicClient;
    const a = this.d.addresses;
    const address = checksummed(account);
    // Read fresh: viem otherwise serves a cached head for its polling interval, and a read right
    // after the account's own creation could see an older block.
    const block = blockNumber ?? (await client.getBlockNumber({ cacheTime: 0 }));
    const codeHash = hashOf(await client.getCode({ address, blockNumber: block }));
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
      ],
      multicallAddress: checksummed(a.multicall3),
      allowFailure: false,
      blockNumber: block,
    });
    return {
      ...at,
      masterCopy,
      owners: [...owners],
      threshold,
      modules: [...modules],
      modulesComplete: isAddressEqual(nextModule, SAFE_SENTINEL),
      guard: addressInWord(guardWord, "guard"),
      fallbackHandler: addressInWord(handlerWord, "fallback handler"),
      nonce,
      kits: [...kits],
      kitThreshold,
    };
  }

  async codeHash(address: Address, blockNumber?: bigint): Promise<Hex | null> {
    const at = checksummed(address);
    return hashOf(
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
 * The error `assertAccountContracts` throws. mismatch: the chain answered, and a contract holds no
 * code or other code. unreadable: a read of the code failed, or answered something that is not code
 * (the contract may be fine; it could not be confirmed), with the read's own error as `cause`. The
 * message is one line for the boot log: it names the contract, its address and the hashes.
 */
export class AccountContractsNotVerifiedError extends Error {
  constructor(
    readonly reason: "mismatch" | "unreadable",
    readonly piece: keyof AccountAddresses,
    address: Address,
    found: string,
    options?: { cause: unknown },
  ) {
    super(
      `${reason}: the guardian account's ${ACCOUNT_CONTRACT_NAMES[piece]} (${piece}) at ${address} ${found}`,
      options,
    );
    this.name = "AccountContractsNotVerifiedError";
  }
}

/**
 * Reads the code of the seven addresses at the latest block and compares keccak256 of each with
 * `ACCOUNT_CODE_HASHES`. Resolves when all seven match; otherwise throws
 * `AccountContractsNotVerifiedError` for the first contract at fault, a mismatch before an
 * unreadable one: the chain's answer for one contract is a stop whatever the others answered.
 */
export async function assertAccountContracts(
  client: Pick<PublicClient, "getCode">,
  a: AccountAddresses,
): Promise<void> {
  const reads = await Promise.allSettled(
    ACCOUNT_CONTRACTS.map(async (piece) => {
      const code = await client.getCode({ address: checksummed(a[piece]) });
      if (code !== undefined && code !== "0x" && !CODE.test(code))
        throw new Error("the node answered something that is not code");
      return hashOf(code);
    }),
  );
  let unreadable: AccountContractsNotVerifiedError | undefined;
  for (const [i, read] of reads.entries()) {
    const piece = ACCOUNT_CONTRACTS[i] as keyof AccountAddresses;
    if (read.status === "rejected") {
      const why = read.reason instanceof Error ? `: ${read.reason.message.split("\n")[0]}` : "";
      unreadable ??= new AccountContractsNotVerifiedError(
        "unreadable",
        piece,
        a[piece],
        `could not be read${why}`,
        { cause: read.reason },
      );
      continue;
    }
    const expected = ACCOUNT_CODE_HASHES[piece];
    if (read.value !== expected)
      throw new AccountContractsNotVerifiedError(
        "mismatch",
        piece,
        a[piece],
        `holds ${read.value === null ? "no code" : `code hashing to ${read.value}`}, not the pinned ${expected}`,
      );
  }
  if (unreadable) throw unreadable;
}
