/**
 * The grant form's rules: the served form read, the names of its lines, the state a form opens
 * in, the grant the state sends, a grant as a door shows it, and the fields of a refusal.
 *
 * The amounts in these tests are made up: they are not proposals. So are the names of the lines.
 */
import { describe, expect, test } from "vitest";
import type { OrderGrantView } from "@/lib/api/types";
import {
  ABOVE_VALUES,
  ACT_LINES,
  COUNTERPARTY_VALUES,
  DRAWN_FIELDS,
  FIXED_RULES,
  GRANT_SCHEMA,
  HEAVY_ACTS,
  HEAVY_MODES,
  counterpartyName,
  emptyGrantFormState,
  fieldProblems,
  grantFromState,
  grantKey,
  grantOnRecord,
  grantOnRecordShown,
  lineName,
  orderCanBePlaced,
  problemsAt,
  problemsElsewhere,
  readGrantForm,
  readServedGrant,
  settingName,
  type GrantFormState,
  type ServedGrantForm,
} from "@/lib/legalBody/grantForm";

const NOTICE =
  "Notice: this document is a fixed form. It is not a substitute for the advice of an attorney. Novi Corpus is not a law firm and does not give legal advice (section 12).";

/** The grant form door's answer on a deployment whose agreement takes a grant. */
const servedForm = () => ({
  takesGrant: true,
  text: { id: "legal-body-operating-agreement", version: "2026-11-draft-5", status: "draft" },
  schema: "novi.legal-body-grant/1",
  amountMax: 1_000_000_000,
  heavyActModes: {
    employ: ["not_allowed", "guardian_signature"],
    borrow: ["not_allowed", "guardian_signature", "alone"],
    guarantee: ["not_allowed", "guardian_signature", "alone"],
    transferProperty: ["not_allowed", "guardian_signature"],
  },
  notice: NOTICE,
});

describe("the schema the form draws", () => {
  test("its name, its lines in their order, and its values", () => {
    expect(GRANT_SCHEMA).toBe("novi.legal-body-grant/1");
    expect(ACT_LINES).toEqual([
      { key: "provideServices", kind: "act" },
      { key: "acceptEngagement", kind: "act" },
      { key: "issueInvoice", kind: "act" },
      { key: "receivePayment", kind: "flag" },
      { key: "buy", kind: "spend" },
      { key: "pay", kind: "spend" },
      { key: "engageContractor", kind: "spend" },
    ]);
    expect(HEAVY_ACTS).toEqual(["employ", "borrow", "guarantee", "transferProperty"]);
    expect(ABOVE_VALUES).toEqual(["guardian_signature", "not_allowed"]);
    expect(HEAVY_MODES).toEqual(["not_allowed", "guardian_signature", "alone"]);
    expect(COUNTERPARTY_VALUES).toEqual(["anyone", "active_legal_body"]);
  });

  test("the three fixed rules, in the words the server answers", () => {
    expect(FIXED_RULES).toEqual({
      receivePayment: "must be true when invoices are allowed",
      per30Days: "must be at least the amount per act",
      endsOn: "must be after today (UTC)",
    });
  });
});

