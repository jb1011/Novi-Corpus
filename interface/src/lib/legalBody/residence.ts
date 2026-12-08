import {
  ApiError,
  type DeclaredResidenceAnswer,
  type GuardianNotice,
  type GuardianResidenceDeclaration,
  type GuardianResidenceView,
  type ResidenceWording,
} from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

/**
 * WHERE THE GUARDIAN LIVES, the rough step's decisions, each pure: the lists of places it offers,
 * a place in words, what a choice adds up to, what is posted, what the step shows for each answer
 * of `GET /guardian-residence` and `POST /guardian-residence`, and when the human gate holds for
 * it.
 *
 * The step shows only where the server asks (`required`). Its question, help and statement, the
 * Guardian's notice and every sentence of an answer or a refusal are the server's, shown as
 * served; the website's copy holds labels and buttons only.
 *
 * The list must not lead the answer (plan decision 3): every country a declaration takes and,
 * for the United States, every state and the District of Columbia, each in the order of their
 * names, and nothing chosen beforehand. Nothing here says which places the beta serves: the
 * server's answer after the post does.
 */

/** A place as the residence door spells it: ISO 3166-1 alpha-3, and a state's two letters for
 *  `USA`, else null. */
export type ResidencePlace = { country: string; region: string | null };

/** A place of a list: its code and its name in English. */
export type NamedPlace = { code: string; name: string };

/**
 * Every country a declaration takes: the 249 assigned ISO 3166-1 alpha-3 codes, by name, in the
 * order of their names. Pinned to the server's table by the backend's test of the website's
 * copies (`legalBodyInterfaceTypes.test.ts`). A name is the plain English short name; a code is
 * what is posted.
 */
