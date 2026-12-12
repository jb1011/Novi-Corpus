"use client";

import { useState, useSyncExternalStore } from "react";
import { type Address, type Hex, http } from "viem";
import { useConfig, useConnect, useConnection, useConnectors, useSwitchChain } from "wagmi";
import { signTypedData } from "wagmi/actions";
import { Wordmark } from "@/components/landing/Wordmark";
import { Web3Provider } from "@/components/providers/Web3Provider";
import { PUBLIC_API_ORIGIN, RECORD_ATTESTOR } from "@/lib/api/config";
import { arcTestnet } from "@/lib/chain";
import {
  type ActChainReader,
  type ActCheckResult,
  type AgentActWire,
  agentActNodeReader,
} from "@/lib/legalBody/actCheck/reference.gen.js";
import {
  type AfterReading,
  type BeforeReading,
  type RecordPins,
  type RecordRead,
  type SignActOutcome,
  type WagmiAgentActTypedData,
  actFromText,
  afterReading,
  beforeReading,
  readRecordForAct,
  recordPins,
  signBesideAgent,
} from "@/lib/legalBody/actSigning";
import { sameAddress } from "@/lib/legalBody/flow";
import {
  type ActOnScreen,
  type SignActBusy,
  type SignActClicks,
  SignActPanel,
  type SignActShown,
} from "./SignActPanel";

/**
 * `/legal-body/sign-act`: the page where the Guardian of a legal body signs, with the Guardian
 * Wallet, an act the agent already signed. The rules are `actSigning.ts`'s, and the check is the
 * backend's reference check, generated (`reference.gen.js`); this file wires them to the wallet
 * and to the panel.
 *
 * The page holds the text, the optional content file and the last outcome in memory only, and
 * writes them nowhere: a reload empties it. The wallet signs through wagmi's core action, not a
 * mutation hook, so no query cache keeps a signature either. Every read of the record and every
 * wallet prompt follows a click ("Connect a wallet", "Check this document", "Sign with the
 * Guardian Wallet"); no effect reads or asks anything.
 */

/** The website's pins: the record's base and the attestor of its statements, for its chain.
 *  Null until the host sets both, and the page then checks and signs nothing. */
const PINS = recordPins(PUBLIC_API_ORIGIN, RECORD_ATTESTOR, arcTestnet.id);

/** The website chain's node, for an Agent Key that holds code. It is read only by the check. */
const NODE = agentActNodeReader(http(arcTestnet.rpcUrls.default.http[0]));

/** The browser's `fetch`, never called as another object's method. */
const browserFetch: typeof fetch = (input, init) => fetch(input, init);

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A file this large holds more than the most characters a document may have (four bytes each,
 *  at most), so it is not read. */
const MAX_DOCUMENT_FILE_BYTES = 400_000;

/** The largest content file the page reads: 5 MB. */
export const MAX_CONTENT_FILE_BYTES = 5 * 1024 * 1024;

const NOTHING: SignActShown = { kind: "none" };
const NOT_READ: SignActShown = { kind: "not_read" };
const CONTENT_NOT_READ: SignActShown = { kind: "content_not_read" };

/** A content file as the page holds it: the click reads its bytes from it. */
type ContentFile = { arrayBuffer(): Promise<ArrayBuffer> };

/** The content file's bytes, read at the click: undefined for no file chosen, null for a file the
 *  browser cannot read now (changed or removed since it was chosen). */
