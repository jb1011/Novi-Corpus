import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";
import { assertDraftsServable } from "../../src/legalBody/draftTextRefusal";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import {
  CHARTER_ADOPTION_RULE_2026_11_DRAFT_1,
  CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
  CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2,
} from "../../src/legalBody/texts/adoptionStatement";
import {
  LEGAL_BODY_CHARTER_2026_11_DRAFT_5,
  LEGAL_BODY_CHARTER_2026_11_DRAFT_6,
  LEGAL_BODY_CHARTER_2026_12_DRAFT_8,
} from "../../src/legalBody/texts/legalBodyCharter";
import {
  LEGAL_BODY_OPERATING_AGREEMENT,
  LEGAL_BODY_OPERATING_AGREEMENT_VERSIONS,
} from "../../src/legalBody/texts/operatingAgreement";
import {
  AGREEMENT_TEXTS,
  type AgreementText,
  CHARTER_LEGAL_TEXTS,
  CHARTER_LEGAL_TEXTS_2026_12,
  type LegalTextSet,
  PRODUCTION_NEEDS,
  PRODUCTION_NEEDS_BUILT,
  type ProductionNeed,
  SELECTABLE_AGREEMENT_VERSIONS,
  adoptionRuleOfVersion,
  adoptionStatementOfVersion,
  agreementTextOfVersion,
  assertAdoptionWordsServed,
  assertContractFactsProvable,
  assertProductionNeedsBuilt,
  assertSetUsable,
  assertStartVersionAllowed,
  declarationAccepted,
  legalTextsOf,
  octoberLegalTexts,
} from "../../src/legalBody/texts/sets";
import {
  DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4,
  STATEMENT_OF_AUTHORITY,
} from "../../src/legalBody/texts/statementOfAuthority";

const SRC = join(import.meta.dirname, "..", "..", "src");

