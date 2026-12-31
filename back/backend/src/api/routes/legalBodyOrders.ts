import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Hex } from "viem";
import { ZodError } from "zod";
import { callerOf } from "../../accounts/caller";
import { boundedLimiter } from "../../auth/boundedLimiter";
import type { AuthVars } from "../../auth/middleware";
import { AuthError } from "../../auth/siwe";
import { adoptAgreement, adoptionMessage, orderGuardianNotice } from "../../legalBody/adoption";
import { agreementNotice, readVerifiedAgreement } from "../../legalBody/agreement";
import { type BindingView, checkBinding, readBinding } from "../../legalBody/binding";
import { type GasSeedDeps, requestGasSeed } from "../../legalBody/gasSeed";
import {
  grantNarrowingMessage,
  grantRevocationMessage,
  narrowGrant,
  revokeGrant,
} from "../../legalBody/grantChangeDoors";
import { grantForm, orderGrant, previewGrant } from "../../legalBody/grantDoors";
import { presenceCheckStatus, requestPresenceCheck } from "../../legalBody/grantPresenceDoors";
import {
  GRANT_NOTICE_RETRY_AFTER_SECONDS,
  grantSafetyView,
} from "../../legalBody/grantSafetyDoors";
import type { ServedGuardianNotice } from "../../legalBody/guardianScope";
import { linkMessage, submitLinkAndCreate } from "../../legalBody/linkDoor";
import {
  type LegalBodyOrderDeps,
  abandonOrder,
  assertThisDeployment,
  createOrder,
  orderLockKey,
  orderViewFacts,
  requireOwnedOrder,
  takeDoorTokens,
  toOrderView,
} from "../../legalBody/orders";
import {
  type LegalBodyPotDeps,
  assertPotOffered,
  declarePot,
  orderPot,
  removePot,
} from "../../legalBody/pot";
import { resolveOrder } from "../../legalBody/resolver";
import { refusal, refusedLinkSentence } from "../../legalBody/sentences";
import type { LegalTextStatus } from "../../legalBody/texts/index";
import { adoptionStatementOfVersion } from "../../legalBody/texts/sets";
import {
  type LegalBodyTreasuryDeps,
  type TreasuryInput,
  declareTreasury,
  treasuryView,
} from "../../legalBody/treasury";
import { opsLog } from "../../observability/opsLog";
import { withKeyedLock } from "../../payments/keyedMutex";
import { screenAtDoor, withScreening } from "../../screening/screen";
import { ApiError, readJson, readOptionalJson } from "../errors";
import type { TokenBucket } from "./agentBook";
import { assertRealHuman } from "./worldId";

