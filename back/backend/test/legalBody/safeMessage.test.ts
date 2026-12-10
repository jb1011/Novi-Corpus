/**
 * A Safe's own message hash and its owner's signature (`safeMessage.ts`), pinned to what a fork of
 * Arc testnet answered (anvil at `https://rpc.testnet.arc.io`, forked at block 76,291,649, 8 Dec
 * 2026), with Safe v1.4.1's real contracts: the singleton, the proxy factory and the
 * CompatibilityFallbackHandler of `safePot.ts`, each code hash the pinned one.
 *
 * The real Safe of the 24 Nov run (`0x0bbB...77EF`, which exists on Arc testnet) answered its
 * `domainSeparator()`, and the handler answered `getMessageHashForSafe(safe, abi.encode(D))` for
 * it, at block 76,291,649. The Safe's `getMessageHash(abi.encode(D))`, asked through its fallback,
 * answered the same.
 *
 * The vector's Safe exists on the fork only: created at block 76,291,650 by the proxy factory with
 * salt nonce 0 for the vector's owner, its only owner, threshold 1, the handler set and no other
 * setup call. At that block it answered `isValidSignature(D, SIGNATURE)` with `0x1626ba7e`, and
 * `isValidSignature(D, PLAIN)`, the owner's signature of D itself, with a revert (`GS026`). A second
 * fork, at block 76,293,115, answered every value the same (the vector's Safe at 76,293,116).
 *
 * The owner's key is made from a phrase for this file: it holds nothing on any chain. A vector that
 * stops reproducing is a stop, never a new expected value.
 */
import {
  type Address,
  type Hex,
  concat,
  encodeAbiParameters,
  hashTypedData,
  keccak256,
  recoverAddress,
  size,
  toBytes,
} from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { describe, expect, test } from "vitest";
import {
  SAFE_DOMAIN_TYPEHASH,
  SAFE_MESSAGE_TYPEHASH,
  safeDomainSeparator,
  safeMessageHash,
  safeSignatureOf,
} from "../../src/legalBody/safeMessage";

const ARC_TESTNET = 5042002;

/** The hash the Safe is asked about. */
const D: Hex = keccak256(toBytes("contract-wallet-act: a digest for the Safe message vector"));
/** The real Safe of the 24 Nov run on Arc testnet, and what it and the handler answered. */
const SAFE_OF_THE_RUN: Address = "0x0bbBa174c1D6b6Edd2F1A86ff5af435B645b77EF";
const DOMAIN_OF_THE_RUN: Hex = "0xacef8aedcad3cab1a54053c55082b24c9921ba4ca1d6b86db7dcc8b42ee4f627";
const HASH_OF_THE_RUN: Hex = "0x65429f77962480c324155377c8d6ccdbb186791e22f6ad6adc19b8c13162bdcf";

/** The vector's owner, its Safe on the fork, what the handler answered for it, and the signature
 *  the Safe accepted. */
const OWNER_KEY: Hex = keccak256(
  toBytes("contract-wallet-act: the Safe message vector's owner key"),
);
const OWNER: Address = "0x49C34FE3Bd357165DE3a85f0c2D79718B261cC61";
const VECTOR_SAFE: Address = "0x29B45ED562e871fDbFa1172b7Df5671CE4443218";
const VECTOR_HASH: Hex = "0xe3b4b958b78ecfca80190244cdf4900db27f7828c711aefc54251d3b6e8ac624";
const SIGNATURE: Hex =
  "0x10c014ddede16d032f6dfd47b0ece87e748d88e08d5af770ff35b959617d88f24dab1293f714a2b339095c8fb7385beadd7b3d1ab549664250ff28c464909da71c";
/** The owner's signature of D itself, which the Safe refused. */
const PLAIN: Hex =
  "0xc906e71304b7f8c8214ea525bb9ec19669f4788ff3c27fc665bd4c563e133c8e65e23a2ca698b0e9821bb050f1a51d1b1dbc53718647470bbb99eefa85e2f9601b";