describe("the served form, read", () => {
  test("a deployment whose agreement takes no grant", () => {
    expect(readGrantForm({ takesGrant: false })).toEqual({ kind: "none" });
  });

  test("the form, as served: the amount, the settings offered in their order, the notice", () => {
    expect(readGrantForm(servedForm())).toEqual({
      kind: "form",
      form: {
        text: { id: "legal-body-operating-agreement", version: "2026-11-draft-5", status: "draft" },
        schema: "novi.legal-body-grant/1",
        amountMax: 1_000_000_000,
        heavyActModes: servedForm().heavyActModes,
        notice: NOTICE,
        words: null,
      },
    });
  });

  test("a form with no notice", () => {
    const read = readGrantForm({ ...servedForm(), notice: null });
    expect(read.kind === "form" && read.form.notice).toBe(null);
  });

  test("the settings offered are the served ones, not the schema's three", () => {
    const read = readGrantForm({
      ...servedForm(),
      heavyActModes: { ...servedForm().heavyActModes, borrow: ["guardian_signature", "not_allowed"] },
    });
    expect(read.kind === "form" && read.form.heavyActModes.borrow).toEqual([
      "guardian_signature",
      "not_allowed",
    ]);
  });

  test.each([
    ["not_an_object", null],
    ["not_an_object", "text"],
    ["not_an_object", [servedForm()]],
    ["takes_grant", {}],
    ["takes_grant", { ...servedForm(), takesGrant: "true" }],
    ["schema", { ...servedForm(), schema: "novi.legal-body-grant/2" }],
    ["schema", { ...servedForm(), schema: undefined }],
    ["text", { ...servedForm(), text: null }],
    ["text", { ...servedForm(), text: { id: "a", version: 5, status: "draft" } }],
    ["amount_max", { ...servedForm(), amountMax: "1000" }],
    ["amount_max", { ...servedForm(), amountMax: 0 }],
    ["amount_max", { ...servedForm(), amountMax: 1.5 }],
    ["heavy_act_modes", { ...servedForm(), heavyActModes: null }],
    ["heavy_act_modes", { ...servedForm(), heavyActModes: { ...servedForm().heavyActModes, employ: [] } }],
    ["heavy_act_modes", { ...servedForm(), heavyActModes: { ...servedForm().heavyActModes, employ: ["sometimes"] } }],
    ["heavy_act_modes", { ...servedForm(), heavyActModes: { employ: ["not_allowed"] } }],
    ["heavy_act_modes", { ...servedForm(), heavyActModes: { ...servedForm().heavyActModes, employ: ["guardian_signature", "alone"] } }],
    ["notice", { ...servedForm(), notice: undefined }],
    ["notice", { ...servedForm(), notice: 3 }],
  ])("an answer the form cannot draw: %s", (problem, answer) => {
    expect(readGrantForm(answer)).toEqual({ kind: "unreadable", problem });
  });
});

/** The eleven lines of the form, by path, in the form's order. */
const LINE_PATHS = [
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
];

/** Names of the lines, settings and counterparties, as a server could serve them. Made up for
 *  these tests: they are not the agreement's words. */
const servedWords = () => ({
  lines: Object.fromEntries(LINE_PATHS.map((path) => [path, `Made-up name of ${path}`])),
  settings: {
    not_allowed: "Made-up name of not_allowed",
    guardian_signature: "Made-up name of guardian_signature",
    alone: "Made-up name of alone",
  },
  counterparties: {
    anyone: "Made-up name of anyone",
    active_legal_body: "Made-up name of active_legal_body",
  },
});

/** The served form, read; with `words` served when given. */
function formOf(words?: unknown): ServedGrantForm {
  const read = readGrantForm(words === undefined ? servedForm() : { ...servedForm(), words });
  if (read.kind !== "form") throw new Error(`the fixture does not read: ${JSON.stringify(read)}`);
  return read.form;
}

