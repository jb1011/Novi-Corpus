/**
 * The presence check's two routes, `POST /legal-body-orders/:id/presence` and
 * `GET /legal-body-orders/:id/presence/:checkId`, mounted as a deployment mounts them: behind the
 * session protection of the order doors, their answers and refusals as the app renders them, and
 * the composition root's wiring; an account Novi Corpus admits without World ID is answered with no
 * link, World not wired. The doors' own rules are tested in
 * test/legalBody/grantPresenceDoors.test.ts. Then the two adoption doors and the grant-safety view
 * where the check is required, as the app renders them; their rules are tested in
 * test/legalBody/grantPresenceAdoption.test.ts.
 *
 * The database is real (in memory). Every key is one of anvil's published test accounts, and every
 * session id, link and answer of World made up, in World's shapes.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { SqliteEmailOutbox } from "../../src/email/outbox";
import { ConsoleEmailSender } from "../../src/email/sender";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import type { GrantPresenceWorld, PresenceOutcome } from "../../src/legalBody/grantPresence";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteGuardianWorldSessionRepository } from "../../src/persistence/guardianWorldSessionRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_4,
  ANVIL_ACCOUNT_5,
  CHAIN_ID,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  JWT_SECRET,
  type Json,
  type LegalBodyStores,
  admitWithoutWorldId,
  answerOf,
  asChainPort,
  call,
  customerCompany,
  fakeLinkChainMembers,
  grantSafetyDepsOf,
  headFollowing,
  legalBodyOrderDeps,
  noChain,
  openLegalBodyStores,
  passPresenceCheck,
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

/** The account of each signer, opened by its sign-in before each test (`signInAs`). */
let guardianAccount: AccountId;
let waivedAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: { address: Address }) => (await signInAs(sessionDepsOf(db), who)).token;

