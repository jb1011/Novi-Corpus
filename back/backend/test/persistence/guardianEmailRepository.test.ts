/**
 * The Guardian's recorded email address (`guardian_emails`): one address per Guardian, the
 * Guardian being the tenant's wallet, in lower case. A first recording is version 1 with no
 * previous address; the same address again writes nothing; a change moves the version by one and
 * keeps the address it replaced as the previous one, told for seven days; a further change inside
 * those seven days keeps the oldest previous address and moves its time. The recipients of a
 * notice at a given second are the recorded address and, while its time is after that second, the
 * previous one. The database refuses a deletion and a version that does not move by one.
 *
 * Over a real in-memory database. Every key is one of anvil's published test accounts, every
 * address an invention under example.test.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  GUARDIAN_EMAIL_PREVIOUS_SECONDS,
  SqliteGuardianEmailRepository,
} from "../../src/persistence/guardianEmailRepository";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import { ANVIL_ACCOUNT_2, ANVIL_ACCOUNT_3 } from "../helpers/customerCompanyFixtures";

const guardian = ANVIL_ACCOUNT_2.address;
const other = ANVIL_ACCOUNT_3.address;

const FIRST = "first@example.test";
const SECOND = "second@example.test";
const THIRD = "third@example.test";

/** Unix seconds: the first recording's second. */
const T = 1_800_000_000;
const SEVEN_DAYS = GUARDIAN_EMAIL_PREVIOUS_SECONDS;

let db: Database.Database;
let emails: SqliteGuardianEmailRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  emails = new SqliteGuardianEmailRepository(db);
});
afterEach(() => {
  db.close();
});

const rows = () => db.prepare("SELECT * FROM guardian_emails ORDER BY tenant_id").all();

describe("the seven-day constant", () => {
  test("is seven days in seconds", () => {
    expect(GUARDIAN_EMAIL_PREVIOUS_SECONDS).toBe(604_800);
    expect(GUARDIAN_EMAIL_PREVIOUS_SECONDS).toBe(7 * 24 * 60 * 60);
  });
});

describe("record", () => {
  test("a first recording is version 1 with no previous address, under the wallet in lower case", () => {
    const { row, written } = emails.record(guardian, FIRST, T);
    expect(written).toBe(true);
    expect(row).toEqual({
      tenantId: guardian.toLowerCase(),
      email: FIRST,
      version: 1,
      recordedAt: T,
      previousEmail: null,
      previousUntil: null,
    });
    expect(rows()).toEqual([
      {
        tenant_id: guardian.toLowerCase(),
        email: FIRST,
        version: 1,
        recorded_at: T,
        previous_email: null,
        previous_until: null,
      },
    ]);
    // Read back under the wallet in any letter case.
    expect(emails.find(guardian)).toEqual(row);
    expect(emails.find(guardian.toLowerCase())).toEqual(row);
    expect(emails.find(`0x${guardian.slice(2).toUpperCase()}`)).toEqual(row);
  });

  test("the same address again writes nothing: the version, the time and the previous address stay", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 10);
    const before = rows();
    const { row, written } = emails.record(guardian, SECOND, T + 500);
    expect(written).toBe(false);
    expect(row).toEqual({
      tenantId: guardian.toLowerCase(),
      email: SECOND,
      version: 2,
      recordedAt: T + 10,
      previousEmail: FIRST,
      previousUntil: T + 10 + SEVEN_DAYS,
    });
    expect(rows()).toEqual(before);
  });

  test("a change moves the version by one and keeps the replaced address as the previous one, for seven days from the change", () => {
    emails.record(guardian, FIRST, T);
    const { row, written } = emails.record(guardian, SECOND, T + 100);
    expect(written).toBe(true);
    expect(row).toEqual({
      tenantId: guardian.toLowerCase(),
      email: SECOND,
      version: 2,
      recordedAt: T + 100,
      previousEmail: FIRST,
      previousUntil: T + 100 + SEVEN_DAYS,
    });
    expect(emails.find(guardian)).toEqual(row);
  });

  test("a second change inside the seven days keeps the first previous address and moves its time to seven days from the second change", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    const later = T + 100 + SEVEN_DAYS - 1;
    const { row } = emails.record(guardian, THIRD, later);
    expect(row).toEqual({
      tenantId: guardian.toLowerCase(),
      email: THIRD,
      version: 3,
      recordedAt: later,
      previousEmail: FIRST,
      previousUntil: later + SEVEN_DAYS,
    });
  });

  test("a change once the seven days are over keeps the address it replaced, not the earlier one", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    // The second the previous address stops being told: the seven days are over.
    const over = T + 100 + SEVEN_DAYS;
    const { row } = emails.record(guardian, THIRD, over);
    expect(row).toEqual({
      tenantId: guardian.toLowerCase(),
      email: THIRD,
      version: 3,
      recordedAt: over,
      previousEmail: SECOND,
      previousUntil: over + SEVEN_DAYS,
    });
  });

  test("each Guardian has its own address, version and previous address", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 1);
    emails.record(other, THIRD, T + 2);
    expect(emails.find(guardian)?.version).toBe(2);
    expect(emails.find(other)).toEqual({
      tenantId: other.toLowerCase(),
      email: THIRD,
      version: 1,
      recordedAt: T + 2,
      previousEmail: null,
      previousUntil: null,
    });
  });

  test("a Guardian with no recorded address reads none, and a value that is not a wallet reads none", () => {
    expect(emails.find(guardian)).toBeUndefined();
    expect(emails.find("not-a-wallet")).toBeUndefined();
    expect(emails.recipientsAt(guardian, T)).toBeUndefined();
  });

  test("a value no row may hold throws before anything is written", () => {
    for (const [tenant, email, at] of [
      ["not-a-wallet", FIRST, T],
      [guardian, FIRST, 0],
      [guardian, FIRST, T * 1000],
      [guardian, FIRST, 1.5],
      [guardian, 42, T],
    ] as const)
      expect(() => emails.record(tenant, email as string, at), `${tenant} ${email} ${at}`).toThrow(
        LegalBodyInputError,
      );
    expect(rows()).toEqual([]);
  });
});

