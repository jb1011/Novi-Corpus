import type Database from "better-sqlite3";
import { type Config, screeningEnvironmentOf } from "../config/env";
import type { PiiKeyring } from "../formation/pii";
import {
  type ScreeningProvider,
  type ScreeningRepository,
  SqliteScreeningRepository,
} from "../persistence/screeningRepository";
import { OpenSanctionsMatch } from "./openSanctionsMatch";
import {
  type NameScreener,
  OpenSanctionsNameScreener,
  OpenSanctionsWalletScreener,
  SCREENER_RESULT_LIMIT,
  type WalletScreener,
  sandboxScreeners,
} from "./screeners";

/**
 * THE DOOR CHECKS' WIRING: what a process builds from its config for the checks of company names
 * and wallets, once, so the rules that bind them hold by construction.
 *
 * - The environment is the formed door's (`screeningEnvironmentOf`): production when the network
 *   or doola's pin is production. The start rule (`assertScreeningConfig`) reads the same one.
 * - Production enforces, with the names' provider and the wallet provider the setting names: two
 *   clients of the match API, one per error line, each asking for `SCREENER_RESULT_LIMIT`
 *   results. The person check keeps its own client (`src/identity/wiring.ts`).
 * - A sandbox enforces only with the switch on, and then with the test screeners, which call
 *   nobody. With it off nothing is built and nothing is enforced.
 * - The ages come from the validated whole-day periods only: each kind's re-check period, and its
 *   max age, the period plus `SCREENING_GRACE_DAYS`. A clear verdict older than its max age reads
 *   pending, so an age that is not a positive number would hold every door: refused here.
 * - The deps carry the config's PII keyring (`cfg.pii`), which seals the name a company-name hit
 *   checked (`sealedName.ts`). Without one, a hit holds all the same and no name is kept.
 *
 * Nothing here reveals a key: the clients hold the config's wrappers, and the boot line says only
 * whether names are kept.
 */

/** Days a clear verdict stays good after its re-check period. A constant, not a setting. */
export const SCREENING_GRACE_DAYS = 6;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The settings' defaults on a sandbox (`env.ts`), for a config built without the block. */
const SANDBOX_DEFAULTS = { nameRecheckDays: 30, walletRecheckDays: 1, onSandbox: false };

export interface ScreeningDeps {
  repo: ScreeningRepository;
  names: NameScreener | undefined;
  wallets: WalletScreener | undefined;
  environment: "sandbox" | "production";
  /** Production: true. A sandbox: the switch. False, the gate returns at once. */
  enforce: boolean;
  /** Each kind's re-check period, in ms: `name` for company names, `wallet`. */
  recheckMs: { name: number; wallet: number };
  /** Each kind's max age of a clear verdict, in ms: its period plus `SCREENING_GRACE_DAYS`. */
  maxAgeMs: { name: number; wallet: number };
  now?: () => number;
  /** The keyring a company-name hit's name is sealed under. Absent: no name is kept. */
  pii?: PiiKeyring;
}

type ScreeningConfig = Pick<Config, "arcNetwork" | "doola" | "screening" | "doorScreening" | "pii">;

/** What a config asks for, before anything is built: shared by the wiring and its boot line. */
interface ScreeningPlan {
  environment: "sandbox" | "production";
  enforce: boolean;
  names: ScreeningProvider | null;
  wallets: ScreeningProvider | null;
  nameRecheckDays: number;
  walletRecheckDays: number;
  /** Production only: the match API's settings, the names' provider's. */
  openSanctions?: OpenSanctionsSettings;
}

type OpenSanctionsSettings = NonNullable<NonNullable<Config["screening"]>["openSanctions"]>;

/** The validated re-check periods a config asks for, in whole days. */
function periodsOf(cfg: ScreeningConfig): { nameRecheckDays: number; walletRecheckDays: number } {
  const block = cfg.doorScreening ?? SANDBOX_DEFAULTS;
  return {
    nameRecheckDays: wholeDays(block.nameRecheckDays, "the names' re-check period"),
    walletRecheckDays: wholeDays(block.walletRecheckDays, "the wallets' re-check period"),
  };
}

/** Each kind's max age of a clear verdict, in ms: its period plus `SCREENING_GRACE_DAYS`. */
const maxAgesOf = (periods: { nameRecheckDays: number; walletRecheckDays: number }) => ({
  name: (periods.nameRecheckDays + SCREENING_GRACE_DAYS) * DAY_MS,
  wallet: (periods.walletRecheckDays + SCREENING_GRACE_DAYS) * DAY_MS,
});

