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

/** Every screen of the main line, in order. */
export const SCREENS = [
  "arrive",
  "name",
  "does",
  "may",
  "save",
  "hasCompany",
  "companyName",
  "companyDoes",
  "built",
  "person",
  "residence",
  "identity",
  "reach",
  "kit",
  "review",
  "checkout",
  "receipt",
  "wait",
  "sign",
  "live",
] as const;
export type Screen = (typeof SCREENS)[number];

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
export type FilingStage = "none" | "paid" | "inProgress" | "filed" | "complete";
export const FILING_STAGES: readonly FilingStage[] = [
  "none",
  "paid",
  "inProgress",
  "filed",
  "complete",
];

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
    agentName: "",
    agentDoes: "",
    permissions: emptyPermissions(),
    account: null,
    saveLater: false,
    companyKind: "",
    companyNames: ["", "", ""],
    companyPurpose: "",
    companyIndustry: "",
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

/** One spelling of everything the Charter is made from. */
export function charterKey(state: JourneyState): string {
  return JSON.stringify([
    state.agentName.trim(),
    state.agentDoes.trim(),
    grantJson(state.permissions),
    state.companyNames.map((name) => name.trim()),
  ]);
}

export type JourneyEvent =
  | { type: "agentName"; value: string }
  | { type: "agentDoes"; value: string }
  | { type: "permissions"; value: Permissions }
  | { type: "signedIn"; account: Account }
  /** The founder signs in with another address. */
  | { type: "accountLeft" }
  | { type: "saveLater" }
  | { type: "companyKind"; value: "new" | "existing" }
  | { type: "companyNames"; value: readonly [string, string, string] }
  | { type: "companyDoes"; purpose: string; industry: string }
  | { type: "check"; check: CheckKey; result: "passed" | "failed" }
  | { type: "taxNumber"; value: Exclude<TaxNumber, "unknown"> }
  | { type: "kitKept" }
  | { type: "charterRead" }
  | { type: "payMethod"; value: PayMethod }
  | { type: "paid"; reference: string }
  | { type: "filing"; stage: FilingStage; name: string | null; number: string | null }
  /** `written`: the identity it brought names this wallet already. */
  | { type: "agentAnswered"; wallet: string; identityOwner: string | null; written: boolean }
  | { type: "walletWritten" }
  | { type: "finalCharterRead" }
  | { type: "presenceConfirmed" }
  | { type: "live" }
  | { type: "paidTo"; wallet: string };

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
    case "signedIn":
      return { ...state, account: event.account, saveLater: false };
    case "accountLeft":
      // The kit is made for an account's owner: another owner needs another kit.
      return state.account === null || state.paymentReference !== null
        ? state
        : { ...state, account: null, kitKept: false };
    case "saveLater":
      return state.account === null ? { ...state, saveLater: true } : state;
    case "companyKind":
      return { ...state, companyKind: event.value };
    case "companyNames":
      return { ...state, companyNames: event.value };
    case "companyDoes":
      return { ...state, companyPurpose: event.purpose, companyIndustry: event.industry };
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
        paymentReference: event.reference,
        filing: state.filing === "none" ? "paid" : state.filing,
      };
    case "filing": {
      // Nothing is filed before the payment, and a stage never goes back.
      if (state.paymentReference === null) return state;
      if (FILING_STAGES.indexOf(event.stage) <= FILING_STAGES.indexOf(state.filing)) return state;
      return {
        ...state,
        filing: event.stage,
        filedName: event.name,
        filingNumber: event.number,
      };
    }
    case "agentAnswered":
      if (state.paymentReference === null) return state;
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

/** Wyoming has filed the company: its name and number are known. */
export function isFiled(state: JourneyState): boolean {
  return state.filing === "filed" || state.filing === "complete";
}
