/**
 * When the legal-body screens ask the server again, as tables. Every answer is a function of its
 * inputs: the times come in as numbers, nothing here reads a clock, and the screen calls the plan
 * once per tick. React StrictMode runs an effect twice, so the refresh plan is tested against the
 * second run as well: once a refresh is recorded, the same tick never asks for another one.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import {
  ApiError,
  BINDING_STATES,
  type BindingState,
  type GrantSafetyView,
  type PresenceCheckStatus,
} from "@/lib/api/types";
import type { CompanyStep } from "@/lib/legalBody/flow";
import {
  COMPANY_POLL_MS,
  NOTICE_POLL_MS,
  NOTICE_WAIT_MS,
  PRESENCE_GRACE_MS,
  PRESENCE_POLL_MS,
  READ_RETRIES,
  REFRESH_RETRY_MS,
  REFRESH_WINDOW_MS,
  RESERVED_POLL_MS,
  companyPollInterval,
  filingPollInterval,
  lastReadAtMs,
  noticePollInterval,
  noticeWaiting,
  orderPollInterval,
  presencePollInterval,
  presenceWaitOver,
  refreshPlan,
  retryRead,
  type RefreshAction,
} from "@/lib/legalBody/polling";

// The orders hook reads the session's token; a signed-in session, for the hook's wiring below.
vi.mock("@/components/onboarding/AuthProvider", () => ({
  useAuth: () => ({ session: { token: "t", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", expiresAt: 0 } }),
}));

import { useGrantSafetyQuery, useLegalBodyOrdersQuery } from "@/lib/api/legalBodyHooks";
import { apiKeys } from "@/lib/api/keys";

/** The one clock of this file: the moment the pointer transaction was confirmed. */
const START = Date.parse("2026-10-12T12:00:00Z");
const SECOND = 1_000;

/** Fails `tsc` when the company screen gains a step the list below leaves out. */
type Exhaustive<Missing extends never> = Missing;
const STEPS = [
  "form",
  "loading",
  "evidence",
  "waiting",
  "failed",
  "revoked",
] as const satisfies readonly CompanyStep[];
export type CompanyStepsAreExhaustive = Exhaustive<Exclude<CompanyStep, (typeof STEPS)[number]>>;

describe("the four intervals", () => {
  test("are the exact values of the flow", () => {
    expect(RESERVED_POLL_MS).toBe(5_000);
    expect(REFRESH_RETRY_MS).toBe(30_000);
    expect(REFRESH_WINDOW_MS).toBe(120_000);
    expect(COMPANY_POLL_MS).toBe(60_000);
  });
});

describe("orderPollInterval", () => {
  const EXPECTED: Record<BindingState, number | false> = {
    draft: false,
    reserved: 5_000,
    deployed: false,
    linked: false,
    broken: false,
    lapsed: false,
    superseded: false,
    abandoned: false,
  };

  test("the table names each of the eight states", () => {
    expect(Object.keys(EXPECTED).sort()).toStrictEqual([...BINDING_STATES].sort());
  });

  test.each(BINDING_STATES.map((s) => [s, EXPECTED[s]] as const))(
    "%s polls at %s",
    (state, interval) => {
      expect(orderPollInterval(state)).toBe(interval);
    },
  );
});

