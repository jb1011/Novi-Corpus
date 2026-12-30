/**
 * THE ACCOUNT ID (`src/accounts/accountId.ts`): a new one is `acct_` and 32 lower-case hex digits,
 * never shaped like an address; a legacy one is an address in its EIP-55 spelling. The strict
 * parser takes each shape only as it is written; the stored-value reader takes an address in any
 * letter case and gives it back in EIP-55.
 *
 * The addresses are EIP-55's own examples and placeholders; none is anybody's wallet.
 */
import { type Address, isAddress } from "viem";
import { describe, expect, test } from "vitest";
import {
  type AccountId,
  NEW_ACCOUNT_ID,
  accountIdFromStored,
  accountIdLower,
  accountTag,
  isLegacyAccountId,
  legacyAccountIdOf,
  newAccountId,
  parseAccountId,
  requireAccountId,
  sameAccount,
} from "../../src/accounts/accountId";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";

/** An address with letters on both sides of the checksum, in its EIP-55 spelling. */
const CHECKSUMMED = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const LOWER = CHECKSUMMED.toLowerCase();
const UPPER = `0x${CHECKSUMMED.slice(2).toUpperCase()}`;
/** The same digits with the case of one letter flipped: no longer the checksum. */
const WRONG_CHECKSUM = "0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const NEW_ID = `acct_${"0123456789abcdef".repeat(2)}`;

describe("newAccountId", () => {
  test("is acct_ and 32 lower-case hex digits, and 1,000 of them are distinct", () => {
    const ids = Array.from({ length: 1000 }, () => newAccountId());
    for (const id of ids) expect(id).toMatch(NEW_ACCOUNT_ID);
    expect(new Set(ids).size).toBe(1000);
    expect(NEW_ACCOUNT_ID.source).toBe("^acct_[0-9a-f]{32}$");
  });

  test("is never an address, to viem or to a parser", () => {
    const id = newAccountId();
    expect(isAddress(id)).toBe(false);
    expect(isAddress(id, { strict: false })).toBe(false);
    expect(id).toHaveLength(37);
  });

  test("the compiler refuses one where an address is wanted", () => {
    // @ts-expect-error an account id is not an address
    const w: Address = newAccountId();
    expect(typeof w).toBe("string");
  });
});

describe("parseAccountId", () => {
  test("accepts a new id and the EIP-55 spelling of an address, each as it is", () => {
    expect(parseAccountId(NEW_ID)).toBe(NEW_ID);
    expect(parseAccountId(CHECKSUMMED)).toBe(CHECKSUMMED);
  });

  test("gives null for every other spelling and every other value", () => {
    for (const value of [
      LOWER,
      UPPER,
      WRONG_CHECKSUM,
      `acct_${"a".repeat(31)}`,
      `acct_${"a".repeat(33)}`,
      `ACCT_${"0123456789abcdef".repeat(2)}`,
      `acct_${"0123456789ABCDEF".repeat(2)}`,
      `0X${CHECKSUMMED.slice(2)}`,
      ` ${CHECKSUMMED}`,
      "",
      42,
      null,
      undefined,
      { accountId: NEW_ID },
    ])
      expect(parseAccountId(value), String(value)).toBeNull();
  });
});

describe("accountIdFromStored", () => {
  test("gives the EIP-55 spelling for an address in any letter case", () => {
    for (const value of [LOWER, UPPER, CHECKSUMMED])
      expect(accountIdFromStored(value), value).toBe(CHECKSUMMED);
  });

  test("takes a new id only as it is", () => {
    expect(accountIdFromStored(NEW_ID)).toBe(NEW_ID);
    expect(accountIdFromStored(NEW_ID.toUpperCase())).toBeNull();
    expect(accountIdFromStored(`acct_${"a".repeat(31)}`)).toBeNull();
  });

  test("gives null for a value that is neither", () => {
    for (const value of ["", "not-an-address", `0x${"a".repeat(39)}`, 7, null, undefined])
      expect(accountIdFromStored(value), String(value)).toBeNull();
  });
});

describe("requireAccountId", () => {
  test("answers the id, in EIP-55 for a legacy one", () => {
    expect(requireAccountId("tenantId", LOWER)).toBe(CHECKSUMMED);
    expect(requireAccountId("tenantId", NEW_ID)).toBe(NEW_ID);
  });

  test("throws a LegalBodyInputError that names the field", () => {
    expect(() => requireAccountId("tenantId", "x")).toThrow(LegalBodyInputError);
    expect(() => requireAccountId("tenantId", "x")).toThrow(
      new Error("tenantId must be an account id"),
    );
    expect(() => requireAccountId("owner", 5)).toThrow(new Error("owner must be an account id"));
  });
});

describe("the spellings and the comparisons", () => {
  test("accountIdLower lowers a legacy id and leaves a new one", () => {
    expect(accountIdLower(CHECKSUMMED as AccountId)).toBe(LOWER);
    expect(accountIdLower(NEW_ID as AccountId)).toBe(NEW_ID);
  });

  test("isLegacyAccountId tells the two shapes apart", () => {
    expect(isLegacyAccountId(CHECKSUMMED as AccountId)).toBe(true);
    expect(isLegacyAccountId(NEW_ID as AccountId)).toBe(false);
    expect(isLegacyAccountId(newAccountId())).toBe(false);
  });

  test("legacyAccountIdOf is the wallet's address in EIP-55", () => {
    expect(legacyAccountIdOf(LOWER as Address)).toBe(CHECKSUMMED);
    expect(legacyAccountIdOf(CHECKSUMMED)).toBe(CHECKSUMMED);
  });

  test("sameAccount compares two ids read from anywhere", () => {
    expect(sameAccount(LOWER, CHECKSUMMED)).toBe(true);
    expect(sameAccount(UPPER, LOWER)).toBe(true);
    expect(sameAccount(NEW_ID, NEW_ID)).toBe(true);
    expect(sameAccount(NEW_ID, NEW_ID.toUpperCase())).toBe(false);
    expect(sameAccount(CHECKSUMMED, NEW_ID)).toBe(false);
    expect(sameAccount("x", "x")).toBe(false);
    expect(sameAccount("", "")).toBe(false);
  });
});

describe("accountTag", () => {
  test("a new id keeps its first 13 characters: acct_ and 8 hex digits", () => {
    expect(accountTag(NEW_ID)).toBe("acct_01234567");
    expect(accountTag(NEW_ID)).toHaveLength(13);
    const fresh = newAccountId();
    expect(accountTag(fresh)).toBe(fresh.slice(0, 13));
  });

  test("anything else keeps its first 10, as before: an address in any spelling, a value of neither shape", () => {
    expect(accountTag(CHECKSUMMED)).toBe("0x5aAeb605");
    expect(accountTag(LOWER)).toBe("0x5aaeb605");
    // Shaped almost as a new id: not one, so 10.
    expect(accountTag(`acct_${"A".repeat(32)}`)).toBe("acct_AAAAA");
    expect(accountTag(`${NEW_ID}0`)).toBe("acct_01234");
    expect(accountTag("short")).toBe("short");
    expect(accountTag("")).toBe("");
  });
});
