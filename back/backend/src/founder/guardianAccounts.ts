import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
import type { Caller } from "../accounts/caller";
import type { GuardianAccountChainPort } from "../adapters/arc/guardianAccountChain";
import { AuthError } from "../auth/siwe";
import {
  type GuardianAccountReading,
  accountAddresses,
  differencesFromPlan,
  guardianAccountInitializer,
  newSaltNonce,
  predictGuardianAccount,
} from "../guardianAccount/safeAccount";
import { refusal } from "../legalBody/sentences";
import { opsLog } from "../observability/opsLog";
import { withKeyedLock } from "../payments/keyedMutex";
import type {
  GuardianAccountRepository,
  GuardianAccountRow,
  OwnerKind,
} from "../persistence/guardianAccountRepository";
import type { RecoveryKit } from "../persistence/recoveryKitRepository";
import { screenAtDoor } from "../screening/screen";
import type { FounderDeps } from "./finishSignIn";
import { signInBehind } from "./signInCheck";

/**
 * THE GUARDIAN ACCOUNT PLANNED FOR A FOUNDER'S NEXT COMPANY. Its address follows from its owner, its
 * kit address and its salt, so all three are fixed here, before anything is on chain, and only the
 * founder's own wallets can change what they gave. The owner is a wallet the session that planned it
 * proved the founder holds: one kept with their Face ID sign-in, which serves one company, or the
 * wallet of their own they signed in with, which may own all their accounts. A row a company has
 * already, planned again because its founder replaced the kit, keeps the owner it had, whichever
 * wallet of theirs signed that in. The kit address is the first of their current kit that no account
 * has.
 *
 * An account has one planned row no company has yet, and it is answered as long as its owner is
 * still one the caller can have. What it decides on is read in the transaction that writes. No
 * answer holds a kit address, its number or a salt.
 */

/** A guardian account as its founder reads it. */
export interface GuardianAccountView {
  id: string;
  guardianAccount: Address;
  owner: Address;
  ownerIs: OwnerKind;
  companyId: string | null;
  /** `creating`: its creation was signed, and the chain does not show it yet. */
  state: "planned" | "creating" | "created";
  inUse: boolean;
}

export function guardianAccountView(
  repo: GuardianAccountRepository,
  row: GuardianAccountRow,
): GuardianAccountView {
  const creating = row.state === "planned" && repo.hasLiveSend(row.guardianAccountId);
  return {
    id: row.guardianAccountId,
    guardianAccount: row.address,
    owner: row.owner,
    ownerIs: row.ownerKind,
    companyId: row.companyId,
    state: creating ? "creating" : row.state,
    inUse: row.outOfUseAt === null,
  };
}

