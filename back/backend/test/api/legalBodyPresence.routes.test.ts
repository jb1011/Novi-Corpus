/**
 * The presence check's two routes, `POST /legal-body-orders/:id/presence` and
 * `GET /legal-body-orders/:id/presence/:checkId`, mounted as a deployment mounts them: behind the
 * session protection of the order doors, their answers and refusals as the app renders them, and
 * the composition root's wiring. The doors' own rules are tested in
 * test/legalBody/grantPresenceDoors.test.ts.
 *
 * The database is real (in memory). Every key is one of anvil's published test accounts, and every
 * session id, link and answer of World made up, in World's shapes.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import type { GrantPresenceWorld, PresenceOutcome } from "../../src/legalBody/grantPresence";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteGuardianWorldSessionRepository } from "../../src/persistence/guardianWorldSessionRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  JWT_SECRET,
  type Json,
  type LegalBodyStores,
  answerOf,
  call,
  customerCompany,
  grantSafetyDepsOf,
  legalBodyOrderDeps,
  noChain,
  openLegalBodyStores,
  sessionOf,
} from "../helpers/legalBodyFixtures";

const guardian = ANVIL_ACCOUNT_2;
const waived = ANVIL_ACCOUNT_4;
const SESSION_ID = `session_${"7c".repeat(64)}`;
const CONNECTOR = "https://world.org/verify?t=wld&i=made-up";

const presencePath = (id: string) => `/legal-body-orders/${id}/presence`;
const statusPath = (id: string, checkId: string) => `/legal-body-orders/${id}/presence/${checkId}`;

let nowMs: number;
let db: Database.Database;
let s: LegalBodyStores;
let lines: string[];

beforeEach(() => {
  nowMs = Math.floor(Date.now() / 1000) * 1000;
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  recordHuman(s.store, guardian.address, "3001", nowMs);
  recordHuman(s.store, waived.address, "3003", nowMs, "waiver");
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** World behind its two seams: one request, answered by hand; every settling a pass. */
function fakeWorld() {
  let answer: (v: PresenceOutcome) => void = () => {};
  const world: GrantPresenceWorld = {
    open: async () => ({
      connectorURI: CONNECTOR,
      completion: new Promise<PresenceOutcome>((resolve) => {
        answer = resolve;
      }),
    }),
    settle: async () => ({
      passed: true,
      sessionNullifier: "4242424242424242424242424242424242424242",
      credential: "proof_of_human",
      worldEnvironment: "staging",
    }),
  };
  return { world, answer: (v: PresenceOutcome) => answer(v) };
}

/** The doors of a test deployment on the Charter pair, on this test's clock, World behind
 *  `world`. */
function orderDeps(world?: GrantPresenceWorld): LegalBodyOrderDeps {
  return legalBodyOrderDeps(s, {
    chain: noChain,
    texts: CHARTER_LEGAL_TEXTS,
    maxOpenPerTenant: 10,
    grantSafety: grantSafetyDepsOf(db, undefined, false, world),
    now: () => nowMs,
  });
}

function makeApp(legalBodyOrders: LegalBodyOrderDeps) {
  const requests = new SqliteFormationRepository(db);
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    chainId: CHAIN_ID,
    repo: new SqliteEntityRepository(db),
    companies: s.companies,
    docStore: s.docStore,
    formationSteps: (id: string) => requests.stepsOf(id),
    customerFacts: {
      declarations: s.declarations,
      checks: s.checks,
      hasLinkedLegalBody: (companyId) => s.repo.hasLinkedForCompany(companyId),
    },
    legalBodyOrders,
    apiKeys: new SqliteApiKeyStore(db),
    passkeys: new SqlitePasskeyStore(db),
    jobs: new SqliteJobRepository(db),
    runner: {} as never,
    platformManagerAddress: "0x000000000000000000000000000000000000000A",
    walletProviderDefault: "turnkey",
    circleCustodyAvailable: false,
    turnkeyCustodyAvailable: true,
  };
  return buildApiApp(deps as ApiDeps);
}

/** A draft of the guardian with grant `A`, and its World ID session. */
function enrolledDraft(): LegalBodyRecord {
  new SqliteGuardianWorldSessionRepository(db).record({
    nullifier: "3001",
    action: ACTION,
    tenantId: guardian.address,
    sessionId: SESSION_ID,
    environment: "staging",
    createdAt: Math.floor(nowMs / 1000),
  });
  const companyId = customerCompany(s, guardian.address, {
    filingNumber: "TEST-0001",
    wordingVersion: "2026-11-draft-3",
  });
  const id = createOrder(orderDeps(), guardian.address, {
    companyId,
    grant: structuredClone(A),
  }).id;
  return s.repo.findById(id) as LegalBodyRecord;
}

