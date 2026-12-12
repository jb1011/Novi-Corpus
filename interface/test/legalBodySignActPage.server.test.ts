/**
 * The page where the Guardian signs an act beside the agent (`/legal-body/sign-act`), rendered as
 * the server renders it. Each state of its panel is built the way a click builds it
 * (`checkDocument`, `signDocument`), on the website's fixture (`fixtures/agentActSigning.json`,
 * the server's own answers) with the generated reference check itself, never a stand-in; every
 * read goes through a `fetch` passed in that records its calls, and the wallet is a pair of spies.
 * Every sentence of the check is the reference's, compared after React's escaping. Rendering the
 * panel runs no effect, and neither of the page's files keeps or sends anything.
 *
 * The keys made here are made at run time and named by no record.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ReactNode, createElement, isValidElement } from "react";
import { renderToString } from "react-dom/server";
import { type Address, type Hex, keccak256, stringToBytes } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => ({ effects: 0 }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect: (...args: Parameters<typeof actual.useEffect>) => {
      calls.effects += 1;
      return actual.useEffect(...args);
    },
    useLayoutEffect: (...args: Parameters<typeof actual.useLayoutEffect>) => {
      calls.effects += 1;
      return actual.useLayoutEffect(...args);
    },
  };
});

import SignActRoute, { metadata } from "@/app/legal-body/sign-act/page";
import { LegalText } from "@/components/legalBody/LegalText";
import {
  MAX_CONTENT_FILE_BYTES,
  SignActPage,
  checkDocument,
  contentChosen,
  shownNow,
  signDocument,
} from "@/components/legalBody/SignActPage";
import {
  type SignActClicks,
  type SignActPageState,
  SignActPanel,
  type SignActShown,
  timeLeft,
} from "@/components/legalBody/SignActPanel";
import {
  ACT_CHECK_SENTENCES,
  type ActChainReader,
  agentActDigest,
  checkAgentActWithReasons,
} from "@/lib/legalBody/actCheck/reference.gen.js";
import { type WagmiAgentActTypedData, recordPins } from "@/lib/legalBody/actSigning";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const W = LEGAL_BODY_COPY.signAct;

const fixture: Loose = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "agentActSigning.json"), "utf8"),
);
/** A copy of the fixture's act `name`, to change. */
const actCopy = (name: string): Loose => structuredClone(fixture.acts[name]);
/** A copy of the fixture's lookup by agent, to change. */
const answerCopy = (): Loose => structuredClone(fixture.answer);
/** A document as the Guardian pastes it. */
const pasted = (act: unknown) => JSON.stringify(act, null, 2);

const NOW: number = fixture.clockSeconds;
const CHAIN: number = fixture.chainId;
const BASE: string = fixture.recordBase;
const GUARDIAN: Address = fixture.guardianWallet;
const LOOKUP = `${BASE}/legal-bodies/by-agent/42`;
const DOOR = `${LOOKUP}/charter`;
const PINS = recordPins(BASE, fixture.attestor, CHAIN)!;
const GUARDIAN_SIGNATURE: Hex = fixture.acts.signedByBoth.signatures.guardianWallet;
const WAITING = fixture.acts.waitsForGuardian;
const WAITING_TEXT = pasted(WAITING);
/** What the fixture's acts are about, as the backend's test hashed it. */
const CONTENT = stringToBytes("purchase order 1: two hours of compute");

/** A key made for the test, which no record names. */
const stranger = () => privateKeyToAccount(generatePrivateKey());

// ── A record served by a fetch that records its calls ──────────────────────────────────────────

type Served = { status: number; body: string } | Error;
const json = (value: unknown, status = 200): Served => ({ status, body: JSON.stringify(value) });

/** The fixture's record (the lookup by agent and the Charter door), with `changes` in place; a
 *  404 for any other address, and every call recorded. */
function theRecord(changes: Record<string, Served> = {}) {
  const routes: Record<string, Served> = {
    [LOOKUP]: json(fixture.answer),
    [DOOR]: json(fixture.charterDoor),
    ...changes,
  };
  const urls: string[] = [];
  const fetchFn: typeof fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const served = routes[url];
    if (served === undefined) return new Response("", { status: 404 });
    if (served instanceof Error) throw served;
    return new Response(served.body, { status: served.status });
  };
  return { fetchFn, urls };
}

/** The node, for an Agent Key that holds no code: it accepts nothing. */
const NODE: ActChainReader = {
  erc1271: async () => ({ chainId: CHAIN, block: BigInt(4242), hasCode: false, accepted: false }),
};
/** A node that cannot be read. */
const NO_NODE: ActChainReader = {
  erc1271: async () => {
    throw new Error("the node did not answer");
  },
};
/** The node, for an Agent Key that is an account holding code: it accepts the account's
 *  signature `answers` times, then cannot be read. */
function nodeAnswering(answers: number) {
  const node = {
    calls: 0,
    erc1271: async () => {
      node.calls += 1;
      if (node.calls > answers) throw new Error("the node did not answer");
      return { chainId: CHAIN, block: BigInt(4242), hasCode: true, accepted: true };
    },
  };
  return node;
}
/** The fixture's act waiting for the Guardian, with an Agent Key's signature that is not a plain
 *  signature of a key: the check asks the node about it. */
