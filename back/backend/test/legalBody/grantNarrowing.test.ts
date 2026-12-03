/**
 * The rule of a narrowing: two sets of grant choices compared line by line. Each of the thirteen
 * lines of a grant reads `same`, `narrower` or `wider`, and a change is a narrowing only when no
 * line is wider and at least one is narrower. Section 5.8 of the Charter: a change that widens in
 * one respect and narrows in another is a widening as a whole.
 *
 * Pure: no clock, no database. Every set of choices here is first checked to be valid, as the rule
 * takes it. Every amount and every day is a made-up fixture.
 */
import { describe, expect, test } from "vitest";
import { GRANT_LINES as RECORD_GRANT_LINES } from "../../src/legalBody/charterRecord";
import {
  GRANT_LINES,
  type GrantActSetting,
  type GrantChoices,
  type GrantHeavySetting,
  type GrantLine,
  type GrantSpendSetting,
  checkGrantChoices,
} from "../../src/legalBody/grant";
import {
  type LineChange,
  compareGrantChoices,
  isNarrowing,
} from "../../src/legalBody/grantNarrowing";
import { A, B } from "../helpers/grantFixtures";

/** A copy of `base` with `edit` applied. It throws unless the copy is valid choices, as the rule
 *  takes them; it runs while the cases are collected, outside any test. */
function edited(base: GrantChoices, edit: (c: GrantChoices) => void): GrantChoices {
  const c = structuredClone(base);
  edit(c);
  const checked = checkGrantChoices(c);
  if (!("choices" in checked))
    throw new Error(`a case is not valid choices: ${JSON.stringify(checked.problems)}`);
  return c;
}

/** Every line as `expected` names it, the rest `same`. */
function linesOf(expected: { narrower: GrantLine[]; wider: GrantLine[] }) {
  return Object.fromEntries(
    GRANT_LINES.map((line): [GrantLine, LineChange] => [
      line,
      expected.narrower.includes(line)
        ? "narrower"
        : expected.wider.includes(line)
          ? "wider"
          : "same",
    ]),
  );
}

/** A case: its name, the choices before, the choices after, and the lines that move. */
type Case = [string, GrantChoices, GrantChoices, GrantLine[]];

/** A with its end on a fixed day. */
const A_ENDING = edited(A, (c) => {
  c.endsOn = "2027-12-31";
});

describe("the lines of a grant", () => {
  test("GRANT_LINES lives in grant.ts, and the Charter record exports the same list", () => {
    expect(RECORD_GRANT_LINES).toBe(GRANT_LINES);
    expect(GRANT_LINES).toHaveLength(13);
  });
});

