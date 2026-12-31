import type Database from "better-sqlite3";
import type { Command } from "commander";
import type { Address } from "viem";
import { ACCEPTED_CREDENTIALS } from "../adapters/worldid/guardianGate";
import { type Config, legalBodyEnvironment } from "../config/env";
import { truncateTenant } from "../formation";
import {
  type AddressRole,
  type PlatformConfig,
  addressRolesOf,
  platformAddresses,
} from "../founder/addressRoles";
import { opsLog } from "../observability/opsLog";
import { SqliteAccessListRepository } from "../persistence/accessListRepository";
import type { Account, SqliteAccountRepository } from "../persistence/accountRepository";
import { SqliteLegalBodyRepository } from "../persistence/legalBodyRepository";
import { SqliteTenantFirstSeenRepository } from "../persistence/tenantFirstSeenRepository";
import {
  SqliteWorldIdExceptionRepository,
  type WorldIdException,
} from "../persistence/worldIdExceptionRepository";
import {
  EXCEPTION_CREDENTIAL,
  SqliteWorldStore,
  newExceptionReference,
} from "../persistence/worldStore";
import { ACCESS_LABEL, parseAccessAddress } from "./access";
import { accountRepositoryOf } from "./accountArg";
import {
  OPERATOR_NAME,
  hasTables,
  osUser,
  parseOperator,
  parseReason,
  print,
  refuse,
  withDatabase,
} from "./operator";

/**
 * THE OPERATOR'S COMMANDS over the World ID exception list (`world_id_exceptions`,
 * `worldIdExceptionRepository.ts`): the accounts Novi Corpus admits without World ID. Add a
 * sign-in wallet, remove one, and list them, with their history.
 *
 * Built like the access list's commands (`cli/access.ts`). Every command opens the database
 * itself, through the configuration, prints ONE JSON object on success and throws on a refusal
 * (the entry point prints the message and exits non-zero). None migrates: on a database the API of
 * this build has not started on, each says so: first that the exception list's tables are not
 * there, then, for the two that write, that the accounts' tables are not (`accountRepositoryOf`,
 * the sentence of every command that reads an account).
 *
 * - `world-exception:add` and `world-exception:remove` take `--operator` and record the OS user
 *   beside it. Without `--yes` they print what they would write, refused where the write would
 *   be, and write nothing. With it: the change, and one `world_id_exception_changed` line that
 *   names the account by its short tag (`accountTag`) and never carries the label, the reason or
 *   the reference.
 * - The list names a sign-in wallet; the person's record is kept under the wallet's account. An
 *   add finds the account that holds or held the wallet, or opens one for it (origin `operator`),
 *   which the wallet's first sign-in then finds. It writes two rows: the account's human record
 *   (`guardian_verifications`, credential `EXCEPTION_CREDENTIAL`, nullifier the entry's
 *   reference, the deployment's environment), then the list entry. The store serves that record
 *   only while the entry is active and names a wallet the account holds or held, so the account
 *   reads as having passed World ID exactly as long as it is on the list. No output prints the
 *   reference. A removal and the dry runs read the account that holds or held the wallet, and open
 *   none: a wallet with no account has no record to remove.
 * - An address that already is something else to us (an owner wallet, an agent's wallet, one of the
 *   platform's) is refused, and no account is opened for it.
 * - On a production deployment an account is on the access list before it is added here.
 * - A removal stops the account at the legal body doors from its next request, its own ways out
 *   (narrow or revoke a grant) among them: it prints the account's legal bodies, for the operator
 *   to revoke first.
 * - `world-exception:list` writes nothing.
 *
 * Every time printed is an ISO date in UTC.
 */

const VOUCH =
  "Adding this address says: Novi Corpus knows the person behind this wallet, that person is one person, and no other account on this list or with a World ID is theirs.";
const REMOVED_NOTE =
  "From this account's next request the legal body doors refuse it: it cannot start, sign, narrow or revoke anything there, and its legal bodies' statements read guardianHumanVerified false. Sessions, API keys and agent connections of the account are not ended by this command. Nothing on chain changed.";
/** Added to `REMOVED_NOTE` only while a legal body listed is not revoked. */
const REVOKE_ADVICE =
  "Its grants stay in force until an operator stops them: run legal-body:revoke for each legal body listed here with revoked false.";
const NO_WORLD_NOTE =
  "World ID is not configured on this server, so what else is on record for this account was not read.";
const WAIVER_NOTE =
  "A waiver code is still on record for this account: a door that accepts a waiver still accepts it.";
