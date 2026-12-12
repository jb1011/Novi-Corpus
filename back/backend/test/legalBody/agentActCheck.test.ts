/**
 * The check a counterparty runs on an agent's signed act (`checkAgentAct`): its verdict, its 39
 * reasons in their order with their sentences, the sentences of what a check cannot tell, and every
 * reason it found (`checkAgentActWithReasons`).
 *
 * Each case makes the answer of the lookup by agent for a linked, checked Charter body with the
 * statement service, over the statement fixtures' fake chain, a real in-memory database and the
 * fixed clock, and reads the Charter block for it, as the Charter record's tests do. The block
 * carries the two keys the record publishes with the form (section 3.6 of the plan), each held here
 * to what the test expects: the Guardian Wallet, and the form reading `published` with the address
 * of this agent's lookup. The agent builds its act from that answer alone and signs it as a wallet
 * signs what it receives; the check reads the act and the answer as received. A change to either is
 * made on a JSON copy. An account that holds code is read through a fake chain reader that answers
 * what the test tells it.
 *
 * Every key that signs is one of anvil's published test accounts, taken from the helpers: the Agent
 * Key is account 3, the Guardian Wallet account 2 (the statement fixtures' tenant), a third key
 * account 4. Every other address is a fixture's placeholder, and every amount of a grant a made-up
 * fixture (`grantFixtures.ts`). The only values written out here are the reasons and the sentences,
 * the form's note in the block, the addresses of the lookups, the bytes of a content and the times.
 */
