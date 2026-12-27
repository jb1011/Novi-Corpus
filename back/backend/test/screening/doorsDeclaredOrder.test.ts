/**
 * The declared door and the order, checked before anything is shown or written:
 *
 * - the statement door checks the Guardian's wallet and the declared name before a sentence to
 *   sign is shown, and the create holds the same rule before it writes a company (a replay
 *   included: a held account is answered its hold, not its company);
 * - the order checks the Guardian's wallet and the name its agreement will print, before the
 *   draft is written;
 * - each runs through its two passes (`withScreening`), so a verdict older than a day is asked
 *   again, and called without its wrapper fails closed;
 * - an account past the day's count at the doors is refused at the statement door before anything
 *   is asked;
 * - a sandbox that does not enforce the checks reads nothing.
 *
 * Each door on production, with a real World row, over a real in-memory database, with fake
 * screeners that count their calls and answer clear unless a test names what they hit. The
 * operator's check of a declaration is tested with its command, in test/cli/companyChecks.test.ts.
 * Every account, name and number is made up, and the key is one of anvil's published test keys.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { buildApiApp } from "../../src/api/app";
import { ApiError } from "../../src/api/errors";
import {
  type CustomerCompanyDeps,
  type CustomerCompanyInput,
  SYNTHETIC_DECLARANT,
  createCustomerCompany,
  prepareCustomerStatement,
} from "../../src/legalBody/customerCompany";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { buildStatementMessage, statementTypedDataWire } from "../../src/legalBody/statement";
import type { LegalText } from "../../src/legalBody/texts/index";
import {
  STATEMENT_OF_AUTHORITY,
  type StatementFields,
} from "../../src/legalBody/texts/statementOfAuthority";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import { ensureScreened, withScreening } from "../../src/screening/screen";
import type { NameScreener, WalletScreener } from "../../src/screening/screeners";
import { subjectKey } from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { JWT_SECRET, legacyCaller, sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  APPROVED,
  CHAIN_ID,
  DECLARANT_OF_RECORD,
  FACTORY,
  SANDBOX_TYPED,
  customerCompanyDeps,
  everyGuardianVerified,
  recordHuman,
  sandboxCustomerCompanyDeps,
} from "../helpers/customerCompanyFixtures";
import {
  type LegalBodyStores,
  customerCompany,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

const DAY = 24 * 60 * 60 * 1000;

/** The Guardian: anvil's published account #2, a test key. */
const guardian = ANVIL_ACCOUNT_2;
const T = guardian.address;
const NULLIFIER = "6001";

/** A declaration as a production caller types it: the title, never the declarant's name. */
const TYPED = {
  declarantTitle: "Manager",
  companyName: "Example Holdings LLC",
  filingNumber: "TEST-0001",
};

const CLEAR: MatchOutcome = { verdict: "clear", matches: [], partial: false };
const HIT: MatchOutcome = {
  verdict: "hit",
  matches: [{ id: "entry-1", score: 0.93 }],
  partial: false,
};

/** A name screener that counts its calls, and hits a name that contains `hitOn`. */
function fakeNames() {
  const fake = {
    provider: "opensanctions" as const,
    scope: "default@logic-v2@0.8",
    calls: 0,
    hitOn: undefined as string | undefined,
    asked: [] as string[],
    async screenName(q: { schema: "Company" | "Person"; name: string }): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.asked.push(q.name);
      return fake.hitOn !== undefined && q.name.includes(fake.hitOn) ? HIT : CLEAR;
    },
  };
  return fake satisfies NameScreener;
}

/** A wallet screener that counts its calls, and hits the address `hitOn` (any case). */
function fakeWallets() {
  const fake = {
    provider: "opensanctions" as const,
    scope: "default@logic-v2@0.8",
    calls: 0,
    hitOn: undefined as string | undefined,
    asked: [] as string[],
    async screenWallet(address: string): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.asked.push(address);
      return fake.hitOn?.toLowerCase() === address.toLowerCase() ? HIT : CLEAR;
    },
  };
  return fake satisfies WalletScreener;
}

