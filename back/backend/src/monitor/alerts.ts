import type { MonitorStore, PendingAlert } from "./store";

/**
 * Alerts and their three sinks: the database, stdout and the webhook, which is posted to again
 * until it takes an alert (`buildAlertSink`).
 *
 * Severity contract (the runbook depends on it):
 *  - INFO     recorded, never paged. The audit trail — "this happened and it was expected."
 *  - WARN     recorded + webhook. A human should look today.
 *  - CRITICAL recorded + webhook. A human should look NOW; every CRITICAL in this monitor is an
 *             event whose only mitigation is a fast human reaction (design §8: the 24h admin delay
 *             and the guardian veto are reaction windows, not automatic defenses).
 */
export type Severity = "INFO" | "WARN" | "CRITICAL";

export interface Alert {
  severity: Severity;
  /** Stable identifier, one per rule — the key the runbook is indexed by. */
  rule: string;
  /** WHAT the alert is about: a contract address, a treasury, an entity. */
  subject: string;
  detail: Record<string, unknown>;
  /** ms epoch. */
  ts: number;
  /**
   * Idempotency key. Derived from the log's (txHash, logIndex) for chain-derived alerts and from
   * (grant, interval) for the TTL sweep, so a re-scanned chunk or a restarted process re-derives
   * the SAME key and the alert is recorded once. Never include a wall clock in it.
   */
  dedupKey: string;
}

export interface AlertSink {
  emit(alert: Alert): Promise<void>;
  /**
   * Post again the alerts the webhook has not taken: due ones, oldest first, at most
   * {DELIVERIES_PER_SWEEP}, stopping at the first failure. The monitor calls it once a tick.
   */
  deliverPending(): Promise<void>;
}

/** The most late posts in one sweep: an outage's backlog reaches the channel a few at a time. */
export const DELIVERIES_PER_SWEEP = 5;
/** The attempts after which an alert is no longer posted: about 3.5 days at the longest delay. */
export const MAX_DELIVERY_ATTEMPTS = 1000;

/** How long after its `attempts`-th failed post an alert is posted again: 30 s, 1, 2 and 4
 *  minutes, then every 5 minutes. */
export function retryDelayMs(attempts: number): number {
  const steps = [30_000, 60_000, 120_000, 240_000];
  return steps[attempts - 1] ?? 300_000;
}

/** Minimal fetch shape — injected so webhook behaviour is testable without a network. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number }>;

export interface AlertSinkDeps {
  store: MonitorStore;
  /** Absent = webhook sink disabled (stdout + DB still record everything). */
  webhookUrl?: string;
  fetchImpl?: FetchLike;
  webhookTimeoutMs?: number;
  /** Seam for tests; defaults to console.log. */
  writeLine?: (line: string) => void;
  /** The clock, in milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /** Defaults to {MAX_DELIVERY_ATTEMPTS}. */
  maxAttempts?: number;
}

/** One JSON line to stdout -> journald, matching the opsLog idiom (`journalctl -u legalbody-monitor
 *  | grep monitor_alert`). Kept as its own key so alerts are greppable apart from ops chatter. */
export function logAlertLine(alert: Alert, writeLine: (line: string) => void = console.log): void {
  writeLine(
    JSON.stringify({
      monitor_alert: {
        severity: alert.severity,
        rule: alert.rule,
        subject: alert.subject,
        detail: alert.detail,
        ts: new Date(alert.ts).toISOString(),
      },
    }),
  );
}

/** Human one-liner. Discord renders `content`, Slack renders `text`; both ignore the other keys. */
export function summarize(alert: Alert): string {
  return `[${alert.severity}] ${alert.rule} — ${alert.subject}`;
}

/** The most alerts kept in memory when they could be neither recorded nor posted. */
const UNRECORDED_KEPT = 100;

