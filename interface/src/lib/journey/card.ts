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
import {
  HEAVY_ACTS,
  type ActKey,
  type GrantFormState,
} from "@/lib/legalBody/grantForm";
import {
  actsOn,
  calendarDay,
  grantOf,
  grantProblems,
  needsPerAct,
  sharedLimits,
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
  /** The acts that are on, and the sentences about them. */
  may: { acts: ActKey[]; terms: string[] } | null;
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

/** The sentences under the acts. While an amount or a choice is still missing there are none: half
 *  a limit is no limit. */
function termsOf(permissions: Permissions, grant: GrantFormState): string[] {
  if (grantProblems(grant).length > 0) return [];
  const terms: string[] = [];
  if (needsPerAct(permissions)) {
    const shared = sharedLimits(grant);
    terms.push(
      shared === null
        ? CARD.ownLimits
        : CARD.limits(
            groupDigits(shared.perAct),
            shared.per30Days === null ? null : groupDigits(shared.per30Days),
            shared.above === "guardian_signature",
          ),
    );
  }
  for (const act of HEAVY_ACTS)
    if (grant.heavyActs[act].mode === "alone")
      terms.push(CARD.heavyAlone(act, amount(grant.heavyActs[act].perAct)));
  const signed = HEAVY_ACTS.filter((act) => grant.heavyActs[act].mode === "guardian_signature");
  if (signed.length > 0) terms.push(CARD.heavySigned(signed));
  if (grant.counterparties === "active_legal_body") terms.push(CARD.onlyLegalBodies);
  if (grant.ends === "date") terms.push(CARD.until(dayInWords(calendarDay(grant.endsOn)!)));
  return terms;
}

export function mayOf(permissions: Permissions): Card["may"] {
  const acts = actsOn(permissions);
  const terms = termsOf(permissions, grantOf(permissions));
  return acts.length === 0 && terms.length === 0 ? null : { acts, terms };
}

/** What the agent may do, in one line: "5 things allowed, up to 500 US dollars per act". */
export function mayInShort(permissions: Permissions): string {
  const grant = grantOf(permissions);
  const heavy = HEAVY_ACTS.filter((act) => grant.heavyActs[act].mode !== "not_allowed");
  const shared = sharedLimits(grant);
  const limits = !needsPerAct(permissions)
    ? ""
    : shared === null
      ? BUILT.mayOwn
      : BUILT.mayUpTo(groupDigits(shared.perAct));
  return `${BUILT.mayCount(actsOn(permissions).length + heavy.length)}${limits}`;
}

/** The same as one text. */
export const mayText = (may: Card["may"]): string =>
  may === null
    ? ""
    : [...may.acts.map((act, i) => CARD.act(act, i, may.acts.length)), ...may.terms].join(" ");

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
