/**
 * The path: chapters, steps, one screen per question. What is done, what can be opened, and where a
 * founder who comes back lands. Functions of the state and nothing else.
 *
 * There is one page and several ways through it. A way is an order of the same screens
 * (`screensOf`) and the steps they make (`stepsOf`); everything below follows from those two.
 */
import {
  CHECKS,
  DOES_MAX,
  FILING_STAGES,
  agentMayConnect,
  applyEvent,
  charterKey,
  declarationKey,
  isFiled,
  ownsCompany,
  prefilled,
  type FilingStage,
  type JourneyEvent,
  type JourneyState,
  type Screen,
} from "./state";
import { filedNameOf, nameProblems, ownCompanyProblem, purposeProblem } from "./company";
import { permissionsProblem } from "./permissions";

export type Chapter = "build" | "official" | "life";
export const CHAPTERS: readonly Chapter[] = ["build", "official", "life"];

export type Step =
  | "agent"
  | "company"
  /** A company whose agent comes later is the founder's, not yet an agent's. */
  | "yourCompany"
  | "you"
  | "kit"
  | "pay"
  /** For a company the founder already owns: the Charter, the declaration and our check of it, and
   *  the payment only after that. */
  | "check"
  | "payAlone"
  | "connect"
  | "filing"
  | "agentConnects"
  | "sign";

/** A step with no screen has nothing to ask in this way through: it was done before, or, for
 *  `needsAgent`, it cannot be done yet. */
export type StepOnPath = {
  step: Step;
  chapter: Chapter;
  screens: readonly Screen[];
  needsAgent?: true;
};

const PREPARE: readonly Screen[] = ["name", "does", "may"];

/** The steps of the way the founder is on, in order, each with its screens. */
export function stepsOf(state: JourneyState): readonly StepOnPath[] {
  const { way, known } = state;
  if (way === "agentOnly")
    return [
      { step: "agent", chapter: "build", screens: [...PREPARE, "connect"] },
      { step: "sign", chapter: "life", screens: ["sign"] },
    ];
  const save: readonly Screen[] = known ? [] : ["save"];
  const founder: readonly StepOnPath[] = [
    { step: "you", chapter: "official", screens: known ? [] : CHECKS },
    { step: "kit", chapter: "official", screens: known ? [] : ["kit"] },
  ];
  if (way === "companyFirst")
    return [
      { step: "yourCompany", chapter: "build", screens: ["companyName", "companyDoes", ...save] },
      ...founder,
      { step: "pay", chapter: "official", screens: ["review", "checkout"] },
      { step: "filing", chapter: "life", screens: ["receipt", "wait"] },
      { step: "sign", chapter: "life", screens: [], needsAgent: true },
    ];
  const agent: StepOnPath = { step: "agent", chapter: "build", screens: [...PREPARE, ...save] };
  if (ownsCompany(state))
    return [
      agent,
      { step: "company", chapter: "build", screens: ["hasCompany", "ownCompany"] },
      ...founder,
      { step: "check", chapter: "official", screens: ["review", "ourCheck"] },
      { step: "payAlone", chapter: "official", screens: ["checkout"] },
      { step: "agentConnects", chapter: "life", screens: ["receipt", "connect"] },
      { step: "sign", chapter: "life", screens: ["sign"] },
    ];
  return [
    agent,
    { step: "company", chapter: "build", screens: ["hasCompany", "companyName", "companyDoes"] },
    ...founder,
    { step: "pay", chapter: "official", screens: ["review", "checkout"] },
    { step: "connect", chapter: "life", screens: ["receipt", "wait"] },
    { step: "sign", chapter: "life", screens: ["sign"] },
  ];
}

/** The screens of the way the founder is on, in order. The arrival, the end of the first chapter
 *  and the last screen belong to no step. */
