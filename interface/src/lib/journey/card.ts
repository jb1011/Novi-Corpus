/** What the card shows: the legal body as it stands, drawn from the state. Nothing is on it that
 *  is not true yet. */
import { filedNameOf } from "./company";
import {
  CHECKS,
  isFiled,
  type CheckKey,
  type JourneyState,
  type Screen,
} from "./state";
import { HEAVY_ACTS, type ActKey } from "@/lib/legalBody/grantForm";
import {
  actsOn,
  calendarDay,
  limitIsWhole,
  permissionsProblem,
  sharedLimits,
  takesAmount,
  takesThirtyDays,
  wholeDollars,
  type Permissions,
} from "./permissions";
import { isStill } from "./steps";
import { BUILT, CARD } from "./words";

export type CardLine = "name" | "does" | "may" | "company" | "guardian" | "kit";
export type CardStatus = "draft" | "filing" | "filed" | "live";

export type Card = {
  /** The name typed, or null while there is none. */
  name: string | null;
  does: string | null;
  /** The acts that are on, each with its own limit when they differ, and the sentences about them. */
  may: { acts: { act: ActKey; says: string; limit: string }[]; terms: string[] } | null;
  company: { name: string; number: string | null } | null;
  checks: { check: CheckKey; passed: boolean }[];
  guardian: string;
  kit: "none" | "kept" | "recoverable";
  status: CardStatus;
  /** The agent's wallet is on its identity: its mark fills in. */
  filled: boolean;
  sealed: boolean;
  /** The line the open question writes on. */
  writing: CardLine | null;
  /** The card lies flat: nothing moves on this screen. */
  still: boolean;
};

const WRITES: Partial<Record<Screen, CardLine>> = {
  name: "name",
  does: "does",
  may: "may",
  hasCompany: "company",
  companyName: "company",
  companyDoes: "company",
  person: "guardian",
  residence: "guardian",
  identity: "guardian",
  reach: "guardian",
  kit: "kit",
};

/** The question a line of the card opens again. */
export const LINE_OPENS: Record<CardLine, Screen> = {
  name: "name",
  does: "does",
  may: "may",
  company: "companyName",
  guardian: "person",
  kit: "kit",
};

/** 1250000 as 1,250,000. Not `toLocaleString`, whose output depends on the machine. */
export function groupDigits(amount: number): string {
  return String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "2027-06-30" as "30 June 2027", the same on every machine. */
export function dayInWords(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return `${date} ${MONTHS[month - 1]} ${year}`;
}

const amount = (typed: string): string => groupDigits(wholeDollars(typed)!);

/** The limit after an act, once it is whole: half a limit is no limit. */
function limitOf(permissions: Permissions, act: ActKey): string {
  if (!limitIsWhole(permissions, act)) return "";
  const { perAct, per30Days } = permissions.acts[act];
  return CARD.actLimit(amount(perAct), takesThirtyDays(act) ? amount(per30Days) : null);
}

/** The sentences under the acts: what holds for all of them, and what the founder changed in the
 *  rest. While anything is missing or wrong there are none. */
function termsOf(permissions: Permissions): string[] {
  if (permissionsProblem(permissions) !== null) return [];
  const terms: string[] = [];
  const limited = actsOn(permissions).filter(takesAmount);
  const shared = sharedLimits(permissions);
  if (shared !== null)
    terms.push(
      CARD.limits(
        groupDigits(shared.perAct),
        shared.per30Days === null ? null : groupDigits(shared.per30Days),
        shared.above === "guardian_signature",
      ),
    );
  else if (limited.length > 0) {
    const signed = limited.filter((act) => permissions.acts[act].above === "guardian_signature");
    terms.push(
      CARD.unit,
      signed.length === limited.length
        ? CARD.aboveAll.guardian_signature
        : signed.length === 0
          ? CARD.aboveAll.not_allowed
          : CARD.aboveSome(signed),
    );
  }
  for (const act of HEAVY_ACTS)
    if (permissions.heavyActs[act].mode === "alone")
      terms.push(CARD.heavyAlone(act, amount(permissions.heavyActs[act].perAct)));
  const beside = HEAVY_ACTS.filter((act) => permissions.heavyActs[act].mode === "guardian_signature");
  if (beside.length > 0) terms.push(CARD.heavySigned(beside));
  if (permissions.counterparties === "active_legal_body") terms.push(CARD.onlyLegalBodies);
  if (permissions.ends === "date")
    terms.push(CARD.until(dayInWords(calendarDay(permissions.endsOn)!)));
  return terms;
}

export function mayOf(permissions: Permissions): Card["may"] {
  const oneForAll = sharedLimits(permissions) !== null;
  const acts = actsOn(permissions).map((act, i) => ({
    act,
    says: CARD.act(act, i),
    limit: oneForAll ? "" : limitOf(permissions, act),
  }));
  const terms = termsOf(permissions);
  return acts.length === 0 && terms.length === 0 ? null : { acts, terms };
}

/** What the agent may do, in one line: "5 things allowed, each with its own limit". */
export function mayInShort(permissions: Permissions): string {
  const acts = actsOn(permissions);
  const heavy = HEAVY_ACTS.filter((act) => permissions.heavyActs[act].mode !== "not_allowed");
  const shared = sharedLimits(permissions);
  const limits = !acts.some(takesAmount)
    ? ""
    : shared === null
      ? BUILT.mayOwn
      : BUILT.mayUpTo(groupDigits(shared.perAct));
  return `${BUILT.mayCount(acts.length + heavy.length)}${limits}`;
}

/** The same as one text. */
export const mayText = (may: Card["may"]): string =>
  may === null
    ? ""
    : [
        ...may.acts.map(({ says, limit }, i) => says + limit + (i === may.acts.length - 1 ? "." : ",")),
        ...may.terms,
      ].join(" ");

export function cardOf(state: JourneyState): Card {
  const passed = CHECKS.filter((check) => state.checks[check] === "passed").length;
  const firstName = state.companyNames[0].trim();
  const paid = state.paymentReference !== null;
  const status: CardStatus = state.live
    ? "live"
    : isFiled(state)
      ? "filed"
      : paid
        ? "filing"
        : "draft";
  return {
    name: state.agentName.trim() || null,
    does: state.agentDoes.trim() || null,
    may: mayOf(state.permissions),
    company:
      state.filedName !== null
        ? { name: state.filedName, number: state.filingNumber }
        : firstName === ""
          ? null
          : { name: filedNameOf(firstName), number: null },
    checks: CHECKS.map((check) => ({ check, passed: state.checks[check] === "passed" })),
    guardian: CARD.guardian(passed, CHECKS.length),
    // The account that the kit recovers exists only after the payment.
    kit: !state.kitKept ? "none" : paid ? "recoverable" : "kept",
    status,
    filled: state.walletWritten,
    sealed: state.live,
    writing: WRITES[state.screen] ?? null,
    still: isStill(state.screen),
  };
}