import {
  type Address,
  type Hex,
  getAddress,
  keccak256,
  serializeErc6492Signature,
  stringToBytes,
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AGENT_ACT_FORM,
  type AgentActTypedData,
  type AgentActValues,
  agentActDigest,
  agentActWire,
  buildAgentAct,
  readAgentAct,
} from "../../src/legalBody/agentAct";
import {
  ACT_CHECK_NOT_TOLD,
  ACT_CHECK_NOT_TOLD_ALWAYS,
  ACT_CHECK_REASONS,
  ACT_CHECK_REASON_VERDICTS,
  ACT_CHECK_SENTENCES,
  type ActChainReader,
  type ActCheckInput,
  type ActCheckReason,
  type ActCheckResult,
  checkAgentAct,
  checkAgentActWithReasons,
} from "../../src/legalBody/agentActCheck";
import type { BuiltAgreement } from "../../src/legalBody/agreement";
import {
  CHARTER_RECORD_NOTES,
  type CharterBlock,
  charterOfStatement,
} from "../../src/legalBody/charterRecord";
import { type Grant, type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import { type StatementOutcome, statementForAgent } from "../../src/legalBody/statements";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { charterBody, octoberBody, recordDeps } from "../helpers/charterRecordFixtures";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
} from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A, B } from "../helpers/grantFixtures";
import { BODY, OTHER_FACTORY } from "../helpers/legalBodyFixtures";
import {
  CLOCK_MS,
  CLOCK_S,
  FakeStatementChain,
  type StatementStores,
  TENANT,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";

// biome-ignore lint/suspicious/noExplicitAny: a received act and a lookup answer are any JSON value.
type Json = any;

// ── The reasons and the sentences, written out ─────────────────────────────────────────────────

/** The 39 reasons, in the order of the check (section 3.7 of the plan). */
const REASONS = [
  "act_malformed",
  "form_unknown",
  "words_unknown",
  "kind_unknown",
  "amount_malformed",
  "content_missing",
  "time_not_in_form",
  "issued_ahead",
  "time_passed",
  "content_mismatch",
  "no_legal_body",
  "other_deployment",
  "other_legal_body",
  "charter_not_published",
  "form_not_in_record",
  "record_mismatch",
  "company_mismatch",
  "no_agent_key",
  "agent_signature_missing",
  "agent_signature_wrapped",
  "agent_signature_not_valid",
  "node_needed",
  "node_other_chain",
  "guardian_wallet_mismatch",
  "guardian_signature_missing",
  "guardian_signature_not_valid",
  "standing_not_active",
  "grant_unreadable",
  "grant_version_replaced",
  "grant_unknown",
  "issued_before_grant",
  "grant_revoked",
  "grant_ended",
  "kind_not_allowed",
  "amount_above_limit",
  "guardian_signature_required",
  "counterparty_not_named",
  "counterparty_not_active",
  "counterparty_not_read",
];

/** The three reasons that answer "cannot tell"; every other reason answers "fails". */
const CANNOT_TELL = ["node_needed", "node_other_chain", "counterparty_not_read"];

/** The checks about the document alone, which stop at the first refusal. */
const ABOUT_THE_DOCUMENT_ALONE = REASONS.slice(0, 7);

/** The sentence of each reason, written out. */
const SENTENCES: Record<string, string> = {
  act_malformed:
    "This is not a signed act in the form: a key, a value or a spelling is not the form's.",
  form_unknown: "The domain or the types are not those of the form novi.agent-act/1.",
  words_unknown: "The words in the document are not the words of the form.",
  kind_unknown: "The kind of act is not one of the eleven kinds a grant names.",
  amount_malformed: "The amount is neither US dollars with two decimals nor the words: not stated.",
  content_missing: "The document names no content: its content hash is zero.",
  time_not_in_form:
    "The time the document states is not after its issue, or is more than 72 hours after it.",
  issued_ahead: "The document states an issue time that has not come yet.",
  time_passed:
    "The time the document states has passed. A signature shown now cannot be told from one given after that time, so the document is answered as not signed.",
  content_mismatch: "The content given does not hash to the content hash the document states.",
  no_legal_body: "The record states no legal body for this agent.",
  other_deployment:
    "The document is made for another chain or another factory than the legal body's.",
  other_legal_body: "The document names another agent or another legal body than the record's.",
  charter_not_published:
    "The record does not show a Charter for this legal body now, so it shows no grant an act could be made under.",
  form_not_in_record: "The record does not publish this form for this legal body.",
  record_mismatch: "The document does not name the place where this record is read.",
  company_mismatch:
    "The document does not state the Company's legal name and filing number as the record states them.",
  no_agent_key:
    "The record shows no Agent Key apart from the Guardian Wallet: the agent can make no act under the Charter (section 4).",
  agent_signature_missing: "The document carries no signature of the Agent Key.",
  agent_signature_wrapped:
    "The Agent Key's signature is wrapped for an account that is not deployed (ERC-6492). The form takes none.",
  agent_signature_not_valid:
    "The signature is not the Agent Key's: it is not the key's own, and the account does not accept it.",
  node_needed:
    "The signature is not a plain signature of the Agent Key. Whether an account that holds code accepts it can be read only from a node of the chain: give one.",
  node_other_chain: "The node given is on another chain than the legal body's.",
  guardian_wallet_mismatch:
    "The document names a Guardian Wallet that is not the one the record shows.",
  guardian_signature_missing:
    "The document names the Guardian Wallet and carries no signature of it.",
  guardian_signature_not_valid:
    "The second signature is not a plain signature of the Guardian Wallet's key.",
  standing_not_active: "The standing of the legal body does not read active.",
  grant_unreadable: "The grant in the record does not hash to its digest.",
  grant_version_replaced:
    "The document recites a version of the grant that the Guardian has since narrowed. Ask for a document that recites the grant as it stands.",
  grant_unknown: "The document recites a digest that is no version of the grant in the record.",
  issued_before_grant:
    "The document states an issue time before the record first showed this version of the grant.",
  grant_revoked: "The Guardian revoked the grant.",
  grant_ended:
    "The last day of the grant has passed, or the record gives the grant a state this check does not know.",
  kind_not_allowed: "The grant does not allow this kind of act.",
  amount_above_limit:
    "The amount is above the amount the grant names for this kind of act, and the grant does not allow the act above it.",
  guardian_signature_required:
    "The grant allows this act only with the Guardian Wallet's signature beside the agent's, and the document names no Guardian Wallet.",
  counterparty_not_named:
    "The grant covers only a party whose own legal body reads active in the record, and the document names no legal body of the counterparty: it names none, or it names the agent's own.",
  counterparty_not_active:
    "The legal body the document names for the counterparty does not read active in the record.",
  counterparty_not_read:
    "The grant covers only a party whose own legal body reads active in the record. Give the record's answer for the legal body the document names.",
};

/** What a check never tells (section 3.8 of the plan), written out, in their order. */
const ALWAYS = [
  "Every limit of the grant is declared: nothing of Novi Corpus's stops the agent from exceeding it.",
  "The amount is the one the document states. Compare it with what the document is about.",
  "The kind of act is the one the document states. What the content amounts to is not read.",
  "When each signature was given: only that it is shown before the time the document states.",
  "The grant, the Agent Key's state and the Guardian Wallet are read from the record's Charter block, which Novi Corpus does not sign.",
];
/** When the content was not given. */
const CONTENT_NOT_GIVEN = "The content was not given, so its hash was not compared.";
/** When the kind is buying, paying or engaging a contractor and the grant lets the agent act
 *  alone. */
const THIRTY_DAYS =
  "The amount per thirty days: this record keeps no list of an agent's acts, so the acts of the last thirty days cannot be added up.";
/** When the Agent Key's signature was accepted under ERC-1271. */
const ACCOUNT_ACCEPTED =
  "An account that holds code accepted the signature at the block read. Who controls such an account can change.";
/** When the document names a Guardian Wallet and the manifest was not given. */
const MANIFEST_NOT_GIVEN =
  "The Guardian Wallet was read from the record's Charter block and was not held to the manifest the legal body commits to.";
/** When the grant the document recites covers only a party whose own legal body reads active, and
 *  the document names a legal body that is neither the zero address nor the agent's own. */
const COUNTERPARTY_AS_STATED =
  "The counterparty's legal body is the one the document states. The check tells whether it reads active in the record, not whether it is the legal body of the party the agent deals with: compare the two.";

/** The long dash, U+2014, written as its code so this file holds none. */
const EM_DASH = String.fromCharCode(0x2014);

/** A sentence in plain printable ASCII, under the words rule of the record's tests. */
function expectPlainWords(s: string): void {
  expect(s).toMatch(/^[\x20-\x7e]+$/);
  expect(s).not.toMatch(/enforced|manager|non-custodial/i);
  expect(s).not.toContain(EM_DASH);
}

// ── The record, the act and the reader ─────────────────────────────────────────────────────────

/** Where the statement fixtures' lookups by agent are served: the base the caller pins. */
const STATEMENT_BASE = "https://api.example.test/legal-bodies/by-agent/";
/** The address of agent 42's lookup: what the caller read the answer at. */
const RECORD_URL = `${STATEMENT_BASE}42`;
/** The form's address on the same deployment. */
const FORM_URL = "https://api.example.test/legal-bodies/act-form/1";
/** The note of the form in the block (section 3.6 of the plan). The check does not read it. */
const FORM_NOTE =
  "The form of an agent's signed act (sections 5.4 and 5.6 of the Charter) is published at the address in this block. This record keeps no list of the acts an agent signs and checks none of them: a counterparty checks an act against this record itself.";
/** What the record served as the form before the form was published: a block an earlier
 *  deployment answered. */
const FORM_NOT_PUBLISHED = {
  status: "not_published",
  url: null,
  note: "The form of an agent's signed act (section 5.4 of the Charter) is not published in this record yet. Until it is, no act can be made in that form.",
};

const HOUR = 3_600;
/** The checker's clock: a minute after the statement, the grant's first showing and the act. */
const NOW = CLOCK_S + 60;
/** The bytes of what the act is about. */
const CONTENT = stringToBytes("order 1");
/** The block a fake reader reads at. */
const READ_BLOCK = 5_000n;

/** The Agent Key (anvil's account 3), the Guardian Wallet's key (anvil's account 2, the statement
 *  fixtures' tenant) and a third key (anvil's account 4). */
const AGENT_KEY = ANVIL_ACCOUNT_3;
const GUARDIAN_KEY = ANVIL_ACCOUNT_2;
const THIRD_KEY = ANVIL_ACCOUNT_4;
type Key = typeof AGENT_KEY;

/** Fixture A narrowed: buying up to 180 per act. */
const A_NARROWED: GrantChoices = {
  ...A,
  acts: {
    ...A.acts,
    buy: { allowed: true, perAct: 180, per30Days: 1000, above: "guardian_signature" },
  },
};

const asReceived = (v: unknown): Json => JSON.parse(JSON.stringify(v));

/** A JSON copy of `v` with `change` made to it: a received value is never changed in place. */
function edited(v: Json, change: (copy: Json) => void): Json {
  const copy = structuredClone(v);
  change(copy);
  return copy;
}

let s: StatementStores;
let statementChain: FakeStatementChain;

beforeEach(() => {
  s = openStatementStores();
  statementChain = new FakeStatementChain();
  // The record's ops lines.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

type Signed = Extract<StatementOutcome, { kind: "statement" }>;

/** The statement of an agent (42 unless told otherwise), over the fake chain, on the fixed clock. */
async function stated(agentId = "42"): Promise<Signed> {
  const out = await statementForAgent(statementDeps(s, statementChain), agentId);
  if (out.kind !== "statement") throw new Error(`expected a statement, got ${JSON.stringify(out)}`);
  return out;
}

/** A ready customer company of the tenant with a check that passed: its statement shows its name. */
function checkedCompany(): string {
  const companyId = readyCompany(s);
  s.checks.append(passedCheck(companyId));
  return companyId;
}

/** The two keys the record publishes in the block with the form, held to what the check reads:
 *  the Guardian Wallet, the row's, checksummed; and the form at its address naming this agent's
 *  lookup, after the Agent Key, the last two keys of the block. */
function expectTheForm(block: Extract<CharterBlock, { status: "published" }>, guardian: Address) {
  expect(Object.keys(block).slice(-3)).toEqual(["agentKey", "guardianWallet", "actForm"]);
  expect(block.guardianWallet).toBe(getAddress(guardian));
  expect(block.actForm).toEqual({
    status: "published",
    form: AGENT_ACT_FORM,
    url: FORM_URL,
    record: RECORD_URL,
    note: FORM_NOTE,
  });
  expect(Object.keys(block.actForm)).toEqual(["status", "form", "url", "record", "note"]);
}

/** The answer of the lookup by agent 42, in the shape the route serves, as received: the block as
 *  the record gives it to the lookup by agent. */
async function answerFor(row: LegalBodyRecord): Promise<Json> {
  const out = await stated();
  const { block } = await charterOfStatement(recordDeps(s), out, {
    textUrl: `${RECORD_URL}/charter`,
    actFormUrl: FORM_URL,
    recordUrl: RECORD_URL,
  });
  if (block.status === "published") expectTheForm(block, row.guardian);
  return asReceived({
    agentId: out.agentId,
    legalBody: true,
    standing: out.standing,
    publicId: out.publicId,
    network: "testnet",
    links: { transparency: "https://www.example.test/transparency", statement: RECORD_URL },
    checkedAt: new Date(CLOCK_MS).toISOString(),
    statement: out.statement,
    treasury: null,
    pot: null,
    charter: block,
  });
}

interface BodyOptions {
  choices?: GrantChoices;
  /** The agent's wallet in the registry: the Agent Key's address unless told otherwise. */
  wallet?: Address;
  /** The wallet holds contract code, so the statement flags it. */
  contract?: boolean;
}

/** A Charter body of a checked company for agent 42, under `choices` (A unless told otherwise),
 *  linked on chain with the agent's wallet. */
function charterBodyOf(o: BodyOptions = {}): {
  row: LegalBodyRecord;
  grant: Grant;
  built: BuiltAgreement;
} {
  const madeBody = charterBody(s, checkedCompany(), { choices: o.choices ?? A });
  const wallet = o.wallet ?? AGENT_KEY.address;
  statementChain.link(madeBody.row, { wallet });
  if (o.contract === true) statementChain.codes.set(wallet.toLowerCase(), "contract");
  return madeBody;
}

interface Body {
  row: LegalBodyRecord;
  grant: Grant;
  built: BuiltAgreement;
  answer: Json;
}

async function body(o: BodyOptions = {}): Promise<Body> {
  const madeBody = charterBodyOf(o);
  return { ...madeBody, answer: await answerFor(madeBody.row) };
}

/**
 * What the agent states, read from the answer alone: the statement's chain, factory, company,
 * agent and legal body, the block's lookup address and grant as it stands; a purchase of 150.00 of
 * `CONTENT`, no counterparty, no Guardian Wallet, issued at the fixed clock, to be signed within
 * the hour. `over` changes values, or makes them from the ones read.
 */
function valuesFrom(
  answer: Json,
  over: Partial<AgentActValues> | ((v: AgentActValues) => Partial<AgentActValues>) = {},
): AgentActValues {
  const m = answer.statement.message;
  const c = answer.charter;
  const values: AgentActValues = {
    chainId: Number(m.chainId),
    factory: m.factory,
    legalName: m.legalName,
    filingNumber: m.filingNumber,
    agentId: BigInt(m.agentId),
    legalBody: m.legalBody,
    record: c.actForm.record,
    grantDigest: c.grants[0].digest,
    kind: "buy",
    amountUsd: "150.00",
    counterpartyLegalBody: zeroAddress,
    contentHash: keccak256(CONTENT),
    guardianWallet: zeroAddress,
    issuedAt: BigInt(CLOCK_S),
    signBefore: BigInt(CLOCK_S + HOUR),
  };
  return { ...values, ...(typeof over === "function" ? over(values) : over) };
}

/** `typedData` signed by `key` as a wallet signs it: as it arrives. */
async function signatureOf(key: Key, typedData: AgentActTypedData): Promise<Hex> {
  return (await key.signTypedData(asReceived(typedData))) as Hex;
}

/** Who signs: the Agent Key unless told otherwise (null: no one), and no one beside it unless
 *  told. */
interface Signers {
  agent?: Key | null;
  guardian?: Key | null;
}

/** The act stating `values`, signed by `signers`, as received. */
async function act(values: AgentActValues, signers: Signers = {}): Promise<Json> {
  const typedData = buildAgentAct(values);
  const agent = signers.agent === undefined ? AGENT_KEY : signers.agent;
  const guardian = signers.guardian ?? null;
  return asReceived(
    agentActWire(typedData, {
      agentKey: agent === null ? null : await signatureOf(agent, typedData),
      guardianWallet: guardian === null ? null : await signatureOf(guardian, typedData),
    }),
  );
}

/** The values of an act made with the Guardian Wallet's signature beside the agent's. */
const withGuardian = (over: Partial<AgentActValues> = {}): Partial<AgentActValues> => ({
  guardianWallet: GUARDIAN_KEY.address,
  ...over,
});

/** Signed by the Agent Key and the Guardian Wallet's key. */
const BOTH: Signers = { guardian: GUARDIAN_KEY };

/** The digest of a received act that reads. */
function digestOf(w: Json): Hex {
  const read = readAgentAct(w);
  if (read === null) throw new Error("digestOf: the act does not read");
  return agentActDigest(read.typedData);
}

/** A chain reader that answers what it is told, on the fixtures' chain unless told otherwise, at
 *  `READ_BLOCK`, and records what it is asked. */
class FakeReader implements ActChainReader {
  readonly asked: { address: Address; digest: Hex; signature: Hex }[] = [];
  constructor(readonly answer: { hasCode: boolean; accepted: boolean; chainId?: number }) {}
  async erc1271(address: Address, digest: Hex, signature: Hex) {
    this.asked.push({ address, digest, signature });
    return {
      chainId: this.answer.chainId ?? CHAIN_ID,
      block: READ_BLOCK,
      hasCode: this.answer.hasCode,
      accepted: this.answer.accepted,
    };
  }
}
const accepting = () => new FakeReader({ hasCode: true, accepted: true });
const refusing = () => new FakeReader({ hasCode: true, accepted: false });
const findingNoCode = () => new FakeReader({ hasCode: false, accepted: false });

/** What a check of `theAct` against `answer` is given: read at the agent's lookup, on the
 *  checker's clock. */
function inputOf(answer: Json, theAct: Json, over: Partial<ActCheckInput> = {}): ActCheckInput {
  return { act: theAct, answer, recordUrl: RECORD_URL, nowSeconds: NOW, ...over };
}

/** The check of `theAct` against `answer`, read at the agent's lookup, on the checker's clock. */
function check(answer: Json, theAct: Json, over: Partial<ActCheckInput> = {}) {
  return checkAgentAct(inputOf(answer, theAct, over));
}

/** The result's keys, in their order. */
const RESULT_KEYS = [
  "verdict",
  "reason",
  "digest",
  "signedBy",
  "agentSignature",
  "readAtBlock",
  "grantSays",
  "notTold",
];

/** The answer of the lookup by address for another legal body (agent 43, under the October
 *  agreement, of another checked company), linked and active, as received. */
async function counterpartyAnswer(): Promise<Json> {
  const { row } = octoberBody(s, checkedCompany(), { agentId: "43" });
  statementChain.link(row);
  const out = await stated("43");
  expect(out.standing).toBe("active");
  return asReceived({
    address: out.statement.message.legalBody,
    legalBody: true,
    standing: out.standing,
    agentId: out.agentId,
    publicId: out.publicId,
    name: out.statement.message.legalName,
    network: "testnet",
    links: {
      transparency: "https://www.example.test/transparency",
      metadata: null,
      statement: `${STATEMENT_BASE}43`,
    },
    formation: null,
    checkedAt: new Date(CLOCK_MS).toISOString(),
    statement: out.statement,
    treasury: null,
    pot: null,
  });
}

/** An act under fixture B: services provided for 100.00 to the legal body of the counterparty's
 *  answer, which the act names. */
async function underB(): Promise<{ b: Body; counterparty: Json; act: Json }> {
  const b = await body({ choices: B });
  const counterparty = await counterpartyAnswer();
  const theAct = await act(
    valuesFrom(b.answer, {
      kind: "provideServices",
      amountUsd: "100.00",
      counterpartyLegalBody: counterparty.statement.message.legalBody,
    }),
  );
  return { b, counterparty, act: theAct };
}

/** The answer of the lookup by address for the acting legal body's own address, as received: the
 *  agent's own statement, as the record answers a legal body's own address. */
function ownAnswer(b: Body): Json {
  const m = b.answer.statement.message;
  return asReceived({
    address: m.legalBody,
    legalBody: true,
    standing: b.answer.standing,
    agentId: b.answer.agentId,
    publicId: b.answer.publicId,
    name: m.legalName,
    network: "testnet",
    links: {
      transparency: "https://www.example.test/transparency",
      metadata: null,
      statement: RECORD_URL,
    },
    formation: null,
    checkedAt: new Date(CLOCK_MS).toISOString(),
    statement: b.answer.statement,
    treasury: null,
    pot: null,
  });
}

/** An act under fixture B, services provided for 100.00, naming the acting legal body itself for
 *  the counterparty. */
async function namingItself(b: Body): Promise<Json> {
  return act(
    valuesFrom(b.answer, (v) => ({
      kind: "provideServices",
      amountUsd: "100.00",
      counterpartyLegalBody: v.legalBody,
    })),
  );
}

/** A body whose grant the Guardian narrowed to `A_NARROWED`, before the record first showed the
 *  text. */
async function narrowedBody(): Promise<Body & { v1: Grant; v2: Grant }> {
  const madeBody = charterBodyOf();
  const v2 = buildGrant(A_NARROWED, { number: 1, version: 2 });
  await signedChange(s.grantChanges, madeBody.row, madeBody.grant, v2, {
    signer: GUARDIAN_KEY,
    issuedAt: CLOCK_S - 60,
    changedAt: CLOCK_S - 30,
  });
  return { ...madeBody, answer: await answerFor(madeBody.row), v1: madeBody.grant, v2 };
}

/** A body whose grant the Guardian revoked, before the record first showed the text. */
async function revokedBody(o: BodyOptions = {}): Promise<Body> {
  const madeBody = charterBodyOf(o);
  await signedChange(s.grantChanges, madeBody.row, madeBody.grant, null, {
    signer: GUARDIAN_KEY,
    issuedAt: CLOCK_S - 60,
    changedAt: CLOCK_S - 30,
  });
  return { ...madeBody, answer: await answerFor(madeBody.row) };
}

// ── The cases of the 39 reasons ────────────────────────────────────────────────────────────────

/** What a case gives the check: the act, the answer, and any other input. */
type Made = Partial<ActCheckInput> & { act: Json; answer: Json };

interface Case {
  reason: ActCheckReason;
  /** The smallest change to a passing act. */
  name: string;
  make: () => Promise<Made>;
}

/** The passing act, signed by the agent alone, with `change` made to a copy of it. */
const actChanged = (change: (w: Json) => void) => async (): Promise<Made> => {
  const b = await body();
  return { answer: b.answer, act: edited(await act(valuesFrom(b.answer)), change) };
};

/** The passing act, checked against a copy of its answer with `change` made to it. */
const answerChanged = (change: (a: Json) => void) => async (): Promise<Made> => {
  const b = await body();
  return { answer: edited(b.answer, change), act: await act(valuesFrom(b.answer)) };
};

/** An act stating the passing values changed by `over`, signed by `signers`. */
const stating =
  (
    over: Partial<AgentActValues> | ((v: AgentActValues) => Partial<AgentActValues>),
    signers: Signers = {},
    o: BodyOptions = {},
  ) =>
  async (): Promise<Made> => {
    const b = await body(o);
    return { answer: b.answer, act: await act(valuesFrom(b.answer, over), signers) };
  };

/** The passing act, checked with `over` given beside it. */
const checkedWith = (over: () => Partial<ActCheckInput>) => async (): Promise<Made> => {
  const b = await body();
  return { answer: b.answer, act: await act(valuesFrom(b.answer)), ...over() };
};

const CASES: Case[] = [
  {
    reason: "act_malformed",
    name: "the act carries no signatures",
    make: actChanged((w) => Reflect.deleteProperty(w, "signatures")),
  },
  {
    reason: "act_malformed",
    name: "the agent's number is spelled with a leading zero",
    make: actChanged((w) => {
      w.typedData.message.agentId = `0${w.typedData.message.agentId}`;
    }),
  },
  {
    reason: "act_malformed",
    name: "a Guardian signature beside a document that names the zero address",
    make: stating({}, BOTH),
  },
  {
    reason: "act_malformed",
    name: "the document declares a type of its own (a field renamed)",
    make: actChanged((w) => {
      w.typedData.types.AgentAct[7].name = "kindOfAct";
    }),
  },
  {
    reason: "act_malformed",
    name: "the Guardian's signature is 64 bytes",
    make: async () => {
      const b = await body();
      const theAct = await act(valuesFrom(b.answer, withGuardian()), BOTH);
      return {
        answer: b.answer,
        act: edited(theAct, (w) => {
          w.signatures.guardianWallet = w.signatures.guardianWallet.slice(0, 2 + 128);
        }),
      };
    },
  },
  {
    reason: "form_unknown",
    name: "the domain's name",
    make: actChanged((w) => {
      w.typedData.domain.name = "Novi Corpus Agent Acts";
    }),
  },
  {
    reason: "form_unknown",
    name: "the domain's version",
    make: actChanged((w) => {
      w.typedData.domain.version = "2";
    }),
  },
  {
    reason: "form_unknown",
    name: "the primary type",
    make: actChanged((w) => {
      w.typedData.primaryType = "AgentAction";
    }),
  },
  {
    reason: "words_unknown",
    name: "the words with one letter changed",
    make: actChanged((w) => {
      const m = w.typedData.message;
      m.statement = m.statement.replace("Agent Key", "agent Key");
    }),
  },
  {
    reason: "kind_unknown",
    name: "a kind no grant names",
    make: actChanged((w) => {
      w.typedData.message.kind = "lend";
    }),
  },
  {
    reason: "kind_unknown",
    name: "a kind in another letter case",
    make: actChanged((w) => {
      w.typedData.message.kind = "Buy";
    }),
  },
  {
    reason: "amount_malformed",
    name: "one decimal",
    make: actChanged((w) => {
      w.typedData.message.amountUsd = "150.0";
    }),
  },
  {
    reason: "amount_malformed",
    name: "no decimals",
    make: actChanged((w) => {
      w.typedData.message.amountUsd = "150";
    }),
  },
  {
    reason: "amount_malformed",
    name: "the words with a full stop",
    make: actChanged((w) => {
      w.typedData.message.amountUsd = "not stated.";
    }),
  },
  {
    reason: "content_missing",
    name: "a zero content hash",
    make: actChanged((w) => {
      w.typedData.message.contentHash = `0x${"0".repeat(64)}`;
    }),
  },
  {
    reason: "time_not_in_form",
    name: "the time to sign before is the time of issue",
    make: actChanged((w) => {
      w.typedData.message.signBefore = w.typedData.message.issuedAt;
    }),
  },
  {
    reason: "time_not_in_form",
    name: "the time to sign before is before the issue",
    make: actChanged((w) => {
      w.typedData.message.signBefore = String(CLOCK_S - 1);
    }),
  },
  {
    reason: "time_not_in_form",
    name: "a window of 259201 seconds",
    make: actChanged((w) => {
      w.typedData.message.signBefore = String(CLOCK_S + 259_201);
    }),
  },
  {
    reason: "issued_ahead",
    name: "issued 61 seconds after the checker's clock",
    make: stating({ issuedAt: BigInt(NOW + 61), signBefore: BigInt(NOW + 61 + HOUR) }),
  },
  {
    reason: "time_passed",
    name: "checked at the time to sign before",
    make: checkedWith(() => ({ nowSeconds: CLOCK_S + HOUR })),
  },
  {
    reason: "content_mismatch",
    name: "other content given",
    make: checkedWith(() => ({ content: stringToBytes("order 2") })),
  },
  {
    reason: "no_legal_body",
    name: "an answer whose statement is null",
    make: answerChanged((a) => {
      a.statement = null;
    }),
  },
  {
    reason: "no_legal_body",
    name: "an answer with no statement",
    make: answerChanged((a) => Reflect.deleteProperty(a, "statement")),
  },
  {
    reason: "no_legal_body",
    name: "no answer at all",
    make: async () => {
      const b = await body();
      return { answer: null, act: await act(valuesFrom(b.answer)) };
    },
  },
  {
    reason: "other_deployment",
    name: "another chain",
    make: stating({ chainId: CHAIN_ID + 1 }),
  },
  {
    reason: "other_deployment",
    name: "another factory",
    make: stating({ factory: OTHER_FACTORY }),
  },
  {
    reason: "other_legal_body",
    name: "another agent",
    make: stating({ agentId: 43n }),
  },
  {
    reason: "other_legal_body",
    name: "another legal body",
    make: stating({ legalBody: BODY }),
  },
  {
    reason: "charter_not_published",
    name: "a block that reads not_published",
    make: answerChanged((a) => {
      a.charter = {
        status: "not_published",
        asOf: CLOCK_S,
        firstPublishedAt: CLOCK_S,
        note: CHARTER_RECORD_NOTES.notShownNow,
      };
    }),
  },
  {
    reason: "charter_not_published",
    name: "a block that reads unavailable",
    make: answerChanged((a) => {
      a.charter = { status: "unavailable", asOf: CLOCK_S, note: CHARTER_RECORD_NOTES.unavailable };
    }),
  },
  {
    reason: "charter_not_published",
    name: "a block that reads no_charter",
    make: answerChanged((a) => {
      a.charter = { status: "no_charter", asOf: CLOCK_S, note: CHARTER_RECORD_NOTES.noCharter };
    }),
  },
  {
    reason: "charter_not_published",
    name: "an answer with no charter key",
    make: answerChanged((a) => Reflect.deleteProperty(a, "charter")),
  },
  {
    reason: "form_not_in_record",
    name: "the block's form reads not_published",
    make: answerChanged((a) => {
      a.charter.actForm = FORM_NOT_PUBLISHED;
    }),
  },
  {
    reason: "form_not_in_record",
    name: "the block publishes another form",
    make: answerChanged((a) => {
      a.charter.actForm.form = "novi.agent-act/2";
    }),
  },
  {
    reason: "record_mismatch",
    name: "the document names another address for the record",
    make: stating({ record: `${RECORD_URL}/` }),
  },
  {
    reason: "record_mismatch",
    name: "the caller read the answer at another address",
    make: checkedWith(() => ({ recordUrl: RECORD_URL.replace("https://", "http://") })),
  },
  {
    reason: "record_mismatch",
    name: "the block names another address for the record",
    make: answerChanged((a) => {
      a.charter.actForm.record = `${STATEMENT_BASE}0042`;
    }),
  },
  {
    reason: "company_mismatch",
    name: "the legal name with a space after it",
    make: stating((v) => ({ legalName: `${v.legalName} ` })),
  },
  {
    reason: "company_mismatch",
    name: "another filing number",
    make: stating((v) => ({ filingNumber: `${v.filingNumber}0` })),
  },
  {
    reason: "no_agent_key",
    name: "the block's Agent Key reads none",
    make: answerChanged((a) => {
      a.charter.agentKey = {
        state: "none",
        address: null,
        readAtBlock: a.charter.agentKey.readAtBlock,
        note: CHARTER_RECORD_NOTES.noAgentKey,
      };
    }),
  },
  {
    reason: "no_agent_key",
    name: "the block's Agent Key reads same_as_guardian",
    make: answerChanged((a) => {
      a.charter.agentKey = {
        state: "same_as_guardian",
        address: null,
        readAtBlock: a.charter.agentKey.readAtBlock,
        note: CHARTER_RECORD_NOTES.agentKeyIsGuardian,
      };
    }),
  },
  {
    reason: "no_agent_key",
    name: "the block's Agent Key is not the statement's wallet",
    make: answerChanged((a) => {
      a.charter.agentKey.address = THIRD_KEY.address;
    }),
  },
  {
    reason: "no_agent_key",
    name: "the registry names the Guardian Wallet for the agent, which signs",
    make: stating({}, { agent: GUARDIAN_KEY }, { wallet: TENANT }),
  },
  {
    reason: "agent_signature_missing",
    name: "no signature of the Agent Key",
    make: actChanged((w) => {
      w.signatures.agentKey = null;
    }),
  },
  {
    reason: "agent_signature_wrapped",
    name: "the Agent Key's signature wrapped under ERC-6492",
    make: async () => {
      const b = await body({ contract: true });
      const theAct = await act(valuesFrom(b.answer));
      return {
        answer: b.answer,
        act: edited(theAct, (w) => {
          w.signatures.agentKey = serializeErc6492Signature({
            address: OTHER_FACTORY,
            data: "0x",
            signature: w.signatures.agentKey,
          });
        }),
        chain: accepting(),
      };
    },
  },
  {
    reason: "agent_signature_not_valid",
    name: "a third key's signature, the account holding no code",
    make: async () => ({ ...(await stating({}, { agent: THIRD_KEY })()), chain: findingNoCode() }),
  },
  {
    reason: "agent_signature_not_valid",
    name: "a third key's signature, the account refusing it",
    make: async () => ({
      ...(await stating({}, { agent: THIRD_KEY }, { contract: true })()),
      chain: refusing(),
    }),
  },
  {
    reason: "node_needed",
    name: "a third key's signature and no node",
    make: stating({}, { agent: THIRD_KEY }, { contract: true }),
  },
  {
    reason: "node_other_chain",
    name: "a third key's signature and a node of another chain",
    make: async () => ({
      ...(await stating({}, { agent: THIRD_KEY }, { contract: true })()),
      chain: new FakeReader({ hasCode: true, accepted: true, chainId: CHAIN_ID + 1 }),
    }),
  },
  {
    reason: "guardian_wallet_mismatch",
    name: "the document names a third wallet, which signs",
    make: stating(
      { amountUsd: "200.01", guardianWallet: THIRD_KEY.address },
      { guardian: THIRD_KEY },
    ),
  },
  {
    reason: "guardian_wallet_mismatch",
    name: "a manifest edited to name a third wallet",
    make: async () => {
      const b = await body();
      return {
        answer: b.answer,
        act: await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), BOTH),
        manifest: b.built.manifest.replace(TENANT, THIRD_KEY.address),
      };
    },
  },
  {
    reason: "guardian_wallet_mismatch",
    name: "the manifest with one space after it, which names the Guardian Wallet and does not hash to the statement's",
    make: async () => {
      const b = await body();
      return {
        answer: b.answer,
        act: await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), BOTH),
        manifest: `${b.built.manifest} `,
      };
    },
  },
  {
    reason: "guardian_wallet_mismatch",
    name: "a manifest that names another wallet than the block",
    make: async () => {
      const b = await body();
      const answer = edited(b.answer, (a) => {
        a.charter.guardianWallet = THIRD_KEY.address;
      });
      return {
        answer,
        act: await act(
          valuesFrom(answer, { amountUsd: "200.01", guardianWallet: THIRD_KEY.address }),
          { guardian: THIRD_KEY },
        ),
        manifest: b.built.manifest,
      };
    },
  },
  {
    reason: "guardian_signature_missing",
    name: "the document names the Guardian Wallet for buy 150.00, and only the agent signs",
    make: stating(withGuardian()),
  },
  {
    reason: "guardian_signature_not_valid",
    name: "the second signature is the Agent Key's",
    make: stating(withGuardian({ amountUsd: "200.01" }), { guardian: AGENT_KEY }),
  },
  {
    reason: "guardian_signature_not_valid",
    name: "the second signature is a third key's",
    make: stating(withGuardian({ amountUsd: "200.01" }), { guardian: THIRD_KEY }),
  },
  {
    reason: "standing_not_active",
    name: "the statement's standing reads inactive",
    make: answerChanged((a) => {
      a.statement.message.standing = "inactive";
    }),
  },
  {
    reason: "standing_not_active",
    name: "the grant's state reads standing_not_active beside a statement that reads active",
    make: answerChanged((a) => {
      a.charter.grants[0].state = "standing_not_active";
      a.charter.grants[0].stateNote = CHARTER_RECORD_NOTES.standingNotActive;
    }),
  },
  {
    reason: "grant_unreadable",
    name: "the block's canonical text altered",
    make: answerChanged((a) => {
      a.charter.grants[0].canonical = a.charter.grants[0].canonical.replace(
        '"perAct":2000',
        '"perAct":2001',
      );
    }),
  },
  {
    reason: "grant_unreadable",
    name: "a canonical text that hashes to its digest and is no grant",
    make: answerChanged((a) => {
      a.charter.grants[0].canonical = "{}";
      a.charter.grants[0].digest = keccak256(stringToBytes("{}"));
    }),
  },
  {
    reason: "grant_unreadable",
    name: "no grant in the block",
    make: answerChanged((a) => {
      a.charter.grants = [];
    }),
  },
  {
    reason: "grant_version_replaced",
    name: "the document recites version 1 after a narrowing",
    make: async () => {
      const b = await narrowedBody();
      return {
        answer: b.answer,
        act: await act(valuesFrom(b.answer, { grantDigest: b.v1.digest })),
      };
    },
  },
  {
    reason: "grant_unknown",
    name: "the document recites a digest of no version",
    make: stating({ grantDigest: keccak256(stringToBytes("no grant")) }),
  },
  {
    reason: "issued_before_grant",
    name: "issued a second before the record first showed the grant",
    make: stating({ issuedAt: BigInt(CLOCK_S - 1), signBefore: BigInt(CLOCK_S - 1 + HOUR) }),
  },
  {
    reason: "grant_revoked",
    name: "the Guardian revoked the grant",
    make: async () => {
      const b = await revokedBody();
      return { answer: b.answer, act: await act(valuesFrom(b.answer)) };
    },
  },
  {
    reason: "grant_ended",
    name: "the grant's last day has passed",
    make: stating({}, {}, { choices: { ...A, endsOn: "2026-10-01" } }),
  },
  {
    reason: "grant_ended",
    name: "a state the check does not know",
    make: answerChanged((a) => {
      a.charter.grants[0].state = "paused";
    }),
  },
  {
    reason: "kind_not_allowed",
    name: "employ under fixture A, signed by both (section 5.1)",
    make: stating(withGuardian({ kind: "employ", amountUsd: "100.00" }), BOTH),
  },
  {
    reason: "amount_above_limit",
    name: "pay 200.01 under fixture A, signed by both (section 5.1)",
    make: stating(withGuardian({ kind: "pay", amountUsd: "200.01" }), BOTH),
  },
  {
    reason: "amount_above_limit",
    name: "pay 200.01, the block's choices altered to allow it (the check reads the canonical text)",
    make: async () => {
      const b = await body();
      return {
        answer: edited(b.answer, (a) => {
          a.charter.grants[0].choices.acts.pay.above = "guardian_signature";
          a.charter.grants[0].choices.acts.pay.perAct = 1_000_000;
        }),
        act: await act(
          valuesFrom(b.answer, withGuardian({ kind: "pay", amountUsd: "200.01" })),
          BOTH,
        ),
      };
    },
  },
  {
    reason: "guardian_signature_required",
    name: "buy 200.01 signed by the agent alone",
    make: stating({ amountUsd: "200.01" }),
  },
  {
    reason: "counterparty_not_named",
    name: "under fixture B, the document names the zero address",
    make: async () => {
      const b = await body({ choices: B });
      return {
        answer: b.answer,
        act: await act(valuesFrom(b.answer, { kind: "provideServices", amountUsd: "100.00" })),
      };
    },
  },
  {
    reason: "counterparty_not_named",
    name: "under fixture B, the document names the acting legal body itself, beside that body's own active answer",
    make: async () => {
      const b = await body({ choices: B });
      return { answer: b.answer, act: await namingItself(b), counterparty: ownAnswer(b) };
    },
  },
  {
    reason: "counterparty_not_active",
    name: "under fixture B, the counterparty's answer reads inactive",
    make: async () => {
      const { b, counterparty, act: theAct } = await underB();
      return {
        answer: b.answer,
        act: theAct,
        counterparty: edited(counterparty, (c) => {
          c.standing = "inactive";
          c.statement.message.standing = "inactive";
        }),
      };
    },
  },
  {
    reason: "counterparty_not_active",
    name: "under fixture B, the counterparty's statement is for another chain than the agent's",
    make: async () => {
      const { b, counterparty, act: theAct } = await underB();
      return {
        answer: b.answer,
        act: theAct,
        counterparty: edited(counterparty, (c) => {
          c.statement.message.chainId = "1";
        }),
      };
    },
  },
  {
    reason: "counterparty_not_active",
    name: "under fixture B, the counterparty's answer is about another address",
    make: async () => {
      const b = await body({ choices: B });
      const counterparty = await counterpartyAnswer();
      return {
        answer: b.answer,
        act: await act(
          valuesFrom(b.answer, {
            kind: "provideServices",
            amountUsd: "100.00",
            counterpartyLegalBody: BODY,
          }),
        ),
        counterparty,
      };
    },
  },
  {
    reason: "counterparty_not_read",
    name: "under fixture B, a named legal body and no answer for it",
    make: async () => {
      const { b, act: theAct } = await underB();
      return { answer: b.answer, act: theAct };
    },
  },
];