describe("recipientsAt: who a notice at a given second goes to", () => {
  test("after a first recording: the recorded address alone, with its version", () => {
    emails.record(guardian, FIRST, T);
    expect(emails.recipientsAt(guardian, T + 5)).toEqual({
      version: 1,
      current: FIRST,
      previous: null,
    });
  });

  test("after a change: both addresses while the seven days run, then the recorded one alone", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    const until = T + 100 + SEVEN_DAYS;
    expect(emails.recipientsAt(guardian, T + 100)).toEqual({
      version: 2,
      current: SECOND,
      previous: FIRST,
    });
    expect(emails.recipientsAt(guardian, until - 1)).toEqual({
      version: 2,
      current: SECOND,
      previous: FIRST,
    });
    // From the second the time names, the previous address is no longer a recipient.
    expect(emails.recipientsAt(guardian, until)).toEqual({
      version: 2,
      current: SECOND,
      previous: null,
    });
    expect(emails.recipientsAt(guardian, until + 3600)).toEqual({
      version: 2,
      current: SECOND,
      previous: null,
    });
  });

  test("after a second change inside the seven days: the first address is told until seven days from the second change", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    emails.record(guardian, THIRD, T + 200);
    expect(emails.recipientsAt(guardian, T + 100 + SEVEN_DAYS)).toEqual({
      version: 3,
      current: THIRD,
      previous: FIRST,
    });
    expect(emails.recipientsAt(guardian, T + 200 + SEVEN_DAYS)).toEqual({
      version: 3,
      current: THIRD,
      previous: null,
    });
  });

  test("an address changed back to the previous one is told once, not twice", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    const { row } = emails.record(guardian, FIRST, T + 200);
    expect(row.version).toBe(3);
    expect(row.previousEmail).toBe(FIRST);
    expect(emails.recipientsAt(guardian, T + 300)).toEqual({
      version: 3,
      current: FIRST,
      previous: null,
    });
  });
});

