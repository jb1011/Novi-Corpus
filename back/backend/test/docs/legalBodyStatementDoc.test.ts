/**
 * The public page a third party reads to check a legal-body statement must give the type and the
 * domain exactly as the code signs them, and the time window as the code checks it: a verifier
 * copies them from there. The same holds for what the Guardian signs to narrow or revoke a grant:
 * the two types, their domain and the words, and the sentences the record serves beside a change.
 * A change to any of them, in the code or on the page, fails here until the two agree again.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CHARTER_RECORD_NOTES } from "../../src/legalBody/charterRecord";
import {
  GRANT_CHANGE_DOMAIN_NAME,
  GRANT_CHANGE_DOMAIN_VERSION,
  GRANT_NARROWING_FIELDS,
  GRANT_NARROWING_PRIMARY_TYPE,
  GRANT_REVOCATION_FIELDS,
  GRANT_REVOCATION_PRIMARY_TYPE,
} from "../../src/legalBody/grantChange";
import {
  LEGAL_BODY_STATEMENT_TYPE_STRING,
  PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS,
  PUBLIC_STATEMENT_DOMAIN_NAME,
  PUBLIC_STATEMENT_DOMAIN_VERSION,
  PUBLIC_STATEMENT_TTL_SECONDS,
} from "../../src/legalBody/publicStatement";
import {
  GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1,
  GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1,
} from "../../src/legalBody/texts/grantChangeStatement";

/** The page, found from this file: back/backend/test/docs, up to the repository's docs site
 *  (Astro Starlight since PR #201: its pages live under docs/src/content/docs). */
const PAGE = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "docs",
  "src",
  "content",
  "docs",
  "identity",
  "legal-body-statement.md",
);

const page = (): string => readFileSync(PAGE, "utf8");

test("the page carries the exact EIP-712 type string, and every type string on it is that one", () => {
  const text = page();
  expect(text).toContain(LEGAL_BODY_STATEMENT_TYPE_STRING);
  // The page may write the type more than once (beside the fields, in an example): each copy is
  // the code's, so a reader can take any of them.
  for (const written of text.match(/LegalBodyStatement\([^)]*\)/g) ?? [])
    expect(written).toBe(LEGAL_BODY_STATEMENT_TYPE_STRING);
});

test("the page writes the domain as the code builds it: its name, its version, the chain id and no contract", () => {
  expect(page()).toContain(
    `{ name: "${PUBLIC_STATEMENT_DOMAIN_NAME}", version: "${PUBLIC_STATEMENT_DOMAIN_VERSION}", chainId }`,
  );
});

test("the page states the time window with the code's numbers: the grace before issuedAt and the lifetime, in the rule and in its example", () => {
  const text = page();
  expect(text).toContain(`issuedAt - ${PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS} <= now <= expiresAt`);
  expect(text).toContain(`issuedAt - ${PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS}n`);
  expect(text).toContain(`expiresAt - issuedAt !== ${PUBLIC_STATEMENT_TTL_SECONDS}n`);
  expect(text).toContain(`\`expiresAt - issuedAt\` is ${PUBLIC_STATEMENT_TTL_SECONDS}`);
});

/** A type string, from its name and its fields in order, as EIP-712 encodes it. */
const typeString = (name: string, fields: readonly { name: string; type: string }[]): string =>
  `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;

test("the page carries the two types of a change of a grant exactly as the code signs them, and every copy of either is that one", () => {
  const text = page();
  for (const [name, fields] of [
    [GRANT_NARROWING_PRIMARY_TYPE, GRANT_NARROWING_FIELDS],
    [GRANT_REVOCATION_PRIMARY_TYPE, GRANT_REVOCATION_FIELDS],
  ] as const) {
    const exact = typeString(name, fields);
    expect(text).toContain(exact);
    for (const written of text.match(new RegExp(`${name}\\([^)]*\\)`, "g")) ?? [])
      expect(written).toBe(exact);
  }
});

test("the page writes the domain of a change of a grant as the code builds it: its name, its version, the chain id and the factory", () => {
  const text = page();
  expect(text).toContain(
    `{ name: "${GRANT_CHANGE_DOMAIN_NAME}", version: "${GRANT_CHANGE_DOMAIN_VERSION}", chainId, verifyingContract: <the factory> }`,
  );
  // And in the page's example of the check, where the factory is the statement's.
  expect(text).toContain(
    `name: "${GRANT_CHANGE_DOMAIN_NAME}",\n    version: "${GRANT_CHANGE_DOMAIN_VERSION}",\n    chainId: Number(statement.chainId),\n    verifyingContract: statement.factory,`,
  );
});

test("the page prints the words the Guardian signs, and the record's sentences of a change, word for word", () => {
  const text = page();
  expect(text).toContain(`> ${GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1}\n`);
  expect(text).toContain(`> ${GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1}\n`);
  expect(text).toContain(`> ${CHARTER_RECORD_NOTES.revoked}\n`);
  expect(text).toContain(`> ${CHARTER_RECORD_NOTES.narrowed}\n`);
  expect(text).toContain(`> ${CHARTER_RECORD_NOTES.textAsAdopted}\n`);
});
