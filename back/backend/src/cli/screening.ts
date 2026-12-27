import type Database from "better-sqlite3";
import type { Command } from "commander";
import { getAddress, isAddress } from "viem";
import { accountIdFromStored, accountIdLower, sameAccount } from "../accounts/accountId";
import type { Config } from "../config/env";
import { currentRecord } from "../identity/state";
import { CUSTOMER_PROVIDER } from "../legalBody/provider";
import { opsLog } from "../observability/opsLog";
import { SqliteAccountRepository } from "../persistence/accountRepository";
import { SqliteCompanyCheckRepository } from "../persistence/companyCheckRepository";
import { SqliteCompanyDeclarationRepository } from "../persistence/companyDeclarationRepository";
import { SqliteCompanyRepository } from "../persistence/companyRepository";
import { SqliteIdentityRepository } from "../persistence/identityRepository";
import { type BindingState, SqliteLegalBodyRepository } from "../persistence/legalBodyRepository";
import {
  type NewDecision,
  ScreeningDecisionRefused,
  type ScreeningRow,
  SqliteScreeningRepository,
  type SubjectState,
} from "../persistence/screeningRepository";
import { ensureScreened } from "../screening/screen";
import { SEALED_NAME_MAX_MS, openCheckedName } from "../screening/sealedName";
import {
  type Subject,
  canonicalName,
  namesOfCompany,
  periodOf,
  subjectKey,
} from "../screening/subjects";
import { type ScreeningDeps, screeningWiringOf } from "../screening/wiring";
import { ACCOUNT_ARG_HELP, resolveAccountArg } from "./accountArg";
import {
  CHECK_ID,
  OPERATOR_NAME,
  hasTables,
  oneOf,
  osUser,
  parseOperator,
  parseReason,
  print,
  refuse,
  withDatabase,
  withDatabaseAsync,
} from "./operator";

/**
 * THE OPERATOR'S COMMANDS over the checks of names and wallets (`screenings`): list the rows,
 * show one, decide a possible match (clear it or confirm it), and run one check by hand.
 *
 * Every command opens the database itself, through the configuration, prints ONE JSON object on
 * success and throws on a refusal (the entry point prints the message and exits non-zero). None
 * migrates: on a database the API of this build has not started on, each says so.
 *
 * - `screening:list` prints ids, kinds, moments, results, dates and decisions: never a name, an
 *   address, a key or the account. `screening:show` is the only command that prints a subject (a
 *   wallet's address; for a company name, the name the check sent, opened from the copy sealed
 *   for the hit, else the name as the company's row holds it; for the Guardian's name, only where
 *   to read it), and neither writes an ops line. Which copy is opened is read from the hit's
 *   latest decision: `confirmed`, whatever its age; none, within `SEALED_NAME_MAX_DAYS` only;
 *   `cleared`, never, even when a copy is still there. On a company name's row, `sealedName` says
 *   where the name came from: `shown`, `none`, `expired` or `unreadable`. On a company name's row
 *   with no readable copy whose name no company holds,
 *   `--name` says whether the name the customer tried is the one checked, without printing it.
 * - `screening:clear` and `screening:confirm` name a hit by its id, so a stale view or a line
 *   replayed from the shell history is refused by the row itself. Without `--yes` they print what
 *   they would write, refused where the write would be, and write nothing. With it: one decided
 *   row and one `screening_decided` line, which carries ids, the decision, the reason code and the
 *   operator, never a reason's text. A clearance erases the name kept for its hit; a confirmation
 *   keeps it. The dry run prints `wouldEraseName`, a written decision `nameErased`, a written
 *   confirmation `nameKept` too. A confirmation prints the lines to run for what the account
 *   already holds: nothing is revoked by this command.
 * - `screening:run` checks one wallet or one company's names at the moment `operator`, with the
 *   deployment's screeners: never skipped for age, and never sent while the subject is held.
 *   With `--yes` each verdict it writes carries the operator and the OS user, so a hold it raises
 *   has an author on its row, and `screening:show` prints them. It also writes one `screening_run`
 *   line (the kind, the counts, the operator and the OS user, never the subject or the account),
 *   even when a write fails. Without `--yes` it sends nothing and writes nothing.
 *
 * Rows are kept for ever: a reason holds no personal data. A sealed name is not a row: its hit's
 * clearance erases it, its confirmation keeps it, and the hourly re-check erases an undecided
 * hit's after `SEALED_NAME_MAX_DAYS`.
 */

