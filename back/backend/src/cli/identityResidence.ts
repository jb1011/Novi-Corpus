import type Database from "better-sqlite3";
import type { Command } from "commander";
import { accountIdFromStored } from "../accounts/accountId";
import { type WorldIdDeps, buildWorldIdDeps } from "../api/routes/worldId";
import { type Config, legalBodyEnvironment } from "../config/env";
import {
  type PartyAddressReading,
  type ResidenceDecision,
  type ResidenceDeclaration,
  type ResidenceDeps,
  currentDeclaration,
  declarationStanding,
  readPartyAddress,
  residenceDiffersFromDocument,
  residenceException,
  residenceHold,
  residenceServed,
  residenceStanding,
} from "../identity/residence";
import { residencePlaceOf } from "../identity/residenceDoors";
import { SYSTEM_ACTOR } from "../identity/sweep";
import { type GuardianScopeMode, guardianScopeMode } from "../legalBody/guardianScope";
import { legalTextsOf } from "../legalBody/texts/sets";
import { opsLog } from "../observability/opsLog";
import { SqliteAccountRepository } from "../persistence/accountRepository";
import {
  type FormationPartyRepository,
  SqliteFormationPartyRepository,
} from "../persistence/formationPartyRepository";
import {
  type GuardianIdentityCheck,
  SqliteIdentityRepository,
} from "../persistence/identityRepository";
import {
  type ResidenceException,
  SqliteResidenceRepository,
  validateResidenceDecision,
  validateResidenceException,
} from "../persistence/residenceRepository";
import { SqliteWorldStore } from "../persistence/worldStore";
import { ACCOUNT_ARG_HELP, resolveAccountArg } from "./accountArg";
import {
  OPERATOR_NAME,
  hasTables,
  osUser,
  parseOperator,
  parseReason,
  print,
  refuse,
  withDatabase,
} from "./operator";

/**
 * THE OPERATOR'S SIDE OF WHERE THE GUARDIAN LIVES: what `identity:record` and `identity:show` read
 * of the Guardian's declarations, the listing of the Guardians an operator should look at
 * (`identity:residences --flagged`, `--held` and `--excepted`), the operator's decision on a held
 * answer (`identity:residence-accept` and `identity:residence-refuse`), and the operator's
 * exception for a named account and one exact place this build does not serve, and its withdrawal
 * (`identity:residence-exception` and `identity:residence-exception-withdraw`). What the
 * declarations, the decisions and the exceptions add up to is `identity/residence.ts`'s; the
 * declarations are the residence doors' rows (`identity/residenceDoors.ts`), the decisions and the
 * exceptions these commands'. `identity:show` and `--flagged` also read the addresses the Guardian
 * gave for a filing against the current declaration, through one narrow read of the party rows
 * (`addressesOf`: four columns, never a name or a contact).
 *
 * The commands follow the identity commands' rules (`cli/identity.ts`): each opens the database
 * through the configuration and prints one JSON object; the two decisions and the exception's two
 * commands print what they would write and write nothing without `--yes`, read and write in one
 * immediate transaction, and write the operator's name and the OS user on the row, with one ops
 * line of ids and the operator. The decisions also hold `--expect-latest` to the tenant's latest
 * declaration. No ops line holds a country, a state or a reason; the listing prints ids, codes and
 * times only, and the place of an exception is printed on the operator's terminal alone. A reason
 * is kept for ever: it holds no personal data, as the screening's reasons hold none.
 */

const REASON_HELP =
  "why, at most 300 characters; kept for ever, so no personal data, never a name or a place";
const EXPECT_LATEST_HELP = "the tenant's latest declaration id, as identity:show prints it";
const NEXT = "nothing was written: run the same command with --yes to record this";
/** No operator decides under the name the system writes its own rows under. */
const RESERVED_OPERATOR = {
  name: SYSTEM_ACTOR,
  purpose: "the system's own rows, and a decision is an operator's",
};
const DECLARATION_ID = /^[1-9][0-9]{0,15}$/;

/** `identity:record`'s refusal of a Guardian without a current declaration in scope. */
const NOT_IN_SCOPE =
  "this Guardian has not declared where they live, or lives where the service is not offered: the declaration comes first, in the browser";
/** `identity:record`'s refusal of a Guardian whose answer waits for an operator. */
const HELD =
  "this Guardian's declaration waits for an operator's decision (identity:residence-accept or identity:residence-refuse)";

