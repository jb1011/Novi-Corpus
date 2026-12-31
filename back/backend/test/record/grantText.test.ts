/**
 * The one written form of a 2.0 grant, and the reader of a published one. The words are proved by
 * the approved example, byte for byte, and by the sha256 of three more texts, written from the
 * approved specification by another program. The reader is given what anyone could publish: it
 * answers only for the very bytes this server would write, and never throws.
 *
 * Every amount and address here is made up.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Address } from "viem";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  RECORD_GRANT_SCHEMA,
  RECORD_GRANT_WORDING,
  type RecordGrantChoices,
  buildRecordGrantText,
  parseRecordGrant,
  readRecordGrantText,
  recordGrantFormWords,
} from "../../src/record/grantText";

const EXAMPLE = readFileSync(
  new URL("../fixtures/record-grant-2026-12-draft-2.example.txt", import.meta.url),
);
const EXAMPLE_TEXT = EXAMPLE.toString("latin1");
const EXAMPLE_DATA = EXAMPLE_TEXT.slice(EXAMPLE_TEXT.lastIndexOf("\n") + "\nData: ".length);
const EXAMPLE_FINGERPRINT = "0x93ad22e255689ef3187f0a9a471105506edceb54a2ee206d0c1f70dc6822447e";

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const utf8 = (text: string) => new TextEncoder().encode(text);

/** The choices of the approved example, as its last line holds them. */
const CHOICES: RecordGrantChoices = {
  payments: {
    allowed: true,
    capMicroUsd: 200_000_000,
    budgetMicroUsd: 1_000_000_000,
    periodDays: 30,
    payees: [
      "0x1111111111111111111111111111111111111111",
      "0x2222222222222222222222222222222222222222",
    ],
    pocket: { budgetMicroUsd: 20_000_000, periodDays: 7 },
  },
  acts: {
    provideServices: { allowed: true, perAct: 5000, above: "guardian_signature" },
    acceptEngagement: { allowed: true, perAct: 5000, above: "not_allowed" },
    issueInvoice: { allowed: true, perAct: 5000, above: "guardian_signature" },
    receivePayment: { allowed: true },
    buy: { allowed: true, perAct: 1000, above: "not_allowed" },
    engageContractor: { allowed: false },
  },
  heavyActs: {
    employ: { mode: "not_allowed" },
    borrow: { mode: "not_allowed" },
    guarantee: { mode: "not_allowed" },
    transferProperty: { mode: "guardian_signature" },
  },
  counterparties: "anyone",
};

/** Nothing allowed: the shortest text. */
const NOTHING: RecordGrantChoices = {
  payments: { allowed: false },
  acts: {
    provideServices: { allowed: false },
    acceptEngagement: { allowed: false },
    issueInvoice: { allowed: false },
    receivePayment: { allowed: false },
    buy: { allowed: false },
    engageContractor: { allowed: false },
  },
  heavyActs: {
    employ: { mode: "not_allowed" },
    borrow: { mode: "not_allowed" },
    guarantee: { mode: "not_allowed" },
    transferProperty: { mode: "not_allowed" },
  },
  counterparties: "anyone",
};

/** The pieces the example does not hold: any payee, no small payments, an act of part 3 left to the
 *  agent alone, the narrower counterparties, and dollars with a fraction. */
const OTHER_PIECES: RecordGrantChoices = {
  payments: {
    allowed: true,
    capMicroUsd: 500_000,
    budgetMicroUsd: 1_250_750_000,
    periodDays: 14,
    payees: "anyone",
    pocket: null,
  },
  acts: {
    provideServices: { allowed: true, perAct: 1, above: "not_allowed" },
    acceptEngagement: { allowed: false },
    issueInvoice: { allowed: false },
    receivePayment: { allowed: false },
    buy: { allowed: true, perAct: 999, above: "guardian_signature" },
    engageContractor: { allowed: true, perAct: 1_250_000, above: "not_allowed" },
  },
  heavyActs: {
    employ: { mode: "alone", perAct: 3000 },
    borrow: { mode: "guardian_signature" },
    guarantee: { mode: "alone", perAct: 1 },
    transferProperty: { mode: "not_allowed" },
  },
  counterparties: "linked_legal_body",
};

