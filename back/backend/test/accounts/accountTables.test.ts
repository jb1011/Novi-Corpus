/**
 * THE COLUMNS THAT HOLD AN ACCOUNT ID, AND THE ADDRESS COLUMNS THAT ARE WALLETS
 * (`src/accounts/accountTables.ts`): the lists match the schema `migrate` makes, and each account
 * column keeps the spelling its list entry says, as its own repository writes it.
 *
 * Over a real database. Every address is a placeholder and every name a made-up one.
 */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { type Address, type Hex, getAddress, keccak256, toHex } from "viem";
import { beforeEach, describe, expect, test } from "vitest";
import { newAccountId } from "../../src/accounts/accountId";
import { ACCOUNT_TABLES, WALLET_COLUMNS } from "../../src/accounts/accountTables";
import { SqliteEmailOutbox } from "../../src/email/outbox";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import type { JobRecord } from "../../src/jobs/types";
import { CUSTOMER_COMPANY_PLACEHOLDER } from "../../src/legalBody/customerCompany";
import { CUSTOMER_PROVIDER } from "../../src/legalBody/provider";
import {
  SqliteAccessInviteRepository,
  inviteCodeHash,
} from "../../src/persistence/accessInviteRepository";
import { SqliteAgentBookRepository } from "../../src/persistence/agentBookRepository";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { SqliteChallengeStore } from "../../src/persistence/challengeStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFounderSignInRepository } from "../../src/persistence/founderSignInRepository";
import { SqliteGrantPresenceCheckRepository } from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianAccountRepository } from "../../src/persistence/guardianAccountRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteGuardianWorldSessionRepository } from "../../src/persistence/guardianWorldSessionRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteIdentitySessionRepository } from "../../src/persistence/identitySessionRepository";
import { SqliteLinkCodeStore } from "../../src/persistence/linkCodeStore";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { SqlitePaymentIdempotencyStore } from "../../src/persistence/paymentIdempotencyStore";
import { SqliteRecoveryKitRepository } from "../../src/persistence/recoveryKitRepository";
import { SqliteReservedOwnerWalletRepository } from "../../src/persistence/reservedOwnerWalletRepository";
import { SqliteResidenceRepository } from "../../src/persistence/residenceRepository";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import { SqliteTenantFirstSeenRepository } from "../../src/persistence/tenantFirstSeenRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import type { EntityRecord } from "../../src/types";
import { acct, legacyCaller, seedLegacyAccount } from "../helpers/accounts";
import {
  ACTION,
  CHAIN_ID,
  FACTORY,
  recordHuman,
  recordIdentity,
} from "../helpers/customerCompanyFixtures";
import { customerCompany, openLegalBodyStores } from "../helpers/legalBodyFixtures";
import { decideResidence, declareResidence, recordException } from "../helpers/residenceFixtures";

/**
 * Columns of the two lists that a later step of `migrate` makes. While one is pending, it is not
 * looked for in the schema. The two that were (`tenant_first_seen.account_id`, renamed from
 * `address`, and `pot_declarations.guardian`) are made by the rebuilds that are now in, so the
 * list is empty.
 */
const PENDING_COLUMNS: readonly string[] = [];

/** The three tables of the accounts themselves, which the lists describe rather than belong to. */
const ACCOUNTS_OWN_TABLES = new Set(["accounts", "account_wallets", "auth_sessions"]);
/** The names a column that holds an account id goes by. */
const ACCOUNT_COLUMN_NAMES = new Set([
  "tenant_id",
  "owner_tenant",
  "owner_tenant_id",
  "redeemed_by",
  "account_id",
]);

const nameOf = (e: { table: string; column: string }) => `${e.table}.${e.column}`;

let db: Database.Database;
beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  return () => db.close();
});

