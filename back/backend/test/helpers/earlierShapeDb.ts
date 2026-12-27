import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { openDatabase } from "../../src/persistence/db";

/**
 * THE SCHEMAS OF THREE EARLIER BUILDS, and rows of every kind each could hold; and the schema of
 * this build, kept for the builds after it.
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
 */
export const EARLIER_SHAPES = ["fd12acea", "c51924dd", "6470356c"] as const;
export type EarlierShape = (typeof EARLIER_SHAPES)[number];
/** The schema this build's `migrate` makes, as `dump-schema.mts` wrote it. */
export const THIS_BUILD_SHAPE = "part-1a" as const;
/** A shape the fixtures hold: an earlier build's, or this build's. */
export type SchemaShape = EarlierShape | typeof THIS_BUILD_SHAPE;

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
  /** A's customer company, which stands behind its three legal bodies and holds its payments. */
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
 * Every value is fixed: two runs write the same rows. Account ids are kept as each table keeps
 * them: checksummed where the table keeps the session's spelling, lower case where it keeps lower
 * case. Every address is a placeholder and no fixture holds a readable name.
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
