/**
 * The `charter` block of the two public lookups: `GET /legal-bodies/by-agent/:agentId` and the
 * Minimal answer of `GET /legal-bodies/:address`. Where the deployment wires the record, a body
 * answer carries it after `pot`, outside the signed statement and unsigned: the block beside a
 * statement, null on the unsigned `unknown`. A full-product answer, an answer with no legal body,
 * and every answer of a deployment that wires no record carry no such key. A failed database read
 * or write of the block is the route's own 503. Where the company's pot is wired too, the block is
 * read after the pot's reads, so a failed database read of the pot is the 503 with nothing written.
 *
 * The statement service over a real in-memory database and a fake chain, on a fixed clock; the
 * full-product resolver is a fake. Every key is one of anvil's published test accounts, every other
 * address a placeholder, and every name, company and filing number an invention. No version of a
 * text is named here: the Charter is the pair's.
 */
import { type Address, getAddress, recoverTypedDataAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApiApp } from "../../src/api/app";
import {
  CHARTER_RECORD_NOTES,
  type CharterRecordDeps,
  charterOfStatement,
} from "../../src/legalBody/charterRecord";
import { type Grant, type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import type { LegalBodyPotDeps } from "../../src/legalBody/pot";
import {
  LEGAL_BODY_STATEMENT_TYPES,
  PUBLIC_STATEMENT_PRIMARY_TYPE,
  type SignedStatementJson,
  publicStatementDomain,
  statementFromJson,
  statementMessage,
} from "../../src/legalBody/publicStatement";
import { statementForAgent } from "../../src/legalBody/statements";
import type { LegalBodyResolution } from "../../src/payments/legalBody";
import { SqliteLegalBodyPotRepository } from "../../src/persistence/legalBodyPotRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import type { EntityRecord } from "../../src/types";
import { charterBody, octoberBody, recordDeps } from "../helpers/charterRecordFixtures";
import { ANVIL_ACCOUNT_2, CHAIN_ID } from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A } from "../helpers/grantFixtures";
import {
  CLOCK_MS,
  CLOCK_S,
  FakeStatementChain,
  OWNER,
  type StatementStores,
  TENANT,
  TEST_ATTESTOR,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";
import {
  HEALTHY,
  fakePotChain,
  fakeRegistry,
  notePot,
  potAddressOf,
  potDeps,
} from "../helpers/potFixtures";

const TRANSPARENCY = "https://www.example.test/transparency";
const STATEMENT_BASE = "https://api.example.test/legal-bodies/by-agent/";
/** The form's address on this deployment. */
const ACT_FORM = "https://api.example.test/legal-bodies/act-form/1";
/** The link the block names for the text of agent 42's legal body. */
const TEXT_URL = `${STATEMENT_BASE}42/charter`;
/** The lookup by agent of agent 42: what an act of this agent states as its record. */
const RECORD_URL = `${STATEMENT_BASE}42`;
/** The three addresses each lookup gives the record for agent 42. */
const LINKS_42 = { textUrl: TEXT_URL, actFormUrl: ACT_FORM, recordUrl: RECORD_URL };
const CHECKED_AT = new Date(CLOCK_MS).toISOString();
const FRESH = "public, max-age=15";
const NO_STORE = "no-store";
const UNAVAILABLE = {
  error: "unavailable",
  message: "could not check right now; try again shortly",
};
/** A full-product entity's payment address: a placeholder. */
const POCKET = getAddress("0x0000000000000000000000000000000000000fee");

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

type OpsLine = Record<string, unknown>;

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

/** Every first publication the database holds. */
const publications = () =>
  s.db.prepare("SELECT legal_body_id, manifest_hash, published_at FROM charter_publications").all();

/** A full-product legal body, as the resolver finds one. */
const fullProduct = (): LegalBodyResolution =>
  ({
    kind: "body",
    matchedBy: "pocket",
    standing: "active",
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
  /** The Charter record: the stores' own unless given; false, none, as on a deployment that wires
   *  none. */
  record?: CharterRecordDeps | false;
  /** What the full-product resolver answers for every address: nothing, unless told. */
  resolve?: () => Promise<LegalBodyResolution>;
  /** The company's pot, beside the statement: none unless given. */
  pot?: LegalBodyPotDeps;
}

/** The two lookups, as the statement route tests build them, with the Charter record added. */
function makeApp(o: AppOptions = {}) {
  const readBudget = { take: () => true };
  return buildApiApp({
    webOrigin: "https://www.example.test",
    jwtSecret: "s",
    now: () => clock,
    legalBody: {
      resolver: { resolve: o.resolve ?? (async () => ({ kind: "none" })) },
      readBudget,
      links: { transparency: TRANSPARENCY, metadataBase: "https://api.example.test" },
      network: "testnet",
    },
    legalBodyStatements: statementDeps(s, chain, {
      readBudget,
      now: () => clock,
      links: { transparency: TRANSPARENCY, statementBase: STATEMENT_BASE, actForm: ACT_FORM },
    }),
    legalBodyCharter: o.record === false ? undefined : (o.record ?? recordDeps(s)),
    legalBodyPot: o.pot,
  } as never);
}
type App = ReturnType<typeof makeApp>;

const byAgent = async (app: App, agentId = "42"): Promise<Response> =>
  app.request(`/legal-bodies/by-agent/${agentId}`);
const byAddress = async (app: App, address: Address): Promise<Response> =>
  app.request(`/legal-bodies/${address}`);

/** A ready customer company of the tenant, with a verified human and a check that passed: the
 *  statement shows its name. */
function checkedCompany(): string {
  const companyId = readyCompany(s);
  s.checks.append(passedCheck(companyId));
  return companyId;
}

/** A Charter body of a checked company, for agent 42, linked on chain too: the agent's wallet is
 *  the row's identity owner, OWNER. */
function linkedCharterBody() {
  const made = charterBody(s, checkedCompany());
  chain.link(made.row);
  return made;
}

/** The signer the statement's signature recovers to, under the statement's own domain and type. */
const signerOf = (signed: SignedStatementJson): Promise<Address> =>
  recoverTypedDataAddress({
    domain: publicStatementDomain(CHAIN_ID),
    types: LEGAL_BODY_STATEMENT_TYPES,
    primaryType: PUBLIC_STATEMENT_PRIMARY_TYPE,
    message: statementMessage(statementFromJson(signed.message)),
    signature: signed.signature,
  });

describe("by agent", () => {
  test("a published Charter: the block after pot, the one the record gives at the same clock; the memo replays the answer, no-store both times, and one publication is written", async () => {
    const { row } = linkedCharterBody();
    const record = recordDeps(s);
    const app = makeApp({ record });
    const res = await byAgent(app);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const body = await res.json();
    expect(Object.keys(body).slice(-4)).toEqual(["statement", "treasury", "pot", "charter"]);
    expect(body.charter.status).toBe("published");
    expect(body.charter.text.url).toBe(TEXT_URL);

    // The block the record gives for the statement the service signs at the same instant.
    const direct = await statementForAgent(statementDeps(s, chain), "42");
    if (direct.kind !== "statement") throw new Error(`expected a statement, got ${direct.kind}`);
    expect(body.charter).toEqual((await charterOfStatement(recordDeps(s), direct, LINKS_42)).block);

    // Within the memo's window the answer is replayed as it was, the block with it: the record
    // is not read again.
    const publishOnce = vi.spyOn(record.publications, "publishOnce");
    const find = vi.spyOn(record.publications, "find");
    clock += 14_999;
    const again = await byAgent(app);
    expect(again.headers.get("cache-control")).toBe(NO_STORE);
    expect(await again.json()).toEqual(body);
    expect(publishOnce).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();

    expect(publications()).toEqual([
      {
        legal_body_id: row.legalBodyId,
        manifest_hash: row.oaManifestHash,
        published_at: CLOCK_S,
      },
    ]);
    expect(opsLines("legal_body_charter_published")).toEqual([{ legalBodyId: row.legalBodyId }]);
  });

  test("the chain cannot be read: unknown, charter null, no-store, nothing written", async () => {
    linkedCharterBody();
    chain.beforeSnapshot = () => {
      throw Object.assign(new Error("HTTP request failed. URL: https://rpc.example/v2/key"), {
        name: "HttpRequestError",
      });
    };
    const res = await byAgent(makeApp());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const body = await res.json();
    expect(body).toEqual({
      agentId: "42",
      legalBody: true,
      standing: "unknown",
      publicId: null,
      network: "testnet",
      links: { transparency: TRANSPARENCY },
      checkedAt: CHECKED_AT,
      statement: null,
      treasury: null,
      pot: null,
      charter: null,
    });
    expect(Object.keys(body).slice(-4)).toEqual(["statement", "treasury", "pot", "charter"]);
    expect(publications()).toEqual([]);
  });

  test("an agent with no legal body: the four keys of today", async () => {
    const res = await byAgent(makeApp(), "7");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ agentId: "7", legalBody: false, standing: null, checkedAt: CHECKED_AT });
    expect(Object.keys(body)).toEqual(["agentId", "legalBody", "standing", "checkedAt"]);
  });

  test("a body on the October agreement: no_charter, and nothing is written", async () => {
    const { row } = octoberBody(s, checkedCompany());
    chain.link(row);
    const res = await byAgent(makeApp());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(FRESH);
    const body = await res.json();
    expect(body.standing).toBe("active");
    expect(body.charter).toEqual({
      status: "no_charter",
      asOf: CLOCK_S,
      note: CHARTER_RECORD_NOTES.noCharter,
    });
    expect(publications()).toEqual([]);
  });
});

