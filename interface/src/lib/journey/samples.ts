/** Sample answers for the preview. They are given only when somebody asks for them in the preview
 *  controls: the product itself proposes nothing. */
import { filedNameOf } from "./company";
import { emptyPermissions, type Permissions } from "./permissions";
import type { Kit } from "./kit";
import type { Founder } from "./server";
import type { FounderWallet } from "./wallets";
import {
  CHECKS,
  SCREENS,
  applyEvent,
  newJourney,
  prefilled,
  type Account,
  type JourneyEvent,
  type JourneyState,
  type Screen,
} from "./state";
import { isDone } from "./steps";

export const SAMPLE = {
  agentName: "Atlas",
  agentDoes: "Books freight for small shippers",
  companyNames: ["Atlas Freight", "Atlas Shipping Desk", "Northline Freight"],
  companyPurpose: "Books freight for small shippers",
  companyIndustry: "Freight transportation",
  invitation: "SAMPLE-CODE",
  account: { way: "faceId", keptOn: "passwordManager", address: null },
  /** Said back to the founder as what the server knows of them. */
  founder: {
    name: "Sam Sample",
    place: { country: "ESP", region: null },
    email: "sam@example.com",
  },
  code: "246810",
  /** They say what they are, so nobody takes them for the words of a real kit. */
  kit: {
    words: "these twelve words are only a sample and they open nothing anywhere".split(" "),
    addresses: ["0x0000000000000000000000000000000000005a3e"],
  },
  wallet: "0x0000000000000000000000000000000000005a4d",
  /** The owner of an identity that the agent brings with it. */
  identityOwner: "0x0000000000000000000000000000000000007f7e",
  paidTo: "0x0000000000000000000000000000000000009b9e",
  signature: `0x${"5a".repeat(65)}`,
  reference: "SAMPLE-0001",
  filingNumber: "SAMPLE-2026-000000",
} as const satisfies {
  account: Account;
  companyNames: readonly [string, string, string];
  founder: Founder;
  kit: Kit;
  [key: string]: unknown;
};

export function samplePermissions(): Permissions {
  const permissions = emptyPermissions();
  const line = (perAct: string, per30Days = "") => ({
    allowed: true,
    perAct,
    per30Days,
    above: "guardian_signature" as const,
  });
  return {
    ...permissions,
    acts: {
      ...permissions.acts,
      provideServices: line("1000"),
      acceptEngagement: line("1000"),
      issueInvoice: line("5000"),
      receivePayment: { allowed: true, perAct: "", per30Days: "", above: "" },
      buy: line("300", "2000"),
    },
  };
}

/** Where the preview forms companies. Which places are open is not decided. */
export const SAMPLE_SERVED: readonly string[] = ["USA", "ESP", "FRA"];

/** Labels of the filing service's own list, which has 821. The product serves the whole list. */
export const SAMPLE_INDUSTRIES: readonly string[] = [
  "Accounting",
  "Advertising",
  "Art and design",
  "Business consulting",
  "Call center",
  "Coaching and consulting",
  "Courier service",
  "Customer service",
  "Cyber security consulting",
  "Data analysis",
  "Data processing",
  "Data science",
  "Digital marketing",
  "Education and training",
  "Financial consulting",
  "Freight",
  "Freight broker",
  "Freight transportation",
  "Graphic design",
  "Human resources consulting",
  "Insurance agency",
  "Internet sales",
  "Legal services business",
  "Management consulting",
  "Marketing",
  "Online marketplace",
  "Payroll service",
  "Procurement consulting",
  "Publishing",
  "Real estate agent",
  "Research",
  "Sales consulting",
  "Scientific research",
  "Software",
  "Software consulting",
  "Software development",
  "Tax preparation",
  "Technology consulting",
  "Travel agency",
  "Warehousing",
  "Web design",
];

/** Three wallets a founder might hold. The last one is on no list. */
export const SAMPLE_WALLETS: readonly (FounderWallet & { address: string; invited: boolean })[] = [
  {
    id: "one",
    name: "Sample wallet",
    address: "0x0000000000000000000000000000000000001a1e",
    invited: true,
  },
  {
    id: "two",
    name: "Another sample wallet",
    address: "0x0000000000000000000000000000000000002b2e",
    invited: true,
  },
  {
    id: "three",
    name: "A sample wallet with no invitation",
    address: "0x0000000000000000000000000000000000003c3e",
    invited: false,
  },
];

/** What answers each screen, in order. */
const ANSWERS: Partial<Record<Screen, readonly JourneyEvent[]>> = {
  name: [{ type: "agentName", value: SAMPLE.agentName }],
  does: [{ type: "agentDoes", value: SAMPLE.agentDoes }],
  may: [{ type: "permissions", value: samplePermissions() }],
  save: [{ type: "signedIn", account: SAMPLE.account }],
  hasCompany: [{ type: "companyKind", value: "new" }],
  companyName: [{ type: "companyNames", value: SAMPLE.companyNames }],
  companyDoes: [
    { type: "companyDoes", purpose: SAMPLE.companyPurpose, industry: SAMPLE.companyIndustry },
  ],
  built: [{ type: "signedIn", account: SAMPLE.account }],
  ...Object.fromEntries(
    CHECKS.map((check) => [check, [{ type: "check", check, result: "passed" }]]),
  ),
  reach: [
    { type: "check", check: "reach", result: "passed" },
    { type: "taxNumber", value: "form" },
  ],
  kit: [{ type: "kitKept" }],
  review: [{ type: "charterRead" }, { type: "payMethod", value: "card" }],
  checkout: [{ type: "paid", reference: SAMPLE.reference }],
  wait: [
    { type: "agentAnswered", wallet: SAMPLE.wallet, identityOwner: null, written: false },
    { type: "walletWritten" },
    {
      type: "filing",
      stage: "filed",
      name: filedNameOf(SAMPLE.companyNames[0]),
      number: SAMPLE.filingNumber,
    },
  ],
  sign: [{ type: "finalCharterRead" }, { type: "presenceConfirmed" }, { type: "live" }],
};

/** The answers a screen takes from the founder alone, with no server in between. */
export function sampleAnswer(screen: Screen): readonly JourneyEvent[] {
  return ANSWERS[screen] ?? [];
}

/** A journey opened on `screen`, with a sample answer to everything before it that `from` leaves
 *  open. */
export function journeyAt(screen: Screen, from: JourneyState = newJourney()): JourneyState {
  const state = SCREENS.slice(0, SCREENS.indexOf(screen)).reduce(
    (soFar, earlier) =>
      isDone(soFar, earlier) ? soFar : sampleAnswer(earlier).reduce(applyEvent, soFar),
    from,
  );
  return prefilled({ ...state, screen });
}

/** What the founder typed on the screens before `screen`, for a jump that keeps it. */
const TYPED_ON: Partial<Record<Screen, readonly (keyof JourneyState)[]>> = {
  name: ["agentName"],
  does: ["agentDoes"],
  may: ["permissions"],
  save: ["account"],
  hasCompany: ["companyKind"],
  companyName: ["companyNames"],
  companyDoes: ["companyPurpose", "companyIndustry"],
};
export function typedBefore(screen: Screen, state: JourneyState): JourneyState {
  const kept = SCREENS.slice(0, SCREENS.indexOf(screen))
    .flatMap((earlier) => TYPED_ON[earlier] ?? [])
    .map((field) => [field, state[field]]);
  return { ...newJourney(), ...Object.fromEntries(kept) };
}
