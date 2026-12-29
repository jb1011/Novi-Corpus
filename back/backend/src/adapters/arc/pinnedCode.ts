import { type Address, type Hex, type PublicClient, getAddress, isAddress, keccak256 } from "viem";

/**
 * What the pot (`safePotChain.ts`) and the guardian account (`guardianAccountChain.ts`) share: how
 * an address, a contract's code and a storage word are read, and the check that a table's contracts
 * hold their pinned code (`firstPinnedCodeFault`). Each names a fault in its own error, with its
 * own words. Reads only.
 */

/** Code as a node answers it: whole bytes in hex. */
const CODE = /^0x(?:[0-9a-fA-F]{2})+$/;
/** A storage word: 32 bytes, written out in full. */
const WORD = /^0x[0-9a-fA-F]{64}$/;
/** The 12 bytes above an address in a word: zeros. */
const ZERO_PREFIX = /^0{24}$/;

/** An address as the reads send it: checksummed from lower case, so any letter case is taken
 *  (viem refuses a mixed case that is not the checksum when it encodes a call). */
export const checksummed = (x: Address): Address => getAddress(x.toLowerCase());

/** keccak256 of what `eth_getCode` answered, null for no code (viem's getCode answers undefined; a
 *  node may answer `0x`). Anything that is not code throws: it says nothing of the contract. */
export function hashOfCode(code: unknown): Hex | null {
  if (code === undefined || code === "0x") return null;
  if (typeof code !== "string" || !CODE.test(code))
    throw new Error(`the node answered something that is not code: ${String(code).slice(0, 20)}`);
  return keccak256(code as Hex);
}

/** The address in a storage word, its last 20 bytes, checksummed; `slot` says whose and which, as
 *  "pot's guard slot". A word that is not 32 bytes, or that holds anything above its last 20 bytes,
 *  is not an address: the read fails, never answers. */
export function addressInWord(word: Hex, slot: string): Address {
  if (typeof word !== "string" || !WORD.test(word))
    throw new Error(`The ${slot} did not answer one 32-byte word.`);
  if (!ZERO_PREFIX.test(word.slice(2, 26)))
    throw new Error(`The ${slot} does not hold an address.`);
  return getAddress(`0x${word.slice(26).toLowerCase()}`);
}

/**
 * Why a table's contracts are not verified. A mismatch is a stop: the table's entry is not an
 * address (`unusable`), or the chain answered no code (`actual` null) or code with another hash.
 * unreadable: a read failed, or answered something that is not code, and `cause` says how; the
 * contract may be fine.
 */
export type PinnedCodeFault<K extends string> =
  | { reason: "mismatch"; contract: K; unusable: "address" }
  | { reason: "mismatch"; contract: K; address: Address; expected: Hex; actual: Hex | null }
  | { reason: "unreadable"; contract: K; address: Address; cause: unknown };

/**
 * Reads the code of each of `contracts` at its address in `table`, at the latest block, and
 * compares its keccak256 with `hashes`, in lower case. Null when all match; otherwise the first
 * contract at fault in the order given, a mismatch before an unreadable one: the chain's answer for
 * one contract is a stop whatever the others answered. An entry that is not an address (in any
 * letter case) is found before any read is made, and is never `unreadable`, which the caller would
 * try again for ever. A contract without a pinned hash never matches.
 */
export async function firstPinnedCodeFault<K extends string>(
  client: Pick<PublicClient, "getCode">,
  contracts: readonly K[],
  table: Readonly<Record<K, Address>>,
  hashes: Readonly<Record<K, Hex>>,
): Promise<PinnedCodeFault<K> | null> {
  for (const contract of contracts) {
    const address: unknown = table[contract];
    if (typeof address !== "string" || !isAddress(address, { strict: false }))
      return { reason: "mismatch", contract, unusable: "address" };
  }
  const reads = await Promise.allSettled(
    contracts.map(async (contract) =>
      hashOfCode(await client.getCode({ address: checksummed(table[contract]) })),
    ),
  );
  let unreadable: PinnedCodeFault<K> | null = null;
  for (const [i, read] of reads.entries()) {
    const contract = contracts[i] as K;
    const address = table[contract];
    if (read.status === "rejected") {
      unreadable ??= { reason: "unreadable", contract, address, cause: read.reason };
      continue;
    }
    const expected = hashes[contract];
    if (
      read.value === null ||
      typeof expected !== "string" ||
      read.value !== expected.toLowerCase()
    )
      return { reason: "mismatch", contract, address, expected, actual: read.value };
  }
  return unreadable;
}
