/**
 * A GRANT: the company's written permission for its agent, saying which acts the agent may make in
 * the company's name and up to which amount. The guardian chooses it in a form, and it is written
 * into the Charter's Schedule A before the guardian adopts the Charter. Every amount is a whole
 * number of US dollars, and one USDC counts as one US dollar (the Charter's section 5.2). Every
 * limit is declared: written into the Charter, for the agent and for anyone who deals with it to
 * read.
 *
 * `checkGrantChoices` turns the guardian's choices into one canonical value, or refuses them field
 * by field, the first twenty broken rules it finds, in one pass, with no clock: every rule but the
 * end rule. `grantEndProblem` is the end rule, an end day after today. `parseGrantChoices` reads
 * both in one pass. A narrowing's end rule is its own (`narrowedEndProblem`): today or a later day.
 * A value is refused, never cleaned or converted, so one set of choices has one spelling.
 *
 * A `Grant` is made only here: by `buildGrant`, the one checked constructor, which numbers those
 * choices, or by `grantFromCanonical`, which reads one back from its canonical form. A grant holds
 * its canonical form, its fingerprint and its Schedule A, the Charter's Schedule A written in fixed
 * sentences; nothing else in the code produces a fingerprint or a Schedule A. Its Schedule A is the
 * wording of the Charter version `SCHEDULE_A_WORDING` names, and a later Charter version with other
 * words adds a second wording beside this one. The names its lines, settings and counterparties are
 * written with are constants of their own, and the grant form serves those same words
 * (`grantFormWords`).
 */
import { type Hex, keccak256, stringToBytes } from "viem";
import { canonicalizeJcs } from "../oa/manifest";
import type { FieldProblem } from "./textRules";

/** The greatest amount, in whole US dollars; one USDC counts as one US dollar (the Charter's
 *  section 5.2). */
export const GRANT_AMOUNT_MAX = 1_000_000_000;
/** The most problems one answer lists. */
export const GRANT_PROBLEMS_MAX = 20;

export type GrantAbove = "guardian_signature" | "not_allowed";
/** A kind of act with one amount, per act. */
export type GrantActSetting =
  | { allowed: false }
  | { allowed: true; perAct: number; above: GrantAbove };
/** Buying, paying, engaging a contractor: per act and per thirty days. */
export type GrantSpendSetting =
  | { allowed: false }
  | { allowed: true; perAct: number; per30Days: number; above: GrantAbove };
/** One of the four acts of the Charter's section 5.6. */
export type GrantHeavySetting =
  | { mode: "not_allowed" }
  | { mode: "guardian_signature" }
  | { mode: "alone"; perAct: number };

export type GrantChoices = {
  acts: {
    provideServices: GrantActSetting;
    acceptEngagement: GrantActSetting;
    issueInvoice: GrantActSetting;
    receivePayment: { allowed: boolean };
    buy: GrantSpendSetting;
    pay: GrantSpendSetting;
    engageContractor: GrantSpendSetting;
  };
  heavyActs: {
    employ: GrantHeavySetting;
    borrow: GrantHeavySetting;
    guarantee: GrantHeavySetting;
    transferProperty: GrantHeavySetting;
  };
  counterparties: "anyone" | "active_legal_body";
  /** The last UTC day the grant is in force, `YYYY-MM-DD`, or null: until revoked. */
  endsOn: string | null;
};

/** The seven kinds of the Charter's section 5.2 and the four acts of its section 5.6: the one list. */
export const GRANT_ACT_KINDS = [
  "provideServices",
  "acceptEngagement",
  "issueInvoice",
  "receivePayment",
  "buy",
  "pay",
  "engageContractor",
] as const;
export const GRANT_HEAVY_ACTS = ["employ", "borrow", "guarantee", "transferProperty"] as const;
export type GrantActKind = (typeof GRANT_ACT_KINDS)[number];
export type GrantHeavyAct = (typeof GRANT_HEAVY_ACTS)[number];

/** The thirteen lines of a grant: the seven kinds of act, the four acts of the Charter's section
 *  5.6, the counterparties and the end. In this order. The record labels each one as a limit, and
 *  two sets of choices are compared line by line (`grantNarrowing.ts`). */
export const GRANT_LINES = [
  "acts.provideServices",
  "acts.acceptEngagement",
  "acts.issueInvoice",
  "acts.receivePayment",
  "acts.buy",
  "acts.pay",
  "acts.engageContractor",
  "heavyActs.employ",
  "heavyActs.borrow",
  "heavyActs.guarantee",
  "heavyActs.transferProperty",
  "counterparties",
  "endsOn",
] as const;
export type GrantLine = (typeof GRANT_LINES)[number];

