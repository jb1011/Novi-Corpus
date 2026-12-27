import { refusal } from "../legalBody/sentences";
import type { AccessListRepository } from "../persistence/accessListRepository";
import type { AccountRepository } from "../persistence/accountRepository";

/**
 * THE ACCESS LIST'S GATE. Where the list is required (`cfg.accessList.required`,
 * ACCESS_LIST_REQUIRED: on for mainnet unless set), only an account the list names a wallet of
 * (`access_list`, `accessListRepository.ts`), a wallet it holds now or held and ended
 * (`account_wallets`), starts anything; every other account is refused
 * with `access_by_invitation` and the sentence of the legal-body table, before anything of its
 * request is asked, read or written. The routes that start a World ID verification or create a
 * credential (an API key, a passkey, an agent connection) take it as a middleware,
 * `requireListed` (`src/api/requireListed.ts`). The list is read on every request, so a change
 * counts from the account's next request.
 *
 * Where the list is not required, or no list is wired, the gate reads nothing. A list that cannot
 * be read throws its error: the gate never lets a request through that it could not check.
 */

export interface AccessDeps {
  required: boolean;
  /** Whether the list names a wallet the account holds or held. */
  isListed: (accountId: string) => boolean;
}

/** What the website reads: `listed` is true wherever the list is not required. */
export interface AccessView {
  required: boolean;
  listed: boolean;
}

/** The gate's dependencies over the list and the wallet table: an account is listed while the
 *  list names any wallet of `accounts.wallets(accountId)`, ended or not. An id with no account
 *  holds no wallet, and is not listed. */
export function accessDepsOf(
  required: boolean,
  repo: Pick<AccessListRepository, "isListed">,
  accounts: Pick<AccountRepository, "wallets">,
): AccessDeps {
  return {
    required,
    isListed: (accountId) => accounts.wallets(accountId).some((w) => repo.isListed(w.wallet)),
  };
}

/** Throws 403 access_by_invitation when the list is required and the account is not on it.
 *  With no deps, or not required, it reads nothing. */
export function assertListed(access: AccessDeps | undefined, tenantId: string): void {
  if (access === undefined || !access.required) return;
  if (access.isListed(tenantId) !== true) throw refusal("access_by_invitation", 403);
}

/** Whether the list is required and the account is on it. With no deps, or not required, it
 *  reads nothing and answers listed. */
export function accessView(access: AccessDeps | undefined, tenantId: string): AccessView {
  if (access === undefined || !access.required) return { required: false, listed: true };
  return { required: true, listed: access.isListed(tenantId) === true };
}

/**
 * The boot's warning where the list is off on a production deployment (ACCESS_LIST_REQUIRED set
 * to false on mainnet), printed beside the other warnings and not only in the ordinary boot line.
 * Anywhere else: none.
 */
export function accessListBootWarning(
  environment: "sandbox" | "production",
  required: boolean,
): string | undefined {
  if (environment !== "production" || required) return undefined;
  return "⚠ ACCESS_LIST_REQUIRED=false on a production deployment: the access list is off, so every account that signs in can declare a company and place an order (docs/runbooks/access-list.md)";
}
