import { type Hex, keccak256, stringToBytes } from "viem";
import {
  type GrantAbove,
  type GrantActSetting,
  type GrantChoices,
  type GrantHeavyMode,
  type GrantHeavySetting,
  INVOICES_NEED_PAYMENT,
  MUST_BE_AN_OBJECT,
  type Reader,
  allowedOf,
  at,
  checkKeys,
  container,
  deepFreeze,
  groupDigits,
  isFields,
  listItems,
  listedProblems,
  member,
  parseJson,
  readAct,
  readHeavyActs,
  readOneOf,
  readReceivePayment,
  refuse,
} from "../legalBody/grant";
import type { FieldProblem } from "../legalBody/textRules";
import { type JsonValue, canonicalizeJcs } from "../oa/manifest";
import { type Payments, readPayments } from "./moneyLines";

/**
 * THE TEXT OF A 2.0 GRANT: what the Company lets the agent of its Legal Body do, and with how much
 * money, published on chain under its fingerprint. The words come first, in fixed sentences, and
 * the last line is `Data: ` followed by the very data they were written from.
 *
 * It states no Legal Body, no grant number, no start and no end: the Treasury Record holds those.
 *
 * Anyone can publish a text that looks like one of ours, so `readRecordGrantText` believes none:
 * it reads the last line, writes the whole text again from it, and answers only when every byte is
 * the same. A set of choices therefore has one text, and a text one set of choices.
 */

/** The form of the data. */
export const RECORD_GRANT_SCHEMA = "novi.legal-body-grant/2";
/** The fixed sentences the words are written with. Other sentences are another wording, written
 *  beside this one: a text already published is read with the wording it names. */
export const RECORD_GRANT_WORDING = "2026-12-draft-2";

/** The six kinds of act of the Charter's section 5.2 other than paying. */
export type RecordGrantActs = {
  provideServices: GrantActSetting;
  acceptEngagement: GrantActSetting;
  /** Allowed only when `receivePayment` is. */
  issueInvoice: GrantActSetting;
  receivePayment: { allowed: boolean };
  buy: GrantActSetting;
  engageContractor: GrantActSetting;
};
/** The four acts of the Charter's section 5.6, as in the older form: `employ`, `borrow`,
 *  `guarantee` and `transferProperty`. */
export type RecordGrantHeavyActs = GrantChoices["heavyActs"];

export interface RecordGrantChoices {
  payments: Payments;
  acts: RecordGrantActs;
  heavyActs: RecordGrantHeavyActs;
  counterparties: "anyone" | "linked_legal_body";
}

/** A grant's text and what it says. Only `buildRecordGrantText` and `readRecordGrantText` make one. */
export interface RecordGrantText {
  /** Frozen all the way down. */
  choices: RecordGrantChoices;
  /** The data of the last line, in RFC 8785 form: the choices, the schema and the wording. */
  canonical: string;
  /** The whole text, in plain ASCII, with no final line feed. */
  text: string;
  /** The bytes of `text`: what is published. */
  bytes: Uint8Array;
  /** The keccak256 of `bytes`: what the Treasury Record keeps the text under. */
  fingerprint: Hex;
}

// ── The choices ───────────────────────────────────────────────────────────────────────────────

const ROOT_KEYS = ["payments", "acts", "heavyActs", "counterparties"] as const;
const ACT_KINDS = [
  "provideServices",
  "acceptEngagement",
  "issueInvoice",
  "receivePayment",
  "buy",
  "engageContractor",
] as const;
const COUNTERPARTIES = ["anyone", "linked_legal_body"] as const;

const readActs: Reader<RecordGrantActs> = (field, raw, problems) => {
  const o = container(field, raw, ACT_KINDS, problems);
  if (o === undefined) return undefined;
  const provideServices = member(o, field, "provideServices", readAct, problems);
  const acceptEngagement = member(o, field, "acceptEngagement", readAct, problems);
  const issueInvoice = member(o, field, "issueInvoice", readAct, problems);
  const receivePayment = member(o, field, "receivePayment", readReceivePayment, problems);
  const buy = member(o, field, "buy", readAct, problems);
  const engageContractor = member(o, field, "engageContractor", readAct, problems);
  if (allowedOf(o, "issueInvoice") === true && allowedOf(o, "receivePayment") === false)
    refuse(problems, at(at(field, "receivePayment"), "allowed"), INVOICES_NEED_PAYMENT);
  if (
    provideServices === undefined ||
    acceptEngagement === undefined ||
    issueInvoice === undefined ||
    receivePayment === undefined ||
    buy === undefined ||
    engageContractor === undefined
  )
    return undefined;
  return { provideServices, acceptEngagement, issueInvoice, receivePayment, buy, engageContractor };
};

