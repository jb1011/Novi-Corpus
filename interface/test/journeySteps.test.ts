/** The journey's path: the order, what is open, what is locked and why, and where a founder who
 *  comes back lands. */
import { describe, expect, test } from "vitest";
import { lockOf } from "@/lib/journey/locks";
import { journeyAt, sampleAnswer, typedBefore } from "@/lib/journey/samples";
import {
  SCREENS,
  applyEvent,
  newJourney,
  type FilingStage,
  type JourneyState,
  type Screen,
} from "@/lib/journey/state";
import {
  canOpen,
  chapterOf,
  filingOf,
  goNext,
  goTo,
  isDone,
  isStill,
  landing,
  openScreen,
  pathOf,
  placeInStep,
  previousScreen,
  screensOf,
} from "@/lib/journey/steps";
import { LOCKS } from "@/lib/journey/words";

const after = (state: JourneyState, screen: Screen): JourneyState =>
  sampleAnswer(screen, state).reduce(applyEvent, state);
/** The main path, as it is decided. */
const MAIN: readonly Screen[] = [
  "arrive",
  "name",
  "does",
  "may",
  "save",
  "hasCompany",
  "companyName",
  "companyDoes",
  "built",
  "person",
  "residence",
  "identity",
  "reach",
  "kit",
  "review",
  "checkout",
  "receipt",
  "wait",
  "sign",
  "live",
];
/** What Wyoming says, with no name refused. */
const files = (stage: FilingStage, name: string | null = "X", number: string | null = "1") =>
  ({ type: "filing", stage, name, number, refusedNames: [] }) as const;
const stepIn = (state: JourneyState, step: string) =>
  pathOf(state)
    .flatMap(({ steps }) => steps)
    .find((s) => s.step === step)!;

describe("the main line", () => {
  test("goes from the arrival to the end, one answer at a time, in the decided order", () => {
    let state = newJourney();
    const seen: Screen[] = [];
    for (let i = 0; i < MAIN.length; i++) {
      seen.push(state.screen);
      state = goNext(after(state, state.screen));
    }
    expect(seen).toEqual(MAIN);
    expect(screensOf(newJourney())).toEqual(MAIN);
    expect(state.screen).toBe("live");
  });

  test("every screen that asks for something is locked with a reason until it is answered", () => {
    const free: Screen[] = ["arrive", "receipt", "live"];
    // The end of chapter one is open once the account is made, which the save screen did.
    const saved: Screen[] = ["built"];
    for (const screen of MAIN) {
      const state = journeyAt(screen);
      if (free.includes(screen) || saved.includes(screen)) {
        expect(lockOf(state), screen).toBeNull();
        continue;
      }
      expect(lockOf(state), screen).toMatch(/\.$/);
      expect(goNext(state).screen, screen).toBe(screen);
      expect(lockOf(after(state, screen)), screen).toBeNull();
    }
  });

  test("a name of spaces is no name", () => {
    const state = applyEvent({ ...newJourney(), screen: "name" }, { type: "agentName", value: "  " });
    expect(lockOf(state)).toBe(LOCKS.name);
  });
});

describe("saving", () => {
  test("Later opens the company, and holds only until the end of chapter one", () => {
    const save = applyEvent(journeyAt("save"), { type: "saveLater" });
    expect(goNext(save).screen).toBe("hasCompany");
    const built = { ...applyEvent({ ...journeyAt("built"), account: null }, { type: "saveLater" }) };
    expect(lockOf(built)).toBe(LOCKS.built);
    expect(canOpen(built, "person")).toBe(false);
    expect(stepIn(built, "you").state).toEqual({ kind: "notYet", after: "save" });
    expect(goNext(after(built, "built")).screen).toBe("person");
  });
});

describe("the sign-in", () => {
  test("another address makes another account, and another kit", () => {
    const kept = after(journeyAt("kit"), "kit");
    const left = applyEvent(kept, { type: "accountLeft" });
    expect([left.account, left.kitKept]).toEqual([null, false]);
    expect(canOpen(left, "person")).toBe(false);
    const paid = after(journeyAt("checkout"), "checkout");
    expect(applyEvent(paid, { type: "accountLeft" })).toBe(paid);
  });
});