function signedByAccount(): Loose {
  const doc = actCopy("waitsForGuardian");
  doc.signatures.agentKey = `0x${"ab".repeat(70)}`;
  return doc;
}

/** A content file as the browser hands it. */
const contentFileOf = (bytes: Uint8Array) => new Blob([bytes.slice()]);
/** A content file the browser can no longer read: changed or removed since it was chosen. */
const UNREADABLE = {
  arrayBuffer: (): Promise<ArrayBuffer> =>
    Promise.reject(new DOMException("The file could not be read.", "NotReadableError")),
};

/** The click "Check this document", on the fixture's record unless `o` says otherwise. */
function check(
  text: string,
  o: {
    connected?: Address | null;
    served?: Record<string, Served>;
    pins?: typeof PINS;
    chain?: ActChainReader;
    nowSeconds?: number;
    contentFile?: { arrayBuffer(): Promise<ArrayBuffer> };
  } = {},
) {
  const record = theRecord(o.served);
  const shown = checkDocument({
    text,
    connected: o.connected === undefined ? GUARDIAN : o.connected,
    pins: o.pins ?? PINS,
    nowSeconds: o.nowSeconds ?? NOW,
    fetchFn: record.fetchFn,
    chain: o.chain ?? NODE,
    contentFile: o.contentFile,
  });
  return { shown, record };
}

/** The click "Sign with the Guardian Wallet", the wallet's signature given by `signed`, on the
 *  fixture's record and node unless `o` says otherwise. */
function signing(
  text: string,
  signed: () => Promise<Hex>,
  o: { chain?: ActChainReader; contentFile?: { arrayBuffer(): Promise<ArrayBuffer> } } = {},
) {
  const record = theRecord();
  const sign = vi.fn<(typedData: WagmiAgentActTypedData) => Promise<Hex>>(signed);
  const switchChain = vi.fn<(chainId: number) => Promise<unknown>>(async () => undefined);
  const downloads: string[] = [];
  const shown = signDocument({
    text,
    pins: PINS,
    connected: GUARDIAN,
    walletChainId: CHAIN,
    now: () => NOW,
    fetchFn: record.fetchFn,
    chain: o.chain ?? NODE,
    contentFile: o.contentFile,
    switchChain,
    sign,
    downloadHref: (t) => {
      downloads.push(t);
      return DOWNLOAD_HREF;
    },
  });
  return { shown, sign, switchChain, downloads, record };
}
const DOWNLOAD_HREF = "blob:https://www.example.test/made-up-download";

// ── The panel, as the server renders it ────────────────────────────────────────────────────────

const NO_CLICKS: SignActClicks = {
  text: () => {},
  documentFile: () => {},
  contentFile: () => true,
  connect: () => {},
  check: () => {},
  sign: () => {},
  copy: () => {},
};

/** The page open on `shown`, the document pasted, the Guardian Wallet connected. */
const open = (
  shown: SignActShown,
  over: Partial<Extract<SignActPageState, { kind: "open" }>> = {},
): SignActPageState => ({
  kind: "open",
  text: WAITING_TEXT,
  connected: GUARDIAN,
  busy: null,
  shown,
  contentField: 0,
  ...over,
});

const render = (page: SignActPageState) =>
  renderToString(createElement(SignActPanel, { page, on: NO_CLICKS }));

const decode = (s: string) =>
  s
    .replace(/<[^>]*>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
/** A text as React writes it into the markup. */
const escaped = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
/** The markup without the text box, which holds the pasted document as it was pasted. */
const outsideTextBox = (html: string) => html.replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/g, "");
/** The paragraphs of the markup, in order, outside the text box. */
const paragraphs = (html: string) =>
  [...outsideTextBox(html).matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)].map((m) => decode(m[1] ?? ""));
/** The document's fields as the panel lists them: each label beside its value. */
const rows = (html: string) =>
  [...html.matchAll(/<dt(?:\s[^>]*)?>([\s\S]*?)<\/dt><dd(?:\s[^>]*)?>([\s\S]*?)<\/dd>/g)].map(
    (m) => [decode(m[1] ?? ""), decode(m[2] ?? "")],
  );
/** The buttons' and the links' words, in order, with where a link leads. */
const controls = (html: string) =>
  [...html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)].map((m) => {
    const href = /href="([^"]*)"/.exec(m[2] ?? "")?.[1];
    return href === undefined ? decode(m[3] ?? "") : `${decode(m[3] ?? "")} -> ${href}`;
  });

/** What the record tells and a stranger must never see: every line of a check of it. */
function expectNothingOfTheRecord(html: string) {
  const outside = outsideTextBox(html);
  expect(rows(html)).toEqual([]);
  expect(outside).not.toContain("Grant 1, version 1.");
  expect(outside).not.toContain(escaped(W.grantWithGuardian));
  expect(outside).not.toContain(escaped(W.grantAlone));
  expect(outside).not.toContain(escaped(W.testRecord));
  expect(outside).not.toContain(escaped(W.notToldHeading));
  expect(outside).not.toContain(escaped(W.wordsHeading));
  expect(outside).not.toContain(agentActDigest(WAITING.typedData));
  expect(controls(html)).not.toContain(W.sign);
}

beforeEach(() => {
  calls.effects = 0;
});
// Every test renders the panel only: no render of it registers an effect.
afterEach(() => {
  expect(calls.effects).toBe(0);
});

// ── The words ──────────────────────────────────────────────────────────────────────────────────

