/**
 * The setting LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX, which turns on, for a test deployment, the two
 * steps a production deployment takes where its pair of texts names them: the Guardian's notice
 * shown, and the declaration of where the Guardian lives. Off unless written true. A production
 * deployment takes the steps always, so the setting written there is refused as a stray, on or off.
 * That refusal is the setting's only start check: with it on, a test deployment needs nothing else
 * wired.
 *
 * Every key and secret here is a placeholder or one of anvil's published test accounts.
 */
import { expect, test } from "vitest";
import { legalBodyEnvironment, loadConfig } from "../../src/config/env";
import { guardianScopeMode } from "../../src/legalBody/guardianScope";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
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

/** The same feature on a production deployment that boots, as `grantSafetyEnv.test.ts` builds it.
 *  The door checks' names key and wallet provider, which every production deployment needs to
 *  boot, spread first. */
const MAINNET = {
  ...SCREENING_PRODUCTION_ENV,
  ...SANDBOX,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_NETWORK: "mainnet",
  ARC_CHAIN_ID: "8004",
  WORLD_APP_ID: "app_staging_1",
  WORLD_RP_ID: "app.example",
  WORLD_RP_SIGNING_KEY: "0xsigning",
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
  "Invalid config: LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX is set on a production deployment (ARC_NETWORK=mainnet): there the Guardian's notice and the check of where the Guardian lives always apply (unset it)";

const withSetting = (env: Record<string, string>, value: string) => ({
  ...env,
  LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX: value,
});

test("unset or blank, the setting is off", () => {
  expect(loadConfig(SANDBOX).legalBodyGuardianScopeOnSandbox).toBe(false);
  for (const blank of ["", "   "])
    expect(loadConfig(withSetting(SANDBOX, blank)).legalBodyGuardianScopeOnSandbox).toBe(false);
});

test("true and false are read as written; any other value refuses boot", () => {
  for (const on of ["true", "TRUE", "1", "yes"])
    expect(loadConfig(withSetting(SANDBOX, on)).legalBodyGuardianScopeOnSandbox, on).toBe(true);
  for (const off of ["false", "0", "no"])
    expect(loadConfig(withSetting(SANDBOX, off)).legalBodyGuardianScopeOnSandbox, off).toBe(false);
  expect(() => loadConfig(withSetting(SANDBOX, "on"))).toThrow(
    new Error('Invalid config: LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX must be true|false (got "on")'),
  );
});

test("on a production deployment the setting is refused as a stray, on or off", () => {
  expect(legalBodyEnvironment(loadConfig(MAINNET))).toBe("production");
  for (const value of ["true", "false"])
    expect(() => loadConfig(withSetting(MAINNET, value)), value).toThrow(
      new Error(ON_PRODUCTION_REFUSAL),
    );
  // Blank is unset: nothing is written.
  expect(loadConfig(withSetting(MAINNET, "")).legalBodyGuardianScopeOnSandbox).toBe(false);
});

test("with the setting on, a test deployment boots with nothing else wired, and the Charter asks both steps there", () => {
  const cfg = loadConfig(withSetting(SANDBOX, "true"));
  expect(cfg.world).toBeUndefined();
  expect(cfg.email).toBeUndefined();
  expect(
    guardianScopeMode(
      CHARTER_LEGAL_TEXTS,
      legalBodyEnvironment(cfg),
      cfg.legalBodyGuardianScopeOnSandbox ?? false,
    ),
  ).toEqual({ residence: true, notice: true });
});

test("the setting and the one of the steps before a grant are two settings: neither turns the other on", () => {
  const scopeOnly = loadConfig(withSetting(SANDBOX, "true"));
  expect(scopeOnly.legalBodyGrantSafetyOnSandbox).toBe(false);
  const grantOnly = loadConfig({
    ...SANDBOX,
    WORLD_APP_ID: "app_staging_1",
    WORLD_RP_ID: "app.example",
    WORLD_RP_SIGNING_KEY: "0xsigning",
    PUBLIC_APP_URL: "https://www.example.com",
    EMAIL_FROM: "Novi Corpus <notices@example.com>",
    EMAIL_POSTAL_ADDRESS: "1 Example Street, Suite 100, Dover, DE 19901, USA",
    LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX: "true",
  });
  expect(grantOnly.legalBodyGrantSafetyOnSandbox).toBe(true);
  expect(grantOnly.legalBodyGuardianScopeOnSandbox).toBe(false);
});
