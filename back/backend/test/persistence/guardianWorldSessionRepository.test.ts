/**
 * The Guardian's World ID session (`guardian_world_sessions`): the session World ID created inside
 * the Guardian's own uniqueness proof, one per verification, never replaced, never a second, never
 * a waiver's nor that of an account Novi Corpus admits without World ID; and the session a door
 * reads, the one of the account's current verification row.
 *
 * Over a real in-memory database. Every account is one of anvil's published test accounts; every
 * session id and nullifier is made up, in World's shapes.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  type GuardianWorldSession,
  SqliteGuardianWorldSessionRepository,
} from "../../src/persistence/guardianWorldSessionRepository";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import { EXCEPTION_CREDENTIAL, SqliteWorldStore } from "../../src/persistence/worldStore";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  recordHuman,
} from "../helpers/customerCompanyFixtures";

const guardian = ANVIL_ACCOUNT_2.address;
const other = ANVIL_ACCOUNT_3.address;
/** Unix seconds. */
const T = 1_800_000_000;
/** Made-up session ids in World's shape: "session_" and 128 hex characters. */
const SESSION_1 = `session_${"ab".repeat(64)}`;
const SESSION_2 = `session_${"cd".repeat(64)}`;
/** Made-up nullifiers, in decimal. */
const NULLIFIER_1 = "1111111111111111111111111111111111";
const NULLIFIER_2 = "2222222222222222222222222222222222";

let db: ReturnType<typeof openDatabase>;
let store: SqliteWorldStore;
let sessions: SqliteGuardianWorldSessionRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  store = new SqliteWorldStore(db);
  sessions = new SqliteGuardianWorldSessionRepository(db);
});
afterEach(() => {
  db.close();
});

const sessionOf = (over: Partial<GuardianWorldSession> = {}): GuardianWorldSession => ({
  nullifier: NULLIFIER_1,
  action: ACTION,
  tenantId: guardian,
  sessionId: SESSION_1,
  environment: "staging",
  createdAt: T,
  ...over,
});

const rows = () =>
  db.prepare("SELECT * FROM guardian_world_sessions ORDER BY nullifier").all() as Record<
    string,
    unknown
  >[];

describe("record", () => {
  test("writes the session of a verification once, and reads it back by that verification", () => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    expect(sessions.record(sessionOf())).toBe(true);
    expect(rows()).toEqual([
      {
        nullifier: NULLIFIER_1,
        action: ACTION,
        tenant_id: guardian,
        session_id: SESSION_1,
        environment: "staging",
        created_at: T,
      },
    ]);
    const verification = store.findByTenant(guardian, ACTION);
    expect(verification).toBeDefined();
    expect(sessions.findOf(verification as NonNullable<typeof verification>)).toEqual(sessionOf());
  });

  test("a second write for the same verification writes nothing, whatever it holds, and the first stays", () => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    sessions.record(sessionOf());
    expect(sessions.record(sessionOf({ sessionId: SESSION_2, createdAt: T + 60 }))).toBe(false);
    expect(sessions.record(sessionOf())).toBe(false);
    expect(rows()).toEqual([expect.objectContaining({ session_id: SESSION_1, created_at: T })]);
  });

  test("the session id's shape is World's: any text that is not empty is kept as it is", () => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    expect(sessions.record(sessionOf({ sessionId: "an id of another shape" }))).toBe(true);
    expect(rows()[0]?.session_id).toBe("an id of another shape");
  });

  test("a value no row may hold throws before anything is written", () => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    for (const over of [
      { sessionId: "" },
      { environment: "" },
      { nullifier: "" },
      { action: "" },
      { tenantId: "" },
      { createdAt: T * 1000 },
      { createdAt: 0 },
    ] as Partial<GuardianWorldSession>[])
      expect(() => sessions.record(sessionOf(over)), JSON.stringify(over)).toThrow(
        LegalBodyInputError,
      );
    expect(rows()).toEqual([]);
  });

  test("the database refuses a verification that does not exist, one of another account, and a waiver's", () => {
    expect(() => sessions.record(sessionOf())).toThrow(/one session per verification/);
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    expect(() => sessions.record(sessionOf({ tenantId: other }))).toThrow(
      /of that verification's own account/,
    );
    recordHuman(store, other, NULLIFIER_2, T * 1000, "waiver");
    expect(() =>
      sessions.record(sessionOf({ nullifier: NULLIFIER_2, tenantId: other, sessionId: SESSION_2 })),
    ).toThrow(/never of a waiver/);
    expect(rows()).toEqual([]);
  });

  test("the database refuses a session on the record of an account Novi Corpus admits without World ID: it holds no World proof either", () => {
    const reference = `exception:${"c3".repeat(32)}`;
    recordHuman(store, other, reference, T * 1000, EXCEPTION_CREDENTIAL);
    expect(() =>
      sessions.record(sessionOf({ nullifier: reference, tenantId: other, sessionId: SESSION_2 })),
    ).toThrow(/nor of an account admitted without World ID/);
    expect(rows()).toEqual([]);
  });

  test("a session id another verification holds is refused", () => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    recordHuman(store, other, NULLIFIER_2, T * 1000);
    sessions.record(sessionOf());
    expect(() => sessions.record(sessionOf({ nullifier: NULLIFIER_2, tenantId: other }))).toThrow(
      /UNIQUE constraint failed: guardian_world_sessions.session_id/,
    );
    expect(rows()).toHaveLength(1);
  });
});

