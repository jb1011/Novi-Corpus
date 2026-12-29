/**
 * What the agent may do, in two forms over one grant.
 *
 * The short form: seven kinds of act, one amount per act, one amount over thirty days, and what
 * happens above them. The full form: each line on its own, the four heavier acts, who the agent may
 * deal with and an end date. The short form stands for a full one in which those last three are
 * fixed (`fullFromShort`), and the screen says so. Whatever the form, `grantOf` is the one grant the
 * card, the Charter and the server read.
 *
 * Both start empty, and nothing here proposes a value. The lines and the kind of amount each takes
 * are the server's (`ACT_LINES`). The rules are the server's too (`legalBody/grant.ts` and
 * `orderGrant.ts` in the backend), checked here so that the founder sees them while choosing.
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

export type Permissions = {
  /** The short form. Amounts are the text typed. */
  acts: Record<ActKey, boolean>;
  perAct: string;
  per30Days: string;
  above: "" | Above;
  /** The full form, or null while the short one is the form that counts. */
  full: GrantFormState | null;
};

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
/** What is missing or wrong, and on which line of the full form. The short form has no lines. */
export type Found = { problem: PermissionsProblem; line: PermissionsLine | null };

const kindOf = (act: ActKey) => ACT_LINES.find(({ key }) => key === act)!.kind;
export const takesAmount = (act: ActKey): boolean => kindOf(act) !== "flag";
export const takesThirtyDays = (act: ActKey): boolean => kindOf(act) === "spend";

export function emptyPermissions(): Permissions {
  return {
    acts: {
      provideServices: false,
      acceptEngagement: false,
      issueInvoice: false,
      receivePayment: false,
      buy: false,
      pay: false,
      engageContractor: false,
    },
    perAct: "",
    per30Days: "",
    above: "",
    full: null,
  };
}

// ---------------------------------------------------------------------------------------------
// The two forms
// ---------------------------------------------------------------------------------------------

/** Switches one act of the short form. Invoices bring payments with them, and leave with them. */
export function toggleAct(permissions: Permissions, act: ActKey): Permissions {
  const on = !permissions.acts[act];
  const acts = { ...permissions.acts, [act]: on };
  if (act === "issueInvoice" && on) acts.receivePayment = true;
  if (act === "receivePayment" && !on) acts.issueInvoice = false;
  return { ...permissions, acts };
}

/** The same on the full form. */
export function toggleLine(grant: GrantFormState, act: ActKey): GrantFormState {
  const on = !grant.acts[act].allowed;
  const having = (acts: GrantFormState["acts"], key: ActKey, allowed: boolean) => ({
    ...acts,
    [key]: { ...acts[key], allowed },
  });
  let acts = having(grant.acts, act, on);
  if (act === "issueInvoice" && on) acts = having(acts, "receivePayment", true);
  if (act === "receivePayment" && !on) acts = having(acts, "issueInvoice", false);
  return { ...grant, acts };
}

/** The grant the short form stands for: the same amounts on every act that is on, none of the four
 *  heavier acts, anyone to deal with, and no end date. */
export function fullFromShort(short: Permissions): GrantFormState {
  const grant = emptyGrantFormState();
  for (const { key } of ACT_LINES) {
    if (!short.acts[key]) continue;
    grant.acts[key] = {
      allowed: true,
      perAct: takesAmount(key) ? short.perAct : "",
      per30Days: takesThirtyDays(key) ? short.per30Days : "",
      above: takesAmount(key) ? short.above : "",
    };
  }
  return { ...grant, counterparties: "anyone", ends: "none" };
}

/** The one grant, whichever form wrote it. */
export const grantOf = (permissions: Permissions): GrantFormState =>
  permissions.full ?? fullFromShort(permissions);

/** The grant as the server takes it: numbers for the amounts, a calendar day for the end. */
export function grantJson(permissions: Permissions): Record<string, unknown> {
  const grant = grantOf(permissions);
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

/** Whether going back to the short form would lose something the founder set line by line. */
export function fullSaysMore(permissions: Permissions): boolean {
  if (permissions.full === null) return false;
  const short = { ...permissions, full: null };
  return JSON.stringify(grantJson(permissions)) !== JSON.stringify(grantJson(short));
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

/** Everything missing or wrong in a grant, in the order the full form shows it: one problem a
 *  line. `today` is a UTC day, `YYYY-MM-DD`. */
export function grantProblems(grant: GrantFormState, today: string = utcToday()): Found[] {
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

/** The order in which the short form asks for things. */
const SHORT_ORDER: readonly PermissionsProblem[] = [
  "noAct",
  "invoicesNeedPayments",
  "perAct",
  "tooMuch",
  "per30Days",
  "per30DaysBelowPerAct",
  "above",
];

/** The first thing to put right, in the order the open form shows it, or null. */
export function permissionsProblem(permissions: Permissions, today?: string): Found | null {
  const found = grantProblems(grantOf(permissions), today);
  if (permissions.full !== null) return found[0] ?? null;
  const problem = SHORT_ORDER.find((p) => found.some((f) => f.problem === p));
  return problem === undefined ? null : { problem, line: null };
}

// ---------------------------------------------------------------------------------------------
// What the forms and the card read
// ---------------------------------------------------------------------------------------------

export function actsOn(permissions: Permissions): ActKey[] {
  const grant = grantOf(permissions);
  return ACT_LINES.filter(({ key }) => grant.acts[key].allowed).map(({ key }) => key);
}

/** Receiving payments takes no amount. Every other act does. */
export const needsPerAct = (permissions: Permissions): boolean =>
  actsOn(permissions).some(takesAmount);

/** Buying, paying and hiring also take an amount over thirty days. */
export const needsPer30Days = (permissions: Permissions): boolean =>
  actsOn(permissions).some(takesThirtyDays);

/** The amounts of a grant when every act has the same ones, or null when they differ. */
export function sharedLimits(
  grant: GrantFormState,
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
