/** What the browser keeps, what the sample server does, and where the page exists. */
import { describe, expect, test } from "vitest";
import { journeyIsOpen } from "@/lib/journey/gate";
import { SAMPLE, SAMPLE_WALLETS, journeyAt } from "@/lib/journey/samples";
import { createSampleServer } from "@/lib/journey/sampleServer";
import { draftOf } from "@/lib/journey/server";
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

  test("the limits are kept as they were left, half typed or not", () => {
    const state = journeyAt("save");
    const { acts } = state.permissions;
    const half = { acts: { ...acts, pay: { ...acts.buy, perAct: "12," } }, endsOn: "2027-6-" };
    const typed = {
      ...state,
      permissions: { ...state.permissions, ...half, ends: "date" as const },
    };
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
      having({ permissions: { ...good.kept.permissions, ends: "moon" } }),
      having({ permissions: { ...good.kept.permissions, heavyActs: {} } }),
      having({ live: "true" }),
      having({ filing: "toString" }),
      having({ payMethod: "cash" }),
      having({ way: "sideways" }),
      having({ ourCheck: "maybe" }),
      having({ refusedFor: "toString" }),
      having({ refusedNames: [1] }),
      having({ otherAgents: "Atlas" }),
      having({ ownCompany: { name: "Atlas" } }),
      having({ proofGiven: "yes" }),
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
      known: false,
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
      known: false,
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

  test("suggests addresses that go on from what is typed, in the country that was chosen", async () => {
    const { server, controls } = make();
    const spain = { country: "ESP", region: null };
    const found = await server.suggestAddresses("  quiet   lane ", spain);
    expect(found.map(({ street }) => street)[0]).toBe("Quiet lane 1");
    expect(found.every(({ rest }) => /Sample/.test(rest)), "no real town").toBe(true);
    expect(await server.readAddress(found[1].id)).toMatchObject({
      street: "Quiet lane 12",
      city: "Sample City",
      place: spain,
    });
    const texas = { country: "USA", region: "TX" };
    const [first] = await server.suggestAddresses("12 quiet lane", texas);
    expect([first.street, first.rest]).toEqual(["12 quiet lane", "Sampletown, Texas 00001"]);
    expect(await server.suggestAddresses("1234", texas)).toEqual([]);
    controls.setAddresses(false);
    await expect(server.suggestAddresses("quiet lane", spain)).rejects.toThrow();
  });

  test("Wyoming files the name the founder saved", async () => {
    const { server, controls } = make();
    await server.saveDraft(draftOf({ ...journeyAt("built"), companyNames: ["North Star", "B", "C"] }));
    controls.wyomingFiles();
    expect((await server.readFiling()).name).toBe("North Star DAO LLC");
  });

  test("a check passes or fails as the preview was told, one check at a time", async () => {
    const { server, controls } = make();
    controls.checkAnswers("person");
    expect(await server.readCheck("person"), "nobody asked for it").toBe("running");
    await server.askPerson();
    expect(await server.readCheck("person")).toBe("running");
    controls.setNextCheck(false);
    controls.checkAnswers("person");
    expect(await server.readCheck("person")).toBe("failed");
    controls.setNextCheck(true);
    await server.askPerson();
    controls.checkAnswers("person");
    expect(await server.readCheck("person")).toBe("passed");
    expect(await server.readCheck("identity")).toBe("running");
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
      refusedNames: [],
    });
    expect(await server.readAgentAnswer()).toEqual({
      wallet: SAMPLE.wallet,
      identityOwner: null,
      written: false,
      expiresAt: 1_000 + 270_000,
    });
  });

  test("a payment that does not go through says why, and files nothing", async () => {
    const { server, wallets, controls } = make(journeyAt("checkout"));
    for (const [how, card, usdc] of [
      ["refused", "refused", "funds"],
      ["late", "late", "late"],
    ] as const) {
      controls.setNextPayment(how);
      const byCard = (await server.openCheckout("card")).checkout;
      expect(await server.readPayment(byCard)).toEqual({ kind: "running" });
      controls.cardPays(true);
      expect(await server.readPayment(byCard)).toEqual({ kind: "failed", why: card });
      const inUsdc = (await server.openCheckout("usdc")).checkout;
      expect(await wallets.pay("one", inUsdc)).toBe(true);
      expect(await server.readPayment(inUsdc)).toEqual({ kind: "failed", why: usdc });
    }
    const left = (await server.openCheckout("card")).checkout;
    controls.cardPays(false);
    expect(await server.readPayment(left)).toEqual({ kind: "failed", why: "closed" });
    controls.setNextPayment("closed");
    expect(await wallets.pay("one", (await server.openCheckout("usdc")).checkout)).toBe(false);
    expect((await server.readFiling()).stage).toBe("none");
  });

  test("a payment that goes through starts the filing, by card and in USDC", async () => {
    for (const method of ["card", "usdc"] as const) {
      const { server, wallets, controls } = make(journeyAt("checkout"));
      const { checkout, page } = await server.openCheckout(method);
      expect(page === null).toBe(method === "usdc");
      if (method === "card") controls.cardPays(true);
      else await wallets.pay("one", checkout);
      expect((await server.readPayment(checkout)).kind).toBe("paid");
      expect((await server.readFiling()).stage).toBe("inProgress");
    }
  });

  test("a place is served or not, and the server says back what it was told", async () => {
    const { server } = make();
    const spain = { country: "ESP", region: null };
    expect(await server.declareResidence({ country: "DEU", region: null })).toBe("notServed");
    expect((await server.readFounder()).place).toBeNull();
    expect(await server.declareResidence(spain)).toBe("served");
    await server.sendCode("email", "founder@example.com");
    expect(await server.readFounder()).toEqual({
      name: null,
      place: spain,
      email: "founder@example.com",
    });
  });

  test("after a reload it knows the name from the document, and nothing that was typed", async () => {
    const { server } = make(journeyAt("review"));
    expect(await server.readFounder()).toEqual({
      name: SAMPLE.founder.name,
      place: null,
      email: null,
    });
  });

  test("only the code that was sent is right", async () => {
    const { server } = make();
    expect(await server.checkCode("email", SAMPLE.code)).toBe(true);
    for (const wrong of ["111111", "24681", ""])
      expect(await server.checkCode("phone", wrong), wrong).toBe(false);
  });

  test("the approval waits at each part that is signed, and makes the legal body by itself", async () => {
    const { server } = make(journeyAt("sign"));
    await server.startApproval();
    const read = async (times: number) => {
      const stages = [];
      for (let i = 0; i < times; i++) stages.push(await server.readApproval());
      return stages;
    };
    expect(await read(3)).toEqual(["adopting", "adopting", "adopting"]);
    await server.giveApproval(["adopting"], SAMPLE.signature);
    expect(await read(3)).toEqual(["adopting", "linking", "linking"]);
    await server.giveApproval(["linking", "pointing"], SAMPLE.signature);
    expect(await read(5)).toEqual(["linking", "creating", "pointing", "live", "live"]);
  });

  test("the agent's proof runs out, and a new one is asked for", async () => {
    let now = 1_000;
    const { server, controls } = createSampleServer(journeyAt("wait"), {
      wait: async () => {},
      now: () => now,
    });
    controls.agentAnswers();
    now += 269_000;
    expect(await server.readAgentAnswer()).not.toBeNull();
    now += 1_000;
    expect(await server.readAgentAnswer()).toBeNull();
    await server.askAgentAgain();
    expect((await server.readAgentAnswer())?.expiresAt).toBe(now + 270_000);
    controls.proofRunsOut();
    expect(await server.readAgentAnswer()).toBeNull();
    // Once its wallet is written there is nothing left to run out.
    await server.askAgentAgain();
    await server.writeAgentWallet(SAMPLE.signature);
    controls.proofRunsOut();
    expect((await server.readAgentAnswer())?.written).toBe(true);
  });

  test("a message carried by hand takes the signature of that wallet, and no other", async () => {
    const { server } = make(journeyAt("wait"));
    const { text } = await server.readHandMessage(SAMPLE.wallet);
    expect(text).toContain(SAMPLE.wallet);
    expect(text).toMatch(/^Sample message/);
    expect(await server.answerByHand(SAMPLE.wallet, `0x${"11".repeat(65)}`)).toBeNull();
    expect(await server.readAgentAnswer()).toBeNull();
    const answer = await server.answerByHand(SAMPLE.wallet, SAMPLE.signature);
    expect(answer).toMatchObject({ wallet: SAMPLE.wallet, written: false });
    expect(await server.readAgentAnswer()).toEqual(answer);
  });

  test("the agent's code runs out when the page says it does", async () => {
    expect((await make().server.issueAgentCode()).expiresAt).toBe(1_000 + 15 * 60_000);
  });
});

test("the journey does not exist on the public site", () => {
  expect(journeyIsOpen("production")).toBe(false);
  expect([undefined, "preview", "development"].map(journeyIsOpen)).toEqual([true, true, true]);
});