describe("by address", () => {
  test("the agent's wallet: the Minimal answer's block after pot, equal to the by-agent one at the same clock", async () => {
    linkedCharterBody();
    const app = makeApp();
    const agent = await (await byAgent(app)).json();
    const res = await byAddress(app, OWNER);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const body = await res.json();
    expect(body).toMatchObject({ address: OWNER, legalBody: true, agentId: "42" });
    expect(Object.keys(body).slice(-4)).toEqual(["statement", "treasury", "pot", "charter"]);
    expect(body.charter.status).toBe("published");
    expect(body.charter).toEqual(agent.charter);
    expect(publications()).toHaveLength(1);
  });

  test("the chain cannot be read: unknown, charter null, no-store", async () => {
    linkedCharterBody();
    chain.beforeSnapshot = () => {
      throw Object.assign(new Error("HTTP request failed. URL: https://rpc.example/v2/key"), {
        name: "HttpRequestError",
      });
    };
    const res = await byAddress(makeApp(), OWNER);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const body = await res.json();
    expect(body).toMatchObject({ standing: "unknown", statement: null, treasury: null });
    expect(Object.keys(body).slice(-4)).toEqual(["statement", "treasury", "pot", "charter"]);
    expect(body.charter).toBeNull();
  });

  test("a full-product answer carries no charter key", async () => {
    linkedCharterBody();
    const res = await byAddress(makeApp({ resolve: async () => fullProduct() }), POCKET);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ address: POCKET, legalBody: true, standing: "active" });
    expect(body).not.toHaveProperty("charter");
  });
});

