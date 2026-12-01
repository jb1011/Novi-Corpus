import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type PublicClient,
} from "viem";
import { legalBodyFactoryAbi } from "../../abis/generated";

/**
 * Which of the two kinds of legal-body factory stands at an address.
 *
 * A factory that lists versions creates each legal body as a proxy: the body keeps its address, and
 * its code moves to a later listed version only with its guardian's signature. A factory deployed
 * before versions existed creates each legal body as a fixed copy of one code, which nothing can
 * replace. A deployment may serve either kind, and a legal body is always read through the factory
 * that created it, so every reader of a version asks this question first.
 */

/** The contract answered the call with a revert, or with no data: it has no such function. */
function refusedByContract(err: unknown): boolean {
  if (!(err instanceof BaseError)) return false;
  return (
    err.walk(
      (e) =>
        e instanceof ContractFunctionZeroDataError || e instanceof ContractFunctionRevertedError,
    ) instanceof BaseError
  );
}

/**
 * How many versions of the legal body's code `factory` lists, or `null` when it keeps no list: its
 * legal bodies are fixed copies.
 *
 * `null` is the contract's own answer, never a guess: `versionCount()` reverted or returned no
 * data, which is what a factory without the function does. An address with no code answers the
 * same way, so the caller must already know that a legal-body factory stands at `factory` (the
 * start checks read its owner, its registry and its typed-data domain first). A read the node
 * could not make (a transport failure, a timeout) throws: it says nothing about the factory.
 */
export async function versionCountOf(
  publicClient: Pick<PublicClient, "readContract">,
  factory: Address,
  blockNumber?: bigint,
): Promise<bigint | null> {
  try {
    return await publicClient.readContract({
      address: factory,
      abi: legalBodyFactoryAbi,
      functionName: "versionCount",
      blockNumber,
    });
  } catch (err) {
    if (refusedByContract(err)) return null;
    throw err;
  }
}
