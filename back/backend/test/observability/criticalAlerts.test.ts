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
    const stale = (count: number) =>
      alertOf("screening_stale", { severity: "CRITICAL", count, nameCount: count })?.key;
    expect(stale(3)).toBe(stale(4));
  });

  test("the checks' lines: the hit's id, its kind and moment, and the counts leave; never the account or the subject", () => {
    expect(
      alertOf("screening_hit", {
        severity: "CRITICAL",
        level: "error",
        screeningId: 12,
        kind: "company_name",
        moment: "door",
        tenantId: "0x00000000000000000000000000000000000000a1",
        key: "guardian",
      })?.detail,
    ).toEqual({ screeningId: 12, kind: "company_name", moment: "door" });
    expect(
      alertOf("screening_stale", {
        severity: "CRITICAL",
        level: "error",
        count: 3,
        nameCount: 1,
        walletCount: 2,
        unreadCount: 3,
        unreadWallets: 1,
        unreadNames: 1,
        unreadAccounts: 1,
      })?.detail,
    ).toEqual({
      count: 3,
      nameCount: 1,
      walletCount: 2,
      unreadCount: 3,
      unreadWallets: 1,
      unreadAccounts: 1,
    });
  });

  test("the day's count at the doors: its moment and its count leave", () => {
    expect(
      alertOf("screening_door_count_reached", {
        severity: "CRITICAL",
        level: "error",
        moment: "door",
        count: 50,
      })?.detail,
    ).toEqual({ moment: "door", count: 50 });
  });

  test("the pot's off line (potOffer.ts): CRITICAL, one alert per code, the count leaving but not shaping the key; its warn form makes no alert", () => {
    const a = alertOf("legal_body_pot_off", { severity: "CRITICAL", code: "mismatch" });
    expect(a?.key).toBe("legal_body_pot_off|code=mismatch");
    expect(a?.detail).toEqual({ code: "mismatch" });
    const unreadable = (consecutive: number) =>
      alertOf("legal_body_pot_off", {
        level: "error",
        severity: "CRITICAL",
        code: "unreadable",
        consecutive,
      });
    expect(unreadable(5)?.key).toBe("legal_body_pot_off|code=unreadable");
    expect(unreadable(6)?.key).toBe(unreadable(5)?.key);
    expect(unreadable(5)?.detail).toEqual({ code: "unreadable", consecutive: 5 });
    expect(
      alertOf("legal_body_pot_off", { level: "warn", code: "unreadable", consecutive: 4 }),
    ).toBeUndefined();
    expect(alertOf("legal_body_pot_off", { level: "warn", code: "setting" })).toBeUndefined();
    expect(alertOf("legal_body_pot_on", { level: "info", afterFailures: 1 })).toBeUndefined();
  });

  test("the notice reader's stall line (changeNotices.ts): the lag in blocks leaves and never shapes the key, so a lag that grows is one alert; the blocks stay in the journal", () => {
    const behind = (lagBlocks: number) =>
      alertOf("legal_body_change_reader_behind", {
        level: "error",
        severity: "CRITICAL",
        lagBlocks,
        nextBlock: 1_000,
        headBlock: 1_000 + lagBlocks - 1,
      });
    expect(behind(1_801)).toEqual({
      rule: "legal_body_change_reader_behind",
      key: "legal_body_change_reader_behind",
      detail: { lagBlocks: 1_801 },
    });
    expect(behind(9_000)?.key).toBe(behind(1_801)?.key);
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

  test("the notice reader's stall, written every run of a sweep every 30 seconds for 90 minutes: two posts, the second saying how many runs were held back", async () => {
    const alerts = build();
    for (let run = 0; run < 180; run += 1) {
      alerts.tap("legal_body_change_reader_behind", {
        level: "error",
        severity: "CRITICAL",
        lagBlocks: 1_801 + 60 * run,
      });
      await alerts.idle();
      clock.now += MINUTE / 2;
    }
    expect(posts.map((p) => p.body.detail)).toEqual([
      { lagBlocks: 1_801 },
      { lagBlocks: 1_801 + 60 * 120, repeats: 119 },
    ]);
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

describe("the audit's round", () => {
  test("a second company's alert inside the hour is its own: the subject shapes the key without leaving", async () => {
    const a = alertOf("formation_abandoned", {
      severity: "CRITICAL",
      companyId: "co_A",
      code: "x",
    });
    const b = alertOf("formation_abandoned", {
      severity: "CRITICAL",
      companyId: "co_B",
      code: "x",
    });
    expect(a?.key).not.toBe(b?.key);
    expect(a?.detail).toEqual({ code: "x" });
    const alerts = build();
    alerts.tap("formation_abandoned", { severity: "CRITICAL", companyId: "co_A" });
    clock.now += 20 * MINUTE;
    alerts.tap("formation_abandoned", {
      severity: "CRITICAL",
      entityKey: "ent:1",
      paymentId: "p1",
    });
    alerts.tap("formation_abandoned", { severity: "CRITICAL", companyId: "co_B" });
    await alerts.idle();
    expect(posts).toHaveLength(3);
    for (const p of posts) expect(JSON.stringify(p.body)).not.toMatch(/co_A|co_B|ent:1|p1/);
  });

  test("two screening_hit lines with different screening ids within the hour both post", async () => {
    const hit = (screeningId: number) => ({
      severity: "CRITICAL",
      level: "error",
      screeningId,
      kind: "wallet",
      moment: "recheck",
    });
    expect(alertOf("screening_hit", hit(1))?.key).not.toBe(alertOf("screening_hit", hit(2))?.key);
    const alerts = build();
    alerts.tap("screening_hit", hit(1));
    clock.now += 10 * MINUTE;
    alerts.tap("screening_hit", hit(2));
    clock.now += 10 * MINUTE;
    // The same hit said again inside the hour is held back, as every key is.
    alerts.tap("screening_hit", hit(2));
    await alerts.idle();
    expect(posts.map((p) => p.body.detail)).toEqual([
      { screeningId: 1, kind: "wallet", moment: "recheck" },
      { screeningId: 2, kind: "wallet", moment: "recheck" },
    ]);
  });

  test("the residence door's two lines: each declaration is its own alert inside the hour, and neither its id nor the tenant leaves", async () => {
    for (const rule of ["guardian_residence_held", "guardian_residence_blocked_country"]) {
      posts = [];
      const line = (declarationId: number) => ({
        severity: "CRITICAL",
        tenant: "0x3C44CdDd",
        declarationId,
      });
      expect(alertOf(rule, line(7))?.key).not.toBe(alertOf(rule, line(8))?.key);
      expect(alertOf(rule, line(7))?.detail).toEqual({});
      const alerts = build();
      alerts.tap(rule, line(7));
      clock.now += 5 * MINUTE;
      alerts.tap(rule, line(8));
      // The same declaration said again inside the hour is held back, as every key is.
      alerts.tap(rule, line(8));
      await alerts.idle();
      expect(posts, rule).toHaveLength(2);
      for (const p of posts) {
        expect(p.body.rule).toBe(rule);
        expect(p.body.detail).toEqual({});
        expect(JSON.stringify(p.body)).not.toMatch(/0x3C44CdDd|declarationId/);
      }
    }
  });

  test("a party door's address not served: each party is its own alert inside the hour, and neither its id nor the tenant leaves", async () => {
    const rule = "guardian_residence_party_not_served";
    const line = (partyId: string) => ({
      level: "error",
      severity: "CRITICAL",
      tenant: "0x3C44CdDd",
      partyId,
    });
    const first = "0b5e7c1a-0000-4000-8000-00000000000a";
    const second = "0b5e7c1a-0000-4000-8000-00000000000b";
    expect(alertOf(rule, line(first))?.key).not.toBe(alertOf(rule, line(second))?.key);
    expect(alertOf(rule, line(first))?.detail).toEqual({});
    const alerts = build();
    alerts.tap(rule, line(first));
    clock.now += 5 * MINUTE;
    alerts.tap(rule, line(second));
    // The same party said again inside the hour is held back, as every key is.
    alerts.tap(rule, line(second));
    await alerts.idle();
    expect(posts).toHaveLength(2);
    for (const p of posts) {
      expect(p.body.rule).toBe(rule);
      expect(p.body.detail).toEqual({});
      expect(JSON.stringify(p.body)).not.toMatch(/0x3C44CdDd|partyId|0b5e7c1a/);
    }
  });

  test("a founder's sign-in we could not stand behind: each account is its own alert inside the hour, so one never hides another, and its id stays in the journal", async () => {
    const rule = "founder_sign_in_provider_changed";
    const line = (subOrganizationId: string, reason: string) => ({
      level: "error",
      severity: "CRITICAL",
      reasons: [reason],
      subOrganizationId,
    });
    const alerts = build();
    alerts.tap(rule, line("0b5e7c1a-0000-4000-8000-00000000000a", "account_closed"));
    clock.now += 5 * MINUTE;
    alerts.tap(rule, line("0b5e7c1a-0000-4000-8000-00000000000b", "login_feature_on"));
    alerts.tap(rule, line("0b5e7c1a-0000-4000-8000-00000000000b", "login_feature_on"));
    await alerts.idle();
    expect(posts).toHaveLength(2);
    for (const p of posts) {
      expect(p.body.detail).toEqual({});
      expect(JSON.stringify(p.body)).not.toMatch(/subOrganizationId|0b5e7c1a/);
    }
  });

  test("a company's guardian account in trouble: each account is its own alert inside the hour, and its id stays in the journal; what stops them all is one", async () => {
    const id = (n: string) => `ga_${n.repeat(32)}`;
    const line = { level: "error", severity: "CRITICAL" };
    const alerts = build();
    for (const guardianAccountId of [id("a"), id("b"), id("b")])
      alerts.tap("guardian_account_not_as_planned", { ...line, code: "owners", guardianAccountId });
    for (const waitingAccountId of [id("a"), id("b"), id("c")])
      alerts.tap("guardian_account_creates_capped", { ...line, kind: "all", waitingAccountId });
    await alerts.idle();
    expect(posts.map((p) => [p.body.rule, p.body.detail])).toEqual([
      ["guardian_account_not_as_planned", { code: "owners" }],
      ["guardian_account_not_as_planned", { code: "owners" }],
      ["guardian_account_creates_capped", { kind: "all" }],
    ]);
    expect(JSON.stringify(posts)).not.toMatch(/AccountId|ga_/);
  });

  test("the organization a stranger names, and one that was just made wrong, are one alert an hour whatever their ids", async () => {
    const alerts = build();
    for (let i = 0; i < MAX_QUEUE + 10; i += 1) {
      const id = `0b5e7c1a-0000-4000-8000-${String(i).padStart(12, "0")}`;
      const line = { level: "error", severity: "CRITICAL" };
      alerts.tap("founder_sign_in_provider_changed", { ...line, claimedOrganizationId: id });
      alerts.tap("founder_account_not_clean", { ...line, madeOrganizationId: id });
    }
    alerts.tap("unrelated", { severity: "CRITICAL" });
    await alerts.idle();
    expect(posts.map((p) => p.body.rule)).toEqual([
      "founder_sign_in_provider_changed",
      "founder_account_not_clean",
      "unrelated",
    ]);
    expect(JSON.stringify(posts)).not.toContain("0b5e7c1a");
  });

  test("a Guardian's report from a notice's link leaves with its kind and state; the legal body's public id shapes the key and stays in the journal", async () => {
    const line = (publicId: string) => ({
      level: "error",
      severity: "CRITICAL",
      kind: "signature",
      code: "adopted",
      publicId,
    });
    const a = alertOf("grant_notice_disputed", line("lb_pub_A"));
    const b = alertOf("grant_notice_disputed", line("lb_pub_B"));
    expect(a?.detail).toEqual({ kind: "signature", code: "adopted" });
    expect(a?.key).not.toBe(b?.key);
    const alerts = build();
    alerts.tap("grant_notice_disputed", line("lb_pub_A"));
    clock.now += 5 * MINUTE;
    alerts.tap("grant_notice_disputed", line("lb_pub_B"));
    // The same legal body again inside the hour is held, as any repeat.
    alerts.tap("grant_notice_disputed", line("lb_pub_A"));
    await alerts.idle();
    expect(posts).toHaveLength(2);
    for (const p of posts) {
      expect(p.body.rule).toBe("grant_notice_disputed");
      expect(p.body.detail).toEqual({ kind: "signature", code: "adopted" });
      expect(JSON.stringify(p.body)).not.toMatch(/lb_pub_/);
    }
  });

  test("a 5xx is tried once more, and a retry that succeeds writes no warning", async () => {
    answer = async (call) => (call === 1 ? { ok: false, status: 503 } : { ok: true, status: 204 });
    const alerts = build();
    alerts.tap("job_skipped", { severity: "CRITICAL", name: "email_deliver", consecutiveSkips: 3 });
    await alerts.idle();
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body.detail).toEqual({ name: "email_deliver", consecutiveSkips: 3 });
    expect(lines("alert_post_failed")).toEqual([]);
  });

  test("the wiring the API runs: on with the URL (absent switch reads on), the right mark, a real post through fetch", async () => {
    const calls: { body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      calls.push({ body: JSON.parse(init.body) as Record<string, unknown> });
      return { ok: true, status: 204 };
    });
    try {
      expect(startCriticalAlerts({ alertWebhookUrl: URL, arcNetwork: "mainnet" })).toBe("on");
      opsLog("job_failed", { level: "error", severity: "CRITICAL", name: "email_deliver" });
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0]?.body).toMatchObject({ subject: "api mainnet", rule: "job_failed" });

      expect(startCriticalAlerts({ alertWebhookUrl: URL, arcNetwork: "testnet" })).toBe("on");
      opsLog("job_failed", { level: "error", severity: "CRITICAL", name: "identity_sweep" });
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      expect(calls[1]?.body).toMatchObject({ subject: "api testnet" });

      expect(startCriticalAlerts({ alertWebhookUrl: URL, alertApiCritical: false })).toBe("off");
      opsLog("job_failed", { level: "error", severity: "CRITICAL", name: "other" });
      await new Promise((r) => setTimeout(r, 20));
      expect(calls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("an alert queued as a drain ends is still posted", async () => {
    const alerts = build();
    alerts.tap("job_failed", { severity: "CRITICAL", name: "a" });
    await alerts.idle();
    // Straight after the drain ended, in the same turn.
    alerts.tap("job_failed", { severity: "CRITICAL", name: "b" });
    await alerts.idle();
    expect(posts.map((p) => p.body.detail)).toEqual([{ name: "a" }, { name: "b" }]);
  });
});
