import type { Config } from "../config/env";
import type { FetchLike } from "../monitor/alerts";
import { type OpsLineTap, opsLog, setOpsLineTap } from "./opsLog";

/**
 * THE API'S CRITICAL LINES TO THE ALERT CHANNEL. The monitor process posts its own alerts to
 * `ALERT_WEBHOOK_URL`; the API's CRITICAL ops lines (the identity check, the person search, the
 * scheduler's `job_failed`, the email system, formation) went to the journal only. A forwarder,
 * registered on the process's `opsLog` tap at boot, posts them to the same channel, in the
 * monitor's shape, so one channel reads both.
 *
 * - **Which lines:** those whose fields hold `severity: "CRITICAL"`, written by this process. The
 *   operator's CLI and the monitor are other processes and register no tap.
 * - **Which fields leave:** a closed list (`FORWARDED_FIELDS`), and `name` on the scheduler's
 *   `job_failed` and `job_skipped` only. A value leaves only when it is a finite number, a boolean,
 *   or a short token of letters, digits and `_ . : -` that is not a wallet address. Never an error,
 *   a message, a reason, a tenant, a subject reference: the journal stays the record, the channel
 *   shows ids and codes.
 * - **Once, then at most once an hour per key** (the rule, the kept strings and a screening id):
 *   the next post carries `repeats`, the count held back. In memory: a restart forgets it.
 * - **Bounded:** one post at a time, at least `MIN_GAP_MS` apart, at most `MAX_QUEUE` waiting; the
 *   rest are counted and said in one `alerts_not_posted` post.
 * - **Never on the caller's path:** the tap only queues. A post has `POST_TIMEOUT_MS`; one that
 *   fails (no answer, a 429, a 5xx) is tried once more `RETRY_AFTER_MS` later, then dropped with
 *   one `alert_post_failed` warning (journal only); any other refusal is dropped at once. A dropped
 *   alert does not count as posted: the key posts at its next occurrence.
 *
 * Not covered: an API that is down or crash-looping posts nothing.
 */

export const FORWARDED_FIELDS = [
  "sessionId",
  "emailId",
  "kind",
  "op",
  "status",
  "code",
  "field",
  "consecutive",
  "consecutiveSkips",
  "attempts",
  "hours",
  "ageHours",
  "screeningId",
  "moment",
  "count",
  "nameCount",
  "walletCount",
  "unreadCount",
  "unreadWallets",
  "unreadAccounts",
  "lagBlocks",
] as const;
/** The lines whose `name` is the job's name, and so may leave. */
const NAMED_JOB_LINES: ReadonlySet<string> = new Set(["job_failed", "job_skipped"]);
/**
 * The subjects that shape the key without ever leaving: a second company, payment, entity or legal
 * body is its own alert inside the hour, while the channel still shows ids and codes only. Held in
 * memory, never posted, never logged. A legal body's public id is not public while it is a draft:
 * a Guardian's report from a notice's link (`grant_notice_disputed`) carries it, so a second legal
 * body's report is posted, not counted under the first's, and the id itself never leaves. A
 * Guardian's declaration of where they live (`declarationId`, the residence door's two lines) is
 * its own alert the same way: a second Guardian's held answer or home in a blocked country inside
 * the hour is posted, not counted under the first's. A party a filing is written for (`partyId`,
 * the party doors' line of an address not served) is its own alert too: a second Guardian's
 * address in a place not served inside the hour is posted, not counted under the first's. So is a
 * founder's account at the Face ID provider (`subOrganizationId`), and only once that provider has
 * said it is one of ours: an id somebody only typed is `claimedOrganizationId` and shapes nothing,
 * since a stranger with a new one each time would fill the queue and hide every other alert. A
 * company's guardian account (`guardianAccountId`) is its own alert too: a second one that is not as
 * planned, or that does not land, inside the hour is posted, not counted under the first's. Only a
 * line that speaks of that one account carries it by this name: where the day's cap or the fee stops
 * every account alike, the one that met it is `waitingAccountId` and shapes nothing.
 */
const KEY_ONLY_FIELDS = [
  "companyId",
  "paymentId",
  "entityKey",
  "publicId",
  "declarationId",
  "partyId",
  "subOrganizationId",
  "guardianAccountId",
] as const;
/**
 * The forwarded ids that shape the key although they are numbers: each hit of the door checks is
 * its own alert inside the hour. A count never shapes it.
 */
