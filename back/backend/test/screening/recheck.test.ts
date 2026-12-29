/**
 * The daily re-check (`src/screening/recheck.ts`): the subjects in use of each account, read from
 * the source tables (never from the screenings rows), checked again once their latest verdict is
 * older than their kind's period (names every 30 days, wallets every day here), oldest first, at
 * most 500 a run, a held subject never; the count of the subjects whose verdict is older than
 * their period plus a day, on one CRITICAL line; and the job the API registers for it.
 *
 * Over a real in-memory database, with the source tables written through their own repositories,
 * fake screeners that count their calls, and a fake registry that names each agent's wallet. The
 * accounts are anvil's published test accounts, every other address a placeholder, every name and
 * entry id an invention.
 */
import type Database from "better-sqlite3";
import { type Address, getAddress, zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Config, loadConfig } from "../../src/config/env";
import { toSecret } from "../../src/formation/pii";
import { CUSTOMER_PROVIDER } from "../../src/legalBody/provider";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import type { CompanyStatus } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteLegalBodyPotRepository } from "../../src/persistence/legalBodyPotRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import {
  type ListEntry,
  type ScreeningMoment,
  SqliteScreeningRepository,
} from "../../src/persistence/screeningRepository";
import { apiProcessOnlyJobs, buildScheduledJobs } from "../../src/scheduler/jobs";
import { type MatchOutcome, OpenSanctionsMatch } from "../../src/screening/openSanctionsMatch";
import {
  type RecheckDeps,
  SCREENING_RECHECK,
  SCREENING_RECHECK_EVERY_MS,
  SCREENING_RECHECK_LIMIT,
  recheckScreenings,
  subjectsInUse,
} from "../../src/screening/recheck";
import { assertScreeningClear, tenantHoldOf } from "../../src/screening/screen";
import {
  type NameScreener,
  OpenSanctionsNameScreener,
  SCREENER_RESULT_LIMIT,
  type WalletScreener,
} from "../../src/screening/screeners";
import { sealCheckedName } from "../../src/screening/sealedName";
import { type Subject, subjectKey } from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { seedLegacyAccount } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  CHAIN_ID,
  FACTORY,
  TEST_PII_RING,
  identityOver,
  recordIdentity,
} from "../helpers/customerCompanyFixtures";
import {
  type LegalBodyStores,
  OTHER_FACTORY,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { bodyIn } from "../helpers/legalBodyStatementFixtures";
import { notePot, potOf } from "../helpers/potFixtures";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The run's clock: 3 December 2026, 12:00 UTC. */
const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const NOW_S = Math.floor(NOW / 1000);

/** The accounts, checksummed as the source tables keep them. */
const T = ANVIL_ACCOUNT_2.address;
const T2 = ANVIL_ACCOUNT_3.address;
/** Placeholders: the identity's owner, the agent's wallet the registry names, and a new one. */
const OWNER = getAddress("0x00000000000000000000000000000000000a0001");
const AGENT = getAddress("0x00000000000000000000000000000000000a0002");
const NEW_WALLET = getAddress("0x00000000000000000000000000000000000a0003");
const OWNER_2 = getAddress("0x00000000000000000000000000000000000a0004");
const AGENT_2 = getAddress("0x00000000000000000000000000000000000a0005");
const COMPANY_NAME = "Acme One DAO LLC";
const COMPANY_NAME_B = "Beta Two DAO LLC";
const SCOPE = "default/logic-v2/0.8";

const wallet = (address: string): Subject => ({ kind: "wallet", address });
const companyName = (name: string): Subject => ({ kind: "company_name", name });

/** What a fake answers: a verdict, or a hit with its entries (complete unless said). */
type Answer = "clear" | "error" | { verdict: "hit"; matches: ListEntry[]; partial?: boolean };

const outcomeOf = (a: Answer): MatchOutcome =>
  a === "clear" || a === "error"
    ? { verdict: a, matches: [], partial: false }
    : { verdict: "hit", matches: a.matches, partial: a.partial ?? false };

function fakeNames() {
  const fake = {
    provider: "opensanctions" as const,
    scope: SCOPE,
    calls: 0,
    next: "clear" as Answer,
    queries: [] as { schema: "Company" | "Person"; name: string }[],
    async screenName(q: { schema: "Company" | "Person"; name: string }): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.queries.push(q);
      return outcomeOf(fake.next);
    },
  };
  return fake satisfies NameScreener;
}

function fakeWallets() {
  const fake = {
    provider: "opensanctions" as const,
    scope: SCOPE,
    calls: 0,
    next: "clear" as Answer,
    /** An address that answers a hit with no entry, as a wallet provider gives one. */
    hitOn: undefined as string | undefined,
    /** Called on each check, before it answers. */
    onCall: undefined as (() => void) | undefined,
    queries: [] as string[],
    async screenWallet(address: string): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.queries.push(address.toLowerCase());
      fake.onCall?.();
      if (fake.hitOn !== undefined && address.toLowerCase() === fake.hitOn.toLowerCase())
        return { verdict: "hit", matches: [], partial: false };
      return outcomeOf(fake.next);
    },
  };
  return fake satisfies WalletScreener;
}

