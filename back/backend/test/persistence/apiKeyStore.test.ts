import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { acct, legacyCaller, seedLegacyAccount } from "../helpers/accounts";

const TENANT = "0x000000000000000000000000000000000000000A";
const OTHER = "0x000000000000000000000000000000000000000B";
let db: Database.Database;
let store: SqliteApiKeyStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  // A key counts only while its wallet is current in its account: TENANT's account of before, as
  // the backfill writes it.
  seedLegacyAccount(db, TENANT);
  store = new SqliteApiKeyStore(db);
});
afterEach(() => db.close());

test("mint returns a prefixed plaintext key that verify maps back to the tenant", () => {
  const { id, key } = store.mint(legacyCaller(TENANT), { label: "laptop" });
  expect(key.startsWith("mcp_")).toBe(true);
  const got = store.verify(key);
  expect(got).toEqual({
    tenantId: TENANT,
    wallet: TENANT,
    id,
    entityId: null,
    capability: "spend",
  });
});

test("verify returns null for an unknown key", () => {
  store.mint(legacyCaller(TENANT));
  expect(store.verify("mcp_nope")).toBeNull();
});

test("revoke makes the key unverifiable; list reflects revocation, never leaks secrets", () => {
  const { id, key } = store.mint(legacyCaller(TENANT), { label: "ci" });
  expect(store.revoke(TENANT, id)).toBe(true);
  expect(store.verify(key)).toBeNull();
  const views = store.list(TENANT);
  expect(views).toHaveLength(1);
  expect(views[0]!).toMatchObject({ id, label: "ci" });
  expect(views[0]!.revokedAt).toBeTypeOf("number");
  expect(JSON.stringify(views)).not.toContain("hash");
  expect(JSON.stringify(views)).not.toContain(key);
});

test("revoke is tenant-scoped: another tenant cannot revoke and list is isolated", () => {
  const { id } = store.mint(legacyCaller(TENANT));
  expect(store.revoke(OTHER, id)).toBe(false);
  expect(store.list(OTHER)).toHaveLength(0);
});

test("mint scoped to an entity + capability round-trips via verify", () => {
  const { key } = store.mint(legacyCaller(TENANT), { entityId: "ent-1", capability: "spend" });
  const v = store.verify(key);
  expect(v).toEqual({
    tenantId: TENANT,
    wallet: TENANT,
    id: expect.any(String),
    entityId: "ent-1",
    capability: "spend",
  });
});

test("verify rejects an expired key", () => {
  const { key } = store.mint(legacyCaller(TENANT), { ttlMs: -1 }); // already expired
  expect(store.verify(key)).toBeNull();
});

test("mint with no opts stays tenant-wide with default capability (back-compat)", () => {
  const { key } = store.mint(legacyCaller(TENANT));
  expect(store.verify(key)).toEqual({
    tenantId: TENANT,
    wallet: TENANT,
    id: expect.any(String),
    entityId: null,
    capability: "spend",
  });
});

test("list() surfaces entityId + capability (per-agent and tenant-wide)", () => {
  const tenant = TENANT;
  store.mint(legacyCaller(tenant), {
    entityId: `${tenant}:agent-1`,
    capability: "read",
    label: `connect:${tenant}:agent-1`,
  });
  store.mint(legacyCaller(tenant), { capability: "spend", label: "bootstrap:pk-1" }); // tenant-wide: no entityId
  const rows = store.list(tenant);

  const connect = rows.find((r) => r.label === `connect:${tenant}:agent-1`);
  expect(connect?.entityId).toBe(`${tenant}:agent-1`);
  expect(connect?.capability).toBe("read");

  const boot = rows.find((r) => r.label === "bootstrap:pk-1");
  expect(boot?.entityId).toBeNull();
  expect(boot?.capability).toBe("spend");
});

test("list() defaults a legacy NULL capability row to 'spend'", () => {
  // A row of before for TENANT's account of before, naming its wallet as the backfill fills it in.
  const tenant = TENANT;
  db.prepare(
    "INSERT INTO api_keys (id, owner_tenant, hash, label, created_at, entity_id, capability, expires_at, wallet) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run("legacy-1", tenant, "deadbeef", "legacy-key", Date.now(), null, null, null, TENANT);

  const rows = store.list(tenant);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.capability).toBe("spend");
});

test("a key minted for a caller verifies with that caller's account and wallet", () => {
  const wallet = getAddress("0x000000000000000000000000000000000000c0de");
  // A new-style account holding the wallet, opened as a first sign-in opens one.
  const opened = new SqliteAccountRepository(db).openForSignIn(wallet, Date.now());
  if ("refused" in opened) throw new Error("the wallet was refused");
  const { accountId } = opened.account;
  const { id, key } = store.mint({ accountId, wallet }, { label: "laptop" });
  expect(store.verify(key)).toEqual({
    tenantId: accountId,
    wallet,
    id,
    entityId: null,
    capability: "spend",
  });
  expect(db.prepare("SELECT owner_tenant, wallet FROM api_keys WHERE id = ?").get(id)).toEqual({
    owner_tenant: accountId,
    wallet,
  });
});

test("a key whose row names no wallet does not verify", () => {
  const key = "mcp_a-key-made-before-keys-named-their-wallet";
  db.prepare(
    "INSERT INTO api_keys (id, owner_tenant, hash, label, created_at, entity_id, capability, expires_at, wallet) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    "no-wallet-1",
    acct(TENANT),
    createHash("sha256").update(key).digest("hex"),
    null,
    Date.now(),
    null,
    "spend",
    null,
    null,
  );
  expect(store.verify(key)).toBeNull();
  // The same row with its wallet verifies: the wallet is what was missing.
  db.prepare("UPDATE api_keys SET wallet = ? WHERE id = 'no-wallet-1'").run(TENANT);
  expect(store.verify(key)).toMatchObject({ tenantId: TENANT, wallet: TENANT, id: "no-wallet-1" });
});
