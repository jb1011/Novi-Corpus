import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Config } from "../config/env";
import { accountAddresses } from "../guardianAccount/safeAccount";
import { potAddresses } from "../legalBody/safePot";

/**
 * ONE ROLE PER ADDRESS. What an address already is to us, read from our own tables, so that one
 * that is something else is not opened as an account's wallet, and not taken into a recovery kit.
 * The first role found, in the order of `AddressRole`, is the answer.
 */

/**
 * - `account_wallet`: an account holds it, or once did. First, so an owner wallet that joined its
 *   account's list signs in like any of its wallets.
 * - `owner_wallet`: kept for one of a founder's companies (`reserved_owner_wallets`).
 * - `kit_address`: one of a recovery kit, of any account, one that was replaced included.
 * - `guardian_account`: planned for a founder's company or on chain, one put out of use included.
 * - `agent_wallet`: an agent signs or is paid with it.
 * - `platform`: ours, or a contract we are built on.
 */
export type AddressRole =
  | "account_wallet"
  | "owner_wallet"
  | "kit_address"
  | "guardian_account"
  | "agent_wallet"
  | "platform";

export interface AddressRoles {
  /** The first role found; null for an address with none, and for a value that is no address. */
  roleOf(address: string): AddressRole | null;
}

/** Every column that names an agent's wallet. */
const AGENT_WALLET_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ["agreement_adoptions", "agent_key"],
  ["legal_bodies", "identity_owner"],
  ["pot_declarations", "address"],
  ["entities", "operator"],
  ["entities", "previous_operator"],
  ["entities", "pocket_address"],
];

/** The roles over the database, `platform` being our own addresses (`platformAddresses`). Each call
 *  reads the tables as they are then. */
export function addressRolesOf(db: Database.Database, platform: readonly Address[]): AddressRoles {
  const names = (table: string, column: string) => {
    const found = db.prepare(`SELECT 1 FROM ${table} WHERE lower(${column}) = ? LIMIT 1`);
    return (address: string) => found.get(address) !== undefined;
  };
  const agentWallets = AGENT_WALLET_COLUMNS.map(([table, column]) => names(table, column));
  const ours = new Set(platform.map((address) => address.toLowerCase()));
  const inOrder: readonly (readonly [AddressRole, (address: string) => boolean])[] = [
    ["account_wallet", names("account_wallets", "wallet")],
    ["owner_wallet", names("reserved_owner_wallets", "wallet")],
    ["kit_address", names("recovery_kit_addresses", "address")],
    ["guardian_account", names("guardian_accounts", "address")],
    ["agent_wallet", (address) => agentWallets.some((named) => named(address))],
    ["platform", (address) => ours.has(address)],
  ];
  return {
    roleOf(address) {
      const lower = address.toLowerCase();
      return inOrder.find(([, has]) => has(lower))?.[0] ?? null;
    },
  };
}

/** The settings `platformAddresses` reads. One that is absent adds nothing. */
export type PlatformConfig = Partial<
  Pick<
    Config,
    | "platformPrivateKey"
    | "controllerAddress"
    | "factoryAddress"
    | "legalBodyFactory"
    | "identityRegistry"
    | "chainId"
  >
> & {
  formation?: {
    payment: Pick<NonNullable<Config["formation"]>["payment"], "submitterKey" | "revenueAddress">;
  };
};

/** The deployment's own addresses: its keys' and its contracts', the two of the payments, and every
 *  contract pinned for its chain. */
export function platformAddresses(cfg: PlatformConfig): Address[] {
  const { submitterKey, revenueAddress } = cfg.formation?.payment ?? {};
  const pinned =
    cfg.chainId === undefined ? [] : [potAddresses(cfg.chainId), accountAddresses(cfg.chainId)];
  const all = [
    cfg.platformPrivateKey && privateKeyToAccount(cfg.platformPrivateKey).address,
    cfg.controllerAddress,
    cfg.factoryAddress,
    cfg.legalBodyFactory,
    cfg.identityRegistry,
    submitterKey && privateKeyToAccount(submitterKey).address,
    revenueAddress,
    ...pinned.flatMap((table): Address[] => Object.values(table ?? {})),
  ];
  return [...new Set(all.flatMap((address) => (address ? [getAddress(address)] : [])))];
}
