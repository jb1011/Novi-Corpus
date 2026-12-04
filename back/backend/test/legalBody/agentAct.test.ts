/**
 * The form of an agent's signed act, `novi.agent-act/1`: its words, its constants, its EIP-712
 * domain and type, the document built from plain values, its digest, the wire form and its strict
 * reader, the amount's spelling, and the form's document the record publishes.
 *
 * Every key that signs is one of anvil's published test accounts, taken from the helpers; every
 * address is a fixture's placeholder, taken from the helpers; the company's filing number is the
 * invention the statement fixtures' passed check records, and its legal name an invention of this
 * test, since the public docs print the worked example; the grant is fixture A, whose amounts are
 * made up. The only values written out here are the words, the type string, the form's document,
 * the example's legal name and the two hashes of the worked example.
 */
import {
  type Address,
  type Hex,
  concat,
  encodeAbiParameters,
  getAddress,
  hashTypedData,
  keccak256,
  recoverAddress,
  stringToBytes,
  toHex,
  zeroAddress,
} from "viem";
import { describe, expect, test } from "vitest";
import { ADOPTION_DOMAIN_NAME } from "../../src/legalBody/adoption";
import {
  AGENT_ACT_AMOUNT_NOT_STATED,
  AGENT_ACT_AMOUNT_PATTERN,
  AGENT_ACT_DOMAIN_NAME,
  AGENT_ACT_DOMAIN_VERSION,
  AGENT_ACT_FIELDS,
  AGENT_ACT_FORM,
  AGENT_ACT_FORM_DOCUMENT,
  AGENT_ACT_KINDS,
  AGENT_ACT_MAX_AHEAD_SECONDS,
  AGENT_ACT_MAX_WINDOW_SECONDS,
  AGENT_ACT_PRIMARY_TYPE,
  AGENT_ACT_TYPE_STRING,
  type AgentActTypedData,
  type AgentActValues,
  type AgentActWire,
  agentActDigest,
  agentActDomain,
  agentActWire,
  buildAgentAct,
  isAgentActAmount,
  readAgentAct,
} from "../../src/legalBody/agentAct";
import { GRANT_ACT_KINDS, GRANT_HEAVY_ACTS, buildGrant } from "../../src/legalBody/grant";
import {
  GRANT_CHANGE_DOMAIN_NAME,
  GRANT_CHANGE_MAX_AHEAD_SECONDS,
} from "../../src/legalBody/grantChange";
import { EIP712_DOMAIN_FIELDS, STATEMENT_DOMAIN_NAME } from "../../src/legalBody/statement";
import {
  AGENT_ACT_STATEMENTS_ACCEPTED,
  AGENT_ACT_STATEMENT_2026_12_DRAFT_1,
  AGENT_ACT_WORDS,
} from "../../src/legalBody/texts/agentActStatement";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  CHAIN_ID,
  FACTORY,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import { BODY, OTHER_FACTORY } from "../helpers/legalBodyFixtures";
import { CLOCK_S, passedCheck } from "../helpers/legalBodyStatementFixtures";

// biome-ignore lint/suspicious/noExplicitAny: a received act is any JSON value.
type Json = any;

/** The words of the form (section 3.3 of the plan), written out. */
const WORDS =
  "This document is an act made in the name of the Company named here, through the agent named here, under the grant whose digest is recited here, in the form of sections 5.4 and 5.6 of the Legal Body Charter of the Legal Body named here. It is signed with the Agent Key. Where a Guardian Wallet is named here, it is signed with the Guardian Wallet too: each signs this same document before the time stated here, a signature given after that time has no effect, and an act so signed binds the Company where a grant in force calls for that signature. A signature on this document counts for no other document. What the agent may do is read in the record named here.";

/** The type string of the form (section 3.2 of the plan), written out. */
const TYPE =
  "AgentAct(string statement,string legalName,string filingNumber,uint256 agentId,address legalBody,string record,bytes32 grantDigest,string kind,string amountUsd,address counterpartyLegalBody,bytes32 contentHash,address guardianWallet,uint256 issuedAt,uint256 signBefore)";

/** The fourteen fields, written out, in the type string's order. */
const FOURTEEN = [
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
];

/** The four fields of the domain, written out. */
const DOMAIN_FIELDS = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];

/** The eleven kinds, written out, in order. */
const ELEVEN = [
  "provideServices",
  "acceptEngagement",
  "issueInvoice",
  "receivePayment",
  "buy",
  "pay",
  "engageContractor",
  "employ",
  "borrow",
  "guarantee",
  "transferProperty",
];