export const RESIDENCE_COUNTRIES = [
  { code: "AFG", name: "Afghanistan" },
  { code: "ALA", name: "Åland Islands" },
  { code: "ALB", name: "Albania" },
  { code: "DZA", name: "Algeria" },
  { code: "ASM", name: "American Samoa" },
  { code: "AND", name: "Andorra" },
  { code: "AGO", name: "Angola" },
  { code: "AIA", name: "Anguilla" },
  { code: "ATA", name: "Antarctica" },
  { code: "ATG", name: "Antigua and Barbuda" },
  { code: "ARG", name: "Argentina" },
  { code: "ARM", name: "Armenia" },
  { code: "ABW", name: "Aruba" },
  { code: "AUS", name: "Australia" },
  { code: "AUT", name: "Austria" },
  { code: "AZE", name: "Azerbaijan" },
  { code: "BHS", name: "Bahamas" },
  { code: "BHR", name: "Bahrain" },
  { code: "BGD", name: "Bangladesh" },
  { code: "BRB", name: "Barbados" },
  { code: "BLR", name: "Belarus" },
  { code: "BEL", name: "Belgium" },
  { code: "BLZ", name: "Belize" },
  { code: "BEN", name: "Benin" },
  { code: "BMU", name: "Bermuda" },
  { code: "BTN", name: "Bhutan" },
  { code: "BOL", name: "Bolivia" },
  { code: "BES", name: "Bonaire, Sint Eustatius and Saba" },
  { code: "BIH", name: "Bosnia and Herzegovina" },
  { code: "BWA", name: "Botswana" },
  { code: "BVT", name: "Bouvet Island" },
  { code: "BRA", name: "Brazil" },
  { code: "IOT", name: "British Indian Ocean Territory" },
  { code: "VGB", name: "British Virgin Islands" },
  { code: "BRN", name: "Brunei" },
  { code: "BGR", name: "Bulgaria" },
  { code: "BFA", name: "Burkina Faso" },
  { code: "BDI", name: "Burundi" },
  { code: "CPV", name: "Cabo Verde" },
  { code: "KHM", name: "Cambodia" },
  { code: "CMR", name: "Cameroon" },
  { code: "CAN", name: "Canada" },
  { code: "CYM", name: "Cayman Islands" },
  { code: "CAF", name: "Central African Republic" },
  { code: "TCD", name: "Chad" },
  { code: "CHL", name: "Chile" },
  { code: "CHN", name: "China" },
  { code: "CXR", name: "Christmas Island" },
  { code: "CCK", name: "Cocos (Keeling) Islands" },
  { code: "COL", name: "Colombia" },
  { code: "COM", name: "Comoros" },
  { code: "COK", name: "Cook Islands" },
  { code: "CRI", name: "Costa Rica" },
  { code: "CIV", name: "Côte d'Ivoire" },
  { code: "HRV", name: "Croatia" },
  { code: "CUB", name: "Cuba" },
  { code: "CUW", name: "Curaçao" },
  { code: "CYP", name: "Cyprus" },
  { code: "CZE", name: "Czechia" },
  { code: "COD", name: "Democratic Republic of the Congo" },
  { code: "DNK", name: "Denmark" },
  { code: "DJI", name: "Djibouti" },
  { code: "DMA", name: "Dominica" },
  { code: "DOM", name: "Dominican Republic" },
  { code: "ECU", name: "Ecuador" },
  { code: "EGY", name: "Egypt" },
  { code: "SLV", name: "El Salvador" },
  { code: "GNQ", name: "Equatorial Guinea" },
  { code: "ERI", name: "Eritrea" },
  { code: "EST", name: "Estonia" },
  { code: "SWZ", name: "Eswatini" },
  { code: "ETH", name: "Ethiopia" },
  { code: "FLK", name: "Falkland Islands (Malvinas)" },
  { code: "FRO", name: "Faroe Islands" },
  { code: "FJI", name: "Fiji" },
  { code: "FIN", name: "Finland" },
  { code: "FRA", name: "France" },
  { code: "GUF", name: "French Guiana" },
  { code: "PYF", name: "French Polynesia" },
  { code: "ATF", name: "French Southern Territories" },
  { code: "GAB", name: "Gabon" },
  { code: "GMB", name: "Gambia" },
  { code: "GEO", name: "Georgia" },
  { code: "DEU", name: "Germany" },
  { code: "GHA", name: "Ghana" },
  { code: "GIB", name: "Gibraltar" },
  { code: "GRC", name: "Greece" },
  { code: "GRL", name: "Greenland" },
  { code: "GRD", name: "Grenada" },
  { code: "GLP", name: "Guadeloupe" },
  { code: "GUM", name: "Guam" },
  { code: "GTM", name: "Guatemala" },
  { code: "GGY", name: "Guernsey" },
  { code: "GIN", name: "Guinea" },
  { code: "GNB", name: "Guinea-Bissau" },
  { code: "GUY", name: "Guyana" },
  { code: "HTI", name: "Haiti" },
  { code: "HMD", name: "Heard Island and McDonald Islands" },
  { code: "HND", name: "Honduras" },
  { code: "HKG", name: "Hong Kong" },
  { code: "HUN", name: "Hungary" },
  { code: "ISL", name: "Iceland" },
  { code: "IND", name: "India" },
  { code: "IDN", name: "Indonesia" },
  { code: "IRN", name: "Iran" },
  { code: "IRQ", name: "Iraq" },
  { code: "IRL", name: "Ireland" },
  { code: "IMN", name: "Isle of Man" },
  { code: "ISR", name: "Israel" },
  { code: "ITA", name: "Italy" },
  { code: "JAM", name: "Jamaica" },
  { code: "JPN", name: "Japan" },
  { code: "JEY", name: "Jersey" },
  { code: "JOR", name: "Jordan" },
  { code: "KAZ", name: "Kazakhstan" },
  { code: "KEN", name: "Kenya" },
  { code: "KIR", name: "Kiribati" },
  { code: "KWT", name: "Kuwait" },
  { code: "KGZ", name: "Kyrgyzstan" },
  { code: "LAO", name: "Laos" },
  { code: "LVA", name: "Latvia" },
  { code: "LBN", name: "Lebanon" },
  { code: "LSO", name: "Lesotho" },
  { code: "LBR", name: "Liberia" },
  { code: "LBY", name: "Libya" },
  { code: "LIE", name: "Liechtenstein" },
  { code: "LTU", name: "Lithuania" },
  { code: "LUX", name: "Luxembourg" },
  { code: "MAC", name: "Macao" },
  { code: "MDG", name: "Madagascar" },
  { code: "MWI", name: "Malawi" },
  { code: "MYS", name: "Malaysia" },
  { code: "MDV", name: "Maldives" },
  { code: "MLI", name: "Mali" },
  { code: "MLT", name: "Malta" },
  { code: "MHL", name: "Marshall Islands" },
  { code: "MTQ", name: "Martinique" },
  { code: "MRT", name: "Mauritania" },
  { code: "MUS", name: "Mauritius" },
  { code: "MYT", name: "Mayotte" },
  { code: "MEX", name: "Mexico" },
  { code: "FSM", name: "Micronesia" },
  { code: "MDA", name: "Moldova" },
  { code: "MCO", name: "Monaco" },
  { code: "MNG", name: "Mongolia" },
  { code: "MNE", name: "Montenegro" },
  { code: "MSR", name: "Montserrat" },
  { code: "MAR", name: "Morocco" },
  { code: "MOZ", name: "Mozambique" },
  { code: "MMR", name: "Myanmar" },
  { code: "NAM", name: "Namibia" },
  { code: "NRU", name: "Nauru" },
  { code: "NPL", name: "Nepal" },
  { code: "NLD", name: "Netherlands" },
  { code: "NCL", name: "New Caledonia" },
  { code: "NZL", name: "New Zealand" },
  { code: "NIC", name: "Nicaragua" },
  { code: "NER", name: "Niger" },
  { code: "NGA", name: "Nigeria" },
  { code: "NIU", name: "Niue" },
  { code: "NFK", name: "Norfolk Island" },
  { code: "PRK", name: "North Korea" },
  { code: "MKD", name: "North Macedonia" },
  { code: "MNP", name: "Northern Mariana Islands" },
  { code: "NOR", name: "Norway" },
  { code: "OMN", name: "Oman" },
  { code: "PAK", name: "Pakistan" },
  { code: "PLW", name: "Palau" },
  { code: "PSE", name: "Palestine" },
  { code: "PAN", name: "Panama" },
  { code: "PNG", name: "Papua New Guinea" },
  { code: "PRY", name: "Paraguay" },
  { code: "PER", name: "Peru" },
  { code: "PHL", name: "Philippines" },
  { code: "PCN", name: "Pitcairn" },
  { code: "POL", name: "Poland" },
  { code: "PRT", name: "Portugal" },
  { code: "PRI", name: "Puerto Rico" },
  { code: "QAT", name: "Qatar" },
  { code: "COG", name: "Republic of the Congo" },
  { code: "REU", name: "Réunion" },
  { code: "ROU", name: "Romania" },
  { code: "RUS", name: "Russia" },
  { code: "RWA", name: "Rwanda" },
  { code: "BLM", name: "Saint Barthélemy" },
  { code: "SHN", name: "Saint Helena, Ascension and Tristan da Cunha" },
  { code: "KNA", name: "Saint Kitts and Nevis" },
  { code: "LCA", name: "Saint Lucia" },
  { code: "MAF", name: "Saint Martin (French part)" },
  { code: "SPM", name: "Saint Pierre and Miquelon" },
  { code: "VCT", name: "Saint Vincent and the Grenadines" },
  { code: "WSM", name: "Samoa" },
  { code: "SMR", name: "San Marino" },
  { code: "STP", name: "Sao Tome and Principe" },
  { code: "SAU", name: "Saudi Arabia" },
  { code: "SEN", name: "Senegal" },
  { code: "SRB", name: "Serbia" },
  { code: "SYC", name: "Seychelles" },
  { code: "SLE", name: "Sierra Leone" },
  { code: "SGP", name: "Singapore" },
  { code: "SXM", name: "Sint Maarten (Dutch part)" },
  { code: "SVK", name: "Slovakia" },
  { code: "SVN", name: "Slovenia" },
  { code: "SLB", name: "Solomon Islands" },
  { code: "SOM", name: "Somalia" },
  { code: "ZAF", name: "South Africa" },
  { code: "SGS", name: "South Georgia and the South Sandwich Islands" },
  { code: "KOR", name: "South Korea" },
  { code: "SSD", name: "South Sudan" },
  { code: "ESP", name: "Spain" },
  { code: "LKA", name: "Sri Lanka" },
  { code: "SDN", name: "Sudan" },
  { code: "SUR", name: "Suriname" },
  { code: "SJM", name: "Svalbard and Jan Mayen" },
  { code: "SWE", name: "Sweden" },
  { code: "CHE", name: "Switzerland" },
  { code: "SYR", name: "Syria" },
  { code: "TWN", name: "Taiwan" },
  { code: "TJK", name: "Tajikistan" },
  { code: "TZA", name: "Tanzania" },
  { code: "THA", name: "Thailand" },
  { code: "TLS", name: "Timor-Leste" },
  { code: "TGO", name: "Togo" },
  { code: "TKL", name: "Tokelau" },
  { code: "TON", name: "Tonga" },
  { code: "TTO", name: "Trinidad and Tobago" },
  { code: "TUN", name: "Tunisia" },
  { code: "TUR", name: "Türkiye" },
  { code: "TKM", name: "Turkmenistan" },
  { code: "TCA", name: "Turks and Caicos Islands" },
  { code: "TUV", name: "Tuvalu" },
  { code: "UGA", name: "Uganda" },
  { code: "UKR", name: "Ukraine" },
  { code: "ARE", name: "United Arab Emirates" },
  { code: "GBR", name: "United Kingdom" },
  { code: "USA", name: "United States" },
  { code: "UMI", name: "United States Minor Outlying Islands" },
  { code: "VIR", name: "United States Virgin Islands" },
  { code: "URY", name: "Uruguay" },
  { code: "UZB", name: "Uzbekistan" },
  { code: "VUT", name: "Vanuatu" },
  { code: "VAT", name: "Vatican City" },
  { code: "VEN", name: "Venezuela" },
  { code: "VNM", name: "Vietnam" },
  { code: "WLF", name: "Wallis and Futuna" },
  { code: "ESH", name: "Western Sahara" },
  { code: "YEM", name: "Yemen" },
  { code: "ZMB", name: "Zambia" },
  { code: "ZWE", name: "Zimbabwe" },
] as const satisfies readonly NamedPlace[];

