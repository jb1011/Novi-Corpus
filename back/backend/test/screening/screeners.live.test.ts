/**
 * THE LIVE CHECK of the screeners against OpenSanctions' match API, behind a switch. It answers
 * what no offline test can:
 *  1. a listed organisation's name is a hit from the `Company` query the name screener sends, and
 *     an invented name is clear;
 *  2. a listed wallet is a hit from the lower-case `publicKey` the wallet screener sends, whether
 *     it was handed in lower case or checksummed, and a fresh wallet is clear;
 *  3. a wrong key is refused the way the clients expect: an error with its CRITICAL line, never a
 *     clear;
 * then two measurements: how often a common name holds and how many matched results come back
 * (twenty kept, twenty-one asked), and the largest answer against the client's size cap.
 *
 * GATED TWICE: `LIVE_SCREENING=1`, and `OPENSANCTIONS_API_KEY` in `back/backend/.env.screening-live`
 * (git-ignored, written by hand). Without both every test is skipped, which is what CI sees. The
 * file is read only with the switch on, into a private object: never into `process.env`, never
 * from the worktree's `.env`.
 *
 * What this file prints: counts, byte sizes, and the ops lines the clients write (an event, a
 * level, a status). Never a key, a request, a header, a name, an entry id or a caption. The
 * assertions compare plain values (a verdict, a count, an event), so a failure prints no entry.
 *
 * Cost of one run: 30 billed queries (5 in the checks, 25 in the measurements), plus three
 * requests sent with the wrong key, which the provider refuses.
 *
 * Run from back/backend:
 *   LIVE_SCREENING=1 ./node_modules/.bin/vitest run test/screening/screeners.live.test.ts
 */
import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, test } from "vitest";
import { type Secret, toSecret } from "../../src/formation/pii";
import { setOpsLineTap } from "../../src/observability/opsLog";
import {
  type MatchOutcome,
  OPENSANCTIONS_MAX_RESPONSE_BYTES,
  OpenSanctionsMatch,
} from "../../src/screening/openSanctionsMatch";
import { OpenSanctionsPersonScreener } from "../../src/screening/personScreener";
import {
  OpenSanctionsNameScreener,
  OpenSanctionsWalletScreener,
  SCREENER_RESULT_LIMIT,
  type WalletScreener,
} from "../../src/screening/screeners";

// ---------------------------------------------------------------------------------------------
// The subjects. Public list entries, taken on 4 December 2026 from public pages read without a
// key: OpenSanctions' public entity search and entity pages, and the US Treasury's published
// update of its sanctions list of 14 April 2022. No test name carries one.
// ---------------------------------------------------------------------------------------------

/** An organisation on sanctions lists: on OpenSanctions' public search a Company, sanctioned,
 *  with the US Treasury's SDN list among its sources. */
const LISTED_ORGANISATION = "Lazarus Group";

/** An Ethereum address on the US Treasury's SDN list (its update of 14 April 2022), in the
 *  checksummed form it was published in; sanctioned on OpenSanctions' public search. */
const LISTED_ADDRESS = "0x098B716B8Aaf21512996dC57EB0615e2383E2f96";

/** Twelve random letters and a company suffix: a name on no list. */
const INVENTED_NAME = `${randomLetters(12)} Holdings DAO LLC`;

/** The address of a key made for this run: on no list. Checksummed. */
const FRESH_ADDRESS = privateKeyToAccount(generatePrivateKey()).address;

/** Common first and last names, sent name only, as the daily re-check sends a Guardian's. */
const COMMON_PERSON_NAMES = [
  "John Smith",
  "Maria Garcia",
  "Mohammed Ali",
  "Wei Zhang",
  "Ahmed Hassan",
  "David Brown",
  "Jose Rodriguez",
  "James Johnson",
  "Ali Khan",
  "Li Wang",
  "Juan Martinez",
  "Michael Williams",
  "Sergey Ivanov",
  "Anna Ivanova",
  "Fatima Ahmed",
  "Robert Jones",
  "Olga Petrova",
  "Jin Kim",
  "Minh Nguyen",
  "Carlos Lopez",
] as const;

