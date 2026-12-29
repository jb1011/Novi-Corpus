/**
 * THE SIX REBUILDS: six tables that held a rule this build changes take their lasting definition,
 * on a fresh database and on a database of each earlier shape, every row kept.
 *
 *  - `legal_bodies`, schema version 3: the account id of either form, and a guardian, an address,
 *    apart from it. A database at version 2 with rows takes the written migration from version 2.
 *  - `agreement_adoptions` and `charter_grant_changes`: a signature of 65 to 65,536 bytes, with the
 *    kind of signer beside it (`key` or `contract`), the single key that signed and, for a
 *    contract, the block it was checked at. Every row written before is a key's, signed by its
 *    guardian.
 *  - `pot_declarations`: the Guardian Wallet a declared note was made for, filled in for an old
 *    note from its order.
 *  - `grant_presence_checks`: the account id of either form.
 *  - `tenant_first_seen`: the account id of either form, in `account_id`, where `address` was.
 *
 * Test 3.3, the rule of `legal_bodies` on its own rows, is in `legalBodySchema.test.ts`, where it
 * replaces the rule it changes. The shapes are the earlier shapes, frozen schemas
 * (`earlierShapeDb`), seeded with rows of every kind (`seedEarlierShape`). Every address is a
 * placeholder.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, describe, expect, test, vi } from "vitest";
import { newAccountId } from "../../src/accounts/accountId";
import { migrate, normalizeSchemaSql, openDatabase } from "../../src/persistence/db";
import { ZERO_ADDRESS } from "../../src/persistence/legalBodyInput";
import {
  BOX_SHAPE,
  EARLIER_SHAPES,
  SEED_CHAIN_ID,
  SEED_FACTORY,
  earlierShapeDb,
  seedEarlierShape,
} from "../helpers/earlierShapeDb";

/** The six tables, in the order `migrate` rebuilds them. */
const SIX = [
  "legal_bodies",
  "agreement_adoptions",
  "charter_grant_changes",
  "tenant_first_seen",
  "pot_declarations",
  "grant_presence_checks",
] as const;

/** The eleven tables whose rows point at a legal body. */
const CHILDREN = [
  "statement_log",
  "legal_body_events",
  "agreement_adoptions",
  "charter_grants",
  "charter_publications",
  "charter_grant_changes",
  "statement_reads",
  "treasury_declarations",
  "pot_declarations",
  "grant_notice_links",
  "grant_presence_checks",
] as const;

const VERSION_KEY = "legal_bodies_schema_version";

afterEach(() => {
  vi.restoreAllMocks();
});

/** `fn` with the operations log silenced: a migrate of a seeded shape writes its lines. */
function quiet<T>(fn: () => T): T {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    return fn();
  } finally {
    log.mockRestore();
  }
}

interface SchemaRow {
  type: string;
  name: string;
  table: string;
  sql: string | null;
}

/** Every row of `sqlite_master`: type, name, table, and the text normalised (a trigger's exact). */
function schemaOf(db: Database.Database): SchemaRow[] {
  return (
    db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all() as {
      type: string;
      name: string;
      tbl_name: string;
      sql: string | null;
    }[]
  ).map((o) => ({
    type: o.type,
    name: o.name,
    table: o.tbl_name,
    sql: o.sql === null || o.type === "trigger" ? o.sql : normalizeSchemaSql(o.sql),
  }));
}

function freshDatabase(): Database.Database {
  const db = openDatabase(":memory:");
  quiet(() => migrate(db));
  return db;
}

/** What a fresh database of this build holds in `sqlite_master`. */
function freshSchema(): SchemaRow[] {
  const db = freshDatabase();
  try {
    return schemaOf(db);
  } finally {
    db.close();
  }
}

const tablesOf = (db: Database.Database): string[] =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
    .pluck()
    .all() as string[];

const countOf = (db: Database.Database, table: string): number =>
  db.prepare(`SELECT count(*) FROM "${table}"`).pluck().get() as number;

const hasRowid = (db: Database.Database, table: string): boolean =>
  (
    db
      .prepare("SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?")
      .get(table) as {
      wr: number;
    }
  ).wr === 0;

