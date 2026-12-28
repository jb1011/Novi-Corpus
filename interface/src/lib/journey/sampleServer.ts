/**
 * The sample version of the journey's server: it answers from memory, after a short wait, and
 * reaches nothing. `controls` are the preview's: what Stripe, Wyoming and the agent do on their own
 * in the product, somebody has to do by hand here.
 */
import { filedNameOf } from "./company";
import { SAMPLE } from "./samples";
import type { ApprovalStage, JourneyServer } from "./server";
import type { CheckKey, FilingStage, JourneyState } from "./state";

/** What the outside world has done so far. */
type World = {
  filing: FilingStage;
  firstName: string;
  agentAnswered: boolean;
  approval: number;
};

const APPROVAL: readonly ApprovalStage[] = ["adopting", "linking", "creating", "pointing", "live"];
const CODE_MINUTES = 15;

export type SampleControls = {
  setNextCheck(passes: boolean): void;
  setNextPayment(passes: boolean): void;
  agentAnswers(): void;
  wyomingFiles(): void;
  /** Puts the world where a journey says it is: after a reload or a jump. */
  match(state: JourneyState): void;
};

export function createSampleServer(
  state: JourneyState,
  {
    wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
    now = () => Date.now(),
  } = {},
): { server: JourneyServer; controls: SampleControls } {
  const worldOf = (from: JourneyState): World => ({
    filing: from.filing,
    firstName: from.companyNames[0],
    agentAnswered: from.agentWallet !== null,
    approval: 0,
  });
  let world = worldOf(state);
  let nextCheckPasses = true;
  let nextPaymentPasses = true;
  const running = new Map<CheckKey, boolean>();
  const sampleText = (title: string, changed: readonly string[]) => ({
    title,
    text: "Sample text for this preview. It is not the real text and binds nobody.",
    changed,
  });

  const server: JourneyServer = {
    async signIn(way, invitation) {
      await wait(900);
      if (way === "faceId" && invitation.trim() === "") return { kind: "notInvited" };
      return {
        kind: "signedIn",
        account: { way, keptOn: way === "faceId" ? "passwordManager" : null },
      };
    },
    async saveDraft(draft) {
      await wait(200);
      world = { ...world, firstName: draft.companyNames[0] ?? "" };
    },
    async startCheck(check) {
      running.set(check, nextCheckPasses);
      await wait(200);
    },
    async readCheck(check) {
      const passes = running.get(check);
      if (passes === undefined) return "running";
      await wait(700);
      running.delete(check);
      return passes ? "passed" : "failed";
    },
    async keepKitAddress() {
      await wait(300);
    },
    async readCharterPreview() {
      await wait(300);
      return sampleText("The Charter of the legal body, as a preview", []);
    },
    async openCheckout() {
      await wait(300);
      return { checkout: SAMPLE.reference };
    },
    async readPayment(checkout) {
      await wait(700);
      if (!nextPaymentPasses) return { kind: "failed" };
      world = { ...world, filing: "inProgress" };
      return { kind: "paid", reference: checkout };
    },
    async readFiling() {
      const filed = world.filing === "filed" || world.filing === "complete";
      return {
        stage: world.filing,
        name: filed ? filedNameOf(world.firstName || SAMPLE.companyNames[0]) : null,
        number: filed ? SAMPLE.filingNumber : null,
      };
    },
    async issueAgentCode() {
      await wait(200);
      return {
        code: "SAMP-LEXX",
        line: "novi connect SAMP-LEXX",
        expiresAt: now() + CODE_MINUTES * 60_000,
      };
    },
    async readAgentAnswer() {
      return world.agentAnswered ? { wallet: SAMPLE.wallet } : null;
    },
    async writeAgentWallet() {
      await wait(900);
    },
    async freezeCharter() {
      await wait(300);
      return sampleText("The Charter, final text", ["The company's name and filing number"]);
    },
    async confirmPresence() {
      await wait(700);
    },
    async startApproval() {
      world = { ...world, approval: 0 };
      await wait(300);
    },
    async readApproval() {
      await wait(450);
      const stage = APPROVAL[Math.min(world.approval, APPROVAL.length - 1)];
      world = { ...world, approval: world.approval + 1 };
      return stage;
    },
    async readBack() {
      await wait(300);
      return { account: true, legalBody: true, identity: true };
    },
  };

  const controls: SampleControls = {
    setNextCheck(passes) {
      nextCheckPasses = passes;
    },
    setNextPayment(passes) {
      nextPaymentPasses = passes;
    },
    agentAnswers() {
      world = { ...world, agentAnswered: true };
    },
    wyomingFiles() {
      world = { ...world, filing: "filed" };
    },
    match(next) {
      world = worldOf(next);
      running.clear();
    },
  };
  return { server, controls };
}
