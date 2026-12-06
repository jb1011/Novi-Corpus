import type { Hex } from "viem";
import { opsLog } from "../observability/opsLog";
import { withKeyedLock } from "../payments/keyedMutex";
import type {
  GrantNoticeLink,
  GrantNoticeLinkKind,
  GrantNoticeLinkRepository,
} from "../persistence/grantNoticeLinkRepository";
import {
  type AbandonReason,
  type LegalBodyRecord,
  isDraftExpired,
} from "../persistence/legalBodyRepository";
import { agreementCompanyName, readVerifiedAgreement } from "./agreement";
import type { Grant } from "./grant";
import { type StoredGrant, readOrderLineage } from "./orderGrant";
import { type LegalBodyOrderDeps, abandonDraft, orderLockKey } from "./orders";
import { refusal } from "./sentences";

/**
 * THE LINK IN A NOTICE TO THE GUARDIAN'S RECORDED EMAIL ADDRESS: what the page the link opens
 * (`<PUBLIC_APP_URL>/legal-body/notice#t=<token>`) may read and do with the token alone. The doors
 * are public (`api/routes/legalBodyNotices.ts`): the token, which only the email holds, is the one
 * thing they take, and the database keeps its SHA-256 only (`grant_notice_links`).
 *
 *  - `readGrantNotice`: where the request or the change stands (`GrantNoticeView`);
 *  - `cancelGrantRequest`: a notice of kind `signature` cancels its request while the order is a
 *    draft, adopted or not (`waiting`, `adopted`): under the order's lock, the draft is abandoned as
 *    the Guardian's own abandon does it (`abandonDraft`), with the reason `guardian_notice_link` and
 *    the actor `system`, and the link's cancel is written in the same transaction; one info line,
 *    `grant_request_cancelled_by_link { publicId }`. A second cancel answers the first. Any other
 *    state, and any change notice, is 409 `notice_cannot_cancel` with the state. An adoption already
 *    signed for it leads nowhere: the link door refuses an abandoned order, so no legal body is
 *    created for it;
 *  - `reportGrantNotice`: in every state, once, tells Novi Corpus: the link's report time, a note on
 *    the legal body's events (`{ act: "grant_notice_disputed" }`), in one transaction, and the
 *    CRITICAL ops line `grant_notice_disputed { kind, code: <state>, publicId }`, which the alert
 *    forwarder posts with the kind and the state (the public id stays in the journal). It changes
 *    nothing else: what follows is an operator's act. A second report answers the first.
 *
 * A token that is not of a link's form (43 characters of base64url), one no link holds, and one
 * whose link is 30 days old or more are one 404 `notice_not_found`, so no door tells them apart. No
 * answer and no line holds the token, an address or the order's own id.
 */

/** Where a notice stands. A notice of kind `signature`: `waiting` (a draft, not adopted),
 *  `adopted` (a draft, adopted, not created), `creating` (the creation is on its way), `created`
 *  (the legal body exists), `cancelled` (by this link), `closed` (the order was abandoned, lapsed or
 *  ran out of time another way: nothing is in force). A change notice: its kind. */
export type GrantNoticeState =
  | "waiting"
  | "adopted"
  | "creating"
  | "created"
  | "cancelled"
  | "closed"
  | "narrowed"
  | "revoked";

/** The grant a notice's page shows, as the Charter's Schedule A states it. */
export interface GrantNoticeGrant {
  number: number;
  version: number;
  digest: Hex;
  scheduleA: string;
  /** when the Guardian's signed revocation of this grant was written, unix seconds; null while it
   *  is not revoked */
  revokedAt: number | null;
}

/** What `POST /legal-body-notices/read` answers. Times are unix seconds. */
export interface GrantNoticeView {
  kind: GrantNoticeLinkKind;
  state: GrantNoticeState;
  /** The company's name, as the order's frozen agreement prints it. */
  company: string;
  /**
   * For a notice of kind `signature`: the grant as it was asked for, in every state. For a
   * narrowing: the version it made. For a revocation: the version revoked. For every kind,
   * `revokedAt` says whether the grant was revoked since, and when.
   */
  grant: GrantNoticeGrant;
  /** When the notice was made: the grant was asked for, or changed. */
  askedAt: number;
  /** When the Guardian's signature last changed the grant: the change of a change notice; for a
   *  notice of kind `signature`, once the legal body is created, its revocation, else its latest
   *  narrowing; null when there is none. With `grant.revokedAt`, it says whether the grant shown
   *  was changed since it was asked for. */
  changedAt: number | null;
  /** What the link can still do. */
  can: { cancel: boolean; report: boolean };
  cancelledAt: number | null;
  reportedAt: number | null;
  /** The first second the link no longer works. */
  expiresAt: number;
}

/** What `POST /legal-body-notices/cancel` answers, the first time and every time after. */
export interface GrantRequestCancelled {
  state: "cancelled";
  cancelledAt: number;
}

