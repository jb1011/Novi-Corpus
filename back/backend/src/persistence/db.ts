import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { type Address, getAddress, isAddress } from "viem";
import { legacyAccountIdOf } from "../accounts/accountId";
import { ACCOUNT_TABLES, accountRowsWhere } from "../accounts/accountTables";
import { DEFAULT_DESCRIPTION, DEFAULT_INDUSTRY, companyNameOptions } from "../formation/intake";
import { opsLog } from "../observability/opsLog";
import { OUTBOX_KINDS } from "./emailOutboxRepository";
import { normalizeSchemaSql } from "./schemaSql";
import { type TableRebuildSpec, definedFor, rebuildTable, storedAs } from "./tableRebuild";
import { EXCEPTION_CREDENTIAL } from "./worldStore";

/** Kept here for the modules and tests that import it from this file; it lives in `schemaSql.ts`. */
export { normalizeSchemaSql };

/** Open (and create dirs for) a SQLite db. Use ":memory:" in tests. */
export function openDatabase(path: string): Database.Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  // WAL + NORMAL is the documented safe pairing: fsync happens on WAL checkpoints instead of
  // EVERY commit (the untuned default is FULL — ~2.5 ms of blocked event loop per write on the
  // prod box). Power loss can roll back the last commit but can NOT corrupt the DB; every row we
  // write is re-derivable or retryable (sagas resume, idempotency claims release, caches rebuild),
  // so a lost final commit is acceptable. Do not raise to FULL without re-measuring the pay path.
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  // How long a write waits for another connection's write lock before SQLITE_BUSY. Every process
  // that opens the file through here (the API, its scheduler, operator commands) gets this wait.
  // The payments authority and the live agent runner open it with `new Database` and get the
  // driver's default, also 5000 ms. Set here rather than left to that default because every
  // repository's IMMEDIATE transaction relies on this wait to succeed instead of failing at once.
  // Do not lower it without re-reading those transactions.
  db.pragma("busy_timeout = 5000");
  // A deleted row and a value set to NULL are overwritten with zeros in the file: what the product
  // erases (a sealed name, the names of an identity record, an SSN) leaves no bytes in a free page.
  // Per connection, so it is set here for every process that opens the file through this function.
  // It writes more only when a page is freed whole. If a write path slows, `FAST` adds no write
  // and still zeroes a value that fits in its row's page.
  db.pragma("secure_delete = ON");
  return db;
}

/**
 * One table's definition: its statements joined, in the order a fresh database makes them, the
 * table's one CREATE TABLE first, then each index and each table rule. `migrate` runs each
 * statement at its own place, from the same entry (see `OLDER_TABLE_DDL`).
 */
function tableDefinition(statements: Readonly<Record<string, string>>): string {
  return Object.values(statements).join("\n");
}

/**
 * The PII table (design §3/§5), extracted as a constant because the migration below REBUILDS it.
 *
 * PR 1 keyed it by `entity_key` — but PII is collected BEFORE an entity exists: the wizard (and
 * an MCP caller) posts a legal identity, gets a `partyId` back, and passes that to onboard, where
 * the party is bound to the entity the claim mints. So the key is the partyId, the entity_key is
 * nullable-and-unique (one party per entity, bound exactly once), and the row carries the tenant
 * that owns it — ownership has to be answerable before there is an entity to answer it from.
 *
 * `region` is nullable because most countries have no state/province (US region = 2-letter
 * state); `deleted_at` is the erasure marker for parties that never reached a filing (H7).
 *
 * Its indexes are made apart from the table, after the rebuild guard and the guarded ADD COLUMNs in
 * `migrate`: on a pre-existing database the table still has PR 1's shape when the CREATE-TABLE
 * block runs, and indexing a `tenant_id` that does not exist yet fails the whole migration.
 */
const FORMATION_PARTIES_STATEMENTS = {
  table: `
    CREATE TABLE IF NOT EXISTS formation_parties (
      party_id   TEXT PRIMARY KEY,
      entity_key TEXT UNIQUE,      -- NULL until the party is bound to an entity at onboard
      tenant_id  TEXT NOT NULL,
      -- The PII columns are NULLABLE, and that is the point: ERASURE (§3, audit H7) sets every
      -- one of them to NULL and stamps deleted_at, keeping only the handle, the owner and the
      -- dates so the erasure itself stays auditable. A NOT NULL here would force the sweeper to
      -- overwrite personal data with a sentinel string instead of removing it — "erased" has to
      -- mean the column holds nothing, not that it holds something else.
      legal_first_name TEXT, legal_last_name TEXT,
      email TEXT, phone TEXT,
      line1 TEXT, line2 TEXT, city TEXT,
      region TEXT,
      postal_code TEXT, country TEXT,   -- ISO-3
      -- A clearly-labeled sandbox fixture rather than a real natural person (§3, audit H7).
      synthetic INTEGER NOT NULL DEFAULT 0,
      -- The COMPANY this identity was spent on (2026-08-26 §2). A party row is SINGLE-USE: once
      -- bound it is never reusable, and a second company needs a second row with its own intake,
      -- its own SSN capture and its own erasure clocks. UNIQUE lives in an index rather than
      -- inline, because ALTER TABLE ADD COLUMN cannot add a UNIQUE constraint and both the fresh
      -- and the upgraded database must end up with the same keys.
      company_id TEXT,
      -- SSN (2026-08-26 §4): AES-256-GCM ciphertext, its 12-byte IV, and the key id so a
      -- PREVIOUS key is SELECTED rather than trial-decrypted. Written by A2; the columns exist
      -- now so the erasure statement below is complete from the day the first one is written.
      ssn_ciphertext BLOB, ssn_iv BLOB, ssn_key_id TEXT, ssn_deleted_at TEXT,
      -- WHEN the SSN was captured, which is what the 7-day clock actually runs from (§4.6a).
      -- NOT the company's created_at: the §4.7 edit-and-retry captures a NEW number onto a
      -- company that may be days old, and a clock keyed to the company would erase it on the
      -- next sweep — deleting, within minutes, a number a caller had just been asked for.
      ssn_captured_at TEXT,
      -- WHY this row holds no SSN: provider_persisted | terminal | ttl | intake_reopened. It is
      -- written by every erase path, and it is read by code rather than only by an operator: a
      -- filing that finds the SSN gone needs to know what took it.
      ssn_erased_reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT,
      -- When the guardian consented to marketing email, in unix milliseconds; NULL = no consent.
      -- Written at intake on a production door only, never edited, cleared by the erasure.
      marketing_consent_at INTEGER
    );`,
  idx_formation_parties_tenant:
    "CREATE INDEX IF NOT EXISTS idx_formation_parties_tenant ON formation_parties(tenant_id);",
  // Single-use, enforced by the database. SQLite treats NULLs as distinct in a UNIQUE index, so
  // every unbound party still coexists happily.
  idx_formation_parties_company: `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_formation_parties_company
    ON formation_parties(company_id);`,
  // The RETENTION SWEEP's index, and PARTIAL on purpose (§4.6a).
  //
  // listSsnRetention asks "which parties still hold an SSN?", and the answer is a handful at any
  // moment — exactly the companies between an intake and a provider_ref — inside a table that
  // grows forever and whose rows keep their PII columns NULL for the rest of their lives. A full
  // index over company_id would carry every one of those dead rows; the WHERE clause makes the
  // index hold only the live ones, so the sweep's cost tracks the work outstanding rather than
  // the history.
  idx_formation_parties_ssn_held: `
  CREATE INDEX IF NOT EXISTS idx_formation_parties_ssn_held
    ON formation_parties(company_id) WHERE ssn_ciphertext IS NOT NULL;`,
} as const;
const FORMATION_PARTIES_DDL = tableDefinition(FORMATION_PARTIES_STATEMENTS);

/**
 * The sub-saga rows, extracted as a constant because the 2026-08-26 migration REBUILDS the table
 * (SQLite cannot alter a primary key).
 *
 * `facts_updated_at` is the column the anchor gate reads, and it is separate from `updated_at`
 * for one measured reason: `persistPollBackoff` bumps `updated_at` on EVERY poll, so an
 * `await_ein` row waiting four to six weeks for the IRS made its entity re-read and re-hash its
 * manifest on every single tick of those six weeks. Only a transition that changes state, the
 * provider ref or the fact detail moves this one.
 */
const FORMATION_REQUESTS_DDL = `
    CREATE TABLE IF NOT EXISTS formation_requests (
      company_id   TEXT NOT NULL,
      step         TEXT NOT NULL CHECK (step IN
                   ('create_provider','await_filing','fetch_documents','await_ein')),
      state        TEXT NOT NULL CHECK (state IN
                   ('pending','submitted','confirmed','failed','abandoned')),
      attempt      INTEGER NOT NULL DEFAULT 0,
      provider_ref TEXT,
      detail       TEXT,          -- JSON: filingNumber, ein, doc ids…
      error        TEXT,
      -- Epoch ms the sweeper may next POLL this step. A MIRROR of detail.nextPollAt, and it is a
      -- column for exactly one reason: "which rows are due?" has to be a question the database
      -- answers. Reading every open company's detail blob to find out means the poll cost grows
      -- with the number of formations ever opened rather than with the number actually due.
      next_poll_at INTEGER,
      created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      facts_updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (company_id, step)
    );
`;

/**
 * COMPANIES — the home of everything doola-related (design 2026-08-26 §2).
 *
 * Entities attach to a company MANY-TO-ONE, which is why the filing's facts live here and not on
 * `entities`: a company can be filed, and have its documents fetched, before any agent attaches
 * to it, and ten agents can share one filing afterwards.
 *
 * `status` carries ONLY the dimension the company itself owns. "Paying" is derived from
 * `formation_payments` (`hasLivePayment`) and filing progress is derived from
 * `formation_requests` (`deriveFormationStatus`), so a refund, an expired quote or a late filing
 * needs no second write here and nothing can drift.
 */
const COMPANIES_STATEMENTS = {
  table: `
    CREATE TABLE IF NOT EXISTS companies (
      company_id  TEXT PRIMARY KEY,
      tenant_id   TEXT NOT NULL,
      status      TEXT NOT NULL CHECK (status IN ('draft','ready','abandoned')),
      -- The pin, exactly as an entity carried it: a mainnet flip must never route an in-flight
      -- sandbox company at the production host, and an attached entity copies BOTH halves from
      -- this row rather than from config.
      provider    TEXT NOT NULL,
      environment TEXT NOT NULL CHECK (environment IN ('sandbox','production')),
      -- A labeled sandbox fixture rather than a real natural person. Written from the
      -- DEPLOYMENT's own setting, never from caller input.
      synthetic   INTEGER NOT NULL DEFAULT 0,
      -- JSON, ONE canonical shape: [{name, entityTypeEnding, position}] (formation/intake.ts).
      name_options    TEXT NOT NULL,
      business_purpose TEXT NOT NULL,
      -- The doola INDUSTRY LABEL. There is no code column because doola deprecated naicsCode and
      -- nothing would ever write or read one.
      industry_label  TEXT NOT NULL,
      -- Row-level marker for intake that was DERIVED (the migration, the A1 shim) rather than
      -- typed by a human. Deliberately not a key inside name_options, which keeps ONE shape.
      intake_synthesized INTEGER NOT NULL DEFAULT 0,
      -- The name the STATE accepted, and only ever OUR candidate string that doola's reported
      -- name matched (§5) — never doola free text, which the manifest would then hash on-chain.
      legal_name_filed TEXT,
      -- The legal facts, moved here from the entity: unix SECONDS, the state's filing number,
      -- and the real EIN once the IRS issues one.
      filed_at       INTEGER,
      filing_number  TEXT,
      ein            TEXT,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      -- What the company is FOR: 'agent' stands behind agents of the full product, 'legal_body'
      -- behind a legal body and never behind an agent. Written by its creator and never changed.
      -- LAST, because a database created before it gets it from the guarded ALTER in migrate(),
      -- which appends: the fresh and the upgraded table then list the same columns in one order.
      purpose_kind TEXT NOT NULL DEFAULT 'agent' CHECK (purpose_kind IN ('agent', 'legal_body'))
    );`,
  // (tenant_id, created_at DESC) because listByTenant -- the reuse picker's ordering contract,
  // shared by GET /companies and MCP list_companies -- reads exactly that, and the old
  // (tenant_id, status) left it sorting every page in memory. countChargeableByTenant still
  // narrows on the leading column. RENAMED rather than redefined, because
  // CREATE INDEX IF NOT EXISTS will not redefine an index that already exists under the same
  // name; the old name is dropped by dropRetiredIndexes below.
  idx_companies_tenant_created: `
    CREATE INDEX IF NOT EXISTS idx_companies_tenant_created
      ON companies(tenant_id, created_at DESC);`,
} as const;
const COMPANIES_DDL = tableDefinition(COMPANIES_STATEMENTS);

/**
 * The shape CHECKs the DDL below repeats, as SQL over one column. Each accepts only TEXT whose
 * byte length equals its character length: `length()` stops at the first NUL, and GLOB and
 * `substr` read a BLOB as text, so without those two terms a BLOB, or a value with an embedded
 * NUL, could pass as a second spelling of a value that is already stored.
 */
const sqlIsAddress = (column: string) =>
  `typeof(${column}) = 'text' AND length(CAST(${column} AS BLOB)) = 42 AND length(${column}) = 42
      AND substr(${column}, 1, 2) = '0x' AND substr(${column}, 3) NOT GLOB '*[^0-9a-fA-F]*'`;
/**
 * An account id (`src/accounts/accountId.ts`) in either of its two shapes: an address, 42
 * characters, `0x` and 40 hex digits in any letter case (a legacy id, which some tables keep in
 * lower case); or a new id, 37 characters, `acct_` and 32 lower-case hex digits.
 */
const sqlIsAccountId = (column: string) =>
  `typeof(${column}) = 'text' AND length(CAST(${column} AS BLOB)) = length(${column})
      AND ((length(${column}) = 42 AND substr(${column}, 1, 2) = '0x'
            AND substr(${column}, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(${column}) = 37 AND substr(${column}, 1, 5) = 'acct_'
            AND substr(${column}, 6) NOT GLOB '*[^0-9a-f]*'))`;
/** `0x` and 64 lower-case hex digits: one spelling per hash, so stored hashes compare as text. */
const sqlIsHash = (column: string) =>
  `typeof(${column}) = 'text' AND length(CAST(${column} AS BLOB)) = 66 AND length(${column}) = 66
      AND substr(${column}, 1, 2) = '0x' AND substr(${column}, 3) NOT GLOB '*[^0-9a-f]*'`;
/** An address that is not the zero one. */
const sqlIsWallet = (column: string) =>
  `${sqlIsAddress(column)}
      AND lower(${column}) <> '0x0000000000000000000000000000000000000000'`;
/** One of our own ids: `prefix` and 32 lower-case hex digits. */
const sqlIsNamed = (column: string, prefix: string) =>
  `typeof(${column}) = 'text' AND length(CAST(${column} AS BLOB)) = ${prefix.length + 32}
      AND length(${column}) = ${prefix.length + 32} AND substr(${column}, 1, ${prefix.length}) = '${prefix}'
      AND substr(${column}, ${prefix.length + 1}) NOT GLOB '*[^0-9a-f]*'`;
/** Unix SECONDS. The upper bound is far in the future and refuses a value in milliseconds. */
const sqlIsSeconds = (column: string) =>
  `typeof(${column}) = 'integer' AND ${column} BETWEEN 1 AND 99999999999`;

/**
 * Legal bodies for identities their customers own (one row per body order), and their append-only
 * event log. Kept apart from `entities` on purpose: a legal body has no treasury, no operator, no
 * custody and no onboarding saga, so no existing agent query can ever mistake one for an agent.
 *
 * The tables enforce their own invariants rather than trusting callers. The foreign keys below
 * hold on a connection with foreign keys on, and foreign keys are on for every connection the
 * application opens.
 *  - The tenant is an account id (`src/accounts/accountId.ts`), of either of its two shapes, and a
 *    body can only be created under a company of that same tenant (checked on INSERT, by a
 *    trigger; a company that does not exist is refused by the foreign key). The guardian is the
 *    wallet the order was placed with, an address, kept apart from the account: an account's id is
 *    never read as its wallet. Both are written once, with the row.
 *  - The amendment delay is within the factory contract's bounds, 48 hours to 30 days inclusive.
 *  - Every number column holds an integer: anything else (a fraction, text such as 'v1', a BLOB)
 *    is refused rather than stored as REAL or TEXT. A chain id is positive.
 *  - A legal body id is `lb_` and 36 characters, a public id 36 characters, both TEXT with no
 *    hidden bytes.
 *  - An agentId has one spelling: TEXT with no hidden bytes, decimal digits only, no leading zero
 *    except '0' itself, at most 78 digits (the width of a uint256). The agentId indexes compare
 *    full bytes and storage class, so '042', a BLOB '42' or '42' followed by a NUL would otherwise
 *    each be a second order, or a second linked body, for agent 42.
 *  - An address (the guardian, the factory, the identity owner, the body) is TEXT with no hidden
 *    bytes: `0x`, then exactly 40 hex digits. A body address is never the zero address, nor the
 *    row's own factory, in any casing.
 *  - A hash (the agreement hash, the link digest, the deploy transaction hash) is `0x` and 64
 *    LOWER-CASE hex digits, so a stored hash has one spelling and compares as text. The link
 *    signature is `0x` and zero or more whole bytes of lower-case hex: it may be empty, `0x`, since
 *    a contract owner can approve the link digest on chain and sign nothing.
 *  - The agreement hash and its version are set together or not at all, and the version is at
 *    least 1.
 *  - Every time column has one unit:
 *      - `amendment_delay` is a duration in SECONDS;
 *      - `link_deadline`, `deployed_at` and `pointer_seen_at` are unix SECONDS, the unit of a
 *        block timestamp, between 1 and 99999999999 (a value in milliseconds does not fit);
 *      - `next_binding_check_at` is unix MILLISECONDS, zero or more, and
 *        `binding_check_interval_ms` a positive duration in MILLISECONDS, the units of the process
 *        clock that schedules the checks. They are set together or not at all. No range can tell
 *        a time in seconds apart here, so the unit is the caller's to mind;
 *      - `created_at` and `updated_at`, here and in the event log, are UTC text as SQLite's
 *        CURRENT_TIMESTAMP writes it (`YYYY-MM-DD HH:MM:SS`).
 *  - `deployed_at` is set only by the deploy: no `draft`, `reserved`, `lapsed` or `abandoned` row
 *    holds one. The deploy facts are write-once, so a row that held one early could never be
 *    deployed.
 *  - A deploy hash needs a reservation: no `draft` or `abandoned` row holds a `create_tx_hash`.
 *    A sighting of the pointer needs a link: only a `linked`, `broken` or `superseded` row holds a
 *    `pointer_seen_at`.
 *  - Rows are born `draft`, and an INSERT never lands on an existing row, whether it names that
 *    row's id, its public id or its rowid (a trigger). That is what stops `REPLACE INTO` from
 *    rewriting a body wholesale: REPLACE deletes the old row and inserts a new one, and no UPDATE
 *    guard would ever see it.
 *  - Each group of facts is write-once from the step that sets it (a trigger): the identity
 *    fields, the rowid and `created_at` from the INSERT, the agreement (hash and version) from the
 *    freeze, the link fields from the reservation, the deploy facts (deployed_at and
 *    create_tx_hash) from the deploy. So no UPDATE can re-point a reservation at another agent,
 *    owner or agreement, or a deployed body at another creating transaction.
 *  - binding_state only moves along the legal transitions (a trigger), and a NULL target is
 *    refused too: `UPDATE OR REPLACE` would otherwise quietly turn it into the column default,
 *    `draft`, which no transition reaches.
 *  - A `draft` holds no link fields, so it can never squat on an agentId or a body address, and
 *    neither does an `abandoned` row, which is a draft closed for good. Every other state requires
 *    every link field and a frozen agreement; `deployed`, `linked`, `broken` and `superseded`
 *    require the deploy facts, and `linked` a sighting of the pointer (CHECKs).
 *  - `superseded` is not final: the chain decides which body an identity's owner names, and a
 *    body that was set aside can be named again, so `superseded` may return to `linked`. The
 *    final states are `lapsed` and `abandoned`.
 *  - Per chain, factory and agentId: at most one order on its way (`reserved` or `deployed`), and
 *    at most one `linked` body (two partial unique indexes). So a replacement can be ordered while
 *    a body is linked, and a row under an old factory never blocks the identity under a new one.
 *    There is no state for a dissolved body: it reads `broken`, with the reason in its event.
 *  - At most one row per body address per chain, whatever its casing (a unique index on its
 *    lower-case form).
 *  - A rowid is positive (a CHECK). The insert guard relies on it: for an automatic rowid SQLite
 *    shows a BEFORE INSERT trigger a placeholder (-1), which must never match a stored row.
 *  - No DELETE removes a legal body (a trigger), and the event log's foreign key holds in place
 *    every body that has an event. The repository writes each body together with its `created`
 *    event.
 *  - The event log is append-only: no UPDATE, no DELETE, no INSERT over an existing event id, and
 *    every event id is positive (a CHECK), which that last guard relies on. An event id written
 *    out by hand is at most the next one (a trigger), so ids stay in order and one row cannot use
 *    up the ids that remain.
 *
 * Scope. These guards hold, on a connection with foreign keys on, for every write the application
 * makes, and for plain INSERT, UPDATE and DELETE statements from anyone else. They are not a
 * defence against someone with direct write access to the database file.
 *
 * A database that already ran this DDL takes an edit to it through `applyLegalBodySchema`, which
 * goes by the schema version: see `LEGAL_BODIES_SCHEMA_VERSION`, which is raised with every edit
 * to this constant.
 *
 * `create_tx_hash` is deliberately NOT write-once while the row is `reserved`: a deploy whose
 * first transaction never lands is re-sent with a new nonce, and so a new hash. Every submission
 * is kept in the event log, so overwriting the column loses nothing. Once the body is deployed,
 * the hash of the transaction that created it is a fact, and it locks together with
 * `deployed_at`.
 */
export const LEGAL_BODIES_DDL = `
  CREATE TABLE IF NOT EXISTS legal_bodies (
    legal_body_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(legal_body_id) = 'text'
      AND length(CAST(legal_body_id AS BLOB)) = 39 AND length(legal_body_id) = 39
      AND substr(legal_body_id, 1, 3) = 'lb_'),
    public_id TEXT NOT NULL UNIQUE CHECK (typeof(public_id) = 'text'
      AND length(CAST(public_id AS BLOB)) = 36 AND length(public_id) = 36),
    tenant_id TEXT NOT NULL CHECK (${sqlIsAccountId("tenant_id")}),
    company_id TEXT NOT NULL REFERENCES companies(company_id),
    chain_id INTEGER NOT NULL CHECK (typeof(chain_id) = 'integer' AND chain_id > 0),
    factory TEXT NOT NULL CHECK (${sqlIsAddress("factory")}),
    guardian TEXT NOT NULL CHECK (${sqlIsAddress("guardian")}),
    amendment_delay INTEGER NOT NULL CHECK (typeof(amendment_delay) = 'integer')
      CHECK (amendment_delay BETWEEN 172800 AND 2592000),
    oa_manifest_hash TEXT CHECK (oa_manifest_hash IS NULL OR (${sqlIsHash("oa_manifest_hash")})),
    oa_manifest_version INTEGER CHECK (oa_manifest_version IS NULL
      OR (typeof(oa_manifest_version) = 'integer' AND oa_manifest_version >= 1)),
    agent_id TEXT CHECK (agent_id IS NULL OR (typeof(agent_id) = 'text'
      AND length(CAST(agent_id AS BLOB)) = length(agent_id) AND length(agent_id) BETWEEN 1 AND 78
      AND agent_id NOT GLOB '*[^0-9]*' AND (agent_id = '0' OR substr(agent_id, 1, 1) != '0'))),
    identity_owner TEXT CHECK (identity_owner IS NULL OR (${sqlIsAddress("identity_owner")})),
    link_digest TEXT CHECK (link_digest IS NULL OR (${sqlIsHash("link_digest")})),
    link_deadline INTEGER CHECK (link_deadline IS NULL OR (${sqlIsSeconds("link_deadline")})),
    link_signature TEXT CHECK (link_signature IS NULL OR (typeof(link_signature) = 'text'
      AND length(CAST(link_signature AS BLOB)) = length(link_signature)
      AND length(link_signature) >= 2 AND length(link_signature) % 2 = 0
      AND substr(link_signature, 1, 2) = '0x' AND substr(link_signature, 3) NOT GLOB '*[^0-9a-f]*')),
    body_address TEXT CHECK (body_address IS NULL OR (${sqlIsAddress("body_address")})),
    create_tx_hash TEXT CHECK (create_tx_hash IS NULL OR (${sqlIsHash("create_tx_hash")})),
    deployed_at INTEGER CHECK (deployed_at IS NULL OR (${sqlIsSeconds("deployed_at")})),
    binding_state TEXT NOT NULL DEFAULT 'draft'
      CHECK (binding_state IN ('draft','reserved','deployed','linked','broken','lapsed','superseded',
                               'abandoned')),
    pointer_seen_at INTEGER CHECK (pointer_seen_at IS NULL OR (${sqlIsSeconds("pointer_seen_at")})),
    next_binding_check_at INTEGER CHECK (next_binding_check_at IS NULL
      OR (typeof(next_binding_check_at) = 'integer' AND next_binding_check_at >= 0)),
    binding_check_interval_ms INTEGER CHECK (binding_check_interval_ms IS NULL
      OR (typeof(binding_check_interval_ms) = 'integer' AND binding_check_interval_ms > 0)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (rowid > 0),
    CHECK ((oa_manifest_hash IS NULL) = (oa_manifest_version IS NULL)),
    CHECK ((next_binding_check_at IS NULL) = (binding_check_interval_ms IS NULL)),
    CHECK (body_address IS NULL
      OR (lower(body_address) != '0x0000000000000000000000000000000000000000'
          AND lower(body_address) != lower(factory))),
    CHECK (binding_state NOT IN ('draft','abandoned') OR (agent_id IS NULL AND identity_owner IS NULL
      AND link_digest IS NULL AND link_deadline IS NULL AND link_signature IS NULL
      AND body_address IS NULL)),
    CHECK (binding_state IN ('draft','abandoned') OR (
      agent_id IS NOT NULL AND identity_owner IS NOT NULL AND link_digest IS NOT NULL
      AND link_deadline IS NOT NULL AND link_signature IS NOT NULL AND body_address IS NOT NULL
      AND oa_manifest_hash IS NOT NULL)),
    CHECK (binding_state NOT IN ('deployed','linked','broken','superseded')
      OR (create_tx_hash IS NOT NULL AND deployed_at IS NOT NULL)),
    CHECK (deployed_at IS NULL OR binding_state IN ('deployed','linked','broken','superseded')),
    CHECK (create_tx_hash IS NULL OR binding_state NOT IN ('draft','abandoned')),
    CHECK (binding_state != 'linked' OR pointer_seen_at IS NOT NULL),
    CHECK (pointer_seen_at IS NULL OR binding_state IN ('linked','broken','superseded'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_legal_bodies_inflight_agent
    ON legal_bodies(chain_id, factory, agent_id) WHERE binding_state IN ('reserved','deployed');
  CREATE UNIQUE INDEX IF NOT EXISTS idx_legal_bodies_linked_agent
    ON legal_bodies(chain_id, factory, agent_id) WHERE binding_state = 'linked';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_legal_bodies_body
    ON legal_bodies(chain_id, lower(body_address)) WHERE body_address IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_legal_bodies_tenant ON legal_bodies(tenant_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_legal_bodies_company ON legal_bodies(company_id);
  CREATE INDEX IF NOT EXISTS idx_legal_bodies_binding_due
    ON legal_bodies(next_binding_check_at) WHERE next_binding_check_at IS NOT NULL;

  CREATE TRIGGER IF NOT EXISTS trg_legal_bodies_write_once
  BEFORE UPDATE ON legal_bodies FOR EACH ROW
  WHEN NEW.rowid IS NOT OLD.rowid
    OR NEW.legal_body_id IS NOT OLD.legal_body_id
    OR NEW.public_id IS NOT OLD.public_id
    OR NEW.tenant_id IS NOT OLD.tenant_id
    OR NEW.company_id IS NOT OLD.company_id
    OR NEW.chain_id IS NOT OLD.chain_id
    OR NEW.factory IS NOT OLD.factory
    OR NEW.guardian IS NOT OLD.guardian
    OR NEW.amendment_delay IS NOT OLD.amendment_delay
    OR NEW.created_at IS NOT OLD.created_at
    OR (OLD.oa_manifest_hash IS NOT NULL AND (NEW.oa_manifest_hash IS NOT OLD.oa_manifest_hash
        OR NEW.oa_manifest_version IS NOT OLD.oa_manifest_version))
    OR (OLD.agent_id IS NOT NULL AND (NEW.agent_id IS NOT OLD.agent_id
        OR NEW.identity_owner IS NOT OLD.identity_owner OR NEW.link_digest IS NOT OLD.link_digest
        OR NEW.link_deadline IS NOT OLD.link_deadline OR NEW.link_signature IS NOT OLD.link_signature
        OR NEW.body_address IS NOT OLD.body_address))
    OR (OLD.deployed_at IS NOT NULL AND (NEW.deployed_at IS NOT OLD.deployed_at
        OR NEW.create_tx_hash IS NOT OLD.create_tx_hash))
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: identity, agreement, link and deploy fields are write-once');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_legal_bodies_transitions
  BEFORE UPDATE OF binding_state ON legal_bodies FOR EACH ROW
  WHEN NEW.binding_state IS NOT OLD.binding_state AND NOT IFNULL((
       (OLD.binding_state = 'draft' AND NEW.binding_state IN ('reserved','abandoned'))
    OR (OLD.binding_state = 'reserved' AND NEW.binding_state IN ('deployed','lapsed'))
    OR (OLD.binding_state = 'deployed' AND NEW.binding_state IN ('linked','superseded'))
    OR (OLD.binding_state = 'linked' AND NEW.binding_state = 'broken')
    OR (OLD.binding_state = 'broken' AND NEW.binding_state IN ('linked','superseded'))
    OR (OLD.binding_state = 'superseded' AND NEW.binding_state = 'linked')), 0)
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: illegal binding_state transition');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_legal_bodies_insert
  BEFORE INSERT ON legal_bodies FOR EACH ROW
  WHEN NEW.binding_state IS NOT 'draft'
    OR EXISTS (SELECT 1 FROM legal_bodies
                WHERE legal_body_id = NEW.legal_body_id OR public_id = NEW.public_id
                   OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: rows are born draft and never replaced');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_legal_bodies_company_tenant
  BEFORE INSERT ON legal_bodies FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM companies
                WHERE company_id = NEW.company_id AND tenant_id IS NOT NEW.tenant_id)
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: the company belongs to another tenant');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_legal_bodies_no_delete
  BEFORE DELETE ON legal_bodies
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies rows are never deleted');
  END;

  CREATE TABLE IF NOT EXISTS legal_body_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    kind TEXT NOT NULL,
    actor TEXT NOT NULL,
    tx_hash TEXT,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_legal_body_events_body ON legal_body_events(legal_body_id, id);
  CREATE TRIGGER IF NOT EXISTS trg_legal_body_events_no_update
  BEFORE UPDATE ON legal_body_events
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_legal_body_events_no_delete
  BEFORE DELETE ON legal_body_events
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events is append-only');
  END;
  -- This trigger relies on no stored id ever being <= 0, which the CHECK on id guarantees: for an
  -- auto-generated id, SQLite's NEW.id in a BEFORE INSERT trigger is a placeholder (-1), not a
  -- real id, so a stored -1 would make every ordinary append look like a REPLACE.
  CREATE TRIGGER IF NOT EXISTS trg_legal_body_events_no_replace
  BEFORE INSERT ON legal_body_events FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM legal_body_events WHERE id = NEW.id)
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events is append-only');
  END;
  -- An id written out by hand is at most the next one: ids are handed out in increasing order and
  -- never reused, so a row far ahead of the others would waste every id in between. An automatic
  -- id shows here as the placeholder described above, so ordinary appends pass.
  CREATE TRIGGER IF NOT EXISTS trg_legal_body_events_next_id
  BEFORE INSERT ON legal_body_events FOR EACH ROW
  WHEN NEW.id > (SELECT IFNULL(MAX(id), 0) FROM legal_body_events) + 1
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events: ids are assigned in order');
  END;
`;

/**
 * The version of `LEGAL_BODIES_DDL`. RAISE IT BY ONE WITH EVERY EDIT TO THAT CONSTANT.
 *
 * Every statement of the DDL is `IF NOT EXISTS`, so on its own an edit would reach new databases
 * only: a database that already ran the old text would keep its old trigger, index or CHECK, and
 * every test, which starts from a fresh database, would still pass. The version is what carries an
 * edit to the databases that exist (see `applyLegalBodySchema`). Without a bump, a database at
 * this version refuses to start when the definition of a table or an index changed, and takes a
 * changed trigger for one that was altered by hand. A test pins the DDL text to the version, so an
 * edit without a bump fails the suite.
 *
 * TO CHANGE THIS SCHEMA LATER:
 *  - Every edit to the DDL raises this number by one and adds the hash of the new text to the pin
 *    in the test, next to the hashes already there.
 *  - Before the first row exists, nothing else is needed: empty tables are dropped and created
 *    again from the DDL.
 *  - A changed trigger needs nothing but that bump, rows or not: triggers hold no data and are
 *    created again from the DDL.
 *  - Once a row exists, a changed TABLE or INDEX needs a written migration. The hook is the plan
 *    `{ action: "migrate", from }` of `planLegalBodySchema`, which an upgrade with rows present
 *    from a stored version that has a written migration becomes, and the case of that action in
 *    `applyLegalBodySchema`'s `carryOut`, which runs inside the step's own immediate transaction:
 *    it runs the migration from the stored version, then compares again. So the migration holds
 *    the write lock, and it commits together with the new version or not at all. The step checks
 *    its result: the definitions must match the DDL's once normalised, and until they do it throws,
 *    INSIDE the transaction, so that the migration is rolled back (a plan that refuses is thrown
 *    only after its transaction has ended, which is right only while that transaction has written
 *    nothing). A migration from another version is a new `from` there. By change:
 *      - A new nullable column: one `ALTER TABLE ... ADD COLUMN`. The DDL declares the column LAST
 *        among the columns, before the table constraints, writes its CHECK on the column (such a
 *        CHECK may name other columns), and words it as the ALTER statement does, line breaks and
 *        indentation aside. SQLite stores an added column right after the last column, and the
 *        comparison ignores whitespace beside brackets and commas (see `normalizeSchemaSql`), so
 *        the stored text then matches the DDL's. This holds for both tables, `legal_body_events`
 *        included, where SQLite writes the column on a line of its own, just before the closing
 *        bracket.
 *      - A renamed column: one `ALTER TABLE ... RENAME COLUMN`.
 *      - An index: `DROP INDEX`, then `CREATE INDEX` as the DDL writes it.
 *      - A change to an existing column's definition, to a table-level CHECK or to the list of
 *        binding states: a REBUILD of the table. `PRAGMA foreign_keys` does nothing inside a
 *        transaction, so foreign keys stay on, deferred to the commit by
 *        `PRAGMA defer_foreign_keys = ON` (which ends with the transaction). The rows are copied
 *        aside with their rowids; the table is dropped and created again UNDER ITS OWN NAME from
 *        the DDL's CREATE TABLE statement alone (the DDL's insert trigger refuses a row that is not
 *        born draft); the rows are copied back with their rowids; its indexes are created as the
 *        DDL writes them. The step then creates again the triggers that went with the old table.
 *        Under its own name, because each row copied back settles the deferred violations that its
 *        events raised when the table was dropped; a new table renamed into place settles none of
 *        them, and the commit fails. `rebuildTable` (`tableRebuild.ts`) does all of this, and the
 *        migration from version 2 is one call of it.
 *  - A rebuild of `companies` reaches this schema too. SQLite rewrites the references to a table
 *    that is renamed, so renaming `companies` re-points the foreign key of `legal_bodies` and its
 *    company trigger at the new name. That migration must leave both naming `companies` again.
 *    While the foreign key names another table the step refuses to start, which is the intended
 *    signal; the trigger it creates again from the DDL, like any other.
 *
 * Version 2 (an empty signature fits; two agentId indexes that include the factory replace the one
 * on live agentIds) has no written migration: nothing but tests created a legal-body row at version
 * 1. Empty tables are created again; a version-1 database with a row is refused, naming what
 * differs.
 *
 * Version 3: the tenant is an account id of either shape, the guardian an address of its own, and
 * the rule that the guardian is the tenant is gone. A database at version 2 with rows takes the
 * written migration from version 2: `legal_bodies` is rebuilt in place from this DDL, every row
 * kept as it was (each one already holds an address in both columns).
 */
export const LEGAL_BODIES_SCHEMA_VERSION = 3;

/** Where the version of the schema a database holds is stored, in the `meta` table. */
const LEGAL_BODIES_SCHEMA_VERSION_KEY = "legal_bodies_schema_version";

interface SchemaObject {
  type: string;
  name: string;
  /** The table the object belongs to (for a table, its own name). */
  tbl_name: string;
  sql: string;
}

/**
 * The two tables, the event log first: it references the other, so it is dropped first. The step
 * checks and drops a table only under one of these exact names.
 */
const LEGAL_BODY_TABLES = ["legal_body_events", "legal_bodies"] as const;
const isLegalBodyTableName = (name: string) =>
  (LEGAL_BODY_TABLES as readonly string[]).includes(name);

/**
 * The two tables with their indexes and triggers, without the indexes SQLite makes by itself.
 * They are found whatever the letter case of the table name: SQLite matches table names without
 * regard to case, so a table stored as `Legal_Bodies` is the one that `legal_bodies` names.
 */
const LEGAL_BODY_SCHEMA_OBJECTS_SQL = `
  SELECT type, name, tbl_name, sql FROM sqlite_master
   WHERE lower(tbl_name) IN ('legal_bodies','legal_body_events') AND substr(name, 1, 7) != 'sqlite_'
   ORDER BY name, type`;

function legalBodySchemaObjects(db: Database.Database): SchemaObject[] {
  return db.prepare(LEGAL_BODY_SCHEMA_OBJECTS_SQL).all() as SchemaObject[];
}

/** What the code's DDL defines: it is run in a scratch in-memory database and read back. */
function expectedLegalBodySchema(): SchemaObject[] {
  const scratch = new Database(":memory:");
  try {
    scratch.exec(LEGAL_BODIES_DDL);
    return legalBodySchemaObjects(scratch);
  } finally {
    scratch.close();
  }
}

/**
 * What one run of `applyLegalBodySchema` has to do, decided from what the database holds. Deciding
 * only reads; `none`, `report_newer` and `refuse` write nothing.
 */
type LegalBodySchemaPlan =
  | { action: "none" }
  | { action: "report_newer"; storedVersion: number; differing: string }
  | { action: "refuse"; message: string }
  | { action: "create" }
  | { action: "store_version" }
  /** An upgrade with rows present, from a stored version that has a written migration. */
  | { action: "migrate"; from: 2 }
  | {
      action: "recreate";
      /**
       * The tables to drop, the event log first: those found under their exact names, each
       * checked empty by the same transaction that drops it.
       */
      drop: string[];
    }
  | {
      action: "restore_triggers";
      /** Every trigger that differs, by name. */
      triggers: string;
      /** Those the database holds, to drop. */
      drop: string[];
      /** The DDL's statement for those it defines, to run. */
      create: string[];
      atSameVersion: boolean;
    };

/**
 * The objects that differ between what the database holds and what the DDL defines: missing, not
 * defined by the DDL, or defined differently, by name. A trigger is compared by its exact text; a
 * table or an index after normalising.
 */
function differingLegalBodyObjects(
  actual: SchemaObject[],
  expected: SchemaObject[],
): SchemaObject[] {
  const keyOf = (o: SchemaObject) => `${o.type} ${o.name}`;
  const textOf = (o: SchemaObject) => (o.type === "trigger" ? o.sql : normalizeSchemaSql(o.sql));
  const expectedText = new Map(expected.map((o) => [keyOf(o), textOf(o)]));
  const actualText = new Map(actual.map((o) => [keyOf(o), textOf(o)]));
  return [...expected, ...actual.filter((o) => !expectedText.has(keyOf(o)))]
    .filter((o) => expectedText.get(keyOf(o)) !== actualText.get(keyOf(o)))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const namesOf = (objects: SchemaObject[]) => objects.map((o) => o.name).join(", ");

function planLegalBodySchema(db: Database.Database, expected: SchemaObject[]): LegalBodySchemaPlan {
  const actual = legalBodySchemaObjects(db);
  // A table stored under another letter case is reached by every statement written for the
  // table, a DROP TABLE included. The step works only on tables stored under their exact names,
  // and checks that before it decides anything else.
  const misnamed = actual.filter(
    (o) =>
      o.type === "table" && !(isLegalBodyTableName(o.name) && isLegalBodyTableName(o.tbl_name)),
  );
  if (misnamed.length > 0)
    return {
      action: "refuse",
      message: `legal-body schema holds a table whose name differs in letter case: ${misnamed.map((o) => JSON.stringify(o.name)).join(", ")}. The tables must be named exactly legal_bodies and legal_body_events; nothing was dropped or created.`,
    };
  if (actual.length === 0) return { action: "create" };

  const stored = db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(LEGAL_BODIES_SCHEMA_VERSION_KEY) as { value: string } | undefined;
  if (stored !== undefined && !/^(0|[1-9][0-9]*)$/.test(stored.value))
    return {
      action: "refuse",
      message: `meta.${LEGAL_BODIES_SCHEMA_VERSION_KEY} is not a whole number: ${JSON.stringify(stored.value)}. Refusing to guess which legal-body schema this database holds.`,
    };
  const storedVersion = stored === undefined ? null : Number(stored.value);

  const differing = differingLegalBodyObjects(actual, expected);
  const keyOf = (o: SchemaObject) => `${o.type} ${o.name}`;
  const actualKeys = new Set(actual.map(keyOf));

  if (differing.length === 0)
    return storedVersion === null || storedVersion < LEGAL_BODIES_SCHEMA_VERSION
      ? { action: "store_version" }
      : { action: "none" };
  if (storedVersion !== null && storedVersion > LEGAL_BODIES_SCHEMA_VERSION)
    return { action: "report_newer", storedVersion, differing: namesOf(differing) };

  const tablesAndIndexes = differing.filter((o) => o.type !== "trigger");
  const atSameVersion = storedVersion === LEGAL_BODIES_SCHEMA_VERSION;
  if (atSameVersion && tablesAndIndexes.length > 0)
    return {
      action: "refuse",
      message: `legal-body schema differs from its definition at version ${LEGAL_BODIES_SCHEMA_VERSION}: ${namesOf(differing)}. Either LEGAL_BODIES_DDL was edited without raising LEGAL_BODIES_SCHEMA_VERSION, or the schema was changed by hand.`,
    };
  if (!atSameVersion) {
    // An upgrade: the stored version is lower, or was never stored. Every table found is stored
    // under its exact name (checked above); those are the tables checked here and dropped.
    const tablesFound = LEGAL_BODY_TABLES.filter((table) =>
      actual.some((o) => o.type === "table" && o.name === table),
    );
    const holdsRows = tablesFound.some(
      (table) => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined,
    );
    if (!holdsRows) return { action: "recreate", drop: tablesFound };
    if (tablesAndIndexes.length > 0)
      // Only version 2 has a written migration; any other version with rows is refused, until one
      // is written for it.
      return storedVersion === 2
        ? { action: "migrate", from: 2 }
        : {
            action: "refuse",
            message: `legal-body schema needs a written migration: ${namesOf(tablesAndIndexes)}`,
          };
  }
  // Only triggers differ, and every table they stand on is as the DDL defines it.
  return {
    action: "restore_triggers",
    triggers: namesOf(differing),
    drop: differing.filter((o) => actualKeys.has(keyOf(o))).map((o) => o.name),
    create: expected.filter((o) => differing.some((d) => d.name === o.name)).map((o) => o.sql),
    atSameVersion,
  };
}

/**
 * Bring the legal-body tables of `db` to the schema this build defines, or refuse to.
 *
 * It compares what the database holds with what `LEGAL_BODIES_DDL` defines, object by object, and
 * reads the schema version the database stored last time. A trigger is compared by its exact
 * text. A table or an index is compared after normalising both texts (see `normalizeSchemaSql`),
 * so that a table a migration rebuilt from the same definition reads as the same table. Then:
 *
 *  - A legal-body table stored under a name that differs in letter case (`Legal_Bodies`): SQLite
 *    matches table names without regard to case, so every statement written for the table would
 *    reach it. It throws, naming the stored name, whatever the stored version, before anything is
 *    dropped or created. Every table the step checks or drops is stored under its exact name.
 *  - Nothing there yet: create everything, and store the version.
 *  - Same definitions: nothing to do, except to store the version if it is missing or lower.
 *  - Different definitions, and the stored version is HIGHER than this build's: a newer build
 *    owns this schema. Nothing is changed (when the tables exist, a newer stored version is left
 *    untouched) and one line goes to the operations log.
 *  - Different definitions, the stored version is lower or missing (an upgrade), and both tables
 *    are empty: they are dropped and created again from the DDL, and the version is stored.
 *  - Different definitions otherwise: at the SAME version, or in an upgrade with a row present.
 *      - A TABLE or an INDEX differs. It is never corrected in place but by a written migration,
 *        and otherwise the process does not start.
 *          - At the SAME version: the DDL was edited without raising
 *            `LEGAL_BODIES_SCHEMA_VERSION`, or the schema was changed by hand. It throws, naming
 *            everything that differs.
 *          - In an upgrade from version 2: the written migration from version 2 runs, in the
 *            immediate transaction (`legal_bodies` rebuilt in place by `rebuildTable`, every row,
 *            rowid, index and trigger kept). Then it compares again, and when anything still
 *            differs it throws `legal-body schema: the migration from version 2 left it different
 *            from its definition: <names>` inside the transaction, which rolls the migration back;
 *            else it stores the version.
 *          - In an upgrade from any other version, or with no stored version: it throws
 *            `legal-body schema needs a written migration: <names>`, until that migration is
 *            written (`LEGAL_BODIES_SCHEMA_VERSION` says what it must do, and where it goes).
 *      - Only TRIGGERS differ. They are brought back to the DDL's: one that is missing or whose
 *        text differs is dropped and created again from the DDL, and one the DDL does not define
 *        is dropped. A trigger holds no data, so this loses nothing, and a difference in triggers
 *        alone never stops the process from starting. In an upgrade the version is then stored.
 *        At the SAME version it means someone changed a trigger by hand, or rebuilt a table
 *        without its triggers, and one line in the operations log names the triggers restored.
 *
 * Locking. The first comparison only reads: a start that finds the schema in sync takes no write
 * lock, and does not wait for a process that holds it. Only when something must be written does
 * the step open an immediate transaction, and it compares AGAIN inside it, because another process
 * may have done the work in between. Every write happens in that ONE transaction. Two processes
 * starting together therefore cannot interleave, and a failure part-way leaves the schema exactly
 * as it was: never a table without its triggers. A refusal writes nothing.
 *
 * `migrate` runs it last, once the `meta` and `companies` tables exist. Answers true when this run
 * rebuilt `legal_bodies` (the migration from version 2), false otherwise. Its ops lines go to
 * `lines`: at once, unless `migrate` holds them until its own transaction has committed.
 */
export function applyLegalBodySchema(
  db: Database.Database,
  lines: OpsLineSink = WRITE_AT_ONCE,
): boolean {
  const expected = expectedLegalBodySchema();
  const storeVersion = () =>
    db
      .prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(LEGAL_BODIES_SCHEMA_VERSION_KEY, String(LEGAL_BODIES_SCHEMA_VERSION));
  const carryOut = (plan: LegalBodySchemaPlan) => {
    switch (plan.action) {
      case "create":
        db.exec(LEGAL_BODIES_DDL);
        storeVersion();
        break;
      case "store_version":
        storeVersion();
        break;
      case "recreate":
        // Only the tables the plan found and checked empty, in this transaction.
        for (const table of plan.drop) db.exec(`DROP TABLE ${table}`);
        db.exec(LEGAL_BODIES_DDL);
        storeVersion();
        break;
      case "restore_triggers":
        for (const name of plan.drop) db.exec(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
        for (const sql of plan.create) db.exec(sql);
        if (!plan.atSameVersion) storeVersion();
        break;
      case "migrate": {
        // The written migration from version 2: `legal_bodies` rebuilt in place from this DDL, with
        // its indexes and the triggers on it. Version 3 changes nothing else.
        const own = (type: string) =>
          expected
            .filter((o) => o.type === type && o.tbl_name === "legal_bodies")
            .map((o) => o.sql);
        const [createTable] = own("table");
        if (createTable === undefined) throw new Error("LEGAL_BODIES_DDL defines no legal_bodies");
        rebuildTable(db, {
          table: "legal_bodies",
          createTable,
          indexes: own("index"),
          triggers: own("trigger"),
        });
        // Planned again: nothing may differ, or the throw rolls the migration back.
        const left = differingLegalBodyObjects(legalBodySchemaObjects(db), expected);
        if (left.length > 0)
          throw new Error(
            `legal-body schema: the migration from version ${plan.from} left it different from its definition: ${namesOf(left)}`,
          );
        storeVersion();
        break;
      }
    }
  };
  // The first look is one read transaction: the objects and the version come from one snapshot.
  let plan = db.transaction(() => planLegalBodySchema(db, expected)).deferred();
  if (legalBodyPlanWrites(plan))
    plan = db
      .transaction(() => {
        const decided = planLegalBodySchema(db, expected);
        carryOut(decided);
        return decided;
      })
      .immediate();

  if (plan.action === "refuse") throw new Error(plan.message);
  if (plan.action === "report_newer") {
    const { storedVersion, differing } = plan;
    lines(() =>
      opsLog("legal_body_schema_newer_than_code", {
        storedVersion,
        codeVersion: LEGAL_BODIES_SCHEMA_VERSION,
        differing,
      }),
    );
  }
  if (plan.action === "restore_triggers" && plan.atSameVersion) {
    const { triggers } = plan;
    lines(() =>
      opsLog("legal_body_schema_triggers_restored", {
        level: "warn",
        version: LEGAL_BODIES_SCHEMA_VERSION,
        triggers,
      }),
    );
  }
  return plan.action === "migrate";
}

/** Whether a plan writes: `none`, `report_newer` and `refuse` do not. */
const legalBodyPlanWrites = (plan: LegalBodySchemaPlan): boolean =>
  plan.action !== "none" && plan.action !== "report_newer" && plan.action !== "refuse";

/** `applyLegalBodySchema`'s first look on its own, for `migrate`'s: whether the step writes. */
function legalBodySchemaHasWork(db: Database.Database): boolean {
  const expected = expectedLegalBodySchema();
  return legalBodyPlanWrites(db.transaction(() => planLegalBodySchema(db, expected)).deferred());
}

/**
 * Where a step of `migrate` hands an ops line: written at once (`WRITE_AT_ONCE`), or held by
 * `migrate` and written once the transaction the step ran in has committed, so a start that fails
 * writes no line about a change it undid.
 */
export type OpsLineSink = (write: () => void) => void;
const WRITE_AT_ONCE: OpsLineSink = (write) => write();

/**
 * FORMATION PAYMENTS (design 2026-08-26 §2/§6) — shipped in A1, WRITTEN by B1.
 *
 * The table lands with the schema rather than with the feature so the derived-paying predicate
 * (`hasLivePayment`) has something to read from day one and answers `false` honestly, and so the
 * one index that carries a real invariant — at most one LIVE quote per (company, product) — is
 * in place before anything can violate it.
 *
 * The last column, `quote_payer`, came with the accounts by a guarded ADD COLUMN in `migrate`
 * (`ACCOUNT_WALLET_COLUMNS`), and is written here last, on a line of its own (see
 * `OLDER_TABLE_DDL`).
 */
const FORMATION_PAYMENTS_STATEMENTS = {
  table: `
    CREATE TABLE IF NOT EXISTS formation_payments (
      payment_id  TEXT PRIMARY KEY,
      company_id  TEXT NOT NULL,
      -- Additive by construction: a yearly maintenance quote is a second product, not a second
      -- table, and the live-rows index below is per product so both can be live at once.
      product     TEXT NOT NULL DEFAULT 'formation'
                  CHECK (product IN ('formation','maintenance_year')),
      status      TEXT NOT NULL CHECK (status IN
                  ('quoted','settling','settled','expired','failed','refunded')),
      -- The STORED quote. Verification compares the signature against THIS, never live config:
      -- a fee change between quote and settle must not re-price a signature already given.
      amount_usdc TEXT NOT NULL,
      -- 32 random bytes, hex. Uniqueness comes from the ROW, never derived from the company id —
      -- a derived nonce is one-shot and would brick the company after any failed attempt.
      nonce       TEXT NOT NULL,
      -- ⚠ TWO DEADLINES (B1 gate A4), and they are not the same promise.
      --
      -- valid_before is what the guardian SIGNED and what the token enforces. ttl_at is when the
      -- QUOTE stops being offered — earlier by FORMATION_SETTLE_GRACE_MS, so that a signature
      -- given at the last second of the quote still has time to be composed, broadcast, mined and
      -- (after a crash) re-composed. One deadline for both meant an authorization expiring while
      -- its own transfer sat in the mempool.
      valid_before INTEGER NOT NULL,
      ttl_at      INTEGER,
      -- The chain head when this quote was issued (B1 gate A3). It is the LOWER BOUND of the log
      -- window that later resolves the payment from the token's own AuthorizationUsed /
      -- AuthorizationCanceled events. NULL is survivable (the reader falls back to a capped
      -- lookback), it is just a wider scan.
      quoted_block INTEGER,
      -- Where the money goes, STORED AT QUOTE TIME (§6.1, B1 gate A1). Never re-read from live
      -- config on verify, settle or cancel: a revenue-address change between quote and settle
      -- would otherwise silently re-target a signature the guardian has already given, and the
      -- token would reject it (or, worse, we would verify against the new address and broadcast
      -- an authorization naming the old one).
      pay_to      TEXT,
      payer_address TEXT,
      -- ⚠ THE DURABLE ARTIFACT (B1 gate A1). The guardian's EIP-3009 SIGNATURE, persisted BEFORE
      -- any broadcast. It is what makes a crash mid-settle recoverable, and it is nonce-free:
      -- the executor transaction is COMPOSED FRESH at every broadcast (current pending nonce,
      -- current fees), because a signed raw transaction commits to an executor nonce that
      -- another transaction can consume while we are down — after which the persisted bytes are
      -- permanently unsendable. The authorization has no such problem; the token's own
      -- authorizationState and its AuthorizationUsed log are the exactly-once.
      signature   TEXT,
      -- DEPRECATED (B1 gate A1). Was the persisted raw transaction back when re-broadcasting the
      -- same bytes was the recovery story. Nothing reads or writes it; the column stays because
      -- dropping one buys nothing and an old SQLite cannot.
      raw_tx      BLOB,
      -- The LAST hash we broadcast, and how many times we have broadcast at all. Neither is an
      -- outcome: the outcome comes from the token's logs (resolveAuthorizationOutcome), which
      -- is what lets a THIRD PARTY's settlement of the same public authorization resolve
      -- as settled rather than as failed.
      tx_hash     TEXT,
      broadcast_count INTEGER NOT NULL DEFAULT 0,
      -- ⚠ THE SUBMITTER NONCE AND FEES OF THAT LAST BROADCAST (2026-09-10 verifier, R1).
      --
      -- Without them a resume takes the next PENDING nonce, which produces a SECOND transaction
      -- rather than a replacement — and nonces are ordered, so the first one mines (the money
      -- moves), the second reverts with authorization-is-used, and a receipt-reader writes the
      -- payment off as failed. With them, a re-broadcast whose predecessor is still pending
      -- REPLACES it at the same nonce with a higher fee, which is what an underpriced
      -- transaction actually needs.
      last_nonce  INTEGER,
      last_max_fee TEXT,
      last_priority_fee TEXT,
      attempt     INTEGER NOT NULL DEFAULT 0,
      refund_tx_hash TEXT,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      quote_payer TEXT
    );`,
  // LIVE rows only. A terminal row (settled/expired/failed/refunded) must not forbid the
  // re-quote that follows it, and a maintenance_year quote must not forbid the formation one.
  idx_formation_payments_one_live: `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_formation_payments_one_live
      ON formation_payments(company_id, product) WHERE status IN ('quoted','settling');`,
  idx_formation_payments_company: `
    CREATE INDEX IF NOT EXISTS idx_formation_payments_company
      ON formation_payments(company_id, status);`,
  // The SWEEPER's two readers (finding B4): every settling row, and every quoted row whose
  // window has closed. Both run on a 60-second timer forever, and both were scanning the whole
  // table to find the handful of rows that are live — on a deployment whose payments table only
  // ever grows. (status, valid_before) answers the first on its leading column and the second
  // on both.
  idx_formation_payments_status_window: `
    CREATE INDEX IF NOT EXISTS idx_formation_payments_status_window
      ON formation_payments(status, valid_before);`,
} as const;
const FORMATION_PAYMENTS_DDL = tableDefinition(FORMATION_PAYMENTS_STATEMENTS);

/**
 * THE AGENTS (`entities`), one row per agent, keyed by the idempotency key of its onboarding.
 *
 * The columns after `updated_at` came one build at a time, each by a guarded ADD COLUMN in
 * `migrate`, and are written here in the order those run, one a line (see `OLDER_TABLE_DDL`). Two
 * of its indexes and its table rule stand on such columns, so `migrate` makes each after its
 * column: `idx_entities_public_id` after `public_id`, and `idx_entities_company` and
 * `trg_entities_company_write_once` in the company re-key, after `company_id`.
 */
const ENTITIES_STATEMENTS = {
  table: `
    CREATE TABLE IF NOT EXISTS entities (
      idempotency_key TEXT PRIMARY KEY,
      name            TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('pending','provisioned','translating','created','bound','funded','failed')),
      manager         TEXT NOT NULL,
      guardian        TEXT NOT NULL,
      operator        TEXT,
      turnkey_sub_org_id TEXT,
      turnkey_wallet_id  TEXT,
      owner_tenant_id    TEXT,
      error              TEXT,
      spec_json          TEXT,
      amendment_delay TEXT NOT NULL,
      ein             TEXT NOT NULL,
      formation_date  INTEGER NOT NULL,
      oa_hash         TEXT,
      metadata_uri    TEXT,
      doc_path        TEXT,
      treasury_config TEXT,             -- JSON (bigints as decimal strings)
      agent_id        TEXT,             -- uint256 as decimal string
      proxy           TEXT,
      treasury        TEXT,
      create_tx_hash  TEXT,
      bind_tx_hash    TEXT,
      fund_tx_hash    TEXT,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      per_tx_cap TEXT,
      trust_policy TEXT,
      root_passkey_id TEXT,
      wallet_provider TEXT,
      circle_wallet_set_id TEXT,
      circle_operator_wallet_id TEXT,
      circle_pocket_wallet_id TEXT,
      pocket_address TEXT,
      previous_operator TEXT,
      operator_rotated_at INTEGER,
      public_id TEXT,
      formation_provider TEXT,
      formation_environment TEXT,
      ein_real TEXT,
      formation_filed_at INTEGER,
      formation_filing_number TEXT,
      oa_manifest_version INTEGER,
      oa_manifest_anchored_hash TEXT,
      oa_manifest_pending_hash TEXT,
      oa_amendment_executable_at INTEGER,
      oa_manifest_pending_version INTEGER,
      hedera_account_id TEXT,
      hedera_agent_public_key TEXT,
      hedera_guardian_public_key TEXT,
      hedera_linked_at INTEGER,
      hedera_agent_id TEXT,
      hedera_register_tx TEXT,
      uaid TEXT,
      scheduled_policy_json TEXT,
      company_id TEXT
    );`,
  idx_entities_agent_id: "CREATE INDEX IF NOT EXISTS idx_entities_agent_id ON entities(agent_id);",
  // countEntitiesForNullifier + listEntities both filter on the owning tenant; without this
  // they scan the whole table, and /world-id/me runs on every authenticated page view.
  idx_entities_owner_tenant:
    "CREATE INDEX IF NOT EXISTS idx_entities_owner_tenant ON entities(owner_tenant_id);",
  idx_entities_public_id:
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_entities_public_id ON entities(public_id);",
  idx_entities_company:
    "CREATE INDEX IF NOT EXISTS idx_entities_company ON entities(company_id) WHERE company_id IS NOT NULL;",
  // WRITE-ONCE, made STRUCTURAL. The rule was three comments and one careful CAS in
  // `attachCompany`; a trigger is the only version of it that a future `upsert`, a migration or
  // an operator at a sqlite3 prompt cannot get wrong. An anchored manifest publishes
  // `legal.providerCompanyId` on a public chain, so moving an entity to a different company
  // makes a permanent on-chain claim false — there is no repair for that, only prevention.
  // `IS NOT` is SQLite's null-safe inequality, so clearing the column is refused too.
  trg_entities_company_write_once: `
    CREATE TRIGGER IF NOT EXISTS trg_entities_company_write_once
    BEFORE UPDATE OF company_id ON entities
    FOR EACH ROW WHEN OLD.company_id IS NOT NULL AND NEW.company_id IS NOT OLD.company_id
    BEGIN
      SELECT RAISE(ABORT, 'entities.company_id is WRITE-ONCE: this entity is already attached to a company, and its anchored manifest publishes that company id on chain');
    END;`,
} as const;
const ENTITIES_DDL = tableDefinition(ENTITIES_STATEMENTS);

/**
 * THE DOCUMENTS' INDEX (`documents`): one row per legal document, hash-pinned, whose bytes the
 * document store holds. The table was first only reserved; the columns after `created_at` came
 * one build at a time, each by a guarded ADD COLUMN in `migrate`, and are written here in the order
 * those run, one a line (see `OLDER_TABLE_DDL`). Its three indexes stand on those columns, so
 * `migrate` makes them after the company re-key, which adds the last of them.
 */
const DOCUMENTS_STATEMENTS = {
  table: `
    CREATE TABLE IF NOT EXISTS documents (
      id         TEXT PRIMARY KEY,
      oa_hash    TEXT,
      path       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      entity_key TEXT,
      doc_type TEXT,
      sha256 TEXT,
      content_type TEXT,
      size INTEGER,
      provider_doc_id TEXT,
      source TEXT NOT NULL DEFAULT 'provider',
      expires_at INTEGER,
      bytes_deleted_at INTEGER,
      company_id TEXT
    );`,
  idx_documents_company_provider:
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_company_provider ON documents(company_id, provider_doc_id);",
  idx_documents_entity: "CREATE INDEX IF NOT EXISTS idx_documents_entity ON documents(entity_key);",
  idx_documents_company:
    "CREATE INDEX IF NOT EXISTS idx_documents_company ON documents(company_id);",
} as const;
const DOCUMENTS_DDL = tableDefinition(DOCUMENTS_STATEMENTS);

/**
 * THE JOBS (`jobs`): one row per escrowed job of an agent, keyed by its job key, with the client,
 * the provider and the evaluator of the job. The comment inside the table's text is part of what
 * a fresh database stores, so it stays as it was written there.
 */
const JOBS_STATEMENTS = {
  table: `
    CREATE TABLE IF NOT EXISTS jobs (
      job_key TEXT PRIMARY KEY,
      job_id TEXT,
      entity_key TEXT NOT NULL,
      owner_tenant_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending','created','funded','submitted','completed','reputed','failed')),
      client_address TEXT NOT NULL,
      evaluator_address TEXT NOT NULL,
      provider_address TEXT NOT NULL,
      budget_amount TEXT NOT NULL,
      description TEXT NOT NULL,
      deliverable_hash TEXT, deliverable_path TEXT,
      create_tx_hash TEXT, fund_tx_hash TEXT, submit_tx_hash TEXT, complete_tx_hash TEXT, sweep_tx_hash TEXT, reputation_tx_hash TEXT,
      error TEXT,
      -- Where the escrow of this job ended up, and the transaction that sent it back if we sent
      -- one. 'none' | 'escrowed' | 'refunded' | 'released'; NULL = nobody has read the chain for
      -- this row yet (see the guarded ADD COLUMN below, which is how existing boxes get these).
      refund_tx_hash TEXT, escrow_state TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (entity_key) REFERENCES entities(idempotency_key)
    );`,
} as const;
const JOBS_DDL = tableDefinition(JOBS_STATEMENTS);

/**
 * Per-human AUTHORIZATION allowance per resource (`world_usage`): NOT a discount/perk, an execution
 * limit inside the legal-body governance flow. paid_attempts is the second half of that limit
 * (ruling FP-R1): how many of the units charged in the CURRENT window have already been answered
 * by a payment-carrying request. One row, one transaction, one window anchor (updated_at) for both
 * counters.
 */
const WORLD_USAGE_STATEMENTS = {
  table: `
    CREATE TABLE IF NOT EXISTS world_usage (
      human_id      TEXT NOT NULL,
      resource      TEXT NOT NULL,
      used          INTEGER NOT NULL DEFAULT 0,
      paid_attempts INTEGER NOT NULL DEFAULT 0,
      updated_at    INTEGER NOT NULL,
      PRIMARY KEY (human_id, resource)
    );`,
} as const;
const WORLD_USAGE_DDL = tableDefinition(WORLD_USAGE_STATEMENTS);

/**
 * THE SEVEN OLDER TABLES, each with its one definition: the table, its indexes and its table rules
 * as a fresh database stores them, and nothing else, keyed by table in the order of the steps that
 * bring a database with history to them. Such a database got some of their columns one build at a
 * time, each added last, so it may hold them in another layout than a fresh database's.
 *
 * Each definition joins its table's named statements (`tableDefinition`), and `migrate` runs each
 * statement at the place it has always run, from the same entry, in the same order: an index or a
 * table rule on a column that a later ADD COLUMN adds cannot be made on an older database before
 * that column exists. So no statement is written twice, and the definition and the migration
 * cannot drift apart.
 *
 * A column a fresh database gets from a guarded ADD COLUMN is written into the table's text after
 * the columns before it, one a line, exactly as its ADD COLUMN names it (`name TYPE`), in the
 * order those run. A database that got the column by the ADD COLUMN stores it as SQLite writes an
 * added column: on a table with no table constraint, `, name TYPE` before the closing bracket; on
 * `jobs` and `world_usage`, which end with table constraints, `, name TYPE` after the last column
 * and before the first table constraint. Either way the two texts differ only in spacing, which
 * the comparison ignores (`normalizeSchemaSql`), so neither is rebuilt for it. Every character of
 * a table's text, a comment inside it included, is part of what the database stores: an edit to
 * any of it but its spacing makes every database differ from its definition, and every database
 * with history then rebuilds that table at its next start.
 *
 * `prelude` is what a definition needs to exist before it runs alone in an empty database. None of
 * the seven needs one: a foreign key may name a table that does not exist yet, and the one table
 * rule reads only its own table.
 */
export const OLDER_TABLE_DDL: Readonly<Record<string, { ddl: string; prelude?: string }>> = {
  companies: { ddl: COMPANIES_DDL },
  formation_parties: { ddl: FORMATION_PARTIES_DDL },
  formation_payments: { ddl: FORMATION_PAYMENTS_DDL },
  entities: { ddl: ENTITIES_DDL },
  documents: { ddl: DOCUMENTS_DDL },
  jobs: { ddl: JOBS_DDL },
  world_usage: { ddl: WORLD_USAGE_DDL },
};

/**
 * A CUSTOMER'S DECLARATION of an existing Wyoming LLC as the company behind a legal body: the
 * statement of authority its guardian signed, one row per company (see
 * `companyDeclarationRepository.ts`).
 *
 * The declarant's name and title are personal data, and so are the four values they could be read
 * back from: the statement text, its hash, its digest and the signature. The CHECKs make the six
 * present together or erased together, and `pii_erased_at` says when they went.
 *
 * No foreign key to `companies`, on purpose: a migration that rebuilds `companies` then re-points
 * nothing here. The erasure trigger does read `companies`, and SQLite rewrites a table name inside
 * every trigger body when it renames the table. So a migration that rebuilds `companies` must drop
 * `trg_company_declarations_erase_only` and create it again from this text (IF NOT EXISTS keeps a
 * rewritten one), or every erasure fails on a table that no longer exists.
 *
 * The triggers. Their scope is that of the legal-body guards: every write the application makes,
 * and plain INSERT, UPDATE and DELETE statements from anyone else.
 *  - No DELETE.
 *  - No INSERT onto an existing row, whether it names that row's company, its statement digest or
 *    its rowid. REPLACE deletes the row it collides with without firing the delete guard, and on the
 *    digest that row belongs to ANOTHER company. A rowid is positive (checked after the insert,
 *    since the table carries no CHECK on it): for an automatic rowid SQLite shows a BEFORE INSERT
 *    trigger a placeholder (-1), which must never match a stored row.
 *  - The only UPDATE is the erasure: the six personal columns set to NULL and `pii_erased_at` set,
 *    on a row not erased yet, whose company is `abandoned`, with no other column changed (the rowid
 *    included). Every other UPDATE aborts, one that changes nothing included. A NULL compares as
 *    a change too, so `UPDATE OR REPLACE` cannot swap a column's default in for it.
 */
const COMPANY_DECLARATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS company_declarations (
    company_id        TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL,
    human_nullifier   TEXT NOT NULL,
    declarant_name    TEXT,
    declarant_title   TEXT,
    statement_text    TEXT,
    statement_hash    TEXT,
    statement_digest  TEXT,
    signature         TEXT,
    company_name      TEXT NOT NULL,
    jurisdiction      TEXT NOT NULL CHECK (jurisdiction = 'WY'),
    filing_number     TEXT NOT NULL,
    filing_key        TEXT NOT NULL,
    wording_version   TEXT NOT NULL,
    chain_id          INTEGER NOT NULL,
    factory           TEXT NOT NULL,
    issued_at         INTEGER NOT NULL,
    synthetic         INTEGER NOT NULL CHECK (synthetic IN (0, 1)),
    pii_erased_at     INTEGER,
    created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((pii_erased_at IS NULL) = (declarant_name IS NOT NULL)),
    CHECK ((declarant_name IS NULL) = (declarant_title IS NULL)),
    CHECK ((declarant_name IS NULL) = (statement_text IS NULL)),
    CHECK ((declarant_name IS NULL) = (statement_hash IS NULL)),
    CHECK ((declarant_name IS NULL) = (statement_digest IS NULL)),
    CHECK ((declarant_name IS NULL) = (signature IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_company_declarations_digest
    ON company_declarations(statement_digest) WHERE statement_digest IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_company_declarations_filing_key ON company_declarations(filing_key);
  CREATE INDEX IF NOT EXISTS idx_company_declarations_tenant ON company_declarations(tenant_id, created_at);

  CREATE TRIGGER IF NOT EXISTS trg_company_declarations_no_delete
  BEFORE DELETE ON company_declarations
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations rows are never deleted');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_company_declarations_no_replace
  BEFORE INSERT ON company_declarations FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM company_declarations
                WHERE company_id = NEW.company_id OR statement_digest = NEW.statement_digest
                   OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations rows are never replaced');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_company_declarations_positive_rowid
  AFTER INSERT ON company_declarations FOR EACH ROW
  WHEN NEW.rowid < 1
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations: a rowid is positive');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_company_declarations_erase_only
  BEFORE UPDATE ON company_declarations FOR EACH ROW
  WHEN NOT (OLD.pii_erased_at IS NULL AND NEW.pii_erased_at IS NOT NULL
    AND NEW.declarant_name IS NULL AND NEW.declarant_title IS NULL
    AND NEW.statement_text IS NULL AND NEW.statement_hash IS NULL
    AND NEW.statement_digest IS NULL AND NEW.signature IS NULL
    AND NEW.rowid IS OLD.rowid
    AND NEW.company_id IS OLD.company_id
    AND NEW.tenant_id IS OLD.tenant_id
    AND NEW.human_nullifier IS OLD.human_nullifier
    AND NEW.company_name IS OLD.company_name
    AND NEW.jurisdiction IS OLD.jurisdiction
    AND NEW.filing_number IS OLD.filing_number
    AND NEW.filing_key IS OLD.filing_key
    AND NEW.wording_version IS OLD.wording_version
    AND NEW.chain_id IS OLD.chain_id
    AND NEW.factory IS OLD.factory
    AND NEW.issued_at IS OLD.issued_at
    AND NEW.synthetic IS OLD.synthetic
    AND NEW.created_at IS OLD.created_at
    AND IFNULL((SELECT status FROM companies WHERE company_id = OLD.company_id) = 'abandoned', 0))
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations: the only update is the erasure of the personal data of an abandoned company');
  END;
`;

/**
 * THE OPERATOR'S CHECKS of a declaration (see `companyCheckRepository.ts`), append-only: a pass, a
 * failure, a revocation and a reinstatement are each a new row, and a company's standing is derived
 * from its rows, never stored. A passed row carries what the operator found in the state registry
 * and the hashes of both pieces of evidence; every other row carries a reason, and a failed row a
 * reason code as well (CHECKs).
 *
 * The four triggers are those of `legal_body_events`: no UPDATE, no DELETE, no INSERT over an
 * existing check id, and an id written out by hand is at most the next one. The no-replace guard
 * relies on `CHECK (check_id > 0)`: for an automatic id SQLite shows a BEFORE INSERT trigger a
 * placeholder (-1), which must never match a stored row. `check_id` is the rowid, so the guard
 * covers the rowid too, and no other index is unique.
 *
 * No foreign key to `companies`, for the reason given at `company_declarations`.
 */
const COMPANY_CHECKS_DDL = `
  CREATE TABLE IF NOT EXISTS company_checks (
    check_id                  INTEGER PRIMARY KEY AUTOINCREMENT CHECK (check_id > 0),
    company_id                TEXT NOT NULL,
    result                    TEXT NOT NULL CHECK (result IN ('passed', 'failed', 'revoked', 'reinstated')),
    operator                  TEXT NOT NULL,
    operator_os_user          TEXT NOT NULL,
    checked_at                INTEGER NOT NULL,
    registry_name             TEXT,
    registry_filing_id        TEXT,
    filing_key                TEXT,
    registry_status           TEXT,
    formation_date            TEXT,
    registered_agent          TEXT,
    existence_evidence_sha256 TEXT,
    control_evidence_sha256   TEXT,
    control_evidence_kind     TEXT,
    reason_code               TEXT,
    reason                    TEXT,
    created_at                TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (result != 'passed' OR (registry_name IS NOT NULL AND registry_filing_id IS NOT NULL
      AND filing_key IS NOT NULL AND registry_status IS NOT NULL AND formation_date IS NOT NULL
      AND registered_agent IS NOT NULL AND existence_evidence_sha256 IS NOT NULL
      AND control_evidence_sha256 IS NOT NULL AND control_evidence_kind IS NOT NULL)),
    CHECK (result = 'passed' OR reason IS NOT NULL),
    CHECK (result != 'failed' OR reason_code IS NOT NULL)
  );
  CREATE INDEX IF NOT EXISTS idx_company_checks_company ON company_checks(company_id, check_id);
  CREATE INDEX IF NOT EXISTS idx_company_checks_filing_key
    ON company_checks(filing_key) WHERE filing_key IS NOT NULL;

  CREATE TRIGGER IF NOT EXISTS trg_company_checks_no_update
  BEFORE UPDATE ON company_checks
  BEGIN
    SELECT RAISE(ABORT, 'company_checks is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_company_checks_no_delete
  BEFORE DELETE ON company_checks
  BEGIN
    SELECT RAISE(ABORT, 'company_checks is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_company_checks_no_replace
  BEFORE INSERT ON company_checks FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM company_checks WHERE check_id = NEW.check_id)
  BEGIN
    SELECT RAISE(ABORT, 'company_checks is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_company_checks_next_id
  BEFORE INSERT ON company_checks FOR EACH ROW
  WHEN NEW.check_id > (SELECT IFNULL(MAX(check_id), 0) FROM company_checks) + 1
  BEGIN
    SELECT RAISE(ABORT, 'company_checks: ids are assigned in order');
  END;
`;

/**
 * THE GUARDIAN'S IDENTITY CHECKS (see `identityRepository.ts`): one row per attempt and one per
 * operator decision taken on a row (an acceptance, a refusal, a revocation, a name correction), so
 * the latest row of a tenant is its state and the rows before it say how it got there. Keyed by
 * the account (`tenant_id`); the guardian action nullifier of the tenant's World row is stored
 * beside it, nullable so World ID can become optional later without a migration.
 *
 * The names of record are the row's only personal data: each is AES-256-GCM ciphertext with its
 * own IV, the three under one key id, as the SSN is in `formation_parties`, so a previous key is
 * selected rather than trial-decrypted. `name_hmac` compares two records for the same person
 * without decrypting either. The document, the selfie, the birth date and the document number are
 * never stored.
 *
 * Append-only, because a record others rely on must keep what was decided, by whom and when: a
 * decision is a new row naming the row it was taken on (`supersedes_check_id`). The no-delete,
 * no-replace and next-id triggers are those of `company_checks`, and the no-replace guard relies
 * on `CHECK (check_id > 0)` for the reason given there; `check_id` is the rowid and no other index
 * is unique. The one UPDATE allowed is the erasure of the names (retention, identity design 9):
 * the three ciphertexts set to NULL and `names_erased_at` set, once, on a row not erased yet, with
 * every other column unchanged (the rowid, the IVs and the key id included), as
 * `trg_company_declarations_erase_only` has it. Every other UPDATE aborts, one that changes nothing
 * included, and a NULL compares as a change too, so `UPDATE OR REPLACE` cannot swap a column's
 * default in for it. So an erased row still says what was checked, when, by whom and with what
 * result, and still counts in the duplicate check; it no longer says who was checked.
 *
 * A passed row carries the facts a gate reads, and its names unless they were erased; a failed or
 * revoked row keeps no names; a row that completed says when (CHECKs).
 */
const GUARDIAN_IDENTITY_CHECKS_DDL = `
  CREATE TABLE IF NOT EXISTS guardian_identity_checks (
    check_id              INTEGER PRIMARY KEY AUTOINCREMENT CHECK (check_id > 0),
    nullifier             TEXT,
    tenant_id             TEXT NOT NULL,
    provider              TEXT NOT NULL CHECK (provider IN ('stripe', 'persona', 'sumsub', 'sandbox')),
    provider_ref          TEXT NOT NULL,
    subject               TEXT,
    status                TEXT NOT NULL
      CHECK (status IN ('started', 'passed', 'failed', 'needs_review', 'revoked')),
    supersedes_check_id   INTEGER,
    started_at            INTEGER NOT NULL,
    completed_at          INTEGER,
    expires_at            INTEGER,
    name_first_ciphertext BLOB,
    name_first_iv         BLOB,
    name_last_ciphertext  BLOB,
    name_last_iv          BLOB,
    name_full_ciphertext  BLOB,
    name_full_iv          BLOB,
    name_key_id           TEXT,
    name_hmac             TEXT,
    names_erased_at       INTEGER,
    document_country      TEXT CHECK (document_country IS NULL OR length(document_country) = 3),
    document_type         TEXT CHECK (document_type IS NULL
      OR document_type IN ('passport', 'identity_card', 'driving_licence')),
    document_expired      INTEGER CHECK (document_expired IS NULL OR document_expired IN (0, 1)),
    liveness              TEXT CHECK (liveness IS NULL OR liveness IN ('passed', 'failed', 'not_run')),
    watchlist             TEXT CHECK (watchlist IS NULL OR watchlist IN ('clear', 'hit', 'not_run')),
    review_reasons        TEXT CHECK (review_reasons IS NULL OR json_valid(review_reasons)),
    environment           TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    synthetic             INTEGER NOT NULL CHECK (synthetic IN (0, 1)),
    operator              TEXT,
    operator_os_user      TEXT,
    created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (status != 'passed' OR (completed_at IS NOT NULL AND expires_at IS NOT NULL
      AND document_country IS NOT NULL AND watchlist IS NOT NULL AND name_hmac IS NOT NULL
      AND (names_erased_at IS NOT NULL OR name_first_ciphertext IS NOT NULL))),
    CHECK (status NOT IN ('failed', 'revoked') OR name_first_ciphertext IS NULL),
    CHECK (status NOT IN ('passed', 'failed', 'needs_review') OR completed_at IS NOT NULL)
  );
  CREATE INDEX IF NOT EXISTS idx_guardian_identity_checks_tenant
    ON guardian_identity_checks(tenant_id, check_id);
  CREATE INDEX IF NOT EXISTS idx_guardian_identity_checks_nullifier
    ON guardian_identity_checks(nullifier) WHERE nullifier IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_guardian_identity_checks_hmac
    ON guardian_identity_checks(name_hmac, document_country) WHERE name_hmac IS NOT NULL;

  CREATE TRIGGER IF NOT EXISTS trg_guardian_identity_checks_erase_only
  BEFORE UPDATE ON guardian_identity_checks FOR EACH ROW
  WHEN NOT (OLD.names_erased_at IS NULL AND NEW.names_erased_at IS NOT NULL
    AND NEW.name_first_ciphertext IS NULL AND NEW.name_last_ciphertext IS NULL
    AND NEW.name_full_ciphertext IS NULL
    AND NEW.check_id IS OLD.check_id
    AND NEW.nullifier IS OLD.nullifier
    AND NEW.tenant_id IS OLD.tenant_id
    AND NEW.provider IS OLD.provider
    AND NEW.provider_ref IS OLD.provider_ref
    AND NEW.subject IS OLD.subject
    AND NEW.status IS OLD.status
    AND NEW.supersedes_check_id IS OLD.supersedes_check_id
    AND NEW.started_at IS OLD.started_at
    AND NEW.completed_at IS OLD.completed_at
    AND NEW.expires_at IS OLD.expires_at
    AND NEW.name_first_iv IS OLD.name_first_iv
    AND NEW.name_last_iv IS OLD.name_last_iv
    AND NEW.name_full_iv IS OLD.name_full_iv
    AND NEW.name_key_id IS OLD.name_key_id
    AND NEW.name_hmac IS OLD.name_hmac
    AND NEW.document_country IS OLD.document_country
    AND NEW.document_type IS OLD.document_type
    AND NEW.document_expired IS OLD.document_expired
    AND NEW.liveness IS OLD.liveness
    AND NEW.watchlist IS OLD.watchlist
    AND NEW.review_reasons IS OLD.review_reasons
    AND NEW.environment IS OLD.environment
    AND NEW.synthetic IS OLD.synthetic
    AND NEW.operator IS OLD.operator
    AND NEW.operator_os_user IS OLD.operator_os_user
    AND NEW.created_at IS OLD.created_at)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks: only the erasure of names may update a row');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_identity_checks_no_delete
  BEFORE DELETE ON guardian_identity_checks
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_identity_checks_no_replace
  BEFORE INSERT ON guardian_identity_checks FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_identity_checks WHERE check_id = NEW.check_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_identity_checks_next_id
  BEFORE INSERT ON guardian_identity_checks FOR EACH ROW
  WHEN NEW.check_id > (SELECT IFNULL(MAX(check_id), 0) FROM guardian_identity_checks) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks: ids are assigned in order');
  END;
`;

/**
 * THE AUDIT TRAIL of the identity checks: one row for each thing done to a check (recorded,
 * accepted, refused, revoked, name corrected, names erased), with who did it (an operator's name,
 * or `system`), when, and the reason code. It carries ids, codes and an operator's reason, never a
 * person's name. Written in the same transaction as the check row it describes.
 *
 * A provider's webhook event is applied once: `(provider, provider_event_id)` is unique where the
 * event id is set. The four triggers are those of `company_checks`, with one difference: the
 * no-replace guard covers that key as well as the rowid, as `company_declarations` covers its
 * digest. REPLACE deletes the row it collides with on any unique key without firing the delete
 * guard, so a replayed provider event would otherwise remove the event already recorded. A replay
 * is refused, never replaced: the caller looks the event up before it writes.
 */
const IDENTITY_CHECK_EVENTS_DDL = `
  CREATE TABLE IF NOT EXISTS identity_check_events (
    event_id          INTEGER PRIMARY KEY AUTOINCREMENT CHECK (event_id > 0),
    check_id          INTEGER NOT NULL,
    kind              TEXT NOT NULL CHECK (kind IN ('recorded', 'accepted', 'refused', 'revoked',
                        'name_corrected', 'names_erased')),
    at                INTEGER NOT NULL,
    actor             TEXT NOT NULL,
    actor_os_user     TEXT,
    reason_code       TEXT,
    reason            TEXT,
    provider          TEXT,
    provider_event_id TEXT,
    created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_identity_check_events_check
    ON identity_check_events(check_id, event_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_identity_check_events_provider_event
    ON identity_check_events(provider, provider_event_id) WHERE provider_event_id IS NOT NULL;

  CREATE TRIGGER IF NOT EXISTS trg_identity_check_events_no_update
  BEFORE UPDATE ON identity_check_events
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_identity_check_events_no_delete
  BEFORE DELETE ON identity_check_events
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_identity_check_events_no_replace
  BEFORE INSERT ON identity_check_events FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM identity_check_events
                WHERE event_id = NEW.event_id
                   OR (provider = NEW.provider AND provider_event_id = NEW.provider_event_id))
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_identity_check_events_next_id
  BEFORE INSERT ON identity_check_events FOR EACH ROW
  WHEN NEW.event_id > (SELECT IFNULL(MAX(event_id), 0) FROM identity_check_events) + 1
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events: ids are assigned in order');
  END;
`;

/**
 * THE LAST RUN OF EACH SCHEDULED JOB (see `scheduledJobRunRepository.ts`): one row per job name,
 * written by the API process's scheduler after every run of the job, a success or a failure, and
 * read back when it starts. So the count of failures in a row survives a restart, and the rule
 * that the third one is CRITICAL holds across a process that crash-loops; `scheduler:list` prints
 * the row beside each registered job. A row is the scheduler's bookkeeping: a job's name, times
 * and a count, never a job's output. The run history itself is in the ops log.
 */
const SCHEDULED_JOB_RUNS_DDL = `
  CREATE TABLE IF NOT EXISTS scheduled_job_runs (
    name                 TEXT PRIMARY KEY,
    last_run_at          INTEGER NOT NULL,
    last_ok              INTEGER NOT NULL CHECK (last_ok IN (0, 1)),
    consecutive_failures INTEGER NOT NULL CHECK (consecutive_failures >= 0),
    updated_at           INTEGER NOT NULL
  );
`;

/**
 * THE EMAIL OUTBOX (see `src/email/outbox.ts` and `emailOutboxRepository.ts`): one row for every
 * email the product sends, and for every write of a consenting address to the provider's
 * marketing list (`contact_upsert`). A caller enqueues a row, once per idempotency key (a second
 * enqueue with the same key writes nothing while the row exists; a failed row is deleted 30 days
 * after it failed, and its key is then free again); the scheduler's `email_deliver` job sends it and
 * hands the provider that key, so a retry after a lost answer is never sent twice. The provider's
 * delivery events (its webhook) land on the sent row.
 *
 * What a row keeps, and for how long, is the point of the CHECKs:
 *  - while a row waits (`pending`) it holds its address and, but for a contact write, its subject,
 *    text and HTML;
 *  - once `failed` (which `email:resend` can put back to pending, with the address the operator
 *    gives again), it holds no address: nothing reads it again. It keeps its content for the
 *    resend, and its failure time, `failed_at`; the delivery job deletes it 30 days after it;
 *  - once `sent`, it holds no address, no text and no HTML: an email carries invite codes, tokens
 *    and links meant for one person, and those must not outlive the send in this database (the
 *    invite table itself keeps only a hash). The subject, the kind, the ids and the states stay,
 *    and subjects carry no personal data;
 *  - a contact write never has a subject or a body;
 *  - the states hang together: a pending row has its next attempt, a sent row its message id and
 *    time, and only a sent row a delivery state (with its time).
 * `last_error` holds an HTTP status and the provider's code, never a body the provider wrote.
 * Times are ms. The due index serves the job's one query: pending rows by their next attempt.
 *
 * The kinds are a CHECK, which SQLite cannot change in place: a database made before a kind was
 * added is brought to this list by `migrateEmailOutboxKinds`, which rebuilds the table.
 *
 * The table's definition is written once, for two names: `IF NOT EXISTS email_outbox`, as the
 * start runs it, and `email_outbox_next`, the name the rebuild writes a new table under first.
 */
const emailOutboxTableDdl = (name: "IF NOT EXISTS email_outbox" | "email_outbox_next") => `
  CREATE TABLE ${name} (
    email_id            TEXT PRIMARY KEY,
    kind                TEXT NOT NULL CHECK (kind IN ('filing_landed', 'waitlist_confirm',
                          'invite_code', 'identity_link', 'contact_upsert',
                          'grant_signature_notice', 'grant_change_notice',
                          'legal_body_change_notice')),
    subject_ref         TEXT,
    idempotency_key     TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 256),
    to_address          TEXT CHECK (to_address IS NULL OR to_address != ''),
    subject             TEXT,
    text                TEXT,
    html                TEXT,
    status              TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
    attempts            INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at     INTEGER,
    provider_message_id TEXT,
    delivery_state      TEXT CHECK (delivery_state IS NULL OR delivery_state IN ('delivered',
                          'delayed', 'bounced', 'complained', 'failed', 'suppressed')),
    delivery_at         INTEGER,
    last_error          TEXT,
    created_at          INTEGER NOT NULL,
    sent_at             INTEGER,
    failed_at           INTEGER,
    CHECK (kind = 'contact_upsert' OR subject IS NOT NULL),
    CHECK (kind != 'contact_upsert' OR (subject IS NULL AND text IS NULL AND html IS NULL)),
    CHECK ((status = 'pending') = (to_address IS NOT NULL)),
    CHECK (status = 'sent' OR kind = 'contact_upsert' OR (text IS NOT NULL AND html IS NOT NULL)),
    CHECK (status != 'sent' OR (to_address IS NULL AND text IS NULL AND html IS NULL)),
    CHECK ((status = 'pending') = (next_attempt_at IS NOT NULL)),
    CHECK ((status = 'sent') = (provider_message_id IS NOT NULL)),
    CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
    CHECK ((status = 'failed') = (failed_at IS NOT NULL)),
    CHECK (delivery_state IS NULL OR status = 'sent'),
    CHECK ((delivery_state IS NULL) = (delivery_at IS NULL))
  );
`;

/** The outbox's three indexes: made with the table, and made again after a rebuild. */
const EMAIL_OUTBOX_INDEXES_DDL = `
  CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox(status, next_attempt_at);
  CREATE INDEX IF NOT EXISTS idx_email_outbox_failed ON email_outbox(failed_at)
    WHERE failed_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_email_outbox_provider_message
    ON email_outbox(provider_message_id) WHERE provider_message_id IS NOT NULL;
`;

const EMAIL_OUTBOX_DDL = `${emailOutboxTableDdl("IF NOT EXISTS email_outbox")}${EMAIL_OUTBOX_INDEXES_DDL}`;

/**
 * THE KINDS OF THE EMAIL OUTBOX, ON A DATABASE MADE BEFORE ONE OF THEM WAS ADDED. `CREATE TABLE IF
 * NOT EXISTS` leaves an older table as it was made, with the older CHECK on its kinds, and SQLite
 * cannot change a CHECK in place. So when the stored definition of `email_outbox` does not name
 * every kind of `OUTBOX_KINDS`, the table is rebuilt from the code's definition: a new table is
 * made under `email_outbox_next`, every row is copied into it with every column of the older table,
 * its rowid included, the older table is dropped with its indexes, the new one takes its name, and
 * the three indexes are made again. Every row keeps its id, its state and every value; every rule
 * of the table but the list of kinds is the same before and after. Nothing else in the database
 * names `email_outbox` (no foreign key, trigger or view), so nothing else is touched. A fresh
 * database is made with the code's definition and has nothing to do here.
 *
 * As the funnel step does it: a look first, at the definition `sqlite_master` stores, which takes no
 * write lock, so a start that finds every kind in place never waits for another process's write.
 * When a kind is missing, one IMMEDIATE transaction looks again under the write lock (another
 * process may have rebuilt the table in between, and then nothing is written) and makes the whole
 * move, so a failure part-way leaves the table as it was. The new table is made without `IF NOT
 * EXISTS`: a table already under that name stops the move, and is never handed the rows.
 *
 * After the rename SQLite stores the definition as `CREATE TABLE "email_outbox" (...)`, the name in
 * quotes. The look reads only the quoted kinds in the text, so it finds them there as well.
 */
export function migrateEmailOutboxKinds(db: Database.Database): void {
  const kindsMissing = (): boolean => {
    const table = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'email_outbox'")
      .get() as { sql: string } | undefined;
    // `migrate` makes the table before this step; with no table there is nothing to bring up.
    if (table === undefined) return false;
    return OUTBOX_KINDS.some((kind) => !table.sql.includes(`'${kind}'`));
  };
  if (!kindsMissing()) return;
  db.transaction(() => {
    if (!kindsMissing()) return;
    const columns = (db.prepare("PRAGMA table_info(email_outbox)").all() as { name: string }[])
      .map((c) => `"${c.name}"`)
      .join(", ");
    db.exec(emailOutboxTableDdl("email_outbox_next"));
    // Every column of the older table: one the new table did not have would stop the move.
    db.exec(
      `INSERT INTO email_outbox_next (rowid, ${columns}) SELECT rowid, ${columns} FROM email_outbox`,
    );
    db.exec("DROP TABLE email_outbox");
    db.exec("ALTER TABLE email_outbox_next RENAME TO email_outbox");
    db.exec(EMAIL_OUTBOX_INDEXES_DDL);
  }).immediate();
}

/**
 * THE DELIVERY EVENTS NO SENT EMAIL CLAIMS YET (`email_delivery_orphans`, see
 * `src/email/outbox.ts`): a signed delivery event whose provider id no sent row carries. Two ways
 * it happens to one of ours: the send's answer was lost (the provider took the email, the row is
 * still pending and is retried under the same key, which the provider answers with the same id),
 * or an event such as `email.suppressed` arrives before the row is marked sent. It is kept, one
 * row per id and state (a redelivered event keeps the later event time), and when the delivery
 * job writes that id on a row, the same transaction applies it through the outbox's ordering
 * rules and deletes it. The rest never match (campaign emails from the same provider account
 * reach the same endpoint) and the delivery job deletes them 7 days after they arrived. A
 * provider id, a state and two times (ms): never an address or anything else the event carries.
 * The arrival index serves that cleanup, which runs with every delivery run (every 30 seconds).
 */
const EMAIL_DELIVERY_ORPHANS_DDL = `
  CREATE TABLE IF NOT EXISTS email_delivery_orphans (
    provider_message_id TEXT NOT NULL,
    state               TEXT NOT NULL CHECK (state IN ('delivered', 'delayed', 'bounced',
                          'complained', 'failed', 'suppressed')),
    event_at            INTEGER NOT NULL,
    received_at         INTEGER NOT NULL,
    PRIMARY KEY (provider_message_id, state)
  );
  CREATE INDEX IF NOT EXISTS idx_email_delivery_orphans_received
    ON email_delivery_orphans(received_at);
`;

/**
 * THE GUARDIAN'S RECORDED EMAIL ADDRESS (see `guardianEmailRepository.ts`): one address per
 * Guardian, the Guardian being the account, its id in lower case (`tenant_id`), recorded by the
 * Guardian before a grant is served for signature. The notice of a grant goes to it; when it
 * replaced another address, that previous address is told too until `previous_until`, so one
 * change cannot silence the notice. Times are unix SECONDS.
 * The comment on `tenant_id` inside the table text below is of the build that made the table,
 * when an account id was its wallet: it is kept as written, as an edit of it would make the
 * stored text of every table made before differ from a fresh database's.
 *
 * The version is 1 at the first recording and moves by one at each change, never back: the key of
 * a notice carries it, and the outbox writes once per key, so a version used again could silence
 * the notice to a new address. Hence the three triggers: a first row of a Guardian is version 1
 * with no previous address, and a second row of the same Guardian (a REPLACE included, which never
 * reaches its conflict resolution) is refused; an update either is a change, which keeps the
 * Guardian and moves the version by exactly one, or is a clear, which drops a previous address
 * and its time and changes nothing else; and a row is never deleted.
 *
 * The previous address is kept for its seven days only: once its time has come, the legal-body
 * sweeper's housekeeping clears it (`clearExpiredPrevious`). The clear keeps the version, so no
 * notice's key moves. Which pairs have expired is the repository's condition (`previous_until` at
 * or before the clear's second, the one the recipients stop at), not the trigger's: the trigger
 * cannot read the server's clock, which tests and the app set themselves.
 */
const GUARDIAN_EMAILS_DDL = `
  CREATE TABLE IF NOT EXISTS guardian_emails (
    tenant_id      TEXT PRIMARY KEY,                   -- the Guardian Wallet, lower case
    email          TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
    version        INTEGER NOT NULL CHECK (version >= 1),   -- 1 at the first recording, plus one at each change
    recorded_at    INTEGER NOT NULL,                   -- unix seconds
    previous_email TEXT,
    previous_until INTEGER,                            -- unix seconds
    CHECK ((previous_email IS NULL) = (previous_until IS NULL))
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS trg_guardian_emails_first_recording
  BEFORE INSERT ON guardian_emails FOR EACH ROW
  WHEN NEW.version IS NOT 1 OR NEW.previous_email IS NOT NULL
    OR EXISTS (SELECT 1 FROM guardian_emails WHERE tenant_id = NEW.tenant_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_emails: a row is the first recording of a Guardian, version 1 with no previous address');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_emails_next_version
  BEFORE UPDATE ON guardian_emails FOR EACH ROW
  WHEN NEW.tenant_id IS NOT OLD.tenant_id
    OR NOT (NEW.version IS OLD.version + 1
      OR (NEW.version IS OLD.version AND NEW.email IS OLD.email
        AND NEW.recorded_at IS OLD.recorded_at AND OLD.previous_email IS NOT NULL
        AND NEW.previous_email IS NULL AND NEW.previous_until IS NULL))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_emails: a change keeps the Guardian and moves the version by one; a clear drops the previous address and changes nothing else');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_emails_no_delete
  BEFORE DELETE ON guardian_emails
  BEGIN
    SELECT RAISE(ABORT, 'guardian_emails: a recorded address is replaced, never deleted');
  END;
`;

/**
 * THE PROVIDER SESSIONS of the automatic identity check: one row per session opened at the
 * provider (Stripe Identity), updated as it moves. Operational state, not the record: a session
 * points at its `started` row and, once closed, at its completion row of
 * `guardian_identity_checks`, which is what a guardian's state is read from.
 *
 * `session_id` is our opaque id (32 lower-case hex), the provider's `client_reference_id`. The
 * typed names (the name the person typed, sealed under the PII keyring) are kept only while the
 * session is open: the close nulls the five typed columns and sets `typed_erased_at` in the same
 * UPDATE. `last_error_code` is the provider's code, never its reason text. The redaction columns
 * follow the request to the provider to erase its copy (seven days after the completion, or after
 * the operator's decision on a review). The one-open-session rule of a tenant is held by the
 * repository, inside its IMMEDIATE transaction. Times are unix ms.
 */
const IDENTITY_SESSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS identity_sessions (
    session_id             TEXT PRIMARY KEY,  -- our id, 32 lower-case hex: the client_reference_id
    tenant_id              TEXT NOT NULL,
    nullifier              TEXT,
    provider               TEXT NOT NULL CHECK (provider IN ('stripe')),
    provider_ref           TEXT NOT NULL UNIQUE,  -- vs_ id
    environment            TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    livemode               INTEGER NOT NULL CHECK (livemode IN (0, 1)),
    return_path            TEXT NOT NULL,
    created_at             INTEGER NOT NULL,
    started_check_id       INTEGER NOT NULL,  -- the started row of guardian_identity_checks
    completed_check_id     INTEGER,  -- the passed, failed or needs_review row; NULL while open
    closed_at              INTEGER,  -- set with completed_check_id, or on abandon
    last_status            TEXT CHECK (last_status IS NULL
      OR last_status IN ('requires_input', 'processing', 'verified', 'canceled')),
    last_error_code        TEXT,
    last_read_at           INTEGER,
    failed_attempts        INTEGER NOT NULL DEFAULT 0,
    report_id              TEXT,  -- vr_ id: the last read's while open, the close's once closed
    screen_pending_since   INTEGER,  -- a verified session whose screen errored
    dob_unavailable        INTEGER NOT NULL DEFAULT 0,
    typed_first_ciphertext BLOB,
    typed_first_iv         BLOB,
    typed_last_ciphertext  BLOB,
    typed_last_iv          BLOB,
    typed_key_id           TEXT,
    typed_erased_at        INTEGER,
    redact_due_at          INTEGER,
    redaction_requested_at INTEGER,
    redacted_at            INTEGER,
    updated_at             INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_identity_sessions_tenant_open
    ON identity_sessions(tenant_id, created_at) WHERE closed_at IS NULL;
  -- One open session per tenant, held by the database whatever writes the row; the repository's
  -- own check stays before it, for its message (decided 24 November).
  CREATE UNIQUE INDEX IF NOT EXISTS idx_identity_sessions_one_open
    ON identity_sessions(tenant_id) WHERE closed_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_identity_sessions_redact
    ON identity_sessions(redact_due_at) WHERE redact_due_at IS NOT NULL AND redacted_at IS NULL;
`;

/**
 * WHERE THE GUARDIAN LIVES (see `residenceRepository.ts` and `identity/residence.ts`): one row for
 * each answer the Guardian gives to where they live, a repeat of the same place included, one row
 * for each operator's decision on a held answer, and one row for each operator's exception for a
 * named account and each withdrawal of one. Beside the identity record, in its database.
 *
 * A declaration ties an account (its id in lower case, `tenant_id`) to a country and, for the
 * United States, a state; no personal name is in it. `served` is what the scope of the build that took it said of the place,
 * so what the Guardian was answered; the gate reads the scope of the running build, never the
 * flag. `nullifier` is the one of the tenant's World row when the Guardian declared, and a row
 * counts only while it is the current World row's. `notice_version` is the notice the screen
 * showed with the question, and `wording_version` the words the Guardian confirmed. Times are unix
 * MILLISECONDS, as the identity rows' are.
 *
 * A decision names the tenant's latest declaration when the operator decided (the command's
 * `--expect-latest`), so whether it is newer than an answer is read from the ids, never from a
 * clock. Its reason holds ids and facts, never a person's data.
 *
 * An exception lets one account through for one exact place (a country and, for the United
 * States, a state) on one environment, a place the build's scope does not serve. It is live while
 * the latest row of that account, environment and place is `granted`; a `withdrawn` row ends it, and a
 * later `granted` row starts it again. Its reason holds ids and facts, never a person's data.
 *
 * The three tables are append-only, because a record an operator relies on must keep what was said
 * and decided, by whom and when. The four triggers of each are those of `company_checks`: no
 * UPDATE, no DELETE, no INSERT over an existing id, and an id written out by hand is at most the
 * next one.
 * The no-replace guard relies on `CHECK (… > 0)` for the reason given there; the id is the rowid,
 * and no other index is unique.
 *
 * The comments on `tenant_id` inside the table texts below are of the build that made the tables,
 * when an account id was its wallet: they are kept as written, as an edit of them would make the
 * stored text of every table made before differ from a fresh database's.
 */
const GUARDIAN_RESIDENCE_DDL = `
  CREATE TABLE IF NOT EXISTS guardian_residence_declarations (
    declaration_id  INTEGER PRIMARY KEY AUTOINCREMENT CHECK (declaration_id > 0),
    tenant_id       TEXT NOT NULL,                 -- the Guardian Wallet, lower case
    nullifier       TEXT,                          -- of the tenant's World row for the guardian action, at that moment
    country         TEXT NOT NULL CHECK (length(country) = 3 AND country = upper(country)),   -- ISO 3166-1 alpha-3
    region          TEXT CHECK (region IS NULL OR (length(region) = 2 AND region = upper(region))),
    served          INTEGER NOT NULL CHECK (served IN (0, 1)),   -- by the scope of the build that took it
    wording_version TEXT NOT NULL CHECK (length(wording_version) BETWEEN 1 AND 100),
    notice_version  TEXT CHECK (notice_version IS NULL OR length(notice_version) BETWEEN 1 AND 100),
    environment     TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    declared_at     INTEGER NOT NULL,              -- unix MILLISECONDS, as the identity rows
    created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((country = 'USA') = (region IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_guardian_residence_tenant
    ON guardian_residence_declarations(tenant_id, declaration_id);

  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_declarations_no_update
  BEFORE UPDATE ON guardian_residence_declarations
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_declarations_no_delete
  BEFORE DELETE ON guardian_residence_declarations
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_declarations_no_replace
  BEFORE INSERT ON guardian_residence_declarations FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_residence_declarations
                WHERE declaration_id = NEW.declaration_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_declarations_next_id
  BEFORE INSERT ON guardian_residence_declarations FOR EACH ROW
  WHEN NEW.declaration_id >
    (SELECT IFNULL(MAX(declaration_id), 0) FROM guardian_residence_declarations) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations: ids are assigned in order');
  END;

  CREATE TABLE IF NOT EXISTS guardian_residence_decisions (
    decision_id      INTEGER PRIMARY KEY AUTOINCREMENT CHECK (decision_id > 0),
    tenant_id        TEXT NOT NULL,
    declaration_id   INTEGER NOT NULL,              -- the tenant's latest declaration when the operator decided (--expect-latest)
    decision         TEXT NOT NULL CHECK (decision IN ('accepted', 'refused')),
    reason           TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    operator         TEXT NOT NULL,
    operator_os_user TEXT,
    decided_at       INTEGER NOT NULL,              -- unix MILLISECONDS
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_guardian_residence_decisions_tenant
    ON guardian_residence_decisions(tenant_id, decision_id);

  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_decisions_no_update
  BEFORE UPDATE ON guardian_residence_decisions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_decisions_no_delete
  BEFORE DELETE ON guardian_residence_decisions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_decisions_no_replace
  BEFORE INSERT ON guardian_residence_decisions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_residence_decisions WHERE decision_id = NEW.decision_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_decisions_next_id
  BEFORE INSERT ON guardian_residence_decisions FOR EACH ROW
  WHEN NEW.decision_id >
    (SELECT IFNULL(MAX(decision_id), 0) FROM guardian_residence_decisions) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions: ids are assigned in order');
  END;

  CREATE TABLE IF NOT EXISTS guardian_residence_exceptions (
    exception_id     INTEGER PRIMARY KEY AUTOINCREMENT CHECK (exception_id > 0),
    tenant_id        TEXT NOT NULL,                 -- the Guardian Wallet, lower case
    country          TEXT NOT NULL CHECK (length(country) = 3 AND country = upper(country)),   -- ISO 3166-1 alpha-3
    region           TEXT CHECK (region IS NULL OR (length(region) = 2 AND region = upper(region))),
    act              TEXT NOT NULL CHECK (act IN ('granted', 'withdrawn')),
    reason           TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    operator         TEXT NOT NULL,
    operator_os_user TEXT,
    environment      TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    decided_at       INTEGER NOT NULL,              -- unix MILLISECONDS
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((country = 'USA') = (region IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_guardian_residence_exceptions_tenant
    ON guardian_residence_exceptions(tenant_id, exception_id);

  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_exceptions_no_update
  BEFORE UPDATE ON guardian_residence_exceptions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_exceptions_no_delete
  BEFORE DELETE ON guardian_residence_exceptions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_exceptions_no_replace
  BEFORE INSERT ON guardian_residence_exceptions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_residence_exceptions WHERE exception_id = NEW.exception_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_residence_exceptions_next_id
  BEFORE INSERT ON guardian_residence_exceptions FOR EACH ROW
  WHEN NEW.exception_id >
    (SELECT IFNULL(MAX(exception_id), 0) FROM guardian_residence_exceptions) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions: ids are assigned in order');
  END;
`;

/**
 * An agentId in the one spelling `legal_bodies` stores it (whose CHECK writes the same rule
 * inline): TEXT with no hidden bytes, decimal digits only, no leading zero except '0' itself, at
 * most 78 digits (the width of a uint256).
 */
const sqlIsAgentId = (column: string) =>
  `typeof(${column}) = 'text' AND length(CAST(${column} AS BLOB)) = length(${column})
      AND length(${column}) BETWEEN 1 AND 78 AND ${column} NOT GLOB '*[^0-9]*'
      AND (${column} = '0' OR substr(${column}, 1, 1) != '0')`;

/**
 * THE STATEMENT LOG (see `legalBodyStatementRepository.ts`): one row for each DISTINCT set of
 * claims signed about a legal body, with the attestor that signed them, append-only. A row keeps
 * the block and the time of the FIRST statement with its claims, and its evidence (ids, enums and
 * booleans only, as JSON) says what the claims rested on.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`: the legal-body schema step compares, drops and
 * creates only its two tables, so it never sees this one, and `migrate` creates this one right
 * after that step, once `legal_bodies` exists. The step drops `legal_bodies` only while both of
 * its tables are empty, and then this one is empty too: its foreign key holds in place every body
 * that has a row here. A written migration that rebuilds `legal_bodies` must do so under the
 * table's own name, as `LEGAL_BODIES_SCHEMA_VERSION` says: SQLite re-points the foreign keys that
 * name a table it renames, this table's as well as those of `legal_body_events`. The name does not
 * share the `legal_bod` prefix of the two legal-body tables, so a listing of those tables by that
 * prefix finds exactly them.
 *
 * The four triggers are those of `company_checks`: no UPDATE, no DELETE, no INSERT over an
 * existing id, and an id written out by hand is at most the next one. The no-replace guard relies
 * on `CHECK (id > 0)`: for an automatic id SQLite shows a BEFORE INSERT trigger a placeholder
 * (-1), which must never match a stored row.
 *
 * The shapes are those of the legal-body tables: every number column holds an integer (a fraction
 * or text is refused rather than stored as REAL or TEXT), an address is `0x` and 40 hex digits,
 * the claims hash `0x` and 64 LOWER-CASE hex digits, the agent id as `sqlIsAgentId` spells it, and
 * `issued_at` unix SECONDS. The agent's wallet is the zero address when the agent has none. The
 * wallet index leaves that address out: a lookup by wallet never matches it, and repeats the
 * index's condition, which SQLite must see in the query before it will use the index.
 */
const STATEMENT_LOG_DDL = `
  CREATE TABLE IF NOT EXISTS statement_log (
    id                INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
    legal_body_id     TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    chain_id          INTEGER NOT NULL CHECK (typeof(chain_id) = 'integer' AND chain_id > 0),
    factory           TEXT NOT NULL CHECK (${sqlIsAddress("factory")}),
    agent_id          TEXT NOT NULL CHECK (${sqlIsAgentId("agent_id")}),
    agent_wallet      TEXT NOT NULL CHECK (${sqlIsAddress("agent_wallet")}),
    attestor          TEXT NOT NULL CHECK (${sqlIsAddress("attestor")}),
    standing          TEXT NOT NULL CHECK (standing IN ('pending','active','unknown','inactive')),
    claims_hash       TEXT NOT NULL CHECK (${sqlIsHash("claims_hash")}),
    observed_at_block INTEGER NOT NULL
      CHECK (typeof(observed_at_block) = 'integer' AND observed_at_block > 0),
    issued_at         INTEGER NOT NULL CHECK (${sqlIsSeconds("issued_at")}),
    evidence          TEXT NOT NULL CHECK (json_valid(evidence)),
    created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_statement_log_body ON statement_log(legal_body_id, id);
  CREATE INDEX IF NOT EXISTS idx_statement_log_wallet
    ON statement_log(chain_id, factory, lower(agent_wallet))
    WHERE agent_wallet <> '0x0000000000000000000000000000000000000000';

  CREATE TRIGGER IF NOT EXISTS trg_statement_log_no_update
  BEFORE UPDATE ON statement_log
  BEGIN
    SELECT RAISE(ABORT, 'statement_log is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_statement_log_no_delete
  BEFORE DELETE ON statement_log
  BEGIN
    SELECT RAISE(ABORT, 'statement_log is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_statement_log_no_replace
  BEFORE INSERT ON statement_log FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM statement_log WHERE id = NEW.id)
  BEGIN
    SELECT RAISE(ABORT, 'statement_log is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_statement_log_next_id
  BEFORE INSERT ON statement_log FOR EACH ROW
  WHEN NEW.id > (SELECT IFNULL(MAX(id), 0) FROM statement_log) + 1
  BEGIN
    SELECT RAISE(ABORT, 'statement_log: ids are assigned in order');
  END;
`;

/** The column of an adoption's words: the table's DDL and the step that adds it to a table made
 *  before it (`addAdoptionStatementColumn`) both use this one definition. Its CHECK counts
 *  characters, up to 2,000 (`length()` of a text: one for each code point). The repository's rule
 *  (`requireStatement`) counts both: bytes of UTF-8, up to the factory's 2,048, and characters as
 *  this CHECK counts them, up to its 2,000 (`MAX_ADOPTION_STATEMENT_CHARACTERS`), and so does the
 *  start check of the words a deployment serves (in `legalBody/texts/sets.ts`). So words over 2,000
 *  characters, even within 2,048 bytes, are refused before they reach this CHECK, which stays as
 *  the database's own guard. For a text that holds a NUL, the server's count is the higher one:
 *  SQLite's `length()` stops at the first NUL, so the server is the stricter. */
const AGREEMENT_ADOPTION_STATEMENT_COLUMN =
  "statement TEXT CHECK (statement IS NULL OR (typeof(statement) = 'text' AND length(statement) BETWEEN 1 AND 2000))";

/** The column of the version of the Guardian's notice the adoption's screen named: the table's DDL
 *  and the step that adds it to a table made before it (`addAdoptionNoticeColumn`) both use this
 *  one definition. */
const AGREEMENT_ADOPTION_NOTICE_COLUMN =
  "guardian_notice_version TEXT CHECK (guardian_notice_version IS NULL OR length(guardian_notice_version) BETWEEN 1 AND 100)";

/** The five columns of an adoption in the factory's own form (`legalBody/factoryAdoption.ts`): the
 *  agent's ERC-8004 agentId (in the one spelling `sqlIsAgentId` holds, hidden bytes refused), the
 *  agent's key, the number of the version of the legal body's code the body starts on, that
 *  version's implementation, and the amendment delay the guardian signed, under the same rule as
 *  `legal_bodies.amendment_delay`. Null in a row of an earlier form. The table's DDL and the step
 *  that adds each to a table made before it (`addAdoptionAgentIdColumn`,
 *  `addAdoptionAgentKeyColumn`, `addAdoptionStartVersionColumn`,
 *  `addAdoptionImplementationColumn`, `addAdoptionAmendmentDelayColumn`) both use these
 *  definitions. */
const AGREEMENT_ADOPTION_AGENT_ID_COLUMN = `agent_id TEXT CHECK (agent_id IS NULL OR (${sqlIsAgentId("agent_id")}))`;
const AGREEMENT_ADOPTION_AGENT_KEY_COLUMN = `agent_key TEXT CHECK (agent_key IS NULL OR (${sqlIsAddress("agent_key")}))`;
const AGREEMENT_ADOPTION_START_VERSION_COLUMN =
  "start_version INTEGER CHECK (start_version IS NULL OR (typeof(start_version) = 'integer' AND start_version > 0))";
const AGREEMENT_ADOPTION_IMPLEMENTATION_COLUMN = `implementation TEXT CHECK (implementation IS NULL OR (${sqlIsAddress("implementation")}))`;
const AGREEMENT_ADOPTION_AMENDMENT_DELAY_COLUMN =
  "amendment_delay INTEGER CHECK (amendment_delay IS NULL OR (typeof(amendment_delay) = 'integer' AND amendment_delay BETWEEN 172800 AND 2592000))";

/**
 * THE ADOPTIONS OF AN ORDER'S OPERATING AGREEMENT (see `legalBodyAdoptionRepository.ts`): one row
 * per order, written when its guardian signs the adoption of the agreement frozen for it, and
 * never changed. The link doors refuse an order with no row here.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons given at `statement_log`: the
 * legal-body schema step compares, drops and creates only its two tables, and `migrate` creates
 * this one after that step, once `legal_bodies` exists. Its foreign key holds in place every order
 * that has a row here, so the step's drop of the two empty tables finds this one empty too. Named
 * without the `legal_bod` prefix of those two tables, as `statement_log` is, so a listing of those
 * tables by that prefix finds exactly them.
 *
 * Written once: no UPDATE, no DELETE, and no INSERT over an existing order or rowid (REPLACE
 * deletes the row it collides with without firing the delete guard). The no-replace guard relies
 * on `CHECK (rowid > 0)`, as `legal_bodies` does: for an automatic rowid SQLite shows a BEFORE
 * INSERT trigger a placeholder (-1), which must never match a stored row.
 *
 * The shapes are those of the legal-body tables: hashes `0x` and 64 LOWER-CASE hex digits, the
 * guardian an address, the times unix SECONDS. The signature is `0x` and lower-case hex, a whole
 * number of bytes from 65 to 65,536 (room for a post-quantum signature).
 *
 * THE SIGNER, in three columns (`guardianSigner.ts`). The guardian is a single key, or a contract
 * account with one owner, whose signature has the same 65 bytes as a key's own: so each row says
 * who made its signature, and a row that does not say is refused (none of the three has a
 * DEFAULT). `signer_kind` is `key`, the guardian's own key (65 bytes: r, s and v), or `contract`:
 * the guardian is the contract account, which answered for the signature on chain at
 * `signature_checked_block`, a block set exactly on a contract's row. `signer_key`, in lower case
 * and never zero, is the single key that signed: the guardian itself for a `key`; for a `contract`
 * the account's owner at that block, never the guardian. The CHECKs hold the shapes (65 bytes for a
 * key's signature included), that a contract's row has its block and a key's has none, that a row
 * is a key's exactly when its signer is its guardian, and that the agent's wallet (`agent_key`) of
 * a contract's row is not its signer, since the guardian answers for the agent. They cannot hold
 * what only the chain knows: that a contract's `signer_key` was its owner at that block, and that
 * the contract answered for the signature, are the writer's to prove before it writes the row. That
 * an agent's wallet is not the guardian itself is the adoption door's rule. Nothing in this build
 * writes a contract's row.
 *
 * `statement` holds the words, when the adoption was signed in the form that carries them, and is
 * null otherwise. `guardian_notice_version` holds the version of the Guardian's notice the screen
 * named at the adoption, where the deployment shows that notice, and is null otherwise. `agent_id`,
 * `agent_key`, `start_version`, `implementation` and `amendment_delay` hold what an adoption in the
 * factory's own form signs beyond the earlier forms, and are null in a row of an earlier form; the
 * repository writes the five or none, and with them always the words, so the row is evidence on its
 * own. All seven came after the table's first rows were written, so a table made before them gains
 * each by its own step, in this order. The signer's three columns came last, with the wider
 * signature: a table made before them is rebuilt in place to this definition
 * (`migrateAdoptionSignerKind`), every row a key's, signed by its guardian.
 */
const AGREEMENT_ADOPTIONS_DDL = `
  CREATE TABLE IF NOT EXISTS agreement_adoptions (
    legal_body_id TEXT PRIMARY KEY NOT NULL REFERENCES legal_bodies(legal_body_id),
    manifest_hash TEXT NOT NULL CHECK (${sqlIsHash("manifest_hash")}),
    text_id       TEXT NOT NULL CHECK (typeof(text_id) = 'text' AND length(text_id) > 0),
    text_version  TEXT NOT NULL CHECK (typeof(text_version) = 'text' AND length(text_version) > 0),
    guardian      TEXT NOT NULL CHECK (${sqlIsAddress("guardian")}),
    issued_at     INTEGER NOT NULL CHECK (${sqlIsSeconds("issued_at")}),
    signature     TEXT NOT NULL CHECK (typeof(signature) = 'text' AND signature GLOB '0x*'
      AND length(CAST(signature AS BLOB)) = length(signature)
      AND length(signature) BETWEEN 132 AND 131074 AND length(signature) % 2 = 0
      AND substr(signature, 3) NOT GLOB '*[^0-9a-f]*'),
    digest        TEXT NOT NULL CHECK (${sqlIsHash("digest")}),
    adopted_at    INTEGER NOT NULL CHECK (${sqlIsSeconds("adopted_at")}),
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ${AGREEMENT_ADOPTION_STATEMENT_COLUMN},
    ${AGREEMENT_ADOPTION_NOTICE_COLUMN},
    ${AGREEMENT_ADOPTION_AGENT_ID_COLUMN},
    ${AGREEMENT_ADOPTION_AGENT_KEY_COLUMN},
    ${AGREEMENT_ADOPTION_START_VERSION_COLUMN},
    ${AGREEMENT_ADOPTION_IMPLEMENTATION_COLUMN},
    ${AGREEMENT_ADOPTION_AMENDMENT_DELAY_COLUMN},
    signer_kind   TEXT NOT NULL CHECK (signer_kind IN ('key', 'contract')),
    signature_checked_block INTEGER CHECK (signature_checked_block IS NULL
      OR (typeof(signature_checked_block) = 'integer' AND signature_checked_block > 0)),
    signer_key    TEXT NOT NULL CHECK (${sqlIsAddress("signer_key")}
      AND substr(signer_key, 3) NOT GLOB '*[^0-9a-f]*'
      AND signer_key <> '0x0000000000000000000000000000000000000000'),
    CHECK (rowid > 0),
    CHECK ((signer_kind = 'contract') = (signature_checked_block IS NOT NULL)),
    CHECK (signer_kind = 'contract' OR length(signature) = 132),
    CHECK ((signer_kind = 'key') = (signer_key = lower(guardian))),
    CHECK (signer_kind = 'key' OR agent_key IS NULL OR lower(agent_key) <> signer_key)
  );

  CREATE TRIGGER IF NOT EXISTS trg_agreement_adoptions_no_update
  BEFORE UPDATE ON agreement_adoptions
  BEGIN
    SELECT RAISE(ABORT, 'agreement_adoptions rows are written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_agreement_adoptions_no_delete
  BEFORE DELETE ON agreement_adoptions
  BEGIN
    SELECT RAISE(ABORT, 'agreement_adoptions rows are written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_agreement_adoptions_no_replace
  BEFORE INSERT ON agreement_adoptions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM agreement_adoptions
                WHERE legal_body_id = NEW.legal_body_id OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'agreement_adoptions rows are written once');
  END;
`;

/**
 * Adds the column `name`, defined by `column`, to an `agreement_adoptions` made before it, once. As
 * the funnel's tables are made in `migrate`: a look first, which takes no write lock, so a start
 * that finds the column in place never waits for another process's write; and when it is missing,
 * an IMMEDIATE transaction that looks again under the write lock. Two processes may migrate on the
 * same first start: the second waits for the first's commit, then finds the column and adds
 * nothing. The rows already stored read back with null in it.
 */
function addAdoptionColumn(db: Database.Database, name: string, column: string): void {
  const hasColumn = () =>
    (db.prepare("PRAGMA table_info(agreement_adoptions)").all() as { name: string }[]).some(
      (c) => c.name === name,
    );
  if (hasColumn()) return;
  db.transaction(() => {
    if (hasColumn()) return;
    db.exec(`ALTER TABLE agreement_adoptions ADD COLUMN ${column}`);
  }).immediate();
}

/** Adds the column of an adoption's words to an `agreement_adoptions` made before it, once
 *  (`addAdoptionColumn`). The rows already stored read back with no words. */
export function addAdoptionStatementColumn(db: Database.Database): void {
  addAdoptionColumn(db, "statement", AGREEMENT_ADOPTION_STATEMENT_COLUMN);
}

/** Adds the column of the version of the Guardian's notice to an `agreement_adoptions` made before
 *  it, once (`addAdoptionColumn`), after the words' column, which `migrate` adds first. The rows
 *  already stored read back with no version: no notice was shown before them. */
export function addAdoptionNoticeColumn(db: Database.Database): void {
  addAdoptionColumn(db, "guardian_notice_version", AGREEMENT_ADOPTION_NOTICE_COLUMN);
}

/** Adds the column of the agent an adoption in the factory's form names to an
 *  `agreement_adoptions` made before it, once (`addAdoptionColumn`), after the version of the
 *  Guardian's notice, which `migrate` adds first. The rows already stored read back in an earlier
 *  form. */
export function addAdoptionAgentIdColumn(db: Database.Database): void {
  addAdoptionColumn(db, "agent_id", AGREEMENT_ADOPTION_AGENT_ID_COLUMN);
}

/** Adds the column of the agent's key to an `agreement_adoptions` made before it, once
 *  (`addAdoptionColumn`), after the agent's, which `migrate` adds first. */
export function addAdoptionAgentKeyColumn(db: Database.Database): void {
  addAdoptionColumn(db, "agent_key", AGREEMENT_ADOPTION_AGENT_KEY_COLUMN);
}

/** Adds the column of the version the body starts on to an `agreement_adoptions` made before it,
 *  once (`addAdoptionColumn`), after the agent's key, which `migrate` adds first. */
export function addAdoptionStartVersionColumn(db: Database.Database): void {
  addAdoptionColumn(db, "start_version", AGREEMENT_ADOPTION_START_VERSION_COLUMN);
}

/** Adds the column of that version's implementation to an `agreement_adoptions` made before it,
 *  once (`addAdoptionColumn`), after the version, which `migrate` adds first. */
export function addAdoptionImplementationColumn(db: Database.Database): void {
  addAdoptionColumn(db, "implementation", AGREEMENT_ADOPTION_IMPLEMENTATION_COLUMN);
}

/** Adds the column of the amendment delay an adoption in the factory's form signs to an
 *  `agreement_adoptions` made before it, once (`addAdoptionColumn`), after the implementation,
 *  which `migrate` adds first. The rows already stored read back with no delay. */
export function addAdoptionAmendmentDelayColumn(db: Database.Database): void {
  addAdoptionColumn(db, "amendment_delay", AGREEMENT_ADOPTION_AMENDMENT_DELAY_COLUMN);
}

/**
 * THE GRANTS OF AN ORDER (see `charterGrantRepository.ts`): one row per grant version of an order,
 * holding the grant's canonical form, its fingerprint and the id of the Schedule A wording it was
 * written in. Written once.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons the statement log is (see
 * `STATEMENT_LOG_DDL`): the legal-body schema step never sees it, `migrate` creates it once
 * `legal_bodies` exists, and its foreign key holds in place every order it has a row for. Named off
 * the `legal_bod` prefix, as `agreement_adoptions` and `treasury_declarations` are, so a listing of
 * the legal-body tables by that prefix still finds exactly them.
 *
 * WITHOUT ROWID: the primary key is the row's only identity, so no INSERT can name a rowid and
 * REPLACE a stored row through it. The triggers refuse an UPDATE, a DELETE, and an INSERT that is
 * not after the order's latest row (by number, then version); the in-order trigger refuses an
 * INSERT over an existing key too, before any conflict resolution, so a REPLACE never reaches it,
 * and the rows of an order are in the order they were made.
 *
 * No state column: whether a grant is in force follows from the order's state, from later rows and
 * from the grant's changes, and a stored state would be a second truth. A narrowing adds the
 * grant's next version here; the Guardian's signed act of each narrowing or revocation is a row of
 * `charter_grant_changes`, whose triggers (one of them on this table) hold the grant's lineage.
 *
 * The shapes. The number and the version are whole numbers from 1. The canonical text is ASCII
 * (its length in bytes is its length in characters), of 2 to 4096 characters. The digest is `0x`
 * and 64 LOWER-CASE hex digits. The wording is the id of a Schedule A wording, of 1 to 40
 * characters.
 */
const CHARTER_GRANTS_DDL = `
  CREATE TABLE IF NOT EXISTS charter_grants (
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    grant_number  INTEGER NOT NULL CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    grant_version INTEGER NOT NULL CHECK (typeof(grant_version) = 'integer' AND grant_version >= 1),
    canonical     TEXT NOT NULL CHECK (typeof(canonical) = 'text'
      AND length(CAST(canonical AS BLOB)) = length(canonical) AND length(canonical) BETWEEN 2 AND 4096),
    digest        TEXT NOT NULL CHECK (${sqlIsHash("digest")}),
    wording       TEXT NOT NULL CHECK (typeof(wording) = 'text' AND length(wording) BETWEEN 1 AND 40),
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (legal_body_id, grant_number, grant_version)
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS trg_charter_grants_no_update
  BEFORE UPDATE ON charter_grants
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_grants_no_delete
  BEFORE DELETE ON charter_grants
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_grants_in_order
  BEFORE INSERT ON charter_grants FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grants
                WHERE legal_body_id = NEW.legal_body_id
                  AND (grant_number > NEW.grant_number
                    OR (grant_number = NEW.grant_number AND grant_version >= NEW.grant_version)))
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants is append-only: a row comes after the order''s latest, in order');
  END;
`;

/**
 * THE FIRST PUBLICATIONS OF A LEGAL BODY'S CHARTER (see `charterPublicationRepository.ts`): one row
 * per legal body and text, saying when this record first showed that text. Written once.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons the statement log is (see
 * `STATEMENT_LOG_DDL`): the legal-body schema step never sees it, `migrate` creates it once
 * `legal_bodies` exists, and its foreign key holds in place every legal body it has a row for.
 * Named off the `legal_bod` prefix, as `charter_grants` is, so a listing of the legal-body tables
 * by that prefix still finds exactly them.
 *
 * The key holds the manifest hash, which names the text: a text amended later is another manifest,
 * so another row, with no change to this table.
 *
 * WITHOUT ROWID: the primary key is the row's only identity, so no INSERT can name a rowid and
 * REPLACE a stored row through it. The triggers refuse an UPDATE, a DELETE, and an INSERT over a
 * stored key; that last one fires before any conflict resolution, so a REPLACE never reaches a
 * stored row.
 *
 * The shapes. The manifest hash is `0x` and 64 LOWER-CASE hex digits. `published_at` is unix
 * SECONDS.
 */
const CHARTER_PUBLICATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS charter_publications (
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    manifest_hash TEXT NOT NULL CHECK (${sqlIsHash("manifest_hash")}),
    published_at  INTEGER NOT NULL CHECK (${sqlIsSeconds("published_at")}),
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (legal_body_id, manifest_hash)
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS trg_charter_publications_no_update
  BEFORE UPDATE ON charter_publications
  BEGIN
    SELECT RAISE(ABORT, 'charter_publications is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_publications_no_delete
  BEFORE DELETE ON charter_publications
  BEGIN
    SELECT RAISE(ABORT, 'charter_publications is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_publications_no_replace
  BEFORE INSERT ON charter_publications FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_publications
                WHERE legal_body_id = NEW.legal_body_id AND manifest_hash = NEW.manifest_hash)
  BEGIN
    SELECT RAISE(ABORT, 'charter_publications is written once');
  END;
`;

/**
 * THE CHANGES OF AN ORDER'S GRANTS (see `charterGrantChangeRepository.ts`): one row per narrowing
 * or revocation of a grant, holding the Guardian's signed act (the grant and the version it
 * changes, that version's digest, the digest of the version a narrowing makes, the Guardian, the
 * time the message was issued, the signature, the digest it covers, the words signed) and the time
 * the change was written. Written once.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons the statement log is (see
 * `STATEMENT_LOG_DDL`): the legal-body schema step never sees it, `migrate` creates it once
 * `legal_bodies` exists, and its foreign key holds in place every legal body it has a row for.
 * Named off the `legal_bod` prefix, as `charter_grants` is, so a listing of the legal-body tables
 * by that prefix still finds exactly them.
 *
 * WITHOUT ROWID: the primary key is the row's only identity, so no INSERT can name a rowid and
 * REPLACE a stored row through it. The triggers refuse an UPDATE, a DELETE, and an INSERT over a
 * stored key (a version of a grant is changed once); that last one fires before any conflict
 * resolution, so a REPLACE never reaches a stored row.
 *
 * The triggers also hold a grant's lineage: a change always changes the latest version of its
 * grant, and a revoked grant takes no further change and no further version. Before an INSERT they
 * refuse a change of a grant that has a revocation; a revocation unless `charter_grants` holds the
 * version it names with the digest it names, and no later version; and a narrowing unless
 * `charter_grants` holds the version it names with the digest it names, the next version with
 * `to_digest`, and no later version. So a narrowing writes the grant's next version first, then its
 * change, in one transaction. One more trigger, on `charter_grants`, refuses a version of a grant
 * that has a revocation; it is here, after the table it reads.
 *
 * `charter_grants` has no column for a change: version N + 1 is the version that changes version N,
 * and what a version number cannot hold (the signature, the time, a revocation) is here. A stored
 * row of that write-once table is never altered.
 *
 * The shapes. The number and the version are whole numbers from 1. The hashes are `0x` and 64
 * LOWER-CASE hex digits; `to_digest` is one for a narrowing and NULL for a revocation. The
 * Guardian is an address in lower case. The times are unix SECONDS. The signature and its signer's
 * three columns are held as `agreement_adoptions` holds them, none with a DEFAULT: 65 bytes for a
 * `key`, whose `signer_key` is the Guardian; 65 to 65,536 for a `contract`, which carries the block
 * it was checked at and whose `signer_key` is never the Guardian. As there, that this key was the
 * account's owner at that block, and that the account answered for the signature, are the writer's
 * to prove, not the table's. The words are ASCII (their length in bytes is their length in
 * characters), of 1 to 2000 characters. A table made before those columns is rebuilt in place to
 * this definition (`migrateGrantChangeSignerKind`), every row a key's, signed by its Guardian.
 */
const CHARTER_GRANT_CHANGES_DDL = `
  CREATE TABLE IF NOT EXISTS charter_grant_changes (
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    grant_number  INTEGER NOT NULL CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    from_version  INTEGER NOT NULL CHECK (typeof(from_version) = 'integer' AND from_version >= 1),
    kind          TEXT NOT NULL CHECK (kind IN ('narrowed', 'revoked')),
    from_digest   TEXT NOT NULL CHECK (${sqlIsHash("from_digest")}),
    to_digest     TEXT,
    guardian      TEXT NOT NULL CHECK (${sqlIsAddress("guardian")}
      AND substr(guardian, 3) NOT GLOB '*[^0-9a-f]*'),
    issued_at     INTEGER NOT NULL CHECK (${sqlIsSeconds("issued_at")}),
    signature     TEXT NOT NULL CHECK (typeof(signature) = 'text' AND signature GLOB '0x*'
      AND length(CAST(signature AS BLOB)) = length(signature)
      AND length(signature) BETWEEN 132 AND 131074 AND length(signature) % 2 = 0
      AND substr(signature, 3) NOT GLOB '*[^0-9a-f]*'),
    signed_digest TEXT NOT NULL CHECK (${sqlIsHash("signed_digest")}),
    statement     TEXT NOT NULL CHECK (typeof(statement) = 'text'
      AND length(CAST(statement AS BLOB)) = length(statement) AND length(statement) BETWEEN 1 AND 2000),
    changed_at    INTEGER NOT NULL CHECK (${sqlIsSeconds("changed_at")}),
    signer_kind   TEXT NOT NULL CHECK (signer_kind IN ('key', 'contract')),
    signature_checked_block INTEGER CHECK (signature_checked_block IS NULL
      OR (typeof(signature_checked_block) = 'integer' AND signature_checked_block > 0)),
    signer_key    TEXT NOT NULL CHECK (${sqlIsAddress("signer_key")}
      AND substr(signer_key, 3) NOT GLOB '*[^0-9a-f]*'
      AND signer_key <> '0x0000000000000000000000000000000000000000'),
    CHECK ((kind = 'narrowed' AND to_digest IS NOT NULL AND (${sqlIsHash("to_digest")}))
        OR (kind = 'revoked' AND to_digest IS NULL)),
    CHECK ((signer_kind = 'contract') = (signature_checked_block IS NOT NULL)),
    CHECK (signer_kind = 'contract' OR length(signature) = 132),
    CHECK ((signer_kind = 'key') = (signer_key = lower(guardian))),
    PRIMARY KEY (legal_body_id, grant_number, from_version)
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS trg_charter_grant_changes_no_update
  BEFORE UPDATE ON charter_grant_changes
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_grant_changes_no_delete
  BEFORE DELETE ON charter_grant_changes
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_grant_changes_no_replace
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grant_changes
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND from_version = NEW.from_version)
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes is append-only: a version of a grant is changed once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_grant_changes_not_after_revocation
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grant_changes
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND kind = 'revoked')
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes: a revoked grant takes no further change');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_grant_changes_revoke_latest
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN NEW.kind = 'revoked' AND (
    NOT EXISTS (SELECT 1 FROM charter_grants
                 WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                   AND grant_version = NEW.from_version AND digest = NEW.from_digest)
    OR EXISTS (SELECT 1 FROM charter_grants
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND grant_version > NEW.from_version))
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes: a revocation names the latest version of its grant and its digest');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_charter_grant_changes_narrow_next
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN NEW.kind = 'narrowed' AND (
    NOT EXISTS (SELECT 1 FROM charter_grants
                 WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                   AND grant_version = NEW.from_version AND digest = NEW.from_digest)
    OR NOT EXISTS (SELECT 1 FROM charter_grants
                    WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                      AND grant_version = NEW.from_version + 1 AND digest = NEW.to_digest)
    OR EXISTS (SELECT 1 FROM charter_grants
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND grant_version > NEW.from_version + 1))
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes: a narrowing names a version and its digest, and the next version, the latest, and its digest');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_charter_grants_not_after_revocation
  BEFORE INSERT ON charter_grants FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grant_changes
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND kind = 'revoked')
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants: a revoked grant takes no further version');
  END;
`;

/** The smallest time in unix MILLISECONDS the funnel's tables take: past the largest value the
 *  seconds columns take. */
const MIN_MILLIS = 100_000_000_000;
/** Unix MILLISECONDS: past the largest value the seconds columns take, so a time in seconds is
 *  refused rather than stored as a day in 1970. */
const sqlIsMillis = (column: string) =>
  `typeof(${column}) = 'integer' AND ${column} BETWEEN ${MIN_MILLIS} AND ${Number.MAX_SAFE_INTEGER}`;

/**
 * THE FUNNEL'S TWO TABLES (`funnel:export`, design §6.14), which nothing else reads:
 *
 *  - `tenant_first_seen`: an account's first sign-in, one row per account, written by
 *    `POST /auth/verify` with INSERT OR IGNORE, so the time never moves
 *    (`tenantFirstSeenRepository.ts`). `account_id` is the account's id, of either shape
 *    (`sqlIsAccountId`), in the session's spelling: a legacy id checksummed, one spelling per
 *    account. The column was `address`, and held an address only: a table made before is rebuilt
 *    in place with the column renamed (`migrateFirstSeenAccountId`).
 *  - `statement_reads`: the reads of a legal body's public statement, one row per body, UTC day,
 *    caller kind and caller, written by the by-agent route with INSERT OR IGNORE
 *    (`statementReadRepository.ts`). The caller is stored only as sha256 of the limiter's key, the
 *    day and FUNNEL_SALT: the key itself (a client's network address) is never stored.
 *    `statement_log` cannot hold them: it skips a statement whose claims did not change.
 *
 * Outside `LEGAL_BODIES_DDL`, as `statement_log` is, and created after the legal-body schema step
 * because `statement_reads` references `legal_bodies`. Not write-once: they hold measurements, and
 * an erasure must be able to delete an account's row. The times are unix MILLISECONDS, the day
 * `YYYY-MM-DD` (a real day: `date(day)` gives it back unchanged) and the hash `0x` and 64
 * lower-case hex digits.
 *
 * WHEN EACH BEGAN, in `meta`, so the export prints no zero for a week nothing was recorded in:
 * `funnel_first_seen_since` is written by `migrate` when it creates `tenant_first_seen` (unix
 * milliseconds, as text); `funnel_statement_reads_since` by the API's first salted boot, or by the
 * first read row recorded on a database salted before that write existed
 * (`statementReadRepository.ts`), since reads are recorded only where FUNNEL_SALT is set. When
 * `migrate` creates `tenant_first_seen` on a database that already knows accounts, it fills them in
 * at their earliest times (`backfillTenantFirstSeen`), and the date is the earliest of those; the
 * same transaction writes `funnel_first_seen_recorded_since`, the migrate's own time: before it,
 * the stage counts each account's earliest stored row, a lower bound, not its first sign-in.
 */
const FUNNEL_DDL = `
  CREATE TABLE IF NOT EXISTS tenant_first_seen (
    account_id    TEXT PRIMARY KEY NOT NULL CHECK (${sqlIsAccountId("account_id")}),
    first_seen_at INTEGER NOT NULL CHECK (${sqlIsMillis("first_seen_at")})
  );

  CREATE TABLE IF NOT EXISTS statement_reads (
    legal_body_id   TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    day             TEXT NOT NULL CHECK (typeof(day) = 'text' AND length(CAST(day AS BLOB)) = 10
      AND length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND date(day) IS day),
    caller_kind     TEXT NOT NULL CHECK (caller_kind IN ('owner', 'anonymous')),
    caller_day_hash TEXT NOT NULL CHECK (${sqlIsHash("caller_day_hash")}),
    first_read_at   INTEGER NOT NULL CHECK (${sqlIsMillis("first_read_at")}),
    PRIMARY KEY (legal_body_id, day, caller_kind, caller_day_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_statement_reads_day ON statement_reads(day);
`;

/**
 * THE TREASURY OF RECORD (see `legalBodyTreasuryRepository.ts`): what the guardian of a linked
 * legal body declared about the wallet its agent pays from, one row per declaration, append-only.
 * The latest row of a body, by `declared_at`, is its record; a new attach appends a row.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons the statement log is (see
 * `STATEMENT_LOG_DDL`): the legal-body schema step never sees it, `migrate` creates it once
 * `legal_bodies` exists, and its foreign key holds in place every body it has a row for. Named off
 * the `legal_bod` prefix for the same reason, so a listing of the legal-body tables by that prefix
 * still finds exactly them.
 *
 * WITHOUT ROWID: the primary key is the row's only identity, so no INSERT can name a rowid and
 * REPLACE a stored row through it. The triggers refuse an UPDATE, a DELETE, and an INSERT that is
 * not after the body's latest declaration, which also refuses one over an existing key: so a
 * REPLACE never reaches its conflict resolution, and the rows of a body are in the order they
 * were made.
 *
 * The shapes. The address is `0x` and 40 hex digits, never the zero address in any casing. The
 * provider is one of four, and only `other` has a name, of 1 to 80 characters. The link is
 * `https://` and at most 300 characters. The registry transaction hash, when there is one, is
 * `0x` and 64 lower-case hex digits. `declared_at` is unix SECONDS. Only the guardian declares.
 */
const TREASURY_DECLARATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS treasury_declarations (
    legal_body_id      TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    address            TEXT NOT NULL CHECK (${sqlIsAddress("address")}
      AND lower(address) <> '0x0000000000000000000000000000000000000000'),
    provider           TEXT NOT NULL
      CHECK (provider IN ('crossmint', 'circle', 'other', 'own_key')),
    provider_name      TEXT CHECK (provider_name IS NULL OR (typeof(provider_name) = 'text'
      AND length(provider_name) BETWEEN 1 AND 80)),
    limits_readable_at TEXT CHECK (limits_readable_at IS NULL OR (typeof(limits_readable_at) = 'text'
      AND length(CAST(limits_readable_at AS BLOB)) = length(limits_readable_at)
      AND length(limits_readable_at) BETWEEN 9 AND 300
      AND substr(limits_readable_at, 1, 8) = 'https://')),
    declared_by        TEXT NOT NULL DEFAULT 'guardian' CHECK (declared_by = 'guardian'),
    declared_at        INTEGER NOT NULL CHECK (${sqlIsSeconds("declared_at")}),
    registry_tx_hash   TEXT CHECK (registry_tx_hash IS NULL OR (${sqlIsHash("registry_tx_hash")})),
    created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (legal_body_id, declared_at),
    CHECK ((provider = 'other') = (provider_name IS NOT NULL))
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS trg_treasury_declarations_no_update
  BEFORE UPDATE ON treasury_declarations
  BEGIN
    SELECT RAISE(ABORT, 'treasury_declarations is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_treasury_declarations_no_delete
  BEFORE DELETE ON treasury_declarations
  BEGIN
    SELECT RAISE(ABORT, 'treasury_declarations is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_treasury_declarations_in_order
  BEFORE INSERT ON treasury_declarations FOR EACH ROW
  WHEN NEW.declared_at <= (SELECT MAX(declared_at) FROM treasury_declarations
                            WHERE legal_body_id = NEW.legal_body_id)
  BEGIN
    SELECT RAISE(ABORT, 'treasury_declarations is append-only: a declaration comes after the body''s latest, in order');
  END;
`;

/** A whole number written in canonical decimal, of at most 78 digits (the width of a uint256): the
 *  agentId's own spelling rule (`sqlIsAgentId`), for the pot's salt number and its ceiling. */
const sqlIsCanonicalDecimal = (column: string) => sqlIsAgentId(column);

/**
 * THE COMPANY'S POT (see `legalBodyPotRepository.ts`): what the guardian of a legal body noted
 * about the company's pot, one row per note, append-only. A `declared` row notes the pot's address
 * with the birth details the server recomputed it from (the salt number, the agent's key it was
 * set up for, its first ceiling), the version of the declaration the guardian ticked, and the
 * Guardian Wallet the pot was made for, its only owner (`guardian`); a `removed` row takes the pot
 * of that address off the public record and holds none of the five. A table made before the
 * guardian's column is rebuilt in place to this definition (`migratePotGuardian`), each declared
 * row given its order's guardian, the wallet its address was computed from.
 * It is the pot's whole history: the body's latest row, by `declared_at`, says what is on the
 * record; earlier `declared` rows are former pots.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons the statement log is (see
 * `STATEMENT_LOG_DDL`): the legal-body schema step never sees it, `migrate` creates it once
 * `legal_bodies` exists, and its foreign key holds in place every body it has a row for. Named off
 * the `legal_bod` prefix for the same reason, so a listing of the legal-body tables by that prefix
 * still finds exactly them.
 *
 * WITHOUT ROWID: the primary key is the row's only identity, so no INSERT can name a rowid and
 * REPLACE a stored row through it. The triggers refuse an UPDATE, a DELETE, and an INSERT that is
 * not after the body's latest note, which also refuses one over an existing key: so a REPLACE
 * never reaches its conflict resolution, and the rows of a body are in the order they were made.
 *
 * ONE LEGAL BODY PER ADDRESS (Ruling R29). A last trigger refuses a `declared` row of an address,
 * compared in lower case, that another body has a `declared` row of: a second line behind the
 * note door, which checks the same inside its own write (`legalBody/pot.ts`). A body's own
 * address noted again (a put-back, a repeated note) is not refused. `IF NOT EXISTS`, like the
 * others: a database made before it gains it at the next boot, and the rows it already holds are
 * left as they are.
 *
 * The shapes. The address, the first key and the guardian are `0x` and 40 hex digits, never the
 * zero address in any casing. The salt number and the ceiling are whole numbers in canonical
 * decimal, of at most 78 digits; a ceiling is never 0. The declaration's version is 1 to 40
 * characters. `declared_at` is unix SECONDS. Only the guardian notes. The index finds the bodies
 * that declared an address.
 */
const POT_DECLARATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS pot_declarations (
    legal_body_id       TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    act                 TEXT NOT NULL CHECK (act IN ('declared', 'removed')),
    address             TEXT NOT NULL CHECK (${sqlIsAddress("address")}
      AND lower(address) <> '0x0000000000000000000000000000000000000000'),
    salt_nonce          TEXT CHECK (salt_nonce IS NULL OR (${sqlIsCanonicalDecimal("salt_nonce")})),
    birth_agent_wallet  TEXT CHECK (birth_agent_wallet IS NULL OR (${sqlIsAddress("birth_agent_wallet")}
      AND lower(birth_agent_wallet) <> '0x0000000000000000000000000000000000000000')),
    birth_ceiling_units TEXT CHECK (birth_ceiling_units IS NULL
      OR (${sqlIsCanonicalDecimal("birth_ceiling_units")} AND birth_ceiling_units <> '0')),
    declaration_version TEXT CHECK (declaration_version IS NULL
      OR (typeof(declaration_version) = 'text' AND length(declaration_version) BETWEEN 1 AND 40)),
    declared_by         TEXT NOT NULL DEFAULT 'guardian' CHECK (declared_by = 'guardian'),
    declared_at         INTEGER NOT NULL CHECK (${sqlIsSeconds("declared_at")}),
    created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    guardian            TEXT CHECK (guardian IS NULL OR (${sqlIsAddress("guardian")}
      AND lower(guardian) <> '0x0000000000000000000000000000000000000000')),
    PRIMARY KEY (legal_body_id, declared_at),
    CHECK ((act = 'declared' AND salt_nonce IS NOT NULL AND birth_agent_wallet IS NOT NULL
             AND birth_ceiling_units IS NOT NULL AND declaration_version IS NOT NULL
             AND guardian IS NOT NULL)
        OR (act = 'removed' AND salt_nonce IS NULL AND birth_agent_wallet IS NULL
             AND birth_ceiling_units IS NULL AND declaration_version IS NULL
             AND guardian IS NULL))
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_pot_declarations_declared_address
    ON pot_declarations(address, declared_at) WHERE act = 'declared';

  CREATE TRIGGER IF NOT EXISTS trg_pot_declarations_no_update
  BEFORE UPDATE ON pot_declarations
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_pot_declarations_no_delete
  BEFORE DELETE ON pot_declarations
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_pot_declarations_in_order
  BEFORE INSERT ON pot_declarations FOR EACH ROW
  WHEN NEW.declared_at <= (SELECT MAX(declared_at) FROM pot_declarations
                            WHERE legal_body_id = NEW.legal_body_id)
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations is append-only: a note comes after the body''s latest, in order');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_pot_declarations_one_body
  BEFORE INSERT ON pot_declarations FOR EACH ROW
  WHEN NEW.act = 'declared' AND EXISTS (SELECT 1 FROM pot_declarations
                                         WHERE act = 'declared'
                                           AND lower(address) = lower(NEW.address)
                                           AND legal_body_id <> NEW.legal_body_id)
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations: an address belongs to one legal body');
  END;
`;

/**
 * THE SCREENINGS (see `screeningRepository.ts`): every check of a subject (a person, a company's
 * name, a wallet) and every operator's decision on a possible match, one row each, append-only. A
 * `screened` row is a verdict: the account, the kind and key of the subject (the address in lower
 * case, the SHA-256 of the canonical name, `guardian` for the person), the moment, the provider
 * and its scope, `clear` or `hit`, and for a hit the ids and scores of at most twenty list
 * entries, never a name and never the provider's answer. A hit with no entry stores `[]`, never
 * NULL, so every hit reads one shape; a clear row stores NULL. A hit is `partial` (1) when the
 * provider matched more than the client could pass on (an entry it could not read, or more than
 * twenty, which the name and wallet screeners see by asking for twenty-one results): such a hit is
 * never carried, and only a hit can be partial. A `decided` row is an operator's `cleared` or `confirmed` on the hit
 * it `decides`, with a reason code, a reason, the operator and the OS user, and the hit's account,
 * kind and key copied. A verdict of the moment `operator` may carry the operator and the OS user
 * who ran it, both or neither; no other verdict does. A subject's state is derived from its rows by
 * the repository, never stored. `at` is unix MILLISECONDS.
 *
 * The four triggers are those of `company_checks`: no UPDATE, no DELETE, no INSERT over an
 * existing id, and an id written out by hand is at most the next one. The no-replace guard relies
 * on `CHECK (screening_id > 0)`: for an automatic id SQLite shows a BEFORE INSERT trigger a
 * placeholder (-1), which must never match a stored row. `screening_id` is the rowid, so the guard
 * covers the rowid too, and no other index is unique. One more trigger on this table, in
 * `SCREENING_NAMES_DDL`, deletes a sealed name from that table; it changes no row of this one.
 *
 * The two foreign keys point into the table itself, at rows that can never go away.
 *
 * Once a database holds this table, an edit of this text changes nothing there
 * (`CREATE TABLE IF NOT EXISTS`): a change of a column or of a CHECK then needs a step of
 * `migrate` that rebuilds the table.
 */
const SCREENINGS_DDL = `
  CREATE TABLE IF NOT EXISTS screenings (
    screening_id     INTEGER PRIMARY KEY AUTOINCREMENT CHECK (screening_id > 0),
    act              TEXT NOT NULL CHECK (act IN ('screened','decided')),
    tenant_id        TEXT NOT NULL CHECK (tenant_id = lower(tenant_id)),
    subject_kind     TEXT NOT NULL CHECK (subject_kind IN ('person','company_name','wallet')),
    subject_key      TEXT NOT NULL CHECK (subject_key = lower(subject_key) AND length(subject_key) BETWEEN 1 AND 80),
    moment           TEXT CHECK (moment IN ('door','recheck','operator','identity_check')),
    provider         TEXT CHECK (provider IN ('opensanctions','trm','sandbox')),
    provider_scope   TEXT,
    result           TEXT NOT NULL CHECK (result IN ('clear','hit','cleared','confirmed')),
    matches          TEXT,                                   -- JSON array, a hit only, at most 20 entries
    partial          INTEGER NOT NULL DEFAULT 0 CHECK (partial IN (0, 1)),  -- 1: a hit missing some entries
    carried_from     INTEGER REFERENCES screenings(screening_id),
    decides          INTEGER REFERENCES screenings(screening_id),
    reason_code      TEXT, reason TEXT, operator TEXT, operator_os_user TEXT,
    environment      TEXT NOT NULL CHECK (environment IN ('sandbox','production')),
    at               INTEGER NOT NULL,                       -- unix milliseconds
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((act = 'screened' AND result IN ('clear','hit') AND moment IS NOT NULL AND provider IS NOT NULL
              AND decides IS NULL AND (operator IS NULL OR moment = 'operator')
              AND ((operator IS NULL) = (operator_os_user IS NULL))
              AND (result = 'hit' OR (matches IS NULL AND carried_from IS NULL)))
        OR (act = 'decided' AND result IN ('cleared','confirmed') AND decides IS NOT NULL AND reason_code IS NOT NULL
              AND reason IS NOT NULL AND operator IS NOT NULL AND operator_os_user IS NOT NULL
              AND moment IS NULL AND provider IS NULL AND matches IS NULL AND carried_from IS NULL)),
    CHECK (partial = 0 OR result = 'hit')
  );
  CREATE INDEX IF NOT EXISTS idx_screenings_subject ON screenings(tenant_id, subject_kind, subject_key, screening_id);
  CREATE INDEX IF NOT EXISTS idx_screenings_decides ON screenings(decides) WHERE decides IS NOT NULL;

  CREATE TRIGGER IF NOT EXISTS trg_screenings_no_update
  BEFORE UPDATE ON screenings
  BEGIN
    SELECT RAISE(ABORT, 'screenings is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_screenings_no_delete
  BEFORE DELETE ON screenings
  BEGIN
    SELECT RAISE(ABORT, 'screenings is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_screenings_no_replace
  BEFORE INSERT ON screenings FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM screenings WHERE screening_id = NEW.screening_id)
  BEGIN
    SELECT RAISE(ABORT, 'screenings is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_screenings_next_id
  BEFORE INSERT ON screenings FOR EACH ROW
  WHEN NEW.screening_id > (SELECT IFNULL(MAX(screening_id), 0) FROM screenings) + 1
  BEGIN
    SELECT RAISE(ABORT, 'screenings: ids are assigned in order');
  END;
`;

/**
 * THE ACCESS LIST (see `accessListRepository.ts`, read by `src/access/access.ts`): the sign-in
 * wallets an operator put on the list, one row per account, keyed by the account id (the wallet,
 * EIP-55 checksummed, as a session spells it). `label` is the operator's short note, `added_by`
 * and `added_os_user` who added it. A removal is kept, not deleted: its four fields are set
 * together or not at all, and a row is on the list while they are unset. An address added again
 * reuses its row. Times are unix MILLISECONDS.
 *
 * Once a database holds this table, an edit of this text changes nothing there
 * (`CREATE TABLE IF NOT EXISTS`): a change of a column or of the CHECK then needs a step of
 * `migrate` that rebuilds the table.
 */
const ACCESS_LIST_DDL = `
  CREATE TABLE IF NOT EXISTS access_list (
    address          TEXT PRIMARY KEY,     -- the account id: the sign-in wallet, EIP-55 checksummed
    label            TEXT NOT NULL,
    added_at         INTEGER NOT NULL,     -- unix milliseconds, as are the other times
    added_by         TEXT NOT NULL,
    added_os_user    TEXT NOT NULL,
    removed_at       INTEGER,
    removed_by       TEXT,
    removed_os_user  TEXT,
    removed_reason   TEXT,
    CHECK ((removed_at IS NULL) = (removed_by IS NULL)
       AND (removed_at IS NULL) = (removed_os_user IS NULL)
       AND (removed_at IS NULL) = (removed_reason IS NULL))
  );
`;

/**
 * THE WORLD ID EXCEPTION LIST (see `worldIdExceptionRepository.ts`): the wallets whose account Novi
 * Corpus admits without World ID, one row per wallet, keyed by the wallet (`address`, never an
 * account id) as `access_list` is. `reference` is the nullifier of the human record of the
 * wallet's account (`guardian_verifications`, credential `novi_exception`): drawn at random at the
 * first add, never the address, and kept by the row through a removal and a new add. `environment` and `label`, `reason`, `added_by` and
 * `added_os_user` are those of the latest add. A removal is kept, not deleted, as on the access
 * list: its four fields are set together or not at all, and a row is active while they are unset.
 *
 * `world_id_exception_changes` is the history: one line per write that changed the list, written
 * in that write's transaction, never updated. A removal's line has no label and carries the
 * environment of the row it removes. Times are unix MILLISECONDS.
 *
 * Once a database holds these tables, an edit of this text changes nothing there
 * (`CREATE TABLE IF NOT EXISTS`): a change of a column or of a CHECK then needs a step of `migrate`
 * that rebuilds the table. So the comment on `address` inside the table text below, which still
 * calls it the account id, is of the build that made the table and is kept as written: an edit of
 * it would make the stored text of every table made before differ from a fresh database's. The
 * column holds the wallet.
 */
const WORLD_ID_EXCEPTIONS_DDL = `
  CREATE TABLE IF NOT EXISTS world_id_exceptions (
    address          TEXT PRIMARY KEY,     -- the account id: the sign-in wallet, EIP-55 checksummed
    reference        TEXT NOT NULL UNIQUE, -- the human record's reference: random, never the address
    environment      TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    label            TEXT NOT NULL,
    reason           TEXT NOT NULL,
    added_at         INTEGER NOT NULL,     -- unix milliseconds, as are the other times
    added_by         TEXT NOT NULL,
    added_os_user    TEXT NOT NULL,
    removed_at       INTEGER,
    removed_by       TEXT,
    removed_os_user  TEXT,
    removed_reason   TEXT,
    CHECK ((removed_at IS NULL) = (removed_by IS NULL)
       AND (removed_at IS NULL) = (removed_os_user IS NULL)
       AND (removed_at IS NULL) = (removed_reason IS NULL))
  );
  CREATE TABLE IF NOT EXISTS world_id_exception_changes (
    change_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    address      TEXT NOT NULL,
    act          TEXT NOT NULL CHECK (act IN ('added', 'removed')),
    at           INTEGER NOT NULL,
    by           TEXT NOT NULL,
    os_user      TEXT NOT NULL,
    label        TEXT,
    reason       TEXT NOT NULL,
    environment  TEXT NOT NULL CHECK (environment IN ('sandbox', 'production'))
  );
  CREATE INDEX IF NOT EXISTS idx_world_id_exception_changes_address
    ON world_id_exception_changes(address, change_id);
`;

/**
 * THE SEALED NAMES (see `src/screening/sealedName.ts`): for a company name's hit, the name the
 * check sent, sealed under the PII key (`ciphertext` holds the GCM tag at its end, `iv`, `key_id`),
 * one row per hit, keyed by the hit's `screening_id`, with `sealed_at` the hit's `at` (unix
 * MILLISECONDS). The `screenings` table itself still holds no name.
 *
 * A copy is written once (no UPDATE, no INSERT over an existing copy, a REPLACE included), and only
 * for a company name's hit that is neither carried nor decided: a hit that holds and waits for its
 * decision. The clearance of the hit deletes it, in the statement that writes the decided row,
 * whoever writes that row (`trg_screenings_cleared_erases_name`). A confirmation keeps it, sealed,
 * with no end date: a later clearance of the same hit still deletes it. No later verdict of the
 * same name deletes a copy, since none lifts the hold (`screeningRepository.ts`). The hourly
 * re-check deletes the copies of undecided hits older than their limit, and any copy of a cleared
 * hit that is still there.
 *
 * `trg_screenings_later_verdict_erases_name` belonged to an earlier rule, under which a later
 * verdict of the same name ended the hold. It is dropped where a database still has it: it would
 * erase the copy of a hit that still holds.
 *
 * `trg_screenings_decided_erases_name` belonged to an earlier rule, under which a confirmation
 * deleted the copy too. It is dropped where a database still has it: it would erase the name of a
 * confirmed hit.
 *
 * A delete is allowed on purpose: it is the erasure.
 *
 * A start reads this text for what to check (`screeningNamesSchemaOf`): every object is created
 * with `CREATE TABLE|TRIGGER|INDEX IF NOT EXISTS`, every earlier trigger dropped with
 * `DROP TRIGGER IF EXISTS`. A CREATE or a DROP of another shape, a qualified name or a name not in
 * lower case stops the start. A statement of another kind (an ALTER, an INSERT) is not read here,
 * and would run only when a CREATE or a DROP is due: it belongs in a step of `migrate`, not in
 * this text.
 */
export const SCREENING_NAMES_DDL = `
  CREATE TABLE IF NOT EXISTS screening_names (
    screening_id INTEGER PRIMARY KEY REFERENCES screenings(screening_id),
    ciphertext   BLOB NOT NULL CHECK (typeof(ciphertext) = 'blob' AND length(ciphertext) BETWEEN 17 AND 1216),
    iv           BLOB NOT NULL CHECK (typeof(iv) = 'blob' AND length(iv) = 12),
    key_id       TEXT NOT NULL CHECK (typeof(key_id) = 'text' AND length(key_id) BETWEEN 1 AND 64),
    sealed_at    INTEGER NOT NULL CHECK (typeof(sealed_at) = 'integer' AND sealed_at >= 0)  -- unix milliseconds
  );
  CREATE TRIGGER IF NOT EXISTS trg_screening_names_no_update
  BEFORE UPDATE ON screening_names
  BEGIN
    SELECT RAISE(ABORT, 'screening_names: a sealed name is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_screening_names_no_replace
  BEFORE INSERT ON screening_names FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM screening_names WHERE screening_id = NEW.screening_id)
  BEGIN
    SELECT RAISE(ABORT, 'screening_names: a sealed name is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_screening_names_open_hit_only
  BEFORE INSERT ON screening_names FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM screenings s
                    WHERE s.screening_id = NEW.screening_id AND s.act = 'screened' AND s.result = 'hit'
                      AND s.subject_kind = 'company_name' AND s.carried_from IS NULL)
    OR EXISTS (SELECT 1 FROM screenings d WHERE d.decides = NEW.screening_id)
  BEGIN
    SELECT RAISE(ABORT, 'screening_names: kept for an undecided company name hit only');
  END;
  DROP TRIGGER IF EXISTS trg_screenings_decided_erases_name;
  CREATE TRIGGER IF NOT EXISTS trg_screenings_cleared_erases_name
  AFTER INSERT ON screenings FOR EACH ROW
  WHEN NEW.act = 'decided' AND NEW.result = 'cleared'
  BEGIN
    DELETE FROM screening_names WHERE screening_id = NEW.decides;
  END;
  DROP TRIGGER IF EXISTS trg_screenings_later_verdict_erases_name;
`;

/** An object a DDL leaves in place, as `sqlite_master` names it. */
export interface DdlObject {
  type: "table" | "trigger" | "index";
  name: string;
}

/**
 * What `ddl` leaves in place and what it drops, read from its own statements: every
 * `CREATE TABLE|TRIGGER|INDEX IF NOT EXISTS <name>`, and every `DROP TRIGGER IF EXISTS <name>`,
 * each name plain (letters, digits and `_`, not qualified by a schema) and in lower case, as
 * `sqlite_master` is compared with it. A start checks the database against these lists, so the
 * DDL is their only source. Nothing to drop is allowed. Throws when the text holds a CREATE or a
 * DROP of another shape, a qualified name or a name not in lower case, when it creates nothing, or
 * when a name comes twice: a DDL the start cannot read stops it, and is never skipped.
 */
export function screeningNamesSchemaOf(ddl: string): { kept: DdlObject[]; dropped: string[] } {
  const kept = [
    ...ddl.matchAll(/\bCREATE\s+(TABLE|TRIGGER|INDEX)\s+IF\s+NOT\s+EXISTS\s+(\w+)(?![\w$.])/gi),
  ].map((m) => ({ type: String(m[1]).toLowerCase() as DdlObject["type"], name: String(m[2]) }));
  const dropped = [...ddl.matchAll(/\bDROP\s+TRIGGER\s+IF\s+EXISTS\s+(\w+)(?![\w$.])/gi)].map((m) =>
    String(m[1]),
  );
  const words = (word: string) => (ddl.match(new RegExp(`\\b${word}\\b`, "gi")) ?? []).length;
  const names = [...kept.map((o) => o.name), ...dropped];
  if (
    kept.length === 0 ||
    words("CREATE") !== kept.length ||
    words("DROP") !== dropped.length ||
    new Set(names).size !== names.length ||
    names.some((name) => name !== name.toLowerCase())
  )
    throw new Error(
      "the sealed names' DDL cannot be read: each CREATE must be CREATE TABLE, TRIGGER or INDEX IF NOT EXISTS <name>, each DROP a DROP TRIGGER IF EXISTS <name>, each name plain and in lower case, with at least one CREATE and no name twice",
    );
  return { kept, dropped };
}

/**
 * The sealed names' step of `migrate`, as the funnel step does it: a look first, which takes no
 * write lock, so a start that finds every object of `ddl` in place and none of the triggers it
 * drops never waits for another process's write. When something is due, one IMMEDIATE
 * transaction runs the whole DDL: the drop of an earlier erasing trigger and the create of the
 * clearance's commit together, so no moment is left without the clearance's trigger, and every
 * statement, guarded, decides again under the write lock. `ddl` is the table's own unless a test
 * hands an edited one.
 */
export function applyScreeningNamesSchema(
  db: Database.Database,
  ddl: string = SCREENING_NAMES_DDL,
): void {
  const { kept, dropped } = screeningNamesSchemaOf(ddl);
  const look = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM sqlite_master
           WHERE type || ' ' || name IN (SELECT value FROM json_each(@kept))) AS present,
         (SELECT COUNT(*) FROM sqlite_master
           WHERE type = 'trigger' AND name IN (SELECT value FROM json_each(@dropped))) AS stale`,
    )
    .get({
      kept: JSON.stringify(kept.map((o) => `${o.type} ${o.name}`)),
      dropped: JSON.stringify(dropped),
    }) as { present: number; stale: number };
  if (look.present === kept.length && look.stale === 0) return;
  db.transaction(() => db.exec(ddl)).immediate();
}

/**
 * THE LINKS OF THE GUARDIAN'S NOTICES (see `grantNoticeLinkRepository.ts`): one row per link an
 * email to the Guardian carries. The notice sent before a grant is served for the Guardian
 * Wallet's signature carries a link of kind `signature`, which can cancel the request until the
 * creation of its legal body starts; the email on a narrowing or a revocation carries one of kind
 * `narrowed` or `revoked`, which can only report. Each row names the legal body and the grant the
 * notice is about (`grant_version`: the version asked for, or the version the change was made
 * from), when the link was made and when it stops working (30 days later), and when it cancelled
 * the request or reported it, if it did.
 *
 * The token is not kept in this table: it lives in the email's body, which the outbox holds while
 * the email waits or after it failed and clears once sent, and after the `#` of the link. This
 * table keeps its SHA-256 only, so a raw token (43 characters of base64url) can never be stored
 * here by mistake: the key is 64 lower-case hex characters.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons the statement log is (see
 * `STATEMENT_LOG_DDL`): the legal-body schema step never sees it, `migrate` creates it once
 * `legal_bodies` exists, and its foreign key holds in place every legal body it has a row for.
 *
 * The guards. The shapes: the hash; the kind; the grant's number and version, whole numbers from
 * 1; the times, unix SECONDS, the end after the start; a cancel only on a link of kind
 * `signature`. One trigger: a link keeps its facts, and its cancel and its report are each set
 * once. No trigger refuses a deletion: how long a link's row is kept is decided with the erasure
 * of a Guardian's records.
 */
const GRANT_NOTICE_LINKS_DDL = `
  CREATE TABLE IF NOT EXISTS grant_notice_links (
    token_hash    TEXT PRIMARY KEY,                    -- SHA-256 of the token, hex
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    kind          TEXT NOT NULL CHECK (kind IN ('signature', 'narrowed', 'revoked')),
    grant_number  INTEGER NOT NULL,
    grant_version INTEGER NOT NULL,                    -- the version asked for, or the version the change was made from
    created_at    INTEGER NOT NULL,                    -- unix seconds
    expires_at    INTEGER NOT NULL,                    -- created_at + 30 days
    cancelled_at  INTEGER,                             -- 'signature' only
    reported_at   INTEGER,
    CHECK (typeof(token_hash) = 'text' AND length(CAST(token_hash AS BLOB)) = 64
      AND length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
    CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    CHECK (typeof(grant_version) = 'integer' AND grant_version >= 1),
    CHECK (${sqlIsSeconds("created_at")}),
    CHECK (${sqlIsSeconds("expires_at")} AND expires_at > created_at),
    CHECK (cancelled_at IS NULL OR (kind = 'signature' AND ${sqlIsSeconds("cancelled_at")})),
    CHECK (reported_at IS NULL OR (${sqlIsSeconds("reported_at")}))
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS trg_grant_notice_links_set_once
  BEFORE UPDATE ON grant_notice_links FOR EACH ROW
  WHEN NEW.token_hash IS NOT OLD.token_hash OR NEW.legal_body_id IS NOT OLD.legal_body_id
    OR NEW.kind IS NOT OLD.kind OR NEW.grant_number IS NOT OLD.grant_number
    OR NEW.grant_version IS NOT OLD.grant_version OR NEW.created_at IS NOT OLD.created_at
    OR NEW.expires_at IS NOT OLD.expires_at
    OR (OLD.cancelled_at IS NOT NULL AND NEW.cancelled_at IS NOT OLD.cancelled_at)
    OR (OLD.reported_at IS NOT NULL AND NEW.reported_at IS NOT OLD.reported_at)
  BEGIN
    SELECT RAISE(ABORT, 'grant_notice_links: a link keeps its facts; its cancel and its report are each set once');
  END;
`;

/**
 * THE CURSOR OF THE READER OF A FACTORY'S CHANGES (`legalBody/changeNotices.ts`): for each chain
 * and legal-body factory, the next block the reader reads the factory's changes from. The reader
 * writes it once, at the head plus one, the first time it runs, and from then on moves it only
 * forward, to the block after a window it has read, in the transaction that notes the window's
 * changes on their orders (`SqliteLegalBodyNoticeCursorRepository`).
 *
 * Its own table, outside `LEGAL_BODIES_DDL`: the legal-body schema step never sees it, and it
 * references no table, so `migrate` creates it anywhere. The guards: the factory is an address
 * (the repository stores it checksummed, one spelling per factory), the block a whole number from
 * zero.
 */
const LEGAL_BODY_NOTICE_CURSOR_DDL = `
  CREATE TABLE IF NOT EXISTS legal_body_notice_cursor (
    chain_id   INTEGER NOT NULL,
    factory    TEXT NOT NULL CHECK (${sqlIsAddress("factory")}),
    next_block INTEGER NOT NULL CHECK (typeof(next_block) = 'integer' AND next_block >= 0),
    PRIMARY KEY (chain_id, factory)
  );
`;

/**
 * THE GUARDIAN'S WORLD ID SESSION (see `guardianWorldSessionRepository.ts`): the session World ID
 * created inside the Guardian's own uniqueness proof, one per verification, kept beside it. Later,
 * only the World ID that made that proof can prove the session again, which is how the presence
 * check before a grant knows it is this person and not a person (`grant_presence_checks`). The
 * session's id is World's opaque id, read from World's verify answer, never from a client's post;
 * it is never served, never logged and never public. Its shape is World's: no CHECK holds it to one
 * here but that it is text and not empty. `environment` is World's, as its verify answer stated it.
 * `created_at` is unix SECONDS.
 *
 * Its key is its verification's: a row of `guardian_verifications` (a foreign key), and the
 * triggers hold the rest. A row is written once: the session of a verification is never replaced,
 * changed or deleted, and a verification never holds a second; a row names the verification's own
 * account; and no session is ever attached to a waiver, nor to the record of an account Novi
 * Corpus admits without World ID (`novi_exception`): neither holds a World proof. A REPLACE
 * never reaches its conflict resolution, as the insert trigger sees the stored row first. How long
 * a session is kept is decided with the erasure of a Guardian's records, which will relax the
 * delete trigger in its own work.
 *
 * Its own table, created once `guardian_verifications` exists.
 */
const GUARDIAN_WORLD_SESSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS guardian_world_sessions (
    nullifier   TEXT NOT NULL,
    action      TEXT NOT NULL,
    tenant_id   TEXT NOT NULL,
    session_id  TEXT NOT NULL UNIQUE,      -- World's opaque id
    environment TEXT NOT NULL,             -- World's environment, as its verify answer stated it
    created_at  INTEGER NOT NULL,          -- unix seconds
    PRIMARY KEY (nullifier, action),
    FOREIGN KEY (nullifier, action) REFERENCES guardian_verifications(nullifier, action),
    CHECK (typeof(session_id) = 'text' AND length(session_id) >= 1),
    CHECK (typeof(environment) = 'text' AND length(environment) BETWEEN 1 AND 32),
    CHECK (${sqlIsSeconds("created_at")})
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS trg_guardian_world_sessions_once
  BEFORE INSERT ON guardian_world_sessions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_world_sessions
                WHERE nullifier = NEW.nullifier AND action = NEW.action)
    OR NOT EXISTS (SELECT 1 FROM guardian_verifications
                    WHERE nullifier = NEW.nullifier AND action = NEW.action
                      AND tenant_id = NEW.tenant_id AND credential IS NOT 'waiver'
                      AND credential IS NOT '${EXCEPTION_CREDENTIAL}')
  BEGIN
    SELECT RAISE(ABORT, 'guardian_world_sessions: one session per verification, of that verification''s own account, never of a waiver, nor of an account admitted without World ID');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_world_sessions_no_update
  BEFORE UPDATE ON guardian_world_sessions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_world_sessions: a session is never changed');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_world_sessions_no_delete
  BEFORE DELETE ON guardian_world_sessions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_world_sessions: a session is never deleted');
  END;
`;

/**
 * THE PRESENCE CHECKS BEFORE A GRANT IS SERVED FOR SIGNATURE (see
 * `grantPresenceCheckRepository.ts`): one row per request the Guardian asks for, in World App, to
 * confirm that the person behind the Guardian's World ID is present, bound to one order's grant.
 * Each row names the legal body, its tenant, the manifest hash and the grant (number, version,
 * digest) the request is bound to, its nonce and the signal made of them all
 * (`legalBody/grantPresence.ts`), and its times: made, and the end of the request, 300 seconds
 * later. A request is `pending` until it is settled once: `passed`, with the session nullifier
 * World answered (decimal), the credential and World's environment, and the second it passed; or
 * `failed`, with its code. A passed row is used once, by the adoption it let through
 * (`used_at`). The proof's bytes and World's answer are not stored.
 *
 * For an account Novi Corpus admits without World ID the check is skipped, and its row says so: it
 * is born `passed`, at its opening second, with the credential `novi_exception` and the reference
 * of the list entry that let it through (`exception_reference`, the account's human record's
 * nullifier: `exception:` and 64 lower-case hex digits), and with no session nullifier and no
 * World environment. `exception_reference` is set exactly on such a row, never changes, and no
 * other row holds that credential.
 *
 * The guards. The shapes: the check id a UUID's 36 characters; the tenant an account id of either
 * shape (`sqlIsAccountId`; it was an address only, and a table made before is rebuilt in place to
 * this definition by `migratePresenceAccountId`); the manifest hash, the grant's digest, the nonce
 * and the signal `0x` and 64 lower-case hex digits; the grant's number and version whole numbers
 * from 1; a failure's code lower-case letters and underscores; the session nullifier a whole number
 * in canonical decimal; the times unix SECONDS, the end after the start, a pass no earlier than the
 * start, a use no earlier than the pass. The columns of a pass are set exactly when the row is
 * passed, a failure's code exactly when it is failed, a use only on a passed row (CHECKs). The
 * session nullifier is UNIQUE: a proof passes one check, ever. Two triggers hold the moves: a row
 * is born pending, or passed by the exception and not used, once (no INSERT lands on a stored check
 * id or nonce, so a REPLACE never reaches its conflict resolution); and an UPDATE either settles a
 * pending row once, to passed or failed, or sets a passed row's `used_at` once, and changes nothing
 * else, `exception_reference` included.
 * WITHOUT ROWID, so no INSERT can name a rowid either. No trigger refuses a deletion: how long a
 * check's row is kept is decided with the erasure of a Guardian's records.
 *
 * Its own table, outside `LEGAL_BODIES_DDL`, for the reasons the statement log is (see
 * `STATEMENT_LOG_DDL`): `migrate` creates it once `legal_bodies` exists, and its foreign key holds
 * in place every legal body it has a row for. No trigger here reads `legal_bodies`: a migration
 * that rebuilds that table (a new table, the rows copied, the old one dropped, the new one renamed)
 * could not rename it while a trigger of another table names it. That a check's tenant is its legal
 * body's is held by the repository's insert, which reads the legal body in the same statement.
 */
const GRANT_PRESENCE_CHECKS_DDL = `
  CREATE TABLE IF NOT EXISTS grant_presence_checks (
    check_id          TEXT PRIMARY KEY,                -- a UUID
    legal_body_id     TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    tenant_id         TEXT NOT NULL,
    manifest_hash     TEXT NOT NULL,
    grant_number      INTEGER NOT NULL,
    grant_version     INTEGER NOT NULL,
    grant_digest      TEXT NOT NULL,
    nonce             TEXT NOT NULL UNIQUE,
    signal            TEXT NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('pending', 'passed', 'failed')),
    failure_code      TEXT,                            -- set exactly when failed
    session_nullifier TEXT UNIQUE,                     -- set exactly when passed in World App: decimal
    credential        TEXT,                            -- set exactly when passed
    world_environment TEXT,                            -- set exactly when passed in World App
    exception_reference TEXT,                          -- set exactly when passed by the exception
    created_at        INTEGER NOT NULL,                -- unix seconds
    expires_at        INTEGER NOT NULL,                -- created_at + 300
    passed_at         INTEGER,                         -- set exactly when passed
    used_at           INTEGER,                         -- the adoption's time; only a passed row, once
    CHECK (typeof(check_id) = 'text' AND length(CAST(check_id AS BLOB)) = 36
      AND length(check_id) = 36),
    CHECK (${sqlIsAccountId("tenant_id")}),
    CHECK (${sqlIsHash("manifest_hash")}),
    CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    CHECK (typeof(grant_version) = 'integer' AND grant_version >= 1),
    CHECK (${sqlIsHash("grant_digest")}),
    CHECK (${sqlIsHash("nonce")}),
    CHECK (${sqlIsHash("signal")}),
    CHECK ((status = 'failed') = (failure_code IS NOT NULL)),
    CHECK (failure_code IS NULL OR (typeof(failure_code) = 'text'
      AND length(failure_code) BETWEEN 1 AND 64 AND failure_code NOT GLOB '*[^a-z_]*')),
    CHECK ((status = 'passed' AND exception_reference IS NULL) = (session_nullifier IS NOT NULL)),
    CHECK ((status = 'passed') = (credential IS NOT NULL)),
    CHECK ((status = 'passed' AND exception_reference IS NULL) = (world_environment IS NOT NULL)),
    CHECK ((status = 'passed') = (passed_at IS NOT NULL)),
    CHECK (exception_reference IS NULL OR (typeof(exception_reference) = 'text'
      AND length(CAST(exception_reference AS BLOB)) = 74 AND length(exception_reference) = 74
      AND substr(exception_reference, 1, 10) = 'exception:'
      AND substr(exception_reference, 11) NOT GLOB '*[^0-9a-f]*')),
    CHECK (exception_reference IS NULL OR (status = 'passed' AND passed_at = created_at)),
    CHECK ((exception_reference IS NOT NULL) = (credential IS '${EXCEPTION_CREDENTIAL}')),
    CHECK (session_nullifier IS NULL OR (${sqlIsCanonicalDecimal("session_nullifier")})),
    CHECK (credential IS NULL OR (typeof(credential) = 'text'
      AND length(credential) BETWEEN 1 AND 64)),
    CHECK (world_environment IS NULL OR (typeof(world_environment) = 'text'
      AND length(world_environment) BETWEEN 1 AND 32)),
    CHECK (${sqlIsSeconds("created_at")}),
    CHECK (${sqlIsSeconds("expires_at")} AND expires_at > created_at),
    CHECK (passed_at IS NULL OR (${sqlIsSeconds("passed_at")} AND passed_at >= created_at)),
    CHECK (used_at IS NULL OR (status = 'passed' AND ${sqlIsSeconds("used_at")}
      AND used_at >= passed_at))
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_grant_presence_checks_body
    ON grant_presence_checks(legal_body_id, created_at);

  CREATE TRIGGER IF NOT EXISTS trg_grant_presence_checks_born_pending
  BEFORE INSERT ON grant_presence_checks FOR EACH ROW
  WHEN NOT (NEW.status IS 'pending'
      OR (NEW.status IS 'passed' AND NEW.exception_reference IS NOT NULL AND NEW.used_at IS NULL))
    OR EXISTS (SELECT 1 FROM grant_presence_checks
                WHERE check_id = NEW.check_id OR nonce = NEW.nonce)
  BEGIN
    SELECT RAISE(ABORT, 'grant_presence_checks: a check is born pending, once, or born passed by the exception and not used');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_grant_presence_checks_moves
  BEFORE UPDATE ON grant_presence_checks FOR EACH ROW
  WHEN NEW.check_id IS NOT OLD.check_id OR NEW.legal_body_id IS NOT OLD.legal_body_id
    OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.manifest_hash IS NOT OLD.manifest_hash
    OR NEW.grant_number IS NOT OLD.grant_number OR NEW.grant_version IS NOT OLD.grant_version
    OR NEW.grant_digest IS NOT OLD.grant_digest OR NEW.nonce IS NOT OLD.nonce
    OR NEW.signal IS NOT OLD.signal OR NEW.created_at IS NOT OLD.created_at
    OR NEW.expires_at IS NOT OLD.expires_at
    OR NEW.exception_reference IS NOT OLD.exception_reference
    OR NOT (
      (OLD.status = 'pending' AND NEW.status IN ('passed', 'failed') AND NEW.used_at IS NULL)
      OR (OLD.status = 'passed' AND NEW.status = 'passed'
        AND OLD.used_at IS NULL AND NEW.used_at IS NOT NULL
        AND NEW.session_nullifier IS OLD.session_nullifier AND NEW.credential IS OLD.credential
        AND NEW.world_environment IS OLD.world_environment AND NEW.passed_at IS OLD.passed_at)
    )
  BEGIN
    SELECT RAISE(ABORT, 'grant_presence_checks: a pending check is settled once, to passed or failed; a passed check is used once; nothing else moves');
  END;
`;

/**
 * THE ACCOUNTS, THEIR WALLETS AND THEIR SESSIONS (see `accountRepository.ts`): an account is a row
 * of its own, with an id that names it and never a wallet (`src/accounts/accountId.ts`), and each
 * wallet it holds or held is a row with a start and an end.
 *
 *  - `accounts`: one row per account, never deleted. Its id is of one of the two shapes
 *    (`sqlIsAccountId`), never the zero address; an id of the address shape is a legacy account's,
 *    filled in from the tables that knew it (`backfillAccounts`), and only such a row has the
 *    origin `backfill`. An id has one spelling: no second row holds it in another letter case. A
 *    new account is opened by a sign-in (`sign_in`) or by an operator who names its wallet
 *    (`operator`). A row is born open and written once, with one exception: `closed_at` is set
 *    once, from NULL to the time the account was closed, no earlier than `created_at` and no
 *    earlier than the start of any current wallet of it, and nothing else moves with it; it is
 *    never cleared. Closing an account ends every current wallet of it, at that time, as
 *    `account_closed`. A close before a current wallet's start is refused before the row moves,
 *    whatever the statement's conflict clause: the ending of that wallet would fail its own check,
 *    and an `OR IGNORE` or `OR FAIL` would then leave it current under a closed account.
 *    `created_at` and `closed_at` are unix MILLISECONDS.
 *  - `account_wallets`: one row per time a wallet was held by an account. The list holds single
 *    keys only. A contract account is never a row of it: it cannot sign in, and it is read through
 *    its owner. An address does not say which of the two it is, so this is a rule for whatever
 *    writes a row, not a check of the table. `proven_by` says how the wallet was shown to be the
 *    account's. A row is born current, and only ends, once: `ended_at` and `end_reason` are set
 *    together and nothing else ever moves. It ends as `screening` once an operator has confirmed
 *    that the wallet fails the sanctions screening (a first hit ends nothing), and as
 *    `account_closed` only when its account is closed; no row starts under a closed account.
 *    A wallet is current in at most one row (a unique index on its lower-case form), and belongs to
 *    one account: its latest row (the highest `wallet_row_id`) decides. No row of it starts under
 *    another account while that latest row is current there, or ended there as `retired`, `recovery`
 *    or `screening`; a latest row that ended as `account_closed`, because its account was closed,
 *    frees the wallet. A wallet's rows are written in order: no row of it is put in below a row of
 *    it that exists (a row id written out by hand), so its latest row is always the last one
 *    written, and no row of it starts before the previous row of it ended, so its history never
 *    shows it in two accounts at once. The rule is read AFTER the insert, where the row's id is its
 *    real one. A wallet ends as `retired` or `recovery` only while its account holds another
 *    current one, so neither ever takes an account's last wallet that can sign in; one that ends as
 *    `screening` leaves even as the last, and closing the account ends them all. The rule is read
 *    when a row ends. A wallet is stored checksummed and compared in lower case; the zero address
 *    is never one. Times are unix MILLISECONDS.
 *  - `auth_sessions`: one row per session, naming its account and the wallet it was made with,
 *    its id 32 lower-case hex digits; a session only ends, once (signed out, or by an operator),
 *    never before it was issued. No session starts under a closed account; the sessions of an
 *    account closed later stop counting with its wallets (`verifySession`). Times are unix
 *    SECONDS, the unit of the session token's `exp`.
 *
 * No insert lands on a stored row, a REPLACE included: an account's id in any letter case or its
 * rowid, a wallet's row id, a current row of the same wallet under any account, or a session's id
 * (REPLACE would delete the row it collides with without firing the delete guard). A rowid is
 * positive: for an automatic rowid SQLite shows a BEFORE INSERT trigger a placeholder (-1), which
 * must never match a stored row.
 *
 * SQLite fires the triggers of one event in the reverse order they were created: the guards of an
 * insert into `account_wallets` are created so that the born-current rule speaks first, then the
 * rule of one account, then the closed account, then the guard of REPLACE; and the guards of an
 * update so that the rule that a row only ends speaks before the rule of the last wallet and
 * the rule of `account_closed`. On `accounts`, the born-open rule speaks before the guard of
 * REPLACE, and the rule of a close before a wallet's start before the rule that a row is written
 * once. Which one speaks changes the sentence only, never whether the write is refused.
 *
 * A wallet's screening is not a column: it is read from `screenings` under the account, the kind
 * `wallet` and the address in lower case.
 */
const ACCOUNTS_DDL = `
  CREATE TABLE IF NOT EXISTS accounts (
    account_id TEXT PRIMARY KEY NOT NULL CHECK (${sqlIsAccountId("account_id")}
      AND lower(account_id) <> '0x0000000000000000000000000000000000000000'),
    origin     TEXT NOT NULL CHECK (origin IN ('backfill', 'sign_in', 'operator')),
    created_at INTEGER NOT NULL CHECK (${sqlIsMillis("created_at")}),
    closed_at  INTEGER CHECK (closed_at IS NULL
      OR (${sqlIsMillis("closed_at")} AND closed_at >= created_at)),
    CHECK (rowid > 0),
    CHECK ((substr(account_id, 1, 2) = '0x') = (origin = 'backfill'))
  );
  -- One account, one spelling: a second letter case of a legacy id cannot be stored.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_one_spelling ON accounts(lower(account_id));

  CREATE TABLE IF NOT EXISTS account_wallets (
    wallet_row_id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (wallet_row_id > 0),
    account_id    TEXT NOT NULL REFERENCES accounts(account_id),
    wallet        TEXT NOT NULL CHECK (${sqlIsAddress("wallet")}
      AND lower(wallet) <> '0x0000000000000000000000000000000000000000'),
    proven_by     TEXT NOT NULL CHECK (proven_by IN ('backfill', 'sign_in', 'operator',
                    'statement', 'chain_backed', 'recovery')),
    started_at    INTEGER NOT NULL CHECK (${sqlIsMillis("started_at")}),
    ended_at      INTEGER CHECK (ended_at IS NULL
      OR (${sqlIsMillis("ended_at")} AND ended_at >= started_at)),
    end_reason    TEXT CHECK (end_reason IS NULL
      OR end_reason IN ('retired', 'recovery', 'screening', 'account_closed')),
    CHECK ((ended_at IS NULL) = (end_reason IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_account_wallets_current
    ON account_wallets(lower(wallet)) WHERE ended_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_account_wallets_account ON account_wallets(account_id, wallet_row_id);
  CREATE INDEX IF NOT EXISTS idx_account_wallets_wallet ON account_wallets(lower(wallet), wallet_row_id);

  CREATE TABLE IF NOT EXISTS auth_sessions (
    session_id     TEXT PRIMARY KEY NOT NULL CHECK (typeof(session_id) = 'text'
      AND length(session_id) = 32 AND session_id NOT GLOB '*[^0-9a-f]*'),
    account_id     TEXT NOT NULL REFERENCES accounts(account_id),
    wallet         TEXT NOT NULL CHECK (${sqlIsAddress("wallet")}),
    issued_at      INTEGER NOT NULL CHECK (${sqlIsSeconds("issued_at")}),
    expires_at     INTEGER NOT NULL CHECK (${sqlIsSeconds("expires_at")} AND expires_at > issued_at),
    ended_at       INTEGER CHECK (ended_at IS NULL OR (${sqlIsSeconds("ended_at")})),
    end_reason     TEXT CHECK (end_reason IS NULL OR end_reason IN ('signed_out', 'operator')),
    CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
    CHECK (ended_at IS NULL OR ended_at >= issued_at)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_account ON auth_sessions(account_id);
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);

  CREATE TRIGGER IF NOT EXISTS trg_accounts_written_once
  BEFORE UPDATE ON accounts FOR EACH ROW
  WHEN NOT (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL
        AND NEW.rowid IS OLD.rowid AND NEW.account_id IS OLD.account_id
        AND NEW.origin IS OLD.origin AND NEW.created_at IS OLD.created_at)
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_accounts_no_delete
  BEFORE DELETE ON accounts
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is never deleted');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_accounts_no_replace
  BEFORE INSERT ON accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM accounts
                WHERE lower(account_id) = lower(NEW.account_id) OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_accounts_born_open
  BEFORE INSERT ON accounts FOR EACH ROW
  WHEN NEW.closed_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is born open');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_accounts_closed_after_wallets
  BEFORE UPDATE OF closed_at ON accounts FOR EACH ROW
  WHEN NEW.closed_at IS NOT NULL AND EXISTS (SELECT 1 FROM account_wallets
        WHERE account_id = OLD.account_id AND ended_at IS NULL AND started_at > NEW.closed_at)
  BEGIN
    SELECT RAISE(ABORT, 'accounts: an account is not closed before one of its current wallets started');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_accounts_closed_ends_wallets
  AFTER UPDATE OF closed_at ON accounts FOR EACH ROW
  WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL
  BEGIN
    UPDATE account_wallets SET ended_at = NEW.closed_at, end_reason = 'account_closed'
     WHERE account_id = NEW.account_id AND ended_at IS NULL;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_no_replace
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets
                WHERE wallet_row_id = NEW.wallet_row_id
                   OR (NEW.ended_at IS NULL AND ended_at IS NULL
                       AND lower(wallet) = lower(NEW.wallet)))
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row is never removed');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_open_account
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM accounts
                WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: the account is closed');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_one_account
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM (SELECT account_id, end_reason FROM account_wallets
                              WHERE lower(wallet) = lower(NEW.wallet)
                              ORDER BY wallet_row_id DESC LIMIT 1)
                WHERE account_id IS NOT NEW.account_id AND end_reason IS NOT 'account_closed')
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a wallet belongs to one account');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_born_current
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN NEW.ended_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row is born current');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_in_order
  AFTER INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets
                WHERE lower(wallet) = lower(NEW.wallet) AND wallet_row_id > NEW.wallet_row_id)
    OR EXISTS (SELECT 1 FROM (SELECT ended_at FROM account_wallets
                              WHERE lower(wallet) = lower(NEW.wallet)
                                AND wallet_row_id < NEW.wallet_row_id
                              ORDER BY wallet_row_id DESC LIMIT 1)
                WHERE ended_at > NEW.started_at)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a wallet''s rows are written in order');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_closed_by_account
  BEFORE UPDATE ON account_wallets FOR EACH ROW
  WHEN NEW.end_reason IS 'account_closed'
    AND NOT EXISTS (SELECT 1 FROM accounts
                     WHERE account_id = OLD.account_id AND closed_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: only a closed account ends a wallet as account_closed');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_keeps_one
  BEFORE UPDATE ON account_wallets FOR EACH ROW
  WHEN OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
    AND NEW.end_reason IS NOT 'account_closed' AND NEW.end_reason IS NOT 'screening'
    AND NOT EXISTS (SELECT 1 FROM account_wallets
                     WHERE account_id = OLD.account_id AND wallet_row_id <> OLD.wallet_row_id
                       AND ended_at IS NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: an account keeps one wallet that can sign in');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_only_ends
  BEFORE UPDATE ON account_wallets FOR EACH ROW
  WHEN NOT (NEW.wallet_row_id IS OLD.wallet_row_id AND NEW.account_id IS OLD.account_id
        AND NEW.wallet IS OLD.wallet AND NEW.proven_by IS OLD.proven_by
        AND NEW.started_at IS OLD.started_at
        AND OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row only ends, once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_account_wallets_no_delete
  BEFORE DELETE ON account_wallets
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row is never removed');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_auth_sessions_open_account
  BEFORE INSERT ON auth_sessions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM accounts
                WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'auth_sessions: the account is closed');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_auth_sessions_no_replace
  BEFORE INSERT ON auth_sessions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM auth_sessions WHERE session_id = NEW.session_id)
  BEGIN
    SELECT RAISE(ABORT, 'auth_sessions: a session only ends, once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_auth_sessions_only_ends
  BEFORE UPDATE ON auth_sessions FOR EACH ROW
  WHEN NOT (NEW.session_id IS OLD.session_id AND NEW.account_id IS OLD.account_id
        AND NEW.wallet IS OLD.wallet AND NEW.issued_at IS OLD.issued_at
        AND NEW.expires_at IS OLD.expires_at
        AND OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'auth_sessions: a session only ends, once');
  END;
`;

/** Every object `ACCOUNTS_DDL` makes, as `type name`, read from its own statements. */
const ACCOUNTS_OBJECTS: readonly string[] = [
  ...ACCOUNTS_DDL.matchAll(
    /\bCREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+(\w+)/gi,
  ),
].map((m) => `${String(m[1]).toLowerCase()} ${String(m[2])}`);

/**
 * A FOUNDER'S FACE ID SIGN-IN, in four tables (`src/founder/`):
 *
 *  - `access_invites`: one row per invitation an operator made (`access:invite`). `code_hash` is
 *    the SHA-256 of its code, in hex: the code itself is stored nowhere. `label`, `created_by` and
 *    `created_os_user` become the access list's entry when the invitation is used, so the label
 *    keeps that list's rule. It is used once, by one account; a used one is never deleted.
 *  - `founder_challenges`: one row per challenge a page was given and has not brought back, bound to
 *    the invitation it was asked with (`invite:<code_hash>`) or, where none is asked for, `open`. It
 *    is deleted when it is taken. Never `webauthn_challenges`, whose column holds account ids.
 *  - `founder_sign_ins`: one row per passkey, by its credential id in one form (base64url without
 *    padding). `noted`: its account at Turnkey may exist or not, and the row holds the invitation
 *    until `released_at`; one row at most holds an invitation. `creation_sent_at` is when a request
 *    to make that account last left us: no other follows before it can be seen, and of two servers
 *    only the one that writes it over the value it read sends one. `ready`: `account_id` signs in
 *    with `sign_in_wallet`, the first key of that Turnkey account. It moves from `noted` to `ready`
 *    once. A `noted` row may be deleted, a `ready` one never. An account may hold several, made one
 *    after another. `kept_on` is what the browser said. `login_checked_at` and `login_clean` are the
 *    last look at whether that passkey is the only way in.
 *  - `reserved_owner_wallets`: the other keys of a `ready` sign-in's wallet, each kept to own what
 *    one company is given. A wallet any account ever held is never reserved; a reserved one may join
 *    its account's list later. A row never leaves.
 *
 * In the last two `account_id` changes only from an account that is closed to one that is open, and
 * nothing else of a `ready` row or a reservation changes, the last look at the login aside.
 *
 * No insert or update lands on a stored row, a REPLACE included: REPLACE would delete the row it
 * collides with without firing the delete guard. The tables have no rowid, so a row's own columns
 * are all it can collide on. Times are unix MILLISECONDS.
 */
const FOUNDER_SIGN_INS_DDL = `
  CREATE TABLE IF NOT EXISTS access_invites (
    code_hash       TEXT PRIMARY KEY NOT NULL CHECK (typeof(code_hash) = 'text'
      AND length(CAST(code_hash AS BLOB)) = 64 AND length(code_hash) = 64
      AND code_hash NOT GLOB '*[^0-9a-f]*'),
    label           TEXT NOT NULL CHECK (length(CAST(label AS BLOB)) = length(label)
      AND length(label) BETWEEN 2 AND 40 AND label NOT GLOB '*[^a-z0-9._-]*'),
    created_by      TEXT NOT NULL,
    created_os_user TEXT NOT NULL,
    created_at      INTEGER NOT NULL CHECK (${sqlIsMillis("created_at")}),
    used_at         INTEGER CHECK (used_at IS NULL OR (${sqlIsMillis("used_at")})),
    account_id      TEXT REFERENCES accounts(account_id)
      CHECK (account_id IS NULL OR (${sqlIsAccountId("account_id")})),
    CHECK ((used_at IS NULL) = (account_id IS NULL))
  ) WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS founder_challenges (
    challenge  TEXT PRIMARY KEY NOT NULL,
    bound_to   TEXT NOT NULL CHECK (bound_to = 'open' OR bound_to GLOB 'invite:?*'),
    issued_at  INTEGER NOT NULL CHECK (${sqlIsMillis("issued_at")}),
    expires_at INTEGER NOT NULL CHECK (${sqlIsMillis("expires_at")} AND expires_at > issued_at)
  ) WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS founder_sign_ins (
    credential_id       TEXT PRIMARY KEY NOT NULL CHECK (typeof(credential_id) = 'text'
      AND length(CAST(credential_id AS BLOB)) = length(credential_id)
      AND length(credential_id) > 0 AND credential_id NOT GLOB '*[^A-Za-z0-9_-]*'),
    state               TEXT NOT NULL CHECK (state IN ('noted', 'ready')),
    challenge           TEXT NOT NULL,
    invite_hash         TEXT REFERENCES access_invites(code_hash),
    rp_id               TEXT NOT NULL,
    kept_on             TEXT NOT NULL CHECK (kept_on IN ('password_manager', 'this_device')),
    noted_at            INTEGER NOT NULL CHECK (${sqlIsMillis("noted_at")}),
    released_at         INTEGER CHECK (released_at IS NULL OR (${sqlIsMillis("released_at")})),
    creation_sent_at    INTEGER CHECK (creation_sent_at IS NULL OR (${sqlIsMillis("creation_sent_at")})),
    account_id          TEXT REFERENCES accounts(account_id)
      CHECK (account_id IS NULL OR (${sqlIsAccountId("account_id")})),
    sub_organization_id TEXT,
    user_id             TEXT,
    wallet_id           TEXT,
    sign_in_wallet      TEXT CHECK (sign_in_wallet IS NULL OR (${sqlIsAddress("sign_in_wallet")}
      AND lower(sign_in_wallet) <> '0x0000000000000000000000000000000000000000')),
    ready_at            INTEGER CHECK (ready_at IS NULL OR (${sqlIsMillis("ready_at")})),
    login_checked_at    INTEGER CHECK (login_checked_at IS NULL OR (${sqlIsMillis("login_checked_at")})),
    login_clean         INTEGER CHECK (login_clean IS NULL OR login_clean IN (0, 1)),
    CHECK (state = 'noted' OR released_at IS NULL),
    CHECK ((login_checked_at IS NULL) = (login_clean IS NULL)),
    CHECK ((state = 'noted' AND account_id IS NULL AND sub_organization_id IS NULL
            AND user_id IS NULL AND wallet_id IS NULL AND sign_in_wallet IS NULL
            AND ready_at IS NULL AND login_checked_at IS NULL)
        OR (state = 'ready' AND account_id IS NOT NULL AND sub_organization_id IS NOT NULL
            AND user_id IS NOT NULL AND wallet_id IS NOT NULL AND sign_in_wallet IS NOT NULL
            AND ready_at IS NOT NULL))
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_founder_sign_ins_account ON founder_sign_ins(account_id);
  -- One row holds an invitation.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_founder_sign_ins_invite
    ON founder_sign_ins(invite_hash) WHERE invite_hash IS NOT NULL AND released_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_founder_sign_ins_sub_org
    ON founder_sign_ins(sub_organization_id) WHERE sub_organization_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_founder_sign_ins_wallet
    ON founder_sign_ins(lower(sign_in_wallet)) WHERE sign_in_wallet IS NOT NULL;

  CREATE TABLE IF NOT EXISTS reserved_owner_wallets (
    sub_organization_id TEXT NOT NULL,
    key_index           INTEGER NOT NULL CHECK (typeof(key_index) = 'integer' AND key_index >= 1),
    account_id          TEXT NOT NULL REFERENCES accounts(account_id)
      CHECK (${sqlIsAccountId("account_id")}),
    wallet              TEXT NOT NULL CHECK (${sqlIsAddress("wallet")}
      AND lower(wallet) <> '0x0000000000000000000000000000000000000000'),
    reserved_at         INTEGER NOT NULL CHECK (${sqlIsMillis("reserved_at")}),
    PRIMARY KEY (sub_organization_id, key_index)
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_reserved_owner_wallets_wallet
    ON reserved_owner_wallets(lower(wallet));

  CREATE TRIGGER IF NOT EXISTS trg_access_invites_used_once
  BEFORE UPDATE ON access_invites FOR EACH ROW
  WHEN NOT (OLD.used_at IS NULL AND NEW.used_at IS NOT NULL
        AND NEW.code_hash IS OLD.code_hash AND NEW.label IS OLD.label
        AND NEW.created_by IS OLD.created_by AND NEW.created_os_user IS OLD.created_os_user
        AND NEW.created_at IS OLD.created_at)
  BEGIN
    SELECT RAISE(ABORT, 'access_invites: an invitation is used once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_access_invites_no_delete
  BEFORE DELETE ON access_invites FOR EACH ROW WHEN OLD.used_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'access_invites: an invitation is used once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_access_invites_no_replace
  BEFORE INSERT ON access_invites FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM access_invites WHERE code_hash = NEW.code_hash)
  BEGIN
    SELECT RAISE(ABORT, 'access_invites: an invitation is used once');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_founder_challenges_no_replace
  BEFORE INSERT ON founder_challenges FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM founder_challenges WHERE challenge = NEW.challenge)
  BEGIN
    SELECT RAISE(ABORT, 'founder_challenges: a challenge is written once');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_founder_sign_ins_no_replace
  BEFORE INSERT ON founder_sign_ins FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM founder_sign_ins
                WHERE credential_id = NEW.credential_id
                   OR (invite_hash = NEW.invite_hash AND released_at IS NULL
                       AND NEW.released_at IS NULL)
                   OR sub_organization_id = NEW.sub_organization_id
                   OR lower(sign_in_wallet) = lower(NEW.sign_in_wallet))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_founder_sign_ins_no_replace_by_update
  BEFORE UPDATE ON founder_sign_ins FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM founder_sign_ins
                WHERE credential_id <> OLD.credential_id
                  AND ((invite_hash = NEW.invite_hash AND released_at IS NULL
                        AND NEW.released_at IS NULL)
                    OR sub_organization_id = NEW.sub_organization_id
                    OR lower(sign_in_wallet) = lower(NEW.sign_in_wallet)))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_founder_sign_ins_born_noted
  BEFORE INSERT ON founder_sign_ins FOR EACH ROW
  WHEN NEW.state IS NOT 'noted' OR NEW.released_at IS NOT NULL
    OR NEW.creation_sent_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row is born noted');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_founder_sign_ins_account_moves
  BEFORE UPDATE ON founder_sign_ins FOR EACH ROW
  WHEN NEW.account_id IS NOT OLD.account_id
    AND (EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = OLD.account_id AND closed_at IS NULL))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: an account changes only from a closed one to an open one');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_founder_sign_ins_moves_once
  BEFORE UPDATE ON founder_sign_ins FOR EACH ROW
  WHEN NOT (NEW.credential_id IS OLD.credential_id AND NEW.challenge IS OLD.challenge
        AND NEW.invite_hash IS OLD.invite_hash AND NEW.rp_id IS OLD.rp_id
        AND NEW.kept_on IS OLD.kept_on AND NEW.noted_at IS OLD.noted_at
        AND (OLD.state = 'noted'
          OR (NEW.state = 'ready' AND NEW.sub_organization_id IS OLD.sub_organization_id
            AND NEW.user_id IS OLD.user_id AND NEW.wallet_id IS OLD.wallet_id
            AND NEW.sign_in_wallet IS OLD.sign_in_wallet AND NEW.ready_at IS OLD.ready_at
            AND NEW.creation_sent_at IS OLD.creation_sent_at)))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row moves once, from noted to ready');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_founder_sign_ins_no_delete
  BEFORE DELETE ON founder_sign_ins FOR EACH ROW WHEN OLD.state IS NOT 'noted'
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a ready row is never deleted');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_reserved_owner_wallets_no_replace
  BEFORE INSERT ON reserved_owner_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM reserved_owner_wallets
                WHERE (sub_organization_id = NEW.sub_organization_id
                       AND key_index = NEW.key_index)
                   OR lower(wallet) = lower(NEW.wallet))
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a row is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_reserved_owner_wallets_no_account_wallet
  BEFORE INSERT ON reserved_owner_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets WHERE lower(wallet) = lower(NEW.wallet))
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: an account''s wallet is never reserved');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_reserved_owner_wallets_of_a_sign_in
  BEFORE INSERT ON reserved_owner_wallets FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM founder_sign_ins
                    WHERE sub_organization_id = NEW.sub_organization_id AND state = 'ready'
                      AND account_id = NEW.account_id)
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a wallet is reserved with a ready sign-in of its account');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_reserved_owner_wallets_account_moves
  BEFORE UPDATE ON reserved_owner_wallets FOR EACH ROW
  WHEN NEW.account_id IS NOT OLD.account_id
    AND (EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = OLD.account_id AND closed_at IS NULL))
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: an account changes only from a closed one to an open one');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_reserved_owner_wallets_written_once
  BEFORE UPDATE ON reserved_owner_wallets FOR EACH ROW
  WHEN NOT (NEW.sub_organization_id IS OLD.sub_organization_id
        AND NEW.key_index IS OLD.key_index AND NEW.wallet IS OLD.wallet
        AND NEW.reserved_at IS OLD.reserved_at)
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a row changes in only its account');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_reserved_owner_wallets_no_delete
  BEFORE DELETE ON reserved_owner_wallets
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a row is never deleted');
  END;
`;

/** Whether the owner of the row `NEW` is one its account may not give. Only a ready sign-in names a
 *  wallet; an unbound row has no company, so no exception. */
const GUARDIAN_ACCOUNT_OWNER_REFUSED = `(NEW.owner_kind = 'owner_wallet'
      AND NOT EXISTS (SELECT 1 FROM reserved_owner_wallets
                       WHERE lower(wallet) = lower(NEW.owner) AND account_id = NEW.account_id))
    OR (NEW.owner_kind = 'sign_in_wallet'
      AND (NOT EXISTS (SELECT 1 FROM account_wallets
                        WHERE lower(wallet) = lower(NEW.owner) AND account_id = NEW.account_id)
        OR EXISTS (SELECT 1 FROM reserved_owner_wallets WHERE lower(wallet) = lower(NEW.owner))
        OR (EXISTS (SELECT 1 FROM founder_sign_ins
                     WHERE lower(sign_in_wallet) = lower(NEW.owner))
          AND NOT EXISTS (SELECT 1 FROM guardian_accounts
                           WHERE company_id = NEW.company_id AND account_id = NEW.account_id
                             AND owner_kind = 'sign_in_wallet'
                             AND lower(owner) = lower(NEW.owner)))))`;

/**
 * A FOUNDER'S RECOVERY KIT AND THE GUARDIAN ACCOUNTS OF THEIR COMPANIES, in four tables
 * (`src/founder/recoveryKit.ts`, `src/founder/guardianAccounts.ts`):
 *
 *  - `recovery_kits`: one row per kit an account kept, one `current` at most. A row changes once,
 *    from `current` to `replaced`. `addresses_hash` is the keccak256 of its addresses, 20 bytes
 *    each, in order. We never see the words a kit is.
 *  - `recovery_kit_addresses`: the hundred addresses the kit makes, by number. An address is in one
 *    kit, of any account, for good, and has no other role: no wallet an account holds or held, no
 *    owner wallet, no guardian account and no owner of one.
 *  - `guardian_accounts`: one row per account planned for a company. It is `planned` with all that
 *    gives its address (owner, kit address, salt), is bound to a company of its account once, and
 *    is `created` once the chain shows it. `code_seen_at` is when code was first read at its address,
 *    whatever it was: from then on nothing gives its wallet and its kit address to another company.
 *    `next_check_at` and `checks` are the schedule of whoever looks. A row COUNTS while it is in
 *    use (`out_of_use_at` null) or `created`: one that counts holds its kit address, and its owner
 *    where that is an `owner_wallet`, so a planned row that is put away frees both and one on chain
 *    never does. A company has one row in use, and an account one that no company has yet. An
 *    `owner_wallet` is one kept for the row's account; a
 *    `sign_in_wallet` is a wallet the account holds or held, neither one kept for a founder nor the
 *    one that signs in with Face ID. That is asked when the row is written and again when a company
 *    takes it, for a wallet may have become one of Face ID between the two. A company that had that
 *    wallet as its owner before keeps it, under another kit too.
 *  - `guardian_account_sends`: one row per signed creation, stored before it is sent, so born with
 *    no time of a broadcast or of its end. It is written for a planned account in use, of a company
 *    that is not abandoned. While its `dead_at` is null it can still land: nothing else is signed for
 *    the account, which stays in use while it is planned. One that is `created` waits for nothing,
 *    and may be put away.
 *
 * Addresses are stored checksummed and compared in lower case; no two of an account's own, its
 * owner's and its kit's are one. No insert or update lands on a stored row, a REPLACE included, as
 * in the tables above. A company's account is compared in lower case, as a legacy id may be spelled
 * there. Times are unix MILLISECONDS.
 */
const GUARDIAN_ACCOUNTS_DDL = `
  CREATE TABLE IF NOT EXISTS recovery_kits (
    kit_id         TEXT PRIMARY KEY NOT NULL CHECK (${sqlIsNamed("kit_id", "kit_")}),
    account_id     TEXT NOT NULL REFERENCES accounts(account_id)
      CHECK (${sqlIsAccountId("account_id")}),
    state          TEXT NOT NULL CHECK (state IN ('current', 'replaced')),
    addresses_hash TEXT NOT NULL CHECK (${sqlIsHash("addresses_hash")}),
    kept_at        INTEGER NOT NULL CHECK (${sqlIsMillis("kept_at")}),
    replaced_at    INTEGER CHECK (replaced_at IS NULL OR (${sqlIsMillis("replaced_at")})),
    CHECK ((state = 'replaced') = (replaced_at IS NOT NULL))
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_recovery_kits_current
    ON recovery_kits(account_id) WHERE state = 'current';

  CREATE TABLE IF NOT EXISTS recovery_kit_addresses (
    kit_id    TEXT NOT NULL REFERENCES recovery_kits(kit_id),
    kit_index INTEGER NOT NULL CHECK (typeof(kit_index) = 'integer' AND kit_index BETWEEN 0 AND 99),
    address   TEXT NOT NULL CHECK (${sqlIsWallet("address")}),
    PRIMARY KEY (kit_id, kit_index)
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_recovery_kit_addresses_address
    ON recovery_kit_addresses(lower(address));

  CREATE TABLE IF NOT EXISTS guardian_accounts (
    guardian_account_id TEXT PRIMARY KEY NOT NULL CHECK (${sqlIsNamed("guardian_account_id", "ga_")}),
    account_id     TEXT NOT NULL REFERENCES accounts(account_id)
      CHECK (${sqlIsAccountId("account_id")}),
    company_id     TEXT REFERENCES companies(company_id),
    chain_id       INTEGER NOT NULL CHECK (typeof(chain_id) = 'integer' AND chain_id > 0),
    address        TEXT NOT NULL CHECK (${sqlIsWallet("address")}),
    owner          TEXT NOT NULL CHECK (${sqlIsWallet("owner")}),
    owner_kind     TEXT NOT NULL CHECK (owner_kind IN ('sign_in_wallet', 'owner_wallet')),
    kit_id         TEXT NOT NULL,
    kit_index      INTEGER NOT NULL,
    kit_address    TEXT NOT NULL,
    -- Decimal, below 2^128.
    salt_nonce     TEXT NOT NULL CHECK (typeof(salt_nonce) = 'text'
      AND length(CAST(salt_nonce AS BLOB)) = length(salt_nonce)
      AND length(salt_nonce) BETWEEN 1 AND 39 AND salt_nonce NOT GLOB '*[^0-9]*'
      AND (salt_nonce = '0' OR salt_nonce NOT GLOB '0*')
      AND (length(salt_nonce) < 39 OR salt_nonce < '340282366920938463463374607431768211456')),
    state          TEXT NOT NULL CHECK (state IN ('planned', 'created')),
    planned_at     INTEGER NOT NULL CHECK (${sqlIsMillis("planned_at")}),
    bound_at       INTEGER CHECK (bound_at IS NULL OR (${sqlIsMillis("bound_at")})),
    created_at     INTEGER CHECK (created_at IS NULL OR (${sqlIsMillis("created_at")})),
    created_block  INTEGER CHECK (created_block IS NULL
      OR (typeof(created_block) = 'integer' AND created_block >= 0)),
    create_tx_hash TEXT CHECK (create_tx_hash IS NULL OR (${sqlIsHash("create_tx_hash")})),
    -- When code was first read at the address, as planned or not.
    code_seen_at   INTEGER CHECK (code_seen_at IS NULL OR (${sqlIsMillis("code_seen_at")})),
    out_of_use_at  INTEGER CHECK (out_of_use_at IS NULL OR (${sqlIsMillis("out_of_use_at")})),
    next_check_at  INTEGER NOT NULL CHECK (${sqlIsMillis("next_check_at")}),
    checks         INTEGER NOT NULL DEFAULT 0 CHECK (typeof(checks) = 'integer' AND checks >= 0),
    FOREIGN KEY (kit_id, kit_index) REFERENCES recovery_kit_addresses(kit_id, kit_index),
    CHECK (lower(address) <> lower(owner) AND lower(address) <> lower(kit_address)
       AND lower(owner) <> lower(kit_address)),
    CHECK ((company_id IS NULL) = (bound_at IS NULL)),
    CHECK ((state = 'created') = (created_at IS NOT NULL AND created_block IS NOT NULL)),
    CHECK (state = 'planned' OR company_id IS NOT NULL)
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_guardian_accounts_address
    ON guardian_accounts(lower(address));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_guardian_accounts_kit_address
    ON guardian_accounts(lower(kit_address)) WHERE state = 'created' OR out_of_use_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_guardian_accounts_company_in_use
    ON guardian_accounts(company_id) WHERE company_id IS NOT NULL AND out_of_use_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_guardian_accounts_unbound
    ON guardian_accounts(account_id) WHERE company_id IS NULL AND out_of_use_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_guardian_accounts_owner_wallet
    ON guardian_accounts(lower(owner))
    WHERE owner_kind = 'owner_wallet' AND (state = 'created' OR out_of_use_at IS NULL);

  CREATE TABLE IF NOT EXISTS guardian_account_sends (
    tx_hash             TEXT PRIMARY KEY NOT NULL CHECK (${sqlIsHash("tx_hash")}),
    guardian_account_id TEXT NOT NULL REFERENCES guardian_accounts(guardian_account_id),
    nonce               INTEGER NOT NULL CHECK (typeof(nonce) = 'integer' AND nonce >= 0),
    raw_tx              TEXT NOT NULL CHECK (raw_tx GLOB '0x?*'),
    gas                 INTEGER NOT NULL CHECK (typeof(gas) = 'integer' AND gas > 0),
    signed_at           INTEGER NOT NULL CHECK (${sqlIsMillis("signed_at")}),
    last_broadcast_at   INTEGER
      CHECK (last_broadcast_at IS NULL OR (${sqlIsMillis("last_broadcast_at")})),
    -- Its nonce passed and no account came of it.
    dead_at             INTEGER CHECK (dead_at IS NULL OR (${sqlIsMillis("dead_at")}))
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_guardian_account_sends_account
    ON guardian_account_sends(guardian_account_id);

  CREATE TRIGGER IF NOT EXISTS trg_recovery_kits_no_replace
  BEFORE INSERT ON recovery_kits FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM recovery_kits
                WHERE kit_id = NEW.kit_id
                   OR (account_id = NEW.account_id AND state = 'current'
                       AND NEW.state = 'current'))
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kits: a kit is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_recovery_kits_replaced_once
  BEFORE UPDATE ON recovery_kits FOR EACH ROW
  WHEN NOT (OLD.state = 'current' AND NEW.state = 'replaced'
        AND NEW.kit_id IS OLD.kit_id AND NEW.account_id IS OLD.account_id
        AND NEW.addresses_hash IS OLD.addresses_hash AND NEW.kept_at IS OLD.kept_at)
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kits: a kit is only replaced, once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_recovery_kits_no_delete
  BEFORE DELETE ON recovery_kits
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kits: a kit is never deleted');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_recovery_kit_addresses_no_replace
  BEFORE INSERT ON recovery_kit_addresses FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM recovery_kit_addresses
                WHERE (kit_id = NEW.kit_id AND kit_index = NEW.kit_index)
                   OR lower(address) = lower(NEW.address))
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: an address is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_recovery_kit_addresses_one_role
  BEFORE INSERT ON recovery_kit_addresses FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets WHERE lower(wallet) = lower(NEW.address))
    OR EXISTS (SELECT 1 FROM reserved_owner_wallets WHERE lower(wallet) = lower(NEW.address))
    OR EXISTS (SELECT 1 FROM guardian_accounts
                WHERE lower(NEW.address) IN (lower(address), lower(owner)))
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: the address has another role');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_recovery_kit_addresses_no_update
  BEFORE UPDATE ON recovery_kit_addresses
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: an address is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_recovery_kit_addresses_no_delete
  BEFORE DELETE ON recovery_kit_addresses
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: an address is never deleted');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_company
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN NEW.company_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM companies
                     WHERE company_id = NEW.company_id
                       AND lower(tenant_id) = lower(NEW.account_id))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a company is one of its own account');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_kit
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM recovery_kit_addresses a JOIN recovery_kits k USING (kit_id)
                    WHERE a.kit_id = NEW.kit_id AND a.kit_index = NEW.kit_index
                      AND lower(a.address) = lower(NEW.kit_address)
                      AND k.account_id = NEW.account_id AND k.state = 'current')
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: the kit address is that of its number in its account''s current kit');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_one_role
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets
                WHERE lower(wallet) IN (lower(NEW.address), lower(NEW.kit_address)))
    OR EXISTS (SELECT 1 FROM reserved_owner_wallets
                WHERE lower(wallet) IN (lower(NEW.address), lower(NEW.kit_address)))
    OR EXISTS (SELECT 1 FROM recovery_kit_addresses WHERE lower(address) = lower(NEW.owner))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: an address has another role');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_owner
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN ${GUARDIAN_ACCOUNT_OWNER_REFUSED}
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: the owner is not one its account may give');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_no_replace
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_accounts
                WHERE guardian_account_id = NEW.guardian_account_id
                   OR lower(address) = lower(NEW.address)
                   OR (out_of_use_at IS NULL AND company_id = NEW.company_id)
                   OR (out_of_use_at IS NULL AND company_id IS NULL AND NEW.company_id IS NULL
                       AND account_id = NEW.account_id)
                   OR ((state = 'created' OR out_of_use_at IS NULL)
                     AND (lower(kit_address) = lower(NEW.kit_address)
                       OR (owner_kind = 'owner_wallet' AND NEW.owner_kind = 'owner_wallet'
                           AND lower(owner) = lower(NEW.owner)))))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_born_planned
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN NEW.state IS NOT 'planned' OR NEW.created_at IS NOT NULL OR NEW.created_block IS NOT NULL
    OR NEW.create_tx_hash IS NOT NULL OR NEW.code_seen_at IS NOT NULL
    OR NEW.out_of_use_at IS NOT NULL OR NEW.checks IS NOT 0
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is born planned');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_no_replace_by_update
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_accounts
                WHERE guardian_account_id <> OLD.guardian_account_id
                  AND ((out_of_use_at IS NULL AND NEW.out_of_use_at IS NULL
                        AND company_id = NEW.company_id)
                    OR ((state = 'created' OR out_of_use_at IS NULL)
                      AND (NEW.state = 'created' OR NEW.out_of_use_at IS NULL)
                      AND (lower(kit_address) = lower(NEW.kit_address)
                        OR (owner_kind = 'owner_wallet' AND NEW.owner_kind = 'owner_wallet'
                            AND lower(owner) = lower(NEW.owner))))))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_company_bound
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN NEW.company_id IS NOT NULL AND NEW.company_id IS NOT OLD.company_id
    AND NOT EXISTS (SELECT 1 FROM companies
                     WHERE company_id = NEW.company_id
                       AND lower(tenant_id) = lower(NEW.account_id))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a company is one of its own account');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_owner_bound
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN OLD.company_id IS NULL AND NEW.company_id IS NOT NULL
    AND (${GUARDIAN_ACCOUNT_OWNER_REFUSED})
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: the owner is not one its account may give');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_live_send
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN NEW.state = 'planned' AND NEW.out_of_use_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM guardian_account_sends
                 WHERE guardian_account_id = OLD.guardian_account_id AND dead_at IS NULL)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: what was sent for it can still land');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_written_once
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN NOT (NEW.guardian_account_id IS OLD.guardian_account_id
        AND NEW.account_id IS OLD.account_id AND NEW.chain_id IS OLD.chain_id
        AND NEW.address IS OLD.address AND NEW.owner IS OLD.owner
        AND NEW.owner_kind IS OLD.owner_kind AND NEW.kit_id IS OLD.kit_id
        AND NEW.kit_index IS OLD.kit_index AND NEW.kit_address IS OLD.kit_address
        AND NEW.salt_nonce IS OLD.salt_nonce AND NEW.planned_at IS OLD.planned_at
        AND ((NEW.company_id IS OLD.company_id AND NEW.bound_at IS OLD.bound_at)
          OR (OLD.company_id IS NULL AND NEW.company_id IS NOT NULL AND OLD.state = 'planned'
            AND OLD.out_of_use_at IS NULL AND NEW.out_of_use_at IS NULL))
        AND ((NEW.state IS OLD.state AND NEW.created_at IS OLD.created_at
            AND NEW.created_block IS OLD.created_block
            AND NEW.create_tx_hash IS OLD.create_tx_hash)
          OR (OLD.state = 'planned' AND NEW.state = 'created'))
        AND (OLD.code_seen_at IS NULL OR NEW.code_seen_at IS OLD.code_seen_at)
        AND (OLD.out_of_use_at IS NULL OR NEW.out_of_use_at IS OLD.out_of_use_at))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a column is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_accounts_no_delete
  BEFORE DELETE ON guardian_accounts
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is never deleted');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_guardian_account_sends_of_a_planned_account
  BEFORE INSERT ON guardian_account_sends FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM guardian_accounts g JOIN companies c USING (company_id)
                    WHERE g.guardian_account_id = NEW.guardian_account_id
                      AND g.state = 'planned' AND g.out_of_use_at IS NULL
                      AND c.status <> 'abandoned')
    OR EXISTS (SELECT 1 FROM guardian_account_sends
                WHERE guardian_account_id = NEW.guardian_account_id AND dead_at IS NULL)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: an account is planned, in use, of a company that goes on, and nothing sent for it can still land');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_account_sends_born_unsent
  BEFORE INSERT ON guardian_account_sends FOR EACH ROW
  WHEN NEW.last_broadcast_at IS NOT NULL OR NEW.dead_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a row is born before it is sent');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_account_sends_no_replace
  BEFORE INSERT ON guardian_account_sends FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_account_sends WHERE tx_hash = NEW.tx_hash)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a row is never written over');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_account_sends_written_once
  BEFORE UPDATE ON guardian_account_sends FOR EACH ROW
  WHEN NOT (NEW.tx_hash IS OLD.tx_hash AND NEW.guardian_account_id IS OLD.guardian_account_id
        AND NEW.nonce IS OLD.nonce AND NEW.raw_tx IS OLD.raw_tx AND NEW.gas IS OLD.gas
        AND NEW.signed_at IS OLD.signed_at
        AND (OLD.dead_at IS NULL OR NEW.dead_at IS OLD.dead_at))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a column is written once');
  END;
  CREATE TRIGGER IF NOT EXISTS trg_guardian_account_sends_no_delete
  BEFORE DELETE ON guardian_account_sends
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a row is never deleted');
  END;
`;

/**
 * ONE TABLE OF AN EARLIER SHAPE, REBUILT TO ITS DEFINITION (`rebuildTable`), in the house form: a
 * look first, `needed`, which takes no write lock, so a start that finds the table in its shape
 * never waits for another process's write; then one IMMEDIATE transaction that looks again under
 * the write lock, so a second process that started with the first waits, then finds the table
 * rebuilt and writes nothing. The rebuild takes the table, its indexes and the triggers on it from
 * `ddl`, run in a scratch database after `prelude`, fills a new column with `fill`, and leaves
 * behind the old columns named in `dropColumns` (any other must have a place in `ddl`). Inside
 * the same transaction the table must then read back as `ddl` defines it (`storedAs`), or the
 * whole move is undone. A fresh database is made in the shape and has nothing to do here. Answers
 * whether it rebuilt the table.
 */
function rebuildEarlierShape(
  db: Database.Database,
  needed: () => boolean,
  ddl: string,
  table: string,
  options: {
    prelude?: string;
    fill?: Readonly<Record<string, string>>;
    dropColumns?: readonly string[];
  } = {},
): boolean {
  if (!needed()) return false;
  return db
    .transaction((): boolean => {
      if (!needed()) return false;
      const spec: TableRebuildSpec = { table, ...definedFor(ddl, table, options.prelude) };
      if (options.fill !== undefined) spec.fill = options.fill;
      if (options.dropColumns !== undefined) spec.dropColumns = options.dropColumns;
      rebuildTable(db, spec);
      if (!storedAs(db, ddl, table, options.prelude))
        throw new Error(`${table}: the rebuild left it different from its definition`);
      return true;
    })
    .immediate();
}

/** True when `table` has a column under exactly this name. */
const hasColumn = (db: Database.Database, table: string, column: string): boolean =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (c) => c.name === column,
  );

/** The definition of `table`, one of the seven older tables (`OLDER_TABLE_DDL`). */
function olderTableDefinition(table: string): { ddl: string; prelude?: string } {
  const definition = OLDER_TABLE_DDL[table];
  if (definition === undefined) throw new Error(`OLDER_TABLE_DDL has no ${table}`);
  return definition;
}

/** True while `table`, one of the seven older tables, is stored otherwise than its definition
 *  (`storedAs`), or is missing. */
function differsFromDefinition(db: Database.Database, table: string): boolean {
  const { ddl, prelude } = olderTableDefinition(table);
  return !storedAs(db, ddl, table, prelude);
}

/**
 * The look of each rebuild of an earlier shape: true while the table still has that shape. A
 * missing table reads as one to make, so `migrate`'s own look, made before the tables are
 * created, counts it as work; all but `tenant_first_seen`'s, which reads a missing table as nothing
 * to rebuild (it looks for the `address` column). The look is true there anyway: a database
 * without that table is older than the accounts' tables and has none of them, and a missing object
 * of `ACCOUNTS_DDL` is work. Each of the seven older tables has one too, made from its entry of
 * `OLDER_TABLE_DDL`, so that none of them can be left out: true while the table is stored
 * otherwise than its definition (`differsFromDefinition`).
 */
const REBUILD_LOOKS = {
  agreement_adoptions: (db: Database.Database) =>
    !hasColumn(db, "agreement_adoptions", "signer_key"),
  charter_grant_changes: (db: Database.Database) =>
    !hasColumn(db, "charter_grant_changes", "signer_key"),
  tenant_first_seen: (db: Database.Database) => hasColumn(db, "tenant_first_seen", "address"),
  pot_declarations: (db: Database.Database) => !hasColumn(db, "pot_declarations", "guardian"),
  grant_presence_checks: (db: Database.Database) =>
    !storedAs(db, GRANT_PRESENCE_CHECKS_DDL, "grant_presence_checks"),
  ...Object.fromEntries(
    Object.keys(OLDER_TABLE_DDL).map((table) => [
      table,
      (db: Database.Database) => differsFromDefinition(db, table),
    ]),
  ),
} as const;

/**
 * The signer of every row stored before a row named its own, for the rebuild that adds the
 * columns: the guardian's own key, the only signer the doors ever took (each recovered the signer
 * from the signature and compared it with the guardian), with no block.
 */
const GUARDIANS_OWN_KEY = { signer_kind: "'key'", signer_key: "lower(o.guardian)" } as const;

/**
 * The adoptions made before a row named its signer, rebuilt to `AGREEMENT_ADOPTIONS_DDL`
 * (`rebuildEarlierShape`) while the table has no `signer_key`: each row comes back as a key's,
 * signed by its guardian (`GUARDIANS_OWN_KEY`). Run after every `addAdoption...Column` step, so the
 * table holds each column the definition has before the signer's.
 */
export function migrateAdoptionSignerKind(db: Database.Database): boolean {
  return rebuildEarlierShape(
    db,
    () => REBUILD_LOOKS.agreement_adoptions(db),
    AGREEMENT_ADOPTIONS_DDL,
    "agreement_adoptions",
    { fill: GUARDIANS_OWN_KEY },
  );
}

/**
 * The changes of grants made before a row named its signer, rebuilt to
 * `CHARTER_GRANT_CHANGES_DDL` (`rebuildEarlierShape`) while the table has no `signer_key`: each row
 * comes back as a key's, signed by its Guardian (`GUARDIANS_OWN_KEY`). The definition is read after
 * `CHARTER_GRANTS_DDL`, whose table its triggers name; only the triggers on
 * `charter_grant_changes` are made again, the one it adds on `charter_grants` stays.
 */
export function migrateGrantChangeSignerKind(db: Database.Database): boolean {
  return rebuildEarlierShape(
    db,
    () => REBUILD_LOOKS.charter_grant_changes(db),
    CHARTER_GRANT_CHANGES_DDL,
    "charter_grant_changes",
    { prelude: CHARTER_GRANTS_DDL, fill: GUARDIANS_OWN_KEY },
  );
}

/**
 * The first sign-ins kept under `address`, rebuilt to `FUNNEL_DDL` (`rebuildEarlierShape`): the
 * column is `account_id`, which holds an account id of either form, and every row keeps its value
 * there; `address` is left behind, on purpose.
 */
export function migrateFirstSeenAccountId(db: Database.Database): boolean {
  return rebuildEarlierShape(
    db,
    () => REBUILD_LOOKS.tenant_first_seen(db),
    FUNNEL_DDL,
    "tenant_first_seen",
    { fill: { account_id: "o.address" }, dropColumns: ["address"] },
  );
}

/**
 * The pot's notes made before a note kept its guardian, rebuilt to `POT_DECLARATIONS_DDL`
 * (`rebuildEarlierShape`): a declared note takes the guardian its order holds, the wallet that
 * declared it (every pot was declared by its order's guardian), a removed note none.
 */
export function migratePotGuardian(db: Database.Database): boolean {
  return rebuildEarlierShape(
    db,
    () => REBUILD_LOOKS.pot_declarations(db),
    POT_DECLARATIONS_DDL,
    "pot_declarations",
    {
      fill: {
        guardian: `CASE WHEN o.act = 'declared' THEN
          (SELECT b.guardian FROM legal_bodies b WHERE b.legal_body_id = o.legal_body_id) END`,
      },
    },
  );
}

/**
 * The presence checks made while an account was an address only, rebuilt to
 * `GRANT_PRESENCE_CHECKS_DDL` (`rebuildEarlierShape`): the account may be an id of either form.
 * The only change is that one CHECK, so the look compares the whole stored table with its
 * definition. Any later edit of that definition, even of its spacing or a comment inside it,
 * therefore makes this table rebuild once on every database the next start opens.
 */
export function migratePresenceAccountId(db: Database.Database): boolean {
  return rebuildEarlierShape(
    db,
    () => REBUILD_LOOKS.grant_presence_checks(db),
    GRANT_PRESENCE_CHECKS_DDL,
    "grant_presence_checks",
  );
}

/**
 * One of the seven older tables brought to its definition (`OLDER_TABLE_DDL`), by one call of
 * `rebuildEarlierShape` with its look: a table stored otherwise than its definition is rebuilt,
 * every row kept under its row number, and one stored as defined is left alone. Nothing is filled
 * and no column is left behind, so a column, an index or a table rule that the definition does not
 * have stops the start with `rebuildTable`'s own sentence, naming it. Answers whether it rebuilt
 * the table.
 */
function alignOlderTable(db: Database.Database, table: string): boolean {
  const { ddl, prelude } = olderTableDefinition(table);
  return rebuildEarlierShape(db, () => differsFromDefinition(db, table), ddl, table, { prelude });
}

/** What a run of `migrate` did that a rehearsal of it reports (`db:rehearse`). */
export interface MigrationReport {
  /** The counts of `backfillAccounts`; undefined when it had already run. */
  accountsBackfill: AccountsBackfill | undefined;
  /** The tables this run rebuilt to their definitions, in the order it rebuilt them; empty when
   *  every table was already in its shape. */
  rebuilt: string[];
}

/** The steps `migrate` runs in its one transaction, in their order. */
export type MigrationSpanStep =
  | "legal_bodies"
  | "agreement_adoptions"
  | "charter_grant_changes"
  | "tenant_first_seen"
  | "pot_declarations"
  | "grant_presence_checks"
  | "accounts"
  | "accounts_backfill"
  | "aligned_companies"
  | "aligned_formation_parties"
  | "aligned_formation_payments"
  | "aligned_entities"
  | "aligned_documents"
  | "aligned_jobs"
  | "aligned_world_usage";

export interface MigrateOptions {
  /** A test's seam: called after each step of the one transaction with the step's name. A throw
   *  there fails the start as a failure of the step's own would. */
  afterStep?: (step: MigrationSpanStep) => void;
}

/**
 * `migrate`'s look at the steps of its one transaction, which takes no write lock: true when any
 * of them has something to do (the legal-body schema step, one of the five other rebuilds of an
 * earlier shape, an object or a column of the accounts' tables missing, the accounts' backfill not
 * yet run, or one of the seven older tables stored otherwise than its definition). Each step looks
 * again once the transaction holds the lock.
 */
function migrationSpanHasWork(db: Database.Database): boolean {
  if (legalBodySchemaHasWork(db)) return true;
  if (Object.values(REBUILD_LOOKS).some((look) => look(db))) return true;
  const present = db
    .prepare(
      "SELECT count(*) FROM sqlite_master WHERE type || ' ' || name IN (SELECT value FROM json_each(?))",
    )
    .pluck()
    .get(JSON.stringify(ACCOUNTS_OBJECTS)) as number;
  if (present !== ACCOUNTS_OBJECTS.length) return true;
  if (ACCOUNT_WALLET_COLUMNS.some(([table, column]) => !hasColumn(db, table, column))) return true;
  return !accountsBackfillDone(db);
}

/**
 * Create tables if absent, and bring a database of an earlier build up to this one. Idempotent.
 *
 * The rebuilds of tables of an earlier shape (`legal_bodies` through `grant_presence_checks`), the
 * accounts' tables, the accounts' backfill and, last, the seven older tables brought to their
 * definitions (`OLDER_TABLE_DDL`) run in ONE IMMEDIATE transaction, with every step between them: a
 * start that fails in any of them undoes that transaction. On a database of the shapes the tests
 * hold (`EARLIER_SHAPES`), that leaves the file as it was. On an older database, every change the
 * builds in between make before that transaction stays after a failed start: going back is then the
 * copy taken before the deploy. The next start makes the whole move. The transaction is opened only
 * when a look that takes no write lock finds one of them with something to do
 * (`migrationSpanHasWork`), so a start that finds the database in its shape never waits for another
 * process's write; under the lock each step looks again, and a step another process made in between
 * writes nothing. The ops lines of those steps are written once the transaction has committed, and
 * after them, when the start rebuilt a table, one line, `tables_rebuilt`, naming the tables in the
 * order they were rebuilt.
 */
export function migrate(db: Database.Database, options: MigrateOptions = {}): MigrationReport {
  db.exec(`
    ${ENTITIES_STATEMENTS.table}
    ${ENTITIES_STATEMENTS.idx_entities_agent_id}
    ${ENTITIES_STATEMENTS.idx_entities_owner_tenant}

    ${DOCUMENTS_STATEMENTS.table}

    CREATE TABLE IF NOT EXISTS events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL,
      step            TEXT NOT NULL,
      status          TEXT NOT NULL,
      tx_hash         TEXT,
      detail          TEXT,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (idempotency_key) REFERENCES entities(idempotency_key)
    );

    -- Off-chain nanopayment spend-ledger: every payment the Payment Authority authorizes is recorded
    -- here so authorized-but-not-yet-settled amounts (runningPending) count against the treasury cap
    -- before the on-chain balance reflects them. amount is a bigint stored as a decimal string.
    CREATE TABLE IF NOT EXISTS payments_ledger (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_key TEXT,                         -- owning entity's idempotencyKey; scopes runningPending
      payee      TEXT NOT NULL,
      amount     TEXT NOT NULL,                -- bigint as decimal string
      status     TEXT NOT NULL CHECK (status IN ('authorized','settled','failed')),
      batch_ref  TEXT,
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_payments_ledger_status ON payments_ledger(status);
    CREATE INDEX IF NOT EXISTS idx_payments_ledger_entity ON payments_ledger(entity_key, status);

    CREATE TABLE IF NOT EXISTS auth_nonces (
      nonce      TEXT PRIMARY KEY,
      issued_at  INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webauthn_challenges (
      challenge TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS link_codes (
      code TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id           TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      hash         TEXT NOT NULL,
      label        TEXT,
      created_at   INTEGER NOT NULL,
      revoked_at   INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(hash);

    CREATE TABLE IF NOT EXISTS passkeys (
      id           TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      name         TEXT,
      challenge    TEXT NOT NULL,
      attestation  TEXT NOT NULL,
      created_at   INTEGER NOT NULL,
      revoked_at   INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_passkeys_tenant ON passkeys(owner_tenant);

    ${JOBS_STATEMENTS.table}

    CREATE TABLE IF NOT EXISTS job_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_key TEXT NOT NULL,
      step TEXT NOT NULL, status TEXT NOT NULL, tx_hash TEXT, detail TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (job_key) REFERENCES jobs(job_key)
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id          TEXT PRIMARY KEY,
      entity_key  TEXT NOT NULL,
      query       TEXT NOT NULL,
      cost        TEXT NOT NULL,
      revenue     TEXT NOT NULL,
      pnl         TEXT NOT NULL,
      status      TEXT NOT NULL CHECK (status IN ('completed','failed')),
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_runs_entity ON agent_runs(entity_key, created_at);

    CREATE TABLE IF NOT EXISTS run_payments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id       TEXT NOT NULL,
      direction    TEXT NOT NULL CHECK (direction IN ('buy','sell')),
      counterparty TEXT NOT NULL,
      amount       TEXT NOT NULL,
      transfer_id  TEXT,
      status       TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES agent_runs(id)
    );
    CREATE INDEX IF NOT EXISTS idx_run_payments_run ON run_payments(run_id);

    -- Payment idempotency: claims (key,tenant,entity) so a repeated pay call with the same
    -- idempotencyKey returns the original receipt instead of settling twice. receipt_json is
    -- NULL while the payment is in flight (claimed but not yet completed).
    CREATE TABLE IF NOT EXISTS payment_idempotency (
      idem_key     TEXT NOT NULL,
      tenant_id    TEXT NOT NULL,
      entity_key   TEXT NOT NULL,
      receipt_json TEXT,
      created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (idem_key, tenant_id, entity_key)
    );

    -- ── World ID (proof-of-personhood for the legally-required human guardian) ──────────
    -- One row per (unique human, action). The nullifier is the ONLY identity datum World
    -- returns: stable per (human, rp, action), different across apps — so it proves
    -- uniqueness without identifying anyone. UNIQUE(nullifier, action) is the sybil gate:
    -- a second tenant cannot claim a human who already verified.
    CREATE TABLE IF NOT EXISTS guardian_verifications (
      nullifier        TEXT NOT NULL,
      action           TEXT NOT NULL,
      tenant_id        TEXT NOT NULL,
      issuer_schema_id INTEGER,
      credential       TEXT,
      environment      TEXT,
      verified_at      INTEGER NOT NULL,
      expires_at_min   INTEGER,
      PRIMARY KEY (nullifier, action)
    );
    CREATE INDEX IF NOT EXISTS idx_guardian_verifications_tenant
      ON guardian_verifications(tenant_id);

    -- Identity Check step-up (optional). Separate action => separate nullifier from the guardian
    -- verification above, by design. No issuing_country column: World's attributes are assertions,
    -- not disclosures, so a country can be CHECKED but never LEARNED.
    CREATE TABLE IF NOT EXISTS guardian_attestations (
      nullifier        TEXT NOT NULL,
      action           TEXT NOT NULL,
      tenant_id        TEXT NOT NULL,
      min_age          INTEGER NOT NULL,   -- threshold proven, never a birthdate
      credential       TEXT,
      issuer_schema_id INTEGER,
      verified_at      INTEGER NOT NULL,
      expires_at_min   INTEGER,
      PRIMARY KEY (nullifier, action)
    );
    CREATE INDEX IF NOT EXISTS idx_guardian_attestations_tenant
      ON guardian_attestations(tenant_id, action);

    -- Admin-issued guardian waivers: the escape hatch for humans with NO World ID path (no Orb
    -- in their country, passport not in World's credential list). Single-use, revocable by
    -- deletion. Only the sha256 of the code is stored — the plaintext exists once, at issuance.
    CREATE TABLE IF NOT EXISTS guardian_waivers (
      code_hash   TEXT PRIMARY KEY,
      note        TEXT NOT NULL,          -- who/why, for the audit trail
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER,                -- NULL = no expiry
      redeemed_by TEXT,                   -- tenant that used it (NULL = still open)
      redeemed_at INTEGER
    );

    -- In-flight World ID proof requests (server-driven idkit-core flow): created by
    -- POST /world-id/request, consumed by GET /world-id/status/:requestId.
    CREATE TABLE IF NOT EXISTS world_requests (
      request_id  TEXT PRIMARY KEY,
      tenant_id   TEXT NOT NULL,
      action      TEXT NOT NULL,
      nonce       TEXT,
      status      TEXT NOT NULL,          -- pending | verified | failed
      detail      TEXT,
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL
    );

    -- AgentKit seller-side: single-use nonces from the 402 agentkit extension (replay guard).
    CREATE TABLE IF NOT EXISTS world_nonces (
      nonce      TEXT PRIMARY KEY,
      used_at    INTEGER,
      created_at INTEGER NOT NULL
    );

    -- Per-human AUTHORIZATION allowance per resource.
    ${WORLD_USAGE_STATEMENTS.table}

    -- Cache of AgentBook lookupHuman(address) reads (World Chain RPC) so demo-time RPC
    -- flakiness cannot stall the paywall. Only POSITIVE results are cached (fail-closed).
    CREATE TABLE IF NOT EXISTS world_human_cache (
      agent_address TEXT PRIMARY KEY,
      human_id      TEXT NOT NULL,
      cached_at     INTEGER NOT NULL
    );

    -- AgentBook registrations (design 2026-08-25 v3 §4.4). A 'pending' row IS the session; the
    -- partial unique index on 'submitted' is the atomic in-flight claim; raw_tx is persisted
    -- BEFORE broadcast (the bridge-legs rule) so a crash re-broadcasts the same transaction.
    CREATE TABLE IF NOT EXISTS agentbook_registrations (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id      TEXT NOT NULL UNIQUE,
      entity_key      TEXT NOT NULL,
      tenant_id       TEXT NOT NULL,
      address         TEXT NOT NULL,
      nonce           TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN
                        ('pending','submitted','confirmed','disputed','failed','expired')),
      nullifier       TEXT,
      raw_tx          TEXT,
      submitter_nonce INTEGER,
      tx_hash         TEXT,
      attempt         INTEGER NOT NULL DEFAULT 0,
      error_code      TEXT,
      expires_at      INTEGER NOT NULL,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agentbook_inflight
      ON agentbook_registrations(entity_key) WHERE status = 'submitted';
    CREATE INDEX IF NOT EXISTS idx_agentbook_entity
      ON agentbook_registrations(entity_key, id);
    CREATE INDEX IF NOT EXISTS idx_agentbook_tenant_created
      ON agentbook_registrations(tenant_id, created_at);

    -- S5: every platform-wallet outflow, all paths, ONE table — the rolling-window SUM behind
    -- the aggregate ceiling. Amounts are 6-dec atomic USDC (callers normalize; gas seeds /1e12).
    CREATE TABLE IF NOT EXISTS platform_outflows (
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      at     INTEGER NOT NULL,
      path   TEXT    NOT NULL,
      amount INTEGER NOT NULL,
      ref    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_platform_outflows_at ON platform_outflows(at);

    -- S5: one row per billable Turnkey enclave signature (metered plan: 25/month, then per-sig).
    CREATE TABLE IF NOT EXISTS turnkey_sigs (
      id   INTEGER PRIMARY KEY AUTOINCREMENT,
      at   INTEGER NOT NULL,
      kind TEXT    NOT NULL
    );

    -- Tier-0 (audit item 3): persisted saga rows for the circle-path funding bridge. Circle's API
    -- is async (tx-id first, hash after confirmation) and its idempotency keys are per-request —
    -- so resume MUST come from these rows + a Circle getTransaction query, never from balance
    -- inference (the turnkey path's shouldSkipFundOperator heuristic does not transfer). One
    -- bridge = three legs sharing a bridge_key; legs are created up-front in one transaction so
    -- "incomplete bridge" is simply "any leg not yet confirmed". amount is atomic USDC (6 dec).
    CREATE TABLE IF NOT EXISTS bridge_legs (
      bridge_key   TEXT NOT NULL,
      leg          TEXT NOT NULL CHECK (leg IN ('fund_operator','approve','deposit_for')),
      entity_key   TEXT NOT NULL,
      amount       TEXT NOT NULL,
      attempt      INTEGER NOT NULL DEFAULT 0,
      circle_tx_id TEXT,
      tx_hash      TEXT,
      state        TEXT NOT NULL CHECK (state IN ('pending','submitted','confirmed','failed','abandoned')),
      error        TEXT,
      created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (bridge_key, leg)
    );
    CREATE INDEX IF NOT EXISTS idx_bridge_legs_entity ON bridge_legs(entity_key, state);

    -- Tier-0: per-(jobKey, step) attempt counters for circle-path job ops. A FAILED Circle tx
    -- burns its deterministic idempotency key (Circle replays the original failed response for a
    -- reused key), so retries MUST derive a fresh key — same invariant the funding bridge keeps
    -- in bridge_legs.attempt (review finding H1).
    CREATE TABLE IF NOT EXISTS job_op_attempts (
      job_key TEXT NOT NULL,
      step    TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (job_key, step)
    );

    -- Kleros pilot cases (design 2026-10-22 section 5.2). Never rows of \`jobs\`: the boot
    -- reconciliation and the escrow refund read \`jobs\` and would act on a pilot case. Nothing in
    -- the API writes these two tables; the pilot CLI does, through SqlitePilotCaseRepository.
    CREATE TABLE IF NOT EXISTS pilot_cases (
      case_id            TEXT PRIMARY KEY,          -- "pc_" + 12 hex
      label              TEXT NOT NULL,             -- "TEST-1": the evidence names it
      mode               TEXT NOT NULL CHECK (mode IN ('rehearsal','testnet','live')),
      status             TEXT NOT NULL CHECK (status IN (
                           'created','funded','submitted','contested','filing','filed',
                           'ruled','settling','settled','filing_unknown','evidence_unknown','failed')),
      chain_id           INTEGER NOT NULL,
      job_contract       TEXT NOT NULL,
      job_id             TEXT UNIQUE,               -- uint256 as decimal
      buyer_address      TEXT NOT NULL, buyer_agent_id  TEXT NOT NULL,
      seller_address     TEXT NOT NULL, seller_agent_id TEXT NOT NULL,
      referee_address    TEXT NOT NULL,
      budget_atomic      TEXT NOT NULL,
      description        TEXT NOT NULL,
      expired_at         INTEGER NOT NULL,          -- unix seconds, as sent to createJob
      deliverable_path   TEXT, deliverable_hash TEXT, deliverable_extension TEXT,
      create_tx_hash TEXT, fund_tx_hash TEXT, submit_tx_hash TEXT,
      created_block_time INTEGER, funded_block_time INTEGER, submitted_block_time INTEGER,
      contest_reason     TEXT, contest_reply TEXT, contested_at INTEGER,
      buyer_record_path  TEXT, seller_record_path TEXT,   -- the two lookup answers, JSON, as read
      evidence_path      TEXT, evidence_sha256 TEXT, evidence_name TEXT,
      kleros_chain       TEXT CHECK (kleros_chain IN ('arbitrum-sepolia-testnet','arbitrum-one','fake')),
      kleros_court_id    INTEGER, kleros_policy_uri TEXT,   -- the mode's deployment, written at \`filing\`; every read sends kleros_chain
      attachment_uri     TEXT, attachment_cid TEXT,
      filing_started_at  INTEGER,
      core_dispute_id    TEXT, local_dispute_id TEXT, create_dispute_tx TEXT, filed_at INTEGER,
      evidence_tx        TEXT, evidence_status TEXT,        -- mined | unknown | simulated
      ruling_status      TEXT, ruling_value TEXT, ruling_tied INTEGER, ruling_round_count INTEGER,
      ruling_label       TEXT, ruling_read_at INTEGER, ruling_deadline TEXT,
      settle_action      TEXT CHECK (settle_action IN ('complete','reject','claimRefund','none')),
      settle_reason      TEXT,                     -- the bytes32 sent
      settle_tx_hash     TEXT, settled_at INTEGER, escrow_outcome TEXT,  -- released | refunded
      error              TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS pilot_case_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id TEXT NOT NULL REFERENCES pilot_cases(case_id),
      step TEXT NOT NULL, status TEXT NOT NULL, ref TEXT, detail TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_cases_status ON pilot_cases(status);

    -- ── doola formation (design 2026-08-19 §3) ────────────────────────────────────────────
    -- NO new EntityStatus values: formation state layers BESIDE the status machine (ENS +
    -- guardian precedents), so the CHECK on entities.status above stays untouched.

    -- Provider-side formation milestones only; on-chain anchor cycles live in oa_anchors.
    -- Keyed by COMPANY since 2026-08-26: the sub-saga runs once per company, not once per agent,
    -- and ten agents sharing a filing must not mean ten filings.
    ${FORMATION_REQUESTS_DDL}
    CREATE INDEX IF NOT EXISTS idx_formation_state ON formation_requests(state, step);
    CREATE INDEX IF NOT EXISTS idx_formation_provider ON formation_requests(provider_ref);
    -- createRequestsSince -- the platform DAILY CEILING, asked on every company creation, i.e. on
    -- the money path. Without it the count is a full scan of every formation ever opened.
    CREATE INDEX IF NOT EXISTS idx_formation_created ON formation_requests(step, created_at);

    ${COMPANIES_STATEMENTS.table}
    ${COMPANIES_STATEMENTS.idx_companies_tenant_created}
    ${FORMATION_PAYMENTS_STATEMENTS.table}
    ${FORMATION_PAYMENTS_STATEMENTS.idx_formation_payments_one_live}
    ${FORMATION_PAYMENTS_STATEMENTS.idx_formation_payments_company}
    ${FORMATION_PAYMENTS_STATEMENTS.idx_formation_payments_status_window}
    -- A customer's declaration of an existing company, and the operator's checks of it.
    ${COMPANY_DECLARATIONS_DDL}
    ${COMPANY_CHECKS_DDL}
    -- The guardian's identity checks, and the trail of everything done to them.
    ${GUARDIAN_IDENTITY_CHECKS_DDL}
    ${IDENTITY_CHECK_EVENTS_DDL}
    -- The provider sessions of the automatic identity check.
    ${IDENTITY_SESSIONS_DDL}
    -- The Guardian's declarations of where they live, the operator's decisions on a held one, and
    -- the operator's exceptions for a named account.
    ${GUARDIAN_RESIDENCE_DDL}
    -- The in-process scheduler's last run of each job.
    ${SCHEDULED_JOB_RUNS_DDL}
    -- Every email the product sends, until the delivery job has sent it.
    ${EMAIL_OUTBOX_DDL}
    -- The delivery events that arrived before their email's row was sent.
    ${EMAIL_DELIVERY_ORPHANS_DDL}
    -- The Guardian's recorded email address, where the notice of a grant goes.
    ${GUARDIAN_EMAILS_DDL}

    -- Anchor cycles: one row PER MANIFEST VERSION. Deliberately NOT keyed like bridge_legs
    -- (entity, step) — a bridge has exactly one of each leg, whereas an entity accumulates
    -- v1, v2, v3… and two cycles must be able to coexist (audit H1).
    CREATE TABLE IF NOT EXISTS oa_anchors (
      entity_key    TEXT NOT NULL,
      version       INTEGER NOT NULL,
      manifest_hash TEXT NOT NULL,
      state         TEXT NOT NULL CHECK (state IN
                    ('pending','scheduled','executed','vetoed','superseded','failed')),
      schedule_tx   TEXT, execute_tx TEXT,
      executable_at INTEGER,
      attempt       INTEGER NOT NULL DEFAULT 0,
      error         TEXT,
      -- Backoff for a cycle parked WITHOUT burning an attempt (PR 3, the parkFormationStep rule).
      -- A transport failure on a broadcast or a receipt read tells us nothing about whether the
      -- amendment is going through, so it must never count toward abandonment; the interval
      -- itself is then the row's only memory of how many times this has happened. Two scalars
      -- rather than formation_requests' detail blob: there are exactly two numbers, and a JSON
      -- parse per row per tick buys nothing.
      retry_interval_ms INTEGER,
      next_retry_at     INTEGER,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (entity_key, version)
    );
    CREATE INDEX IF NOT EXISTS idx_oa_anchors_state ON oa_anchors(state, entity_key, version);

    -- Webhook dedupe + audit. A webhook is a WAKE-UP SIGNAL, never a source of facts: the
    -- payload is persisted for forensics, and processors always re-fetch authoritative state
    -- from doola over TLS. processed_at NULL = still owed to the sweeper.
    CREATE TABLE IF NOT EXISTS doola_webhook_events (
      event_id TEXT PRIMARY KEY, event_name TEXT NOT NULL,
      provider_ref TEXT, payload TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, processed_at TEXT
    );
    -- PARTIAL index: the sweeper's only query is "what is unprocessed?", and the table is
    -- swept after 30d, so indexing the processed majority would be pure write cost.
    CREATE INDEX IF NOT EXISTS idx_doola_events_pending ON doola_webhook_events(processed_at)
      WHERE processed_at IS NULL;

    -- Controller PII — its OWN table, never spec_json / views / transparency / metadata / logs.
    -- The table only: its indexes come after the rebuild guard below.
    ${FORMATION_PARTIES_STATEMENTS.table}

    -- Small key/value marker table for one-shot data migrations (guards below), distinct from the
    -- additive schema (table/column) migrations, which are idempotent by construction.
    CREATE TABLE IF NOT EXISTS meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Additive migration for pre-existing dev DBs (new tables/columns only).
  const cols = (db.prepare("PRAGMA table_info(entities)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!cols.includes("owner_tenant_id"))
    db.exec("ALTER TABLE entities ADD COLUMN owner_tenant_id TEXT");
  if (!cols.includes("error")) db.exec("ALTER TABLE entities ADD COLUMN error TEXT");
  if (!cols.includes("spec_json")) db.exec("ALTER TABLE entities ADD COLUMN spec_json TEXT");
  if (!cols.includes("per_tx_cap")) db.exec("ALTER TABLE entities ADD COLUMN per_tx_cap TEXT");
  if (!cols.includes("trust_policy")) db.exec("ALTER TABLE entities ADD COLUMN trust_policy TEXT");
  if (!cols.includes("root_passkey_id"))
    db.exec("ALTER TABLE entities ADD COLUMN root_passkey_id TEXT");
  // Tier-0 (audit item 7): custody provider + Circle wallet ids + stored pocket address (so read
  // paths can stop deriving from the master seed) + rotation forensics.
  if (!cols.includes("wallet_provider"))
    db.exec("ALTER TABLE entities ADD COLUMN wallet_provider TEXT");
  if (!cols.includes("circle_wallet_set_id"))
    db.exec("ALTER TABLE entities ADD COLUMN circle_wallet_set_id TEXT");
  if (!cols.includes("circle_operator_wallet_id"))
    db.exec("ALTER TABLE entities ADD COLUMN circle_operator_wallet_id TEXT");
  if (!cols.includes("circle_pocket_wallet_id"))
    db.exec("ALTER TABLE entities ADD COLUMN circle_pocket_wallet_id TEXT");
  if (!cols.includes("pocket_address"))
    db.exec("ALTER TABLE entities ADD COLUMN pocket_address TEXT");
  if (!cols.includes("previous_operator"))
    db.exec("ALTER TABLE entities ADD COLUMN previous_operator TEXT");
  if (!cols.includes("operator_rotated_at"))
    db.exec("ALTER TABLE entities ADD COLUMN operator_rotated_at INTEGER");
  if (!cols.includes("public_id")) db.exec("ALTER TABLE entities ADD COLUMN public_id TEXT");
  db.exec(ENTITIES_STATEMENTS.idx_entities_public_id);
  // ── The FLEET's operator addresses: NOT indexed (finding B4) ──────────────────────────────
  //
  // Three partial NOCASE indexes lived here, to make `assertPaymentAddressSeparation` an indexed
  // EXISTS rather than a scan. They are dropped, and the check may scan.
  //
  // It runs ONCE, at API boot, on a deployment that charges. A scan of `entities` at that moment
  // costs microseconds on any fleet this system will have in the next several years — while an
  // index is paid for on EVERY write to the table, forever, on every deployment including the
  // ones that never charge for anything. That is the wrong trade for a yes/no question asked at
  // startup. Dropped rather than left in place: an index nobody needs is still a thing to keep
  // correct through every future column change.
  db.exec("DROP INDEX IF EXISTS idx_entities_operator_addr");
  db.exec("DROP INDEX IF EXISTS idx_entities_previous_operator_addr");
  db.exec("DROP INDEX IF EXISTS idx_entities_pocket_addr");

  // doola formation (design §3). Purely additive: NULL formation_provider = legacy/stub forever
  // (the 13 testnet + existing prod agents are never backfilled). The three hash/version columns
  // exist because the monitor and the guardian veto UI read `entities` through a fixed projection
  // — version NUMBERS alone cannot feed the compromise rule or the veto card (audit H3/14).
  if (!cols.includes("formation_provider"))
    db.exec("ALTER TABLE entities ADD COLUMN formation_provider TEXT");
  if (!cols.includes("formation_environment"))
    db.exec("ALTER TABLE entities ADD COLUMN formation_environment TEXT");
  // The REAL EIN, once the IRS issues one. `ein` above stays the on-chain-frozen value.
  if (!cols.includes("ein_real")) db.exec("ALTER TABLE entities ADD COLUMN ein_real TEXT");
  if (!cols.includes("formation_filed_at"))
    db.exec("ALTER TABLE entities ADD COLUMN formation_filed_at INTEGER");
  if (!cols.includes("formation_filing_number"))
    db.exec("ALTER TABLE entities ADD COLUMN formation_filing_number TEXT");
  if (!cols.includes("oa_manifest_version"))
    db.exec("ALTER TABLE entities ADD COLUMN oa_manifest_version INTEGER");
  if (!cols.includes("oa_manifest_anchored_hash"))
    db.exec("ALTER TABLE entities ADD COLUMN oa_manifest_anchored_hash TEXT");
  if (!cols.includes("oa_manifest_pending_hash"))
    db.exec("ALTER TABLE entities ADD COLUMN oa_manifest_pending_hash TEXT");
  if (!cols.includes("oa_amendment_executable_at"))
    db.exec("ALTER TABLE entities ADD COLUMN oa_amendment_executable_at INTEGER");
  // PR 3: the pending VERSION beside the pending hash. The design listed only the hash, and the
  // hash is what DECIDES every rule — the monitor compares hashes, and its regression case is a
  // hash comparison too. The version is the fixed PROJECTION the monitor's alerts and the tenant's
  // guardian card render (audit H3): "amendment v3 is pending" is the sentence an operator can
  // act on, where a bare keccak is not. Same projection, one more column.
  if (!cols.includes("oa_manifest_pending_version"))
    db.exec("ALTER TABLE entities ADD COLUMN oa_manifest_pending_version INTEGER");

  // oa_anchors gained its two backoff columns in PR 3 (see the DDL above); a database created by
  // PR 1 has the table without them.
  const anchorCols = (db.prepare("PRAGMA table_info(oa_anchors)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!anchorCols.includes("retry_interval_ms"))
    db.exec("ALTER TABLE oa_anchors ADD COLUMN retry_interval_ms INTEGER");
  if (!anchorCols.includes("next_retry_at"))
    db.exec("ALTER TABLE oa_anchors ADD COLUMN next_retry_at INTEGER");

  // The `documents` table (declared-unused since v1) becomes the index for real legal PDFs.
  // The existing `path NOT NULL` is satisfied by DocumentStore.putBytes. System of record for
  // the BYTES is doola (re-fetchable via provider_doc_id); this is our hash-pinned index.
  const docCols = (db.prepare("PRAGMA table_info(documents)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!docCols.includes("entity_key")) db.exec("ALTER TABLE documents ADD COLUMN entity_key TEXT");
  if (!docCols.includes("doc_type")) db.exec("ALTER TABLE documents ADD COLUMN doc_type TEXT");
  if (!docCols.includes("sha256")) db.exec("ALTER TABLE documents ADD COLUMN sha256 TEXT");
  if (!docCols.includes("content_type"))
    db.exec("ALTER TABLE documents ADD COLUMN content_type TEXT");
  if (!docCols.includes("size")) db.exec("ALTER TABLE documents ADD COLUMN size INTEGER");
  if (!docCols.includes("provider_doc_id"))
    db.exec("ALTER TABLE documents ADD COLUMN provider_doc_id TEXT");
  // A customer's evidence uploads share the index with the provider's documents, and `source`
  // tells them apart: DEFAULT 'provider' is the truth for every row written before it existed.
  // `expires_at` is when an upload's bytes may go and `bytes_deleted_at` when they went, both unix
  // seconds; the row itself stays, with its hash. A provider document leaves both NULL, since its
  // bytes never expire.
  for (const [col, type] of [
    ["source", "TEXT NOT NULL DEFAULT 'provider'"],
    ["expires_at", "INTEGER"],
    ["bytes_deleted_at", "INTEGER"],
  ] as const)
    if (!docCols.includes(col)) db.exec(`ALTER TABLE documents ADD COLUMN ${col} ${type}`);

  // The last annual report the Wyoming registry showed at the operator's check: its report year,
  // and the date it was filed on. Each column CHECKs its own shape (SQLite accepts a column CHECK
  // added to a table that holds rows: every existing row is NULL, which it allows); the rules
  // across fields are the check repository's. A check written before them stays NULL for good (the
  // no-update trigger), which reads as "not recorded".
  const checkCols = (
    db.prepare("PRAGMA table_info(company_checks)").all() as { name: string }[]
  ).map((c) => c.name);
  for (const [col, definition] of [
    [
      "last_report_period",
      "INTEGER CHECK (last_report_period IS NULL OR (typeof(last_report_period) = 'integer' AND last_report_period BETWEEN 1990 AND 2200))",
    ],
    [
      "last_report_filed_on",
      "TEXT CHECK (last_report_filed_on IS NULL OR (length(last_report_filed_on) = 10 AND last_report_filed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'))",
    ],
  ] as const)
    if (!checkCols.includes(col))
      db.exec(`ALTER TABLE company_checks ADD COLUMN ${col} ${definition}`);

  // companies.purpose_kind (see COMPANIES_DDL), ALTER-if-missing, the house idiom. HERE, before
  // the first refusal below: `formation:abandon` runs without `migrate()` and constructs the
  // company repository, so a migration that refuses further down must still leave the column.
  const companyCols = (db.prepare("PRAGMA table_info(companies)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!companyCols.includes("purpose_kind"))
    db.exec(
      "ALTER TABLE companies ADD COLUMN purpose_kind TEXT NOT NULL DEFAULT 'agent' CHECK (purpose_kind IN ('agent', 'legal_body'))",
    );
  // The backfill, on EVERY boot: DEFAULT 'agent' is the truth for every row written before the
  // column existed but one kind. A customer's own declared company (provider 'customer',
  // CUSTOMER_PROVIDER) stands behind a legal body, never behind an agent. Not once under a `meta`
  // marker: after a rollback to the build before this one and a roll forward again, the customer
  // companies that build wrote read 'agent' and this has to correct them. Idempotent, and it
  // touches no other row. `updated_at` is left alone, since nothing about the company changed.
  // ASKED FIRST, with a read: an UPDATE takes the write lock even when it matches no row, and a
  // start that finds everything in sync must not wait for another process's writer
  // (legalBodySchemaVersion.test.ts).
  const customerRowsToCorrect = db
    .prepare(
      "SELECT EXISTS (SELECT 1 FROM companies WHERE provider = 'customer' AND purpose_kind <> 'legal_body') AS found",
    )
    .get() as { found: number };
  if (customerRowsToCorrect.found === 1)
    db.exec(
      "UPDATE companies SET purpose_kind = 'legal_body' WHERE provider = 'customer' AND purpose_kind <> 'legal_body'",
    );

  // formation_parties: PR 1's shape was keyed by entity_key with no tenant column, which cannot
  // express a party that exists BEFORE its entity does (the intake handle, design §5). Rebuild
  // rather than ALTER: PR 1 shipped no writer for this table — the endpoint that produces rows
  // arrives in PR 2 — so on every database that has ever existed there is provably nothing to
  // preserve, and a drop+create leaves the documented key structure (PRIMARY KEY, UNIQUE) that a
  // 12-step ALTER dance cannot add anyway.
  //
  // "Provably nothing to preserve" is an argument about the code that shipped, and the code that
  // shipped is not the only thing that can put rows in a table. So the drop ASKS: a legacy-shaped
  // table with any rows in it refuses the boot, by name, rather than silently destroying personal
  // data nobody can get back. There is no automatic migration path for those rows — the columns
  // the new shape needs (`party_id`, `tenant_id`) do not exist to derive them from — so the
  // honest answer is an operator decision, not a guess.
  const partyCols = (
    db.prepare("PRAGMA table_info(formation_parties)").all() as { name: string }[]
  ).map((c) => c.name);
  if (partyCols.length > 0 && !partyCols.includes("party_id")) {
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM formation_parties").get() as { n: number };
    if (n > 0)
      throw new Error(
        `refusing to migrate: formation_parties still has PR 1's shape (no party_id column) and holds ${n} row(s). That table is the only one in the system carrying personal data, the rebuild this migration performs is a DROP, and the new shape's keys (party_id, tenant_id) cannot be derived from the old one. Back the rows up and remove them, or rename the table aside, then restart.`,
      );
    db.exec(`DROP TABLE formation_parties;${FORMATION_PARTIES_STATEMENTS.table}`);
  }
  // The 2026-08-26 columns, ALTER-if-missing (the house idiom) and BEFORE the index block below,
  // which now indexes `company_id`: indexing a column that does not exist yet fails the boot.
  const partyColsNow = (
    db.prepare("PRAGMA table_info(formation_parties)").all() as { name: string }[]
  ).map((c) => c.name);
  if (!partyColsNow.includes("company_id"))
    db.exec("ALTER TABLE formation_parties ADD COLUMN company_id TEXT");
  for (const [col, type] of [
    ["ssn_ciphertext", "BLOB"],
    ["ssn_iv", "BLOB"],
    ["ssn_key_id", "TEXT"],
    ["ssn_deleted_at", "TEXT"],
    // A2: the capture clock and the erasure reason. NULL on every existing row, which both
    // readers handle — the retention query falls back to the company's `created_at` (the clock
    // A2 shipped with), and a NULL reason means "nothing was ever erased here".
    ["ssn_captured_at", "TEXT"],
    ["ssn_erased_reason", "TEXT"],
    // F-A-2a: the marketing consent, in unix milliseconds. NULL on every existing row: nobody
    // consented before the box asked.
    ["marketing_consent_at", "INTEGER"],
  ] as const)
    if (!partyColsNow.includes(col))
      db.exec(`ALTER TABLE formation_parties ADD COLUMN ${col} ${type}`);
  db.exec(FORMATION_PARTIES_STATEMENTS.idx_formation_parties_tenant);
  db.exec(FORMATION_PARTIES_STATEMENTS.idx_formation_parties_company);
  db.exec(FORMATION_PARTIES_STATEMENTS.idx_formation_parties_ssn_held);

  // formation_payments: the B1-gate columns, ALTER-if-missing (the house idiom). The table
  // itself is A1's; these four are what turn the AUTHORIZATION into the durable artifact —
  // `pay_to` pins the payee at quote time, `signature` is the thing a resume re-submits, and
  // `broadcast_count` says how many times we have composed a transaction for it (which is also
  // the fee-bump ladder). A database created before this build has the table without them.
  const payCols = (
    db.prepare("PRAGMA table_info(formation_payments)").all() as { name: string }[]
  ).map((c) => c.name);
  for (const [col, type] of [
    ["pay_to", "TEXT"],
    ["signature", "TEXT"],
    ["broadcast_count", "INTEGER NOT NULL DEFAULT 0"],
    ["quoted_block", "INTEGER"],
    ["ttl_at", "INTEGER"],
    ["last_nonce", "INTEGER"],
    ["last_max_fee", "TEXT"],
    ["last_priority_fee", "TEXT"],
  ] as const)
    if (!payCols.includes(col)) db.exec(`ALTER TABLE formation_payments ADD COLUMN ${col} ${type}`);

  // Hedera rail (design 2026-09-10 D5, D24): network is NULL for every Arc row, so a mainnet
  // flip never mislabels history; the partial unique index is what makes a reported Hedera
  // transaction id count once.
  const ledgerCols = (
    db.prepare("PRAGMA table_info(payments_ledger)").all() as { name: string }[]
  ).map((c) => c.name);
  if (!ledgerCols.includes("network"))
    db.exec("ALTER TABLE payments_ledger ADD COLUMN network TEXT");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_ledger_network_ref ON payments_ledger(network, batch_ref) WHERE network IS NOT NULL",
  );
  for (const [col, type] of [
    ["hedera_account_id", "TEXT"],
    ["hedera_agent_public_key", "TEXT"],
    ["hedera_guardian_public_key", "TEXT"],
    ["hedera_linked_at", "INTEGER"],
    ["hedera_agent_id", "TEXT"],
    ["hedera_register_tx", "TEXT"],
    ["uaid", "TEXT"],
    // The policy change this backend scheduled and has not seen executed (design 2026-10-23,
    // section 4.5): JSON, written only by `setScheduledPolicy`, so a pending change survives a
    // page reload. NULL on every existing row, which reads as nothing scheduled.
    ["scheduled_policy_json", "TEXT"],
  ] as const)
    if (!cols.includes(col)) db.exec(`ALTER TABLE entities ADD COLUMN ${col} ${type}`);

  // formation_requests.next_poll_at: ALTER-if-missing, the house idiom. A database created by
  // PR 2's first migration has the column; one created by an earlier build of PR 2 does not, and
  // a NULL there reads as "never polled", which is exactly right for every existing row.
  const reqCols = (
    db.prepare("PRAGMA table_info(formation_requests)").all() as { name: string }[]
  ).map((c) => c.name);
  if (!reqCols.includes("next_poll_at"))
    db.exec("ALTER TABLE formation_requests ADD COLUMN next_poll_at INTEGER");

  // ── The 2026-08-26 re-key: companies become the home of a filing (design §2). Everything it
  //    touches — the new columns, the synthesis, the table rebuild and the assertion — is in one
  //    place because the ORDER is the whole safety argument. It is a no-op on a database that has
  //    already been through it, and on a brand-new one.
  migrateFormationToCompanies(db);

  // The documents index is keyed by OUR derived id (documentIndexRepository.documentIndexId), but
  // the fact that makes a re-fetch idempotent is (company, doola document id) — so that pair is
  // the constraint, and a second insert for a document we already stored is a no-op rather than a
  // duplicate row pointing at a second copy of the same bytes. The entity-keyed pair it replaces
  // is dropped: a document can be fetched before any agent attaches, so the entity key is not a
  // key at all any more. `idx_documents_entity` stays for the legacy rows, which keep their
  // entity-derived index id and file path as opaque locators.
  db.exec("DROP INDEX IF EXISTS idx_documents_entity_provider");
  db.exec(DOCUMENTS_STATEMENTS.idx_documents_company_provider);
  db.exec(DOCUMENTS_STATEMENTS.idx_documents_entity);
  db.exec(DOCUMENTS_STATEMENTS.idx_documents_company);

  // The per-human meter's second counter (ruling FP-R1). DEFAULT 0 is the right value for every
  // existing row: no paid attempt has been claimed against the units it already carries, so the
  // first payment-carrying request in the window still gets the attempt its 402 bought.
  const usageCols = (db.prepare("PRAGMA table_info(world_usage)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!usageCols.includes("paid_attempts"))
    db.exec("ALTER TABLE world_usage ADD COLUMN paid_attempts INTEGER NOT NULL DEFAULT 0");

  const akCols = (db.prepare("PRAGMA table_info(api_keys)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!akCols.includes("entity_id")) db.exec("ALTER TABLE api_keys ADD COLUMN entity_id TEXT");
  if (!akCols.includes("capability")) db.exec("ALTER TABLE api_keys ADD COLUMN capability TEXT");
  if (!akCols.includes("expires_at")) db.exec("ALTER TABLE api_keys ADD COLUMN expires_at INTEGER");

  // One-shot data migration (S1): promote every existing key whose effective capability is 'spend'
  // (stored 'spend' or legacy NULL) to the new top rung 'provision'. Strictly behavior-preserving —
  // these keys could already call fund_treasury/onboard_agent under the old single-rung "spend"
  // gate, so after promotion they still can and nothing new is granted. Guarded by a `meta` marker
  // so a re-run never re-promotes a key deliberately minted as 'spend' after this migration ran.
  // See back/docs/design/2026-07-20-s1-fund-treasury-authorization.md.
  const CAPABILITY_BACKFILL_KEY = "apikey_capability_provision_backfill";
  const backfillDone = db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(CAPABILITY_BACKFILL_KEY);
  if (!backfillDone) {
    db.transaction(() => {
      db.exec(
        "UPDATE api_keys SET capability = 'provision' WHERE capability IS NULL OR capability = 'spend'",
      );
      db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, '1')").run(
        CAPABILITY_BACKFILL_KEY,
      );
    })();
  }

  const pkCols = (db.prepare("PRAGMA table_info(passkeys)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!pkCols.includes("revoked_at")) db.exec("ALTER TABLE passkeys ADD COLUMN revoked_at INTEGER");

  // WHERE THE ESCROW OF A DEAD JOB IS. Two columns, added by a guarded ADD COLUMN, which touches
  // no row: `jobs` is the table that holds the failed rows whose budget is still in the contract,
  // and those are the rows this feature exists to repay. At the end of the migration's
  // transaction, a table whose stored text differs from its definition is brought to it by the
  // checked rebuild (`alignOlderTable`), every row kept.
  //
  // NULL is the right value for every row written before this change: nobody has read the chain
  // for them yet, so "unknown" is the truth, and `listEscrowedUnrefunded` treats NULL and
  // 'escrowed' alike for exactly that reason. The status CHECK list is deliberately NOT touched:
  // a refund is a property of a `failed` row, not a status of its own.
  const jobCols = (db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!jobCols.includes("refund_tx_hash"))
    db.exec("ALTER TABLE jobs ADD COLUMN refund_tx_hash TEXT");
  if (!jobCols.includes("escrow_state")) db.exec("ALTER TABLE jobs ADD COLUMN escrow_state TEXT");

  const plCols = (db.prepare("PRAGMA table_info(payments_ledger)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!plCols.includes("entity_key"))
    db.exec("ALTER TABLE payments_ledger ADD COLUMN entity_key TEXT");
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_payments_ledger_entity ON payments_ledger(entity_key, status)",
  );

  // The controller's WILDCARD_ROLE ledger: its own function, because `ledger:prefill` creates this
  // one table on a database the previous release may still be serving, without the rest of migrate.
  ensureControllerRoleLedger(db);

  // Legal bodies: their own tables (see LEGAL_BODIES_DDL), created late so the companies table
  // their foreign key points at exists on every database shape. Not a bare exec of the DDL: a
  // database that ran an earlier version of it is brought up to this one, or refused.
  const rebuilt: string[] = [];
  const rebuiltWhen = (table: string, done: boolean) => {
    if (done) rebuilt.push(table);
  };
  const held: (() => void)[] = [];
  const hold: OpsLineSink = (write) => {
    held.push(write);
  };
  const after = options.afterStep ?? (() => {});
  const span = (): AccountsBackfill | undefined => {
    rebuiltWhen("legal_bodies", applyLegalBodySchema(db, hold));
    after("legal_bodies");
    // The statement log references `legal_bodies`, so it comes once they exist. Outside the
    // legal-body schema step, which compares and recreates only its own two tables.
    db.exec(STATEMENT_LOG_DDL);
    // The agreement adoptions reference `legal_bodies` too, and stand outside that step alike.
    db.exec(AGREEMENT_ADOPTIONS_DDL);
    addAdoptionStatementColumn(db);
    addAdoptionNoticeColumn(db);
    addAdoptionAgentIdColumn(db);
    addAdoptionAgentKeyColumn(db);
    addAdoptionStartVersionColumn(db);
    addAdoptionImplementationColumn(db);
    addAdoptionAmendmentDelayColumn(db);
    // An adoption names its signer: the table is rebuilt once to its definition, with every column
    // the steps above added.
    rebuiltWhen("agreement_adoptions", migrateAdoptionSignerKind(db));
    after("agreement_adoptions");
    // The grants of an order reference `legal_bodies` as well, and stand outside that step alike.
    db.exec(CHARTER_GRANTS_DDL);
    // The first publications of a Charter reference `legal_bodies` too, and stand outside that step
    // alike.
    db.exec(CHARTER_PUBLICATIONS_DDL);
    // The changes of an order's grants reference `legal_bodies` too, and stand outside that step
    // alike. After `charter_grants`, whose rows their triggers read and one of whose triggers they
    // add.
    db.exec(CHARTER_GRANT_CHANGES_DDL);
    // …and so does a change of a grant, rebuilt once to its definition likewise.
    rebuiltWhen("charter_grant_changes", migrateGrantChangeSignerKind(db));
    after("charter_grant_changes");
    // The funnel's tables: the statement reads reference `legal_bodies` as well. The sign-ins are
    // recorded from the moment their table is created, and that moment is kept with it; the
    // accounts the database already knows are filled in with it (`backfillTenantFirstSeen`).
    // As the legal-body schema step does it: a look first, which takes no write lock, so a start
    // that finds the tables in place never waits for another process's write; and when something is
    // missing, an IMMEDIATE transaction that decides again under the write lock. Two processes may
    // migrate on the same first boot (the API and an operator's command): a deferred transaction
    // reads first, so both could find no table, and the second's write would then fail at once
    // (SQLITE_BUSY: no wait helps a read made before the other's commit). An immediate one takes the
    // lock before it reads: the second waits, then finds the table and writes nothing.
    const funnelInPlace =
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM sqlite_master
            WHERE (type = 'table' AND name IN ('tenant_first_seen', 'statement_reads'))
               OR (type = 'index' AND name = 'idx_statement_reads_day')`,
          )
          .get() as { n: number }
      ).n === 3;
    if (!funnelInPlace)
      db.transaction(() => {
        const created =
          db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenant_first_seen'",
            )
            .get() === undefined;
        db.exec(FUNNEL_DDL);
        if (created) {
          const earliest = backfillTenantFirstSeen(db);
          const now = Date.now();
          const keep = db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)");
          keep.run(
            "funnel_first_seen_since",
            String(Math.min(earliest ?? Number.POSITIVE_INFINITY, now)),
          );
          // The sign-ins themselves are recorded from now: before it, the stage counts what the
          // backfill found, each account's earliest stored row.
          keep.run("funnel_first_seen_recorded_since", String(now));
        }
      }).immediate();
    // A first sign-in made under `address` is kept under `account_id`, once.
    rebuiltWhen("tenant_first_seen", migrateFirstSeenAccountId(db));
    after("tenant_first_seen");
    // The treasury of record references `legal_bodies` too, and stands outside that step likewise.
    db.exec(TREASURY_DECLARATIONS_DDL);
    // …and so do the notes of the company's pot.
    db.exec(POT_DECLARATIONS_DDL);
    // A note of the pot keeps its guardian: the table is rebuilt once to its definition, after the
    // legal bodies whose guardians it reads.
    rebuiltWhen("pot_declarations", migratePotGuardian(db));
    after("pot_declarations");
    // The screenings reference only their own rows.
    db.exec(SCREENINGS_DDL);
    // The access list references nothing.
    db.exec(ACCESS_LIST_DDL);
    // The World ID exception list and its history reference nothing either.
    db.exec(WORLD_ID_EXCEPTIONS_DDL);
    // The sealed names reference the screenings, and a clearance erases its hit's. No write lock
    // when every object of the DDL is in place (`applyScreeningNamesSchema`).
    applyScreeningNamesSchema(db);
    // The links of the Guardian's notices reference `legal_bodies`, as the treasury of record and
    // the pot's notes do.
    db.exec(GRANT_NOTICE_LINKS_DDL);
    // The cursor of the reader of the factory's changes references nothing.
    db.exec(LEGAL_BODY_NOTICE_CURSOR_DDL);
    // An outbox made before its latest kind is rebuilt with every kind; no write lock when they are
    // all in place (`migrateEmailOutboxKinds`).
    migrateEmailOutboxKinds(db);
    // The Guardian's World ID session references its verification, created above with the rest of
    // World's tables; the presence checks reference `legal_bodies`, as the links do.
    db.exec(GUARDIAN_WORLD_SESSIONS_DDL);
    db.exec(GRANT_PRESENCE_CHECKS_DDL);
    // A presence check's account may be an id of either form: rebuilt once to its definition.
    rebuiltWhen("grant_presence_checks", migratePresenceAccountId(db));
    after("grant_presence_checks");
    // The accounts, their wallets and their sessions reference only one another. Then the wallet
    // each credential was made with and the payer each quote was made for, one guarded ADD COLUMN
    // each, as every other column is added; and the accounts the database already knows, once
    // (`backfillAccounts`), which fills those columns too.
    db.exec(ACCOUNTS_DDL);
    // A founder's Face ID sign-in, whose rows name accounts and read their wallets.
    db.exec(FOUNDER_SIGN_INS_DDL);
    // Their recovery kit and guardian accounts, whose rows read those wallets and the companies.
    db.exec(GUARDIAN_ACCOUNTS_DDL);
    for (const [table, column] of ACCOUNT_WALLET_COLUMNS) {
      const names = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
        (c) => c.name,
      );
      if (!names.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
    after("accounts");
    const counts = backfillAccounts(db, hold);
    after("accounts_backfill");
    // THE SEVEN OLDER TABLES TAKE THEIR DEFINITIONS (`OLDER_TABLE_DDL`), last. A database with
    // history got some of their columns one build at a time, each added last, and may store them in
    // another layout than a fresh database's: a table stored otherwise than its definition is
    // rebuilt to it, every row kept under its row number; one stored as defined is left alone. A
    // column, an index or a table rule its definition does not have stops the start
    // (`alignOlderTable`): the migration's transaction is undone. On a database of the shapes the
    // tests hold (`EARLIER_SHAPES`) that leaves the file as it was; an older database keeps every
    // change the builds in between make before that transaction.
    //
    // The rule for every later build. Any ALTER TABLE on one of these tables comes before these
    // steps, and its column is also written into the table's definition, last, on a line of its
    // own, as its ALTER names it; a column missing from the definition would stop every start on
    // every database. "Last" means last of the COLUMNS, before the table's constraints: on `jobs`
    // and `world_usage`, which end with table constraints, SQLite puts a column added by ALTER
    // TABLE before the first table constraint. The new column is written into the definition with
    // no SQL comment inside the table's text: a comment is part of the stored text, so every
    // database that got the column by ALTER TABLE would be rebuilt once more. A new index or table
    // rule on one of them is a named statement of its `<T>_STATEMENTS`, with its own run site in
    // `migrate` after the ALTER of every column it names.
    //
    // Taking away or renaming a column, an index or a table rule of one of the seven is not covered
    // by these steps: `alignOlderTable` has no way to leave a column behind, and the rebuild
    // refuses a column, an index or a rule the definition does not name. Such a change needs its
    // own step before these, as the earlier rebuilds have (`dropColumns`), or every database with
    // history stops at its start.
    rebuiltWhen("companies", alignOlderTable(db, "companies"));
    after("aligned_companies");
    rebuiltWhen("formation_parties", alignOlderTable(db, "formation_parties"));
    after("aligned_formation_parties");
    rebuiltWhen("formation_payments", alignOlderTable(db, "formation_payments"));
    after("aligned_formation_payments");
    rebuiltWhen("entities", alignOlderTable(db, "entities"));
    after("aligned_entities");
    rebuiltWhen("documents", alignOlderTable(db, "documents"));
    after("aligned_documents");
    rebuiltWhen("jobs", alignOlderTable(db, "jobs"));
    after("aligned_jobs");
    rebuiltWhen("world_usage", alignOlderTable(db, "world_usage"));
    after("aligned_world_usage");
    return counts;
  };
  const accountsBackfill = migrationSpanHasWork(db) ? db.transaction(span).immediate() : span();
  for (const write of held) write();
  // A start that rebuilt tables says so once the transaction that rebuilt them has committed: one
  // line, naming them in the order they were rebuilt. A start that rebuilt nothing writes none, and
  // a start that failed has thrown before this line and rebuilt nothing in the end.
  if (rebuilt.length > 0) opsLog("tables_rebuilt", { tables: [...rebuilt] });

  // Founding 5 applications. Additive and independent of formation: a row is a person who asked
  // to be considered, not a company. Nothing here mints an invite or waives a filing fee. It lives
  // in migrate() itself, not in the company re-key, because a fresh database returns from that
  // re-key before the legacy path.
  db.exec(`
    CREATE TABLE IF NOT EXISTS founding_applications (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      email TEXT NOT NULL,
      x_handle TEXT,
      agent_name TEXT NOT NULL,
      description TEXT NOT NULL,
      utm TEXT,
      via TEXT NOT NULL DEFAULT 'web' CHECK (via IN ('web','mcp')),
      status TEXT NOT NULL DEFAULT 'new'
        CHECK (status IN ('new','shortlist','winner','rejected','waitlist')),
      UNIQUE (email),
      UNIQUE (x_handle)
    );
    CREATE INDEX IF NOT EXISTS idx_founding_applications_created
      ON founding_applications(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_founding_applications_status
      ON founding_applications(status, created_at DESC);
  `);
  // A database created before the form was shortened still has name, money use, link, stack,
  // consent, or an IP hash. CREATE TABLE IF NOT EXISTS will not change it, so the row is rebuilt
  // without them. Review scores are dropped with that rebuild: nothing reads them.
  slimFoundingApplications(db);
  return { accountsBackfill, rebuilt };
}

/** Drop founding columns and the review table the form no longer uses. */
function slimFoundingApplications(db: Database.Database): void {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'founding_applications'",
    )
    .get();
  const reviews = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'founding_reviews'")
    .get();
  if (!table && !reviews) return;
  const cols = table
    ? (db.prepare("PRAGMA table_info(founding_applications)").all() as { name: string }[]).map(
        (col) => col.name,
      )
    : [];
  const stale =
    cols.includes("name") ||
    cols.includes("consent_at") ||
    cols.includes("money_use") ||
    cols.includes("ip_hash");
  if (!stale && !reviews) return;

  // foreign_keys cannot change inside a transaction, and reviews point at applications.
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      if (stale) {
        db.exec(`
          CREATE TABLE founding_applications_next (
            id TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL,
            email TEXT NOT NULL,
            x_handle TEXT,
            agent_name TEXT NOT NULL,
            description TEXT NOT NULL,
            utm TEXT,
            via TEXT NOT NULL DEFAULT 'web' CHECK (via IN ('web','mcp')),
            status TEXT NOT NULL DEFAULT 'new'
              CHECK (status IN ('new','shortlist','winner','rejected','waitlist')),
            UNIQUE (email),
            UNIQUE (x_handle)
          );
          INSERT INTO founding_applications_next
            (id, created_at, email, x_handle, agent_name, description, utm, via, status)
          SELECT id, created_at, email, NULLIF(TRIM(x_handle), ''),
                 agent_name, description, utm, via, status
            FROM founding_applications;
          DROP TABLE founding_applications;
          ALTER TABLE founding_applications_next RENAME TO founding_applications;
          CREATE INDEX IF NOT EXISTS idx_founding_applications_created
            ON founding_applications(created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_founding_applications_status
            ON founding_applications(status, created_at DESC);
        `);
      }
      db.exec("DROP TABLE IF EXISTS founding_reviews");
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

/**
 * Where an account the database already knows appears first: every table that holds an account
 * (a tenant, a key's or a challenge's owner, a waiver's redeemer, an adoption's guardian) and the
 * time its row was made, with that time's unit, as its writer stores it: `text` is UTC text as
 * SQLite's CURRENT_TIMESTAMP writes it; `ms` unix milliseconds (`Date.now()` at the write);
 * `seconds` unix seconds. A World ID row keeps its latest verification, so its time may be later
 * than the account's first; the earliest of all the tables is what is kept.
 */
const KNOWN_ACCOUNT_SOURCES: readonly {
  table: string;
  account: string;
  time: string;
  unit: "text" | "ms" | "seconds";
}[] = [
  { table: "entities", account: "owner_tenant_id", time: "created_at", unit: "text" },
  { table: "companies", account: "tenant_id", time: "created_at", unit: "text" },
  { table: "legal_bodies", account: "tenant_id", time: "created_at", unit: "text" },
  { table: "company_declarations", account: "tenant_id", time: "created_at", unit: "text" },
  { table: "guardian_identity_checks", account: "tenant_id", time: "created_at", unit: "text" },
  { table: "formation_parties", account: "tenant_id", time: "created_at", unit: "text" },
  { table: "jobs", account: "owner_tenant_id", time: "created_at", unit: "text" },
  { table: "payment_idempotency", account: "tenant_id", time: "created_at", unit: "text" },
  { table: "agentbook_registrations", account: "tenant_id", time: "created_at", unit: "text" },
  { table: "guardian_verifications", account: "tenant_id", time: "verified_at", unit: "ms" },
  { table: "guardian_attestations", account: "tenant_id", time: "verified_at", unit: "ms" },
  { table: "guardian_waivers", account: "redeemed_by", time: "redeemed_at", unit: "ms" },
  { table: "world_requests", account: "tenant_id", time: "created_at", unit: "ms" },
  { table: "api_keys", account: "owner_tenant", time: "created_at", unit: "ms" },
  { table: "passkeys", account: "owner_tenant", time: "created_at", unit: "ms" },
  { table: "webauthn_challenges", account: "owner_tenant", time: "issued_at", unit: "ms" },
  { table: "link_codes", account: "owner_tenant", time: "issued_at", unit: "ms" },
  { table: "agreement_adoptions", account: "guardian", time: "adopted_at", unit: "seconds" },
];

/**
 * THE ACCOUNTS A DATABASE KNEW BEFORE ITS SIGN-INS WERE RECORDED. Run once, by `migrate`, in the
 * transaction that creates `tenant_first_seen`: every account any table of `KNOWN_ACCOUNT_SOURCES`
 * holds gets a row at the earliest time those tables hold for it, so an account that signed in
 * before this build is not counted as a new sign-in at its next one (the sign-in's INSERT OR
 * IGNORE keeps the backfilled time). Accounts are compared in lower case and stored checksummed,
 * the spelling `POST /auth/verify` writes. A value that is not an address, or a time that is not
 * one, is left out rather than refused: the migrate must not fail on an old row's shape. Answers
 * the earliest time written, undefined when none was.
 */
function backfillTenantFirstSeen(db: Database.Database): number | undefined {
  // Each unit to milliseconds, and the storage class a time of that unit has.
  const units = {
    text: { ms: (c: string) => `(CAST(strftime('%s', ${c}) AS INTEGER) * 1000)`, type: "text" },
    ms: { ms: (c: string) => c, type: "integer" },
    seconds: { ms: (c: string) => `(${c} * 1000)`, type: "integer" },
  } as const;
  const hasColumns = (table: string, columns: string[]) => {
    const names = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
      (c) => c.name,
    );
    return columns.every((c) => names.includes(c));
  };
  const selects = KNOWN_ACCOUNT_SOURCES.filter((s) => hasColumns(s.table, [s.account, s.time])).map(
    ({ table, account, time, unit }) =>
      `SELECT ${account} AS account, ${units[unit].ms(time)} AS t FROM ${table}
        WHERE typeof(${account}) = 'text' AND typeof(${time}) = '${units[unit].type}'`,
  );
  // The earliest time per account, among the times the table can hold: a value out of range (a
  // time in seconds in a milliseconds column, text that is no time) is never the earliest.
  const known = db
    .prepare(
      `SELECT lower(account) AS account, MIN(t) AS t FROM (${selects.join(" UNION ALL ")})
        WHERE t BETWEEN ${MIN_MILLIS} AND ${Number.MAX_SAFE_INTEGER}
        GROUP BY lower(account)`,
    )
    .all() as { account: string; t: number }[];
  const insert = db.prepare(
    "INSERT OR IGNORE INTO tenant_first_seen (account_id, first_seen_at) VALUES (?, ?)",
  );
  let earliest: number | undefined;
  for (const { account, t } of known) {
    if (!isAddress(account, { strict: false }) || !Number.isSafeInteger(t)) continue;
    insert.run(getAddress(account), t);
    earliest = Math.min(earliest ?? t, t);
  }
  return earliest;
}

/**
 * The columns that name the wallet a row was made with, each added by a guarded ADD COLUMN: the
 * wallet of an API key, a passkey and a link code (the session's wallet at the time), and the
 * payer a formation quote was made for, the one wallet that may sign it.
 */
const ACCOUNT_WALLET_COLUMNS = [
  ["api_keys", "wallet"],
  ["passkeys", "wallet"],
  ["link_codes", "wallet"],
  ["formation_payments", "quote_payer"],
] as const;

/** The `meta` key of the backfill of the accounts: set once it has run. */
const ACCOUNTS_BACKFILL_KEY = "accounts_backfill_2026_12";

/**
 * The names an `ACCOUNT_TABLES` column had before a rebuild renamed it: the backfill reads the
 * column under whichever of its names the table has.
 */
const EARLIER_ACCOUNT_COLUMN_NAMES: Readonly<Record<string, string>> = {
  "tenant_first_seen.account_id": "address",
};

/** What `backfillAccounts` did. */
export interface AccountsBackfill {
  /** The accounts it opened, each with its first wallet. */
  accounts: number;
  /** The API keys, passkeys and link codes that hold no wallet once it has run. */
  credentialsWithoutWallet: number;
  /** The formation quotes that name no payer once it has run. */
  quotesWithoutPayer: number;
}

/**
 * EVERY ACCOUNT THE DATABASE ALREADY KNOWS GETS ITS ROW AND ITS FIRST WALLET. Run once, by
 * `migrate`, under the `meta` key `accounts_backfill_2026_12`, in the house form: a look that takes
 * no write lock, so a start that finds it done never waits for another process's write; then one
 * IMMEDIATE transaction that looks again under the write lock, so a second process that started
 * with the first waits, then finds it done and writes nothing. In that transaction:
 *
 *  1. every distinct value of every `ACCOUNT_TABLES` column (under the entry's condition, where it
 *     has one), compared in lower case, that is an address in any spelling gets one `accounts`
 *     row (its id the address in EIP-55, the id the session gives it; origin `backfill`; created
 *     at its first sign-in's time where `tenant_first_seen` has one, else the time of this run)
 *     and one `account_wallets` row (the same address, proven by `backfill`, started at the same
 *     time);
 *  2. each API key, passkey and link code with no wallet is given its owner's address,
 *     checksummed, where the owner is an address;
 *  3. each formation quote with no payer is given its company's account, checksummed, where that
 *     is an address.
 *
 * Then one ops line, `accounts_backfilled`, with the three counts, unless all three are zero,
 * handed to `lines` (`migrate` writes it once its own transaction has committed). A value that is
 * not an address is left out, never refused: the start must not fail on an old row's shape. The
 * zero address is left out with them, as no wallet row can hold it. Answers the counts, undefined
 * when it had already run.
 */
export function backfillAccounts(
  db: Database.Database,
  lines: OpsLineSink = WRITE_AT_ONCE,
): AccountsBackfill | undefined {
  const done = () => accountsBackfillDone(db);
  if (done()) return undefined;
  const counts = db
    .transaction((): AccountsBackfill | undefined => {
      if (done()) return undefined;
      const now = Date.now();
      const columnsOf = (table: string): string[] =>
        (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      /** The column's name in this database, or null where the table or the column is not here. */
      const columnIn = (table: string, column: string): string | null => {
        const names = columnsOf(table);
        if (names.includes(column)) return column;
        const earlier = EARLIER_ACCOUNT_COLUMN_NAMES[`${table}.${column}`];
        return earlier !== undefined && names.includes(earlier) ? earlier : null;
      };
      /** An address the wallet table can hold, in lower case: SQL over the column `c`. */
      const isWallet = (c: string) =>
        `${sqlIsAddress(c)} AND lower(${c}) <> '0x0000000000000000000000000000000000000000'`;

      // 1. The accounts, and their first wallets.
      const selects: string[] = [];
      for (const entry of ACCOUNT_TABLES) {
        const c = columnIn(entry.table, entry.column);
        if (c !== null)
          selects.push(
            `SELECT lower("${c}") AS a FROM ${entry.table}
              WHERE ${isWallet(`"${c}"`)} AND ${accountRowsWhere(entry)}`,
          );
      }
      const known = (
        selects.length === 0
          ? []
          : db
              .prepare(`SELECT DISTINCT a FROM (${selects.join(" UNION ALL ")}) ORDER BY a`)
              .pluck()
              .all()
      ) as string[];
      const firstSeen = new Map<string, number>();
      const seenColumn = columnIn("tenant_first_seen", "account_id");
      if (seenColumn !== null)
        for (const { a, t } of db
          .prepare(
            `SELECT lower("${seenColumn}") AS a, MIN(first_seen_at) AS t FROM tenant_first_seen
              WHERE ${isWallet(`"${seenColumn}"`)} GROUP BY lower("${seenColumn}")`,
          )
          .all() as { a: string; t: number }[])
          firstSeen.set(a, t);
      const hasAccount = db.prepare("SELECT 1 FROM accounts WHERE lower(account_id) = ?");
      const hasWallet = db.prepare("SELECT 1 FROM account_wallets WHERE lower(wallet) = ?");
      const insertAccount = db.prepare(
        "INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'backfill', ?)",
      );
      const insertWallet = db.prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         VALUES (?, ?, 'backfill', ?)`,
      );
      let accounts = 0;
      for (const address of known) {
        if (hasAccount.get(address) !== undefined || hasWallet.get(address) !== undefined) continue;
        // A legacy id is its wallet, checksummed: one checksum serves both rows.
        const accountId = legacyAccountIdOf(address as Address);
        const at = firstSeen.get(address) ?? now;
        insertAccount.run(accountId, at);
        insertWallet.run(accountId, accountId, at);
        accounts += 1;
      }

      // 2. The wallet each credential was made with.
      let credentialsWithoutWallet = 0;
      for (const table of ["api_keys", "passkeys", "link_codes"]) {
        const set = db.prepare(`UPDATE ${table} SET wallet = ? WHERE rowid = ?`);
        for (const { r, owner } of db
          .prepare(
            `SELECT rowid AS r, owner_tenant AS owner FROM ${table}
              WHERE wallet IS NULL AND ${isWallet("owner_tenant")}`,
          )
          .all() as { r: number; owner: string }[])
          set.run(getAddress(owner), r);
        credentialsWithoutWallet += db
          .prepare(`SELECT count(*) FROM ${table} WHERE wallet IS NULL`)
          .pluck()
          .get() as number;
      }

      // 3. The payer each quote was made for: its company's account.
      const setPayer = db.prepare("UPDATE formation_payments SET quote_payer = ? WHERE rowid = ?");
      for (const { r, tenant } of db
        .prepare(
          `SELECT p.rowid AS r, c.tenant_id AS tenant
             FROM formation_payments p JOIN companies c ON c.company_id = p.company_id
            WHERE p.quote_payer IS NULL AND ${isWallet("c.tenant_id")}`,
        )
        .all() as { r: number; tenant: string }[])
        setPayer.run(getAddress(tenant), r);
      const quotesWithoutPayer = db
        .prepare("SELECT count(*) FROM formation_payments WHERE quote_payer IS NULL")
        .pluck()
        .get() as number;

      db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(
        ACCOUNTS_BACKFILL_KEY,
        String(now),
      );
      return { accounts, credentialsWithoutWallet, quotesWithoutPayer };
    })
    .immediate();
  // The line reports what was committed, so it is written once the transaction is; and only when
  // there is something to report: a database with no account, no credential and no quote (a new
  // one) has nothing to say.
  if (
    counts !== undefined &&
    (counts.accounts > 0 || counts.credentialsWithoutWallet > 0 || counts.quotesWithoutPayer > 0)
  ) {
    const line = { ...counts };
    lines(() => opsLog("accounts_backfilled", line));
  }
  return counts;
}

/** Whether the accounts' backfill has run: its `meta` key is set. */
const accountsBackfillDone = (db: Database.Database): boolean =>
  db.prepare("SELECT 1 FROM meta WHERE key = ?").get(ACCOUNTS_BACKFILL_KEY) !== undefined;

/** Marker for the one-shot 2026-08-26 re-key (design §2 steps 1-5). */
const COMPANY_REKEY_MARKER = "formation_company_rekey_2026_08_26";

/** The message the refusal predicate throws. Exported so the test asserts the sentence an
 *  operator actually reads, and so the CLI escape hatch is named in exactly one place. */
export function companyRekeyRefusalMessage(entityKeys: string[]): string {
  return `refusing to migrate: the formation sub-saga is being re-keyed from entities to COMPANIES, and ${entityKeys.length} create_provider row(s) are still in flight (${entityKeys.slice(0, 5).join(", ")}${entityKeys.length > 5 ? ", …" : ""}). Re-keying a live create rotates its idempotency key, and doola would file a SECOND real Wyoming LLC under a second real fee. Wait for each one to reach a terminal state, or — for a row parked forever on a human decision — abandon it deliberately with: npm run cli -- formation:abandon <entityKey>`;
}

/**
 * The SECOND step-1 refusal: an entity holding formation state with NO pin of its own.
 *
 * `companies.environment` is NOT NULL and it decides where a filing is ROUTED — the create step
 * compares it against the deployment's own environment and refuses on a mismatch. There is no
 * honest value to synthesize for an entity that never carried one, and the migration used to
 * write `'sandbox'` on the grounds that it would make the check refuse. That is a guess dressed
 * as a safety property: on a sandbox box it refuses nothing, and it silently decides for a real
 * responsible party's filing which host their identity is sent to.
 *
 * The cohort is impossible under the rules on `main` — the pin, the company and the party bind
 * are written in ONE claim transaction — so a row in it means hand-edited data or a shape that
 * predates that rule, and either way a human has to say what the pin is. Named, loudly, rather
 * than defaulted.
 */
export function companyRekeyUnpinnedRefusalMessage(entityKeys: string[]): string {
  const one = entityKeys.length === 1;
  return `refusing to migrate: ${entityKeys.length} entit${one ? "y holds" : "ies hold"} formation state (a formation provider, a bound responsible party, a sub-saga row or a document) but ${one ? "carries" : "carry"} an INCOMPLETE formation pin — provider or environment is NULL (${entityKeys.slice(0, 5).join(", ")}${entityKeys.length > 5 ? ", …" : ""}). companies.provider and companies.environment are both NOT NULL, and the environment is what routes a filing at sandbox or at production; this migration will not invent either. Pinning such a row to "sandbox" would silently decide, on a sandbox box, that a real person's identity is filed there. Under the current claim rules the pin, the company and the party bind are written in one transaction, so this shape cannot be produced any more — set formation_provider AND formation_environment on each entity above deliberately, or erase the party bound to it, and re-run.`;
}

/**
 * THE MIGRATION (design 2026-08-26 §2, steps 1-5).
 *
 * It is written out step by step, and specified to the query, because two adversarial passes
 * showed that the naive version files duplicate LLCs, erases live PII and re-anchors the fleet.
 * Every step below exists because of one of those.
 *
 * ONE transaction, a `meta` marker, and a REFUSAL rather than a guess. Additive column work is
 * outside the transaction (it is idempotent by construction and safe to repeat); the data move is
 * inside it, and its final act is an assertion that rolls the whole thing back if a single
 * responsible party would have been left unattached.
 */
function migrateFormationToCompanies(db: Database.Database): void {
  // ── Additive columns first. They are needed whether or not the data move runs (a fresh
  //    database gets `companies` from the DDL block but still needs `entities.company_id`).
  const entityCols = (db.prepare("PRAGMA table_info(entities)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  // WRITE-ONCE. An anchored manifest carries `legal.providerCompanyId`, so re-attaching an entity
  // to a different company would make a permanent on-chain claim false. `upsert` deliberately
  // omits this column from its DO UPDATE list; the only writer is the attach CAS.
  if (!entityCols.includes("company_id"))
    db.exec("ALTER TABLE entities ADD COLUMN company_id TEXT");
  db.exec(ENTITIES_STATEMENTS.idx_entities_company);
  // The company is WRITE-ONCE, by a trigger (see `ENTITIES_STATEMENTS`).
  db.exec(ENTITIES_STATEMENTS.trg_entities_company_write_once);

  const documentCols = (db.prepare("PRAGMA table_info(documents)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  if (!documentCols.includes("company_id"))
    db.exec("ALTER TABLE documents ADD COLUMN company_id TEXT");

  // The anchor scheduler's UNION arm reduces `MAX(updated_at)` per entity on every tick.
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_oa_anchors_entity_updated ON oa_anchors(entity_key, updated_at)",
  );

  const shapeCols = (
    db.prepare("PRAGMA table_info(formation_requests)").all() as { name: string }[]
  ).map((c) => c.name);
  const legacyShape = shapeCols.includes("entity_key");
  const alreadyDone = db.prepare("SELECT value FROM meta WHERE key = ?").get(COMPANY_REKEY_MARKER);

  if (!legacyShape) {
    // Either a fresh database or one that has been through this already. Only the indexes that
    // name the new columns still need asserting.
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_formation_poll_due ON formation_requests(next_poll_at, company_id)",
    );
    dropRetiredIndexes(db);
    if (!alreadyDone)
      db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, '1')").run(
        COMPANY_REKEY_MARKER,
      );
    return;
  }

  // ── Step 1: THE REFUSAL PREDICATE. A `create_provider` row that is not terminal may be holding
  //    a committed company at doola under a key we are about to change. `failed` WITH a
  //    provider_ref is terminal enough (the adopt path owns it); `failed` WITHOUT one is not —
  //    that is exactly the shape of a lost answer, which re-sends the SAME key on its next pass.
  const inFlight = (
    db
      .prepare(
        `SELECT entity_key AS k FROM formation_requests
          WHERE step = 'create_provider'
            AND (state IN ('pending','submitted')
                 OR (state = 'failed' AND provider_ref IS NULL))
          ORDER BY entity_key`,
      )
      .all() as { k: string }[]
  ).map((r) => r.k);
  if (inFlight.length > 0) throw new Error(companyRekeyRefusalMessage(inFlight));

  // ── Step 1b: THE UNPINNED-BUT-STATEFUL REFUSAL. Every entity the synthesis rule below will
  //    mint a company for has to supply that company's `provider` and `environment`, both NOT
  //    NULL, and `environment` is what decides whether the filing is routed at sandbox or at
  //    production. An entity with either half missing has no such value, and there is no safe
  //    default — see the message.
  //
  //    ⚠ The arms below MIRROR the synthesis predicate in step 2 EXACTLY, `formation_provider IS
  //    NOT NULL` included. That arm selects candidates all by itself, so an entity with a
  //    provider and a NULL environment — no party, no step, no document — is a candidate that
  //    matched none of the other three: it sailed past this refusal and died inside the
  //    transaction on the NOT NULL constraint. A rollback, so nothing was corrupted, but a
  //    cryptic one that names no entity and tells the operator nothing they can act on. Any
  //    future widening of the synthesis rule has to be made here too.
  const unpinned = (
    db
      .prepare(
        `SELECT e.idempotency_key AS k
           FROM entities e
           LEFT JOIN formation_parties p
             ON p.entity_key = e.idempotency_key AND p.deleted_at IS NULL
          WHERE e.company_id IS NULL
            AND (e.formation_provider IS NULL OR e.formation_environment IS NULL)
            AND (e.formation_provider IS NOT NULL
                 OR p.party_id IS NOT NULL
                 OR EXISTS (SELECT 1 FROM formation_requests f
                             WHERE f.entity_key = e.idempotency_key)
                 OR EXISTS (SELECT 1 FROM documents d WHERE d.entity_key = e.idempotency_key))
          GROUP BY e.idempotency_key
          ORDER BY e.idempotency_key`,
      )
      .all() as { k: string }[]
  ).map((r) => r.k);
  if (unpinned.length > 0) throw new Error(companyRekeyUnpinnedRefusalMessage(unpinned));

  db.transaction(() => {
    // ── Step 2: THE SYNTHESIS RULE. A company for EVERY entity that holds formation state of any
    //    kind — not only the formed ones. Unopened entities, live filings past `create_provider`
    //    and abandoned-with-a-provider_ref rows all exist, and all of them hold personal data
    //    that must stay ATTACHED: the erasure queries are re-keyed to the company, and a party
    //    left with no company reads as "never used" and is erased on day 7.
    //
    //    The two arms the design names are `formation_provider IS NOT NULL` and "a bound party".
    //    Two more are added here — a formation row, or a document — because both are provably
    //    formation state, and the widened predicate can only ever synthesize MORE rows. A missed
    //    entity would drop its sub-saga rows in step 3.
    const candidates = db
      .prepare(
        `SELECT e.idempotency_key AS key, e.name AS name, e.spec_json AS spec_json,
                e.owner_tenant_id AS owner_tenant_id, e.guardian AS guardian,
                e.formation_provider AS provider, e.formation_environment AS environment,
                e.ein_real AS ein, e.formation_filed_at AS filed_at,
                e.formation_filing_number AS filing_number,
                e.created_at AS created_at, e.updated_at AS updated_at,
                p.tenant_id AS party_tenant, p.synthetic AS party_synthetic,
                (SELECT f.state FROM formation_requests f
                  WHERE f.entity_key = e.idempotency_key
                    AND f.step = 'create_provider') AS create_state
           FROM entities e
           LEFT JOIN formation_parties p
             ON p.entity_key = e.idempotency_key AND p.deleted_at IS NULL
          WHERE e.company_id IS NULL
            AND (e.formation_provider IS NOT NULL
                 OR p.party_id IS NOT NULL
                 OR EXISTS (SELECT 1 FROM formation_requests f
                             WHERE f.entity_key = e.idempotency_key)
                 OR EXISTS (SELECT 1 FROM documents d WHERE d.entity_key = e.idempotency_key))
          ORDER BY e.idempotency_key`,
      )
      .all() as SynthesisCandidate[];

    const insertCompany = db.prepare(
      `INSERT INTO companies
         (company_id, tenant_id, status, provider, environment, synthetic,
          name_options, business_purpose, industry_label, intake_synthesized,
          legal_name_filed, filed_at, filing_number, ein, created_at, updated_at)
       VALUES (@company_id, @tenant_id, @status, @provider, @environment, @synthetic,
               @name_options, @business_purpose, @industry_label, 1,
               NULL, @filed_at, @filing_number, @ein, @created_at, @updated_at)`,
    );
    const attachEntity = db.prepare(
      "UPDATE entities SET company_id = ? WHERE idempotency_key = ? AND company_id IS NULL",
    );
    // Every party of this entity, ERASED ONES INCLUDED: the link is what keeps the audit trail
    // readable, and an erased row has nothing left to protect.
    const attachParty = db.prepare(
      "UPDATE formation_parties SET company_id = ? WHERE entity_key = ? AND company_id IS NULL",
    );
    // Index ids and file paths are NOT re-derived: manifests commit to {type, sha256, name}, so
    // the bytes and their hashes must not move. The column is the lookup key from here on.
    const attachDocs = db.prepare(
      "UPDATE documents SET company_id = ? WHERE entity_key = ? AND company_id IS NULL",
    );

    for (const c of candidates) {
      const companyId = randomUUID();
      insertCompany.run({
        company_id: companyId,
        // Every company has an owner. A legacy row with no tenant falls back to its party's
        // tenant and then to the guardian address, which is the tenant id by construction.
        tenant_id: c.owner_tenant_id ?? c.party_tenant ?? c.guardian,
        // The COMPANY-level twin of the legacy step's verdict (§4.6: `abandoned` has three
        // writers and all three move the step and the company together). A synthesized `ready`
        // over an abandoned create said the filing was still open, which put the company back in
        // `listUnopened`'s reach — an abandoned formation re-opened by the first sweep after the
        // upgrade — and made it attachable and quota-chargeable again.
        status: c.create_state === "abandoned" ? "abandoned" : "ready",
        provider: c.provider ?? "doola",
        // Straight from the entity's own pin. Step 1b has already refused every row that has
        // none, because there is no honest value to invent for a column that routes a filing.
        environment: c.environment,
        synthetic: c.party_synthetic ?? 0,
        name_options: JSON.stringify(companyNameOptions(c.name)),
        business_purpose: purposeOf(c.spec_json),
        industry_label: DEFAULT_INDUSTRY,
        // The legal facts move to the company row. The entity columns stay populated (nothing
        // reads them after this migration) so the move is reversible by inspection.
        filed_at: c.filed_at,
        filing_number: c.filing_number,
        ein: c.ein,
        created_at: c.created_at,
        updated_at: c.updated_at,
      });
      attachEntity.run(companyId, c.key);
      attachParty.run(companyId, c.key);
      attachDocs.run(companyId, c.key);
    }

    // ── Step 3: REBUILD `formation_requests` on the new key. SQLite cannot alter a primary key,
    //    and the house precedent for a populated-table rebuild is refuse-unless-clean — which
    //    step 1 has just guaranteed for the only rows that could be harmed.
    //
    //    The INSERT enumerates columns and copies the timestamps VERBATIM. `updated_at` is what
    //    `factsMovedSince`, the anchor scheduler's UNION arm, the retry clock, the stall detector
    //    and `listPollDue` all read: re-stamping it would make every formed entity due forever
    //    and starve the 50-row anchor batch on the first tick after the upgrade.
    const legacyCount = (
      db.prepare("SELECT COUNT(*) AS n FROM formation_requests").get() as { n: number }
    ).n;
    db.exec("ALTER TABLE formation_requests RENAME TO formation_requests_legacy");
    db.exec(FORMATION_REQUESTS_DDL);
    db.exec(
      `INSERT INTO formation_requests
         (company_id, step, state, attempt, provider_ref, detail, error, next_poll_at,
          created_at, updated_at, facts_updated_at)
       SELECT e.company_id, l.step, l.state, l.attempt, l.provider_ref, l.detail, l.error,
              l.next_poll_at, l.created_at, l.updated_at, l.updated_at
         FROM formation_requests_legacy l
         JOIN entities e ON e.idempotency_key = l.entity_key
        WHERE e.company_id IS NOT NULL`,
    );
    const movedCount = (
      db.prepare("SELECT COUNT(*) AS n FROM formation_requests").get() as { n: number }
    ).n;
    if (movedCount !== legacyCount)
      throw new Error(
        `refusing to migrate: ${legacyCount} formation_requests row(s) went in and ${movedCount} came out — some belong to an entity the company synthesis did not cover, and dropping a sub-saga row would strand a real filing. Nothing has been changed.`,
      );
    db.exec("DROP TABLE formation_requests_legacy");
    db.exec("CREATE INDEX IF NOT EXISTS idx_formation_state ON formation_requests(state, step)");
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_formation_provider ON formation_requests(provider_ref)",
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_formation_poll_due ON formation_requests(next_poll_at, company_id)",
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_formation_created ON formation_requests(step, created_at)",
    );

    // ── Step 4: THE POST-MIGRATION ASSERTION, inside the transaction. A live party bound to an
    //    entity and attached to no company is the exact shape `listStaleUnbound` would erase, and
    //    what it would erase is the responsible party of a real Wyoming filing.
    const orphans = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM formation_parties
            WHERE deleted_at IS NULL AND entity_key IS NOT NULL AND company_id IS NULL`,
        )
        .get() as { n: number }
    ).n;
    if (orphans > 0)
      throw new Error(
        `refusing to migrate: ${orphans} bound formation part${orphans === 1 ? "y" : "ies"} would be left with no company, and the erasure sweep reads an unattached party as "never used". Nothing has been changed.`,
      );

    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, '1')").run(COMPANY_REKEY_MARKER);
  })();

  dropRetiredIndexes(db);
}

/**
 * Indexes this schema used to carry and no longer earns.
 *
 * `idx_formation_facts` was built for the anchor scheduler's UNION arm, which compared
 * `facts_updated_at` per row. Since the arm became a per-COMPANY aggregate (2026-08-26 §3) NO
 * query has a predicate or an ordering on that column alone — it is only ever read as `MAX(...)`
 * inside a group — so the index is pure write amplification on the hottest write path in the
 * formation loop.
 *
 * `idx_companies_tenant` was `(tenant_id, status)`; `listByTenant` orders by
 * `created_at DESC`, and `idx_companies_tenant_created` is what actually serves it.
 *
 * Idempotent, and run on every boot: `CREATE INDEX IF NOT EXISTS` will not redefine an index that
 * already exists under the same name, so dropping by name is the only way an upgraded box gets
 * the new shape.
 */
function dropRetiredIndexes(db: Database.Database): void {
  db.exec("DROP INDEX IF EXISTS idx_formation_facts");
  db.exec("DROP INDEX IF EXISTS idx_companies_tenant");
}

interface SynthesisCandidate {
  key: string;
  name: string;
  spec_json: string | null;
  owner_tenant_id: string | null;
  guardian: string;
  provider: string | null;
  environment: string | null;
  ein: string | null;
  filed_at: number | null;
  filing_number: string | null;
  created_at: string;
  updated_at: string;
  party_tenant: string | null;
  party_synthetic: number | null;
  /** The legacy `create_provider` state, which the synthesized company's status mirrors. */
  create_state: string | null;
}

/** The business purpose a migrated company inherits: the description the entity was forwarding to
 *  doola, or the default. A corrupt spec blob yields the default rather than throwing — this is a
 *  migration, and an unreadable blob must never be the reason a box cannot boot. */
function purposeOf(specJson: string | null): string {
  if (!specJson) return DEFAULT_DESCRIPTION;
  try {
    const spec = JSON.parse(specJson) as { metadata?: { description?: unknown } };
    const d = spec.metadata?.description;
    return typeof d === "string" && d.trim() ? d.trim() : DEFAULT_DESCRIPTION;
  } catch {
    return DEFAULT_DESCRIPTION;
  }
}

/**
 * The controller's WILDCARD_ROLE ledger table, created or brought up to date on its own.
 *
 * migrate() calls it like any other step. `ledger:prefill` calls ONLY this, because it runs against
 * a database the previous release may still be serving, where the rest of migrate (one-shot data
 * moves included) must wait for the release that follows. Idempotent: CREATE IF NOT EXISTS, then
 * additive columns.
 */
export function ensureControllerRoleLedger(db: Database.Database): void {
  // The controller's WILDCARD_ROLE holders, rebuilt from its RoleGranted/RoleRevoked logs and kept
  // here so each boot resumes from cursor_block instead of replaying from the deploy block.
  // holders_json is a JSON array of { account, grantedTx, grantedBlock }; addresses lowercase.
  // deploy_tx and deploy_block are the controller's creation, verified once on chain and kept so
  // later boots skip that check and a changed CONTROLLER_DEPLOY_TX is caught, never overwritten.
  db.exec(`
    CREATE TABLE IF NOT EXISTS controller_role_ledger (
      controller   TEXT    NOT NULL,
      chain_id     INTEGER NOT NULL,
      cursor_block INTEGER NOT NULL,
      holders_json TEXT    NOT NULL,
      deploy_tx    TEXT,
      deploy_block INTEGER,
      PRIMARY KEY (controller, chain_id)
    );
  `);
  // NULL on a row written before the deploy columns existed: the next boot verifies the deploy
  // transaction on chain and fills both in.
  const cols = (
    db.prepare("PRAGMA table_info(controller_role_ledger)").all() as { name: string }[]
  ).map((c) => c.name);
  if (!cols.includes("deploy_tx"))
    db.exec("ALTER TABLE controller_role_ledger ADD COLUMN deploy_tx TEXT");
  if (!cols.includes("deploy_block"))
    db.exec("ALTER TABLE controller_role_ledger ADD COLUMN deploy_block INTEGER");
}
