import { type Address, getAddress, zeroAddress } from "viem";
import { type Config, screeningEnvironmentOf } from "../config/env";
import { type IdentityDeps, currentRecord, namesOfRecord } from "../identity/state";
import { CUSTOMER_PROVIDER } from "../legalBody/provider";
import { opsLog } from "../observability/opsLog";
import type { CompanyDeclarationRepository } from "../persistence/companyDeclarationRepository";
import type { CompanyRepository } from "../persistence/companyRepository";
import type { LegalBodyPotRepository } from "../persistence/legalBodyPotRepository";
import type {
  BindingState,
  Deployment,
  LegalBodyRepository,
} from "../persistence/legalBodyRepository";
import type { SubjectRef } from "../persistence/screeningRepository";
import { ensureScreened } from "./screen";
import { SEALED_NAME_MAX_MS } from "./sealedName";
import { type Subject, namesOfCompany, periodOf, subjectKey } from "./subjects";
import type { ScreeningDeps } from "./wiring";

/**
 * THE RE-CHECK OF EVERYTHING IN USE: the job `screening_recheck`, on the API process's scheduler,
 * every hour.
 *
 * - The subjects IN USE of an account are read from the source tables, never from the screenings
 *   rows: the names of each of its companies behind a legal body, of this deployment's
 *   environment, not abandoned; for each of its legal bodies of this deployment (its chain and its
 *   factory) that is reserved, deployed or linked and not revoked, the identity's owner, the
 *   agent's wallet as the registry names it now, and the pot while a declared note of it is the
 *   body's latest; and, while the account has one such company or body, the Guardian's wallet and,
 *   with the identity record, the Guardian's name of record (name only). A registry read that
 *   fails, or names of record that cannot be read, is counted (`unread`) and the rest is still
 *   returned; so is an account whose read throws. The accounts are those with a row of this
 *   deployment in the table (`tenants`, in lower case); the source tables keep them checksummed,
 *   so every read goes through `getAddress`.
 * - A run takes the subjects in use whose latest verdict is absent or not younger than their
 *   kind's period (`recheckMs`, names or wallets) and that are not held, the oldest first, at most
 *   `SCREENING_RECHECK_LIMIT`, and checks them at the moment `recheck`, account by account. It
 *   takes no new account once the scheduler's stop signal is set. One account's failure is
 *   counted, never thrown.
 * - Then it counts the subjects in use, not held, whose latest verdict is absent or older than
 *   their period plus a day (`stale`), by kind. With a subject stale or a read that failed
 *   (`unread`), one CRITICAL line, `screening_stale`, with the counts only: a subject the run
 *   could not read is a subject nobody checks. The failed reads are counted by what failed: an
 *   agent's wallet from the registry, a Guardian's name of record, an account. A run the stop signal ended counts nothing stale
 *   and writes no such line: what it did not send is not late.
 * - First of all, a run erases the sealed names of company-name hits older than
 *   `SEALED_NAME_MAX_DAYS` (a hit nobody decided in that time), with one count-only line,
 *   `screening_names_expired`. An erasure that fails writes one warning with no detail of the
 *   error (`screening_names_not_expired`) and is left to the next run: `screening:show` never
 *   prints a copy that old anyway.
 *
 * One clock for a run: the scheduler's, which the subjects are selected by and their verdicts
 * written at. An ops line here carries counts only, never a name, an address or the account.
 */

export const SCREENING_RECHECK = "screening_recheck";
export const SCREENING_RECHECK_EVERY_MS = 60 * 60 * 1000;
export const SCREENING_RECHECK_LIMIT = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The states a legal body is in use in. */
const IN_USE: ReadonlySet<BindingState> = new Set<BindingState>(["reserved", "deployed", "linked"]);

export interface RecheckDeps {
  screening: ScreeningDeps;
  companies: Pick<CompanyRepository, "listByTenant">;
  declarations: Pick<CompanyDeclarationRepository, "find">;
  bodies: Pick<LegalBodyRepository, "listByTenant" | "isRevoked">;
  pots: Pick<LegalBodyPotRepository, "latest">;
  deployment: Deployment;
  /** The wallet the registry names as the agent's, read now: the zero address when it has none. */
  agentWallet: (agentId: bigint) => Promise<Address>;
  /** The identity record. Absent: no person is checked again. */
  identity?: IdentityDeps;
}

/** What a run did, for the `job_ran` line. */
export type RecheckCounts = {
  /** The subjects in use, held ones included. */
  subjects: number;
  /** The verdicts written. */
  screened: number;
  /** The new hits that hold. */
  hits: number;
  /**
   * The subjects that got no verdict, and the reads that failed: an agent's wallet the registry
   * did not give, a name of record that could not be read, an account that could not be read.
   */
  errors: number;
  /** The reads that failed, of those `errors` counts. Above zero, the `screening_stale` line. */
  unread: number;
  stale: number;
  staleNames: number;
  staleWallets: number;
};

