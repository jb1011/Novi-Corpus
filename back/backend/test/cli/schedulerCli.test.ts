/**
 * The scheduler's operator commands, `scheduler:list` and `scheduler:run <name> --yes`, and the
 * job list they share with the API process (`buildScheduledJobs`).
 *
 * Each command opens the database through the configuration, so every test works in a temporary
 * data directory and writes its rows through its own connection over the same file. With
 * ARC_NETWORK unset the deployment is a sandbox. No fixture holds a readable name: the names are
 * ciphertext bytes, and the tenant is one of anvil's published test accounts.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildCli } from "../../src/cli/index";
import { loadConfig } from "../../src/config/env";
import type { IdentityRowStatus } from "../../src/identity/types";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  type EncryptedName,
  type NewGuardianIdentityCheck,
  type NewIdentityEvent,
  SqliteIdentityRepository,
} from "../../src/persistence/identityRepository";
import { SqliteScheduledJobRunRepository } from "../../src/persistence/scheduledJobRunRepository";
import { buildScheduledJobs } from "../../src/scheduler/jobs";
import { ANVIL_ACCOUNT_2 } from "../helpers/customerCompanyFixtures";
import { SCREENING_PRODUCTION_ENV } from "../helpers/prodEnv";

const DAY = 86_400_000;
const PII_KEY = Buffer.alloc(32, 7).toString("base64");
const guardian = ANVIL_ACCOUNT_2.address;

let dir: string;
let db: Database.Database;
let repo: SqliteIdentityRepository;
/** Every line written to standard output, the commands' and the ops lines alike. */
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "scheduler-cli-"));
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  // The identity sweep is registered only where the names can be held: with the PII key. A box
  // whose doola block is in sandbox refuses the key, so this deployment has no doola block.
  process.env.FORMATION_PII_KEY = PII_KEY;
  // Required with the PII key: the identity record's duplicate check uses it.
  process.env.IDENTITY_NAME_HMAC_KEY = Buffer.alloc(32, 5).toString("hex");
  for (const name of [
    "ARC_NETWORK",
    "DOOLA_API_KEY",
    "DOOLA_WEBHOOK_SECRET",
    "DOOLA_ENVIRONMENT",
    "FORMATION_PII_KEY_PREVIOUS",
    "IDENTITY_UNUSED_RETENTION_DAYS",
    "IDENTITY_FAILED_RETENTION_DAYS",
    "IDENTITY_SYNC_EVERY_MS",
    "STRIPE_IDENTITY_KEY",
    "STRIPE_IDENTITY_FLOW_ID",
    "STRIPE_IDENTITY_WEBHOOK_SECRET",
    "STRIPE_IDENTITY_WEBHOOK_SECRET_PREVIOUS",
    "WEB_ORIGIN",
  ])
    Reflect.deleteProperty(process.env, name);
  db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  repo = new SqliteIdentityRepository(db);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env = { ...savedEnv };
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────

/** Ciphertext and IV bytes only: no fixture here holds a readable name. */
const sealed = (byte: number): EncryptedName => ({
  ciphertext: Buffer.alloc(24, byte),
  iv: Buffer.alloc(12, byte),
});

function row(
  status: IdentityRowStatus,
  over: Partial<NewGuardianIdentityCheck> = {},
): NewGuardianIdentityCheck {
  const now = Date.now();
  return {
    nullifier: "0x5eed0001",
    tenantId: guardian,
    provider: "sandbox",
    providerRef: "ref_1",
    subject: null,
    status,
    supersedesCheckId: null,
    startedAt: now,
    completedAt: now,
    expiresAt: status === "failed" ? null : now + 3 * 365 * DAY,
    names:
      status === "failed" ? null : { first: sealed(1), last: sealed(2), full: null, keyId: "k1" },
    nameHmac: status === "failed" ? null : "a".repeat(64),
    documentCountry: "FRA",
    documentType: "passport",
    documentExpired: false,
    liveness: "passed",
    watchlist: status === "failed" ? null : "hit",
    reviewReasons: status === "needs_review" ? ["watchlist_hit"] : [],
    environment: "sandbox",
    synthetic: true,
    operator: "ops.example",
    operatorOsUser: "ops",
    ...over,
  };
}

