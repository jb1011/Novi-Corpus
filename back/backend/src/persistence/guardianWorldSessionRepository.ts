import type Database from "better-sqlite3";
import { LegalBodyInputError, requireSeconds } from "./legalBodyInput";
import type { GuardianVerification } from "./worldStore";

/**
 * THE GUARDIAN'S WORLD ID SESSION: the session World ID created inside the Guardian's own
 * uniqueness proof, kept beside that verification, one per verification. Only the World ID that
 * made the proof can prove the session again, so the presence check before a grant proves this
 * session (`legalBody/grantPresence.ts`): that is how it checks "this person", not "a person".
 *
 * Written once per verification by the Guardian gate, from World's verify answer, never from a
 * client's post; never replaced, never a second for one verification, never one for a waiver. The
 * session's id is never served, never logged and never public: this repository answers it to the
 * doors that hand it to World, and to nothing else. The table, and the guards the database itself
 * holds, are `guardian_world_sessions` in db.ts.
 *
 * Which session a door reads: the one of the account's current verification row, by its
 * nullifier (`findOf`). The current row is the one `WorldStore.findByTenant` answers, which is the
 * row `assertRealHuman` answers: so a second World ID that verified on the same account, where
 * that is still possible, holds a session of its own and never inherits the first one's.
 *
 * A value no row may hold (an empty key, session id or environment, a time that is not unix
 * seconds) throws a `LegalBodyInputError` before anything is written: a bug in the caller.
 */

/** A session, as stored. `createdAt` is unix seconds. */
export interface GuardianWorldSession {
  /** The verification's key: its nullifier and its action. */
  nullifier: string;
  action: string;
  /** The verification's account, as `guardian_verifications` holds it. */
  tenantId: string;
  /** World's opaque id. Never served, never logged. */
  sessionId: string;
  /** World's environment, as its verify answer stated it. */
  environment: string;
  createdAt: number;
}

export interface GuardianWorldSessionRepository {
  /**
   * Writes the session of a verification, once: true when this call wrote it; false when that
   * verification already holds one, which stays as it is, whatever was given. The database refuses
   * (and this throws) a verification that does not exist, one of another account, a waiver's, and
   * a session id another verification holds.
   */
  record(session: GuardianWorldSession): boolean;
  /** The session of the verification row `verification` (its nullifier and action) on its own
   *  account; undefined when it holds none. */
  findOf(
    verification: Pick<GuardianVerification, "nullifier" | "action" | "tenantId">,
  ): GuardianWorldSession | undefined;
}

interface Row {
  nullifier: string;
  action: string;
  tenant_id: string;
  session_id: string;
  environment: string;
  created_at: number;
}

function toSession(r: Row): GuardianWorldSession {
  return {
    nullifier: r.nullifier,
    action: r.action,
    tenantId: r.tenant_id,
    sessionId: r.session_id,
    environment: r.environment,
    createdAt: r.created_at,
  };
}

function requireText(field: string, value: unknown): string {
  if (typeof value !== "string" || value === "")
    throw new LegalBodyInputError(`${field} must be a string that is not empty`);
  return value;
}

export class SqliteGuardianWorldSessionRepository implements GuardianWorldSessionRepository {
  private readonly stmts;
  private readonly recordOnce: (row: Row) => boolean;

  constructor(db: Database.Database) {
    this.stmts = {
      find: db.prepare(
        `SELECT * FROM guardian_world_sessions
          WHERE nullifier = ? AND action = ? AND tenant_id = ?`,
      ),
      held: db.prepare("SELECT 1 FROM guardian_world_sessions WHERE nullifier = ? AND action = ?"),
      insert: db.prepare(
        `INSERT INTO guardian_world_sessions
           (nullifier, action, tenant_id, session_id, environment, created_at)
         VALUES (@nullifier, @action, @tenant_id, @session_id, @environment, @created_at)`,
      ),
    };
    // Read and written under one write lock, so two writers never both find the verification
    // without a session; the table's trigger refuses a second all the same.
    const once = db.transaction((row: Row): boolean => {
      if (this.stmts.held.get(row.nullifier, row.action) !== undefined) return false;
      this.stmts.insert.run(row);
      return true;
    });
    this.recordOnce = (row) => once.immediate(row);
  }

  record(session: GuardianWorldSession): boolean {
    return this.recordOnce({
      nullifier: requireText("nullifier", session.nullifier),
      action: requireText("action", session.action),
      tenant_id: requireText("tenantId", session.tenantId),
      session_id: requireText("sessionId", session.sessionId),
      environment: requireText("environment", session.environment),
      created_at: requireSeconds("createdAt", session.createdAt),
    });
  }

  findOf(
    verification: Pick<GuardianVerification, "nullifier" | "action" | "tenantId">,
  ): GuardianWorldSession | undefined {
    const r = this.stmts.find.get(
      verification.nullifier,
      verification.action,
      verification.tenantId,
    ) as Row | undefined;
    return r ? toSession(r) : undefined;
  }
}
