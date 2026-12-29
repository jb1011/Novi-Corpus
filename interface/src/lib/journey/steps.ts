/**
 * The path: three chapters, seven steps, one screen per question. What is done, what can be
 * opened, and where a founder who comes back lands. Functions of the state and nothing else.
 */
import {
  DOES_MAX,
  FILING_STAGES,
  SCREENS,
  applyEvent,
  charterKey,
  isFiled,
  prefilled,
  type FilingStage,
  type JourneyEvent,
  type JourneyState,
  type Screen,
} from "./state";
import { nameProblems, purposeProblem } from "./company";
import { permissionsProblem } from "./permissions";

export type Chapter = "build" | "official" | "life";
export type Step = "agent" | "company" | "you" | "kit" | "pay" | "connect" | "sign";

/** The steps in order, each with its screens. `arrive`, `built` and `live` belong to no step. */
export const STEPS: readonly { step: Step; chapter: Chapter; screens: readonly Screen[] }[] = [
  { step: "agent", chapter: "build", screens: ["name", "does", "may", "save"] },
  { step: "company", chapter: "build", screens: ["hasCompany", "companyName", "companyDoes"] },
  { step: "you", chapter: "official", screens: ["person", "residence", "identity", "reach"] },
  { step: "kit", chapter: "official", screens: ["kit"] },
  { step: "pay", chapter: "official", screens: ["review", "checkout"] },
  { step: "connect", chapter: "life", screens: ["receipt", "wait"] },
  { step: "sign", chapter: "life", screens: ["sign"] },
];
export const CHAPTERS: readonly Chapter[] = ["build", "official", "life"];

/** Nothing moves here: the review, the payment and the signature. */
const STILL: ReadonlySet<Screen> = new Set<Screen>(["review", "checkout", "sign"]);
export const isStill = (screen: Screen): boolean => STILL.has(screen);

export const screenIndex = (screen: Screen): number => SCREENS.indexOf(screen);
/** The first screen after the payment. What comes before it is filed and can no longer change. */
const AFTER_PAYMENT = screenIndex("receipt");

export function stepOf(screen: Screen): Step | null {
  return STEPS.find(({ screens }) => screens.includes(screen))?.step ?? null;
}

/** Where a screen sits among the questions of its step, or null when it is the only one. */
export function placeInStep(screen: Screen): { at: number; of: number } | null {
  const screens = STEPS.find((s) => s.screens.includes(screen))?.screens ?? [];
  return screens.length > 1 ? { at: screens.indexOf(screen) + 1, of: screens.length } : null;
}

/** Read and confirmed as it stands now: an answer changed since then makes another Charter. */
export const charterIsRead = (state: JourneyState): boolean =>
  state.charterReadOf !== null && state.charterReadOf === charterKey(state);

/** Whether what a screen asks for is given. */
export function isDone(state: JourneyState, screen: Screen): boolean {
  switch (screen) {
    case "arrive":
      return true;
    case "name":
      return state.agentName.trim() !== "";
    case "does":
      return state.agentDoes.trim() !== "" && state.agentDoes.trim().length <= DOES_MAX;
    case "may":
      return permissionsProblem(state.permissions) === null;
    case "save":
      return state.account !== null || state.saveLater;
    case "hasCompany":
      // The way through for a company that already exists is not drawn yet.
      return state.companyKind === "new";
    case "companyName":
      return nameProblems(state.companyNames).every((problem) => problem === null);
    case "companyDoes":
      return purposeProblem(state.companyPurpose) === null && state.companyIndustry !== "";
    case "built":
      return state.account !== null;
    case "person":
    case "residence":
    case "identity":
    case "reach":
      return state.checks[screen] === "passed";
    case "kit":
      return state.kitKept;
    case "review":
      return charterIsRead(state) && state.taxNumber !== "asked" && state.payMethod !== null;
    case "checkout":
    case "receipt":
      return state.paymentReference !== null;
    case "wait":
      return isFiled(state) && state.walletWritten;
    case "sign":
    case "live":
      return state.live;
  }
}

/** The first screen whose answer is missing: the founder's open step. */
export function openScreen(state: JourneyState): Screen {
  if (state.live) return "live";
  // Paid is paid: an answer from before the payment is filed, and is not asked for again.
  const from = state.paymentReference === null ? 0 : AFTER_PAYMENT;
  return SCREENS.slice(from).find((screen) => !isDone(state, screen)) ?? "live";
}

export function canOpen(state: JourneyState, screen: Screen): boolean {
  if (state.live) return screen === "live";
  const index = screenIndex(screen);
  if (state.paymentReference !== null && index < AFTER_PAYMENT) return false;
  return index <= screenIndex(openScreen(state));
}