const event = (kind: NewIdentityEvent["kind"], over: Partial<NewIdentityEvent> = {}) => ({
  kind,
  at: Date.now(),
  actor: "ops.example",
  actorOsUser: "ops",
  reasonCode: null,
  reason: null,
  ...over,
});

/** A review, then its refusal: the review row is superseded and still holds the names. */
function supersededReview(): number {
  const review = repo.append(row("needs_review"), event("recorded"));
  repo.append(
    row("failed", { supersedesCheckId: review.checkId, liveness: null }),
    event("refused", { reasonCode: "watchlist_confirmed", reason: "confirmed by hand" }),
  );
  return review.checkId;
}

/** The Stripe Identity block, in test mode, as a sandbox box holds it: placeholder keys. */
function withStripe(): void {
  process.env.STRIPE_IDENTITY_KEY = `rk_test_${"x".repeat(24)}`;
  process.env.STRIPE_IDENTITY_WEBHOOK_SECRET = `whsec_${"x".repeat(32)}`;
  process.env.WEB_ORIGIN = "https://testnet.example.com";
}

const API_ONLY =
  "refusing: identity_sessions_sync runs in the API process only, registered there because the Stripe Identity block is configured: it reads the open check sessions back from the provider with the API's provider client and screener, so scheduler:run cannot run it; its runs are in the ops log (job_ran, job_failed)";

const noChain = () => {
  throw new Error("this command must not build a chain context");
};

const isOpsLine = (line: string): boolean => {
  try {
    const parsed = JSON.parse(line) as unknown;
    return typeof parsed === "object" && parsed !== null && "opslog" in parsed;
  } catch {
    return false;
  }
};

