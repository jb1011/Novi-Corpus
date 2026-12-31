/**
 * Who is calling, wired: every limit and count the API keeps per caller reads the caller through
 * `deps.callerAddress`, the one reader (`src/api/callerAddress.ts`), and the API's start builds that
 * reader once (`websiteCallerAddress`), with the three ops lines by which an operator sees the
 * website's signed hop work or fail.
 *
 *  - The guard: the header `x-forwarded-for` is named in code in `src/api/callerAddress.ts` alone;
 *    anywhere else in `src`, only in a comment. So are the other ways to read a caller (the other
 *    headers that say an address, the socket's own address, Hono's reader of it) and the header
 *    the website signs, `x-novi-caller`.
 *  - New accounts, the founder doors, founding applications, the public lookups' allowance, a notice
 *    door and the statement read record: two signed visitors behind one website server are two callers, and one
 *    signed visitor is one caller whichever website server its requests come through.
 *  - The lines: `website_caller_configured` at start, `website_caller_seen` the first time a header
 *    is believed, `website_caller_refused` at most once a minute for each reason. No line holds an
 *    address or a header's value.
 *
 * Every signature is made here with `node:crypto` from the shared test secret, at the shared test
 * time, as the website makes them. Every address is a documentation address (RFC 5737).
 */
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApiApp } from "../../src/api/app";
import { callerAddressReader } from "../../src/api/callerAddress";
import { TokenBucket } from "../../src/api/routes/agentBook";
import { bucketsByKey } from "../../src/api/routes/legalBodyOrders";
import { websiteCallerAddress } from "../../src/api/websiteCaller";
import { NEW_ACCOUNT_BURST, newAccountLimiter } from "../../src/auth/accountLimiter";
import { SqliteNonceStore } from "../../src/auth/nonceStore";
import { loadConfig } from "../../src/config/env";
import { toSecret } from "../../src/formation/pii";
import { foundingLimiter } from "../../src/founding/config";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  SqliteStatementReadRepository,
  callerDayHash,
  utcDay,
} from "../../src/persistence/statementReadRepository";
import { sessionDepsOf } from "../helpers/accounts";
import { type FounderHarness, founderHarness, newKey, passkeyFor } from "../helpers/founderFakes";
import {
  CLOCK_MS,
  FakeStatementChain,
  type StatementStores,
  bodyIn,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";

/** The shared test secret: `11` repeated 32 times. */
const SECRET_11 = "11".repeat(32);
/** A secret the readers here do not hold, unless named as the previous one. */
const SECRET_22 = "22".repeat(32);
/** The shared test time: 27 December 2026, 00:00:00 UTC. */
const NOW = 1798329600;
/** Two visitors of the website. */
const VISITOR_A = "203.0.113.9";
const VISITOR_B = "203.0.113.10";
/** Two of the website's servers, as the reverse proxy in front of the API writes them. */
const WEBSITE_1 = "198.51.100.7";
const WEBSITE_2 = "198.51.100.8";
const SALT = "5a".repeat(32);

/** `x-novi-caller` for `address`, signed with `secret` at `time`, as the website writes it. */
function signed(address: string, secret = SECRET_11, time = NOW): string {
  const signature = createHmac("sha256", Buffer.from(secret, "hex"))
    .update(`novi-caller-v1\n${time}\n${address}`)
    .digest("hex");
  return `v1;${time};${address};${signature}`;
}

/** A request through website server `website`, for `visitor` when given (signed). */
function through(website: string, visitor?: string): Record<string, string> {
  return {
    "x-forwarded-for": website,
    ...(visitor === undefined ? {} : { "x-novi-caller": signed(visitor) }),
  };
}

/** A reader that holds the test secret, on the test time. */
const signedReader = () =>
  callerAddressReader({ secrets: [toSecret(SECRET_11)], nowSec: () => NOW });

let printed: string[];
beforeEach(() => {
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Every ops line printed so far, parsed. */
const allOpsLines = (): Record<string, unknown>[] =>
  printed.flatMap((line) => {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return typeof parsed.opslog === "string" ? [parsed] : [];
    } catch {
      return [];
    }
  });

/** The ops lines for `event`, each without its `opslog` and `at` fields. */
const opsLines = (event: string) =>
  allOpsLines()
    .filter((line) => line.opslog === event)
    .map(({ opslog: _o, at: _a, ...rest }) => rest);

/** The three lines of this hop, in the order printed. */
const websiteCallerLines = () =>
  allOpsLines().filter((line) => String(line.opslog).startsWith("website_caller_"));

// ── the guard: one reader of the header ────────────────────────────────────────────────────

const SRC = join(import.meta.dirname, "..", "..", "src");
/** The one file whose code may name the header. */
const THE_READER = "api/callerAddress.ts";

/**
 * The other ways to read who is calling, each written in code as a new reader would write it: the
 * other headers by which a proxy says a caller's address, the socket's own address, Hono's reader
 * of it, and the header the website signs, which only the reader may name.
 */
const OTHER_CALLER_SOURCES: [string, string][] = [
  ["x-real-ip", 'const ip = c.req.header("x-real-ip");'],
  ["X-Real-IP, upper case", 'const ip = c.req.header("X-Real-IP");'],
  ["cf-connecting-ip", "const ip = c.req.header('CF-Connecting-IP');"],
  ["true-client-ip", "const ip = c.req.header(`True-Client-IP`);"],
  ["x-client-ip", 'const ip = c.req.header("x-client-ip");'],
  ['"forwarded"', 'const ip = c.req.header("forwarded");'],
  ["'Forwarded', in single quotes", "const ip = c.req.header('Forwarded');"],
  ["the socket's remoteAddress", "const ip = c.env.incoming.socket.remoteAddress;"],
  ["getConnInfo", "const ip = getConnInfo(c).remote.address;"],
  ["an import of getConnInfo", 'import { getConnInfo } from "@hono/node-server/conninfo";'],
  ["x-novi-caller", 'const signed = c.req.header("x-novi-caller");'],
];

/** Words near those that are not a read of a caller, and the names of them in comments. */
const NOT_CALLER_SOURCES: [string, string][] = [
  ["a quoted word that holds forwarded", 'const status = "forwarded_to_review";'],
  ["a quoted sentence that holds forwarded", "const note = 'already forwarded';"],
  ["a name that holds FORWARDED", "export const FORWARDED_FIELDS = [];"],
  [
    "a // line naming them",
    "  // x-real-ip, cf-connecting-ip, the socket's remoteAddress, getConnInfo",
  ],
  [
    "a /** */ block naming them",
    ["/**", ' * "forwarded", `x-novi-caller`, true-client-ip, x-client-ip', " */"].join("\n"),
  ],
];

/** Every `.ts` under `src/`, as its path from there and its text. */
function sources(): { rel: string; source: string }[] {
  const out: { rel: string; source: string }[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
      else if (e.name.endsWith(".ts"))
        out.push({ rel: `${prefix}${e.name}`, source: readFileSync(join(dir, e.name), "utf8") });
    }
  };
  walk(SRC, "");
  return out;
}

type ScanState = "code" | "line_comment" | "block_comment" | "'" | '"' | "`";

/**
 * A TypeScript source with its comments taken out, line by line, and the state the scan ends in.
 *
 * Strings and templates are code: the header's name is always read from one. A `//` or `/*` inside
 * a string or a template opens no comment, and a `${...}` inside a template is code again until its
 * closing brace. A quoted string ends at the end of its line at the latest, so a quote the scan
 * mistakes for one (in a regular expression) cannot carry past that line.
 */
function codeOf(source: string): { lines: string[]; end: ScanState } {
  const lines: string[] = [""];
  let state: ScanState = "code";
  /** For each `${` still open, how many `{` inside it are open. */
  const holes: number[] = [];
  const keep = (text: string) => {
    lines[lines.length - 1] += text;
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] as string;
    const next = source[i + 1];
    if (ch === "\n") {
      lines.push("");
      if (state === "line_comment" || state === "'" || state === '"') state = "code";
      continue;
    }
    if (state === "line_comment") continue;
    if (state === "block_comment") {
      if (ch === "*" && next === "/") {
        state = "code";
        i += 1;
      }
      continue;
    }
    if (state === "'" || state === '"' || state === "`") {
      keep(ch);
      if (ch === "\\" && next !== undefined && next !== "\n") {
        keep(next);
        i += 1;
      } else if (ch === state) state = "code";
      else if (state === "`" && ch === "$" && next === "{") {
        keep(next);
        i += 1;
        holes.push(0);
        state = "code";
      }
      continue;
    }
    // Code.
    if (ch === "/" && next === "/") {
      state = "line_comment";
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "block_comment";
      i += 1;
      continue;
    }
    keep(ch);
    const open = holes.length - 1;
    if (ch === "'" || ch === '"' || ch === "`") state = ch;
    else if (open >= 0 && ch === "{") holes[open] = (holes[open] ?? 0) + 1;
    else if (open >= 0 && ch === "}") {
      if (holes[open] === 0) {
        holes.pop();
        state = "`";
      } else holes[open] = (holes[open] ?? 0) - 1;
    }
  }
  return { lines, end: state };
}

