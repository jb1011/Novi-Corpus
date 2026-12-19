import { type Address, type Hex, getAddress, hashTypedData, recoverAddress } from "viem";
import { assertRealHuman } from "../api/routes/worldId";
import { withKeyedLock } from "../payments/keyedMutex";
import type {
  AgreementAdoption,
  NewAgreementAdoption,
} from "../persistence/legalBodyAdoptionRepository";
import { ECDSA_SIGNATURE } from "../persistence/legalBodyInput";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { assertDraftsServable } from "./draftTextRefusal";
import { factoryAdoptionDigest } from "./factoryAdoption";
import type { Grant } from "./grant";
import { type GrantNoticeSent, assertGrantSafety } from "./grantSafetyDoors";
import {
  type ServedGuardianNotice,
  guardianScopeMode,
  servedGuardianNotice,
} from "./guardianScope";
import { assertOpenDraft } from "./linkDoor";
import { assertGrantOutlasts } from "./orderGrant";
import {
  type LegalBodyOrderDeps,
  assertThisDeployment,
  orderLockKey,
  requireOwnedOrder,
  takeDoorTokens,
} from "./orders";
import { refusal } from "./sentences";
import { EIP712_DOMAIN_FIELDS } from "./statement";
import { GUARDIAN_PRIVACY_NOTICE } from "./texts/guardianNotice";
import { adoptionStatementOfVersion } from "./texts/sets";

/**
 * THE ADOPTION OF AN ORDER'S OPERATING AGREEMENT: what a guardian signs to adopt, for its company,
 * the agreement frozen for its order, how that signature is checked, and the two doors that serve
 * the message and store the signed adoption. The link doors refuse an order until its adoption is
 * stored (`agreement_not_adopted`): the agreement is bound into the link too, but the link is
 * signed by the identity's owner, who need not be the member who adopts the agreement.
 *
 * The typed data is built on the statement of authority's (`statement.ts`), under a domain of its
 * own: the domain names the chain and the deployment's legal-body factory, so an adoption signed
 * for one deployment is worth nothing on another. No contract reads this signature. The message
 * is built by the server from the order and from the agreement it was frozen with, never taken
 * from the client: the order, its frozen manifest hash, the text id and version that manifest
 * states (what the guardian read, whatever text the deployment serves now), the guardian, and the
 * time the message was issued. The signature is checked by local ECDSA recovery, with no node, so a
 * stored adoption can be checked again from its row alone.
 *
 * The typed data has two forms, under the one domain. A text whose version has words of adoption
 * (`adoptionStatementOfVersion`) is adopted by `LegalBodyCharterAdoption`: the words, then the six
 * fields. Any other text is adopted by `OperatingAgreementAdoption`: the six fields alone. The form
 * follows the text the order was frozen with, never the client. The adoption's row holds the words
 * that were signed (null for the six fields alone), so `storedAdoptionChecks` rebuilds the message
 * from the row and never looks the words up by version.
 *
 * There is no tool for it: the adoption is the guardian's own signature, by the wallet signed in
 * to the web app, and an agent's key signs as the identity's owner, never as the guardian.
 *
 * Where the deployment shows the Guardian's notice (`orderGuardianNotice`), both doors take back
 * the version the screen showed (`guardianNoticeVersion`), and the acting door keeps it in the
 * adoption's row. It is not signed: the adoption's fields and words are the same with or without
 * it.
 *
 * The legal-body factory checks an adoption of its own form, under the link's domain
 * (`factoryAdoption.ts`); it reads neither of the two forms here. These two stay here as they are,
 * their names, fields, domain, digest and check (`ADOPTION_FIELDS`, `CHARTER_ADOPTION_FIELDS`,
 * `ADOPTION_DOMAIN_NAME`, `adoptionDigest`, `verifyAdoption`), whatever form the doors serve: a row
 * of `agreement_adoptions` is written once and is evidence, and a row stored in either form must
 * stay checkable. `storedAdoptionChecks` checks each row again in the form it was stored in.
 */

