/**
 * A grant's revocation, checked before a wallet opens, and one revocation from the message asked
 * for to the server's answer.
 *
 * The revocation message door serves the typed data the Guardian signs, the time it was issued,
 * and the grant as it stands (`from`). This gate holds every field to what the Guardian has on
 * screen: the legal body's order (its network, factory, contract, public id and Guardian), the
 * wallet in session, and the grant the card shows, its number, version, digest and Schedule A. On
 * the second press it also holds the words to the ones the Guardian read. A refusal names the first
 * rule broken, and nothing is converted: the wallet opens through `signThroughGate` for an open
 * gate only. The shape checks and their helpers are `typedData.ts`'s, the ones the adoption passes.
 *
 * The served value is read as untrusted JSON: a wrong shape is a refusal, never a throw. The form
 * handed to wagmi holds only values the check found equal to what is on screen, as served, with the
 * grant's number, its version and the time as bigints and `EIP712Domain` left out (viem derives the
 * same four fields from the domain). A wallet that signs it signs the served form's digest, which a
 * test checks.
 *
 * `revokeWithWallet` runs one revocation through the gate, from the message asked for to the
 * revocation sent. A post that failed keeps the signed body, so it can be sent again
 * (`postRevocation`) and is never signed twice; `revocationPostFailure` says what the page does with
 * it. `revokeOffered` says who sees the button.
 */
import type { Address, Hex, LegalBodyOrderView } from "@/lib/api/types";
import { ApiError, GRANT_REVOCATION_FIELDS, GRANT_REVOCATION_MESSAGE_KEYS } from "@/lib/api/types";
import type { Refusal } from "./chain";
import { sameAddress } from "./flow";
import { readServedGrant, type GrantOnRecord } from "./grantForm";
import { signThroughGate, type SignGate } from "./signGate";
import {
  BYTES32,
  CANONICAL_DECIMAL,
  DOMAIN_VERSION,
  GRANT_CHANGE_DOMAIN_NAME,
  checkShape,
  hasExactKeys,
  isRecord,
  sameHex,
  type WagmiDomain,
} from "./typedData";

export const GRANT_REVOCATION_TYPE = "GrantRevocation";

/** The revocation, as wagmi's `signTypedDataAsync` types it. */
export type WagmiGrantRevocation = {
  domain: WagmiDomain;
  types: { GrantRevocation: typeof GRANT_REVOCATION_FIELDS };
  primaryType: typeof GRANT_REVOCATION_TYPE;
  message: {
    statement: string;
    legalBody: Address;
    publicId: string;
    grantNumber: bigint;
    fromVersion: bigint;
    fromDigest: Hex;
    guardian: Address;
    issuedAt: bigint;
  };
};

/** What the revocation is checked against: the order on screen, the grant its card shows, the
 *  wallet in session, and, on the second press, the words the Guardian read. */
export type GrantRevocationGateContext = {
  order: Pick<LegalBodyOrderView, "chainId" | "factory" | "guardian" | "bodyAddress" | "publicId">;
  /** The grant as the card shows it. */
  grant: { number: number; version: number; digest: Hex; scheduleA: string };
  sessionAddress: Address;
  /** The words read at the first press; given at the second press only. */
  reviewed?: { statement: string };
};

const refuse = (problem: string): Refusal => ({ ok: false, problem });

