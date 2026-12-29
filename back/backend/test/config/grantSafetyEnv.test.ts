/**
 * The setting LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX, which turns on, for a test deployment, the two
 * steps a production deployment takes before it serves a grant for the Guardian Wallet's
 * signature. Off unless written true. A production deployment takes the steps always, so the
 * setting written there is refused as a stray, on or off. On a test deployment with it on, the
 * steps must be able to run: World ID wired, and an email system (the console sender is enough).
 *
 * And the start of a production deployment on the October texts, which serves no grant: it needs
 * neither World ID set for production nor the email system for these steps. (A production
 * deployment always wires World ID's block, for the identity floor of production formation; its
 * World environment is its own.) On the Charter the same deployment is refused first for the needs
 * not built; past them, the pair's start check reads the blocks the loaded config wired, as the
 * start hands it the config.
 *
 * Every key and secret here is a placeholder or one of anvil's published test accounts.
 */
import { expect, test } from "vitest";
import { legalBodyEnvironment, loadConfig } from "../../src/config/env";
import { assertGrantSafetyWiring } from "../../src/legalBody/grantSafety";
import {
  CHARTER_LEGAL_TEXTS,
  PRODUCTION_NEEDS_BUILT,
  assertProductionNeedsBuilt,
  octoberLegalTexts,
} from "../../src/legalBody/texts/sets";
import { SCREENING_PRODUCTION_ENV } from "../helpers/prodEnv";

const BASE = {
  ARC_TESTNET_RPC_URL: "https://rpc.example",
  PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
};

/** The legal-body feature on a test deployment: controller mode, both factories. */
const SANDBOX = {
  ...BASE,
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
  CONTROLLER_DEPLOY_BLOCK: "10",
  FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
  LEGAL_BODY_FACTORY_ADDRESS: "0x3333333333333333333333333333333333333333",
};

/** World ID's three portal credentials: the block is wired with all three. */
const WORLD = {
  WORLD_APP_ID: "app_staging_1",
  WORLD_RP_ID: "app.example",
  WORLD_RP_SIGNING_KEY: "0xsigning",
  WORLD_ENVIRONMENT: "sandbox",
};

/** The email system with the console sender. */
const CONSOLE_EMAIL = {
  PUBLIC_APP_URL: "https://www.example.com",
  EMAIL_FROM: "Novi Corpus <notices@example.com>",
  EMAIL_POSTAL_ADDRESS: "1 Example Street, Suite 100, Dover, DE 19901, USA",
};

/** The same feature on a production deployment that boots, as `identityEnv.test.ts` builds it,
 *  with no email system, and World ID's block (which production formation requires) set to World's
 *  staging environment, not to production. The door checks' names key and wallet provider, which
 *  every production deployment needs to boot, spread first. */
const MAINNET = {
  ...SCREENING_PRODUCTION_ENV,
  ...SANDBOX,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_NETWORK: "mainnet",
  ARC_CHAIN_ID: "8004",
  ...WORLD,
  WORLD_ENVIRONMENT: "staging",
  WORLD_REQUIRE_GUARDIAN: "true",
  WORLD_MAX_COMPANIES_PER_HUMAN: "3",
  DOOLA_ENVIRONMENT: "production",
  DOOLA_API_KEY: "dk_live_key",
  DOOLA_WEBHOOK_SECRET: "whsec_live",
  FORMATION_PII_KEY: Buffer.alloc(32, 7).toString("base64"),
  IDENTITY_NAME_HMAC_KEY: Buffer.alloc(32, 5).toString("hex"),
  /** anvil's published account #0. */
  NOVI_ATTESTATION_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  FUNNEL_SALT: "0f".repeat(32),
  WEBSITE_CALLER_SECRET: "11".repeat(32),
};

const ON_PRODUCTION_REFUSAL =
  "Invalid config: LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX is set on a production deployment (ARC_NETWORK=mainnet): there the steps before a grant is served for signature always apply (unset it)";
const NO_WORLD_REFUSAL =
  "Invalid config: LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX is on, so this deployment needs World ID (WORLD_APP_ID, WORLD_RP_ID, WORLD_RP_SIGNING_KEY): the presence check before a grant rests on it";
const NO_EMAIL_REFUSAL =
  "Invalid config: LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX is on, so this deployment needs an email system (PUBLIC_APP_URL, EMAIL_FROM, EMAIL_POSTAL_ADDRESS): a notice is sent before a grant is served";

const withSetting = (env: Record<string, string>, value: string) => ({
  ...env,
  LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX: value,
});

test("unset or blank, the setting is off", () => {
  expect(loadConfig(SANDBOX).legalBodyGrantSafetyOnSandbox).toBe(false);
  for (const blank of ["", "   "])
    expect(loadConfig(withSetting(SANDBOX, blank)).legalBodyGrantSafetyOnSandbox).toBe(false);
});

