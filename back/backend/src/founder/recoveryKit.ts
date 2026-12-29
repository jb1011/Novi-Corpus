import type Database from "better-sqlite3";
import {
  type Address,
  type Hex,
  concat,
  getAddress,
  hashTypedData,
  isAddress,
  keccak256,
  recoverAddress,
  zeroAddress,
} from "viem";
import type { AccountId } from "../accounts/accountId";
import type { Caller } from "../accounts/caller";
import { refusal } from "../legalBody/sentences";
import { opsLog } from "../observability/opsLog";
import { SqliteFounderSignInRepository } from "../persistence/founderSignInRepository";
import {
  type GuardianAccountRepository,
  type GuardianAccountRow,
  SqliteGuardianAccountRepository,
} from "../persistence/guardianAccountRepository";
import {
  type RecoveryKit,
  SqliteRecoveryKitRepository,
} from "../persistence/recoveryKitRepository";
import { SqliteReservedOwnerWalletRepository } from "../persistence/reservedOwnerWalletRepository";
import type { FounderDeps } from "./finishSignIn";
import {
  type GuardianAccountView,
  guardianAccountView,
  nextOwner,
  planWith,
  writeForOwners,
} from "./guardianAccounts";

/**
 * A FOUNDER'S RECOVERY KIT. The kit is words the founder keeps, and we never see them: the page
 * makes a hundred addresses of them, and those are what is kept here, one for each company to come.
 * On chain, the holder of a company's kit address may start to give its account another owner, so a
 * kit of somebody else's is a way to take every company of the founder.
 *
 * So a session alone never keeps a kit: one approval, of this very list and of now, is signed by the
 * wallet that signed in and by each of the hundred. The first proves the founder, checked as the
 * sign-in checks them, by recovering the wallet of a 65-byte signature; the others that nobody
 * lists an address they do not hold, a founder's public wallet first of all.
 *
 * Another kit takes the place of the current one only while nothing of that one is on chain or may
 * still get there; the accounts planned with it are planned again. No answer and no line holds an
 * address of a kit, its number, a signature or a salt.
 */

export const KIT_SIZE = 100;
/** How old an approval may be. */
export const KIT_APPROVAL_MAX_AGE_SECONDS = 600;
export const KIT_STATEMENT =
  "I keep this recovery kit for my account with Novi Corpus. It can bring my account back if I lose my sign-in.";
/** How many kits an account keeps in 24 hours. */
const KITS_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// What is approved
// ---------------------------------------------------------------------------------------------

/** keccak256 of the addresses, 20 bytes each, in order. */
export function kitAddressesHash(addresses: readonly Address[]): Hex {
  return keccak256(concat(addresses));
}

const DOMAIN_FIELDS = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
] as const;
const KIT_FIELDS = [
  { name: "statement", type: "string" },
  { name: "account", type: "string" },
  { name: "addresses", type: "bytes32" },
  { name: "issuedAt", type: "uint256" },
] as const;

/** The approval, as it is hashed. `issuedAt` is unix seconds. */
export function kitApprovalTypedData(p: {
  chainId: number;
  accountId: AccountId;
  addressesHash: Hex;
  issuedAt: number;
}) {
  return {
    domain: { name: "Novi Corpus", version: "1", chainId: p.chainId },
    types: { RecoveryKit: KIT_FIELDS },
    primaryType: "RecoveryKit",
    message: {
      statement: KIT_STATEMENT,
      account: p.accountId as string,
      addresses: p.addressesHash,
      issuedAt: BigInt(p.issuedAt),
    },
  } as const;
}

/** The message door: the approval of this list, now, in a form JSON carries and a wallet signs as
 *  it arrives (`EIP712Domain` is declared, and the time is a decimal string). Keeps nothing. */
export function kitMessage(deps: FounderDeps, caller: Caller, addressesHash: Hex) {
  const issuedAt = Math.floor(deps.now() / 1000);
  const { chainId } = deps;
  const { accountId } = caller;
  const approval = kitApprovalTypedData({ chainId, accountId, addressesHash, issuedAt });
  return {
    typedData: {
      ...approval,
      types: { EIP712Domain: DOMAIN_FIELDS, ...approval.types },
      message: { ...approval.message, issuedAt: String(issuedAt) },
    },
    issuedAt,
  };
}

/** What the page posts to keep a kit. */
export interface KitApproval {
  addresses: string[];
  /** Each address's own, in the same order. */
  signatures: Hex[];
  issuedAt: number;
  /** The sign-in wallet's. */
  signature: Hex;
}

/** The list as it is kept, checksummed: exactly a hundred addresses, none twice, none zero. */
function kitAddresses(list: readonly string[]): Address[] {
  // The page's own spelling is not looked at: in another letter case it is the same address.
  const valid = list.filter((a) => isAddress(a, { strict: false })).map((a) => getAddress(a));
  const distinct = new Set(valid);
  if (list.length !== KIT_SIZE || distinct.size !== KIT_SIZE || distinct.has(zeroAddress))
    throw refusal("kit_not_accepted", 409);
  return valid;
}

