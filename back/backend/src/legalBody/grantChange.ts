import { type Address, type Hex, getAddress, hashTypedData, recoverAddress } from "viem";
import type { AccountId } from "../accounts/accountId";
import { legacyWalletOf } from "../accounts/legacyWallet";
import type { CharterGrantChangeRow } from "../persistence/charterGrantChangeRepository";
import { ECDSA_SIGNATURE } from "../persistence/legalBodyInput";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { refusal } from "./sentences";
import { EIP712_DOMAIN_FIELDS } from "./statement";
import { GRANT_CHANGE_STATEMENTS } from "./texts/grantChangeStatement";

/**
 * WHAT THE GUARDIAN SIGNS TO NARROW OR REVOKE A GRANT (section 5.8 of the Charter): the two typed
 * messages, their digest, the check of a signature posted to a door, and the check of a stored
 * change, made again from its row at every read of the grant's versions.
 *
 * Two EIP-712 types under one domain of their own, modelled on the adoption's (`adoption.ts`): the
 * domain names the chain and the deployment's legal-body factory, so a change signed for one
 * deployment is worth nothing on another. No contract reads these signatures. `GrantNarrowing`
 * names the words of a narrowing, the legal body's contract and its public id, the grant, the
 * version it narrows and that version's digest, the version it makes (always the next one) and its
 * digest, the Guardian and the time the message was issued. `GrantRevocation` names the same but
 * the version made. The words are fixed for each kind (`texts/grantChangeStatement.ts`), and the
 * message is built by the server from the legal body's row and its stored grant, never taken from
 * the client. Every value it names is in the public answer wherever the record shows the change
 * (the lookups serve the public id, the statement the contract, the chain and the factory, the
 * Charter block the rest), so anyone can rebuild it and check the signature; nothing internal to
 * this server is signed.
 *
 * The wallet shows digests, not the grant's words: the message door serves the two Schedule A
 * texts beside it, and the record publishes the new canonical form, from which anyone recomputes
 * the digest of the version made. There is no nonce: the message names the version it changes and
 * that version's digest, and a version is changed once, so a message can be applied once.
 *
 * A signature is checked by local ECDSA recovery, with no node, on 65 bytes only: sign-in is ECDSA
 * only, so the Guardian is always an address a key controls, and a stored change is checked again
 * from its row alone. viem's recovery is asynchronous, so both checks are.
 *
 * This module reads none of the doors (the adoption's module does), so the reader of a grant's
 * versions can import it.
 */

export const GRANT_CHANGE_DOMAIN_NAME = "Novi Corpus Grant Change";
export const GRANT_CHANGE_DOMAIN_VERSION = "1";
export const GRANT_NARROWING_PRIMARY_TYPE = "GrantNarrowing";
export const GRANT_REVOCATION_PRIMARY_TYPE = "GrantRevocation";
/** A change issued further ahead of the server's clock than this has expired: the adoption's room
 *  for a client's clock that runs a little fast (`ADOPTION_MAX_AHEAD_SECONDS`, a test holds the two
 *  equal). Its greatest age is the adoption's setting too (`adoptionMaxAgeSeconds`). */
export const GRANT_CHANGE_MAX_AHEAD_SECONDS = 60;

/** The fields of the `GrantNarrowing` type string, in its order. */
export const GRANT_NARROWING_FIELDS = [
  { name: "statement", type: "string" },
  { name: "legalBody", type: "address" },
  { name: "publicId", type: "string" },
  { name: "grantNumber", type: "uint256" },
  { name: "fromVersion", type: "uint256" },
  { name: "fromDigest", type: "bytes32" },
  { name: "toVersion", type: "uint256" },
  { name: "toDigest", type: "bytes32" },
  { name: "guardian", type: "address" },
  { name: "issuedAt", type: "uint256" },
] as const;

/** The fields of the `GrantRevocation` type string, in its order: the narrowing's, but the version
 *  made. */
export const GRANT_REVOCATION_FIELDS = [
  { name: "statement", type: "string" },
  { name: "legalBody", type: "address" },
  { name: "publicId", type: "string" },
  { name: "grantNumber", type: "uint256" },
  { name: "fromVersion", type: "uint256" },
  { name: "fromDigest", type: "bytes32" },
  { name: "guardian", type: "address" },
  { name: "issuedAt", type: "uint256" },
] as const;

/** The facts of a legal body a stored change is checked against: its row's, the deployment it was
 *  made under included. */
export type GrantChangeBody = Pick<
  LegalBodyRecord,
  "legalBodyId" | "publicId" | "guardian" | "chainId" | "factory" | "bodyAddress"
