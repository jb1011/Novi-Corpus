import type Database from "better-sqlite3";
import type { Hex } from "viem";
import { type AccountId, requireAccountId } from "../accounts/accountId";
import {
  LegalBodyInputError,
  isIntegerWithin,
  requireHash,
  requireSeconds,
} from "./legalBodyInput";
import { EXCEPTION_CREDENTIAL } from "./worldStore";

/**
 * THE PRESENCE CHECKS BEFORE A GRANT IS SERVED FOR SIGNATURE: one row per request the Guardian
 * asks for, in World App, to confirm that the person behind the Guardian's World ID is present,
 * bound to one order's grant by its signal (`legalBody/grantPresence.ts`). The doors that open and
 * read them are `legalBody/grantPresenceDoors.ts`.
 *
 * A check is opened `pending`, with an end 300 seconds later (`GRANT_PRESENCE_REQUEST_SECONDS`),
 * and settled once: `passed`, with the session nullifier World answered, the credential and
 * World's environment, at a second of its own; or `failed`, with its code. A passed check is used
 * once, by the adoption it let through, in the adoption's own transaction
 * (`legalBody/adoption.ts`): the adoption doors take the newest passed check of the order's own
 * manifest hash and grant that is not used yet (`newestUnusedPassOf`). The session nullifier is
 * written under the table's UNIQUE in the same transaction that marks the row passed: a proof
 * passes one check, ever, and a second pass with the same nullifier fails its row
 * `presence_replayed` instead (`GRANT_PRESENCE_REPLAYED`).
 * When the process starts, the requests it held open with World are gone, so every pending row is
 * failed then (`failPending`).
 *
 * For an account Novi Corpus admits without World ID, the request door skips World and writes a
 * check that is passed from its insert (`openPassedByException`): credential `novi_exception`
 * (`EXCEPTION_CREDENTIAL`), the reference of the list entry that let it through
 * (`exceptionReference`, the account's human record's nullifier), no session nullifier and no
 * World environment. The readers, `markUsed` and the adoption's use take it as any passed check.
 *
 * The table, and the guards the database itself holds (the shapes, the moves, the columns set
 * exactly when their status says), are `grant_presence_checks` in db.ts.
 *
 * Like the legal-body repositories, and by the same rules (`legalBodyInput.ts`), a value no row may
 * hold throws a `LegalBodyInputError` before anything is written: a bug in the caller.
 */

/** How long a request for a presence check lives, in seconds: World's own limit for a signed
 *  request. A check's `expiresAt` is its `createdAt` plus this. */
export const GRANT_PRESENCE_REQUEST_SECONDS = 300;

/** The code a pass is failed with when its session nullifier passed a check before: the table's
 *  UNIQUE decides it, in the pass's own transaction. */
export const GRANT_PRESENCE_REPLAYED = "presence_replayed";

export type GrantPresenceStatus = "pending" | "passed" | "failed";

/** A check, as stored. Times are unix seconds. */
export interface GrantPresenceCheck {
  checkId: string;
  legalBodyId: string;
  /** The order's account, as `legal_bodies` holds it. */
  tenantId: AccountId;
  /** What the request is bound to: the order's frozen manifest hash and its grant. */
  manifestHash: Hex;
  grantNumber: number;
  grantVersion: number;
  grantDigest: Hex;
  /** 32 random bytes, this check's own. */
  nonce: Hex;
  /** The signal World App proves (`grantPresenceSignal`). */
  signal: Hex;
  status: GrantPresenceStatus;
  /** Set exactly when failed. */
  failureCode: string | null;
  /** Set exactly when passed: the session nullifier, decimal; the credential; World's environment;
   *  the second the check passed. A check passed by Novi Corpus's exception has no session
   *  nullifier and no World environment, and its credential is `novi_exception`. */
  sessionNullifier: string | null;
  credential: string | null;
  worldEnvironment: string | null;
  /** Set exactly when the check passed by Novi Corpus's exception: the reference of the list entry
   *  that let it through (`exception:` and 64 lower-case hex digits). */
  exceptionReference: string | null;
  passedAt: number | null;
  createdAt: number;
  /** The first second the request no longer lives: `createdAt` plus 300. */
  expiresAt: number;
  /** The second of the adoption the check let through; a passed check only, once. */
  usedAt: number | null;
}