// ── what the deployment asks, and the rows ─────────────────────────────────────────────────────

/**
 * What this deployment asks of the Guardian, read as the identity check reads it: the pair of texts
 * the configuration names, the deployment's environment, and the switch.
 */
export function guardianScopeModeOf(cfg: Config): GuardianScopeMode {
  return guardianScopeMode(
    legalTextsOf(cfg.legalBodyAgreementVersion),
    legalBodyEnvironment(cfg),
    cfg.legalBodyGuardianScopeOnSandbox ?? false,
  );
}

/** The tables the record of where the Guardian lives reads and writes, which the API's migration
 *  creates. */
const RESIDENCE_TABLES = [
  "guardian_residence_declarations",
  "guardian_residence_decisions",
  "guardian_residence_exceptions",
] as const;

/**
 * The Guardian's declarations on `db`, read with the deployment's environment. The repository
 * prepares every statement when built, so on a database the API of this build has not started on
 * (it migrates at its start; a command never does) this refuses first and says so, instead of
 * failing on a SQLite error.
 */
export function residenceDepsOf(db: Database.Database, cfg: Config): ResidenceDeps {
  if (!hasTables(db, RESIDENCE_TABLES))
    refuse(
      "the tables of where the Guardian lives are not here yet: start the API of this build once, then run this again",
    );
  return { repo: new SqliteResidenceRepository(db), environment: legalBodyEnvironment(cfg) };
}

/** The World deps the declarations are held to (`agreesWithWorld`), where World ID is wired. */
export function worldOf(db: Database.Database, cfg: Config): WorldIdDeps | undefined {
  return cfg.world ? buildWorldIdDeps(cfg.world, new SqliteWorldStore(db)) : undefined;
}

/** A declaration as the operator reads it: the row's own fields, never its nullifier. */
export function shownDeclaration(d: ResidenceDeclaration): Record<string, unknown> {
  return {
    declarationId: d.declarationId,
    country: d.country,
    region: d.region,
    declaredAt: d.declaredAt,
    served: d.served,
    wordingVersion: d.wordingVersion,
    noticeVersion: d.noticeVersion,
    environment: d.environment,
  };
}

/** An operator's exception, or its withdrawal, as the operator reads it: the row's own fields. */
function shownException(e: ResidenceException): Record<string, unknown> {
  return {
    exceptionId: e.exceptionId,
    country: e.country,
    region: e.region,
    act: e.act,
    reason: e.reason,
    operator: e.operator,
    operatorOsUser: e.operatorOsUser,
    environment: e.environment,
    decidedAt: e.decidedAt,
  };
}

function shownDecision(d: ResidenceDecision): Record<string, unknown> {
  return {
    decisionId: d.decisionId,
    declarationId: d.declarationId,
    decision: d.decision,
    reason: d.reason,
    operator: d.operator,
    operatorOsUser: d.operatorOsUser,
    decidedAt: d.decidedAt,
  };
}

/** What `--expect-latest` names: the tenant's latest declaration of any environment, the one a
 *  decision must name (the repository's rule), or `none`. */
function latestDeclarationId(deps: ResidenceDeps, tenantId: string): number | undefined {
  return deps.repo.declarations(tenantId).at(-1)?.declarationId;
}

/**
 * The identity document's country, as the comparison reads it: that of the tenant's latest
 * identity row, written on this deployment's environment, that names one; else null.
 */
function documentCountryOf(
  rows: readonly GuardianIdentityCheck[],
  environment: "sandbox" | "production",
): string | null {
  const named = rows.filter((r) => r.environment === environment && r.documentCountry !== null);
  return named.at(-1)?.documentCountry ?? null;
}

/** What the operator's commands read of the party rows: the four columns of each address the
 *  Guardian gave for a filing (`addressesOf`), and nothing else of them. */
export type PartyAddresses = Pick<FormationPartyRepository, "addressesOf">;

/** The addresses given for a filing on `db`, as the operator's commands read them. */
export function partyAddressesOf(db: Database.Database): PartyAddresses {
  return new SqliteFormationPartyRepository(db);
}

/** An address given for a filing as the operator reads it: its ids, its country, the state's
 *  code read from it (or null), and how it reads against the current declaration. */
export interface ShownPartyAddress {
  partyId: string;
  companyId: string | null;
  country: string;
  state: string | null;
  reading: PartyAddressReading;
}