const ROOT_KEYS = ["acts", "heavyActs", "counterparties", "endsOn"] as const;
const ACT_SETTING_KEYS = ["allowed", "perAct", "above"] as const;
const SPEND_SETTING_KEYS = ["allowed", "perAct", "per30Days", "above"] as const;
const RECEIVE_PAYMENT_KEYS = ["allowed"] as const;
const HEAVY_SETTING_KEYS = ["mode", "perAct"] as const;
const ABOVE = ["guardian_signature", "not_allowed"] as const;
const MODES = ["not_allowed", "guardian_signature", "alone"] as const;
export type GrantHeavyMode = (typeof MODES)[number];
const COUNTERPARTIES = ["anyone", "active_legal_body"] as const;

export const MUST_BE_AN_OBJECT = "must be an object";
const NOT_A_FIELD = "is not a field of a grant";
const REQUIRED = "is required";
const TRUE_OR_FALSE = "must be true or false";
/** Names `GRANT_AMOUNT_MAX`, written out. */
const AMOUNT = "must be a whole number of US dollars from 1 to 1,000,000,000";
const AT_LEAST_PER_ACT = "must be at least the amount per act";
const ABOVE_PROBLEM = "must be guardian_signature or not_allowed";
const ABSENT_WHEN_NOT_ALLOWED = "must be absent when the act is not allowed";
export const INVOICES_NEED_PAYMENT = "must be true when invoices are allowed";
const MODE_PROBLEM = "must be not_allowed, guardian_signature or alone";
const ABSENT_UNLESS_ALONE = "must be absent unless the mode is alone";
const COUNTERPARTIES_PROBLEM = "must be anyone or active_legal_body";
const DATE_PROBLEM = "must be null or a calendar date written YYYY-MM-DD";
const AFTER_TODAY = "must be after today (UTC)";
const TODAY_OR_LATER = "must be today (UTC) or a later day";
const MORE_PROBLEMS = `has more problems than the ${GRANT_PROBLEMS_MAX} listed`;

export type Fields = Record<string, unknown>;
/**
 * Reads one value at `field`. Returns it, or returns undefined only after recording at least one
 * problem; it may also return a value after recording one, as the whole is refused then.
 */
export type Reader<T> = (field: string, raw: unknown, problems: FieldProblem[]) => T | undefined;

/** A non-null object that is not an array. */
export const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
/** The value `o` holds as its own under `key`; never an inherited one. */
export const own = (o: Fields, key: string): unknown =>
  Object.hasOwn(o, key) ? o[key] : undefined;
/** A key a field may name: a short plain name. Any other key is written `(unnamed)`, so a problem
 *  never echoes a long or strange key back. */
const NAMEABLE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
/** The field of `key` under `path`: the one place a key becomes a segment of a field. */
export const at = (path: string, key: string): string => {
  const segment = NAMEABLE_KEY.test(key) ? key : "(unnamed)";
  return path === "" ? segment : `${path}.${segment}`;
};
export const refuse = (problems: FieldProblem[], field: string, problem: string): undefined => {
  problems.push({ field, problem });
  return undefined;
};

/** Each key of `o` other than `keys` is a problem, and so is each of `required` that `o` lacks. */
export function checkKeys(
  path: string,
  o: Fields,
  keys: readonly string[],
  required: readonly string[],
  problems: FieldProblem[],
): void {
  for (const key of Object.keys(o))
    if (!keys.includes(key)) problems.push({ field: at(path, key), problem: NOT_A_FIELD });
  for (const key of required)
    if (!Object.hasOwn(o, key)) problems.push({ field: at(path, key), problem: REQUIRED });
}

/** The key `o` holds, through `read`. A missing key returns undefined: `checkKeys` reported it. */
export function member<T>(
  o: Fields,
  path: string,
  key: string,
  read: Reader<T>,
  problems: FieldProblem[],
): T | undefined {
  return Object.hasOwn(o, key) ? read(at(path, key), o[key], problems) : undefined;
}

/** A plain object with only the keys a grant has at `field`, every one of them required. */
export function container(
  field: string,
  raw: unknown,
  keys: readonly string[],
  problems: FieldProblem[],
): Fields | undefined {
  if (!isFields(raw)) return refuse(problems, field, MUST_BE_AN_OBJECT);
  checkKeys(field, raw, keys, keys, problems);
  return raw;
}