describe("the company step", () => {
  test("one the founder has already takes them to it, once they have an account", () => {
    const asked = { ...journeyAt("hasCompany"), account: null, saveLater: true };
    const state = applyEvent(asked, { type: "companyKind", value: "existing" });
    expect(lockOf(state)).toBe(LOCKS.built);
    expect(goNext(state).screen).toBe("hasCompany");
    expect(goNext(after(state, "save")).screen).toBe("ownCompany");
  });

  test("the purpose starts from what the agent does, until the founder writes their own", () => {
    const names = after(journeyAt("companyName"), "companyName");
    const arrived = goNext({ ...names, agentDoes: " Sells maps " });
    expect(arrived.companyPurpose).toBe("Sells maps");
    const own = applyEvent(arrived, { type: "companyDoes", purpose: "Maps", industry: "" });
    expect(goNext(goTo(own, "companyName")).companyPurpose).toBe("Maps");
  });

  test("a jump keeps what was typed before the screen, and nothing after it", () => {
    const typed = { ...journeyAt("live"), agentName: "Mercury", companyPurpose: "Maps" };
    const jumped = typedBefore("companyName", typed);
    expect([jumped.agentName, jumped.companyPurpose]).toEqual(["Mercury", ""]);
    expect(jumped.paymentReference).toBeNull();
    expect(typedBefore("may", typed).permissions).toEqual(newJourney().permissions);
  });
});

describe("what the agent may do", () => {
  test("the reason names the act that holds the founder", () => {
    const state = after(journeyAt("may"), "may");
    const { acts } = state.permissions;
    const wrong = {
      ...state,
      permissions: { ...state.permissions, acts: { ...acts, buy: { ...acts.buy, perAct: "" } } },
    };
    expect(lockOf(wrong)).toBe("Buy: give the amount per act, in whole US dollars.");
  });

  test("one limit changed after the reading is another Charter", () => {
    const read = after(journeyAt("review"), "review");
    const { acts } = read.permissions;
    const value = { ...read.permissions, acts: { ...acts, buy: { ...acts.buy, perAct: "301" } } };
    expect(lockOf(applyEvent(read, { type: "permissions", value }))).toBe(LOCKS.charterChanged);
    // The same amount typed in another way is the same amount.
    const same = { ...acts, issueInvoice: { ...acts.issueInvoice, perAct: "5,000" } };
    const again = { ...read.permissions, acts: same };
    expect(lockOf(applyEvent(read, { type: "permissions", value: again }))).toBeNull();
  });
});

describe("the Charter", () => {
  test("an answer changed after the reading asks for another reading", () => {
    const read = after(journeyAt("review"), "review");
    expect(canOpen(read, "checkout")).toBe(true);
    const changed = applyEvent(read, { type: "agentDoes", value: "Sells maps" });
    expect(lockOf(changed)).toBe(LOCKS.charterChanged);
    expect(canOpen(changed, "checkout")).toBe(false);
    expect(lockOf(applyEvent(changed, { type: "charterRead" }))).toBeNull();
  });
});

const answer = (wallet: string, identityOwner: string | null = null) =>
  ({ type: "agentAnswered", wallet, identityOwner, written: identityOwner !== null }) as const;

describe("the payment", () => {
  test("closes everything before it", () => {
    const paid = after(journeyAt("checkout"), "checkout");
    for (const screen of MAIN.slice(0, MAIN.indexOf("receipt")))
      expect(canOpen(paid, screen), screen).toBe(false);
    expect(goNext(paid).screen).toBe("receipt");
    expect(goTo(paid, "kit")).toBe(paid);
  });

  test("nothing is filed and no agent answers before it", () => {
    const state = journeyAt("review");
    const filed = applyEvent(state, files("filed"));
    expect(filed).toBe(state);
    expect(applyEvent(state, answer("0x1"))).toBe(state);
  });

  test("a failed payment leaves the founder on the payment", () => {
    const state = journeyAt("checkout");
    expect(goNext(state).screen).toBe("checkout");
    expect(openScreen(state)).toBe("checkout");
  });
});

describe("the wait", () => {
  const waiting = journeyAt("wait");
  const answered = applyEvent(waiting, answer("0x1"));
  const written = applyEvent(answered, { type: "walletWritten" });
  const filed = applyEvent(written, files("filed"));

  test("says who it is on", () => {
    expect(stepIn(waiting, "connect").state).toEqual({ kind: "waiting", on: "agent" });
    expect(stepIn(answered, "connect").state).toEqual({ kind: "waiting", on: "you" });
    expect(stepIn(written, "connect").state).toEqual({ kind: "waiting", on: "wyoming" });
    expect(stepIn(filed, "connect").state).toEqual({ kind: "done" });
  });

  test("needs both the filing and the agent, in either order", () => {
    expect(canOpen(written, "sign")).toBe(false);
    const filedFirst = applyEvent(waiting, files("filed"));
    expect(canOpen(filedFirst, "sign")).toBe(false);
    expect(canOpen(filed, "sign")).toBe(true);
  });

  test("a stage never goes back, and the same reading twice changes nothing", () => {
    const back = applyEvent(filed, files("inProgress", null, null));
    expect(back).toBe(filed);
    expect(applyEvent(answered, answer("0x1"))).toBe(answered);
  });

  test("another wallet from the agent asks for another approval", () => {
    const again = applyEvent(written, answer("0x2"));
    expect(again.walletWritten).toBe(false);
  });
});

