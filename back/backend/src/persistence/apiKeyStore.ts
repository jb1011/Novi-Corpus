import { createHash, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { type AccountId, accountIdFromStored } from "../accounts/accountId";
import type { Caller } from "../accounts/caller";
import { checksummed } from "./legalBodyInput";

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
  list(tenantId: string): ApiKeyView[];
  revoke(tenantId: string, id: string): boolean;
}

const hashKey = (key: string): string => createHash("sha256").update(key).digest("hex");

/**
 * SQL over a credential's row `t` (its `owner_tenant` and its `wallet`): the wallet it names is a
 * current wallet of its account in `account_wallets`. A row naming no wallet never is. The account
 * is compared in lower case, as `FIND_BY_TENANT_SQL` compares it, so a legacy id read in another
 * spelling than the wallet table's still finds its rows.
 */
export const walletIsCurrent = (t: string): string =>
  `EXISTS (SELECT 1 FROM account_wallets w
            WHERE lower(w.wallet) = lower(${t}.wallet)
              AND lower(w.account_id) = lower(${t}.owner_tenant)
              AND w.ended_at IS NULL)`;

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
        "SELECT id, label, entity_id AS entityId, COALESCE(capability, 'spend') AS capability, created_at AS createdAt, revoked_at AS revokedAt FROM api_keys WHERE owner_tenant = ? ORDER BY created_at",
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
