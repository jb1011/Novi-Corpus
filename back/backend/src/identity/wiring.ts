import type Database from "better-sqlite3";
import type { AccessDeps } from "../access/access";
import { StripeIdentityClient } from "../adapters/stripe/identityClient";
import type { StripeIdentityWebhookDeps } from "../api/routes/stripeIdentityWebhook";
import type { WorldIdDeps } from "../api/routes/worldId";
import { type Config, legalBodyEnvironment } from "../config/env";
import { SqliteIdentityRepository } from "../persistence/identityRepository";
import { SqliteIdentitySessionRepository } from "../persistence/identitySessionRepository";
import { SqliteScreeningRepository } from "../persistence/screeningRepository";
import { OpenSanctionsPersonScreener } from "../screening/personScreener";
import type { TaskTracker } from "../util/taskTracker";
import type { IdentityGuardianScopeDeps, IdentitySessionDeps } from "./sessions";
import type { IdentityDeps } from "./state";

/**
 * THE IDENTITY CHECK'S WIRING: what the API process builds from its config for the guardian
 * identity record, the automatic identity check and its webhook. `main.ts` hands `identity`,
 * `identityCheck` and `stripeIdentity` to `buildApiApp`, and `identityCheck` to
 * `buildScheduledJobs`; built here, once, so the rules that bind them hold by construction:
 *
 * - The record is built wherever the PII key is set (the names of record are sealed under it),
 *   and it is ONE object: the check's `identity` is the record itself, so a check it completes is
 *   the one `/world-id/me` and the gate read. It is `automatic` exactly where the Stripe block is
 *   set.
 * - The check and its webhook are built only where the Stripe block is set, both on this
 *   deployment's environment (`legalBodyEnvironment`): the app's build refuses two that differ.
 * - The screener is built only with the OpenSanctions key; the boot rule requires the key on a
 *   production deployment with the Stripe block, so only a sandbox goes without. With it, each
 *   screen that gives a verdict is recorded in the screenings table (`recordScreen`): the
 *   Guardian's name, at the moment `identity_check`, with no entry. A record only: it holds
 *   nobody, and the hit is decided on the identity record.
 * - The record and the sessions table are read through `db`, the API process's one connection:
 *   the service's transactions span both.
 * - The check asks where the Guardian lives as the residence doors ask it (`guardianScope`): over
 *   the one record of declarations `main.ts` builds for them, with the same pair of texts and the
 *   same switch, read with the check's own environment, which is theirs.
 * - The check holds the access list the process built, the same object the app and the doors
 *   hold: where it is required, an account not on it starts no check.
 *
 * Nothing here reveals a secret: the provider client and the screener hold the config's
 * wrappers, and the webhook is handed them as they are.
 */

/** The guardian identity record as this process builds it: the name fingerprint's key rides on
 *  it, for the session service. */
export type IdentityRecordDeps = IdentityDeps & { nameHmacKey: Buffer };

export interface IdentityWiring {
  /** `ApiDeps.identity`: where the PII key is set. */
  identity: IdentityRecordDeps | undefined;
  /** `ApiDeps.identityCheck` and the scheduler's `identitySessions`: where the Stripe block is
   *  set. Its `identity` is `identity` above, the same object. */
  identityCheck: IdentitySessionDeps | undefined;
  /** `ApiDeps.stripeIdentity`: the webhook's secrets, on the identity check's environment. */
  stripeIdentity: StripeIdentityWebhookDeps | undefined;
}

type WiringConfig = Pick<
  Config,
  "pii" | "identity" | "stripeIdentity" | "screening" | "webOrigin" | "arcNetwork"
>;

/**
 * Build the identity record, the identity check and its webhook's deps from `cfg`, over `db`.
 * `world` is the World deps the process already built (or none); `tasks` is the tracker the
 * webhook's reads run on, which the process drains on SIGTERM; `guardianScope` is where the
 * Guardian lives, which the check carries as it is handed; `access` is the access list the
 * process built (or none), handed to the check as it is.
 */
