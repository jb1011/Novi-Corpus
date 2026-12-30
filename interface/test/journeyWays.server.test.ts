/** The other ways through as they are drawn: what each new screen says, what the shared ones say
 *  differently, and that nothing is offered in a way where it does not belong. */
import { describe, expect, test } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { JourneyRoom } from "@/components/journey/Journey";
import { SAMPLE, SAMPLE_COMPANY, journeyAt, startOf, type WayThrough } from "@/lib/journey/samples";
import { REFUSED_FOR, type JourneyState, type Screen } from "@/lib/journey/state";
import { screensOf } from "@/lib/journey/steps";
import {
  BACK,
  BUILT,
  CARD,
  CHECKOUT,
  COMPANY,
  DECLARE,
  FILED,
  LIVE,
  LOCKS,
  NAME,
  NAV,
  OUR_CHECK,
  OWN,
  PATH,
  PREVIEW,
  QUESTIONS,
  RECEIPT,
  REVIEW,
  SAVE,
  SEEN_BY_US,
  SIGN,
  WAIT,
} from "@/lib/journey/words";
import { button, count, locked } from "./journeyDrawn";

/** The whole page, in a way through, with what is on it as it is read. */
function seen(way: WayThrough, screen: Screen, more: Partial<JourneyState> = {}): string {
  const initial = { ...journeyAt(screen, startOf(way)), ...more };
  return renderToString(createElement(JourneyRoom, { initial }))
    .replaceAll("<!-- -->", "")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}
/** The question alone. */
function asked(way: WayThrough, screen: Screen, more: Partial<JourneyState> = {}): string {
  const html = seen(way, screen, more);
  return html.slice(html.indexOf('<form class="j-ask"'), html.indexOf("</form>"));
}
const kinds = (html: string) => [...html.matchAll(/<li data-kind="(\w+)"/g)].map(([, kind]) => kind);
/** A button or a quiet door, by its words. */
const offers = (html: string, says: string): boolean => html.includes(`>${says}</button>`);

describe("the preview", () => {
  test.each(Object.keys(PREVIEW.ways) as WayThrough[])("leads to every screen of the way %s", (way) => {
    const html = seen(way, "name" as Screen);
    for (const screen of screensOf(startOf(way)))
      expect(html, screen).toContain(`>${PREVIEW.screens[screen]}</button>`);
    for (const says of [...Object.values(PREVIEW.ways), ...Object.values(PREVIEW.returns)])
      expect(offers(html, says), says).toBe(true);
    for (const says of [...Object.values(PREVIEW.refusals), ...PREVIEW.files, PREVIEW.refusesAll])
      expect(html, says).toContain(`>${says}</button>`);
  });
});

describe("coming back", () => {
  test("the arrival has a door to it, and it asks for no invitation", () => {
    expect(offers(seen("first", "arrive"), BACK.door)).toBe(true);
    const html = seen("first", "comeBack");
    for (const says of [BACK.face, BACK.wallet, BACK.startNew]) expect(html).toContain(says);
    expect(html).not.toContain(SAVE.invitation);
  });

  test("with nothing open it asks what is next, and has no sign-in any more", () => {
    const html = seen("moreCompany", "comeBack");
    expect(html).toContain(BACK.nothingOpen);
    expect(html).not.toContain(BACK.face);
  });
});

