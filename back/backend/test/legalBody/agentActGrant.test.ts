/**
 * What a grant says of one act: for a grant's choices, a kind of act and an amount, whether the
 * agent may make it alone, only with the Guardian Wallet's signature beside the agent's, or not at
 * all, with the check's reason word (`kind_not_allowed`, `amount_above_limit`). The table of
 * section 3.7 of the plan, row by row, by value.
 *
 * Pure: no clock, no signature. Every set of choices here is first checked to be valid, as a grant
 * takes it. Every amount is a made-up fixture.
 */
import { describe, expect, test } from "vitest";
import { AGENT_ACT_AMOUNT_NOT_STATED, type AgentActKind } from "../../src/legalBody/agentAct";
import { type GrantSays, actUnderGrant } from "../../src/legalBody/agentActGrant";
import {
  GRANT_AMOUNT_MAX,
  type GrantChoices,
  buildGrant,
  checkGrantChoices,
  grantFromCanonical,
} from "../../src/legalBody/grant";
import { A, B } from "../helpers/grantFixtures";

const NOT_STATED = "not stated";

/** One row: the kind, the amount the document states, what the grant says. */
type Row = [AgentActKind, string, GrantSays];

/** Each kind of `kinds` at each amount of `amounts`, all `says`. A kind the grant does not allow is
 *  refused whatever the amount. */
const everyAmount = (kinds: AgentActKind[], amounts: string[], says: GrantSays): Row[] =>
  kinds.flatMap((kind) => amounts.map((amount): Row => [kind, amount, says]));
const ANY_AMOUNT = ["0.00", "1.00", NOT_STATED, "9999999999999.99"];

/** A copy of `base` with `edit` applied. It throws unless the copy is valid choices, as a grant
 *  takes them; it runs while the cases are collected, outside any test. */
function edited(base: GrantChoices, edit: (c: GrantChoices) => void): GrantChoices {
  const c = structuredClone(base);
  edit(c);
  const checked = checkGrantChoices(c);
  if (!("choices" in checked))
    throw new Error(`a case is not valid choices: ${JSON.stringify(checked.problems)}`);
  return c;
}

test("the words of an amount not stated are the form's", () => {
  expect(AGENT_ACT_AMOUNT_NOT_STATED).toBe(NOT_STATED);
});

describe("fixture A", () => {
  const rows: Row[] = [
    // buy: 200 per act, above it only with the Guardian Wallet's signature.
    ["buy", "200.00", "agent_alone"],
    ["buy", "200.01", "with_guardian_signature"],
    ["buy", NOT_STATED, "with_guardian_signature"],
    ["buy", "0.00", "agent_alone"],
    // pay: 200 per act, never above it.
    ["pay", "200.00", "agent_alone"],
    ["pay", "200.01", "amount_above_limit"],
    ["pay", NOT_STATED, "amount_above_limit"],
    // issueInvoice: 2000 per act, never above it.
    ["issueInvoice", "2000.00", "agent_alone"],
    ["issueInvoice", "2000.01", "amount_above_limit"],
    ["issueInvoice", NOT_STATED, "amount_above_limit"],
    // provideServices and acceptEngagement: 2000 per act, above it with the Guardian's signature.
    ["provideServices", "2000.00", "agent_alone"],
    ["provideServices", "2000.01", "with_guardian_signature"],
    ["provideServices", NOT_STATED, "with_guardian_signature"],
    ["acceptEngagement", "2000.00", "agent_alone"],
    ["acceptEngagement", "2000.01", "with_guardian_signature"],
    // engageContractor: 500 per act, above it with the Guardian's signature.
    ["engageContractor", "500.00", "agent_alone"],
    ["engageContractor", "500.01", "with_guardian_signature"],
    // receivePayment: allowed, and the grant names no amount for it.
    ["receivePayment", NOT_STATED, "agent_alone"],
    ["receivePayment", "1000000000.00", "agent_alone"],
    ["receivePayment", "9999999999999.99", "agent_alone"],
    // The acts of section 5.6: three not allowed, the fourth only with the Guardian's signature.
    ...everyAmount(["employ", "borrow", "guarantee"], ANY_AMOUNT, "kind_not_allowed"),
    ["transferProperty", "1.00", "with_guardian_signature"],
    ["transferProperty", "0.00", "with_guardian_signature"],
    ["transferProperty", NOT_STATED, "with_guardian_signature"],
  ];

  test.each(rows)("%s %s: %s", (kind, amount, says) => {
    expect(actUnderGrant(A, kind, amount)).toBe(says);
  });
});

describe("fixture B", () => {
  const rows: Row[] = [
    ...everyAmount(
      ["buy", "acceptEngagement", "issueInvoice", "receivePayment", "engageContractor"],
      ANY_AMOUNT,
      "kind_not_allowed",
    ),
    ...everyAmount(["transferProperty"], ANY_AMOUNT, "kind_not_allowed"),
    // provideServices: 1,250,000 per act, never above it.
    ["provideServices", "1250000.00", "agent_alone"],
    ["provideServices", "1250000.01", "amount_above_limit"],
    ["provideServices", NOT_STATED, "amount_above_limit"],
    // pay: 1 per act, above it with the Guardian's signature.
    ["pay", "1.00", "agent_alone"],
    ["pay", "1.01", "with_guardian_signature"],
    // employ: alone up to 3000 per act, above it with the Guardian's signature.
    ["employ", "3000.00", "agent_alone"],
    ["employ", "3000.01", "with_guardian_signature"],
    ["employ", NOT_STATED, "with_guardian_signature"],
    // guarantee: alone up to 1 per act, above it with the Guardian's signature.
    ["guarantee", "1.00", "agent_alone"],
    ["guarantee", "1.01", "with_guardian_signature"],
    // borrow: only with the Guardian's signature, whatever the amount.
    ["borrow", "0.00", "with_guardian_signature"],
    ["borrow", "1.00", "with_guardian_signature"],
    ["borrow", NOT_STATED, "with_guardian_signature"],
  ];

  test.each(rows)("%s %s: %s", (kind, amount, says) => {
    expect(actUnderGrant(B, kind, amount)).toBe(says);
  });
});