describe("refreshPlan", () => {
  type Plan = Parameters<typeof refreshPlan>[0];
  const plan = (over: Partial<Plan> = {}): Plan => ({
    refreshes: 0,
    startedAtMs: START,
    lastRefreshAtMs: null,
    nowMs: START,
    state: "deployed",
    ...over,
  });

  test("refreshes at once after the pointer transaction", () => {
    expect(refreshPlan(plan())).toBe("refresh");
    expect(refreshPlan(plan({ state: "broken" }))).toBe("refresh");
  });

  test("waits 10 s after the first refresh", () => {
    expect(
      refreshPlan(plan({ refreshes: 1, lastRefreshAtMs: START, nowMs: START + 10 * SECOND })),
    ).toBe("wait");
  });

  test("refreshes again 30 s after the first", () => {
    expect(
      refreshPlan(plan({ refreshes: 1, lastRefreshAtMs: START, nowMs: START + 30 * SECOND })),
    ).toBe("refresh");
  });

  test("makes four refreshes inside two minutes while not linked, then stops", () => {
    let refreshes = 0;
    let lastRefreshAtMs: number | null = null;
    const at: number[] = [];
    const answers: RefreshAction[] = [];
    for (let nowMs = START; nowMs <= START + 300 * SECOND; nowMs += SECOND) {
      const action = refreshPlan(plan({ refreshes, lastRefreshAtMs, nowMs }));
      answers.push(action);
      if (action === "refresh") {
        refreshes += 1;
        lastRefreshAtMs = nowMs;
        at.push((nowMs - START) / SECOND);
      }
    }
    expect(at).toStrictEqual([0, 30, 60, 90]);
    expect(refreshes).toBe(4);
    // From the end of the window on, every tick says stop.
    expect(new Set(answers.slice(120))).toStrictEqual(new Set<RefreshAction>(["stop"]));
  });

  test("a late first refresh still leaves at most four inside the window", () => {
    let refreshes = 0;
    let lastRefreshAtMs: number | null = null;
    // The screen's first tick comes 7 s after the confirmation.
    for (let nowMs = START + 7 * SECOND; nowMs <= START + 300 * SECOND; nowMs += SECOND) {
      if (refreshPlan(plan({ refreshes, lastRefreshAtMs, nowMs })) === "refresh") {
        refreshes += 1;
        lastRefreshAtMs = nowMs;
      }
    }
    expect(refreshes).toBe(4);
  });

  test("linked stops at once", () => {
    expect(refreshPlan(plan({ state: "linked" }))).toBe("stop");
    expect(
      refreshPlan(
        plan({
          state: "linked",
          refreshes: 1,
          lastRefreshAtMs: START,
          nowMs: START + 30 * SECOND,
        }),
      ),
    ).toBe("stop");
  });

  test("a broken state after the window stops", () => {
    expect(
      refreshPlan(
        plan({
          state: "broken",
          refreshes: 4,
          lastRefreshAtMs: START + 90 * SECOND,
          nowMs: START + REFRESH_WINDOW_MS,
        }),
      ),
    ).toBe("stop");
    expect(
      refreshPlan(plan({ state: "broken", nowMs: START + REFRESH_WINDOW_MS + 60 * SECOND })),
    ).toBe("stop");
  });

  test("a state the pointer cannot lead to linked stops at once", () => {
    for (const state of ["draft", "reserved", "lapsed", "superseded", "abandoned"] as const) {
      expect(refreshPlan(plan({ state }))).toBe("stop");
    }
  });

  test("never refreshes from refreshes 0 with a refresh already recorded", () => {
    // The second run of a StrictMode effect: the first run recorded its refresh, the count has not
    // caught up yet. Whatever the time and the state, no second refresh.
    for (const state of BINDING_STATES) {
      for (let dt = -10 * SECOND; dt <= 200 * SECOND; dt += SECOND) {
        const answer = refreshPlan(
          plan({ state, refreshes: 0, lastRefreshAtMs: START, nowMs: START + dt }),
        );
        expect(answer).not.toBe("refresh");
      }
    }
  });

  test("never refreshes when a count has no recorded time", () => {
    for (let dt = 0; dt <= 200 * SECOND; dt += SECOND) {
      expect(
        refreshPlan(plan({ refreshes: 1, lastRefreshAtMs: null, nowMs: START + dt })),
      ).not.toBe("refresh");
    }
  });

  test("never refreshes before 30 s have passed since the last refresh", () => {
    for (let dt = 0; dt < REFRESH_RETRY_MS; dt += SECOND) {
      expect(
        refreshPlan(
          plan({ refreshes: 2, lastRefreshAtMs: START + 30 * SECOND, nowMs: START + 30 * SECOND + dt }),
        ),
      ).toBe("wait");
    }
  });

  test("the same inputs give the same answer, however often it is asked", () => {
    const inputs = plan({ refreshes: 1, lastRefreshAtMs: START, nowMs: START + 45 * SECOND });
    const first = refreshPlan(inputs);
    expect(refreshPlan({ ...inputs })).toBe(first);
    expect(refreshPlan({ ...inputs })).toBe(first);
  });
});