export const CLEAR_REASON_CODES = [
  "not_the_listed_party",
  "list_entry_removed",
  "test_subject",
] as const;
export const CONFIRM_REASON_CODES = ["listed_party", "controlled_by_listed_party"] as const;

/** The full list prints the newest rows, up to this many; `--open` prints every open hit. */
const LIST_LIMIT = 200;

/** What the Guardian's name shows as: the name itself is `identity:show`'s to print. */
const PERSON_SUBJECT = "the Guardian's name of record";

const REASON_HELP = "why, at most 300 characters; kept for ever, so no personal data";
const NOTHING_WRITTEN = "nothing was written: run the same command with --yes to record this";
const NOTHING_SENT = "nothing was sent: run the same command with --yes to check now";

/**
 * The legal bodies that hold, or are about to hold, an address on the chain: what a confirmation
 * names for revocation. A draft, an abandoned order and a lapsed reservation hold nothing there.
 */
const BODY_ON_CHAIN: ReadonlySet<BindingState> = new Set([
  "reserved",
  "deployed",
  "linked",
  "broken",
  "superseded",
]);

/** From the worst to the best: the state a company's names add up to is the worst of them. */
const STATE_ORDER: readonly SubjectState[] = ["not_served", "under_review", "pending", "clear"];

function assertTable(db: Database.Database): void {
  if (!hasTables(db, ["screenings", "screening_names"]))
    refuse(
      "the screenings table is not here yet: start the API of this build once, then check again",
    );
}

/** A screening id as the operator types it. */
export function parseScreeningId(value: string): number {
  if (!CHECK_ID.test(value))
    refuse("<screeningId> must be a screening id, as screening:list prints it");
  return Number(value);
}

function screeningIdOf(id: number): number {
  if (!Number.isSafeInteger(id) || id < 1)
    refuse("<screeningId> must be a screening id, as screening:list prints it");
  return id;
}

/**
 * The account as the source tables keep it: a new id as it is, a legacy one checksummed. The
 * screenings table keys it in lower case, and the companies are found by the exact spelling. Text
 * that is no account id is kept as it is, and then finds nothing.
 */
function sourceTenant(tenantId: string): string {
  return accountIdFromStored(tenantId) ?? tenantId;
}

/** A wallet row's key, checksummed: a wallet, never read as an account. A key that is no address
 *  is kept as it is. */
function walletOfKey(key: string): string {
  return isAddress(key, { strict: false }) ? getAddress(key) : key;
}

/** A repository's refusal of a decision, as the operator's commands refuse: one prefix. */
function asRefusal<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ScreeningDecisionRefused) refuse(err.message.replace(/^refusing: /, ""));
    throw err;
  }
}

const isoOf = (at: number): string => new Date(at).toISOString();

/** A row as the list prints it: ids, kinds, moments, results, dates and decisions only. */
function rowOf(repo: SqliteScreeningRepository, row: ScreeningRow): Record<string, unknown> {
  const isHit = row.act === "screened" && row.result === "hit";
  return {
    screeningId: row.screeningId,
    act: row.act,
    kind: row.kind,
    moment: row.moment,
    result: row.result,
    partial: row.partial,
    at: isoOf(row.at),
    /** A hit's latest decision, or null. */
    decision: isHit ? (repo.latestDecision(row.screeningId)?.result ?? null) : null,
    /** The clearance that carries this hit, which then holds nobody; or null. */
    carried: row.carriedFrom,
    /** The hit a decision decides; null on a verdict. */
    decides: row.decides,
  };
}

function decisionOf(row: ScreeningRow): Record<string, unknown> {
  return {
    screeningId: row.screeningId,
    decides: row.decides,
    result: row.result,
    reasonCode: row.reasonCode,
    reason: row.reason,
    operator: row.operator,
    operatorOsUser: row.operatorOsUser,
    at: isoOf(row.at),
  };
}

// ── screening:list ───────────────────────────────────────────────────────────────────────────

