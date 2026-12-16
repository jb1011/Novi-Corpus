/**
 * The Guardian's revocation of the agent's grant, on the grant card, as the server renders it: the
 * panel in each of its states, what the page does with each failure, and the card with and
 * without the panel. A render asks nothing: no message, no signature, no post, no read.
 *
 * Every value here is made up: the order, its addresses, the grant, its digest, its times, the
 * statement and every refusal's sentence. The statement served is the server's to write: this one
 * is not it.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError, GRANT_REVOCATION_FIELDS, type LegalBodyOrderView, type OrderGrantView } from "@/lib/api/types";

const fx = vi.hoisted(() => ({
  CHAIN: 31337,
  ORDER_ID: "lbo_made_up",
  GUARDIAN: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const,
}));

const calls = vi.hoisted(() => ({
  grant: undefined as unknown,
  /** The order id each of the panel's doors and reads was made for. */
  orderIds: [] as unknown[],
  asked: 0,
  posted: 0,
  readsNow: 0,
  walletReads: 0,
  switches: 0,
  signatures: 0,
}));

vi.mock("@/lib/api/legalBodyHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/legalBodyHooks")>()),
  useOrderGrantQuery: () => ({
    data: calls.grant,
    isError: false,
    isFetching: false,
    isPending: calls.grant === undefined,
    refetch: async () => ({}),
  }),
  useGrantRevocationMessageMutation: (id: unknown) => {
    calls.orderIds.push(id);
    return {
      mutateAsync: async () => {
        calls.asked += 1;
        throw new Error("not in this test");
      },
    };
  },
  useRevokeOrderGrantMutation: (id: unknown) => {
    calls.orderIds.push(id);
    return {
      mutateAsync: async () => {
        calls.posted += 1;
        throw new Error("not in this test");
      },
    };
  },
  useReadOrderGrantNow: (id: unknown) => {
    calls.orderIds.push(id);
    return async () => {
      calls.readsNow += 1;
      return null;
    };
  },
  useWalletNow: () => () => {
    calls.walletReads += 1;
    return { address: fx.GUARDIAN, chainId: fx.CHAIN };
  },
}));

vi.mock("wagmi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  useSwitchChain: () => ({
    switchChainAsync: async () => {
      calls.switches += 1;
      throw new Error("not in this test");
    },
  }),
  useSignTypedData: () => ({
    signTypedDataAsync: async () => {
      calls.signatures += 1;
      throw new Error("not in this test");
    },
  }),
}));

import { GrantOnRecordCard } from "@/components/legalBody/GrantOnRecordCard";
import {
  GrantRevokePanelView,
  gateRefusal,
  messageDoorFailure,
  postFailure,
  type GrantRevokeContext,
  type GrantRevokeState,
} from "@/components/legalBody/GrantRevokePanel";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import type { SignedRevocation, WagmiGrantRevocation } from "@/lib/legalBody/grantRevocation";

const G = LEGAL_BODY_COPY.done.grant;
const R = G.revoke;
const { CHAIN, ORDER_ID, GUARDIAN } = fx;
const FACTORY = "0x00000000000000000000000000000000000fac70" as const;
const BODY = "0x00000000000000000000000000000000000B0d1E" as const;
const OTHER = "0x0000000000000000000000000000000000000bad" as const;
const DIGEST = `0x${"5e".repeat(32)}` as const;

/** A made-up statement: leading spaces, characters HTML would read, two lines and a last line
 *  break, so the screen is seen to keep every character of it. */
const STATEMENT =
  '  A made-up statement of revocation, for this test only: <not markup> & "quoted" \'words\'.\nIts second line.\n';

const SCHEDULE_A = "Grant 4, version 1. A made-up Schedule A, for this test only.";