/** The form's document (section 3.6 of the plan), written out, its keys in their order. */
const FORM_DOCUMENT = {
  form: "novi.agent-act/1",
  words: { version: "2026-12-draft-1", status: "draft" },
  domain: { name: "Novi Corpus Agent Act", version: "1" },
  domainNote:
    "chainId and verifyingContract are the chain id and the factory that the signed statement of the legal body names.",
  primaryType: "AgentAct",
  types: { EIP712Domain: DOMAIN_FIELDS, AgentAct: FOURTEEN },
  typeString: TYPE,
  statement: WORDS,
  fields: [
    {
      name: "statement",
      type: "string",
      states: "The words of this form, word for word.",
    },
    {
      name: "legalName",
      type: "string",
      states: "The Company's legal name, as the signed statement of the legal body states it.",
    },
    {
      name: "filingNumber",
      type: "string",
      states: "The Company's filing number, as the signed statement of the legal body states it.",
    },
    {
      name: "agentId",
      type: "uint256",
      states: "The Agent Identity's number, as the signed statement states it.",
    },
    {
      name: "legalBody",
      type: "address",
      states: "The Legal Body's address, as the signed statement states it.",
    },
    {
      name: "record",
      type: "string",
      states:
        "Where the record can be read: the address of this agent's lookup, as the record's Charter block gives it (actForm.record).",
    },
    {
      name: "grantDigest",
      type: "bytes32",
      states:
        "The digest of the grant the act is made under, as the record's Charter block shows it for the grant as it stands.",
    },
    {
      name: "kind",
      type: "string",
      states: "The kind of act: one of the eleven kinds a grant names.",
    },
    {
      name: "amountUsd",
      type: "string",
      states:
        "The whole value of the act in US dollars, with two decimals, or the words: not stated.",
    },
    {
      name: "counterpartyLegalBody",
      type: "address",
      states:
        "The address of the counterparty's own legal body, or the zero address when the document names none.",
    },
    {
      name: "contentHash",
      type: "bytes32",
      states:
        "keccak256 of the bytes of what the act is about, as the two parties hold it. Never zero.",
    },
    {
      name: "guardianWallet",
      type: "address",
      states:
        "The zero address for an act the agent signs alone. The Guardian Wallet of the legal body for an act made with the Guardian Wallet's signature beside the agent's.",
    },
    {
      name: "issuedAt",
      type: "uint256",
      states: "When the document was issued, in unix seconds.",
    },
    {
      name: "signBefore",
      type: "uint256",
      states:
        "The time before which the document is signed, in unix seconds: after issuedAt, and at most 259200 seconds (72 hours) after it.",
    },
  ],
  kinds: ELEVEN,
  amount: { pattern: "^(0|[1-9][0-9]{0,12})\\.[0-9]{2}$", notStated: "not stated" },
  maxSignWindowSeconds: 259200,
  priceSource: null,
  rules: [
    "The Agent Key signs the EIP-712 digest of the document, before the time the document states. Its signature is a plain signature of that key, or, where the Agent Key is an account that holds code, one that account accepts under ERC-1271 at the block read. A signature wrapped under ERC-6492 is not taken.",
    "Where the document names a Guardian Wallet, the Guardian Wallet signs the same digest, with a plain signature of its key, before the time the document states. A signature given after that time has no effect (section 5.6 of the Charter).",
    "A document that states a time that is not after its issue, or that is more than 72 hours after its issue, is not in this form.",
    "The amount is stated only for a value in US dollars or in USDC, one USDC counting as one US dollar. A value in anything else, or one that cannot be stated, is written: not stated. The act is then above every amount (section 5.2 of the Charter). This record names no price source.",
    "Where the grant covers only a party whose own legal body reads active in this record, the document names that legal body.",
    "Every limit of a grant is declared: nothing of Novi Corpus's stops the agent from exceeding it. This record keeps no list of the acts an agent signs.",
  ],
};

/** The long dash, U+2014, written as its code so this file holds none. */
const EM_DASH = String.fromCharCode(0x2014);

/** A sentence in plain printable ASCII, under the words rule of the record's tests. */
function expectPlainWords(s: string): void {
  expect(s).toMatch(/^[\x20-\x7e]+$/);
  expect(s).not.toMatch(/enforced|manager|non-custodial/i);
  expect(s).not.toContain(EM_DASH);
}

/** Every string a value holds, at any depth. */
function stringsOf(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (typeof v === "object" && v !== null) return Object.values(v).flatMap(stringsOf);
  return [];
}

/** A value as it arrives over the wire: JSON, read back. */
const asReceived = (v: object): Json => JSON.parse(JSON.stringify(v));

/** The Agent Key of these tests (anvil's account 3) and the Guardian Wallet's key (anvil's account
 *  2, the statement fixtures' tenant), both taken from the helpers. */
