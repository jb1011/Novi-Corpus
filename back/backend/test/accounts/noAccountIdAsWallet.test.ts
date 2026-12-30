/**
 * NOTHING READS AN ACCOUNT ID AS A WALLET, AND THIS FILE KEEPS IT SO.
 *
 * - The guard: every `.ts` file under `src` is read, and each of the shapes by which code has read
 *   an account id as a wallet is a failure that names its file and its line. There is no list of
 *   exceptions. The scanner is a function of the text, so the tests below run it on small inline
 *   sources first: each shape is found where it is, and a near shape that reads a wallet as a
 *   wallet is not.
 * - The compiler: an account id is refused where a guardian's wallet is wanted, and a wallet where
 *   an account is. Those lines are never run; `tsc --noEmit` reads the test files, and a line under
 *   `@ts-expect-error` that it does not refuse fails it.
 * - The last readers: an entity started for a caller whose account id is not its wallet (an
 *   account a sign-in opened, `signInAs`), at the runner, at the onboard door and at the MCP
 *   onboard tool, has that wallet as its guardian and the account id as its owner.
 * - `legacyAccountIdOf`, the one function that turns a wallet into an account id, is called only by
 *   the backfill of the accounts the tables of before knew.
 *
 * The database is real (in memory); the saga is a fake that does nothing. Every address but the
 * test signer's is a placeholder, and the passkey an invention.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type Database from "better-sqlite3";
import { Hono } from "hono";
import type { Address } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type AccountId, NEW_ACCOUNT_ID } from "../../src/accounts/accountId";
import type { Caller } from "../../src/accounts/caller";
import type { GuardianPasskey } from "../../src/adapters/turnkey/provisioner";
import { buildApiApp } from "../../src/api/app";
import { apiOnError } from "../../src/api/errors";
import { mountProtectedRoutes } from "../../src/api/routes/onboard";
import type { AuthVars } from "../../src/auth/middleware";
import { SqliteNonceStore } from "../../src/auth/nonceStore";
import { ownAgentWallet } from "../../src/legalBody/agentWalletRule";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import type { LegalBodyRepository } from "../../src/persistence/legalBodyRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import type { AgentSpec } from "../../src/policy/agentSpec";
import type { EntityRecord } from "../../src/types";
import { OnboardingRunner } from "../../src/workflow/runner";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2 } from "../helpers/customerCompanyFixtures";
import { TEST_FUND_CAPS } from "../helpers/fundCaps";
import { startMcpTestClient } from "../mcp/helpers";

// ── the scanner ──────────────────────────────────────────────────────────────────────────────

/** A place a source reads an account id as a wallet: its file, its line, and the shape found. */
interface Hit {
  file: string;
  line: number;
  rule: string;
}

/** The names an account id goes by in the code. */
const NAMES = "(?:tenantId|ownerTenantId|accountId)";
/**
 * One of them, or a property access ending in one: `row.tenantId`, `p.caller?.accountId`,
 * `row!.ownerTenantId`.
 */
const NAMED = `(?:[A-Za-z_$][\\w$]*[?!]?\\.)*${NAMES}\\b`;
/** An argument before another: text with no comma at its own level, one level of calls in it. */
const ARGUMENT = "(?:[^(),]|\\([^()]*\\))*";
/** The keys under which an object holds a wallet. */
const WALLET_KEYS = "(?:guardian|address|wallet|payer|from|authorizer|signer)";

