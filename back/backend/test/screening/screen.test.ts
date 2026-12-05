/**
 * The checks and the gate: `ensureScreened` asks the screeners and writes their verdicts; the
 * synchronous gate (`assertScreeningClear`) reads the table at a door and fails closed;
 * `withScreening` and `screenAtDoor` run a door with its checks, in two passes; the subjects'
 * keys and a company's names; the four fixed sentences a held customer reads; the day's count of
 * the subjects an account has asked about at the doors.
 *
 * Over a real in-memory database, with fake screeners that count their calls and answer what the
 * test sets (a clear by default). Every account, address, company name and entry id is made up.
 */
import { inspect } from "node:util";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { apiOnError } from "../../src/api/errors";
import { ApiError } from "../../src/errors";
import { LEGAL_BODY_SENTENCES, sentenceFor } from "../../src/legalBody/sentences";
import type { CompanyRecord } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  type ListEntry,
  SqliteScreeningRepository,
} from "../../src/persistence/screeningRepository";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import {
  DOOR_CHECK_CODES,
  DOOR_FRESH_MS,
  ScreeningPending,
  assertScreeningClear,
  ensureScreened,
  screenAtDoor,
  tenantHoldOf,
  withScreening,
} from "../../src/screening/screen";
import type { NameScreener, WalletScreener } from "../../src/screening/screeners";
import { openCheckedName } from "../../src/screening/sealedName";
import {
  type Subject,
  canonicalName,
  formedNamesOf,
  namesOfCompany,
  periodOf,
  subjectKey,
} from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { TEST_PII_RING } from "../helpers/customerCompanyFixtures";

/** A time, in unix milliseconds. */
const NOW = 1_795_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The account, as the session gives it (checksummed). */
const T = "0x00000000000000000000000000000000000000A1";
const WALLET_ADDRESS = "0xAbC0000000000000000000000000000000000B01";
const COMPANY_NAME = "Acme One DAO LLC";
const wallet: Subject = { kind: "wallet", address: WALLET_ADDRESS };
const name: Subject = { kind: "company_name", name: COMPANY_NAME };

/** What a fake answers: a verdict, or a hit with its entries (not partial unless said). */
type Answer = "clear" | "error" | { verdict: "hit"; matches: ListEntry[]; partial?: boolean };

const outcomeOf = (a: Answer): MatchOutcome =>
  a === "clear" || a === "error"
    ? { verdict: a, matches: [], partial: false }
    : { verdict: "hit", matches: a.matches, partial: a.partial ?? false };

function fakeNames() {
  const fake = {
    provider: "opensanctions" as const,
    scope: "default@logic-v2@0.8",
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
    scope: "default@logic-v2@0.8",
    calls: 0,
    next: "clear" as Answer,
    queries: [] as string[],
    async screenWallet(address: string): Promise<MatchOutcome> {
      fake.calls += 1;
      fake.queries.push(address);
      return outcomeOf(fake.next);
    },
  };
  return fake satisfies WalletScreener;
}

let db: ReturnType<typeof openDatabase>;
let clock: { now: number };
let fake: { names: ReturnType<typeof fakeNames>; wallets: ReturnType<typeof fakeWallets> };
let deps: ScreeningDeps & { repo: SqliteScreeningRepository };

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;
let spies: ReturnType<typeof vi.spyOn>[] = [];

/** The ops lines written during the test, parsed. */
function opsLines(): Record<string, unknown>[] {
  return spies
    .flatMap((s) => s.mock.calls.map((args) => args.map((a) => String(a)).join(" ")))
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => typeof l.opslog === "string");
}

