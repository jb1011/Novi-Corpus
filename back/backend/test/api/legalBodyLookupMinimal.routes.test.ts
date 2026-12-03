/**
 * GET /legal-bodies/:address for a Minimal legal body. Only when the full-product resolver knows
 * nothing of the address, and the statement is wired, is the address answered from a statement
 * whose agent wallet, read fresh, is that address; failing that, from a pot a body declared; and,
 * asked last, from the statement of the agent whose row records the address as its legal body's
 * own. Every full-product answer stays exactly as it is, and so does the lookup on a deployment
 * without the statement.
 *
 * The statement service over a real in-memory database and a fake chain, on a fixed clock; the
 * full-product resolver is a fake. Every key is one of anvil's published test accounts, every
 * other address a placeholder, and every name and filing number an invention.
 */
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApiApp } from "../../src/api/app";
import { CHARTER_RECORD_NOTES, type CharterRecordDeps } from "../../src/legalBody/charterRecord";
import { type Grant, buildGrant } from "../../src/legalBody/grant";
import type { LegalBodyPotDeps } from "../../src/legalBody/pot";
import { verifyPublicStatement } from "../../src/legalBody/publicStatement";
import { SAFE_PROXY_RUNTIME_CODE_HASH } from "../../src/legalBody/safePot";
import type { LegalBodyResolution, LegalBodyStanding } from "../../src/payments/legalBody";
import { SqliteLegalBodyPotRepository } from "../../src/persistence/legalBodyPotRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqliteLegalBodyTreasuryRepository } from "../../src/persistence/legalBodyTreasuryRepository";
import type { EntityRecord } from "../../src/types";
import { charterBody, octoberBody, recordDeps } from "../helpers/charterRecordFixtures";
import { ANVIL_ACCOUNT_2, CHAIN_ID } from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import {
  CLOCK_MS,
  CLOCK_S,
  FakeStatementChain,
  OWNER,
  type StatementStores,
  TEST_ATTESTOR,
  bodyIn,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";
import {
  A,
  HEALTHY,
  V3_ADDRESS,
  fakePotChain,
  fakeRegistry,
  notePot,
  potDeps,
  servedBirth,
  statedPotBody,
} from "../helpers/potFixtures";

/** The lookup's links, and the statement's own: distinct, so an answer shows which it used. */
const TRANSPARENCY = "https://www.example.test/transparency";
const METADATA_BASE = "https://api.example.test";
const STATEMENT_TRANSPARENCY = "https://statements.example.test/transparency";
const STATEMENT_BASE = "https://statements.example.test/legal-bodies/by-agent/";
/** The form's address on the same base. */
const ACT_FORM = "https://statements.example.test/legal-bodies/act-form/1";
const CHECKED_AT = new Date(CLOCK_MS).toISOString();
const FRESH = "public, max-age=15";
const NO_STORE = "no-store";
const UNAVAILABLE = {
  error: "unavailable",
  message: "could not check right now; try again shortly",
};

/** Placeholders: a full-product entity's payment address, another agent wallet, and an address
 *  nothing knows. */
const POCKET = getAddress("0x0000000000000000000000000000000000000fee");
const WALLET = getAddress("0x00000000000000000000000000000000000a11e7");
const STRANGER = getAddress("0x000000000000000000000000000000000000dead");

let s: StatementStores;
let chain: FakeStatementChain;
let clock: number;
let printed: string[];

beforeEach(() => {
  s = openStatementStores();
  chain = new FakeStatementChain();
  clock = CLOCK_MS;
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

// biome-ignore lint/suspicious/noExplicitAny: an ops line, read field by field
type OpsLine = Record<string, any>;

/** The ops lines printed for `event`, each without its `opslog` and `at` fields. */
function opsLines(event: string): OpsLine[] {
  return printed.flatMap((line) => {
    try {
      const { opslog, at: _at, ...fields } = JSON.parse(line) as OpsLine;
      return opslog === event ? [fields] : [];
    } catch {
      return [];
    }
  });
}

/** A shared read budget that counts every `take`, and never refuses. */
function countingBudget() {
  const budget = {
    calls: 0,
    take(): boolean {
      budget.calls += 1;
      return true;
    },
  };
  return budget;
}

/** A full-product legal body, as the resolver finds one: an entity of the full product. */
const fullProduct = (
  standing: LegalBodyStanding,
  matchedBy: "pocket" | "treasury" = "pocket",
): LegalBodyResolution =>
  ({
    kind: "body",
    matchedBy,
    standing,
    entity: {
      idempotencyKey: "tenant-a:agent",
      name: "Example Agent",
      agentId: "7001",
      publicId: "22222222-2222-2222-2222-222222222222",
      pocketAddress: POCKET,
      companyId: null,
    } as unknown as EntityRecord,
  }) as LegalBodyResolution;

interface AppOptions {
  /** What the full-product resolver answers for every address: nothing, unless told. */
  resolve?: () => Promise<LegalBodyResolution>;
  /** false: no statement deps, as on a deployment without the attestation key. */
  statements?: boolean;
  readBudget?: { take(): boolean };
  /** The network the lookup names. */
  network?: "testnet" | "mainnet";
  /** The company's pot: none unless given. */
  pot?: LegalBodyPotDeps;
  /** The treasury of record: none unless given. */
  treasury?: SqliteLegalBodyTreasuryRepository;
  /** The Charter record: none unless given. */
  charter?: CharterRecordDeps;
}

function makeApp(o: AppOptions = {}) {
  const readBudget = o.readBudget ?? countingBudget();
  return buildApiApp({
    webOrigin: "https://www.example.test",
    jwtSecret: "s",
    now: () => clock,
    legalBodyPot: o.pot,
    legalBodyCharter: o.charter,
    legalBodyTreasury:
      o.treasury === undefined
        ? undefined
        : { repo: o.treasury, registry: { getAgentWallet: fakeRegistry().getAgentWallet } },
    legalBody: {
      resolver: { resolve: o.resolve ?? (async () => ({ kind: "none" })) },
      readBudget,
      links: { transparency: TRANSPARENCY, metadataBase: METADATA_BASE },
      network: o.network ?? "testnet",
    },
    legalBodyStatements:
      o.statements === false
        ? undefined
        : statementDeps(s, chain, {
            readBudget,
            now: () => clock,
            links: {
              transparency: STATEMENT_TRANSPARENCY,
              statementBase: STATEMENT_BASE,
              actForm: ACT_FORM,
            },
          }),
  } as never);
}
type App = ReturnType<typeof makeApp>;

const get = (app: App, address: string) => app.request(`/legal-bodies/${address}`);

/** A distinct valid lower-case address per index. */
const addr = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;

/** A linked row of a ready company whose check passed, for agent 42, linked on chain too: its
 *  identity owner is `owner` (OWNER unless told), and so is the agent's wallet unless told. */
function linkedBody(
  o: { owner?: Address; wallet?: Address; status?: "draft" | "ready" } = {},
): LegalBodyRecord {
  const companyId = readyCompany(s, { status: o.status });
  s.checks.append(passedCheck(companyId));
  const row = bodyIn("linked", s, companyId, { owner: o.owner });
  chain.link(row, { wallet: o.wallet });
  return row;
}

/** The keys of a Minimal answer, in the order they are served. */
const MINIMAL_KEYS = [
  "address",
  "legalBody",
  "standing",
  "agentId",
  "publicId",
  "name",
  "network",
  "links",
  "formation",
  "checkedAt",
  "statement",
  "treasury",
  "pot",
];

test("a full-product answer is the same, byte for byte, with the statement wired or not, even for an address a Minimal body also has", async () => {
  // The Minimal body's identity owner and agent wallet ARE the full-product entity's pocket.
  linkedBody({ owner: POCKET });
  const ownerFinder = vi.spyOn(s.repo, "listAgentIdsByIdentityOwner");
  for (const resolved of [
    fullProduct("active"),
    fullProduct("inactive", "treasury"),
    fullProduct("unknown"),
  ]) {
    const served = async (statements: boolean) => {
      printed = [];
      const res = await get(makeApp({ resolve: async () => resolved, statements }), POCKET);
      return {
        status: res.status,
        cache: res.headers.get("cache-control"),
        text: await res.text(),
        lines: opsLines("legal_body_lookup"),
      };
    };
    const without = await served(false);
    const withStatement = await served(true);
    expect(withStatement, resolved.kind === "body" ? resolved.standing : "none").toEqual(without);
    expect(JSON.parse(withStatement.text)).not.toHaveProperty("statement");
  }
  // The statement was never asked.
  expect(ownerFinder).not.toHaveBeenCalled();
  expect(chain.snapshots).toEqual([]);
});

describe("the Minimal branch", () => {
  test("an address no Minimal body has: the lookup's own legalBody false, memoised", async () => {
    linkedBody();
    const app = makeApp();
    const res = await get(app, STRANGER.toLowerCase());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const body = await res.json();
    expect(body).toEqual({
      address: STRANGER,
      legalBody: false,
      standing: null,
      checkedAt: CHECKED_AT,
    });
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "none", standing: null }]);
    // No candidate: not a single chain read.
    expect(chain.snapshots).toEqual([]);

    const ownerFinder = vi.spyOn(s.repo, "listAgentIdsByIdentityOwner");
    clock += 14_999;
    expect(await (await get(app, STRANGER)).json()).toEqual(body);
    expect(ownerFinder).not.toHaveBeenCalled();
  });

  test("a candidate whose wallet the chain shows elsewhere: legalBody false", async () => {
    linkedBody({ wallet: WALLET });
    const res = await get(makeApp(), OWNER);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    expect(await res.json()).toEqual({
      address: OWNER,
      legalBody: false,
      standing: null,
      checkedAt: CHECKED_AT,
    });
    // The wallets were read, and no statement was made.
    expect(chain.snapshots).toEqual([[{ agentId: 42n, bodies: [] }]]);
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "none", standing: null }]);
  });

  test("the agent's wallet: the signed statement, the company's name, no metadata, no formation; memoised", async () => {
    const row = linkedBody();
    const budget = countingBudget();
    const app = makeApp({ readBudget: budget });
    const res = await get(app, OWNER.toLowerCase());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(MINIMAL_KEYS);
    expect(body).toEqual({
      address: OWNER,
      legalBody: true,
      standing: "active",
      agentId: "42",
      publicId: row.publicId,
      name: "Example Holdings LLC",
      network: "testnet",
      links: { transparency: TRANSPARENCY, metadata: null, statement: `${STATEMENT_BASE}42` },
      formation: null,
      checkedAt: CHECKED_AT,
      statement: expect.any(Object),
      treasury: null,
      pot: null,
    });
    expect(Object.keys(body.links)).toEqual(["transparency", "metadata", "statement"]);
    expect(body.statement.message).toMatchObject({
      agentId: "42",
      agentWallet: OWNER,
      legalName: "Example Holdings LLC",
      standing: "active",
    });
    await expect(
      verifyPublicStatement(body.statement, {
        attestor: TEST_ATTESTOR.address,
        expectedChainId: CHAIN_ID,
        nowSeconds: CLOCK_S,
      }),
    ).resolves.toBe(true);
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "statement", standing: "active" }]);

    // The memo holds it as a definitive answer: within the window no read and no token.
    const reads = chain.snapshots.length;
    clock += 14_000;
    const hit = await get(app, OWNER);
    expect(hit.headers.get("cache-control")).toBe(FRESH);
    expect(await hit.json()).toEqual(body);
    expect(chain.snapshots).toHaveLength(reads);
    expect(budget.calls).toBe(1);
  });

  test("network and the transparency link are the lookup's; the statement link is the statement's", async () => {
    linkedBody();
    const body = await (await get(makeApp({ network: "mainnet" }), OWNER)).json();
    expect(body.network).toBe("mainnet");
    expect(body.links).toEqual({
      transparency: TRANSPARENCY,
      metadata: null,
      statement: `${STATEMENT_BASE}42`,
    });
  });

  test("a body whose company is not paid for yet is stated too: standing pending, memoised", async () => {
    linkedBody({ status: "draft" });
    const app = makeApp();
    const res = await get(app, OWNER);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const body = await res.json();
    expect(body).toMatchObject({ legalBody: true, standing: "pending", agentId: "42" });
    expect(body.statement.message.standing).toBe("pending");
    expect(opsLines("legal_body_lookup")).toEqual([
      { matchedBy: "statement", standing: "pending" },
    ]);
    clock += 1_000;
    expect(await (await get(app, OWNER)).json()).toEqual(body);
  });

  test("a chain read that fails, of the wallets or of the statement: unknown, unsigned, no agent named, no-store, never memoised", async () => {
    linkedBody();
    for (const failing of [1, 2]) {
      chain.snapshots.length = 0;
      printed = [];
      const app = makeApp();
      chain.beforeSnapshot = (n) => {
        if (n === failing)
          throw Object.assign(new Error("HTTP request failed. URL: https://rpc.example/v2/key"), {
            name: "HttpRequestError",
          });
      };
      const res = await get(app, OWNER);
      expect(res.status, `snapshot ${failing}`).toBe(200);
      expect(res.headers.get("cache-control"), `snapshot ${failing}`).toBe(NO_STORE);
      const text = await res.text();
      const body = JSON.parse(text);
      expect(body, `snapshot ${failing}`).toEqual({
        address: OWNER,
        legalBody: true,
        standing: "unknown",
        agentId: null,
        publicId: null,
        name: "",
        network: "testnet",
        links: { transparency: TRANSPARENCY, metadata: null },
        formation: null,
        checkedAt: CHECKED_AT,
        statement: null,
        treasury: null,
        pot: null,
      });
      expect(Object.keys(body)).toEqual(MINIMAL_KEYS);
      expect(text).not.toContain("rpc.example");
      expect(opsLines("legal_body_lookup")).toEqual([
        { matchedBy: "statement", standing: "unknown" },
      ]);

      // The node recovers; same instant, and no memo entry stands in the way.
      chain.beforeSnapshot = () => {};
      const next = await get(app, OWNER);
      expect(next.headers.get("cache-control")).toBe(FRESH);
      expect((await next.json()).standing).toBe("active");
    }
  });

  test("a database read that fails: the flat 503, no-store, never memoised, one ops line naming the error", async () => {
    linkedBody();
    const ownerFinder = vi
      .spyOn(s.repo, "listAgentIdsByIdentityOwner")
      .mockImplementationOnce(() => {
        throw Object.assign(new Error("SQLITE_BUSY: database is locked"), { name: "SqliteError" });
      });
    const app = makeApp();
    const res = await get(app, OWNER);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(UNAVAILABLE);
    expect(text).not.toContain("SQLITE");
    expect(opsLines("legal_body_statement_db_failed")).toEqual([{ errorName: "SqliteError" }]);
    expect(printed.join("\n")).not.toContain("database is locked");
    expect(opsLines("legal_body_lookup")).toEqual([]);

    const next = await get(app, OWNER);
    expect(next.status).toBe(200);
    expect((await next.json()).standing).toBe("active");
    expect(ownerFinder).toHaveBeenCalledTimes(2);
  });

  test("a resolver that throws is the lookup's own 503: the statement is not asked", async () => {
    linkedBody();
    const ownerFinder = vi.spyOn(s.repo, "listAgentIdsByIdentityOwner");
    const app = makeApp({
      resolve: async () => {
        throw new Error("database is locked");
      },
    });
    const res = await get(app, OWNER);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(UNAVAILABLE);
    expect(ownerFinder).not.toHaveBeenCalled();
    expect(opsLines("legal_body_statement_db_failed")).toEqual([]);
  });

  test("one token from each budget per miss, however many reads the branch makes", async () => {
    linkedBody();
    const budget = countingBudget();
    const from = { "x-forwarded-for": "10.0.0.1, 192.0.2.21" };
    const app = makeApp({ readBudget: budget });
    expect((await app.request(`/legal-bodies/${OWNER}`, { headers: from })).status).toBe(200);
    // The wallets' snapshot and the statement's: two reads behind one token.
    expect(chain.snapshots).toHaveLength(2);
    expect(budget.calls).toBe(1);
    // The rest of the client's ten tokens: one each.
    for (let i = 1; i <= 9; i += 1)
      expect((await app.request(`/legal-bodies/${addr(i)}`, { headers: from })).status).toBe(200);
    expect(budget.calls).toBe(10);
    const refused = await app.request(`/legal-bodies/${STRANGER}`, { headers: from });
    expect(refused.status).toBe(429);
  });
});

