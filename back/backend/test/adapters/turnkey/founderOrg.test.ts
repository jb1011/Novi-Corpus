/**
 * A founder's Turnkey account: what is asked for it, the reads that find it again, and the check
 * that the founder's passkey is still its only way in. That check decides who is let in, so most
 * cases here are about what it must not call clean, and about an answer it must refuse to read.
 *
 * The fake holds organizations in memory and answers in the shapes of the installed SDK's own
 * types. No test reaches a network: the one that builds the real client replaces `fetch`.
 */
import { createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { Turnkey, TurnkeyRequestError } from "@turnkey/sdk-server";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type FounderClient,
  FounderOrgError,
  FounderOrgRefusedError,
  LOGIN_FEATURES,
  type LoginReason,
  OTHER_FEATURES,
  SESSION_KEY_MAX_SECONDS,
  SESSION_KEY_SECONDS,
  buildFounderClient,
  createFounderOrganization,
  findFounderOrganizations,
  founderLoginState,
  parentOriginsState,
  readFounderOrganization,
} from "../../../src/adapters/turnkey/founderOrg";
import { type Config, loadConfig } from "../../../src/config/env";
import { toSecret } from "../../../src/formation/pii";

type Answer<K extends keyof FounderClient> = Awaited<ReturnType<FounderClient[K]>>;
type User = Answer<"getUsers">["users"][number];
type ApiKey = User["apiKeys"][number];
type Policy = Answer<"getPolicies">["policies"][number];
type TurnkeyConfig = Answer<"getOrganizationConfigs">["configs"];
type Feature = NonNullable<TurnkeyConfig["features"]>[number];
type Wallet = Answer<"getWallets">["wallets"][number];
type Account = Answer<"getWalletAccounts">["accounts"][number];
type NewOrganization = Parameters<FounderClient["createSubOrganization"]>[0];

/** The second every test runs at. */
const NOW = 1_800_000_000;
const at = (seconds: number) => ({ seconds: String(seconds), nanos: "0" });
const BORN = { createdAt: at(NOW - 86_400), updatedAt: at(NOW - 86_400) };

/** What each feature Turnkey names does. Written out here, not read from the module, so that a name
 *  the module loses is missed by a test; the type asks for every name the installed SDK has. */
const FEATURES: Record<NonNullable<Feature["name"]>, "login" | "other"> = {
  FEATURE_NAME_EMAIL_AUTH: "login",
  FEATURE_NAME_EMAIL_RECOVERY: "login",
  FEATURE_NAME_OTP_EMAIL_AUTH: "login",
  FEATURE_NAME_ROOT_USER_EMAIL_RECOVERY: "login",
  FEATURE_NAME_SMS_AUTH: "login",
  FEATURE_NAME_AUTH_PROXY: "login",
  FEATURE_NAME_WEBAUTHN_ORIGINS: "other",
  FEATURE_NAME_WEBHOOK: "other",
  FEATURE_NAME_SOLANA_RENT_PREFUND_ENABLED: "other",
};
const featuresThat = (kind: "login" | "other") =>
  Object.entries(FEATURES).flatMap(([name, does]) => (does === kind ? [name] : []));

const PARENT = "0f0f0f0f-0000-4000-8000-00000000000a";
const PASSKEY = {
  authenticatorName: "Marie Dupont's phone",
  challenge: "challenge-1",
  attestation: {
    credentialId: "credential-1",
    clientDataJson: "client-data-1",
    attestationObject: "attestation-1",
    transports: ["AUTHENTICATOR_TRANSPORT_INTERNAL", "AUTHENTICATOR_TRANSPORT_HYBRID"],
  },
};

/** The address of slot `slot` of wallet number `wallet`: made up, checksummed, all different. */
const addressOf = (wallet: number, slot: number): Address =>
  getAddress(`0x${(0xabc000 + wallet * 256 + slot).toString(16).padStart(40, "0")}`);

const passkeyOf = (credentialId: string): User["authenticators"][number] => ({
  transports: ["AUTHENTICATOR_TRANSPORT_INTERNAL"],
  attestationType: "none",
  aaguid: "aaguid",
  credentialId,
  model: "model",
  credential: { publicKey: "passkey-public", type: "CREDENTIAL_TYPE_WEBAUTHN_AUTHENTICATOR" },
  authenticatorId: `authenticator-${credentialId}`,
  authenticatorName: "label",
  ...BORN,
});

const userOf = (userId: string, more: Partial<User> = {}): User => ({
  userId,
  userName: "label",
  authenticators: [],
  apiKeys: [],
  userTags: [],
  oauthProviders: [],
  ...BORN,
  ...more,
});

const apiKey = (createdAt: number, expirationSeconds?: string): ApiKey => ({
  credential: { publicKey: "session-public", type: "CREDENTIAL_TYPE_READ_WRITE_SESSION_KEY_P256" },
  apiKeyId: "api-key",
  apiKeyName: "session",
  createdAt: at(createdAt),
  updatedAt: at(createdAt),
  ...(expirationSeconds === undefined ? {} : { expirationSeconds }),
});

const GOOGLE: User["oauthProviders"][number] = {
  providerId: "provider",
  providerName: "Google",
  issuer: "https://accounts.google.com",
  audience: "app",
  subject: "subject",
  ...BORN,
};

const POLICY: Policy = {
  policyId: "policy",
  policyName: "policy",
  effect: "EFFECT_ALLOW",
  notes: "",
  consensus: "true",
  condition: "true",
  ...BORN,
};

const feature = (name: string, value?: string): Feature =>
  ({ name, ...(value === undefined ? {} : { value }) }) as Feature;

const walletOf = (walletId: string, createdAt = NOW - 86_400): Wallet => ({
  walletId,
  walletName: "label",
  createdAt: at(createdAt),
  updatedAt: at(createdAt),
  exported: false,
  imported: false,
});

const accountOf = (
  organizationId: string,
  walletId: string,
  path: string,
  address: string,
): Account => ({
  walletAccountId: `${walletId}-${path}`,
  organizationId,
  walletId,
  curve: "CURVE_SECP256K1",
  pathFormat: "PATH_FORMAT_BIP32",
  path,
  addressFormat: "ADDRESS_FORMAT_ETHEREUM",
  address,
  ...BORN,
});

interface FakeOrg {
  users: User[];
  policies: Policy[];
  configs: TurnkeyConfig;
  wallets: Wallet[];
  accounts: Account[];
}