export function screensOf(state: JourneyState): readonly Screen[] {
  const asked = stepsOf(state).flatMap(({ step, screens }) =>
    step === "company" ? [...screens, "built" as const] : screens,
  );
  return [
    ...(state.known ? [] : ["arrive" as const]),
    ...asked,
    state.way === "companyFirst" ? "filed" : "live",
  ];
}

/** Nothing moves here: the review, the payment and the signature. */
const STILL: ReadonlySet<Screen> = new Set<Screen>(["review", "checkout", "sign"]);
export const isStill = (screen: Screen): boolean => STILL.has(screen);

/** How far along its way a screen is. */
export const placeOf = (state: JourneyState): number =>
  Math.max(0, screensOf(state).indexOf(state.screen));

export function stepOf(state: JourneyState): Step | null {
  return stepsOf(state).find(({ screens }) => screens.includes(state.screen))?.step ?? null;
}

/** Where a screen sits among the questions of its step, or null when it is the only one. */
export function placeInStep(state: JourneyState): { at: number; of: number } | null {
  const screens = stepsOf(state).find((s) => s.screens.includes(state.screen))?.screens ?? [];
  return screens.length > 1 ? { at: screens.indexOf(state.screen) + 1, of: screens.length } : null;
}

/** Read and confirmed as it stands now: an answer changed since then makes another Charter. */
export const charterIsRead = (state: JourneyState): boolean =>
  state.charterReadOf !== null && state.charterReadOf === charterKey(state);
export const declarationIsRead = (state: JourneyState): boolean =>
  state.declarationReadOf !== null && state.declarationReadOf === declarationKey(state);

/** "Later" is offered where something can still be done with no account: not on a company that is
 *  there already, whose next question needs one. */
export const mayWaitToSave = (state: JourneyState): boolean =>
  state.way === "agentFirst" && !ownsCompany(state);

/** Whether what a screen asks for is given. */
export function isDone(state: JourneyState, screen: Screen): boolean {
  switch (screen) {
    case "arrive":
      return true;
    case "comeBack":
      return false;
    case "name":
      return state.agentName.trim() !== "";
    case "does":
      return state.agentDoes.trim() !== "" && state.agentDoes.trim().length <= DOES_MAX;
    case "may":
      return permissionsProblem(state.permissions) === null;
    case "save":
      // Said before the company was chosen, "Later" stands: the company's question asks again.
      return state.account !== null || (state.saveLater && state.way === "agentFirst");
    case "hasCompany":
      // What shows that a company is theirs is sent to us, so it needs the account.
      return state.companyKind === "new" || (ownsCompany(state) && state.account !== null);
    case "ownCompany":
      return ownCompanyProblem(state.ownCompany) === null && state.proofGiven;
    case "companyName":
      // Three other names are done once they are sent.
      return (
        state.filing !== "refused" &&
        nameProblems(state.companyNames, state.refusedNames).every((problem) => problem === null)
      );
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
      if (ownsCompany(state)) return state.ourCheck !== "none";
      return charterIsRead(state) && state.taxNumber !== "asked" && state.payMethod !== null;
    case "ourCheck":
      return state.ourCheck === "accepted";
    case "checkout":
    case "receipt":
      return state.paymentReference !== null;
    case "wait":
      return isFiled(state) && (state.way === "companyFirst" || state.walletWritten);
    case "connect":
      return state.walletWritten;
    // The company is filed, and there is nothing more to ask until its agent comes.
    case "filed":
      return false;
    case "sign":
    case "live":
      return state.live;
  }
}

/** The first screen that can still be opened. What is paid for, and what we are checking, can no
 *  longer change, and is not asked for again. */
function firstOpen(state: JourneyState): Screen | null {
  if (state.paymentReference !== null) return "receipt";
  return state.ourCheck === "none" ? null : "ourCheck";
}

/** The screens between the first that can still be opened and the first whose answer is missing. */
function openScreens(state: JourneyState): readonly Screen[] {
  if (state.live) return ["live"];
  const screens = screensOf(state);
  const first = firstOpen(state);
  const open = first === null ? screens : screens.slice(screens.indexOf(first));
  const missing = open.findIndex((screen) => !isDone(state, screen));
  return missing === -1 ? open : open.slice(0, missing + 1);
}

