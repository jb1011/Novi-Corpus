/**
 * The screenings table and its repository: every check of a name or a wallet, and every operator's
 * decision on a possible match, is one append-only row, and a subject's state is what its rows
 * add up to.
 *
 * Over a real in-memory database. Every account and address is a placeholder, every entry id an
 * invention.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  MAX_ENTRIES,
  type NewScreened,
  ScreeningDecisionRefused,
  SqliteScreeningRepository,
} from "../../src/persistence/screeningRepository";

/** A time, in unix milliseconds. */
const NOW = 1_795_000_000_000;
const WEEK = 7 * 24 * 60 * 60 * 1000;

const ref = {
  tenantId: "0xAbC0000000000000000000000000000000000001",
  kind: "wallet" as const,
  key: "0xDEF0000000000000000000000000000000000002",
};
const OTHER_TENANT = "0x00000000000000000000000000000000000000a2";

let db: Database.Database;
let repo: SqliteScreeningRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteScreeningRepository(db);
});
afterEach(() => db.close());

const screened = (over: Partial<NewScreened> = {}) =>
  repo.appendScreened({
    ...ref,
    moment: "door",
    provider: "sandbox",
    providerScope: null,
    result: "clear",
    matches: [],
    partial: false,
    environment: "production",
    at: NOW,
    ...over,
  });
const decide = (decides: number, result: "cleared" | "confirmed", at = NOW) =>
  repo.appendDecision({
    decides,
    result,
    reasonCode: "not_the_listed_party",
    reason: "r",
    operator: "op",
    operatorOsUser: "u",
    at,
  });
const identityHit = (tenantId = ref.tenantId) =>
  repo.appendScreened({
    tenantId,
    kind: "person",
    key: "guardian",
    moment: "identity_check",
    provider: "opensanctions",
    providerScope: "default/logic-v2/0.8",
    result: "hit",
    matches: [],
    partial: false,
    environment: "production",
    at: NOW,
  });

const rowsOf = () => db.prepare("SELECT * FROM screenings ORDER BY screening_id").all();
const rawInsert = (verb: string, id: number) =>
  db
    .prepare(
      `${verb} INTO screenings
         (screening_id, act, tenant_id, subject_kind, subject_key, moment, provider, result,
          environment, at)
       VALUES (?, 'screened', '0xabc', 'wallet', '0xdef', 'door', 'sandbox', 'clear', 'production', ?)`,
    )
    .run(id, NOW);