const AGENT_KEY = ANVIL_ACCOUNT_3;
const GUARDIAN_SIGNER = ANVIL_ACCOUNT_2;
const GUARDIAN_WALLET: Address = GUARDIAN_SIGNER.address;

/** The worked example's legal name: its own invention, written here, since the public docs print
 *  the example and a company is named a DAO LLC there. The filing number is the one the statement
 *  fixtures' passed check records. */
const LEGAL_NAME = "Example Holdings DAO LLC";
const FILING_NUMBER = passedCheck("the example's company").registryFilingId!;

/** Version 1 of fixture grant A. */
const GRANT_A = buildGrant(A, { number: 1, version: 1 });

/** The chain id of the worked example: Arc testnet's. */
const EXAMPLE_CHAIN_ID = 5_042_002;

/**
 * The worked example: on chain 5042002, the fixtures' factory and legal body, a company of its own
 * name with the passed check's filing number, agent 42 and its lookup, version 1 of fixture grant
 * A, a purchase of 150.00 with no counterparty named, about the bytes of "order 1", signed by the
 * agent alone, issued at the fixed clock and to be signed within the hour.
 */
const EXAMPLE: AgentActValues = {
  chainId: EXAMPLE_CHAIN_ID,
  factory: FACTORY,
  legalName: LEGAL_NAME,
  filingNumber: FILING_NUMBER,
  agentId: 42n,
  legalBody: BODY,
  record: "https://api.example.test/legal-bodies/by-agent/42",
  grantDigest: GRANT_A.digest,
  kind: "buy",
  amountUsd: "150.00",
  counterpartyLegalBody: zeroAddress,
  contentHash: keccak256(stringToBytes("order 1")),
  guardianWallet: zeroAddress,
  issuedAt: BigInt(CLOCK_S),
  signBefore: BigInt(CLOCK_S + 3_600),
};

/** The same act above the agent's own amount, naming the Guardian Wallet. */
const WITH_GUARDIAN: AgentActValues = {
  ...EXAMPLE,
  amountUsd: "200.01",
  guardianWallet: GUARDIAN_WALLET,
};

/** `typedData` signed by `key` as a wallet signs it: as it arrives. */
async function signed(key: typeof AGENT_KEY, typedData: AgentActTypedData): Promise<Hex> {
  return (await key.signTypedData(asReceived(typedData))) as Hex;
}

/** The example signed by the agent alone, and the act above its amount signed by both. */
async function alone(): Promise<AgentActWire> {
  const typedData = buildAgentAct(EXAMPLE);
  return agentActWire(typedData, {
    agentKey: await signed(AGENT_KEY, typedData),
    guardianWallet: null,
  });
}
async function both(): Promise<AgentActWire> {
  const typedData = buildAgentAct(WITH_GUARDIAN);
  return agentActWire(typedData, {
    agentKey: await signed(AGENT_KEY, typedData),
    guardianWallet: await signed(GUARDIAN_SIGNER, typedData),
  });
}

/** A document no one signed yet. */
const NO_SIGNATURES = { agentKey: null, guardianWallet: null } as const;

/** `address` with the letter case of its first letter turned: a mixed-case spelling whose
 *  checksum is wrong. */
function wrongChecksum(address: Address): string {
  const at = address.slice(2).search(/[a-fA-F]/) + 2;
  const c = address[at] as string;
  const turned = c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase();
  const spelled = `${address.slice(0, at)}${turned}${address.slice(at + 1)}`;
  expect(/[a-f]/.test(spelled.slice(2)) && /[A-F]/.test(spelled.slice(2))).toBe(true);
  expect(getAddress(spelled)).not.toBe(spelled);
  return spelled;
}

/** The object that holds the last key of `path` in `w`, and that key. */
function holderOf(w: Json, path: string): [Json, string] {
  const keys = path.split(".");
  const last = keys.pop() as string;
  return [keys.reduce((o, k) => o[k], w), last];
}

/** The change that writes `value` at `path` of a received act, or, for a function, what it
 *  makes of the value there. */
function put(path: string, value: unknown): (w: Json) => void {
  return (w) => {
    const [holder, key] = holderOf(w, path);
    holder[key] = typeof value === "function" ? value(holder[key]) : value;
  };
}

/** The change that removes the key at `path` of a received act. */
function drop(path: string): (w: Json) => void {
  return (w) => {
    const [holder, key] = holderOf(w, path);
    Reflect.deleteProperty(holder, key);
  };
}

const word = (s: string) => keccak256(toHex(s));
const DOMAIN_TYPE =
  "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)";

/** The EIP-712 digest of `t`, worked out by hand from the two type strings written out above:
 *  what a counterparty recomputes without this code. */