/** The longest text the wording can write, as section 7 of the specification describes it. */
const LONGEST: RecordGrantChoices = (() => {
  const most = 999_999_999_999_999;
  const act = { allowed: true, perAct: 1_000_000_000, above: "guardian_signature" } as const;
  const alone = { mode: "alone", perAct: 1_000_000_000 } as const;
  return {
    payments: {
      allowed: true,
      capMicroUsd: most,
      budgetMicroUsd: most,
      periodDays: 30,
      payees: Array.from(
        { length: 20 },
        (_, i): Address => `0x${(i + 1).toString(16).padStart(40, "0")}`,
      ),
      pocket: { budgetMicroUsd: most, periodDays: 30 },
    },
    acts: {
      provideServices: act,
      acceptEngagement: act,
      issueInvoice: act,
      receivePayment: { allowed: true },
      buy: act,
      engageContractor: act,
    },
    heavyActs: { employ: alone, borrow: alone, guarantee: alone, transferProperty: alone },
    counterparties: "linked_legal_body",
  };
})();

const ALL: [string, RecordGrantChoices][] = [
  ["the example", CHOICES],
  ["nothing allowed", NOTHING],
  ["the other pieces", OTHER_PIECES],
  ["the longest", LONGEST],
];

/** A copy of the example's choices, changed by `fn`: no longer typed, so it is returned as unknown. */
// biome-ignore lint/suspicious/noExplicitAny: the tests write shapes a grant's type refuses
const edit = (fn: (c: any) => void): unknown => {
  const c = structuredClone(CHOICES);
  fn(c);
  return c;
};
const problemsOf = (raw: unknown) => {
  const r = parseRecordGrant(raw);
  return "problems" in r ? r.problems : [];
};
/** The line of `text` that starts with `- (letter) `. */
const line = (text: string, letter: string) =>
  text.split("\n").find((l) => l.startsWith(`- (${letter}) `));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("writing a grant", () => {
  test("the approved example, byte for byte, with its fingerprint", () => {
    expect(sha256(EXAMPLE)).toBe(
      "5ff8a08ee23ddebeb4c383cfe8e03aa98839dd77578d86735c5c168c43f2497e",
    );
    const grant = buildRecordGrantText(CHOICES);
    expect(grant.text).toBe(EXAMPLE_TEXT);
    expect(Buffer.compare(grant.bytes, EXAMPLE)).toBe(0);
    expect(grant.bytes).toHaveLength(3715);
    expect(grant.fingerprint).toBe(EXAMPLE_FINGERPRINT);
    expect(grant.canonical).toBe(EXAMPLE_DATA);
    expect(grant.choices).toEqual(CHOICES);
  });

  test.each([
    [
      "nothing allowed",
      NOTHING,
      2339,
      "b6d9af50d0ca4bceb56ebe70663bf2994cbc66614c971d44d0e39fe829535cfe",
    ],
    [
      "the other pieces",
      OTHER_PIECES,
      3519,
      "a9c63eb66253838eba5fbce3cac2fc612da57af0041b37251cd71a3daf6f2b1e",
    ],
    [
      "the longest",
      LONGEST,
      6386,
      "178c88da4bce805b298f890796182132f43a86aee7d4f7dff584e05838210781",
    ],
  ])("%s, as the specification writes it", (_name, choices, length, hash) => {
    const { bytes } = buildRecordGrantText(choices);
    expect(bytes).toHaveLength(length);
    expect(sha256(bytes)).toBe(hash);
  });

  test("payments not allowed: part 1 is one line, and speaks of no amount", () => {
    const paragraphs = buildRecordGrantText(NOTHING).text.split("\n\n");
    expect(paragraphs[2]).toBe(
      "1. Paying from the Treasury. Not allowed: the agent pays nothing from the Treasury under this grant and keeps no Pocket.",
    );
    expect(paragraphs[3]).toMatch(/^2\. Other acts of section 5\.2\. /);
  });

  test("the pieces the example does not hold", () => {
    const { text } = buildRecordGrantText(OTHER_PIECES);
    expect(line(text, "a")).toBe("- (a) the most in one payment: USD 0.50;");
    expect(line(text, "b")).toBe(
      "- (b) the most in each period: USD 1,250.75, in periods of 14 days;",
    );
    expect(line(text, "c")).toBe("- (c) who may be paid: any address;");
    expect(line(text, "d")).toBe("- (d) small payments (the Pocket, section 7.4): none.");
    expect(line(text, "k")).toBe(
      "- (k) employing a person: the agent alone, up to USD 3,000 per employment; above that amount, only with the Guardian Wallet's signature beside the agent's;",
    );
    expect(text).toContain(
      "\n\n4. Counterparties. For the acts of parts 2 and 3: only a party that acts through a legal body the Factory shows as linked to its agent identity (section 4.1) at the time of the act. This limit is declared (section 5.5). Who may be paid from the Treasury is said in part 1 alone.\n\n",
    );
  });

  test.each([
    [1, "USD 0.000001"],
    [10, "USD 0.00001"],
    [500_000, "USD 0.50"],
    [999_999, "USD 0.999999"],
    [1_000_000, "USD 1"],
    [1_010_000, "USD 1.01"],
    [1_100_000, "USD 1.10"],
    [1_123_000, "USD 1.123"],
    [999_000_000, "USD 999"],
    [1_000_000_000, "USD 1,000"],
    [1_250_750_000, "USD 1,250.75"],
    [1_250_000_000_000, "USD 1,250,000"],
    [999_999_999_999_999, "USD 999,999,999.999999"],
    [1_000_000_000_000_000, "USD 1,000,000,000"],
  ])("%s millionths read %s", (capMicroUsd, words) => {
    const { text } = buildRecordGrantText({
      ...CHOICES,
      payments: {
        allowed: true,
        capMicroUsd,
        budgetMicroUsd: 1_000_000_000_000_000,
        periodDays: 30,
        payees: "anyone",
        pocket: null,
      },
    });
    expect(line(text, "a")).toBe(`- (a) the most in one payment: ${words};`);
  });

  test.each(ALL)(
    "%s: plain ASCII, the data alone on the last line, one publishing call",
    (_n, c) => {
      const { text, bytes, canonical } = buildRecordGrantText(c);
      expect(text).toMatch(/^[\n\x20-\x7e]+$/);
      expect(text.endsWith(`\n\nData: ${canonical}`)).toBe(true);
      expect(canonical).not.toContain("\n");
      expect(bytes.length).toBeLessThanOrEqual(8192);
    },
  );

  test("the text does not depend on the order of the keys given", () => {
    const { payments, acts, heavyActs, counterparties } = CHOICES;
    const reordered = { counterparties, heavyActs, acts, payments };
    expect(buildRecordGrantText(reordered).fingerprint).toBe(EXAMPLE_FINGERPRINT);
  });

  test("a grant shares nothing with the choices it was written from, and its choices cannot change", () => {
    const given = structuredClone(CHOICES);
    const grant = buildRecordGrantText(given);
    given.payments = { allowed: false };
    given.acts.buy = { allowed: false };
    expect(grant.choices).toEqual(CHOICES);
    expect(Object.isFrozen(grant)).toBe(true);
    expect(Object.isFrozen(grant.choices)).toBe(true);
    expect(() => {
      (grant.choices.payments as { capMicroUsd: number }).capMicroUsd = 1;
    }).toThrow(TypeError);
    expect(() => {
      (grant.choices.payments as unknown as { payees: Address[] }).payees.pop();
    }).toThrow(TypeError);
  });

  test("choices that are not in the one spelling write no text", () => {
    const error = new Error("record grant: the choices are not in canonical form");
    for (const bad of [
      edit((c) => {
        c.payments.capMicroUsd = "200000000";
      }),
      edit((c) => {
        c.payments.payees.reverse();
      }),
      edit((c) => {
        c.schema = RECORD_GRANT_SCHEMA;
      }),
      null,
    ])
      expect(() => buildRecordGrantText(bad as RecordGrantChoices)).toThrow(error);
  });
});

