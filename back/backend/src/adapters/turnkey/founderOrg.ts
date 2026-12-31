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
type Attestation = Parameters<
  FounderClient["createSubOrganization"]
>[0]["rootUsers"][number]["authenticators"][number]["attestation"];

/** The client of the founders' parent organization, or undefined where Face ID is not configured.
 *  It never falls back to the older product's organization. An object of the seven calls and
 *  nothing else: the SDK's own holds the private key in plain text, where a printed object would
 *  show it. */
export function buildFounderClient(cfg: Config): FounderClient | undefined {
  const founder = cfg.founderSignIn;
  if (!founder) return undefined;
  const sdk = new Turnkey({
    apiBaseUrl: founder.baseUrl,
    apiPublicKey: founder.apiPublicKey,
    apiPrivateKey: founder.apiPrivateKey.reveal(),
    defaultOrganizationId: founder.organizationId,
  }).apiClient();
  return {
    createSubOrganization: (input) => sdk.createSubOrganization(input),
    getOrganizationConfigs: (input) => sdk.getOrganizationConfigs(input),
    getUsers: (input) => sdk.getUsers(input),
    getPolicies: (input) => sdk.getPolicies(input),
    getSubOrgIds: (input) => sdk.getSubOrgIds(input),
    getWallets: (input) => sdk.getWallets(input),
    getWalletAccounts: (input) => sdk.getWalletAccounts(input),
  };
}

export interface FounderOrg {
  subOrganizationId: string;
  userId: string;
  walletId: string;
  /** The key on path `m/44'/60'/0'/0/i` is `keys[i]`: at least two, all different. */
  keys: Address[];
  /** The passkeys of the founder's user, their ids in our one form (`credentialIdInOneForm`),
   *  whatever Turnkey's spelling. */
  credentialIds: string[];
  /** Turnkey marks the wallet exported or imported: its keys may be held outside Turnkey too. False
   *  proves less, since the export of a single account may set no flag on the wallet. An account found
   *  with it is not to be linked. `founderLoginState` does not read it: a founder may take their own
   *  wallet out later, and that must not lock them out. */
  keysKnownOutside: boolean;
}

/** An answer this module does not accept, in its own words: they name our ids and counts only. Any
 *  other error comes from the SDK or the network, and its text is not to be shown or logged; the
 *  same holds for the `cause` this one may keep. */
export class FounderOrgError extends Error {
  /** The account Turnkey had just made when a creation failed: it exists, and is handed to nobody. */
  readonly subOrganizationId: string | undefined;
  /** Why that account is not clean, when that is what failed. */
  readonly reasons: readonly LoginReason[] | undefined;
  constructor(
    message: string,
    about: ErrorOptions & { subOrganizationId?: string; reasons?: readonly LoginReason[] } = {},
  ) {
    super(message, "cause" in about ? { cause: about.cause } : undefined);
    this.name = "FounderOrgError";
    this.subOrganizationId = about.subOrganizationId;
    this.reasons = about.reasons;
  }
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

/** The most objects Turnkey puts on one page; it puts 10 unless asked for more. A full page may have
 *  another behind it, so it is not read as the whole. */
const PAGE = 100;
const wholePage = { paginationOptions: { limit: String(PAGE) } };

const KEY_PATH = /^m\/44'\/60'\/0'\/0\/(\d{1,10})$/;

/** A passkey's id in the one form we keep, send and compare: base64url without padding. Null for
 *  text that is not base64 of either alphabet, or that holds no byte. */
export function credentialIdInOneForm(credentialId: string): string | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(credentialId)) return null;
  return Buffer.from(credentialId, "base64url").toString("base64url") || null;
}

/** An activity's status, when it has the form of one: these errors' own words reach a log line, and
 *  no text of Turnkey's does. */
const statusOf = (status: unknown): string =>
  typeof status === "string" && /^ACTIVITY_STATUS_[A-Z_]{1,40}$/.test(status)
    ? status
    : "another status";

