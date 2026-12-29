import type { Address, Hex } from "viem";
import type { AccountId } from "../accounts/accountId";
import { assertRealHuman } from "../api/routes/worldId";
import { type GrantChangeNoticeChange, queueGrantChangeNotice } from "../email/grantChangeNotice";
import { ApiError } from "../errors";
import { opsLog } from "../observability/opsLog";
import {
  type CharterGrantChangeRow,
  type GrantChangeAct,
  GrantChangeConflict,
  type GrantChangeKind,
} from "../persistence/charterGrantChangeRepository";
import type { GuardianSigner } from "../persistence/guardianSigner";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import { readVerifiedAgreement } from "./agreement";
import {
  type Grant,
  type GrantLine,
  buildGrant,
  checkGrantChoices,
  grantAllowsNothing,
  grantEndedAt,
  narrowedEndProblem,
  utcDay,
} from "./grant";
import {
  type GrantChangeMessage,
  type GrantChangeSubject,
  type GrantChangeTypedDataWire,
  buildGrantNarrowingMessage,
  buildGrantRevocationMessage,
  grantChangeDigest,
  grantChangeTypedDataWire,
  storedGrantChangeMessage,
  verifyGrantChange,
} from "./grantChange";
import { type GrantView, toGrantView } from "./grantDoors";
import { compareGrantChoices } from "./grantNarrowing";
import {
  type StoredGrant,
  type StoredGrantVersion,
  grantOfferProblems,
  readOrderLineage,
} from "./orderGrant";
import {
  type LegalBodyOrderDeps,
  assertThisDeployment,
  potNotedOf,
  requireOwnedOrder,
  takeDoorTokens,
} from "./orders";
import { refusal } from "./sentences";

/**
 * THE GUARDIAN'S CHANGES OF A GRANT (section 5.8 of the Charter): the four doors by which the
 * Guardian of a legal body narrows or revokes its agent's grant, with one signature of the
 * Guardian Wallet. Two serve the typed data to sign and write nothing (`grantNarrowingMessage`,
 * `grantRevocationMessage`); two take the signed change and write it (`narrowGrant`,
 * `revokeGrant`). A change takes effect the second it is written: from then, every reader of the
 * grant reads it.
 *
 * Each door starts with the real-human check (a verified credential, never a waiver); the two
 * acting doors then take the tenant's bucket and the doors' budget (`takeDoorTokens`), as the
 * adoption door does, and the two message doors take none, as the adoption's message door takes
 * none. Then the tenant's order (the uniform 404 for unknown and not-yours) and this deployment
 * (409 `other_deployment`: a row of another factory or chain is read-only here). Then the note of
 * a completed change of the legal body's Guardian Wallet (`guardianChangeNoted`, written by the
 * reader of the factory's changes): once noted, 409 `guardian_wallet_changed` for good, a wallet
 * changed back included, since the Charter says this service then takes no further change. Then,
 * in this order, the same for a message door and its acting door:
 *  1. the order has a grant row (rows are written only for an agreement that takes a grant), else
 *     409 `grant_none`;
 *  2. the legal body was created (its row holds its address and the time it was created), else
 *     409 `legal_body_not_created`: before creation, the Guardian abandons the order and places
 *     another;
 *  3. the agreement reads back as frozen (else 500 `agreement_unreadable`) and takes a grant (else
 *     409 `grant_none`), and the grant's whole lineage checks, every change's signature included
 *     (`readOrderLineage`), else 500 `grant_unreadable` after its error line;
 *  4. the grant is not revoked, else 409 `grant_revoked`;
 *  5. a narrowing only: the grant's last day is not over by the server's clock, as the record
 *     reads `ended` (`grantEndedAt`), else 409 `grant_ended`; then the grant has fewer than
 *     `GRANT_VERSIONS_MAX` versions, else 409 `grant_versions_exhausted`. A revocation of an ended
 *     grant, or of a grant at the limit, is taken;
 *  6. a narrowing only, on the new choices (`narrowedGrant`): their shape, the product's offer,
 *     that they change something and widen nothing, and a changed end;
 *  7. the acting doors: the signature, then the transaction.
 * Once a post has written its change, and only then, the Guardian's recorded email address is told
 * of it (`tellGuardian`, the notice `grant_change_notice`), on every deployment with an email
 * system; the change does not wait for the email, and a notice that cannot be queued changes
 * nothing of the answer.
 * A change is taken in any state from the creation of the legal body on (deployed, linked, broken,
 * superseded, with or without the operator's revoked flag) and under any standing: section 5.8
 * says "at any time". The one exception is the noted change of Guardian Wallet above, read from the
 * database. No chain is read.
 *
 * The message is built by the server from the stored lineage, never taken from the client: the
 * legal body's contract, its public id and the Guardian from the row, the grant number, the version
 * changed and its digest from the grant's latest version, and, for a narrowing, the digest of the
 * next version built from the posted choices. The acting door builds it again from the stored
 * lineage and the posted time and choices, and checks the signature over that.
 *
 * A message names the version it changes, and a version is changed once, so a message is applied
 * once. A second post of a message already applied answers what the first post answered and writes
 * nothing, whatever the time window and whatever changed since (`appliedChange`), but for a noted
 * change of Guardian Wallet, which is read first: the post is then 409 `guardian_wallet_changed`.
 * Any other post of a message signed for a version already changed first meets steps 4 to 6
 * against the grant as it now stands, and is answered by the first of them that refuses; one that
 * passes them, inside its time window, is 409 `grant_changed_meanwhile`, whether the version
 * changed before the post was read (`signedForAnEarlierVersion`) or between that read and the
 * write (the repository's `GrantChangeConflict`).
 *
 * There is no tool for it: a change is the Guardian's own signature, by the wallet signed in to the
 * web app.
 */

