/**
 * The email settings (`cfg.email`): the email system is wired only where PUBLIC_APP_URL is set,
 * and then it names its sender and its postal address whichever provider sends; the provider
 * sender also needs its API key and its webhook secret. A box that sets none of them (the testnet
 * box) has no `cfg.email` and boots exactly as before. `redact()` hides the key and the secret.
 *
 * Every key and secret here is a placeholder.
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

const API_KEY = "re_placeholder_key_000";
const WEBHOOK_SECRET = "whsec_cGxhY2Vob2xkZXJzZWNyZXQ=";

/** What the console sender needs: the link base, the sender and the postal address. */
const CONSOLE = {
  ...BASE,
  PUBLIC_APP_URL: "https://www.example.com",
  EMAIL_FROM: "Novi Corpus <filings@example.com>",
  EMAIL_POSTAL_ADDRESS: "1 Example Street, Suite 100, Dover, DE 19901, USA",
};

/** And what the provider sender needs on top. */
const RESEND = {
  ...CONSOLE,
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: API_KEY,
  RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
};

/** A mainnet deployment with the legal-body feature on that boots, as `identityEnv.test.ts`
 *  builds it, with the console sender's settings on top. Every key is a placeholder or one of
 *  anvil's published test accounts. */
const MAINNET_CONSOLE = {
  ...SCREENING_PRODUCTION_ENV,
  ...CONSOLE,
  // On mainnet the sender is written out (the console one here: the staging proof).
  EMAIL_PROVIDER: "console",
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
  CONTROLLER_DEPLOY_BLOCK: "10",
  FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
  ARC_NETWORK: "mainnet",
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
  /** anvil's published account #0. */
  NOVI_ATTESTATION_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  FUNNEL_SALT: "0f".repeat(32),
  WEBSITE_CALLER_SECRET: "11".repeat(32),
};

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
  const out = { ...env };
  for (const name of names) delete out[name];
  return out;
}

test("a box that sets no email setting has no email system (the testnet box, unchanged)", () => {
  expect(loadConfig(BASE).email).toBeUndefined();
});

test("the console sender boots with the link base, the sender and the postal address", () => {
  expect(loadConfig(CONSOLE).email).toEqual({
    provider: "console",
    publicAppUrl: "https://www.example.com",
    from: "Novi Corpus <filings@example.com>",
    postalAddress: "1 Example Street, Suite 100, Dover, DE 19901, USA",
    consoleShowBody: false,
  });
});

test("console is the default provider, and a blank one reads as unset", () => {
  expect(loadConfig({ ...CONSOLE, EMAIL_PROVIDER: "" }).email?.provider).toBe("console");
  expect(loadConfig({ ...CONSOLE, EMAIL_PROVIDER: "console" }).email?.provider).toBe("console");
});

test("the provider sender boots with its key and its secret", () => {
  const email = loadConfig(RESEND).email;
  expect(email).toMatchObject({
    provider: "resend",
    publicAppUrl: "https://www.example.com",
    from: "Novi Corpus <filings@example.com>",
    postalAddress: "1 Example Street, Suite 100, Dover, DE 19901, USA",
    consoleShowBody: false,
  });
  if (email?.provider !== "resend") throw new Error("expected the provider sender");
  expect(email.apiKey.reveal()).toBe(API_KEY);
  expect(email.webhookSecret.reveal()).toBe(WEBHOOK_SECRET);
});

test("the reply-to address and the marketing segment are carried when set", () => {
  const email = loadConfig({
    ...RESEND,
    EMAIL_REPLY_TO: "support@example.com",
    RESEND_MARKETING_SEGMENT_ID: "seg_placeholder",
  }).email;
  expect(email?.replyTo).toBe("support@example.com");
  expect(email?.marketingSegmentId).toBe("seg_placeholder");
});

test("the link base loses its trailing slash, so a path can be appended to it", () => {
  expect(
    loadConfig({ ...CONSOLE, PUBLIC_APP_URL: "https://www.example.com/" }).email?.publicAppUrl,
  ).toBe("https://www.example.com");
});

test("the provider sender without its webhook secret refuses to boot", () => {
  expect(thrownBy(() => loadConfig(without(RESEND, "RESEND_WEBHOOK_SECRET")))).toBe(
    "Invalid config: EMAIL_PROVIDER=resend requires RESEND_WEBHOOK_SECRET",
  );
});