/** The gate's typed data, as `grantRevocationSignGate` hands it on. */
const TYPED: WagmiGrantRevocation = {
  domain: { name: "Novi Corpus Grant Change", version: "1", chainId: CHAIN, verifyingContract: FACTORY },
  types: { GrantRevocation: GRANT_REVOCATION_FIELDS },
  primaryType: "GrantRevocation",
  message: {
    statement: STATEMENT,
    legalBody: BODY,
    publicId: "pub_made_up",
    grantNumber: BigInt(4),
    fromVersion: BigInt(1),
    fromDigest: DIGEST,
    guardian: GUARDIAN,
    issuedAt: BigInt(1_800_000_000),
  },
};
const REVIEWED = { number: 4, version: 1, digest: DIGEST, scheduleA: SCHEDULE_A };
const BODY_SIGNED: SignedRevocation = { issuedAt: "1800000000", signature: `0x${"ab".repeat(65)}` };

const decode = (s: string) =>
  s
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Every line of text in the markup, in order, trimmed: each text between tags, its escapes undone,
 *  split at its line breaks. */
const textLines = (html: string) =>
  html
    .split(/<[^>]*>/)
    .flatMap((t) => decode(t).split("\n"))
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** Each button of the markup: its words, and whether it is off. */
const buttons = (html: string) =>
  [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({
    words: decode((m[2] ?? "").replace(/<[^>]*>/g, "")).trim(),
    off: /\bdisabled=""/.test(m[1] ?? ""),
    danger: (m[1] ?? "").includes("#ff5f57"),
  }));

const noop = () => {};
const view = (state: GrantRevokeState, over: { offered?: boolean; busy?: boolean } = {}) =>
  renderToString(
    createElement(GrantRevokePanelView, {
      state,
      offered: over.offered ?? true,
      busy: over.busy ?? false,
      onOpen: noop,
      onSign: noop,
      onKeep: noop,
      onSendAgain: noop,
    }),
  );

const CLOSED: GrantRevokeState = { at: "closed", said: null };
const REVIEW: GrantRevokeState = { at: "review", typedData: TYPED, grant: REVIEWED, said: null };
const UNSENT: GrantRevokeState = { at: "unsent", body: BODY_SIGNED, sentence: R.noAnswer };
const DONE: GrantRevokeState = { at: "done", revokedAt: 1_796_472_180 };

/** The review's lines, in order, up to its buttons. */
const REVIEW_LINES = [
  `Legal body ${BODY}. Grant 4, version 1.`,
  R.digestLabel,
  DIGEST,
  R.wordsHeading,
  "A made-up statement of revocation, for this test only: <not markup> & \"quoted\" 'words'.",
  "Its second line.",
  R.beforeHeading,
  R.final,
  R.noUndoing,
  R.noWayBack,
  R.pot,
  R.wallet,
  R.sign,
  R.keep,
];