describe("the words of ours, word for word", () => {
  test("the page's sentences, as the plan writes them", () => {
    expect(W).toMatchObject({
      title: "Sign an act beside your agent",
      intro:
        "For the Guardian of a legal body. Your agent made a document and signed it. Where the grant asks for your signature too, you sign the same document here, with the Guardian Wallet. This page keeps nothing: the document stays in this browser tab and is never sent to Novi Corpus.",
      notSetUp:
        "This website is not set up to read the record here, so this page checks and signs nothing.",
      notJson: "This is not a JSON document.",
      tooLarge: "This is too large to be a signed act.",
      noGuardianNamed:
        "This document names no Guardian Wallet: the agent signs it alone. There is nothing to sign here.",
      otherChain: "This document is made for chain {document}. This website works on chain {website}.",
      connect: "Connect the Guardian Wallet the document names: {wallet}",
      otherWallet:
        "This page is for the Guardian Wallet the document names, {wallet}. The wallet connected is {connected}. Change the account in your wallet.",
      notRead: "The record could not be read just now. Try again.",
      statementNotChecked:
        "The record's statement is not signed by the address this website pins, or is not valid now. Nothing is signed.",
      grantAlone:
        "What the grant says: the agent may make this act alone. The document names your wallet all the same, so it needs your signature.",
      grantWithGuardian:
        "What the grant says: only with the Guardian Wallet's signature beside the agent's.",
      wordsHeading: "The words you sign",
      notToldHeading: "What this check does not tell",
      testRecord: "This is a test record.",
      declined: "The wallet did not sign. Nothing changed.",
      notPassing: "The signature the wallet gave does not pass the check, so it is not shown.",
      notPlainSignature:
        "The wallet did not give a plain signature of its key. The form takes no other from a Guardian Wallet.",
      signed:
        "Signed by both. Give this document back to your agent. It is not kept here: once you leave or reload this page it is gone.",
      contentFile:
        "The file the act is about (optional). It is hashed in this browser and compared with the document. It is not sent anywhere.",
      contentTooLarge: "This file is too large: this page reads files of at most 5 MB.",
      contentNotRead: "This file could not be read. Choose it again.",
      signBeforeLeft: "{time} UTC ({left} after this check)",
      left: {
        minute: "1 minute",
        minutes: "{count} minutes",
        hour: "1 hour",
        hours: "{count} hours",
        day: "1 day",
        days: "{count} days",
        pair: "{larger} and {smaller}",
      },
      check: "Check this document",
      sign: "Sign with the Guardian Wallet",
    });
    expect(LEGAL_BODY_COPY.done.grant.signAct).toBe("Sign an act beside the agent");
  });
});

// ── The route ──────────────────────────────────────────────────────────────────────────────────

describe("the route", () => {
  test("titled, kept out of search results, and the page brings its own providers", () => {
    expect(metadata).toEqual({ title: W.title, robots: { index: false, follow: false } });
    const element: ReactNode = SignActRoute();
    expect(isValidElement(element)).toBe(true);
    expect((element as { type: unknown }).type).toBe(SignActPage);
  });
});

// ── Each state ─────────────────────────────────────────────────────────────────────────────────