describe("the database keeps the rows as they were written", () => {
  test("the table refuses an update and a delete", () => {
    screened();
    const before = rowsOf();
    expect(() => db.prepare("UPDATE screenings SET at = 1").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM screenings").run()).toThrow(/append-only/);
    expect(rowsOf()).toEqual(before);
  });

  test("an insert over row 1, a REPLACE among them, is refused", () => {
    screened();
    const before = rowsOf();
    for (const verb of ["INSERT OR REPLACE", "REPLACE", "INSERT OR IGNORE", "INSERT"])
      expect(() => rawInsert(verb, 1), verb).toThrow(/append-only/);
    expect(rowsOf()).toEqual(before);
  });

  test("an id is positive, and an id written out by hand is at most the next one", () => {
    for (const id of [-1, 0]) expect(() => rawInsert("INSERT", id), String(id)).toThrow(/CHECK/);
    screened();
    for (const id of [3, 1000])
      expect(() => rawInsert("INSERT", id), String(id)).toThrow(/ids are assigned in order/);
    expect(rawInsert("INSERT", 2).changes).toBe(1);
    expect(screened().screeningId).toBe(3);
  });

  test("a clear row cannot be partial", () => {
    expect(() => screened({ partial: true })).toThrow(/^screening: /);
    expect(() => screened({ partial: "yes" as unknown as boolean })).toThrow(/^screening: /);
    expect(rowsOf()).toEqual([]);
    const rawScreened = (result: string, partial: number) =>
      db
        .prepare(
          `INSERT INTO screenings
             (act, tenant_id, subject_kind, subject_key, moment, provider, result, matches,
              partial, environment, at)
           VALUES ('screened', '0xabc', 'wallet', '0xdef', 'door', 'sandbox', ?, ?, ?,
                   'production', ?)`,
        )
        .run(result, result === "hit" ? "[]" : null, partial, NOW);
    expect(() => rawScreened("clear", 1)).toThrow(/CHECK/);
    expect(() => rawScreened("hit", 2)).toThrow(/CHECK/);
    expect(rawScreened("hit", 1).changes).toBe(1);
    expect(() =>
      db
        .prepare(
          `INSERT INTO screenings
             (act, tenant_id, subject_kind, subject_key, result, decides, reason_code, reason,
              operator, operator_os_user, partial, environment, at)
           VALUES ('decided', '0xabc', 'wallet', '0xdef', 'cleared', 1, 'test_subject', 'r',
                   'op', 'u', 1, 'production', ?)`,
        )
        .run(NOW),
    ).toThrow(/CHECK/);
    expect(repo.find(1)?.partial).toBe(true);
    expect(screened().partial).toBe(false);
  });
});

describe("what a subject's rows add up to", () => {
  test("no row, then a clear row, then a row too old", () => {
    expect(repo.subjectState(ref, "production", NOW, WEEK)).toBe("pending");
    screened();
    expect(repo.subjectState(ref, "production", NOW, WEEK)).toBe("clear");
    expect(repo.subjectState(ref, "production", NOW + WEEK, WEEK)).toBe("clear");
    expect(repo.subjectState(ref, "production", NOW + WEEK + 1, WEEK)).toBe("pending");
  });

  test("an age that cannot be computed is never clear: it reads pending", () => {
    screened();
    expect(repo.subjectState(ref, "production", NOW, Number.NaN)).toBe("pending");
    expect(repo.subjectState(ref, "production", NOW, undefined as unknown as number)).toBe(
      "pending",
    );
    expect(repo.subjectState(ref, "production", Number.NaN, WEEK)).toBe("pending");
    expect(repo.subjectState(ref, "production", NOW, Number.POSITIVE_INFINITY)).toBe("pending");
    expect(repo.subjectState(ref, "production", Number.NEGATIVE_INFINITY, WEEK)).toBe("pending");
    // A hold does not depend on the time: it stands whatever the age given.
    screened({ result: "hit", matches: [], at: NOW + 1 });
    expect(repo.subjectState(ref, "production", NOW, Number.NaN)).toBe("under_review");
  });

  test("one address in two spellings is one subject", () => {
    screened();
    expect(
      repo.subjectState(
        { ...ref, tenantId: ref.tenantId.toLowerCase(), key: ref.key.toLowerCase() },
        "production",
        NOW,
        WEEK,
      ),
    ).toBe("clear");
    expect(
      repo.latestScreened({ ...ref, key: ref.key.toUpperCase().replace("0X", "0x") }, "production"),
    ).toEqual(repo.find(1));
    expect(repo.find(1)).toMatchObject({
      tenantId: ref.tenantId.toLowerCase(),
      key: ref.key.toLowerCase(),
    });
  });

  test("a hit holds until it is cleared, and a confirmation stays", () => {
    const hit = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }] });
    expect(repo.subjectState(ref, "production", NOW, WEEK)).toBe("under_review");
    expect(repo.tenantHold(ref.tenantId)).toBe("under_review");
    decide(hit.screeningId, "confirmed");
    expect(repo.tenantHold(ref.tenantId)).toBe("not_served");
    screened({ at: NOW + 1 }); // a later clear verdict does not lift a confirmation
    expect(repo.subjectState(ref, "production", NOW + 1, WEEK)).toBe("not_served");
    decide(hit.screeningId, "cleared", NOW + 2);
    expect(repo.subjectState(ref, "production", NOW + 2, WEEK)).toBe("clear");
    expect(repo.tenantHold(ref.tenantId)).toBe("none");
  });

  test("a hit holds however old it is, and another account is not held by it", () => {
    screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }] });
    expect(repo.subjectState(ref, "production", NOW + 10 * WEEK, WEEK)).toBe("under_review");
    expect(repo.tenantHold(OTHER_TENANT)).toBe("none");
  });

  test("a cleared hit that comes back with the same entries is carried; one new entry holds again", () => {
    const hit = screened({
      result: "hit",
      matches: [
        { id: "e1", score: 0.9 },
        { id: "e2", score: 0.85 },
      ],
    });
    const cleared = decide(hit.screeningId, "cleared");
    expect(
      screened({ result: "hit", matches: [{ id: "e2", score: 0.86 }], at: NOW + 1 }).carriedFrom,
    ).toBe(cleared.screeningId);
    expect(repo.subjectState(ref, "production", NOW + 1, WEEK)).toBe("clear");
    expect(
      screened({
        result: "hit",
        matches: [
          { id: "e2", score: 0.86 },
          { id: "e3", score: 0.9 },
        ],
        at: NOW + 2,
      }).carriedFrom,
    ).toBeNull();
    expect(repo.subjectState(ref, "production", NOW + 2, WEEK)).toBe("under_review");
  });

  test("the entries of every cleared hit of the subject carry, and the latest clearance is named", () => {
    const first = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }] });
    decide(first.screeningId, "cleared");
    const second = screened({ result: "hit", matches: [{ id: "e2", score: 0.9 }], at: NOW + 1 });
    const latest = decide(second.screeningId, "cleared", NOW + 1);
    const both = screened({
      result: "hit",
      matches: [
        { id: "e1", score: 0.9 },
        { id: "e2", score: 0.9 },
      ],
      at: NOW + 2,
    });
    expect(both.carriedFrom).toBe(latest.screeningId);
    // A clearance taken back by a confirmation covers nothing any more.
    decide(second.screeningId, "confirmed", NOW + 3);
    expect(
      screened({ result: "hit", matches: [{ id: "e2", score: 0.9 }], at: NOW + 4 }).carriedFrom,
    ).toBeNull();
  });

  test("a hit with no entry id is never carried", () => {
    const hit = screened({ result: "hit", matches: [] });
    decide(hit.screeningId, "cleared");
    expect(screened({ result: "hit", matches: [], at: NOW + 1 }).carriedFrom).toBeNull();
    expect(repo.subjectState(ref, "production", NOW + 1, WEEK)).toBe("under_review");
  });

  test("a partial hit whose every entry was cleared before is not carried and holds the account", () => {
    const hit = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }] });
    decide(hit.screeningId, "cleared");
    const partial = screened({
      result: "hit",
      matches: [{ id: "e1", score: 0.9 }],
      partial: true,
      at: NOW + 1,
    });
    expect(partial.carriedFrom).toBeNull();
    expect(partial.partial).toBe(true);
    expect(repo.find(partial.screeningId)?.partial).toBe(true);
    expect(repo.subjectState(ref, "production", NOW + 1, WEEK)).toBe("under_review");
    expect(repo.tenantHold(ref.tenantId)).toBe("under_review");
    expect(repo.listOpen().map((r) => r.screeningId)).toEqual([partial.screeningId]);
    // Once it is cleared in turn, the same entries in a complete hit are carried as before.
    const cleared = decide(partial.screeningId, "cleared", NOW + 2);
    const complete = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }], at: NOW + 3 });
    expect([complete.carriedFrom, complete.partial]).toEqual([cleared.screeningId, false]);
  });

  test("a sandbox clear is no verdict on production", () => {
    const sandboxClear = screened({ environment: "sandbox" });
    expect(repo.latestScreened(ref, "production")).toBeUndefined();
    expect(repo.subjectState(ref, "production", NOW, WEEK)).toBe("pending");
    // The sandbox reads its own.
    expect(repo.latestScreened(ref, "sandbox")).toEqual(sandboxClear);
    expect(repo.subjectState(ref, "sandbox", NOW, WEEK)).toBe("clear");
    // A production verdict is production's, whatever came on the sandbox after it.
    const productionClear = screened({ at: NOW + 1 });
    screened({ environment: "sandbox", at: NOW + 2 });
    expect(repo.latestScreened(ref, "production")).toEqual(productionClear);
  });

  test("a sandbox hit holds on production too: a stray hold fails closed", () => {
    screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }], environment: "sandbox" });
    expect(repo.subjectState(ref, "production", NOW, WEEK)).toBe("under_review");
    expect(repo.tenantHold(ref.tenantId)).toBe("under_review");
    // A production clear does not lift a hit of the sandbox, nor a sandbox clear one of production.
    screened({ at: NOW + 1 });
    expect(repo.subjectState(ref, "production", NOW + 1, WEEK)).toBe("under_review");
    const other = { ...ref, key: "0x0000000000000000000000000000000000000b04" };
    screened({ ...other, result: "hit", matches: [{ id: "e2", score: 0.9 }], at: NOW + 2 });
    screened({ ...other, environment: "sandbox", at: NOW + 3 });
    expect(repo.subjectState(other, "production", NOW + 3, WEEK)).toBe("under_review");
    expect(repo.listOpen()).toHaveLength(2);
  });

  test("another subject's clearance carries nothing", () => {
    const hit = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }] });
    decide(hit.screeningId, "cleared");
    const other = { ...ref, key: "0x0000000000000000000000000000000000000b03" };
    expect(
      screened({ ...other, result: "hit", matches: [{ id: "e1", score: 0.9 }] }).carriedFrom,
    ).toBeNull();
    expect(repo.subjectState(other, "production", NOW, WEEK)).toBe("under_review");
  });
});

