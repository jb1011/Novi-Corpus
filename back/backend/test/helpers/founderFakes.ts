/**
 * THE FOUNDERS' TURNKEY IN MEMORY, and an app whose founder doors and sign-in ask it.
 *
 * `fakeFounderTurnkey` holds organizations whose wallets are real keys, made in memory for the
 * test and never printed, so a founder signs in with key 0 as the page does. It records every
 * call, and a test replaces one with `over`. `founderHarness` is the whole path: a real database,
 * the real doors through `buildApiApp`, and the clock, the client address and the ops lines in the
 * test's hands. No test reaches a network.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { TurnkeyRequestError } from "@turnkey/sdk-server";
import type Database from "better-sqlite3";
import { type Address, type Hex, toHex } from "viem";
import {
  type PrivateKeyAccount,
  english,
  generateMnemonic,
  generatePrivateKey,
  mnemonicToAccount,
  privateKeyToAccount,
} from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { vi } from "vitest";
import { accessDepsOf } from "../../src/access/access";
import type { GuardianAccountChainPort } from "../../src/adapters/arc/guardianAccountChain";
import type { FounderClient } from "../../src/adapters/turnkey/founderOrg";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { SqliteNonceStore } from "../../src/auth/nonceStore";
import type { FounderDeps } from "../../src/founder/finishSignIn";
import { founderDepsOf } from "../../src/founder/wiring";
import { inviteCodeHash } from "../../src/persistence/accessInviteRepository";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteTenantFirstSeenRepository } from "../../src/persistence/tenantFirstSeenRepository";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { JWT_SECRET, sessionDepsOf } from "./accounts";
import { clearScreening } from "./screeningFixtures";

export const FOUNDER_PARENT = "0f0f0f0f-0000-4000-8000-00000000000a";
export const FOUNDER_RP_ID = "app.example.com";
export const FOUNDER_ORIGIN = "https://app.example.com";
const SIWE_DOMAIN = "app.example.com";
const CHAIN = 5042002;

type Call = keyof FounderClient;
type Answer<K extends Call> = Awaited<ReturnType<FounderClient[K]>>;

/** One founder's organization, by what the reads look at. */
export interface FakeFounderOrg {
  id: string;
  userId: string;
  credentialIds: string[];
  /** The wallet's keys in path order. */
  keys: PrivateKeyAccount[];
  features: string[];
  email?: string;
  exported: boolean;
}

const privateKeys = new WeakMap<PrivateKeyAccount, Hex>();
function keyOf(privateKey: Hex): PrivateKeyAccount {
  const key = privateKeyToAccount(privateKey);
  privateKeys.set(key, privateKey);
  return key;
}
export const newKey = (): PrivateKeyAccount => keyOf(generatePrivateKey());
/** The private key of a key made here, for a look at what must not hold it. An assertion is never
 *  given one: its failure would print it. */
export function privateKeyOf(key: PrivateKeyAccount): Hex {
  const privateKey = privateKeys.get(key);
  if (privateKey === undefined) throw new Error("this key was not made here");
  return privateKey;
}

/** A recovery kit as the page makes one: words, made for the test and never printed, and the keys of
 *  the first hundred addresses of their ordinary Ethereum path, m/44'/60'/0'/0/n. */
export function newPhrase(): { phrase: string; keys: PrivateKeyAccount[] } {
  const phrase = generateMnemonic(english);
  // Their branch is worked out once: from the words, each address takes a tenth of a second.
  const branch = mnemonicToAccount(phrase, { path: "m/44'/60'/0'/0" }).getHdKey();
  const keys = Array.from({ length: 100 }, (_, n) => {
    const { privateKey } = branch.deriveChild(n);
    if (!privateKey) throw new Error("an address of the phrase has no private key");
    return keyOf(toHex(privateKey));
  });
  return { phrase, keys };
}