describe("the names of the lines, where the server serves them", () => {
  test("no words served, or words null: the form reads with words null", () => {
    expect(formOf().words).toBe(null);
    expect(formOf(null).words).toBe(null);
  });

  test("words served: each line by its path, each setting, each counterparty, as served", () => {
    expect(formOf(servedWords()).words).toEqual(servedWords());
  });

  test("other keys of the answer, and of its words, are ignored", () => {
    const read = readGrantForm({ ...servedForm(), words: null, later: { a: 1 } });
    expect(read.kind).toBe("form");
    const words = servedWords();
    const extra = {
      ...words,
      more: "x",
      lines: { ...words.lines, "acts.later": "Made-up name of acts.later" },
      settings: { ...words.settings, sometimes: "Made-up name of sometimes" },
    };
    expect(formOf(extra).words).toEqual(servedWords());
  });

  const without = (part: "lines" | "settings" | "counterparties", key: string) => {
    const words = servedWords();
    const names: Record<string, string> = { ...words[part] };
    delete names[key];
    return { ...words, [part]: names };
  };
  const withName = (part: "lines" | "settings" | "counterparties", key: string, name: unknown) => {
    const words = servedWords();
    return { ...words, [part]: { ...words[part], [key]: name } };
  };

  test.each([
    ["text", "words"],
    ["a list", [servedWords()]],
    ["false", false],
    ["no lines", { ...servedWords(), lines: undefined }],
    ["lines null", { ...servedWords(), lines: null }],
    ["no settings", { ...servedWords(), settings: undefined }],
    ["no counterparties", { ...servedWords(), counterparties: undefined }],
    ["a line of acts missing", without("lines", "acts.receivePayment")],
    ["a line of heavyActs missing", without("lines", "heavyActs.transferProperty")],
    ["a setting missing", without("settings", "alone")],
    ["a counterparty missing", without("counterparties", "active_legal_body")],
    ["a line named by the empty text", withName("lines", "acts.buy", "")],
    ["a line named by white space alone", withName("lines", "acts.buy", " \n ")],
    ["a line named by spaces", withName("lines", "acts.pay", "   ")],
    [
      "a line named by zero-width characters",
      withName("lines", "heavyActs.borrow", "\u200B\u200C\u200D\u2060\uFEFF"),
    ],
    ["a line named by a number", withName("lines", "acts.buy", 7)],
    ["a setting named by null", withName("settings", "guardian_signature", null)],
    ["a counterparty named by the empty text", withName("counterparties", "anyone", "")],
  ])("words that do not name everything: %s", (_case, words) => {
    expect(readGrantForm({ ...servedForm(), words })).toEqual({ kind: "unreadable", problem: "words" });
  });

  test("a name with a visible character beside zero-width ones is read as served", () => {
    const name = "\u200BMade-up name of heavyActs.borrow\u2060";
    expect(lineName(formOf(withName("lines", "heavyActs.borrow", name)), "heavyActs.borrow")).toBe(
      name,
    );
  });

  test("a line's name: its path where no words are served", () => {
    const form = formOf();
    for (const path of LINE_PATHS) expect(lineName(form, path)).toBe(path);
  });

  test("a line's name: the served words where they are", () => {
    const form = formOf(servedWords());
    for (const path of LINE_PATHS) expect(lineName(form, path)).toBe(`Made-up name of ${path}`);
    expect(lineName(form, "acts.later")).toBe("acts.later");
    expect(lineName(form, "toString")).toBe("toString");
  });

  test("a setting's and a counterparty's name: the value where none are served, else the served words", () => {
    const bare = formOf();
    const named = formOf(servedWords());
    for (const mode of HEAVY_MODES) {
      expect(settingName(bare, mode)).toBe(mode);
      expect(settingName(named, mode)).toBe(`Made-up name of ${mode}`);
    }
    for (const value of COUNTERPARTY_VALUES) {
      expect(counterpartyName(bare, value)).toBe(value);
      expect(counterpartyName(named, value)).toBe(`Made-up name of ${value}`);
    }
  });
});