describe("the form in the block: the lookup by agent's own address as its record, at an address that answers", () => {
  const lookups: [string, (app: App) => Promise<Response>][] = [
    ["by agent", (app) => byAgent(app)],
    ["by the agent's wallet", (app) => byAddress(app, OWNER)],
  ];
  for (const [name, lookup] of lookups)
    test(`${name}: actForm names the form, its address and the lookup by agent of agent 42, beside the row's Guardian Wallet; the form's address answers 200`, async () => {
      const { row } = linkedCharterBody();
      const app = makeApp();
      const res = await lookup(app);
      expect(res.status).toBe(200);
      const { charter } = await res.json();
      expect(Object.keys(charter).slice(-3)).toEqual(["agentKey", "guardianWallet", "actForm"]);
      expect(charter.actForm).toEqual({
        status: "published",
        form: "novi.agent-act/1",
        url: ACT_FORM,
        record: RECORD_URL,
        note: CHARTER_RECORD_NOTES.actFormPublished,
      });
      // The record is the lookup by agent's own address, the one its answer links its statement
      // at, on both lookups: an agent has one address its acts name.
      const agent = await (await byAgent(app)).json();
      expect(charter.actForm.record).toBe(agent.links.statement);
      expect(charter.guardianWallet).toBe(getAddress(row.guardian));
      expect(charter.guardianWallet).toBe(TENANT);

      // The form's address, asked of the same app.
      const form = await app.request(new URL(charter.actForm.url).pathname);
      expect(form.status).toBe(200);
      expect((await form.json()).form).toBe("novi.agent-act/1");
    });
});