describe("a posted grant", () => {
  test.each(ALL)("%s is taken as given, in a fresh object", (_name, choices) => {
    const raw = structuredClone(choices);
    const read = parseRecordGrant(raw);
    expect(read).toEqual({ choices });
    raw.counterparties = "anyone";
    raw.heavyActs.employ = { mode: "not_allowed" };
    expect(read).toEqual({ choices });
  });

  test("the four keys and no other: the schema and the wording are not the caller's", () => {
    expect(
      problemsOf(
        edit((c) => {
          c.schema = RECORD_GRANT_SCHEMA;
          c.wording = RECORD_GRANT_WORDING;
          Reflect.deleteProperty(c, "payments");
        }),
      ),
    ).toEqual([
      { field: "schema", problem: "is not a field of a grant" },
      { field: "wording", problem: "is not a field of a grant" },
      { field: "payments", problem: "is required" },
    ]);
  });

  test("a grant of the older form is refused: no paying act, no amount per thirty days, no end", () => {
    expect(
      problemsOf(
        edit((c) => {
          c.acts.pay = { allowed: false };
          c.acts.buy.per30Days = 5000;
          c.counterparties = "active_legal_body";
          c.endsOn = null;
        }),
      ),
    ).toEqual([
      { field: "endsOn", problem: "is not a field of a grant" },
      { field: "acts.pay", problem: "is not a field of a grant" },
      { field: "acts.buy.per30Days", problem: "is not a field of a grant" },
      { field: "counterparties", problem: "must be anyone or linked_legal_body" },
    ]);
  });

  test("each of the ten acts is needed", () => {
    const paths = [
      ...Object.keys(CHOICES.acts).map((act) => `acts.${act}`),
      ...Object.keys(CHOICES.heavyActs).map((act) => `heavyActs.${act}`),
    ];
    expect(paths).toHaveLength(10);
    expect(problemsOf({ ...CHOICES, acts: {}, heavyActs: {} })).toEqual(
      paths.map((field) => ({ field, problem: "is required" })),
    );
  });

  test("an invoice needs payment to be receivable", () => {
    const problem = {
      field: "acts.receivePayment.allowed",
      problem: "must be true when invoices are allowed",
    };
    expect(
      problemsOf(
        edit((c) => {
          c.acts.receivePayment.allowed = false;
        }),
      ),
    ).toEqual([problem]);
    expect(
      problemsOf(
        edit((c) => {
          c.acts.receivePayment.allowed = false;
          c.acts.issueInvoice = { allowed: false };
        }),
      ),
    ).toEqual([]);
  });

  test.each([[0], [1.5], ["5000"], [1_000_000_001], [null], [undefined]])(
    "an act's amount is a whole number of dollars from 1 to 1,000,000,000: not %s",
    (bad) => {
      const problem = "must be a whole number of US dollars from 1 to 1,000,000,000";
      expect(
        problemsOf(
          edit((c) => {
            c.acts.engageContractor = { allowed: true, perAct: bad, above: "not_allowed" };
            c.heavyActs.borrow = { mode: "alone", perAct: bad };
          }),
        ),
      ).toEqual([
        { field: "acts.engageContractor.perAct", problem },
        { field: "heavyActs.borrow.perAct", problem },
      ]);
    },
  );

  test("one choice has one spelling: a setting carries only what it uses", () => {
    expect(
      problemsOf(
        edit((c) => {
          c.acts.engageContractor.perAct = 5;
          c.acts.receivePayment.perAct = 5;
          c.heavyActs.transferProperty.perAct = 5;
          c.payments.pocket.allowed = true;
        }),
      ),
    ).toEqual([
      { field: "payments.pocket.allowed", problem: "is not a field of a grant" },
      { field: "acts.receivePayment.perAct", problem: "is not a field of a grant" },
      {
        field: "acts.engageContractor.perAct",
        problem: "must be absent when the act is not allowed",
      },
      {
        field: "heavyActs.transferProperty.perAct",
        problem: "must be absent unless the mode is alone",
      },
    ]);
  });

  test.each([[null], [[]], ["grant"], [7], [undefined]])(
    "what is not an object is one problem, never a throw: %s",
    (bad) => {
      expect(problemsOf(bad)).toEqual([{ field: "grant", problem: "must be an object" }]);
    },
  );

  test("at most twenty problems are listed, then one line says there are more", () => {
    const problems = problemsOf(
      edit((c) => {
        for (let i = 0; i < 50; i++) c[`k${i}`] = 1;
      }),
    );
    expect(problems).toHaveLength(21);
    expect(problems.at(-1)).toEqual({
      field: "grant",
      problem: "has more problems than the 20 listed",
    });
  });
});

