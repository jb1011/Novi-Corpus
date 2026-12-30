/** The other ways through: each one's order, what is open in it and when, and how a founder comes
 *  back to it. The orders are the ones that were decided. */
import { describe, expect, test } from "vitest";
import { ownCompanyProblem } from "@/lib/journey/company";
import { cardOf } from "@/lib/journey/card";
import { lockOf } from "@/lib/journey/locks";
import { sampleCharter, LATER } from "@/lib/journey/sampleCharter";
import {
  SAMPLE,
  SAMPLE_COMPANY,
  WAYS_THROUGH,
  journeyAt,
  sampleAnswer,
  sampleReturn,
  startOf,
  wayThrough,
  type WayThrough,
} from "@/lib/journey/samples";
import { RETURNS, createSampleServer } from "@/lib/journey/sampleServer";
import { sampleWalk } from "@/lib/journey/sampleWalk";
import { draftOf } from "@/lib/journey/server";
import {
  CHECKS,
  REFUSED_FOR,
  applyEvent,
  newJourney,
  type JourneyEvent,
  type JourneyState,
  type Screen,
} from "@/lib/journey/state";
import {
  advance,
  canOpen,
  filedChoice,
  filingOf,
  goNext,
  goTo,
  isDone,
  landing,
  openScreen,
  pathOf,
  previousScreen,
  screensOf,
} from "@/lib/journey/steps";
import { fromKept, toKept } from "@/lib/journey/storage";
import { companyOf, oneMoreAgent, oneMoreCompany } from "@/lib/journey/ways";
import { LOCKS } from "@/lib/journey/words";
import { validateDeclaration } from "@/lib/legalBody/declaration";

const at = (way: WayThrough, screen: Screen): JourneyState => journeyAt(screen, startOf(way));
const after = (state: JourneyState, screen: Screen): JourneyState =>
  sampleAnswer(screen, state).reduce(advance, state);
const stepsIn = (state: JourneyState) => pathOf(state).flatMap(({ steps }) => steps);
const stepIn = (state: JourneyState, step: string) => stepsIn(state).find((s) => s.step === step)!;

const CHECKED: readonly Screen[] = [...CHECKS, "kit"];
const ORDERS: Record<Exclude<WayThrough, "first">, readonly Screen[]> = {
  agentLater: ["arrive", "companyName", "companyDoes", "save", ...CHECKED, "review", "checkout", "receipt", "wait", "filed"],
  own: ["arrive", "name", "does", "may", "save", "hasCompany", "ownCompany", "built", ...CHECKED, "review", "ourCheck", "checkout", "receipt", "connect", "sign", "live"],
  moreCompany: ["name", "does", "may", "hasCompany", "companyName", "companyDoes", "built", "review", "checkout", "receipt", "wait", "sign", "live"],
  moreAgent: ["name", "does", "may", "connect", "sign", "live"],
};

describe("every way", () => {
  test.each(Object.entries(ORDERS))("%s asks its questions in the decided order", (way, order) => {
    expect(screensOf(startOf(way as WayThrough))).toEqual(order);
  });

  test.each(WAYS_THROUGH)("%s: each question holds the founder until it is answered", (way) => {
    // The arrival asks nothing, the end of chapter one was answered by saving, and the receipt is
    // there to be read.
    const free: Screen[] = ["arrive", "built", "receipt", "live", "filed"];
    // The preview opens this way with the company question answered: it is what makes the way.
    if (way === "own") free.push("hasCompany");
    for (const screen of screensOf(startOf(way))) {
      const state = at(way, screen);
      expect(wayThrough(state), screen).toBe(way);
      expect(landing(state), screen).toBe(state);
      expect(fromKept(toKept(state)), screen).toEqual(state);
      if (free.includes(screen)) continue;
      expect(lockOf(state), screen).toMatch(/\.$/);
      expect(goNext(state), screen).toBe(state);
      expect(isDone(after(state, screen), screen), screen).toBe(true);
    }
  });

  test.each(WAYS_THROUGH)("%s: at its end every step that asks for something is done", (way) => {
    const end = at(way, screensOf(startOf(way)).at(-1)!);
    const left = stepsIn(end).filter(({ state }) => state.kind !== "done");
    expect(left.map(({ step }) => step)).toEqual(way === "agentLater" ? ["sign"] : []);
  });
});

