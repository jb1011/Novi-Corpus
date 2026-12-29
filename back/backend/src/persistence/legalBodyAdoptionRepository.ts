import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import {
  type GuardianSigner,
  type SignerColumns,
  guardianSignerOf,
  signerColumns,
} from "./guardianSigner";
import {
  ECDSA_SIGNATURE,
  LegalBodyInputError,
  MAX_ADOPTION_STATEMENT_BYTES,
  MAX_ADOPTION_STATEMENT_CHARACTERS,
  canonicalAgentId,
  characterLength,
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
 * Each row names who made its signature (`signer`, `guardianSigner.ts`): the guardian's own key,
 * the only signer the door takes, or the single owner of a guardian that is a contract account,
 * with the block at which the account answered for the signature. An adoption that does not name
 * its signer is refused. The check from the row alone (`storedAdoptionChecks`) reads a key's
 * signature only and answers false for a contract's row, until it reads `signer`: so it changes
 * before anything writes a contract's row. That a contract account answered for its owner's
 * signature is the chain's to say, at the row's block.
 *
 * An adoption in the factory's own form (`legalBody/factoryAdoption.ts`) holds five more values
 * (`factory`): the agent, its key, the version of the legal body's code the body starts on, that
 * version's implementation, and the amendment delay the guardian signed, the order's
 * (`legal_bodies.amendment_delay`). They are written all five or none, and a row with them always
 * holds its words, so a stored adoption in that form is checked again from its row alone
 * (`storedAdoptionChecks`). The delay came after the four: a row in that form stored before its
 * column would read back with the four and no delay, and would not check. The text id and version
 * are kept in every form: what the guardian read, whether or not the form signs them.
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
  /** Checksummed: the order's guardian. */
  guardian: Address;
  /** Who made the signature, its key in lower case: the guardian itself, or the owner of a
   *  guardian that is a contract account. */
  signer: GuardianSigner;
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
    /** Seconds: the amendment delay the guardian signed, the order's. Null only in a row in this
     *  form stored before the delay's column, which does not check. */
    amendmentDelay: number | null;
  } | null;
}

/** An adoption to store. `guardianNoticeVersion` absent is null: no notice was shown. `signer` is
 *  always given, its key in any letter case. `factory` is always given: null for an adoption in an
 *  earlier form, and in the factory's form all five of its values, the amendment delay included. */
export type NewAgreementAdoption = Omit<
  AgreementAdoption,
  "createdAt" | "guardianNoticeVersion" | "factory"
> & {
  guardianNoticeVersion?: string | null;
  factory:
    | (Omit<NonNullable<AgreementAdoption["factory"]>, "amendmentDelay"> & {
        amendmentDelay: number;
      })
    | null;
};

export interface LegalBodyAdoptionRepository {
  /** The order's adoption, if one was stored. */
  find(legalBodyId: string): AgreementAdoption | undefined;
  /**
   * Stores the adoption. Throws a `LegalBodyInputError`, before writing, for a value no row may
   * hold; throws the database's own refusal for a second adoption of the same order, for an order
   * that does not exist, and for a contract's adoption whose agent's key is the key that signed.
   */
  insert(a: NewAgreementAdoption): void;
}

interface Row extends SignerColumns {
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
  amendment_delay: number | null;
}

/**
 * The factory's fields of a stored row: the four that came first and the amendment delay, or null
 * when the row holds none of them. The four with no delay are a row in that form stored before the
 * delay's column: read with a null delay. A row that holds some of the four and not the others, or
 * a delay without the four, was not written by this repository, and is never read as an adoption
 * in an earlier form: its read throws.
 */
function factoryFormOf(r: Row): AgreementAdoption["factory"] {
  const { agent_id, agent_key, start_version, implementation, amendment_delay } = r;
  if (
    agent_id === null &&
    agent_key === null &&
    start_version === null &&
    implementation === null
  ) {
    if (amendment_delay !== null)
      throw new Error(
        `agreement_adoptions ${r.legal_body_id}: holds an amendment delay without the factory's four fields`,
      );
    return null;
  }
  if (agent_id === null || agent_key === null || start_version === null || implementation === null)
    throw new Error(
      `agreement_adoptions ${r.legal_body_id}: holds some of the factory's four fields and not the others`,
    );
  return {
    agentId: agent_id,
    agentKey: agent_key as Address,
    startVersion: start_version,
    implementation: implementation as Address,
    amendmentDelay: amendment_delay,
  };
}

