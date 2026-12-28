/**
 * The website tells the API which visitor is calling, in a header it signs (`@/lib/callerHop`).
 *
 * Every request the `/backend` proxy forwards reaches the API from the website's server, so the
 * address the API sees is that server's, for every visitor alike. The proxy therefore reads the
 * visitor's address from the two headers the platform sets, `x-forwarded-for` and
 * `x-vercel-forwarded-for`, and only when both name the same address does it sign that address
 * with the secret it shares with the API and send it as `x-novi-caller`. A browser cannot choose
 * that header: the proxy builds its outgoing headers from an allowlist that does not name it, and
 * it never forwards `x-forwarded-for` at all.
 *
 * The values here are the shared test values, used verbatim on the API's side too: the test secret
 * (`11` repeated 32 times), the test time (27 December 2026, 00:00:00 UTC) and the two vectors.
 * Every address is a documentation address (RFC 5737, RFC 3849).
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET, POST } from "@/app/backend/[[...path]]/route";
import { CALLER_HEADER, callerSecret, platformSetsTheAddress, signCaller } from "@/lib/callerHop";

/** The shared test secret: `11` repeated 32 times. */
const SECRET = "11".repeat(32);
/** The shared test time: 27 December 2026, 00:00:00 UTC. */
const NOW = 1798329600;
const VECTOR_V4 =
  "v1;1798329600;203.0.113.9;e8418426b32b7655b164c1e6514479750b4d9e6cbc2a29178b015708ed822879";
const VECTOR_V6 =
  "v1;1798329600;2001:db8::9;7fc4fae3be1ca304be391a8f3b8e9e51234fe7189fa02b62312ffe921cc9bf24";

const MISSING_IN_PRODUCTION =
  "WEBSITE_CALLER_SECRET is required in production: without it the API sees every visitor as one caller.";
const NOT_A_SECRET =
  "WEBSITE_CALLER_SECRET must be 32 bytes written as 64 hex characters: the same value the API holds.";

/** The error a call throws, or the failure of the test when it throws none. */
function thrown(run: () => unknown): Error {
  try {
    run();
  } catch (e) {
    if (e instanceof Error) return e;
    throw new Error("threw something that is not an Error");
  }
  throw new Error("did not throw");
}

/* ── the header ────────────────────────────────────────────────────────────── */