/** What `POST /legal-body-notices/report` answers, the first time and every time after. */
export interface GrantNoticeReported {
  reportedAt: number;
}

/** The link's deps: the order doors' (the orders, their adoptions, grants and changes, the
 *  agreements, the deployment, the transaction and the clock) and the links, over the same
 *  database, so a cancel and its abandon, and a report and its note, are each one transaction. */
export interface GrantNoticeLinkDeps {
  orders: LegalBodyOrderDeps;
  links: GrantNoticeLinkRepository;
}

/** The reason a draft abandoned by the link's cancel is recorded with. */
export const GRANT_NOTICE_CANCEL_REASON = "guardian_notice_link" satisfies AbandonReason;

/** A token as `mint` makes it: 32 bytes in base64url, no padding. */
const TOKEN_FORM = /^[A-Za-z0-9_-]{43}$/;

const nowMsOf = (deps: GrantNoticeLinkDeps) => (deps.orders.now ?? Date.now)();
const secondsOf = (ms: number) => Math.floor(ms / 1000);

/** The link `token` names while it works, else the one 404 `notice_not_found`. */
function requireLiveLink(
  deps: GrantNoticeLinkDeps,
  token: unknown,
  nowSec: number,
): GrantNoticeLink {
  const link =
    typeof token === "string" && TOKEN_FORM.test(token) ? deps.links.findByToken(token) : undefined;
  if (link === undefined || nowSec >= link.expiresAt) throw refusal("notice_not_found", 404);
  return link;
}

/** The order a link is about. A link's legal body always exists (the table's foreign key). */
function orderOf(deps: GrantNoticeLinkDeps, link: GrantNoticeLink): LegalBodyRecord {
  const row = deps.orders.repo.findById(link.legalBodyId);
  if (row === undefined) throw new Error("a notice's legal body is not stored");
  return row;
}

/**
 * Where the notice of `link` stands, for its order `row` as stored at `nowMs` (unix milliseconds).
 * A draft past its 24 hours, or one the operator revoked, can no longer be adopted or linked: it
 * reads `closed`, as the housekeeping will soon record it.
 */
export function grantNoticeStateOf(
  deps: Pick<LegalBodyOrderDeps, "repo" | "adoptions">,
  link: Pick<GrantNoticeLink, "kind" | "cancelledAt">,
  row: LegalBodyRecord,
  nowMs: number,
): GrantNoticeState {
  if (link.kind !== "signature") return link.kind;
  if (link.cancelledAt !== null) return "cancelled";
  switch (row.bindingState) {
    case "draft": {
      if (isDraftExpired(row, nowMs) || deps.repo.isRevoked(row.legalBodyId)) return "closed";
      // Adopted over the order's own frozen agreement: a row over another hash adopts nothing.
      const adoption = deps.adoptions.find(row.legalBodyId);
      const adopted =
        adoption !== undefined &&
        row.oaManifestHash !== null &&
        adoption.manifestHash.toLowerCase() === row.oaManifestHash.toLowerCase();
      return adopted ? "adopted" : "waiting";
    }
    case "reserved":
      return "creating";
    case "deployed":
    case "linked":
    case "broken":
    case "superseded":
      return "created";
    case "lapsed":
    case "abandoned":
      return "closed";
  }
}

const cancellable = (state: GrantNoticeState) => state === "waiting" || state === "adopted";

/** The grant the page shows for `link` in `state`, and when it was last changed (`GrantNoticeView`),
 *  from the lineage as read and checked in full: for a link of kind `signature`, the version asked
 *  for, whatever the state. A link that names a version its grant does not hold was not made here,
 *  and throws. */
function shownGrant(
  link: GrantNoticeLink,
  state: GrantNoticeState,
  lineage: StoredGrant,
): { grant: Grant; changedAt: number | null } {
  const version = (v: number) =>
    lineage.versions.find(
      (stored) =>
        stored.grant.value.number === link.grantNumber && stored.grant.value.version === v,
    );
  if (link.kind === "narrowed") {
    const made = version(link.grantVersion + 1);
    if (made?.change != null) return { grant: made.grant, changedAt: made.change.changedAt };
  } else if (link.kind === "revoked") {
    const revoked = version(link.grantVersion);
    if (revoked !== undefined && lineage.revocation?.fromVersion === link.grantVersion)
      return { grant: revoked.grant, changedAt: lineage.revocation.changedAt };
  } else {
    const asked = version(link.grantVersion);
    // Once the legal body is created, the second the Guardian last changed the grant: its
    // revocation, else its latest narrowing.
    if (asked !== undefined)
      return {
        grant: asked.grant,
        changedAt:
          state === "created"
            ? (lineage.revocation?.changedAt ?? lineage.current.change?.changedAt ?? null)
            : null,
      };
  }
  throw new Error(`a notice's link names a ${link.kind} its grant's record does not hold`);
}

