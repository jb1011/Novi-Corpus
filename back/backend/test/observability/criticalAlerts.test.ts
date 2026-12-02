/**
 * The API's CRITICAL lines to the alert channel (`src/observability/criticalAlerts.ts`): which
 * lines, which fields leave (a closed list, each checked by shape), once then at most once an
 * hour per key, posts spaced and bounded, a failed post tried once more then dropped with a
 * warning, never on the caller's path. The body is the monitor's shape, so one channel reads both.
 *
 * Every value here is an invention; the webhook URL is a placeholder.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FetchLike } from "../../src/monitor/alerts";
import {
  MAX_QUEUE,
  MIN_GAP_MS,
  POST_TIMEOUT_MS,
  REPEAT_AFTER_MS,
  RETRY_AFTER_MS,
  alertOf,
  buildCriticalAlerts,
  startCriticalAlerts,
} from "../../src/observability/criticalAlerts";
import { opsLog, setOpsLineTap } from "../../src/observability/opsLog";

const URL = "https://discord.example/api/webhooks/1/placeholder-token";
const MINUTE = 60_000;

interface Post {
  body: Record<string, unknown>;
  at: number;
  signal: AbortSignal | undefined;
}

let clock: { now: number };
let posts: Post[];
let answer: (call: number) => Promise<{ ok: boolean; status: number }>;
let printed: string[];

const fetchImpl: FetchLike = async (_url, init) => {
  posts.push({
    body: JSON.parse(init.body) as Record<string, unknown>,
    at: clock.now,
    signal: init.signal,
  });
  return answer(posts.length);
};
/** Time passes at once: the clock moves, and the wait resolves. */
const sleep = async (ms: number) => {
  clock.now += ms;
};
/** A post's time limit that never runs out, unless a test says otherwise. */
const never = () => new Promise<void>(() => {});
const build = (deadline: (ms: number) => Promise<void> = never) =>
  buildCriticalAlerts({
    webhookUrl: URL,
    source: "api testnet",
    fetchImpl,
    now: () => clock.now,
    sleep,
    deadline,
  });
const lines = (event: string) =>
  printed.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.opslog === event);

beforeEach(() => {
  clock = { now: Date.UTC(2026, 11, 2, 12) };
  posts = [];
  answer = async () => ({ ok: true, status: 204 });
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  setOpsLineTap(undefined);
  vi.restoreAllMocks();
});

describe("alertOf: which lines, and which fields leave", () => {
  test("a line that is not CRITICAL is no alert", () => {
    expect(alertOf("identity_provider_unavailable", { level: "warn", sessionId: "ab12" })).toBe(
      undefined,
    );
  });

  test("only the listed fields leave, each checked by shape", () => {
    const a = alertOf("email_failed", {
      severity: "CRITICAL",
      level: "error",
      emailId: "em_1",
      kind: "identity_link",
      subjectRef: "tenant:0xAbC",
      status: 422,
      code: "invalid_to",
      attempts: 1,
      tenant: "0xabababab",
      error: "Ottilie Brandwick <o@example.com>",
      message: "1987-03-14",
    });
    expect(a?.rule).toBe("email_failed");
    expect(a?.detail).toEqual({
      emailId: "em_1",
      kind: "identity_link",
      status: 422,
      code: "invalid_to",
      attempts: 1,
    });
  });

  test("a listed field whose value is free text, or a wallet address, stays behind", () => {
    const a = alertOf("x", {
      severity: "CRITICAL",
      code: "two words",
      kind: `0x${"ab".repeat(20)}`,
      op: "redact",
      status: Number.NaN,
    });
    expect(a?.detail).toEqual({ op: "redact" });
  });

  test("the job's name leaves on the scheduler's lines only, never its error", () => {
    expect(
      alertOf("job_failed", {
        severity: "CRITICAL",
        name: "email_deliver",
        consecutive: 3,
        error: "boom",
      })?.detail,
    ).toEqual({ name: "email_deliver", consecutive: 3 });
    expect(alertOf("formation_stale", { severity: "CRITICAL", name: "acme" })?.detail).toEqual({});
  });

  test("the key holds the rule and the kept strings, not the counts", () => {
    const k = (sessionId: string, hours: number) =>
      alertOf("identity_screen_pending_stale", { severity: "CRITICAL", sessionId, hours })?.key;
    expect(k("ab12", 25)).toBe(k("ab12", 26));
    expect(k("ab12", 25)).not.toBe(k("cd34", 25));
  });
});