test("the provider sender names everything it misses, in one message", () => {
  expect(thrownBy(() => loadConfig(without(RESEND, "RESEND_API_KEY")))).toBe(
    "Invalid config: EMAIL_PROVIDER=resend requires RESEND_API_KEY",
  );
  expect(
    thrownBy(() =>
      loadConfig({
        ...BASE,
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: API_KEY,
      }),
    ),
  ).toBe(
    "Invalid config: EMAIL_PROVIDER=resend requires RESEND_WEBHOOK_SECRET and EMAIL_FROM and EMAIL_POSTAL_ADDRESS and PUBLIC_APP_URL",
  );
});

test("with the link base set, either provider needs the sender and the postal address", () => {
  const needs =
    "Invalid config: PUBLIC_APP_URL turns the email system on, and every email needs EMAIL_FROM and EMAIL_POSTAL_ADDRESS (for either provider): missing ";
  expect(thrownBy(() => loadConfig(without(CONSOLE, "EMAIL_FROM")))).toBe(`${needs}EMAIL_FROM`);
  expect(thrownBy(() => loadConfig(without(CONSOLE, "EMAIL_POSTAL_ADDRESS")))).toBe(
    `${needs}EMAIL_POSTAL_ADDRESS`,
  );
  expect(thrownBy(() => loadConfig(without(CONSOLE, "EMAIL_FROM", "EMAIL_POSTAL_ADDRESS")))).toBe(
    `${needs}EMAIL_FROM and EMAIL_POSTAL_ADDRESS`,
  );
  expect(thrownBy(() => loadConfig(without(RESEND, "EMAIL_FROM")))).toBe(
    "Invalid config: EMAIL_PROVIDER=resend requires EMAIL_FROM",
  );
});

test("an email setting without the link base refuses to boot: it would wire nothing", () => {
  const { PUBLIC_APP_URL: _url, ...noUrl } = CONSOLE;
  expect(thrownBy(() => loadConfig(noUrl))).toBe(
    "Invalid config: EMAIL_FROM and EMAIL_POSTAL_ADDRESS are set but PUBLIC_APP_URL is missing: the email system is wired only with PUBLIC_APP_URL, which every link in an email is built on",
  );
  expect(thrownBy(() => loadConfig({ ...BASE, EMAIL_PROVIDER: "console" }))).toBe(
    "Invalid config: EMAIL_PROVIDER is set but PUBLIC_APP_URL is missing: the email system is wired only with PUBLIC_APP_URL, which every link in an email is built on",
  );
  expect(thrownBy(() => loadConfig({ ...BASE, RESEND_MARKETING_SEGMENT_ID: "seg" }))).toBe(
    "Invalid config: RESEND_MARKETING_SEGMENT_ID is set but PUBLIC_APP_URL is missing: the email system is wired only with PUBLIC_APP_URL, which every link in an email is built on",
  );
});

test("the provider's key or secret on a console box refuses to boot: the console sender sends nothing", () => {
  expect(thrownBy(() => loadConfig({ ...CONSOLE, RESEND_API_KEY: API_KEY }))).toBe(
    "Invalid config: RESEND_API_KEY is set with EMAIL_PROVIDER=console: the console sender sends nothing and verifies no webhook (set EMAIL_PROVIDER=resend, or unset it)",
  );
  expect(
    thrownBy(() =>
      loadConfig({
        ...CONSOLE,
        RESEND_API_KEY: API_KEY,
        RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
      }),
    ),
  ).toBe(
    "Invalid config: RESEND_API_KEY and RESEND_WEBHOOK_SECRET are set with EMAIL_PROVIDER=console: the console sender sends nothing and verifies no webhook (set EMAIL_PROVIDER=resend, or unset them)",
  );
});

test("a webhook secret without the whsec_ prefix refuses to boot, and the value is never echoed", () => {
  for (const bad of ["cGxhY2Vob2xkZXI=", "whsec_", "whsec_not base64!", "WHSEC_cGxhY2Vob2xkZXI="]) {
    const message = thrownBy(() => loadConfig({ ...RESEND, RESEND_WEBHOOK_SECRET: bad }));
    expect(message, bad).toMatch(/^Invalid config: RESEND_WEBHOOK_SECRET /);
    expect(message, bad).not.toContain(bad);
  }
});