describe("the agent comes later", () => {
  const start = goNext({ ...newJourney(), screen: "arrive" });
  const later = advance(start, { type: "way", value: "companyFirst" });

  test("is chosen on the first question, and can be taken back there", () => {
    expect([start.screen, later.screen]).toEqual(["name", "companyName"]);
    const typed = advance(later, { type: "companyNames", value: SAMPLE.companyNames });
    const back = advance(typed, { type: "way", value: "agentFirst" });
    expect(back.screen).toBe("name");
    // What was typed for the company is still there when they come to it.
    expect(back.companyNames).toEqual(SAMPLE.companyNames);
  });

  test("the path loses the agent, and keeps its last step for later", () => {
    expect(stepsIn(later).map(({ step }) => step)).toEqual(["yourCompany", "you", "kit", "pay", "filing", "sign"]);
    expect(stepIn(later, "sign")).toMatchObject({
      state: { kind: "notYet", after: "anAgent" },
      opens: null,
    });
  });

  test("the account cannot wait: everything after it needs one", () => {
    const save = applyEvent(at("agentLater", "save"), { type: "saveLater" });
    expect(goNext(save).screen).toBe("save");
  });

  test("the card is the company's, and it is filed without a seal", () => {
    const card = cardOf(at("agentLater", "filed"));
    expect([card.of, card.name, card.company?.name]).toEqual(["company", null, SAMPLE_COMPANY.name]);
    expect([card.status, card.foot, card.sealed, card.filled]).toEqual(["filed", "alone", false, false]);
  });

  test("its Charter says where the founder chooses later", () => {
    const text = (way: WayThrough) => sampleCharter(draftOf(at(way, "review")));
    expect(text("agentLater")).toContain(LATER);
    expect(text("first")).not.toContain(LATER);
  });

  test("no agent connects while Wyoming files", () => {
    const wait = at("agentLater", "wait");
    const answered: JourneyEvent = {
      type: "agentAnswered",
      wallet: SAMPLE.wallet,
      identityOwner: null,
      written: false,
    };
    expect(applyEvent(wait, answered)).toBe(wait);
    expect(goNext(after(wait, "wait")).screen).toBe("filed");
  });

  test("its agent is one more agent on that company, with nothing asked again", () => {
    const filed = at("agentLater", "filed");
    const adding = oneMoreAgent(filed, companyOf(filed));
    expect([adding.screen, wayThrough(adding)]).toEqual(["name", "moreAgent"]);
    expect([adding.filedName, adding.otherAgents, adding.kitKept]).toEqual([SAMPLE_COMPANY.name, [], true]);
  });
});

describe("a company the founder has", () => {
  const sent = after(at("own", "review"), "review");
  const accepted = advance(sent, { type: "ourCheck", result: "accepted" });
  const refusedFor = (why: (typeof REFUSED_FOR)[number]) =>
    advance(sent, { type: "ourCheck", result: "refused", why });

  test("signing the declaration sends it, closes what is before it, and waits on us", () => {
    expect([sent.screen, sent.ourCheck]).toEqual(["ourCheck", "sent"]);
    expect(stepIn(sent, "check").state).toEqual({ kind: "waiting", on: "novi" });
    for (const screen of ORDERS.own.slice(0, ORDERS.own.indexOf("ourCheck")))
      expect(canOpen(sent, screen), screen).toBe(false);
    expect(cardOf(sent).status).toBe("checking");
  });

  test("nothing can be paid before we accept it", () => {
    for (const state of [at("own", "review"), sent, ...REFUSED_FOR.map(refusedFor)])
      expect(canOpen(state, "checkout")).toBe(false);
    expect(goNext(accepted).screen).toBe("checkout");
    expect(accepted.paymentReference).toBeNull();
  });

  test("after the payment the agent connects, then the last approval", () => {
    const paid = after(goNext(accepted), "checkout");
    expect(paid.screen).toBe("receipt");
    // Nothing is filed for it: its name and number are the ones it has.
    expect([paid.filing, paid.filedName]).toEqual(["complete", SAMPLE.ownCompany.name]);
    const connect = goNext(paid);
    expect(connect.screen).toBe("connect");
    expect(stepIn(connect, "agentConnects").state).toEqual({ kind: "waiting", on: "agent" });
    expect(goNext(after(connect, "connect")).screen).toBe("sign");
  });

  test.each(REFUSED_FOR)("refused for %s, it is corrected and signed again, and nothing else", (why) => {
    const refused = refusedFor(why);
    expect(openScreen(refused)).toBe("ourCheck");
    expect(stepIn(refused, "check").state).toEqual({ kind: "todo", because: "ourCheck" });
    const correcting = advance(refused, { type: "corrects" });
    expect([correcting.screen, correcting.refusedFor]).toEqual(["ownCompany", why]);
    // Only a document that did not show enough has to be another one.
    expect(correcting.proofGiven).toBe(why !== "control_not_shown");
    const corrected = goNext(advance(correcting, { type: "proof", given: true }));
    expect(corrected.screen).toBe("review");
    expect(lockOf(corrected)).toBe(LOCKS.declaration);
    expect(after(corrected, "review").refusedFor).toBeNull();
  });

  test("refused, it can be a new company instead, with the checks and the kit kept", () => {
    const instead = advance(refusedFor("not_active"), { type: "formsInstead" });
    expect([instead.screen, wayThrough(instead)]).toEqual(["companyName", "first"]);
    expect(instead.ownCompany).toEqual({ name: "", number: "" });
    expect([instead.kitKept, instead.agentName]).toEqual([true, SAMPLE.agentName]);
  });

  test("the declaration is read again when the company or the account changes", () => {
    const read = [{ type: "charterRead" }, { type: "declarationRead" }] as const;
    const ready = read.reduce(advance, at("own", "review"));
    expect(lockOf(ready)).toBe(LOCKS.toSign);
    const other = applyEvent(ready, { type: "ownCompany", name: "Other LLC", number: "2020-1" });
    expect(lockOf(applyEvent(other, { type: "charterRead" }))).toBe(LOCKS.declaration);
    expect(applyEvent(ready, { type: "accountLeft" }).declarationReadOf).toBeNull();
  });

  test("its fields are taken and refused as the server's own rules do", () => {
    const names = ["Atlas Freight LLC", "A", "", "Ünal LLC", "A & B's (Co.), L-1 + LLC", "Atlas / Freight", "x".repeat(200), "x".repeat(201)];
    const numbers = ["2024-001234567", "123", "", "12_34", "9".repeat(32), "9".repeat(33)];
    const refusedByServer = (own: { name: string; number: string }) => {
      const problems = validateDeclaration(
        { companyName: own.name, filingNumber: own.number, declarantName: "Sam Sample", declarantTitle: "Member" },
        "production",
      );
      return problems.companyName !== undefined || problems.filingNumber !== undefined;
    };
    for (const name of names)
      for (const number of numbers)
        expect(ownCompanyProblem({ name, number }) !== null, `${name.slice(0, 30)} | ${number}`).toBe(
          refusedByServer({ name, number }),
        );
    // Copied from a document, it can hold spaces of another kind: they are put right.
    const copied = { name: "  Atlas\u00a0Freight  LLC ", number: "\u00a02024-1 " };
    const { ownCompany } = draftOf(applyEvent(at("own", "review"), { type: "ownCompany", ...copied }));
    expect(ownCompanyProblem(ownCompany!)).toBeNull();
    expect(refusedByServer(ownCompany!)).toBe(false);
  });
});

