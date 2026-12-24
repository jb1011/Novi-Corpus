import { randomBytes } from "node:crypto";
import { type Address, type Hex, keccak256, stringToBytes, toHex } from "viem";
import { canonicalizeJcs } from "../oa/manifest";
import { opsLog } from "../observability/opsLog";
import {
  GRANT_PRESENCE_REQUEST_SECONDS,
  type GrantPresenceCheck,
  type GrantPresenceCheckRepository,
} from "../persistence/grantPresenceCheckRepository";
import type { GuardianWorldSessionRepository } from "../persistence/guardianWorldSessionRepository";
import {
  LegalBodyInputError,
  isIntegerWithin,
  requireAddress,
  requireHash,
} from "../persistence/legalBodyInput";

/**
 * THE PRESENCE CHECK BEFORE A GRANT IS SERVED FOR SIGNATURE: before the Guardian signs the grant of
 * authority an order sets out, World App confirms that the person behind the Guardian's World ID is
 * present. The server opens the request with World, the Guardian approves it in World App, and the
 * server reads World's answer itself: the browser never posts a proof.
 *
 * This module holds what the two doors share (`grantPresenceDoors.ts`): the signal that binds a
 * proof to one check of one grant, the two times, the codes a failed check carries, the two seams
 * World sits behind (an opener and a settler, which the composition root wires and the tests
 * replace), and the requests this process holds open with World.
 *
 * The requests live in this process's memory, as the Guardian gate's do. A check whose request the
 * process no longer holds (after a restart) is failed `presence_request_lost`, and the Guardian
 * starts again: at the start, every pending check is (`startGrantPresence`). That holds with one
 * API process, which is how the server runs.
 */

/** The schema the signal's object names, so a later form is a new schema, never a new meaning. */
export const GRANT_PRESENCE_SIGNAL_SCHEMA = "novi.grant-presence/1";

/** How long a passed check is good for, in seconds: the adoption message is served, and the
 *  adoption stored, only up to the check's `passedAt` plus this. */
export const GRANT_PRESENCE_VALID_SECONDS = 900;

/**
 * The codes a failed check carries: one for each check the status door makes of World's answer, in
 * the order it makes them, then the replayed proof (the table's UNIQUE, at the pass) and the request
 * a restart lost.
 */
export const GRANT_PRESENCE_FAILURE_CODES = [
  "presence_not_approved",
  "presence_verify_failed",
  "presence_wrong_environment",
  "presence_other_session",
  "presence_signal_mismatch",
  "presence_not_completed",
  "presence_credential_not_accepted",
  "presence_replayed",
  "presence_request_lost",
] as const;

export type GrantPresenceFailureCode = (typeof GRANT_PRESENCE_FAILURE_CODES)[number];

/** The facts a check's signal binds: the order's public facts, its grant, and the check's nonce.
 *  Every value but the nonce is public once the legal body exists. */
export interface GrantPresenceSignalFacts {
  chainId: number;
  factory: Address;
  /** The legal body's public id, never its internal one. */
  publicId: string;
  /** The order's frozen manifest hash: what the adoption signs. */
  manifestHash: Hex;
  grantNumber: number;
  grantVersion: number;
  grantDigest: Hex;
  /** The Guardian Wallet. */
  guardian: Address;
  /** 32 random bytes, the check's own (`newGrantPresenceNonce`). */
  nonce: Hex;
}

function requireWholeFromOne(field: string, value: unknown): number {
  if (!isIntegerWithin(value, 1, Number.MAX_SAFE_INTEGER))
    throw new LegalBodyInputError(`${field} must be a whole number of at least 1`);
  return value;
}

/**
 * The JCS canonical form (RFC 8785, `canonicalizeJcs`, the one the agreement's manifest and the
 * grant's digest are written with) of the signal's object: the schema and the facts, the addresses
 * and the hashes in lower case, so letter case is never information. A fact no check can hold (an
 * address that is not one, a hash that is not 32 bytes, a number below 1, an empty public id)
 * throws a `LegalBodyInputError`, and nothing is hashed.
 */
export function grantPresenceSignalText(facts: GrantPresenceSignalFacts): string {
  if (typeof facts.publicId !== "string" || facts.publicId === "")
    throw new LegalBodyInputError("publicId must be a string that is not empty");
  return canonicalizeJcs({
    schema: GRANT_PRESENCE_SIGNAL_SCHEMA,
    chainId: requireWholeFromOne("chainId", facts.chainId),
    factory: requireAddress("factory", facts.factory).toLowerCase(),
    publicId: facts.publicId,
    manifestHash: requireHash("manifestHash", facts.manifestHash),
    grantNumber: requireWholeFromOne("grantNumber", facts.grantNumber),
    grantVersion: requireWholeFromOne("grantVersion", facts.grantVersion),
    grantDigest: requireHash("grantDigest", facts.grantDigest),
    guardian: requireAddress("guardian", facts.guardian).toLowerCase(),
    nonce: requireHash("nonce", facts.nonce),
  });
}

/**
 * The signal World App proves for a check: keccak256 of the UTF-8 bytes of its canonical form
 * (`grantPresenceSignalText`), a `0x` string of 32 bytes in lower case. The World ID package hashes
 * such a string as bytes (`hashSignal`), never as text.
 */
export function grantPresenceSignal(facts: GrantPresenceSignalFacts): Hex {
  return keccak256(stringToBytes(grantPresenceSignalText(facts)));
}

