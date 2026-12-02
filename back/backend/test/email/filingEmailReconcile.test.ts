/**
 * The filing email's reconcile (`reconcileFilingEmails`, src/email/filingEmail.ts), the hourly job
 * `filing_email_reconcile`: a production company for a legal body that holds its filed name and
 * number, created within the last 30 days, with no filing email queued, is asked of the queue
 * again. 30 days is the outbox's keep of a failed row: a failed email deleted after it belongs to
 * a company older than the window, so it is never queued a second time. So a
 * process killed between a filing's write and its email, or a queue that failed, is caught up
 * within the hour, and a company with no address to write to is said out loud each hour.
 *
 * Every name, number and address is an invention.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadConfig } from "../../src/config/env";
import {
  filingEmailDepsOf,
  queueFilingEmail,
  reconcileFilingEmails,
} from "../../src/email/filingEmail";
import { SqliteEmailOutbox, buildEmailDeps } from "../../src/email/outbox";
import { ConsoleEmailSender } from "../../src/email/sender";
import { syntheticFormationParty } from "../../src/formation";
import { companyNameOptions } from "../../src/formation/intake";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { buildScheduledJobs } from "../../src/scheduler/jobs";
import { sqliteUtcTimestamp } from "../../src/util/sqliteTime";
import { ANVIL_ACCOUNT_2 } from "../helpers/customerCompanyFixtures";
import { seedCompany } from "../helpers/formationFakes";

const NOW = Date.UTC(2027, 0, 20, 12);
const DAY = 86_400_000;
const CONFIG = {
  PLATFORM_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  ARC_TESTNET_RPC_URL: "http://localhost:8545",
  PUBLIC_APP_URL: "https://www.example.com",
  EMAIL_FROM: "Novi Corpus <hello@example.com>",
  EMAIL_POSTAL_ADDRESS: "1 Example Street, Suite 100, Dover, DE 19901, USA",
};

let db: Database.Database;
let companies: SqliteCompanyRepository;
let parties: SqliteFormationPartyRepository;
let printed: string[];
let n = 0;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  companies = new SqliteCompanyRepository(db);
  parties = new SqliteFormationPartyRepository(db);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const deps = () => {
  const email = buildEmailDeps(db, loadConfig(CONFIG));
  const d = filingEmailDepsOf(email, companies, parties);
  if (d === undefined) throw new Error("expected the email system");
  return d;
};

/** A company, filed (name and number) unless told otherwise, created `ageDays` before NOW. */
function company(
  over: {
    environment?: "sandbox" | "production";
    purposeKind?: "agent" | "legal_body";
    filed?: boolean;
    party?: boolean;
    ageDays?: number;
  } = {},
): string {
  const companyId = seedCompany(companies, {
    companyId: `co-${++n}`,
    tenantId: ANVIL_ACCOUNT_2.address,
    environment: over.environment ?? "production",
    purposeKind: over.purposeKind ?? "legal_body",
    nameOptions: companyNameOptions("Lantern Works"),
  });
  db.prepare("UPDATE companies SET created_at = ? WHERE company_id = ?").run(
    sqliteUtcTimestamp(NOW - (over.ageDays ?? 3) * DAY),
    companyId,
  );
  if (over.filed !== false)
    companies.recordFilingFacts(companyId, {
      legalNameFiled: "Lantern Works LLC",
      filingNumber: `2027-00000${n}`,
    });
  if (over.party !== false) {
    const partyId = parties.create({
      tenantId: ANVIL_ACCOUNT_2.address,
      ...syntheticFormationParty(`party-${n}`),
      synthetic: true,
    });
    parties.bindToCompany(partyId, companyId, ANVIL_ACCOUNT_2.address);
  }
  return companyId;
}
const keys = () =>
  (
    db.prepare("SELECT idempotency_key FROM email_outbox ORDER BY idempotency_key").all() as {
      idempotency_key: string;
    }[]
  ).map((r) => r.idempotency_key);
const ops = () =>
  printed.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => "opslog" in l);

describe("reconcileFilingEmails", () => {
  test("queues the missed one, and only for a production company for a legal body, filed, recent, with none queued", () => {
    const missed = company();
    const already = company();
    queueFilingEmail(deps(), already);
    company({ environment: "sandbox" });
    company({ purposeKind: "agent" });
    company({ filed: false });
    company({ ageDays: 31 });
    printed = [];

    expect(reconcileFilingEmails(db, deps(), NOW)).toEqual({
      asked: 1,
      queued: 1,
      noAddress: 0,
      failed: 0,
    });
    expect(keys()).toEqual([`filing_landed:${already}`, `filing_landed:${missed}`].sort());
    expect(ops()).toContainEqual(
      expect.objectContaining({ opslog: "filing_email_queued", companyId: missed }),
    );
    // Asked again: nothing left to ask.
    expect(reconcileFilingEmails(db, deps(), NOW)).toEqual({
      asked: 0,
      queued: 0,
      noAddress: 0,
      failed: 0,
    });
  });

  test("a filed company with no address to write to: a warning each pass, naming the company only", () => {
    const silent = company({ party: false });
    expect(reconcileFilingEmails(db, deps(), NOW)).toMatchObject({ asked: 1, noAddress: 1 });
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "filing_email_not_queued",
        level: "warn",
        companyId: silent,
        reason: "no_party_address",
      }),
    ]);
    expect(keys()).toEqual([]);
  });

  test("is the scheduler's hourly job filing_email_reconcile wherever the email system is", () => {
    const jobs = buildScheduledJobs(db, loadConfig(CONFIG));
    const job = jobs.find((j) => j.name === "filing_email_reconcile");
    expect(job).toMatchObject({ everyMs: 60 * 60 * 1000, quiet: true });
    const missed = company();
    return Promise.resolve(job?.run(NOW, new AbortController().signal)).then((counts) => {
      expect(counts).toMatchObject({ asked: 1, queued: 1 });
      expect(keys()).toEqual([`filing_landed:${missed}`]);
    });
  });

  test("a filing email that failed and was deleted 30 days later is never queued again", async () => {
    // Created and filed at NOW; its email fails at once.
    const companyId = company({ ageDays: 0 });
    reconcileFilingEmails(db, deps(), NOW);
    db.prepare(
      `UPDATE email_outbox SET status = 'failed', next_attempt_at = NULL, to_address = NULL,
         failed_at = ? WHERE idempotency_key = ?`,
    ).run(NOW, `filing_landed:${companyId}`);
    // 30 days on: the delivery run deletes it, and the reconcile no longer looks at the company.
    const later = NOW + 30 * DAY;
    await new SqliteEmailOutbox(db, { now: () => later }).deliverDue(
      new ConsoleEmailSender({ showBody: false }),
      later,
    );
    expect(keys()).toEqual([]);
    expect(reconcileFilingEmails(db, deps(), later)).toMatchObject({ asked: 0, queued: 0 });
    expect(keys()).toEqual([]);
  });
});
