/**
 * The access list before a new credential. Where the list is required, an account that is not on
 * it creates no API key, no passkey and no agent connection: `POST /api-keys`,
 * `GET /passkey/challenge`, `POST /passkey`, `POST /connection-package` and
 * `POST /bootstrap-connection` answer 403 `access_by_invitation`, with the table's sentence, after
 * the session and before the body is read, and write nothing. Listing and revoking keys and
 * passkeys stay open, and a key made before keeps working. Where the list is not required, or no
 * list is wired, no route reads it.
 *
 * The HTTP routes take a session; an API key authenticates over MCP (`/mcp`), where an agent uses
 * it, so that is where this file shows a key made before still working.
 *
 * The database is real (in memory). Every wallet is an invented address, and signs in first: the
 * list names the account it signed in to.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccessDeps } from "../../src/access/access";
import { type AccountId, accountIdFromStored } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { SqliteChallengeStore } from "../../src/persistence/challengeStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteLinkCodeStore } from "../../src/persistence/linkCodeStore";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import type { EntityRecord } from "../../src/types";
import { listedOnly } from "../helpers/accessFixtures";
import { sessionDepsOf, signInAs, signedInAccountOf } from "../helpers/accounts";
import type { Json } from "../helpers/legalBodyFixtures";
import { startMcpTestClient } from "../mcp/helpers";

const JWT_SECRET = "test-jwt-secret-that-is-long-enough-to-be-plausible";
const RP_ID = "wizard.local";
const MCP_URL = "https://mcp.example.com/mcp";
/** The two wallets, EIP-55 checksummed: the first one's account is on the list. */
const LISTED = getAddress("0x00000000000000000000000000000000000000a1");
const UNLISTED = getAddress("0x00000000000000000000000000000000000000b1");

const REFUSED = {
  code: "access_by_invitation",
  message: LEGAL_BODY_SENTENCES.access_by_invitation,
};

/** The four tables the five routes write. */
const TABLES = ["api_keys", "passkeys", "webauthn_challenges", "link_codes"] as const;
type Table = (typeof TABLES)[number];
type Counts = Record<Table, number>;

let db: Database.Database;
let repo: SqliteEntityRepository;
let apiKeys: SqliteApiKeyStore;
let passkeys: SqlitePasskeyStore;
let challenges: SqliteChallengeStore;
let linkCodes: SqliteLinkCodeStore;
/** The account each wallet signed in to, before each test (`signInAs`). */
let listedAccount: AccountId;
let unlistedAccount: AccountId;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  listedAccount = (await signInAs(sessionDepsOf(db), { address: LISTED })).accountId;
  unlistedAccount = (await signInAs(sessionDepsOf(db), { address: UNLISTED })).accountId;
  repo = new SqliteEntityRepository(db);
  apiKeys = new SqliteApiKeyStore(db);
  passkeys = new SqlitePasskeyStore(db);
  challenges = new SqliteChallengeStore(db);
  linkCodes = new SqliteLinkCodeStore(db);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

function makeApp(access: AccessDeps | undefined) {
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    jwtTtlSec: 3600,
    repo,
    passkeyRpId: RP_ID,
    apiKeys,
    passkeys,
    challenges,
    linkCodes,
    mcpPublicUrl: MCP_URL,
    access,
  };
  return buildApiApp(deps as ApiDeps);
}

type App = ReturnType<typeof makeApp>;

/** A session of `wallet`, signed in as the API signs a wallet in. */
async function tokenOf(wallet: Address): Promise<string> {
  return (await signInAs(sessionDepsOf(db), { address: wallet })).token;
}

/** One call with a bearer (a session, or a key), its status and JSON body. `body` is sent as it
 *  is when it is a string (a malformed body), as JSON otherwise, and not at all when undefined. */
