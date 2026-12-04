import type { ApiError } from "../errors";
import { opsLog } from "../observability/opsLog";
import type {
  CharterGrantChangeRepository,
  CharterGrantChangeRow,
} from "../persistence/charterGrantChangeRepository";
import type {
  CharterGrantRepository,
  CharterGrantRow,
} from "../persistence/charterGrantRepository";
import {
  GRANT_HEAVY_ACTS,
  type Grant,
  type GrantChoices,
  type GrantHeavyAct,
  type GrantHeavyMode,
  SCHEDULE_A_WORDING,
  buildGrant,
  grantAllowsNothing,
  grantFromCanonical,
  grantLastDayStartsAt,
  parseGrantChoices,
  utcDay,
} from "./grant";
import { type GrantChangeBody, storedGrantChangeChecks } from "./grantChange";
import { isNarrowing } from "./grantNarrowing";
import { refusal } from "./sentences";
import type { FieldProblem } from "./textRules";
import { agreementTextOfVersion } from "./texts/sets";

/**
 * THE GRANT OF AN ORDER: what the product offers in a grant, beside the rules of its shape
 * (`grant.ts`), and the grant a new order on the Charter is placed with.
 *
 * Choices whose shape is valid can still ask for something the product does not offer: choices
 * that allow nothing (a grant allows something), and an act of the Charter's section 5.6 left to
 * the agent alone where the product offers it only with the Guardian Wallet's signature, or not at
 * all. Both are refused, never changed: the values are the guardian's, and nothing is filled in for
 * them.
 *
 * Once the order is placed, every door that acts on its draft reads the grant back from its row
 * and checks it against the frozen Charter (`readDraftGrant`), and the doors where a legal body
 * could be created under it check its end again: the adoption doors at now
 * (`assertGrantOutlasts`), the link doors at the link's deadline (`assertLinkWithinGrant`). A
 * legal body is created before the last day of its grant begins.
 *
 * Once the legal body is created, the Guardian may narrow or revoke its grant (section 5.8 of the
 * Charter): a narrowing is the grant's next version, a revocation a change with no version. Every
 * reader of a created body's grant reads its whole lineage, every version and every change, and
 * checks each change's signature again (`readStoredGrant`; `readOrderGrant` for a door that
 * refuses), so a version or a change the Guardian did not sign is never served. A reader that
 * answers instead of refusing makes the same checks through `storedOrderGrant` and
 * `readStoredGrant`, which write no line.
 *
 * This module takes from `orders.ts` nothing but types, so the two never import each other at run
 * time: `orders.ts` calls `grantOfNewOrder`.
 */

/** The settings the product offers for each act of the Charter's section 5.6. */
export const GRANT_HEAVY_MODES_OFFERED: Readonly<Record<GrantHeavyAct, readonly GrantHeavyMode[]>> =
  Object.freeze({
    employ: ["not_allowed", "guardian_signature"],
    borrow: ["not_allowed", "guardian_signature", "alone"],
    guarantee: ["not_allowed", "guardian_signature", "alone"],
    transferProperty: ["not_allowed", "guardian_signature"],
  } as const);

const ALLOWS_SOMETHING = "must allow at least one act";

/** What the product refuses in choices whose shape is valid, in this order: choices that allow
 *  nothing; then each act of section 5.6, in the order of `GRANT_HEAVY_ACTS`, set to a mode the
 *  product does not offer for it. */
export function grantOfferProblems(choices: GrantChoices): FieldProblem[] {
  const problems: FieldProblem[] = [];
  if (grantAllowsNothing(choices)) problems.push({ field: "grant", problem: ALLOWS_SOMETHING });
  for (const act of GRANT_HEAVY_ACTS) {
    const offered = GRANT_HEAVY_MODES_OFFERED[act];
    if (!offered.includes(choices.heavyActs[act].mode))
      problems.push({ field: `heavyActs.${act}.mode`, problem: `must be ${offered.join(" or ")}` });
  }
  return problems;
}

/**
 * The grant of a new order, number 1, version 1, or the refusal `grant_not_valid` (400) with its
 * problems. The choices are read with the day of `nowMs` (UTC) as today; a shape problem is
 * answered alone, before what the product offers is read.
 */
