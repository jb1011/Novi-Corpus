import { createHash } from "node:crypto";
import type { Address } from "viem";
import { expect, test } from "vitest";
import { buildStatementMessage } from "../../src/legalBody/statement";
import {
  GUARDIAN_PRIVACY_NOTICE,
  GUARDIAN_PRIVACY_NOTICE_2026_12_DRAFT_2,
  GUARDIAN_PRIVACY_NOTICE_VERSIONS,
} from "../../src/legalBody/texts/guardianNotice";
import { LegalTextNotApprovedError, assertTextsServable } from "../../src/legalBody/texts/index";
import {
  GUARDIAN_RESIDENCE_DECLARATION,
  GUARDIAN_RESIDENCE_DECLARATION_2026_12_DRAFT_1,
  GUARDIAN_RESIDENCE_DECLARATION_VERSIONS,
  GUARDIAN_RESIDENCE_HELP,
  GUARDIAN_RESIDENCE_HELP_2026_12_DRAFT_1,
  GUARDIAN_RESIDENCE_QUESTION,
  GUARDIAN_RESIDENCE_QUESTION_2026_12_DRAFT_1,
} from "../../src/legalBody/texts/residenceDeclaration";
import {
  DECLARATION_OF_AUTHORITY_2026_11_DRAFT_1,
  DECLARATION_OF_AUTHORITY_2026_11_DRAFT_2,
  DECLARATION_OF_AUTHORITY_2026_11_DRAFT_3,
  DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4,
  STATEMENT_OF_AUTHORITY,
  STATEMENT_OF_AUTHORITY_VERSIONS,
  type StatementFields,
} from "../../src/legalBody/texts/statementOfAuthority";

/** Invented values only: no real person, company, filing number or wallet. */
const GUARDIAN = "0x00000000000000000000000000000000000A11cE" as Address;
const FIELDS: StatementFields = {
  declarantName: "Ada Example",
  declarantTitle: "Manager",
  companyName: "Example Holdings LLC",
  jurisdiction: "WY",
  filingNumber: "TEST-0001",
  guardian: GUARDIAN,
};

/**
 * The sha256 of every version's template. A changed sentence is a NEW version: add its line here
 * and its entry at the end of STATEMENT_OF_AUTHORITY_VERSIONS. Never change or remove a line that
 * exists: a stored declaration names the version it was made under.
 */
const TEMPLATE_SHA256_BY_VERSION: Readonly<Record<string, string>> = {
  "2026-10-draft-1": "d52f3f7c91511c81462707c28c35976e1cd8b59f9fda863d342eb39fc48e8075",
  "2026-11-draft-1": "ac384bae187ac5a347e361617a1c2f5933bea85ee4d611031d50ed294559ce48",
  "2026-11-draft-2": "a142a540072ea12fd1fb12e71d9047bc487f39f6f904a465d296b4d3b0dc69f3",
  "2026-11-draft-3": "293d2fc534a3fc3e72f201e5b39b58183cbf2861fbbc4de0366ee8be79b4b033",
  "2026-12-draft-4": "f3cb2aea36a22c9350c80d04d8a986abc122576e6fd5054dc79859a411e5f709",
};

/**
 * The sha256 of every version's template of the Guardian's two texts, by text id. A changed
 * sentence, or a changed address in the notice, is a NEW version: add its line here and its entry
 * at the end of the text's list of versions. Never change or remove a line that exists: a stored
 * declaration names the version it was made under, and a stored adoption the notice it was shown.
 */
const GUARDIAN_TEXT_TEMPLATE_SHA256: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "guardian-privacy-notice": {
    "2026-12-draft-2": "943bb7fd2776430f4c19e17539b79726e3c7bba9811b7061c433996977c57930",
  },
  "guardian-residence-declaration": {
    "2026-12-draft-1": "be8185ac10438b34e2361e0e41e43f5f5a214fdfea7d1c875c77b3c070e01ced",
  },
};

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** The long dash, U+2014, written as its code so this file holds none. */
const EM_DASH = String.fromCharCode(0x2014);

test("the statement of authority is a draft under its own id", () => {
  expect(STATEMENT_OF_AUTHORITY.id).toBe("statement-of-authority");
  expect(STATEMENT_OF_AUTHORITY.version).toBe("2026-10-draft-1");
  expect(STATEMENT_OF_AUTHORITY.status).toBe("draft");
});

test("render puts each field in its place, between quotes", () => {
  expect(STATEMENT_OF_AUTHORITY.render(FIELDS)).toBe(
    'I, "Ada Example", "Manager" of "Example Holdings LLC", a Wyoming limited liability company with filing number "TEST-0001", declare that I am authorised to bind that company, and that the wallet 0x00000000000000000000000000000000000A11cE acts as its guardian for this legal body.',
  );
});

