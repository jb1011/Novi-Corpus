/**
 * A company's guardian account: the addresses and code hashes of the seven contracts it is built
 * from, the pinned ABI fragments, its creation data and predicted address, what a reading of it
 * holds (`GuardianAccountReading`) and how a reading differs from the account that was planned
 * (`differencesFromPlan`).
 *
 * The account is a Safe v1.4.1 with one owner, whose signature alone is enough, and one recovery
 * kit. The kit is an address the Social Recovery Module v0.2.0 holds for the account: it may start
 * a recovery, which gives the account another owner after seven days unless the owner cancels it.
 * The add-on calls that address a "guardian" in its own functions; here it is always the kit. No
 * contract of ours. Owner, kit, add-on and fallback handler are all set in the creation itself, so
 * no account exists without them, and the address is known before anything is sent.
 *
 * The Safe is the pot's (`src/legalBody/safePot.ts`): the same singleton, factory, fallback handler
 * and proxy, so its pinned values and its address rule are used from there. Nothing here reads a
 * chain, a clock or a key. Addresses are compared without regard to letter case; an address handed
 * back is checksummed.
 */
import { randomBytes } from "node:crypto";
import {
  type Address,
  type Hex,
  concat,
  encodeFunctionData,
  encodePacked,
  getAddress,
  parseAbi,
  size,
  zeroAddress,
} from "viem";
import {
  POT_CODE_HASHES,
  type PotAddresses,
  SAFE_PROXY_RUNTIME_CODE_HASH,
  multiSendAbi,
  predictPotAddress,
  safeAbi,
} from "../legalBody/safePot";

// ---------------------------------------------------------------------------------------------
// The addresses and their code
// ---------------------------------------------------------------------------------------------

/** The seven contracts a guardian account is built from and read through. */
export type AccountAddresses = Pick<
  PotAddresses,
  "safeSingleton" | "proxyFactory" | "fallbackHandler" | "multicall3"
> & {
  /** MultiSend v1.4.1, for the creation only: unlike MultiSendCallOnly it can delegatecall, which
   *  is how `safeModuleSetup` acts as the Safe itself. */
  multiSend141: Address;
  /** SafeModuleSetup: switches an add-on on from inside the Safe's own setup. */
  safeModuleSetup: Address;
  /** Social Recovery Module v0.2.0, the copy whose recoveries wait seven days. */
  recoveryModule: Address;
};

const ARC_TESTNET_ACCOUNT_ADDRESSES: AccountAddresses = {
  safeSingleton: "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762",
  proxyFactory: "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67",
  fallbackHandler: "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  multiSend141: "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526",
  safeModuleSetup: "0x2dd68b007B46fBe91B9A7c3EDa5A7a1063cB5b47",
  recoveryModule: "0xEaC444E2F28469E641215F129874Aff8294cAfE0",
};

const ARC_TESTNET_CHAIN_ID = 5042002;

/** The table: Arc testnet only; any other chain is null. Arc mainnet joins it once the recovery
 *  add-on is placed there. A new object each time, so a caller that changes its copy changes
 *  nothing else. */
export function accountAddresses(chainId: number): AccountAddresses | null {
  return chainId === ARC_TESTNET_CHAIN_ID ? { ...ARC_TESTNET_ACCOUNT_ADDRESSES } : null;
}

/** The seven code hashes, by the table's names: keccak256 of `eth_getCode` at each address. The
 *  server compares them at start-up. */
export const ACCOUNT_CODE_HASHES: Readonly<Record<keyof AccountAddresses, Hex>> = Object.freeze({
  safeSingleton: POT_CODE_HASHES.safeSingleton,
  proxyFactory: POT_CODE_HASHES.proxyFactory,
  fallbackHandler: POT_CODE_HASHES.fallbackHandler,
  multicall3: POT_CODE_HASHES.multicall3,
  multiSend141: "0x0e4f7fc66550a322d1e7688e181b75e217e662a4f3f4d6a29b22bc61217c4b77",
  safeModuleSetup: "0xaf2d170bb766d2773c3fa88717f5b3599827478074d3767d1dee55e5c2f3fbcb",
  recoveryModule: "0xd46c0c47dc9e3be052f61865745dfc3fac1e99abf4ad73565c6948331478c6d6",
});

/** How long a recovery waits before it can complete: seven days, fixed in the add-on's code. */
export const RECOVERY_WAIT_SECONDS = 604_800n;