/** What a check is opened with: what it is bound to, and the second it is opened at. */
export interface NewGrantPresenceCheck {
  checkId: string;
  legalBodyId: string;
  tenantId: AccountId;
  manifestHash: Hex;
  grantNumber: number;
  grantVersion: number;
  grantDigest: Hex;
  nonce: Hex;
  signal: Hex;
  at: number;
}

/** What a pass wrote: `passed`; `replayed`, the row failed `presence_replayed` instead; or
 *  `not_pending`, nothing written, as the row was settled before. */
export type GrantPresencePassOutcome = "passed" | "replayed" | "not_pending";

/** What a check is bound to, of its order: the frozen manifest hash and the grant's digest. */
export interface GrantPresenceBinding {
  manifestHash: Hex;
  grantDigest: Hex;
}

export interface GrantPresenceCheckRepository {
  /** Opens a pending check at `at`, with its end 300 seconds later. Answers the row as stored. A
   *  legal body that does not exist, or is another tenant's, throws a `LegalBodyInputError` and
   *  nothing is written; the database refuses a check id or a nonce already stored. */
  open(input: NewGrantPresenceCheck): GrantPresenceCheck;
  /** Writes a check passed at `at` by Novi Corpus's exception, for an account it admits without
   *  World ID: credential `novi_exception`, the entry's reference, no session nullifier, no World
   *  environment, its end 300 seconds later. Answers the row as stored. The same refusals as
   *  `open`; a reference of another shape throws a `LegalBodyInputError` too. */
  openPassedByException(
    input: NewGrantPresenceCheck & { exceptionReference: string },
  ): GrantPresenceCheck;
  find(checkId: string): GrantPresenceCheck | undefined;
  /** The newest check of a legal body, whatever its status; undefined before its first. */
  newestOf(legalBodyId: string): GrantPresenceCheck | undefined;
  /** The check the adoption doors take for a legal body's grant: the newest passed check bound to
   *  `binding` and not used yet, newest by the second it passed (then by its opening second, then
   *  by its id); undefined when there is none. Whether it is still in time is the caller's. */
  newestUnusedPassOf(
    legalBodyId: string,
    binding: GrantPresenceBinding,
  ): GrantPresenceCheck | undefined;
  /** The check the Guardian's screen reads for a legal body's grant: the one an adoption used,
   *  once one did (a legal body adopts once); else the newest check bound to `binding`, whatever
   *  its status, by its opening second, then by its id; undefined before its first. */
  newestBoundTo(legalBodyId: string, binding: GrantPresenceBinding): GrantPresenceCheck | undefined;
  /** Fails a pending check with `code`: true when this call settled it; false when it was settled
   *  before (it stays as it was) or no check has that id. */
  fail(checkId: string, code: string): boolean;
  /** Passes a pending check at `at`, writing the session nullifier, the credential and World's
   *  environment, in one transaction: a nullifier that passed a check before fails this one
   *  `presence_replayed` in the same transaction. */
  pass(
    checkId: string,
    input: { sessionNullifier: string; credential: string; worldEnvironment: string; at: number },
  ): GrantPresencePassOutcome;
  /** Sets a passed check's `used_at` to `at`, once: true when this call set it; false when the
   *  check is not passed, was used before, or does not exist. */
  markUsed(checkId: string, at: number): boolean;
  /** Fails every pending check with `code`, as the process starts: answers how many. */
  failPending(code: string): number;
}

interface Row {
  check_id: string;
  legal_body_id: string;
  tenant_id: string;
  manifest_hash: Hex;
  grant_number: number;
  grant_version: number;
  grant_digest: Hex;
  nonce: Hex;
  signal: Hex;
  status: GrantPresenceStatus;
  failure_code: string | null;
  session_nullifier: string | null;
  credential: string | null;
  world_environment: string | null;
  exception_reference: string | null;
  created_at: number;
  expires_at: number;
  passed_at: number | null;
  used_at: number | null;
}

