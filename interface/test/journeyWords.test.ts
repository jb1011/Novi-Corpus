/** Every word of the journey, read against the rules of the handover, section 9. */
import { describe, expect, test } from "vitest";
import * as words from "@/lib/journey/words";

/** Every sentence in a value: a function is called with sample answers. */
function sentencesOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(sentencesOf);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(sentencesOf);
  return [];
}
function called(value: unknown): unknown {
  if (typeof value === "function") return null;
  if (Array.isArray(value)) return value.map(called);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, called(v)]));
  return value;
}

const names = { agent: "Atlas", company: "Atlas Freight DAO LLC" };
const { QUESTIONS, CARD, LOCKS, PATH, PREVIEW } = words;
const FROM_FUNCTIONS = [
  ...Object.values(QUESTIONS).flatMap(({ title, line }) => [
    title(names),
    title({ ...names, agent: "" }),
    line?.(names) ?? "",
    line?.({ ...names, agent: "" }) ?? "",
  ]),
  CARD.change("Company"),
  CARD.acts(["buy", "pay", "engageContractor"]),
  CARD.limits("500", "2,000", true),
  CARD.limits("500", null, false),
  ...[0, 2, 4].map((passed) => CARD.guardian(passed, 4)),
  CARD.checkPassed("A real person"),
  CARD.checkTodo("A real person"),
  CARD.filingNumber("1"),
  PATH.count(1, 2),
  PATH.folded(1, 3, "Build it"),
  PATH.place(1, 4),
  ...Object.values(LOCKS.companyName).flatMap((say) => [say(0), say(1), say(2)]),
  LOCKS.agent(""),
  LOCKS.agent("Atlas"),
  PREVIEW.emptyLine(2),
];
const ALL = [...sentencesOf(called({ ...words })), ...FROM_FUNCTIONS].filter(Boolean);

describe("the words of the journey", () => {
  test("are all read", () => {
    expect(ALL.length).toBeGreaterThan(150);
    expect(ALL).toContain("Give your agent a legal body.");
  });

  test.each([
    ["a long dash", /[—–]/],
    ["LLC with no DAO before it", /(?<!DAO )\bLLC\b/],
    ["Novi with no Corpus after it", /\bNovi\b(?! Corpus)/i],
    ["key, for a wallet", /\bkeys?\b/i],
    ["guardian account", /guardian account/i],
    ["manager", /\bmanager\b/i],
    ["our agents", /our agents/i],
    ["non-custodial", /non-?custodial/i],
    ["autonomous", /autonomous/i],
    ["free", /\bfree\b/i],
    ["a limit that stops the agent", /\b(enforce|prevent|block|cannot spend|stops? the agent)/i],
    ["no other fee", /no other fee/i],
    ["a number for the price", /[$€]\s?\d/],
  ])("never say %s", (_what, pattern) => {
    expect(ALL.filter((sentence) => pattern.test(sentence))).toEqual([]);
  });

  test("say verified of the person only", () => {
    const said = ALL.filter((sentence) => /verified/i.test(sentence));
    expect(said.length).toBeGreaterThan(0);
    for (const sentence of said) expect(sentence).toMatch(/verified person/i);
  });

  test("say that the agent's name is public, and who gave it", () => {
    expect(ALL.join(" ")).toContain('marked "given by the founder"');
  });
});