/**
 * A way to read who is calling, as code names it, in any letter case: the header the reader reads
 * (`x-forwarded-for`), the other headers by which a proxy says a caller's address (`x-real-ip`,
 * `cf-connecting-ip`, `true-client-ip`, `x-client-ip`, and `forwarded` as a quoted name of its
 * own), the socket's own address (`remoteAddress`), Hono's reader of it (`getConnInfo`), and the
 * header the website signs (`x-novi-caller`), which only the reader may check.
 */
const CALLER_SOURCE_IN_CODE =
  /x-forwarded-for|x-real-ip|cf-connecting-ip|true-client-ip|x-client-ip|x-novi-caller|(['"`])forwarded\1|remoteAddress|getConnInfo/i;

/** Each code line of `files` outside the reader that names a way to read a caller, as `file:line`. */
function headerReadsOutsideTheReader(files: { rel: string; source: string }[]): string[] {
  return files
    .filter(({ rel }) => rel !== THE_READER)
    .flatMap(({ rel, source }) =>
      codeOf(source)
        .lines.map((code, index) => ({ code, line: index + 1 }))
        .filter(({ code }) => CALLER_SOURCE_IN_CODE.test(code))
        .map(({ line }) => `${rel}:${line}`),
    );
}

describe("the guard: x-forwarded-for is named in code in the reader alone", () => {
  test("no code line of src outside api/callerAddress.ts names it, in any letter case", () => {
    const files = sources();
    // If this is ever small the guard has quietly stopped guarding anything.
    expect(files.length).toBeGreaterThan(300);
    expect(headerReadsOutsideTheReader(files)).toEqual([]);
  });

  test("the scan sees the reader's own read of it, so it does see code", () => {
    const reader = sources().find(({ rel }) => rel === THE_READER);
    expect(reader).toBeDefined();
    const reads = headerReadsOutsideTheReader([
      { rel: "api/elsewhere.ts", source: reader!.source },
    ]);
    expect(reads.length).toBeGreaterThan(0);
  });

  test("every file of src ends outside a comment, a string and a template, so the scan kept step", () => {
    const offTrack = sources()
      .map(({ rel, source }) => ({ rel, end: codeOf(source).end }))
      .filter(({ end }) => end !== "code");
    expect(offTrack).toEqual([]);
  });

  test("one definition of HeaderBearing, the reader's", () => {
    const defining = sources()
      .filter(({ source }) => /^(?:export\s+)?(?:type|interface)\s+HeaderBearing\b/m.test(source))
      .map(({ rel }) => rel);
    expect(defining).toEqual([THE_READER]);
  });

  const hits = (source: string) =>
    headerReadsOutsideTheReader([{ rel: "api/routes/x.ts", source }]);

  test("a read of the header in code is a hit, naming the file and the line", () => {
    expect(
      hits(['import x from "y";', "", 'const key = c.req.header("x-forwarded-for");'].join("\n")),
    ).toEqual(["api/routes/x.ts:3"]);
  });

  test.each([
    ["upper case", 'c.req.header("X-FORWARDED-FOR")'],
    ["mixed case, single quotes", "c.req.header('X-Forwarded-For')"],
    ["in a template", "c.req.header(`x-forwarded-for`)"],
  ])("in %s, a hit", (_name, line) => {
    expect(hits(line)).toEqual(["api/routes/x.ts:1"]);
  });

  test.each([
    ["a // line", "// the caller is the last X-Forwarded-For entry"],
    ["an indented // line", "    // x-forwarded-for"],
    ["a /* */ block on one line", "/* x-forwarded-for */"],
    ["a /* */ block over lines", ["/*", " * x-forwarded-for", " */", "const a = 1;"].join("\n")],
    [
      "a /** */ block over lines",
      ["/**", " * The last `X-Forwarded-For` entry.", " */", "export const b = 2;"].join("\n"),
    ],
    ["a trailing // after code", "const a = 1; // x-forwarded-for"],
    ["a /* */ block after code", "const a = 1; /* x-forwarded-for */"],
  ])("only in %s: no hit", (_name, source) => {
    expect(hits(source)).toEqual([]);
  });

  test.each([
    ["after a trailing //", 'c.req.header("x-forwarded-for"); // read it', 1],
    ["after a /* */ block on its line", '/* note */ c.req.header("x-forwarded-for");', 1],
    [
      "after a block that closes on its line",
      ["/* one", ' two */ h("x-forwarded-for");'].join("\n"),
      2,
    ],
    ["after a string holding //", 'const u = "https://x.example/"; h("x-forwarded-for");', 1],
    ["after a string holding /*", 'const g = "a/*b"; h("x-forwarded-for");', 1],
    ["after a template holding //", 'const u = `https://${host}/`; h("x-forwarded-for");', 1],
    ["inside a template's ${}", "const v = `${h('x-forwarded-for')}`;", 1],
    [
      "after a template over lines",
      ["const t = `a", "// b`;", 'h("x-forwarded-for");'].join("\n"),
      3,
    ],
  ])("code %s: a hit", (_name, source, line) => {
    expect(hits(source)).toEqual([`api/routes/x.ts:${line}`]);
  });

  test("a line of a template is code, not a comment, even when it starts with //", () => {
    expect(hits(["const t = `", '// h("x-forwarded-for")', "`;"].join("\n"))).toEqual([
      "api/routes/x.ts:2",
    ]);
  });

  test("the reader itself is allowed", () => {
    expect(
      headerReadsOutsideTheReader([{ rel: THE_READER, source: 'c.req.header("x-forwarded-for")' }]),
    ).toEqual([]);
  });

  test.each(OTHER_CALLER_SOURCES)("another way to read a caller, %s, is a hit", (_name, line) => {
    expect(hits(["const a = 1;", line].join("\n"))).toEqual(["api/routes/x.ts:2"]);
  });

  test.each(NOT_CALLER_SOURCES)("%s: no hit", (_name, source) => {
    expect(hits(source)).toEqual([]);
  });

  test("the reader may name the header the website signs", () => {
    expect(
      headerReadsOutsideTheReader([{ rel: THE_READER, source: 'c.req.header("x-novi-caller")' }]),
    ).toEqual([]);
  });
});

/**
 * The backstop's rule, on one line of raw text, in any letter case: a header's name of
 * `CALLER_SOURCE_IN_CODE` right after a straight single quote, a straight double quote or a
 * backtick (`forwarded` only as a quoted name of its own), or `remoteAddress` or `getConnInfo`
 * anywhere, which code names without a quote.
 */
const CALLER_SOURCE_ON_A_LINE =
  /['"`](?:x-forwarded-for|x-real-ip|cf-connecting-ip|true-client-ip|x-client-ip|x-novi-caller)|(['"`])forwarded\1|remoteAddress|getConnInfo/i;

/**
 * The backstop, which does not lean on `codeOf`: each line of the RAW text of a file outside the
 * reader where the header's name, in any letter case, comes right after a straight single quote, a
 * straight double quote or a backtick, as `file:line`, unless the line is plainly a comment line
 * (trimmed, it starts with `//`, `/*` or `*`). The same for the other ways to read a caller
 * (`CALLER_SOURCE_ON_A_LINE`).
 *
 * `codeOf` does not know regular-expression literals, so a `//` or `/*` inside one would open a
 * comment there and hide the code after it. This rule keeps no state from line to line, so nothing
 * can throw it off: a read of the header names it inside a quote, whatever comes before it on its
 * line. Its price: a comment written after code on the same line must not quote the name, nor
 * name `remoteAddress` or `getConnInfo` at all.
 */
function quotedNamesOutsideTheReader(files: { rel: string; source: string }[]): string[] {
  return files
    .filter(({ rel }) => rel !== THE_READER)
    .flatMap(({ rel, source }) =>
      source
        .split("\n")
        .map((text, index) => ({ text, line: index + 1 }))
        .filter(({ text }) => !/^(?:\/\/|\/\*|\*)/.test(text.trim()))
        .filter(({ text }) => CALLER_SOURCE_ON_A_LINE.test(text))
        .map(({ line }) => `${rel}:${line}`),
    );
}

describe("the backstop: the header's name in quotes, outside the reader, only on a comment line", () => {
  test("no line of src outside api/callerAddress.ts quotes it, in any letter case, but a comment line", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(300);
    expect(quotedNamesOutsideTheReader(files)).toEqual([]);
  });

  test("the backstop sees the reader's own read of it, so it does see code", () => {
    const reader = sources().find(({ rel }) => rel === THE_READER);
    expect(reader).toBeDefined();
    const reads = quotedNamesOutsideTheReader([
      { rel: "api/elsewhere.ts", source: reader!.source },
    ]);
    expect(reads.length).toBeGreaterThan(0);
  });

  const backstopHits = (source: string) =>
    quotedNamesOutsideTheReader([{ rel: "api/routes/x.ts", source }]);

  test.each([
    [
      "a regular expression that holds //",
      'const scheme = /^https?:\\/\\//; const key = c.req.header("x-forwarded-for");',
    ],
    [
      "a regular expression that holds /*",
      "const stars = /a\\/*b/; const key = c.req.header('X-Forwarded-For');",
    ],
  ])("a read hidden after %s is caught", (_name, line) => {
    expect(backstopHits(["const a = 1;", line].join("\n"))).toEqual(["api/routes/x.ts:2"]);
  });

  test.each([
    ["a double quote", 'c.req.header("x-forwarded-for")'],
    ["a single quote, upper case", "c.req.header('X-FORWARDED-FOR')"],
    ["a backtick, mixed case", "c.req.header(`X-Forwarded-For`)"],
    ["a trailing comment after code", "const a = 1; // the `x-forwarded-for` header"],
  ])("the name right after %s is a hit", (_name, line) => {
    expect(backstopHits(line)).toEqual(["api/routes/x.ts:1"]);
  });

  test.each([
    ["a // line", "  // the `X-Forwarded-For` header"],
    ["a /* line", '/* "x-forwarded-for" */'],
    ["a * line of a block", " * The last `x-forwarded-for` entry."],
    [
      "a line that names it with no quote before it",
      "const note = 1; // the X-Forwarded-For header",
    ],
  ])("%s that names it is not a hit", (_name, line) => {
    expect(backstopHits(line)).toEqual([]);
  });

  test("the reader itself is allowed", () => {
    expect(
      quotedNamesOutsideTheReader([{ rel: THE_READER, source: 'c.req.header("x-forwarded-for")' }]),
    ).toEqual([]);
  });

  test.each(OTHER_CALLER_SOURCES)("another way to read a caller, %s, is a hit", (_name, line) => {
    expect(backstopHits(["const a = 1;", line].join("\n"))).toEqual(["api/routes/x.ts:2"]);
  });

  test.each([
    ["x-real-ip", 'const scheme = /^https?:\\/\\//; const ip = c.req.header("x-real-ip");'],
    ["remoteAddress", "const scheme = /^https?:\\/\\//; const ip = socket.remoteAddress;"],
    ["getConnInfo", "const stars = /a\\/*b/; const ip = getConnInfo(c).remote.address;"],
  ])("%s hidden after a regular expression that holds // or /* is caught", (_name, line) => {
    expect(backstopHits(["const a = 1;", line].join("\n"))).toEqual(["api/routes/x.ts:2"]);
  });

  test.each(NOT_CALLER_SOURCES)("%s: not a hit", (_name, source) => {
    expect(backstopHits(source)).toEqual([]);
  });

  test("the reader may name the header the website signs", () => {
    expect(
      quotedNamesOutsideTheReader([{ rel: THE_READER, source: 'c.req.header("x-novi-caller")' }]),
    ).toEqual([]);
  });
});

// ── founding applications ──────────────────────────────────────────────────────────────────

/** The API with the founding form and its real limiter (5 at once), and `callerAddress` if given. */
function foundingApp(callerAddress?: ReturnType<typeof signedReader>) {
  const db = openDatabase(":memory:");
  migrate(db);
  return buildApiApp({
    webOrigin: "https://www.example.test",
    jwtSecret: "s",
    founding: { db, enabled: true, take: foundingLimiter() },
    ...(callerAddress === undefined ? {} : { callerAddress }),
  } as never);
}

/** An application with the honeypot filled: it spends the caller's allowance and stores nothing. */
async function apply(app: ReturnType<typeof foundingApp>, headers: Record<string, string>) {
  const res = await app.request("/founding/applications", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ company_website: "https://spam.example" }),
  });
  return res.status;
}