describe("a founder who has been here before", () => {
  test("one more company asks for no check and no kit, and for its own tax number", () => {
    const more = startOf("moreCompany");
    expect(stepIn(more, "you").state).toEqual({ kind: "done" });
    expect(stepIn(more, "kit").state).toEqual({ kind: "done" });
    const taxNumber = (was: JourneyState["taxNumber"]) =>
      oneMoreCompany({ account: SAMPLE.account, taxNumber: was }).taxNumber;
    expect((["given", "declined", "signed", "form"] as const).map(taxNumber)).toEqual(["asked", "asked", "form", "form"]);
  });

  test("one more company can be one they have, checked by us like the first", () => {
    const own = applyEvent(startOf("moreCompany"), { type: "companyKind", value: "existing" });
    expect(screensOf(own)).toEqual(["name", "does", "may", "hasCompany", "ownCompany", "built", "review", "ourCheck", "checkout", "receipt", "connect", "sign", "live"]);
  });

  test("one more company is filed under its own name, by a jump and by the fill button", async () => {
    const own = `${SAMPLE.secondCompanyNames[0]} DAO LLC`;
    expect(at("moreCompany", "live").filedName).toBe(own);
    let state = startOf("moreCompany");
    for (let i = 0; i < 24 && state.screen !== "live"; i++) {
      const { server, controls, approver } = createSampleServer(state, { wait: async () => {} });
      for await (const event of sampleWalk(state, server, controls, approver)) state = advance(state, event);
      if (isDone(state, state.screen)) state = goNext(state);
    }
    expect([state.screen, state.agentName, state.filedName]).toEqual(["live", SAMPLE.secondAgent.name, own]);
  });

  test("one more agent has two steps, and joins the agents that are there", () => {
    const more = startOf("moreAgent");
    expect(stepsIn(more).map(({ step }) => step)).toEqual(["agent", "sign"]);
    expect(goNext(after(at("moreAgent", "may"), "may")).screen).toBe("connect");
    expect(companyOf(at("moreAgent", "live")).agents).toEqual([SAMPLE.agentName, SAMPLE.secondAgent.name]);
  });

  test("an account that is there already skips what is done, wherever it signs in", () => {
    const known: JourneyEvent = { type: "signedIn", account: SAMPLE.account, known: true };
    const agent = advance(at("first", "save"), known);
    expect([agent.screen, agent.agentName]).toEqual(["hasCompany", SAMPLE.agentName]);
    expect(stepIn(agent, "you").state.kind).toBe("done");
    expect(advance(at("agentLater", "save"), known).screen).toBe("review");
  });
});

