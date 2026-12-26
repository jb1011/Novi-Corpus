import { shortAddress } from "@/components/onboarding/types";

/** An address (40 hex digits) or a hash (64), with or without mixed case. */
const LONG_HEX = /\b0x[0-9a-fA-F]{40,64}\b/g;

/** Long hex in a sentence, shortened the way the rest of the product shortens an address. */
export function shortenHexInText(text: string): string {
  return text.replace(LONG_HEX, (hex) => shortAddress(hex));
}
