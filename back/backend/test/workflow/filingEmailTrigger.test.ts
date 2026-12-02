/**
 * The filing email's trigger in the processor (`FormationAdvanceDeps.onFilingFacts`): asked once
 * a pass of the filing step wrote something (doola's filing confirmed, or a later read filling a
 * fact in), never on a pass that learned nothing, and never able to stop the step. The queue
 * itself decides whether an email is due (test/email/filingEmail.test.ts); the last test runs the
 * two together on a production company.
 *
 * Every name, number and address is an invention.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test } from "vitest";
import { queueFilingEmail } from "../../src/email/filingEmail";
import { SqliteEmailOutbox } from "../../src/email/outbox";
import { companyNameOptions } from "../../src/formation/intake";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteDocumentIndexRepository } from "../../src/persistence/documentIndexRepository";
import { SqliteDoolaEventRepository } from "../../src/persistence/doolaEventRepository";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import type { FormationPartyRecord } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { type FormationEventDeps, advanceFormation } from "../../src/workflow/formationProcessor";
import {
  COMPANY_ID,
  COMPANY_KEY,
  CUSTOMER_ID,
  type FakeDoola,
  MemoryDocumentStore,
  fakeDoola,
  listItem,
  seedCompany,
} from "../helpers/formationFakes";

const NOW = Date.parse("2027-01-12T12:00:00Z");

let db: Database.Database;
let repo: SqliteEntityRepository;
let companies: SqliteCompanyRepository;
let requests: SqliteFormationRepository;
let doola: FakeDoola;
let asked: string[];

function deps(over: Partial<FormationEventDeps> = {}): FormationEventDeps {
  return {
    repo,
    companies,
    requests,
    documents: new SqliteDocumentIndexRepository(db),
    docStore: new MemoryDocumentStore(),
    events: new SqliteDoolaEventRepository(db),
    doola: doola.api,
    environment: "sandbox",
    fetchImpl: doola.fetchImpl,
    lookupImpl: doola.lookupImpl,
    now: () => NOW,
    onFilingFacts: (companyId) => {
      asked.push(companyId);
    },
    ...over,
  };
}

/** A company for a legal body, its `create_provider` confirmed, waiting on its filing. */
function seedLegalBodyCompany(environment: "sandbox" | "production" = "sandbox") {
  seedCompany(companies, {
    purposeKind: "legal_body",
    environment,
    nameOptions: companyNameOptions("Formation Agent LLC", "Formation Agent Two LLC"),
  });
  requests.claimAllSteps(COMPANY_KEY);
  requests.transition(COMPANY_KEY, "create_provider", "pending", "confirmed", {
    providerRef: COMPANY_ID,
    detail: JSON.stringify({ companyId: COMPANY_ID }),
  });
}

/** doola: filed, its list naming the company `name` (no name when undefined). */
function filedAs(name: string | undefined) {
  doola.state.company = {
    doolaCompanyId: COMPANY_ID,
    doolaCustomerId: CUSTOMER_ID,
    formationFilingDate: "2027-01-11",
    formationFilingNumber: "2027-000123456",
  };
  doola.state.listed = [listItem(name)];
}

const stateOf = (step: string) =>
  requests.stepsOf(COMPANY_KEY).find((s) => s.step === step)?.state ?? "(missing)";

async function opsLinesOf(fn: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (l: string) => lines.push(l);
  try {
    await fn();
  } finally {
    console.log = orig;
  }
  return lines.map((l) => JSON.parse(l));
}

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteEntityRepository(db);
  companies = new SqliteCompanyRepository(db);
  requests = new SqliteFormationRepository(db);
  doola = fakeDoola();
  asked = [];
});
afterEach(() => db.close());

test("the filing confirmed: asked once, after the facts are written", async () => {
  seedLegalBodyCompany();
  filedAs("Formation Agent");
  let factsWhenAsked: unknown;
  await advanceFormation(
    deps({
      onFilingFacts: (companyId) => {
        asked.push(companyId);
        // Outside the step's transaction: the queue's write is its own.
        expect(db.inTransaction).toBe(false);
        factsWhenAsked = companies.find(companyId)?.legalNameFiled;
      },
    }),
    COMPANY_KEY,
  );
  expect(stateOf("await_filing")).toBe("confirmed");
  expect(asked).toEqual([COMPANY_KEY]);
  // Asked after the transaction: the name it is asked about is there to read.
  expect(factsWhenAsked).toBe("Formation Agent LLC");
});

