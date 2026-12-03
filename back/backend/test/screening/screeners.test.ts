/**
 * The one client for OpenSanctions' match API, and the name and wallet screeners built on it. What
 * is pinned:
 *  1. the request: the person screen's URL, method, two headers and no other, no redirect
 *     followed; a company name is one `Company` query on `name`, a wallet one `CryptoWallet`
 *     query on `publicKey`, in lower case;
 *  2. the outcome: a hit carries its entries (id and score, at most five, an unusable entry left
 *     out), a clear carries none;
 *  3. what is an error and never a verdict, each with one ops line under the client's event:
 *     CRITICAL on a refused key, a warning otherwise, the status and nothing else;
 *  4. what never leaves the client: the name, the address, the key;
 *  5. the sandbox screeners, which call nobody.
 *
 * The fakes build NATIVE `Response` objects, so the capped body read runs over a real stream. The
 * company, the address and every entry id are made up.
 */
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { toSecret } from "../../src/formation/pii";
import { OpenSanctionsMatch } from "../../src/screening/openSanctionsMatch";
import {
  OpenSanctionsNameScreener,
  OpenSanctionsWalletScreener,
  SCREENER_RESULT_LIMIT,
  sandboxScreeners,
} from "../../src/screening/screeners";

/** A made-up key. Never a real one. */
const KEY_TEXT = "osk_fixtureKeyNotARealOne0000";
const KEY = toSecret(KEY_TEXT);

/** A made-up company and a made-up address, the address in mixed case. */
const COMPANY = "Acme Trading DAO LLC";
const ADDRESS = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const ADDRESS_LOWER = "0xabcdef0123456789abcdef0123456789abcdef01";

/**
 * The request of the name and wallet screeners for the default settings, spelled out rather than
 * built, so the test pins it: six results, one more than a hit keeps, so a sixth match is seen.
 */
const URL_DEFAULT =
  "https://api.opensanctions.org/match/default?algorithm=logic-v2&threshold=0.8&limit=6";

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  redirect?: RequestRedirect;
  signal?: AbortSignal | null;
}

interface FakeResponse {
  status: number;
  body?: unknown;
  text?: string;
}

function fakeFetch(responses: FakeResponse[]): { fetch: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  let i = 0;
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
      redirect: init?.redirect,
      signal: init?.signal,
    });
    const r = responses[Math.min(i++, responses.length - 1)] ?? { status: 200 };
    const text = r.text ?? (r.body === undefined ? "" : JSON.stringify(r.body));
    return new Response(text, { status: r.status });
  });
  return { fetch: impl as unknown as typeof fetch, calls };
}

/** One result as the match API returns it. Its caption is a made-up listed party. */
function result(id: unknown, score: unknown, match: boolean) {
  return {
    id,
    caption: "Fixture Listed Party",
    schema: "Company",
    score,
    match,
    features: { name_literal_match: score },
    datasets: ["fixture_sanctions"],
    properties: { name: ["Fixture Listed Party"] },
  };
}

/** The match API's answer for query `q`. */
function answer(results: unknown[], status = 200) {
  return {
    responses: {
      q: { status, results, total: { value: results.length, relation: "eq" }, query: {} },
    },
    limit: 5,
  };
}

function client(
  responses: FakeResponse[],
  opts: { errorEvent?: string; timeoutMs?: number; fetch?: typeof fetch; limit?: number } = {},
) {
  const f = fakeFetch(responses);
  const match = new OpenSanctionsMatch({
    apiKey: KEY,
    dataset: "default",
    threshold: 0.8,
    limit: opts.limit ?? SCREENER_RESULT_LIMIT,
    errorEvent: opts.errorEvent ?? "name_screen_error",
    fetch: opts.fetch ?? f.fetch,
    timeoutMs: opts.timeoutMs,
  });
  return { match, calls: f.calls };
}

function names(responses: FakeResponse[], opts: { timeoutMs?: number; fetch?: typeof fetch } = {}) {
  const c = client(responses, { ...opts, errorEvent: "name_screen_error" });
  return { s: new OpenSanctionsNameScreener(c.match), calls: c.calls };
}