describe("clearExpiredPrevious: a previous address is kept for its seven days only", () => {
  test("an expired pair is cleared and a live one (one second left) is not; the address, its version and its time stay", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    emails.record(other, FIRST, T);
    emails.record(other, THIRD, T + 101);
    // At this second the guardian's pair has expired (its time is not after it); the other's has
    // one second left.
    const at = T + 100 + SEVEN_DAYS;
    expect(emails.recipientsAt(guardian, at)?.previous).toBeNull();
    expect(emails.recipientsAt(other, at)?.previous).toBe(FIRST);
    expect(emails.clearExpiredPrevious(at, 50)).toBe(1);
    expect(emails.find(guardian)).toEqual({
      tenantId: guardian.toLowerCase(),
      email: SECOND,
      version: 2,
      recordedAt: T + 100,
      previousEmail: null,
      previousUntil: null,
    });
    expect(emails.find(other)).toEqual({
      tenantId: other.toLowerCase(),
      email: THIRD,
      version: 2,
      recordedAt: T + 101,
      previousEmail: FIRST,
      previousUntil: T + 101 + SEVEN_DAYS,
    });
    // Nothing the recipients read changed: the guardian's previous address was told no more.
    expect(emails.recipientsAt(guardian, at)).toEqual({
      version: 2,
      current: SECOND,
      previous: null,
    });
    // Run again at the same second, it clears nothing; a second later, the other's pair.
    expect(emails.clearExpiredPrevious(at, 50)).toBe(0);
    expect(emails.clearExpiredPrevious(at + 1, 50)).toBe(1);
    expect(emails.find(other)?.previousEmail).toBeNull();
  });

  test("a row never changed, or with no expired pair, is left as it is; at most `limit` pairs are cleared a run", () => {
    emails.record(guardian, FIRST, T);
    expect(emails.clearExpiredPrevious(T + 10 * SEVEN_DAYS, 50)).toBe(0);
    expect(emails.find(guardian)?.version).toBe(1);
    const wallets = [
      "0x0000000000000000000000000000000000000001",
      "0x0000000000000000000000000000000000000002",
      "0x0000000000000000000000000000000000000003",
    ];
    for (const wallet of wallets) {
      emails.record(wallet, FIRST, T);
      emails.record(wallet, SECOND, T + 1);
    }
    const later = T + 1 + SEVEN_DAYS;
    expect(emails.clearExpiredPrevious(later, 2)).toBe(2);
    expect(emails.clearExpiredPrevious(later, 2)).toBe(1);
    expect(emails.clearExpiredPrevious(later, 2)).toBe(0);
    for (const wallet of wallets)
      expect(emails.find(wallet)).toMatchObject({
        email: SECOND,
        version: 2,
        recordedAt: T + 1,
        previousEmail: null,
        previousUntil: null,
      });
  });

  test("a change after a clear moves the version by one, and the address it replaces is the previous one", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    const at = T + 100 + SEVEN_DAYS + 50;
    emails.clearExpiredPrevious(at, 50);
    const { row, written } = emails.record(guardian, THIRD, at + 10);
    expect(written).toBe(true);
    expect(row).toEqual({
      tenantId: guardian.toLowerCase(),
      email: THIRD,
      version: 3,
      recordedAt: at + 10,
      previousEmail: SECOND,
      previousUntil: at + 10 + SEVEN_DAYS,
    });
    expect(emails.find(guardian)).toEqual(row);
  });

  test("a value no clear may take throws before anything is written", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 1);
    for (const [at, limit] of [
      [0, 50],
      [T * 1000, 50],
      [T + SEVEN_DAYS + 1, 0],
      [T + SEVEN_DAYS + 1, 1.5],
    ] as const)
      expect(() => emails.clearExpiredPrevious(at, limit), `${at} ${limit}`).toThrow(
        LegalBodyInputError,
      );
    expect(emails.find(guardian)?.previousEmail).toBe(FIRST);
  });
});

