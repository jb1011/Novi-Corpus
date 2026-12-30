/**
 * The words of the 2.0 Charter and the texts signed with it. The values below were taken from the
 * approved files, so a constant that differs from its file by one byte fails here. A changed word
 * is a new version under a new name: never change a value to make a test pass.
 */
import { createHash } from "node:crypto";
import { type Address, getAddress } from "viem";
import { describe, expect, test } from "vitest";
import { agreementCompanyName, agreementNotice } from "../../src/legalBody/agreement";
import { COMPANY_NAME, FILING_NUMBER, passesAsItStands } from "../../src/legalBody/companyFields";
import {
  LEGAL_BODY_CHARTER_2026_12_DRAFT_13,
  type RecordCharterFields,
} from "../../src/legalBody/texts/recordCharter";
import {
  CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_4,
  DECLARATION_OF_AUTHORITY_2026_12_DRAFT_5,
  GRANT_APPROVAL_STATEMENT_2026_12_DRAFT_2,
  GRANT_PAUSE_STATEMENT_2026_12_DRAFT_2,
  GRANT_RESUME_STATEMENT_2026_12_DRAFT_1,
} from "../../src/legalBody/texts/recordStatements";
import type { StatementFields } from "../../src/legalBody/texts/statementOfAuthority";
import { partsOfText } from "../../src/record/publisher";

const CHARTER = LEGAL_BODY_CHARTER_2026_12_DRAFT_13;
const DECLARATION = DECLARATION_OF_AUTHORITY_2026_12_DRAFT_5;

const utf8 = (text: string) => new TextEncoder().encode(text);
const sha256 = (text: string) => createHash("sha256").update(utf8(text)).digest("hex");
const placeholdersOf = (template: string) =>
  [...new Set([...template.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]))].sort();

/** The long dash, U+2014, written as its code so this file holds none. */
const EM_DASH = String.fromCharCode(0x2014);

/** Invented company values, and an address of its own for each place, so no two can be swapped. */
const place = (digit: string) => getAddress(`0x${digit.repeat(40)}`);
const FIELDS: RecordCharterFields = {
  companyName: "Example Holdings DAO LLC",
  filingNumber: "TEST-0001",
  jurisdiction: "WY",
  guardian: place("1"),
  amendmentDelaySeconds: 172_800,
  chainId: 31_337,
  factory: place("2"),
  identityRegistry: place("3"),
  treasuryRecord: place("4"),
  companyRecord: place("5"),
  receiverCreator: place("6"),
};

const SENTENCES: [name: string, words: string, bytes: number, hash: string][] = [
  [
    "adoption, draft 4",
    CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_4,
    1_043,
    "4b9f04a68a01711ed16a18a97014bb3cd72744c4d837d720184052b233a225f2",
  ],
  [
    "grant approval, draft 2",
    GRANT_APPROVAL_STATEMENT_2026_12_DRAFT_2,
    926,
    "a69c44f259e0891c0a30f8e96516f7d8d4d2b9f7a74e47639e967bb7006d60de",
  ],
  [
    "grant pause, draft 2",
    GRANT_PAUSE_STATEMENT_2026_12_DRAFT_2,
    979,
    "0db01fac8d0ad082616788376c71549be0e6eb17abfa3d2d95cc85c9a7d4c82c",
  ],
  [
    "grant resume, draft 1",
    GRANT_RESUME_STATEMENT_2026_12_DRAFT_1,
    1_145,
    "b4b51100952ada133132f4fb0b7f01bca8eedee9696135ebb74a861ae45fbc6f",
  ],
];

const ALL: [name: string, text: string, bytes: number, hash: string][] = [
  [
    "Charter, draft 13",
    CHARTER.template,
    83_424,
    "11a9a12dc77e549595ba91666d21942089f838a69f60adbed3b57ad2e5aa6145",
  ],
  [
    "declaration, draft 5",
    DECLARATION.template,
    2_544,
    "30f93c16096ba40b9b8986f67abb7a364b47afe914c902c1a93a6cc32e5f4da1",
  ],
  ...SENTENCES,
];

describe("the approved words, byte for byte", () => {
  test.each(ALL)("%s", (_name, text, bytes, hash) => {
    expect(utf8(text)).toHaveLength(bytes);
    expect(sha256(text)).toBe(hash);
    expect(text).not.toContain(EM_DASH);
  });

  test("the Charter ends with one line feed, and no other text ends with one", () => {
    expect(CHARTER.template.endsWith("No entry is part of this text.\n")).toBe(true);
    for (const [name, text] of ALL.slice(1)) expect(text, name).toMatch(/^[\x20-\x7e]+\.$/);
  });
});