describe("an operator's decision", () => {
  test("the same decision twice is refused, the opposite one is taken", () => {
    const hit = screened({ result: "hit", matches: [] });
    decide(hit.screeningId, "cleared");
    expect(() => decide(hit.screeningId, "cleared")).toThrow(
      `refusing: hit ${hit.screeningId} is already cleared`,
    );
    expect(decide(hit.screeningId, "confirmed", NOW + 1).result).toBe("confirmed");
    expect(() => decide(hit.screeningId, "confirmed", NOW + 2)).toThrow(
      `refusing: hit ${hit.screeningId} is already confirmed`,
    );
    expect(repo.latestDecision(hit.screeningId)?.result).toBe("confirmed");
  });

  test("a decision is refused on a clear row, a carried hit and an identity check's hit", () => {
    const clear = screened();
    expect(() => decide(clear.screeningId, "cleared")).toThrow(ScreeningDecisionRefused);
    const hit = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }], at: NOW + 1 });
    decide(hit.screeningId, "cleared");
    const carried = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }], at: NOW + 2 });
    expect(carried.carriedFrom).not.toBeNull();
    expect(() => decide(carried.screeningId, "confirmed")).toThrow(ScreeningDecisionRefused);
    const record = identityHit();
    expect(() => decide(record.screeningId, "cleared")).toThrow(ScreeningDecisionRefused);
    expect(() => decide(record.screeningId, "cleared")).toThrow(
      /^refusing: this hit is decided on the identity record$/,
    );
    expect(repo.latestDecision(clear.screeningId)).toBeUndefined();
    expect(repo.latestDecision(carried.screeningId)).toBeUndefined();
    expect(repo.latestDecision(record.screeningId)).toBeUndefined();
  });

  test("a decision on an id that is no hit is refused, and its message starts with refusing", () => {
    const hit = screened({ result: "hit", matches: [] });
    const decision = decide(hit.screeningId, "cleared");
    for (const id of [decision.screeningId, 999]) {
      expect(() => decide(id, "confirmed"), String(id)).toThrow(ScreeningDecisionRefused);
      expect(() => decide(id, "confirmed"), String(id)).toThrow(/^refusing: /);
    }
    expect(repo.list({ limit: 10 })).toHaveLength(2);
  });

  test("a decision copies the hit's account, kind, key and deployment", () => {
    const hit = screened({ result: "hit", matches: [], environment: "sandbox" });
    const decision = decide(hit.screeningId, "confirmed");
    expect(decision).toEqual({
      screeningId: 2,
      act: "decided",
      tenantId: ref.tenantId.toLowerCase(),
      kind: "wallet",
      key: ref.key.toLowerCase(),
      moment: null,
      provider: null,
      providerScope: null,
      result: "confirmed",
      matches: [],
      partial: false,
      carriedFrom: null,
      decides: hit.screeningId,
      reasonCode: "not_the_listed_party",
      reason: "r",
      operator: "op",
      operatorOsUser: "u",
      environment: "sandbox",
      at: NOW,
    });
    expect(repo.find(2)).toEqual(decision);
    expect(repo.latestDecision(hit.screeningId)).toEqual(decision);
  });

  test("a decision without an operator's name, a reason code or a reason is refused, and nothing is written", () => {
    const hit = screened({ result: "hit", matches: [] });
    const good = {
      decides: hit.screeningId,
      result: "cleared" as const,
      reasonCode: "not_the_listed_party",
      reason: "r",
      operator: "op",
      operatorOsUser: "u",
      at: NOW,
    };
    for (const bad of [
      { operator: "Op Name" },
      { operatorOsUser: "" },
      { reasonCode: "Not A Code" },
      { reason: "" },
      { reason: "line\nbreak" },
      { reason: "x".repeat(301) },
      { at: -1 },
    ])
      expect(() => repo.appendDecision({ ...good, ...bad }), JSON.stringify(bad)).toThrow(
        /^screening: /,
      );
    expect(repo.latestDecision(hit.screeningId)).toBeUndefined();
  });

  test("a preview refuses what the append would, answers the hit, and writes nothing", () => {
    const hit = screened({ result: "hit", matches: [] });
    const clear = screened({ at: NOW + 1 });
    const row = (decides: number, result: "cleared" | "confirmed") => ({
      decides,
      result,
      reasonCode: "not_the_listed_party",
      reason: "r",
      operator: "op",
      operatorOsUser: "u",
      at: NOW,
    });
    expect(repo.previewDecision(row(hit.screeningId, "cleared"))).toEqual(hit);
    expect(() => repo.previewDecision(row(clear.screeningId, "cleared"))).toThrow(
      new RegExp(`^refusing: screening ${clear.screeningId} is not a hit$`),
    );
    expect(() => repo.previewDecision({ ...row(hit.screeningId, "cleared"), reason: "" })).toThrow(
      /^screening: reason /,
    );
    expect(rowsOf()).toHaveLength(2);
    decide(hit.screeningId, "cleared");
    expect(() => repo.previewDecision(row(hit.screeningId, "cleared"))).toThrow(
      new RegExp(`^refusing: hit ${hit.screeningId} is already cleared$`),
    );
    expect(rowsOf()).toHaveLength(3);
  });

  test("the decisions of a hit, oldest first, and none on another row", () => {
    const hit = screened({ result: "hit", matches: [] });
    const first = decide(hit.screeningId, "confirmed");
    const second = decide(hit.screeningId, "cleared", NOW + 1);
    expect(repo.decisionsOf(hit.screeningId)).toEqual([first, second]);
    expect(repo.decisionsOf(first.screeningId)).toEqual([]);
    expect(repo.decisionsOf(999)).toEqual([]);
  });
});

