import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import type { Grant } from "../legalBody/grant";
import { SqliteCharterGrantRepository } from "./charterGrantRepository";
import {
  type GuardianSigner,
  type SignerColumns,
  guardianSignerOf,
  signerColumns,
} from "./guardianSigner";
import {
  ECDSA_SIGNATURE,
  LegalBodyInputError,
  isIntegerWithin,
  requireAddress,
  requireHash,
  requireSeconds,
} from "./legalBodyInput";
import { SqliteLegalBodyRepository } from "./legalBodyRepository";

/**
 * THE CHANGES OF AN ORDER'S GRANTS: one row per narrowing or revocation the Guardian signs, written
 * once. A row holds the Guardian's signed act (the grant and the version it changes, that version's
 * digest, the digest of the version a narrowing makes, the Guardian, the time the message was
 * issued, the signature, the digest it covers and the words signed) and the time the change was
 * written, so the signature can be checked again from the row alone.
 *
 * Each row names who made its signature (`signer`, `guardianSigner.ts`): the Guardian's own key,
 * the only signer the doors take, or the single owner of a Guardian that is a contract account,
 * with the block at which the account answered for the signature. A change that does not name its
 * signer is refused. The check from the row alone (`storedGrantChangeChecks`) reads a key's
 * signature only and answers false for a contract's row, until it reads `signer`: so it changes
 * before anything writes a contract's row. That a contract account answered for its owner's
 * signature is the chain's to say, at the row's block.
 *
 * A narrowing is also the grant's next version, a row of `charter_grants`; a revocation is a row
 * here only, since a grant that allows nothing cannot be built. Each is written with the
 * Guardian's note in the body's event log, the three in one IMMEDIATE transaction that reads the
 * grant's latest version first: a change names the version it changes, and when that is no longer
 * the latest (or the grant is revoked) nothing is written and `GrantChangeConflict` is thrown.
 *
 * The table and the guards the database itself holds (no update, no delete, a version changed
 * once, a change of the latest version only, nothing after a revocation) are
 * `charter_grant_changes` in db.ts.
 *
 * By the rules of the legal-body tables (`legalBodyInput.ts`), it throws a `LegalBodyInputError`,
 * before anything is written, for a value no row may hold: that is a bug in the caller, never the
 * outcome of a race. Hashes, the Guardian's address, the signer's key and the signature are stored
 * in lower case.
 */

export type GrantChangeKind = "narrowed" | "revoked";

export interface CharterGrantChangeRow {
  legalBodyId: string;
  grantNumber: number;
  /** The version the change changes: the grant's latest when the change was written. */
  fromVersion: number;
  kind: GrantChangeKind;
  /** The digest of version `fromVersion`, lower-case. */
  fromDigest: Hex;
  /** The digest of version `fromVersion + 1`, lower-case, for a narrowing; null for a revocation. */
  toDigest: Hex | null;
  /** Lower-case: the Guardian in whose name the change is signed. */
  guardian: Address;
  /** Who made the signature, its key in lower case: the Guardian itself, or the owner of a Guardian
   *  that is a contract account. */
  signer: GuardianSigner;
  /** Unix seconds: when the message was issued, by the server's clock. */
  issuedAt: number;
  /** 65 bytes, lower-case hex. */
  signature: Hex;
  /** The EIP-712 digest the signature covers, lower-case. */
  signedDigest: Hex;
  /** The words that were signed. */
  statement: string;
  /** Unix seconds: when the change was written, and took effect. */
  changedAt: number;
}

/** The Guardian's signed act, with who made its signature, and the time it is written (the
 *  caller's clock), as `narrow` and `revoke` take it. */
export type GrantChangeAct = Omit<CharterGrantChangeRow, "legalBodyId" | "kind" | "toDigest">;

/**
 * A change that names a version that is no longer its grant's latest, or a grant that is revoked or
 * that the body does not have, read under the write lock before anything is written: another
 * change was written meanwhile. The one refusal of `narrow` and `revoke` that is the outcome of a
 * race, so the caller can tell it apart from every other failure.
 */
export class GrantChangeConflict extends Error {
  constructor(
    readonly legalBodyId: string,
    readonly grantNumber: number,
    /** The version the change names. */
    readonly fromVersion: number,
    /** The grant's latest version, or null when the body has no row of that grant. */
    readonly latestVersion: number | null,
    readonly revoked: boolean,
  ) {
    super(
      `grant ${grantNumber} of ${legalBodyId} changed meanwhile: the change names version ${fromVersion}, the latest is ${latestVersion ?? "none"}${revoked ? ", revoked" : ""}`,
    );
    this.name = "GrantChangeConflict";
  }
}