test("the signed statement with the record wired is the one an app without it signs at the same clock, before and after the Guardian narrows the grant", async () => {
  const { row, grant } = linkedCharterBody();
  const lookups: [string, (app: App) => Promise<Response>][] = [
    ["by agent", (app) => byAgent(app)],
    ["by address", (app) => byAddress(app, OWNER)],
  ];
  const compare = async (version: number) => {
    for (const [name, lookup] of lookups) {
      const withRecord = await (await lookup(makeApp())).json();
      const without = await (await lookup(makeApp({ record: false }))).json();
      expect(withRecord.charter?.status, name).toBe("published");
      expect(withRecord.charter.grants[0].version, name).toBe(version);
      expect(without, name).not.toHaveProperty("charter");
      expect(withRecord.statement, name).toEqual(without.statement);
      expect(await signerOf(withRecord.statement), name).toBe(TEST_ATTESTOR.address);
      expect(await signerOf(without.statement), name).toBe(TEST_ATTESTOR.address);
    }
  };
  await compare(1);
  await changeOf(row, grant, at(Y, 2), CLOCK_S - 60);
  await compare(2);
});

/** Grant A narrowed: only counterparties with an active legal body. */
const Y: GrantChoices = { ...A, counterparties: "active_legal_body" };
const at = (choices: GrantChoices, version: number) => buildGrant(choices, { number: 1, version });

/** The Guardian's change of `from`, the latest version, into `to` (a revocation for null), signed
 *  with the Guardian's key (anvil's account 2, the tenant here) and written at `changedAt` (unix
 *  seconds), through the repository as the acting doors write one. */
const changeOf = (row: LegalBodyRecord, from: Grant, to: Grant | null, changedAt: number) =>
  signedChange(s.grantChanges, row, from, to, {
    signer: ANVIL_ACCOUNT_2,
    issuedAt: changedAt - 10,
    changedAt,
  });

test("a served change of a grant has the seven keys it always had: the signer its row names is not among them", async () => {
  const { row, grant } = linkedCharterBody();
  const again: GrantChoices = { ...Y, endsOn: "2027-06-30" };
  await changeOf(row, grant, at(Y, 2), CLOCK_S - 60);
  await changeOf(row, at(Y, 2), at(again, 3), CLOCK_S - 50);
  await changeOf(row, at(again, 3), null, CLOCK_S - 40);
  for (const lookup of [byAgent, (app: App) => byAddress(app, OWNER)]) {
    const served = (await (await lookup(makeApp())).json()).charter.grants[0];
    // The change that made the current version, the one that made an earlier one, the revocation.
    for (const change of [served.change, served.history[1].change, served.revocation])
      expect(Object.keys(change).sort()).toEqual(
        ["kind", "statement", "at", "issuedAt", "guardian", "signedDigest", "signature"].sort(),
      );
  }
  // The rows do name it.
  expect(s.grantChanges.list(row.legalBodyId).map((c) => c.signer)).toEqual(
    Array.from({ length: 3 }, () => ({ kind: "key", key: TENANT.toLowerCase() })),
  );
});

