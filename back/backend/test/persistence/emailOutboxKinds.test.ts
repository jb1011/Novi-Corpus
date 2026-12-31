/**
 * The kinds of the email outbox on a database made before `legal_body_change_notice` was one of
 * them (`migrateEmailOutboxKinds`, src/persistence/db.ts). The table's CHECK lists the kinds and
 * SQLite cannot change a CHECK in place, so the start rebuilds a table made with the older list:
 * every row comes out as it went in, every column and its rowid; the three indexes are there; the
 * table is the code's definition; the new kind is taken and an unknown one is still refused. A
 * second start changes nothing and takes no write lock; a move that fails leaves the table as it
 * was. A fresh database is made with the new list directly.
 *
 * Every address is an invention under example.test.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import { migrate, migrateEmailOutboxKinds, openDatabase } from "../../src/persistence/db";
import { OUTBOX_KINDS } from "../../src/persistence/emailOutboxRepository";

/** The outbox as it was made before the notice of a change recorded on a legal body: seven kinds,
 *  and the same columns, CHECKs and indexes as today. */
const OLDER_EMAIL_OUTBOX_DDL = `
  CREATE TABLE IF NOT EXISTS email_outbox (
    email_id            TEXT PRIMARY KEY,
    kind                TEXT NOT NULL CHECK (kind IN ('filing_landed', 'waitlist_confirm',
                          'invite_code', 'identity_link', 'contact_upsert',
                          'grant_signature_notice', 'grant_change_notice')),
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
  CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox(status, next_attempt_at);
  CREATE INDEX IF NOT EXISTS idx_email_outbox_failed ON email_outbox(failed_at)
    WHERE failed_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_email_outbox_provider_message
    ON email_outbox(provider_message_id) WHERE provider_message_id IS NOT NULL;
`;

const INDEXES = [
  "idx_email_outbox_due",
  "idx_email_outbox_failed",
  "idx_email_outbox_provider_message",
];

/** Milliseconds. */
const T0 = 1_800_000_000_000;

const COLUMNS = [
  "email_id",
  "kind",
  "subject_ref",
  "idempotency_key",
  "to_address",
  "subject",
  "text",
  "html",
  "status",
  "attempts",
  "next_attempt_at",
  "provider_message_id",
  "delivery_state",
  "delivery_at",
  "last_error",
  "created_at",
  "sent_at",
  "failed_at",
] as const;
type OutboxColumns = Record<(typeof COLUMNS)[number], string | number | null>;

/** A pending row, a sent row with its delivery, a failed row with its error, and a contact write:
 *  every column set somewhere, and every NULL a row may hold. */
const ROWS: OutboxColumns[] = [
  {
    email_id: "em_pending",
    kind: "grant_signature_notice",
    subject_ref: "lb_pub_1",
    idempotency_key: "grant_signature_notice:lb_pub_1:1",
    to_address: "first@example.test",
    subject: "A grant of authority to an agent was asked for with your Guardian Wallet",
    text: "the text",
    html: "<p>the html</p>",
    status: "pending",
    attempts: 2,
    next_attempt_at: T0 + 60_000,
    provider_message_id: null,
    delivery_state: null,
    delivery_at: null,
    last_error: "http_503:unavailable",
    created_at: T0,
    sent_at: null,
    failed_at: null,
  },
  {
    email_id: "em_sent",
    kind: "grant_change_notice",
    subject_ref: "lb_pub_2",
    idempotency_key: "grant_change_notice:lb_pub_2:1:1",
    to_address: null,
    subject: "A grant of your agent was revoked with your Guardian Wallet",
    text: null,
    html: null,
    status: "sent",
    attempts: 1,
    next_attempt_at: null,
    provider_message_id: "msg_0001",
    delivery_state: "delivered",
    delivery_at: T0 + 9_000,
    last_error: null,
    created_at: T0 + 1_000,
    sent_at: T0 + 8_000,
    failed_at: null,
  },
  {
    email_id: "em_failed",
    kind: "identity_link",
    subject_ref: "0xabcdef0123",
    idempotency_key: "identity_link:abc:2026-12-01",
    to_address: null,
    subject: "Confirm who you are",
    text: "the failed text",
    html: "<p>the failed html</p>",
    status: "failed",
    attempts: 8,
    next_attempt_at: null,
    provider_message_id: null,
    delivery_state: null,
    delivery_at: null,
    last_error: "http_422:invalid_to",
    created_at: T0 + 2_000,
    sent_at: null,
    failed_at: T0 + 3_000,
  },
  {
    email_id: "em_contact",
    kind: "contact_upsert",
    subject_ref: "waitlist",
    idempotency_key: "contact_upsert:waitlist:1",
    to_address: "contact@example.test",
    subject: null,
    text: null,
    html: null,
    status: "pending",
    attempts: 0,
    next_attempt_at: T0 + 4_000,
    provider_message_id: null,
    delivery_state: null,
    delivery_at: null,
    last_error: null,
    created_at: T0 + 4_000,
    sent_at: null,
    failed_at: null,
  },
];

