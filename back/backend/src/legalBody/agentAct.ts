import {
  type Address,
  type HashTypedDataParameters,
  type Hex,
  getAddress,
  hashTypedData,
  zeroAddress,
} from "viem";
import { ECDSA_SIGNATURE, isIntegerWithin } from "../persistence/legalBodyInput";
import { GRANT_ACT_KINDS, GRANT_HEAVY_ACTS } from "./grant";
import { EIP712_DOMAIN_FIELDS } from "./statement";
import { AGENT_ACT_WORDS } from "./texts/agentActStatement";
import type { LegalTextStatus } from "./texts/index";

/**
 * THE FORM OF AN AGENT'S SIGNED ACT, `novi.agent-act/1` (sections 5.4 and 5.6 of the Charter): the
 * one EIP-712 document an agent signs to act for its Company under a grant. Here: the form's
 * constants, its domain and type, the document built from plain values, its digest, the wire form
 * an act travels in and the strict reader of that wire form, and the form's document the record
 * publishes at the form's address.
 *
 * One type, `AgentAct`, for both ways of signing. The Agent Key always signs the document. It names
 * either no Guardian Wallet (the zero address: the agent signs alone) or the Guardian Wallet of the
 * legal body, which then signs the very same digest beside the agent: there is no second type and
 * no field that differs by signer. The domain names the chain and the factory that the signed
 * statement of the legal body names, as the adoption's and the grant change's domains do, so an
 * act signed for one deployment is worth nothing on another. No contract reads these signatures.
 *
 * Every value the document states that is not the agent's own choice is in the public answer of
 * the agent's lookup: the signed statement's legal name, filing number, agent number, legal body,
 * chain and factory, and the Charter block's record address, grant digest and Guardian Wallet.
 * Nothing internal to this server is signed. There is no nonce: a document is tied to what it is
 * about by its content hash, and it stops being checkable at its own time, at most 72 hours after
 * its issue.
 *
 * This module holds the form's shape and spelling. Whether a document keeps the form's rules (its
 * domain's name and version, its primary type, its words, its kind, its amount, its content, its
 * time) and whose signatures count are the check's, which reads them in its own order: the builder
 * builds what it is given, and the reader reads any value the wire form can spell. The server
 * stores no act. This module reads none of the doors and nothing of the server, so the check, and
 * later a route, a tool or a page, can import it.
 */

/** The form's name: what the record's Charter block and the form's address call it. */
export const AGENT_ACT_FORM = "novi.agent-act/1";
export const AGENT_ACT_DOMAIN_NAME = "Novi Corpus Agent Act";
export const AGENT_ACT_DOMAIN_VERSION = "1";
export const AGENT_ACT_PRIMARY_TYPE = "AgentAct";

/** The fields of the `AgentAct` type string, in its order. Fields 2 to 5 carry the signed
 *  statement's own key names, so a builder copies key to key. Frozen, the list and each field: a
 *  document built or read here carries this very list, so no caller can rename a field of the form
 *  in place. */
export const AGENT_ACT_FIELDS = frozenDeep([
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
] as const);
export type AgentActField = (typeof AGENT_ACT_FIELDS)[number]["name"];

/** The EIP-712 type string of `AgentAct`, built from its fields. */
export const AGENT_ACT_TYPE_STRING: string = `${AGENT_ACT_PRIMARY_TYPE}(${AGENT_ACT_FIELDS.map(
  (f) => `${f.type} ${f.name}`,
).join(",")})`;

/** The eleven kinds of act, by the names the grant's canonical form uses: the seven kinds of the
 *  Charter's section 5.2, then the four acts of its section 5.6, in that order. A checker reads
 *  the grant's setting for a kind under the same name. */
export const AGENT_ACT_KINDS = [...GRANT_ACT_KINDS, ...GRANT_HEAVY_ACTS] as const;
export type AgentActKind = (typeof AGENT_ACT_KINDS)[number];

/** The words an amount is written in when the whole value of the act is not stated in US dollars:
 *  it cannot be stated, or it is in another asset or currency. The act is then above every
 *  amount (section 5.2 of the Charter). */
