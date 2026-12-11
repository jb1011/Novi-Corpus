/**
 * GET /legal-bodies/by-agent/:agentId/charter: the adopted Charter of an agent's legal body, its two
 * stored files as this record shows them, while the `charter` block of the lookup by agent reads
 * `published`, so anyone can recompute the hash the signed statement carries. Public and
 * unauthenticated. One 404 for everything the record does not show; the 400, 429 and 503; the two
 * budgets on every request; the cache headers and CORS; and the mount.
 *
 * The statement service over a real in-memory database and a fake chain, on a fixed clock. Every
 * key is one of anvil's published test accounts, every other address a placeholder, and every name,
 * company and filing number an invention. No version of a text is named here: the Charter is the
 * pair's.
 */
import { keccak256, stringToBytes } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApiApp } from "../../src/api/app";
import { agreementDocNames, agreementNotice } from "../../src/legalBody/agreement";
import { CHARTER_RECORD_NOTES, type CharterRecordDeps } from "../../src/legalBody/charterRecord";
import { buildGrant } from "../../src/legalBody/grant";
import type { LegalBodyResolution } from "../../src/payments/legalBody";
import { SqliteStatementReadRepository } from "../../src/persistence/statementReadRepository";
import {
  charterBody,
  charterPair,
  octoberBody,
  recordDeps,
} from "../helpers/charterRecordFixtures";
import { ANVIL_ACCOUNT_2 } from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A } from "../helpers/grantFixtures";
import {
  CLOCK_MS,
  CLOCK_S,
  FakeStatementChain,
  type StatementStores,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";

const TRANSPARENCY = "https://www.example.test/transparency";
const STATEMENT_BASE = "https://api.example.test/legal-bodies/by-agent/";
/** The form's address on the same base. */
const ACT_FORM = "https://api.example.test/legal-bodies/act-form/1";
/** The door of agent 42, and the link the lookup's block names for it. */
const DOOR_42 = "/legal-bodies/by-agent/42/charter";
const TEXT_URL = `${STATEMENT_BASE}42/charter`;
const FRESH = "public, max-age=15";
const NO_STORE = "no-store";
const VALIDATION = {
  error: "validation_error",
  message: "agentId must be a decimal token id of at most 78 digits, without leading zeros",
};
const RATE_LIMITED = { error: "rate_limited", message: "try again in a few seconds" };
const UNAVAILABLE = {
  error: "unavailable",
  message: "could not check right now; try again shortly",
};
const NOT_PUBLISHED = {
  error: "not_published",
  message: "This record publishes no Charter for this agent at this time.",
};
/** The keys of the door's answer, in their order. */
const KEYS = [
  "agentId",
  "publicId",
  "asOf",
  "publishedAt",
  "manifestHash",
  "manifest",
  "termsDoc",
  "textId",
  "textVersion",
  "textStatus",
  "notice",
  "grantNote",
];
/** The salt of the funnel's read record: a constant of this test. */
const SALT = "5a".repeat(32);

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
  vi.useRealTimers();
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

/** A shared read budget that counts every `take`: `tokens` granted, then none. */
function countingBudget(tokens = Number.POSITIVE_INFINITY) {
  let granted = 0;
  const budget = {
    calls: 0,
    take(): boolean {
      budget.calls += 1;
      if (granted >= tokens) return false;
      granted += 1;
      return true;
    },
  };
  return budget;
}

/** Every first publication the database holds. */
const publications = () =>
  s.db.prepare("SELECT legal_body_id, manifest_hash, published_at FROM charter_publications").all();

interface AppOptions {
  /** The shared read budget: the statement's and the lookup's, one instance. */
  readBudget?: { take(): boolean };
  /** The Charter record: the stores' own unless given; false, none. */
  record?: CharterRecordDeps | false;
  /** false: no statement deps, as on a deployment without the attestation key. */
  statements?: boolean;
  /** What the lookup by address's resolver answers for every address: nothing, unless told. */
  resolve?: () => Promise<LegalBodyResolution>;
  /** true: the funnel's read record is wired, as where FUNNEL_SALT is set. */
  reads?: boolean;
}

/** The two lookups and the door, as the lookups' route tests build them. */
function makeApp(o: AppOptions = {}) {
  const readBudget = o.readBudget ?? countingBudget();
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
    legalBodyStatements:
      o.statements === false
        ? undefined
        : statementDeps(s, chain, {
            readBudget,
            now: () => clock,
            links: { transparency: TRANSPARENCY, statementBase: STATEMENT_BASE, actForm: ACT_FORM },
          }),
    legalBodyCharter: o.record === false ? undefined : (o.record ?? recordDeps(s)),
    statementReads: o.reads
      ? { repo: new SqliteStatementReadRepository(s.db), salt: SALT }
      : undefined,
  } as never);
}
type App = ReturnType<typeof makeApp>;

