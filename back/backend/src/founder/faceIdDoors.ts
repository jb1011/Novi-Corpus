import { randomBytes } from "node:crypto";
import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
import {
  type FounderOrg,
  FounderOrgError,
  FounderOrgRefusedError,
  SESSION_KEY_SECONDS,
  createFounderOrganization,
  findFounderOrganizations,
} from "../adapters/turnkey/founderOrg";
import type { GuardianPasskey } from "../adapters/turnkey/provisioner";
import { verifyClientData } from "../api/routes/passkey";
import { refusal } from "../legalBody/sentences";
import { opsLog } from "../observability/opsLog";
import { type AccessInvite, inviteCodeHash } from "../persistence/accessInviteRepository";
import type { FounderSignIn, KeptOn } from "../persistence/founderSignInRepository";
import {
  type FounderDeps,
  type FounderFaceId,
  finishSignIn,
  takeInvitationBack,
} from "./finishSignIn";
import {
  CREATION_LIMIT_MS,
  NoAnswerError,
  READ_LIMIT_MS,
  readTurnkey,
  toldOf,
  unavailable,
  withCredentialLock,
  withinLimit,
} from "./turnkeyLimits";

/**
 * A FOUNDER SIGNS UP WITH FACE ID: what the page is told, the challenge, and the passkey that makes
 * the account.
 *
 * Every step may be the last one that is reached, and none is a dead end. The row of the passkey is
 * written before Turnkey is asked for anything, and it holds the invitation. Turnkey refuses the
 * first creation: the row goes, and the invitation is free at once. It refuses a later one: the row
 * stays, since the one before was not answered and may have made the account. Nothing was made: the
 * same post tries again, two minutes after the last creation left, or after ten the invitation is
 * given to another passkey. The account was made and our rows were not: the founder's next sign-in
 * finishes it (`signInCheck.ts`).
 *
 * An account found at Turnkey is never handed out here. Whoever posts has not shown that they hold
 * its passkey; only an account made in this very request from their attestation shows it.
 */

/** How long a challenge can be answered, and how long a passkey that was not finished keeps its
 *  invitation from another one. */
const CHALLENGE_LIFE_MS = 10 * 60_000;
const UNFINISHED_HOLD_MS = 10 * 60_000;
/** How long after a creation left us Turnkey's "none" is not believed: it may still be making the
 *  account, or not show it yet. A second account for one passkey would close its login for good. */
const CREATION_SETTLE_MS = 2 * 60_000;

/** What a page needs to offer the sign-up. */
export function founderConfig(deps: FounderDeps, guardianAccountsOffered: boolean) {
  const { faceId } = deps;
  return {
    guardianAccounts: { offered: guardianAccountsOffered },
    faceId: faceId
      ? {
          offered: true as const,
          rpId: faceId.rpId,
          origins: faceId.origins,
          parentOrganizationId: faceId.organizationId,
          keySlots: faceId.keySlots,
          sessionKeySeconds: SESSION_KEY_SECONDS,
        }
      : { offered: false as const },
    invitationRequired: deps.invitationRequired,
  };
}

function offered(deps: FounderDeps): FounderFaceId {
  if (deps.faceId === undefined) throw refusal("face_id_not_offered", 404);
  return deps.faceId;
}

/** The invitation a code names, used or not; null where none is asked for, whatever was posted. */
function invitationOf(deps: FounderDeps, code: string | undefined): AccessInvite | null {
  if (!deps.invitationRequired) return null;
  const invite = code === undefined ? undefined : deps.invites.find(inviteCodeHash(code.trim()));
  if (invite === undefined) throw refusal("invite_required", 403);
  return invite;
}

/** Refuses an invitation that was used, or that another passkey holds. */
function assertFree(deps: FounderDeps, invite: AccessInvite | null): void {
  if (invite === null) return;
  if (deps.invites.find(invite.codeHash)?.usedAt !== null) throw refusal("invite_used", 403);
  if (deps.signIns.holderOf(invite.codeHash) !== undefined)
    throw refusal("sign_in_not_finished", 409);
}

/** What a challenge is bound to: the invitation it was asked with, or nothing. */
const boundTo = (invite: AccessInvite | null): string =>
  invite === null ? "open" : `invite:${invite.codeHash}`;

// ---------------------------------------------------------------------------------------------
// The challenge
// ---------------------------------------------------------------------------------------------

export async function giveChallenge(
  deps: FounderDeps,
  p: { invitation?: string; caller: string },
): Promise<{ challenge: string; rpId: string }> {
  const faceId = offered(deps);
  if (!deps.challengeBucket(p.caller).take()) throw refusal("rate_limited", 429);
  const invite = invitationOf(deps, p.invitation);
  if (invite !== null && invite.usedAt === null) await freeIfAbandoned(deps, faceId, invite);
  // From here to the end nothing waits, so what is read is what the challenge is given on.
  assertFree(deps, invite);
  const challenge = randomBytes(32).toString("base64url");
  const at = deps.now();
  deps.signIns.issueChallenge({
    challenge,
    boundTo: boundTo(invite),
    at,
    expiresAt: at + CHALLENGE_LIFE_MS,
  });
  return { challenge, rpId: faceId.rpId };
}

