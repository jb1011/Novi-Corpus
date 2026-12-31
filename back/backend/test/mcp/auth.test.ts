import Database from "better-sqlite3";
import type { Address } from "viem";
import { expect, test } from "vitest";
import { resolveKey } from "../../src/mcp/auth";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate } from "../../src/persistence/db";
import { legacyCaller, seedLegacyAccount } from "../helpers/accounts";

/** The key store over a fresh database; when `legacy` is given, its account of before is seeded
 *  first, as the backfill writes it: a key counts only while its wallet is current in its account. */
function store(legacy?: Address) {
  const db = new Database(":memory:");
  migrate(db);
  if (legacy !== undefined) seedLegacyAccount(db, legacy);
  return new SqliteApiKeyStore(db);
}

test("resolveKey returns the full scope for a valid Bearer key", () => {
  const tenant = "0x000000000000000000000000000000000000000A";
  const s = store(tenant);
  const { key } = s.mint(legacyCaller(tenant), { entityId: "ent-1", capability: "spend" });
  expect(resolveKey(`Bearer ${key}`, s)).toEqual({
    tenantId: tenant,
    wallet: tenant,
    id: expect.any(String),
    entityId: "ent-1",
    capability: "spend",
  });
});

test("resolveKey returns null for missing/malformed/invalid auth", () => {
  const s = store();
  expect(resolveKey(undefined, s)).toBeNull();
  expect(resolveKey("Basic xyz", s)).toBeNull();
  expect(resolveKey("Bearer not-a-key", s)).toBeNull();
});