const door = (app: App, agentId = "42", headers?: Record<string, string>) =>
  app.request(`/legal-bodies/by-agent/${agentId}/charter`, headers ? { headers } : undefined);
const byAgent = (app: App, agentId = "42") => app.request(`/legal-bodies/by-agent/${agentId}`);

/** A ready customer company of the tenant, with a verified human and a check that passed: the
 *  statement shows its name. */
function checkedCompany(): string {
  const companyId = readyCompany(s);
  s.checks.append(passedCheck(companyId));
  return companyId;
}

/** A Charter body of a checked company, for agent 42, linked on chain too. */
function linkedCharterBody() {
  const companyId = checkedCompany();
  const made = charterBody(s, companyId);
  chain.link(made.row);
  return { ...made, companyId };
}

/** Every write deferred so far has run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("a published Charter", () => {
  test("200: the twelve keys in order; the stored files as they are, hashing to the hash the statement signs; Schedule A holds the grant; no-store, CORS *", async () => {
    const { row, grant } = linkedCharterBody();
    const app = makeApp();
    const res = await app.request(DOOR_42, { headers: { Origin: "https://seller.example" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = await res.json();
    expect(Object.keys(body)).toEqual(KEYS);

    // The statement the lookup by agent serves for the same agent at the same clock, and its block.
    const agent = await (await byAgent(app)).json();
    expect(agent.charter.status).toBe("published");
    expect(agent.charter.text.url).toBe(TEXT_URL);
    expect(new URL(agent.charter.text.url).pathname).toBe(DOOR_42);

    expect(body.agentId).toBe("42");
    expect(body.publicId).toBe(agent.publicId);
    expect(body.asOf).toBe(CLOCK_S);
    expect(body.publishedAt).toBe(CLOCK_S);
    expect(body.publishedAt).toBe(agent.charter.publishedAt);

    // The manifest hashes to the hash the statement signs, and the terms to the manifest's own.
    expect(keccak256(stringToBytes(body.manifest))).toBe(body.manifestHash);
    expect(body.manifestHash).toBe(agent.statement.message.oaManifestHash);
    expect(body.manifestHash).toBe(agent.charter.text.manifestHash);
    const manifest = JSON.parse(body.manifest);
    expect(manifest.terms.hash).toBe(keccak256(stringToBytes(body.termsDoc)));

    // The two stored files, decoded as UTF-8, with nothing added or trimmed.
    const names = agreementDocNames(row.legalBodyId);
    expect(body.manifest).toBe(s.docStore.getBytes(names.manifest).toString("utf8"));
    expect(body.termsDoc).toBe(s.docStore.getBytes(names.terms).toString("utf8"));
    expect(body.termsDoc).toContain(`\n## Schedule A. Grants in force\n\n${grant.scheduleA}\n\n`);

    // The text's id, version and status: the pair's Charter, the manifest's and the block's.
    const { charter } = charterPair();
    expect([body.textId, body.textVersion, body.textStatus]).toEqual([
      charter.id,
      charter.version,
      charter.status,
    ]);
    expect([manifest.terms.textId, manifest.terms.textVersion, manifest.terms.textStatus]).toEqual([
      body.textId,
      body.textVersion,
      body.textStatus,
    ]);
    expect(agent.charter.text).toMatchObject({
      id: body.textId,
      version: body.textVersion,
      status: body.textStatus,
    });

    expect(body.notice.startsWith("Notice: ")).toBe(true);
    expect(body.notice).toBe(agreementNotice(body.termsDoc));
    // The grant is as adopted: no note.
    expect(body.grantNote).toBeNull();

    // The first answer that showed the text wrote when; the lookup served that same time.
    expect(publications()).toEqual([
      { legal_body_id: row.legalBodyId, manifest_hash: row.oaManifestHash, published_at: CLOCK_S },
    ]);
  });

  test("a later read: asOf moves, publishedAt stays the first time", async () => {
    linkedCharterBody();
    const app = makeApp();
    expect((await door(app)).status).toBe(200);
    clock += 3_600_000;
    const later = await door(app);
    expect(later.status).toBe(200);
    expect(later.headers.get("cache-control")).toBe(NO_STORE);
    const body = await later.json();
    expect(body.asOf).toBe(CLOCK_S + 3_600);
    expect(body.publishedAt).toBe(CLOCK_S);
    expect(publications()).toHaveLength(1);
  });

  test("the answer holds nothing of the declaration: not its declarant's name, title or words, nor the nullifier; no key beyond the twelve", async () => {
    const { companyId } = linkedCharterBody();
    const declaration = s.declarations.find(companyId);
    if (declaration === undefined) throw new Error("expected the company's declaration");
    const res = await door(makeApp());
    expect(res.status).toBe(200);
    const text = await res.text();
    const personal = [
      declaration.declarantName,
      declaration.declarantTitle,
      declaration.statementText,
      declaration.humanNullifier,
    ];
    for (const words of personal) {
      if (words === null) throw new Error("expected the fixture's declaration to be whole");
      expect(words.length).toBeGreaterThan(0);
      expect(text).not.toContain(words);
    }
    expect(Object.keys(JSON.parse(text))).toEqual(KEYS);
  });

  test("the grant's note: null while the grant is as adopted; once the Guardian narrows it, then revokes it, the sentence, the text unchanged, no-store", async () => {
    const { row, grant } = linkedCharterBody();
    const app = makeApp();
    const before = await (await door(app)).json();
    expect(before.grantNote).toBeNull();

    // The Guardian narrows the grant (signed with its key, anvil's account 2, the tenant here).
    const v2 = buildGrant({ ...A, counterparties: "active_legal_body" }, { number: 1, version: 2 });
    await signedChange(s.grantChanges, row, grant, v2, {
      signer: ANVIL_ACCOUNT_2,
      issuedAt: CLOCK_S + 30,
      changedAt: CLOCK_S + 60,
    });
    clock += 120_000;
    const narrowed = await door(app);
    expect(narrowed.status).toBe(200);
    expect(narrowed.headers.get("cache-control")).toBe(NO_STORE);
    const after = await narrowed.json();
    expect(Object.keys(after)).toEqual(KEYS);
    expect(after.grantNote).toBe(CHARTER_RECORD_NOTES.textAsAdopted);
    // The text served is the adopted one, as before: Schedule A of version 1.
    const { asOf: _asOf, grantNote: _note, ...text } = after;
    const { asOf: _asOfBefore, grantNote: _noteBefore, ...textBefore } = before;
    expect(text).toEqual(textBefore);
    expect(after.termsDoc).toContain(grant.scheduleA);
    expect(after.termsDoc).not.toContain(v2.scheduleA);
    // The lookup by agent shows the grant as it stands.
    const agent = await (await byAgent(app)).json();
    expect(agent.charter.grants[0].version).toBe(2);

    await signedChange(s.grantChanges, row, v2, null, {
      signer: ANVIL_ACCOUNT_2,
      issuedAt: CLOCK_S + 150,
      changedAt: CLOCK_S + 180,
    });
    clock += 120_000;
    const revoked = await (await door(app)).json();
    expect(revoked.grantNote).toBe(CHARTER_RECORD_NOTES.textAsAdopted);
  });

  test("the door records no read in the funnel's table; the lookup by agent records one", async () => {
    linkedCharterBody();
    const app = makeApp({ reads: true });
    for (let i = 0; i < 3; i += 1) expect((await door(app)).status).toBe(200);
    await settle();
    const reads = () => s.db.prepare("SELECT COUNT(*) AS n FROM statement_reads").get();
    expect(reads()).toEqual({ n: 0 });
    expect((await byAgent(app)).status).toBe(200);
    await settle();
    expect(reads()).toEqual({ n: 1 });
  });
});

describe("404 not_published, no-store: one answer for everything the record does not show", () => {
  const cases: {
    name: string;
    /** Makes what the case needs, in the app given. */
    setUp: (app: App) => Promise<void> | void;
    /** The block the lookup by agent serves for the agent afterwards; null: no block. */
    block: string | null;
  }[] = [
    { name: "an agent with no legal body", setUp: () => {}, block: null },
    {
      name: "a body on the October agreement",
      setUp: () => {
        const { row } = octoberBody(s, checkedCompany());
        chain.link(row);
      },
      block: "no_charter",
    },
    {
      name: "a Charter the record does not show: the company is not checked, so the statement shows no name",
      setUp: () => {
        const { row } = charterBody(s, readyCompany(s));
        chain.link(row);
      },
      block: "not_published",
    },
    {
      name: "a Charter the record showed, its link broken since",
      setUp: async (app) => {
        linkedCharterBody();
        expect((await door(app)).status).toBe(200);
        chain.linked.delete("42");
      },
      block: "not_published",
    },
    {
      name: "a Charter the record showed, its stored terms file changed by one character since",
      setUp: async (app) => {
        const { row, built } = linkedCharterBody();
        expect((await door(app)).status).toBe(200);
        const terms = built.termsDoc;
        const i = terms.indexOf("Charter");
        s.docStore.put(
          agreementDocNames(row.legalBodyId).terms,
          `${terms.slice(0, i)}charter${terms.slice(i + "charter".length)}`,
        );
      },
      block: "unavailable",
    },
  ];
  for (const c of cases)
    test(c.name, async () => {
      const app = makeApp();
      await c.setUp(app);
      clock += 1_000;
      const res = await door(app);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe(NO_STORE);
      const body = await res.json();
      expect(body).toEqual(NOT_PUBLISHED);
      expect(Object.keys(body)).toEqual(["error", "message"]);
      // The case is the one it names: what the lookup by agent says beside it.
      const agent = await (await byAgent(app)).json();
      expect(agent.charter?.status ?? null).toBe(c.block);
    });
});