describe("founding applications", () => {
  test("two signed visitors behind one website server draw from two allowances", async () => {
    const app = foundingApp(signedReader());
    for (let i = 0; i < 5; i += 1)
      expect(await apply(app, through(WEBSITE_1, VISITOR_A))).toBe(200);
    expect(await apply(app, through(WEBSITE_1, VISITOR_A))).toBe(429);
    expect(await apply(app, through(WEBSITE_1, VISITOR_B))).toBe(200);
  });

  test("one signed visitor through two website servers draws from one", async () => {
    const app = foundingApp(signedReader());
    for (let i = 0; i < 5; i += 1)
      expect(await apply(app, through(i % 2 === 0 ? WEBSITE_1 : WEBSITE_2, VISITOR_A))).toBe(200);
    expect(await apply(app, through(WEBSITE_2, VISITOR_A))).toBe(429);
  });

  test("an app built without a reader believes no header: both visitors are the website server", async () => {
    const app = foundingApp();
    for (let i = 0; i < 5; i += 1)
      expect(await apply(app, through(WEBSITE_1, VISITOR_A))).toBe(200);
    expect(await apply(app, through(WEBSITE_1, VISITOR_B))).toBe(429);
    expect(await apply(app, through(WEBSITE_2, VISITOR_B))).toBe(200);
  });
});

