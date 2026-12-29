/**
 * A founder's Turnkey account: one sub-organization, under a parent organization that holds
 * founders only, whose only way in is the founder's passkey. Its creation, the reads that find it
 * again, and the check, made at the creation and at every sign-in, that the passkey is still the
 * only way in (`founderLoginState`).
 *
 * The account holds one wallet with several keys. `keys[0]` signs in. `keys[1]` and up are owner
 * wallets, one for each of the founder's companies.
 *
 * The parent's API key makes accounts and reads them, and is no user inside one: the founder's user
 * is the only one there. Nothing here signs, exports or adds a way in, and `FounderClient` names the
 * only seven calls the module can make.
 *
 * A part missing from Turnkey's answer throws. It is never read as an empty list, since "no login
 * feature" and "no policy" are what lets a founder in.
 */
import { Turnkey, TurnkeyRequestError } from "@turnkey/sdk-server";
import { type Address, getAddress } from "viem";
import type { Config } from "../../config/env";
import type { GuardianPasskey } from "./provisioner";

type SdkClient = ReturnType<InstanceType<typeof Turnkey>["apiClient"]>;

/** The seven calls of the SDK's client this module makes: one creation and six reads. */
export type FounderClient = Pick<
  SdkClient,
  | "createSubOrganization"
  | "getOrganizationConfigs"
  | "getUsers"
  | "getPolicies"
  | "getSubOrgIds"
  | "getWallets"
  | "getWalletAccounts"
>;

type Answer<K extends keyof FounderClient> = Awaited<ReturnType<FounderClient[K]>>;
type ApiKey = Answer<"getUsers">["users"][number]["apiKeys"][number];
type Wallet = Answer<"getWallets">["wallets"][number];
type WalletAccount = Answer<"getWalletAccounts">["accounts"][number];
type Attestation = Parameters<
  FounderClient["createSubOrganization"]
>[0]["rootUsers"][number]["authenticators"][number]["attestation"];

/** The client of the founders' parent organization, or undefined where Face ID is not configured.
 *  It never falls back to the older product's organization. */
export function buildFounderClient(cfg: Config): FounderClient | undefined {
  const founder = cfg.founderSignIn;
  if (!founder) return undefined;
  return new Turnkey({
    apiBaseUrl: founder.baseUrl,
    apiPublicKey: founder.apiPublicKey,
    apiPrivateKey: founder.apiPrivateKey.reveal(),
    defaultOrganizationId: founder.organizationId,
  }).apiClient();
}

export interface FounderOrg {
  subOrganizationId: string;
  userId: string;
  walletId: string;
  /** The key on path `m/44'/60'/0'/0/i` is `keys[i]`: at least two, all different. */
  keys: Address[];
  /** The passkeys of the founder's user, as Turnkey writes their ids. */
  credentialIds: string[];
}

/** Turnkey answered and refused the passkey: nothing was made. */
export class FounderOrgRefusedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "FounderOrgRefusedError";
  }
}

/** The two codes of Turnkey's errors (gRPC's) that are read as an answer. Every other one, and an
 *  error with no code, says nothing about what exists. */
const INVALID_ARGUMENT = 3;
const NOT_FOUND = 5;
const isTurnkeyError = (err: unknown, code: number): boolean =>
  err instanceof TurnkeyRequestError && err.code === code;

const KEY_PATH = /^m\/44'\/60'\/0'\/0\/(\d{1,10})$/;

/** A list from Turnkey's answer. One that is missing throws. */
function listOf<T>(list: readonly T[] | undefined, what: string, org: string): readonly T[] {
  if (!Array.isArray(list)) throw new Error(`Turnkey's answer for ${org} has no list of ${what}`);
  return list;
}

// ---------------------------------------------------------------------------------------------
// The creation
// ---------------------------------------------------------------------------------------------

/**
 * Make a founder's account from the passkey they just registered: one user, whose only way in is
 * that passkey, and one wallet of `keySlots` keys. `name` is a random label, the only name Turnkey
 * is given, for all it asks a name for: never an email, a person's name or a company's. The label
 * the browser gave the passkey is not passed on.
 *
 * The account is answered as Turnkey holds it, read back, and only when it is clean. Throws
 * `FounderOrgRefusedError` only when Turnkey refused the passkey. After any other error the account
 * may exist, and `findFounderOrganizations` tells.
 */
