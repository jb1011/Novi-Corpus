import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import type { Alert } from "../../src/monitor/alerts";
import { SqliteMonitorStore } from "../../src/monitor/store";
import { ADDR } from "./helpers";

function tempDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "novi-monitor-")), "monitor.db");
}

function alert(over: Partial<Alert> = {}): Alert {
  return {
    severity: "CRITICAL",
    rule: "controller_role_granted",
    subject: ADDR.controller,
    detail: { role: "0x01", account: ADDR.helper },
    ts: 1_700_000_000_000,
    dedupKey: "controller_role_granted:0xtx:0",
    ...over,
  };
}

describe("cursor", () => {
  test("cold start reports no cursor", () => {
    const store = SqliteMonitorStore.open(":memory:");
    expect(store.getCursor()).toBeUndefined();
  });

  test("survives a restart — the whole point of persisting it", () => {
    const path = tempDbPath();
    const first = SqliteMonitorStore.open(path);
    first.setCursor(57_726_006n);
    first.close();

    const reopened = SqliteMonitorStore.open(path);
    expect(reopened.getCursor()).toBe(57_726_006n);
    reopened.close();
  });

  test("is a single row, not an append log", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(1n);
    store.setCursor(2n);
    store.setCursor(3n);
    expect(store.getCursor()).toBe(3n);
  });

  test("round-trips a block number beyond Number.MAX_SAFE_INTEGER", () => {
    const store = SqliteMonitorStore.open(":memory:");
    const huge = 2n ** 70n;
    store.setCursor(huge);
    expect(store.getCursor()).toBe(huge);
  });
});

describe("open_grants", () => {
  test("opens, lists and closes on (role, account)", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.openGrant({
      role: "0xrole",
      account: ADDR.helper,
      grantedAtBlock: 100n,
      grantedAtTs: 1000,
    });
    expect(store.listOpenGrants()).toHaveLength(1);
    store.closeGrant("0xrole", ADDR.helper);
    expect(store.listOpenGrants()).toHaveLength(0);
  });

  test("addresses are matched case-insensitively (the chain gives us checksums)", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.openGrant({
      role: "0xROLE",
      account: ADDR.helper.toUpperCase(),
      grantedAtBlock: 1n,
      grantedAtTs: 1,
    });
    store.closeGrant("0xrole", ADDR.helper.toLowerCase());
    expect(store.listOpenGrants()).toHaveLength(0);
  });

  test("a re-scanned grant does NOT restart the TTL clock", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.openGrant({ role: "0xr", account: "0xa", grantedAtBlock: 1n, grantedAtTs: 1000 });
    store.openGrant({ role: "0xr", account: "0xa", grantedAtBlock: 1n, grantedAtTs: 9_999_999 });
    expect(store.listOpenGrants()[0]?.grantedAtTs).toBe(1000);
  });

  test("alertedCount persists across a restart, so escalation resumes where it stopped", () => {
    const path = tempDbPath();
    const first = SqliteMonitorStore.open(path);
    first.openGrant({ role: "0xr", account: "0xa", grantedAtBlock: 1n, grantedAtTs: 1000 });
    first.setGrantAlertedCount("0xr", "0xa", 4);
    first.close();

    const reopened = SqliteMonitorStore.open(path);
    expect(reopened.listOpenGrants()[0]?.alertedCount).toBe(4);
    reopened.close();
  });
});

describe("alerts", () => {
  test("records an alert and reports it as new", () => {
    const store = SqliteMonitorStore.open(":memory:");
    expect(store.recordAlert(alert())).toBe(true);
    const [stored] = store.listAlerts();
    expect(stored?.rule).toBe("controller_role_granted");
    expect(stored?.detail).toEqual({ role: "0x01", account: ADDR.helper });
  });

  test("the same dedup key is recorded ONCE and reported as not-new", () => {
    const store = SqliteMonitorStore.open(":memory:");
    expect(store.recordAlert(alert())).toBe(true);
    expect(store.recordAlert(alert({ ts: 2_000_000_000_000 }))).toBe(false);
    expect(store.listAlerts()).toHaveLength(1);
  });

  test("different dedup keys coexist", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordAlert(alert({ dedupKey: "a" }));
    store.recordAlert(alert({ dedupKey: "b" }));
    expect(store.listAlerts()).toHaveLength(2);
  });

  test("INFO is persisted too — the audit trail is the point", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordAlert(alert({ severity: "INFO", rule: "controller_relayed", dedupKey: "i" }));
    expect(store.listAlerts()[0]?.severity).toBe("INFO");
  });

  test("survives a restart (it is the audit log)", () => {
    const path = tempDbPath();
    const first = SqliteMonitorStore.open(path);
    first.recordAlert(alert());
    first.close();
    const reopened = SqliteMonitorStore.open(path);
    expect(reopened.listAlerts()).toHaveLength(1);
    // And a replay after the restart still dedups.
    expect(reopened.recordAlert(alert())).toBe(false);
    reopened.close();
  });
});