// ── new accounts ───────────────────────────────────────────────────────────────────────────

/** The API with its sign-in, over an empty database, and the limiter of the deployment. */
function signInApp(callerAddress?: ReturnType<typeof signedReader>) {
  const db = openDatabase(":memory:");
  migrate(db);
  return buildApiApp({
    webOrigin: "https://www.example.test",
    nonceStore: new SqliteNonceStore(db),
    siweDomain: "www.example.test",
    chainId: 5042002,
    jwtSecret: "s",
    jwtTtlSec: 3600,
    ...sessionDepsOf(db),
    newAccountLimiter: newAccountLimiter(),
    ...(callerAddress === undefined ? {} : { callerAddress }),
  } as never);
}

/** The first sign-in of a fresh wallet: a new account, one of its caller's allowance. */
async function openAccount(app: ReturnType<typeof signInApp>, headers: Record<string, string>) {
  const key = privateKeyToAccount(generatePrivateKey());
  const { nonce } = (await (await app.request("/auth/nonce")).json()) as { nonce: string };
  const message = createSiweMessage({
    address: key.address,
    chainId: 5042002,
    domain: "www.example.test",
    nonce,
    uri: "https://www.example.test",
    version: "1",
  });
  const res = await app.request("/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ message, signature: await key.signMessage({ message }) }),
  });
  return res.status;
}

