/**
 * The onboarding journey as one state object, and the events that change it.
 *
 * Which step is open, why a button is locked and what the card shows are functions of this object
 * (`steps.ts`, `locks.ts`, `card.ts`). No component decides any of them.
 *
 * What is not here, on purpose: the founder's name, address, email, phone and Social Security
 * number, and the words of the recovery kit. They live in the memory of the screen that asks for
 * them and nowhere else, so nothing that saves this object can save them.
 */
import type { Permissions } from "./permissions";
import { emptyPermissions, grantJson } from "./permissions";

/** Every screen there is. Which of them a founder goes through, and in what order, depends on the
 *  way they take (`screensOf` in `steps.ts`). */
export const SCREENS = [
  "arrive",
  "comeBack",
  "name",
  "does",
  "may",
  "save",
  "hasCompany",
  "ownCompany",
  "companyName",
  "companyDoes",
  "built",
  "person",
  "residence",
  "identity",
  "reach",
  "kit",
  "review",
  "ourCheck",
  "checkout",
  "receipt",
  "wait",
  "filed",
  "connect",
  "sign",
  "live",
] as const;
export type Screen = (typeof SCREENS)[number];

/** What the founder came to make. `agentFirst` is the main line; `companyFirst` forms a company whose
 *  agent comes later; `agentOnly` adds an agent to a company that is filed already. */
export const WAYS = ["agentFirst", "companyFirst", "agentOnly"] as const;
export type Way = (typeof WAYS)[number];

/** The four checks, in the order the server takes them. */
export const CHECKS = ["person", "residence", "identity", "reach"] as const;
export type CheckKey = (typeof CHECKS)[number];
export type CheckState = "todo" | "passed" | "failed";

export type SignInWay = "faceId" | "wallet";
/** Where a Face ID sign-in is kept. Known only once it is made. */
export type KeptOn = "passwordManager" | "thisDevice";
/** `address` is the founder's own wallet, which signs in and later owns the account; null for a
 *  Face ID sign-in. It is an address, public by nature, and never more than that. */
export type Account = { way: SignInWay; keptOn: KeptOn | null; address: string | null };

export const PAY_METHODS = ["card", "usdc"] as const;
export type PayMethod = (typeof PAY_METHODS)[number];
/** The stages of a filing, in order. */
export const FILING_STAGES = ["none", "paid", "inProgress", "filed", "complete"] as const;
/** `refused`: Wyoming took none of the three names. The filing waits for three others. */
export type FilingStage = (typeof FILING_STAGES)[number] | "refused";

/** Our own check of a company the founder already owns. A person at Novi Corpus makes it. */
export const OUR_CHECK = ["none", "sent", "accepted", "refused"] as const;
export type OurCheck = (typeof OUR_CHECK)[number];
/** Why we refuse a company: the server's own reasons. */
export const REFUSED_FOR = [
  "name_mismatch",
  "filing_not_found",
  "not_active",
  "control_not_shown",
  "other",
] as const;
export type RefusedFor = (typeof REFUSED_FOR)[number];

/**
 * How the company gets its tax number. `asked`: the founder's address is in the United States, and
 * the review asks for their Social Security number. `given`: they gave it, and it is not here.
 * `declined`: they prefer not to. `form`: they live elsewhere. These last two sign a form during the
 * wait, and then it is `signed`.
 */
export const TAX_NUMBER = ["unknown", "asked", "given", "declined", "form", "signed"] as const;
export type TaxNumber = (typeof TAX_NUMBER)[number];

/** The longest line about the agent. */
export const DOES_MAX = 120;

