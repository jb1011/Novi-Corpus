import type Database from "better-sqlite3";
import { isResidenceCountry, isResidencePlace, residenceServed } from "../identity/residence";
import { checksummed } from "./legalBodyInput";

/**
 * THE GUARDIAN'S DECLARATIONS OF WHERE THEY LIVE, AND THE OPERATOR'S DECISIONS ON A HELD ANSWER,
 * both append-only: every answer the Guardian gives is a new declaration, a repeat of the same
 * place included, and every decision is a new row; nothing is changed or deleted. What they add up
 * to is the rule of `identity/residence.ts`. The tables, and the guards the database itself holds
 * (no update, no delete, no replace, ids in order, the shapes of a place), are
 * `guardian_residence_declarations` and `guardian_residence_decisions` in db.ts.
 *
 * The wallet is stored in lower case and read under any spelling of it. `appendDeclaration` and
 * `appendDecision` check the SHAPE of a row before writing it and throw on a bad one, naming the
 * field and the rule, never the value: a bug in the caller. Whether a row may be written at all
 * (the door's limits, the command's `--expect-latest`) is the caller's decision, but for one rule
 * held here, in the write's own transaction: a decision names the tenant's latest declaration.
 */

/** One answer of the Guardian to where they live, as stored. */
export interface ResidenceDeclaration {
  declarationId: number;
  /** The Guardian Wallet, in lower case. */
  tenantId: string;
  /** The guardian action nullifier of the tenant's World row when the Guardian declared; null
   *  when there was none to copy. */
  nullifier: string | null;
  /** ISO 3166-1 alpha-3, upper case. */
  country: string;
  /** With `USA`, the state (or `DC`), two upper-case letters; null with any other country. */
  region: string | null;
  /** Whether the scope of the build that took the declaration served the place: what the Guardian
   *  was answered. The gate reads the scope of the running build instead. */
  served: boolean;
  /** The version of the words the Guardian confirmed. */
  wordingVersion: string;
  /** The version of the Guardian's notice the screen showed, where a notice is shown; else null. */
  noticeVersion: string | null;
  environment: "sandbox" | "production";
  /** Unix milliseconds, as the identity rows' times. */
  declaredAt: number;
}

export type NewResidenceDeclaration = Omit<ResidenceDeclaration, "declarationId">;

/** An operator's decision on a held answer, as stored. */
export interface ResidenceDecision {
  decisionId: number;
  /** The Guardian Wallet, in lower case. */
  tenantId: string;
  /** The tenant's latest declaration when the operator decided. */
  declarationId: number;
  decision: "accepted" | "refused";
  /** Ids and facts, never a person's data. */
  reason: string;
  operator: string;
  operatorOsUser: string | null;
  /** Unix milliseconds. */
  decidedAt: number;
}

export type NewResidenceDecision = Omit<ResidenceDecision, "decisionId">;

export interface ResidenceRepository {
  /** Checks the shape of the declaration and throws on a bad one, before writing anything; then
   *  appends it. Returns the stored row. */
  appendDeclaration(declaration: NewResidenceDeclaration): ResidenceDeclaration;
  /**
   * Checks the shape of the decision and throws on a bad one, before writing anything; then, in
   * one IMMEDIATE transaction, appends it if it names the tenant's latest declaration (of any
   * environment), else throws and writes nothing. Returns the stored row.
   */
  appendDecision(decision: NewResidenceDecision): ResidenceDecision;
  /** The tenant's declaration with the highest id among those written on `environment`. */
  latestDeclaration(
    tenantId: string,
    environment: "sandbox" | "production",
  ): ResidenceDeclaration | undefined;
  /** The tenant's declaration with the highest id below `beforeDeclarationId`, among those
   *  written on `environment` whose stored `served` is false. */
  latestNotServed(
    tenantId: string,
    environment: "sandbox" | "production",
    beforeDeclarationId: number,
  ): ResidenceDeclaration | undefined;
  /** The tenant's decision with the highest id among those taken on a declaration whose id is
   *  above `declarationId`. */
  latestDecisionAfter(tenantId: string, declarationId: number): ResidenceDecision | undefined;
  /** How many declarations the tenant made at or after `sinceMs` (unix milliseconds, read off
   *  `declared_at`), of every environment: the residence door's count of a day. */
  countDeclaredSince(tenantId: string, sinceMs: number): number;
  /** Every declaration of the tenant, of every environment, oldest first. */
  declarations(tenantId: string): ResidenceDeclaration[];
  /** Every tenant with a declaration written on `environment`, each once, in lower case, in the
   *  order of their first declaration there: the operator's listings walk them. */
  declaredTenants(environment: "sandbox" | "production"): string[];
  /** Every decision on the tenant's declarations, oldest first. */
  decisions(tenantId: string): ResidenceDecision[];
  /** An IMMEDIATE transaction; the appends inside it join it. */
  transaction<T>(fn: () => T): T;
}