describe("new accounts", () => {
  test("two signed visitors behind one website server draw from two allowances", async () => {
    const app = signInApp(signedReader());
    for (let i = 0; i < NEW_ACCOUNT_BURST; i += 1)
      expect(await openAccount(app, through(WEBSITE_1, VISITOR_A))).toBe(200);
    expect(await openAccount(app, through(WEBSITE_1, VISITOR_A))).toBe(429);
    expect(await openAccount(app, through(WEBSITE_1, VISITOR_B))).toBe(200);
  });

  test("one signed visitor through two website servers draws from one", async () => {
    const app = signInApp(signedReader());
    for (let i = 0; i < NEW_ACCOUNT_BURST; i += 1)
      expect(await openAccount(app, through(i % 2 === 0 ? WEBSITE_1 : WEBSITE_2, VISITOR_A))).toBe(
        200,
      );
    expect(await openAccount(app, through(WEBSITE_2, VISITOR_A))).toBe(429);
  });

  test("an app built without a reader believes no header: both visitors are the website server", async () => {
    const app = signInApp();
    for (let i = 0; i < NEW_ACCOUNT_BURST; i += 1)
      expect(await openAccount(app, through(WEBSITE_1, VISITOR_A))).toBe(200);
    expect(await openAccount(app, through(WEBSITE_1, VISITOR_B))).toBe(429);
    expect(await openAccount(app, through(WEBSITE_2, VISITOR_B))).toBe(200);
  });
});

// ── the founder doors ──────────────────────────────────────────────────────────────────────

type Headers = Record<string, string>;

/** Each allowance a founder's sign-up and sign-in keep per caller: how many times one caller may ask
 *  at once, and a request that asks, with its status while some is left. */
const FOUNDER_ALLOWANCES: {
  name: string;
  burst: number;
  status: number;
  asking: (h: FounderHarness) => Promise<(from: Headers) => Promise<{ status: number }>>;
}[] = [
  {
    name: "a challenge",
    burst: 10,
    status: 200,
    asking: async (h) => (from) => h.askChallenge(undefined, from),
  },
  {
    name: "a passkey nobody posted before",
    burst: NEW_ACCOUNT_BURST,
    status: 400,
    asking: async (h) => (from) =>
      h.register(passkeyFor("not one we gave"), undefined, { ip: from }),
  },
  {
    name: "the same passkey again",
    burst: 10,
    status: 503,
    asking: async (h) => {
      const passkey = passkeyFor(await h.challenge());
      h.turnkey.down();
      await h.register(passkey);
      return (from) => h.register(passkey, undefined, { ip: from });
    },
  },
  {
    name: "a first sign-in",
    burst: NEW_ACCOUNT_BURST,
    status: 200,
    asking: async (h) => (from) => h.signIn(newKey(), { ip: from }),
  },
  {
    name: "a sign-in that names an organization",
    burst: 10,
    status: 403,
    asking: async (h) => {
      const key = newKey();
      await h.signIn(key);
      return (from) => h.signIn(key, { ip: from, subOrganizationId: randomUUID() });
    },
  },
];

describe.each(FOUNDER_ALLOWANCES)("a founder's sign-up and sign-in: $name", (allowance) => {
  const { burst, status, asking } = allowance;
  let h: FounderHarness;
  afterEach(() => h.close());
  const opened = (callerAddress?: ReturnType<typeof signedReader>) => {
    h = founderHarness({
      invitationRequired: false,
      newAccountLimiter: newAccountLimiter(),
      ...(callerAddress === undefined ? {} : { callerAddress }),
    });
    return asking(h);
  };

  test("two signed visitors behind one website server draw from two allowances", async () => {
    const ask = await opened(signedReader());
    for (let i = 0; i < burst; i += 1)
      expect((await ask(through(WEBSITE_1, VISITOR_A))).status).toBe(status);
    expect((await ask(through(WEBSITE_1, VISITOR_A))).status).toBe(429);
    expect((await ask(through(WEBSITE_1, VISITOR_B))).status).toBe(status);
  });

  test("one signed visitor through two website servers draws from one", async () => {
    const ask = await opened(signedReader());
    for (let i = 0; i < burst; i += 1) {
      const from = through(i % 2 === 0 ? WEBSITE_1 : WEBSITE_2, VISITOR_A);
      expect((await ask(from)).status).toBe(status);
    }
    expect((await ask(through(WEBSITE_2, VISITOR_A))).status).toBe(429);
  });

  test("an app built without a reader believes no header: both visitors are the website server", async () => {
    const ask = await opened();
    for (let i = 0; i < burst; i += 1)
      expect((await ask(through(WEBSITE_1, VISITOR_A))).status).toBe(status);
    expect((await ask(through(WEBSITE_1, VISITOR_B))).status).toBe(429);
    expect((await ask(through(WEBSITE_2, VISITOR_B))).status).toBe(status);
  });
});

