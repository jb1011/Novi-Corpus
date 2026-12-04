import { createHash } from "node:crypto";
import { type CompanyNameOption, withEntityEnding } from "../formation/intake";
import { CUSTOMER_PROVIDER } from "../legalBody/provider";
import type { CompanyDeclaration } from "../persistence/companyDeclarationRepository";
import type { CompanyRecord } from "../persistence/companyRepository";
import type { SubjectKind } from "../persistence/screeningRepository";

/**
 * WHAT IS CHECKED: a subject, its key in the screenings table, and the names of a company.
 *
 * - A wallet is keyed by its address in lower case, so one address in two spellings is one
 *   subject.
 * - A company name is keyed by the SHA-256 (hex) of its canonical form in lower case: trimmed,
 *   each inner run of white space made one plain space. The table never holds the name itself.
 * - The Guardian's name is keyed by one word, `guardian`: an account has one Guardian, and the
 *   name of record lives in the identity record, never here.
 */

export type Subject =
  | { kind: "wallet"; address: string }
  | { kind: "company_name"; name: string }
  | { kind: "person"; name: string };

/** The key of the Guardian's name: one per account. */
const PERSON_KEY = "guardian";

/** The name trimmed, each inner run of white space made one plain space. */
export function canonicalName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

export function subjectKey(s: Subject): string {
  switch (s.kind) {
    case "wallet":
      return s.address.toLowerCase();
    case "company_name":
      return createHash("sha256").update(canonicalName(s.name).toLowerCase(), "utf8").digest("hex");
    case "person":
      return PERSON_KEY;
  }
}

/**
 * Which re-check period governs a kind: names (a company's), or wallets. A person's row maps to
 * names, but the re-check takes no person: the Guardian's name is checked at the identity check
 * and its renewals.
 */
export function periodOf(kind: SubjectKind): "name" | "wallet" {
  return kind === "wallet" ? "wallet" : "name";
}

/**
 * A formed company's candidates as each would be filed: through `withEntityEnding`, the one rule
 * that also writes the filed name, so the create, an edit of the names and the order all key the
 * same name the same way.
 */
export function formedNamesOf(options: readonly CompanyNameOption[]): string[] {
  return options.map((o) => withEntityEnding(o.name));
}

/**
 * The names of a company, as they are checked. A customer's own company: the declared name, or
 * the name its row holds (the same text). A formed company: its filed name once set, else each
 * candidate as it would be filed.
 */
export function namesOfCompany(
  company: Pick<CompanyRecord, "provider" | "nameOptions" | "legalNameFiled">,
  declaration?: Pick<CompanyDeclaration, "companyName">,
): string[] {
  if (company.provider === CUSTOMER_PROVIDER) {
    const declared = declaration?.companyName ?? company.nameOptions[0]?.name;
    return declared === undefined ? [] : [declared];
  }
  if (company.legalNameFiled) return [company.legalNameFiled];
  return formedNamesOf(company.nameOptions);
}