/**
 * Build the fan-out sink: dedup -> stdout -> webhook, and the webhook again until it takes it.
 *
 * Order is deliberate. The DB insert is the dedup gate, so it runs first; if it throws (disk full,
 * DB locked) we still emit the line and post rather than swallow an alert: losing a CRITICAL to a
 * storage problem is the one failure mode this component cannot have.
 *
 * Delivery. An alert the webhook should get (not INFO, a URL set) is recorded `pending` before its
 * first post, so a crash in between is covered. That first post is made at once. If it fails (a
 * throw, a timeout, any status that is not 2xx: a revoked URL must post once it is fixed), the
 * alert is posted again by `deliverPending` after {retryDelayMs}, until the webhook takes it or
 * {MAX_DELIVERY_ATTEMPTS} posts have failed. Every post `deliverPending` makes says it is late, and
 * every post carries its `dedupKey` and `attempt`. A later emit of a known key stays silent: the
 * sweep is the one path that posts again.
 *
 * Two pages are safe, a lost one is not, so a page can repeat: a post that timed out may have
 * arrived, and a post the webhook took whose mark could not be written is not posted again by this
 * process but is once more after a restart.
 *
 * What the store cannot hold is held in memory, for this process: an alert neither recorded nor
 * posted (at most {UNRECORDED_KEPT}, the oldest dropped with a line), and the delay of an alert
 * whose failed post could not be marked, so it is not posted again every tick.
 */
