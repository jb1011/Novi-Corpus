import type Database from "better-sqlite3";
import { opsLog } from "../observability/opsLog";
import type { CompanyRepository } from "../persistence/companyRepository";
import type { FormationPartyRepository } from "../persistence/formationPartyRepository";
import { sqliteUtcTimestamp } from "../util/sqliteTime";
import { EMAIL_FAILED_KEEP_MS, type EmailDeps, type EmailOutbox } from "./outbox";
import { filingLandedEmail, filingLandedIdempotencyKey } from "./templates/filingLanded";

/**
 * THE FILING EMAIL'S QUEUE (formed door, PR N-A). Every writer that can complete a filing's facts
 * on a company asks it once it has written: the processor, when doola's filing is confirmed or a
 * later read fills a fact in (`onFilingFacts`), and the operator's `company:filed-name` and
 * `formation:record-filed`; the hourly reconcile asks again for any it missed
 * (`reconcileFilingEmails`). It queues the email once the company holds the two facts the order
 * door needs (the name the State filed, the number; the day is printed when known), and only
 * then: a filed name that matched none of ours waits for `company:filed-name`, so the email never
 * names the company wrongly.
 *
 * Once per company, ever: the outbox writes one row per key (`filing_landed:<companyId>`), so a
 * second ask, from the same writer or another, queues nothing. Only a company for a legal body,
 * pinned to production, with a party that still holds an address. Transactional: no consent
 * condition (F19, as amended on 4 November).
 *
 * NEVER THROWS. A filing must never be held up by its email: a failure is one error line naming
 * the company (never the address or the error's text, which could hold it). The reconcile asks
 * again within the hour; `email:queue-filing` asks at once; `email:resend` sends a failed row.
 */

export interface FilingEmailDeps {
  outbox: EmailOutbox;
  companies: Pick<CompanyRepository, "find">;
  parties: Pick<FormationPartyRepository, "findByCompanyId">;
  /** The app's public origin, no trailing slash. */
  publicAppUrl: string;
  postalAddress: string;
}

export type FilingEmailReason =
  | "queued"
  | "already_queued"
  | "no_email_system"
  | "no_company"
  | "not_a_legal_body"
  | "sandbox"
  | "not_filed_yet"
  | "no_party_address"
  | "failed";

export interface FilingEmailResult {
  queued: boolean;
  reason: FilingEmailReason;
}

/** The queue's deps over a deployment's email system; undefined where it has none. */
export function filingEmailDepsOf(
  email: EmailDeps | undefined,
  companies: FilingEmailDeps["companies"],
  parties: FilingEmailDeps["parties"],
): FilingEmailDeps | undefined {
  if (email === undefined) return undefined;
  return {
    outbox: email.outbox,
    companies,
    parties,
    publicAppUrl: email.publicAppUrl,
    postalAddress: email.postalAddress,
  };
}

/** Where the guardian finishes the legal body. */
export const FILING_EMAIL_PATH = "/legal-body";

type Prepared =
  | { reason: "due"; to: string; email: { subject: string; text: string; html: string } }
  | { reason: Exclude<FilingEmailReason, "queued" | "already_queued" | "failed"> };

/** Whether the company's email is due, and if so its address and words. Reads only. */
function prepare(deps: FilingEmailDeps, companyId: string): Prepared {
  const company = deps.companies.find(companyId);
  if (company === undefined) return { reason: "no_company" };
  if (company.purposeKind !== "legal_body") return { reason: "not_a_legal_body" };
  // The company's own pin, never the deployment's: a demo filing is never written about.
  if (company.environment !== "production") return { reason: "sandbox" };
  // The order door's own two facts: once a company holds them it can be ordered, so its Guardian is
  // told. The day is printed when known.
  const { legalNameFiled, filingNumber, filedAt } = company;
  if (legalNameFiled === null || filingNumber === null) return { reason: "not_filed_yet" };
  const party = deps.parties.findByCompanyId(companyId);
  const to = party?.deletedAt === null ? party.email?.trim() : undefined;
  if (party === undefined || !to) return { reason: "no_party_address" };
  return {
    reason: "due",
    to,
    email: filingLandedEmail({
      firstName: party.legalFirstName,
      legalName: legalNameFiled,
      filingNumber,
      filedAt,
      link: `${deps.publicAppUrl}${FILING_EMAIL_PATH}`,
      postalAddress: deps.postalAddress,
    }),
  };
}

