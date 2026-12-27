import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import type { Caller } from "../accounts/caller";
import type { GuardianPasskey } from "../adapters/turnkey/provisioner";
import { walletIsCurrent } from "./walletIsCurrent";

export interface PasskeyView {
  id: string;
  name: string | null;
  createdAt: number;
  revokedAt: number | null;
}

export interface PasskeyStore {
  /** A passkey of the caller's account, naming the caller's wallet. */
  store(caller: Caller, pk: GuardianPasskey): string;
  /** The account's live passkey, while the wallet it names is a current wallet of the account. */
  get(tenantId: string, id: string): GuardianPasskey | null;
  /** The account's passkeys, revoked ones included, of a wallet that is current in it. */
  list(tenantId: string): PasskeyView[];
  /** Soft-revoke. Returns true if a live passkey was revoked. Off-chain only:
   *  prevents FUTURE onboard/bootstrap use of this passkeyId; never affects an
   *  already-provisioned entity (its Turnkey/on-chain guardian exist independently). */
  revoke(tenantId: string, id: string): boolean;
}

/** Server-side store of guardian WebAuthn attestations (PUBLIC credentials, not private keys),
 *  referenced by handle so the MCP `onboard_agent` tool can provision a per-agent vault without
 *  the LLM performing a browser ceremony. Each names the wallet of the session that stored it, and
 *  counts only while that wallet is a current wallet of its account (`walletIsCurrent`). */
export class SqlitePasskeyStore implements PasskeyStore {
  constructor(private readonly db: Database.Database) {}

  store(caller: Caller, pk: GuardianPasskey): string {
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO passkeys (id, owner_tenant, wallet, name, challenge, attestation, created_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run(
        id,
        caller.accountId,
        getAddress(caller.wallet),
        pk.authenticatorName ?? null,
        pk.challenge,
        JSON.stringify(pk.attestation),
        Date.now(),
      );
    return id;
  }

  get(tenantId: string, id: string): GuardianPasskey | null {
    const row = this.db
      .prepare(
        `SELECT p.name, p.challenge, p.attestation FROM passkeys p
          WHERE p.id = ? AND p.owner_tenant = ? AND p.revoked_at IS NULL AND ${walletIsCurrent("p")}`,
      )
      .get(id, tenantId) as
      | { name: string | null; challenge: string; attestation: string }
      | undefined;
    if (!row) return null;
    return {
      ...(row.name ? { authenticatorName: row.name } : {}),
      challenge: row.challenge,
      attestation: JSON.parse(row.attestation),
    };
  }

  list(tenantId: string): PasskeyView[] {
    return this.db
      .prepare(
        `SELECT p.id, p.name, p.created_at AS createdAt, p.revoked_at AS revokedAt FROM passkeys p
          WHERE p.owner_tenant = ? AND ${walletIsCurrent("p")} ORDER BY p.created_at`,
      )
      .all(tenantId) as PasskeyView[];
  }

  revoke(tenantId: string, id: string): boolean {
    const res = this.db
      .prepare(
        "UPDATE passkeys SET revoked_at = ? WHERE id = ? AND owner_tenant = ? AND revoked_at IS NULL",
      )
      .run(Date.now(), id, tenantId);
    return res.changes > 0;
  }
}
