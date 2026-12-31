import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApiApp } from "../../src/api/app";
import { type WorldIdDeps, buildWorldIdDeps } from "../../src/api/routes/worldId";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { FileDocumentStore } from "../../src/persistence/documentStore";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import {
  EXCEPTION_CREDENTIAL,
  SqliteWorldStore,
  newExceptionReference,
} from "../../src/persistence/worldStore";
import type { EntityRecord } from "../../src/types";
import { seedLegacyAccount } from "../helpers/accounts";

const PUBLIC_ID = "22222222-2222-2222-2222-222222222222";
const KEY = "0xAAA:agent";
let db: Database.Database;
let repo: SqliteEntityRepository;
let docStore: FileDocumentStore;
let requests: SqliteFormationRepository;
let companies: SqliteCompanyRepository;
const COMPANY_KEY = "company-meta";

const rec: EntityRecord = {
  idempotencyKey: KEY,
  name: "A",
  status: "bound",
  manager: "0x0000000000000000000000000000000000000001",
  guardian: "0x0000000000000000000000000000000000000002",
  operator: null,
  amendmentDelay: "0",
  ein: "",
  formationDate: 0,
  oaHash: null,
  metadataURI: null,
  docPath: null,
  treasuryConfig: null,
  agentId: null,
  proxy: null,
  treasury: null,
  createTxHash: null,
  bindTxHash: null,
  fundTxHash: null,
  publicId: PUBLIC_ID,
};

function app(worldId?: WorldIdDeps) {
  return buildApiApp({
    webOrigin: "https://app.example.com",
    repo,
    docStore,
    formationSteps: (companyId: string) => requests.stepsOf(companyId),
    company: (companyId: string) => companies.find(companyId),
    worldId,
  } as never);
}

/**
 * The company the entity is attached to — where the pin and the filing facts live (§3).
 *
 * The attach is `repo.attachCompany`, not an `upsert`: `company_id` is WRITE-ONCE and deliberately
 * absent from upsert's DO UPDATE list, so an ordinary record write cannot move it.
 */
function attachCompany(over: { environment?: "sandbox" | "production" } = {}): void {
  if (!companies.find(COMPANY_KEY))
    companies.create({
      companyId: COMPANY_KEY,
      tenantId: "t1",
      status: "ready",
      provider: "doola",
      environment: over.environment ?? "sandbox",
      synthetic: false,
      nameOptions: [{ name: "Meta", entityTypeEnding: "LLC", position: 1 }],
      businessPurpose: "purpose",
      industryLabel: "Software development",
      intakeSynthesized: true,
      purposeKind: "agent",
    });
  repo.attachCompany(KEY, COMPANY_KEY);
}

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteEntityRepository(db);
  requests = new SqliteFormationRepository(db);
  companies = new SqliteCompanyRepository(db);
  docStore = new FileDocumentStore(mkdtempSync(join(tmpdir(), "meta-")));
  repo.upsert(rec);
  docStore.put(
    `meta-${KEY}.json`,
    JSON.stringify({ name: "A", legalBody: { jurisdiction: "WY" } }),
  );
});
afterEach(() => db.close());