/** The 50 states of the United States and the District of Columbia, in the order of their names.
 *  Pinned to the server's `US_STATE_CODES` by the same test. */
export const US_STATES = [
  { code: "AL", name: "Alabama" },
  { code: "AK", name: "Alaska" },
  { code: "AZ", name: "Arizona" },
  { code: "AR", name: "Arkansas" },
  { code: "CA", name: "California" },
  { code: "CO", name: "Colorado" },
  { code: "CT", name: "Connecticut" },
  { code: "DE", name: "Delaware" },
  { code: "DC", name: "District of Columbia" },
  { code: "FL", name: "Florida" },
  { code: "GA", name: "Georgia" },
  { code: "HI", name: "Hawaii" },
  { code: "ID", name: "Idaho" },
  { code: "IL", name: "Illinois" },
  { code: "IN", name: "Indiana" },
  { code: "IA", name: "Iowa" },
  { code: "KS", name: "Kansas" },
  { code: "KY", name: "Kentucky" },
  { code: "LA", name: "Louisiana" },
  { code: "ME", name: "Maine" },
  { code: "MD", name: "Maryland" },
  { code: "MA", name: "Massachusetts" },
  { code: "MI", name: "Michigan" },
  { code: "MN", name: "Minnesota" },
  { code: "MS", name: "Mississippi" },
  { code: "MO", name: "Missouri" },
  { code: "MT", name: "Montana" },
  { code: "NE", name: "Nebraska" },
  { code: "NV", name: "Nevada" },
  { code: "NH", name: "New Hampshire" },
  { code: "NJ", name: "New Jersey" },
  { code: "NM", name: "New Mexico" },
  { code: "NY", name: "New York" },
  { code: "NC", name: "North Carolina" },
  { code: "ND", name: "North Dakota" },
  { code: "OH", name: "Ohio" },
  { code: "OK", name: "Oklahoma" },
  { code: "OR", name: "Oregon" },
  { code: "PA", name: "Pennsylvania" },
  { code: "RI", name: "Rhode Island" },
  { code: "SC", name: "South Carolina" },
  { code: "SD", name: "South Dakota" },
  { code: "TN", name: "Tennessee" },
  { code: "TX", name: "Texas" },
  { code: "UT", name: "Utah" },
  { code: "VT", name: "Vermont" },
  { code: "VA", name: "Virginia" },
  { code: "WA", name: "Washington" },
  { code: "WV", name: "West Virginia" },
  { code: "WI", name: "Wisconsin" },
  { code: "WY", name: "Wyoming" },
] as const satisfies readonly NamedPlace[];