/** Generic company names, as a customer could name a company. */
const GENERIC_COMPANY_NAMES = [
  "Global Trading Company DAO LLC",
  "International Holdings DAO LLC",
  "General Services DAO LLC",
  "United Industries DAO LLC",
  "Eastern Investment Group DAO LLC",
] as const;

// ---------------------------------------------------------------------------------------------
// The settings and the gate.
// ---------------------------------------------------------------------------------------------

/** The settings' defaults (`src/config/env.ts`), which both wirings hand every client. */
const DATASET = "default";
const THRESHOLD = 0.8;

/** A fixed wrong key, written here: never derived from the real one. */
const WRONG_KEY = toSecret("osk_wrongKeyForTheLiveCheckNotARealOne0000");

/** The statuses that say a key or its credits are refused (the client's CRITICAL statuses). */
const KEY_REFUSED: readonly unknown[] = [401, 402, 403];

/** The pause between two measured queries, to stay well under any rate limit. */
const PAUSE_MS = 250;

const SWITCH = process.env.LIVE_SCREENING === "1";

/**
 * The keys, read from their own file only with the switch on, each wrapped in a `Secret` at once.
 * The file's plain values live only in this block's own object, which nothing else holds: no
 * module-level variable keeps a plain key. A key absent or blank in the file is `undefined`.
 */
const { openSanctionsKey, trmKey } = ((): { openSanctionsKey?: Secret; trmKey?: Secret } => {
  if (!SWITCH) return {};
  const fromFile: Record<string, string> = {};
  loadDotenv({
    path: fileURLToPath(new URL("../../.env.screening-live", import.meta.url)),
    processEnv: fromFile,
    quiet: true,
  });
  const secretOf = (name: string): Secret | undefined => {
    const value = (fromFile[name] ?? "").trim();
    return value === "" ? undefined : toSecret(value);
  };
  return { openSanctionsKey: secretOf("OPENSANCTIONS_API_KEY"), trmKey: secretOf("TRM_API_KEY") };
})();

const LIVE = SWITCH && openSanctionsKey !== undefined;
if (SWITCH && !LIVE)
  console.log(
    "LIVE_SCREENING=1, but back/backend/.env.screening-live holds no OPENSANCTIONS_API_KEY: every test is skipped",
  );
const run = LIVE ? describe : describe.skip;

// ---------------------------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------------------------

