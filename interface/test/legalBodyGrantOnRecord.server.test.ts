/**
 * The done page's grant on record, as the server renders it: what the agent may do in the
 * company's name, in the words of the order's frozen agreement (its Schedule A, every word of it,
 * with a long hex shortened), with one line where the grant was revoked or its last day has passed, and under a
 * grant in force the link to the page where the Guardian signs an act beside the agent. Nothing shows
 * for an order whose agreement takes no grant (today's kind), while the read is out, when it
 * failed, or for an answer that does not read as a grant.
 *
 * Every value here is made up: the order, the grant, its Schedule A, its digest and its times.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { LegalBodyConfig, LegalBodyOrderView, OrderGrantView } from "@/lib/api/types";

const calls = vi.hoisted(() => ({
  /** Each read of the order's grant asked: the order and whether it may read. */
  grantReads: [] as { id: unknown; enabled: boolean }[],
  grant: undefined as unknown,
  grantError: false,
  /** Anything the revocation's panel asked: a message, a post, a read, the wallet. */
  revocationCalls: 0,
}));

vi.mock("@/lib/api/legalBodyHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/legalBodyHooks")>()),
  useOrderGrantQuery: (id: unknown, enabled: boolean) => {
    calls.grantReads.push({ id, enabled });
    return {
      data: calls.grant,
      isError: calls.grantError,
      isFetching: false,
      isPending: calls.grant === undefined && !calls.grantError,
      refetch: async () => ({}),
    };
  },
  // The rest of the done page, for its render: the record not read yet, no pot noted.
  useLegalBodyByAgentQuery: () => ({ data: undefined, isFetching: false, refetch: async () => ({}) }),
  useOrderPotQuery: () => ({ data: { pot: null }, isError: false, isFetching: false, refetch: async () => ({}) }),
  usePotRawQuery: () => ({ data: undefined, isError: false, isFetching: false, dataUpdatedAt: 0, refetch: async () => ({}) }),
  // The revocation's panel on the card: none of it is asked by a render.
  useGrantRevocationMessageMutation: () => ({
    mutateAsync: async () => {
      calls.revocationCalls += 1;
    },
  }),
  useRevokeOrderGrantMutation: () => ({
    mutateAsync: async () => {
      calls.revocationCalls += 1;
    },
  }),
  useReadOrderGrantNow: () => async () => {
    calls.revocationCalls += 1;
    return null;
  },
  useWalletNow: () => () => {
    calls.revocationCalls += 1;
    return { address: null, chainId: undefined };
  },
}));

vi.mock("wagmi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  useSwitchChain: () => ({
    switchChainAsync: async () => {
      calls.revocationCalls += 1;
    },
  }),
  useSignTypedData: () => ({
    signTypedDataAsync: async () => {
      calls.revocationCalls += 1;
    },
  }),
}));

import { DoneStep } from "@/components/legalBody/DoneStep";
import { GrantOnRecordCard } from "@/components/legalBody/GrantOnRecordCard";
import type { LegalBodyStepKit } from "@/components/legalBody/LegalBodyFlow";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const D = LEGAL_BODY_COPY.done;
const ORDER_ID = "lbo_charter";

/** A made-up Schedule A, in the shape the server writes one: a line, a blank, a list, a blank, a
 *  line. Its last line holds characters that HTML would read, so the test sees them escaped. */
const SCHEDULE_A = [
  `Grant 4, version 1. Digest 0x${"5e".repeat(32)}. In force from a made-up time until revoked. Counterparties: anyone.`,
  "",
  "Acts of section 5.2:",
  "",
  "- (a) a made-up act: up to 120 USDC per act;",
  "- (b) another made-up act, in the Company's name: not allowed.",
  "",
  'A made-up closing line, with <angle brackets> & "quotes".',
].join("\n");

const FULL_DIGEST = `0x${"5e".repeat(32)}`;
const SHORT_DIGEST = "0x5e5e…5e5e";

/** Schedule A's lines as the screen shows them: every word, the digest shortened, each list line
 *  without its mark. */
