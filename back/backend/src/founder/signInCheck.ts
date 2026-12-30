import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";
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
 * its session is opened (`routes/auth.ts`). Three things: a wallet kept to own a company and an
 * address of a recovery kit do not sign in; the first wallet of a Turnkey account whose sign-up
 * broke off finishes it, and is never taken for a plain wallet; and the founder's passkey is still
 * the only way into their account.
 *
 * "We could not tell" is never a pass: no session, and nothing changes. A wallet of the founder's
 * own costs no call to Turnkey once an account holds it, unless the page says it signed in with Face
 * ID.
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
  | "no_sign_up"
  /** The account it signs in to was closed, and the wallet is not that of another one of ours. */
  | "account_closed";

/** The organization a line names. Only one that Turnkey said is ours has the first name, which makes
 *  an alert of its own (`criticalAlerts.ts`): whoever signs in can type any other. */
type Named = { subOrganizationId: string } | { claimedOrganizationId: string };

/** The refusal of a sign-in we cannot stand behind, with its critical line: our reasons and the
 *  organization's id, never an address. */
function providerChanged(named: Named, reasons: readonly (Mismatch | LoginReason)[]): ApiError {
  opsLog("founder_sign_in_provider_changed", {
    level: "error",
    severity: "CRITICAL",
    reasons,
    ...named,
  });
  return refusal("sign_in_provider_changed", 403);
}

/**
 * Refuses, by our own rows, a wallet no account may be opened for: one kept for a founder's company,
 * an address of a recovery kit (only whoever holds that kit hears so), and the first wallet of a
 * sign-in whose account was closed, which would else open a second one. While an account holds it,
 * a wallet signs in like any other. One retired from its account is left to the sign-in door, which
 * has its own answer. Every wallet that signs in passes here, before anything counts how often: each
 * look is one row found by index, and an address is asked for no other role (`addressRoles.ts`).
 */
function refuseByOurRows(deps: FounderDeps, address: Address): void {
  if (deps.accounts.findByCurrentWallet(address) !== undefined) return;
  if (deps.reserved.find(address) !== undefined)
    throw refusal("owner_wallet_does_not_sign_in", 403);
  if (deps.accounts.isRetired(address)) return;
  if (deps.kits.holds(address)) throw refusal("kit_address_does_not_sign_in", 403);
  const own = deps.signIns.findByWallet(address);
  if (own !== undefined)
    throw providerChanged({ subOrganizationId: own.subOrganizationId as string }, [
      "account_closed",
    ]);
}

/**
 * Answers what `open` answers, or refuses. `admit` is what the sign-in door asks of a wallet no
 * account holds, before anything leaves the server, so that nobody makes us call Turnkey without
 * limit; a wallet an account holds, whose page names an organization none of our rows does, takes a
 * token of `signInBucket` for the same reason. `open` runs in the same tick as the last look at our
 * rows.
 */
export async function founderSignInCheck<T>(
  deps: FounderDeps,
  p: {
    address: Address;
    /** As the page sent it: a UUID in lower case. */
    subOrganizationId?: string;
    caller: string;
    admit: () => void;
    open: () => T;
  },
): Promise<T> {
  const { address, subOrganizationId } = p;
  refuseByOurRows(deps, address);
  p.admit();
  let finished: Finished | undefined;
  if (deps.accounts.findByCurrentWallet(address) === undefined)
    finished = await finishIfBrokenOff(deps, address, subOrganizationId);
  else if (subOrganizationId !== undefined && signInBehind(deps, address) === undefined) {
    if (!deps.signInBucket(p.caller).take()) throw refusal("rate_limited", 429);
    finished = await finishIfBrokenOff(deps, address, subOrganizationId);
  }

  const signIn = signInBehind(deps, address);
  if (signIn !== undefined && signIn.subOrganizationId !== finished?.subOrganizationId)
    await assertLoginClean(deps, signIn);

  refuseByOurRows(deps, address);
  // Finished by another request meanwhile, on an account that is not the one that holds it now.
  if (
    finished !== undefined &&
    deps.accounts.findByCurrentWallet(address)?.accountId !== finished.accountId
  )
    throw providerChanged({ subOrganizationId: finished.subOrganizationId }, ["account_closed"]);
  return p.open();
}

/** The ready sign-in this wallet belongs to, as its first key or as an owner wallet; undefined for a
 *  wallet of the founder's own. */
export function signInBehind(deps: FounderDeps, address: Address): FounderSignIn | undefined {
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

/** A sign-up that is ready now: its organization, whose login was just read, and the account. */
interface Finished {
  subOrganizationId: string;
  accountId: AccountId;
}

/**
 * A wallet none of our sign-ins names. The page that signed in with Face ID sends its organization's
 * id, and the account at Turnkey is read by it; without one, Turnkey is asked for the wallet, and a
 * wallet it does not know is a plain one. An account that is this wallet's in every respect is
 * finished, on the account of ours that holds the wallet if there is one; any other is refused.
 */
async function finishIfBrokenOff(
  deps: FounderDeps,
  address: Address,
  subOrganizationId: string | undefined,
): Promise<Finished | undefined> {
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
    throw providerChanged({ claimedOrganizationId: subOrganizationId }, ["not_ours"]);
  }
  const { org, state } = read;
  const { subOrganizationId: ours } = org;
  const noted = org.credentialIds.flatMap((id) => deps.signIns.find(id) ?? []);
  const reasons: (Mismatch | LoginReason)[] = [];
  if (org.keys[0]?.toLowerCase() !== address.toLowerCase()) reasons.push("another_wallet");
  if (org.keysKnownOutside) reasons.push("wallet_known_outside");
  if (noted.length !== 1) reasons.push("no_sign_up");
  if (!state.clean) reasons.push(...state.reasons);
  const [row] = noted;
  if (row === undefined || reasons.length > 0)
    throw providerChanged({ subOrganizationId: ours }, reasons);
  tellUnknownFeatures(org, state);

  const accountId = await withCredentialLock(row.credentialId, READ_LIMIT_MS, async () => {
    const now = deps.signIns.find(row.credentialId);
    // Gone, or finished meanwhile for another account that holds the same passkey.
    if (now === undefined || (now.state === "ready" && now.subOrganizationId !== ours))
      throw providerChanged({ subOrganizationId: ours }, ["no_sign_up"]);
    return finishSignIn(deps, now, org);
  });
  return { subOrganizationId: ours, accountId };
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
  if (!state.clean)
    throw providerChanged({ subOrganizationId: org.subOrganizationId }, state.reasons);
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