describe("the agent comes later", () => {
  test("is offered on the first question of a first company only", () => {
    expect(offers(asked("first", "name"), NAME.later)).toBe(true);
    expect(offers(asked("moreAgent", "name"), NAME.later)).toBe(false);
    expect(offers(asked("agentLater", "companyName"), COMPANY.startWithAgent)).toBe(true);
    expect(offers(asked("first", "companyName"), COMPANY.startWithAgent)).toBe(false);
  });

  test("the card has the company's name, a place left open, and no line about an agent", () => {
    const html = seen("agentLater", "review");
    expect(html).toContain(CARD.noAgent);
    expect(html).toContain("j-card-place");
    expect(html).not.toContain("j-line-may");
    expect(html).not.toContain("j-line-does");
    expect(seen("first", "review")).not.toContain("j-card-place");
  });

  test("the account cannot wait", () => {
    expect(offers(asked("first", "save", { account: null }), SAVE.later)).toBe(true);
    expect(offers(asked("agentLater", "save", { account: null }), SAVE.later)).toBe(false);
    expect(offers(asked("own", "save", { account: null }), SAVE.later)).toBe(false);
  });

  test("the review says what the Charter leaves open", () => {
    const html = asked("agentLater", "review");
    expect(html).toContain(REVIEW.charterNoAgent);
    expect(html).toContain(REVIEW.noAgent);
    expect(html).toContain(PATH.steps.yourCompany);
    expect(asked("first", "review")).not.toContain(REVIEW.charterNoAgent);
  });

  test("nothing connects during the wait", () => {
    const html = asked("agentLater", "wait");
    expect(html).not.toContain(WAIT.get);
    expect(html).not.toContain("j-connect");
    expect(button(html)).toBe(NAV.toCompany);
    expect(html).toContain(WAIT.form.title);
  });

  test("it ends filed, with one thing to do and nothing that says live", () => {
    const html = seen("agentLater", "filed");
    for (const says of [FILED.place, FILED.note, FILED.later, SAMPLE.filingNumber])
      expect(html).toContain(says);
    expect(button(html)).toBe(FILED.add);
    expect(html).not.toContain('data-closed="true"');
    expect(html).not.toContain(`>${CARD.status.live}<`);
  });
});

describe("a company the founder has", () => {
  test("asks for its name, its number and a document, and says what we do with them", () => {
    const html = asked("own", "ownCompany");
    for (const says of [OWN.name, OWN.number, OWN.proof.title, OWN.proof.choose])
      expect(html).toContain(says);
    expect(locked(html)).toBe(true);
    const given = asked("own", "ownCompany", { ownCompany: SAMPLE.ownCompany, proofGiven: true });
    expect(given).toContain(OWN.proof.givenNote);
    expect(locked(given)).toBe(false);
  });

  test("a wrong name and a wrong number say why under the field", () => {
    const wrong = (name: string, number: string) =>
      asked("own", "ownCompany", { ownCompany: { name, number } });
    expect(count(wrong("Atlas / Freight", "1234"), /class="j-problem"/g)).toBe(1);
    expect(wrong("Atlas LLC", "12_34")).toContain(LOCKS.ownCompany.numberCharacter);
    expect(count(wrong("", ""), /class="j-problem"/g)).toBe(0);
  });

  test("the checks are for us only: nothing is filed with what they say", () => {
    const html = asked("own", "reach");
    expect(html).toContain(SEEN_BY_US);
    expect(asked("first", "reach")).not.toContain(SEEN_BY_US);
  });

  test("the review has two texts, signs instead of paying, and says when it is paid", () => {
    const html = asked("own", "review");
    expect(button(html)).toBe(DECLARE.go.faceId);
    expect(locked(html)).toBe(true);
    for (const says of [REVIEW.charter, DECLARE.title, DECLARE.priceNote]) expect(html).toContain(says);
    expect(html).not.toContain(REVIEW.method);
    // Two texts, two buttons that can be told apart.
    expect(count(html, new RegExp(`>${REVIEW.open}</button>`, "g"))).toBe(1);
    expect(offers(html, DECLARE.open)).toBe(true);
  });

  test("our check says who it is on, and its three stops", () => {
    const html = asked("own", "ourCheck");
    expect(kinds(html)).toEqual(["done", "now", "next"]);
    expect(html).toContain(LOCKS.ourCheck);
    expect(offers(html, PREVIEW.accepts)).toBe(true);
    const accepted = asked("own", "ourCheck", { ourCheck: "accepted" });
    expect(kinds(accepted)).toEqual(["done", "done", "done"]);
    expect(offers(accepted, PREVIEW.accepts)).toBe(false);
    expect(locked(accepted)).toBe(false);
  });

  test.each(REFUSED_FOR)("a refusal for %s says why, and offers both ways on", (refusedFor) => {
    const html = asked("own", "ourCheck", { ourCheck: "refused", refusedFor });
    expect(kinds(html)).toEqual(["done", "stopped", "next"]);
    expect(html).toContain(OUR_CHECK.why[refusedFor].lead);
    expect(button(html)).toBe(OUR_CHECK.correct);
    expect(offers(html, OUR_CHECK.instead)).toBe(true);
    // The reason is over the answers while they are corrected.
    expect(asked("own", "ownCompany", { refusedFor })).toContain(OUR_CHECK.why[refusedFor].note);
  });

  test("the payment and its receipt name no filing", () => {
    expect(asked("own", "checkout")).toContain(CHECKOUT.itemOwn);
    const receipt = asked("own", "receipt");
    expect(receipt).toContain(RECEIPT.stepsOwn(SAMPLE.agentName)[1].lead);
    expect(receipt).not.toContain(CHECKOUT.item);
    expect(button(receipt)).toBe(NAV.toConnect(SAMPLE.agentName));
  });

  test("the agent connects with no filing on the screen, and the last list says accepted", () => {
    const html = asked("own", "connect");
    expect(button(html)).toBe(WAIT.get);
    expect(kinds(html)).toEqual([]);
    expect(asked("own", "sign")).toContain(SIGN.list.accepted);
  });
});

