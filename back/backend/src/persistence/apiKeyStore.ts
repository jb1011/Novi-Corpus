import { createHash, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { type AccountId, accountIdFromStored } from "../accounts/accountId";
import type { Caller } from "../accounts/caller";
import { checksummed } from "./legalBodyInput";
import { walletIsCurrent } from "./walletIsCurrent";

export interface ApiKeyView {
  id: string;
  label: string | null;
  createdAt: number;
  revokedAt: number | null;
  entityId: string | null;
  capability: Capability;
}

export type Capability = "read" | "earn" | "spend" | "provision";
export interface MintOpts {
  label?: string;
  entityId?: string;
  capability?: Capability;
  ttlMs?: number;
}
export interface VerifiedKey {
  /** The account the key was minted for. */
  tenantId: AccountId;
  /** The wallet of the session that minted it. */
  wallet: Address;
  id: string;
  entityId: string | null;
  capability: Capability;
}

export interface ApiKeyStore {
  /** A key for the caller's account, naming the caller's wallet. */
  mint(caller: Caller, opts?: MintOpts): { id: string; key: string };
  /** The key's account and wallet, or null: unknown, revoked, expired, naming no wallet, or
   *  naming a wallet that is no longer a current wallet of its account. */
  verify(key: string): VerifiedKey | null;
  /** The account's keys, revoked ones included, that name a wallet that is a current wallet of
   *  the account now: a key of a wallet that left is not listed, as it no longer verifies. */
  list(tenantId: string): ApiKeyView[];
  revoke(tenantId: string, id: string): boolean;
}

const hashKey = (key: string): string => createHash("sha256").update(key).digest("hex");

/** Per-account API keys for the MCP server, each naming the wallet it was minted with. Only the
 *  sha-256 hash is stored; the plaintext (`mcp_<base64url(32 bytes)>`) is returned exactly once
 *  from `mint`. */
export class SqliteApiKeyStore implements ApiKeyStore {
  constructor(private readonly db: Database.Database) {}

  mint(caller: Caller, opts: MintOpts = {}): { id: string; key: string } {
    const id = randomUUID();
    const key = `mcp_${randomBytes(32).toString("base64url")}`;
    const expiresAt = opts.ttlMs !== undefined ? Date.now() + opts.ttlMs : null;
    this.db
      .prepare(
        "INSERT INTO api_keys (id, owner_tenant, wallet, hash, label, created_at, entity_id, capability, expires_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        caller.accountId,
        getAddress(caller.wallet),
        hashKey(key),
        opts.label ?? null,
        Date.now(),
        opts.entityId ?? null,
        opts.capability ?? "spend",
        expiresAt,
      );
    return { id, key };
  }

  verify(key: string): VerifiedKey | null {
    const row = this.db
      .prepare(
        `SELECT k.id, k.owner_tenant, k.wallet, k.entity_id, k.capability, k.expires_at
           FROM api_keys k
          WHERE k.hash = ? AND k.revoked_at IS NULL AND ${walletIsCurrent("k")}`,
      )
      .get(hashKey(key)) as
      | {
          id: string;
          owner_tenant: string;
          wallet: string | null;
          entity_id: string | null;
          capability: string | null;
          expires_at: number | null;
        }
      | undefined;
    if (!row) return null;
    if (row.expires_at !== null && row.expires_at <= Date.now()) return null;
    // A key counts only with the wallet it was minted with, and only while that wallet is a
    // current wallet of its account: once the wallet ends, the key stops. One made before keys
    // named a wallet, whose account the backfill could not read as a wallet, names none.
    const wallet = row.wallet === null ? null : checksummed(row.wallet);
    const tenantId = accountIdFromStored(row.owner_tenant);
    if (wallet === null || tenantId === null) return null;
    return {
      tenantId,
      wallet,
      id: row.id,
      entityId: row.entity_id,
      capability: (row.capability as Capability) ?? "spend",
    };
  }

  list(tenantId: string): ApiKeyView[] {
    return this.db
      .prepare(
        `SELECT k.id, k.label, k.entity_id AS entityId, COALESCE(k.capability, 'spend') AS capability,
                k.created_at AS createdAt, k.revoked_at AS revokedAt
           FROM api_keys k WHERE k.owner_tenant = ? AND ${walletIsCurrent("k")} ORDER BY k.created_at`,
      )
      .all(tenantId) as ApiKeyView[];
  }

  revoke(tenantId: string, id: string): boolean {
    const res = this.db
      .prepare(
        "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND owner_tenant = ? AND revoked_at IS NULL",
      )
      .run(Date.now(), id, tenantId);
    return res.changes > 0;
  }
}