function byHand(t: AgentActTypedData): Hex {
  const domain = keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
      ],
      [
        word(DOMAIN_TYPE),
        word(t.domain.name),
        word(t.domain.version),
        BigInt(t.domain.chainId),
        t.domain.verifyingContract,
      ],
    ),
  );
  const m = t.message;
  const struct = keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "address" },
        { type: "bytes32" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [
        word(TYPE),
        word(m.statement),
        word(m.legalName),
        word(m.filingNumber),
        BigInt(m.agentId),
        m.legalBody,
        word(m.record),
        m.grantDigest,
        word(m.kind),
        word(m.amountUsd),
        m.counterpartyLegalBody,
        m.contentHash,
        m.guardianWallet,
        BigInt(m.issuedAt),
        BigInt(m.signBefore),
      ],
    ),
  );
  return keccak256(concat(["0x1901", domain, struct]));
}

describe("the words", () => {
  test("the words of the form, character for character, in plain ASCII, under the words rule", () => {
    expect(AGENT_ACT_STATEMENT_2026_12_DRAFT_1).toBe(WORDS);
    expect(AGENT_ACT_STATEMENT_2026_12_DRAFT_1).toHaveLength(661);
    expectPlainWords(AGENT_ACT_STATEMENT_2026_12_DRAFT_1);
  });

  test("alone in the accepted list, and the words served, as a draft", () => {
    expect(AGENT_ACT_STATEMENTS_ACCEPTED).toEqual([WORDS]);
    expect(Object.isFrozen(AGENT_ACT_STATEMENTS_ACCEPTED)).toBe(true);
    expect(AGENT_ACT_WORDS).toStrictEqual({
      statement: WORDS,
      version: "2026-12-draft-1",
      status: "draft",
    });
    expect(Object.isFrozen(AGENT_ACT_WORDS)).toBe(true);
    // The words served are always accepted.
    expect(AGENT_ACT_STATEMENTS_ACCEPTED).toContain(AGENT_ACT_WORDS.statement);
  });
});

describe("the constants", () => {
  test("the form's name, its domain, its primary type, the words for no amount, the time rules", () => {
    expect(AGENT_ACT_FORM).toBe("novi.agent-act/1");
    expect(AGENT_ACT_DOMAIN_NAME).toBe("Novi Corpus Agent Act");
    expect(AGENT_ACT_DOMAIN_VERSION).toBe("1");
    expect(AGENT_ACT_PRIMARY_TYPE).toBe("AgentAct");
    expect(AGENT_ACT_AMOUNT_NOT_STATED).toBe("not stated");
    expect(AGENT_ACT_MAX_WINDOW_SECONDS).toBe(259_200);
    expect(AGENT_ACT_MAX_WINDOW_SECONDS).toBe(72 * 60 * 60);
    expect(AGENT_ACT_MAX_AHEAD_SECONDS).toBe(60);
    // The same room for a clock that runs a little fast as a change of a grant has.
    expect(AGENT_ACT_MAX_AHEAD_SECONDS).toBe(GRANT_CHANGE_MAX_AHEAD_SECONDS);
    // A domain of its own: no signature given for another message counts for an act.
    for (const other of [GRANT_CHANGE_DOMAIN_NAME, ADOPTION_DOMAIN_NAME, STATEMENT_DOMAIN_NAME])
      expect(AGENT_ACT_DOMAIN_NAME).not.toBe(other);
  });

  test("the type string, character for character, built from the fourteen fields", () => {
    expect(AGENT_ACT_TYPE_STRING).toBe(TYPE);
    expect(`AgentAct(${AGENT_ACT_FIELDS.map((f) => `${f.type} ${f.name}`).join(",")})`).toBe(TYPE);
  });

  test("the fourteen fields: their names and types, in order", () => {
    // The order is the type string's: a field moved changes the digest a wallet signs.
    expect(AGENT_ACT_FIELDS).toEqual(FOURTEEN);
    expect(AGENT_ACT_FIELDS).toHaveLength(14);
  });

  test("the fourteen fields are frozen: no caller renames a field of the form in place", () => {
    expect(Object.isFrozen(AGENT_ACT_FIELDS)).toBe(true);
    for (const field of AGENT_ACT_FIELDS) expect(Object.isFrozen(field)).toBe(true);
    // A document built here carries the form's own list: changing it in place throws.
    const fields = buildAgentAct(EXAMPLE).types.AgentAct as { name: string; type: string }[];
    expect(() => {
      (fields[8] as { name: string }).name = "amount";
    }).toThrow(TypeError);
    expect(() => fields.push({ name: "amount", type: "string" })).toThrow(TypeError);
    expect(AGENT_ACT_FIELDS).toEqual(FOURTEEN);
  });

  test("the eleven kinds, in order: the grant's seven kinds of act, then its four heavy acts", () => {
    expect(AGENT_ACT_KINDS).toEqual(ELEVEN);
    expect(AGENT_ACT_KINDS).toEqual([...GRANT_ACT_KINDS, ...GRANT_HEAVY_ACTS]);
  });
});

