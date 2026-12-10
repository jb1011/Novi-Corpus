/**
 * Where the Guardian lives, decided as data: the lists of places the step offers, the place in
 * words, what a choice adds up to, what is posted, what the step shows for each answer of the
 * server, and when the human gate holds for it. The step only renders these answers.
 *
 * The step shows only where the server asks (`required`), and the server's words are shown as
 * served: none of them is in the website's copy. The list must not lead the answer (plan decision
 * 3): every country and every state, in the order of their names, and nothing chosen beforehand.
 */
import { describe, expect, test } from "vitest";
import {
  ApiError,
  type DeclaredResidence,
  type DeclaredResidenceAnswer,
  type GuardianNotice,
  type GuardianResidenceView,
  type ResidenceWording,
} from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import {
  RESIDENCE_COUNTRIES,
  US_STATES,
  choiceOf,
  chosenPlace,
  declarationOf,
  placeInWords,
  residenceBlocksGate,
  residenceDoorAhead,
  residencePanel,
  residenceRefusalSentence,
} from "@/lib/legalBody/residence";

const R = LEGAL_BODY_COPY.residence;

/** The words as the server serves them today: fixtures, never the website's copy. */
const WORDING: ResidenceWording = {
  id: "guardian-residence-declaration",
  version: "2026-12-draft-1",
  status: "draft",
  question: "Where do you live?",
  help: "Choose the country where you have your home. It is not always the country of your passport. If you live in the United States, choose your state too.",
  statement:
    "I live in the country, and for the United States the state, that I have chosen here. If that changes, I will tell Novi Corpus before I place another order.",
};

const NOTICE: GuardianNotice = {
  id: "guardian-privacy-notice",
  version: "2026-12-draft-2",
  status: "draft",
  text: "# Before you sign: what we hold about you\n\nThis notice is for you in person, as the Guardian.",
};

const declared = (over: Partial<DeclaredResidence> = {}): DeclaredResidence => ({
  country: "USA",
  region: "TX",
  declaredAt: 1_796_000_000_000,
  served: true,
  held: false,
  sentence: null,
  noticeCurrent: true,
  toConfirm: false,
  ...over,
});

const view = (over: Partial<GuardianResidenceView> = {}): GuardianResidenceView => ({
  required: true,
  wording: WORDING,
  guardianNotice: NOTICE,
  declared: null,
  ...over,
});

const answer = (over: Partial<DeclaredResidenceAnswer> = {}): DeclaredResidenceAnswer => ({
  country: "USA",
  region: "TX",
  declaredAt: 1_796_000_000_000,
  served: true,
  held: false,
  sentence: null,
  ...over,
});

/** The panel for a read that answered `data`, the person on record, nothing posted on this visit. */
const panelOf = (
  data: GuardianResidenceView | undefined,
  over: Partial<Parameters<typeof residencePanel>[0]> = {},
) =>
  residencePanel({
    accepted: true,
    data,
    posted: null,
    changing: false,
    checkAhead: true,
    ...over,
  });

