/**
 * The money lines of a grant: what the agent may pay from the Treasury. Each limit is tried at its
 * bound and on both sides of it, the payees have one spelling, and a value is refused, never
 * cleaned. Every address and amount here is made up.
 */
import type { Address } from "viem";
import { describe, expect, test } from "vitest";
import type { FieldProblem } from "../../src/legalBody/textRules";
import { type MoneyLines, payeesAmong, readPayments } from "../../src/record/moneyLines";

const ONE: Address = "0x1111111111111111111111111111111111111111";
const TWO: Address = "0x2222222222222222222222222222222222222222";
/** An address with letters, so it has another letter case. */
const LETTERS: Address = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
/** `n` addresses, in order. */
const addresses = (n: number): Address[] =>
  Array.from({ length: n }, (_, i): Address => `0x${(i + 1).toString(16).padStart(40, "0")}`);

const LINES = {
  allowed: true,
  capMicroUsd: 200_000_000,
  budgetMicroUsd: 1_000_000_000,
  periodDays: 30,
  payees: [ONE, TWO],
  pocket: { budgetMicroUsd: 20_000_000, periodDays: 7 },
};
const MAX = 1_000_000_000_000_000;

const read = (raw: unknown) => {
  const problems: FieldProblem[] = [];
  const payments = readPayments("payments", raw, problems);
  return { payments, problems };
};
/** `LINES` with `changes`, read. */
const withLines = (changes: Record<string, unknown>) => read({ ...LINES, ...changes });
/** `LINES` with `changes` are taken as they are. */
const taken = (changes: Record<string, unknown>) =>
  expect(withLines(changes)).toEqual({ payments: { ...LINES, ...changes }, problems: [] });
/** `LINES` with `changes` are refused, for these problems and no other. */
const refused = (changes: Record<string, unknown>, ...problems: [string, string][]) =>
  expect(withLines(changes)).toEqual({
    payments: undefined,
    problems: problems.map(([field, problem]) => ({ field: `payments.${field}`, problem })),
  });

const AMOUNT =
  "must be a whole number of millionths of a US dollar from 1 to 1,000,000,000,000,000";
const PERIOD = "must be 7, 14 or 30";
const PAYEES = "must be anyone or a list of 1 to 20 addresses";
const LOWER_CASE = "must hold only whole addresses, in lower case";

describe("payments allowed or not", () => {
  test("the four money lines are read as given, into a value of its own", () => {
    const raw = structuredClone(LINES);
    const { payments, problems } = read(raw);
    expect(problems).toEqual([]);
    expect(payments).toEqual(LINES);
    raw.payees.push(LETTERS);
    raw.pocket.budgetMicroUsd = 1;
    expect(payments).toEqual(LINES);
  });

  test("payments not allowed carry nothing else", () => {
    expect(read({ allowed: false })).toEqual({ payments: { allowed: false }, problems: [] });
    expect(read({ ...LINES, allowed: false, pocket: null })).toEqual({
      payments: undefined,
      problems: ["capMicroUsd", "budgetMicroUsd", "periodDays", "payees", "pocket"].map((key) => ({
        field: `payments.${key}`,
        problem: "must be absent when the act is not allowed",
      })),
    });
  });

  test.each([[undefined], [null], ["yes"], [1], ["true"]])(
    "an allowed that is not true or false: %s",
    (allowed) => refused({ allowed }, ["allowed", "must be true or false"]),
  );

  test.each([[undefined], [null], [[]], ["anyone"], [7]])("not an object: %s", (raw) => {
    expect(read(raw)).toEqual({
      payments: undefined,
      problems: [{ field: "payments", problem: "must be an object" }],
    });
  });

  test("every line is needed, and a missing one is never filled in", () => {
    expect(read({ allowed: true })).toEqual({
      payments: undefined,
      problems: [
        { field: "payments.capMicroUsd", problem: AMOUNT },
        { field: "payments.budgetMicroUsd", problem: AMOUNT },
        { field: "payments.periodDays", problem: PERIOD },
        { field: "payments.payees", problem: PAYEES },
        { field: "payments.pocket", problem: "must be null or an object" },
      ],
    });
  });

  test("a key that is not a money line gives no payments, even beside good ones", () => {
    refused({ perDay: 5 }, ["perDay", "is not a field of a grant"]);
    expect(read({ allowed: false, note: "x" })).toEqual({
      payments: undefined,
      problems: [{ field: "payments.note", problem: "is not a field of a grant" }],
    });
  });

  test("a value the lines inherit is not theirs", () => {
    const { capMicroUsd, ...rest } = LINES;
    const inherits = Object.assign(Object.create({ capMicroUsd }), rest);
    expect(read(inherits)).toEqual({
      payments: undefined,
      problems: [{ field: "payments.capMicroUsd", problem: AMOUNT }],
    });
  });
});

describe("the two amounts", () => {
  test("from 1 millionth to the greatest amount", () => {
    taken({ capMicroUsd: 1 });
    taken({ capMicroUsd: 1, budgetMicroUsd: 1, pocket: null });
    taken({ capMicroUsd: MAX, budgetMicroUsd: MAX });
  });

  test.each([
    [0],
    [-1],
    [-0],
    [0.5],
    [200_000_000.5],
    ["200000000"],
    [MAX + 1],
    [2 ** 53],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [null],
    [true],
    [[200_000_000]],
  ])("an amount that is not a whole number in range is refused, never converted: %s", (bad) => {
    refused({ capMicroUsd: bad }, ["capMicroUsd", AMOUNT]);
    refused({ budgetMicroUsd: bad }, ["budgetMicroUsd", AMOUNT]);
  });

  test("a period holds at least one payment", () => {
    taken({ budgetMicroUsd: LINES.capMicroUsd });
    refused({ budgetMicroUsd: LINES.capMicroUsd - 1 }, [
      "budgetMicroUsd",
      "must be at least the most in one payment",
    ]);
  });
});