/** Every `.ts` file under `dir`, relative to `src`. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return name.endsWith(".ts") ? [relative(SRC, path).split("\\").join("/")] : [];
  });
}

test("every version of the agreement is tagged, in the list's own order", () => {
  expect(AGREEMENT_TEXTS.map((t) => t.text)).toEqual([...LEGAL_BODY_OPERATING_AGREEMENT_VERSIONS]);
  expect(
    AGREEMENT_TEXTS.map((t) => [
      t.text.version,
      t.kind,
      t.kind === "charter" ? t.scheduleAWording : undefined,
      t.kind === "charter" ? t.adoptionStatement : undefined,
    ]),
  ).toEqual([
    ["2026-10-draft-1", "plain", undefined, undefined],
    ["2026-11-draft-1", "charter", null, null],
    ["2026-11-draft-2", "charter", null, null],
    ["2026-11-draft-4", "charter", null, null],
    ["2026-11-draft-5", "charter", "2026-11-draft-4", CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1],
    ["2026-11-draft-6", "charter", "2026-11-draft-4", CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1],
    ["2026-12-draft-8", "charter", "2026-11-draft-4", CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2],
  ]);
  expect(agreementTextOfVersion("2026-11-draft-5")?.text).toBe(LEGAL_BODY_CHARTER_2026_11_DRAFT_5);
  expect(agreementTextOfVersion("2026-11-draft-6")?.text).toBe(LEGAL_BODY_CHARTER_2026_11_DRAFT_6);
  expect(agreementTextOfVersion("2026-12-draft-8")?.text).toBe(LEGAL_BODY_CHARTER_2026_12_DRAFT_8);
  expect(agreementTextOfVersion("2099-01-draft-1")).toBeUndefined();
});

test("the served pair is the October one, and the Charter is paired with declaration draft 3 by name", () => {
  const served = octoberLegalTexts();
  expect(served.agreement).toEqual({ kind: "plain", text: LEGAL_BODY_OPERATING_AGREEMENT });
  expect(served.declaration).toBe(STATEMENT_OF_AUTHORITY);
  expect(CHARTER_LEGAL_TEXTS.agreement.text.version).toBe("2026-11-draft-6");
  expect(CHARTER_LEGAL_TEXTS.declaration.version).toBe("2026-11-draft-3");
  expect(() => assertSetUsable(served)).not.toThrow();
  expect(() => assertSetUsable(CHARTER_LEGAL_TEXTS)).not.toThrow();
});

test("no order is placed on a Charter version that has no Schedule A wording", () => {
  const retired: [AgreementText, string][] = [
    [AGREEMENT_TEXTS[2] as AgreementText, "2026-11-draft-2"],
    [AGREEMENT_TEXTS[3] as AgreementText, "2026-11-draft-4"],
  ];
  for (const [agreement, version] of retired)
    expect(() =>
      assertSetUsable({
        agreement,
        declaration: STATEMENT_OF_AUTHORITY,
        contractFacts: null,
        productionNeeds: [],
        onlyStartVersion: null,
      }),
    ).toThrow(
      new Error(
        `legal texts: version "${version}" of the agreement has no Schedule A wording this deployment writes`,
      ),
    );
});

test("a version's words of adoption are read by its name", () => {
  for (const version of ["2026-11-draft-5", "2026-11-draft-6"])
    expect(adoptionStatementOfVersion(version), version).toBe(
      CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
    );
  expect(adoptionStatementOfVersion("2026-12-draft-8")).toBe(
    CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2,
  );
  for (const version of [
    "2026-10-draft-1",
    "2026-11-draft-1",
    "2026-11-draft-2",
    "2026-11-draft-4",
    "2099-01-draft-1",
  ])
    expect(adoptionStatementOfVersion(version), version).toBeNull();
});

test("a version's rule of adoption is read by its name", () => {
  for (const version of ["2026-11-draft-5", "2026-11-draft-6", "2026-12-draft-8"])
    expect(adoptionRuleOfVersion(version), version).toBe(CHARTER_ADOPTION_RULE_2026_11_DRAFT_1);
  for (const version of [
    "2026-10-draft-1",
    "2026-11-draft-1",
    "2026-11-draft-2",
    "2026-11-draft-4",
    "2099-01-draft-1",
  ])
    expect(adoptionRuleOfVersion(version), version).toBeNull();
});

test("the rule of adoption, whole", () => {
  expect(CHARTER_ADOPTION_RULE_2026_11_DRAFT_1).toBe(
    "The Legal Body Charter is adopted by a Guardian who signs that they are the only member of the company. A company with several members, or whose only member is not its Guardian, cannot adopt it yet.",
  );
  expect(CHARTER_ADOPTION_RULE_2026_11_DRAFT_1).toHaveLength(198);
  expect(CHARTER_ADOPTION_RULE_2026_11_DRAFT_1).toMatch(/^[\x20-\x7e]+$/);
});

test("no order is placed on a Charter version that has no words of adoption", () => {
  const charter = CHARTER_LEGAL_TEXTS.agreement;
  if (charter.kind !== "charter") throw new Error("the Charter pair holds a Charter");
  expect(() =>
    assertSetUsable({ ...CHARTER_LEGAL_TEXTS, agreement: { ...charter, adoptionStatement: null } }),
  ).toThrow(
    new Error('legal texts: version "2026-11-draft-6" of the agreement has no words of adoption'),
  );
});

test("the Charter of the later contract is paired with declaration draft 4 by name, and states that contract's facts", () => {
  const set = CHARTER_LEGAL_TEXTS_2026_12;
  expect(set.agreement).toEqual({
    kind: "charter",
    text: LEGAL_BODY_CHARTER_2026_12_DRAFT_8,
    scheduleAWording: "2026-11-draft-4",
    adoptionStatement: CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2,
  });
  expect(set.declaration).toBe(DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4);
  expect(set.contractFacts).toBe("guardian_signed_changes_adoption_on_chain");
  expect(set.productionNeeds).toEqual([...PRODUCTION_NEEDS]);
  expect(() => assertSetUsable(set)).not.toThrow();
  expect(() => assertAdoptionWordsServed(set, FACTORY)).not.toThrow();
  // The earlier pair keeps its own texts and facts.
  expect(CHARTER_LEGAL_TEXTS.agreement.text).toBe(LEGAL_BODY_CHARTER_2026_11_DRAFT_6);
  expect(CHARTER_LEGAL_TEXTS.contractFacts).toBe(
    "guardian_signed_upgrades_cancellable_dissolution",
  );
});

test("with what this build has built, a production deployment refuses the Charter of the later contract too, and names the presence check", () => {
  expect(() =>
    assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS_2026_12, "production", PRODUCTION_NEEDS_BUILT),
  ).toThrow(
    new Error(
      "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-12-draft-8 cannot be served on a production deployment yet. Not built: the presence check before a grant is served for signature",
    ),
  );
  expect(() =>
    assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS_2026_12, "sandbox", PRODUCTION_NEEDS_BUILT),
  ).not.toThrow();
});

test("the Charter of the later contract is served for a start on version 1 only; a pair that names no start version is not refused by this check", () => {
  expect(CHARTER_LEGAL_TEXTS_2026_12.onlyStartVersion).toBe(1);
  expect(CHARTER_LEGAL_TEXTS.onlyStartVersion).toBeNull();
  expect(octoberLegalTexts().onlyStartVersion).toBeNull();
  // LEGAL_BODY_START_VERSION unset is 1: the pair starts.
  expect(() => assertStartVersionAllowed(CHARTER_LEGAL_TEXTS_2026_12, 1)).not.toThrow();
  expect(() => assertStartVersionAllowed(CHARTER_LEGAL_TEXTS_2026_12, 2)).toThrow(
    new Error(
      "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-12-draft-8 cannot be served with LEGAL_BODY_START_VERSION 2: this text describes a legal body created and started on version 1 of its code, and no other start",
    ),
  );
  expect(() => assertStartVersionAllowed(octoberLegalTexts(), 2)).not.toThrow();
});

test("a deployment that names no version serves the October pair", () => {
  expect(legalTextsOf(undefined)).toEqual(octoberLegalTexts());
  expect(legalTextsOf("2026-10-draft-1")).toEqual(octoberLegalTexts());
  expect(legalTextsOf("2026-11-draft-6")).toBe(CHARTER_LEGAL_TEXTS);
  expect(legalTextsOf("2026-12-draft-8")).toBe(CHARTER_LEGAL_TEXTS_2026_12);
});

test("each selectable pair is found by its agreement's version, and can take an order", () => {
  expect(SELECTABLE_AGREEMENT_VERSIONS).toEqual([
    "2026-10-draft-1",
    "2026-11-draft-6",
    "2026-12-draft-8",
  ]);
  for (const version of SELECTABLE_AGREEMENT_VERSIONS) {
    const set = legalTextsOf(version);
    expect(set.agreement.text.version, version).toBe(version);
    expect(() => assertSetUsable(set), version).not.toThrow();
  }
});

test.each([
  [""],
  ["2026-11-draft-4"],
  ["2026-11-draft-2"],
  // The Charter written for legal bodies that are fixed copies: defined, and paired with nothing.
  ["2026-11-draft-5"],
  ["2026-11-DRAFT-6"],
  [" 2026-11-draft-6"],
  ["latest"],
])("a name that is not a selectable version refuses the start: %s", (name) => {
  expect(() => legalTextsOf(name)).toThrow(
    new Error(
      "Invalid config: LEGAL_BODY_AGREEMENT_VERSION must be one of: 2026-10-draft-1, 2026-11-draft-6, 2026-12-draft-8",
    ),
  );
});

test("what each pair needs", () => {
  const october = octoberLegalTexts();
  expect(october.contractFacts).toBeNull();
  expect(october.productionNeeds).toEqual([]);
  expect(CHARTER_LEGAL_TEXTS.contractFacts).toBe(
    "guardian_signed_upgrades_cancellable_dissolution",
  );
  expect(CHARTER_LEGAL_TEXTS.productionNeeds).toEqual([
    "presence_check_at_grant",
    "email_notice_at_grant",
    "guardian_notice_before_adoption",
    "guardian_residence_scope",
    "narrowing_and_revocation",
    "act_form_published",
  ]);
  expect(CHARTER_LEGAL_TEXTS.productionNeeds).toEqual([...PRODUCTION_NEEDS]);
  // Every need is built but the presence check before a grant is served for signature. In the
  // list's order.
  expect([...PRODUCTION_NEEDS_BUILT]).toEqual([
    "email_notice_at_grant",
    "guardian_notice_before_adoption",
    "guardian_residence_scope",
    "narrowing_and_revocation",
    "act_form_published",
  ]);
  expect(PRODUCTION_NEEDS.filter((need) => !PRODUCTION_NEEDS_BUILT.has(need))).toEqual([
    "presence_check_at_grant",
  ]);
});

test("a production deployment serves the Charter only once every need is built", () => {
  expect(() => assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS, "production", new Set())).toThrow(
    new Error(
      "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 cannot be served on a production deployment yet. Not built: the presence check before a grant is served for signature; the notice by email before a grant is served for signature; the Guardian's notice shown before the adoption; the check of where the Guardian lives; the Guardian's narrowing and revocation of a grant; the published form of an agent's signed act",
    ),
  );
  const allButResidence = new Set<ProductionNeed>([
    "presence_check_at_grant",
    "email_notice_at_grant",
    "guardian_notice_before_adoption",
    "narrowing_and_revocation",
    "act_form_published",
  ]);
  expect(() =>
    assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS, "production", allButResidence),
  ).toThrow(
    new Error(
      "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 cannot be served on a production deployment yet. Not built: the check of where the Guardian lives",
    ),
  );
  const all = new Set<ProductionNeed>(PRODUCTION_NEEDS);
  expect(() => assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS, "production", all)).not.toThrow();
  expect(() => assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS, "sandbox", new Set())).not.toThrow();
  expect(() =>
    assertProductionNeedsBuilt(octoberLegalTexts(), "production", new Set()),
  ).not.toThrow();
});

test("with what this build has built, a production deployment still refuses the Charter, and names what is not built", () => {
  expect(() =>
    assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS, "production", PRODUCTION_NEEDS_BUILT),
  ).toThrow(
    new Error(
      "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 cannot be served on a production deployment yet. Not built: the presence check before a grant is served for signature",
    ),
  );
  // The presence check is the one need left: once it is built, the Charter passes this check.
  expect(() =>
    assertProductionNeedsBuilt(
      CHARTER_LEGAL_TEXTS,
      "production",
      new Set<ProductionNeed>([...PRODUCTION_NEEDS_BUILT, "presence_check_at_grant"]),
    ),
  ).not.toThrow();
  // A sandbox serves it, and a production deployment the October pair, as before.
  expect(() =>
    assertProductionNeedsBuilt(CHARTER_LEGAL_TEXTS, "sandbox", PRODUCTION_NEEDS_BUILT),
  ).not.toThrow();
  expect(() =>
    assertProductionNeedsBuilt(octoberLegalTexts(), "production", PRODUCTION_NEEDS_BUILT),
  ).not.toThrow();
});

test("a pair that states contract facts is served only where a legal-body factory is named", () => {
  expect(() => assertContractFactsProvable(CHARTER_LEGAL_TEXTS, undefined)).toThrow(
    new Error(
      "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 needs LEGAL_BODY_FACTORY_ADDRESS: what this version says of the legal body's contract is proved against that factory at start",
    ),
  );
  expect(() =>
    assertContractFactsProvable(CHARTER_LEGAL_TEXTS, "0x3333333333333333333333333333333333333333"),
  ).not.toThrow();
  expect(() => assertContractFactsProvable(octoberLegalTexts(), undefined)).not.toThrow();
});

// ── the words of adoption a legal-body factory takes: 1 to 2,048 bytes in UTF-8, and at most the 2,000 characters an adoption's row holds ──

const FACTORY = "0x3333333333333333333333333333333333333333";

/** The start's refusal of a pair whose words of adoption the factory would not take. */
const wordsRefused = (version: string, what: string) =>
  new Error(
    `boot: LEGAL_BODY_AGREEMENT_VERSION ${version} cannot be served with LEGAL_BODY_FACTORY_ADDRESS: this factory takes an adoption only with its words, and this text ${what}`,
  );