/** Every column of every table of the database, as `table.column`. */
function schemaColumns(): Set<string> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )
    .pluck()
    .all() as string[];
  const out = new Set<string>();
  for (const table of tables)
    for (const c of db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[])
      out.add(`${table}.${c.name}`);
  return out;
}

describe("the lists against the schema", () => {
  test("every column named as an account's, outside the accounts' own tables, is in ACCOUNT_TABLES", () => {
    const listed = new Set(ACCOUNT_TABLES.map(nameOf));
    const found = [...schemaColumns()].filter((name) => {
      const [table, column] = name.split(".") as [string, string];
      return !ACCOUNTS_OWN_TABLES.has(table) && ACCOUNT_COLUMN_NAMES.has(column);
    });
    expect(found.length).toBeGreaterThan(20);
    for (const name of found) expect(listed.has(name), name).toBe(true);
  });

  test("every entry of each list names a column that exists, the pending ones aside", () => {
    const columns = schemaColumns();
    for (const name of [...ACCOUNT_TABLES.map(nameOf), ...WALLET_COLUMNS.map(nameOf)])
      if (!PENDING_COLUMNS.includes(name)) expect(columns.has(name), name).toBe(true);
    // A pending column is pending only while the schema lacks it.
    for (const name of PENDING_COLUMNS) expect(columns.has(name), name).toBe(false);
  });

  test("no column is in both lists, nor twice in one, and every spelling is one of the two", () => {
    const accounts = ACCOUNT_TABLES.map(nameOf);
    const wallets = WALLET_COLUMNS.map(nameOf);
    expect(new Set(accounts).size).toBe(accounts.length);
    expect(new Set(wallets).size).toBe(wallets.length);
    for (const name of accounts) expect(wallets.includes(name), name).toBe(false);
    for (const e of ACCOUNT_TABLES) expect(["session", "lower"], nameOf(e)).toContain(e.spelling);
    expect(accounts).toHaveLength(32);
    expect(wallets).toHaveLength(23);
  });
});

// ── Each account column as its repository writes it ──

/** A legacy account id, as the session gives it: an address in EIP-55, with letters to case. */
const ID = getAddress(`0x${"ef".repeat(18)}a1b2`);
/** Unix milliseconds and seconds of every write (20 December 2026). */
const MS = 1_797_000_000_000;
const SEC = MS / 1000;
const DAY_MS = 86_400_000;
const hex32 = (digit: string) => `0x${digit.repeat(64)}` as Hex;

const entity = (tenantId: string): EntityRecord => ({
  idempotencyKey: "entity-1",
  name: "Example Agent",
  status: "translating",
  manager: "0x000000000000000000000000000000000000aAaa",
  guardian: tenantId as Address,
  operator: null,
  ownerTenantId: tenantId,
  amendmentDelay: "86400",
  ein: "STUB-NOT-FILED",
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
});

const job = (tenantId: string): JobRecord => ({
  jobKey: "job-1",
  jobId: null,
  entityKey: "entity-1",
  ownerTenantId: tenantId,
  status: "pending",
  clientAddress: "0x000000000000000000000000000000000000c11e",
  evaluatorAddress: "0x000000000000000000000000000000000000e7a1",
  providerAddress: "0x0000000000000000000000000000000000009e0d",
  budgetAmount: "500000",
  description: "an example job",
  deliverableHash: null,
  deliverablePath: null,
  createTxHash: null,
  fundTxHash: null,
  submitTxHash: null,
  completeTxHash: null,
  sweepTxHash: null,
  reputationTxHash: null,
  refundTxHash: null,
  escrowState: null,
  error: null,
});

/** A draft legal body of `tenantId`, under a customer company of its own. */
function legalBody(tenantId: Address) {
  const s = openLegalBodyStores(db);
  return s.repo.create({
    tenantId: acct(tenantId),
    guardian: tenantId,
    companyId: customerCompany(s, tenantId),
    chainId: CHAIN_ID,
    factory: FACTORY,
    amendmentDelay: 172_800,
  });
}

