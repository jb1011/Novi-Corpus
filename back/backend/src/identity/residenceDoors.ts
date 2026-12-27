import type { Address } from "viem";
import { type AccountId, accountTag } from "../accounts/accountId";
import { type WorldIdDeps, assertRealHuman } from "../api/routes/worldId";
import { assertDraftsServable } from "../legalBody/draftTextRefusal";
import {
  type GuardianScopeMode,
  type ServedGuardianNotice,
  guardianScopeMode,
  servedGuardianNotice,
} from "../legalBody/guardianScope";
import { refusal, sentenceFor } from "../legalBody/sentences";
import { GUARDIAN_PRIVACY_NOTICE } from "../legalBody/texts/guardianNotice";
import type { LegalText, LegalTextStatus } from "../legalBody/texts/index";
import {
  GUARDIAN_RESIDENCE_DECLARATION,
  GUARDIAN_RESIDENCE_HELD_SENTENCE,
  GUARDIAN_RESIDENCE_HELP,
  GUARDIAN_RESIDENCE_QUESTION,
} from "../legalBody/texts/residenceDeclaration";
import type { LegalTextSet } from "../legalBody/texts/sets";
import { opsLog } from "../observability/opsLog";
import type { IdentityRepository } from "../persistence/identityRepository";
import {
  type ResidenceDeps,
  declarationStanding,
  isResidenceCountry,
  isResidencePlace,
  residenceServed,
  residenceStanding,
  residenceToConfirm,
} from "./residence";

/**
 * THE RESIDENCE DOORS, where the Guardian reads the words of the declaration of where they live and
 * the Guardian's notice, and declares where they live; and the notice's public door. The rules of
 * what the declarations add up to, and the gate the other doors call, are `residence.ts`'s.
 *
 *  - `readGuardianResidence` (`GET /guardian-residence`): `{ required, wording, guardianNotice,
 *    declared }`. Where the deployment does not ask where the Guardian lives, `required` is false
 *    and `wording` and `declared` are null. `declared` carries the sentence the post answers for
 *    the same standing. It writes nothing;
 *  - `declareGuardianResidence` (`POST /guardian-residence` with `{ country, region?,
 *    wordingVersion, guardianNoticeVersion? }`): the checks in the plan's order, then one row.
 *    Every declaration taken is a row, a repeat of the same place included (that is how a
 *    Guardian confirms at a renewal). A place out of the beta's scope is recorded and answered 200,
 *    not served, with the sentence of `residence_not_served`: it is the Guardian's own statement,
 *    and the refusals proper are at the doors that use it. An account with an operator's live
 *    exception for exactly that place is answered served, as the gate will read it, and its row
 *    keeps the build's own answer for the place;
 *  - `shownGuardianNotice` (`GET /legal-bodies/texts/guardian-notice`): the notice the residence
 *    door shows, or 404 `guardian_notice_not_shown` where it shows none.
 *
 * The mode is the deployment's (`guardianScopeMode` over `environment`, the pair's needs and the
 * switch): these doors hand it the environment they write rows with. On a production deployment
 * a draft of a text a door would show or take is 503 `legal_text_not_approved`, as every draft is.
 *
 * No ops line holds a country or a state: `guardian_residence_declared { tenant, served }` for each
 * row, `served` the row's stored flag, with `excepted: true` added only when the account's live
 * exception lets the place through; and two CRITICAL lines an operator acts on the same hour,
 * `guardian_residence_held` and `guardian_residence_blocked_country`, each `{ level, severity,
 * tenant, declarationId }`. The tenant is the account's short tag (`accountTag`), as the identity
 * lines name it. Nothing here is read by `/world-id/me`.
 */

/** The declarations one Guardian may make in 24 hours, out of scope or not. */
export const RESIDENCE_DECLARATIONS_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What the doors read. `environment` (from `ResidenceDeps`) is the deployment's: the rows are
 * written and read with it, and the mode is read with it.
 */
