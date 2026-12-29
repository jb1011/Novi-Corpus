/** Chapter one as it is drawn: what each screen says in each of its states, without a browser. */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { JourneyRoom } from "@/components/journey/Journey";
import { industriesNear } from "@/lib/journey/company";
import { emptyPermissions, fullFromShort } from "@/lib/journey/permissions";
import { SAMPLE, SAMPLE_INDUSTRIES, journeyAt, samplePermissions } from "@/lib/journey/samples";
import type { Account, JourneyState, Screen } from "@/lib/journey/state";
import { BUILT, COMPANY, DOES, LOCKS, MAY, NAV, SAVE } from "@/lib/journey/words";

/** The question alone: the card and the preview's controls are left out. */
function drawn(screen: Screen, more: Partial<JourneyState> = {}): string {
  const html = renderToString(
    createElement(JourneyRoom, { initial: { ...journeyAt(screen), ...more } }),
  ).replaceAll("<!-- -->", "");
  return html
    .slice(html.indexOf('<form class="j-ask"'), html.indexOf("</form>"))
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}
const locked = (html: string): boolean => /class="j-go" data-locked="true"/.test(html);
const count = (html: string, what: RegExp): number => (html.match(what) ?? []).length;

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
  test("nothing is chosen for the founder, in either form", () => {
    const short = drawn("may");
    expect(count(short, /role="switch"/g)).toBe(7);
    expect(short).not.toMatch(/aria-checked="true"|checked=""/);
    const blank = drawn("may", {
      permissions: { ...emptyPermissions(), full: fullFromShort(emptyPermissions()) },
    });
    expect(count(blank, /role="switch"/g)).toBe(7);
    expect(blank).not.toContain('aria-checked="true"');
  });

  test("the three things that never change are said in both forms", () => {
    const permissions = samplePermissions();
    for (const html of [
      drawn("may", { permissions }),
      drawn("may", { permissions: { ...permissions, full: fullFromShort(permissions) } }),
    ]) {
      expect(html).toContain(MAY.onlyYou(SAMPLE.agentName));
      expect(html).toContain(MAY.narrow);
      expect(html).toContain(MAY.declared);
    }
  });

  test("limits that do not apply cannot be reached", () => {
    const closed = /class="j-reveal" data-open="false" inert=""/;
    expect(drawn("may")).toMatch(closed);
    expect(drawn("may", { permissions: samplePermissions() })).not.toMatch(closed);
  });

  test("the full form says what is wrong on the line it is about", () => {
    const permissions = samplePermissions();
    const full = fullFromShort(permissions);
    const low = { ...full, acts: { ...full.acts, buy: { ...full.acts.buy, per30Days: "20" } } };
    const past = { ...full, ends: "date" as const, endsOn: "2020-12-31" };
    expect(drawn("may", { permissions: { ...permissions, full: low } })).toContain(
      `<p class="j-problem">${LOCKS.may.per30DaysBelowPerAct}</p>`,
    );
    expect(drawn("may", { permissions: { ...permissions, full: past } })).toContain(
      `<p class="j-problem">${LOCKS.may.endsPast}</p>`,
    );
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
  test("the way that is not drawn yet can be chosen, and stays closed", () => {
    const html = drawn("hasCompany", { companyKind: "existing" });
    expect(html).toContain(LOCKS.existing);
    expect(locked(html)).toBe(true);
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
    expect(count(html, new RegExp(`>${BUILT.changeShort}</button>`, "g"))).toBe(4);
    expect(html).toContain("5 things allowed, up to 500 US dollars per act");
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

  test("counts what each line allows by itself in the full form", () => {
    const permissions = samplePermissions();
    const full = fullFromShort(permissions);
    const own = {
      ...full,
      acts: { ...full.acts, buy: { ...full.acts.buy, perAct: "300" } },
      heavyActs: {
        ...full.heavyActs,
        borrow: { ...full.heavyActs.borrow, mode: "guardian_signature" as const },
      },
    };
    expect(drawn("built", { permissions: { ...permissions, full: own } })).toContain(
      "6 things allowed, each with its own limit",
    );
  });
});
