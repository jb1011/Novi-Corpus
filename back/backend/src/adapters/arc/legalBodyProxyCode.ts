import { type Address, type Hex, getAddress, isAddressEqual, keccak256 } from "viem";

/**
 * The code a legal body of a factory that lists versions runs at its own address: the standard
 * ERC-1967 proxy, which keeps the address of the version it runs in one storage slot and forwards
 * every call to it.
 *
 * The factory's start check proves only that the factory is consistent with itself (one creation
 * code, a stable address). These two checks are made on the body: its code is the standard proxy,
 * and the slot names the code the factory records for it. The public statement reads both before
 * it says which code a body runs (`LegalBodyChain.bodyCode`).
 */

/** The ERC-1967 implementation slot: `bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1)`. */
export const ERC1967_IMPLEMENTATION_SLOT: Hex =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

/**
 * The runtime code of OpenZeppelin's `ERC1967Proxy` (v5.1.0), as the factory deploys it, with its
 * metadata trailer cut. One entry per compiler the factory is built with, both with evm paris,
 * optimizer 200 runs, via IR:
 *
 * - the first, solc 0.8.24: 80 bytes, 133 with the trailer. The factory on Arc testnet was built
 *   with it, so its bodies run this code.
 * - the second, solc 0.8.38: 81 bytes, 134 with the trailer. The same steps; the newer compiler
 *   pushes a zero again where the older one kept it on the stack, one byte more. A factory built
 *   with 0.8.38 deploys this code.
 *
 * The trailer, 53 bytes in both, is the hash of the build's settings, which two builds of the same
 * source can differ in. Each entry jumps only inside itself, so the trailer cannot change what the
 * code does. It holds no immutables, so every body of one build has the same code.
 *
 * A list, so a later build of the factory adds its entry and the bodies created before still pass.
 * An entry is never removed while a body created on it exists.
 */
export const STANDARD_PROXY_RUNTIMES: readonly Hex[] = Object.freeze([
  "0x60806040527f360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc54600090819081906001600160a01b0316368280378136915af43d82803e15604b573d90f35b3d90fdfe",
  "0x60806040527f360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc5460009081906001600160a01b0316368280378136915af43d6000803e15604b573d6000f35b3d6000fdfe",
]);

/**
 * `code` without its metadata trailer: the last two bytes give the trailer's length, and that many
 * bytes before them, with the two, are cut. `undefined` when the code is not hex, is too short to
 * hold the trailer it announces, or holds nothing before it.
 */
export function withoutMetadataTrailer(code: Hex): Hex | undefined {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(code)) return undefined;
  const bytes = (code.length - 2) / 2;
  if (bytes < 2) return undefined;
  const trailer = Number.parseInt(code.slice(-4), 16);
  const kept = bytes - trailer - 2;
  if (kept < 1) return undefined;
  return `0x${code.slice(2, 2 + kept * 2)}`.toLowerCase() as Hex;
}

/** Whether `code`, its trailer cut, is one of {STANDARD_PROXY_RUNTIMES}. */
export function isStandardProxyRuntime(code: Hex | undefined): boolean {
  if (code === undefined) return false;
  const cut = withoutMetadataTrailer(code);
  return cut !== undefined && STANDARD_PROXY_RUNTIMES.some((r) => r.toLowerCase() === cut);
}

/**
 * The address an ERC-1967 implementation slot holds, or `undefined` when the word is not an
 * address (its upper 12 bytes are not zero). The proxy reads the slot as an address and so ignores
 * those bytes, but nothing this code base writes would set them: a word that has them is not one
 * the factory left.
 */
export function implementationInSlot(word: Hex): Address | undefined {
  const hex = word.slice(2).padStart(64, "0");
  if (hex.length !== 64 || !/^0{24}/.test(hex)) return undefined;
  return getAddress(`0x${hex.slice(24)}`);
}

/** Which of a body's two checks failed, and what was seen there: the keccak256 of the runtime
 *  read, or the slot's word. `seen` tells one wrong code from another, so a change pages again. */
export interface BodyCodeFault {
  check: "runtime" | "implementation";
  seen: Hex;
}

/**
 * The rule the public statement and the monitor share: a body of a factory that lists versions
 * runs the standard proxy, and its implementation slot names `recorded`, the code of the version
 * the factory records for it. `undefined` when both hold; otherwise the first check that failed.
 * The runtime is checked first: a body that is not the proxy has no slot worth reading.
 */
export function bodyCodeFault(
  runtime: Hex | undefined,
  slot: Hex | undefined,
  recorded: Address,
): BodyCodeFault | undefined {
  if (!isStandardProxyRuntime(runtime))
    return {
      check: "runtime",
      seen:
        runtime !== undefined && /^0x(?:[0-9a-fA-F]{2})*$/.test(runtime)
          ? keccak256(runtime)
          : "0x",
    };
  const inSlot = slot === undefined ? undefined : implementationInSlot(slot);
  if (inSlot === undefined || !isAddressEqual(inSlot, recorded))
    return {
      check: "implementation",
      seen: slot === undefined ? "0x" : wordOf(slot),
    };
  return undefined;
}

/** A slot's word as 32 lower-case bytes, so a node's `0x0` and the full zero word are one value.
 *  A word that is not hex, or is longer than 32 bytes, is kept as read. */
function wordOf(slot: Hex): Hex {
  const word = slot.toLowerCase();
  return /^0x[0-9a-f]{0,64}$/.test(word) ? `0x${word.slice(2).padStart(64, "0")}` : (word as Hex);
}