// ── The tests ──────────────────────────────────────────────────────────────────────────────────

describe("the reasons and the sentences", () => {
  test("the 39 reasons, in their order, each with its verdict", () => {
    expect(ACT_CHECK_REASONS).toEqual(REASONS);
    expect(ACT_CHECK_REASONS).toHaveLength(39);
    expect(Object.keys(ACT_CHECK_REASON_VERDICTS)).toEqual(REASONS);
    for (const reason of REASONS)
      expect(ACT_CHECK_REASON_VERDICTS[reason as ActCheckReason]).toBe(
        CANNOT_TELL.includes(reason) ? "cannot_tell" : "fails",
      );
  });

  test("the sentence of each reason, character for character, ASCII, under the words rule", () => {
    expect(Object.keys(ACT_CHECK_SENTENCES)).toEqual(REASONS);
    expect(ACT_CHECK_SENTENCES).toEqual(SENTENCES);
    for (const sentence of Object.values(ACT_CHECK_SENTENCES)) expectPlainWords(sentence);
  });

  test("what a check cannot tell, character for character, ASCII, under the words rule", () => {
    expect(ACT_CHECK_NOT_TOLD_ALWAYS).toEqual(ALWAYS);
    expect(ACT_CHECK_NOT_TOLD).toEqual({
      limitsDeclared: ALWAYS[0],
      amountAsStated: ALWAYS[1],
      kindAsStated: ALWAYS[2],
      whenSigned: ALWAYS[3],
      blockNotSigned: ALWAYS[4],
      contentNotGiven: CONTENT_NOT_GIVEN,
      thirtyDays: THIRTY_DAYS,
      accountAccepted: ACCOUNT_ACCEPTED,
      manifestNotGiven: MANIFEST_NOT_GIVEN,
      counterpartyAsStated: COUNTERPARTY_AS_STATED,
    });
    // Ten sentences, the five that every result holds first, the counterparty's last.
    expect(Object.keys(ACT_CHECK_NOT_TOLD)).toEqual([
      "limitsDeclared",
      "amountAsStated",
      "kindAsStated",
      "whenSigned",
      "blockNotSigned",
      "contentNotGiven",
      "thirtyDays",
      "accountAccepted",
      "manifestNotGiven",
      "counterpartyAsStated",
    ]);
    expect(ACT_CHECK_NOT_TOLD_ALWAYS).toHaveLength(5);
    for (const sentence of Object.values(ACT_CHECK_NOT_TOLD)) expectPlainWords(sentence);
  });

  test("the lists and the sentences are frozen", () => {
    expect(Object.isFrozen(ACT_CHECK_REASONS)).toBe(true);
    expect(Object.isFrozen(ACT_CHECK_REASON_VERDICTS)).toBe(true);
    expect(Object.isFrozen(ACT_CHECK_SENTENCES)).toBe(true);
    expect(Object.isFrozen(ACT_CHECK_NOT_TOLD)).toBe(true);
    expect(Object.isFrozen(ACT_CHECK_NOT_TOLD_ALWAYS)).toBe(true);
  });
});