describe("the lists of places", () => {
  test("every country a declaration takes, once each, in the order of their names", () => {
    expect(RESIDENCE_COUNTRIES).toHaveLength(249);
    const codes = RESIDENCE_COUNTRIES.map((c) => c.code);
    expect(new Set(codes).size).toBe(249);
    for (const code of codes) expect(code).toMatch(/^[A-Z]{3}$/);
    const names = RESIDENCE_COUNTRIES.map((c) => c.name);
    expect(new Set(names).size).toBe(249);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
  });

  test("the two countries the beta serves stand in their places by name, not first", () => {
    const at = (code: string) => RESIDENCE_COUNTRIES.findIndex((c) => c.code === code);
    expect(at("USA")).toBeGreaterThan(200);
    expect(at("GBR")).toBeGreaterThan(200);
    expect(RESIDENCE_COUNTRIES[0]?.code).not.toBe("USA");
  });

  test("the 50 states and the District of Columbia, by name, in the order of their names", () => {
    expect(US_STATES).toHaveLength(51);
    const codes = US_STATES.map((s) => s.code);
    expect(new Set(codes).size).toBe(51);
    for (const code of codes) expect(code).toMatch(/^[A-Z]{2}$/);
    const names = US_STATES.map((s) => s.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
    expect(US_STATES).toContainEqual({ code: "DC", name: "District of Columbia" });
    expect(US_STATES).toContainEqual({ code: "NC", name: "North Carolina" });
  });

  test("no name carries an em dash", () => {
    for (const p of [...RESIDENCE_COUNTRIES, ...US_STATES]) expect(p.name).not.toContain("\u2014");
  });
});

describe("the place in words", () => {
  test.each([
    ["USA", "TX", "Texas, United States"],
    ["USA", "DC", "District of Columbia, United States"],
    ["GBR", null, "United Kingdom"],
    ["ESP", null, "Spain"],
    // A code the list does not name is said as given: never guessed.
    ["XYZ", null, "XYZ"],
    ["USA", "ZZ", "ZZ, United States"],
  ] as const)("%s %s: %s", (country, region, words) => {
    expect(placeInWords(country, region)).toBe(words);
  });
});

describe("what a choice adds up to", () => {
  const empty = { country: "", region: "" };

  test.each([
    ["nothing chosen", empty, null],
    ["a listed country", { ...empty, country: "FRA" }, { country: "FRA", region: null }],
    ["the United States without a state", { ...empty, country: "USA" }, null],
    ["the United States with a state", { ...empty, country: "USA", region: "TX" }, { country: "USA", region: "TX" }],
    ["a state left over from an earlier choice", { ...empty, country: "FRA", region: "TX" }, { country: "FRA", region: null }],
    ["a code the list does not name", { country: "XKX", region: "" }, null],
  ] as const)("%s", (_name, choice, place) => {
    expect(chosenPlace(choice)).toEqual(place);
  });

  test("a place given back as a choice: listed as itself, else nothing chosen", () => {
    expect(choiceOf({ country: "USA", region: "TX" })).toEqual({ country: "USA", region: "TX" });
    expect(choiceOf({ country: "XKX", region: null })).toEqual(empty);
    expect(choiceOf(null)).toEqual(empty);
  });
});

describe("what is posted", () => {
  test("where the notice is shown: the place, the words' version and the notice's version", () => {
    expect(declarationOf({ country: "USA", region: "TX" }, WORDING, NOTICE)).toEqual({
      country: "USA",
      region: "TX",
      wordingVersion: "2026-12-draft-1",
      guardianNoticeVersion: "2026-12-draft-2",
    });
  });

  test("where it is not: no notice version at all", () => {
    const body = declarationOf({ country: "GBR", region: null }, WORDING, null);
    expect(body).toEqual({ country: "GBR", region: null, wordingVersion: "2026-12-draft-1" });
    expect("guardianNoticeVersion" in body).toBe(false);
  });
});

describe("what the step shows", () => {
  test("nothing where the server does not ask, the notice served or not", () => {
    const none = { required: false, wording: null, declared: null };
    expect(panelOf({ ...none, guardianNotice: null })).toEqual({ kind: "none" });
    expect(panelOf({ ...none, guardianNotice: NOTICE })).toEqual({ kind: "none" });
  });

  test("nothing before the person is on record: the door asks for a real human first", () => {
    expect(panelOf(view(), { accepted: false })).toEqual({ kind: "none" });
  });

  test("nothing while it is read, or after a read that failed", () => {
    expect(panelOf(undefined)).toEqual({ kind: "none" });
  });

  test("asked and not yet answered: the form, with the served words and notice, nothing chosen", () => {
    expect(panelOf(view())).toEqual({
      kind: "form",
      wording: WORDING,
      notice: NOTICE,
      initial: null,
      again: false,
    });
  });

  test("the notice absent from the answer: the form shows none", () => {
    const panel = panelOf(view({ guardianNotice: null }));
    expect(panel).toMatchObject({ kind: "form", notice: null });
  });

  test("a served answer on record: the place, and a way to change it", () => {
    expect(panelOf(view({ declared: declared() }))).toEqual({
      kind: "answered",
      place: { country: "USA", region: "TX" },
      state: "served",
      sentence: null,
      canChange: true,
    });
  });

  test("a held answer on record: its sentence as the read served it, and no way forward, not even a change", () => {
    const sentence = "A sentence the server chose, shown as it came.";
    const held = view({ declared: declared({ held: true, sentence }) });
    expect(panelOf(held)).toEqual({
      kind: "answered",
      place: { country: "USA", region: "TX" },
      state: "held",
      sentence,
      canChange: false,
    });
    expect(panelOf(held, { changing: true })).toMatchObject({
      kind: "answered",
      state: "held",
      sentence,
    });
  });

  test("an answer the beta does not serve: the place, its sentence as the read served it, and a way to change it", () => {
    const sentence = "Another sentence the server chose.";
    const panel = panelOf(
      view({ declared: declared({ country: "ESP", region: null, served: false, sentence }) }),
    );
    expect(panel).toEqual({
      kind: "answered",
      place: { country: "ESP", region: null },
      state: "not_served",
      sentence,
      canChange: true,
    });
  });

  test("an answer read from a backend that serves no sentence on the read: no sentence, never an empty box", () => {
    const before = { ...declared({ held: true }), sentence: undefined } as unknown as DeclaredResidence;
    expect(panelOf(view({ declared: before }))).toMatchObject({
      kind: "answered",
      state: "held",
      sentence: null,
    });
  });

  test("to confirm before an identity check, or made under another notice: the form again, the place given back", () => {
    for (const d of [declared({ toConfirm: true }), declared({ noticeCurrent: false })]) {
      expect(panelOf(view({ declared: d }))).toEqual({
        kind: "form",
        wording: WORDING,
        notice: NOTICE,
        initial: { country: "USA", region: "TX" },
        again: true,
      });
    }
  });

  test("no identity check ahead (verified, or not required here): the answer as it stands, nothing to confirm", () => {
    for (const d of [declared({ toConfirm: true }), declared({ noticeCurrent: false })]) {
      expect(panelOf(view({ declared: d }), { checkAhead: false })).toEqual({
        kind: "answered",
        place: { country: "USA", region: "TX" },
        state: "served",
        sentence: null,
        canChange: true,
      });
    }
  });

  test("this visit's answer comes first, with its sentence as served", () => {
    const held = "A sentence the server chose, shown as it came.";
    expect(panelOf(view(), { posted: answer({ held: true, sentence: held }) })).toEqual({
      kind: "answered",
      place: { country: "USA", region: "TX" },
      state: "held",
      sentence: held,
      canChange: false,
    });
    const notServed = "Another sentence the server chose.";
    expect(
      panelOf(view(), { posted: answer({ country: "ESP", region: null, served: false, sentence: notServed }) }),
    ).toMatchObject({ state: "not_served", sentence: notServed, canChange: true });
    expect(panelOf(view(), { posted: answer() })).toMatchObject({ state: "served", sentence: null });
    // The read's sentence is the one of the answer it read: this visit's post replaces both.
    const read = view({
      declared: declared({ country: "ESP", region: null, served: false, sentence: notServed }),
    });
    expect(panelOf(read, { posted: answer() })).toMatchObject({ state: "served", sentence: null });
  });

  test("changing an answer: the form, the current place given back", () => {
    expect(panelOf(view({ declared: declared() }), { changing: true })).toEqual({
      kind: "form",
      wording: WORDING,
      notice: NOTICE,
      initial: { country: "USA", region: "TX" },
      again: false,
    });
    expect(
      panelOf(view(), { changing: true, posted: answer({ country: "ESP", region: null, served: false }) }),
    ).toMatchObject({ kind: "form", initial: { country: "ESP", region: null } });
  });
});

describe("when the human gate holds for it", () => {
  test.each([
    ["no read yet", undefined, false],
    ["not asked", view({ required: false, wording: null }), false],
    ["asked, not answered", view(), true],
    ["an answer the beta does not serve", view({ declared: declared({ served: false }) }), true],
    ["a held answer", view({ declared: declared({ held: true }) }), true],
    ["a served answer", view({ declared: declared() }), false],
    // The doors take a served answer as it stands; confirming bites at the identity check only.
    ["a served answer to confirm", view({ declared: declared({ toConfirm: true }) }), false],
  ] as const)("%s: %s", (_name, data, holds) => {
    expect(residenceBlocksGate(data)).toBe(holds);
  });
});

describe("whether a door that reads the declaration is still ahead of the thread", () => {
  test.each([
    ["the lists not read yet", false, null, true],
    ["the chooser, which only picks a thread", true, null, false],
    ["a thread with no order yet", true, { orderId: null }, true],
    ["a thread that names an order", true, { orderId: "lbo_1" }, false],
  ] as const)("%s: %s", (_name, listsRead, refs, ahead) => {
    expect(residenceDoorAhead(listsRead, refs)).toBe(ahead);
  });
});

describe("a refusal", () => {
  test("the server's sentence, as served", () => {
    const e = new ApiError(403, { code: "access_by_invitation", message: "A sentence the door chose." });
    expect(residenceRefusalSentence(e)).toBe("A sentence the door chose.");
  });

  test("no answer at all: the step's own line", () => {
    expect(residenceRefusalSentence(new Error("network"))).toBe(R.noAnswer);
  });
});

describe("the step's own words", () => {
  test("name no place: the screen does not say beforehand which places are served", () => {
    const words = JSON.stringify(R);
    for (const place of ["United States", "United Kingdom", "North Carolina", "Britain", "America"])
      expect(words).not.toContain(place);
  });

  test("hold no label of an answer's standing: the server's sentence says it, after the post and after a reload", () => {
    expect(Object.keys(R)).not.toContain("held");
    expect(Object.keys(R)).not.toContain("notServed");
  });
});