/**
 * The addresses the tenant gave for a filing that we still hold, each read against the current
 * declaration (`readPartyAddress`, which changes nothing of what was typed). Read only while the
 * declaration is of a place this build serves (`residenceServed`), a held or refused answer
 * included, or of a place the account's live exception lets through (the standing's `excepted`,
 * `declarationStanding`); else none, and the rows are not read. Never the street, the city, the
 * postal code or the text typed for the state: the state is the code read, or null.
 */
function readPartyAddresses(
  deps: ResidenceDeps,
  parties: PartyAddresses,
  current: ResidenceDeclaration | undefined,
  tenantId: string,
): ShownPartyAddress[] {
  if (current === undefined) return [];
  if (
    !residenceServed(current.country, current.region) &&
    !declarationStanding(deps, current).excepted
  )
    return [];
  return parties.addressesOf(tenantId).map((address) => {
    const { reading, state } = readPartyAddress(current, address);
    return {
      partyId: address.partyId,
      companyId: address.companyId,
      country: address.country,
      state,
      reading,
    };
  });
}

// ── identity:record ─────────────────────────────────────────────────────────────────────────

/**
 * `identity:record`'s rule on where the Guardian lives, read inside its transaction: on a
 * deployment that asks (`required`), a result that is not a failure needs the Guardian's current
 * declaration, of a place this build serves with no operator's refusal on it, or of a place the
 * account's live exception lets through, else refused (the declaration comes first, in the
 * browser); one that waits for an operator's decision is refused with its own line. So the
 * operator's path writes no identity record for a Guardian out of scope, or for one whose answer
 * is held, as the start opens no check for them. Returns the declaration, which the dry run
 * prints; undefined where nothing is asked.
 */
export function assertResidenceRecordable(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  tenantId: string,
  required: boolean,
): ResidenceDeclaration | undefined {
  if (!required) return undefined;
  const standing = residenceStanding(deps, world, tenantId);
  if (standing.state === "held") refuse(HELD);
  if (standing.state !== "served") refuse(NOT_IN_SCOPE);
  return standing.declaration;
}

// ── identity:show ───────────────────────────────────────────────────────────────────────────

/**
 * `identity:show`'s `residence`: the current declaration (`currentDeclaration`, or null),
 * `standing` (what the doors read: `none`, `not_served`, `held`, `refused` or `served`), `held`
 * (it waits for an operator's decision), `excepted` (the standing's: served because the account's
 * live exception lets its place through), `differsFromDocument` (the declaration names another
 * country than the document of the latest identity row that names one; null without either),
 * `expectLatest` (what the two decisions take), `history` (every declaration, of every
 * environment, oldest first), `decisions` (every operator's decision on a held answer),
 * `exceptions` (every operator's exception of the tenant and every withdrawal, of every
 * environment, oldest first, each with its place) and `parties` (each address the Guardian gave
 * for a filing that we still hold, read against the current declaration, as `{ partyId,
 * companyId, country, state, reading }`; empty without a current declaration in the scope or let
 * through by an exception: `readPartyAddresses`). With the exception's two commands, the only
 * output of these commands that prints a place: the operator's terminal, never an ops line.
 */
export function shownResidence(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  identityRows: readonly GuardianIdentityCheck[],
  parties: PartyAddresses,
  tenantId: string,
): Record<string, unknown> {
  const standing = residenceStanding(deps, world, tenantId);
  const latest = latestDeclarationId(deps, tenantId);
  return {
    declaration: standing.declaration === undefined ? null : shownDeclaration(standing.declaration),
    standing: standing.state,
    held: standing.state === "held",
    excepted: standing.state !== "none" && standing.excepted,
    differsFromDocument: residenceDiffersFromDocument(
      standing.declaration,
      documentCountryOf(identityRows, deps.environment),
    ),
    expectLatest: latest === undefined ? "none" : String(latest),
    history: deps.repo.declarations(tenantId).map(shownDeclaration),
    decisions: deps.repo.decisions(tenantId).map(shownDecision),
    exceptions: deps.repo.exceptions(tenantId).map(shownException),
    parties: readPartyAddresses(deps, parties, standing.declaration, tenantId),
  };
}

// ── identity:residences ─────────────────────────────────────────────────────────────────────

export type ResidenceFlag =
  | "differs_from_document"
  | "served_after_not_served"
  | "not_served_after_served"
  | "declared_blocked_country"
  | "party_address_differs"
  | "party_address_not_served";

