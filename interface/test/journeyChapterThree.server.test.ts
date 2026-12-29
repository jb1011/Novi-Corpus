/** The last chapter as it is drawn: the wait, the approval and the map. What each screen says in
 *  each of its states, and what one approval asks of whom, without a browser. */
import { describe, expect, test } from "vitest";
import { clock, secondsLeft, signatureIsWhole, walletProblem } from "@/lib/journey/agent";
import { promptsOf, runApproval, type ApprovalMove, type SignedStage } from "@/lib/journey/approval";
import { cardFile, inLines } from "@/lib/journey/cardPicture";
import { SAMPLE, journeyAt } from "@/lib/journey/samples";
import type { ApprovalStage } from "@/lib/journey/server";
import type { Account, JourneyState } from "@/lib/journey/state";
import { APPROVE, LIVE, LOCKS, NAV, PREVIEW, SIGN, TAX_NUMBER, WAIT } from "@/lib/journey/words";
import { button, count, drawn, locked, page } from "./journeyDrawn";

const AGENT = SAMPLE.agentName;
const byWallet: Account = { way: "wallet", keptOn: null, address: SAMPLE.wallet };
const connected: Partial<JourneyState> = { agentWallet: SAMPLE.wallet, walletWritten: true };
const filed: Partial<JourneyState> = {
  filing: "filed",
  filedName: "Atlas Freight DAO LLC",
  filingNumber: SAMPLE.filingNumber,
};
const brought: Partial<JourneyState> = { ...connected, identityOwner: SAMPLE.identityOwner };

describe("the wait", () => {
  const kinds = (html: string) => [...html.matchAll(/<li data-kind="(\w+)"/g)].map(([, kind]) => kind);

  test("shows the four stages of the filing, and which one it is at", () => {
    const html = drawn("wait", { filing: "inProgress" });
    expect(kinds(html)).toEqual(["done", "now", "next", "next"]);
    expect(count(html, /aria-current="step"/g)).toBe(1);
    for (const { title } of Object.values(WAIT.stages)) expect(html).toContain(title);
    expect(html).toContain(WAIT.email);

    const after = drawn("wait", filed);
    expect(kinds(after)).toEqual(["done", "done", "done", "next"]);
    expect(after).toContain(SAMPLE.filingNumber);
    expect(kinds(drawn("wait", { ...filed, filing: "complete" }))).toEqual(Array(4).fill("done"));
  });

  test("the preview can end the filing from the screen itself, once", () => {
    for (const says of [...PREVIEW.files, PREVIEW.refusesAll]) {
      expect(drawn("wait")).toContain(`>${says}</button>`);
      expect(drawn("wait", filed)).not.toContain(says);
    }
  });

  test("begins with getting the line, or doing it by hand", () => {
    const html = drawn("wait");
    expect(button(html)).toBe(WAIT.get);
    expect(locked(html)).toBe(false);
    for (const says of [WAIT.lead(AGENT), WAIT.ready, WAIT.byHand]) expect(html).toContain(says);
  });

  test("an agent that has answered waits for one approval, of the way the founder signs in", () => {
    const answered = { agentWallet: SAMPLE.wallet };
    const html = drawn("wait", answered);
    expect(html).toContain(WAIT.answered(AGENT));
    expect(html).toContain(WAIT.approve(AGENT));
    expect(html).not.toContain(WAIT.connected(AGENT));
    expect(locked(html)).toBe(false);
    expect(button(html)).toBe(APPROVE.go.faceId);
    expect(button(drawn("wait", { ...answered, account: byWallet }))).toBe(APPROVE.go.wallet);
  });

  test("the line under the title says what is left", () => {
    expect(drawn("wait", connected)).toContain(WAIT.waitLine);
    expect(drawn("wait", filed)).toContain(WAIT.filedLine(AGENT));
    const both = drawn("wait", { ...connected, ...filed });
    expect(both).toContain(WAIT.readyLine(AGENT));
    expect(button(both)).toBe(NAV.nextOn.wait);
    expect(locked(both)).toBe(false);
  });

  test("a connected agent leaves the wait on Wyoming, and the page can be closed", () => {
    const html = drawn("wait", connected);
    expect(locked(html)).toBe(true);
    expect(html).toContain(LOCKS.wyoming);
    expect(html).toContain(WAIT.connected(AGENT));
    expect(html).toContain(WAIT.away);
    expect(html).not.toContain(WAIT.owner);
  });

  test("an agent that brings its identity says who owns it, and asks for nothing here", () => {
    const html = drawn("wait", brought);
    for (const says of [WAIT.brought(AGENT), WAIT.broughtNote, WAIT.owner]) expect(html).toContain(says);
  });

  test("the form for the tax number is there for a founder who gave no number, and holds nothing up", () => {
    for (const taxNumber of ["form", "declined"] as const) {
      const html = drawn("wait", { ...connected, ...filed, taxNumber });
      expect(html).toContain(WAIT.form.title);
      expect(html).toContain(WAIT.form.todo);
      expect(locked(html)).toBe(false);
    }
    expect(drawn("wait", { taxNumber: "signed" })).toContain(WAIT.form.signed);
    expect(drawn("wait", { taxNumber: "given" })).not.toContain(WAIT.form.title);
    expect(drawn("wait")).not.toContain(TAX_NUMBER.title);
  });
});