let db: Database.Database;
let s: LegalBodyStores;
let pots: SqliteLegalBodyPotRepository;
let fake: { names: ReturnType<typeof fakeNames>; wallets: ReturnType<typeof fakeWallets> };
/** The registry: the wallet it names for each agent (AGENT unless set), or a read that fails. */
let registry: { wallet: Address; byAgent: Map<string, Address>; fail: boolean; reads: bigint[] };
let deps: RecheckDeps & { screening: ScreeningDeps & { repo: SqliteScreeningRepository } };

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;
let spies: ReturnType<typeof vi.spyOn>[] = [];

/** Every line written to the console during the test, as text. */
function written(): string[] {
  return spies.flatMap((spy) => spy.mock.calls.map((args) => args.map((a) => String(a)).join(" ")));
}

/** The ops lines of `event` written during the test, parsed. */
function opsLines(event: string): Record<string, unknown>[] {
  return written()
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l.opslog === event);
}

beforeEach(() => {
  spies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  pots = new SqliteLegalBodyPotRepository(db);
  fake = { names: fakeNames(), wallets: fakeWallets() };
  registry = { wallet: AGENT, byAgent: new Map(), fail: false, reads: [] };
  seedLegacyAccount(db, T);
  seedLegacyAccount(db, T2);
  deps = {
    screening: {
      repo: new SqliteScreeningRepository(db),
      names: fake.names,
      wallets: fake.wallets,
      environment: "production",
      enforce: true,
      recheckMs: { name: 30 * DAY, wallet: DAY },
      maxAgeMs: { name: 36 * DAY, wallet: 7 * DAY },
    },
    companies: s.companies,
    declarations: s.declarations,
    bodies: s.repo,
    pots,
    deployment: { chainId: CHAIN_ID, factory: FACTORY },
    accounts: new SqliteAccountRepository(db),
    agentWallet: async (agentId: bigint) => {
      registry.reads.push(agentId);
      if (registry.fail) throw new Error("the node did not answer");
      return registry.byAgent.get(agentId.toString()) ?? registry.wallet;
    },
  };
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────

/** A company of the account, on production behind a legal body unless told otherwise. */
function company(
  tenant: Address,
  name: string,
  o: {
    status?: CompanyStatus;
    environment?: "sandbox" | "production";
    purposeKind?: "agent" | "legal_body";
  } = {},
): string {
  const purposeKind = o.purposeKind ?? "legal_body";
  return s.companies.create({
    tenantId: tenant,
    status: o.status ?? "ready",
    provider: purposeKind === "legal_body" ? CUSTOMER_PROVIDER : "doola",
    environment: o.environment ?? "production",
    synthetic: false,
    nameOptions: [{ name, entityTypeEnding: "", position: 1 }],
    businessPurpose: "An invented purpose.",
    industryLabel: "An invented industry.",
    intakeSynthesized: false,
    purposeKind,
  });
}

/** A linked legal body of the company, whose identity's owner is `owner`, for agent `agentId`. */
function linkedBody(
  tenant: Address,
  companyId: string,
  o: { owner?: Address; agentId?: string; factory?: Address } = {},
): LegalBodyRecord {
  return bodyIn("linked", s, companyId, {
    tenant,
    owner: o.owner ?? OWNER,
    agentId: o.agentId ?? "42",
    factory: o.factory ?? FACTORY,
  });
}

/** A verdict of the account written straight into the table: clear at a door unless told. */
function verdict(
  tenant: string,
  subject: Subject,
  at: number,
  o: { result?: "clear" | "hit"; matches?: ListEntry[]; moment?: ScreeningMoment } = {},
) {
  return deps.screening.repo.appendScreened({
    tenantId: tenant,
    kind: subject.kind,
    key: subjectKey(subject),
    moment: o.moment ?? "door",
    provider: "opensanctions",
    providerScope: SCOPE,
    result: o.result ?? "clear",
    matches: o.matches ?? [],
    partial: false,
    environment: "production",
    at,
  });
}

/** Each subject as `kind:key`, sorted: what a list of subjects is compared by. */
const keysOf = (subjects: readonly Subject[]): string[] =>
  subjects.map((x) => `${x.kind}:${subjectKey(x)}`).sort();

const latestOf = (tenant: string, subject: Subject) =>
  deps.screening.repo.latestScreened(
    { tenantId: tenant, kind: subject.kind, key: subjectKey(subject) },
    "production",
  );

/**
 * The account T in use: its company behind a linked body whose owner is OWNER, whose agent the
 * registry names AGENT; with the body's pot on the record when asked. Its subjects in use.
 */
function accountInUse(o: { pot?: boolean } = {}): Subject[] {
  const companyId = company(T, COMPANY_NAME);
  const body = linkedBody(T, companyId);
  const subjects = [companyName(COMPANY_NAME), wallet(OWNER), wallet(AGENT), wallet(T)];
  if (o.pot) {
    const pot = potOf(50n);
    notePot(pots, body, { at: NOW_S - 3_600, address: pot.address, birth: pot.birth });
    subjects.push(wallet(pot.address));
  }
  return subjects;
}

// ── The subjects in use ──────────────────────────────────────────────────────────────────────

describe("the subjects in use", () => {
  test("an abandoned company's names, a revoked body's wallets and a pot taken off the record are not in use", async () => {
    const alive = company(T, COMPANY_NAME);
    const withPot = linkedBody(T, alive, { owner: OWNER, agentId: "42" });
    registry.byAgent.set("42", AGENT);
    const pot = potOf(50n);
    notePot(pots, withPot, { at: NOW_S - 7_200, address: pot.address, birth: pot.birth });
    notePot(pots, withPot, { at: NOW_S - 3_600, act: "removed", address: pot.address });
    // Not in use: an abandoned company, one of the sandbox, one behind an agent.
    company(T, "Gone Three DAO LLC", { status: "abandoned" });
    company(T, "Sandbox Four DAO LLC", { environment: "sandbox" });
    company(T, "Agent Five", { purposeKind: "agent" });
    // Not in use: a revoked body, and a body of another deployment.
    const revoked = linkedBody(T, company(T, COMPANY_NAME_B, { status: "abandoned" }), {
      owner: OWNER_2,
      agentId: "43",
    });
    registry.byAgent.set("43", AGENT_2);
    s.repo.recordEvent(revoked.legalBodyId, "revoked", "operator:ops.example", null, {
      reason: "revoked by the operator",
    });
    linkedBody(T, company(T, "Other Six DAO LLC", { status: "abandoned" }), {
      owner: NEW_WALLET,
      agentId: "44",
      factory: OTHER_FACTORY,
    });

    const read = await subjectsInUse(deps, T.toLowerCase(), NOW);

    expect(read.readErrors).toBe(0);
    expect(keysOf(read.subjects)).toEqual(
      keysOf([companyName(COMPANY_NAME), wallet(OWNER), wallet(AGENT), wallet(T)]),
    );
    // The revoked body's agent was not even read from the registry.
    expect(registry.reads).toEqual([42n]);
  });

  test("a founder's guardian accounts in use: the wallet that owns each, and the account's own address once it is created", async () => {
    const subjects = accountInUse();
    const account = (
      n: number,
      state: "planned" | "created",
      outOfUseAt: number | null = null,
    ) => ({
      owner: getAddress(`0x${`b${n}`.repeat(20)}`),
      address: getAddress(`0x${`c${n}`.repeat(20)}`),
      kitAddress: getAddress(`0x${`d${n}`.repeat(20)}`),
      state,
      outOfUseAt,
    });
    const [planned, created, away, gone] = [
      account(1, "planned"),
      account(2, "created"),
      account(3, "planned", NOW),
      account(4, "created", NOW),
    ] as const;
    const list = vi.fn(() => [planned, created, away, gone]);
    const guardianAccounts = { list } as unknown as RecheckDeps["guardianAccounts"];

    const read = await subjectsInUse({ ...deps, guardianAccounts }, T.toLowerCase(), NOW);
    expect(list).toHaveBeenCalledWith(T);
    expect(keysOf(read.subjects)).toEqual(
      keysOf([...subjects, wallet(planned.owner), wallet(created.owner), wallet(created.address)]),
    );
    // Without the setting: today's subjects.
    expect(keysOf((await subjectsInUse(deps, T, NOW)).subjects)).toEqual(keysOf(subjects));
  });

  test("an account planned before any company adds the wallet that will own it, and nothing else", async () => {
    const owner = getAddress(`0x${"b1".repeat(20)}`);
    const list = () => [{ owner, address: NEW_WALLET, state: "planned", outOfUseAt: null }];
    const guardianAccounts = { list } as unknown as RecheckDeps["guardianAccounts"];
    const read = await subjectsInUse({ ...deps, guardianAccounts }, T, NOW);
    expect(keysOf(read.subjects)).toEqual(keysOf([wallet(owner)]));
    expect(read.withoutWallets).toBe(false);
  });

  test("an account with nothing alive is not checked at all", async () => {
    company(T, COMPANY_NAME, { status: "abandoned" });
    // The account's wallet was checked long ago at a door: it has a row, so it is read.
    verdict(T, wallet(T), NOW - 40 * DAY);

    expect(await recheckScreenings(deps, NOW)).toEqual({
      subjects: 0,
      screened: 0,
      hits: 0,
      errors: 0,
      unread: 0,
      stale: 0,
      staleNames: 0,
      staleWallets: 0,
      accountsWithoutWallets: 0,
    });
    expect([fake.wallets.calls, fake.names.calls]).toEqual([0, 0]);
    expect(opsLines("screening_stale")).toEqual([]);
  });

  test("an account whose tenant is stored checksummed has its company names checked again", async () => {
    company(T, COMPANY_NAME);
    verdict(T, wallet(T), NOW - 2 * HOUR);
    verdict(T, companyName(COMPANY_NAME), NOW - 31 * DAY);
    // The table keys the account in lower case; the companies table keeps it checksummed.
    expect(deps.screening.repo.tenants("production")).toEqual([T.toLowerCase()]);
    expect(T).not.toBe(T.toLowerCase());

    expect(await recheckScreenings(deps, NOW)).toMatchObject({ subjects: 2, screened: 1 });
    expect(fake.names.queries).toEqual([{ schema: "Company", name: COMPANY_NAME }]);
    expect(latestOf(T, companyName(COMPANY_NAME))).toMatchObject({ moment: "recheck", at: NOW });
  });
});

// ── The re-check ─────────────────────────────────────────────────────────────────────────────

describe("recheckScreenings", () => {
  test("each subject is checked again after its own period: names every 30 days, wallets every day", async () => {
    // The registry names no wallet for the agent, so the account's subjects are these four.
    registry.wallet = zeroAddress;
    const companyId = company(T, COMPANY_NAME);
    company(T, COMPANY_NAME_B);
    linkedBody(T, companyId, { owner: OWNER });
    verdict(T, wallet(T), NOW - 2 * HOUR);
    verdict(T, wallet(OWNER), NOW - 30 * HOUR);
    verdict(T, companyName(COMPANY_NAME), NOW - 2 * DAY);
    verdict(T, companyName(COMPANY_NAME_B), NOW - 31 * DAY);

    expect(await recheckScreenings(deps, NOW)).toMatchObject({
      subjects: 4,
      screened: 2,
      hits: 0,
      errors: 0,
      stale: 0,
    });
    expect([fake.wallets.calls, fake.names.calls]).toEqual([1, 1]);
    expect(fake.wallets.queries).toEqual([OWNER.toLowerCase()]);
    expect(fake.names.queries).toEqual([{ schema: "Company", name: COMPANY_NAME_B }]);
    expect(latestOf(T, wallet(OWNER))).toMatchObject({ moment: "recheck", at: NOW });
    expect(latestOf(T, wallet(T))?.moment).toBe("door");
  });

  test("an account cleared two days ago has only its wallets checked again", async () => {
    const subjects = accountInUse({ pot: true });
    for (const subject of subjects) verdict(T, subject, NOW - 2 * DAY);
    const wallets = subjects.filter((x) => x.kind === "wallet");

    expect(await recheckScreenings(deps, NOW)).toMatchObject({
      subjects: subjects.length,
      screened: wallets.length,
      errors: 0,
    });
    expect(fake.names.calls).toBe(0);
    expect(fake.wallets.calls).toBe(wallets.length);
    expect(wallets.length).toBe(4);
  });

  test("the agent's wallet changed on chain since the link: the new wallet is read from the registry and checked", async () => {
    for (const subject of accountInUse()) verdict(T, subject, NOW - 2 * HOUR);
    registry.wallet = NEW_WALLET;

    await recheckScreenings(deps, NOW);

    expect(fake.wallets.queries).toEqual([NEW_WALLET.toLowerCase()]);
    expect(
      deps.screening.repo.latestScreened(
        { tenantId: T, kind: "wallet", key: NEW_WALLET },
        "production",
      )?.moment,
    ).toBe("recheck");
  });

  test("a new hit at the re-check holds the account's next door and writes one CRITICAL line", async () => {
    for (const subject of accountInUse()) verdict(T, subject, NOW - 2 * HOUR);
    fake.wallets.hitOn = NEW_WALLET;
    registry.wallet = NEW_WALLET;

    expect((await recheckScreenings(deps, NOW)).hits).toBe(1);
    expect(() => assertScreeningClear(deps.screening, "production", T, [])).toThrow(
      expect.objectContaining({ code: "request_under_review" }),
    );
    const hit = latestOf(T, wallet(NEW_WALLET));
    expect(opsLines("screening_hit")).toEqual([
      {
        opslog: "screening_hit",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        screeningId: hit?.screeningId,
        kind: "wallet",
        moment: "recheck",
      },
    ]);
  });

  test("a held subject is not sent again, and is not counted stale", async () => {
    const subjects = accountInUse();
    for (const subject of subjects)
      if (subject.kind !== "wallet" || subject.address !== OWNER)
        verdict(T, subject, NOW - 2 * HOUR);
    // The owner's wallet holds the account: a hit nobody decided, three days old.
    verdict(T, wallet(OWNER), NOW - 3 * DAY, { result: "hit", moment: "recheck" });

    expect(await recheckScreenings(deps, NOW)).toMatchObject({
      subjects: subjects.length,
      screened: 0,
      stale: 0,
    });
    expect(fake.wallets.calls).toBe(0);
    expect(opsLines("screening_stale")).toEqual([]);
  });

  test("a name whose hit nobody decided is not sent again though a clear was written after it, and is not counted stale", async () => {
    const subjects = accountInUse();
    for (const subject of subjects)
      if (subject.kind !== "company_name") verdict(T, subject, NOW - 2 * HOUR);
    const hit = verdict(T, companyName(COMPANY_NAME), NOW - 40 * DAY, {
      result: "hit",
      matches: [{ id: "NK-invented-1", score: 0.91 }],
    });
    // An answer asked before that hit and written after it.
    verdict(T, companyName(COMPANY_NAME), NOW - 40 * DAY + 1);

    expect(await recheckScreenings(deps, NOW)).toMatchObject({
      subjects: subjects.length,
      screened: 0,
      hits: 0,
      stale: 0,
    });
    expect(fake.names.calls).toBe(0);
    expect(opsLines("screening_stale")).toEqual([]);
    expect(deps.screening.repo.listOpen().map((r) => r.screeningId)).toEqual([hit.screeningId]);
  });

  test("a cleared name that comes back with the same entry after its period holds nobody", async () => {
    const subjects = accountInUse();
    for (const subject of subjects) verdict(T, subject, NOW);
    const entries = [{ id: "NK-invented-1", score: 0.91 }];
    const hit = verdict(T, companyName(COMPANY_NAME), NOW, { result: "hit", matches: entries });
    deps.screening.repo.appendDecision({
      decides: hit.screeningId,
      result: "cleared",
      reasonCode: "not_the_listed_party",
      reason: "another country, another year",
      operator: "ops.example",
      operatorOsUser: "ops",
      at: NOW,
    });
    fake.names.next = { verdict: "hit", matches: entries };

    const run = await recheckScreenings(deps, NOW + 31 * DAY);

    expect(run).toMatchObject({ hits: 0, errors: 0 });
    expect(fake.names.calls).toBe(1);
    expect(latestOf(T, companyName(COMPANY_NAME))).toMatchObject({
      result: "hit",
      moment: "recheck",
      carriedFrom: expect.any(Number),
    });
    expect(tenantHoldOf(deps.screening, "production", T)).toBe("none");
    expect(opsLines("screening_hit")).toEqual([]);
  });

  test("a cleared hit of twelve entries comes back the same after its period and holds nobody", async () => {
    // The match API itself, over a fake fetch that answers twelve matched results each time.
    const twelve = Array.from({ length: 12 }, (_, i) => ({
      id: `NK-invented-${i + 1}`,
      score: 0.95 - i * 0.01,
      match: true,
    }));
    const fetchFake = (async () =>
      new Response(
        JSON.stringify({
          responses: { q: { status: 200, results: twelve, total: { value: 12 } } },
        }),
        { status: 200 },
      )) as typeof fetch;
    deps.screening.names = new OpenSanctionsNameScreener(
      new OpenSanctionsMatch({
        apiKey: toSecret("osk_fixture_not_a_key"),
        dataset: "default",
        threshold: 0.8,
        limit: SCREENER_RESULT_LIMIT,
        errorEvent: "name_screen_error",
        fetch: fetchFake,
      }),
    );
    const subjects = accountInUse();
    for (const subject of subjects)
      if (subject.kind === "wallet") verdict(T, subject, NOW + 31 * DAY);
    // The first check holds the account on twelve entries; the operator clears it.
    const first = await recheckScreenings(deps, NOW);
    expect(first.hits).toBe(1);
    const hit = latestOf(T, companyName(COMPANY_NAME));
    expect(hit).toMatchObject({ result: "hit", partial: false, carriedFrom: null });
    expect(hit?.matches).toHaveLength(12);
    deps.screening.repo.appendDecision({
      decides: hit?.screeningId as number,
      result: "cleared",
      reasonCode: "not_the_listed_party",
      reason: "another country, another year",
      operator: "ops.example",
      operatorOsUser: "ops",
      at: NOW,
    });

    const later = await recheckScreenings(deps, NOW + 31 * DAY);

    expect(later).toMatchObject({ screened: 1, hits: 0, errors: 0 });
    expect(latestOf(T, companyName(COMPANY_NAME))).toMatchObject({
      result: "hit",
      moment: "recheck",
      partial: false,
      carriedFrom: expect.any(Number),
    });
    expect(tenantHoldOf(deps.screening, "production", T)).toBe("none");
    expect(opsLines("screening_hit")).toHaveLength(1);
  });

  test("the provider is down: nothing is cleared, and the stale line counts each kind", async () => {
    const subjects = accountInUse({ pot: true });
    for (const subject of subjects) verdict(T, subject, NOW);
    fake.wallets.next = "error";
    fake.names.next = "error";
    const rows = deps.screening.repo.list({ limit: 100 }).length;

    // Two days and an hour: every wallet is older than its day plus a day; the name is not.
    const first = await recheckScreenings(deps, NOW + 2 * DAY + HOUR);
    expect(first).toMatchObject({ screened: 0, errors: 4, staleNames: 0, staleWallets: 4 });
    expect(first.stale).toBe(first.staleWallets);
    expect(opsLines("screening_stale")).toEqual([
      {
        opslog: "screening_stale",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        count: 4,
        nameCount: 0,
        walletCount: 4,
        unreadCount: 0,
        unreadWallets: 0,
        unreadAccounts: 0,
      },
    ]);

    // Thirty-one days and an hour: the name too.
    const later = await recheckScreenings(deps, NOW + 31 * DAY + HOUR);
    expect(later).toMatchObject({ errors: 5, stale: 5, staleNames: 1, staleWallets: 4 });
    expect(opsLines("screening_stale").at(-1)).toMatchObject({
      count: 5,
      nameCount: 1,
      walletCount: 4,
    });
    // No error became a row.
    expect(deps.screening.repo.list({ limit: 100 })).toHaveLength(rows);
  });

  test("a sandbox clear is no verdict on production: the re-check takes the subject as never checked", async () => {
    company(T, COMPANY_NAME);
    verdict(T, wallet(T), NOW - 2 * HOUR);
    // The name's only verdict is a sandbox clear of an hour ago: production has none.
    deps.screening.repo.appendScreened({
      tenantId: T,
      kind: "company_name",
      key: subjectKey(companyName(COMPANY_NAME)),
      moment: "door",
      provider: "sandbox",
      providerScope: null,
      result: "clear",
      matches: [],
      partial: false,
      environment: "sandbox",
      at: NOW - HOUR,
    });
    fake.names.next = "error";

    const run = await recheckScreenings(deps, NOW);

    expect(fake.names.queries).toEqual([{ schema: "Company", name: COMPANY_NAME }]);
    expect(run).toMatchObject({ subjects: 2, screened: 0, errors: 1, stale: 1, staleNames: 1 });
  });

  test("a registry read that fails is counted and the other subjects are still checked", async () => {
    accountInUse();
    verdict(T, wallet(T), NOW - 2 * DAY);
    registry.fail = true;

    const run = await recheckScreenings(deps, NOW);

    // The account's wallet, the owner's and the name: the agent's wallet could not be read.
    expect(run).toMatchObject({ subjects: 3, screened: 3, errors: 1, unread: 1 });
    expect(latestOf(T, wallet(T))).toMatchObject({ moment: "recheck", at: NOW });
    expect(latestOf(T, wallet(OWNER))?.moment).toBe("recheck");
    expect(latestOf(T, companyName(COMPANY_NAME))?.moment).toBe("recheck");
  });

  test("a registry read that fails writes one CRITICAL line with the unread count, even when nothing is stale", async () => {
    for (const subject of accountInUse()) verdict(T, subject, NOW - 2 * HOUR);
    registry.fail = true;

    const run = await recheckScreenings(deps, NOW);

    expect(run).toMatchObject({ subjects: 3, screened: 0, errors: 1, unread: 1, stale: 0 });
    expect(opsLines("screening_stale")).toEqual([
      {
        opslog: "screening_stale",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        count: 0,
        nameCount: 0,
        walletCount: 0,
        unreadCount: 1,
        unreadWallets: 1,
        unreadAccounts: 0,
      },
    ]);
  });

  test("an account whose read throws counts its read as unread, and the other accounts are still checked", async () => {
    company(T, COMPANY_NAME);
    company(T2, COMPANY_NAME_B);
    verdict(T, wallet(T), NOW - 2 * HOUR);
    verdict(T2, wallet(T2), NOW - 2 * DAY);
    const listByTenant = s.companies.listByTenant.bind(s.companies);
    deps.companies = {
      listByTenant: (tenant: string) => {
        if (tenant.toLowerCase() === T.toLowerCase()) throw new Error("the table is busy");
        return listByTenant(tenant);
      },
    };

    const run = await recheckScreenings(deps, NOW);

    expect(run).toMatchObject({ subjects: 2, errors: 1, unread: 1 });
    expect(latestOf(T2, wallet(T2))).toMatchObject({ moment: "recheck", at: NOW });
    expect(opsLines("screening_stale")).toEqual([
      expect.objectContaining({
        severity: "CRITICAL",
        unreadCount: 1,
        unreadWallets: 0,
        unreadAccounts: 1,
      }),
    ]);
    expect(JSON.stringify(written())).not.toContain("busy");
  });

  test("at most 500 subjects a run, the oldest first", async () => {
    for (let i = 0; i < SCREENING_RECHECK_LIMIT; i += 1) {
      const name = `Invented ${String(i).padStart(3, "0")} DAO LLC`;
      company(T, name);
      verdict(T, companyName(name), NOW - 40 * DAY + i * MINUTE);
    }
    // The newest of the 501, yet older than its period: left for the next run.
    verdict(T, wallet(T), NOW - 2 * DAY);

    const run = await recheckScreenings(deps, NOW);

    expect(run).toMatchObject({ subjects: 501, screened: 500, errors: 0 });
    expect([fake.names.calls, fake.wallets.calls]).toEqual([500, 0]);
    expect(latestOf(T, wallet(T))?.moment).toBe("door");
  });

  test("the job stops between two accounts once the scheduler stops", async () => {
    company(T, COMPANY_NAME);
    company(T2, COMPANY_NAME_B);
    // Both accounts are due; T's verdicts are the older, so T goes first.
    verdict(T, wallet(T), NOW - 3 * DAY);
    verdict(T, companyName(COMPANY_NAME), NOW - 40 * DAY);
    verdict(T2, wallet(T2), NOW - 2 * DAY);
    verdict(T2, companyName(COMPANY_NAME_B), NOW - 35 * DAY);
    const stop = new AbortController();
    fake.wallets.onCall = () => stop.abort();

    const run = await recheckScreenings(deps, NOW, stop.signal);

    expect(run).toMatchObject({ subjects: 4, screened: 2, stale: 0 });
    expect(fake.wallets.queries).toEqual([T.toLowerCase()]);
    expect(fake.names.queries).toEqual([{ schema: "Company", name: COMPANY_NAME }]);
    expect(latestOf(T2, wallet(T2))?.moment).toBe("door");
    expect(latestOf(T2, companyName(COMPANY_NAME_B))?.moment).toBe("door");
    // T2's name, 35 days old, was not sent because the run stopped: no stale line says otherwise.
    expect(opsLines("screening_stale")).toEqual([]);
  });

  test("the Guardian's name is not on the re-check: handed an identity record all the same, a run asks about the wallet and the company's name, and about no person", async () => {
    // The match API itself, over a fake fetch: what is sent is pinned at the wire.
    const sent: unknown[] = [];
    const fetchFake = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      const body = { responses: { q: { status: 200, results: [], total: { value: 0 } } } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    deps.screening.names = new OpenSanctionsNameScreener(
      new OpenSanctionsMatch({
        apiKey: toSecret("osk_fixture_not_a_key"),
        dataset: "default",
        threshold: 0.8,
        limit: SCREENER_RESULT_LIMIT,
        errorEvent: "name_screen_error",
        fetch: fetchFake,
      }),
    );
    const identityRepo = new SqliteIdentityRepository(db);
    // The job takes no identity record: one handed to it all the same is not read.
    (deps as RecheckDeps & { identity?: unknown }).identity = identityOver(identityRepo, () => NOW);
    company(T, COMPANY_NAME);
    verdict(T, wallet(T), NOW - 2 * DAY);
    verdict(T, companyName(COMPANY_NAME), NOW - 31 * DAY);
    recordIdentity(identityRepo, T, { at: NOW - 10 * DAY, expiresAt: NOW + 365 * DAY });
    verdict(T, { kind: "person", name: "" }, NOW - HOUR, { moment: "identity_check" });

    const inUse = await subjectsInUse(deps, T, NOW);
    expect(keysOf(inUse.subjects)).toEqual(keysOf([wallet(T), companyName(COMPANY_NAME)]));
    expect(inUse).not.toHaveProperty("unreadNames");

    const run = await recheckScreenings(deps, NOW);

    expect(run).toMatchObject({ subjects: 2, screened: 2, hits: 0, errors: 0, unread: 0 });
    // One query left for the names' provider: the company's. No person's.
    expect(
      (sent as { queries: { q: { schema: string } } }[]).map((s) => s.queries.q.schema),
    ).toEqual(["Company"]);
    expect(
      db.prepare("SELECT moment FROM screenings WHERE subject_kind = 'person'").pluck().all(),
    ).toEqual(["identity_check"]);
    expect(JSON.stringify(written())).not.toContain("Ada");
  });
});

// ── The sealed names ─────────────────────────────────────────────────────────────────────────

describe("the sealed names", () => {
  /** A company name's hit of the account (T unless told) at `at`, with its name sealed. */
  const sealedHit = (name: string, at: number, tenant: Address = T) =>
    deps.screening.repo.appendScreened({
      tenantId: tenant,
      kind: "company_name",
      key: subjectKey(companyName(name)),
      moment: "door",
      provider: "opensanctions",
      providerScope: SCOPE,
      result: "hit",
      matches: [{ id: "NK-1", score: 0.9 }],
      partial: false,
      environment: "production",
      at,
      sealedName: sealCheckedName(TEST_PII_RING, tenant, companyName(name)),
    });

  test("a run erases the sealed names older than thirty days and says how many", async () => {
    const old = sealedHit(COMPANY_NAME, NOW - 31 * DAY);
    const young = sealedHit(COMPANY_NAME_B, NOW - DAY);
    // A confirmed hit of the same age, of another account: its name is kept.
    const confirmed = sealedHit(COMPANY_NAME, NOW - 31 * DAY, T2);
    deps.screening.repo.appendDecision({
      decides: confirmed.screeningId,
      result: "confirmed",
      reasonCode: "listed_party",
      reason: "r",
      operator: "op",
      operatorOsUser: "u",
      at: NOW - 20 * DAY,
    });
    expect(deps.screening.repo.sealedNameOf(old.screeningId)).toBeDefined();
    expect(deps.screening.repo.sealedNameOf(confirmed.screeningId)).toBeDefined();

    await recheckScreenings(deps, NOW);

    expect(deps.screening.repo.sealedNameOf(old.screeningId)).toBeUndefined();
    expect(deps.screening.repo.sealedNameOf(young.screeningId)).toBeDefined();
    expect(deps.screening.repo.sealedNameOf(confirmed.screeningId)).toBeDefined();
    expect(opsLines("screening_names_expired")).toEqual([
      { opslog: "screening_names_expired", at: expect.any(String), count: 1 },
    ]);
    // The hit itself is left as it was, and still holds.
    expect(deps.screening.repo.find(old.screeningId)).toEqual(old);
    expect(deps.screening.repo.tenantHold(T)).toBe("under_review");
    expect(deps.screening.repo.tenantHold(T2)).toBe("not_served");
  });

  test("a run with nothing to erase writes no such line", async () => {
    sealedHit(COMPANY_NAME, NOW - DAY);
    await recheckScreenings(deps, NOW);
    expect(opsLines("screening_names_expired")).toEqual([]);
  });

  test("checks that enforce nothing erase nothing; an erasure that fails is left to the next run", async () => {
    const old = sealedHit(COMPANY_NAME, NOW - 31 * DAY);
    await recheckScreenings({ ...deps, screening: { ...deps.screening, enforce: false } }, NOW);
    expect(deps.screening.repo.sealedNameOf(old.screeningId)).toBeDefined();

    const failing = Object.create(deps.screening.repo, {
      eraseSealedNamesBefore: {
        value: () => {
          throw new Error("database is locked");
        },
      },
    }) as SqliteScreeningRepository;
    company(T, COMPANY_NAME_B);
    const run = await recheckScreenings(
      { ...deps, screening: { ...deps.screening, repo: failing } },
      NOW,
    );
    // The run went on: the subjects in use were checked.
    expect(run).toMatchObject({ subjects: 2, screened: 2 });
    expect(deps.screening.repo.sealedNameOf(old.screeningId)).toBeDefined();
    expect(opsLines("screening_names_expired")).toEqual([]);
    expect(JSON.stringify(written())).not.toContain("locked");

    await recheckScreenings(deps, NOW + HOUR);
    expect(deps.screening.repo.sealedNameOf(old.screeningId)).toBeUndefined();
  });

  test("an erasure that fails writes one warning with no detail of the error, and the run goes on", async () => {
    sealedHit(COMPANY_NAME, NOW - 31 * DAY);
    const failing = Object.create(deps.screening.repo, {
      eraseSealedNamesBefore: {
        value: () => {
          // An error whose text carries a name, to show none of it reaches a line.
          throw new Error(`database is locked near ${COMPANY_NAME}`);
        },
      },
    }) as SqliteScreeningRepository;
    company(T, COMPANY_NAME_B);
    const run = await recheckScreenings(
      { ...deps, screening: { ...deps.screening, repo: failing } },
      NOW,
    );
    expect(run).toMatchObject({ subjects: 2, screened: 2 });
    expect(opsLines("screening_names_not_expired")).toEqual([
      { opslog: "screening_names_not_expired", at: expect.any(String), level: "warn" },
    ]);
    expect(opsLines("screening_names_expired")).toEqual([]);
    const all = JSON.stringify(written());
    expect(all).not.toContain("locked");
    expect(all).not.toContain(COMPANY_NAME);

    // An erasure that works writes no warning.
    await recheckScreenings(deps, NOW + HOUR);
    expect(opsLines("screening_names_not_expired")).toHaveLength(1);
  });
});

// ── The job ──────────────────────────────────────────────────────────────────────────────────

describe("the job", () => {
  /** A sandbox with the test screeners on and the legal-body feature: its API runs the job. */
  const SWITCHED_ON = {
    PLATFORM_PRIVATE_KEY: `0x${"1".repeat(64)}`,
    ARC_TESTNET_RPC_URL: "http://localhost:8545",
    SCREENING_ON_SANDBOX: "true",
    LEGAL_BODY_FACTORY_ADDRESS: "0x3333333333333333333333333333333333333333",
    CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
    CONTROLLER_DEPLOY_TX: `0x${"ab".repeat(32)}`,
    CONTROLLER_DEPLOY_BLOCK: "10",
  };

  test("the API registers it, every hour, where the re-check runs, as another process names it; its run takes the stop signal", async () => {
    const cfg: Config = loadConfig(SWITCHED_ON);
    const inApi = buildScheduledJobs(db, cfg, { screening: deps });
    expect(inApi.map((j) => [j.name, j.everyMs])).toEqual([[SCREENING_RECHECK, HOUR]]);
    expect(SCREENING_RECHECK_EVERY_MS).toBe(HOUR);
    expect(apiProcessOnlyJobs(cfg)).toEqual([
      {
        name: "screening_recheck",
        everyMs: HOUR,
        note: "runs in the API process only: it reads each agent's wallet from the registry",
      },
    ]);
    expect([
      ...buildScheduledJobs(db, cfg).map((j) => j.name),
      ...apiProcessOnlyJobs(cfg).map((j) => j.name),
    ]).toEqual(inApi.map((j) => j.name));
    // Checks that enforce nothing register no job.
    const off = { ...deps, screening: { ...deps.screening, enforce: false } };
    expect(buildScheduledJobs(db, cfg, { screening: off })).toEqual([]);
    // Without the switch, or without the legal-body feature, no process names it.
    expect(
      apiProcessOnlyJobs(loadConfig({ ...SWITCHED_ON, SCREENING_ON_SANDBOX: "false" })),
    ).toEqual([]);
    const {
      LEGAL_BODY_FACTORY_ADDRESS: _factory,
      CONTROLLER_ADDRESS: _controller,
      CONTROLLER_DEPLOY_TX: _tx,
      CONTROLLER_DEPLOY_BLOCK: _block,
      ...bare
    } = SWITCHED_ON;
    expect(apiProcessOnlyJobs(loadConfig(bare))).toEqual([]);

    // The run is the re-check with the scheduler's stop signal: stopped, it takes no account.
    accountInUse();
    verdict(T, wallet(T), NOW - 40 * DAY);
    const stopped = new AbortController();
    stopped.abort();
    await expect(inApi[0]?.run(NOW, stopped.signal)).resolves.toMatchObject({
      subjects: 0,
      screened: 0,
    });
    expect(fake.wallets.calls).toBe(0);
    await expect(inApi[0]?.run(NOW)).resolves.toMatchObject({ subjects: 4, screened: 4 });
  });
});