/**
 * The flags of one tenant, from the rows alone (the declarations of this deployment's
 * environment, the identity rows, the World row): `differs_from_document`, the current declaration
 * names another country than the document; `served_after_not_served`, the current declaration is
 * in this build's scope and the one before it was not, as the Guardian was answered then or as
 * this build reads its place (a place a later build dropped: the hold does not catch that case,
 * this list shows it); `not_served_after_served`, the reverse, the current declaration out of
 * scope after one the Guardian was answered served (the Guardian moved out; a place an
 * exception lets through is out of the scope here, so an account that moved from a served place to
 * its excepted one is flagged so); `declared_blocked_country`, any declaration of the tenant names
 * a country of the blocked set the identity record reads; and, while the current declaration is of
 * a place this build serves or one the account's live exception lets through
 * (`readPartyAddresses`), `party_address_differs` and `party_address_not_served`, any address the
 * Guardian gave for a filing that we still hold reads so against it (both when both occur). The
 * two are read from the rows against the CURRENT declaration, not from the lines the party doors
 * wrote: an address typed in the declared place, which wrote no line, is flagged once the Guardian
 * declares another place.
 */
function flagsOf(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  identityRows: readonly GuardianIdentityCheck[],
  parties: PartyAddresses,
  blockedCountries: ReadonlySet<string>,
  tenantId: string,
): { current: ResidenceDeclaration | undefined; flags: ResidenceFlag[] } {
  const rows = deps.repo.declarations(tenantId).filter((d) => d.environment === deps.environment);
  const current = currentDeclaration(deps, world, tenantId);
  const flags: ResidenceFlag[] = [];
  if (current !== undefined) {
    const documentCountry = documentCountryOf(identityRows, deps.environment);
    if (residenceDiffersFromDocument(current, documentCountry) === true)
      flags.push("differs_from_document");
    const before = rows.filter((d) => d.declarationId < current.declarationId).at(-1);
    if (before !== undefined) {
      const servedNow = residenceServed(current.country, current.region);
      const servedBefore = before.served && residenceServed(before.country, before.region);
      if (servedNow && !servedBefore) flags.push("served_after_not_served");
      if (!servedNow && before.served) flags.push("not_served_after_served");
    }
  }
  if (rows.some((d) => blockedCountries.has(d.country))) flags.push("declared_blocked_country");
  const readings = readPartyAddresses(deps, parties, current, tenantId).map((a) => a.reading);
  if (readings.includes("differs")) flags.push("party_address_differs");
  if (readings.includes("not_served")) flags.push("party_address_not_served");
  return { current, flags };
}

export interface ListResidencesOptions {
  flagged?: boolean;
  held?: boolean;
  excepted?: boolean;
}

/**
 * The tenant's live exceptions on this deployment's environment, in the order of their ids: for
 * each place the tenant holds a row of there, the latest row while it is a grant
 * (`residenceException`).
 */
function liveExceptions(deps: ResidenceDeps, tenantId: string): ResidenceException[] {
  const places = new Set<string>();
  const live: ResidenceException[] = [];
  for (const row of deps.repo.exceptions(tenantId)) {
    const place = `${row.country}/${row.region ?? ""}`;
    if (row.environment !== deps.environment || places.has(place)) continue;
    places.add(place);
    const granted = residenceException(deps, tenantId, row);
    if (granted !== undefined) live.push(granted);
  }
  return live.sort((a, b) => a.exceptionId - b.exceptionId);
}

/**
 * `--excepted`'s entries: one for each live exception of this deployment's environment
 * (`liveExceptions`), its tenant's first, with the grant's id, time and operator, and `covers`,
 * whether it is the exception that lets the tenant's current declaration through (the standing is
 * excepted, by the exception of exactly its place). Tenants in the order of their first
 * exception's row on this environment, a withdrawn one included. Never the place.
 */
function exceptedEntries(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
): Record<string, unknown>[] {
  return deps.repo.exceptedTenants(deps.environment).flatMap((stored) => {
    // The rows keep the account id in lower case; the World row is read under its spelling of
    // the session (a legacy id checksummed, a new id as it is).
    const tenantId = accountIdFromStored(stored) ?? stored;
    const standing = residenceStanding(deps, world, tenantId);
    const covering =
      standing.state !== "none" && standing.excepted
        ? residenceException(deps, tenantId, standing.declaration)
        : undefined;
    return liveExceptions(deps, tenantId).map((e) => ({
      tenantId,
      exceptionId: e.exceptionId,
      decidedAt: e.decidedAt,
      operator: e.operator,
      covers: e.exceptionId === covering?.exceptionId,
    }));
  });
}

