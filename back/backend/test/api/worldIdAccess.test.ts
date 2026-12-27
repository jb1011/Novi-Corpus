/**
 * The access list before World ID. Where the list is required, an account that is not on it is
 * answered `access_by_invitation`, 403, with the table's sentence, by the four routes that start a
 * verification (`POST /world-id/request`, `GET /world-id/context`, `POST /world-id/verify` and
 * `POST /world-id/waiver`), before World is asked and before anything is stored. The status of a
 * request and the state (`GET /world-id/me`) are read as before, and `/world-id/me` says, on every
 * answer and whether or not a legal-body door is mounted, whether the list is required here and
 * whether the account is on it. Where the list is not required, no route reads it.
 *
 * The two attestation routes (`GET /world-id/attest/context`, `POST /world-id/attest/verify`) are
 * not gated, on purpose: they add to a World ID already on record, and an account with none is
 * answered `guardian_not_verified` with nothing stored.
 *
 * World's three calls (the bridge's request, the proof's verification and the attestation's) are
 * stand-ins that answer at once; the database is real (in memory). Every account is an invented
 * address.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type AccessDeps, accessDepsOf } from "../../src/access/access";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import type { WorldIdDeps } from "../../src/api/routes/worldId";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { listedOnly } from "../helpers/accessFixtures";
import { sessionDepsOf, signInAs, signedInAccountOf } from "../helpers/accounts";
import { recordHuman, worldFor } from "../helpers/customerCompanyFixtures";
import { DeletableMemoryDocumentStore } from "../helpers/deletableDocumentStore";
import {
  type Json,
  type LegalBodyStores,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

/** World's three calls, as stand-ins: each test reads whether they were made. */
const world = vi.hoisted(() => ({ start: vi.fn(), verify: vi.fn(), attest: vi.fn() }));
vi.mock("../../src/adapters/worldid/guardianGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/adapters/worldid/guardianGate")>()),
  startGuardianVerification: world.start,
  verifyProof: world.verify,
  verifyAttestation: world.attest,
}));

const JWT_SECRET = "test-jwt-secret-that-is-long-enough-to-be-plausible";
/** 7 December 2026, 12:00 UTC. */
const T0 = Date.UTC(2026, 11, 7, 12);
/** The wallets that sign in, EIP-55 checksummed; each one's rows are under its account. */
const LISTED = getAddress("0x00000000000000000000000000000000000000a1");
const LISTED_TOO = getAddress("0x00000000000000000000000000000000000000a2");
const UNLISTED = getAddress("0x00000000000000000000000000000000000000b1");
/** An unlisted account that verified before the list was on. */
const UNLISTED_VERIFIED = getAddress("0x00000000000000000000000000000000000000b2");
/** An account that verified while it was on the list, then was taken off it. */
const TAKEN_OFF = getAddress("0x00000000000000000000000000000000000000b3");

const REFUSED = {
  code: "access_by_invitation",
  message: LEGAL_BODY_SENTENCES.access_by_invitation,
};