describe("the company's pot", () => {
  /** When the pot was declared: an hour before the clock. */
  const DECLARED_AT = CLOCK_S - 3_600;
  let potChain: ReturnType<typeof fakePotChain>;
  beforeEach(() => {
    potChain = fakePotChain();
  });
  const pot = (): LegalBodyPotDeps =>
    potDeps(s, {
      registry: { getAgentWallet: fakeRegistry().getAgentWallet },
      chain: potChain.port,
      now: () => clock,
    });
  const notes = () => new SqliteLegalBodyPotRepository(s.db);
  /** A body of G for agent 42, its wallet A, with V3 noted for it. */
  function withPot(): LegalBodyRecord {
    const row = statedPotBody(s, chain);
    notePot(notes(), row, { at: DECLARED_AT });
    return row;
  }
  /** What a block naming V3 carries beside its reading, for a statement of `body`. */
  const v3Facts = (body: { statement: { message: { observedAtBlock: string } } }) => ({
    readAtBlock: body.statement.message.observedAtBlock,
    readAt: CLOCK_S,
    declaredBy: "guardian",
    declaredAt: DECLARED_AT,
    birth: servedBirth(),
  });

  test("by the agent's wallet: the pot after treasury, read from the chain at the statement's block", async () => {
    withPot();
    potChain.port.readPot.mockResolvedValue(HEALTHY);
    const res = await get(makeApp({ pot: pot() }), A);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(MINIMAL_KEYS);
    expect(body).toMatchObject({ address: A, legalBody: true, standing: "active", agentId: "42" });
    expect(body.pot).toMatchObject({
      state: "ceiling_read",
      address: V3_ADDRESS,
      ceilingUnits: "50000000",
      ...v3Facts(body),
    });
    expect(potChain.port.readPot.mock.calls).toEqual([
      [
        {
          pot: V3_ADDRESS,
          agentWallet: A,
          blockNumber: BigInt(body.statement.message.observedAtBlock),
        },
      ],
    ]);
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "statement", standing: "active" }]);
  });

  test("by the pot's own address: the body's signed statement, the address asked, and pot.address that same address; memoised", async () => {
    const row = withPot();
    potChain.port.readPot.mockResolvedValue(HEALTHY);
    const budget = countingBudget();
    const app = makeApp({ pot: pot(), readBudget: budget });
    const res = await get(app, V3_ADDRESS.toLowerCase());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(MINIMAL_KEYS);
    expect(body).toMatchObject({
      address: V3_ADDRESS,
      legalBody: true,
      standing: "active",
      agentId: "42",
      publicId: row.publicId,
      links: { transparency: TRANSPARENCY, metadata: null, statement: `${STATEMENT_BASE}42` },
      formation: null,
    });
    expect(body.pot).toEqual({
      state: "ceiling_read",
      address: V3_ADDRESS,
      token: "0x3600000000000000000000000000000000000000",
      ceilingUnits: "50000000",
      periodMinutes: 43200,
      spentUnits: "10000000",
      periodEndsAt: (29919864 + 43200) * 60,
      balanceUnits: "190000000",
      ...v3Facts(body),
    });
    expect(body.pot.address).toBe(body.address);
    // The statement is the agent's, unchanged: it names the agent's wallet, never the pot.
    expect(body.statement.message.agentWallet).toBe(A);
    await expect(
      verifyPublicStatement(body.statement, {
        attestor: TEST_ATTESTOR.address,
        expectedChainId: CHAIN_ID,
        nowSeconds: CLOCK_S,
      }),
    ).resolves.toBe(true);
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "pot", standing: "active" }]);
    // Memoised: within the window no read and no token.
    clock += 10_000;
    expect(await (await get(app, V3_ADDRESS)).json()).toEqual(body);
    expect(potChain.port.readPot).toHaveBeenCalledTimes(1);
    expect(budget.calls).toBe(1);
  });

  test("a treasury of record is served by the agent's wallet, never on an answer found by the pot's address (Ruling R30)", async () => {
    const row = withPot();
    const treasuries = new SqliteLegalBodyTreasuryRepository(s.db);
    // The guardian declared the agent's wallet A as the treasury of record.
    treasuries.append({
      legalBodyId: row.legalBodyId,
      address: A,
      provider: "own_key",
      providerName: null,
      limitsReadableAt: null,
      registryTxHash: null,
      at: DECLARED_AT,
    });
    potChain.port.readPot.mockResolvedValue(HEALTHY);
    const app = makeApp({ pot: pot(), treasury: treasuries });
    const byWallet = await (await get(app, A)).json();
    expect(byWallet).toMatchObject({ address: A, legalBody: true, standing: "active" });
    expect(byWallet.treasury).toMatchObject({ address: A, provider: "own_key" });
    const byPot = await (await get(app, V3_ADDRESS)).json();
    expect(byPot).toMatchObject({ address: V3_ADDRESS, legalBody: true, standing: "active" });
    expect(byPot.pot).toMatchObject({ state: "ceiling_read", address: V3_ADDRESS });
    // The treasury block is always about the address asked: the pot's is not the agent's wallet.
    expect(byPot.treasury).toBeNull();
    expect(Object.keys(byPot)).toEqual(MINIMAL_KEYS);
  });

  test("by a former pot's address: the body's statement with the former pot, its declared and ended times", async () => {
    const row = withPot();
    notePot(notes(), row, { at: DECLARED_AT + 600, act: "removed" });
    potChain.codes.set(V3_ADDRESS.toLowerCase(), SAFE_PROXY_RUNTIME_CODE_HASH);
    const res = await get(makeApp({ pot: pot() }), V3_ADDRESS);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const body = await res.json();
    expect(body).toMatchObject({ address: V3_ADDRESS, legalBody: true, agentId: "42" });
    expect(body.pot).toEqual({
      state: "former",
      address: V3_ADDRESS,
      declaredBy: "guardian",
      declaredAt: DECLARED_AT,
      endedAt: DECLARED_AT + 600,
      birth: servedBirth(),
    });
    expect(body.pot.address).toBe(body.address);
    expect(potChain.port.codeHash.mock.calls).toEqual([
      [V3_ADDRESS, BigInt(body.statement.message.observedAtBlock)],
    ]);
    expect(potChain.port.readPot).not.toHaveBeenCalled();
  });

  test("an address nobody noted costs no chain read; without the pot's deps a pot's address is not found", async () => {
    withPot();
    potChain.port.readPot.mockResolvedValue(HEALTHY);
    const res = await get(makeApp({ pot: pot() }), STRANGER);
    expect(await res.json()).toEqual({
      address: STRANGER,
      legalBody: false,
      standing: null,
      checkedAt: CHECKED_AT,
    });
    expect(chain.snapshots).toEqual([]);
    expect(potChain.port.readPot).not.toHaveBeenCalled();
    expect(potChain.port.codeHash).not.toHaveBeenCalled();
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "none", standing: null }]);
    // The statement wired, the pot not: the pot's address is no one's.
    expect((await (await get(makeApp(), V3_ADDRESS)).json()).legalBody).toBe(false);
    expect(potChain.port.readPot).not.toHaveBeenCalled();
  });

  test("an unavailable pot, by the pot's address: no-store, never memoised, no error text", async () => {
    withPot();
    potChain.port.readPot.mockRejectedValue(
      Object.assign(new Error("HTTP request failed. URL: https://rpc.example/v2/key"), {
        name: "HttpRequestError",
      }),
    );
    const app = makeApp({ pot: pot() });
    const res = await get(app, V3_ADDRESS);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body).toMatchObject({ address: V3_ADDRESS, legalBody: true, agentId: "42" });
    expect(body.pot).toEqual({ state: "unavailable" });
    expect(text).not.toContain("rpc.example");
    potChain.port.readPot.mockResolvedValue(HEALTHY);
    const next = await get(app, V3_ADDRESS);
    expect(next.headers.get("cache-control")).toBe(FRESH);
    expect((await next.json()).pot).toMatchObject({ state: "ceiling_read", address: V3_ADDRESS });
    expect(potChain.port.readPot).toHaveBeenCalledTimes(2);
  });
});

