import type Database from "better-sqlite3";

/**
 * THE SCREENINGS, append-only: each check of a subject is a `screened` row (a verdict, `clear` or
 * `hit`), and each operator's decision on a hit is a `decided` row (`cleared` or `confirmed`). The
 * table, and the guards the database itself holds (no update, no delete, no insert over an
 * existing row, what each kind of row must carry), are `screenings` in db.ts.
 *
 * The repository lower-cases the account and the key on every write and every read, so one
 * address in two spellings is one subject. It checks the SHAPE of a row before writing it, and the
 * message names the field and the rule, never the value.
 *
 * What a subject's rows add up to is derived here, never stored. The rows of the moment
 * `identity_check` are a record only: they hold nobody, are never open, and are never a subject's
 * latest verdict (the identity record is where such a hit is decided).
 *
 * A VERDICT COUNTS ONLY ON ITS OWN DEPLOYMENT. The reads of a subject's latest verdict take the
 * deployment's environment, so a clear the sandbox's test screeners wrote is never a verdict on
 * production (a database that ran with the test switch and then runs as production). The holds
 * are read across every environment: a stray hold fails closed.
 *
 * - A hit HOLDS while its latest decision is `confirmed` (whatever came after it), or while it is
 *   undecided and not carried. Only its own decision lifts an undecided hit: no verdict written
 *   after it does, clear or hit, carried or not, of any environment. A subject on hold is sent to
 *   nobody (`src/screening/screen.ts`), so a verdict written after an undecided hit answers a
 *   request that left before the hit was written: it is no later look at the subject. Two
 *   undecided hits of one subject both hold, and each takes its own decision.
 * - `not_served`: a hit of the subject holds, confirmed. `under_review`: a hit of the subject
 *   holds, undecided. Otherwise the latest verdict of the deployment's environment counts:
 *   `pending` when there is none or it is older than the max age, else `clear`.
 *
 * THE CLEARANCE CARRIES. A new hit whose every entry id is among the entries of this subject's
 * hits of its own environment whose latest decision is `cleared` is written with `carried_from`,
 * the latest of those decisions, and holds nobody: a sandbox clearance never carries on
 * production. A hit with no entry id is never carried, and neither is a
 * `partial` hit (the provider matched an entry the client could not pass on, or more than
 * `MAX_ENTRIES`):
 * an entry nobody has seen may be among those left out, so it holds like a new hit.
 *
 * A COMPANY NAME'S HIT MAY KEEP THE NAME IT CHECKED, sealed, in `screening_names`: written in the
 * hit's own transaction, never for a carried hit. A clearance of the hit erases it, in the
 * database itself, whoever writes that row; a confirmation keeps it, and a clearance written later
 * still erases it. `eraseSealedNamesBefore` erases the copies of undecided hits past their limit,
 * and any copy of a cleared hit that is still there: it reads each hit's latest decision, never
 * assumes it, so a copy is kept only while that decision is `confirmed` or while the hit is
 * undecided and within its limit. Nothing else erases a copy: a later verdict of the same name
 * erases none, as it lifts no hold.
 * The repository never sees a key: the name is sealed before the append and opened after a read
 * (`src/screening/sealedName.ts`).
 */

export type SubjectKind = "person" | "company_name" | "wallet";
export type ScreeningMoment = "door" | "recheck" | "operator" | "identity_check";
export type ScreeningProvider = "opensanctions" | "trm" | "sandbox";
export type SubjectState = "clear" | "pending" | "under_review" | "not_served";
export type TenantHold = "none" | "under_review" | "not_served";
export type ScreeningEnvironment = "sandbox" | "production";

export interface SubjectRef {
  tenantId: string;
  kind: SubjectKind;
  key: string;
}

export interface ListEntry {
  id: string;
  score: number;
}