test("render never trims or changes a field, and a `$` in a field is plain text", () => {
  const rendered = STATEMENT_OF_AUTHORITY.render({
    ...FIELDS,
    declarantName: "  Ada   Example  ",
    declarantTitle: "$& and $1 and $$",
  });
  expect(
    rendered.startsWith('I, "  Ada   Example  ", "$& and $1 and $$" of "Example Holdings'),
  ).toBe(true);
});

test("a field that holds a placeholder is not substituted again", () => {
  const rendered = STATEMENT_OF_AUTHORITY.render({
    ...FIELDS,
    companyName: "{guardian}",
    declarantName: "{declarantTitle}",
  });
  expect(rendered).toContain('I, "{declarantTitle}", "Manager" of "{guardian}", a Wyoming');
  // The wallet appears once: in its own place, not where the company name holds its placeholder.
  expect(rendered.split(GUARDIAN)).toHaveLength(2);
  expect(rendered).toContain(`the wallet ${GUARDIAN} acts as its guardian`);
});

test("a placeholder with no field is refused, never rendered as undefined", () => {
  const { filingNumber: _drop, ...missing } = FIELDS;
  expect(() => STATEMENT_OF_AUTHORITY.render(missing as unknown as StatementFields)).toThrow(
    /\{filingNumber\}/,
  );
});

test("each version's template is pinned by its sha256, and no version leaves the module", () => {
  for (const text of STATEMENT_OF_AUTHORITY_VERSIONS) {
    expect(text.id).toBe("statement-of-authority");
    expect(
      sha256(text.template),
      `The template of version "${text.version}" changed. A changed sentence is a new version: restore this one, add the new sentence as a new entry at the end of STATEMENT_OF_AUTHORITY_VERSIONS, and pin its hash in TEMPLATE_SHA256_BY_VERSION.`,
    ).toBe(TEMPLATE_SHA256_BY_VERSION[text.version]);
  }
  // Every pinned version is still in the module, in order, and none is listed twice.
  expect(STATEMENT_OF_AUTHORITY_VERSIONS.map((t) => t.version)).toEqual(
    Object.keys(TEMPLATE_SHA256_BY_VERSION),
  );
  // The served version is one of the listed versions; which one a deployment serves is not this list's order.
  expect(STATEMENT_OF_AUTHORITY_VERSIONS).toContain(STATEMENT_OF_AUTHORITY);
  expect(STATEMENT_OF_AUTHORITY_VERSIONS.at(-1)).toBe(DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4);
});

test("the declaration of authority renders its one sentence, each field between quotes", () => {
  expect(DECLARATION_OF_AUTHORITY_2026_11_DRAFT_1.version).toBe("2026-11-draft-1");
  expect(DECLARATION_OF_AUTHORITY_2026_11_DRAFT_1.status).toBe("draft");
  expect(DECLARATION_OF_AUTHORITY_2026_11_DRAFT_1.render(FIELDS)).toBe(
    'I, "Ada Example", "Manager" of "Example Holdings LLC" (the "Company"), a Wyoming limited liability company with filing number "TEST-0001", declare to NoviCorpus, Inc. ("Novi Corpus") that: (1) I am authorised to bind the Company and to adopt, on its behalf, a supplement to its operating agreement; (2) I personally control the wallet 0x00000000000000000000000000000000000A11cE, and the Company designates it as its Guardian Wallet with Novi Corpus, authorised to adopt and amend, for the Company, a Legal Body Charter for each legal body recorded for the Company, including by granting, limiting or revoking the agent\'s authority under it, and to act for the Company as regards each such legal body; (3) the Company consents to Novi Corpus publishing its legal name, its filing number, that wallet\'s address and the text of each charter it adopts, with its grants and schedules, in signed statements anyone may read; and (4) I understand that Novi Corpus relies on this declaration and may check it against the public record and the evidence I provide.',
  );
});

test("the signed message of a declaration carries the new sentence and its version", () => {
  const message = buildStatementMessage(
    FIELDS,
    DECLARATION_OF_AUTHORITY_2026_11_DRAFT_1,
    1_800_000_000n,
  );
  expect(message.statement).toBe(DECLARATION_OF_AUTHORITY_2026_11_DRAFT_1.render(FIELDS));
  expect(message.wordingVersion).toBe("2026-11-draft-1");
});