/**
 * THE LEGAL-BODY ORDER DOORS: a guardian orders a legal body for a company it declared and the
 * operator checked, and follows the order.
 *
 *  - `POST /legal-body-orders` with `{ companyId, grant? }` orders one: 201 with the order's view;
 *  - `GET /legal-body-orders/grant-form` serves what the form of a grant must hold on this
 *    deployment, or `{ takesGrant: false }` where its agreement takes none. It proposes no value;
 *  - `POST /legal-body-orders/grant-preview` with `{ grant }` serves the grant as the Charter would
 *    state it, numbered as an order placed now would number it, or the order's own refusal. It
 *    writes nothing;
 *  - `GET /legal-body-orders` lists the tenant's orders, newest first;
 *  - `GET /legal-body-orders/:id` reads one, as stored (no chain read);
 *  - `GET /legal-body-orders/:id/grant` reads the order's grant as it stands, checked against its
 *    frozen agreement, every narrowing and revocation the Guardian signed included:
 *    `{ grant, revokedAt, ended }`, `grant` the current version, `revokedAt` the revocation's time
 *    or null, and `ended` whether the current version's last day (UTC) is over at the server's
 *    clock (`grantEndedAt`), so a page never works out an end on its own clock. A revoked grant
 *    past its last day answers both. `grant` and `revokedAt` are null and `ended` false where that
 *    agreement takes none;
 *  - `GET /legal-body-orders/:id/agreement` serves the agreement the link will anchor, from the
 *    stored bytes, re-verified: the caller can check keccak256 of `manifest` against the hash its
 *    link signs, and the manifest's `terms.hash` against keccak256 of `termsDoc`. With it,
 *    `guardianNotice`: the Guardian's notice, the object `GET /legal-bodies/texts/guardian-notice`
 *    serves, where the deployment shows it before the adoption, else null (on production a draft
 *    notice is 503 `legal_text_not_approved`);
 *  - `POST /legal-body-orders/:id/abandon` closes a draft;
 *  - `POST /legal-body-orders/:id/adoption-message` with `{ agentId, guardianNoticeVersion? }`
 *    serves `{ typedData, issuedAt }`: the EIP-712 message, in the legal-body factory's own form
 *    (`LegalBodyAdoption`), by which the guardian adopts the draft's frozen agreement for that
 *    agent and the wallet the registry names for it, on the version of the legal body's code the
 *    deployment offers, dated by the chain's head (`legalBody/adoption.ts`). After the answers
 *    both adoption doors share (below), and before the chain is read, it answers 400
 *    `invalid_agent_id`, and, for an order adopted for another agent, 409
 *    `agent_differs_from_adoption`. Then it takes a token from the tenant's bucket and the doors'
 *    budget, as the link message door does: 429 `rate_limited` when either is empty, so a screen
 *    that asks again while the notice is pending costs none. Then, from the chain at one head, 422
 *    `identity_not_found` (as the link message door answers it), 409 `agent_wallet_required` and
 *    409 `start_version_not_offered`. A chain that cannot answer is the 503 `chain_unavailable`,
 *    with `Retry-After: 2` as at every door here; so is a head whose time the acting door would
 *    refuse (older than the deployment's window, more than a minute ahead of the server's clock,
 *    or before the second the order was placed or, where the presence check was required, the
 *    second it passed: the stage `head_time`), and where the notice was
 *    required, a head before the second it was sent is 409 `grant_notice_pending`, with
 *    `Retry-After: 5` as below. It writes nothing but the notice to the Guardian's recorded
 *    email address, which it queues where the order's grant needs one
 *    (`legalBody/grantSafetyDoors.ts`);
 *  - `POST /legal-body-orders/:id/adoption` with `{ agentId, issuedAt, signature,
 *    guardianNoticeVersion? }` builds that message again from the order, the agent, the time and
 *    the chain, and stores the guardian's signature of it, once: 200 with `{ adoptedAt }`. It
 *    takes its token first, after the real human (429 `rate_limited`). An order already adopted
 *    answers the stored time before anything is read, whatever is posted, as does one since
 *    reserved, deployed or linked; one of those of another deployment is 409 `other_deployment`,
 *    and one with no adoption stored 409 `order_closed`. After the answers both doors share, it
 *    answers, in this order, 400 `invalid_agent_id`; 400 `adoption_not_valid` for a time that is
 *    not a whole number of seconds in canonical decimal; from the chain at one head, the message
 *    door's 422 `identity_not_found`, 409 `agent_wallet_required`, 409
 *    `start_version_not_offered` and 503 `chain_unavailable`; then, over the message it builds
 *    again, 400 `adoption_stale` for a time older than the deployment's window, more than a
 *    minute ahead of the server's clock, or before the second the order was placed or, where the
 *    steps were required, the second the presence check passed or the notice was sent, and 400
 *    `adoption_not_valid` for a signature
 *    that is malformed, of another message or of another signer; and 409 `order_closed` for a
 *    draft abandoned meanwhile. Both link doors refuse 409 `agreement_not_adopted` until it is
 *    stored, and then hold the link to it: 409 `agent_differs_from_adoption`, `agent_key_changed`
 *    or `adoption_expired`. From the first second of the grant's last day (UTC), both adoption
 *    doors answer 409 `grant_ends_too_soon`, the acting door where it has no adoption stored to
 *    answer. Where the deployment shows the Guardian's notice, both adoption doors first take
 *    back the version the agreement's answer carried (409 `guardian_notice_required`, 409
 *    `guardian_notice_outdated`; on production a draft notice is
 *    503 `legal_text_not_approved`), and the adoption's row keeps it. Then, where the grant needs the
 *    steps, both answer the account's hold of the door checks (409 `request_under_review`, 403
 *    `request_not_served`); where the steps are required, they answer 409
 *    `guardian_email_missing` until an address is recorded, 409 `presence_required` until the
 *    Guardian passed a presence check of this grant in World App that no adoption used, and 409
 *    `presence_expired` once it passed more than 900 seconds ago, 409 `grant_notice_pending` with
 *    `Retry-After: 5` until the provider took the notice, and 409 `grant_notice_failed` when it
 *    failed for good. The acting door takes no `issuedAt` before the second the check passed or
 *    the notice was sent (400 `adoption_stale`), and marks the check used with the adoption;
 *  - `GET /legal-body-orders/:id/grant-safety` reads the steps before the draft's grant is served
 *    for signature, as they stand: `{ needed, presence, notice, ready }` (`grantSafetyView`). It
 *    writes nothing, never names the address, and takes no token;
 *  - `POST /legal-body-orders/:id/presence` with `{ guardianNoticeVersion? }`, or no body, opens
 *    the presence check of the draft's grant with World, in World App: 200 with
 *    `{ checkId, connectorURI, expiresAt, admitted }`, the link World App opens and the check's
 *    end, `admitted` false. For an account Novi Corpus admits without World ID it passes the check
 *    at once, with no World App: `connectorURI` null, `admitted` true. While the order's check is
 *    open, it answers that same check. An order with no grant to sign, or
 *    adopted, is 409 `presence_not_needed`; a Guardian whose World ID check holds no session, 409
 *    `presence_not_enrolled`; World not reachable, 503 `presence_unavailable`. Where the notice to
 *    the recorded address is required, it queues the notice first, as the adoption doors do
 *    (`legalBody/grantPresenceDoors.ts`);
 *  - `GET /legal-body-orders/:id/presence/:checkId` reads that check, settled once World answered:
 *    `{ status, code, message, passedAt, validUntil }`, `status` one of pending, passed, failed and
 *    expired, `message` the sentence of a failed check's `code`. It takes no token;
 *  - `POST /legal-body-orders/:id/grant/narrowing-message` with `{ grant }` serves
 *    `{ typedData, issuedAt, from, to, narrower }`: the EIP-712 message by which the Guardian of a
 *    created legal body narrows its grant into those choices (section 5.8 of the Charter), issued
 *    on the server's clock, the grant as it stands and as it would stand, and the lines narrowed.
 *    It writes nothing. A change that widens any line, or changes nothing, is refused;
 *  - `POST /legal-body-orders/:id/grant/narrowing` with `{ grant, issuedAt, signature }` writes
 *    the Guardian's signed narrowing at once, as the grant's next version: 200 with
 *    `{ grant, changedAt }`;
 *  - `POST /legal-body-orders/:id/grant/revocation-message` serves `{ typedData, issuedAt, from }`:
 *    the EIP-712 message by which the Guardian revokes the grant as it stands. It writes nothing;
 *  - `POST /legal-body-orders/:id/grant/revocation` with `{ issuedAt, signature }` writes the
 *    Guardian's signed revocation at once: 200 with `{ revokedAt }`. A change already applied,
 *    posted again to its door as it was first posted, answers what it answered then and writes
 *    nothing, past its time window too; a message signed for a version another change replaced
 *    is 409 `grant_changed_meanwhile` once it passes the checks made against the grant as it now
 *    stands, inside its time window. On an order whose agreement takes no grant, the four answer
 *    409 `grant_none`;
 *  - `POST /legal-body-orders/:id/link-message` with `{ agentId, ttlSeconds? }` serves the EIP-712
 *    message the identity's owner signs, and writes nothing;
 *  - `POST /legal-body-orders/:id/link` with `{ message, signature }` accepts the signed link and
 *    has the body created: 200 with the order once it is `deployed` or `linked`, 202 while it is
 *    `reserved` (the create is on its way, or waits for the resolver after a fault or a cap, and
 *    is settled from the chain), 422 with `{ code, message, detail, order }` for a refusal of the
 *    link (before the reserve the draft is kept; after it the order is `lapsed`, and the message
 *    says so). Every refusal of the link is that 422, `adoption_expired` and
 *    `adoption_already_used` included, though the doors' hold of the link to the adoption throws
 *    `adoption_expired` as a 409: the screen reads a link refusal, and the order it carries, only
 *    on a 422. A 429 or a 503 comes only before the reserve, and means that nothing changed;
 *  - `GET /legal-body-orders/:id/binding` reads the order's binding as stored (no chain read): its
 *    state, its identity and body, and the pointer the identity's owner should write, as an intent
 *    that names the action, the identity, the body and the chain. Never calldata: the caller
 *    encodes the metadata write itself, from a pinned ABI;
 *  - `POST /legal-body-orders/:id/binding/refresh` reads it again from the chain, under the
 *    order's lock: one resolver pass for a `reserved` order, one binding check for any other, and
 *    the same view as the read. A chain that could not answer is a 503 `chain_unavailable`, with
 *    `Retry-After: 2`, and no state moved;
 *  - `POST /legal-body-orders/:id/gas-seed` sends the identity's owner of a `deployed` order a
 *    small native amount to pay for its pointer transaction with, once per tenant, ever: 200 with
 *    `{ status: "sent", txHash }`. Mounted where the deployment wires it; while its amount is 0 it
 *    answers 409 `gas_seed_disabled`;
 *  - `POST /legal-body-orders/:id/treasury` with `{ address, provider, providerName?,
 *    limitsReadableAt?, registryTxHash? }` records the treasury of record of a `linked` body: the
 *    wallet its agent pays from, once the registry shows it as the agent's wallet. 200 with the
 *    block the lookups serve (`TreasuryBlock`). Mounted where the deployment wires the record;
 *  - `POST /legal-body-orders/:id/pot` with `{ address, saltNonce, ceilingUnits, agentWallet,
 *    declarationVersion }` notes the company's pot of a `linked` body before its setup transaction,
 *    once the server has recomputed its address from those birth details: 200 with its view
 *    (`OrderPotView`). `GET /legal-body-orders/:id/pot` reads it: `{ pot }`, null before any note.
 *    `POST /legal-body-orders/:id/pot/off-record` takes it off the public record, the pot itself
 *    untouched: 200 with its view, `onRecord` false. All three mounted where the deployment wires
 *    the pot; while its contracts are not verified, the note answers 409 `pot_not_offered` before
 *    anything is read and without spending a token, while the read answers the notes as before
 *    (Ruling R27: it reads no chain) and the pot is taken off the record all the same (Ruling R15
 *    a: a guardian may always withdraw a claim).
 *
 * Every rule lives in the domain (`legalBody/orders.ts`, `legalBody/grantDoors.ts`,
 * `legalBody/adoption.ts`, `legalBody/grantSafetyDoors.ts`, `legalBody/grantPresenceDoors.ts`,
 * `legalBody/grantChangeDoors.ts`, `legalBody/linkDoor.ts`, `legalBody/resolver.ts`,
 * `legalBody/binding.ts`, `legalBody/gasSeed.ts`, `legalBody/treasury.ts`, `legalBody/pot.ts`);
 * these handlers decide only what is a well-formed request, the refresh which of the domain's two
 * passes to run, and the `Retry-After` of a refusal a caller simply asks again (`orderDoor`).
 * Every door starts with the real-human check (a verified credential, never a waiver), the reads
 * included; the domain functions of the order door, the three grant doors, the two adoption doors
 * and the view of their steps, the presence check's two doors, the four doors of a grant's
 * changes, the two link doors and the binding door (`readBinding`, which the `get_binding` tool
 * calls too) make that check first themselves.
 * The exceptions are the gas seed and the pot's note door: while either is off, it answers before
 * that check, reading nothing and spending no token; on, `requestGasSeed` makes the check first,
 * and the note door makes it right after the off check. The pot's read and its off-record door
 * take no flag (Rulings R27 and R15 a) and make the check first.
 * Mounted under their own session protection, and only where the deployment wires the feature.
 *
 * Every door here answers through `orderDoor`. Its 503 `chain_unavailable`, whatever the cause (a
 * node that could not be read, a head outside the times the door takes, a head still before the
 * order's second), carries `Retry-After: 2`; the adoption doors' 409 `grant_notice_pending`
 * carries `Retry-After: 5`; no other refusal carries one.
 *
 * An error a door did not choose never reaches the caller as it was thrown: anything but an
 * `ApiError` or a `ZodError` answers 500 `internal_error` with a fixed sentence, after one line
 * that names the door and the error's NAME. The app's own handler would render the message of any
 * error carrying a numeric `status`, and a transport error carries the node's status and its URL.
 */

