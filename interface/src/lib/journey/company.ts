/**
 * The company's three names, its purpose and its industry: what is missing or wrong, as a code.
 * The sentences are in `words.ts`.
 *
 * The last word is the existing form's own check (`validateCompanyIntake`), run with the limits the
 * server holds. What is added: the founder types a name without an ending, because "DAO LLC" is
 * added at filing, and that check only knows the ending "LLC".
 */
import {
  canonicalizeIntakeText,
  duplicateKey,
  intakeRulesOf,
  validateCompanyIntake,
} from "@/lib/formation/companyIntake";

export const COMPANY_ENDING = "DAO LLC";
/** The server's limit. The existing form's fallback allows 500. */
export const PURPOSE_MAX = 50;

const FALLBACK = intakeRulesOf(undefined);
/** A name is filed with its ending, so the ending counts. */
export const NAME_MAX = FALLBACK.nameMaxLength - COMPANY_ENDING.length - 1;
const ENDING = /(^|[\s,]+)((dao|lao)[\s,]+)?(l\.?l\.?c\.?|dao|lao|limited\s+liability\s+company)$/i;

export type NameProblem = "missing" | "ending" | "tooLong" | "repeated" | "refused" | "character";

/** `refused`: the names Wyoming has refused already. */
export function nameProblems(
  names: readonly string[],
  refused: readonly string[] = [],
): (NameProblem | null)[] {
  const seen = new Set<string>();
  const taken = new Set(refused.map((name) => duplicateKey(canonicalizeIntakeText(name))));
  const checked = validateCompanyIntake(
    { names: [...names], businessPurpose: "", industryLabel: "" },
    FALLBACK,
  ).names;
  return names.map((raw, i) => {
    const name = canonicalizeIntakeText(raw);
    if (name === "") return "missing";
    if (ENDING.test(name)) return "ending";
    if (name.length > NAME_MAX) return "tooLong";
    const key = duplicateKey(name);
    if (taken.has(key)) return "refused";
    if (seen.has(key)) return "repeated";
    seen.add(key);
    return checked[i] === null ? null : "character";
  });
}

/** "Atlas Freight" as it is filed. */
export function filedNameOf(name: string): string {
  return `${canonicalizeIntakeText(name)} ${COMPANY_ENDING}`;
}

/** What two words share when one is written inside the other's sentence: "shippers", "shipping". */
const stem = (word: string): string => word.toLowerCase().slice(0, 5);
const stemsOf = (text: string): string[] =>
  (text.match(/\p{L}{4,}/gu) ?? []).map(stem);

/** Up to three industries whose names share a word with the founder's line, the closest first. A
 *  shortcut into the list, never a choice made for them. */
export function industriesNear(purpose: string, industries: readonly string[]): string[] {
  const said = new Set(stemsOf(purpose));
  return industries
    .map((label) => ({ label, shared: stemsOf(label).filter((word) => said.has(word)).length }))
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared || a.label.length - b.label.length)
    .slice(0, 3)
    .map(({ label }) => label);
}

export type PurposeProblem = "missing" | "tooLong";

export function purposeProblem(purpose: string): PurposeProblem | null {
  const text = canonicalizeIntakeText(purpose);
  if (text === "") return "missing";
  return text.length > PURPOSE_MAX ? "tooLong" : null;
}

export type OwnCompanyProblem =
  | "name"
  | "nameLength"
  | "nameCharacter"
  | "number"
  | "numberLength"
  | "numberCharacter";

/**
 * What is wrong with a company the founder already owns, the first thing first. The rules are the
 * server's for a declared company, as `src/lib/legalBody/declaration.ts` holds them.
 */
export function ownCompanyProblem(own: { name: string; number: string }): OwnCompanyProblem | null {
  const name = canonicalizeIntakeText(own.name);
  const number = canonicalizeIntakeText(own.number);
  if (name === "") return "name";
  if (!/^[A-Za-z0-9 &'\-,.()+]+$/.test(name)) return "nameCharacter";
  if (name.length < 2 || name.length > 200) return "nameLength";
  if (number === "") return "number";
  if (!/^[0-9A-Za-z-]+$/.test(number)) return "numberCharacter";
  if (number.length < 4 || number.length > 32) return "numberLength";
  return null;
}

/** What can show that a company is the founder's: a PDF or a picture. */
export const PROOF_TYPES = ["application/pdf", "image/png", "image/jpeg"] as const;
export const isProof = ({ type }: { type: string }): boolean =>
  PROOF_TYPES.some((accepted) => accepted === type);