beforeEach(() => {
  spies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  db = openDatabase(":memory:");
  migrate(db);
  clock = { now: NOW };
  fake = { names: fakeNames(), wallets: fakeWallets() };
  deps = {
    repo: new SqliteScreeningRepository(db),
    names: fake.names,
    wallets: fake.wallets,
    environment: "production",
    enforce: true,
    recheckMs: { name: 30 * DAY, wallet: DAY },
    maxAgeMs: { name: 36 * DAY, wallet: 7 * DAY },
    now: () => clock.now,
  };
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const confirm = (decides: number) =>
  deps.repo.appendDecision({
    decides,
    result: "confirmed",
    reasonCode: "listed_party",
    reason: "r",
    operator: "op",
    operatorOsUser: "u",
    at: clock.now,
  });
const clearHit = (decides: number) =>
  deps.repo.appendDecision({
    decides,
    result: "cleared",
    reasonCode: "not_the_listed_party",
    reason: "r",
    operator: "op",
    operatorOsUser: "u",
    at: clock.now,
  });

/** The refusal `run` throws, or a failure of the test when it throws none. */
function refusalOf(run: () => unknown): ApiError {
  try {
    run();
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("no refusal");
}

/** The names' screener answers when the test says so: `answer[i]` settles the i-th request. */
function heldAnswers(): ((outcome: MatchOutcome) => void)[] {
  const answer: ((outcome: MatchOutcome) => void)[] = [];
  fake.names.screenName = () => new Promise<MatchOutcome>((resolve) => answer.push(resolve));
  return answer;
}

describe("the gate and the checks", () => {
  test("a subject never checked is pending at the gate, and nothing is written", () => {
    expect(() => assertScreeningClear(deps, "production", T, [wallet])).toThrow(
      expect.objectContaining({ code: "request_check_pending", status: 503 }),
    );
    expect(deps.repo.list({ limit: 10 })).toEqual([]);
  });

  test("the provider is down: an error is never clear", async () => {
    fake.wallets.next = "error";
    await expect(screenAtDoor(deps, "production", T, [wallet])).rejects.toMatchObject({
      code: "request_check_pending",
    });
    expect(deps.repo.list({ limit: 10 })).toEqual([]);
  });

  test("the provider is down and the subject was cleared three days ago: the door passes", async () => {
    await screenAtDoor(deps, "production", T, [wallet]); // clear, at NOW
    clock.now = NOW + 3 * DAY;
    fake.wallets.next = "error";
    await expect(screenAtDoor(deps, "production", T, [wallet])).resolves.toBeUndefined();
    clock.now = NOW + 8 * DAY;
    await expect(screenAtDoor(deps, "production", T, [wallet])).rejects.toMatchObject({
      code: "request_check_pending",
    });
    // The provider was asked each time, and no error became a row.
    expect(fake.wallets.calls).toBe(3);
    expect(deps.repo.list({ limit: 10 })).toHaveLength(1);
  });

  test("a second door within a day calls the provider once", async () => {
    await screenAtDoor(deps, "production", T, [wallet]);
    clock.now = NOW + DAY - 1;
    await screenAtDoor(deps, "production", T, [wallet]);
    expect(fake.wallets.calls).toBe(1);
  });

  test("a hit holds every door of the account, writes one CRITICAL line with ids only, and is not sent again", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
    });
    expect(() => assertScreeningClear(deps, "production", T, [])).toThrow(
      expect.objectContaining({ code: "request_under_review" }),
    );
    expect(opsLines().filter((l) => l.opslog === "screening_hit")).toEqual([
      {
        opslog: "screening_hit",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        screeningId: 1,
        kind: "company_name",
        moment: "door",
      },
    ]);
    clock.now = NOW + 2 * DAY;
    await ensureScreened(deps, T, [name], "door");
    await ensureScreened(deps, T, [name], "operator");
    expect(fake.names.calls).toBe(1);
  });

  test("a confirmed hit answers not served", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
    });
    confirm(1);
    const refused = refusalOf(() => assertScreeningClear(deps, "production", T, [wallet]));
    expect([refused.code, refused.status, refused.message]).toEqual([
      "request_not_served",
      403,
      sentenceFor("request_not_served"),
    ]);
  });

  test("a cleared hit that returns with the same entries holds nobody and writes no CRITICAL line", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
    });
    const clearance = clearHit(1);
    clock.now = NOW + 2 * DAY;
    expect(await ensureScreened(deps, T, [name], "door")).toEqual({
      screened: 1,
      hits: 0,
      errors: 0,
    });
    expect(fake.names.calls).toBe(2);
    const latest = deps.repo.latestScreened(
      { tenantId: T, kind: "company_name", key: subjectKey(name) },
      "production",
    );
    expect([latest?.result, latest?.carriedFrom]).toEqual(["hit", clearance.screeningId]);
    expect(() => assertScreeningClear(deps, "production", T, [name])).not.toThrow();
    expect(opsLines().filter((l) => l.opslog === "screening_hit")).toHaveLength(1);
  });

  test("a partial hit is written as partial, and is never carried by an earlier clearance", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
    });
    clearHit(1);
    clock.now = NOW + 2 * DAY;
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }], partial: true };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
    });
    const latest = deps.repo.latestScreened(
      { tenantId: T, kind: "company_name", key: subjectKey(name) },
      "production",
    );
    expect([latest?.partial, latest?.carriedFrom]).toEqual([true, null]);
    expect(opsLines().filter((l) => l.opslog === "screening_hit")).toHaveLength(2);
  });

  test("the same name with other spaces and another case is the same subject", () => {
    expect(subjectKey({ kind: "company_name", name: "  Acme   Trading DAO LLC " })).toBe(
      subjectKey({ kind: "company_name", name: "ACME Trading dao llc" }),
    );
  });

  test("a changed name has no verdict", async () => {
    await screenAtDoor(deps, "production", T, [name]);
    expect(() =>
      assertScreeningClear(deps, "production", T, [
        { kind: "company_name", name: "Acme Two DAO LLC" },
      ]),
    ).toThrow(expect.objectContaining({ code: "request_check_pending" }));
  });

  test("withScreening checks what the door asked for, then runs the door again", async () => {
    let runs = 0;
    const out = await withScreening(deps, T, () => {
      runs += 1;
      assertScreeningClear(deps, "production", T, [wallet]);
      return "done";
    });
    expect([out, runs, fake.wallets.calls]).toEqual(["done", 2, 1]);
  });

  test("two requests at once write two clear rows and both pass", async () => {
    await expect(
      Promise.all([
        screenAtDoor(deps, "production", T, [wallet]),
        screenAtDoor(deps, "production", T, [wallet]),
      ]),
    ).resolves.toEqual([undefined, undefined]);
    const rows = deps.repo.list({ limit: 10 });
    expect(rows.map((r) => r.result)).toEqual(["clear", "clear"]);
  });

  test("two requests at once, a clear asked first and written after a hit: the hit holds, and only its decision lets the door by", async () => {
    const answer = heldAnswers();
    const first = ensureScreened(deps, T, [name], "door");
    const second = ensureScreened(deps, T, [name], "door");
    expect(answer).toHaveLength(2);
    answer[1]?.({ verdict: "hit", matches: [{ id: "e1", score: 0.9 }], partial: false });
    expect(await second).toEqual({ screened: 1, hits: 1, errors: 0 });
    answer[0]?.({ verdict: "clear", matches: [], partial: false });
    expect(await first).toEqual({ screened: 1, hits: 0, errors: 0 });
    // Newest first: the clear was written after the hit.
    expect(deps.repo.list({ limit: 10 }).map((r) => r.result)).toEqual(["clear", "hit"]);
    expect(deps.repo.tenantHold(T)).toBe("under_review");
    expect(deps.repo.listOpen().map((r) => r.screeningId)).toEqual([1]);
    const refused = refusalOf(() => assertScreeningClear(deps, "production", T, [name]));
    expect([refused.code, refused.status]).toEqual(["request_under_review", 409]);
    clearHit(1);
    expect(() => assertScreeningClear(deps, "production", T, [name])).not.toThrow();
  });

  test("two requests at once on a cleared name, the cleared entry asked first and written after a hit with a new entry: the new hit holds", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
    });
    const clearance = clearHit(1);
    clock.now = NOW + 2 * DAY;
    // A door and an operator's check at once.
    const answer = heldAnswers();
    const first = ensureScreened(deps, T, [name], "door");
    const second = ensureScreened(deps, T, [name], "operator");
    expect(answer).toHaveLength(2);
    answer[1]?.({
      verdict: "hit",
      matches: [
        { id: "e1", score: 0.9 },
        { id: "e2", score: 0.9 },
      ],
      partial: false,
    });
    expect(await second).toEqual({ screened: 1, hits: 1, errors: 0 });
    answer[0]?.({ verdict: "hit", matches: [{ id: "e1", score: 0.9 }], partial: false });
    expect(await first).toEqual({ screened: 1, hits: 0, errors: 0 });
    const latest = deps.repo.latestScreened(
      { tenantId: T, kind: "company_name", key: subjectKey(name) },
      "production",
    );
    expect([latest?.screeningId, latest?.carriedFrom]).toEqual([4, clearance.screeningId]);
    expect(deps.repo.tenantHold(T)).toBe("under_review");
    expect(deps.repo.listOpen().map((r) => r.screeningId)).toEqual([3]);
    expect(refusalOf(() => assertScreeningClear(deps, "production", T, [name])).code).toBe(
      "request_under_review",
    );
    expect(
      opsLines()
        .filter((l) => l.opslog === "screening_hit")
        .map((l) => l.screeningId),
    ).toEqual([1, 3]);
    // Held: neither a door nor an operator's check sends it again.
    await ensureScreened(deps, T, [name], "door");
    await ensureScreened(deps, T, [name], "operator");
    expect(answer).toHaveLength(2);
  });

  test("a sandbox reads nothing; a production door with no deps fails closed", () => {
    expect(() => assertScreeningClear(undefined, "sandbox", T, [wallet])).not.toThrow();
    expect(() => assertScreeningClear(undefined, "production", T, [wallet])).toThrow(
      expect.objectContaining({ code: "request_check_pending" }),
    );
    expect(opsLines()).toEqual([
      {
        opslog: "screening_not_wired",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
      },
    ]);
  });

  test("a sandbox whose deps do not enforce reads nothing; one with the switch on is gated", async () => {
    const off: ScreeningDeps = { ...deps, environment: "sandbox", enforce: false };
    expect(() => assertScreeningClear(off, "sandbox", T, [wallet])).not.toThrow();
    expect(await ensureScreened(off, T, [wallet], "door")).toEqual({
      screened: 0,
      hits: 0,
      errors: 0,
    });
    expect(fake.wallets.calls).toBe(0);
    const on: ScreeningDeps = { ...deps, environment: "sandbox" };
    expect(() => assertScreeningClear(on, "sandbox", T, [wallet])).toThrow(
      expect.objectContaining({ code: "request_check_pending" }),
    );
    await screenAtDoor(on, "sandbox", T, [wallet]);
    expect(deps.repo.list({ limit: 1 })[0]?.environment).toBe("sandbox");
  });

  test("a sandbox clear is no verdict on production: the production gate answers pending and asks again", async () => {
    // A clear the test screeners wrote, on a database that then runs as production.
    deps.repo.appendScreened({
      tenantId: T,
      kind: "wallet",
      key: WALLET_ADDRESS,
      moment: "door",
      provider: "sandbox",
      providerScope: null,
      result: "clear",
      matches: [],
      partial: false,
      environment: "sandbox",
      at: NOW,
    });
    expect(() => assertScreeningClear(deps, "production", T, [wallet])).toThrow(
      expect.objectContaining({ code: "request_check_pending", status: 503 }),
    );
    fake.wallets.next = "error";
    await expect(screenAtDoor(deps, "production", T, [wallet])).rejects.toMatchObject({
      code: "request_check_pending",
    });
    expect(fake.wallets.calls).toBe(1);
  });

  test("a production door whose deps do not enforce fails closed and says so", () => {
    const off: ScreeningDeps = { ...deps, enforce: false };
    expect(() => assertScreeningClear(off, "production", T, [])).toThrow(
      expect.objectContaining({ code: "request_check_pending" }),
    );
    expect(opsLines().map((l) => l.opslog)).toEqual(["screening_not_wired"]);
  });

  test("no ops line of this module carries a name, an address or the account", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    fake.wallets.next = "error";
    await expect(screenAtDoor(deps, "production", T, [name, wallet])).rejects.toMatchObject({
      code: "request_under_review",
    });
    expect(() => assertScreeningClear(undefined, "production", T, [name, wallet])).toThrow();
    const lines = opsLines();
    expect(lines.map((l) => l.opslog).sort()).toEqual(["screening_hit", "screening_not_wired"]);
    const text = JSON.stringify(lines).toLowerCase();
    for (const secret of [COMPANY_NAME, WALLET_ADDRESS, T, subjectKey(name), "acme"])
      expect(text).not.toContain(secret.toLowerCase());
  });

  test("a pending answer carries the code and the sentence only, and its subjects never print", async () => {
    const app = new Hono();
    app.onError(apiOnError);
    app.get("/door", () => {
      throw new ScreeningPending([name, wallet]);
    });
    const res = await app.request("/door");
    expect(res.status).toBe(503);
    const text = await res.text();
    const body = JSON.parse(text) as { error: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(["error"]);
    expect(Object.keys(body.error)).toEqual(["code", "message"]);
    expect(body.error).toEqual({
      code: "request_check_pending",
      message: sentenceFor("request_check_pending"),
    });
    // The subjects are the door's own to read, and never ride along when the error is printed.
    const err = new ScreeningPending([name, wallet]);
    expect(err.subjects).toEqual([name, wallet]);
    expect(err.details).toBeUndefined();
    const printed = `${inspect(err)} ${JSON.stringify(err)}`.toLowerCase();
    for (const secret of [COMPANY_NAME, WALLET_ADDRESS])
      expect(printed).not.toContain(secret.toLowerCase());
  });

  test("a company name is asked as a Company, the Guardian's name as a Person, a wallet as itself", async () => {
    const person: Subject = { kind: "person", name: "Ada Example" };
    expect(await ensureScreened(deps, T, [name, person, wallet], "recheck")).toEqual({
      screened: 3,
      hits: 0,
      errors: 0,
    });
    expect(fake.names.queries).toEqual([
      { schema: "Company", name: COMPANY_NAME },
      { schema: "Person", name: "Ada Example" },
    ]);
    expect(fake.wallets.queries).toEqual([WALLET_ADDRESS]);
    const rows = deps.repo.list({ limit: 10 });
    expect(rows.map((r) => [r.kind, r.key, r.moment, r.provider, r.providerScope]).sort()).toEqual(
      [
        ["company_name", subjectKey(name), "recheck", "opensanctions", "default@logic-v2@0.8"],
        ["person", "guardian", "recheck", "opensanctions", "default@logic-v2@0.8"],
        [
          "wallet",
          WALLET_ADDRESS.toLowerCase(),
          "recheck",
          "opensanctions",
          "default@logic-v2@0.8",
        ],
      ].sort(),
    );
  });

  test("a person is never passed to the gate", () => {
    expect(() =>
      assertScreeningClear(deps, "production", T, [{ kind: "person", name: "Ada Example" }]),
    ).toThrow(/person/);
  });

  test("the counts: a hit, a clear, an error and a missing screener; one key is asked once", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    const other: Subject = {
      kind: "wallet",
      address: "0xAbC0000000000000000000000000000000000B02",
    };
    fake.wallets.next = "clear";
    expect(
      await ensureScreened(
        deps,
        T,
        [name, wallet, { kind: "wallet", address: WALLET_ADDRESS.toLowerCase() }],
        "door",
      ),
    ).toEqual({ screened: 2, hits: 1, errors: 0 });
    expect(fake.wallets.calls).toBe(1);
    fake.wallets.next = "error";
    expect(await ensureScreened(deps, T, [other], "door")).toEqual({
      screened: 0,
      hits: 0,
      errors: 1,
    });
    const noWallets: ScreeningDeps = { ...deps, wallets: undefined };
    const third: Subject = {
      kind: "wallet",
      address: "0xAbC0000000000000000000000000000000000B03",
    };
    expect(await ensureScreened(noWallets, T, [third], "door")).toEqual({
      screened: 0,
      hits: 0,
      errors: 1,
    });
    expect(deps.repo.list({ limit: 10 })).toHaveLength(2);
  });

  test("a screener that throws is an error, never a throw and never a row", async () => {
    const throwing: ScreeningDeps = {
      ...deps,
      wallets: {
        provider: "opensanctions",
        scope: null,
        screenWallet: () => {
          throw new Error("boom");
        },
      },
    };
    expect(await ensureScreened(throwing, T, [wallet], "door")).toEqual({
      screened: 0,
      hits: 0,
      errors: 1,
    });
    await expect(screenAtDoor(throwing, "production", T, [wallet])).rejects.toMatchObject({
      code: "request_check_pending",
    });
    expect(deps.repo.list({ limit: 10 })).toEqual([]);
  });

  test("a held account's door asks the provider nothing new", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
    });
    await expect(screenAtDoor(deps, "production", T, [wallet])).rejects.toMatchObject({
      code: "request_under_review",
    });
    expect(fake.wallets.calls).toBe(0);
  });

  test("tenantHoldOf: none without deps or on a sandbox that does not enforce; the hold otherwise", async () => {
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_under_review",
    });
    expect(tenantHoldOf(undefined, "production", T)).toBe("none");
    expect(tenantHoldOf({ ...deps, enforce: false }, "sandbox", T)).toBe("none");
    expect(tenantHoldOf(deps, "production", T)).toBe("under_review");
    expect(tenantHoldOf({ ...deps, environment: "sandbox" }, "sandbox", T)).toBe("under_review");
    confirm(1);
    expect(tenantHoldOf(deps, "production", T.toLowerCase())).toBe("not_served");
  });
});

