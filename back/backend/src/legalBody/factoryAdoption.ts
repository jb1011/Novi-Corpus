import { type Address, type Hex, getAddress, hashTypedData, recoverAddress } from "viem";
import type { GuardianSigner } from "../persistence/guardianSigner";
import {
  ECDSA_SIGNATURE,
  MAX_ADOPTION_STATEMENT_BYTES,
  ZERO_ADDRESS,
  utf8ByteLength,
} from "../persistence/legalBodyInput";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { ADOPTION_MAX_AHEAD_SECONDS } from "./adoption";
import { canonicalLinkSignature, linkDomain } from "./link";
import { refusal } from "./sentences";
import { EIP712_DOMAIN_FIELDS } from "./statement";

/**
 * THE ADOPTION IN THE FACTORY'S OWN FORM: the EIP-712 message `LegalBodyFactory` checks itself when
 * it creates a legal body (`LegalBodyAdoption`, the value of its `adoptionDigest`), how the server
 * builds it from an order, the wire form a wallet signs, and the local check of the guardian's
 * signature.
 *
 * The domain is the link's (`linkDomain`): the factory's own signing name and version, the chain and
 * the factory, so an adoption signed for one deployment is worth nothing on another. The message
 * holds, in the order of the contract's type string: the words of adoption, the agent and its key,
 * the order's guardian, amendment delay and frozen agreement's hash (the three the link signs too),
 * the version of the legal body's code the body starts on and that version's implementation, and
 * the time it was issued.
 *
 * At the create the factory refuses: words that are empty or over 2,048 bytes in UTF-8, an agent key
 * that is zero or the guardian's, an adoption issued later than the block or more than 7 days before
 * it, a version that is withdrawn or too young, a signature that is not the guardian's, and an
 * adoption used once already. The builder refuses the words and the key itself, so a message the
 * factory would refuse for either is never served.
 *
 * The signature is checked by local ECDSA recovery, with no node, as the earlier forms of the
 * adoption are (`adoption.ts`), so a stored adoption can be checked again from its row alone,
 * which holds the amendment delay it signed (`storedAdoptionChecks`).
 */

export const FACTORY_ADOPTION_PRIMARY_TYPE = "LegalBodyAdoption";

/** The fields of the factory's `LegalBodyAdoption` type string, in its order. */
export const FACTORY_ADOPTION_FIELDS = [
  { name: "statement", type: "string" },
  { name: "agentId", type: "uint256" },
  { name: "agentKey", type: "address" },
  { name: "guardian", type: "address" },
  { name: "amendmentDelay", type: "uint256" },
  { name: "operatingAgreementHash", type: "bytes32" },
  { name: "version", type: "uint256" },
  { name: "implementation", type: "address" },
  { name: "issuedAt", type: "uint256" },
] as const;

/** The factory's type string (`ADOPTION_TYPEHASH` is its keccak256), character for character. */
export const FACTORY_ADOPTION_TYPE =
  "LegalBodyAdoption(string statement,uint256 agentId,address agentKey,address guardian,uint256 amendmentDelay,bytes32 operatingAgreementHash,uint256 version,address implementation,uint256 issuedAt)";

/** The longest words of adoption the factory takes, 2,048 bytes of their UTF-8 encoding
 *  (`MAX_STATEMENT_BYTES`), and the measure of words in those bytes. Both are defined in
 *  `persistence/legalBodyInput.ts`, a module with no import of the doors, so the adoption's
 *  repository reads them there. */
export { MAX_ADOPTION_STATEMENT_BYTES, utf8ByteLength };

/** The factory creates a body from an adoption at most this long after it was issued
 *  (`MAX_ADOPTION_AGE`). */
export const FACTORY_MAX_ADOPTION_AGE_SECONDS = 604_800n;