const readCounterparties: Reader<RecordGrantChoices["counterparties"]> = (field, raw, problems) =>
  readOneOf(field, raw, COUNTERPARTIES, "must be anyone or linked_legal_body", problems);

const readRoot: Reader<RecordGrantChoices> = (field, raw, problems) => {
  if (!isFields(raw)) return refuse(problems, field, MUST_BE_AN_OBJECT);
  checkKeys("", raw, ROOT_KEYS, ROOT_KEYS, problems);
  const payments = member(raw, "", "payments", readPayments, problems);
  const acts = member(raw, "", "acts", readActs, problems);
  const heavyActs = member(raw, "", "heavyActs", readHeavyActs, problems);
  const counterparties = member(raw, "", "counterparties", readCounterparties, problems);
  if (
    payments === undefined ||
    acts === undefined ||
    heavyActs === undefined ||
    counterparties === undefined
  )
    return undefined;
  return { payments, acts, heavyActs, counterparties };
};

/**
 * A grant's choices in their one spelling, as a value of its own, or the rules they break, field by
 * field. It holds the four keys of `RecordGrantChoices` and no other: the schema and the wording
 * are not a choice. Never throws for a value `JSON.parse` can produce.
 */
export function parseRecordGrant(
  raw: unknown,
): { choices: RecordGrantChoices } | { problems: readonly FieldProblem[] } {
  const problems: FieldProblem[] = [];
  const choices = readRoot("grant", raw, problems);
  return choices !== undefined && problems.length === 0
    ? { choices }
    : { problems: listedProblems(problems) };
}

// ── The words ─────────────────────────────────────────────────────────────────────────────────
// The sentences of the wording `RECORD_GRANT_WORDING`, approved word for word: they are never
// edited. They are this wording's own, also where the older form has the same words.

const TITLE = "Grant under section 5 of the Legal Body Charter";
const INTRODUCTION =
  "This is the full text of a grant that the Company gives to the agent of a Legal Body under section 5 of that Legal Body's Charter. Words defined in that Charter mean the same here, and section numbers are that Charter's. This text states no Legal Body, no number, no start and no end: the Treasury Record holds them with it. What this text does not name is not granted.";
const PART_1 =
  "1. Paying from the Treasury. Each limit of this part is enforced (section 5.5): the Company states that the Treasury Rules carry it. The agent pays from the Treasury in USDC.";
const PART_1_NOT_ALLOWED =
  "1. Paying from the Treasury. Not allowed: the agent pays nothing from the Treasury under this grant and keeps no Pocket.";
const PART_2 =
  "2. Other acts of section 5.2. Each limit of this part is declared (section 5.5): it is the Company's instruction to the agent and its notice to counterparties, and no contract stops the agent from exceeding it. The amount of an act is its whole value. No limit adds these acts up: in total, the agent can commit the Company to more than it may pay in a period. A payment from the Treasury that settles one of these acts is also held to part 1.";
const PART_3 = "3. Acts of section 5.6. Each limit of this part is declared (section 5.5).";
const IN_US_DOLLARS =
  "Amounts are in US dollars (USD); one USDC counts as one US dollar (section 5.2).";
/** What the last line starts with. */
const DATA = "Data: ";

/** The name of each line, by the path of its choice, in the order of the text. */
const LINE_WORDS = Object.freeze({
  "payments.capMicroUsd": "the most in one payment",
  "payments.budgetMicroUsd": "the most in each period",
  "payments.payees": "who may be paid",
  "payments.pocket": "small payments (the Pocket, section 7.4)",
  "acts.provideServices": "entering agreements for services the Company provides",
  "acts.acceptEngagement": "accepting engagements",
  "acts.issueInvoice": "issuing invoices in the Company's name",
  "acts.receivePayment": "receiving payment at the Treasury or at the Receiving Address",
  "acts.buy": "buying goods or services",
  "acts.engageContractor": "engaging a contractor for work",
  "heavyActs.employ": "employing a person",
  "heavyActs.borrow": "borrowing",
  "heavyActs.guarantee": "guaranteeing anyone's obligation",
  "heavyActs.transferProperty":
    "transferring or encumbering the Company's property, other than paying within this grant",
});
/** A line of the text that holds a choice, by the path of that choice. */
export type RecordGrantLine = keyof typeof LINE_WORDS;

