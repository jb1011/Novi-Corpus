/**
 * EVERY ACCOUNT A DATABASE ALREADY KNOWS GETS ITS ROW AND ITS FIRST WALLET (`backfillAccounts`, run
 * once by `migrate`): on the schema of each earlier build, seeded with rows of every kind. One
 * account per address whatever spelling its tables keep; its first sign-in's time where it has
 * one; its credentials and its quotes told the wallet they were made with; nothing else moved.
 *
 * The seed's accounts: A holds rows of every kind, its id in two spellings; B a first sign-in only;
 * C credentials only; E a human record (where the shape has the exception list); F is only
 * invited. Every address is a placeholder.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ACCOUNT_TABLES } from "../../src/accounts/accountTables";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { backfillAccounts, migrate, openDatabase } from "../../src/persistence/db";
import {
  EARLIER_SHAPES,
  SEED_MS,
  type SeededShape,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

const BACKFILL_KEY = "accounts_backfill_2026_12";

/** The ops lines `fn` wrote, parsed. */
function opsLinesOf(fn: () => void): Record<string, unknown>[] {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    fn();
    return log.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.startsWith('{"opslog"'))
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  } finally {
    log.mockRestore();
  }
}
const backfillLines = (lines: Record<string, unknown>[]) =>
  lines.filter((l) => l.opslog === "accounts_backfilled");

const tablesOf = (db: Database.Database): Set<string> =>
  new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[],
  );
const columnsOf = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
const hasRowid = (db: Database.Database, table: string): boolean =>
  !/WITHOUT ROWID\s*$/i.test(
    (
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
        .pluck()
        .get(table) as string
    ).trim(),
  );

/**
 * Every row of every table `ACCOUNT_TABLES` names, as SQLite's own literals (storage class and
 * bytes), the rowid included where the table has one. With `columns` (an earlier read's), the same
 * tables over the same columns: so a later read is equal only if no byte of a row that was there
 * moved, the columns and tables `migrate` added aside.
 */
function accountTableRows(
  db: Database.Database,
  columns?: Map<string, string[]>,
): { columns: Map<string, string[]>; rows: Record<string, string[]> } {
  const tables = tablesOf(db);
  const rows: Record<string, string[]> = {};
  const used = new Map<string, string[]>();
  const names = columns?.keys() ?? new Set(ACCOUNT_TABLES.map((e) => e.table));
  for (const table of [...names].sort()) {
    if (!tables.has(table)) continue;
    const cols = columns?.get(table) ?? columnsOf(db, table);
    used.set(table, cols);
    const list = [...(hasRowid(db, table) ? ["rowid"] : []), ...cols]
      .map((c) => `quote("${c}")`)
      .join(" || ',' || ");
    rows[table] = (db.prepare(`SELECT ${list} FROM "${table}"`).pluck().all() as string[]).sort();
  }
  return { columns: used, rows };
}

/** Every row of every table and every schema object, for "a second migrate changes nothing". */
function everything(db: Database.Database): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schema: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid").all(),
  };
  for (const table of [...tablesOf(db)].sort()) {
    const cols = columnsOf(db, table)
      .map((c) => `quote("${c}")`)
      .join(" || ',' || ");
    out[table] = (db.prepare(`SELECT ${cols} FROM "${table}"`).pluck().all() as string[]).sort();
  }
  return out;
}

interface AccountRow {
  account_id: string;
  origin: string;
  created_at: number;
}
const accountsOf = (db: Database.Database, lower: string): AccountRow[] =>
  db
    .prepare("SELECT account_id, origin, created_at FROM accounts WHERE lower(account_id) = ?")
    .all(lower) as AccountRow[];
const walletRowsOf = (db: Database.Database, lower: string) =>
  db
    .prepare(
      `SELECT account_id, wallet, kind, proven_by, started_at, ended_at, end_reason
         FROM account_wallets WHERE lower(wallet) = ? ORDER BY wallet_row_id`,
    )
    .all(lower);