export interface FactoryAdoptionMessage {
  /** The words of adoption the guardian signs. */
  statement: string;
  /** The ERC-8004 agentId the body is for. */
  agentId: bigint;
  /** Checksummed: the agent's wallet. */
  agentKey: Address;
  /** Checksummed: the order's guardian. */
  guardian: Address;
  /** Seconds: the order's amendment delay. */
  amendmentDelay: bigint;
  /** The order's frozen manifest hash: the agreement adopted. */
  operatingAgreementHash: Hex;
  /** The number, on the factory's list, of the version the body starts on. */
  version: bigint;
  /** Checksummed: that version's implementation. */
  implementation: Address;
  /** Unix seconds. */
  issuedAt: bigint;
}

/**
 * The JSON-safe form served to a wallet: `agentId`, `amendmentDelay`, `version` and `issuedAt` are
 * canonical decimal strings and `chainId` a number, so `JSON.stringify` works on it. `EIP712Domain`
 * is declared, as the link's wire form declares it: a wallet that signs this object as it arrives
 * signs `factoryAdoptionDigest`.
 */
export interface FactoryAdoptionTypedDataWire {
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  types: {
    EIP712Domain: typeof EIP712_DOMAIN_FIELDS;
    LegalBodyAdoption: typeof FACTORY_ADOPTION_FIELDS;
  };
  primaryType: typeof FACTORY_ADOPTION_PRIMARY_TYPE;
  message: {
    statement: string;
    agentId: string;
    agentKey: Address;
    guardian: Address;
    amendmentDelay: string;
    operatingAgreementHash: Hex;
    version: string;
    implementation: Address;
    issuedAt: string;
  };
}

/**
 * The adoption of `order`'s agreement in the factory's form: the guardian, the amendment delay and
 * the agreement's hash from the order's row; the words, the agent, its key, the version, its
 * implementation and the time as given. It throws, as `buildAdoptionMessage` does for an order with
 * nothing to adopt, where the factory would refuse the message whatever was signed: an order with no
 * frozen agreement; words that are empty or over `MAX_ADOPTION_STATEMENT_BYTES` in UTF-8; an agent
 * key that is zero or the guardian's own. A caller checks first.
 */
export function buildFactoryAdoption(
  order: LegalBodyRecord,
  p: {
    statement: string;
    agentId: bigint;
    agentKey: Address;
    version: bigint;
    implementation: Address;
    issuedAt: bigint;
  },
): FactoryAdoptionMessage {
  if (order.oaManifestHash === null)
    throw new Error(`legal body ${order.legalBodyId} has no frozen agreement to adopt`);
  if (
    typeof p.statement !== "string" ||
    p.statement.length === 0 ||
    utf8ByteLength(p.statement) > MAX_ADOPTION_STATEMENT_BYTES
  )
    throw new Error(
      `legal body ${order.legalBodyId}: the words of adoption must be 1 to ${MAX_ADOPTION_STATEMENT_BYTES} bytes in UTF-8`,
    );
  const guardian = getAddress(order.guardian);
  const agentKey = getAddress(p.agentKey);
  // The factory's own rule: the guardian answers for the agent, so the agent's key is never its.
  if (agentKey === ZERO_ADDRESS || agentKey === guardian)
    throw new Error(
      `legal body ${order.legalBodyId}: the agent's key is never zero, nor the guardian's`,
    );
  return {
    statement: p.statement,
    agentId: p.agentId,
    agentKey,
    guardian,
    amendmentDelay: BigInt(order.amendmentDelay),
    operatingAgreementHash: order.oaManifestHash,
    version: p.version,
    implementation: getAddress(p.implementation),
    issuedAt: p.issuedAt,
  };
}