describe("the state a form opens in", () => {
  const state = emptyGrantFormState();

  test("every act not allowed, every amount empty, nothing chosen", () => {
    for (const { key } of ACT_LINES)
      expect(state.acts[key]).toEqual({ allowed: false, perAct: "", per30Days: "", above: "" });
    for (const act of HEAVY_ACTS) expect(state.heavyActs[act]).toEqual({ mode: "not_allowed", perAct: "" });
    expect(state.counterparties).toBe("");
    expect(state.ends).toBe("");
    expect(state.endsOn).toBe("");
  });

  test("it holds no value of the website's: each leaf is false, empty, or not_allowed", () => {
    const leaves: unknown[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "object" && v !== null) Object.values(v).forEach(walk);
      else leaves.push(v);
    };
    walk(state);
    expect(leaves).toHaveLength(7 * 4 + 4 * 2 + 3);
    expect(leaves.filter((v) => v !== false && v !== "" && v !== "not_allowed")).toEqual([]);
  });

  test("each call makes a state of its own", () => {
    const other = emptyGrantFormState();
    other.acts.buy.allowed = true;
    expect(emptyGrantFormState().acts.buy.allowed).toBe(false);
  });

  test("what it sends: every line, not allowed, and no counterparty and no end", () => {
    expect(grantFromState(state)).toEqual({
      acts: {
        provideServices: { allowed: false },
        acceptEngagement: { allowed: false },
        issueInvoice: { allowed: false },
        receivePayment: { allowed: false },
        buy: { allowed: false },
        pay: { allowed: false },
        engageContractor: { allowed: false },
      },
      heavyActs: {
        employ: { mode: "not_allowed" },
        borrow: { mode: "not_allowed" },
        guarantee: { mode: "not_allowed" },
        transferProperty: { mode: "not_allowed" },
      },
    });
    const sent = grantFromState(state);
    expect(Object.hasOwn(sent, "counterparties")).toBe(false);
    expect(Object.hasOwn(sent, "endsOn")).toBe(false);
  });
});

/** A state with every line set, with made-up amounts. */
function filled(): GrantFormState {
  const s = emptyGrantFormState();
  s.acts.provideServices = { allowed: true, perAct: "731", per30Days: "", above: "guardian_signature" };
  s.acts.acceptEngagement = { allowed: true, perAct: "1250000", per30Days: "", above: "not_allowed" };
  s.acts.issueInvoice = { allowed: true, perAct: "17", per30Days: "", above: "not_allowed" };
  s.acts.receivePayment = { allowed: true, perAct: "", per30Days: "", above: "" };
  s.acts.buy = { allowed: true, perAct: "43", per30Days: "977", above: "guardian_signature" };
  s.acts.pay = { allowed: true, perAct: "59", per30Days: "59", above: "not_allowed" };
  s.acts.engageContractor = { allowed: false, perAct: "", per30Days: "", above: "" };
  s.heavyActs.employ = { mode: "guardian_signature", perAct: "" };
  s.heavyActs.borrow = { mode: "alone", perAct: "389" };
  s.counterparties = "active_legal_body";
  s.ends = "date";
  s.endsOn = "2031-03-09";
  return s;
}