const KIT_ADDRESS: Address = "0x0000000000000000000000000000000000001c17";
/** The recovery kit of the account `id`, of one address. Its id. */
function recoveryKit(id: Address): string {
  seedLegacyAccount(db, id, MS);
  return new SqliteRecoveryKitRepository(db).keep({
    accountId: acct(id),
    addressesHash: hex32("d"),
    addresses: [KIT_ADDRESS],
    at: MS,
  }).kitId;
}

/** A Face ID sign-in of the account `id`, whose sign-in wallet is that address. */
function founderSignIn(id: Address): void {
  seedLegacyAccount(db, id, MS);
  const repo = new SqliteFounderSignInRepository(db);
  repo.note({
    credentialId: "credential-example",
    challenge: "challenge-example",
    inviteHash: null,
    rpId: "app.example.com",
    keptOn: "this_device",
    at: MS,
  });
  repo.markReady("credential-example", {
    accountId: acct(id),
    subOrganizationId: "org-example",
    userId: "user-example",
    walletId: "wallet-example",
    signInWallet: id,
    at: MS,
  });
}

/** The one value `table.column` holds. */
const stored = (table: string, column: string): unknown => {
  const values = db.prepare(`SELECT "${column}" FROM "${table}"`).pluck().all();
  expect(values, `${table}.${column}`).toHaveLength(1);
  return values[0];
};

/**
 * For each entry: write one row through the table's repository for the account `id`, as the
 * session gives it, and answer what the column holds.
 */
