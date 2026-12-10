import { type Address, type Hex, concat, encodeAbiParameters, getAddress, keccak256 } from "viem";
import { sign } from "viem/accounts";

/**
 * A SAFE'S OWN MESSAGE HASH AND ITS OWNER'S SIGNATURE: what the owner of a Safe v1.4.1 with the
 * CompatibilityFallbackHandler v1.4.1 (`safePot.ts` names both on Arc) signs, so that the Safe
 * accepts a hash under ERC-1271.
 *
 * A Safe answers `isValidSignature(bytes32 hash, bytes signature)` through its fallback handler.
 * The handler does not check the signature over `hash`: it checks it over the Safe's own message
 * hash for the 32 bytes of `hash` (`getMessageHashForSafe(safe, abi.encode(hash))`), that is
 * keccak256(0x19 0x01, the Safe's domain separator, keccak256(abi.encode(SAFE_MSG_TYPEHASH,
 * keccak256(abi.encode(hash))))), the EIP-712 hash of `SafeMessage(bytes message)` in the Safe's
 * domain `EIP712Domain(uint256 chainId,address verifyingContract)`. So the owner of a Safe signs
 * that hash, never `hash` itself: the Safe refuses an owner's signature of `hash` (`GS026`).
 *
 * The signature of an owner that is a plain key is 65 bytes, r then s then v, with v 27 or 28: the
 * Safe recovers the owner from its own hash with no prefix. One signature is enough for a Safe of
 * one owner and threshold 1; a Safe of more owners wants that many, in the owners' order, which
 * nothing here builds.
 *
 * Each value here was read from the verified source of the handler and the singleton on Arc
 * testnet, and pinned against what a fork of Arc testnet answered (`test/legalBody/safeMessage.test.ts`).
 * Nothing here reads a chain or a clock.
 */

/** keccak256("EIP712Domain(uint256 chainId,address verifyingContract)"): the Safe's
 *  `DOMAIN_SEPARATOR_TYPEHASH`. */
export const SAFE_DOMAIN_TYPEHASH: Hex =
  "0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218";
/** keccak256("SafeMessage(bytes message)"): the handler's `SAFE_MSG_TYPEHASH`. */
export const SAFE_MESSAGE_TYPEHASH: Hex =
  "0x60b3cbf8b4a223d68d641b3b6ddf9a298e7f33710cf3d3a9d1146b5a6150fbca";

/** The Safe's `domainSeparator()`: keccak256(abi.encode(SAFE_DOMAIN_TYPEHASH, chainId, safe)).
 *  The address is taken in any letter case. */
export function safeDomainSeparator(chainId: number, safe: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [SAFE_DOMAIN_TYPEHASH, BigInt(chainId), getAddress(safe.toLowerCase())],
    ),
  );
}

/**
 * What the handler's `isValidSignature(hash, signature)` checks the signature over: the Safe's own
 * message hash for the 32 bytes of `hash`, as `getMessageHashForSafe(safe, abi.encode(hash))`
 * answers it. Throws for a `hash` that is not 32 bytes: the call takes a bytes32.
 */
export function safeMessageHash(chainId: number, safe: Address, hash: Hex): Hex {
  const message = encodeAbiParameters([{ type: "bytes32" }], [hash.toLowerCase() as Hex]);
  const struct = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }],
      [SAFE_MESSAGE_TYPEHASH, keccak256(message)],
    ),
  );
  return keccak256(concat(["0x1901", safeDomainSeparator(chainId, safe), struct]));
}

/** The signature a Safe of one owner and threshold 1 accepts for `hash`: the owner's key signs the
 *  Safe's own message hash, 65 bytes, r then s then v (27 or 28), in lower case. */
export async function safeSignatureOf(
  ownerKey: Hex,
  chainId: number,
  safe: Address,
  hash: Hex,
): Promise<Hex> {
  const signature = await sign({
    hash: safeMessageHash(chainId, safe, hash),
    privateKey: ownerKey,
    to: "hex",
  });
  return signature.toLowerCase() as Hex;
}