const SHOWN_LINES = SCHEDULE_A.replace(FULL_DIGEST, SHORT_DIGEST)
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => (line.startsWith("- ") ? line.slice(2) : line));

/** The order's grant door's answer: a grant in force. */
const onRecord = (over: Partial<OrderGrantView> = {}): OrderGrantView => ({
  grant: {
    number: 4,
    version: 1,
    digest: `0x${"5e".repeat(32)}`,
    wording: "wording-for-tests",
    choices: {
      acts: {
        buy: { allowed: true, perAct: 120, per30Days: 300, above: "guardian_signature" },
        pay: { allowed: false },
        engageContractor: { allowed: false },
      },
      endsOn: null,
    },
    scheduleA: SCHEDULE_A,
  },
  revokedAt: null,
  ended: false,
  ...over,
});
/** Today's order: its agreement takes no grant. */
const OCTOBER: OrderGrantView = { grant: null, revokedAt: null, ended: false };

const decode = (s: string) =>
  s
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Every line of text in the markup, in order: each text between tags, its escapes undone, split
 *  at its line breaks. A mark the screen kept would start a line of its own. */
const textLines = (html: string) =>
  html
    .split(/<[^>]*>/)
    .flatMap((t) => decode(t).split("\n"))
    .filter((line) => line !== "");

const card = (orderId = ORDER_ID) => renderToString(createElement(GrantOnRecordCard, { orderId }));

beforeEach(() => {
  calls.grantReads = [];
  calls.grant = undefined;
  calls.grantError = false;
  calls.revocationCalls = 0;
});

describe("the words of ours", () => {
  test("the card's title, its three lines, its link and the revocation's words, word for word", () => {
    expect(D.grant).toEqual({
      title: "What this agent may do in the company's name",
      revoked: "This grant was revoked on {time}.",
      revokedNoTime: "This grant was revoked.",
      ended: "This grant's last day has passed.",
      signAct: "Sign an act beside the agent",
      revoke: {
        open: "Revoke this grant",
        grantLine: "Legal body {legalBody}. Grant {number}, version {version}.",
        digestLabel: "Digest of this version",
        wordsHeading: "The words you sign",
        beforeHeading: "Before you sign",
        final:
          "This is final. It takes effect as soon as Novi Corpus writes it in its record: from then the public record shows this grant as revoked, and it gives your agent no authority.",
        noUndoing: "It does not undo anything your agent did within the grant before then.",
        noWayBack:
          "It cannot be undone on this website. Giving your agent authority again is an amendment of the Charter, and that is not offered yet.",
        pot: "Revoking the grant does not stop the pot's allowance. Stop the allowance too.",
        wallet:
          "Your wallet will ask you to sign a message of the type GrantRevocation. It is a signature, not a transaction: no money moves and there is no fee. The wallet shows the words above, the legal body's address, the grant's number, version and digest, and your own address.",
        sign: "Sign the revocation",
        keep: "Keep the grant",
        refused:
          "The revocation message could not be checked against this legal body and the grant shown here, so your wallet was not asked to sign it.",
        grantMoved:
          "The grant shown here is not the grant as it stands now, so your wallet was not asked to sign. It is read again now: check what it shows, then try again.",
        wordsMoved:
          "The words to sign changed since you read them, so your wallet was not asked to sign. Read them again.",
        notRead:
          "The revocation could not be prepared just now. Nothing was signed and nothing was sent. Try again.",
        noAnswer:
          "No answer came back, so this page does not know whether the revocation was written. Send it again: your signature is kept on this page, your wallet is not asked again, and a revocation already written is not written twice.",
        sendAgain: "Send it again",
        done: "The grant is revoked. The public record shows it from {time}.",
        doneNoTime: "The grant is revoked. The public record shows it from now.",
        tell: "If you know someone who is dealing with your agent under this grant, tell them directly too: the public record does not replace that.",
      },
    });
  });
});