let s: LegalBodyStores;
let clock: { now: number };
let fake: { names: ReturnType<typeof fakeNames>; wallets: ReturnType<typeof fakeWallets> };
let screening: ScreeningDeps & { repo: SqliteScreeningRepository };

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  // The real time, to the second: the database's own clock dates the rows the caps count.
  clock = { now: Math.floor(Date.now() / 1000) * 1000 };
  fake = { names: fakeNames(), wallets: fakeWallets() };
  screening = {
    repo: new SqliteScreeningRepository(db),
    names: fake.names,
    wallets: fake.wallets,
    environment: "production",
    enforce: true,
    recheckMs: { name: 30 * DAY, wallet: DAY },
    maxAgeMs: { name: 36 * DAY, wallet: 7 * DAY },
    now: () => clock.now,
  };
  // A created company writes an ops line: kept off stdout here.
  vi.spyOn(console, "log").mockImplementation(() => {});
  recordHuman(s.store, T, NULLIFIER, clock.now);
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

/** The declared door of a production deployment that charges, the checks wired. */
function declaredDeps(over: Partial<CustomerCompanyDeps> = {}): CustomerCompanyDeps {
  return customerCompanyDeps(s, () => clock.now, {
    identity: everyGuardianVerified(() => clock.now),
    screening,
    ...over,
  });
}

/** The order door of a production deployment serving an approved agreement, the checks wired. */
function orderDeps(over: Partial<LegalBodyOrderDeps> = {}): LegalBodyOrderDeps {
  return legalBodyOrderDeps(s, {
    environment: "production",
    identity: everyGuardianVerified(() => clock.now),
    texts: legalTextsWithStatus({ agreement: "approved" }),
    screening,
    now: () => clock.now,
    ...over,
  });
}

/** The Guardian's signature over the statement of `fields` in `text`, issued now. */
async function signed(
  fields: Omit<StatementFields, "jurisdiction" | "guardian">,
  text: LegalText<StatementFields>,
): Promise<{ issuedAt: string; signature: Hex }> {
  const issuedAt = BigInt(Math.floor(clock.now / 1000));
  const message = buildStatementMessage(
    { ...fields, jurisdiction: "WY", guardian: T },
    text,
    issuedAt,
  );
  const served = statementTypedDataWire(CHAIN_ID, FACTORY, message);
  const signature = (await guardian.signTypedData(JSON.parse(JSON.stringify(served)))) as Hex;
  return { issuedAt: issuedAt.toString(), signature };
}

/** A production declaration, signed: the door writes the declarant's name of record. */
async function productionBody(): Promise<CustomerCompanyInput> {
  return {
    ...TYPED,
    ...(await signed({ ...TYPED, declarantName: DECLARANT_OF_RECORD }, APPROVED)),
  };
}

/** A sandbox declaration, signed: the sandbox declarant and a test name and number. */
async function sandboxBody(): Promise<CustomerCompanyInput> {
  return {
    ...SANDBOX_TYPED,
    ...(await signed(
      {
        declarantName: SYNTHETIC_DECLARANT.name,
        declarantTitle: SYNTHETIC_DECLARANT.title,
        companyName: SANDBOX_TYPED.companyName,
        filingNumber: SANDBOX_TYPED.filingNumber,
      },
      STATEMENT_OF_AUTHORITY,
    )),
  };
}

const wallet = (address: Address) => ({ kind: "wallet" as const, address });
const companyName = (name: string) => ({ kind: "company_name" as const, name });

/** An open hold on the account: the Guardian's wallet a possible match, at an operator's check. */
async function holdUnderReview(): Promise<number> {
  fake.wallets.hitOn = T;
  await ensureScreened(screening, T, [wallet(T)], "operator");
  fake.wallets.hitOn = undefined;
  const [hit] = screening.repo.list({ tenantId: T, limit: 1 });
  if (hit?.result !== "hit") throw new Error("no hit was written");
  return hit.screeningId;
}

