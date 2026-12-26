/**
 * The link, the treasury of record and the pot, checked before anything is served or written:
 *
 * - the link message checks the identity's owner and the agent's wallet before a message to sign
 *   is served;
 * - the link checks the same two again, once the link is accepted and before the reserve: a held
 *   account keeps its draft;
 * - the treasury of record checks the declared address before it is stored;
 * - the pot checks its address and its first key before any note is written, a put-back of an
 *   address the body declared before included: within a day of their last verdicts nothing is
 *   asked again, and a held account is refused all the same;
 * - the treasury and the pot routes hand their door its check;
 * - a sandbox that does not enforce the checks reads nothing.
 *
 * Each door on production, over a real in-memory database, a fake chain, a fake registry and fake
 * wallet screeners that count their calls and answer clear unless a test names what they hit. G
 * and A are the real run's public addresses, never a key; every other key is one of anvil's
 * published test accounts, every other address a placeholder, every name and number an invention.
 */
import { Hono } from "hono";
import type { Address } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { apiOnError } from "../../src/api/errors";
import { mountLegalBodyOrderRoutes } from "../../src/api/routes/legalBodyOrders";
import type { AuthVars } from "../../src/auth/middleware";
import { linkMessage, submitLinkAndCreate } from "../../src/legalBody/linkDoor";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { type LegalBodyPotDeps, declarePot, removePot } from "../../src/legalBody/pot";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { type TreasuryInput, declareTreasury } from "../../src/legalBody/treasury";
import { migrate, openDatabase } from "../../src/persistence/db";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqliteLegalBodyTreasuryRepository } from "../../src/persistence/legalBodyTreasuryRepository";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import { ensureScreened, screenAtDoor } from "../../src/screening/screen";
import type { NameScreener, WalletScreener } from "../../src/screening/screeners";
import type { Subject } from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { acct, legacyCaller } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, recordHuman } from "../helpers/customerCompanyFixtures";
import {
  AGENT_WALLET,
  type FakeLinkChainMembers,
  IDENTITY_OWNER,
  type LegalBodyStores,
  adoptFor,
  asChainPort,
  customerCompany,
  fakeLinkChainMembers,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  linkFor,
  openLegalBodyStores,
  signedLink,
} from "../helpers/legalBodyFixtures";
import {
  A,
  G,
  fakePotChain,
  fakeRegistry,
  inputFor,
  potBody,
  potDeps,
} from "../helpers/potFixtures";

const DAY = 24 * 60 * 60 * 1000;

/** The Guardian of the link tests: anvil's published account #2, a test key. */
const T = ANVIL_ACCOUNT_2.address;
/** The pair the doors serve: the October one, its agreement approved, so production serves it. */
const APPROVED = legalTextsWithStatus({ agreement: "approved" });

const CLEAR: MatchOutcome = { verdict: "clear", matches: [], partial: false };
const HIT: MatchOutcome = { verdict: "hit", matches: [], partial: true };
const ERROR: MatchOutcome = { verdict: "error", matches: [], partial: false };

/** A wallet screener that counts its calls, hits the address `hitOn` (any case), and answers an
 *  error for every address while `down`. */
function fakeWallets() {
  const fake = {
    provider: "opensanctions" as const,
    scope: "default@logic-v2@0.8",
    calls: 0,
    hitOn: undefined as string | undefined,
    down: false,
    asked: [] as string[],
    async screenWallet(address: string): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.asked.push(address);
      if (fake.down) return ERROR;
      return fake.hitOn?.toLowerCase() === address.toLowerCase() ? HIT : CLEAR;
    },
  };
  return fake satisfies WalletScreener;
}

/** No door here asks about a name: a name screener that is asked fails the test. */
const NO_NAMES: NameScreener = {
  provider: "opensanctions",
  scope: "default@logic-v2@0.8",
  screenName: async () => {
    throw new Error("a name was asked");
  },
};

