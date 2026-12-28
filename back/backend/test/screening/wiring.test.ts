/**
 * The door checks' wiring (`screeningWiringOf`) and its boot line (`screeningBootLine`): what a
 * deployment builds from its config. What is pinned:
 *  1. which screeners are built: none on a sandbox with the switch off (nothing enforced), the
 *     test screeners on a sandbox with the switch on, the names' provider and the wallet provider
 *     the setting names on production, two clients, one per error line;
 *  2. the environment is the formed door's: a testnet box whose doola pin is production is
 *     production here too;
 *  3. the ages: each kind's re-check period, and its max age (the period plus six days), finite
 *     and positive whatever the provider;
 *  4. the boot line: who screens, the periods in force, whether a name is kept, never a key;
 *  5. the PII keyring the deps carry, which seals the name a company-name hit checked.
 *
 * The database is real (in memory). Nothing here calls a provider: a fetch that answers is faked.
 * Every key is a placeholder, never one a provider issued.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Config, loadConfig } from "../../src/config/env";
import { toSecret } from "../../src/formation/pii";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import {
  OpenSanctionsNameScreener,
  OpenSanctionsWalletScreener,
  SCREENER_RESULT_LIMIT,
} from "../../src/screening/screeners";
import {
  SCREENING_GRACE_DAYS,
  screeningBootLine,
  screeningWiringOf,
} from "../../src/screening/wiring";
import { TEST_PII_RING } from "../helpers/customerCompanyFixtures";
import { SCREENING_PRODUCTION_ENV } from "../helpers/prodEnv";

const DAY = 24 * 60 * 60 * 1000;

const BASE = {
  PLATFORM_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  CUSTOMER_PRIVATE_KEY: `0x${"2".repeat(64)}`,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_TESTNET_RPC_URL: "http://localhost:8545",
};

/** A mainnet deployment with the legal-body feature on that boots, with the door checks' settings
 *  (screeningEnv.test.ts's). */
const MAINNET = {
  ...SCREENING_PRODUCTION_ENV,
  ...BASE,
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
  CONTROLLER_DEPLOY_BLOCK: "10",
  FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
  ARC_NETWORK: "mainnet",
  FUNNEL_SALT: "0f".repeat(32),
  WEBSITE_CALLER_SECRET: "11".repeat(32),
  ARC_CHAIN_ID: "8004",
  WORLD_APP_ID: "app_1",
  WORLD_RP_ID: "app.example",
  WORLD_RP_SIGNING_KEY: "0xsigning",
  WORLD_REQUIRE_GUARDIAN: "true",
  WORLD_MAX_COMPANIES_PER_HUMAN: "3",
  DOOLA_ENVIRONMENT: "production",
  DOOLA_API_KEY: "dk_live_key",
  DOOLA_WEBHOOK_SECRET: "whsec_live",
  FORMATION_PII_KEY: Buffer.alloc(32, 7).toString("base64"),
  IDENTITY_NAME_HMAC_KEY: Buffer.alloc(32, 5).toString("hex"),
  LEGAL_BODY_FACTORY_ADDRESS: "0x3333333333333333333333333333333333333333",
  // anvil's published account #0.
  NOVI_ATTESTATION_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
};

/** A testnet box that files real companies: doola pinned to production, the network a sandbox. */
const TESTNET_DOOLA_PRODUCTION = {
  ...SCREENING_PRODUCTION_ENV,
  ...BASE,
  WORLD_APP_ID: "app_1",
  WORLD_RP_ID: "app.example",
  WORLD_RP_SIGNING_KEY: "0xsigning",
  WORLD_REQUIRE_GUARDIAN: "true",
  WORLD_MAX_COMPANIES_PER_HUMAN: "3",
  DOOLA_ENVIRONMENT: "production",
  DOOLA_API_KEY: "dk_live_key",
  DOOLA_WEBHOOK_SECRET: "whsec_live",
  FORMATION_PII_KEY: Buffer.alloc(32, 7).toString("base64"),
  IDENTITY_NAME_HMAC_KEY: Buffer.alloc(32, 5).toString("hex"),
};