const WORLD_ID_STANDS_NOTE =
  "This account has its own World ID verification on record, which stands: this removal changes nothing it can do, and its statements read as before.";

const NOTHING_ADDED = "nothing was written: run the same command with --yes to add this address";
const NOTHING_REMOVED =
  "nothing was written: run the same command with --yes to remove this address";
const REASON_HELP = "why, at most 300 characters; kept, so no personal data";
const LABEL_HELP = `a reference of your own, never the person's name: ${ACCESS_LABEL.source}`;

/**
 * The credential and the environment of the row the store would serve the account once its entry
 * is removed. An account has one entry, so after its removal none of its exception records is
 * served (`FIND_BY_TENANT_SQL` in `worldStore.ts`): the row is its latest other record. Read by
 * the dry run of a removal; the removal itself asks the store.
 */
const SERVED_AFTER_REMOVAL_SQL = `SELECT credential, environment FROM guardian_verifications
 WHERE tenant_id = ? AND action = ? AND credential IS NOT '${EXCEPTION_CREDENTIAL}'
 ORDER BY verified_at DESC LIMIT 1`;

type Cfg = Pick<Config, "world" | "accessList" | "arcNetwork"> & PlatformConfig;

const isoOf = (at: number): string => new Date(at).toISOString();

function assertTables(db: Database.Database): void {
  if (!hasTables(db, ["world_id_exceptions", "world_id_exception_changes"]))
    refuse(
      "the World ID exception table is not here yet: start the API of this build once, then run this again",
    );
}

/** What an address that is no sign-in wallet is to us, for the refusal. */
const WHAT_IT_IS: Readonly<Record<Exclude<AddressRole, "account_wallet">, string>> = {
  owner_wallet: "an owner wallet kept for a company",
  kit_address: "an address of a recovery kit",
  guardian_account: "a guardian account",
  agent_wallet: "an agent's wallet",
  platform: "an address of the platform",
};

/** Refuses an address that already is something else than an account's wallet: an account opened
 *  for it could never sign in, or would give one address two roles. */
function assertSignInWallet(db: Database.Database, cfg: Cfg, address: Address): void {
  if (!hasTables(db, ["reserved_owner_wallets"]))
    refuse(
      "the reserved owner wallets table is not here yet: start the API of this build once, then run this again",
    );
  const role = addressRolesOf(db, platformAddresses(cfg)).roleOf(address);
  if (role !== null && role !== "account_wallet")
    refuse(`${address} is not a sign-in wallet: it is ${WHAT_IT_IS[role]}`);
}

function requireWorld(cfg: Cfg): NonNullable<Config["world"]> {
  if (cfg.world === undefined)
    refuse(
      "World ID is not configured on this server, so there is no check to except an account from",
    );
  return cfg.world;
}

function parseLabel(value: string): string {
  if (!ACCESS_LABEL.test(value))
    refuse(
      `--label must match ${ACCESS_LABEL.source}: a reference of your own, never the person's name`,
    );
  return value;
}

function alreadyListed(entry: WorldIdException): never {
  refuse(
    `${entry.address} is already on the exception list: added ${isoOf(entry.addedAt)} by ${entry.addedBy}`,
  );
}

/** An address with no row (`removal` undefined), or a removed row's removal. */
function notListed(address: Address, removal: WorldIdException["removed"] | undefined): never {
  if (removal === undefined || removal === null)
    refuse(
      `${address} is not on the exception list: it was never added. Check that it is the address you meant: world-exception:list --all prints every address ever added`,
    );
  refuse(
    `${address} is not on the exception list: it was removed ${isoOf(removal.at)} by ${removal.by}`,
  );
}

/** The dates of a removed row an addition reuses, or null. */
function previousOf(entry: WorldIdException | null | undefined): Record<string, string> | null {
  if (entry === null || entry === undefined || entry.removed === null) return null;
  return { addedAt: isoOf(entry.addedAt), removedAt: isoOf(entry.removed.at) };
}

/** A credential World ID verifies with, as the guardian gate accepts it. */
const isAccepted = (credential: string | null | undefined): boolean =>
  typeof credential === "string" && ACCEPTED_CREDENTIALS.has(credential);

/** The two fields of a served row the rules below read. */
type ServedRow = { credential: string | null; environment: string | null } | undefined;