/** The same hit, confirmed by an operator: the account is not served. */
async function holdConfirmed(): Promise<void> {
  const decides = await holdUnderReview();
  screening.repo.appendDecision({
    decides,
    result: "confirmed",
    reasonCode: "listed_party",
    reason: "Confirmed for a test.",
    operator: "ops.example",
    operatorOsUser: "ops",
    at: clock.now,
  });
}

/** The ApiError a call throws, or null when it returns. */
function thrown(fn: () => unknown): ApiError | null {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
}

const count = (table: string): number =>
  (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** The rows the checks wrote, oldest first, as kind, key, moment and result. */
const screened = () =>
  screening.repo
    .list({ tenantId: T, limit: 20 })
    .reverse()
    .map((r) => [r.kind, r.key, r.moment, r.result]);

/** A customer company of the Guardian with one passed check, declared under the served wording. */
const checkedCompany = (name = TYPED.companyName): string =>
  customerCompany(s, T, { companyName: name, humanNullifier: NULLIFIER });

// ── the declared door ────────────────────────────────────────────────────────────────────────

describe("the declared door", () => {
  test("the statement door checks the wallet and the declared name before a sentence is shown", async () => {
    const { fields } = await withScreening(screening, T, () =>
      prepareCustomerStatement(declaredDeps(), legacyCaller(T), TYPED),
    );
    expect(fields.companyName).toBe(TYPED.companyName);
    expect(fields.guardian).toBe(T);
    expect(fake.wallets.asked).toEqual([T]);
    expect(fake.names.asked).toEqual([TYPED.companyName]);
    expect(screened()).toEqual(
      expect.arrayContaining([
        ["wallet", T.toLowerCase(), "door", "clear"],
        ["company_name", subjectKey(companyName(TYPED.companyName)), "door", "clear"],
      ]),
    );
    expect(screened()).toHaveLength(2);
  });

  test("a declared name that is a possible match: no sentence to sign", async () => {
    fake.names.hitOn = "Example Holdings";
    await expect(
      withScreening(screening, T, () =>
        prepareCustomerStatement(declaredDeps(), legacyCaller(T), TYPED),
      ),
    ).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: LEGAL_BODY_SENTENCES.request_under_review,
    });
  });

  test("the create holds the same rule, and writes no company for a held account", async () => {
    await holdConfirmed();
    const body = await productionBody();
    await expect(
      withScreening(screening, T, () =>
        createCustomerCompany(declaredDeps(), legacyCaller(T), body),
      ),
    ).rejects.toMatchObject({ code: "request_not_served", status: 403 });
    expect(count("companies")).toBe(0);
    expect(count("company_declarations")).toBe(0);
  });

  test("the create checks the wallet and the declared name, then creates", async () => {
    const body = await productionBody();
    const out = await withScreening(screening, T, () =>
      createCustomerCompany(declaredDeps(), legacyCaller(T), body),
    );
    expect(out.created).toBe(true);
    expect(fake.wallets.asked).toEqual([T]);
    expect(fake.names.asked).toEqual([TYPED.companyName]);
    expect(count("companies")).toBe(1);
  });

  test("the create called without its wrapper fails closed, and writes nothing", async () => {
    const body = await productionBody();
    await expect(
      createCustomerCompany(declaredDeps(), legacyCaller(T), body),
    ).rejects.toMatchObject({
      code: "request_check_pending",
      status: 503,
    });
    expect([fake.wallets.calls, fake.names.calls]).toEqual([0, 0]);
    expect(count("companies")).toBe(0);
  });

  test("a replay by a held account answers the hold, not the company", async () => {
    const body = await productionBody();
    const first = await withScreening(screening, T, () =>
      createCustomerCompany(declaredDeps(), legacyCaller(T), body),
    );
    expect(first.created).toBe(true);
    await holdUnderReview();
    await expect(
      withScreening(screening, T, () =>
        createCustomerCompany(declaredDeps(), legacyCaller(T), body),
      ),
    ).rejects.toMatchObject({ code: "request_under_review", status: 409 });
    expect(count("companies")).toBe(1);
  });

  test("a sandbox declaration reads nothing", async () => {
    // A sandbox with the switch off, as the wiring builds it: nothing enforced, no screener.
    const off: ScreeningDeps = { ...screening, environment: "sandbox", enforce: false };
    const deps = sandboxCustomerCompanyDeps(s, () => clock.now, { screening: off });
    const body = await sandboxBody();
    const out = await withScreening(off, T, () =>
      createCustomerCompany(deps, legacyCaller(T), body),
    );
    expect(out.created).toBe(true);
    expect([fake.wallets.calls, fake.names.calls]).toEqual([0, 0]);
    expect(count("screenings")).toBe(0);
  });
});