/** The shapes, each one global so that every place in a file is found. */
const RULES: readonly { rule: string; pattern: RegExp }[] = [
  {
    // `tenantId as Address`, `tenantId! as Address`, `(tenantId) as Address`, and through
    // `unknown`, `any` or `string` first. A call's result ending in the name, `String(tenantId)
    // as Address`, is found too.
    rule: "an account id cast to an address",
    pattern: new RegExp(
      `\\b${NAMES}!?(?:\\s*\\))?\\s+as\\s+(?:(?:unknown|any|string)\\s+as\\s+)?(?:Address\\b|\`0x)`,
      "g",
    ),
  },
  {
    // The name as the first argument, with or without others after it, on one line or wrapped.
    rule: "an account id checksummed as an address",
    pattern: new RegExp(`\\bgetAddress\\(\\s*${NAMED}!?\\s*[,)]`, "g"),
  },
  {
    rule: "an account id compared as an address",
    pattern: new RegExp(
      `\\bisAddressEqual\\(\\s*(?:${NAMED}!?\\s*,|${ARGUMENT},\\s*${NAMED}!?\\s*[,)])`,
      "g",
    ),
  },
  {
    // The name in lower case against anything, or anything in lower case against the name,
    // either side of `===`, `!==`, `==` or `!=`.
    rule: "an account id compared in lower case",
    pattern: new RegExp(
      [
        `\\b${NAMES}[?!]?\\s*\\.toLowerCase\\(\\)\\s*[!=]==?`,
        `[!=]==?\\s*${NAMED}[?!]?\\s*\\.toLowerCase\\(\\)`,
        `\\.toLowerCase\\(\\)\\s*[!=]==?\\s*${NAMED}`,
        `\\b${NAMED}!?\\s*[!=]==?\\s*[\\w$.?!()]*\\.toLowerCase\\(\\)`,
      ].join("|"),
      "g",
    ),
  },
  { rule: "the mark of a place not yet rewritten", pattern: /\blegacyWalletOf\b/g },
  {
    // A key of an object (after `{`, a comma or the start of a line, so not the `:` of a
    // ternary) that holds a wallet, given the name, a property access ending in it, or `tenant`.
    rule: "an account id given as a wallet",
    pattern: new RegExp(
      `(?:(?<=[{,]\\s*)|(?<=^\\s*))\\b${WALLET_KEYS}\\s*:\\s*(?:${NAMED}|tenant\\b)!?(?=\\s*(?:[,;})\\]]|$))`,
      "gm",
    ),
  },
];

/** Every place `text`, the source of `file`, reads an account id as a wallet, in order. */
function scanSource(file: string, text: string): Hit[] {
  const hits: Hit[] = [];
  for (const { rule, pattern } of RULES)
    for (const m of text.matchAll(pattern))
      hits.push({ file, line: text.slice(0, m.index).split("\n").length, rule });
  return hits.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

const BACKEND = join(import.meta.dirname, "..", "..");

/** Every `.ts` file under `src`, by its path from the backend's root, in a stable order. */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.name.endsWith(".ts")) out.push(relative(BACKEND, path));
    }
  };
  walk(join(BACKEND, "src"));
  return out.sort();
}

describe("the guard", () => {
  test("no file under src reads an account id as a wallet", () => {
    const files = sourceFiles();
    // If this is ever small, the guard has quietly stopped reading the tree.
    expect(files.length).toBeGreaterThan(300);
    expect(files).toContain("src/workflow/runner.ts");
    const hits = files.flatMap((file) =>
      scanSource(file, readFileSync(join(BACKEND, file), "utf8")),
    );
    expect(hits).toEqual([]);
  });

  test("no file under src turns a wallet into an account id but the one that defines it and the backfill", () => {
    // A sign-in finds or opens the wallet's account; only the accounts filled in from the tables
    // of before take their wallet's address as their id.
    const files = sourceFiles().filter((file) =>
      /\blegacyAccountIdOf\b/.test(readFileSync(join(BACKEND, file), "utf8")),
    );
    expect(files).toEqual(["src/accounts/accountId.ts", "src/persistence/db.ts"]);
  });
});

// ── the scanner, on inline sources ─────────────────────────────────────────────────────────────

/** An inline source whose third line holds `code`, as a file under src would. */
const sourceWith = (code: string): string =>
  ["import type { Address } from 'viem';", "", code, "export {};"].join("\n");