describe("an act that passes", () => {
  test("signed by the agent alone: the Agent Key's own signature, the agent alone under the grant, and what the check cannot tell", async () => {
    expect(GUARDIAN_KEY.address).toBe(TENANT);
    const b = await body();
    expect(b.answer.statement.message.agentWallet).toBe(AGENT_KEY.address);
    expect(b.answer.charter.agentKey.state).toBe("separate");
    const theAct = await act(valuesFrom(b.answer));

    const result = await check(b.answer, theAct);
    expect(result).toEqual({
      verdict: "passes",
      reason: null,
      digest: digestOf(theAct),
      signedBy: "agent_key",
      agentSignature: "key",
      readAtBlock: null,
      grantSays: "agent_alone",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, THIRTY_DAYS],
    });
    expect(Object.keys(result)).toEqual(RESULT_KEYS);
  });

  test("buy 200.01 signed by both: the Agent Key and the Guardian Wallet, only with the Guardian Wallet's signature under the grant", async () => {
    const b = await body();
    expect(b.answer.charter.guardianWallet).toBe(GUARDIAN_KEY.address);
    const theAct = await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), BOTH);

    expect(await check(b.answer, theAct)).toEqual({
      verdict: "passes",
      reason: null,
      digest: digestOf(theAct),
      signedBy: "agent_key_and_guardian_wallet",
      agentSignature: "key",
      readAtBlock: null,
      grantSays: "with_guardian_signature",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, MANIFEST_NOT_GIVEN],
    });
  });

  test("buy 150.00 signed by both, though the grant lets the agent act alone", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer, withGuardian()), BOTH);
    expect(await check(b.answer, theAct)).toMatchObject({
      verdict: "passes",
      signedBy: "agent_key_and_guardian_wallet",
      grantSays: "agent_alone",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, THIRTY_DAYS, MANIFEST_NOT_GIVEN],
    });
  });

  test("the content given hashes to the content hash: its sentence leaves notTold", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer));
    expect(await check(b.answer, theAct, { content: CONTENT })).toMatchObject({
      verdict: "passes",
      notTold: [...ALWAYS, THIRTY_DAYS],
    });
  });

  test("a kind with no amount per thirty days: no sentence about thirty days", async () => {
    const b = await body();
    const theAct = await act(
      valuesFrom(b.answer, { kind: "receivePayment", amountUsd: "not stated" }),
    );
    expect(await check(b.answer, theAct)).toMatchObject({
      verdict: "passes",
      grantSays: "agent_alone",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN],
    });
  });
});