describe("each state, rendered", () => {
  test("not set up: the title, the intro and its sentence; no text box, no field, no button", () => {
    const html = render({ kind: "not_set_up" });
    expect(paragraphs(html)).toEqual([W.intro, W.notSetUp]);
    expect(html).toContain(escaped(W.title));
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<input");
    expect(controls(html)).toEqual([]);
  });

  test("nothing checked yet: the text box with the document as pasted, the content's field, the check; no sentence of a check", () => {
    const html = render(open({ kind: "none" }));
    expect(html).toContain(`>${escaped(WAITING_TEXT)}</textarea>`);
    expect(html).toContain(escaped(W.contentFile));
    expect(html.match(/<input\b[^>]*type="file"/g)).toHaveLength(2);
    expect(controls(html)).toEqual([W.check]);
    expect(paragraphs(html)).toEqual([W.intro]);
  });

  test("no wallet connected: a button to connect one beside the check", () => {
    const html = render(open({ kind: "none" }, { connected: null }));
    expect(controls(html)).toEqual([W.connectWallet, W.check]);
  });

  test("ready: the document field by field, what the grant says, Schedule A as served, the words to sign, every sentence the check does not tell, and the sign button", async () => {
    const { shown, record } = check(WAITING_TEXT);
    const ready = await shown;
    if (ready.kind !== "ready") throw new Error(ready.kind);
    // The reads of the click: the lookup and the Charter door, on the pinned base.
    expect(record.urls).toEqual([LOOKUP, DOOR]);
    const html = render(open(ready));
    const m = WAITING.typedData.message;
    const F = W.fields;

    expect(rows(html)).toEqual(
      expect.arrayContaining([
        [F.legalName, "Example Holdings LLC"],
        [F.filingNumber, "TEST-0001"],
        [F.agentId, "42"],
        [F.kind, "buy"],
        [F.amountUsd, "200.01 US dollars"],
        [F.issuedAt, "2026-10-07 18:00:00 UTC"],
        [F.signBefore, "2026-10-07 19:00:00 UTC (59 minutes after this check)"],
        [F.digest, agentActDigest(WAITING.typedData)],
      ]),
    );
    expect(m.legalName).toBe("Example Holdings LLC");
    expect(m.filingNumber).toBe("TEST-0001");

    const lines = paragraphs(html);
    expect(lines).toContain(W.grantWithGuardian);
    expect(lines).not.toContain(W.grantAlone);
    expect(lines).toContain(W.testRecord);

    // Schedule A as the record serves it, and the words as the document states them.
    const scheduleA: string = fixture.answer.charter.grants[0].scheduleA;
    expect(html).toContain(renderToString(createElement(LegalText, { text: scheduleA })));
    expect(html).toContain(escaped(W.wordsHeading));
    expect(outsideTextBox(html)).toContain(escaped(m.statement));

    // Every sentence the check does not tell, word for word and in its order.
    const { result } = await checkAgentActWithReasons({
      act: WAITING,
      answer: fixture.answer,
      recordUrl: LOOKUP,
      nowSeconds: NOW,
      manifest: fixture.charterDoor.manifest,
      chain: NODE,
    });
    expect(result.notTold.length).toBeGreaterThan(4);
    expect(html).toContain(escaped(W.notToldHeading));
    const items = [...html.matchAll(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/g)].map((x) => decode(x[1] ?? ""));
    const notTold = items.filter((item) => result.notTold.includes(item));
    expect(notTold).toEqual(result.notTold);
    for (const sentence of result.notTold) expect(html).toContain(escaped(sentence));

    expect(controls(html)).toEqual([W.check, W.sign]);
  });

  test("ready: the record not a test, no test line; a grant that lets the agent act alone, its own line", async () => {
    const ready = await check(WAITING_TEXT).shown;
    if (ready.kind !== "ready") throw new Error(ready.kind);
    const notTest = paragraphs(render(open({ ...ready, act: { ...ready.act, testRecord: false } })));
    expect(notTest).not.toContain(W.testRecord);
    const alone = paragraphs(render(open({ ...ready, act: { ...ready.act, grantSays: "agent_alone" } })));
    expect(alone).toContain(W.grantAlone);
    expect(alone).not.toContain(W.grantWithGuardian);
  });

  test("ready: the time left to sign is counted from the clock of the check", async () => {
    // The fixture's clock is 18:01:00, 59 minutes before the sign-before time. A second later,
    // 58 minutes and 59 seconds are left: 58 whole minutes.
    expect(Number(WAITING.typedData.message.signBefore) - NOW).toBe(59 * 60);
    const later = await check(WAITING_TEXT, { nowSeconds: NOW + 1 }).shown;
    if (later.kind !== "ready") throw new Error(later.kind);
    expect(later.act.checkedAt).toBe(NOW + 1);
    expect(rows(render(open(later)))).toContainEqual([
      W.fields.signBefore,
      "2026-10-07 19:00:00 UTC (58 minutes after this check)",
    ]);
    // The document's other time is shown alone.
    expect(rows(render(open(later)))).toContainEqual([W.fields.issuedAt, "2026-10-07 18:00:00 UTC"]);
  });

  test("ready with the content given: hashed and compared, so the check no longer says it was not given", async () => {
    expect(keccak256(CONTENT)).toBe(WAITING.typedData.message.contentHash);
    const without = await check(WAITING_TEXT).shown;
    const withIt = await check(WAITING_TEXT, { contentFile: contentFileOf(CONTENT) }).shown;
    if (without.kind !== "ready" || withIt.kind !== "ready") throw new Error("not ready");
    const notGiven = "The content was not given, so its hash was not compared.";
    expect(without.act.notTold).toContain(notGiven);
    expect(withIt.act.notTold).not.toContain(notGiven);
  });

  test("a content file over 5 MB: refused with its sentence, and no file kept; 5 MB itself, or no file, is taken", () => {
    expect(MAX_CONTENT_FILE_BYTES).toBe(5 * 1024 * 1024);
    const atLimit = { size: 5 * 1024 * 1024 };
    const over = { size: 5 * 1024 * 1024 + 1 };
    expect(contentChosen(atLimit)).toEqual({ content: atLimit, shown: { kind: "none" } });
    expect(contentChosen(null)).toEqual({ content: null, shown: { kind: "none" } });
    expect(contentChosen(over)).toEqual({ content: null, shown: { kind: "content_too_large" } });

    const html = render(open({ kind: "content_too_large" }));
    expect(paragraphs(html)).toEqual([W.intro, W.contentTooLarge]);
    expectNothingOfTheRecord(html);
  });

  test("a content file the browser cannot read at the check: its sentence, and nothing of the record is read", async () => {
    const { shown, record } = check(WAITING_TEXT, { contentFile: UNREADABLE });
    const at = await shown;
    expect(at).toEqual({ kind: "content_not_read" });
    expect(record.urls).toEqual([]);
    const html = render(open(at));
    expect(paragraphs(html)).toEqual([W.intro, W.contentNotRead]);
    expectNothingOfTheRecord(html);
  });

  test("a content file the browser cannot read at the sign click: its sentence, nothing of the record is read, and the wallet is neither moved nor asked", async () => {
    const s = signing(WAITING_TEXT, async () => GUARDIAN_SIGNATURE, { contentFile: UNREADABLE });
    expect(await s.shown).toEqual({ kind: "content_not_read" });
    expect(s.record.urls).toEqual([]);
    expect(s.switchChain).not.toHaveBeenCalled();
    expect(s.sign).not.toHaveBeenCalled();
    expect(s.downloads).toEqual([]);
  });

  test("the content field: a new turn is a new field, so a file let go can be chosen again", () => {
    const keyOf = (contentField: number) => {
      const tree = SignActPanel({ page: open({ kind: "content_not_read" }, { contentField }), on: NO_CLICKS });
      const field = fileFields(tree).find((el) => el.props.accept === undefined);
      if (field === undefined) throw new Error("no content field");
      return (field as unknown as { key: string | null }).key;
    };
    expect(keyOf(0)).toBe("0");
    expect(keyOf(1)).toBe("1");
  });

  test("the content field: a file the page does not keep is not left named in it", () => {
    for (const kept of [true, false]) {
      const tree = SignActPanel({ page: open({ kind: "none" }), on: { ...NO_CLICKS, contentFile: () => kept } });
      const field = fileFields(tree).find((el) => el.props.accept === undefined);
      if (field === undefined) throw new Error("no content field");
      const target = { files: [{ size: 1 }], value: "C:\\fakepath\\content.bin" };
      field.props.onChange({ target });
      expect(target.value, `kept ${String(kept)}`).toBe(kept ? "C:\\fakepath\\content.bin" : "");
    }
  });

  test("Schedule A is the one of the grant as it stands, read as the check reads it: the first grant, its digest the document's exactly", async () => {
    const scheduleA: string = fixture.answer.charter.grants[0].scheduleA;
    // Another entry after the first, with the same digest: its Schedule A is never shown.
    const second = answerCopy();
    const elsewhere = { ...second.charter.grants[0], scheduleA: "Another grant's Schedule A." };
    delete second.charter.grants[0].scheduleA;
    second.charter.grants.push(elsewhere);
    // The first grant's digest served in capitals: the check still reads the grant, and the page
    // shows no Schedule A, since the digest is not the document's exactly.
    const capitals = answerCopy();
    const digest: string = capitals.charter.grants[0].digest;
    capitals.charter.grants[0].digest = `0x${digest.slice(2).toUpperCase()}`;
    expect(capitals.charter.grants[0].digest).not.toBe(digest);

    const asServed = await check(WAITING_TEXT).shown;
    const notFirst = await check(WAITING_TEXT, { served: { [LOOKUP]: json(second) } }).shown;
    const notExactly = await check(WAITING_TEXT, { served: { [LOOKUP]: json(capitals) } }).shown;
    if (asServed.kind !== "ready" || notFirst.kind !== "ready" || notExactly.kind !== "ready")
      throw new Error("not ready");
    expect(asServed.act.scheduleA).toBe(scheduleA);
    expect(notFirst.act.scheduleA).toBeNull();
    expect(notExactly.act.scheduleA).toBeNull();
    expect(render(open(notFirst))).not.toContain("Another grant&#x27;s Schedule A.");
  });

  test("refused: each reason's sentence, in the check's order, and no sign button", async () => {
    const revoked = answerCopy();
    revoked.charter.grants[0].state = "revoked";
    const shown = await check(WAITING_TEXT, { served: { [LOOKUP]: json(revoked) } }).shown;
    expect(shown).toEqual({
      kind: "refused",
      sentences: [
        ACT_CHECK_SENTENCES.guardian_signature_missing,
        ACT_CHECK_SENTENCES.grant_revoked,
      ],
    });
    const html = render(open(shown));
    expect(paragraphs(html)).toEqual([
      W.intro,
      ACT_CHECK_SENTENCES.guardian_signature_missing,
      ACT_CHECK_SENTENCES.grant_revoked,
    ]);
    expect(controls(html)).toEqual([W.check]);

    // The amount changed by one digit after the agent signed.
    const changed = actCopy("waitsForGuardian");
    changed.typedData.message.amountUsd = "200.02";
    const refused = await check(pasted(changed)).shown;
    if (refused.kind !== "refused") throw new Error(refused.kind);
    expect(paragraphs(render(open(refused)))).toContain(ACT_CHECK_SENTENCES.agent_signature_not_valid);
    expect(controls(render(open(refused)))).not.toContain(W.sign);
  });

  test("another wallet: both addresses, nothing of the record, no sign button, and nothing was read", async () => {
    const other = stranger().address;
    const { shown, record } = check(WAITING_TEXT, { connected: other });
    const at = await shown;
    expect(at).toEqual({ kind: "other_wallet", guardianWallet: GUARDIAN, connected: other });
    expect(record.urls).toEqual([]);
    const html = render(open(at, { connected: other }));
    expect(paragraphs(html)).toEqual([
      W.intro,
      fillCopy(W.otherWallet, { wallet: GUARDIAN, connected: other }),
    ]);
    expectNothingOfTheRecord(html);
  });

  test("no wallet: the Guardian Wallet the document names, to connect, and nothing was read", async () => {
    const { shown, record } = check(WAITING_TEXT, { connected: null });
    const at = await shown;
    expect(at).toEqual({ kind: "connect", guardianWallet: GUARDIAN });
    expect(record.urls).toEqual([]);
    const html = render(open(at, { connected: null }));
    expect(paragraphs(html)).toEqual([W.intro, fillCopy(W.connect, { wallet: GUARDIAN })]);
    expectNothingOfTheRecord(html);
  });

  test("the stops before any read: not JSON, too large, not in the form, no Guardian Wallet named, another chain", async () => {
    const lend = actCopy("waitsForGuardian");
    lend.typedData.message.kind = "lend";
    const stops: [string, ReturnType<typeof check>][] = [
      [W.notJson, check("not json")],
      [W.tooLarge, check("x".repeat(100_001))],
      [ACT_CHECK_SENTENCES.kind_unknown, check(pasted(lend))],
      [W.noGuardianNamed, check(pasted(fixture.acts.agentAlone))],
      [
        fillCopy(W.otherChain, { document: String(CHAIN), website: "1" }),
        check(WAITING_TEXT, { pins: { ...PINS, chainId: 1 } }),
      ],
    ];
    for (const [sentence, { shown, record }] of stops) {
      const html = render(open(await shown));
      expect(paragraphs(html), sentence).toEqual([W.intro, sentence]);
      expectNothingOfTheRecord(html);
      expect(record.urls, sentence).toEqual([]);
    }
  });

  test("the record not read: a lookup that fails, and a node that cannot be read (the check throws); no sign button", async () => {
    const failing = await check(WAITING_TEXT, { served: { [LOOKUP]: json({}, 503) } }).shown;
    const noNode = actCopy("waitsForGuardian");
    // An Agent Key's signature that is not a plain one: the check asks the node, which fails.
    noNode.signatures.agentKey = `0x${"ab".repeat(70)}`;
    const thrown = await check(pasted(noNode), { chain: NO_NODE }).shown;
    for (const shown of [failing, thrown]) {
      expect(shown).toEqual({ kind: "not_read" });
      const html = render(open(shown));
      expect(paragraphs(html)).toEqual([W.intro, W.notRead]);
      expectNothingOfTheRecord(html);
    }
  });

  test("a statement the pinned attestor did not sign: its sentence, and nothing of the record", async () => {
    const pins = { ...PINS, attestor: stranger().address };
    const shown = await check(WAITING_TEXT, { pins }).shown;
    expect(shown).toEqual({ kind: "statement_not_checked" });
    const html = render(open(shown));
    expect(paragraphs(html)).toEqual([W.intro, W.statementNotChecked]);
    expectNothingOfTheRecord(html);
  });

  test("a document signed by both already: its verdict and the document, nothing to sign", async () => {
    const shown = await check(pasted(fixture.acts.signedByBoth)).shown;
    if (shown.kind !== "signed_by_both") throw new Error(shown.kind);
    const html = render(open(shown, { text: pasted(fixture.acts.signedByBoth) }));
    expect(paragraphs(html)).toContain(W.signed);
    expect(rows(html)).toContainEqual([W.fields.legalName, "Example Holdings LLC"]);
    expect(controls(html)).toEqual([W.check]);
  });

  test("signed: the document's text, the signature alone, a copy button for each, and the download made in the browser", async () => {
    const s = signing(WAITING_TEXT, async () => GUARDIAN_SIGNATURE);
    const shown = await s.shown;
    if (shown.kind !== "signed") throw new Error(shown.kind);
    const expected = actCopy("waitsForGuardian");
    expected.signatures.guardianWallet = GUARDIAN_SIGNATURE;
    expect(JSON.parse(shown.text)).toStrictEqual(expected);
    expect(shown.signature).toBe(GUARDIAN_SIGNATURE);
    expect(s.downloads).toEqual([shown.text]);
    const name = `agent-act-${agentActDigest(WAITING.typedData).slice(0, 10)}.json`;
    expect(shown.download).toEqual({ href: DOWNLOAD_HREF, name });

    const html = render(open(shown));
    expect(paragraphs(html)).toContain(W.signed);
    expect(outsideTextBox(html)).toContain(escaped(shown.text));
    expect(html).toContain(`>${GUARDIAN_SIGNATURE}<`);
    expect(controls(html)).toEqual([
      W.check,
      W.copyDocument,
      `${W.download} -> ${DOWNLOAD_HREF}`,
      W.copySignature,
    ]);
    expect(html).toContain(`download="${name}"`);
    expect(s.sign).toHaveBeenCalledTimes(1);
  });

  test("the copy buttons hand the page the document's text and the signature alone", async () => {
    const shown = await signing(WAITING_TEXT, async () => GUARDIAN_SIGNATURE).shown;
    if (shown.kind !== "signed") throw new Error(shown.kind);
    const copied: string[] = [];
    const tree = SignActPanel({ page: open(shown), on: { ...NO_CLICKS, copy: (t) => copied.push(t) } });
    for (const label of [W.copyDocument, W.copySignature]) clickOf(tree, label)();
    expect(copied).toEqual([shown.text, GUARDIAN_SIGNATURE]);
  });

  test("the wallet did not sign: its sentence, nothing changed", async () => {
    const shown = await signing(WAITING_TEXT, async () => {
      throw new Error("User rejected the request.");
    }).shown;
    expect(shown).toEqual({ kind: "declined" });
    expect(paragraphs(render(open(shown)))).toEqual([W.intro, W.declined]);
  });

  test("dropped: its sentence and the check's, and the signature appears nowhere in the markup", async () => {
    const theirs = await stranger().signTypedData(WAITING.typedData);
    const s = signing(WAITING_TEXT, async () => theirs);
    const shown = await s.shown;
    expect(shown).toEqual({
      kind: "dropped",
      sentence: ACT_CHECK_SENTENCES.guardian_signature_not_valid,
    });
    expect(s.downloads).toEqual([]);
    const html = render(open(shown));
    expect(paragraphs(html)).toEqual([
      W.intro,
      W.notPassing,
      ACT_CHECK_SENTENCES.guardian_signature_not_valid,
    ]);
    expect(html.toLowerCase()).not.toContain(theirs.slice(2).toLowerCase());
    expect(html.toLowerCase()).not.toContain(theirs.slice(2, 40).toLowerCase());
  });

  test("the node read before the gate, then not after the wallet signed: not read, no download, and the signature appears nowhere", async () => {
    const node = nodeAnswering(1);
    const s = signing(pasted(signedByAccount()), async () => GUARDIAN_SIGNATURE, { chain: node });
    const shown = await s.shown;
    expect(shown).toEqual({ kind: "not_read" });
    // The wallet signed, then the check of the completed document could not ask the node.
    expect(s.sign).toHaveBeenCalledTimes(1);
    expect(node.calls).toBe(2);
    expect(s.downloads).toEqual([]);
    const signature = GUARDIAN_SIGNATURE.slice(2).toLowerCase();
    expect(JSON.stringify(shown).toLowerCase()).not.toContain(signature);
    const html = render(open(shown));
    expect(paragraphs(html)).toEqual([W.intro, W.notRead]);
    expect(html.toLowerCase()).not.toContain(signature);
    expect(html.toLowerCase()).not.toContain(signature.slice(0, 40));
  });

  test("not a plain signature of a key: its sentence, and the signature appears nowhere", async () => {
    const long: Hex = `${GUARDIAN_SIGNATURE}00`;
    const s = signing(WAITING_TEXT, async () => long);
    const shown = await s.shown;
    expect(shown).toEqual({ kind: "not_plain_signature" });
    expect(s.downloads).toEqual([]);
    const html = render(open(shown));
    expect(paragraphs(html)).toEqual([W.intro, W.notPlainSignature]);
    expect(html.toLowerCase()).not.toContain(GUARDIAN_SIGNATURE.slice(2, 40).toLowerCase());
  });

  test("a click on its way: the clicked button busy and every control held", () => {
    const html = render(open({ kind: "none" }, { busy: "check" }));
    expect(html).toMatch(/<textarea\b[^>]*readonly=""/i);
    for (const input of html.match(/<input\b[^>]*>/g) ?? []) expect(input).toContain('disabled=""');
    expect(html).toMatch(/<button\b[^>]*disabled=""[^>]*>/);
  });
});