describe("a founder who has been here before", () => {
  test("what comes next leaves out the checks and the kit", () => {
    const built = (way: WayThrough) => asked(way, "built");
    const steps = (way: WayThrough) => BUILT.steps.filter(({ lead }) => built(way).includes(lead));
    expect(steps("first")).toHaveLength(3);
    expect(steps("moreCompany")).toEqual([BUILT.steps[2]]);
  });

  test("one more agent says which company it goes into, and names its own price", () => {
    const html = seen("moreAgent", "name");
    expect(html).toContain(SAMPLE_COMPANY.name);
    expect(html).toContain(CARD.price.agent);
    expect(html).not.toContain(CARD.price.new);
  });

  test("the map shows the agents that were there, and the next open place", () => {
    const html = seen("moreAgent", "live");
    expect(html).toContain(`aria-label="${LIVE.others}"`);
    expect(offers(html, LIVE.addAgent)).toBe(true);
    expect(offers(html, LIVE.addCompany)).toBe(true);
    expect(seen("first", "live")).not.toContain(`aria-label="${LIVE.others}"`);
  });
});

describe("Wyoming and the three names", () => {
  const refused = { filing: "refused", refusedNames: SAMPLE.companyNames, companyNames: ["", "", ""] } as const;

  test("a name that is not the first says so, on the wait and before the approval", () => {
    const second = { filing: "filed", filedName: "Atlas Shipping Desk DAO LLC" } as const;
    expect(asked("first", "wait", second)).toContain(WAIT.otherName(1));
    expect(asked("first", "sign", second)).toContain(WAIT.otherName(1));
    // The first choice needs no word.
    for (const at of [1, 2]) expect(asked("first", "sign")).not.toContain(WAIT.otherName(at));
  });

  test("refused, the wait has one thing to do, and shows what was refused", () => {
    const html = asked("first", "wait", refused);
    expect(kinds(html)).toEqual(["done", "stopped", "next", "next"]);
    expect(count(html, /<s>/g)).toBe(3);
    expect(button(html)).toBe(WAIT.giveNames);
    expect(html).not.toContain(WAIT.get);
  });

  test("the new names go straight to Wyoming, with no price on the way", () => {
    const html = asked("first", "companyName", { ...journeyAt("wait"), ...refused, screen: "companyName" });
    expect(html).toContain(QUESTIONS.companyName.title({ agent: "", company: "", way: "agentFirst", own: false, refused: true }));
    expect(button(html)).toBe(COMPANY.sendNames);
    expect(locked(html)).toBe(true);
  });
});