function planOf(cfg: ScreeningConfig): ScreeningPlan {
  const environment = screeningEnvironmentOf(cfg);
  const block = cfg.doorScreening ?? SANDBOX_DEFAULTS;
  const periods = periodsOf(cfg);
  if (environment === "production") {
    // `assertScreeningConfig` refuses both at boot; said again here, since a production gate with
    // no screener would hold every door.
    const openSanctions = cfg.screening?.openSanctions;
    if (!openSanctions)
      throw new Error("screening wiring: a production deployment needs OPENSANCTIONS_API_KEY");
    const wallets = cfg.doorScreening?.walletProvider;
    if (wallets === undefined)
      throw new Error("screening wiring: a production deployment needs SCREENING_WALLET_PROVIDER");
    return {
      environment,
      enforce: true,
      names: "opensanctions",
      wallets,
      ...periods,
      openSanctions,
    };
  }
  if (block.onSandbox)
    return { environment, enforce: true, names: "sandbox", wallets: "sandbox", ...periods };
  return { environment, enforce: false, names: null, wallets: null, ...periods };
}

/** A re-check period as read: a whole number of days from 1 to 90 (the settings' range). */
function wholeDays(days: number, what: string): number {
  if (!Number.isSafeInteger(days) || days < 1 || days > 90)
    throw new Error(`screening wiring: ${what} must be a whole number of days from 1 to 90`);
  return days;
}

/**
 * Build the door checks' deps from `cfg`, over `db`. Always returns them: on a sandbox with the
 * switch off they enforce nothing and carry no screener.
 */
export function screeningWiringOf(cfg: ScreeningConfig, db: Database.Database): ScreeningDeps {
  const plan = planOf(cfg);
  const deps = {
    repo: new SqliteScreeningRepository(db),
    environment: plan.environment,
    enforce: plan.enforce,
    recheckMs: {
      name: plan.nameRecheckDays * DAY_MS,
      wallet: plan.walletRecheckDays * DAY_MS,
    },
    maxAgeMs: maxAgesOf(plan),
    pii: cfg.pii,
  };
  if (plan.names === "sandbox") return { ...deps, ...sandboxScreeners() };
  const openSanctions = plan.openSanctions;
  if (openSanctions === undefined) return { ...deps, names: undefined, wallets: undefined };

  // Production.
  if (plan.wallets === "trm")
    throw new Error("screening wiring: the trm wallet screener is not built yet");
  const clientFor = (errorEvent: string) =>
    new OpenSanctionsMatch({
      apiKey: openSanctions.apiKey,
      dataset: openSanctions.dataset,
      threshold: openSanctions.threshold,
      limit: SCREENER_RESULT_LIMIT,
      errorEvent,
    });
  return {
    ...deps,
    names: new OpenSanctionsNameScreener(clientFor("name_screen_error")),
    wallets: new OpenSanctionsWalletScreener(clientFor("wallet_screen_error")),
  };
}

/**
 * What a reader of the screenings needs to read a state as the doors read it, and nothing to
 * screen with: the environment (`screeningEnvironmentOf`) and each kind's max age, from the
 * validated periods. Builds no screener and asks for no provider's key, so it reads on any
 * deployment, one whose provider is a paid one or not built yet included (`account:show`).
 */
export function screeningReadOf(cfg: ScreeningConfig): {
  environment: "sandbox" | "production";
  maxAgeMs: { name: number; wallet: number };
} {
  return { environment: screeningEnvironmentOf(cfg), maxAgeMs: maxAgesOf(periodsOf(cfg)) };
}

/**
 * The boot line, `screening_configured`: whether the doors enforce, who checks the names and the
 * wallets (null: nobody), the periods in force, the grace, and `keepsNames`: whether a company-name
 * hit keeps the name it checked, sealed (the checks enforce and the box holds a PII key). Never a
 * key.
 */
export function screeningBootLine(cfg: ScreeningConfig): Record<string, unknown> {
  const plan = planOf(cfg);
  return {
    enforce: plan.enforce,
    names: plan.names,
    wallets: plan.wallets,
    nameRecheckDays: plan.nameRecheckDays,
    walletRecheckDays: plan.walletRecheckDays,
    graceDays: SCREENING_GRACE_DAYS,
    keepsNames: plan.enforce && cfg.pii !== undefined,
  };
}
