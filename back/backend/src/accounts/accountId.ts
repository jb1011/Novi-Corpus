import { randomBytes } from "node:crypto";
import { type Address, checksumAddress, getAddress } from "viem";
import { LegalBodyInputError } from "../persistence/legalBodyInput";

/**
 * THE ACCOUNT ID. An account is a row of its own (`accounts`), and its wallets are rows of
 * another (`account_wallets`); the id names the account, never a wallet.
 *
 * An id has one of two shapes:
 *  - **new**: `acct_` and 32 lower-case hex digits (16 random bytes), 37 characters. No check of
 *    an address can read it as one;
 *  - **legacy**: an address in its EIP-55 spelling, the id every account made before the accounts
 *    table has, kept byte for byte. Some tables keep it in lower case (`ACCOUNT_TABLES`).
 *
 * The words `tenantId`, `tenant_id`, `owner_tenant` and `owner_tenant_id` in the code and the
 * tables mean this id.
 */

declare const accountIdBrand: unique symbol;
/** An account's id. Never a wallet: the compiler refuses it where an Address is wanted. */
export type AccountId = string & { readonly [accountIdBrand]: true };

/** The shape of an id made from this build on. */
export const NEW_ACCOUNT_ID = /^acct_[0-9a-f]{32}$/;

const ADDRESS_SHAPE = /^0x[0-9a-fA-F]{40}$/;

/** `0x` and 40 hex digits in any letter case: an address before its checksum is looked at. */
export function hasAddressShape(value: unknown): value is `0x${string}` {
  return typeof value === "string" && ADDRESS_SHAPE.test(value);
}

/** A new account id: `acct_` and 16 random bytes as lower-case hex. */
export function newAccountId(): AccountId {
  return `acct_${randomBytes(16).toString("hex")}` as AccountId;
}

/**
 * The id `value` is, read strictly: a new id as it is, or an address in its exact EIP-55
 * spelling. Anything else is null, the same address in lower case included.
 */
export function parseAccountId(value: unknown): AccountId | null {
  if (typeof value !== "string") return null;
  if (NEW_ACCOUNT_ID.test(value)) return value as AccountId;
  if (hasAddressShape(value) && checksumAddress(value) === value) return value as AccountId;
  return null;
}

/**
 * The id `value` is, read as a stored value: a new id as it is, or an address in any letter
 * case, given back in EIP-55. For a value read from a table that keeps lower case, and for doors
 * that took any spelling before.
 */
export function accountIdFromStored(value: unknown): AccountId | null {
  if (typeof value !== "string") return null;
  if (NEW_ACCOUNT_ID.test(value)) return value as AccountId;
  if (hasAddressShape(value)) return getAddress(value) as string as AccountId;
  return null;
}

/** `accountIdFromStored`, or a `LegalBodyInputError` that names the field. */
export function requireAccountId(field: string, value: unknown): AccountId {
  const id = accountIdFromStored(value);
  if (id === null) throw new LegalBodyInputError(`${field} must be an account id`);
  return id;
}

/**
 * The short tag of an account id that a log line or an operator's output carries in place of the
 * whole id: a new id keeps its first 13 characters (`acct_` and 8 hex digits, 32 bits), anything
 * else its first 10 (`0x` and 8 hex digits for an address, as before).
 */
export function accountTag(id: string): string {
  return id.slice(0, NEW_ACCOUNT_ID.test(id) ? 13 : 10);
}

/** The spelling of the tables that keep lower case. A new id is already lower case. */
export function accountIdLower(id: AccountId): string {
  return id.toLowerCase();
}

/** True for an id of the legacy shape: an address. */
export function isLegacyAccountId(id: AccountId): boolean {
  return !NEW_ACCOUNT_ID.test(id);
}

/** The one function that turns an address into an account id: its legacy id, in EIP-55. */
export function legacyAccountIdOf(wallet: Address): AccountId {
  return getAddress(wallet) as string as AccountId;
}

/**
 * True when `a` and `b` name one account, whatever spelling each was read in; false when either
 * is not an account id. Every comparison of two account ids goes through it.
 */
export function sameAccount(a: string, b: string): boolean {
  const x = accountIdFromStored(a);
  return x !== null && x === accountIdFromStored(b);
}