describe("at once: a change of the grant shows from the second it is written", () => {
  const lookups: [string, (app: App) => Promise<Response>][] = [
    ["by agent", (app) => byAgent(app)],
    ["by the agent's wallet", (app) => byAddress(app, OWNER)],
  ];
  for (const [name, lookup] of lookups) {
    test(`${name}: an answer memoised, then a narrowing, then the next read within the same 15 seconds shows version 2; an answer made after the change is replayed`, async () => {
      const { row, grant } = linkedCharterBody();
      const app = makeApp();
      const first = await lookup(app);
      expect(first.headers.get("cache-control")).toBe(NO_STORE);
      expect((await first.json()).charter.grants[0]).toMatchObject({ version: 1, history: [] });
      // The chain reads one answer makes: one by agent, two by address (the candidates, then the
      // statement).
      const reads = chain.snapshots.length;

      // The Guardian narrows the grant a second later.
      clock += 1_000;
      await changeOf(row, grant, at(Y, 2), CLOCK_S + 1);
      // Two seconds after the first answer: inside the memo's window, and the answer is made again.
      clock += 1_000;
      const next = await lookup(app);
      expect(next.status).toBe(200);
      expect(next.headers.get("cache-control")).toBe(NO_STORE);
      const body = await next.json();
      expect(body.charter.grants[0]).toMatchObject({
        version: 2,
        choices: Y,
        publishedAt: CLOCK_S + 1,
        history: [{ version: 1, until: CLOCK_S + 1 }],
        change: { kind: "narrowed", at: CLOCK_S + 1 },
        versionNote: CHARTER_RECORD_NOTES.narrowed,
      });
      expect(chain.snapshots).toHaveLength(2 * reads);

      // That answer was made in a later second than the change: it is replayed, no-store.
      clock += 1_000;
      const replay = await lookup(app);
      expect(replay.headers.get("cache-control")).toBe(NO_STORE);
      expect(await replay.json()).toEqual(body);
      expect(chain.snapshots).toHaveLength(2 * reads);
    });

    test(`${name}: a revocation written in the second the answer was memoised: the next read, half a second later, is made again and reads revoked`, async () => {
      const { row, grant } = linkedCharterBody();
      const app = makeApp();
      expect((await (await lookup(app)).json()).charter.grants[0].state).toBe("in_force");
      // The chain reads one answer makes.
      const reads = chain.snapshots.length;

      await changeOf(row, grant, null, CLOCK_S);
      clock += 500;
      const next = await (await lookup(app)).json();
      expect(next.charter.grants[0]).toMatchObject({
        state: "revoked",
        stateNote: CHARTER_RECORD_NOTES.revoked,
        revokedAt: CLOCK_S,
      });
      expect(chain.snapshots).toHaveLength(2 * reads);
    });

    test(`${name}: a revocation written while the first answer is made, after its lineage is read, in the second the answer began: that answer reads in_force, and the next read, inside the memo's 15 seconds, is made again and reads revoked`, async () => {
      const { row, grant } = linkedCharterBody();
      const record = recordDeps(s);
      // The revocation, signed before the lookup with the current second as its time; its write is
      // kept as a function.
      let writeRevocation: (() => void) | undefined;
      await signedChange(
        {
          narrow: () => {
            throw new Error("not a narrowing");
          },
          revoke: (bodyId, act) => {
            writeRevocation = () => {
              s.grantChanges.revoke(bodyId, act);
            };
            return undefined as never;
          },
        },
        row,
        grant,
        null,
        { signer: ANVIL_ACCOUNT_2, issuedAt: CLOCK_S - 10, changedAt: CLOCK_S },
      );
      // The record's first publication is written after the lineage is read and before the answer
      // is memoised. On the first lookup only, the revocation is written there, and the clock then
      // moves one second on.
      const publishOnce = record.publications.publishOnce.bind(record.publications);
      vi.spyOn(record.publications, "publishOnce").mockImplementation((legalBodyId, hash, asOf) => {
        const published = publishOnce(legalBodyId, hash, asOf);
        if (writeRevocation !== undefined) {
          writeRevocation();
          writeRevocation = undefined;
          clock += 1_000;
        }
        return published;
      });
      const app = makeApp({ record });

      const first = await (await lookup(app)).json();
      expect(first.charter.grants[0].state).toBe("in_force");
      expect(s.grantChanges.latestChangedAt(row.legalBodyId)).toBe(CLOCK_S);
      expect(clock).toBe(CLOCK_MS + 1_000);
      // The chain reads one answer makes.
      const reads = chain.snapshots.length;

      // The answer's second was read before it read anything, so it is the change's second: the
      // next read is made again, not replayed.
      const next = await (await lookup(app)).json();
      expect(next.charter.grants[0]).toMatchObject({
        state: "revoked",
        stateNote: CHARTER_RECORD_NOTES.revoked,
        revokedAt: CLOCK_S,
      });
      expect(chain.snapshots).toHaveLength(2 * reads);
    });

    test(`${name}: without a change the memo still replays, and a change of another body leaves it be`, async () => {
      linkedCharterBody();
      // Another Charter body, of agent 43, whose Guardian narrows its grant.
      const other = charterBody(s, checkedCompany(), { agentId: "43" });
      chain.link(other.row, { wallet: getAddress("0x00000000000000000000000000000000000a0043") });
      const app = makeApp();
      const body = await (await lookup(app)).json();
      const reads = chain.snapshots.length;

      clock += 5_000;
      await changeOf(other.row, other.grant, at(Y, 2), CLOCK_S + 5);
      clock += 9_999;
      const hit = await lookup(app);
      expect(hit.headers.get("cache-control")).toBe(NO_STORE);
      expect(await hit.json()).toEqual(body);
      expect(chain.snapshots).toHaveLength(reads);
    });
  }

  test("a database read of the last change that fails on a memo hit: the route's 503, no-store, one ops line naming the error", async () => {
    linkedCharterBody();
    const record = recordDeps(s);
    const app = makeApp({ record });
    for (const lookup of [(a: App) => byAgent(a), (a: App) => byAddress(a, OWNER)]) {
      expect((await lookup(app)).status).toBe(200);
      vi.spyOn(record.grantChanges, "latestChangedAt").mockImplementationOnce(() => {
        throw Object.assign(new Error("SQLITE_BUSY: database is locked"), { name: "SqliteError" });
      });
      const res = await lookup(app);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe(NO_STORE);
      expect(await res.json()).toEqual(UNAVAILABLE);
    }
    expect(opsLines("legal_body_statement_db_failed")).toEqual([
      { errorName: "SqliteError" },
      { errorName: "SqliteError" },
    ]);
    expect(printed.join("\n")).not.toContain("database is locked");
  });
});