describe("the grant a state sends", () => {
  test("every line set", () => {
    expect(grantFromState(filled())).toEqual({
      acts: {
        provideServices: { allowed: true, perAct: 731, above: "guardian_signature" },
        acceptEngagement: { allowed: true, perAct: 1_250_000, above: "not_allowed" },
        issueInvoice: { allowed: true, perAct: 17, above: "not_allowed" },
        receivePayment: { allowed: true },
        buy: { allowed: true, perAct: 43, per30Days: 977, above: "guardian_signature" },
        pay: { allowed: true, perAct: 59, per30Days: 59, above: "not_allowed" },
        engageContractor: { allowed: false },
      },
      heavyActs: {
        employ: { mode: "guardian_signature" },
        borrow: { mode: "alone", perAct: 389 },
        guarantee: { mode: "not_allowed" },
        transferProperty: { mode: "not_allowed" },
      },
      counterparties: "active_legal_body",
      endsOn: "2031-03-09",
    });
  });

  test("no end chosen is no key; no end is null; a date is the text typed", () => {
    const s = filled();
    s.ends = "";
    expect(Object.hasOwn(grantFromState(s), "endsOn")).toBe(false);
    s.ends = "none";
    expect(grantFromState(s).endsOn).toBe(null);
    s.ends = "date";
    s.endsOn = "  9 March 2031 ";
    expect(grantFromState(s).endsOn).toBe("  9 March 2031 ");
    s.endsOn = "";
    expect(grantFromState(s).endsOn).toBe("");
  });

  test("a date typed while another end is chosen is not sent", () => {
    const s = filled();
    s.ends = "none";
    s.endsOn = "2031-03-09";
    expect(grantFromState(s).endsOn).toBe(null);
  });

  test("an act allowed with nothing typed and nothing chosen sends `allowed` alone", () => {
    const s = emptyGrantFormState();
    s.acts.buy.allowed = true;
    s.acts.provideServices.allowed = true;
    const acts = grantFromState(s).acts as Record<string, unknown>;
    expect(acts.buy).toEqual({ allowed: true });
    expect(acts.provideServices).toEqual({ allowed: true });
  });

  test("what was typed on a line that is then not allowed is not sent", () => {
    const s = filled();
    s.acts.buy.allowed = false;
    s.heavyActs.borrow.mode = "guardian_signature";
    const sent = grantFromState(s);
    expect((sent.acts as Record<string, unknown>).buy).toEqual({ allowed: false });
    expect((sent.heavyActs as Record<string, unknown>).borrow).toEqual({ mode: "guardian_signature" });
  });

  test("a line with one amount never sends an amount per thirty days", () => {
    const s = emptyGrantFormState();
    s.acts.provideServices = { allowed: true, perAct: "731", per30Days: "977", above: "not_allowed" };
    expect((grantFromState(s).acts as Record<string, unknown>).provideServices).toEqual({
      allowed: true,
      perAct: 731,
      above: "not_allowed",
    });
  });

  test.each([
    ["731", 731],
    [" 731 ", " 731 "],
    ["0", 0],
    ["1000000001", 1_000_000_001],
    ["0731", "0731"],
    ["7.5", "7.5"],
    ["7e2", "7e2"],
    ["-7", "-7"],
    ["+7", "+7"],
    ["7 31", "7 31"],
    ["seven", "seven"],
    ["9007199254740993", "9007199254740993"],
  ])("an amount typed %j is sent as %j: never cleaned, the server refuses what it refuses", (typed, sent) => {
    const s = emptyGrantFormState();
    s.acts.buy = { allowed: true, perAct: typed, per30Days: "", above: "" };
    expect((grantFromState(s).acts as Record<string, { perAct?: unknown }>).buy.perAct).toBe(sent);
  });

  test("the state is not changed by reading it", () => {
    const s = filled();
    const before = JSON.stringify(s);
    grantFromState(s);
    expect(JSON.stringify(s)).toBe(before);
  });

  test("one spelling per grant: equal choices have equal keys, other choices another", () => {
    expect(grantKey(grantFromState(filled()))).toBe(grantKey(grantFromState(filled())));
    const other = filled();
    other.acts.buy.perAct = "44";
    expect(grantKey(grantFromState(other))).not.toBe(grantKey(grantFromState(filled())));
  });
});

describe("a grant as a door shows it", () => {
  const grant = {
    number: 1,
    version: 1,
    digest: `0x${"ab".repeat(32)}`,
    wording: "2026-11-draft-4",
    choices: { counterparties: "anyone" },
    scheduleA: "Grant number 1, version 1.\nLine two.",
  };

  test("the preview's grant and an order's grant, as served", () => {
    expect(readServedGrant({ grant })).toEqual(grant);
  });

  test("an order with no grant", () => {
    expect(readServedGrant({ grant: null })).toBe(null);
  });

  test("a digest that is not 0x and 64 lower-case hex digits is not one", () => {
    for (const digest of [
      `0x${"AB".repeat(32)}`,
      `0X${"ab".repeat(32)}`,
      "ab".repeat(32),
      `0x${"ab".repeat(31)}`,
      `0x${"ab".repeat(33)}`,
      `0x${"ag".repeat(32)}`,
      ` 0x${"ab".repeat(32)}`,
      42,
    ])
      expect(readServedGrant({ grant: { ...grant, digest } }), String(digest)).toBe("unreadable");
  });

  test.each([[null], [{}], ["text"], [{ grant: "x" }], [{ grant: { ...grant, scheduleA: 3 } }], [{ grant: { ...grant, number: "1" } }]])(
    "an answer that is not one (%j)",
    (answer) => {
      expect(readServedGrant(answer)).toBe("unreadable");
    },
  );
});

