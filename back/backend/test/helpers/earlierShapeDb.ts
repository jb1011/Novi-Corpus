import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { openDatabase } from "../../src/persistence/db";

/** The schema of a database with history, at `fd12acea`. */
export const BOX_SHAPE = "fd12acea-box" as const;

/**
 * THE SCHEMAS OF THREE EARLIER BUILDS AND OF A DATABASE WITH HISTORY, and rows of every kind each
 * could hold; and the schema of this build, kept for the builds after it.
 *
 * `test/fixtures/schema/at-<commit>.sql` is what `migrate` of that commit made in an empty
 * database (`scripts/dump-schema.mts`, run on the commit's own source): every `sql` of
 * `sqlite_master` in rowid order, then its `meta` rows. They are frozen. They must never be "kept
 * in sync" with `db.ts`: a migration is tested against the shape a deployment of that build holds,
 * not against one the code under test reconstructs.
 *
 *  - `fd12acea`: main, with the World ID exception list and no presence check.
 *  - `c51924dd`: the legal-body branch (the adoption's chain columns and the notice cursor, no
 *    exception list, no presence check).
 *  - `6470356c`: both merged, with the presence check: the base of this build.
 *
 * `part-1a` (`THIS_BUILD_SHAPE`) is this build's own schema: it is not one of `EARLIER_SHAPES`,
 * since this build's migrations do not start from it, and the seed has no rows of its shape.
 *
 * `fd12acea-box` (`BOX_SHAPE`), the last of `EARLIER_SHAPES`, is not a fresh database: it is the
 * schema of a database with history, read on 27 December 2026, with no row of it; its `meta` rows
 * are those of `at-fd12acea.sql`. That database ran `fd12acea` after the builds before it. Its
 * objects are those of `fd12acea` and two tables of Litestream, its backup service, and seven of
 * its tables (`OLDER_TABLES`) got their columns one build at a time, so their columns stand in
 * another order, or their stored text differs, from a fresh database's. Its file has the form
 * `dump-schema.mts` writes, tables first, then indexes, then table rules. The seed fits it, and
 * writes on it the rows it writes on `fd12acea`.
 */
export const EARLIER_SHAPES = ["fd12acea", "c51924dd", "6470356c", BOX_SHAPE] as const;
export type EarlierShape = (typeof EARLIER_SHAPES)[number];
/** The schema this build's `migrate` makes, as `dump-schema.mts` wrote it. */
export const THIS_BUILD_SHAPE = "part-1a" as const;
/** The first build with all seven older tables, older than those above; the seed does not fit. */
export const OLDER_THAN_THE_FIXTURES = "4bb56601" as const;
/** A shape the fixtures hold: an earlier build's or that of a database with history
 *  (`EARLIER_SHAPES`), this build's, or one older than those (`OLDER_THAN_THE_FIXTURES`). */
export type SchemaShape = EarlierShape | typeof THIS_BUILD_SHAPE | typeof OLDER_THAN_THE_FIXTURES;

/**
 * The seven older tables, in the order the steps that bring them to their definitions run: a
 * database with history may hold each in another layout than a fresh database's.
 */
export const OLDER_TABLES = [
  "companies",
  "formation_parties",
  "formation_payments",
  "entities",
  "documents",
  "jobs",
  "world_usage",
] as const;
export type OlderTable = (typeof OLDER_TABLES)[number];

/** The file of a shape's schema, as `dump-schema.mts` wrote it. */
export function earlierShapeSql(shape: SchemaShape): string {
  return readFileSync(new URL(`../fixtures/schema/at-${shape}.sql`, import.meta.url), "utf8");
}

/**
 * SQLite makes `sqlite_sequence` itself, with the first AUTOINCREMENT table, and refuses a
 * statement that creates it: the file's line for it is left out, and the table comes back where it
 * stood, right after that first table.
 */
const SQLITE_SEQUENCE = "CREATE TABLE sqlite_sequence(name,seq);\n";

/**
 * An in-memory database holding exactly the schema and the `meta` rows of `shape`, opened as the
 * deployment opens its file (`openDatabase`: foreign keys on).
 */
