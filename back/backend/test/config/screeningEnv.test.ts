/**
 * The door checks' settings (`cfg.doorScreening`) and their start rule (`assertScreeningConfig`):
 * the wallet provider, its key, the two re-check periods (the wallet period in force when it is
 * left unset), the sandbox switch, and what a production deployment must hold to boot. Production
 * is the formed door's environment: the network's, or doola's pin when that is production.
 *
 * Every key here is a placeholder or one of anvil's published test accounts, never a real one.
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

/** A mainnet deployment with the legal-body feature on that boots (identityEnv.test.ts's), with
 *  the door checks' settings. */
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

/** A testnet box that files real companies: doola pinned to production, the network a sandbox. */
const TESTNET_DOOLA_PRODUCTION = {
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

/** The env without `names`. */
function without(env: Record<string, string>, ...names: string[]): Record<string, string> {
  const out = { ...env };
  for (const n of names) delete out[n];
  return out;
}

/** The message `fn` throws, or undefined when it returns. */
function thrownBy(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  return undefined;
}

test("a production deployment with the names key and a wallet provider boots", () => {
  const cfg = loadConfig(MAINNET);
  expect(cfg.doorScreening).toEqual({
    walletProvider: "opensanctions",
    nameRecheckDays: 30,
    walletRecheckDays: 30,
    onSandbox: false,
  });
});

test("a production deployment refuses to start without the wallet provider", () => {
  expect(thrownBy(() => loadConfig(without(MAINNET, "SCREENING_WALLET_PROVIDER")))).toMatch(
    /^Invalid config: .*SCREENING_WALLET_PROVIDER/,
  );
});

test("a production deployment refuses to start without the names key", () => {
  expect(thrownBy(() => loadConfig(without(MAINNET, "OPENSANCTIONS_API_KEY")))).toMatch(
    /^Invalid config: .*OPENSANCTIONS_API_KEY/,
  );
});

test("a testnet box whose doola pin is production is held to the production rules", () => {
  expect(thrownBy(() => loadConfig(TESTNET_DOOLA_PRODUCTION))).toMatch(
    /^Invalid config: .*OPENSANCTIONS_API_KEY/,
  );
  expect(
    thrownBy(() =>
      loadConfig({
        ...TESTNET_DOOLA_PRODUCTION,
        OPENSANCTIONS_API_KEY: SCREENING_PRODUCTION_ENV.OPENSANCTIONS_API_KEY,
      }),
    ),
  ).toMatch(/^Invalid config: .*SCREENING_WALLET_PROVIDER/);
  expect(
    loadConfig({ ...TESTNET_DOOLA_PRODUCTION, ...SCREENING_PRODUCTION_ENV }).doorScreening,
  ).toMatchObject({ walletProvider: "opensanctions" });
});

test("a sandbox boots with none of the door checks' settings", () => {
  expect(loadConfig(BASE).doorScreening?.walletProvider).toBeUndefined();
});

test("trm without its key is refused on any deployment, and the sentence leads to opensanctions only", () => {
  const NOT_AVAILABLE =
    "Invalid config: the trm wallet provider is not available in this build: set SCREENING_WALLET_PROVIDER=opensanctions";
  expect(thrownBy(() => loadConfig({ ...BASE, SCREENING_WALLET_PROVIDER: "trm" }))).toBe(
    NOT_AVAILABLE,
  );
  expect(thrownBy(() => loadConfig({ ...MAINNET, SCREENING_WALLET_PROVIDER: "trm" }))).toBe(
    NOT_AVAILABLE,
  );
  // A blank key is no key.
  expect(
    thrownBy(() => loadConfig({ ...BASE, SCREENING_WALLET_PROVIDER: "trm", TRM_API_KEY: " " })),
  ).toBe(NOT_AVAILABLE);
});

test("a production deployment without a wallet provider is sent to opensanctions", () => {
  const message = thrownBy(() => loadConfig(without(MAINNET, "SCREENING_WALLET_PROVIDER")));
  expect(message).toMatch(/^Invalid config: SCREENING_WALLET_PROVIDER=opensanctions is required/);
  expect(message).not.toMatch(/trm/i);
});

test("a wallet provider that is not one of the two is refused", () => {
  expect(thrownBy(() => loadConfig({ ...BASE, SCREENING_WALLET_PROVIDER: "other" }))).toMatch(
    /^Invalid config: SCREENING_WALLET_PROVIDER/,
  );
});

test("the test switch is refused on production", () => {
  expect(thrownBy(() => loadConfig({ ...MAINNET, SCREENING_ON_SANDBOX: "true" }))).toMatch(
    /^Invalid config: .*SCREENING_ON_SANDBOX/,
  );
  // On a sandbox it is accepted, with no key: its screeners call nobody.
  expect(loadConfig({ ...BASE, SCREENING_ON_SANDBOX: "true" }).doorScreening?.onSandbox).toBe(true);
});

test("the defaults on a sandbox: names every 30 days, wallets every day, switch off", () => {
  expect(loadConfig(BASE).doorScreening).toEqual({
    nameRecheckDays: 30,
    walletRecheckDays: 1,
    onSandbox: false,
  });
});

test("trm with its key is refused on any deployment: it is not available in this build", () => {
  for (const env of [BASE, MAINNET]) {
    const message = thrownBy(() =>
      loadConfig({ ...env, SCREENING_WALLET_PROVIDER: "trm", TRM_API_KEY: TRM_KEY }),
    );
    expect(message).toBe(
      "Invalid config: the trm wallet provider is not available in this build: set SCREENING_WALLET_PROVIDER=opensanctions",
    );
    expect(message).not.toContain(TRM_KEY);
  }
  // A trm key beside the opensanctions provider is not a trm provider: it boots.
  expect(loadConfig({ ...MAINNET, TRM_API_KEY: TRM_KEY }).doorScreening?.walletProvider).toBe(
    "opensanctions",
  );
});

test("with opensanctions and no wallet period set, wallets follow the names' period", () => {
  const os = { ...BASE, SCREENING_WALLET_PROVIDER: "opensanctions" };
  expect(loadConfig(os).doorScreening?.walletRecheckDays).toBe(30);
  expect(
    loadConfig({ ...os, SCREENING_NAME_RECHECK_DAYS: "7" }).doorScreening?.walletRecheckDays,
  ).toBe(7);
});

test("a wallet period that is set is kept", () => {
  expect(
    loadConfig({
      ...BASE,
      SCREENING_WALLET_PROVIDER: "opensanctions",
      SCREENING_WALLET_RECHECK_DAYS: "2",
    }).doorScreening?.walletRecheckDays,
  ).toBe(2);
  expect(
    loadConfig({ ...BASE, SCREENING_WALLET_RECHECK_DAYS: "3" }).doorScreening?.walletRecheckDays,
  ).toBe(3);
});

test("each period is a whole number of days from 1 to 90, and a blank one reads as unset", () => {
  for (const bad of ["0", "91", "2.5", "x"]) {
    expect(
      thrownBy(() => loadConfig({ ...BASE, SCREENING_NAME_RECHECK_DAYS: bad })),
      bad,
    ).toMatch(/^Invalid config: SCREENING_NAME_RECHECK_DAYS/);
    expect(
      thrownBy(() => loadConfig({ ...BASE, SCREENING_WALLET_RECHECK_DAYS: bad })),
      bad,
    ).toMatch(/^Invalid config: SCREENING_WALLET_RECHECK_DAYS/);
  }
  expect(
    loadConfig({ ...BASE, SCREENING_NAME_RECHECK_DAYS: "1" }).doorScreening?.nameRecheckDays,
  ).toBe(1);
  expect(
    loadConfig({ ...BASE, SCREENING_NAME_RECHECK_DAYS: "90" }).doorScreening?.nameRecheckDays,
  ).toBe(90);
  expect(
    loadConfig({ ...BASE, SCREENING_NAME_RECHECK_DAYS: "" }).doorScreening?.nameRecheckDays,
  ).toBe(30);
  expect(
    loadConfig({
      ...BASE,
      SCREENING_WALLET_PROVIDER: "opensanctions",
      SCREENING_WALLET_RECHECK_DAYS: " ",
    }).doorScreening?.walletRecheckDays,
  ).toBe(30);
});

test("redact prints no key", () => {
  const cfg = loadConfig({ ...MAINNET, TRM_API_KEY: TRM_KEY });
  const printed = JSON.stringify(redact(cfg));
  expect(printed).not.toContain(TRM_KEY);
  expect(printed).not.toContain(SCREENING_PRODUCTION_ENV.OPENSANCTIONS_API_KEY);
  expect(redact(cfg).doorScreening).toEqual({
    walletProvider: "opensanctions",
    trm: { apiKey: "REDACTED" },
    nameRecheckDays: 30,
    walletRecheckDays: 30,
    onSandbox: false,
  });
});