/** The Charter pair, with other words of adoption. */
function charterWith(adoptionStatement: string | null): LegalTextSet {
  const charter = CHARTER_LEGAL_TEXTS.agreement;
  if (charter.kind !== "charter") throw new Error("the Charter pair holds a Charter");
  return { ...CHARTER_LEGAL_TEXTS, agreement: { ...charter, adoptionStatement } };
}

/** A two-byte character in UTF-8, written as its code. */
const E_ACUTE = String.fromCharCode(0xe9);
/** A four-byte character in UTF-8, one code point and two units of UTF-16, written as its code. */
const GRINNING = String.fromCodePoint(0x1f600);

test("with a legal-body factory, a pair whose agreement has no words of adoption is refused at start: the October pair", () => {
  expect(() => assertAdoptionWordsServed(octoberLegalTexts(), FACTORY)).toThrow(
    wordsRefused("2026-10-draft-1", "has none"),
  );
  // A Charter with no words, or with words that are empty, has none either.
  for (const words of [null, ""])
    expect(() => assertAdoptionWordsServed(charterWith(words), FACTORY)).toThrow(
      wordsRefused("2026-11-draft-6", "has none"),
    );
});

test("with no legal-body factory, the words of adoption are not asked for", () => {
  expect(() => assertAdoptionWordsServed(octoberLegalTexts(), undefined)).not.toThrow();
  expect(() => assertAdoptionWordsServed(charterWith(null), undefined)).not.toThrow();
  expect(() => assertAdoptionWordsServed(charterWith("a".repeat(2049)), undefined)).not.toThrow();
});