/** The country select's value for a country typed by its code. */
export const OTHER_COUNTRY = "__other";

const COUNTRY_NAMES: ReadonlyMap<string, string> = new Map(
  RESIDENCE_COUNTRIES.map((c): [string, string] => [c.code, c.name]),
);
const STATE_NAMES: ReadonlyMap<string, string> = new Map(
  US_STATES.map((s): [string, string] => [s.code, s.name]),
);

/** A place in words, as the screen repeats it: "Texas, United States", "Spain". A code no list
 *  names is said as given, never guessed. */
export function placeInWords(country: string, region: string | null): string {
  const name = COUNTRY_NAMES.get(country) ?? country;
  if (region === null) return name;
  return `${STATE_NAMES.get(region) ?? region}, ${name}`;
}

/** The form's fields as the person left them: `country` a listed code, `OTHER_COUNTRY` or "";
 *  `other` the code typed for another country; `region` a state's code or "". */
export type ResidenceChoice = { country: string; other: string; region: string };

export const EMPTY_CHOICE: ResidenceChoice = { country: "", other: "", region: "" };

/** The country a choice names, upper case: the listed code, or the code typed for another
 *  country, trimmed. "" when none. */
export function choiceCountry(choice: ResidenceChoice): string {
  return choice.country === OTHER_COUNTRY ? choice.other.trim().toUpperCase() : choice.country;
}

