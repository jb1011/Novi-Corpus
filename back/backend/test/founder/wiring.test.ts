import { createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
/**
 * What the composition root builds and starts for the founders: the Face ID settings from the
 * configuration, and the look at the parent organization's origins, which never holds the start.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type FounderClient, FounderOrgRefusedError } from "../../src/adapters/turnkey/founderOrg";
import { loadConfig } from "../../src/config/env";
import { founderSignInCheck } from "../../src/founder/signInCheck";
import { READ_LIMIT_MS, unavailable } from "../../src/founder/turnkeyLimits";
import {
  founderDepsOf,
  founderFaceIdOf,
  guardianFactsOf,
  reportParentOrigins,
} from "../../src/founder/wiring";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { FOUNDER_ORIGIN, FOUNDER_PARENT, turnkeyError } from "../helpers/founderFakes";
import { clearScreening } from "../helpers/screeningFixtures";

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

/** How SQLite looks up each statement `read` runs on a new database, in the order they are run. */
async function plansOf(read: (db: Database.Database) => unknown): Promise<string[]> {
  const db = openDatabase(":memory:");
  migrate(db);
  const reads: string[] = [];
  const { prepare } = db;
  db.prepare = (sql: string) => {
    const made = prepare.call(db, sql);
    for (const how of ["get", "all"] as const) {
      const run = made[how];
      made[how] = ((...values: unknown[]) => {
        reads.push(sql);
        return run.apply(made, values as never);
      }) as never;
    }
    return made as never;
  };
  await read(db);
  db.prepare = prepare;
  const plans = reads.map((sql) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("x") as { detail: string }[])
      .map(({ detail }) => detail)
      .join(" | "),
  );
  db.close();
  return plans;
}

test("what a sign-in reads of a wallet none of our rows names is one row found by index each time, in four tables", async () => {
  const plans = await plansOf(async (db) => {
    const deps = founderDepsOf(db, {
      accounts: new SqliteAccountRepository(db),
      accessList: new SqliteAccessListRepository(db),
      invitationRequired: false,
      newAccountLimiter: () => true,
      faceId: undefined,
      platform: [],
      chainId: 5042002,
      screening: clearScreening(db, () => 0),
    });
    const address = `0x${"1".repeat(40)}` as const;
    const open = () => "opened";
    expect(await founderSignInCheck(deps, { address, caller: "c", admit: () => {}, open })).toBe(
      "opened",
    );
  });
  for (const plan of plans)
    expect(plan).toMatch(
      /^SEARCH \w+ USING (COVERING )?INDEX idx_(account_wallets|reserved_owner_wallets|recovery_kit_addresses|founder_sign_ins)_/,
    );
  for (const table of ["reserved_owner_wallets", "recovery_kit_addresses", "founder_sign_ins"])
    expect(plans.join(), table).toContain(table);
  expect(plans.join()).not.toMatch(/SCAN/);
});

test("what an order reads of the guardian accounts is found by index", async () => {
  const plans = await plansOf((db) => {
    const facts = guardianFactsOf(db);
    expect(facts.companyHasAccount("co_none")).toBe(false);
    expect(facts.walletOnlySignsIn(`0x${"1".repeat(40)}`)).toBe(false);
  });
  expect(plans).toEqual([
    expect.stringMatching(/^SEARCH guardian_accounts USING INDEX \S+company_in_use/),
    expect.stringMatching(/^SEARCH founder_sign_ins USING INDEX \S+wallet/),
    expect.stringMatching(/^SEARCH reserved_owner_wallets USING INDEX \S+wallet/),
  ]);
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

  /** The file's text, each run of blanks as one, and the text `from` opens with. */
  const text = main.replace(/\s+/g, " ");
  const rest = (from: string, length = 400) => {
    const [, next, ...more] = text.split(from);
    expect([next !== undefined, more.length], from).toEqual([true, 0]);
    return (next as string).slice(0, length);
  };

  test("takes no order that would name a Guardian of before: by the setting, and by what is stored whatever the setting", () => {
    const orders = rest("const legalBodyOrders", 20_000).split("const legalBodyGasSeed")[0];
    expect(orders).toContain(" ordersNotOpen: accountTable !== null, ");
    expect(orders).toContain(" guardianFacts: guardianFactsOf(db), ");
  });

  test("makes no company that could never have a Guardian: the formed door reads what is stored whatever the setting, as the order door does", () => {
    const companyDeps = rest("const companyDeps = ", 20_000).split(" : undefined; ")[0];
    expect(companyDeps).toContain(" guardianFacts: guardianFactsOf(db), ");
    // Beside the switch, never under it.
    expect(companyDeps).not.toMatch(/\{[^{}]*\.\.\.\([^()]*guardianFacts/);
  });

  test("lets the platform's direct calls go to the contract that creates an account, and to no other", () => {
    expect(rest("const arc = new ArcAdapter(", 900)).toContain(
      " ...(accountTable ? { directCallTargets: [accountTable.proxyFactory] } : {}), ",
    );
    expect(text.match(/directCallTargets/g)).toHaveLength(1);
  });

  test("gives the guardian accounts to the formed door, the sweeper and the check of wallets, where they are on", () => {
    expect(rest("const companyDeps = ", 4_000)).toContain(
      " ...(accountGate ? { guardianAccounts: { founder, offered: accountGate.offered } } : {}), ",
    );
    const sweeper = rest("new LegalBodySweeper(", 900);
    expect(sweeper).toContain(
      " guardianAccounts: accountGate && accountChain && cfg.guardianAccounts ? { accounts: founder.guardianAccounts, sends: new SqliteGuardianAccountSendRepository(db), ",
    );
    expect(sweeper).toContain(" offered: accountGate.offered, ");
    expect(sweeper).toContain(" maxCreatesPerDay: cfg.guardianAccounts.maxCreatesPerDay, ");
    expect(
      text.split("agentWallet: (agentId: bigint) => legalBodyChain.agentWallet(agentId), "),
    ).toHaveLength(2);
    expect(
      rest("agentWallet: (agentId: bigint) => legalBodyChain.agentWallet(agentId), "),
    ).toContain("...(accountTable ? { guardianAccounts: founder.guardianAccounts } : {}), ");
  });

  test("gives the sign-in and the founder doors one limiter of new accounts", () => {
    expect(main.match(/newAccountLimiter\(\)/g)).toHaveLength(1);
  });
});