export interface ScreeningRow {
  screeningId: number;
  act: "screened" | "decided";
  tenantId: string;
  kind: SubjectKind;
  key: string;
  moment: ScreeningMoment | null;
  provider: ScreeningProvider | null;
  providerScope: string | null;
  result: "clear" | "hit" | "cleared" | "confirmed";
  /** A hit's entries; empty on every other row. */
  matches: ListEntry[];
  /** A hit whose entries are not all of what the provider matched; false on every other row. */
  partial: boolean;
  carriedFrom: number | null;
  decides: number | null;
  reasonCode: string | null;
  reason: string | null;
  operator: string | null;
  operatorOsUser: string | null;
  environment: ScreeningEnvironment;
  /** Unix milliseconds. */
  at: number;
}

/** A company name's sealed copy: the three values `encryptText` gives. */
export interface SealedName {
  ciphertext: Buffer;
  iv: Buffer;
  keyId: string;
}

/** 300 characters of at most 4 bytes each, and the 16-byte tag. */
export const SEALED_NAME_MAX_BYTES = 1216;
/** One byte of name, and the 16-byte tag. */
const SEALED_NAME_MIN_BYTES = 17;
const SEALED_NAME_IV_BYTES = 12;
const SEALED_NAME_MAX_KEY_ID = 64;

/** A verdict to append. */
export type NewScreened = SubjectRef & {
  moment: ScreeningMoment;
  provider: ScreeningProvider;
  providerScope: string | null;
  result: "clear" | "hit";
  matches: readonly ListEntry[];
  /** A hit only: the provider matched more than `matches` holds. Never carried. */
  partial: boolean;
  environment: ScreeningEnvironment;
  at: number;
  /**
   * A company name's hit only: the name it checked, sealed. Erased when the hit is cleared, or
   * past its limit while nobody decided it; kept when it is confirmed. A carried hit keeps none.
   */
  sealedName?: SealedName;
  /** A verdict of the moment `operator` only: who ran the check by hand. Both or neither. */
  operator?: string;
  operatorOsUser?: string;
};

/** An operator's decision to append, on the hit it `decides`. */
export interface NewDecision {
  decides: number;
  result: "cleared" | "confirmed";
  reasonCode: string;
  reason: string;
  operator: string;
  operatorOsUser: string;
  at: number;
}

/** A decision the rows refuse: its message starts "refusing: ". */
export class ScreeningDecisionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScreeningDecisionRefused";
  }
}

export interface ScreeningRepository {
  /** Validates the verdict, computes `carried_from`, and appends it, in one immediate transaction. */
  appendScreened(row: NewScreened): ScreeningRow;
  /**
   * Appends a decision on a hit, copying the hit's account, kind, key and deployment. Refuses
   * (`ScreeningDecisionRefused`) a row that is not a hit, a carried hit, an identity check's hit,
   * and the decision the hit already stands at.
   */
  appendDecision(row: NewDecision): ScreeningRow;
  /**
   * The hit a decision would be appended on, once `appendDecision`'s rules hold, its shape rules
   * and its refusals alike: what the operator's dry run prints. Writes nothing.
   */
  previewDecision(row: NewDecision): ScreeningRow;
  find(screeningId: number): ScreeningRow | undefined;
  /** The subject's latest verdict on `environment`, never an identity check's. */
  latestScreened(ref: SubjectRef, environment: ScreeningEnvironment): ScreeningRow | undefined;
  latestDecision(hitId: number): ScreeningRow | undefined;
  /** Every decision on a hit, oldest first: none on another row. */
  decisionsOf(hitId: number): ScreeningRow[];
  /**
   * The subject's state on the deployment `environment`: its holds of every environment, then its
   * latest verdict on `environment`. A verdict exactly `maxAgeMs` old is still clear; one older is
   * pending. A `nowMs` or a `maxAgeMs` that is not a finite number reads pending (never a throw,
   * never clear); a hold stands whatever the time given.
   */
  subjectState(
    ref: SubjectRef,
    environment: ScreeningEnvironment,
    nowMs: number,
    maxAgeMs: number,
  ): SubjectState;
  tenantHold(tenantId: string): TenantHold;
  /** The hits that hold, of every account, oldest first. */
  listOpen(): ScreeningRow[];
  /** Every row, of one account or all, newest first. */
  list(filter: { tenantId?: string; limit: number }): ScreeningRow[];
  /** The accounts with a row of this deployment, in lower case, once each. */
  tenants(environment: ScreeningEnvironment): string[];
  /** The verdicts written for the account at `moment` on `environment` strictly after `sinceMs`. */
  countScreenedSince(
    tenantId: string,
    moment: ScreeningMoment,
    environment: ScreeningEnvironment,
    sinceMs: number,
  ): number;
  /**
   * The sealed copy kept for a hit, with the moment it was sealed; undefined when there is none:
   * never written, or erased (the hit cleared, or undecided past its limit). A confirmed hit keeps
   * its copy.
   */
  sealedNameOf(screeningId: number): { sealed: SealedName; sealedAt: number } | undefined;
  /**
   * Erases the copies of undecided hits sealed before `cutoffMs` (strictly), and any copy of a
   * cleared hit that is still there whatever its age, and answers how many. A copy is kept while
   * its hit's latest decision is `confirmed`, or while the hit is undecided and within its limit.
   * The latest decision is read, never assumed: a clearance erases its hit's copy itself, and this
   * erases one that outlived its clearance.
   */
  eraseSealedNamesBefore(cutoffMs: number): number;
}