/** The largest body a JSON door reads, in bytes. An order is a few dozen. */
export const LEGAL_BODY_DOOR_MAX_BODY_BYTES = 8 * 1024;

/** The agreement door's answer: the stored terms and manifest, the hash the link signs, the id,
 *  version and status of the terms' wording, the notice they state and the words of their
 *  adoption, and the Guardian's notice the adoption doors take back the version of. */
export interface LegalBodyAgreementAnswer {
  termsDoc: string;
  manifest: string;
  manifestHash: Hex;
  textId: string;
  textVersion: string;
  textStatus: LegalTextStatus;
  /** The notice the stored terms state before their first section, word for word, or null. */
  notice: string | null;
  /** The words the adoption of this agreement is signed with, or null: adopted by its fields alone. */
  adoptionStatement: string | null;
  /** The Guardian's notice, as the notice's public door serves it, where this deployment shows it
   *  before the adoption; else null. Both adoption doors take back its `version`. It is not
   *  `notice`, which is the agreement's own first line. */
  guardianNotice: ServedGuardianNotice | null;
}

/** The most keys one of the doors' bucket maps holds before it forgets the least recently used. */
export const DOOR_BUCKET_MAX_KEYS = 10_000;

/**
 * One token bucket per key, made on first use, for the doors' per-tenant and per-identity
 * throttles: `boundedLimiter` (src/auth/boundedLimiter.ts) with the doors' bound. At most
 * `maxKeys` buckets are held: the least recently used is forgotten first, and a forgotten key
 * starts again with a full bucket. That costs a caller at most one more burst, and keeps the memory
 * bounded whatever keys callers bring.
 */