/** Where the card's link leads: the page where the Guardian signs an act beside the agent. */
const SIGN_ACT = "/legal-body/sign-act";
/** The links of the markup: each one's words and where it leads. */
const links = (html: string) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    words: decode((m[2] ?? "").replace(/<[^>]*>/g, "")),
    href: /href="([^"]*)"/.exec(m[1] ?? "")?.[1],
  }));

describe("the grant on record", () => {
  test("in force: the title, then Schedule A with every word and the digest shortened, then the link to sign an act beside the agent; read once, for this order", () => {
    calls.grant = onRecord();
    const html = card();
    expect(textLines(html)).toEqual([D.grant.title, ...SHOWN_LINES, D.grant.signAct]);
    expect(textLines(html).join("\n")).toContain(SHORT_DIGEST);
    expect(textLines(html).join("\n")).not.toContain(FULL_DIGEST);
    expect(links(html)).toEqual([{ words: D.grant.signAct, href: SIGN_ACT }]);
    // The list is a list: one item per line, and no line keeps its mark.
    expect(html.match(/<li\b/g)).toHaveLength(2);
    expect(textLines(html).filter((line) => line.startsWith("- "))).toEqual([]);
    // What HTML would read is escaped, never markup.
    expect(html).not.toContain("<angle brackets>");
    expect(html).toContain("&lt;angle brackets&gt;");
    expect(calls.grantReads).toEqual([{ id: ORDER_ID, enabled: true }]);
  });

  test("revoked: the server's seconds as a time to the minute in UTC, said once, under the title and above Schedule A; it wins over ended; no link to sign", () => {
    for (const ended of [false, true]) {
      calls.grant = onRecord({ revokedAt: 1_796_472_180, ended });
      const html = card();
      expect(textLines(html), `ended ${String(ended)}`).toEqual([
        D.grant.title,
        "This grant was revoked on 2026-12-05 12:03 UTC.",
        ...SHOWN_LINES,
      ]);
      expect(links(html)).toEqual([]);
      expect(html).not.toContain(SIGN_ACT);
    }
  });

  test("revoked at a time that cannot be read: the line without a time, and no link to sign", () => {
    // Seconds past the last moment a date can hold.
    calls.grant = onRecord({ revokedAt: 9_000_000_000_000 });
    const html = card();
    expect(textLines(html)).toEqual([D.grant.title, D.grant.revokedNoTime, ...SHOWN_LINES]);
    expect(html).not.toContain(SIGN_ACT);
  });

  test("ended: its line, under the title and above Schedule A, and no link to sign", () => {
    calls.grant = onRecord({ ended: true });
    const html = card();
    expect(textLines(html)).toEqual([D.grant.title, D.grant.ended, ...SHOWN_LINES]);
    expect(links(html)).toEqual([]);
    expect(html).not.toContain(SIGN_ACT);
  });

  test("nothing at all: the read out, today's order (no grant), a failed read, and an answer that does not read as a grant", () => {
    const g = onRecord().grant as Record<string, unknown>;
    const cases: [string, unknown, boolean][] = [
      ["the read out", undefined, false],
      ["today's order", OCTOBER, false],
      ["today's order, whatever else it says", { grant: null, revokedAt: 1_796_472_180, ended: true }, false],
      ["a failed read", undefined, true],
      ["a failed read again, an answer kept from before", onRecord(), true],
      ["a Schedule A that is not a text", { ...onRecord(), grant: { ...g, scheduleA: 4 } }, false],
      ["a digest that is not one", { ...onRecord(), grant: { ...g, digest: "0x5e" } }, false],
      ["a revocation that does not read", { ...onRecord(), revokedAt: "1796472180" }, false],
      ["an answer that is not one", "Grant 4, version 1.", false],
    ];
    for (const [what, grant, failed] of cases) {
      calls.grant = grant;
      calls.grantError = failed;
      expect(card(), what).toBe("");
    }
  });
});