/** A number that is a safe integer of at least 1. */
export const isWholeFromOne = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1;

const readAmount: Reader<number> = (field, raw, problems) =>
  isWholeFromOne(raw) && raw <= GRANT_AMOUNT_MAX ? raw : refuse(problems, field, AMOUNT);

/** One of `values`, compared exactly. */
export function readOneOf<T extends string>(
  field: string,
  raw: unknown,
  values: readonly T[],
  problem: string,
  problems: FieldProblem[],
): T | undefined {
  const found = values.find((v) => v === raw);
  return found === undefined ? refuse(problems, field, problem) : found;
}

/**
 * The start every act's setting shares: a plain object, with only `keys`, and an `allowed` that is
 * true or false. Returns the object when the act is allowed. When it is not, records each other
 * value it holds and returns false. When `allowed` is not a boolean, the setting means nothing yet:
 * returns undefined, and its other values go unchecked.
 */
export function readAllowed(
  field: string,
  raw: unknown,
  keys: readonly string[],
  problems: FieldProblem[],
): Fields | false | undefined {
  if (!isFields(raw)) return refuse(problems, field, MUST_BE_AN_OBJECT);
  checkKeys(field, raw, keys, [], problems);
  const allowed = own(raw, "allowed");
  if (typeof allowed !== "boolean") return refuse(problems, at(field, "allowed"), TRUE_OR_FALSE);
  if (allowed) return raw;
  for (const key of keys)
    if (key !== "allowed" && Object.hasOwn(raw, key))
      problems.push({ field: at(field, key), problem: ABSENT_WHEN_NOT_ALLOWED });
  return false;
}

export const readAct: Reader<GrantActSetting> = (field, raw, problems) => {
  const o = readAllowed(field, raw, ACT_SETTING_KEYS, problems);
  if (o === undefined) return undefined;
  if (o === false) return { allowed: false };
  const perAct = readAmount(at(field, "perAct"), own(o, "perAct"), problems);
  const above = readOneOf(at(field, "above"), own(o, "above"), ABOVE, ABOVE_PROBLEM, problems);
  if (perAct === undefined || above === undefined) return undefined;
  return { allowed: true, perAct, above };
};

const readSpend: Reader<GrantSpendSetting> = (field, raw, problems) => {
  const o = readAllowed(field, raw, SPEND_SETTING_KEYS, problems);
  if (o === undefined) return undefined;
  if (o === false) return { allowed: false };
  const perAct = readAmount(at(field, "perAct"), own(o, "perAct"), problems);
  const per30Days = readAmount(at(field, "per30Days"), own(o, "per30Days"), problems);
  if (perAct !== undefined && per30Days !== undefined && per30Days < perAct)
    problems.push({ field: at(field, "per30Days"), problem: AT_LEAST_PER_ACT });
  const above = readOneOf(at(field, "above"), own(o, "above"), ABOVE, ABOVE_PROBLEM, problems);
  if (perAct === undefined || per30Days === undefined || above === undefined) return undefined;
  return { allowed: true, perAct, per30Days, above };
};

export const readReceivePayment: Reader<{ allowed: boolean }> = (field, raw, problems) => {
  const o = readAllowed(field, raw, RECEIVE_PAYMENT_KEYS, problems);
  return o === undefined ? undefined : { allowed: o !== false };
};

/** The `allowed` a kind of act holds, when its setting is a plain object; read for the rule that
 *  ties two kinds together, which applies only when both values are true or false. */
export const allowedOf = (acts: Fields, kind: string): unknown => {
  const setting = own(acts, kind);
  return isFields(setting) ? own(setting, "allowed") : undefined;
};

const readActs: Reader<GrantChoices["acts"]> = (field, raw, problems) => {
  const o = container(field, raw, GRANT_ACT_KINDS, problems);
  if (o === undefined) return undefined;
  const provideServices = member(o, field, "provideServices", readAct, problems);
  const acceptEngagement = member(o, field, "acceptEngagement", readAct, problems);
  const issueInvoice = member(o, field, "issueInvoice", readAct, problems);
  const receivePayment = member(o, field, "receivePayment", readReceivePayment, problems);
  const buy = member(o, field, "buy", readSpend, problems);
  const pay = member(o, field, "pay", readSpend, problems);
  const engageContractor = member(o, field, "engageContractor", readSpend, problems);
  if (allowedOf(o, "issueInvoice") === true && allowedOf(o, "receivePayment") === false)
    problems.push({
      field: at(at(field, "receivePayment"), "allowed"),
      problem: INVOICES_NEED_PAYMENT,
    });
  if (
    provideServices === undefined ||
    acceptEngagement === undefined ||
    issueInvoice === undefined ||
    receivePayment === undefined ||
    buy === undefined ||
    pay === undefined ||
    engageContractor === undefined
  )
    return undefined;
  return {
    provideServices,
    acceptEngagement,
    issueInvoice,
    receivePayment,
    buy,
    pay,
    engageContractor,
  };
};