describe("the grant on record, for the done page", () => {
  /** A made-up Schedule A, in the shape the server writes one. */
  const SCHEDULE_A = "Grant 3, version 2.\n\nActs of section 5.2:\n\n- (a) a made-up act: not allowed.";
  /** A made-up digest, as the server writes one. */
  const DIGEST = `0x${"cd".repeat(32)}` as const;
  /** An order's grant door's answer: the grant as a door shows it, in force. */
  const onRecord = (over: Partial<OrderGrantView> = {}): OrderGrantView => ({
    grant: {
      number: 3,
      version: 2,
      digest: DIGEST,
      wording: "wording-for-tests",
      choices: {
        acts: { buy: { allowed: false }, pay: { allowed: false }, engageContractor: { allowed: false } },
        endsOn: null,
      },
      scheduleA: SCHEDULE_A,
    },
    revokedAt: null,
    ended: false,
    ...over,
  });

  test("no answer yet, and an order whose agreement takes no grant: none", () => {
    expect(grantOnRecord(undefined)).toEqual({ kind: "none" });
    expect(grantOnRecord(onRecord({ grant: null }))).toEqual({ kind: "none" });
    // Today's order answers no grant whatever else it says.
    expect(grantOnRecord(onRecord({ grant: null, revokedAt: 1_796_000_000, ended: true }))).toEqual({
      kind: "none",
    });
  });

  test("a grant in force: its number, version and digest, and its Schedule A as served, character for character", () => {
    expect(grantOnRecord(onRecord())).toEqual({
      kind: "grant",
      number: 3,
      version: 2,
      digest: DIGEST,
      scheduleA: SCHEDULE_A,
      state: "in_force",
      revokedAt: null,
    });
  });

  test("revoked, with the server's time in seconds, whatever ended says", () => {
    for (const ended of [false, true])
      expect(grantOnRecord(onRecord({ revokedAt: 1_796_472_180, ended }))).toEqual({
        kind: "grant",
        number: 3,
        version: 2,
        digest: DIGEST,
        scheduleA: SCHEDULE_A,
        state: "revoked",
        revokedAt: 1_796_472_180,
      });
  });

  test("ended, once the server says its last day has passed", () => {
    expect(grantOnRecord(onRecord({ ended: true }))).toEqual({
      kind: "grant",
      number: 3,
      version: 2,
      digest: DIGEST,
      scheduleA: SCHEDULE_A,
      state: "ended",
      revokedAt: null,
    });
  });

  test("a grant that does not read is none: nothing is shown that was not read as text", () => {
    const broken = (v: unknown) => v as OrderGrantView;
    const g = onRecord().grant as Record<string, unknown>;
    for (const grant of [
      { ...g, scheduleA: 7 },
      { ...g, scheduleA: undefined },
      { ...g, digest: "0x12" },
      { ...g, number: "3" },
      "Grant 3, version 2.",
      [],
    ])
      expect(grantOnRecord(broken({ grant, revokedAt: null, ended: false })), JSON.stringify(grant)).toEqual({
        kind: "none",
      });
    for (const v of [null, "text", 7, [], {}, { revokedAt: null, ended: false }])
      expect(grantOnRecord(broken(v)), JSON.stringify(v)).toEqual({ kind: "none" });
  });

  test("shown on the done page only with no notice beside the body, the pot's own rule", () => {
    expect(grantOnRecordShown(undefined)).toBe(true);
    // Every notice that reaches the done page: the order or its company no longer stands.
    for (const notice of [
      { kind: "order_revoked" },
      { kind: "company_revoked" },
      { kind: "winding_down" },
      { kind: "dissolved" },
      { kind: "broken_reason_unknown" },
    ] as const)
      expect(grantOnRecordShown(notice), notice.kind).toBe(false);
  });

  test("a revocation or an end that does not read is none, never a grant shown in force", () => {
    const broken = (over: Record<string, unknown>) => ({ ...onRecord(), ...over }) as unknown as OrderGrantView;
    for (const over of [
      { revokedAt: "1796472180" },
      { revokedAt: undefined },
      { revokedAt: true },
      { ended: "true" },
      { ended: null },
      { ended: undefined },
    ])
      expect(grantOnRecord(broken(over)), JSON.stringify(over)).toEqual({ kind: "none" });
  });
});