describe("companyPollInterval", () => {
  test("waiting on production polls every 60 s", () => {
    expect(companyPollInterval("waiting", "production")).toBe(60_000);
  });

  test("waiting on sandbox does not poll", () => {
    expect(companyPollInterval("waiting", "sandbox")).toBe(false);
  });

  test.each(STEPS.filter((s) => s !== "waiting"))("%s polls on neither environment", (step) => {
    expect(companyPollInterval(step, "production")).toBe(false);
    expect(companyPollInterval(step, "sandbox")).toBe(false);
  });
});

describe("filingPollInterval", () => {
  test("polls while the filing is open or waiting to open", () => {
    expect(filingPollInterval("in_progress")).toBe(60_000);
    expect(filingPollInterval("ready")).toBe(60_000);
  });

  test.each(["draft", "paying", "filed", "complete", "failed", "abandoned"] as const)(
    "%s does not poll",
    (state) => {
      expect(filingPollInterval(state)).toBe(false);
    },
  );
});

describe("retryRead: whether a failed read is asked again", () => {
  const refusal = (status: number) => new ApiError(status, { code: "refused", message: "no" });

  test("at most the library's own default count", () => {
    expect(READ_RETRIES).toBe(3);
  });

  test.each([400, 401, 403, 404, 409, 422, 429])("a %s is an answer, never asked again", (status) => {
    expect(retryRead(0, refusal(status))).toBe(false);
  });

  test.each([500, 502, 503, 504])("a %s is asked again, three times at most", (status) => {
    expect([0, 1, 2, 3].map((n) => retryRead(n, refusal(status)))).toEqual([true, true, true, false]);
  });

  test("no answer at all (a timeout, the network) is asked again, three times at most", () => {
    const timeout = new ApiError(0, { code: "timeout", message: "The server took too long to answer." });
    const offline = new TypeError("Failed to fetch");
    for (const error of [timeout, offline])
      expect([0, 1, 2, 3].map((n) => retryRead(n, error))).toEqual([true, true, true, false]);
  });

  test("as TanStack Query counts: a 403 is asked once, a 500 four times", async () => {
    const asked = async (error: unknown) => {
      let calls = 0;
      const client = new QueryClient();
      await client
        .fetchQuery({
          queryKey: ["retryRead", String(error)],
          queryFn: () => {
            calls += 1;
            return Promise.reject(error);
          },
          retry: retryRead,
          retryDelay: 0,
        })
        .catch(() => undefined);
      return calls;
    };
    expect(await asked(refusal(403))).toBe(1);
    expect(await asked(refusal(500))).toBe(1 + READ_RETRIES);
  });

  test("the orders list reads with it, so a 403 is said at once on \"My agents\" and a 401 routes to sign-in at once", () => {
    const client = new QueryClient();
    function Reader() {
      useLegalBodyOrdersQuery();
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Reader)));
    const query = client.getQueryCache().find({ queryKey: apiKeys.legalBodyOrders("t") });
    expect(query?.options.retry).toBe(retryRead);
  });
});

