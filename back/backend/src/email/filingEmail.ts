import { opsLog } from "../observability/opsLog";
import type { CompanyRepository } from "../persistence/companyRepository";
import type { FormationPartyRepository } from "../persistence/formationPartyRepository";
import type { EmailDeps, EmailOutbox } from "./outbox";
import { filingLandedEmail, filingLandedIdempotencyKey } from "./templates/filingLanded";

/**
 * THE FILING EMAIL'S QUEUE (formed door, PR N-A). Every writer that can complete a filing's facts
 * on a company asks it once it has written: the processor, when doola's filing is confirmed or a
 * later read fills a fact in (`onFilingFacts`), and the operator's `company:filed-name` and
 * `formation:record-filed`. It queues the email once the company has all three of the State's
 * facts (the name it filed, the number, the day), and only then: a filed name that matched none
 * of ours waits for `company:filed-name`, so the email never names the company wrongly.
 *
 * Once per company, ever: the outbox writes one row per key (`filing_landed:<companyId>`), so a
 * second ask, from the same writer or another, queues nothing. Only a company for a legal body,
 * pinned to production, with a party that still holds an address. Transactional: no consent
 * condition (F19, as amended on 4 November).
 *
 * NEVER THROWS. A filing must never be held up by its email: a failure is one error line naming
 * the company (never the address or the error's text, which could hold it), and an operator
 * recovers it with `email:resend` once a row exists, or by asking again.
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
  const { legalNameFiled, filingNumber, filedAt } = company;
  if (legalNameFiled === null || filingNumber === null || filedAt === null)
    return { reason: "not_filed_yet" };
  const party = deps.parties.findByCompanyId(companyId);
  if (party === undefined || party.deletedAt !== null || !party.email?.trim())
    return { reason: "no_party_address" };
  return {
    reason: "due",
    to: party.email,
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