export function bucketsByKey(
  capacity: number,
  refillPerSecond: number,
  maxKeys: number = DOOR_BUCKET_MAX_KEYS,
): (key: string) => TokenBucket {
  return boundedLimiter(capacity, refillPerSecond, maxKeys);
}

/** The one line of a legal body's door that failed for a reason it did not choose, and its answer. */
function legalBodyDoorFailed(name: string, err: unknown): ApiError {
  opsLog("legal_body_door_failed", {
    level: "error",
    door: name,
    errorName: err instanceof Error ? err.name : "not_an_error",
  });
  return refusal("internal_error", 500);
}

/** The door's answer, or the 500 `internal_error` for anything it did not choose: `failed` writes
 *  the line and gives that answer. The address's doors (`guardianEmail.ts`) answer through it too,
 *  and the founder doors (`founder.ts`) with a line of their own. */
export async function door<T>(
  name: string,
  run: () => T | Promise<T>,
  failed: (name: string, err: unknown) => ApiError = legalBodyDoorFailed,
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ApiError || err instanceof ZodError || err instanceof AuthError) throw err;
    throw failed(name, err);
  }
}

/** How many seconds a 503 `chain_unavailable` tells the caller to wait, in `Retry-After`, before
 *  it asks again: a block comes about twice a second, and a node that failed to answer is asked
 *  again after a short wait. */
