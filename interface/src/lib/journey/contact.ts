/**
 * Where the founder can be reached: what is missing or wrong, as a code. The sentences are in
 * `words.ts`.
 *
 * This object lives in the memory of the screen that asks for it, is sent once through the server's
 * door, and is never part of the journey's state: nothing that saves the journey can save it.
 */
import type { ResidencePlace } from "@/lib/legalBody/residence";

/** The stops of the screen, in order. */
export const CONTACT_STOPS = ["email", "phone", "address"] as const;
export type ContactStop = (typeof CONTACT_STOPS)[number];
/** The two that are confirmed with a code. */
export type CodeWay = Extract<ContactStop, "email" | "phone">;

export type PostalAddress = {
  street: string;
  /** Apartment, floor. May stay empty. */
  more: string;
  city: string;
  /** The province or region, for the countries that have one. May stay empty. */
  area: string;
  postalCode: string;
  place: ResidencePlace | null;
};

/** A line of the list that opens under what the founder types: the street, then the rest. */
export type AddressSuggestion = { id: string; street: string; rest: string };
/** Fewer letters than this say nothing about an address, so nobody is asked. */
export const SEARCH_FROM = 3;

export type Contact = {
  email: string;
  phone: string;
  confirmed: Record<CodeWay, boolean>;
  address: PostalAddress;
};

export const emptyContact = (place: ResidencePlace | null = null): Contact => ({
  email: "",
  phone: "",
  confirmed: { email: false, phone: false },
  address: { street: "", more: "", city: "", area: "", postalCode: "", place },
});

export const CODE_LENGTH = 6;
/** The digits of a code, out of whatever was typed or pasted. */
export const codeDigits = (typed: string): string => typed.replace(/\D/g, "").slice(0, CODE_LENGTH);

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
export const emailIsWhole = (typed: string): boolean => EMAIL.test(typed.trim());

/** "+34 600 00 00 00", "0034 600000000" and "+34(600)..." as one spelling, or null when it is not a
 *  number with its country code. */
export function phoneNumber(typed: string): string | null {
  const plain = typed.trim().replace(/^00/, "+").replace(/[\s().-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(plain) ? plain : null;
}

/** Nine digits as they are written on the card: 000-00-0000. */
export function socialSecurityTyped(typed: string): string {
  const digits = typed.replace(/\D/g, "").slice(0, 9);
  return [digits.slice(0, 3), digits.slice(3, 5), digits.slice(5)].filter(Boolean).join("-");
}
const SOCIAL_SECURITY = /^\d{3}-\d{2}-\d{4}$/;

/** Whether the founder gives their Social Security number, and the number. The review asks for it,
 *  and it lives in the memory of that screen as the rest of this file does in its own. */
export type SocialSecurityAnswer = { gives: "" | "yes" | "no"; number: string };
export const NO_ANSWER: SocialSecurityAnswer = { gives: "", number: "" };
export type SocialSecurityProblem = "gives" | "socialSecurity";
export function socialSecurityProblem({
  gives,
  number,
}: SocialSecurityAnswer): SocialSecurityProblem | null {
  if (gives === "") return "gives";
  return gives === "yes" && !SOCIAL_SECURITY.test(number) ? "socialSecurity" : null;
}

export const inUnitedStates = (address: PostalAddress): boolean => address.place?.country === "USA";

export type ContactField = "email" | "phone" | "street" | "city" | "postalCode" | "place";
export type ContactProblem =
  | "email"
  | "emailWrong"
  | "emailCode"
  | "phone"
  | "phoneWrong"
  | "phoneCode"
  | "street"
  | "city"
  | "postalCode"
  | "place";

/** The first thing that is missing in one stop, with the field it is about. */
export function stopProblem(
  contact: Contact,
  stop: ContactStop,
): { problem: ContactProblem; field: ContactField } | null {
  const { address } = contact;
  switch (stop) {
    case "email":
      if (contact.confirmed.email) return null;
      if (contact.email.trim() === "") return { problem: "email", field: "email" };
      return emailIsWhole(contact.email)
        ? { problem: "emailCode", field: "email" }
        : { problem: "emailWrong", field: "email" };
    case "phone":
      if (contact.confirmed.phone) return null;
      if (contact.phone.trim() === "") return { problem: "phone", field: "phone" };
      return phoneNumber(contact.phone) !== null
        ? { problem: "phoneCode", field: "phone" }
        : { problem: "phoneWrong", field: "phone" };
    case "address": {
      if (address.place === null) return { problem: "place", field: "place" };
      const empty = (["street", "city", "postalCode"] as const).find(
        (field) => address[field].trim() === "",
      );
      return empty === undefined ? null : { problem: empty, field: empty };
    }
  }
}