let db: Database.Database;
let s: LegalBodyStores;
let worldDeps: WorldIdDeps;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  for (const wallet of [LISTED, LISTED_TOO, UNLISTED, UNLISTED_VERIFIED, TAKEN_OFF])
    await signInAs(sessionDepsOf(db), { address: wallet }, JWT_SECRET);
  s = openLegalBodyStores(db);
  worldDeps = worldFor(s.store);
  recordHuman(s.store, accountOf(UNLISTED_VERIFIED), "0xnullifier-unlisted-verified", T0);
  world.start.mockReset();
  world.start.mockImplementation(async (_cfg: unknown, tenantId: string) => ({
    requestId: `request-${tenantId.slice(-8)}`,
    connectorURI: "https://world.example/connect",
    // Never settles: the status route then answers pending.
    completion: new Promise(() => {}),
  }));
  world.verify.mockReset();
  world.verify.mockImplementation(async (_cfg: unknown, _proof: unknown, signal: string) => ({
    nullifier: `0xproof-${signal.slice(-8)}`,
    credential: "proof_of_human",
    issuerSchemaId: 1,
    environment: "production",
    expiresAtMin: null,
    raw: {},
  }));
  world.attest.mockReset();
  world.attest.mockImplementation(
    async (_cfg: unknown, _proof: unknown, minAge: number, signal: string) => ({
      nullifier: `0xattest-${signal.slice(-8)}`,
      credential: "passport",
      minAge,
      issuerSchemaId: 2,
      expiresAtMin: null,
      raw: {},
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** The account `wallet` signed in to. */
const accountOf = (wallet: Address) => signedInAccountOf(db, wallet);

/** The API with World ID and `access`, and the order door on production built with the same
 *  list when `door` is set. */
function makeApp(access: AccessDeps | undefined, door = false) {
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    repo: new SqliteEntityRepository(db),
    docStore: new DeletableMemoryDocumentStore(),
    worldId: worldDeps,
    access,
    legalBodyOrders: door
      ? legalBodyOrderDeps(s, { world: worldDeps, environment: "production", access })
      : undefined,
  };
  return buildApiApp(deps as ApiDeps);
}

/** One authenticated call, its status and JSON body. */
async function call(
  app: ReturnType<typeof makeApp>,
  method: "GET" | "POST",
  path: string,
  wallet: Address,
  body?: object,
): Promise<{ status: number; body: Json }> {
  const { token } = await signInAs(sessionDepsOf(db), { address: wallet }, JWT_SECRET);
  const res = await app.request(path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** A waiver code the operator issued, open for the next account that redeems it. */
function waiverCode(name: string): string {
  const code = `nvw_example_${name}`;
  s.store.createWaiver({
    codeHash: createHash("sha256").update(code).digest("hex"),
    note: "example",
    createdAt: T0,
  });
  return code;
}

/** The four routes that start a verification, each with a body that would get through. */
function starts(code: string): [method: "GET" | "POST", path: string, body?: object][] {
  return [
    ["POST", "/world-id/request"],
    ["GET", "/world-id/context"],
    ["POST", "/world-id/verify", { proof: { example: "proof" } }],
    ["POST", "/world-id/waiver", { code }],
  ];
}

const count = (sql: string, ...params: unknown[]): number =>
  (db.prepare(sql).get(...params) as { n: number }).n;

/** An `isListed` that fails the test if it is read. */
const unread = () =>
  vi.fn((_address: string): boolean => {
    throw new Error("the list was read");
  });

// ── /world-id/me ─────────────────────────────────────────────────────────────────────────────

describe("GET /world-id/me", () => {
  test("/world-id/me carries access { required: true, listed: false } for an unlisted account, { required: true, listed: true } for a listed one, and { required: false, listed: true } with no list wired, on an app with no legal-body door mounted too", async () => {
    recordHuman(s.store, accountOf(LISTED), "0xnullifier-listed", T0);
    const list = listedOnly([accountOf(LISTED), accountOf(LISTED_TOO)]);
    for (const door of [true, false]) {
      const on = makeApp(list, door);
      const off = makeApp(undefined, door);
      // Both answers of the route: an account with a World row, and one without.
      for (const [wallet, verified] of [
        [UNLISTED, false],
        [UNLISTED_VERIFIED, true],
        [LISTED, true],
        [LISTED_TOO, false],
      ] as const) {
        const label = `${wallet} door=${door}`;
        const listed = wallet === LISTED || wallet === LISTED_TOO;
        const read = await call(on, "GET", "/world-id/me", wallet);
        expect(read.status, label).toBe(200);
        expect(read.body.verified, label).toBe(verified);
        expect(read.body.access, label).toEqual({ required: true, listed });
        const without = await call(off, "GET", "/world-id/me", wallet);
        expect(without.status, label).toBe(200);
        expect(without.body.access, label).toEqual({ required: false, listed: true });
      }
    }
  });

  test("a list that is not required is not read, and reads listed", async () => {
    const off = { required: false, isListed: unread() };
    const read = await call(makeApp(off), "GET", "/world-id/me", UNLISTED);
    expect(read.body.access).toEqual({ required: false, listed: true });
    expect(off.isListed).not.toHaveBeenCalled();
  });
});

// ── the four routes that start a verification ────────────────────────────────────────────────

describe("the routes that start a verification", () => {
  test("an unlisted account is answered 403 access_by_invitation by POST /world-id/request, GET /world-id/context, POST /world-id/verify and POST /world-id/waiver, and the World store holds no request and no verification afterwards", async () => {
    const code = waiverCode("unlisted");
    const app = makeApp(listedOnly([accountOf(LISTED)]));
    for (const [method, path, body] of starts(code)) {
      const res = await call(app, method, path, UNLISTED, body);
      expect(res.status, path).toBe(403);
      expect(res.body.error, path).toMatchObject(REFUSED);
    }
    // World was never asked.
    expect(world.start).not.toHaveBeenCalled();
    expect(world.verify).not.toHaveBeenCalled();
    // Nothing of the account is stored: no request, no verification, the waiver still open.
    const unlisted = accountOf(UNLISTED);
    expect(count("SELECT COUNT(*) AS n FROM world_requests WHERE tenant_id = ?", unlisted)).toBe(0);
    expect(s.store.findByTenant(unlisted, worldDeps.cfg.action)).toBeUndefined();
    expect(
      count("SELECT COUNT(*) AS n FROM guardian_verifications WHERE tenant_id = ?", unlisted),
    ).toBe(0);
    expect(s.store.listWaivers()).toMatchObject([{ redeemedBy: null, redeemedAt: null }]);
  });

  test("a listed account passes the gate at each of the four", async () => {
    const app = makeApp(listedOnly([accountOf(LISTED), accountOf(LISTED_TOO)]));

    const requested = await call(app, "POST", "/world-id/request", LISTED);
    expect(requested.status).toBe(200);
    expect(requested.body.requestId).toBe(`request-${accountOf(LISTED).slice(-8)}`);
    expect(world.start).toHaveBeenCalledTimes(1);

    const context = await call(app, "GET", "/world-id/context", LISTED);
    expect(context.status).toBe(200);
    expect(context.body.signal).toBe(accountOf(LISTED));

    const verified = await call(app, "POST", "/world-id/verify", LISTED, { proof: { p: 1 } });
    expect(verified.status).toBe(200);
    expect(verified.body.status).toBe("verified");
    expect(s.store.findByTenant(accountOf(LISTED), worldDeps.cfg.action)?.credential).toBe(
      "proof_of_human",
    );

    // The waiver, by another listed account (a verified one is answered already_verified).
    const waived = await call(app, "POST", "/world-id/waiver", LISTED_TOO, {
      code: waiverCode("listed"),
    });
    expect(waived.status).toBe(200);
    expect(waived.body.credential).toBe("waiver");
  });

  test("with the list not required none of the four reads it", async () => {
    const off = { required: false, isListed: unread() };
    // An account the list does not hold starts, and another redeems the waiver (one verified is
    // answered already_verified).
    const cases = [
      ["not required", off, UNLISTED, getAddress("0x00000000000000000000000000000000000000c1")],
      ["not wired", undefined, LISTED, LISTED_TOO],
    ] as const;
    for (const [label, access, starter, waiving] of cases) {
      const app = makeApp(access);
      for (const [method, path, body] of starts(waiverCode(label.replace(" ", "-")))) {
        const wallet = path === "/world-id/waiver" ? waiving : starter;
        const res = await call(app, method, path, wallet, body);
        expect(res.status, `${path} ${label}`).toBe(200);
      }
    }
    expect(world.start).toHaveBeenCalledTimes(2);
    expect(world.verify).toHaveBeenCalledTimes(2);
    expect(off.isListed).not.toHaveBeenCalled();
  });

  test("GET /world-id/me and GET /world-id/status/:id are not gated", async () => {
    const isListed = vi.fn(listedOnly([accountOf(LISTED)]).isListed);
    const app = makeApp({ required: true, isListed });
    // A request the account made before it was removed from the list.
    s.store.createRequest({
      requestId: "request-before-removal",
      tenantId: accountOf(UNLISTED),
      action: worldDeps.cfg.action,
      createdAt: T0,
      expiresAt: T0 + 600_000,
    });
    const status = await call(app, "GET", "/world-id/status/request-before-removal", UNLISTED);
    expect(status.status).toBe(200);
    expect(status.body.status).toBe("pending");
    expect(isListed).not.toHaveBeenCalled();

    const me = await call(app, "GET", "/world-id/me", UNLISTED);
    expect(me.status).toBe(200);
    expect(me.body.access).toEqual({ required: true, listed: false });
  });
});

// ── the attestation routes: not gated, on purpose ────────────────────────────────────────────

describe("the attestation routes", () => {
  test("GET /world-id/attest/context and POST /world-id/attest/verify do not read the list: with the list on, an account with no World ID row is answered 403 guardian_not_verified at both and nothing is stored; one verified before it was taken off the list still attests", async () => {
    worldDeps = { ...worldDeps, cfg: { ...worldDeps.cfg, attestAction: "attest-example" } };
    // The list itself, so an account can be put on it and taken off it, read as the API reads it:
    // through the wallets of the account.
    const list = new SqliteAccessListRepository(db);
    const gate = accessDepsOf(true, list, new SqliteAccountRepository(db));
    const isListed = vi.fn((accountId: string) => gate.isListed(accountId));
    const app = makeApp({ required: true, isListed });
    const attestations = (wallet: Address) =>
      count(
        "SELECT COUNT(*) AS n FROM guardian_attestations WHERE tenant_id = ?",
        accountOf(wallet),
      );

    // No World ID row: refused at both, before World is asked.
    const context = await call(app, "GET", "/world-id/attest/context", UNLISTED);
    const verify = await call(app, "POST", "/world-id/attest/verify", UNLISTED, {
      proof: { example: "proof" },
    });
    for (const res of [context, verify]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: "guardian_not_verified" });
    }
    expect(world.attest).not.toHaveBeenCalled();
    expect(attestations(UNLISTED)).toBe(0);
    expect(isListed).not.toHaveBeenCalled();

    // Verified while on the list, then taken off it.
    list.add({ address: TAKEN_OFF, label: "pilot-b", at: T0, operator: "op-a", osUser: "deploy" });
    const verified = await call(app, "POST", "/world-id/verify", TAKEN_OFF, { proof: { p: 1 } });
    expect(verified.status).toBe(200);
    expect(verified.body.status).toBe("verified");
    list.remove({
      address: TAKEN_OFF,
      reason: "pilot ended",
      at: T0 + 60_000,
      operator: "op-a",
      osUser: "deploy",
    });
    expect(list.isListed(TAKEN_OFF)).toBe(false);
    expect(s.store.findByTenant(accountOf(TAKEN_OFF), worldDeps.cfg.action)).toBeDefined();
    isListed.mockClear();

    // A World ID already on record, the account not on the list: it adds to what exists.
    const kept = await call(app, "GET", "/world-id/attest/context", TAKEN_OFF);
    expect(kept.status).toBe(200);
    expect(kept.body.signal).toBe(accountOf(TAKEN_OFF));
    const attested = await call(app, "POST", "/world-id/attest/verify", TAKEN_OFF, {
      proof: { example: "proof" },
    });
    expect(attested.status).toBe(200);
    expect(attested.body.status).toBe("attested");
    expect(attestations(TAKEN_OFF)).toBe(1);

    expect(isListed).not.toHaveBeenCalled();
  });
});
