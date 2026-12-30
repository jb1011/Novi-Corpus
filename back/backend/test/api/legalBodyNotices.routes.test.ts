/**
 * The link in a notice to the Guardian's recorded email address, on REST: the three public doors
 * the page `/legal-body/notice` calls with the token it reads after the link's `#`.
 *
 *  - `POST /legal-body-notices/read` with `{ token }`;
 *  - `POST /legal-body-notices/cancel` with `{ token }`;
 *  - `POST /legal-body-notices/report` with `{ token }`.
 *
 * No session: the token is the one credential. One 404 for every token that names no working
 * link, a budget of their own by caller address, and every answer `no-store`. The states, the
 * cancel and the report are `test/legalBody/grantNoticeLink.test.ts`'s; here, what the doors add,
 * and that the order doors then see a cancelled draft as closed.
 *
 * The database is real (in memory); the chain is a fake the link door reads. Every token is made in
 * the test. Every name, company and filing number is an invention, and every key is one of anvil's
 * published test accounts.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import type { Address } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import type { GrantNoticeDoorDeps } from "../../src/api/routes/legalBodyNotices";
import { bucketsByKey } from "../../src/api/routes/legalBodyOrders";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import {
  GRANT_NOTICE_LINK_SECONDS,
  type GrantNoticeLinkKind,
  SqliteGrantNoticeLinkRepository,
} from "../../src/persistence/grantNoticeLinkRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, CHAIN_ID, recordHuman } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  JWT_SECRET,
  type LegalBodyStores,
  adoptFor,
  answerOf,
  asChainPort,
  call,
  customerCompany,
  fakeLinkChainMembers,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";

/** anvil's published account #2: a test key, never a real wallet. A verified human. */
const guardian = ANVIL_ACCOUNT_2;

const READ = "/legal-body-notices/read";
const CANCEL = "/legal-body-notices/cancel";
const REPORT = "/legal-body-notices/report";
const orderPath = (id: string) => `/legal-body-orders/${id}`;

let nowMs: number;
const nowSec = () => Math.floor(nowMs / 1000);
let db: Database.Database;
let s: LegalBodyStores;
let links: SqliteGrantNoticeLinkRepository;
let lines: string[];
let made = 0;

/** The account of each signer, opened by its sign-in before each test (`signInAs`). */
let guardianAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: { address: Address }) => (await signInAs(sessionDepsOf(db), who)).token;

