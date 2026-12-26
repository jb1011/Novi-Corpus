import type { Address } from "viem";
import type { AccountId } from "./accountId";

/**
 * THE MARK ON A PLACE THAT STILL READS THE ACCOUNT ID AS A WALLET. Every account of today has a
 * legacy id, its wallet's address, so the place reads the right wallet for now; an account with
 * a new-style id has no wallet in its id, and the place throws rather than read one. Each call is
 * a place the next tasks rewrite to read the wallet itself; this file goes with the last of them.
 *
 * Returns a legacy id as the address it is, byte for byte. Throws for a new-style id.
 */
export function legacyWalletOf(id: AccountId): Address {
  if (isLegacyShape(id)) return id;
  throw new Error(`legacyWalletOf: ${id.slice(0, 10)} is not a wallet`);
}

/**
 * A legacy id: `0x` and 40 hex digits (a legacy id is always one, in EIP-55). Its own test, not
 * `hasAddressShape`: the website's copy of the act check bundles a module that calls this file,
 * and must take in nothing at all from it, so this file imports types only.
 */
function isLegacyShape(id: AccountId): id is AccountId & Address {
  return /^0x[0-9a-fA-F]{40}$/.test(id);
}
