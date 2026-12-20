import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import {
  ECDSA_SIGNATURE,
  LegalBodyInputError,
  MAX_ADOPTION_STATEMENT_BYTES,
  canonicalAgentId,
  isIntegerWithin,
  requireAddress,
  requireHash,
  requireSeconds,
  utf8ByteLength,
} from "./legalBodyInput";

/**
 * THE ADOPTIONS OF AN ORDER'S OPERATING AGREEMENT: one row per order, written once, when its
 * guardian signs the adoption of the agreement frozen for it (`legalBody/adoption.ts`). The link
 * doors read only whether the row exists; the row itself is evidence, holding what the guardian
 * signed (the manifest hash, the text id and version, the guardian, the time it was issued, and the
 * words when the adoption was signed in a form that carries them) and the signature and digest, so
 * the signature can be checked again from the row (`storedAdoptionChecks`). Beside what was signed,
 * it keeps the version of the Guardian's notice the adoption's screen named, where the deployment
 * shows that notice: not signed, and not part of the digest.
 *
 * An adoption in the factory's own form (`legalBody/factoryAdoption.ts`) holds four more values
 * (`factory`): the agent, its key, the version of the legal body's code the body starts on, and
 * that version's implementation. They are written all four or none, and a row with them always
 * holds its words. That form also signs the order's amendment delay, which the row does not hold:
 * it is the order's (`legal_bodies.amendment_delay`), never changed once written, and the check of
 * a stored adoption in that form takes it from the order. The text id and version are kept in every
 * form: what the guardian read, whether or not the form signs them.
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
  /** Unix seconds: when the message was issued. The earlier forms were dated by the server's clock;
   *  the factory's form is dated by the chain's head when its message was served. */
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
  /** What an adoption in the factory's own form signs beyond the earlier forms; null for an
   *  adoption in an earlier form, and for every adoption stored before the columns. */
  factory: {
    /** The ERC-8004 agentId, a uint256 in canonical decimal. */
    agentId: string;
    /** Checksummed: the agent's wallet the guardian adopted for. */
    agentKey: Address;
    /** The number, on the factory's list, of the version of the code the body starts on. */
    startVersion: number;
    /** Checksummed: that version's implementation. */
    implementation: Address;
  } | null;
}

/** An adoption to store. `guardianNoticeVersion` absent is null: no notice was shown. `factory` is
 *  always given: null for an adoption in an earlier form. */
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
  agent_id: string | null;
  agent_key: string | null;
  start_version: number | null;
  implementation: string | null;
}

/**
 * The factory's four fields of a stored row: all four, or null when the row holds none of them. A
 * row that holds some and not the others was not written by this repository, and is never read as
 * an adoption in an earlier form: its read throws.
 */
function factoryFormOf(r: Row): AgreementAdoption["factory"] {
  const { agent_id, agent_key, start_version, implementation } = r;
  if (agent_id === null && agent_key === null && start_version === null && implementation === null)
    return null;
  if (agent_id === null || agent_key === null || start_version === null || implementation === null)
    throw new Error(
      `agreement_adoptions ${r.legal_body_id}: holds some of the factory's four fields and not the others`,
    );
  return {
    agentId: agent_id,
    agentKey: agent_key as Address,
    startVersion: start_version,
    implementation: implementation as Address,
  };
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
    factory: factoryFormOf(r),
  };
}

function requireText(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw new LegalBodyInputError(`${field} must be a non-empty string`);
  return value;
}

/** The words of an adoption: null, or 1 to 2,048 bytes of text in UTF-8, the factory's own limit
 *  (`MAX_ADOPTION_STATEMENT_BYTES`). The column's own CHECK counts characters (see
 *  `AGREEMENT_ADOPTION_STATEMENT_COLUMN` in db.ts). */
function requireStatement(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    utf8ByteLength(value) > MAX_ADOPTION_STATEMENT_BYTES
  )
    throw new LegalBodyInputError(
      `statement must be null or 1 to ${MAX_ADOPTION_STATEMENT_BYTES} bytes of text in UTF-8`,
    );
  return value;
}

/** The factory's four fields as the columns hold them, or null for an adoption in an earlier form.
 *  Anything else, a mix of the four included, is refused: the agentId a uint256 in decimal (stored
 *  in its one spelling, `canonicalAgentId`), the two addresses (stored checksummed), the version a
 *  positive whole number. */
function requireFactoryForm(value: unknown): {
  agent_id: string;
  agent_key: Address;
  start_version: number;
  implementation: Address;
} | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value))
    throw new LegalBodyInputError(
      "factory must be null or the factory's four fields: agentId, agentKey, startVersion and implementation",
    );
  const f = value as Record<string, unknown>;
  const agentId = typeof f.agentId === "string" ? canonicalAgentId(f.agentId) : null;
  if (agentId === null)
    throw new LegalBodyInputError("factory.agentId must be a string holding a uint256 in decimal");
  const agentKey = requireAddress("factory.agentKey", f.agentKey);
  if (!isIntegerWithin(f.startVersion, 1, Number.MAX_SAFE_INTEGER))
    throw new LegalBodyInputError("factory.startVersion must be a positive whole number");
  return {
    agent_id: agentId,
    agent_key: agentKey,
    start_version: f.startVersion,
    implementation: requireAddress("factory.implementation", f.implementation),
  };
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
            digest, adopted_at, statement, guardian_notice_version, agent_id, agent_key,
            start_version, implementation)
         VALUES (@legal_body_id, @manifest_hash, @text_id, @text_version, @guardian, @issued_at,
                 @signature, @digest, @adopted_at, @statement, @guardian_notice_version,
                 @agent_id, @agent_key, @start_version, @implementation)`,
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
    const statement = requireStatement(a.statement);
    const factory = requireFactoryForm(a.factory);
    if (factory !== null && statement === null)
      throw new LegalBodyInputError("an adoption in the factory's form must hold its words");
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
      statement,
      guardian_notice_version: requireNoticeVersion(a.guardianNoticeVersion),
      agent_id: factory?.agent_id ?? null,
      agent_key: factory?.agent_key ?? null,
      start_version: factory?.start_version ?? null,
      implementation: factory?.implementation ?? null,
    });
  }
}