const WRITERS: Record<string, (id: Address) => unknown> = {
  "entities.owner_tenant_id": (id) => {
    new SqliteEntityRepository(db).upsert(entity(id));
    return stored("entities", "owner_tenant_id");
  },
  "companies.tenant_id": (id) => {
    customerCompany(openLegalBodyStores(db), id);
    return stored("companies", "tenant_id");
  },
  "legal_bodies.tenant_id": (id) => {
    legalBody(id);
    return stored("legal_bodies", "tenant_id");
  },
  "company_declarations.tenant_id": (id) => {
    customerCompany(openLegalBodyStores(db), id);
    return stored("company_declarations", "tenant_id");
  },
  "guardian_identity_checks.tenant_id": (id) => {
    recordIdentity(new SqliteIdentityRepository(db), id, { at: MS, expiresAt: MS + 365 * DAY_MS });
    return stored("guardian_identity_checks", "tenant_id");
  },
  "identity_sessions.tenant_id": (id) => {
    new SqliteIdentitySessionRepository(db).insert({
      sessionId: "0123456789abcdef0123456789abcdef",
      tenantId: id,
      nullifier: "0xnullifier",
      provider: "stripe",
      providerRef: "vs_example",
      environment: "sandbox",
      livemode: false,
      returnPath: "/legal-body",
      createdAt: MS,
      startedCheckId: 1,
      typedNames: {
        first: { ciphertext: Buffer.alloc(24, 1), iv: Buffer.alloc(12, 1) },
        last: { ciphertext: Buffer.alloc(24, 2), iv: Buffer.alloc(12, 2) },
        keyId: "k1",
      },
    });
    return stored("identity_sessions", "tenant_id");
  },
  "formation_parties.tenant_id": (id) => {
    new SqliteFormationPartyRepository(db).create({
      tenantId: id,
      legalFirstName: "Ada",
      legalLastName: "Example",
      email: "ada@example.com",
      phone: null,
      line1: "1 Example Way",
      line2: null,
      city: "Cheyenne",
      region: "WY",
      postalCode: "82001",
      country: "USA",
      synthetic: true,
    });
    return stored("formation_parties", "tenant_id");
  },
  "jobs.owner_tenant_id": (id) => {
    new SqliteEntityRepository(db).upsert(entity(id));
    new SqliteJobRepository(db).upsert(job(id));
    return stored("jobs", "owner_tenant_id");
  },
  "payment_idempotency.tenant_id": (id) => {
    new SqlitePaymentIdempotencyStore(db).begin("idem-1", id, "entity-1");
    return stored("payment_idempotency", "tenant_id");
  },
  "agentbook_registrations.tenant_id": (id) => {
    new SqliteAgentBookRepository(db).createSession({
      sessionId: "session-1",
      entityKey: "entity-1",
      tenantId: id,
      address: "0x000000000000000000000000000000000000a9e1",
      nonce: "1",
      expiresAt: MS + DAY_MS,
    });
    return stored("agentbook_registrations", "tenant_id");
  },
  "guardian_verifications.tenant_id": (id) => {
    recordHuman(new SqliteWorldStore(db), id, "nullifier-1", MS);
    return stored("guardian_verifications", "tenant_id");
  },
  "guardian_attestations.tenant_id": (id) => {
    new SqliteWorldStore(db).recordAttestation({
      nullifier: "nullifier-1",
      action: ACTION,
      tenantId: id,
      minAge: 18,
      credential: null,
      issuerSchemaId: null,
      verifiedAt: MS,
      expiresAtMin: null,
    });
    return stored("guardian_attestations", "tenant_id");
  },
  "guardian_waivers.redeemed_by": (id) => {
    const store = new SqliteWorldStore(db);
    store.createWaiver({ codeHash: "ab".repeat(32), note: "a made-up waiver", createdAt: MS });
    expect(store.redeemWaiver("ab".repeat(32), id, MS + 1)).toBeDefined();
    return stored("guardian_waivers", "redeemed_by");
  },
  "world_requests.tenant_id": (id) => {
    new SqliteWorldStore(db).createRequest({
      requestId: "request-1",
      tenantId: id,
      action: ACTION,
      createdAt: MS,
      expiresAt: MS + 300_000,
    });
    return stored("world_requests", "tenant_id");
  },
  "guardian_world_sessions.tenant_id": (id) => {
    recordHuman(new SqliteWorldStore(db), id, "nullifier-1", MS);
    expect(
      new SqliteGuardianWorldSessionRepository(db).record({
        nullifier: "nullifier-1",
        action: ACTION,
        tenantId: id,
        sessionId: "world-session-1",
        environment: "production",
        createdAt: SEC,
      }),
    ).toBe(true);
    return stored("guardian_world_sessions", "tenant_id");
  },
  "grant_presence_checks.tenant_id": (id) => {
    const body = legalBody(id);
    new SqliteGrantPresenceCheckRepository(db).open({
      checkId: randomUUID(),
      legalBodyId: body.legalBodyId,
      tenantId: acct(id),
      manifestHash: hex32("5"),
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: hex32("7"),
      nonce: hex32("1"),
      signal: hex32("9"),
      at: SEC,
    });
    return stored("grant_presence_checks", "tenant_id");
  },
  "api_keys.owner_tenant": (id) => {
    new SqliteApiKeyStore(db).mint(legacyCaller(id));
    return stored("api_keys", "owner_tenant");
  },
  "passkeys.owner_tenant": (id) => {
    new SqlitePasskeyStore(db).store(legacyCaller(id), {
      challenge: "Y2hhbGxlbmdl",
      attestation: {
        credentialId: "Y3JlZA",
        clientDataJson: "e30",
        attestationObject: "o2Nm",
        transports: ["internal"],
      },
    });
    return stored("passkeys", "owner_tenant");
  },
  "webauthn_challenges.owner_tenant": (id) => {
    new SqliteChallengeStore(db).issue(id, MS, 300_000);
    return stored("webauthn_challenges", "owner_tenant");
  },
  "link_codes.owner_tenant": (id) => {
    new SqliteLinkCodeStore(db).issue(legacyCaller(id), MS, 300_000);
    return stored("link_codes", "owner_tenant");
  },
  "tenant_first_seen.account_id": (id) => {
    new SqliteTenantFirstSeenRepository(db).recordFirstSeen(id, MS);
    // The column's name before the table's rebuild, and after it.
    const row = db.prepare("SELECT * FROM tenant_first_seen").get() as Record<string, unknown>;
    return row.account_id ?? row.address;
  },
  "email_outbox.subject_ref": (id) => {
    new SqliteEmailOutbox(db).enqueue({
      kind: "identity_link",
      subjectRef: id,
      idempotencyKey: "identity_link:one",
      to: "x@example.com",
      subject: "s",
      text: "t",
      html: "h",
    });
    return stored("email_outbox", "subject_ref");
  },
  "guardian_emails.tenant_id": (id) => {
    new SqliteGuardianEmailRepository(db).record(id, "guardian@example.test", SEC);
    return stored("guardian_emails", "tenant_id");
  },
  "guardian_residence_declarations.tenant_id": (id) => {
    declareResidence(
      new SqliteResidenceRepository(db),
      id,
      { country: "FRA" },
      { nullifier: null, at: MS },
    );
    return stored("guardian_residence_declarations", "tenant_id");
  },
  "guardian_residence_decisions.tenant_id": (id) => {
    const repo = new SqliteResidenceRepository(db);
    declareResidence(repo, id, { country: "FRA" }, { nullifier: null, at: MS });
    decideResidence(repo, id, "accepted", MS + 1);
    return stored("guardian_residence_decisions", "tenant_id");
  },
  "guardian_residence_exceptions.tenant_id": (id) => {
    recordException(new SqliteResidenceRepository(db), id, { country: "FRA" });
    return stored("guardian_residence_exceptions", "tenant_id");
  },
  "screenings.tenant_id": (id) => {
    new SqliteScreeningRepository(db).appendScreened({
      tenantId: id,
      kind: "wallet",
      key: id.toLowerCase(),
      moment: "door",
      provider: "sandbox",
      providerScope: null,
      result: "clear",
      matches: [],
      partial: false,
      environment: "production",
      at: MS,
    });
    return stored("screenings", "tenant_id");
  },
  "access_invites.account_id": (id) => {
    seedLegacyAccount(db, id, MS);
    const repo = new SqliteAccessInviteRepository(db);
    const codeHash = inviteCodeHash("code-example");
    repo.create({ codeHash, label: "pilot-a", operator: "op-a", osUser: "os-a", at: MS });
    repo.use(codeHash, acct(id), MS);
    return stored("access_invites", "account_id");
  },
  "founder_sign_ins.account_id": (id) => {
    founderSignIn(id);
    return stored("founder_sign_ins", "account_id");
  },
  "reserved_owner_wallets.account_id": (id) => {
    founderSignIn(id);
    new SqliteReservedOwnerWalletRepository(db).reserve({
      subOrganizationId: "org-example",
      keyIndex: 1,
      accountId: acct(id),
      wallet: getAddress(`0x${"9b".repeat(20)}`),
      at: MS,
    });
    return stored("reserved_owner_wallets", "account_id");
  },
  "recovery_kits.account_id": (id) => {
    recoveryKit(id);
    return stored("recovery_kits", "account_id");
  },
  "guardian_accounts.account_id": (id) => {
    const kitId = recoveryKit(id);
    new SqliteGuardianAccountRepository(db).plan({
      accountId: acct(id),
      companyId: null,
      chainId: CHAIN_ID,
      address: "0x000000000000000000000000000000000000acc7",
      owner: id,
      ownerKind: "sign_in_wallet",
      kitId,
      kitIndex: 0,
      kitAddress: KIT_ADDRESS,
      saltNonce: "7",
      plannedAt: MS,
    });
    return stored("guardian_accounts", "account_id");
  },
};