>;

/** What a message of either kind names but its words, its time and the version a narrowing makes:
 *  plain values, as the legal body's row and its stored grant hold them. */
export interface GrantChangeSubject {
  /** The legal body's contract: its row's `bodyAddress`. */
  legalBody: Address;
  /** The legal body's public id: its row's `publicId`, as both public lookups serve it. */
  publicId: string;
  grantNumber: number;
  /** The version changed: the grant's latest. */
  fromVersion: number;
  /** The digest of version `fromVersion`. */
  fromDigest: Hex;
  /** The legal body's Guardian, always its tenant. */
  guardian: Address;
}

export interface GrantNarrowingMessage {
  /** Not a field: chooses the type, `GrantNarrowing`. */
  kind: "narrowed";
  statement: string;
  /** Checksummed. */
  legalBody: Address;
  publicId: string;
  grantNumber: number;
  fromVersion: number;
  /** Lower-case. */
  fromDigest: Hex;
  /** Always `fromVersion + 1`. */
  toVersion: number;
  /** Lower-case: the digest of version `toVersion`. */
  toDigest: Hex;
  /** Checksummed. */
  guardian: Address;
  /** Unix seconds, by the server's clock. */
  issuedAt: bigint;
}

export interface GrantRevocationMessage {
  /** Not a field: chooses the type, `GrantRevocation`. */
  kind: "revoked";
  statement: string;
  /** Checksummed. */
  legalBody: Address;
  publicId: string;
  grantNumber: number;
  fromVersion: number;
  /** Lower-case. */
  fromDigest: Hex;
  /** Checksummed. */
  guardian: Address;
  /** Unix seconds, by the server's clock. */
  issuedAt: bigint;
}

export type GrantChangeMessage = GrantNarrowingMessage | GrantRevocationMessage;

type GrantChangeDomain = {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
};

/**
 * The JSON-safe form served to a wallet, in one of its two types: `issuedAt` is a canonical decimal
 * string, and the grant number and the versions are numbers, so `JSON.stringify` works on it.
 * `EIP712Domain` is declared, as the adoption's wire form declares it: a wallet that signs this
 * object as it arrives signs `grantChangeDigest`.
 */
export type GrantChangeTypedDataWire =
  | {
      domain: GrantChangeDomain;
      types: {
        EIP712Domain: readonly { name: string; type: string }[];
        GrantNarrowing: readonly { name: string; type: string }[];
      };
      primaryType: "GrantNarrowing";
      message: {
        statement: string;
        legalBody: Address;
        publicId: string;
        grantNumber: number;
        fromVersion: number;
        fromDigest: Hex;
        toVersion: number;
        toDigest: Hex;
        guardian: Address;
        issuedAt: string;
      };
    }
  | {
      domain: GrantChangeDomain;
      types: {
        EIP712Domain: readonly { name: string; type: string }[];
        GrantRevocation: readonly { name: string; type: string }[];
      };
      primaryType: "GrantRevocation";
      message: {
        statement: string;
        legalBody: Address;
        publicId: string;
        grantNumber: number;
        fromVersion: number;
        fromDigest: Hex;
        guardian: Address;
        issuedAt: string;
      };
    };

export function grantChangeDomain(chainId: number, factory: Address): GrantChangeDomain {
  return {
    name: GRANT_CHANGE_DOMAIN_NAME,
    version: GRANT_CHANGE_DOMAIN_VERSION,
    chainId,
    verifyingContract: factory,
  };
}

/** The narrowing of version `fromVersion` of the subject's grant into the next version, whose
 *  digest is `toDigest`, issued at `issuedAt`, in the words of a narrowing. */
export function buildGrantNarrowingMessage(
  input: GrantChangeSubject & { toDigest: Hex; issuedAt: bigint },
): GrantNarrowingMessage {
  return {
    kind: "narrowed",
    statement: GRANT_CHANGE_STATEMENTS.narrowed,
    legalBody: getAddress(input.legalBody),
    publicId: input.publicId,
    grantNumber: input.grantNumber,
    fromVersion: input.fromVersion,
    fromDigest: input.fromDigest.toLowerCase() as Hex,
    toVersion: input.fromVersion + 1,
    toDigest: input.toDigest.toLowerCase() as Hex,
    guardian: getAddress(input.guardian),
    issuedAt: input.issuedAt,
  };
}

/** The revocation of the subject's grant, as it stands at version `fromVersion`, issued at
 *  `issuedAt`, in the words of a revocation. */
