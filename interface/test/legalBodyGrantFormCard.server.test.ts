/**
 * The grant's form before the order, rendered as the server renders it.
 *
 * Nothing is filled in for the Guardian: in the first state no box is ticked, no radio chosen, no
 * amount field drawn (no line is allowed), and every select of the four acts of section 5.6 stands
 * on its "not allowed" setting, the one the form opens at. No field has a placeholder or a value
 * of the page's. A line is named by the server's words for it, or by its path in the grant. The
 * three rules that never vary stand beside their fields in the server's words, also while the
 * field is closed. Every problem the server named is shown: under its field when the field is
 * open, under its line's name when it is the line's own or its field is closed, and in a list
 * above the form when the form draws no field for it.
 *
 * The amounts and the names here are made up: they are not proposals.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => ({ requests: 0 }));

vi.mock("@/lib/api/legalBodyHooks", () => ({
  useGrantPreviewMutation: () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  }),
}));

import {
  GrantFormCard,
  GrantOrderPanel,
  heldProblemsFor,
  previewOnScreen,
  previewRefusalOf,
} from "@/components/legalBody/GrantFormCard";
import { SimplifiedGrantPanel } from "@/components/legalBody/SimplifiedGrantPanel";
import { ApiError } from "@/lib/api/types";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import {
  ABOVE_VALUES,
  ACT_LINES,
  COUNTERPARTY_VALUES,
  FIXED_RULES,
  HEAVY_ACTS,
  HEAVY_MODES,
  emptyGrantFormState,
  readGrantForm,
  type FieldProblem,
  type GrantFormState,
  type ServedGrantForm,
} from "@/lib/legalBody/grantForm";

const G = LEGAL_BODY_COPY.agreement.grant;

const NOTICE = 'A made-up notice for this test, with "quotes" & <angle> brackets.';

/** The grant form door's answer, with names for the lines where `words` is given. */
function served(over: Record<string, unknown> = {}): ServedGrantForm {
  const read = readGrantForm({
    takesGrant: true,
    text: { id: "legal-body-charter", version: "2026-11-draft-6", status: "draft" },
    schema: "novi.legal-body-grant/1",
    amountMax: 1_000_000_000,
    heavyActModes: {
      employ: ["not_allowed", "guardian_signature"],
      borrow: ["not_allowed", "guardian_signature", "alone"],
      guarantee: ["not_allowed", "guardian_signature", "alone"],
      transferProperty: ["not_allowed", "guardian_signature"],
    },
    notice: NOTICE,
    ...over,
  });
  if (read.kind !== "form") throw new Error(`fixture unreadable: ${JSON.stringify(read)}`);
  return read.form;
}

const ACT_PATHS = ACT_LINES.map(({ key }) => `acts.${key}`);
const HEAVY_PATHS = HEAVY_ACTS.map((act) => `heavyActs.${act}`);
const LINE_PATHS = [...ACT_PATHS, ...HEAVY_PATHS];

/** Made-up names for every line, setting and counterparty. */
const WORDS = {
  lines: Object.fromEntries(LINE_PATHS.map((path, i) => [path, `Made-up line ${i + 1}`])),
  settings: {
    not_allowed: "Made-up setting none",
    guardian_signature: "Made-up setting signed",
    alone: "Made-up setting alone",
  },
  counterparties: { anyone: "Made-up party any", active_legal_body: "Made-up party body" },
};

function card(p: {
  form?: ServedGrantForm;
  state?: GrantFormState;
  problems?: FieldProblem[];
  disabled?: boolean;
}): string {
  return renderToString(
    createElement(GrantFormCard, {
      form: p.form ?? served(),
      state: p.state ?? emptyGrantFormState(),
      onChange: vi.fn(),
      problems: p.problems ?? [],
      disabled: p.disabled ?? false,
    }),
  );
}