export const AGENT_ACT_AMOUNT_NOT_STATED = "not stated";
/** An amount in US dollars with exactly two decimals, at most thirteen digits before the point,
 *  no leading zero: `0.00`, `150.00`, `1250000.00`. One USDC counts as one US dollar. */
export const AGENT_ACT_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,12})\.[0-9]{2}$/;
/** The longest a document may give its signers: the time before which it is signed is at most
 *  this many seconds (72 hours) after its issue. The form's rule, not the Charter's. */
export const AGENT_ACT_MAX_WINDOW_SECONDS = 259_200;
/** How far ahead of a checker's clock a document's issue time may be: room for an agent's clock
 *  that runs a little fast, the same as a change of a grant has. */
export const AGENT_ACT_MAX_AHEAD_SECONDS = 60;

/** Whether `value` is an amount in the form: the pattern, or the exact words `not stated`. */
export function isAgentActAmount(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (value === AGENT_ACT_AMOUNT_NOT_STATED || AGENT_ACT_AMOUNT_PATTERN.test(value))
  );
}

/** A field of a type, as EIP-712 typed data declares it. */
type TypedField = { name: string; type: string };

export interface AgentActDomain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

/** The fourteen values of a document as the wire form spells them, in the type string's order:
 *  each uint256 a canonical decimal string, each address checksummed, each hash in lower case. */
export interface AgentActMessage {
  statement: string;
  legalName: string;
  filingNumber: string;
  agentId: string;
  legalBody: Address;
  record: string;
  grantDigest: Hex;
  kind: string;
  amountUsd: string;
  counterpartyLegalBody: Address;
  contentHash: Hex;
  guardianWallet: Address;
  issuedAt: string;
  signBefore: string;
}

/**
 * The document: exactly what a wallet's `eth_signTypedData_v4` takes, so both signers sign the
 * object as it arrives. JSON-safe. `EIP712Domain` is declared, as the adoption's and the grant
 * change's wire forms declare it. Its primary type is the form's when built here; a document read
 * from the wire carries the one it was sent with, for the check to compare.
 */
export interface AgentActTypedData {
  domain: AgentActDomain;
  types: { EIP712Domain: readonly TypedField[]; AgentAct: readonly TypedField[] };
  primaryType: string;
  message: AgentActMessage;
}

/** The two signatures beside a document: the Agent Key's, and the Guardian Wallet's. Null for a
 *  signature not given yet. */
export interface AgentActSignatures {
  agentKey: Hex | null;
  guardianWallet: Hex | null;
}

/** How a signed act travels: the document and the signatures beside it. */
export interface AgentActWire {
  typedData: AgentActTypedData;
  signatures: AgentActSignatures;
}

/** What a document states, as plain values: where each is read in the public record is the
 *  table of the form (`AGENT_ACT_FORM_DOCUMENT.fields`). */
export interface AgentActValues {
  /** The chain id the signed statement of the legal body names. */
  chainId: number;
  /** The factory it names. */
  factory: Address;
  legalName: string;
  filingNumber: string;
  agentId: bigint;
  legalBody: Address;
  /** The address of this agent's lookup, as the record's Charter block gives it. */
  record: string;
  /** The digest of the grant as it stands. */
  grantDigest: Hex;
  kind: AgentActKind;
  /** US dollars with two decimals, or `not stated`. */
  amountUsd: string;
  /** The zero address when the document names no counterparty's legal body. */
  counterpartyLegalBody: Address;
  /** keccak256 of the bytes of what the act is about. */
  contentHash: Hex;
  /** The zero address for an act the agent signs alone; else the legal body's Guardian Wallet. */
  guardianWallet: Address;
  /** Unix seconds. */
  issuedAt: bigint;
  /** Unix seconds: the time before which the document is signed. */
  signBefore: bigint;
}

export function agentActDomain(chainId: number, factory: Address): AgentActDomain {
  return {
    name: AGENT_ACT_DOMAIN_NAME,
    version: AGENT_ACT_DOMAIN_VERSION,
    chainId,
    verifyingContract: factory,
  };
}