interface DeclarationRow {
  declaration_id: number;
  tenant_id: string;
  nullifier: string | null;
  country: string;
  region: string | null;
  served: number;
  wording_version: string;
  notice_version: string | null;
  environment: "sandbox" | "production";
  declared_at: number;
}

interface DecisionRow {
  decision_id: number;
  tenant_id: string;
  declaration_id: number;
  decision: "accepted" | "refused";
  reason: string;
  operator: string;
  operator_os_user: string | null;
  decided_at: number;
}

function toDeclaration(r: DeclarationRow): ResidenceDeclaration {
  return {
    declarationId: r.declaration_id,
    tenantId: r.tenant_id,
    nullifier: r.nullifier,
    country: r.country,
    region: r.region,
    served: r.served === 1,
    wordingVersion: r.wording_version,
    noticeVersion: r.notice_version,
    environment: r.environment,
    declaredAt: r.declared_at,
  };
}

function toDecision(r: DecisionRow): ResidenceDecision {
  return {
    decisionId: r.decision_id,
    tenantId: r.tenant_id,
    declarationId: r.declaration_id,
    decision: r.decision,
    reason: r.reason,
    operator: r.operator,
    operatorOsUser: r.operator_os_user,
    decidedAt: r.decided_at,
  };
}

type RowKind = "declaration" | "decision";

/** A refusal names the field and the rule, never the value: a row ties a wallet to a place. */
function refuse(kind: RowKind, field: string, rule: string): never {
  throw new Error(`residence ${kind}: ${field} ${rule}`);
}

const ENVIRONMENTS: readonly string[] = ["sandbox", "production"];
const DECISIONS: readonly string[] = ["accepted", "refused"];
/** The identity record's operator names. */
const OPERATOR_NAME = /^[a-z0-9._-]{2,40}$/;
/** The longest version the tables take, and the longest reason. */
const MAX_VERSION = 100;
const MAX_REASON = 500;
/** The longest nullifier and OS user, as the identity record's other texts. */
const MAX_TEXT = 300;
/** Control, format, surrogate, private-use and unassigned characters. */
const OTHER_CHARACTER = /\p{C}/u;
/** Unix milliseconds from 1973 to year 5138, the identity record's bounds: a time in seconds is
 *  below the floor for millennia. */
const MIN_UNIX_MS = 100_000_000_000;
const MAX_UNIX_MS = 99_999_999_999_999;

/** The wallet in the spelling rows store it: lower case. */
function storedTenant(kind: RowKind, value: unknown): string {
  const address = typeof value === "string" ? checksummed(value) : null;
  if (address === null) refuse(kind, "tenantId", "must be a 0x address");
  return address.toLowerCase();
}

/** Text of 1 to `max` code points holding no character of class `\p{C}`. */
function text(kind: RowKind, field: string, value: unknown, max: number): string {
  if (typeof value !== "string") refuse(kind, field, "must be text");
  if (value.length === 0) refuse(kind, field, "must not be empty");
  if ([...value].length > max) refuse(kind, field, `must be at most ${max} characters`);
  if (OTHER_CHARACTER.test(value))
    refuse(kind, field, "must not hold a control, format or other invisible character");
  return value;
}

function optionalText(kind: RowKind, field: string, value: unknown, max: number): string | null {
  return value === null ? null : text(kind, field, value, max);
}

function unixMs(kind: RowKind, field: string, value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < MIN_UNIX_MS ||
    value > MAX_UNIX_MS
  )
    refuse(
      kind,
      field,
      `must be a whole number of unix milliseconds (${MIN_UNIX_MS} to ${MAX_UNIX_MS})`,
    );
  return value;
}

/**
 * The declaration as it is stored: every field checked, and nothing a caller added besides. The
 * place by the rule of the values (`isResidencePlace`), and `served` as this build's scope says of
 * it (`residenceServed`): the flag records what the build that took the declaration answered.
 */