function wallets(responses: FakeResponse[]) {
  const c = client(responses, { errorEvent: "wallet_screen_error" });
  return { s: new OpenSanctionsWalletScreener(c.match), calls: c.calls };
}

/** Every console method opsLog or anything else could write through. */
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;
let spies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  spies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every line written to the console during the test, as text. */
function written(): string[] {
  return spies.flatMap((s) => s.mock.calls.map((args) => args.map((a) => String(a)).join(" ")));
}

/** The ops lines written during the test, parsed. */
function opsLines(): Record<string, unknown>[] {
  return written()
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => typeof l.opslog === "string");
}

describe("the request", () => {
  test("a company name is one Company query, with the person screen's headers and nothing else", async () => {
    const { s, calls } = names([{ status: 200, body: answer([]) }]);
    await s.screenName({ schema: "Company", name: COMPANY });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe(URL_DEFAULT);
    expect(call.method).toBe("POST");
    expect(call.redirect).toBe("error");
    expect(call.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(call.body ?? "null")).toEqual({
      queries: { q: { schema: "Company", properties: { name: [COMPANY] } } },
    });
    expect(Object.keys(call.headers).sort()).toEqual(["Authorization", "Content-Type"]);
    expect(call.headers).toEqual({
      Authorization: `ApiKey ${KEY_TEXT}`,
      "Content-Type": "application/json",
    });
  });

  test("a person's name is one Person query on the name alone", async () => {
    const { s, calls } = names([{ status: 200, body: answer([]) }]);
    await s.screenName({ schema: "Person", name: "Fixture Person" });
    expect(JSON.parse(calls[0]!.body ?? "null")).toEqual({
      queries: { q: { schema: "Person", properties: { name: ["Fixture Person"] } } },
    });
  });

  test("the name and wallet screeners ask for six results", async () => {
    expect(SCREENER_RESULT_LIMIT).toBe(6);
    const n = names([{ status: 200, body: answer([]) }]);
    await n.s.screenName({ schema: "Company", name: COMPANY });
    const w = wallets([{ status: 200, body: answer([]) }]);
    await w.s.screenWallet(ADDRESS);
    expect([n.calls[0]!.url, w.calls[0]!.url]).toEqual([URL_DEFAULT, URL_DEFAULT]);
    expect(new URL(URL_DEFAULT).searchParams.get("limit")).toBe("6");
  });

  test("a screener refuses a client that asks for any other number of results", () => {
    for (const limit of [5, 7]) {
      const { match } = client([], { limit });
      expect(match.limit).toBe(limit);
      expect(() => new OpenSanctionsNameScreener(match), String(limit)).toThrow();
      expect(() => new OpenSanctionsWalletScreener(match), String(limit)).toThrow();
    }
  });

  test("a wallet is one CryptoWallet query on publicKey, in lower case", async () => {
    const { s, calls } = wallets([{ status: 200, body: answer([]) }]);
    await s.screenWallet(ADDRESS);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(URL_DEFAULT);
    expect(JSON.parse(calls[0]!.body ?? "null")).toEqual({
      queries: { q: { schema: "CryptoWallet", properties: { publicKey: [ADDRESS_LOWER] } } },
    });
  });

  test("the scope names the dataset, the algorithm and the threshold; the provider is opensanctions", () => {
    const { match } = client([]);
    expect(match.scope).toBe("default/logic-v2/0.8");
    const name = new OpenSanctionsNameScreener(match);
    const wallet = new OpenSanctionsWalletScreener(match);
    expect([name.provider, name.scope]).toEqual(["opensanctions", "default/logic-v2/0.8"]);
    expect([wallet.provider, wallet.scope]).toEqual(["opensanctions", "default/logic-v2/0.8"]);
  });

  test("a dataset that is not a plain path segment, a threshold out of range, no event, or a bad limit is refused", () => {
    const make =
      (dataset: string, threshold: number, errorEvent = "name_screen_error", limit = 6) =>
      () =>
        new OpenSanctionsMatch({ apiKey: KEY, dataset, threshold, limit, errorEvent });
    expect(make("../admin", 0.8)).toThrow();
    expect(make("default", 0)).toThrow();
    expect(make("default", 1.2)).toThrow();
    expect(make("default", Number.NaN)).toThrow();
    expect(make("default", 0.8, "")).toThrow();
    for (const limit of [0, -1, 1.5, Number.NaN])
      expect(make("default", 0.8, "name_screen_error", limit), String(limit)).toThrow();
    const noLimit = { apiKey: KEY, dataset: "default", threshold: 0.8, errorEvent: "e" };
    expect(
      () => new OpenSanctionsMatch(noLimit as ConstructorParameters<typeof OpenSanctionsMatch>[0]),
    ).toThrow();
    expect(make("default", 0.8)).not.toThrow();
  });
});