interface Row {
  screening_id: number;
  act: ScreeningRow["act"];
  tenant_id: string;
  subject_kind: SubjectKind;
  subject_key: string;
  moment: ScreeningMoment | null;
  provider: ScreeningProvider | null;
  provider_scope: string | null;
  result: ScreeningRow["result"];
  matches: string | null;
  partial: number;
  carried_from: number | null;
  decides: number | null;
  reason_code: string | null;
  reason: string | null;
  operator: string | null;
  operator_os_user: string | null;
  environment: ScreeningEnvironment;
  at: number;
}

/** A hit that holds, with its latest decision: `confirmed`, or null for an undecided one. */
type HoldingRow = Row & { decision: "confirmed" | null };

function toScreening(r: Row): ScreeningRow {
  return {
    screeningId: r.screening_id,
    act: r.act,
    tenantId: r.tenant_id,
    kind: r.subject_kind,
    key: r.subject_key,
    moment: r.moment,
    provider: r.provider,
    providerScope: r.provider_scope,
    result: r.result,
    matches: r.matches === null ? [] : (JSON.parse(r.matches) as ListEntry[]),
    partial: r.partial === 1,
    carriedFrom: r.carried_from,
    decides: r.decides,
    reasonCode: r.reason_code,
    reason: r.reason,
    operator: r.operator,
    operatorOsUser: r.operator_os_user,
    environment: r.environment,
    at: r.at,
  };
}

const KINDS: readonly SubjectKind[] = ["person", "company_name", "wallet"];
const MOMENTS: readonly ScreeningMoment[] = ["door", "recheck", "operator", "identity_check"];
const PROVIDERS: readonly ScreeningProvider[] = ["opensanctions", "trm", "sandbox"];
const ENVIRONMENTS: readonly ScreeningEnvironment[] = ["sandbox", "production"];

/**
 * A hit's entries, and each entry id's length: the match client keeps to both. Twenty, so a common
 * name's hit is usually whole, and a clearance of it carries; the table holds no check on it.
 */
export const MAX_ENTRIES = 20;
export const MAX_ENTRY_ID_CODE_POINTS = 200;
const MAX_KEY_CODE_POINTS = 80;
const MAX_TEXT_CODE_POINTS = 300;
const OPERATOR_NAME = /^[a-z0-9._-]{2,40}$/;
/** A code from the operator's closed lists: lower-case words joined by underscores. */
const REASON_CODE = /^[a-z][a-z0-9_]{0,39}$/;
/** Control, format, surrogate, private-use and unassigned characters. */
const OTHER_CHARACTER = /\p{C}/u;

/** A row of a bad shape: names the field and the rule, never the value. */
function bad(field: string, rule: string): never {
  throw new Error(`screening: ${field} ${rule}`);
}

function refuseDecision(message: string): never {
  throw new ScreeningDecisionRefused(`refusing: ${message}`);
}