function toCheck(r: Row): GrantPresenceCheck {
  return {
    checkId: r.check_id,
    legalBodyId: r.legal_body_id,
    tenantId: requireAccountId("tenantId", r.tenant_id),
    manifestHash: r.manifest_hash,
    grantNumber: r.grant_number,
    grantVersion: r.grant_version,
    grantDigest: r.grant_digest,
    nonce: r.nonce,
    signal: r.signal,
    status: r.status,
    failureCode: r.failure_code,
    sessionNullifier: r.session_nullifier,
    credential: r.credential,
    worldEnvironment: r.world_environment,
    exceptionReference: r.exception_reference,
    passedAt: r.passed_at,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    usedAt: r.used_at,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[a-z_]{1,64}$/;
/** The reference of an entry on the list of accounts Novi Corpus admits without World ID. */
const EXCEPTION_REFERENCE = /^exception:[0-9a-f]{64}$/;
/** A whole number in canonical decimal, of at most 78 digits (a uint256). */
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;

function requireWholeFromOne(field: string, value: unknown): number {
  if (!isIntegerWithin(value, 1, Number.MAX_SAFE_INTEGER))
    throw new LegalBodyInputError(`${field} must be a whole number of at least 1`);
  return value;
}

function requireMatch(field: string, value: unknown, shape: RegExp, says: string): string {
  if (typeof value !== "string" || !shape.test(value))
    throw new LegalBodyInputError(`${field} must be ${says}`);
  return value;
}

const requireCode = (code: unknown) =>
  requireMatch("code", code, CODE, "lower-case letters and underscores, 1 to 64 of them");

/** A read's parameters for a legal body's checks bound to `binding`, the hashes in lower case as
 *  the table holds them: a value that is not a string finds nothing. */
function boundParams(legalBodyId: string, binding: GrantPresenceBinding) {
  const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : "");
  return {
    legal_body_id: legalBodyId,
    manifest_hash: lower(binding.manifestHash),
    grant_digest: lower(binding.grantDigest),
  };
}

/** A new check's row, pending, its values checked: a value no row may hold throws a
 *  `LegalBodyInputError` before anything is written. */
function newPendingRow(input: NewGrantPresenceCheck): Row {
  const at = requireSeconds("at", input.at);
  return {
    check_id: requireMatch("checkId", input.checkId, UUID, "a UUID in lower case"),
    legal_body_id: requireMatch("legalBodyId", input.legalBodyId, /./, "a legal body's id"),
    tenant_id: requireAccountId("tenantId", input.tenantId),
    manifest_hash: requireHash("manifestHash", input.manifestHash),
    grant_number: requireWholeFromOne("grantNumber", input.grantNumber),
    grant_version: requireWholeFromOne("grantVersion", input.grantVersion),
    grant_digest: requireHash("grantDigest", input.grantDigest),
    nonce: requireHash("nonce", input.nonce),
    signal: requireHash("signal", input.signal),
    status: "pending",
    failure_code: null,
    session_nullifier: null,
    credential: null,
    world_environment: null,
    exception_reference: null,
    created_at: at,
    expires_at: at + GRANT_PRESENCE_REQUEST_SECONDS,
    passed_at: null,
    used_at: null,
  };
}

/** What an insert binds of a new row: what the check is bound to, and its two times. */
function boundValues(row: Row) {
  return {
    check_id: row.check_id,
    legal_body_id: row.legal_body_id,
    tenant_id: row.tenant_id,
    manifest_hash: row.manifest_hash,
    grant_number: row.grant_number,
    grant_version: row.grant_version,
    grant_digest: row.grant_digest,
    nonce: row.nonce,
    signal: row.signal,
    created_at: row.created_at,
    expires_at: row.expires_at,
  };
}

/** The clash a pass can meet: another row holds the session nullifier. */
function isNullifierClash(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown };
  return (
    e?.code === "SQLITE_CONSTRAINT_UNIQUE" &&
    typeof e.message === "string" &&
    e.message.includes("grant_presence_checks.session_nullifier")
  );
}