describe("each of the 39 reasons, from the smallest change to a passing act", () => {
  test("the cases answer every reason, in the order of the check", () => {
    expect([...new Set(CASES.map((c) => c.reason))]).toEqual(REASONS);
  });

  test.each(CASES)("$reason: $name", async (c) => {
    const given = await c.make();
    // For the document's own checks, a reader that accepts anything: a check that ran on would
    // ask it about a signature that the change made no longer the Agent Key's own.
    const reader = accepting();
    const early = ABOUT_THE_DOCUMENT_ALONE.includes(c.reason);
    const result = await check(given.answer, given.act, {
      ...given,
      chain: early ? reader : given.chain,
    });
    expect(result.reason).toBe(c.reason);
    expect(result.verdict).toBe(CANNOT_TELL.includes(c.reason) ? "cannot_tell" : "fails");
    expect(Object.keys(result)).toEqual(RESULT_KEYS);
    if (early) {
      // Nothing after the document's own checks ran: no digest before the document is in the
      // form, no signature read, no grant read, no content compared.
      expect(result).toEqual({
        verdict: "fails",
        reason: c.reason,
        digest: REASONS.indexOf(c.reason) < 3 ? null : digestOf(given.act),
        signedBy: null,
        agentSignature: null,
        readAtBlock: null,
        grantSays: null,
        notTold: ALWAYS,
      });
      expect(reader.asked).toEqual([]);
    }
  });
});