/** A list from Turnkey's answer. One that is missing throws. */
function listOf<T>(list: readonly T[] | undefined, what: string, org: string): readonly T[] {
  if (!Array.isArray(list))
    throw new FounderOrgError(`Turnkey's answer for ${org} has no list of ${what}`);
  return list;
}

/** The same for a list Turnkey gives in pages. A full page throws. */
function pageOf<T>(list: readonly T[] | undefined, what: string, org: string): readonly T[] {
  const page = listOf(list, what, org);
  if (page.length >= PAGE)
    throw new FounderOrgError(
      `Turnkey's answer for ${org} is a full page of ${what}: there may be more`,
    );
  return page;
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
 * may exist, and `findFounderOrganizations` tells; one that names a `subOrganizationId` says it
 * does.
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
    throw new FounderOrgError(`Turnkey has not finished making the account: ${statusOf(status)}`);

  const subOrganizationId = made.subOrganizationId;
  try {
    return await readMade(c, made, p);
  } catch (err) {
    if (err instanceof FounderOrgError)
      throw new FounderOrgError(err.message, {
        subOrganizationId,
        reasons: err.reasons,
        cause: err,
      });
    const why =
      err instanceof TurnkeyRequestError
        ? `Turnkey's error code ${err.code}`
        : err instanceof Error
          ? err.name
          : "unknown";
    throw new FounderOrgError(`The new account could not be read back: ${why}`, {
      subOrganizationId,
      cause: err,
    });
  }
}