describe("the filing as it is drawn", () => {
  const kinds = (filing: FilingStage) =>
    filingOf({ ...journeyAt("wait"), filing }).map(({ stage, kind }) => `${stage} ${kind}`);

  test("shows the server's four stages, and one of them at work at most", () => {
    expect(kinds("paid")).toEqual(["paid done", "inProgress next", "filed next", "complete next"]);
    expect(kinds("inProgress")).toEqual(["paid done", "inProgress now", "filed next", "complete next"]);
    expect(kinds("filed")).toEqual(["paid done", "inProgress done", "filed done", "complete next"]);
    expect(kinds("complete").every((stage) => stage.endsWith("done"))).toBe(true);
  });
});

describe("the end", () => {
  test("an identity the agent brings needs no approval of its wallet", () => {
    const brought = applyEvent(journeyAt("wait"), answer("0x1", "0x9"));
    expect([brought.identityOwner, brought.walletWritten]).toEqual(["0x9", true]);
    const own = applyEvent(brought, answer("0x1"));
    expect([own.identityOwner, own.walletWritten]).toEqual([null, false]);
  });

  test("the wallet that is paid is declared once the legal body is live", () => {
    const sign = journeyAt("sign");
    expect(applyEvent(sign, { type: "paidTo", wallet: "0x3" })).toBe(sign);
    expect(applyEvent(journeyAt("live"), { type: "paidTo", wallet: "0x3" }).paidTo).toBe("0x3");
  });
});

describe("the path", () => {
  test("three chapters, seven steps, and only the open step can be opened at the start", () => {
    const path = pathOf({ ...newJourney(), screen: "name" });
    expect(path.map(({ steps }) => steps.length)).toEqual([2, 3, 2]);
    const steps = path.flatMap((chapter) => chapter.steps);
    expect(steps.filter(({ opens }) => opens !== null).map(({ step }) => step)).toEqual(["agent"]);
    expect(steps.filter(({ current }) => current).map(({ step }) => step)).toEqual(["agent"]);
    expect(steps[1].state).toEqual({ kind: "notYet", after: "agent" });
  });

  test("a step fills by the share of its questions that are answered", () => {
    expect(stepIn(journeyAt("may"), "agent").share).toBe(0.5);
    expect(stepIn(journeyAt("hasCompany"), "agent").share).toBe(1);
  });

  test("a finished journey is done from end to end, and opens nothing but its end", () => {
    const live = journeyAt("live");
    expect(pathOf(live).map(({ done, steps }) => done === steps.length)).toEqual([true, true, true]);
    expect(MAIN.filter((screen) => canOpen(live, screen))).toEqual(["live"]);
  });

  test("Back is offered where the screen before can still be opened", () => {
    expect(previousScreen(newJourney())).toBeNull();
    expect(previousScreen(journeyAt("does"))).toBe("name");
    expect(previousScreen(journeyAt("receipt"))).toBeNull();
    expect(previousScreen(journeyAt("sign"))).toBe("wait");
  });

  test("a founder who comes back lands where they were, or on their open step", () => {
    expect(landing(journeyAt("kit")).screen).toBe("kit");
    expect(landing({ ...newJourney(), screen: "sign" }).screen).toBe("name");
    expect(landing({ ...journeyAt("wait"), screen: "kit" }).screen).toBe("wait");
  });

  test("the places inside a step, and the chapter of each screen", () => {
    expect(placeInStep(journeyAt("may"))).toEqual({ at: 3, of: 4 });
    expect(placeInStep(journeyAt("kit"))).toBeNull();
    expect(placeInStep(journeyAt("built"))).toBeNull();
    expect((["arrive", "kit", "live"] as const).map((screen) => chapterOf(journeyAt(screen)))).toEqual([
      "build",
      "official",
      "life",
    ]);
  });

  test("nothing moves on the review, the payment and the signature, and only there", () => {
    expect(SCREENS.filter(isStill)).toEqual(["review", "checkout", "sign"]);
  });

  test("a sample opened on any screen is a state the founder can be in", () => {
    for (const screen of SCREENS) {
      const state = journeyAt(screen);
      expect(landing(state).screen, screen).toBe(screen);
      expect(isDone(state, "arrive")).toBe(true);
    }
  });
});