export interface GuardianResidenceDoorDeps extends ResidenceDeps {
  /** World ID: the real-human check, and the nullifier a declaration copies from the tenant's row
   *  for the guardian action. */
  world: WorldIdDeps | undefined;
  /** The guardian identity record, read for `toConfirm` alone; absent on a box without the PII
   *  key, where no declaration is ever to confirm. */
  identity?: { repo: Pick<IdentityRepository, "latestPassed"> };
  /** The pair of texts the deployment serves: its needs say whether the doors ask anything. */
  texts: Pick<LegalTextSet, "productionNeeds">;
  /** LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX: on a test deployment, ask what production asks. */
  onSandbox: boolean;
  /** The countries of the blocked list the identity record reads (SCREENING_BLOCKED_COUNTRIES),
   *  ISO 3166-1 alpha-3, upper case. A declared home in one writes a CRITICAL line. */
  blockedCountries: ReadonlySet<string>;
  /** Unix milliseconds; `Date.now` when absent. */
  now?: () => number;
}

/** The declaration's words as a screen shows them, word for word. */
export interface ResidenceWording {
  id: string;
  version: string;
  status: LegalTextStatus;
  question: string;
  help: string;
  statement: string;
}

/** The Guardian's current declaration, as `GET /guardian-residence` shows it. */
export interface DeclaredResidence {
  country: string;
  region: string | null;
  /** Unix milliseconds. */
  declaredAt: number;
  /** This build's scope serves the place and no operator refused the account, or the account holds
   *  an operator's live exception for exactly the place. True also while the answer is held
   *  (`held`), when the gate answers `residence_under_review`. False is what the gate answers
   *  `residence_not_served` to. */
  served: boolean;
  /** Served, and waiting for an operator's decision: the gate answers `residence_under_review`. */
  held: boolean;
  /** For the Guardian to read, the same sentence `POST` answers for the same standing
   *  (`residenceSentence`). */
  sentence: string | null;
  /** The notice shown with it is the one served now, or no notice is shown here. */
  noticeCurrent: boolean;
  /** A passed identity check is as new as it or newer: the identity check does not start again
   *  until the Guardian declares again. */
  toConfirm: boolean;
}

/** What `GET /guardian-residence` answers. */
export interface GuardianResidenceView {
  required: boolean;
  wording: ResidenceWording | null;
  guardianNotice: ServedGuardianNotice | null;
  declared: DeclaredResidence | null;
}

/** What `POST /guardian-residence` answers for a declaration it took. */
export interface DeclaredResidenceAnswer {
  country: string;
  region: string | null;
  declaredAt: number;
  /** As `DeclaredResidence.served`. */
  served: boolean;
  /** As `DeclaredResidence.held`. */
  held: boolean;
  /** As `DeclaredResidence.sentence` (`residenceSentence`). */
  sentence: string | null;
}

/** For the Guardian to read beside an answer, at both doors: the sentence of
 *  `residence_not_served` when not served (an operator's refusal included), the held sentence when
 *  held, else null. */
function residenceSentence(served: boolean, held: boolean): string | null {
  if (!served) return sentenceFor("residence_not_served");
  return held ? GUARDIAN_RESIDENCE_HELD_SENTENCE : null;
}

/** The deployment's mode. */
function modeOf(deps: GuardianResidenceDoorDeps): GuardianScopeMode {
  return guardianScopeMode(deps.texts, deps.environment, deps.onSandbox);
}

/** The texts a door shows or takes under `mode`: the draft gate holds each of them. */
function textsShown(mode: GuardianScopeMode): LegalText<never>[] {
  return [
    ...(mode.residence ? [GUARDIAN_RESIDENCE_DECLARATION] : []),
    ...(mode.notice ? [GUARDIAN_PRIVACY_NOTICE] : []),
  ];
}