function oneOf<T extends string>(field: string, value: unknown, allowed: readonly T[]): T {
  if (!(allowed as readonly unknown[]).includes(value))
    bad(field, `must be one of ${allowed.join(", ")}`);
  return value as T;
}

/** Text of 1 to `max` code points holding no character of class `\p{C}`. */
function text(field: string, value: unknown, max = MAX_TEXT_CODE_POINTS): string {
  if (typeof value !== "string" || value.length === 0) bad(field, "must be non-empty text");
  if ([...value].length > max) bad(field, `must be at most ${max} characters`);
  if (OTHER_CHARACTER.test(value))
    bad(field, "must not hold a control, format or other invisible character");
  return value;
}

function millis(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    bad("at", "must be a whole number of unix milliseconds");
  return value;
}

/** The account and the key in lower case, as they are stored and compared. */
function subjectOf(ref: SubjectRef): {
  tenant_id: string;
  subject_kind: SubjectKind;
  subject_key: string;
} {
  const tenantId = text("tenantId", ref.tenantId).toLowerCase();
  const key = typeof ref.key === "string" ? ref.key.toLowerCase() : ref.key;
  return {
    tenant_id: tenantId,
    subject_kind: oneOf("kind", ref.kind, KINDS),
    subject_key: text("key", key, MAX_KEY_CODE_POINTS),
  };
}

/**
 * A sealed copy's shape, checked before anything is written: the message names the part and the
 * rule, never the bytes.
 */
function sealedCopyOf(value: unknown): SealedName {
  const copy = (value ?? {}) as { ciphertext?: unknown; iv?: unknown; keyId?: unknown };
  const { ciphertext, iv, keyId } = copy;
  if (
    !Buffer.isBuffer(ciphertext) ||
    ciphertext.length < SEALED_NAME_MIN_BYTES ||
    ciphertext.length > SEALED_NAME_MAX_BYTES
  )
    bad(
      "sealedName",
      `ciphertext must be ${SEALED_NAME_MIN_BYTES} to ${SEALED_NAME_MAX_BYTES} bytes`,
    );
  if (!Buffer.isBuffer(iv) || iv.length !== SEALED_NAME_IV_BYTES)
    bad("sealedName", `iv must be ${SEALED_NAME_IV_BYTES} bytes`);
  if (typeof keyId !== "string" || keyId.length === 0 || [...keyId].length > SEALED_NAME_MAX_KEY_ID)
    bad("sealedName", `keyId must be text of 1 to ${SEALED_NAME_MAX_KEY_ID} characters`);
  return { ciphertext, iv, keyId };
}

/** Only the id and the score of each entry, nothing else the provider said. */
function entriesOf(result: "clear" | "hit", matches: unknown): ListEntry[] {
  if (!Array.isArray(matches)) bad("matches", "must be a list");
  if (result === "clear" && matches.length > 0) bad("matches", "are recorded on a hit only");
  if (matches.length > MAX_ENTRIES) bad("matches", `must hold at most ${MAX_ENTRIES} entries`);
  return matches.map((e: unknown) => {
    const entry = (e ?? {}) as { id?: unknown; score?: unknown };
    const id = entry.id;
    if (typeof id !== "string" || id.length === 0 || [...id].length > MAX_ENTRY_ID_CODE_POINTS)
      bad("matches", `must have entry ids of 1 to ${MAX_ENTRY_ID_CODE_POINTS} characters`);
    if (typeof entry.score !== "number" || !Number.isFinite(entry.score))
      bad("matches", "must have a finite number as each entry's score");
    return { id, score: entry.score };
  });
}

/**
 * Who ran a check by hand, as a verdict stores it: both or neither, on a verdict of the moment
 * `operator` only. Neither given: nothing stored.
 */