/** Moves to a screen, or stays where it is when that screen is not open. */
export function goTo(state: JourneyState, screen: Screen): JourneyState {
  return canOpen(state, screen) && screen !== state.screen ? prefilled({ ...state, screen }) : state;
}

export function goNext(state: JourneyState): JourneyState {
  if (!isDone(state, state.screen)) return state;
  const next = SCREENS[screenIndex(state.screen) + 1];
  return next === undefined ? state : goTo(state, next);
}

export function previousScreen(state: JourneyState): Screen | null {
  const previous = SCREENS[screenIndex(state.screen) - 1];
  return previous !== undefined && canOpen(state, previous) ? previous : null;
}

/** Where a founder who comes back lands: where they were, or their open step. */
export function landing(state: JourneyState): JourneyState {
  return canOpen(state, state.screen) ? state : { ...state, screen: openScreen(state) };
}

/** An event, and the two that move the founder on by themselves: the payment opens the receipt, and
 *  the legal body on the chain opens the last screen. */
export function advance(state: JourneyState, event: JourneyEvent): JourneyState {
  const next = applyEvent(state, event);
  if (event.type === "paid") return { ...next, screen: "receipt" };
  if (event.type === "live") return { ...next, screen: "live" };
  return next;
}

export type FilingStop = {
  stage: Exclude<FilingStage, "none">;
  kind: "done" | "now" | "next";
};
/** The filing as it is drawn: the server's own stages, and no other. Only the state's own work goes
 *  on for a while; every other stage is reached or it is not. */
export function filingOf(state: JourneyState): FilingStop[] {
  const reached = FILING_STAGES.indexOf(state.filing);
  return FILING_STAGES.flatMap((stage, i) =>
    stage === "none"
      ? []
      : [
          {
            stage,
            kind:
              i > reached ? "next" : i === reached && stage === "inProgress" ? "now" : "done",
          },
        ],
  );
}

// ---------------------------------------------------------------------------------------------
// The path as it is drawn
// ---------------------------------------------------------------------------------------------

export type WaitingOn = "you" | "agent" | "wyoming";
/** The four states of the design. `notYet` names the one thing it waits for: the step before it, or
 *  the founder's account, which chapter two needs. */
export type StepState =
  | { kind: "done" }
  | { kind: "todo" }
  | { kind: "waiting"; on: WaitingOn }
  | { kind: "notYet"; after: Step | "save" };

export type PathStep = {
  step: Step;
  state: StepState;
  current: boolean;
  /** How much of the step is answered, from 0 to 1. */
  share: number;
  /** The screen the step opens on, or null while it cannot be opened. */
  opens: Screen | null;
};
export type PathChapter = { chapter: Chapter; steps: PathStep[]; done: number };

/** Who the wait is on. The agent first: it is the part the founder can move. */
export function waitingOn(state: JourneyState): WaitingOn {
  if (state.agentWallet === null) return "agent";
  if (!state.walletWritten) return "you";
  return "wyoming";
}

export function pathOf(state: JourneyState): PathChapter[] {
  const paid = state.paymentReference !== null;
  const steps = STEPS.map(({ step, chapter, screens }, i) => {
    const beforePayment = screenIndex(screens[0]) < AFTER_PAYMENT;
    const answered = screens.filter((screen) => isDone(state, screen)).length;
    const done = (paid && beforePayment) || state.live || answered === screens.length;
    const reachable = canOpen(state, screens[0]);
    const opens = reachable
      ? (screens.find((s) => canOpen(state, s) && !isDone(state, s)) ?? screens[0])
      : null;
    let kind: StepState;
    if (done) kind = { kind: "done" };
    else if (step === "connect" && paid) kind = { kind: "waiting", on: waitingOn(state) };
    else if (reachable) kind = { kind: "todo" };
    else {
      const before = STEPS[Math.max(0, i - 1)];
      const answeredBefore = before.screens.every((screen) => isDone(state, screen));
      kind = { kind: "notYet", after: answeredBefore ? "save" : before.step };
    }
    return {
      chapter,
      step,
      state: kind,
      current: screens.includes(state.screen),
      share: done ? 1 : reachable ? answered / screens.length : 0,
      opens,
    };
  });
  return CHAPTERS.map((chapter) => {
    const own = steps
      .filter((s) => s.chapter === chapter)
      .map(({ step, state: kind, current, share, opens }) => ({
        step,
        state: kind,
        current,
        share,
        opens,
      }));
    return { chapter, steps: own, done: own.filter((s) => s.state.kind === "done").length };
  });
}

/** The chapter a screen belongs to: `arrive` opens the first, `built` closes it, `live` is the
 *  end of the last. */
export function chapterOf(screen: Screen): Chapter {
  if (screen === "arrive" || screen === "built") return "build";
  if (screen === "live") return "life";
  return STEPS.find(({ screens }) => screens.includes(screen))!.chapter;
}