/** The wire form of `m`: the message's keys in the order of `FACTORY_ADOPTION_FIELDS`. */
export function factoryAdoptionTypedDataWire(
  chainId: number,
  factory: Address,
  m: FactoryAdoptionMessage,
): FactoryAdoptionTypedDataWire {
  return {
    domain: linkDomain(chainId, factory),
    types: { EIP712Domain: EIP712_DOMAIN_FIELDS, LegalBodyAdoption: FACTORY_ADOPTION_FIELDS },
    primaryType: FACTORY_ADOPTION_PRIMARY_TYPE,
    message: {
      statement: m.statement,
      agentId: m.agentId.toString(),
      agentKey: m.agentKey,
      guardian: m.guardian,
      amendmentDelay: m.amendmentDelay.toString(),
      operatingAgreementHash: m.operatingAgreementHash,
      version: m.version.toString(),
      implementation: m.implementation,
      issuedAt: m.issuedAt.toString(),
    },
  };
}

/** The digest a signature over the adoption covers: the factory's `adoptionDigest` of the same
 *  values. viem derives the domain type from the domain itself, so the types here leave
 *  `EIP712Domain` out; the wire form hashes to the same value. */
export function factoryAdoptionDigest(
  chainId: number,
  factory: Address,
  m: FactoryAdoptionMessage,
): Hex {
  return hashTypedData({
    domain: linkDomain(chainId, factory),
    types: { LegalBodyAdoption: FACTORY_ADOPTION_FIELDS },
    primaryType: FACTORY_ADOPTION_PRIMARY_TYPE,
    message: m,
  });
}

/**
 * Checks a signed adoption in the factory's form, by the checks of `verifyAdoption`, in its order
 * and with its codes. The message is the caller's, built by `buildFactoryAdoption` from the order,
 * never taken from the client. In this order:
 *  - `adoption_stale` (400): `issuedAt` is more than `maxAgeSeconds` before `nowSec`, or more than
 *    `ADOPTION_MAX_AHEAD_SECONDS` after it, or before `notBeforeSec`;
 *  - `adoption_not_valid` (400): the signature is not 65 bytes of hex (`ECDSA_SIGNATURE`: sign-in is
 *    ECDSA only, so the guardian is always an address a key controls), does not recover, or
 *    recovers, over the digest, to another address than the message's guardian (compared in lower
 *    case).
 * Reads no chain. Answers the digest the signature covers, and the signature in the one form the
 * factory's ECDSA check takes (`canonicalLinkSignature`: 65 bytes, `v` of 27 or 28, low `s`), in
 * lower case: the same key's signature over the same digest, so a `v` of 0 or 1 or a high `s` that
 * a wallet produced is never sent to a factory that would refuse it. It answers the signer it found
 * too, a key's: the address recovered from the signature, never the one the message names, so the
 * signer a row stores is the key that signed.
 */
export async function verifyFactoryAdoption(input: {
  chainId: number;
  factory: Address;
  message: FactoryAdoptionMessage;
  signature: unknown;
  nowSec: number;
  maxAgeSeconds: number;
  notBeforeSec: number;
}): Promise<{ digest: Hex; signature: Hex; signer: GuardianSigner }> {
  const { message } = input;
  const now = BigInt(input.nowSec);
  if (
    message.issuedAt < now - BigInt(input.maxAgeSeconds) ||
    message.issuedAt > now + BigInt(ADOPTION_MAX_AHEAD_SECONDS) ||
    message.issuedAt < BigInt(input.notBeforeSec)
  )
    throw refusal("adoption_stale", 400);
  const given = input.signature;
  if (typeof given !== "string" || !ECDSA_SIGNATURE.test(given))
    throw refusal("adoption_not_valid", 400);
  const signature = given as Hex;

  const digest = factoryAdoptionDigest(input.chainId, input.factory, message);
  let recovered: Address;
  try {
    recovered = await recoverAddress({ hash: digest, signature });
  } catch {
    // An r or s out of range, or a v that is no recovery bit.
    throw refusal("adoption_not_valid", 400);
  }
  if (recovered.toLowerCase() !== message.guardian.toLowerCase())
    throw refusal("adoption_not_valid", 400);
  const canonical = await canonicalLinkSignature({ digest, owner: message.guardian, signature });
  return {
    digest,
    signature: canonical.toLowerCase() as Hex,
    signer: { kind: "key", key: recovered },
  };
}