/**
 * The most versions one grant can have. A grant at this many versions takes no further narrowing
 * (409 `grant_versions_exhausted`, step 5), and is still revoked. Every version stays in the public
 * answer and is checked again at every read, so the limit bounds what one Guardian can make a
 * public answer cost. The reader applies no limit: a lineage is never refused for its length.
 */
export const GRANT_VERSIONS_MAX = 50;

/** The narrowing message door's answer: the typed data; the time it was issued, as the decimal
 *  string the acting door takes back; the grant as it stands and as it would stand, so a page can
 *  show the two Schedule A texts side by side; and the lines the change narrows, in the order of
 *  `GRANT_LINES`. */
export interface GrantNarrowingMessageResult {
  typedData: GrantChangeTypedDataWire;
  issuedAt: string;
  from: GrantView;
  to: GrantView;
  narrower: GrantLine[];
}

/** The revocation message door's answer: the typed data, the time it was issued, and the grant as
 *  it stands. */
export interface GrantRevocationMessageResult {
  typedData: GrantChangeTypedDataWire;
  issuedAt: string;
  from: GrantView;
}

/** The narrowing door's answer: the grant as it now stands, and when the narrowing was written, in
 *  unix seconds. */
export interface GrantNarrowingResult {
  grant: GrantView;
  changedAt: number;
}

/** The revocation door's answer: when the revocation was written, in unix seconds. */
export interface GrantRevocationResult {
  revokedAt: number;
}

/** Hashes, addresses and signatures compared without regard to letter case. */
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A legal body that was created: its contract's address is known. */
type CreatedBody = LegalBodyRecord & { bodyAddress: Address };

/**
 * Steps 1 to 3, on the tenant's order: answers the body, created, its grant's lineage, read and
 * checked in full, and its frozen agreement as read back. Each refusal as the module's comment
 * lists it.
 */