// ── the public lookups' allowance ──────────────────────────────────────────────────────────

/** The API with the public lookup, its shared budget room enough, so only the per-caller
 *  allowance (10 at once) can refuse. */
function lookupApp(callerAddress: ReturnType<typeof signedReader>) {
  return buildApiApp({
    webOrigin: "https://www.example.test",
    jwtSecret: "s",
    legalBody: {
      resolver: { resolve: async () => ({ kind: "none" }) },
      readBudget: new TokenBucket(1_000, 1_000),
      links: {
        transparency: "https://www.example.test/transparency",
        metadataBase: "https://api.example.test",
      },
      network: "testnet" as const,
    },
    callerAddress,
  } as never);
}

/** A distinct address per lookup, so no answer is replayed from the memo. */
const addr = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;
let looked = 0;
async function lookup(app: ReturnType<typeof lookupApp>, headers: Record<string, string>) {
  looked += 1;
  const res = await app.request(`/legal-bodies/${addr(looked)}`, { headers });
  return res.status;
}

describe("the public lookups' allowance", () => {
  test("two signed visitors behind one website server draw from two allowances", async () => {
    const app = lookupApp(signedReader());
    for (let i = 0; i < 10; i += 1)
      expect(await lookup(app, through(WEBSITE_1, VISITOR_A))).toBe(200);
    expect(await lookup(app, through(WEBSITE_1, VISITOR_A))).toBe(429);
    expect(await lookup(app, through(WEBSITE_1, VISITOR_B))).toBe(200);
  });

  test("one signed visitor through two website servers draws from one", async () => {
    const app = lookupApp(signedReader());
    for (let i = 0; i < 10; i += 1)
      expect(await lookup(app, through(i % 2 === 0 ? WEBSITE_1 : WEBSITE_2, VISITOR_A))).toBe(200);
    expect(await lookup(app, through(WEBSITE_2, VISITOR_A))).toBe(429);
  });
});

// ── a notice door ──────────────────────────────────────────────────────────────────────────

/** The API with the notice doors, their budget one request per caller. A request with no token
 *  is the door's 404 once the budget lets it through, and 429 when it does not. */
function noticeApp(callerAddress: ReturnType<typeof signedReader>) {
  return buildApiApp({
    webOrigin: "https://www.example.test",
    jwtSecret: "s",
    legalBodyNotices: { orders: {}, links: {}, callerBucket: bucketsByKey(1, 0) },
    callerAddress,
  } as never);
}

async function readNotice(app: ReturnType<typeof noticeApp>, headers: Record<string, string>) {
  const res = await app.request("/legal-body-notices/read", { method: "POST", headers });
  return res.status;
}

describe("a notice door", () => {
  test("two signed visitors behind one website server draw from two allowances", async () => {
    const app = noticeApp(signedReader());
    expect(await readNotice(app, through(WEBSITE_1, VISITOR_A))).toBe(404);
    expect(await readNotice(app, through(WEBSITE_1, VISITOR_A))).toBe(429);
    expect(await readNotice(app, through(WEBSITE_1, VISITOR_B))).toBe(404);
  });

  test("one signed visitor through two website servers draws from one", async () => {
    const app = noticeApp(signedReader());
    expect(await readNotice(app, through(WEBSITE_1, VISITOR_A))).toBe(404);
    expect(await readNotice(app, through(WEBSITE_2, VISITOR_A))).toBe(429);
  });
});

// ── the statement read record ──────────────────────────────────────────────────────────────

describe("the statement read record", () => {
  let s: StatementStores;
  beforeEach(() => {
    s = openStatementStores();
  });
  afterEach(() => {
    s.db.close();
  });

  /** The by-agent route over a linked body of agent 42, recording reads with the test salt. */
  function statementApp(callerAddress: ReturnType<typeof signedReader>) {
    const chain = new FakeStatementChain();
    const companyId = readyCompany(s);
    s.checks.append(passedCheck(companyId));
    chain.link(bodyIn("linked", s, companyId, { agentId: "42" }));
    return buildApiApp({
      webOrigin: "https://www.example.test",
      jwtSecret: "s",
      now: () => CLOCK_MS,
      legalBodyStatements: statementDeps(s, chain, { now: () => CLOCK_MS }),
      statementReads: { repo: new SqliteStatementReadRepository(s.db), salt: SALT },
      callerAddress,
    } as never);
  }

  /** A read of agent 42's statement, then its deferred write. */
  async function readStatement(
    app: ReturnType<typeof statementApp>,
    headers: Record<string, string>,
  ) {
    const res = await app.request("/legal-bodies/by-agent/42", { headers });
    await new Promise<void>((resolve) => setImmediate(resolve));
    return res.status;
  }

  const hashes = () =>
    (
      s.db.prepare("SELECT caller_day_hash FROM statement_reads").all() as {
        caller_day_hash: string;
      }[]
    )
      .map((row) => row.caller_day_hash)
      .sort();

  const day = utcDay(CLOCK_MS);

  test("two signed visitors on one day give two different caller hashes", async () => {
    const app = statementApp(signedReader());
    expect(await readStatement(app, through(WEBSITE_1, VISITOR_A))).toBe(200);
    expect(await readStatement(app, through(WEBSITE_1, VISITOR_B))).toBe(200);
    expect(hashes()).toEqual(
      [callerDayHash(VISITOR_A, day, SALT), callerDayHash(VISITOR_B, day, SALT)].sort(),
    );
  });

  test("one signed visitor through two website servers gives one", async () => {
    const app = statementApp(signedReader());
    expect(await readStatement(app, through(WEBSITE_1, VISITOR_A))).toBe(200);
    expect(await readStatement(app, through(WEBSITE_2, VISITOR_A))).toBe(200);
    expect(hashes()).toEqual([callerDayHash(VISITOR_A, day, SALT)]);
  });
});

