import { describe, expect, test, vi } from "vitest";
import {
  type Alert,
  DELIVERIES_PER_SWEEP,
  type FetchLike,
  buildAlertSink,
  logAlertLine,
  retryDelayMs,
} from "../../src/monitor/alerts";
import { SqliteMonitorStore } from "../../src/monitor/store";
import { ADDR } from "./helpers";

function alert(over: Partial<Alert> = {}): Alert {
  return {
    severity: "CRITICAL",
    rule: "beacon_upgraded",
    subject: ADDR.beacon,
    detail: { implementation: ADDR.attacker },
    ts: 1_700_000_000_000,
    dedupKey: "beacon_upgraded:0xtx:0",
    ...over,
  };
}

function harness(over: { webhookUrl?: string; fetchImpl?: FetchLike } = {}) {
  const lines: string[] = [];
  const store = SqliteMonitorStore.open(":memory:");
  const sink = buildAlertSink({
    store,
    webhookUrl: over.webhookUrl,
    fetchImpl: over.fetchImpl,
    writeLine: (l) => lines.push(l),
  });
  return { sink, store, lines };
}

describe("stdout sink", () => {
  test("emits exactly one grep-able {monitor_alert} line", async () => {
    const { sink, lines } = harness();
    await sink.emit(alert());
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!);
    expect(parsed.monitor_alert.severity).toBe("CRITICAL");
    expect(parsed.monitor_alert.rule).toBe("beacon_upgraded");
    expect(parsed.monitor_alert.subject).toBe(ADDR.beacon);
    expect(parsed.monitor_alert.ts).toBe("2023-11-14T22:13:20.000Z");
  });

  test("logAlertLine defaults to console.log", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logAlertLine(alert());
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe("dedup", () => {
  test("a repeated alert is silent on every sink", async () => {
    const posts: string[] = [];
    const { sink, lines, store } = harness({
      webhookUrl: "https://example.invalid/hook",
      fetchImpl: async (_u, i) => {
        posts.push(i.body);
        return { ok: true, status: 204 };
      },
    });
    await sink.emit(alert());
    await sink.emit(alert());
    expect(lines).toHaveLength(1);
    expect(posts).toHaveLength(1);
    expect(store.listAlerts()).toHaveLength(1);
  });
});

describe("webhook", () => {
  test("posts WARN and CRITICAL with the documented keys plus Discord/Slack bodies", async () => {
    let body: Record<string, unknown> = {};
    const { sink } = harness({
      webhookUrl: "https://example.invalid/hook",
      fetchImpl: async (_u, i) => {
        body = JSON.parse(i.body);
        return { ok: true, status: 204 };
      },
    });
    await sink.emit(alert({ severity: "WARN", dedupKey: "w" }));
    expect(Object.keys(body)).toEqual(
      expect.arrayContaining(["severity", "rule", "subject", "detail", "ts"]),
    );
    // Discord rejects a payload without `content`; Slack without `text`. Both must be present or
    // the operator has a configured webhook that silently 400s.
    expect(body.content).toBe(
      "[WARN] beacon_upgraded — 0x432ed0814FcDDd03330add098093482128Ad2CfD",
    );
    expect(body.text).toBe(body.content);
  });

  test("never posts INFO — the audit trail must not become a pager", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => ({ ok: true, status: 204 }));
    const { sink, lines } = harness({ webhookUrl: "https://example.invalid/hook", fetchImpl });
    await sink.emit(alert({ severity: "INFO", dedupKey: "i" }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1); // still recorded + logged.
  });

  test("a THROWING webhook does not throw out of emit — the watcher must stay up", async () => {
    const { sink, lines, store } = harness({
      webhookUrl: "https://example.invalid/hook",
      fetchImpl: async () => {
        throw new Error("ETIMEDOUT");
      },
    });
    await expect(sink.emit(alert())).resolves.toBeUndefined();
    expect(store.listAlerts()).toHaveLength(1);
    const errorLine = lines.map((l) => JSON.parse(l)).find((l) => l.monitor_error);
    expect(errorLine?.monitor_error).toBe("webhook_failed");
    expect(errorLine?.message).toBe("ETIMEDOUT");
  });

  test("a non-2xx webhook is logged, not fatal", async () => {
    const { sink, lines } = harness({
      webhookUrl: "https://example.invalid/hook",
      fetchImpl: async () => ({ ok: false, status: 429 }),
    });
    await sink.emit(alert());
    const errorLine = lines.map((l) => JSON.parse(l)).find((l) => l.monitor_error);
    expect(errorLine?.monitor_error).toBe("webhook_rejected");
    expect(errorLine?.status).toBe(429);
  });

  test("the webhook URL is never written to stdout (it is a bearer credential)", async () => {
    const url = "https://discord.com/api/webhooks/123/SUPER-SECRET-TOKEN";
    const { sink, lines } = harness({
      webhookUrl: url,
      fetchImpl: async () => {
        throw new Error("boom");
      },
    });
    await sink.emit(alert());
    for (const line of lines) expect(line).not.toContain("SUPER-SECRET-TOKEN");
  });

  test("with no webhook configured the DB and stdout still record everything", async () => {
    const { sink, lines, store } = harness();
    await sink.emit(alert());
    expect(lines).toHaveLength(1);
    expect(store.listAlerts()).toHaveLength(1);
  });
});

describe("storage failure", () => {
  test("an alert is still logged when the store throws — never swallow a CRITICAL", async () => {
    const lines: string[] = [];
    const sink = buildAlertSink({
      store: {
        recordAlert: () => {
          throw new Error("database is locked");
        },
      } as never,
      writeLine: (l) => lines.push(l),
    });
    await sink.emit(alert());
    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed.find((p) => p.monitor_error)?.monitor_error).toBe("alert_persist_failed");
    expect(parsed.find((p) => p.monitor_alert)?.monitor_alert.rule).toBe("beacon_upgraded");
  });
});