/**
 * Whether the row is a World ID verification that stands on a deployment of `environment`: an
 * accepted credential, and on any deployment but a sandbox a row recorded under World's production
 * environment. The row's environment is held as `realHumanState` (`api/routes/worldId.ts`) holds
 * it, its `row_not_production` check: the same condition, written the same way.
 */
function worldIdStands(row: ServedRow, environment: "sandbox" | "production"): boolean {
  if (row === undefined || !isAccepted(row.credential)) return false;
  return !(environment !== "sandbox" && row.environment !== "production");
}

/**
 * The note of a removal, from the row the store serves the account after it, on a deployment of
 * `environment`; the advice to revoke only while `notRevoked`, the legal bodies listed and not
 * revoked, is not 0.
 */
function removalNote(
  row: ServedRow,
  environment: "sandbox" | "production",
  notRevoked: number,
): string {
  if (worldIdStands(row, environment)) return WORLD_ID_STANDS_NOTE;
  const note = notRevoked > 0 ? `${REMOVED_NOTE} ${REVOKE_ADVICE}` : REMOVED_NOTE;
  if (row?.credential === "waiver") return `${note} ${WAIVER_NOTE}`;
  return note;
}

/**
 * The account `openForOperator` finds for the wallet, without opening one: the account of the
 * wallet's latest row while it is current, or ended as `retired`, `recovery` or `screening`; none
 * when that row ended as `account_closed` (its account was closed, and the opener opens a new one),
 * as for a wallet never held. The rules and the dry run of an add read this, so they look at the
 * account the write uses.
 */
function accountTheOpenerFinds(
  accounts: SqliteAccountRepository,
  wallet: string,
): Account | undefined {
  const known = accounts.findByWalletEver(wallet);
  if (known === undefined) return undefined;
  const latest = accounts
    .wallets(known.accountId)
    .filter((w) => w.wallet.toLowerCase() === wallet.toLowerCase())
    .at(-1);
  return latest?.endReason === "account_closed" ? undefined : known;
}

// ── world-exception:add ──────────────────────────────────────────────────────────────────────

export function addWorldException(
  db: Database.Database,
  cfg: Cfg,
  address: string,
  opts: { label: string; reason: string; operator: string; yes?: boolean },
  now: () => number = Date.now,
): Record<string, unknown> {
  assertTables(db);
  const accounts = accountRepositoryOf(db);
  const world = requireWorld(cfg);
  const account = parseAccessAddress(address);
  const label = parseLabel(opts.label);
  const reason = parseReason(opts.reason);
  const operator = parseOperator(opts.operator);
  const environment = legalBodyEnvironment(cfg);
  const repo = new SqliteWorldIdExceptionRepository(db);
  const store = new SqliteWorldStore(db);
  const accessList = new SqliteAccessListRepository(db);

  /** The rules of an add; the wallet's row, removed or none. The record looked at is that of the
   *  account the write below opens or finds (`accountTheOpenerFinds`); a wallet it would open an
   *  account for has none. */
  const addable = (): WorldIdException | undefined => {
    assertSignInWallet(db, cfg, account);
    const current = repo.find(account);
    if (current !== undefined && current.removed === null) alreadyListed(current);
    const known = accountTheOpenerFinds(accounts, account);
    const served =
      known === undefined ? undefined : store.findByTenant(known.accountId, world.action);
    if (worldIdStands(served, environment))
      refuse(
        `${account} already has a World ID verification on record (${served?.credential}): there is nothing to except`,
      );
    if (environment === "production" && !accessList.isListed(account))
      refuse(
        `${account} is not on the access list: on a production deployment an account is put on the access list first (access:add)`,
      );
    return current;
  };
  const current = addable();

  if (opts.yes !== true) {
    const known = accountTheOpenerFinds(accounts, account);
    const firstSeen =
      known === undefined
        ? undefined
        : new SqliteTenantFirstSeenRepository(db).find(known.accountId);
    return {
      written: false,
      wouldAdd: { address: account, label, reason, environment },
      previous: previousOf(current),
      everSignedIn: firstSeen !== undefined,
      ...(firstSeen === undefined ? {} : { firstSeenAt: isoOf(firstSeen.firstSeenAt) }),
      onAccessList: accessList.isListed(account),
      vouch: VOUCH,
      next: NOTHING_ADDED,
    };
  }

  // The OS user is read before the write: an addition that cannot record it writes nothing.
  const operatorOsUser = osUser();
  const at = now();
  // The rules, the account, the record and the entry in ONE immediate transaction. The account is
  // the one that holds or held the wallet, or a new one opened for it. The record is written under
  // the row's own reference when the address has a row (the list keeps it through a removal and
  // ignores the one offered), else under a new one: read under the write lock, the reference the
  // record is written under is the one the entry holds.
  const result = db
    .transaction(() => {
      const row = addable();
      const { accountId } = accounts.openForOperator(account, at).account;
      const reference = row?.reference ?? newExceptionReference();
      const recorded = store.recordVerification({
        nullifier: reference,
        action: world.action,
        tenantId: accountId,
        issuerSchemaId: null,
        credential: EXCEPTION_CREDENTIAL,
        environment,
        verifiedAt: at,
        expiresAtMin: null,
      });
      if (!recorded) throw new Error("world-exception:add: the human record was not written");
      const added = repo.add({
        address: account,
        reference,
        environment,
        label,
        reason,
        at,
        operator,
        osUser: operatorOsUser,
      });
      if (!added.written) alreadyListed(added.entry);
      if (added.entry.reference !== reference)
        throw new Error("world-exception:add: the entry holds another reference than the record");
      return { ...added, accountId };
    })
    .immediate();
  opsLog("world_id_exception_changed", {
    act: "added",
    tenant: truncateTenant(result.accountId),
    operator,
    osUser: operatorOsUser,
  });
  return {
    written: true,
    address: account,
    label,
    reason,
    environment,
    addedAt: isoOf(at),
    operator,
    previous: previousOf(result.previous),
    onAccessList: accessList.isListed(account),
  };
}