describe("the order", () => {
  test("a bad signature of the Agent Key and a revoked grant: agent_signature_not_valid", async () => {
    const b = await revokedBody();
    expect(b.answer.charter.grants[0].state).toBe("revoked");
    const theAct = await act(valuesFrom(b.answer), { agent: THIRD_KEY });
    expect(await check(b.answer, theAct, { chain: findingNoCode() })).toMatchObject({
      verdict: "fails",
      reason: "agent_signature_not_valid",
      signedBy: null,
    });
  });

  test("no node for an account that holds code and a revoked grant: fails with grant_revoked, not cannot_tell", async () => {
    const b = await revokedBody({ contract: true });
    expect(b.answer.statement.message.agentWalletIsContract).toBe(true);
    const theAct = await act(valuesFrom(b.answer), { agent: THIRD_KEY });
    expect(await check(b.answer, theAct)).toMatchObject({
      verdict: "fails",
      reason: "grant_revoked",
      signedBy: null,
      agentSignature: null,
    });
  });

  test("from check 8 on, the first refusal wins whatever comes after it", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer, { amountUsd: "200.01" }), { agent: THIRD_KEY });
    // The content (10), the signature (21) and the Guardian's signature the grant asks for (36).
    expect(
      await check(b.answer, theAct, { content: stringToBytes("order 2"), chain: refusing() }),
    ).toMatchObject({ verdict: "fails", reason: "content_mismatch", readAtBlock: "5000" });
  });

  test("the time has passed: the signatures are not read, and nothing is answered as signed", async () => {
    const b = await body({ contract: true });
    const theAct = await act(valuesFrom(b.answer), { agent: THIRD_KEY });
    const reader = accepting();
    expect(await check(b.answer, theAct, { chain: reader, nowSeconds: CLOCK_S + HOUR })).toEqual({
      verdict: "fails",
      reason: "time_passed",
      digest: digestOf(theAct),
      signedBy: null,
      agentSignature: null,
      readAtBlock: null,
      grantSays: "agent_alone",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, THIRTY_DAYS],
    });
    expect(reader.asked).toEqual([]);
  });
});

describe("every reason found", () => {
  /** The check with every reason it found, held to the rule that ties the two: `found` in the
   *  order of the reasons, each once, and the result's reason the first of `found` that fails,
   *  else the first of `found`. */
  async function checkedWithReasons(input: ActCheckInput) {
    const answered = await checkAgentActWithReasons(input);
    const { result, found } = answered;
    expect(found).toEqual(REASONS.filter((r) => (found as string[]).includes(r)));
    expect(result.reason).toBe(found.find((r) => !CANNOT_TELL.includes(r)) ?? found[0] ?? null);
    return answered;
  }

  /** Buy 200.01 under fixture A, naming the Guardian Wallet, signed by `agent` (the Agent Key
   *  unless told otherwise) and not by the Guardian Wallet. */
  const guardianNotSigned = (answer: Json, agent: Key = AGENT_KEY) =>
    act(valuesFrom(answer, withGuardian({ amountUsd: "200.01" })), { agent });

  test("an act that passes: nothing found, and the result the check answers for the same input", async () => {
    const b = await body();
    const input = inputOf(b.answer, await act(valuesFrom(b.answer)));
    const { result, found } = await checkedWithReasons(input);
    expect(found).toEqual([]);
    expect(result.verdict).toBe("passes");
    expect(result).toEqual(await checkAgentAct(input));
  });

  test("buy 200.01 under fixture A, naming the Guardian Wallet, signed by the agent alone: only the Guardian Wallet's signature", async () => {
    const b = await body();
    const { result, found } = await checkedWithReasons(
      inputOf(b.answer, await guardianNotSigned(b.answer)),
    );
    expect(result.reason).toBe("guardian_signature_missing");
    expect(found).toEqual(["guardian_signature_missing"]);
  });

  test("the same act under a grant the Guardian revoked: the same reason, and the revocation behind it", async () => {
    const b = await revokedBody();
    expect(b.answer.charter.grants[0].state).toBe("revoked");
    const { result, found } = await checkedWithReasons(
      inputOf(b.answer, await guardianNotSigned(b.answer)),
    );
    expect(result.reason).toBe("guardian_signature_missing");
    expect(found).toEqual(["guardian_signature_missing", "grant_revoked"]);
  });

  test("the same, the Agent Key's signature not a plain one and no node: the cannot tell first in found, and the verdict fails", async () => {
    const b = await revokedBody({ contract: true });
    const { result, found } = await checkedWithReasons(
      inputOf(b.answer, await guardianNotSigned(b.answer, THIRD_KEY)),
    );
    expect(found).toEqual(["node_needed", "guardian_signature_missing", "grant_revoked"]);
    expect(result).toMatchObject({ verdict: "fails", reason: "guardian_signature_missing" });
  });

  test("a kind that is not one of the eleven: the one refusal of the document's own checks", async () => {
    const b = await body();
    const theAct = edited(await act(valuesFrom(b.answer)), (w) => {
      w.typedData.message.kind = "lend";
    });
    const { result, found } = await checkedWithReasons(inputOf(b.answer, theAct));
    expect(found).toEqual(["kind_unknown"]);
    expect(result.reason).toBe("kind_unknown");
  });

  test("a document whose time has passed: only that", async () => {
    const b = await body();
    const { found } = await checkedWithReasons(
      inputOf(b.answer, await act(valuesFrom(b.answer)), { nowSeconds: CLOCK_S + HOUR }),
    );
    expect(found).toEqual(["time_passed"]);
  });

  test("in the order of the reasons, not the order the check came on them: a grant whose state reads standing_not_active, and a document that recites no version of it", async () => {
    const b = await body();
    const answer = edited(b.answer, (a) => {
      a.charter.grants[0].state = "standing_not_active";
      a.charter.grants[0].stateNote = CHARTER_RECORD_NOTES.standingNotActive;
    });
    const theAct = await act(
      valuesFrom(answer, { grantDigest: keccak256(stringToBytes("no grant")) }),
    );
    // The check reads the grant's state (check 32) after the digest it recites (check 30).
    const { found } = await checkedWithReasons(inputOf(answer, theAct));
    expect(found).toEqual(["standing_not_active", "grant_unknown"]);
  });
});

