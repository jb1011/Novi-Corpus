/** Chapter one as it is drawn: what each screen says in each of its states, without a browser. */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { JourneyRoom } from "@/components/journey/Journey";
import { industriesNear } from "@/lib/journey/company";
import { emptyPermissions } from "@/lib/journey/permissions";
import { SAMPLE, SAMPLE_INDUSTRIES, samplePermissions } from "@/lib/journey/samples";
import { newJourney, type Account } from "@/lib/journey/state";
import { CHAPTERS } from "@/lib/journey/steps";
import { BUILT, CARD, COMPANY, DOES, LOCKS, MAY, NAV, OWN, PATH, SAVE } from "@/lib/journey/words";
import { count, drawn, locked, page } from "./journeyDrawn";

describe("the arrival", () => {
  test("shows the three chapters in order, each with its mark", () => {
    const html = renderToString(createElement(JourneyRoom, { initial: newJourney() }));
    const marks = [...html.matchAll(/class="j-chapter-mark" data-chapter="(\w+)"/g)].map(([, of]) => of);
    expect(marks).toEqual([...CHAPTERS]);
    for (const chapter of CHAPTERS) {
      expect(html).toContain(PATH.chapters[chapter]);
      expect(html).toContain(PATH.chapterLines[chapter]);
    }
  });
});

describe("what the agent does", () => {
  test("starts empty, says that the line is public, and offers three examples", () => {
    const html = drawn("does");
    expect(html).toContain(DOES.record);
    for (const idea of DOES.ideas) expect(html).toContain(idea);
    expect(html).not.toContain('aria-pressed="true"');
    expect(locked(html)).toBe(true);
  });

  test("says how much room is left only near the end", () => {
    expect(drawn("does", { agentDoes: "x".repeat(60) })).not.toContain(DOES.left(60));
    expect(drawn("does", { agentDoes: "x".repeat(110) })).toContain(DOES.left(10));
  });
});