/** When `mode` is not one of its three values, the setting means nothing yet: its `perAct` goes
 *  unchecked. */
const readHeavyAct: Reader<GrantHeavySetting> = (field, raw, problems) => {
  if (!isFields(raw)) return refuse(problems, field, MUST_BE_AN_OBJECT);
  checkKeys(field, raw, HEAVY_SETTING_KEYS, [], problems);
  const mode = readOneOf(at(field, "mode"), own(raw, "mode"), MODES, MODE_PROBLEM, problems);
  if (mode === undefined) return undefined;
  if (mode === "alone") {
    const perAct = readAmount(at(field, "perAct"), own(raw, "perAct"), problems);
    return perAct === undefined ? undefined : { mode, perAct };
  }
  if (Object.hasOwn(raw, "perAct"))
    problems.push({ field: at(field, "perAct"), problem: ABSENT_UNLESS_ALONE });
  return { mode };
};

export const readHeavyActs: Reader<GrantChoices["heavyActs"]> = (field, raw, problems) => {
  const o = container(field, raw, GRANT_HEAVY_ACTS, problems);
  if (o === undefined) return undefined;
  const employ = member(o, field, "employ", readHeavyAct, problems);
  const borrow = member(o, field, "borrow", readHeavyAct, problems);
  const guarantee = member(o, field, "guarantee", readHeavyAct, problems);
  const transferProperty = member(o, field, "transferProperty", readHeavyAct, problems);
  if (
    employ === undefined ||
    borrow === undefined ||
    guarantee === undefined ||
    transferProperty === undefined
  )
    return undefined;
  return { employ, borrow, guarantee, transferProperty };
};

const readCounterparties: Reader<GrantChoices["counterparties"]> = (field, raw, problems) =>
  readOneOf(field, raw, COUNTERPARTIES, COUNTERPARTIES_PROBLEM, problems);

/** Exactly four digits, two and two: no sign, no time, no other digit than 0 to 9. */
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A day that exists in the Gregorian calendar, written `YYYY-MM-DD`. */
function isCalendarDate(s: string): boolean {
  const m = DATE.exec(s);
  if (m === null) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const last = month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1];
  return last !== undefined && day >= 1 && day <= last;
}

/** A `todayUtc` that is not a calendar day is a bug in the caller, never an answer: it throws. */
function checkToday(todayUtc: string): void {
  if (!isCalendarDate(todayUtc))
    throw new Error("grant: today must be a calendar date written YYYY-MM-DD");
}

/** The end rule: no end, or an end day after `todayUtc`. Two days written `YYYY-MM-DD` compare as
 *  text. */
const endsAfterToday = (endsOn: string | null, todayUtc: string): boolean =>
  endsOn === null || endsOn > todayUtc;

/** `null`, or a calendar day; with `todayUtc`, a day after it too. */
const readEndsOn =
  (todayUtc: string | undefined): Reader<string | null> =>
  (field, raw, problems) => {
    if (raw === null) return null;
    if (typeof raw !== "string" || !isCalendarDate(raw))
      return refuse(problems, field, DATE_PROBLEM);
    return todayUtc === undefined || endsAfterToday(raw, todayUtc)
      ? raw
      : refuse(problems, field, AFTER_TODAY);
  };

/** The root of a grant's choices and every value under it; with `todayUtc`, the end rule too. */
function readRoot(
  raw: unknown,
  todayUtc: string | undefined,
  problems: FieldProblem[],
): GrantChoices | undefined {
  if (!isFields(raw)) return refuse(problems, "grant", MUST_BE_AN_OBJECT);
  checkKeys("", raw, ROOT_KEYS, ROOT_KEYS, problems);
  const acts = member(raw, "", "acts", readActs, problems);
  const heavyActs = member(raw, "", "heavyActs", readHeavyActs, problems);
  const counterparties = member(raw, "", "counterparties", readCounterparties, problems);
  const endsOn = member(raw, "", "endsOn", readEndsOn(todayUtc), problems);
  if (
    acts === undefined ||
    heavyActs === undefined ||
    counterparties === undefined ||
    endsOn === undefined
  )
    return undefined;
  return { acts, heavyActs, counterparties, endsOn };
}