export interface CharterGrantChangeRepository {
  /** The body's changes, by grant number, then version changed: the order they were written in. */
  list(legalBodyId: string): CharterGrantChangeRow[];
  /** The latest `changedAt` of the body's changes, or null when it has none. */
  latestChangedAt(legalBodyId: string): number | null;
  /** The body's change whose signature covers `signedDigest`, in either letter case, if any. */
  findBySignedDigest(legalBodyId: string, signedDigest: Hex): CharterGrantChangeRow | undefined;
  /**
   * Narrows the grant: in one IMMEDIATE transaction, `grant` as the grant's next version (through
   * the checks of the grant rows' own repository), the change, and the Guardian's note
   * `{ act: "grant_narrowed", grantNumber, fromVersion, toVersion, toDigest }`. `grant` must be
   * version `fromVersion + 1` of the grant the change names. Throws `GrantChangeConflict` when the
   * grant's latest version is no longer `fromVersion`, or the grant is revoked; any other failure
   * as the database or `LegalBodyInputError` throws it. Nothing is written unless all three are.
   */
  narrow(legalBodyId: string, grant: Grant, change: GrantChangeAct): CharterGrantChangeRow;
  /**
   * Revokes the grant: in one IMMEDIATE transaction, the change and the Guardian's note
   * `{ act: "grant_revoked", grantNumber, fromVersion }`. No grant row. Refuses as `narrow` does.
   */
  revoke(legalBodyId: string, change: GrantChangeAct): CharterGrantChangeRow;
}

/** The longest statement a row holds, in characters: the table's CHECK holds the same. */
const MAX_STATEMENT_LENGTH = 2000;
/** Printable ASCII, the only characters the words of a change are written in: so their length in
 *  bytes is their length in characters, as the table's CHECK holds. */
const STATEMENT = new RegExp(`^[ -~]{1,${MAX_STATEMENT_LENGTH}}$`);

interface Row extends SignerColumns {
  legal_body_id: string;
  grant_number: number;
  from_version: number;
  kind: GrantChangeKind;
  from_digest: string;
  to_digest: string | null;
  guardian: string;
  issued_at: number;
  signature: string;
  signed_digest: string;
  statement: string;
  changed_at: number;
}

function toChangeRow(r: Row): CharterGrantChangeRow {
  return {
    legalBodyId: r.legal_body_id,
    grantNumber: r.grant_number,
    fromVersion: r.from_version,
    kind: r.kind,
    fromDigest: r.from_digest as Hex,
    toDigest: r.to_digest as Hex | null,
    guardian: r.guardian as Address,
    signer: guardianSignerOf(r),
    issuedAt: r.issued_at,
    signature: r.signature as Hex,
    signedDigest: r.signed_digest as Hex,
    statement: r.statement,
    changedAt: r.changed_at,
  };
}

function requireWholeFromOne(field: string, value: unknown): number {
  if (!isIntegerWithin(value, 1, Number.MAX_SAFE_INTEGER))
    throw new LegalBodyInputError(`${field} must be a whole number of at least 1`);
  return value;
}

function requireBodyId(value: unknown): string {
  if (typeof value !== "string" || value === "")
    throw new LegalBodyInputError("legalBodyId must be a legal body's id");
  return value;
}

/** The row a change is stored as, every value in the spelling rows store it, or a
 *  `LegalBodyInputError` naming the first value no row may hold. */
function rowOfAct(
  legalBodyId: unknown,
  kind: GrantChangeKind,
  change: GrantChangeAct,
  toDigest: Hex | null,
): Row {
  if (typeof change.signature !== "string" || !ECDSA_SIGNATURE.test(change.signature))
    throw new LegalBodyInputError("signature must be 0x and 130 hex digits (65 bytes)");
  if (typeof change.statement !== "string" || !STATEMENT.test(change.statement))
    throw new LegalBodyInputError(
      `statement must be 1 to ${MAX_STATEMENT_LENGTH} characters of printable ASCII`,
    );
  const guardian = requireAddress("guardian", change.guardian);
  return {
    legal_body_id: requireBodyId(legalBodyId),
    grant_number: requireWholeFromOne("grantNumber", change.grantNumber),
    from_version: requireWholeFromOne("fromVersion", change.fromVersion),
    kind,
    from_digest: requireHash("fromDigest", change.fromDigest),
    to_digest: toDigest,
    guardian: guardian.toLowerCase(),
    issued_at: requireSeconds("issuedAt", change.issuedAt),
    signature: change.signature.toLowerCase(),
    signed_digest: requireHash("signedDigest", change.signedDigest),
    statement: change.statement,
    changed_at: requireSeconds("changedAt", change.changedAt),
    ...signerColumns(change.signer, guardian),
  };
}

export class SqliteCharterGrantChangeRepository implements CharterGrantChangeRepository {
  private readonly stmts;
  /** The grant rows and the event log, over the same connection, so that their writes are in the
   *  transaction of the change. */
  private readonly grants: SqliteCharterGrantRepository;
  private readonly bodies: SqliteLegalBodyRepository;

