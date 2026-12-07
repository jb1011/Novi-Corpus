/** Shared env fixtures for config tests — one definition of "a full credential set", so the boot
 *  invariants can tighten without hunting pasted copies across test files. */

/** Core Turnkey config WITHOUT the delegated keypair — legacy shared-operator signing works,
 *  per-agent vault provisioning does not (canProvisionTurnkey = false). */
export const TURNKEY_CORE_ENV = {
  TURNKEY_API_PUBLIC_KEY: "pub",
  TURNKEY_API_PRIVATE_KEY: "priv",
  TURNKEY_ORGANIZATION_ID: "org",
  TURNKEY_SIGN_WITH: "0xabc",
};

/** Everything vault provisioning needs (canProvisionTurnkey = true). */
export const TURNKEY_FULL_ENV = {
  ...TURNKEY_CORE_ENV,
  TURNKEY_DELEGATED_API_PUBLIC_KEY: "dpub",
  TURNKEY_DELEGATED_API_PRIVATE_KEY: "dpriv",
};

/** Everything a circle-default deployment needs to pass the boot invariant. */
export const CIRCLE_FULL_ENV = {
  CIRCLE_API_KEY: "ck_test",
  CIRCLE_ENTITY_SECRET: "es_test",
  CIRCLE_WALLET_SET_ID: "ws_test",
};

/** What a production deployment needs for the door checks (`assertScreeningConfig`): the names'
 *  key and the wallet provider. Spread FIRST into a fixture, so a fixture's own key wins. The key
 *  is a placeholder, never one a provider issued. */
export const SCREENING_PRODUCTION_ENV = {
  OPENSANCTIONS_API_KEY: "osk_fixture_not_a_key",
  SCREENING_WALLET_PROVIDER: "opensanctions",
};