/** The account a creation just made, read back and compared with what was asked for. */
async function readMade(
  c: FounderClient,
  made: Answer<"createSubOrganization">,
  p: { passkey: GuardianPasskey; keySlots: number },
): Promise<FounderOrg> {
  const id = made.subOrganizationId;
  const addresses = new Set(made.wallet?.addresses.map((address) => address.toLowerCase()));
  if (made.wallet?.addresses.length !== p.keySlots || addresses.size !== p.keySlots)
    throw new FounderOrgError(
      `The new account ${id} does not hold ${p.keySlots} different addresses`,
    );

  // Read back for the paths: the answer's list of addresses promises no order, and `keys[0]` is the
  // one that signs in.
  const org = await readFounderOrganization(c, id);
  if (
    org?.keys.length !== p.keySlots ||
    org.keys.some((address) => !addresses.has(address.toLowerCase()))
  )
    throw new FounderOrgError(
      `The new account ${id} does not read back with the addresses it was made with`,
    );
  if (org.credentialIds.length !== 1 || org.credentialIds[0] !== p.passkey.attestation.credentialId)
    throw new FounderOrgError(`The new account ${id} does not read back with its one passkey`);
  if (org.keysKnownOutside)
    throw new FounderOrgError(`The new account ${id} has a wallet marked as known outside Turnkey`);
  const state = await founderLoginState(c, org);
  if (!state.clean)
    throw new FounderOrgError(`The new account ${id} is not clean: ${state.reasons.join(", ")}`, {
      reasons: state.reasons,
    });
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
  const answer = await c.getSubOrgIds({
    organizationId: parentId,
    filterType,
    filterValue,
    ...wholePage,
  });
  const ids = pageOf(answer.organizationIds, "organizations", parentId);
  if ("wallet" in by && ids.length > 1)
    throw new FounderOrgError(
      `Turnkey names ${ids.length} accounts for one wallet: ${ids.join(", ")}`,
    );
  const found: FounderOrg[] = [];
  for (const id of ids) {
    const read = await readAccount(c, id);
    const held: readonly string[] =
      ("wallet" in by ? read?.addresses : read?.org.credentialIds) ?? [];
    if (read === null || !held.includes(filterValue))
      throw new FounderOrgError(
        `Turnkey names the account ${id}, which does not hold what was asked for`,
      );
    found.push(read.org);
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
  return (await readAccount(c, subOrganizationId))?.org ?? null;
}

/** The account, and every Ethereum address of its first wallet: `keys` stop at the first gap in the
 *  paths, and an address past it is held all the same. */
async function readAccount(
  c: FounderClient,
  subOrganizationId: string,
): Promise<{ org: FounderOrg; addresses: Address[] } | null> {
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
    throw new FounderOrgError(`The account ${subOrganizationId} does not have exactly one user`);
  const { wallets } = await c.getWallets(at);
  const wallet = firstWallet(listOf(wallets, "wallets", subOrganizationId), subOrganizationId);
  if (typeof wallet.exported !== "boolean" || typeof wallet.imported !== "boolean")
    throw new FounderOrgError(
      `Turnkey's answer for ${subOrganizationId} does not say whether its wallet was exported or imported`,
    );
  const { walletId } = wallet;
  const { accounts } = await c.getWalletAccounts({ ...at, walletId, ...wholePage });
  const ethereum = pageOf(accounts, "wallet accounts", subOrganizationId)
    .filter((account) => account.addressFormat === "ADDRESS_FORMAT_ETHEREUM")
    .map((account) => ({ path: account.path, address: getAddress(account.address) }));
  return {
    org: {
      subOrganizationId,
      userId: user.userId,
      walletId,
      keys: keysInPathOrder(ethereum, subOrganizationId),
      credentialIds: listOf(user.authenticators, "passkeys", subOrganizationId).map(
        // One we cannot read is a passkey all the same, and none of ours.
        ({ credentialId }) => credentialIdInOneForm(credentialId) ?? credentialId,
      ),
      keysKnownOutside: wallet.exported || wallet.imported,
    },
    addresses: ethereum.map((account) => account.address),
  };
}

/** The wallet the account was made with: the oldest, since the founder may add others. */
function firstWallet(wallets: readonly Wallet[], org: string): Wallet {
  const dated = wallets.map((wallet) => ({ wallet, at: millisecondsOf(wallet.createdAt) }));
  const [first, second] = dated.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (first === undefined) throw new FounderOrgError(`The account ${org} has no wallet`);
  if (second !== undefined && (dated.some(({ at }) => at === null) || first.at === second.at))
    throw new FounderOrgError(`The first wallet of the account ${org} cannot be told`);
  return first.wallet;
}

/** The keys on `m/44'/60'/0'/0/0`, `/1`, `/2` and so on, up to the first path the wallet does not
 *  hold, so that a place in the list is always its path. The founder's other accounts are not
 *  ours to count. */
function keysInPathOrder(
  accounts: readonly { path: string; address: Address }[],
  org: string,
): Address[] {
  const bySlot = new Map<number, Address>();
  for (const { path, address } of accounts) {
    const slot = KEY_PATH.exec(path)?.[1];
    if (slot !== undefined) bySlot.set(Number(slot), address);
  }
  const keys: Address[] = [];
  for (let key = bySlot.get(0); key !== undefined; key = bySlot.get(keys.length)) keys.push(key);
  if (keys.length < 2 || new Set(keys).size !== keys.length)
    throw new FounderOrgError(
      `The account ${org} does not hold two different keys or more from path 0`,
    );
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
  | "quorum_changed"
  | "no_passkey";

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
 * second passkey of the same user is accepted.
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
    if (!name) throw new FounderOrgError(`Turnkey's answer for ${id} has a feature with no name`);
    return { name: name as string, known: name.replace(/^FEATURE_NAME_/, "") };
  });
  const { quorum } = configs;
  if (quorum === undefined) throw new FounderOrgError(`Turnkey's answer for ${id} has no quorum`);
  const users = listOf(people.users, "users", id);
  if (users.length === 0) throw new FounderOrgError(`Turnkey's answer for ${id} has no user`);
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
    no_passkey: users.some(
      (u) => u.userId === org.userId && listOf(u.authenticators, "passkeys", id).length === 0,
    ),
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