/** A JSON whole number, exact as a number, equal to `expected`. */
const sameWholeNumber = (v: unknown, expected: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v === expected;

/**
 * The revocation message door's answer, checked, then converted for wagmi. In this order, the first
 * rule broken is the refusal's `problem`:
 *  - `answer_keys`: the answer is `{ typedData, issuedAt, from }` and nothing else;
 *  - `primary_type`, `typed_data_keys`, `types_keys`, `revocation_fields`, `domain_fields`,
 *    `domain_keys`: the shape of the form served, against its pinned list of fields;
 *  - `domain_name`, `domain_chain`, `domain_factory`: the domain of a change to a grant, on the
 *    order's chain and factory;
 *  - `message_keys`: exactly the eight fields;
 *  - `legal_body`: the order's contract, which it has;
 *  - `public_id`: the order's public id;
 *  - `guardian`: the wallet in session, which is the order's Guardian;
 *  - `grant`: the grant beside the message reads as one, and its number, version, digest and
 *    Schedule A are the card's, the text to the character; the message's number and version are
 *    JSON whole numbers equal to them, and its digest is 32 bytes equal to theirs;
 *  - `issued_at`: a whole number of seconds, written as the backend writes it, the one the answer
 *    names beside the typed data;
 *  - `statement`: a text, not empty;
 *  - `statement_changed`: when the words read are given, the same text, to the character.
 *
 * Addresses and digests are compared in any letter case.
 */
export function grantRevocationSignGate(
  served: unknown,
  ctx: GrantRevocationGateContext,
): SignGate<WagmiGrantRevocation> {
  if (!hasExactKeys(served, GRANT_REVOCATION_MESSAGE_KEYS)) return refuse("answer_keys");
  const td = served.typedData;
  const shape = checkShape(td, {
    primaryType: GRANT_REVOCATION_TYPE,
    fields: GRANT_REVOCATION_FIELDS,
    fieldsProblem: "revocation_fields",
    domainName: GRANT_CHANGE_DOMAIN_NAME,
    chainId: ctx.order.chainId,
    factory: ctx.order.factory,
  });
  if (!shape.ok) return shape;
  const m = shape.message;
  // The shape passed, so the domain has its four keys and its contract is the order's factory in
  // any letter case. It is handed on as served.
  const factory = (td as { domain: WagmiDomain }).domain.verifyingContract;

  const legalBody = m.legalBody;
  if (typeof legalBody !== "string" || !sameAddress(legalBody, ctx.order.bodyAddress))
    return refuse("legal_body");
  const publicId = m.publicId;
  if (typeof publicId !== "string" || publicId !== ctx.order.publicId) return refuse("public_id");
  const guardian = m.guardian;
  if (
    typeof guardian !== "string" ||
    !sameAddress(guardian, ctx.sessionAddress) ||
    !sameAddress(guardian, ctx.order.guardian)
  )
    return refuse("guardian");

  const from = readServedGrant({ grant: served.from });
  const shown = ctx.grant;
  const { grantNumber, fromVersion, fromDigest } = m;
  if (
    from === null ||
    from === "unreadable" ||
    from.number !== shown.number ||
    from.version !== shown.version ||
    !sameHex(from.digest, shown.digest) ||
    from.scheduleA !== shown.scheduleA ||
    !sameWholeNumber(grantNumber, shown.number) ||
    !sameWholeNumber(fromVersion, shown.version) ||
    typeof fromDigest !== "string" ||
    !BYTES32.test(fromDigest) ||
    !sameHex(fromDigest, from.digest)
  )
    return refuse("grant");

  const issuedAt = m.issuedAt;
  if (typeof issuedAt !== "string" || !CANONICAL_DECIMAL.test(issuedAt) || issuedAt !== served.issuedAt)
    return refuse("issued_at");
  const statement = m.statement;
  if (typeof statement !== "string" || statement === "") return refuse("statement");
  if (ctx.reviewed !== undefined && statement !== ctx.reviewed.statement)
    return refuse("statement_changed");

  return {
    ok: true,
    typedData: {
      domain: {
        name: GRANT_CHANGE_DOMAIN_NAME,
        version: DOMAIN_VERSION,
        chainId: ctx.order.chainId,
        verifyingContract: factory,
      },
      types: { GrantRevocation: GRANT_REVOCATION_FIELDS },
      primaryType: GRANT_REVOCATION_TYPE,
      message: {
        statement,
        legalBody: legalBody as Address,
        publicId,
        grantNumber: BigInt(grantNumber),
        fromVersion: BigInt(fromVersion),
        fromDigest: fromDigest as Hex,
        guardian: guardian as Address,
        issuedAt: BigInt(issuedAt),
      },
    },
  };
}

/* ── One revocation ──────────────────────────────────────────────────────────────────────── */

/** What the revocation door is posted: the signed message's time, as served, and the signature. */
export type SignedRevocation = { issuedAt: string; signature: Hex };

/**
 * - `revoked`: signed, sent, and taken: the door's time in unix seconds, or null where its answer
 *   holds none;
 * - `refused`: the gate was closed, and the wallet was asked nothing;
 * - `declined`: the wallet was asked and did not change network or did not sign; nothing was sent;
 * - `unsent`: signed, and the post failed: the signed body is kept, to be sent again as it is or
 *   dropped, as `revocationPostFailure` says.
 */
export type RevokeOutcome =
  | { kind: "revoked"; revokedAt: number | null }
  | { kind: "refused"; problem: string }
  | { kind: "declined" }
  | { kind: "unsent"; body: SignedRevocation; error: unknown };

/**
 * One post of a signed revocation: the first, or the same body again. Never throws: a post that
 * fails answers `unsent` with the very body it was given, so a second post sends it key for key
 * and the wallet is not asked again. The server answers the stored time to the same signed post.
 */
export async function postRevocation(
  body: SignedRevocation,
  revoke: (b: SignedRevocation) => Promise<unknown>,
): Promise<RevokeOutcome> {
  let answer: unknown;
  try {
    answer = await revoke(body);
  } catch (error) {
    return { kind: "unsent", body, error };
  }
  const revokedAt = isRecord(answer) && typeof answer.revokedAt === "number" ? answer.revokedAt : null;
  return { kind: "revoked", revokedAt };
}

/**
 * One revocation: the message asked for, checked against the order, the grant on the card and the
 * words read, then the wallet on the order's network, then the revocation sent. The wallet is asked
 * nothing unless the gate opened. A refusal of the message door is thrown as it came.
 *
 * The change of network and the signature are both asked inside `signThroughGate`, so neither
 * prompt opens for a closed gate, and a wallet that refuses either reads as `declined`. The network
 * is the order's: the gate proved the message's is the same.
 *
 * The time sent with the signature is the signed message's own, as the gate handed it back: the
 * gate proved it a canonical decimal equal to the `issuedAt` served beside the typed data, so it is
 * written out again as the served string.
 */
export async function revokeWithWallet(
  p: GrantRevocationGateContext & {
    reviewed: { statement: string };
    message: () => Promise<unknown>;
    switchChain: (chainId: number) => Promise<unknown>;
    sign: (typedData: WagmiGrantRevocation) => Promise<Hex>;
    revoke: (body: SignedRevocation) => Promise<unknown>;
  },
): Promise<RevokeOutcome> {
  const served = await p.message();
  const gate = grantRevocationSignGate(served, {
    order: p.order,
    grant: p.grant,
    sessionAddress: p.sessionAddress,
    reviewed: p.reviewed,
  });
  const signed = await signThroughGate(gate, async (typedData) => {
    await p.switchChain(p.order.chainId);
    return p.sign(typedData);
  });
  if (signed.kind !== "signed") return signed;
  return postRevocation(
    { issuedAt: signed.typedData.message.issuedAt.toString(), signature: signed.signature },
    p.revoke,
  );
}

/* ── After a post that failed ────────────────────────────────────────────────────────────── */

/** The statuses on which no answer of the server's came back: a timeout of the client's (0), and
 *  the gateway's 502, 503 and 504. The panel reads the message door's failures by the same list. */
export const NO_ANSWER_STATUSES: readonly number[] = [0, 502, 503, 504];

/** The statuses on which no answer of the server's came back, or it asked for time (429): the
 *  signed revocation may have been written, and is sent again as it is. */
const SEND_AGAIN_STATUSES: readonly number[] = [...NO_ANSWER_STATUSES, 429];

/**
 * What the page does with a signed revocation whose post failed:
 *  - `send_again`: no answer came back (not the API's error, or status 0, 502, 503 or 504), or too
 *    many requests (429): the body is kept and sent again as it is;
 *  - `sign_in`: no session (401);
 *  - `read_again`: the grant was revoked or changed meanwhile: the body is dropped and the grant
 *    read again;
 *  - `start_again`: the signature expired or is not valid: the body is dropped, and a new press asks
 *    a new message;
 *  - `stop`: any other refusal: the body is dropped.
 */
export function revocationPostFailure(
  e: unknown,
): "send_again" | "start_again" | "read_again" | "sign_in" | "stop" {
  if (!(e instanceof ApiError) || SEND_AGAIN_STATUSES.includes(e.status)) return "send_again";
  if (e.status === 401) return "sign_in";
  if (e.code === "grant_revoked" || e.code === "grant_changed_meanwhile") return "read_again";
  if (e.code === "grant_change_expired" || e.code === "grant_change_not_valid") return "start_again";
  return "stop";
}

/* ── Who sees the button ─────────────────────────────────────────────────────────────────── */

/**
 * Whether the card offers the revocation: a grant in force or past its last day (the server takes
 * the revocation of an ended grant), never a revoked one; a legal body that was created; and a
 * session that is the order's Guardian, in any letter case.
 */
export function revokeOffered(p: {
  grant: GrantOnRecord;
  order: Pick<LegalBodyOrderView, "guardian" | "bodyAddress">;
  sessionAddress: string;
}): boolean {
  return (
    p.grant.kind === "grant" &&
    (p.grant.state === "in_force" || p.grant.state === "ended") &&
    p.order.bodyAddress !== null &&
    sameAddress(p.sessionAddress, p.order.guardian)
  );
}