/**
 * Takes the invitation from a passkey that was not finished within ten minutes of its first post, or
 * of the last creation sent for it, once Turnkey says it holds no account for it. The row is kept:
 * that answer rests on Turnkey's filter, and if the account exists after all, its founder can still
 * finish.
 */
async function freeIfAbandoned(
  deps: FounderDeps,
  faceId: FounderFaceId,
  invite: AccessInvite,
): Promise<void> {
  const holder = deps.signIns.holderOf(invite.codeHash);
  if (holder === undefined || stillHolds(deps, holder)) return;
  const { credentialId } = holder;
  await withCredentialLock(credentialId, READ_LIMIT_MS, async () => {
    // Read again: it may have been finished, forgotten, released or posted again while we waited.
    const row = deps.signIns.find(credentialId);
    if (row?.state !== "noted" || row.releasedAt !== null || stillHolds(deps, row)) return;
    const found = await readTurnkey(() =>
      findFounderOrganizations(faceId.client, faceId.organizationId, { credentialId }),
    );
    if (found.length > 0) throw refusal("sign_in_exists", 409);
    if (deps.signIns.release(credentialId, deps.now()))
      opsLog("founder_invite_released", { level: "info" });
  });
}

const stillHolds = (deps: FounderDeps, row: FounderSignIn): boolean =>
  deps.now() - Math.max(row.notedAt, row.creationSentAt ?? 0) < UNFINISHED_HOLD_MS;

// ---------------------------------------------------------------------------------------------
// The passkey
// ---------------------------------------------------------------------------------------------

export interface FounderPasskeyPost {
  passkey: GuardianPasskey;
  keptOn: KeptOn;
  invitation?: string;
  caller: string;
}

/** The founder's own account, for the session `open` makes. */
export interface FounderSignedUp {
  accountId: AccountId;
  wallet: Address;
  subOrganizationId: string;
}

/**
 * Makes the founder's account from the passkey their browser just made, and answers what `open`
 * makes of it: the session. All of it is one passkey's turn, in this order: a ready row; the row
 * noted, or the same post again; Turnkey asked for the passkey; the account made, unless a creation
 * left a moment ago; our rows.
 */
export async function registerPasskey<T>(
  deps: FounderDeps,
  p: FounderPasskeyPost,
  open: (founder: FounderSignedUp) => Promise<T>,
): Promise<T> {
  const faceId = offered(deps);
  const credentialId = oneForm(p.passkey.attestation.credentialId);
  if (credentialId === null) throw refusal("passkey_not_accepted", 400);
  return withCredentialLock(credentialId, CREATION_LIMIT_MS, async (keep) => {
    const row = deps.signIns.find(credentialId);
    if (row?.state === "ready") throw refusal("sign_in_exists", 409);
    if (row === undefined) noteNew(deps, faceId, credentialId, p);
    else notedBefore(deps, faceId, row, p);

    const sentBefore = row?.creationSentAt ?? null;
    // Before Turnkey is asked: only an answer it began to give after the wait counts.
    const settled = deps.now() - (sentBefore ?? 0) >= CREATION_SETTLE_MS;
    const found = await readTurnkey(() =>
      findFounderOrganizations(faceId.client, faceId.organizationId, { credentialId }),
    );
    if (found.length > 0) throw refusal("sign_in_exists", 409);
    if (!settled) throw unavailable(new NoAnswerError("a creation for this passkey just left"));

    const org = await makeAccount(deps, faceId, { credentialId, sentBefore }, p.passkey, keep);
    const accountId = finishSignIn(deps, { credentialId }, org);
    return open({
      accountId,
      wallet: org.keys[0] as Address,
      subOrganizationId: org.subOrganizationId,
    });
  });
}

/** A credential id in the one form we keep and give Turnkey: base64url without padding. Null for
 *  text that is not base64 of either alphabet, or that holds no byte. */
function oneForm(credentialId: string): string | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(credentialId)) return null;
  return Buffer.from(credentialId, "base64url").toString("base64url") || null;
}

/** The row of a passkey nobody posted before, in one transaction: a refusal leaves the challenge
 *  and the invitation as they were. */
