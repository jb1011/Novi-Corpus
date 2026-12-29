/** What the browser keeps, what the sample server does, and where the page exists. */
import { describe, expect, test } from "vitest";
import { journeyIsOpen } from "@/lib/journey/gate";
import { SAMPLE, SAMPLE_WALLETS, journeyAt } from "@/lib/journey/samples";
import { createSampleServer } from "@/lib/journey/sampleServer";
import { draftOf } from "@/lib/journey/server";
import { fullFromShort } from "@/lib/journey/permissions";
import { shortAddress } from "@/lib/journey/wallets";
import { SCREENS, newJourney } from "@/lib/journey/state";
import { KEPT, fromKept, readSaved, toKept } from "@/lib/journey/storage";

describe("what the browser keeps", () => {
  test("a founder who reloads finds every screen as they left it", () => {
    for (const screen of SCREENS) {
      const state = journeyAt(screen);
      expect(fromKept(toKept(state)), screen).toEqual(state);
    }
  });

  test("the full form is kept as it was left, half typed or not", () => {
    const state = journeyAt("save");
    const full = { ...fullFromShort(state.permissions), ends: "date" as const, endsOn: "2027-6-" };
    const typed = { ...state, permissions: { ...state.permissions, full } };
    expect(fromKept(toKept(typed))?.permissions).toEqual(typed.permissions);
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
      having({ account: { way: "wallet", keptOn: null } }),
      having({ permissions: { ...good.kept.permissions, full: { acts: {} } } }),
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
    expect(await server.signIn({ way: "faceId", invitation: " " })).toEqual({ kind: "notInvited" });
    expect(await server.signIn({ way: "faceId", invitation: SAMPLE.invitation })).toEqual({
      kind: "signedIn",
      account: SAMPLE.account,
    });
    const signs = SAMPLE_WALLETS.map(({ address }) => server.signIn({ way: "wallet", address }));
    expect((await Promise.all(signs)).map(({ kind }) => kind)).toEqual([
      "signedIn",
      "signedIn",
      "notInvited",
    ]);
  });

  test("a sign-in can be kept on one device only, refused, or closed", async () => {
    const { server, controls } = make();
    const signIn = () => server.signIn({ way: "faceId", invitation: SAMPLE.invitation });
    controls.setNextSignIn("oneDevice");
    expect(await signIn()).toEqual({
      kind: "signedIn",
      account: { way: "faceId", keptOn: "thisDevice", address: null },
    });
    controls.setNextSignIn("notInvited");
    expect(await signIn()).toEqual({ kind: "notInvited" });
    controls.setNextSignIn("cancelled");
    expect(await signIn()).toEqual({ kind: "cancelled" });
  });

  test("the browser's wallets give an address, or nothing", async () => {
    const { wallets } = make();
    expect(wallets.list()).toHaveLength(SAMPLE_WALLETS.length);
    expect(await wallets.connect(wallets.list()[0].id)).toBe(SAMPLE_WALLETS[0].address);
    expect(await wallets.connect("none")).toBeNull();
    expect(shortAddress(SAMPLE_WALLETS[0].address)).toBe("0x0000...1a1e");
  });

  test("Wyoming files the name the founder saved", async () => {
    const { server, controls } = make();
    await server.saveDraft(draftOf({ ...journeyAt("built"), companyNames: ["North Star", "B", "C"] }));
    controls.wyomingFiles();
    expect((await server.readFiling()).name).toBe("North Star DAO LLC");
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