describe("the outcome", () => {
  test("a match gives its entries, a non-match gives none", async () => {
    const { s } = names([
      { status: 200, body: answer([result("NK-1", 0.93, true), result("NK-2", 0.4, false)]) },
      { status: 200, body: answer([result("NK-2", 0.4, false)]) },
    ]);
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "hit",
      matches: [{ id: "NK-1", score: 0.93 }],
      partial: false,
    });
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "clear",
      matches: [],
      partial: false,
    });
    expect(opsLines()).toHaveLength(0);
  });

  test("an unusable matched entry beside a usable one gives a partial hit that keeps the usable one", async () => {
    for (const id of [42, "", "x".repeat(201), null, undefined]) {
      const { s } = names([
        { status: 200, body: answer([result(id, 0.99, true), result("NK-1", 0.93, true)]) },
      ]);
      expect(await s.screenName({ schema: "Company", name: COMPANY }), String(id)).toEqual({
        verdict: "hit",
        matches: [{ id: "NK-1", score: 0.93 }],
        partial: true,
      });
    }
    // An id of 200 characters is usable: nothing is dropped.
    const { s } = names([{ status: 200, body: answer([result("y".repeat(200), 0.92, true)]) }]);
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "hit",
      matches: [{ id: "y".repeat(200), score: 0.92 }],
      partial: false,
    });
  });

  test("an entry without a usable score is left out, and the hit is partial", async () => {
    const results = [
      result("NK-1", undefined, true),
      result("NK-2", null, true),
      result("NK-3", "0.9", true),
      result("NK-4", "__INF__", true),
      result("NK-5", 0.95, true),
    ];
    // JSON has no infinity: a number too large to hold reads as one.
    const text = JSON.stringify(answer(results)).replace('"__INF__"', "1e999");
    const { s } = names([{ status: 200, text }]);
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "hit",
      matches: [{ id: "NK-5", score: 0.95 }],
      partial: true,
    });
  });

  test("a sibling result that cannot be read gives a partial hit", async () => {
    for (const unreadable of [{ id: "NK-2", score: 0.99, match: "yes" }, null, "NK-2"]) {
      for (const results of [
        [result("NK-1", 0.95, true), unreadable],
        [unreadable, result("NK-1", 0.95, true)],
      ]) {
        const { s } = names([{ status: 200, body: answer(results) }]);
        expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
          verdict: "hit",
          matches: [{ id: "NK-1", score: 0.95 }],
          partial: true,
        });
      }
    }
    expect(opsLines()).toHaveLength(0);
  });

  test("six matched results give a partial hit with the five highest", async () => {
    const { s } = names([
      {
        status: 200,
        body: answer([
          result("NK-1", 0.99, true),
          result("NK-2", 0.97, true),
          result("NK-3", 0.95, true),
          result("NK-4", 0.93, true),
          result("NK-5", 0.91, true),
          result("NK-6", 0.81, true),
        ]),
      },
    ]);
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "hit",
      matches: [
        { id: "NK-1", score: 0.99 },
        { id: "NK-2", score: 0.97 },
        { id: "NK-3", score: 0.95 },
        { id: "NK-4", score: 0.93 },
        { id: "NK-5", score: 0.91 },
      ],
      partial: true,
    });
  });

  test("seven matched results keep the five highest scores and the hit is partial", async () => {
    const { s } = names([
      {
        status: 200,
        body: answer([
          result("NK-1", 0.81, true),
          result("NK-2", 0.97, true),
          result("NK-3", 0.85, true),
          result("NK-4", 0.99, true),
          result("NK-5", 0.8, true),
          result("NK-6", 0.9, true),
          result("NK-7", 0.88, true),
        ]),
      },
    ]);
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "hit",
      matches: [
        { id: "NK-4", score: 0.99 },
        { id: "NK-2", score: 0.97 },
        { id: "NK-6", score: 0.9 },
        { id: "NK-7", score: 0.88 },
        { id: "NK-3", score: 0.85 },
      ],
      partial: true,
    });
  });

  test("exactly five matched results give a complete hit, highest score first", async () => {
    const { s } = names([
      {
        status: 200,
        body: answer([
          result("NK-1", 0.81, true),
          result("NK-2", 0.97, true),
          result("NK-3", 0.85, true),
          result("NK-4", 0.99, true),
          result("NK-5", 0.9, true),
          result("NK-6", 0.4, false),
        ]),
      },
    ]);
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "hit",
      matches: [
        { id: "NK-4", score: 0.99 },
        { id: "NK-2", score: 0.97 },
        { id: "NK-5", score: 0.9 },
        { id: "NK-3", score: 0.85 },
        { id: "NK-1", score: 0.81 },
      ],
      partial: false,
    });
  });

  test("a match with no usable entry is still a hit, and partial", async () => {
    const { s } = wallets([{ status: 200, body: answer([result(undefined, undefined, true)]) }]);
    expect(await s.screenWallet(ADDRESS)).toEqual({ verdict: "hit", matches: [], partial: true });
  });
});