test("with a legal-body factory, a pair with words of adoption of 1 to 2,048 bytes and at most 2,000 characters is served: the Charter pair", () => {
  expect(() => assertAdoptionWordsServed(CHARTER_LEGAL_TEXTS, FACTORY)).not.toThrow();
  // 1,024 characters in 2,048 bytes; 2,000 characters in 2,000 bytes and in 2,048 bytes.
  for (const words of [
    "a",
    E_ACUTE.repeat(1024),
    "a".repeat(2000),
    `${E_ACUTE.repeat(48)}${"a".repeat(1952)}`,
  ])
    expect(() => assertAdoptionWordsServed(charterWith(words), FACTORY)).not.toThrow();
});

test("words of adoption over 2,000 characters are refused at start, even within 2,048 bytes: an adoption's row holds at most 2,000, counted one for each code point", () => {
  const cases: [words: string, characters: string][] = [
    ["a".repeat(2001), "2,001"],
    ["a".repeat(2048), "2,048"],
    // 2,001 characters in 2,048 bytes, 47 of them of two bytes.
    [`${E_ACUTE.repeat(47)}${"a".repeat(1954)}`, "2,001"],
    // 2,001 code points in 2,046 bytes, 15 of them of four bytes.
    [`${GRINNING.repeat(15)}${"a".repeat(1986)}`, "2,001"],
  ];
  for (const [words, characters] of cases) {
    expect(new TextEncoder().encode(words).length).toBeLessThanOrEqual(2048);
    expect(() => assertAdoptionWordsServed(charterWith(words), FACTORY)).toThrow(
      wordsRefused(
        "2026-11-draft-6",
        `is one whose words are ${characters} characters, over the 2,000 an adoption's row holds`,
      ),
    );
  }
  // 16 characters of four bytes: 2,016 units of UTF-16, but 2,000 code points, in 2,048 bytes.
  expect(() =>
    assertAdoptionWordsServed(charterWith(`${GRINNING.repeat(16)}${"a".repeat(1984)}`), FACTORY),
  ).not.toThrow();
});