describe("the session a door reads: the one of the account's current verification", () => {
  test("a second World ID verified on the same account since holds none of the first one's", () => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    sessions.record(sessionOf());
    // A second person's World ID verifies on the account later: its row is now the account's.
    recordHuman(store, guardian, NULLIFIER_2, (T + 60) * 1000);
    const current = store.findByTenant(guardian, ACTION);
    expect(current?.nullifier).toBe(NULLIFIER_2);
    expect(sessions.findOf(current as NonNullable<typeof current>)).toBeUndefined();
    // Its own session, once written, is the one read.
    sessions.record(sessionOf({ nullifier: NULLIFIER_2, sessionId: SESSION_2, createdAt: T + 60 }));
    expect(sessions.findOf(current as NonNullable<typeof current>)?.sessionId).toBe(SESSION_2);
  });

  test("a verification read under another account, or another action, finds nothing", () => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
    sessions.record(sessionOf());
    expect(
      sessions.findOf({ nullifier: NULLIFIER_1, action: ACTION, tenantId: other }),
    ).toBeUndefined();
    expect(
      sessions.findOf({ nullifier: NULLIFIER_1, action: "another-action", tenantId: guardian }),
    ).toBeUndefined();
  });
});

describe("the table's own guards", () => {
  beforeEach(() => {
    recordHuman(store, guardian, NULLIFIER_1, T * 1000);
  });

  const insert = (over: Record<string, unknown> = {}, verb = "INSERT") =>
    db
      .prepare(
        `${verb} INTO guardian_world_sessions
           (nullifier, action, tenant_id, session_id, environment, created_at)
         VALUES (@nullifier, @action, @tenant_id, @session_id, @environment, @created_at)`,
      )
      .run({
        nullifier: NULLIFIER_1,
        action: ACTION,
        tenant_id: guardian,
        session_id: SESSION_1,
        environment: "staging",
        created_at: T,
        ...over,
      });

  test.each([
    ["an empty session id", { session_id: "" }],
    ["a session id in bytes, not text", { session_id: Buffer.from(SESSION_1) }],
    ["an empty environment", { environment: "" }],
    ["an environment of 33 characters", { environment: "e".repeat(33) }],
    ["a time in milliseconds", { created_at: T * 1000 }],
  ])("%s is refused", (_what, over) => {
    expect(() => insert(over)).toThrow(/CHECK constraint failed/);
    expect(rows()).toEqual([]);
  });

  test("a session is never changed, replaced or deleted", () => {
    insert();
    expect(() =>
      db.prepare("UPDATE guardian_world_sessions SET session_id = ?").run(SESSION_2),
    ).toThrow(/a session is never changed/);
    expect(() => db.prepare("UPDATE guardian_world_sessions SET created_at = ?").run(T)).toThrow(
      /a session is never changed/,
    );
    expect(() => insert({ session_id: SESSION_2 }, "INSERT OR REPLACE")).toThrow(
      /one session per verification/,
    );
    expect(() => db.prepare("DELETE FROM guardian_world_sessions").run()).toThrow(
      /a session is never deleted/,
    );
    expect(rows()).toEqual([expect.objectContaining({ session_id: SESSION_1 })]);
  });

  test("the verification it belongs to cannot be removed from under it", () => {
    insert();
    expect(() => db.prepare("DELETE FROM guardian_verifications").run()).toThrow(/FOREIGN KEY/);
  });

  test("migrate run twice leaves the table, its triggers and its rows as they were", () => {
    insert();
    const schema = () =>
      db
        .prepare(
          "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'guardian_world_sessions' ORDER BY type, name",
        )
        .all();
    const before = { schema: schema(), rows: rows() };
    expect(before.schema.map((o) => (o as { name: string }).name)).toEqual([
      "sqlite_autoindex_guardian_world_sessions_1",
      "guardian_world_sessions",
      "trg_guardian_world_sessions_no_delete",
      "trg_guardian_world_sessions_no_update",
      "trg_guardian_world_sessions_once",
    ]);
    migrate(db);
    migrate(db);
    expect({ schema: schema(), rows: rows() }).toEqual(before);
  });
});