function checkedByOf(
  row: Pick<NewScreened, "operator" | "operatorOsUser">,
  moment: ScreeningMoment,
): { operator: string | null; operator_os_user: string | null } {
  const { operator, operatorOsUser } = row;
  if (operator === undefined && operatorOsUser === undefined)
    return { operator: null, operator_os_user: null };
  if (moment !== "operator")
    bad(
      operator === undefined ? "operatorOsUser" : "operator",
      "is recorded on an operator's check only",
    );
  if (operator === undefined) bad("operator", "is recorded with operatorOsUser: both or neither");
  if (operatorOsUser === undefined)
    bad("operatorOsUser", "is recorded with operator: both or neither");
  return {
    operator:
      typeof operator === "string" && OPERATOR_NAME.test(operator)
        ? operator
        : bad("operator", `must match ${OPERATOR_NAME.source}`),
    operator_os_user: text("operatorOsUser", operatorOsUser),
  };
}

/** A decision's fields, validated as they are written: the id of the hit it decides first. */
function decisionValuesOf(row: NewDecision) {
  const id = row.decides;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)
    bad("decides", "must be a screening id");
  return {
    decides: id,
    result: oneOf("result", row.result, ["cleared", "confirmed"] as const),
    reason_code:
      typeof row.reasonCode === "string" && REASON_CODE.test(row.reasonCode)
        ? row.reasonCode
        : bad("reasonCode", `must match ${REASON_CODE.source}`),
    reason: text("reason", row.reason),
    operator:
      typeof row.operator === "string" && OPERATOR_NAME.test(row.operator)
        ? row.operator
        : bad("operator", `must match ${OPERATOR_NAME.source}`),
    operator_os_user: text("operatorOsUser", row.operatorOsUser),
    at: millis(row.at),
  };
}

/**
 * The hits that hold, among the hits `where` selects (`h` is the hit), of every environment:
 * confirmed, or undecided and not carried. Nothing written after a hit lifts it. Identity checks
 * are left out.
 */
function holdingHitsSql(where: string): string {
  return `
    WITH hits AS (
      SELECT h.*,
             (SELECT d.result FROM screenings d WHERE d.decides = h.screening_id
               ORDER BY d.screening_id DESC LIMIT 1) AS decision
        FROM screenings h
       WHERE h.act = 'screened' AND h.result = 'hit' AND h.moment <> 'identity_check' AND ${where}
    )
    SELECT * FROM hits
     WHERE decision = 'confirmed'
        OR (decision IS NULL AND carried_from IS NULL)
     ORDER BY screening_id`;
}

/** The rows of one subject, as `subjectOf` gives it, under the table alias `a`. */
function subjectWhere(a: string): string {
  return `${a}.tenant_id = @tenant_id AND ${a}.subject_kind = @subject_kind AND ${a}.subject_key = @subject_key`;
}