test("words of adoption over 2,048 bytes in UTF-8 are refused, counted in bytes and not in characters", () => {
  expect(() => assertAdoptionWordsServed(charterWith("a".repeat(2049)), FACTORY)).toThrow(
    wordsRefused("2026-11-draft-6", "is one whose words are 2,049 bytes, over the factory's 2,048"),
  );
  // 1,025 characters of two bytes each: under 2,048 characters, over 2,048 bytes.
  expect(() => assertAdoptionWordsServed(charterWith(E_ACUTE.repeat(1025)), FACTORY)).toThrow(
    wordsRefused("2026-11-draft-6", "is one whose words are 2,050 bytes, over the factory's 2,048"),
  );
});

test("every version tagged with words of adoption has words of 1 to 2,048 bytes in UTF-8", () => {
  const withWords = AGREEMENT_TEXTS.flatMap((t) =>
    t.kind === "charter" && t.adoptionStatement !== null
      ? [[t.text.version, t.adoptionStatement] as const]
      : [],
  );
  expect(withWords.length).toBeGreaterThan(0);
  for (const [version, words] of withWords) {
    const bytes = Buffer.byteLength(words, "utf8");
    expect(bytes, version).toBeGreaterThanOrEqual(1);
    expect(bytes, version).toBeLessThanOrEqual(2048);
  }
});