const CONSOLE_LEVELS = ["log", "info", "warn", "error", "debug"] as const;
const WHOLE = { depth: null, maxArrayLength: null, maxStringLength: null } as const;
const asText = (args: unknown[]): string =>
  args.map((arg) => (typeof arg === "string" ? arg : inspect(arg, WHOLE))).join(" ");

/** Where `hearConsole` keeps what a harness's own spy takes from the console. */
let heard: string[] | undefined;
/** From now until `stop`, whatever is written to the console, at any level, is kept as text and
 *  shown nowhere: before a harness is built, while it is open and once it is closed. */
export function hearConsole(): { lines: readonly string[]; stop: () => void } {
  const lines: string[] = [];
  const before = CONSOLE_LEVELS.map((level) => ({ level, write: console[level] }));
  for (const level of CONSOLE_LEVELS)
    console[level] = (...args: unknown[]) => {
      lines.push(asText(args));
    };
  heard = lines;
  return {
    lines,
    stop: () => {
      heard = undefined;
      for (const { level, write } of before) console[level] = write;
    },
  };
}

/** A passkey's id as the browser gives it: base64url without padding. */
export const newCredentialId = (): string => randomBytes(20).toString("base64url");

export const turnkeyError = (code: number, message: string) =>
  new TurnkeyRequestError({ code, message, details: null });