export function validateResidenceDeclaration(d: NewResidenceDeclaration): NewResidenceDeclaration {
  const kind = "declaration";
  const tenantId = storedTenant(kind, d.tenantId);
  const nullifier = optionalText(kind, "nullifier", d.nullifier, MAX_TEXT);
  // A set's lookup answers false for a value that is not text, so these two refuse it too.
  const { country, region } = d;
  if (!isResidenceCountry(country))
    refuse(kind, "country", "must be one of the 249 assigned ISO 3166-1 alpha-3 codes, upper case");
  if (!isResidencePlace(country, region))
    refuse(
      kind,
      "region",
      "must be one of the 51 codes of the states and DC when the country is USA, and null for any other country",
    );
  if (typeof d.served !== "boolean") refuse(kind, "served", "must be true or false");
  if (d.served !== residenceServed(country, region))
    refuse(kind, "served", "must be what this build's scope says of the place");
  if (!ENVIRONMENTS.includes(d.environment))
    refuse(kind, "environment", `must be one of ${ENVIRONMENTS.join(", ")}`);
  return {
    tenantId,
    nullifier,
    country,
    region,
    served: d.served,
    wordingVersion: text(kind, "wordingVersion", d.wordingVersion, MAX_VERSION),
    noticeVersion: optionalText(kind, "noticeVersion", d.noticeVersion, MAX_VERSION),
    environment: d.environment,
    declaredAt: unixMs(kind, "declaredAt", d.declaredAt),
  };
}

/** The decision as it is stored: every field checked, and nothing a caller added besides. */
export function validateResidenceDecision(d: NewResidenceDecision): NewResidenceDecision {
  const kind = "decision";
  const tenantId = storedTenant(kind, d.tenantId);
  if (!Number.isSafeInteger(d.declarationId) || d.declarationId < 1)
    refuse(kind, "declarationId", "must be a whole number from 1");
  if (!DECISIONS.includes(d.decision))
    refuse(kind, "decision", `must be one of ${DECISIONS.join(", ")}`);
  const reason = text(kind, "reason", d.reason, MAX_REASON);
  if (typeof d.operator !== "string" || !OPERATOR_NAME.test(d.operator))
    refuse(kind, "operator", `must match ${OPERATOR_NAME.source}`);
  return {
    tenantId,
    declarationId: d.declarationId,
    decision: d.decision,
    reason,
    operator: d.operator,
    operatorOsUser: optionalText(kind, "operatorOsUser", d.operatorOsUser, MAX_TEXT),
    decidedAt: unixMs(kind, "decidedAt", d.decidedAt),
  };
}