async function changeableGrant(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
): Promise<{ body: CreatedBody; stored: StoredGrant; termsDoc: string }> {
  // 1. Grant rows are written only in the order's own transaction, for an agreement that takes a
  //    grant: no row, no grant.
  if (deps.grants.list(row.legalBodyId).length === 0) throw refusal("grant_none", 409);
  // 2.
  const { bodyAddress } = row;
  if (bodyAddress === null || row.deployedAt === null) throw refusal("legal_body_not_created", 409);
  // 3.
  const hash = row.oaManifestHash;
  if (hash === null) {
    // A legal body is created from its frozen agreement: a row without one was not made here.
    opsLog("legal_body_agreement_unverifiable", {
      level: "error",
      legalBodyId: row.legalBodyId,
      reason: "not_frozen",
    });
    throw refusal("agreement_unreadable", 500);
  }
  // A failure has already written its error line, naming the body and a fixed reason.
  const verified = readVerifiedAgreement(deps.docStore, row.legalBodyId, hash);
  if (verified === undefined) throw refusal("agreement_unreadable", 500);
  // As above: a lineage that does not check has written its error line.
  const stored = await readOrderLineage(deps, row, verified);
  if (stored === null) throw refusal("grant_none", 409);
  return { body: { ...row, bodyAddress }, stored, termsDoc: verified.termsDoc };
}

/** Step 4. */
function assertNotRevoked(stored: StoredGrant): void {
  if (stored.revocation !== null) throw refusal("grant_revoked", 409);
}

/** Step 5, at `nowSec`, by the rule the record reads `ended` with. */
function assertNotEnded(stored: StoredGrant, nowSec: number): void {
  if (grantEndedAt(stored.current.grant.value.choices, nowSec)) throw refusal("grant_ended", 409);
}

/** Step 5, then: a grant whose current version is numbered `GRANT_VERSIONS_MAX` or more takes no
 *  further narrowing. */
function assertVersionsLeft(stored: StoredGrant): void {
  if (stored.current.row.version >= GRANT_VERSIONS_MAX)
    throw refusal("grant_versions_exhausted", 409);
}

/**
 * Step 6: the grant `raw` would make as the next version of the grant as it stands, and the lines
 * it narrows. In this order:
 *  - the shape (`checkGrantChoices`), else 400 `grant_not_valid` with its problems, as the order
 *    answers them, but with no end rule: an end is read below;
 *  - choices that allow nothing, else 409 `grant_change_allows_nothing`: that is a revocation;
 *  - what the product offers (`grantOfferProblems`), else 400 `grant_not_valid`;
 *  - choices that are the grant as it stands, else 409 `grant_change_same`;
 *  - any wider line, else 409 `grant_change_not_narrower` with `{ wider }`, the wider lines in the
 *    order of `GRANT_LINES`: a change that widens in one respect and narrows in another is a
 *    widening as a whole;
 *  - a changed end is today (UTC) or a later day (`narrowedEndProblem`), else 400
 *    `grant_not_valid` with the end's problem. An end that does not change is never refused, past
 *    or not.
 * The grant is built as the next version of the same grant (`buildGrant`).
 */
function narrowedGrant(
  stored: StoredGrant,
  raw: unknown,
  nowMs: number,
): { grant: Grant; narrower: GrantLine[] } {
  const checked = checkGrantChoices(raw);
  if ("problems" in checked) throw refusal("grant_not_valid", 400, checked.problems);
  const after = checked.choices;
  if (grantAllowsNothing(after)) throw refusal("grant_change_allows_nothing", 409);
  const offer = grantOfferProblems(after);
  if (offer.length > 0) throw refusal("grant_not_valid", 400, offer);
  const before = stored.current.grant.value.choices;
  const { narrower, wider } = compareGrantChoices(before, after);
  if (narrower.length === 0 && wider.length === 0) throw refusal("grant_change_same", 409);
  if (wider.length > 0) throw refusal("grant_change_not_narrower", 409, { wider });
  if (after.endsOn !== before.endsOn) {
    const problem = narrowedEndProblem(after, utcDay(nowMs));
    if (problem !== null) throw refusal("grant_not_valid", 400, [problem]);
  }
  const { number, version } = stored.current.grant.value;
  return { grant: buildGrant(after, { number, version: version + 1 }), narrower };
}

/** What a change of `version` of the body's grant names but its time and the version it makes:
 *  the legal body's contract, its public id and the Guardian from the row, the grant, the version
 *  and its digest from the stored version. */
function subjectOf(body: CreatedBody, version: StoredGrantVersion): GrantChangeSubject {
  return {
    legalBody: body.bodyAddress,
    publicId: body.publicId,
    grantNumber: version.row.number,
    fromVersion: version.row.version,
    fromDigest: version.row.digest,
    guardian: body.guardian,
  };
}