describe("the Charter, draft 13", () => {
  test("is a draft under the id of every earlier agreement: the id goes into the signed manifest", () => {
    expect(CHARTER.id).toBe("legal-body-operating-agreement");
    expect(CHARTER.version).toBe("2026-12-draft-13");
    expect(CHARTER.status).toBe("draft");
  });

  test("its placeholders are the eight of its fields, and no brace stands outside one", () => {
    expect(placeholdersOf(CHARTER.template)).toEqual([
      "companyName",
      "companyRecord",
      "factory",
      "filingNumber",
      "guardian",
      "identityRegistry",
      "receiverCreator",
      "treasuryRecord",
    ]);
    expect(CHARTER.template.replace(/\{[A-Za-z]+\}/g, "")).not.toMatch(/[{}]/);
  });

  test("each contract is named in its own place, once", () => {
    const text = CHARTER.render(FIELDS);
    for (const words of [
      `with filing number "${FIELDS.filingNumber}".`,
      `At adoption it is ${FIELDS.guardian}.`,
      `created by the factory contract at ${FIELDS.factory} (the "Factory")`,
      `an entry in the identity registry at ${FIELDS.identityRegistry}, under a number`,
      `the contract at ${FIELDS.treasuryRecord} (the "Treasury Record")`,
      `(the "Company Record"), which at adoption is at ${FIELDS.companyRecord};`,
      `the creator contract at ${FIELDS.receiverCreator} tells it to anyone`,
    ])
      expect(text.split(words), words).toHaveLength(2);
    expect(text).not.toMatch(/[{}]/);
  });

  test("is refused, never rendered, without one of the contracts of the public record", () => {
    for (const name of ["treasuryRecord", "companyRecord", "receiverCreator"] as const) {
      const { [name]: _drop, ...missing } = FIELDS;
      expect(() => CHARTER.render(missing as RecordCharterFields), name).toThrow(
        `placeholder {${name}} has no string field`,
      );
    }
  });

  test("the company's name and the notice are read from it as from the earlier agreements", () => {
    const text = CHARTER.render(FIELDS);
    expect(agreementCompanyName(text)).toBe("Example Holdings DAO LLC");
    expect(agreementNotice(text)).toBe(
      "Notice: this document is a fixed form. It is not a substitute for the advice of an attorney. Novi Corpus is not a law firm and does not give legal advice (section 12).",
    );
  });

  test("filled in with the longest name and number the field rules take, it is 11 parts on chain", () => {
    const companyName = `${"W".repeat(COMPANY_NAME.max - " DAO LLC".length)} DAO LLC`;
    const filingNumber = "9".repeat(FILING_NUMBER.max);
    expect(passesAsItStands(companyName, COMPANY_NAME)).toBe(true);
    expect(passesAsItStands(`W${companyName}`, COMPANY_NAME)).toBe(false);
    expect(passesAsItStands(filingNumber, FILING_NUMBER)).toBe(true);
    expect(passesAsItStands(`9${filingNumber}`, FILING_NUMBER)).toBe(false);
    const text = CHARTER.render({ ...FIELDS, companyName, filingNumber });
    expect(agreementCompanyName(text)).toBe(companyName);
    expect(utf8(text).length).toBeLessThanOrEqual(90_112);
    expect(partsOfText(utf8(text))).toHaveLength(11);
  });
});

describe("the declaration of authority, draft 5", () => {
  const GUARDIAN: Address = place("1");
  const DECLARED: StatementFields = {
    declarantName: "Ada Example",
    declarantTitle: "Manager",
    companyName: "Example Holdings DAO LLC",
    jurisdiction: "WY",
    filingNumber: "TEST-0001",
    guardian: GUARDIAN,
  };

  test("is a draft under the id of every earlier declaration", () => {
    expect(DECLARATION.id).toBe("statement-of-authority");
    expect(DECLARATION.version).toBe("2026-12-draft-5");
    expect(DECLARATION.status).toBe("draft");
  });

  test("its placeholders are the fields a declaration has, each in its place", () => {
    expect(placeholdersOf(DECLARATION.template)).toEqual([
      "companyName",
      "declarantName",
      "declarantTitle",
      "filingNumber",
      "guardian",
    ]);
    const text = DECLARATION.render(DECLARED);
    expect(
      text.startsWith(
        'I, "Ada Example", "Manager" of "Example Holdings DAO LLC" (the "Company"), a Wyoming limited liability company with filing number "TEST-0001", declare to NoviCorpus, Inc.',
      ),
    ).toBe(true);
    expect(text.split(`(2) I personally control the wallet ${GUARDIAN}, and`)).toHaveLength(2);
    expect(text).not.toMatch(/[{}]/);
  });
});

test.each(SENTENCES)(
  "the words of %s have no field and fit the 2,048 bytes a contract takes",
  (_name, words) => {
    expect(words).not.toMatch(/[{}]/);
    expect(utf8(words).length).toBeLessThanOrEqual(2_048);
  },
);