export function listScreenings(
  db: Database.Database,
  _cfg: Config,
  opts: { open?: boolean; tenant?: string },
): { screenings: Record<string, unknown>[] } {
  assertTable(db);
  // The rows keep the account in lower case: a new id is already, a legacy one is lowered.
  const tenant =
    opts.tenant === undefined
      ? undefined
      : accountIdLower(resolveAccountArg(new SqliteAccountRepository(db), opts.tenant));
  const repo = new SqliteScreeningRepository(db);
  const rows =
    opts.open === true
      ? repo.listOpen().filter((r) => tenant === undefined || r.tenantId === tenant)
      : repo.list({ tenantId: tenant, limit: LIST_LIMIT });
  return { screenings: rows.map((r) => rowOf(repo, r)) };
}

// ── screening:show ───────────────────────────────────────────────────────────────────────────

/**
 * The company of the account that holds this name now, with the name as its row holds it; null
 * when none does. Usually the door refused the act before the name was stored (every door checks
 * the names before it writes anything); less often the names were changed since.
 */
function companyHolding(
  db: Database.Database,
  tenantId: string,
  key: string,
): { companyId: string; name: string } | null {
  const declarations = new SqliteCompanyDeclarationRepository(db);
  for (const company of new SqliteCompanyRepository(db).listByTenant(tenantId)) {
    const declaration =
      company.provider === CUSTOMER_PROVIDER ? declarations.find(company.companyId) : undefined;
    const name = namesOfCompany(company, declaration).find(
      (n) => subjectKey({ kind: "company_name", name: n }) === key,
    );
    if (name !== undefined) return { companyId: company.companyId, name };
  }
  return null;
}

/** Where a company name's subject came from: its sealed copy, or not, and why. */
type SealedNameState = "shown" | "none" | "expired" | "unreadable";

/**
 * A company name's subject. With a sealed copy that opens on this box for this row, of a hit whose
 * latest decision is `confirmed` whatever its age, or of an undecided one within
 * `SEALED_NAME_MAX_DAYS`: the name the check sent, and the account's company that holds it now,
 * or null. Otherwise what the company's row holds (`companyHolding`), and the reason in
 * `sealedName`. The latest decision is read, never assumed: a cleared hit keeps no name, so a copy
 * of one that is still there is not opened (`none`).
 */
function companyNameSubjectOf(
  db: Database.Database,
  cfg: Pick<Config, "pii">,
  repo: SqliteScreeningRepository,
  row: ScreeningRow,
  tenantId: string,
): { subject: { companyId: string | null; name: string } | null; sealedName: SealedNameState } {
  const holding = companyHolding(db, tenantId, row.key);
  const kept = repo.sealedNameOf(row.screeningId);
  if (kept === undefined) return { subject: holding, sealedName: "none" };
  const decision = repo.latestDecision(row.screeningId)?.result;
  if (decision === "cleared") return { subject: holding, sealedName: "none" };
  // Any copy but a confirmed hit's, written the closed way round: printed only when the age is a
  // finite number within the limit.
  if (decision !== "confirmed") {
    const age = Date.now() - kept.sealedAt;
    if (!(Number.isFinite(age) && age <= SEALED_NAME_MAX_MS))
      return { subject: holding, sealedName: "expired" };
  }
  const name = openCheckedName(cfg.pii, row, kept.sealed);
  if (name === undefined) return { subject: holding, sealedName: "unreadable" };
  return { subject: { companyId: holding?.companyId ?? null, name }, sealedName: "shown" };
}

/** A row's subject; a company name's with `sealedName`, no other kind's. */
function subjectOf(
  db: Database.Database,
  cfg: Pick<Config, "pii">,
  repo: SqliteScreeningRepository,
  row: ScreeningRow,
  tenantId: string,
): { subject: unknown; sealedName?: SealedNameState } {
  switch (row.kind) {
    case "wallet":
      return { subject: walletOfKey(row.key) };
    case "company_name":
      return companyNameSubjectOf(db, cfg, repo, row, tenantId);
    case "person":
      return { subject: PERSON_SUBJECT };
  }
}

/**
 * Whether a name the operator types is the name a company-name row checked: its key, as the doors
 * write it (canonical form, any case). For a hit with no readable sealed copy whose name no
 * company holds: the customer says which name they tried. The name is never echoed.
 */