describe("the panel, state by state", () => {
  test("closed: the button, of the danger kind, and nothing else", () => {
    const html = view(CLOSED);
    expect(textLines(html)).toEqual([R.open]);
    expect(buttons(html)).toEqual([{ words: R.open, off: false, danger: true }]);
  });

  test("closed: under the button, what the last press said, and the gate's problem after it in small type", () => {
    expect(textLines(view({ at: "closed", said: { sentence: R.notRead, problem: null } }))).toEqual([
      R.open,
      R.notRead,
    ]);
    const html = view({ at: "closed", said: { sentence: R.refused, problem: "legal_body" } });
    expect(textLines(html)).toEqual([R.open, R.refused, "(legal_body)"]);
    expect(html).toMatch(/<span class="[^"]*text-\[11px\][^"]*">\(legal_body\)<\/span>/);
  });

  test("review: the checked message's contract, number and version, its digest, the words as served, the three lines before the signature, the pot, the wallet, then sign and keep", () => {
    const html = view(REVIEW);
    expect(textLines(html)).toEqual(REVIEW_LINES);
    expect(buttons(html)).toEqual([
      { words: R.sign, off: false, danger: true },
      { words: R.keep, off: false, danger: false },
    ]);
  });

  test("review: the statement character for character, untrimmed, its line breaks kept on screen", () => {
    const html = view(REVIEW);
    const shown = [...html.matchAll(/<p class="[^"]*whitespace-pre-wrap[^"]*">([\s\S]*?)<\/p>/g)];
    expect(shown).toHaveLength(1);
    expect(decode(shown[0]?.[1] ?? "")).toBe(STATEMENT);
    // What HTML would read is escaped, never markup.
    expect(html).not.toContain("<not markup>");
  });

  test("review: what the last press said comes after the buttons", () => {
    const said = { sentence: R.wordsMoved, problem: null };
    expect(textLines(view({ ...REVIEW, said }))).toEqual([...REVIEW_LINES, R.wordsMoved]);
  });

  test("review: nothing to type and nothing to tick, in any state", () => {
    for (const state of [CLOSED, REVIEW, UNSENT, DONE]) expect(view(state), state.at).not.toContain("<input");
  });

  test("unsent: the sentence and Send it again, and no way to sign again", () => {
    const html = view(UNSENT);
    expect(textLines(html)).toEqual([R.noAnswer, R.sendAgain]);
    expect(buttons(html).map((b) => b.words)).toEqual([R.sendAgain]);
    expect(html).not.toContain(R.sign);
  });

  test("done: the time as utcMinute writes it, then the sentence to tell anyone dealing with the agent; no button", () => {
    const html = view(DONE);
    expect(textLines(html)).toEqual([fillCopy(R.done, { time: "2026-12-05 12:03 UTC" }), R.tell]);
    expect(html).not.toContain("<button");
  });

  test("done with no time, or one that cannot be read: from now", () => {
    for (const revokedAt of [null, 9_000_000_000_000]) {
      const html = view({ at: "done", revokedAt });
      expect(textLines(html), String(revokedAt)).toEqual([R.doneNoTime, R.tell]);
      expect(html).not.toContain("<button");
    }
  });

  test("done is shown though the grant now reads revoked and the card no longer offers the button", () => {
    expect(view(DONE, { offered: false })).toBe(view(DONE));
  });

  test("not offered, and closed with nothing said, in review or unsent: nothing at all", () => {
    const reviewSaid: GrantRevokeState = { ...REVIEW, said: { sentence: R.wordsMoved, problem: null } };
    for (const state of [CLOSED, REVIEW, reviewSaid, UNSENT])
      expect(view(state, { offered: false }), state.at).toBe("");
  });

  test("not offered and closed with a sentence (the grant turned out revoked): the sentence alone, no button", () => {
    const sentence = "A made-up grant_revoked sentence. Nothing was written.";
    const html = view({ at: "closed", said: { sentence, problem: null } }, { offered: false });
    expect(textLines(html)).toEqual([sentence]);
    expect(html).not.toContain("<button");
  });

  test("busy: every button is off, in every state with one", () => {
    for (const state of [CLOSED, { ...REVIEW, said: { sentence: R.notRead, problem: null } }, UNSENT]) {
      const all = buttons(view(state, { busy: true }));
      expect(all.length, state.at).toBeGreaterThan(0);
      expect(all.every((b) => b.off), state.at).toBe(true);
      expect(buttons(view(state)).some((b) => b.off), state.at).toBe(false);
    }
  });
});