export const CHAIN_UNAVAILABLE_RETRY_AFTER_SECONDS = 2;

/** The refusals a caller simply asks again, and the seconds `Retry-After` tells it to wait: a
 *  chain that gave no usable answer, whatever the cause, and a notice still on its way (409
 *  `grant_notice_pending`, which only the adoption doors answer). */
const RETRY_AFTER_SECONDS: ReadonlyMap<string, number> = new Map([
  ["chain_unavailable", CHAIN_UNAVAILABLE_RETRY_AFTER_SECONDS],
  ["grant_notice_pending", GRANT_NOTICE_RETRY_AFTER_SECONDS],
]);

/** A door of these routes: its answer, as `door` gives it, and for a refusal of
 *  {RETRY_AFTER_SECONDS}, when to ask again, in `Retry-After`. */
async function orderDoor<T>(c: Context, name: string, run: () => T | Promise<T>): Promise<T> {
  try {
    return await door(name, run);
  } catch (err) {
    const seconds = err instanceof ApiError ? RETRY_AFTER_SECONDS.get(err.code) : undefined;
    if (seconds !== undefined) c.header("Retry-After", String(seconds));
    throw err;
  }
}

export function mountLegalBodyOrderRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: LegalBodyOrderDeps,
  gasSeed?: GasSeedDeps,
  treasury?: LegalBodyTreasuryDeps,
  pot?: LegalBodyPotDeps,
): void {
  // On every POST door, the abandon and refresh doors included: they read no body, and still
  // bound what a caller may send them. A declared length over the limit is refused before a byte
  // is read.
  const limit = bodyLimit({
    maxSize: LEGAL_BODY_DOOR_MAX_BODY_BYTES,
    onError: () => {
      throw refusal("payload_too_large", 413);
    },
  });

  /** The tenant, once it has passed the real-human check. */
  const realHuman = (tenantId: AuthVars["tenantId"]) => {
    assertRealHuman(deps.world, tenantId, deps.environment);
    return tenantId;
  };

  app.post("/legal-body-orders", limit, (c) =>
    orderDoor(c, "order", async () => {
      const body = await readJson(c);
      // `createOrder` checks the access list first, then the real human, and reads anything but a
      // string `companyId` as an id no company holds: the same 404 as an id that is not the
      // tenant's. Any value under `grant` is held to the agreement this deployment serves:
      // refused where it takes none.
      // Through the door checks' two passes (`withScreening`): a wallet or a name with no verdict
      // younger than a day is asked about, then the order runs again.
      const caller = callerOf(c);
      const view = await withScreening(deps.screening, caller.accountId, () =>
        createOrder(deps, caller, body as { companyId: string; grant?: unknown }),
      );
      return c.json(view, 201);
    }),
  );

  // The two static paths of the grant doors are registered before `GET /legal-body-orders/:id`:
  // the router tries routes in the order they were added, so registered after it, `grant-form`
  // would be read as an order's id and answered the read door's 404. Each grant door checks the
  // real human first itself, writes nothing, and takes no token.
  app.get("/legal-body-orders/grant-form", (c) =>
    orderDoor(c, "grant_form", () => c.json(grantForm(deps, c.get("tenantId")))),
  );

  app.post("/legal-body-orders/grant-preview", limit, (c) =>
    orderDoor(c, "grant_preview", async () => {
      const body = (await readJson(c)) as { grant?: unknown } | null;
      return c.json(previewGrant(deps, c.get("tenantId"), { grant: body?.grant }));
    }),
  );

  app.get("/legal-body-orders", (c) =>
    orderDoor(c, "list", () => {
      const tenantId = realHuman(c.get("tenantId"));
      // Each row's facts take at most three reads of its events and one of its declaration.
      return c.json({
        orders: deps.repo
          .listByTenant(tenantId)
          .map((row) => toOrderView(row, orderViewFacts(deps, row))),
      });
    }),
  );

  app.get("/legal-body-orders/:id", (c) =>
    orderDoor(c, "read", () => {
      const tenantId = realHuman(c.get("tenantId"));
      const row = requireOwnedOrder(deps, tenantId, c.req.param("id"));
      return c.json(toOrderView(row, orderViewFacts(deps, row)));
    }),
  );

  app.get("/legal-body-orders/:id/agreement", (c) =>
    orderDoor(c, "agreement", () => {
      const tenantId = realHuman(c.get("tenantId"));
      const row = requireOwnedOrder(deps, tenantId, c.req.param("id"));
      const hash = row.oaManifestHash;
      if (hash === null) {
        // Every order is born with its agreement frozen, so a row without one was not made here.
        opsLog("legal_body_agreement_unverifiable", {
          level: "error",
          legalBodyId: row.legalBodyId,
          reason: "not_frozen",
        });
        throw refusal("agreement_unreadable", 500);
      }
      // Re-verified on every read: the manifest against the frozen hash, the terms against the
      // manifest. A failure has already written its error line.
      const verified = readVerifiedAgreement(deps.docStore, row.legalBodyId, hash);
      if (verified === undefined) throw refusal("agreement_unreadable", 500);
      const answer: LegalBodyAgreementAnswer = {
        termsDoc: verified.termsDoc,
        manifest: verified.manifest,
        manifestHash: hash,
        textId: verified.terms.textId,
        textVersion: verified.terms.textVersion,
        textStatus: verified.terms.textStatus,
        // Read from the stored terms and their version, so both belong to the text the order was
        // frozen with, whatever this deployment serves now.
        notice: agreementNotice(verified.termsDoc),
        adoptionStatement: adoptionStatementOfVersion(verified.terms.textVersion),
        // This deployment's, as the public door shows it: the screen shows its text and posts its
        // version back to both adoption doors.
        guardianNotice: orderGuardianNotice(deps),
      };
      return c.json(answer);
    }),
  );

  app.get("/legal-body-orders/:id/grant", (c) =>
    orderDoor(c, "order_grant", async () =>
      c.json(await orderGrant(deps, c.get("tenantId"), c.req.param("id"))),
    ),
  );

  app.post("/legal-body-orders/:id/abandon", limit, (c) =>
    orderDoor(c, "abandon", async () => {
      const tenantId = realHuman(c.get("tenantId"));
      return c.json(await abandonOrder(deps, tenantId, c.req.param("id")));
    }),
  );

  // Both adoption doors check the real human first themselves. Each reads anything but the fields
  // it defines as missing: a missing agentId is `invalid_agent_id`, a missing time or signature
  // `adoption_not_valid`, and where the deployment shows the Guardian's notice, a missing version
  // `guardian_notice_required`. The message door reads an absent body as one with no field, so it
  // answers the rule that comes first (the draft rule, the notice, then the agent).
  app.post("/legal-body-orders/:id/adoption-message", limit, (c) =>
    orderDoor(c, "adoption_message", async () => {
      const body = (await readOptionalJson(c)) as {
        agentId?: unknown;
        guardianNoticeVersion?: unknown;
      } | null;
      return c.json(
        await adoptionMessage(deps, c.get("tenantId"), c.req.param("id"), {
          agentId: body?.agentId,
          guardianNoticeVersion: body?.guardianNoticeVersion,
        }),
      );
    }),
  );

  app.post("/legal-body-orders/:id/adoption", limit, (c) =>
    orderDoor(c, "adoption", async () => {
      const body = (await readJson(c)) as {
        agentId?: unknown;
        issuedAt?: unknown;
        signature?: unknown;
        guardianNoticeVersion?: unknown;
      } | null;
      return c.json(
        await adoptAgreement(deps, c.get("tenantId"), c.req.param("id"), {
          agentId: body?.agentId,
          issuedAt: body?.issuedAt,
          signature: body?.signature,
          guardianNoticeVersion: body?.guardianNoticeVersion,
        }),
      );
    }),
  );

  // The view of the steps before the draft's grant is served for signature checks the real human
  // first itself, writes nothing and takes no token, as the order's own read takes none.
  app.get("/legal-body-orders/:id/grant-safety", (c) =>
    orderDoor(c, "grant_safety", () =>
      c.json(grantSafetyView(deps, c.get("tenantId"), c.req.param("id"))),
    ),
  );

  // The presence check's two doors check the real human first themselves. The request door reads
  // anything but the version of the Guardian's notice, and its body may be absent (a screen that
  // shows no notice posts none). The status door takes no token: the screen asks every few seconds.
  app.post("/legal-body-orders/:id/presence", limit, (c) =>
    orderDoor(c, "grant_presence", async () => {
      const body = (await readOptionalJson(c)) as { guardianNoticeVersion?: unknown } | null;
      return c.json(
        await requestPresenceCheck(deps, c.get("tenantId"), c.req.param("id"), {
          guardianNoticeVersion: body?.guardianNoticeVersion,
        }),
      );
    }),
  );

  app.get("/legal-body-orders/:id/presence/:checkId", (c) =>
    orderDoor(c, "grant_presence_status", async () =>
      c.json(
        await presenceCheckStatus(
          deps,
          c.get("tenantId"),
          c.req.param("id"),
          c.req.param("checkId"),
        ),
      ),
    ),
  );

  // The four doors of the Guardian's changes of a grant check the real human first themselves; the
  // two message doors take no token, the two acting doors take one. Each reads anything but the
  // fields it defines as missing, and each field is then refused by its own rule. The revocation
  // message door reads no body.
  app.post("/legal-body-orders/:id/grant/narrowing-message", limit, (c) =>
    orderDoor(c, "grant_narrowing_message", async () => {
      const body = (await readJson(c)) as { grant?: unknown } | null;
      return c.json(
        await grantNarrowingMessage(deps, c.get("tenantId"), c.req.param("id"), {
          grant: body?.grant,
        }),
      );
    }),
  );

  app.post("/legal-body-orders/:id/grant/narrowing", limit, (c) =>
    orderDoor(c, "grant_narrowing", async () => {
      const body = (await readJson(c)) as {
        grant?: unknown;
        issuedAt?: unknown;
        signature?: unknown;
      } | null;
      return c.json(
        await narrowGrant(deps, c.get("tenantId"), c.req.param("id"), {
          grant: body?.grant,
          issuedAt: body?.issuedAt,
          signature: body?.signature,
        }),
      );
    }),
  );

  app.post("/legal-body-orders/:id/grant/revocation-message", limit, (c) =>
    orderDoor(c, "grant_revocation_message", async () =>
      c.json(await grantRevocationMessage(deps, c.get("tenantId"), c.req.param("id"))),
    ),
  );

  app.post("/legal-body-orders/:id/grant/revocation", limit, (c) =>
    orderDoor(c, "grant_revocation", async () => {
      const body = (await readJson(c)) as { issuedAt?: unknown; signature?: unknown } | null;
      return c.json(
        await revokeGrant(deps, c.get("tenantId"), c.req.param("id"), {
          issuedAt: body?.issuedAt,
          signature: body?.signature,
        }),
      );
    }),
  );

  // Both link doors check the real human first themselves, and read anything but the fields they
  // define as missing: each field is then refused by its own rule.
  app.post("/legal-body-orders/:id/link-message", limit, (c) =>
    orderDoor(c, "link_message", async () => {
      const body = (await readJson(c)) as { agentId?: unknown; ttlSeconds?: unknown } | null;
      return c.json(
        await linkMessage(deps, c.get("tenantId"), c.req.param("id"), {
          agentId: body?.agentId as string,
          ttlSeconds: body?.ttlSeconds as number | undefined,
        }),
      );
    }),
  );

  app.post("/legal-body-orders/:id/link", limit, (c) =>
    orderDoor(c, "link", async () => {
      const body = (await readJson(c)) as { message?: unknown; signature?: unknown } | null;
      const result = await submitLinkAndCreate(deps, c.get("tenantId"), c.req.param("id"), {
        message: body?.message,
        signature: body?.signature as Hex,
      });
      // Every refusal of the link is a 422, whatever its code: the screen reads a link refusal,
      // and the order it carries, only on a 422. That is this door's contract with it.
      if (result.status === "refused")
        return c.json(
          {
            code: result.code,
            message: refusedLinkSentence(result.code, result.order),
            detail: result.detail,
            order: result.order,
          },
          422,
        );
      return c.json(result.order, result.status === "reserved" ? 202 : 200);
    }),
  );

  // `readBinding` makes the real-human check first itself.
  app.get("/legal-body-orders/:id/binding", (c) =>
    orderDoor(c, "binding", () => c.json(readBinding(deps, c.get("tenantId"), c.req.param("id")))),
  );

  app.post("/legal-body-orders/:id/binding/refresh", limit, (c) =>
    orderDoor(c, "binding_refresh", async () => {
      const tenantId = realHuman(c.get("tenantId"));
      takeDoorTokens(deps, tenantId);
      return c.json(await refreshBinding(deps, tenantId, c.req.param("id")));
    }),
  );

  // `requestGasSeed` makes every check itself, the off check first. It reads no body.
  if (gasSeed)
    app.post("/legal-body-orders/:id/gas-seed", limit, (c) =>
      orderDoor(c, "gas_seed", async () =>
        c.json(await requestGasSeed(gasSeed, c.get("tenantId"), c.req.param("id"))),
      ),
    );

  // The treasury of record reads the registry, so it takes a token as the link doors do: after
  // the real-human check and before the order is read, so a probe of order ids spends tokens too.
  // A row of another factory or chain is read-only here. `declareTreasury` reads the order again
  // and makes every other check itself, the body's fields included: any field it does not define
  // is refused. It is handed the door checks on the tenant's account (`screenAtDoor`), which it
  // runs on the declared address before it writes.
  if (treasury)
    app.post("/legal-body-orders/:id/treasury", limit, (c) =>
      orderDoor(c, "treasury", async () => {
        const body = await readJson(c);
        const tenantId = realHuman(c.get("tenantId"));
        takeDoorTokens(deps, tenantId);
        const row = requireOwnedOrder(deps, tenantId, c.req.param("id"));
        assertThisDeployment(deps, row);
        const declared = await declareTreasury(
          {
            repo: treasury.repo,
            registry: treasury.registry,
            bodies: deps.repo,
            now: deps.now ?? Date.now,
          },
          tenantId,
          row.legalBodyId,
          body as TreasuryInput,
          (subjects) => screenAtDoor(deps.screening, deps.environment, tenantId, subjects),
        );
        return c.json(treasuryView(declared));
      }),
    );

  // The company's pot. While its contracts are not verified, the note answers `pot_not_offered`
  // first, reading nothing and spending no token; the read answers the body's notes all the same
  // (Ruling R27: no chain is read, and the guardian's page needs it to take a pot on the record off
  // it), as the off-record door below takes no flag (Ruling R15 a). The note reads the registry
  // and the chain, so it takes a token as the treasury door does: after the real-human check and
  // before the order is read. A row of another factory or chain is read-only here, but for taking
  // its pot off the record. `declarePot` reads the order again and makes every other check
  // itself, the body's fields included, and runs the door checks it is handed on the tenant's
  // account (`screenAtDoor`) before it writes a note. The read takes no token, as the order's own
  // read takes none.
  if (pot) {
    app.post("/legal-body-orders/:id/pot", limit, (c) =>
      orderDoor(c, "pot", async () => {
        assertPotOffered(pot);
        const body = await readJson(c);
        const tenantId = realHuman(c.get("tenantId"));
        takeDoorTokens(deps, tenantId);
        const row = requireOwnedOrder(deps, tenantId, c.req.param("id"));
        assertThisDeployment(deps, row);
        return c.json(
          await declarePot(pot, tenantId, row.legalBodyId, body, (subjects) =>
            screenAtDoor(deps.screening, deps.environment, tenantId, subjects),
          ),
        );
      }),
    );
    app.get("/legal-body-orders/:id/pot", (c) =>
      orderDoor(c, "pot_read", () => {
        const tenantId = realHuman(c.get("tenantId"));
        return c.json(orderPot(pot, tenantId, c.req.param("id")));
      }),
    );
    // Taking the pot off the record reads no body and no chain, so it takes no token, as the
    // abandon door takes none; each note it writes follows a note the note door wrote. Any row of
    // the tenant's, of any state or deployment, whether the pot is offered or not (Ruling R15 a).
    // Unlike the abandon door, no deployment check and no flag: a guardian may always withdraw a
    // claim.
    app.post("/legal-body-orders/:id/pot/off-record", limit, (c) =>
      orderDoor(c, "pot_off_record", () => {
        const tenantId = realHuman(c.get("tenantId"));
        const row = requireOwnedOrder(deps, tenantId, c.req.param("id"));
        return c.json(removePot(pot, tenantId, row.legalBodyId));
      }),
    );
  }
}

/**
 * One refresh of the tenant's order, under the order's lock, the one the sweeper takes: one
 * resolver pass for a `reserved` order, one binding check for any other (a row with no body is
 * answered without a chain call), then the view of the row as that pass left it. Both passes
 * answer `unknown` when the chain could not answer, having moved nothing but the row's schedule:
 * that is the 503 `chain_unavailable`. A row of another factory or chain is read-only here: 409
 * `other_deployment`, with no chain call.
 */
async function refreshBinding(
  deps: LegalBodyOrderDeps,
  tenantId: AuthVars["tenantId"],
  id: string,
): Promise<BindingView> {
  // Read once before the lock: an id that is not the tenant's order never gets a lock of its own.
  const owned = requireOwnedOrder(deps, tenantId, id);
  const orderId = owned.legalBodyId;
  return withKeyedLock(orderLockKey(orderId), async () => {
    const row = requireOwnedOrder(deps, tenantId, orderId);
    assertThisDeployment(deps, row);
    const outcome =
      row.bindingState === "reserved"
        ? await resolveOrder(deps, orderId)
        : await checkBinding(deps, orderId);
    if (outcome === "unknown") throw refusal("chain_unavailable", 503);
    return readBinding(deps, tenantId, orderId);
  });
}
