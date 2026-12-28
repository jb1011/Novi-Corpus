/**
 * The secret the website's server and the API share (`cfg.websiteCaller`): WEBSITE_CALLER_SECRET
 * and, during a change of secret, WEBSITE_CALLER_SECRET_PREVIOUS beside it. Each is 32 bytes
 * written as 64 hex characters, a blank value reads as unset, the previous one exists only beside
 * a current one, and a production deployment boots only with the current one. No refusal repeats a
 * value.
 *
 * The two secrets are the fixed test values (`11` and `22`, each repeated 32 times), never a real
 * one; the private keys are placeholders or anvil's published test account #0.
 */
import { inspect } from "node:util";
import { expect, test } from "vitest";
import { assertWebsiteCallerConfig, loadConfig, redact } from "../../src/config/env";
import { toSecret } from "../../src/formation/pii";
import { SCREENING_PRODUCTION_ENV } from "../helpers/prodEnv";

const BASE = {
  PLATFORM_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  CUSTOMER_PRIVATE_KEY: `0x${"2".repeat(64)}`,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_TESTNET_RPC_URL: "http://localhost:8545",
};

/** The test secret, and the one being retired during a change. */
const SECRET = "11".repeat(32);
const PREVIOUS = "22".repeat(32);

/** A mainnet deployment with the legal-body feature on that boots (`screeningEnv.test.ts`'s),
 *  with the website's secret. */
const MAINNET = {
  ...SCREENING_PRODUCTION_ENV,
  ...BASE,
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
  CONTROLLER_DEPLOY_BLOCK: "10",
  FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
  ARC_NETWORK: "mainnet",
  FUNNEL_SALT: "0f".repeat(32),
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
  WEBSITE_CALLER_SECRET: SECRET,
};

/** The refusal of a value that is not 32 bytes of hex, for the setting `name`. */
const NOT_32_BYTES = (name: string) =>
  `Invalid config: ${name} must be 32 bytes written as 64 hex characters (generate one with: openssl rand -hex 32)`;
const PREVIOUS_ALONE =
  "Invalid config: WEBSITE_CALLER_SECRET_PREVIOUS is set but WEBSITE_CALLER_SECRET is missing";
const REQUIRED_ON_PRODUCTION =
  "Invalid config: WEBSITE_CALLER_SECRET is required on a production deployment (ARC_NETWORK=mainnet): without it every website visitor is one caller";

/** Values that are not 32 bytes written as 64 hex characters. */
const NOT_HEX_32 = [
  "5a".repeat(31),
  "5a".repeat(33),
  `${"5a".repeat(31)}5`,
  `0x${"5a".repeat(32)}`,
  "zz".repeat(32),
  `${"5a".repeat(16)} ${"5a".repeat(16)}`,
];

/** The message `fn` throws, or undefined when it returns. */
function thrownBy(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  return undefined;
}

/** `env` without the named settings. */
function without(env: Record<string, string>, ...names: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)));
}

/** The secrets a config holds, revealed, in their order; undefined when it holds none. */
function secretsOf(env: Record<string, string>): string[] | undefined {
  return loadConfig(env).websiteCaller?.secrets.map((secret) => secret.reveal());
}

test("neither setting: the config holds no website secret", () => {
  expect(loadConfig(BASE).websiteCaller).toBeUndefined();
});

test("WEBSITE_CALLER_SECRET alone: one secret", () => {
  expect(secretsOf({ ...BASE, WEBSITE_CALLER_SECRET: SECRET })).toEqual([SECRET]);
});

test("with WEBSITE_CALLER_SECRET_PREVIOUS: two secrets, the current one first", () => {
  expect(
    secretsOf({ ...BASE, WEBSITE_CALLER_SECRET: SECRET, WEBSITE_CALLER_SECRET_PREVIOUS: PREVIOUS }),
  ).toEqual([SECRET, PREVIOUS]);
});

test("a value in upper case or with spaces around it is the same secret, kept in lower case", () => {
  expect(
    secretsOf({
      ...BASE,
      WEBSITE_CALLER_SECRET: ` ${"AB".repeat(32)} `,
      WEBSITE_CALLER_SECRET_PREVIOUS: "Cd".repeat(32),
    }),
  ).toEqual(["ab".repeat(32), "cd".repeat(32)]);
});

test("a blank value reads as unset, as the other optional secrets do", () => {
  for (const blank of ["", "   "]) {
    expect(loadConfig({ ...BASE, WEBSITE_CALLER_SECRET: blank }).websiteCaller).toBeUndefined();
    // A blank previous one is no previous one: nothing to refuse, beside a current one or alone.
    expect(
      loadConfig({ ...BASE, WEBSITE_CALLER_SECRET: blank, WEBSITE_CALLER_SECRET_PREVIOUS: blank })
        .websiteCaller,
    ).toBeUndefined();
    expect(
      loadConfig({ ...BASE, WEBSITE_CALLER_SECRET_PREVIOUS: blank }).websiteCaller,
    ).toBeUndefined();
    expect(
      secretsOf({ ...BASE, WEBSITE_CALLER_SECRET: SECRET, WEBSITE_CALLER_SECRET_PREVIOUS: blank }),
    ).toEqual([SECRET]);
  }
});

