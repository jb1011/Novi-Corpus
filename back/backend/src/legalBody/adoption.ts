import {
  type Address,
  type Hex,
  getAddress,
  hashTypedData,
  isAddressEqual,
  recoverAddress,
} from "viem";
import type { AccountId } from "../accounts/accountId";
import { legacyWalletOf } from "../accounts/legacyWallet";
import { STATED_MIN_VERSION_AGE } from "../adapters/arc/bootVerify";
import { assertRealHuman } from "../api/routes/worldId";
import { withKeyedLock } from "../payments/keyedMutex";
import type {
  AgreementAdoption,
  NewAgreementAdoption,
} from "../persistence/legalBodyAdoptionRepository";
import { ECDSA_SIGNATURE } from "../persistence/legalBodyInput";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { parseSqliteUtc } from "../util/sqliteTime";
import { ownAgentWallet } from "./agentWalletRule";
import { assertDraftsServable } from "./draftTextRefusal";
import {
  type FactoryAdoptionTypedDataWire,
  buildFactoryAdoption,
  factoryAdoptionDigest,
  factoryAdoptionTypedDataWire,
  verifyFactoryAdoption,
} from "./factoryAdoption";
import type { Grant } from "./grant";
import { type GrantSafetyTaken, assertGrantSafety, grantSafetyNotBefore } from "./grantSafetyDoors";
import {
  type ServedGuardianNotice,
  guardianScopeMode,
  servedGuardianNotice,
} from "./guardianScope";
import { assertOpenDraft, canonicalAgentId } from "./linkDoor";
import { assertGrantOutlasts } from "./orderGrant";
import {
  type LegalBodyOrderDeps,
  assertThisDeployment,
  chainCall,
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
 * stored (`agreement_not_adopted`), and then hold the link to it (`assertHeldToAdoption` in
 * `linkDoor.ts`): the agreement is bound into the link too, but the link is signed by the
 * identity's owner, who need not be the member who adopts the agreement.
 *
 * THE DOORS SERVE THE FACTORY'S FORM (`factoryAdoption.ts`): the `LegalBodyAdoption` the
 * legal-body factory checks itself when it creates the body, under the link's domain. The guardian
 * adopts for one agent and its key: the message door is posted the agent's ERC-8004 agentId, and
 * reads, at one head of the chain, the identity's owner, the wallet the registry names for the
 * agent (the key the message names) and the version of the legal body's code the deployment offers
 * (`startVersion`, the configured number, never the latest the factory lists). The message holds
 * the words of adoption of the text the order was frozen with, the agent and its key, the order's
 * guardian, delay and agreement, that version and its implementation, and the head's time. A text
 * with no words of adoption cannot be adopted on this factory. The message is built by the server,
 * never taken from the client; the acting door builds it again from the order, the posted agent and
 * time and the chain at its own head, and checks the guardian's signature over THAT by local ECDSA
 * recovery (`verifyFactoryAdoption`). The row it stores holds the four values the factory's form
 * signs beyond the earlier forms (`factory`), so a stored adoption can be checked again from its
 * row and its order.
 *
 * There is no tool for it: the adoption is the guardian's own signature, by the wallet signed in
 * to the web app, and an agent's key signs as the identity's owner, never as the guardian.
 *
 * Where the deployment shows the Guardian's notice (`orderGuardianNotice`), both doors take back
 * the version the screen showed (`guardianNoticeVersion`), and the acting door keeps it in the
 * adoption's row. It is not signed: the adoption's fields and words are the same with or without
 * it.
 *
 * THE EARLIER FORMS. Before the factory checked an adoption of its own, the doors served one of
 * two forms under a domain of their own (`ADOPTION_DOMAIN_NAME`), built on the statement of
 * authority's typed data (`statement.ts`): `LegalBodyCharterAdoption`, the words then six fields,
 * for a text with words of adoption, and `OperatingAgreementAdoption`, the six fields alone, for
 * any other. No contract reads them, and the doors no longer serve them. They stay here as they
 * are, their names, fields, domain, digest and check (`ADOPTION_FIELDS`, `CHARTER_ADOPTION_FIELDS`,
 * `ADOPTION_DOMAIN_NAME`, `adoptionDigest`, `verifyAdoption`): a row of `agreement_adoptions` is
 * written once and is evidence, and a row stored in either form must stay checkable.
 * `storedAdoptionChecks` checks each row again in the form it was stored in, from the row alone
 * for an earlier form, never looking the words up by version.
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
  /** Unix seconds, by the server's clock when the doors served this form. */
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

/** The adoption message door's answer: the typed data in the factory's form, and the time it was
 *  issued, the head's, as the decimal string the adoption door takes back. */
export interface AdoptionMessageResult {
  typedData: FactoryAdoptionTypedDataWire;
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
 * Whether a stored adoption still checks, in the form it was stored in, from its row alone and the
 * deployment it was made under: the digest of the message the row states is the row's, and the
 * row's signature recovers to its guardian. A row in the factory's form (`factory` not null) states
 * a `LegalBodyAdoption` (`factoryAdoptionDigest`): its words, the agent, its key, its guardian, the
 * amendment delay it signed, the agreement's hash, the version, its implementation and its time,
 * every one of them the row's own. Such a row with no delay (one stored before the delay's column)
 * does not check. Any other row states one of the two forms above, by its words. Reads nothing
 * else: no order. Never throws.
 */
export async function storedAdoptionChecks(
  row: AgreementAdoption,
  deployment: { chainId: number; factory: Address },
): Promise<boolean> {
  try {
    let digest: Hex;
    if (row.factory !== null) {
      // The factory's form always holds its words, and the delay it signed.
      if (row.statement === null || row.factory.amendmentDelay === null) return false;
      digest = factoryAdoptionDigest(deployment.chainId, deployment.factory, {
        statement: row.statement,
        agentId: BigInt(row.factory.agentId),
        agentKey: row.factory.agentKey,
        guardian: row.guardian,
        amendmentDelay: BigInt(row.factory.amendmentDelay),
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
 *    than 60 after it, or before `notBeforeSec` when given (the later of the second the presence
 *    check before the grant passed and the second the notice before it was sent: a message dated
 *    before it, even one the client built itself, is refused);
 *  - `adoption_not_valid` (400): the signature is not 65 bytes of hex (`ECDSA_SIGNATURE`: sign-in
 *    is ECDSA only, so the tenant is always an address a key controls, and a stored adoption is
 *    checked again from its row), does not recover, or recovers, over the digest, to another
 *    address than the tenant (compared in lower case).
 * Answers the digest the signature covers.
 */
export async function verifyAdoption(input: {
  chainId: number;
  factory: Address;
  tenantId: AccountId;
  order: LegalBodyRecord;
  terms: FrozenAgreementText;
  issuedAt: string;
  signature: Hex;
  nowSec: number;
  maxAgeSec: number;
  notBeforeSec?: number;
}): Promise<{ digest: Hex }> {
  const { order, tenantId } = input;
  if (
    order.oaManifestHash === null ||
    order.guardian.toLowerCase() !== legacyWalletOf(tenantId).toLowerCase()
  )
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
  if (signer.toLowerCase() !== legacyWalletOf(tenantId).toLowerCase())
    throw refusal("adoption_not_valid", 400);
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
 * `guardian_notice_outdated`. Answers the version the adoption's row keeps. The presence check's
 * request door takes it back too, before it queues the notice (`grantPresenceDoors.ts`).
 */
export function assertGuardianNoticeShown(deps: LegalBodyOrderDeps, given: unknown): string | null {
  const notice = orderGuardianNotice(deps);
  if (notice === null) return null;
  if (typeof given !== "string") throw refusal("guardian_notice_required", 409);
  if (given !== notice.version) throw refusal("guardian_notice_outdated", 409);
  return notice.version;
}

/**
 * Stores the adoption and its `agreement_adopted` event in one transaction, and answers its time
 * in unix seconds. An order already adopted keeps its first adoption: nothing is written, and the
 * stored time is answered. The event's detail is the digest alone. Given the steps the acting door
 * found taken (`assertGrantSafety`), in the same transaction: the presence check is marked used at
 * the adoption's second, once (a check found used or gone meanwhile is 409 `presence_required`, and
 * nothing is written; no door reaches that, since an order adopts once and a check is its order's
 * own); then one note names the steps taken before the grant was served:
 * `{ act: "grant_safety", presenceCheckId, presencePassedAt, noticeEmailId, noticeSentAt }`, the
 * check and the second it passed, the notice's outbox row and the second the provider took it
 * (null for a step the deployment did not require).
 */
export function recordAdoption(
  deps: Pick<LegalBodyOrderDeps, "adoptions" | "repo" | "transaction" | "grantSafety">,
  adoption: NewAgreementAdoption,
  taken: GrantSafetyTaken | null = null,
): number {
  return deps.transaction(() => {
    const stored = deps.adoptions.find(adoption.legalBodyId);
    if (stored !== undefined) return stored.adoptedAt;
    deps.adoptions.insert(adoption);
    deps.repo.recordEvent(adoption.legalBodyId, "agreement_adopted", "tenant", null, {
      digest: adoption.digest,
    });
    if (taken === null) return adoption.adoptedAt;
    const { presence, notice } = taken;
    if (
      presence !== null &&
      deps.grantSafety?.presence.checks.markUsed(presence.checkId, adoption.adoptedAt) !== true
    )
      throw refusal("presence_required", 409);
    deps.repo.recordEvent(adoption.legalBodyId, "note", "system", null, {
      act: "grant_safety",
      presenceCheckId: presence?.checkId ?? null,
      presencePassedAt: presence?.passedAt ?? null,
      noticeEmailId: notice?.emailId ?? null,
      noticeSentAt: notice?.sentAt ?? null,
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
  tenantId: AccountId,
  id: string,
  nowMs: number,
): { row: LegalBodyRecord; frozen: FrozenAgreementText; grant: Grant | null; termsDoc: string } {
  const row = requireOwnedOrder(deps, tenantId, id);
  const { frozen, grant, termsDoc } = assertOpenDraft(deps, row, nowMs);
  return { row, frozen, grant, termsDoc };
}

/** What both doors read of the chain for the agent, at one head, once it passed the rules below:
 *  the head, the agent's wallet (the key the adoption names), the version offered and its
 *  implementation, and the words of adoption of the order's text. */
interface AdoptionFacts {
  head: { number: bigint; timestamp: bigint };
  agentKey: Address;
  version: bigint;
  implementation: Address;
  statement: string;
}

/**
 * The second before which the acting door takes no adoption of `row` (`verifyFactoryAdoption`'s
 * `notBeforeSec`): the second the order was placed, or, where the steps before a grant were
 * required, the latest of that, the second the presence check passed and the second the notice was
 * sent (`grantSafetyNotBefore`). The one reckoning of it, for both doors: the message door dates
 * no message before it (`assertHeadDatesAdoption`). An unreadable creation time reads as 0, which
 * holds nothing back: the steps' seconds, the window and the signature still hold.
 */
function adoptionNotBefore(row: LegalBodyRecord, taken: GrantSafetyTaken | null): number {
  const placedAt = Math.floor(parseSqliteUtc(row.createdAt) / 1000);
  const steps = grantSafetyNotBefore(taken);
  return steps === undefined ? placedAt : Math.max(placedAt, steps);
}

/** The head's time outside what the acting door takes: thrown inside `chainCall`, so it is the
 *  chain fault, its line naming the stage `head_time` and this name, never the times. */
class AdoptionHeadTimeError extends Error {
  constructor() {
    super("the chain's head is outside the times the adoption door takes");
    this.name = "AdoptionHeadTimeError";
  }
}

/**
 * The message door's rule on the head's time, which dates the message: it serves no message the
 * acting door would refuse for its time (`verifyFactoryAdoption`, by the server's clock `nowSec`
 * and `adoptionNotBefore`). In this order:
 *  - a head older than `adoptionMaxAgeSeconds` before the server's clock, or more than
 *    `ADOPTION_MAX_AHEAD_SECONDS` after it: the chain fault, 503 `chain_unavailable`, as a read
 *    that fails (a node far behind, or a clock far off);
 *  - where the notice was required, a head before the second it was sent: 409
 *    `grant_notice_pending`, as while the notice is on its way: the head catches up in a block or
 *    two, and the screen asks again;
 *  - a head before the second the order was placed or, where the presence check was required,
 *    the second it passed: the chain fault, as above.
 */
async function assertHeadDatesAdoption(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  taken: GrantSafetyTaken | null,
  nowSec: number,
  headTime: bigint,
): Promise<void> {
  const fault = () =>
    chainCall(row.legalBodyId, "head_time", async () => {
      throw new AdoptionHeadTimeError();
    });
  const now = BigInt(nowSec);
  if (
    headTime < now - BigInt(deps.adoptionMaxAgeSeconds) ||
    headTime > now + BigInt(ADOPTION_MAX_AHEAD_SECONDS)
  )
    await fault();
  const notice = taken?.notice ?? null;
  if (notice !== null && headTime < BigInt(notice.sentAt))
    throw refusal("grant_notice_pending", 409);
  if (headTime < BigInt(adoptionNotBefore(row, taken))) await fault();
}

/**
 * The chain both doors read for `agentId`, and the rules they apply to it, in this order:
 *  - one head (`deps.chain.head()`), then `checkHead` on it where a door gives one (the message
 *    door's `assertHeadDatesAdoption`), then at its block the identity's owner: none is a 422
 *    `identity_not_found`, as the link message door answers it; then the wallet the registry
 *    names for the agent; then the version of the legal body's code this deployment offers
 *    (`deps.chain.startVersion`, the configured number, never the latest the factory lists). A
 *    read that fails is the 503 `chain_unavailable` (`chainCall`);
 *  - the agent's wallet is its own (`ownAgentWallet`: not zero, not the guardian's), else 409
 *    `agent_wallet_required`, as the link doors refuse it;
 *  - the version is not withdrawn and, unless it is the first, was published at least
 *    `STATED_MIN_VERSION_AGE` before the head's time, else 409 `start_version_not_offered`: the
 *    factory creates no body on it;
 *  - the text the order was frozen with has words of adoption (`adoptionStatementOfVersion`). A text
 *    with none cannot be adopted on this factory, whatever is signed: an `Error`, a 500. A server
 *    that started serves no such text.
 */
async function readAdoptionFacts(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  frozen: FrozenAgreementText,
  agentId: bigint,
  checkHead?: (head: { number: bigint; timestamp: bigint }) => Promise<void>,
): Promise<AdoptionFacts> {
  const orderId = row.legalBodyId;
  const head = await chainCall(orderId, "head", () => deps.chain.head());
  if (checkHead !== undefined) await checkHead(head);
  const identityOwner = await chainCall(orderId, "identity_owner", () =>
    deps.chain.identityOwner(agentId, head.number),
  );
  if (identityOwner === undefined) throw refusal("identity_not_found", 422);
  const agentWallet = await chainCall(orderId, "agent_wallet", () =>
    deps.chain.agentWallet(agentId, head.number),
  );
  const start = await chainCall(orderId, "start_version", () =>
    deps.chain.startVersion(head.number),
  );
  if (!ownAgentWallet(agentWallet, row.guardian)) throw refusal("agent_wallet_required", 409);
  if (
    start.withdrawn ||
    (start.version !== 1n && head.timestamp < start.publishedAt + STATED_MIN_VERSION_AGE)
  )
    throw refusal("start_version_not_offered", 409);
  const statement = adoptionStatementOfVersion(frozen.textVersion);
  if (statement === null)
    throw new Error(
      `legal body ${orderId}: the text version ${frozen.textVersion} has no words of adoption, so it cannot be adopted on this factory`,
    );
  return {
    head,
    agentKey: agentWallet,
    version: start.version,
    implementation: start.implementation,
    statement,
  };
}

/**
 * The typed data the guardian signs to adopt its order's agreement for one agent, in the factory's
 * form (`factoryAdoption.ts`). In this order:
 *  1. a real human (never a waiver), then the shared rule (`adoptableDraft`), then the grant's end,
 *     by the server's clock: from the first second of its last day on, a 409
 *     `grant_ends_too_soon` (`assertGrantOutlasts`); then, where the deployment shows the
 *     Guardian's notice, the version the screen showed (`input.guardianNoticeVersion`,
 *     `assertGuardianNoticeShown`: 409 `guardian_notice_required` or `guardian_notice_outdated`,
 *     and on production a draft notice the 503 of every draft; nothing queued), so an honest screen
 *     that skipped the notice is stopped before the wallet is asked to sign; then the steps before
 *     a grant is served for signature (`assertGrantSafety`): where the grant needs them, the
 *     account's hold of the door checks first (409 `request_under_review`, 403
 *     `request_not_served`, nothing queued); then, where the steps are required, it is served only
 *     to a Guardian whose address is recorded, who passed a presence check of this grant in World
 *     App no more than 900 seconds ago (409 `presence_required`, `presence_expired`; for an
 *     account Novi Corpus admits without World ID, the check its request door passed with no
 *     World App, while its human record is still that exception and was last written no later
 *     than the check's second, the record read once here and handed down), and once the notice to
 *     the Guardian's recorded email address was sent. A draft already adopted (its stored adoption
 *     over its own frozen agreement) skips the version and those steps: its grant was signed once
 *     they were taken, and a new notice, after a change of address, would tell of a grant already
 *     signed;
 *  2. `input.agentId` is a uint256 in canonical decimal, else 400 `invalid_agent_id`; a draft
 *     already adopted in the factory's form is served the message for the agent it was adopted
 *     for, and another agentId is a 409 `agent_differs_from_adoption`, before the chain is read;
 *  3. the tenant's bucket and the doors' budget, as the link message door takes them
 *     (`takeDoorTokens`, 429 `rate_limited`), then the chain at one head, and its rules
 *     (`readAdoptionFacts`), the head's time first held to what the acting door takes
 *     (`assertHeadDatesAdoption`: 503 `chain_unavailable`, for a head before the second the
 *     presence check passed too, or 409 `grant_notice_pending` for a head before the notice's
 *     sending second). The token is taken here, after every answer
 *     the chain is not read for: a screen that asks again while the notice of step 1 is pending
 *     costs none;
 *  4. the message: the words, the agent and its wallet, the order's guardian, delay and agreement,
 *     the version and its implementation, dated by the HEAD's time, never the server's clock (see
 *     the comment at the message).
 * A draft already adopted gets a new message: the acting door answers its stored adoption without
 * reading a signature, so a signature of this message adopts nothing new. It takes one token, at
 * step 3, since it reads the chain four times (the head, the identity's owner, the agent's wallet
 * and the start version), and writes nothing but the notice, which it queues when the order's
 * grant needs one and it is not queued yet.
 */
export async function adoptionMessage(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
  input: { agentId?: unknown; guardianNoticeVersion?: unknown } = {},
): Promise<AdoptionMessageResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowSec = Math.floor(nowMs / 1000);
  // 1.
  const human = assertRealHuman(deps.world, tenantId, deps.environment);
  const { row, frozen, grant, termsDoc } = adoptableDraft(deps, tenantId, id, nowMs);
  assertGrantOutlasts(grant, BigInt(nowSec));
  const stored = storedAdoption(deps, row);
  // The steps taken, where they were required: the acting door holds the adoption's time to them.
  let taken: GrantSafetyTaken | null = null;
  if (stored === undefined) {
    // Before the steps, which queue an email: a screen that did not show the notice causes none.
    assertGuardianNoticeShown(deps, input?.guardianNoticeVersion);
    taken = assertGrantSafety(deps, "message", { row, termsDoc, grant }, nowSec, human);
  }

  // 2.
  const agentId = canonicalAgentId(input?.agentId);
  if (agentId === undefined) throw refusal("invalid_agent_id", 400);
  if (stored?.factory != null && stored.factory.agentId !== agentId.toString())
    throw refusal("agent_differs_from_adoption", 409);

  // 3. The token just before the chain is read, as the link message door takes one: a screen
  // that asks while the notice is pending (step 1) costs none.
  takeDoorTokens(deps, tenantId);
  const facts = await readAdoptionFacts(deps, row, frozen, agentId, (head) =>
    assertHeadDatesAdoption(deps, row, taken, nowSec, head.timestamp),
  );

  // 4.
  const message = buildFactoryAdoption(row, {
    statement: facts.statement,
    agentId,
    agentKey: facts.agentKey,
    version: facts.version,
    implementation: facts.implementation,
    // The head's time, never the server's clock: the factory refuses an adoption issued later than
    // the block that creates the body (`BadAdoptionTime`), and the head's time is never later than
    // a later block's, whatever the server's clock says. The acting door then checks it by the
    // server's clock and the order's times, so the head was held above to what that check takes:
    // a message served here is never one the acting door refuses for its time.
    issuedAt: facts.head.timestamp,
  });
  return {
    typedData: factoryAdoptionTypedDataWire(
      deps.deployment.chainId,
      deps.deployment.factory,
      message,
    ),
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
function storedAdoption(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
): AgreementAdoption | undefined {
  const stored = deps.adoptions.find(row.legalBodyId);
  if (
    stored === undefined ||
    row.oaManifestHash === null ||
    stored.manifestHash.toLowerCase() !== row.oaManifestHash.toLowerCase()
  )
    return undefined;
  return stored;
}

/**
 * Stores the guardian's signed adoption of its order's agreement, in the factory's form. In this
 * order: a real human (never a waiver), then the tenant's bucket and the doors' budget, as the link
 * doors take them (`takeDoorTokens`, 429 `rate_limited`); the tenant's order (the uniform 404).
 * Then:
 *  - an order the link door answers by its state (reserved, deployed or linked) of this
 *    deployment (else 409 `other_deployment`) answers its stored adoption, as the link door
 *    answers its state; with none stored (an order reserved before adoptions existed), 409
 *    `order_closed`, as before;
 *  - any other order passes the draft rule (`assertOpenDraft`, each refusal as before), and an
 *    open draft already adopted answers its stored adoption;
 * neither reads the agent, the chain or the signature, or writes anything, so a re-post after the
 * window, or with another signature or agent, or with no version of the Guardian's notice, or once
 * the grant's last day has begun, answers the stored time. Else the grant's end: from the first
 * second of its last day on, now is a 409 `grant_ends_too_soon` (`assertGrantOutlasts`); then,
 * where the deployment shows the Guardian's notice, the version the screen showed
 * (`input.guardianNoticeVersion`, `assertGuardianNoticeShown`: 409 `guardian_notice_required` or
 * `guardian_notice_outdated`, and on production a draft notice the 503 of every draft), read before
 * the steps so a screen that forgot the notice causes no email; then the steps before a grant is
 * served for signature (`assertGrantSafety`, which first reads the account's hold of the door
 * checks where the grant needs the steps, 409 `request_under_review` or 403 `request_not_served`,
 * then, where they are required, the address, the presence check, and the notice, which it queues
 * if it is not yet), all before the signature is read. Then:
 *  - `input.agentId` is a uint256 in canonical decimal, else 400 `invalid_agent_id`;
 *  - the checks `verifyAdoption` made itself before the factory's form, each a 400
 *    `adoption_not_valid`: the order has a frozen agreement and its guardian is the tenant, and
 *    `input.issuedAt` is a whole number of seconds in canonical decimal;
 *  - the chain at one head, and its rules, as the message door reads them (`readAdoptionFacts`);
 *  - the message built again from the order, the posted agent and time and what the chain answered,
 *    and the signature checked over it (`verifyFactoryAdoption`), on this deployment's chain and
 *    factory, by the server's clock and within its `adoptionMaxAgeSeconds`, and no earlier than the
 *    second the order was placed or, where the steps were required, the later of the second the
 *    presence check passed and the second the notice was sent (`adoptionNotBefore`, which the
 *    message door holds the head to as well): 400 `adoption_stale` or `adoption_not_valid`;
 *  - under the order's lock and in one transaction, the order read again (one abandoned since is 409
 *    `order_closed`) and `recordAdoption`, which keeps a first adoption stored in between, and
 *    beside a new one marks the presence check used and writes the note of the steps.
 * The row holds the words, the factory's five fields (the agent, its key, the version, its
 * implementation and the order's amendment delay, as the message signed them), the digest and the
 * signature in the one form the factory's check takes; the version of the Guardian's notice where
 * it was asked, and null where it was not, whatever was posted.
 */
export async function adoptAgreement(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
  input: {
    agentId?: unknown;
    issuedAt?: unknown;
    signature?: unknown;
    guardianNoticeVersion?: unknown;
  },
): Promise<AdoptionResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowSec = Math.floor(nowMs / 1000);
  const human = assertRealHuman(deps.world, tenantId, deps.environment);
  takeDoorTokens(deps, tenantId);
  const row = requireOwnedOrder(deps, tenantId, id);
  if (LINK_ACCEPTED.has(row.bindingState)) {
    assertThisDeployment(deps, row);
    const stored = storedAdoption(deps, row);
    if (stored === undefined) throw refusal("order_closed", 409);
    return { adoptedAt: stored.adoptedAt };
  }
  const { frozen, grant, termsDoc } = assertOpenDraft(deps, row, nowMs);
  const adoptedBefore = storedAdoption(deps, row);
  if (adoptedBefore !== undefined) return { adoptedAt: adoptedBefore.adoptedAt };
  assertGrantOutlasts(grant, BigInt(nowSec));
  // Before the steps, which queue an email: a screen that did not show the notice causes none.
  const guardianNoticeVersion = assertGuardianNoticeShown(deps, input?.guardianNoticeVersion);
  const taken = assertGrantSafety(deps, "adoption", { row, termsDoc, grant }, nowSec, human);

  const agentId = canonicalAgentId(input?.agentId);
  if (agentId === undefined) throw refusal("invalid_agent_id", 400);
  if (row.oaManifestHash === null || !isAddressEqual(row.guardian, legacyWalletOf(tenantId)))
    throw refusal("adoption_not_valid", 400);
  const issuedAt = input?.issuedAt;
  if (typeof issuedAt !== "string" || !CANONICAL_DECIMAL.test(issuedAt))
    throw refusal("adoption_not_valid", 400);

  const facts = await readAdoptionFacts(deps, row, frozen, agentId);
  const message = buildFactoryAdoption(row, {
    statement: facts.statement,
    agentId,
    agentKey: facts.agentKey,
    version: facts.version,
    implementation: facts.implementation,
    issuedAt: BigInt(issuedAt),
  });
  const { digest, signature } = await verifyFactoryAdoption({
    chainId: deps.deployment.chainId,
    factory: deps.deployment.factory,
    message,
    signature: input?.signature,
    nowSec,
    maxAgeSeconds: deps.adoptionMaxAgeSeconds,
    notBeforeSec: adoptionNotBefore(row, taken),
  });
  const adoption: NewAgreementAdoption = {
    legalBodyId: row.legalBodyId,
    manifestHash: message.operatingAgreementHash,
    textId: frozen.textId,
    textVersion: frozen.textVersion,
    guardian: message.guardian,
    // Inside the window checked above, so a safe integer of unix seconds.
    issuedAt: Number(message.issuedAt),
    signature,
    digest,
    adoptedAt: nowSec,
    statement: message.statement,
    guardianNoticeVersion,
    factory: {
      agentId: message.agentId.toString(),
      agentKey: message.agentKey,
      // The configured number, a positive safe integer (`LEGAL_BODY_START_VERSION`).
      startVersion: Number(message.version),
      implementation: message.implementation,
      // The delay the guardian signed: the order's, which the message took from its row.
      amendmentDelay: Number(message.amendmentDelay),
    },
  };
  return withKeyedLock(orderLockKey(row.legalBodyId), async () =>
    deps.transaction((): AdoptionResult => {
      const current = requireOwnedOrder(deps, tenantId, row.legalBodyId);
      if (current.bindingState !== "draft" || current.oaManifestHash !== row.oaManifestHash)
        throw refusal("order_closed", 409);
      return { adoptedAt: recordAdoption(deps, adoption, taken) };
    }),
  );
}