describe("the amount", () => {
  test("the pattern, as the form publishes it", () => {
    expect(AGENT_ACT_AMOUNT_PATTERN.source).toBe("^(0|[1-9][0-9]{0,12})\\.[0-9]{2}$");
    expect(AGENT_ACT_AMOUNT_PATTERN.flags).toBe("");
    // The words for no amount are the form's other spelling, not the pattern's.
    expect(AGENT_ACT_AMOUNT_PATTERN.test("not stated")).toBe(false);
  });

  test.each(["0.00", "150.00", "1250000.00", "9999999999999.99", "not stated"])(
    "%j is an amount in the form",
    (amount) => {
      expect(isAgentActAmount(amount)).toBe(true);
    },
  );

  test.each([
    "150",
    "150.0",
    "150.000",
    "01.00",
    "-1.00",
    "1,000.00",
    "1e3",
    "",
    "Not stated",
    "not stated ",
    "10000000000000.00",
    150,
    null,
  ])("%j is not", (amount) => {
    expect(isAgentActAmount(amount)).toBe(false);
  });
});

describe("the domain and the digest", () => {
  test("the domain: the form's name and version, the chain and the factory, in that order", () => {
    const domain = agentActDomain(EXAMPLE_CHAIN_ID, FACTORY);
    expect(domain).toStrictEqual({
      name: "Novi Corpus Agent Act",
      version: "1",
      chainId: EXAMPLE_CHAIN_ID,
      verifyingContract: FACTORY,
    });
    expect(Object.keys(domain)).toEqual(["name", "version", "chainId", "verifyingContract"]);
  });

  test("a document built for another chain or another factory has another digest", () => {
    const here = agentActDigest(buildAgentAct(EXAMPLE));
    expect(agentActDigest(buildAgentAct({ ...EXAMPLE, chainId: CHAIN_ID }))).not.toBe(here);
    expect(agentActDigest(buildAgentAct({ ...EXAMPLE, factory: OTHER_FACTORY }))).not.toBe(here);
  });

  test("the digest is viem's hashTypedData of the typed data as it stands: what a wallet signs is what the code hashes", async () => {
    for (const values of [EXAMPLE, WITH_GUARDIAN]) {
      const typedData = buildAgentAct(values);
      const digest = agentActDigest(typedData);
      expect(digest).toBe(hashTypedData(asReceived(typedData)));
      for (const key of [AGENT_KEY, GUARDIAN_SIGNER])
        expect(
          await recoverAddress({ hash: digest, signature: await signed(key, typedData) }),
        ).toBe(key.address);
    }
  });

  test("the digest is the one worked out by hand from the two type strings, on any chain and factory", () => {
    for (const values of [
      EXAMPLE,
      WITH_GUARDIAN,
      { ...EXAMPLE, chainId: CHAIN_ID, factory: OTHER_FACTORY },
    ]) {
      const typedData = buildAgentAct(values);
      expect(agentActDigest(typedData)).toBe(byHand(typedData));
    }
  });
});

