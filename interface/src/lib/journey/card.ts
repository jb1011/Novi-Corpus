/** What the card shows: the legal body as it stands, drawn from the state. Nothing is on it that
 *  is not true yet. */
import { filedNameOf } from "./company";
import {
  CHECKS,
  isFiled,
  ownsCompany,
  type CheckKey,
  type JourneyState,
  type Screen,
} from "./state";
import { HEAVY_ACTS, type Above } from "@/lib/legalBody/grantForm";
import {
  actsOn,
  calendarDay,
  heavierOn,
  limitIsWhole,
  sharedLimits,
  takesAmount,
  takesThirtyDays,
  utcToday,
  wholeDollars,
  type Permissions,
  type PermissionsLine,
} from "./permissions";
import { isStill } from "./steps";
import { BUILT, CARD } from "./words";

export type CardLine = "name" | "does" | "may" | "company" | "guardian" | "kit";
export type CardStatus = "draft" | "checking" | "accepted" | "filing" | "filed" | "live";
/** The line at the foot of the card: what is true now, or what is left. */
export type CardFoot =
  | CardStatus
  | "own"
  | "refused"
  | "names"
  | "alone"
  | "toSign"
  | "another";

/** One thing the agent may do, as a line of a table: its name, then its amounts or what stands in
 *  their place. */
export type MayRow = {
  of: PermissionsLine;
  says: string;
  /** Whether the line takes an amount. The amounts are null until its whole limit is given: half a
   *  limit is no limit. */
  limited: boolean;
  perAct: string | null;
  per30Days: string | null;
  /** In the place of the amounts: "With your signature", a day. Null for an act that is only on. */
  words: string | null;
  /** Above its limit, with the founder's signature. */
  signed: boolean;
};
export type CardMay = {
  rows: MayRow[];
  /** Some of the acts have an amount over thirty days: the table takes a third column. */
  thirty: boolean;
  /** What holds over the amounts, once all of them are given. "some": each line says its own. */
  above: Above | "some" | null;
};

export type Card = {
  /** Whose card it is. A company whose agent comes later has the card to itself, with a place left
   *  open on it. */
  of: "agent" | "company";
  /** The name typed, or null while there is none. */
  name: string | null;
  does: string | null;
  may: CardMay | null;
  company: { name: string; number: string | null } | null;
  checks: { check: CheckKey; passed: boolean }[];
  guardian: string;
  kit: "none" | "kept" | "recoverable";
  status: CardStatus;
  foot: CardFoot;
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
  ownCompany: "company",
  companyName: "company",
  companyDoes: "company",
  person: "guardian",
  residence: "guardian",
  identity: "guardian",
  reach: "guardian",
  kit: "kit",
};

const LINE_OPENS: Record<Exclude<CardLine, "company">, Screen> = {
  name: "name",
  does: "does",
  may: "may",
  guardian: "person",
  kit: "kit",
};
/** The question a line of the card opens again. */
export const opensFrom = (state: JourneyState, line: CardLine): Screen =>
  line === "company" ? (ownsCompany(state) ? "ownCompany" : "companyName") : LINE_OPENS[line];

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

/** 1250000 as "$1,250,000": the currency on the amount itself, where it is read. */
export const dollars = (amount: number): string => `$${groupDigits(amount)}`;

const amount = (typed: string): string => dollars(wholeDollars(typed)!);

