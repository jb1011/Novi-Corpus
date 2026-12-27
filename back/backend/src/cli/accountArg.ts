import { checksumAddress } from "viem";
import { type AccountId, NEW_ACCOUNT_ID, hasAddressShape } from "../accounts/accountId";
import type { AccountRepository } from "../persistence/accountRepository";
import { refuse } from "./operator";

/**
 * THE ACCOUNT AN OPERATOR NAMES, on every command that takes one: by its id, or by a wallet it
 * holds or held (`accounts` and `account_wallets`, `accountRepository.ts`).
 *
 * A value in the shape of an address (`0x` and 40 hex digits, any letter case) is read as a
 * wallet: the account that holds it now, else the account of the latest row that names it, ended
 * or not. So an account of before, whose id is its first wallet, is found by that address in any
 * spelling. A value in the shape of a new id (`acct_` and 32 lower-case hex digits) is read as an
 * id. Anything else is neither.
 *
 * The three refusals go through the commands' `refuse`, so they print as `refusing: ...`.
 */

/** The help of every option or argument that takes an account. */
export const ACCOUNT_ARG_HELP = "the account: its id, or a wallet it holds or held";

export function resolveAccountArg(accounts: AccountRepository, value: string): AccountId {
  if (hasAddressShape(value)) {
    const account = accounts.findByCurrentWallet(value) ?? accounts.findByWalletEver(value);
    if (account === undefined) refuse(`no account holds the wallet ${checksumAddress(value)}`);
    return account.accountId;
  }
  if (NEW_ACCOUNT_ID.test(value)) {
    const account = accounts.find(value);
    if (account === undefined) refuse(`no account ${value}`);
    return account.accountId;
  }
  return refuse(`${value} is neither a wallet address nor an account id`);
}
