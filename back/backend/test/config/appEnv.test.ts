/**
 * APP_ENV=local runs World ID against World's sandbox. production, or unset, leaves the
 * World block as written. Production formation refuses local.
 *
 * Every key here is a placeholder, never a real one.
 */
import { expect, test } from "vitest";
import { loadConfig } from "../../src/config/env";
import { SCREENING_PRODUCTION_ENV } from "../helpers/prodEnv";

const BASE = {
  PLATFORM_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_TESTNET_RPC_URL: "http://localhost:8545",
};

const WORLD = {
  WORLD_APP_ID: "app_1",
  WORLD_RP_ID: "app.example",
  WORLD_RP_SIGNING_KEY: "0xsigning",
  WORLD_REQUIRE_GUARDIAN: "true",
};

test("local forces the World sandbox and the sandbox action", () => {
  const cfg = loadConfig({ ...BASE, ...WORLD, APP_ENV: "local", WORLD_ENVIRONMENT: "production" });
  expect(cfg.world?.environment).toBe("sandbox");
  expect(cfg.world?.action).toBe("guardian-sandbox");
});

test("local keeps a World action that was written out", () => {
  const cfg = loadConfig({
    ...BASE,
    ...WORLD,
    APP_ENV: "local",
    WORLD_ACTION: "guardian-sandbox-2",
  });
  expect(cfg.world?.action).toBe("guardian-sandbox-2");
});

test("production leaves the World environment and action as written", () => {
  const cfg = loadConfig({
    ...BASE,
    ...WORLD,
    APP_ENV: "production",
    WORLD_ENVIRONMENT: "production",
    WORLD_ACTION: "guardian",
  });
  expect(cfg.world?.environment).toBe("production");
  expect(cfg.world?.action).toBe("guardian");
});

test("unset leaves the World environment and action as written", () => {
  const cfg = loadConfig({
    ...BASE,
    ...WORLD,
    WORLD_ENVIRONMENT: "staging",
    WORLD_ACTION: "guardian",
  });
  expect(cfg.world?.environment).toBe("staging");
  expect(cfg.world?.action).toBe("guardian");
});

test("local refuses production formation", () => {
  expect(() =>
    loadConfig({
      ...SCREENING_PRODUCTION_ENV,
      ...BASE,
      CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
      CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
      CONTROLLER_DEPLOY_BLOCK: "10",
      FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
      LEGAL_BODY_FACTORY_ADDRESS: "0x3333333333333333333333333333333333333333",
      ARC_NETWORK: "mainnet",
      FUNNEL_SALT: "0f".repeat(32),
      ARC_CHAIN_ID: "8004",
      ...WORLD,
      WORLD_MAX_COMPANIES_PER_HUMAN: "3",
      DOOLA_ENVIRONMENT: "production",
      DOOLA_API_KEY: "dk_live_key",
      DOOLA_WEBHOOK_SECRET: "whsec_live",
      FORMATION_PII_KEY: Buffer.alloc(32, 7).toString("base64"),
      IDENTITY_NAME_HMAC_KEY: Buffer.alloc(32, 5).toString("hex"),
      NOVI_ATTESTATION_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      APP_ENV: "local",
    }),
  ).toThrow(/APP_ENV=local cannot run with production formation/);
});