export const ADOPTION_DOMAIN_NAME = "Novi Corpus Operating Agreement Adoption";
export const ADOPTION_DOMAIN_VERSION = "1";
export const ADOPTION_PRIMARY_TYPE = "OperatingAgreementAdoption";
export const CHARTER_ADOPTION_PRIMARY_TYPE = "LegalBodyCharterAdoption";
/** An adoption issued further ahead of the server's clock than this is stale: room for a client's
 *  clock that runs a little fast, and no more. Its greatest age is the deployment's setting
 *  (`adoptionMaxAgeSeconds`). */
export const ADOPTION_MAX_AHEAD_SECONDS = 60;

/** The fields of the `OperatingAgreementAdoption` type string, in its order. */
export const ADOPTION_FIELDS = [
  { name: "orderId", type: "string" },
  { name: "manifestHash", type: "bytes32" },
  { name: "textId", type: "string" },
  { name: "textVersion", type: "string" },
  { name: "guardian", type: "address" },
  { name: "issuedAt", type: "uint256" },
] as const;

/** The fields of the `LegalBodyCharterAdoption` type string, in its order: the words, then the six. */
export const CHARTER_ADOPTION_FIELDS = [
  { name: "statement", type: "string" },
  ...ADOPTION_FIELDS,
] as const;

/** The wording an order's agreement was frozen with, by id and version, as its stored manifest
 *  states it (`readVerifiedAgreement`). */
export interface FrozenAgreementText {
  textId: string;
  textVersion: string;
}

export interface AdoptionMessage {
  /** The order's id, as its view names it. */
  orderId: string;
  /** The order's frozen manifest hash: the agreement adopted. */
  manifestHash: Hex;
  textId: string;
  textVersion: string;
  /** Checksummed: the order's guardian, always its tenant. */
  guardian: Address;
  /** Unix seconds, by the server's clock. */
  issuedAt: bigint;
  /** The words of adoption of the text the order was frozen with, or null: a text adopted by the
   *  six fields alone. */
  statement: string | null;
}

/**
 * The JSON-safe form served to a wallet, in one of its two forms: the six fields alone, or the
 * words then the six. `issuedAt` is a canonical decimal string and `chainId` a number, so
 * `JSON.stringify` works on it. `EIP712Domain` is declared, as the statement's wire form declares
 * it: a wallet that signs this object as it arrives signs `adoptionDigest`.
 */
export type AdoptionTypedDataWire =
  | {
      domain: { name: string; version: string; chainId: number; verifyingContract: Address };
      primaryType: "OperatingAgreementAdoption";
      types: {
        EIP712Domain: readonly { name: string; type: string }[];
        OperatingAgreementAdoption: readonly { name: string; type: string }[];
      };
      message: {
        orderId: string;
        manifestHash: Hex;
        textId: string;
        textVersion: string;
        guardian: Address;
        issuedAt: string;
      };
    }
  | {
      domain: { name: string; version: string; chainId: number; verifyingContract: Address };
      primaryType: "LegalBodyCharterAdoption";
      types: {
        EIP712Domain: readonly { name: string; type: string }[];
        LegalBodyCharterAdoption: readonly { name: string; type: string }[];
      };
      message: {
        statement: string;
        orderId: string;
        manifestHash: Hex;
        textId: string;
        textVersion: string;
        guardian: Address;
        issuedAt: string;
      };
    };

/** The adoption message door's answer: the typed data, and the time it was issued, as the decimal
 *  string the adoption door takes back. */
export interface AdoptionMessageResult {
  typedData: AdoptionTypedDataWire;
  issuedAt: string;
}

/** The adoption door's answer: when the order's adoption was stored, in unix seconds. */
export interface AdoptionResult {
  adoptedAt: number;
}

export function adoptionDomain(
  chainId: number,
  factory: Address,
): { name: string; version: string; chainId: number; verifyingContract: Address } {
  return {
    name: ADOPTION_DOMAIN_NAME,
    version: ADOPTION_DOMAIN_VERSION,
    chainId,
    verifyingContract: factory,
  };
}