describe("the scanner finds each shape, naming the file and the line", () => {
  test.each([
    ["const guardian = p.tenantId as Address;", "an account id cast to an address"],
    ["const guardian = tenantId as `0x${string}`;", "an account id cast to an address"],
    ["const owner = row.ownerTenantId as Address;", "an account id cast to an address"],
    ["const owner = ownerTenantId as `0x${string}`;", "an account id cast to an address"],
    ["const wallet = caller.accountId as Address;", "an account id cast to an address"],
    ["const wallet = accountId as `0x${string}`;", "an account id cast to an address"],
    ["const tenant = getAddress(tenantId);", "an account id checksummed as an address"],
    ["const owner = getAddress(ownerTenantId);", "an account id checksummed as an address"],
    ["const wallet = getAddress( accountId );", "an account id checksummed as an address"],
    ["const tenant = getAddress(row.tenantId);", "an account id checksummed as an address"],
    ["const owner = getAddress(p.caller?.accountId);", "an account id checksummed as an address"],
    ["const same = isAddressEqual(tenantId, signer);", "an account id compared as an address"],
    ["const same = isAddressEqual(signer, row.tenantId);", "an account id compared as an address"],
    [
      "const same = isAddressEqual(getAddress(signer), ownerTenantId);",
      "an account id compared as an address",
    ],
    ["const same = tenantId.toLowerCase() === signer;", "an account id compared in lower case"],
    [
      "const other = signer.toLowerCase() !== rec.ownerTenantId.toLowerCase();",
      "an account id compared in lower case",
    ],
    ["const same = p.accountId?.toLowerCase() === x;", "an account id compared in lower case"],
    ["const wallet = legacyWalletOf(id);", "the mark of a place not yet rewritten"],
    ["const roles = { guardian: tenantId, manager };", "an account id given as a wallet"],
    ["const subject = { kind: 'wallet', address: tenant };", "an account id given as a wallet"],
    ["const row = { guardian: ownerTenantId };", "an account id given as a wallet"],
    ["const subject = { address: accountId }", "an account id given as a wallet"],
    // A non-null mark, a double cast, a parenthesised name.
    ["const guardian = tenantId! as Address;", "an account id cast to an address"],
    ["const guardian = tenantId as unknown as Address;", "an account id cast to an address"],
    ["const owner = row.ownerTenantId as any as Address;", "an account id cast to an address"],
    ["const wallet = accountId as string as `0x${string}`;", "an account id cast to an address"],
    ["const guardian = (tenantId) as Address;", "an account id cast to an address"],
    ["const owner = (row.ownerTenantId!) as Address;", "an account id cast to an address"],
    ["const wallet = String(accountId) as Address;", "an account id cast to an address"],
    ["const tenant = getAddress(tenantId, chainId);", "an account id checksummed as an address"],
    ["const tenant = getAddress(tenantId!);", "an account id checksummed as an address"],
    ["const owner = getAddress(row!.ownerTenantId);", "an account id checksummed as an address"],
    ["const owner = getAddress(p.caller!.accountId,);", "an account id checksummed as an address"],
    ["const same = isAddressEqual(tenantId!, signer);", "an account id compared as an address"],
    ["const same = isAddressEqual(signer, row.tenantId!);", "an account id compared as an address"],
    [
      "const same = isAddressEqual(signer, row!.accountId);",
      "an account id compared as an address",
    ],
    ["const same = tenantId!.toLowerCase() === signer;", "an account id compared in lower case"],
    ["const same = w === tenantId.toLowerCase();", "an account id compared in lower case"],
    [
      "const same = w !== row.ownerTenantId?.toLowerCase();",
      "an account id compared in lower case",
    ],
    ["const same = tenantId == w.toLowerCase();", "an account id compared in lower case"],
    [
      "const same = row.accountId! != getAddress(w).toLowerCase();",
      "an account id compared in lower case",
    ],
    ["const same = w.toLowerCase() != accountId;", "an account id compared in lower case"],
    ["const same = w.toLowerCase() == row.tenantId!;", "an account id compared in lower case"],
    ["const same = accountId.toLowerCase() == w;", "an account id compared in lower case"],
    // A wallet's key given a property access, a non-null mark, or under another wallet key.
    ["const roles = { guardian: row.tenantId, manager };", "an account id given as a wallet"],
    ["const roles = { guardian: p.caller?.accountId };", "an account id given as a wallet"],
    ["const roles = { guardian: tenantId! };", "an account id given as a wallet"],
    ["const subject = { address: tenant! };", "an account id given as a wallet"],
    ["const out = { wallet: accountId };", "an account id given as a wallet"],
    ["const quote = { payer: row.ownerTenantId, amount };", "an account id given as a wallet"],
    ["const transfer = { from: tenantId, to };", "an account id given as a wallet"],
    ["const auth = { authorizer: caller.accountId };", "an account id given as a wallet"],
    ["const sig = { signer: tenant, message };", "an account id given as a wallet"],
  ])("%s", (code, rule) => {
    expect(scanSource("src/example.ts", sourceWith(code))).toEqual([
      { file: "src/example.ts", line: 3, rule },
    ]);
  });

  test("a shape spread over lines is found at the line it begins on, and every place of a file is found", () => {
    const text = [
      "const roles = {",
      "  guardian: tenantId,",
      "};",
      "const same = isAddressEqual(",
      "  signer,",
      "  row.tenantId,",
      ");",
      "const wallet = legacyWalletOf(id);",
    ].join("\n");
    expect(scanSource("src/two.ts", text)).toEqual([
      { file: "src/two.ts", line: 2, rule: "an account id given as a wallet" },
      { file: "src/two.ts", line: 4, rule: "an account id compared as an address" },
      { file: "src/two.ts", line: 8, rule: "the mark of a place not yet rewritten" },
    ]);
  });

  test("a call, a cast, a comparison and a key wrapped over lines, as biome wraps a long line, are each found at the line its shape begins on", () => {
    const text = [
      "const owner = getAddress(",
      "  row.ownerTenantId,",
      ");",
      "const guardian = (",
      "  tenantId",
      ") as unknown as Address;",
      "const same =",
      "  signer.toLowerCase() ===",
      "  row.accountId;",
      "const roles = {",
      "  manager,",
      "  payer:",
      "    row.tenantId,",
      "};",
    ].join("\n");
    expect(scanSource("src/wrapped.ts", text)).toEqual([
      { file: "src/wrapped.ts", line: 1, rule: "an account id checksummed as an address" },
      { file: "src/wrapped.ts", line: 5, rule: "an account id cast to an address" },
      { file: "src/wrapped.ts", line: 8, rule: "an account id compared in lower case" },
      { file: "src/wrapped.ts", line: 12, rule: "an account id given as a wallet" },
    ]);
  });
});