// ── world-exception:remove ───────────────────────────────────────────────────────────────────

export function removeWorldException(
  db: Database.Database,
  cfg: Cfg,
  address: string,
  opts: { reason: string; operator: string; yes?: boolean },
  now: () => number = Date.now,
): Record<string, unknown> {
  assertTables(db);
  const accounts = accountRepositoryOf(db);
  const account = parseAccessAddress(address);
  const reason = parseReason(opts.reason);
  const operator = parseOperator(opts.operator);
  const repo = new SqliteWorldIdExceptionRepository(db);
  const current = repo.find(account);
  if (current === undefined || current.removed !== null) notListed(account, current?.removed);
  // The account the person's record is kept under: the one that holds or held the wallet. A
  // wallet with no account has no record to remove.
  const known = accounts.findByWalletEver(account);
  if (known === undefined) notListed(account, undefined);
  const { accountId } = known;
  const environment = legalBodyEnvironment(cfg);
  // The operator revokes these first: once removed, the Guardian can no longer narrow or revoke.
  // Every row is listed, drafts included: an order in flight is still finished after a removal.
  // `revoked` is found as `legal-body:revoke` finds it (`cli/companyChecks.ts`).
  const bodies = new SqliteLegalBodyRepository(db);
  const legalBodies = bodies.listByTenant(accountId).map((b) => ({
    legalBodyId: b.legalBodyId,
    status: b.bindingState,
    revoked: bodies.listEvents(b.legalBodyId).find((e) => e.kind === "revoked") !== undefined,
  }));
  const notRevoked = legalBodies.filter((b) => !b.revoked).length;

  if (opts.yes !== true) {
    // With no World ID configured there is no guardian action to read the rows under: the note
    // says so, in the dry run as in the removal.
    const after =
      cfg.world === undefined
        ? undefined
        : (db.prepare(SERVED_AFTER_REMOVAL_SQL).get(accountId, cfg.world.action) as ServedRow);
    return {
      written: false,
      wouldRemove: { address: account, label: current.label, reason },
      legalBodies,
      notRevoked,
      note: cfg.world === undefined ? NO_WORLD_NOTE : removalNote(after, environment, notRevoked),
      next: NOTHING_REMOVED,
    };
  }

  const operatorOsUser = osUser();
  const at = now();
  const result = repo.remove({ address: account, reason, at, operator, osUser: operatorOsUser });
  // Removed by someone else since the read above.
  if (!result.written) notListed(account, result.entry?.removed);
  opsLog("world_id_exception_changed", {
    act: "removed",
    tenant: truncateTenant(accountId),
    operator,
    osUser: operatorOsUser,
  });
  const after =
    cfg.world === undefined
      ? undefined
      : new SqliteWorldStore(db).findByTenant(accountId, cfg.world.action);
  return {
    written: true,
    address: account,
    removedAt: isoOf(at),
    operator,
    legalBodies,
    notRevoked,
    note: cfg.world === undefined ? NO_WORLD_NOTE : removalNote(after, environment, notRevoked),
  };
}