// A holds employ, borrow and guarantee at not_allowed, the lowest mode: nothing is narrower than
// that, so those cases start from A with the line set higher first.
describe("a narrower change of one line, from A", () => {
  const cases: Case[] = [
    [
      "acts.provideServices: perAct 2000 to 1999",
      A,
      edited(A, (c) => {
        c.acts.provideServices = { allowed: true, perAct: 1999, above: "guardian_signature" };
      }),
      ["acts.provideServices"],
    ],
    [
      "acts.acceptEngagement: above guardian_signature to not_allowed",
      A,
      edited(A, (c) => {
        c.acts.acceptEngagement = { allowed: true, perAct: 2000, above: "not_allowed" };
      }),
      ["acts.acceptEngagement"],
    ],
    [
      "acts.issueInvoice: to { allowed: false }",
      A,
      edited(A, (c) => {
        c.acts.issueInvoice = { allowed: false };
      }),
      ["acts.issueInvoice"],
    ],
    [
      "acts.receivePayment: to false, together with acts.issueInvoice off (invoices need payment)",
      A,
      edited(A, (c) => {
        c.acts.issueInvoice = { allowed: false };
        c.acts.receivePayment = { allowed: false };
      }),
      ["acts.issueInvoice", "acts.receivePayment"],
    ],
    [
      "acts.receivePayment: to false alone, from A with invoices already off",
      edited(A, (c) => {
        c.acts.issueInvoice = { allowed: false };
      }),
      edited(A, (c) => {
        c.acts.issueInvoice = { allowed: false };
        c.acts.receivePayment = { allowed: false };
      }),
      ["acts.receivePayment"],
    ],
    [
      "acts.buy: perAct 200 to 199",
      A,
      edited(A, (c) => {
        c.acts.buy = { allowed: true, perAct: 199, per30Days: 1000, above: "guardian_signature" };
      }),
      ["acts.buy"],
    ],
    [
      "acts.buy: per30Days 1000 to 999",
      A,
      edited(A, (c) => {
        c.acts.buy = { allowed: true, perAct: 200, per30Days: 999, above: "guardian_signature" };
      }),
      ["acts.buy"],
    ],
    [
      "acts.buy: above guardian_signature to not_allowed",
      A,
      edited(A, (c) => {
        c.acts.buy = { allowed: true, perAct: 200, per30Days: 1000, above: "not_allowed" };
      }),
      ["acts.buy"],
    ],
    [
      "acts.pay: to { allowed: false }",
      A,
      edited(A, (c) => {
        c.acts.pay = { allowed: false };
      }),
      ["acts.pay"],
    ],
    [
      "acts.engageContractor: perAct 500 to 400, per30Days 1000 to 600 and above to not_allowed",
      A,
      edited(A, (c) => {
        c.acts.engageContractor = {
          allowed: true,
          perAct: 400,
          per30Days: 600,
          above: "not_allowed",
        };
      }),
      ["acts.engageContractor"],
    ],
    [
      "heavyActs.employ: guardian_signature to not_allowed",
      edited(A, (c) => {
        c.heavyActs.employ = { mode: "guardian_signature" };
      }),
      A,
      ["heavyActs.employ"],
    ],
    [
      "heavyActs.borrow: alone 500 to guardian_signature",
      edited(A, (c) => {
        c.heavyActs.borrow = { mode: "alone", perAct: 500 };
      }),
      edited(A, (c) => {
        c.heavyActs.borrow = { mode: "guardian_signature" };
      }),
      ["heavyActs.borrow"],
    ],
    [
      "heavyActs.guarantee: alone 500 to alone 499",
      edited(A, (c) => {
        c.heavyActs.guarantee = { mode: "alone", perAct: 500 };
      }),
      edited(A, (c) => {
        c.heavyActs.guarantee = { mode: "alone", perAct: 499 };
      }),
      ["heavyActs.guarantee"],
    ],
    [
      "heavyActs.guarantee: alone 500 to not_allowed",
      edited(A, (c) => {
        c.heavyActs.guarantee = { mode: "alone", perAct: 500 };
      }),
      A,
      ["heavyActs.guarantee"],
    ],
    [
      "heavyActs.transferProperty: guardian_signature to not_allowed",
      A,
      edited(A, (c) => {
        c.heavyActs.transferProperty = { mode: "not_allowed" };
      }),
      ["heavyActs.transferProperty"],
    ],
    [
      "counterparties: anyone to active_legal_body",
      A,
      edited(A, (c) => {
        c.counterparties = "active_legal_body";
      }),
      ["counterparties"],
    ],
    ["endsOn: null to 2027-12-31", A, A_ENDING, ["endsOn"]],
    [
      "endsOn: 2027-12-31 to 2027-12-30",
      A_ENDING,
      edited(A, (c) => {
        c.endsOn = "2027-12-30";
      }),
      ["endsOn"],
    ],
  ];

  test("the cases cover each of the thirteen lines", () => {
    expect(new Set(cases.flatMap(([, , , lines]) => lines))).toEqual(new Set(GRANT_LINES));
  });

  test.each(cases)("%s", (_name, before, after, narrower) => {
    expect(compareGrantChoices(before, after)).toEqual({
      lines: linesOf({ narrower, wider: [] }),
      narrower,
      wider: [],
    });
    expect(isNarrowing(before, after)).toBe(true);
  });
});