describe("the document, built from plain values", () => {
  test("the served words and the values given, in the type string's order, JSON-safe", () => {
    const typedData = buildAgentAct(EXAMPLE);
    expect(Object.keys(typedData)).toEqual(["domain", "types", "primaryType", "message"]);
    expect(typedData.domain).toStrictEqual(agentActDomain(EXAMPLE_CHAIN_ID, FACTORY));
    expect(typedData.types).toStrictEqual({
      EIP712Domain: EIP712_DOMAIN_FIELDS,
      AgentAct: AGENT_ACT_FIELDS,
    });
    expect(Object.keys(typedData.types)).toEqual(["EIP712Domain", "AgentAct"]);
    expect(typedData.types.EIP712Domain).toEqual(DOMAIN_FIELDS);
    expect(typedData.primaryType).toBe("AgentAct");
    expect(typedData.message).toStrictEqual({
      statement: WORDS,
      legalName: LEGAL_NAME,
      filingNumber: FILING_NUMBER,
      agentId: "42",
      legalBody: BODY,
      record: "https://api.example.test/legal-bodies/by-agent/42",
      grantDigest: GRANT_A.digest,
      kind: "buy",
      amountUsd: "150.00",
      counterpartyLegalBody: zeroAddress,
      contentHash: keccak256(stringToBytes("order 1")),
      guardianWallet: zeroAddress,
      issuedAt: String(CLOCK_S),
      signBefore: String(CLOCK_S + 3_600),
    });
    expect(Object.keys(typedData.message)).toEqual(FOURTEEN.map((f) => f.name));
    expect(asReceived(typedData)).toStrictEqual(typedData);
  });

  test("addresses are written checksummed and hashes in lower case, whatever spelling is given", () => {
    const upper = (h: Hex) => `0x${h.slice(2).toUpperCase()}` as Hex;
    const typedData = buildAgentAct({
      ...WITH_GUARDIAN,
      factory: FACTORY.toLowerCase() as Address,
      legalBody: BODY.toLowerCase() as Address,
      guardianWallet: GUARDIAN_WALLET.toLowerCase() as Address,
      grantDigest: upper(GRANT_A.digest),
      contentHash: upper(EXAMPLE.contentHash),
    });
    expect(typedData.domain.verifyingContract).toBe(getAddress(FACTORY));
    expect(typedData.message.legalBody).toBe(getAddress(BODY));
    expect(typedData.message.guardianWallet).toBe(getAddress(GUARDIAN_WALLET));
    expect(typedData.message.grantDigest).toBe(GRANT_A.digest.toLowerCase());
    expect(typedData.message.contentHash).toBe(EXAMPLE.contentHash.toLowerCase());
    expect(agentActDigest(typedData)).toBe(agentActDigest(buildAgentAct(WITH_GUARDIAN)));
  });

  test.each<[string, Partial<AgentActValues>]>([
    ["a chain id of zero", { chainId: 0 }],
    ["a chain id that is not a whole number", { chainId: 1.5 }],
    ["an agent id below zero", { agentId: -1n }],
    ["an agent id above 2^256 - 1", { agentId: 2n ** 256n }],
    ["an issue time of sixteen digits", { issuedAt: 10n ** 15n }],
    ["a time before zero", { signBefore: -1n }],
    ["a digest of 31 bytes", { grantDigest: `0x${"ab".repeat(31)}` }],
    ["an address that is not one", { legalBody: "0x1234" as Address }],
  ])("the builder refuses %s: a value the wire form cannot spell", (_label, over) => {
    expect(() => buildAgentAct({ ...EXAMPLE, ...over })).toThrow();
  });

  test("every document built reads back", async () => {
    for (const wire of [await alone(), await both()])
      expect(readAgentAct(asReceived(wire))).toStrictEqual(wire);
  });
});

describe("the worked example", () => {
  /** keccak256 of the type string. */
  const TYPE_HASH = "0x9db91977e92c16c149abec3efa328e9a7e4ab06ad369659760c129140693c934";
  /** The EIP-712 digest of the worked example. */
  const DIGEST = "0x9ba36addb37a2b5213d220f035a96aa530ba00a12d655f96c5fbb898afe7d66a";

  test("the type hash", () => {
    expect(keccak256(stringToBytes(AGENT_ACT_TYPE_STRING))).toBe(TYPE_HASH);
    expect(word(TYPE)).toBe(TYPE_HASH);
  });

  test("the digest: by the code, by viem as a wallet receives the document, and by hand", () => {
    const typedData = buildAgentAct(EXAMPLE);
    expect(agentActDigest(typedData)).toBe(DIGEST);
    expect(hashTypedData(asReceived(typedData))).toBe(DIGEST);
    expect(byHand(typedData)).toBe(DIGEST);
    // As the reader reads it back from the wire.
    const read = readAgentAct(asReceived(agentActWire(typedData, NO_SIGNATURES)));
    expect(read && agentActDigest(read.typedData)).toBe(DIGEST);
  });
});

