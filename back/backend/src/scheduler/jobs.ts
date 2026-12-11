import type Database from "better-sqlite3";
import type { Config } from "../config/env";
import {
  FILING_EMAIL_RECONCILE_EVERY_MS,
  filingEmailDepsOf,
  reconcileFilingEmails,
} from "../email/filingEmail";
import {
  EMAIL_DELIVER_EVERY_MS,
  EMAIL_DELIVER_LIMIT,
  type EmailDeps,
  buildEmailDeps,
} from "../email/outbox";
import { type IdentitySessionDeps, sweepSessions } from "../identity/sessions";
import { sweepIdentityNames } from "../identity/sweep";
import { SqliteCompanyRepository } from "../persistence/companyRepository";
import { SqliteFormationPartyRepository } from "../persistence/formationPartyRepository";
import {
  type RecheckDeps,
  SCREENING_RECHECK,
  SCREENING_RECHECK_EVERY_MS,
  recheckScreenings,
  screeningRecheckRuns,
} from "../screening/recheck";
import type { Job } from "./scheduler";

/**
 * THE SCHEDULED JOBS of this deployment: the one list the API process registers on its scheduler
 * and `scheduler:list` / `scheduler:run` read, so the two can never disagree about what runs.
 *
 * A job is on the list only where the deployment can do its work. The identity sweep erases names
 * of record, which exist only where the PII key is set (`cfg.pii`). A box whose doola block is in
 * sandbox may hold that key only with the Stripe Identity block (the check seals the typed names
 * under it); without the block, as on the testnet box today, it has no job and its API starts no
 * scheduler.
 *
 * The session sync (`identity_sessions_sync`) is registered where the Stripe Identity block is set
 * and the API process hands in the session service (`deps.identitySessions`), which holds the
 * provider client and the screener the API builds. Another process cannot run it: it is named
 * for that process by `apiProcessOnlyJobs`, under the same condition.
 *
 * The email delivery, `email_deliver`, sends the outbox's due rows (src/email/outbox.ts): it exists
 * only where the email system does (`cfg.email`, which PUBLIC_APP_URL turns on; the testnet box
 * sets none of it), every 30 seconds, `quiet`: a run with nothing to send writes no `job_ran` line.
 * The API process hands in the email system it built, so its routes and the job share one; an
 * operator's command builds its own from the same configuration.
 *
 * The filing email's reconcile, `filing_email_reconcile`, exists with the email system too: every
 * hour it queues the filing emails a writer missed (src/email/filingEmail.ts), `quiet`.
 *
 * The re-check of names and wallets, `screening_recheck` (src/screening/recheck.ts), runs every
 * hour and checks again each subject in use whose latest verdict is older than its kind's period.
 * It reads each agent's wallet from the registry, so it runs in the API process only: registered
 * where the API hands in the re-check's deps (`deps.screening`) and they enforce, which the API
 * does where `screeningRecheckRuns` holds (the checks enforce and the legal-body feature is
 * configured); `apiProcessOnlyJobs` names it for another process by the same predicate.
 *
 * Later jobs join here: `waitlist_sweep`.
 *
 * The API process hands its scheduler `scheduled_job_runs`, where each job's last run is kept
 * across restarts; `scheduler:run` runs a job from this list without it.
 */

export const IDENTITY_SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
export const IDENTITY_SESSIONS_SYNC = "identity_sessions_sync";

/**
 * What the API process hands the list: the dependencies only it builds, and the email system it
 * built for its routes (so the routes and the job share one). Without `email`, the list builds its
 * own from the configuration, as an operator's command does.
 */
export interface ScheduledJobDeps {
  identitySessions?: IdentitySessionDeps;
  email?: EmailDeps;
  /** The re-check's deps, which only the API process builds (it reads the registry). */
  screening?: RecheckDeps;
}

/** A job of this deployment that runs in the API process only, as another process names it. */
export interface ApiProcessOnlyJob {
  name: string;
  everyMs: number;
  note: string;
}