const SETTING_WORDS: Readonly<Record<GrantHeavyMode, string>> = Object.freeze({
  not_allowed: "not allowed",
  guardian_signature: "only with the Guardian Wallet's signature beside the agent's",
  alone: "the agent alone",
});
const PAYEES_WORDS = Object.freeze({
  anyone: "any address",
  listed: "only these addresses",
});
const NO_POCKET = "none";
const ALLOWED = "allowed";
const COUNTERPARTY_WORDS: Readonly<Record<RecordGrantChoices["counterparties"], string>> =
  Object.freeze({
    anyone: "anyone.",
    linked_legal_body:
      "only a party that acts through a legal body the Factory shows as linked to its agent identity (section 4.1) at the time of the act. This limit is declared (section 5.5).",
  });

/** The words a form shows for a grant's choices: names only, no value. */
export interface RecordGrantFormWords {
  /** One name per line of the text, by the path of its choice (`acts.buy`), in the text's order. */
  readonly lines: Readonly<Record<RecordGrantLine, string>>;
  /** One per setting of an act of part 3; `alone` leads the amount that follows it. `not_allowed`
   *  and `guardian_signature` are also the words for what is above an amount in part 2. */
  readonly settings: Readonly<Record<GrantHeavyMode, string>>;
  /** Who may be paid: anyone, or the addresses listed after these words. */
  readonly payees: Readonly<Record<"anyone" | "listed", string>>;
  /** What `payments.pocket` says when there is none. */
  readonly noPocket: string;
  /** What `acts.receivePayment` says when it is allowed. When it is not, `settings.not_allowed`. */
  readonly allowed: string;
  /** Whole sentences, each with its full stop. */
  readonly counterparties: Readonly<Record<RecordGrantChoices["counterparties"], string>>;
}

const FORM_WORDS: RecordGrantFormWords = Object.freeze({
  lines: LINE_WORDS,
  settings: SETTING_WORDS,
  payees: PAYEES_WORDS,
  noPocket: NO_POCKET,
  allowed: ALLOWED,
  counterparties: COUNTERPARTY_WORDS,
});

/** The words the form shows: the very ones the text is written with, so the two cannot differ. */
export function recordGrantFormWords(): RecordGrantFormWords {
  return FORM_WORDS;
}

const MICRO = 1_000_000;

/** Millionths of a US dollar: `USD 1,250.75`. The whole dollars, then the fraction, if there is
 *  one, in two to six digits. */
function usdOfMicro(n: number): string {
  const fraction = n % MICRO;
  const dollars = (n - fraction) / MICRO;
  const whole = `USD ${dollars === 0 ? "0" : groupDigits(dollars)}`;
  if (fraction === 0) return whole;
  const digits = String(fraction)
    .padStart(6, "0")
    .replace(/0{1,4}$/, "");
  return `${whole}.${digits}`;
}

const aloneUpTo = (perAct: number, unit: string): string =>
  `${SETTING_WORDS.alone}, up to USD ${groupDigits(perAct)} per ${unit}`;
const above = (setting: GrantAbove): string => `; above that amount, ${SETTING_WORDS[setting]}`;

/** An act of part 2. `afterUnit` follows the unit, as an invoice's payee does. */
const actWords = (setting: GrantActSetting, unit: string, afterUnit = ""): string =>
  setting.allowed
    ? `${aloneUpTo(setting.perAct, unit)}${afterUnit}${above(setting.above)}`
    : SETTING_WORDS.not_allowed;

/** An act of part 3: above the agent's own amount, it always needs the Guardian Wallet's
 *  signature. */
const heavyWords = (setting: GrantHeavySetting, unit: string): string =>
  setting.mode === "alone"
    ? `${aloneUpTo(setting.perAct, unit)}${above("guardian_signature")}`
    : SETTING_WORDS[setting.mode];

function part1(payments: Payments): string[] {
  if (!payments.allowed) return [PART_1_NOT_ALLOWED];
  const { capMicroUsd, budgetMicroUsd, periodDays, payees, pocket } = payments;
  const name = LINE_WORDS;
  const paid =
    payees === "anyone" ? PAYEES_WORDS.anyone : `${PAYEES_WORDS.listed}: ${payees.join(", ")}`;
  const small =
    pocket === null
      ? NO_POCKET
      : `up to ${usdOfMicro(pocket.budgetMicroUsd)} in each period of ${pocket.periodDays} days, moved to the Agent Key or to its balance at the payment service, on top of (b); once there, no rule on chain limits what the Agent Key does with it`;
  return [
    PART_1,
    "",
    ...listItems([
      `- (a) ${name["payments.capMicroUsd"]}: ${usdOfMicro(capMicroUsd)}`,
      `- (b) ${name["payments.budgetMicroUsd"]}: ${usdOfMicro(budgetMicroUsd)}, in periods of ${periodDays} days`,
      `- (c) ${name["payments.payees"]}: ${paid}`,
      `- (d) ${name["payments.pocket"]}: ${small}`,
    ]),
  ];
}