test("the pair is chosen once, at start, by the setting", () => {
  const files = sourcesUnder(SRC);
  const naming = (name: string) =>
    files.filter((f) => new RegExp(`\\b${name}\\b`).test(readFileSync(join(SRC, f), "utf8")));
  expect(naming("CHARTER_LEGAL_TEXTS")).toEqual(["legalBody/texts/sets.ts"]);
  expect(naming("CHARTER_LEGAL_TEXTS_2026_12")).toEqual(["legalBody/texts/sets.ts"]);
  // The API at its start, and the operator's identity commands, a process of their own that starts
  // from the same setting: `identity:record` asks for the declaration of where the Guardian lives
  // exactly where the API's identity check does.
  expect(naming("legalTextsOf").sort()).toEqual([
    "api/main.ts",
    "cli/identityResidence.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("octoberLegalTexts")).toEqual(["legalBody/texts/sets.ts"]);
  expect(naming("assertLegalBodyContractFacts").sort()).toEqual([
    "adapters/arc/bootVerify.ts",
    "api/main.ts",
  ]);
  expect(naming("assertProductionNeedsBuilt").sort()).toEqual([
    "api/main.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("assertContractFactsProvable").sort()).toEqual([
    "api/main.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("assertAdoptionWordsServed").sort()).toEqual([
    "api/main.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("legalBodyAgreementVersion").sort()).toEqual([
    "api/main.ts",
    "cli/identityResidence.ts",
    "config/env.ts",
  ]);
  expect(naming("LEGAL_BODY_OPERATING_AGREEMENT").sort()).toEqual([
    "legalBody/texts/operatingAgreement.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("STATEMENT_OF_AUTHORITY").sort()).toEqual([
    "legalBody/texts/sets.ts",
    "legalBody/texts/statementOfAuthority.ts",
  ]);
  // Draft 5 and declaration draft 2 are versions of their lists, and no pair names them.
  expect(naming("LEGAL_BODY_CHARTER_2026_11_DRAFT_5").sort()).toEqual([
    "legalBody/texts/legalBodyCharter.ts",
    "legalBody/texts/operatingAgreement.ts",
  ]);
  expect(naming("LEGAL_BODY_CHARTER_2026_11_DRAFT_6").sort()).toEqual([
    "legalBody/texts/legalBodyCharter.ts",
    "legalBody/texts/operatingAgreement.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("LEGAL_BODY_CHARTER_2026_12_DRAFT_8").sort()).toEqual([
    "legalBody/texts/legalBodyCharter.ts",
    "legalBody/texts/operatingAgreement.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("DECLARATION_OF_AUTHORITY_2026_11_DRAFT_2")).toEqual([
    "legalBody/texts/statementOfAuthority.ts",
  ]);
  expect(naming("DECLARATION_OF_AUTHORITY_2026_11_DRAFT_3").sort()).toEqual([
    "legalBody/texts/sets.ts",
    "legalBody/texts/statementOfAuthority.ts",
  ]);
  expect(naming("DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4").sort()).toEqual([
    "legalBody/texts/sets.ts",
    "legalBody/texts/statementOfAuthority.ts",
  ]);
  expect(naming("CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2").sort()).toEqual([
    "legalBody/texts/adoptionStatement.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1").sort()).toEqual([
    "legalBody/texts/adoptionStatement.ts",
    "legalBody/texts/sets.ts",
  ]);
  expect(naming("CHARTER_ADOPTION_RULE_2026_11_DRAFT_1").sort()).toEqual([
    "legalBody/texts/adoptionStatement.ts",
    "legalBody/texts/sets.ts",
  ]);
  // The rule a pair holds a declaration's wording to is written in one file, read by the order
  // door and by the company views, and handed to the views by the composition root: a root that
  // does not name it serves `wordingAccepted: null` on every view.
  expect(naming("declarationAccepted").sort()).toEqual([
    "api/app.ts",
    "api/main.ts",
    "api/views.ts",
    "legalBody/orders.ts",
    "legalBody/texts/sets.ts",
  ]);
});

test("the start checks what the pair's steps before a grant is served for signature need, right after the pair's needs", () => {
  // Called once, by the composition root, on the pair it serves, the deployment's environment and
  // the wired config; defined in its own module. Right after the needs check, so a production
  // deployment on a pair not yet servable is refused with the needs it has not built first.
  const calling = sourcesUnder(SRC).filter((f) =>
    /\bassertGrantSafetyWiring\(/.test(readFileSync(join(SRC, f), "utf8")),
  );
  expect(calling.sort()).toEqual(["api/main.ts", "legalBody/grantSafety.ts"]);
  const main = readFileSync(join(SRC, "api/main.ts"), "utf8");
  expect(main.match(/\bassertGrantSafetyWiring\(/g)).toHaveLength(1);
  expect(main).toMatch(
    /\n {2}assertProductionNeedsBuilt\(legalTexts, legalBodyEnvironment\(cfg\), PRODUCTION_NEEDS_BUILT\);\n {2}assertGrantSafetyWiring\(legalTexts, legalBodyEnvironment\(cfg\), cfg\);\n/,
  );
});

test("the start checks the pair's words of adoption right after its contract facts, against the factory it names", () => {
  // Before the database is opened: a pair the factory would take no adoption on never starts.
  const main = readFileSync(join(SRC, "api/main.ts"), "utf8");
  expect(main.match(/\bassertAdoptionWordsServed\(/g)).toHaveLength(1);
  expect(main).toMatch(
    /\n {2}assertContractFactsProvable\(legalTexts, cfg\.legalBodyFactory\);\n {2}assertAdoptionWordsServed\(legalTexts, cfg\.legalBodyFactory\);\n/,
  );
});

test("the start checks the pair's start version right after the pair is usable, before its needs, on the one start version the legal-body chain is offered", () => {
  // Before the database is opened: a pair that describes a start on one version of the code never
  // starts on another.
  const calling = sourcesUnder(SRC).filter((f) =>
    /\bassertStartVersionAllowed\b/.test(readFileSync(join(SRC, f), "utf8")),
  );
  expect(calling.sort()).toEqual(["api/main.ts", "legalBody/texts/sets.ts"]);
  const main = readFileSync(join(SRC, "api/main.ts"), "utf8");
  expect(main.match(/\bassertStartVersionAllowed\(/g)).toHaveLength(1);
  // The setting (LEGAL_BODY_START_VERSION, or its default) is read once in the file, so the check
  // and the chain cannot be given two readings of it.
  expect(main.match(/\blegalBodyFlow\??\.startVersion\b/g)).toHaveLength(1);
  expect(main.match(/\bLEGAL_BODY_FLOW_DEFAULTS\.startVersion\b/g)).toHaveLength(1);
  const lines = main.split("\n");
  const lineOf = (call: string) =>
    lines.findIndex((line) => new RegExp(`^ {2}${call}\\(`).test(line));
  const usable = lineOf("assertSetUsable");
  const startVersion = lineOf("assertStartVersionAllowed");
  const needs = lineOf("assertProductionNeedsBuilt");
  expect(usable).toBeGreaterThanOrEqual(0);
  expect(startVersion).toBe(usable + 1);
  expect(needs).toBeGreaterThan(startVersion);
  // Nothing but the call itself stands between it and the needs check, and it reads the one
  // constant the setting is read into.
  expect(lines.slice(startVersion, needs).join("\n")).toMatch(
    /^ {2}assertStartVersionAllowed\(\s*legalTexts,\s*legalBodyStartVersionSetting,?\s*\);$/,
  );
  // That constant is assigned once, from that one reading, before the pair's checks.
  expect(main.match(/\blegalBodyStartVersionSetting\s*=/g)).toHaveLength(1);
  const declared = lines.findIndex((line) =>
    /^ {2}const legalBodyStartVersionSetting =/.test(line),
  );
  expect(declared).toBeGreaterThanOrEqual(0);
  expect(declared).toBeLessThan(usable);
  expect(main).toMatch(
    /\n {2}const legalBodyStartVersionSetting =\s+cfg\.legalBodyFlow\?\.startVersion \?\? LEGAL_BODY_FLOW_DEFAULTS\.startVersion;\n/,
  );
  // The start version the start checks on chain and the legal-body chain is offered is built from
  // that constant, and it is the only start version main.ts hands on.
  expect(main.match(/\bconst legalBodyStartVersion\b/g)).toHaveLength(1);
  expect(main).toMatch(
    /\n {2}const legalBodyStartVersion = BigInt\(legalBodyStartVersionSetting\);\n/,
  );
  expect(main.match(/\blegalBodyStartVersionSetting\b/g)).toHaveLength(3);
  const handed = [...main.matchAll(/\bstartVersion:\s*([^,\n}]+)/g)].map((m) => m[1]?.trim());
  expect(handed.length).toBeGreaterThan(0);
  expect(new Set(handed)).toEqual(new Set(["legalBodyStartVersion"]));
  const chainAt = main.indexOf("new LegalBodyChain({");
  expect(chainAt).toBeGreaterThanOrEqual(0);
  expect(main.indexOf("new LegalBodyChain({", chainAt + 1)).toBe(-1);
  expect(main.slice(chainAt, main.indexOf("})", chainAt))).toMatch(
    /\n\s*startVersion: legalBodyStartVersion,\n/,
  );
});

test("no file of src outside the texts names a version of a text", () => {
  const naming = sourcesUnder(SRC)
    .filter((f) => !f.startsWith("legalBody/texts/") && f !== "legalBody/grant.ts")
    .filter((f) => /DRAFT_[0-9]|draft-[0-9]/.test(readFileSync(join(SRC, f), "utf8")));
  expect(naming).toEqual([]);
});

test("a draft text is one refusal, through one helper", () => {
  const draft = STATEMENT_OF_AUTHORITY; // a draft
  expect(() => assertDraftsServable("sandbox", [draft])).not.toThrow();
  expect(() => assertDraftsServable("production", [draft])).toThrow(
    expect.objectContaining({
      code: "legal_text_not_approved",
      status: 503,
      message: LEGAL_BODY_SENTENCES.legal_text_not_approved,
    }),
  );
});

test("a pair accepts a declaration made under its own declaration's version, and no other", () => {
  const cases: [string, boolean, boolean][] = [
    ["2026-10-draft-1", true, false],
    ["2026-11-draft-1", false, false],
    // Draft 2 does not give the Guardian Wallet the power to approve an upgrade, so the Charter
    // pair, whose declaration is draft 3, takes no order on it.
    ["2026-11-draft-2", false, false],
    ["2026-11-draft-3", false, true],
    ["2099-01-draft-1", false, false],
    ["", false, false],
  ];
  for (const [wordingVersion, onOctober, onCharter] of cases) {
    expect(declarationAccepted(octoberLegalTexts(), wordingVersion), wordingVersion).toBe(
      onOctober,
    );
    expect(declarationAccepted(CHARTER_LEGAL_TEXTS, wordingVersion), wordingVersion).toBe(
      onCharter,
    );
  }
});