describe("the cache headers: no-store beside a Charter the record speaks of, public for 15 seconds beside none", () => {
  const cases: { status: string; setUp: () => void; header: string }[] = [
    { status: "published", setUp: () => void linkedCharterBody(), header: NO_STORE },
    {
      status: "not_published",
      setUp: () => chain.link(charterBody(s, readyCompany(s)).row),
      header: NO_STORE,
    },
    {
      status: "unavailable",
      setUp: () => chain.link(charterBody(s, checkedCompany(), { storedGrant: null }).row),
      header: NO_STORE,
    },
    {
      status: "no_charter",
      setUp: () => chain.link(octoberBody(s, checkedCompany()).row),
      header: FRESH,
    },
  ];
  const lookups: [string, (app: App) => Promise<Response>][] = [
    ["by agent", (app) => byAgent(app)],
    ["by the agent's wallet", (app) => byAddress(app, OWNER)],
  ];
  for (const c of cases)
    for (const [name, lookup] of lookups)
      test(`${name}, ${c.status}: ${c.header} on the answer and on its replay`, async () => {
        c.setUp();
        const app = makeApp();
        const res = await lookup(app);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.charter.status).toBe(c.status);
        expect(res.headers.get("cache-control")).toBe(c.header);
        const reads = chain.snapshots.length;
        clock += 14_999;
        const hit = await lookup(app);
        expect(hit.headers.get("cache-control")).toBe(c.header);
        expect(await hit.json()).toEqual(body);
        expect(chain.snapshots).toHaveLength(reads);
      });
});

describe("a publications repository that throws", () => {
  const lookups: [string, (app: App) => Promise<Response>][] = [
    ["by agent", (app) => byAgent(app)],
    ["by address", (app) => byAddress(app, OWNER)],
  ];
  for (const [name, lookup] of lookups)
    test(`${name}: the route's flat 503, no-store, one ops line naming the error; a later request answers published`, async () => {
      linkedCharterBody();
      const record = recordDeps(s);
      vi.spyOn(record.publications, "publishOnce").mockImplementationOnce(() => {
        throw Object.assign(new Error("SQLITE_BUSY: database is locked at /var/lib/example.db"), {
          name: "SqliteError",
        });
      });
      const app = makeApp({ record });
      const res = await lookup(app);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe(NO_STORE);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual(UNAVAILABLE);
      expect(text).not.toContain("SQLITE");
      expect(opsLines("legal_body_statement_db_failed")).toEqual([{ errorName: "SqliteError" }]);
      expect(printed.join("\n")).not.toContain("database is locked");
      expect(publications()).toEqual([]);

      // Never memoised: the next request reads again, and the repository works.
      const next = await lookup(app);
      expect(next.status).toBe(200);
      expect(next.headers.get("cache-control")).toBe(NO_STORE);
      expect((await next.json()).charter.status).toBe("published");
      expect(publications()).toHaveLength(1);
    });
});