describe("delivery: the webhook again until it takes an alert", () => {
  const URL = "https://discord.example/api/webhooks/1/secret";
  const T0 = 1_800_000_000_000;

  /** A sink over one store, a clock the test moves, and a webhook that answers `status` in turn
   *  (an Error is thrown), the last answer kept. */
  function delivery(answers: (number | Error)[], over: { maxAttempts?: number } = {}) {
    const lines: string[] = [];
    const posts: { content: string; attempt: number; dedupKey: string }[] = [];
    let clock = T0;
    const store = SqliteMonitorStore.open(":memory:");
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(init.body);
      posts.push({ content: body.content, attempt: body.attempt, dedupKey: body.dedupKey });
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) throw answer;
      return {
        ok: (answer as number) >= 200 && (answer as number) < 300,
        status: answer as number,
      };
    };
    const build = () =>
      buildAlertSink({
        store,
        webhookUrl: URL,
        fetchImpl,
        writeLine: (l) => lines.push(l),
        now: () => clock,
        maxAttempts: over.maxAttempts,
      });
    const sink = build();
    const errors = (key: string) =>
      lines.map((l) => JSON.parse(l)).filter((l) => l.monitor_error === key);
    return {
      sink,
      build,
      store,
      posts,
      lines,
      errors,
      at: (ms: number) => {
        clock = T0 + ms;
      },
    };
  }

  test("the delays: 30 s, 1, 2 and 4 minutes, then every 5 minutes", () => {
    expect([1, 2, 3, 4, 5, 6, 999].map(retryDelayMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000,
    ]);
  });

  test("a post the webhook takes is marked delivered: no sweep posts it again", async () => {
    const d = delivery([204]);
    await d.sink.emit(alert());
    d.at(3_600_000);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(1);
    expect(d.posts[0]).toMatchObject({ attempt: 1, dedupKey: alert().dedupKey });
    expect(d.store.listPendingAlerts(Number.MAX_SAFE_INTEGER, 10)).toEqual([]);
  });

  test("a failed post keeps its lines and waits its delay; then a late post says so, and is marked", async () => {
    const d = delivery([new Error("connect ETIMEDOUT"), 204]);
    await d.sink.emit(alert());
    expect(d.errors("webhook_failed")).toEqual([
      expect.objectContaining({ rule: "beacon_upgraded", attempt: 1, dedupKey: alert().dedupKey }),
    ]);
    d.at(29_999);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(1);
    d.at(30_000);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(2);
    expect(d.posts[1]?.attempt).toBe(2);
    expect(d.posts[1]?.content).toBe(
      `[CRITICAL] beacon_upgraded — ${ADDR.beacon} (posted late: attempt 2, alert of 2023-11-14T22:13:20.000Z)`,
    );
    expect(d.lines.map((l) => JSON.parse(l)).filter((l) => l.monitor_delivery)).toEqual([
      {
        monitor_delivery: "webhook_delivered_late",
        rule: "beacon_upgraded",
        attempt: 2,
        dedupKey: alert().dedupKey,
      },
    ]);
    d.at(3_600_000);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(2);
  });

  test("a status that is not 2xx is a failed post too, a 429 and a 404 alike", async () => {
    for (const status of [429, 404, 500]) {
      const d = delivery([status, 204]);
      await d.sink.emit(alert());
      expect(d.errors("webhook_rejected")).toEqual([
        expect.objectContaining({ status, attempt: 1 }),
      ]);
      d.at(30_000);
      await d.sink.deliverPending();
      expect(d.posts.map((p) => p.attempt)).toEqual([1, 2]);
    }
  });

  test("after the last attempt: one line, and no post ever again", async () => {
    const d = delivery([503], { maxAttempts: 3 });
    await d.sink.emit(alert());
    for (const ms of [30_000, 90_000, 3_600_000, 7_200_000]) {
      d.at(ms);
      await d.sink.deliverPending();
    }
    expect(d.posts.map((p) => p.attempt)).toEqual([1, 2, 3]);
    expect(d.errors("webhook_gave_up")).toEqual([
      {
        monitor_error: "webhook_gave_up",
        rule: "beacon_upgraded",
        attempts: 3,
        dedupKey: alert().dedupKey,
      },
    ]);
  });

  test("a backlog goes out a few a sweep, oldest first, and a failure stops the sweep at once", async () => {
    const d = delivery([new Error("down")]);
    for (let i = 1; i <= 7; i++) await d.sink.emit(alert({ dedupKey: `k${i}`, ts: T0 + i }));
    expect(d.posts).toHaveLength(7);
    d.at(30_000);
    await d.sink.deliverPending();
    // Down: one call, then the sweep stops.
    expect(d.posts).toHaveLength(8);
    expect(d.posts[7]?.dedupKey).toBe("k1");

    const up = delivery([new Error("down")]);
    for (let i = 1; i <= 7; i++) await up.sink.emit(alert({ dedupKey: `k${i}`, ts: T0 + i }));
    // Back up: five, oldest first, then the other two at the next sweep.
    const fresh = buildAlertSink({
      store: up.store,
      webhookUrl: URL,
      fetchImpl: async (_u, init) => {
        up.posts.push(JSON.parse(init.body));
        return { ok: true, status: 204 };
      },
      writeLine: () => {},
      now: () => T0 + 30_000,
    });
    await fresh.deliverPending();
    expect(up.posts.slice(7).map((p) => p.dedupKey)).toEqual(["k1", "k2", "k3", "k4", "k5"]);
    expect(DELIVERIES_PER_SWEEP).toBe(5);
    await fresh.deliverPending();
    expect(up.posts.slice(12).map((p) => p.dedupKey)).toEqual(["k6", "k7"]);
  });

  test("INFO is never pending or posted, and with no webhook nothing waits", async () => {
    const d = delivery([204]);
    await d.sink.emit(alert({ severity: "INFO", dedupKey: "info" }));
    d.at(3_600_000);
    await d.sink.deliverPending();
    expect(d.posts).toEqual([]);
    expect(d.store.listPendingAlerts(Number.MAX_SAFE_INTEGER, 10)).toEqual([]);

    const fetchImpl = vi.fn<FetchLike>();
    const store = SqliteMonitorStore.open(":memory:");
    const quiet = buildAlertSink({ store, fetchImpl, writeLine: () => {} });
    await quiet.emit(alert());
    await quiet.deliverPending();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(store.listPendingAlerts(Number.MAX_SAFE_INTEGER, 10)).toEqual([]);
  });

  test("a second emit of a waiting alert stays silent: the sweep is the one path that posts again", async () => {
    const d = delivery([new Error("down")]);
    await d.sink.emit(alert());
    await d.sink.emit(alert());
    expect(d.posts).toHaveLength(1);
  });

  test("a store that cannot record still posts at once, as before", async () => {
    const d = delivery([204]);
    vi.spyOn(d.store, "recordAlert").mockImplementation(() => {
      throw new Error("database is locked");
    });
    await d.sink.emit(alert());
    expect(d.posts).toHaveLength(1);
    expect(d.errors("alert_persist_failed")).toHaveLength(1);
  });

  test("a post taken whose mark cannot be written is never posted again; the mark is written later", async () => {
    const d = delivery([204]);
    const mark = vi.spyOn(d.store, "markAlertDelivered").mockImplementationOnce(() => {
      throw new Error("disk I/O error");
    });
    await d.sink.emit(alert());
    expect(d.errors("alert_delivery_mark_failed")).toHaveLength(1);
    d.at(3_600_000);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(1);
    expect(mark).toHaveBeenCalledTimes(2);
    expect(d.store.listPendingAlerts(Number.MAX_SAFE_INTEGER, 10)).toEqual([]);
  });

  test("a row left waiting and never posted (a crash between record and post) goes out late, marked late", async () => {
    const d = delivery([204]);
    d.store.recordAlert(alert(), { deliver: true });
    d.at(6 * 3_600_000);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(1);
    expect(d.posts[0]?.attempt).toBe(1);
    expect(d.posts[0]?.content).toContain(
      "(posted late: attempt 1, alert of 2023-11-14T22:13:20.000Z)",
    );
    expect(d.lines.map((l) => JSON.parse(l)).filter((l) => l.monitor_delivery)).toHaveLength(1);
  });

  test("a failed post whose mark cannot be written waits its delay in memory: not posted again every tick", async () => {
    const d = delivery([new Error("down")]);
    vi.spyOn(d.store, "markAlertAttemptFailed").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    await d.sink.emit(alert());
    expect(d.errors("alert_delivery_mark_failed")).toHaveLength(1);
    await d.sink.deliverPending();
    d.at(29_999);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(1);
    d.at(30_000);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(2);
  });

  test("a give-up that cannot be marked is one line, and no give-up line", async () => {
    const d = delivery([new Error("down")], { maxAttempts: 1 });
    vi.spyOn(d.store, "giveUpAlert").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    await d.sink.emit(alert());
    expect(d.errors("alert_delivery_mark_failed")).toHaveLength(1);
    expect(d.errors("webhook_gave_up")).toEqual([]);
  });

  test("a listing that fails is one line, and the sweep goes on with what memory holds", async () => {
    const d = delivery([new Error("down"), 204]);
    vi.spyOn(d.store, "recordAlert").mockImplementation(() => {
      throw new Error("database is locked");
    });
    await d.sink.emit(alert());
    vi.spyOn(d.store, "listPendingAlerts").mockImplementation(() => {
      throw new Error("database is locked");
    });
    d.at(30_000);
    await expect(d.sink.deliverPending()).resolves.toBeUndefined();
    expect(d.errors("alert_delivery_list_failed")).toHaveLength(1);
    expect(d.posts.map((p) => p.attempt)).toEqual([1, 2]);
  });

  test("an alert neither recorded nor posted is kept in memory and posted by the sweep, late", async () => {
    const d = delivery([new Error("down"), 204]);
    vi.spyOn(d.store, "recordAlert").mockImplementation(() => {
      throw new Error("database is locked");
    });
    await d.sink.emit(alert());
    d.at(29_999);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(1);
    d.at(30_000);
    await d.sink.deliverPending();
    expect(d.posts.map((p) => p.attempt)).toEqual([1, 2]);
    expect(d.posts[1]?.content).toContain("posted late: attempt 2");
    d.at(3_600_000);
    await d.sink.deliverPending();
    expect(d.posts).toHaveLength(2);
  });

  test("a taken key whose mark failed, among more than five waiting, does not take a place: the five oldest others go out", async () => {
    const d = delivery([new Error("down")]);
    for (let i = 1; i <= 7; i++) await d.sink.emit(alert({ dedupKey: `k${i}`, ts: T0 + i }));
    const posts: string[] = [];
    const mark = vi.spyOn(d.store, "markAlertDelivered").mockImplementationOnce(() => {
      throw new Error("disk I/O error");
    });
    const up = buildAlertSink({
      store: d.store,
      webhookUrl: URL,
      fetchImpl: async (_u, init) => {
        posts.push(JSON.parse(init.body).dedupKey);
        return { ok: true, status: 204 };
      },
      writeLine: () => {},
      now: () => T0 + 30_000,
    });
    await up.deliverPending();
    expect(posts).toEqual(["k1", "k2", "k3", "k4", "k5"]);
    // k1 was taken but its mark failed: the next sweep writes the mark and posts k6, k7, not k1.
    await up.deliverPending();
    expect(posts.slice(5)).toEqual(["k6", "k7"]);
    expect(mark).toHaveBeenCalled();
  });

  test("a sink built again on the same store posts what was left waiting: a restart loses no page", async () => {
    const d = delivery([new Error("down"), 204]);
    await d.sink.emit(alert());
    const restarted = d.build();
    d.at(30_000);
    await restarted.deliverPending();
    expect(d.posts.map((p) => p.attempt)).toEqual([1, 2]);
    expect(d.store.listPendingAlerts(Number.MAX_SAFE_INTEGER, 10)).toEqual([]);
  });
});