function insertRow(db: Database.Database, row: OutboxColumns): void {
  db.prepare(
    `INSERT INTO email_outbox (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map((c) => `@${c}`).join(", ")})`,
  ).run(row);
}

/** A pending email of `kind`, under its own id and key. */
function insertKind(db: Database.Database, kind: string, n: number): void {
  insertRow(db, {
    ...(ROWS[0] as OutboxColumns),
    email_id: `em_kind_${n}`,
    kind,
    idempotency_key: `kind-test:${n}`,
  });
}

/** Every row, every column, the rowid first. */
const rowsOf = (db: Database.Database) =>
  db.prepare("SELECT rowid, * FROM email_outbox ORDER BY email_id").all();

/** Every object of the database, as `sqlite_master` stores it. */
const schemaOf = (db: Database.Database) =>
  db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();

const tableSqlOf = (db: Database.Database) =>
  (
    db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'email_outbox'")
      .get() as { sql: string }
  ).sql;

const indexesOf = (db: Database.Database) =>
  db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'email_outbox' AND sql IS NOT NULL ORDER BY name",
    )
    .all() as { name: string; sql: string }[];

/** The kinds the stored table takes, read from its CHECK. */
function kindsOf(db: Database.Database): string[] {
  const list = /kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/.exec(tableSqlOf(db))?.[1] ?? "";
  return list
    .split(",")
    .map((k) => k.trim().replace(/^'|'$/g, ""))
    .sort();
}

/** A database the code made, migrated whole. */
function fresh(): Database.Database {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

/** A database of the build before: every table the code makes, the outbox as it was then made,
 *  holding `ROWS`. */
function older(db: Database.Database = fresh()): Database.Database {
  db.exec("DROP TABLE email_outbox");
  db.exec(OLDER_EMAIL_OUTBOX_DDL);
  for (const row of ROWS) insertRow(db, row);
  return db;
}

const opened: Database.Database[] = [];
const track = (db: Database.Database) => {
  opened.push(db);
  return db;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of opened.splice(0)) db.close();
});