/** Refuses while this process has not verified the contracts an account is built from. */
export function assertAccountsOpen(offered: boolean): void {
  if (!offered) throw refusal("guardian_accounts_closed", 503);
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------------------------------------
// Whose wallet
// ---------------------------------------------------------------------------------------------

/** The owner of a row, and how it is one. */
export type Owner = Pick<GuardianAccountRow, "owner" | "ownerKind">;

/**
 * The owner of the account's next row for this caller: that of the unbound row while the caller can
 * have it, else a new one. Signed in with Face ID, a wallet kept with that sign-in, the first that
 * owns no account that counts; otherwise the wallet of the session. Undefined when every kept
 * wallet owns one. Reads only.
 */
export function nextOwner(deps: FounderDeps, caller: Caller): Owner | undefined {
  const { accountId, wallet } = caller;
  const planned = deps.guardianAccounts.unbound(accountId);
  const signIn = signInBehind(deps, wallet);
  if (signIn === undefined) return { owner: wallet, ownerKind: "sign_in_wallet" };
  const kept = deps.reserved.ofSignIn(signIn.subOrganizationId as string, accountId);
  const next =
    kept.find((k) => planned?.ownerKind === "owner_wallet" && same(k.wallet, planned.owner)) ??
    kept.find((k) => !deps.guardianAccounts.ownerTaken(k.wallet));
  return next && { owner: next.wallet, ownerKind: "owner_wallet" };
}

/** The wallet that will own the account's next company, or the refusal: `recovery_kit_required`,
 *  then `owner_wallet_needed`. Reads only. */
export function ownerToPlan(deps: FounderDeps, caller: Caller): Address {
  if (deps.kits.current(caller.accountId) === undefined)
    throw refusal("recovery_kit_required", 409);
  const next = nextOwner(deps, caller);
  if (next === undefined) throw refusal("owner_wallet_needed", 409);
  return next.owner;
}

// ---------------------------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------------------------

/** Writes a planned row under `kit`, with the first of its addresses that is free and a salt of its
 *  own. Within the caller's transaction. */
export function planWith(
  deps: FounderDeps,
  p: Owner & { kit: RecoveryKit; companyId: string | null; nowMs: number },
): GuardianAccountRow {
  const { kit, owner, ownerKind, companyId, nowMs } = p;
  const contracts = accountAddresses(deps.chainId);
  if (contracts === null)
    throw new Error(`no contracts of a guardian account are pinned for chain ${deps.chainId}`);
  const free = deps.kits.firstFree(kit.kitId);
  if (free === undefined) {
    opsLog("recovery_kit_full", { level: "error", severity: "CRITICAL", kitId: kit.kitId });
    throw new Error("every address of the recovery kit protects an account");
  }
  const salt = newSaltNonce();
  const initializer = guardianAccountInitializer(contracts, { owner, kit: free.address });
  return deps.guardianAccounts.plan({
    accountId: kit.accountId,
    companyId,
    chainId: deps.chainId,
    address: predictGuardianAccount(contracts, initializer, salt),
    owner,
    ownerKind,
    kitId: kit.kitId,
    kitIndex: free.kitIndex,
    kitAddress: free.address,
    saltNonce: salt.toString(),
    plannedAt: nowMs,
  });
}

/**
 * The account's one planned row that no company has yet: the one there is while its owner is one
 * this caller can have, its kit the current one and its chain ours, else a new one in its place.
 * First, what an abandoned company held is free again, unless something is at its account's address
 * or may still get there. In one transaction, or within the caller's.
 * Refuses as `ownerToPlan` does. The owner is not screened here: that is the door's.
 */
export function planGuardianAccount(
  deps: FounderDeps,
  caller: Caller,
  nowMs: number,
): GuardianAccountRow {
  const { accountId } = caller;
  const repo = deps.guardianAccounts;
  return deps.db
    .transaction(() => {
      repo.releaseAbandoned(accountId, nowMs);
      const kit = deps.kits.current(accountId);
      if (kit === undefined) throw refusal("recovery_kit_required", 409);
      const next = nextOwner(deps, caller);
      if (next === undefined) throw refusal("owner_wallet_needed", 409);
      const planned = repo.unbound(accountId);
      if (
        planned?.ownerKind === next.ownerKind &&
        same(planned.owner, next.owner) &&
        planned.kitId === kit.kitId &&
        planned.chainId === deps.chainId
      )
        return planned;
      if (planned !== undefined) repo.putOutOfUse(planned.guardianAccountId, nowMs);
      return planWith(deps, { ...next, kit, companyId: null, nowMs });
    })
    .immediate();
}

/** The row in use of a company: the account its Guardian is. */
export function guardianAccountInUse(
  repo: GuardianAccountRepository,
  companyId: string,
): GuardianAccountRow | undefined {
  return repo.inUseOf(companyId);
}

// ---------------------------------------------------------------------------------------------
// The doors
// ---------------------------------------------------------------------------------------------

/** Runs `run` while nobody else works on any of the rows: whoever signs for one holds the same
 *  lock. Taken in one order, so two callers never wait for each other. */
function withRows<T>(ids: readonly string[], run: () => Promise<T>): Promise<T> {
  return [...ids]
    .sort()
    .reduceRight<() => Promise<T>>(
      (inner, id) => () => withKeyedLock(`guardian-account:${id}`, inner),
      run,
    )();
}

/** How often a door starts over before it gives up. One start is enough unless something of the same
 *  founder is written at the same moment. */
const WRITE_STARTS = 5;

/**
 * What a door writes for an account: `write`, in one immediate transaction, once the wallets
 * `owners` names were checked and while the rows `rows` names are held. Both, and that the session's
 * wallet is still one of the account's, are read again inside it: with another wallet or another row
 * it starts over, `WRITE_STARTS` times at most, then `guardian_accounts_closed` and one warning line.
 */
export async function writeForOwners<T>(
  deps: FounderDeps,
  caller: Caller,
  p: { owners: () => readonly Address[]; rows?: () => readonly string[]; write: () => T },
): Promise<T> {
  const { accountId, wallet } = caller;
  const { screening } = deps;
  const rowsNow = p.rows ?? (() => []);
  const checked = new Set<string>();
  for (let start = 0; start < WRITE_STARTS; start += 1) {
    const owners = p.owners();
    const subjects = owners.map((address) => ({ kind: "wallet" as const, address }));
    await screenAtDoor(screening, screening.environment, accountId, subjects);
    for (const owner of owners) checked.add(owner.toLowerCase());
    const held = new Set(rowsNow());
    const done = await withRows([...held], async () =>
      deps.db
        .transaction(() => {
          if (!deps.accounts.holdsCurrent(accountId, wallet))
            throw new AuthError("invalid or expired session");
          if (
            p.owners().some((owner) => !checked.has(owner.toLowerCase())) ||
            rowsNow().some((id) => !held.has(id))
          )
            return undefined;
          return { value: p.write() };
        })
        .immediate(),
    );
    if (done !== undefined) return done.value;
  }
  opsLog("founder_write_gave_up", { level: "warn", starts: WRITE_STARTS });
  throw refusal("guardian_accounts_closed", 503);
}

/** The plan door: `rate_limited` first of all, then the owner is checked, and the row is answered or
 *  planned. */
export async function planForCaller(
  deps: FounderDeps,
  caller: Caller,
): Promise<GuardianAccountView> {
  if (!deps.planBucket(caller.accountId).take()) throw refusal("rate_limited", 429);
  const row = await writeForOwners(deps, caller, {
    owners: () => [ownerToPlan(deps, caller)],
    write: () => planGuardianAccount(deps, caller, deps.now()),
  });
  return guardianAccountView(deps.guardianAccounts, row);
}

/** Every guardian account of the founder, newest first. */
export function guardianAccountsOf(deps: FounderDeps, accountId: AccountId): GuardianAccountView[] {
  const repo = deps.guardianAccounts;
  return repo.list(accountId).map((row) => guardianAccountView(repo, row));
}

/** What the chain says of an account, as its founder reads it: its numbers as text, and nothing of
 *  its kit but how many of them a recovery needs. */
export type GuardianAccountReadingView = Omit<
  GuardianAccountReading,
  "block" | "threshold" | "nonce" | "kits" | "kitThreshold"
> & { block: string; threshold: string; nonce: string; kitThreshold: string };

/** The reading door: `rate_limited` first of all, then one of the founder's own accounts read on
 *  chain now, and whether it is as planned. It settles nothing: it only keeps that code was seen
 *  there, so that no other company is given the account's wallet. */
export async function readingForCaller(
  deps: FounderDeps,
  chain: GuardianAccountChainPort,
  caller: Caller,
  guardianAccountId: string,
): Promise<{ reading: GuardianAccountReadingView; asPlanned: boolean }> {
  const { accountId } = caller;
  if (!deps.readingBucket(accountId).take()) throw refusal("rate_limited", 429);
  const row = deps.guardianAccounts.findOwned(accountId, guardianAccountId);
  if (row === undefined) throw refusal("not_found", 404);
  const contracts = accountAddresses(row.chainId);
  if (contracts === null) throw new Error("no contracts are pinned for the account's chain");
  const read = await chain.read(row.address);
  if (read.codeHash !== null) deps.guardianAccounts.noteCode(row.guardianAccountId, deps.now());
  const plan = { owner: row.owner, kit: row.kitAddress };
  const { block, threshold, nonce, kitThreshold, kits: _, ...rest } = read;
  return {
    reading: {
      ...rest,
      block: block.toString(),
      threshold: threshold.toString(),
      nonce: nonce.toString(),
      kitThreshold: kitThreshold.toString(),
    },
    asPlanned: differencesFromPlan(contracts, plan, read).length === 0,
  };
}