function randomLetters(n: number): string {
  const letters = Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz"[randomInt(26)]);
  return letters.join("").replace(/^./, (c) => c.toUpperCase());
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The screeners as production builds them: the door checks' two clients as
 * `src/screening/wiring.ts` does (twenty-one results, one error line each), and the identity
 * check's person screener as `src/identity/wiring.ts` does. `fetchImpl` is the measurements'
 * only; the checks use the clients' own fetch.
 */
function screenersWith(apiKey: Secret, fetchImpl?: typeof fetch) {
  const clientFor = (errorEvent: string) =>
    new OpenSanctionsMatch({
      apiKey,
      dataset: DATASET,
      threshold: THRESHOLD,
      limit: SCREENER_RESULT_LIMIT,
      errorEvent,
      fetch: fetchImpl,
    });
  return {
    names: new OpenSanctionsNameScreener(clientFor("name_screen_error")),
    wallets: new OpenSanctionsWalletScreener(clientFor("wallet_screen_error")),
    person: new OpenSanctionsPersonScreener({
      apiKey,
      dataset: DATASET,
      threshold: THRESHOLD,
      fetch: fetchImpl,
    }),
  };
}

/** A key from the key file. Only called inside a test, which the gate runs only with the key. */
function requireKey(key: Secret | undefined, name: string): Secret {
  if (key === undefined) throw new Error(`${name} is not in the key file`);
  return key;
}

/** The screeners with the key from the key file. Built in each test, never at collection. */
function live() {
  return screenersWith(requireKey(openSanctionsKey, "OPENSANCTIONS_API_KEY"));
}

type OpsLine = { event: string } & Readonly<Record<string, unknown>>;

/** The ops lines written while `fn` runs, as the alert forwarder gets them. */
async function opsLinesOf(fn: () => Promise<void>): Promise<OpsLine[]> {
  const lines: OpsLine[] = [];
  setOpsLineTap((event, fields) => {
    lines.push({ event, ...fields });
  });
  try {
    await fn();
  } finally {
    setOpsLineTap(undefined);
  }
  return lines;
}

/**
 * The TRM wallet screener with `apiKey`. The TRM adapter is not built yet (Task 11): Task 11
 * builds it here and turns the two TRM tests on when `trmKey` (`TRM_API_KEY` in the same key file,
 * already a `Secret`) is present.
 */
function trmWalletScreener(_apiKey: Secret): WalletScreener {
  throw new Error("the TRM adapter is not built yet");
}

/** What the measurements keep of one answer: its size in bytes, and its matched results. */
interface Answer {
  bytes: number;
  /** Results with `match: true`; null when the answer could not be counted. */
  matched: number | null;
}

/** Statuses whose response carries no body. */
const NULL_BODY_STATUSES: readonly number[] = [101, 204, 205, 304];

/**
 * A fetch for the measurements: the request goes out unchanged and unread, and the client gets
 * the same bytes, status and headers back. Of the answer it keeps two numbers, its size and its
 * matched results, and nothing else.
 */
function measuringFetch(answers: Answer[]): typeof fetch {
  return async (input, init) => {
    const res = await fetch(input, init);
    const bytes = new Uint8Array(await res.arrayBuffer());
    answers.push({ bytes: bytes.byteLength, matched: matchedCount(bytes) });
    return new Response(NULL_BODY_STATUSES.includes(res.status) ? null : bytes, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
}

/** How many results of the answer say `match: true`; null when it is not the documented shape. */
function matchedCount(bytes: Uint8Array): number | null {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  const responses = isObject(json) && isObject(json.responses) ? json.responses : undefined;
  if (responses === undefined) return null;
  let matched = 0;
  for (const response of Object.values(responses)) {
    if (!isObject(response) || !Array.isArray(response.results)) return null;
    matched += response.results.filter((r) => isObject(r) && r.match === true).length;
  }
  return matched;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * One measurement group: each name screened once, in turn. Logs one line of counts: the queries
 * sent, the hits, the hits with six or more matched results, and the hits with as many as were
 * asked for (twenty-one: more may exist). Returns the number of queries that got no verdict.
 */
async function measureGroup(
  group: string,
  names: readonly string[],
  screen: (name: string) => Promise<MatchOutcome>,
  answers: Answer[],
): Promise<number> {
  let hits = 0;
  let atLeast6 = 0;
  let atCap = 0;
  let unanswered = 0;
  for (const name of names) {
    const before = answers.length;
    const outcome = await screen(name);
    if (outcome.verdict === "error") unanswered += 1;
    if (outcome.verdict === "hit") {
      hits += 1;
      // The matched results the provider sent; the entries kept if its answer could not be counted.
      const counted = answers.length > before ? answers[answers.length - 1]?.matched : null;
      const matched = counted ?? outcome.matches.length;
      if (matched >= 6) atLeast6 += 1;
      if (matched >= SCREENER_RESULT_LIMIT) atCap += 1;
    }
    await pause(PAUSE_MS);
  }
  console.log(JSON.stringify({ group, sent: names.length, hits, atLeast6, atCap }));
  return unanswered;
}

// ---------------------------------------------------------------------------------------------
// The checks.
// ---------------------------------------------------------------------------------------------

run("the screeners against the live providers", () => {
  test("a listed organisation's name is a hit with at least one entry id", async () => {
    const outcome = await live().names.screenName({ schema: "Company", name: LISTED_ORGANISATION });
    expect(outcome.verdict).toBe("hit");
    expect(outcome.matches.length).toBeGreaterThanOrEqual(1);
    expect(outcome.matches.every((m) => typeof m.id === "string" && m.id.length > 0)).toBe(true);
  });

  test("an invented name is clear", async () => {
    const outcome = await live().names.screenName({ schema: "Company", name: INVENTED_NAME });
    expect(outcome.verdict).toBe("clear");
    expect(outcome.matches.length).toBe(0);
    expect(outcome.partial).toBe(false);
  });

  test("a listed address is a hit through the match API, in lower case and in its checksummed form", async () => {
    // The constant is the checksummed form, so the second call hands the screener mixed case.
    expect(getAddress(LISTED_ADDRESS)).toBe(LISTED_ADDRESS);
    const { wallets } = live();
    for (const handed of [LISTED_ADDRESS.toLowerCase(), LISTED_ADDRESS]) {
      const outcome = await wallets.screenWallet(handed);
      expect(outcome.verdict).toBe("hit");
      expect(outcome.matches.length).toBeGreaterThanOrEqual(1);
    }
  });

  test("a fresh address is clear through the match API", async () => {
    const outcome = await live().wallets.screenWallet(FRESH_ADDRESS);
    expect(outcome.verdict).toBe("clear");
    expect(outcome.matches.length).toBe(0);
    expect(outcome.partial).toBe(false);
  });

  // The TRM adapter is not built yet (Task 11): skipped until it is.
  test.skip("a listed address is a hit and a fresh one is clear through TRM", async () => {
    const wallets = trmWalletScreener(requireKey(trmKey, "TRM_API_KEY"));
    expect((await wallets.screenWallet(LISTED_ADDRESS)).verdict).toBe("hit");
    expect((await wallets.screenWallet(FRESH_ADDRESS)).verdict).toBe("clear");
  });

  test("a wrong key is an error with its CRITICAL line through each OpenSanctions client, never a clear", async () => {
    const wrong = screenersWith(WRONG_KEY);
    const outcomes: MatchOutcome[] = [];
    let person: string | undefined;
    const lines = await opsLinesOf(async () => {
      outcomes.push(await wrong.names.screenName({ schema: "Company", name: INVENTED_NAME }));
      outcomes.push(await wrong.wallets.screenWallet(FRESH_ADDRESS));
      person = await wrong.person.screenPerson({ name: INVENTED_NAME, birthDate: null });
    });
    for (const outcome of outcomes) {
      expect(outcome.verdict).toBe("error");
      expect(outcome.matches.length).toBe(0);
      expect(outcome.partial).toBe(false);
    }
    expect(person).toBe("error");
    expect(lines.map((l) => l.event)).toEqual([
      "name_screen_error",
      "wallet_screen_error",
      "person_screen_error",
    ]);
    for (const line of lines) {
      expect(line.level).toBe("error");
      expect(line.severity).toBe("CRITICAL");
      expect(KEY_REFUSED).toContain(line.status);
    }
  });

  // The TRM adapter is not built yet (Task 11): skipped until it is.
  test.skip("a wrong key is an error with its CRITICAL line through TRM, never a clear", async () => {
    let outcome: MatchOutcome | undefined;
    const lines = await opsLinesOf(async () => {
      outcome = await trmWalletScreener(WRONG_KEY).screenWallet(FRESH_ADDRESS);
    });
    expect(outcome?.verdict).toBe("error");
    expect(outcome?.matches.length).toBe(0);
    expect(lines.length).toBe(1);
    expect(lines[0]?.severity).toBe("CRITICAL");
  });
});

// ---------------------------------------------------------------------------------------------
// The measurements. Counts only; nothing is asserted of them but that every query answered.
// ---------------------------------------------------------------------------------------------

run("two measurements, counts only", () => {
  /** Every answer the measurements got, in order: the third test reads the first two's. */
  const answers: Answer[] = [];
  const measured = () =>
    screenersWith(requireKey(openSanctionsKey, "OPENSANCTIONS_API_KEY"), measuringFetch(answers));

  test("common person names, name only, as the re-check sends them: every query answers", async () => {
    const { names } = measured();
    const unanswered = await measureGroup(
      "person_names",
      COMMON_PERSON_NAMES,
      (name) => names.screenName({ schema: "Person", name }),
      answers,
    );
    expect(unanswered).toBe(0);
  }, 300_000);

  test("generic company names: every query answers", async () => {
    const { names } = measured();
    const unanswered = await measureGroup(
      "company_names",
      GENERIC_COMPANY_NAMES,
      (name) => names.screenName({ schema: "Company", name }),
      answers,
    );
    expect(unanswered).toBe(0);
  }, 120_000);

  test("the largest answer, against the client's size cap", () => {
    // Read from the two tests above: run the whole file, not this test alone.
    expect(answers.length).toBeGreaterThan(0);
    const largestBodyBytes = Math.max(...answers.map((a) => a.bytes));
    console.log(JSON.stringify({ largestBodyBytes, capBytes: OPENSANCTIONS_MAX_RESPONSE_BYTES }));
  });
});