/**
 * Whether this deployment's API runs the re-check: where the doors' checks enforce (production, or
 * a sandbox with the test switch) and the legal-body feature is configured, since the job reads
 * the agents' wallets through the legal-body chain. `apiProcessOnlyJobs` names the job by it, and
 * `main.ts` builds the job's deps by it, so the two never disagree.
 */
export function screeningRecheckRuns(
  cfg: Pick<
    Config,
    "arcNetwork" | "doola" | "doorScreening" | "legalBodyFactory" | "controllerAddress"
  >,
): boolean {
  const enforced =
    screeningEnvironmentOf(cfg) === "production" || cfg.doorScreening?.onSandbox === true;
  return enforced && cfg.legalBodyFactory !== undefined && cfg.controllerAddress !== undefined;
}

/** The account as the source tables keep it, checksummed; text that is no address, as it is. */
function sourceTenant(tenantId: string): string {
  try {
    return getAddress(tenantId);
  } catch {
    return tenantId;
  }
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The subjects, each key once, in the order given. */
function distinct(subjects: readonly Subject[]): Subject[] {
  const seen = new Set<string>();
  return subjects.filter((s) => {
    const id = `${s.kind}:${subjectKey(s)}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * The Guardian's name of record as a subject: none without the identity record, without a record
 * that counts, or with its names erased; `unreadable` when the names cannot be read.
 */
function personOf(
  identity: IdentityDeps | undefined,
  tenant: string,
  nowMs: number,
): Subject | "unreadable" | undefined {
  if (identity === undefined) return undefined;
  const record = currentRecord(identity.repo, tenant, nowMs, "production");
  if (record === undefined || record.names === null || record.namesErasedAt !== null)
    return undefined;
  try {
    const { first, last } = namesOfRecord(identity, record);
    return { kind: "person", name: `${first} ${last}` };
  } catch {
    return "unreadable";
  }
}

/**
 * The subjects in use of the account `tenantId` (any case), each once, and the number of reads
 * that failed (`readErrors`): the registry's (`unreadWallets`), and the names of record's
 * (`unreadNames`).
 */
export async function subjectsInUse(
  deps: RecheckDeps,
  tenantId: string,
  nowMs: number,
): Promise<{
  subjects: Subject[];
  readErrors: number;
  unreadWallets: number;
  unreadNames: number;
}> {
  const tenant = sourceTenant(tenantId);
  const subjects: Subject[] = [];
  let unreadWallets = 0;
  let unreadNames = 0;

  const companies = deps.companies
    .listByTenant(tenant)
    .filter(
      (c) =>
        c.purposeKind === "legal_body" &&
        c.environment === deps.screening.environment &&
        c.status !== "abandoned",
    );
  for (const c of companies) {
    const declaration =
      c.provider === CUSTOMER_PROVIDER ? deps.declarations.find(c.companyId) : undefined;
    for (const name of namesOfCompany(c, declaration))
      subjects.push({ kind: "company_name", name });
  }

  const { chainId, factory } = deps.deployment;
  const bodies = deps.bodies
    .listByTenant(tenant)
    .filter(
      (b) =>
        b.chainId === chainId &&
        sameAddress(b.factory, factory) &&
        IN_USE.has(b.bindingState) &&
        !deps.bodies.isRevoked(b.legalBodyId),
    );
  for (const b of bodies) {
    if (b.identityOwner !== null) subjects.push({ kind: "wallet", address: b.identityOwner });
    if (b.agentId !== null) {
      try {
        const agentWallet = await deps.agentWallet(BigInt(b.agentId));
        if (!sameAddress(agentWallet, zeroAddress))
          subjects.push({ kind: "wallet", address: agentWallet });
      } catch {
        unreadWallets += 1;
      }
    }
    const pot = deps.pots.latest(b.legalBodyId);
    if (pot?.act === "declared") subjects.push({ kind: "wallet", address: pot.address });
  }

  if (companies.length > 0 || bodies.length > 0) {
    subjects.push({ kind: "wallet", address: tenant });
    const person = personOf(deps.identity, tenant, nowMs);
    if (person === "unreadable") unreadNames += 1;
    else if (person !== undefined) subjects.push(person);
  }
  return {
    subjects: distinct(subjects),
    readErrors: unreadWallets + unreadNames,
    unreadWallets,
    unreadNames,
  };
}

interface InUse {
  /** As the screenings table keys it. */
  tenantId: string;
  subject: Subject;
  ref: SubjectRef;
}

/** Written the closed way round: younger only when every term is shown true. */
function youngerThan(at: number | undefined, nowMs: number, ms: number): boolean {
  return at !== undefined && Number.isFinite(nowMs) && Number.isFinite(ms) && nowMs - at < ms;
}

/** As `youngerThan`, an age of exactly `ms` included: not older than it. */
function notOlderThan(at: number | undefined, nowMs: number, ms: number): boolean {
  return at !== undefined && Number.isFinite(nowMs) && Number.isFinite(ms) && nowMs - at <= ms;
}

function isHeld(screening: ScreeningDeps, u: InUse, nowMs: number): boolean {
  const state = screening.repo.subjectState(
    u.ref,
    screening.environment,
    nowMs,
    screening.maxAgeMs[periodOf(u.subject.kind)],
  );
  return state === "under_review" || state === "not_served";
}

/** Absent first, then the oldest. */
function oldestFirst(a: number | undefined, b: number | undefined): number {
  const x = a ?? Number.NEGATIVE_INFINITY;
  const y = b ?? Number.NEGATIVE_INFINITY;
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * One run of the re-check at `nowMs`, stopping between two accounts once `signal` is set. Zeros
 * where the checks enforce nothing.
 */
export async function recheckScreenings(
  deps: RecheckDeps,
  nowMs: number,
  signal?: AbortSignal,
): Promise<RecheckCounts> {
  const counts: RecheckCounts = {
    subjects: 0,
    screened: 0,
    hits: 0,
    errors: 0,
    unread: 0,
    stale: 0,
    staleNames: 0,
    staleWallets: 0,
  };
  if (!deps.screening.enforce) return counts;
  // The run's one clock: the checks write their verdicts at it.
  const screening: ScreeningDeps = { ...deps.screening, now: () => nowMs };
  const { repo } = screening;

  try {
    const erased = repo.eraseSealedNamesBefore(nowMs - SEALED_NAME_MAX_MS);
    if (erased > 0) opsLog("screening_names_expired", { count: erased });
  } catch {
    // Left to the next run. Nothing of the error is kept: its text could carry a name.
    opsLog("screening_names_not_expired", { level: "warn" });
  }

  const inUse: InUse[] = [];
  // The failed reads by what failed, for the stale line; their sum is `counts.unread`.
  const unread = { wallets: 0, names: 0, accounts: 0 };
  for (const tenantId of repo.tenants(screening.environment)) {
    if (signal?.aborted) break;
    try {
      const read = await subjectsInUse(deps, tenantId, nowMs);
      counts.errors += read.readErrors;
      counts.unread += read.readErrors;
      unread.wallets += read.unreadWallets;
      unread.names += read.unreadNames;
      for (const subject of read.subjects)
        inUse.push({
          tenantId,
          subject,
          ref: { tenantId, kind: subject.kind, key: subjectKey(subject) },
        });
    } catch {
      // The account could not be read: none of its subjects is checked this run.
      counts.errors += 1;
      counts.unread += 1;
      unread.accounts += 1;
    }
  }
  counts.subjects = inUse.length;

  const due = inUse
    .filter((u) => !isHeld(screening, u, nowMs))
    .map((u) => ({ ...u, at: repo.latestScreened(u.ref, screening.environment)?.at }))
    .filter((u) => !youngerThan(u.at, nowMs, screening.recheckMs[periodOf(u.subject.kind)]))
    .sort((a, b) => oldestFirst(a.at, b.at))
    .slice(0, SCREENING_RECHECK_LIMIT);
  // Account by account, in the order of each one's oldest subject.
  const byTenant = new Map<string, Subject[]>();
  for (const u of due) {
    const subjects = byTenant.get(u.tenantId) ?? [];
    subjects.push(u.subject);
    byTenant.set(u.tenantId, subjects);
  }
  for (const [tenantId, subjects] of byTenant) {
    if (signal?.aborted) break;
    try {
      const checked = await ensureScreened(screening, tenantId, subjects, "recheck");
      counts.screened += checked.screened;
      counts.hits += checked.hits;
      counts.errors += checked.errors;
    } catch {
      counts.errors += subjects.length;
    }
  }

  // A stopped run sent only part of what was due: the rest is not late, and no line says it is.
  if (signal?.aborted) return counts;

  // A held subject is not sent until an operator decides: its age says nothing of the provider.
  for (const u of inUse) {
    if (isHeld(screening, u, nowMs)) continue;
    const period = periodOf(u.subject.kind);
    const at = repo.latestScreened(u.ref, screening.environment)?.at;
    if (notOlderThan(at, nowMs, screening.recheckMs[period] + DAY_MS)) continue;
    counts.stale += 1;
    if (period === "name") counts.staleNames += 1;
    else counts.staleWallets += 1;
  }
  if (counts.stale > 0 || counts.unread > 0)
    opsLog("screening_stale", {
      level: "error",
      severity: "CRITICAL",
      count: counts.stale,
      nameCount: counts.staleNames,
      walletCount: counts.staleWallets,
      unreadCount: counts.unread,
      unreadWallets: unread.wallets,
      unreadNames: unread.names,
      unreadAccounts: unread.accounts,
    });
  return counts;
}