export async function createFounderOrganization(
  c: FounderClient,
  p: { name: string; passkey: GuardianPasskey; keySlots: number },
): Promise<FounderOrg> {
  const { challenge, attestation } = p.passkey;
  let made: Answer<"createSubOrganization">;
  try {
    made = await c.createSubOrganization({
      subOrganizationName: p.name,
      rootUsers: [
        {
          userName: p.name,
          apiKeys: [],
          authenticators: [
            {
              authenticatorName: p.name,
              challenge,
              attestation: {
                credentialId: attestation.credentialId,
                clientDataJson: attestation.clientDataJson,
                attestationObject: attestation.attestationObject,
                // The browser's word, a plain string here: Turnkey refuses one it does not know.
                transports: attestation.transports as Attestation["transports"],
              },
            },
          ],
          oauthProviders: [],
        },
      ],
      rootQuorumThreshold: 1,
      disableEmailRecovery: true,
      disableEmailAuth: true,
      disableSmsAuth: true,
      disableOtpEmailAuth: true,
      wallet: {
        walletName: p.name,
        accounts: Array.from({ length: p.keySlots }, (_, slot) => ({
          curve: "CURVE_SECP256K1",
          pathFormat: "PATH_FORMAT_BIP32",
          path: `m/44'/60'/0'/0/${slot}`,
          addressFormat: "ADDRESS_FORMAT_ETHEREUM",
        })),
      },
    });
  } catch (err) {
    if (isTurnkeyError(err, INVALID_ARGUMENT))
      throw new FounderOrgRefusedError("Turnkey refused the passkey", { cause: err });
    throw err;
  }
  // The SDK answers an activity that did not complete as it is, with no result, and does not throw.
  const { status } = made.activity;
  if (status === "ACTIVITY_STATUS_FAILED" || status === "ACTIVITY_STATUS_REJECTED")
    throw new FounderOrgRefusedError(`Turnkey refused the passkey: ${status}`);
  if (status !== "ACTIVITY_STATUS_COMPLETED")
    throw new Error(`Turnkey has not finished making the account: ${status}`);

  const id = made.subOrganizationId;
  const addresses = new Set(made.wallet?.addresses.map((address) => address.toLowerCase()));
  if (made.wallet?.addresses.length !== p.keySlots || addresses.size !== p.keySlots)
    throw new Error(`The new account ${id} does not hold ${p.keySlots} different addresses`);

  // Read back for the paths: the answer's list of addresses promises no order, and `keys[0]` is the
  // one that signs in.
  const org = await readFounderOrganization(c, id);
  if (
    org?.keys.length !== p.keySlots ||
    org.keys.some((address) => !addresses.has(address.toLowerCase()))
  )
    throw new Error(`The new account ${id} does not read back with the addresses it was made with`);
  if (org.credentialIds.length !== 1 || org.credentialIds[0] !== attestation.credentialId)
    throw new Error(`The new account ${id} does not read back with its one passkey`);
  const state = await founderLoginState(c, org);
  if (!state.clean)
    throw new Error(`The new account ${id} is not clean: ${state.reasons.join(", ")}`);
  return org;
}

// ---------------------------------------------------------------------------------------------
// The reads that find an account again
// ---------------------------------------------------------------------------------------------

/**
 * The accounts under our parent that hold a passkey, or a wallet. Turnkey's filter only names
 * them: each is read, and one that does not hold what was asked for throws. By credential there may
 * be two, from two creations that raced; by wallet, more than one throws.
 *
 * Found is not trusted: whoever uses an answer runs `founderLoginState` first.
 */
export async function findFounderOrganizations(
  c: FounderClient,
  parentId: string,
  by: { credentialId: string } | { wallet: Address },
): Promise<FounderOrg[]> {
  const [filterType, filterValue] =
    "wallet" in by
      ? ["WALLET_ACCOUNT_ADDRESS", getAddress(by.wallet)]
      : ["CREDENTIAL_ID", by.credentialId];
  const answer = await c.getSubOrgIds({ organizationId: parentId, filterType, filterValue });
  const ids = listOf(answer.organizationIds, "organizations", parentId);
  if ("wallet" in by && ids.length > 1)
    throw new Error(`Turnkey names ${ids.length} accounts for one wallet: ${ids.join(", ")}`);
  const found: FounderOrg[] = [];
  for (const id of ids) {
    const org = await readFounderOrganization(c, id);
    const held: readonly string[] = ("wallet" in by ? org?.keys : org?.credentialIds) ?? [];
    if (org === null || !held.includes(filterValue))
      throw new Error(`Turnkey names the account ${id}, which does not hold what was asked for`);
    found.push(org);
  }
  return found;
}

/**
 * One account by its id. Null when Turnkey says our parent has none of that id. An organization
 * without a founder's shape (one user, a first wallet with at least two keys from path 0) throws.
 */