export type JourneyState = {
  screen: Screen;
  way: Way;
  /** The founder's checks and kit are done, for a company they made before. */
  known: boolean;
  agentName: string;
  agentDoes: string;
  permissions: Permissions;
  account: Account | null;
  /** The founder chose "Later" on the save screen. It holds until the end of chapter one. */
  saveLater: boolean;
  companyKind: "" | "new" | "existing";
  companyNames: readonly [string, string, string];
  companyPurpose: string;
  companyIndustry: string;
  /** The names Wyoming has refused so far. */
  refusedNames: readonly string[];
  /** The company the founder already owns, as they give it. */
  ownCompany: { name: string; number: string };
  /** The document that shows it is theirs is with the server. It is not here. */
  proofGiven: boolean;
  /** What the declaration said when the founder read it (`declarationKey`), or null. */
  declarationReadOf: string | null;
  ourCheck: OurCheck;
  refusedFor: RefusedFor | null;
  /** The agents the company had before this one. */
  otherAgents: readonly string[];
  checks: Record<CheckKey, CheckState>;
  taxNumber: TaxNumber;
  kitKept: boolean;
  /** What the Charter said when the founder confirmed it (`charterKey`), or null. An answer
   *  changed afterwards makes another Charter, and that one has not been read. */
  charterReadOf: string | null;
  payMethod: PayMethod | null;
  paymentReference: string | null;
  filing: FilingStage;
  filedName: string | null;
  filingNumber: string | null;
  agentWallet: string | null;
  /** The wallet that owns the agent's identity, when the agent brought one that is not the
   *  founder's. Null when the identity is the founder's own. */
  identityOwner: string | null;
  walletWritten: boolean;
  finalCharterRead: boolean;
  presenceConfirmed: boolean;
  live: boolean;
  /** The one wallet the agent's invoices are paid to, once it is declared. */
  paidTo: string | null;
};

export function newJourney(): JourneyState {
  return {
    screen: "arrive",
    way: "agentFirst",
    known: false,
    agentName: "",
    agentDoes: "",
    permissions: emptyPermissions(),
    account: null,
    saveLater: false,
    companyKind: "",
    companyNames: ["", "", ""],
    companyPurpose: "",
    companyIndustry: "",
    refusedNames: [],
    ownCompany: { name: "", number: "" },
    proofGiven: false,
    declarationReadOf: null,
    ourCheck: "none",
    refusedFor: null,
    otherAgents: [],
    checks: { person: "todo", residence: "todo", identity: "todo", reach: "todo" },
    taxNumber: "unknown",
    kitKept: false,
    charterReadOf: null,
    payMethod: null,
    paymentReference: null,
    filing: "none",
    filedName: null,
    filingNumber: null,
    agentWallet: null,
    identityOwner: null,
    walletWritten: false,
    finalCharterRead: false,
    presenceConfirmed: false,
    live: false,
    paidTo: null,
  };
}

const ALL_PASSED: Record<CheckKey, CheckState> = {
  person: "passed",
  residence: "passed",
  identity: "passed",
  reach: "passed",
};

/** One spelling of everything the Charter is made from. */
export function charterKey(state: JourneyState): string {
  return JSON.stringify([
    state.agentName.trim(),
    state.agentDoes.trim(),
    grantJson(state.permissions),
    ownsCompany(state)
      ? [state.ownCompany.name.trim(), state.ownCompany.number.trim()]
      : state.companyNames.map((name) => name.trim()),
  ]);
}

/** One spelling of what the founder declares: the company, and the account they sign it with. */
export function declarationKey({ ownCompany, account }: JourneyState): string {
  return JSON.stringify([
    ownCompany.name.trim(),
    ownCompany.number.trim(),
    account?.way ?? null,
    account?.address ?? null,
  ]);
}

/** The founder goes through with a company they already have: nothing is filed for them. */
export const ownsCompany = (state: Pick<JourneyState, "way" | "companyKind">): boolean =>
  state.way === "agentFirst" && state.companyKind === "existing";

