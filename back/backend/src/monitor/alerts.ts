import type { MonitorStore } from "./store";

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
 * {MAX_DELIVERY_ATTEMPTS} posts have failed. A timed-out post may have arrived, so a late post can
 * repeat one: two pages are safe, a lost page is not. A late post says so in its text, and every
 * post carries its `dedupKey` and `attempt`. A later emit of a known key stays silent: the sweep is
 * the one path that posts again.
 */
export function buildAlertSink(deps: AlertSinkDeps): AlertSink {
  const write = deps.writeLine ?? ((l: string) => console.log(l));
  const doFetch = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = deps.webhookTimeoutMs ?? 10_000;
  const now = deps.now ?? Date.now;
  const maxAttempts = deps.maxAttempts ?? MAX_DELIVERY_ATTEMPTS;
  /** Keys the webhook took whose mark could not be written: the sweep writes the mark again and
   *  never posts them again. */
  const takenUnmarked = new Set<string>();

  /** One post of `alert`, its `attempt`-th. True when the webhook took it. */
  async function post(url: string, alert: Alert, attempt: number): Promise<boolean> {
    const late =
      attempt > 1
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
          content: `${summarize(alert)}${late}`,
          text: `${summarize(alert)}${late}`,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return true;
      write(
        JSON.stringify({
          monitor_error: "webhook_rejected",
          rule: alert.rule,
          status: res.status,
          attempt,
          dedupKey: alert.dedupKey,
        }),
      );
    } catch (err) {
      // Never fatal: a down webhook must not stop the watcher. The alert is in the DB and on
      // stdout, and the sweep posts it again.
      write(
        JSON.stringify({
          monitor_error: "webhook_failed",
          rule: alert.rule,
          message: (err as Error).message,
          attempt,
          dedupKey: alert.dedupKey,
        }),
      );
    }
    return false;
  }

  /** Write what one post of `alert` came to. A mark that cannot be written is one line. */
  function settle(alert: Alert, attempt: number, taken: boolean): void {
    const markFailed = (err: unknown) =>
      write(
        JSON.stringify({
          monitor_error: "alert_delivery_mark_failed",
          rule: alert.rule,
          dedupKey: alert.dedupKey,
          message: (err as Error).message,
        }),
      );
    if (taken) {
      if (attempt > 1)
        write(
          JSON.stringify({
            monitor_delivery: "webhook_delivered_late",
            rule: alert.rule,
            attempt,
            dedupKey: alert.dedupKey,
          }),
        );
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
        deps.store.giveUpAlert(alert.dedupKey);
        write(
          JSON.stringify({
            monitor_error: "webhook_gave_up",
            rule: alert.rule,
            attempts: attempt,
            dedupKey: alert.dedupKey,
          }),
        );
      } else deps.store.markAlertAttemptFailed(alert.dedupKey, now() + retryDelayMs(attempt));
    } catch (err) {
      markFailed(err);
    }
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
        write(
          JSON.stringify({
            monitor_error: "alert_persist_failed",
            rule: alert.rule,
            message: (err as Error).message,
          }),
        );
      }
      if (!fresh) return; // already recorded (re-scanned chunk / restart): stay silent.

      logAlertLine(alert, write);

      if (!deliver || !deps.webhookUrl) return;
      const taken = await post(deps.webhookUrl, alert, 1);
      // Not recorded: no row to mark. The alert was posted once, and is in the line above.
      if (recorded) settle(alert, 1, taken);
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
      const due = deps.store
        .listPendingAlerts(now(), DELIVERIES_PER_SWEEP + takenUnmarked.size)
        .filter((a) => !takenUnmarked.has(a.dedupKey))
        .slice(0, DELIVERIES_PER_SWEEP);
      for (const pending of due) {
        const attempt = pending.attempts + 1;
        const { attempts: _attempts, ...alert } = pending;
        const taken = await post(url, alert, attempt);
        settle(alert, attempt, taken);
        // A channel that refused one is not asked again this sweep: a dead one costs one timeout.
        if (!taken) break;
      }
    },
  };
}
