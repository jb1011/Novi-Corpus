/**
 * What the agent may do: one grant, line by line.
 *
 * Seven kinds of act, each with its own amount and its own answer to what is above it. Buying,
 * paying and hiring also take an amount over thirty days. Then what the screen keeps closed until
 * somebody asks for it: the four heavier acts, who the agent may deal with, and an end date.
 *
 * No act is on at the start and no amount is filled in. Above its limit an act turned on is not
 * allowed until the founder ticks "with your signature": there are only those two answers, so they
 * are one box, and it starts unticked. Nothing else here proposes a value. The lines
 * and the kind of amount each takes are the server's (`ACT_LINES`). The rules are the server's too
 * (`legalBody/grant.ts` and `orderGrant.ts` in the backend), checked here so that the founder sees
 * them while choosing.
 */
import {
  ACT_LINES,
  HEAVY_ACTS,
  emptyGrantFormState,
  grantFromState,
  type Above,
  type ActKey,
  type ActLineState,
  type GrantFormState,
  type HeavyAct,
  type HeavyMode,
} from "@/lib/legalBody/grantForm";

/** The greatest amount a line takes, in whole US dollars. */
export const AMOUNT_MAX = 1_000_000_000;

/** The settings the product offers for each heavier act. */
export const HEAVY_MODES_OFFERED: Record<HeavyAct, readonly HeavyMode[]> = {
  employ: ["not_allowed", "guardian_signature"],
  borrow: ["not_allowed", "guardian_signature", "alone"],
  guarantee: ["not_allowed", "guardian_signature", "alone"],
  transferProperty: ["not_allowed", "guardian_signature"],
};

/** The two groups the acts are shown in: what brings work and money in, and what spends. */
export const ACT_GROUPS = {
  work: ["provideServices", "acceptEngagement", "issueInvoice", "receivePayment"],
  spend: ["buy", "pay", "engageContractor"],
} as const satisfies Record<string, readonly ActKey[]>;

/** Amounts are the text typed. */
export type Permissions = GrantFormState;

export type PermissionsLine = ActKey | HeavyAct | "counterparties" | "ends";
export type PermissionsProblem =
  | "noAct"
  | "invoicesNeedPayments"
  | "perAct"
  | "tooMuch"
  | "per30Days"
  | "per30DaysBelowPerAct"
  | "above"
  | "counterparties"
  | "ends"
  | "endsOn"
  | "endsPast";
/** What is missing or wrong, and on which line. That nothing is on is about no line. */
export type Found = { problem: PermissionsProblem; line: PermissionsLine | null };

const kindOf = (act: ActKey) => ACT_LINES.find(({ key }) => key === act)!.kind;
export const takesAmount = (act: ActKey): boolean => kindOf(act) !== "flag";
export const takesThirtyDays = (act: ActKey): boolean => kindOf(act) === "spend";

/** Nothing is on. What the screen keeps closed stands as it says there: none of the heavier acts,
 *  anyone to deal with, no end date. */
export function emptyPermissions(): Permissions {
  return { ...emptyGrantFormState(), counterparties: "anyone", ends: "none" };
}

// ---------------------------------------------------------------------------------------------
// The founder's answers
// ---------------------------------------------------------------------------------------------

/** Switches one act. Invoices bring payments with them, and leave with them. An act that takes a
 *  limit is turned on with nothing allowed above it, until the founder ticks the box. */
export function toggleAct(permissions: Permissions, act: ActKey): Permissions {
  const on = !permissions.acts[act].allowed;
  const having = (acts: Permissions["acts"], key: ActKey, allowed: boolean) => {
    const line = acts[key];
    const above = allowed && takesAmount(key) && line.above === "" ? "not_allowed" : line.above;
    return { ...acts, [key]: { ...line, allowed, above } };
  };
  let acts = having(permissions.acts, act, on);
  if (act === "issueInvoice" && on) acts = having(acts, "receivePayment", true);
  if (act === "receivePayment" && !on) acts = having(acts, "issueInvoice", false);
  return { ...permissions, acts };
}

/** The acts that are on, take a limit, and have no amount of it yet. The box above the limit
 *  starts with a value, so it does not count as something the founder gave. */
const withoutLimits = (permissions: Permissions): ActKey[] =>
  actsOn(permissions).filter((act) => {
    const { perAct, per30Days } = permissions.acts[act];
    return takesAmount(act) && [perAct, per30Days].every((part) => part.trim() === "");
  });