// ── The buttons hand the page their clicks ─────────────────────────────────────────────────────

type Clickable = { props: { onClick?: () => void; children?: ReactNode } };

/** Every element of `node` with an `onClick`, depth first. */
function clickables(node: ReactNode): Clickable[] {
  if (Array.isArray(node)) return node.flatMap(clickables);
  if (!isValidElement(node)) return [];
  const el = node as Clickable;
  return [...(el.props.onClick ? [el] : []), ...clickables(el.props.children)];
}
type FileField = {
  props: { type?: string; accept?: string; onChange: (e: { target: { files: unknown; value: string } }) => void };
};
/** Every file field of `node`, depth first. */
function fileFields(node: ReactNode): FileField[] {
  if (Array.isArray(node)) return node.flatMap(fileFields);
  if (!isValidElement(node)) return [];
  const el = node as unknown as FileField & { props: { children?: ReactNode } };
  return [...(el.props.type === "file" ? [el] : []), ...fileFields(el.props.children)];
}
/** The click of the element whose words are `label`. */
function clickOf(tree: ReactNode, label: string): () => void {
  const onClick = clickables(tree).find((el) => textOf(el.props.children) === label)?.props.onClick;
  if (onClick === undefined) throw new Error(`nothing to click reads ${label}`);
  return onClick;
}
function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  return "";
}