describe("a database made with the older list of kinds", () => {
  test("the start rebuilds the outbox: the same rows, every column and rowid equal, the three indexes, the code's own table", () => {
    const db = track(older());
    expect(kindsOf(db)).not.toContain("legal_body_change_notice");
    const before = rowsOf(db);
    expect(before).toHaveLength(ROWS.length);

    migrate(db);

    expect(rowsOf(db)).toEqual(before);
    expect(kindsOf(db)).toEqual([...OUTBOX_KINDS].sort());
    const made = track(fresh());
    expect(indexesOf(db).map((i) => i.name)).toEqual(INDEXES);
    expect(indexesOf(db)).toEqual(indexesOf(made));
    expect(db.pragma("table_info(email_outbox)")).toEqual(made.pragma("table_info(email_outbox)"));
    // The renamed table is stored with its name quoted, and is otherwise the code's definition.
    expect(tableSqlOf(db)).toMatch(/^CREATE TABLE "email_outbox" \(/);
    expect(tableSqlOf(db)).toBe(
      tableSqlOf(made).replace(/^CREATE TABLE email_outbox \(/, 'CREATE TABLE "email_outbox" ('),
    );
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'email_outbox_next'").get(),
    ).toBe(undefined);
    // The objects it leaves are the fresh database's, by type and name.
    const names = (d: Database.Database) =>
      (schemaOf(d) as { type: string; name: string }[]).map((o) => `${o.type} ${o.name}`);
    expect(names(db)).toEqual(names(made));
  });

  test("once rebuilt it takes the new kind, still refuses a kind it does not know, and keeps its other rules", () => {
    const db = track(older());
    expect(() => insertKind(db, "legal_body_change_notice", 1)).toThrow(/CHECK constraint failed/);
    migrate(db);
    insertKind(db, "legal_body_change_notice", 1);
    expect(db.prepare("SELECT kind FROM email_outbox WHERE email_id = 'em_kind_1'").get()).toEqual({
      kind: "legal_body_change_notice",
    });
    expect(() => insertKind(db, "newsletter", 2)).toThrow(/CHECK constraint failed/);
    // A sent row that keeps its address is refused, as before.
    expect(() =>
      insertRow(db, {
        ...(ROWS[1] as OutboxColumns),
        email_id: "em_sent_2",
        idempotency_key: "k:sent:2",
        to_address: "kept@example.test",
      }),
    ).toThrow(/CHECK constraint failed/);
    // The key is still unique.
    expect(() => insertRow(db, { ...(ROWS[0] as OutboxColumns), email_id: "em_twin" })).toThrow(
      /UNIQUE constraint failed/,
    );
  });

  test("run again, it changes nothing and opens no transaction: it finds the kind in the quoted definition", () => {
    const db = track(older());
    migrate(db);
    const before = { schema: schemaOf(db), rows: rowsOf(db) };
    const transaction = vi.spyOn(db, "transaction");
    migrateEmailOutboxKinds(db);
    expect(transaction).not.toHaveBeenCalled();
    transaction.mockRestore();
    migrate(db);
    expect({ schema: schemaOf(db), rows: rowsOf(db) }).toEqual(before);
  });

  test("a move that fails part-way leaves the table as it was, and the next start completes it", () => {
    const db = track(older());
    // A table under the name the rebuild writes first: its CREATE fails, and nothing is reused.
    db.exec("CREATE TABLE email_outbox_next (x)");
    const before = { schema: schemaOf(db), rows: rowsOf(db) };
    expect(() => migrateEmailOutboxKinds(db)).toThrow(/already exists/);
    expect(db.inTransaction).toBe(false);
    expect({ schema: schemaOf(db), rows: rowsOf(db) }).toEqual(before);
    db.exec("DROP TABLE email_outbox_next");
    migrateEmailOutboxKinds(db);
    expect(kindsOf(db)).toEqual([...OUTBOX_KINDS].sort());
    expect(rowsOf(db)).toEqual(before.rows);
  });
});

describe("a fresh database", () => {
  test("is made with every kind the code names, and the step has nothing to do", () => {
    const db = track(fresh());
    expect(kindsOf(db)).toEqual([...OUTBOX_KINDS].sort());
    expect(tableSqlOf(db)).toMatch(/^CREATE TABLE email_outbox \(/);
    expect(indexesOf(db).map((i) => i.name)).toEqual(INDEXES);
    const before = schemaOf(db);
    const transaction = vi.spyOn(db, "transaction");
    migrateEmailOutboxKinds(db);
    expect(transaction).not.toHaveBeenCalled();
    expect(schemaOf(db)).toEqual(before);
  });

  test("takes the new kind and refuses a kind it does not know", () => {
    const db = track(fresh());
    insertKind(db, "legal_body_change_notice", 1);
    expect(() => insertKind(db, "newsletter", 2)).toThrow(/CHECK constraint failed/);
    expect(() => insertKind(db, "legal_body_notice", 3)).toThrow(/CHECK constraint failed/);
    // A notice of the new kind is an email: it has its subject.
    expect(() =>
      insertRow(db, {
        ...(ROWS[0] as OutboxColumns),
        email_id: "em_bare",
        kind: "legal_body_change_notice",
        idempotency_key: "kind-test:bare",
        subject: null,
      }),
    ).toThrow(/CHECK constraint failed/);
  });
});

// ── Locking: two connections to one file stand for two processes ──

/** A temp database file in WAL, migrated, then made older when `make` says so; removed with its
 *  directory when `fn` is done. */
function withDatabaseFile(
  make: "older" | "current",
  fn: (first: Database.Database, open: (timeout: number) => Database.Database) => void,
) {
  const dir = mkdtempSync(join(tmpdir(), "email-outbox-kinds-"));
  const path = join(dir, "outbox.db");
  try {
    const first = track(openDatabase(path));
    migrate(first);
    if (make === "older") older(first);
    fn(first, (timeout) => track(new Database(path, { timeout })));
  } finally {
    for (const db of opened.splice(0)) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("locking", () => {
  test("a start that finds every kind in place takes no write lock: it does not wait for a writer", () => {
    withDatabaseFile("current", (first, open) => {
      const second = open(50);
      first.exec("BEGIN IMMEDIATE");
      insertKind(first, "legal_body_change_notice", 1);
      expect(() => second.exec("BEGIN IMMEDIATE")).toThrow(/database is locked/);
      expect(() => migrateEmailOutboxKinds(second)).not.toThrow();
      expect(second.inTransaction).toBe(false);
      first.exec("COMMIT");
    });
  });

  test("a start that must rebuild takes the write lock first, and waits its turn for it", () => {
    withDatabaseFile("older", (first, open) => {
      const second = open(0);
      const before = { schema: schemaOf(first), rows: rowsOf(first) };
      first.exec("BEGIN IMMEDIATE");
      // With no wait allowed, waiting its turn shows as a refusal; nothing was changed.
      expect(() => migrateEmailOutboxKinds(second)).toThrow(/database is locked/);
      first.exec("COMMIT");
      expect({ schema: schemaOf(first), rows: rowsOf(first) }).toEqual(before);
      migrateEmailOutboxKinds(second);
      expect(kindsOf(first)).toEqual([...OUTBOX_KINDS].sort());
      expect(rowsOf(first)).toEqual(before.rows);
    });
  });

  test("once it holds the write lock it looks again: a rebuild another process made meanwhile is not redone", () => {
    withDatabaseFile("older", (first, open) => {
      const second = open(0);
      const rows = rowsOf(first);
      // Between the second process's look and its turn at the lock, the first process rebuilds
      // the table and writes a notice of the new kind.
      let asked = 0;
      const transaction = second.transaction.bind(second);
      vi.spyOn(second, "transaction").mockImplementation(((fn: () => unknown) => {
        asked += 1;
        if (asked === 1) {
          migrateEmailOutboxKinds(first);
          insertKind(first, "legal_body_change_notice", 1);
        }
        return transaction(fn);
      }) as typeof second.transaction);
      // What the second process runs once it holds the lock.
      const statements: string[] = [];
      const exec = second.exec.bind(second);
      vi.spyOn(second, "exec").mockImplementation((sql: string) => {
        statements.push(sql);
        return exec(sql);
      });
      migrateEmailOutboxKinds(second);
      expect(asked).toBe(1);
      expect(statements).toEqual([]);
      expect(schemaOf(second)).toEqual(schemaOf(first));
      expect(kindsOf(second)).toEqual([...OUTBOX_KINDS].sort());
      // Its rows, and the one the other process wrote, are all there, as they were written.
      expect(rowsOf(second)).toEqual(rowsOf(first));
      expect(rowsOf(second)).toHaveLength(rows.length + 1);
    });
  });
});