/** Wyoming refused the names: that question is open again, though the company is paid for. */
const namesAreAsked = (state: JourneyState): boolean => state.filing === "refused";

/** The founder's open step: the first screen whose answer is missing. */
export function openScreen(state: JourneyState): Screen {
  return namesAreAsked(state) ? "companyName" : openScreens(state).at(-1)!;
}

export function canOpen(state: JourneyState, screen: Screen): boolean {
  if (screen === "comeBack") return !state.live;
  if (screen === "companyName" && namesAreAsked(state)) return true;
  return openScreens(state).includes(screen);
}

/** Moves to a screen, or stays where it is when that screen is not open. */
export function goTo(state: JourneyState, screen: Screen): JourneyState {
  return canOpen(state, screen) && screen !== state.screen ? prefilled({ ...state, screen }) : state;
}

/** The screen that follows an answer. After a correction it is the review again, not every question
 *  in between. */
export function goNext(state: JourneyState): JourneyState {
  if (!isDone(state, state.screen)) return state;
  if (state.screen === "ownCompany" && state.refusedFor !== null)
    return goTo(state, openScreen(state));
  const screens = screensOf(state);
  const next = screens[screens.indexOf(state.screen) + 1];
  return next === undefined ? state : goTo(state, next);
}

export function previousScreen(state: JourneyState): Screen | null {
  if (state.screen === "comeBack") return state.account === null ? "arrive" : null;
  if (state.screen === "companyName" && namesAreAsked(state)) return "wait";
  const screens = screensOf(state);
  const previous = screens[screens.indexOf(state.screen) - 1];
  return previous !== undefined && canOpen(state, previous) ? previous : null;
}

/** Where a founder who comes back lands: where they were, or their open step. */
export function landing(state: JourneyState): JourneyState {
  return canOpen(state, state.screen) ? state : { ...state, screen: openScreen(state) };
}

/** An event, and what moves the founder on by itself: the payment opens the receipt, the legal body
 *  on the chain opens the last screen, and another way through opens on its first question. */
export function advance(state: JourneyState, event: JourneyEvent): JourneyState {
  const next = applyEvent(state, event);
  switch (event.type) {
    case "way":
      return { ...next, screen: event.value === "companyFirst" ? "companyName" : "name" };
    case "signedIn":
      // The founder has an account already: there is nothing to save, and no check to make.
      return event.known && state.screen === "save"
        ? prefilled({ ...next, screen: openScreen(next) })
        : next;
    case "declared":
      return { ...next, screen: "ourCheck" };
    case "corrects":
      return { ...next, screen: "ownCompany" };
    case "formsInstead":
      return { ...next, screen: "companyName" };
    case "paid":
      return { ...next, screen: "receipt" };
    case "namesSent":
      return { ...next, screen: "wait" };
    case "live":
      return { ...next, screen: "live" };
    default:
      return next;
  }
}

export type FilingStop = {
  stage: Exclude<FilingStage, "none" | "refused">;
  kind: "done" | "now" | "stopped" | "next";
};
/** The filing as it is drawn: the server's own stages, and no other. Only the state's own work goes
 *  on for a while; every other stage is reached or it is not. */
export function filingOf(state: JourneyState): FilingStop[] {
  const refused = state.filing === "refused";
  const reached = FILING_STAGES.indexOf(refused ? "inProgress" : (state.filing as "paid"));
  return FILING_STAGES.flatMap((stage, i) =>
    stage === "none"
      ? []
      : [
          {
            stage,
            kind:
              i > reached
                ? "next"
                : i < reached || stage !== "inProgress"
                  ? "done"
                  : refused
                    ? "stopped"
                    : "now",
          },
        ],
  );
}