describe("the scanner leaves a wallet read as a wallet alone", () => {
  test.each([
    ["a cast", "const id = tenantId as AccountId; const w = wallet as Address;"],
    ["a checksum", "const w = getAddress(caller.wallet); const t = getAddress(tenantIdOf(x));"],
    [
      "a comparison",
      "const same = isAddressEqual(caller.wallet, row.guardian) && sameAccount(a.tenantId, b.tenantId) && w.toLowerCase() === row.guardian.toLowerCase();",
    ],
    ["the one function from a wallet to an account id", "const id = legacyAccountIdOf(wallet);"],
    [
      "a wallet given as a wallet",
      "const roles = { guardian: caller.wallet, address: caller.wallet, tenantId, owner: tenant };",
    ],
    ["a guardian's wallet", "const roles = { guardian: caller.wallet };"],
    ["a sender's wallet", "const transfer = { from: caller.wallet, to };"],
    ["a payer's wallet", "const quote = { payer: row.quotePayer, amount };"],
    ["a ternary", "const g = ok ? guardian : tenantId; const w = paid ? payer : row.accountId;"],
    [
      "a near cast, checksum and comparison",
      "const id = raw as unknown as AccountId; const w = getAddress(caller.wallet, chainId); const same = w === row.guardian.toLowerCase() && tenantIdOf(x) === w.toLowerCase();",
    ],
  ])("%s", (_family, code) => {
    expect(scanSource("src/example.ts", sourceWith(code))).toEqual([]);
  });
});

// ── the compiler ─────────────────────────────────────────────────────────────────────────────

describe("the compiler", () => {
  test("refuses an account id where a guardian's wallet is wanted, and a wallet where an account is", () => {
    // Never run: `tsc --noEmit` reads it, and fails on a line below that it does not refuse.
    const refused = (repo: LegalBodyRepository, id: AccountId, wallet: Address) => {
      // @ts-expect-error an account id is not the guardian's wallet
      ownAgentWallet(wallet, id);
      // @ts-expect-error a wallet is not the account a legal body is owned by
      repo.findOwned(wallet, "lb_example");
    };
    expect(refused).toBeTypeOf("function");
  });
});

// ── the last readers: an entity's guardian ───────────────────────────────────────────────────

/** The wallet the caller signed in with: a test signer. */
const W = ANVIL_ACCOUNT_2.address;
const MANAGER = "0x000000000000000000000000000000000000000C";
const PLATFORM_MANAGER = "0x000000000000000000000000000000000000000E";
const PASSKEY: GuardianPasskey = {
  authenticatorName: "Test Key",
  challenge: "Y2hhbGxlbmdl",
  attestation: {
    credentialId: "cred-1",
    clientDataJson: "e30=",
    attestationObject: "o2M=",
    transports: ["internal"],
  },
};
/** A spec as a caller sends it: the server sets the guardian and the manager. */
const SPEC = {
  name: "ExampleAgent",
  roles: { manager: MANAGER },
  treasury: {
    payoutAddress: "0x000000000000000000000000000000000000000D",
    spendingCapUsdc: "100.00",
    spendingPeriod: "30d",
  },
  governance: { amendmentDelay: "24h" },
};