describe("reading a published grant", () => {
  test.each(ALL)("%s is read back whole", (_name, choices) => {
    const written = buildRecordGrantText(choices);
    expect(readRecordGrantText(written.bytes)).toEqual(written);
    // The same bytes in the middle of a larger buffer, as a decoder hands them over.
    const around = new Uint8Array(written.bytes.length + 7).fill(0x7b);
    around.set(written.bytes, 3);
    expect(readRecordGrantText(around.subarray(3, -4))).toEqual(written);
  });

  test("the approved example gives its choices and its fingerprint", () => {
    const grant = readRecordGrantText(EXAMPLE);
    expect(grant?.choices).toEqual(CHOICES);
    expect(grant?.fingerprint).toBe(EXAMPLE_FINGERPRINT);
  });

  test("what is read keeps its own bytes, not the caller's", () => {
    const given = new Uint8Array(EXAMPLE);
    const grant = readRecordGrantText(given);
    given.fill(0);
    expect(Buffer.compare(grant?.bytes ?? new Uint8Array(), EXAMPLE)).toBe(0);
  });
});

/** The example with `from` written `to`: `from` must be there, once unless `all`. */
const changed = (from: string, to: string, all = false): string => {
  const parts = EXAMPLE_TEXT.split(from);
  if (all ? parts.length < 2 : parts.length !== 2)
    throw new Error(`the example holds "${from}" ${parts.length - 1} times`);
  return parts.join(to);
};
/** The example's words with another data line. */
const withData = (data: string): string => changed(EXAMPLE_DATA, data);