/**
 * Every row of `table`, each column as SQLite's own literal (so a value that changed its storage
 * class reads differently), the rowid first where the table has one, in rowid or primary-key order.
 */
function rowsOf(db: Database.Database, table: string): Record<string, string>[] {
  const withRowid = hasRowid(db, table);
  const columns = (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map(
    (c) => c.name,
  );
  const list = [...(withRowid ? ["rowid"] : []), ...columns]
    .map((c) => `quote(${c === "rowid" ? "rowid" : `"${c}"`}) AS "${c}"`)
    .join(", ");
  return db
    .prepare(`SELECT ${list} FROM "${table}"${withRowid ? " ORDER BY rowid" : ""}`)
    .all() as Record<string, string>[];
}

/** The whole database: its schema as stored, in rowid order, and every row of every table. */
function everything(db: Database.Database): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schema: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid").all(),
    temp: db.prepare("SELECT name FROM temp.sqlite_master").all(),
  };
  for (const table of tablesOf(db)) out[table] = rowsOf(db, table);
  return out;
}

const versionOf = (db: Database.Database) =>
  db.prepare("SELECT value FROM meta WHERE key = ?").pluck().get(VERSION_KEY) as string | undefined;

// ── 3.1 ──────────────────────────────────────────────────────────────────────────────────────

describe.each(EARLIER_SHAPES)("3.1 the shape at %s, seeded, after migrate", (shape) => {
  test("holds the schema of a fresh database, every row kept and the new columns filled in, at legal-body version 3; a second migrate writes nothing", () => {
    const fresh = freshSchema();
    const db = earlierShapeDb(shape);
    try {
      seedEarlierShape(db);
      const had = new Set(tablesOf(db));
      const counts = new Map([...had].map((t) => [t, countOf(db, t)]));
      const before = Object.fromEntries(
        SIX.filter((t) => had.has(t)).map((t) => [t, rowsOf(db, t)]),
      );
      const guardianOf = new Map(
        db
          .prepare("SELECT quote(legal_body_id), quote(guardian) FROM legal_bodies")
          .raw()
          .all() as [string, string][],
      );
      for (const table of SIX.slice(0, 5)) expect(before[table]?.length, table).toBeGreaterThan(0);

      quiet(() => migrate(db));

      // Litestream's two tables, which only the database with history holds, are the backup
      // service's own: every other object is a fresh database's.
      const litestream = (o: SchemaRow) => o.type === "table" && o.name.startsWith("_litestream_");
      expect(schemaOf(db).filter((o) => !litestream(o))).toEqual(fresh);
      expect(
        schemaOf(db)
          .filter(litestream)
          .map((o) => o.name),
      ).toEqual(shape === BOX_SHAPE ? ["_litestream_lock", "_litestream_seq"] : []);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      // `meta` gains a key at each one-shot step a healthy run takes (the accounts' backfill):
      // its rows are not compared, as `db:rehearse` does not compare them.
      for (const [table, n] of counts)
        if (table !== "meta") expect(countOf(db, table), table).toBe(n);

      // The six: every row as it was, over the columns the shape had (a shape made before the
      // factory's five columns of an adoption gains those too), and the new columns filled in.
      const over = (table: string, rows: Record<string, string>[]) => {
        const kept = Object.keys(before[table]?.[0] ?? {});
        return rows.map((r) => Object.fromEntries(kept.map((c) => [c, r[c]])));
      };
      expect(rowsOf(db, "legal_bodies")).toEqual(before.legal_bodies);
      for (const table of ["agreement_adoptions", "charter_grant_changes"] as const) {
        const after = rowsOf(db, table);
        expect(over(table, after), table).toEqual(before[table]);
        expect(
          after.map((r) => [r.signer_kind, r.signature_checked_block, r.signer_key]),
          table,
        ).toEqual(after.map((r) => ["'key'", "NULL", (r.guardian as string).toLowerCase()]));
      }
      expect(rowsOf(db, "tenant_first_seen")).toEqual(
        (before.tenant_first_seen ?? []).map(({ address, ...rest }) => ({
          ...rest,
          account_id: address,
        })),
      );
      const pots = rowsOf(db, "pot_declarations");
      expect(over("pot_declarations", pots)).toEqual(before.pot_declarations);
      expect(pots.map((r) => r.guardian)).toEqual(
        pots.map((r) =>
          r.act === "'declared'" ? guardianOf.get(r.legal_body_id as string) : "NULL",
        ),
      );
      expect(pots.filter((r) => r.guardian !== "NULL")).toHaveLength(2);
      expect(rowsOf(db, "grant_presence_checks")).toEqual(before.grant_presence_checks ?? []);

      expect(versionOf(db)).toBe("3");

      const bytes = db.serialize();
      quiet(() => migrate(db));
      expect(db.serialize().equals(bytes)).toBe(true);
    } finally {
      db.close();
    }
  });
});

