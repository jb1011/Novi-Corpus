/**
 * The access list's switch (`cfg.accessList.required`, ACCESS_LIST_REQUIRED): unset or blank, on
 * for ARC_NETWORK=mainnet and off elsewhere; written out, as written; anything but true or false
 * refuses to start.
 *
 * The two environments are screeningEnv.test.ts's. Every key here is a placeholder or one of
 * anvil's published test accounts, never a real one.
 */
import { expect, test } from "vitest";
import { loadConfig, redact } from "../../src/config/env";
import { SCREENING_PRODUCTION_ENV } from "../helpers/prodEnv";

const BASE = {
  PLATFORM_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  CUSTOMER_PRIVATE_KEY: `0x${"2".repeat(64)}`,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_TESTNET_RPC_URL: "http://localhost:8545",
};

/** Controller mode with the full-product factory named: what the legal-body factory requires. */
const CONTROLLER_MODE = {
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
  CONTROLLER_DEPLOY_BLOCK: "10",
  FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
};

/** A mainnet deployment with the legal-body feature on that boots. */
const MAINNET = {
  ...SCREENING_PRODUCTION_ENV,
  ...BASE,
  ...CONTROLLER_MODE,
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

test("unset on testnet: false", () => {
  expect(loadConfig(BASE).accessList).toEqual({ required: false });
  expect(loadConfig({ ...BASE, ARC_NETWORK: "testnet" }).accessList).toEqual({ required: false });
  // A blank value is no value.
  expect(loadConfig({ ...BASE, ACCESS_LIST_REQUIRED: " " }).accessList).toEqual({
    required: false,
  });
});

test("unset on mainnet: true", () => {
  expect(loadConfig(MAINNET).accessList).toEqual({ required: true });
  expect(loadConfig({ ...MAINNET, ACCESS_LIST_REQUIRED: "" }).accessList).toEqual({
    required: true,
  });
});

test("ACCESS_LIST_REQUIRED=false on mainnet: false", () => {
  expect(loadConfig({ ...MAINNET, ACCESS_LIST_REQUIRED: "false" }).accessList).toEqual({
    required: false,
  });
});

test("=true on testnet: true", () => {
  expect(loadConfig({ ...BASE, ACCESS_LIST_REQUIRED: "true" }).accessList).toEqual({
    required: true,
  });
});

test("=maybe refuses to start", () => {
  expect(() => loadConfig({ ...BASE, ACCESS_LIST_REQUIRED: "maybe" })).toThrow(
    /ACCESS_LIST_REQUIRED must be true\|false/,
  );
  expect(() => loadConfig({ ...MAINNET, ACCESS_LIST_REQUIRED: "maybe" })).toThrow(
    /ACCESS_LIST_REQUIRED must be true\|false/,
  );
});

test("redact keeps accessList as it is", () => {
  expect(redact(loadConfig(MAINNET)).accessList).toEqual({ required: true });
  expect(redact(loadConfig(BASE)).accessList).toEqual({ required: false });
});