let s: LegalBodyStores;
let clock: { now: number };
let wallets: ReturnType<typeof fakeWallets>;
let screening: ScreeningDeps & { repo: SqliteScreeningRepository };
let chain: FakeLinkChainMembers;
let registry: ReturnType<typeof fakeRegistry>;
let potChain: ReturnType<typeof fakePotChain>;
let treasuries: SqliteLegalBodyTreasuryRepository;
let filings = 0;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  clock = { now: Math.floor(Date.now() / 1000) * 1000 };
  wallets = fakeWallets();
  screening = {
    repo: new SqliteScreeningRepository(db),
    names: NO_NAMES,
    wallets,
    environment: "production",
    enforce: true,
    recheckMs: { name: 30 * DAY, wallet: DAY },
    maxAgeMs: { name: 36 * DAY, wallet: 7 * DAY },
    now: () => clock.now,
  };
  chain = fakeLinkChainMembers();
  registry = fakeRegistry();
  potChain = fakePotChain();
  treasuries = new SqliteLegalBodyTreasuryRepository(db);
  recordHuman(s.store, T, "7001", Date.now());
  // The doors write ops lines: kept off stdout here.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

const wallet = (address: Address): Subject => ({ kind: "wallet", address });

/** An open hold on `tenant`'s account: `address` a possible match, at an operator's check. */
async function holdOn(tenant: Address, address: Address): Promise<void> {
  wallets.hitOn = address;
  await ensureScreened(screening, tenant, [wallet(address)], "operator");
  wallets.hitOn = undefined;
  if (screening.repo.tenantHold(tenant) !== "under_review") throw new Error("no hold was made");
}

/** The rows the checks wrote for `tenant`, oldest first, as kind, key, moment and result. */
const screened = (tenant: Address) =>
  screening.repo
    .list({ tenantId: tenant, limit: 20 })
    .reverse()
    .map((r) => [r.kind, r.key, r.moment, r.result]);

const count = (table: string): number =>
  (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

// ── the link message and the link ────────────────────────────────────────────────────────────

/** The link doors of a production deployment serving an approved agreement, the checks wired. */
function linkDeps(over: Partial<LegalBodyOrderDeps> = {}): LegalBodyOrderDeps {
  return legalBodyOrderDeps(s, {
    chain: asChainPort(chain),
    texts: APPROVED,
    environment: "production",
    screening,
    ...over,
  });
}

/** A draft of T, placed on a sandbox order door (the order's own checks are tested elsewhere),
 *  its agreement adopted, as every link requires. */
function adoptedDraft(): LegalBodyRecord {
  const companyId = customerCompany(s, T, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
  });
  const orders = legalBodyOrderDeps(s, { chain: asChainPort(chain), texts: APPROVED });
  const id = createOrder(orders, legacyCaller(T), { companyId }).id;
  const row = s.repo.findById(id);
  if (row === undefined) throw new Error(`order ${id} is not stored`);
  adoptFor(s, row);
  return row;
}

const stateOf = (row: LegalBodyRecord) => s.repo.findById(row.legalBodyId)?.bindingState;

describe("the link message", () => {
  test("the link message checks the identity's owner and the agent's wallet", async () => {
    const row = adoptedDraft();
    const served = await linkMessage(linkDeps(), acct(T), row.legalBodyId, { agentId: "42" });
    expect(served.identityOwner).toBe(IDENTITY_OWNER.address);
    expect(served.typedData.message.agentId).toBe("42");
    expect(wallets.asked).toEqual([IDENTITY_OWNER.address, AGENT_WALLET]);
    expect(screened(T)).toEqual([
      ["wallet", IDENTITY_OWNER.address.toLowerCase(), "door", "clear"],
      ["wallet", AGENT_WALLET.toLowerCase(), "door", "clear"],
    ]);
  });

  test("an agent wallet that is a possible match: nothing to sign is served", async () => {
    const row = adoptedDraft();
    wallets.hitOn = AGENT_WALLET;
    await expect(
      linkMessage(linkDeps(), acct(T), row.legalBodyId, { agentId: "42" }),
    ).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: LEGAL_BODY_SENTENCES.request_under_review,
    });
  });

  test("an identity the registry gives no wallet of the agent's own is refused before anything is asked", async () => {
    const row = adoptedDraft();
    chain.agentWallet.mockResolvedValue(T);
    await expect(
      linkMessage(linkDeps(), acct(T), row.legalBodyId, { agentId: "42" }),
    ).rejects.toMatchObject({ code: "agent_wallet_required" });
    expect(wallets.calls).toBe(0);
  });
});