export function identityWiringOf(
  cfg: WiringConfig,
  db: Database.Database,
  world: WorldIdDeps | undefined,
  tasks: TaskTracker,
  guardianScope: IdentityGuardianScopeDeps,
  access?: AccessDeps,
): IdentityWiring {
  const stripe = cfg.stripeIdentity;
  if (!cfg.pii) {
    // `loadConfig` refuses the Stripe block without the PII key; said again here, since a check
    // with no record would complete nothing.
    if (stripe) throw new Error("identity wiring: the Stripe Identity block needs the PII key");
    return { identity: undefined, identityCheck: undefined, stripeIdentity: undefined };
  }
  // `loadConfig` refuses the PII key without the fingerprint's key.
  const nameHmacKey = cfg.identity.nameHmacKey;
  if (!nameHmacKey)
    throw new Error("identity wiring: the PII key is set but IDENTITY_NAME_HMAC_KEY is not");

  const identity: IdentityRecordDeps = {
    repo: new SqliteIdentityRepository(db),
    pii: cfg.pii,
    reverifyYears: cfg.identity.reverifyYears,
    blockedCountries: cfg.identity.blockedCountries,
    nameHmacKey,
    automatic: stripe !== undefined,
  };
  if (!stripe) return { identity, identityCheck: undefined, stripeIdentity: undefined };

  // One value for both blocks.
  const environment = legalBodyEnvironment(cfg);
  const openSanctions = cfg.screening?.openSanctions;
  const identityCheck: IdentitySessionDeps = {
    identity,
    world,
    guardianScope,
    sessions: new SqliteIdentitySessionRepository(db),
    provider: new StripeIdentityClient({ key: stripe.key }),
    screener: openSanctions
      ? new OpenSanctionsPersonScreener({
          apiKey: openSanctions.apiKey,
          dataset: openSanctions.dataset,
          threshold: openSanctions.threshold,
        })
      : undefined,
    recordScreen: openSanctions
      ? recordScreenOf(
          db,
          environment,
          `${openSanctions.dataset}/logic-v2/${openSanctions.threshold}`,
        )
      : undefined,
    environment,
    webOrigin: cfg.webOrigin,
    limits: {
      sessionDays: cfg.identity.sessionDays,
      maxPerDay: cfg.identity.sessionMaxPerDay,
      attemptsPerSession: cfg.identity.attemptsPerSession,
      redactAfterDays: cfg.identity.redactAfterDays,
    },
    tasks,
    access,
  };
  const stripeIdentity: StripeIdentityWebhookDeps = {
    webhookSecret: stripe.webhookSecret,
    webhookSecretPrevious: stripe.webhookSecretPrevious,
    environment,
  };
  return { identity, identityCheck, stripeIdentity };
}

/**
 * The identity check's screen as a row of the screenings table: the Guardian's name (the key
 * `guardian`, never the name), at the moment `identity_check`, by `opensanctions` against
 * `scope`, with no entry, since the screen keeps none. A hit is recorded partial: what the
 * provider matched is not on the row.
 */
function recordScreenOf(
  db: Database.Database,
  environment: "sandbox" | "production",
  scope: string,
): NonNullable<IdentitySessionDeps["recordScreen"]> {
  const screenings = new SqliteScreeningRepository(db);
  return ({ tenantId, verdict, at }) => {
    screenings.appendScreened({
      tenantId,
      kind: "person",
      key: "guardian",
      moment: "identity_check",
      provider: "opensanctions",
      providerScope: scope,
      result: verdict,
      matches: [],
      partial: verdict === "hit",
      environment,
      at,
    });
  };
}

/**
 * The boot line, where the Stripe block is set: the provider's mode, and whether the check is
 * offered (a sandbox, where the gate stays skipped) or required (production). Never the key or a
 * secret.
 */
export function identityCheckBootLine(
  cfg: Pick<Config, "stripeIdentity" | "arcNetwork">,
): string | undefined {
  if (!cfg.stripeIdentity) return undefined;
  const need = legalBodyEnvironment(cfg) === "production" ? "required" : "offered";
  return `⚠ identity check: automatic (stripe, ${cfg.stripeIdentity.mode}), ${need}`;
}
