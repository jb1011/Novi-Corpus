import { type Hex, type TestClient, keccak256 } from "viem";
import {
  ACCOUNT_CODE_HASHES,
  type AccountAddresses,
  accountAddresses,
} from "../../src/guardianAccount/safeAccount";
import runtime from "../fixtures/safeStack/runtime.json";

/**
 * THE GUARDIAN ACCOUNT'S PIECES ON A LOCAL CHAIN: the seven contracts, at the addresses they have on
 * Arc testnet, so a test creates and reads an account through the very code the public chain runs.
 *
 * The codes were read once by `scripts/read-safe-stack.mts`, which rewrites the fixture. Nothing is
 * fetched while a test runs.
 */

/** Each piece's runtime code, by the table's names. */
export const SAFE_STACK_CODES = runtime as Readonly<Record<keyof AccountAddresses, Hex>>;

/** The pieces, in the table's order. */
export const SAFE_STACK_PIECES = Object.keys(ACCOUNT_CODE_HASHES) as (keyof AccountAddresses)[];

/** Arc testnet's table: the addresses the pieces are placed at. */
export function safeStackAddresses(): AccountAddresses {
  const table = accountAddresses(5_042_002);
  if (table === null) throw new Error("safeStack: Arc testnet has no table of pieces");
  return table;
}

/**
 * Puts the seven pieces on an anvil chain and answers their table. Every code is checked against
 * its pinned hash first: bytes that are not the piece's are never installed.
 */
export async function installSafeStack(node: TestClient): Promise<AccountAddresses> {
  for (const piece of SAFE_STACK_PIECES) {
    const hash = keccak256(SAFE_STACK_CODES[piece]);
    if (hash !== ACCOUNT_CODE_HASHES[piece])
      throw new Error(
        `installSafeStack: the fixture's ${piece} hashes to ${hash}, not to the pinned ${ACCOUNT_CODE_HASHES[piece]}`,
      );
  }
  const table = safeStackAddresses();
  for (const piece of SAFE_STACK_PIECES)
    await node.setCode({ address: table[piece], bytecode: SAFE_STACK_CODES[piece] });
  return table;
}
