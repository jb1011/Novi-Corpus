/**
 * WHERE AN ACCOUNT ID IS STORED, AND WHERE A WALLET IS.
 *
 * `ACCOUNT_TABLES` lists every column that holds an account id (`accountId.ts`), with the
 * spelling its rows keep: `session`, the id as the session gives it (a new id as it is, a legacy
 * one in EIP-55), or `lower`, a legacy id in lower case. The backfill of the accounts reads them
 * all, and so does anything that asks what an account holds.
 *
 * `WALLET_COLUMNS` lists the address columns that are wallets on purpose and never account ids:
 * a column there is compared with a wallet of the account, never with its id.
 *
 * A column added to the schema that holds either is added here in the same change
 * (`test/accounts/accountTables.test.ts` reads the schema against both lists).
 */

/** How a column spells a legacy account id. */
export type AccountIdSpelling = "session" | "lower";

/** One column that holds an account id. */
export interface AccountColumn {
  readonly table: string;
  readonly column: string;
  readonly spelling: AccountIdSpelling;
}

/** One address column that holds a wallet. */
export interface WalletColumn {
  readonly table: string;
  readonly column: string;
}

const session = (table: string, column: string): AccountColumn => ({
  table,
  column,
  spelling: "session",
});
const lower = (table: string, column: string): AccountColumn => ({
  table,
  column,
  spelling: "lower",
});

export const ACCOUNT_TABLES: readonly AccountColumn[] = Object.freeze([
  session("entities", "owner_tenant_id"),
  session("companies", "tenant_id"),
  session("legal_bodies", "tenant_id"),
  session("company_declarations", "tenant_id"),
  session("guardian_identity_checks", "tenant_id"),
  session("identity_sessions", "tenant_id"),
  session("formation_parties", "tenant_id"),
  session("jobs", "owner_tenant_id"),
  session("payment_idempotency", "tenant_id"),
  session("agentbook_registrations", "tenant_id"),
  session("guardian_verifications", "tenant_id"),
  session("guardian_attestations", "tenant_id"),
  session("guardian_waivers", "redeemed_by"),
  session("world_requests", "tenant_id"),
  session("guardian_world_sessions", "tenant_id"),
  session("grant_presence_checks", "tenant_id"),
  session("api_keys", "owner_tenant"),
  session("passkeys", "owner_tenant"),
  session("webauthn_challenges", "owner_tenant"),
  session("link_codes", "owner_tenant"),
  session("tenant_first_seen", "account_id"),
  lower("guardian_emails", "tenant_id"),
  lower("guardian_residence_declarations", "tenant_id"),
  lower("guardian_residence_decisions", "tenant_id"),
  lower("guardian_residence_exceptions", "tenant_id"),
  lower("screenings", "tenant_id"),
]);

const wallet = (table: string, column: string): WalletColumn => ({ table, column });

export const WALLET_COLUMNS: readonly WalletColumn[] = Object.freeze([
  wallet("access_list", "address"),
  wallet("world_id_exceptions", "address"),
  wallet("world_id_exception_changes", "address"),
  wallet("legal_bodies", "guardian"),
  wallet("agreement_adoptions", "guardian"),
  wallet("charter_grant_changes", "guardian"),
  wallet("pot_declarations", "guardian"),
  wallet("entities", "guardian"),
  wallet("formation_payments", "payer_address"),
  wallet("formation_payments", "quote_payer"),
  wallet("account_wallets", "wallet"),
  wallet("auth_sessions", "wallet"),
  wallet("api_keys", "wallet"),
  wallet("passkeys", "wallet"),
  wallet("link_codes", "wallet"),
]);
