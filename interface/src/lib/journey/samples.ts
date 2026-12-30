/** Sample answers for the preview. They are given only when somebody asks for them in the preview
 *  controls: the product itself proposes nothing. */
import { filedNameOf } from "./company";
import { emptyPermissions, type Permissions } from "./permissions";
import type { Kit } from "./kit";
import type { Founder, Mine } from "./server";
import type { SampleReturn } from "./sampleServer";
import type { FounderWallet } from "./wallets";
import {
  CHECKS,
  applyEvent,
  newJourney,
  ownsCompany,
  prefilled,
  type Account,
  type JourneyEvent,
  type JourneyState,
  type Screen,
} from "./state";
import { isDone, screensOf } from "./steps";
import { oneMoreAgent, oneMoreCompany, type FounderCompany } from "./ways";

export const SAMPLE = {
  agentName: "Atlas",
  agentDoes: "Books freight for small shippers",
  companyNames: ["Atlas Freight", "Atlas Shipping Desk", "Northline Freight"],
  companyPurpose: "Books freight for small shippers",
  companyIndustry: "Freight transportation",
  /** The agent that comes after the first. */
  secondAgent: { name: "Juno", does: "Answers support tickets" },
  secondCompanyNames: ["Juno Support", "Juno Help Desk", "Northline Support"],
  ownCompany: { name: "Atlas Freight LLC", number: "SAMPLE-2024-000000" },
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
  secondCompanyNames: readonly [string, string, string];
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

/** What answers each screen. */
const ANSWERS: Partial<Record<Screen, readonly JourneyEvent[]>> = {
  name: [{ type: "agentName", value: SAMPLE.agentName }],
  does: [{ type: "agentDoes", value: SAMPLE.agentDoes }],
  may: [{ type: "permissions", value: samplePermissions() }],
  save: [{ type: "signedIn", account: SAMPLE.account, known: false }],
  hasCompany: [{ type: "companyKind", value: "new" }],
  ownCompany: [
    { type: "ownCompany", ...SAMPLE.ownCompany },
    { type: "proof", given: true },
  ],
  companyName: [{ type: "companyNames", value: SAMPLE.companyNames }],
  companyDoes: [
    { type: "companyDoes", purpose: SAMPLE.companyPurpose, industry: SAMPLE.companyIndustry },
  ],
  built: [{ type: "signedIn", account: SAMPLE.account, known: false }],
  ...Object.fromEntries(
    CHECKS.map((check) => [check, [{ type: "check", check, result: "passed" }]]),
  ),
  reach: [
    { type: "check", check: "reach", result: "passed" },
    { type: "taxNumber", value: "form" },
  ],
  kit: [{ type: "kitKept" }],
  review: [{ type: "charterRead" }, { type: "payMethod", value: "card" }],
  ourCheck: [{ type: "ourCheck", result: "accepted" }],
  checkout: [{ type: "paid", reference: SAMPLE.reference }],
  connect: [
    { type: "agentAnswered", wallet: SAMPLE.wallet, identityOwner: null, written: false },
    { type: "walletWritten" },
  ],
  sign: [{ type: "finalCharterRead" }, { type: "presenceConfirmed" }, { type: "live" }],
};

/** The company a founder who has been here before already has. */
export const SAMPLE_COMPANY: FounderCompany = {
  name: filedNameOf(SAMPLE.companyNames[0]),
  number: SAMPLE.filingNumber,
  agents: [SAMPLE.agentName],
};

/** Wyoming files the first of the founder's names. */
const filed = ({ companyNames: [first] }: JourneyState): JourneyEvent => ({
  type: "filing",
  stage: "filed",
  name: first.trim() === "" ? SAMPLE_COMPANY.name : filedNameOf(first),
  number: SAMPLE.filingNumber,
  refusedNames: [],
});
const DECLARED: readonly JourneyEvent[] = [
  { type: "charterRead" },
  { type: "declarationRead" },
  { type: "declared" },
];
/** The answers of a founder who has an agent and a company already. */
const AGAIN: Partial<Record<Screen, readonly JourneyEvent[]>> = {
  name: [{ type: "agentName", value: SAMPLE.secondAgent.name }],
  does: [{ type: "agentDoes", value: SAMPLE.secondAgent.does }],
  companyName: [{ type: "companyNames", value: SAMPLE.secondCompanyNames }],
  companyDoes: [{ type: "companyDoes", purpose: SAMPLE.secondAgent.does, industry: "Call center" }],
};

/** The answers a screen takes from the founder alone, with no server in between. On the wait, what
 *  the agent and Wyoming do as well. */
export function sampleAnswer(screen: Screen, state: JourneyState): readonly JourneyEvent[] {
  if (screen === "wait")
    return state.way === "companyFirst" ? [filed(state)] : [...ANSWERS.connect!, filed(state)];
  if (screen === "review" && ownsCompany(state)) return DECLARED;
  return (state.known ? AGAIN[screen] : undefined) ?? ANSWERS[screen] ?? [];
}

/** The five ways through that the preview opens. */
export const WAYS_THROUGH = ["first", "agentLater", "own", "moreCompany", "moreAgent"] as const;
export type WayThrough = (typeof WAYS_THROUGH)[number];

export function wayThrough(state: JourneyState): WayThrough {
  if (state.way === "agentOnly") return "moreAgent";
  if (state.way === "companyFirst") return "agentLater";
  if (ownsCompany(state)) return "own";
  return state.known ? "moreCompany" : "first";
}

/** Where each of them begins. */
export function startOf(way: WayThrough): JourneyState {
  const founder = { account: SAMPLE.account, taxNumber: "form" } as const;
  switch (way) {
    case "first":
      return newJourney();
    case "agentLater":
      return { ...newJourney(), way: "companyFirst", screen: "companyName" };
    case "own":
      return { ...newJourney(), companyKind: "existing" };
    case "moreCompany":
      return oneMoreCompany(founder);
    case "moreAgent":
      return oneMoreAgent(founder, SAMPLE_COMPANY);
  }
}

/** The way that has a screen the main line has not. */
const ONLY_ON: Partial<Record<Screen, WayThrough>> = {
  ownCompany: "own",
  ourCheck: "own",
  filed: "agentLater",
  connect: "moreAgent",
};

/** A journey opened on `screen`, with a sample answer to everything before it that `from` leaves
 *  open. */
export function journeyAt(
  screen: Screen,
  from: JourneyState = startOf(ONLY_ON[screen] ?? "first"),
): JourneyState {
  const screens = screensOf(from);
  const state = screens
    .slice(0, Math.max(0, screens.indexOf(screen)))
    .reduce(
      (soFar, earlier) =>
        isDone(soFar, earlier) ? soFar : sampleAnswer(earlier, soFar).reduce(applyEvent, soFar),
      from,
    );
  return prefilled({ ...state, screen });
}

/** What the server holds for a founder who signs in again. */
export function sampleReturn(what: SampleReturn): Mine {
  const open = (state: JourneyState, ...events: JourneyEvent[]): Mine => ({
    open: events.reduce(applyEvent, state),
    companies: [],
  });
  switch (what) {
    case "draft":
      return open(journeyAt("person"));
    case "names":
      return open(journeyAt("wait"), {
        type: "filing",
        stage: "refused",
        name: null,
        number: null,
        refusedNames: SAMPLE.companyNames,
      });
    case "filed":
      return open(journeyAt("sign"));
    case "accepted":
      return open(journeyAt("checkout", startOf("own")));
    case "refused":
      return open(journeyAt("ourCheck"), {
        type: "ourCheck",
        result: "refused",
        why: "control_not_shown",
      });
    case "done":
      return { open: null, companies: [SAMPLE_COMPANY] };
  }
}

/** What the founder typed on the screens before `screen`, for a jump that keeps it. */
const TYPED_ON: Partial<Record<Screen, readonly (keyof JourneyState)[]>> = {
  name: ["agentName"],
  does: ["agentDoes"],
  may: ["permissions"],
  save: ["account"],
  companyName: ["companyNames"],
  companyDoes: ["companyPurpose", "companyIndustry"],
  ownCompany: ["ownCompany"],
};
export function typedBefore(screen: Screen, state: JourneyState): JourneyState {
  const screens = screensOf(state);
  const kept = screens
    .slice(0, Math.max(0, screens.indexOf(screen)))
    .flatMap((earlier) => TYPED_ON[earlier] ?? [])
    .map((field) => [field, state[field]]);
  return { ...startOf(wayThrough(state)), ...Object.fromEntries(kept) };
}
