import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import {
  ECDSA_SIGNATURE,
  LegalBodyInputError,
  requireAddress,
  requireHash,
  requireSeconds,
} from "./legalBodyInput";

/**
 * THE ADOPTIONS OF AN ORDER'S OPERATING AGREEMENT: one row per order, written once, when its
 * guardian signs the adoption of the agreement frozen for it (`legalBody/adoption.ts`). The link
 * doors read only whether the row exists; the row itself is evidence, holding exactly what the
 * guardian signed (the manifest hash, the text id and version, the guardian, the time it was
 * issued, and the words when the adoption was signed in the form that carries them) and the
 * signature and digest, so the signature can be checked again from the row alone. Beside what was
 * signed, it keeps the version of the Guardian's notice the adoption's screen named, where the
 * deployment shows that notice: not signed, and not part of the digest.
 *
 * The table and the guards the database itself holds (one row per order, no update, no delete, no
 * replace) are `agreement_adoptions` in db.ts.
 */

export interface AgreementAdoption {
  legalBodyId: string;
  /** The order's frozen manifest hash, lower-case. */
  manifestHash: Hex;
  textId: string;
  textVersion: string;
  /** Checksummed: always the order's tenant. */
  guardian: Address;
  /** Unix seconds: when the message was issued, by the server's clock. */
  issuedAt: number;
  /** 65 bytes, lower-case hex. */
  signature: Hex;
  /** The EIP-712 digest the signature covers, lower-case. */
  digest: Hex;
  /** Unix seconds: when the adoption was stored. */
  adoptedAt: number;
  /** UTC, `YYYY-MM-DD HH:MM:SS`. */
  createdAt: string;
  /** The words that were signed, or null: an adoption signed by its six fields alone. */
  statement: string | null;
  /** The version of the Guardian's notice the adoption's screen named, the one the deployment
   *  served at the adoption; null where the deployment showed no notice, and for every adoption
   *  stored before the column. */
  guardianNoticeVersion: string | null;
}

/** An adoption to store. `guardianNoticeVersion` absent is null: no notice was shown. */
export type NewAgreementAdoption = Omit<
  AgreementAdoption,
  "createdAt" | "guardianNoticeVersion"
> & {
  guardianNoticeVersion?: string | null;
};

export interface LegalBodyAdoptionRepository {
  /** The order's adoption, if one was stored. */
  find(legalBodyId: string): AgreementAdoption | undefined;
  /**
   * Stores the adoption. Throws a `LegalBodyInputError`, before writing, for a value no row may
   * hold; throws the database's own refusal for a second adoption of the same order and for an
   * order that does not exist.
   */
  insert(a: NewAgreementAdoption): void;
}

interface Row {
  legal_body_id: string;
  manifest_hash: string;
  text_id: string;
  text_version: string;
  guardian: string;
  issued_at: number;
  signature: string;
  digest: string;
  adopted_at: number;
  created_at: string;
  statement: string | null;
  guardian_notice_version: string | null;
}

function toAdoption(r: Row): AgreementAdoption {
  return {
    legalBodyId: r.legal_body_id,
    manifestHash: r.manifest_hash as Hex,
    textId: r.text_id,
    textVersion: r.text_version,
    guardian: r.guardian as Address,
    issuedAt: r.issued_at,
    signature: r.signature as Hex,
    digest: r.digest as Hex,
    adoptedAt: r.adopted_at,
    createdAt: r.created_at,
    statement: r.statement,
    guardianNoticeVersion: r.guardian_notice_version,
  };
}

function requireText(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw new LegalBodyInputError(`${field} must be a non-empty string`);
  return value;
}

/** The words of an adoption: null, or 1 to 2,000 characters of text, as the column holds them. */
function requireStatement(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length < 1 || value.length > 2000)
    throw new LegalBodyInputError("statement must be null or 1 to 2000 characters of text");
  return value;
}

/** The version of the Guardian's notice: null (absent is null), or 1 to 100 characters of text, as
 *  the column holds it. */
function requireNoticeVersion(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length < 1 || value.length > 100)
    throw new LegalBodyInputError(
      "guardianNoticeVersion must be null or 1 to 100 characters of text",
    );
  return value;
}

export class SqliteLegalBodyAdoptionRepository implements LegalBodyAdoptionRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      insert: db.prepare(
        `INSERT INTO agreement_adoptions
           (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
            digest, adopted_at, statement, guardian_notice_version)
         VALUES (@legal_body_id, @manifest_hash, @text_id, @text_version, @guardian, @issued_at,
                 @signature, @digest, @adopted_at, @statement, @guardian_notice_version)`,
      ),
      find: db.prepare("SELECT * FROM agreement_adoptions WHERE legal_body_id = ?"),
    };
  }

  find(legalBodyId: string): AgreementAdoption | undefined {
    const row = this.stmts.find.get(legalBodyId) as Row | undefined;
    return row === undefined ? undefined : toAdoption(row);
  }

  insert(a: NewAgreementAdoption): void {
    if (typeof a.signature !== "string" || !ECDSA_SIGNATURE.test(a.signature))
      throw new LegalBodyInputError("signature must be 0x and 130 hex digits (65 bytes)");
    this.stmts.insert.run({
      legal_body_id: requireText("legalBodyId", a.legalBodyId),
      manifest_hash: requireHash("manifestHash", a.manifestHash),
      text_id: requireText("textId", a.textId),
      text_version: requireText("textVersion", a.textVersion),
      guardian: requireAddress("guardian", a.guardian),
      issued_at: requireSeconds("issuedAt", a.issuedAt),
      signature: a.signature.toLowerCase(),
      digest: requireHash("digest", a.digest),
      adopted_at: requireSeconds("adoptedAt", a.adoptedAt),
      statement: requireStatement(a.statement),
      guardian_notice_version: requireNoticeVersion(a.guardianNoticeVersion),
    });
  }
}