/** A promise in the test's hands. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export function fakeFounderTurnkey() {
  const orgs = new Map<string, FakeFounderOrg>();
  const asked: Call[] = [];
  const names: string[] = [];
  const over: Partial<FounderClient> = {};
  /** The features Turnkey turns on by itself in each organization it makes. */
  const defaults: { features: string[] } = { features: [] };
  /** How Turnkey writes a passkey's id back. */
  const spelling: { of: (credentialId: string) => string } = { of: (id) => id };
  const at = { seconds: "1700000000", nanos: "0" };
  const born = { createdAt: at, updatedAt: at };

  /** An organization Turnkey holds. Clean unless told otherwise. */
  function hold(p: Partial<FakeFounderOrg> = {}): FakeFounderOrg {
    const org: FakeFounderOrg = {
      id: randomUUID(),
      userId: randomUUID(),
      credentialIds: [newCredentialId()],
      keys: Array.from({ length: 5 }, newKey),
      features: [],
      exported: false,
      ...p,
    };
    orgs.set(org.id, org);
    return org;
  }
  const orgAt = (id: string | undefined): FakeFounderOrg => {
    const org = id === undefined ? undefined : orgs.get(id);
    if (org === undefined) throw turnkeyError(5, "no organization");
    return org;
  };

  const honest = {
    createSubOrganization: async (input: Parameters<FounderClient["createSubOrganization"]>[0]) => {
      const passkey = input.rootUsers[0]?.authenticators[0];
      names.push(input.subOrganizationName);
      const org = hold({
        credentialIds: [passkey?.attestation.credentialId ?? ""],
        keys: Array.from({ length: input.wallet?.accounts.length ?? 0 }, newKey),
        features: [...defaults.features],
      });
      return {
        activity: { status: "ACTIVITY_STATUS_COMPLETED" },
        subOrganizationId: org.id,
        rootUserIds: [org.userId],
        wallet: { walletId: `${org.id}-wallet`, addresses: org.keys.map((k) => k.address) },
      };
    },
    getOrganizationConfigs: async (input: { organizationId: string }) => {
      const org = orgAt(input.organizationId);
      return {
        configs: {
          features: org.features.map((name) => ({ name })),
          quorum: { threshold: 1, userIds: [org.userId] },
        },
      };
    },
    getUsers: async (input?: { organizationId?: string }) => {
      const org = orgAt(input?.organizationId);
      return {
        users: [
          {
            userId: org.userId,
            userName: "label",
            ...(org.email === undefined ? {} : { userEmail: org.email }),
            authenticators: org.credentialIds.map((id) => ({
              credentialId: spelling.of(id),
              ...born,
            })),
            apiKeys: [],
            userTags: [],
            oauthProviders: [],
            ...born,
          },
        ],
      };
    },
    getPolicies: async (input?: { organizationId?: string }) => {
      orgAt(input?.organizationId);
      return { policies: [] };
    },
    getSubOrgIds: async (input?: { filterType?: string; filterValue?: string }) => {
      const value = input?.filterValue ?? "";
      const holds = (org: FakeFounderOrg) =>
        input?.filterType === "CREDENTIAL_ID"
          ? org.credentialIds.includes(value)
          : org.keys.some((k) => k.address === value);
      return { organizationIds: [...orgs.values()].filter(holds).map((org) => org.id) };
    },
    getWallets: async (input?: { organizationId?: string }) => {
      const org = orgAt(input?.organizationId);
      return {
        wallets: [
          {
            walletId: `${org.id}-wallet`,
            walletName: "label",
            exported: org.exported,
            imported: false,
            ...born,
          },
        ],
      };
    },
    getWalletAccounts: async (input: { organizationId?: string; walletId: string }) => {
      const org = orgAt(input.organizationId);
      return {
        accounts: org.keys.map((key, slot) => ({
          path: `m/44'/60'/0'/0/${slot}`,
          address: key.address,
          addressFormat: "ADDRESS_FORMAT_ETHEREUM",
          walletId: input.walletId,
        })),
      };
    },
  } as unknown as FounderClient;

  const client = Object.fromEntries(
    (Object.keys(honest) as Call[]).map((call) => [
      call,
      async (input: never) => {
        asked.push(call);
        return (over[call] ?? honest[call])(input);
      },
    ]),
  ) as unknown as FounderClient;

  /** The next creations wait for the test: `called` settles once one is asked for; `finish` makes
   *  the account and answers it, `fail` answers an error. */
  function holdCreation() {
    const called = deferred<void>();
    const answer = deferred<Answer<"createSubOrganization">>();
    let asked: Parameters<FounderClient["createSubOrganization"]>[0] | undefined;
    over.createSubOrganization = async (input) => {
      asked = input;
      called.resolve();
      return answer.promise;
    };
    return {
      called: called.promise,
      finish: async () => {
        if (asked === undefined) throw new Error("no creation was asked for");
        over.createSubOrganization = undefined;
        answer.resolve(await honest.createSubOrganization(asked));
      },
      fail: (err: unknown) => {
        over.createSubOrganization = undefined;
        answer.reject(err);
      },
    };
  }

  /** The next creation makes the account, and its answer never comes. */
  function loseAnswer(): void {
    over.createSubOrganization = async (input) => {
      over.createSubOrganization = undefined;
      await honest.createSubOrganization(input);
      throw new TypeError("fetch failed");
    };
  }

  return {
    client,
    orgs,
    asked,
    names,
    defaults,
    spelling,
    over,
    hold,
    holdCreation,
    loseAnswer,
    calls: (call: Call) => asked.filter((c) => c === call).length,
    /** The filter answers that nothing is held, whatever is. */
    blind: () => {
      over.getSubOrgIds = async () => ({ organizationIds: [] });
    },
    /** Every call fails as an unreachable service does. */
    down: () => {
      const refuse = async () => {
        throw new TypeError("fetch failed");
      };
      for (const call of Object.keys(honest) as Call[]) over[call] = refuse as never;
    },
    up: () => {
      for (const call of Object.keys(over) as Call[]) over[call] = undefined;
    },
  };
}
export type FakeFounderTurnkey = ReturnType<typeof fakeFounderTurnkey>;

/** What the browser posts for a passkey made for `challenge`. */
export function passkeyFor(
  challenge: string,
  p: { credentialId?: string; client?: Record<string, unknown> } = {},
) {
  const clientData = {
    type: "webauthn.create",
    challenge,
    origin: FOUNDER_ORIGIN,
    crossOrigin: false,
    ...p.client,
  };
  return {
    challenge,
    attestation: {
      credentialId: p.credentialId ?? newCredentialId(),
      clientDataJson: Buffer.from(JSON.stringify(clientData)).toString("base64url"),
      attestationObject: "attestation",
      transports: ["AUTHENTICATOR_TRANSPORT_INTERNAL"],
    },
  };
}