describe("the day a door trusts, and the periods", () => {
  test("a name cleared two days ago is checked again at a door, and left alone by a re-check", async () => {
    await screenAtDoor(deps, "production", T, [name]);
    expect(fake.names.calls).toBe(1);
    clock.now = NOW + 2 * DAY;
    await ensureScreened(deps, T, [name], "recheck");
    expect(fake.names.calls).toBe(1);
    await screenAtDoor(deps, "production", T, [name]);
    expect(fake.names.calls).toBe(2);
    expect(deps.repo.list({ limit: 1 })[0]?.moment).toBe("door");
  });

  test("a wallet cleared two days ago is checked again by a re-check with a one-day period", async () => {
    await screenAtDoor(deps, "production", T, [wallet]);
    expect(fake.wallets.calls).toBe(1);
    clock.now = NOW + 2 * DAY;
    expect(await ensureScreened(deps, T, [wallet], "recheck")).toEqual({
      screened: 1,
      hits: 0,
      errors: 0,
    });
    expect(fake.wallets.calls).toBe(2);
    expect(deps.repo.list({ limit: 1 })[0]?.moment).toBe("recheck");
  });

  test("a name cleared 20 days ago passes a door while the provider is down; at 37 days it is pending", async () => {
    await screenAtDoor(deps, "production", T, [name]);
    fake.names.next = "error";
    clock.now = NOW + 20 * DAY;
    await expect(screenAtDoor(deps, "production", T, [name])).resolves.toBeUndefined();
    clock.now = NOW + 37 * DAY;
    await expect(screenAtDoor(deps, "production", T, [name])).rejects.toMatchObject({
      code: "request_check_pending",
      status: 503,
    });
  });

  test("a sync door asks again for a verdict older than a day, then runs again", async () => {
    await screenAtDoor(deps, "production", T, [name]);
    clock.now = NOW + 2 * DAY;
    let runs = 0;
    const out = await withScreening(deps, T, () => {
      runs += 1;
      assertScreeningClear(deps, "production", T, [name]);
      return "done";
    });
    expect([out, runs, fake.names.calls]).toEqual(["done", 2, 2]);
  });

  test("a sync door with a verdict younger than a day asks nothing and runs once", async () => {
    await screenAtDoor(deps, "production", T, [name]);
    clock.now = NOW + HOUR;
    let runs = 0;
    const out = await withScreening(deps, T, () => {
      runs += 1;
      assertScreeningClear(deps, "production", T, [name]);
      return "done";
    });
    expect([out, runs, fake.names.calls]).toEqual(["done", 1, 1]);
  });

  test("the provider is down at a sync door and the name was cleared two days ago: the second run passes, nothing is written", async () => {
    await screenAtDoor(deps, "production", T, [name]);
    const before = deps.repo.list({ limit: 10 });
    clock.now = NOW + 2 * DAY;
    fake.names.next = "error";
    let runs = 0;
    const out = await withScreening(deps, T, async () => {
      runs += 1;
      await Promise.resolve();
      assertScreeningClear(deps, "production", T, [name]);
      return "done";
    });
    expect([out, runs, fake.names.calls]).toEqual(["done", 2, 2]);
    expect(deps.repo.list({ limit: 10 })).toEqual(before);
  });

  test("two gates in one wrapped run: the second gate's subject, not asked, is pending when its verdict is older than a day", async () => {
    await screenAtDoor(deps, "production", T, [name, wallet]); // both clear, at NOW
    clock.now = NOW + 2 * DAY; // the provider is up
    let runs = 0;
    const door = () =>
      withScreening(deps, T, () => {
        runs += 1;
        assertScreeningClear(deps, "production", T, [name]);
        assertScreeningClear(deps, "production", T, [wallet]);
        return "done";
      });
    const refused = await door().catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ScreeningPending);
    expect((refused as ScreeningPending).subjects).toEqual([wallet]);
    // The first gate's name was asked; the wallet, within its max age, was not, and is not let by.
    expect([runs, fake.names.calls, fake.wallets.calls]).toEqual([2, 2, 1]);
    // The next call asks for the wallet in its turn, and passes.
    runs = 0;
    await expect(door()).resolves.toBe("done");
    expect([runs, fake.names.calls, fake.wallets.calls]).toEqual([2, 2, 2]);
  });

  test("a subject asked in the first pass passes the second while the provider is down", async () => {
    await screenAtDoor(deps, "production", T, [wallet]);
    clock.now = NOW + 3 * DAY;
    fake.wallets.next = "error";
    let runs = 0;
    // The door spells the account in lower case: it is the same account.
    const out = await withScreening(deps, T, () => {
      runs += 1;
      assertScreeningClear(deps, "production", T.toLowerCase(), [
        { kind: "wallet", address: WALLET_ADDRESS.toLowerCase() },
      ]);
      return "done";
    });
    expect([out, runs, fake.wallets.calls]).toEqual(["done", 2, 2]);
    expect(deps.repo.list({ limit: 10 })).toHaveLength(1);
  });

  test("a different tenant in the second pass is not relaxed", async () => {
    const OTHER = "0x00000000000000000000000000000000000000B2";
    await screenAtDoor(deps, "production", T, [name]);
    await screenAtDoor(deps, "production", OTHER, [name]);
    clock.now = NOW + 2 * DAY;
    fake.names.next = "error";
    let runs = 0;
    const refused = await withScreening(deps, T, () => {
      runs += 1;
      assertScreeningClear(deps, "production", T, [name]);
      // The same name of another account: its verdict was not asked about at this door.
      assertScreeningClear(deps, "production", OTHER, [name]);
      return "done";
    }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ScreeningPending);
    expect(runs).toBe(2);
  });

  test("what screenAtDoor asked lets its own gate by, and no gate after it", async () => {
    await screenAtDoor(deps, "production", T, [wallet]);
    clock.now = NOW + 3 * DAY;
    fake.wallets.next = "error";
    await expect(screenAtDoor(deps, "production", T, [wallet])).resolves.toBeUndefined();
    expect(() => assertScreeningClear(deps, "production", T, [wallet])).toThrow(
      expect.objectContaining({ code: "request_check_pending" }),
    );
  });

  test("a second pass that is still pending answers the 503", async () => {
    fake.wallets.next = "error";
    let runs = 0;
    await expect(
      withScreening(deps, T, () => {
        runs += 1;
        assertScreeningClear(deps, "production", T, [wallet]);
      }),
    ).rejects.toBeInstanceOf(ScreeningPending);
    expect([runs, fake.wallets.calls]).toEqual([2, 1]);
  });

  test("withScreening passes any other refusal through, and runs once", async () => {
    let runs = 0;
    const other = new Error("another failure");
    await expect(
      withScreening(deps, T, () => {
        runs += 1;
        throw other;
      }),
    ).rejects.toBe(other);
    expect(runs).toBe(1);
  });

  test("a sync door called without its wrapper fails closed on a verdict older than a day", async () => {
    await screenAtDoor(deps, "production", T, [name]);
    clock.now = NOW + DOOR_FRESH_MS - 1;
    expect(() => assertScreeningClear(deps, "production", T, [name])).not.toThrow();
    clock.now = NOW + 2 * DAY;
    const refused = refusalOf(() => assertScreeningClear(deps, "production", T, [name]));
    expect([refused.code, refused.status]).toEqual(["request_check_pending", 503]);
    expect((refused as ScreeningPending).subjects).toEqual([name]);
  });

  test("an operator's check is never skipped for age, and never sends a held subject", async () => {
    await screenAtDoor(deps, "production", T, [wallet]);
    expect(fake.wallets.calls).toBe(1);
    await ensureScreened(deps, T, [wallet], "operator");
    expect(fake.wallets.calls).toBe(2);
    expect(deps.repo.list({ limit: 1 })[0]?.moment).toBe("operator");
    fake.wallets.next = { verdict: "hit", matches: [] };
    expect(await ensureScreened(deps, T, [wallet], "operator")).toEqual({
      screened: 1,
      hits: 1,
      errors: 0,
    });
    expect(fake.wallets.calls).toBe(3);
    await ensureScreened(deps, T, [wallet], "operator");
    expect(fake.wallets.calls).toBe(3);
  });

  test("a check by hand writes who ran it on each verdict it writes, and no other moment does", async () => {
    const by = { operator: "ops.one", operatorOsUser: "deploy" };
    await ensureScreened(deps, T, [wallet, name], "operator", by);
    expect(
      deps.repo.list({ limit: 2 }).map((r) => [r.moment, r.operator, r.operatorOsUser]),
    ).toEqual([
      ["operator", "ops.one", "deploy"],
      ["operator", "ops.one", "deploy"],
    ]);
    clock.now = NOW + 2 * DAY;
    await ensureScreened(deps, T, [wallet], "door", by);
    expect(deps.repo.list({ limit: 1 })[0]).toMatchObject({
      moment: "door",
      operator: null,
      operatorOsUser: null,
    });
  });
});