export async function readFounderOrganization(
  c: FounderClient,
  subOrganizationId: string,
): Promise<FounderOrg | null> {
  const at = { organizationId: subOrganizationId };
  let people: Answer<"getUsers">;
  try {
    people = await c.getUsers(at);
  } catch (err) {
    if (isTurnkeyError(err, NOT_FOUND)) return null;
    throw err;
  }
  const [user, ...others] = listOf(people.users, "users", subOrganizationId);
  if (user === undefined || others.length > 0)
    throw new Error(`The account ${subOrganizationId} does not have exactly one user`);
  const { wallets } = await c.getWallets(at);
  const walletId = firstWallet(listOf(wallets, "wallets", subOrganizationId), subOrganizationId);
  // A page holds 10 accounts unless asked for more; 100 is its most.
  const { accounts } = await c.getWalletAccounts({
    ...at,
    walletId,
    paginationOptions: { limit: "100" },
  });
  return {
    subOrganizationId,
    userId: user.userId,
    walletId,
    keys: keysInPathOrder(
      listOf(accounts, "wallet accounts", subOrganizationId),
      subOrganizationId,
    ),
    credentialIds: listOf(user.authenticators, "passkeys", subOrganizationId).map(
      (passkey) => passkey.credentialId,
    ),
  };
}

/** The wallet the account was made with: the oldest, since the founder may add others. */
function firstWallet(wallets: readonly Wallet[], org: string): string {
  const dated = wallets.map((wallet) => ({ wallet, at: millisecondsOf(wallet.createdAt) }));
  const [first, second] = dated.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (first === undefined) throw new Error(`The account ${org} has no wallet`);
  if (second !== undefined && (dated.some(({ at }) => at === null) || first.at === second.at))
    throw new Error(`The first wallet of the account ${org} cannot be told`);
  return first.wallet.walletId;
}

/** The keys on `m/44'/60'/0'/0/0`, `/1`, `/2` and so on, up to the first path the wallet does not
 *  hold, so that a place in the list is always its path. The founder's other accounts are not
 *  ours to count. */
function keysInPathOrder(accounts: readonly WalletAccount[], org: string): Address[] {
  const bySlot = new Map<number, Address>();
  for (const account of accounts) {
    const slot = KEY_PATH.exec(account.path)?.[1];
    if (slot !== undefined && account.addressFormat === "ADDRESS_FORMAT_ETHEREUM")
      bySlot.set(Number(slot), getAddress(account.address));
  }
  const keys: Address[] = [];
  for (let key = bySlot.get(0); key !== undefined; key = bySlot.get(keys.length)) keys.push(key);
  if (keys.length < 2 || new Set(keys).size !== keys.length)
    throw new Error(`The account ${org} does not hold two different keys or more from path 0`);
  return keys;
}

// ---------------------------------------------------------------------------------------------
// The login state
// ---------------------------------------------------------------------------------------------

/** The features by which something else than a passkey opens an account. Each is one of Turnkey's
 *  names without its `FEATURE_NAME_`. `AUTH_PROXY` is one of them: it is the path by which a code
 *  sent by email or text becomes a login. */
export const LOGIN_FEATURES = [
  "EMAIL_AUTH",
  "EMAIL_RECOVERY",
  "OTP_EMAIL_AUTH",
  "ROOT_USER_EMAIL_RECOVERY",
  "SMS_AUTH",
  "AUTH_PROXY",
] as const;

/** The features that open nothing. */
export const OTHER_FEATURES = [
  "WEBAUTHN_ORIGINS",
  "WEBHOOK",
  "SOLANA_RENT_PREFUND_ENABLED",
] as const;

export type LoginReason =
  | "login_feature_on"
  | "user_has_email"
  | "user_has_phone"
  | "oauth_provider"
  | "lasting_api_key"
  | "extra_user"
  | "policy_present"
  | "quorum_changed";

/** `unknownFeatures`: names in neither list, as Turnkey writes them. They are for an operator to
 *  read, and close nothing. */
export type FounderLoginState =
  | { clean: true; unknownFeatures: string[] }
  | { clean: false; reasons: LoginReason[]; unknownFeatures: string[] };

/** The life our page asks for its session key. */
export const SESSION_KEY_SECONDS = 120;
/** The longest life a session key may have: the default of Turnkey's own browser SDK. */
export const SESSION_KEY_MAX_SECONDS = 900;

/**
 * Whether the founder's passkey is the only way into their account, read from Turnkey with the
 * parent's key. Every reason it is not is answered; it throws only when Turnkey cannot be read. A
 * second passkey of the same user is clean: the founder added it with the first.
 */