export function buildAlertSink(deps: AlertSinkDeps): AlertSink {
  const write = deps.writeLine ?? ((l: string) => console.log(l));
  const doFetch = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = deps.webhookTimeoutMs ?? 10_000;
  const now = deps.now ?? Date.now;
  const maxAttempts = deps.maxAttempts ?? MAX_DELIVERY_ATTEMPTS;
  /** Keys the webhook took whose mark could not be written: the sweep writes the mark again and
   *  this process never posts them again. */
  const takenUnmarked = new Set<string>();
  /** Keys whose failed post could not be marked → not before this time (ms), in this process. */
  const deferred = new Map<string, number>();
  /** Alerts neither recorded nor posted, oldest first: posted by the sweep like a waiting row. */
  const unrecorded = new Map<string, { alert: Alert; attempts: number; next: number }>();

  const line = (fields: Record<string, unknown>) => write(JSON.stringify(fields));

  /** One post of `alert`, its `attempt`-th; `late` when the sweep makes it. True when the webhook
   *  took it. */
  async function post(url: string, alert: Alert, attempt: number, late: boolean): Promise<boolean> {
    const marker = late
      ? ` (posted late: attempt ${attempt}, alert of ${new Date(alert.ts).toISOString()})`
      : "";
    try {
      const res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          severity: alert.severity,
          rule: alert.rule,
          subject: alert.subject,
          detail: alert.detail,
          ts: new Date(alert.ts).toISOString(),
          dedupKey: alert.dedupKey,
          attempt,
          // Discord requires `content`, Slack requires `text`: without these the POST is a 400
          // and the operator is left with a webhook that is configured but silent.
          content: `${summarize(alert)}${marker}`,
          text: `${summarize(alert)}${marker}`,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return true;
      line({
        monitor_error: "webhook_rejected",
        rule: alert.rule,
        status: res.status,
        attempt,
        dedupKey: alert.dedupKey,
      });
    } catch (err) {
      // Never fatal: a down webhook must not stop the watcher. The alert is in the DB and on
      // stdout, and the sweep posts it again.
      line({
        monitor_error: "webhook_failed",
        rule: alert.rule,
        message: (err as Error).message,
        attempt,
        dedupKey: alert.dedupKey,
      });
    }
    return false;
  }

  const lateLine = (alert: Alert, attempt: number) =>
    line({
      monitor_delivery: "webhook_delivered_late",
      rule: alert.rule,
      attempt,
      dedupKey: alert.dedupKey,
    });
  const gaveUpLine = (alert: Alert, attempts: number) =>
    line({
      monitor_error: "webhook_gave_up",
      rule: alert.rule,
      attempts,
      dedupKey: alert.dedupKey,
    });

  /** Write what one post of a recorded `alert` came to. A mark that cannot be written is one line,
   *  and a failed post's delay is then kept in memory. */
  function settle(alert: Alert, attempt: number, taken: boolean, late: boolean): void {
    const markFailed = (err: unknown) =>
      line({
        monitor_error: "alert_delivery_mark_failed",
        rule: alert.rule,
        dedupKey: alert.dedupKey,
        message: (err as Error).message,
      });
    if (taken) {
      deferred.delete(alert.dedupKey);
      if (late) lateLine(alert, attempt);
      try {
        deps.store.markAlertDelivered(alert.dedupKey, now());
      } catch (err) {
        takenUnmarked.add(alert.dedupKey);
        markFailed(err);
      }
      return;
    }
    try {
      if (attempt >= maxAttempts) {
        deps.store.giveUpAlert(alert.dedupKey, now());
        gaveUpLine(alert, attempt);
      } else deps.store.markAlertAttemptFailed(alert.dedupKey, now() + retryDelayMs(attempt));
      deferred.delete(alert.dedupKey);
    } catch (err) {
      deferred.set(alert.dedupKey, now() + retryDelayMs(attempt));
      markFailed(err);
    }
  }

  /** Write what one post of an unrecorded `alert` came to, in memory. */
  function settleUnrecorded(alert: Alert, attempt: number, taken: boolean): void {
    if (taken) {
      unrecorded.delete(alert.dedupKey);
      lateLine(alert, attempt);
      return;
    }
    if (attempt >= maxAttempts) {
      unrecorded.delete(alert.dedupKey);
      gaveUpLine(alert, attempt);
      return;
    }
    unrecorded.set(alert.dedupKey, {
      alert,
      attempts: attempt,
      next: now() + retryDelayMs(attempt),
    });
  }

  /** Keep an alert that could be neither recorded nor posted, for the sweep. */
  function keepUnrecorded(alert: Alert): void {
    if (!unrecorded.has(alert.dedupKey) && unrecorded.size >= UNRECORDED_KEPT) {
      const [oldest] = unrecorded.keys();
      if (oldest !== undefined) {
        const dropped = unrecorded.get(oldest);
        unrecorded.delete(oldest);
        line({
          monitor_error: "alert_delivery_dropped",
          rule: dropped?.alert.rule,
          dedupKey: oldest,
        });
      }
    }
    unrecorded.set(alert.dedupKey, { alert, attempts: 1, next: now() + retryDelayMs(1) });
  }

  return {
    async emit(alert: Alert): Promise<void> {
      const deliver = Boolean(deps.webhookUrl) && alert.severity !== "INFO";
      let fresh = true;
      let recorded = true;
      try {
        fresh = deps.store.recordAlert(alert, { deliver });
      } catch (err) {
        recorded = false;
        line({
          monitor_error: "alert_persist_failed",
          rule: alert.rule,
          message: (err as Error).message,
        });
      }
      if (!fresh) return; // already recorded (re-scanned chunk / restart): stay silent.
      // Recorded now: the row carries it, not the memory of an earlier failed record.
      if (recorded) unrecorded.delete(alert.dedupKey);

      logAlertLine(alert, write);

      const url = deps.webhookUrl;
      if (!deliver || !url) return;
      const taken = await post(url, alert, 1, false);
      if (recorded) settle(alert, 1, taken, false);
      else if (!taken) keepUnrecorded(alert);
    },

    async deliverPending(): Promise<void> {
      const url = deps.webhookUrl;
      if (!url) return;
      for (const key of [...takenUnmarked]) {
        try {
          deps.store.markAlertDelivered(key, now());
          takenUnmarked.delete(key);
        } catch {
          // Still unwritable: tried again next sweep, and the alert is not posted again.
        }
      }
      const at = now();
      let rows: PendingAlert[] = [];
      try {
        rows = deps.store
          .listPendingAlerts(at, DELIVERIES_PER_SWEEP + takenUnmarked.size + deferred.size)
          .filter((a) => !takenUnmarked.has(a.dedupKey) && !((deferred.get(a.dedupKey) ?? 0) > at));
      } catch (err) {
        // The alerts held in memory still go out.
        line({ monitor_error: "alert_delivery_list_failed", message: (err as Error).message });
      }
      const due = [
        ...rows.map(({ attempts, ...alert }) => ({ alert, attempts, recorded: true })),
        ...[...unrecorded.values()]
          .filter((u) => u.next <= at)
          .map((u) => ({ alert: u.alert, attempts: u.attempts, recorded: false })),
      ]
        .sort((a, b) => a.alert.ts - b.alert.ts)
        .slice(0, DELIVERIES_PER_SWEEP);
      for (const d of due) {
        const attempt = d.attempts + 1;
        const taken = await post(url, d.alert, attempt, true);
        if (d.recorded) settle(d.alert, attempt, taken, true);
        else settleUnrecorded(d.alert, attempt, taken);
        // A channel that refused one is not asked again this sweep: a dead one costs one timeout.
        if (!taken) break;
      }
    },
  };
}
