/**
 * The sample version of the journey's server: it answers from memory, after a short wait, and
 * reaches nothing. `controls` are the preview's: what Stripe, Wyoming and the agent do on their own
 * in the product, somebody has to do by hand here.
 */
import { APPROVAL_STAGES, type Approver } from "./approval";
import { filedNameOf } from "./company";
import { CODE_LENGTH } from "./contact";
import type { KitMaker } from "./kit";
import { sampleAddresses } from "./sampleAddresses";
import { sampleCharter } from "./sampleCharter";
import { SAMPLE, SAMPLE_INDUSTRIES, SAMPLE_SERVED, SAMPLE_WALLETS } from "./samples";
import type {
  AgentAnswer,
  ApprovalStage,
  CheckReading,
  Founder,
  JourneyServer,
  OutsideCheck,
  PaymentReading,
} from "./server";
import type { FounderWallets } from "./wallets";
import type { FilingStage, JourneyState, PayMethod } from "./state";

/** What the outside world has done so far. */
type World = {
  filing: FilingStage;
  firstName: string;
  founder: Founder;
  answer: AgentAnswer | null;
  /** The last approval: the part it is at, and the parts that are signed. */
  approval: { at: number; signed: ReadonlySet<ApprovalStage> };
  formSigned: boolean;
};

const CODE_MINUTES = 15;
/** The registry takes an agent's proof for 300 seconds. The page asks for a little less. */
const PROOF_SECONDS = 270;

/** How the next sign-in goes. `oneDevice` is a sign-in that is kept on this device only. */
export const SIGN_INS = ["works", "oneDevice", "notInvited", "cancelled"] as const;
export type SampleSignIn = (typeof SIGN_INS)[number];

/** How the next payment goes. */
export const PAYMENTS = ["works", "refused", "closed", "late"] as const;
export type SamplePayment = (typeof PAYMENTS)[number];

/** Whose identity the agent answers with. `own`: one it brings, that another wallet owns. */
export const AGENT_ANSWERS = ["new", "own"] as const;
export type SampleAgent = (typeof AGENT_ANSWERS)[number];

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
  /** Whether the founder goes through with the next approval, or closes it. */
  setNextApproval(goesThrough: boolean): void;
  agentAnswers(how?: SampleAgent): void;
  /** The agent's proof runs out now. */
  proofRunsOut(): void;
  wyomingFiles(): void;
  /** The last filing documents are in. */
  documentsAreIn(): void;
  formIsSigned(): void;
  /** Puts the world where a journey says it is: after a reload or a jump. */
  match(state: JourneyState): void;
};