describe("the subjects", () => {
  test("a wallet's key is its address in lower case; the Guardian's is one word; a name's is a digest", () => {
    expect(subjectKey(wallet)).toBe(WALLET_ADDRESS.toLowerCase());
    expect(subjectKey({ kind: "person", name: "Ada Example" })).toBe("guardian");
    expect(subjectKey(name)).toMatch(/^[0-9a-f]{64}$/);
    expect(subjectKey(name)).not.toBe(subjectKey({ kind: "company_name", name: "Acme Two" }));
    expect(canonicalName("  Acme \t One\n DAO  LLC ")).toBe("Acme One DAO LLC");
  });

  test("names and the Guardian's name share the names' period; wallets have their own", () => {
    expect([periodOf("company_name"), periodOf("person"), periodOf("wallet")]).toEqual([
      "name",
      "name",
      "wallet",
    ]);
  });

  const formed = (over: Partial<CompanyRecord> = {}) =>
    ({
      provider: "doola",
      legalNameFiled: null,
      nameOptions: [
        { name: "Acme", entityTypeEnding: "LLC", position: 1 },
        { name: "Acme LLC", entityTypeEnding: "LLC", position: 2 },
        { name: "Bolt Works", entityTypeEnding: "LLC", position: 3 },
      ],
      ...over,
    }) as CompanyRecord;

  test("a formed company's names are its candidates as they would be filed, or its filed name", () => {
    expect(formedNamesOf(formed().nameOptions)).toEqual(["Acme LLC", "Acme LLC", "Bolt Works LLC"]);
    expect(namesOfCompany(formed(), undefined)).toEqual(["Acme LLC", "Acme LLC", "Bolt Works LLC"]);
    expect(namesOfCompany(formed({ legalNameFiled: "Bolt Works LLC" }), undefined)).toEqual([
      "Bolt Works LLC",
    ]);
  });

  test("a customer's own company's name is the declared name, or the name its row holds", () => {
    const own = formed({
      provider: "customer",
      nameOptions: [{ name: "Acme Holdings DAO LLC", entityTypeEnding: "", position: 1 }],
    });
    expect(namesOfCompany(own, { companyName: "Acme Holdings, DAO LLC" })).toEqual([
      "Acme Holdings, DAO LLC",
    ]);
    expect(namesOfCompany(own, undefined)).toEqual(["Acme Holdings DAO LLC"]);
    expect(namesOfCompany({ ...own, nameOptions: [] }, undefined)).toEqual([]);
  });
});