describe("an error is never a verdict", () => {
  test("a 401 is an error on the CRITICAL line with the status and nothing else", async () => {
    const { s } = names([{ status: 401, body: { detail: `${COMPANY} refused` } }]);
    expect(await s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "error",
      matches: [],
      partial: false,
    });
    expect(opsLines()).toEqual([
      {
        opslog: "name_screen_error",
        level: "error",
        severity: "CRITICAL",
        status: 401,
        at: expect.any(String),
      },
    ]);
  });

  test("402 and 403 are CRITICAL too; a 500 is a warning; each on the client's own event", async () => {
    for (const status of [402, 403, 500]) {
      const { s } = wallets([{ status, body: {} }]);
      expect((await s.screenWallet(ADDRESS)).verdict).toBe("error");
    }
    expect(opsLines().map((l) => [l.opslog, l.status, l.level, l.severity ?? null])).toEqual([
      ["wallet_screen_error", 402, "error", "CRITICAL"],
      ["wallet_screen_error", 403, "error", "CRITICAL"],
      ["wallet_screen_error", 500, "warn", null],
    ]);
  });

  test("a timeout, a 500 and an unreadable body are errors, never clear", async () => {
    const hanging = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const timedOut = names([], { fetch: hanging, timeoutMs: 20 });
    expect(await timedOut.s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "error",
      matches: [],
      partial: false,
    });
    const failed = names([{ status: 500, body: {} }]);
    expect(await failed.s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "error",
      matches: [],
      partial: false,
    });
    const unreadable = names([{ status: 200, text: "not json" }]);
    expect(await unreadable.s.screenName({ schema: "Company", name: COMPANY })).toEqual({
      verdict: "error",
      matches: [],
      partial: false,
    });
    expect(opsLines().map((l) => [l.opslog, l.status, l.level])).toEqual([
      ["name_screen_error", "timeout", "warn"],
      ["name_screen_error", 500, "warn"],
      ["name_screen_error", "unreadable", "warn"],
    ]);
  });

  test("a blank name and a malformed address send nothing", async () => {
    const n = names([{ status: 200, body: answer([]) }]);
    for (const name of ["", "   ", undefined as unknown as string]) {
      expect(await n.s.screenName({ schema: "Company", name })).toEqual({
        verdict: "error",
        matches: [],
        partial: false,
      });
    }
    const w = wallets([{ status: 200, body: answer([]) }]);
    for (const address of [
      "",
      "0x1234",
      ADDRESS.slice(2),
      `${ADDRESS}0`,
      `0x${"g".repeat(40)}`,
      ` ${ADDRESS}`,
      undefined as unknown as string,
    ]) {
      expect(await w.s.screenWallet(address)).toEqual({
        verdict: "error",
        matches: [],
        partial: false,
      });
    }
    expect(n.calls).toHaveLength(0);
    expect(w.calls).toHaveLength(0);
    expect(opsLines().map((l) => [l.opslog, l.status, l.level])).toEqual([
      ...Array(3).fill(["name_screen_error", "invalid_query", "warn"]),
      ...Array(7).fill(["wallet_screen_error", "invalid_query", "warn"]),
    ]);
  });

  test("no ops line of an error carries the query", async () => {
    const leaky = { detail: `${COMPANY} ${ADDRESS} ${ADDRESS_LOWER}`, key: KEY_TEXT };
    const cases: FakeResponse[][] = [
      [{ status: 401, body: leaky }],
      [{ status: 500, body: leaky }],
      [{ status: 422, body: leaky }],
      [{ status: 200, body: answer([], 500) }],
      [{ status: 200, text: `${COMPANY} ${ADDRESS_LOWER} not JSON` }],
    ];
    for (const responses of cases) {
      await names(responses).s.screenName({ schema: "Company", name: COMPANY });
      await wallets(responses).s.screenWallet(ADDRESS);
    }
    const lines = opsLines();
    expect(lines).toHaveLength(cases.length * 2);
    const out = JSON.stringify(lines);
    expect(out).not.toContain("Acme");
    expect(out.toLowerCase()).not.toContain(ADDRESS_LOWER);
    expect(out.toLowerCase()).not.toContain(ADDRESS_LOWER.slice(2, 12));
    expect(out).not.toContain(KEY_TEXT);
    const all = written().join("\n");
    expect(all).not.toContain("Acme");
    expect(all).not.toContain(KEY_TEXT);
  });

  test("an inspected or serialized client or screener shows no key", () => {
    const { match } = client([]);
    for (const v of [
      match,
      new OpenSanctionsNameScreener(match),
      new OpenSanctionsWalletScreener(match),
    ]) {
      expect(inspect(v)).not.toContain(KEY_TEXT);
      expect(JSON.stringify(v)).not.toContain(KEY_TEXT);
      expect(String(v)).not.toContain(KEY_TEXT);
    }
  });
});