test("declaration draft 2 renders its one sentence, with its five points", () => {
  const text = DECLARATION_OF_AUTHORITY_2026_11_DRAFT_2;
  expect(text.id).toBe("statement-of-authority");
  expect(text.version).toBe("2026-11-draft-2");
  expect(text.status).toBe("draft");
  const rendered = text.render(FIELDS);
  expect(rendered).toHaveLength(1484);
  expect(sha256(rendered)).toBe("ce01fa723fdffa6ee28dad10535b67713e145d1bd247a77de6d5fae39e0bfdb2");
  expect(
    rendered.startsWith(
      'I, "Ada Example", "Manager" of "Example Holdings LLC" (the "Company"), a Wyoming limited liability company with filing number "TEST-0001", declare to NoviCorpus, Inc. ("Novi Corpus") that: (1) I am the Company\'s only member, or',
    ),
  ).toBe(true);
  expect(rendered).toContain(
    "I personally control the wallet 0x00000000000000000000000000000000000A11cE, and",
  );
  expect(rendered).toContain(
    "where a grant in force under that charter calls for it, and for nothing else; (3)",
  );
  expect(rendered.endsWith("and is not filed with the Secretary of State.")).toBe(true);
  expect(buildStatementMessage(FIELDS, text, 1_800_000_000n).wordingVersion).toBe(
    "2026-11-draft-2",
  );
});

test("declaration draft 3 is draft 2 with one more power of the Guardian Wallet: an upgrade of the legal body's code", () => {
  const text = DECLARATION_OF_AUTHORITY_2026_11_DRAFT_3;
  expect(text.id).toBe("statement-of-authority");
  expect(text.version).toBe("2026-11-draft-3");
  expect(text.status).toBe("draft");
  const before = "revoking the agent's authority under it, ";
  const power = "to approve or cancel an upgrade of that legal body's code, ";
  const draft2 = DECLARATION_OF_AUTHORITY_2026_11_DRAFT_2.template;
  expect(draft2.split(before)).toHaveLength(2);
  expect(text.template).toBe(draft2.replace(before, before + power));
  const rendered = text.render(FIELDS);
  expect(rendered).toHaveLength(1484 + power.length);
  // The list of powers still ends as draft 2's does: what is not named is not authorised.
  expect(rendered).toContain(
    "where a grant in force under that charter calls for it, and for nothing else; (3)",
  );
  expect(buildStatementMessage(FIELDS, text, 1_800_000_000n).wordingVersion).toBe(
    "2026-11-draft-3",
  );
});