describe("a wider change of one line", () => {
  const cases: Case[] = [
    [
      "acts.pay: above not_allowed to guardian_signature",
      A,
      edited(A, (c) => {
        c.acts.pay = { allowed: true, perAct: 200, per30Days: 1000, above: "guardian_signature" };
      }),
      ["acts.pay"],
    ],
    [
      "acts.buy: perAct 200 to 201",
      A,
      edited(A, (c) => {
        c.acts.buy = { allowed: true, perAct: 201, per30Days: 1000, above: "guardian_signature" };
      }),
      ["acts.buy"],
    ],
    [
      "acts.buy: per30Days 1000 to 1001",
      A,
      edited(A, (c) => {
        c.acts.buy = { allowed: true, perAct: 200, per30Days: 1001, above: "guardian_signature" };
      }),
      ["acts.buy"],
    ],
    [
      "acts.provideServices: perAct 2000 to 2001",
      A,
      edited(A, (c) => {
        c.acts.provideServices = { allowed: true, perAct: 2001, above: "guardian_signature" };
      }),
      ["acts.provideServices"],
    ],
    [
      "acts.pay: a lower perAct with above not_allowed to guardian_signature is wider as a whole",
      A,
      edited(A, (c) => {
        c.acts.pay = { allowed: true, perAct: 100, per30Days: 1000, above: "guardian_signature" };
      }),
      ["acts.pay"],
    ],
    [
      "acts.buy: a lower perAct with per30Days 1000 to 1001 is wider as a whole",
      A,
      edited(A, (c) => {
        c.acts.buy = { allowed: true, perAct: 100, per30Days: 1001, above: "guardian_signature" };
      }),
      ["acts.buy"],
    ],
    [
      "acts.acceptEngagement: perAct 2000 to 1000 with above not_allowed to guardian_signature is wider as a whole",
      edited(A, (c) => {
        c.acts.acceptEngagement = { allowed: true, perAct: 2000, above: "not_allowed" };
      }),
      edited(A, (c) => {
        c.acts.acceptEngagement = { allowed: true, perAct: 1000, above: "guardian_signature" };
      }),
      ["acts.acceptEngagement"],
    ],
    [
      "acts.buy: an act not allowed to allowed",
      edited(A, (c) => {
        c.acts.buy = { allowed: false };
      }),
      A,
      ["acts.buy"],
    ],
    [
      "acts.acceptEngagement: an act not allowed to allowed",
      edited(A, (c) => {
        c.acts.acceptEngagement = { allowed: false };
      }),
      A,
      ["acts.acceptEngagement"],
    ],
    [
      "acts.receivePayment: false to true",
      edited(A, (c) => {
        c.acts.issueInvoice = { allowed: false };
        c.acts.receivePayment = { allowed: false };
      }),
      edited(A, (c) => {
        c.acts.issueInvoice = { allowed: false };
      }),
      ["acts.receivePayment"],
    ],
    [
      "heavyActs.employ: not_allowed to guardian_signature",
      A,
      edited(A, (c) => {
        c.heavyActs.employ = { mode: "guardian_signature" };
      }),
      ["heavyActs.employ"],
    ],
    [
      "heavyActs.borrow: guardian_signature to alone 1",
      edited(A, (c) => {
        c.heavyActs.borrow = { mode: "guardian_signature" };
      }),
      edited(A, (c) => {
        c.heavyActs.borrow = { mode: "alone", perAct: 1 };
      }),
      ["heavyActs.borrow"],
    ],
    [
      "counterparties: active_legal_body to anyone",
      edited(A, (c) => {
        c.counterparties = "active_legal_body";
      }),
      A,
      ["counterparties"],
    ],
    [
      "endsOn: 2027-12-31 to 2028-01-01",
      A_ENDING,
      edited(A, (c) => {
        c.endsOn = "2028-01-01";
      }),
      ["endsOn"],
    ],
    ["endsOn: 2027-12-31 to null", A_ENDING, A, ["endsOn"]],
  ];

  test.each(cases)("%s", (_name, before, after, wider) => {
    expect(compareGrantChoices(before, after)).toEqual({
      lines: linesOf({ narrower: [], wider }),
      narrower: [],
      wider,
    });
    expect(isNarrowing(before, after)).toBe(false);
  });
});

describe("several lines at once", () => {
  test("a change that narrows one line and widens another is a widening as a whole", () => {
    const after = edited(A, (c) => {
      c.acts.buy = { allowed: true, perAct: 100, per30Days: 1000, above: "guardian_signature" };
      c.acts.pay = { allowed: true, perAct: 300, per30Days: 1000, above: "not_allowed" };
    });
    expect(compareGrantChoices(A, after)).toEqual({
      lines: linesOf({ narrower: ["acts.buy"], wider: ["acts.pay"] }),
      narrower: ["acts.buy"],
      wider: ["acts.pay"],
    });
    expect(isNarrowing(A, after)).toBe(false);
  });

  test("several narrower lines are listed in the order of GRANT_LINES", () => {
    const after = edited(A, (c) => {
      c.endsOn = "2027-06-30";
      c.counterparties = "active_legal_body";
      c.acts.provideServices = { allowed: false };
    });
    const narrower: GrantLine[] = ["acts.provideServices", "counterparties", "endsOn"];
    expect(compareGrantChoices(A, after)).toEqual({
      lines: linesOf({ narrower, wider: [] }),
      narrower,
      wider: [],
    });
    expect(isNarrowing(A, after)).toBe(true);
  });
});