/**
 * `identity:residences`: with `--flagged`, each tenant of this deployment's environment with at
 * least one flag (`flagsOf`), with its current declaration's id and time; with `--held`, each
 * tenant whose answer waits for an operator's decision, with the answer out of scope before it and
 * what the decisions take as `--expect-latest`; with `--excepted`, each live operator's exception
 * of this environment (`exceptedEntries`). Ids, codes and times, never a place. Tenants in the
 * order of their first declaration (with `--excepted`, of their first exception). Writes nothing
 * and no ops line.
 */
export function listResidences(
  db: Database.Database,
  cfg: Config,
  opts: ListResidencesOptions,
): Record<string, unknown> {
  const chosen = [opts.flagged, opts.held, opts.excepted].filter((given) => given === true);
  if (chosen.length !== 1)
    refuse("identity:residences takes exactly one of --flagged, --held and --excepted");
  const deps = residenceDepsOf(db, cfg);
  const world = worldOf(db, cfg);
  if (opts.excepted === true)
    return {
      listed: "excepted",
      environment: deps.environment,
      tenants: exceptedEntries(deps, world),
    };
  const identity = new SqliteIdentityRepository(db);
  const parties = partyAddressesOf(db);
  // The rows keep the account id in lower case; the World row is read under its spelling of the
  // session (a legacy id checksummed, a new id as it is).
  const tenants = deps.repo
    .declaredTenants(deps.environment)
    .map((t) => accountIdFromStored(t) ?? t);
  const listed =
    opts.flagged === true
      ? tenants.flatMap((tenantId) => {
          const { current, flags } = flagsOf(
            deps,
            world,
            identity.list(tenantId),
            parties,
            cfg.identity.blockedCountries,
            tenantId,
          );
          if (flags.length === 0) return [];
          return [
            {
              tenantId,
              declarationId: current?.declarationId ?? null,
              declaredAt: current?.declaredAt ?? null,
              flags,
            },
          ];
        })
      : tenants.flatMap((tenantId) => {
          const standing = residenceStanding(deps, world, tenantId);
          if (standing.state !== "held") return [];
          const { declaration } = standing;
          const notServed = deps.repo.latestNotServed(
            tenantId,
            deps.environment,
            declaration.declarationId,
          );
          return [
            {
              tenantId,
              declarationId: declaration.declarationId,
              declaredAt: declaration.declaredAt,
              notServedDeclarationId: notServed?.declarationId ?? null,
              expectLatest: String(latestDeclarationId(deps, tenantId)),
            },
          ];
        });
  return {
    listed: opts.flagged === true ? "flagged" : "held",
    environment: deps.environment,
    tenants: listed,
  };
}

// ── identity:residence-accept and identity:residence-refuse ─────────────────────────────────

export interface ResidenceDecisionOptions {
  reason?: string;
  operator?: string;
  expectLatest?: string;
  yes?: boolean;
}

function parseDeclarationId(value: string | undefined): number {
  if (value === undefined || !DECLARATION_ID.test(value))
    refuse("--expect-latest must be a declaration id, as identity:show prints it");
  return Number(value);
}

/** The repository's shape check, as a refusal: a dry run refuses whatever the append would. */
function shapeChecked<T>(validate: (row: T) => T, row: T): T {
  try {
    return validate(row);
  } catch (err) {
    return refuse(err instanceof Error ? err.message : String(err));
  }
}

/**
 * The operator's decision on a held answer (decision 4): in ONE immediate transaction, the
 * tenant's latest declaration against `--expect-latest` (a command typed against a view the
 * Guardian has since changed, or replayed from the shell history, is refused), the tenant's
 * standing (an answer held for an operator, or one an operator refused, is decided, and a refusal
 * also takes one an operator accepted: so an acceptance after a refusal opens the gate, and a
 * refusal after an acceptance closes it), and with `--yes` one row in
 * `guardian_residence_decisions`, with the operator's name and the OS user. Then one ops line:
 * ids and the operator, never a place or the reason.
 *
 * An account let through by an operator's exception for its place is decided by neither: the
 * gate does not read the hold there (`declarationStanding`), so a decision would change nothing
 * the doors read. Both refuse it, dry run or not, and name the withdrawal that closes it.
 */