/** No completed change of the legal body's Guardian Wallet is noted on its order, else 409
 *  `guardian_wallet_changed`: the note decides, whatever wallet the factory records now. */
function assertGuardianUnchanged(deps: LegalBodyOrderDeps, row: LegalBodyRecord): void {
  if (deps.repo.guardianChangeNoted(row.legalBodyId)) throw refusal("guardian_wallet_changed", 409);
}

/** The tenant's order of this deployment, for a message door: the real human first, no token;
 *  then no change of Guardian Wallet noted. */
function ownedForMessage(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
): LegalBodyRecord {
  assertRealHuman(deps.world, tenantId, deps.environment);
  const row = requireOwnedOrder(deps, tenantId, id);
  assertThisDeployment(deps, row);
  assertGuardianUnchanged(deps, row);
  return row;
}

/** The tenant's order of this deployment, for an acting door: the real human, then a token, before
 *  the order is read, so a probe of order ids spends tokens too; then no change of Guardian Wallet
 *  noted, before a post already applied is looked up. */
function ownedForChange(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
): LegalBodyRecord {
  assertRealHuman(deps.world, tenantId, deps.environment);
  takeDoorTokens(deps, tenantId);
  const row = requireOwnedOrder(deps, tenantId, id);
  assertThisDeployment(deps, row);
  assertGuardianUnchanged(deps, row);
  return row;
}

/** The typed data of `message` on this deployment, and its time as a decimal string. */
function served(
  deps: LegalBodyOrderDeps,
  message: GrantChangeMessage,
): { typedData: GrantChangeTypedDataWire; issuedAt: string } {
  return {
    typedData: grantChangeTypedDataWire(deps.deployment.chainId, deps.deployment.factory, message),
    issuedAt: message.issuedAt.toString(),
  };
}

/**
 * The typed data the Guardian signs to narrow the grant of its legal body into `input.grant`,
 * issued now by the server's clock, with the grant as it stands and as it would stand. Steps 1 to
 * 6. It writes nothing and takes no token.
 */
export async function grantNarrowingMessage(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
  input: { grant: unknown },
): Promise<GrantNarrowingMessageResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowSec = Math.floor(nowMs / 1000);
  const row = ownedForMessage(deps, tenantId, id);
  const { body, stored } = await changeableGrant(deps, row);
  assertNotRevoked(stored);
  assertNotEnded(stored, nowSec);
  assertVersionsLeft(stored);
  const { grant, narrower } = narrowedGrant(stored, input?.grant, nowMs);
  const message = buildGrantNarrowingMessage({
    ...subjectOf(body, stored.current),
    toDigest: grant.digest,
    issuedAt: BigInt(nowSec),
  });
  return {
    ...served(deps, message),
    from: toGrantView(stored.current.grant),
    to: toGrantView(grant),
    narrower,
  };
}

/**
 * The typed data the Guardian signs to revoke the grant of its legal body as it stands, issued now
 * by the server's clock, with the grant as it stands. Steps 1 to 4: an ended grant is revoked all
 * the same. It writes nothing and takes no token.
 */
export async function grantRevocationMessage(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
): Promise<GrantRevocationMessageResult> {
  const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
  const row = ownedForMessage(deps, tenantId, id);
  const { body, stored } = await changeableGrant(deps, row);
  assertNotRevoked(stored);
  const message = buildGrantRevocationMessage({
    ...subjectOf(body, stored.current),
    issuedAt: BigInt(nowSec),
  });
  return { ...served(deps, message), from: toGrantView(stored.current.grant) };
}

/** What an acting door is posted: the time the message was issued and the signature, and for a
 *  narrowing the choices. Read as the client sent them: each is checked where it is used. */
interface PostedChange {
  grant?: unknown;
  issuedAt: unknown;
  signature: unknown;
}

/** The grant `raw` makes as version `version` of grant `number`, or null when it makes none: a
 *  shape that is not a grant's, or choices that allow nothing. */
