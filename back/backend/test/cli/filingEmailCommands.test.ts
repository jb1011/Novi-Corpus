/**
 * The filing email from the operator's two commands that land a filing's facts by hand:
 * `formation:record-filed` (a filing doola did outside its API) and `company:filed-name` (the
 * name doola's report matched none of ours). Each asks the filing email's queue after its write
 * (`queueFilingEmail`) and says in its output what the queue answered; the dry runs ask nothing.
 *
 * The commands open the database through the configuration, so each test works in a temporary
 * data directory. Every name and number is an invention; the keys are anvil's test accounts.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import type { Address } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildCli } from "../../src/cli/index";
import { syntheticFormationParty } from "../../src/formation";
import { companyNameOptions } from "../../src/formation/intake";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { ANVIL_ACCOUNT_2 } from "../helpers/customerCompanyFixtures";
import { seedCompany } from "../helpers/formationFakes";

const tenant: Address = ANVIL_ACCOUNT_2.address;
const OPERATOR = "ops.example";
const CREATED_AT = "2026-10-30 09:00:00";
const EMAIL_ENV = {
  PUBLIC_APP_URL: "https://www.example.com",
  EMAIL_FROM: "Novi Corpus <hello@example.com>",
  EMAIL_POSTAL_ADDRESS: "1 Example Street, Suite 100, Dover, DE 19901, USA",
};

let dir: string;
let db: Database.Database;
let companies: SqliteCompanyRepository;
let parties: SqliteFormationPartyRepository;
let printed: string[];
let n = 0;
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "filing-email-"));
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  Object.assign(process.env, EMAIL_ENV);
  db = openDatabase(join(dir, "legalbody.db"));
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
  process.env = { ...savedEnv };
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A paid company Novi forms through doola for a legal body, its party bound, nothing filed. */
function paidCompany(environment: "sandbox" | "production" = "production"): string {
  const companyId = seedCompany(companies, {
    companyId: `paid-${++n}`,
    tenantId: tenant,
    status: "ready",
    provider: "doola",
    environment,
    purposeKind: "legal_body",
    nameOptions: companyNameOptions("Lantern Works", "Lantern Works Two"),
    businessPurpose: "Software services.",
  });
  db.prepare("UPDATE companies SET created_at = ? WHERE company_id = ?").run(CREATED_AT, companyId);
  const partyId = parties.create({
    tenantId: tenant,
    ...syntheticFormationParty(`party-${n}`),
    synthetic: true,
  });
  expect(parties.bindToCompany(partyId, companyId, tenant)).toBe(true);
  return companyId;
}

const isOpsLine = (line: string): boolean => {
  try {
    const parsed = JSON.parse(line) as unknown;
    return typeof parsed === "object" && parsed !== null && "opslog" in parsed;
  } catch {
    return false;
  }
};