export class SqliteGrantPresenceCheckRepository implements GrantPresenceCheckRepository {
  private readonly stmts;
  private readonly passOnce: (
    checkId: string,
    values: { nullifier: string; credential: string; environment: string; at: number },
  ) => GrantPresencePassOutcome;

  constructor(db: Database.Database) {
    this.stmts = {
      // Written only for a legal body of the tenant named, read in the same statement: no trigger
      // of this table reads `legal_bodies` (db.ts says why).
      insert: db.prepare(
        `INSERT INTO grant_presence_checks
           (check_id, legal_body_id, tenant_id, manifest_hash, grant_number, grant_version,
            grant_digest, nonce, signal, status, created_at, expires_at)
         SELECT @check_id, @legal_body_id, @tenant_id, @manifest_hash, @grant_number,
           @grant_version, @grant_digest, @nonce, @signal, 'pending', @created_at, @expires_at
           FROM legal_bodies WHERE legal_body_id = @legal_body_id AND tenant_id = @tenant_id`,
      ),
      // The same, for a check passed at its opening second by Novi Corpus's exception.
      insertPassedByException: db.prepare(
        `INSERT INTO grant_presence_checks
           (check_id, legal_body_id, tenant_id, manifest_hash, grant_number, grant_version,
            grant_digest, nonce, signal, status, credential, exception_reference, created_at,
            expires_at, passed_at)
         SELECT @check_id, @legal_body_id, @tenant_id, @manifest_hash, @grant_number,
           @grant_version, @grant_digest, @nonce, @signal, 'passed', @credential,
           @exception_reference, @created_at, @expires_at, @created_at
           FROM legal_bodies WHERE legal_body_id = @legal_body_id AND tenant_id = @tenant_id`,
      ),
      find: db.prepare("SELECT * FROM grant_presence_checks WHERE check_id = ?"),
      // Newest first by the second it was opened; within one second, by id, so the answer is the
      // same on every read.
      newest: db.prepare(
        `SELECT * FROM grant_presence_checks WHERE legal_body_id = ?
          ORDER BY created_at DESC, check_id DESC LIMIT 1`,
      ),
      // The hashes are stored in lower case (the table's CHECK), and compared so.
      newestUnusedPass: db.prepare(
        `SELECT * FROM grant_presence_checks
          WHERE legal_body_id = @legal_body_id AND manifest_hash = @manifest_hash
            AND grant_digest = @grant_digest AND status = 'passed' AND used_at IS NULL
          ORDER BY passed_at DESC, created_at DESC, check_id DESC LIMIT 1`,
      ),
      // `used_at IS NULL` sorts the used check (0) before every other (1).
      newestBound: db.prepare(
        `SELECT * FROM grant_presence_checks
          WHERE legal_body_id = @legal_body_id AND manifest_hash = @manifest_hash
            AND grant_digest = @grant_digest
          ORDER BY used_at IS NULL, created_at DESC, check_id DESC LIMIT 1`,
      ),
      // Each move guarded on the row's status, so a second call writes nothing; the table's
      // trigger refuses a second move all the same.
      fail: db.prepare(
        `UPDATE grant_presence_checks SET status = 'failed', failure_code = ?
          WHERE check_id = ? AND status = 'pending'`,
      ),
      pass: db.prepare(
        `UPDATE grant_presence_checks
            SET status = 'passed', session_nullifier = @nullifier, credential = @credential,
                world_environment = @environment, passed_at = @at
          WHERE check_id = @check_id AND status = 'pending'`,
      ),
      markUsed: db.prepare(
        `UPDATE grant_presence_checks SET used_at = ?
          WHERE check_id = ? AND status = 'passed' AND used_at IS NULL`,
      ),
      failPending: db.prepare(
        `UPDATE grant_presence_checks SET status = 'failed', failure_code = ?
          WHERE status = 'pending'`,
      ),
    };
    const pass = db.transaction(
      (
        checkId: string,
        values: { nullifier: string; credential: string; environment: string; at: number },
      ): GrantPresencePassOutcome => {
        try {
          const moved = this.stmts.pass.run({ check_id: checkId, ...values }).changes === 1;
          return moved ? "passed" : "not_pending";
        } catch (err) {
          // The UNIQUE refused the nullifier: the statement is undone and the transaction goes on,
          // so the row is failed in it, under the same write lock.
          if (!isNullifierClash(err)) throw err;
          this.stmts.fail.run(GRANT_PRESENCE_REPLAYED, checkId);
          return "replayed";
        }
      },
    );
    this.passOnce = (checkId, values) => pass.immediate(checkId, values);
  }