describe("what the agent may do", () => {
  const permissions = samplePermissions();
  const { acts } = permissions;

  /** What each of the limits and safeguards says it is, and whether the founder changed it. */
  const settings = (html: string) =>
    [...html.matchAll(/class="j-setting-now j-word" data-changed="(\w+)">([^<]*)</g)].map(
      ([, changed, now]) => [now, changed],
    );

  test("nothing is chosen for the founder", () => {
    const html = drawn("may");
    expect(count(html, /role="switch"/g)).toBe(7);
    expect(html).not.toContain('aria-checked="true"');
    // What starts with a value is in the limits and safeguards, closed, and each says what it is.
    const more = html.indexOf('class="j-more"');
    expect(more).toBeGreaterThan(0);
    expect(html.slice(0, more)).not.toContain('checked=""');
    expect(settings(html)).toEqual([
      [MAY.more.noneHeavier, "false"],
      [MAY.counterparties.anyone, "false"],
      [MAY.more.noEnd, "false"],
    ]);
    expect(count(html, /class="j-setting" data-open="true"/g)).toBe(0);
    expect(html).not.toMatch(/placeholder="amount" value="[^"]/);
  });

  test("each act that takes a limit has fields of its own", () => {
    const html = drawn("may");
    for (const act of ["provideServices", "acceptEngagement", "issueInvoice", "buy", "pay", "engageContractor"] as const)
      expect(html).toContain(`aria-label="${MAY.names[act]}: ${MAY.perActLabel}"`);
    for (const act of ["buy", "pay", "engageContractor"] as const)
      expect(html).toContain(`aria-label="${MAY.names[act]}: ${MAY.per30DaysLabel}"`);
    expect(html).not.toContain(MAY.limitOf(MAY.names.receivePayment));
  });

  test("a limit cannot be reached while its act is off", () => {
    const open = /class="j-act-line" data-on="true"/g;
    const reveals = (html: string) => count(html, /class="j-reveal" data-open="true"/g);
    expect(reveals(drawn("may"))).toBe(0);
    const html = drawn("may", { permissions });
    expect(count(html, open)).toBe(5);
    // Receiving payments takes no limit, so nothing opens under it.
    expect(reveals(html)).toBe(4);
  });

  test("the same limit is offered for the acts that have none, once", () => {
    const blank = { allowed: true, perAct: "", per30Days: "", above: "" as const };
    const html = drawn("may", {
      permissions: { ...permissions, acts: { ...acts, issueInvoice: blank, buy: blank } },
    });
    expect(count(html, new RegExp(MAY.repeat(2), "g"))).toBe(1);
    expect(drawn("may", { permissions })).not.toContain("Use the same limit");
  });

  test("says what the agent's signature is worth, on the founder's own amounts", () => {
    const { signs } = MAY;
    const lines = (html: string) =>
      [...html.matchAll(/<li data-kind="(\w+)">.*?j-word">([^<]*)<.*?j-word">([^<]*)</g)].map(
        ([, kind, what, says]) => [kind, what, says],
      );
    expect(lines(drawn("may"))).toEqual([
      ["counts", signs.within, signs.counts],
      ["beside", signs.beyond, signs.asChosen],
      ["not", signs.other, signs.countsNot],
    ]);
    expect(lines(drawn("may", { permissions }))).toEqual([
      ["counts", "An invoice up to $5,000", signs.counts],
      ["beside", "An invoice over $5,000", signs.countsBeside],
      ["not", "A loan", signs.notOn],
    ]);
    const issueInvoice = { ...acts.issueInvoice, above: "not_allowed" as const };
    const closed = drawn("may", { permissions: { ...permissions, acts: { ...acts, issueInvoice } } });
    expect(lines(closed)[1]).toEqual(["not", "An invoice over $5,000", signs.countsNot]);
  });

  test("the card's table labels its columns, puts the dollar on each amount, and says plainly what holds over a limit", () => {
    const table = (more: Parameters<typeof page>[1]) => {
      const html = page("may", more);
      return html.slice(html.indexOf('class="j-may-table"'), html.indexOf('class="j-card-foot"'));
    };
    const html = table({ permissions });
    expect(html).toContain(`>${CARD.perAct}<`);
    expect(html).toContain(`>${CARD.per30Days}<`);
    expect(html).toContain(">$5,000<");
    expect(html).not.toContain("In US dollars");
    // Every limit goes the same way: one sentence under the table, nothing under each act.
    expect(html).toContain(CARD.above.guardian_signature);
    expect(count(html, /class="j-may-over/g)).toBe(0);
    // They differ: each act says its own, and the sentence under the table goes.
    const issueInvoice = { ...acts.issueInvoice, above: "not_allowed" as const };
    const mixed = table({ permissions: { ...permissions, acts: { ...acts, issueInvoice } } });
    expect(count(mixed, new RegExp(CARD.over.not_allowed, "g"))).toBe(1);
    expect(count(mixed, new RegExp(CARD.over.guardian_signature, "g"))).toBe(3);
    expect(mixed).not.toContain(CARD.above.guardian_signature);
  });

  test("says the three things that never change", () => {
    const html = drawn("may", { permissions });
    expect(html).toContain(MAY.signs.line(SAMPLE.agentName));
    for (const says of [MAY.onlyYou(SAMPLE.agentName), MAY.narrow, MAY.declared])
      expect(html).toContain(says);
  });

  test("says what is wrong on the line it is about", () => {
    const low = { ...permissions, acts: { ...acts, buy: { ...acts.buy, per30Days: "20" } } };
    const past = { ...permissions, ends: "date" as const, endsOn: "2020-12-31" };
    for (const [wrong, problem] of [
      [low, LOCKS.may.per30DaysBelowPerAct],
      [past, LOCKS.may.endsPast],
    ] as const)
      expect(drawn("may", { permissions: wrong })).toContain(`<p class="j-problem">${problem}</p>`);
  });

  test("a setting says what the founder changed it to, and stays open while something is missing", () => {
    const html = drawn("may", { permissions: { ...permissions, counterparties: "active_legal_body" } });
    expect(settings(html)[1]).toEqual([MAY.counterparties.active_legal_body, "true"]);
    expect(html).toContain(MAY.counterpartiesNote);
    const noDay = drawn("may", { permissions: { ...permissions, ends: "date", endsOn: "" } });
    expect(settings(noDay)[2]).toEqual([MAY.more.noDay, "true"]);
    expect(count(noDay, /class="j-setting" data-open="true"/g)).toBe(1);
  });
});

describe("saving", () => {
  const made = (account: Account) => drawn("save", { account });

  test("asks a Face ID founder for an invitation code, and offers a wallet and Later", () => {
    const html = drawn("save");
    for (const says of [SAVE.invitation, SAVE.faceTitle, SAVE.useWallet, SAVE.later])
      expect(html).toContain(says);
    expect(locked(html)).toBe(true);
  });

  test("says where the sign-in is kept, once it is made", () => {
    const backedUp = made({ way: "faceId", keptOn: "passwordManager", address: null });
    expect(backedUp).toContain(SAVE.keptOn.passwordManager);
    const oneDevice = made({ way: "faceId", keptOn: "thisDevice", address: null });
    expect(oneDevice).toContain(SAVE.keptOn.thisDevice);
    expect(oneDevice).not.toContain(SAVE.invitation);
    expect(locked(oneDevice)).toBe(false);
  });

  test("tells a founder with a wallet that it links their companies, and offers another", () => {
    const html = made({ way: "wallet", keptOn: null, address: SAMPLE.wallet });
    expect(html).toContain(SAVE.walletLinks);
    expect(html).toContain(SAVE.walletAnother);
    expect(html).toContain(SAMPLE.wallet);
  });

  test("Later is offered once, and says what it means", () => {
    const html = drawn("save", { saveLater: true });
    expect(html).toContain(SAVE.laterNote(SAMPLE.agentName));
    expect(html).not.toContain(`>${SAVE.later}</button>`);
    expect(locked(html)).toBe(false);
  });
});

describe("the company", () => {
  test("one the founder has needs the account first: what shows it is theirs is sent to us", () => {
    const later = drawn("hasCompany", { companyKind: "existing", account: null, saveLater: true });
    expect(later).toContain(OWN.saveLead);
    expect(locked(later)).toBe(true);
    const saved = drawn("hasCompany", { companyKind: "existing" });
    expect(saved).not.toContain(OWN.saveLead);
    expect(locked(saved)).toBe(false);
  });

  test("a wrong name says why under it, and one that is only missing does not", () => {
    const html = drawn("companyName", { companyNames: ["Atlas", "Atlas LLC", ""] });
    expect(html).toContain(LOCKS.companyName.ending(1));
    expect(count(html, /class="j-problem"/g)).toBe(1);
    expect(html).toContain(COMPANY.prefer("Atlas LLC"));
  });

  test("its line comes from the agent's, says so, and can be too long", () => {
    const html = drawn("companyDoes");
    expect(html).toContain(COMPANY.purposeFrom(SAMPLE.agentName));
    expect(html).toContain(COMPANY.purposeCount(SAMPLE.agentDoes.length, 50));
    const own = drawn("companyDoes", { companyPurpose: "x".repeat(51) });
    expect(own).not.toContain(COMPANY.purposeFrom(SAMPLE.agentName));
    expect(own).toContain('data-over="true"');
  });

  test("the industries close to the line come first, and none is invented", () => {
    const near = industriesNear("Books freight for small shippers", SAMPLE_INDUSTRIES);
    expect(near).toEqual(["Freight", "Freight broker", "Freight transportation"]);
    expect(industriesNear("Zzz", SAMPLE_INDUSTRIES)).toEqual([]);
    expect(industriesNear("", SAMPLE_INDUSTRIES)).toEqual([]);
  });
});

describe("the end of the chapter", () => {
  test("shows the four things made, each with a way to change it", () => {
    const html = drawn("built");
    // Each is a row with a pencil, and no word "Change" anywhere.
    expect(count(html, /class="j-edit" aria-label="Edit: /g)).toBe(4);
    for (const label of Object.values(BUILT.lines))
      expect(html).toContain(`aria-label="${BUILT.change(label)}"`);
    expect(html).not.toMatch(/>Change</);
    expect(html).toContain("5 things allowed, each with its own limit");
    expect(html).toContain("Then Atlas Shipping Desk DAO LLC, then Northline Freight DAO LLC");
    expect(html).not.toContain(SAVE.invitation);
    expect(html).toContain(NAV.nextOn.built);
    expect(locked(html)).toBe(false);
  });

  test("asks for the account of a founder who said Later", () => {
    const html = drawn("built", { account: null, saveLater: true });
    expect(html).toContain(BUILT.saveLead);
    expect(html).toContain(SAVE.invitation);
    expect(locked(html)).toBe(true);
  });

  test("counts everything that is allowed", () => {
    const permissions = samplePermissions();
    const borrow = { mode: "guardian_signature" as const, perAct: "" };
    const heavyActs = { ...permissions.heavyActs, borrow };
    expect(drawn("built", { permissions: { ...permissions, heavyActs } })).toContain(
      "6 things allowed, each with its own limit",
    );
  });
});
