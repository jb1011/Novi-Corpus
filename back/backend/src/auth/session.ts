import { sign, verify } from "hono/jwt";
import { type Address, checksumAddress, getAddress } from "viem";
import { type AccountId, hasAddressShape, parseAccountId } from "../accounts/accountId";
import type { AccountRepository } from "../persistence/accountRepository";
import type { SessionStore } from "../persistence/sessionStore";
import { AuthError } from "./siwe";

/**
 * THE SESSION TOKEN: an HS256 token, signed with the deployment's session secret, with exactly
 * these claims: `sub`, the account id; `wal`, the wallet it was made with, checksummed; `sid`, the
 * session's row in `auth_sessions`; `exp`, unix seconds; and `v`, the number 2.
 *
 * A session counts while all of these hold: the signature and `exp` are good; `v` is 2; `sub` is
 * an account id read strictly (`parseAccountId`); `wal` is a checksummed address; its row is held
 * with the same account and wallet, not ended and not past its expiry; and that wallet is a
 * current wallet of the account in `account_wallets`. So a session ends with its wallet, at
 * sign-out, and by an operator. Every failure is the one answer: `invalid or expired session`.
 * A token of before (`{ sub, exp }`) has no `v`, and counts for nothing.
 */

/** The version of the claims this build makes and reads. */
const SESSION_VERSION = 2;

const INVALID = "invalid or expired session";

/** What a session is opened in and read from: the accounts and their wallets, and the rows. */
export interface SessionStores {
  accounts: AccountRepository;
  sessions: SessionStore;
}

/**
 * Opens a session of the account, made with `wallet`: its row, then its token, which expires
 * `ttlSec` after `nowSec` as the row does.
 */
export async function openSession(
  stores: SessionStores,
  p: { accountId: AccountId; wallet: Address },
  secret: string,
  ttlSec: number,
  nowSec: number,
): Promise<{ token: string; expiresAt: number; sessionId: string }> {
  const expiresAt = nowSec + ttlSec;
  const row = stores.sessions.open({
    accountId: p.accountId,
    wallet: getAddress(p.wallet),
    issuedAt: nowSec,
    expiresAt,
  });
  const token = await sign(
    { sub: row.accountId, wal: row.wallet, sid: row.sessionId, exp: expiresAt, v: SESSION_VERSION },
    secret,
    "HS256",
  );
  return { token, expiresAt, sessionId: row.sessionId };
}

/** The account, the wallet and the session of a token that counts at `nowSec`; else throws
 *  `AuthError("invalid or expired session")`. */
export async function verifySession(
  stores: SessionStores,
  token: string,
  secret: string,
  nowSec: number,
): Promise<{ tenantId: AccountId; wallet: Address; sessionId: string }> {
  let claims: Record<string, unknown>;
  try {
    claims = (await verify(token, secret, "HS256")) as Record<string, unknown>;
  } catch {
    throw new AuthError(INVALID);
  }
  const { sub, wal, sid, exp, v } = claims;
  if (v !== SESSION_VERSION) throw new AuthError(INVALID);
  if (typeof exp !== "number" || exp <= nowSec) throw new AuthError(INVALID);
  const tenantId = parseAccountId(sub);
  if (tenantId === null) throw new AuthError(INVALID);
  if (!hasAddressShape(wal) || checksumAddress(wal) !== wal) throw new AuthError(INVALID);
  const wallet = wal as Address;
  // No test of its own: the session store already finds nothing for an id that is not a string.
  if (typeof sid !== "string") throw new AuthError(INVALID);
  const row = stores.sessions.find(sid);
  if (
    row === undefined ||
    row.accountId !== tenantId ||
    row.wallet.toLowerCase() !== wallet.toLowerCase() ||
    row.endedAt !== null ||
    row.expiresAt <= nowSec
  )
    throw new AuthError(INVALID);
  if (!stores.accounts.holdsCurrent(tenantId, wallet)) throw new AuthError(INVALID);
  return { tenantId, wallet, sessionId: sid };
}