/** A clean account: one user with one passkey, one wallet of `slots` keys, no feature on. */
function cleanOrg(
  id: string,
  p: { credentialId?: string; wallet?: number; slots?: number } = {},
): FakeOrg {
  const wallet = p.wallet ?? 1;
  return {
    users: [
      userOf(`${id}-user`, { authenticators: [passkeyOf(p.credentialId ?? "credential-1")] }),
    ],
    policies: [],
    configs: { features: [], quorum: { threshold: 1, userIds: [`${id}-user`] } },
    wallets: [walletOf(`${id}-wallet`)],
    accounts: Array.from({ length: p.slots ?? 5 }, (_, slot) =>
      accountOf(id, `${id}-wallet`, `m/44'/60'/0'/0/${slot}`, addressOf(wallet, slot)),
    ),
  };
}

/** Turnkey's answer for an id our parent does not hold. */
const notFound = () =>
  new TurnkeyRequestError({ code: 5, message: "no organization", details: null });

/**
 * A Turnkey that holds `orgs`. A creation adds the organization that was asked for. `found` answers
 * the filter in place of an honest search; `over` replaces a call; `asked` records every call.
 */
function fakeTurnkey(
  orgs: Record<string, FakeOrg> = {},
  p: { found?: string[]; over?: Partial<FounderClient> } = {},
) {
  const asked: { call: keyof FounderClient; input: unknown }[] = [];
  const orgAt = (id: string | undefined): FakeOrg => {
    const org = id === undefined ? undefined : orgs[id];
    if (!org) throw notFound();
    return org;
  };
  const holds = (org: FakeOrg, type: string | undefined, value: string | undefined): boolean =>
    type === "CREDENTIAL_ID"
      ? org.users.some((u) => u.authenticators.some((a) => a.credentialId === value))
      : type === "WALLET_ACCOUNT_ADDRESS" && org.accounts.some((a) => a.address === value);
  const honest: FounderClient = {
    createSubOrganization: async (input) => {
      const org = cleanOrg("made", { slots: input.wallet?.accounts.length ?? 0 });
      orgs.made = org;
      return {
        activity: { status: "ACTIVITY_STATUS_COMPLETED" },
        subOrganizationId: "made",
        rootUserIds: ["made-user"],
        wallet: { walletId: "made-wallet", addresses: org.accounts.map((a) => a.address) },
      } as Answer<"createSubOrganization">;
    },
    getOrganizationConfigs: async (input) => ({ configs: orgAt(input.organizationId).configs }),
    getUsers: async (input) => ({ users: orgAt(input?.organizationId).users }),
    getPolicies: async (input) => ({ policies: orgAt(input?.organizationId).policies }),
    getSubOrgIds: async (input) => {
      const ids =
        p.found ??
        Object.keys(orgs).filter((id) => holds(orgAt(id), input?.filterType, input?.filterValue));
      return { organizationIds: ids.slice(0, Number(input?.paginationOptions?.limit ?? "10")) };
    },
    getWallets: async (input) => ({ wallets: orgAt(input?.organizationId).wallets }),
    getWalletAccounts: async (input) => {
      const { accounts } = orgAt(input.organizationId);
      const limit = Number(input.paginationOptions?.limit ?? "10");
      return { accounts: accounts.filter((a) => a.walletId === input.walletId).slice(0, limit) };
    },
  };
  const answering = { ...honest, ...p.over };
  const client = Object.fromEntries(
    (Object.keys(honest) as (keyof FounderClient)[]).map((call) => [
      call,
      async (input: never) => {
        asked.push({ call, input });
        return answering[call](input);
      },
    ]),
  ) as unknown as FounderClient;
  const inputsOf = (call: keyof FounderClient) =>
    asked.filter((a) => a.call === call).map((a) => a.input);
  return { client, asked, inputsOf };
}