describe("the sandbox screeners", () => {
  test("the sandbox screeners: REVIEWTEST is a hit, PENDINGTEST an error, 0000dead a hit, the rest clear", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    try {
      const { names: n, wallets: w } = sandboxScreeners();
      expect(await n.screenName({ schema: "Company", name: "Acme reviewtest DAO LLC" })).toEqual({
        verdict: "hit",
        matches: [{ id: "sandbox-entry", score: 1 }],
        partial: false,
      });
      expect(await n.screenName({ schema: "Company", name: "Acme PENDINGTEST DAO LLC" })).toEqual({
        verdict: "error",
        matches: [],
        partial: false,
      });
      expect(await n.screenName({ schema: "Person", name: COMPANY })).toEqual({
        verdict: "clear",
        matches: [],
        partial: false,
      });
      expect(await w.screenWallet(`0x${"1".repeat(32)}0000DEAD`)).toEqual({
        verdict: "hit",
        matches: [],
        partial: false,
      });
      expect(await w.screenWallet(ADDRESS)).toEqual({
        verdict: "clear",
        matches: [],
        partial: false,
      });
      expect([n.provider, n.scope, w.provider, w.scope]).toEqual([
        "sandbox",
        null,
        "sandbox",
        null,
      ]);
      expect(f).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
