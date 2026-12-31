import type Database from "better-sqlite3";
import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
import type { FounderClient, FounderOrg } from "../adapters/turnkey/founderOrg";
import type { TokenBucket } from "../api/routes/agentBook";
import { ApiError } from "../errors";
import { refusal } from "../legalBody/sentences";
import { opsLog } from "../observability/opsLog";
import type { AccessInviteRepository } from "../persistence/accessInviteRepository";
import type { AccessListRepository } from "../persistence/accessListRepository";
import type { AccountRepository } from "../persistence/accountRepository";
import type {
  FounderSignIn,
  FounderSignInRepository,
} from "../persistence/founderSignInRepository";
import type { GuardianAccountRepository } from "../persistence/guardianAccountRepository";
import type { RecoveryKitRepository } from "../persistence/recoveryKitRepository";
import type { ReservedOwnerWalletRepository } from "../persistence/reservedOwnerWalletRepository";
import type { ScreeningDeps } from "../screening/wiring";
import type { AddressRoles } from "./addressRoles";
import { nameOf } from "./turnkeyLimits";

/**
 * A FACE ID SIGN-IN BECOMES READY. Turnkey makes the account, and then our own rows say whose it
 * is, in one transaction. The two cannot fail together, so this step is reached from both sides:
 * from the sign-up that made the account, and from the first sign-in after one that broke off.
 */

/** Face ID, where it is configured. */
export interface FounderFaceId {
  client: FounderClient;
  /** The founders' own parent organization. */
  organizationId: string;
  rpId: string;
  origins: readonly string[];
  keySlots: number;
}

/** What the founder doors and the check at a sign-in work with. */
export interface FounderDeps {
  db: Database.Database;
  /** The chain the guardian accounts are planned on. */
  chainId: number;
  signIns: FounderSignInRepository;
  invites: AccessInviteRepository;
  reserved: ReservedOwnerWalletRepository;
  kits: RecoveryKitRepository;
  guardianAccounts: GuardianAccountRepository;
  roles: AddressRoles;
  accounts: AccountRepository;
  accessList: Pick<AccessListRepository, "add" | "find">;
  /** An invitation is asked for: the access list is required. */
  invitationRequired: boolean;
  /** The sign-in door's own limiter of new accounts. */
  newAccountLimiter: (caller: string) => boolean;
  /** Asked for each challenge, and for each post of a passkey that was posted before. */
  challengeBucket: (caller: string) => Pick<TokenBucket, "take">;
  /** Asked when a wallet an account holds signs in with an organization our rows do not name. */
  signInBucket: (caller: string) => Pick<TokenBucket, "take">;
  /** Asked for each recovery kit an account posts, before any signature of it is checked. */
  kitBucket: (accountId: string) => Pick<TokenBucket, "take">;
  /** Asked each time an account has its next guardian account planned at the door. */
  planBucket: (accountId: string) => Pick<TokenBucket, "take">;
  /** Asked each time an account reads one of its guardian accounts on chain. */
  readingBucket: (accountId: string) => Pick<TokenBucket, "take">;
  /** The checks of the wallets that will own an account. */
  screening: ScreeningDeps;
  /** Absent, Face ID is not offered, and a founder who signs in with it cannot be checked. */
  faceId?: FounderFaceId;
  now: () => number;
}

/** A released row holds its invitation again, or `invite_used` when it was used or another passkey
 *  holds it. Within the caller's transaction. */
export function takeInvitationBack(deps: FounderDeps, row: FounderSignIn): void {
  if (row.releasedAt === null) return;
  const { inviteHash } = row;
  if (
    inviteHash === null ||
    deps.invites.find(inviteHash)?.usedAt !== null ||
    deps.signIns.holderOf(inviteHash) !== undefined
  )
    throw refusal("invite_used", 403);
  deps.signIns.takeBack(row.credentialId);
}