/** The first act whose limits are whole, with the acts that still have none and could take the same
 *  ones, or null. The founder is offered their own words again, never a value of ours. */
export function limitsToRepeat(permissions: Permissions): { from: ActKey; to: ActKey[] } | null {
  const from = actsOn(permissions).find((act) => limitIsWhole(permissions, act));
  const to = withoutLimits(permissions);
  return from === undefined || to.length === 0 ? null : { from, to };
}

/** Gives the limits of one act to the acts that have none. An amount over thirty days goes only
 *  where there is one to give and a place for it. */
export function repeatLimits(permissions: Permissions, from: ActKey): Permissions {
  const { perAct, per30Days, above } = permissions.acts[from];
  const acts = { ...permissions.acts };
  for (const act of withoutLimits(permissions))
    acts[act] = {
      ...acts[act],
      perAct,
      per30Days: takesThirtyDays(act) && takesThirtyDays(from) ? per30Days : "",
      above,
    };
  return { ...permissions, acts };
}

/** The grant as the server takes it: numbers for the amounts, a calendar day for the end. */
export function grantJson(grant: Permissions): Record<string, unknown> {
  const plain = (typed: string): string => String(wholeDollars(typed) ?? typed);
  const line = (l: ActLineState): ActLineState => ({
    ...l,
    perAct: plain(l.perAct),
    per30Days: plain(l.per30Days),
  });
  return grantFromState({
    ...grant,
    acts: Object.fromEntries(
      ACT_LINES.map(({ key }) => [key, line(grant.acts[key])]),
    ) as GrantFormState["acts"],
    heavyActs: Object.fromEntries(
      HEAVY_ACTS.map((act) => {
        const heavy = grant.heavyActs[act];
        return [act, { ...heavy, perAct: plain(heavy.perAct) }];
      }),
    ) as GrantFormState["heavyActs"],
    endsOn: calendarDay(grant.endsOn) ?? grant.endsOn,
  });
}

// ---------------------------------------------------------------------------------------------
// What was typed
// ---------------------------------------------------------------------------------------------

/** A whole number of US dollars, at least 1, or null. "1,000" and "1 000" are read as a thousand;
 *  "1,5" and "1.5" are not whole and are refused, never rounded. */
export function wholeDollars(typed: string): number | null {
  const text = typed.trim();
  const plain = /^[1-9][0-9]{0,2}([ ,][0-9]{3})+$/.test(text) ? text.replace(/[ ,]/g, "") : text;
  if (!/^[1-9][0-9]*$/.test(plain)) return null;
  const amount = Number(plain);
  return Number.isSafeInteger(amount) ? amount : null;
}

/** An amount that is typed and wrong. One that is still missing is not an error. */
export const amountIsWrong = (typed: string): boolean =>
  typed.trim() !== "" && amountProblem(typed) !== null;