function postedGrantAt(raw: unknown, number: number, version: number): Grant | null {
  const checked = checkGrantChoices(raw);
  if ("problems" in checked || grantAllowsNothing(checked.choices)) return null;
  return buildGrant(checked.choices, { number, version });
}

/**
 * The stored change of `kind` that this post already applied, with the version it made (null for a
 * revocation), or null. A change of the lineage, read and checked in full at step 3, is the one
 * posted again when its stored signature is the posted one (in lower case) and the posted inputs
 * give its signed digest: its message is rebuilt from its row and the body
 * (`storedGrantChangeMessage`), with the posted time, which must be the stored time in canonical
 * decimal (the only spelling the acting door takes), and, for a narrowing, the digest of the posted
 * choices built as the version that change made. No time window: the change was taken when it was
 * first posted.
 */
function appliedChange(
  deps: LegalBodyOrderDeps,
  body: CreatedBody,
  stored: StoredGrant,
  kind: GrantChangeKind,
  input: PostedChange,
): { change: CharterGrantChangeRow; made: StoredGrantVersion | null } | null {
  if (typeof input.signature !== "string") return null;
  const candidates =
    kind === "narrowed"
      ? stored.versions.flatMap((made) =>
          made.change === null ? [] : [{ change: made.change, made }],
        )
      : stored.revocation === null
        ? []
        : [{ change: stored.revocation, made: null }];
  for (const candidate of candidates) {
    const { change } = candidate;
    if (!same(change.signature, input.signature) || input.issuedAt !== String(change.issuedAt))
      continue;
    const message = storedGrantChangeMessage(change, body);
    if (message === null) continue;
    let posted: GrantChangeMessage = message;
    if (message.kind === "narrowed") {
      const grant = postedGrantAt(input.grant, change.grantNumber, change.fromVersion + 1);
      if (grant === null) continue;
      posted = { ...message, toDigest: grant.digest };
    }
    const digest = grantChangeDigest(deps.deployment.chainId, deps.deployment.factory, posted);
    if (same(digest, change.signedDigest)) return candidate;
  }
  return null;
}

/**
 * Whether the posted signature is the Guardian's over the message of this kind for a version of the
 * grant that is no longer its latest: a message served before another change was written. Checked
 * only once the signature failed over the latest version; each earlier version's message is built
 * as the message door built it then, with the posted time and, for a narrowing, the posted choices
 * built as that version's next one (`toDigestAt`), and checked as the latest was
 * (`verifyGrantChange`).
 */
async function signedForAnEarlierVersion(
  deps: LegalBodyOrderDeps,
  body: CreatedBody,
  stored: StoredGrant,
  input: PostedChange,
  toDigestAt: ((version: number) => Hex) | null,
  nowSec: number,
): Promise<boolean> {
  for (const version of stored.versions.slice(0, -1)) {
    try {
      await verifyGrantChange({
        chainId: deps.deployment.chainId,
        factory: deps.deployment.factory,
        subject: subjectOf(body, version),
        toDigest: toDigestAt === null ? null : toDigestAt(version.row.version + 1),
        issuedAt: input.issuedAt as string,
        signature: input.signature as Hex,
        nowSec,
        maxAgeSec: deps.adoptionMaxAgeSeconds,
      });
      return true;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
    }
  }
  return false;
}

/**
 * Step 7, the signature: `verifyGrantChange` over the message rebuilt from the grant's latest
 * version, on this deployment's chain and factory and within its `adoptionMaxAgeSeconds`. A
 * signature that is not valid over it, but is the Guardian's over the same kind of message for an
 * earlier version, is 409 `grant_changed_meanwhile`. Answers the message, its digest and the signer
 * the check found.
 */
async function verifiedChange(
  deps: LegalBodyOrderDeps,
  body: CreatedBody,
  stored: StoredGrant,
  input: PostedChange,
  toDigestAt: ((version: number) => Hex) | null,
  nowSec: number,
): Promise<{ message: GrantChangeMessage; digest: Hex; signer: GuardianSigner }> {
  try {
    return await verifyGrantChange({
      chainId: deps.deployment.chainId,
      factory: deps.deployment.factory,
      subject: subjectOf(body, stored.current),
      toDigest: toDigestAt === null ? null : toDigestAt(stored.current.row.version + 1),
      issuedAt: input.issuedAt as string,
      signature: input.signature as Hex,
      nowSec,
      maxAgeSec: deps.adoptionMaxAgeSeconds,
    });
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.code === "grant_change_not_valid" &&
      (await signedForAnEarlierVersion(deps, body, stored, input, toDigestAt, nowSec))
    )
      throw refusal("grant_changed_meanwhile", 409);
    throw err;
  }
}