describe("the largest amount a grant takes, compared in integers", () => {
  /** Fixture A with five of its amounts at the largest a grant takes. */
  const MAX = edited(A, (c) => {
    const most = GRANT_AMOUNT_MAX;
    c.acts.provideServices = { allowed: true, perAct: most, above: "guardian_signature" };
    c.acts.issueInvoice = { allowed: true, perAct: most, above: "not_allowed" };
    c.acts.buy = { allowed: true, perAct: most, per30Days: most, above: "guardian_signature" };
    c.acts.pay = { allowed: true, perAct: most, per30Days: most, above: "not_allowed" };
    c.heavyActs.employ = { mode: "alone", perAct: most };
  });

  test("the largest amount a grant takes is 1,000,000,000 US dollars", () => {
    expect(GRANT_AMOUNT_MAX).toBe(1_000_000_000);
    expect("choices" in checkGrantChoices(MAX)).toBe(true);
    const over = structuredClone(MAX);
    over.heavyActs.employ = { mode: "alone", perAct: GRANT_AMOUNT_MAX + 1 };
    expect("problems" in checkGrantChoices(over)).toBe(true);
  });

  const rows: Row[] = [
    ["buy", "1000000000.00", "agent_alone"],
    ["buy", "1000000000.01", "with_guardian_signature"],
    ["buy", "9999999999999.99", "with_guardian_signature"],
    ["pay", "1000000000.00", "agent_alone"],
    ["pay", "1000000000.01", "amount_above_limit"],
    ["pay", "9999999999999.99", "amount_above_limit"],
    ["issueInvoice", "9999999999999.99", "amount_above_limit"],
    ["provideServices", "9999999999999.99", "with_guardian_signature"],
    ["employ", "1000000000.00", "agent_alone"],
    ["employ", "9999999999999.99", "with_guardian_signature"],
  ];

  test.each(rows)("%s %s: %s", (kind, amount, says) => {
    expect(actUnderGrant(MAX, kind, amount)).toBe(says);
  });
});

describe("what it reads and what it does not", () => {
  test("the choices a grant reads back from its canonical form answer the same", () => {
    const read = grantFromCanonical(buildGrant(B, { number: 1, version: 2 }).canonical);
    expect(read).toBeDefined();
    const choices = (read as NonNullable<typeof read>).value.choices;
    expect(Object.isFrozen(choices)).toBe(true);
    expect(actUnderGrant(choices, "pay", "1.01")).toBe("with_guardian_signature");
    expect(actUnderGrant(choices, "provideServices", "1250000.01")).toBe("amount_above_limit");
    expect(actUnderGrant(choices, "buy", "1.00")).toBe("kind_not_allowed");
  });

  test("the amount per thirty days is not read: one act is not checked against it", () => {
    // Fixture A: buy and engageContractor at 1000 per thirty days, above the amount per act with
    // the Guardian's signature. An act above the thirty days' amount is read against the amount
    // per act alone.
    expect(A.acts.buy).toMatchObject({ per30Days: 1000, above: "guardian_signature" });
    expect(actUnderGrant(A, "buy", "1000.01")).toBe("with_guardian_signature");
    expect(actUnderGrant(A, "engageContractor", "1000.01")).toBe("with_guardian_signature");
    expect(actUnderGrant(A, "pay", "1000.01")).toBe("amount_above_limit");
  });

  test("the counterparties and the end of a grant are not read", () => {
    const anyoneUntilRevoked = edited(B, (c) => {
      c.counterparties = "anyone";
      c.endsOn = null;
    });
    expect(actUnderGrant(anyoneUntilRevoked, "employ", "3000.00")).toBe("agent_alone");
    expect(actUnderGrant(B, "employ", "3000.00")).toBe("agent_alone");
  });

  test.each([
    "200",
    "200.0",
    "200.001",
    "-1.00",
    "01.00",
    "1e3",
    "",
    " 1.00",
    "Not stated",
    "10000000000000.00",
  ])("an amount not in the form, %j, throws: the check refuses it first", (amount) => {
    expect(() => actUnderGrant(A, "buy", amount)).toThrow(/amount/);
  });

  test("a kind that is not one of the eleven throws: the check refuses it first", () => {
    expect(() => actUnderGrant(A, "lend" as AgentActKind, "1.00")).toThrow(/kind/);
    expect(() => actUnderGrant(A, "toString" as AgentActKind, "1.00")).toThrow(/kind/);
  });

  test("a mode a grant does not have throws, and is never read as one that allows", () => {
    const odd = structuredClone(A) as unknown as { heavyActs: { employ: unknown } };
    odd.heavyActs.employ = { mode: "sometimes" };
    expect(() => actUnderGrant(odd as unknown as GrantChoices, "employ", "1.00")).toThrow(/mode/);
  });
});
