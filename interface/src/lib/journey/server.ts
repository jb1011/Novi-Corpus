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
import type { SignedStage } from "./approval";
import type { AddressSuggestion, CodeWay, PostalAddress } from "./contact";
import type { Permissions } from "./permissions";
import type {
  Account,
  FilingStage,
  JourneyState,
  OurCheck,
  PayMethod,
  RefusedFor,
  Way,
} from "./state";
import { ownsCompany } from "./state";
import type { FounderCompany } from "./ways";

/** What the founder prepared before paying. */
export type Draft = {
  way: Way;
  agentName: string;
  agentDoes: string;
  permissions: Permissions;
  companyNames: readonly string[];
  companyPurpose: string;
  companyIndustry: string;
  /** The company they already have, in the place of the three names. */
  ownCompany: { name: string; number: string } | null;
};

export const draftOf = (state: JourneyState): Draft => ({
  way: state.way,
  agentName: state.agentName,
  agentDoes: state.agentDoes,
  permissions: state.permissions,
  companyNames: state.companyNames,
  companyPurpose: state.companyPurpose,
  companyIndustry: state.companyIndustry,
  ownCompany: ownsCompany(state) ? state.ownCompany : null,
});

/** A Face ID founder types an invitation code. A founder's own wallet types none: its address is
 *  on the list or it is not. */
export type SignInRequest =
  | { way: "faceId"; invitation: string }
  | { way: "wallet"; address: string };
/** `known`: this account has been through the checks and the kit, for a company it made before. */
export type SignInResult =
  | { kind: "signedIn"; account: Account; known: boolean }
  /** The beta opens by invitation. What the founder made stays. */
  | { kind: "notInvited" }
  /** The founder closed the device's or the wallet's own window. */
  | { kind: "cancelled" };

/** The same founder, again: no invitation, and no new account. */
export type SignBackIn = { way: "faceId" } | { way: "wallet"; address: string };
export type SignBackInResult =
  | { kind: "signedIn"; account: Account }
  | { kind: "noAccount" }
  | { kind: "cancelled" };
/** What an account has: a journey that is not finished, if there is one, and its companies. */
export type Mine = { open: JourneyState | null; companies: readonly FounderCompany[] };

/** Our own check of a company the founder already has. */
export type OurCheckReading = {
  kind: Exclude<OurCheck, "none">;
  why: RefusedFor | null;
};

/** The checks that somebody else makes: the World App, for one person at the start and for the
 *  founder's presence before the last approval, and Stripe. */
export type OutsideCheck = "person" | "identity" | "presence";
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
/** `refusedNames`: every name Wyoming has refused for this company so far. */
export type FilingReading = {
  stage: FilingStage;
  name: string | null;
  number: string | null;
  refusedNames: readonly string[];
};
/** `line` is what the founder gives to their agent. `expiresAt` is in milliseconds since 1970: the
 *  clock on the page is this one. */
export type AgentCode = { code: string; line: string; expiresAt: number };
/** The wallet the agent proved. Its proof holds until `expiresAt`. An identity the agent brought may
 *  belong to another wallet (`identityOwner`) and name its own already (`written`). */
export type AgentAnswer = {
  wallet: string;
  identityOwner: string | null;
  written: boolean;
  expiresAt: number;
};
export type LegalTextReading = { title: string; text: string; changed: readonly string[] };
/** The final text, held for the founder. `noticeSent`: the email that says so has left. */
export type FinalCharter = LegalTextReading & { noticeSent: boolean };
export type ApprovalStage = "adopting" | "linking" | "creating" | "pointing" | "live";
export type ReadBack = { account: boolean; legalBody: boolean; identity: boolean };

export interface JourneyServer {
  signIn(request: SignInRequest): Promise<SignInResult>;
  signBackIn(request: SignBackIn): Promise<SignBackInResult>;
  readMine(): Promise<Mine>;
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
  /** Where the founder lives. Both codes come first. */
  keepContact(address: PostalAddress): Promise<void>;
  readFounder(): Promise<Founder>;

  /** What the founder approves about their kit, word for word. */
  readKitStatement(): Promise<string>;
  /** The addresses made from the kit's words, with the founder's approval of them. */
  keepKitAddresses(addresses: readonly string[], approval: string): Promise<void>;

  /** The document that shows a company is the founder's. It goes through once. */
  keepProof(document: Blob): Promise<void>;
  /** The declaration that the founder may act for the company they already have. */
  readDeclaration(draft: Draft): Promise<LegalTextReading>;
  /** The declaration signed. Our check of the company starts with it. */
  sendDeclaration(signature: string): Promise<void>;
  readOurCheck(): Promise<OurCheckReading>;

  /** The Charter as it stands before the filing: complete but for the filed name and number. */
  readCharterPreview(draft: Draft): Promise<LegalTextReading>;
  /** The Social Security number of a founder in the United States. It goes through once. */
  keepSocialSecurity(number: string): Promise<void>;
  openCheckout(method: PayMethod): Promise<Checkout>;
  readPayment(checkout: string): Promise<PaymentReading>;

  readFiling(): Promise<FilingReading>;
  /** Three other names, after a refusal. There is no second payment. */
  fileAgain(names: readonly string[]): Promise<void>;
  /** Whether the form for the company's tax number is signed. */
  readTaxForm(): Promise<"notYet" | "signed">;
  issueAgentCode(): Promise<AgentCode>;
  /** What the agent proved, or null while it has not answered or its proof has run out. */
  readAgentAnswer(): Promise<AgentAnswer | null>;
  /** Asks an agent that has answered once for a new proof. The founder does nothing. */
  askAgentAgain(): Promise<void>;
  /** The message the agent's wallet signs when the founder carries it by hand. */
  readHandMessage(wallet: string): Promise<{ text: string; expiresAt: number }>;
  /** The same answer as an agent gives, or null when the signature is not that wallet's over that
   *  message. */
  answerByHand(wallet: string, signature: string): Promise<AgentAnswer | null>;
  /** Writes the agent's wallet on its identity, with the founder's approval. */
  writeAgentWallet(approval: string): Promise<void>;

  /** The final text, with what changed since the preview. It is held for 24 hours from the first
   *  time it is asked for, and that first time sends the notice by email. */
  freezeCharter(draft: Draft): Promise<FinalCharter>;
  /** A request for the World App, answered under `readCheck("presence")`. */
  askPresence(): Promise<PersonRequest>;
  /** Opens the last approval, or goes on with one that was left. It waits ten minutes. */
  startApproval(): Promise<void>;
  /** The signature of one prompt, for the parts it covers. */
  giveApproval(stages: readonly SignedStage[], signature: string): Promise<void>;
  /** The part it is at. A part that waits for a signature stays until it comes. */
  readApproval(): Promise<ApprovalStage>;
  readBack(): Promise<ReadBack>;
  /** The one wallet the agent's invoices are paid to, with the founder's approval. */
  declarePaidTo(wallet: string, approval: string): Promise<void>;
}

/** What of the agent's answer is a fact of the journey. Its clock is only the page's. */
export const agentSays = ({ wallet, identityOwner, written }: AgentAnswer) => ({
  wallet,
  identityOwner,
  written,
});
