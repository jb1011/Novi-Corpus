/**
 * The screenings table and its repository: every check of a name or a wallet, and every operator's
 * decision on a possible match, is one append-only row, and a subject's state is what its rows
 * add up to.
 *
 * Over a real in-memory database. Every account and address is a placeholder, every entry id an
 * invention.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  SCREENING_NAMES_DDL,
  applyScreeningNamesSchema,
  migrate,
  openDatabase,
  screeningNamesSchemaOf,
} from "../../src/persistence/db";
import {
  MAX_ENTRIES,
  type NewScreened,
  ScreeningDecisionRefused,
  SqliteScreeningRepository,
} from "../../src/persistence/screeningRepository";

/** A time, in unix milliseconds. */
const NOW = 1_795_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;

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
const E1 = { id: "e1", score: 0.9 };
const E2 = { id: "e2", score: 0.9 };
const openIds = () => repo.listOpen().map((r) => r.screeningId);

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

  test("a hit nobody decided holds whatever is written after it: a carried hit, then a clear", () => {
    const first = screened({ result: "hit", matches: [E1] });
    const clearance = decide(first.screeningId, "cleared");
    const held = screened({ result: "hit", matches: [E1, E2], at: NOW + 1 });
    expect(held.carriedFrom).toBeNull();
    // An answer asked before `held` and written after it: the entry cleared before, so carried.
    const carried = screened({ result: "hit", matches: [E1], at: NOW + 2 });
    expect(carried.carriedFrom).toBe(clearance.screeningId);
    expect(repo.subjectState(ref, "production", NOW + 2, WEEK)).toBe("under_review");
    expect(repo.tenantHold(ref.tenantId)).toBe("under_review");
    expect(openIds()).toEqual([held.screeningId]);
    // The same with a clear.
    const clear = screened({ at: NOW + 3 });
    expect(repo.subjectState(ref, "production", NOW + 3, WEEK)).toBe("under_review");
    expect(repo.tenantHold(ref.tenantId)).toBe("under_review");
    expect(openIds()).toEqual([held.screeningId]);
    expect(repo.latestScreened(ref, "production")).toEqual(clear);
    // Its own decision lifts it; the latest verdict then counts.
    decide(held.screeningId, "cleared", NOW + 4);
    expect(repo.tenantHold(ref.tenantId)).toBe("none");
    expect(repo.subjectState(ref, "production", NOW + 4, WEEK)).toBe("clear");
    expect(openIds()).toEqual([]);
  });

  test("a later hit that leaves out an entry does not stand for the earlier one: both hold, and each takes its own decision", () => {
    const wide = screened({ result: "hit", matches: [E1, E2] });
    const narrow = screened({ result: "hit", matches: [E1], at: NOW + 1 });
    expect(narrow.carriedFrom).toBeNull();
    expect(openIds()).toEqual([wide.screeningId, narrow.screeningId]);
    decide(narrow.screeningId, "cleared", NOW + 2);
    expect(repo.tenantHold(ref.tenantId)).toBe("under_review");
    expect(openIds()).toEqual([wide.screeningId]);
    decide(wide.screeningId, "cleared", NOW + 3);
    expect(repo.tenantHold(ref.tenantId)).toBe("none");
    expect(repo.subjectState(ref, "production", NOW + 3, WEEK)).toBe("clear");
  });

  test("a clearance carries to the hits written after it, never to one written before", () => {
    const wide = screened({ result: "hit", matches: [E1, E2] });
    const narrow = screened({ result: "hit", matches: [E1], at: NOW + 1 });
    const clearance = decide(wide.screeningId, "cleared", NOW + 2);
    expect(openIds()).toEqual([narrow.screeningId]);
    expect(repo.tenantHold(ref.tenantId)).toBe("under_review");
    // A hit written after the clearance is carried, and lifts nothing.
    const after = screened({ result: "hit", matches: [E1], at: NOW + 3 });
    expect(after.carriedFrom).toBe(clearance.screeningId);
    expect(openIds()).toEqual([narrow.screeningId]);
    expect(repo.subjectState(ref, "production", NOW + 3, WEEK)).toBe("under_review");
  });

  test("two hits of one subject, the later confirmed: the account is not served, and the earlier stays open until it is decided", () => {
    const earlier = screened({ result: "hit", matches: [E1] });
    const later = screened({ result: "hit", matches: [E1], at: NOW + 1 });
    decide(later.screeningId, "confirmed", NOW + 2);
    expect(repo.tenantHold(ref.tenantId)).toBe("not_served");
    expect(openIds()).toEqual([earlier.screeningId, later.screeningId]);
    decide(earlier.screeningId, "cleared", NOW + 3);
    expect(openIds()).toEqual([later.screeningId]);
    expect(repo.tenantHold(ref.tenantId)).toBe("not_served");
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

  test("a sandbox clearance does not carry on production", () => {
    const sandboxHit = screened({
      result: "hit",
      matches: [{ id: "e1", score: 0.9 }],
      environment: "sandbox",
    });
    decide(sandboxHit.screeningId, "cleared");
    const production = screened({
      result: "hit",
      matches: [{ id: "e1", score: 0.9 }],
      at: NOW + 1,
    });
    expect(production.carriedFrom).toBeNull();
    expect(repo.subjectState(ref, "production", NOW + 1, WEEK)).toBe("under_review");
    // The sandbox's own clearance still carries there, and a production clearance not on it.
    const cleared = decide(production.screeningId, "cleared", NOW + 2);
    const sandboxAgain = screened({
      result: "hit",
      matches: [{ id: "e1", score: 0.9 }],
      environment: "sandbox",
      at: NOW + 3,
    });
    expect(sandboxAgain.carriedFrom).not.toBe(cleared.screeningId);
    expect(sandboxAgain.carriedFrom).not.toBeNull();
    expect(
      screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }], at: NOW + 4 }).carriedFrom,
    ).toBe(cleared.screeningId);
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
    const stillOpen = screened({ ...at("0xa4"), result: "hit", matches: [] });
    screened({ ...at("0xa4"), at: NOW + 1 }); // a later clear verdict lifts nothing
    identityHit(OTHER_TENANT);
    expect(repo.listOpen().map((r) => r.screeningId)).toEqual([
      confirmed.screeningId,
      open.screeningId,
      stillOpen.screeningId,
    ]);
    expect(repo.subjectState(at("0xa4"), "production", NOW + 1, WEEK)).toBe("under_review");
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

  test("countScreenedSince counts the account's verdicts of one moment on one deployment after an instant, whatever the account's letter case, and no decision", () => {
    const T = ref.tenantId;
    const HOUR = 60 * 60 * 1000;
    const at = (key: string, over: Partial<NewScreened> = {}) => screened({ key, ...over });
    at("0xc1", { at: NOW - 2 * HOUR });
    const hit = at("0xc2", { result: "hit", matches: [E1], at: NOW - HOUR });
    decide(hit.screeningId, "cleared");
    at("0xc3", { at: NOW });
    at("0xc4", { moment: "recheck", at: NOW });
    at("0xc5", { moment: "operator", at: NOW });
    at("0xc6", { at: NOW - 25 * HOUR });
    at("0xc7", { environment: "sandbox", at: NOW });
    at("0xc8", { tenantId: OTHER_TENANT, at: NOW });

    expect(repo.countScreenedSince(T, "door", "production", NOW - 24 * HOUR)).toBe(3);
    expect(repo.countScreenedSince(T.toLowerCase(), "door", "production", NOW - 24 * HOUR)).toBe(3);
    expect(repo.countScreenedSince(T, "door", "production", NOW - HOUR)).toBe(1); // strictly after
    expect(repo.countScreenedSince(T, "recheck", "production", 0)).toBe(1);
    expect(repo.countScreenedSince(T, "door", "sandbox", 0)).toBe(1);
    expect(() => repo.countScreenedSince(T, "door", "production", Number.NaN)).toThrow(/since/);
  });
});