/** The day typed as year-month-day, written `YYYY-MM-DD`, or null when there is no such day. */
export function calendarDay(typed: string): string | null {
  const parts = /^\s*(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(typed);
  if (parts === null) return null;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const written = [parts[1], String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === written
    ? written
    : null;
}

export const utcToday = (): string => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------------------------

const amountProblem = (typed: string): "perAct" | "tooMuch" | null => {
  const amount = wholeDollars(typed);
  return amount === null ? "perAct" : amount > AMOUNT_MAX ? "tooMuch" : null;
};

function lineProblem(act: ActKey, line: ActLineState): PermissionsProblem | null {
  if (!line.allowed || !takesAmount(act)) return null;
  const perAct = amountProblem(line.perAct);
  if (perAct !== null) return perAct;
  if (takesThirtyDays(act)) {
    const per30Days = amountProblem(line.per30Days);
    if (per30Days !== null) return per30Days === "perAct" ? "per30Days" : per30Days;
    if (wholeDollars(line.per30Days)! < wholeDollars(line.perAct)!) return "per30DaysBelowPerAct";
  }
  return line.above === "" ? "above" : null;
}

/** Whether an act is on with its whole limit: the amounts it takes, and what is above them. */
export const limitIsWhole = (permissions: Permissions, act: ActKey): boolean =>
  permissions.acts[act].allowed &&
  takesAmount(act) &&
  lineProblem(act, permissions.acts[act]) === null;

/** Everything missing or wrong, in the order the screen shows it: one problem a line. `today` is a
 *  UTC day, `YYYY-MM-DD`. */
export function permissionsProblems(grant: Permissions, today: string = utcToday()): Found[] {
  const found: Found[] = [];
  const nothing =
    ACT_LINES.every(({ key }) => !grant.acts[key].allowed) &&
    HEAVY_ACTS.every((act) => grant.heavyActs[act].mode === "not_allowed");
  if (nothing) found.push({ problem: "noAct", line: null });
  for (const { key } of ACT_LINES) {
    const problem = lineProblem(key, grant.acts[key]);
    if (problem !== null) found.push({ problem, line: key });
  }
  if (grant.acts.issueInvoice.allowed && !grant.acts.receivePayment.allowed)
    found.push({ problem: "invoicesNeedPayments", line: "receivePayment" });
  for (const act of HEAVY_ACTS) {
    const { mode, perAct } = grant.heavyActs[act];
    const problem = mode === "alone" ? amountProblem(perAct) : null;
    if (problem !== null) found.push({ problem, line: act });
  }
  if (grant.counterparties === "") found.push({ problem: "counterparties", line: "counterparties" });
  if (grant.ends === "") found.push({ problem: "ends", line: "ends" });
  if (grant.ends === "date") {
    const day = calendarDay(grant.endsOn);
    if (day === null) found.push({ problem: "endsOn", line: "ends" });
    else if (day <= today) found.push({ problem: "endsPast", line: "ends" });
  }
  return found;
}

/** The first thing to put right, or null. */
export const permissionsProblem = (permissions: Permissions, today?: string): Found | null =>
  permissionsProblems(permissions, today)[0] ?? null;

// ---------------------------------------------------------------------------------------------
// What the card reads
// ---------------------------------------------------------------------------------------------

export const actsOn = (permissions: Permissions): ActKey[] =>
  ACT_LINES.filter(({ key }) => permissions.acts[key].allowed).map(({ key }) => key);

export const heavierOn = (permissions: Permissions): HeavyAct[] =>
  HEAVY_ACTS.filter((act) => permissions.heavyActs[act].mode !== "not_allowed");

/** The acts whose examples a founder reads most easily come first. */
const EXAMPLES: readonly ActKey[] = [
  "issueInvoice",
  "buy",
  "pay",
  "provideServices",
  "acceptEngagement",
  "engageContractor",
];
const NOT_ON_EXAMPLES: readonly HeavyAct[] = ["borrow", "employ", "guarantee", "transferProperty"];

/** What the agent's signature is worth, on examples taken from the founder's own answers: an act
 *  with its whole limit, and one that is not on. Null while there is none. */
export function signingExamples(permissions: Permissions): {
  on: { act: ActKey; perAct: number; above: Above } | null;
  notOn: ActKey | HeavyAct | null;
} {
  const act = EXAMPLES.find((each) => limitIsWhole(permissions, each));
  const above = act === undefined ? "" : permissions.acts[act].above;
  return {
    on:
      act === undefined || above === ""
        ? null
        : { act, perAct: wholeDollars(permissions.acts[act].perAct)!, above },
    notOn:
      NOT_ON_EXAMPLES.find((each) => permissions.heavyActs[each].mode === "not_allowed") ??
      EXAMPLES.find((each) => !permissions.acts[each].allowed) ??
      null,
  };
}

/** The limits when every act has the same ones, or null when they differ or one is missing. */
export function sharedLimits(
  grant: Permissions,
): { perAct: number; per30Days: number | null; above: Above } | null {
  const lines = ACT_LINES.filter(({ key }) => grant.acts[key].allowed && takesAmount(key));
  const first = lines[0];
  if (first === undefined) return null;
  const spending = lines.filter(({ key }) => takesThirtyDays(key));
  const { perAct, above } = grant.acts[first.key];
  const amount = wholeDollars(perAct);
  if (amount === null || above === "") return null;
  const per30Days = spending[0] ? wholeDollars(grant.acts[spending[0].key].per30Days) : null;
  const same =
    lines.every(
      ({ key }) => wholeDollars(grant.acts[key].perAct) === amount && grant.acts[key].above === above,
    ) && spending.every(({ key }) => wholeDollars(grant.acts[key].per30Days) === per30Days);
  return same ? { perAct: amount, per30Days, above } : null;
}
