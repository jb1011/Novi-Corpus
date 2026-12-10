/**
 * SAFETY AT THE GRANT STEP: when the two steps before a grant is served for the Guardian Wallet's
 * signature apply, and how a deployment takes them. The Charter says that on Novi Corpus's
 * production service, before a grant is served for the Guardian Wallet's signature, Novi Corpus
 * checks again that the Guardian is present and sends a notice to the Guardian's recorded email
 * address.
 *
 * `grantNeedsSafety` is the rule: the adoption of an order serves a grant for signature when the
 * order's agreement takes a grant that allows anything. `grantSafetyMode` says how a deployment
 * takes the two steps. `assertGrantSafetyWiring` is the start check of a production deployment
 * whose pair of texts names them. The setting that turns both steps on for a test deployment, and
 * its own start checks, are the config's (LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX).
 */
import type { GrantNoticeDeps } from "../email/grantNotice";
import type { GuardianEmailRepository } from "../persistence/guardianEmailRepository";
import { type Grant, grantAllowsNothing } from "./grant";
import type { GrantPresenceDeps } from "./grantPresence";
import type { LegalTextSet } from "./texts/sets";

/**
 * What the adoption doors hold of the steps, beside the order deps (`LegalBodyOrderDeps.grantSafety`,
 * wired wherever the order doors are; the doors' check is `grantSafetyDoors.ts`).
 */
export interface GrantSafetyDeps {
  /** LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX: a test deployment requires both steps (`grantSafetyMode`). */
  onSandbox: boolean;
  /** The Guardians' recorded addresses, the one record the address's own doors write. */
  emails: Pick<GuardianEmailRepository, "find" | "recipientsAt">;
  /** The queue of the notice, over the database the outbox, the links and the addresses are in;
   *  undefined where the deployment has no email system. The change doors queue the notice of a
   *  narrowing or a revocation through it too. */
  notice: GrantNoticeDeps | undefined;
  /** The presence check, in World App: the Guardians' World ID sessions, the checks, the requests
   *  this process holds open with World, and World behind its two seams (`grantPresence.ts`). Its
   *  two doors are `grantPresenceDoors.ts`. */
  presence: GrantPresenceDeps;
}

/**
 * True when the adoption of this order serves a grant for signature: the order's agreement takes a
 * grant (`grant` is not null), and that grant allows at least one of the seven kinds of act or
 * sets one of the four acts of the Charter's section 5.6 to anything but not allowed. A grant that
 * only lets the agent receive payment is a grant. A built grant always allows something
 * (`buildGrant` refuses one that allows nothing), so on the Charter this is true of every order;
 * the second half keeps the rule as the Charter states it.
 */
export function grantNeedsSafety(grant: Grant | null): boolean {
  return grant !== null && !grantAllowsNothing(grant.value.choices);
}

/**
 * How a deployment takes the two steps. `presence`: the check, in World App, that the Guardian is
 * present. `notice`: the notice to the Guardian's recorded email address; `when_possible` sends it
 * where the deployment has an email system and the Guardian has a recorded address, and nothing
 * waits for it.
 */
export type GrantSafetyMode = {
  presence: "required" | "not_required";
  notice: "required" | "when_possible";
};

/**
 * The mode of a deployment. A production deployment requires both steps. A test deployment
 * requires neither and sends the notice when it can, unless `onSandbox` (the setting
 * LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX) turns both to required, so the whole flow can be rehearsed
 * off mainnet. The setting is refused on a production deployment at start; it changes nothing
 * there either way.
 */
export function grantSafetyMode(
  environment: "sandbox" | "production",
  onSandbox: boolean,
): GrantSafetyMode {
  if (environment === "production" || onSandbox)
    return { presence: "required", notice: "required" };
  return { presence: "not_required", notice: "when_possible" };
}

/** What the start check reads of the wired deployment: World ID's block and the email system's,
 *  each absent where the deployment does not wire it. */
export interface GrantSafetyWiring {
  readonly world?: { readonly environment: string } | undefined;
  readonly email?: { readonly provider: string } | undefined;
}

/**
 * Throws unless a production deployment can take the steps its pair of texts names: the presence
 * check needs World ID wired and set for production, and the notice needs the email system wired
 * with the provider's sender (the console sender sends nothing). Read off the wired deployment,
 * never off a setting's text. A test deployment is not held here: there the steps are required only
 * with LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX, which the config holds to its own start checks.
 */
export function assertGrantSafetyWiring(
  set: Pick<LegalTextSet, "agreement" | "productionNeeds">,
  environment: "sandbox" | "production",
  wired: GrantSafetyWiring,
): void {
  if (environment !== "production") return;
  const { version } = set.agreement.text;
  if (
    set.productionNeeds.includes("presence_check_at_grant") &&
    wired.world?.environment !== "production"
  )
    throw new Error(
      `Invalid config: LEGAL_BODY_AGREEMENT_VERSION ${version} on a production deployment needs World ID set for production (WORLD_APP_ID, WORLD_RP_ID, WORLD_RP_SIGNING_KEY, WORLD_ENVIRONMENT=production): the presence check before a grant is served for signature rests on it`,
    );
  if (set.productionNeeds.includes("email_notice_at_grant") && wired.email?.provider !== "resend")
    throw new Error(
      `Invalid config: LEGAL_BODY_AGREEMENT_VERSION ${version} on a production deployment needs the email system with the provider's sender (PUBLIC_APP_URL, EMAIL_FROM, EMAIL_POSTAL_ADDRESS, EMAIL_PROVIDER=resend, RESEND_API_KEY, RESEND_WEBHOOK_SECRET): a notice is sent before a grant is served for signature`,
    );
}