export function buildGrantRevocationMessage(
  input: GrantChangeSubject & { issuedAt: bigint },
): GrantRevocationMessage {
  return {
    kind: "revoked",
    statement: GRANT_CHANGE_STATEMENTS.revoked,
    legalBody: getAddress(input.legalBody),
    publicId: input.publicId,
    grantNumber: input.grantNumber,
    fromVersion: input.fromVersion,
    fromDigest: input.fromDigest.toLowerCase() as Hex,
    guardian: getAddress(input.guardian),
    issuedAt: input.issuedAt,
  };
}

/** The wire form of `m`: its type's fields, in the order of its type string. */
export function grantChangeTypedDataWire(
  chainId: number,
  factory: Address,
  m: GrantChangeMessage,
): GrantChangeTypedDataWire {
  const domain = grantChangeDomain(chainId, factory);
  const head = {
    statement: m.statement,
    legalBody: m.legalBody,
    publicId: m.publicId,
    grantNumber: m.grantNumber,
    fromVersion: m.fromVersion,
    fromDigest: m.fromDigest,
  };
  if (m.kind === "narrowed")
    return {
      domain,
      types: { EIP712Domain: EIP712_DOMAIN_FIELDS, GrantNarrowing: GRANT_NARROWING_FIELDS },
      primaryType: GRANT_NARROWING_PRIMARY_TYPE,
      message: {
        ...head,
        toVersion: m.toVersion,
        toDigest: m.toDigest,
        guardian: m.guardian,
        issuedAt: m.issuedAt.toString(),
      },
    };
  return {
    domain,
    types: { EIP712Domain: EIP712_DOMAIN_FIELDS, GrantRevocation: GRANT_REVOCATION_FIELDS },
    primaryType: GRANT_REVOCATION_PRIMARY_TYPE,
    message: { ...head, guardian: m.guardian, issuedAt: m.issuedAt.toString() },
  };
}

/** The digest a signature over `m` covers, in its type. viem derives the domain type from the
 *  domain itself, so the types here leave `EIP712Domain` out; the wire form hashes to the same
 *  value. Throws for a message whose values are not of their types (a version that is not a whole
 *  number, a digest that is not 32 bytes). */
export function grantChangeDigest(chainId: number, factory: Address, m: GrantChangeMessage): Hex {
  const domain = grantChangeDomain(chainId, factory);
  const head = {
    statement: m.statement,
    legalBody: m.legalBody,
    publicId: m.publicId,
    grantNumber: BigInt(m.grantNumber),
    fromVersion: BigInt(m.fromVersion),
    fromDigest: m.fromDigest,
  };
  if (m.kind === "narrowed")
    return hashTypedData({
      domain,
      types: { GrantNarrowing: GRANT_NARROWING_FIELDS },
      primaryType: GRANT_NARROWING_PRIMARY_TYPE,
      message: {
        ...head,
        toVersion: BigInt(m.toVersion),
        toDigest: m.toDigest,
        guardian: m.guardian,
        issuedAt: m.issuedAt,
      },
    });
  return hashTypedData({
    domain,
    types: { GrantRevocation: GRANT_REVOCATION_FIELDS },
    primaryType: GRANT_REVOCATION_PRIMARY_TYPE,
    message: { ...head, guardian: m.guardian, issuedAt: m.issuedAt },
  });
}

/** A uint256 in canonical decimal: digits only, no leading zero but "0" itself, 78 at most. */
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;

/**
 * Checks a signed narrowing (a `toDigest`) or revocation (null) of `subject`'s grant, posted to a
 * door. It never takes a message from the client: it builds the message from the subject the server
 * read and the time posted, and checks the signature over THAT, so a signature over any other kind,
 * legal body, public id, grant, version, digest, Guardian, time, chain or factory fails. In this
 * order:
 *  - `grant_change_not_valid` (400): the subject's Guardian is not the tenant; or `issuedAt` is
 *    not a whole number of seconds in canonical decimal;
 *  - `grant_change_expired` (400): `issuedAt` is more than `maxAgeSec` seconds before `nowSec`, or
 *    more than 60 after it;
 *  - `grant_change_not_valid` (400): the signature is not 65 bytes of hex (`ECDSA_SIGNATURE`), does
 *    not recover, or recovers, over the digest, to another address than the tenant (compared in
 *    lower case).
 * Answers the message the signature covers, and its digest: what the change's row stores.
 */