export function decideResidence(
  db: Database.Database,
  cfg: Config,
  decision: "accepted" | "refused",
  tenantArg: string,
  opts: ResidenceDecisionOptions,
): Record<string, unknown> {
  const tenantId = resolveAccountArg(new SqliteAccountRepository(db), tenantArg);
  if (opts.operator === undefined) refuse("--operator is required");
  const operator = parseOperator(opts.operator, RESERVED_OPERATOR);
  if (opts.reason === undefined) refuse("--reason is required");
  const reason = parseReason(opts.reason);
  const expected = parseDeclarationId(opts.expectLatest);
  const operatorOsUser = osUser();
  const nowMs = Date.now();
  const deps = residenceDepsOf(db, cfg);
  const world = worldOf(db, cfg);

  const found = deps.repo.transaction(() => {
    const latest = latestDeclarationId(deps, tenantId);
    if (latest !== expected)
      refuse(
        `the latest declaration of where ${tenantId} lives is ${latest ?? "none"}, not ${expected}: the Guardian has declared since, or this command came from the shell history. Run identity:show ${tenantId} and decide again`,
      );
    const standing = residenceStanding(deps, world, tenantId);
    const { state } = standing;
    if (standing.state === "served" && standing.excepted)
      refuse(
        `the place where ${tenantId} lives is let through by an operator's exception, so a decision on a held answer changes nothing the doors read: identity:residence-exception-withdraw is the command that closes it`,
      );
    // A refusal also takes back an acceptance: a served answer that stands on an operator's
    // acceptance (the hold reads `accepted`), never one an exception lets through, whose hold the
    // gate does not read. A Guardian who was never held has nothing to decide.
    const takesBack =
      decision === "refused" &&
      standing.state === "served" &&
      !standing.excepted &&
      residenceHold(deps, standing.declaration) === "accepted";
    if (state !== "held" && state !== "refused" && !takesBack)
      refuse(
        `the answer of where ${tenantId} lives is not waiting for a decision (it reads ${state}): only an answer held for an operator, one an operator refused, or, to refuse it, one an operator accepted, is decided`,
      );
    const row = shapeChecked(validateResidenceDecision, {
      tenantId,
      declarationId: expected,
      decision,
      reason,
      operator,
      operatorOsUser,
      decidedAt: nowMs,
    });
    if (opts.yes !== true) return { row, written: undefined };
    return { row, written: deps.repo.appendDecision(row) };
  });

  if (found.written === undefined)
    return {
      recorded: false,
      tenantId,
      latestDeclarationId: expected,
      wouldRecord: {
        tenantId,
        declarationId: found.row.declarationId,
        decision: found.row.decision,
        reason: found.row.reason,
        operator: found.row.operator,
        operatorOsUser: found.row.operatorOsUser,
      },
      next: NEXT,
    };
  const written = found.written;
  opsLog(decision === "accepted" ? "guardian_residence_accepted" : "guardian_residence_refused", {
    decisionId: written.decisionId,
    declarationId: written.declarationId,
    tenant: tenantId.slice(0, 10),
    operator,
  });
  return {
    recorded: true,
    decisionId: written.decisionId,
    tenantId,
    declarationId: written.declarationId,
    decision: written.decision,
  };
}

// ── identity:residence-exception and identity:residence-exception-withdraw ──────────────────

export interface ResidenceExceptionOptions {
  country?: string;
  region?: string;
  reason?: string;
  operator?: string;
  yes?: boolean;
}

/** What a withdrawal leaves as it is, and what it stops: printed with its output. */
const WITHDRAWAL_NOTE =
  "what this account already made stays as it is; from its next request it starts nothing new from that place";