describe("each account column keeps the spelling its entry says", () => {
  test("every entry has a writer here, and every writer an entry", () => {
    expect(Object.keys(WRITERS).sort()).toEqual(ACCOUNT_TABLES.map(nameOf).sort());
  });

  test.each(ACCOUNT_TABLES.map((e) => [nameOf(e), e.spelling] as const))(
    "%s, written for a legacy id, reads back in the %s spelling",
    (name, spelling) => {
      const write = WRITERS[name];
      if (write === undefined) throw new Error(`no writer for ${name}`);
      expect(write(ID)).toBe(spelling === "session" ? ID : ID.toLowerCase());
    },
  );
});

// ── A new-style id, through each repository that held the account to an address's shape ──

describe("a new-style id: each repository that took only an address stores it as it is, and finds it", () => {
  const NEW = newAccountId();
  /** A wallet, the guardian of NEW's legal body: never the account id. */
  const WALLET = getAddress(`0x${"9a".repeat(20)}`);

  /** A ready customer company of NEW. */
  const companyOfNew = () =>
    openLegalBodyStores(db).companies.create({
      tenantId: NEW,
      status: "ready",
      provider: CUSTOMER_PROVIDER,
      environment: "sandbox",
      synthetic: true,
      nameOptions: [{ name: "Example Holdings LLC", entityTypeEnding: "", position: 1 }],
      businessPurpose: CUSTOMER_COMPANY_PLACEHOLDER,
      industryLabel: CUSTOMER_COMPANY_PLACEHOLDER,
      intakeSynthesized: false,
      purposeKind: "legal_body",
    });

  /**
   * A draft legal body of NEW, its guardian a wallet, written by plain SQL as `create` writes one:
   * `create` still reads the account as the guardian until the doors are rewritten.
   */
  function legalBodyOfNew(): string {
    const legalBodyId = `lb_${randomUUID()}`;
    db.prepare(
      `INSERT INTO legal_bodies
         (legal_body_id, public_id, tenant_id, company_id, chain_id, factory, guardian,
          amendment_delay)
       VALUES (?, ?, ?, ?, ?, ?, ?, 172800)`,
    ).run(legalBodyId, randomUUID(), NEW, companyOfNew(), CHAIN_ID, FACTORY, WALLET);
    return legalBodyId;
  }

  test("guardian_identity_checks", () => {
    const repo = new SqliteIdentityRepository(db);
    const check = recordIdentity(repo, NEW, { at: MS, expiresAt: MS + 365 * DAY_MS });
    expect(stored("guardian_identity_checks", "tenant_id")).toBe(NEW);
    expect(check.tenantId).toBe(NEW);
    expect(repo.latest(NEW)?.checkId).toBe(check.checkId);
    expect(repo.latestPassed(NEW)?.checkId).toBe(check.checkId);
    expect(repo.list(NEW).map((c) => c.checkId)).toEqual([check.checkId]);
  });

  test("identity_sessions", () => {
    const repo = new SqliteIdentitySessionRepository(db);
    repo.insert({
      sessionId: "0123456789abcdef0123456789abcdef",
      tenantId: NEW,
      nullifier: "0xnullifier",
      provider: "stripe",
      providerRef: "vs_example",
      environment: "sandbox",
      livemode: false,
      returnPath: "/legal-body",
      createdAt: MS,
      startedCheckId: 1,
      typedNames: {
        first: { ciphertext: Buffer.alloc(24, 1), iv: Buffer.alloc(12, 1) },
        last: { ciphertext: Buffer.alloc(24, 2), iv: Buffer.alloc(12, 2) },
        keyId: "k1",
      },
    });
    expect(stored("identity_sessions", "tenant_id")).toBe(NEW);
    expect(repo.openForTenant(NEW)?.tenantId).toBe(NEW);
    expect(repo.latestForTenant(NEW)?.sessionId).toBe("0123456789abcdef0123456789abcdef");
    expect(repo.countCreatedSince(NEW, MS)).toBe(1);
  });

  test("guardian_emails, a lower-case table: the new id as it is", () => {
    const repo = new SqliteGuardianEmailRepository(db);
    expect(repo.record(NEW, "guardian@example.test", SEC).written).toBe(true);
    expect(stored("guardian_emails", "tenant_id")).toBe(NEW);
    expect(repo.find(NEW)?.email).toBe("guardian@example.test");
  });

  test("the residence tables, lower-case: the new id as it is", () => {
    const repo = new SqliteResidenceRepository(db);
    declareResidence(repo, NEW, { country: "FRA" }, { nullifier: null, at: MS });
    decideResidence(repo, NEW, "accepted", MS + 1);
    recordException(repo, NEW, { country: "FRA" });
    expect(stored("guardian_residence_declarations", "tenant_id")).toBe(NEW);
    expect(stored("guardian_residence_decisions", "tenant_id")).toBe(NEW);
    expect(stored("guardian_residence_exceptions", "tenant_id")).toBe(NEW);
    expect(repo.declarations(NEW)).toHaveLength(1);
    expect(repo.decisions(NEW)).toHaveLength(1);
    expect(repo.countDeclaredSince(NEW, MS)).toBe(1);
  });

  test("tenant_first_seen", () => {
    const repo = new SqliteTenantFirstSeenRepository(db);
    expect(repo.recordFirstSeen(NEW, MS)).toBe(true);
    expect(stored("tenant_first_seen", "account_id")).toBe(NEW);
    expect(repo.find(NEW)).toEqual({ address: NEW, firstSeenAt: MS });
  });

  test("legal_bodies: found by its owner, listed and counted", () => {
    const repo = openLegalBodyStores(db).repo;
    const id = legalBodyOfNew();
    repo.recordEvent(id, "created", "system", null, null);
    expect(repo.findOwned(NEW, id)?.tenantId).toBe(NEW);
    expect(repo.listByTenant(NEW).map((b) => b.legalBodyId)).toEqual([id]);
    expect(repo.countOpenByTenant(NEW, Date.now())).toBe(1);
    expect(repo.countOrdersCreatedByTenant(NEW, Date.now() - 60_000)).toBe(1);
    expect(repo.countEventsByTenant(NEW, "created")).toBe(1);
  });

  test("grant_presence_checks", () => {
    const repo = new SqliteGrantPresenceCheckRepository(db);
    const checkId = randomUUID();
    const check = repo.open({
      checkId,
      legalBodyId: legalBodyOfNew(),
      tenantId: NEW,
      manifestHash: hex32("5"),
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: hex32("7"),
      nonce: hex32("1"),
      signal: hex32("9"),
      at: SEC,
    });
    expect(check.tenantId).toBe(NEW);
    expect(stored("grant_presence_checks", "tenant_id")).toBe(NEW);
    expect(repo.find(checkId)?.tenantId).toBe(NEW);
  });

  test("company_declarations", () => {
    const { declarations } = openLegalBodyStores(db);
    const companyId = companyOfNew();
    const statementDigest = keccak256(toHex(`digest:${companyId}`));
    declarations.insert({
      companyId,
      tenantId: NEW,
      humanNullifier: `nullifier-${companyId}`,
      declarantName: "Novi Sandbox Declarant",
      declarantTitle: "Manager",
      statementText: "An invented statement, written for a test.",
      statementHash: keccak256(toHex(`statement:${companyId}`)),
      statementDigest,
      signature: "0x01",
      companyName: "Example Holdings LLC",
      jurisdiction: "WY",
      filingNumber: "TEST-0001",
      wordingVersion: "2026-10-draft-1",
      chainId: CHAIN_ID,
      factory: FACTORY,
      issuedAt: SEC,
      synthetic: true,
    });
    expect(stored("company_declarations", "tenant_id")).toBe(NEW);
    expect(declarations.findByDigest(NEW, statementDigest)?.tenantId).toBe(NEW);
  });
});
