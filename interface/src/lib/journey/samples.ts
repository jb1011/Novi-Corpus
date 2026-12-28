/** Sample answers for the preview. They are given only when somebody asks for them in the preview
 *  controls: the product itself proposes nothing. */
import { filedNameOf } from "./company";
import { emptyPermissions, type Permissions } from "./permissions";
import {
  CHECKS,
  SCREENS,
  applyEvent,
  newJourney,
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
  companyIndustry: "Freight transportation arrangement",
  invitation: "SAMPLE-CODE",
  account: { way: "faceId", keptOn: "passwordManager" },
  kitAddress: "0x0000000000000000000000000000000000005a3e",
  wallet: "0x0000000000000000000000000000000000005a4d",
  reference: "SAMPLE-0001",
  filingNumber: "SAMPLE-2026-000000",
} as const satisfies {
  account: Account;
  companyNames: readonly [string, string, string];
  [key: string]: unknown;
};

export function samplePermissions(): Permissions {
  const permissions = emptyPermissions();
  return {
    acts: {
      ...permissions.acts,
      provideServices: true,
      acceptEngagement: true,
      issueInvoice: true,
      receivePayment: true,
      buy: true,
    },
    perAct: "500",
    per30Days: "2000",
    above: "guardian_signature",
  };
}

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
  kit: [{ type: "kitKept" }],
  review: [{ type: "charterRead" }],
  checkout: [{ type: "paid", reference: SAMPLE.reference }],
  wait: [
    { type: "agentAnswered", wallet: SAMPLE.wallet },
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
  return { ...state, screen };
}