/** A made-up wallet provider key. Never a real one. */
const TRM_KEY = "trm_fixture_not_a_key_0000";
const ADDRESS = `0x${"ab".repeat(20)}`;

/**
 * `cfg` asking for the trm wallet provider, built in code: the start rule refuses trm while this
 * build has no adapter for it, so `loadConfig` never returns such a config.
 */
const withTrm = (cfg: Config): Config => ({
  ...cfg,
  doorScreening: {
    walletProvider: "trm",
    trm: { apiKey: toSecret(TRM_KEY) },
    nameRecheckDays: 30,
    walletRecheckDays: 1,
    onSandbox: false,
  },
});

let db: Database.Database;
beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  db.close();
});

describe("the screeners each deployment builds", () => {
  test("a sandbox with the switch off enforces nothing and builds no screener", () => {
    const deps = screeningWiringOf(loadConfig(BASE), db);
    expect(deps.enforce).toBe(false);
    expect(deps.environment).toBe("sandbox");
    expect(deps.names).toBeUndefined();
    expect(deps.wallets).toBeUndefined();
    expect(deps.repo).toBeInstanceOf(SqliteScreeningRepository);
  });

  test("a sandbox with the switch on uses the sandbox screeners", () => {
    const deps = screeningWiringOf(loadConfig({ ...BASE, SCREENING_ON_SANDBOX: "true" }), db);
    expect(deps.enforce).toBe(true);
    expect(deps.environment).toBe("sandbox");
    expect(deps.names?.provider).toBe("sandbox");
    expect(deps.wallets?.provider).toBe("sandbox");
  });

  test("a sandbox never calls a provider, whatever the setting names", () => {
    const cfg = loadConfig({
      ...BASE,
      ...SCREENING_PRODUCTION_ENV,
      SCREENING_ON_SANDBOX: "true",
    });
    const deps = screeningWiringOf(cfg, db);
    expect(deps.names?.provider).toBe("sandbox");
    expect(deps.wallets?.provider).toBe("sandbox");
  });

  test("production builds the names screener and the wallet screener the setting names", () => {
    const deps = screeningWiringOf(loadConfig(MAINNET), db);
    expect(deps.enforce).toBe(true);
    expect(deps.environment).toBe("production");
    expect(deps.names).toBeInstanceOf(OpenSanctionsNameScreener);
    expect(deps.wallets).toBeInstanceOf(OpenSanctionsWalletScreener);
    expect(deps.names?.provider).toBe("opensanctions");
    expect(deps.wallets?.provider).toBe("opensanctions");
    // The scope the config's dataset and threshold make.
    expect(deps.names?.scope).toBe("default/logic-v2/0.8");
    expect(deps.wallets?.scope).toBe("default/logic-v2/0.8");
  });

  test("production's two screeners are two clients: each asks for twenty-one results and writes its own error line", async () => {
    const urls: string[] = [];
    const keys: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        urls.push(url);
        keys.push(String((init.headers as Record<string, string>).Authorization));
        return new Response("{}", { status: 401 });
      }),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = screeningWiringOf(loadConfig(MAINNET), db);

    expect(
      (await deps.names!.screenName({ schema: "Company", name: "Made Up DAO LLC" })).verdict,
    ).toBe("error");
    expect((await deps.wallets!.screenWallet(ADDRESS)).verdict).toBe("error");

    expect(urls).toHaveLength(2);
    for (const url of urls)
      expect(new URL(url).searchParams.get("limit")).toBe(String(SCREENER_RESULT_LIMIT));
    expect(keys).toEqual([
      `ApiKey ${SCREENING_PRODUCTION_ENV.OPENSANCTIONS_API_KEY}`,
      `ApiKey ${SCREENING_PRODUCTION_ENV.OPENSANCTIONS_API_KEY}`,
    ]);
    const events = log.mock.calls
      .map((args) => String(args[0]))
      .filter((l) => l.startsWith("{"))
      .map((l) => (JSON.parse(l) as Record<string, unknown>).opslog)
      .filter((e) => e !== undefined);
    expect(events).toEqual(["name_screen_error", "wallet_screen_error"]);
  });

  test("trm on production is not built yet: a config that skipped the start rule is refused", () => {
    expect(() => screeningWiringOf(withTrm(loadConfig(MAINNET)), db)).toThrow(/not built yet/);
  });

  test("a testnet box whose doola pin is production is wired as production", () => {
    const deps = screeningWiringOf(loadConfig(TESTNET_DOOLA_PRODUCTION), db);
    expect(deps.environment).toBe("production");
    expect(deps.enforce).toBe(true);
    expect(deps.names).toBeInstanceOf(OpenSanctionsNameScreener);
    expect(deps.wallets).toBeInstanceOf(OpenSanctionsWalletScreener);
  });

  test("a production config that skipped the start rule is refused, never wired without a screener", () => {
    const cfg = loadConfig(MAINNET);
    expect(() => screeningWiringOf({ ...cfg, screening: undefined }, db)).toThrow(
      /OPENSANCTIONS_API_KEY/,
    );
    expect(() => screeningWiringOf({ ...cfg, doorScreening: undefined }, db)).toThrow(
      /SCREENING_WALLET_PROVIDER/,
    );
  });
});