/** A row's time as the refusals print it: to the minute, in UTC. */
const utcMinute = (ms: number): string =>
  `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * THE OPERATOR'S EXCEPTION FOR A NAMED ACCOUNT, `granted`, or its withdrawal, `withdrawn`: one
 * wallet and one exact place (`--country`, and with `USA` the state as `--region`), by the rule of
 * the values (`residencePlaceOf`). Then in ONE immediate transaction: a grant refuses a place this
 * build already serves (no exception is needed), a country on the blocked list the deployment
 * reads, and a place the account already holds a live exception for on this environment, naming
 * when and by whom; a withdrawal refuses a place with no live exception there, saying whether one
 * was withdrawn before, when and by whom. A withdrawal reads neither the scope nor the blocked
 * list, so an exception for a country put on the list since its grant is withdrawn. Then the
 * repository's shape check, as a refusal, and with `--yes` one row in
 * `guardian_residence_exceptions`, with the operator's name and the OS user, on this deployment's
 * environment. Then one ops line: the id, the tenant's first ten characters and the operator,
 * never the place or the reason.
 *
 * The output prints `environment`, the row's: only a deployment of that environment reads it, so
 * a row written on a test deployment is never read on production; `asked`, whether this
 * deployment asks where the Guardian lives (the row is written either way, so it can be ready
 * before this deployment asks); and `standing`, the account's standing as the doors read it once
 * the transaction ends: with `--yes`, after the row. A withdrawal's output also carries what it
 * leaves as it is. The rule the row feeds is `declarationStanding`'s: it counts from the
 * account's next request, with no restart.
 */
export function exceptResidence(
  db: Database.Database,
  cfg: Config,
  act: "granted" | "withdrawn",
  tenantArg: string,
  opts: ResidenceExceptionOptions,
): Record<string, unknown> {
  const tenantId = resolveAccountArg(new SqliteAccountRepository(db), tenantArg);
  if (opts.country === undefined) refuse("--country is required");
  const place = residencePlaceOf(opts.country, opts.region);
  if (place === undefined)
    refuse(
      "--country and --region must name a place: --country one of the 249 assigned ISO 3166-1 alpha-3 codes, and --region one of the 51 codes of the states and DC, given with USA and only with USA",
    );
  if (opts.operator === undefined) refuse("--operator is required");
  const operator = parseOperator(opts.operator, RESERVED_OPERATOR);
  if (opts.reason === undefined) refuse("--reason is required");
  const reason = parseReason(opts.reason);
  const operatorOsUser = osUser();
  const nowMs = Date.now();
  const asked = guardianScopeModeOf(cfg).residence;
  const deps = residenceDepsOf(db, cfg);
  const world = worldOf(db, cfg);

  const found = deps.repo.transaction(() => {
    const latest = deps.repo.latestException(
      tenantId,
      deps.environment,
      place.country,
      place.region,
    );
    if (act === "granted") {
      if (residenceServed(place.country, place.region))
        refuse("this build already serves that place: no exception is needed");
      if (cfg.identity.blockedCountries.has(place.country))
        refuse("that country is on the blocked list: no exception is recorded for it");
      if (latest?.act === "granted")
        refuse(
          `${tenantId} already holds a live exception for that place, granted ${utcMinute(latest.decidedAt)} by ${latest.operator} (exception ${latest.exceptionId}): a second one is not recorded`,
        );
    } else if (latest === undefined)
      refuse(
        `${tenantId} has never held an exception for that place on ${deps.environment}: there is nothing to withdraw`,
      );
    else if (latest.act === "withdrawn")
      refuse(
        `${tenantId} holds no live exception for that place: the last one was withdrawn ${utcMinute(latest.decidedAt)} by ${latest.operator} (exception ${latest.exceptionId})`,
      );
    const row = shapeChecked(validateResidenceException, {
      tenantId,
      country: place.country,
      region: place.region,
      act,
      reason,
      operator,
      operatorOsUser,
      environment: deps.environment,
      decidedAt: nowMs,
    });
    const written = opts.yes === true ? deps.repo.appendException(row) : undefined;
    return { row, written, standing: residenceStanding(deps, world, tenantId).state };
  });

  const note = act === "withdrawn" ? { note: WITHDRAWAL_NOTE } : {};
  const { row, written, standing } = found;
  if (written === undefined)
    return {
      recorded: false,
      asked,
      tenantId,
      wouldRecord: {
        tenantId,
        country: row.country,
        region: row.region,
        act: row.act,
        reason: row.reason,
        operator: row.operator,
        operatorOsUser: row.operatorOsUser,
        environment: row.environment,
      },
      standing,
      ...note,
      next: NEXT,
    };
  opsLog(
    act === "granted"
      ? "guardian_residence_exception_granted"
      : "guardian_residence_exception_withdrawn",
    { exceptionId: written.exceptionId, tenant: tenantId.slice(0, 10), operator },
  );
  return {
    recorded: true,
    exceptionId: written.exceptionId,
    tenantId,
    act: written.act,
    country: written.country,
    region: written.region,
    environment: written.environment,
    asked,
    standing,
    ...note,
  };
}

// ── Registration ─────────────────────────────────────────────────────────────────────────────

/** The five commands, registered beside the identity commands (`registerIdentityCommands`). */
export function registerResidenceCommands(program: Command): void {
  program
    .command("identity:residences")
    .description(
      "list the Guardians whose declarations of where they live carry a flag (--flagged: differs_from_document, served_after_not_served, not_served_after_served, declared_blocked_country, party_address_differs, party_address_not_served), whose answer waits for an operator's decision (--held), or who hold a live operator's exception for a place (--excepted). Ids, codes and times, never a place. Writes nothing and no ops line",
    )
    .option("--flagged", "each Guardian with at least one flag, from the rows alone")
    .option(
      "--held",
      "each Guardian whose served answer, after one out of scope, waits for identity:residence-accept or identity:residence-refuse",
    )
    .option(
      "--excepted",
      "each live exception of this environment: the Guardian's account, the exception's id, time and operator, and whether it lets the account's current declaration through (covers). Read it at each review",
    )
    .action((opts: ListResidencesOptions) =>
      withDatabase((db, _docStoreDir, cfg) => print(listResidences(db, cfg, opts))),
    );

  const decision = (name: string, description: string, confirm: string): Command =>
    program
      .command(name)
      .argument("<tenantId>", ACCOUNT_ARG_HELP)
      .description(`${description}. Rows are kept for ever: no personal data in the reason`)
      .requiredOption("--reason <text>", REASON_HELP)
      .requiredOption("--operator <name>", `who decides: ${OPERATOR_NAME.source}`)
      .requiredOption("--expect-latest <declarationId>", EXPECT_LATEST_HELP)
      .option("--yes", `confirm: ${confirm}`);

  decision(
    "identity:residence-accept",
    "accept a Guardian's answer of where they live that waits for an operator, or one refused: the gate then takes the current served declaration, and later moves between served places",
    "record the acceptance",
  ).action((tenantId: string, opts: ResidenceDecisionOptions) =>
    withDatabase((db, _docStoreDir, cfg) =>
      print(decideResidence(db, cfg, "accepted", tenantId, opts)),
    ),
  );

  decision(
    "identity:residence-refuse",
    "refuse a Guardian's answer of where they live that waits for an operator, or take back an acceptance: the gate then answers residence_not_served until an operator accepts",
    "record the refusal",
  ).action((tenantId: string, opts: ResidenceDecisionOptions) =>
    withDatabase((db, _docStoreDir, cfg) =>
      print(decideResidence(db, cfg, "refused", tenantId, opts)),
    ),
  );

  const exception = (name: string, description: string, confirm: string): Command =>
    program
      .command(name)
      .argument("<tenantId>", ACCOUNT_ARG_HELP)
      .description(
        `${description}. The place is printed on the operator's terminal only, never in an ops line. Rows are kept for ever: no personal data in the reason`,
      )
      .requiredOption(
        "--country <code>",
        "the place's country: one of the 249 assigned ISO 3166-1 alpha-3 codes",
      )
      .option("--region <code>", "with USA and only with USA: the state's two-letter code, or DC")
      .requiredOption("--reason <text>", REASON_HELP)
      .requiredOption("--operator <name>", `who decides: ${OPERATOR_NAME.source}`)
      .option("--yes", `confirm: ${confirm}`);

  exception(
    "identity:residence-exception",
    "let one Guardian's account through for one exact place this build does not serve: from the account's next request, a declaration of that place reads served at every door that asks where the Guardian lives. With --yes, writes one granted row in guardian_residence_exceptions and one ops line of ids; without, prints what it would write and writes nothing. Refuses a place the build serves, a country on the blocked list, and a place the account already holds a live exception for",
    "record the exception",
  ).action((tenantId: string, opts: ResidenceExceptionOptions) =>
    withDatabase((db, _docStoreDir, cfg) =>
      print(exceptResidence(db, cfg, "granted", tenantId, opts)),
    ),
  );

  exception(
    "identity:residence-exception-withdraw",
    "withdraw an account's live exception for one exact place: from its next request the account starts nothing new from that place, and what it already made stays as it is. With --yes, writes one withdrawn row in guardian_residence_exceptions and one ops line of ids; without, prints what it would write and writes nothing. Refuses a place the account holds no live exception for",
    "record the withdrawal",
  ).action((tenantId: string, opts: ResidenceExceptionOptions) =>
    withDatabase((db, _docStoreDir, cfg) =>
      print(exceptResidence(db, cfg, "withdrawn", tenantId, opts)),
    ),
  );
}