/** What a promise was refused with. */
async function failureOf(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (err) {
    return err as Error;
  }
  throw new Error("nothing was thrown");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the creation", () => {
  const LABEL = "f3b1c2d4e5";
  const create = (client: FounderClient, keySlots = 5) =>
    createFounderOrganization(client, { name: LABEL, passkey: PASSKEY, keySlots });

  test("asks for one user with the passkey and nothing else, every login by mail or text off", async () => {
    const turnkey = fakeTurnkey();
    await create(turnkey.client, 3);
    const account = (slot: number) => ({
      curve: "CURVE_SECP256K1",
      pathFormat: "PATH_FORMAT_BIP32",
      path: `m/44'/60'/0'/0/${slot}`,
      addressFormat: "ADDRESS_FORMAT_ETHEREUM",
    });
    // Strict: a setting present with no value (an email left undefined) is a difference too.
    expect(turnkey.inputsOf("createSubOrganization")).toStrictEqual([
      {
        subOrganizationName: LABEL,
        rootUsers: [
          {
            userName: LABEL,
            apiKeys: [],
            authenticators: [
              {
                authenticatorName: LABEL,
                challenge: "challenge-1",
                attestation: {
                  credentialId: "credential-1",
                  clientDataJson: "client-data-1",
                  attestationObject: "attestation-1",
                  transports: [
                    "AUTHENTICATOR_TRANSPORT_INTERNAL",
                    "AUTHENTICATOR_TRANSPORT_HYBRID",
                  ],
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
        wallet: { walletName: LABEL, accounts: [account(0), account(1), account(2)] },
      },
    ]);
  });

  test("answers the account as Turnkey holds it", async () => {
    expect(await create(fakeTurnkey().client)).toEqual({
      subOrganizationId: "made",
      userId: "made-user",
      walletId: "made-wallet",
      keys: [0, 1, 2, 3, 4].map((slot) => addressOf(1, slot)),
      credentialIds: ["credential-1"],
      keysKnownOutside: false,
    });
  });

  test("puts the wallets in path order, whatever order the answer lists them in", async () => {
    const honest = fakeTurnkey();
    const turnkey = fakeTurnkey(
      { made: cleanOrg("made") },
      {
        over: {
          createSubOrganization: async (input: NewOrganization) => {
            const made = await honest.client.createSubOrganization(input);
            made.wallet!.addresses.reverse();
            return made;
          },
        },
      },
    );
    expect((await create(turnkey.client)).keys[0]).toBe(addressOf(1, 0));
  });

  /** A creation whose answer is changed by `change`, over an account that reads `org`. */
  const createdWith = (
    change: (answer: Answer<"createSubOrganization">) => void,
    org: FakeOrg = cleanOrg("made"),
  ) => {
    const honest = fakeTurnkey();
    return fakeTurnkey(
      { made: org },
      {
        over: {
          createSubOrganization: async (input: NewOrganization) => {
            const made = await honest.client.createSubOrganization(input);
            change(made);
            return made;
          },
        },
      },
    ).client;
  };

  const answering = (over: FounderClient["createSubOrganization"]) =>
    fakeTurnkey({}, { over: { createSubOrganization: over } }).client;

  test("throws unless the answer holds as many different addresses as were asked for", async () => {
    const changes: Record<string, (addresses: string[]) => void> = {
      "one too few": (a) => a.pop(),
      "one too many": (a) => a.push(addressOf(1, 5)),
      "one twice, in another letter case": (a) => a.splice(4, 1, a[0]!.toLowerCase()),
      "one that is not the wallet's": (a) => a.splice(4, 1, addressOf(9, 9)),
    };
    for (const [name, change] of Object.entries(changes)) {
      const failure = await failureOf(
        create(createdWith((made) => change(made.wallet!.addresses))),
      );
      expect(failure, name).not.toBeInstanceOf(FounderOrgRefusedError);
      expect(failure.message, name).toContain("made");
    }
    const none = createdWith((made) => {
      made.wallet = undefined;
    });
    expect(await failureOf(create(none))).not.toBeInstanceOf(FounderOrgRefusedError);
  });

  test("throws when the account does not hold the passkey, or holds another beside it", async () => {
    const other = cleanOrg("made", { credentialId: "credential-2" });
    const two = cleanOrg("made");
    two.users[0]!.authenticators.push(passkeyOf("credential-2"));
    for (const org of [other, two])
      expect((await failureOf(create(createdWith(() => {}, org)))).message).toContain("passkey");
  });

  test("a passkey's id that reads back in another spelling of base64 is the passkey that was sent", async () => {
    const id = Buffer.from([0xfb, 0xef, 0xff, 0x01]).toString("base64url");
    const attestation = { ...PASSKEY.attestation, credentialId: id };
    const make = (spelled: string) =>
      createFounderOrganization(
        createdWith(() => {}, cleanOrg("made", { credentialId: spelled })),
        { name: LABEL, passkey: { ...PASSKEY, attestation }, keySlots: 5 },
      );
    expect(id).toBe("--__AQ");
    for (const spelled of [id, "++//AQ==", "++//AQ", "--__AQ=="])
      expect((await make(spelled)).credentialIds, spelled).toEqual([id]);
    expect((await failureOf(make("++//AA=="))).message).toContain("passkey");
  });

  test("throws when the new wallet is already marked exported or imported", async () => {
    for (const mark of ["exported", "imported"] as const) {
      const org = cleanOrg("made");
      org.wallets[0]![mark] = true;
      const failure = await failureOf(create(createdWith(() => {}, org)));
      expect(failure, mark).not.toBeInstanceOf(FounderOrgRefusedError);
      expect(failure.message, mark).toContain("outside");
    }
  });

  test("an account that is not clean when read back is never handed over", async () => {
    const withEmail = cleanOrg("made");
    withEmail.users[0]!.userEmail = "someone@example.com";
    const withLogin = cleanOrg("made");
    withLogin.configs.features = [feature("FEATURE_NAME_EMAIL_AUTH")];
    const cases: [FakeOrg, LoginReason][] = [
      [withEmail, "user_has_email"],
      [withLogin, "login_feature_on"],
    ];
    for (const [org, reason] of cases) {
      const failure = await failureOf(create(createdWith(() => {}, org)));
      expect(failure).not.toBeInstanceOf(FounderOrgRefusedError);
      expect(failure.message).toContain(reason);
      expect(failure.message).not.toContain("example.com");
      expect(failure).toMatchObject({ subOrganizationId: "made", reasons: [reason] });
    }
  });

  test("whatever fails once the account is made carries its id, and nothing before that does", async () => {
    const twoUsers = cleanOrg("made");
    twoUsers.users.push({ ...twoUsers.users[0]!, userId: "another" });
    const after = [
      createdWith((made) => made.wallet!.addresses.pop()),
      createdWith(() => {}, cleanOrg("made", { credentialId: "credential-2" })),
      createdWith(() => {}, twoUsers),
    ];
    for (const client of after) {
      const failure = await failureOf(create(client));
      expect(failure).toBeInstanceOf(FounderOrgError);
      expect(failure).toMatchObject({ subOrganizationId: "made", reasons: undefined });
    }
    const pending = answering(
      async () =>
        ({ activity: { status: "ACTIVITY_STATUS_PENDING" } }) as Answer<"createSubOrganization">,
    );
    expect(await failureOf(create(pending))).toMatchObject({ subOrganizationId: undefined });
  });

  test("Turnkey refusing the passkey is an error of its own", async () => {
    const invalid = new TurnkeyRequestError({ code: 3, message: "bad attestation", details: null });
    const refused = await failureOf(
      create(
        answering(async () => {
          throw invalid;
        }),
      ),
    );
    expect(refused).toBeInstanceOf(FounderOrgRefusedError);
    expect(refused.cause).toBe(invalid);
    // The SDK does not throw for an activity that ended refused: it answers it with no result.
    for (const status of ["ACTIVITY_STATUS_FAILED", "ACTIVITY_STATUS_REJECTED"])
      expect(
        await failureOf(
          create(
            answering(async () => ({ activity: { status } }) as Answer<"createSubOrganization">),
          ),
        ),
        status,
      ).toBeInstanceOf(FounderOrgRefusedError);
  });

  test("any other failure is not a refusal: the account may exist", async () => {
    const turnkeyError = (code: number) =>
      new TurnkeyRequestError({ code, message: "no", details: null });
    const failures: Error[] = [
      new TypeError("fetch failed"),
      new Error("502 Bad Gateway"),
      // Unknown, deadline exceeded, already exists, denied, exhausted, internal, unavailable,
      // unauthenticated.
      ...[2, 4, 6, 7, 8, 13, 14, 16].map(turnkeyError),
    ];
    for (const failure of failures)
      expect(
        await failureOf(
          create(
            answering(async () => {
              throw failure;
            }),
          ),
        ),
        failure.message,
      ).toBe(failure);
    for (const status of ["ACTIVITY_STATUS_PENDING", "ACTIVITY_STATUS_CONSENSUS_NEEDED"]) {
      const failure = await failureOf(
        create(
          answering(async () => ({ activity: { status } }) as Answer<"createSubOrganization">),
        ),
      );
      expect(failure, status).not.toBeInstanceOf(FounderOrgRefusedError);
      expect(failure.message, status).toContain(status);
    }
  });

  test("a status that has not the form of one is not repeated: an error's own words reach a log line", async () => {
    for (const status of [
      "no wallet for 0xabc",
      "ACTIVITY_STATUS_FAILED for 0xabc",
      `ACTIVITY_STATUS_${"X".repeat(200)}`,
      "",
      undefined,
      { text: "0xabc" },
    ]) {
      const failure = await failureOf(
        create(
          answering(async () => ({ activity: { status } }) as Answer<"createSubOrganization">),
        ),
      );
      expect(failure).toBeInstanceOf(FounderOrgError);
      expect(failure.message).toBe("Turnkey has not finished making the account: another status");
    }
  });

  test("a read lost after the creation is not a refusal either, whatever its code: it names the account, and what was lost by name and code only", async () => {
    const told: [Error, string][] = [
      [
        new TurnkeyRequestError({ code: 3, message: "no for 0xabc", details: null }),
        "Turnkey's error code 3",
      ],
      [new TypeError("fetch failed for 0xabc"), "TypeError"],
    ];
    for (const [lost, why] of told) {
      const getPolicies = async () => {
        throw lost;
      };
      const failure = await failureOf(create(fakeTurnkey({}, { over: { getPolicies } }).client));
      expect(failure).toBeInstanceOf(FounderOrgError);
      expect(failure).toMatchObject({ subOrganizationId: "made", reasons: undefined });
      expect(failure.cause).toBe(lost);
      expect(failure.message).toBe(`The new account could not be read back: ${why}`);
    }
  });
});

describe("the login state", () => {
  const ORG = { subOrganizationId: "founder", userId: "founder-user" };
  const stateOf = (change: (org: FakeOrg) => void = () => {}) => {
    const org = cleanOrg("founder");
    change(org);
    return founderLoginState(fakeTurnkey({ founder: org }).client, ORG);
  };
  const CLEAN = { clean: true, unknownFeatures: [] };
  const notClean = (...reasons: LoginReason[]) => ({ clean: false, reasons, unknownFeatures: [] });
  const withKeys = (...keys: ApiKey[]) =>
    stateOf((org) => {
      org.users[0]!.apiKeys = keys;
    });

  test("one user, one passkey, a quorum of that user and nothing else is clean", async () => {
    expect(await stateOf()).toEqual(CLEAN);
  });

  test("a second passkey on the same user is clean", async () => {
    expect(
      await stateOf((org) => org.users[0]!.authenticators.push(passkeyOf("credential-2"))),
    ).toEqual(CLEAN);
  });

  test("no passkey on the founder's user closes: something else opens the account", async () => {
    expect(
      await stateOf((org) => {
        org.users[0]!.authenticators = [];
      }),
    ).toEqual(notClean("no_passkey"));
    // A second user's passkey does not stand for the founder's.
    expect(
      await stateOf((org) => {
        org.users[0]!.authenticators = [];
        org.users.push(userOf("second-user", { authenticators: [passkeyOf("credential-2")] }));
      }),
    ).toEqual(notClean("extra_user", "no_passkey"));
  });

  test("a wallet the founder took out later does not close: it is not read here", async () => {
    expect(
      await stateOf((org) => {
        org.wallets[0]!.exported = true;
      }),
    ).toEqual(CLEAN);
  });

  test("each login feature closes, whatever its value and beside others", async () => {
    expect(LOGIN_FEATURES.map((name) => `FEATURE_NAME_${name}`)).toEqual(featuresThat("login"));
    for (const name of featuresThat("login"))
      for (const value of [undefined, "", "true", "false", "disabled"])
        expect(
          await stateOf((org) => {
            org.configs.features = [
              feature("FEATURE_NAME_WEBHOOK", "https://example.com"),
              feature(name, value),
            ];
          }),
          `${name} ${value}`,
        ).toEqual(notClean("login_feature_on"));
  });

  test("the other known features close nothing and are not reported", async () => {
    expect(OTHER_FEATURES.map((name) => `FEATURE_NAME_${name}`)).toEqual(featuresThat("other"));
    expect(
      await stateOf((org) => {
        org.configs.features = featuresThat("other").map((name) => feature(name));
      }),
    ).toEqual(CLEAN);
  });

  test("a feature this build does not know is reported and closes nothing", async () => {
    const unknown = feature("FEATURE_NAME_FAX_AUTH");
    expect(
      await stateOf((org) => {
        org.configs.features = [unknown];
      }),
    ).toEqual({ clean: true, unknownFeatures: ["FEATURE_NAME_FAX_AUTH"] });
    expect(
      await stateOf((org) => {
        org.configs.features = [unknown, feature("FEATURE_NAME_SMS_AUTH")];
      }),
    ).toEqual({
      clean: false,
      reasons: ["login_feature_on"],
      unknownFeatures: ["FEATURE_NAME_FAX_AUTH"],
    });
  });

  test("an email, a phone and an OAuth provider each close", async () => {
    expect(
      await stateOf((org) => {
        org.users[0]!.userEmail = "someone@example.com";
      }),
    ).toEqual(notClean("user_has_email"));
    expect(
      await stateOf((org) => {
        org.users[0]!.userPhoneNumber = "+15555550100";
      }),
    ).toEqual(notClean("user_has_phone"));
    expect(
      await stateOf((org) => {
        org.users[0]!.oauthProviders = [GOOGLE];
      }),
    ).toEqual(notClean("oauth_provider"));
  });

  test("a live session key is borne up to 900 seconds of life, and no longer", async () => {
    expect([SESSION_KEY_SECONDS, SESSION_KEY_MAX_SECONDS]).toEqual([120, 900]);
    expect(await withKeys(apiKey(NOW - 1, "120"), apiKey(NOW - 1, "900"))).toEqual(CLEAN);
    expect(await withKeys(apiKey(NOW - 1, "901"))).toEqual(notClean("lasting_api_key"));
    expect(await withKeys(apiKey(NOW - 1, "900"), apiKey(NOW - 1, "31536000"))).toEqual(
      notClean("lasting_api_key"),
    );
  });

  test("a key with no expiry closes, however old", async () => {
    expect(await withKeys(apiKey(NOW - 1))).toEqual(notClean("lasting_api_key"));
    expect(await withKeys(apiKey(1))).toEqual(notClean("lasting_api_key"));
  });

  test("a dead key is ignored, whatever life it had", async () => {
    expect(await withKeys(apiKey(NOW - 3601, "3600"), apiKey(NOW - 900, "900"))).toEqual(CLEAN);
    // Dead from the very second it expires; alive one second, or part of one, before.
    expect(await withKeys(apiKey(NOW - 3600, "3600"))).toEqual(CLEAN);
    expect(await withKeys(apiKey(NOW - 3599, "3600"))).toEqual(notClean("lasting_api_key"));
    const lastInstant = apiKey(NOW - 3600, "3600");
    lastInstant.createdAt.nanos = "500000000";
    expect(await withKeys(lastInstant)).toEqual(notClean("lasting_api_key"));
  });

  test("a key whose expiry or age cannot be read is taken for a lasting one", async () => {
    for (const expiry of ["0", "", "-1", "1e3", "900.5", "soon"])
      expect(await withKeys(apiKey(NOW - 90_000, expiry)), expiry).toEqual(
        notClean("lasting_api_key"),
      );
    for (const createdAt of [undefined, { seconds: "", nanos: "0" }, { seconds: "x", nanos: "0" }])
      expect(
        await withKeys({ ...apiKey(1, "3600"), createdAt } as ApiKey),
        JSON.stringify(createdAt),
      ).toEqual(notClean("lasting_api_key"));
  });

  test("a second user closes, root or not, and so does another user in the founder's place", async () => {
    expect(await stateOf((org) => org.users.push(userOf("second-user")))).toEqual(
      notClean("extra_user"),
    );
    expect(
      await stateOf((org) => {
        org.users[0]!.userId = "another-user";
      }),
    ).toEqual(notClean("extra_user"));
  });

  test("what a second user holds is reported too", async () => {
    expect(
      await stateOf((org) =>
        org.users.push(userOf("second-user", { userEmail: "a@b.example", apiKeys: [apiKey(1)] })),
      ),
    ).toEqual(notClean("user_has_email", "lasting_api_key", "extra_user"));
  });

  test("any policy closes", async () => {
    expect(
      await stateOf((org) => {
        org.policies = [POLICY];
      }),
    ).toEqual(notClean("policy_present"));
  });

  test("any quorum but one approval of the founder's own user closes", async () => {
    const quorums: TurnkeyConfig["quorum"][] = [
      { threshold: 2, userIds: ["founder-user"] },
      { threshold: 0, userIds: ["founder-user"] },
      { threshold: 1, userIds: ["another-user"] },
      { threshold: 1, userIds: ["founder-user", "another-user"] },
      { threshold: 1, userIds: [] },
    ];
    for (const quorum of quorums)
      expect(
        await stateOf((org) => {
          org.configs.quorum = quorum;
        }),
        JSON.stringify(quorum),
      ).toEqual(notClean("quorum_changed"));
  });

  test("every reason is reported at once, in one order", async () => {
    expect(
      await stateOf((org) => {
        org.configs = {
          features: [feature("FEATURE_NAME_AUTH_PROXY")],
          quorum: { threshold: 1, userIds: ["second-user"] },
        };
        org.users[0] = {
          ...org.users[0]!,
          userEmail: "someone@example.com",
          userPhoneNumber: "+15555550100",
          oauthProviders: [GOOGLE],
          apiKeys: [apiKey(1)],
          authenticators: [],
        };
        org.users.push(userOf("second-user"));
        org.policies = [POLICY];
      }),
    ).toEqual(
      notClean(
        "login_feature_on",
        "user_has_email",
        "user_has_phone",
        "oauth_provider",
        "lasting_api_key",
        "extra_user",
        "policy_present",
        "quorum_changed",
        "no_passkey",
      ),
    );
  });

  test("reads the founder's own organization, never the default one", async () => {
    const turnkey = fakeTurnkey({ founder: cleanOrg("founder") });
    await founderLoginState(turnkey.client, ORG);
    expect(turnkey.asked).toHaveLength(3);
    for (const { call, input } of turnkey.asked)
      expect(input, call).toEqual({ organizationId: "founder" });
  });

  test("a Turnkey that cannot be read throws: it is never an answer", async () => {
    for (const call of ["getOrganizationConfigs", "getUsers", "getPolicies"] as const) {
      const lost = new TypeError("fetch failed");
      const turnkey = fakeTurnkey(
        { founder: cleanOrg("founder") },
        {
          over: {
            [call]: async () => {
              throw lost;
            },
          },
        },
      );
      expect(await failureOf(founderLoginState(turnkey.client, ORG)), call).toBe(lost);
    }
  });

  test("an answer with a part missing throws: a missing list is not an empty one", async () => {
    const partial: Record<string, (org: FakeOrg) => void> = {
      "no configs": (org) => {
        org.configs = undefined as never;
      },
      "no features list": (org) => {
        org.configs.features = undefined;
      },
      "a feature with no name": (org) => {
        org.configs.features = [{ value: "true" }];
      },
      "no quorum": (org) => {
        org.configs.quorum = undefined;
      },
      "no users list": (org) => {
        org.users = undefined as never;
      },
      "no user at all": (org) => {
        org.users = [];
      },
      "no OAuth list": (org) => {
        org.users[0]!.oauthProviders = undefined as never;
      },
      "no API key list": (org) => {
        org.users[0]!.apiKeys = undefined as never;
      },
      "no passkey list": (org) => {
        org.users[0]!.authenticators = undefined as never;
      },
      "no policies list": (org) => {
        org.policies = undefined as never;
      },
    };
    for (const [name, change] of Object.entries(partial))
      expect(await failureOf(stateOf(change)), name).toBeInstanceOf(Error);
  });
});

describe("finding an account", () => {
  test("by credential: the filter's name and value, under the founders' parent", async () => {
    const turnkey = fakeTurnkey({
      one: cleanOrg("one", { credentialId: "credential-1", wallet: 1 }),
      two: cleanOrg("two", { credentialId: "credential-2", wallet: 2 }),
    });
    expect(
      await findFounderOrganizations(turnkey.client, PARENT, { credentialId: "credential-2" }),
    ).toEqual([
      {
        subOrganizationId: "two",
        userId: "two-user",
        walletId: "two-wallet",
        keys: [0, 1, 2, 3, 4].map((slot) => addressOf(2, slot)),
        credentialIds: ["credential-2"],
        keysKnownOutside: false,
      },
    ]);
    expect(turnkey.inputsOf("getSubOrgIds")).toEqual([
      {
        organizationId: PARENT,
        filterType: "CREDENTIAL_ID",
        filterValue: "credential-2",
        paginationOptions: { limit: "100" },
      },
    ]);
  });

  test("by wallet, in any letter case: the address is asked for checksummed", async () => {
    const turnkey = fakeTurnkey({ one: cleanOrg("one") });
    const wallet = addressOf(1, 3).toLowerCase() as Address;
    const found = await findFounderOrganizations(turnkey.client, PARENT, { wallet });
    expect(found.map((org) => org.subOrganizationId)).toEqual(["one"]);
    expect(turnkey.inputsOf("getSubOrgIds")).toEqual([
      {
        organizationId: PARENT,
        filterType: "WALLET_ACCOUNT_ADDRESS",
        filterValue: addressOf(1, 3),
        paginationOptions: { limit: "100" },
      },
    ]);
  });

  test("by a wallet past a gap in the paths: the first wallet holds it, though `keys` do not", async () => {
    const org = cleanOrg("one", { slots: 3 });
    org.accounts.push(
      accountOf("one", "one-wallet", "m/44'/60'/0'/0/7", addressOf(1, 7)),
      accountOf("one", "one-wallet", "m/44'/60'/1'/0/0", addressOf(1, 50)),
    );
    const { client } = fakeTurnkey({ one: org });
    for (const slot of [7, 50]) {
      const found = await findFounderOrganizations(client, PARENT, { wallet: addressOf(1, slot) });
      expect(found, String(slot)).toHaveLength(1);
      expect(found[0]?.keys, String(slot)).toEqual([0, 1, 2].map((i) => addressOf(1, i)));
    }
  });

  test("a full page of answers throws: there may be more behind it", async () => {
    const orgs = { one: cleanOrg("one") };
    const search = (names: number) =>
      findFounderOrganizations(
        fakeTurnkey(orgs, { found: Array.from({ length: names }, () => "one") }).client,
        PARENT,
        { credentialId: "credential-1" },
      );
    expect(await search(99)).toHaveLength(99);
    expect((await failureOf(search(100))).message).toContain("full page");
  });

  test("an account whose keys left Turnkey is answered, and says so", async () => {
    const org = cleanOrg("one");
    org.wallets[0]!.exported = true;
    const [found] = await findFounderOrganizations(fakeTurnkey({ one: org }).client, PARENT, {
      credentialId: "credential-1",
    });
    expect(found?.keysKnownOutside).toBe(true);
  });

  test("none is an empty list; an answer with no list throws", async () => {
    const { client } = fakeTurnkey();
    expect(await findFounderOrganizations(client, PARENT, { credentialId: "x" })).toEqual([]);
    expect(await findFounderOrganizations(client, PARENT, { wallet: addressOf(1, 0) })).toEqual([]);
    const silent = fakeTurnkey({}, { over: { getSubOrgIds: async () => ({}) as never } }).client;
    await failureOf(findFounderOrganizations(silent, PARENT, { credentialId: "x" }));
  });

  test("the filter is not believed: an organization without what was asked for throws", async () => {
    const other = cleanOrg("other", { credentialId: "credential-9", wallet: 9 });
    const { client } = fakeTurnkey({ other }, { found: ["other"] });
    for (const by of [{ credentialId: "credential-1" }, { wallet: addressOf(1, 0) }])
      expect((await failureOf(findFounderOrganizations(client, PARENT, by))).message).toContain(
        "other",
      );
    // One that does not match spoils the answer, beside one that does.
    const mixed = fakeTurnkey({ one: cleanOrg("one"), other }, { found: ["one", "other"] }).client;
    await failureOf(findFounderOrganizations(mixed, PARENT, { credentialId: "credential-1" }));
  });

  test("the account that holds the passkey under another spelling of its id is the one that was asked for", async () => {
    const id = "--__AQ";
    const one = cleanOrg("one", { credentialId: "++//AQ==" });
    const { client } = fakeTurnkey({ one }, { found: ["one"] });
    const found = await findFounderOrganizations(client, PARENT, { credentialId: id });
    expect(found.map((org) => org.credentialIds)).toEqual([[id]]);
    // Text that is no base64 stays as it is: it counts for a passkey, and is none of ours.
    one.users[0]!.authenticators.push(passkeyOf("not base64!"));
    expect((await readFounderOrganization(client, "one"))?.credentialIds).toEqual([
      id,
      "not base64!",
    ]);
  });

  test("an organization the filter names and Turnkey does not hold throws", async () => {
    const { client } = fakeTurnkey({}, { found: ["gone"] });
    await failureOf(findFounderOrganizations(client, PARENT, { credentialId: "credential-1" }));
  });

  test("the credential of a second user, and an address of a second wallet, do not count", async () => {
    const org = cleanOrg("one", { credentialId: "credential-9" });
    org.users.push(userOf("second", { authenticators: [passkeyOf("credential-1")] }));
    await failureOf(
      findFounderOrganizations(fakeTurnkey({ one: org }).client, PARENT, {
        credentialId: "credential-1",
      }),
    );
    const twoWallets = cleanOrg("one");
    twoWallets.wallets.unshift(walletOf("later-wallet", NOW - 10));
    for (const slot of [0, 1])
      twoWallets.accounts.push(
        accountOf("one", "later-wallet", `m/44'/60'/0'/0/${slot}`, addressOf(7, slot)),
      );
    const { client } = fakeTurnkey({ one: twoWallets });
    await failureOf(findFounderOrganizations(client, PARENT, { wallet: addressOf(7, 0) }));
    const [found] = await findFounderOrganizations(client, PARENT, { wallet: addressOf(1, 0) });
    expect(found?.walletId).toBe("one-wallet");
  });

  test("two for one credential are both answered; two for one wallet throw", async () => {
    const turnkey = fakeTurnkey({
      one: cleanOrg("one", { wallet: 1 }),
      two: cleanOrg("two", { wallet: 2 }),
      copy: cleanOrg("copy", { credentialId: "credential-3", wallet: 1 }),
    });
    const found = await findFounderOrganizations(turnkey.client, PARENT, {
      credentialId: "credential-1",
    });
    expect(found.map((org) => org.subOrganizationId)).toEqual(["one", "two"]);
    await failureOf(findFounderOrganizations(turnkey.client, PARENT, { wallet: addressOf(1, 0) }));
  });
});

describe("reading an account by its id", () => {
  const read = (org: FakeOrg) => readFounderOrganization(fakeTurnkey({ one: org }).client, "one");

  test("with no filter; null when Turnkey has none of that id", async () => {
    const turnkey = fakeTurnkey({ one: cleanOrg("one") });
    expect((await readFounderOrganization(turnkey.client, "one"))?.userId).toBe("one-user");
    expect(await readFounderOrganization(turnkey.client, "a-stranger's")).toBeNull();
    expect(turnkey.inputsOf("getSubOrgIds")).toEqual([]);
  });

  test("any other failure throws, and so does a part that goes missing after the first read", async () => {
    for (const code of [3, 7, 13, 14, 16]) {
      const failure = new TurnkeyRequestError({ code, message: "no", details: null });
      const { client } = fakeTurnkey(
        {},
        {
          over: {
            getUsers: async () => {
              throw failure;
            },
          },
        },
      );
      expect(await failureOf(readFounderOrganization(client, "one")), String(code)).toBe(failure);
    }
    const { client } = fakeTurnkey(
      { one: cleanOrg("one") },
      {
        over: {
          getWallets: async () => {
            throw notFound();
          },
        },
      },
    );
    await failureOf(readFounderOrganization(client, "one"));
  });

  test("the wallets come in path order, past the ten of a default page", async () => {
    const org = cleanOrg("one", { slots: 12 });
    org.accounts.reverse();
    expect((await read(org))?.keys).toEqual(
      Array.from({ length: 12 }, (_, slot) => addressOf(1, slot)),
    );
  });

  test("a full page of accounts throws: path 0 may be on the next one", async () => {
    expect((await read(cleanOrg("one", { slots: 99 })))?.keys).toHaveLength(99);
    expect((await failureOf(read(cleanOrg("one", { slots: 100 })))).message).toContain("full page");
  });

  test("says when its first wallet is marked exported or imported, and only the first", async () => {
    const marked = (change: (wallets: Wallet[]) => void) => {
      const org = cleanOrg("one");
      change(org.wallets);
      return read(org);
    };
    expect((await marked(() => {}))?.keysKnownOutside).toBe(false);
    for (const mark of ["exported", "imported"] as const) {
      const outside = await marked((wallets) => {
        wallets[0]![mark] = true;
      });
      expect(outside?.keysKnownOutside, mark).toBe(true);
      const later = await marked((wallets) => {
        wallets.push({ ...walletOf("later-wallet", NOW - 10), [mark]: true });
      });
      expect(later?.keysKnownOutside, `${mark}, a later wallet`).toBe(false);
      // A mark that is missing is a part missing from the answer, not a "no".
      await failureOf(
        marked((wallets) => {
          wallets[0]![mark] = undefined as never;
        }),
      );
    }
  });

  test("each place in the list is its own path: other accounts and those past a gap are left out", async () => {
    const org = cleanOrg("one", { slots: 3 });
    const add = (path: string, slot: number, more: Partial<Account> = {}) =>
      org.accounts.unshift({
        ...accountOf("one", "one-wallet", path, addressOf(1, slot)),
        ...more,
      });
    add("m/44'/60'/0'/0/4", 4);
    add("m/44'/60'/1'/0/3", 50);
    add("m/44'/501'/0'/0/3", 51);
    add("m/44'/60'/0'/0/3", 52, { addressFormat: "ADDRESS_FORMAT_TRON" });
    expect((await read(org))?.keys).toEqual([0, 1, 2].map((slot) => addressOf(1, slot)));
  });

  test("an account that has not the shape of a founder's throws", async () => {
    const shapes: Record<string, (org: FakeOrg) => void> = {
      "no user": (org) => {
        org.users = [];
      },
      "two users": (org) => org.users.push(userOf("second-user")),
      "no wallet": (org) => {
        org.wallets = [];
      },
      "two wallets made at the same time": (org) =>
        org.wallets.push(walletOf("second-wallet", NOW - 86_400)),
      "two wallets, one with no time to read": (org) => {
        org.wallets[0]!.createdAt.seconds = "";
        org.wallets.push(walletOf("second-wallet"));
      },
      "one key only": (org) => org.accounts.splice(1),
      "no key that signs in": (org) => org.accounts.shift(),
      "one address twice": (org) => {
        org.accounts[1]!.address = org.accounts[0]!.address;
      },
      "not an address": (org) => {
        org.accounts[0]!.address = "0x12";
      },
    };
    for (const [name, change] of Object.entries(shapes)) {
      const org = cleanOrg("one");
      change(org);
      expect(await failureOf(read(org)), name).toBeInstanceOf(Error);
    }
  });
});

describe("the origins the founders' parent allows", () => {
  const ORIGINS = ["https://app.example.com", "https://app.example.com:8443"];
  const stateOf = (features: Feature[] | undefined) => {
    const parent = cleanOrg(PARENT);
    parent.configs.features = features;
    return parentOriginsState(fakeTurnkey({ [PARENT]: parent }).client, PARENT, ORIGINS);
  };
  const allowing = (value?: string) => stateOf([feature("FEATURE_NAME_WEBAUTHN_ORIGINS", value)]);

  test("ours, written as a JSON list or as a comma list, in any order", async () => {
    expect(await allowing(JSON.stringify(ORIGINS))).toBe("ours");
    expect(await allowing(JSON.stringify([...ORIGINS].reverse()))).toBe("ours");
    expect(await allowing(ORIGINS.join(","))).toBe("ours");
    expect(await allowing(` ${ORIGINS.join(" , ")} `)).toBe("ours");
  });

  test("not set: the feature is absent, or holds nothing", async () => {
    expect(await stateOf(undefined)).toBe("not_set");
    expect(await stateOf([feature("FEATURE_NAME_WEBHOOK", ORIGINS.join(","))])).toBe("not_set");
    for (const value of [undefined, "", "  ", "[]"])
      expect(await allowing(value), String(value)).toBe("not_set");
  });

  test("anything else is not ours: one too many, one too few, another, or a value not read", async () => {
    for (const value of [
      JSON.stringify([...ORIGINS, "https://evil.example"]),
      JSON.stringify(ORIGINS.slice(0, 1)),
      "https://evil.example",
      "*",
      `["${ORIGINS.join('","')}"`,
      '{"origins":[]}',
    ])
      expect(await allowing(value), value).toBe("other");
    expect(
      await stateOf([
        feature("FEATURE_NAME_WEBAUTHN_ORIGINS", ORIGINS.join(",")),
        feature("FEATURE_NAME_WEBAUTHN_ORIGINS", "https://evil.example"),
      ]),
    ).toBe("other");
  });

  test("a parent that cannot be read throws", async () => {
    await failureOf(parentOriginsState(fakeTurnkey().client, PARENT, ORIGINS));
  });
});

describe("the client", () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const publicKey = ecdh.getPublicKey("hex", "compressed");
  const BASE = {
    ARC_TESTNET_RPC_URL: "https://rpc.example",
    PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
    TURNKEY_BASE_URL: "https://turnkey.example",
    TURNKEY_API_PUBLIC_KEY: "older-public",
    TURNKEY_API_PRIVATE_KEY: "older-private",
    TURNKEY_ORGANIZATION_ID: "older-org",
    TURNKEY_SIGN_WITH: "0xabc",
  };

  test("is built from the founders' block only", async () => {
    const without: Config = loadConfig(BASE);
    expect(without.turnkey).toBeDefined();
    expect(buildFounderClient(without)).toBeUndefined();

    const sent: { url: string; body: string; stamp: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      sent.push({ url, body: String(init.body), stamp: headers["X-Stamp"] ?? "" });
      return new Response(JSON.stringify({ organizationIds: [] }));
    });
    const client = buildFounderClient(
      loadConfig({
        ...BASE,
        TURNKEY_FOUNDER_ORGANIZATION_ID: PARENT,
        TURNKEY_FOUNDER_API_PUBLIC_KEY: publicKey,
        TURNKEY_FOUNDER_API_PRIVATE_KEY: ecdh.getPrivateKey("hex").padStart(64, "0"),
        FOUNDER_PASSKEY_RP_ID: "app.example.com",
        FOUNDER_PASSKEY_ORIGINS: "https://app.example.com",
      }),
    );
    await client!.getSubOrgIds();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toMatch(/^https:\/\/turnkey\.example\//);
    expect(JSON.parse(sent[0]!.body)).toEqual({ organizationId: PARENT });
    expect(JSON.parse(Buffer.from(sent[0]!.stamp, "base64url").toString()).publicKey).toBe(
      publicKey,
    );
  });

  test("is an object of the seven calls and nothing else: no printed form of it holds the key", async () => {
    const privateKey = ecdh.getPrivateKey("hex").padStart(64, "0");
    const client = buildFounderClient(
      loadConfig({
        ...BASE,
        TURNKEY_FOUNDER_ORGANIZATION_ID: PARENT,
        TURNKEY_FOUNDER_API_PUBLIC_KEY: publicKey,
        TURNKEY_FOUNDER_API_PRIVATE_KEY: privateKey,
        FOUNDER_PASSKEY_RP_ID: "app.example.com",
        FOUNDER_PASSKEY_ORIGINS: "https://app.example.com",
      }),
    )!;
    expect(Reflect.ownKeys(client).sort()).toEqual([
      "createSubOrganization",
      "getOrganizationConfigs",
      "getPolicies",
      "getSubOrgIds",
      "getUsers",
      "getWalletAccounts",
      "getWallets",
    ]);
    expect(Object.getPrototypeOf(client)).toBe(Object.prototype);
    for (const call of Object.values(client)) expect(Reflect.ownKeys(call)).not.toContain("config");
    const deps = { faceId: { client } };
    for (const printed of [
      inspect(deps, { depth: null, showHidden: true }),
      JSON.stringify(deps),
      String(client),
    ])
      expect(printed.includes(privateKey)).toBe(false);

    // Each call is the SDK's own of that name.
    const paths: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      paths.push(new URL(url).pathname.split("/").at(-1) as string);
      return new Response(JSON.stringify({}));
    });
    const at = { organizationId: PARENT };
    await client.getOrganizationConfigs(at);
    await client.getUsers(at);
    await client.getPolicies(at);
    await client.getSubOrgIds(at);
    await client.getWallets(at);
    await client.getWalletAccounts({ ...at, walletId: "wallet" });
    expect(paths).toEqual([
      "get_organization_configs",
      "list_users",
      "list_policies",
      "list_suborgs",
      "list_wallets",
      "list_wallet_accounts",
    ]);
  });

  test("an error of the SDK is never taken for one of ours, whose text may be shown", async () => {
    // Each starts at its turn: one that is not waited for yet would fail with nobody to hear it.
    const ours: (() => Promise<unknown>)[] = [
      () =>
        founderLoginState(fakeTurnkey({ one: { ...cleanOrg("one"), users: [] } }).client, {
          subOrganizationId: "one",
          userId: "one-user",
        }),
      () =>
        findFounderOrganizations(fakeTurnkey({}, { found: ["gone"] }).client, PARENT, {
          credentialId: "credential-1",
        }),
      () =>
        readFounderOrganization(
          fakeTurnkey({ one: { ...cleanOrg("one"), wallets: [] } }).client,
          "one",
        ),
    ];
    for (const work of ours) expect(await failureOf(work())).toBeInstanceOf(FounderOrgError);

    // The settings refuse a key of this form at start. The SDK would write it whole in its error.
    const malformed = `0x${"5e".repeat(32)}`;
    const client = buildFounderClient({
      founderSignIn: {
        organizationId: PARENT,
        apiPublicKey: publicKey,
        apiPrivateKey: toSecret(malformed),
        baseUrl: "https://turnkey.example",
        keySlots: 5,
        rpId: "app.example.com",
        origins: ["https://app.example.com"],
      },
    } as Config);
    vi.stubGlobal("fetch", async () => {
      throw new Error("nothing is sent");
    });
    const failure = await failureOf(parentOriginsState(client!, PARENT, []));
    expect(failure.message.includes(malformed)).toBe(true);
    expect(failure instanceof FounderOrgError || failure instanceof TurnkeyRequestError).toBe(
      false,
    );
  });

  test("the module names no other call: nothing signs, exports or adds a way in", () => {
    const source = readFileSync(
      new URL("../../../src/adapters/turnkey/founderOrg.ts", import.meta.url),
      "utf8",
    );
    const sdk = new Turnkey({
      apiBaseUrl: "https://turnkey.example",
      apiPublicKey: publicKey,
      apiPrivateKey: "never-used",
      defaultOrganizationId: PARENT,
    }).apiClient();
    const calls = Object.keys(sdk).filter(
      (name) => typeof (sdk as unknown as Record<string, unknown>)[name] === "function",
    );
    // The SDK's own list of calls, so one it adds later is looked for too.
    for (const name of [
      "signRawPayload",
      "signTransaction",
      "exportWallet",
      "exportWalletAccount",
      "createAuthenticators",
      "createApiKeys",
      "createOauthProviders",
      "createReadWriteSession",
      "updateRootQuorum",
      "updateUser",
      "stampLogin",
    ])
      expect(calls, name).toContain(name);
    const named = calls.filter((name) => new RegExp(`\\b${name}\\b`).test(source));
    expect(named.sort()).toEqual([
      "createSubOrganization",
      "getOrganizationConfigs",
      "getPolicies",
      "getSubOrgIds",
      "getUsers",
      "getWalletAccounts",
      "getWallets",
    ]);
    expect(source).not.toMatch(/ACTIVITY_TYPE_|\/public\/v1\//);
  });
});