/**
 * The document stating `v`, in the words served (`AGENT_ACT_WORDS`): addresses checksummed, hashes
 * in lower case, each uint256 a decimal string. It builds what it is given, so a test can build a
 * document that breaks a rule of the form for the check to refuse. Throws only for a value the
 * wire form cannot spell (an address that is not one, a hash that is not 32 bytes, a chain id that
 * is not a positive whole number, an agent id or a time out of range): a document built here
 * always reads back (`readAgentAct`).
 */
export function buildAgentAct(v: AgentActValues): AgentActTypedData {
  const typedData: AgentActTypedData = {
    domain: agentActDomain(v.chainId, getAddress(v.factory)),
    types: { EIP712Domain: EIP712_DOMAIN_FIELDS, AgentAct: AGENT_ACT_FIELDS },
    primaryType: AGENT_ACT_PRIMARY_TYPE,
    message: {
      statement: AGENT_ACT_WORDS.statement,
      legalName: v.legalName,
      filingNumber: v.filingNumber,
      agentId: v.agentId.toString(),
      legalBody: getAddress(v.legalBody),
      record: v.record,
      grantDigest: v.grantDigest.toLowerCase() as Hex,
      kind: v.kind,
      amountUsd: v.amountUsd,
      counterpartyLegalBody: getAddress(v.counterpartyLegalBody),
      contentHash: v.contentHash.toLowerCase() as Hex,
      guardianWallet: getAddress(v.guardianWallet),
      issuedAt: v.issuedAt.toString(),
      signBefore: v.signBefore.toString(),
    },
  };
  if (readAgentAct(agentActWire(typedData, { agentKey: null, guardianWallet: null })) === null)
    throw new Error(
      "buildAgentAct: a value cannot be spelled in the wire form (a chain id, an agent id, a time or a hash out of range)",
    );
  return typedData;
}

/** The EIP-712 digest of the document as it stands: what each signer signs. viem's own
 *  `hashTypedData` over the object a wallet receives, so what a wallet signs is what this hashes.
 *  Throws for a document whose primary type is not one of its types. */
export function agentActDigest(typedData: AgentActTypedData): Hex {
  // Typed as viem types a document it does not know in advance: names and values as strings, as
  // the wire form spells them. Hashed as it stands, its declared `EIP712Domain` included.
  const parameters: HashTypedDataParameters<Record<string, unknown>, string> = {
    domain: typedData.domain,
    types: typedData.types,
    primaryType: typedData.primaryType,
    message: { ...typedData.message },
  };
  return hashTypedData(parameters);
}

/** The wire form of a document and its signatures, each signature in lower case. */
export function agentActWire(
  typedData: AgentActTypedData,
  signatures: AgentActSignatures,
): AgentActWire {
  return {
    typedData,
    signatures: {
      agentKey: lowerOrNull(signatures.agentKey),
      guardianWallet: lowerOrNull(signatures.guardianWallet),
    },
  };
}

/** The most bytes an Agent Key's signature may have: room for a contract account's own form. */
const AGENT_KEY_SIGNATURE_MAX_BYTES = 8192;
/** 40 hex digits, in any letter case. */
const ADDRESS_SPELLING = /^0x[0-9a-fA-F]{40}$/;
/** 32 bytes of hex, in any letter case. */
const HASH_SPELLING = /^0x[0-9a-fA-F]{64}$/;
/** Hex digits, any number, in any letter case. */
const HEX_SPELLING = /^0x[0-9a-fA-F]*$/;
/** A uint256 in canonical decimal: digits only, no leading zero but "0" itself, 78 at most. */
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
/** A time in canonical decimal: 15 digits at most. */
const CANONICAL_TIME = /^(?:0|[1-9][0-9]{0,14})$/;
const UINT256_MAX = 2n ** 256n - 1n;

const WIRE_KEYS = ["typedData", "signatures"] as const;
const TYPED_DATA_KEYS = ["domain", "types", "primaryType", "message"] as const;
const DOMAIN_KEYS = EIP712_DOMAIN_FIELDS.map((f) => f.name);
const TYPES_KEYS = ["EIP712Domain", AGENT_ACT_PRIMARY_TYPE] as const;
const FIELD_KEYS = ["name", "type"] as const;
const MESSAGE_KEYS = AGENT_ACT_FIELDS.map((f) => f.name);
const SIGNATURES_KEYS = ["agentKey", "guardianWallet"] as const;