// ── world-exception:list ─────────────────────────────────────────────────────────────────────

/** An entry as the list prints it: never its reference. */
const shownEntry = (e: WorldIdException) => ({
  address: e.address,
  label: e.label,
  reason: e.reason,
  environment: e.environment,
  addedAt: isoOf(e.addedAt),
  addedBy: e.addedBy,
});

export function listWorldExceptions(
  db: Database.Database,
  cfg: Cfg,
  opts: { all?: boolean; history?: boolean },
): Record<string, unknown> {
  assertTables(db);
  const all = opts.all === true;
  const repo = new SqliteWorldIdExceptionRepository(db);
  const entries = repo.list({ includeRemoved: all });
  const out: Record<string, unknown> = {
    accessListRequired: cfg.accessList.required,
    listed: entries.filter((e) => e.removed === null).map(shownEntry),
  };
  if (all)
    out.removed = entries.flatMap((e) =>
      e.removed === null
        ? []
        : [
            {
              ...shownEntry(e),
              removedAt: isoOf(e.removed.at),
              removedBy: e.removed.by,
              removedReason: e.removed.reason,
            },
          ],
    );
  if (opts.history === true)
    out.history = repo.changes().map((c) => ({
      address: c.address,
      act: c.act,
      at: isoOf(c.at),
      by: c.by,
      label: c.label,
      reason: c.reason,
      environment: c.environment,
    }));
  return out;
}

// ── The boot line ────────────────────────────────────────────────────────────────────────────

/** The boot's line on a production deployment with accounts on the list. Anywhere else: none. */
export function worldExceptionBootLine(
  environment: "sandbox" | "production",
  active: number,
): string | undefined {
  if (environment !== "production" || active === 0) return undefined;
  const accounts = active === 1 ? "1 account is" : `${active} accounts are`;
  return `⚠ ${accounts} admitted without World ID on this production deployment (world-exception:list)`;
}

// ── Registration ─────────────────────────────────────────────────────────────────────────────

export function registerWorldExceptionCommands(program: Command): void {
  program
    .command("world-exception:add")
    .argument(
      "<address>",
      "the wallet the person signs in with: all in lower case, all in capitals, or checksummed",
    )
    .description(
      "admit a sign-in wallet without World ID: the account goes through the legal body flow as if it had passed the World ID check, while it is on the list. Refuses an address already on the list, an account with a World ID verification on record, and on a production deployment an address not on the access list. Without --yes, prints what it would write, whether the wallet ever signed in, and the sentence the addition vouches for, and writes nothing. With it, writes one world_id_exception_changed ops line",
    )
    .requiredOption("--label <label>", LABEL_HELP)
    .requiredOption("--reason <text>", REASON_HELP)
    .requiredOption("--operator <name>", `who adds: ${OPERATOR_NAME.source}`)
    .option("--yes", "confirm: add the address")
    .action(
      (address: string, opts: { label: string; reason: string; operator: string; yes?: boolean }) =>
        withDatabase((db, _docStoreDir, cfg) => print(addWorldException(db, cfg, address, opts))),
    );

  program
    .command("world-exception:remove")
    .argument("<address>", "the wallet on the list, as world-exception:list prints it")
    .description(
      "take a sign-in wallet off the World ID exception list: from its next request the legal body doors refuse the account, its own narrowing and revoking of a grant among them, so run legal-body:revoke first for each legal body its dry run prints with revoked false. The row is kept with when, who and why. Without --yes, prints what it would write and writes nothing. With it, writes one world_id_exception_changed ops line",
    )
    .requiredOption("--reason <text>", REASON_HELP)
    .requiredOption("--operator <name>", `who removes: ${OPERATOR_NAME.source}`)
    .option("--yes", "confirm: remove the address")
    .action((address: string, opts: { reason: string; operator: string; yes?: boolean }) =>
      withDatabase((db, _docStoreDir, cfg) => print(removeWorldException(db, cfg, address, opts))),
    );

  program
    .command("world-exception:list")
    .description(
      "list the wallets admitted without World ID, oldest first, and whether this server requires the access list; with --all, the removed ones too; with --history, every add and removal. Writes nothing",
    )
    .option("--all", "also the removed rows, with when, who and why")
    .option("--history", "also every add and removal, oldest first")
    .action((opts: { all?: boolean; history?: boolean }) =>
      withDatabase((db, _docStoreDir, cfg) => print(listWorldExceptions(db, cfg, opts))),
    );
}
