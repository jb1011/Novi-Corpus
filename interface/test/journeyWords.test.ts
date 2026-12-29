/** Every word of the journey, read against the rules of the handover, section 9. */
import { describe, expect, test } from "vitest";
import { WAYS } from "@/lib/journey/state";
import * as words from "@/lib/journey/words";

/** Every sentence in a value: a function is called with sample answers. */
function sentencesOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(sentencesOf);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(sentencesOf);
  return [];
}
/** The same value with its functions called with `agent`, or left out. */
function called(value: unknown, agent: string | null = null): unknown {
  if (typeof value === "function") return agent === null ? null : value(agent);
  if (Array.isArray(value)) return value.map((each) => called(each, agent));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, called(v, agent)]));
  return value;
}

const { BACK, BUILT, CARD, COMPANY, DIRECTORY, DOES, IDENTITY, KIT, LOCKS, MAY, NAV, OWN } = words;
const { LIVE, PATH, PREVIEW, QUESTIONS, REACH, RECEIPT, RESIDENCE, REVIEW, SAVE, SIGN, WAIT } = words;
/** Every way a question can be asked. */
const EVERY_NAMES: words.Names[] = WAYS.flatMap((way) =>
  ["Atlas", ""].flatMap((agent) =>
    [true, false].flatMap((own) =>
      [true, false].map((refused) => ({ agent, company: "Atlas Freight DAO LLC", way, own, refused })),
    ),
  ),
);
/** Said by the design, word for word: it says that nothing holds the agent to its limits. */
const DECLARED = MAY.declared;
/** The name of a company the founder may have already: a plain LLC, as many are. */
const OWN_NAME = OWN.namePlaceholder;
const FROM_FUNCTIONS = [
  ...Object.values(QUESTIONS).flatMap(({ title, line }) => [
    ...EVERY_NAMES.flatMap((names) => [title(names), line?.(names) ?? ""]),
  ]),
  CARD.change("Company"),
  DOES.left(3),
  MAY.limitOf("Buy"),
  MAY.repeat(1),
  MAY.repeat(3),
  ...["", "Atlas"].flatMap((agent) => [
    MAY.onlyYou(agent),
    // Everything that is said of the agent takes its name, and nothing else.
    ...sentencesOf(called({ signs: MAY.signs, WAIT, SIGN, LIVE }, agent)),
    SAVE.laterNote(agent),
    SAVE.notInvited.faceId.rest(agent),
    SAVE.notInvited.wallet.rest(agent),
    COMPANY.purposeFrom(agent),
    NAV.toConnect(agent),
    ...sentencesOf(RECEIPT.stepsOwn(agent)),
  ]),
  BACK.addAgentTo("Atlas Freight DAO LLC"),
  BUILT.ownLine("1"),
  IDENTITY.passedNameOwn("Sam Sample"),
  WAIT.otherName(1),
  WAIT.otherName(2),
  COMPANY.prefer("Atlas Freight"),
  COMPANY.prefer(""),
  COMPANY.purposeCount(3, 50),
  DIRECTORY.count(1),
  DIRECTORY.found(1),
  ...[null, "Spain"].flatMap((place) => [
    RESIDENCE.served(place),
    RESIDENCE.notServed(place),
    RESIDENCE.servedOwn(place),
    RESIDENCE.notServedOwn(place),
  ]),
  IDENTITY.passedName("Sam Sample"),
  REACH.sent("sam@example.com"),
  KIT.word(7),
  REVIEW.place("Spain"),
  REVIEW.email("sam@example.com"),
  RECEIPT.copy(null),
  RECEIPT.copy("sam@example.com"),
  ...sentencesOf(RECEIPT.steps("")),
  ...sentencesOf(RECEIPT.steps("Atlas")),
  BUILT.mayCount(1),
  BUILT.mayCount(2),
  BUILT.mayUpTo("500"),
  BUILT.backups("Atlas Desk", "North"),
  BUILT.change("A name"),
  LOCKS.onLine("Buy", LOCKS.may.perAct),
  CARD.limit("500", "2,000", true),
  CARD.limit("500", null, false),
  ...[0, 2, 4].map((passed) => CARD.guardian(passed, 4)),
  CARD.checkPassed("A real person"),
  CARD.checkTodo("A real person"),
  CARD.filingNumber("1"),
  PATH.count(1, 2),
  PATH.folded(1, 3, "Build it"),
  PATH.place(1, 4),
  ...Object.values(LOCKS.companyName).flatMap((say) => [say(0), say(1), say(2)]),
  MAY.signs.upTo(MAY.signs.one.buy, "500"),
  MAY.signs.over(MAY.signs.one.issueInvoice, "500"),
  SIGN.prompt(2, 3),
  ...["", "Atlas"].flatMap((agent) => [LOCKS.agent(agent), LOCKS.agentAgain(agent)]),
  PREVIEW.codeIs("246810"),
];
const ALL = [...sentencesOf(called({ ...words })), ...FROM_FUNCTIONS].filter(Boolean);

describe("the words of the journey", () => {
  test("are all read", () => {
    expect(ALL.length).toBeGreaterThan(150);
    expect(ALL).toContain("Give your agent a legal body.");
  });

  test("speak of an agent with no name yet as your agent", () => {
    const { prompt: _counts, ...sign } = SIGN;
    const { otherName: _which, ...wait } = WAIT;
    const said = sentencesOf(called({ wait, sign, LIVE }, ""));
    expect(said).toContain("Connect your agent");
    expect(said.filter((sentence) => /undefined|null| {2}| [.,]/.test(sentence))).toEqual([]);
  });

  test.each([
    ["a long dash", /[—–]/],
    ["LLC with no DAO before it", /(?<!DAO |Wyoming )\bLLC\b/],
    ["Novi with no Corpus after it", /\bNovi\b(?! Corpus)/i],
    ["key, for a wallet", /\bkeys?\b/i],
    ["guardian account", /guardian account/i],
    ["manager, for the Guardian", /(?<!password )\bmanager\b/i],
    ["our agents", /our agents/i],
    ["non-custodial", /non-?custodial/i],
    ["autonomous", /autonomous/i],
    ["free", /\bfree\b/i],
    ["a limit that stops the agent", /\b(enforce|prevent|block|cannot spend|stops? the agent)/i],
    ["no other fee", /no other fee/i],
    ["a number for the price", /[$€]\s?\d/],
  ])("never say %s", (_what, pattern) => {
    expect(ALL.filter((said) => said !== DECLARED && said !== OWN_NAME && pattern.test(said))).toEqual([]);
  });

  test("say LLC alone only of a company the founder already has", () => {
    expect(ALL.filter((said) => /(?<!DAO )LLC/.test(said))).toEqual([
      COMPANY.kinds.existing.line,
      OWN_NAME,
    ]);
  });

  test("say that the limits are declared", () => {
    expect(ALL).toContain(DECLARED);
    expect(DECLARED).toMatch(/^These limits are declared/);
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