/**
 * The adoption of `order`'s agreement, issued at `issuedAt`: the order's id, its frozen manifest
 * hash and its guardian from the row, the text id and version from the agreement it was frozen
 * with, and the words of adoption of that version, if it has any: they alone choose the form. An
 * order with no frozen agreement has nothing to adopt, and throws: a caller checks first.
 */
export function buildAdoptionMessage(
  order: LegalBodyRecord,
  frozen: FrozenAgreementText,
  issuedAt: bigint,
): AdoptionMessage {
  if (order.oaManifestHash === null)
    throw new Error(`legal body ${order.legalBodyId} has no frozen agreement to adopt`);
  return {
    orderId: order.legalBodyId,
    manifestHash: order.oaManifestHash,
    textId: frozen.textId,
    textVersion: frozen.textVersion,
    guardian: getAddress(order.guardian),
    issuedAt,
    statement: adoptionStatementOfVersion(frozen.textVersion),
  };
}

/** The wire form of `m`: with no words, the six fields alone, exactly the six keys in the message;
 *  with words, the message's keys in the order of `CHARTER_ADOPTION_FIELDS`. */
export function adoptionTypedDataWire(
  chainId: number,
  factory: Address,
  m: AdoptionMessage,
): AdoptionTypedDataWire {
  const six = {
    orderId: m.orderId,
    manifestHash: m.manifestHash,
    textId: m.textId,
    textVersion: m.textVersion,
    guardian: m.guardian,
    issuedAt: m.issuedAt.toString(),
  };
  if (m.statement === null)
    return {
      domain: adoptionDomain(chainId, factory),
      types: { EIP712Domain: EIP712_DOMAIN_FIELDS, OperatingAgreementAdoption: ADOPTION_FIELDS },
      primaryType: ADOPTION_PRIMARY_TYPE,
      message: six,
    };
  return {
    domain: adoptionDomain(chainId, factory),
    types: {
      EIP712Domain: EIP712_DOMAIN_FIELDS,
      LegalBodyCharterAdoption: CHARTER_ADOPTION_FIELDS,
    },
    primaryType: CHARTER_ADOPTION_PRIMARY_TYPE,
    message: { statement: m.statement, ...six },
  };
}

/** The digest a signature over the adoption covers, in the form `m` states: the six fields alone
 *  when it has no words. viem derives the domain type from the domain itself, so the types here
 *  leave `EIP712Domain` out; the wire form hashes to the same value. */
export function adoptionDigest(chainId: number, factory: Address, m: AdoptionMessage): Hex {
  const { statement, ...six } = m;
  if (statement === null)
    return hashTypedData({
      domain: adoptionDomain(chainId, factory),
      types: { OperatingAgreementAdoption: ADOPTION_FIELDS },
      primaryType: ADOPTION_PRIMARY_TYPE,
      message: six,
    });
  return hashTypedData({
    domain: adoptionDomain(chainId, factory),
    types: { LegalBodyCharterAdoption: CHARTER_ADOPTION_FIELDS },
    primaryType: CHARTER_ADOPTION_PRIMARY_TYPE,
    message: { statement, ...six },
  });
}

/**
 * Whether a stored adoption still checks, in the form it was stored in, from its row and the
 * deployment it was made under: the digest of the message the row states is the row's, and the
 * row's signature recovers to its guardian. A row in the factory's form (`factory` not null) states
 * a `LegalBodyAdoption` (`factoryAdoptionDigest`): its words, the agent, its key, its guardian, the
 * agreement's hash, the version, its implementation and its time, and the amendment delay of
 * `order`, which that form signs and the row does not hold (`legal_bodies.amendment_delay`, never
 * changed once written). Without `order` such a row does not check. Any other row states one of the
 * two forms above, by its words; `order` is not read for it. Reads nothing else. Never throws.
 */
