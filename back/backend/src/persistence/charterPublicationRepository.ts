import type Database from "better-sqlite3";
import type { Hex } from "viem";
import { LegalBodyInputError, requireHash, requireSeconds } from "./legalBodyInput";

/**
 * THE FIRST PUBLICATIONS OF A LEGAL BODY'S CHARTER: one row per legal body and text, written once,
 * the first time this record showed that text. A row says "this record first showed this text of
 * this legal body at this time". The text is named by its manifest hash, so a text amended later
 * is another manifest, and another row.
 *
 * The table and the guards the database itself holds (no update, no delete, no insert over a
 * stored key) are `charter_publications` in db.ts.
 *
 * By the rules of the legal-body tables (`legalBodyInput.ts`), it throws a `LegalBodyInputError`,
 * before anything is written, for a value no row may hold: that is a bug in the caller, never the
 * outcome of a race. A hash is taken only in the spelling rows store it, lower case: one in any
 * other letter case is refused, never lowered.
 */

export interface CharterPublication {
  legalBodyId: string;
  /** Lower-case. */
  manifestHash: Hex;
  /** Unix seconds: when this record first showed the text. */
  publishedAt: number;
}

export interface CharterPublicationRepository {
  /** The first publication of this text of this legal body, or undefined. */
  find(legalBodyId: string, manifestHash: Hex): CharterPublication | undefined;
  /**
   * The first publication of this text of this legal body: the stored one when there is one,
   * else a row written now with `at` (unix seconds). The first write stays for good. One
   * IMMEDIATE transaction, so two processes that publish at once keep one time.
   */
  publishOnce(
    legalBodyId: string,
    manifestHash: Hex,
    at: number,
  ): { publication: CharterPublication; written: boolean };
}

interface Row {
  legal_body_id: string;
  manifest_hash: string;
  published_at: number;
}

function toPublication(r: Row): CharterPublication {
  return {
    legalBodyId: r.legal_body_id,
    manifestHash: r.manifest_hash as Hex,
    publishedAt: r.published_at,
  };
}

/** The hash as given, when it is 32 bytes in lower case: `requireHash` answers the lower-case
 *  spelling of a hash in either letter case, so a value that was not already that spelling is
 *  refused here. */
function requireLowerHash(field: string, value: unknown): Hex {
  if (requireHash(field, value) !== value)
    throw new LegalBodyInputError(`${field} must be in lower case`);
  return value as Hex;
}

export class SqliteCharterPublicationRepository implements CharterPublicationRepository {
  private readonly stmts;

  constructor(private readonly db: Database.Database) {
    this.stmts = {
      // The primary key (legal_body_id, manifest_hash) answers this from its index.
      find: db.prepare(
        `SELECT legal_body_id, manifest_hash, published_at FROM charter_publications
          WHERE legal_body_id = ? AND manifest_hash = ?`,
      ),
      insert: db.prepare(
        `INSERT INTO charter_publications (legal_body_id, manifest_hash, published_at)
         VALUES (@legal_body_id, @manifest_hash, @published_at)`,
      ),
    };
  }

  find(legalBodyId: string, manifestHash: Hex): CharterPublication | undefined {
    const row = this.stmts.find.get(legalBodyId, manifestHash) as Row | undefined;
    return row === undefined ? undefined : toPublication(row);
  }

  publishOnce(
    legalBodyId: string,
    manifestHash: Hex,
    at: number,
  ): { publication: CharterPublication; written: boolean } {
    if (typeof legalBodyId !== "string" || legalBodyId === "")
      throw new LegalBodyInputError("legalBodyId must be a legal body's id");
    const hash = requireLowerHash("manifestHash", manifestHash);
    const publishedAt = requireSeconds("at", at);
    // IMMEDIATE when called outside a transaction: the write lock is held from the read, so no
    // other writer can store a first publication between the read and the insert. Inside a
    // caller's transaction it is a savepoint, and the primary key and the trigger still keep the
    // first time.
    return this.db
      .transaction((): { publication: CharterPublication; written: boolean } => {
        const stored = this.find(legalBodyId, hash);
        if (stored !== undefined) return { publication: stored, written: false };
        this.stmts.insert.run({
          legal_body_id: legalBodyId,
          manifest_hash: hash,
          published_at: publishedAt,
        });
        return { publication: { legalBodyId, manifestHash: hash, publishedAt }, written: true };
      })
      .immediate();
  }
}
