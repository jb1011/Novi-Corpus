/**
 * The grant form's rules: the served form read, the form's state, the grant the state sends, a
 * grant as a door shows it and as the done page shows it, and the fields of a refusal.
 *
 * The form is written for one schema of a grant, named by `GRANT_SCHEMA`. A served form under any
 * other name is not drawn. What the server serves is used as served: the greatest amount, the
 * settings offered for each of the four acts of `heavyActs`, the text's id, version and status,
 * the notice, and the names of the lines, settings and counterparties where they are served.
 *
 * Nothing here chooses for the Guardian. The state starts with every act not allowed, every amount
 * empty, and no setting, counterparty or end chosen. `grantFromState` sends what the form's open
 * fields hold: a choice not made is a key left out, and a value typed is sent as typed, so the
 * server's own refusal is what the form shows. What was typed in a field the form has since closed
 * is not sent. Nothing is checked here, and nothing is cleaned.
 *
 * A line is named by the words the server serves for it, or else by its path in the grant
 * (`acts.buy`); a setting or a counterparty by its served words, or else by its value in the
 * schema. What a choice means is said by the server alone, in the Schedule A text the preview
 * serves.
 */
import type { GrantView, Hex, OrderGrantView } from "@/lib/api/types";
import type { LegalBodyNotice } from "./flow";

/** The one schema the form draws. */
export const GRANT_SCHEMA = "novi.legal-body-grant/1";

/** The seven lines of `acts`, in the schema's order, each with the shape of its setting: an amount
 *  per act (`act`), allowed or not (`flag`), or an amount per act and per thirty days (`spend`). */
export const ACT_LINES = [
  { key: "provideServices", kind: "act" },
  { key: "acceptEngagement", kind: "act" },
  { key: "issueInvoice", kind: "act" },
  { key: "receivePayment", kind: "flag" },
  { key: "buy", kind: "spend" },
  { key: "pay", kind: "spend" },
  { key: "engageContractor", kind: "spend" },
] as const;
export type ActKey = (typeof ACT_LINES)[number]["key"];
export type ActLineKind = (typeof ACT_LINES)[number]["kind"];

/** The four lines of `heavyActs`, in the schema's order. */
export const HEAVY_ACTS = ["employ", "borrow", "guarantee", "transferProperty"] as const;
export type HeavyAct = (typeof HEAVY_ACTS)[number];

export const ABOVE_VALUES = ["guardian_signature", "not_allowed"] as const;
export type Above = (typeof ABOVE_VALUES)[number];
export const HEAVY_MODES = ["not_allowed", "guardian_signature", "alone"] as const;
export type HeavyMode = (typeof HEAVY_MODES)[number];
export const COUNTERPARTY_VALUES = ["anyone", "active_legal_body"] as const;
export type Counterparties = (typeof COUNTERPARTY_VALUES)[number];

/**
 * The three rules of the schema that never vary, each in the exact words the server answers when
 * it is broken. The server does not serve them; the form shows each beside its field. Each entry
 * stays a plain `key: "words",` on one line: the backend's drift test reads them as text and
 * compares each with the problem the server's own check answers.
 */
export const FIXED_RULES = {
  /** Beside `acts.receivePayment.allowed`. */
  receivePayment: "must be true when invoices are allowed",
  /** Beside `acts.<buy|pay|engageContractor>.per30Days`. */
  per30Days: "must be at least the amount per act",
  /** Beside `endsOn`. */
  endsOn: "must be after today (UTC)",
} as const;

// ---------------------------------------------------------------------------------------------
// The served form
// ---------------------------------------------------------------------------------------------

/** The names of the form's lines and settings, in the agreement's own words, as served. */
export type GrantFormWords = {
  /** One per line: the seven of `acts` and the four of `heavyActs`, by path (`acts.buy`). */
  lines: Record<string, string>;
  settings: Record<HeavyMode, string>;
  counterparties: Record<Counterparties, string>;
};

export type ServedGrantForm = {
  text: { id: string; version: string; status: string };
  schema: typeof GRANT_SCHEMA;
  amountMax: number;
  /** The settings offered for each act, in the order served. */
  heavyActModes: Record<HeavyAct, readonly HeavyMode[]>;
  notice: string | null;
  /** The names of the lines, settings and counterparties, or null where none are served. */
  words: GrantFormWords | null;
};

