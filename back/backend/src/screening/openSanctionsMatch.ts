import type { Secret } from "../formation/pii";
import { opsLog } from "../observability/opsLog";
import {
  type ListEntry,
  MAX_ENTRIES,
  MAX_ENTRY_ID_CODE_POINTS,
} from "../persistence/screeningRepository";
import { withDeadline } from "../util/deadline";
import { readCappedText } from "../util/readStreamCapped";

/**
 * THE ONE CLIENT for OpenSanctions' match API. The person screen, the name screener and the wallet
 * screener each hold one, built with their own error event; the request, the deadline, the cap
 * and the error rules are this file's alone.
 *
 * The request is pinned, and the person screen's tests pin it byte for byte:
 *
 * - `POST https://api.opensanctions.org/match/<dataset>?algorithm=logic-v2&threshold=<t>&limit=<n>`
 *   with `Authorization: ApiKey <key>` and `Content-Type: application/json`, and no other header.
 *   `n`, the number of results asked for, is set by whoever builds the client: five for the
 *   person screen, which keeps the verdict only; `MAX_ENTRIES` plus one (twenty-one) for the name
 *   and wallet screeners, one more than a hit keeps, so that one match more is seen.
 * - One query, `q`: `{ schema, properties }`, the properties as the caller gave them.
 * - One deadline (10 s by default) covers the request and the body read and aborts both; the body
 *   is read under a size cap; a redirect is never followed (the key would ride along).
 *
 * The answer is an outcome, never a throw:
 *
 * - `"hit"`: at least one result of query `q` says `match: true` (the API sets it when the score
 *   is at or above the threshold), even beside a result that cannot be read. Its `matches` are
 *   those results' ids and scores, the highest scores first, at most `MAX_ENTRIES` (twenty). A
 *   hit is a review for the caller, never a refusal here.
 * - A hit is `partial` when it could not pass on every matched result: a matched result without
 *   a usable id or score (left out), a result beside it that cannot be read, or more than
 *   `MAX_ENTRIES` matched (the highest kept; seen only by a client that asks for more results
 *   than that, as the name and wallet screeners' clients do). Its readable entries are still
 *   passed on, for the operator; the flag tells the screenings table never to carry such a hit
 *   as already cleared.
 * - `"clear"`: every result says `match: false`, or there is none. No entries, not partial.
 * - `"error"`: no verdict reached us. A non-2xx, a timeout, a torn connection, a body that cannot
 *   be read, a query whose own `status` is not 200, a result whose `match` is not a boolean (and
 *   no readable match beside it), or a query this client will not send (see `PROPERTY_RULES`).
 *   The caller waits and retries; an error is never read as clear. No entries, not partial.
 *
 * Each error writes ONE ops line under the client's `errorEvent`, `{ status }`, with the HTTP
 * status or a short reason word: CRITICAL on a 401, a 402 or a 403 (the key refused, or its
 * credits spent: nothing is screened until a person acts), a warning otherwise. Never the query,
 * the name, the address, the key or the body: an error body can quote what was sent. Nothing of
 * the answer is kept here beyond the entries returned.
 */

export const OPENSANCTIONS_MATCH_URL = "https://api.opensanctions.org/match";

/** The per-call deadline: the fetch and the body read together. */
export const OPENSANCTIONS_TIMEOUT_MS = 10_000;

export type ScreenVerdict = "clear" | "hit" | "error";

/** One query: the provider's schema and its properties, each a list of values. */
export interface MatchQuery {
  schema: "Person" | "Company" | "CryptoWallet";
  properties: Record<string, string[]>;
}

/**
 * The verdict, and for a hit the list entries it matched (empty otherwise). `partial`: a hit whose
 * `matches` are not all of what the provider matched; false on a clear and on an error.
 */
export interface MatchOutcome {
  verdict: ScreenVerdict;
  matches: readonly ListEntry[];
  partial: boolean;
}

/** The matching algorithm, pinned. */
const ALGORITHM = "logic-v2";

/**
 * The answer's size cap. Twenty-one results with their properties, what the name and wallet
 * screeners ask for, are expected to stay under it; it stops a runaway answer. An answer over it
 * is `unreadable`: an error, never clear. Exported for the live check, which measures the largest
 * answer against it.
 */
export const OPENSANCTIONS_MAX_RESPONSE_BYTES = 1024 * 1024;

/** The statuses that refuse the key or its credits: an outage no retry ends. */
const KEY_REFUSED: readonly number[] = [401, 402, 403];