describe("the time, to the second", () => {
  test("checked a second before the time to sign before: passes; at that time: time_passed", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer));
    expect(await check(b.answer, theAct, { nowSeconds: CLOCK_S + HOUR - 1 })).toMatchObject({
      verdict: "passes",
    });
    expect(await check(b.answer, theAct, { nowSeconds: CLOCK_S + HOUR })).toMatchObject({
      verdict: "fails",
      reason: "time_passed",
    });
  });

  test("issued 60 seconds after the checker's clock: passes; 61: issued_ahead", async () => {
    const b = await body();
    const at = (issuedAt: number) =>
      act(
        valuesFrom(b.answer, { issuedAt: BigInt(issuedAt), signBefore: BigInt(issuedAt + HOUR) }),
      );
    expect(await check(b.answer, await at(NOW + 60))).toMatchObject({ verdict: "passes" });
    expect(await check(b.answer, await at(NOW + 61))).toMatchObject({
      verdict: "fails",
      reason: "issued_ahead",
    });
  });

  test("a window of 259200 seconds: passes; 259201: time_not_in_form", async () => {
    const b = await body();
    const within = (seconds: number) =>
      act(valuesFrom(b.answer, { signBefore: BigInt(CLOCK_S + seconds) }));
    expect(await check(b.answer, await within(259_200))).toMatchObject({ verdict: "passes" });
    expect(await check(b.answer, await within(259_201))).toMatchObject({
      verdict: "fails",
      reason: "time_not_in_form",
    });
  });

  test("a fraction of a second on the checker's clock is rounded down", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer));
    expect(await check(b.answer, theAct, { nowSeconds: CLOCK_S + HOUR - 0.5 })).toMatchObject({
      verdict: "passes",
    });
  });

  test("a clock that is not a finite number is the caller's mistake: the check throws", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer));
    await expect(check(b.answer, theAct, { nowSeconds: Number.NaN })).rejects.toThrow(/nowSeconds/);
  });
});

describe("the Agent Key as an account that holds code (ERC-1271)", () => {
  test("a 65-byte signature of another key that the account accepts: passes, read at the block, with the sentence of an account", async () => {
    const b = await body({ contract: true });
    const theAct = await act(valuesFrom(b.answer), { agent: THIRD_KEY });
    const reader = accepting();

    expect(await check(b.answer, theAct, { chain: reader })).toEqual({
      verdict: "passes",
      reason: null,
      digest: digestOf(theAct),
      signedBy: "agent_key",
      agentSignature: "erc1271",
      readAtBlock: "5000",
      grantSays: "agent_alone",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, THIRTY_DAYS, ACCOUNT_ACCEPTED],
    });
    expect(reader.asked).toEqual([
      {
        address: AGENT_KEY.address,
        digest: digestOf(theAct),
        signature: theAct.signatures.agentKey,
      },
    ]);
  });

  test("an account that refuses it, and an address with no code: agent_signature_not_valid, read at the block", async () => {
    const b = await body({ contract: true });
    const theAct = await act(valuesFrom(b.answer), { agent: THIRD_KEY });
    for (const reader of [refusing(), findingNoCode()]) {
      expect(await check(b.answer, theAct, { chain: reader })).toMatchObject({
        verdict: "fails",
        reason: "agent_signature_not_valid",
        signedBy: null,
        agentSignature: null,
        readAtBlock: "5000",
      });
      expect(reader.asked).toHaveLength(1);
    }
  });

  test.each([
    { name: "accepted reads the raw bytes4 0xffffffff", hasCode: true, accepted: "0xffffffff" },
    { name: "hasCode reads the code itself", hasCode: "0x6080", accepted: true },
  ])(
    "a reader whose answer is not a boolean ($name): agent_signature_not_valid",
    async ({ hasCode, accepted }) => {
      const b = await body({ contract: true });
      const theAct = await act(valuesFrom(b.answer), { agent: THIRD_KEY });
      // A reader of the caller's own that answers values of another type: only `true` accepts.
      const reader: ActChainReader = {
        erc1271: async () =>
          ({ chainId: CHAIN_ID, block: READ_BLOCK, hasCode, accepted }) as unknown as Awaited<
            ReturnType<ActChainReader["erc1271"]>
          >,
      };
      expect(await check(b.answer, theAct, { chain: reader })).toMatchObject({
        verdict: "fails",
        reason: "agent_signature_not_valid",
        signedBy: null,
        agentSignature: null,
        readAtBlock: "5000",
      });
    },
  );

  test("a signature of 200 bytes is taken to the reader as it is", async () => {
    const b = await body({ contract: true });
    const long = `0x${"5a".repeat(200)}` as Hex;
    const theAct = edited(await act(valuesFrom(b.answer)), (w) => {
      w.signatures.agentKey = long;
    });
    const reader = accepting();
    expect(await check(b.answer, theAct, { chain: reader })).toMatchObject({
      verdict: "passes",
      agentSignature: "erc1271",
    });
    expect(reader.asked).toEqual([
      { address: AGENT_KEY.address, digest: digestOf(theAct), signature: long },
    ]);
  });

  test("a signature with the ERC-6492 marker: agent_signature_wrapped, and the reader is never called", async () => {
    const b = await body({ contract: true });
    const theAct = edited(await act(valuesFrom(b.answer)), (w) => {
      w.signatures.agentKey = serializeErc6492Signature({
        address: OTHER_FACTORY,
        data: "0x",
        signature: w.signatures.agentKey,
      });
    });
    const reader = accepting();
    expect(await check(b.answer, theAct, { chain: reader })).toMatchObject({
      verdict: "fails",
      reason: "agent_signature_wrapped",
      agentSignature: null,
    });
    expect(reader.asked).toEqual([]);
  });

  test("the key's own signature never calls the reader, also when the statement flags a contract", async () => {
    const b = await body({ contract: true });
    expect(b.answer.statement.message.agentWalletIsContract).toBe(true);
    const theAct = await act(valuesFrom(b.answer));
    const reader = accepting();
    expect(await check(b.answer, theAct, { chain: reader })).toMatchObject({
      verdict: "passes",
      agentSignature: "key",
      readAtBlock: null,
    });
    expect(reader.asked).toEqual([]);
  });

  test("no node: cannot tell, and the reason says to give one", async () => {
    const b = await body({ contract: true });
    const theAct = await act(valuesFrom(b.answer), { agent: THIRD_KEY });
    expect(await check(b.answer, theAct)).toMatchObject({
      verdict: "cannot_tell",
      reason: "node_needed",
      signedBy: null,
      agentSignature: null,
      readAtBlock: null,
      grantSays: "agent_alone",
    });
  });
});