/** The text a person reads: the markup's tags dropped and its escapes undone. */
const textOf = (html: string): string =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** Every tag of one name, with its attributes. */
const tags = (html: string, name: string): string[] =>
  [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map((m) => m[0]);
const attr = (tag: string, name: string): string | null =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/** Where a line's name stands: the text inside its legend, which may also hold the info mark.
 *  The form writes the first letter as a capital. */
const legendAt = (html: string, name: string): number => {
  const shown = name.length === 0 ? name : name.charAt(0).toUpperCase() + name.slice(1);
  return html.indexOf(`>${shown}<`);
};

/** A state with some lines allowed. */
function withAllowed(...keys: (typeof ACT_LINES)[number]["key"][]): GrantFormState {
  const state = emptyGrantFormState();
  for (const key of keys) state.acts[key] = { ...state.acts[key], allowed: true };
  return state;
}

describe("the first state: nothing is filled in", () => {
  const html = card({});
  const page = textOf(html);

  test("no box is ticked, no radio is chosen, no placeholder, no default value", () => {
    expect(html).not.toMatch(/\schecked/);
    expect(html).not.toMatch(/placeholder/i);
    expect(html).not.toMatch(/defaultValue|defaultvalue/i);
    expect(html).not.toMatch(/\s(min|max|step)="/);
  });

  test("every value is the empty one, or an option's or a radio's own", () => {
    const own = new Set<string>([...HEAVY_MODES, ...ABOVE_VALUES, ...COUNTERPARTY_VALUES, "none", "date"]);
    for (const input of tags(html, "input")) {
      const type = attr(input, "type");
      const value = attr(input, "value");
      if (type === "radio") expect(own.has(value ?? "")).toBe(true);
      else if (type === "checkbox") expect(value).toBeNull();
      else expect(value).toBe("");
    }
    for (const option of tags(html, "option")) expect(own.has(attr(option, "value") ?? "")).toBe(true);
  });

  test("the four selects of section 5.6 stand on not allowed, and nothing else is selected", () => {
    const selected = tags(html, "option").filter((o) => /\sselected/.test(o));
    expect(selected).toHaveLength(HEAVY_ACTS.length);
    for (const o of selected) expect(attr(o, "value")).toBe("not_allowed");
  });

  test("no amount field is drawn: no line is allowed", () => {
    expect(tags(html, "input").filter((i) => attr(i, "type") === "text")).toEqual([]);
    expect(html).not.toMatch(/inputmode/i);
    expect(page).not.toContain(G.perAct);
    expect(page).not.toContain(G.per30Days);
    expect(page).not.toContain(G.above);
  });

  test("the three fixed rules stand, in the server's words: one per spending line, one under receiving payment, one under the end", () => {
    expect(page.split(FIXED_RULES.receivePayment).length - 1).toBe(1);
    expect(page.split(FIXED_RULES.per30Days).length - 1).toBe(3);
    expect(page.split(FIXED_RULES.endsOn).length - 1).toBe(1);
  });

  test("each line is named by its path, in the schema's order", () => {
    const at = LINE_PATHS.map((path) => legendAt(html, path));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test("each line of acts has its Allowed box, unticked; receiving payment has it alone", () => {
    const boxes = tags(html, "input").filter((i) => attr(i, "type") === "checkbox");
    expect(boxes).toHaveLength(ACT_LINES.length);
    expect(page.split(G.allowed).length - 1).toBe(ACT_LINES.length);
  });

  test("the settings of section 5.6 as served, in the order served, named by their value without words", () => {
    const borrow = html.slice(legendAt(html, "heavyActs.borrow"), legendAt(html, "heavyActs.guarantee"));
    expect(tags(borrow, "option").map((o) => attr(o, "value"))).toEqual(["not_allowed", "guardian_signature", "alone"]);
    const employ = html.slice(legendAt(html, "heavyActs.employ"), legendAt(html, "heavyActs.borrow"));
    expect(tags(employ, "option").map((o) => attr(o, "value"))).toEqual(["not_allowed", "guardian_signature"]);
    expect(textOf(employ)).toContain("guardian_signature");
  });

  test("who the agent may deal with, and the end: two radios each, none chosen, the date empty", () => {
    expect(page).toContain(G.counterparties);
    expect(page).toContain(G.end);
    expect(page).toContain(G.untilRevoked);
    expect(page).toContain(G.untilDay);
    const radios = tags(html, "input").filter((i) => attr(i, "type") === "radio");
    expect(radios.map((r) => attr(r, "value"))).toEqual(["anyone", "active_legal_body", "none", "date"]);
    expect(page).toContain("Anyone");
    expect(page).toContain("active_legal_body");
    const date = tags(html, "input").filter((i) => attr(i, "type") === "date");
    expect(date).toHaveLength(1);
    expect(attr(date[0], "value")).toBe("");
  });

  test("one line under the form: the served greatest amount, its digits grouped in threes", () => {
    expect(page).toContain(fillCopy(G.amounts, { max: "1,000,000,000" }));
    expect(textOf(card({ form: served({ amountMax: 1_250 }) }))).toContain(fillCopy(G.amounts, { max: "1,250" }));
    expect(textOf(card({ form: served({ amountMax: 999 }) }))).toContain(fillCopy(G.amounts, { max: "999" }));
  });
});

describe("with the server's words for the lines", () => {
  const form = served({ words: WORDS });
  const html = card({ form });
  const page = textOf(html);

  test("each line is named by its served words, and no path is shown as a name", () => {
    for (const path of LINE_PATHS) {
      expect(legendAt(html, WORDS.lines[path])).toBeGreaterThan(-1);
      expect(page).not.toContain(path);
    }
  });

  test("the settings and the counterparties are named by their served words", () => {
    for (const name of Object.values(WORDS.settings)) expect(page).toContain(name);
    for (const name of Object.values(WORDS.counterparties)) expect(page).toContain(name);
    expect(page).not.toContain("guardian_signature");
    expect(page).not.toContain("active_legal_body");
  });
});

describe("a line allowed", () => {
  test("its amount fields are drawn, empty, as text typed in numbers, and its select on Choose", () => {
    const html = card({ state: withAllowed("buy") });
    const buy = html.slice(legendAt(html, "acts.buy"), legendAt(html, "acts.pay"));
    const amounts = tags(buy, "input").filter((i) => attr(i, "type") === "text");
    expect(amounts).toHaveLength(2);
    for (const input of amounts) {
      expect(attr(input, "value")).toBe("");
      expect(input).toMatch(/inputmode="numeric"/i);
      expect(input).not.toMatch(/placeholder|\s(min|max|step)="/i);
    }
    const page = textOf(buy);
    expect(page).toContain(G.perAct);
    expect(page).toContain(G.per30Days);
    expect(page).toContain(G.above);
    // Choose first, selected, then the two served settings.
    const options = tags(buy, "option");
    expect(options.map((o) => attr(o, "value"))).toEqual(["", ...ABOVE_VALUES]);
    expect(options[0]).toMatch(/\sselected/);
    expect(textOf(buy)).toContain(G.notChosen);
    // The rule stands where the thirty-day amount stands: under it, above the next field.
    expect(buy.indexOf(FIXED_RULES.per30Days)).toBeGreaterThan(buy.indexOf(G.per30Days));
    expect(buy.indexOf(FIXED_RULES.per30Days)).toBeLessThan(buy.indexOf(G.above));
    // Every other line stays closed.
    expect(tags(html, "input").filter((i) => attr(i, "type") === "text")).toHaveLength(2);
  });

  test("a line of acts with an amount per act alone, and receiving payment with its box alone", () => {
    const html = card({ state: withAllowed("provideServices", "receivePayment") });
    const services = html.slice(legendAt(html, "acts.provideServices"), legendAt(html, "acts.acceptEngagement"));
    expect(tags(services, "input").filter((i) => attr(i, "type") === "text")).toHaveLength(1);
    expect(textOf(services)).not.toContain(G.per30Days);
    const receive = html.slice(legendAt(html, "acts.receivePayment"), legendAt(html, "acts.buy"));
    expect(tags(receive, "input").filter((i) => attr(i, "type") === "text")).toHaveLength(0);
    expect(textOf(receive)).toContain(FIXED_RULES.receivePayment);
  });

  test("an act of section 5.6 shows its amount per act only on alone", () => {
    const alone = emptyGrantFormState();
    alone.heavyActs.borrow = { mode: "alone", perAct: "" };
    const html = card({ state: alone });
    const borrow = html.slice(legendAt(html, "heavyActs.borrow"), legendAt(html, "heavyActs.guarantee"));
    expect(textOf(borrow)).toContain(G.perAct);
    expect(tags(borrow, "input").filter((i) => attr(i, "type") === "text")).toHaveLength(1);
    const signed = emptyGrantFormState();
    signed.heavyActs.borrow = { mode: "guardian_signature", perAct: "12" };
    expect(textOf(card({ state: signed }))).not.toContain(G.perAct);
  });

  test("what was typed stays as typed, and an end chosen shows its date as typed", () => {
    const state = withAllowed("buy");
    state.acts.buy = { allowed: true, perAct: "5OO", per30Days: "", above: "guardian_signature" };
    state.ends = "date";
    state.endsOn = "2027-01-31";
    const html = card({ state });
    expect(html).toContain('value="5OO"');
    expect(tags(html, "input").find((i) => attr(i, "type") === "date")).toMatch(/value="2027-01-31"/);
    const buy = html.slice(legendAt(html, "acts.buy"), legendAt(html, "acts.pay"));
    expect(tags(buy, "option").find((o) => /\sselected/.test(o))).toMatch(/value="guardian_signature"/);
  });

  test("disabled: every field is", () => {
    const html = card({ state: withAllowed("buy"), disabled: true });
    for (const tag of [...tags(html, "input"), ...tags(html, "select")]) expect(tag).toMatch(/\sdisabled=""/);
  });
});

describe("every problem the server named is shown, in one of three places", () => {
  const OPEN = "a made-up problem at an open field";
  const CLOSED = "a made-up problem at a closed field";
  const OWN = "a made-up problem at the line path itself";
  const HEAVY_CLOSED = "a made-up problem at a closed amount of section 5.6";
  const ELSEWHERE = "a made-up problem at the acts";
  const NOT_DRAWN = "a made-up problem at a field no line draws";
  const COUNTER = "a made-up problem at the counterparties";
  const END = "a made-up problem at the end";
  const BOX = "a made-up problem at a box";
  const problems: FieldProblem[] = [
    { field: "acts.buy.per30Days", problem: OPEN },
    { field: "acts.pay.perAct", problem: CLOSED },
    { field: "acts.issueInvoice", problem: OWN },
    { field: "heavyActs.borrow.perAct", problem: HEAVY_CLOSED },
    { field: "acts", problem: ELSEWHERE },
    { field: "acts.receivePayment.perAct", problem: NOT_DRAWN },
    { field: "counterparties", problem: COUNTER },
    { field: "endsOn", problem: END },
    { field: "acts.receivePayment.allowed", problem: BOX },
  ];
  // Buying is allowed, paying is not; borrowing is not allowed.
  const html = card({ state: withAllowed("buy"), problems });
  const firstLine = legendAt(html, "acts.provideServices");

  test("each problem stands exactly once", () => {
    for (const { problem } of problems) expect(html.split(problem).length - 1).toBe(1);
  });

  test("under an open field: the problem, under that field", () => {
    const at = html.indexOf(OPEN);
    const buy = legendAt(html, "acts.buy");
    const per30 = html.indexOf(G.per30Days, buy);
    expect(at).toBeGreaterThan(per30);
    expect(at).toBeLessThan(html.indexOf(G.above, buy));
  });

  test("under a line's name: a field the card has closed, with its field as served", () => {
    const pay = legendAt(html, "acts.pay");
    const at = html.indexOf(CLOSED);
    expect(at).toBeGreaterThan(pay);
    expect(at).toBeLessThan(html.indexOf(G.allowed, pay));
    expect(html.slice(pay, at)).toContain("acts.pay.perAct");
    const borrow = legendAt(html, "heavyActs.borrow");
    const heavy = html.indexOf(HEAVY_CLOSED);
    expect(heavy).toBeGreaterThan(borrow);
    expect(heavy).toBeLessThan(html.indexOf("<select", borrow));
  });

  test("under a line's name: the line's own path", () => {
    const line = legendAt(html, "acts.issueInvoice");
    const at = html.indexOf(OWN);
    expect(at).toBeGreaterThan(line);
    expect(at).toBeLessThan(html.indexOf(G.allowed, line));
  });

  test("in the list above the form: a field no line draws, the field as served, then the problem", () => {
    for (const [field, problem] of [
      ["acts", ELSEWHERE],
      ["acts.receivePayment.perAct", NOT_DRAWN],
    ]) {
      const at = html.indexOf(problem);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(firstLine);
      expect(textOf(html.slice(0, at))).toContain(field);
    }
  });

  test("under the counterparties, the end, and receiving payment's box", () => {
    expect(html.indexOf(COUNTER)).toBeGreaterThan(html.indexOf(G.counterparties));
    expect(html.indexOf(COUNTER)).toBeLessThan(html.indexOf(G.end));
    expect(html.indexOf(END)).toBeGreaterThan(html.indexOf(G.untilDay));
    const receive = legendAt(html, "acts.receivePayment");
    expect(html.indexOf(BOX)).toBeGreaterThan(html.indexOf(G.allowed, receive));
    expect(html.indexOf(BOX)).toBeLessThan(legendAt(html, "acts.buy"));
  });

  test("with no problem, no list above the form", () => {
    const plain = card({});
    expect(plain.indexOf("<ul")).toBe(-1);
  });
});

describe("the panel's rules for what stands on screen", () => {
  const GRANT = {
    number: 1,
    version: 1,
    digest: `0x${"ab".repeat(32)}`,
    wording: "2026-11-draft-6",
    choices: {},
    scheduleA: "A made-up Schedule A.",
  };

  test("previewOnScreen: the grant only for the choices now on the form, and only one that reads", () => {
    expect(previewOnScreen(null, "k")).toBeNull();
    expect(previewOnScreen({ key: "other", answer: { grant: GRANT } }, "k")).toBeNull();
    expect(previewOnScreen({ key: "k", answer: { grant: GRANT } }, "k")).toEqual(GRANT);
    expect(previewOnScreen({ key: "k", answer: { grant: null } }, "k")).toBeNull();
    expect(previewOnScreen({ key: "k", answer: { grant: { ...GRANT, scheduleA: 7 } } }, "k")).toBeNull();
  });

  test("heldProblemsFor: the order's problems only while the form holds the choices placed", () => {
    const rows = [{ field: "acts", problem: "a made-up problem" }];
    expect(heldProblemsFor({ key: "k", problems: rows }, "k")).toEqual(rows);
    expect(heldProblemsFor({ key: "other", problems: rows }, "k")).toEqual([]);
    expect(heldProblemsFor(null, "k")).toEqual([]);
  });

  test("previewRefusalOf: the server's sentence, with the fields of grant_not_valid; no answer says so", () => {
    const details = [{ field: "acts.buy.perAct", problem: "a made-up problem" }];
    expect(
      previewRefusalOf(
        new ApiError(400, {
          code: "grant_not_valid",
          message: "Made-up sentence.",
          // The server's rows for a grant: not one of the client's typed shapes of `details`.
          details: details as unknown as ApiError["details"],
        }),
      ),
    ).toEqual({ sentence: "Made-up sentence.", problems: details });
    expect(previewRefusalOf(new ApiError(429, { code: "rate_limited", message: "Made-up wait." }))).toEqual({
      sentence: "Made-up wait.",
      problems: [],
    });
    // No answer of the API's, by the order's own test: the step's sentence, and no problem made up.
    for (const e of [new TypeError("Failed to fetch"), "lost"])
      expect(previewRefusalOf(e)).toEqual({ sentence: G.previewNoAnswer, problems: [] });
  });
});

describe("the panel, first rendered", () => {
  const panel = (form: ServedGrantForm) =>
    renderToString(
      createElement(GrantOrderPanel, {
        form,
        companyId: "co_test",
        busy: false,
        problems: null,
        onPlace: vi.fn(),
        routeSignIn: vi.fn(() => false),
      }),
    );
  const buttons = (html: string) =>
    [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({
      attrs: m[1],
      label: m[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(),
    }));

  test("the served notice as served, above the form; the preview offered; no Schedule A; the order not yet", () => {
    calls.requests = 0;
    const html = panel(served());
    expect(html).toContain(
      `>${NOTICE.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}<`,
    );
    expect(html.indexOf("&lt;angle&gt;")).toBeLessThan(legendAt(html, "acts.provideServices"));
    expect(textOf(html)).not.toContain(G.scheduleAHeading);
    const shown = buttons(html).filter((b) => b.label === G.preview || b.label === G.place);
    expect(shown.map((b) => b.label)).toEqual([G.preview]);
    expect(shown[0].attrs).not.toMatch(/\sdisabled=""/);
    expect(calls.requests).toBe(0);
  });

  test("no notice served: none shown", () => {
    const html = panel(served({ notice: null }));
    expect(html).not.toContain("angle");
    expect(buttons(html).map((b) => b.label).filter((label) => label === G.preview || label === G.place)).toEqual([
      G.preview,
    ]);
  });

  test("simplified: the preset is on screen, one cap is asked, and the full form is offered", () => {
    const html = renderToString(
      createElement(SimplifiedGrantPanel, {
        form: served(),
        companyId: "co_test",
        busy: false,
        problems: null,
        onPlace: vi.fn(),
        routeSignIn: vi.fn(() => false),
        onSwitchToPro: vi.fn(),
      }),
    );
    const page = textOf(html);
    for (const line of LEGAL_BODY_COPY.formMode.grantLines) expect(page).toContain(line);
    expect(page).toContain(LEGAL_BODY_COPY.formMode.grantCap);
    expect(page).toContain(LEGAL_BODY_COPY.formMode.switchToPro);
    expect(html).toContain('id="simplified-grant-cap"');
    expect(page).not.toContain(G.allowed);
  });
});