export async function storedAdoptionChecks(
  row: AgreementAdoption,
  deployment: { chainId: number; factory: Address },
  order?: Pick<LegalBodyRecord, "amendmentDelay">,
): Promise<boolean> {
  try {
    let digest: Hex;
    if (row.factory !== null) {
      // The factory's form always holds its words, and signs the order's delay.
      if (row.statement === null || order === undefined) return false;
      digest = factoryAdoptionDigest(deployment.chainId, deployment.factory, {
        statement: row.statement,
        agentId: BigInt(row.factory.agentId),
        agentKey: row.factory.agentKey,
        guardian: row.guardian,
        amendmentDelay: BigInt(order.amendmentDelay),
        operatingAgreementHash: row.manifestHash,
        version: BigInt(row.factory.startVersion),
        implementation: row.factory.implementation,
        issuedAt: BigInt(row.issuedAt),
      });
    } else {
      // The words are the row's own, never looked up by the version it names.
      const message: AdoptionMessage = {
        orderId: row.legalBodyId,
        manifestHash: row.manifestHash,
        textId: row.textId,
        textVersion: row.textVersion,
        guardian: row.guardian,
        issuedAt: BigInt(row.issuedAt),
        statement: row.statement,
      };
      digest = adoptionDigest(deployment.chainId, deployment.factory, message);
    }
    if (digest.toLowerCase() !== row.digest.toLowerCase()) return false;
    const signer = await recoverAddress({ hash: digest, signature: row.signature });
    return signer.toLowerCase() === row.guardian.toLowerCase();
  } catch {
    // A row whose values make no message, or a signature that recovers nothing.
    return false;
  }
}

/** A uint256 in canonical decimal: digits only, no leading zero but "0" itself, 78 at most. */
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;

/**
 * Checks a signed adoption. It never takes a message from the client: it builds the message from
 * the order and the text its agreement was frozen with, and checks the signature over THAT, so a
 * signature over any other order, agreement, text, guardian, time, chain or factory fails. In this
 * order:
 *  - `adoption_not_valid` (400): the order has no frozen agreement, or names another guardian
 *    than the tenant; or `issuedAt` is not a whole number of seconds in canonical decimal;
 *  - `adoption_stale` (400): `issuedAt` is more than `maxAgeSec` seconds before `nowSec`, or more
 *    than 60 after it, or before `notBeforeSec` when given (the second the notice before the grant
 *    was sent: a message dated before it, even one the client built itself, is refused);
 *  - `adoption_not_valid` (400): the signature is not 65 bytes of hex (`ECDSA_SIGNATURE`: sign-in
 *    is ECDSA only, so the tenant is always an address a key controls, and a stored adoption is
 *    checked again from its row), does not recover, or recovers, over the digest, to another
 *    address than the tenant (compared in lower case).
 * Answers the digest the signature covers.
 */
export async function verifyAdoption(input: {
  chainId: number;
  factory: Address;
  tenantId: Address;
  order: LegalBodyRecord;
  terms: FrozenAgreementText;
  issuedAt: string;
  signature: Hex;
  nowSec: number;
  maxAgeSec: number;
  notBeforeSec?: number;
}): Promise<{ digest: Hex }> {
  const { order, tenantId } = input;
  if (order.oaManifestHash === null || order.guardian.toLowerCase() !== tenantId.toLowerCase())
    throw refusal("adoption_not_valid", 400);
  if (typeof input.issuedAt !== "string" || !CANONICAL_DECIMAL.test(input.issuedAt))
    throw refusal("adoption_not_valid", 400);
  const issuedAt = BigInt(input.issuedAt);
  const now = BigInt(input.nowSec);
  if (
    issuedAt < now - BigInt(input.maxAgeSec) ||
    issuedAt > now + BigInt(ADOPTION_MAX_AHEAD_SECONDS) ||
    (input.notBeforeSec !== undefined && issuedAt < BigInt(input.notBeforeSec))
  )
    throw refusal("adoption_stale", 400);
  const signature = input.signature;
  if (typeof signature !== "string" || !ECDSA_SIGNATURE.test(signature))
    throw refusal("adoption_not_valid", 400);

  const digest = adoptionDigest(
    input.chainId,
    input.factory,
    buildAdoptionMessage(order, input.terms, issuedAt),
  );
  let signer: Address;
  try {
    signer = await recoverAddress({ hash: digest, signature });
  } catch {
    // An r or s out of range, or a v that is no recovery bit.
    throw refusal("adoption_not_valid", 400);
  }
  if (signer.toLowerCase() !== tenantId.toLowerCase()) throw refusal("adoption_not_valid", 400);
  return { digest };
}