describe("the Safe's message hash", () => {
  test("the two typehashes are those of the type strings, as the verified source names them", () => {
    expect(SAFE_DOMAIN_TYPEHASH).toBe(
      keccak256(toBytes("EIP712Domain(uint256 chainId,address verifyingContract)")),
    );
    expect(SAFE_MESSAGE_TYPEHASH).toBe(keccak256(toBytes("SafeMessage(bytes message)")));
    expect(SAFE_DOMAIN_TYPEHASH).toBe(
      "0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218",
    );
    expect(SAFE_MESSAGE_TYPEHASH).toBe(
      "0x60b3cbf8b4a223d68d641b3b6ddf9a298e7f33710cf3d3a9d1146b5a6150fbca",
    );
  });

  test("the run's Safe: its domain separator and the handler's hash, as the fork answered them", () => {
    expect(safeDomainSeparator(ARC_TESTNET, SAFE_OF_THE_RUN)).toBe(DOMAIN_OF_THE_RUN);
    expect(safeMessageHash(ARC_TESTNET, SAFE_OF_THE_RUN, D)).toBe(HASH_OF_THE_RUN);
  });

  test("the vector's Safe: the handler's hash, as the fork answered it", () => {
    expect(safeMessageHash(ARC_TESTNET, VECTOR_SAFE, D)).toBe(VECTOR_HASH);
  });

  test("the same hash as viem's EIP-712 hash of SafeMessage over the Safe's domain", () => {
    expect(
      hashTypedData({
        domain: { chainId: ARC_TESTNET, verifyingContract: SAFE_OF_THE_RUN },
        types: { SafeMessage: [{ name: "message", type: "bytes" }] },
        primaryType: "SafeMessage",
        message: { message: D },
      }),
    ).toBe(HASH_OF_THE_RUN);
  });

  test("the handler's encoding: 0x1901, the domain separator, the SafeMessage struct hash", () => {
    const struct = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }],
        [SAFE_MESSAGE_TYPEHASH, keccak256(D)],
      ),
    );
    expect(safeMessageHash(ARC_TESTNET, SAFE_OF_THE_RUN, D)).toBe(
      keccak256(concat(["0x1901", DOMAIN_OF_THE_RUN, struct])),
    );
  });

  test("another chain or another Safe is another hash, and never the hash asked about", () => {
    const hash = safeMessageHash(ARC_TESTNET, SAFE_OF_THE_RUN, D);
    expect(safeMessageHash(5042, SAFE_OF_THE_RUN, D)).not.toBe(hash);
    expect(safeMessageHash(ARC_TESTNET, VECTOR_SAFE, D)).not.toBe(hash);
    expect(hash).not.toBe(D);
  });

  test("the address in any letter case gives the same hash", () => {
    expect(
      safeMessageHash(
        ARC_TESTNET,
        SAFE_OF_THE_RUN.toLowerCase() as Address,
        D.toUpperCase() as Hex,
      ),
    ).toBe(HASH_OF_THE_RUN);
  });

  test("a hash that is not 32 bytes throws", () => {
    expect(() => safeMessageHash(ARC_TESTNET, SAFE_OF_THE_RUN, "0x1234")).toThrow();
    expect(() => safeMessageHash(ARC_TESTNET, SAFE_OF_THE_RUN, concat([D, "0x00"]))).toThrow();
  });
});

describe("the owner's signature", () => {
  test("the vector's owner is the key's address", () => {
    expect(privateKeyToAccount(OWNER_KEY).address).toBe(OWNER);
  });

  test("the signature the vector's Safe accepted on the fork", async () => {
    expect(await safeSignatureOf(OWNER_KEY, ARC_TESTNET, VECTOR_SAFE, D)).toBe(SIGNATURE);
  });

  test("65 bytes, r then s then v, v 27 or 28: the Safe's plain ecrecover over its own hash", async () => {
    const signature = await safeSignatureOf(OWNER_KEY, ARC_TESTNET, VECTOR_SAFE, D);
    expect(size(signature)).toBe(65);
    expect(["0x1b", "0x1c"]).toContain(`0x${signature.slice(-2)}`);
    expect(await recoverAddress({ hash: VECTOR_HASH, signature })).toBe(OWNER);
  });

  test("never the owner's signature of the hash itself, which the Safe refused", async () => {
    expect(await sign({ hash: D, privateKey: OWNER_KEY, to: "hex" })).toBe(PLAIN);
    expect(await safeSignatureOf(OWNER_KEY, ARC_TESTNET, VECTOR_SAFE, D)).not.toBe(PLAIN);
  });
});
