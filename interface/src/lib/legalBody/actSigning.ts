/**
 * The rules of the page where the Guardian of a legal body signs, with the Guardian Wallet, an act
 * the agent already signed (form `novi.agent-act/1`), after the page checked it against the public
 * record. Every network call, clock and wallet call is passed in, so each rule is tested without
 * a browser.
 *
 * The page follows the `act:check` command (`back/backend/src/cli/actCheck.ts`), with the backend's
 * reference check itself (`./actCheck/reference.gen.js`, generated, never a second check):
 *  1. the pins: the record's base and the attestor that signs its statements, the website's own,
 *     never taken from the document (`recordPins`);
 *  2. the document alone, then the page's own rules: a Guardian Wallet named, the website's chain,
 *     that wallet connected. Up to here nothing is read (`beforeReading`);
 *  3. the reads, each a plain GET built from the pinned base: the lookup by agent, its statement
 *     checked against the pinned attestor for the website's chain, then beside that statement only
 *     the Charter door and a named counterparty's lookup (`readRecordForAct`);
 *  4. the check, and the gate: the wallet opens only when the check found exactly one reason, the
 *     Guardian Wallet's signature missing (`afterReading`);
 *  5. at the click that signs, all of it again, then the wallet, then the check of the completed
 *     document: a signature that does not pass is dropped (`signBesideAgent`).
 *
 * The document stays in memory: this module writes it nowhere and sends it to no server. Only
 * the wallet receives it, to sign it.
 */
import { type Address, type Hex, getAddress, isAddress, zeroAddress } from "viem";
import { REQUEST_TIMEOUT_MS, readJsonBounded } from "@/lib/api/timeout";
import {
  ACT_CHECK_REASONS,
  ACT_CHECK_SENTENCES,
  type ActChainReader,
  type ActCheckResult,
  type AgentActTypedData,
  type AgentActWire,
  checkAgentActWithReasons,
  readAgentAct,
  verifyPublicStatement,
} from "./actCheck/reference.gen.js";
import { sameAddress } from "./flow";
import { type SignGate, signThroughGate } from "./signGate";
import type { WagmiDomain } from "./typedData";

// ── The pins ─────────────────────────────────────────────────────────────────────────────────

/** Where the record is read, the key that signs its statements, and the website's chain. */
export type RecordPins = { base: string; attestor: Address; chainId: number };

/** The hosts of this machine, the only ones a plain http base is taken for. */
const THIS_MACHINE: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/**
 * The website's two pins, or null when either is missing or not well formed. The base is an
 * absolute https address, or http on this machine only (the Charter block is not signed, so the
 * connection is what keeps it whole), with no user, no query and no fragment; its slash at the
 * end is dropped. The attestor is an address in lower case or with its EIP-55 checksum.
 */
