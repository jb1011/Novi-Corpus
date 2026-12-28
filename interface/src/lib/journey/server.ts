/**
 * The one door between the journey's screens and a server.
 *
 * The screens know this interface and nothing behind it. Today one version exists, on sample data
 * (`sampleServer.ts`); the real one replaces it without touching a screen. What takes time is
 * started with one call and read with another, because the real answers come from Stripe, from
 * Wyoming, from the agent and from the chain, and the page may have been closed in between.
 *
 * Two things never go through this door: the words of the recovery kit (only the address made from
 * them does) and the founder's sign-in itself.
 */
import type { Permissions } from "./permissions";
import type { Account, CheckKey, FilingStage, PayMethod, SignInWay } from "./state";

/** What the founder prepared before paying. */
export type Draft = {
  agentName: string;
  agentDoes: string;
  permissions: Permissions;
  companyNames: readonly string[];
  companyPurpose: string;
  companyIndustry: string;
};

export type SignInResult =
  | { kind: "signedIn"; account: Account }
  /** The beta opens by invitation. What the founder made stays. */
  | { kind: "notInvited" };

export type CheckReading = "running" | "passed" | "failed";
export type PaymentReading =
  | { kind: "running" }
  | { kind: "paid"; reference: string }
  | { kind: "failed" };
export type FilingReading = { stage: FilingStage; name: string | null; number: string | null };
/** `expiresAt` is in milliseconds since 1970. The clock on the page is this one. */
export type AgentCode = { code: string; line: string; expiresAt: number };
export type LegalTextReading = { title: string; text: string; changed: readonly string[] };
export type ApprovalStage = "adopting" | "linking" | "creating" | "pointing" | "live";
export type ReadBack = { account: boolean; legalBody: boolean; identity: boolean };

export interface JourneyServer {
  /** `invitation` is the code a Face ID founder types; a founder's own wallet is on the list or not. */
  signIn(way: SignInWay, invitation: string): Promise<SignInResult>;
  saveDraft(draft: Draft): Promise<void>;

  startCheck(check: CheckKey): Promise<void>;
  readCheck(check: CheckKey): Promise<CheckReading>;

  keepKitAddress(address: string): Promise<void>;

  /** The Charter as it stands before the filing: complete but for the filed name and number. */
  readCharterPreview(draft: Draft): Promise<LegalTextReading>;
  openCheckout(method: PayMethod): Promise<{ checkout: string }>;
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