export function mayOf(permissions: Permissions): CardMay | null {
  const row = (of: PermissionsLine, says: string, more: Partial<MayRow> = {}): MayRow => ({
    of,
    says,
    limited: false,
    perAct: null,
    per30Days: null,
    words: null,
    signed: false,
    ...more,
  });
  const acts = actsOn(permissions).map((act) => {
    if (!takesAmount(act)) return row(act, CARD.acts[act]);
    if (!limitIsWhole(permissions, act)) return row(act, CARD.acts[act], { limited: true });
    const { perAct, per30Days, above } = permissions.acts[act];
    return row(act, CARD.acts[act], {
      limited: true,
      perAct: amount(perAct),
      per30Days: takesThirtyDays(act) ? amount(per30Days) : null,
      signed: above === "guardian_signature",
    });
  });
  const heavier = HEAVY_ACTS.flatMap((act) => {
    const { mode, perAct } = permissions.heavyActs[act];
    if (mode === "guardian_signature") return row(act, CARD.acts[act], { words: CARD.withSignature });
    if (mode !== "alone") return [];
    const whole = wholeDollars(perAct);
    return row(act, CARD.acts[act], {
      limited: true,
      perAct: whole === null ? null : dollars(whole),
    });
  });
  const rows = [...acts, ...heavier];
  if (permissions.counterparties === "active_legal_body")
    rows.push(row("counterparties", CARD.dealsWith, { words: CARD.onlyLegalBodies }));
  const lastDay = permissions.ends === "date" ? calendarDay(permissions.endsOn) : null;
  if (lastDay !== null && lastDay > utcToday())
    rows.push(row("ends", CARD.until, { words: dayInWords(lastDay) }));
  if (rows.length === 0) return null;

  const limited = rows.filter((each) => each.limited);
  const signed = limited.filter((each) => each.signed).length;
  return {
    rows,
    thirty: rows.some((each) => each.per30Days !== null),
    above:
      limited.length === 0 || limited.some((each) => each.perAct === null)
        ? null
        : signed === limited.length
          ? "guardian_signature"
          : signed === 0
            ? "not_allowed"
            : "some",
  };
}

/** The same line as a sentence, for a text. */
export function mayLine({ says, perAct, per30Days, limited, words, signed }: MayRow): string {
  if (words !== null) return `${says}: ${words}`;
  if (!limited || perAct === null) return says;
  return `${says}: ${CARD.limit(perAct, per30Days, signed)}`;
}

/** What the agent may do, in one line: "5 things allowed, each with its own limit". */
export function mayInShort(permissions: Permissions): string {
  const acts = actsOn(permissions);
  const shared = sharedLimits(permissions);
  const limits = !acts.some(takesAmount)
    ? ""
    : shared === null
      ? BUILT.mayOwn
      : BUILT.mayUpTo(dollars(shared.perAct));
  return `${BUILT.mayCount(acts.length + heavierOn(permissions).length)}${limits}`;
}

/** The company as it is known: filed, or as the founder wrote it. */
function companyOn(state: JourneyState): Card["company"] {
  if (state.filedName !== null) return { name: state.filedName, number: state.filingNumber };
  if (ownsCompany(state)) {
    const name = state.ownCompany.name.trim();
    return name === "" ? null : { name, number: state.ownCompany.number.trim() || null };
  }
  const first = state.companyNames[0].trim();
  return first === "" ? null : { name: filedNameOf(first), number: null };
}

function standing(state: JourneyState): { status: CardStatus; foot: CardFoot } {
  const paid = state.paymentReference !== null;
  if (state.live) return { status: "live", foot: "live" };
  if (state.way === "agentOnly")
    return { status: "draft", foot: state.walletWritten ? "toSign" : "another" };
  if (ownsCompany(state)) {
    if (state.ourCheck === "sent") return { status: "checking", foot: "checking" };
    if (state.ourCheck === "refused") return { status: "draft", foot: "refused" };
    if (state.ourCheck === "none") return { status: "draft", foot: "own" };
    return { status: "accepted", foot: paid ? "toSign" : "accepted" };
  }
  if (isFiled(state))
    return { status: "filed", foot: state.way === "companyFirst" ? "alone" : "filed" };
  if (!paid) return { status: "draft", foot: "draft" };
  return { status: "filing", foot: state.filing === "refused" ? "names" : "filing" };
}

export function cardOf(state: JourneyState): Card {
  const passed = CHECKS.filter((check) => state.checks[check] === "passed").length;
  // The account that the kit recovers is made with the company, after the payment.
  const accountExists = state.paymentReference !== null || state.way === "agentOnly";
  return {
    of: state.way === "companyFirst" ? "company" : "agent",
    name: state.agentName.trim() || null,
    does: state.agentDoes.trim() || null,
    may: mayOf(state.permissions),
    company: companyOn(state),
    checks: CHECKS.map((check) => ({ check, passed: state.checks[check] === "passed" })),
    guardian: CARD.guardian(passed, CHECKS.length),
    kit: !state.kitKept ? "none" : accountExists ? "recoverable" : "kept",
    ...standing(state),
    filled: state.walletWritten,
    sealed: state.live,
    writing: WRITES[state.screen] ?? null,
    still: isStill(state.screen),
  };
}
