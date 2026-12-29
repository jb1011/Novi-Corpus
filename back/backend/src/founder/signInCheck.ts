import type { Address } from "viem";
import {
  type FounderLoginState,
  type FounderOrg,
  type LoginReason,
  findFounderOrganizations,
  founderLoginState,
  readFounderOrganization,
} from "../adapters/turnkey/founderOrg";
import type { ApiError } from "../errors";
import { refusal } from "../legalBody/sentences";
import { opsLog } from "../observability/opsLog";
import type { FounderSignIn } from "../persistence/founderSignInRepository";
import { type FounderDeps, type FounderFaceId, finishSignIn } from "./finishSignIn";
import {
  NoAnswerError,
  READ_LIMIT_MS,
  readTurnkey,
  unavailable,
  withCredentialLock,
} from "./turnkeyLimits";

/**
 * WHAT IS ASKED OF A FOUNDER'S WALLET AT EVERY SIGN-IN, once its signature was checked and before
 * its session is opened (`routes/auth.ts`). Three things: a wallet kept to own a company does not
 * sign in; the first wallet of a Turnkey account whose sign-up broke off finishes it, and is never
 * taken for a plain wallet; and the founder's passkey is still the only way into their account.
 *
 * "We could not tell" is never a pass: no session, and nothing changes. A wallet of the founder's
 * own costs no call to Turnkey once an account holds it.
 */

/** Why an account at Turnkey is not the one that signed in, beside `LoginReason`. */
type Mismatch =
  /** Turnkey holds no account of that id under our organization. */
  | "not_ours"
  /** The wallet that signed is not its first key. */
  | "another_wallet"
  /** Its keys may be held outside Turnkey. */
  | "wallet_known_outside"
  /** Not exactly one of its passkeys was noted by our sign-up, or it signs in to another account. */
  | "no_sign_up";

/** The refusal of a sign-in we cannot stand behind, with its critical line: our reasons and the
 *  organization's id, never an address. */
function providerChanged(
  subOrganizationId: string,
  reasons: readonly (Mismatch | LoginReason)[],
): ApiError {
  opsLog("founder_sign_in_provider_changed", {
    level: "error",
    severity: "CRITICAL",
    reasons,
    subOrganizationId,
  });
  return refusal("sign_in_provider_changed", 403);
}

/** Refuses a wallet kept for one of a founder's companies. One that joined its account's list signs
 *  in like any other, while an account holds it. */
function refuseOwnerWallet(deps: FounderDeps, address: Address): void {
  if (
    deps.roles.roleOf(address) === "owner_wallet" ||
    (deps.reserved.find(address) !== undefined &&
      deps.accounts.findByCurrentWallet(address) === undefined)
  )
    throw refusal("owner_wallet_does_not_sign_in", 403);
}

/**
 * Answers what `open` answers, or refuses. `admit` is what the sign-in door asks of a wallet no
 * account holds, before anything leaves the server, so that nobody makes us call Turnkey without
 * limit. `open` runs in the same tick as the last look at the wallet's role.
 */
export async function founderSignInCheck<T>(
  deps: FounderDeps,
  p: {
    address: Address;
    /** As the page sent it: a UUID in lower case. */
    subOrganizationId?: string;
    admit: () => void;
    open: () => T;
  },
): Promise<T> {
  const { address } = p;
  refuseOwnerWallet(deps, address);
  p.admit();
  let justChecked: string | undefined;
  if (deps.accounts.findByCurrentWallet(address) === undefined)
    justChecked = await finishIfBrokenOff(deps, address, p.subOrganizationId);

  const signIn = signInBehind(deps, address);
  if (signIn !== undefined && signIn.subOrganizationId !== justChecked)
    await assertLoginClean(deps, signIn);

  refuseOwnerWallet(deps, address);
  return p.open();
}

/** The ready sign-in this wallet belongs to, as its first key or as an owner wallet; undefined for a
 *  wallet of the founder's own. */
