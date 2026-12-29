/**
 * What the address service answers in the preview: the words that were typed, in four towns that do
 * not exist. So the list goes on from anything the founder types, and nothing they type leaves the
 * page.
 */
import { US_STATES, type ResidencePlace } from "@/lib/legalBody/residence";
import type { AddressSuggestion, PostalAddress } from "./contact";

const TOWNS = [
  { city: "Sampletown", postalCode: "00001", number: 1 },
  { city: "Sample City", postalCode: "00002", number: 12 },
  { city: "Port Sample", postalCode: "00003", number: 27 },
  { city: "Sample Hills", postalCode: "00004", number: 48 },
] as const;

const inUnitedStates = (place: ResidencePlace): boolean => place.country === "USA";

export function sampleAddresses(
  typed: string,
  place: ResidencePlace,
): { suggestion: AddressSuggestion; address: PostalAddress }[] {
  const words = typed.trim().replace(/\s+/g, " ");
  // A number alone is no street.
  if (!/\p{L}/u.test(words)) return [];
  const street = words.charAt(0).toUpperCase() + words.slice(1);
  return TOWNS.map(({ city, postalCode, number }) => {
    const states = inUnitedStates(place);
    const address: PostalAddress = {
      street: /\d/.test(words) ? street : states ? `${number} ${street}` : `${street} ${number}`,
      more: "",
      city,
      area: states ? "" : "Sample Province",
      postalCode,
      place,
    };
    const state = US_STATES.find(({ code }) => code === place.region)?.name;
    return {
      suggestion: {
        id: `sample-${postalCode}`,
        street: address.street,
        rest: states ? `${city}, ${state} ${postalCode}` : `${postalCode} ${city}, ${address.area}`,
      },
      address,
    };
  });
}
