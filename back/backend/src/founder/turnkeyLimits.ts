import { TurnkeyRequestError } from "@turnkey/sdk-server";
import { FounderOrgError, FounderOrgRefusedError } from "../adapters/turnkey/founderOrg";
import type { ApiError } from "../errors";
import { refusal } from "../legalBody/sentences";
import { opsLog } from "../observability/opsLog";
import { withKeyedLock } from "../payments/keyedMutex";

/**
 * HOW LONG WE WAIT FOR TURNKEY, and what we answer when it does not tell. The SDK's own calls have
 * no limit, so each step that asks sets one here. An answer that did not come, or that we cannot
 * read, is never taken for a "no": it is `sign_in_check_unavailable`, and nothing changes.
 *
 * One passkey is worked on by one request at a time (`withCredentialLock`): a second creation
 * while the first is on its way would put one passkey in two accounts, and Turnkey then refuses
 * its login for good. That is within one server; between two, the row of the passkey decides
 * (`creation_sent_at`).
 */

/** For all the reads of one step. */
export const READ_LIMIT_MS = 10_000;
/** For a creation, with the reads that prove it. */
export const CREATION_LIMIT_MS = 30_000;

/** Why there is no answer, in our own words, which name nobody. */
export class NoAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoAnswerError";
  }
}

/** The error's name, for a line that must not carry its text. */
export const nameOf = (err: unknown): string => (err instanceof Error ? err.name : "unknown");

/** What a line may say of an error: our own words as they are, with the account that was made when
 *  there is one; of any other its name, and Turnkey's code, since its text may quote an address or a
 *  passkey's id. Never the object, nor its cause. */
export function toldOf(err: unknown): Record<string, unknown> {
  if (err instanceof FounderOrgError && err.subOrganizationId !== undefined)
    return { error: err.message, subOrganizationId: err.subOrganizationId };
  if (
    err instanceof NoAnswerError ||
    err instanceof FounderOrgError ||
    err instanceof FounderOrgRefusedError
  )
    return { error: err.message };
  if (err instanceof TurnkeyRequestError) return { errorName: err.name, code: err.code };
  return { errorName: nameOf(err) };
}

/** The refusal of a check that could not be made, with its one line. */
export function unavailable(err: unknown): ApiError {
  opsLog("founder_check_unavailable", { level: "warn", ...toldOf(err) });
  return refusal("sign_in_check_unavailable", 503);
}

/** `work`, or a `NoAnswerError` once `limitMs` has passed. The work itself is not stopped: `onLate`
 *  runs at the limit, before anything else can, for a caller that must know its end. */
export function withinLimit<T>(
  work: Promise<T>,
  limitMs: number,
  onLate: () => void = () => {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onLate();
      reject(new NoAnswerError(`no answer from Turnkey within ${limitMs / 1000} seconds`));
    }, limitMs);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Turnkey's answer to the reads of one step. Anything but an answer is `unavailable`. */
export async function readTurnkey<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await withinLimit(read(), READ_LIMIT_MS);
  } catch (err) {
    throw unavailable(err);
  }
}

/**
 * `work` for one passkey, after any other work for it. Waits at most `waitMs` for its turn, then
 * refuses, and the work never runs. The answer is given as soon as `work` has one; the turn passes
 * on only once every promise it handed to `keep` has settled too.
 */
export function withCredentialLock<T>(
  credentialId: string,
  waitMs: number,
  work: (keep: (unfinished: Promise<unknown>) => void) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let gaveUp = false;
    const timer = setTimeout(() => {
      gaveUp = true;
      reject(unavailable(new NoAnswerError("another request for this passkey is still running")));
    }, waitMs);
    void withKeyedLock(`founder-credential:${credentialId}`, async () => {
      clearTimeout(timer);
      if (gaveUp) return;
      const kept: Promise<unknown>[] = [];
      const working = work((unfinished) => kept.push(unfinished));
      working.then(resolve, reject);
      await Promise.allSettled([working]);
      await Promise.allSettled(kept);
    });
  });
}