describe("the link", () => {
  test("the link checks both wallets before the reserve", async () => {
    const row = adoptedDraft();
    const result = await submitLinkAndCreate(
      linkDeps(),
      acct(T),
      row.legalBodyId,
      await signedLink(linkFor(row)),
    );
    expect(result.status).toBe("reserved");
    expect(wallets.asked).toEqual([IDENTITY_OWNER.address, AGENT_WALLET]);
    expect(screened(T)).toHaveLength(2);
  });

  test("the link checks both again before the reserve, and a held account keeps its draft", async () => {
    const row = adoptedDraft();
    await linkMessage(linkDeps(), acct(T), row.legalBodyId, { agentId: "42" });
    expect(wallets.calls).toBe(2);
    // The hit arrives between the message and the submit.
    await holdOn(T, IDENTITY_OWNER.address);
    await expect(
      submitLinkAndCreate(linkDeps(), acct(T), row.legalBodyId, await signedLink(linkFor(row))),
    ).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: LEGAL_BODY_SENTENCES.request_under_review,
    });
    expect(stateOf(row)).toBe("draft");
    // The link itself was accepted first: the check comes after it, before anything is reserved.
    expect(chain.estimateCreate).toHaveBeenCalledOnce();
    expect(chain.submitCreate).not.toHaveBeenCalled();
  });

  test("a link more than a day after its message asks both wallets again", async () => {
    const row = adoptedDraft();
    await linkMessage(linkDeps(), acct(T), row.legalBodyId, { agentId: "42" });
    clock.now += 2 * DAY;
    const result = await submitLinkAndCreate(
      linkDeps(),
      acct(T),
      row.legalBodyId,
      await signedLink(linkFor(row)),
    );
    expect(result.status).toBe("reserved");
    expect(wallets.asked).toEqual([
      IDENTITY_OWNER.address,
      AGENT_WALLET,
      IDENTITY_OWNER.address,
      AGENT_WALLET,
    ]);
  });

  test("the provider is down at the link and the wallets are new: pending, the draft kept", async () => {
    const row = adoptedDraft();
    wallets.down = true;
    await expect(
      submitLinkAndCreate(linkDeps(), acct(T), row.legalBodyId, await signedLink(linkFor(row))),
    ).rejects.toMatchObject({
      code: "request_check_pending",
      status: 503,
      message: LEGAL_BODY_SENTENCES.request_check_pending,
    });
    expect(stateOf(row)).toBe("draft");
    expect(count("screenings")).toBe(0);
    expect(chain.submitCreate).not.toHaveBeenCalled();
  });

  test("a production link with no checks wired fails closed: pending, the draft kept, nothing written", async () => {
    const row = adoptedDraft();
    const unwired = linkDeps({ screening: undefined });
    const pending = {
      code: "request_check_pending",
      status: 503,
      message: LEGAL_BODY_SENTENCES.request_check_pending,
    };

    await expect(
      linkMessage(unwired, acct(T), row.legalBodyId, { agentId: "42" }),
    ).rejects.toMatchObject(pending);
    await expect(
      submitLinkAndCreate(unwired, acct(T), row.legalBodyId, await signedLink(linkFor(row))),
    ).rejects.toMatchObject(pending);

    expect(stateOf(row)).toBe("draft");
    expect(chain.submitCreate).not.toHaveBeenCalled();
    expect(wallets.calls).toBe(0);
    expect(count("screenings")).toBe(0);
    // Said on the CRITICAL channel, at each door.
    const notWired = vi
      .mocked(console.log)
      .mock.calls.map((args) => String(args[0]))
      .filter((line) => line.includes('"opslog":"screening_not_wired"'));
    expect(notWired).toHaveLength(2);
  });

  test("a sandbox link reads nothing", async () => {
    const row = adoptedDraft();
    const off: ScreeningDeps = { ...screening, environment: "sandbox", enforce: false };
    const sandbox = linkDeps({ environment: "sandbox", screening: off });
    await linkMessage(sandbox, acct(T), row.legalBodyId, { agentId: "42" });
    const result = await submitLinkAndCreate(
      sandbox,
      acct(T),
      row.legalBodyId,
      await signedLink(linkFor(row)),
    );
    expect(result.status).toBe("reserved");
    expect(wallets.calls).toBe(0);
    expect(count("screenings")).toBe(0);
  });
});

