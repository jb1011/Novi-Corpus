/**
 * The settings of the Face ID sign-in (`cfg.founderSignIn`) and of the guardian accounts
 * (`cfg.guardianAccounts`). The founders' Turnkey organization is a block of its own: all three of
 * its settings or none, never the older product's organization or key, and always with the site the
 * passkeys belong to. The guardian accounts are off unless written on, and on only where a creation
 * could succeed. Every refusal names its setting and never repeats a value: a key of the wrong form
 * is refused here, because the Turnkey SDK would write it whole in an error at the first call.
 *
 * Every key here is a placeholder or one of anvil's published test accounts.
 */
import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { FOUNDER_RP_ID_MAINNET, loadConfig, redact } from "../../src/config/env";
import { SCREENING_PRODUCTION_ENV, TURNKEY_FULL_ENV } from "../helpers/prodEnv";

const BASE = {
  ARC_TESTNET_RPC_URL: "https://rpc.example",
  PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
};

/** The legal-body feature on a test deployment: controller mode and the legal-body factory. */
const SANDBOX = {
  ...BASE,
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
  CONTROLLER_DEPLOY_BLOCK: "10",
  LEGAL_BODY_FACTORY_ADDRESS: "0x3333333333333333333333333333333333333333",
};

/** The same feature on a production deployment that boots, as `grantSafetyEnv.test.ts` builds it. */
const MAINNET = {
  ...SCREENING_PRODUCTION_ENV,
  ...SANDBOX,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_NETWORK: "mainnet",
  ARC_CHAIN_ID: "5042",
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
  /** anvil's published account #0. */
  NOVI_ATTESTATION_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  FUNNEL_SALT: "0f".repeat(32),
  WEBSITE_CALLER_SECRET: "11".repeat(32),
};

/** Plainly fake keys of the right form: 32 bytes, and a compressed point's 33. */
const PRIVATE_KEY = "5e".repeat(32);
const PUBLIC_KEY = `02${"ab".repeat(32)}`;

/** An organization's id is a UUID. */
const ORGANIZATION = "f0f0f0f0-1111-4222-8333-abcdefabcdef";

/** The founders' organization and its key. */
const TURNKEY_FOUNDER = {
  TURNKEY_FOUNDER_ORGANIZATION_ID: ORGANIZATION,
  TURNKEY_FOUNDER_API_PUBLIC_KEY: PUBLIC_KEY,
  TURNKEY_FOUNDER_API_PRIVATE_KEY: PRIVATE_KEY,
};

/** The whole block on a test deployment: the organization, its key and the site. */
const FOUNDER = {
  ...TURNKEY_FOUNDER,
  FOUNDER_PASSKEY_RP_ID: "app.example.com",
  FOUNDER_PASSKEY_ORIGINS: "https://app.example.com",
};

/** The whole block on a production deployment. */
const FOUNDER_MAINNET = {
  ...TURNKEY_FOUNDER,
  FOUNDER_PASSKEY_RP_ID: "app.novicorpus.com",
  FOUNDER_PASSKEY_ORIGINS: "https://app.novicorpus.com",
};

