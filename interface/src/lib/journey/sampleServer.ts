/**
 * The sample version of the journey's server: it answers from memory, after a short wait, and
 * reaches nothing. `controls` are the preview's: what Stripe, Wyoming and the agent do on their own
 * in the product, somebody has to do by hand here.
 */
import { filedNameOf } from "./company";
import { CODE_LENGTH } from "./contact";
import type { KitMaker } from "./kit";
import { sampleAddresses } from "./sampleAddresses";
import { sampleCharter } from "./sampleCharter";
import { SAMPLE, SAMPLE_INDUSTRIES, SAMPLE_SERVED, SAMPLE_WALLETS } from "./samples";
import type { ApprovalStage, CheckReading, Founder, JourneyServer, OutsideCheck, PaymentReading } from "./server";
import type { FounderWallets } from "./wallets";
import type { FilingStage, JourneyState, PayMethod } from "./state";

/** What the outside world has done so far. */
type World = {
  filing: FilingStage;
  firstName: string;
  founder: Founder;
  agentAnswered: boolean;
  approval: number;
};

const APPROVAL: readonly ApprovalStage[] = ["adopting", "linking", "creating", "pointing", "live"];
const CODE_MINUTES = 15;

/** How the next sign-in goes. `oneDevice` is a sign-in that is kept on this device only. */
export const SIGN_INS = ["works", "oneDevice", "notInvited", "cancelled"] as const;
export type SampleSignIn = (typeof SIGN_INS)[number];

/** How the next payment goes. */
export const PAYMENTS = ["works", "refused", "closed", "late"] as const;
export type SamplePayment = (typeof PAYMENTS)[number];