describe("when the order can be placed", () => {
  const form = readGrantForm(servedForm());
  const choices = grantKey(grantFromState(filled()));
  const readable = {
    grant: {
      number: 1,
      version: 1,
      digest: `0x${"ab".repeat(32)}`,
      wording: "2026-11-draft-4",
      choices: {},
      scheduleA: "Grant number 1, version 1.",
    },
  };
  const open = (over: Partial<Parameters<typeof orderCanBePlaced>[0]> = {}) =>
    orderCanBePlaced({
      companyId: "co_1",
      read: form,
      key: choices,
      previewed: { key: choices, answer: readable },
      ...over,
    });

  test("a readable preview of the choices now on the form opens it", () => {
    expect(open()).toBe(true);
  });

  test("no company chosen", () => {
    expect(open({ companyId: null })).toBe(false);
  });

  test("the form not read, or not one the form can draw", () => {
    expect(open({ read: null })).toBe(false);
    expect(open({ read: { kind: "unreadable", problem: "schema" } })).toBe(false);
  });

  test("no preview", () => {
    expect(open({ previewed: null })).toBe(false);
  });

  test("a preview of other choices", () => {
    const other = grantKey(grantFromState(emptyGrantFormState()));
    expect(open({ previewed: { key: other, answer: readable } })).toBe(false);
  });

  test("a preview that came back with no grant", () => {
    expect(open({ previewed: { key: choices, answer: { grant: null } } })).toBe(false);
  });

  test("a preview whose answer is not a grant the form can read", () => {
    expect(open({ previewed: { key: choices, answer: { grant: { number: 1 } } } })).toBe(false);
    expect(open({ previewed: { key: choices, answer: "text" } })).toBe(false);
  });

  test("a deployment whose agreement takes no grant: open with no preview", () => {
    expect(open({ read: { kind: "none" }, previewed: null })).toBe(true);
    expect(open({ read: { kind: "none" }, previewed: null, companyId: null })).toBe(false);
  });
});

describe("the rows of a refusal's details", () => {
  test("rows of field and problem, in their order", () => {
    const details = [
      { field: "acts.buy.per30Days", problem: "must be at least the amount per act" },
      { field: "endsOn", problem: "must be after today (UTC)" },
      { field: "acts.buy.per30Days", problem: "a second problem" },
    ];
    expect(fieldProblems(details)).toEqual(details);
    expect(problemsAt(fieldProblems(details), "acts.buy.per30Days")).toEqual([
      "must be at least the amount per act",
      "a second problem",
    ]);
    expect(problemsAt(fieldProblems(details), "acts.buy")).toEqual([]);
  });

  test("anything that is not such a row is left out, and nothing throws", () => {
    expect(fieldProblems(undefined)).toEqual([]);
    expect(fieldProblems(null)).toEqual([]);
    expect(fieldProblems({ reason: "x" })).toEqual([]);
    expect(fieldProblems("text")).toEqual([]);
    expect(
      fieldProblems([null, 3, "x", { field: 1, problem: "p" }, { path: "a", message: "b" }, { field: "f", problem: "p" }]),
    ).toEqual([{ field: "f", problem: "p" }]);
  });
});