export function recordPins(
  origin: string,
  attestor: string | undefined,
  chainId: number,
): RecordPins | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && THIS_MACHINE.includes(url.hostname));
  const bare = url.username === "" && url.password === "" && url.search === "" && url.hash === "";
  if (!secure || !bare) return null;
  if (attestor === undefined || !isAddress(attestor, { strict: true })) return null;
  return {
    base: `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
    attestor: getAddress(attestor),
    chainId,
  };
}

// ── The text ─────────────────────────────────────────────────────────────────────────────────

/** The longest text taken as a document. */
const MAX_ACT_CHARACTERS = 100_000;

/** The JSON value of the text pasted or chosen as a file. */
export function actFromText(
  text: string,
): { ok: true; act: unknown } | { ok: false; problem: "not_json" | "too_large" } {
  if (text.length > MAX_ACT_CHARACTERS) return { ok: false, problem: "too_large" };
  try {
    return { ok: true, act: JSON.parse(text) };
  } catch {
    return { ok: false, problem: "not_json" };
  }
}

// ── Before reading ───────────────────────────────────────────────────────────────────────────

/** Where the page stands before it reads anything: a stop, or the document to read for. */
export type BeforeReading =
  | { kind: "not_in_form"; reason: string; sentence: string }
  | { kind: "no_guardian_named" }
  | { kind: "other_chain"; documentChainId: number }
  | { kind: "connect"; guardianWallet: Address }
  | { kind: "other_wallet"; guardianWallet: Address; connected: Address }
  | { kind: "to_read"; wire: AgentActWire };

/** The check's reasons about the document alone (1 to 7): one of them stops before any read. */
const DOCUMENT_ALONE: readonly string[] = ACT_CHECK_REASONS.slice(0, 7);

/**
 * The document alone, as the command checks it (the reference check with no answer), then the
 * page's own rules, in this order: a Guardian Wallet named, the document made for the website's
 * chain, and that wallet connected, in any letter case. Nothing is read from the record here, so
 * a wallet that is not the document's Guardian Wallet learns nothing of it.
 */
export async function beforeReading(
  act: unknown,
  ctx: { connected: Address | null; chainId: number; nowSeconds: number },
): Promise<BeforeReading> {
  const { result } = await checkAgentActWithReasons({
    act,
    answer: undefined,
    recordUrl: "",
    nowSeconds: ctx.nowSeconds,
  });
  const wire = readAgentAct(act);
  if (wire === null || (result.reason !== null && DOCUMENT_ALONE.includes(result.reason))) {
    // A value the strict reader refuses is the check's `act_malformed`: the fallback is for types.
    const reason = result.reason ?? "act_malformed";
    return { kind: "not_in_form", reason, sentence: ACT_CHECK_SENTENCES[reason] };
  }
  const guardianWallet = wire.typedData.message.guardianWallet;
  if (sameAddress(guardianWallet, zeroAddress)) return { kind: "no_guardian_named" };
  const documentChainId = wire.typedData.domain.chainId;
  if (documentChainId !== ctx.chainId) return { kind: "other_chain", documentChainId };
  if (ctx.connected === null) return { kind: "connect", guardianWallet };
  if (!sameAddress(ctx.connected, guardianWallet))
    return { kind: "other_wallet", guardianWallet, connected: ctx.connected };
  return { kind: "to_read", wire };
}

// ── The reads ────────────────────────────────────────────────────────────────────────────────

/** What the record answered for the document: the check's inputs, or why there are none. */
export type RecordRead =
  | {
      kind: "read";
      answer: unknown;
      recordUrl: string;
      manifest?: string;
      counterparty?: unknown;
      testRecord: boolean;
    }
  | { kind: "not_read"; why: string }
  | { kind: "statement_not_checked" };

/** Every read: a GET with no body and no header, no redirect followed, no browser cache. */
const READ: RequestInit = { method: "GET", redirect: "error", cache: "no-store" };

/** A read that stops the page: the record could not be read. */
class NotRead extends Error {}

/**
 * Steps 4 to 6 of the command, every address built from the pinned base, never from the
 * document's own `record`:
 *  4. the lookup by agent. One that cannot be reached, answers another status than 200 or no
 *     JSON object, or carries no statement beside a legal body (the record could not read the
 *     chain) is not read;
 *  5. its statement, checked against the pinned attestor, for the website's chain, at `nowSeconds`.
 *     One that does not verify stops here, and nothing more is read;
 *  6. only beside a statement that verifies: the Charter door when the document names a Guardian
 *     Wallet (its manifest; a 404 is no manifest), and the lookup of the counterparty's legal body
 *     when the document names one, its statement checked the same way.
 */
export async function readRecordForAct(
  fetchFn: typeof fetch,
  pins: RecordPins,
  wire: AgentActWire,
  nowSeconds: number,
): Promise<RecordRead> {
  const m = wire.typedData.message;
  const recordUrl = `${pins.base}/legal-bodies/by-agent/${m.agentId}`;
  const checked = (statement: unknown) =>
    verifyPublicStatement(statement, {
      attestor: pins.attestor,
      expectedChainId: pins.chainId,
      nowSeconds,
    });
  try {
    const answer = await readLookup(fetchFn, recordUrl);
    const statement = field(answer, "statement");
    if (statement === undefined || statement === null)
      return { kind: "read", answer, recordUrl, testRecord: false };
    if (!(await checked(statement))) return { kind: "statement_not_checked" };

    const manifest = sameAddress(m.guardianWallet, zeroAddress)
      ? undefined
      : await readManifest(fetchFn, `${recordUrl}/charter`);
    let counterparty: unknown;
    if (!sameAddress(m.counterpartyLegalBody, zeroAddress)) {
      const theirUrl = `${pins.base}/legal-bodies/${m.counterpartyLegalBody}`;
      counterparty = await readLookup(fetchFn, theirUrl);
      const theirs = field(counterparty, "statement");
      if (theirs !== undefined && theirs !== null && !(await checked(theirs)))
        return { kind: "statement_not_checked" };
    }
    const testRecord = isTestRecord(statement);
    return { kind: "read", answer, recordUrl, manifest, counterparty, testRecord };
  } catch (e) {
    if (e instanceof NotRead) return { kind: "not_read", why: e.message };
    throw e;
  }
}

/** The JSON body at `url`; undefined for a 404 when `missing` allows it. */
async function readJson(
  fetchFn: typeof fetch,
  url: string,
  o: { missing?: boolean } = {},
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...READ, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new NotRead(`GET ${url} failed`);
  }
  if (res.status === 404 && o.missing === true) return undefined;
  if (res.status !== 200) throw new NotRead(`GET ${url} answered ${res.status}`);
  let body: unknown;
  try {
    body = await readJsonBounded<unknown>(res);
  } catch {
    throw new NotRead(`GET ${url} took too long`);
  }
  if (body === null) throw new NotRead(`GET ${url} answered no JSON`);
  return body;
}

/** A lookup's answer: an object, and not the record's answer when it could not read the chain
 *  (no statement beside a legal body). */
async function readLookup(fetchFn: typeof fetch, url: string): Promise<unknown> {
  const answer = await readJson(fetchFn, url);
  if (typeof answer !== "object" || Array.isArray(answer))
    throw new NotRead(`GET ${url} answered no lookup`);
  if (field(answer, "legalBody") === true && field(answer, "statement") === null)
    throw new NotRead(`GET ${url} carries no statement: the record could not read the chain`);
  return answer;
}

/** The manifest the Charter door serves, or undefined when the door shows no text (a 404). */
async function readManifest(fetchFn: typeof fetch, url: string): Promise<string | undefined> {
  const door = await readJson(fetchFn, url, { missing: true });
  if (door === undefined) return undefined;
  const manifest = field(door, "manifest");
  if (typeof manifest !== "string") throw new NotRead(`GET ${url} answered no manifest`);
  return manifest;
}

function field(v: unknown, key: string): unknown {
  return typeof v === "object" && v !== null && !Array.isArray(v) && Object.hasOwn(v, key)
    ? (v as Record<string, unknown>)[key]
    : undefined;
}

function isTestRecord(statement: unknown): boolean {
  return field(field(statement, "message"), "environment") === "sandbox";
}

// ── After reading: the check and the gate ────────────────────────────────────────────────────

/** The fourteen fields of `AgentAct`, in its order, as wagmi types the message. A test holds them
 *  equal to the form's own (`AGENT_ACT_FIELDS` of the reference). */
export const WAGMI_AGENT_ACT_FIELDS = [
  { name: "statement", type: "string" },
  { name: "legalName", type: "string" },
  { name: "filingNumber", type: "string" },
  { name: "agentId", type: "uint256" },
  { name: "legalBody", type: "address" },
  { name: "record", type: "string" },
  { name: "grantDigest", type: "bytes32" },
  { name: "kind", type: "string" },
  { name: "amountUsd", type: "string" },
  { name: "counterpartyLegalBody", type: "address" },
  { name: "contentHash", type: "bytes32" },
  { name: "guardianWallet", type: "address" },
  { name: "issuedAt", type: "uint256" },
  { name: "signBefore", type: "uint256" },
] as const;

/** The act as wagmi's `signTypedDataAsync` types it. */
export type WagmiAgentActTypedData = {
  domain: WagmiDomain;
  types: { AgentAct: typeof WAGMI_AGENT_ACT_FIELDS };
  primaryType: "AgentAct";
  message: {
    statement: string;
    legalName: string;
    filingNumber: string;
    agentId: bigint;
    legalBody: Address;
    record: string;
    grantDigest: Hex;
    kind: string;
    amountUsd: string;
    counterpartyLegalBody: Address;
    contentHash: Hex;
    guardianWallet: Address;
    issuedAt: bigint;
    signBefore: bigint;
  };
};

/**
 * The act in the form wagmi signs, a translation, as `toWagmiLinkTypedData` is: the domain's four
 * fields copied; `types` without `EIP712Domain`, which viem derives from the domain; the three
 * uint256 strings as bigints; every other field copied. Called only on the strict reader's value
 * of a document the check let through the gate, so its hash is the check's digest.
 */
function toWagmiAgentActTypedData(td: AgentActTypedData): WagmiAgentActTypedData {
  const m = td.message;
  return {
    domain: {
      name: td.domain.name,
      version: td.domain.version,
      chainId: td.domain.chainId,
      verifyingContract: td.domain.verifyingContract,
    },
    types: { AgentAct: WAGMI_AGENT_ACT_FIELDS },
    primaryType: "AgentAct",
    message: {
      statement: m.statement,
      legalName: m.legalName,
      filingNumber: m.filingNumber,
      agentId: BigInt(m.agentId),
      legalBody: m.legalBody,
      record: m.record,
      grantDigest: m.grantDigest,
      kind: m.kind,
      amountUsd: m.amountUsd,
      counterpartyLegalBody: m.counterpartyLegalBody,
      contentHash: m.contentHash,
      guardianWallet: m.guardianWallet,
      issuedAt: BigInt(m.issuedAt),
      signBefore: BigInt(m.signBefore),
    },
  };
}

/** What the check says of the document, for the page. */
export type AfterReading =
  | { kind: "ready"; gate: SignGate<WagmiAgentActTypedData>; result: ActCheckResult }
  | { kind: "refused"; reasons: { reason: string; sentence: string }[]; result: ActCheckResult }
  | { kind: "signed_by_both"; result: ActCheckResult };

/** The one reason the wallet opens for. */
const WAITS_FOR_GUARDIAN = "guardian_signature_missing";

/**
 * The reference check on the document and the record as read, then the gate's rule: the wallet
 * opens only when the reasons found are exactly the Guardian Wallet's signature missing. So the
 * Agent Key's valid signature is already on the document, and a revoked grant behind the missing
 * signature keeps the wallet closed. Any other finding is refused with every reason, in the
 * check's order, each with the reference's sentence. For a document `beforeReading` sent to the
 * record (it names a Guardian Wallet). It throws when the chain's node cannot be read, as the
 * check does: the page catches it and says the record could not be read.
 */
export async function afterReading(
  act: unknown,
  read: Extract<RecordRead, { kind: "read" }>,
  o: { nowSeconds: number; chain: ActChainReader; content?: Uint8Array },
): Promise<AfterReading> {
  const { result, found } = await checkAgentActWithReasons({
    act,
    answer: read.answer,
    recordUrl: read.recordUrl,
    nowSeconds: o.nowSeconds,
    manifest: read.manifest,
    counterparty: read.counterparty,
    chain: o.chain,
    content: o.content,
  });
  if (result.verdict === "passes" && result.signedBy === "agent_key_and_guardian_wallet")
    return { kind: "signed_by_both", result };
  const wire = readAgentAct(act);
  if (wire !== null && found.length === 1 && found[0] === WAITS_FOR_GUARDIAN)
    return {
      kind: "ready",
      gate: { ok: true, typedData: toWagmiAgentActTypedData(wire.typedData) },
      result,
    };
  return { kind: "refused", reasons: found.map(withSentence), result };
}

function withSentence(reason: string): { reason: string; sentence: string } {
  return { reason, sentence: ACT_CHECK_SENTENCES[reason] };
}

// ── Signing ──────────────────────────────────────────────────────────────────────────────────

/**
 * - `signed`: the completed document passes the check: its text, and the signature alone;
 * - `stopped`: a rule stopped the page before the wallet was asked, at the step named;
 * - `declined`: the wallet did not move to the document's chain, or did not sign;
 * - `dropped`: the wallet signed, the completed document does not pass, and the signature is
 *   not kept: the check's reason only.
 */
export type SignActOutcome =
  | { kind: "signed"; text: string; signature: Hex; result: ActCheckResult }
  | { kind: "stopped"; at: BeforeReading | RecordRead | AfterReading }
  | { kind: "declined" }
  | { kind: "dropped"; reason: string; sentence: string };

/**
 * The click that signs. The rules run again at its clock (`now`, in unix seconds) and the record
 * is read again, so a grant revoked since the check keeps the wallet closed. Only through an open
 * gate: the wallet is moved to the document's chain when it is on another, then asked to sign
 * the gate's typed data (`signThroughGate`). The signature is set on a copy of the pasted value,
 * nothing else changed, and the completed document is checked again at the clock after signing.
 * It throws when the chain's node cannot be read, before the gate or after the wallet signed, and
 * returns nothing then: the page catches it and says the record could not be read.
 */
export async function signBesideAgent(p: {
  act: unknown;
  pins: RecordPins;
  connected: Address | null;
  walletChainId: number | undefined;
  now: () => number;
  fetchFn: typeof fetch;
  chain: ActChainReader;
  content?: Uint8Array;
  switchChain: (chainId: number) => Promise<unknown>;
  sign: (typedData: WagmiAgentActTypedData) => Promise<Hex>;
}): Promise<SignActOutcome> {
  const nowSeconds = p.now();
  const before = await beforeReading(p.act, {
    connected: p.connected,
    chainId: p.pins.chainId,
    nowSeconds,
  });
  if (before.kind !== "to_read") return { kind: "stopped", at: before };
  const read = await readRecordForAct(p.fetchFn, p.pins, before.wire, nowSeconds);
  if (read.kind !== "read") return { kind: "stopped", at: read };
  const after = await afterReading(p.act, read, { nowSeconds, chain: p.chain, content: p.content });
  if (after.kind !== "ready") return { kind: "stopped", at: after };

  const documentChainId = before.wire.typedData.domain.chainId;
  if (p.walletChainId !== documentChainId) {
    try {
      await p.switchChain(documentChainId);
    } catch {
      return { kind: "declined" };
    }
  }
  const signed = await signThroughGate(after.gate, p.sign);
  if (signed.kind === "refused") return { kind: "stopped", at: after };
  if (signed.kind === "declined") return { kind: "declined" };

  const completed = structuredClone(p.act) as { signatures: { guardianWallet: unknown } };
  completed.signatures.guardianWallet = signed.signature;
  const { result } = await checkAgentActWithReasons({
    act: completed,
    answer: read.answer,
    recordUrl: read.recordUrl,
    nowSeconds: p.now(),
    manifest: read.manifest,
    counterparty: read.counterparty,
    chain: p.chain,
    content: p.content,
  });
  // The check's reason is null only when the document passes.
  if (result.reason !== null) return { kind: "dropped", ...withSentence(result.reason) };
  return {
    kind: "signed",
    text: JSON.stringify(completed, null, 2),
    signature: signed.signature,
    result,
  };
}