/**
 * What `queueFilingEmail` would do now, writing nothing: `already_queued` when the company's row
 * exists (in any state), `due` when it would be queued, else why none is due. Throws on a
 * database error: an operator's dry run says so rather than guess.
 */
export function checkFilingEmail(
  deps: FilingEmailDeps,
  companyId: string,
): FilingEmailReason | "due" {
  if (deps.outbox.findByKey(filingLandedIdempotencyKey(companyId)) !== undefined)
    return "already_queued";
  return prepare(deps, companyId).reason;
}

export function queueFilingEmail(
  deps: FilingEmailDeps | undefined,
  companyId: string,
): FilingEmailResult {
  const not = (reason: FilingEmailReason): FilingEmailResult => ({ queued: false, reason });
  if (deps === undefined) return not("no_email_system");
  try {
    const ready = prepare(deps, companyId);
    if (ready.reason !== "due") return not(ready.reason);
    const { emailId, inserted } = deps.outbox.enqueue({
      kind: "filing_landed",
      subjectRef: companyId,
      idempotencyKey: filingLandedIdempotencyKey(companyId),
      to: ready.to,
      ...ready.email,
    });
    if (!inserted) return not("already_queued");
    opsLog("filing_email_queued", { level: "info", companyId, emailId });
    return { queued: true, reason: "queued" };
  } catch {
    opsLog("filing_email_enqueue_failed", { level: "error", companyId });
    return not("failed");
  }
}

/** How often the reconcile runs, on the in-process scheduler (`filing_email_reconcile`). */
export const FILING_EMAIL_RECONCILE_EVERY_MS = 60 * 60 * 1000;
/**
 * How far back it looks: companies created within the outbox's keep of a failed row (30 days). A
 * failed email is deleted 30 days after it failed, and it failed after its company was created,
 * so a deleted one always belongs to a company older than the window: its key, free again, is
 * never asked about, and a failed filing email is never sent a second time by the reconcile.
 */
export const FILING_EMAIL_RECONCILE_WINDOW_MS = EMAIL_FAILED_KEEP_MS;
/** The most companies one pass asks about. */
const RECONCILE_LIMIT = 100;

export interface FilingEmailReconcileCounts {
  asked: number;
  queued: number;
  noAddress: number;
  failed: number;
}

/**
 * THE RECONCILE: asks the queue again about every company whose filing email should exist and
 * does not. A production company for a legal body, holding its filed name and number, created
 * within the window (30 days), with no row under its key. It catches a process killed between a filing's
 * write and its email, and a queue that failed. A company with no address to write to is one
 * warning per pass, naming the company only, until someone looks. Never throws on one company:
 * the queue never does.
 */
export function reconcileFilingEmails(
  db: Database.Database,
  deps: FilingEmailDeps,
  nowMs: number,
): FilingEmailReconcileCounts {
  const due = db
    .prepare(
      `SELECT c.company_id AS id FROM companies c
        WHERE c.purpose_kind = 'legal_body' AND c.environment = 'production'
          AND c.legal_name_filed IS NOT NULL AND c.filing_number IS NOT NULL
          AND c.created_at > ?
          AND NOT EXISTS (SELECT 1 FROM email_outbox o
                           WHERE o.idempotency_key = 'filing_landed:' || c.company_id)
        ORDER BY c.created_at, c.company_id LIMIT ?`,
    )
    .all(sqliteUtcTimestamp(nowMs - FILING_EMAIL_RECONCILE_WINDOW_MS), RECONCILE_LIMIT) as {
    id: string;
  }[];
  const counts: FilingEmailReconcileCounts = { asked: 0, queued: 0, noAddress: 0, failed: 0 };
  for (const { id } of due) {
    counts.asked += 1;
    const { queued, reason } = queueFilingEmail(deps, id);
    if (queued) counts.queued += 1;
    else if (reason === "failed") counts.failed += 1;
    else if (reason === "no_party_address") {
      counts.noAddress += 1;
      opsLog("filing_email_not_queued", { level: "warn", companyId: id, reason });
    }
  }
  return counts;
}