/** The one query's id in the request and in the answer. */
const QUERY_ID = "q";

/** The dataset is a path segment of the request (the setting's own rule, kept here as well). */
const DATASET = /^[a-z0-9_-]+$/;
const ERROR_EVENT = /^[a-z][a-z0-9_]*$/;
const SCHEMAS: readonly string[] = ["Person", "Company", "CryptoWallet"];

/**
 * The properties this client sends, and the shape each value must have. Any other property is
 * refused: a property the API does not know could be dropped and the query come back clear. A
 * blank name would search for nothing and come back clear as well.
 */
const PROPERTY_RULES: ReadonlyMap<string, (v: string) => boolean> = new Map([
  ["name", (v: string) => v.trim() !== ""],
  ["birthDate", (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v)],
  ["publicKey", (v: string) => /^0x[0-9a-f]{40}$/.test(v)],
]);

/** Why no verdict came back: the HTTP status, or a short reason word. Never a value of the query. */
type Failure =
  | number
  | "timeout"
  | "unreachable"
  | "unreadable"
  | "invalid_query"
  | `query_${number}`;

class MatchFailed extends Error {
  constructor(readonly status: Failure) {
    super(`match failed: ${status}`);
    this.name = "MatchFailed";
  }
}

export class OpenSanctionsMatch {
  /** What the verdict was reached against: `<dataset>/<algorithm>/<threshold>`. */
  readonly scope: string;
  /** The number of results asked for. */
  readonly limit: number;
  readonly #apiKey: Secret;
  readonly #url: string;
  readonly #errorEvent: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(opts: {
    apiKey: Secret;
    dataset: string;
    threshold: number;
    /** The number of results to ask for: a whole number of at least 1. */
    limit: number;
    errorEvent: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
  }) {
    if (typeof opts.dataset !== "string" || !DATASET.test(opts.dataset))
      throw new Error("OpenSanctionsMatch: the dataset must be a plain dataset name");
    if (!Number.isFinite(opts.threshold) || opts.threshold <= 0 || opts.threshold > 1)
      throw new Error("OpenSanctionsMatch: the threshold must be above 0 and at most 1");
    if (!Number.isSafeInteger(opts.limit) || opts.limit < 1)
      throw new Error("OpenSanctionsMatch: the limit must be a whole number of at least 1");
    if (typeof opts.errorEvent !== "string" || !ERROR_EVENT.test(opts.errorEvent))
      throw new Error("OpenSanctionsMatch: the error event must be a snake_case event name");
    this.#apiKey = opts.apiKey;
    this.#errorEvent = opts.errorEvent;
    this.#fetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = opts.timeoutMs ?? OPENSANCTIONS_TIMEOUT_MS;
    if (!Number.isFinite(this.#timeoutMs) || this.#timeoutMs <= 0)
      throw new Error("OpenSanctionsMatch: timeoutMs must be a positive number");
    const threshold = String(opts.threshold);
    const query = new URLSearchParams([
      ["algorithm", ALGORITHM],
      ["threshold", threshold],
      ["limit", String(opts.limit)],
    ]);
    this.#url = `${OPENSANCTIONS_MATCH_URL}/${opts.dataset}?${query.toString()}`;
    this.scope = `${opts.dataset}/${ALGORITHM}/${threshold}`;
    this.limit = opts.limit;
  }

  /** One query, one outcome. Never throws. */
  async match(q: MatchQuery): Promise<MatchOutcome> {
    try {
      return outcomeOf(await this.#roundTrip(q));
    } catch (e) {
      // Only the status leaves: an exception's message here can quote the body or the query.
      const status: Failure = e instanceof MatchFailed ? e.status : "unreadable";
      if (typeof status === "number" && KEY_REFUSED.includes(status))
        opsLog(this.#errorEvent, { level: "error", severity: "CRITICAL", status });
      else opsLog(this.#errorEvent, { level: "warn", status });
      return { verdict: "error", matches: [], partial: false };
    }
  }

  /** One round trip: the query check, the headers, the deadline, the size cap, the status. */
  async #roundTrip(q: MatchQuery): Promise<unknown> {
    if (!sendable(q)) throw new MatchFailed("invalid_query");

    const body = JSON.stringify({
      queries: { [QUERY_ID]: { schema: q.schema, properties: q.properties } },
    });
    const headers = {
      // The key leaves its `Secret` wrapper here, at the wire, and nowhere else in this module.
      Authorization: `ApiKey ${this.#apiKey.reveal()}`,
      "Content-Type": "application/json",
    };

    return withDeadline(
      this.#timeoutMs,
      async (signal): Promise<unknown> => {
        let res: Response;
        try {
          res = await this.#fetch(this.#url, {
            method: "POST",
            headers,
            body,
            signal,
            redirect: "error",
          });
        } catch {
          // The cause is not kept: a transport error's message can quote the request.
          throw new MatchFailed("unreachable");
        }
        if (res.status < 200 || res.status >= 300) {
          // The body is not needed: drop it, which frees the socket.
          await res.body?.cancel().catch(() => undefined);
          throw new MatchFailed(res.status);
        }
        let text: string;
        try {
          text = await readCappedText(
            {
              body: res.body,
              contentLength: res.headers.get("content-length"),
              readAll: async () => Buffer.from(await res.text(), "utf8"),
            },
            OPENSANCTIONS_MAX_RESPONSE_BYTES,
            {
              declared: () => new MatchFailed("unreadable"),
              streamed: () => new MatchFailed("unreadable"),
            },
            signal,
          );
        } catch {
          throw new MatchFailed("unreadable");
        }
        try {
          return JSON.parse(text) as unknown;
        } catch {
          // The JSON error is not kept: its message quotes the text it failed on.
          throw new MatchFailed("unreadable");
        }
      },
      () => new MatchFailed("timeout"),
    );
  }
}

/** A known schema, at least one known property, each a non-empty list of well-shaped strings. */
function sendable(q: MatchQuery): boolean {
  if (!isObject(q) || !SCHEMAS.includes(q.schema as string) || !isObject(q.properties))
    return false;
  const entries = Object.entries(q.properties);
  return (
    entries.length > 0 &&
    entries.every(([key, values]) => {
      const rule = PROPERTY_RULES.get(key);
      return (
        rule !== undefined &&
        Array.isArray(values) &&
        values.length > 0 &&
        values.every((v) => typeof v === "string" && rule(v))
      );
    })
  );
}

/**
 * The answer's outcome for query `q`. Anything that is not the documented shape is unreadable:
 * the client fails closed, so a shape it cannot read is never clear (only a readable match beside
 * it turns it into a hit).
 */
function outcomeOf(json: unknown): MatchOutcome {
  const responses = isObject(json) ? json.responses : undefined;
  const response = isObject(responses) ? responses[QUERY_ID] : undefined;
  if (!isObject(response)) throw new MatchFailed("unreadable");
  if (response.status !== 200) {
    const s = response.status;
    throw new MatchFailed(Number.isSafeInteger(s) ? `query_${s as number}` : "unreadable");
  }
  const results = response.results;
  if (!Array.isArray(results)) throw new MatchFailed("unreadable");
  // A readable match wins over an unreadable sibling: a hit reaches an operator's review, while an
  // error would make the caller retry for as long as the provider sends that shape.
  const matched = results.filter(
    (r): r is Record<string, unknown> => isObject(r) && r.match === true,
  );
  const unreadable = results.some((r) => !isObject(r) || typeof r.match !== "boolean");
  if (matched.length > 0) {
    const usable = usableEntries(matched);
    return {
      verdict: "hit",
      matches: usable.slice(0, MAX_ENTRIES),
      // Anything matched or unread that the entries do not show: an entry nobody has seen may be
      // among it, so the hit must reach an operator even if every entry kept was cleared before.
      partial: unreadable || usable.length < matched.length || usable.length > MAX_ENTRIES,
    };
  }
  if (unreadable) throw new MatchFailed("unreadable");
  return { verdict: "clear", matches: [], partial: false };
}

/**
 * The id and the score of each matched result, nothing else the provider said, the highest
 * scores first (the provider's order is not relied on), and only those the screenings table
 * accepts: an id of 1 to 200 characters, a finite score. A result without them is left out.
 */
function usableEntries(matched: readonly Record<string, unknown>[]): ListEntry[] {
  const entries: ListEntry[] = [];
  for (const r of matched) {
    const { id, score } = r;
    if (typeof id !== "string" || id.length === 0 || [...id].length > MAX_ENTRY_ID_CODE_POINTS)
      continue;
    if (typeof score !== "number" || !Number.isFinite(score)) continue;
    entries.push({ id, score });
  }
  return entries.sort((a, b) => b.score - a.score);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