describe("what the database itself refuses", () => {
  test("no deletion: the version would start again at 1, and a notice's key carries it", () => {
    emails.record(guardian, FIRST, T);
    expect(() => db.prepare("DELETE FROM guardian_emails").run()).toThrow(/never deleted/);
    expect(rows()).toHaveLength(1);
  });

  test("no change that does not move the version by exactly one, nor one of another Guardian", () => {
    emails.record(guardian, FIRST, T);
    const update = (set: string) => () => db.prepare(`UPDATE guardian_emails SET ${set}`).run();
    expect(update("email = 'x@example.test'")).toThrow(/version by one/);
    expect(update("email = 'x@example.test', version = 3")).toThrow(/version by one/);
    expect(update("email = 'x@example.test', version = 0")).toThrow();
    expect(update(`tenant_id = '${other.toLowerCase()}', version = 2`)).toThrow(/version by one/);
    expect(emails.find(guardian)?.email).toBe(FIRST);
  });

  test("a clear only drops the previous address: dropping it while changing anything else, or with nothing to drop, is refused", () => {
    emails.record(guardian, FIRST, T);
    const update = (set: string) => () => db.prepare(`UPDATE guardian_emails SET ${set}`).run();
    // A row with no previous address has nothing to drop.
    expect(update("previous_email = NULL, previous_until = NULL")).toThrow(/version by one/);
    emails.record(guardian, SECOND, T + 100);
    const drop = "previous_email = NULL, previous_until = NULL";
    expect(update(`${drop}, email = 'x@example.test'`)).toThrow(/version by one/);
    expect(update(`${drop}, recorded_at = recorded_at + 1`)).toThrow(/version by one/);
    expect(update(`${drop}, tenant_id = '${other.toLowerCase()}'`)).toThrow(/version by one/);
    // Half a pair: the trigger refuses it first (neither a change nor a clear), before the table's
    // CHECK would.
    expect(update("previous_email = NULL")).toThrow();
    // Keeping the pair while changing anything is still a change that must move the version.
    expect(update("recorded_at = recorded_at + 1")).toThrow(/version by one/);
    expect(update(`previous_email = '${THIRD}'`)).toThrow(/version by one/);
    expect(emails.find(guardian)).toMatchObject({
      email: SECOND,
      version: 2,
      recordedAt: T + 100,
      previousEmail: FIRST,
    });
    // Dropping the pair alone, the database takes (the time is the repository's condition).
    expect(update(drop)()).toMatchObject({ changes: 1 });
    expect(emails.find(guardian)).toMatchObject({
      email: SECOND,
      version: 2,
      recordedAt: T + 100,
      previousEmail: null,
      previousUntil: null,
    });
  });

  test("no second row for a Guardian, a REPLACE included, and no first row past version 1 or with a previous address", () => {
    emails.record(guardian, FIRST, T);
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO guardian_emails (tenant_id, email, version, recorded_at)
           VALUES (?, 'x@example.test', 1, ?)`,
        )
        .run(guardian.toLowerCase(), T + 1),
    ).toThrow(/first recording/);
    const insert = (version: number, previous: string | null) => () =>
      db
        .prepare(
          `INSERT INTO guardian_emails
             (tenant_id, email, version, recorded_at, previous_email, previous_until)
           VALUES (?, 'x@example.test', ?, ?, ?, ?)`,
        )
        .run(other.toLowerCase(), version, T, previous, previous === null ? null : T + 1);
    expect(insert(2, null)).toThrow(/first recording/);
    expect(insert(1, FIRST)).toThrow(/first recording/);
    expect(emails.find(guardian)?.email).toBe(FIRST);
    expect(emails.find(other)).toBeUndefined();
  });

  test("an address of fewer than 3 or more than 254 characters, and a previous address without its time", () => {
    const insert = (email: string, previous: string | null, until: number | null) => () =>
      db
        .prepare(
          `INSERT INTO guardian_emails
             (tenant_id, email, version, recorded_at, previous_email, previous_until)
           VALUES (?, ?, 1, ?, ?, ?)`,
        )
        .run(other.toLowerCase(), email, T, previous, until);
    expect(insert("a@", null, null)).toThrow(/CHECK/);
    expect(insert(`${"a".repeat(243)}@example.test`, null, null)).toThrow(/CHECK/);
    expect(rows()).toEqual([]);
  });
});

describe("migrate", () => {
  test("run again, it leaves the table, its triggers and its rows as they were", () => {
    emails.record(guardian, FIRST, T);
    emails.record(guardian, SECOND, T + 100);
    const state = () => ({
      schema: db
        .prepare(
          `SELECT type, name, sql FROM sqlite_master
            WHERE tbl_name = 'guardian_emails' AND sql IS NOT NULL ORDER BY type, name`,
        )
        .all(),
      rows: rows(),
    });
    const before = state();
    expect(before.schema.map((o) => (o as { name: string }).name)).toEqual([
      "guardian_emails",
      "trg_guardian_emails_first_recording",
      "trg_guardian_emails_next_version",
      "trg_guardian_emails_no_delete",
    ]);
    migrate(db);
    migrate(db);
    expect(state()).toEqual(before);
    expect(emails.recipientsAt(guardian, T + 101)).toEqual({
      version: 2,
      current: SECOND,
      previous: FIRST,
    });
  });
});