/**
 * A signed act as received, read STRICTLY, in the spellings of the wire form, or null. Never
 * throws. Exactly the keys `typedData` and `signatures`; `typedData` exactly its four, `domain`
 * exactly its four (a name and a version that are strings, a chain id that is a positive whole
 * JSON number, a contract that is an address); `types` exactly the form's two lists; a primary
 * type that is a string; `message` exactly the fourteen keys, the strings strings, `agentId` a
 * canonical decimal below 2^256, `issuedAt` and `signBefore` canonical decimals of at most 15
 * digits, each address 40 hex digits (a mixed-case one must carry its EIP-55 checksum), each hash
 * 64 hex digits; `signatures` exactly its two keys, the Agent Key's hex of 1 to 8192 bytes or null,
 * the Guardian Wallet's 65 bytes of hex or null. A Guardian signature beside a document that names
 * the zero address is refused: the document names no Guardian Wallet. A null Guardian signature
 * beside a named Guardian Wallet is read: the document waits for the Guardian.
 *
 * Why so strict: viem's typed-data encoder reads "042", "0x2a" and " 42" all as 42, so one
 * signature would verify over many texts. Addresses and hashes are read back in one spelling
 * (checksummed, lower case), which the digest does not see: it encodes their bytes.
 *
 * What it does not judge: the domain's name and version, the primary type, the words, the kind,
 * the amount, a zero content hash and the time. Those are rules of the form the check reads, each
 * with its own answer.
 */
export function readAgentAct(value: unknown): AgentActWire | null {
  if (!hasExactly(value, WIRE_KEYS)) return null;
  const typedData = readTypedData(value.typedData);
  const signatures = readSignatures(value.signatures);
  if (typedData === null || signatures === null) return null;
  if (signatures.guardianWallet !== null && typedData.message.guardianWallet === zeroAddress)
    return null;
  return { typedData, signatures };
}

function readTypedData(v: unknown): AgentActTypedData | null {
  if (!hasExactly(v, TYPED_DATA_KEYS) || !isTheFormsTypes(v.types)) return null;
  const primaryType = v.primaryType;
  const domain = readDomain(v.domain);
  const message = readMessage(v.message);
  if (typeof primaryType !== "string" || domain === null || message === null) return null;
  return {
    domain,
    types: { EIP712Domain: EIP712_DOMAIN_FIELDS, AgentAct: AGENT_ACT_FIELDS },
    primaryType,
    message,
  };
}

function readDomain(v: unknown): AgentActDomain | null {
  if (!hasExactly(v, DOMAIN_KEYS)) return null;
  const chainId = v.chainId;
  if (!isIntegerWithin(chainId, 1, Number.MAX_SAFE_INTEGER)) return null;
  return allRead<AgentActDomain>({
    name: readString(v.name),
    version: readString(v.version),
    chainId,
    verifyingContract: readAddress(v.verifyingContract),
  });
}

function readMessage(v: unknown): AgentActMessage | null {
  if (!hasExactly(v, MESSAGE_KEYS)) return null;
  return allRead<AgentActMessage>({
    statement: readString(v.statement),
    legalName: readString(v.legalName),
    filingNumber: readString(v.filingNumber),
    agentId: readAgentId(v.agentId),
    legalBody: readAddress(v.legalBody),
    record: readString(v.record),
    grantDigest: readHash(v.grantDigest),
    kind: readString(v.kind),
    amountUsd: readString(v.amountUsd),
    counterpartyLegalBody: readAddress(v.counterpartyLegalBody),
    contentHash: readHash(v.contentHash),
    guardianWallet: readAddress(v.guardianWallet),
    issuedAt: readTime(v.issuedAt),
    signBefore: readTime(v.signBefore),
  });
}