describe("signCaller", () => {
  test("gives the IPv4 test vector, character for character", () => {
    expect(signCaller("203.0.113.9", SECRET, NOW)).toBe(VECTOR_V4);
  });

  test("gives the IPv6 test vector, character for character", () => {
    expect(signCaller("2001:db8::9", SECRET, NOW)).toBe(VECTOR_V6);
  });

  test("its key is the 32 bytes the 64 hex characters stand for, never the 64 characters", () => {
    // The same bytes written in upper case sign the same header, keyed with the bytes… (a secret
    // with letters: the test secret is all digits, and its upper case is the same text)
    const letters = "ab".repeat(32);
    const byBytes = createHmac("sha256", Buffer.from(letters, "hex"))
      .update(`novi-caller-v1\n${NOW}\n203.0.113.9`)
      .digest("hex");
    expect(signCaller("203.0.113.9", letters, NOW)).toBe(`v1;${NOW};203.0.113.9;${byBytes}`);
    expect(signCaller("203.0.113.9", "AB".repeat(32), NOW)).toBe(
      signCaller("203.0.113.9", letters, NOW),
    );
    // …and a key made of the text itself would sign another one.
    const textKeyed = createHmac("sha256", SECRET)
      .update(`novi-caller-v1\n${NOW}\n203.0.113.9`)
      .digest("hex");
    expect(VECTOR_V4.endsWith(`;${textKeyed}`)).toBe(false);
  });

  test("signs the address as it is given: no expanding, shortening or lowering of its own", () => {
    const signed = signCaller("2001:DB8:0:0:0:0:0:9", SECRET, NOW);
    expect(signed.split(";")[2]).toBe("2001:DB8:0:0:0:0:0:9");
    expect(signed).not.toBe(VECTOR_V6);
  });

  test("another time or another secret gives another signature", () => {
    expect(signCaller("203.0.113.9", SECRET, NOW + 1)).not.toBe(VECTOR_V4);
    expect(signCaller("203.0.113.9", "22".repeat(32), NOW)).not.toBe(VECTOR_V4);
  });

  test("refuses a secret that is not 64 hex characters, and never says its value", () => {
    for (const bad of ["11".repeat(31), "zz".repeat(32), `${SECRET}1`, ""]) {
      const error = thrown(() => signCaller("203.0.113.9", bad, NOW));
      if (bad !== "") expect(error.message).not.toContain(bad);
    }
  });

  test("refuses an address that is not one, and never says it", () => {
    for (const bad of ["not-an-address", "203.0.113.9;x", "203.0.113.9\nx", " 203.0.113.9", ""]) {
      const error = thrown(() => signCaller(bad, SECRET, NOW));
      if (bad !== "") expect(error.message).not.toContain(bad);
    }
  });

  test("refuses an address with a zone id, with the same sentence, and never says it", () => {
    // `isIP` takes a zone id of any length; a zone id is never a public caller.
    for (const zoned of ["fe80::1%eth0", "2001:db8::9%1", `fe80::1%${"z".repeat(150)}`]) {
      const error = thrown(() => signCaller(zoned, SECRET, NOW));
      expect(error.message).toBe("signCaller: the address is not an IP address.");
      expect(error.message).not.toContain(zoned);
    }
  });

  test("refuses a time that is not a whole, non-negative number of seconds", () => {
    for (const bad of [NOW + 0.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      thrown(() => signCaller("203.0.113.9", SECRET, bad));
    }
  });
});

/* ── the secret ────────────────────────────────────────────────────────────── */

describe("callerSecret", () => {
  test("outside production, a secret that is not set is no secret, and nothing throws", () => {
    expect(callerSecret({})).toBeNull();
    expect(callerSecret({ NODE_ENV: "development" })).toBeNull();
    expect(callerSecret({ NODE_ENV: "test" })).toBeNull();
    // A blank value reads as not set, as it does on the API's side.
    expect(callerSecret({ WEBSITE_CALLER_SECRET: "", NODE_ENV: "development" })).toBeNull();
    expect(callerSecret({ WEBSITE_CALLER_SECRET: "  ", NODE_ENV: "development" })).toBeNull();
  });

  test("a secret that is set is the secret, in production and outside it", () => {
    expect(callerSecret({ WEBSITE_CALLER_SECRET: SECRET, NODE_ENV: "production" })).toBe(SECRET);
    expect(callerSecret({ WEBSITE_CALLER_SECRET: SECRET, NODE_ENV: "development" })).toBe(SECRET);
    // Trimmed, and in lower case, as the API reads it.
    expect(
      callerSecret({ WEBSITE_CALLER_SECRET: ` ${"AB".repeat(32)} `, NODE_ENV: "production" }),
    ).toBe("ab".repeat(32));
  });

  test("in production, a secret that is missing throws", () => {
    expect(thrown(() => callerSecret({ NODE_ENV: "production" })).message).toBe(
      MISSING_IN_PRODUCTION,
    );
    expect(
      thrown(() => callerSecret({ WEBSITE_CALLER_SECRET: " ", NODE_ENV: "production" })).message,
    ).toBe(MISSING_IN_PRODUCTION);
  });

  test("anywhere, a secret that is set and is not 64 hex characters throws, never with its value", () => {
    for (const NODE_ENV of ["production", "development", undefined]) {
      for (const bad of ["11".repeat(31), "zz".repeat(32), `${SECRET}1`, "secret"]) {
        const error = thrown(() => callerSecret({ WEBSITE_CALLER_SECRET: bad, NODE_ENV }));
        expect(error.message).toBe(NOT_A_SECRET);
        expect(error.message).not.toContain(bad);
      }
    }
  });
});

/* ── the host ──────────────────────────────────────────────────────────────── */

describe("platformSetsTheAddress", () => {
  test("is true on Vercel, where VERCEL is 1", () => {
    expect(platformSetsTheAddress({ VERCEL: "1" })).toBe(true);
  });

  test.each([["0"], [""], ["true"]])("is false for VERCEL=%j", (VERCEL) => {
    expect(platformSetsTheAddress({ VERCEL })).toBe(false);
  });

  test("is false when VERCEL is not set", () => {
    expect(platformSetsTheAddress({})).toBe(false);
  });
});

/* ── the route ─────────────────────────────────────────────────────────────── */

/** Every request the proxy made upstream. */
let upstream: Request[];

beforeEach(() => {
  upstream = [];
  // Pinned, so that settings in the shell running the tests cannot change what is asserted.
  vi.stubEnv("API_PROXY_TARGET", "http://backend.test");
  vi.stubEnv("WEBSITE_CALLER_SECRET", SECRET);
  // On the host that is known to set the visitor's address (`platformSetsTheAddress`), so that
  // each test below proves its own rule; the tests off that host unset it.
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("NODE_ENV", "test");
  // Only the clock the route reads its time from: the proxy's own first-byte timer stays real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW * 1000);
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    upstream.push(new Request(typeof url === "string" ? url : url.toString(), init));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** One request through the real route handler. */
async function proxied(
  method: "GET" | "POST",
  path: string[],
  headers: Record<string, string>,
  body?: string,
): Promise<Response> {
  const req = new NextRequest(`https://www.novicorpus.test/backend/${path.join("/")}`, {
    method,
    headers,
    body,
  });
  const handler = method === "GET" ? GET : POST;
  return handler(req, { params: Promise.resolve({ path }) });
}

/** The one request that went upstream. */
function sent(): Request {
  expect(upstream).toHaveLength(1);
  return upstream[0]!;
}

const VERIFY = ["verify", "9f8003f5-4c70-435a-9980-9a54625691b7"];

/** The visitor's address as the host gives it: the same address in both of its address headers,
 *  the one case in which the proxy signs an address (`platformCallerAddress`). */
function fromHost(address: string): Record<string, string> {
  return { "x-forwarded-for": address, "x-vercel-forwarded-for": address };
}

describe("the proxy sends the visitor's address, signed", () => {
  test("a GET goes upstream with the platform's address in x-novi-caller", async () => {
    const res = await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    expect(res.status).toBe(200);
    expect(sent().headers.get(CALLER_HEADER)).toBe(VECTOR_V4);
  });

  test("a POST goes upstream with the platform's address in x-novi-caller", async () => {
    const res = await proxied(
      "POST",
      ["companies", "x", "abandon"],
      { ...fromHost("203.0.113.9"), "content-type": "application/json" },
      "{}",
    );
    expect(res.status).toBe(200);
    expect(sent().headers.get(CALLER_HEADER)).toBe(VECTOR_V4);
  });

  test("an MCP POST goes upstream with the platform's address in x-novi-caller", async () => {
    const res = await proxied(
      "POST",
      ["mcp"],
      {
        ...fromHost("2001:db8::9"),
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-session-id": "session-1",
        "mcp-protocol-version": "2025-06-18",
      },
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    );
    expect(res.status).toBe(200);
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBe(VECTOR_V6);
    // The MCP headers still cross beside it, as before.
    expect(req.headers.get("mcp-session-id")).toBe("session-1");
    expect(req.headers.get("mcp-protocol-version")).toBe("2025-06-18");
  });

  test("with each header a list, the last entries, when they agree, are the address", async () => {
    await proxied("GET", VERIFY, {
      "x-forwarded-for": "1.1.1.1, 203.0.113.9",
      "x-vercel-forwarded-for": "198.51.100.7, 203.0.113.9",
    });
    expect(sent().headers.get(CALLER_HEADER)).toBe(VECTOR_V4);
  });

  test("the secret and the time are read on every request, not once", async () => {
    await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    vi.setSystemTime((NOW + 60) * 1000);
    await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    vi.stubEnv("WEBSITE_CALLER_SECRET", "22".repeat(32));
    await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    expect(upstream.map((r) => r.headers.get(CALLER_HEADER))).toEqual([
      VECTOR_V4,
      signCaller("203.0.113.9", SECRET, NOW + 60),
      signCaller("203.0.113.9", "22".repeat(32), NOW + 60),
    ]);
  });
});

describe("a browser can never choose the header", () => {
  test("a forged x-novi-caller gives way to the proxy's own signed header, and x-forwarded-for does not go upstream", async () => {
    await proxied("GET", VERIFY, { "x-novi-caller": "forged", ...fromHost("203.0.113.9") });
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBe(VECTOR_V4);
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });

  // On the host and with the secret (both set above): only the two headers disagree.
  test.each([
    ["x-forwarded-for", "x-vercel-forwarded-for"],
    ["x-vercel-forwarded-for", "x-forwarded-for"],
  ])(
    "the platform's address in %s beside a different one in %s: no x-novi-caller and no x-forwarded-for go upstream",
    async (platforms, other) => {
      await proxied("GET", VERIFY, { [platforms]: "203.0.113.9", [other]: "9.9.9.9" });
      const req = sent();
      expect(req.headers.get(CALLER_HEADER)).toBeNull();
      expect(req.headers.get("x-forwarded-for")).toBeNull();
    },
  );

  test("with no secret, neither the forged header nor x-forwarded-for goes upstream", async () => {
    vi.stubEnv("WEBSITE_CALLER_SECRET", undefined);
    await proxied("GET", VERIFY, { "x-novi-caller": "forged", ...fromHost("203.0.113.9") });
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });

  test("with no platform address, neither the forged header nor x-forwarded-for goes upstream", async () => {
    // One of the platform's two headers holds no address, so there is nothing to sign: the other
    // is not used in its place.
    await proxied("GET", VERIFY, {
      "x-novi-caller": "forged",
      "x-vercel-forwarded-for": "not-an-address",
      "x-forwarded-for": "9.9.9.9",
    });
    let req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();

    upstream = [];
    await proxied("GET", VERIFY, { "x-novi-caller": "forged", "x-forwarded-for": "unknown" });
    req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();

    upstream = [];
    await proxied("GET", VERIFY, { "x-novi-caller": "forged" });
    req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });

  test("with no secret and no platform address, the forged header still never goes upstream", async () => {
    vi.stubEnv("WEBSITE_CALLER_SECRET", undefined);
    await proxied("POST", ["mcp"], { "x-novi-caller": "forged" }, "{}");
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });
});

describe("off the host that is known to set the address, nothing is signed", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL", undefined);
  });

  // Every row gives both address headers, and they agree: on the host each would be signed, so only
  // the host's rule stops the signature here.
  test.each([
    ["the same address in both address headers", fromHost("203.0.113.9")],
    [
      "both address headers as lists whose last entries agree",
      {
        "x-forwarded-for": "1.1.1.1, 203.0.113.9",
        "x-vercel-forwarded-for": "198.51.100.7, 203.0.113.9",
      },
    ],
    [
      "the same address in both, beside a forged x-novi-caller that is the real vector",
      { "x-novi-caller": VECTOR_V4, ...fromHost("203.0.113.9") },
    ],
    [
      "the same address in both, beside a forged x-novi-caller that is not of the header's shape",
      { "x-novi-caller": "forged", ...fromHost("203.0.113.9") },
    ],
  ])(
    "with the secret and %s: no x-novi-caller and no x-forwarded-for go upstream",
    async (_name, headers) => {
      const res = await proxied("GET", VERIFY, headers);
      expect(res.status).toBe(200);
      const req = sent();
      expect(req.headers.get(CALLER_HEADER)).toBeNull();
      expect(req.headers.get("x-forwarded-for")).toBeNull();
    },
  );

  test("a POST, as every method: nothing is signed", async () => {
    await proxied(
      "POST",
      ["founding", "applications"],
      { ...fromHost("203.0.113.9"), "content-type": "application/json" },
      "{}",
    );
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });

  test("the host's setting is read on every request, not once", async () => {
    await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    vi.stubEnv("VERCEL", "1");
    await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    vi.stubEnv("VERCEL", "0");
    await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    expect(upstream.map((r) => r.headers.get(CALLER_HEADER))).toEqual([null, VECTOR_V4, null]);
  });

  test("in production, a missing secret still fails the request, on any host", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WEBSITE_CALLER_SECRET", undefined);
    const error = await proxied("GET", VERIFY, fromHost("203.0.113.9")).then(
      () => new Error("the request was answered"),
      (e: unknown) => (e instanceof Error ? e : new Error("threw something that is not an Error")),
    );
    expect(error.message).toBe(MISSING_IN_PRODUCTION);
    expect(upstream).toHaveLength(0);
  });

  test("in production with the secret, the request goes upstream unsigned", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await proxied("GET", VERIFY, {
      "x-novi-caller": "forged",
      ...fromHost("203.0.113.9"),
    });
    expect(res.status).toBe(200);
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });
});