/** The message a load is refused with. */
function refusalOf(env: Record<string, string | undefined>): string {
  try {
    loadConfig(env);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("the config loaded");
}

describe("the founders' Turnkey organization", () => {
  test("unset or blank, there is no Face ID sign-in, on any network", () => {
    for (const env of [BASE, SANDBOX, MAINNET])
      expect(loadConfig(env).founderSignIn).toBeUndefined();
    const blank = Object.fromEntries(Object.keys(FOUNDER).map((name) => [name, "  "]));
    expect(loadConfig({ ...BASE, ...blank }).founderSignIn).toBeUndefined();
  });

  test("the whole block is read, beside the older product's Turnkey settings", () => {
    const cfg = loadConfig({
      ...BASE,
      ...TURNKEY_FULL_ENV,
      ...FOUNDER,
      TURNKEY_BASE_URL: "https://turnkey.example",
      FOUNDER_PASSKEY_ORIGINS: "https://app.example.com, https://app.example.com:8443",
    });
    expect(cfg.founderSignIn).toMatchObject({
      organizationId: ORGANIZATION,
      apiPublicKey: PUBLIC_KEY,
      baseUrl: "https://turnkey.example",
      keySlots: 5,
      rpId: "app.example.com",
      origins: ["https://app.example.com", "https://app.example.com:8443"],
    });
    expect(cfg.founderSignIn?.apiPrivateKey.reveal()).toBe(PRIVATE_KEY);
    expect(cfg.turnkey?.organizationId).toBe("org");
    expect(cfg.passkeyRpId).toBe("localhost");
  });

  test("a partial block is refused, naming what is missing", () => {
    const names = Object.keys(TURNKEY_FOUNDER);
    for (const missing of names) {
      const message = refusalOf({ ...BASE, ...FOUNDER, [missing]: undefined });
      expect(message, missing).toContain(`missing ${missing}`);
      const alone = names.filter((name) => name !== missing);
      expect(
        refusalOf({ ...BASE, ...FOUNDER, [alone[0]!]: "", [alone[1]!]: "" }),
        missing,
      ).toContain(`missing ${alone.join(" and ")}`);
    }
  });

  test("a private key that is not 64 hex characters is refused, and never repeated", () => {
    const load = (key: string) =>
      loadConfig({ ...BASE, ...FOUNDER, TURNKEY_FOUNDER_API_PRIVATE_KEY: key });
    const wrong = [
      `0x${PRIVATE_KEY}`,
      `${PRIVATE_KEY};`,
      `${PRIVATE_KEY}5e`,
      PRIVATE_KEY.slice(1),
      `${PRIVATE_KEY.slice(0, 63)}g`,
      `${PRIVATE_KEY}\n${PRIVATE_KEY}`,
    ];
    for (const key of wrong) {
      const message = refusalOf({ ...BASE, ...FOUNDER, TURNKEY_FOUNDER_API_PRIVATE_KEY: key });
      expect(message, key).toContain("TURNKEY_FOUNDER_API_PRIVATE_KEY must be");
      expect(message, key).not.toContain(PRIVATE_KEY.slice(0, 16));
    }
    // Upper case is hex too, and spaces around a value are not part of it.
    for (const key of [PRIVATE_KEY.toUpperCase(), ` ${PRIVATE_KEY} `])
      expect(load(key).founderSignIn?.apiPrivateKey.reveal()).toBe(key.trim());
  });

  test("a public key that is not a compressed point's 66 hex characters is refused", () => {
    const wrong = [
      `0x${PUBLIC_KEY}`,
      `${PUBLIC_KEY}.`,
      PUBLIC_KEY.slice(2),
      `04${"ab".repeat(32)}`,
      `04${"ab".repeat(64)}`,
      PRIVATE_KEY,
    ];
    for (const key of wrong) {
      const message = refusalOf({ ...BASE, ...FOUNDER, TURNKEY_FOUNDER_API_PUBLIC_KEY: key });
      expect(message, key).toContain("TURNKEY_FOUNDER_API_PUBLIC_KEY must be");
      expect(message, key).not.toContain(key.slice(4, 20));
    }
    const odd = `03${"ab".repeat(32)}`;
    expect(
      loadConfig({ ...BASE, ...FOUNDER, TURNKEY_FOUNDER_API_PUBLIC_KEY: odd }).founderSignIn
        ?.apiPublicKey,
    ).toBe(odd);
  });

  test("the organization is a UUID: anything else is refused by the setting's name, never repeated", () => {
    // It is answered on an open door, so a key pasted in its place must not start the server.
    for (const wrong of [
      "founders-org",
      PRIVATE_KEY,
      PUBLIC_KEY,
      `${ORGANIZATION}0`,
      `x${ORGANIZATION}`,
    ]) {
      const message = refusalOf({ ...BASE, ...FOUNDER, TURNKEY_FOUNDER_ORGANIZATION_ID: wrong });
      expect(message).toMatch(/^Invalid config: TURNKEY_FOUNDER_ORGANIZATION_ID must be a UUID/);
      expect(message).not.toContain(wrong);
    }
  });

  test("the older product's organization and keys are refused, in any letter case", () => {
    const shared: [older: string, founder: keyof typeof TURNKEY_FOUNDER][] = [
      ["TURNKEY_ORGANIZATION_ID", "TURNKEY_FOUNDER_ORGANIZATION_ID"],
      ["TURNKEY_API_PUBLIC_KEY", "TURNKEY_FOUNDER_API_PUBLIC_KEY"],
      ["TURNKEY_API_PRIVATE_KEY", "TURNKEY_FOUNDER_API_PRIVATE_KEY"],
      ["TURNKEY_DELEGATED_API_PUBLIC_KEY", "TURNKEY_FOUNDER_API_PUBLIC_KEY"],
      ["TURNKEY_DELEGATED_API_PRIVATE_KEY", "TURNKEY_FOUNDER_API_PRIVATE_KEY"],
    ];
    // The older setting alone, so its own block is not complete and `cfg.turnkey` is absent.
    for (const [older, founder] of shared) {
      const value = TURNKEY_FOUNDER[founder];
      const message = refusalOf({ ...BASE, ...FOUNDER, [older]: ` ${value.toUpperCase()} ` });
      expect(message, older).toContain(`${founder} must not equal ${older}`);
      expect(message.toLowerCase(), older).not.toContain(value);
    }
  });

  test("the site is required with the block", () => {
    for (const missing of ["FOUNDER_PASSKEY_RP_ID", "FOUNDER_PASSKEY_ORIGINS"])
      expect(refusalOf({ ...BASE, ...FOUNDER, [missing]: "" }), missing).toContain(
        `missing ${missing}`,
      );
  });

  test("each origin is an exact origin on the RP id's own host", () => {
    const refused = [
      "https://www.app.example.com",
      "https://example.com",
      "https://app.example.com.evil.example",
      "https://app.example.com/",
      "https://app.example.com/sign-in",
      "app.example.com",
      "ftp://app.example.com",
      "*",
    ];
    for (const origin of refused) {
      const message = refusalOf({
        ...BASE,
        ...FOUNDER,
        FOUNDER_PASSKEY_ORIGINS: `https://app.example.com,${origin}`,
      });
      expect(message, origin).toContain("FOUNDER_PASSKEY_ORIGINS");
      expect(message, origin).toContain("entry 2");
      expect(message, origin).not.toContain(origin);
    }
    // A trailing comma is an entry too.
    expect(
      refusalOf({ ...BASE, ...FOUNDER, FOUNDER_PASSKEY_ORIGINS: "https://app.example.com," }),
    ).toContain("entry 2");
    expect(
      loadConfig({
        ...BASE,
        ...FOUNDER,
        FOUNDER_PASSKEY_RP_ID: "localhost",
        FOUNDER_PASSKEY_ORIGINS: "http://localhost:3000",
      }).founderSignIn?.origins,
    ).toEqual(["http://localhost:3000"]);
  });

  test("on mainnet the site is Novi's own, and no other", () => {
    expect(FOUNDER_RP_ID_MAINNET).toBe("app.novicorpus.com");
    expect(loadConfig({ ...MAINNET, ...FOUNDER_MAINNET }).founderSignIn).toMatchObject({
      rpId: "app.novicorpus.com",
      origins: ["https://app.novicorpus.com"],
    });
    const other = refusalOf({ ...MAINNET, ...FOUNDER });
    expect(other).toContain("FOUNDER_PASSKEY_RP_ID");
    expect(other).toContain("mainnet");
    for (const origins of [
      "https://app.novicorpus.com:8443",
      "http://app.novicorpus.com",
      "https://app.novicorpus.com,https://app.novicorpus.com:8443",
    ]) {
      const message = refusalOf({
        ...MAINNET,
        ...FOUNDER_MAINNET,
        FOUNDER_PASSKEY_ORIGINS: origins,
      });
      expect(message, origins).toContain("FOUNDER_PASSKEY_ORIGINS");
      expect(message, origins).toContain("mainnet");
    }
  });

  test("the private key is in no printed form of the config", () => {
    const cfg = loadConfig({ ...BASE, ...FOUNDER });
    expect(redact(cfg).founderSignIn).toMatchObject({
      organizationId: ORGANIZATION,
      apiPublicKey: "REDACTED",
      apiPrivateKey: "REDACTED",
      rpId: "app.example.com",
    });
    for (const printed of [JSON.stringify(redact(cfg)), JSON.stringify(cfg.founderSignIn)])
      expect(printed).not.toContain(PRIVATE_KEY);
    expect(inspect(cfg.founderSignIn, { depth: 5 })).not.toContain(PRIVATE_KEY);
    expect(redact(loadConfig(BASE)).founderSignIn).toBeUndefined();
  });
});

test("the wallets of a Face ID sign-in: 5 by default, 2 to 10, refused outside at every load", () => {
  const slots = (value: string) =>
    loadConfig({ ...BASE, ...FOUNDER, FOUNDER_KEY_SLOTS: value }).founderSignIn?.keySlots;
  expect(slots("")).toBe(5);
  expect(slots("2")).toBe(2);
  expect(slots("10")).toBe(10);
  for (const refused of ["1", "11", "0", "-5", "2.5", "five"]) {
    expect(() => slots(refused), refused).toThrow(/FOUNDER_KEY_SLOTS/);
    expect(() => loadConfig({ ...BASE, FOUNDER_KEY_SLOTS: refused }), refused).toThrow(
      /FOUNDER_KEY_SLOTS/,
    );
  }
});

describe("the guardian accounts", () => {
  const on = (env: Record<string, string>) => ({ ...env, LEGAL_BODY_GUARDIAN_ACCOUNTS: "on" });

  test("off by default on every network, and off when written off or blank", () => {
    for (const env of [BASE, SANDBOX, MAINNET, { ...MAINNET, ...FOUNDER_MAINNET }])
      for (const value of [undefined, "", "off"])
        expect(
          loadConfig({ ...env, LEGAL_BODY_GUARDIAN_ACCOUNTS: value }).guardianAccounts,
          String(value),
        ).toEqual({ on: false, maxCreatesPerDay: 20 });
  });

  test("on, on a test deployment with the legal-body feature: no founder block is needed", () => {
    expect(loadConfig(on(SANDBOX)).guardianAccounts).toEqual({ on: true, maxCreatesPerDay: 20 });
  });

  test("any other value is refused", () => {
    for (const value of ["true", "ON", "1", "yes"])
      expect(refusalOf({ ...SANDBOX, LEGAL_BODY_GUARDIAN_ACCOUNTS: value }), value).toContain(
        "LEGAL_BODY_GUARDIAN_ACCOUNTS",
      );
  });

  test("on without the legal-body feature is refused", () => {
    const message = refusalOf(on(BASE));
    expect(message).toContain("LEGAL_BODY_GUARDIAN_ACCOUNTS is on");
    expect(message).toContain("LEGAL_BODY_FACTORY_ADDRESS");
    expect(message).toContain("CONTROLLER_ADDRESS");
  });

  test("on, on mainnet, with no founder block is refused for the block", () => {
    const message = refusalOf(on(MAINNET));
    expect(message).toContain("LEGAL_BODY_GUARDIAN_ACCOUNTS is on");
    expect(message).toContain("TURNKEY_FOUNDER_ORGANIZATION_ID");
  });

  test("on, for a chain with no table of pieces, is refused for the chain", () => {
    const message = refusalOf(on({ ...MAINNET, ...FOUNDER_MAINNET }));
    expect(message).toContain("LEGAL_BODY_GUARDIAN_ACCOUNTS is on");
    expect(message).toContain("ARC_CHAIN_ID=5042");
  });

  test("the creations a day: a positive whole number, checked with the accounts off too", () => {
    const perDay = (value: string) =>
      loadConfig({ ...BASE, GUARDIAN_ACCOUNT_MAX_CREATES_PER_DAY: value }).guardianAccounts
        ?.maxCreatesPerDay;
    expect(perDay("")).toBe(20);
    expect(perDay("3")).toBe(3);
    for (const refused of ["0", "-1", "1.5", "many"])
      expect(() => perDay(refused), refused).toThrow(/GUARDIAN_ACCOUNT_MAX_CREATES_PER_DAY/);
  });
});