/** Whether `signature` is `address`'s own over `hash`: 65 bytes, by recovery, as at the sign-in. */
async function signedBy(address: Address, hash: Hex, signature: Hex | undefined): Promise<boolean> {
  if (signature === undefined) return false;
  try {
    return (await recoverAddress({ hash, signature })) === getAddress(address);
  } catch {
    return false;
  }
}

/** Refuses unless the approval is of now, and signed by the caller's wallet, looked at first, and by
 *  each of the hundred. */
async function assertApproved(
  deps: FounderDeps,
  caller: Caller,
  p: { addresses: readonly Address[]; addressesHash: Hex; body: KitApproval },
): Promise<void> {
  const { addresses, addressesHash, body } = p;
  const { issuedAt, signature, signatures } = body;
  const age = Math.floor(deps.now() / 1000) - issuedAt;
  const { chainId } = deps;
  const { accountId, wallet } = caller;
  const approved = async (): Promise<boolean> => {
    if (!(age >= 0 && age <= KIT_APPROVAL_MAX_AGE_SECONDS)) return false;
    if (signatures.length !== addresses.length) return false;
    const hash = hashTypedData(
      kitApprovalTypedData({ chainId, accountId, addressesHash, issuedAt }),
    );
    if (!(await signedBy(wallet, hash, signature))) return false;
    for (const [i, address] of addresses.entries())
      if (!(await signedBy(address, hash, signatures[i]))) return false;
    return true;
  };
  if (!(await approved())) throw refusal("kit_approval_not_valid", 400);
}

// ---------------------------------------------------------------------------------------------
// Keeping it
// ---------------------------------------------------------------------------------------------

/** A kit as its founder reads it: the page compares the hash with that of the list its words make. */
export interface KitView {
  keptAt: number;
  addressesHash: Hex;
  /** How many of its addresses an account has. */
  used: number;
  size: number;
}

export interface KeptKit {
  kit: KitView;
  /** The account's next one. Null when every wallet kept with a Face ID sign-in owns one. */
  planned: GuardianAccountView | null;
  /** The accounts of companies that this kit protects in place of the one it replaced: their
   *  addresses changed with it. */
  rebound: GuardianAccountView[];
  replaced: boolean;
  /** The kit was kept before, and nothing was written. */
  again: boolean;
}

const viewOf = (deps: FounderDeps, kit: RecoveryKit): KitView => ({
  keptAt: kit.keptAt,
  addressesHash: kit.addressesHash,
  used: deps.kits.countUsed(kit.kitId),
  size: KIT_SIZE,
});

/** The kit door's reading. */
export function currentKit(
  deps: FounderDeps,
  accountId: AccountId,
): { kept: false } | ({ kept: true } & KitView) {
  const kit = deps.kits.current(accountId);
  return kit === undefined ? { kept: false } : { kept: true, ...viewOf(deps, kit) };
}

/** What is answered of a kept kit, from the stored rows alone: the same list again answers the same. */
function answerOf(deps: FounderDeps, kit: RecoveryKit, again: boolean): KeptKit {
  const repo = deps.guardianAccounts;
  const replaced = deps.kits.replacedAt(kit.accountId, kit.keptAt);
  const rows = inUse(repo, kit);
  const view = (row: GuardianAccountRow) => guardianAccountView(repo, row);
  const planned = rows.find((row) => row.companyId === null);
  return {
    kit: viewOf(deps, kit),
    planned: planned === undefined ? null : view(planned),
    rebound: replaced
      ? rows.filter((row) => row.companyId !== null && row.boundAt === kit.keptAt).map(view)
      : [],
    replaced,
    again,
  };
}

const inUse = (repo: GuardianAccountRepository, kit: RecoveryKit): GuardianAccountRow[] =>
  repo.ofKit(kit.kitId).filter((row) => row.outOfUseAt === null);

/** Whether a row has something on chain, as planned or not, or something sent that may still get
 *  there. */
const isSent = (repo: GuardianAccountRepository, row: GuardianAccountRow): boolean =>
  row.state === "created" || row.codeSeenAt !== null || repo.hasLiveSend(row.guardianAccountId);

/**
 * Keeps a founder's kit and plans their next account with it. A list we hold already is a success
 * and writes nothing. Another list while a kit is current takes its place: the accounts planned with
 * that one go out of use, and each company among them gets a new one, of the same owner.
 *
 * `rate_limited` first of all; `kit_not_accepted` for a list that is not a hundred addresses with no
 * role, whatever the reason, which only the operator's count tells; `kit_approval_not_valid`;
 * `kit_in_use`; `request_too_many` for a fourth kit in a day. The owners are screened, and all that
 * was read is read again in the transaction that writes.
 */