/**
 * The time a change is written at, in unix seconds: the server's clock read right before the
 * repository's write, with no wait between the two, never the clock the door read at its start
 * (which the signature's window is checked at). A change takes effect the second it is written, and
 * the public lookups replay an answer only if it was made in a later second than the body's last
 * change: with a time read before the door's waits, an answer made in between would be replayed
 * without the change. That rule holds with one API process, as the box runs (`replayable`,
 * routes/legalBodies.ts, says what a second process would need).
 */
function writeTime(deps: LegalBodyOrderDeps): number {
  return Math.floor((deps.now ?? Date.now)() / 1000);
}

/** The Guardian's signed act, as the repository writes it, written at `changedAt`. `signer` is the
 *  one `verifiedChange` found in the signature, never the Guardian the message names. */
function actOf(
  message: GrantChangeMessage,
  digest: Hex,
  signature: Hex,
  signer: GuardianSigner,
  changedAt: number,
): GrantChangeAct {
  return {
    grantNumber: message.grantNumber,
    fromVersion: message.fromVersion,
    fromDigest: message.fromDigest,
    guardian: message.guardian,
    signer,
    // Inside the window checked, so a safe integer of unix seconds.
    issuedAt: Number(message.issuedAt),
    signature,
    signedDigest: digest,
    statement: message.statement,
    changedAt,
  };
}

/**
 * The repository's write; a change written meanwhile (`GrantChangeConflict`) is answered by
 * `meanwhile`: the same message, written by a first post of it, is answered as that post was;
 * anything else is 409 `grant_changed_meanwhile`. Nothing of this post is written then.
 */
function written<T>(
  deps: LegalBodyOrderDeps,
  legalBodyId: string,
  kind: GrantChangeKind,
  digest: Hex,
  write: () => CharterGrantChangeRow,
  answer: (change: CharterGrantChangeRow) => T,
): { answer: T; wrote: boolean } {
  try {
    return { answer: answer(write()), wrote: true };
  } catch (err) {
    if (!(err instanceof GrantChangeConflict)) throw err;
    const first = deps.grantChanges.findBySignedDigest(legalBodyId, digest);
    if (first !== undefined && first.kind === kind) return { answer: answer(first), wrote: false };
    throw refusal("grant_changed_meanwhile", 409);
  }
}

/**
 * Tells the Guardian's recorded email address of the change this door has just written
 * (`queueGrantChangeNotice`), on every deployment with an email system, with the pot's paragraph
 * when the order's view would say a pot was noted (`potNotedOf`). Called only when this post wrote
 * the change. It never throws and the change never waits on it: the queue writes its own line for a
 * notice queued, skipped or failed.
 */
function tellGuardian(
  deps: LegalBodyOrderDeps,
  body: CreatedBody,
  termsDoc: string,
  change: GrantChangeNoticeChange,
): void {
  queueGrantChangeNotice(deps.grantSafety?.notice, {
    order: body,
    termsDoc,
    change,
    potNoted: () => potNotedOf(deps, body),
  });
}

/**
 * Narrows the grant of the tenant's legal body into `input.grant`, signed by the Guardian over the
 * message the narrowing message door served. The real human, a token, the tenant's order of this
 * deployment with no change of Guardian Wallet noted, steps 1 to 3; a post of a narrowing already
 * applied answers what it answered then (`appliedChange`), with nothing written; then steps 4 to 6,
 * the signature (step 7), and the repository's transaction, which writes the next version, the
 * change and the Guardian's note at once, at the server's clock read right before it
 * (`writeTime`); the signature's window is checked at the clock read when the post arrived.
 * Answers the grant as it now stands and when it changed, after one ops line and the notice to the
 * Guardian's recorded address (`tellGuardian`).
 */