describe("the wire form and its strict reader", () => {
  test("the wire form: the typed data a wallet signs, and the two signatures", async () => {
    const wire = await both();
    expect(Object.keys(wire)).toEqual(["typedData", "signatures"]);
    expect(Object.keys(wire.signatures)).toEqual(["agentKey", "guardianWallet"]);
    expect(wire.typedData).toStrictEqual(buildAgentAct(WITH_GUARDIAN));
  });

  test("the example reads back equal: alone, with both signatures, and not signed yet", async () => {
    for (const wire of [
      await alone(),
      await both(),
      agentActWire(buildAgentAct(EXAMPLE), NO_SIGNATURES),
    ])
      expect(readAgentAct(asReceived(wire))).toStrictEqual(wire);
  });

  test("a document that waits for the Guardian is read: a null Guardian signature beside a named Guardian Wallet", async () => {
    const wire = asReceived(await both());
    wire.signatures.guardianWallet = null;
    const read = readAgentAct(wire);
    expect(read?.signatures).toStrictEqual({
      agentKey: wire.signatures.agentKey,
      guardianWallet: null,
    });
    expect(read?.typedData.message.guardianWallet).toBe(GUARDIAN_WALLET);
  });

  test("a document with no Agent Key signature is read", async () => {
    const wire = asReceived(await alone());
    wire.signatures.agentKey = null;
    expect(readAgentAct(wire)?.signatures).toStrictEqual(NO_SIGNATURES);
  });

  test("other spellings of one address or one hash are read, and read back in one spelling", async () => {
    const wire = asReceived(await both());
    const m = wire.typedData.message;
    m.legalBody = m.legalBody.toLowerCase();
    m.guardianWallet = `0x${m.guardianWallet.slice(2).toUpperCase()}`;
    m.grantDigest = `0x${m.grantDigest.slice(2).toUpperCase()}`;
    wire.typedData.domain.verifyingContract = wire.typedData.domain.verifyingContract.toLowerCase();
    wire.signatures.agentKey = `0x${wire.signatures.agentKey.slice(2).toUpperCase()}`;
    expect(readAgentAct(wire)).toStrictEqual(await both());
  });

  test("an Agent Key signature of 1 byte and one of 8192 bytes are read", async () => {
    for (const bytes of [1, 8192]) {
      const wire = asReceived(await alone());
      wire.signatures.agentKey = `0x${"5a".repeat(bytes)}`;
      expect(readAgentAct(wire)?.signatures.agentKey).toBe(wire.signatures.agentKey);
    }
  });

  test("the reader reads the spelling only: the form's own values are the check's", async () => {
    // The domain's name and version, the primary type, the words, the kind, the amount, a zero
    // content hash and a time not in the form are each refused by the check, in its own order.
    const changes: ((w: Json) => void)[] = [
      (w) => {
        w.typedData.domain.name = "Another Form";
      },
      (w) => {
        w.typedData.domain.version = "2";
      },
      (w) => {
        w.typedData.primaryType = "AnotherAct";
      },
      (w) => {
        w.typedData.message.statement = "Other words.";
      },
      (w) => {
        w.typedData.message.kind = "lend";
      },
      (w) => {
        w.typedData.message.amountUsd = "150";
      },
      (w) => {
        w.typedData.message.contentHash = `0x${"00".repeat(32)}`;
      },
      (w) => {
        w.typedData.message.signBefore = w.typedData.message.issuedAt;
      },
    ];
    for (const change of changes) {
      const wire = asReceived(await alone());
      change(wire);
      expect(readAgentAct(wire)).toStrictEqual(wire);
    }
  });

  const refusals: [string, "alone" | "both", (w: Json) => void][] = [
    ["a fifteenth key in message", "alone", put("typedData.message.nonce", "1")],
    ["a missing key in message", "alone", drop("typedData.message.record")],
    ["agentId 042", "alone", put("typedData.message.agentId", "042")],
    ["issuedAt as a number", "alone", put("typedData.message.issuedAt", CLOCK_S)],
    [
      "an address with a wrong checksum",
      "both",
      put("typedData.message.guardianWallet", (a: Address) => wrongChecksum(getAddress(a))),
    ],
    ["a 31-byte hash", "alone", put("typedData.message.contentHash", (h: Hex) => h.slice(0, 64))],
    [
      "types with a field renamed",
      "alone",
      put("typedData.types.AgentAct.8", { name: "amount", type: "string" }),
    ],
    [
      "a Guardian signature of 64 bytes",
      "both",
      put("signatures.guardianWallet", (s: Hex) => s.slice(0, 130)),
    ],
    [
      "a Guardian signature beside the zero address",
      "alone",
      (w) => {
        w.signatures.guardianWallet = w.signatures.agentKey;
      },
    ],
    // The other spellings section 3.2 of the plan holds.
    ["a third key beside typedData and signatures", "alone", put("note", "")],
    ["no signatures", "alone", drop("signatures")],
    ["a fifth key in typedData", "alone", put("typedData.extra", {})],
    ["a fifth key in the domain", "alone", put("typedData.domain.salt", `0x${"00".repeat(32)}`)],
    ["the chain id as a string", "alone", put("typedData.domain.chainId", "5042002")],
    ["a chain id of zero", "alone", put("typedData.domain.chainId", 0)],
    ["types without EIP712Domain", "alone", drop("typedData.types.EIP712Domain")],
    [
      "types with two fields swapped",
      "alone",
      put("typedData.types.AgentAct", (f: Json[]) => [...f.slice(0, 12), f[13], f[12]]),
    ],
    ["a third type", "alone", put("typedData.types.Other", [])],
    ["a primary type that is not a string", "alone", put("typedData.primaryType", null)],
    ["agentId of 79 digits", "alone", put("typedData.message.agentId", "1".repeat(79))],
    ["agentId above 2^256 - 1", "alone", put("typedData.message.agentId", String(2n ** 256n))],
    ["agentId as a number", "alone", put("typedData.message.agentId", 42)],
    ["issuedAt of 16 digits", "alone", put("typedData.message.issuedAt", "1".repeat(16))],
    ["signBefore with a sign", "alone", put("typedData.message.signBefore", "+1791399600")],
    ["a legal name that is not a string", "alone", put("typedData.message.legalName", 1)],
    [
      "an address of 39 digits",
      "alone",
      put("typedData.message.legalBody", (a: string) => a.slice(0, 41)),
    ],
    ["a hash with no 0x", "alone", put("typedData.message.grantDigest", (h: string) => h.slice(2))],
    ["an Agent Key signature of no bytes", "alone", put("signatures.agentKey", "0x")],
    [
      "an Agent Key signature of 8193 bytes",
      "alone",
      put("signatures.agentKey", `0x${"5a".repeat(8193)}`),
    ],
    [
      "an Agent Key signature of an odd number of hex digits",
      "alone",
      put("signatures.agentKey", (s: string) => `${s}a`),
    ],
    [
      "a Guardian signature of 66 bytes",
      "both",
      put("signatures.guardianWallet", (s: string) => `${s}00`),
    ],
    ["a third key in signatures", "alone", put("signatures.other", null)],
  ];

  test.each(refusals)("refused: %s", async (_label, base, change) => {
    const wire = asReceived(base === "alone" ? await alone() : await both());
    change(wire);
    expect(readAgentAct(wire)).toBeNull();
  });

  test.each([null, [], "an act", 42, true])("refused: %j, which is no object", (value) => {
    expect(readAgentAct(value)).toBeNull();
  });
});

