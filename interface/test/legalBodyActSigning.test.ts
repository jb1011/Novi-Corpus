/**
 * The rules of the page where the Guardian signs an act beside the agent (`actSigning.ts`), run on
 * the website's fixture (`fixtures/agentActSigning.json`, the server's own answers) with the
 * generated reference check itself, never a stand-in. Every read goes through a `fetch` passed in
 * that records its calls, the wallet is a pair of spies, and every other key is made at run time.
 * Each change is made on a copy of the fixture.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Hex, hashTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import {
  ACT_CHECK_SENTENCES,
  AGENT_ACT_FIELDS,
  type ActChainReader,
  agentActDigest,
  checkAgentActWithReasons,
  readAgentAct,
} from "@/lib/legalBody/actCheck/reference.gen.js";
import {
  WAGMI_AGENT_ACT_FIELDS,
  type WagmiAgentActTypedData,
  actFromText,
  afterReading,
  beforeReading,
  readRecordForAct,
  recordPins,
  type RecordRead,
  signBesideAgent,
} from "@/lib/legalBody/actSigning";

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const fixture: Loose = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "agentActSigning.json"), "utf8"),
);
/** A copy of the fixture's act `name`, to change. */
const actCopy = (name: string): Loose => structuredClone(fixture.acts[name]);
/** A copy of the fixture's lookup by agent, to change. */
const answerCopy = (): Loose => structuredClone(fixture.answer);

const NOW: number = fixture.clockSeconds;
const BASE: string = fixture.recordBase;
const LOOKUP = `${BASE}/legal-bodies/by-agent/42`;
const DOOR = `${LOOKUP}/charter`;
const COUNTERPARTY_ADDRESS: string =
  fixture.acts.namesCounterparty.typedData.message.counterpartyLegalBody;
const COUNTERPARTY = `${BASE}/legal-bodies/${COUNTERPARTY_ADDRESS}`;
const PINS = recordPins(BASE, fixture.attestor, fixture.chainId)!;
const GUARDIAN_SIGNATURE: Hex = fixture.acts.signedByBoth.signatures.guardianWallet;

/** A key made for the test, which no record names. */
const stranger = () => privateKeyToAccount(generatePrivateKey());

// ── A record served by a fetch that records its calls ──────────────────────────────────────────

type Served = { status: number; body: string } | Error;
const json = (value: unknown, status = 200): Served => ({ status, body: JSON.stringify(value) });

/** A `fetch` that serves `routes` by address, a 404 for any other, and records every call. */
function recordServing(routes: Record<string, Served>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFn: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const served = routes[url];
    if (served === undefined) return new Response("", { status: 404 });
    if (served instanceof Error) throw served;
    return new Response(served.body, { status: served.status });
  };
  return { fetchFn, calls, urls: () => calls.map((c) => c.url) };
}

/** The fixture's record (the lookup by agent and the Charter door), with `changes` in place. */
const theRecord = (changes: Record<string, Served> = {}) =>
  recordServing({ [LOOKUP]: json(fixture.answer), [DOOR]: json(fixture.charterDoor), ...changes });

/** The record as read for an act of agent 42, the lookup's answer given. */
function readOf(answer: unknown = fixture.answer): Extract<RecordRead, { kind: "read" }> {
  return {
    kind: "read",
    answer,
    recordUrl: LOOKUP,
    manifest: fixture.charterDoor.manifest,
    testRecord: true,
  };
}

/** The node, for an Agent Key that holds no code: it accepts nothing. */
const NODE: ActChainReader = {
  erc1271: async () => ({
    chainId: fixture.chainId,
    block: BigInt(4242),
    hasCode: false,
    accepted: false,
  }),
};
const AT = { nowSeconds: NOW, chain: NODE };

/** The node, for an Agent Key that is an account holding code: it accepts the account's
 *  signature `answers` times, then cannot be read. */