async function run(
  args: string[],
): Promise<{ output: Record<string, unknown>; ops: Record<string, unknown>[] }> {
  const from = printed.length;
  await buildCli(() => {
    throw new Error("this command must not build a chain context");
  }).parseAsync(["node", "cli", ...args]);
  const lines = printed.slice(from);
  const outputs = lines.filter((line) => !isOpsLine(line));
  expect(outputs).toHaveLength(1);
  return {
    output: JSON.parse(outputs[0] as string) as Record<string, unknown>,
    ops: lines.filter(isOpsLine).map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

const recordFiled = (companyId: string, more: string[] = ["--yes"]) => {
  const articles = join(dir, `articles-${++n}.pdf`);
  writeFileSync(articles, Buffer.from(`%PDF-1.7\n% ${n}\n%%EOF\n`, "latin1"));
  return run([
    "formation:record-filed",
    companyId,
    "--filing-number",
    "2026-000451207",
    "--filed-at",
    "2026-11-02",
    "--legal-name",
    "Lantern Works LLC",
    "--articles",
    articles,
    "--operator",
    OPERATOR,
    ...more,
  ]);
};
const filingRows = () =>
  db
    .prepare("SELECT idempotency_key, to_address FROM email_outbox WHERE kind = 'filing_landed'")
    .all() as { idempotency_key: string; to_address: string }[];

describe("formation:record-filed", () => {
  test("on a production company, the record queues the filing email to its guardian, and says so", async () => {
    const companyId = paidCompany();
    const address = parties.findByCompanyId(companyId)?.email;
    const { output, ops } = await recordFiled(companyId);
    expect(output).toMatchObject({ recorded: true, filingEmail: "queued" });
    expect(filingRows()).toEqual([
      { idempotency_key: `filing_landed:${companyId}`, to_address: address },
    ]);
    expect(ops.map((o) => o.opslog)).toContain("filing_email_queued");
  });

  test("a sandbox company gets no email, and the output says why", async () => {
    const companyId = paidCompany("sandbox");
    const { output } = await recordFiled(companyId);
    expect(output).toMatchObject({ recorded: true, filingEmail: "sandbox" });
    expect(filingRows()).toEqual([]);
  });

  test("a deployment with no email system records the filing all the same, and says no email was queued", async () => {
    for (const k of Object.keys(EMAIL_ENV)) Reflect.deleteProperty(process.env, k);
    const companyId = paidCompany();
    const { output } = await recordFiled(companyId);
    expect(output).toMatchObject({ recorded: true, filingEmail: "no_email_system" });
    expect(filingRows()).toEqual([]);
  });

  test("the dry run queues nothing and says nothing of the email", async () => {
    const companyId = paidCompany();
    const { output } = await recordFiled(companyId, []);
    expect(output.recorded).toBe(false);
    expect(output).not.toHaveProperty("filingEmail");
    expect(filingRows()).toEqual([]);
  });
});

describe("company:filed-name", () => {
  /** Filed through the API with a name doola's report matched none of ours: number and day, no
   *  name. */
  function filedWithoutName(): string {
    const companyId = paidCompany();
    const requests = new SqliteFormationRepository(db);
    requests.claimAllSteps(companyId);
    expect(
      requests.transition(companyId, "create_provider", "pending", "confirmed", {
        providerRef: "cmp-1",
      }),
    ).toBe(true);
    expect(requests.transition(companyId, "await_filing", "pending", "confirmed", {})).toBe(true);
    expect(
      companies.recordFilingFacts(companyId, {
        filedAt: Date.UTC(2026, 10, 2) / 1000,
        filingNumber: "2026-000451207",
      }),
    ).toBe(true);
    return companyId;
  }
  const filedName = (companyId: string, name: string, more: string[] = []) =>
    run([
      "company:filed-name",
      companyId,
      "--name",
      name,
      "--operator",
      OPERATOR,
      ...more,
      "--yes",
    ]);

  test("the first name set completes the facts: the filing email is queued", async () => {
    const companyId = filedWithoutName();
    const { output } = await filedName(companyId, "Lantern Works LLC");
    expect(output).toMatchObject({ recorded: true, filingEmail: "queued" });
    expect(filingRows()).toHaveLength(1);
  });

  test("a corrected name queues no second email: one filing email per company", async () => {
    const companyId = filedWithoutName();
    await filedName(companyId, "Lantern Works LLC");
    const { output } = await filedName(companyId, "Lantern Works, LLC", ["--replace"]);
    expect(output).toMatchObject({ recorded: true, filingEmail: "already_queued" });
    expect(filingRows()).toHaveLength(1);
  });
});

describe("email:queue-filing, the operator's way to queue a filing email the writers did not", () => {
  /** Filed, all three facts set, and no email queued: as after a failed queue. */
  function filedWithNoEmail(environment: "sandbox" | "production" = "production"): string {
    const companyId = paidCompany(environment);
    expect(
      companies.recordFilingFacts(companyId, {
        filedAt: Date.UTC(2026, 10, 2) / 1000,
        filingNumber: "2026-000451207",
        legalNameFiled: "Lantern Works LLC",
      }),
    ).toBe(true);
    return companyId;
  }
  const queueFiling = (companyId: string, more: string[] = []) =>
    run(["email:queue-filing", companyId, "--operator", OPERATOR, ...more]);

  test("without --yes it says the email is due and queues nothing; with --yes it queues it, and names the operator", async () => {
    const companyId = filedWithNoEmail();
    const dry = await queueFiling(companyId);
    expect(dry.output).toMatchObject({ companyId, queued: false, filingEmail: "due" });
    expect(filingRows()).toEqual([]);

    const { output, ops } = await queueFiling(companyId, ["--yes"]);
    expect(output).toMatchObject({ companyId, queued: true, filingEmail: "queued" });
    expect(filingRows()).toHaveLength(1);
    expect(ops).toContainEqual(
      expect.objectContaining({
        opslog: "filing_email_queued_by_operator",
        companyId,
        operator: OPERATOR,
      }),
    );
  });

  test("an email already queued is never queued again, in the dry run or the write", async () => {
    const companyId = filedWithNoEmail();
    await queueFiling(companyId, ["--yes"]);
    expect((await queueFiling(companyId)).output).toMatchObject({
      queued: false,
      filingEmail: "already_queued",
    });
    expect((await queueFiling(companyId, ["--yes"])).output).toMatchObject({
      queued: false,
      filingEmail: "already_queued",
    });
    expect(filingRows()).toHaveLength(1);
  });

  test("a company no email is due for: it says why, and queues nothing", async () => {
    const companyId = filedWithNoEmail("sandbox");
    expect((await queueFiling(companyId, ["--yes"])).output).toMatchObject({
      queued: false,
      filingEmail: "sandbox",
    });
    expect(filingRows()).toEqual([]);
  });

  test("a deployment without the email system refuses", async () => {
    for (const k of Object.keys(EMAIL_ENV)) Reflect.deleteProperty(process.env, k);
    const companyId = filedWithNoEmail();
    await expect(
      buildCli(() => {
        throw new Error("no chain");
      }).parseAsync(["node", "cli", "email:queue-filing", companyId, "--operator", OPERATOR]),
    ).rejects.toThrow("email is not configured on this deployment (PUBLIC_APP_URL)");
  });
});

describe("email:queue-filing's operator and output", () => {
  test("the reserved name is refused, and a queued email names the sender", async () => {
    const companyId = paidCompany();
    companies.recordFilingFacts(companyId, {
      legalNameFiled: "Lantern Works LLC",
      filingNumber: "2026-000451207",
    });
    await expect(
      buildCli(() => {
        throw new Error("no chain");
      }).parseAsync([
        "node",
        "cli",
        "email:queue-filing",
        companyId,
        "--operator",
        "system",
        "--yes",
      ]),
    ).rejects.toThrow(/system/);
    const { output } = await run([
      "email:queue-filing",
      companyId,
      "--operator",
      OPERATOR,
      "--yes",
    ]);
    expect(output).toMatchObject({
      queued: true,
      sender: "console",
      next: "the console sender writes one ops line and sends nothing: no email leaves this box. email:list --kind filing_landed shows its state",
    });
  });
});