export async function verifyGrantChange(input: {
  chainId: number;
  factory: Address;
  tenantId: AccountId;
  subject: GrantChangeSubject;
  /** The digest of the version a narrowing makes, or null: a revocation. */
  toDigest: Hex | null;
  issuedAt: string;
  signature: Hex;
  nowSec: number;
  maxAgeSec: number;
}): Promise<{ message: GrantChangeMessage; digest: Hex }> {
  const { subject, tenantId } = input;
  if (subject.guardian.toLowerCase() !== legacyWalletOf(tenantId).toLowerCase())
    throw refusal("grant_change_not_valid", 400);
  if (typeof input.issuedAt !== "string" || !CANONICAL_DECIMAL.test(input.issuedAt))
    throw refusal("grant_change_not_valid", 400);
  const issuedAt = BigInt(input.issuedAt);
  const now = BigInt(input.nowSec);
  if (
    issuedAt < now - BigInt(input.maxAgeSec) ||
    issuedAt > now + BigInt(GRANT_CHANGE_MAX_AHEAD_SECONDS)
  )
    throw refusal("grant_change_expired", 400);
  const signature = input.signature;
  if (typeof signature !== "string" || !ECDSA_SIGNATURE.test(signature))
    throw refusal("grant_change_not_valid", 400);

  const message: GrantChangeMessage =
    input.toDigest === null
      ? buildGrantRevocationMessage({ ...subject, issuedAt })
      : buildGrantNarrowingMessage({ ...subject, toDigest: input.toDigest, issuedAt });
  const digest = grantChangeDigest(input.chainId, input.factory, message);
  let signer: Address;
  try {
    signer = await recoverAddress({ hash: digest, signature });
  } catch {
    // An r or s out of range, or a v that is no recovery bit.
    throw refusal("grant_change_not_valid", 400);
  }
  if (signer.toLowerCase() !== legacyWalletOf(tenantId).toLowerCase())
    throw refusal("grant_change_not_valid", 400);
  return { message, digest };
}

/**
 * The message a stored change was signed as, rebuilt from its row and the body it belongs to: the
 * legal body's contract, its public id and the Guardian from the body; the grant, the versions,
 * the digests and the time from the row; the words of the row's kind, never the row's own. Null
 * when the two make no message: a body not created, a row of another legal body (by its row's id)
 * or that names another Guardian, a narrowing with no digest of a version made or a revocation with
 * one, or a value that is not of its type. Never throws.
 */
export function storedGrantChangeMessage(
  row: CharterGrantChangeRow,
  body: GrantChangeBody,
): GrantChangeMessage | null {
  try {
    if (
      body.bodyAddress === null ||
      row.legalBodyId !== body.legalBodyId ||
      row.guardian.toLowerCase() !== body.guardian.toLowerCase() ||
      !Number.isSafeInteger(row.issuedAt)
    )
      return null;
    const subject: GrantChangeSubject = {
      legalBody: body.bodyAddress,
      publicId: body.publicId,
      grantNumber: row.grantNumber,
      fromVersion: row.fromVersion,
      fromDigest: row.fromDigest,
      guardian: body.guardian,
    };
    const issuedAt = BigInt(row.issuedAt);
    if (row.kind === "narrowed" && row.toDigest !== null)
      return buildGrantNarrowingMessage({ ...subject, toDigest: row.toDigest, issuedAt });
    if (row.kind === "revoked" && row.toDigest === null)
      return buildGrantRevocationMessage({ ...subject, issuedAt });
    return null;
  } catch {
    // An address that is not one.
    return null;
  }
}

/**
 * Whether a stored change still checks against the body it belongs to, from its row alone, with no
 * time window (the window applies when a change is posted): the message rebuilt from the row and
 * the body (`storedGrantChangeMessage`) is in the row's words, its digest under the body's chain
 * and factory is the row's signed digest, and the row's signature, 65 bytes, recovers to the body's
 * Guardian over it. Reads nothing else. Never throws.
 */
export async function storedGrantChangeChecks(
  row: CharterGrantChangeRow,
  body: GrantChangeBody,
): Promise<boolean> {
  try {
    const message = storedGrantChangeMessage(row, body);
    if (message === null || row.statement !== message.statement) return false;
    const digest = grantChangeDigest(body.chainId, body.factory, message);
    if (digest.toLowerCase() !== row.signedDigest.toLowerCase()) return false;
    if (typeof row.signature !== "string" || !ECDSA_SIGNATURE.test(row.signature)) return false;
    const signer = await recoverAddress({ hash: digest, signature: row.signature });
    return signer.toLowerCase() === body.guardian.toLowerCase();
  } catch {
    // A value that makes no digest, or a signature that recovers nothing.
    return false;
  }
}