function readSignatures(v: unknown): AgentActSignatures | null {
  if (!hasExactly(v, SIGNATURES_KEYS)) return null;
  const agentKey = v.agentKey;
  const guardianWallet = v.guardianWallet;
  if (agentKey !== null && !isAgentKeySignature(agentKey)) return null;
  if (
    guardianWallet !== null &&
    !(typeof guardianWallet === "string" && ECDSA_SIGNATURE.test(guardianWallet))
  )
    return null;
  return {
    agentKey: lowerOrNull(agentKey as Hex | null),
    guardianWallet: lowerOrNull(guardianWallet as Hex | null),
  };
}

/** `types` is exactly the form's: `EIP712Domain` and `AgentAct`, each field for field. */
function isTheFormsTypes(v: unknown): boolean {
  return (
    hasExactly(v, TYPES_KEYS) &&
    sameFields(v.EIP712Domain, EIP712_DOMAIN_FIELDS) &&
    sameFields(v[AGENT_ACT_PRIMARY_TYPE], AGENT_ACT_FIELDS)
  );
}

function sameFields(v: unknown, fields: readonly TypedField[]): boolean {
  if (!Array.isArray(v) || v.length !== fields.length) return false;
  return fields.every((f, i) => {
    const given: unknown = v[i];
    return hasExactly(given, FIELD_KEYS) && given.name === f.name && given.type === f.type;
  });
}

function readString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function readAgentId(v: unknown): string | null {
  return typeof v === "string" && CANONICAL_DECIMAL.test(v) && BigInt(v) <= UINT256_MAX ? v : null;
}

function readTime(v: unknown): string | null {
  return typeof v === "string" && CANONICAL_TIME.test(v) ? v : null;
}

/** An address read back checksummed: 40 hex digits, and a mixed-case spelling must be the
 *  checksummed one. A spelling in one letter case carries no checksum. */
function readAddress(v: unknown): Address | null {
  if (typeof v !== "string" || !ADDRESS_SPELLING.test(v)) return null;
  const checksummed = getAddress(v);
  const digits = v.slice(2);
  const mixedCase = /[a-f]/.test(digits) && /[A-F]/.test(digits);
  return mixedCase && checksummed !== v ? null : checksummed;
}

/** A hash read back in lower case. */
function readHash(v: unknown): Hex | null {
  return typeof v === "string" && HASH_SPELLING.test(v) ? (v.toLowerCase() as Hex) : null;
}

/** Hex of 1 to 8192 whole bytes. */
function isAgentKeySignature(v: unknown): boolean {
  if (typeof v !== "string" || !HEX_SPELLING.test(v) || v.length % 2 !== 0) return false;
  const bytes = (v.length - 2) / 2;
  return bytes >= 1 && bytes <= AGENT_KEY_SIGNATURE_MAX_BYTES;
}

function lowerOrNull(v: Hex | null): Hex | null {
  return v === null ? null : (v.toLowerCase() as Hex);
}

/** `v` is an object, not an array, whose own keys are exactly `keys`. */
function hasExactly(v: unknown, keys: readonly string[]): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  return Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}

/** `o` when every one of its values was read; else null. */
function allRead<T extends object>(o: { [K in keyof T]: T[K] | null }): T | null {
  return Object.values(o).includes(null) ? null : (o as T);
}

/** What each field states, as the form's document publishes it. */
const AGENT_ACT_FIELD_STATES: { readonly [F in AgentActField]: string } = {
  statement: "The words of this form, word for word.",
  legalName: "The Company's legal name, as the signed statement of the legal body states it.",
  filingNumber: "The Company's filing number, as the signed statement of the legal body states it.",
  agentId: "The Agent Identity's number, as the signed statement states it.",
  legalBody: "The Legal Body's address, as the signed statement states it.",
  record:
    "Where the record can be read: the address of this agent's lookup, as the record's Charter block gives it (actForm.record).",
  grantDigest:
    "The digest of the grant the act is made under, as the record's Charter block shows it for the grant as it stands.",
  kind: "The kind of act: one of the eleven kinds a grant names.",
  amountUsd:
    "The whole value of the act in US dollars, with two decimals, or the words: not stated.",
  counterpartyLegalBody:
    "The address of the counterparty's own legal body, or the zero address when the document names none.",
  contentHash:
    "keccak256 of the bytes of what the act is about, as the two parties hold it. Never zero.",
  guardianWallet:
    "The zero address for an act the agent signs alone. The Guardian Wallet of the legal body for an act made with the Guardian Wallet's signature beside the agent's.",
  issuedAt: "When the document was issued, in unix seconds.",
  signBefore:
    "The time before which the document is signed, in unix seconds: after issuedAt, and at most 259200 seconds (72 hours) after it.",
};

