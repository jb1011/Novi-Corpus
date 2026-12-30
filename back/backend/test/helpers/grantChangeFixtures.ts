import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { type Grant, SCHEDULE_A_WORDING } from "../../src/legalBody/grant";
import {
  type GrantChangeBody,
  buildGrantNarrowingMessage,
  buildGrantRevocationMessage,
  grantChangeDigest,
  grantChangeTypedDataWire,
} from "../../src/legalBody/grantChange";
import type {
  CharterGrantChangeRepository,
  CharterGrantChangeRow,
} from "../../src/persistence/charterGrantChangeRepository";
import { migrate } from "../../src/persistence/db";

/**
 * The fixtures of a grant's changes: a change signed over the message the server builds and
 * written through the repository, as an acting door writes one; and rows written past the
 * database's own guards, for a lineage no door and no trigger would let through.
 *
 * Every key that signs is made in the test that uses it; every amount of a grant is a made-up
 * fixture (`grantFixtures.ts`).
 */

/**
 * A change of `from`, the latest version of the body's grant: a narrowing into `to` (its next
 * version), or a revocation (`to` null). The message is built from the body's facts and the two
 * versions as the server builds it, names `guardian` (the body's Guardian unless told otherwise),
 * is signed by `signer` as a wallet signs the served typed data, and is written through the
 * repository with its signed digest and its words, at `changedAt`: the row as the database holds
 * it, its signer named as the doors name it, the Guardian's own key. Nothing here checks that
 * `signer` is the Guardian, or that `to` is narrower.
 */
export async function signedChange(
  changes: Pick<CharterGrantChangeRepository, "narrow" | "revoke">,
  body: GrantChangeBody,
  from: Grant,
  to: Grant | null,
  o: { signer: PrivateKeyAccount; guardian?: Address; issuedAt: number; changedAt: number },
): Promise<CharterGrantChangeRow> {
  if (body.bodyAddress === null)
    throw new Error(`signedChange: no legal body was created for ${body.legalBodyId}`);
  const subject = {
    legalBody: body.bodyAddress,
    publicId: body.publicId,
    grantNumber: from.value.number,
    fromVersion: from.value.version,
    fromDigest: from.digest,
    guardian: o.guardian ?? body.guardian,
  };
  const issuedAt = BigInt(o.issuedAt);
  const message =
    to === null
      ? buildGrantRevocationMessage({ ...subject, issuedAt })
      : buildGrantNarrowingMessage({ ...subject, toDigest: to.digest, issuedAt });
  // As a wallet receives the served form: JSON, signed as it arrives.
  const wire = JSON.parse(
    JSON.stringify(grantChangeTypedDataWire(body.chainId, body.factory, message)),
  );
  const signature = (await o.signer.signTypedData(wire)) as Hex;
  const act = {
    grantNumber: subject.grantNumber,
    fromVersion: subject.fromVersion,
    fromDigest: subject.fromDigest,
    guardian: subject.guardian,
    signer: { kind: "key" as const, key: subject.guardian },
    issuedAt: o.issuedAt,
    signature,
    signedDigest: grantChangeDigest(body.chainId, body.factory, message),
    statement: message.statement,
    changedAt: o.changedAt,
  };
  return to === null
    ? changes.revoke(body.legalBodyId, act)
    : changes.narrow(body.legalBodyId, to, act);
}

/** The triggers that hold a grant's lineage when a row is inserted (`db.ts`): a grant row comes
 *  after the latest, and none after a revocation; a version is changed once, nothing is changed
 *  after a revocation, a revocation names the latest version and its digest, a narrowing names a
 *  version and its digest and the next version, the latest, and its digest. The triggers that
 *  refuse an update or a delete stay. */
const LINEAGE_GUARDS = [
  "trg_charter_grants_in_order",
  "trg_charter_grants_not_after_revocation",
  "trg_charter_grant_changes_no_replace",
  "trg_charter_grant_changes_not_after_revocation",
  "trg_charter_grant_changes_revoke_latest",
  "trg_charter_grant_changes_narrow_next",
] as const;

/**
 * Writes a lineage the database refuses today: `write` runs while the guards of a grant's lineage
 * are dropped, as rows written past the doors and past the database's own checks would be; the
 * next migration puts them back, as a boot does.
 */
export function pastTheLineageGuards(db: Database.Database, write: () => void): void {
  for (const trigger of LINEAGE_GUARDS) db.exec(`DROP TRIGGER ${trigger}`);
  try {
    write();
  } finally {
    migrate(db);
  }
}

/** A grant row written straight into its table, under the key given (the grant's own unless told
 *  otherwise), in the wording of today: none of the repository's checks. */
export function insertGrantRow(
  db: Database.Database,
  legalBodyId: string,
  grant: Grant,
  key: { number: number; version: number } = grant.value,
): void {
  db.prepare(
    `INSERT INTO charter_grants
       (legal_body_id, grant_number, grant_version, canonical, digest, wording)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(legalBodyId, key.number, key.version, grant.canonical, grant.digest, SCHEDULE_A_WORDING);
}

/** A change row written straight into its table: none of the repository's checks, no event. */
export function insertChangeRow(db: Database.Database, row: CharterGrantChangeRow): void {
  db.prepare(
    `INSERT INTO charter_grant_changes
       (legal_body_id, grant_number, from_version, kind, from_digest, to_digest, guardian,
        issued_at, signature, signed_digest, statement, changed_at, signer_kind,
        signature_checked_block, signer_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.legalBodyId,
    row.grantNumber,
    row.fromVersion,
    row.kind,
    row.fromDigest,
    row.toDigest,
    row.guardian.toLowerCase(),
    row.issuedAt,
    row.signature.toLowerCase(),
    row.signedDigest,
    row.statement,
    row.changedAt,
    row.signer.kind,
    row.signer.kind === "contract" ? row.signer.checkedBlock : null,
    row.signer.key.toLowerCase(),
  );
}