// ── the three lines ────────────────────────────────────────────────────────────────────────

/** The settings every config here is loaded with; placeholders only. */
const BASE_ENV = {
  PLATFORM_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  CUSTOMER_PRIVATE_KEY: `0x${"2".repeat(64)}`,
  AUTH_JWT_SECRET: "s".repeat(16),
  ARC_TESTNET_RPC_URL: "http://localhost:8545",
};

/** A clock the test moves, in seconds. */
let clockSec: number;

/** The reader as the API's start builds it, from the config `env` loads, on the test's clock. */
function started(env: Record<string, string> = { WEBSITE_CALLER_SECRET: SECRET_11 }) {
  const cfg = loadConfig({ ...BASE_ENV, ...env });
  return websiteCallerAddress({
    secrets: cfg.websiteCaller?.secrets ?? [],
    nowSec: () => clockSec,
  });
}

/** A request that carries these headers, looked up by name in any case, as Hono does. */
function request(headers: Record<string, string>) {
  const bag = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  return { req: { header: (name: string) => bag.get(name.toLowerCase()) } };
}

/** A header the website signed with a secret the reader does not hold. */
const BAD_SIGNATURE = signed(VISITOR_A, SECRET_22);
/** A header the website signed rightly, 301 seconds before the reader's clock. */
const STALE = signed(VISITOR_A, SECRET_11, NOW - 301);
const MALFORMED = `v1;${NOW};not-an-address;${"0".repeat(64)}`;

/** The values no line may hold: every address and every header value used here, and the secrets. */
const NEVER_LOGGED = [
  VISITOR_A,
  VISITOR_B,
  WEBSITE_1,
  WEBSITE_2,
  signed(VISITOR_A),
  signed(VISITOR_B),
  BAD_SIGNATURE,
  STALE,
  MALFORMED,
  SECRET_11,
  SECRET_22,
];

/** Each line of this hop holds exactly its own fields, of the right kind, and nothing else. */
function expectOnlyTheirFields() {
  const lines = websiteCallerLines();
  for (const line of lines) {
    expect(typeof line.at).toBe("string");
    const { opslog, at: _at, ...fields } = line;
    if (opslog === "website_caller_configured") {
      expect(Object.keys(fields).sort()).toEqual(["configured", "previous"]);
      expect(typeof fields.configured).toBe("boolean");
      expect(typeof fields.previous).toBe("boolean");
    } else if (opslog === "website_caller_seen") {
      expect(fields).toEqual({});
    } else if (opslog === "website_caller_refused") {
      expect(Object.keys(fields)).toEqual(["reason"]);
      expect(["not_configured", "malformed", "stale", "bad_signature"]).toContain(fields.reason);
    } else {
      throw new Error(`a line of this hop not known here: ${String(opslog)}`);
    }
  }
  for (const line of printed)
    for (const value of NEVER_LOGGED) expect(line.includes(value), value).toBe(false);
}