describe("the clicks", () => {
  test("check, sign and connect each hand the page their own click", async () => {
    const ready = await check(WAITING_TEXT).shown;
    if (ready.kind !== "ready") throw new Error(ready.kind);
    const handed: string[] = [];
    const on: SignActClicks = {
      ...NO_CLICKS,
      connect: () => handed.push("connect"),
      check: () => handed.push("check"),
      sign: () => handed.push("sign"),
    };
    const tree = SignActPanel({ page: open(ready, { connected: null }), on });
    for (const label of [W.connectWallet, W.check, W.sign]) clickOf(tree, label)();
    expect(handed).toEqual(["connect", "check", "sign"]);
  });
});

// ── The time left to sign ──────────────────────────────────────────────────────────────────────

describe("the time left to sign", () => {
  const MINUTE = 60;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  test("whole minutes under an hour", () => {
    expect(timeLeft(MINUTE)).toBe("1 minute");
    expect(timeLeft(58 * MINUTE)).toBe("58 minutes");
    expect(timeLeft(59 * MINUTE)).toBe("59 minutes");
    expect(timeLeft(HOUR - 1)).toBe("59 minutes");
    expect(timeLeft(2 * MINUTE - 1)).toBe("1 minute");
  });

  test("hours and minutes from an hour to under two days", () => {
    expect(timeLeft(HOUR)).toBe("1 hour");
    expect(timeLeft(HOUR + MINUTE)).toBe("1 hour and 1 minute");
    expect(timeLeft(5 * HOUR + 12 * MINUTE)).toBe("5 hours and 12 minutes");
    expect(timeLeft(2 * HOUR)).toBe("2 hours");
    expect(timeLeft(47 * HOUR + 59 * MINUTE)).toBe("47 hours and 59 minutes");
    expect(timeLeft(2 * DAY - 1)).toBe("47 hours and 59 minutes");
  });

  test("days and hours from two days on", () => {
    expect(timeLeft(2 * DAY)).toBe("2 days");
    expect(timeLeft(2 * DAY + HOUR)).toBe("2 days and 1 hour");
    expect(timeLeft(3 * DAY + 4 * HOUR)).toBe("3 days and 4 hours");
    expect(timeLeft(3 * DAY + 4 * HOUR + 59 * MINUTE)).toBe("3 days and 4 hours");
  });

  test("the words are the copy's", () => {
    expect(timeLeft(3 * DAY + 4 * HOUR)).toBe(
      fillCopy(W.left.pair, {
        larger: fillCopy(W.left.days, { count: "3" }),
        smaller: fillCopy(W.left.hours, { count: "4" }),
      }),
    );
  });
});