function nameMatchesOf(row: ScreeningRow, name: string): boolean {
  if (row.kind !== "company_name") refuse("--name is taken on a company name's row only");
  if (canonicalName(name) === "") refuse("--name must not be empty");
  return subjectKey({ kind: "company_name", name }) === row.key;
}

export function showScreening(
  db: Database.Database,
  cfg: Config,
  id: number,
  opts: { name?: string } = {},
): Record<string, unknown> {
  assertTable(db);
  const screeningId = screeningIdOf(id);
  const repo = new SqliteScreeningRepository(db);
  const row = repo.find(screeningId);
  if (row === undefined) refuse(`there is no screening ${screeningId}`);
  const nameMatches = opts.name === undefined ? undefined : nameMatchesOf(row, opts.name);
  const tenantId = sourceTenant(row.tenantId);
  const { subject, sealedName } = subjectOf(db, cfg, repo, row, tenantId);
  return {
    ...rowOf(repo, row),
    tenantId,
    subject,
    ...(sealedName === undefined ? {} : { sealedName }),
    provider: row.provider,
    providerScope: row.providerScope,
    matches: row.matches,
    // Who ran a check by hand, on a verdict `screening:run` wrote; a decision's are in `decisions`.
    ...(row.act === "screened" && row.operator !== null
      ? { operator: row.operator, operatorOsUser: row.operatorOsUser }
      : {}),
    decisions: repo.decisionsOf(row.screeningId).map(decisionOf),
    ...(nameMatches === undefined ? {} : { nameMatches }),
  };
}

// ── screening:clear, screening:confirm ───────────────────────────────────────────────────────

/**
 * The lines to run after a confirmation, ids only, for what the account holds: each company not
 * abandoned and not already revoked, each legal body on the chain not already revoked, and the
 * identity record when `identity:revoke` would take it (a passed latest check, or the pass a
 * renewal under way still counts).
 */
function revokeLines(db: Database.Database, tenantId: string): string[] {
  const checks = new SqliteCompanyCheckRepository(db);
  const companies = new SqliteCompanyRepository(db)
    .listByTenant(tenantId)
    .filter((c) => c.status !== "abandoned" && checks.latest(c.companyId)?.result !== "revoked")
    .map((c) => `company:revoke ${c.companyId}`);
  const bodies = new SqliteLegalBodyRepository(db);
  const open = bodies
    .listByTenant(tenantId)
    .filter((b) => BODY_ON_CHAIN.has(b.bindingState) && !bodies.isRevoked(b.legalBodyId))
    .map((b) => `legal-body:revoke ${b.legalBodyId}`);
  const identity = new SqliteIdentityRepository(db);
  const revocable =
    identity.latest(tenantId)?.status === "passed" ||
    currentRecord(identity, tenantId, Date.now()) !== undefined;
  return [...companies, ...open, ...(revocable ? [`identity:revoke ${tenantId}`] : [])];
}

export function decideScreening(
  db: Database.Database,
  _cfg: Config,
  decision: "cleared" | "confirmed",
  id: number,
  opts: { reasonCode: string; reason: string; operator: string; yes?: boolean },
): Record<string, unknown> {
  assertTable(db);
  const screeningId = screeningIdOf(id);
  const operator = parseOperator(opts.operator);
  const reasonCode = oneOf<string>(
    "--reason-code",
    opts.reasonCode,
    decision === "cleared" ? CLEAR_REASON_CODES : CONFIRM_REASON_CODES,
  );
  const reason = parseReason(opts.reason);
  const row: NewDecision = {
    decides: screeningId,
    result: decision,
    reasonCode,
    reason,
    operator,
    operatorOsUser: osUser(),
    at: Date.now(),
  };
  const repo = new SqliteScreeningRepository(db);
  // Read before the write: a clearance's row erases the hit's sealed name, in the database; a
  // confirmation's keeps it.
  const keepsName = repo.sealedNameOf(screeningId) !== undefined;

  if (opts.yes !== true) {
    // Refused wherever the write would be, and nothing written.
    asRefusal(() => repo.previewDecision(row));
    const { at: _at, ...wouldWrite } = row;
    return {
      recorded: false,
      wouldWrite,
      wouldEraseName: keepsName && decision === "cleared",
      next: NOTHING_WRITTEN,
    };
  }

  const written = asRefusal(() => repo.appendDecision(row));
  opsLog("screening_decided", { screeningId, decision, reasonCode, operator });
  return {
    recorded: true,
    decision: decisionOf(written),
    // There was a name, and there is none now.
    nameErased: keepsName && repo.sealedNameOf(screeningId) === undefined,
    // A confirmation: the name is still there, sealed.
    ...(decision === "confirmed" ? { nameKept: repo.sealedNameOf(screeningId) !== undefined } : {}),
    hold: repo.tenantHold(written.tenantId),
    ...(decision === "confirmed" ? { next: revokeLines(db, sourceTenant(written.tenantId)) } : {}),
  };
}