function signInBehind(deps: FounderDeps, address: Address): FounderSignIn | undefined {
  const own = deps.signIns.findByWallet(address);
  if (own !== undefined) return own;
  const reserved = deps.reserved.find(address);
  return reserved && deps.signIns.findBySubOrganization(reserved.subOrganizationId);
}

function face(deps: FounderDeps): FounderFaceId {
  if (deps.faceId === undefined)
    throw unavailable(new NoAnswerError("Face ID is not configured on this server"));
  return deps.faceId;
}

// ---------------------------------------------------------------------------------------------
// A sign-up that broke off
// ---------------------------------------------------------------------------------------------

/**
 * A wallet no account holds. The page that signed in with Face ID sends its organization's id, and
 * the account is read by it; without one, Turnkey is asked for the wallet, and a wallet it does not
 * know is a plain one. An account that is this wallet's in every respect is finished; any other is
 * refused. Answers the id of the organization it finished, whose login it has just read.
 */
async function finishIfBrokenOff(
  deps: FounderDeps,
  address: Address,
  subOrganizationId: string | undefined,
): Promise<string | undefined> {
  if (deps.faceId === undefined && subOrganizationId === undefined) return undefined;
  const { client, organizationId } = face(deps);
  const read = await readTurnkey(async () => {
    const org =
      subOrganizationId === undefined
        ? (await findFounderOrganizations(client, organizationId, { wallet: address }))[0]
        : ((await readFounderOrganization(client, subOrganizationId)) ?? undefined);
    return org && { org, state: await founderLoginState(client, org) };
  });
  if (read === undefined) {
    if (subOrganizationId === undefined) return undefined;
    throw providerChanged(subOrganizationId, ["not_ours"]);
  }
  const { org, state } = read;
  const noted = org.credentialIds.flatMap((id) => deps.signIns.find(id) ?? []);
  const reasons: (Mismatch | LoginReason)[] = [];
  if (org.keys[0]?.toLowerCase() !== address.toLowerCase()) reasons.push("another_wallet");
  if (org.keysKnownOutside) reasons.push("wallet_known_outside");
  if (noted.length !== 1) reasons.push("no_sign_up");
  if (!state.clean) reasons.push(...state.reasons);
  const [row] = noted;
  if (row === undefined || reasons.length > 0)
    throw providerChanged(org.subOrganizationId, reasons);
  tellUnknownFeatures(org, state);

  await withCredentialLock(row.credentialId, READ_LIMIT_MS, async () => {
    const now = deps.signIns.find(row.credentialId);
    // Gone, or finished meanwhile for another account that holds the same passkey.
    if (
      now === undefined ||
      (now.state === "ready" && now.subOrganizationId !== org.subOrganizationId)
    )
      throw providerChanged(org.subOrganizationId, ["no_sign_up"]);
    finishSignIn(deps, now, org);
  });
  return org.subOrganizationId;
}

// ---------------------------------------------------------------------------------------------
// The login state
// ---------------------------------------------------------------------------------------------

/** Refuses unless the founder's passkey is, right now, the only way into their account. */
async function assertLoginClean(deps: FounderDeps, signIn: FounderSignIn): Promise<void> {
  const { client } = face(deps);
  const org = {
    subOrganizationId: signIn.subOrganizationId as string,
    userId: signIn.userId as string,
  };
  const state = await readTurnkey(() => founderLoginState(client, org));
  deps.signIns.recordLogin(org.subOrganizationId, { at: deps.now(), clean: state.clean });
  if (!state.clean) throw providerChanged(org.subOrganizationId, state.reasons);
  tellUnknownFeatures(org, state);
}

/** Turnkey names a setting we do not know: it closes nothing, and an operator reads it. */
function tellUnknownFeatures(
  org: Pick<FounderOrg, "subOrganizationId">,
  state: FounderLoginState,
): void {
  if (state.unknownFeatures.length > 0)
    opsLog("founder_login_unknown_features", {
      level: "warn",
      features: state.unknownFeatures,
      subOrganizationId: org.subOrganizationId,
    });
}