// ── What is shown, for the wallet connected now ────────────────────────────────────────────────

describe("the wallet connected now", () => {
  test("a check is shown only to the wallet it was made for, in any letter case, and for the text it checked; the signed document stays", async () => {
    const ready = await check(WAITING_TEXT).shown;
    const signed = await signing(WAITING_TEXT, async () => GUARDIAN_SIGNATURE).shown;
    const other = stranger().address;
    const last = { by: GUARDIAN, text: WAITING_TEXT, shown: ready };
    expect(shownNow(last, GUARDIAN, WAITING_TEXT)).toBe(ready);
    expect(shownNow(last, GUARDIAN.toLowerCase() as Address, WAITING_TEXT)).toBe(ready);
    expect(shownNow(last, other, WAITING_TEXT)).toEqual({ kind: "none" });
    expect(shownNow(last, null, WAITING_TEXT)).toEqual({ kind: "none" });
    // The stop for no wallet goes once a wallet is connected.
    expect(
      shownNow(
        { by: null, text: WAITING_TEXT, shown: { kind: "connect", guardianWallet: GUARDIAN } },
        GUARDIAN,
        WAITING_TEXT,
      ),
    ).toEqual({ kind: "none" });
    // Another text in the box than the one checked (a file read that ended after the check
    // began): nothing of that check is shown.
    expect(shownNow(last, GUARDIAN, pasted(fixture.acts.signedByBoth))).toEqual({ kind: "none" });
    expect(shownNow(last, GUARDIAN, `${WAITING_TEXT}\n`)).toEqual({ kind: "none" });
    for (const connected of [GUARDIAN, other, null])
      for (const text of [WAITING_TEXT, ""])
        expect(shownNow({ by: GUARDIAN, text: WAITING_TEXT, shown: signed }, connected, text)).toBe(
          signed,
        );
  });
});