describe("the form's document", () => {
  test("key for key, in order", () => {
    expect(AGENT_ACT_FORM_DOCUMENT).toStrictEqual(FORM_DOCUMENT);
    expect(JSON.stringify(AGENT_ACT_FORM_DOCUMENT)).toBe(JSON.stringify(FORM_DOCUMENT));
  });

  test("one frozen value, at every depth", () => {
    const walk = (v: unknown): void => {
      if (typeof v !== "object" || v === null) return;
      expect(Object.isFrozen(v)).toBe(true);
      for (const inner of Object.values(v)) walk(inner);
    };
    walk(AGENT_ACT_FORM_DOCUMENT);
    // Its lists are its own copies, so freezing it froze nothing it was built from.
    const { EIP712Domain, AgentAct } = AGENT_ACT_FORM_DOCUMENT.types;
    expect(EIP712Domain).not.toBe(EIP712_DOMAIN_FIELDS);
    for (const [i, field] of EIP712Domain.entries())
      expect(field).not.toBe(EIP712_DOMAIN_FIELDS[i]);
    expect(AgentAct).not.toBe(AGENT_ACT_FIELDS);
    for (const [i, field] of AgentAct.entries()) expect(field).not.toBe(AGENT_ACT_FIELDS[i]);
    expect(AGENT_ACT_FORM_DOCUMENT.kinds).not.toBe(AGENT_ACT_KINDS);
  });

  test("every sentence in plain ASCII, under the words rule", () => {
    const sentences = stringsOf(AGENT_ACT_FORM_DOCUMENT);
    expect(sentences.length).toBeGreaterThan(0);
    for (const s of sentences) expectPlainWords(s);
  });

  test("it publishes what the code signs and reads with", () => {
    const doc = AGENT_ACT_FORM_DOCUMENT;
    expect(doc.form).toBe(AGENT_ACT_FORM);
    expect(doc.words).toStrictEqual({
      version: AGENT_ACT_WORDS.version,
      status: AGENT_ACT_WORDS.status,
    });
    expect(doc.domain).toStrictEqual({
      name: AGENT_ACT_DOMAIN_NAME,
      version: AGENT_ACT_DOMAIN_VERSION,
    });
    expect(doc.primaryType).toBe(AGENT_ACT_PRIMARY_TYPE);
    expect(doc.types).toStrictEqual(buildAgentAct(EXAMPLE).types);
    expect(doc.typeString).toBe(AGENT_ACT_TYPE_STRING);
    expect(doc.statement).toBe(AGENT_ACT_WORDS.statement);
    expect(doc.fields.map(({ name, type }) => ({ name, type }))).toEqual(AGENT_ACT_FIELDS);
    expect(doc.kinds).toEqual(AGENT_ACT_KINDS);
    expect(doc.amount).toStrictEqual({
      pattern: AGENT_ACT_AMOUNT_PATTERN.source,
      notStated: AGENT_ACT_AMOUNT_NOT_STATED,
    });
    expect(doc.maxSignWindowSeconds).toBe(AGENT_ACT_MAX_WINDOW_SECONDS);
  });
});