export async function founderLoginState(
  c: FounderClient,
  org: { subOrganizationId: string; userId: string },
): Promise<FounderLoginState> {
  const id = org.subOrganizationId;
  const at = { organizationId: id };
  const [{ configs }, people, rules] = await Promise.all([
    c.getOrganizationConfigs(at),
    c.getUsers(at),
    c.getPolicies(at),
  ]);
  const features = listOf(configs.features, "features", id).map(({ name }) => {
    if (!name) throw new Error(`Turnkey's answer for ${id} has a feature with no name`);
    return { name: name as string, known: name.replace(/^FEATURE_NAME_/, "") };
  });
  const { quorum } = configs;
  if (quorum === undefined) throw new Error(`Turnkey's answer for ${id} has no quorum`);
  const users = listOf(people.users, "users", id);
  if (users.length === 0) throw new Error(`Turnkey's answer for ${id} has no user`);
  const policies = listOf(rules.policies, "policies", id);

  const isLogin = (name: string) => (LOGIN_FEATURES as readonly string[]).includes(name);
  const isOther = (name: string) => (OTHER_FEATURES as readonly string[]).includes(name);
  const now = Date.now();
  const found: Record<LoginReason, boolean> = {
    login_feature_on: features.some((f) => isLogin(f.known)),
    user_has_email: users.some((u) => Boolean(u.userEmail)),
    user_has_phone: users.some((u) => Boolean(u.userPhoneNumber)),
    oauth_provider: users.some((u) => listOf(u.oauthProviders, "OAuth providers", id).length > 0),
    lasting_api_key: users.some((u) =>
      listOf(u.apiKeys, "API keys", id).some((key) => isLastingKey(key, now)),
    ),
    extra_user: users.length > 1 || users[0]?.userId !== org.userId,
    policy_present: policies.length > 0,
    quorum_changed:
      quorum.threshold !== 1 || quorum.userIds.length !== 1 || quorum.userIds[0] !== org.userId,
  };
  const reasons = (Object.keys(found) as LoginReason[]).filter((reason) => found[reason]);
  const unknownFeatures = features
    .filter((f) => !isLogin(f.known) && !isOther(f.known))
    .map((f) => f.name);
  return reasons.length === 0
    ? { clean: true, unknownFeatures }
    : { clean: false, reasons, unknownFeatures };
}

/** Whether an API key opens the account for longer than a session. A key with no expiry does; so,
 *  while it is alive, does one with a life above the most we bear. A dead one opens nothing. An
 *  expiry that is not a whole number above zero is no expiry, and a key whose age cannot be read is
 *  taken to be alive. */
function isLastingKey(key: ApiKey, now: number): boolean {
  const life = /^\d+$/.test(key.expirationSeconds ?? "") ? Number(key.expirationSeconds) : 0;
  if (life === 0) return true;
  if (life <= SESSION_KEY_MAX_SECONDS) return false;
  const made = millisecondsOf(key.createdAt);
  return made === null || made + life * 1000 > now;
}

/** Turnkey's timestamp in milliseconds, or null when it cannot be read. */
function millisecondsOf(time: ApiKey["createdAt"] | undefined): number | null {
  if (!/^\d+$/.test(time?.seconds ?? "") || !/^\d+$/.test(time?.nanos ?? "")) return null;
  return Number(time?.seconds) * 1000 + Number(time?.nanos) / 1_000_000;
}

// ---------------------------------------------------------------------------------------------
// The parent
// ---------------------------------------------------------------------------------------------

/**
 * Whether the founders' parent organization lists exactly our origins as those a passkey may be
 * used from. A second wall at most: Turnkey does not say that the setting refuses other origins.
 * The browser's own rule and our check of the client data are the protection.
 */
export async function parentOriginsState(
  c: FounderClient,
  parentId: string,
  origins: readonly string[],
): Promise<"ours" | "not_set" | "other"> {
  const { configs } = await c.getOrganizationConfigs({ organizationId: parentId });
  const allowed = new Set(
    (configs.features ?? [])
      .filter((feature) => feature.name === "FEATURE_NAME_WEBAUTHN_ORIGINS")
      .flatMap((feature) => originsIn(feature.value ?? "")),
  );
  if (allowed.size === 0) return "not_set";
  const ours = new Set(origins);
  return allowed.size === ours.size && [...allowed].every((origin) => ours.has(origin))
    ? "ours"
    : "other";
}

/** The origins in the setting's value: a JSON list or a comma list. Text that is neither comes back
 *  in pieces that are no origin of ours. */
function originsIn(value: string): string[] {
  try {
    const list: unknown = JSON.parse(value);
    if (Array.isArray(list)) return list.map(String);
  } catch {
    // Not JSON: a comma list.
  }
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
}