/** Which of the three names Wyoming filed, from 0, or null while it has filed none of them. */
export function filedChoice({ filedName, companyNames }: JourneyState): number | null {
  const at = companyNames.findIndex((name) => filedNameOf(name) === filedName);
  return at === -1 ? null : at;
}

// ---------------------------------------------------------------------------------------------
// The path as it is drawn
// ---------------------------------------------------------------------------------------------

export type WaitingOn = "you" | "agent" | "wyoming" | "novi";
/** The four states of the design. `notYet` names the one thing it waits for: the step before it, the
 *  founder's account, or an agent that is not there yet. A step that was refused is to do again, and
 *  says why. */
export type StepState =
  | { kind: "done" }
  | { kind: "todo"; because?: "names" | "ourCheck" }
  | { kind: "waiting"; on: WaitingOn }
  | { kind: "notYet"; after: Step | "save" | "anAgent" };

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
  if (state.ourCheck === "sent") return "novi";
  if (state.way === "companyFirst") return "wyoming";
  if (state.agentWallet === null) return "agent";
  if (!state.walletWritten) return "you";
  return "wyoming";
}

function stateOf(state: JourneyState, steps: readonly StepOnPath[], i: number): StepState {
  const { screens, needsAgent } = steps[i];
  if (needsAgent) return { kind: "notYet", after: "anAgent" };
  if (screens.includes("companyName") && namesAreAsked(state))
    return { kind: "todo", because: "names" };
  const order = screensOf(state);
  const first = firstOpen(state);
  const closed = first !== null && order.indexOf(screens.at(-1)!) < order.indexOf(first);
  if (state.live || closed || screens.every((screen) => isDone(state, screen)))
    return { kind: "done" };
  if (screens.includes("ourCheck") && state.ourCheck === "sent") return { kind: "waiting", on: "novi" };
  if (screens.includes("ourCheck") && state.ourCheck === "refused")
    return { kind: "todo", because: "ourCheck" };
  const connects = screens.find((screen) => screen === "wait" || screen === "connect");
  const waits =
    connects !== undefined &&
    (state.paymentReference !== null || (agentMayConnect(state) && canOpen(state, connects)));
  if (waits) return { kind: "waiting", on: waitingOn(state) };
  if (screens.some((screen) => canOpen(state, screen))) return { kind: "todo" };
  // The step before it that asks for something: one that asks for nothing holds nobody up.
  const before = steps.slice(0, i).findLast((step) => step.screens.length > 0) ?? steps[0];
  const answered = before.screens.every((screen) => isDone(state, screen));
  return { kind: "notYet", after: answered ? "save" : before.step };
}

export function pathOf(state: JourneyState): PathChapter[] {
  const all = stepsOf(state);
  const steps = all.map(({ step, chapter, screens }, i) => {
    const kind = stateOf(state, all, i);
    const open = screens.filter((screen) => canOpen(state, screen));
    const answered = screens.filter((screen) => isDone(state, screen)).length;
    const share = kind.kind === "done" ? 1 : open.length > 0 ? answered / screens.length : 0;
    return {
      chapter,
      drawn: {
        step,
        state: kind,
        current: screens.includes(state.screen),
        share,
        opens: open.find((screen) => !isDone(state, screen)) ?? open[0] ?? null,
      },
    };
  });
  return CHAPTERS.flatMap((chapter) => {
    const own = steps.filter((s) => s.chapter === chapter).map(({ drawn }) => drawn);
    return own.length === 0
      ? []
      : [{ chapter, steps: own, done: own.filter((s) => s.state.kind === "done").length }];
  });
}

/** The chapter a screen belongs to: the arrival opens the first, `built` closes it, and the last
 *  screen of every way ends the last. */
export function chapterOf(state: JourneyState): Chapter {
  const { screen } = state;
  if (screen === "arrive" || screen === "comeBack" || screen === "built") return "build";
  return stepsOf(state).find(({ screens }) => screens.includes(screen))?.chapter ?? "life";
}