export type JourneyEvent =
  | { type: "agentName"; value: string }
  | { type: "agentDoes"; value: string }
  | { type: "permissions"; value: Permissions }
  /** The founder takes another way through, from its first question. */
  | { type: "way"; value: "agentFirst" | "companyFirst" }
  /** `known`: this account has been through the checks and the kit before. */
  | { type: "signedIn"; account: Account; known: boolean }
  /** The founder signs in with another address. */
  | { type: "accountLeft" }
  | { type: "saveLater" }
  | { type: "companyKind"; value: "new" | "existing" }
  | { type: "companyNames"; value: readonly [string, string, string] }
  | { type: "companyDoes"; purpose: string; industry: string }
  | { type: "ownCompany"; name: string; number: string }
  | { type: "proof"; given: boolean }
  | { type: "declarationRead" }
  /** The declaration is signed and with us. */
  | { type: "declared" }
  | { type: "ourCheck"; result: "accepted" }
  | { type: "ourCheck"; result: "refused"; why: RefusedFor }
  /** After our refusal: the founder corrects what they sent, or has a company formed instead. */
  | { type: "corrects" }
  | { type: "formsInstead" }
  | { type: "check"; check: CheckKey; result: "passed" | "failed" }
  | { type: "taxNumber"; value: Exclude<TaxNumber, "unknown"> }
  | { type: "kitKept" }
  | { type: "charterRead" }
  | { type: "payMethod"; value: PayMethod }
  | { type: "paid"; reference: string }
  | {
      type: "filing";
      stage: FilingStage;
      name: string | null;
      number: string | null;
      refusedNames: readonly string[];
    }
  /** Three other names are on their way to Wyoming. */
  | { type: "namesSent" }
  /** `written`: the identity it brought names this wallet already. */
  | { type: "agentAnswered"; wallet: string; identityOwner: string | null; written: boolean }
  | { type: "walletWritten" }
  | { type: "finalCharterRead" }
  | { type: "presenceConfirmed" }
  | { type: "live" }
  | { type: "paidTo"; wallet: string };

/** A name copied from a document can hold spaces of another kind: they look the same, and no register
 *  takes them. */
const plainSpaces = (text: string): string => text.replace(/\p{Zs}/gu, " ");

/** How far a stage is. A refusal stands between the work and the filing: it can follow the one, and
 *  the other can still follow it. */
const farAs = (stage: FilingStage): number =>
  stage === "refused" ? 2.5 : FILING_STAGES.indexOf(stage);

/** The facts after an event. Moving between screens is `steps.ts`. An event that changes nothing
 *  returns the same object, so a page that asks the server every second does not redraw. */