test("a value that is not 64 hex characters refuses boot, naming the setting and never the value", () => {
  for (const bad of NOT_HEX_32) {
    const current = thrownBy(() => loadConfig({ ...BASE, WEBSITE_CALLER_SECRET: bad }));
    expect(current, bad).toBe(NOT_32_BYTES("WEBSITE_CALLER_SECRET"));
    expect(current, bad).not.toContain(bad);

    const previous = thrownBy(() =>
      loadConfig({ ...BASE, WEBSITE_CALLER_SECRET: SECRET, WEBSITE_CALLER_SECRET_PREVIOUS: bad }),
    );
    expect(previous, bad).toBe(NOT_32_BYTES("WEBSITE_CALLER_SECRET_PREVIOUS"));
    expect(previous, bad).not.toContain(bad);
    expect(previous, bad).not.toContain(SECRET);
  }
});

test("WEBSITE_CALLER_SECRET_PREVIOUS without WEBSITE_CALLER_SECRET refuses boot, never repeating it", () => {
  const message = thrownBy(() => loadConfig({ ...BASE, WEBSITE_CALLER_SECRET_PREVIOUS: PREVIOUS }));
  expect(message).toBe(PREVIOUS_ALONE);
  expect(message).not.toContain(PREVIOUS);
  // The same on a production deployment: there is nothing to change the secret from.
  const onMainnet = thrownBy(() =>
    loadConfig({
      ...without(MAINNET, "WEBSITE_CALLER_SECRET"),
      WEBSITE_CALLER_SECRET_PREVIOUS: PREVIOUS,
    }),
  );
  expect(onMainnet).toBe(PREVIOUS_ALONE);
  expect(onMainnet).not.toContain(PREVIOUS);
});

test("a blank WEBSITE_CALLER_SECRET beside a real previous one is no current one: refused, the previous never a key alone", () => {
  for (const blank of ["", "   "]) {
    const message = thrownBy(() =>
      loadConfig({
        ...BASE,
        WEBSITE_CALLER_SECRET: blank,
        WEBSITE_CALLER_SECRET_PREVIOUS: PREVIOUS,
      }),
    );
    expect(message, JSON.stringify(blank)).toBe(PREVIOUS_ALONE);
    expect(message).not.toContain(PREVIOUS);
  }
});

test("a production deployment boots only with WEBSITE_CALLER_SECRET", () => {
  expect(secretsOf(MAINNET)).toEqual([SECRET]);
  for (const env of [
    without(MAINNET, "WEBSITE_CALLER_SECRET"),
    { ...MAINNET, WEBSITE_CALLER_SECRET: "" },
    { ...MAINNET, WEBSITE_CALLER_SECRET: "   " },
  ]) {
    const message = thrownBy(() => loadConfig(env));
    expect(message).toBe(REQUIRED_ON_PRODUCTION);
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain(PREVIOUS);
  }
  // A sandbox deployment boots without it (`neither setting`, above), and the rule alone says the
  // same.
  expect(() =>
    assertWebsiteCallerConfig({ arcNetwork: "mainnet", websiteCaller: undefined }),
  ).toThrow(REQUIRED_ON_PRODUCTION);
  expect(() =>
    assertWebsiteCallerConfig({
      arcNetwork: "mainnet",
      websiteCaller: { secrets: [toSecret(SECRET)] },
    }),
  ).not.toThrow();
  expect(() =>
    assertWebsiteCallerConfig({ arcNetwork: "testnet", websiteCaller: undefined }),
  ).not.toThrow();
});

test("a secret never prints: not through redact, JSON or inspect", () => {
  const cfg = loadConfig({
    ...BASE,
    WEBSITE_CALLER_SECRET: SECRET,
    WEBSITE_CALLER_SECRET_PREVIOUS: PREVIOUS,
  });
  for (const printed of [
    JSON.stringify(redact(cfg)),
    JSON.stringify(cfg.websiteCaller),
    inspect(cfg.websiteCaller, { depth: 5 }),
  ]) {
    expect(printed).not.toContain(SECRET);
    expect(printed).not.toContain(PREVIOUS);
  }
  // How many there are is what an operator checks: two means a change of secret is under way.
  expect(redact(cfg).websiteCaller).toEqual({ secrets: ["REDACTED", "REDACTED"] });
  expect(redact(loadConfig(BASE)).websiteCaller).toBeUndefined();
});