describe("the company's pot beside the Charter", () => {
  /** When the pot was declared: an hour before the clock. */
  const DECLARED_AT = CLOCK_S - 3_600;
  /** The pot's first ceiling, in units: 50 USDC. */
  const CEILING_UNITS = 50_000_000n;
  /** The pot of the Charter body's guardian, TENANT, for its agent's wallet, OWNER, salt 1. */
  const POT = potAddressOf({ guardian: TENANT, agentWallet: OWNER, ceilingUnits: CEILING_UNITS });
  /** The pot's own reading of the pot's fixtures, for this guardian and this agent's wallet. */
  const POT_READ = { ...HEALTHY, owners: [TENANT], delegates: { list: [OWNER], next: 0 } };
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
  /** The Charter body of agent 42, linked, with its pot noted on the record. */
  function charterBodyWithPot() {
    const made = linkedCharterBody();
    notePot(new SqliteLegalBodyPotRepository(s.db), made.row, {
      at: DECLARED_AT,
      address: POT,
      birth: { saltNonce: "1", agentWallet: OWNER, ceilingUnits: CEILING_UNITS.toString() },
    });
    return made;
  }

  const lookups: [string, (app: App) => Promise<Response>][] = [
    ["by agent", (app) => byAgent(app)],
    ["by the agent's wallet", (app) => byAddress(app, OWNER)],
  ];
  for (const [name, lookup] of lookups)
    test(`${name}: a database read of the pot that fails is the 503, and the record writes no first publication; the next request publishes`, async () => {
      charterBodyWithPot();
      potChain.port.readPot.mockResolvedValue(POT_READ);
      const deps = pot();
      vi.spyOn(deps.repo, "latest").mockImplementationOnce(() => {
        throw Object.assign(new Error("SQLITE_BUSY: database is locked"), { name: "SqliteError" });
      });
      const record = recordDeps(s);
      const publishOnce = vi.spyOn(record.publications, "publishOnce");
      const app = makeApp({ record, pot: deps });
      const res = await lookup(app);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe(NO_STORE);
      expect(await res.json()).toEqual(UNAVAILABLE);
      expect(opsLines("legal_body_statement_db_failed")).toEqual([{ errorName: "SqliteError" }]);
      // The pot is read before the Charter: the record was never asked, and nothing was written.
      expect(publishOnce).not.toHaveBeenCalled();
      expect(publications()).toEqual([]);
      expect(opsLines("legal_body_charter_published")).toEqual([]);

      // The same body, the pot read again: the record would show its Charter, and now does.
      const next = await lookup(app);
      expect(next.status).toBe(200);
      const body = await next.json();
      expect(body.pot).toMatchObject({ state: "ceiling_read", address: POT });
      expect(body.charter.status).toBe("published");
      expect(publications()).toHaveLength(1);
    });

  test("by the pot's address: the Minimal answer's charter is the block the lookup by agent serves at the same clock, and that read of the pot's address is the one that publishes", async () => {
    const { row } = charterBodyWithPot();
    potChain.port.readPot.mockResolvedValue(POT_READ);
    const app = makeApp({ pot: pot() });
    const res = await byAddress(app, POT);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const body = await res.json();
    expect(body).toMatchObject({
      address: POT,
      legalBody: true,
      standing: "active",
      agentId: "42",
    });
    expect(opsLines("legal_body_lookup")).toEqual([{ matchedBy: "pot", standing: "active" }]);
    expect(body.pot).toMatchObject({ state: "ceiling_read", address: POT });
    // Never a treasury on an answer found by a pot's address (Ruling R30); the Charter is about the
    // legal body the statement states, whatever address was asked.
    expect(body.treasury).toBeNull();
    expect(Object.keys(body).slice(-4)).toEqual(["statement", "treasury", "pot", "charter"]);
    expect(body.charter.status).toBe("published");
    expect(body.charter.text.url).toBe(TEXT_URL);
    expect(publications()).toEqual([
      {
        legal_body_id: row.legalBodyId,
        manifest_hash: row.oaManifestHash,
        published_at: CLOCK_S,
      },
    ]);

    const agent = await (await byAgent(app)).json();
    expect(agent.charter.status).toBe("published");
    expect(body.charter).toEqual(agent.charter);
    expect(publications()).toHaveLength(1);
  });
});

test("an app without the record: a body answer has no charter key", async () => {
  linkedCharterBody();
  expect(await (await byAgent(makeApp({ record: false }))).json()).not.toHaveProperty("charter");
});