describe("from B", () => {
  test("heavyActs.employ: alone 3000 to guardian_signature is narrower", () => {
    const after = edited(B, (c) => {
      c.heavyActs.employ = { mode: "guardian_signature" };
    });
    const result = compareGrantChoices(B, after);
    expect(result.lines["heavyActs.employ"]).toBe("narrower");
    expect(result).toEqual({
      lines: linesOf({ narrower: ["heavyActs.employ"], wider: [] }),
      narrower: ["heavyActs.employ"],
      wider: [],
    });
    expect(isNarrowing(B, after)).toBe(true);
  });

  test("heavyActs.employ: alone 3000 to alone 2999 is narrower", () => {
    const after = edited(B, (c) => {
      c.heavyActs.employ = { mode: "alone", perAct: 2999 };
    });
    expect(compareGrantChoices(B, after)).toEqual({
      lines: linesOf({ narrower: ["heavyActs.employ"], wider: [] }),
      narrower: ["heavyActs.employ"],
      wider: [],
    });
    expect(isNarrowing(B, after)).toBe(true);
  });

  test("heavyActs.guarantee: alone 1 to alone 2 is wider", () => {
    const after = edited(B, (c) => {
      c.heavyActs.guarantee = { mode: "alone", perAct: 2 };
    });
    expect(compareGrantChoices(B, after)).toEqual({
      lines: linesOf({ narrower: [], wider: ["heavyActs.guarantee"] }),
      narrower: [],
      wider: ["heavyActs.guarantee"],
    });
    expect(isNarrowing(B, after)).toBe(false);
  });
});

describe("identical choices", () => {
  test.each([
    ["A and A", A, A],
    ["B and B", B, B],
    ["A and a copy of A", A, structuredClone(A)],
    ["B and a copy of B", B, structuredClone(B)],
  ])("%s: every line is the same, and it is no narrowing", (_name, before, after) => {
    expect(compareGrantChoices(before, after)).toEqual({
      lines: linesOf({ narrower: [], wider: [] }),
      narrower: [],
      wider: [],
    });
    expect(isNarrowing(before, after)).toBe(false);
  });
});

// ── The property over generated pairs ─────────────────────────────────────────────────────────

/** mulberry32: a small seeded generator of numbers in [0, 1), so every run draws the same pairs. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Few values, so two draws often meet and every kind of change between them shows up. */
const AMOUNTS = [1, 2, 3, 5, 8] as const;
const ENDS = [null, "2027-01-01", "2027-06-30", "2027-12-31"] as const;