test("a webhook secret whose key decodes to under 16 bytes refuses to boot, naming the setting, never the value", () => {
  for (const bad of ["whsec_A", "whsec_AAEC", `whsec_${Buffer.alloc(15, 7).toString("base64")}`]) {
    const message = thrownBy(() => loadConfig({ ...RESEND, RESEND_WEBHOOK_SECRET: bad }));
    expect(message, bad).toBe(
      "Invalid config: RESEND_WEBHOOK_SECRET — must be the webhook signing secret: its base64 key must decode to at least 16 bytes",
    );
    expect(message, bad).not.toContain(bad);
  }
  const sixteen = `whsec_${Buffer.alloc(16, 7).toString("base64")}`;
  expect(
    (
      loadConfig({ ...RESEND, RESEND_WEBHOOK_SECRET: sixteen }).email as {
        webhookSecret: { reveal(): string };
      }
    ).webhookSecret.reveal(),
  ).toBe(sixteen);
});

test("the provider name must be one of the two", () => {
  expect(thrownBy(() => loadConfig({ ...CONSOLE, EMAIL_PROVIDER: "smtp" }))).toMatch(
    /^Invalid config: EMAIL_PROVIDER /,
  );
});

test("the sender must be an address or a name and an address in angle brackets", () => {
  for (const bad of ["filings", "Novi Corpus filings@example.com", "Novi <filings>", "a@b c"])
    expect(
      thrownBy(() => loadConfig({ ...CONSOLE, EMAIL_FROM: bad })),
      bad,
    ).toMatch(/^Invalid config: EMAIL_FROM /);
  expect(loadConfig({ ...CONSOLE, EMAIL_FROM: "filings@example.com" }).email?.from).toBe(
    "filings@example.com",
  );
});

test("the reply-to must be a plain address", () => {
  expect(
    thrownBy(() => loadConfig({ ...CONSOLE, EMAIL_REPLY_TO: "Support <s@example.com>" })),
  ).toMatch(/^Invalid config: EMAIL_REPLY_TO /);
});

test("the postal address is one line", () => {
  for (const bad of ["1 Example Street\nDover", "1 Example Street\r\nDover"])
    expect(thrownBy(() => loadConfig({ ...CONSOLE, EMAIL_POSTAL_ADDRESS: bad }))).toMatch(
      /^Invalid config: EMAIL_POSTAL_ADDRESS /,
    );
});

test("the link base must be an http or https URL", () => {
  for (const bad of ["www.example.com", "ftp://www.example.com", "javascript:alert(1)"])
    expect(
      thrownBy(() => loadConfig({ ...CONSOLE, PUBLIC_APP_URL: bad })),
      bad,
    ).toMatch(/^Invalid config: PUBLIC_APP_URL /);
});

test("the link base is trimmed like its siblings", () => {
  expect(
    loadConfig({ ...CONSOLE, PUBLIC_APP_URL: "  https://www.example.com/  " }).email?.publicAppUrl,
  ).toBe("https://www.example.com");
});

test("the API key must be one token: whitespace or a control character inside it refuses, never echoed", () => {
  for (const bad of ["re_ab cd", "re_ab\tcd", "re_ab\ncd", "re_ab\u0000cd", "re_ab\u007fcd"]) {
    const message = thrownBy(() => loadConfig({ ...RESEND, RESEND_API_KEY: bad }));
    expect(message, JSON.stringify(bad)).toMatch(/^Invalid config: RESEND_API_KEY /);
    expect(message, JSON.stringify(bad)).not.toContain("re_ab");
  }
  // Surrounding whitespace is trimmed, as for every sibling.
  expect(
    (
      loadConfig({ ...RESEND, RESEND_API_KEY: `  ${API_KEY}\n` }).email as {
        apiKey: { reveal(): string };
      }
    ).apiKey.reveal(),
  ).toBe(API_KEY);
});

test("the console body is off by default and on when asked", () => {
  expect(loadConfig(CONSOLE).email?.consoleShowBody).toBe(false);
  expect(loadConfig({ ...CONSOLE, EMAIL_CONSOLE_SHOW_BODY: "true" }).email?.consoleShowBody).toBe(
    true,
  );
  expect(loadConfig({ ...CONSOLE, EMAIL_CONSOLE_SHOW_BODY: "" }).email?.consoleShowBody).toBe(
    false,
  );
  expect(thrownBy(() => loadConfig({ ...CONSOLE, EMAIL_CONSOLE_SHOW_BODY: "maybe" }))).toMatch(
    /^Invalid config: EMAIL_CONSOLE_SHOW_BODY /,
  );
});