/**
 * The Guardian's notice the order doors show on this deployment (`servedGuardianNotice`), the same
 * object the notice's public door serves: where the pair's needs and the mode ask for it, read with
 * the deployment's environment and LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX (`guardianScopeMode`); else
 * null. On production a draft notice is 503 `legal_text_not_approved`, as every draft is. The
 * agreement's answer carries it, and both adoption doors take back its version.
 */
export function orderGuardianNotice(
  deps: Pick<LegalBodyOrderDeps, "texts" | "environment" | "guardianScope">,
): ServedGuardianNotice | null {
  const notice = servedGuardianNotice(
    guardianScopeMode(deps.texts, deps.environment, deps.guardianScope?.onSandbox ?? false),
  );
  if (notice !== null) assertDraftsServable(deps.environment, [GUARDIAN_PRIVACY_NOTICE]);
  return notice;
}

/**
 * The version of the Guardian's notice an adoption door takes back, `given` as posted. Where the
 * deployment shows no notice, null, whatever was posted. Where it shows one, in this order: on
 * production a draft notice is 503 `legal_text_not_approved`; anything but a string is 409
 * `guardian_notice_required`; a string other than the version served, 409
 * `guardian_notice_outdated`. Answers the version the adoption's row keeps.
 */
function assertGuardianNoticeShown(deps: LegalBodyOrderDeps, given: unknown): string | null {
  const notice = orderGuardianNotice(deps);
  if (notice === null) return null;
  if (typeof given !== "string") throw refusal("guardian_notice_required", 409);
  if (given !== notice.version) throw refusal("guardian_notice_outdated", 409);
  return notice.version;
}

/**
 * Stores the adoption and its `agreement_adopted` event in one transaction, and answers its time
 * in unix seconds. An order already adopted keeps its first adoption: nothing is written, and the
 * stored time is answered. The event's detail is the digest alone. Given the notice the acting door
 * found sent (`assertGrantSafety`), one note beside it, in the same transaction, names the steps
 * taken before the grant was served: `{ act: "grant_safety", noticeEmailId, noticeSentAt }`, the
 * notice's outbox row and the second the provider took it.
 */
export function recordAdoption(
  deps: Pick<LegalBodyOrderDeps, "adoptions" | "repo" | "transaction">,
  adoption: NewAgreementAdoption,
  notice: GrantNoticeSent | null = null,
): number {
  return deps.transaction(() => {
    const stored = deps.adoptions.find(adoption.legalBodyId);
    if (stored !== undefined) return stored.adoptedAt;
    deps.adoptions.insert(adoption);
    deps.repo.recordEvent(adoption.legalBodyId, "agreement_adopted", "tenant", null, {
      digest: adoption.digest,
    });
    if (notice !== null)
      deps.repo.recordEvent(adoption.legalBodyId, "note", "system", null, {
        act: "grant_safety",
        noticeEmailId: notice.emailId,
        noticeSentAt: notice.sentAt,
      });
    return adoption.adoptedAt;
  });
}

/**
 * The rule both adoption doors share, on the tenant's order, once the tenant passed the
 * real-human check: the tenant's order (the uniform 404), then the draft rule the link applies
 * (`assertOpenDraft`), so a draft the link would refuse is never adopted, with the same code.
 * Answers the order, the text its agreement was frozen with, the grant read back, and the frozen
 * text itself. The adoption door applies the two itself (`adoptAgreement`): an order adopted before
 * its link is answered between them.
 */
function adoptableDraft(
  deps: LegalBodyOrderDeps,
  tenantId: Address,
  id: string,
  nowMs: number,
): { row: LegalBodyRecord; frozen: FrozenAgreementText; grant: Grant | null; termsDoc: string } {
  const row = requireOwnedOrder(deps, tenantId, id);
  const { frozen, grant, termsDoc } = assertOpenDraft(deps, row, nowMs);
  return { row, frozen, grant, termsDoc };
}