test("declaration draft 4 is a draft under the same id, with the five fields of draft 3", () => {
  const text = DECLARATION_OF_AUTHORITY_2026_12_DRAFT_4;
  expect(text.id).toBe("statement-of-authority");
  expect(text.version).toBe("2026-12-draft-4");
  expect(text.status).toBe("draft");
  expect(Buffer.byteLength(text.template, "utf8")).toBe(1985);
  const fields = (template: string) =>
    [...new Set([...template.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((m) => m[1]))].sort();
  expect(fields(text.template)).toEqual([
    "companyName",
    "declarantName",
    "declarantTitle",
    "filingNumber",
    "guardian",
  ]);
  expect(fields(text.template)).toEqual(fields(DECLARATION_OF_AUTHORITY_2026_11_DRAFT_3.template));
  expect(buildStatementMessage(FIELDS, text, 1_800_000_000n).wordingVersion).toBe(
    "2026-12-draft-4",
  );
});

test("a draft is served on sandbox only: production refuses it and names the text", () => {
  const approved = { ...STATEMENT_OF_AUTHORITY, status: "approved" as const };
  expect(() => assertTextsServable("sandbox", [STATEMENT_OF_AUTHORITY])).not.toThrow();
  expect(() => assertTextsServable("production", [approved])).not.toThrow();
  // A spread copy keeps a working render: the approved copy says the same sentence.
  expect(approved.render(FIELDS)).toBe(STATEMENT_OF_AUTHORITY.render(FIELDS));

  let refused: unknown;
  try {
    assertTextsServable("production", [approved, STATEMENT_OF_AUTHORITY]);
  } catch (err) {
    refused = err;
  }
  expect(refused).toBeInstanceOf(LegalTextNotApprovedError);
  expect(refused).toMatchObject({
    textId: "statement-of-authority",
    version: STATEMENT_OF_AUTHORITY.version,
  });
  expect((refused as Error).message).toContain("statement-of-authority");
  // An environment that is neither value is held to the production rule.
  expect(() => assertTextsServable("staging" as never, [STATEMENT_OF_AUTHORITY])).toThrow(
    LegalTextNotApprovedError,
  );
});

// ── the Guardian's two texts: the privacy notice and the declaration of where the Guardian lives ──

test("each version of the Guardian's two texts is pinned by its sha256, and no version leaves its module", () => {
  const lists = [
    ["guardian-privacy-notice", GUARDIAN_PRIVACY_NOTICE_VERSIONS],
    ["guardian-residence-declaration", GUARDIAN_RESIDENCE_DECLARATION_VERSIONS],
  ] as const;
  expect(lists.map(([id]) => id)).toEqual(Object.keys(GUARDIAN_TEXT_TEMPLATE_SHA256));
  for (const [id, versions] of lists) {
    const pinned = GUARDIAN_TEXT_TEMPLATE_SHA256[id] ?? {};
    for (const text of versions) {
      expect(text.id).toBe(id);
      expect(
        sha256(text.template),
        `The template of "${id}" version "${text.version}" changed. A changed sentence is a new version: restore this one, add the new text as a new entry at the end of its list of versions, and pin its hash in GUARDIAN_TEXT_TEMPLATE_SHA256.`,
      ).toBe(pinned[text.version]);
    }
    // Every pinned version is still in the module, in order, and none is listed twice.
    expect(versions.map((t) => t.version)).toEqual(Object.keys(pinned));
  }
  expect(GUARDIAN_PRIVACY_NOTICE_VERSIONS).toContain(GUARDIAN_PRIVACY_NOTICE);
  expect(GUARDIAN_RESIDENCE_DECLARATION_VERSIONS).toContain(GUARDIAN_RESIDENCE_DECLARATION);
});

test("the Guardian's notice served is draft 2, a draft under its own id", () => {
  expect(GUARDIAN_PRIVACY_NOTICE).toBe(GUARDIAN_PRIVACY_NOTICE_2026_12_DRAFT_2);
  expect(GUARDIAN_PRIVACY_NOTICE.id).toBe("guardian-privacy-notice");
  expect(GUARDIAN_PRIVACY_NOTICE.version).toBe("2026-12-draft-2");
  expect(GUARDIAN_PRIVACY_NOTICE.status).toBe("draft");
});

test("the notice has no placeholder: the version names every word a Guardian sees", () => {
  const notice = GUARDIAN_PRIVACY_NOTICE;
  expect(notice.render({})).toBe(notice.template);
  expect(notice.template).not.toMatch(/[{}]/);
});

test("the notice's text holds the postal address, the privacy address and the two pages' addresses, each once", () => {
  const text = GUARDIAN_PRIVACY_NOTICE.template;
  for (const value of [
    "56 Broad St, Ste 63141, Boston, MA 02109, United States",
    "privacy@novicorpus.com",
    "https://docs.novicorpus.com/policies/privacy/",
    "https://docs.novicorpus.com/policies/lawful-requests/",
  ])
    expect(text.split(value), value).toHaveLength(2);
});

test("the notice runs from its title to its last line, with no status line and one newline at the end", () => {
  const text = GUARDIAN_PRIVACY_NOTICE.template;
  expect(
    text.startsWith(
      "# Before you sign: what we hold about you\n\nThis notice is for you in person, as the Guardian.",
    ),
  ).toBe(true);
  expect(text).not.toMatch(/^Status:/m);
  expect(text.endsWith("The address on the blockchain cannot be erased by anyone.\n")).toBe(true);
  expect(text.endsWith("\n\n")).toBe(false);
  expect(text).not.toContain(EM_DASH);
});

test("the declaration of where the Guardian lives: the question, the help and the statement, word for word", () => {
  expect(GUARDIAN_RESIDENCE_DECLARATION).toBe(GUARDIAN_RESIDENCE_DECLARATION_2026_12_DRAFT_1);
  expect(GUARDIAN_RESIDENCE_DECLARATION.id).toBe("guardian-residence-declaration");
  expect(GUARDIAN_RESIDENCE_DECLARATION.version).toBe("2026-12-draft-1");
  expect(GUARDIAN_RESIDENCE_DECLARATION.status).toBe("draft");
  expect(GUARDIAN_RESIDENCE_QUESTION_2026_12_DRAFT_1).toBe("Where do you live?");
  expect(GUARDIAN_RESIDENCE_HELP_2026_12_DRAFT_1).toBe(
    "Choose the country where you have your home. It is not always the country of your passport. If you live in the United States, choose your state too.",
  );
  expect(GUARDIAN_RESIDENCE_DECLARATION.template).toBe(
    "I live in the country, and for the United States the state, that I have chosen here. If that changes, I will tell Novi Corpus before I place another order.",
  );
  expect(GUARDIAN_RESIDENCE_DECLARATION.render({})).toBe(GUARDIAN_RESIDENCE_DECLARATION.template);
  for (const words of [
    GUARDIAN_RESIDENCE_QUESTION_2026_12_DRAFT_1,
    GUARDIAN_RESIDENCE_HELP_2026_12_DRAFT_1,
    GUARDIAN_RESIDENCE_DECLARATION.template,
  ]) {
    expect(words).not.toMatch(/[{}]/);
    expect(words).not.toContain(EM_DASH);
  }
  // The question and the help served are those of the version served.
  expect(GUARDIAN_RESIDENCE_QUESTION).toBe(GUARDIAN_RESIDENCE_QUESTION_2026_12_DRAFT_1);
  expect(GUARDIAN_RESIDENCE_HELP).toBe(GUARDIAN_RESIDENCE_HELP_2026_12_DRAFT_1);
});