// ── The files ──────────────────────────────────────────────────────────────────────────────────

describe("the page's files", () => {
  const source = (file: string) =>
    readFileSync(join(import.meta.dirname, "..", "src", "components", "legalBody", file), "utf8");
  const FILES = ["SignActPage.tsx", "SignActPanel.tsx"];

  test("keep nothing and send nothing: no storage, no other API, no POST, no console", () => {
    for (const file of FILES)
      for (const word of [
        "localStorage",
        "sessionStorage",
        "indexedDB",
        "document.cookie",
        "API_URL",
        '"POST"',
        "console.",
      ])
        expect(source(file), `${file}: ${word}`).not.toContain(word);
  });

  test("the wallet signs through wagmi's core action with the site's config, for the Guardian Wallet the document names: no mutation keeps the signature", () => {
    // The runner has no browser, so the page's clicks never run here: what is pinned is the
    // structure that leaves no mutation to hold a signature (no mutation hook signs, the core
    // action does, with the config of the site's provider), and the account the request is for,
    // which wagmi holds to the wallet's accounts before the wallet opens.
    const page = source("SignActPage.tsx");
    expect(page).not.toContain("useSignTypedData");
    expect(page).not.toContain("useMutation");
    expect(page).toMatch(/import \{[^}]*\bsignTypedData\b[^}]*\} from "wagmi\/actions";/);
    expect(page).toMatch(/import \{[^}]*\buseConfig\b[^}]*\} from "wagmi";/);
    expect(page).toContain("const config = useConfig();");
    expect(page).toMatch(
      /\bsign: \(typedData\) =>\s*signTypedData\(config, \{\s*\.\.\.typedData,\s*account: typedData\.message\.guardianWallet,?\s*\}\)/,
    );
    expect(page.match(/\bsignTypedData\(/g)).toHaveLength(1);
  });

  test("the page reads on a click only: no effect in either file", () => {
    for (const file of FILES) expect(source(file), file).not.toMatch(/use(Layout|Insertion)?Effect\b/);
  });

  test("import the check only from the generated file", () => {
    for (const file of FILES) {
      const imports = [...source(file).matchAll(/from "([^"]+)"/g)].map((m) => m[1] ?? "");
      for (const path of imports.filter((p) => /actCheck|agentAct/i.test(p)))
        expect(path, file).toBe("@/lib/legalBody/actCheck/reference.gen.js");
    }
  });
});