export class SqliteResidenceRepository implements ResidenceRepository {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      appendDeclaration: db.prepare(
        `INSERT INTO guardian_residence_declarations
           (tenant_id, nullifier, country, region, served, wording_version, notice_version,
            environment, declared_at)
         VALUES (@tenant_id, @nullifier, @country, @region, @served, @wording_version,
                 @notice_version, @environment, @declared_at)
         RETURNING *`,
      ),
      appendDecision: db.prepare(
        `INSERT INTO guardian_residence_decisions
           (tenant_id, declaration_id, decision, reason, operator, operator_os_user, decided_at)
         VALUES (@tenant_id, @declaration_id, @decision, @reason, @operator, @operator_os_user,
                 @decided_at)
         RETURNING *`,
      ),
      latestDeclarationId: db.prepare(
        "SELECT MAX(declaration_id) AS id FROM guardian_residence_declarations WHERE tenant_id = ?",
      ),
      latestDeclaration: db.prepare(
        `SELECT * FROM guardian_residence_declarations
          WHERE tenant_id = ? AND environment = ?
          ORDER BY declaration_id DESC LIMIT 1`,
      ),
      latestNotServed: db.prepare(
        `SELECT * FROM guardian_residence_declarations
          WHERE tenant_id = @tenant_id AND environment = @environment AND served = 0
            AND declaration_id < @before
          ORDER BY declaration_id DESC LIMIT 1`,
      ),
      latestDecisionAfter: db.prepare(
        `SELECT * FROM guardian_residence_decisions
          WHERE tenant_id = @tenant_id AND declaration_id > @after
          ORDER BY decision_id DESC LIMIT 1`,
      ),
      countDeclaredSince: db.prepare(
        `SELECT COUNT(*) AS n FROM guardian_residence_declarations
          WHERE tenant_id = ? AND declared_at >= ?`,
      ),
      declarations: db.prepare(
        "SELECT * FROM guardian_residence_declarations WHERE tenant_id = ? ORDER BY declaration_id",
      ),
      decisions: db.prepare(
        "SELECT * FROM guardian_residence_decisions WHERE tenant_id = ? ORDER BY decision_id",
      ),
      declaredTenants: db.prepare(
        `SELECT tenant_id FROM guardian_residence_declarations WHERE environment = ?
          GROUP BY tenant_id ORDER BY MIN(declaration_id)`,
      ),
    };
  }

  appendDeclaration(declaration: NewResidenceDeclaration): ResidenceDeclaration {
    const v = validateResidenceDeclaration(declaration);
    return toDeclaration(
      this.stmts.appendDeclaration.get({
        tenant_id: v.tenantId,
        nullifier: v.nullifier,
        country: v.country,
        region: v.region,
        served: v.served ? 1 : 0,
        wording_version: v.wordingVersion,
        notice_version: v.noticeVersion,
        environment: v.environment,
        declared_at: v.declaredAt,
      }) as DeclarationRow,
    );
  }

  appendDecision(decision: NewResidenceDecision): ResidenceDecision {
    const v = validateResidenceDecision(decision);
    // IMMEDIATE: the write lock is held from the read of the latest declaration, so no declaration
    // lands between the rule and the append.
    return this.db
      .transaction((): ResidenceDecision => {
        const latest = this.stmts.latestDeclarationId.get(v.tenantId) as { id: number | null };
        if (latest.id !== v.declarationId)
          refuse("decision", "declarationId", "must be the tenant's latest declaration");
        return toDecision(
          this.stmts.appendDecision.get({
            tenant_id: v.tenantId,
            declaration_id: v.declarationId,
            decision: v.decision,
            reason: v.reason,
            operator: v.operator,
            operator_os_user: v.operatorOsUser,
            decided_at: v.decidedAt,
          }) as DecisionRow,
        );
      })
      .immediate();
  }

  latestDeclaration(
    tenantId: string,
    environment: "sandbox" | "production",
  ): ResidenceDeclaration | undefined {
    const r = this.stmts.latestDeclaration.get(
      storedTenant("declaration", tenantId),
      environment,
    ) as DeclarationRow | undefined;
    return r ? toDeclaration(r) : undefined;
  }

  latestNotServed(
    tenantId: string,
    environment: "sandbox" | "production",
    beforeDeclarationId: number,
  ): ResidenceDeclaration | undefined {
    const r = this.stmts.latestNotServed.get({
      tenant_id: storedTenant("declaration", tenantId),
      environment,
      before: beforeDeclarationId,
    }) as DeclarationRow | undefined;
    return r ? toDeclaration(r) : undefined;
  }

  latestDecisionAfter(tenantId: string, declarationId: number): ResidenceDecision | undefined {
    const r = this.stmts.latestDecisionAfter.get({
      tenant_id: storedTenant("decision", tenantId),
      after: declarationId,
    }) as DecisionRow | undefined;
    return r ? toDecision(r) : undefined;
  }

  countDeclaredSince(tenantId: string, sinceMs: number): number {
    if (!Number.isSafeInteger(sinceMs))
      throw new Error("residence count: sinceMs must be a whole number");
    return (
      this.stmts.countDeclaredSince.get(storedTenant("declaration", tenantId), sinceMs) as {
        n: number;
      }
    ).n;
  }

  declarations(tenantId: string): ResidenceDeclaration[] {
    return (
      this.stmts.declarations.all(storedTenant("declaration", tenantId)) as DeclarationRow[]
    ).map(toDeclaration);
  }

  declaredTenants(environment: "sandbox" | "production"): string[] {
    return (this.stmts.declaredTenants.all(environment) as { tenant_id: string }[]).map(
      (r) => r.tenant_id,
    );
  }

  decisions(tenantId: string): ResidenceDecision[] {
    return (this.stmts.decisions.all(storedTenant("decision", tenantId)) as DecisionRow[]).map(
      toDecision,
    );
  }

  transaction<T>(fn: () => T): T {
    // IMMEDIATE, as the identity record's, and for its reason: a deferred transaction that read
    // first fails at its first write if another connection wrote since.
    return this.db.transaction(fn).immediate();
  }
}