// ---------------------------------------------------------------------------------------------
// Pinned ABI fragments: what the pot's own fragments lack
// ---------------------------------------------------------------------------------------------

/** Safe v1.4.1: its own counter of transactions. */
export const safeNonceAbi = parseAbi(["function nonce() view returns (uint256)"]);

/** SafeProxyFactory v1.4.1: the creation, and the event that names the new account. */
export const proxyFactoryAbi = parseAbi([
  "function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)",
  "event ProxyCreation(address indexed proxy, address singleton)",
]);

/** SafeModuleSetup: reached by a delegatecall of the setup. */
const safeModuleSetupAbi = parseAbi(["function enableModules(address[] modules)"]);

/** Social Recovery Module v0.2.0: the setup's write, and the two reads of an account's kits. */
export const recoveryModuleAbi = parseAbi([
  "function addGuardianWithThreshold(address _guardian, uint256 _threshold)",
  "function getGuardians(address _wallet) view returns (address[])",
  "function threshold(address _wallet) view returns (uint256)",
]);

/** Multicall3: the block a call runs at, asked beside the reads it answers for. */
export const multicall3BlockAbi = parseAbi([
  "function getBlockNumber() view returns (uint256 blockNumber)",
]);

// ---------------------------------------------------------------------------------------------
// The creation
// ---------------------------------------------------------------------------------------------

/** Why an account cannot be built: its kit is its owner's own wallet, or one of the two is the
 *  zero address or one of the seven pieces. */
export type AccountBuildProblem = "owner_is_kit" | "zero_address" | "pinned_address";

/** Thrown by `guardianAccountInitializer` before anything is encoded. */
export class AccountBuildError extends Error {
  readonly problem: AccountBuildProblem;
  constructor(problem: AccountBuildProblem) {
    super(`The guardian account cannot be built: ${problem}.`);
    this.name = "AccountBuildError";
    this.problem = problem;
  }
}

/** An address or bytes as written inside the encodings: lower case. viem takes an address in lower
 *  case without a checksum, so any letter case gives the same bytes. */
const low = <T extends Hex>(x: T): T => x.toLowerCase() as T;

const sameAddress = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase();

/** A list holding exactly `one`, in any letter case. */
const isExactly = (list: readonly Address[], one: Address): boolean =>
  list.length === 1 && list[0] !== undefined && sameAddress(list[0], one);

function assertBuildable(a: AccountAddresses, p: { owner: Address; kit: Address }): void {
  if (sameAddress(p.owner, p.kit)) throw new AccountBuildError("owner_is_kit");
  const is = (x: Address) => sameAddress(p.owner, x) || sameAddress(p.kit, x);
  if (is(zeroAddress)) throw new AccountBuildError("zero_address");
  if (Object.values(a).some(is)) throw new AccountBuildError("pinned_address");
}

/** One call of a MultiSend batch: operation 0 is a call, 1 a delegatecall. Packed as uint8,
 *  address, uint256, uint256 length, bytes. */
const multiSendPart = (operation: 0 | 1, to: Address, data: Hex): Hex =>
  encodePacked(
    ["uint8", "address", "uint256", "uint256", "bytes"],
    [operation, low(to), 0n, BigInt(size(data)), data],
  );

/**
 * Safe.setup([owner], 1, multiSend141, multiSend(delegatecall safeModuleSetup.enableModules([add-on]),
 * call add-on.addGuardianWithThreshold(kit, 1)), fallbackHandler, 0, 0, 0). The Safe delegatecalls
 * the batch, so both parts act as the Safe: the first switches the add-on on, the second names the
 * kit for the calling account. One kit is enough to start a recovery, and no one is paid for the
 * creation. Throws `AccountBuildError` first when the owner or the kit cannot be used.
 */
