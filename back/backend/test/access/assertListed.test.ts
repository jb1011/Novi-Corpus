/**
 * The access list's gate (`src/access/access.ts`): where the list is required, an account whose
 * sign-in wallet is not on it is refused with `access_by_invitation`, 403, and the table's
 * sentence. Where it is not required, or no list is wired, nothing is read. A list that cannot be
 * read never lets the request through.
 *
 * Every address is one of anvil's published test accounts, never a real wallet.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type AccessDeps,
  accessDepsOf,
  accessListBootWarning,
  accessView,
  assertListed,
} from "../../src/access/access";
import { ApiError } from "../../src/errors";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { OPEN_ACCESS, listedOnly } from "../helpers/accessFixtures";
import { seedLegacyAccount } from "../helpers/accounts";

/** anvil's published accounts 1 and 2, as the session spells an account: checksummed. */
const LISTED = getAddress("0x70997970c51812dc3a010c7d01b50e0d17dc79c8");
const STRANGER = getAddress("0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc");

const T0 = Date.parse("2026-12-07T10:00:00.000Z");

let db: Database.Database;
let repo: SqliteAccessListRepository;
let accounts: SqliteAccountRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteAccessListRepository(db);
  // The required list is read through the wallet table: both accounts of before, as the backfill
  // writes them.
  seedLegacyAccount(db, LISTED);
  seedLegacyAccount(db, STRANGER);
  accounts = new SqliteAccountRepository(db);
  // Added in lower case, as an operator may paste it.
  repo.add({
    address: LISTED.toLowerCase(),
    label: "pilot-a",
    at: T0,
    operator: "op-a",
    osUser: "deploy",
  });
});
afterEach(() => {
  if (db.open) db.close();
});

/** An `isListed` that fails the test if it is ever called. */
function unread() {
  return vi.fn((_address: string): boolean => {
    throw new Error("the list was read");
  });
}

/** What `fn` throws, or undefined when it returns. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

test("no deps: nothing is read, nothing is thrown", () => {
  expect(thrownBy(() => assertListed(undefined, STRANGER))).toBeUndefined();
  expect(thrownBy(() => assertListed(undefined, "not an address"))).toBeUndefined();
});

test("not required: isListed is never called", () => {
  const isListed = unread();
  const access: AccessDeps = { required: false, isListed };
  expect(thrownBy(() => assertListed(access, STRANGER))).toBeUndefined();
  expect(thrownBy(() => assertListed(access, LISTED))).toBeUndefined();
  expect(isListed).not.toHaveBeenCalled();
  // Nor through the real list.
  db.close();
  expect(
    thrownBy(() => assertListed(accessDepsOf(false, repo, accounts), STRANGER)),
  ).toBeUndefined();
});

test("required and not listed: ApiError access_by_invitation, 403, with LEGAL_BODY_SENTENCES.access_by_invitation", () => {
  expect(LEGAL_BODY_SENTENCES.access_by_invitation).toBe(
    "This beta is by invitation, and this account's wallet is not on the list. To ask for access, write to support@novicorpus.com.",
  );
  for (const access of [accessDepsOf(true, repo, accounts), listedOnly([LISTED])]) {
    const thrown = thrownBy(() => assertListed(access, STRANGER));
    expect(thrown).toBeInstanceOf(ApiError);
    expect(thrown).toMatchObject({
      code: "access_by_invitation",
      status: 403,
      message: LEGAL_BODY_SENTENCES.access_by_invitation,
    });
  }
  // A removed account is not on the list.
  repo.remove({
    address: LISTED,
    reason: "pilot over",
    at: T0 + 1,
    operator: "op-b",
    osUser: "root",
  });
  expect(thrownBy(() => assertListed(accessDepsOf(true, repo, accounts), LISTED))).toMatchObject({
    code: "access_by_invitation",
    status: 403,
  });
});

test("required and listed: passes", () => {
  // Added in lower case, asked under the session's checksummed spelling.
  expect(thrownBy(() => assertListed(accessDepsOf(true, repo, accounts), LISTED))).toBeUndefined();
  const isListed = vi.fn((_address: string) => true);
  expect(thrownBy(() => assertListed({ required: true, isListed }, LISTED))).toBeUndefined();
  expect(isListed).toHaveBeenCalledWith(LISTED);
});

test("a list that cannot be read throws, and never passes", () => {
  const failing: AccessDeps = {
    required: true,
    isListed: () => {
      throw new Error("SQLITE_IOERR: disk I/O error");
    },
  };
  expect(thrownBy(() => assertListed(failing, LISTED))).toBeInstanceOf(Error);
  // The real list, its database gone: the read fails, and the gate with it.
  const access = accessDepsOf(true, repo, accounts);
  db.close();
  const thrown = thrownBy(() => assertListed(access, LISTED));
  expect(thrown).toBeInstanceOf(Error);
  expect(thrown).not.toBeInstanceOf(ApiError);
});

test("accessView: { required: false, listed: true } with no deps and with required false, without reading; { required: true, listed } by isListed otherwise", () => {
  const isListed = unread();
  expect(accessView(undefined, STRANGER)).toEqual({ required: false, listed: true });
  expect(accessView({ required: false, isListed }, STRANGER)).toEqual({
    required: false,
    listed: true,
  });
  expect(isListed).not.toHaveBeenCalled();

  const access = accessDepsOf(true, repo, accounts);
  expect(accessView(access, LISTED)).toEqual({ required: true, listed: true });
  expect(accessView(access, STRANGER)).toEqual({ required: true, listed: false });
});

test("the fixtures: OPEN_ACCESS is the list on with everyone on it; listedOnly names its accounts in any spelling", () => {
  expect(OPEN_ACCESS.required).toBe(true);
  expect(thrownBy(() => assertListed(OPEN_ACCESS, STRANGER))).toBeUndefined();
  const only = listedOnly([LISTED.toLowerCase()]);
  expect(only.required).toBe(true);
  expect(only.isListed(LISTED)).toBe(true);
  expect(only.isListed(LISTED.toLowerCase())).toBe(true);
  expect(only.isListed(STRANGER)).toBe(false);
  expect(only.isListed("not an address")).toBe(false);
});

test("accessListBootWarning: a warning at boot only where the list is off on a production deployment", () => {
  expect(accessListBootWarning("production", false)).toBe(
    "⚠ ACCESS_LIST_REQUIRED=false on a production deployment: the access list is off, so every account that signs in can declare a company and place an order (docs/runbooks/access-list.md)",
  );
  expect(accessListBootWarning("production", true)).toBeUndefined();
  expect(accessListBootWarning("sandbox", false)).toBeUndefined();
  expect(accessListBootWarning("sandbox", true)).toBeUndefined();
});
