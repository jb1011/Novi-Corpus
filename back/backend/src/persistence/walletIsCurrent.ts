/**
 * SQL over a credential's row `t` (its `owner_tenant` and its `wallet`): the wallet it names is a
 * current wallet of its account in `account_wallets`. A row naming no wallet never is. The account
 * is compared in lower case, as `FIND_BY_TENANT_SQL` compares it, so a legacy id read in another
 * spelling than the wallet table's still finds its rows. The API keys, the passkeys and the link
 * codes count a row only under it.
 */
export const walletIsCurrent = (t: string): string =>
  `EXISTS (SELECT 1 FROM account_wallets w
            WHERE lower(w.wallet) = lower(${t}.wallet)
              AND lower(w.account_id) = lower(${t}.owner_tenant)
              AND w.ended_at IS NULL)`;
