/**
 * LEGAL_BODY_START_VERSION: the version of the legal body's code offered to new legal bodies, set
 * by configuration and never read as the latest the factory lists. A whole number from 1 to
 * 4294967295 (the factory numbers its versions in 32 bits); unset or blank, 1. Checked at every
 * load, the feature on or off: any other value refuses boot, naming the setting.
 */
import { expect, test } from "vitest";
import { LEGAL_BODY_FLOW_DEFAULTS, loadConfig } from "../../src/config/env";

const BASE = {
  ARC_TESTNET_RPC_URL: "https://rpc.example",
  PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
};

/** The feature on: controller mode, the full-product factory, and the legal-body factory. */
const FEATURE_ON = {
  ...BASE,
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
  CONTROLLER_DEPLOY_BLOCK: "10",
  FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
  LEGAL_BODY_FACTORY_ADDRESS: "0x3333333333333333333333333333333333333333",
};

const startVersion = (env: Record<string, string>, value?: string) =>
  loadConfig(value === undefined ? env : { ...env, LEGAL_BODY_START_VERSION: value }).legalBodyFlow
    ?.startVersion;

test("the default start version is 1", () => {
  expect(LEGAL_BODY_FLOW_DEFAULTS.startVersion).toBe(1);
});

test("unset, the start version reads 1, the feature on or off", () => {
  for (const env of [BASE, FEATURE_ON]) expect(startVersion(env)).toBe(1);
});

test("blank, the start version reads 1: a blank setting is unset", () => {
  for (const env of [BASE, FEATURE_ON])
    for (const blank of ["", "  "]) expect(startVersion(env, blank), JSON.stringify(blank)).toBe(1);
});

test("2 reads 2", () => {
  for (const env of [BASE, FEATURE_ON]) expect(startVersion(env, "2")).toBe(2);
});

test("the largest version number the factory can list, 4294967295, is taken", () => {
  expect(startVersion(FEATURE_ON, "4294967295")).toBe(4_294_967_295);
});

test("0, -1, 1.5, abc and 4294967296 refuse boot, naming the setting, the feature on or off", () => {
  for (const env of [BASE, FEATURE_ON])
    for (const refused of ["0", "-1", "1.5", "abc", "4294967296"])
      expect(() => startVersion(env, refused), refused).toThrow(/LEGAL_BODY_START_VERSION/);
});