/**
 * The place a choice adds up to, or null while it is not one the form can post: a country (three
 * letters, when typed); for `USA` a state, and for any other country none, whatever was left in
 * the state's field. Whether the code is assigned is the server's to say.
 */
export function chosenPlace(choice: ResidenceChoice): ResidencePlace | null {
  const country = choiceCountry(choice);
  if (!/^[A-Z]{3}$/.test(country)) return null;
  if (country !== "USA") return { country, region: null };
  return choice.region === "" ? null : { country, region: choice.region };
}

/** A place on record given back as a choice: a listed country as itself, any other code as
 *  another country, typed in. */
export function choiceOf(place: ResidencePlace | null): ResidenceChoice {
  if (place === null) return EMPTY_CHOICE;
  const region = place.region ?? "";
  return COUNTRY_NAMES.has(place.country)
    ? { country: place.country, other: "", region }
    : { country: OTHER_COUNTRY, other: place.country, region };
}

/** What is posted: the place, the version of the words shown, and the notice's version only where
 *  a notice was shown. */
export function declarationOf(
  place: ResidencePlace,
  wording: Pick<ResidenceWording, "version">,
  notice: Pick<GuardianNotice, "version"> | null,
): GuardianResidenceDeclaration {
  const body: GuardianResidenceDeclaration = {
    country: place.country,
    region: place.region,
    wordingVersion: wording.version,
  };
  if (notice !== null) body.guardianNoticeVersion = notice.version;
  return body;
}