describe("a wallet, a signature and a clock", () => {
  test("a wallet is whole, and never the founder's own", () => {
    expect(walletProblem("  ", null)).toBe("missing");
    expect(walletProblem("0x12", null)).toBe("notWhole");
    expect(walletProblem(SAMPLE.wallet.replace("0x", ""), null)).toBe("notWhole");
    expect(walletProblem(` ${SAMPLE.wallet} `, SAMPLE.paidTo)).toBeNull();
    expect(walletProblem(SAMPLE.wallet.toUpperCase().replace("0X", "0x"), SAMPLE.wallet)).toBe("yours");
  });

  test("a signature has at least 65 bytes: a smart wallet's is longer", () => {
    expect(signatureIsWhole(SAMPLE.signature)).toBe(true);
    expect(signatureIsWhole(`${SAMPLE.signature}5a5a`)).toBe(true);
    expect(signatureIsWhole(SAMPLE.signature.slice(0, -2))).toBe(false);
    expect(signatureIsWhole("signed")).toBe(false);
  });

  test("the time left never goes below zero", () => {
    expect(secondsLeft(10_000, 9_001)).toBe(1);
    expect(secondsLeft(10_000, 12_000)).toBe(0);
    expect([clock(272), clock(60), clock(5), clock(0)]).toEqual(["4:32", "1:00", "0:05", "0:00"]);
  });
});

describe("the last approval, before it", () => {
  const read: Partial<JourneyState> = { finalCharterRead: true };
  const here: Partial<JourneyState> = { ...read, presenceConfirmed: true };

  test("says the three things it does, and that Face ID asks once", () => {
    const html = drawn("sign");
    const parts = (["adopting", "linking", "pointing"] as const).map((part) => SIGN.parts[part](AGENT));
    for (const part of parts) expect(html).toContain(part);
    expect(html).toContain(SIGN.once);
    expect(html).not.toContain(SIGN.by.identityOwner);
  });

  test("says that a wallet asks three times, and who signs when another wallet owns the identity", () => {
    const wallet = drawn("sign", { account: byWallet });
    expect(wallet).toContain(SIGN.three);
    expect(wallet).not.toContain(SIGN.once);
    const other = drawn("sign", brought);
    expect(other).toContain(SIGN.other(AGENT));
    expect(count(other, new RegExp(`>${SIGN.by.identityOwner}<`, "g"))).toBe(2);
    expect(count(other, new RegExp(`>${SIGN.by.you}<`, "g"))).toBe(1);
  });

  test("lists what comes before it, done or not yet", () => {
    const html = drawn("sign");
    const { filed: company, charter, notice, presence, agent } = SIGN.list;
    for (const says of [company, agent(AGENT), charter, notice, presence]) expect(html).toContain(says);
    expect(count(html, /<li data-done="true">/g)).toBe(2);
    expect(count(html, /<li data-done="false">/g)).toBe(3);
    expect(count(drawn("sign", here), /<li data-done="true">/g)).toBe(4);
  });

  test("opens one thing after the other: the Charter, the presence, then the approval", () => {
    const first = drawn("sign");
    expect(locked(first)).toBe(true);
    expect(first).toContain(LOCKS.finalCharter);
    expect(button(first)).toBe(APPROVE.go.faceId);

    const second = drawn("sign", read);
    expect(locked(second)).toBe(false);
    expect(button(second)).toBe(SIGN.presence);

    // The notice has to leave first; the page asks for it as it opens.
    const third = drawn("sign", here);
    expect(button(third)).toBe(APPROVE.go.faceId);
    expect(third).toContain(LOCKS.notice);
    expect(button(drawn("sign", { ...here, account: byWallet }))).toBe(APPROVE.go.wallet);
  });
});