describe("what the page does with a failure", () => {
  const refusal = (status: number, code: string, message = `A made-up ${code} sentence.`) =>
    new ApiError(status, { code, message });

  test.each([
    ["a failure that is not the API's", new TypeError("Failed to fetch")],
    ["no answer in time (status 0)", refusal(0, "timeout")],
    ["a bad gateway (502)", refusal(502, "bad_gateway")],
    ["unavailable (503)", refusal(503, "unavailable")],
    ["a gateway timeout (504)", refusal(504, "gateway_timeout")],
  ])("the message door, %s: not read, nothing signed or sent", (_label, e) => {
    expect(messageDoorFailure(e)).toEqual({ said: { sentence: R.notRead, problem: null }, readAgain: false });
  });

  test("the message door, the grant revoked meanwhile: the server's sentence, and the grant read again", () => {
    expect(messageDoorFailure(refusal(409, "grant_revoked"))).toEqual({
      said: { sentence: "A made-up grant_revoked sentence.", problem: null },
      readAgain: true,
    });
  });

  test.each([
    [403, "guardian_not_verified"],
    [409, "grant_none"],
    [409, "legal_body_not_created"],
    [409, "other_deployment"],
    [404, "not_found"],
    [500, "internal"],
    [429, "rate_limited"],
  ])("the message door, any other refusal (%i %s): the server's sentence, as sent", (status, code) => {
    expect(messageDoorFailure(refusal(status, code))).toEqual({
      said: { sentence: `A made-up ${code} sentence.`, problem: null },
      readAgain: false,
    });
  });

  test("the gate, the grant: the grant moved, read again, the panel closes", () => {
    expect(gateRefusal("grant")).toEqual({
      said: { sentence: R.grantMoved, problem: null },
      then: "read_again",
    });
  });

  test("the gate, the words: the words moved, the review again with the new words", () => {
    expect(gateRefusal("statement_changed")).toEqual({
      said: { sentence: R.wordsMoved, problem: null },
      then: "review_again",
    });
  });

  test.each(["answer_keys", "domain_factory", "legal_body", "public_id", "guardian", "issued_at", "statement"])(
    "the gate, any other problem (%s): refused, with the problem's code after it",
    (problem) => {
      expect(gateRefusal(problem)).toEqual({ said: { sentence: R.refused, problem }, then: "close" });
    },
  );

  test.each([
    ["a failure that is not the API's", new TypeError("Failed to fetch")],
    ["no answer in time (status 0)", refusal(0, "timeout")],
    ["a bad gateway (502)", refusal(502, "bad_gateway")],
    ["unavailable (503)", refusal(503, "unavailable")],
    ["a gateway timeout (504)", refusal(504, "gateway_timeout")],
  ])("the post, %s: the signed body kept as it is, no answer, and Send it again", (_label, e) => {
    const next = postFailure(BODY_SIGNED, e);
    expect(next).toEqual({ state: { at: "unsent", body: BODY_SIGNED, sentence: R.noAnswer }, readAgain: false });
    // The very body: sent again key for key, never signed twice.
    expect(next.state.at === "unsent" && next.state.body).toBe(BODY_SIGNED);
  });

  test("the post, too many requests (429): the body kept, with the server's sentence", () => {
    expect(postFailure(BODY_SIGNED, refusal(429, "rate_limited"))).toEqual({
      state: { at: "unsent", body: BODY_SIGNED, sentence: "A made-up rate_limited sentence." },
      readAgain: false,
    });
  });

  test.each([
    ["revoked meanwhile", 409, "grant_revoked", true],
    ["changed meanwhile", 409, "grant_changed_meanwhile", true],
    ["expired", 400, "grant_change_expired", false],
    ["not valid", 400, "grant_change_not_valid", false],
    ["no session, where the shell did not take it", 401, "unauthorized", false],
    ["any other refusal", 403, "guardian_not_verified", false],
    ["a server error", 500, "internal", false],
  ] as const)("the post, %s: the body dropped, the server's sentence, the panel closed", (_l, status, code, readAgain) => {
    expect(postFailure(BODY_SIGNED, refusal(status, code))).toEqual({
      state: { at: "closed", said: { sentence: `A made-up ${code} sentence.`, problem: null } },
      readAgain,
    });
  });
});

