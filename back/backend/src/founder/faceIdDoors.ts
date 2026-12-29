import { randomBytes } from "node:crypto";
import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
import {
  type FounderOrg,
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
 * passkey: the row goes, and the invitation is free at once. Nothing was made: the same post tries
 * again, or after ten minutes the invitation is given to another passkey. The account was made and
 * our rows were not: the founder's next sign-in finishes it (`signInCheck.ts`).
 *
 * An account found at Turnkey is never handed out here. Whoever posts has not shown that they hold
 * its passkey; only an account made in this very request from their attestation shows it.
 */

/** How long a challenge can be answered, and how long a passkey that was not finished keeps its
 *  invitation from another one. */
const CHALLENGE_LIFE_MS = 10 * 60_000;
const UNFINISHED_HOLD_MS = 10 * 60_000;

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
  p: { invitation?: string; callerKey: string },
): Promise<{ challenge: string; rpId: string }> {
  const faceId = offered(deps);
  if (!deps.challengeBucket(p.callerKey).take()) throw refusal("rate_limited", 429);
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
 * Takes the invitation from a passkey that was not finished within ten minutes, once Turnkey says it
 * holds no account for it. The row is kept: that answer rests on Turnkey's filter, and if the
 * account exists after all, its founder can still finish.
 */
async function freeIfAbandoned(
  deps: FounderDeps,
  faceId: FounderFaceId,
  invite: AccessInvite,
): Promise<void> {
  const holder = deps.signIns.holderOf(invite.codeHash);
  if (holder === undefined || deps.now() - holder.notedAt < UNFINISHED_HOLD_MS) return;
  const { credentialId } = holder;
  await withCredentialLock(credentialId, READ_LIMIT_MS, async () => {
    // Read again: it may have been finished, forgotten or released while we waited.
    const row = deps.signIns.find(credentialId);
    if (row?.state !== "noted" || row.releasedAt !== null) return;
    const found = await readTurnkey(() =>
      findFounderOrganizations(faceId.client, faceId.organizationId, { credentialId }),
    );
    if (found.length > 0) throw refusal("sign_in_exists", 409);
    if (deps.signIns.release(credentialId, deps.now()))
      opsLog("founder_invite_released", { level: "info" });
  });
}

// ---------------------------------------------------------------------------------------------
// The passkey
// ---------------------------------------------------------------------------------------------

export interface FounderPasskeyPost {
  passkey: GuardianPasskey;
  keptOn: KeptOn;
  invitation?: string;
  callerKey: string;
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
 * noted, or the same post again; Turnkey asked for the passkey; the account made; our rows.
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

    const found = await readTurnkey(() =>
      findFounderOrganizations(faceId.client, faceId.organizationId, { credentialId }),
    );
    if (found.length > 0) throw refusal("sign_in_exists", 409);

    const org = await makeAccount(deps, faceId, credentialId, p.passkey, keep);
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
  if (!deps.newAccountLimiter(p.callerKey)) {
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

/** The same post again: no challenge is taken, and it must carry the row's own. */
function notedBefore(
  deps: FounderDeps,
  faceId: FounderFaceId,
  row: FounderSignIn,
  p: FounderPasskeyPost,
): void {
  if (p.passkey.challenge !== row.challenge) throw refusal("passkey_not_accepted", 400);
  assertMadeFor(faceId, p.passkey, row.challenge);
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
 * next sign-in.
 */
async function makeAccount(
  deps: FounderDeps,
  faceId: FounderFaceId,
  credentialId: string,
  passkey: GuardianPasskey,
  keep: (unfinished: Promise<unknown>) => void,
): Promise<FounderOrg> {
  let late = false;
  const making = createFounderOrganization(faceId.client, {
    // The only name Turnkey is given for anything: it says nothing of anybody.
    name: randomBytes(12).toString("hex"),
    passkey: { ...passkey, attestation: { ...passkey.attestation, credentialId } },
    keySlots: faceId.keySlots,
  });
  keep(
    making.then(
      (org) => {
        if (late)
          opsLog("founder_sign_in_unfinished", {
            level: "warn",
            subOrganizationId: org.subOrganizationId,
          });
      },
      (err) => {
        if (late && err instanceof FounderOrgRefusedError) deps.signIns.forget(credentialId);
      },
    ),
  );
  try {
    return await withinLimit(making, CREATION_LIMIT_MS, () => {
      late = true;
    });
  } catch (err) {
    if (!(err instanceof FounderOrgRefusedError)) throw unavailable(err);
    deps.signIns.forget(credentialId);
    opsLog("founder_passkey_refused", { level: "warn", ...toldOf(err) });
    throw refusal("passkey_not_accepted", 400);
  }
}