describe("the length of a period", () => {
  test.each([[7], [14], [30]])("%s days", (periodDays) => {
    taken({ periodDays });
    taken({ pocket: { budgetMicroUsd: 1, periodDays } });
  });

  test.each([[8], [0], [1], [31], [-7], [7.5], ["7"], [null], [undefined]])(
    "%s is not a period",
    (periodDays) => {
      refused({ periodDays }, ["periodDays", PERIOD]);
      refused({ pocket: { budgetMicroUsd: 1, periodDays } }, ["pocket.periodDays", PERIOD]);
    },
  );
});

describe("who may be paid", () => {
  test("anyone, or 1 to 20 addresses", () => {
    taken({ payees: "anyone" });
    taken({ payees: addresses(1) });
    taken({ payees: addresses(20) });
    taken({ payees: [ONE, LETTERS] });
  });

  test.each([
    ["an empty list", []],
    ["21 addresses", addresses(21)],
    ["a list too long to look at", new Array(1_000_000).fill(ONE)],
    ["another word", "Anyone"],
    ["one address outside a list", ONE],
    ["nothing", null],
    ["an object", { 0: ONE, length: 1 }],
  ])("%s", (_name, payees) => refused({ payees }, ["payees", PAYEES]));

  test.each([
    ["upper-case digits", `0x${LETTERS.slice(2).toUpperCase()}`],
    ["mixed case", "0xAbcdefabcdefabcdefabcdefabcdefabcdefabcd"],
    ["an upper-case prefix", `0X${ONE.slice(2)}`],
    ["no prefix", ONE.slice(2)],
    ["one digit short", ONE.slice(0, -1)],
    ["one digit more", `${ONE}1`],
    ["a letter that is no digit", `${ONE.slice(0, -1)}g`],
    ["a space after it", `${ONE} `],
    ["a line feed after it", `${ONE}\n`],
    ["a number", 1],
    ["null", null],
    ["a list", [ONE]],
  ])("an address with %s is refused, never corrected", (_name, address) =>
    refused({ payees: [ONE, address] }, ["payees", LOWER_CASE]),
  );

  test("the zero address", () => {
    refused({ payees: [ZERO, ONE] }, ["payees", "must not hold the zero address"]);
  });

  test("an address twice, side by side or not", () => {
    refused({ payees: [ONE, ONE] }, ["payees", "must not hold an address twice"]);
    refused({ payees: [ONE, TWO, ONE] }, ["payees", "must not hold an address twice"]);
  });

  test("addresses out of order", () => {
    refused({ payees: [TWO, ONE] }, ["payees", "must be in ascending order"]);
    refused({ payees: [ONE, LETTERS, TWO] }, ["payees", "must be in ascending order"]);
  });
});

describe("the small-payments budget", () => {
  test("none, or from 1 millionth to the budget of the payments", () => {
    taken({ pocket: null });
    taken({ pocket: { budgetMicroUsd: 1, periodDays: 7 } });
    taken({ pocket: { budgetMicroUsd: LINES.budgetMicroUsd, periodDays: 30 } });
  });

  test("above the budget of the payments", () => {
    refused({ pocket: { budgetMicroUsd: LINES.budgetMicroUsd + 1, periodDays: 7 } }, [
      "pocket.budgetMicroUsd",
      "must not be more than the most in each period",
    ]);
  });

  test("compared with the budget only when that one is good", () => {
    refused({ budgetMicroUsd: 0, pocket: { budgetMicroUsd: 5, periodDays: 7 } }, [
      "budgetMicroUsd",
      AMOUNT,
    ]);
  });

  test.each([[0], [0.5], ["20"], [MAX + 1]])("an amount of %s", (budgetMicroUsd) =>
    refused({ pocket: { budgetMicroUsd, periodDays: 7 } }, ["pocket.budgetMicroUsd", AMOUNT]),
  );

  test("exactly two keys", () => {
    refused(
      { pocket: {} },
      ["pocket.budgetMicroUsd", "is required"],
      ["pocket.periodDays", "is required"],
    );
    refused({ pocket: { budgetMicroUsd: 5, periodDays: 7, allowed: true } }, [
      "pocket.allowed",
      "is not a field of a grant",
    ]);
  });

  test.each([[undefined], [false], [0], ["none"], [[]]])("neither null nor an object: %s", (bad) =>
    refused({ pocket: bad }, ["pocket", "must be null or an object"]),
  );
});

describe("payees that must not be there", () => {
  const lines = (payees: MoneyLines["payees"]): MoneyLines => ({
    capMicroUsd: 1,
    budgetMicroUsd: 1,
    periodDays: 7,
    payees,
    pocket: null,
  });

  test("the listed ones, in the list's order and as the list writes them", () => {
    expect(payeesAmong(lines([ONE, TWO, LETTERS]), [LETTERS, ONE])).toEqual([ONE, LETTERS]);
    expect(payeesAmong(lines([ONE, TWO]), [LETTERS])).toEqual([]);
    expect(payeesAmong(lines([ONE, TWO]), [])).toEqual([]);
  });

  test("whatever the letter case: an address read from the chain is in mixed case", () => {
    const fromChain: Address = "0xABcdEFABcdEFabcdEfAbCdefabcdeFABcDEFabCD";
    expect(payeesAmong(lines([ONE, LETTERS]), [fromChain])).toEqual([LETTERS]);
  });

  test("anyone lists nobody", () => {
    expect(payeesAmong(lines("anyone"), [ONE])).toEqual([]);
  });
});