/**
 * The typed data the guardian signs to adopt its order's agreement, issued now by the server's
 * clock: a real human (never a waiver), then the shared rule (`adoptableDraft`), then the grant's
 * end: from the first second of its last day on, now is a 409 `grant_ends_too_soon`
 * (`assertGrantOutlasts`), then, where the deployment shows the Guardian's notice, the version the
 * screen showed (`input.guardianNoticeVersion`, `assertGuardianNoticeShown`: 409
 * `guardian_notice_required` or `guardian_notice_outdated`, and on production a draft notice the
 * 503 of every draft; nothing queued), so an honest screen that skipped the notice is stopped
 * before the wallet is asked to sign; then the steps before a grant is served for signature
 * (`assertGrantSafety`): where the grant needs them, the account's hold of the door checks first
 * (409 `request_under_review`, 403 `request_not_served`, nothing queued); then, where the notice
 * is required, it is served only once the notice to the Guardian's recorded email address was
 * sent. A draft already adopted (its stored adoption over its own frozen agreement) skips the
 * version and those steps: its grant was signed once the notice was sent, and a new notice, after
 * a change of address, would tell of a grant already signed. It takes no token, as the agreement's
 * read takes none, and writes nothing but the notice, which it queues when the order's grant needs
 * one and it is not queued yet.
 */
export function adoptionMessage(
  deps: LegalBodyOrderDeps,
  tenantId: Address,
  id: string,
  input: { guardianNoticeVersion?: unknown } = {},
): AdoptionMessageResult {
  const nowMs = (deps.now ?? Date.now)();
  assertRealHuman(deps.world, tenantId, deps.environment);
  const { row, frozen, grant, termsDoc } = adoptableDraft(deps, tenantId, id, nowMs);
  const issuedAt = BigInt(Math.floor(nowMs / 1000));
  assertGrantOutlasts(grant, issuedAt);
  // A draft already adopted is served its message with no new notice: the acting door answers its
  // stored adoption without reading a signature, so a signature of this message adopts nothing new.
  if (storedAdoption(deps, row) === undefined) {
    // Before the steps, which queue an email: a screen that did not show the notice causes none.
    assertGuardianNoticeShown(deps, input?.guardianNoticeVersion);
    assertGrantSafety(deps, "message", { row, termsDoc, grant }, Number(issuedAt));
  }
  const message = buildAdoptionMessage(row, frozen, issuedAt);
  return {
    typedData: adoptionTypedDataWire(deps.deployment.chainId, deps.deployment.factory, message),
    issuedAt: message.issuedAt.toString(),
  };
}

/** The states the link door answers with the order's view rather than refuses (`submitLink`): an
 *  order in one of them was adopted before its link, so the adoption door answers that adoption. */
const LINK_ACCEPTED: ReadonlySet<LegalBodyRecord["bindingState"]> = new Set([
  "reserved",
  "deployed",
  "linked",
]);

/** The order's stored adoption, if it adopts the order's own frozen agreement (the hash the link
 *  door compares too). */
function storedAdoption(deps: LegalBodyOrderDeps, row: LegalBodyRecord): number | undefined {
  const stored = deps.adoptions.find(row.legalBodyId);
  if (
    stored === undefined ||
    row.oaManifestHash === null ||
    stored.manifestHash.toLowerCase() !== row.oaManifestHash.toLowerCase()
  )
    return undefined;
  return stored.adoptedAt;
}