test("serves the metadata JSON with NO auth header", async () => {
  const res = await app().request(`/metadata/${PUBLIC_ID}`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("application/json");
  const body = await res.json();
  expect(body).toMatchObject({ name: "A" });
  expect(body).not.toHaveProperty("ein");
});

test("unknown + malformed ids both 404", async () => {
  expect((await app().request("/metadata/33333333-3333-3333-3333-333333333333")).status).toBe(404);
  expect((await app().request("/metadata/not-a-uuid")).status).toBe(404);
});

test("a record whose file is missing 404s (not 500)", async () => {
  repo.upsert({
    ...rec,
    idempotencyKey: "0xBBB:agent",
    publicId: "44444444-4444-4444-4444-444444444444",
  });
  expect((await app().request("/metadata/44444444-4444-4444-4444-444444444444")).status).toBe(404);
});

test("cross-origin OPTIONS preflight to /metadata gets ACAO: *", async () => {
  const res = await app().request(`/metadata/${PUBLIC_ID}`, {
    method: "OPTIONS",
    headers: { Origin: "https://other.example.com", "Access-Control-Request-Method": "GET" },
  });
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
});

test("the served metadata NEVER carries the EIN or anything about the natural person (§8)", async () => {
  // The record holds the real EIN and the filing facts, and a party row holds real PII…
  attachCompany();
  repo.upsert({
    ...rec,
    companyId: COMPANY_KEY,
    formationProvider: "doola",
    formationEnvironment: "sandbox",
  });
  // The EIN and the filing number live on the COMPANY now — and neither may reach this surface.
  companies.recordEin(COMPANY_KEY, "98-7654321");
  companies.recordFilingFacts(COMPANY_KEY, { filingNumber: "2026-123456" });
  db.prepare(
    `INSERT INTO formation_parties (party_id, entity_key, tenant_id, legal_first_name,
       legal_last_name, email, line1, city, postal_code, country)
     VALUES ('p1', ?, '0xAAA', 'Ada', 'Lovelace', 'ada@example.com', '1 Analytical Way',
             'Cheyenne', '82001', 'USA')`,
  ).run(KEY);
  docStore.put(`meta-${KEY}.json`, JSON.stringify({ name: "A", type: "agent" }));

  // …and this route is UNAUTHENTICATED, so none of it may appear.
  const body = await (await app().request(`/metadata/${PUBLIC_ID}`)).text();
  for (const forbidden of [
    "98-7654321",
    "2026-123456",
    "Ada",
    "Lovelace",
    "ada@example.com",
    "Analytical",
    "82001",
    "p1",
  ])
    expect(body).not.toContain(forbidden);
});

// ── serve-time layering (design §8, audit M10) ─────────────────────────────────────────────

test("formation status is layered from the DB at SERVE time, not frozen at translate", async () => {
  attachCompany();
  repo.upsert({
    ...rec,
    companyId: COMPANY_KEY,
    formationProvider: "doola",
    formationEnvironment: "sandbox",
  });
  // The stored JSON was written during translate and knows nothing about any of this.
  docStore.put(
    `meta-${KEY}.json`,
    JSON.stringify({ name: "A", legalBody: { jurisdiction: "WY" } }),
  );

  const before = await (await app().request(`/metadata/${PUBLIC_ID}`)).json();
  expect(before.formation).toEqual({ environment: "sandbox", status: "none" });

  // Time passes; the state files the company.
  requests.claimAllSteps(COMPANY_KEY);
  requests.transition(COMPANY_KEY, "create_provider", "pending", "confirmed", {
    providerRef: "cmp-1",
  });
  requests.transition(COMPANY_KEY, "await_filing", "pending", "confirmed");

  const after = await (await app().request(`/metadata/${PUBLIC_ID}`)).json();
  expect(after.formation).toEqual({ environment: "sandbox", status: "filed" });
});

test("the formation block carries the environment and NOTHING that could identify anyone", async () => {
  attachCompany();
  repo.upsert({
    ...rec,
    companyId: COMPANY_KEY,
    formationProvider: "doola",
    formationEnvironment: "sandbox",
  });
  // The EIN and the filing number live on the COMPANY now — and neither may reach this surface.
  companies.recordEin(COMPANY_KEY, "98-7654321");
  companies.recordFilingFacts(COMPANY_KEY, { filingNumber: "2026-123456" });
  requests.claimAllSteps(COMPANY_KEY);
  requests.transition(COMPANY_KEY, "create_provider", "pending", "confirmed", {
    providerRef: "cmp-secret",
  });

  const body = await (await app().request(`/metadata/${PUBLIC_ID}`)).json();
  // Exactly two keys. A sandbox filing can never be published without its qualifier, and no
  // provider reference, EIN or filing number reaches an unauthenticated surface.
  expect(Object.keys(body.formation).sort()).toEqual(["environment", "status"]);
  expect(JSON.stringify(body)).not.toContain("cmp-secret");
});

test("a legacy/stub entity gets NO formation block at all", async () => {
  const body = await (await app().request(`/metadata/${PUBLIC_ID}`)).json();
  expect(body).not.toHaveProperty("formation");
});

test("a manifest-scheme entity serves the CURRENT anchor, not the one translate rendered", async () => {
  repo.upsert({ ...rec, oaHash: "0xv2hash", oaManifestVersion: 2 });
  // What translate wrote, months and one timelocked amendment ago.
  docStore.put(
    `meta-${KEY}.json`,
    JSON.stringify({ name: "A", legalBody: { jurisdiction: "WY", oaHash: "0xv1hash" } }),
  );

  const body = await (await app().request(`/metadata/${PUBLIC_ID}`)).json();
  // A verifier compares this against LegalManager.meta.operatingAgreementHash. Serving the stale
  // value would publish an anchor the chain has already moved past.
  expect(body.legalBody.oaHash).toBe("0xv2hash");
  expect(body.legalBody.manifestVersion).toBe(2);
  expect(JSON.stringify(body)).not.toContain("0xv1hash");
});

test("a LEGACY (document-scheme) entity's stored oaHash is left exactly as it was", async () => {
  // The legacy anchor commits to the OA document and nothing ever amends it, so there is nothing
  // to track — and rewriting it would be inventing a manifest version that does not exist.
  repo.upsert({ ...rec, oaHash: "0xdochash" });
  docStore.put(
    `meta-${KEY}.json`,
    JSON.stringify({ name: "A", legalBody: { jurisdiction: "WY", oaHash: "0xdochash" } }),
  );
  const body = await (await app().request(`/metadata/${PUBLIC_ID}`)).json();
  expect(body.legalBody.oaHash).toBe("0xdochash");
  expect(body.legalBody).not.toHaveProperty("manifestVersion");
});

test("a stored body with no legalBody object is served without one being invented", async () => {
  repo.upsert({ ...rec, oaHash: "0xv2hash", oaManifestVersion: 2 });
  docStore.put(`meta-${KEY}.json`, JSON.stringify({ name: "A" }));
  const res = await app().request(`/metadata/${PUBLIC_ID}`);
  expect(res.status).toBe(200);
  expect(await res.json()).not.toHaveProperty("legalBody");
});

describe("the guardian's World ID block, for an owner Novi Corpus admits without World ID", () => {
  const OWNED_ID = "55555555-5555-5555-5555-555555555555";
  const OWNED_KEY = "0xCCC:agent";
  /** An invented account, checksummed like the session's tenant. */
  const TENANT = getAddress("0xe8ce990000000000000000000000000000a0005c");
  const ACTION = "guardian-verification";
  const AT = Date.parse("2026-12-23T10:00:00.000Z");
  let store: SqliteWorldStore;

  beforeEach(() => {
    // The owner's account of before, as the backfill writes it: an exception record is served
    // through the wallet table.
    seedLegacyAccount(db, TENANT);
    store = new SqliteWorldStore(db);
    repo.upsert({ ...rec, idempotencyKey: OWNED_KEY, publicId: OWNED_ID, ownerTenantId: TENANT });
    docStore.put(`meta-${OWNED_KEY}.json`, JSON.stringify({ name: "A" }));
  });

  /** World ID wired through its one builder, with `exceptionBacked` as given. */
  const world = (exceptionBacked?: (tenantId: string) => boolean): WorldIdDeps =>
    buildWorldIdDeps(
      {
        appId: "app_test",
        rpId: "rp_test",
        rpSigningKey: `0x${"1".repeat(64)}`,
        action: ACTION,
        environment: "production",
        attestMinAge: 18,
        requireGuardian: false,
      },
      store,
      exceptionBacked,
    );

  /** An `exceptionBacked` that must not be asked: it throws when it is. */
  const notAsked = (): boolean => {
    throw new Error("exceptionBacked was asked of an owner who is not an exception");
  };

  /** The owner's human record, under `credential` and `nullifier`. */
  function recorded(credential: string, nullifier: string): void {
    expect(
      store.recordVerification({
        nullifier,
        action: ACTION,
        tenantId: TENANT,
        issuerSchemaId: null,
        credential,
        environment: "production",
        verifiedAt: AT,
        expiresAtMin: null,
      }),
    ).toBe(true);
  }

  /** The owner admitted without World ID: its record and its active entry; returns the
   *  reference. */
  function admitted(): string {
    const reference = newExceptionReference();
    recorded(EXCEPTION_CREDENTIAL, reference);
    const added = new SqliteWorldIdExceptionRepository(db).add({
      address: TENANT,
      reference,
      environment: "production",
      label: "entry-a",
      reason: "no World ID path",
      at: AT,
      operator: "op-a",
      osUser: "deploy",
    });
    expect(added.written).toBe(true);
    return reference;
  }

  // biome-ignore lint/suspicious/noExplicitAny: a JSON answer, read field by field
  async function worldIdBlock(worldId: WorldIdDeps): Promise<Record<string, any>> {
    const res = await app(worldId).request(`/metadata/${OWNED_ID}`);
    expect(res.status).toBe(200);
    return (await res.json()).worldId;
  }

  test("backed: humanVerified true, the credential as stored, asked of the owner's tenant", async () => {
    admitted();
    const backed = vi.fn((_tenantId: string) => true);
    expect(await worldIdBlock(world(backed))).toMatchObject({
      humanVerified: true,
      credential: "novi_exception",
    });
    expect(backed).toHaveBeenCalledWith(TENANT);
  });

  test("not backed, or no exceptionBacked at all: humanVerified false, the credential as stored", async () => {
    admitted();
    for (const worldId of [world(() => false), world()])
      expect(await worldIdBlock(worldId)).toMatchObject({
        humanVerified: false,
        credential: "novi_exception",
      });
  });

  test("an orb owner reads as before, and exceptionBacked is not asked", async () => {
    recorded("orb", "nullifier-orb");
    expect(await worldIdBlock(world(notAsked))).toMatchObject({
      humanVerified: true,
      credential: "orb",
    });
  });

  test("a waiver owner reads as before, and exceptionBacked is not asked", async () => {
    recorded("waiver", "waiver:example");
    expect(await worldIdBlock(world(notAsked))).toMatchObject({
      humanVerified: false,
      credential: "waiver",
    });
  });

  test("humanRef is the sha256 of the reference, never of the address in any spelling", async () => {
    const reference = admitted();
    const { humanRef } = await worldIdBlock(world(() => true));
    const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
    expect(humanRef).toBe(sha256(reference));
    const hex = TENANT.slice(2);
    for (const spelling of [TENANT, TENANT.toLowerCase(), `0x${hex.toUpperCase()}`, hex])
      expect(humanRef, spelling).not.toBe(sha256(`exception:${spelling}`));
  });
});