describe("a text that is not in our form gives nothing", () => {
  const nothing = (bytes: Uint8Array) => expect(readRecordGrantText(bytes)).toBeUndefined();

  test("any one byte changed, wherever it is", () => {
    const bytes = new Uint8Array(EXAMPLE);
    const read: number[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const kept = bytes[i] as number;
      bytes[i] = kept ^ 1;
      if (readRecordGrantText(bytes) !== undefined) read.push(i);
      bytes[i] = kept;
    }
    expect(read).toEqual([]);
    expect(readRecordGrantText(bytes)).toBeDefined();
  });

  test.each([
    ["one digit changed in the words", changed("one payment: USD 200;", "one payment: USD 900;")],
    [
      "one digit changed in the data",
      changed('"capMicroUsd":200000000', '"capMicroUsd":900000000'),
    ],
    ["a word changed", changed("(l) borrowing: not allowed;", "(l) borrowing: allowed;")],
    ["a letter that only looks the same", changed("(l) borrowing", "(l) b\u043Errowing")],
    ["two spaces", changed("what the Agent Key does", "what the Agent Key  does")],
    ["a line taken out", changed("- (l) borrowing: not allowed;\n", "")],
    [
      "a sentence added before the data",
      changed("\n\nData: ", "\n\nThe agent may borrow.\n\nData: "),
    ],
    [
      "the words of another grant",
      `${buildRecordGrantText(LONGEST).text.split("Data: ")[0]}Data: ${EXAMPLE_DATA}`,
    ],
    ["the data line alone", `Data: ${EXAMPLE_DATA}`],
    ["the words alone", EXAMPLE_TEXT.slice(0, EXAMPLE_TEXT.lastIndexOf("\n"))],
    ["the data line twice", `${EXAMPLE_TEXT}\nData: ${EXAMPLE_DATA}`],
    ["a final line feed", `${EXAMPLE_TEXT}\n`],
    ["a final space", `${EXAMPLE_TEXT} `],
    ["a final zero byte", `${EXAMPLE_TEXT}\0`],
    ["a carriage return before each line feed", changed("\n", "\r\n", true)],
    ["a carriage return before the data line", changed("\nData: ", "\r\nData: ")],
    ["a byte order mark at the start", `\uFEFF${EXAMPLE_TEXT}`],
    ["a byte order mark before the data", withData(`\uFEFF${EXAMPLE_DATA}`)],
    ["another prefix", changed("\nData: ", "\ndata: ")],
    ["no space after the prefix", changed("\nData: ", "\nData:")],
  ])("%s", (_name, text) => nothing(utf8(text)));

  // The words of each of these agree with the values its data line parses to, or the data line is
  // refused: a comparison of values alone would take the first kind for ours.
  test.each([
    ["a space in the data", changed('{"acts":', '{ "acts":')],
    [
      "keys in another order",
      withData(
        EXAMPLE_DATA.replace('"counterparties":"anyone",', "").replace(
          "{",
          '{"counterparties":"anyone",',
        ),
      ),
    ],
    [
      "a key twice, the last one agreeing with the words",
      changed(
        '"counterparties":"anyone"',
        '"counterparties":"linked_legal_body","counterparties":"anyone"',
      ),
    ],
    [
      "an amount twice, the last one agreeing with the words",
      changed('"capMicroUsd":200000000', '"capMicroUsd":1,"capMicroUsd":200000000'),
    ],
    ["an escaped letter in a key", changed('{"acts":', '{"\\u0061cts":')],
    ["an escaped letter in a value", changed('"anyone"', '"\\u0061nyone"')],
    ["1e3 for 1000", changed('"perAct":1000}', '"perAct":1e3}')],
    ["1000.0 for 1000", changed('"perAct":1000}', '"perAct":1000.0}')],
    ["a number that rounds to 1000", changed('"perAct":1000}', '"perAct":1000.00000000000000001}')],
    ["a number as text", changed('"perAct":1000}', '"perAct":"1000"}')],
    ["-0", changed('"perAct":1000}', '"perAct":-0}')],
    [
      "a number above 2^53",
      changed('"budgetMicroUsd":1000000000', '"budgetMicroUsd":9007199254740993'),
    ],
    ["a number JSON cannot hold", changed('"budgetMicroUsd":1000000000', '"budgetMicroUsd":1e999')],
    ["__proto__ as a key", changed('{"acts":', '{"__proto__":{"allowed":true},"acts":')],
    ["the payments under __proto__", changed('"payments":{', '"__proto__":{')],
    ["a key that is not a field", changed('"schema":', '"note":"x","schema":')],
    ["a lone surrogate, escaped, in a value", changed('"anyone"', '"\\ud800"')],
    ["a lone surrogate, escaped, in a key", changed('{"acts":', '{"\\ud800":1,"acts":')],
    ["the older schema", changed("novi.legal-body-grant/2", "novi.legal-body-grant/1")],
    ["another wording", changed('"wording":"2026-12-draft-2"', '"wording":"2026-12-draft-1"')],
    ["no schema", changed('"schema":"novi.legal-body-grant/2",', "")],
    ["null", withData("null")],
    ["a list", withData(`[${EXAMPLE_DATA}]`)],
    ["a string", withData(JSON.stringify(EXAMPLE_DATA))],
    ["no data", withData("")],
    ["not JSON", withData("[[[[")],
    ["two values", withData(`${EXAMPLE_DATA}{}`)],
  ])("%s", (_name, text) => nothing(utf8(text)));

  test("a payee list that is right but in another letter case", () => {
    const lower = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const upper = `0x${lower.slice(2).toUpperCase()}`;
    const { text, bytes } = buildRecordGrantText(
      edit((c) => {
        c.payments.payees = [lower];
      }) as RecordGrantChoices,
    );
    expect(readRecordGrantText(bytes)).toBeDefined();
    expect(text.split(lower)).toHaveLength(3);
    nothing(utf8(text.replaceAll(lower, upper)));
    nothing(utf8(text.replace(lower, upper)));
    nothing(utf8(text.replace(`["${lower}"]`, `["${upper}"]`)));
  });

  test("payees in another order, or twice, in the words and in the data", () => {
    const [one, two] = [
      "0x1111111111111111111111111111111111111111",
      "0x2222222222222222222222222222222222222222",
    ];
    nothing(
      utf8(
        changed(`${one}, ${two}`, `${two}, ${one}`).replace(
          `"${one}","${two}"`,
          `"${two}","${one}"`,
        ),
      ),
    );
    nothing(
      utf8(
        changed(`${one}, ${two}`, `${one}, ${one}`).replace(
          `"${one}","${two}"`,
          `"${one}","${one}"`,
        ),
      ),
    );
  });

  test("no bytes, and bytes that are not UTF-8", () => {
    nothing(new Uint8Array());
    nothing(Uint8Array.of(0xff, 0xfe));
    nothing(Buffer.concat([EXAMPLE, Uint8Array.of(0xc3)]));
    // The bytes of U+D800, and a space in two bytes: neither is UTF-8.
    nothing(Buffer.concat([Uint8Array.of(0xed, 0xa0, 0x80), EXAMPLE]));
    nothing(Buffer.concat([Uint8Array.of(0xc0, 0xa0), EXAMPLE]));
  });

  test("very deep JSON, where a grant's fields should be and in place of them", () => {
    const deep = (n: number) => "[".repeat(n) + "]".repeat(n);
    nothing(utf8(`Data: ${"[".repeat(8000)}`));
    nothing(utf8(`Data: ${deep(4000)}`));
    nothing(utf8(`Data: ${'{"acts":'.repeat(900)}1${"}".repeat(900)}`));
    for (const field of [
      '"anyone"',
      "200000000",
      '["0x1111111111111111111111111111111111111111","0x2222222222222222222222222222222222222222"]',
    ])
      nothing(utf8(withData(EXAMPLE_DATA.replace(field, deep(2000)))));
  });

  test("a text longer than one publishing call is not even parsed", () => {
    const parse = vi.spyOn(JSON, "parse");
    for (const bytes of [
      utf8(`Data: ${"[".repeat(131_066)}`),
      utf8(`Data: {${'"a":1,'.repeat(20_000)}"a":1}`),
      new Uint8Array(131_072).fill(0x20),
      utf8(EXAMPLE_TEXT.padStart(8193, "\n")),
    ])
      nothing(bytes);
    expect(parse).not.toHaveBeenCalled();
  });

  test("bytes at random, after the prefix or not, never throw", () => {
    let seed = 20261229;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 24;
    };
    for (let round = 0; round < 500; round++) {
      const noise = Uint8Array.from({ length: next() }, next);
      nothing(noise);
      nothing(Buffer.concat([utf8("\nData: "), noise.map((b) => b & 0x7f)]));
      const cut = (next() * 256 + next()) % EXAMPLE.length;
      nothing(EXAMPLE.subarray(0, cut));
      nothing(EXAMPLE.subarray(cut + 1));
    }
  });
});

