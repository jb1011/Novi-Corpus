import {
  type Address,
  BaseError,
  ExecutionRevertedError,
  type Hex,
  type Transport,
  createPublicClient,
  encodeFunctionData,
} from "viem";
import type { ActChainReader } from "./agentActCheck";

/**
 * THE NODE READER OF THE CHECK OF AN AGENT'S SIGNED ACT (`agentActCheck.ts`): what a node of the
 * chain answers about an Agent Key that is an account holding code, step 3 of the rule the identity
 * registry and the factory apply (`LegalBodyFactory._isValidSignature`): ask the account whether it
 * accepts the signature, under ERC-1271.
 *
 * AT ONE BLOCK. It reads the head's number first, then the chain's id, then the code at that block
 * and, where there is code, the account's `isValidSignature(digest, signature)` at that same block,
 * and names the block in its answer. With no code at that block it calls nothing and answers
 * `hasCode: false`. The account accepts only by the factory's own rule (OpenZeppelin's
 * `SignatureChecker.isValidERC1271SignatureNow`): the call returns at least 32 bytes and the first
 * 32 are the selector `0x1626ba7e` followed by 28 zero bytes. A revert, a short answer, an empty one
 * or any other word refuses. Every answer carries the block it was read at and real booleans: the
 * check takes `true` only.
 *
 * A REVERT IS AN ANSWER; A NODE THAT FAILS IS NOT. A call the node answers as reverted (viem's
 * `ExecutionRevertedError`: JSON-RPC code 3, or a node's "execution reverted") refuses. Anything
 * else that fails (the node unreachable, a timeout, an internal error, a read of the code or of the
 * chain's id) is thrown, for the caller to say the node could not be read: never a refusal, never
 * an acceptance.
 *
 * NOTHING ELSE IS FETCHED. The client is made here with CCIP-Read off (EIP-3668): an account that
 * reverts with `OffchainLookup` would otherwise make the checker's machine fetch the addresses the
 * account names and call it back with what they answer, so a hostile account could choose who
 * answers for it. Such a revert is a revert: refused. No multicall batching.
 *
 * The chain's id is the node's, as it answers it: the check compares it with the chain the record's
 * statement names (`node_other_chain`).
 */

/** isValidSignature(bytes32 hash, bytes signature) returns (bytes4), as ERC-1271 declares it. */
const ERC1271_ABI = [
  {
    type: "function",
    name: "isValidSignature",
    stateMutability: "view",
    inputs: [
      { name: "hash", type: "bytes32" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [{ name: "", type: "bytes4" }],
  },
] as const;

/** The first word of an account's answer when it accepts a signature: the selector of
 *  `isValidSignature`, then 28 zero bytes, as the factory's rule compares it. */
const ERC1271_ACCEPTS: Hex = `0x1626ba7e${"00".repeat(28)}`;

/** The reader of the check over a node reached through `transport` (viem's `http` for the script,
 *  a stub in the tests). */
export function agentActNodeReader(transport: Transport): ActChainReader {
  const client = createPublicClient({ transport, ccipRead: false });
  return {
    async erc1271(address: Address, digest: Hex, signature: Hex) {
      const block = await client.getBlockNumber({ cacheTime: 0 });
      const chainId = await client.getChainId();
      const code = await client.getCode({ address, blockNumber: block });
      if (code === undefined || code === "0x")
        return { chainId, block, hasCode: false, accepted: false };
      let data: Hex | undefined;
      try {
        ({ data } = await client.call({
          to: address,
          data: encodeFunctionData({
            abi: ERC1271_ABI,
            functionName: "isValidSignature",
            args: [digest, signature],
          }),
          blockNumber: block,
        }));
      } catch (e) {
        if (isRevert(e)) return { chainId, block, hasCode: true, accepted: false };
        throw e;
      }
      return { chainId, block, hasCode: true, accepted: acceptsIn(data) };
    },
  };
}

/** The node answered the call as reverted. */
function isRevert(e: unknown): boolean {
  return (
    e instanceof BaseError && e.walk((cause) => cause instanceof ExecutionRevertedError) !== null
  );
}

/** The return data holds at least one word, and its first word is `ERC1271_ACCEPTS`. */
function acceptsIn(data: Hex | undefined): boolean {
  return (
    data !== undefined &&
    data.length >= ERC1271_ACCEPTS.length &&
    data.slice(0, ERC1271_ACCEPTS.length).toLowerCase() === ERC1271_ACCEPTS
  );
}