beforeEach(async () => {
  nowMs = Math.floor(Date.now() / 1000) * 1000;
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  guardianAccount = (await signInAs(sessionDepsOf(db), guardian)).accountId;
  waivedAccount = (await signInAs(sessionDepsOf(db), waived)).accountId;
  recordHuman(s.store, guardianAccount, "3001", nowMs);
  recordHuman(s.store, waivedAccount, "3003", nowMs, "waiver");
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
    ...sessionDepsOf(db),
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
    tenantId: guardianAccount,
    sessionId: SESSION_ID,
    environment: "staging",
    createdAt: Math.floor(nowMs / 1000),
  });
  const companyId = customerCompany(s, guardianAccount, {
    filingNumber: "TEST-0001",
    wordingVersion: "2026-11-draft-3",
  });
  const id = createOrder(
    orderDeps(),
    { accountId: guardianAccount, wallet: guardian.address },
    {
      companyId,
      grant: structuredClone(A),
    },
  ).id;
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
    const token = await tokenOf(guardian);

    // No body at all: a screen that shows no notice posts none.
    const opened = await answerOf(await call(app, "POST", presencePath(row.legalBodyId), token));
    expect(opened.status).toBe(200);
    const nowSec = Math.floor(nowMs / 1000);
    expect(opened.body).toEqual({
      checkId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      connectorURI: CONNECTOR,
      expiresAt: nowSec + 300,
      admitted: false,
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

  test("an account Novi Corpus admits without World ID, World not wired: 200 with the check, no link, admitted; it reads passed at once", async () => {
    const admitted = ANVIL_ACCOUNT_5;
    const { token, accountId } = await signInAs(sessionDepsOf(db), admitted);
    admitWithoutWorldId(s, admitted.address, nowMs);
    const app = makeApp(orderDeps());
    const companyId = customerCompany(s, accountId, {
      filingNumber: "TEST-0002",
      wordingVersion: "2026-11-draft-3",
    });
    const row = createOrder(
      orderDeps(),
      { accountId, wallet: admitted.address },
      {
        companyId,
        grant: structuredClone(A),
      },
    );

    const opened = await answerOf(await call(app, "POST", presencePath(row.id), token));
    expect(opened.status).toBe(200);
    const nowSec = Math.floor(nowMs / 1000);
    expect(opened.body).toEqual({
      checkId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      connectorURI: null,
      expiresAt: nowSec + 300,
      admitted: true,
    });
    const passed = await answerOf(
      await call(app, "GET", statusPath(row.id, opened.body.checkId), token),
    );
    expect(passed.body).toEqual({
      status: "passed",
      code: null,
      message: null,
      passedAt: nowSec,
      validUntil: nowSec + 900,
    });
    expect(lines.some((l) => l.includes("grant_presence_skipped"))).toBe(true);
    expect(lines.some((l) => l.includes("grant_presence_opened"))).toBe(false);
  });

  test("refusals are rendered with their code and sentence; no session is 401, a waiver 403, a body over the limit 413", async () => {
    const app = makeApp(orderDeps());
    const row = enrolledDraft();
    const token = await tokenOf(guardian);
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
    const waiver = await answerOf(await call(app, "POST", path, await tokenOf(waived), {}));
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

describe("the adoption doors and their view, where the presence check is required", () => {
  const ADDRESS = "guardian.one@example.test";
  const messagePath = (id: string) => `/legal-body-orders/${id}/adoption-message`;
  const adoptionPath = (id: string) => `/legal-body-orders/${id}/adoption`;
  const safetyPath = (id: string) => `/legal-body-orders/${id}/grant-safety`;
  const seconds = () => Math.floor(nowMs / 1000);
  /** The agent every adoption here is for: the one the fake registry knows. */
  const AGENT_ID = "42";

  /** The doors of a test deployment with LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX, which requires both
   *  steps, with an email system over `outbox` and World behind `world`, on a fake chain whose
   *  head follows this test's clock. */
  const requiredDeps = (outbox: SqliteEmailOutbox, world?: GrantPresenceWorld) => {
    const chain = fakeLinkChainMembers();
    chain.head.mockImplementation(headFollowing(() => nowMs));
    return legalBodyOrderDeps(s, {
      chain: asChainPort(chain),
      texts: CHARTER_LEGAL_TEXTS,
      maxOpenPerTenant: 10,
      grantSafety: grantSafetyDepsOf(db, outbox, true, world),
      now: () => nowMs,
    });
  };

  /** Both adoption doors' answers, with their Retry-After: the acting door with a body of the
   *  right shape, since these refusals come before the signature is read. */
  async function bothDoors(app: ReturnType<typeof makeApp>, id: string, token: string) {
    const answers = [];
    for (const res of [
      await call(app, "POST", messagePath(id), token, {}),
      await call(app, "POST", adoptionPath(id), token, {
        issuedAt: String(seconds()),
        signature: `0x${"11".repeat(65)}`,
      }),
    ])
      answers.push({ retryAfter: res.headers.get("retry-after"), ...(await answerOf(res)) });
    return answers;
  }

  test("presence_required at both doors with no Retry-After; the check opened and passed through its own doors; then the notice, the adoption, and the view at each step", async () => {
    const outbox = new SqliteEmailOutbox(db, { now: () => nowMs });
    const fake = fakeWorld();
    const app = makeApp(requiredDeps(outbox, fake.world));
    const row = enrolledDraft();
    const id = row.legalBodyId;
    new SqliteGuardianEmailRepository(db).record(guardianAccount, ADDRESS, seconds());
    const token = await tokenOf(guardian);
    const texts: string[] = [];
    const viewOf = async () => {
      const read = await answerOf(await call(app, "GET", safetyPath(id), token));
      expect(read.status).toBe(200);
      texts.push(read.text);
      return read.body;
    };
    const presence = (over: object) => ({
      required: true,
      enrolled: true,
      status: "none",
      passedAt: null,
      validUntil: null,
      ...over,
    });

    for (const res of await bothDoors(app, id, token)) {
      expectRefusal(res, "presence_required", 409);
      expect(res.retryAfter).toBeNull();
    }
    expect(await viewOf()).toMatchObject({ presence: presence({}), ready: false });

    // The check, through its own two doors: the request queues the notice and opens the check.
    const opened = await answerOf(await call(app, "POST", presencePath(id), token, {}));
    expect(opened.status).toBe(200);
    expect(await viewOf()).toMatchObject({
      presence: presence({ status: "pending" }),
      notice: { status: "queued" },
      ready: false,
    });
    fake.answer({ success: true, result: { proof: "an-answer-of-world" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const status = await answerOf(
      await call(app, "GET", statusPath(id, opened.body.checkId), token),
    );
    expect(status.body.status).toBe("passed");
    const passed = presence({
      status: "passed",
      passedAt: seconds(),
      validUntil: seconds() + 900,
    });
    expect(await viewOf()).toMatchObject({ presence: passed, ready: false });
    // The check passed, the notice on its way: the doors wait for it.
    for (const res of await bothDoors(app, id, token)) {
      expectRefusal(res, "grant_notice_pending", 409);
      expect(res.retryAfter).toBe("5");
    }

    nowMs += 2_000;
    await outbox.deliverDue(new ConsoleEmailSender(), nowMs);
    expect(await viewOf()).toMatchObject({
      presence: passed,
      notice: { status: "sent" },
      ready: true,
    });
    nowMs += 1_000;
    const served = await answerOf(
      await call(app, "POST", messagePath(id), token, { agentId: AGENT_ID }),
    );
    expect(served.status).toBe(200);
    const signature = (await guardian.signTypedData(served.body.typedData)) as Hex;
    const adopted = await answerOf(
      await call(app, "POST", adoptionPath(id), token, {
        agentId: AGENT_ID,
        issuedAt: served.body.issuedAt,
        signature,
      }),
    );
    expect(adopted).toMatchObject({ status: 200, body: { adoptedAt: seconds() } });
    expect(await viewOf()).toMatchObject({ presence: { ...passed, status: "used" }, ready: true });

    // Neither the session id nor World's answer is served or written to a line.
    for (const text of [...texts, opened.text, status.text, served.text, ...lines]) {
      expect(text).not.toContain(SESSION_ID);
      expect(text).not.toContain("an-answer-of-world");
      expect(text).not.toContain(ADDRESS);
    }
  });

  test("presence_expired at both doors 901 seconds after the pass, with no Retry-After; the view reads expired", async () => {
    const outbox = new SqliteEmailOutbox(db, { now: () => nowMs });
    const deps = requiredDeps(outbox);
    const app = makeApp(deps);
    const row = enrolledDraft();
    new SqliteGuardianEmailRepository(db).record(guardianAccount, ADDRESS, seconds());
    const token = await tokenOf(guardian);
    const check = passPresenceCheck(deps, row, seconds());
    nowMs += 901_000;
    for (const res of await bothDoors(app, row.legalBodyId, token)) {
      expectRefusal(res, "presence_expired", 409);
      expect(res.retryAfter).toBeNull();
    }
    const read = await answerOf(await call(app, "GET", safetyPath(row.legalBodyId), token));
    expect(read.body).toMatchObject({
      presence: {
        required: true,
        status: "expired",
        passedAt: check.passedAt,
        validUntil: (check.passedAt as number) + 900,
      },
      ready: false,
    });
  });
});