  constructor(private readonly db: Database.Database) {
    this.grants = new SqliteCharterGrantRepository(db);
    this.bodies = new SqliteLegalBodyRepository(db);
    this.stmts = {
      insert: db.prepare(
        `INSERT INTO charter_grant_changes
           (legal_body_id, grant_number, from_version, kind, from_digest, to_digest, guardian,
            issued_at, signature, signed_digest, statement, changed_at, signer_kind,
            signature_checked_block, signer_key)
         VALUES (@legal_body_id, @grant_number, @from_version, @kind, @from_digest, @to_digest,
                 @guardian, @issued_at, @signature, @signed_digest, @statement, @changed_at,
                 @signer_kind, @signature_checked_block, @signer_key)`,
      ),
      // The primary key (legal_body_id, grant_number, from_version) answers these three from its
      // index: the body's rows are a range of it.
      list: db.prepare(
        `SELECT * FROM charter_grant_changes WHERE legal_body_id = ?
          ORDER BY grant_number, from_version`,
      ),
      latestChangedAt: db
        .prepare("SELECT MAX(changed_at) FROM charter_grant_changes WHERE legal_body_id = ?")
        .pluck(),
      findBySignedDigest: db.prepare(
        "SELECT * FROM charter_grant_changes WHERE legal_body_id = ? AND signed_digest = ?",
      ),
      revoked: db
        .prepare(
          `SELECT 1 FROM charter_grant_changes
            WHERE legal_body_id = ? AND grant_number = ? AND kind = 'revoked'`,
        )
        .pluck(),
      // The primary key of `charter_grants` answers this from its index.
      latestVersion: db
        .prepare(
          `SELECT grant_version FROM charter_grants WHERE legal_body_id = ? AND grant_number = ?
            ORDER BY grant_version DESC LIMIT 1`,
        )
        .pluck(),
    };
  }

  list(legalBodyId: string): CharterGrantChangeRow[] {
    return (this.stmts.list.all(legalBodyId) as Row[]).map(toChangeRow);
  }

  latestChangedAt(legalBodyId: string): number | null {
    return (this.stmts.latestChangedAt.get(legalBodyId) as number | null | undefined) ?? null;
  }

  findBySignedDigest(legalBodyId: string, signedDigest: Hex): CharterGrantChangeRow | undefined {
    const row = this.stmts.findBySignedDigest.get(
      legalBodyId,
      requireHash("signedDigest", signedDigest),
    ) as Row | undefined;
    return row === undefined ? undefined : toChangeRow(row);
  }

  narrow(legalBodyId: string, grant: Grant, change: GrantChangeAct): CharterGrantChangeRow {
    const row = rowOfAct(legalBodyId, "narrowed", change, null);
    if (grant.value.number !== row.grant_number || grant.value.version !== row.from_version + 1)
      throw new LegalBodyInputError(
        "grant must be the version after the one the change names, of the same grant",
      );
    return this.db
      .transaction((): CharterGrantChangeRow => {
        this.assertLatest(row);
        // The grant rows' own repository refuses a grant that is not the one its canonical form
        // states, so the digest written below is the digest of the row it writes.
        this.grants.insert(row.legal_body_id, grant);
        const stored: Row = { ...row, to_digest: grant.digest };
        this.stmts.insert.run(stored);
        this.bodies.recordEvent(row.legal_body_id, "note", "tenant", null, {
          act: "grant_narrowed",
          grantNumber: row.grant_number,
          fromVersion: row.from_version,
          toVersion: grant.value.version,
          toDigest: grant.digest,
        });
        return toChangeRow(stored);
      })
      .immediate();
  }

  revoke(legalBodyId: string, change: GrantChangeAct): CharterGrantChangeRow {
    const row = rowOfAct(legalBodyId, "revoked", change, null);
    return this.db
      .transaction((): CharterGrantChangeRow => {
        this.assertLatest(row);
        this.stmts.insert.run(row);
        this.bodies.recordEvent(row.legal_body_id, "note", "tenant", null, {
          act: "grant_revoked",
          grantNumber: row.grant_number,
          fromVersion: row.from_version,
        });
        return toChangeRow(row);
      })
      .immediate();
  }

  /** Under the write lock, before any write: the version the change names is its grant's latest,
   *  and the grant is not revoked. Else `GrantChangeConflict`. */
  private assertLatest(row: Row): void {
    const latest = this.stmts.latestVersion.get(row.legal_body_id, row.grant_number) as
      | number
      | undefined;
    const revoked = this.stmts.revoked.get(row.legal_body_id, row.grant_number) !== undefined;
    if (latest !== row.from_version || revoked)
      throw new GrantChangeConflict(
        row.legal_body_id,
        row.grant_number,
        row.from_version,
        latest ?? null,
        revoked,
      );
  }
}