describe("who ran a check by hand", () => {
  /** The file's clear verdict of a wallet, as `screened` writes it. */
  const clearRow: NewScreened = {
    ...ref,
    moment: "door",
    provider: "sandbox",
    providerScope: null,
    result: "clear",
    matches: [],
    partial: false,
    environment: "production",
    at: NOW,
  };

  test("a verdict of the moment operator may carry who ran it; any other moment refuses it, and one of the two alone is refused", () => {
    const by = { operator: "ops.one", operatorOsUser: "deploy" };
    expect(repo.appendScreened({ ...clearRow, moment: "operator", ...by })).toMatchObject(by);
    expect(repo.appendScreened({ ...clearRow, moment: "operator" })).toMatchObject({
      operator: null,
      operatorOsUser: null,
    });
    for (const moment of ["door", "recheck", "identity_check"] as const)
      expect(() => repo.appendScreened({ ...clearRow, moment, ...by })).toThrow(/operator/);
    expect(() =>
      repo.appendScreened({ ...clearRow, moment: "operator", operator: "ops.one" }),
    ).toThrow(/operatorOsUser|operator/);
    expect(() =>
      repo.appendScreened({ ...clearRow, moment: "operator", ...by, operator: "Not A Name" }),
    ).toThrow(/operator/);
  });

  test("the table itself refuses an operator on a verdict of another moment, and one of the two alone", () => {
    const rawVerdict = (moment: string, operator: string | null, osUser: string | null) =>
      db
        .prepare(
          `INSERT INTO screenings
             (act, tenant_id, subject_kind, subject_key, moment, provider, result, operator,
              operator_os_user, environment, at)
           VALUES ('screened', '0xabc', 'wallet', '0xdef', ?, 'sandbox', 'clear', ?, ?,
                   'production', ?)`,
        )
        .run(moment, operator, osUser, NOW);
    expect(() => rawVerdict("door", "ops.one", "deploy")).toThrow(/CHECK constraint failed/);
    expect(() => rawVerdict("operator", null, "deploy")).toThrow(/CHECK constraint failed/);
    expect(() => rawVerdict("operator", "ops.one", null)).toThrow(/CHECK constraint failed/);
    expect(rowsOf()).toEqual([]);
  });
});