async function bytesOf(file: ContentFile | null | undefined): Promise<Uint8Array | null | undefined> {
  if (file === null || file === undefined) return undefined;
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

// ── From the rules' answers to what the page shows ───────────────────────────────────────────

/** What the page shows, and the wallet connected and the text in the box at the click that made
 *  it. */
export type LastShown = { by: Address | null; text: string; shown: SignActShown };

/**
 * What the page shows for the wallet connected and the text in the box now: a click's outcome only
 * while the wallet of that click is still the one connected, in any letter case, so a check of the
 * record is never left on screen for another wallet, and while the box holds the text that click
 * read, so a check is never shown beside another document. The signed document stays: it is the
 * Guardian's own.
 */
export function shownNow(last: LastShown, connected: Address | null, text: string): SignActShown {
  if (last.shown.kind === "signed") return last.shown;
  const same = last.by === null ? connected === null : sameAddress(last.by, connected);
  return same && last.text === text ? last.shown : NOTHING;
}

/** A content file chosen: kept when it is at most 5 MB, or none for none chosen; a larger one is
 *  refused with its sentence, and no file is kept. */
export function contentChosen<F extends { size: number }>(
  file: F | null,
): { content: F | null; shown: SignActShown } {
  if (file !== null && file.size > MAX_CONTENT_FILE_BYTES)
    return { content: null, shown: { kind: "content_too_large" } };
  return { content: file, shown: NOTHING };
}

function shownBefore(
  before: Exclude<BeforeReading, { kind: "to_read" }>,
  websiteChainId: number,
): SignActShown {
  switch (before.kind) {
    case "not_in_form":
      return { kind: "not_in_form", sentence: before.sentence };
    case "no_guardian_named":
      return { kind: "no_guardian_named" };
    case "other_chain":
      return { kind: "other_chain", documentChainId: before.documentChainId, websiteChainId };
    case "connect":
      return { kind: "connect", guardianWallet: before.guardianWallet };
    case "other_wallet":
      return {
        kind: "other_wallet",
        guardianWallet: before.guardianWallet,
        connected: before.connected,
      };
  }
}

function shownRead(read: Exclude<RecordRead, { kind: "read" }>): SignActShown {
  return read.kind === "not_read" ? NOT_READ : { kind: "statement_not_checked" };
}

function shownAfter(
  after: AfterReading,
  wire: AgentActWire,
  read: Extract<RecordRead, { kind: "read" }>,
  checkedAt: number,
): SignActShown {
  switch (after.kind) {
    case "ready":
      return { kind: "ready", act: onScreen(wire, after.result, read, checkedAt) };
    case "signed_by_both":
      return { kind: "signed_by_both", act: onScreen(wire, after.result, read, checkedAt) };
    case "refused":
      return { kind: "refused", sentences: after.reasons.map((r) => r.sentence) };
  }
}

function onScreen(
  wire: AgentActWire,
  result: ActCheckResult,
  read: Extract<RecordRead, { kind: "read" }>,
  checkedAt: number,
): ActOnScreen {
  const message = wire.typedData.message;
  return {
    message,
    digest: result.digest,
    grantSays: result.grantSays,
    scheduleA: scheduleAOf(read.answer, message.grantDigest),
    notTold: result.notTold,
    testRecord: read.testRecord,
    checkedAt,
  };
}

/** The Schedule A the record serves for the grant as it stands, the first of the block's grants
 *  as the check reads it, as served, when its digest is the one the document recites, exactly;
 *  null otherwise. */
function scheduleAOf(answer: unknown, grantDigest: string): string | null {
  const grants = field(field(answer, "charter"), "grants");
  if (!Array.isArray(grants)) return null;
  const grant: unknown = grants[0];
  const scheduleA = field(grant, "scheduleA");
  return field(grant, "digest") === grantDigest && typeof scheduleA === "string" ? scheduleA : null;
}

function field(v: unknown, key: string): unknown {
  return typeof v === "object" && v !== null && !Array.isArray(v) && Object.hasOwn(v, key)
    ? (v as Record<string, unknown>)[key]
    : undefined;
}

/** The file's name: the first ten characters of the document's digest. */
function downloadName(digest: Hex | null): string {
  return digest === null ? "agent-act.json" : `agent-act-${digest.slice(0, 10)}.json`;
}

/**
 * The click "Check this document": the content file chosen, read first, and a file the browser
 * cannot read stops here, before anything of the record is read; the text read as JSON; the
 * document alone and the page's own rules, before anything is read (`beforeReading`); then the
 * record, read from the pinned base (`readRecordForAct`); then the reference check and the gate
 * (`afterReading`), at the click's clock. A chain node that cannot be read makes the check throw,
 * by design: that, and any read that failed, is "the record could not be read just now", with
 * nothing to sign.
 */
export async function checkDocument(p: {
  text: string;
  connected: Address | null;
  pins: RecordPins;
  nowSeconds: number;
  fetchFn: typeof fetch;
  chain: ActChainReader;
  contentFile?: ContentFile | null;
}): Promise<SignActShown> {
  const content = await bytesOf(p.contentFile);
  if (content === null) return CONTENT_NOT_READ;
  const parsed = actFromText(p.text);
  if (!parsed.ok) return { kind: "text", problem: parsed.problem };
  try {
    const before = await beforeReading(parsed.act, {
      connected: p.connected,
      chainId: p.pins.chainId,
      nowSeconds: p.nowSeconds,
    });
    if (before.kind !== "to_read") return shownBefore(before, p.pins.chainId);
    const read = await readRecordForAct(p.fetchFn, p.pins, before.wire, p.nowSeconds);
    if (read.kind !== "read") return shownRead(read);
    const after = await afterReading(parsed.act, read, {
      nowSeconds: p.nowSeconds,
      chain: p.chain,
      content,
    });
    return shownAfter(after, before.wire, read, p.nowSeconds);
  } catch {
    return NOT_READ;
  }
}

/**
 * The click "Sign with the Guardian Wallet" (`signBesideAgent`): the content file chosen, read
 * first, and a file the browser cannot read stops here, before anything of the record is read and
 * before the wallet is asked; then every rule and the record again, then the wallet, then the
 * check of the completed document. Only a document that passes is shown, with a link to it made
 * in this browser (`downloadHref`); a signature that does not pass is dropped, and a node that
 * cannot be read drops it too.
 */
export async function signDocument(p: {
  text: string;
  pins: RecordPins;
  connected: Address | null;
  walletChainId: number | undefined;
  now: () => number;
  fetchFn: typeof fetch;
  chain: ActChainReader;
  contentFile?: ContentFile | null;
  switchChain: (chainId: number) => Promise<unknown>;
  sign: (typedData: WagmiAgentActTypedData) => Promise<Hex>;
  downloadHref: (text: string) => string;
}): Promise<SignActShown> {
  const content = await bytesOf(p.contentFile);
  if (content === null) return CONTENT_NOT_READ;
  const parsed = actFromText(p.text);
  if (!parsed.ok) return { kind: "text", problem: parsed.problem };
  let outcome: SignActOutcome;
  try {
    outcome = await signBesideAgent({
      act: parsed.act,
      pins: p.pins,
      connected: p.connected,
      walletChainId: p.walletChainId,
      now: p.now,
      fetchFn: p.fetchFn,
      chain: p.chain,
      content,
      switchChain: p.switchChain,
      sign: p.sign,
    });
  } catch {
    return NOT_READ;
  }
  switch (outcome.kind) {
    case "signed":
      return {
        kind: "signed",
        text: outcome.text,
        signature: outcome.signature,
        download: { href: p.downloadHref(outcome.text), name: downloadName(outcome.result.digest) },
      };
    case "declined":
      return { kind: "declined" };
    case "dropped":
      // The document was in the form before the wallet signed: only its signature can make the
      // completed one not so, by not being a plain signature of a key.
      return outcome.reason === "act_malformed"
        ? { kind: "not_plain_signature" }
        : { kind: "dropped", sentence: outcome.sentence };
    case "stopped": {
      const at = outcome.at;
      switch (at.kind) {
        case "not_in_form":
        case "no_guardian_named":
        case "other_chain":
        case "connect":
        case "other_wallet":
          return shownBefore(at, p.pins.chainId);
        case "not_read":
        case "statement_not_checked":
          return shownRead(at);
        case "refused":
          return { kind: "refused", sentences: at.reasons.map((r) => r.sentence) };
        default:
          // Not met for a text unchanged since its check, which the page holds: nothing is
          // shown, and a check starts over.
          return NOTHING;
      }
    }
  }
}

// ── The page ─────────────────────────────────────────────────────────────────────────────────

/** The page under its own providers: no session and no sign-in, a wallet connection is enough. */
export function SignActPage() {
  return (
    <Web3Provider>
      <SignActFrame />
    </Web3Provider>
  );
}

const noSubscription = () => () => {};

/** The server renders the frame alone: the wallet's connection lives in this browser only. */
function SignActFrame() {
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  return (
    <div className="flex flex-1 flex-col bg-paper font-sans text-ink">
      <header className="mx-auto flex h-16 w-full max-w-[760px] items-center px-6">
        <Wordmark />
      </header>
      <main className="mx-auto w-full max-w-[760px] flex-1 px-6 py-10">
        {hydrated && <SignAct />}
      </main>
    </div>
  );
}

function SignAct() {
  const { address, chainId: walletChainId } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const switchChain = useSwitchChain();
  // The site's wagmi config, for the core action that signs: it keeps no mutation of its own.
  const config = useConfig();
  const connected: Address | null = address ?? null;

  const [text, setText] = useState("");
  const [content, setContent] = useState<File | null>(null);
  const [contentField, setContentField] = useState(0);
  const [last, setLast] = useState<LastShown>({ by: null, text: "", shown: NOTHING });
  const [busy, setBusy] = useState<SignActBusy | null>(null);

  /** The outcome shown from now on; the link to a signed document shown before is let go. A
   *  content file the click could not read is let go too, and its field emptied, so it can be
   *  chosen again. */
  function show(next: LastShown) {
    setLast((before) => {
      if (before.shown.kind === "signed" && before.shown !== next.shown)
        URL.revokeObjectURL(before.shown.download.href);
      return next;
    });
    if (next.shown.kind === "content_not_read") {
      setContent(null);
      setContentField((n) => n + 1);
    }
  }

  if (PINS === null) return <SignActPanel page={{ kind: "not_set_up" }} on={NO_CLICKS} />;
  const pins = PINS;

  const on: SignActClicks = {
    text: (next) => {
      setText(next);
      show({ by: connected, text: next, shown: NOTHING });
    },
    documentFile: (file) => {
      if (file === null) return;
      if (file.size > MAX_DOCUMENT_FILE_BYTES) {
        setText("");
        show({ by: connected, text: "", shown: { kind: "text", problem: "too_large" } });
        return;
      }
      file.text().then(
        (read) => {
          setText(read);
          show({ by: connected, text: read, shown: NOTHING });
        },
        () => {},
      );
    },
    contentFile: (file) => {
      const chosen = contentChosen(file);
      setContent(chosen.content);
      show({ by: connected, text, shown: chosen.shown });
      return chosen.content === file;
    },
    connect: () => {
      const connector = connectors[0];
      if (connector === undefined || busy !== null) return;
      setBusy("connect");
      // The wallet may say no: nothing changes then.
      connect
        .mutateAsync({ connector })
        .catch(() => {})
        .finally(() => setBusy(null));
    },
    check: () => {
      if (busy !== null) return;
      const by = connected;
      const checked = text;
      setBusy("check");
      void (async () => {
        try {
          const shown = await checkDocument({
            text: checked,
            connected: by,
            pins,
            nowSeconds: nowSeconds(),
            fetchFn: browserFetch,
            chain: NODE,
            contentFile: content,
          });
          show({ by, text: checked, shown });
        } finally {
          setBusy(null);
        }
      })();
    },
    sign: () => {
      if (busy !== null) return;
      const by = connected;
      const signing = text;
      setBusy("sign");
      void (async () => {
        try {
          const shown = await signDocument({
            text: signing,
            pins,
            connected: by,
            walletChainId,
            now: nowSeconds,
            fetchFn: browserFetch,
            chain: NODE,
            contentFile: content,
            switchChain: (chainId) => switchChain.mutateAsync({ chainId }),
            // For the Guardian Wallet the document names: wagmi refuses an account the wallet
            // does not hold before the wallet opens.
            sign: (typedData) =>
              signTypedData(config, { ...typedData, account: typedData.message.guardianWallet }),
            downloadHref: (signed) =>
              URL.createObjectURL(new Blob([signed], { type: "application/json" })),
          });
          show({ by, text: signing, shown });
        } finally {
          setBusy(null);
        }
      })();
    },
    copy: (value) => {
      void navigator.clipboard?.writeText(value).catch(() => {});
    },
  };

  return (
    <SignActPanel
      page={{
        kind: "open",
        text,
        connected,
        busy,
        shown: shownNow(last, connected, text),
        contentField,
      }}
      on={on}
    />
  );
}

/** The page not set up offers nothing to click. */
const NO_CLICKS: SignActClicks = {
  text: () => {},
  documentFile: () => {},
  contentFile: () => false,
  connect: () => {},
  check: () => {},
  sign: () => {},
  copy: () => {},
};