/** The words served. None of the three has a placeholder. */
const WORDING: ResidenceWording = Object.freeze({
  id: GUARDIAN_RESIDENCE_DECLARATION.id,
  version: GUARDIAN_RESIDENCE_DECLARATION.version,
  status: GUARDIAN_RESIDENCE_DECLARATION.status,
  question: GUARDIAN_RESIDENCE_QUESTION,
  help: GUARDIAN_RESIDENCE_HELP,
  statement: GUARDIAN_RESIDENCE_DECLARATION.render({}),
});

/** `GET /guardian-residence`. Reads the rows only where the deployment asks where the Guardian
 *  lives. */
export function readGuardianResidence(
  deps: GuardianResidenceDoorDeps,
  tenantId: AccountId,
): GuardianResidenceView {
  const mode = modeOf(deps);
  assertDraftsServable(deps.environment, textsShown(mode));
  const guardianNotice = servedGuardianNotice(mode);
  if (!mode.residence) return { required: false, wording: null, guardianNotice, declared: null };
  const standing = residenceStanding(deps, deps.world, tenantId);
  if (standing.state === "none")
    return { required: true, wording: WORDING, guardianNotice, declared: null };
  const d = standing.declaration;
  const served = standing.state === "served" || standing.state === "held";
  const held = standing.state === "held";
  return {
    required: true,
    wording: WORDING,
    guardianNotice,
    declared: {
      country: d.country,
      region: d.region,
      declaredAt: d.declaredAt,
      served,
      held,
      sentence: residenceSentence(served, held),
      noticeCurrent: guardianNotice === null || d.noticeVersion === guardianNotice.version,
      toConfirm: residenceToConfirm(deps.identity?.repo, d, tenantId),
    },
  };
}

/** A declaration's body, each field as given. */
interface DeclarationBody {
  country?: unknown;
  region?: unknown;
  wordingVersion?: unknown;
  guardianNoticeVersion?: unknown;
}

/** The four fields of a declaration's body, as given; none for a body that is not an object. */
function fieldsOf(body: unknown): DeclarationBody {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as DeclarationBody)
    : {};
}

/** `value` trimmed and upper-cased when it is `length` ASCII letters; else undefined. The letters
 *  are checked before the case changes, so no other letter becomes one of them. */
function codeOf(value: unknown, length: 2 | 3): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === length && /^[A-Za-z]+$/.test(trimmed)
    ? trimmed.toUpperCase()
    : undefined;
}

/**
 * The place a declaration names, by the rule of the values: `country` one of the 249 assigned
 * ISO 3166-1 alpha-3 codes; `region` required exactly when the country is `USA`, one of the 51
 * codes of the states and DC, and refused for any other country. Each is trimmed and upper-cased.
 * A region that is absent or null is none. Else undefined.
 */
export function residencePlaceOf(
  country: unknown,
  region: unknown,
): { country: string; region: string | null } | undefined {
  const c = codeOf(country, 3);
  if (c === undefined || !isResidenceCountry(c)) return undefined;
  const r = region === undefined || region === null ? null : codeOf(region, 2);
  if (r === undefined || !isResidencePlace(c, r)) return undefined;
  return { country: c, region: r };
}

/**
 * `POST /guardian-residence`, in this order: the route reads the access list first
 * (`api/routes/guardianResidence.ts`); then, here: where the deployment does not ask, 409
 * `residence_not_asked`; a real human (a verified credential, never a waiver); at most
 * `RESIDENCE_DECLARATIONS_PER_DAY` declarations of the tenant in the last 24 hours, else 429
 * `residence_declared_too_often`; the texts servable (on production a draft is 503
 * `legal_text_not_approved`); `wordingVersion` the version served, else 409
 * `residence_wording_outdated`; where the notice is shown, `guardianNoticeVersion` a string, else
 * 409 `guardian_notice_required`, and the version served, else 409 `guardian_notice_outdated`; the
 * place by `residencePlaceOf`, else 400 `residence_not_valid`. Then one row, with the nullifier of
 * the tenant's World row, the place's flag by this build's scope, the two versions (the notice's
 * null where none is shown, whatever was sent) and the deployment's environment. The answer is
 * the row's standing as the gate reads it (`declarationStanding`): the scope, the account's
 * exception and the hold.
 *
 * From the count to the row and its standing, one IMMEDIATE transaction, so two posts at once
 * cannot both take the day's last place. The lines are written once the row is.
 */
