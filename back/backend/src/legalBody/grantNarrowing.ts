/**
 * THE RULE OF A NARROWING: two sets of a grant's choices, compared line by line (`GRANT_LINES`).
 * Each line reads `same`, `narrower` or `wider`. A change is a narrowing only when no line is wider
 * and at least one is narrower.
 *
 * The Charter's section 5.8 names the widenings (moving a kind of act from "not allowed" to "only
 * with the Guardian Wallet's signature", raising an amount, adding a counterparty, setting a later
 * end), says the reverse of each is a narrowing, and says a change that widens in one respect and
 * narrows in another is a widening as a whole. So a line that is neither the same nor narrower is
 * wider, and so is a change with any wider line. After a narrowing, the agent can do nothing, alone
 * or with the Guardian Wallet's signature, that it could not do before.
 *
 * Moving an act of section 5.6 from "alone up to an amount" to "only with the signature" is a
 * narrowing: Schedule A already says that above the amount the act needs the signature.
 *
 * Pure: no clock, no database. Both sets of choices are taken as valid (`checkGrantChoices`) and are
 * not checked again. Whether a new end day is still to come is not this rule's question.
 */
import {
  GRANT_LINES,
  type GrantAbove,
  type GrantActSetting,
  type GrantChoices,
  type GrantHeavyMode,
  type GrantHeavySetting,
  type GrantLine,
  type GrantSpendSetting,
} from "./grant";

export type LineChange = "same" | "narrower" | "wider";

/** Each line's change, and the narrower and the wider lines, each list in the order of
 *  `GRANT_LINES`. */
export type GrantComparison = {
  lines: Record<GrantLine, LineChange>;
  narrower: GrantLine[];
  wider: GrantLine[];
};

/** What an act may do above its amount, from the least to the most. */
const ABOVE_RANK: Readonly<Record<GrantAbove, number>> = { not_allowed: 0, guardian_signature: 1 };
/** The modes of an act of section 5.6, from the least to the most. */
const MODE_RANK: Readonly<Record<GrantHeavyMode, number>> = {
  not_allowed: 0,
  guardian_signature: 1,
  alone: 2,
};

/** `same` when nothing differs; else `narrower` when every value is at most the old one; else
 *  `wider`. */
const changeOf = (same: boolean, atMost: boolean): LineChange =>
  same ? "same" : atMost ? "narrower" : "wider";

/** Providing services, accepting an engagement, issuing an invoice: stopping the act is narrower;
 *  between two allowed settings, a lower or equal amount and an equal or stricter `above`. */
function actChange(before: GrantActSetting, after: GrantActSetting): LineChange {
  if (!after.allowed) return before.allowed ? "narrower" : "same";
  if (!before.allowed) return "wider";
  return changeOf(
    after.perAct === before.perAct && after.above === before.above,
    after.perAct <= before.perAct && ABOVE_RANK[after.above] <= ABOVE_RANK[before.above],
  );
}

/** Buying, paying, engaging a contractor: as an act, with the amount per thirty days as well. */
function spendChange(before: GrantSpendSetting, after: GrantSpendSetting): LineChange {
  if (!after.allowed) return before.allowed ? "narrower" : "same";
  if (!before.allowed) return "wider";
  return changeOf(
    after.perAct === before.perAct &&
      after.per30Days === before.per30Days &&
      after.above === before.above,
    after.perAct <= before.perAct &&
      after.per30Days <= before.per30Days &&
      ABOVE_RANK[after.above] <= ABOVE_RANK[before.above],
  );
}

/** Receiving payment: `true` to `false` is narrower. */
const receivePaymentChange = (
  before: { allowed: boolean },
  after: { allowed: boolean },
): LineChange => changeOf(after.allowed === before.allowed, !after.allowed);

/** An act of section 5.6: a lower mode is narrower; between two `alone`, a lower amount. */
function heavyChange(before: GrantHeavySetting, after: GrantHeavySetting): LineChange {
  if (before.mode === "alone" && after.mode === "alone")
    return changeOf(after.perAct === before.perAct, after.perAct <= before.perAct);
  return changeOf(after.mode === before.mode, MODE_RANK[after.mode] <= MODE_RANK[before.mode]);
}

/** The counterparties: `anyone` to `active_legal_body` is narrower. */
const counterpartiesChange = (
  before: GrantChoices["counterparties"],
  after: GrantChoices["counterparties"],
): LineChange => changeOf(after === before, after === "active_legal_body");

/** The end: no end to a day, or a day to an earlier day, is narrower. Two days written
 *  `YYYY-MM-DD` compare as text. */
function endChange(before: string | null, after: string | null): LineChange {
  if (after === before) return "same";
  if (after === null) return "wider";
  return before === null || after < before ? "narrower" : "wider";
}

/** The rule of each line. */
const LINE_RULES: Readonly<
  Record<GrantLine, (before: GrantChoices, after: GrantChoices) => LineChange>
> = {
  "acts.provideServices": (b, a) => actChange(b.acts.provideServices, a.acts.provideServices),
  "acts.acceptEngagement": (b, a) => actChange(b.acts.acceptEngagement, a.acts.acceptEngagement),
  "acts.issueInvoice": (b, a) => actChange(b.acts.issueInvoice, a.acts.issueInvoice),
  "acts.receivePayment": (b, a) =>
    receivePaymentChange(b.acts.receivePayment, a.acts.receivePayment),
  "acts.buy": (b, a) => spendChange(b.acts.buy, a.acts.buy),
  "acts.pay": (b, a) => spendChange(b.acts.pay, a.acts.pay),
  "acts.engageContractor": (b, a) => spendChange(b.acts.engageContractor, a.acts.engageContractor),
  "heavyActs.employ": (b, a) => heavyChange(b.heavyActs.employ, a.heavyActs.employ),
  "heavyActs.borrow": (b, a) => heavyChange(b.heavyActs.borrow, a.heavyActs.borrow),
  "heavyActs.guarantee": (b, a) => heavyChange(b.heavyActs.guarantee, a.heavyActs.guarantee),
  "heavyActs.transferProperty": (b, a) =>
    heavyChange(b.heavyActs.transferProperty, a.heavyActs.transferProperty),
  counterparties: (b, a) => counterpartiesChange(b.counterparties, a.counterparties),
  endsOn: (b, a) => endChange(b.endsOn, a.endsOn),
};

/** How `after` stands to `before`, line by line. */
export function compareGrantChoices(before: GrantChoices, after: GrantChoices): GrantComparison {
  const lines = Object.fromEntries(
    GRANT_LINES.map((line): [GrantLine, LineChange] => [line, LINE_RULES[line](before, after)]),
  ) as Record<GrantLine, LineChange>;
  return {
    lines,
    narrower: GRANT_LINES.filter((line) => lines[line] === "narrower"),
    wider: GRANT_LINES.filter((line) => lines[line] === "wider"),
  };
}

/** True when no line is wider and at least one is narrower. */
export function isNarrowing(before: GrantChoices, after: GrantChoices): boolean {
  const { narrower, wider } = compareGrantChoices(before, after);
  return wider.length === 0 && narrower.length > 0;
}