describe("coming back", () => {
  const quick = { wait: async () => {}, now: () => 0 };
  const found = async (what: (typeof RETURNS)[number]) => {
    const { server, controls } = createSampleServer(newJourney(), quick);
    controls.accountHas(what);
    return server.readMine();
  };

  test("a founder lands on the one step that is theirs to do", async () => {
    const lands: Partial<Record<(typeof RETURNS)[number], Screen>> = {
      draft: "person",
      names: "companyName",
      filed: "sign",
      accepted: "checkout",
      refused: "ourCheck",
    };
    for (const [what, screen] of Object.entries(lands)) {
      const { open } = await found(what as keyof typeof lands);
      expect(openScreen(open!), what).toBe(screen);
    }
  });

  test("with everything done there is nothing to land on, and their companies are there", async () => {
    expect(await found("done")).toEqual({ open: null, companies: [SAMPLE_COMPANY] });
    expect(sampleReturn("done").companies[0].agents).toEqual([SAMPLE.agentName]);
  });

  test("the sign-in opens from any screen but the last, and Back leads to the arrival", () => {
    const back = goTo(journeyAt("arrive"), "comeBack");
    expect(back.screen).toBe("comeBack");
    expect(previousScreen(back)).toBe("arrive");
    expect(canOpen(journeyAt("live"), "comeBack")).toBe(false);
  });

  test("an account that is not there says so, for Face ID and for a wallet", async () => {
    const { server, controls } = createSampleServer(newJourney(), quick);
    controls.setNextSignIn("notInvited");
    expect(await server.signBackIn({ way: "faceId" })).toEqual({ kind: "noAccount" });
    controls.setNextSignIn("cancelled");
    expect(await server.signBackIn({ way: "faceId" })).toEqual({ kind: "cancelled" });
    controls.setNextSignIn("works");
    expect(await server.signBackIn({ way: "wallet", address: "0x9" })).toEqual({ kind: "noAccount" });
  });
});

describe("Wyoming and the three names", () => {
  const wait = journeyAt("wait");
  const says = (stage: "refused" | "inProgress", refusedNames: readonly string[]) =>
    ({ type: "filing", stage, name: null, number: null, refusedNames }) as const;
  const refused = applyEvent(wait, says("refused", SAMPLE.companyNames));
  const others = ["Blue Harbor", "Blue Harbor Freight", "Harbor Desk"] as const;

  test("the second or the third can be the one that is filed", () => {
    const filed = (name: string) =>
      applyEvent(wait, { type: "filing", stage: "filed", name, number: "1", refusedNames: [] });
    expect(SAMPLE.companyNames.map((name) => filedChoice(filed(`${name} DAO LLC`)))).toEqual([0, 1, 2]);
    expect(filedChoice(wait)).toBeNull();
  });

  test("refused, the names are asked again and nothing else, though the company is paid for", () => {
    expect(openScreen(refused)).toBe("companyName");
    expect(refused.companyNames).toEqual(["", "", ""]);
    expect(refused.paymentReference).toBe(wait.paymentReference);
    expect(stepIn(refused, "company")).toMatchObject({
      state: { kind: "todo", because: "names" },
      opens: "companyName",
    });
    for (const screen of ["companyDoes", "review", "checkout"] as const)
      expect(canOpen(refused, screen), screen).toBe(false);
    expect(filingOf(refused).map(({ kind }) => kind)).toEqual(["done", "stopped", "next", "next"]);
  });

  test("a name that was refused is not taken again, however it is spelled", () => {
    const again = applyEvent(refused, {
      type: "companyNames",
      value: [others[0], ` ${SAMPLE.companyNames[1].toUpperCase()} `, others[2]],
    });
    expect(lockOf({ ...again, screen: "companyName" })).toBe(LOCKS.companyName.refused(1));
  });

  test("three others go to Wyoming with no second payment, and can be refused as well", () => {
    const named = applyEvent(refused, { type: "companyNames", value: others });
    const sent = advance({ ...named, screen: "companyName" }, { type: "namesSent" });
    expect([sent.screen, sent.filing, sent.paymentReference]).toEqual(["wait", "inProgress", wait.paymentReference]);
    // What the server said of the first three, read once more, is old.
    expect(applyEvent(sent, says("refused", SAMPLE.companyNames))).toBe(sent);
    const twice = applyEvent(sent, says("refused", [...SAMPLE.companyNames, ...others]));
    expect([twice.filing, twice.refusedNames.length]).toEqual(["refused", 6]);
  });

  test("the agent that connected in the meantime stays connected", () => {
    const connected = after(journeyAt("connect", wait), "connect");
    const state = applyEvent({ ...connected, filing: "inProgress" }, says("refused", SAMPLE.companyNames));
    expect(state.walletWritten).toBe(true);
  });
});