export function earlierShapeDb(shape: SchemaShape): Database.Database {
  const sql = earlierShapeSql(shape);
  const at = sql.indexOf(SQLITE_SEQUENCE);
  if (at === -1 || sql.indexOf(SQLITE_SEQUENCE, at + 1) !== -1)
    throw new Error(`earlierShapeDb: at-${shape}.sql does not create sqlite_sequence exactly once`);
  const db = openDatabase(":memory:");
  try {
    db.exec(sql.slice(0, at) + sql.slice(at + SQLITE_SEQUENCE.length));
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

// ── The seed ──────────────────────────────────────────────────────────────────────────────────

/** An address from its last hex digits, checksummed. */
const address = (tail: string): Address => getAddress(`0x${tail.padStart(40, "0")}`);
/** `0x` and `bytes` bytes of lower-case hex, every byte `byte`. */
const hexOf = (byte: string, bytes: number): `0x${string}` => `0x${byte.repeat(bytes)}`;
/** A UUID-shaped id, fixed so that every run writes the same rows. */
const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** One account: its id in the spelling of the tables that keep the session's (checksummed), and
 *  in the spelling of those that keep lower case. */
export interface SeededAccount {
  session: Address;
  lower: string;
}
const account = (tail: string): SeededAccount => {
  const session = address(tail);
  return { session, lower: session.toLowerCase() };
};

/** The seed's clock: unix seconds and milliseconds of every time it writes (2026-09-21). */
export const SEED_SECONDS = 1_790_000_000;
export const SEED_MS = SEED_SECONDS * 1000;

/** Arc testnet, and the factory every legal body of the seed was ordered on. */
export const SEED_CHAIN_ID = 5_042_002;
export const SEED_FACTORY = address("fac1");
/** The World ID action of the guardian's verification. */
export const SEED_WORLD_ACTION = "guardian-verification";

/**
 * The row numbers of the rows the seed writes into one of the seven older tables, beside those it
 * writes for the rest of its list: `empty`, with every column that may be empty left empty and
 * every column with a default left to it; `set`, with every column given; and `afterGap`, written
 * after `gap`, a row deleted once `afterGap` stood, so that the table's row numbers leave a gap.
 * Every row is A's or no account's: `entities` and `jobs` keep A as their owner on each, `empty`
 * included, so every row of a table that holds an account id names A.
 */
export interface OlderRows {
  empty: number;
  set: number;
  gap: number;
  afterGap: number;
}

/**
 * What `seedEarlierShape` wrote: the ids of its rows, the accounts and wallets they belong to,
 * the rows it inserted per table, and the items of its list the shape has no table for.
 */
export interface SeededShape {
  /** A holds rows of every kind; B a first sign-in row only; C an API key, a passkey and a link
   *  code only. */
  accounts: { A: SeededAccount; B: SeededAccount; C: SeededAccount };
  /** E: an exception list row and the human record the command wrote for it (where the shape has
   *  the list). F: an access list row only (invited, never signed in). */
  wallets: { E: SeededAccount; F: SeededAccount };
  /** A's customer company, which stands behind its three legal bodies and holds the two payments
   *  of `payments`. */
  company: string;
  legalBodies: { draft: string; linked: string; abandoned: string };
  /** The linked body's frozen agreement, as its adoption, its publication and its presence check
   *  name it. */
  manifestHash: string;
  /** Grant 1 narrowed from version 1 to 2; grant 2 revoked at version 1. */
  grants: { narrowed: { number: 1; versions: [1, 2] }; revoked: { number: 2; version: 1 } };
  /** The pot notes of the linked body, in their order: declared, removed, declared. */
  potNotes: { act: "declared" | "removed"; address: Address; declaredAt: number }[];
  /** `quoted` has no payer; `settled` was paid by A's wallet. */
  payments: { quoted: string; settled: string };
  entity: string;
  job: string;
  /** The rows of the seven older tables, per table in the order of `OLDER_TABLES`, by row number
   *  (`OlderRows`). */
  older: Readonly<Record<OlderTable, OlderRows>>;
  /** The ids of the three older companies the seed keeps, by the row each is (the deleted one has
   *  none). */
  olderCompanyIds: { empty: string; set: string; afterGap: string };
  /** The formation party whose SSN is sealed, and the 64 bytes of its ciphertext. */
  sealedParty: { partyId: string; ssnCiphertext: Buffer };
  /** Each credential's id, with the plain key or code a test presents. */
  apiKeys: { A: { id: string; key: string }; C: { id: string; key: string } };
  passkeys: { A: string; C: string };
  linkCodes: { A: string; C: string };
  /** A's World ID row; E's human record (its nullifier is the list entry's reference), or null
   *  where the shape has no exception list. */
  worldNullifiers: { A: string; E: string | null };
  /** A's passed and used presence check, or null where the shape has none. */
  presenceCheck: string | null;
  identityCheck: number;
  screenings: { walletClear: number; companyNameHit: number };
  /** The rows inserted, per table. */
  rows: Readonly<Record<string, number>>;
  /** The items of the list this shape has no table for, so the seed left them out. */
  omitted: readonly string[];
}

/**
 * ROWS OF EVERY KIND AN EARLIER BUILD COULD HOLD, written with plain SQL in one transaction, only
 * into tables and columns the database has: a column it lacks stops the seed rather than being
 * skipped. A legal body is walked through its states by the updates its triggers allow (born
 * `draft`, frozen, reserved, deployed, linked; another abandoned), each move with its event.
 * Every value the seed gives is fixed, so two runs write the same values; a column the seed leaves
 * to its default time (`CURRENT_TIMESTAMP`) reads the clock, so two runs at another second differ
 * in that column. Account ids are kept as each table keeps them: checksummed where the table keeps
 * the session's spelling, lower case where it keeps lower case. Every address is a placeholder and
 * no fixture holds a readable name. Each of the seven older tables (`OLDER_TABLES`) gets the rows
 * `OlderRows` names, with a deleted row between two of them; `events` and `job_events` get rows
 * that point at their entities and jobs.
 */
export function seedEarlierShape(db: Database.Database): SeededShape {
  const tables = new Set(
    (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((t) => t.name),
  );
  const columns = new Map<string, Set<string>>();
  const rows: Record<string, number> = {};
  const columnsOf = (table: string): Set<string> => {
    let found = columns.get(table);
    if (found === undefined) {
      found = new Set(
        (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map(
          (c) => c.name,
        ),
      );
      columns.set(table, found);
    }
    return found;
  };
  const insert = (table: string, row: Record<string, unknown>): number => {
    if (!tables.has(table)) throw new Error(`seedEarlierShape: this shape has no table ${table}`);
    const keys = Object.keys(row);
    const missing = keys.filter((k) => !columnsOf(table).has(k));
    if (missing.length > 0)
      throw new Error(`seedEarlierShape: ${table} has no column ${missing.join(", ")}`);
    const info = db
      .prepare(
        `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map((k) => `@${k}`).join(", ")})`,
      )
      .run(row);
    rows[table] = (rows[table] ?? 0) + 1;
    return Number(info.lastInsertRowid);
  };
  /** An update that must change exactly one row. */
  const update = (sql: string, params: Record<string, unknown>): void => {
    const changes = db.prepare(sql).run(params).changes;
    if (changes !== 1) throw new Error(`seedEarlierShape: ${changes} rows changed by ${sql}`);
  };
  /** A delete of one row by its number, taken off the table's count. */
  const remove = (table: string, rowid: number): void => {
    const changes = db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(rowid).changes;
    if (changes !== 1) throw new Error(`seedEarlierShape: ${changes} rows deleted from ${table}`);
    rows[table] = (rows[table] ?? 0) - 1;
  };
  /** The rows of one older table (`OlderRows`): the row to delete is written before `afterGap` and
   *  deleted after it, so that `afterGap` keeps the number after the gap. */
  const olderRowsOf = (
    table: OlderTable,
    written: Record<"empty" | "set" | "gap" | "afterGap", Record<string, unknown>>,
  ): OlderRows => {
    const empty = insert(table, written.empty);
    const set = insert(table, written.set);
    const gap = insert(table, written.gap);
    const afterGap = insert(table, written.afterGap);
    remove(table, gap);
    return { empty, set, gap, afterGap };
  };
  const event = (legalBodyId: string, kind: string, detail: unknown = null, tx?: string) =>
    insert("legal_body_events", {
      legal_body_id: legalBodyId,
      kind,
      actor: kind === "agreement_adopted" ? "tenant" : "system",
      tx_hash: tx ?? null,
      detail: detail === null ? null : JSON.stringify(detail),
    });

  const A = account("a1");
  const B = account("b1");
  const C = account("c1");
  const E = account("e1");
  const F = account("f1");
  const S = SEED_SECONDS;
  const MS = SEED_MS;
  const omitted: string[] = [];
  const hasExceptionList = tables.has("world_id_exceptions");
  const hasPresenceChecks = tables.has("grant_presence_checks");
  if (!hasExceptionList)
    omitted.push("wallet E: no world_id_exceptions, so neither its entry nor its human record");
  if (!hasPresenceChecks)
    omitted.push("A's passed and used presence check: no grant_presence_checks");

  const company = uuid(0xc0a1);
  const lb = {
    draft: `lb_${uuid(0x1b01)}`,
    linked: `lb_${uuid(0x1b02)}`,
    abandoned: `lb_${uuid(0x1b03)}`,
  };
  const manifestHash = hexOf("3a", 32);
  const worldNullifierA = hexOf("9a", 32);
  const exceptionReference = `exception:${"e1".repeat(32)}`;
  const payments = { quoted: uuid(0xfa01), settled: uuid(0xfa02) };
  const entity = "entity-seed-a";
  const job = "job-seed-a";
  const apiKeys = {
    A: { id: uuid(0xa001), key: `mcp_${"a".repeat(43)}` },
    C: { id: uuid(0xc001), key: `mcp_${"c".repeat(43)}` },
  };
  const passkeys = { A: uuid(0xa002), C: uuid(0xc002) };
  const linkCodes = { A: "A".repeat(43), C: "C".repeat(43) };
  const presenceCheck = hasPresenceChecks ? uuid(0x9c01) : null;
  const grantDigest = { g1v1: hexOf("11", 32), g1v2: hexOf("12", 32), g2v1: hexOf("21", 32) };
  const potNotes: SeededShape["potNotes"] = [
    { act: "declared", address: address("9071"), declaredAt: S + 600 },
    { act: "removed", address: address("9071"), declaredAt: S + 700 },
    { act: "declared", address: address("9072"), declaredAt: S + 800 },
  ];
  let identityCheck = 0;
  const screenings = { walletClear: 0, companyNameHit: 0 };
  /** A time as SQLite's `CURRENT_TIMESTAMP` writes it, from unix seconds. */
  const sqliteTime = (seconds: number): string =>
    new Date(seconds * 1000).toISOString().slice(0, 19).replace("T", " ");
  const olderCompanies = {
    empty: uuid(0xc0a2),
    set: uuid(0xc0a3),
    gap: uuid(0xc0a4),
    afterGap: uuid(0xc0a5),
  };
  const olderEntities = {
    empty: "entity-seed-empty",
    set: "entity-seed-set",
    gap: "entity-seed-gap",
    afterGap: "entity-seed-after-gap",
  };
  const olderJobs = {
    empty: "job-seed-empty",
    set: "job-seed-set",
    gap: "job-seed-gap",
    afterGap: "job-seed-after-gap",
  };
  const sealedPartyId = "party-seed-set";
  // 64 bytes that read as random and are the same on every run: two SHA-256 digests.
  const ssnCiphertext = Buffer.concat([
    createHash("sha256").update("seed ssn ciphertext 1").digest(),
    createHash("sha256").update("seed ssn ciphertext 2").digest(),
  ]);
  const ssnIv = Buffer.from(createHash("sha256").update("seed ssn iv").digest().subarray(0, 12));
  const names = (name: string) =>
    JSON.stringify([{ name, entityTypeEnding: "DAO LLC", position: 1 }]);
  /** Each older table's rows, written one table at a time in the transaction. */
  const older = {} as Record<OlderTable, OlderRows>;

  db.transaction(() => {
    // ── Sign-ins and invitations ──
    insert("tenant_first_seen", { address: A.session, first_seen_at: MS });
    insert("tenant_first_seen", { address: B.session, first_seen_at: MS + 1000 });
    for (const [who, label] of [
      [A, "account a"],
      [F, "invited f"],
    ] as const)
      insert("access_list", {
        address: who.session,
        label,
        added_at: MS - 60_000,
        added_by: "seed",
        added_os_user: "seed",
      });

    // ── Credentials: A's and C's ──
    for (const [who, key, passkey, code] of [
      [A, apiKeys.A, passkeys.A, linkCodes.A],
      [C, apiKeys.C, passkeys.C, linkCodes.C],
    ] as const) {
      insert("api_keys", {
        id: key.id,
        owner_tenant: who.session,
        hash: sha256(key.key),
        label: "seed key",
        created_at: MS + 2000,
        capability: "spend",
      });
      insert("passkeys", {
        id: passkey,
        owner_tenant: who.session,
        name: "seed passkey",
        challenge: "c2VlZC1jaGFsbGVuZ2U",
        attestation: JSON.stringify({ credentialId: "c2VlZA", publicKey: "c2VlZA" }),
        created_at: MS + 3000,
      });
      insert("link_codes", {
        code,
        owner_tenant: who.session,
        issued_at: MS + 4000,
        expires_at: MS + 4000 + 600_000,
      });
    }

    // ── A's World ID row, its email, its identity record and its residence ──
    insert("guardian_verifications", {
      nullifier: worldNullifierA,
      action: SEED_WORLD_ACTION,
      tenant_id: A.session,
      issuer_schema_id: 1,
      credential: "proof_of_human",
      environment: "production",
      verified_at: MS + 5000,
      expires_at_min: null,
    });
    insert("guardian_emails", {
      tenant_id: A.lower,
      email: "guardian-a@example.com",
      version: 1,
      recorded_at: S + 6,
    });
    identityCheck = insert("guardian_identity_checks", {
      nullifier: worldNullifierA,
      tenant_id: A.session,
      provider: "stripe",
      provider_ref: "vs_seed_a",
      status: "passed",
      started_at: MS + 7000,
      completed_at: MS + 8000,
      expires_at: MS + 8000 + 365 * 86_400_000,
      name_first_ciphertext: Buffer.alloc(24, 0x01),
      name_first_iv: Buffer.alloc(12, 0x02),
      name_last_ciphertext: Buffer.alloc(24, 0x03),
      name_last_iv: Buffer.alloc(12, 0x04),
      name_full_ciphertext: Buffer.alloc(40, 0x05),
      name_full_iv: Buffer.alloc(12, 0x06),
      name_key_id: "seed-key-1",
      name_hmac: "ab".repeat(32),
      document_country: "FRA",
      document_type: "passport",
      document_expired: 0,
      liveness: "passed",
      watchlist: "clear",
      environment: "sandbox",
      synthetic: 1,
    });
    insert("guardian_residence_declarations", {
      tenant_id: A.lower,
      nullifier: worldNullifierA,
      country: "FRA",
      region: null,
      served: 1,
      wording_version: "residence-v1",
      environment: "sandbox",
      declared_at: MS + 9000,
    });

    // ── A's customer company and its declaration ──
    insert("companies", {
      company_id: company,
      tenant_id: A.session,
      status: "ready",
      provider: "customer",
      environment: "sandbox",
      synthetic: 1,
      name_options: JSON.stringify([
        { name: "Seed Customer", entityTypeEnding: "DAO LLC", position: 1 },
      ]),
      business_purpose: "Any lawful purpose",
      industry_label: "Software",
      intake_synthesized: 0,
      legal_name_filed: "Seed Customer DAO LLC",
      filed_at: S - 86_400,
      filing_number: "2026-001234567",
      purpose_kind: "legal_body",
    });
    insert("company_declarations", {
      company_id: company,
      tenant_id: A.session,
      human_nullifier: worldNullifierA,
      declarant_name: "Seed Declarant",
      declarant_title: "Member",
      statement_text: "I declare that the company stands behind its legal bodies.",
      statement_hash: hexOf("d1", 32),
      statement_digest: hexOf("d2", 32),
      signature: hexOf("d3", 65),
      company_name: "Seed Customer DAO LLC",
      jurisdiction: "WY",
      filing_number: "2026-001234567",
      filing_key: "2026001234567",
      wording_version: "declaration-v1",
      chain_id: SEED_CHAIN_ID,
      factory: SEED_FACTORY,
      issued_at: S + 10,
      synthetic: 1,
    });

    // ── A's screenings: a clear wallet, and a company-name hit with its sealed name ──
    screenings.walletClear = insert("screenings", {
      act: "screened",
      tenant_id: A.lower,
      subject_kind: "wallet",
      subject_key: A.lower,
      moment: "door",
      provider: "sandbox",
      result: "clear",
      environment: "sandbox",
      at: MS + 11_000,
    });
    screenings.companyNameHit = insert("screenings", {
      act: "screened",
      tenant_id: A.lower,
      subject_kind: "company_name",
      subject_key: sha256("seed customer"),
      moment: "door",
      provider: "sandbox",
      result: "hit",
      matches: JSON.stringify([{ id: "seed-match-1", score: 0.9 }]),
      environment: "sandbox",
      at: MS + 12_000,
    });
    insert("screening_names", {
      screening_id: screenings.companyNameHit,
      ciphertext: Buffer.alloc(29, 0x07),
      iv: Buffer.alloc(12, 0x08),
      key_id: "seed-key-1",
      sealed_at: MS + 12_000,
    });

    // ── A's three legal bodies ──
    const born = (legalBodyId: string, n: number) => {
      insert("legal_bodies", {
        legal_body_id: legalBodyId,
        public_id: uuid(0x9b00 + n),
        tenant_id: A.session,
        company_id: company,
        chain_id: SEED_CHAIN_ID,
        factory: SEED_FACTORY,
        guardian: A.session,
        amendment_delay: 172_800,
      });
      event(legalBodyId, "created");
    };
    born(lb.draft, 1);
    born(lb.linked, 2);
    born(lb.abandoned, 3);

    update(
      "UPDATE legal_bodies SET binding_state = 'abandoned' WHERE legal_body_id = @id AND binding_state = 'draft'",
      { id: lb.abandoned },
    );
    event(lb.abandoned, "abandoned", { reason: "seed" });

    // The linked body: its agreement frozen and adopted, its link accepted, deployed, linked.
    update(
      `UPDATE legal_bodies SET oa_manifest_hash = @hash, oa_manifest_version = 1
        WHERE legal_body_id = @id AND binding_state = 'draft'`,
      { id: lb.linked, hash: manifestHash },
    );
    event(lb.linked, "agreement_frozen", { manifestHash, version: 1 });
    insert("agreement_adoptions", {
      legal_body_id: lb.linked,
      manifest_hash: manifestHash,
      text_id: "minimal-novi-charter",
      text_version: "draft-6",
      guardian: A.session,
      issued_at: S + 100,
      // 65 bytes: r, s and v of a wallet's signature.
      signature: hexOf("5a", 65),
      digest: hexOf("5d", 32),
      adopted_at: S + 110,
      statement: "I adopt this agreement for the legal body.",
      guardian_notice_version: "notice-v1",
    });
    event(lb.linked, "agreement_adopted", { digest: hexOf("5d", 32) });
    update(
      `UPDATE legal_bodies
          SET agent_id = '7', identity_owner = @owner, link_digest = @digest,
              link_deadline = @deadline, link_signature = @signature, body_address = @body,
              next_binding_check_at = @check_at, binding_check_interval_ms = 60000,
              binding_state = 'reserved'
        WHERE legal_body_id = @id AND binding_state = 'draft'`,
      {
        id: lb.linked,
        owner: address("0a91"),
        digest: hexOf("4d", 32),
        deadline: S + 3600,
        signature: hexOf("4e", 65),
        body: address("b0d1"),
        check_at: MS + 200_000,
      },
    );
    event(lb.linked, "link_accepted", { agentId: "7" });
    const createTx = hexOf("c7", 32);
    update(
      "UPDATE legal_bodies SET create_tx_hash = @tx WHERE legal_body_id = @id AND binding_state = 'reserved'",
      { id: lb.linked, tx: createTx },
    );
    event(lb.linked, "deploy_submitted", null, createTx);
    update(
      `UPDATE legal_bodies SET deployed_at = @at, binding_state = 'deployed'
        WHERE legal_body_id = @id AND binding_state = 'reserved'`,
      { id: lb.linked, at: S + 300 },
    );
    event(lb.linked, "deployed", null, createTx);
    update(
      `UPDATE legal_bodies SET binding_state = 'linked', pointer_seen_at = @at
        WHERE legal_body_id = @id AND binding_state = 'deployed'`,
      { id: lb.linked, at: S + 400 },
    );
    event(lb.linked, "linked");

    // ── What stands on the linked body ──
    insert("charter_publications", {
      legal_body_id: lb.linked,
      manifest_hash: manifestHash,
      published_at: S + 120,
    });
    for (const [number, version, digest] of [
      [1, 1, grantDigest.g1v1],
      [1, 2, grantDigest.g1v2],
      [2, 1, grantDigest.g2v1],
    ] as const)
      insert("charter_grants", {
        legal_body_id: lb.linked,
        grant_number: number,
        grant_version: version,
        canonical: JSON.stringify({ grant: number, version, may: ["pay"] }),
        digest,
        wording: "grant-v1",
      });
    const change = (
      number: number,
      kind: "narrowed" | "revoked",
      from: string,
      to: string | null,
      at: number,
    ) =>
      insert("charter_grant_changes", {
        legal_body_id: lb.linked,
        grant_number: number,
        from_version: 1,
        kind,
        from_digest: from,
        to_digest: to,
        guardian: A.lower,
        issued_at: at,
        signature: hexOf(kind === "narrowed" ? "6a" : "6b", 65),
        signed_digest: hexOf(kind === "narrowed" ? "6c" : "6d", 32),
        statement: `I ${kind === "narrowed" ? "narrow" : "revoke"} this grant.`,
        changed_at: at + 5,
      });
    change(1, "narrowed", grantDigest.g1v1, grantDigest.g1v2, S + 500);
    change(2, "revoked", grantDigest.g2v1, null, S + 510);
    insert("grant_notice_links", {
      token_hash: "7e".repeat(32),
      legal_body_id: lb.linked,
      kind: "narrowed",
      grant_number: 1,
      grant_version: 1,
      created_at: S + 505,
      expires_at: S + 505 + 30 * 86_400,
    });
    insert("treasury_declarations", {
      legal_body_id: lb.linked,
      address: address("7ea1"),
      provider: "circle",
      declared_at: S + 550,
    });
    for (const note of potNotes)
      insert(
        "pot_declarations",
        note.act === "declared"
          ? {
              legal_body_id: lb.linked,
              act: "declared",
              address: note.address,
              salt_nonce: String(note.declaredAt),
              birth_agent_wallet: address("a9e1"),
              birth_ceiling_units: "1000000",
              declaration_version: "pot-v1",
              declared_at: note.declaredAt,
            }
          : {
              legal_body_id: lb.linked,
              act: "removed",
              address: note.address,
              declared_at: note.declaredAt,
            },
      );
    insert("statement_log", {
      legal_body_id: lb.linked,
      chain_id: SEED_CHAIN_ID,
      factory: SEED_FACTORY,
      agent_id: "7",
      agent_wallet: address("a9e1"),
      attestor: address("a77e"),
      standing: "active",
      claims_hash: hexOf("cc", 32),
      observed_at_block: 1000,
      issued_at: S + 900,
      evidence: JSON.stringify({ block: 1000 }),
    });
    insert("statement_reads", {
      legal_body_id: lb.linked,
      day: "2026-09-21",
      caller_kind: "owner",
      caller_day_hash: hexOf("5e", 32),
      first_read_at: MS + 910_000,
    });
    if (presenceCheck !== null) {
      insert("grant_presence_checks", {
        check_id: presenceCheck,
        legal_body_id: lb.linked,
        tenant_id: A.session,
        manifest_hash: manifestHash,
        grant_number: 1,
        grant_version: 2,
        grant_digest: grantDigest.g1v2,
        nonce: hexOf("0c", 32),
        signal: hexOf("51", 32),
        status: "pending",
        created_at: S + 1000,
        expires_at: S + 1300,
      });
      update(
        `UPDATE grant_presence_checks
            SET status = 'passed', session_nullifier = '1234567890', credential = 'proof_of_human',
                world_environment = 'production', passed_at = @at
          WHERE check_id = @id AND status = 'pending'`,
        { id: presenceCheck, at: S + 1010 },
      );
      update(
        "UPDATE grant_presence_checks SET used_at = @at WHERE check_id = @id AND status = 'passed'",
        { id: presenceCheck, at: S + 1020 },
      );
    }

    // ── A's payments, on its company: a quote nobody has paid, and a settled one ──
    insert("formation_payments", {
      payment_id: payments.settled,
      company_id: company,
      product: "formation",
      status: "settled",
      amount_usdc: "199000000",
      nonce: hexOf("f2", 32),
      valid_before: S + 3600,
      ttl_at: MS + 3_000_000,
      quoted_block: 900,
      pay_to: address("9a70"),
      payer_address: A.session,
      signature: hexOf("f3", 65),
      tx_hash: hexOf("f4", 32),
      broadcast_count: 1,
    });
    insert("formation_payments", {
      payment_id: payments.quoted,
      company_id: company,
      product: "maintenance_year",
      status: "quoted",
      amount_usdc: "99000000",
      nonce: hexOf("f1", 32),
      valid_before: S + 7200,
      ttl_at: MS + 6_600_000,
      quoted_block: 950,
      pay_to: address("9a70"),
    });

    // ── A's entity of the full product, and its job ──
    insert("entities", {
      idempotency_key: entity,
      name: "seed-agent",
      status: "created",
      manager: address("3a9a"),
      guardian: A.session,
      owner_tenant_id: A.session,
      amendment_delay: "172800",
      ein: "00-0000000",
      formation_date: S,
    });
    insert("jobs", {
      job_key: job,
      entity_key: entity,
      owner_tenant_id: A.session,
      status: "pending",
      client_address: address("c11e"),
      evaluator_address: address("e7a1"),
      provider_address: address("9e0d"),
      budget_amount: "1000000",
      description: "seed job",
    });

    // ── The seven older tables: in each, a row with every optional column empty, one with every
    // column set, and one after a deleted row. A's, or no account's. ──
    older.companies = olderRowsOf("companies", {
      empty: {
        company_id: olderCompanies.empty,
        tenant_id: A.session,
        status: "draft",
        provider: "doola",
        environment: "sandbox",
        name_options: names("Seed Draft"),
        business_purpose: "Any lawful purpose",
        industry_label: "Software",
      },
      set: {
        company_id: olderCompanies.set,
        tenant_id: A.session,
        status: "ready",
        provider: "doola",
        environment: "sandbox",
        synthetic: 1,
        name_options: names("Seed Formed"),
        business_purpose: "Any lawful purpose",
        industry_label: "Software",
        intake_synthesized: 1,
        legal_name_filed: "Seed Formed DAO LLC",
        filed_at: S - 43_200,
        filing_number: "2026-001234568",
        ein: "00-0000001",
        created_at: sqliteTime(S - 86_400),
        updated_at: sqliteTime(S - 43_200),
        purpose_kind: "agent",
      },
      gap: {
        company_id: olderCompanies.gap,
        tenant_id: A.session,
        status: "draft",
        provider: "doola",
        environment: "sandbox",
        name_options: names("Seed Deleted"),
        business_purpose: "Any lawful purpose",
        industry_label: "Software",
      },
      afterGap: {
        company_id: olderCompanies.afterGap,
        tenant_id: A.session,
        status: "abandoned",
        provider: "doola",
        environment: "sandbox",
        synthetic: 1,
        name_options: names("Seed Abandoned"),
        business_purpose: "Any lawful purpose",
        industry_label: "Software",
        created_at: sqliteTime(S - 3600),
        updated_at: sqliteTime(S - 1800),
        purpose_kind: "legal_body",
      },
    });

    older.entities = olderRowsOf("entities", {
      empty: {
        idempotency_key: olderEntities.empty,
        name: "seed-agent-empty",
        status: "pending",
        manager: address("3a9b"),
        guardian: A.session,
        owner_tenant_id: A.session,
        amendment_delay: "172800",
        ein: "00-0000000",
        formation_date: S,
      },
      set: {
        idempotency_key: olderEntities.set,
        name: "seed-agent-set",
        status: "funded",
        manager: address("3a9c"),
        guardian: A.session,
        operator: address("0e91"),
        turnkey_sub_org_id: "suborg-seed",
        turnkey_wallet_id: "wallet-seed",
        owner_tenant_id: A.session,
        error: "seed: an earlier step failed once",
        spec_json: JSON.stringify({ name: "seed-agent-set" }),
        amendment_delay: "172800",
        ein: "00-0000001",
        formation_date: S - 86_400,
        oa_hash: hexOf("0a", 32),
        metadata_uri: "ipfs://seed-agent-set",
        doc_path: "documents/seed-agent-set",
        treasury_config: JSON.stringify({ perTxCap: "1000000" }),
        agent_id: "8",
        proxy: address("9a0c"),
        treasury: address("7ea2"),
        create_tx_hash: hexOf("e3", 32),
        bind_tx_hash: hexOf("e4", 32),
        fund_tx_hash: hexOf("e5", 32),
        created_at: sqliteTime(S - 86_400),
        updated_at: sqliteTime(S - 43_200),
        per_tx_cap: "1000000",
        trust_policy: JSON.stringify({ level: "seed" }),
        root_passkey_id: uuid(0xa003),
        wallet_provider: "circle",
        circle_wallet_set_id: "wallet-set-seed",
        circle_operator_wallet_id: "operator-wallet-seed",
        circle_pocket_wallet_id: "pocket-wallet-seed",
        pocket_address: address("90c1"),
        previous_operator: address("0e90"),
        operator_rotated_at: MS - 3_600_000,
        public_id: uuid(0x9e01),
        formation_provider: "doola",
        formation_environment: "sandbox",
        ein_real: "00-0000002",
        formation_filed_at: S - 43_200,
        formation_filing_number: "2026-001234568",
        oa_manifest_version: 1,
        oa_manifest_anchored_hash: hexOf("0b", 32),
        oa_manifest_pending_hash: hexOf("0d", 32),
        oa_amendment_executable_at: S + 172_800,
        oa_manifest_pending_version: 2,
        hedera_account_id: "0.0.1234",
        hedera_agent_public_key: `302a300506032b6570032100${"a1".repeat(32)}`,
        hedera_guardian_public_key: `302a300506032b6570032100${"a2".repeat(32)}`,
        hedera_linked_at: MS - 1_800_000,
        hedera_agent_id: "hedera-seed-agent",
        hedera_register_tx: "0.0.1234@1790000000.000000000",
        uaid: "uaid:seed-agent-set",
        scheduled_policy_json: JSON.stringify({ every: "day" }),
        company_id: olderCompanies.set,
      },
      gap: {
        idempotency_key: olderEntities.gap,
        name: "seed-agent-deleted",
        status: "pending",
        manager: address("3a9d"),
        guardian: A.session,
        owner_tenant_id: A.session,
        amendment_delay: "172800",
        ein: "00-0000000",
        formation_date: S,
      },
      afterGap: {
        idempotency_key: olderEntities.afterGap,
        name: "seed-agent-after-gap",
        status: "failed",
        manager: address("3a9e"),
        guardian: A.session,
        owner_tenant_id: A.session,
        error: "seed: provisioning failed",
        amendment_delay: "172800",
        ein: "00-0000000",
        formation_date: S,
        company_id: olderCompanies.empty,
      },
    });
    insert("events", {
      idempotency_key: olderEntities.set,
      step: "create",
      status: "done",
      tx_hash: hexOf("e3", 32),
      detail: JSON.stringify({ agentId: "8" }),
    });
    insert("events", {
      idempotency_key: olderEntities.empty,
      step: "provision",
      status: "pending",
    });

    older.jobs = olderRowsOf("jobs", {
      empty: {
        job_key: olderJobs.empty,
        entity_key: olderEntities.empty,
        owner_tenant_id: A.session,
        status: "pending",
        client_address: address("c11e"),
        evaluator_address: address("e7a1"),
        provider_address: address("9e0d"),
        budget_amount: "0",
        description: "seed job, every optional column empty",
      },
      set: {
        job_key: olderJobs.set,
        job_id: "42",
        entity_key: olderEntities.set,
        owner_tenant_id: A.session,
        status: "completed",
        client_address: address("c11e"),
        evaluator_address: address("e7a1"),
        provider_address: address("9e0d"),
        budget_amount: "2500000",
        description: "seed job, every column set",
        deliverable_hash: hexOf("de", 32),
        deliverable_path: "deliverables/seed-job-set",
        create_tx_hash: hexOf("d1", 32),
        fund_tx_hash: hexOf("d2", 32),
        submit_tx_hash: hexOf("d3", 32),
        complete_tx_hash: hexOf("d4", 32),
        sweep_tx_hash: hexOf("d5", 32),
        reputation_tx_hash: hexOf("d6", 32),
        error: "seed: a submit was retried",
        created_at: sqliteTime(S - 7200),
        updated_at: sqliteTime(S - 3600),
        refund_tx_hash: hexOf("d7", 32),
        escrow_state: "released",
      },
      gap: {
        job_key: olderJobs.gap,
        entity_key: olderEntities.set,
        owner_tenant_id: A.session,
        status: "pending",
        client_address: address("c11e"),
        evaluator_address: address("e7a1"),
        provider_address: address("9e0d"),
        budget_amount: "1000000",
        description: "seed job, deleted",
      },
      afterGap: {
        job_key: olderJobs.afterGap,
        entity_key: olderEntities.afterGap,
        owner_tenant_id: A.session,
        status: "failed",
        client_address: address("c11e"),
        evaluator_address: address("e7a1"),
        provider_address: address("9e0d"),
        budget_amount: "1000000",
        description: "seed job, after the gap",
        error: "seed: the entity failed",
      },
    });
    insert("job_events", {
      job_key: olderJobs.set,
      step: "complete",
      status: "done",
      tx_hash: hexOf("d4", 32),
      detail: JSON.stringify({ jobId: "42" }),
    });
    insert("job_events", { job_key: olderJobs.empty, step: "create", status: "pending" });

    older.formation_parties = olderRowsOf("formation_parties", {
      empty: { party_id: "party-seed-empty", tenant_id: A.session },
      set: {
        party_id: sealedPartyId,
        entity_key: olderEntities.set,
        tenant_id: A.session,
        legal_first_name: "Seed",
        legal_last_name: "Party",
        email: "party-a@example.com",
        phone: "+10000000000",
        line1: "1 Seed Street",
        line2: "Unit 1",
        city: "Seedville",
        region: "WY",
        postal_code: "00000",
        country: "USA",
        synthetic: 1,
        created_at: sqliteTime(S - 86_400),
        deleted_at: sqliteTime(S - 600),
        company_id: olderCompanies.set,
        ssn_ciphertext: ssnCiphertext,
        ssn_iv: ssnIv,
        ssn_key_id: "seed-key-1",
        ssn_deleted_at: sqliteTime(S - 600),
        ssn_captured_at: sqliteTime(S - 80_000),
        ssn_erased_reason: "terminal",
        marketing_consent_at: MS - 80_000_000,
      },
      gap: { party_id: "party-seed-gap", tenant_id: A.session },
      afterGap: {
        party_id: "party-seed-after-gap",
        tenant_id: A.session,
        company_id: olderCompanies.empty,
        country: "FRA",
        created_at: sqliteTime(S - 3600),
      },
    });

    older.formation_payments = olderRowsOf("formation_payments", {
      empty: {
        payment_id: uuid(0xfa03),
        company_id: olderCompanies.empty,
        status: "expired",
        amount_usdc: "199000000",
        nonce: hexOf("f5", 32),
        valid_before: S - 3600,
      },
      set: {
        payment_id: uuid(0xfa04),
        company_id: olderCompanies.set,
        product: "formation",
        status: "refunded",
        amount_usdc: "199000000",
        nonce: hexOf("f6", 32),
        valid_before: S - 82_800,
        ttl_at: MS - 82_800_000,
        quoted_block: 800,
        pay_to: address("9a70"),
        payer_address: A.session,
        signature: hexOf("f7", 65),
        raw_tx: Buffer.from(hexOf("f8", 120).slice(2), "hex"),
        tx_hash: hexOf("f9", 32),
        broadcast_count: 2,
        last_nonce: 3,
        last_max_fee: "2000000000",
        last_priority_fee: "1000000",
        attempt: 1,
        refund_tx_hash: hexOf("fb", 32),
        created_at: sqliteTime(S - 86_000),
        updated_at: sqliteTime(S - 40_000),
      },
      gap: {
        payment_id: uuid(0xfa05),
        company_id: olderCompanies.empty,
        status: "failed",
        amount_usdc: "199000000",
        nonce: hexOf("fc", 32),
        valid_before: S - 1800,
      },
      afterGap: {
        payment_id: uuid(0xfa06),
        company_id: olderCompanies.empty,
        product: "maintenance_year",
        status: "expired",
        amount_usdc: "99000000",
        nonce: hexOf("fd", 32),
        valid_before: S - 600,
        quoted_block: 850,
        pay_to: address("9a70"),
      },
    });

    older.documents = olderRowsOf("documents", {
      empty: { id: "doc-seed-empty", path: "documents/seed-empty" },
      set: {
        id: "doc-seed-set",
        oa_hash: hexOf("0a", 32),
        path: "documents/seed-set.pdf",
        created_at: sqliteTime(S - 40_000),
        entity_key: olderEntities.set,
        doc_type: "articles_of_organization",
        sha256: sha256("seed document"),
        content_type: "application/pdf",
        size: 2048,
        provider_doc_id: "provider-doc-1",
        source: "customer",
        expires_at: MS + 30 * 86_400_000,
        bytes_deleted_at: MS + 31 * 86_400_000,
        company_id: olderCompanies.set,
      },
      gap: { id: "doc-seed-gap", path: "documents/seed-gap" },
      afterGap: {
        id: "doc-seed-after-gap",
        path: "documents/seed-after-gap.pdf",
        doc_type: "ein_letter",
        provider_doc_id: "provider-doc-2",
        company_id: olderCompanies.set,
      },
    });

    older.world_usage = olderRowsOf("world_usage", {
      empty: { human_id: hexOf("4a", 32), resource: "onboard", updated_at: MS },
      set: {
        human_id: hexOf("4b", 32),
        resource: "formation",
        used: 3,
        paid_attempts: 1,
        updated_at: MS + 1000,
      },
      gap: { human_id: hexOf("4c", 32), resource: "onboard", updated_at: MS + 2000 },
      afterGap: { human_id: hexOf("4d", 32), resource: "onboard", used: 1, updated_at: MS + 3000 },
    });

    // ── E: the exception list's entry and the human record the command wrote for it ──
    if (hasExceptionList) {
      insert("guardian_verifications", {
        nullifier: exceptionReference,
        action: SEED_WORLD_ACTION,
        tenant_id: E.session,
        issuer_schema_id: null,
        credential: "novi_exception",
        environment: "sandbox",
        verified_at: MS + 20_000,
        expires_at_min: null,
      });
      insert("world_id_exceptions", {
        address: E.session,
        reference: exceptionReference,
        environment: "sandbox",
        label: "exception e",
        reason: "seed: admitted without World ID",
        added_at: MS + 20_000,
        added_by: "seed",
        added_os_user: "seed",
      });
      insert("world_id_exception_changes", {
        address: E.session,
        act: "added",
        at: MS + 20_000,
        by: "seed",
        os_user: "seed",
        label: "exception e",
        reason: "seed: admitted without World ID",
        environment: "sandbox",
      });
    }
  }).immediate();
  for (const table of OLDER_TABLES)
    if (older[table] === undefined) throw new Error(`seedEarlierShape: no rows of ${table}`);

  return {
    accounts: { A, B, C },
    wallets: { E, F },
    company,
    legalBodies: lb,
    manifestHash,
    grants: { narrowed: { number: 1, versions: [1, 2] }, revoked: { number: 2, version: 1 } },
    potNotes,
    payments,
    entity,
    job,
    older: Object.fromEntries(OLDER_TABLES.map((table) => [table, older[table]])) as Record<
      OlderTable,
      OlderRows
    >,
    olderCompanyIds: {
      empty: olderCompanies.empty,
      set: olderCompanies.set,
      afterGap: olderCompanies.afterGap,
    },
    sealedParty: { partyId: sealedPartyId, ssnCiphertext },
    apiKeys,
    passkeys,
    linkCodes,
    worldNullifiers: { A: worldNullifierA, E: hasExceptionList ? exceptionReference : null },
    presenceCheck,
    identityCheck,
    screenings,
    rows,
    omitted,
  };
}