async function run<T = Record<string, unknown>>(
  args: string[],
): Promise<{ output: T; ops: Record<string, unknown>[] }> {
  const from = printed.length;
  await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  const lines = printed.slice(from);
  const outputs = lines.filter((line) => !isOpsLine(line));
  expect(outputs).toHaveLength(1);
  return {
    output: JSON.parse(outputs[0] as string) as T,
    ops: lines.filter(isOpsLine).map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

async function refusal(args: string[]): Promise<string> {
  const from = printed.length;
  let message: string | undefined;
  try {
    await buildCli(noChain).parseAsync(["node", "cli", ...args]);
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  if (message === undefined) throw new Error(`expected ${args[0]} to be refused`);
  expect(printed.slice(from).filter(isOpsLine)).toEqual([]);
  return message;
}

// ── buildScheduledJobs ────────────────────────────────────────────────────────────────────────

describe("buildScheduledJobs", () => {
  test("identity_sweep, every 24 hours, is registered only where the PII key is set", () => {
    expect(buildScheduledJobs(db, loadConfig()).map((j) => [j.name, j.everyMs])).toEqual([
      ["identity_sweep", DAY],
    ]);
    // Loud: its daily line, zero counts included, is the trace that the sweep ran.
    expect(buildScheduledJobs(db, loadConfig())[0]?.quiet).not.toBe(true);
    Reflect.deleteProperty(process.env, "FORMATION_PII_KEY");
    // The testnet box: no PII key, so no job, and the API starts no scheduler.
    expect(buildScheduledJobs(db, loadConfig())).toEqual([]);
  });

  test("the identity_sweep job erases what is due at the clock it is handed and returns its counts per rule", async () => {
    const reviewId = supersededReview();
    const [sweep] = buildScheduledJobs(db, loadConfig());
    await expect(sweep?.run(Date.now())).resolves.toEqual({
      count: 0,
      superseded: 0,
      abandoned: 0,
      unused: 0,
    });
    expect(repo.findById(reviewId)?.names).not.toBeNull();
    await expect(sweep?.run(Date.now() + 31 * DAY)).resolves.toEqual({
      count: 1,
      superseded: 1,
      abandoned: 0,
      unused: 0,
    });
    expect(repo.findById(reviewId)?.names).toBeNull();
  });
});

// ── scheduler:list ────────────────────────────────────────────────────────────────────────────

describe("scheduler:list", () => {
  test("prints the registered jobs, their interval and rule, and where the run history is; writes no ops line", async () => {
    const { output, ops } = await run(["scheduler:list"]);
    expect(output).toEqual({
      jobs: [
        {
          name: "identity_sweep",
          everyMs: DAY,
          schedule: "first run 30 s after boot, then every 24 h",
          // The job never ran on this deployment.
          lastRunAt: null,
          lastOk: null,
          consecutiveFailures: null,
        },
      ],
      history: "the run history is in the ops log: job_ran, job_failed, job_skipped",
    });
    expect(ops).toEqual([]);
  });

  test("prints each job's last run as the API's scheduler wrote it to scheduled_job_runs, and only for a registered job", async () => {
    const runs = new SqliteScheduledJobRunRepository(db);
    const at = Date.UTC(2026, 10, 10, 12);
    runs.record({
      name: "identity_sweep",
      lastRunAt: at,
      lastOk: false,
      consecutiveFailures: 3,
      updatedAt: at + 1_200,
    });
    // A job this deployment no longer registers.
    runs.record({
      name: "retired_job",
      lastRunAt: at,
      lastOk: true,
      consecutiveFailures: 0,
      updatedAt: at,
    });

    const { output, ops } = await run<{ jobs: Record<string, unknown>[] }>(["scheduler:list"]);

    expect(output.jobs).toEqual([
      {
        name: "identity_sweep",
        everyMs: DAY,
        schedule: "first run 30 s after boot, then every 24 h",
        lastRunAt: at,
        lastOk: false,
        consecutiveFailures: 3,
      },
    ]);
    expect(ops).toEqual([]);
  });

  test("on a database the new API has not yet migrated (no scheduled_job_runs), the jobs are listed with no last run", async () => {
    db.exec("DROP TABLE scheduled_job_runs");
    const { output, ops } = await run<{ jobs: Record<string, unknown>[] }>(["scheduler:list"]);
    expect(output.jobs).toEqual([
      {
        name: "identity_sweep",
        everyMs: DAY,
        schedule: "first run 30 s after boot, then every 24 h",
        lastRunAt: null,
        lastOk: null,
        consecutiveFailures: null,
      },
    ]);
    expect(ops).toEqual([]);
  });

  test("with the email system configured, a database without its tables yet still lists email_deliver, with no last run", async () => {
    process.env.PUBLIC_APP_URL = "https://www.example.com";
    process.env.EMAIL_FROM = "Novi Corpus <hello@example.com>";
    process.env.EMAIL_POSTAL_ADDRESS = "1 Example Street, Suite 100, Dover, DE 19901, USA";
    db.exec(
      "DROP TABLE scheduled_job_runs; DROP TABLE email_outbox; DROP TABLE email_delivery_orphans",
    );
    const { output } = await run<{ jobs: Record<string, unknown>[] }>(["scheduler:list"]);
    expect(output.jobs.map((j) => [j.name, j.lastRunAt])).toEqual([
      ["identity_sweep", null],
      ["email_deliver", null],
      ["filing_email_reconcile", null],
    ]);
  });

  test("with the Stripe block it names identity_sessions_sync too, as a job of the API process only", async () => {
    withStripe();
    const { output, ops } = await run<{ jobs: Record<string, unknown>[] }>(["scheduler:list"]);
    expect(output).toEqual({
      jobs: [
        {
          name: "identity_sweep",
          everyMs: DAY,
          schedule: "first run 30 s after boot, then every 24 h",
          lastRunAt: null,
          lastOk: null,
          consecutiveFailures: null,
        },
        {
          name: "identity_sessions_sync",
          everyMs: 600_000,
          schedule: "first run 30 s after boot, then every 10 min",
          lastRunAt: null,
          lastOk: null,
          consecutiveFailures: null,
          note: "runs in the API process only, registered there because the Stripe Identity block is configured: it reads the open check sessions back from the provider with the API's provider client and screener, so scheduler:run cannot run it",
        },
      ],
      history: "the run history is in the ops log: job_ran, job_failed, job_skipped",
    });
    expect(ops).toEqual([]);

    process.env.IDENTITY_SYNC_EVERY_MS = "120000";
    const shorter = await run<{ jobs: Record<string, unknown>[] }>(["scheduler:list"]);
    expect(shorter.output.jobs[1]).toMatchObject({
      everyMs: 120_000,
      schedule: "first run 30 s after boot, then every 2 min",
    });
  });

  test("without the PII key there is no job, and it says the API starts no scheduler", async () => {
    Reflect.deleteProperty(process.env, "FORMATION_PII_KEY");
    const { output } = await run(["scheduler:list"]);
    expect(output).toEqual({
      jobs: [],
      history: "the run history is in the ops log: job_ran, job_failed, job_skipped",
      next: "no job is registered on this deployment: the API starts no scheduler",
    });
  });
});

// ── scheduler:run ─────────────────────────────────────────────────────────────────────────────

describe("scheduler:run", () => {
  test("scheduler:run identity_sweep --yes on a database with a superseded 31-day-old row erases its names", async () => {
    const reviewId = supersededReview();
    // The database writes `created_at` on its own clock; the sweep reads the window from ours.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * DAY });

    const { output, ops } = await run(["scheduler:run", "identity_sweep", "--yes"]);

    expect(output).toEqual({
      name: "identity_sweep",
      ran: true,
      counts: { count: 1, superseded: 1, abandoned: 0, unused: 0 },
    });
    expect(ops).toEqual([
      expect.objectContaining({
        opslog: "identity_names_erased",
        count: 1,
        rules: { superseded: 1, abandoned: 0, unused: 0 },
      }),
      expect.objectContaining({
        opslog: "job_ran",
        name: "identity_sweep",
        ms: expect.any(Number),
        count: 1,
        superseded: 1,
        abandoned: 0,
        unused: 0,
      }),
    ]);
    expect(repo.findById(reviewId)).toMatchObject({ names: null });
    expect(repo.events(reviewId).at(-1)).toMatchObject({
      kind: "names_erased",
      actor: "system",
      reasonCode: "superseded",
    });
    // A manual run is in the ops log only: scheduled_job_runs is the API process's last run.
    expect(new SqliteScheduledJobRunRepository(db).list()).toEqual([]);
  });

  test("without --yes it prints what would run and runs nothing", async () => {
    const reviewId = supersededReview();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * DAY });

    const { output, ops } = await run(["scheduler:run", "identity_sweep"]);

    expect(output).toEqual({
      name: "identity_sweep",
      everyMs: DAY,
      ran: false,
      next: "nothing was run: run scheduler:run identity_sweep --yes to run it now",
    });
    expect(ops).toEqual([]);
    expect(repo.findById(reviewId)?.names).not.toBeNull();
  });

  test("an unknown name is refused, with --yes and without", async () => {
    expect(await refusal(["scheduler:run", "waitlist_sweep", "--yes"])).toBe(
      "refusing: no scheduled job named waitlist_sweep",
    );
    expect(await refusal(["scheduler:run", "waitlist_sweep"])).toBe(
      "refusing: no scheduled job named waitlist_sweep",
    );
    // Where the PII key is not set, the identity sweep is not a scheduled job either.
    Reflect.deleteProperty(process.env, "FORMATION_PII_KEY");
    expect(await refusal(["scheduler:run", "identity_sweep", "--yes"])).toBe(
      "refusing: no scheduled job named identity_sweep",
    );
  });

  test("identity_sessions_sync is refused here, with --yes and without: it runs in the API process", async () => {
    withStripe();
    expect(await refusal(["scheduler:run", "identity_sessions_sync", "--yes"])).toBe(API_ONLY);
    expect(await refusal(["scheduler:run", "identity_sessions_sync"])).toBe(API_ONLY);
    // The other jobs run as before beside it.
    const { output } = await run(["scheduler:run", "identity_sweep", "--yes"]);
    expect(output).toMatchObject({ name: "identity_sweep", ran: true });
    // Without the Stripe block it is not a job of this deployment at all.
    for (const name of ["STRIPE_IDENTITY_KEY", "STRIPE_IDENTITY_WEBHOOK_SECRET"])
      Reflect.deleteProperty(process.env, name);
    expect(await refusal(["scheduler:run", "identity_sessions_sync", "--yes"])).toBe(
      "refusing: no scheduled job named identity_sessions_sync",
    );
  });

  test("screening_recheck is listed as a job of the API process, and scheduler:run refuses it", async () => {
    // A legal mainnet configuration with the legal-body feature: its API runs the re-check. The
    // keys are placeholders, the private key anvil's published account #0.
    Object.assign(process.env, {
      ...SCREENING_PRODUCTION_ENV,
      ARC_NETWORK: "mainnet",
      ARC_CHAIN_ID: "8004",
      FUNNEL_SALT: "0f".repeat(32),
      WEBSITE_CALLER_SECRET: "11".repeat(32),
      DOOLA_API_KEY: "dk_live_key",
      DOOLA_WEBHOOK_SECRET: "whsec_live",
      DOOLA_ENVIRONMENT: "production",
      WORLD_APP_ID: "app_1",
      WORLD_RP_ID: "app.example",
      WORLD_RP_SIGNING_KEY: "0xsigning",
      WORLD_REQUIRE_GUARDIAN: "true",
      WORLD_MAX_COMPANIES_PER_HUMAN: "3",
      CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
      CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
      CONTROLLER_DEPLOY_BLOCK: "10",
      FACTORY_ADDRESS: "0x2222222222222222222222222222222222222222",
      LEGAL_BODY_FACTORY_ADDRESS: "0x3333333333333333333333333333333333333333",
      NOVI_ATTESTATION_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    });
    const note = "runs in the API process only: it reads each agent's wallet from the registry";

    const { output, ops } = await run<{ jobs: Record<string, unknown>[] }>(["scheduler:list"]);
    expect(output.jobs).toContainEqual({
      name: "screening_recheck",
      everyMs: 3_600_000,
      schedule: "first run 30 s after boot, then every 1 h",
      lastRunAt: null,
      lastOk: null,
      consecutiveFailures: null,
      note,
    });
    expect(ops).toEqual([]);
    for (const yes of [["--yes"], []])
      expect(await refusal(["scheduler:run", "screening_recheck", ...yes])).toBe(
        `refusing: screening_recheck ${note}; its runs are in the ops log (job_ran, job_failed)`,
      );
  });

  test("a failing run writes job_failed, with the message only, and the command fails", async () => {
    // The table the sweep reads is moved aside, so the run throws.
    db.exec("ALTER TABLE guardian_identity_checks RENAME TO moved_aside");
    const from = printed.length;
    let message: string | undefined;
    try {
      await buildCli(noChain).parseAsync([
        "node",
        "cli",
        "scheduler:run",
        "identity_sweep",
        "--yes",
      ]);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/no such table: guardian_identity_checks/);
    const ops = printed
      .slice(from)
      .filter(isOpsLine)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(ops).toEqual([
      expect.objectContaining({
        opslog: "job_failed",
        level: "warn",
        name: "identity_sweep",
        consecutive: 1,
        error: message,
      }),
    ]);
    // No JSON object is printed for a run that failed.
    expect(printed.slice(from).filter((line) => !isOpsLine(line))).toEqual([]);
  });
});
