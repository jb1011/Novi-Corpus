/**
 * The page a notice to the Guardian's recorded email address links to (`/legal-body/notice`): its
 * words, each state rendered as the server renders it with that state's words and only its
 * buttons, the token read from the fragment only, and the three calls, which post the token in a
 * JSON body to the API's own origin.
 *
 * Every value here is an invention: the company, the token, the grant's text and digest.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ReactNode, createElement, isValidElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type GrantNoticePageState,
  GrantNoticePanel,
  SIGNED_IN_HOME,
} from "@/components/legalBody/GrantNoticePanel";
import {
  GrantNoticePage,
  type NoticeCalls,
  afterClick,
  pressed,
} from "@/components/legalBody/GrantNoticePage";
import { LegalText } from "@/components/legalBody/LegalText";
import type { GrantNoticeState, GrantNoticeView } from "@/lib/api/types";
import { ApiError, GRANT_NOTICE_STATES } from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import {
  afterCancel,
  afterReport,
  noticeScreen,
  noticeTimeWords,
  noticeTokenOf,
} from "@/lib/legalBody/grantNotice";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
/** In the shape the server writes a Schedule A: a line, a blank, a list, a blank, a line. */
const SCHEDULE_A = [
  "Grant 1, version 1.",
  "",
  "- The agent may provide services up to 2000 USDC per act;",
  "- The agent may not pay.",
  "",
  "A closing line.",
].join("\n");
/** Schedule A's lines as the page shows them: every word, each list line without its mark. */
const GRANT_LINES = SCHEDULE_A.split("\n")
  .filter((line) => line !== "")
  .map((line) => (line.startsWith("- ") ? line.slice(2) : line));
/** The grant as `LegalText` renders it, so the panel's own paragraphs are read without it. */
const GRANT_MARKUP = renderToString(createElement(LegalText, { text: SCHEDULE_A }));

/** A notice as the read door answers it, in `state`, with room to cancel where it may. */
function view(state: GrantNoticeState, over: Partial<GrantNoticeView> = {}): GrantNoticeView {
  const kind = state === "narrowed" || state === "revoked" ? state : "signature";
  return {
    kind,
    state,
    company: "Example Holdings LLC",
    grant: {
      number: 1,
      version: 1,
      digest: `0x${"b8".repeat(32)}`,
      scheduleA: SCHEDULE_A,
      revokedAt: null,
    },
    askedAt: 1_796_000_000,
    changedAt: kind === "signature" ? null : 1_796_472_180,
    can: { cancel: state === "waiting" || state === "adopted", report: true },
    cancelledAt: state === "cancelled" ? 1_796_000_100 : null,
    reportedAt: null,
    expiresAt: 1_796_000_000 + 2_592_000,
    ...over,
  };
}

const read = (v: GrantNoticeView): Extract<GrantNoticePageState, { kind: "read" }> => ({
  kind: "read",
  view: v,
  busy: null,
  error: null,
});

const render = (page: GrantNoticePageState) =>
  renderToString(createElement(GrantNoticePanel, { page, onCancel: () => {}, onReport: () => {} }));

const decode = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The panel's own paragraphs' text, in order: the grant's are read by `textLines`. */
const paragraphs = (html: string) =>
  [...html.replace(GRANT_MARKUP, "").matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)].map((m) => decode(m[1] ?? ""));
/** Every line of text in the markup, in order: each text between tags, its escapes undone, split
 *  at its line breaks. A mark the page kept would start a line of its own. */
const textLines = (html: string) =>
  html
    .split(/<[^>]*>/)
    .flatMap((t) => decode(t).split("\n"))
    .filter((line) => line !== "");
/** The buttons' and the links' words, in order, with where a link leads. */
const controls = (html: string) =>
  [...html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)].map((m) => {
    const href = /href="([^"]*)"/.exec(m[2] ?? "")?.[1];
    return href === undefined ? decode(m[3] ?? "") : `${decode(m[3] ?? "")} -> ${href}`;
  });
/** Whether the grant is on the page: a line of its words is. */
const grantShown = (html: string) => textLines(html).includes(GRANT_LINES[0] ?? "");
/** The grant as the page shows it: every line of its words, in order, and no line starting with
 *  a list's mark. */
function expectGrant(html: string) {
  const lines = textLines(html);
  const at = lines.indexOf(GRANT_LINES[0] ?? "");
  expect(at).toBeGreaterThanOrEqual(0);
  expect(lines.slice(at, at + GRANT_LINES.length)).toEqual(GRANT_LINES);
  expect(lines.filter((line) => line.startsWith("- "))).toEqual([]);
}

