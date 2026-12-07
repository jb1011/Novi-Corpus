/**
 * What the database deletes is overwritten in its file.
 *
 * A row deleted, or a value set to NULL, leaves its bytes in the page it sat in unless SQLite
 * zeroes them. Every connection `openDatabase` opens has `secure_delete` on, so the bytes of a
 * sealed name the product erases are overwritten with zeros in the database file once the
 * write-ahead log is checkpointed into it.
 *
 * Over a real WAL database file in a fresh directory of the OS's temp folder. The sealed bytes
 * are made up: no key sealed them.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";

/** A time, in unix milliseconds. */
const NOW = 1_795_000_000_000;

/** Bytes no other value of the database holds. */
const marker = Buffer.alloc(64, 0xa7);

let dir: string;
let file: string;
let db: Database.Database;
let repo: SqliteScreeningRepository;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "erase-"));
  file = join(dir, "novi.db");
  db = openDatabase(file);
  migrate(db);
  repo = new SqliteScreeningRepository(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Whether the database file itself, not its write-ahead log, holds the marker's bytes. */
const inFile = () => readFileSync(file).includes(marker.subarray(16, 48));
/** Writes the write-ahead log into the database file and empties it. */
const settle = () => db.pragma("wal_checkpoint(TRUNCATE)");

test("a database opened by openDatabase overwrites what it deletes", () => {
  const memory = openDatabase(":memory:");
  expect(memory.pragma("secure_delete", { simple: true })).toBe(1);
  memory.close();
});

test("a cleared hit's sealed name is not in the file after a checkpoint", () => {
  const hit = repo.appendScreened({
    tenantId: "0xAbC0000000000000000000000000000000000001",
    kind: "company_name",
    key: "a".repeat(64),
    moment: "door",
    provider: "sandbox",
    providerScope: null,
    result: "hit",
    matches: [{ id: "e1", score: 0.9 }],
    partial: false,
    environment: "production",
    at: NOW,
    sealedName: { ciphertext: marker, iv: Buffer.alloc(12, 1), keyId: "k1" },
  });
  settle();
  expect(inFile()).toBe(true);

  repo.appendDecision({
    decides: hit.screeningId,
    result: "cleared",
    reasonCode: "not_the_listed_party",
    reason: "r",
    operator: "op",
    operatorOsUser: "u",
    at: NOW + 1,
  });
  expect(repo.sealedNameOf(hit.screeningId)).toBeUndefined();
  settle();
  expect(inFile()).toBe(false);
});

test("a value set to NULL is not in the file after a checkpoint", () => {
  db.exec("CREATE TABLE erase_probe (id INTEGER PRIMARY KEY, v BLOB)");
  db.prepare("INSERT INTO erase_probe (v) VALUES (?)").run(marker);
  settle();
  expect(inFile()).toBe(true);

  db.prepare("UPDATE erase_probe SET v = NULL").run();
  settle();
  expect(inFile()).toBe(false);
});
