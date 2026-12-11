/**
 * THE GUARDIAN'S NOTICE AND WHERE THE GUARDIAN LIVES: when a door asks the Guardian where they live
 * and shows the Guardian's notice, and the notice a door shows.
 *
 * `guardianScopeMode` is the rule. It follows the needs the pair of texts names, not the pair's
 * name: the October pair names neither, so on it nothing is asked on any deployment. A production
 * deployment asks what its pair names. A test deployment asks nothing, unless the setting
 * LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX turns both on, so the whole flow can be rehearsed off
 * mainnet; its identity gate stays skipped all the same. The setting is refused on a production
 * deployment at start, and its own start check is the config's.
 *
 * Each door hands the rule the mode it already hands the identity gate. `servedGuardianNotice` is
 * the one builder of the notice a door shows, so every door that shows it shows the same.
 */
import type { LegalTextStatus } from "./texts";
import { GUARDIAN_PRIVACY_NOTICE } from "./texts/guardianNotice";
import type { LegalTextSet } from "./texts/sets";

/**
 * What a door asks of the Guardian. `residence`: the declaration of where the Guardian lives,
 * checked against the places served. `notice`: the Guardian's notice, shown before the identity
 * check and again before the adoption.
 */
export interface GuardianScopeMode {
  readonly residence: boolean;
  readonly notice: boolean;
}

/**
 * The mode of a door. On a production deployment, or on a test deployment with `onSandbox` (the
 * setting LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX), each step is asked where the pair names its need;
 * elsewhere neither is. `environment` is the door's own mode, the one it hands the identity gate.
 */
export function guardianScopeMode(
  set: Pick<LegalTextSet, "productionNeeds">,
  environment: "sandbox" | "production",
  onSandbox: boolean,
): GuardianScopeMode {
  const on = environment === "production" || onSandbox;
  return {
    residence: on && set.productionNeeds.includes("guardian_residence_scope"),
    notice: on && set.productionNeeds.includes("guardian_notice_before_adoption"),
  };
}

/** The Guardian's notice as a door serves it: the text and what names it. */
export interface ServedGuardianNotice {
  readonly id: string;
  readonly version: string;
  readonly status: LegalTextStatus;
  readonly text: string;
}

/** The notice of this build, served. It has no placeholder, so its text is its template. */
const SERVED_NOTICE: ServedGuardianNotice = Object.freeze({
  id: GUARDIAN_PRIVACY_NOTICE.id,
  version: GUARDIAN_PRIVACY_NOTICE.version,
  status: GUARDIAN_PRIVACY_NOTICE.status,
  text: GUARDIAN_PRIVACY_NOTICE.render({}),
});

/** The notice a door shows under `mode`: the deployment's notice where `mode.notice` is true,
 *  else null. Every place that shows the notice reads it here, so no two can disagree. */
export function servedGuardianNotice(
  mode: Pick<GuardianScopeMode, "notice">,
): ServedGuardianNotice | null {
  return mode.notice ? SERVED_NOTICE : null;
}
