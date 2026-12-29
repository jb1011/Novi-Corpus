/**
 * What the composition root builds and starts for the founders: the Face ID settings from the
 * configuration, and the look at the parent organization's origins, which never holds the start.
 */
import { createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type FounderClient, FounderOrgRefusedError } from "../../src/adapters/turnkey/founderOrg";
import { loadConfig } from "../../src/config/env";
import { READ_LIMIT_MS, unavailable } from "../../src/founder/turnkeyLimits";
import { founderFaceIdOf, reportParentOrigins } from "../../src/founder/wiring";
import { FOUNDER_ORIGIN, FOUNDER_PARENT, turnkeyError } from "../helpers/founderFakes";

const BASE = {
  ARC_TESTNET_RPC_URL: "https://rpc.example",
  PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
};

let ops: Record<string, unknown>[];
let boot: string[];
beforeEach(() => {
  ops = [];
  boot = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    ops.push(JSON.parse(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    boot.push(line);
  });
  return () => vi.restoreAllMocks();
});
afterEach(() => vi.useRealTimers());

const faceIdWith = (getOrganizationConfigs: FounderClient["getOrganizationConfigs"]) => ({
  client: { getOrganizationConfigs } as unknown as FounderClient,
  organizationId: FOUNDER_PARENT,
  rpId: "app.example.com",
  origins: [FOUNDER_ORIGIN],
  keySlots: 5,
});
const parentWith = (value: string | undefined) =>
  faceIdWith((async () => ({
    configs: {
      features: value === undefined ? [] : [{ name: "FEATURE_NAME_WEBAUTHN_ORIGINS", value }],
    },
  })) as never);

describe("the parent organization's origins, at the start", () => {
  test("ours: no line", async () => {
    await reportParentOrigins(parentWith(FOUNDER_ORIGIN));
    expect([ops, boot]).toEqual([[], []]);
  });

  test("not set, or others: one boot line and one critical line", async () => {
    for (const [value, state] of [
      [undefined, "not_set"],
      ["https://evil.example", "other"],
    ] as const) {
      ops.length = 0;
      boot.length = 0;
      await reportParentOrigins(parentWith(value));
      expect(boot).toEqual([expect.stringMatching(/^\[boot\] .*origins/)]);
      expect(ops).toEqual([
        {
          opslog: "founder_origins_not_ours",
          at: expect.any(String),
          level: "error",
          severity: "CRITICAL",
          state,
        },
      ]);
    }
  });

  test("not readable, or never answered: one warning line, and it never throws", async () => {
    await reportParentOrigins(
      faceIdWith(async () => {
        throw turnkeyError(7, "no access for somebody");
      }),
    );
    expect(ops).toEqual([
      expect.objectContaining({ opslog: "founder_origins_unread", level: "warn", code: 7 }),
    ]);
    expect(JSON.stringify(ops)).not.toContain("somebody");
    ops.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const reported = reportParentOrigins(faceIdWith(() => new Promise(() => {})));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await reported;
    expect(ops).toEqual([
      expect.objectContaining({ opslog: "founder_origins_unread", level: "warn" }),
    ]);
    expect(boot).toEqual([]);
  });
});

describe("the line of a check that could not be made", () => {
  test("says our own words, and of anybody else's error its name and code only", () => {
    const cause = turnkeyError(3, "bad attestation of credential-xyz");
    unavailable(new FounderOrgRefusedError("Turnkey refused the passkey", { cause }));
    unavailable(cause);
    unavailable(new TypeError("fetch failed for credential-xyz"));
    unavailable("credential-xyz");
    expect(ops.map(({ at: _, ...line }) => line)).toEqual([
      {
        opslog: "founder_check_unavailable",
        level: "warn",
        error: "Turnkey refused the passkey",
      },
      {
        opslog: "founder_check_unavailable",
        level: "warn",
        errorName: "TurnkeyRequestError",
        code: 3,
      },
      { opslog: "founder_check_unavailable", level: "warn", errorName: "TypeError" },
      { opslog: "founder_check_unavailable", level: "warn", errorName: "unknown" },
    ]);
  });
});

test("Face ID is what the founders' block says, or nothing", () => {
  expect(founderFaceIdOf(loadConfig(BASE))).toBeUndefined();
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const faceId = founderFaceIdOf(
    loadConfig({
      ...BASE,
      TURNKEY_FOUNDER_ORGANIZATION_ID: FOUNDER_PARENT,
      TURNKEY_FOUNDER_API_PUBLIC_KEY: ecdh.getPublicKey("hex", "compressed"),
      TURNKEY_FOUNDER_API_PRIVATE_KEY: ecdh.getPrivateKey("hex").padStart(64, "0"),
      FOUNDER_KEY_SLOTS: "3",
      FOUNDER_PASSKEY_RP_ID: "app.example.com",
      FOUNDER_PASSKEY_ORIGINS: FOUNDER_ORIGIN,
    }),
  );
  expect(faceId).toEqual({
    client: expect.any(Object),
    organizationId: FOUNDER_PARENT,
    rpId: "app.example.com",
    origins: [FOUNDER_ORIGIN],
    keySlots: 3,
  });
});

describe("the composition root", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");

  test("does not wait for the look at the origins", () => {
    expect(main).toMatch(/void reportParentOrigins\(/);
    expect(main).not.toMatch(/await reportParentOrigins/);
  });

  test("starts the guardian accounts' check only where they are on, and stops it with the pot's", () => {
    expect(main).toMatch(/cfg\.guardianAccounts\?\.on[^;]*accountAddresses\(cfg\.chainId\)/s);
    expect(main).toMatch(/startAccountGate\(\{/);
    expect(main).toMatch(/\.\.\.\(accountGate \? \[accountGate\] : \[\]\)/);
  });

  test("gives the sign-in and the founder doors one limiter of new accounts", () => {
    expect(main.match(/newAccountLimiter\(\)/g)).toHaveLength(1);
  });
});