/** A new check's nonce: 32 random bytes, in lower-case hex. */
export function newGrantPresenceNonce(): Hex {
  return toHex(randomBytes(32));
}

/**
 * World's answer to a request, as the request's completion gives it: World App completed it, with
 * World's result, or it did not, with World's code. Neither is stored or served: the settler reads
 * it, and only the code a failed check carries is kept.
 */
export interface PresenceOutcome {
  success: boolean;
  result?: unknown;
  error?: unknown;
}

/** A request opened with World: the link World App opens (a QR code on a desktop), and the
 *  completion that settles with World's answer. */
export interface OpenedPresenceRequest {
  connectorURI: string;
  completion: Promise<PresenceOutcome>;
}

/**
 * Opens a request with World for the Guardian's stored session, bound to `signal`, alive until
 * `expiresAt` (unix seconds). Throws when World cannot be reached: the door answers 503
 * `presence_unavailable`. The session id is handed to World and to nothing else.
 */
export type PresenceOpener = (input: {
  sessionId: string;
  signal: Hex;
  expiresAt: number;
}) => Promise<OpenedPresenceRequest>;

/** What the settler found of World's answer: a pass, with what the check keeps of it, or the first
 *  of its checks that failed. */
export type PresenceVerdict =
  | { passed: true; sessionNullifier: string; credential: string; worldEnvironment: string }
  | { passed: false; code: GrantPresenceFailureCode };

/**
 * Checks World's answer to a check's request: `outcome` as the completion gave it, the check as
 * stored, the session of the account's current verification (null where it holds none), and the
 * deployment's environment. Answers its verdict; throws when World's verify endpoint cannot be
 * reached, and the door answers 503 `presence_unavailable` with the check still pending.
 */
export type PresenceSettler = (input: {
  outcome: PresenceOutcome;
  check: GrantPresenceCheck;
  sessionId: string | null;
  environment: "sandbox" | "production";
}) => Promise<PresenceVerdict>;

/** World, behind its two seams. */
export interface GrantPresenceWorld {
  open: PresenceOpener;
  settle: PresenceSettler;
}

/** What the process holds of a request: its link, its end, and World's answer once it came, with
 *  the second it came at. */
export interface HeldPresenceRequest {
  connectorURI: string;
  expiresAt: number;
  answer: { outcome: PresenceOutcome; atSec: number } | null;
}

/**
 * The requests this process holds open with World, by check id. A completion that rejects is held
 * as World's failure, never thrown. A request held past its end by as long again as its life is
 * forgotten at the next hold, so the map stays bounded whatever the status door is asked; the
 * status door drops one once it settled its check.
 */
export class GrantPresenceRequests {
  private readonly held = new Map<string, HeldPresenceRequest>();

  /** Holds the request of check `checkId`, ending at `expiresAt` (unix seconds). `nowMs` is the
   *  clock the answer's second is read on (unix milliseconds). */
  hold(
    checkId: string,
    opened: OpenedPresenceRequest,
    expiresAt: number,
    nowMs: () => number = Date.now,
  ): void {
    this.sweep(Math.floor(nowMs() / 1000));
    const entry: HeldPresenceRequest = {
      connectorURI: opened.connectorURI,
      expiresAt,
      answer: null,
    };
    this.held.set(checkId, entry);
    const answered = (outcome: PresenceOutcome) => {
      entry.answer = { outcome, atSec: Math.floor(nowMs() / 1000) };
    };
    // Never the rejection's text: it may name World's endpoint.
    opened.completion.then(answered, () => answered({ success: false, error: "request_failed" }));
  }

  /** The request of check `checkId`, as held now; undefined when this process does not hold it. */
  peek(checkId: string): HeldPresenceRequest | undefined {
    const entry = this.held.get(checkId);
    return entry === undefined ? undefined : { ...entry };
  }

  drop(checkId: string): void {
    this.held.delete(checkId);
  }

  private sweep(nowSec: number): void {
    for (const [checkId, entry] of this.held)
      if (nowSec >= entry.expiresAt + GRANT_PRESENCE_REQUEST_SECONDS) this.held.delete(checkId);
  }
}

/** What the two doors hold of the check, beside the order deps (`GrantSafetyDeps.presence`). */
export interface GrantPresenceDeps {
  /** The Guardians' World ID sessions: the doors read the one of the account's current
   *  verification. */
  sessions: Pick<GuardianWorldSessionRepository, "findOf">;
  checks: GrantPresenceCheckRepository;
  requests: GrantPresenceRequests;
  /** Undefined where the deployment cannot open a request with World: the request door answers
   *  503 `presence_unavailable` at that step. */
  world: GrantPresenceWorld | undefined;
}

/**
 * The check's deps, as the process starts: every pending check is failed `presence_request_lost`
 * first, since no request opened before the start is held by this process, then the deps with an
 * empty set of held requests. One line says how many were failed, where any were.
 */
export function startGrantPresence(
  stores: Pick<GrantPresenceDeps, "sessions" | "checks">,
  world: GrantPresenceWorld | undefined,
): GrantPresenceDeps {
  const lost = stores.checks.failPending("presence_request_lost");
  if (lost > 0) opsLog("grant_presence_lost_at_start", { level: "warn", checks: lost });
  return { ...stores, requests: new GrantPresenceRequests(), world };
}