export async function narrowGrant(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
  input: PostedChange,
): Promise<GrantNarrowingResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowSec = Math.floor(nowMs / 1000);
  const row = ownedForChange(deps, tenantId, id);
  const { body, stored, termsDoc } = await changeableGrant(deps, row);
  const applied = appliedChange(deps, body, stored, "narrowed", input);
  if (applied?.made)
    return { grant: toGrantView(applied.made.grant), changedAt: applied.change.changedAt };
  assertNotRevoked(stored);
  assertNotEnded(stored, nowSec);
  assertVersionsLeft(stored);
  const { grant } = narrowedGrant(stored, input?.grant, nowMs);
  const choices = grant.value.choices;
  const toDigestAt = (version: number) =>
    buildGrant(choices, { number: grant.value.number, version }).digest;
  const { message, digest, signer } = await verifiedChange(
    deps,
    body,
    stored,
    input,
    toDigestAt,
    nowSec,
  );
  // From here to the write nothing waits: the time read is the second the change is written.
  const act = actOf(message, digest, input.signature as Hex, signer, writeTime(deps));
  const { answer, wrote } = written(
    deps,
    body.legalBodyId,
    "narrowed",
    digest,
    () => deps.grantChanges.narrow(body.legalBodyId, grant, act),
    (change): GrantNarrowingResult => ({ grant: toGrantView(grant), changedAt: change.changedAt }),
  );
  if (wrote) {
    opsLog("legal_body_grant_narrowed", {
      legalBodyId: body.legalBodyId,
      grantNumber: act.grantNumber,
      fromVersion: act.fromVersion,
      toVersion: grant.value.version,
      fromDigest: act.fromDigest,
      toDigest: grant.digest,
    });
    tellGuardian(deps, body, termsDoc, {
      kind: "narrowed",
      grantNumber: act.grantNumber,
      fromVersion: act.fromVersion,
      changedAt: act.changedAt,
      grant,
    });
  }
  return answer;
}

/**
 * Revokes the grant of the tenant's legal body as it stands, signed by the Guardian over the
 * message the revocation message door served. As the narrowing, without steps 5 and 6: the real
 * human, a token, the tenant's order of this deployment with no change of Guardian Wallet noted,
 * steps 1 to 3; a post of the revocation already applied answers its time, with nothing written;
 * then step 4, the signature, and the repository's transaction, which writes the change and the
 * Guardian's note at once, at the server's clock read right before it (`writeTime`). Answers when
 * the grant was revoked, after one ops line and the notice to the Guardian's recorded address
 * (`tellGuardian`).
 */
export async function revokeGrant(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
  input: PostedChange,
): Promise<GrantRevocationResult> {
  const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
  const row = ownedForChange(deps, tenantId, id);
  const { body, stored, termsDoc } = await changeableGrant(deps, row);
  const applied = appliedChange(deps, body, stored, "revoked", input);
  if (applied !== null) return { revokedAt: applied.change.changedAt };
  assertNotRevoked(stored);
  const { message, digest, signer } = await verifiedChange(deps, body, stored, input, null, nowSec);
  // From here to the write nothing waits: the time read is the second the change is written.
  const act = actOf(message, digest, input.signature as Hex, signer, writeTime(deps));
  const { answer, wrote } = written(
    deps,
    body.legalBodyId,
    "revoked",
    digest,
    () => deps.grantChanges.revoke(body.legalBodyId, act),
    (change): GrantRevocationResult => ({ revokedAt: change.changedAt }),
  );
  if (wrote) {
    opsLog("legal_body_grant_revoked", {
      legalBodyId: body.legalBodyId,
      grantNumber: act.grantNumber,
      fromVersion: act.fromVersion,
      fromDigest: act.fromDigest,
    });
    tellGuardian(deps, body, termsDoc, {
      kind: "revoked",
      grantNumber: act.grantNumber,
      fromVersion: act.fromVersion,
      fromDigest: act.fromDigest,
      changedAt: act.changedAt,
    });
  }
  return answer;
}