describe("legal_bodies_seen", () => {
  const BODY = {
    address: "0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb",
    factory: "0xA1A1a1a1A1A1A1A1A1a1a1a1a1a1A1A1a1A1a1a1",
    agentId: "77",
    guardian: ADDR.guardian,
    block: 9_007_199_254_740_993n,
    tx: `0x${"E1".repeat(32)}`,
  };

  test("round-trips a body, lowercased, across a restart, with a block beyond Number.MAX_SAFE_INTEGER", () => {
    const path = tempDbPath();
    const store = SqliteMonitorStore.open(path);
    store.recordLegalBody(BODY);
    store.close();
    const reopened = SqliteMonitorStore.open(path);
    expect(reopened.listLegalBodies()).toEqual([
      {
        address: BODY.address.toLowerCase(),
        factory: BODY.factory.toLowerCase(),
        agentId: "77",
        guardian: ADDR.guardian.toLowerCase(),
        block: 9_007_199_254_740_993n,
        tx: BODY.tx.toLowerCase(),
      },
    ]);
    reopened.close();
  });

  test("the first sighting wins: a re-scanned creation is a no-op, in any casing", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordLegalBody(BODY);
    store.recordLegalBody({ ...BODY, address: BODY.address.toLowerCase(), block: 1n });
    expect(store.listLegalBodies().map((b) => b.block)).toEqual([9_007_199_254_740_993n]);
    store.close();
  });

  test("a body with no agent id or guardian is stored with nulls", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordLegalBody({ ...BODY, agentId: null, guardian: null });
    expect(store.listLegalBodies()[0]).toMatchObject({ agentId: null, guardian: null });
    store.close();
  });
});

describe("legal_body_guardians", () => {
  const CHANGE = {
    address: "0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb",
    guardian: "0x6767676767676767676767676767676767676767",
    block: 9_007_199_254_740_993n,
    tx: `0x${"E2".repeat(32)}`,
  };

  test("keeps the last change of guardian of each body, lowercased, across a restart", () => {
    const path = tempDbPath();
    const store = SqliteMonitorStore.open(path);
    store.recordLegalBodyGuardian(CHANGE);
    store.close();
    const reopened = SqliteMonitorStore.open(path);
    expect(reopened.listLegalBodyGuardians()).toEqual([
      {
        address: CHANGE.address.toLowerCase(),
        guardian: CHANGE.guardian,
        block: 9_007_199_254_740_993n,
        tx: CHANGE.tx.toLowerCase(),
      },
    ]);
    reopened.close();
  });

  test("a change from a later block replaces it; one from an earlier block does not", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordLegalBodyGuardian({ ...CHANGE, block: 10n });
    store.recordLegalBodyGuardian({ ...CHANGE, guardian: ADDR.helper, block: 5n });
    expect(store.listLegalBodyGuardians().map((g) => g.guardian)).toEqual([CHANGE.guardian]);
    store.recordLegalBodyGuardian({
      ...CHANGE,
      address: CHANGE.address.toLowerCase(),
      guardian: ADDR.guardian,
      block: 11n,
    });
    expect(store.listLegalBodyGuardians()).toMatchObject([
      { guardian: ADDR.guardian.toLowerCase(), block: 11n },
    ]);
    store.close();
  });

  test("leaves the sighting of the body's creation as it was", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordLegalBody({
      address: CHANGE.address,
      factory: ADDR.legalBodyFactory,
      agentId: "77",
      guardian: ADDR.guardian,
      block: 1n,
      tx: "0x01",
    });
    store.recordLegalBodyGuardian(CHANGE);
    expect(store.listLegalBodies()).toMatchObject([{ guardian: ADDR.guardian.toLowerCase() }]);
    store.close();
  });
});

describe("migration", () => {
  test("is idempotent", () => {
    const path = tempDbPath();
    SqliteMonitorStore.open(path).close();
    expect(() => SqliteMonitorStore.open(path).close()).not.toThrow();
  });
});