/** What the step shows. */
export type ResidencePanel =
  /** Not asked, not read yet, a backend without the door, or the person not on record yet. */
  | { kind: "none" }
  | { kind: "unreadable" }
  | {
      kind: "form";
      wording: ResidenceWording;
      notice: GuardianNotice | null;
      /** The place given back: the current one, when it is confirmed or changed. */
      initial: ResidencePlace | null;
      /** An answer on record is confirmed again: a renewal of the identity check, or a new
       *  notice. */
      again: boolean;
    }
  | {
      kind: "answered";
      place: ResidencePlace;
      state: "served" | "held" | "not_served";
      /** The server's sentence, as served by the post of this visit; null once read back. */
      sentence: string | null;
      /** A held answer has no way forward, a change included. */
      canChange: boolean;
    };

const NONE: ResidencePanel = { kind: "none" };

function isNotFound(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

/**
 * The step, from what was read and what was posted on this visit:
 *  - nothing until the person is on record (the door asks for a real human first), while it is
 *    read, from a backend without the door (404), and where the server does not ask;
 *  - a failed read says so, with a retry;
 *  - the answer of this visit's post comes first, with its sentence as served;
 *  - else the declaration on record: none is the form; one made before a passed identity check,
 *    or under another notice, is the form again with its place given back; else its state;
 *  - "change" is the form with the current place, except for a held answer: no way forward.
 */
export function residencePanel(p: {
  accepted: boolean;
  data: GuardianResidenceView | undefined;
  error: unknown;
  posted: DeclaredResidenceAnswer | null;
  changing: boolean;
}): ResidencePanel {
  if (!p.accepted) return NONE;
  const data = p.data;
  if (data === undefined) return p.error && !isNotFound(p.error) ? { kind: "unreadable" } : NONE;
  if (!data.required || data.wording === null) return NONE;
  const form = (initial: ResidencePlace | null, again: boolean): ResidencePanel => ({
    kind: "form",
    wording: data.wording as ResidenceWording,
    notice: data.guardianNotice,
    initial,
    again,
  });

  const current = p.posted ?? data.declared;
  const place = current === null ? null : { country: current.country, region: current.region };
  const state =
    current === null ? null : !current.served ? "not_served" : current.held ? "held" : "served";
  if (p.changing && state !== "held") return form(place, false);

  if (p.posted !== null && place !== null && state !== null)
    return {
      kind: "answered",
      place,
      state,
      sentence: p.posted.sentence,
      canChange: state !== "held",
    };

  const d = data.declared;
  if (d === null || place === null || state === null) return form(null, false);
  if (state === "served" && (d.toConfirm || !d.noticeCurrent)) return form(place, true);
  return { kind: "answered", place, state, sentence: null, canChange: state !== "held" };
}

/**
 * Whether the human gate holds for where the Guardian lives: the server asks, and the answer on
 * record is none, one the beta does not serve, or one held for a check by hand. The doors refuse
 * each of them, so the person stays on the step that can answer. Unread, or a failed read, holds
 * nothing: the doors still refuse with their own sentence. An answer to confirm does not hold the
 * gate: only the identity check's start asks it.
 */
export function residenceBlocksGate(view: GuardianResidenceView | null | undefined): boolean {
  if (view?.required !== true || view.wording === null) return false;
  const d = view.declared;
  return d === null || !d.served || d.held;
}

/** A refused post, in words: the server's sentence as served, or the step's own line when no
 *  answer came back. */
export function residenceRefusalSentence(e: unknown): string {
  return e instanceof ApiError ? e.message : LEGAL_BODY_COPY.residence.noAnswer;
}