describe("the fields a line of the form shows a problem beside", () => {
  test("by the line's kind, in the form's order", () => {
    expect(DRAWN_FIELDS).toEqual([
      "acts.provideServices",
      "acts.provideServices.allowed",
      "acts.provideServices.perAct",
      "acts.provideServices.above",
      "acts.acceptEngagement",
      "acts.acceptEngagement.allowed",
      "acts.acceptEngagement.perAct",
      "acts.acceptEngagement.above",
      "acts.issueInvoice",
      "acts.issueInvoice.allowed",
      "acts.issueInvoice.perAct",
      "acts.issueInvoice.above",
      "acts.receivePayment",
      "acts.receivePayment.allowed",
      "acts.buy",
      "acts.buy.allowed",
      "acts.buy.perAct",
      "acts.buy.per30Days",
      "acts.buy.above",
      "acts.pay",
      "acts.pay.allowed",
      "acts.pay.perAct",
      "acts.pay.per30Days",
      "acts.pay.above",
      "acts.engageContractor",
      "acts.engageContractor.allowed",
      "acts.engageContractor.perAct",
      "acts.engageContractor.per30Days",
      "acts.engageContractor.above",
      "heavyActs.employ",
      "heavyActs.employ.mode",
      "heavyActs.employ.perAct",
      "heavyActs.borrow",
      "heavyActs.borrow.mode",
      "heavyActs.borrow.perAct",
      "heavyActs.guarantee",
      "heavyActs.guarantee.mode",
      "heavyActs.guarantee.perAct",
      "heavyActs.transferProperty",
      "heavyActs.transferProperty.mode",
      "heavyActs.transferProperty.perAct",
      "counterparties",
      "endsOn",
    ]);
  });

  test("the fields of the three fixed rules are among them", () => {
    for (const field of [
      "acts.receivePayment.allowed",
      "acts.buy.per30Days",
      "acts.pay.per30Days",
      "acts.engageContractor.per30Days",
      "endsOn",
    ])
      expect(DRAWN_FIELDS, field).toContain(field);
  });

  test("a setting another kind of line has is not", () => {
    expect(DRAWN_FIELDS).not.toContain("acts.receivePayment.perAct");
    expect(DRAWN_FIELDS).not.toContain("acts.receivePayment.above");
    expect(DRAWN_FIELDS).not.toContain("acts.provideServices.per30Days");
  });
});

describe("the problems no line of the form shows", () => {
  const at = (field: string) => ({ field, problem: `a made-up problem at ${field}` });

  test("a problem at a field a line shows, or at a line's own path, is not elsewhere", () => {
    expect(problemsElsewhere([at("acts.buy.perAct")], DRAWN_FIELDS)).toEqual([]);
    expect(problemsElsewhere([at("acts.buy"), at("heavyActs.borrow"), at("endsOn")], DRAWN_FIELDS)).toEqual([]);
  });

  test.each([
    ["acts"],
    ["heavyActs"],
    ["grant"],
    ["(unnamed)"],
    ["acts.(unnamed)"],
    ["acts.receivePayment.perAct"],
    ["acts.provideServices.per30Days"],
    ["heavyActs.employ.above"],
  ])("a problem at %s is", (field) => {
    expect(problemsElsewhere([at(field)], DRAWN_FIELDS)).toEqual([at(field)]);
  });

  test("none is dropped: each is under its field or elsewhere, and elsewhere keeps their order", () => {
    const problems = [
      at("acts"),
      at("acts.buy.per30Days"),
      at("(unnamed)"),
      at("endsOn"),
      at("acts.receivePayment.perAct"),
    ];
    const elsewhere = problemsElsewhere(problems, DRAWN_FIELDS);
    expect(elsewhere).toEqual([at("acts"), at("(unnamed)"), at("acts.receivePayment.perAct")]);
    const drawn = problems.filter((p) => DRAWN_FIELDS.includes(p.field));
    expect(drawn.length + elsewhere.length).toBe(problems.length);
  });
});