export async function keepKit(
  deps: FounderDeps,
  caller: Caller,
  body: KitApproval,
): Promise<KeptKit> {
  const { accountId } = caller;
  const repo = deps.guardianAccounts;
  if (!deps.kitBucket(accountId).take()) throw refusal("rate_limited", 429);
  const addresses = kitAddresses(body.addresses);
  const addressesHash = kitAddressesHash(addresses);
  await assertApproved(deps, caller, { addresses, addressesHash, body });

  /** The kit when it is this very list; undefined when the list may be kept now; else a refusal. */
  const look = (): RecoveryKit | undefined => {
    const current = deps.kits.current(accountId);
    if (current?.addressesHash === addressesHash) return current;
    const taken = addresses.filter((address) => deps.roles.roleOf(address) !== null).length;
    if (taken > 0) {
      opsLog("recovery_kit_not_accepted", { level: "warn", taken });
      throw refusal("kit_not_accepted", 409);
    }
    if (current && repo.ofKit(current.kitId).some((row) => isSent(repo, row)))
      throw refusal("kit_in_use", 409);
    if (deps.kits.countKeptSince(accountId, deps.now() - DAY_MS) >= KITS_PER_DAY)
      throw refusal("request_too_many", 429);
    return undefined;
  };
  /** The rows of the kit this one replaces that are planned again or put away. */
  const replacedRows = (): GuardianAccountRow[] => {
    const current = deps.kits.current(accountId);
    return current === undefined ? [] : inUse(repo, current);
  };

  const held = look();
  if (held !== undefined) return answerOf(deps, held, true);
  return writeForOwners(deps, caller, {
    owners: () => {
      const next = nextOwner(deps, caller);
      return [...(next === undefined ? [] : [next]), ...replacedRows()].map(({ owner }) => owner);
    },
    rows: () => replacedRows().map((row) => row.guardianAccountId),
    write: () => {
      const kept = look();
      if (kept !== undefined) return answerOf(deps, kept, true);
      const nowMs = deps.now();
      repo.releaseAbandoned(accountId, nowMs);
      const next = nextOwner(deps, caller);
      const old = deps.kits.current(accountId);
      const rows = replacedRows();
      for (const row of rows) repo.putOutOfUse(row.guardianAccountId, nowMs);
      if (old !== undefined) deps.kits.replace(old.kitId, nowMs);
      const kit = deps.kits.keep({ accountId, addressesHash, addresses, at: nowMs });
      for (const { owner, ownerKind, companyId } of rows)
        if (companyId !== null) planWith(deps, { kit, owner, ownerKind, companyId, nowMs });
      if (next !== undefined) planWith(deps, { ...next, kit, companyId: null, nowMs });
      return answerOf(deps, kit, false);
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Two accounts of one founder
// ---------------------------------------------------------------------------------------------

/**
 * What a closed account's founder brings to the account they keep: its Face ID sign-ins and the
 * wallets kept with them. The closed account's kit is replaced by none and its planned accounts go
 * out of use, bound to a company not paid for or not: the account that stays keeps its own kit.
 * `access_invites.account_id` stays as it is: it says who used the invitation, whatever became of
 * that account.
 *
 * Within the caller's transaction, which closed `from`. Whether an account is empty enough to be
 * closed is the caller's rule; that nothing of it is on chain, or may still get there, is this one's.
 * Throws otherwise, and unless `from` is closed and `to` is open.
 */
export function moveReservations(
  db: Database.Database,
  p: { from: AccountId; to: AccountId; nowMs: number },
): void {
  const { from, to, nowMs } = p;
  if (!db.inTransaction) throw new Error("the reservations move within the caller's transaction");
  const closedAt = (id: AccountId) =>
    db.prepare("SELECT closed_at FROM accounts WHERE account_id = ?").pluck().get(id);
  if (typeof closedAt(from) !== "number")
    throw new Error("the reservations move from an account that is closed");
  if (closedAt(to) !== null) throw new Error("the reservations move to an account that is open");
  const accounts = new SqliteGuardianAccountRepository(db);
  const kits = new SqliteRecoveryKitRepository(db);
  const rows = accounts.list(from);
  if (rows.some((row) => isSent(accounts, row)))
    throw new Error("an account with a guardian account on chain, or on its way, is not closed so");
  new SqliteFounderSignInRepository(db).moveAccount(from, to);
  new SqliteReservedOwnerWalletRepository(db).moveAccount(from, to);
  for (const row of rows)
    if (row.outOfUseAt === null) accounts.putOutOfUse(row.guardianAccountId, nowMs);
  const kit = kits.current(from);
  if (kit !== undefined) kits.replace(kit.kitId, nowMs);
}