export function declareGuardianResidence(
  deps: GuardianResidenceDoorDeps,
  tenantId: AccountId,
  body: unknown,
): DeclaredResidenceAnswer {
  const mode = modeOf(deps);
  if (!mode.residence) throw refusal("residence_not_asked", 409);
  const { nullifier } = assertRealHuman(deps.world, tenantId, deps.environment);
  const nowMs = (deps.now ?? Date.now)();
  const given = fieldsOf(body);

  const { row, standing } = deps.repo.transaction(() => {
    if (deps.repo.countDeclaredSince(tenantId, nowMs - DAY_MS) >= RESIDENCE_DECLARATIONS_PER_DAY)
      throw refusal("residence_declared_too_often", 429);
    assertDraftsServable(deps.environment, textsShown(mode));
    if (given.wordingVersion !== GUARDIAN_RESIDENCE_DECLARATION.version)
      throw refusal("residence_wording_outdated", 409);
    const notice = servedGuardianNotice(mode);
    if (notice !== null) {
      if (typeof given.guardianNoticeVersion !== "string")
        throw refusal("guardian_notice_required", 409);
      if (given.guardianNoticeVersion !== notice.version)
        throw refusal("guardian_notice_outdated", 409);
    }
    const place = residencePlaceOf(given.country, given.region);
    if (place === undefined) throw refusal("residence_not_valid", 400);
    const written = deps.repo.appendDeclaration({
      tenantId,
      nullifier,
      country: place.country,
      region: place.region,
      served: residenceServed(place.country, place.region),
      wordingVersion: GUARDIAN_RESIDENCE_DECLARATION.version,
      noticeVersion: notice?.version ?? null,
      environment: deps.environment,
      declaredAt: nowMs,
    });
    // As the gate will read it: a place out of scope is never held, and one the account's
    // exception lets through is served with the hold not read.
    return { row: written, standing: declarationStanding(deps, written) };
  });

  const tenant = accountTag(tenantId);
  opsLog("guardian_residence_declared", {
    tenant,
    served: row.served,
    ...(standing.excepted ? { excepted: true } : {}),
  });
  if (deps.blockedCountries.has(row.country))
    opsLog("guardian_residence_blocked_country", {
      level: "error",
      severity: "CRITICAL",
      tenant,
      declarationId: row.declarationId,
    });
  if (standing.state === "held")
    opsLog("guardian_residence_held", {
      level: "error",
      severity: "CRITICAL",
      tenant,
      declarationId: row.declarationId,
    });

  // As the gate will read it: the standing decides. An account an operator refused is not served,
  // except at the place its live exception names, where the hold is not read.
  const served = standing.state === "served" || standing.state === "held";
  const held = standing.state === "held";
  return {
    country: row.country,
    region: row.region,
    declaredAt: row.declaredAt,
    served,
    held,
    sentence: residenceSentence(served, held),
  };
}

/**
 * `GET /legal-bodies/texts/guardian-notice`: the notice the residence door shows on this
 * deployment, the same object (`servedGuardianNotice`); 404 `guardian_notice_not_shown` where it
 * shows none; on production a draft is 503 `legal_text_not_approved`.
 */
export function shownGuardianNotice(deps: GuardianResidenceDoorDeps): ServedGuardianNotice {
  const notice = servedGuardianNotice(modeOf(deps));
  if (notice === null) throw refusal("guardian_notice_not_shown", 404);
  assertDraftsServable(deps.environment, [GUARDIAN_PRIVACY_NOTICE]);
  return notice;
}