function noteNew(
  deps: FounderDeps,
  faceId: FounderFaceId,
  credentialId: string,
  p: FounderPasskeyPost,
): void {
  if (!deps.newAccountLimiter(p.caller)) {
    // Counted, never named, as at the sign-in door.
    opsLog("new_account_limited", {});
    throw refusal("rate_limited", 429);
  }
  deps.db
    .transaction(() => {
      const at = deps.now();
      const invite = invitationOf(deps, p.invitation);
      const { challenge } = p.passkey;
      if (!deps.signIns.consumeChallenge(challenge, boundTo(invite), at))
        throw refusal("passkey_not_accepted", 400);
      assertMadeFor(faceId, p.passkey, challenge);
      assertFree(deps, invite);
      deps.signIns.note({
        credentialId,
        challenge,
        inviteHash: invite?.codeHash ?? null,
        rpId: faceId.rpId,
        keptOn: p.keptOn,
        at,
      });
    })
    .immediate();
}

/** The same post again: no challenge is taken, and it must carry the row's own. It takes a token of
 *  the challenge door's bucket, since each one asks Turnkey. */
function notedBefore(
  deps: FounderDeps,
  faceId: FounderFaceId,
  row: FounderSignIn,
  p: FounderPasskeyPost,
): void {
  if (p.passkey.challenge !== row.challenge) throw refusal("passkey_not_accepted", 400);
  assertMadeFor(faceId, p.passkey, row.challenge);
  if (!deps.challengeBucket(p.caller).take()) throw refusal("rate_limited", 429);
  deps.db.transaction(() => takeInvitationBack(deps, row)).immediate();
}

/** Refuses a passkey that was not made for `challenge`, on one of our exact origins, on our own
 *  page and not inside another site's. */
function assertMadeFor(faceId: FounderFaceId, passkey: GuardianPasskey, challenge: string): void {
  const { clientDataJson } = passkey.attestation;
  let made: { origin?: unknown; crossOrigin?: unknown };
  try {
    verifyClientData(clientDataJson, challenge, faceId.rpId);
    made = JSON.parse(Buffer.from(clientDataJson, "base64url").toString("utf8"));
  } catch {
    throw refusal("passkey_not_accepted", 400);
  }
  if (typeof made.origin !== "string" || !faceId.origins.includes(made.origin))
    throw refusal("passkey_not_accepted", 400);
  if (made.crossOrigin !== undefined && made.crossOrigin !== false)
    throw refusal("passkey_not_accepted", 400);
}

/**
 * The account at Turnkey, made once. A creation that passed its limit keeps the passkey's turn
 * until it ends, so that no other is started beside it; what it made then is left for the founder's
 * next sign-in. When it leaves is written first, over the last one we read (`sentBefore`): of two
 * servers that both heard "none" from Turnkey, one writes it, and the other sends nothing.
 */
async function makeAccount(
  deps: FounderDeps,
  faceId: FounderFaceId,
  { credentialId, sentBefore }: { credentialId: string; sentBefore: number | null },
  passkey: GuardianPasskey,
  keep: (unfinished: Promise<unknown>) => void,
): Promise<FounderOrg> {
  const sentAt = deps.now();
  if (!deps.signIns.creationSent(credentialId, sentAt, sentBefore))
    throw unavailable(new NoAnswerError("this passkey's sign-up changed since it was read"));
  /** After a refusal. The row stays when another creation may have made the account: one that left
   *  before this one, or since, from another server. */
  const forget = () => sentBefore === null && deps.signIns.forget(credentialId, sentAt);
  let late = false;
  const unfinished = (subOrganizationId: string) =>
    opsLog("founder_sign_in_unfinished", { level: "warn", subOrganizationId });
  const making = createFounderOrganization(faceId.client, {
    // The only name Turnkey is given for anything: it says nothing of anybody.
    name: randomBytes(12).toString("hex"),
    passkey: { ...passkey, attestation: { ...passkey.attestation, credentialId } },
    keySlots: faceId.keySlots,
  });
  keep(
    making.then(
      (org) => {
        if (late) unfinished(org.subOrganizationId);
      },
      (err) => {
        if (err instanceof FounderOrgError && err.reasons !== undefined) tellNotClean(err);
        if (!late) return;
        if (err instanceof FounderOrgRefusedError) forget();
        else if (err instanceof FounderOrgError && err.subOrganizationId !== undefined)
          unfinished(err.subOrganizationId);
      },
    ),
  );
  try {
    return await withinLimit(making, CREATION_LIMIT_MS, () => {
      late = true;
    });
  } catch (err) {
    if (!(err instanceof FounderOrgRefusedError) || !forget()) throw unavailable(err);
    opsLog("founder_passkey_refused", { level: "warn", ...toldOf(err) });
    throw refusal("passkey_not_accepted", 400);
  }
}

/** Turnkey made an account that something else than its passkey opens. One wrong default there does
 *  it to every sign-up, so the account goes under a name that does not shape the alert: one an hour,
 *  not one for each. */
function tellNotClean(err: FounderOrgError): void {
  opsLog("founder_account_not_clean", {
    level: "error",
    severity: "CRITICAL",
    reasons: err.reasons,
    madeOrganizationId: err.subOrganizationId,
  });
}