// ── 3.2 ──────────────────────────────────────────────────────────────────────────────────────

describe("3.2 a database at legal-body version 2 with rows", () => {
  test("goes to version 3: its linked body still linked, its rowids kept, and the eleven kinds of rows that point at a body in place", () => {
    const db = earlierShapeDb("6470356c");
    try {
      const seeded = seedEarlierShape(db);
      expect(versionOf(db)).toBe("2");
      const bodies = () =>
        db
          .prepare("SELECT rowid, legal_body_id, binding_state FROM legal_bodies ORDER BY rowid")
          .all();
      const pointing = (table: string) =>
        db.prepare(`SELECT legal_body_id FROM "${table}"`).pluck().all() as string[];
      const rowids = bodies();
      const children = Object.fromEntries(CHILDREN.map((t) => [t, pointing(t)]));
      for (const t of CHILDREN) expect(children[t]?.length, t).toBeGreaterThan(0);

      quiet(() => migrate(db));

      expect(versionOf(db)).toBe("3");
      expect(bodies()).toEqual(rowids);
      expect(
        db
          .prepare("SELECT binding_state FROM legal_bodies WHERE legal_body_id = ?")
          .pluck()
          .get(seeded.legalBodies.linked),
      ).toBe("linked");
      for (const t of CHILDREN) expect(pointing(t), t).toEqual(children[t]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("a migration made to fail throws, and the database is exactly as it was, version 2 included", () => {
    const db = earlierShapeDb("6470356c");
    try {
      const seeded = seedEarlierShape(db);
      // A row put in by hand that the version-3 definition refuses: its guardian is no address.
      db.pragma("ignore_check_constraints = ON");
      db.prepare(
        `INSERT INTO legal_bodies (legal_body_id, public_id, tenant_id, company_id, chain_id, factory,
           guardian, amendment_delay)
         VALUES (?, ?, ?, ?, ?, ?, 'not-an-address', 172800)`,
      ).run(
        `lb_${"bad".padStart(36, "0")}`,
        "bad".padStart(36, "0"),
        seeded.accounts.A.session,
        seeded.company,
        SEED_CHAIN_ID,
        SEED_FACTORY,
      );
      db.pragma("ignore_check_constraints = OFF");
      const before = everything(db);
      expect(versionOf(db)).toBe("2");

      expect(() => quiet(() => migrate(db))).toThrow(/CHECK constraint failed/);

      expect(db.inTransaction).toBe(false);
      expect(everything(db)).toEqual(before);
      expect(versionOf(db)).toBe("2");
    } finally {
      db.close();
    }
  });

  test("a column added to legal_bodies by hand stops the migration, and the database is exactly as it was, version 2 included", () => {
    const db = earlierShapeDb("6470356c");
    try {
      const seeded = seedEarlierShape(db);
      db.exec("ALTER TABLE legal_bodies ADD COLUMN note TEXT");
      db.prepare("UPDATE legal_bodies SET note = 'kept by hand' WHERE legal_body_id = ?").run(
        seeded.legalBodies.draft,
      );
      const before = everything(db);
      expect(versionOf(db)).toBe("2");

      expect(() => quiet(() => migrate(db))).toThrow(
        "rebuildTable: the column note of legal_bodies has no place in the new definition and is not listed as dropped",
      );

      expect(db.inTransaction).toBe(false);
      expect(everything(db)).toEqual(before);
      expect(versionOf(db)).toBe("2");
    } finally {
      db.close();
    }
  });
});

// ── 3.4, 3.5, 3.6: the new rules, on a fresh database ──────────────────────────────────────────

const TENANT = getAddress("0x00000000000000000000000000000000000000a1");
const OTHER_WALLET = getAddress("0x00000000000000000000000000000000000000a2");
const POT = getAddress("0x00000000000000000000000000000000000000b1");
const AGENT = getAddress("0x00000000000000000000000000000000000000c1");
const H = (c: string) => `0x${c.repeat(64)}`;
/** Unix seconds of every write (20 December 2026). */
const S = 1_797_000_000;
/** `0x` and `bytes` bytes of lower-case hex. */
const hexBytes = (bytes: number) => `0x${"5a".repeat(bytes)}`;

describe("on a fresh database", () => {
  let db: Database.Database;
  let bodies = 0;

  const company = (tenant: string): string => {
    const id = `co_${tenant}`;
    db.prepare(
      `INSERT OR IGNORE INTO companies (company_id, tenant_id, status, provider, environment,
         name_options, business_purpose, industry_label, purpose_kind)
       VALUES (?, ?, 'ready', 'customer', 'sandbox', '["Example LLC"]', 'x', 'x', 'legal_body')`,
    ).run(id, tenant);
    return id;
  };
  /** A draft legal body of `tenant`, by plain SQL. */
  const body = (tenant: string = TENANT, guardian: string = TENANT): string => {
    bodies += 1;
    const id = `lb_${String(bodies).padStart(36, "0")}`;
    db.prepare(
      `INSERT INTO legal_bodies (legal_body_id, public_id, tenant_id, company_id, chain_id, factory,
         guardian, amendment_delay)
       VALUES (?, ?, ?, ?, ?, ?, ?, 172800)`,
    ).run(
      id,
      String(bodies).padStart(36, "0"),
      tenant,
      company(tenant),
      SEED_CHAIN_ID,
      SEED_FACTORY,
      guardian,
    );
    return id;
  };

  const start = () => {
    db = freshDatabase();
    bodies = 0;
    return () => db.close();
  };

  describe("3.4 the signature tables", () => {
    interface Signed {
      signature: string;
      kind?: string;
      block?: unknown;
      signer?: string;
    }
    /** The guardian of every row here, and the single owner of a contract account, as a signer is
     *  stored: in lower case. */
    const GUARDIAN = TENANT.toLowerCase();
    const OWNER = OTHER_WALLET.toLowerCase();
    /** An adoption of a new legal body, by plain SQL: nothing in `src` writes a contract's. */
    const adopt = (s: Signed) => {
      const extra = {
        ...(s.kind === undefined ? {} : { signer_kind: s.kind }),
        ...(s.block === undefined ? {} : { signature_checked_block: s.block }),
        ...(s.signer === undefined ? {} : { signer_key: s.signer }),
      };
      const columns = ["signature", ...Object.keys(extra)];
      db.prepare(
        `INSERT INTO agreement_adoptions (legal_body_id, manifest_hash, text_id, text_version,
           guardian, issued_at, digest, adopted_at, ${columns.join(", ")})
         VALUES (@id, @hash, 't', 'v', @guardian, @at, @digest, @at, ${columns.map((c) => `@${c}`).join(", ")})`,
      ).run({
        id: body(),
        hash: H("a"),
        guardian: TENANT,
        at: S,
        digest: H("d"),
        signature: s.signature,
        ...extra,
      });
    };
    let grants = 0;
    let grantBody = "";
    /** A revocation of a new grant of one legal body, by plain SQL. */
    const revoke = (s: Signed) => {
      if (grantBody === "") grantBody = body();
      grants += 1;
      db.prepare(
        `INSERT INTO charter_grants (legal_body_id, grant_number, grant_version, canonical, digest, wording)
         VALUES (?, ?, 1, '{}', ?, 'grant-v1')`,
      ).run(grantBody, grants, H("1"));
      const extra = {
        ...(s.kind === undefined ? {} : { signer_kind: s.kind }),
        ...(s.block === undefined ? {} : { signature_checked_block: s.block }),
        ...(s.signer === undefined ? {} : { signer_key: s.signer }),
      };
      const columns = ["signature", ...Object.keys(extra)];
      db.prepare(
        `INSERT INTO charter_grant_changes (legal_body_id, grant_number, from_version, kind,
           from_digest, to_digest, guardian, issued_at, signed_digest, statement, changed_at,
           ${columns.join(", ")})
         VALUES (@id, @grant, 1, 'revoked', @digest, NULL, @guardian, @at, @signed, 'I revoke.', @at,
           ${columns.map((c) => `@${c}`).join(", ")})`,
      ).run({
        id: grantBody,
        grant: grants,
        digest: H("1"),
        guardian: TENANT.toLowerCase(),
        at: S,
        signed: H("2"),
        signature: s.signature,
        ...extra,
      });
    };

    const REFUSED = /CHECK constraint failed/;
    /** Each row, and the error it must raise, or null for a row the table takes. */
    const CASES: [label: string, row: Signed, refusal: RegExp | null][] = [
      [
        "no kind",
        { signature: hexBytes(65), signer: GUARDIAN },
        /NOT NULL constraint failed: \w+\.signer_kind/,
      ],
      [
        "no signer",
        { signature: hexBytes(65), kind: "key" },
        /NOT NULL constraint failed: \w+\.signer_key/,
      ],
      [
        "a key's 65 bytes, its block left out",
        { signature: hexBytes(65), kind: "key", signer: GUARDIAN },
        null,
      ],
      [
        "a key's 65 bytes, its block null",
        { signature: hexBytes(65), kind: "key", block: null, signer: GUARDIAN },
        null,
      ],
      [
        "a key's signed by another address",
        { signature: hexBytes(65), kind: "key", signer: OWNER },
        REFUSED,
      ],
      [
        "a contract's signed by the guardian itself",
        { signature: hexBytes(65), kind: "contract", block: 7, signer: GUARDIAN },
        REFUSED,
      ],
      [
        "a signer in upper case",
        { signature: hexBytes(65), kind: "contract", block: 7, signer: `0x${"AB".repeat(20)}` },
        REFUSED,
      ],
      [
        "the zero address as signer",
        { signature: hexBytes(65), kind: "contract", block: 7, signer: ZERO_ADDRESS },
        REFUSED,
      ],
      [
        "a signer that is no address",
        { signature: hexBytes(65), kind: "contract", block: 7, signer: "0x01" },
        REFUSED,
      ],
      ["a key's 66 bytes", { signature: hexBytes(66), kind: "key", signer: GUARDIAN }, REFUSED],
      [
        "a contract's with no block",
        { signature: hexBytes(65), kind: "contract", signer: OWNER },
        REFUSED,
      ],
      [
        "a key's with a block",
        { signature: hexBytes(65), kind: "key", block: 1, signer: GUARDIAN },
        REFUSED,
      ],
      [
        "65,537 bytes",
        { signature: hexBytes(65_537), kind: "contract", block: 7, signer: OWNER },
        REFUSED,
      ],
      [
        "an odd number of hex digits",
        { signature: `${hexBytes(65)}a`, kind: "contract", block: 7, signer: OWNER },
        REFUSED,
      ],
      [
        "upper-case hex, a contract's",
        { signature: `0x${"5A".repeat(65)}`, kind: "contract", block: 7, signer: OWNER },
        REFUSED,
      ],
      [
        "upper-case hex, a key's",
        { signature: `0x${"5A".repeat(65)}`, kind: "key", signer: GUARDIAN },
        REFUSED,
      ],
      ["64 bytes", { signature: hexBytes(64), kind: "contract", block: 7, signer: OWNER }, REFUSED],
      [
        "a block of 0",
        { signature: hexBytes(65), kind: "contract", block: 0, signer: OWNER },
        REFUSED,
      ],
      // The column's INTEGER affinity stores the text "7" as the integer 7: only a value no
      // integer can be made of reaches the CHECK as something else.
      [
        "a block as text",
        { signature: hexBytes(65), kind: "contract", block: "seven", signer: OWNER },
        REFUSED,
      ],
      [
        "a block that is not whole",
        { signature: hexBytes(65), kind: "contract", block: 7.5, signer: OWNER },
        REFUSED,
      ],
      [
        "a block below 0",
        { signature: hexBytes(65), kind: "contract", block: -1, signer: OWNER },
        REFUSED,
      ],
      [
        "another kind of signer",
        { signature: hexBytes(65), kind: "passkey", block: 7, signer: OWNER },
        REFUSED,
      ],
      [
        "a contract's 65 bytes with its block",
        { signature: hexBytes(65), kind: "contract", block: 7, signer: OWNER },
        null,
      ],
      [
        "a contract's 65,536 bytes with its block",
        { signature: hexBytes(65_536), kind: "contract", block: 7, signer: OWNER },
        null,
      ],
    ];

    for (const [table, write] of [
      ["agreement_adoptions", adopt],
      ["charter_grant_changes", revoke],
    ] as const)
      test(`${table}: a key signs 65 bytes; a contract 65 to 65,536, with the block it was checked at`, () => {
        const stop = start();
        grants = 0;
        grantBody = "";
        try {
          for (const [label, row, refusal] of CASES) {
            const n = countOf(db, table);
            if (refusal === null) {
              expect(() => write(row), label).not.toThrow();
              expect(countOf(db, table), label).toBe(n + 1);
            } else {
              expect(() => write(row), label).toThrow(refusal);
              expect(countOf(db, table), label).toBe(n);
            }
          }
          expect(
            db
              .prepare(
                `SELECT signer_kind, signature_checked_block, signer_key, length(signature) AS n FROM ${table}`,
              )
              .all(),
          ).toEqual([
            { signer_kind: "key", signature_checked_block: null, signer_key: GUARDIAN, n: 132 },
            { signer_kind: "key", signature_checked_block: null, signer_key: GUARDIAN, n: 132 },
            { signer_kind: "contract", signature_checked_block: 7, signer_key: OWNER, n: 132 },
            { signer_kind: "contract", signature_checked_block: 7, signer_key: OWNER, n: 131_074 },
          ]);
        } finally {
          stop();
        }
      });
  });

  test("3.5 the pot note: a declared note names its guardian, a removed one names none", () => {
    const stop = start();
    try {
      const id = body();
      let at = S;
      const note = (act: "declared" | "removed", guardian: unknown) => {
        at += 1;
        const declared = act === "declared";
        db.prepare(
          `INSERT INTO pot_declarations (legal_body_id, act, address, salt_nonce, birth_agent_wallet,
             birth_ceiling_units, declaration_version, declared_at, guardian)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          act,
          POT,
          declared ? "1" : null,
          declared ? AGENT : null,
          declared ? "50000000" : null,
          declared ? "pot-declaration-1" : null,
          at,
          guardian,
        );
      };
      expect(() => note("declared", null), "a declared note with no guardian").toThrow(
        /CHECK constraint failed/,
      );
      expect(() => note("declared", "0x1234"), "a guardian that is not an address").toThrow(
        /CHECK constraint failed/,
      );
      expect(
        () => note("declared", "0x0000000000000000000000000000000000000000"),
        "the zero address",
      ).toThrow(/CHECK constraint failed/);
      expect(() => note("declared", TENANT)).not.toThrow();
      expect(() => note("removed", TENANT), "a removed note with a guardian").toThrow(
        /CHECK constraint failed/,
      );
      expect(() => note("removed", null)).not.toThrow();
      expect(
        db.prepare("SELECT act, guardian FROM pot_declarations ORDER BY declared_at").all(),
      ).toEqual([
        { act: "declared", guardian: TENANT },
        { act: "removed", guardian: null },
      ]);
    } finally {
      stop();
    }
  });

  test("3.6 the presence checks and the first sign-ins take an account id of either form, and nothing else", () => {
    const stop = start();
    try {
      const id = body();
      let n = 0;
      const check = (tenant: string) => {
        n += 1;
        db.prepare(
          `INSERT INTO grant_presence_checks (check_id, legal_body_id, tenant_id, manifest_hash,
             grant_number, grant_version, grant_digest, nonce, signal, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?, 'pending', ?, ?)`,
        ).run(
          `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
          id,
          tenant,
          H("a"),
          H("b"),
          `0x${String(n).padStart(64, "0")}`,
          H("c"),
          S,
          S + 300,
        );
      };
      const firstSeen = (account: string) =>
        db
          .prepare("INSERT INTO tenant_first_seen (account_id, first_seen_at) VALUES (?, ?)")
          .run(account, S * 1000);
      const NEW = newAccountId();
      const SHORT = `acct_${"a".repeat(31)}`;
      for (const [label, write] of [
        ["grant_presence_checks", check],
        ["tenant_first_seen", firstSeen],
      ] as const) {
        expect(() => write(NEW), `${label}: a new-style id`).not.toThrow();
        expect(() => write(OTHER_WALLET), `${label}: a legacy id`).not.toThrow();
        for (const bad of [SHORT, `acct_${"A".repeat(32)}`, "not-an-id"])
          expect(() => write(bad), `${label}: ${bad}`).toThrow(/CHECK constraint failed/);
      }
      expect(db.prepare("SELECT tenant_id FROM grant_presence_checks").pluck().all()).toEqual([
        NEW,
        OTHER_WALLET,
      ]);
      expect(
        db.prepare("SELECT account_id FROM tenant_first_seen ORDER BY rowid").pluck().all(),
      ).toEqual([NEW, OTHER_WALLET]);
    } finally {
      stop();
    }
  });
});

// ── 3.7 ──────────────────────────────────────────────────────────────────────────────────────

describe("3.7 two connections start migrate together on a seeded shape", () => {
  /** A file holding the shape at 6470356c, seeded, in `dir`. */
  function seededFile(dir: string): string {
    const path = join(dir, "copy.db");
    const seed = earlierShapeDb("6470356c");
    try {
      seedEarlierShape(seed);
      writeFileSync(path, seed.serialize());
    } finally {
      seed.close();
    }
    return path;
  }

  /** The transactions one migrate of the seeded shape asks for while it holds none: the places
   *  another process's migrate can come between two of its steps. */
  function transactionsOfOneMigrate(): number {
    const dir = mkdtempSync(join(tmpdir(), "schema-rebuilds-"));
    try {
      const db = openDatabase(seededFile(dir));
      try {
        let asked = 0;
        const transaction = db.transaction.bind(db);
        vi.spyOn(db, "transaction").mockImplementation(((fn: () => unknown) => {
          if (!db.inTransaction) asked += 1;
          return transaction(fn);
        }) as typeof db.transaction);
        quiet(() => migrate(db));
        return asked;
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("whichever step the other reaches first, both finish, and the schema is a fresh database's, every row kept", () => {
    const fresh = freshSchema();
    const asks = transactionsOfOneMigrate();
    // At least its look at the one transaction, and the transaction itself.
    expect(asks).toBeGreaterThanOrEqual(2);
    vi.restoreAllMocks();
    for (let at = 1; at <= asks; at += 1) {
      const dir = mkdtempSync(join(tmpdir(), "schema-rebuilds-"));
      const path = seededFile(dir);
      const first = openDatabase(path);
      const second = openDatabase(path);
      try {
        const counts = new Map(tablesOf(first).map((t) => [t, countOf(first, t)]));
        // The second connection's migrate, and the first's, whole, between two of its
        // transactions: after its look at a step, before the transaction that looks again.
        let asked = 0;
        let ran = false;
        const transaction = second.transaction.bind(second);
        vi.spyOn(second, "transaction").mockImplementation(((fn: () => unknown) => {
          if (!second.inTransaction) asked += 1;
          if (!ran && asked >= at && !second.inTransaction) {
            ran = true;
            migrate(first);
          }
          return transaction(fn);
        }) as typeof second.transaction);

        expect(() => quiet(() => migrate(second)), `at ${at}`).not.toThrow();

        expect(ran, `at ${at}`).toBe(true);
        expect(schemaOf(second), `at ${at}`).toEqual(fresh);
        expect(versionOf(second), `at ${at}`).toBe("3");
        expect(second.pragma("foreign_key_check"), `at ${at}`).toEqual([]);
        for (const [table, n] of counts)
          if (table !== "meta") expect(countOf(second, table), `at ${at}: ${table}`).toBe(n);
        expect(countOf(second, "accounts"), `at ${at}`).toBe(4);
      } finally {
        vi.restoreAllMocks();
        first.close();
        second.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
