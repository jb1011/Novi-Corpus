import type Database from "better-sqlite3";
import type { Command } from "commander";
import { type Address, getAddress, isAddress } from "viem";
import type { Config } from "../config/env";
import { truncateTenant } from "../formation";
import { opsLog } from "../observability/opsLog";
import { type AccessEntry, SqliteAccessListRepository } from "../persistence/accessListRepository";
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
 * THE OPERATOR'S COMMANDS over the access list (`access_list`, `accessListRepository.ts`): add a
 * sign-in wallet, remove one, and list them. Where the list is required (`ACCESS_LIST_REQUIRED`,
 * on for mainnet unless set), only the accounts on it start anything.
 *
 * Every command opens the database itself, through the configuration, prints ONE JSON object on
 * success and throws on a refusal (the entry point prints the message and exits non-zero). None
 * migrates: on a database the API of this build has not started on, each says so. On a server
 * whose switch is off a command still writes, so the list can be ready before the switch is
 * turned on, and prints `required: false`.
 *
 * - `access:add` and `access:remove` take `--operator` and record the OS user beside it. Without
 *   `--yes` they print what they would write, refused where the write would be, and write
 *   nothing. With it: the row, and one `access_list_changed` line that names the account by its
 *   first ten characters and never carries the label or the reason.
 * - An address is taken in lower case or checksummed; a mixed-case address whose capital letters
 *   do not match its checksum is refused, since one of its characters may be wrong.
 * - A removal stops what is new and changes nothing the account already made: it prints the
 *   commands that stop what exists.
 * - `access:list` writes nothing.
 *
 * Every time printed is an ISO date in UTC.
 */

/** A label: a reference of the operator's own, never the person's name. */
export const ACCESS_LABEL = /^[a-z0-9._-]{2,40}$/;

const NOTHING_ADDED = "nothing was written: run the same command with --yes to add this address";
const NOTHING_REMOVED =
  "nothing was written: run the same command with --yes to remove this address";
const REMOVAL_NOTE =
  "Nothing this account already made was changed. To stop an order or a legal body, use legal-body:revoke; for a company being formed, formation:abandon.";
const REASON_HELP = "why, at most 300 characters; kept, so no personal data";
const LABEL_HELP = `a reference of your own, never the person's name: ${ACCESS_LABEL.source}`;

type Cfg = Pick<Config, "accessList">;

const isoOf = (at: number): string => new Date(at).toISOString();

function assertTable(db: Database.Database): void {
  if (!hasTables(db, ["access_list"]))
    refuse(
      "the access list table is not here yet: start the API of this build once, then run this again",
    );
}

/**
 * Checksummed. Refuses text that is no address, and a mixed-case address whose capitals do not
 * match its checksum (viem's strict `isAddress`); an all-lower-case address is taken.
 */
export function parseAccessAddress(value: string): Address {
  if (!isAddress(value, { strict: false }))
    refuse("<address> must be a wallet address: 0x and 40 hexadecimal characters");
  if (!isAddress(value, { strict: true }))
    refuse(
      "<address> does not match its checksum (the pattern of its capital letters), so a character may be wrong: copy it again from where it came from",
    );
  return getAddress(value);
}

function parseLabel(value: string): string {
  if (!ACCESS_LABEL.test(value))
    refuse(
      `--label must match ${ACCESS_LABEL.source}: a reference of your own, never the person's name`,
    );
  return value;
}

function alreadyListed(entry: AccessEntry): never {
  refuse(
    `${entry.address} is already on the list: added ${isoOf(entry.addedAt)} by ${entry.addedBy}`,
  );
}

/** An address with no row (`removal` undefined), or a removed row's removal. */
function notListed(address: Address, removal: AccessEntry["removed"] | undefined): never {
  if (removal === undefined || removal === null)
    refuse(`${address} is not on the list: it was never added`);
  refuse(`${address} is not on the list: it was removed ${isoOf(removal.at)} by ${removal.by}`);
}

/** The dates of a removed row an addition reuses, or null. */
function previousOf(entry: AccessEntry | null | undefined): Record<string, string> | null {
  if (entry === null || entry === undefined || entry.removed === null) return null;
  return { addedAt: isoOf(entry.addedAt), removedAt: isoOf(entry.removed.at) };
}

// ── access:add ───────────────────────────────────────────────────────────────────────────────

export function addAccess(
  db: Database.Database,
  cfg: Cfg,
  address: string,
  opts: { label: string; operator: string; yes?: boolean },
  now: () => number = Date.now,
): Record<string, unknown> {
  assertTable(db);
  const account = parseAccessAddress(address);
  const label = parseLabel(opts.label);
  const operator = parseOperator(opts.operator);
  const repo = new SqliteAccessListRepository(db);
  const current = repo.find(account);
  if (current !== undefined && current.removed === null) alreadyListed(current);

  if (opts.yes !== true)
    return {
      written: false,
      wouldAdd: { address: account, label },
      previous: previousOf(current),
      note: NOTHING_ADDED,
    };

  // The OS user is read before the write: an addition that cannot record it writes nothing.
  const operatorOsUser = osUser();
  const at = now();
  const result = repo.add({ address: account, label, at, operator, osUser: operatorOsUser });
  // Added by someone else since the read above: refused as the read would have refused it.
  if (!result.written) alreadyListed(result.entry);
  opsLog("access_list_changed", {
    act: "added",
    tenant: truncateTenant(account),
    operator,
    osUser: operatorOsUser,
  });
  return {
    written: true,
    address: account,
    label,
    addedAt: isoOf(at),
    operator,
    previous: previousOf(result.previous),
    required: cfg.accessList.required,
  };
}