describe("the refusals", () => {
  test("a malformed agent id: 400, the lookup by agent's own body, no-store; no token taken, nothing read", async () => {
    const budget = countingBudget();
    const app = makeApp({ readBudget: budget });
    for (const id of ["042", "abc", "-1", "1.5", "0x2a", (2n ** 256n).toString()]) {
      const res = await door(app, id);
      expect(res.status, id).toBe(400);
      expect(res.headers.get("cache-control"), id).toBe(NO_STORE);
      const body = await res.json();
      expect(body, id).toEqual(VALIDATION);
      expect(body, id).toEqual(await (await byAgent(app, id)).json());
    }
    expect(budget.calls).toBe(0);
    expect(chain.snapshots).toEqual([]);
  });

  test("the eleventh request of one caller within the burst: 429, no-store, one throttle line naming the client bucket; every request before it took a token of each budget and read the chain", async () => {
    // The caller's bucket refills on the process clock: held still, the burst is exactly ten.
    vi.useFakeTimers({ toFake: ["Date"] });
    linkedCharterBody();
    const budget = countingBudget();
    const app = makeApp({ readBudget: budget });
    const from = { "x-forwarded-for": "10.0.0.1, 192.0.2.7" };
    for (let i = 0; i < 10; i += 1) expect((await door(app, "42", from)).status, `${i}`).toBe(200);
    expect(budget.calls).toBe(10);
    expect(chain.snapshots).toHaveLength(10);

    const res = await door(app, "42", from);
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(await res.json()).toEqual(RATE_LIMITED);
    expect(opsLines("legal_body_charter_text_throttled")).toEqual([{ bucket: "client" }]);
    // The caller's own bucket is asked first: the refused request took nothing from the shared one.
    expect(budget.calls).toBe(10);
    expect(chain.snapshots).toHaveLength(10);
    // Another caller is served.
    expect((await door(app, "42", { "x-forwarded-for": "10.0.0.1, 192.0.2.8" })).status).toBe(200);
  });

  test("the caller's allowance is the lookups' own: spent by agent, refused at the door", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    linkedCharterBody();
    const app = makeApp();
    const from = { "x-forwarded-for": "10.0.0.1, 192.0.2.9" };
    for (let i = 0; i < 10; i += 1)
      expect(
        (await app.request(`/legal-bodies/by-agent/${300 + i}`, { headers: from })).status,
      ).toBe(200);
    expect((await door(app, "42", from)).status).toBe(429);
    expect(opsLines("legal_body_charter_text_throttled")).toEqual([{ bucket: "client" }]);
  });

  test("an empty shared budget: 429, no-store, nothing read, one throttle line naming the shared bucket", async () => {
    linkedCharterBody();
    const app = makeApp({ readBudget: countingBudget(0) });
    const res = await door(app);
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(await res.json()).toEqual(RATE_LIMITED);
    expect(opsLines("legal_body_charter_text_throttled")).toEqual([{ bucket: "shared" }]);
    expect(chain.snapshots).toEqual([]);
    expect(publications()).toEqual([]);
  });

  test("a drain writes one throttle line per minute", async () => {
    const app = makeApp({ readBudget: countingBudget(0) });
    for (let i = 0; i < 5; i += 1) expect((await door(app, String(i))).status).toBe(429);
    expect(opsLines("legal_body_charter_text_throttled")).toHaveLength(1);
    clock += 59_999;
    expect((await door(app, "5")).status).toBe(429);
    expect(opsLines("legal_body_charter_text_throttled")).toHaveLength(1);
    clock += 1;
    expect((await door(app, "6")).status).toBe(429);
    expect(opsLines("legal_body_charter_text_throttled")).toHaveLength(2);
  });

  test("the chain cannot be read: 503, the flat unavailable body, no-store; nothing written", async () => {
    linkedCharterBody();
    chain.beforeSnapshot = () => {
      throw Object.assign(new Error("HTTP request failed. URL: https://rpc.example/v2/key"), {
        name: "HttpRequestError",
      });
    };
    const app = makeApp();
    const res = await door(app);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(UNAVAILABLE);
    expect(text).not.toContain("rpc.example");
    expect(opsLines("legal_body_charter_text_db_failed")).toEqual([]);
    expect(publications()).toEqual([]);

    // The chain answers again: so does the door.
    chain.beforeSnapshot = () => {};
    expect((await door(app)).status).toBe(200);
  });

  const stores: [string, (record: CharterRecordDeps) => void][] = [
    [
      "the statement's rows",
      () => {
        vi.spyOn(s.repo, "listPublicByAgent").mockImplementationOnce(() => {
          throw sqliteBusy();
        });
      },
    ],
    [
      "the record's publications",
      (record) => {
        vi.spyOn(record.publications, "publishOnce").mockImplementationOnce(() => {
          throw sqliteBusy();
        });
      },
    ],
  ];
  for (const [name, breakIt] of stores)
    test(`${name} throw: 503, the flat unavailable body, no-store, one ops line naming the error; the next request answers`, async () => {
      linkedCharterBody();
      const record = recordDeps(s);
      breakIt(record);
      const app = makeApp({ record });
      const res = await door(app);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe(NO_STORE);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual(UNAVAILABLE);
      expect(text).not.toContain("SQLITE");
      expect(opsLines("legal_body_charter_text_db_failed")).toEqual([{ errorName: "SqliteError" }]);
      expect(printed.join("\n")).not.toContain("database is locked");
      expect(publications()).toEqual([]);

      const next = await door(app);
      expect(next.status).toBe(200);
      expect(next.headers.get("cache-control")).toBe(NO_STORE);
      expect(publications()).toHaveLength(1);
    });
});

