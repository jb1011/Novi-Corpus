/**
 * THE ACCESS LIST, FOR THE TESTS WHOSE SUBJECT IS NOT THE LIST. Both keep the list required, as a
 * mainnet deployment does, so a door built with them runs its gate; the gate itself and the list
 * are tested in test/access/.
 */
import { getAddress, isAddress } from "viem";
import type { AccessDeps } from "../../src/access/access";

/** The list on, everyone on it: for a test about something else. */
export const OPEN_ACCESS: AccessDeps = Object.freeze({ required: true, isListed: () => true });

/** The list on, only these accounts on it (compared checksummed). */
export function listedOnly(addresses: readonly string[]): AccessDeps {
  const listed = new Set(addresses.map((address) => getAddress(address)));
  return {
    required: true,
    isListed: (address) => isAddress(address, { strict: false }) && listed.has(getAddress(address)),
  };
}