// ── screening:run ────────────────────────────────────────────────────────────────────────────

interface RunOptions {
  tenant: string;
  wallet?: string;
  company?: string;
  operator: string;
  yes?: boolean;
}

/** What is checked: one wallet, or one company's names (the account's own company only). */
function targetOf(
  db: Database.Database,
  tenantId: string,
  opts: RunOptions,
): { kind: Subject["kind"]; companyId?: string; subjects: Subject[] } {
  if (opts.wallet !== undefined) {
    let address: string;
    try {
      address = getAddress(opts.wallet);
    } catch {
      return refuse("--wallet must be a wallet address");
    }
    return { kind: "wallet", subjects: [{ kind: "wallet", address }] };
  }
  const companyId = opts.company as string;
  const company = new SqliteCompanyRepository(db).find(companyId);
  if (company === undefined || !sameAccount(company.tenantId, tenantId))
    refuse(`no company ${companyId} of this account`);
  const declaration =
    company.provider === CUSTOMER_PROVIDER
      ? new SqliteCompanyDeclarationRepository(db).find(companyId)
      : undefined;
  const names = namesOfCompany(company, declaration);
  if (names.length === 0) refuse(`company ${companyId} has no name to check`);
  return {
    kind: "company_name",
    companyId,
    subjects: names.map((name) => ({ kind: "company_name", name })),
  };
}

/**
 * One check by hand. `screening` is the deployment's checks (`screeningWiringOf`) unless a caller
 * hands its own. Prints the counts and the state the subjects add up to (the worst of a company's
 * names), never the address or a name. With `--yes`, each verdict it writes carries the operator
 * and the OS user, and one `screening_run` line: the kind, the counts, the operator and the OS user
 * (`failed: true` instead of the counts when a write threw).
 */
export async function runScreening(
  db: Database.Database,
  cfg: Config,
  opts: RunOptions,
  screening?: ScreeningDeps,
): Promise<Record<string, unknown>> {
  assertTable(db);
  const tenantId = resolveAccountArg(new SqliteAccountRepository(db), opts.tenant);
  const operator = parseOperator(opts.operator);
  if ((opts.wallet === undefined) === (opts.company === undefined))
    refuse("give exactly one of --wallet and --company");
  const deps = screening ?? screeningWiringOf(cfg, db);
  if (!deps.enforce) refuse("this deployment checks nothing");
  const target = targetOf(db, tenantId, opts);
  const shown = {
    kind: target.kind,
    ...(target.companyId === undefined ? {} : { companyId: target.companyId }),
    subjects: target.subjects.length,
  };

  if (opts.yes !== true)
    return {
      ran: false,
      wouldCheck: { ...shown, moment: "operator" },
      operator,
      next: NOTHING_SENT,
    };

  // The OS user is read before anything is sent: a run that cannot record it sends nothing.
  const operatorOsUser = osUser();
  // At the moment `operator`: never skipped for age; a held subject is sent to nobody. Each
  // verdict written carries the operator and the OS user.
  let tally: Awaited<ReturnType<typeof ensureScreened>>;
  try {
    tally = await ensureScreened(deps, tenantId, target.subjects, "operator", {
      operator,
      operatorOsUser,
    });
  } catch (err) {
    // Some verdicts may be written already: the run is attributed all the same.
    opsLog("screening_run", { kind: target.kind, failed: true, operator, operatorOsUser });
    throw err;
  }
  opsLog("screening_run", { kind: target.kind, ...tally, operator, operatorOsUser });
  const nowMs = (deps.now ?? Date.now)();
  const states = target.subjects.map((s) =>
    deps.repo.subjectState(
      { tenantId, kind: s.kind, key: subjectKey(s) },
      deps.environment,
      nowMs,
      deps.maxAgeMs[periodOf(s.kind)],
    ),
  );
  const state = STATE_ORDER.find((st) => states.includes(st)) ?? "pending";
  return { ran: true, ...shown, ...tally, state, operator };
}

