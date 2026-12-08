import type Database from "better-sqlite3";
import type { Command } from "commander";
import { getAddress } from "viem";
import { type WorldIdDeps, buildWorldIdDeps } from "../api/routes/worldId";
import { type Config, legalBodyEnvironment } from "../config/env";
import {
  type PartyAddressReading,
  type ResidenceDecision,
  type ResidenceDeclaration,
  type ResidenceDeps,
  currentDeclaration,
  readPartyAddress,
  residenceDiffersFromDocument,
  residenceHold,
  residenceServed,
  residenceStanding,
} from "../identity/residence";
import { SYSTEM_ACTOR } from "../identity/sweep";
import { type GuardianScopeMode, guardianScopeMode } from "../legalBody/guardianScope";
import { legalTextsOf } from "../legalBody/texts/sets";
import { opsLog } from "../observability/opsLog";
import {
  type FormationPartyRepository,
  SqliteFormationPartyRepository,
} from "../persistence/formationPartyRepository";
import {
  type GuardianIdentityCheck,
  SqliteIdentityRepository,
} from "../persistence/identityRepository";
import {
  type NewResidenceDecision,
  SqliteResidenceRepository,
  validateResidenceDecision,
} from "../persistence/residenceRepository";
import { SqliteWorldStore } from "../persistence/worldStore";
import {
  OPERATOR_NAME,
  osUser,
  parseOperator,
  parseReason,
  parseTenant,
  print,
  refuse,
  withDatabase,
} from "./operator";

/**
 * THE OPERATOR'S SIDE OF WHERE THE GUARDIAN LIVES: what `identity:record` and `identity:show` read
 * of the Guardian's declarations, the listing of the Guardians an operator should look at
 * (`identity:residences --flagged` and `--held`), and the operator's decision on a held answer
 * (`identity:residence-accept` and `identity:residence-refuse`). What the declarations add up to
 * is `identity/residence.ts`'s; the rows are the residence doors' (`identity/residenceDoors.ts`).
 * `identity:show` and `--flagged` also read the addresses the Guardian gave for a filing against
 * the current declaration, through one narrow read of the party rows (`addressesOf`: four
 * columns, never a name or a contact).
 *
 * The commands follow the identity commands' rules (`cli/identity.ts`): each opens the database
 * through the configuration and prints one JSON object; the two decisions print what they would
 * write and write nothing without `--yes`, hold `--expect-latest` to the tenant's latest
 * declaration, read and write in one immediate transaction, and write the operator's name and the
 * OS user on the row, with one ops line of ids and the operator. No ops line holds a country or a
 * state; the listing prints ids, codes and times only. A reason is kept for ever: it holds no
 * personal data, as the screening's reasons hold none.
 */

const TENANT_HELP = "the guardian's account: its wallet address";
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

/** The Guardian's declarations on `db`, read with the deployment's environment. */
export function residenceDepsOf(db: Database.Database, cfg: Config): ResidenceDeps {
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
 * included; else none, and the rows are not read. Never the street, the city, the postal code or
 * the text typed for the state: the state is the code read, or null.
 */
function readPartyAddresses(
  parties: PartyAddresses,
  current: ResidenceDeclaration | undefined,
  tenantId: string,
): ShownPartyAddress[] {
  if (current === undefined || !residenceServed(current.country, current.region)) return [];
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
 * declaration, of a place this build serves, with no operator's refusal on it, else refused (the
 * declaration comes first, in the browser); one that waits for an operator's decision is refused
 * with its own line. So the operator's path writes no identity record for a Guardian out of scope,
 * or for one whose answer is held, as the start opens no check for them. Returns the declaration,
 * which the dry run prints; undefined where nothing is asked.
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
 * (it waits for an operator's decision), `differsFromDocument` (the declaration names another
 * country than the document of the latest identity row that names one; null without either),
 * `expectLatest` (what the two decisions take), `history` (every declaration, of every
 * environment, oldest first), `decisions` (every operator's decision on a held answer) and
 * `parties` (each address the Guardian gave for a filing that we still hold, read against the
 * current declaration, as `{ partyId, companyId, country, state, reading }`; empty without a
 * current declaration in the scope: `readPartyAddresses`). The only output of these commands that
 * prints a place: the operator's terminal, never an ops line.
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
    differsFromDocument: residenceDiffersFromDocument(
      standing.declaration,
      documentCountryOf(identityRows, deps.environment),
    ),
    expectLatest: latest === undefined ? "none" : String(latest),
    history: deps.repo.declarations(tenantId).map(shownDeclaration),
    decisions: deps.repo.decisions(tenantId).map(shownDecision),
    parties: readPartyAddresses(parties, standing.declaration, tenantId),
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
 * scope after one the Guardian was answered served (the Guardian moved out);
 * `declared_blocked_country`, any declaration of the tenant names a country of the blocked set the
 * identity record reads; and, while the current declaration is of a place this build serves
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
  const readings = readPartyAddresses(parties, current, tenantId).map((a) => a.reading);
  if (readings.includes("differs")) flags.push("party_address_differs");
  if (readings.includes("not_served")) flags.push("party_address_not_served");
  return { current, flags };
}

export interface ListResidencesOptions {
  flagged?: boolean;
  held?: boolean;
}

/**
 * `identity:residences`: with `--flagged`, each tenant of this deployment's environment with at
 * least one flag (`flagsOf`), with its current declaration's id and time; with `--held`, each
 * tenant whose answer waits for an operator's decision, with the answer out of scope before it and
 * what the decisions take as `--expect-latest`. Ids, codes and times, never a place. Tenants in the
 * order of their first declaration. Writes nothing and no ops line.
 */
export function listResidences(
  db: Database.Database,
  cfg: Config,
  opts: ListResidencesOptions,
): Record<string, unknown> {
  if ((opts.flagged === true) === (opts.held === true))
    refuse("identity:residences takes exactly one of --flagged and --held");
  const deps = residenceDepsOf(db, cfg);
  const world = worldOf(db, cfg);
  const identity = new SqliteIdentityRepository(db);
  const parties = partyAddressesOf(db);
  // The rows keep the wallet in lower case; the World row is read under its checksummed spelling.
  const tenants = deps.repo.declaredTenants(deps.environment).map((t) => getAddress(t));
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
function shapeChecked(row: NewResidenceDecision): NewResidenceDecision {
  try {
    return validateResidenceDecision(row);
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
  const tenantId = parseTenant(tenantArg);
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
    const row = shapeChecked({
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

// ── Registration ─────────────────────────────────────────────────────────────────────────────

/** The three commands, registered beside the identity commands (`registerIdentityCommands`). */
export function registerResidenceCommands(program: Command): void {
  program
    .command("identity:residences")
    .description(
      "list the Guardians whose declarations of where they live carry a flag (--flagged: differs_from_document, served_after_not_served, not_served_after_served, declared_blocked_country, party_address_differs, party_address_not_served), or whose answer waits for an operator's decision (--held). Ids, codes and times, never a place. Writes nothing and no ops line",
    )
    .option("--flagged", "each Guardian with at least one flag, from the rows alone")
    .option(
      "--held",
      "each Guardian whose served answer, after one out of scope, waits for identity:residence-accept or identity:residence-refuse",
    )
    .action((opts: ListResidencesOptions) =>
      withDatabase((db, _docStoreDir, cfg) => print(listResidences(db, cfg, opts))),
    );

  const decision = (name: string, description: string, confirm: string): Command =>
    program
      .command(name)
      .argument("<tenantId>", TENANT_HELP)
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
}