describe("the wait for the notice: one clock for the wait and the poll", () => {
  /** The end of a wait a click started, in this file's clock. */
  const UNTIL = START + NOTICE_WAIT_MS;

  /** The steps as the server answers them while the notice is required. */
  const view = (
    status: GrantSafetyView["notice"]["status"],
    ready = status === "sent",
  ): GrantSafetyView => ({
    needed: true,
    presence: { required: false, enrolled: false, admitted: false, status: "none", passedAt: null, validUntil: null },
    notice: { required: true, address: "recorded", status, sentAt: null, delivery: null },
    ready,
  });

  test("read every 5 seconds, for 3 minutes", () => {
    expect(NOTICE_POLL_MS).toBe(5_000);
    expect(NOTICE_WAIT_MS).toBe(180_000);
  });

  test("lastReadAtMs: the later of the last answer and the last failure; 0 before any", () => {
    expect(lastReadAtMs({ dataUpdatedAt: 0, errorUpdatedAt: 0 })).toBe(0);
    expect(lastReadAtMs({ dataUpdatedAt: START, errorUpdatedAt: 0 })).toBe(START);
    expect(lastReadAtMs({ dataUpdatedAt: START, errorUpdatedAt: START + SECOND })).toBe(START + SECOND);
    expect(lastReadAtMs({ dataUpdatedAt: START + 2 * SECOND, errorUpdatedAt: START })).toBe(START + 2 * SECOND);
  });

  test("noticeWaiting: only a wait this visit started, while the last read came back before its end", () => {
    expect(noticeWaiting(null, 0)).toBe(false);
    expect(noticeWaiting(null, START)).toBe(false);
    expect(noticeWaiting(UNTIL, 0)).toBe(true);
    expect(noticeWaiting(UNTIL, UNTIL - 1)).toBe(true);
    expect(noticeWaiting(UNTIL, UNTIL)).toBe(false);
    expect(noticeWaiting(UNTIL, UNTIL + SECOND)).toBe(false);
  });

  /** [name, view, untilMs, readAtMs, interval] */
  const TABLE: [string, GrantSafetyView | undefined, number | null, number, number | false][] = [
    ["no wait started", view("queued"), null, START, false],
    ["no wait started, nothing read", undefined, null, 0, false],
    ["a wait, nothing read yet", undefined, UNTIL, 0, NOTICE_POLL_MS],
    ["a wait, the notice to send", view("none"), UNTIL, START, NOTICE_POLL_MS],
    ["a wait, the notice queued", view("queued"), UNTIL, START, NOTICE_POLL_MS],
    ["a wait, the notice queued, a read a millisecond before its end", view("queued"), UNTIL, UNTIL - 1, NOTICE_POLL_MS],
    ["a wait whose end the last read reached", view("queued"), UNTIL, UNTIL, false],
    ["a wait whose end has passed", view("queued"), UNTIL, UNTIL + SECOND, false],
    ["a wait, the notice sent", view("sent"), UNTIL, START, false],
    ["a wait, ready", view("queued", true), UNTIL, START, false],
    ["a wait, the notice failed", view("failed"), UNTIL, START, false],
    ["no wait, the notice failed", view("failed"), null, START, false],
  ];

  test.each(TABLE)("%s", (_name, v, until, readAt, interval) => {
    expect(noticePollInterval(v, until, readAt)).toBe(interval);
  });

  test("the tie: an interval that is not false implies a running wait, in every case of the table", () => {
    for (const [, v, until, readAt] of TABLE)
      if (noticePollInterval(v, until, readAt) !== false) expect(noticeWaiting(until, readAt)).toBe(true);
    // And the table holds both answers, so the tie is not vacuous.
    expect(TABLE.some(([, v, u, r]) => noticePollInterval(v, u, r) !== false)).toBe(true);
    expect(TABLE.some(([, v, u, r]) => noticePollInterval(v, u, r) === false && noticeWaiting(u, r))).toBe(true);
  });

  test("the steps' read polls by it, judged by the query's own last read", () => {
    const client = new QueryClient();
    function Reader({ pollUntilMs }: { pollUntilMs: number | null }) {
      useGrantSafetyQuery("lbo_wait", { enabled: true, pollUntilMs });
      return null;
    }
    const key = apiKeys.grantSafety("t", "lbo_wait");
    const intervalNow = () => {
      const query = client.getQueryCache().find({ queryKey: key });
      if (query === undefined) throw new Error("the steps' read is not in the cache");
      // The query keeps its observer's options, `refetchInterval` among them, though its own type
      // names only the query's: read as what it is, a function of the query.
      const option = (query.options as unknown as { refetchInterval?: unknown }).refetchInterval;
      if (typeof option !== "function") throw new Error(`refetchInterval is ${String(option)}`);
      return (option as (q: typeof query) => number | false | undefined)(query);
    };

    renderToString(createElement(QueryClientProvider, { client }, createElement(Reader, { pollUntilMs: null })));
    expect(intervalNow()).toBe(false);

    renderToString(createElement(QueryClientProvider, { client }, createElement(Reader, { pollUntilMs: UNTIL })));
    expect(intervalNow()).toBe(NOTICE_POLL_MS);
    client.setQueryData(key, view("queued"), { updatedAt: UNTIL - 1 });
    expect(intervalNow()).toBe(NOTICE_POLL_MS);
    client.setQueryData(key, view("queued"), { updatedAt: UNTIL });
    expect(intervalNow()).toBe(false);
    client.setQueryData(key, view("sent"), { updatedAt: START });
    expect(intervalNow()).toBe(false);
  });
});