describe("the ages", () => {
  test("the max age of a clear verdict is its period plus six days", () => {
    expect(SCREENING_GRACE_DAYS).toBe(6);
    const deps = screeningWiringOf(loadConfig(BASE), db);
    expect(deps.recheckMs).toEqual({ name: 30 * DAY, wallet: DAY });
    expect(deps.maxAgeMs).toEqual({ name: 36 * DAY, wallet: 7 * DAY });
  });

  test("the wallet period follows the names' with opensanctions, and a set period is kept", () => {
    const os = screeningWiringOf(loadConfig({ ...MAINNET, SCREENING_NAME_RECHECK_DAYS: "7" }), db);
    expect(os.recheckMs).toEqual({ name: 7 * DAY, wallet: 7 * DAY });
    expect(os.maxAgeMs).toEqual({ name: 13 * DAY, wallet: 13 * DAY });
    const set = screeningWiringOf(
      loadConfig({ ...MAINNET, SCREENING_WALLET_RECHECK_DAYS: "2" }),
      db,
    );
    expect(set.recheckMs).toEqual({ name: 30 * DAY, wallet: 2 * DAY });
    expect(set.maxAgeMs).toEqual({ name: 36 * DAY, wallet: 8 * DAY });
  });

  test("every age is a finite positive number, whatever the wallet provider", () => {
    const configs: Config[] = [
      withTrm(loadConfig(BASE)),
      loadConfig({ ...BASE, SCREENING_WALLET_PROVIDER: "opensanctions" }),
      loadConfig(BASE),
      loadConfig(MAINNET),
      // A config built in code without the block reads as a sandbox's defaults.
      { ...loadConfig(BASE), doorScreening: undefined },
    ];
    for (const cfg of configs) {
      const deps = screeningWiringOf(cfg, db);
      for (const ms of [
        deps.recheckMs.name,
        deps.recheckMs.wallet,
        deps.maxAgeMs.name,
        deps.maxAgeMs.wallet,
      ]) {
        expect(Number.isFinite(ms)).toBe(true);
        expect(ms).toBeGreaterThan(0);
      }
    }
  });

  test("a config built without the block reads as a sandbox with the settings' defaults", () => {
    const loaded = screeningWiringOf(loadConfig(BASE), db);
    const bare = screeningWiringOf({ ...loadConfig(BASE), doorScreening: undefined }, db);
    expect(bare.enforce).toBe(false);
    expect(bare.names).toBeUndefined();
    expect(bare.wallets).toBeUndefined();
    expect(bare.recheckMs).toEqual(loaded.recheckMs);
    expect(bare.maxAgeMs).toEqual(loaded.maxAgeMs);
  });

  test("a period that is not a whole number of days from 1 to 90 is refused, never turned into an age", () => {
    const cfg = loadConfig(BASE);
    for (const bad of [0, 91, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const block = { nameRecheckDays: 30, walletRecheckDays: 1, onSandbox: false };
      expect(() =>
        screeningWiringOf({ ...cfg, doorScreening: { ...block, nameRecheckDays: bad } }, db),
      ).toThrow(/re-check period/);
      expect(() =>
        screeningWiringOf({ ...cfg, doorScreening: { ...block, walletRecheckDays: bad } }, db),
      ).toThrow(/re-check period/);
    }
  });
});

describe("the boot line", () => {
  test("the boot line prints the wallet period in force", () => {
    const cfg = loadConfig({ ...BASE, SCREENING_WALLET_PROVIDER: "opensanctions" });
    expect(screeningBootLine(cfg)).toMatchObject({ walletRecheckDays: 30, graceDays: 6 });
  });

  test("production: both providers, enforced, the periods, never a key", () => {
    const cfg = loadConfig({ ...MAINNET, TRM_API_KEY: TRM_KEY });
    const line = screeningBootLine(cfg);
    expect(line).toEqual({
      enforce: true,
      names: "opensanctions",
      wallets: "opensanctions",
      nameRecheckDays: 30,
      walletRecheckDays: 30,
      graceDays: 6,
      keepsNames: true,
    });
    expect(JSON.stringify(line)).not.toContain(TRM_KEY);
    expect(JSON.stringify(line)).not.toContain(SCREENING_PRODUCTION_ENV.OPENSANCTIONS_API_KEY);
  });

  test("production with trm names trm, and the wallets' day", () => {
    const cfg = withTrm(loadConfig(MAINNET));
    expect(screeningBootLine(cfg)).toEqual({
      enforce: true,
      names: "opensanctions",
      wallets: "trm",
      nameRecheckDays: 30,
      walletRecheckDays: 1,
      graceDays: 6,
      keepsNames: true,
    });
  });

  test("a sandbox: nobody screens with the switch off, the test screeners with it on", () => {
    expect(screeningBootLine(loadConfig(BASE))).toEqual({
      enforce: false,
      names: null,
      wallets: null,
      nameRecheckDays: 30,
      walletRecheckDays: 1,
      graceDays: 6,
      keepsNames: false,
    });
    expect(screeningBootLine(loadConfig({ ...BASE, SCREENING_ON_SANDBOX: "true" }))).toMatchObject({
      enforce: true,
      names: "sandbox",
      wallets: "sandbox",
    });
  });

  test("the deps carry the config's keyring, and the boot line says whether names are kept", () => {
    const mainnet = loadConfig(MAINNET);
    expect(mainnet.pii).toBeDefined();
    expect(screeningWiringOf(mainnet, db).pii).toBe(mainnet.pii);
    expect(screeningBootLine(mainnet).keepsNames).toBe(true);

    const base = loadConfig(BASE);
    expect(screeningWiringOf(base, db).pii).toBeUndefined();
    expect(screeningBootLine(base).keepsNames).toBe(false);

    const switchedOn = {
      ...loadConfig({ ...BASE, SCREENING_ON_SANDBOX: "true" }),
      pii: TEST_PII_RING,
    };
    expect(screeningWiringOf(switchedOn, db).pii).toBe(TEST_PII_RING);
    expect(screeningBootLine(switchedOn).keepsNames).toBe(true);
    // A key on a box that checks nothing keeps nothing: no hit is written there.
    expect(screeningBootLine({ ...base, pii: TEST_PII_RING }).keepsNames).toBe(false);
    // The switch on with no key: the hits hold, and no name is kept.
    expect(
      screeningBootLine(loadConfig({ ...BASE, SCREENING_ON_SANDBOX: "true" })).keepsNames,
    ).toBe(false);
  });
});