export function applyEvent(state: JourneyState, event: JourneyEvent): JourneyState {
  switch (event.type) {
    case "agentName":
      return { ...state, agentName: event.value };
    case "agentDoes":
      return { ...state, agentDoes: event.value };
    case "permissions":
      return { ...state, permissions: event.value };
    case "way":
      return { ...state, way: event.value };
    case "signedIn": {
      const next = { ...state, account: event.account, saveLater: false };
      return event.known ? { ...next, known: true, checks: ALL_PASSED, kitKept: true } : next;
    }
    case "accountLeft":
      // The kit is made for an account's owner, and the declaration names them: another owner needs
      // another kit, and declares again.
      return state.account === null ||
        state.paymentReference !== null ||
        state.ourCheck !== "none" ||
        state.known
        ? state
        : { ...state, account: null, kitKept: false, declarationReadOf: null };
    case "saveLater":
      return state.account === null ? { ...state, saveLater: true } : state;
    case "companyKind":
      return state.ourCheck === "none" ? { ...state, companyKind: event.value } : state;
    case "companyNames":
      return { ...state, companyNames: event.value };
    case "companyDoes":
      return { ...state, companyPurpose: event.purpose, companyIndustry: event.industry };
    case "ownCompany":
      return {
        ...state,
        ownCompany: { name: plainSpaces(event.name), number: plainSpaces(event.number) },
      };
    case "proof":
      return { ...state, proofGiven: event.given };
    case "declarationRead":
      return { ...state, declarationReadOf: declarationKey(state) };
    case "declared":
      return { ...state, ourCheck: "sent", refusedFor: null };
    case "ourCheck":
      if (state.ourCheck !== "sent") return state;
      if (event.result === "refused")
        return { ...state, ourCheck: "refused", refusedFor: event.why };
      // Accepted, it is a company like any other that is filed: its name and number are known.
      return {
        ...state,
        ourCheck: "accepted",
        filing: "complete",
        filedName: state.ownCompany.name.trim(),
        filingNumber: state.ownCompany.number.trim(),
      };
    case "corrects":
      // The reason stays, to be read beside what it is about. What is declared is read again.
      return state.ourCheck === "refused"
        ? {
            ...state,
            ourCheck: "none",
            declarationReadOf: null,
            proofGiven: state.proofGiven && state.refusedFor !== "control_not_shown",
          }
        : state;
    case "formsInstead":
      return state.ourCheck === "refused"
        ? {
            ...state,
            ourCheck: "none",
            refusedFor: null,
            companyKind: "new",
            ownCompany: { name: "", number: "" },
            proofGiven: false,
            declarationReadOf: null,
          }
        : state;
    case "check":
      return { ...state, checks: { ...state.checks, [event.check]: event.result } };
    case "taxNumber":
      return { ...state, taxNumber: event.value };
    case "kitKept":
      return { ...state, kitKept: true };
    case "charterRead":
      return { ...state, charterReadOf: charterKey(state) };
    case "payMethod":
      return state.paymentReference === null ? { ...state, payMethod: event.value } : state;
    case "paid":
      return {
        ...state,
        payMethod: state.payMethod ?? "card",
        paymentReference: event.reference,
        filing: state.filing === "none" ? "paid" : state.filing,
      };
    case "filing": {
      // Nothing is filed before the payment, and a stage never goes back.
      if (state.paymentReference === null || farAs(state.filing) >= farAs(event.stage))
        return state;
      if (event.stage === "refused")
        // Said once for each three names: an answer from before the new ones were sent is old.
        return event.refusedNames.length > state.refusedNames.length
          ? {
              ...state,
              filing: "refused",
              refusedNames: event.refusedNames,
              companyNames: ["", "", ""],
            }
          : state;
      return {
        ...state,
        filing: event.stage,
        filedName: event.name,
        filingNumber: event.number,
      };
    }
    case "namesSent":
      return state.filing === "refused" ? { ...state, filing: "inProgress" } : state;
    case "agentAnswered":
      if (!agentMayConnect(state)) return state;
      if (state.agentWallet === event.wallet && state.identityOwner === event.identityOwner)
        return state;
      return {
        ...state,
        agentWallet: event.wallet,
        identityOwner: event.identityOwner,
        walletWritten: event.written,
      };
    case "walletWritten":
      return state.agentWallet === null ? state : { ...state, walletWritten: true };
    case "finalCharterRead":
      return { ...state, finalCharterRead: true };
    case "presenceConfirmed":
      return { ...state, presenceConfirmed: true };
    case "live":
      return { ...state, live: true };
    case "paidTo":
      return state.live ? { ...state, paidTo: event.wallet } : state;
  }
}

/** The company's purpose starts from what the agent does, when the founder comes to it with none.
 *  It is the one answer that is prepared for them, and it is theirs to change. */
export function prefilled(state: JourneyState): JourneyState {
  return state.screen === "companyDoes" && state.companyPurpose.trim() === ""
    ? { ...state, companyPurpose: state.agentDoes.trim() }
    : state;
}

/** The company is on the state's register: its name and number are known. */
export function isFiled(state: JourneyState): boolean {
  return state.filing === "filed" || state.filing === "complete";
}

/** An agent connects once there is something to connect it to: a company that is paid for, or one
 *  that was filed before. */
export function agentMayConnect(state: JourneyState): boolean {
  if (state.way === "companyFirst") return false;
  return state.way === "agentOnly" || state.paymentReference !== null;
}
