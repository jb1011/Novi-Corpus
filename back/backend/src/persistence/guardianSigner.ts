import type { Address } from "viem";
import {
  LegalBodyInputError,
  ZERO_ADDRESS,
  isIntegerWithin,
  requireAddress,
} from "./legalBodyInput";

/**
 * THE SIGNER OF A GUARDIAN'S STORED SIGNATURE, written once for the two tables that hold one
 * (`agreement_adoptions` and `charter_grant_changes` in db.ts): the three columns a row names its
 * signer with, and the signer they read back as.
 *
 * The signature of a contract account's single owner is 65 bytes, as the guardian's own is, so its
 * length does not say who made it. The writer says it, and the columns have no default: a signature
 * whose signer is not named is refused, never stored as the guardian's own.
 */

/** Who made a guardian's stored signature. `key` is the single key that signed. For the kind `key`
 *  it is the guardian itself. For `contract` the guardian is a contract account that answered for
 *  the signature at `checkedBlock`, and `key` was its owner then. */
export type GuardianSigner =
  | { kind: "key"; key: Address }
  | { kind: "contract"; key: Address; checkedBlock: number };

/** The signer as a row's columns hold it. */
export interface SignerColumns {
  signer_kind: "key" | "contract";
  /** The block a contract's signature was checked at; null for a key's. */
  signature_checked_block: number | null;
  /** The single key that signed, in lower case: for a key's signature, the guardian. */
  signer_key: string;
}

/**
 * The columns `signer` is written as, for a row whose guardian is `guardian`; addresses are
 * compared in lower case. Throws a `LegalBodyInputError`, before anything is written, for a signer
 * that does not name its kind, that contradicts the guardian (a key's signature is the guardian's
 * own, a contract's never), or whose block is missing for a contract or given for a key.
 */
export function signerColumns(signer: GuardianSigner, guardian: Address): SignerColumns {
  // Read as unknown values: a caller the types do not hold is refused here, not stored.
  const given = (signer ?? {}) as { kind?: unknown; key?: unknown; checkedBlock?: unknown };
  if (given.kind !== "key" && given.kind !== "contract")
    throw new LegalBodyInputError("signer must name its kind: key or contract");
  const key = requireAddress("signer.key", given.key).toLowerCase();
  if (key === ZERO_ADDRESS)
    throw new LegalBodyInputError("signer.key must not be the zero address");
  const isGuardian = key === requireAddress("guardian", guardian).toLowerCase();
  if (given.kind === "key") {
    if (!isGuardian)
      throw new LegalBodyInputError("signer.key must be the guardian for a key's signature");
    if (given.checkedBlock !== undefined)
      throw new LegalBodyInputError("signer.checkedBlock is only for a contract's signature");
    return { signer_kind: "key", signature_checked_block: null, signer_key: key };
  }
  if (isGuardian)
    throw new LegalBodyInputError("signer.key must not be the guardian for a contract's signature");
  if (!isIntegerWithin(given.checkedBlock, 1, Number.MAX_SAFE_INTEGER))
    throw new LegalBodyInputError("signer.checkedBlock must be a whole number of at least 1");
  return {
    signer_kind: "contract",
    signature_checked_block: given.checkedBlock,
    signer_key: key,
  };
}

/** The signer a row's columns name, its `key` in lower case, as the row holds it. Columns that no
 *  row of either table can hold (a contract's with no block, a key's with one) name no signer:
 *  their read throws. */
export function guardianSignerOf(row: SignerColumns): GuardianSigner {
  const key = row.signer_key as Address;
  const checkedBlock = row.signature_checked_block;
  if (row.signer_kind === "key" && checkedBlock === null) return { kind: "key", key };
  if (row.signer_kind === "contract" && checkedBlock !== null)
    return { kind: "contract", key, checkedBlock };
  throw new Error(
    "a stored signer is a key with no block, or a contract with the block it was checked at",
  );
}