describe("the Guardian Wallet's signature: a plain signature of its key only", () => {
  test.each([
    { name: "the Agent Key", key: AGENT_KEY },
    { name: "a third key", key: THIRD_KEY },
  ])(
    "signed by $name: guardian_signature_not_valid, and a reader that would accept it is never asked",
    async ({ key }) => {
      const b = await body();
      const theAct = await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), {
        guardian: key,
      });
      const reader = accepting();
      expect(await check(b.answer, theAct, { chain: reader })).toMatchObject({
        verdict: "fails",
        reason: "guardian_signature_not_valid",
        signedBy: "agent_key",
        agentSignature: "key",
      });
      expect(reader.asked).toEqual([]);
    },
  );

  test("of 64 bytes: act_malformed, and a reader that would accept it is never asked", async () => {
    const b = await body();
    const theAct = edited(
      await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), BOTH),
      (w) => {
        w.signatures.guardianWallet = w.signatures.guardianWallet.slice(0, 2 + 128);
      },
    );
    const reader = accepting();
    expect(await check(b.answer, theAct, { chain: reader })).toMatchObject({
      verdict: "fails",
      reason: "act_malformed",
    });
    expect(reader.asked).toEqual([]);
  });
});

describe("the Guardian Wallet held to the manifest", () => {
  test("given, hashing to the statement's, naming the block's Guardian Wallet: passes, and its sentence leaves notTold", async () => {
    const b = await body();
    expect(keccak256(stringToBytes(b.built.manifest))).toBe(
      b.answer.statement.message.oaManifestHash,
    );
    const theAct = await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), BOTH);
    expect(await check(b.answer, theAct, { manifest: b.built.manifest })).toMatchObject({
      verdict: "passes",
      signedBy: "agent_key_and_guardian_wallet",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN],
    });
  });

  test("an act the agent signs alone does not read the manifest", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer));
    expect(await check(b.answer, theAct, { manifest: "not a manifest" })).toMatchObject({
      verdict: "passes",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, THIRTY_DAYS],
    });
  });

  test("a manifest that names the Guardian Wallet but does not hash to the statement's: signed by both, yet not answered as signed by the Guardian Wallet", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), BOTH);
    // One space after it: it still reads, and still names the block's Guardian Wallet; only its
    // hash, the wallet's one tie to what Novi Corpus signs, is not the statement's.
    const spaced = `${b.built.manifest} `;
    expect(JSON.parse(spaced).guardian).toBe(b.answer.charter.guardianWallet);
    expect(keccak256(stringToBytes(spaced))).not.toBe(b.answer.statement.message.oaManifestHash);
    expect(await check(b.answer, theAct, { manifest: spaced })).toMatchObject({
      verdict: "fails",
      reason: "guardian_wallet_mismatch",
      signedBy: "agent_key",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN],
    });
  });

  test("a manifest edited to name another wallet: signed by both, yet not answered as signed by the Guardian Wallet", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer, withGuardian({ amountUsd: "200.01" })), BOTH);
    expect(
      await check(b.answer, theAct, {
        manifest: b.built.manifest.replace(TENANT, THIRD_KEY.address),
      }),
    ).toMatchObject({
      verdict: "fails",
      reason: "guardian_wallet_mismatch",
      signedBy: "agent_key",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN],
    });
  });
});

describe("the grant", () => {
  test("after a narrowing, a document that recites version 2 passes; one that recites version 1 is grant_version_replaced", async () => {
    const b = await narrowedBody();
    const [grant] = b.answer.charter.grants;
    expect(grant.version).toBe(2);
    expect(grant.digest).toBe(b.v2.digest);
    expect(grant.history.map((v: Json) => v.digest)).toEqual([b.v1.digest]);

    expect(await check(b.answer, await act(valuesFrom(b.answer)))).toMatchObject({
      verdict: "passes",
      grantSays: "agent_alone",
    });
    expect(
      await check(b.answer, await act(valuesFrom(b.answer, { grantDigest: b.v1.digest }))),
    ).toMatchObject({ verdict: "fails", reason: "grant_version_replaced", grantSays: null });
  });

  test("the narrowed version's amount: buy 180.01 needs the Guardian Wallet's signature", async () => {
    const b = await narrowedBody();
    expect(
      await check(b.answer, await act(valuesFrom(b.answer, { amountUsd: "180.01" }))),
    ).toMatchObject({ verdict: "fails", reason: "guardian_signature_required" });
  });

  test("a choices key altered to allow more changes nothing: the check reads the canonical text", async () => {
    const b = await body();
    const answer = edited(b.answer, (a) => {
      a.charter.grants[0].choices.heavyActs.employ = { mode: "alone", perAct: 1_000_000 };
    });
    const theAct = await act(
      valuesFrom(answer, withGuardian({ kind: "employ", amountUsd: "1.00" })),
      BOTH,
    );
    expect(await check(answer, theAct)).toMatchObject({
      verdict: "fails",
      reason: "kind_not_allowed",
      grantSays: null,
    });
  });
});

describe("the counterparty", () => {
  test("under fixture B, a named legal body whose answer reads active: passes", async () => {
    const { b, counterparty, act: theAct } = await underB();
    expect(await check(b.answer, theAct, { counterparty })).toMatchObject({
      verdict: "passes",
      grantSays: "agent_alone",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, COUNTERPARTY_AS_STATED],
    });
  });

  test("under fixture B, a document that names the acting legal body itself: counterparty_not_named, with no answer for it and with that body's own active answer, and no sentence of the counterparty", async () => {
    const b = await body({ choices: B });
    const own = ownAnswer(b);
    expect(own.statement.message).toMatchObject({
      legalBody: b.answer.statement.message.legalBody,
      standing: "active",
    });
    const theAct = await namingItself(b);
    for (const counterparty of [undefined, own])
      expect(
        await check(b.answer, theAct, { counterparty }),
        counterparty === undefined ? "no answer" : "its own answer",
      ).toEqual({
        verdict: "fails",
        reason: "counterparty_not_named",
        digest: digestOf(theAct),
        signedBy: "agent_key",
        agentSignature: "key",
        readAtBlock: null,
        grantSays: "agent_alone",
        notTold: [...ALWAYS, CONTENT_NOT_GIVEN],
      });
  });

  test("under fixture B, the zero address: counterparty_not_named, and no sentence of the counterparty", async () => {
    const b = await body({ choices: B });
    const theAct = await act(
      valuesFrom(b.answer, { kind: "provideServices", amountUsd: "100.00" }),
    );
    expect(await check(b.answer, theAct, { counterparty: ownAnswer(b) })).toMatchObject({
      verdict: "fails",
      reason: "counterparty_not_named",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN],
    });
  });

  test("under fixture A, a document that names the acting legal body itself passes as before, and holds no sentence of the counterparty", async () => {
    const b = await body();
    const theAct = await act(valuesFrom(b.answer, (v) => ({ counterpartyLegalBody: v.legalBody })));
    for (const counterparty of [undefined, ownAnswer(b)])
      expect(await check(b.answer, theAct, { counterparty })).toMatchObject({
        verdict: "passes",
        reason: null,
        notTold: [...ALWAYS, CONTENT_NOT_GIVEN, THIRTY_DAYS],
      });
  });

  test("under fixture B, a named legal body other than the agent's own: notTold ends with the sentence of the counterparty, whatever the verdict", async () => {
    const { b, counterparty, act: theAct } = await underB();
    const inactive = edited(counterparty, (c) => {
      c.standing = "inactive";
      c.statement.message.standing = "inactive";
    });
    const cases: [Json, string, string | null][] = [
      [counterparty, "passes", null],
      [inactive, "fails", "counterparty_not_active"],
      [undefined, "cannot_tell", "counterparty_not_read"],
    ];
    for (const [given, verdict, reason] of cases) {
      const result = await check(b.answer, theAct, { counterparty: given });
      expect(result, verdict).toMatchObject({ verdict, reason });
      expect(result.notTold, verdict).toEqual([
        ...ALWAYS,
        CONTENT_NOT_GIVEN,
        COUNTERPARTY_AS_STATED,
      ]);
    }

    // A refusal before checks 37 to 39: still told.
    const mismatch = await check(b.answer, theAct, {
      counterparty,
      content: stringToBytes("order 2"),
    });
    expect(mismatch).toMatchObject({ verdict: "fails", reason: "content_mismatch" });
    expect(mismatch.notTold).toEqual([...ALWAYS, COUNTERPARTY_AS_STATED]);

    // Last, after the manifest's sentence.
    const both = await act(
      valuesFrom(
        b.answer,
        withGuardian({
          kind: "provideServices",
          amountUsd: "100.00",
          counterpartyLegalBody: counterparty.statement.message.legalBody,
        }),
      ),
      BOTH,
    );
    expect(await check(b.answer, both, { counterparty })).toMatchObject({
      verdict: "passes",
      signedBy: "agent_key_and_guardian_wallet",
      notTold: [...ALWAYS, CONTENT_NOT_GIVEN, MANIFEST_NOT_GIVEN, COUNTERPARTY_AS_STATED],
    });
  });

  test("under fixture A, a named legal body is not read: no answer, or one that reads inactive, passes", async () => {
    const b = await body();
    const counterparty = await counterpartyAnswer();
    const theAct = await act(
      valuesFrom(b.answer, { counterpartyLegalBody: counterparty.statement.message.legalBody }),
    );
    expect(await check(b.answer, theAct)).toMatchObject({ verdict: "passes" });
    const inactive = edited(counterparty, (c) => {
      c.statement.message.standing = "inactive";
    });
    expect(await check(b.answer, theAct, { counterparty: inactive })).toMatchObject({
      verdict: "passes",
    });
  });
});