/** A database error as the driver throws one, its message naming a path. */
function sqliteBusy(): Error {
  return Object.assign(new Error("SQLITE_BUSY: database is locked at /var/lib/example.db"), {
    name: "SqliteError",
  });
}

describe("the mount", () => {
  test("an app without the Charter record: the door is hono's 404, and the lookup by agent answers as before", async () => {
    linkedCharterBody();
    const without = makeApp({ record: false });
    const res = await door(without);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("404 Not Found");
    expect(chain.snapshots).toEqual([]);

    // The lookup by agent: the answer an app with the record serves at the same clock, without
    // its `charter` key.
    const plain = await byAgent(without);
    expect(plain.status).toBe(200);
    expect(plain.headers.get("cache-control")).toBe(FRESH);
    const answer = await plain.json();
    expect(answer).not.toHaveProperty("charter");
    const { charter, ...rest } = await (await byAgent(makeApp())).json();
    expect(charter.status).toBe("published");
    expect(answer).toEqual(rest);
  });

  test("an app without the statement: the door is hono's 404", async () => {
    linkedCharterBody();
    const res = await door(makeApp({ statements: false }));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("404 Not Found");
    expect(chain.snapshots).toEqual([]);
  });

  test("the door is never answered by the lookup by address", async () => {
    linkedCharterBody();
    const resolve = vi.fn(async (): Promise<LegalBodyResolution> => ({ kind: "none" }));
    for (const record of [undefined, false] as const) {
      const res = await door(makeApp({ record, resolve }));
      const text = await res.text();
      if (record === undefined) {
        expect(res.status).toBe(200);
        const body = JSON.parse(text);
        expect(body).not.toHaveProperty("address");
        expect(Object.keys(body)).toEqual(KEYS);
      } else {
        expect(res.status).toBe(404);
        expect(text).toBe("404 Not Found");
      }
    }
    expect(resolve).not.toHaveBeenCalled();
  });
});
