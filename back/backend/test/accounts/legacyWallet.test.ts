/**
 * THE MARK ON A PLACE THAT STILL READS THE ACCOUNT ID AS A WALLET (`src/accounts/legacyWallet.ts`).
 * A legacy id is its wallet's address, so the mark gives it back as it is; a new-style id is no
 * wallet, and the mark throws rather than let the place read it as one. Both go once the places
 * are rewritten.
 */
import { describe, expect, test } from "vitest";
import { newAccountId } from "../../src/accounts/accountId";
import { legacyWalletOf } from "../../src/accounts/legacyWallet";
import { acct } from "../helpers/accounts";

describe("legacyWalletOf", () => {
  test("a legacy id is the address it is, byte for byte", () => {
    const id = acct("0x00000000000000000000000000000000000000a1");
    expect(legacyWalletOf(id)).toBe("0x00000000000000000000000000000000000000A1");
  });

  test("a new-style id is not a wallet: the sentence names its first ten characters", () => {
    const id = newAccountId();
    expect(() => legacyWalletOf(id)).toThrow(`legacyWalletOf: ${id.slice(0, 10)} is not a wallet`);
    expect(id.slice(0, 10)).toMatch(/^acct_[0-9a-f]{5}$/);
  });
});