describe("the lines", () => {
  beforeEach(() => {
    clockSec = NOW;
  });

  test.each([
    ["the current secret", { WEBSITE_CALLER_SECRET: SECRET_11 }, true, false],
    [
      "the current and the previous secret",
      { WEBSITE_CALLER_SECRET: SECRET_11, WEBSITE_CALLER_SECRET_PREVIOUS: SECRET_22 },
      true,
      true,
    ],
    ["no secret", {}, false, false],
  ])("at start with %s: one website_caller_configured line", (_name, env, configured, previous) => {
    started(env);
    expect(opsLines("website_caller_configured")).toEqual([{ configured, previous }]);
    expect(websiteCallerLines()).toHaveLength(1);
    expectOnlyTheirFields();
  });

  test("the first good header writes one website_caller_seen line, and the second writes none", () => {
    const read = started();
    expect(read(request(through(WEBSITE_1, VISITOR_A)))).toBe(VISITOR_A);
    expect(opsLines("website_caller_seen")).toEqual([{}]);
    expect(read(request(through(WEBSITE_1, VISITOR_B)))).toBe(VISITOR_B);
    // An hour later, a fresh header is believed and still writes no second line.
    clockSec += 3_600;
    const fresh = signed(VISITOR_A, SECRET_11, clockSec);
    expect(read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": fresh }))).toBe(VISITOR_A);
    expect(opsLines("website_caller_seen")).toEqual([{}]);
    expectOnlyTheirFields();
  });

  test("a header signed with the previous secret is seen too", () => {
    const read = started({
      WEBSITE_CALLER_SECRET: SECRET_22,
      WEBSITE_CALLER_SECRET_PREVIOUS: SECRET_11,
    });
    expect(read(request(through(WEBSITE_1, VISITOR_A)))).toBe(VISITOR_A);
    expect(opsLines("website_caller_seen")).toEqual([{}]);
  });

  test("the seen line is once per start: each reader built writes its own, once", () => {
    const first = started();
    const second = started();
    first(request(through(WEBSITE_1, VISITOR_A)));
    first(request(through(WEBSITE_1, VISITOR_B)));
    expect(opsLines("website_caller_seen")).toEqual([{}]);
    second(request(through(WEBSITE_1, VISITOR_A)));
    expect(opsLines("website_caller_seen")).toEqual([{}, {}]);
  });

  test("the seen line is once per start, not once per route", async () => {
    const callerAddress = started();
    const db = openDatabase(":memory:");
    migrate(db);
    const app = buildApiApp({
      webOrigin: "https://www.example.test",
      jwtSecret: "s",
      founding: { db, enabled: true, take: foundingLimiter() },
      legalBody: {
        resolver: { resolve: async () => ({ kind: "none" }) },
        readBudget: new TokenBucket(1_000, 1_000),
        links: {
          transparency: "https://www.example.test/transparency",
          metadataBase: "https://api.example.test",
        },
        network: "testnet" as const,
      },
      callerAddress,
    } as never);
    const lookedUp = await app.request(`/legal-bodies/${addr(9_001)}`, {
      headers: through(WEBSITE_1, VISITOR_A),
    });
    expect(lookedUp.status).toBe(200);
    const applied = await app.request("/founding/applications", {
      method: "POST",
      headers: { "content-type": "application/json", ...through(WEBSITE_1, VISITOR_B) },
      body: JSON.stringify({ company_website: "https://spam.example" }),
    });
    expect(applied.status).toBe(200);
    expect(opsLines("website_caller_seen")).toEqual([{}]);
    expectOnlyTheirFields();
  });

  test("three bad signatures within a minute write one refused line; a fourth after 60 seconds writes a second", () => {
    const read = started();
    for (const at of [NOW, NOW + 1, NOW + 59]) {
      clockSec = at;
      expect(read(request(through(WEBSITE_1, undefined)))).toBe(WEBSITE_1);
      expect(read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": BAD_SIGNATURE }))).toBe(
        WEBSITE_1,
      );
    }
    expect(opsLines("website_caller_refused")).toEqual([{ reason: "bad_signature" }]);
    clockSec = NOW + 60;
    read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": BAD_SIGNATURE }));
    expect(opsLines("website_caller_refused")).toEqual([
      { reason: "bad_signature" },
      { reason: "bad_signature" },
    ]);
    // The minute starts again from that second line.
    clockSec = NOW + 119;
    read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": BAD_SIGNATURE }));
    expect(opsLines("website_caller_refused")).toHaveLength(2);
    expect(opsLines("website_caller_seen")).toEqual([]);
    expectOnlyTheirFields();
  });

  test("each reason has its own minute: a malformed header in a bad signature's minute writes its own line", () => {
    const read = started();
    const refuse = (value: string) =>
      read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": value }));
    refuse(BAD_SIGNATURE);
    clockSec = NOW + 1;
    refuse(MALFORMED);
    refuse(STALE);
    clockSec = NOW + 2;
    refuse(BAD_SIGNATURE);
    refuse(MALFORMED);
    refuse(STALE);
    expect(opsLines("website_caller_refused")).toEqual([
      { reason: "bad_signature" },
      { reason: "malformed" },
      { reason: "stale" },
    ]);
    expectOnlyTheirFields();
  });

  test("an API with no secret says so once a minute for a header it cannot check", () => {
    const read = started({});
    expect(read(request(through(WEBSITE_1, VISITOR_A)))).toBe(WEBSITE_1);
    expect(read(request(through(WEBSITE_1, VISITOR_B)))).toBe(WEBSITE_1);
    expect(opsLines("website_caller_refused")).toEqual([{ reason: "not_configured" }]);
    expect(opsLines("website_caller_seen")).toEqual([]);
    expectOnlyTheirFields();
  });

  test("a request without x-novi-caller writes no line", () => {
    const read = started();
    expect(read(request({ "x-forwarded-for": WEBSITE_1 }))).toBe(WEBSITE_1);
    expect(read(request({}))).toBe("direct");
    expect(websiteCallerLines().map((line) => line.opslog)).toEqual(["website_caller_configured"]);
  });

  test("a clock that steps back writes a refused line at once, and the minute starts again from it", () => {
    const read = started();
    const refuse = () =>
      read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": BAD_SIGNATURE }));
    refuse();
    expect(opsLines("website_caller_refused")).toHaveLength(1);
    // The clock steps back 500 seconds: the reason is not kept quiet for those 500 and a minute.
    clockSec = NOW - 500;
    refuse();
    expect(opsLines("website_caller_refused")).toHaveLength(2);
    // One second after that line: within its minute, so none.
    clockSec = NOW - 499;
    refuse();
    expect(opsLines("website_caller_refused")).toHaveLength(2);
    // A minute after it: a line.
    clockSec = NOW - 440;
    refuse();
    expect(opsLines("website_caller_refused")).toEqual([
      { reason: "bad_signature" },
      { reason: "bad_signature" },
      { reason: "bad_signature" },
    ]);
    expectOnlyTheirFields();
  });

  test("a clock that reads NaN after a reason's line is not a step back: it writes no more", () => {
    const read = started();
    read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": BAD_SIGNATURE }));
    clockSec = Number.NaN;
    for (let i = 0; i < 3; i += 1)
      read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": BAD_SIGNATURE }));
    expect(opsLines("website_caller_refused")).toEqual([{ reason: "bad_signature" }]);
  });

  test("a clock that reads NaN writes the first refused line of a reason, and no more", () => {
    const read = started();
    clockSec = Number.NaN;
    for (let i = 0; i < 3; i += 1)
      read(request({ "x-forwarded-for": WEBSITE_1, "x-novi-caller": BAD_SIGNATURE }));
    expect(opsLines("website_caller_refused")).toEqual([{ reason: "bad_signature" }]);
  });

  test("the API's start builds the reader once, from the config's secrets and the real clock", () => {
    const main = readFileSync(join(SRC, "api", "main.ts"), "utf8");
    const built = main.indexOf("const callerAddress = websiteCallerAddress({");
    expect(built).toBeGreaterThan(-1);
    // Built once: the one call in the file.
    expect(main.split("websiteCallerAddress(").length - 1).toBe(1);
    expect(main.slice(built, built + 200)).toContain("secrets: cfg.websiteCaller?.secrets ?? []");
    expect(main.slice(built, built + 200)).toContain("nowSec: () => Math.floor(Date.now() / 1000)");
    const app = main.indexOf("const app = buildApiApp({");
    expect(built).toBeLessThan(app);
    // Handed to the app: a key of the literal `buildApiApp` is called with, which ends at `  });`.
    const literal = main.slice(app, main.indexOf("\n  });\n", app) + 1);
    expect(literal).toMatch(/\n {4}callerAddress,\n/);
  });
});