async function call(
  app: App,
  method: "GET" | "POST" | "DELETE",
  path: string,
  bearer: string,
  body?: object | string,
): Promise<{ status: number; body: Json }> {
  const res = await app.request(path, {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const counts = (): Counts =>
  Object.fromEntries(
    TABLES.map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]),
  ) as Counts;

/** What each count moved by between two snapshots. */
const moved = (before: Counts, after: Counts): Counts =>
  Object.fromEntries(TABLES.map((t) => [t, after[t] - before[t]])) as Counts;

const NOTHING: Counts = { api_keys: 0, passkeys: 0, webauthn_challenges: 0, link_codes: 0 };

/** An agent with a legal body, owned by the account `wallet` signed in to, `wallet` its guardian,
 *  as the connection package needs one. */
function ownEntity(wallet: Address, entityId: string): string {
  repo.upsert({
    idempotencyKey: entityId,
    name: "ExampleAgent",
    status: "bound",
    manager: "0x000000000000000000000000000000000000000A",
    guardian: wallet,
    operator: null,
    amendmentDelay: "86400",
    ein: "00-0000000",
    formationDate: Math.floor(Date.now() / 1000),
    oaHash: null,
    metadataURI: null,
    docPath: null,
    treasuryConfig: null,
    agentId: null,
    proxy: null,
    treasury: null,
    createTxHash: null,
    bindTxHash: null,
    fundTxHash: null,
    ownerTenantId: signedInAccountOf(db, wallet),
  } as EntityRecord);
  return entityId;
}

const PASSKEY = {
  authenticatorName: "Example Key",
  challenge: "Y2hhbGxlbmdl",
  attestation: {
    credentialId: "cred-example",
    clientDataJson: "e30=",
    attestationObject: "o2M=",
    transports: ["internal"],
  },
};

/** A passkey registration the server would take for `challenge`. */
function passkeyBody(challenge: string): object {
  return {
    authenticatorName: "Example Key",
    challenge,
    attestation: {
      credentialId: `cred-${challenge.slice(0, 8)}`,
      clientDataJson: Buffer.from(
        JSON.stringify({ type: "webauthn.create", challenge, origin: `https://${RP_ID}` }),
      ).toString("base64url"),
      attestationObject: "o2M=",
      transports: ["internal"],
    },
  };
}

/** What a route needs of the account: an owned agent, a passkey and an open challenge, written
 *  directly to the stores before the calls. */
interface Held {
  entityId: string;
  passkeyId: string;
  challenge: string;
}
function holdings(wallet: Address): Held {
  const accountId = signedInAccountOf(db, wallet);
  return {
    entityId: ownEntity(wallet, `entity-${wallet.slice(-4)}`),
    passkeyId: passkeys.store({ accountId, wallet }, PASSKEY),
    challenge: challenges.issue(accountId, Date.now(), 10 * 60_000),
  };
}

interface Route {
  method: "GET" | "POST";
  path: string;
  /** A body that gets through today. */
  body?: (h: Held) => object;
  /** Today's status for that body. */
  status: number;
  /** What it writes today. */
  writes: Counts;
}

/** The five routes that create a credential. */
const FIVE: Route[] = [
  {
    method: "POST",
    path: "/api-keys",
    body: () => ({ label: "laptop" }),
    status: 201,
    writes: { ...NOTHING, api_keys: 1 },
  },
  {
    method: "GET",
    path: "/passkey/challenge",
    status: 200,
    writes: { ...NOTHING, webauthn_challenges: 1 },
  },
  {
    method: "POST",
    path: "/passkey",
    body: (h) => passkeyBody(h.challenge),
    status: 201,
    // The challenge is consumed.
    writes: { ...NOTHING, passkeys: 1, webauthn_challenges: -1 },
  },
  {
    method: "POST",
    path: "/connection-package",
    body: (h) => ({ entityId: h.entityId }),
    status: 200,
    writes: { ...NOTHING, api_keys: 1 },
  },
  {
    method: "POST",
    path: "/bootstrap-connection",
    body: (h) => ({ passkeyId: h.passkeyId }),
    status: 200,
    writes: { ...NOTHING, api_keys: 1, link_codes: 1 },
  },
];

/** For each POST route, bodies that are not JSON, empty, or refused by its schema. */
const MALFORMED: Record<string, (string | object)[]> = {
  "/api-keys": ["{not json", { capability: "admin" }],
  "/passkey": ["{not json", "", {}, { challenge: "x" }],
  "/connection-package": ["{not json", "", {}, { entityId: "" }],
  "/bootstrap-connection": ["{not json", "", {}, { passkeyId: 7 }],
};

/** An `isListed` that fails the test if it is read. */
const unread = () =>
  vi.fn((_address: string): boolean => {
    throw new Error("the list was read");
  });

/** Each of the five, in turn, as `wallet`'s account, with a body that would get through: its
 *  status, its body, and what it wrote. */
async function createEach(app: App, wallet: Address) {
  const h = holdings(wallet);
  const token = await tokenOf(wallet);
  const out: { route: Route; status: number; body: Json; wrote: Counts }[] = [];
  for (const route of FIVE) {
    const before = counts();
    const res = await call(app, route.method, route.path, token, route.body?.(h));
    out.push({ route, status: res.status, body: res.body, wrote: moved(before, counts()) });
  }
  return out;
}

// ── not on the list ──────────────────────────────────────────────────────────────────────────

describe("an account that is not on the list", () => {
  test("each of the five answers 403 access_by_invitation with the sentence, and writes nothing", async () => {
    const isListed = vi.fn(listedOnly([listedAccount]).isListed);
    const app = makeApp({ required: true, isListed });

    for (const { route, status, body, wrote } of await createEach(app, UNLISTED)) {
      const label = `${route.method} ${route.path}`;
      expect(status, label).toBe(403);
      expect(body?.error, label).toMatchObject(REFUSED);
      expect(wrote, label).toEqual(NOTHING);
    }
    // The list was read for this account, once per route.
    expect(isListed).toHaveBeenCalledTimes(FIVE.length);
    for (const [accountId] of isListed.mock.calls) expect(accountId).toBe(unlistedAccount);
    // The account holds only what the test wrote before: no key, no link code, the one passkey,
    // and its challenge still open.
    expect(apiKeys.list(unlistedAccount)).toEqual([]);
    expect(passkeys.list(unlistedAccount)).toHaveLength(1);
    expect(counts()).toEqual({ ...NOTHING, passkeys: 1, webauthn_challenges: 1 });
  });

  test("a malformed or empty body on the four POST routes is answered 403, not 400: the gate is first", async () => {
    const app = makeApp(listedOnly([listedAccount]));
    holdings(UNLISTED);
    const unlisted = await tokenOf(UNLISTED);
    const listed = await tokenOf(LISTED);
    for (const [path, bodies] of Object.entries(MALFORMED)) {
      for (const body of bodies) {
        const label = `${path} ${JSON.stringify(body)}`;
        const before = counts();
        const res = await call(app, "POST", path, unlisted, body);
        expect(res.status, label).toBe(403);
        expect(res.body?.error, label).toMatchObject(REFUSED);
        expect(moved(before, counts()), label).toEqual(NOTHING);
      }
      // The control: the schema refuses the last body for a listed account.
      const control = await call(app, "POST", path, listed, bodies[bodies.length - 1]);
      expect(control.status, `${path} listed`).toBe(400);
    }
  });

  test("with no session the five still answer 401: the session comes before the list", async () => {
    const isListed = vi.fn(listedOnly([listedAccount]).isListed);
    const app = makeApp({ required: true, isListed });
    for (const route of FIVE) {
      const res = await app.request(route.path, { method: route.method });
      expect(res.status, route.path).toBe(401);
    }
    expect(isListed).not.toHaveBeenCalled();
  });

  test("a list that cannot be read lets none of the five through: each answers 500 internal_error and writes nothing", async () => {
    const isListed = vi.fn((_address: string): boolean => {
      throw new Error("disk");
    });
    const app = makeApp({ required: true, isListed });

    for (const { route, status, body, wrote } of await createEach(app, LISTED)) {
      const label = `${route.method} ${route.path}`;
      expect(status, label).toBe(500);
      expect(body?.error, label).toMatchObject({ code: "internal_error" });
      expect(wrote, label).toEqual(NOTHING);
    }
    expect(isListed).toHaveBeenCalledTimes(FIVE.length);
  });
});

// ── on the list, and where the list is not required ──────────────────────────────────────────

describe("as today", () => {
  test("an account on the list: each of the five answers as today and writes what it writes today", async () => {
    const app = makeApp(listedOnly([listedAccount]));
    for (const { route, status, body, wrote } of await createEach(app, LISTED)) {
      const label = `${route.method} ${route.path}`;
      expect(status, label).toBe(route.status);
      expect(body?.error, label).toBeUndefined();
      expect(wrote, label).toEqual(route.writes);
    }
    // Every key written is the account's.
    const keys = apiKeys.list(listedAccount);
    expect(keys.map((k) => k.label).sort()).toEqual([
      expect.stringMatching(/^bootstrap:/),
      expect.stringMatching(/^connect:/),
      "laptop",
    ]);
  });

  test("the list not required, or not wired: each of the five answers as today, and the list is never read", async () => {
    const off = { required: false, isListed: unread() };
    for (const [label, access] of [
      ["not required", off],
      ["not wired", undefined],
    ] as const) {
      const app = makeApp(access);
      for (const { route, status, wrote } of await createEach(app, UNLISTED)) {
        expect(status, `${route.path} ${label}`).toBe(route.status);
        expect(wrote, `${route.path} ${label}`).toEqual(route.writes);
      }
    }
    expect(off.isListed).not.toHaveBeenCalled();
  });
});

// ── what the account already made ────────────────────────────────────────────────────────────

describe("what an account made before it was taken off the list", () => {
  /** A list of accounts the test changes as it goes. */
  function changingList(accountIds: AccountId[]) {
    const on = new Set<string>(accountIds);
    const isListed = vi.fn((accountId: string) => on.has(accountIdFromStored(accountId) ?? ""));
    return { access: { required: true, isListed } as AccessDeps, on, isListed };
  }

  test("GET /api-keys, DELETE /api-keys/:id, GET /passkeys and DELETE /passkeys/:id answer as today, and a key made before still authenticates its owner over MCP", async () => {
    const list = changingList([unlistedAccount]);
    const app = makeApp(list.access);
    const token = await tokenOf(UNLISTED);

    // Made while the account was on the list: two keys and a passkey.
    const kept = await call(app, "POST", "/api-keys", token, { label: "kept" });
    const revoked = await call(app, "POST", "/api-keys", token, { label: "revoked" });
    const challenge = (await call(app, "GET", "/passkey/challenge", token)).body?.challenge;
    const passkey = await call(app, "POST", "/passkey", token, passkeyBody(challenge));
    expect([kept.status, revoked.status, passkey.status]).toEqual([201, 201, 201]);

    // Taken off the list.
    list.on.delete(unlistedAccount);
    list.isListed.mockClear();
    expect((await call(app, "POST", "/api-keys", token, {})).status).toBe(403);
    list.isListed.mockClear();

    const keys = await call(app, "GET", "/api-keys", token);
    expect(keys.status).toBe(200);
    expect((keys.body as Json[]).map((k) => k.label).sort()).toEqual(["kept", "revoked"]);
    expect((await call(app, "DELETE", `/api-keys/${revoked.body?.id}`, token)).status).toBe(204);
    expect(apiKeys.verify(revoked.body?.key)).toBeNull();

    const pks = await call(app, "GET", "/passkeys", token);
    expect(pks.status).toBe(200);
    expect((pks.body as Json[]).map((p) => p.id)).toEqual([passkey.body?.id]);
    expect((await call(app, "DELETE", `/passkeys/${passkey.body?.id}`, token)).status).toBe(204);
    expect(passkeys.get(unlistedAccount, passkey.body?.id)).toBeNull();

    // None of the four read the list.
    expect(list.isListed).not.toHaveBeenCalled();

    // The key kept still authenticates its owner where a key is used.
    const { client, close } = await startMcpTestClient(app, kept.body?.key);
    try {
      const who = await client.callTool({ name: "whoami", arguments: {} });
      expect(who.isError).toBeFalsy();
      expect((who.content as { text: string }[])[0]!.text).toBe(unlistedAccount);
    } finally {
      await close();
    }
  });

  test("an agent's key whose owner is not on the list creates no key: POST /api-keys with the key is refused, and the owner's session is answered access_by_invitation", async () => {
    const list = changingList([unlistedAccount]);
    const app = makeApp(list.access);
    const token = await tokenOf(UNLISTED);
    const entityId = ownEntity(UNLISTED, "entity-agent");
    const agent = await call(app, "POST", "/connection-package", token, { entityId });
    expect(agent.status).toBe(200);
    expect(apiKeys.verify(agent.body?.apiKey)).toMatchObject({
      tenantId: unlistedAccount,
      entityId,
    });

    list.on.delete(unlistedAccount);
    const before = counts();
    // The key acts for its owner's account, and the HTTP routes take a session, not a key: it is
    // refused before the list is read.
    list.isListed.mockClear();
    const byKey = await call(app, "POST", "/api-keys", agent.body?.apiKey, { label: "agent" });
    expect(byKey.status).toBe(401);
    expect(list.isListed).not.toHaveBeenCalled();
    // The owner's own session meets the list.
    const bySession = await call(app, "POST", "/api-keys", token, { label: "agent" });
    expect(bySession.status).toBe(403);
    expect(bySession.body?.error).toMatchObject(REFUSED);
    expect(moved(before, counts())).toEqual(NOTHING);
  });
});
