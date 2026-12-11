/**
 * The name a company-name hit checked, sealed under the PII key (`src/screening/sealedName.ts`):
 * erased when the hit is cleared, kept when it is confirmed, and erased after 30 days while
 * nobody decided it. Sealed exactly as it was sent, bound to the account and the row's key, and
 * opened only for the row it was sealed for. Neither function ever throws.
 *
 * The keys are constant test keys, every account a placeholder and every name an invention.
 */
import { describe, expect, test } from "vitest";
import { type PiiKeyring, encryptText, parsePiiKey } from "../../src/formation/pii";
import {
  SEALED_NAME_MAX_CODE_POINTS,
  SEALED_NAME_MAX_DAYS,
  SEALED_NAME_MAX_MS,
  openCheckedName,
  sealCheckedName,
  sealedNameAad,
} from "../../src/screening/sealedName";
import { type Subject, subjectKey } from "../../src/screening/subjects";
import { TEST_PII_RING } from "../helpers/customerCompanyFixtures";

const RING = TEST_PII_RING;
const OTHER: PiiKeyring = {
  current: parsePiiKey(Buffer.alloc(32, 9).toString("base64"), "FORMATION_PII_KEY"),
};
const T = "0x00000000000000000000000000000000000000A1";
/** An invented name, with its odd spaces. */
const NAME = "  Quiet  Harbor Example DAO LLC ";
const subject: Subject = { kind: "company_name", name: NAME };
const row = { tenantId: T.toLowerCase(), kind: "company_name" as const, key: subjectKey(subject) };

const sealed = () => {
  const s = sealCheckedName(RING, T, subject);
  if (s === undefined) throw new Error("the name was not sealed");
  return s;
};

describe("the sealed name", () => {
  test("the limits are thirty days and three hundred characters", () => {
    expect(SEALED_NAME_MAX_DAYS).toBe(30);
    expect(SEALED_NAME_MAX_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(SEALED_NAME_MAX_CODE_POINTS).toBe(300);
  });

  test("a company name is sealed, and opens to the name exactly as it was sent", () => {
    const s = sealed();
    expect(openCheckedName(RING, row, s)).toBe(NAME);
    expect(s.keyId).toBe(RING.current.id);
    expect(s.iv.length).toBe(12);
    expect(s.ciphertext.includes(Buffer.from("Harbor"))).toBe(false);
  });

  test("two seals of one name share no IV", () => {
    expect(sealed().iv.equals(sealed().iv)).toBe(false);
  });

  test("moved to a row of another account, or of another name, it does not open", () => {
    const s = sealed();
    expect(
      openCheckedName(RING, { ...row, tenantId: "0x00000000000000000000000000000000000000a2" }, s),
    ).toBeUndefined();
    expect(
      openCheckedName(
        RING,
        { ...row, key: subjectKey({ kind: "company_name", name: "Another Example DAO LLC" }) },
        s,
      ),
    ).toBeUndefined();
    expect(openCheckedName(RING, { ...row, kind: "wallet" }, s)).toBeUndefined();
  });

  test("a name whose key is not the row's is not answered, though it opens", () => {
    // Sealed under this row's AAD by hand, with another name inside: the key check refuses it.
    const other = encryptText(RING, "Another Example DAO LLC", sealedNameAad(T, row.key));
    expect(openCheckedName(RING, row, other)).toBeUndefined();
    // The same name in another spacing is the row's key: it is answered as it was sealed.
    const spaced = encryptText(RING, "QUIET harbor example dao llc", sealedNameAad(T, row.key));
    expect(openCheckedName(RING, row, spaced)).toBe("QUIET harbor example dao llc");
  });

  test("a box without the key that sealed it does not open it, and never throws; the previous key opens it", () => {
    const s = sealed();
    expect(openCheckedName(OTHER, row, s)).toBeUndefined();
    expect(openCheckedName(undefined, row, s)).toBeUndefined();
    expect(openCheckedName({ current: OTHER.current, previous: RING.current }, row, s)).toBe(NAME);
  });

  test("a copy with one byte changed does not open", () => {
    const s = sealed();
    const ciphertext = Buffer.from(s.ciphertext);
    ciphertext[0] = (ciphertext[0] as number) ^ 0xff;
    expect(openCheckedName(RING, row, { ...s, ciphertext })).toBeUndefined();
    expect(openCheckedName(RING, row, { ...s, iv: Buffer.alloc(5) })).toBeUndefined();
  });

  test("nothing is sealed without a keyring, for a wallet, for a person, or for a name over 300 characters", () => {
    expect(sealCheckedName(undefined, T, subject)).toBeUndefined();
    expect(sealCheckedName(RING, T, { kind: "wallet", address: T })).toBeUndefined();
    expect(sealCheckedName(RING, T, { kind: "person", name: "Ada Example" })).toBeUndefined();
    const named = (length: number): Subject => ({ kind: "company_name", name: "é".repeat(length) });
    const atLimit = sealCheckedName(RING, T, named(300));
    expect(atLimit).toBeDefined();
    expect(
      openCheckedName(
        RING,
        { ...row, key: subjectKey(named(300)) },
        atLimit as NonNullable<typeof atLimit>,
      ),
    ).toBe("é".repeat(300));
    expect(sealCheckedName(RING, T, named(301))).toBeUndefined();
    // A name of four-byte characters at the limit fits the table's bound.
    const wide = sealCheckedName(RING, T, { kind: "company_name", name: "😀".repeat(300) });
    expect(wide?.ciphertext.length).toBe(1216);
    // An empty name has nothing to seal.
    expect(sealCheckedName(RING, T, { kind: "company_name", name: "" })).toBeUndefined();
  });

  test("a keyring that cannot seal answers undefined, never a throw", () => {
    const broken = { current: { id: "fpk1:0000000000000000", key: Buffer.alloc(3) } };
    expect(sealCheckedName(broken, T, subject)).toBeUndefined();
  });

  test("the AAD is the kind, the account in lower case and the key", () => {
    expect(sealedNameAad(T, "k")).toBe(
      "screening|company_name|0x00000000000000000000000000000000000000a1|k",
    );
  });
});
