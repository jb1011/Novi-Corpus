/** What the browser keeps, what the sample server does, and where the page exists. */
import { describe, expect, test } from "vitest";
import { journeyIsOpen } from "@/lib/journey/gate";
import { SAMPLE, journeyAt } from "@/lib/journey/samples";
import { createSampleServer } from "@/lib/journey/sampleServer";
import { SCREENS, newJourney } from "@/lib/journey/state";
import { KEPT, fromKept, readSaved, toKept } from "@/lib/journey/storage";

describe("what the browser keeps", () => {
  test("a founder who reloads finds every screen as they left it", () => {
    for (const screen of SCREENS) {
      const state = journeyAt(screen);
      expect(fromKept(toKept(state)), screen).toEqual(state);
    }
  });

  test("no personal field and no word of the kit is on the list, or in the state at all", () => {
    const personal = /email|phone|address|social|ssn|person?alName|founder|document|birth|word|seed|phrase|invitation/i;
    expect(KEPT.filter((field) => personal.test(field))).toEqual([]);
    expect(Object.keys(newJourney()).filter((field) => personal.test(field))).toEqual([]);
    expect([...KEPT].sort()).toEqual(Object.keys(newJourney()).sort());
  });

  test("a field that is not on the list is not saved", () => {
    const withMore = { ...journeyAt("reach"), email: "someone@example.com" };
    expect(toKept(withMore)).not.toContain("example.com");
  });

  test("anything this version did not write is no journey", () => {
    const good = JSON.parse(toKept(journeyAt("kit")));
    const having = (kept: object) => JSON.stringify({ ...good, kept: { ...good.kept, ...kept } });
    expect(fromKept(having({}))).not.toBeNull();
    for (const broken of [
      null,
      "",
      "{",
      "[]",
      JSON.stringify({ ...good, version: 0 }),
      having({ screen: "moon" }),
      having({ companyNames: ["one"] }),
      having({ checks: { person: "yes" } }),
      having({ permissions: { acts: {} } }),
      having({ account: { way: "email" } }),
      having({ live: "true" }),
      having({ filing: "toString" }),
    ])
      expect(fromKept(broken), String(broken)).toBeNull();
  });

  test("where there is no browser there is nothing saved, and no error", () => {
    expect(readSaved()).toBeNull();
  });
});

describe("the sample server", () => {
  const make = (state = newJourney()) =>
    createSampleServer(state, { wait: async () => {}, now: () => 1_000 });

  test("a Face ID founder needs an invitation; a wallet of one's own types none", async () => {
    const { server } = make();
    expect(await server.signIn("faceId", " ")).toEqual({ kind: "notInvited" });
    expect((await server.signIn("faceId", SAMPLE.invitation)).kind).toBe("signedIn");
    expect((await server.signIn("wallet", "")).kind).toBe("signedIn");
  });

  test("a check passes or fails as the preview was told, one check at a time", async () => {
    const { server, controls } = make();
    expect(await server.readCheck("person")).toBe("running");
    controls.setNextCheck(false);
    await server.startCheck("person");
    controls.setNextCheck(true);
    expect(await server.readCheck("person")).toBe("failed");
    await server.startCheck("person");
    expect(await server.readCheck("person")).toBe("passed");
  });

  test("Wyoming and the agent move only when somebody makes them", async () => {
    const { server, controls } = make(journeyAt("wait"));
    expect((await server.readFiling()).stage).not.toBe("filed");
    expect(await server.readAgentAnswer()).toBeNull();
    controls.wyomingFiles();
    controls.agentAnswers();
    expect(await server.readFiling()).toEqual({
      stage: "filed",
      name: "Atlas Freight DAO LLC",
      number: SAMPLE.filingNumber,
    });
    expect(await server.readAgentAnswer()).toEqual({ wallet: SAMPLE.wallet });
  });

  test("a failed payment files nothing", async () => {
    const { server, controls } = make(journeyAt("checkout"));
    controls.setNextPayment(false);
    const { checkout } = await server.openCheckout("card");
    expect(await server.readPayment(checkout)).toEqual({ kind: "failed" });
    expect((await server.readFiling()).stage).toBe("none");
  });

  test("the approval goes through its four stages before it is live", async () => {
    const { server } = make(journeyAt("sign"));
    await server.startApproval();
    const stages = [];
    for (let i = 0; i < 6; i++) stages.push(await server.readApproval());
    expect(stages).toEqual(["adopting", "linking", "creating", "pointing", "live", "live"]);
  });

  test("the agent's code runs out when the page says it does", async () => {
    expect((await make().server.issueAgentCode()).expiresAt).toBe(1_000 + 15 * 60_000);
  });
});

test("the journey does not exist on the public site", () => {
  expect(journeyIsOpen("production")).toBe(false);
  expect([undefined, "preview", "development"].map(journeyIsOpen)).toEqual([true, true, true]);
});
