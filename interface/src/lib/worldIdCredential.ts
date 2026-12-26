/**
 * The kind of a guardian's record, as the website shows it.
 *
 * An account Novi Corpus admits without World ID carries the kind `novi_exception` on
 * `/world-id/me` and on the public surfaces. It is not a World ID kind, so no page prints it where
 * a World ID kind goes: a page says the account was admitted by Novi Corpus.
 */

/** The kind the server stores and serves for an account Novi Corpus admits without World ID. */
export const NOVI_EXCEPTION_CREDENTIAL = "novi_exception";

export function isNoviException(credential: string | null | undefined): boolean {
  return credential === NOVI_EXCEPTION_CREDENTIAL;
}

/** The record line of an admitted account, where a verified one names its World ID kind. */
export const ADMITTED_LINE = "Admitted by Novi Corpus. No World ID needed for this account.";

/** The short badge of an admitted account, where a verified one says "World ID verified". */
export const ADMITTED_SHORT = "Admitted by Novi Corpus";

/** The kind of an admitted account, in the place a page prints a World ID kind. */
export const ADMITTED_KIND = "admitted by Novi Corpus, without World ID";

/** The kind as a page shows it: ADMITTED_KIND for an exception, else the credential, else `fallback`. */
export function credentialKindLabel(credential: string | null | undefined, fallback: string): string {
  if (isNoviException(credential)) return ADMITTED_KIND;
  return credential ?? fallback;
}