describe.each(EARLIER_SHAPES)("on the shape at %s, seeded, after migrate", (shape) => {
  let db: Database.Database;
  let seeded: SeededShape;
  let before: ReturnType<typeof accountTableRows>;
  let lines: Record<string, unknown>[];
  let ranFrom: number;
  let ranTo: number;

  beforeEach(() => {
    db = earlierShapeDb(shape);
    seeded = seedEarlierShape(db);
    before = accountTableRows(db);
    ranFrom = Date.now();
    lines = opsLinesOf(() => migrate(db));
    ranTo = Date.now();
  });
  afterEach(() => db.close());

  test("A is one account though its id is stored in two spellings, with its address as its one wallet", () => {
    const { A } = seeded.accounts;
    // The two spellings are both in the seed.
    expect(
      db.prepare("SELECT count(*) FROM companies WHERE tenant_id = ?").pluck().get(A.session),
    ).toBe(4);
    expect(
      db.prepare("SELECT count(*) FROM screenings WHERE tenant_id = ?").pluck().get(A.lower),
    ).toBe(2);
    expect(accountsOf(db, A.lower)).toEqual([
      { account_id: A.session, origin: "backfill", created_at: SEED_MS },
    ]);
    expect(walletRowsOf(db, A.lower)).toEqual([
      {
        account_id: A.session,
        wallet: A.session,
        kind: "key",
        proven_by: "backfill",
        started_at: SEED_MS,
        ended_at: null,
        end_reason: null,
      },
    ]);
    const repo = new SqliteAccountRepository(db);
    expect(repo.findByCurrentWallet(A.lower)?.accountId).toBe(A.session);
    expect(repo.find(A.lower)).toEqual({
      accountId: A.session,
      origin: "backfill",
      createdAt: SEED_MS,
      closedAt: null,
    });
  });

  test("B, a first sign-in only, is an account from that sign-in's time", () => {
    const { B } = seeded.accounts;
    expect(accountsOf(db, B.lower)).toEqual([
      { account_id: B.session, origin: "backfill", created_at: SEED_MS + 1000 },
    ]);
    expect(walletRowsOf(db, B.lower)).toMatchObject([
      { wallet: B.session, started_at: SEED_MS + 1000 },
    ]);
  });

  test("C, credentials only, is an account, and its key, passkey and link code hold its address", () => {
    const { A, C } = seeded.accounts;
    const [row] = accountsOf(db, C.lower);
    expect(row?.account_id).toBe(C.session);
    expect(row?.created_at).toBeGreaterThanOrEqual(ranFrom);
    expect(row?.created_at).toBeLessThanOrEqual(ranTo);
    expect(walletRowsOf(db, C.lower)).toMatchObject([
      { wallet: C.session, started_at: row?.created_at },
    ]);
    for (const [who, address] of [
      ["A", A.session],
      ["C", C.session],
    ] as const) {
      expect(
        db.prepare("SELECT wallet FROM api_keys WHERE id = ?").pluck().get(seeded.apiKeys[who].id),
      ).toBe(address);
      expect(
        db.prepare("SELECT wallet FROM passkeys WHERE id = ?").pluck().get(seeded.passkeys[who]),
      ).toBe(address);
      expect(
        db
          .prepare("SELECT wallet FROM link_codes WHERE code = ?")
          .pluck()
          .get(seeded.linkCodes[who]),
      ).toBe(address);
    }
  });

  test("E, which holds a human record, is an account where the shape has the record", () => {
    const { E } = seeded.wallets;
    if (seeded.worldNullifiers.E === null) {
      expect(seeded.omitted.some((o) => o.startsWith("wallet E"))).toBe(true);
      expect(accountsOf(db, E.lower)).toEqual([]);
      return;
    }
    const [row] = accountsOf(db, E.lower);
    expect(row).toMatchObject({ account_id: E.session, origin: "backfill" });
    expect(walletRowsOf(db, E.lower)).toMatchObject([{ wallet: E.session, kind: "key" }]);
  });

  test("F, only invited, is not an account", () => {
    const { F } = seeded.wallets;
    expect(
      db.prepare("SELECT count(*) FROM access_list WHERE address = ?").pluck().get(F.session),
    ).toBe(1);
    expect(accountsOf(db, F.lower)).toEqual([]);
    expect(walletRowsOf(db, F.lower)).toEqual([]);
  });

  test("the accounts are exactly those the account columns name, each with one wallet", () => {
    const { A, B, C } = seeded.accounts;
    const expected = [A, B, C, ...(seeded.worldNullifiers.E === null ? [] : [seeded.wallets.E])]
      .map((a) => a.session)
      .sort();
    expect(db.prepare("SELECT account_id FROM accounts ORDER BY account_id").pluck().all()).toEqual(
      expected,
    );
    expect(db.prepare("SELECT wallet FROM account_wallets ORDER BY wallet").pluck().all()).toEqual(
      expected,
    );
    expect(db.prepare("SELECT count(*) FROM auth_sessions").pluck().get()).toBe(0);
  });

  test("A's quote holds A's address as the payer it was made for", () => {
    const { A } = seeded.accounts;
    const payer = db
      .prepare("SELECT quote_payer FROM formation_payments WHERE payment_id = ?")
      .pluck();
    expect(payer.get(seeded.payments.quoted)).toBe(A.session);
    expect(payer.get(seeded.payments.settled)).toBe(A.session);
    expect(
      db
        .prepare("SELECT payer_address FROM formation_payments WHERE payment_id = ?")
        .pluck()
        .get(seeded.payments.quoted),
    ).toBeNull();
  });

  test("no row of any account table changed a byte, the new columns aside", () => {
    // `tenant_first_seen.address` is `account_id` once migrated (`migrateFirstSeenAccountId`):
    // the same values, under the new name.
    const columns = new Map(
      [...before.columns].map(([table, cols]) => [
        table,
        cols.map((c) => (table === "tenant_first_seen" && c === "address" ? "account_id" : c)),
      ]),
    );
    expect(columns.get("tenant_first_seen")).toEqual(["account_id", "first_seen_at"]);
    expect(accountTableRows(db, columns)).toEqual({ columns, rows: before.rows });
    expect(Object.keys(before.rows).length).toBeGreaterThan(20);
  });

  test("one ops line with the three counts, and the meta key", () => {
    expect(backfillLines(lines)).toEqual([
      expect.objectContaining({
        opslog: "accounts_backfilled",
        accounts: seeded.worldNullifiers.E === null ? 3 : 4,
        credentialsWithoutWallet: 0,
        quotesWithoutPayer: 0,
      }),
    ]);
    expect(db.prepare("SELECT count(*) FROM meta WHERE key = ?").pluck().get(BACKFILL_KEY)).toBe(1);
  });

  test("a second migrate changes nothing and writes no ops line", () => {
    const first = everything(db);
    expect(opsLinesOf(() => migrate(db))).toEqual([]);
    expect(everything(db)).toEqual(first);
    expect(backfillAccounts(db)).toBeUndefined();
    expect(everything(db)).toEqual(first);
  });

  test("every foreign key holds", () => {
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  });
});

