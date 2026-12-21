import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import type { Alert, Severity } from "./alerts";

/**
 * The monitor's own SQLite database (`${DATA_DIR}/monitor.db`).
 *
 * Deliberately separate from legalbody.db. Two reasons, both operational: the monitor must never
 * hold a WRITE handle on the money-path database (a wedged watcher must not be able to block an
 * onboarding), and its tables must never enter those migrations — this process is meant to be
 * runnable from a different box, or deleted and restarted from a cold cursor, without touching
 * anything the API owns.
 *
 * Five tables:
 *  - `cursor`      the single last-scanned block; the reason a restart does not re-page.
 *  - `open_grants` grants seen but not yet revoked — the working set rule 2 sweeps for TTL.
 *  - `alerts`      every alert at every severity. This IS the audit log and the guardian
 *                  notification record required by design §8, which is why INFO is written too.
 *                  It also carries each alert's delivery to the webhook (`delivery`: none, pending,
 *                  delivered, gave_up), which the sink's sweep reads to post again what failed.
 *  - `legal_bodies_seen` every legal body whose `LegalBodyCreated` the monitor read on chain. The
 *                  API's own record of legal bodies is the other half of the watch set; this half
 *                  covers a body created while the API was down, or on a factory the API no longer
 *                  names, so the monitor keeps watching it either way.
 *  - `legal_body_guardians` the last change of guardian the monitor read on chain for each legal
 *                  body (the factory's `GuardianChanged`). It names the body's guardian in the
 *                  watch set over both halves above, which keep the guardian of the creation, so
 *                  alerts name the wallet that controls the body now, after a restart too.
 */

/** A legal body as the monitor first saw it created. Addresses are stored lowercase. */
export interface SeenLegalBody {
  address: string;
  factory: string;
  /** decimal string */
  agentId: string | null;
  guardian: string | null;
  block: bigint;
  tx: string;
}

/** The last change of guardian read for a legal body. Addresses are stored lowercase. */
export interface LegalBodyGuardian {
  address: string;
  guardian: string;
  block: bigint;
  tx: string;
}

export interface OpenGrant {
  role: string;
  account: string;
  grantedAtBlock: bigint;
  /** ms epoch, taken from the BLOCK timestamp where available — see monitor.ts. */
  grantedAtTs: number;
  alertedCount: number;
}

export interface StoredAlert {
  id: number;
  ts: number;
  severity: Severity;
  rule: string;
  subject: string;
  detail: unknown;
}

export interface MonitorStore {
  /** undefined = cold start; the caller must fall back to `latest - MONITOR_LOOKBACK_BLOCKS`. */
  getCursor(): bigint | undefined;
  setCursor(block: bigint): void;
  /** Idempotent: a re-scan of the same log is a no-op (PRIMARY KEY on role+account). */
  openGrant(g: Omit<OpenGrant, "alertedCount">): void;
  closeGrant(role: string, account: string): void;
  listOpenGrants(): OpenGrant[];
  setGrantAlertedCount(role: string, account: string, count: number): void;
  /** @returns true if this alert is NEW. false means the dedup key was already recorded, and the
   *  caller must not re-emit it to stdout or the webhook. `deliver`: the sink posts it to the
   *  webhook, so it is recorded `pending` and posted again until the webhook takes it; otherwise
   *  `none`, and no sweep ever posts it. */
  recordAlert(alert: Alert, opts?: { deliver?: boolean }): boolean;
  listAlerts(limit?: number): StoredAlert[];
  /** The alerts waiting for the webhook whose next attempt is due at `now`, oldest first, at most
   *  `limit`. */
  listPendingAlerts(now: number, limit: number): PendingAlert[];
  /** The webhook took it: no more posts. */
  markAlertDelivered(dedupKey: string, at: number): void;
  /** One more post failed: its count goes up, and the next is not before `nextAttemptAt`. */
  markAlertAttemptFailed(dedupKey: string, nextAttemptAt: number): void;
  /** Posted too many times without success: the last failed post is counted, no more posts, and
   *  `at` is kept in `next_attempt_at` as the time it was given up (the heartbeat reads it). */
  giveUpAlert(dedupKey: string, at: number): void;
  /** Idempotent: the first sighting of a body wins (a re-scanned creation log is a no-op). */
  recordLegalBody(body: SeenLegalBody): void;
  listLegalBodies(): SeenLegalBody[];
  /** One row a body: a change read in the same block or a later one replaces it, a change from
   *  an earlier block is a no-op. */
  recordLegalBodyGuardian(change: LegalBodyGuardian): void;
  listLegalBodyGuardians(): LegalBodyGuardian[];
  close(): void;
}