beforeEach(async () => {
  nowMs = Date.now();
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  links = new SqliteGrantNoticeLinkRepository(db);
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  guardianAccount = (await signInAs(sessionDepsOf(db), guardian)).accountId;
  recordHuman(s.store, guardianAccount, "notice-doors-guardian", Date.now());
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** The order doors of a sandbox deployment on the Charter pair, on this test's clock, over a fake
 *  chain the link door reads. */
const orderDeps = (): LegalBodyOrderDeps =>
  legalBodyOrderDeps(s, {
    texts: CHARTER_LEGAL_TEXTS,
    chain: asChainPort(fakeLinkChainMembers()),
    now: () => nowMs,
  });

/** The API with the order doors and the link's three doors over the same deps, the doors' budget
 *  room enough unless `callerBucket` is given; with no link doors when `notices` is false. */
function makeApp(
  o: { callerBucket?: GrantNoticeDoorDeps["callerBucket"]; notices?: boolean } = {},
) {
  const orders = orderDeps();
  const requests = new SqliteFormationRepository(db);
  const deps: Partial<ApiDeps> = {
    webOrigin: "https://www.example.com",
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
    legalBodyOrders: orders,
    legalBodyNotices:
      o.notices === false
        ? undefined
        : { orders, links, callerBucket: o.callerBucket ?? bucketsByKey(1_000, 1_000) },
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
type App = ReturnType<typeof makeApp>;

/** A draft of the Guardian on the Charter with grant A. */
function draft(): LegalBodyRecord {
  made += 1;
  const companyId = customerCompany(s, guardianAccount, {
    filingNumber: `TEST-R${String(made).padStart(4, "0")}`,
    wordingVersion: CHARTER_LEGAL_TEXTS.declaration.version,
  });
  const view = createOrder(
    orderDeps(),
    { accountId: guardianAccount, wallet: guardian.address },
    {
      companyId,
      grant: structuredClone(A),
    },
  );
  const row = s.repo.findById(view.id);
  if (row === undefined) throw new Error("the draft is not stored");
  return row;
}

function token(
  row: LegalBodyRecord,
  kind: GrantNoticeLinkKind = "signature",
  at: number = nowSec(),
): string {
  return links.mint({ legalBodyId: row.legalBodyId, kind, grantNumber: 1, grantVersion: 1, at })
    .token;
}

/** A POST to a link door from `caller` (an `X-Forwarded-For` value; none unless given), with no
 *  session, the body as given (a string as it is, anything else as JSON, none when undefined). */
async function post(app: App, path: string, body?: unknown, caller?: string) {
  const res = await app.request(path, {
    method: "POST",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(caller === undefined ? {} : { "x-forwarded-for": caller }),
    },
    body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
  });
  return { ...(await answerOf(res)), cacheControl: res.headers.get("cache-control") };
}

const NOT_FOUND = {
  error: {
    code: "notice_not_found",
    message: "This link is not valid, or it is more than 30 days old.",
  },
};

describe("the three doors, without a session", () => {
  test("read answers the notice; every answer is no-store, and none holds the token or the order's id", async () => {
    const app = makeApp();
    const row = draft();
    const t = token(row);
    const read = await post(app, READ, { token: t });
    expect(read.status).toBe(200);
    expect(read.cacheControl).toBe("no-store");
    expect(read.body).toMatchObject({
      kind: "signature",
      state: "waiting",
      company: "Example Holdings LLC",
      can: { cancel: true, report: true },
    });
    expect(Object.keys(read.body)).toEqual([
      "kind",
      "state",
      "company",
      "grant",
      "askedAt",
      "changedAt",
      "can",
      "cancelledAt",
      "reportedAt",
      "expiresAt",
    ]);
    expect(Object.keys(read.body.grant)).toEqual([
      "number",
      "version",
      "digest",
      "scheduleA",
      "revokedAt",
    ]);
    for (const answer of [read, await post(app, READ, { token: "x" })]) {
      expect(answer.cacheControl).toBe("no-store");
      expect(answer.text).not.toContain(t);
      expect(answer.text).not.toContain(row.legalBodyId);
      expect(answer.text.toLowerCase()).not.toContain(guardian.address.toLowerCase());
    }
  });

  test("cancel in adopted abandons the draft; a second cancel answers the first; then the link door and both adoption doors refuse the order as closed", async () => {
    const app = makeApp();
    const session = await tokenOf(guardian);
    const row = draft();
    adoptFor(s, row, nowMs);
    // Before the cancel, the link door serves the draft's message.
    const before = await answerOf(
      await call(app, "POST", `${orderPath(row.legalBodyId)}/link-message`, session, {
        agentId: "42",
      }),
    );
    expect(before.status).toBe(200);

    const t = token(row);
    const cancelled = await post(app, CANCEL, { token: t });
    expect(cancelled.status).toBe(200);
    expect(cancelled.cacheControl).toBe("no-store");
    expect(cancelled.body).toEqual({ state: "cancelled", cancelledAt: nowSec() });
    nowMs += 30_000;
    expect((await post(app, CANCEL, { token: t })).body).toEqual(cancelled.body);

    const order = await answerOf(await call(app, "GET", orderPath(row.legalBodyId), session));
    expect(order.body.state).toBe("abandoned");
    // The Guardian's own view says why: cancelled from the link, not by their own abandon.
    expect(order.body.abandonReason).toBe("guardian_notice_link");
    for (const [path, body] of [
      [`${orderPath(row.legalBodyId)}/link-message`, { agentId: "42" }],
      [`${orderPath(row.legalBodyId)}/adoption-message`, undefined],
      [`${orderPath(row.legalBodyId)}/adoption`, { issuedAt: String(nowSec()), signature: "0x01" }],
    ] as const) {
      const refused = await answerOf(await call(app, "POST", path, session, body));
      expect(refused.status, path).toBe(409);
      expect(refused.body.error.code, path).toBe("order_closed");
    }
    expect((await post(app, READ, { token: t })).body).toMatchObject({
      state: "cancelled",
      can: { cancel: false, report: true },
    });
  });

  test("cancel once the legal body is created: 409 notice_cannot_cancel, with the state", async () => {
    const app = makeApp();
    const body = potBody(s, {
      tenant: guardian.address,
      account: guardianAccount,
      grant: structuredClone(A),
      nowMs,
    });
    const refused = await post(app, CANCEL, { token: token(body) });
    expect(refused.status).toBe(409);
    expect(refused.cacheControl).toBe("no-store");
    expect(refused.body).toEqual({
      error: {
        code: "notice_cannot_cancel",
        message: LEGAL_BODY_SENTENCES.notice_cannot_cancel,
        details: { state: "created" },
      },
    });
    expect(s.repo.findById(body.legalBodyId)?.bindingState).toBe("linked");
  });

  test("report answers its time, once, and its line reaches the journal", async () => {
    const app = makeApp();
    const row = draft();
    const t = token(row);
    const reported = await post(app, REPORT, { token: t });
    expect(reported.status).toBe(200);
    expect(reported.cacheControl).toBe("no-store");
    expect(reported.body).toEqual({ reportedAt: nowSec() });
    nowMs += 30_000;
    expect((await post(app, REPORT, { token: t })).body).toEqual(reported.body);
    const disputed = lines.filter((l) => l.includes('"opslog":"grant_notice_disputed"'));
    expect(disputed).toHaveLength(1);
    expect(JSON.parse(disputed[0] as string)).toMatchObject({
      severity: "CRITICAL",
      kind: "signature",
      code: "waiting",
      publicId: row.publicId,
    });
  });

  test("a session changes nothing: the same answers with a bearer and without", async () => {
    const app = makeApp();
    const t = token(draft());
    const withSession = await answerOf(
      await call(app, "POST", READ, await tokenOf(guardian), { token: t }),
    );
    const without = await post(app, READ, { token: t });
    expect(withSession.status).toBe(200);
    expect(withSession.body).toEqual(without.body);
  });
});

describe("one 404 for every token that names no working link", () => {
  test("unknown, malformed, 31 days old, no token, a body that is not JSON, no body: the same answer at each door", async () => {
    const app = makeApp();
    const row = draft();
    const live = token(row);
    const old = token(row, "signature", nowSec() - 31 * 86_400);
    const bodies: unknown[] = [
      { token: randomBytes(32).toString("base64url") },
      { token: old },
      { token: live.slice(1) },
      { token: `${live}=` },
      { token: 42 },
      { token: null },
      {},
      { t: live },
      [live],
      "null",
      `{"token": "${live}"`,
      "not json",
      undefined,
    ];
    let first: string | undefined;
    for (const path of [READ, CANCEL, REPORT])
      for (const body of bodies) {
        const answer = await post(app, path, body);
        expect(answer.status, `${path} ${JSON.stringify(body)}`).toBe(404);
        expect(answer.body).toEqual(NOT_FOUND);
        expect(answer.cacheControl).toBe("no-store");
        first ??= answer.text;
        expect(answer.text).toBe(first);
      }
    // The doors read the body only: a token in the address is not read.
    expect((await post(app, `${READ}?token=${live}`)).status).toBe(404);
    expect(s.repo.findById(row.legalBodyId)?.bindingState).toBe("draft");
    expect(links.findByToken(live)).toMatchObject({ cancelledAt: null, reportedAt: null });
    expect(links.findByToken(old)).toMatchObject({ cancelledAt: null, reportedAt: null });
    // The live one still works, and a link of 30 days less one second.
    expect((await post(app, READ, { token: live })).status).toBe(200);
    const lastSecond = token(row, "signature", nowSec() - GRANT_NOTICE_LINK_SECONDS + 1);
    expect((await post(app, READ, { token: lastSecond })).status).toBe(200);
  });

  test("a body over the doors' bound is refused before it is read", async () => {
    const app = makeApp();
    const answer = await post(app, READ, { token: "a".repeat(9_000) });
    expect(answer.status).toBe(413);
  });
});

describe("the budget, by caller address", () => {
  test("an empty bucket is 429 rate_limited at all three doors, a 404 spends a token too, and another caller has a bucket of its own", async () => {
    const app = makeApp({ callerBucket: bucketsByKey(3, 0) });
    const t = token(draft());
    const caller = "203.0.113.7";
    expect((await post(app, READ, { token: t }, caller)).status).toBe(200);
    expect((await post(app, READ, { token: "unknown" }, caller)).status).toBe(404);
    expect((await post(app, REPORT, "not json", caller)).status).toBe(404);
    for (const path of [READ, CANCEL, REPORT]) {
      const throttled = await post(app, path, { token: t }, caller);
      expect(throttled.status).toBe(429);
      expect(throttled.cacheControl).toBe("no-store");
      expect(throttled.body).toEqual({
        error: { code: "rate_limited", message: LEGAL_BODY_SENTENCES.rate_limited },
      });
    }
    // Nothing was written by the refused calls.
    expect(links.findByToken(t)).toMatchObject({ cancelledAt: null, reportedAt: null });
    // The caller is the LAST entry, as the public lookups key theirs.
    expect((await post(app, READ, { token: t }, `198.51.100.1, ${caller}`)).status).toBe(429);
    expect((await post(app, READ, { token: t }, "203.0.113.8")).status).toBe(200);
    expect((await post(app, READ, { token: t }, `${caller}, 203.0.113.9`)).status).toBe(200);
  });
});

describe("any origin may ask", () => {
  test("a preflight and a POST to the read door from another origin each answer access-control-allow-origin *; a signed-in door still answers the web origin", async () => {
    const app = makeApp();
    const t = token(draft());
    const origin = "https://elsewhere.example";
    const preflight = await app.request(READ, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    const res = await app.request(READ, {
      method: "POST",
      headers: { Origin: origin, "content-type": "application/json" },
      body: JSON.stringify({ token: t }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    for (const method of ["GET", "OPTIONS"]) {
      const signedIn = await app.request("/legal-body-orders", {
        method,
        headers: { Origin: origin, "Access-Control-Request-Method": "GET" },
      });
      expect(signedIn.headers.get("access-control-allow-origin"), method).toBe(
        "https://www.example.com",
      );
    }
  });
});

describe("where the doors are not wired", () => {
  test("the three are a 404 of the app, and no link is read", async () => {
    const app = makeApp({ notices: false });
    const t = token(draft());
    for (const path of [READ, CANCEL, REPORT]) {
      const res = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: t }),
      });
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("notice_not_found");
    }
  });
});

test("main.ts wires the three doors wherever the order doors are, over their deps and the one record of links the notice's queue mints", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  expect(main.match(/new SqliteGrantNoticeLinkRepository\(/g)).toHaveLength(1);
  expect(main).toContain("const grantNoticeLinks = new SqliteGrantNoticeLinkRepository(db);");
  expect(main).toContain("links: grantNoticeLinks,");
  expect(main).toContain(
    "? { orders: legalBodyOrders, links: grantNoticeLinks, callerBucket: bucketsByKey(10, 1 / 6) }",
  );
  expect(main).toMatch(/\n {4}legalBodyNotices,\n/);
});