describe("the website run locally", () => {
  test("with no platform header and no secret outside production, no header is sent and nothing throws", async () => {
    vi.stubEnv("WEBSITE_CALLER_SECRET", undefined);
    vi.stubEnv("NODE_ENV", "development");
    const res = await proxied("GET", VERIFY, {});
    expect(res.status).toBe(200);
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });

  test("with a secret, the address Next's own server fills in from the socket is not signed, even when a browser gives the same one in x-vercel-forwarded-for", async () => {
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("NODE_ENV", "development");
    const res = await proxied("GET", VERIFY, {
      "x-forwarded-for": "2001:db8::9",
      "x-vercel-forwarded-for": "2001:db8::9",
    });
    expect(res.status).toBe(200);
    const req = sent();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });
});

describe("founding applications", () => {
  test("POST founding/applications no longer sets x-forwarded-for", async () => {
    vi.stubEnv("WEBSITE_CALLER_SECRET", undefined);
    await proxied(
      "POST",
      ["founding", "applications"],
      { "x-forwarded-for": "1.1.1.1, 203.0.113.9", "content-type": "application/json" },
      "{}",
    );
    const req = sent();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
    expect(req.headers.get(CALLER_HEADER)).toBeNull();
  });

  test("with the secret, it goes upstream as every other request does: signed, with no x-forwarded-for", async () => {
    await proxied(
      "POST",
      ["founding", "applications"],
      {
        "x-forwarded-for": "1.1.1.1, 203.0.113.9",
        "x-vercel-forwarded-for": "203.0.113.9",
        "content-type": "application/json",
      },
      "{}",
    );
    const req = sent();
    expect(req.headers.get("x-forwarded-for")).toBeNull();
    expect(req.headers.get(CALLER_HEADER)).toBe(VECTOR_V4);
  });
});