describe("by a legal body's own address", () => {
  /** When the pot and the treasury of record were declared: an hour before the clock. */
  const DECLARED_AT = CLOCK_S - 3_600;
  let potChain: ReturnType<typeof fakePotChain>;
  beforeEach(() => {
    potChain = fakePotChain();
    potChain.port.readPot.mockResolvedValue(HEALTHY);
  });
  const pot = (): LegalBodyPotDeps =>
    potDeps(s, {
      registry: { getAgentWallet: fakeRegistry().getAgentWallet },
      chain: potChain.port,
      now: () => clock,
    });
  /** A body of G for agent 42, its wallet A, with V3 noted for it as its pot. */
  function withPot(): LegalBodyRecord {
    const row = statedPotBody(s, chain);
    notePot(new SqliteLegalBodyPotRepository(s.db), row, { at: DECLARED_AT });
    return row;
  }
  /** A ready company of the tenant whose check passed: its statement shows its name. */
  function checkedCompany(): string {
    const companyId = readyCompany(s);
    s.checks.append(passedCheck(companyId));
    return companyId;
  }
  /** A Charter body of a checked company, for agent 42, linked on chain: its wallet is OWNER. */
  function linkedCharterBody() {
    const made = charterBody(s, checkedCompany());
    chain.link(made.row);
    return made;
  }
  /** The Guardian's change of `from` into `to` (a revocation for null), signed with the Guardian's
   *  key (anvil's account 2, the tenant here) and written at `changedAt`, as the doors write one. */
  const changeOf = (row: LegalBodyRecord, from: Grant, to: Grant | null, changedAt: number) =>
    signedChange(s.grantChanges, row, from, to, {
      signer: ANVIL_ACCOUNT_2,
      issuedAt: changedAt - 10,
      changedAt,
    });

  test("the agent's signed statement about that legal body, the address asked, treasury null, the pot of the answer by the agent's wallet; memoised", async () => {
    const row = withPot();
    const body = row.bodyAddress as Address;
    const treasuries = new SqliteLegalBodyTreasuryRepository(s.db);
    // The Guardian declared the agent's wallet A as the treasury of record.
    treasuries.append({
      legalBodyId: row.legalBodyId,
      address: A,
      provider: "own_key",
      providerName: null,
      limitsReadableAt: null,
      registryTxHash: null,
      at: DECLARED_AT,
    });
    const budget = countingBudget();
    const app = makeApp({ pot: pot(), treasury: treasuries, readBudget: budget });

    // The same legal body by its agent's wallet, at the same clock.
    const byWallet = await (await get(app, A)).json();
    expect(byWallet.treasury).toMatchObject({ address: A, provider: "own_key" });
    expect(byWallet.pot).toMatchObject({ state: "ceiling_read", address: V3_ADDRESS });
    printed = [];

    const res = await get(app, body.toLowerCase());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const answer = await res.json();
    expect(Object.keys(answer)).toEqual(MINIMAL_KEYS);
    expect(answer).toEqual({
      address: body,
      legalBody: true,
      standing: "active",
      agentId: "42",
      publicId: row.publicId,
      name: "Example Holdings LLC",
      network: "testnet",
      links: { transparency: TRANSPARENCY, metadata: null, statement: `${STATEMENT_BASE}42` },
      formation: null,
      checkedAt: CHECKED_AT,
      // The agent's statement, as the agent's wallet answers it.
      statement: byWallet.statement,
      // The treasury block is always about the address asked: a legal body's own address is not
      // the agent's wallet.
      treasury: null,
      pot: byWallet.pot,
    });
    expect(answer.statement.message).toMatchObject({
      legalBody: body,
      agentId: "42",
      agentWallet: A,
      standing: "active",
    });
    await expect(
      verifyPublicStatement(answer.statement, {
        attestor: TEST_ATTESTOR.address,
        expectedChainId: CHAIN_ID,
        nowSeconds: CLOCK_S,
      }),
    ).resolves.toBe(true);
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "body", standing: "active" }]);

    // Memoised: within the window no read and no token.
    const reads = chain.snapshots.length;
    clock += 14_000;
    const hit = await get(app, body);
    expect(hit.headers.get("cache-control")).toBe(FRESH);
    expect(await hit.json()).toEqual(answer);
    expect(chain.snapshots).toHaveLength(reads);
    expect(potChain.port.readPot).toHaveBeenCalledTimes(2);
    expect(budget.calls).toBe(2);
  });

  test("asked last: an answer by the agent's wallet, by a pot's address, or an unknown by the agent's wallet never asks it", async () => {
    withPot();
    const found = vi.spyOn(s.repo, "findByBodyAddress");
    const app = makeApp({ pot: pot() });
    expect(await (await get(app, A)).json()).toMatchObject({ legalBody: true, standing: "active" });
    expect(await (await get(app, V3_ADDRESS)).json()).toMatchObject({
      legalBody: true,
      standing: "active",
    });
    // The wallets' snapshot fails: the agent's wallet answers unknown, and that is the answer.
    chain.beforeSnapshot = () => {
      throw new TypeError("fetch failed");
    };
    expect(await (await get(makeApp({ pot: pot() }), A)).json()).toMatchObject({
      legalBody: true,
      standing: "unknown",
      statement: null,
    });
    expect(found).not.toHaveBeenCalled();
    expect(opsLines("legal_body_lookup")).toEqual([
      { matchedBy: "statement", standing: "active" },
      { matchedBy: "pot", standing: "active" },
      { matchedBy: "statement", standing: "unknown" },
    ]);
  });

  test("with the Charter record, a published block: no-store, the block names the lookup by agent; a narrowing within the memo's 15 seconds is read again and shows version 2", async () => {
    const { row, grant } = linkedCharterBody();
    const body = row.bodyAddress as Address;
    const app = makeApp({ charter: recordDeps(s) });
    const first = await get(app, body);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe(NO_STORE);
    const answer = await first.json();
    expect(Object.keys(answer)).toEqual([...MINIMAL_KEYS, "charter"]);
    expect(answer).toMatchObject({
      address: body,
      legalBody: true,
      standing: "active",
      agentId: "42",
      treasury: null,
    });
    expect(answer.statement.message.legalBody).toBe(body);
    expect(answer.charter.status).toBe("published");
    expect(answer.charter.text.url).toBe(`${STATEMENT_BASE}42/charter`);
    expect(answer.charter.actForm).toMatchObject({
      status: "published",
      url: ACT_FORM,
      record: `${STATEMENT_BASE}42`,
    });
    expect(answer.charter.grants[0]).toMatchObject({ version: 1, history: [] });
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "body", standing: "active" }]);
    // One chain read per answer: the agent's statement. An address no agent's wallet is costs none.
    expect(chain.snapshots).toHaveLength(1);

    // The Guardian narrows the grant a second later.
    clock += 1_000;
    const narrowed = buildGrant(
      { ...grant.value.choices, counterparties: "active_legal_body" },
      { number: 1, version: 2 },
    );
    await changeOf(row, grant, narrowed, CLOCK_S + 1);
    // Two seconds after the first answer: inside the memo's window, and the answer is made again.
    clock += 1_000;
    const next = await get(app, body);
    expect(next.status).toBe(200);
    expect(next.headers.get("cache-control")).toBe(NO_STORE);
    const again = await next.json();
    expect(again.charter.grants[0]).toMatchObject({
      version: 2,
      publishedAt: CLOCK_S + 1,
      history: [{ version: 1, until: CLOCK_S + 1 }],
      change: { kind: "narrowed", at: CLOCK_S + 1 },
      versionNote: CHARTER_RECORD_NOTES.narrowed,
    });
    expect(chain.snapshots).toHaveLength(2);

    // That answer was made in a later second than the change: it is replayed, no-store.
    clock += 1_000;
    const replay = await get(app, body);
    expect(replay.headers.get("cache-control")).toBe(NO_STORE);
    expect(await replay.json()).toEqual(again);
    expect(chain.snapshots).toHaveLength(2);
  });

  test("with the Charter record, a revocation written in the second the answer was memoised: the next read, half a second later, is made again and reads revoked", async () => {
    const { row, grant } = linkedCharterBody();
    const body = row.bodyAddress as Address;
    const app = makeApp({ charter: recordDeps(s) });
    expect((await (await get(app, body)).json()).charter.grants[0].state).toBe("in_force");

    await changeOf(row, grant, null, CLOCK_S);
    clock += 500;
    const next = await get(app, body);
    expect(next.headers.get("cache-control")).toBe(NO_STORE);
    expect((await next.json()).charter.grants[0]).toMatchObject({
      state: "revoked",
      stateNote: CHARTER_RECORD_NOTES.revoked,
      revokedAt: CLOCK_S,
    });
    expect(chain.snapshots).toHaveLength(2);
  });

  test("with the Charter record, a body under the October agreement (no_charter): public for 15 seconds, and a second read within them is the memo's, with no chain read", async () => {
    const { row } = octoberBody(s, checkedCompany());
    chain.link(row);
    const body = row.bodyAddress as Address;
    const budget = countingBudget();
    const app = makeApp({ charter: recordDeps(s), readBudget: budget });
    const res = await get(app, body);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const answer = await res.json();
    expect(answer).toMatchObject({ address: body, legalBody: true, standing: "active" });
    expect(answer.charter.status).toBe("no_charter");

    const reads = chain.snapshots.length;
    clock += 14_999;
    const hit = await get(app, body);
    expect(hit.headers.get("cache-control")).toBe(FRESH);
    expect(await hit.json()).toEqual(answer);
    expect(chain.snapshots).toHaveLength(reads);
    expect(budget.calls).toBe(1);
  });

  test("a chain that cannot be read: legalBody true, no statement, no agent named, no-store, never memoised", async () => {
    const row = linkedBody();
    const body = row.bodyAddress as Address;
    const app = makeApp();
    chain.beforeSnapshot = () => {
      throw Object.assign(new Error("HTTP request failed. URL: https://rpc.example/v2/key"), {
        name: "HttpRequestError",
      });
    };
    const res = await get(app, body);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      address: body,
      legalBody: true,
      standing: "unknown",
      agentId: null,
      publicId: null,
      name: "",
      network: "testnet",
      links: { transparency: TRANSPARENCY, metadata: null },
      formation: null,
      checkedAt: CHECKED_AT,
      statement: null,
      treasury: null,
      pot: null,
    });
    expect(text).not.toContain("rpc.example");
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "body", standing: "unknown" }]);

    // The node recovers; same instant, and no memo entry stands in the way.
    chain.beforeSnapshot = () => {};
    const next = await get(app, body);
    expect(next.headers.get("cache-control")).toBe(FRESH);
    expect(await next.json()).toMatchObject({ legalBody: true, standing: "active", agentId: "42" });
  });

  test("a legal body the agent has replaced: its address answers legalBody false; the newer body's address answers its statement", async () => {
    const companyId = checkedCompany();
    const older = bodyIn("linked", s, companyId);
    const newer = bodyIn("linked", s, companyId);
    chain.addBody(older);
    chain.link(newer);
    const app = makeApp();

    const res = await get(app, older.bodyAddress as Address);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    expect(await res.json()).toEqual({
      address: older.bodyAddress,
      legalBody: false,
      standing: null,
      checkedAt: CHECKED_AT,
    });
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "none", standing: null }]);

    const current = await (await get(app, newer.bodyAddress as Address)).json();
    expect(current).toMatchObject({
      address: newer.bodyAddress,
      legalBody: true,
      standing: "active",
      agentId: "42",
    });
    expect(current.statement.message.legalBody).toBe(newer.bodyAddress);
  });
});

test("without the statement deps the address route behaves as today: legalBody false, nothing of the statement read", async () => {
  linkedBody();
  const ownerFinder = vi.spyOn(s.repo, "listAgentIdsByIdentityOwner");
  const res = await get(makeApp({ statements: false }), OWNER);
  expect(res.headers.get("cache-control")).toBe(FRESH);
  expect(await res.json()).toEqual({
    address: OWNER,
    legalBody: false,
    standing: null,
    checkedAt: CHECKED_AT,
  });
  expect(ownerFinder).not.toHaveBeenCalled();
  expect(chain.snapshots).toEqual([]);
  expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "none", standing: null }]);
});