test("the console body setting is an email setting: without the link base it refuses to boot", () => {
  expect(thrownBy(() => loadConfig({ ...BASE, EMAIL_CONSOLE_SHOW_BODY: "true" }))).toBe(
    "Invalid config: EMAIL_CONSOLE_SHOW_BODY is set but PUBLIC_APP_URL is missing: the email system is wired only with PUBLIC_APP_URL, which every link in an email is built on",
  );
});

/** The provider sender's two refusals, on any deployment (Ruling 28): a box that sends real email
 *  prints no body into its log and builds its links on https only. */
const BODY_REFUSED =
  "Invalid config: EMAIL_CONSOLE_SHOW_BODY is refused with EMAIL_PROVIDER=resend: it is the console sender's staging setting, and a box that sends real email prints no body into its log";
const HTTP_REFUSED =
  "Invalid config: PUBLIC_APP_URL must be https with EMAIL_PROVIDER=resend: every link in a real email is built on it";

test("the provider sender refuses the console body on any deployment; the console sender in production mode (the staging proof) boots with it", () => {
  expect(loadConfig(MAINNET_CONSOLE).email?.provider).toBe("console");
  // The staging proof: production mode, the console sender, the bodies shown.
  expect(
    loadConfig({ ...MAINNET_CONSOLE, EMAIL_CONSOLE_SHOW_BODY: "true" }).email?.consoleShowBody,
  ).toBe(true);
  expect(loadConfig({ ...MAINNET_CONSOLE, ...RESEND }).email?.provider).toBe("resend");
  expect(thrownBy(() => loadConfig({ ...RESEND, EMAIL_CONSOLE_SHOW_BODY: "true" }))).toBe(
    BODY_REFUSED,
  );
  expect(
    thrownBy(() =>
      loadConfig({
        ...MAINNET_CONSOLE,
        ...RESEND,
        EMAIL_CONSOLE_SHOW_BODY: "true",
      }),
    ),
  ).toBe(BODY_REFUSED);
  // Set to false, it asks for nothing: the provider sender boots.
  expect(loadConfig({ ...RESEND, EMAIL_CONSOLE_SHOW_BODY: "false" }).email?.consoleShowBody).toBe(
    false,
  );
});

test("the provider sender refuses an http link base on any deployment; the console sender may use one, in production mode too", () => {
  const http = "http://localhost:5173";
  expect(loadConfig({ ...CONSOLE, PUBLIC_APP_URL: http }).email?.publicAppUrl).toBe(http);
  // The staging proof on a laptop: production mode, the console sender, http://localhost.
  expect(loadConfig({ ...MAINNET_CONSOLE, PUBLIC_APP_URL: http }).email?.publicAppUrl).toBe(http);
  expect(thrownBy(() => loadConfig({ ...RESEND, PUBLIC_APP_URL: http }))).toBe(HTTP_REFUSED);
  expect(thrownBy(() => loadConfig({ ...MAINNET_CONSOLE, ...RESEND, PUBLIC_APP_URL: http }))).toBe(
    HTTP_REFUSED,
  );
});

test("redact hides the key and the secret and keeps what an operator checks", () => {
  const shown = redact(
    loadConfig({ ...RESEND, RESEND_MARKETING_SEGMENT_ID: "seg_placeholder" }),
  ) as { email: Record<string, unknown> };
  expect(shown.email).toEqual({
    provider: "resend",
    publicAppUrl: "https://www.example.com",
    from: "Novi Corpus <filings@example.com>",
    postalAddress: "1 Example Street, Suite 100, Dover, DE 19901, USA",
    consoleShowBody: false,
    marketingSegmentId: "seg_placeholder",
    apiKey: "REDACTED",
    webhookSecret: "REDACTED",
  });
  const line = JSON.stringify(redact(loadConfig(RESEND)));
  expect(line).not.toContain(API_KEY);
  expect(line).not.toContain(WEBHOOK_SECRET);
  expect(redact(loadConfig(CONSOLE)).email).toEqual(loadConfig(CONSOLE).email);
  expect(redact(loadConfig(BASE)).email).toBeUndefined();
});

