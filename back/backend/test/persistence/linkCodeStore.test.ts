import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { migrate } from "../../src/persistence/db";
import { SqliteLinkCodeStore } from "../../src/persistence/linkCodeStore";
import { legacyCaller, seedLegacyAccount } from "../helpers/accounts";

/** Invented addresses: a code names a wallet, and counts only while it is current in its account. */
const TENANT = "0x00000000000000000000000000000000000000AA";
const OTHER = "0x00000000000000000000000000000000000000bb";

function store() {
  const db = new Database(":memory:");
  migrate(db);
  // TENANT's and OTHER's accounts of before, as the backfill writes them: a code another account
  // cannot consume is refused for its account, never for a wallet the table lacks.
  seedLegacyAccount(db, TENANT);
  seedLegacyAccount(db, OTHER);
  return new SqliteLinkCodeStore(db);
}

test("issue then consume once (single-use, tenant-scoped)", () => {
  const s = store();
  const code = s.issue(legacyCaller(TENANT), 1000, 60_000);
  expect(s.consume(TENANT, code, 2000)).toBe(true); // first consume ok
  expect(s.consume(TENANT, code, 2000)).toBe(false); // single-use: gone
});

test("wrong tenant cannot consume, and does not burn the code", () => {
  const s = store();
  const code = s.issue(legacyCaller(TENANT), 1000, 60_000);
  expect(s.consume(OTHER, code, 2000)).toBe(false); // not your tenant
  expect(s.consume(TENANT, code, 2000)).toBe(true); // still valid for the owner
});

test("expired code does not consume", () => {
  const s = store();
  const code = s.issue(legacyCaller(TENANT), 1000, 60_000);
  expect(s.consume(TENANT, code, 1000 + 60_001)).toBe(false); // past expiry
});