describe("in production", () => {
  /** What the handler threw, for a request that must never reach the API. */
  async function refused(headers: Record<string, string>): Promise<Error> {
    const error = await proxied("GET", VERIFY, headers).then(
      () => new Error("the request was answered"),
      (e: unknown) => (e instanceof Error ? e : new Error("threw something that is not an Error")),
    );
    expect(upstream).toHaveLength(0);
    return error;
  }

  test("a missing secret fails the request as a missing backend address does", async () => {
    vi.stubEnv("NODE_ENV", "production");

    vi.stubEnv("WEBSITE_CALLER_SECRET", undefined);
    expect((await refused(fromHost("203.0.113.9"))).message).toBe(
      MISSING_IN_PRODUCTION,
    );
    // With no platform address too: the secret is read on every request, so it is never quiet.
    expect((await refused({})).message).toBe(MISSING_IN_PRODUCTION);

    // The backend address, missing in the same place, fails the same way: the handler throws.
    vi.stubEnv("WEBSITE_CALLER_SECRET", SECRET);
    vi.stubEnv("API_PROXY_TARGET", undefined);
    expect((await refused(fromHost("203.0.113.9"))).message).toBe(
      "API_PROXY_TARGET is required in production — set it to your backend HTTPS URL.",
    );
  });

  test("a secret that is not 64 hex characters fails the request, and never with its value", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WEBSITE_CALLER_SECRET", "11".repeat(31));
    const error = await refused(fromHost("203.0.113.9"));
    expect(error.message).toBe(NOT_A_SECRET);
    expect(error.message).not.toContain("11".repeat(31));
    expect(error.message).not.toContain("203.0.113.9");
  });

  test("with the secret, the request goes upstream signed", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await proxied("GET", VERIFY, fromHost("203.0.113.9"));
    expect(res.status).toBe(200);
    expect(sent().headers.get(CALLER_HEADER)).toBe(VECTOR_V4);
  });
});