describe("a value the backfill cannot read as an address", () => {
  test("is left out, never refused: the start goes on, and the counts say what was left", () => {
    const db = earlierShapeDb("fd12acea");
    try {
      const seeded = seedEarlierShape(db);
      const company = "00000000-0000-4000-8000-00000000bad1";
      db.prepare(
        `INSERT INTO companies (company_id, tenant_id, status, provider, environment, synthetic,
           name_options, business_purpose, industry_label, intake_synthesized, purpose_kind)
         VALUES (?, 'not-an-address', 'draft', 'customer', 'sandbox', 1, '[]', 'x', 'x', 0, 'agent')`,
      ).run(company);
      db.prepare(
        `INSERT INTO formation_payments (payment_id, company_id, product, status, amount_usdc, nonce,
           valid_before)
         VALUES ('pay-bad', ?, 'formation', 'quoted', '1', ?, 1)`,
      ).run(company, `0x${"0b".repeat(32)}`);
      db.prepare(
        "INSERT INTO api_keys (id, owner_tenant, hash, created_at) VALUES ('key-bad', 'not-an-address', 'h', ?)",
      ).run(SEED_MS);
      db.prepare(
        "INSERT INTO link_codes (code, owner_tenant, issued_at, expires_at) VALUES ('code-zero', ?, ?, ?)",
      ).run("0x0000000000000000000000000000000000000000", SEED_MS, SEED_MS + 1);
      db.prepare(
        "INSERT INTO passkeys (id, owner_tenant, challenge, attestation, created_at) VALUES ('pk-blob', ?, 'c', 'a', ?)",
      ).run(Buffer.from(seeded.accounts.C.session), SEED_MS);

      let lines: Record<string, unknown>[] = [];
      expect(() => {
        lines = opsLinesOf(() => migrate(db));
      }).not.toThrow();

      expect(
        db
          .prepare("SELECT count(*) FROM accounts WHERE account_id = 'not-an-address'")
          .pluck()
          .get(),
      ).toBe(0);
      // The zero address is an address, but it is no wallet: it is left out too.
      expect(
        db
          .prepare("SELECT count(*) FROM accounts WHERE lower(account_id) = ?")
          .pluck()
          .get("0x0000000000000000000000000000000000000000"),
      ).toBe(0);
      expect(
        db.prepare("SELECT wallet FROM link_codes WHERE code = 'code-zero'").pluck().get(),
      ).toBeNull();
      expect(
        db.prepare("SELECT wallet FROM api_keys WHERE id = 'key-bad'").pluck().get(),
      ).toBeNull();
      expect(
        db.prepare("SELECT wallet FROM passkeys WHERE id = 'pk-blob'").pluck().get(),
      ).toBeNull();
      expect(
        db
          .prepare("SELECT quote_payer FROM formation_payments WHERE payment_id = 'pay-bad'")
          .pluck()
          .get(),
      ).toBeNull();
      expect(backfillLines(lines)).toEqual([
        expect.objectContaining({
          accounts: 4,
          credentialsWithoutWallet: 3,
          quotesWithoutPayer: 1,
        }),
      ]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("an email's subject is an account's only on an identity link", () => {
  test("a tenant only an identity link names is an account; the subject of an email of another kind is not", () => {
    const db = earlierShapeDb("fd12acea");
    try {
      seedEarlierShape(db);
      const linked = getAddress(`0x${"1d".repeat(19)}a1`);
      const invited = getAddress(`0x${"1d".repeat(19)}b2`);
      const email = db.prepare(
        `INSERT INTO email_outbox (email_id, kind, subject_ref, idempotency_key, to_address, subject,
           text, html, status, attempts, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, 'x@example.com', 's', 't', 'h', 'pending', 0, ?, ?)`,
      );
      email.run("em-link", "identity_link", linked, "identity_link:one", SEED_MS, SEED_MS);
      email.run("em-invite", "invite_code", invited, "invite_code:one", SEED_MS, SEED_MS);

      migrate(db);

      expect(accountsOf(db, linked.toLowerCase())).toEqual([
        { account_id: linked, origin: "backfill", created_at: expect.any(Number) },
      ]);
      expect(walletRowsOf(db, linked.toLowerCase())).toEqual([
        expect.objectContaining({ account_id: linked, wallet: linked, ended_at: null }),
      ]);
      expect(accountsOf(db, invited.toLowerCase())).toEqual([]);
      expect(walletRowsOf(db, invited.toLowerCase())).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("on a database of this build", () => {
  test("the line is written only when there is something to report: a seeded shape once, a fresh database never", () => {
    // A database that knows accounts: one line, with its three counts.
    const seededDb = earlierShapeDb("6470356c");
    try {
      seedEarlierShape(seededDb);
      const lines = opsLinesOf(() => migrate(seededDb));
      expect(backfillLines(lines)).toEqual([
        expect.objectContaining({
          accounts: 4,
          credentialsWithoutWallet: 0,
          quotesWithoutPayer: 0,
        }),
      ]);
      expect(
        seededDb.prepare("SELECT count(*) FROM meta WHERE key = ?").pluck().get(BACKFILL_KEY),
      ).toBe(1);
    } finally {
      seededDb.close();
    }

    // A new database: no account, no credential and no quote, so no line; but it is marked done.
    const db = openDatabase(":memory:");
    try {
      expect(opsLinesOf(() => migrate(db))).toEqual([]);
      expect(db.prepare("SELECT count(*) FROM meta WHERE key = ?").pluck().get(BACKFILL_KEY)).toBe(
        1,
      );
      for (const [table, column] of [
        ["api_keys", "wallet"],
        ["passkeys", "wallet"],
        ["link_codes", "wallet"],
        ["formation_payments", "quote_payer"],
      ] as const)
        expect(columnsOf(db, table), table).toContain(column);
      expect(backfillAccounts(db)).toBeUndefined();
      // The backfill never runs later on it: a credential written afterwards is not filled in.
      db.prepare(
        "INSERT INTO api_keys (id, owner_tenant, hash, created_at) VALUES ('k-later', ?, 'h', ?)",
      ).run(getAddress(`0x${"cd".repeat(20)}`), SEED_MS);
      expect(opsLinesOf(() => migrate(db))).toEqual([]);
      expect(db.prepare("SELECT count(*) FROM accounts").pluck().get()).toBe(0);
      expect(
        db.prepare("SELECT wallet FROM api_keys WHERE id = 'k-later'").pluck().get(),
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  /** A file database migrated, then given back a credential to fill and its marker removed. */
  function withPendingBackfill(
    fn: (first: Database.Database, second: Database.Database, owner: Address) => void,
  ): void {
    const dir = mkdtempSync(join(tmpdir(), "accounts-backfill-"));
    const path = join(dir, "backfill.db");
    const first = openDatabase(path);
    const owner = getAddress(`0x${"cd".repeat(20)}`);
    try {
      opsLinesOf(() => migrate(first));
      first.prepare("DELETE FROM meta WHERE key = ?").run(BACKFILL_KEY);
      first
        .prepare(
          "INSERT INTO api_keys (id, owner_tenant, hash, created_at) VALUES ('k1', ?, 'h', ?)",
        )
        .run(owner, SEED_MS);
      const second = openDatabase(path);
      try {
        fn(first, second, owner);
      } finally {
        second.close();
      }
    } finally {
      first.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("a start that finds it done takes no write lock: it does not wait for a writer", () => {
    withPendingBackfill((first, second) => {
      opsLinesOf(() => backfillAccounts(first));
      second.pragma("busy_timeout = 0");
      first.exec("BEGIN IMMEDIATE");
      try {
        expect(() => second.exec("BEGIN IMMEDIATE")).toThrow(/database is locked/);
        expect(backfillAccounts(second)).toBeUndefined();
        expect(second.inTransaction).toBe(false);
      } finally {
        first.exec("COMMIT");
      }
    });
  });

  test("once it holds the write lock it looks again: a backfill another process made is not redone", () => {
    withPendingBackfill((first, second, owner) => {
      let asked = 0;
      let other: unknown;
      const transaction = second.transaction.bind(second);
      vi.spyOn(second, "transaction").mockImplementation(((fn: () => unknown) => {
        asked += 1;
        // Between this process's look and its turn at the lock, the other one fills it in.
        if (asked === 1) other = opsLinesOf(() => backfillAccounts(first));
        return transaction(fn);
      }) as typeof second.transaction);
      let result: unknown = "not run";
      const lines = opsLinesOf(() => {
        result = backfillAccounts(second);
      });
      expect(asked).toBe(1);
      expect(result).toBeUndefined();
      expect(lines).toEqual([]);
      expect(backfillLines(other as Record<string, unknown>[])).toHaveLength(1);
      expect(second.prepare("SELECT account_id FROM accounts").pluck().all()).toEqual([owner]);
    });
  });
});