// ── the order ────────────────────────────────────────────────────────────────────────────────

describe("the order", () => {
  test("the order checks the name its agreement will print", async () => {
    const companyId = checkedCompany();
    const view = await withScreening(screening, T, () =>
      createOrder(orderDeps(), legacyCaller(T), { companyId }),
    );
    expect(view.state).toBe("draft");
    expect(view.companyName).toBe(TYPED.companyName);
    expect(fake.wallets.asked).toEqual([T]);
    expect(fake.names.asked).toEqual([TYPED.companyName]);
    expect(screened()).toContainEqual([
      "company_name",
      subjectKey(companyName(TYPED.companyName)),
      "door",
      "clear",
    ]);
  });

  test("an order for a held account is refused and no draft is written", async () => {
    const companyId = checkedCompany();
    await holdUnderReview();
    await expect(
      withScreening(screening, T, () => createOrder(orderDeps(), legacyCaller(T), { companyId })),
    ).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: LEGAL_BODY_SENTENCES.request_under_review,
    });
    expect(s.repo.listByTenant(T)).toEqual([]);
    expect(s.docStore.files.size).toBe(0);
  });

  test("the order called without its wrapper fails closed", () => {
    const companyId = checkedCompany("Example Unchecked Holdings LLC");
    expect(thrown(() => createOrder(orderDeps(), legacyCaller(T), { companyId }))).toMatchObject({
      code: "request_check_pending",
      status: 503,
    });
    expect([fake.wallets.calls, fake.names.calls]).toEqual([0, 0]);
    expect(s.repo.listByTenant(T)).toEqual([]);
  });

  test("an order two days after the statement checks the declared name again", async () => {
    await withScreening(screening, T, () =>
      prepareCustomerStatement(declaredDeps(), legacyCaller(T), TYPED),
    );
    expect(fake.names.calls).toBe(1);
    const companyId = checkedCompany();

    clock.now += 2 * DAY;
    const view = await withScreening(screening, T, () =>
      createOrder(orderDeps(), legacyCaller(T), { companyId }),
    );
    expect(view.state).toBe("draft");
    expect(fake.names.calls).toBe(2);
    const latest = screening.repo.latestScreened(
      { tenantId: T, kind: "company_name", key: subjectKey(companyName(TYPED.companyName)) },
      "production",
    );
    expect(latest).toMatchObject({ moment: "door", result: "clear", at: clock.now });
  });
});

// ── the routes ───────────────────────────────────────────────────────────────────────────────