export function grantOfNewOrder(raw: unknown, nowMs: number): Grant {
  const parsed = parseGrantChoices(raw, utcDay(nowMs));
  if ("problems" in parsed) throw refusal("grant_not_valid", 400, parsed.problems);
  const problems = grantOfferProblems(parsed.choices);
  if (problems.length > 0) throw refusal("grant_not_valid", 400, problems);
  return buildGrant(parsed.choices, { number: 1, version: 1 });
}

/**
 * Why a stored grant does not check: the one fixed word its error line holds. Each is answered by
 * one step of the read of a grant's lineage, in the order `storedOrderGrant` and
 * `readStoredGrant` document.
 */
export type GrantUnverifiable =
  | "no_row"
  | "rows_unknown"
  | "wording_unknown"
  | "not_canonical"
  | "digest_mismatch"
  | "key_mismatch"
  | "not_in_terms"
  | "lineage_broken"
  | "not_narrower"
  | "change_not_signed";

/** One version of a grant: its row, the grant rebuilt from it, and the change that made it (null
 *  for version 1, which the adoption made). */
export type StoredGrantVersion = {
  row: CharterGrantRow;
  grant: Grant;
  change: CharterGrantChangeRow | null;
};

/** A grant's lineage as stored: every version, version 1 first; the current one, the last; and
 *  the revocation, if the Guardian revoked the grant. */
export type StoredGrant = {
  versions: StoredGrantVersion[];
  current: StoredGrantVersion;
  revocation: CharterGrantChangeRow | null;
};

/** The stores a grant's lineage is read from: its versions' rows and its changes' rows. */
export type GrantLineageDeps = {
  grants: Pick<CharterGrantRepository, "list">;
  grantChanges: Pick<CharterGrantChangeRepository, "list">;
};

/** Hashes and addresses compared without regard to letter case: case is not information. */
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Whether the changes are exactly the lineage of `rows` (versions 1 to k, in order): one narrowing
 * from each version below k into the next, naming both versions' digests, and at most one
 * revocation, of version k, naming its digest; every change of this legal body, of grant 1, in
 * the name of its Guardian. Answers the narrowings (the one that made version v + 1 at index
 * v - 1) and the revocation, or undefined when they are not.
 */
function lineageOf(
  rows: readonly CharterGrantRow[],
  changes: readonly CharterGrantChangeRow[],
  body: GrantChangeBody,
): { narrowings: CharterGrantChangeRow[]; revocation: CharterGrantChangeRow | null } | undefined {
  const byVersion = new Map<number, CharterGrantChangeRow>();
  for (const change of changes) {
    if (
      change.legalBodyId !== body.legalBodyId ||
      change.grantNumber !== 1 ||
      !same(change.guardian, body.guardian) ||
      byVersion.has(change.fromVersion)
    )
      return undefined;
    byVersion.set(change.fromVersion, change);
  }
  const k = rows.length;
  const narrowings: CharterGrantChangeRow[] = [];
  for (let version = 1; version < k; version += 1) {
    const change = byVersion.get(version);
    const from = rows[version - 1];
    const to = rows[version];
    if (
      change === undefined ||
      from === undefined ||
      to === undefined ||
      change.kind !== "narrowed" ||
      change.toDigest === null ||
      !same(change.fromDigest, from.digest) ||
      !same(change.toDigest, to.digest)
    )
      return undefined;
    narrowings.push(change);
  }
  const revocation = byVersion.get(k) ?? null;
  const latest = rows[k - 1];
  if (
    revocation !== null &&
    (latest === undefined ||
      revocation.kind !== "revoked" ||
      revocation.toDigest !== null ||
      !same(revocation.fromDigest, latest.digest))
  )
    return undefined;
  // Nothing else: no change of a version after the latest, none of a version below 1.
  if (byVersion.size !== k - 1 + (revocation === null ? 0 : 1)) return undefined;
  return { narrowings, revocation };
}