describe("a company name's sealed copy", () => {
  /** Made-up bytes of the shape `encryptText` gives: no key sealed them. */
  const SEALED = {
    ciphertext: Buffer.alloc(40, 1),
    iv: Buffer.alloc(12, 2),
    keyId: "fpk1:0123456789abcdef",
  };
  const nameRef = { tenantId: ref.tenantId, kind: "company_name" as const, key: "a".repeat(64) };
  const nameHit = (over: Partial<NewScreened> = {}) =>
    screened({
      ...nameRef,
      result: "hit",
      matches: [{ id: "e1", score: 0.9 }],
      sealedName: SEALED,
      ...over,
    });
  const names = () =>
    (db.prepare("SELECT COUNT(*) AS n FROM screening_names").get() as { n: number }).n;
  const screenings = () =>
    (db.prepare("SELECT COUNT(*) AS n FROM screenings").get() as { n: number }).n;
  const decision = (decides: number, over: Record<string, unknown> = {}) => ({
    decides,
    result: "cleared" as const,
    reasonCode: "not_the_listed_party",
    reason: "r",
    operator: "op",
    operatorOsUser: "u",
    at: NOW,
    ...over,
  });
  /** A copy written straight into the names table, as any writer could. */
  const insertCopy = (verb: string, id: number) =>
    db
      .prepare(
        `${verb} INTO screening_names (screening_id, ciphertext, iv, key_id, sealed_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, SEALED.ciphertext, SEALED.iv, SEALED.keyId, NOW);

  test("a company name's hit keeps its sealed copy, and no other row takes one", () => {
    const hit = nameHit();
    expect(repo.sealedNameOf(hit.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    const onlyHit = "screening: sealedName is kept on a company name's hit only";
    expect(() => nameHit({ result: "clear", matches: [] })).toThrow(onlyHit);
    expect(() =>
      screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }], sealedName: SEALED }),
    ).toThrow(onlyHit);
    expect(() =>
      screened({
        kind: "person",
        key: "guardian",
        moment: "recheck",
        result: "hit",
        matches: [{ id: "e1", score: 0.9 }],
        sealedName: SEALED,
      }),
    ).toThrow(onlyHit);
    expect(screenings()).toBe(1);
  });

  test("a sealed copy of a bad shape is refused before anything is written", () => {
    const bad = [
      { ...SEALED, iv: Buffer.alloc(11, 2) },
      { ...SEALED, ciphertext: Buffer.alloc(16, 1) },
      { ...SEALED, ciphertext: Buffer.alloc(1217, 1) },
      { ...SEALED, keyId: "" },
      { ...SEALED, keyId: "k".repeat(65) },
      { ...SEALED, ciphertext: "not bytes" as unknown as Buffer },
    ];
    bad.forEach((sealedName, i) =>
      expect(() => nameHit({ sealedName }), String(i)).toThrow(/^screening: sealedName /),
    );
    expect(screenings()).toBe(0);
    expect(names()).toBe(0);
    // The bounds themselves are taken.
    nameHit({ sealedName: { ...SEALED, ciphertext: Buffer.alloc(17, 1) } });
    nameHit({ key: "b".repeat(64), sealedName: { ...SEALED, ciphertext: Buffer.alloc(1216, 1) } });
    expect(names()).toBe(2);
  });

  test("a clearance erases the sealed copy; a confirmation keeps it", () => {
    const first = nameHit();
    const second = nameHit({ key: "b".repeat(64) });
    decide(first.screeningId, "cleared");
    decide(second.screeningId, "confirmed");
    expect(repo.sealedNameOf(first.screeningId)).toBeUndefined();
    expect(repo.sealedNameOf(second.screeningId)).toMatchObject({ sealedAt: expect.any(Number) });
    expect(repo.sealedNameOf(second.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    expect(names()).toBe(1);
    // The hits' rows are as they were written.
    expect(repo.find(first.screeningId)).toEqual(first);
    expect(repo.find(second.screeningId)).toEqual(second);
  });

  test("a decided row written by any writer erases the copy when it clears and keeps it when it confirms", () => {
    const first = nameHit();
    const second = nameHit({ key: "b".repeat(64) });
    const insertDecided = (hit: typeof first, result: "cleared" | "confirmed") =>
      db
        .prepare(
          `INSERT INTO screenings
             (act, decides, result, tenant_id, subject_kind, subject_key, environment, reason_code,
              reason, operator, operator_os_user, at)
           VALUES ('decided', ?, ?, ?, ?, ?, ?, 'test_subject', 'r', 'op', 'u', ?)`,
        )
        .run(hit.screeningId, result, hit.tenantId, hit.kind, hit.key, hit.environment, NOW);
    insertDecided(first, "cleared");
    insertDecided(second, "confirmed");
    expect(repo.sealedNameOf(first.screeningId)).toBeUndefined();
    expect(repo.sealedNameOf(second.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    expect(names()).toBe(1);
  });

  test("a clearance written after a confirmation erases the kept copy; a confirmation after a clearance finds none", () => {
    const a = nameHit();
    const b = nameHit({ key: "b".repeat(64) });
    decide(a.screeningId, "confirmed");
    expect(repo.sealedNameOf(a.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    decide(a.screeningId, "cleared", NOW + 1);
    expect(repo.sealedNameOf(a.screeningId)).toBeUndefined();

    decide(b.screeningId, "cleared");
    expect(repo.sealedNameOf(b.screeningId)).toBeUndefined();
    decide(b.screeningId, "confirmed", NOW + 1);
    expect(repo.sealedNameOf(b.screeningId)).toBeUndefined();
    expect(names()).toBe(0);
    // The latest decision of each stands.
    expect(repo.latestDecision(a.screeningId)?.result).toBe("cleared");
    expect(repo.latestDecision(b.screeningId)?.result).toBe("confirmed");
  });

  test("a preview and a refused decision erase nothing", () => {
    const hit = nameHit();
    expect(repo.previewDecision(decision(hit.screeningId))).toEqual(hit);
    expect(() => repo.appendDecision(decision(hit.screeningId, { operator: "X" }))).toThrow();
    expect(repo.sealedNameOf(hit.screeningId)).toBeDefined();
    expect(screenings()).toBe(1);
  });

  test("two hits on one name both hold, and each keeps its copy until its own decision", () => {
    const earlier = nameHit();
    const later = nameHit({ matches: [{ id: "e2", score: 0.9 }], at: NOW + 1 });
    expect(repo.sealedNameOf(earlier.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    expect(repo.sealedNameOf(later.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW + 1 });
    expect(repo.listOpen().map((r) => r.screeningId)).toEqual([
      earlier.screeningId,
      later.screeningId,
    ]);
    decide(later.screeningId, "cleared", NOW + 2);
    expect(names()).toBe(1);
    expect(repo.sealedNameOf(earlier.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    expect(repo.tenantHold(nameRef.tenantId)).toBe("under_review");
    decide(earlier.screeningId, "cleared", NOW + 3);
    expect(names()).toBe(0);
    expect(repo.tenantHold(nameRef.tenantId)).toBe("none");
    // The rows themselves are as they were written.
    expect(repo.find(earlier.screeningId)).toEqual(earlier);
    expect(repo.find(later.screeningId)).toEqual(later);
  });

  test("a later carried hit and a later clear of the same name erase nothing: the hit holds and keeps its name", () => {
    const first = nameHit();
    const clearance = decide(first.screeningId, "cleared");
    const held = nameHit({
      matches: [
        { id: "e1", score: 0.9 },
        { id: "e2", score: 0.9 },
      ],
      at: NOW + 1,
    });
    const carried = nameHit({ at: NOW + 2 });
    expect(carried.carriedFrom).toBe(clearance.screeningId);
    screened({ ...nameRef, at: NOW + 3 });
    expect(repo.sealedNameOf(held.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW + 1 });
    expect(names()).toBe(1);
    expect(repo.listOpen().map((r) => r.screeningId)).toEqual([held.screeningId]);
  });

  test("a later verdict of another name, account or deployment, or an identity check's row, erases nothing", () => {
    const hit = nameHit();
    screened({ ...nameRef, key: "b".repeat(64), at: NOW + 1 });
    screened({ ...nameRef, tenantId: OTHER_TENANT, at: NOW + 2 });
    screened({ ...nameRef, environment: "sandbox", at: NOW + 3 });
    screened({ ...ref, at: NOW + 4 });
    // A record only: it lifts no hold, so it erases no name.
    screened({ ...nameRef, moment: "identity_check", at: NOW + 5 });
    expect(repo.listOpen().map((r) => r.screeningId)).toEqual([hit.screeningId]);
    expect(repo.sealedNameOf(hit.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
  });

  test("a carried hit keeps no sealed copy and needs none", () => {
    const first = nameHit();
    const d = decide(first.screeningId, "cleared");
    const second = nameHit({ at: NOW + WEEK });
    expect(second.carriedFrom).toBe(d.screeningId);
    expect(repo.sealedNameOf(second.screeningId)).toBeUndefined();
    expect(names()).toBe(0);
    expect(repo.tenantHold(nameRef.tenantId)).toBe("none");
  });

  test("the names table refuses an update, a second copy, a REPLACE, and a copy for a row that is not an undecided company name hit", () => {
    const hit = nameHit();
    expect(() => db.prepare("UPDATE screening_names SET sealed_at = 0").run()).toThrow(
      /written once/,
    );
    for (const verb of ["INSERT", "INSERT OR REPLACE", "REPLACE"])
      expect(() => insertCopy(verb, hit.screeningId), verb).toThrow(/written once/);

    const clear = screened({ ...nameRef, key: "c".repeat(64), at: NOW + 1 });
    const walletHit = screened({ result: "hit", matches: [{ id: "e1", score: 0.9 }], at: NOW + 2 });
    const decided = nameHit({ key: "d".repeat(64), sealedName: undefined, at: NOW + 3 });
    decide(decided.screeningId, "cleared");
    const carried = nameHit({ key: "d".repeat(64), sealedName: undefined, at: NOW + 4 });
    expect(carried.carriedFrom).not.toBeNull();
    for (const row of [clear, walletHit, decided, carried])
      expect(() => insertCopy("INSERT", row.screeningId), String(row.screeningId)).toThrow(
        /undecided company name hit/,
      );
    expect(() => insertCopy("INSERT", 999)).toThrow();
    expect(repo.sealedNameOf(hit.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    expect(names()).toBe(1);
  });

  test("eraseSealedNamesBefore erases the copies sealed before the cutoff, and only those", () => {
    const old = nameHit({ at: NOW - 31 * DAY });
    const edge = nameHit({ key: "b".repeat(64), at: NOW - 30 * DAY });
    const young = nameHit({ key: "c".repeat(64), at: NOW - DAY });
    expect(repo.eraseSealedNamesBefore(NOW - 30 * DAY)).toBe(1);
    expect(repo.sealedNameOf(old.screeningId)).toBeUndefined();
    expect(repo.sealedNameOf(edge.screeningId)).toEqual({
      sealed: SEALED,
      sealedAt: NOW - 30 * DAY,
    });
    expect(repo.sealedNameOf(young.screeningId)).toBeDefined();
    expect(repo.eraseSealedNamesBefore(NOW - 30 * DAY)).toBe(0);
    for (const bad of [Number.NaN, 1.5, Number.POSITIVE_INFINITY, "1" as unknown as number])
      expect(() => repo.eraseSealedNamesBefore(bad), String(bad)).toThrow(/^screening: cutoff /);
    expect(names()).toBe(2);
  });

  test("the thirty-day erasure takes the copy of an undecided hit and leaves a confirmed hit's", () => {
    const undecided = nameHit({ at: NOW - 31 * DAY });
    const confirmed = nameHit({ key: "b".repeat(64), at: NOW - 31 * DAY });
    decide(confirmed.screeningId, "confirmed", NOW - 20 * DAY);
    expect(repo.eraseSealedNamesBefore(NOW - 30 * DAY)).toBe(1);
    expect(repo.sealedNameOf(undecided.screeningId)).toBeUndefined();
    expect(repo.sealedNameOf(confirmed.screeningId)).toBeDefined();
    // However late the next erasure runs.
    expect(repo.eraseSealedNamesBefore(NOW + 365 * DAY)).toBe(0);
    expect(repo.sealedNameOf(confirmed.screeningId)).toEqual({
      sealed: SEALED,
      sealedAt: NOW - 31 * DAY,
    });
  });

  test("a cleared hit's copy that outlived its clearance is erased by the next run whatever its age; a hit whose latest decision is confirmed keeps its copy", () => {
    const cleared = nameHit({ at: NOW - DAY });
    const confirmed = nameHit({ key: "b".repeat(64), at: NOW - DAY });
    // Decisions written while the clearance's trigger is missing: no copy is erased by them.
    db.exec("DROP TRIGGER trg_screenings_cleared_erases_name");
    decide(cleared.screeningId, "cleared");
    decide(confirmed.screeningId, "confirmed");
    decide(confirmed.screeningId, "cleared", NOW + 1);
    decide(confirmed.screeningId, "confirmed", NOW + 2);
    // The next start brings the trigger back; it erases nothing already written.
    migrate(db);
    expect(repo.sealedNameOf(cleared.screeningId)).toBeDefined();
    expect(repo.sealedNameOf(confirmed.screeningId)).toBeDefined();
    expect(repo.latestDecision(cleared.screeningId)?.result).toBe("cleared");
    expect(repo.latestDecision(confirmed.screeningId)?.result).toBe("confirmed");

    // A copy a day old, far within its limit: the cleared hit's goes, the confirmed hit's stays.
    expect(repo.eraseSealedNamesBefore(NOW - 30 * DAY)).toBe(1);
    expect(repo.sealedNameOf(cleared.screeningId)).toBeUndefined();
    expect(repo.sealedNameOf(confirmed.screeningId)).toEqual({
      sealed: SEALED,
      sealedAt: NOW - DAY,
    });
    expect(repo.eraseSealedNamesBefore(NOW + 365 * DAY)).toBe(0);
    expect(names()).toBe(1);
  });

  test("the screenings table has no new column, and migrating twice is harmless", () => {
    const columns = (db.prepare("PRAGMA table_info(screenings)").all() as { name: string }[]).map(
      (c) => c.name,
    );
    expect(columns).toEqual([
      "screening_id",
      "act",
      "tenant_id",
      "subject_kind",
      "subject_key",
      "moment",
      "provider",
      "provider_scope",
      "result",
      "matches",
      "partial",
      "carried_from",
      "decides",
      "reason_code",
      "reason",
      "operator",
      "operator_os_user",
      "environment",
      "at",
      "created_at",
    ]);
    expect(() => migrate(db)).not.toThrow();
    expect(
      db
        .prepare(
          `SELECT type, name FROM sqlite_master
            WHERE name IN ('screening_names', 'trg_screenings_cleared_erases_name',
                           'trg_screenings_decided_erases_name',
                           'trg_screenings_later_verdict_erases_name') ORDER BY name`,
        )
        .all(),
    ).toEqual([
      { type: "table", name: "screening_names" },
      { type: "trigger", name: "trg_screenings_cleared_erases_name" },
    ]);
  });

  test("a database that still holds the earlier erasing trigger loses it at migrate, and gains the clearance's", () => {
    // The earlier build's database: the erasing trigger of every decision, and not the clearance's.
    db.exec("DROP TRIGGER IF EXISTS trg_screenings_decided_erases_name");
    db.exec("DROP TRIGGER IF EXISTS trg_screenings_cleared_erases_name");
    db.exec(
      `CREATE TRIGGER trg_screenings_decided_erases_name
       AFTER INSERT ON screenings FOR EACH ROW
       WHEN NEW.act = 'decided'
       BEGIN
         DELETE FROM screening_names WHERE screening_id = NEW.decides;
       END`,
    );
    const erasingTriggers = () =>
      db
        .prepare(
          `SELECT name FROM sqlite_master
            WHERE name IN ('trg_screenings_cleared_erases_name',
                           'trg_screenings_decided_erases_name') ORDER BY name`,
        )
        .all();
    migrate(db);
    expect(erasingTriggers()).toEqual([{ name: "trg_screenings_cleared_erases_name" }]);
    // A second start changes nothing.
    migrate(db);
    expect(erasingTriggers()).toEqual([{ name: "trg_screenings_cleared_erases_name" }]);
    const confirmed = nameHit();
    const cleared = nameHit({ key: "b".repeat(64) });
    decide(confirmed.screeningId, "confirmed");
    decide(cleared.screeningId, "cleared");
    expect(repo.sealedNameOf(confirmed.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    expect(repo.sealedNameOf(cleared.screeningId)).toBeUndefined();
  });

  test("a database that still holds the earlier rule's trigger loses it at migrate", () => {
    // Dropped first, so the test reads the same on a database with or without it.
    db.exec("DROP TRIGGER IF EXISTS trg_screenings_later_verdict_erases_name");
    db.exec(
      `CREATE TRIGGER trg_screenings_later_verdict_erases_name
       AFTER INSERT ON screenings FOR EACH ROW
       WHEN NEW.act = 'screened' AND NEW.subject_kind = 'company_name'
       BEGIN
         DELETE FROM screening_names WHERE screening_id < NEW.screening_id;
       END`,
    );
    migrate(db);
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM sqlite_master
            WHERE name = 'trg_screenings_later_verdict_erases_name'`,
        )
        .get(),
    ).toEqual({ n: 0 });
    const hit = nameHit();
    screened({ ...nameRef, at: NOW + 1 });
    expect(repo.sealedNameOf(hit.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
  });

  describe("the names' schema, read from its DDL", () => {
    const countOf = (type: string, name: string) =>
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = ? AND name = ?")
          .get(type, name) as { n: number }
      ).n;
    const OLD_DECIDED_TRIGGER = `
      CREATE TRIGGER trg_screenings_decided_erases_name
      AFTER INSERT ON screenings FOR EACH ROW
      WHEN NEW.act = 'decided'
      BEGIN
        DELETE FROM screening_names WHERE screening_id = NEW.decides;
      END;`;

    test("the DDL names the table, its three guard triggers and the clearance's, and the two earlier triggers it drops", () => {
      expect(screeningNamesSchemaOf(SCREENING_NAMES_DDL)).toEqual({
        kept: [
          { type: "table", name: "screening_names" },
          { type: "trigger", name: "trg_screening_names_no_update" },
          { type: "trigger", name: "trg_screening_names_no_replace" },
          { type: "trigger", name: "trg_screening_names_open_hit_only" },
          { type: "trigger", name: "trg_screenings_cleared_erases_name" },
        ],
        dropped: ["trg_screenings_decided_erases_name", "trg_screenings_later_verdict_erases_name"],
      });
    });

    test("a DDL the start cannot read stops it, and is never skipped", () => {
      const create = "CREATE TABLE IF NOT EXISTS t (a INTEGER);";
      const drop = "DROP TRIGGER IF EXISTS trg_retired;";
      expect(screeningNamesSchemaOf(`${create}\n${drop}`)).toEqual({
        kept: [{ type: "table", name: "t" }],
        dropped: ["trg_retired"],
      });
      // Nothing to drop is read as such.
      expect(screeningNamesSchemaOf(create)).toEqual({
        kept: [{ type: "table", name: "t" }],
        dropped: [],
      });
      const unreadable = [
        // No object.
        drop,
        // A CREATE or a DROP without its guard.
        `${create}\nCREATE TABLE u (a INTEGER);\n${drop}`,
        `${create}\n${drop}\nDROP TRIGGER trg_older;`,
        // A kind of object the start does not check.
        `${create}\nCREATE VIEW IF NOT EXISTS v AS SELECT 1;\n${drop}`,
        // A name twice.
        `${create}\n${create}\n${drop}`,
        // Today's DDL with one statement whose name is qualified, not in lower case, or not plain.
        `${SCREENING_NAMES_DDL}\nDROP TRIGGER IF EXISTS main.trg_x;`,
        `${SCREENING_NAMES_DDL}\nCREATE INDEX IF NOT EXISTS main.idx_x ON screening_names(key_id);`,
        `${SCREENING_NAMES_DDL}\nDROP TRIGGER IF EXISTS TRG_X;`,
        `${SCREENING_NAMES_DDL}\nDROP TRIGGER IF EXISTS trg$x;`,
      ];
      for (const ddl of unreadable) {
        expect(() => screeningNamesSchemaOf(ddl), ddl).toThrow(
          /^the sealed names' DDL cannot be read/,
        );
        expect(() => applyScreeningNamesSchema(db, ddl), ddl).toThrow(
          /^the sealed names' DDL cannot be read/,
        );
      }
    });

    test("a DDL with nothing to drop is read, and the step then checks only what it creates", () => {
      const noDrops = SCREENING_NAMES_DDL.replace(/^\s*DROP TRIGGER IF EXISTS \w+;\s*$/gm, "");
      expect(screeningNamesSchemaOf(noDrops)).toEqual({
        kept: screeningNamesSchemaOf(SCREENING_NAMES_DDL).kept,
        dropped: [],
      });
      // In place: nothing changes.
      expect(() => applyScreeningNamesSchema(db, noDrops)).not.toThrow();
      // A missing object is still due.
      db.exec("DROP TRIGGER trg_screening_names_no_update");
      applyScreeningNamesSchema(db, noDrops);
      expect(countOf("trigger", "trg_screening_names_no_update")).toBe(1);
    });

    test("an object or a drop added to the DDL is not skipped on a database that has today's", () => {
      // The database is migrated: every object of today's DDL is in place.
      const index =
        "CREATE INDEX IF NOT EXISTS idx_screening_names_key ON screening_names(key_id);";
      applyScreeningNamesSchema(db, `${SCREENING_NAMES_DDL}\n${index}`);
      expect(countOf("index", "idx_screening_names_key")).toBe(1);

      db.exec(
        "CREATE TRIGGER trg_screenings_retired AFTER INSERT ON screenings BEGIN SELECT 1; END;",
      );
      applyScreeningNamesSchema(
        db,
        `${SCREENING_NAMES_DDL}\nDROP TRIGGER IF EXISTS trg_screenings_retired;`,
      );
      expect(countOf("trigger", "trg_screenings_retired")).toBe(0);
    });

    test("a due change commits whole or not at all: a create that fails leaves the drop before it undone", () => {
      db.exec(
        "CREATE TRIGGER trg_screenings_retired AFTER INSERT ON screenings BEGIN SELECT 1; END;",
      );
      const failing = `
        DROP TRIGGER IF EXISTS trg_screenings_retired;
        CREATE TRIGGER IF NOT EXISTS trg_screenings_never
        AFTER INSERT ON no_such_table FOR EACH ROW BEGIN SELECT 1; END;`;
      expect(() => applyScreeningNamesSchema(db, failing)).toThrow(/no such table/);
      expect(countOf("trigger", "trg_screenings_retired")).toBe(1);
      expect(db.inTransaction).toBe(false);
    });

    test("a database missing one guard trigger, or the clearance's, regains it at migrate", () => {
      for (const name of [
        "trg_screening_names_no_update",
        "trg_screening_names_no_replace",
        "trg_screening_names_open_hit_only",
        "trg_screenings_cleared_erases_name",
      ]) {
        db.exec(`DROP TRIGGER ${name}`);
        expect(countOf("trigger", name), name).toBe(0);
        migrate(db);
        expect(countOf("trigger", name), name).toBe(1);
      }
    });

    test("the earlier erasing trigger beside the clearance's is dropped at migrate", () => {
      db.exec(OLD_DECIDED_TRIGGER);
      expect(countOf("trigger", "trg_screenings_cleared_erases_name")).toBe(1);
      migrate(db);
      expect(countOf("trigger", "trg_screenings_decided_erases_name")).toBe(0);
      expect(countOf("trigger", "trg_screenings_cleared_erases_name")).toBe(1);
      const hit = nameHit();
      decide(hit.screeningId, "confirmed");
      expect(repo.sealedNameOf(hit.screeningId)).toEqual({ sealed: SEALED, sealedAt: NOW });
    });
  });

  describe("migrating the names' table while another process writes", () => {
    /** Two connections to one migrated database file; the second never waits for a lock. */
    const withTwo = (fn: (first: Database.Database, second: Database.Database) => void) => {
      const dir = mkdtempSync(join(tmpdir(), "screening-names-"));
      const path = join(dir, "names.db");
      const first = openDatabase(path);
      let second: Database.Database | undefined;
      try {
        migrate(first);
        second = openDatabase(path);
        second.pragma("busy_timeout = 0");
        fn(first, second);
      } finally {
        second?.close();
        first.close();
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const erasingTriggersOf = (conn: Database.Database) =>
      conn
        .prepare(
          `SELECT name FROM sqlite_master
            WHERE name IN ('trg_screenings_cleared_erases_name',
                           'trg_screenings_decided_erases_name') ORDER BY name`,
        )
        .all();
    const EARLIER_TRIGGER = `
      DROP TRIGGER trg_screenings_cleared_erases_name;
      CREATE TRIGGER trg_screenings_decided_erases_name
      AFTER INSERT ON screenings FOR EACH ROW
      WHEN NEW.act = 'decided'
      BEGIN
        DELETE FROM screening_names WHERE screening_id = NEW.decides;
      END;`;

    test("a start that finds the names' table and its triggers in place takes no write lock", () =>
      withTwo((first, second) => {
        first.exec("BEGIN IMMEDIATE");
        expect(() => second.exec("BEGIN IMMEDIATE")).toThrow(/database is locked/);
        expect(() => migrate(second)).not.toThrow();
        expect(second.inTransaction).toBe(false);
        first.exec("COMMIT");
        expect(erasingTriggersOf(second)).toEqual([{ name: "trg_screenings_cleared_erases_name" }]);
      }));

    test("a start that must swap the erasing trigger waits its turn for the write lock, and changes nothing before it has it", () =>
      withTwo((first, second) => {
        first.exec(EARLIER_TRIGGER);
        first.exec("BEGIN IMMEDIATE");
        // With no wait allowed, waiting its turn shows as a refusal.
        expect(() => migrate(second)).toThrow(/database is locked/);
        first.exec("COMMIT");
        expect(erasingTriggersOf(second)).toEqual([{ name: "trg_screenings_decided_erases_name" }]);
        migrate(second);
        expect(erasingTriggersOf(second)).toEqual([{ name: "trg_screenings_cleared_erases_name" }]);
      }));
  });
});