describe("the routes", () => {
  /** The World row's nullifier of the account the Guardian signs in to: one nullifier is one
   *  tenant's, and the account of before holds `NULLIFIER`. */
  const SIGNED_IN_NULLIFIER = "6002";
  /** The account the Guardian signed in to, and its session. */
  let accountId: AccountId;
  let token: string;

  // The Guardian signs in first: its World row, its companies and its checks are under the
  // account it opens.
  beforeEach(async () => {
    ({ accountId, token } = await signInAs(sessionDepsOf(s.db), guardian));
    recordHuman(s.store, accountId, SIGNED_IN_NULLIFIER, clock.now);
  });

  function app() {
    return buildApiApp({
      webOrigin: "*",
      jwtSecret: JWT_SECRET,
      companies: s.companies,
      customerCompanies: declaredDeps(),
      legalBodyOrders: orderDeps(),
      ...sessionDepsOf(s.db),
      // biome-ignore lint/suspicious/noExplicitAny: the app deps are wider than this file needs
    } as any);
  }

  async function post(application: ReturnType<typeof app>, path: string, body: object) {
    return application.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  test("the statement and the create run through their two passes; a possible match answers 409 with its sentence", async () => {
    const application = app();
    const asked = await post(application, "/companies/customer/statement-message", TYPED);
    expect(asked.status).toBe(200);
    expect([fake.wallets.calls, fake.names.calls]).toEqual([1, 1]);

    // Two days on, the create asks again before it writes.
    clock.now += 2 * DAY;
    const created = await post(application, "/companies/customer", await productionBody());
    expect(created.status).toBe(201);
    expect([fake.wallets.calls, fake.names.calls]).toEqual([2, 2]);

    fake.names.hitOn = "Example Other";
    const refused = await post(application, "/companies/customer/statement-message", {
      ...TYPED,
      companyName: "Example Other Holdings LLC",
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: {
        code: "request_under_review",
        message: LEGAL_BODY_SENTENCES.request_under_review,
      },
    });
  });

  test("the statement door answers 429 request_too_many once the account has had fifty subjects asked about that day, and asks nothing", async () => {
    // Fifty names asked at the doors within the day, as the checks would have written them.
    for (let i = 0; i < 50; i += 1)
      screening.repo.appendScreened({
        tenantId: accountId,
        kind: "company_name",
        key: `example asked ${i} holdings llc`,
        moment: "door",
        provider: "opensanctions",
        providerScope: "default@logic-v2@0.8",
        result: "clear",
        matches: [],
        partial: false,
        environment: "production",
        at: clock.now - (i + 1) * 60_000,
      });
    const refused = await post(app(), "/companies/customer/statement-message", {
      ...TYPED,
      companyName: "Example Never Asked Holdings LLC",
    });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({
      error: { code: "request_too_many", message: LEGAL_BODY_SENTENCES.request_too_many },
    });
    expect([fake.wallets.calls, fake.names.calls]).toEqual([0, 0]);
    expect(count("screenings")).toBe(50);
  });

  test("POST /legal-body-orders runs the order through its two passes", async () => {
    const companyId = customerCompany(s, accountId, {
      companyName: TYPED.companyName,
      humanNullifier: SIGNED_IN_NULLIFIER,
    });
    const res = await post(app(), "/legal-body-orders", { companyId });
    expect(res.status).toBe(201);
    expect([fake.wallets.calls, fake.names.calls]).toEqual([1, 1]);
    expect(s.repo.listByTenant(accountId)).toHaveLength(1);
  });
});

// ── the composition root ─────────────────────────────────────────────────────────────────────

/**
 * main.ts boots against a chain and has no injectable seam, so this reads the file, as the other
 * composition guards do: the declared doors and the order doors are handed the one wiring.
 */
test("the composition root hands the checks to the declared doors and the order doors", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  const block = (start: string) => {
    const at = main.indexOf(start);
    expect(at, start).toBeGreaterThan(0);
    return main.slice(at, main.indexOf("\n      : undefined;", at));
  };
  expect(main.indexOf("const screening = screeningWiringOf(cfg, db);")).toBeLessThan(
    main.indexOf("const legalBodyOrders ="),
  );
  expect(block("const legalBodyOrders =")).toMatch(/^ {10}screening,$/m);
  expect(block("const customerCompanies =")).toMatch(/^ {10}screening,$/m);
});