describe("the four sentences", () => {
  const FOUR = {
    request_under_review:
      "We are checking this request by hand, which can take up to two working days. Nothing was changed, and there is nothing you need to do for now.",
    request_not_served:
      "We cannot offer this service for this request. If you think this is a mistake, write to us.",
    country_not_served: "We cannot offer this service for an address in this country.",
    request_check_pending:
      "A check on this request could not be finished just now, and nothing was changed: try again in a few minutes.",
  };

  test("each of the four sentences is under 200 characters and names no list", () => {
    for (const [code, words] of Object.entries(FOUR)) {
      expect(LEGAL_BODY_SENTENCES[code], code).toBe(words);
      const sentence = sentenceFor(code);
      expect(sentence.length, code).toBeLessThan(200);
      expect(sentence, code).not.toMatch(/sanction|watchlist|screening|list|\u2014/i);
      expect(code).not.toMatch(/sanction|watchlist|screening|list/i);
    }
  });

  test("the refusals carry their code's sentence and status", async () => {
    const pending = new ScreeningPending([wallet]);
    expect([pending.code, pending.status, pending.message]).toEqual([
      "request_check_pending",
      503,
      FOUR.request_check_pending,
    ]);
    fake.wallets.next = { verdict: "hit", matches: [] };
    await expect(screenAtDoor(deps, "production", T, [wallet])).rejects.toMatchObject({
      code: "request_under_review",
      status: 409,
      message: FOUR.request_under_review,
    });
  });
});