describe("alert delivery", () => {
  /** The alerts table as it was made before delivery existed: six columns. */
  const OLD_ALERTS_DDL = `
    CREATE TABLE alerts (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      ts        INTEGER NOT NULL,
      severity  TEXT NOT NULL CHECK (severity IN ('INFO','WARN','CRITICAL')),
      rule      TEXT NOT NULL,
      subject   TEXT NOT NULL,
      detail    TEXT NOT NULL,
      dedup_key TEXT NOT NULL UNIQUE
    );`;
  const OLD_INSERT =
    "INSERT INTO alerts (ts, severity, rule, subject, detail, dedup_key) VALUES (?,?,?,?,?,?)";

  test("a database made before delivery gains its columns: its old alerts are never posted again, and an older build still inserts", () => {
    const path = tempDbPath();
    const old = new Database(path);
    old.exec(OLD_ALERTS_DDL);
    old.prepare(OLD_INSERT).run(1, "CRITICAL", "beacon_upgraded", ADDR.beacon, "{}", "old:1");
    old.close();

    const store = SqliteMonitorStore.open(path);
    expect(store.listPendingAlerts(Number.MAX_SAFE_INTEGER, 100)).toEqual([]);
    expect(store.listAlerts()).toHaveLength(1);
    store.close();
    // A second open changes nothing.
    const again = SqliteMonitorStore.open(path);
    expect(again.listPendingAlerts(Number.MAX_SAFE_INTEGER, 100)).toEqual([]);
    again.close();

    // An older build, which knows six columns, still records an alert, as `none`.
    const older = new Database(path);
    older
      .prepare(OLD_INSERT)
      .run(2, "WARN", "factory_ownership_transferred", ADDR.factory, "{}", "old:2");
    older.close();
    const reopened = SqliteMonitorStore.open(path);
    expect(reopened.listAlerts()).toHaveLength(2);
    expect(reopened.listPendingAlerts(Number.MAX_SAFE_INTEGER, 100)).toEqual([]);
    reopened.close();
  });

  test("an alert recorded to deliver is pending, due at once; one recorded not to is never listed", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordAlert(alert({ dedupKey: "a" }), { deliver: true });
    store.recordAlert(alert({ dedupKey: "b" }));
    store.recordAlert(alert({ dedupKey: "c" }), { deliver: false });
    expect(store.listPendingAlerts(0, 10)).toEqual([{ ...alert({ dedupKey: "a" }), attempts: 0 }]);
  });

  test("pending alerts are listed oldest first, at most the limit, and only once due", () => {
    const store = SqliteMonitorStore.open(":memory:");
    for (const key of ["1", "2", "3"])
      store.recordAlert(alert({ dedupKey: key }), { deliver: true });
    expect(store.listPendingAlerts(0, 2).map((a) => a.dedupKey)).toEqual(["1", "2"]);
    store.markAlertAttemptFailed("1", 5_000);
    expect(store.listPendingAlerts(4_999, 10).map((a) => a.dedupKey)).toEqual(["2", "3"]);
    const due = store.listPendingAlerts(5_000, 10);
    expect(due.map((a) => [a.dedupKey, a.attempts])).toEqual([
      ["1", 1],
      ["2", 0],
      ["3", 0],
    ]);
  });

  test("delivered and given up are final: never listed, and a later failure mark changes nothing", () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.recordAlert(alert({ dedupKey: "d" }), { deliver: true });
    store.recordAlert(alert({ dedupKey: "g" }), { deliver: true });
    store.markAlertDelivered("d", 10);
    store.giveUpAlert("g", 20);
    store.markAlertAttemptFailed("d", 0);
    store.markAlertAttemptFailed("g", 0);
    expect(store.listPendingAlerts(Number.MAX_SAFE_INTEGER, 10)).toEqual([]);
  });

  test("giving up counts the post that just failed, and keeps when it was given up", () => {
    const path = tempDbPath();
    const store = SqliteMonitorStore.open(path);
    store.recordAlert(alert({ dedupKey: "g" }), { deliver: true });
    store.markAlertAttemptFailed("g", 1);
    store.markAlertAttemptFailed("g", 2);
    store.giveUpAlert("g", 7_000);
    store.close();
    const raw = new Database(path, { readonly: true });
    expect(
      raw.prepare("SELECT delivery, delivery_attempts, next_attempt_at FROM alerts").get(),
    ).toEqual({ delivery: "gave_up", delivery_attempts: 3, next_attempt_at: 7_000 });
    raw.close();
  });

  test("a stored detail that is not JSON does not stop the listing", () => {
    const path = tempDbPath();
    const store = SqliteMonitorStore.open(path);
    store.recordAlert(alert({ dedupKey: "bad" }), { deliver: true });
    store.recordAlert(alert({ dedupKey: "good" }), { deliver: true });
    const raw = new Database(path);
    raw.prepare("UPDATE alerts SET detail = 'not json' WHERE dedup_key = 'bad'").run();
    raw.close();
    const listed = store.listPendingAlerts(0, 10);
    expect(listed.map((a) => a.dedupKey)).toEqual(["bad", "good"]);
    expect(listed[0]?.detail).toEqual({ unreadable: "the stored detail is not JSON" });
    store.close();
  });

  test("a waiting alert survives a restart, with its count and its next attempt", () => {
    const path = tempDbPath();
    const store = SqliteMonitorStore.open(path);
    store.recordAlert(alert({ dedupKey: "w" }), { deliver: true });
    store.markAlertAttemptFailed("w", 9_000);
    store.close();
    const again = SqliteMonitorStore.open(path);
    expect(again.listPendingAlerts(8_999, 10)).toEqual([]);
    expect(again.listPendingAlerts(9_000, 10).map((a) => a.attempts)).toEqual([1]);
    again.close();
  });
});
