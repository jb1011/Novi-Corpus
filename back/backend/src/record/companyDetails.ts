import { type Hex, keccak256, stringToBytes } from "viem";
import { filedNamesPrintable } from "../legalBody/companyFields";

/**
 * THE COMPANY'S SHORT TEXT: its legal name, its state and its filing number, as section 11.3 of the
 * Legal Body Charter asks. It is published on chain for good, under its fingerprint.
 *
 * The words are approved word for word, with no line feed after the last. The name and the number
 * are printed exactly as the platform holds them: one that breaks the rules every printed company
 * is held to (`companyFields.ts`) throws, as a bug in the caller, and is never cleaned.
 */
export function companyDetailsText(p: { companyName: string; filingNumber: string }): {
  text: string;
  bytes: Uint8Array;
  fingerprint: Hex;
} {
  // `filedNamesPrintable` takes a missing value as unchanged, so both must be text first.
  if (
    typeof p.companyName !== "string" ||
    typeof p.filingNumber !== "string" ||
    !filedNamesPrintable({ legalName: p.companyName, filingNumber: p.filingNumber })
  )
    throw new Error(
      "company details: the name or the filing number cannot be printed as it stands",
    );
  const text = [
    "Company details under section 11.3 of the Legal Body Charter",
    "",
    `Legal name: ${p.companyName}`,
    "State: Wyoming",
    `Filing number: ${p.filingNumber}`,
  ].join("\n");
  const bytes = stringToBytes(text);
  return { text, bytes, fingerprint: keccak256(bytes) };
}