let db: Database.Database;
let repo: SqliteEntityRepository;
/** An account whose id is not its wallet, and the wallet `W` its session was made with. */
let caller: Caller;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteEntityRepository(db);
  // Signed in as the API signs a wallet in: an account of its own, whose id is not an address.
  caller = { accountId: (await signInAs(sessionDepsOf(db), { address: W })).accountId, wallet: W };
});
afterEach(() => db.close());

/** A runner whose saga leaves the claimed row as it is. */
const runnerOf = () =>
  new OnboardingRunner({
    repo,
    runSaga: async (i: { idempotencyKey: string }) => repo.findByIdempotencyKey(i.idempotencyKey)!,
    fundCaps: TEST_FUND_CAPS,
  });

/** The entity row of `id`: its guardian is `W`, its owner the account id, and the spec it keeps
 *  names `W` as the guardian. */
function expectGuardedByW(id: string): EntityRecord {
  const row = repo.findByIdempotencyKey(id);
  if (!row) throw new Error(`no entity ${id}`);
  expect(id).toBe(`${caller.accountId}:${row.name}`);
  expect(row.guardian).toBe(W);
  expect(row.ownerTenantId).toBe(caller.accountId);
  expect(JSON.parse(row.specJson ?? "{}").roles.guardian).toBe(W);
  return row;
}

describe("an entity started for a caller whose account id is not its wallet", () => {
  test("the caller of these tests has an account id that is not its wallet", () => {
    expect(caller.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(caller.accountId.toLowerCase()).not.toBe(W.toLowerCase());
  });

  test("runner.start: the entity's guardian is the wallet given, its owner and its key the account id", async () => {
    const runner = runnerOf();
    const spec = {
      ...SPEC,
      roles: { manager: PLATFORM_MANAGER, guardian: W },
    } as unknown as AgentSpec;
    const { id, status } = runner.start({
      spec,
      userKey: "ExampleAgent",
      tenantId: caller.accountId,
      guardian: caller.wallet,
      guardianPasskey: PASSKEY,
    });
    expect(status).toBe("pending");
    expectGuardedByW(id);
    await runner.settled();
  });

  test("POST /onboard: roles.guardian and the entity's guardian are the session's wallet", async () => {
    const runner = runnerOf();
    const app = new Hono<{ Variables: AuthVars }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => {
      c.set("tenantId", caller.accountId);
      c.set("wallet", caller.wallet);
      await next();
    });
    mountProtectedRoutes(app, {
      fullProductAvailable: true,
      platformManagerAddress: PLATFORM_MANAGER,
      repo,
      runner,
    } as never);
    const res = await app.request("/onboard", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec: SPEC, guardianPasskey: PASSKEY }),
    });
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    await runner.settled();
    expect(expectGuardedByW(id).manager).toBe(PLATFORM_MANAGER);
  });

  test("the MCP onboard_agent tool: roles.guardian and the entity's guardian are the key's wallet", async () => {
    const runner = runnerOf();
    const apiKeys = new SqliteApiKeyStore(db);
    const passkeys = new SqlitePasskeyStore(db);
    const app = buildApiApp({
      webOrigin: "*",
      nonceStore: new SqliteNonceStore(db),
      siweDomain: "wizard.local",
      chainId: 5042002,
      jwtSecret: "s",
      jwtTtlSec: 3600,
      repo,
      runner,
      passkeyRpId: "wizard.local",
      apiKeys,
      passkeys,
      platformManagerAddress: PLATFORM_MANAGER,
      fullProductAvailable: true,
    } as never);
    const handle = passkeys.store(caller, PASSKEY);
    const { key } = apiKeys.mint(caller, { capability: "provision" });
    const { client, close } = await startMcpTestClient(app, key);
    try {
      const res = await client.callTool({
        name: "onboard_agent",
        arguments: { spec: SPEC, passkeyId: handle },
      });
      const out = JSON.parse((res.content as { text: string }[])[0]!.text) as {
        id: string;
        status: string;
      };
      expect(out.status).toBe("pending");
      await runner.settled();
      expect(expectGuardedByW(out.id).manager).toBe(PLATFORM_MANAGER);
    } finally {
      await close();
    }
  });
});