export function guardianAccountInitializer(
  a: AccountAddresses,
  p: { owner: Address; kit: Address },
): Hex {
  assertBuildable(a, p);
  const batch = encodeFunctionData({
    abi: multiSendAbi,
    functionName: "multiSend",
    args: [
      concat([
        multiSendPart(
          1,
          a.safeModuleSetup,
          encodeFunctionData({
            abi: safeModuleSetupAbi,
            functionName: "enableModules",
            args: [[low(a.recoveryModule)]],
          }),
        ),
        multiSendPart(
          0,
          a.recoveryModule,
          encodeFunctionData({
            abi: recoveryModuleAbi,
            functionName: "addGuardianWithThreshold",
            args: [low(p.kit), 1n],
          }),
        ),
      ]),
    ],
  });
  return encodeFunctionData({
    abi: safeAbi,
    functionName: "setup",
    args: [
      [low(p.owner)],
      1n,
      low(a.multiSend141),
      batch,
      low(a.fallbackHandler),
      zeroAddress,
      0n,
      zeroAddress,
    ],
  });
}

/** 128 random bits: the salt that keeps the address of an account from being worked out from its
 *  owner and its kit. */
export function newSaltNonce(): bigint {
  return BigInt(`0x${randomBytes(16).toString("hex")}`);
}

/** The address the factory will create the account at: the pot's rule, over the same factory and
 *  singleton. Checksummed. Throws `PotBuildError` on a table that names any other. */
export function predictGuardianAccount(
  a: AccountAddresses,
  initializer: Hex,
  saltNonce: bigint,
): Address {
  return predictPotAddress(a, initializer, saltNonce);
}

/** proxyFactory.createProxyWithNonce(safeSingleton, initializer, saltNonce): the one call that
 *  creates the account, whoever sends it. A second one with the same values reverts. */
export function createAccountCall(
  a: AccountAddresses,
  initializer: Hex,
  saltNonce: bigint,
): { to: Address; data: Hex } {
  return {
    to: getAddress(low(a.proxyFactory)),
    data: encodeFunctionData({
      abi: proxyFactoryAbi,
      functionName: "createProxyWithNonce",
      args: [low(a.safeSingleton), initializer, saltNonce],
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// The reading
// ---------------------------------------------------------------------------------------------

/** What one block answered of an account. */
export interface GuardianAccountReading {
  chainId: number;
  block: bigint;
  account: Address;
  /** keccak256 of the code at the address, null for no code. What follows was read only when it is
   *  the proxy's hash; otherwise it is empty: null, empty lists, zeros and the zero address. */
  codeHash: Hex | null;
  /** The singleton the account runs. */
  masterCopy: Address | null;
  owners: Address[];
  threshold: bigint;
  /** The add-ons switched on: the first ten. */
  modules: Address[];
  /** False when those ten did not hold the end of the list. */
  modulesComplete: boolean;
  guard: Address;
  fallbackHandler: Address;
  /** The Safe's own counter of transactions. */
  nonce: bigint;
  /** The kits the recovery add-on holds for the account, and how many a recovery needs. */
  kits: Address[];
  kitThreshold: bigint;
}

export type PlanDifference =
  | "no_code"
  | "other_code"
  | "master_copy"
  | "owners"
  | "threshold"
  | "modules"
  | "kits"
  | "kit_threshold"
  | "guard"
  | "fallback_handler";

/**
 * How a reading differs from the account planned for `plan`: empty only when the account runs the
 * pinned proxy and singleton, its one owner and its one kit are the planned ones, each enough
 * alone, the recovery add-on is its only add-on, it has no guard, and its fallback handler is the
 * pinned one. No code, or other code, is said alone: nothing else was read. The counter is not
 * compared: an owner who used the account changed nothing of the plan.
 */
export function differencesFromPlan(
  a: AccountAddresses,
  plan: { owner: Address; kit: Address },
  r: GuardianAccountReading,
): PlanDifference[] {
  if (r.codeHash === null) return ["no_code"];
  if (low(r.codeHash) !== SAFE_PROXY_RUNTIME_CODE_HASH) return ["other_code"];
  const differences: PlanDifference[] = [];
  if (r.masterCopy === null || !sameAddress(r.masterCopy, a.safeSingleton))
    differences.push("master_copy");
  if (!isExactly(r.owners, plan.owner)) differences.push("owners");
  if (r.threshold !== 1n) differences.push("threshold");
  if (!r.modulesComplete || !isExactly(r.modules, a.recoveryModule)) differences.push("modules");
  if (!isExactly(r.kits, plan.kit)) differences.push("kits");
  if (r.kitThreshold !== 1n) differences.push("kit_threshold");
  if (!sameAddress(r.guard, zeroAddress)) differences.push("guard");
  if (!sameAddress(r.fallbackHandler, a.fallbackHandler)) differences.push("fallback_handler");
  return differences;
}