describe("on the done page", () => {
  const CHAIN = 5042002;
  const G = "0x15D4EE6F84b6bf8ceE5A24cCb19FDF8257c22b0A" as const;
  const FACTORY = "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456" as const;
  const order: LegalBodyOrderView = {
    id: ORDER_ID,
    publicId: "pub_charter",
    companyId: "co_test",
    state: "linked",
    chainId: CHAIN,
    factory: FACTORY,
    guardian: G,
    amendmentDelay: 172_800,
    agreement: { hash: `0x${"11".repeat(32)}`, version: 1 },
    agentId: "897126",
    identityOwner: G,
    bodyAddress: "0x00000000000000000000000000000000000b0d1e",
    linkDeadline: null,
    createTxHash: `0x${"22".repeat(32)}`,
    deployedAt: 1_796_000_000,
    pointerSeenAt: 1_796_000_300,
    createdAt: "2026-12-01T11:00:00Z",
    lapseReason: null,
    brokenReason: null,
    revoked: false,
    supersededBy: null,
    replacedBy: null,
    companyName: "Example Test Holdings LLC",
  };
  const kit = (pot: boolean) =>
    ({
      config: {
        available: true,
        declarations: true,
        statements: true,
        environment: "sandbox",
        chainId: CHAIN,
        identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
        factory: FACTORY,
        gasSeedOffered: false,
        paymentRequired: false,
        linkTtl: { min: 600, max: 85_800, default: 3_600 },
        pot,
      } as Extract<LegalBodyConfig, { available: true }>,
      tenant: G,
      derivation: { phase: "done" },
      companyId: order.companyId,
      orderId: order.id,
      company: null,
      order,
      orders: [order],
      remember: vi.fn(),
      startAnother: vi.fn(),
      routeSignIn: vi.fn(() => false),
      door: "declare",
      agentWallet: null,
      refreshAgentWallet: vi.fn(async () => {}),
    }) as LegalBodyStepKit;
  const done = (pot: boolean) => renderToString(createElement(DoneStep, { kit: kit(pot) }));

  test("today's order: no card, and the one read of its grant is the card's", () => {
    calls.grant = OCTOBER;
    const t = textLines(done(false)).join("\n");
    expect(t).toContain(D.title);
    expect(t).not.toContain(D.grant.title);
    expect(calls.grantReads.filter((r) => r.enabled)).toEqual([{ id: ORDER_ID, enabled: true }]);
  });

  test("an order under the Charter: the card, with its Schedule A, between the page's title and the public record", () => {
    for (const pot of [false, true]) {
      calls.grantReads = [];
      calls.grant = onRecord();
      const lines = textLines(done(pot));
      const at = lines.indexOf(D.grant.title);
      expect(at, `pot ${String(pot)}`).toBeGreaterThan(lines.indexOf(D.title));
      expect(lines.slice(at + 1, at + 1 + SHOWN_LINES.length)).toEqual(SHOWN_LINES);
      expect(lines.indexOf(D.standingHeading)).toBeGreaterThan(at + SHOWN_LINES.length);
      // Every read of the grant is the same order's: the card's and, with the pot, the pot's.
      expect(calls.grantReads.every((r) => r.id === ORDER_ID)).toBe(true);
    }
  });

  test("the session is the order's Guardian: the card's link, then the button to revoke the grant; the render asks nothing", () => {
    calls.grant = onRecord();
    const lines = textLines(done(false));
    const at = lines.indexOf(D.grant.title);
    expect(lines.slice(at + 1 + SHOWN_LINES.length, at + 3 + SHOWN_LINES.length)).toEqual([
      D.grant.signAct,
      D.grant.revoke.open,
    ]);
    expect(calls.revocationCalls).toBe(0);
  });

  test("the card stands under the agent's wallet card and above the pot (the wallet card's state is a click's, so its place is pinned in the source)", () => {
    const code = readFileSync(
      fileURLToPath(new URL("../src/components/legalBody/DoneStep.tsx", import.meta.url)),
      "utf8",
    );
    const at = code.indexOf("<GrantOnRecordCard\n          orderId={order.id}\n          revoke={{");
    expect(at).toBeGreaterThan(code.indexOf("<WalletCard card={walletCard}"));
    expect(at).toBeLessThan(code.indexOf("<DonePot"));
    expect(code.match(/<GrantOnRecordCard\b/g)).toHaveLength(1);
  });
});