function nodeAnswering(answers: number) {
  const node = {
    calls: 0,
    erc1271: async () => {
      node.calls += 1;
      if (node.calls > answers) throw new Error("the node did not answer");
      return { chainId: fixture.chainId, block: BigInt(4242), hasCode: true, accepted: true };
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

const shown = (reason: string) => ({ reason, sentence: ACT_CHECK_SENTENCES[reason] });

// ── The pins ───────────────────────────────────────────────────────────────────────────────────

describe("the pins", () => {
  it("take an https base, without its slash at the end, and plain http on this machine only", () => {
    const pinned = { base: BASE, attestor: fixture.attestor, chainId: fixture.chainId };
    expect(recordPins(`${BASE}/`, fixture.attestor, fixture.chainId)).toEqual(pinned);
    expect(recordPins(`${BASE}/api/`, fixture.attestor, fixture.chainId)).toEqual({
      ...pinned,
      base: `${BASE}/api`,
    });
    expect(recordPins("http://localhost:8789", fixture.attestor, fixture.chainId)).toEqual({
      ...pinned,
      base: "http://localhost:8789",
    });
    // An attestor in lower case is the same address, kept in its checksummed form.
    expect(recordPins(BASE, fixture.attestor.toLowerCase(), fixture.chainId)).toEqual(pinned);
  });

  it("are none for a base that is not an absolute https address with no query and no user", () => {
    for (const origin of [
      "/backend",
      "http://api.example.test",
      `${BASE}/?agent=42`,
      `${BASE}/#record`,
      "https://someone@api.example.test",
      "https://someone:secret@api.example.test",
      "ftp://api.example.test",
    ])
      expect(recordPins(origin, fixture.attestor, fixture.chainId), origin).toBeNull();
  });

  it("are none for an attestor that is missing, not an address, or mixed case with a wrong checksum", () => {
    const wrongChecksum = `0xF${fixture.attestor.slice(3)}`;
    expect(wrongChecksum.toLowerCase()).toBe(fixture.attestor.toLowerCase());
    for (const attestor of [undefined, "", "0x1234", "the attestor", wrongChecksum])
      expect(recordPins(BASE, attestor, fixture.chainId), String(attestor)).toBeNull();
  });
});

// ── The text ───────────────────────────────────────────────────────────────────────────────────

describe("the text", () => {
  it("reads the JSON value of a pasted document", () => {
    const doc = fixture.acts.waitsForGuardian;
    expect(actFromText(JSON.stringify(doc, null, 2))).toEqual({ ok: true, act: doc });
  });

  it("is not JSON", () => {
    expect(actFromText("not json")).toEqual({ ok: false, problem: "not_json" });
  });

  it("is too large above 100,000 characters, JSON or not", () => {
    const atTheLimit = JSON.stringify("x".repeat(99_998));
    expect(atTheLimit).toHaveLength(100_000);
    expect(actFromText(atTheLimit).ok).toBe(true);
    const over = JSON.stringify("x".repeat(99_999));
    expect(over).toHaveLength(100_001);
    expect(actFromText(over)).toEqual({ ok: false, problem: "too_large" });
  });
});

// ── Before reading ─────────────────────────────────────────────────────────────────────────────

describe("before reading", () => {
  const CTX = { connected: fixture.guardianWallet, chainId: fixture.chainId, nowSeconds: NOW };

  it("the Guardian Wallet the document names, connected, in any letter case: to read", async () => {
    const doc = fixture.acts.waitsForGuardian;
    const toRead = { kind: "to_read", wire: readAgentAct(doc) };
    expect(await beforeReading(doc, CTX)).toEqual(toRead);
    expect(
      await beforeReading(doc, { ...CTX, connected: fixture.guardianWallet.toLowerCase() }),
    ).toEqual(toRead);
  });

  it("a document not in the form: the reference check's reason and its sentence", async () => {
    const doc = actCopy("waitsForGuardian");
    doc.typedData.message.kind = "lend";
    const notInForm = (reason: string) => ({ kind: "not_in_form", ...shown(reason) });
    expect(await beforeReading(doc, CTX)).toEqual(notInForm("kind_unknown"));
    expect(await beforeReading({}, CTX)).toEqual(notInForm("act_malformed"));
  });

  it("a document that names no Guardian Wallet", async () => {
    expect(await beforeReading(fixture.acts.agentAlone, CTX)).toEqual({
      kind: "no_guardian_named",
    });
  });

  it("a document made for another chain than the website's", async () => {
    expect(await beforeReading(fixture.acts.waitsForGuardian, { ...CTX, chainId: 1 })).toEqual({
      kind: "other_chain",
      documentChainId: fixture.chainId,
    });
  });

  it("no wallet connected: connect the one the document names", async () => {
    expect(await beforeReading(fixture.acts.waitsForGuardian, { ...CTX, connected: null })).toEqual(
      { kind: "connect", guardianWallet: fixture.guardianWallet },
    );
  });

  it("another wallet connected", async () => {
    const connected = stranger().address;
    expect(await beforeReading(fixture.acts.waitsForGuardian, { ...CTX, connected })).toEqual({
      kind: "other_wallet",
      guardianWallet: fixture.guardianWallet,
      connected,
    });
  });

  it("a document not in the form, and another wallet at once: not in the form first", async () => {
    const doc = actCopy("waitsForGuardian");
    doc.typedData.message.kind = "lend";
    expect(await beforeReading(doc, { ...CTX, connected: stranger().address })).toEqual({
      kind: "not_in_form",
      ...shown("kind_unknown"),
    });
  });
});

// ── The reads ──────────────────────────────────────────────────────────────────────────────────

describe("the reads", () => {
  const waiting = () => readAgentAct(fixture.acts.waitsForGuardian)!;

  it("the lookup, then the Charter door: two plain GETs on the pinned base", async () => {
    const record = theRecord();
    expect(await readRecordForAct(record.fetchFn, PINS, waiting(), NOW)).toEqual({
      kind: "read",
      answer: fixture.answer,
      recordUrl: LOOKUP,
      manifest: fixture.charterDoor.manifest,
      testRecord: true,
    });
    expect(record.urls()).toEqual([LOOKUP, DOOR]);
    for (const { init } of record.calls) {
      expect(init?.method).toBe("GET");
      expect(init?.body).toBeUndefined();
      // No header at all, so no authorization.
      expect(init?.headers).toBeUndefined();
      expect(init?.redirect).toBe("error");
      expect(init?.cache).toBe("no-store");
      // Each read gives up after the shared timeout.
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("a document whose record names another host: nothing is asked of that host", async () => {
    const doc = actCopy("waitsForGuardian");
    doc.typedData.message.record = "https://record.elsewhere.example/legal-bodies/by-agent/42";
    const record = theRecord();
    await readRecordForAct(record.fetchFn, PINS, readAgentAct(doc)!, NOW);
    expect(record.urls()).toEqual([LOOKUP, DOOR]);
    expect(record.urls().some((url) => url.includes("elsewhere"))).toBe(false);
  });

  it("a lookup that cannot be read: not read, and nothing more is asked", async () => {
    const cases: Record<string, Served> = {
      "a 503": json({ error: "unavailable" }, 503),
      "no JSON": { status: 200, body: "not json" },
      "a thrown error": new TypeError("Failed to fetch"),
      "no statement beside a legal body": json({ ...fixture.answer, statement: null }),
    };
    for (const [name, served] of Object.entries(cases)) {
      const record = theRecord({ [LOOKUP]: served });
      const read = await readRecordForAct(record.fetchFn, PINS, waiting(), NOW);
      expect(read.kind, name).toBe("not_read");
      expect(record.urls(), name).toEqual([LOOKUP]);
    }
  });

  it("a statement not signed by the pinned attestor, or past its expiry: not checked, and the door is never asked", async () => {
    const otherAttestor = { ...PINS, attestor: stranger().address };
    const pastExpiry = Number(fixture.answer.statement.message.expiresAt) + 1;
    for (const [pins, now] of [
      [otherAttestor, NOW],
      [PINS, pastExpiry],
    ] as const) {
      const record = theRecord();
      expect(await readRecordForAct(record.fetchFn, pins, waiting(), now)).toEqual({
        kind: "statement_not_checked",
      });
      expect(record.urls()).toEqual([LOOKUP]);
    }
  });

  it("the Charter door: a 404 is no manifest; a 200 with no manifest text is not read", async () => {
    const noDoor = theRecord({ [DOOR]: json({ error: "not_found" }, 404) });
    const read = await readRecordForAct(noDoor.fetchFn, PINS, waiting(), NOW);
    expect(read).toEqual({
      kind: "read",
      answer: fixture.answer,
      recordUrl: LOOKUP,
      testRecord: true,
    });
    expect(read.kind === "read" && read.manifest).toBeUndefined();

    const noText = theRecord({ [DOOR]: json({ ...fixture.charterDoor, manifest: null }) });
    expect((await readRecordForAct(noText.fetchFn, PINS, waiting(), NOW)).kind).toBe("not_read");
  });

  it("a counterparty's legal body named: a third read at its address on the pinned base, its statement checked", async () => {
    const wire = readAgentAct(fixture.acts.namesCounterparty)!;
    const noLegalBody = {
      address: COUNTERPARTY_ADDRESS,
      legalBody: false,
      standing: null,
      checkedAt: "2026-10-07T18:00:00.000Z",
    };
    const record = theRecord({ [COUNTERPARTY]: json(noLegalBody) });
    expect(await readRecordForAct(record.fetchFn, PINS, wire, NOW)).toEqual({
      kind: "read",
      answer: fixture.answer,
      recordUrl: LOOKUP,
      manifest: fixture.charterDoor.manifest,
      counterparty: noLegalBody,
      testRecord: true,
    });
    expect(record.urls()).toEqual([LOOKUP, DOOR, COUNTERPARTY]);

    // A statement that does not verify: the agent's statement with its legal body changed to the
    // counterparty's, so the attestor's signature over it fails.
    const forged = answerCopy();
    forged.statement.message.legalBody = COUNTERPARTY_ADDRESS;
    const second = theRecord({ [COUNTERPARTY]: json(forged) });
    expect(await readRecordForAct(second.fetchFn, PINS, wire, NOW)).toEqual({
      kind: "statement_not_checked",
    });
  });
});

// ── After reading ──────────────────────────────────────────────────────────────────────────────

describe("after reading", () => {
  it("the Guardian's signature alone missing: ready, and the gate's typed data hashes to the document's digest", async () => {
    // namesCounterparty sets every field, the counterparty's legal body too.
    for (const name of ["waitsForGuardian", "namesCounterparty"]) {
      const doc = fixture.acts[name];
      const after = await afterReading(doc, readOf(), AT);
      if (after.kind !== "ready" || !after.gate.ok) throw new Error(`${name}: ${after.kind}`);
      expect(after.result.reason, name).toBe("guardian_signature_missing");
      expect(hashTypedData(after.gate.typedData), name).toBe(agentActDigest(doc.typedData));
    }
  });

  it("a revoked grant behind the missing signature: refused, both reasons in the check's order", async () => {
    const revoked = answerCopy();
    revoked.charter.grants[0].state = "revoked";
    expect(await afterReading(fixture.acts.waitsForGuardian, readOf(revoked), AT)).toMatchObject({
      kind: "refused",
      reasons: [shown("guardian_signature_missing"), shown("grant_revoked")],
    });
  });

  it("the clock at the sign-before time: refused, the time passed alone", async () => {
    const signBefore = Number(fixture.acts.waitsForGuardian.typedData.message.signBefore);
    const at = { ...AT, nowSeconds: signBefore };
    expect(await afterReading(fixture.acts.waitsForGuardian, readOf(), at)).toMatchObject({
      kind: "refused",
      reasons: [shown("time_passed")],
    });
  });

  it("the amount changed after the agent signed: refused, the agent's signature not valid", async () => {
    const doc = actCopy("waitsForGuardian");
    doc.typedData.message.amountUsd = "200.02";
    const after = await afterReading(doc, readOf(), AT);
    if (after.kind !== "refused") throw new Error(after.kind);
    expect(after.reasons).toContainEqual(shown("agent_signature_not_valid"));
  });

  it("signed by both: signed by both, nothing to sign", async () => {
    expect(await afterReading(fixture.acts.signedByBoth, readOf(), AT)).toMatchObject({
      kind: "signed_by_both",
      result: { verdict: "passes", signedBy: "agent_key_and_guardian_wallet" },
    });
  });

  it("a second signature of another key: refused, the Guardian's signature not valid", async () => {
    const doc = actCopy("signedByBoth");
    doc.signatures.guardianWallet = await stranger().signTypedData(doc.typedData);
    expect(await afterReading(doc, readOf(), AT)).toMatchObject({
      kind: "refused",
      reasons: [shown("guardian_signature_not_valid")],
    });
  });
});

// ── Signing ────────────────────────────────────────────────────────────────────────────────────

describe("signing beside the agent", () => {
  /** signBesideAgent's parameters for `doc` on the fixture's record, the wallet as spies. */
  function signing(
    doc: unknown,
    o: {
      walletChainId?: number;
      sign?: (typedData: WagmiAgentActTypedData) => Promise<Hex>;
      served?: Record<string, Served>;
      connected?: string | null;
      now?: () => number;
      chain?: ActChainReader;
    } = {},
  ) {
    const record = theRecord(o.served);
    const sign = vi.fn<(typedData: WagmiAgentActTypedData) => Promise<Hex>>(
      o.sign ?? (async () => GUARDIAN_SIGNATURE),
    );
    const switchChain = vi.fn<(chainId: number) => Promise<unknown>>(async () => undefined);
    const params = {
      act: doc,
      pins: PINS,
      connected: o.connected === undefined ? fixture.guardianWallet : o.connected,
      walletChainId: "walletChainId" in o ? o.walletChainId : fixture.chainId,
      now: o.now ?? (() => NOW),
      fetchFn: record.fetchFn,
      chain: o.chain ?? NODE,
      switchChain,
      sign,
    };
    return { params, sign, switchChain, record };
  }

  it("the Guardian Wallet's signature: signed, the pasted document with that signature only, and it passes", async () => {
    const doc = actCopy("waitsForGuardian");
    const ready = await afterReading(doc, readOf(), AT);
    if (ready.kind !== "ready" || !ready.gate.ok) throw new Error(ready.kind);
    const s = signing(doc);
    const outcome = await signBesideAgent(s.params);
    if (outcome.kind !== "signed") throw new Error(outcome.kind);

    const expected = actCopy("waitsForGuardian");
    expected.signatures.guardianWallet = GUARDIAN_SIGNATURE;
    expect(JSON.parse(outcome.text)).toStrictEqual(expected);
    expect(outcome.signature).toBe(GUARDIAN_SIGNATURE);
    expect(outcome.result).toMatchObject({
      verdict: "passes",
      signedBy: "agent_key_and_guardian_wallet",
    });
    const again = await checkAgentActWithReasons({
      act: JSON.parse(outcome.text),
      answer: fixture.answer,
      recordUrl: LOOKUP,
      nowSeconds: NOW,
      manifest: fixture.charterDoor.manifest,
    });
    expect(again.result.verdict).toBe("passes");
    // The pasted value itself is not changed.
    expect(doc.signatures.guardianWallet).toBeNull();

    expect(s.sign).toHaveBeenCalledTimes(1);
    expect(s.sign).toHaveBeenCalledWith(ready.gate.typedData);
    expect(s.switchChain).not.toHaveBeenCalled();
  });

  it("a wallet on another chain, or on none known, is moved to the document's chain before it signs", async () => {
    for (const walletChainId of [1, undefined]) {
      const s = signing(fixture.acts.waitsForGuardian, { walletChainId });
      expect((await signBesideAgent(s.params)).kind, String(walletChainId)).toBe("signed");
      expect(s.switchChain).toHaveBeenCalledTimes(1);
      expect(s.switchChain).toHaveBeenCalledWith(fixture.chainId);
      expect(s.switchChain.mock.invocationCallOrder[0]).toBeLessThan(
        s.sign.mock.invocationCallOrder[0],
      );
    }
  });

  it("a closed gate: stopped, and the wallet is neither moved nor asked", async () => {
    const doc = actCopy("waitsForGuardian");
    doc.typedData.message.amountUsd = "200.02";
    const s = signing(doc, { walletChainId: 1 });
    expect(await signBesideAgent(s.params)).toMatchObject({
      kind: "stopped",
      at: { kind: "refused" },
    });
    expect(s.sign).not.toHaveBeenCalled();
    expect(s.switchChain).not.toHaveBeenCalled();
  });

  it("no wallet, or another wallet: stopped before anything is read", async () => {
    for (const connected of [null, stranger().address]) {
      const s = signing(fixture.acts.waitsForGuardian, { connected });
      const outcome = await signBesideAgent(s.params);
      expect(outcome.kind).toBe("stopped");
      expect(s.record.calls).toEqual([]);
      expect(s.sign).not.toHaveBeenCalled();
    }
  });

  it("the grant revoked between the check and the signature: the second read keeps the wallet closed", async () => {
    const doc = fixture.acts.waitsForGuardian;
    expect((await afterReading(doc, readOf(), AT)).kind).toBe("ready");
    const revoked = answerCopy();
    revoked.charter.grants[0].state = "revoked";
    const s = signing(doc, { served: { [LOOKUP]: json(revoked) } });
    expect(await signBesideAgent(s.params)).toMatchObject({
      kind: "stopped",
      at: {
        kind: "refused",
        reasons: [shown("guardian_signature_missing"), shown("grant_revoked")],
      },
    });
    expect(s.sign).not.toHaveBeenCalled();
  });

  it("the wallet does not sign: declined", async () => {
    const s = signing(fixture.acts.waitsForGuardian, {
      sign: async () => {
        throw new Error("User rejected the request.");
      },
    });
    expect(await signBesideAgent(s.params)).toEqual({ kind: "declined" });
  });

  it("a signature of another key: dropped, and the outcome holds no signature", async () => {
    const theirs = await stranger().signTypedData(fixture.acts.waitsForGuardian.typedData);
    const s = signing(fixture.acts.waitsForGuardian, { sign: async () => theirs });
    const outcome = await signBesideAgent(s.params);
    expect(outcome).toEqual({ kind: "dropped", ...shown("guardian_signature_not_valid") });
    expect(JSON.stringify(outcome)).not.toContain(theirs.slice(2));
  });

  it("a signature of 66 bytes: dropped, not in the form", async () => {
    const s = signing(fixture.acts.waitsForGuardian, {
      sign: async () => `${GUARDIAN_SIGNATURE}00`,
    });
    expect(await signBesideAgent(s.params)).toEqual({ kind: "dropped", ...shown("act_malformed") });
  });

  it("the sign-before time reached while the wallet signs: dropped, the time passed, and the outcome holds no signature", async () => {
    const signBefore = Number(fixture.acts.waitsForGuardian.typedData.message.signBefore);
    // The gate's clock, then the clock of the check after signing.
    const clocks = [NOW, signBefore];
    const now = vi.fn(() => clocks.shift() ?? signBefore);
    const s = signing(fixture.acts.waitsForGuardian, { now });
    const outcome = await signBesideAgent(s.params);
    expect(outcome).toEqual({ kind: "dropped", ...shown("time_passed") });
    expect(s.sign).toHaveBeenCalledTimes(1);
    expect(now).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(outcome).toLowerCase()).not.toContain(
      GUARDIAN_SIGNATURE.slice(2).toLowerCase(),
    );
  });

  it("the node read before the gate, then not after the wallet signed: it throws, the wallet asked once, and nothing returned holds the signature", async () => {
    const doc = signedByAccount();
    // The node accepts the Agent Key's signature at the gate: the wallet may open.
    expect((await afterReading(doc, readOf(), { ...AT, chain: nodeAnswering(1) })).kind).toBe(
      "ready",
    );
    const node = nodeAnswering(1);
    const s = signing(doc, { chain: node });
    const thrown = await signBesideAgent(s.params).then(
      (outcome) => ({ returned: outcome }),
      (error: unknown) => ({ thrown: error }),
    );
    expect(thrown).toHaveProperty("thrown");
    expect(s.sign).toHaveBeenCalledTimes(1);
    expect(node.calls).toBe(2);
    const error = (thrown as { thrown: unknown }).thrown;
    const told = `${String(error)} ${JSON.stringify(error, Object.getOwnPropertyNames(error))}`;
    expect(told.toLowerCase()).not.toContain(GUARDIAN_SIGNATURE.slice(2).toLowerCase());
  });

  it("a node that cannot be read before the gate: it throws, and the wallet is neither moved nor asked", async () => {
    const node = nodeAnswering(0);
    const s = signing(signedByAccount(), { chain: node, walletChainId: 1 });
    await expect(signBesideAgent(s.params)).rejects.toThrow("the node did not answer");
    expect(node.calls).toBe(1);
    expect(s.switchChain).not.toHaveBeenCalled();
    expect(s.sign).not.toHaveBeenCalled();
  });
});

// ── What the module holds ──────────────────────────────────────────────────────────────────────

describe("the module", () => {
  it("keeps nothing and sends nothing: no storage, no other API, no POST, no console", () => {
    const source = readFileSync(
      join(import.meta.dirname, "..", "src", "lib", "legalBody", "actSigning.ts"),
      "utf8",
    );
    for (const word of [
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "document.cookie",
      "API_URL",
      '"POST"',
      "console.",
    ])
      expect(source, word).not.toContain(word);
  });

  it("types the wallet's form with the form's own fourteen fields", () => {
    expect(WAGMI_AGENT_ACT_FIELDS).toHaveLength(14);
    expect(WAGMI_AGENT_ACT_FIELDS).toEqual(AGENT_ACT_FIELDS);
  });
});