describe("the words, character for character", () => {
  test("each state's sentence and each button, as the design sets them", () => {
    const W = LEGAL_BODY_COPY.grantNotice;
    expect(W).toEqual({
      asked:
        "A grant of authority to an agent was asked for with your Guardian Wallet, for {company}. Nothing is in force. If this was not you, cancel the request.",
      cancel: "Cancel this request",
      cancelled:
        "The request is cancelled. Nothing was created. If the request was not yours, your Guardian Wallet's key may be in someone else's hands: move what the wallet holds, and tell Novi Corpus.",
      tell: "Tell Novi Corpus",
      creating: "The legal body is being created right now. Open this page again in a minute.",
      created:
        "The legal body was created with this grant. Only the Guardian Wallet's signature can revoke the grant.",
      createdRevoked:
        "The legal body was created with this grant. The grant was revoked with your Guardian Wallet's signature on {time}. If this was not you, tell Novi Corpus.",
      revoke: "Sign in and revoke the grant",
      cannotSign: "I cannot sign: tell Novi Corpus",
      closed: "This request was dropped. Nothing is in force.",
      narrowed:
        "This grant was narrowed with your Guardian Wallet's signature on {time}. If this was not you, tell Novi Corpus.",
      revoked:
        "This grant was revoked with your Guardian Wallet's signature on {time}. If this was not you, tell Novi Corpus.",
      reported: "Novi Corpus has been told and will write to you.",
      notFound: "This link is not valid, or it is more than 30 days old.",
      signIn: "Sign in to see your legal bodies.",
    });
    for (const s of Object.values(W)) expect(s).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe("each state, rendered: its words and only its buttons", () => {
  const asked =
    "A grant of authority to an agent was asked for with your Guardian Wallet, for Example Holdings LLC. Nothing is in force. If this was not you, cancel the request.";
  const cases: [GrantNoticeState, string[], string[], boolean][] = [
    ["waiting", [asked], ["Cancel this request"], true],
    ["adopted", [asked], ["Cancel this request"], true],
    [
      "cancelled",
      [
        "The request is cancelled. Nothing was created. If the request was not yours, your Guardian Wallet's key may be in someone else's hands: move what the wallet holds, and tell Novi Corpus.",
      ],
      ["Tell Novi Corpus"],
      false,
    ],
    [
      "creating",
      ["The legal body is being created right now. Open this page again in a minute."],
      [],
      false,
    ],
    [
      "created",
      [
        "The legal body was created with this grant. Only the Guardian Wallet's signature can revoke the grant.",
      ],
      [`Sign in and revoke the grant -> ${SIGNED_IN_HOME}`, "I cannot sign: tell Novi Corpus"],
      true,
    ],
    ["closed", ["This request was dropped. Nothing is in force."], [], false],
    [
      "narrowed",
      [
        "This grant was narrowed with your Guardian Wallet's signature on December 5, 2026 at 12:03 UTC. If this was not you, tell Novi Corpus.",
      ],
      ["Tell Novi Corpus"],
      true,
    ],
    [
      "revoked",
      [
        "This grant was revoked with your Guardian Wallet's signature on December 5, 2026 at 12:03 UTC. If this was not you, tell Novi Corpus.",
      ],
      ["Tell Novi Corpus"],
      true,
    ],
  ];

  test("every state the server names has a case here", () => {
    expect(cases.map(([state]) => state).sort()).toEqual([...GRANT_NOTICE_STATES].sort());
  });

  test.each(cases)("%s", (state, words, buttons, withGrant) => {
    const html = render(read(view(state)));
    expect(paragraphs(html)).toEqual(words);
    expect(controls(html)).toEqual(buttons);
    expect(grantShown(html)).toBe(withGrant);
    if (withGrant) expectGrant(html);
  });

  test("created, the grant since revoked: its words with the revocation's time, the grant below, and the one button to tell Novi Corpus", () => {
    const revoked = view("created", {
      grant: { ...view("created").grant, revokedAt: 1_796_472_180 },
      changedAt: 1_796_472_180,
    });
    const html = render(read(revoked));
    expect(paragraphs(html)).toEqual([
      "The legal body was created with this grant. The grant was revoked with your Guardian Wallet's signature on December 5, 2026 at 12:03 UTC. If this was not you, tell Novi Corpus.",
    ]);
    expect(controls(html)).toEqual(["Tell Novi Corpus"]);
    expect(grantShown(html)).toBe(true);
    expectGrant(html);
    expect(decode(html)).not.toContain("Sign in and revoke the grant");
    // Once told: the report's sentence, and nothing to click.
    const told = render(
      read({ ...revoked, reportedAt: 1_796_472_200, can: { cancel: false, report: false } }),
    );
    expect(controls(told)).toEqual([]);
  });

  test("after a report: its sentence follows the state's words, and no button tells Novi Corpus again", () => {
    const reported = { reportedAt: 1_796_000_200, can: { cancel: false, report: false } };
    const told = "Novi Corpus has been told and will write to you.";
    const cancelled = render(read(view("cancelled", reported)));
    expect(paragraphs(cancelled)).toEqual([LEGAL_BODY_COPY.grantNotice.cancelled, told]);
    expect(controls(cancelled)).toEqual([]);
    const created = render(read(view("created", reported)));
    expect(paragraphs(created)).toEqual([LEGAL_BODY_COPY.grantNotice.created, told]);
    expect(controls(created)).toEqual([`Sign in and revoke the grant -> ${SIGNED_IN_HOME}`]);
    for (const state of ["narrowed", "revoked"] as const)
      expect(controls(render(read(view(state, reported))))).toEqual([]);
  });

  test("a draft the link can no longer cancel offers no cancel", () => {
    expect(controls(render(read(view("waiting", { can: { cancel: false, report: true } }))))).toEqual(
      [],
    );
  });

  test("a link that names no working notice: the link doors' sentence, then the way to sign in", () => {
    const html = render({ kind: "not_found" });
    expect(decode(html)).toBe(
      "This link is not valid, or it is more than 30 days old. Sign in to see your legal bodies.",
    );
    expect(controls(html)).toEqual([`Sign in to see your legal bodies. -> ${SIGNED_IN_HOME}`]);
    expect(SIGNED_IN_HOME).toBe("/agents");
  });

  test("any other failure: the sentence as served, and nothing to click", () => {
    const sentence = "Too many requests: wait a few seconds and try again.";
    const html = render({ kind: "failed", message: sentence });
    expect(paragraphs(html)).toEqual([sentence]);
    expect(controls(html)).toEqual([]);
  });

  test("the server renders the page reading: it never sees the fragment", () => {
    const html = renderToString(createElement(GrantNoticePage));
    expect(paragraphs(html)).toEqual([]);
    expect(controls(html).filter((c) => !c.endsWith("-> /"))).toEqual([]);
  });
});

describe("a click", () => {
  type Clickable = { props: { onClick?: () => void; children?: ReactNode } };
  /** The panel's elements that take a click, with their words, before React renders them. */
  function clickables(node: ReactNode): Clickable[] {
    if (Array.isArray(node)) return node.flatMap(clickables);
    if (!isValidElement(node)) return [];
    const el = node as Clickable;
    return [...(el.props.onClick ? [el] : []), ...clickables(el.props.children)];
  }
  /** Clicks the button whose words are `label`, in the panel for `page`; answers what the panel
   *  handed the page. */
  function click(page: GrantNoticePageState, label: string): string[] {
    const handed: string[] = [];
    const panel = GrantNoticePanel({
      page,
      onCancel: () => handed.push("cancel"),
      onReport: (action) => handed.push(action),
    });
    const button = clickables(panel).find((b) => b.props.children === label);
    if (button?.props.onClick === undefined) throw new Error(`no button reads ${label}`);
    button.props.onClick();
    return handed;
  }
  /** The button tags with their words, in order. */
  const buttonTags = (html: string) =>
    [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({
      tag: m[1] ?? "",
      inner: m[2] ?? "",
      words: decode(m[2] ?? ""),
    }));
  const SPINS = "animate-spin";
  const CANNOT_SIGN = "I cannot sign: tell Novi Corpus";

  test("the created state's \"I cannot sign: tell Novi Corpus\" shows busy when clicked, and every button is held", () => {
    const before = read(view("created"));
    const handed = click(before, CANNOT_SIGN);
    expect(handed).toEqual(["cannotSign"]);
    const buttons = buttonTags(render(pressed(before, "cannotSign")));
    expect(buttons.map((b) => b.words)).toEqual([CANNOT_SIGN]);
    for (const b of buttons) {
      expect(b.tag).toContain("disabled");
      expect(b.inner).toContain(SPINS);
    }
    // The other way of telling Novi Corpus, and the cancel, hand their own action.
    expect(click(read(view("narrowed")), "Tell Novi Corpus")).toEqual(["tell"]);
    expect(click(read(view("waiting")), "Cancel this request")).toEqual(["cancel"]);
    const telling = buttonTags(render(pressed(read(view("narrowed")), "tell")));
    expect(telling.map((b) => b.words)).toEqual(["Tell Novi Corpus"]);
    expect(telling[0]?.inner).toContain(SPINS);
  });

  /** The doors as a test answers them: each one a function of its own, refused unless given. */
  const calls = (over: Partial<NoticeCalls>): NoticeCalls => ({
    read: () => Promise.reject(new Error("not read in this test")),
    cancel: () => Promise.reject(new Error("not cancelled in this test")),
    report: () => Promise.reject(new Error("not reported in this test")),
    ...over,
  });
  const CANNOT_CANCEL = "This request can no longer be cancelled from this link.";
  const cannotCancel = () =>
    Promise.reject(
      new ApiError(409, {
        code: "notice_cannot_cancel",
        message: CANNOT_CANCEL,
        details: { state: "created" },
      }),
    );

  test("a refused cancel: the notice read again, the server's sentence under it, and no \"Cancel this request\" button", async () => {
    const before = pressed(read(view("waiting")), "cancel");
    const page = await afterClick(
      before,
      "cancel",
      calls({ cancel: cannotCancel, read: () => Promise.resolve(view("created")) }),
    );
    expect(page).toEqual({ kind: "read", view: view("created"), busy: null, error: CANNOT_CANCEL });
    const html = render(page);
    expect(paragraphs(html)).toEqual([LEGAL_BODY_COPY.grantNotice.created, CANNOT_CANCEL]);
    expect(controls(html)).not.toContain("Cancel this request");
    expect(controls(html)).toEqual([
      `Sign in and revoke the grant -> ${SIGNED_IN_HOME}`,
      CANNOT_SIGN,
    ]);
  });

  test("a refused cancel whose read again fails shows as any failed read", async () => {
    const before = pressed(read(view("waiting")), "cancel");
    const gone = await afterClick(
      before,
      "cancel",
      calls({
        cancel: cannotCancel,
        read: () =>
          Promise.reject(
            new ApiError(404, {
              code: "notice_not_found",
              message: "This link is not valid, or it is more than 30 days old.",
            }),
          ),
      }),
    );
    expect(gone).toEqual({ kind: "not_found" });
    const throttled = await afterClick(
      before,
      "cancel",
      calls({
        cancel: cannotCancel,
        read: () =>
          Promise.reject(
            new ApiError(429, {
              code: "rate_limited",
              message: "Too many requests: wait a few seconds and try again.",
            }),
          ),
      }),
    );
    expect(throttled).toEqual({
      kind: "failed",
      message: "Too many requests: wait a few seconds and try again.",
    });
  });

  test("any other refused click shows the server's sentence under the notice as it was", async () => {
    const sentence = "Too many requests: wait a few seconds and try again.";
    const before = read(view("waiting"));
    const page = await afterClick(
      pressed(before, "cancel"),
      "cancel",
      calls({
        cancel: () => Promise.reject(new ApiError(429, { code: "rate_limited", message: sentence })),
      }),
    );
    expect(page).toEqual({ ...before, error: sentence });
    expect(paragraphs(render(page)).at(-1)).toBe(sentence);
    expect(controls(render(page))).toEqual(["Cancel this request"]);
  });

  test("an answered click: the view the answer leaves, nothing busy", async () => {
    const cancelled = await afterClick(
      pressed(read(view("adopted")), "cancel"),
      "cancel",
      calls({ cancel: () => Promise.resolve({ state: "cancelled", cancelledAt: 1_796_000_300 }) }),
    );
    expect(cancelled).toEqual(
      read(
        view("adopted", {
          state: "cancelled",
          cancelledAt: 1_796_000_300,
          can: { cancel: false, report: true },
        }),
      ),
    );
    const told = await afterClick(
      pressed(read(view("created")), "cannotSign"),
      "cannotSign",
      calls({ report: () => Promise.resolve({ reportedAt: 1_796_000_400 }) }),
    );
    expect(told).toEqual(
      read(view("created", { reportedAt: 1_796_000_400, can: { cancel: false, report: false } })),
    );
  });
});

describe("the time, as the email writes it", () => {
  test("the fixed second of the server's template test gives the same words, and so do its edges", () => {
    // The server's grantChangeNoticeTemplate.test.ts: Date.UTC(2026, 11, 5, 14, 3, 27) / 1000.
    expect(noticeTimeWords(Date.UTC(2026, 11, 5, 14, 3, 27) / 1000)).toBe(
      "December 5, 2026 at 14:03 UTC",
    );
    expect(noticeTimeWords(Date.UTC(2027, 0, 9, 9, 5, 59) / 1000)).toBe(
      "January 9, 2027 at 09:05 UTC",
    );
    expect(noticeTimeWords(Date.UTC(2026, 11, 31, 23, 59, 59) / 1000)).toBe(
      "December 31, 2026 at 23:59 UTC",
    );
    expect(noticeTimeWords(Date.UTC(2027, 0, 1, 0, 0, 0) / 1000)).toBe(
      "January 1, 2027 at 00:00 UTC",
    );
    expect(noticeTimeWords(1_796_472_180)).toBe("December 5, 2026 at 12:03 UTC");
  });

  test("a value that is not whole unix seconds has no words", () => {
    for (const at of [1.5, -1, Number.NaN]) expect(noticeTimeWords(at), String(at)).toBeNull();
  });
});

describe("the token, from the fragment only", () => {
  test("`#t=<token>` of the server's form, and nothing else", () => {
    expect(noticeTokenOf(`#t=${TOKEN}`)).toBe(TOKEN);
    expect(noticeTokenOf(`t=${TOKEN}`)).toBe(TOKEN);
    for (const hash of [
      "",
      "#",
      `#${TOKEN}`,
      `#token=${TOKEN}`,
      `#t=${TOKEN}A`,
      `#t=${TOKEN.slice(1)}`,
      `#t=${TOKEN.slice(1)}+`,
      `#t=${TOKEN.slice(1)}=`,
    ])
      expect(noticeTokenOf(hash), hash).toBeNull();
  });

  test("the page reads the address's fragment and never its path or query", () => {
    const source = readFileSync(
      join(import.meta.dirname, "..", "src", "components", "legalBody", "GrantNoticePage.tsx"),
      "utf8",
    );
    expect(source).toContain("window.location.hash");
    expect(source).not.toMatch(/location\.(search|href|pathname)|useSearchParams|searchParams/);
  });
});

describe("the view after a click", () => {
  test("a cancel: cancelled, at the server's time, nothing left to cancel", () => {
    expect(afterCancel(view("adopted"), { state: "cancelled", cancelledAt: 1_796_000_300 })).toEqual(
      view("adopted", {
        state: "cancelled",
        cancelledAt: 1_796_000_300,
        can: { cancel: false, report: true },
      }),
    );
  });

  test("a report: reported, at the server's time, nothing left to report", () => {
    const after = afterReport(view("created"), { reportedAt: 1_796_000_400 });
    expect(after).toEqual(
      view("created", { reportedAt: 1_796_000_400, can: { cancel: false, report: false } }),
    );
    expect(noticeScreen(after).actions).toEqual(["revoke"]);
  });
});

describe("the three calls", () => {
  const PUBLIC_ORIGIN = "https://api.example.test";
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function load() {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_URL", undefined);
    vi.stubEnv("NEXT_PUBLIC_PUBLIC_API_ORIGIN", `${PUBLIC_ORIGIN}/`);
    const calls = await import("@/lib/api/legalBodyClient");
    const { ApiError } = await import("@/lib/api/types");
    return { calls, ApiError };
  }

  function stubFetch(status: number, body: unknown): { url: string; init: RequestInit }[] {
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init: RequestInit = {}) => {
        seen.push({ url: String(url), init });
        return new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    return seen;
  }

  test.each([
    ["readGrantNotice", "read", view("waiting")],
    ["cancelGrantRequest", "cancel", { state: "cancelled", cancelledAt: 1_796_000_300 }],
    ["reportGrantNotice", "report", { reportedAt: 1_796_000_400 }],
  ] as const)("%s posts the token in a JSON body to the API's own origin, with no session", async (name, door, answer) => {
    const { calls } = await load();
    const seen = stubFetch(200, answer);
    expect(await calls[name](TOKEN)).toEqual(answer);
    expect(seen).toHaveLength(1);
    const [{ url, init }] = seen as [{ url: string; init: RequestInit }];
    expect(url).toBe(`${PUBLIC_ORIGIN}/legal-body-notices/${door}`);
    expect(url).not.toContain(TOKEN);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ token: TOKEN });
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(init.cache).toBe("no-store");
  });

  test("a refusal is the house error, its code and sentence as served", async () => {
    const { calls, ApiError } = await load();
    stubFetch(404, {
      error: {
        code: "notice_not_found",
        message: "This link is not valid, or it is more than 30 days old.",
      },
    });
    const err = await calls.readGrantNotice(TOKEN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "notice_not_found", status: 404 });
  });
});