export class SqliteScreeningRepository implements ScreeningRepository {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      insert: db.prepare(
        `INSERT INTO screenings
           (act, tenant_id, subject_kind, subject_key, moment, provider, provider_scope, result,
            matches, partial, carried_from, decides, reason_code, reason, operator,
            operator_os_user, environment, at)
         VALUES (@act, @tenant_id, @subject_kind, @subject_key, @moment, @provider, @provider_scope,
                 @result, @matches, @partial, @carried_from, @decides, @reason_code, @reason,
                 @operator, @operator_os_user, @environment, @at)
         RETURNING *`,
      ),
      find: db.prepare("SELECT * FROM screenings WHERE screening_id = ?"),
      latestScreened: db.prepare(
        `SELECT * FROM screenings s
          WHERE ${subjectWhere("s")} AND s.environment = @environment
            AND s.act = 'screened' AND s.moment <> 'identity_check'
          ORDER BY s.screening_id DESC LIMIT 1`,
      ),
      latestDecision: db.prepare(
        "SELECT * FROM screenings WHERE decides = ? ORDER BY screening_id DESC LIMIT 1",
      ),
      decisionsOf: db.prepare("SELECT * FROM screenings WHERE decides = ? ORDER BY screening_id"),
      // The subject's hits of one environment whose latest decision is `cleared`, with that
      // decision's id.
      clearedHits: db.prepare(
        `SELECT h.matches AS matches, d.screening_id AS decision_id
           FROM screenings h
           JOIN screenings d
             ON d.screening_id = (SELECT MAX(x.screening_id) FROM screenings x
                                   WHERE x.decides = h.screening_id)
          WHERE ${subjectWhere("h")} AND h.environment = @environment
            AND h.act = 'screened' AND h.result = 'hit' AND d.result = 'cleared'`,
      ),
      holdingOfSubject: db.prepare(holdingHitsSql(subjectWhere("h"))),
      holdingOfTenant: db.prepare(holdingHitsSql("h.tenant_id = @tenant_id")),
      holdingAll: db.prepare(holdingHitsSql("1")),
      listAll: db.prepare("SELECT * FROM screenings ORDER BY screening_id DESC LIMIT ?"),
      listOfTenant: db.prepare(
        "SELECT * FROM screenings WHERE tenant_id = ? ORDER BY screening_id DESC LIMIT ?",
      ),
      tenants: db.prepare(
        "SELECT DISTINCT tenant_id FROM screenings WHERE environment = ? ORDER BY tenant_id",
      ),
      // Through `idx_screenings_subject`, which starts with the account.
      countScreenedSince: db.prepare(
        `SELECT COUNT(*) AS n FROM screenings
          WHERE tenant_id = @tenant_id AND act = 'screened' AND moment = @moment
            AND environment = @environment AND at > @since`,
      ),
      insertName: db.prepare(
        `INSERT INTO screening_names (screening_id, ciphertext, iv, key_id, sealed_at)
         VALUES (@screening_id, @ciphertext, @iv, @key_id, @sealed_at)`,
      ),
      sealedName: db.prepare(
        "SELECT ciphertext, iv, key_id, sealed_at FROM screening_names WHERE screening_id = ?",
      ),
      // A copy is kept while its hit's latest decision is `confirmed`, or while the hit is
      // undecided and within its limit. The latest decision is read, never assumed: a cleared
      // hit's copy that is still there is erased whatever its age.
      eraseNamesBefore: db.prepare(
        `DELETE FROM screening_names
          WHERE CASE (SELECT d.result FROM screenings d
                       WHERE d.decides = screening_names.screening_id
                       ORDER BY d.screening_id DESC LIMIT 1)
                  WHEN 'confirmed' THEN 0
                  WHEN 'cleared' THEN 1
                  ELSE sealed_at < ?
                END`,
      ),
    };
  }

  appendScreened(row: NewScreened): ScreeningRow {
    const subject = subjectOf(row);
    const result = oneOf("result", row.result, ["clear", "hit"] as const);
    const matches = entriesOf(result, row.matches);
    if (typeof row.partial !== "boolean") bad("partial", "must be true or false");
    if (row.partial && result !== "hit") bad("partial", "is set on a hit only");
    const partial = row.partial;
    let sealedName: SealedName | undefined;
    if (row.sealedName !== undefined) {
      if (result !== "hit" || subject.subject_kind !== "company_name")
        bad("sealedName", "is kept on a company name's hit only");
      sealedName = sealedCopyOf(row.sealedName);
    }
    const moment = oneOf("moment", row.moment, MOMENTS);
    const checkedBy = checkedByOf(row, moment);
    const values = {
      act: "screened",
      ...subject,
      moment,
      provider: oneOf("provider", row.provider, PROVIDERS),
      provider_scope: row.providerScope === null ? null : text("providerScope", row.providerScope),
      result,
      // A hit with no entry stores `[]`; a clear row stores nothing.
      matches: result === "hit" ? JSON.stringify(matches) : null,
      partial: partial ? 1 : 0,
      decides: null,
      reason_code: null,
      reason: null,
      ...checkedBy,
      environment: oneOf("environment", row.environment, ENVIRONMENTS),
      at: millis(row.at),
    };
    // IMMEDIATE: the write lock is held from the read of the clearances to the insert, so no
    // decision can land between them.
    return this.db
      .transaction((): ScreeningRow => {
        // A partial hit is never carried: what it left out may be an entry nobody cleared.
        const carried =
          result === "hit" && !partial
            ? this.clearanceCovering(subject, values.environment, matches)
            : null;
        const stored = toScreening(
          this.stmts.insert.get({ ...values, carried_from: carried }) as Row,
        );
        // A carried hit asks no decision of anybody: it keeps no copy, and refuses none.
        if (sealedName !== undefined && carried === null)
          this.stmts.insertName.run({
            screening_id: stored.screeningId,
            ciphertext: sealedName.ciphertext,
            iv: sealedName.iv,
            key_id: sealedName.keyId,
            sealed_at: values.at,
          });
        return stored;
      })
      .immediate();
  }

  appendDecision(row: NewDecision): ScreeningRow {
    const values = decisionValuesOf(row);
    // IMMEDIATE: the hit's latest decision is read under the write lock, so two operators typing
    // the same decision at once write it once. A clearance's insert erases the hit's sealed name,
    // in the database (`trg_screenings_cleared_erases_name`); a confirmation's keeps it.
    return this.db
      .transaction((): ScreeningRow => {
        const hit = this.decidableHit(values.decides, values.result);
        const stored = this.stmts.insert.get({
          ...values,
          act: "decided",
          tenant_id: hit.tenant_id,
          subject_kind: hit.subject_kind,
          subject_key: hit.subject_key,
          moment: null,
          provider: null,
          provider_scope: null,
          matches: null,
          partial: 0,
          carried_from: null,
          environment: hit.environment,
        }) as Row;
        return toScreening(stored);
      })
      .immediate();
  }

  previewDecision(row: NewDecision): ScreeningRow {
    const values = decisionValuesOf(row);
    return toScreening(this.decidableHit(values.decides, values.result));
  }

  /**
   * The hit `id` names, once it may take `result`: it is a hit, not an identity check's, not
   * carried, and not already at `result`. Refuses (`ScreeningDecisionRefused`) otherwise.
   */
  private decidableHit(id: number, result: "cleared" | "confirmed"): Row {
    const hit = this.stmts.find.get(id) as Row | undefined;
    if (hit === undefined) refuseDecision(`there is no screening ${id}`);
    if (hit.act !== "screened" || hit.result !== "hit")
      refuseDecision(`screening ${id} is not a hit`);
    if (hit.moment === "identity_check")
      refuseDecision("this hit is decided on the identity record");
    if (hit.carried_from !== null)
      refuseDecision(
        `hit ${id} holds nobody: its entries were cleared by decision ${hit.carried_from}`,
      );
    const latest = this.stmts.latestDecision.get(id) as Row | undefined;
    if (latest?.result === result) refuseDecision(`hit ${id} is already ${result}`);
    return hit;
  }

  find(screeningId: number): ScreeningRow | undefined {
    const r = this.stmts.find.get(screeningId) as Row | undefined;
    return r ? toScreening(r) : undefined;
  }

  latestScreened(ref: SubjectRef, environment: ScreeningEnvironment): ScreeningRow | undefined {
    const r = this.stmts.latestScreened.get({
      ...subjectOf(ref),
      environment: oneOf("environment", environment, ENVIRONMENTS),
    }) as Row | undefined;
    return r ? toScreening(r) : undefined;
  }

  latestDecision(hitId: number): ScreeningRow | undefined {
    const r = this.stmts.latestDecision.get(hitId) as Row | undefined;
    return r ? toScreening(r) : undefined;
  }

  decisionsOf(hitId: number): ScreeningRow[] {
    return (this.stmts.decisionsOf.all(hitId) as Row[]).map(toScreening);
  }

  subjectState(
    ref: SubjectRef,
    environment: ScreeningEnvironment,
    nowMs: number,
    maxAgeMs: number,
  ): SubjectState {
    const subject = subjectOf(ref);
    const env = oneOf("environment", environment, ENVIRONMENTS);
    // The holds of every environment: a stray hold fails closed.
    const hold = holdOf(this.stmts.holdingOfSubject.all(subject) as HoldingRow[]);
    if (hold !== "none") return hold;
    // The latest verdict of this deployment only: another environment's is no verdict here.
    const latest = this.stmts.latestScreened.get({ ...subject, environment: env }) as
      | Row
      | undefined;
    // Written the closed way round: clear only when every term is shown true, so a time or an age
    // that is not a finite number (NaN, an infinity, a missing setting) reads pending, never clear.
    const young =
      latest !== undefined &&
      Number.isFinite(nowMs) &&
      Number.isFinite(maxAgeMs) &&
      nowMs - latest.at <= maxAgeMs;
    return young ? "clear" : "pending";
  }

  tenantHold(tenantId: string): TenantHold {
    const tenant = text("tenantId", tenantId).toLowerCase();
    return holdOf(this.stmts.holdingOfTenant.all({ tenant_id: tenant }) as HoldingRow[]);
  }

  listOpen(): ScreeningRow[] {
    return (this.stmts.holdingAll.all() as HoldingRow[]).map(toScreening);
  }

  list(filter: { tenantId?: string; limit: number }): ScreeningRow[] {
    const limit = filter.limit;
    if (!Number.isSafeInteger(limit) || limit < 1)
      bad("limit", "must be a whole number of at least 1");
    const rows =
      filter.tenantId === undefined
        ? this.stmts.listAll.all(limit)
        : this.stmts.listOfTenant.all(text("tenantId", filter.tenantId).toLowerCase(), limit);
    return (rows as Row[]).map(toScreening);
  }

  tenants(environment: ScreeningEnvironment): string[] {
    return this.stmts.tenants
      .pluck()
      .all(oneOf("environment", environment, ENVIRONMENTS)) as string[];
  }

  countScreenedSince(
    tenantId: string,
    moment: ScreeningMoment,
    environment: ScreeningEnvironment,
    sinceMs: number,
  ): number {
    if (typeof sinceMs !== "number" || !Number.isSafeInteger(sinceMs))
      bad("since", "must be a whole number of unix milliseconds");
    const row = this.stmts.countScreenedSince.get({
      tenant_id: text("tenantId", tenantId).toLowerCase(),
      moment: oneOf("moment", moment, MOMENTS),
      environment: oneOf("environment", environment, ENVIRONMENTS),
      since: sinceMs,
    }) as { n: number };
    return row.n;
  }

  sealedNameOf(screeningId: number): { sealed: SealedName; sealedAt: number } | undefined {
    const r = this.stmts.sealedName.get(screeningId) as
      | { ciphertext: Buffer; iv: Buffer; key_id: string; sealed_at: number }
      | undefined;
    if (r === undefined) return undefined;
    return {
      sealed: { ciphertext: r.ciphertext, iv: r.iv, keyId: r.key_id },
      sealedAt: r.sealed_at,
    };
  }

  eraseSealedNamesBefore(cutoffMs: number): number {
    if (typeof cutoffMs !== "number" || !Number.isSafeInteger(cutoffMs))
      bad("cutoff", "must be a whole number of unix milliseconds");
    return this.stmts.eraseNamesBefore.run(cutoffMs).changes;
  }

  /**
   * Under the write lock: the latest `cleared` decision of the subject on `environment` when every
   * entry id of the new hit is among the entries of the subject's hits of that environment whose
   * latest decision is `cleared`; else null. A hit with no entry id is never covered.
   */
  private clearanceCovering(
    subject: ReturnType<typeof subjectOf>,
    environment: ScreeningEnvironment,
    matches: readonly ListEntry[],
  ): number | null {
    if (matches.length === 0) return null;
    const cleared = this.stmts.clearedHits.all({ ...subject, environment }) as {
      matches: string | null;
      decision_id: number;
    }[];
    const covered = new Set<string>();
    for (const c of cleared)
      for (const e of c.matches === null ? [] : (JSON.parse(c.matches) as ListEntry[]))
        covered.add(e.id);
    if (!matches.every((e) => covered.has(e.id))) return null;
    return Math.max(...cleared.map((c) => c.decision_id));
  }
}

/** The worst hold among the hits that hold: a confirmed one, then an undecided one. */
function holdOf(holding: readonly HoldingRow[]): TenantHold {
  if (holding.some((h) => h.decision === "confirmed")) return "not_served";
  return holding.length > 0 ? "under_review" : "none";
}
