/**
 * Who made a guardian's stored signature (`src/persistence/guardianSigner.ts`): the three columns
 * a signer is written as, and the signer they read back as. A signer that does not say who it is,
 * or that contradicts the guardian beside it, is refused before any row is written.
 *
 * Every address is a placeholder.
 */
import { type Address, getAddress } from "viem";
import { describe, expect, test } from "vitest";
import {
  type GuardianSigner,
  type SignerColumns,
  guardianSignerOf,
  signerColumns,
} from "../../src/persistence/guardianSigner";
import { LegalBodyInputError, ZERO_ADDRESS } from "../../src/persistence/legalBodyInput";

/** The guardian, and the single owner of a guardian that is a contract account: both checksummed,
 *  with letters to case. */
const GUARDIAN = getAddress(`0x${"ab".repeat(18)}00a1`);
const OWNER = getAddress(`0x${"cd".repeat(18)}00a2`);
const lower = (address: Address) => address.toLowerCase() as Address;
const upper = (address: Address) => `0x${address.slice(2).toUpperCase()}` as Address;

/** What `fn` throws, so a test can read its type and its sentence. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("nothing was thrown");
}

describe("signerColumns and guardianSignerOf", () => {
  test("a key's signer and a contract's come back from their columns as given, in lower case", () => {
    const key = signerColumns({ kind: "key", key: GUARDIAN }, GUARDIAN);
    expect(key).toEqual({
      signer_kind: "key",
      signature_checked_block: null,
      signer_key: lower(GUARDIAN),
    });
    expect(guardianSignerOf(key)).toEqual({ kind: "key", key: lower(GUARDIAN) });

    const contract = signerColumns({ kind: "contract", key: OWNER, checkedBlock: 7 }, GUARDIAN);
    expect(contract).toEqual({
      signer_kind: "contract",
      signature_checked_block: 7,
      signer_key: lower(OWNER),
    });
    expect(guardianSignerOf(contract)).toEqual({
      kind: "contract",
      key: lower(OWNER),
      checkedBlock: 7,
    });
  });

  test("a key given in another letter case than the guardian's is the guardian", () => {
    for (const [key, guardian] of [
      [lower(GUARDIAN), GUARDIAN],
      [upper(GUARDIAN), GUARDIAN],
      [GUARDIAN, lower(GUARDIAN)],
    ] as const) {
      expect(signerColumns({ kind: "key", key }, guardian).signer_key).toBe(lower(GUARDIAN));
      expect(() => signerColumns({ kind: "contract", key, checkedBlock: 7 }, guardian)).toThrow(
        "signer.key must not be the guardian for a contract's signature",
      );
    }
  });

  test.each<[sentence: string, signer: unknown]>([
    ["signer must name its kind: key or contract", { key: GUARDIAN }],
    ["signer.key must not be the zero address", { kind: "key", key: ZERO_ADDRESS }],
    ["signer.key must be the guardian for a key's signature", { kind: "key", key: OWNER }],
    [
      "signer.key must not be the guardian for a contract's signature",
      { kind: "contract", key: GUARDIAN, checkedBlock: 7 },
    ],
    [
      "signer.checkedBlock must be a whole number of at least 1",
      { kind: "contract", key: OWNER, checkedBlock: 0 },
    ],
    [
      "signer.checkedBlock is only for a contract's signature",
      { kind: "key", key: GUARDIAN, checkedBlock: 7 },
    ],
  ])("refuses, with its own sentence: %s", (sentence, signer) => {
    const err = thrownBy(() => signerColumns(signer as GuardianSigner, GUARDIAN));
    expect(err).toBeInstanceOf(LegalBodyInputError);
    expect((err as Error).message).toBe(sentence);
  });

  test("no signer, another kind, a contract with no block or one that is no whole number, and a key that is no address are refused too", () => {
    for (const [signer, sentence] of [
      [undefined, "signer must name its kind: key or contract"],
      [null, "signer must name its kind: key or contract"],
      ["key", "signer must name its kind: key or contract"],
      [{ kind: "passkey", key: GUARDIAN }, "signer must name its kind: key or contract"],
      [
        { kind: "contract", key: OWNER },
        "signer.checkedBlock must be a whole number of at least 1",
      ],
      [
        { kind: "contract", key: OWNER, checkedBlock: 7.5 },
        "signer.checkedBlock must be a whole number of at least 1",
      ],
      [
        { kind: "contract", key: OWNER, checkedBlock: 7n },
        "signer.checkedBlock must be a whole number of at least 1",
      ],
      [{ kind: "key" }, "signer.key must be a 0x address"],
    ] as [unknown, string][]) {
      const err = thrownBy(() => signerColumns(signer as GuardianSigner, GUARDIAN));
      expect(err, sentence).toBeInstanceOf(LegalBodyInputError);
      expect((err as Error).message).toBe(sentence);
    }
  });

  test("columns no table holds, a contract's with no block or a key's with one, are never read as a signer", () => {
    for (const columns of [
      { signer_kind: "contract", signature_checked_block: null, signer_key: lower(OWNER) },
      { signer_kind: "key", signature_checked_block: 7, signer_key: lower(GUARDIAN) },
    ] as SignerColumns[])
      expect(() => guardianSignerOf(columns)).toThrow(
        "a stored signer is a key with no block, or a contract with the block it was checked at",
      );
  });
});