const KEYING_NUMBERS: ReadonlySet<string> = new Set(["screeningId"]);

export const REPEAT_AFTER_MS = 60 * 60 * 1000;
export const MIN_GAP_MS = 2_000;
export const MAX_QUEUE = 50;
export const POST_TIMEOUT_MS = 5_000;
export const RETRY_AFTER_MS = 30_000;
/** How many keys are remembered; the oldest is forgotten past it. */
const MAX_KEYS = 500;
const MAX_CONTENT = 500;

/** A short token we wrote: an id, a code, a state. Never free text. */
const TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;
const WALLET = /^0x[0-9a-fA-F]{40}$/;

export interface AlertOfLine {
  rule: string;
  /** The dedup key: the rule, the kept strings and the keying ids, never the counts. */
  key: string;
  detail: Record<string, string | number | boolean>;
}

function kept(v: unknown): string | number | boolean | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "string" && TOKEN.test(v) && !WALLET.test(v)) return v;
  return undefined;
}

/** The alert a line makes, or undefined unless it is CRITICAL. Pure. */
export function alertOf(
  event: string,
  fields: Readonly<Record<string, unknown>>,
): AlertOfLine | undefined {
  if (fields.severity !== "CRITICAL") return undefined;
  const detail: Record<string, string | number | boolean> = {};
  const names = NAMED_JOB_LINES.has(event) ? ["name", ...FORWARDED_FIELDS] : FORWARDED_FIELDS;
  for (const name of names) {
    const v = kept(fields[name]);
    if (v !== undefined) detail[name] = v;
  }
  const strings = Object.entries(detail)
    .filter(([k, v]) => typeof v === "string" || KEYING_NUMBERS.has(k))
    .map(([k, v]) => `${k}=${v}`);
  for (const name of KEY_ONLY_FIELDS) {
    const v = fields[name];
    if (typeof v === "string" || typeof v === "number") strings.push(`${name}=${v}`);
  }
  return { rule: event, key: [event, ...strings.sort()].join("|"), detail };
}

export interface CriticalAlertsDeps {
  webhookUrl: string;
  /** "api testnet" or "api mainnet": the alert's subject. */
  source: string;
  fetchImpl?: FetchLike;
  now?: () => number;
  /** A wait that never holds the process open (the gap between posts, the retry's wait). Tests
   *  pass one that moves their clock. */
  sleep?: (ms: number) => Promise<void>;
  /** The post's time limit: resolves when a post has waited `ms`. Real time by default. */
  deadline?: (ms: number) => Promise<void>;
}

export interface CriticalAlerts {
  tap: OpsLineTap;
  /** Settles when nothing is queued or in flight. */
  idle(): Promise<void>;
}

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

interface Queued {
  rule: string;
  key: string | undefined;
  detail: Record<string, string | number | boolean>;
}

