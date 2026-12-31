import type Database from "better-sqlite3";
import type { Address } from "viem";
import { buildFounderClient, parentOriginsState } from "../adapters/turnkey/founderOrg";
import { bucketsByKey } from "../api/routes/legalBodyOrders";
import type { Config } from "../config/env";
import type { GuardianFacts } from "../legalBody/orders";
import { opsLog } from "../observability/opsLog";
import { SqliteAccessInviteRepository } from "../persistence/accessInviteRepository";
import { SqliteFounderSignInRepository } from "../persistence/founderSignInRepository";
import { SqliteGuardianAccountRepository } from "../persistence/guardianAccountRepository";
import { SqliteRecoveryKitRepository } from "../persistence/recoveryKitRepository";
import { SqliteReservedOwnerWalletRepository } from "../persistence/reservedOwnerWalletRepository";
import { addressRolesOf } from "./addressRoles";
import type { FounderDeps, FounderFaceId } from "./finishSignIn";
import { READ_LIMIT_MS, toldOf, withinLimit } from "./turnkeyLimits";

/**
 * What the composition root builds and starts for the founders' sign-in, their recovery kit and
 * their guardian accounts. The deps are built on every deployment: where Face ID is not configured,
 * a wallet kept for a company and an address of a kit still do not sign in, and a founder who signed
 * up with Face ID before is not let in unchecked.
 */

/** What an order reads of the founders' records (`LegalBodyOrderDeps.guardianFacts`): each answer
 *  is one row found by index, on every deployment. */
export function guardianFactsOf(db: Database.Database): GuardianFacts {
  const accounts = new SqliteGuardianAccountRepository(db);
  const signIns = new SqliteFounderSignInRepository(db);
  const reserved = new SqliteReservedOwnerWalletRepository(db);
  return {
    companyHasAccount: (companyId) => accounts.inUseOf(companyId) !== undefined,
    walletOnlySignsIn: (wallet) =>
      signIns.findByWallet(wallet) !== undefined || reserved.find(wallet) !== undefined,
  };
}

/** What one client address may ask of each of the two buckets: ten at once, ten a minute. */
const BURST = 10;
/** How many recovery kits one account may post at once, and a minute. */
const KIT_BURST = 6;
/** How often one account may ask for its next guardian account, at once and a minute. */
const PLAN_BURST = 6;
/** How often one account may have one of its guardian accounts read on chain, at once and a minute. */
const READING_BURST = 6;

export function founderDepsOf(
  db: Database.Database,
  p: Pick<
    FounderDeps,
    | "accounts"
    | "accessList"
    | "invitationRequired"
    | "newAccountLimiter"
    | "faceId"
    | "chainId"
    | "screening"
  > & {
    /** Our own addresses (`platformAddresses`). */
    platform: readonly Address[];
    now?: () => number;
  },
): FounderDeps {
  const { platform, now = Date.now, ...given } = p;
  return {
    ...given,
    db,
    signIns: new SqliteFounderSignInRepository(db),
    invites: new SqliteAccessInviteRepository(db),
    reserved: new SqliteReservedOwnerWalletRepository(db),
    kits: new SqliteRecoveryKitRepository(db),
    guardianAccounts: new SqliteGuardianAccountRepository(db),
    roles: addressRolesOf(db, platform),
    challengeBucket: bucketsByKey(BURST, BURST / 60),
    signInBucket: bucketsByKey(BURST, BURST / 60),
    kitBucket: bucketsByKey(KIT_BURST, KIT_BURST / 60),
    planBucket: bucketsByKey(PLAN_BURST, PLAN_BURST / 60),
    readingBucket: bucketsByKey(READING_BURST, READING_BURST / 60),
    now,
  };
}

/** Face ID as the founders' block configures it; undefined without the block. */
export function founderFaceIdOf(cfg: Config): FounderFaceId | undefined {
  const client = buildFounderClient(cfg);
  if (client === undefined || cfg.founderSignIn === undefined) return undefined;
  const { organizationId, rpId, origins, keySlots } = cfg.founderSignIn;
  return { client, organizationId, rpId, origins, keySlots };
}

/**
 * One look, at the start, at the origins the parent organization lists for its passkeys. Anything
 * but ours is one boot line and one critical line, for an operator to mend at Turnkey; nothing is
 * closed for it. Turnkey not readable is one warning line. It never throws, and the start does not
 * wait for it.
 */
export async function reportParentOrigins(faceId: FounderFaceId): Promise<void> {
  try {
    const state = await withinLimit(
      parentOriginsState(faceId.client, faceId.organizationId, faceId.origins),
      READ_LIMIT_MS,
    );
    if (state === "ours") return;
    console.error(
      `[boot] the founders' Turnkey organization does not list exactly our origins for its passkeys (${state}): set them to FOUNDER_PASSKEY_ORIGINS`,
    );
    opsLog("founder_origins_not_ours", { level: "error", severity: "CRITICAL", state });
  } catch (err) {
    opsLog("founder_origins_unread", { level: "warn", ...toldOf(err) });
  }
}