/**
 * The lineage of an order's grant, read from its rows and its changes and checked against the
 * frozen text of its Charter, or the one word that says why it does not check. Every check but
 * the Guardian's signature on each change, which `readStoredGrant` adds. It writes no line and
 * makes no refusal of its own; a failed read of the rows throws, as from the repositories. Each
 * store is read once. In this order, each with its word:
 *  1. `no_row`: the order has no grant row. `rows_unknown`: a row of a grant other than number 1
 *     (at the opening a legal body has one grant);
 *  2. for every row, in order: `wording_unknown`, a row not written in SCHEDULE_A_WORDING;
 *     `not_canonical`, a canonical form that does not read back as a grant (`grantFromCanonical`);
 *     `digest_mismatch`, a grant whose fingerprint is not the row's; `key_mismatch`, a grant that
 *     states another number or version than the row's;
 *  3. `not_in_terms`: the frozen text does not hold the Schedule A of version 1, whole, under its
 *     heading. Only version 1: a later version is the Guardian's narrowing, never adopted text;
 *  4. `lineage_broken`: the versions are not 1 to k without a gap; or the changes are not exactly
 *     one narrowing from each version below k into the next, naming both digests, and at most one
 *     revocation of version k, naming its digest; or a change is in the name of another Guardian
 *     than the body's (before any signature is read, so that is the word it is answered by);
 *  5. `not_narrower`: a version is not a narrowing of the one before (`isNarrowing`).
 */
export function storedOrderGrant(
  deps: GrantLineageDeps,
  body: GrantChangeBody,
  termsDoc: string,
): StoredGrant | { problem: GrantUnverifiable } {
  // 1.
  const rows = deps.grants.list(body.legalBodyId);
  if (rows.length === 0) return { problem: "no_row" };
  if (rows.some((row) => row.number !== 1)) return { problem: "rows_unknown" };

  // 2.
  const grants: Grant[] = [];
  for (const row of rows) {
    if (row.wording !== SCHEDULE_A_WORDING) return { problem: "wording_unknown" };
    const grant = grantFromCanonical(row.canonical);
    if (grant === undefined) return { problem: "not_canonical" };
    if (grant.digest !== row.digest) return { problem: "digest_mismatch" };
    if (grant.value.number !== row.number || grant.value.version !== row.version)
      return { problem: "key_mismatch" };
    grants.push(grant);
  }

  // 3. The row of version 1, wherever a list that is out of order holds it: step 4 refuses the
  //    order itself.
  const adopted = grants.find((grant) => grant.value.version === 1);
  if (
    adopted !== undefined &&
    !termsDoc.includes(`\n## Schedule A. Grants in force\n\n${adopted.scheduleA}\n\n## Schedule B.`)
  )
    return { problem: "not_in_terms" };

  // 4.
  if (rows.some((row, i) => row.version !== i + 1)) return { problem: "lineage_broken" };
  const changes = deps.grantChanges.list(body.legalBodyId);
  const lineage = lineageOf(rows, changes, body);
  if (lineage === undefined) return { problem: "lineage_broken" };

  // 5.
  for (let i = 1; i < grants.length; i += 1) {
    const before = grants[i - 1];
    const after = grants[i];
    if (
      before === undefined ||
      after === undefined ||
      !isNarrowing(before.value.choices, after.value.choices)
    )
      return { problem: "not_narrower" };
  }

  const versions = rows.map(
    (row, i): StoredGrantVersion => ({
      row,
      grant: grants[i] as Grant,
      change: i === 0 ? null : (lineage.narrowings[i - 1] ?? null),
    }),
  );
  const current = versions[versions.length - 1] as StoredGrantVersion;
  return { versions, current, revocation: lineage.revocation };
}

/**
 * The lineage of an order's grant, read and checked in full: every check of `storedOrderGrant`,
 * then 6. `change_not_signed`: a change whose stored signature does not recover to the Guardian
 * over the message rebuilt from its row and the body, or whose signed digest or words are not the
 * ones rebuilt (`storedGrantChangeChecks`), the first such change in the order of the versions,
 * the revocation last. A lineage with no change checks no signature. It writes no line and makes
 * no refusal of its own. A body not created (no contract address) makes no message, so any change
 * of its grant is `change_not_signed`.
 */
export async function readStoredGrant(
  deps: GrantLineageDeps,
  body: GrantChangeBody,
  termsDoc: string,
): Promise<StoredGrant | { problem: GrantUnverifiable }> {
  const stored = storedOrderGrant(deps, body, termsDoc);
  if ("problem" in stored) return stored;
  const changes = [
    ...stored.versions.flatMap((version) => (version.change === null ? [] : [version.change])),
    ...(stored.revocation === null ? [] : [stored.revocation]),
  ];
  for (const change of changes)
    if (!(await storedGrantChangeChecks(change, body))) return { problem: "change_not_signed" };
  return stored;
}

/** One error line that names the body and the word, then the refusal `grant_unreadable` (500). */
function unreadable(legalBodyId: string, reason: GrantUnverifiable): ApiError {
  opsLog("legal_body_grant_unverifiable", { level: "error", legalBodyId, reason });
  return refusal("grant_unreadable", 500);
}