describe("the last approval, as it runs", () => {
  /** A server that stands at each signed part until the signature for it comes. */
  function serverAt(all: readonly ApprovalStage[]) {
    const signed = new Set<SignedStage>();
    const given: SignedStage[][] = [];
    let at = 0;
    return {
      given,
      startApproval: async () => {},
      giveApproval: async (stages: readonly SignedStage[]) => {
        given.push([...stages]);
        for (const stage of stages) signed.add(stage);
      },
      readApproval: async () => {
        const stage = all[at];
        const waits = stage !== "creating" && stage !== "live" && !signed.has(stage);
        if (!waits && at < all.length - 1) at += 1;
        return stage;
      },
    };
  }
  const STAGES: readonly ApprovalStage[] = ["adopting", "linking", "creating", "pointing", "live"];
  const said = (move: ApprovalMove): string =>
    move.kind === "stage" ? move.stage : move.kind === "asks" ? `asks ${move.at}` : move.kind;
  async function run(
    state: Pick<JourneyState, "account" | "identityOwner">,
    server = serverAt(STAGES),
    closes: (time: number) => boolean = () => false,
  ) {
    const asked: string[] = [];
    const approver = {
      approve: async ({ of, by }: { of: string; by: string }) => {
        asked.push(`${by}: ${of}`);
        return closes(asked.length) ? null : SAMPLE.signature;
      },
    };
    const moves: string[] = [];
    for await (const move of runApproval(promptsOf(state), server, approver)) {
      const says = said(move);
      if (moves.at(-1) !== says) moves.push(says);
    }
    return { asked, moves, given: server.given };
  }

  test("Face ID asks once, and that signature covers the three parts", async () => {
    const { asked, moves, given } = await run(journeyAt("sign"));
    expect(asked).toEqual(["you: adopting"]);
    expect(given).toEqual([["adopting", "linking", "pointing"]]);
    expect(moves).toEqual(["adopting", "asks 0", "adopting", "linking", "creating", "pointing", "live"]);
  });

  test("a wallet asks for each part when its turn comes", async () => {
    const { asked, moves } = await run({ account: byWallet, identityOwner: null });
    expect(asked).toEqual(["you: adopting", "you: linking", "you: pointing"]);
    expect(moves.filter((move) => move.startsWith("asks"))).toEqual(["asks 0", "asks 1", "asks 2"]);
    expect(moves.indexOf("asks 2")).toBeGreaterThan(moves.indexOf("creating"));
    expect(moves.at(-1)).toBe("live");
  });

  test("the wallet that owns the identity signs what touches it", async () => {
    const { asked } = await run({ ...journeyAt("sign"), identityOwner: SAMPLE.identityOwner });
    expect(asked).toEqual(["you: adopting", "identityOwner: linking", "identityOwner: pointing"]);
  });

  test("a prompt that is closed stops it, and it goes on from there without asking again", async () => {
    const server = serverAt(STAGES);
    const wallet = { account: byWallet, identityOwner: null };
    const stopped = await run(wallet, server, (time) => time === 2);
    expect(stopped.moves.at(-1)).toBe("closed");
    expect(stopped.given).toEqual([["adopting"]]);
    const resumed = await run(wallet, server);
    expect(resumed.asked).toEqual(["you: linking", "you: pointing"]);
    expect(resumed.moves.at(-1)).toBe("live");
  });
});

describe("the end", () => {
  const html = page("live");

  test("the card is on a map: the founder, their company, and a place for one more agent", () => {
    for (const says of [LIVE.you, LIVE.guardian, LIVE.company, "Atlas Freight DAO LLC", SAMPLE.filingNumber])
      expect(html).toContain(says);
    expect(html).toContain(LIVE.addAgent);
    expect(html).not.toContain("j-rail");
  });

  test("the full product is one quiet line", () => {
    expect(count(html, /treasury/gi)).toBe(1);
    expect(html).toContain(LIVE.treasury);
  });

  test("asks first where the agent is paid, with nothing filled in", () => {
    expect(html).toContain(LIVE.paidTo.title(AGENT));
    expect(html).toContain(LIVE.paidTo.open);
    const done = page("live", { paidTo: SAMPLE.paidTo });
    expect(done).toContain(LIVE.paidTo.done(AGENT));
    expect(done).not.toContain(LIVE.paidTo.open);
  });

  test("says of the chain only what was read from it", () => {
    for (const says of Object.values(LIVE.chain.lines)) expect(html).toContain(says(AGENT));
    // Nothing is read yet, so nothing is ticked.
    expect(/<ul class="j-chain"[^>]*>(.*?)<\/ul>/.exec(html)?.[1]).not.toContain('data-done="true"');
    expect(html).toContain(LIVE.chain.reading);
  });

  test("the picture of the card has the agent's name, and says that it is a sample", () => {
    expect(html).toContain(LIVE.image);
    expect(PREVIEW.sampleImage).toMatch(/^Sample\./);
    expect([cardFile("Atlas 2"), cardFile("  Éa! "), cardFile("...")]).toEqual([
      "atlas-2-legal-body.png",
      "a-legal-body.png",
      "agent-legal-body.png",
    ]);
  });

  test("a long line on the picture is cut between words", () => {
    const lines = inLines("Books freight for small  shippers", 13, (text) => text.length);
    expect(lines).toEqual(["Books freight", "for small", "shippers"]);
    expect(inLines("unbreakable", 3, (text) => text.length)).toEqual(["unbreakable"]);
    expect(inLines(" ", 3, (text) => text.length)).toEqual([]);
  });
});