/** The problems an answer lists: the first `GRANT_PROBLEMS_MAX` found, then one last line when there
 *  are more. */
export function listedProblems(problems: FieldProblem[]): FieldProblem[] {
  if (problems.length <= GRANT_PROBLEMS_MAX) return problems;
  return [...problems.slice(0, GRANT_PROBLEMS_MAX), { field: "grant", problem: MORE_PROBLEMS }];
}

/** The one reader behind `checkGrantChoices` and `parseGrantChoices`, so the two never disagree on
 *  the shape. */
function readChoices(
  raw: unknown,
  todayUtc: string | undefined,
): { choices: GrantChoices } | { problems: FieldProblem[] } {
  const problems: FieldProblem[] = [];
  const choices = readRoot(raw, todayUtc, problems);
  if (choices !== undefined && problems.length === 0) return { choices };
  return { problems: listedProblems(problems) };
}

/** The canonical shape, with no clock: every rule of a grant's choices but "after today". Never
 *  throws for any value `JSON.parse` can produce; a getter or a Proxy is outside that. */
export function checkGrantChoices(
  raw: unknown,
): { choices: GrantChoices } | { problems: FieldProblem[] } {
  return readChoices(raw, undefined);
}

/** The end rule at `todayUtc` (`YYYY-MM-DD`): the problem, or null when the choices have no end
 *  or end after today. Throws when `todayUtc` is not a calendar date. */
export function grantEndProblem(choices: GrantChoices, todayUtc: string): FieldProblem | null {
  checkToday(todayUtc);
  return endsAfterToday(choices.endsOn, todayUtc)
    ? null
    : { field: "endsOn", problem: AFTER_TODAY };
}

/** Both, in one pass, as before. Throws when `todayUtc` is not a calendar date. */
export function parseGrantChoices(
  raw: unknown,
  todayUtc: string,
): { choices: GrantChoices } | { problems: FieldProblem[] } {
  checkToday(todayUtc);
  return readChoices(raw, todayUtc);
}

/** The end rule of a narrowing at `todayUtc` (`YYYY-MM-DD`): the problem, or null when the choices
 *  have no end or end today or on a later day. A narrowed grant may end today, at midnight UTC; the
 *  order's own rule, an end after today, is not a narrowing's. Throws when `todayUtc` is not a
 *  calendar date. */
export function narrowedEndProblem(choices: GrantChoices, todayUtc: string): FieldProblem | null {
  checkToday(todayUtc);
  return choices.endsOn === null || choices.endsOn >= todayUtc
    ? null
    : { field: "endsOn", problem: TODAY_OR_LATER };
}

/** The first unix second of the grant's last day (00:00:00 UTC of `endsOn`), or null when it has
 *  no end. */
export function grantLastDayStartsAt(choices: GrantChoices): number | null {
  return choices.endsOn === null ? null : Date.parse(`${choices.endsOn}T00:00:00Z`) / 1000;
}

const DAY_SECONDS = 86_400;

/** Whether the grant's last day (UTC) is over at `atSec` (unix seconds): from the first second of
 *  the next day on. Never for a grant with no end. The one spelling of "ended", for the record, the
 *  pot, the order's grant door and the doors that change a grant. */
export function grantEndedAt(choices: GrantChoices, atSec: number): boolean {
  const lastDayStartsAt = grantLastDayStartsAt(choices);
  return lastDayStartsAt !== null && atSec >= lastDayStartsAt + DAY_SECONDS;
}

/** The UTC calendar day of a time in milliseconds, `YYYY-MM-DD`. */
export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

// ── The grant, its fingerprint and its Schedule A ─────────────────────────────────────────────

export const GRANT_SCHEMA = "novi.legal-body-grant/1";
/** The id of the Schedule A wording this module writes, named after the Charter version it was
 *  first written for. A Charter version an order can be placed on is tagged with it
 *  (`texts/sets.ts`). */
export const SCHEDULE_A_WORDING = "2026-11-draft-4";

/** What the fingerprint is taken over. */
export type GrantValue = {
  schema: typeof GRANT_SCHEMA;
  number: number;
  version: number;
  choices: GrantChoices;
};