// ── access:remove ────────────────────────────────────────────────────────────────────────────

export function removeAccess(
  db: Database.Database,
  _cfg: Cfg,
  address: string,
  opts: { reason: string; operator: string; yes?: boolean },
  now: () => number = Date.now,
): Record<string, unknown> {
  assertTable(db);
  const account = parseAccessAddress(address);
  const reason = parseReason(opts.reason);
  const operator = parseOperator(opts.operator);
  const repo = new SqliteAccessListRepository(db);
  const current = repo.find(account);
  if (current === undefined || current.removed !== null) notListed(account, current?.removed);

  if (opts.yes !== true)
    return {
      written: false,
      wouldRemove: { address: account, label: current.label, reason },
      note: NOTHING_REMOVED,
    };

  const operatorOsUser = osUser();
  const at = now();
  const result = repo.remove({ address: account, reason, at, operator, osUser: operatorOsUser });
  // Removed by someone else since the read above.
  if (!result.written) notListed(account, result.entry?.removed);
  opsLog("access_list_changed", {
    act: "removed",
    tenant: truncateTenant(account),
    operator,
    osUser: operatorOsUser,
  });
  return {
    written: true,
    address: account,
    removedAt: isoOf(at),
    operator,
    note: REMOVAL_NOTE,
  };
}

// ── access:list ──────────────────────────────────────────────────────────────────────────────

export function listAccess(
  db: Database.Database,
  cfg: Cfg,
  opts: { all?: boolean },
): Record<string, unknown> {
  assertTable(db);
  const all = opts.all === true;
  const entries = new SqliteAccessListRepository(db).list({ includeRemoved: all });
  const listed = entries
    .filter((e) => e.removed === null)
    .map((e) => ({
      address: e.address,
      label: e.label,
      addedAt: isoOf(e.addedAt),
      addedBy: e.addedBy,
    }));
  if (!all) return { required: cfg.accessList.required, listed };
  const removed = entries.flatMap((e) =>
    e.removed === null
      ? []
      : [
          {
            address: e.address,
            label: e.label,
            addedAt: isoOf(e.addedAt),
            addedBy: e.addedBy,
            removedAt: isoOf(e.removed.at),
            removedBy: e.removed.by,
            reason: e.removed.reason,
          },
        ],
  );
  return { required: cfg.accessList.required, listed, removed };
}

// ── Registration ─────────────────────────────────────────────────────────────────────────────

export function registerAccessCommands(program: Command): void {
  program
    .command("access:add")
    .argument("<address>", "the wallet the person signs in with, in lower case or checksummed")
    .description(
      "put a sign-in wallet on the access list: where the list is required, only the accounts on it start anything. Refuses an address already on the list, and one whose capital letters do not match its checksum. Without --yes, prints what it would write and writes nothing. With it, writes one access_list_changed ops line",
    )
    .requiredOption("--label <label>", LABEL_HELP)
    .requiredOption("--operator <name>", `who adds: ${OPERATOR_NAME.source}`)
    .option("--yes", "confirm: add the address")
    .action((address: string, opts: { label: string; operator: string; yes?: boolean }) =>
      withDatabase((db, _docStoreDir, cfg) => print(addAccess(db, cfg, address, opts))),
    );

  program
    .command("access:remove")
    .argument("<address>", "the wallet on the list, as access:list prints it")
    .description(
      "take a sign-in wallet off the access list: the account starts nothing new, and nothing it already made is changed (legal-body:revoke and formation:abandon stop what exists). The row is kept with when, who and why. Without --yes, prints what it would write and writes nothing. With it, writes one access_list_changed ops line",
    )
    .requiredOption("--reason <text>", REASON_HELP)
    .requiredOption("--operator <name>", `who removes: ${OPERATOR_NAME.source}`)
    .option("--yes", "confirm: remove the address")
    .action((address: string, opts: { reason: string; operator: string; yes?: boolean }) =>
      withDatabase((db, _docStoreDir, cfg) => print(removeAccess(db, cfg, address, opts))),
    );

  program
    .command("access:list")
    .description(
      "list the wallets on the access list, oldest first, and whether this server requires the list; with --all, the removed ones too. Writes nothing",
    )
    .option("--all", "also the removed rows, with when, who and why")
    .action((opts: { all?: boolean }) =>
      withDatabase((db, _docStoreDir, cfg) => print(listAccess(db, cfg, opts))),
    );
}