describe("the name a hit checked", () => {
  const HIT: Answer = { verdict: "hit", matches: [{ id: "NK-1", score: 0.9 }] };
  /** 301 characters: one more than a sealed name may hold. */
  const LONG_NAME = `Acme ${"x".repeat(288)} DAO LLC`;
  const sealedCount = () =>
    (db.prepare("SELECT COUNT(*) AS n FROM screening_names").get() as { n: number }).n;
  const notKept = () => opsLines().filter((l) => l.opslog === "screening_name_not_kept");
  const openHit = (i = 0) => {
    const hit = deps.repo.listOpen()[i];
    if (hit === undefined) throw new Error("no open hit");
    return hit;
  };

  beforeEach(() => {
    deps = { ...deps, pii: TEST_PII_RING };
    fake.names.next = HIT;
  });

  test("a company name's hit at a door keeps the name sealed, and neither its row nor its ops line holds it", async () => {
    await ensureScreened(deps, T, [name], "door");
    const hit = openHit();
    const kept = deps.repo.sealedNameOf(hit.screeningId);
    expect(kept?.sealedAt).toBe(NOW);
    expect(openCheckedName(TEST_PII_RING, hit, kept!.sealed)).toBe(COMPANY_NAME);
    expect(kept!.sealed.ciphertext.includes(Buffer.from("Acme"))).toBe(false);
    expect(JSON.stringify(opsLines())).not.toContain("Acme");
    expect(JSON.stringify(db.prepare("SELECT * FROM screenings").all())).not.toContain("Acme");
    expect(notKept()).toEqual([]);
  });

  test("a hit at a re-check and a hit at an operator's check keep the name too", async () => {
    await ensureScreened(deps, T, [{ kind: "company_name", name: "Acme Two DAO LLC" }], "recheck");
    await ensureScreened(
      deps,
      T,
      [{ kind: "company_name", name: "Acme Three DAO LLC" }],
      "operator",
    );
    expect([openHit(0).moment, openHit(1).moment]).toEqual(["recheck", "operator"]);
    expect(deps.repo.sealedNameOf(openHit(0).screeningId)).toBeDefined();
    expect(deps.repo.sealedNameOf(openHit(1).screeningId)).toBeDefined();
  });

  test("with no keyring the hit holds all the same, and no name is kept", async () => {
    const { pii: _pii, ...withoutKey } = deps;
    deps = withoutKey;
    await ensureScreened(deps, T, [name], "door");
    expect(deps.repo.tenantHold(T)).toBe("under_review");
    expect(sealedCount()).toBe(0);
    expect(notKept()).toEqual([]);
  });

  test("a name that cannot be sealed still holds, and one warning line says so with ids only", async () => {
    expect(LONG_NAME).toHaveLength(301);
    await ensureScreened(deps, T, [{ kind: "company_name", name: LONG_NAME }], "door");
    expect(deps.repo.tenantHold(T)).toBe("under_review");
    expect(sealedCount()).toBe(0);
    expect(notKept()).toEqual([
      {
        opslog: "screening_name_not_kept",
        at: expect.any(String),
        level: "warn",
        screeningId: openHit().screeningId,
        kind: "company_name",
        moment: "door",
      },
    ]);
    expect(JSON.stringify(notKept())).not.toContain(LONG_NAME.slice(0, 20));
  });

  test("a wallet's hit and the Guardian's hit keep nothing", async () => {
    fake.wallets.next = { verdict: "hit", matches: [{ id: "NK-2", score: 0.9 }] };
    await ensureScreened(deps, T, [wallet], "door");
    await ensureScreened(deps, T, [{ kind: "person", name: "Ada Example" }], "recheck");
    expect(deps.repo.listOpen().map((h) => h.kind)).toEqual(["wallet", "person"]);
    expect(sealedCount()).toBe(0);
    expect(notKept()).toEqual([]);
  });

  test("a cleared name that comes back with the same entries is carried, and no name is kept or needed", async () => {
    await ensureScreened(deps, T, [name], "door");
    const hit = openHit();
    clearHit(hit.screeningId);
    expect(sealedCount()).toBe(0);
    clock.now += 31 * DAY;
    expect(await ensureScreened(deps, T, [name], "recheck")).toEqual({
      screened: 1,
      hits: 0,
      errors: 0,
    });
    expect(deps.repo.tenantHold(T)).toBe("none");
    expect(sealedCount()).toBe(0);
    expect(
      opsLines()
        .filter((l) => l.opslog === "screening_hit")
        .map((l) => l.screeningId),
    ).toEqual([hit.screeningId]);
    expect(notKept()).toEqual([]);
  });
});