test("a pass that learns nothing new does not ask; the pass that fills the name in asks again", async () => {
  seedLegalBodyCompany();
  filedAs(undefined);
  await advanceFormation(deps(), COMPANY_KEY);
  expect(asked).toEqual([COMPANY_KEY]);

  // Still no name: nothing was written, nothing is asked.
  await advanceFormation(deps(), COMPANY_KEY);
  expect(asked).toEqual([COMPANY_KEY]);

  filedAs("Formation Agent");
  await advanceFormation(deps(), COMPANY_KEY);
  expect(companies.find(COMPANY_KEY)?.legalNameFiled).toBe("Formation Agent LLC");
  expect(asked).toEqual([COMPANY_KEY, COMPANY_KEY]);
});

test("not filed yet: not asked", async () => {
  seedLegalBodyCompany();
  doola.state.company = { doolaCompanyId: COMPANY_ID, doolaCustomerId: CUSTOMER_ID };
  await advanceFormation(deps(), COMPANY_KEY);
  expect(stateOf("await_filing")).not.toBe("confirmed");
  expect(asked).toEqual([]);
});

test("a hook that throws never stops the step: the filing confirms, and one error line names the company", async () => {
  seedLegalBodyCompany();
  filedAs("Formation Agent");
  const lines = await opsLinesOf(() =>
    advanceFormation(
      deps({
        onFilingFacts: () => {
          throw new Error("outbox unavailable");
        },
      }),
      COMPANY_KEY,
    ),
  );
  expect(stateOf("await_filing")).toBe("confirmed");
  expect(companies.find(COMPANY_KEY)?.legalNameFiled).toBe("Formation Agent LLC");
  expect(lines.filter((l) => l.opslog === "filing_email_enqueue_failed")).toEqual([
    expect.objectContaining({ level: "error", companyId: COMPANY_KEY }),
  ]);
});

test("wired to the queue, on a production company: one filing email, however many passes", async () => {
  seedLegalBodyCompany("production");
  filedAs("Formation Agent");
  const outbox = new SqliteEmailOutbox(db);
  const party = {
    companyId: COMPANY_KEY,
    legalFirstName: "Avery",
    email: "guardian.one@example.com",
    deletedAt: null,
  } as FormationPartyRecord;
  const emailDeps = {
    outbox,
    companies,
    parties: { findByCompanyId: (id: string) => (id === COMPANY_KEY ? party : undefined) },
    publicAppUrl: "https://www.example.com",
    postalAddress: "1 Example Street, Suite 100, Dover, DE 19901, USA",
  };
  const wired = deps({
    environment: "production",
    onFilingFacts: (companyId) => {
      queueFilingEmail(emailDeps, companyId);
    },
  });
  await opsLinesOf(() => advanceFormation(wired, COMPANY_KEY));
  await opsLinesOf(() => advanceFormation(wired, COMPANY_KEY));
  const rows = db
    .prepare("SELECT kind, idempotency_key, to_address FROM email_outbox")
    .all() as Record<string, unknown>[];
  expect(rows).toEqual([
    {
      kind: "filing_landed",
      idempotency_key: `filing_landed:${COMPANY_KEY}`,
      to_address: "guardian.one@example.com",
    },
  ]);
});

test("main.ts hands the processor the filing email's queue, over the one email system it built", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  const emailAt = main.indexOf("const email = buildEmailDeps(db, cfg);");
  const depsAt = main.indexOf("const formationDeps = doolaApi && {");
  expect(emailAt).toBeGreaterThan(-1);
  // The email system exists before the processor's deps name it.
  expect(emailAt).toBeLessThan(depsAt);
  const deps = main.slice(depsAt, main.indexOf("\n  };", depsAt));
  expect(deps).toContain("onFilingFacts: (companyId: string) => {");
  expect(deps).toContain("queueFilingEmail(filingEmail, companyId);");
  expect(main).toContain(
    "const filingEmail = filingEmailDepsOf(email, companies, formationParties);",
  );
});
