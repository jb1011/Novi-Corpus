/**
 * The filing email's queue (`queueFilingEmail`, src/email/filingEmail.ts): once a formed company
 * for a legal body carries the State's name, number and day, its guardian's email is queued,
 * once per company, whatever writer landed the facts and however often it is asked. It never
 * throws: a filing is never held up by its email.
 *
 * Every address is on example.com; every name and number is an invention.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type FilingEmailDeps, queueFilingEmail } from "../../src/email/filingEmail";
import { type EmailOutbox, SqliteEmailOutbox } from "../../src/email/outbox";
import { FILING_LANDED_SUBJECT } from "../../src/email/templates/filingLanded";
import type { CompanyRecord } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import type { FormationPartyRecord } from "../../src/persistence/formationPartyRepository";

const ADDRESS = "guardian.one@example.com";
const FILED_AT = Date.UTC(2027, 0, 12) / 1000;

/** A production company for a legal body, filed: the State's three facts set. */
const FILED: Partial<CompanyRecord> = {
  companyId: "co_1",
  purposeKind: "legal_body",
  environment: "production",
  provider: "doola",
  legalNameFiled: "Example Holdings LLC",
  filingNumber: "2027-000123456",
  filedAt: FILED_AT,
};
const PARTY: Partial<FormationPartyRecord> = {
  companyId: "co_1",
  legalFirstName: "Avery",
  legalLastName: "Example",
  email: ADDRESS,
  deletedAt: null,
};

let db: Database.Database;
let outbox: SqliteEmailOutbox;
let company: Partial<CompanyRecord> | undefined;
let party: Partial<FormationPartyRecord> | undefined;
let printed: string[];

const deps = (o: EmailOutbox = outbox): FilingEmailDeps => ({
  outbox: o,
  companies: { find: (id) => (id === company?.companyId ? (company as CompanyRecord) : undefined) },
  parties: {
    findByCompanyId: (id) =>
      id === party?.companyId ? (party as FormationPartyRecord) : undefined,
  },
  publicAppUrl: "https://www.example.com",
  postalAddress: "1 Example Street, Suite 100, Dover, DE 19901, USA",
});
const rows = () =>
  db.prepare("SELECT * FROM email_outbox ORDER BY created_at").all() as Record<string, unknown>[];
const ops = () => printed.map((l) => JSON.parse(l) as Record<string, unknown>);

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  outbox = new SqliteEmailOutbox(db);
  company = { ...FILED };
  party = { ...PARTY };
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

describe("queueFilingEmail", () => {
  test("a filed production company for a legal body: one email to its guardian, under the company's key", () => {
    expect(queueFilingEmail(deps(), "co_1")).toEqual({ queued: true, reason: "queued" });
    const [row] = rows();
    expect(rows()).toHaveLength(1);
    expect(row).toMatchObject({
      kind: "filing_landed",
      subject_ref: "co_1",
      idempotency_key: "filing_landed:co_1",
      to_address: ADDRESS,
      subject: FILING_LANDED_SUBJECT,
      status: "pending",
    });
    expect(row?.text).toContain("Example Holdings LLC");
    expect(row?.text).toContain("Hello Avery,");
    expect(row?.text).toContain("https://www.example.com/legal-body");
    expect(ops()).toEqual([
      expect.objectContaining({ opslog: "filing_email_queued", companyId: "co_1" }),
    ]);
    // No line carries the address or the name.
    for (const line of printed) {
      expect(line).not.toContain(ADDRESS);
      expect(line).not.toContain("Avery");
    }
  });

  test("asked again, by any writer: nothing more is queued, and it says so", () => {
    queueFilingEmail(deps(), "co_1");
    printed = [];
    expect(queueFilingEmail(deps(), "co_1")).toEqual({ queued: false, reason: "already_queued" });
    expect(rows()).toHaveLength(1);
    expect(printed).toEqual([]);
  });

  test("a sandbox company is never written to: its filing is a demo", () => {
    company = { ...FILED, environment: "sandbox" };
    expect(queueFilingEmail(deps(), "co_1")).toEqual({ queued: false, reason: "sandbox" });
    expect(rows()).toHaveLength(0);
  });

  test("a company for agents has no legal body to finish: no email", () => {
    company = { ...FILED, purposeKind: "agent" };
    expect(queueFilingEmail(deps(), "co_1")).toEqual({
      queued: false,
      reason: "not_a_legal_body",
    });
    expect(rows()).toHaveLength(0);
  });

  test.each([
    ["no filed name (doola's matched none of ours)", { legalNameFiled: null }],
    ["no filing number", { filingNumber: null }],
  ])(
    "%s: not yet (the order door needs both), and the email goes once the fact lands",
    (_what, missing) => {
      company = { ...FILED, ...missing };
      expect(queueFilingEmail(deps(), "co_1")).toEqual({ queued: false, reason: "not_filed_yet" });
      expect(rows()).toHaveLength(0);
      company = { ...FILED };
      expect(queueFilingEmail(deps(), "co_1")).toEqual({ queued: true, reason: "queued" });
      expect(rows()).toHaveLength(1);
    },
  );

  test("no filing day yet: the company can be ordered on its name and number, so the email goes, naming no day", () => {
    company = { ...FILED, filedAt: null };
    expect(queueFilingEmail(deps(), "co_1")).toEqual({ queued: true, reason: "queued" });
    const [row] = rows();
    expect(row?.text).toContain("filed your company, Example Holdings LLC. Its filing number is");
  });

  test("the row takes the address as the check read it: trimmed", () => {
    party = { ...PARTY, email: `  ${ADDRESS}  ` };
    queueFilingEmail(deps(), "co_1");
    expect(rows()[0]?.to_address).toBe(ADDRESS);
  });

  test.each([
    ["no party", undefined],
    ["an erased party", { ...PARTY, deletedAt: "2027-01-12 00:00:00" }],
    ["a party with no address", { ...PARTY, email: "" }],
  ])("%s: no one to write to", (_what, p) => {
    party = p as Partial<FormationPartyRecord> | undefined;
    expect(queueFilingEmail(deps(), "co_1")).toEqual({
      queued: false,
      reason: "no_party_address",
    });
    expect(rows()).toHaveLength(0);
  });

  test("an unknown company: nothing, and no throw", () => {
    expect(queueFilingEmail(deps(), "co_unknown")).toEqual({
      queued: false,
      reason: "no_company",
    });
  });

  test("a deployment without the email system: nothing queued, and no throw", () => {
    expect(queueFilingEmail(undefined, "co_1")).toEqual({
      queued: false,
      reason: "no_email_system",
    });
  });

  test("an outbox that throws: never thrown on, one error line naming the company only", () => {
    const broken = {
      ...outbox,
      enqueue: () => {
        throw new Error(`disk full while writing ${ADDRESS}`);
      },
    } as unknown as EmailOutbox;
    expect(queueFilingEmail(deps(broken), "co_1")).toEqual({ queued: false, reason: "failed" });
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "filing_email_enqueue_failed",
        level: "error",
        companyId: "co_1",
      }),
    ]);
    for (const line of printed) expect(line).not.toContain(ADDRESS);
  });
});
