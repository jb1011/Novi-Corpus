import type { Context } from "hono";
import type { Address } from "viem";
import type { AuthVars } from "../auth/middleware";
import type { VerifiedKey } from "../persistence/apiKeyStore";
import type { AccountId } from "./accountId";

/** The account, and the wallet its session or its API key was made with. */
export interface Caller {
  readonly accountId: AccountId;
  readonly wallet: Address;
}

/** The caller of a request behind `requireAuth`: the session's account and wallet. */
export function callerOf(c: Context<{ Variables: AuthVars }>): Caller {
  return { accountId: c.get("tenantId"), wallet: c.get("wallet") };
}

/** The caller of an API key: the account it was minted for and the wallet it was minted with. */
export function callerOfKey(key: VerifiedKey): Caller {
  return { accountId: key.tenantId, wallet: key.wallet };
}