/**
 * Makes `row` ready with the account `org`, which its caller has just read from Turnkey, found
 * clean, not known outside, and proven to be this passkey's: made by this very request, or signed
 * for by its first key. In one transaction: the account of `keys[0]`, the row, the other keys kept
 * as owner wallets, the invitation used, and `keys[0]` on the access list as the invitation says,
 * unless an operator took the account off it (`takenOffTheList`). A row that is ready for that
 * wallet is a success, and nothing changes.
 *
 * `invite_used` when a released row cannot have its invitation back. Any other failure leaves the
 * row as it was, for the founder's next sign-in: one warning line, and `sign_in_check_unavailable`.
 * One that a rule of the tables caused comes back at each sign-in until somebody looks: a critical
 * line too.
 */
export function finishSignIn(
  deps: FounderDeps,
  row: Pick<FounderSignIn, "credentialId">,
  org: FounderOrg,
): AccountId {
  try {
    return deps.db.transaction(() => finish(deps, row.credentialId, org)).immediate();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    opsLog("founder_sign_in_unfinished", {
      level: "warn",
      subOrganizationId: org.subOrganizationId,
      errorName: nameOf(err),
    });
    if (isRuleOfTables(err))
      opsLog("founder_sign_in_blocked", {
        level: "error",
        severity: "CRITICAL",
        subOrganizationId: org.subOrganizationId,
      });
    throw refusal("sign_in_check_unavailable", 503);
  }
}

/** The database's own code of an error, such as `SQLITE_BUSY`; undefined for any other error, whose
 *  code may be anything. */
export function sqliteCodeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && /^SQLITE_[A-Z0-9_]+$/.test(code) ? code : undefined;
}

/** A CHECK, a unique index or a trigger refused the write, and will again. */
export const isRuleOfTables = (err: unknown): boolean =>
  sqliteCodeOf(err)?.startsWith("SQLITE_CONSTRAINT") === true;

/** Whether an operator took `wallet` off the access list, or its account: a wallet the account holds
 *  or held was taken off, and none is on it. Only an operator puts either back. */
function takenOffTheList(deps: FounderDeps, accountId: AccountId, wallet: Address): boolean {
  if (deps.accessList.find(wallet)?.removed) return true;
  const entries = deps.accounts
    .wallets(accountId)
    .flatMap((held) => deps.accessList.find(held.wallet) ?? []);
  return entries.length > 0 && entries.every((entry) => entry.removed !== null);
}

function finish(deps: FounderDeps, credentialId: string, org: FounderOrg): AccountId {
  const [signInWallet, ...ownerWallets] = org.keys;
  const row = deps.signIns.find(credentialId);
  if (row === undefined || signInWallet === undefined)
    throw new Error("founder_sign_ins: nothing to finish");
  if (row.state === "ready") {
    if (row.accountId === null || row.signInWallet?.toLowerCase() !== signInWallet.toLowerCase())
      throw new Error("founder_sign_ins: the row is ready for another wallet");
    return row.accountId;
  }
  takeInvitationBack(deps, row);
  const at = deps.now();
  const opened = deps.accounts.openForSignIn(signInWallet, at);
  if ("refused" in opened) throw new Error("accounts: the wallet no longer signs in");
  const { accountId } = opened.account;
  const { subOrganizationId, userId, walletId } = org;
  // Ready first: the table keeps an owner wallet only with a ready row of the same account.
  const facts = { accountId, subOrganizationId, userId, walletId, signInWallet, at };
  if (!deps.signIns.markReady(credentialId, facts))
    throw new Error("founder_sign_ins: the row was not noted");
  ownerWallets.forEach((wallet, i) => {
    deps.reserved.reserve({ subOrganizationId, keyIndex: i + 1, accountId, wallet, at });
  });
  if (row.inviteHash !== null) {
    const invite = deps.invites.find(row.inviteHash);
    if (invite === undefined || !deps.invites.use(row.inviteHash, accountId, at))
      throw new Error("access_invites: the invitation was not free");
    if (!takenOffTheList(deps, accountId, signInWallet))
      deps.accessList.add({
        address: signInWallet,
        label: invite.label,
        at,
        operator: invite.createdBy,
        osUser: invite.createdOsUser,
      });
  }
  return accountId;
}