/** The text of checked choices, whose data in canonical form is `canonical`. */
function writeWords(choices: RecordGrantChoices, canonical: string): string {
  const { payments, acts, heavyActs, counterparties } = choices;
  const name = LINE_WORDS;
  return [
    TITLE,
    "",
    INTRODUCTION,
    "",
    ...part1(payments),
    "",
    PART_2,
    "",
    ...listItems([
      `- (e) ${name["acts.provideServices"]}: ${actWords(acts.provideServices, "agreement")}`,
      `- (f) ${name["acts.acceptEngagement"]}: ${actWords(acts.acceptEngagement, "engagement")}`,
      `- (g) ${name["acts.issueInvoice"]}: ${actWords(acts.issueInvoice, "invoice", ", payable only to the Treasury or to the Receiving Address")}`,
      `- (h) ${name["acts.receivePayment"]}: ${acts.receivePayment.allowed ? ALLOWED : SETTING_WORDS.not_allowed}`,
      `- (i) ${name["acts.buy"]}: ${actWords(acts.buy, "purchase")}`,
      `- (j) ${name["acts.engageContractor"]}: ${actWords(acts.engageContractor, "engagement")}`,
    ]),
    "",
    PART_3,
    "",
    ...listItems([
      `- (k) ${name["heavyActs.employ"]}: ${heavyWords(heavyActs.employ, "employment")}`,
      `- (l) ${name["heavyActs.borrow"]}: ${heavyWords(heavyActs.borrow, "loan")}`,
      `- (m) ${name["heavyActs.guarantee"]}: ${heavyWords(heavyActs.guarantee, "guarantee")}`,
      `- (n) ${name["heavyActs.transferProperty"]}: ${heavyWords(heavyActs.transferProperty, "transfer")}`,
    ]),
    "",
    `4. Counterparties. For the acts of parts 2 and 3: ${COUNTERPARTY_WORDS[counterparties]} Who may be paid from the Treasury is said in part 1 alone.`,
    "",
    IN_US_DOLLARS,
    "",
    `${DATA}${canonical}`,
  ].join("\n");
}

// ── The text, written and read ────────────────────────────────────────────────────────────────

/** The text of choices `parseRecordGrant` returned, which nothing else holds: they are frozen. */
function writeText(checked: RecordGrantChoices): RecordGrantText {
  const choices = deepFreeze(checked);
  const data = { schema: RECORD_GRANT_SCHEMA, wording: RECORD_GRANT_WORDING, ...choices };
  const canonical = canonicalizeJcs(data as unknown as JsonValue);
  const text = writeWords(choices, canonical);
  const bytes = stringToBytes(text);
  return Object.freeze({ choices, canonical, text, bytes, fingerprint: keccak256(bytes) });
}

/**
 * The one text of a grant's choices. Choices `parseRecordGrant` refuses throw, as a bug in the
 * caller, which checks what was posted first. The text is written from the checked copy, never from
 * the object given.
 */
export function buildRecordGrantText(choices: RecordGrantChoices): RecordGrantText {
  const checked = parseRecordGrant(choices);
  if (!("choices" in checked))
    throw new Error("record grant: the choices are not in canonical form");
  return writeText(checked.choices);
}

/** One publishing call of the Treasury Record. The longest text of this wording is 6,386 bytes, so
 *  longer bytes are not of this form, and are not worth reading. */
const ONE_CALL_BYTES = 8_192;

/** The text of strict UTF-8 bytes, a byte order mark kept as a character, or undefined. */
function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * The grant a published text states, or undefined when the text is not in our form: no limit may
 * then be shown for it. Never throws, whatever the bytes.
 *
 * The data is checked as a posted grant is, then the text is written again from it and compared
 * with ALL the bytes. That comparison is the proof. The words and the data then say the same, and
 * the data has no second reading: a key given twice, a number written another way, anything
 * `JSON.parse` forgives.
 */
export function readRecordGrantText(bytes: Uint8Array): RecordGrantText | undefined {
  if (bytes.length > ONE_CALL_BYTES) return undefined;
  const text = decodeUtf8(bytes);
  if (text === undefined) return undefined;
  const lastLine = text.slice(text.lastIndexOf("\n") + 1);
  if (!lastLine.startsWith(DATA)) return undefined;
  const data = parseJson(lastLine.slice(DATA.length));
  if (!isFields(data)) return undefined;
  const { schema, wording, ...choices } = data;
  if (schema !== RECORD_GRANT_SCHEMA || wording !== RECORD_GRANT_WORDING) return undefined;
  const checked = parseRecordGrant(choices);
  if (!("choices" in checked)) return undefined;
  const written = writeText(checked.choices);
  return Buffer.compare(written.bytes, bytes) === 0 ? written : undefined;
}