describe("on the grant card", () => {
  const order: LegalBodyOrderView = {
    id: ORDER_ID,
    publicId: "pub_made_up",
    companyId: "co_made_up",
    state: "linked",
    chainId: CHAIN,
    factory: FACTORY,
    guardian: GUARDIAN,
    amendmentDelay: 172_800,
    agreement: { hash: `0x${"11".repeat(32)}`, version: 1 },
    agentId: "123456",
    identityOwner: GUARDIAN,
    bodyAddress: BODY,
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
    companyName: "Example Test Holdings DAO LLC",
  };
  const revoke = (over: Partial<GrantRevokeContext> = {}) => ({
    order,
    sessionAddress: GUARDIAN,
    config: { chainId: CHAIN, environment: "sandbox" as const },
    routeSignIn: vi.fn(() => false),
    onRevoked: vi.fn(),
    ...over,
  });
  const onRecord = (over: Partial<OrderGrantView> = {}): OrderGrantView => ({
    grant: {
      number: 4,
      version: 1,
      digest: DIGEST,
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
  const card = (r?: ReturnType<typeof revoke>) =>
    renderToString(createElement(GrantOnRecordCard, { orderId: ORDER_ID, revoke: r }));

  beforeEach(() => {
    calls.grant = undefined;
    calls.orderIds = [];
    calls.asked = 0;
    calls.posted = 0;
    calls.readsNow = 0;
    calls.walletReads = 0;
    calls.switches = 0;
    calls.signatures = 0;
  });

  test("a grant in force, to the order's Guardian: the button stands after the link to sign an act", () => {
    calls.grant = onRecord();
    const html = card(revoke());
    expect(textLines(html)).toEqual([G.title, SCHEDULE_A, G.signAct, R.open]);
    expect(html.indexOf("<button")).toBeGreaterThan(html.indexOf("</a>"));
    expect(buttons(html)).toEqual([{ words: R.open, off: false, danger: true }]);
  });

  test("the session in another letter case is still the order's Guardian", () => {
    calls.grant = onRecord();
    expect(textLines(card(revoke({ sessionAddress: GUARDIAN.toLowerCase() as `0x${string}` })))).toContain(
      R.open,
    );
  });

  test("a grant past its last day: the button, and no link", () => {
    calls.grant = onRecord({ ended: true });
    const html = card(revoke());
    expect(textLines(html)).toEqual([G.title, G.ended, SCHEDULE_A, R.open]);
    expect(html).not.toContain("<a ");
  });

  test("a revoked grant: no button", () => {
    calls.grant = onRecord({ revokedAt: 1_796_472_180 });
    const html = card(revoke());
    expect(textLines(html)).toEqual([G.title, "This grant was revoked on 2026-12-05 12:03 UTC.", SCHEDULE_A]);
    expect(html).not.toContain("<button");
  });

  test("a session that is not the order's Guardian, or a legal body not created: no button, and the card as without the panel", () => {
    calls.grant = onRecord();
    const without = card();
    for (const r of [revoke({ sessionAddress: OTHER }), revoke({ order: { ...order, bodyAddress: null } })]) {
      const html = card(r);
      expect(html).not.toContain("<button");
      expect(html).toBe(without);
    }
  });

  test("a render asks nothing: no message, no post, no read, no wallet; every door is this order's", () => {
    calls.grant = onRecord();
    card(revoke());
    calls.grant = onRecord({ ended: true });
    card(revoke());
    expect(calls).toMatchObject({
      asked: 0,
      posted: 0,
      readsNow: 0,
      walletReads: 0,
      switches: 0,
      signatures: 0,
    });
    expect(calls.orderIds.length).toBeGreaterThan(0);
    expect(calls.orderIds.every((id) => id === ORDER_ID)).toBe(true);
  });

  test("nothing at all where the card shows nothing: the read out, an order with no grant", () => {
    for (const grant of [undefined, { grant: null, revokedAt: null, ended: false }]) {
      calls.grant = grant;
      expect(card(revoke())).toBe("");
    }
  });
});