/**
 * Stores the guardian's signed adoption of its order's agreement. In this order: a real human
 * (never a waiver), then the tenant's bucket and the doors' budget, as the link doors take them
 * (`takeDoorTokens`, 429 `rate_limited`); the tenant's order (the uniform 404). Then:
 *  - an order the link door answers by its state (reserved, deployed or linked) of this
 *    deployment (else 409 `other_deployment`) answers its stored adoption, as the link door
 *    answers its state; with none stored (an order reserved before adoptions existed), 409
 *    `order_closed`, as before;
 *  - any other order passes the draft rule (`assertOpenDraft`, each refusal as before), and an
 *    open draft already adopted answers its stored adoption;
 * neither checks the signature or writes anything, so a re-post after the window, or with another
 * signature, or with no version of the Guardian's notice, or once the grant's last day has begun,
 * answers the stored time. Else the grant's end: from the first second of its last day on, now is
 * a 409 `grant_ends_too_soon` (`assertGrantOutlasts`); then, where the deployment shows the
 * Guardian's notice, the version the screen showed (`input.guardianNoticeVersion`,
 * `assertGuardianNoticeShown`: 409 `guardian_notice_required` or `guardian_notice_outdated`, and
 * on production a draft notice the 503 of every draft), read before the steps so a screen that
 * forgot the notice causes no email; then the steps before a grant is served for signature
 * (`assertGrantSafety`, which first reads the account's hold of the door checks where the grant
 * needs the steps, 409 `request_under_review` or 403 `request_not_served`, then queues the notice
 * where it is required and not queued yet), all before the signature is read. Then
 * `verifyAdoption`, on this deployment's chain and factory and within its `adoptionMaxAgeSeconds`,
 * and, where the notice was required, no earlier than the second it was sent; then, under the
 * order's lock and in one transaction, the order read again (one abandoned since is 409
 * `order_closed`) and `recordAdoption`, which keeps a first adoption stored in between and writes
 * the note of the notice beside a new one. The row keeps the version of the Guardian's notice where
 * it was asked, and null where it was not, whatever was posted.
 */
export async function adoptAgreement(
  deps: LegalBodyOrderDeps,
  tenantId: Address,
  id: string,
  input: { issuedAt: unknown; signature: unknown; guardianNoticeVersion?: unknown },
): Promise<AdoptionResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowSec = Math.floor(nowMs / 1000);
  assertRealHuman(deps.world, tenantId, deps.environment);
  takeDoorTokens(deps, tenantId);
  const row = requireOwnedOrder(deps, tenantId, id);
  if (LINK_ACCEPTED.has(row.bindingState)) {
    assertThisDeployment(deps, row);
    const adoptedAt = storedAdoption(deps, row);
    if (adoptedAt === undefined) throw refusal("order_closed", 409);
    return { adoptedAt };
  }
  const { frozen, grant, termsDoc } = assertOpenDraft(deps, row, nowMs);
  const adoptedBefore = storedAdoption(deps, row);
  if (adoptedBefore !== undefined) return { adoptedAt: adoptedBefore };
  assertGrantOutlasts(grant, BigInt(nowSec));
  // Before the steps, which queue an email: a screen that did not show the notice causes none.
  const guardianNoticeVersion = assertGuardianNoticeShown(deps, input?.guardianNoticeVersion);
  const notice = assertGrantSafety(deps, "adoption", { row, termsDoc, grant }, nowSec);
  const issuedAt = input?.issuedAt as string;
  const { digest } = await verifyAdoption({
    chainId: deps.deployment.chainId,
    factory: deps.deployment.factory,
    tenantId,
    order: row,
    terms: frozen,
    issuedAt,
    signature: input?.signature as Hex,
    nowSec,
    maxAgeSec: deps.adoptionMaxAgeSeconds,
    ...(notice === null ? {} : { notBeforeSec: notice.sentAt }),
  });
  const message = buildAdoptionMessage(row, frozen, BigInt(issuedAt));
  const adoption: NewAgreementAdoption = {
    legalBodyId: row.legalBodyId,
    manifestHash: message.manifestHash,
    textId: message.textId,
    textVersion: message.textVersion,
    guardian: message.guardian,
    // Inside the window checked above, so a safe integer of unix seconds.
    issuedAt: Number(message.issuedAt),
    signature: input.signature as Hex,
    digest,
    adoptedAt: nowSec,
    statement: message.statement,
    guardianNoticeVersion,
    // Signed in one of the two forms above, which hold none of the factory's four fields.
    factory: null,
  };
  return withKeyedLock(orderLockKey(row.legalBodyId), async () =>
    deps.transaction((): AdoptionResult => {
      const current = requireOwnedOrder(deps, tenantId, row.legalBodyId);
      if (current.bindingState !== "draft" || current.oaManifestHash !== row.oaManifestHash)
        throw refusal("order_closed", 409);
      return { adoptedAt: recordAdoption(deps, adoption, notice) };
    }),
  );
}