/** A deployment that charges for formation, with the legal-body feature on: the formed door's. */
const CHARGING_LEGAL_BODIES = {
  ...without(
    MAINNET_CONSOLE,
    "PUBLIC_APP_URL",
    "EMAIL_FROM",
    "EMAIL_POSTAL_ADDRESS",
    "EMAIL_PROVIDER",
  ),
  FORMATION_PAYMENT_REQUIRED: "true",
  FORMATION_REVENUE_ADDRESS: "0x000000000000000000000000000000000000BEeF",
  FORMATION_SETTLE_SUBMITTER_KEY: `0x${"c".repeat(64)}`,
  BYO_ATTESTATION_FEE_USDC: "99",
};
const FILING_EMAIL_NEEDED =
  "Invalid config: FORMATION_PAYMENT_REQUIRED is on with LEGAL_BODY_FACTORY_ADDRESS, so the formed door may sell a company, and its guardian is sent the filing email when the State files it: set the email system with the provider's sender (PUBLIC_APP_URL, EMAIL_FROM, EMAIL_POSTAL_ADDRESS, EMAIL_PROVIDER=resend, RESEND_API_KEY, RESEND_WEBHOOK_SECRET)";

test("a deployment that charges with legal bodies on needs the provider's sender: no email system, or the console sender, is refused", () => {
  expect(thrownBy(() => loadConfig(CHARGING_LEGAL_BODIES))).toBe(FILING_EMAIL_NEEDED);
  expect(
    thrownBy(() =>
      loadConfig({
        ...CHARGING_LEGAL_BODIES,
        PUBLIC_APP_URL: CONSOLE.PUBLIC_APP_URL,
        EMAIL_FROM: CONSOLE.EMAIL_FROM,
        EMAIL_POSTAL_ADDRESS: CONSOLE.EMAIL_POSTAL_ADDRESS,
        EMAIL_PROVIDER: "console",
      }),
    ),
  ).toBe(FILING_EMAIL_NEEDED);
  const sending = loadConfig({
    ...CHARGING_LEGAL_BODIES,
    ...without(RESEND, ...Object.keys(BASE)),
  });
  expect(sending.email?.provider).toBe("resend");
});

test("a deployment with legal bodies that does not charge needs no email system", () => {
  expect(
    loadConfig(without(CHARGING_LEGAL_BODIES, "FORMATION_PAYMENT_REQUIRED")).email,
  ).toBeUndefined();
});

test("on mainnet the sender is written out: the email system with no EMAIL_PROVIDER is refused, so the console sender there is never an accident", () => {
  const { EMAIL_PROVIDER: _written, ...unwritten } = MAINNET_CONSOLE;
  expect(thrownBy(() => loadConfig(unwritten))).toBe(
    "Invalid config: on a production deployment (ARC_NETWORK=mainnet) the email system needs EMAIL_PROVIDER written out: resend to send, or console for a staging proof that sends nothing",
  );
  // A blank value is unset, and refused the same.
  expect(thrownBy(() => loadConfig({ ...unwritten, EMAIL_PROVIDER: " " }))).toMatch(
    /needs EMAIL_PROVIDER written out/,
  );
  expect(loadConfig(MAINNET_CONSOLE).email?.provider).toBe("console");
  // Off the mainnet network the default stays the console sender.
  expect(loadConfig(CONSOLE).email?.provider).toBe("console");
  // And a mainnet box without the email system needs no sender at all.
  expect(
    loadConfig(without(unwritten, "PUBLIC_APP_URL", "EMAIL_FROM", "EMAIL_POSTAL_ADDRESS")).email,
  ).toBeUndefined();
});

test("the provider's key and webhook secret are wrapped: any print of the configuration shows neither", () => {
  const email = loadConfig(RESEND).email;
  expect(email?.provider).toBe("resend");
  const printed = [JSON.stringify(email), String(email && "apiKey" in email ? email.apiKey : "")];
  for (const p of printed) {
    expect(p).not.toContain(API_KEY);
    expect(p).not.toContain(WEBHOOK_SECRET);
  }
  if (email?.provider !== "resend") throw new Error("expected the provider sender");
  expect(email.apiKey.reveal()).toBe(API_KEY);
  expect(email.webhookSecret.reveal()).toBe(WEBHOOK_SECRET);
});