function generator(seed: number) {
  const random = seeded(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const chance = (p: number): boolean => random() < p;
  const above = () => pick(["guardian_signature", "not_allowed"] as const);

  const act = (): GrantActSetting =>
    chance(0.75) ? { allowed: true, perAct: pick(AMOUNTS), above: above() } : { allowed: false };
  const spend = (): GrantSpendSetting => {
    if (!chance(0.75)) return { allowed: false };
    const perAct = pick(AMOUNTS);
    return {
      allowed: true,
      perAct,
      per30Days: pick(AMOUNTS.filter((n) => n >= perAct)),
      above: above(),
    };
  };
  const heavy = (): GrantHeavySetting => {
    const mode = pick(["not_allowed", "guardian_signature", "alone"] as const);
    return mode === "alone" ? { mode, perAct: pick(AMOUNTS) } : { mode };
  };
  const line: Record<GrantLine, (c: GrantChoices) => void> = {
    "acts.provideServices": (c) => {
      c.acts.provideServices = act();
    },
    "acts.acceptEngagement": (c) => {
      c.acts.acceptEngagement = act();
    },
    "acts.issueInvoice": (c) => {
      c.acts.issueInvoice = act();
    },
    "acts.receivePayment": (c) => {
      c.acts.receivePayment = { allowed: chance(0.75) };
    },
    "acts.buy": (c) => {
      c.acts.buy = spend();
    },
    "acts.pay": (c) => {
      c.acts.pay = spend();
    },
    "acts.engageContractor": (c) => {
      c.acts.engageContractor = spend();
    },
    "heavyActs.employ": (c) => {
      c.heavyActs.employ = heavy();
    },
    "heavyActs.borrow": (c) => {
      c.heavyActs.borrow = heavy();
    },
    "heavyActs.guarantee": (c) => {
      c.heavyActs.guarantee = heavy();
    },
    "heavyActs.transferProperty": (c) => {
      c.heavyActs.transferProperty = heavy();
    },
    counterparties: (c) => {
      c.counterparties = pick(["anyone", "active_legal_body"] as const);
    },
    endsOn: (c) => {
      c.endsOn = pick(ENDS);
    },
  };
  /** Invoices need payment: the one rule that ties two lines. */
  const keepInvoicesPaid = (c: GrantChoices): GrantChoices => {
    if (c.acts.issueInvoice.allowed) c.acts.receivePayment = { allowed: true };
    return c;
  };

  return {
    /** A fresh set of choices, every line drawn. */
    choices(): GrantChoices {
      const c = structuredClone(A);
      for (const l of GRANT_LINES) line[l](c);
      return keepInvoicesPaid(c);
    },
    /** `base` with a few of its lines drawn again. */
    near(base: GrantChoices): GrantChoices {
      const c = structuredClone(base);
      for (const l of GRANT_LINES) if (chance(0.25)) line[l](c);
      return keepInvoicesPaid(c);
    },
  };
}

// ── A model of what a line lets the agent do ──────────────────────────────────────────────────

/** What the agent may do at one point of a line: 0 not at all, 1 only with the Guardian Wallet's
 *  signature, 2 alone. */
type Level = 0 | 1 | 2;

/** A plain act at amount n. */
const actLevel = (s: GrantActSetting, n: number): Level =>
  !s.allowed ? 0 : n <= s.perAct ? 2 : s.above === "guardian_signature" ? 1 : 0;

/** A spending act at n per act and m per thirty days. */
function spendLevel(s: GrantSpendSetting, n: number, m: number): Level {
  if (!s.allowed) return 0;
  if (n <= s.perAct && m <= s.per30Days) return 2;
  return s.above === "guardian_signature" ? 1 : 0;
}

/** An act of section 5.6 at amount n. */
const heavyLevel = (s: GrantHeavySetting, n: number): Level =>
  s.mode === "not_allowed" ? 0 : s.mode === "guardian_signature" ? 1 : n <= s.perAct ? 2 : 1;

/** The end, on day d (`YYYY-MM-DD`, which compares as text). */
const endLevel = (end: string | null, d: string): Level => (end === null || d <= end ? 2 : 0);

/** The day after d. */
const dayAfter = (d: string): string =>
  new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The amounts a line is looked at: every amount the generator draws from, each of the two
 *  settings' own `perAct` and `per30Days`, and each of those plus 1. */
function amountsOf(...settings: object[]): number[] {
  const amounts = new Set<number>(AMOUNTS);
  for (const s of settings)
    for (const key of ["perAct", "per30Days"] as const)
      if (key in s) amounts.add((s as Record<typeof key, number>)[key]);
  return [...new Set([...amounts].flatMap((n) => [n, n + 1]))];
}

/** A line's levels before and after, at the same points. */
type Levels = [before: Level[], after: Level[]];

function plain(before: GrantActSetting, after: GrantActSetting): Levels {
  const ns = amountsOf(before, after);
  return [ns.map((n) => actLevel(before, n)), ns.map((n) => actLevel(after, n))];
}

function spending(before: GrantSpendSetting, after: GrantSpendSetting): Levels {
  const ns = amountsOf(before, after);
  const pairs = ns.flatMap((n) => ns.map((m): [number, number] => [n, m]));
  return [
    pairs.map(([n, m]) => spendLevel(before, n, m)),
    pairs.map(([n, m]) => spendLevel(after, n, m)),
  ];
}

function heavy(before: GrantHeavySetting, after: GrantHeavySetting): Levels {
  const ns = amountsOf(before, after);
  return [ns.map((n) => heavyLevel(before, n)), ns.map((n) => heavyLevel(after, n))];
}

/** Each line of the model, for a change from `b` to `a`. A counterparty is one with no active
 *  legal body; the end is looked at on both end days and the day after each. */
const MODEL: Readonly<Record<GrantLine, (b: GrantChoices, a: GrantChoices) => Levels>> = {
  "acts.provideServices": (b, a) => plain(b.acts.provideServices, a.acts.provideServices),
  "acts.acceptEngagement": (b, a) => plain(b.acts.acceptEngagement, a.acts.acceptEngagement),
  "acts.issueInvoice": (b, a) => plain(b.acts.issueInvoice, a.acts.issueInvoice),
  "acts.receivePayment": (b, a) => [
    [b.acts.receivePayment.allowed ? 2 : 0],
    [a.acts.receivePayment.allowed ? 2 : 0],
  ],
  "acts.buy": (b, a) => spending(b.acts.buy, a.acts.buy),
  "acts.pay": (b, a) => spending(b.acts.pay, a.acts.pay),
  "acts.engageContractor": (b, a) => spending(b.acts.engageContractor, a.acts.engageContractor),
  "heavyActs.employ": (b, a) => heavy(b.heavyActs.employ, a.heavyActs.employ),
  "heavyActs.borrow": (b, a) => heavy(b.heavyActs.borrow, a.heavyActs.borrow),
  "heavyActs.guarantee": (b, a) => heavy(b.heavyActs.guarantee, a.heavyActs.guarantee),
  "heavyActs.transferProperty": (b, a) =>
    heavy(b.heavyActs.transferProperty, a.heavyActs.transferProperty),
  counterparties: (b, a) => [
    [b.counterparties === "anyone" ? 2 : 0],
    [a.counterparties === "anyone" ? 2 : 0],
  ],
  endsOn: (b, a) => {
    const days = [b.endsOn, a.endsOn]
      .filter((d): d is string => d !== null)
      .flatMap((d) => [d, dayAfter(d)]);
    return [days.map((d) => endLevel(b.endsOn, d)), days.map((d) => endLevel(a.endsOn, d))];
  },
};

describe("a property over generated pairs", () => {
  test("isNarrowing(a, b) and isNarrowing(b, a) are never both true, nor is any line narrower both ways; every line reads as the model of what the agent may do says", () => {
    const draw = generator(20261202);
    const PAIRS = 400;
    let narrowings = 0;
    let mixed = 0;
    let identical = 0;
    for (let i = 0; i < PAIRS; i++) {
      const a = draw.choices();
      const b = i % 5 === 0 ? draw.choices() : draw.near(a);
      const pair = JSON.stringify({ before: a, after: b });
      expect(checkGrantChoices(a), pair).toEqual({ choices: a });
      expect(checkGrantChoices(b), pair).toEqual({ choices: b });

      const ab = compareGrantChoices(a, b);
      const ba = compareGrantChoices(b, a);
      expect(isNarrowing(a, b) && isNarrowing(b, a), pair).toBe(false);
      for (const l of GRANT_LINES) {
        const line = `${l} ${pair}`;
        expect(ab.lines[l] === "narrower" && ba.lines[l] === "narrower", line).toBe(false);
        expect(ab.lines[l] === "same", line).toBe(ba.lines[l] === "same");

        // The model: `same` is equal levels at every point; `narrower`, the new level at most the
        // old at every point and lower at one; `wider`, the new level higher at one point.
        const [before, after] = MODEL[l](a, b);
        const higher = after.some((level, at) => level > (before[at] as Level));
        const lower = after.some((level, at) => level < (before[at] as Level));
        expect(ab.lines[l] === "same", line).toBe(!higher && !lower);
        expect(ab.lines[l] === "narrower", line).toBe(!higher && lower);
        expect(ab.lines[l] === "wider", line).toBe(higher);
      }
      // The two lists say what the lines say, in the order of GRANT_LINES.
      expect(ab.narrower, pair).toEqual(GRANT_LINES.filter((l) => ab.lines[l] === "narrower"));
      expect(ab.wider, pair).toEqual(GRANT_LINES.filter((l) => ab.lines[l] === "wider"));
      expect(isNarrowing(a, b), pair).toBe(ab.wider.length === 0 && ab.narrower.length > 0);

      if (isNarrowing(a, b) || isNarrowing(b, a)) narrowings++;
      else if (ab.narrower.length === 0 && ab.wider.length === 0) identical++;
      else mixed++;
    }
    // The pairs are not all of one kind, so the property is tested, not met by default.
    expect(narrowings).toBeGreaterThan(PAIRS / 20);
    expect(mixed).toBeGreaterThan(PAIRS / 20);
    expect(identical).toBeGreaterThan(0);
  });
});