// ── the treasury of record and the pot ───────────────────────────────────────────────────────

/** A linked body of G whose agent's wallet the registry names as A. */
function linkedBody(): LegalBodyRecord {
  const row = potBody(s, { nowMs: clock.now });
  registry.wallets.set(row.agentId as string, A);
  return row;
}

function pots(): LegalBodyPotDeps {
  return potDeps(s, {
    registry: { getAgentWallet: registry.getAgentWallet },
    chain: potChain.port,
    now: () => clock.now,
  });
}

const treasuryDeps = () => ({
  repo: treasuries,
  registry: { getAgentWallet: registry.getAgentWallet },
  bodies: s.repo,
  now: () => clock.now,
});

/** The door's check, as the routes hand it: the account's own, on production. */
const screenOf = (tenant: Address) =>
  vi.fn((subjects: readonly Subject[]) => screenAtDoor(screening, "production", tenant, subjects));

const notesOf = (row: LegalBodyRecord) => pots().repo.list(row.legalBodyId);

describe("the treasury of record", () => {
  test("the declared address is checked, then stored", async () => {
    const row = linkedBody();
    const declared = await declareTreasury(
      treasuryDeps(),
      G,
      row.legalBodyId,
      { address: A, provider: "own_key" },
      screenOf(G),
    );
    expect(declared.address).toBe(A);
    expect(wallets.asked).toEqual([A]);
    expect(screened(G)).toEqual([["wallet", A.toLowerCase(), "door", "clear"]]);
  });

  test("the treasury of record is checked before it is stored", async () => {
    const row = linkedBody();
    wallets.hitOn = A;
    await expect(
      declareTreasury(
        treasuryDeps(),
        G,
        row.legalBodyId,
        { address: A, provider: "own_key" },
        screenOf(G),
      ),
    ).rejects.toMatchObject({ code: "request_under_review", status: 409 });
    expect(treasuries.latest(row.legalBodyId)).toBeUndefined();
    expect(count("treasury_declarations")).toBe(0);
  });
});