  open(input: NewGrantPresenceCheck): GrantPresenceCheck {
    const row = newPendingRow(input);
    this.inserted(this.stmts.insert.run(boundValues(row)).changes);
    return toCheck(row);
  }

  openPassedByException(
    input: NewGrantPresenceCheck & { exceptionReference: string },
  ): GrantPresenceCheck {
    const pending = newPendingRow(input);
    const row: Row = {
      ...pending,
      status: "passed",
      credential: EXCEPTION_CREDENTIAL,
      exception_reference: requireMatch(
        "exceptionReference",
        input.exceptionReference,
        EXCEPTION_REFERENCE,
        "exception: and 64 lower-case hexadecimal characters",
      ),
      passed_at: pending.created_at,
    };
    this.inserted(
      this.stmts.insertPassedByException.run({
        ...boundValues(row),
        credential: row.credential,
        exception_reference: row.exception_reference,
      }).changes,
    );
    return toCheck(row);
  }

  /** An insert reads the legal body in its own statement: no row written is a legal body that
   *  does not exist, or is another tenant's. */
  private inserted(changes: number): void {
    if (changes !== 1)
      throw new LegalBodyInputError("legalBodyId must name a legal body of tenantId");
  }

  find(checkId: string): GrantPresenceCheck | undefined {
    if (typeof checkId !== "string" || checkId === "") return undefined;
    const r = this.stmts.find.get(checkId) as Row | undefined;
    return r ? toCheck(r) : undefined;
  }

  newestOf(legalBodyId: string): GrantPresenceCheck | undefined {
    const r = this.stmts.newest.get(legalBodyId) as Row | undefined;
    return r ? toCheck(r) : undefined;
  }

  newestUnusedPassOf(
    legalBodyId: string,
    binding: GrantPresenceBinding,
  ): GrantPresenceCheck | undefined {
    const r = this.stmts.newestUnusedPass.get(boundParams(legalBodyId, binding)) as Row | undefined;
    return r ? toCheck(r) : undefined;
  }

  newestBoundTo(
    legalBodyId: string,
    binding: GrantPresenceBinding,
  ): GrantPresenceCheck | undefined {
    const r = this.stmts.newestBound.get(boundParams(legalBodyId, binding)) as Row | undefined;
    return r ? toCheck(r) : undefined;
  }

  fail(checkId: string, code: string): boolean {
    return this.stmts.fail.run(requireCode(code), checkId).changes === 1;
  }

  pass(
    checkId: string,
    input: { sessionNullifier: string; credential: string; worldEnvironment: string; at: number },
  ): GrantPresencePassOutcome {
    return this.passOnce(checkId, {
      nullifier: requireMatch(
        "sessionNullifier",
        input.sessionNullifier,
        CANONICAL_DECIMAL,
        "a whole number in canonical decimal",
      ),
      credential: requireMatch("credential", input.credential, /^.{1,64}$/s, "1 to 64 characters"),
      environment: requireMatch(
        "worldEnvironment",
        input.worldEnvironment,
        /^.{1,32}$/s,
        "1 to 32 characters",
      ),
      at: requireSeconds("at", input.at),
    });
  }

  markUsed(checkId: string, at: number): boolean {
    return this.stmts.markUsed.run(requireSeconds("at", at), checkId).changes === 1;
  }

  failPending(code: string): number {
    return this.stmts.failPending.run(requireCode(code)).changes;
  }
}