export function buildScheduledJobs(
  db: Database.Database,
  cfg: Config,
  deps: ScheduledJobDeps = {},
): Job[] {
  const jobs: Job[] = [];
  const email = deps.email ?? buildEmailDeps(db, cfg);
  if (cfg.pii)
    jobs.push({
      name: "identity_sweep",
      everyMs: IDENTITY_SWEEP_EVERY_MS,
      // The retention rules' erasure, as `identity:sweep --yes` runs it; it writes its own
      // `identity_names_erased` line, and its counts per rule ride on `job_ran`. Loud, not
      // `quiet`: its daily line, zero counts included, is the trace that the sweep ran.
      run: async (nowMs) => {
        const swept = sweepIdentityNames(db, cfg, { yes: true, nowMs });
        return { count: swept.count, ...swept.rules };
      },
    });
  if (email)
    jobs.push({
      name: "email_deliver",
      everyMs: EMAIL_DELIVER_EVERY_MS,
      quiet: true,
      // At most 20 rows, one at a time, none taken after 45 seconds or once the scheduler stops.
      run: (nowMs, signal) =>
        email.outbox.deliverDue(email.sender, nowMs, EMAIL_DELIVER_LIMIT, { signal }),
    });
  const filing = filingEmailDepsOf(
    email,
    new SqliteCompanyRepository(db),
    new SqliteFormationPartyRepository(db),
  );
  if (filing)
    jobs.push({
      name: "filing_email_reconcile",
      everyMs: FILING_EMAIL_RECONCILE_EVERY_MS,
      quiet: true,
      // Every hour, the filing emails a writer missed are queued (src/email/filingEmail.ts).
      run: async (nowMs) => ({ ...reconcileFilingEmails(db, filing, nowMs) }),
    });
  const sessions = deps.identitySessions;
  if (sessions !== undefined && cfg.stripeIdentity)
    jobs.push({
      name: IDENTITY_SESSIONS_SYNC,
      everyMs: cfg.identity.syncEveryMs,
      // The open sessions nobody read lately read back, the abandoned ones closed, the redactions
      // due asked for. An error on one session is counted (`errors`) and logged by the sweep, never
      // thrown: a throw here is a broken dependency, and `job_failed` says so.
      run: async (nowMs) => ({ ...(await sweepSessions(sessions, nowMs)) }),
    });
  const screening = deps.screening;
  if (screening?.screening.enforce)
    jobs.push({
      name: SCREENING_RECHECK,
      everyMs: SCREENING_RECHECK_EVERY_MS,
      // At most 500 subjects a run, the oldest first; no new account once the scheduler stops. A
      // provider's error or a registry read that fails is counted (`errors`), never thrown.
      run: (nowMs, signal) => recheckScreenings(screening, nowMs, signal),
    });
  return jobs;
}

/**
 * The jobs the API process registers that no other process can build: `buildScheduledJobs(db,
 * cfg)` without the deps, plus these, is the API process's list. `scheduler:list` prints them
 * with their note, and `scheduler:run` refuses them.
 */
export function apiProcessOnlyJobs(cfg: Config): ApiProcessOnlyJob[] {
  const jobs: ApiProcessOnlyJob[] = [];
  if (cfg.stripeIdentity)
    jobs.push({
      name: IDENTITY_SESSIONS_SYNC,
      everyMs: cfg.identity.syncEveryMs,
      note: "runs in the API process only, registered there because the Stripe Identity block is configured: it reads the open check sessions back from the provider with the API's provider client and screener, so scheduler:run cannot run it",
    });
  if (screeningRecheckRuns(cfg))
    jobs.push({
      name: SCREENING_RECHECK,
      everyMs: SCREENING_RECHECK_EVERY_MS,
      note: "runs in the API process only: it reads each agent's wallet from the registry",
    });
  return jobs;
}
