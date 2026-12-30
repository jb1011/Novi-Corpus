import type { AccessDeps } from "../../src/access/access";
/**
 * THE ACCESS LIST, FOR THE TESTS WHOSE SUBJECT IS NOT THE LIST. Both keep the list required, as a
 * mainnet deployment does, so a door built with them runs its gate; the gate itself and the list
 * are tested in test/access/.
 */
import { accountIdFromStored } from "../../src/accounts/accountId";

/** The list on, everyone on it: for a test about something else. */
export const OPEN_ACCESS: AccessDeps = Object.freeze({ required: true, isListed: () => true });

/** The list on, only these accounts on it: account ids, a legacy one compared checksummed. */
export function listedOnly(accountIds: readonly string[]): AccessDeps {
  const listed = new Set(
    accountIds.map((id) => {
      const account = accountIdFromStored(id);
      if (account === null) throw new Error(`${id} is not an account id`);
      return account;
    }),
  );
  return {
    required: true,
    isListed: (accountId) => {
      const account = accountIdFromStored(accountId);
      return account !== null && listed.has(account);
    },
  };
}