export type SampleControls = {
  setNextSignIn(how: SampleSignIn): void;
  setNextCheck(passes: boolean): void;
  setNextPayment(how: SamplePayment): void;
  /** Whether the address service answers. */
  setAddresses(answer: boolean): void;
  /** The World App or Stripe has finished with the founder. */
  checkAnswers(check: OutsideCheck): void;
  /** Stripe's payment page is finished, or closed. */
  cardPays(pays: boolean): void;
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
): { server: JourneyServer; wallets: FounderWallets; kits: KitMaker; controls: SampleControls } {
  /** What the founder typed is gone after a reload: the browser keeps none of it. Their name was
   *  never typed, so it is still known. */
  const worldOf = (from: JourneyState, founder?: Founder): World => ({
    filing: from.filing,
    firstName: from.companyNames[0],
    founder: {
      name: from.checks.identity === "passed" ? SAMPLE.founder.name : null,
      place: from.checks.residence === "passed" ? (founder?.place ?? null) : null,
      email: from.checks.reach === "passed" ? (founder?.email ?? null) : null,
    },
    agentAnswered: from.agentWallet !== null,
    approval: 0,
  });
  let world = worldOf(state);
  let nextSignIn: SampleSignIn = "works";
  let nextCheckPasses = true;
  let nextPayment: SamplePayment = "works";
  let addressesAnswer = true;
  let suggested: ReturnType<typeof sampleAddresses> = [];
  const checks = new Map<OutsideCheck, CheckReading>();
  const payments = new Map<string, { method: PayMethod; reading: PaymentReading }>();
  const about = (founder: Partial<Founder>) => {
    world = { ...world, founder: { ...world.founder, ...founder } };
  };
  /** How a payment that the founder went through with ends. */
  const ending = (method: PayMethod): PaymentReading => {
    if (nextPayment === "works") return { kind: "paid", reference: SAMPLE.reference };
    const why = nextPayment === "refused" && method === "usdc" ? "funds" : nextPayment;
    return { kind: "failed", why };
  };
  let opened = 0;

  const server: JourneyServer = {
    async signIn(request) {
      await wait(1100);
      if (nextSignIn === "cancelled" || nextSignIn === "notInvited") return { kind: nextSignIn };
      if (request.way === "wallet") {
        const { address } = request;
        const invited = SAMPLE_WALLETS.some((w) => w.address === address && w.invited);
        if (!invited) return { kind: "notInvited" };
        return { kind: "signedIn", account: { way: "wallet", keptOn: null, address } };
      }
      if (request.invitation.trim() === "") return { kind: "notInvited" };
      const keptOn = nextSignIn === "oneDevice" ? "thisDevice" : "passwordManager";
      return { kind: "signedIn", account: { way: "faceId", keptOn, address: null } };
    },
    async saveDraft(draft) {
      await wait(200);
      world = { ...world, firstName: draft.companyNames[0] ?? "" };
    },
    async readIndustries() {
      await wait(250);
      return SAMPLE_INDUSTRIES;
    },
    async askPerson() {
      await wait(500);
      checks.set("person", "running");
      return { link: "Sample. This code opens nothing.", code: "SAMP-LE42" };
    },
    async declareResidence(place) {
      await wait(500);
      const served = SAMPLE_SERVED.includes(place.country);
      about({ place: served ? place : null });
      return served ? "served" : "notServed";
    },
    async openIdentityCheck() {
      await wait(500);
      checks.set("identity", "running");
      return { page: "" };
    },
    async readCheck(check) {
      await wait(200);
      const reading = checks.get(check) ?? "running";
      if (check === "identity" && reading === "passed") about({ name: SAMPLE.founder.name });
      return reading;
    },
    async sendCode(way, to) {
      await wait(500);
      if (way === "email") about({ email: to });
    },
    async checkCode(_way, code) {
      await wait(400);
      return code.length === CODE_LENGTH && code === SAMPLE.code;
    },
    async suggestAddresses(typed, place) {
      await wait(180);
      if (!addressesAnswer) throw new Error("The address service does not answer.");
      suggested = sampleAddresses(typed, place);
      return suggested.map(({ suggestion }) => suggestion);
    },
    async readAddress(id) {
      const found = suggested.find(({ suggestion }) => suggestion.id === id);
      await wait(150);
      if (!addressesAnswer || !found) throw new Error("The address service does not answer.");
      return found.address;
    },
    async keepContact() {
      await wait(700);
    },
    async readFounder() {
      return world.founder;
    },
    async keepKitAddresses() {
      await wait(400);
    },
    async readCharterPreview(draft) {
      await wait(300);
      return {
        title: "The Charter of the legal body, as a preview",
        text: sampleCharter(draft),
        changed: [],
      };
    },
    async openCheckout(method) {
      await wait(400);
      opened += 1;
      const checkout = `sample-checkout-${opened}`;
      payments.set(checkout, { method, reading: { kind: "running" } });
      return { checkout, page: method === "card" ? "" : null };
    },
    async readPayment(checkout) {
      await wait(200);
      const reading = payments.get(checkout)?.reading ?? { kind: "running" };
      if (reading.kind === "paid") world = { ...world, filing: "inProgress" };
      return reading;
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
      return {
        title: "The Charter, final text",
        text: "Sample text for this preview. It is not the Charter, and it binds nobody.",
        changed: ["The company's name and filing number"],
      };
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

  const wallets: FounderWallets = {
    list: () => SAMPLE_WALLETS.map(({ id, name }) => ({ id, name })),
    async connect(id) {
      await wait(400);
      return SAMPLE_WALLETS.find((wallet) => wallet.id === id)?.address ?? null;
    },
    async pay(_id, checkout) {
      await wait(1100);
      if (nextPayment === "closed") return false;
      payments.set(checkout, { method: "usdc", reading: ending("usdc") });
      return true;
    },
  };

  const controls: SampleControls = {
    setNextSignIn(how) {
      nextSignIn = how;
    },
    setNextCheck(passes) {
      nextCheckPasses = passes;
    },
    setNextPayment(how) {
      nextPayment = how;
    },
    setAddresses(answer) {
      addressesAnswer = answer;
    },
    checkAnswers(check) {
      if (checks.has(check)) checks.set(check, nextCheckPasses ? "passed" : "failed");
    },
    cardPays(pays) {
      for (const [checkout, { method, reading }] of payments)
        if (method === "card" && reading.kind === "running")
          payments.set(checkout, {
            method,
            reading: pays ? ending("card") : { kind: "failed", why: "closed" },
          });
    },
    agentAnswers() {
      world = { ...world, agentAnswered: true };
    },
    wyomingFiles() {
      world = { ...world, filing: "filed" };
    },
    match(next) {
      world = worldOf(next, SAMPLE.founder);
      checks.clear();
      payments.clear();
    },
  };
  return { server, wallets, kits: { make: () => SAMPLE.kit }, controls };
}