/**
 * - `none`: this deployment's agreement takes no grant, and an order is placed without one;
 * - `form`: the form to draw;
 * - `unreadable`: an answer the form cannot draw, with the first thing wrong with it: not an
 *   object, `takesGrant` not a boolean, another schema, a text without its id, version and status,
 *   an `amountMax` that is not a whole number of at least 1, an act of `heavyActs` whose settings
 *   are not a list of the schema's modes with `not_allowed` among them, a notice that is neither
 *   text nor null, or `words` that are served but do not name each line, setting and
 *   counterparty.
 */
export type GrantFormRead =
  | { kind: "none" }
  | { kind: "form"; form: ServedGrantForm }
  | { kind: "unreadable"; problem: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const unreadable = (problem: string): GrantFormRead => ({ kind: "unreadable", problem });

/** The eleven lines, by path, in the form's order: the seven of `acts`, then the four of
 *  `heavyActs`. */
const LINE_PATHS: readonly string[] = [
  ...ACT_LINES.map(({ key }) => `acts.${key}`),
  ...HEAVY_ACTS.map((act) => `heavyActs.${act}`),
];

/** The zero-width characters: U+200B to U+200D, U+2060 and U+FEFF. */
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/** A name as served: a text that holds more than white space and zero-width characters, so a
 *  name holds something the Guardian can read. */
const isName = (v: unknown): v is string =>
  typeof v === "string" && v.replace(ZERO_WIDTH, "").trim() !== "";

/** The name of each of `keys` in `served`, or null where `served` is not an object or one of them
 *  is not a name. Other keys are not read. */
function namesOf<K extends string>(served: unknown, keys: readonly K[]): Record<K, string> | null {
  if (!isRecord(served)) return null;
  const names = {} as Record<K, string>;
  for (const key of keys) {
    const name = Object.hasOwn(served, key) ? served[key] : undefined;
    if (!isName(name)) return null;
    names[key] = name;
  }
  return names;
}

/** The answer's `words`: null where none are served (no key, or null); `unreadable` where they
 *  are served and do not name each of the eleven lines, the three settings and the two
 *  counterparties. */
function readWords(served: unknown): GrantFormWords | null | "unreadable" {
  if (served === undefined || served === null) return null;
  if (!isRecord(served)) return "unreadable";
  const lines = namesOf(served.lines, LINE_PATHS);
  const settings = namesOf(served.settings, HEAVY_MODES);
  const counterparties = namesOf(served.counterparties, COUNTERPARTY_VALUES);
  if (lines === null || settings === null || counterparties === null) return "unreadable";
  return { lines, settings, counterparties };
}

/** The grant form door's answer, read as untrusted JSON. Never throws. */
export function readGrantForm(answer: unknown): GrantFormRead {
  if (!isRecord(answer)) return unreadable("not_an_object");
  if (answer.takesGrant === false) return { kind: "none" };
  if (answer.takesGrant !== true) return unreadable("takes_grant");
  if (answer.schema !== GRANT_SCHEMA) return unreadable("schema");
  const text = answer.text;
  if (
    !isRecord(text) ||
    typeof text.id !== "string" ||
    typeof text.version !== "string" ||
    typeof text.status !== "string"
  )
    return unreadable("text");
  const amountMax = answer.amountMax;
  if (typeof amountMax !== "number" || !Number.isSafeInteger(amountMax) || amountMax < 1)
    return unreadable("amount_max");
  const served = answer.heavyActModes;
  if (!isRecord(served)) return unreadable("heavy_act_modes");
  const heavyActModes = {} as Record<HeavyAct, readonly HeavyMode[]>;
  for (const act of HEAVY_ACTS) {
    const modes = served[act];
    if (
      !Array.isArray(modes) ||
      !modes.every((m): m is HeavyMode => HEAVY_MODES.some((known) => known === m)) ||
      // Every line opens at `not_allowed`: a form that does not offer it cannot open as it must.
      !modes.includes("not_allowed")
    )
      return unreadable("heavy_act_modes");
    heavyActModes[act] = modes;
  }
  const notice = answer.notice;
  if (notice !== null && typeof notice !== "string") return unreadable("notice");
  const words = readWords(answer.words);
  if (words === "unreadable") return unreadable("words");
  return {
    kind: "form",
    form: {
      text: { id: text.id, version: text.version, status: text.status },
      schema: GRANT_SCHEMA,
      amountMax,
      heavyActModes,
      notice,
      words,
    },
  };
}

/** The name of a line: the served words, or its path in the grant where none are served. */
export function lineName(form: ServedGrantForm, path: string): string {
  const lines = form.words?.lines;
  // An own key only, so a path such as `toString` is never named by something inherited.
  return lines !== undefined && Object.hasOwn(lines, path) ? lines[path] : path;
}

/** The name of a setting: the served words, or its value in the schema where none are served. */
export function settingName(form: ServedGrantForm, mode: HeavyMode): string {
  return form.words?.settings[mode] ?? mode;
}

/** The name of a counterparty: the served words, or its value in the schema where none are
 *  served. */
export function counterpartyName(form: ServedGrantForm, value: Counterparties): string {
  return form.words?.counterparties[value] ?? value;
}

// ---------------------------------------------------------------------------------------------
// The form's state
// ---------------------------------------------------------------------------------------------

/** One line of `acts`. The amounts are the text typed; `above` is empty until chosen. A `flag`
 *  line reads `allowed` alone, an `act` line never reads `per30Days`. */
export type ActLineState = {
  allowed: boolean;
  perAct: string;
  per30Days: string;
  above: "" | Above;
};

/** One line of `heavyActs`. `perAct` is the text typed, read only when the mode is `alone`. */
export type HeavyLineState = { mode: HeavyMode; perAct: string };

export type GrantFormState = {
  acts: Record<ActKey, ActLineState>;
  heavyActs: Record<HeavyAct, HeavyLineState>;
  /** Empty until chosen. */
  counterparties: "" | Counterparties;
  /** Which end is chosen: none yet, no end (`null`), or a date. */
  ends: "" | "none" | "date";
  /** The date typed, read only when `ends` is `date`. */
  endsOn: string;
};

/** The state a form opens in: every act not allowed, every amount empty, nothing chosen. It cannot
 *  be sent as an order yet: the server refuses choices that allow nothing. */
export function emptyGrantFormState(): GrantFormState {
  const line = (): ActLineState => ({ allowed: false, perAct: "", per30Days: "", above: "" });
  const heavy = (): HeavyLineState => ({ mode: "not_allowed", perAct: "" });
  return {
    acts: {
      provideServices: line(),
      acceptEngagement: line(),
      issueInvoice: line(),
      receivePayment: line(),
      buy: line(),
      pay: line(),
      engageContractor: line(),
    },
    heavyActs: {
      employ: heavy(),
      borrow: heavy(),
      guarantee: heavy(),
      transferProperty: heavy(),
    },
    counterparties: "",
    ends: "",
    endsOn: "",
  };
}

// ---------------------------------------------------------------------------------------------
// The grant the state sends
// ---------------------------------------------------------------------------------------------

/** A whole number written the one way JSON writes it: no sign, no leading zero, no fraction. */
const WHOLE_NUMBER = /^(?:0|[1-9][0-9]*)$/;

/**
 * An amount as it is sent: nothing typed is no key at all; a whole number typed in its one
 * spelling, and small enough to be exact, is that number; anything else is sent as the text typed,
 * for the server to refuse.
 */
function amountOf(typed: string): { value: number | string } | null {
  const text = typed;
  if (text === "") return null;
  if (WHOLE_NUMBER.test(text)) {
    const n = Number(text);
    if (Number.isSafeInteger(n)) return { value: n };
  }
  return { value: text };
}

function withAmount(o: Record<string, unknown>, key: string, typed: string): void {
  const amount = amountOf(typed);
  if (amount !== null) o[key] = amount.value;
}

function actSetting(kind: ActLineKind, line: ActLineState): Record<string, unknown> {
  if (kind === "flag" || !line.allowed) return { allowed: line.allowed };
  const o: Record<string, unknown> = { allowed: true };
  withAmount(o, "perAct", line.perAct);
  if (kind === "spend") withAmount(o, "per30Days", line.per30Days);
  if (line.above !== "") o.above = line.above;
  return o;
}

function heavySetting(line: HeavyLineState): Record<string, unknown> {
  const o: Record<string, unknown> = { mode: line.mode };
  if (line.mode === "alone") withAmount(o, "perAct", line.perAct);
  return o;
}

/**
 * The `grant` the form sends, to the preview and to the order alike. Every line is sent. A line
 * that is not allowed is sent as `{ allowed: false }` alone, and an act of section 5.6 carries an
 * amount only on `alone`, so what was typed in a field the form has since closed is not sent. In
 * an open field, what was typed is sent as typed, a wrong amount included, for the server to
 * refuse. A setting not chosen (`above`, `counterparties`, the end) is a key left out, never a
 * value of the website's.
 */
export function grantFromState(state: GrantFormState): Record<string, unknown> {
  const acts: Record<string, unknown> = {};
  for (const { key, kind } of ACT_LINES) acts[key] = actSetting(kind, state.acts[key]);
  const heavyActs: Record<string, unknown> = {};
  for (const act of HEAVY_ACTS) heavyActs[act] = heavySetting(state.heavyActs[act]);
  const grant: Record<string, unknown> = { acts, heavyActs };
  if (state.counterparties !== "") grant.counterparties = state.counterparties;
  if (state.ends === "none") grant.endsOn = null;
  if (state.ends === "date") grant.endsOn = state.endsOn;
  return grant;
}

/** One spelling of a grant, to tell whether a preview was made for the choices now on the form. */
export function grantKey(grant: Record<string, unknown>): string {
  return JSON.stringify(grant);
}

/**
 * Whether the order can be placed. An order freezes its agreement for good, so it is open only
 * when a company is chosen and the form was read, and either this deployment's agreement takes no
 * grant, or a preview of exactly the choices now on the form came back and its answer reads as a
 * grant: the Schedule A of those choices is then on screen. A preview of other choices, or one
 * whose answer is not a grant the form can read, keeps it closed.
 */
export function orderCanBePlaced(input: {
  companyId: string | null;
  /** The served form, read, or null while it is not. */
  read: GrantFormRead | null;
  /** The `grantKey` of the choices now on the form. */
  key: string;
  /** The last preview that came back: the key of the choices it was made for, and the answer. */
  previewed: { key: string; answer: unknown } | null;
}): boolean {
  const { companyId, read, key, previewed } = input;
  if (companyId === null || read === null) return false;
  if (read.kind === "none") return true;
  if (read.kind !== "form") return false;
  if (previewed === null || previewed.key !== key) return false;
  const served = readServedGrant(previewed.answer);
  return served !== null && served !== "unreadable";
}

// ---------------------------------------------------------------------------------------------
// A grant as a door shows it
// ---------------------------------------------------------------------------------------------

/** A grant as a door shows it: the preview's and the order's. */
export type ServedGrant = GrantView;

/** A grant's digest as the server writes it: `0x` and 64 lower-case hex digits. */
const DIGEST = /^0x[0-9a-f]{64}$/;
const isDigest = (v: unknown): v is Hex => typeof v === "string" && DIGEST.test(v);

/**
 * The answer of the preview (`{ grant }`) or of an order's grant (`{ grant }`, null for an order
 * with none), read as untrusted JSON: the grant, `null`, or `unreadable`. Never throws.
 */
export function readServedGrant(answer: unknown): ServedGrant | null | "unreadable" {
  if (!isRecord(answer) || !("grant" in answer)) return "unreadable";
  const g = answer.grant;
  if (g === null) return null;
  if (
    !isRecord(g) ||
    typeof g.number !== "number" ||
    typeof g.version !== "number" ||
    !isDigest(g.digest) ||
    typeof g.wording !== "string" ||
    typeof g.scheduleA !== "string"
  )
    return "unreadable";
  return {
    number: g.number,
    version: g.version,
    digest: g.digest,
    wording: g.wording,
    choices: g.choices,
    scheduleA: g.scheduleA,
  };
}

/** The grant on record, as the done page shows it: none, or the grant's number, version and digest
 *  as `readServedGrant` read them, its Schedule A as served, and where it stands. A change to the
 *  grant is held to the number, version and digest shown here. `revokedAt` is the server's, in unix
 *  seconds. */
export type GrantOnRecord =
  | { kind: "none" }
  | {
      kind: "grant";
      number: number;
      version: number;
      digest: Hex;
      scheduleA: string;
      state: "in_force" | "revoked" | "ended";
      revokedAt: number | null;
    };

const NO_GRANT_ON_RECORD: GrantOnRecord = { kind: "none" };

/**
 * An order's grant door's answer, read for the done page. `none` while there is no answer, for an
 * order whose agreement takes no grant (`grant: null`), and for an answer that does not read: a
 * grant `readServedGrant` cannot read, a `revokedAt` that is neither a number nor null, or an
 * `ended` that is not true or false. Otherwise the grant's Schedule A, revoked when `revokedAt` is
 * a number (whatever `ended` says), else ended when the server says its last day has passed, else
 * in force. The end is the server's: nothing here reads a clock. The grant's number, version and
 * digest are carried as read.
 */
export function grantOnRecord(view: OrderGrantView | undefined): GrantOnRecord {
  const grant = readServedGrant(view);
  if (grant === null || grant === "unreadable") return NO_GRANT_ON_RECORD;
  // `readServedGrant` read the answer as an object: its two other keys are read here.
  const { revokedAt, ended } = view as unknown as { revokedAt?: unknown; ended?: unknown };
  if (revokedAt !== null && typeof revokedAt !== "number") return NO_GRANT_ON_RECORD;
  if (typeof ended !== "boolean") return NO_GRANT_ON_RECORD;
  return {
    kind: "grant",
    number: grant.number,
    version: grant.version,
    digest: grant.digest,
    scheduleA: grant.scheduleA,
    state: revokedAt !== null ? "revoked" : ended ? "ended" : "in_force",
    revokedAt,
  };
}

/** Whether the done page shows the grant on record, and so reads it: only with no notice beside
 *  the body, the pot's own rule (`potReadsAllowed`). A notice on the done page says the order or
 *  its company no longer stands (revoked, winding down, dissolved, or broken for a reason not
 *  served), and the card's title speaks in the present. */
export function grantOnRecordShown(notice: LegalBodyNotice | undefined): boolean {
  return notice === undefined;
}

// ---------------------------------------------------------------------------------------------
// The fields of a refusal
// ---------------------------------------------------------------------------------------------

/** One row of a refusal's details: a field of the grant and its problem, both as served. */
export type FieldProblem = { field: string; problem: string };

/** The `{ field, problem }` rows of a refusal's details, in their order. Anything else in the
 *  details is left out. */
export function fieldProblems(details: unknown): FieldProblem[] {
  if (!Array.isArray(details)) return [];
  const rows: FieldProblem[] = [];
  for (const row of details) {
    if (typeof row !== "object" || row === null) continue;
    const { field, problem } = row as { field?: unknown; problem?: unknown };
    if (typeof field === "string" && typeof problem === "string") rows.push({ field, problem });
  }
  return rows;
}

/** The problems of exactly this field. */
export function problemsAt(problems: readonly FieldProblem[], field: string): string[] {
  return problems.filter((p) => p.field === field).map((p) => p.problem);
}

/** The settings each kind of line of `acts` draws a field for. */
const ACT_LINE_FIELDS: Record<ActLineKind, readonly string[]> = {
  act: ["allowed", "perAct", "above"],
  flag: ["allowed"],
  spend: ["allowed", "perAct", "per30Days", "above"],
};
/** The settings a line of `heavyActs` draws a field for. */
const HEAVY_LINE_FIELDS = ["mode", "perAct"] as const;

/** Every field a line of the form shows a problem beside, in the form's order: for each line its
 *  own path and the settings its kind draws, then `counterparties` and `endsOn`. A problem at a
 *  line's own path, or at a field the form has closed at that moment, is shown under the line's
 *  name. */
export const DRAWN_FIELDS: readonly string[] = [
  ...ACT_LINES.flatMap(({ key, kind }) => [
    `acts.${key}`,
    ...ACT_LINE_FIELDS[kind].map((setting) => `acts.${key}.${setting}`),
  ]),
  ...HEAVY_ACTS.flatMap((act) => [
    `heavyActs.${act}`,
    ...HEAVY_LINE_FIELDS.map((setting) => `heavyActs.${act}.${setting}`),
  ]),
  "counterparties",
  "endsOn",
];

/** The problems no line of the form shows: a field the form does not draw. They are listed above
 *  the form, so no problem the server named is ever dropped. */
export function problemsElsewhere(
  problems: readonly FieldProblem[],
  drawn: readonly string[],
): FieldProblem[] {
  return problems.filter((p) => !drawn.includes(p.field));
}