export function openMonitorDatabase(path: string): Database.Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  return db;
}

/** A stored detail, or a stand-in when it is not JSON (only a hand-edited row): one such row must
 *  not stop every delivery after it. */
function parsedDetail(detail: string): Record<string, unknown> {
  try {
    return JSON.parse(detail) as Record<string, unknown>;
  } catch {
    return { unreadable: "the stored detail is not JSON" };
  }
}

/** An alert waiting for the webhook: the alert as recorded, and how many posts of it failed. */
export interface PendingAlert extends Alert {
  attempts: number;
}

/** The delivery columns of `alerts`, added to a table made before they existed. */
const ALERT_DELIVERY_COLUMNS: readonly (readonly [name: string, ddl: string])[] = [
  [
    "delivery",
    "delivery TEXT NOT NULL DEFAULT 'none' CHECK (delivery IN ('none','pending','delivered','gave_up'))",
  ],
  ["delivery_attempts", "delivery_attempts INTEGER NOT NULL DEFAULT 0"],
  ["next_attempt_at", "next_attempt_at INTEGER NOT NULL DEFAULT 0"],
  ["delivered_at", "delivered_at INTEGER"],
];

export function migrateMonitor(db: Database.Database): void {
  db.exec(`
    -- Single row (id=1). Block numbers are decimal STRINGS: SQLite INTEGER is signed 64-bit and
    -- these are uint256 in principle; strings keep the type honest and round-trip through BigInt.
    CREATE TABLE IF NOT EXISTS cursor (
      id                 INTEGER PRIMARY KEY CHECK (id = 1),
      last_scanned_block TEXT NOT NULL
    );

    -- Grants that must be revoked. Standing executor grants and DEFAULT_ADMIN_ROLE are NOT stored
    -- here (see rules.ts): they are permanent by design, and a TTL sweep over them would page
    -- forever every 15 minutes — the fastest known way to make an on-call ignore this monitor.
    CREATE TABLE IF NOT EXISTS open_grants (
      role             TEXT NOT NULL,
      account          TEXT NOT NULL,
      granted_at_block TEXT NOT NULL,
      granted_at_ts    INTEGER NOT NULL,
      alerted_count    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (role, account)
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      ts        INTEGER NOT NULL,
      severity  TEXT NOT NULL CHECK (severity IN ('INFO','WARN','CRITICAL')),
      rule      TEXT NOT NULL,
      subject   TEXT NOT NULL,
      detail    TEXT NOT NULL,
      -- Replay guard. A chunk that was scanned but crashed before the cursor advanced is re-read
      -- on the next tick; without this the operator would be paged twice for one event.
      dedup_key TEXT NOT NULL UNIQUE,
      -- Delivery to the webhook. 'none': never posted by a sweep (INFO, no webhook, or recorded
      -- before these columns existed). 'pending': posted again, oldest first, until 'delivered'
      -- or, after too many attempts, 'gave_up'.
      delivery TEXT NOT NULL DEFAULT 'none' CHECK (delivery IN ('none','pending','delivered','gave_up')),
      delivery_attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      delivered_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_alerts_ts ON alerts(ts);
    CREATE INDEX IF NOT EXISTS idx_alerts_severity ON alerts(severity, ts);

    -- Append-only. A body address is fixed at creation, so its first sighting is final.
    CREATE TABLE IF NOT EXISTS legal_bodies_seen (
      address  TEXT PRIMARY KEY,
      factory  TEXT NOT NULL,
      agent_id TEXT,
      guardian TEXT,
      block    INTEGER NOT NULL,
      tx       TEXT NOT NULL
    );

    -- One row a body: its guardian after the last change the monitor read, and where it read it.
    CREATE TABLE IF NOT EXISTS legal_body_guardians (
      address  TEXT PRIMARY KEY,
      guardian TEXT NOT NULL,
      block    INTEGER NOT NULL,
      tx       TEXT NOT NULL
    );
  `);
  // A table made before delivery existed gains its columns. Its rows read 'none': no alert recorded
  // before this ran is ever posted again, and an older build still inserts its six columns.
  const columns = new Set(
    (db.prepare("PRAGMA table_info(alerts)").all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, ddl] of ALERT_DELIVERY_COLUMNS)
    if (!columns.has(name)) db.exec(`ALTER TABLE alerts ADD COLUMN ${ddl}`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_alerts_pending ON alerts(id) WHERE delivery = 'pending'");
}

interface GrantRow {
  role: string;
  account: string;
  granted_at_block: string;
  granted_at_ts: number;
  alerted_count: number;
}

export class SqliteMonitorStore implements MonitorStore {
  constructor(private readonly db: Database.Database) {}

  static open(path: string): SqliteMonitorStore {
    const db = openMonitorDatabase(path);
    migrateMonitor(db);
    return new SqliteMonitorStore(db);
  }

  getCursor(): bigint | undefined {
    const row = this.db.prepare("SELECT last_scanned_block AS b FROM cursor WHERE id = 1").get() as
      | { b: string }
      | undefined;
    return row ? BigInt(row.b) : undefined;
  }

  setCursor(block: bigint): void {
    this.db
      .prepare(
        "INSERT INTO cursor (id, last_scanned_block) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET last_scanned_block = excluded.last_scanned_block",
      )
      .run(block.toString());
  }

  openGrant(g: Omit<OpenGrant, "alertedCount">): void {
    // DO NOTHING, not DO UPDATE: a re-scan must not reset grantedAtTs, or a replayed chunk would
    // silently restart the TTL clock on a grant that has already been standing too long.
    this.db
      .prepare(
        "INSERT INTO open_grants (role, account, granted_at_block, granted_at_ts) VALUES (?,?,?,?) ON CONFLICT(role, account) DO NOTHING",
      )
      .run(
        g.role.toLowerCase(),
        g.account.toLowerCase(),
        g.grantedAtBlock.toString(),
        g.grantedAtTs,
      );
  }

  closeGrant(role: string, account: string): void {
    this.db
      .prepare("DELETE FROM open_grants WHERE role = ? AND account = ?")
      .run(role.toLowerCase(), account.toLowerCase());
  }

  listOpenGrants(): OpenGrant[] {
    return (
      this.db.prepare("SELECT * FROM open_grants ORDER BY granted_at_ts").all() as GrantRow[]
    ).map((r) => ({
      role: r.role,
      account: r.account,
      grantedAtBlock: BigInt(r.granted_at_block),
      grantedAtTs: r.granted_at_ts,
      alertedCount: r.alerted_count,
    }));
  }

  setGrantAlertedCount(role: string, account: string, count: number): void {
    this.db
      .prepare("UPDATE open_grants SET alerted_count = ? WHERE role = ? AND account = ?")
      .run(count, role.toLowerCase(), account.toLowerCase());
  }

  recordAlert(alert: Alert, opts: { deliver?: boolean } = {}): boolean {
    const info = this.db
      .prepare(
        "INSERT INTO alerts (ts, severity, rule, subject, detail, dedup_key, delivery) VALUES (?,?,?,?,?,?,?) ON CONFLICT(dedup_key) DO NOTHING",
      )
      .run(
        alert.ts,
        alert.severity,
        alert.rule,
        alert.subject,
        JSON.stringify(alert.detail),
        alert.dedupKey,
        opts.deliver ? "pending" : "none",
      );
    return info.changes === 1;
  }

  listPendingAlerts(now: number, limit: number): PendingAlert[] {
    const rows = this.db
      .prepare(
        "SELECT ts, severity, rule, subject, detail, dedup_key, delivery_attempts FROM alerts WHERE delivery = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT ?",
      )
      .all(now, limit) as {
      ts: number;
      severity: Severity;
      rule: string;
      subject: string;
      detail: string;
      dedup_key: string;
      delivery_attempts: number;
    }[];
    return rows.map((r) => ({
      ts: r.ts,
      severity: r.severity,
      rule: r.rule,
      subject: r.subject,
      detail: parsedDetail(r.detail),
      dedupKey: r.dedup_key,
      attempts: r.delivery_attempts,
    }));
  }

  markAlertDelivered(dedupKey: string, at: number): void {
    this.db
      .prepare("UPDATE alerts SET delivery = 'delivered', delivered_at = ? WHERE dedup_key = ?")
      .run(at, dedupKey);
  }

  markAlertAttemptFailed(dedupKey: string, nextAttemptAt: number): void {
    this.db
      .prepare(
        "UPDATE alerts SET delivery_attempts = delivery_attempts + 1, next_attempt_at = ? WHERE dedup_key = ? AND delivery = 'pending'",
      )
      .run(nextAttemptAt, dedupKey);
  }

  giveUpAlert(dedupKey: string, at: number): void {
    this.db
      .prepare(
        "UPDATE alerts SET delivery = 'gave_up', delivery_attempts = delivery_attempts + 1, next_attempt_at = ? WHERE dedup_key = ? AND delivery = 'pending'",
      )
      .run(at, dedupKey);
  }

  listAlerts(limit = 100): StoredAlert[] {
    const rows = this.db
      .prepare(
        "SELECT id, ts, severity, rule, subject, detail FROM alerts ORDER BY id DESC LIMIT ?",
      )
      .all(limit) as {
      id: number;
      ts: number;
      severity: Severity;
      rule: string;
      subject: string;
      detail: string;
    }[];
    return rows.map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
  }

  recordLegalBody(body: SeenLegalBody): void {
    this.db
      .prepare(
        "INSERT INTO legal_bodies_seen (address, factory, agent_id, guardian, block, tx) VALUES (?,?,?,?,?,?) ON CONFLICT(address) DO NOTHING",
      )
      .run(
        body.address.toLowerCase(),
        body.factory.toLowerCase(),
        body.agentId,
        body.guardian?.toLowerCase() ?? null,
        body.block,
        body.tx.toLowerCase(),
      );
  }

  listLegalBodies(): SeenLegalBody[] {
    const rows = this.db
      .prepare(
        "SELECT address, factory, agent_id, guardian, block, tx FROM legal_bodies_seen ORDER BY rowid",
      )
      .safeIntegers(true)
      .all() as {
      address: string;
      factory: string;
      agent_id: string | null;
      guardian: string | null;
      block: bigint;
      tx: string;
    }[];
    return rows.map((r) => ({
      address: r.address,
      factory: r.factory,
      agentId: r.agent_id,
      guardian: r.guardian,
      block: BigInt(r.block),
      tx: r.tx,
    }));
  }

  recordLegalBodyGuardian(change: LegalBodyGuardian): void {
    // A change read again with its window is the same row; a later one moves it on.
    this.db
      .prepare(
        `INSERT INTO legal_body_guardians (address, guardian, block, tx) VALUES (?,?,?,?)
         ON CONFLICT(address) DO UPDATE SET guardian = excluded.guardian, block = excluded.block, tx = excluded.tx
         WHERE excluded.block >= legal_body_guardians.block`,
      )
      .run(
        change.address.toLowerCase(),
        change.guardian.toLowerCase(),
        change.block,
        change.tx.toLowerCase(),
      );
  }

  listLegalBodyGuardians(): LegalBodyGuardian[] {
    const rows = this.db
      .prepare("SELECT address, guardian, block, tx FROM legal_body_guardians ORDER BY rowid")
      .safeIntegers(true)
      .all() as { address: string; guardian: string; block: bigint; tx: string }[];
    return rows.map((r) => ({
      address: r.address,
      guardian: r.guardian,
      block: BigInt(r.block),
      tx: r.tx,
    }));
  }

  close(): void {
    this.db.close();
  }
}