function toAdoption(r: Row): AgreementAdoption {
  return {
    legalBodyId: r.legal_body_id,
    manifestHash: r.manifest_hash as Hex,
    textId: r.text_id,
    textVersion: r.text_version,
    guardian: r.guardian as Address,
    signer: guardianSignerOf(r),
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
 *  (`MAX_ADOPTION_STATEMENT_BYTES`), and at most 2,000 characters, the limit of the column's own
 *  CHECK (`MAX_ADOPTION_STATEMENT_CHARACTERS`, `AGREEMENT_ADOPTION_STATEMENT_COLUMN` in db.ts),
 *  counted as that CHECK counts them (`characterLength`). So words the column would refuse are
 *  refused here, with this error, before the database is asked. */
function requireStatement(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    utf8ByteLength(value) > MAX_ADOPTION_STATEMENT_BYTES ||
    characterLength(value) > MAX_ADOPTION_STATEMENT_CHARACTERS
  )
    throw new LegalBodyInputError(
      `statement must be null or 1 to ${MAX_ADOPTION_STATEMENT_BYTES} bytes of text in UTF-8, and at most ${MAX_ADOPTION_STATEMENT_CHARACTERS} characters`,
    );
  return value;
}

/** The bounds of an order's amendment delay, in seconds, the factory's: the CHECK of
 *  `legal_bodies.amendment_delay`, which the adoption's column repeats. */
const MIN_AMENDMENT_DELAY_SECONDS = 172_800;
const MAX_AMENDMENT_DELAY_SECONDS = 2_592_000;

/** The factory's five fields as the columns hold them, or null for an adoption in an earlier form.
 *  Anything else, a mix of the five included, is refused: the agentId a uint256 in decimal (stored
 *  in its one spelling, `canonicalAgentId`), the two addresses (stored checksummed), the version a
 *  positive whole number, the amendment delay a whole number of seconds within the factory's
 *  bounds. */
function requireFactoryForm(value: unknown): {
  agent_id: string;
  agent_key: Address;
  start_version: number;
  implementation: Address;
  amendment_delay: number;
} | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value))
    throw new LegalBodyInputError(
      "factory must be null or the factory's five fields: agentId, agentKey, startVersion, implementation and amendmentDelay",
    );
  const f = value as Record<string, unknown>;
  const agentId = typeof f.agentId === "string" ? canonicalAgentId(f.agentId) : null;
  if (agentId === null)
    throw new LegalBodyInputError("factory.agentId must be a string holding a uint256 in decimal");
  const agentKey = requireAddress("factory.agentKey", f.agentKey);
  if (!isIntegerWithin(f.startVersion, 1, Number.MAX_SAFE_INTEGER))
    throw new LegalBodyInputError("factory.startVersion must be a positive whole number");
  const implementation = requireAddress("factory.implementation", f.implementation);
  if (!isIntegerWithin(f.amendmentDelay, MIN_AMENDMENT_DELAY_SECONDS, MAX_AMENDMENT_DELAY_SECONDS))
    throw new LegalBodyInputError(
      `factory.amendmentDelay must be a whole number of seconds from ${MIN_AMENDMENT_DELAY_SECONDS} to ${MAX_AMENDMENT_DELAY_SECONDS}`,
    );
  return {
    agent_id: agentId,
    agent_key: agentKey,
    start_version: f.startVersion,
    implementation,
    amendment_delay: f.amendmentDelay,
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
            start_version, implementation, amendment_delay, signer_kind, signature_checked_block,
            signer_key)
         VALUES (@legal_body_id, @manifest_hash, @text_id, @text_version, @guardian, @issued_at,
                 @signature, @digest, @adopted_at, @statement, @guardian_notice_version,
                 @agent_id, @agent_key, @start_version, @implementation, @amendment_delay,
                 @signer_kind, @signature_checked_block, @signer_key)`,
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
    const guardian = requireAddress("guardian", a.guardian);
    this.stmts.insert.run({
      legal_body_id: requireText("legalBodyId", a.legalBodyId),
      manifest_hash: requireHash("manifestHash", a.manifestHash),
      text_id: requireText("textId", a.textId),
      text_version: requireText("textVersion", a.textVersion),
      guardian,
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
      amendment_delay: factory?.amendment_delay ?? null,
      ...signerColumns(a.signer, guardian),
    });
  }
}