export function buildCriticalAlerts(deps: CriticalAlertsDeps): CriticalAlerts {
  const doFetch = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const deadline = deps.deadline ?? realSleep;
  /** Per key: when it was last put on the queue, and what has been held back since. */
  const keys = new Map<string, { since: number; held: number; pending: boolean }>();
  const queue: Queued[] = [];
  let inFlight = 0;
  let notPosted = 0;
  let lastPostAt: number | undefined;
  let running: Promise<void> | undefined;

  const remember = (key: string, entry: { since: number; held: number; pending: boolean }) => {
    keys.delete(key);
    keys.set(key, entry);
    if (keys.size > MAX_KEYS) keys.delete(keys.keys().next().value as string);
  };

  const content = (q: Queued) => {
    const parts = Object.entries(q.detail).map(([k, v]) => `${k}=${v}`);
    return `[CRITICAL] ${deps.source}: ${[q.rule, ...parts].join(" ")}`.slice(0, MAX_CONTENT);
  };

  /** One post: "ok", a failure worth one more try, or a refusal. Never throws. */
  async function postOnce(
    q: Queued,
  ): Promise<{ result: "ok" | "retry" | "drop"; status: number | null }> {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = deadline(POST_TIMEOUT_MS).then(() => {
      timedOut = true;
      controller.abort();
    });
    const text = content(q);
    try {
      const res = await Promise.race([
        doFetch(deps.webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            severity: "CRITICAL",
            rule: q.rule,
            subject: deps.source,
            detail: q.detail,
            ts: new Date(now()).toISOString(),
            content: text,
            text,
          }),
          signal: controller.signal,
        }),
        timeout.then(() => undefined),
      ]);
      if (res === undefined || timedOut) return { result: "retry", status: null };
      if (res.ok) return { result: "ok", status: res.status };
      return {
        result: res.status === 429 || res.status >= 500 ? "retry" : "drop",
        status: res.status,
      };
    } catch {
      return { result: "retry", status: null };
    }
  }

  async function post(q: Queued): Promise<void> {
    if (lastPostAt !== undefined) {
      const wait = lastPostAt + MIN_GAP_MS - now();
      if (wait > 0) await sleep(wait);
    }
    let outcome = await postOnce(q);
    lastPostAt = now();
    if (outcome.result === "retry") {
      await sleep(RETRY_AFTER_MS);
      outcome = await postOnce(q);
      lastPostAt = now();
    }
    const entry = q.key === undefined ? undefined : keys.get(q.key);
    if (outcome.result === "ok") {
      if (entry !== undefined) entry.pending = false;
      return;
    }
    // Not posted: the key posts at its next occurrence, with what it held back.
    if (entry !== undefined) {
      entry.pending = false;
      entry.since = Number.NEGATIVE_INFINITY;
    }
    opsLog("alert_post_failed", { level: "warn", rule: q.rule, status: outcome.status });
  }

  /** Runs until the queue is empty, and says it has stopped in the same turn as it finds it empty,
   *  so an alert queued an instant later starts a new drain instead of waiting on this one. */
  async function drain(): Promise<void> {
    for (;;) {
      const next = queue.shift();
      if (next === undefined) {
        if (notPosted === 0) {
          running = undefined;
          return;
        }
        const count = notPosted;
        notPosted = 0;
        queue.push({ rule: "alerts_not_posted", key: undefined, detail: { count } });
        continue;
      }
      inFlight += 1;
      try {
        await post(next);
      } finally {
        inFlight -= 1;
      }
    }
  }

  const tap: OpsLineTap = (event, fields) => {
    const alert = alertOf(event, fields);
    if (alert === undefined) return;
    const at = now();
    const entry = keys.get(alert.key);
    if (entry !== undefined && (entry.pending || at - entry.since < REPEAT_AFTER_MS)) {
      entry.held += 1;
      return;
    }
    if (queue.length + inFlight >= MAX_QUEUE) {
      notPosted += 1;
      return;
    }
    const held = entry?.held ?? 0;
    remember(alert.key, { since: at, held: 0, pending: true });
    queue.push({
      rule: alert.rule,
      key: alert.key,
      detail: held > 0 ? { ...alert.detail, repeats: held } : alert.detail,
    });
    if (running === undefined)
      running = drain().catch(() => {
        // `post` never throws; should a broken dependency throw all the same, the queue starts
        // over at the next alert rather than rejecting with no one to hear it.
        queue.length = 0;
        inFlight = 0;
        running = undefined;
        opsLog("alert_post_failed", { level: "warn", rule: "forwarder", status: null });
      });
  };

  return {
    tap,
    idle: async () => {
      while (running !== undefined) await running;
    },
  };
}

/**
 * At boot: the process's tap is the forwarder where `ALERT_WEBHOOK_URL` is set and
 * `ALERT_API_CRITICAL` is not false; none otherwise. Answers what the boot line says.
 */
export function startCriticalAlerts(
  cfg: Pick<Config, "alertWebhookUrl" | "alertApiCritical" | "arcNetwork">,
): "on" | "off" {
  if (!cfg.alertWebhookUrl || cfg.alertApiCritical === false) {
    setOpsLineTap(undefined);
    return "off";
  }
  const source = `api ${cfg.arcNetwork === "mainnet" ? "mainnet" : "testnet"}`;
  setOpsLineTap(buildCriticalAlerts({ webhookUrl: cfg.alertWebhookUrl, source }).tap);
  return "on";
}