describe("the record and the reads", () => {
  test("an identity check's hit is a record: it holds nobody and is not open", () => {
    repo.appendScreened({
      tenantId: ref.tenantId,
      kind: "person",
      key: "guardian",
      moment: "identity_check",
      provider: "opensanctions",
      providerScope: "default/logic-v2/0.8",
      result: "hit",
      matches: [],
      partial: false,
      environment: "production",
      at: NOW,
    });
    expect(repo.tenantHold(ref.tenantId)).toBe("none");
    expect(repo.listOpen()).toEqual([]);
  });

  test("an identity check's row is never the latest verdict of the Guardian", () => {
    const guardian = { tenantId: ref.tenantId, kind: "person" as const, key: "guardian" };
    identityHit();
    expect(repo.latestScreened(guardian, "production")).toBeUndefined();
    expect(repo.subjectState(guardian, "production", NOW, WEEK)).toBe("pending");
    const recheck = screened({ ...guardian, moment: "recheck", provider: "opensanctions" });
    expect(repo.latestScreened(guardian, "production")).toEqual(recheck);
    expect(repo.subjectState(guardian, "production", NOW, WEEK)).toBe("clear");
  });

  test("more than twenty entries, or an entry id over 200 characters, is refused", () => {
    const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `e${i}`, score: 1 }));
    expect(MAX_ENTRIES).toBe(20);
    expect(() => screened({ result: "hit", matches: entries(21) })).toThrow(/^screening: /);
    expect(() => screened({ result: "hit", matches: [{ id: "x".repeat(201), score: 1 }] })).toThrow(
      /^screening: /,
    );
    expect(rowsOf()).toEqual([]);
    expect(screened({ result: "hit", matches: entries(20) }).matches).toHaveLength(20);
    expect(
      screened({ result: "hit", matches: [{ id: "x".repeat(200), score: 1 }] }).matches,
    ).toHaveLength(1);
  });

  test("a bad row is refused before anything is written", () => {
    for (const bad of [
      { result: "clear" as const, matches: [{ id: "e1", score: 1 }] },
      { result: "hit" as const, matches: [{ id: "", score: 1 }] },
      { result: "hit" as const, matches: [{ id: "e1", score: Number.NaN }] },
      { key: "" },
      { key: "k".repeat(81) },
      { tenantId: "" },
      { at: 1.5 },
    ])
      expect(() => screened(bad), JSON.stringify(bad)).toThrow(/^screening: /);
    expect(rowsOf()).toEqual([]);
  });

  test("a hit keeps only the ids and scores of its entries, and a hit with none stores an empty list", () => {
    const loud = { id: "e1", score: 0.9, caption: "never kept" } as { id: string; score: number };
    expect(screened({ result: "hit", matches: [loud] }).matches).toEqual([
      { id: "e1", score: 0.9 },
    ]);
    screened({ result: "hit", matches: [], at: NOW + 1 });
    screened({ at: NOW + 2 });
    expect(
      db.prepare("SELECT matches FROM screenings ORDER BY screening_id").pluck().all(),
    ).toEqual(['[{"id":"e1","score":0.9}]', "[]", null]);
    expect(repo.find(3)?.matches).toEqual([]);
  });

  test("the open hits are those that hold, oldest first", () => {
    const at = (k: string) => ({ ...ref, key: k });
    const confirmed = screened({ ...at("0xa1"), result: "hit", matches: [] });
    decide(confirmed.screeningId, "confirmed");
    const open = screened({ ...at("0xa2"), result: "hit", matches: [{ id: "e1", score: 1 }] });
    const cleared = screened({ ...at("0xa3"), result: "hit", matches: [{ id: "e1", score: 1 }] });
    decide(cleared.screeningId, "cleared");
    screened({ ...at("0xa3"), result: "hit", matches: [{ id: "e1", score: 1 }] }); // carried
    screened({ ...at("0xa4"), result: "hit", matches: [] });
    screened({ ...at("0xa4"), at: NOW + 1 }); // a later clear verdict: the hit holds no more
    identityHit(OTHER_TENANT);
    expect(repo.listOpen().map((r) => r.screeningId)).toEqual([
      confirmed.screeningId,
      open.screeningId,
    ]);
    expect(repo.subjectState(at("0xa4"), "production", NOW + 1, WEEK)).toBe("clear");
    expect(repo.tenantHold(OTHER_TENANT)).toBe("none");
  });

  test("the list is newest first, of one account or all, up to the limit", () => {
    screened();
    screened({ tenantId: OTHER_TENANT, at: NOW + 1 });
    screened({ at: NOW + 2 });
    expect(repo.list({ limit: 10 }).map((r) => r.screeningId)).toEqual([3, 2, 1]);
    expect(repo.list({ limit: 2 }).map((r) => r.screeningId)).toEqual([3, 2]);
    expect(repo.list({ tenantId: ref.tenantId, limit: 10 }).map((r) => r.screeningId)).toEqual([
      3, 1,
    ]);
  });

  test("the accounts of a deployment are listed once each, in lower case", () => {
    screened();
    screened({ at: NOW + 1 });
    identityHit(OTHER_TENANT);
    screened({ tenantId: "0x00000000000000000000000000000000000000C4", environment: "sandbox" });
    expect(repo.tenants("production")).toEqual([OTHER_TENANT, ref.tenantId.toLowerCase()]);
    expect(repo.tenants("sandbox")).toEqual(["0x00000000000000000000000000000000000000c4"]);
  });
});