describe("buildCriticalAlerts: posting", () => {
  test("the body has the monitor's keys, the source, and names no secret", async () => {
    const alerts = build();
    alerts.tap("job_failed", {
      severity: "CRITICAL",
      name: "identity_sessions_sync",
      consecutive: 3,
      error: "x",
    });
    await alerts.idle();
    expect(posts).toHaveLength(1);
    const body = posts[0]?.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      "content",
      "detail",
      "rule",
      "severity",
      "subject",
      "text",
      "ts",
    ]);
    expect(body).toMatchObject({
      severity: "CRITICAL",
      rule: "job_failed",
      subject: "api testnet",
      detail: { name: "identity_sessions_sync", consecutive: 3 },
      content: "[CRITICAL] api testnet: job_failed name=identity_sessions_sync consecutive=3",
      text: "[CRITICAL] api testnet: job_failed name=identity_sessions_sync consecutive=3",
    });
    expect(JSON.stringify(body)).not.toContain("placeholder-token");
  });

  test("a line that is not CRITICAL posts nothing", async () => {
    const alerts = build();
    alerts.tap("identity_session_dropped", { level: "warn", sessionId: "ab12" });
    await alerts.idle();
    expect(posts).toEqual([]);
  });

  test("one post, then at most one an hour, saying how many were held back", async () => {
    const alerts = build();
    for (let i = 0; i < 6; i += 1) {
      alerts.tap("identity_session_waiting_operator", {
        severity: "CRITICAL",
        sessionId: "ab12",
        ageHours: i,
      });
      clock.now += 10 * MINUTE;
    }
    await alerts.idle();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body.detail).toEqual({ sessionId: "ab12", ageHours: 0 });

    clock.now += 10 * MINUTE;
    alerts.tap("identity_session_waiting_operator", {
      severity: "CRITICAL",
      sessionId: "ab12",
      ageHours: 7,
    });
    await alerts.idle();
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toMatchObject({
      rule: "identity_session_waiting_operator",
      detail: { sessionId: "ab12", ageHours: 7, repeats: 5 },
    });
    expect(REPEAT_AFTER_MS).toBe(60 * MINUTE);
  });

  test("two keys are two alerts", async () => {
    const alerts = build();
    alerts.tap("identity_session_waiting_operator", { severity: "CRITICAL", sessionId: "ab12" });
    alerts.tap("identity_session_waiting_operator", { severity: "CRITICAL", sessionId: "cd34" });
    await alerts.idle();
    expect(posts).toHaveLength(2);
  });

  test("the tap returns before the post settles; a post that never answers is abandoned, tried once more, then dropped with a warning", async () => {
    answer = (call) =>
      new Promise((_resolve, reject) => {
        const signal = posts[call - 1]?.signal;
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    // The time limit runs out at once: the post that never answers is abandoned.
    const alerts = build(sleep);
    expect(alerts.tap("job_failed", { severity: "CRITICAL", name: "email_deliver" })).toBe(
      undefined,
    );
    await alerts.idle();
    expect(posts).toHaveLength(2);
    expect(posts.every((p) => p.signal?.aborted === true)).toBe(true);
    expect(lines("alert_post_failed")).toEqual([
      expect.objectContaining({ level: "warn", rule: "job_failed", status: null }),
    ]);
    expect(POST_TIMEOUT_MS).toBe(5_000);
  });

  test("posts are at least 2 seconds apart; the queue holds 50, and the rest are counted in one post", async () => {
    const alerts = build();
    for (let i = 0; i < MAX_QUEUE + 10; i += 1)
      alerts.tap("identity_session_waiting_operator", {
        severity: "CRITICAL",
        sessionId: `s${i}`,
      });
    await alerts.idle();
    expect(posts).toHaveLength(MAX_QUEUE + 1);
    for (let i = 1; i < posts.length; i += 1)
      expect((posts[i]?.at as number) - (posts[i - 1]?.at as number)).toBeGreaterThanOrEqual(
        MIN_GAP_MS,
      );
    expect(posts.at(-1)?.body).toMatchObject({ rule: "alerts_not_posted", detail: { count: 10 } });
  });

  test("a failed post (429) is tried once more after 30 seconds, then dropped with one warning that is not forwarded; the key posts at its next occurrence", async () => {
    answer = async () => ({ ok: false, status: 429 });
    const alerts = build();
    setOpsLineTap(alerts.tap);
    alerts.tap("job_failed", { severity: "CRITICAL", name: "email_deliver" });
    await alerts.idle();
    expect(posts).toHaveLength(2);
    expect((posts[1]?.at as number) - (posts[0]?.at as number)).toBeGreaterThanOrEqual(
      RETRY_AFTER_MS,
    );
    expect(lines("alert_post_failed")).toEqual([
      expect.objectContaining({ level: "warn", rule: "job_failed", status: 429 }),
    ]);

    answer = async () => ({ ok: true, status: 204 });
    clock.now += MINUTE;
    alerts.tap("job_failed", { severity: "CRITICAL", name: "email_deliver" });
    await alerts.idle();
    expect(posts).toHaveLength(3);
  });

  test("a refusal other than 429 (a 404) is dropped at once", async () => {
    answer = async () => ({ ok: false, status: 404 });
    const alerts = build();
    alerts.tap("job_failed", { severity: "CRITICAL", name: "email_deliver" });
    await alerts.idle();
    expect(posts).toHaveLength(1);
    expect(lines("alert_post_failed")).toEqual([
      expect.objectContaining({ rule: "job_failed", status: 404 }),
    ]);
  });

  test("through opsLog: a CRITICAL line written anywhere in the process is posted", async () => {
    const alerts = build();
    setOpsLineTap(alerts.tap);
    opsLog("identity_provider_key_rejected", {
      level: "error",
      severity: "CRITICAL",
      sessionId: "ab12",
      op: "retrieve",
      status: 401,
    });
    await alerts.idle();
    expect(posts[0]?.body).toMatchObject({
      rule: "identity_provider_key_rejected",
      detail: { sessionId: "ab12", op: "retrieve", status: 401 },
    });
  });
});

describe("startCriticalAlerts: the switch", () => {
  test("off without a URL, off when ALERT_API_CRITICAL is false, on otherwise", () => {
    expect(startCriticalAlerts({ arcNetwork: "testnet", alertApiCritical: true })).toBe("off");
    expect(
      startCriticalAlerts({ alertWebhookUrl: URL, alertApiCritical: false, arcNetwork: "testnet" }),
    ).toBe("off");
    expect(
      startCriticalAlerts({ alertWebhookUrl: URL, alertApiCritical: true, arcNetwork: "mainnet" }),
    ).toBe("on");
  });
});

test("main.ts starts the forwarder right after loading its configuration, and says so at boot", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  expect(main).toContain(
    "  const cfg = loadConfig();\n  console.log(`[boot] CRITICAL lines to the alert channel: ${startCriticalAlerts(cfg)}`);",
  );
});
