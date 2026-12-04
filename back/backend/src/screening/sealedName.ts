import { type PiiKeyring, decryptText, encryptText } from "../formation/pii";
import type { ScreeningRow, SealedName } from "../persistence/screeningRepository";
import { type Subject, subjectKey } from "./subjects";

/**
 * THE NAME A COMPANY-NAME HIT CHECKED, SEALED. Every door checks a company name before it stores
 * it, so a hit's own row holds only the name's digest. The name the check sent is sealed under the
 * box's PII keyring (AES-256-GCM, `encryptText`), and kept beside the hit in `screening_names`. It
 * is erased when the hit is cleared, or after `SEALED_NAME_MAX_DAYS` while nobody decided it; a
 * confirmed hit keeps it. `screening:show` is its only reader.
 *
 * - The AAD binds the kind, the account in lower case and the row's key, so a copy moved to a row
 *   of another account or of another name does not open. Both are known before the row has an id,
 *   so the name is sealed before the append and the repository never sees a key.
 * - What is sealed is the name exactly as it was sent to the provider.
 * - Neither function throws: no keyring, a key this box does not hold, a copy that fails its tag,
 *   all answer undefined. A name that cannot be sealed never stops its hit from being written;
 *   nothing of a failure is kept, since its message may quote what it was given.
 */

export const SEALED_NAME_MAX_DAYS = 30;
export const SEALED_NAME_MAX_MS = SEALED_NAME_MAX_DAYS * 24 * 60 * 60 * 1000;
/** At most 4 bytes each: with the tag, within the table's `SEALED_NAME_MAX_BYTES`. */
export const SEALED_NAME_MAX_CODE_POINTS = 300;

const KIND = "company_name";

/** `screening|company_name|<tenantId in lower case>|<key>` */
export function sealedNameAad(tenantId: string, key: string): string {
  return `screening|${KIND}|${tenantId.toLowerCase()}|${key}`;
}

/**
 * The name of a company-name subject, sealed for a row of `tenantId`. Undefined, never a throw: no
 * keyring, another kind of subject, an empty name or one over the limit, or a sealing that failed.
 */
export function sealCheckedName(
  pii: PiiKeyring | undefined,
  tenantId: string,
  subject: Subject,
): SealedName | undefined {
  if (pii === undefined || subject.kind !== KIND) return undefined;
  try {
    const name = subject.name;
    const codePoints = [...name].length;
    if (codePoints === 0 || codePoints > SEALED_NAME_MAX_CODE_POINTS) return undefined;
    return encryptText(pii, name, sealedNameAad(tenantId, subjectKey(subject)));
  } catch {
    return undefined;
  }
}

/**
 * The name a sealed copy holds, for the row it is kept under. Undefined, never a throw: no
 * keyring, a key this box does not hold, a copy that fails its tag, or a name whose key is not
 * the row's.
 */
export function openCheckedName(
  pii: PiiKeyring | undefined,
  row: Pick<ScreeningRow, "tenantId" | "kind" | "key">,
  sealed: SealedName,
): string | undefined {
  if (pii === undefined || row.kind !== KIND) return undefined;
  try {
    const name = decryptText(pii, sealed, sealedNameAad(row.tenantId, row.key));
    return subjectKey({ kind: KIND, name }) === row.key ? name : undefined;
  } catch {
    return undefined;
  }
}