test("true and false are read as written; any other value refuses boot", () => {
  const wired = { ...SANDBOX, ...WORLD, ...CONSOLE_EMAIL };
  for (const on of ["true", "TRUE", "1", "yes"])
    expect(loadConfig(withSetting(wired, on)).legalBodyGrantSafetyOnSandbox, on).toBe(true);
  for (const off of ["false", "0", "no"])
    expect(loadConfig(withSetting(SANDBOX, off)).legalBodyGrantSafetyOnSandbox, off).toBe(false);
  expect(() => loadConfig(withSetting(wired, "on"))).toThrow(
    new Error('Invalid config: LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX must be true|false (got "on")'),
  );
});

test("on a production deployment the setting is refused as a stray, on or off", () => {
  expect(legalBodyEnvironment(loadConfig(MAINNET))).toBe("production");
  for (const value of ["true", "false"])
    expect(() => loadConfig(withSetting(MAINNET, value)), value).toThrow(
      new Error(ON_PRODUCTION_REFUSAL),
    );
  // Blank is unset: nothing is written.
  expect(loadConfig(withSetting(MAINNET, "")).legalBodyGrantSafetyOnSandbox).toBe(false);
});

test("with the setting on, a test deployment needs World ID wired", () => {
  expect(() => loadConfig(withSetting({ ...SANDBOX, ...CONSOLE_EMAIL }, "true"))).toThrow(
    new Error(NO_WORLD_REFUSAL),
  );
  // Two of the three credentials wire nothing.
  const { WORLD_RP_SIGNING_KEY: _, ...twoOfThree } = WORLD;
  expect(() =>
    loadConfig(withSetting({ ...SANDBOX, ...twoOfThree, ...CONSOLE_EMAIL }, "true")),
  ).toThrow(new Error(NO_WORLD_REFUSAL));
});

test("with the setting on, a test deployment needs an email system, and the console sender is enough", () => {
  expect(() => loadConfig(withSetting({ ...SANDBOX, ...WORLD }, "true"))).toThrow(
    new Error(NO_EMAIL_REFUSAL),
  );
  const cfg = loadConfig(withSetting({ ...SANDBOX, ...WORLD, ...CONSOLE_EMAIL }, "true"));
  expect(cfg.legalBodyGrantSafetyOnSandbox).toBe(true);
  expect(cfg.email?.provider).toBe("console");
  expect(cfg.world?.environment).toBe("sandbox");
});

test("with the setting on and neither wired, World ID is named first", () => {
  expect(() => loadConfig(withSetting(SANDBOX, "true"))).toThrow(new Error(NO_WORLD_REFUSAL));
});

test("with the setting off, a test deployment boots with neither World ID nor email, as before", () => {
  const cfg = loadConfig(withSetting(SANDBOX, "false"));
  expect(cfg.world).toBeUndefined();
  expect(cfg.email).toBeUndefined();
});

test("a production deployment on the October texts starts with neither World ID set for production nor email", () => {
  const cfg = loadConfig(MAINNET);
  expect(cfg.world?.environment).toBe("staging");
  expect(cfg.email).toBeUndefined();
  const environment = legalBodyEnvironment(cfg);
  expect(environment).toBe("production");
  // The start's checks of the pair, in its order.
  const october = octoberLegalTexts();
  expect(() =>
    assertProductionNeedsBuilt(october, environment, PRODUCTION_NEEDS_BUILT),
  ).not.toThrow();
  expect(() => assertGrantSafetyWiring(october, environment, cfg)).not.toThrow();
});

test("on the Charter, the same production deployment is refused first for the needs not built", () => {
  const cfg = loadConfig(MAINNET);
  expect(() =>
    assertProductionNeedsBuilt(
      CHARTER_LEGAL_TEXTS,
      legalBodyEnvironment(cfg),
      PRODUCTION_NEEDS_BUILT,
    ),
  ).toThrow(
    new Error(
      "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 cannot be served on a production deployment yet. Not built: the presence check before a grant is served for signature",
    ),
  );
});

test("past its needs, the Charter's start check reads what the loaded config wired: World ID set for production, then the provider's sender", () => {
  const production = legalBodyEnvironment(loadConfig(MAINNET));
  const check = (env: Record<string, string>) => () =>
    assertGrantSafetyWiring(CHARTER_LEGAL_TEXTS, production, loadConfig(env));
  // World ID's block is wired, on World's staging environment.
  expect(check(MAINNET)).toThrow(
    /^Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 on a production deployment needs World ID set for production /,
  );
  const worldProduction = { ...MAINNET, WORLD_ENVIRONMENT: "production" };
  const emailRefusal =
    /^Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 on a production deployment needs the email system with the provider's sender /;
  expect(check(worldProduction)).toThrow(emailRefusal);
  // The console sender, written out as a production deployment must, sends nothing.
  expect(check({ ...worldProduction, ...CONSOLE_EMAIL, EMAIL_PROVIDER: "console" })).toThrow(
    emailRefusal,
  );
  expect(
    check({
      ...worldProduction,
      ...CONSOLE_EMAIL,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_placeholder_key_000",
      RESEND_WEBHOOK_SECRET: "whsec_cGxhY2Vob2xkZXJzZWNyZXQ=",
    }),
  ).not.toThrow();
});