// ── Registration ─────────────────────────────────────────────────────────────────────────────

interface DecisionOptions {
  reasonCode: string;
  reason: string;
  operator: string;
  yes?: boolean;
}

export function registerScreeningCommands(program: Command): void {
  program
    .command("screening:list")
    .description(
      `list the checks of names and wallets and the decisions on them, newest first (the newest ${LIST_LIMIT}); with --open, the possible matches that hold an account, oldest first. Ids, kinds, moments, results, dates and decisions: never a name or an address. Writes no ops line`,
    )
    .option("--open", "only the possible matches that hold an account")
    .option("--tenant <tenantId>", ACCOUNT_ARG_HELP)
    .action((opts: { open?: boolean; tenant?: string }) =>
      withDatabase((db, _docStoreDir, cfg) => print(listScreenings(db, cfg, opts))),
    );

  program
    .command("screening:show")
    .argument("<screeningId>", "the row, as screening:list prints it")
    .description(
      "show one row with its subject (the only command that prints a wallet's address or a company's name; for a company name, the name the check sent, kept sealed until the hit is cleared, or for 30 days if nobody decides it; a confirmed hit keeps it), the provider, the entries matched and their scores, and the decisions. sealedName says where a company name came from: shown, none, expired or unreadable. Writes no ops line",
    )
    .option(
      "--name <text>",
      "a company name's row only: the name the customer says they tried; prints nameMatches, whether it is the name this row checked (in any case and spacing), and never the name",
    )
    .action((id: string, opts: { name?: string }) => {
      const screeningId = parseScreeningId(id);
      withDatabase((db, _docStoreDir, cfg) => print(showScreening(db, cfg, screeningId, opts)));
    });

  const decision = (
    name: string,
    result: "cleared" | "confirmed",
    description: string,
    codes: readonly string[],
  ): void => {
    program
      .command(name)
      .argument("<screeningId>", "the possible match, as screening:list --open prints it")
      .description(`${description}. Rows are kept for ever: no personal data in the reason`)
      .requiredOption("--reason-code <code>", codes.join(", "))
      .requiredOption("--reason <text>", REASON_HELP)
      .requiredOption("--operator <name>", `who decides: ${OPERATOR_NAME.source}`)
      .option("--yes", "confirm: record the decision")
      .action((id: string, opts: DecisionOptions) => {
        const screeningId = parseScreeningId(id);
        withDatabase((db, _docStoreDir, cfg) =>
          print(decideScreening(db, cfg, result, screeningId, opts)),
        );
      });
  };

  decision(
    "screening:clear",
    "cleared",
    "clear a possible match: it is not the listed party, the hold it puts on the account lifts, and the name kept for it is erased",
    CLEAR_REASON_CODES,
  );
  decision(
    "screening:confirm",
    "confirmed",
    "confirm a possible match: the account is not served from then on, the name kept for it stays sealed (a later clear of the same hit erases it), and the lines to revoke what it holds are printed (nothing is revoked by this command)",
    CONFIRM_REASON_CODES,
  );

  program
    .command("screening:run")
    .description(
      "check one wallet, or one company's names, now, at the moment operator, with this deployment's checks; a subject on hold is not sent. Prints the counts and the state, never the address or the name. With --yes, writes one screening_run ops line with the counts, the operator and the OS user. A wrong --tenant holds the wrong account: --wallet is recorded under --tenant, whatever the address",
    )
    .requiredOption("--tenant <tenantId>", ACCOUNT_ARG_HELP)
    .option("--wallet <address>", "the wallet to check")
    .option("--company <companyId>", "the company of this account whose names to check")
    .requiredOption("--operator <name>", `who checks: ${OPERATOR_NAME.source}`)
    .option("--yes", "confirm: send the check now")
    .action((opts: RunOptions) =>
      withDatabaseAsync(async (db, _docStoreDir, cfg) => print(await runScreening(db, cfg, opts))),
    );
}