/** The six rules the form's document publishes. */
const AGENT_ACT_RULES: readonly string[] = [
  "The Agent Key signs the EIP-712 digest of the document, before the time the document states. Its signature is a plain signature of that key, or, where the Agent Key is an account that holds code, one that account accepts under ERC-1271 at the block read. A signature wrapped under ERC-6492 is not taken.",
  "Where the document names a Guardian Wallet, the Guardian Wallet signs the same digest, with a plain signature of its key, before the time the document states. A signature given after that time has no effect (section 5.6 of the Charter).",
  "A document that states a time that is not after its issue, or that is more than 72 hours after its issue, is not in this form.",
  "The amount is stated only for a value in US dollars or in USDC, one USDC counting as one US dollar. A value in anything else, or one that cannot be stated, is written: not stated. The act is then above every amount (section 5.2 of the Charter). This record names no price source.",
  "Where the grant covers only a party whose own legal body reads active in this record, the document names that legal body.",
  "Every limit of a grant is declared: nothing of Novi Corpus's stops the agent from exceeding it. This record keeps no list of the acts an agent signs.",
];

/** The form's document: what the form's address serves, its keys in this order. */
export interface AgentActFormDocument {
  readonly form: typeof AGENT_ACT_FORM;
  readonly words: { readonly version: string; readonly status: LegalTextStatus };
  readonly domain: { readonly name: string; readonly version: string };
  readonly domainNote: string;
  readonly primaryType: typeof AGENT_ACT_PRIMARY_TYPE;
  readonly types: {
    readonly EIP712Domain: readonly Readonly<TypedField>[];
    readonly AgentAct: readonly Readonly<TypedField>[];
  };
  readonly typeString: string;
  readonly statement: string;
  readonly fields: readonly {
    readonly name: string;
    readonly type: string;
    readonly states: string;
  }[];
  readonly kinds: readonly AgentActKind[];
  readonly amount: { readonly pattern: string; readonly notStated: string };
  readonly maxSignWindowSeconds: number;
  readonly priceSource: null;
  readonly rules: readonly string[];
}

/** `value`, frozen at every depth. */
function frozenDeep<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) frozenDeep(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * The form's document, one frozen value, built once from this module's constants and the words
 * served: what the form's address serves, and what a document is checked against. Its parts are
 * copies, so freezing it freezes nothing it was built from.
 */
export const AGENT_ACT_FORM_DOCUMENT: AgentActFormDocument = frozenDeep({
  form: AGENT_ACT_FORM,
  words: { version: AGENT_ACT_WORDS.version, status: AGENT_ACT_WORDS.status },
  domain: { name: AGENT_ACT_DOMAIN_NAME, version: AGENT_ACT_DOMAIN_VERSION },
  domainNote:
    "chainId and verifyingContract are the chain id and the factory that the signed statement of the legal body names.",
  primaryType: AGENT_ACT_PRIMARY_TYPE,
  types: {
    EIP712Domain: EIP712_DOMAIN_FIELDS.map((f) => ({ name: f.name, type: f.type })),
    AgentAct: AGENT_ACT_FIELDS.map((f) => ({ name: f.name, type: f.type })),
  },
  typeString: AGENT_ACT_TYPE_STRING,
  statement: AGENT_ACT_WORDS.statement,
  fields: AGENT_ACT_FIELDS.map((f) => ({
    name: f.name,
    type: f.type,
    states: AGENT_ACT_FIELD_STATES[f.name],
  })),
  kinds: [...AGENT_ACT_KINDS],
  amount: { pattern: AGENT_ACT_AMOUNT_PATTERN.source, notStated: AGENT_ACT_AMOUNT_NOT_STATED },
  maxSignWindowSeconds: AGENT_ACT_MAX_WINDOW_SECONDS,
  priceSource: null,
  rules: [...AGENT_ACT_RULES],
});