export function createSampleServer(
  state: JourneyState,
  {
    wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
    now = () => Date.now(),
  } = {},
): {
  server: JourneyServer;
  wallets: FounderWallets;
  approver: Approver;
  kits: KitMaker;
  controls: SampleControls;
} {
  /** What the founder typed is gone after a reload: the browser keeps none of it. Their name was
   *  never typed, so it is still known. */
  const worldOf = (from: JourneyState, founder?: Founder): World => ({
    // Paid, the filing is on its way.
    filing: from.filing === "paid" ? "inProgress" : from.filing,
    firstName: from.companyNames[0],
    founder: {
      name: from.checks.identity === "passed" ? SAMPLE.founder.name : null,
      place: from.checks.residence === "passed" ? (founder?.place ?? null) : null,
      email: from.checks.reach === "passed" ? (founder?.email ?? null) : null,
    },
    // After a reload the proof of an agent that had answered is gone: the page asks for a new one.
    answer:
      from.agentWallet === null
        ? null
        : {
            wallet: from.agentWallet,
            identityOwner: from.identityOwner,
            written: from.walletWritten,
            expiresAt: 0,
          },
    approval: { at: 0, signed: new Set() },
    formSigned: from.taxNumber === "signed",
  });
  let world = worldOf(state);
  let nextSignIn: SampleSignIn = "works";
  let nextCheckPasses = true;
  let nextPayment: SamplePayment = "works";
  let approvalGoesThrough = true;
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
  const proofEnds = () => now() + PROOF_SECONDS * 1000;
  const holds = (answer: AgentAnswer | null): answer is AgentAnswer =>
    answer !== null && (answer.written || answer.expiresAt > now());
  const isFiled = () => world.filing === "filed" || world.filing === "complete";
  const filedName = () => filedNameOf(world.firstName || SAMPLE.companyNames[0]);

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
    async readKitStatement() {
      await wait(150);
      return "I keep this recovery kit for my account with Novi Corpus. It can bring my account back if I lose my sign-in.";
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
    async keepSocialSecurity() {
      await wait(500);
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
      return {
        stage: world.filing,
        name: isFiled() ? filedName() : null,
        number: isFiled() ? SAMPLE.filingNumber : null,
      };
    },
    async readTaxForm() {
      return world.formSigned ? "signed" : "notYet";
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
      return holds(world.answer) ? world.answer : null;
    },
    async askAgentAgain() {
      await wait(1800);
      const { answer } = world;
      if (answer !== null) world = { ...world, answer: { ...answer, expiresAt: proofEnds() } };
    },
    async readHandMessage(wallet) {
      await wait(250);
      return {
        text: `Sample message for this preview. It proves nothing.\nWallet: ${wallet}\nCode: SAMP-LEXX`,
        expiresAt: proofEnds(),
      };
    },
    async answerByHand(wallet, signature) {
      await wait(500);
      if (signature.trim() !== SAMPLE.signature) return null;
      const answer = {
        wallet: wallet.trim(),
        identityOwner: null,
        written: false,
        expiresAt: proofEnds(),
      };
      world = { ...world, answer };
      return answer;
    },
    async writeAgentWallet() {
      await wait(700);
      if (world.answer) world = { ...world, answer: { ...world.answer, written: true } };
    },
    async freezeCharter(draft) {
      await wait(500);
      return {
        title: "The Charter of the legal body, final text",
        text: sampleCharter(draft, { name: filedName(), number: SAMPLE.filingNumber }),
        changed: [`The company's filed name: ${filedName()}`, `Its filing number: ${SAMPLE.filingNumber}`],
        noticeSent: true,
      };
    },
    async askPresence() {
      await wait(500);
      checks.set("presence", "running");
      return { link: "Sample. This code opens nothing.", code: "SAMP-LE77" };
    },
    async startApproval() {
      await wait(250);
    },
    async giveApproval(stages) {
      await wait(150);
      const { at, signed } = world.approval;
      world = { ...world, approval: { at, signed: new Set([...signed, ...stages]) } };
    },
    async readApproval() {
      await wait(500);
      const { at, signed } = world.approval;
      const stage = APPROVAL_STAGES[at];
      if (stage === "creating" || signed.has(stage))
        world = { ...world, approval: { at: at + 1, signed } };
      return stage;
    },
    async readBack() {
      await wait(600);
      return { account: true, legalBody: true, identity: true };
    },
    async declarePaidTo() {
      await wait(500);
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

  const approver: Approver = {
    async approve() {
      await wait(1000);
      return approvalGoesThrough ? SAMPLE.signature : null;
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
    setNextApproval(goesThrough) {
      approvalGoesThrough = goesThrough;
    },
    agentAnswers(how = "new") {
      const brings = how === "own";
      world = {
        ...world,
        answer: {
          wallet: SAMPLE.wallet,
          identityOwner: brings ? SAMPLE.identityOwner : null,
          written: brings,
          expiresAt: proofEnds(),
        },
      };
    },
    proofRunsOut() {
      if (world.answer) world = { ...world, answer: { ...world.answer, expiresAt: 0 } };
    },
    wyomingFiles() {
      world = { ...world, filing: "filed" };
    },
    documentsAreIn() {
      world = { ...world, filing: "complete" };
    },
    formIsSigned() {
      world = { ...world, formSigned: true };
    },
    match(next) {
      world = worldOf(next, SAMPLE.founder);
      checks.clear();
      payments.clear();
    },
  };
  return { server, wallets, approver, kits: { make: () => SAMPLE.kit }, controls };
}
