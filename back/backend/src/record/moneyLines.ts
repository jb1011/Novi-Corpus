import type { Address } from "viem";
import {
  type Reader,
  at,
  container,
  isFields,
  isWholeFromOne,
  member,
  own,
  readAllowed,
  refuse,
} from "../legalBody/grant";
import type { FieldProblem } from "../legalBody/textRules";

/**
 * THE MONEY LINES of a 2.0 grant: what the agent may pay from the Treasury, how much and to whom.
 * Amounts are whole millionths of a US dollar, the unit of the USDC token (6 decimals) and the one
 * the Treasury Rules count in, so the grant's words and the rules compare number for number. A
 * native transfer on Arc moves the same USDC in units 10^12 times smaller (18 decimals). A value is
 * refused, never cleaned or converted, so the same limits always have the same spelling.
 */

/** The length of a period, in days. */
export type PeriodDays = 7 | 14 | 30;

export interface MoneyLines {
  /** The most in one payment. */
  capMicroUsd: number;
  /** The most in each period: at least `capMicroUsd`. */
  budgetMicroUsd: number;
  periodDays: PeriodDays;
  /** Who may be paid: anyone, or these 1 to 20 addresses, in lower case and in ascending order. */
  payees: "anyone" | readonly Address[];
  /** The small-payments budget (the Pocket), at most `budgetMicroUsd`, or null: none. */
  pocket: { budgetMicroUsd: number; periodDays: PeriodDays } | null;
}

/** What a grant says of paying: not at all, or within the money lines. */
export type Payments = { allowed: false } | ({ allowed: true } & MoneyLines);

/** USD 1,000,000,000 in millionths. */
const MICRO_USD_MAX = 1_000_000_000_000_000;
const PERIODS: readonly PeriodDays[] = [7, 14, 30];
const PAYEES_MAX = 20;
/** A whole address in lower case. */
const PAYEE = /^0x[0-9a-f]{40}$/;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

const PAYMENTS_KEYS = [
  "allowed",
  "capMicroUsd",
  "budgetMicroUsd",
  "periodDays",
  "payees",
  "pocket",
] as const;
const POCKET_KEYS = ["budgetMicroUsd", "periodDays"] as const;

/** Names `MICRO_USD_MAX`, written out. */
const AMOUNT_PROBLEM =
  "must be a whole number of millionths of a US dollar from 1 to 1,000,000,000,000,000";
const PERIOD_PROBLEM = "must be 7, 14 or 30";
/** Names `PAYEES_MAX`. */
const PAYEES_PROBLEM = "must be anyone or a list of 1 to 20 addresses";

const readAmount: Reader<number> = (field, raw, problems) =>
  isWholeFromOne(raw) && raw <= MICRO_USD_MAX ? raw : refuse(problems, field, AMOUNT_PROBLEM);

const readPeriod: Reader<PeriodDays> = (field, raw, problems) =>
  PERIODS.find((days) => days === raw) ?? refuse(problems, field, PERIOD_PROBLEM);

/** Anyone, or a list in its one spelling: whole addresses in lower case, none of them zero, each
 *  once, in ascending order. The list has one problem at a time: the first it breaks. */
const readPayees: Reader<MoneyLines["payees"]> = (field, raw, problems) => {
  if (raw === "anyone") return raw;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > PAYEES_MAX)
    return refuse(problems, field, PAYEES_PROBLEM);
  const payees = raw.filter((a): a is Address => typeof a === "string" && PAYEE.test(a));
  if (payees.length !== raw.length)
    return refuse(problems, field, "must hold only whole addresses, in lower case");
  if (payees.some((a) => a === ZERO_ADDRESS))
    return refuse(problems, field, "must not hold the zero address");
  if (new Set(payees).size !== payees.length)
    return refuse(problems, field, "must not hold an address twice");
  // Two addresses in lower case compare as text.
  if (payees.some((a, i) => i > 0 && a < (payees[i - 1] as Address)))
    return refuse(problems, field, "must be in ascending order");
  return payees;
};

const readPocket: Reader<MoneyLines["pocket"]> = (field, raw, problems) => {
  if (raw === null) return null;
  if (!isFields(raw)) return refuse(problems, field, "must be null or an object");
  const o = container(field, raw, POCKET_KEYS, problems);
  if (o === undefined) return undefined;
  const budgetMicroUsd = member(o, field, "budgetMicroUsd", readAmount, problems);
  const periodDays = member(o, field, "periodDays", readPeriod, problems);
  if (budgetMicroUsd === undefined || periodDays === undefined) return undefined;
  return { budgetMicroUsd, periodDays };
};

/**
 * Reads what a grant says of paying, at `field`. Returns `undefined` whenever it recorded a
 * problem, so what it returns can be used as it is. A rule between two amounts is checked only when
 * both are good. The list is not compared with the legal body's own addresses, which a grant does
 * not state: `payeesAmong` does that.
 */
export function readPayments(
  field: string,
  raw: unknown,
  problems: FieldProblem[],
): Payments | undefined {
  const before = problems.length;
  const payments = readLines(field, raw, problems);
  return problems.length === before ? payments : undefined;
}

const readLines: Reader<Payments> = (field, raw, problems) => {
  const o = readAllowed(field, raw, PAYMENTS_KEYS, problems);
  if (o === undefined) return undefined;
  if (o === false) return { allowed: false };
  const line = <T>(key: (typeof PAYMENTS_KEYS)[number], read: Reader<T>): T | undefined =>
    read(at(field, key), own(o, key), problems);

  const capMicroUsd = line("capMicroUsd", readAmount);
  const budgetMicroUsd = line("budgetMicroUsd", readAmount);
  const periodDays = line("periodDays", readPeriod);
  const payees = line("payees", readPayees);
  const pocket = line("pocket", readPocket);
  if (capMicroUsd !== undefined && budgetMicroUsd !== undefined && budgetMicroUsd < capMicroUsd)
    refuse(problems, at(field, "budgetMicroUsd"), "must be at least the most in one payment");
  if (pocket && budgetMicroUsd !== undefined && pocket.budgetMicroUsd > budgetMicroUsd)
    refuse(
      problems,
      at(at(field, "pocket"), "budgetMicroUsd"),
      "must not be more than the most in each period",
    );
  if (
    capMicroUsd === undefined ||
    budgetMicroUsd === undefined ||
    periodDays === undefined ||
    payees === undefined ||
    pocket === undefined
  )
    return undefined;
  return { allowed: true, capMicroUsd, budgetMicroUsd, periodDays, payees, pocket };
};

/**
 * The listed payees that are among `never`, as the list writes them: the addresses a grant may not
 * pay, such as the agent's own key or the Treasury, which only the caller knows. `never` may be in
 * any letter case, as an address read from the chain is. Payments to anyone list nobody.
 */
export function payeesAmong(lines: MoneyLines, never: readonly Address[]): Address[] {
  if (lines.payees === "anyone") return [];
  const refused = new Set(never.map((a) => a.toLowerCase()));
  return lines.payees.filter((a) => refused.has(a.toLowerCase()));
}