/** A grant: built only by `buildGrant` or `grantFromCanonical`, frozen all the way down. */
export interface Grant {
  readonly value: GrantValue;
  /** The RFC 8785 form of `value` (`canonicalizeJcs`), with no trailing newline. */
  readonly canonical: string;
  /** keccak256 of the UTF-8 bytes of `canonical`, lower-case. */
  readonly digest: Hex;
  /** The Charter's `scheduleA` field, in the wording `SCHEDULE_A_WORDING` names. No trailing
   *  newline. */
  readonly scheduleA: string;
}

/** The keys of a `GrantValue`, the only keys its canonical form holds at its root. */
const VALUE_KEYS = ["schema", "number", "version", "choices"] as const;

/** Freezes `o` and every object under it, and returns it. */
export function deepFreeze<T>(o: T): T {
  if (typeof o === "object" && o !== null) {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

/**
 * The one checked constructor of a grant. Each refusal throws, as it is a bug in the caller, never
 * an answer: the caller checks the guardian's choices first and answers from that check. In this
 * order: `number` and `version` must each be a whole number of at least 1; the choices must be in
 * canonical form (`checkGrantChoices`, which has no clock, so a past end day builds); and they must
 * allow something. The value is built from the checked copy, never from the object given, and is
 * frozen all the way down; its canonical form, its fingerprint and its Schedule A are computed
 * once, here.
 */
export function buildGrant(
  choices: GrantChoices,
  { number, version }: { number: number; version: number },
): Grant {
  if (!isWholeFromOne(number) || !isWholeFromOne(version))
    throw new Error("grant: number and version must each be a whole number of at least 1");
  const checked = checkGrantChoices(choices);
  if (!("choices" in checked)) throw new Error("grant: the choices are not in canonical form");
  if (grantAllowsNothing(checked.choices))
    throw new Error("grant: the choices allow nothing, and a grant allows something");
  const value: GrantValue = deepFreeze({
    schema: GRANT_SCHEMA,
    number,
    version,
    choices: checked.choices,
  });
  const canonical = canonicalizeJcs(value);
  const digest = keccak256(stringToBytes(canonical));
  return Object.freeze({ value, canonical, digest, scheduleA: writeScheduleA(value, digest) });
}

/** `JSON.parse`, or undefined when the text is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The grant a canonical text states, or undefined when the text is not the canonical form of a
 *  grant. Never throws. */
export function grantFromCanonical(canonical: string): Grant | undefined {
  const o = parseJson(canonical);
  if (!isFields(o)) return undefined;
  if (Object.keys(o).length !== VALUE_KEYS.length || !VALUE_KEYS.every((k) => Object.hasOwn(o, k)))
    return undefined;
  if (o.schema !== GRANT_SCHEMA) return undefined;
  let grant: Grant;
  try {
    grant = buildGrant(o.choices as GrantChoices, {
      number: o.number as number,
      version: o.version as number,
    });
  } catch {
    return undefined;
  }
  return grant.canonical === canonical ? grant : undefined;
}

/** True when none of the seven kinds is allowed and each act of section 5.6 is set to not_allowed. */
export function grantAllowsNothing(choices: GrantChoices): boolean {
  return (
    GRANT_ACT_KINDS.every((kind) => !choices.acts[kind].allowed) &&
    GRANT_HEAVY_ACTS.every((act) => choices.heavyActs[act].mode === "not_allowed")
  );
}

/** The words of a Schedule A when no grant is in force. A `Grant` never writes them: `buildGrant`
 *  refuses choices that allow nothing. */
export const NO_GRANT_IN_FORCE = "No grant is in force.";

/** The eleven lines of a grant that are acts: the seven kinds of section 5.2 and the four acts of
 *  section 5.6, by path (`acts.buy`). */
export type GrantActLine = Exclude<GrantLine, "counterparties" | "endsOn">;

/** The name of each line that is an act, by path, in the order of `GRANT_LINES`: the words its line
 *  of Schedule A starts with, after its letter. Schedule A is written from these, and the grant
 *  form names its lines by them (`grantFormWords`). */
export const GRANT_LINE_WORDS: Readonly<Record<GrantActLine, string>> = Object.freeze({
  "acts.provideServices": "entering agreements for services the Company provides",
  "acts.acceptEngagement": "accepting engagements",
  "acts.issueInvoice": "issuing invoices in the Company's name",
  "acts.receivePayment": "receiving payment to the wallet named in Schedule B",
  "acts.buy": "buying goods or services",
  "acts.pay": "paying",
  "acts.engageContractor": "engaging a contractor for work",
  "heavyActs.employ": "employing a person",
  "heavyActs.borrow": "borrowing",
  "heavyActs.guarantee": "guaranteeing anyone's obligation",
  "heavyActs.transferProperty":
    "transferring or encumbering the Company's property, other than paying within this grant",
});

const NOT_ALLOWED = "not allowed";
const WITH_GUARDIAN_SIGNATURE = "only with the Guardian Wallet's signature beside the agent's";
/** The lead of an amount left to the agent alone (`aloneUpTo`). */
const AGENT_ALONE = "the agent alone";

/** The words of each setting of an act of section 5.6, as Schedule A writes it: `alone` as the lead
 *  of the amount that follows it. `not_allowed` and `guardian_signature` are also the words of the
 *  setting above an amount on a line of section 5.2. */
export const GRANT_SETTING_WORDS: Readonly<Record<GrantHeavyMode, string>> = Object.freeze({
  not_allowed: NOT_ALLOWED,
  guardian_signature: WITH_GUARDIAN_SIGNATURE,
  alone: AGENT_ALONE,
});

/** The words of each choice of counterparties, as Schedule A writes it. */
export const GRANT_COUNTERPARTY_WORDS: Readonly<Record<GrantChoices["counterparties"], string>> =
  Object.freeze({
    anyone: "anyone",
    active_legal_body:
      "only a party whose own legal body reads active in Novi Corpus's record at the time of the act",
  });

/** The names the grant form shows, in the words Schedule A is written with: one per line that is
 *  an act, one per setting of an act of section 5.6, one per choice of counterparties. Names only:
 *  no value. */
export type GrantFormWords = {
  readonly lines: Readonly<Record<GrantActLine, string>>;
  /** One per setting of an act of section 5.6. `not_allowed` and `guardian_signature` are also the
   *  words of the setting above an amount on a line of section 5.2. */
  readonly settings: Readonly<Record<GrantHeavyMode, string>>;
  readonly counterparties: Readonly<Record<GrantChoices["counterparties"], string>>;
};

const FORM_WORDS: GrantFormWords = Object.freeze({
  lines: GRANT_LINE_WORDS,
  settings: GRANT_SETTING_WORDS,
  counterparties: GRANT_COUNTERPARTY_WORDS,
});

/** The names of the grant form's lines, settings and counterparties, frozen: the very words
 *  Schedule A is written with, so the two cannot differ. They are the words of the wording
 *  `SCHEDULE_A_WORDING` names: a second wording serves its own. */
export function grantFormWords(): GrantFormWords {
  return FORM_WORDS;
}

/** The closing line's first sentence, written only when the grant names an amount. */
const IN_US_DOLLARS =
  "Amounts are in US dollars (USD); one USDC counts as one US dollar (section 5.2).";
/** The closing line's last sentence, written in every Schedule A. */
export const SCHEDULE_A_DECLARED_SENTENCE =
  "Every limit in this grant is declared (section 5.5): nothing of Novi Corpus's stops the agent from exceeding it.";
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

/**
 * A whole number with a comma between groups of three digits: `1,250,000`. Written here rather
 * than by `toLocaleString`, whose output depends on the machine's locale data. Every amount it is
 * given has been checked; it still throws unless `n` is a whole number of at least 1, so a Schedule
 * A never holds a wrong figure.
 */
export function groupDigits(n: number): string {
  if (!isWholeFromOne(n))
    throw new Error("grant: an amount must be a whole number of US dollars of at least 1");
  const digits = String(n);
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
    out += digits[i];
  }
  return out;
}

const aloneUpTo = (perAct: number, unit: string): string =>
  `${AGENT_ALONE}, up to USD ${groupDigits(perAct)} per ${unit}`;
const aboveWords = (above: GrantAbove): string =>
  above === "guardian_signature" ? WITH_GUARDIAN_SIGNATURE : NOT_ALLOWED;

/** An act of section 5.2 with one amount. `afterUnit` follows the amount, as an invoice's payee. */
function actWords(setting: GrantActSetting, unit: string, afterUnit = ""): string {
  if (!setting.allowed) return NOT_ALLOWED;
  return `${aloneUpTo(setting.perAct, unit)}${afterUnit}; above that amount, ${aboveWords(setting.above)}`;
}

/** An act of section 5.2 that spends: an amount per act and one per thirty days. */
function spendWords(setting: GrantSpendSetting, unit: string): string {
  if (!setting.allowed) return NOT_ALLOWED;
  return `${aloneUpTo(setting.perAct, unit)} and USD ${groupDigits(setting.per30Days)} per thirty days; above those amounts, ${aboveWords(setting.above)}`;
}

/** An act of section 5.6: above the agent's own amount, it always needs the guardian's signature. */
function heavyWords(setting: GrantHeavySetting, unit: string): string {
  if (setting.mode === "not_allowed") return NOT_ALLOWED;
  if (setting.mode === "guardian_signature") return WITH_GUARDIAN_SIGNATURE;
  return `${aloneUpTo(setting.perAct, unit)}; above that amount, ${WITH_GUARDIAN_SIGNATURE}`;
}

/** `revoked`, or the end of the last day, as `31 December 2027`. Every end day it is given has
 *  been checked; it still throws unless `endsOn` is a day that exists in the calendar. */
function endWords(endsOn: string | null): string {
  if (endsOn === null) return "revoked";
  const m = DATE.exec(endsOn);
  const month = m === null ? undefined : MONTHS[Number(m[2]) - 1];
  if (m === null || month === undefined || !isCalendarDate(endsOn))
    throw new Error("grant: the end date is not a calendar date");
  return `the end of ${Number(m[3])} ${month} ${m[1]} (UTC), unless revoked earlier`;
}

/** True when the grant names an amount: one of the six kinds of section 5.2 that carry one is
 *  allowed, or an act of section 5.6 is left to the agent alone. */
function namesAnAmount(choices: GrantChoices): boolean {
  return (
    GRANT_ACT_KINDS.some((kind) => kind !== "receivePayment" && choices.acts[kind].allowed) ||
    GRANT_HEAVY_ACTS.some((act) => choices.heavyActs[act].mode === "alone")
  );
}

/** The items of a list: each ends with a semicolon, the last with a full stop. */
export const listItems = (items: string[]): string[] =>
  items.map((item, i) => `${item}${i === items.length - 1 ? "." : ";"}`);

/** The Schedule A of a checked value whose fingerprint is `digest`, in the wording
 *  `SCHEDULE_A_WORDING` names. No trailing newline. Only `buildGrant` calls it. */
function writeScheduleA(value: GrantValue, digest: Hex): string {
  const { acts, heavyActs, counterparties, endsOn } = value.choices;
  const name = GRANT_LINE_WORDS;
  return [
    `Grant ${value.number}, version ${value.version}. Digest ${digest}. In force from the time stated in section 5.3(a) until ${endWords(endsOn)}. Counterparties: ${GRANT_COUNTERPARTY_WORDS[counterparties]}.`,
    "",
    "Acts of section 5.2:",
    "",
    ...listItems([
      `- (a) ${name["acts.provideServices"]}: ${actWords(acts.provideServices, "agreement")}`,
      `- (b) ${name["acts.acceptEngagement"]}: ${actWords(acts.acceptEngagement, "engagement")}`,
      `- (c) ${name["acts.issueInvoice"]}: ${actWords(acts.issueInvoice, "invoice", ", payable only to the wallet named in Schedule B")}`,
      `- (d) ${name["acts.receivePayment"]}: ${acts.receivePayment.allowed ? "allowed" : NOT_ALLOWED}`,
      `- (e) ${name["acts.buy"]}: ${spendWords(acts.buy, "purchase")}`,
      `- (f) ${name["acts.pay"]}: ${spendWords(acts.pay, "payment")}`,
      `- (g) ${name["acts.engageContractor"]}: ${spendWords(acts.engageContractor, "engagement")}`,
    ]),
    "",
    "Acts of section 5.6:",
    "",
    ...listItems([
      `- (h) ${name["heavyActs.employ"]}: ${heavyWords(heavyActs.employ, "employment")}`,
      `- (i) ${name["heavyActs.borrow"]}: ${heavyWords(heavyActs.borrow, "loan")}`,
      `- (j) ${name["heavyActs.guarantee"]}: ${heavyWords(heavyActs.guarantee, "guarantee")}`,
      `- (k) ${name["heavyActs.transferProperty"]}: ${heavyWords(heavyActs.transferProperty, "transfer")}`,
    ]),
    "",
    namesAnAmount(value.choices)
      ? `${IN_US_DOLLARS} ${SCHEDULE_A_DECLARED_SENTENCE}`
      : SCHEDULE_A_DECLARED_SENTENCE,
  ].join("\n");
}