/** Whether the frozen agreement takes a grant: a Charter, of a version this build knows. */
function takesGrant(verified: { terms: { textVersion: string } }): boolean {
  const text = agreementTextOfVersion(verified.terms.textVersion);
  return text !== undefined && text.kind !== "plain";
}

/**
 * The lineage of the grant an order's frozen agreement states, read and checked in full
 * (`readStoredGrant`, signatures included): null for an agreement that takes none. A lineage that
 * does not check is the refusal `grant_unreadable` (500), after one error line that names the
 * order and the word. The line holds nothing the rows or the text hold. It reads the stores and
 * takes no lock.
 */
export async function readOrderLineage(
  deps: GrantLineageDeps,
  body: GrantChangeBody,
  verified: { termsDoc: string; terms: { textVersion: string } },
): Promise<StoredGrant | null> {
  if (!takesGrant(verified)) return null;
  const stored = await readStoredGrant(deps, body, verified.termsDoc);
  if ("problem" in stored) throw unreadable(body.legalBodyId, stored.problem);
  return stored;
}

/**
 * The grant an order's frozen agreement states, as it stands: its current version (the last
 * narrowing, or version 1), and the time the Guardian revoked it, or null; null for an agreement
 * that takes none. Read and checked in full, signatures included (`readOrderLineage`): a lineage
 * that does not check is the refusal `grant_unreadable` (500), after one error line. Each caller
 * decides what a revoked grant means for it.
 */
export async function readOrderGrant(
  deps: GrantLineageDeps,
  body: GrantChangeBody,
  verified: { termsDoc: string; terms: { textVersion: string } },
): Promise<{ grant: Grant; revokedAt: number | null } | null> {
  const stored = await readOrderLineage(deps, body, verified);
  if (stored === null) return null;
  return { grant: stored.current.grant, revokedAt: stored.revocation?.changedAt ?? null };
}

/**
 * The grant of a DRAFT's frozen agreement, for the doors that act on a draft (`assertOpenDraft`),
 * read without a signature: null for an agreement that takes none. A change needs a created legal
 * body, so a draft's lineage is version 1 alone; one that holds any change is the refusal
 * `grant_unreadable` (500), as is one that does not check (`storedOrderGrant`), each after one
 * error line. The word of a change is `change_not_signed`: no signature is checked here, and a body
 * not created makes no message to check one against, so the full read answers it the same word.
 * Synchronous, so the doors that act on a draft stay so.
 */
export function readDraftGrant(
  deps: GrantLineageDeps,
  body: GrantChangeBody,
  verified: { termsDoc: string; terms: { textVersion: string } },
): Grant | null {
  if (!takesGrant(verified)) return null;
  const stored = storedOrderGrant(deps, body, verified.termsDoc);
  if ("problem" in stored) throw unreadable(body.legalBodyId, stored.problem);
  if (stored.versions.length > 1 || stored.revocation !== null)
    throw unreadable(body.legalBodyId, "change_not_signed");
  return stored.current.grant;
}

/** Whether `atSec` (unix seconds) is from the first second of the last day of `grant` on: never
 *  for no grant, or a grant with no end. Compared as a bigint, so a deadline of any size a link
 *  can carry is compared, never converted to a date. The one spelling of the rule for both checks
 *  below. */
function reachesLastDay(grant: Grant | null, atSec: bigint): boolean {
  const starts = grant === null ? null : grantLastDayStartsAt(grant.value.choices);
  return starts !== null && atSec >= BigInt(starts);
}

/** Passes when `grant` is null, has no end, or `atSec` (unix seconds) is before its last day begins;
 *  else the refusal `grant_ends_too_soon` (409). The two adoption doors' check, at now. */
export function assertGrantOutlasts(grant: Grant | null, atSec: bigint): void {
  if (reachesLastDay(grant, atSec)) throw refusal("grant_ends_too_soon", 409);
}

/** Passes when `grant` is null, has no end, or `deadlineSec` is before its last day begins; else the
 *  refusal `link_outlasts_grant` (409). The link doors' twin of `assertGrantOutlasts`. */
export function assertLinkWithinGrant(grant: Grant | null, deadlineSec: bigint): void {
  if (reachesLastDay(grant, deadlineSec)) throw refusal("link_outlasts_grant", 409);
}