/** A chain nothing answers from. */
const NO_CHAIN: GuardianAccountChainPort = {
  read: async () => Promise.reject(new TypeError("fetch failed")),
  codeHash: async () => Promise.reject(new TypeError("fetch failed")),
};

type Reply = {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: a test reads the fields it knows.
  body: any;
};
export type FounderHarness = ReturnType<typeof founderHarness>;

/** Who a request comes from: the address the proxy in front of the API writes, or the headers. */
type From = string | Record<string, string>;

/**
 * The founder doors and the sign-in over an in-memory database. Unless told otherwise, the access
 * list is required, Face ID is configured with five keys, every network may open accounts, and
 * the wallets are checked as in production by a screener that answers clear.
 * `clock.ms` is the server's time; `ip` in a call says who it comes from (`From`), read as an API
 * with no secret reads it unless `callerAddress` is given. `accountChain` is what the reading door
 * reads an account from; without it nothing answers. `api` adds deps of the app's other doors.
 *
 * With `after`, the server that comes back once the one of that harness stopped: the same
 * database, Turnkey and clock, and nothing of what the process held.
 */
export function founderHarness(
  p: {
    invitationRequired?: boolean;
    faceId?: boolean;
    doors?: boolean;
    platform?: Address[];
    newAccountLimiter?: (caller: string) => boolean;
    callerAddress?: ApiDeps["callerAddress"];
    /** The checks at the doors; by default every answer is clear. */
    screening?: (db: Database.Database, now: () => number) => ScreeningDeps;
    accountChain?: GuardianAccountChainPort;
    api?: (made: {
      db: Database.Database;
      founder: FounderDeps;
      gate: { offered: boolean };
    }) => Partial<ApiDeps>;
    after?: { db: Database.Database; clock: { ms: number }; turnkey: FakeFounderTurnkey };
  } = {},
) {
  const db = p.after?.db ?? openDatabase(":memory:");
  migrate(db);
  const clock = p.after?.clock ?? { ms: Date.now() };
  const turnkey = p.after?.turnkey ?? fakeFounderTurnkey();
  const stores = sessionDepsOf(db);
  const limiter = { take: p.newAccountLimiter ?? (() => true) };
  const newAccountLimiter = (caller: string) => limiter.take(caller);
  const accessList = new SqliteAccessListRepository(db);
  const founder: FounderDeps = founderDepsOf(db, {
    accounts: stores.accounts,
    accessList,
    invitationRequired: p.invitationRequired ?? true,
    newAccountLimiter,
    platform: p.platform ?? [],
    chainId: CHAIN,
    screening: (p.screening ?? clearScreening)(db, () => clock.ms),
    now: () => clock.ms,
    ...(p.faceId === false
      ? {}
      : {
          faceId: {
            client: turnkey.client,
            organizationId: FOUNDER_PARENT,
            rpId: FOUNDER_RP_ID,
            origins: [FOUNDER_ORIGIN],
            keySlots: 5,
          },
        }),
  });
  const gate = { offered: true };
  const app = buildApiApp({
    webOrigin: "*",
    nonceStore: new SqliteNonceStore(db),
    siweDomain: SIWE_DOMAIN,
    chainId: CHAIN,
    jwtSecret: JWT_SECRET,
    jwtTtlSec: 3600,
    now: () => clock.ms,
    ...stores,
    newAccountLimiter,
    access: accessDepsOf(p.invitationRequired ?? true, accessList, stores.accounts),
    tenantFirstSeen: new SqliteTenantFirstSeenRepository(db),
    founder,
    ...(p.callerAddress === undefined ? {} : { callerAddress: p.callerAddress }),
    ...(p.doors === false
      ? {}
      : {
          founderDoors: {
            guardianAccountsOffered: () => gate.offered,
            accountChain: p.accountChain ?? NO_CHAIN,
          },
        }),
    ...p.api?.({ db, founder, gate }),
  } as never);

  const lines: Record<string, unknown>[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    heard?.push(asText(args));
    const text = args.map(String).join(" ");
    try {
      const line = JSON.parse(text) as Record<string, unknown>;
      if ("opslog" in line) lines.push(line);
    } catch {
      // Not an ops line.
    }
  });

  const read = async (res: Response): Promise<Reply> => {
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: text };
    }
  };
  const post = async (path: string, body: unknown, ip: From = "203.0.113.1"): Promise<Reply> =>
    read(
      await app.request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(typeof ip === "string" ? { "x-forwarded-for": ip } : ip),
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
  const get = async (path: string, token?: string): Promise<Reply> =>
    read(
      await app.request(
        path,
        token ? { headers: { authorization: `Bearer ${token}` } } : undefined,
      ),
    );

  let made = 0;
  /** An invitation, as the operator's command makes one. Its code. */
  function invite(label = "pilot-a"): string {
    made += 1;
    const code = `code-${made}-abcdefghij`;
    founder.invites.create({
      codeHash: inviteCodeHash(code),
      label,
      operator: "op-a",
      osUser: "os-a",
      at: clock.ms,
    });
    return code;
  }
  const askChallenge = (invitation?: string, ip?: From) =>
    post("/founder/passkey/challenge", invitation === undefined ? {} : { invitation }, ip);
  /** The challenge the door gives; throws when it gives none. */
  async function challenge(invitation?: string): Promise<string> {
    const { status, body } = await askChallenge(invitation);
    if (status !== 200) throw new Error(`no challenge: ${JSON.stringify(body)}`);
    return body.challenge as string;
  }
  const register = (
    passkey: unknown,
    invitation?: string,
    more: { keptOn?: unknown; ip?: From } = {},
  ) =>
    post(
      "/founder/passkey",
      {
        passkey,
        keptOn: more.keptOn ?? "password_manager",
        ...(invitation === undefined ? {} : { invitation }),
      },
      more.ip,
    );
  /** The wallet's signed message, posted to the sign-in door as the page posts it. */
  async function signIn(
    who: PrivateKeyAccount,
    more: { subOrganizationId?: unknown; ip?: From } = {},
  ): Promise<Reply> {
    const nonce = (await get("/auth/nonce")).body.nonce as string;
    const message = createSiweMessage({
      address: who.address,
      chainId: CHAIN,
      domain: SIWE_DOMAIN,
      nonce,
      uri: `https://${SIWE_DOMAIN}`,
      version: "1",
    });
    const signature = await who.signMessage({ message });
    return post(
      "/auth/verify",
      {
        message,
        signature,
        ...("subOrganizationId" in more ? { subOrganizationId: more.subOrganizationId } : {}),
      },
      more.ip,
    );
  }

  /** A founder's whole sign-up. */
  async function signUp(invitation = invite()) {
    const passkey = passkeyFor(await challenge(invitation));
    const reply = await register(passkey, invitation);
    if (reply.status !== 201) throw new Error(`no sign-up: ${JSON.stringify(reply.body)}`);
    const org = turnkey.orgs.get(reply.body.subOrganizationId);
    if (org === undefined) throw new Error("no organization was made");
    return { invitation, passkey, reply, org };
  }

  const count = (table: string): number =>
    db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;

  return {
    db,
    app,
    clock,
    turnkey,
    stores,
    limiter,
    accessList,
    founder,
    gate,
    lines,
    /** The ops lines of one event. */
    linesOf: (event: string) => lines.filter((line) => line.opslog === event),
    post,
    get,
    invite,
    askChallenge,
    challenge,
    register,
    signIn,
    signUp,
    count,
    sign_ins: () =>
      db.prepare("SELECT * FROM founder_sign_ins ORDER BY noted_at").all() as Record<
        string,
        unknown
      >[],
    close: () => {
      spy.mockRestore();
      db.close();
    },
  };
}