const expectRefusal = (res: { status: number; body: Json }, code: string, status: number) => {
  expect(res.status, code).toBe(status);
  expect(res.body).toEqual({ error: { code, message: LEGAL_BODY_SENTENCES[code] } });
};

describe("the presence routes", () => {
  test("open a check and read it: 200 with the check, World's link and its end; then pending, then passed once World answered", async () => {
    const fake = fakeWorld();
    const app = makeApp(orderDeps(fake.world));
    const row = enrolledDraft();
    const token = await sessionOf(guardian);

    // No body at all: a screen that shows no notice posts none.
    const opened = await answerOf(await call(app, "POST", presencePath(row.legalBodyId), token));
    expect(opened.status).toBe(200);
    const nowSec = Math.floor(nowMs / 1000);
    expect(opened.body).toEqual({
      checkId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      connectorURI: CONNECTOR,
      expiresAt: nowSec + 300,
    });
    // A second press, with a body: the same check.
    const again = await answerOf(await call(app, "POST", presencePath(row.legalBodyId), token, {}));
    expect(again.body).toEqual(opened.body);

    const path = statusPath(row.legalBodyId, opened.body.checkId);
    const pending = await answerOf(await call(app, "GET", path, token));
    expect(pending.status).toBe(200);
    expect(pending.body).toEqual({
      status: "pending",
      code: null,
      message: null,
      passedAt: null,
      validUntil: null,
    });

    fake.answer({ success: true, result: { proof: "an-answer-of-world" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const passed = await answerOf(await call(app, "GET", path, token));
    expect(passed.body).toEqual({
      status: "passed",
      code: null,
      message: null,
      passedAt: nowSec,
      validUntil: nowSec + 900,
    });
    // Neither the session id nor World's answer is served or written to a line.
    for (const text of [opened.text, again.text, pending.text, passed.text, ...lines]) {
      expect(text).not.toContain(SESSION_ID);
      expect(text).not.toContain("an-answer-of-world");
    }
    expect(lines.some((l) => l.includes("grant_presence_opened"))).toBe(true);
    expect(lines.some((l) => l.includes("grant_presence_settled"))).toBe(true);
  });

  test("refusals are rendered with their code and sentence; no session is 401, a waiver 403, a body over the limit 413", async () => {
    const app = makeApp(orderDeps());
    const row = enrolledDraft();
    const token = await sessionOf(guardian);
    const path = presencePath(row.legalBodyId);

    // No opener wired on this deployment: World cannot be reached.
    expectRefusal(
      await answerOf(await call(app, "POST", path, token, {})),
      "presence_unavailable",
      503,
    );
    expectRefusal(
      await answerOf(await call(app, "GET", statusPath(row.legalBodyId, randomUUID()), token)),
      "not_found",
      404,
    );
    expectRefusal(
      await answerOf(
        await call(app, "POST", path, token, { guardianNoticeVersion: "x".repeat(9000) }),
      ),
      "payload_too_large",
      413,
    );
    const waiver = await answerOf(await call(app, "POST", path, await sessionOf(waived), {}));
    expect(waiver.status).toBe(403);
    expect(waiver.body.error.code).toBe("waiver_not_accepted");
    expect((await call(app, "POST", path, undefined, {})).status).toBe(401);
    expect((await call(app, "GET", statusPath(row.legalBodyId, "c"), undefined)).status).toBe(401);
  });

  test("main.ts starts the presence check's deps beside the notice's, over the one database, failing the last process's pending checks, with no World wired yet", () => {
    const main = readFileSync(
      join(import.meta.dirname, "..", "..", "src", "api", "main.ts"),
      "utf8",
    );
    const ordersAt = main.indexOf("const legalBodyOrders =");
    const safetyAt = main.indexOf("grantSafety: {", ordersAt);
    const presenceAt = main.indexOf("presence: startGrantPresence(", safetyAt);
    expect(safetyAt).toBeGreaterThan(ordersAt);
    expect(presenceAt).toBeGreaterThan(safetyAt);
    // The call, from its name to its closing parenthesis: the stores, then no World.
    const presence = main.slice(presenceAt, main.indexOf("\n            ),", presenceAt));
    expect(presence).toContain("sessions: new SqliteGuardianWorldSessionRepository(db),");
    expect(presence).toContain("checks: new SqliteGrantPresenceCheckRepository(db),");
    expect(presence).toMatch(/\},\s*undefined,$/);
    expect(main.match(/startGrantPresence\(/g)).toHaveLength(1);
  });
});