describe("the day's count at the doors", () => {
  const nameN = (i: number): Subject => ({ kind: "company_name", name: `Count Test ${i} DAO LLC` });
  const tooMany = {
    code: "request_too_many",
    status: 429,
    message: LEGAL_BODY_SENTENCES.request_too_many,
  };

  test("the fiftieth new subject of a day is asked and the fifty-first is refused 429 request_too_many, with nothing asked and nothing written", async () => {
    for (let i = 0; i < 50; i += 1) await ensureScreened(deps, T, [nameN(i)], "door");
    expect(fake.names.calls).toBe(50);
    await expect(ensureScreened(deps, T, [nameN(50)], "door")).rejects.toMatchObject(tooMany);
    await expect(screenAtDoor(deps, "production", T, [nameN(50)])).rejects.toMatchObject(tooMany);
    await expect(
      withScreening(deps, T, () => assertScreeningClear(deps, "production", T, [nameN(50)])),
    ).rejects.toMatchObject(tooMany);
    expect(fake.names.calls).toBe(50);
    expect(deps.repo.list({ limit: 200 })).toHaveLength(50);
  });

  test("a door whose subjects do not all fit asks none of them", async () => {
    for (let i = 0; i < 48; i += 1) await ensureScreened(deps, T, [nameN(i)], "door");
    await expect(
      ensureScreened(deps, T, [wallet, nameN(48), nameN(49)], "door"),
    ).rejects.toMatchObject(tooMany);
    expect([fake.names.calls, fake.wallets.calls]).toEqual([48, 0]);
    expect(await ensureScreened(deps, T, [nameN(48), nameN(49)], "door")).toEqual({
      screened: 2,
      hits: 0,
      errors: 0,
    });
  });

  test("the count is the account's own, of the last 24 hours, of the doors only", async () => {
    const OTHER = "0x00000000000000000000000000000000000000B2";
    for (let i = 0; i < 50; i += 1) await ensureScreened(deps, T, [nameN(i)], "door");
    expect(await ensureScreened(deps, OTHER, [nameN(50)], "door")).toMatchObject({ screened: 1 });
    expect(await ensureScreened(deps, T, [nameN(51)], "recheck")).toMatchObject({ screened: 1 });
    expect(await ensureScreened(deps, T, [nameN(52)], "operator")).toMatchObject({ screened: 1 });
    await expect(ensureScreened(deps, T, [nameN(53)], "door")).rejects.toMatchObject(tooMany);
    clock.now = NOW + DAY + 1;
    expect(await ensureScreened(deps, T, [nameN(53)], "door")).toMatchObject({ screened: 1 });
  });

  test("a subject with a verdict of today costs nothing: an account at its count still passes the names it asked today", async () => {
    for (let i = 0; i < 50; i += 1) await ensureScreened(deps, T, [nameN(i)], "door");
    await expect(
      screenAtDoor(deps, "production", T, [nameN(0), nameN(49)]),
    ).resolves.toBeUndefined();
    expect(fake.names.calls).toBe(50);
  });

  test("sixty requests at once with sixty new names: fifty are asked, ten are refused", async () => {
    const settled = await Promise.allSettled(
      Array.from({ length: 60 }, (_, i) => ensureScreened(deps, T, [nameN(i)], "door")),
    );
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(50);
    expect(settled.filter((s) => s.status === "rejected")).toHaveLength(10);
    expect(fake.names.calls).toBe(50);
  });

  test("an answer that is no verdict is not counted, and gives its place back", async () => {
    fake.names.next = "error";
    for (let i = 0; i < 60; i += 1)
      expect(await ensureScreened(deps, T, [nameN(i)], "door")).toEqual({
        screened: 0,
        hits: 0,
        errors: 1,
      });
    expect(fake.names.calls).toBe(60);
  });

  test("a held account is answered its hold, not the day's count, and nothing is asked", async () => {
    for (let i = 0; i < 49; i += 1) await ensureScreened(deps, T, [nameN(i)], "door");
    fake.names.next = { verdict: "hit", matches: [{ id: "e1", score: 0.9 }] };
    expect(await ensureScreened(deps, T, [nameN(49)], "door")).toMatchObject({ hits: 1 });
    fake.names.next = "clear";
    expect(fake.names.calls).toBe(50);
    expect(deps.repo.listOpen().map((r) => r.screeningId)).toEqual([50]);
    // Two names never asked: either would pass the day's count.
    const fresh = [nameN(60), nameN(61)];
    const doors = [
      () => screenAtDoor(deps, "production", T, fresh),
      () => withScreening(deps, T, () => assertScreeningClear(deps, "production", T, fresh)),
    ];

    for (const door of doors)
      await expect(door()).rejects.toMatchObject({ code: "request_under_review", status: 409 });
    confirm(50);
    for (const door of doors)
      await expect(door()).rejects.toMatchObject({ code: "request_not_served", status: 403 });

    expect(fake.names.calls).toBe(50);
    expect(deps.repo.list({ limit: 200 })).toHaveLength(51);
    expect(opsLines().filter((l) => l.opslog === "screening_door_count_reached")).toEqual([]);
  });

  test("the first refusal of an hour writes one CRITICAL line with the count and nothing of the account", async () => {
    for (let i = 0; i < 50; i += 1) await ensureScreened(deps, T, [nameN(i)], "door");
    for (let i = 0; i < 3; i += 1)
      await expect(ensureScreened(deps, T, [nameN(60 + i)], "door")).rejects.toMatchObject(tooMany);
    const said = () => opsLines().filter((l) => l.opslog === "screening_door_count_reached");
    expect(said()).toEqual([
      {
        opslog: "screening_door_count_reached",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        moment: "door",
        count: 50,
      },
    ]);
    expect(JSON.stringify(said()).toLowerCase()).not.toContain(T.toLowerCase().slice(2, 12));
    clock.now = NOW + HOUR;
    await expect(ensureScreened(deps, T, [nameN(70)], "door")).rejects.toMatchObject(tooMany);
    expect(said()).toHaveLength(2);
  });

  test("the door codes are five, and the fifth sentence holds no word a customer must not read", () => {
    expect(DOOR_CHECK_CODES.has("request_too_many")).toBe(true);
    expect([...DOOR_CHECK_CODES].sort()).toEqual([
      "country_not_served",
      "request_check_pending",
      "request_not_served",
      "request_too_many",
      "request_under_review",
    ]);
    expect(LEGAL_BODY_SENTENCES.request_too_many).not.toMatch(
      /sanction|watchlist|screening|\blist|limit/i,
    );
  });
});