describe("the pot", () => {
  test("the pot's address and its first key are checked before the note", async () => {
    const row = linkedBody();
    const screen = screenOf(G);
    const view = await declarePot(pots(), G, row.legalBodyId, inputFor(50n), screen);
    expect(view.onRecord).toBe(true);
    expect(screen.mock.calls).toEqual([[[wallet(view.address), wallet(A)]]]);
    expect(screened(G)).toEqual([
      ["wallet", view.address.toLowerCase(), "door", "clear"],
      ["wallet", A.toLowerCase(), "door", "clear"],
    ]);
    expect(notesOf(row)).toHaveLength(1);
  });

  test("a first key that is a possible match: no note is written", async () => {
    const row = linkedBody();
    wallets.hitOn = A;
    await expect(
      declarePot(pots(), G, row.legalBodyId, inputFor(50n), screenOf(G)),
    ).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: LEGAL_BODY_SENTENCES.request_under_review,
    });
    expect(notesOf(row)).toEqual([]);
  });

  test("a put-back checks both wallets, and within a day of their last verdicts asks nothing new", async () => {
    const row = linkedBody();
    const input = inputFor(50n);
    await declarePot(pots(), G, row.legalBodyId, input, screenOf(G));
    removePot(pots(), G, row.legalBodyId);
    const asked = wallets.calls;

    const screen = screenOf(G);
    const view = await declarePot(pots(), G, row.legalBodyId, input, screen);
    expect(view.onRecord).toBe(true);
    expect(screen.mock.calls).toEqual([[[wallet(view.address), wallet(A)]]]);
    expect(wallets.calls).toBe(asked);
    expect(notesOf(row).map((n) => n.act)).toEqual(["declared", "removed", "declared"]);
  });

  test("a put-back more than a day after the last verdict asks both wallets again, and a hit there writes no note", async () => {
    const row = linkedBody();
    const input = inputFor(50n);
    const first = await declarePot(pots(), G, row.legalBodyId, input, screenOf(G));
    removePot(pots(), G, row.legalBodyId);
    clock.now += 35 * DAY;
    wallets.asked.length = 0;
    wallets.hitOn = A;

    await expect(declarePot(pots(), G, row.legalBodyId, input, screenOf(G))).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: LEGAL_BODY_SENTENCES.request_under_review,
    });
    expect(wallets.asked).toEqual([first.address, A]);
    expect(notesOf(row).map((n) => n.act)).toEqual(["declared", "removed"]);
  });

  test("a put-back by a held account is refused, and no note is written", async () => {
    const row = linkedBody();
    const input = inputFor(50n);
    await declarePot(pots(), G, row.legalBodyId, input, screenOf(G));
    removePot(pots(), G, row.legalBodyId);
    await holdOn(G, A);

    await expect(declarePot(pots(), G, row.legalBodyId, input, screenOf(G))).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
    });
    expect(notesOf(row).map((n) => n.act)).toEqual(["declared", "removed"]);
  });
});

// ── the routes ───────────────────────────────────────────────────────────────────────────────

describe("the routes", () => {
  /** The order doors of a production deployment, the treasury and the pot wired, on a test app
   *  whose every request is `tenant`'s session. */
  function app(tenant: Address) {
    const application = new Hono<{ Variables: AuthVars }>();
    application.onError(apiOnError);
    application.use("*", async (c, next) => {
      c.set("tenantId", acct(tenant));
      await next();
    });
    mountLegalBodyOrderRoutes(
      application,
      legalBodyOrderDeps(s, { environment: "production", screening, now: () => clock.now }),
      undefined,
      { repo: treasuries, registry: { getAgentWallet: registry.getAgentWallet } },
      pots(),
    );
    return application;
  }

  async function post(tenant: Address, path: string, body: object) {
    const res = await app(tenant).request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  const underReview = {
    status: 409,
    body: {
      error: { code: "request_under_review", message: LEGAL_BODY_SENTENCES.request_under_review },
    },
  };

  test("the pot route hands the door its check", async () => {
    const row = linkedBody();
    const clear = await post(G, `/legal-body-orders/${row.legalBodyId}/pot`, inputFor(50n));
    expect(clear.status).toBe(200);
    expect(wallets.calls).toBe(2);

    const held = linkedBody();
    await holdOn(G, A);
    expect(await post(G, `/legal-body-orders/${held.legalBodyId}/pot`, inputFor(60n))).toEqual(
      underReview,
    );
    expect(notesOf(held)).toEqual([]);
  });

  test("the treasury route hands the door its check", async () => {
    const row = linkedBody();
    const clear = await post(G, `/legal-body-orders/${row.legalBodyId}/treasury`, {
      address: A,
      provider: "own_key",
    });
    expect(clear.status).toBe(200);
    expect(wallets.calls).toBe(1);

    const held = linkedBody();
    await holdOn(G, A);
    expect(
      await post(G, `/legal-body-orders/${held.legalBodyId}/treasury`, {
        address: A,
        provider: "own_key",
      } satisfies TreasuryInput),
    ).toEqual(underReview);
    expect(treasuries.latest(held.legalBodyId)).toBeUndefined();
  });
});