/** `POST /legal-body-notices/read`: where the notice of `token` stands, and what its link can do. */
export async function readGrantNotice(
  deps: GrantNoticeLinkDeps,
  token: unknown,
): Promise<GrantNoticeView> {
  const nowMs = nowMsOf(deps);
  const link = requireLiveLink(deps, token, secondsOf(nowMs));
  const row = orderOf(deps, link);
  const state = grantNoticeStateOf(deps.orders, link, row, nowMs);
  // Every order is born with its agreement frozen, and a notice is made only for a grant.
  const hash = row.oaManifestHash;
  if (hash === null) throw new Error("a notice's order holds no frozen agreement");
  // A failure has already written its error line, naming the order and a fixed reason.
  const verified = readVerifiedAgreement(deps.orders.docStore, row.legalBodyId, hash);
  if (verified === undefined) throw refusal("agreement_unreadable", 500);
  const company = agreementCompanyName(verified.termsDoc);
  if (company === null) throw new Error("a notice's agreement prints no company name");
  // Read and checked in full, the Guardian's signature on each change included: a lineage that does
  // not check is the 500 `grant_unreadable`, after its error line.
  const lineage = await readOrderLineage(deps.orders, row, verified);
  if (lineage === null) throw new Error("a notice's agreement takes no grant");
  const { grant, changedAt } = shownGrant(link, state, lineage);
  return {
    kind: link.kind,
    state,
    company,
    grant: {
      number: grant.value.number,
      version: grant.value.version,
      digest: grant.digest,
      scheduleA: grant.scheduleA,
      revokedAt: lineage.revocation?.changedAt ?? null,
    },
    askedAt: link.createdAt,
    changedAt,
    can: { cancel: cancellable(state), report: link.reportedAt === null },
    cancelledAt: link.cancelledAt,
    reportedAt: link.reportedAt,
    expiresAt: link.expiresAt,
  };
}

/** `POST /legal-body-notices/cancel`: the notice's request cancelled, its draft abandoned. */
export async function cancelGrantRequest(
  deps: GrantNoticeLinkDeps,
  token: unknown,
): Promise<GrantRequestCancelled> {
  const cancelled = (at: number): GrantRequestCancelled => ({
    state: "cancelled",
    cancelledAt: at,
  });
  // Read once before the lock: a token that names no working link never gets a lock of its own.
  const first = requireLiveLink(deps, token, secondsOf(nowMsOf(deps)));
  if (first.cancelledAt !== null) return cancelled(first.cancelledAt);
  if (first.kind !== "signature") throw refusal("notice_cannot_cancel", 409, { state: first.kind });
  return withKeyedLock(orderLockKey(first.legalBodyId), async () => {
    const nowMs = nowMsOf(deps);
    const at = secondsOf(nowMs);
    const link = requireLiveLink(deps, token, at);
    if (link.cancelledAt !== null) return cancelled(link.cancelledAt);
    const row = orderOf(deps, link);
    const state = grantNoticeStateOf(deps.orders, link, row, nowMs);
    if (!cancellable(state)) throw refusal("notice_cannot_cancel", 409, { state });
    const abandoned = abandonDraft(
      deps.orders,
      row,
      { reason: GRANT_NOTICE_CANCEL_REASON, actor: "system" },
      () => {
        if (!deps.links.cancel(link.tokenHash, at))
          throw new Error("a notice's link was cancelled meanwhile");
      },
    );
    if (abandoned === undefined) {
      // Another writer moved the draft first: answered with the state it left.
      const moved = orderOf(deps, link);
      throw refusal("notice_cannot_cancel", 409, {
        state: grantNoticeStateOf(deps.orders, link, moved, nowMs),
      });
    }
    opsLog("grant_request_cancelled_by_link", { level: "info", publicId: row.publicId });
    return cancelled(at);
  });
}

/** `POST /legal-body-notices/report`: Novi Corpus told, once, whatever the state. */
export function reportGrantNotice(deps: GrantNoticeLinkDeps, token: unknown): GrantNoticeReported {
  const nowMs = nowMsOf(deps);
  const at = secondsOf(nowMs);
  const link = requireLiveLink(deps, token, at);
  if (link.reportedAt !== null) return { reportedAt: link.reportedAt };
  const row = orderOf(deps, link);
  const state = grantNoticeStateOf(deps.orders, link, row, nowMs);
  const wrote = deps.orders.transaction(() => {
    if (!deps.links.report(link.tokenHash, at)) return false;
    deps.orders.repo.recordEvent(row.legalBodyId, "note", "system", null, {
      act: "grant_notice_disputed",
    });
    return true;
  });
  if (!wrote) {
    // Another report was written meanwhile: answered with its time. `token` named a link above.
    const reportedAt = deps.links.findByToken(token as string)?.reportedAt;
    if (reportedAt === undefined || reportedAt === null)
      throw new Error("a notice's report was not written");
    return { reportedAt };
  }
  opsLog("grant_notice_disputed", {
    level: "error",
    severity: "CRITICAL",
    kind: link.kind,
    code: state,
    publicId: row.publicId,
  });
  return { reportedAt: at };
}
