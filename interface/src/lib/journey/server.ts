/**
 * The one door between the journey's screens and a server.
 *
 * The screens know this interface and nothing behind it. Today one version exists, on sample data
 * (`sampleServer.ts`); the real one replaces it without touching a screen. What takes time is
 * started with one call and read with another, because the real answers come from Stripe, from
 * Wyoming, from the agent and from the chain, and the page may have been closed in between.
 *
 * Two things never go through this door: the words of the recovery kit (only the addresses made from
 * them do) and the founder's sign-in itself.
 */
import type { ResidencePlace } from "@/lib/legalBody/residence";
import type { AddressSuggestion, CodeWay, ContactSent, PostalAddress } from "./contact";
import type { Permissions } from "./permissions";
import type { Account, FilingStage, JourneyState, PayMethod } from "./state";

/** What the founder prepared before paying. */
export type Draft = {
  agentName: string;
  agentDoes: string;
  permissions: Permissions;
  companyNames: readonly string[];
  companyPurpose: string;
  companyIndustry: string;
};

export const draftOf = (state: JourneyState): Draft => ({
  agentName: state.agentName,
  agentDoes: state.agentDoes,
  permissions: state.permissions,
  companyNames: state.companyNames,
  companyPurpose: state.companyPurpose,
  companyIndustry: state.companyIndustry,
});

/** A Face ID founder types an invitation code. A founder's own wallet types none: its address is
 *  on the list or it is not. */
export type SignInRequest =
  | { way: "faceId"; invitation: string }
  | { way: "wallet"; address: string };
export type SignInResult =
  | { kind: "signedIn"; account: Account }
  /** The beta opens by invitation. What the founder made stays. */
  | { kind: "notInvited" }
  /** The founder closed the device's or the wallet's own window. */
  | { kind: "cancelled" };

/** The two checks that somebody else makes: the World App, and Stripe. */
export type OutsideCheck = "person" | "identity";
export type CheckReading = "running" | "passed" | "failed";
/** The same request twice: what the square code says, and the code to type in the World App. */
export type PersonRequest = { link: string; code: string };
/** What the server knows of the founder, to say it back to them. It is never kept in the browser. */
export type Founder = { name: string | null; place: ResidencePlace | null; email: string | null };

/** `page` is Stripe's own page, for a card. */
export type Checkout = { checkout: string; page: string | null };
export type PaymentProblem = "refused" | "closed" | "funds" | "late";
export type PaymentReading =
  | { kind: "running" }
  | { kind: "paid"; reference: string }
  | { kind: "failed"; why: PaymentProblem };
export type FilingReading = { stage: FilingStage; name: string | null; number: string | null };
/** `expiresAt` is in milliseconds since 1970. The clock on the page is this one. */
export type AgentCode = { code: string; line: string; expiresAt: number };
export type LegalTextReading = { title: string; text: string; changed: readonly string[] };
export type ApprovalStage = "adopting" | "linking" | "creating" | "pointing" | "live";
export type ReadBack = { account: boolean; legalBody: boolean; identity: boolean };

export interface JourneyServer {
  signIn(request: SignInRequest): Promise<SignInResult>;
  saveDraft(draft: Draft): Promise<void>;
  /** The industries a company can be filed under, as the filing service names them. */
  readIndustries(): Promise<readonly string[]>;

  askPerson(): Promise<PersonRequest>;
  /** Whether we can form a company for a resident of this place. */
  declareResidence(place: ResidencePlace): Promise<"served" | "notServed">;
  /** Opens a check of the founder's document at Stripe, on Stripe's own page. */
  openIdentityCheck(): Promise<{ page: string }>;
  readCheck(check: OutsideCheck): Promise<CheckReading>;
  /** Sends a code to an email address or a phone. */
  sendCode(way: CodeWay, to: string): Promise<void>;
  /** Whether it is the code that was sent. */
  checkCode(way: CodeWay, code: string): Promise<boolean>;
  /** Real addresses of one country that go on from what is typed. An address service answers, through
   *  our server: it sees what is typed and not who types it. */
  suggestAddresses(typed: string, place: ResidencePlace): Promise<readonly AddressSuggestion[]>;
  /** The whole address behind a line of that list. */
  readAddress(id: string): Promise<PostalAddress>;
  /** The address, and the Social Security number when it is given. Both codes come first. */
  keepContact(contact: ContactSent): Promise<void>;
  readFounder(): Promise<Founder>;

  keepKitAddresses(addresses: readonly string[]): Promise<void>;

  /** The Charter as it stands before the filing: complete but for the filed name and number. */
  readCharterPreview(draft: Draft): Promise<LegalTextReading>;
  openCheckout(method: PayMethod): Promise<Checkout>;
  readPayment(checkout: string): Promise<PaymentReading>;

  readFiling(): Promise<FilingReading>;
  issueAgentCode(): Promise<AgentCode>;
  /** The wallet the agent proved, or null while it has not answered. */
  readAgentAnswer(): Promise<{ wallet: string } | null>;
  writeAgentWallet(): Promise<void>;

  /** The final text, with what changed since the preview. */
  freezeCharter(): Promise<LegalTextReading>;
  confirmPresence(): Promise<void>;
  startApproval(): Promise<void>;
  readApproval(): Promise<ApprovalStage>;
  readBack(): Promise<ReadBack>;
}