describe("the wait for the presence check in World App: one clock for the wait and the poll", () => {
  /** A request opened at START, in unix seconds, and its end 300 seconds later. */
  const OPENED = START / 1000;
  const ENDS = OPENED + 300;
  const OVER = ENDS * 1000 + PRESENCE_GRACE_MS;

  const status = (s: PresenceCheckStatus["status"]): PresenceCheckStatus => ({
    status: s,
    code: s === "failed" ? "presence_replayed" : null,
    message: s === "failed" ? "A made-up sentence." : null,
    passedAt: s === "passed" ? OPENED + 40 : null,
    validUntil: s === "passed" ? OPENED + 940 : null,
  });

  test("read every 2 seconds, and for 30 seconds past the request's end at most", () => {
    expect(PRESENCE_POLL_MS).toBe(2_000);
    expect(PRESENCE_GRACE_MS).toBe(30_000);
  });

  test("presenceWaitOver: from the request's end plus the grace on, by the clock given", () => {
    expect(presenceWaitOver(ENDS, START)).toBe(false);
    expect(presenceWaitOver(ENDS, ENDS * 1000)).toBe(false);
    expect(presenceWaitOver(ENDS, OVER - 1)).toBe(false);
    expect(presenceWaitOver(ENDS, OVER)).toBe(true);
  });

  /** [name, status, error, readAtMs, interval] */
  const TABLE: [string, PresenceCheckStatus | undefined, unknown, number, number | false][] = [
    ["not read yet", undefined, null, 0, PRESENCE_POLL_MS],
    ["pending", status("pending"), null, START + SECOND, PRESENCE_POLL_MS],
    ["pending, a read at the request's end", status("pending"), null, ENDS * 1000, PRESENCE_POLL_MS],
    ["pending, a read a millisecond before the wait is over", status("pending"), null, OVER - 1, PRESENCE_POLL_MS],
    ["pending, a read once the wait is over", status("pending"), null, OVER, false],
    ["passed", status("passed"), null, START + SECOND, false],
    ["failed", status("failed"), null, START + SECOND, false],
    ["expired", status("expired"), null, ENDS * 1000, false],
    ["a read with no answer", undefined, new TypeError("Failed to fetch"), START + SECOND, PRESENCE_POLL_MS],
    ["a read the server could not answer (503)", status("pending"), new ApiError(503, { code: "presence_unavailable", message: "x" }), START + SECOND, PRESENCE_POLL_MS],
    ["a read refused (404)", undefined, new ApiError(404, { code: "not_found", message: "x" }), START + SECOND, false],
    ["a read refused (401)", status("pending"), new ApiError(401, { code: "unauthorized", message: "x" }), START + SECOND, false],
  ];

  test.each(TABLE)("%s", (_name, s, error, readAtMs, interval) => {
    expect(presencePollInterval({ status: s, error, expiresAt: ENDS, readAtMs })).toBe(interval);
  });

  test("the tie: a read on the timer implies the wait is not over, in every case of the table", () => {
    for (const [, s, error, readAtMs] of TABLE)
      if (presencePollInterval({ status: s, error, expiresAt: ENDS, readAtMs }) !== false)
        expect(presenceWaitOver(ENDS, readAtMs)).toBe(false);
  });
});