describe("the words the form shows", () => {
  const words = recordGrantFormWords();

  test("one name per line, in the order of the text, and each is the very word of the text", () => {
    const { text } = buildRecordGrantText(LONGEST);
    const inText = text
      .split("\n")
      .filter((l) => /^- \([a-n]\) /.test(l))
      .map((l) => l.slice("- (a) ".length));
    const names = Object.values(words.lines);
    expect(names).toHaveLength(14);
    expect(inText).toHaveLength(14);
    for (const [i, name] of names.entries())
      expect(inText[i]?.startsWith(`${name}: `), name).toBe(true);
  });

  test("each line is named by the path of its choice", () => {
    expect(Object.keys(words.lines)).toEqual([
      "payments.capMicroUsd",
      "payments.budgetMicroUsd",
      "payments.payees",
      "payments.pocket",
      "acts.provideServices",
      "acts.acceptEngagement",
      "acts.issueInvoice",
      "acts.receivePayment",
      "acts.buy",
      "acts.engageContractor",
      "heavyActs.employ",
      "heavyActs.borrow",
      "heavyActs.guarantee",
      "heavyActs.transferProperty",
    ]);
  });

  test("the settings, the payees and the counterparties, as the text writes them", () => {
    expect(words.settings).toEqual({
      not_allowed: "not allowed",
      guardian_signature: "only with the Guardian Wallet's signature beside the agent's",
      alone: "the agent alone",
    });
    expect(words.payees).toEqual({ anyone: "any address", listed: "only these addresses" });
    expect(words.counterparties).toEqual({
      anyone: "anyone.",
      linked_legal_body:
        "only a party that acts through a legal body the Factory shows as linked to its agent identity (section 4.1) at the time of the act. This limit is declared (section 5.5).",
    });
  });

  test("no Pocket, and payments that may be received, as the text writes them", () => {
    expect(words).toMatchObject({ noPocket: "none", allowed: "allowed" });
    const { text } = buildRecordGrantText({
      ...CHOICES,
      payments: { ...CHOICES.payments, pocket: null } as RecordGrantChoices["payments"],
    });
    const lines = text.split("\n");
    expect(lines).toContain(`- (d) ${words.lines["payments.pocket"]}: ${words.noPocket}.`);
    expect(lines).toContain(`- (h) ${words.lines["acts.receivePayment"]}: ${words.allowed};`);
  });

  test("nobody can change them", () => {
    expect(Object.isFrozen(words)).toBe(true);
    for (const group of Object.values(words)) expect(Object.isFrozen(group)).toBe(true);
  });
});
