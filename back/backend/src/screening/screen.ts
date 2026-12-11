import { AsyncLocalStorage } from "node:async_hooks";
import { ApiError } from "../errors";
import { refusal, sentenceFor } from "../legalBody/sentences";
import { opsLog } from "../observability/opsLog";
import type {
  ScreeningProvider,
  ScreeningRepository,
  ScreeningRow,
  SubjectRef,
  SubjectState,
  TenantHold,
} from "../persistence/screeningRepository";
import type { MatchOutcome } from "./openSanctionsMatch";
import { sealCheckedName } from "./sealedName";
import { type Subject, periodOf, subjectKey } from "./subjects";
import type { ScreeningDeps } from "./wiring";

/**
 * THE CHECKS AND THE GATE.
 *
 * - `ensureScreened` asks the screeners about the subjects that need it and appends their
 *   verdicts. A subject is sent to nobody while it is held (`under_review`, `not_served`), at every
 *   moment; nor while its latest verdict is younger than the moment's freshness: a day at a door
 *   (`DOOR_FRESH_MS`), the kind's re-check period at a re-check, never at an operator's check. An
 *   answer that is not a verdict (the provider down, a key refused, a screener missing or one that
 *   throws) is counted as an error and writes no row: it is never read as clear. A company name's
 *   hit keeps the name it checked, sealed under the deps' PII keyring (`sealedName.ts`); a name
 *   that cannot be sealed never stops the hit from being written, and with a keyring set one
 *   `screening_name_not_kept` warning says so. Two requests at once may both ask about one
 *   subject: each answer is written when it comes, and none lifts a hit the other wrote. Only an
 *   operator's decision does. At the moment `door`, an account that has had
 *   `DOOR_ASKS_PER_ACCOUNT_PER_DAY` subjects asked about in 24 hours is refused (429
 *   `request_too_many`) before anything is asked, with all the subjects of that door or none.
 * - `assertScreeningClear` is the synchronous gate a door calls before it writes anything. On a
 *   sandbox that does not enforce it returns at once. Otherwise: an account with a confirmed match
 *   is not served (403), one with an undecided match is under review (409), and a subject with no
 *   verdict young enough is pending (503, `ScreeningPending`). Young enough: within the kind's max
 *   age, and within a day as well, unless this door has just asked the provider about that very
 *   subject of that very account. So a door whose provider answers never acts on a verdict older
 *   than a day, and a provider that is down at a door still passes a subject cleared within its
 *   max age.
 * - What a door just asked is held here, out of every signature: `withScreening` runs a
 *   synchronous door as a first pass (nothing asked), asks the screeners for the subjects its gate
 *   named, then runs the door once more as a second pass, in which those subjects, and only those,
 *   are the asked ones; `screenAtDoor` asks first, then runs its own gate with the subjects it
 *   asked. Any other gate, a second gate of the same run included, keeps the one-day rule. A door
 *   called with no wrapper asked nothing, and fails closed on a verdict older than a day.
 *
 * An ops line here carries a screening id, a kind, a moment or a count, never a name, an address,
 * a key or the account.
 */

/** How old a verdict a door acts on without asking again. */
export const DOOR_FRESH_MS = 24 * 60 * 60 * 1000;

/** How many subjects one account may have asked about at the doors in 24 hours. A constant. */
export const DOOR_ASKS_PER_ACCOUNT_PER_DAY = 50;

/** The window of the day's count at the doors. */
const DOOR_COUNT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** At most one `screening_door_count_reached` line in this time, per repository. */
const DOOR_COUNT_LINE_EVERY_MS = 60 * 60 * 1000;

/**
 * The subjects being asked at the doors now, per account in lower case: a verdict not written yet
 * is not in the table, so requests sent together would all read the same count. Held per
 * repository: a process builds one for its checks, and two test databases never share it.
 */
const inFlightAtDoor = new WeakMap<ScreeningRepository, Map<string, number>>();
/** When each repository last wrote `screening_door_count_reached`. */
const countLineAt = new WeakMap<ScreeningRepository, number>();

/**
 * The subjects the running door has just asked the provider about, each as `askedId` writes it:
 * only these may pass its gate on a verdict older than a day. Empty, or no store, elsewhere.
 */
const askedAtDoor = new AsyncLocalStorage<ReadonlySet<string>>();
const NONE_ASKED: ReadonlySet<string> = new Set();

/** A subject of an account as the table compares it: the account and the key in lower case. */
const askedId = (tenantId: string, s: Subject): string =>
  `${tenantId.toLowerCase()}|${s.kind}|${subjectKey(s).toLowerCase()}`;

const askedIds = (tenantId: string, subjects: readonly Subject[]): ReadonlySet<string> =>
  new Set(subjects.map((s) => askedId(tenantId, s)));

/**
 * A subject with no verdict young enough: the door answers 503 with the fixed sentence. The
 * pending subjects are the door's own to read (`withScreening` asks about them): they are never
 * the error's details, so never a response body, and not enumerable, so never in a printed error.
 */
export class ScreeningPending extends ApiError {
  declare readonly subjects: readonly Subject[];

  constructor(subjects: readonly Subject[]) {
    super("request_check_pending", 503, sentenceFor("request_check_pending"));
    this.name = "ScreeningPending";
    Object.defineProperty(this, "subjects", {
      value: Object.freeze([...subjects]),
      enumerable: false,
      writable: false,
    });
  }
}

type Moment = "door" | "recheck" | "operator";

/** Who ran a check by hand: written on each verdict of the moment `operator`. */
type CheckedBy = { operator: string; operatorOsUser: string };

const nowOf = (deps: ScreeningDeps): number => (deps.now ?? Date.now)();

const refOf = (tenantId: string, s: Subject): SubjectRef => ({
  tenantId,
  kind: s.kind,
  key: subjectKey(s),
});

/** The subjects, each key once, in the order given. */
function distinct(subjects: readonly Subject[]): Subject[] {
  const seen = new Set<string>();
  return subjects.filter((s) => {
    const id = `${s.kind}:${subjectKey(s)}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Written the closed way round: fresh only when every term is shown true. */
function isFresh(latest: ScreeningRow | undefined, nowMs: number, freshMs: number): boolean {
  return (
    latest !== undefined &&
    Number.isFinite(nowMs) &&
    Number.isFinite(freshMs) &&
    nowMs - latest.at < freshMs
  );
}

const isHeld = (state: SubjectState): boolean => state === "under_review" || state === "not_served";

/** Whether a subject is sent to the provider at this moment. */
function isDue(
  deps: ScreeningDeps,
  tenantId: string,
  subject: Subject,
  moment: Moment,
  nowMs: number,
): boolean {
  const ref = refOf(tenantId, subject);
  const period = periodOf(subject.kind);
  const state = deps.repo.subjectState(ref, deps.environment, nowMs, deps.maxAgeMs[period]);
  if (isHeld(state)) return false;
  if (moment === "operator") return true;
  const freshMs = moment === "door" ? DOOR_FRESH_MS : deps.recheckMs[period];
  return !isFresh(deps.repo.latestScreened(ref, deps.environment), nowMs, freshMs);
}

/** The screener's answer and who gave it, or undefined when no verdict came. Never throws. */
async function ask(
  deps: ScreeningDeps,
  subject: Subject,
): Promise<
  { provider: ScreeningProvider; scope: string | null; outcome: MatchOutcome } | undefined
> {
  try {
    if (subject.kind === "wallet") {
      const wallets = deps.wallets;
      if (wallets === undefined) return undefined;
      const outcome = await wallets.screenWallet(subject.address);
      return { provider: wallets.provider, scope: wallets.scope, outcome };
    }
    const names = deps.names;
    if (names === undefined) return undefined;
    const schema = subject.kind === "company_name" ? "Company" : "Person";
    const outcome = await names.screenName({ schema, name: subject.name });
    return { provider: names.provider, scope: names.scope, outcome };
  } catch {
    // A screener answers with an outcome, never a throw; one that throws reached no verdict, and
    // its message may quote the subject, so nothing of it is kept.
    return undefined;
  }
}

/** One subject asked, and its verdict appended, with `by` when given: what came of it. */
async function checkOne(
  deps: ScreeningDeps,
  tenantId: string,
  subject: Subject,
  moment: Moment,
  by?: CheckedBy,
): Promise<"clear" | "hit" | "carried" | "error"> {
  const answer = await ask(deps, subject);
  if (answer === undefined) return "error";
  const { verdict, matches } = answer.outcome;
  if (verdict !== "clear" && verdict !== "hit") return "error";
  const hit = verdict === "hit";
  // Sealed before the append, so the repository never sees a key: undefined, never a throw, for
  // any subject but a company name, without a keyring, or for a name that cannot be sealed.
  const sealedName = hit ? sealCheckedName(deps.pii, tenantId, subject) : undefined;
  const row = deps.repo.appendScreened({
    tenantId,
    kind: subject.kind,
    key: subjectKey(subject),
    moment,
    provider: answer.provider,
    providerScope: answer.scope,
    result: verdict,
    matches: hit ? matches : [],
    // A hit is partial unless the screener says it is not: a partial hit is never carried.
    partial: hit && answer.outcome.partial !== false,
    environment: deps.environment,
    at: nowOf(deps),
    ...(sealedName === undefined ? {} : { sealedName }),
    ...(by === undefined ? {} : { operator: by.operator, operatorOsUser: by.operatorOsUser }),
  });
  if (!hit) return "clear";
  if (row.carriedFrom !== null) return "carried";
  opsLog("screening_hit", {
    level: "error",
    severity: "CRITICAL",
    screeningId: row.screeningId,
    kind: row.kind,
    moment,
  });
  // The hit holds all the same; only the name `screening:show` would print is missing.
  if (deps.pii !== undefined && subject.kind === "company_name" && sealedName === undefined)
    opsLog("screening_name_not_kept", {
      level: "warn",
      screeningId: row.screeningId,
      kind: row.kind,
      moment,
    });
  return "hit";
}

const noop = (): void => undefined;

/** The repository's subjects in flight at the doors, per account. */
function inFlightOf(repo: ScreeningRepository): Map<string, number> {
  let inFlight = inFlightAtDoor.get(repo);
  if (inFlight === undefined) {
    inFlight = new Map();
    inFlightAtDoor.set(repo, inFlight);
  }
  return inFlight;
}

/**
 * The day's count at the doors: the account's verdicts of the moment `door` on the checks' own
 * deployment in the last 24 hours, and its subjects being asked now. When `asks` more do not fit,
 * nothing is reserved and the door is refused 429 `request_too_many`, after at most one CRITICAL
 * line an hour (the count, never the account). Otherwise the `asks` places are taken, and the
 * function returned gives one back each time it is called. No ask, no count.
 */
function reserveDoorAsks(
  deps: ScreeningDeps,
  tenantId: string,
  asks: number,
  nowMs: number,
): () => void {
  if (asks === 0) return noop;
  const account = tenantId.toLowerCase();
  const inFlight = inFlightOf(deps.repo);
  const used =
    deps.repo.countScreenedSince(tenantId, "door", deps.environment, nowMs - DOOR_COUNT_WINDOW_MS) +
    (inFlight.get(account) ?? 0);
  if (used + asks > DOOR_ASKS_PER_ACCOUNT_PER_DAY) {
    const last = countLineAt.get(deps.repo);
    if (last === undefined || nowMs - last >= DOOR_COUNT_LINE_EVERY_MS) {
      countLineAt.set(deps.repo, nowMs);
      opsLog("screening_door_count_reached", {
        level: "error",
        severity: "CRITICAL",
        moment: "door",
        count: used,
      });
    }
    throw refusal("request_too_many", 429);
  }
  inFlight.set(account, (inFlight.get(account) ?? 0) + asks);
  return () => {
    const left = (inFlight.get(account) ?? 0) - 1;
    if (left > 0) inFlight.set(account, left);
    else inFlight.delete(account);
  };
}

/**
 * Ask the screeners about the subjects that need it, together, and append each verdict. Zeros
 * when nothing is wired or nothing is enforced. `screened` counts the verdicts written, `hits`
 * the new hits that hold (a hit carried by an earlier clearance holds nobody), `errors` the
 * subjects that got no verdict. Never throws for a provider's failure. At the moment `door` it
 * throws 429 `request_too_many`, having asked nothing, when the subjects due do not all fit in the
 * account's day (`DOOR_ASKS_PER_ACCOUNT_PER_DAY`); the moments `recheck` and `operator` are not
 * counted. At the moment `operator`, `by` (who ran the check by hand) is written on each verdict;
 * at any other moment it is not read.
 */
export async function ensureScreened(
  deps: ScreeningDeps | undefined,
  tenantId: string,
  subjects: readonly Subject[],
  moment: Moment,
  by?: CheckedBy,
): Promise<{ screened: number; hits: number; errors: number }> {
  const tally = { screened: 0, hits: 0, errors: 0 };
  if (deps === undefined || !deps.enforce) return tally;
  const nowMs = nowOf(deps);
  const due = distinct(subjects).filter((s) => isDue(deps, tenantId, s, moment, nowMs));
  // Nothing awaits between the count and the reservation, so two requests never read one count.
  const release = moment === "door" ? reserveDoorAsks(deps, tenantId, due.length, nowMs) : noop;
  const checkedBy = moment === "operator" ? by : undefined;
  const results = await Promise.all(
    due.map(async (s) => {
      try {
        return await checkOne(deps, tenantId, s, moment, checkedBy);
      } finally {
        // Each place is given back when its own ask ends, its verdict written or none come.
        release();
      }
    }),
  );
  for (const result of results) {
    if (result === "error") tally.errors += 1;
    else tally.screened += 1;
    if (result === "hit") tally.hits += 1;
  }
  return tally;
}

/** The hold of the account: none on a sandbox that does not enforce, or with nothing wired. */
export function tenantHoldOf(
  deps: ScreeningDeps | undefined,
  environment: "sandbox" | "production",
  tenantId: string,
): TenantHold {
  if (deps === undefined) return "none";
  if (environment === "sandbox" && !deps.enforce) return "none";
  return deps.repo.tenantHold(tenantId);
}

/**
 * The gate. Throws the account's hold, or `ScreeningPending` with the subjects that have no
 * verdict young enough; returns when the door may go on. A person is never a subject here: the
 * Guardian's name is checked at the identity check and its renewals, and a hit there is decided on
 * the identity record.
 */
export function assertScreeningClear(
  deps: ScreeningDeps | undefined,
  environment: "sandbox" | "production",
  tenantId: string,
  subjects: readonly Subject[],
): void {
  if (environment === "sandbox" && (deps === undefined || !deps.enforce)) return;
  if (subjects.some((s) => s.kind === "person"))
    throw new Error("the door gate takes no person subject");
  if (deps === undefined || !deps.enforce) {
    // A production door with nothing that checks: closed, and said once on the CRITICAL channel.
    opsLog("screening_not_wired", { level: "error", severity: "CRITICAL" });
    throw new ScreeningPending(distinct(subjects));
  }
  const hold = deps.repo.tenantHold(tenantId);
  if (hold === "not_served") throw refusal("request_not_served", 403);
  if (hold === "under_review") throw refusal("request_under_review", 409);
  const nowMs = nowOf(deps);
  const asked = askedAtDoor.getStore() ?? NONE_ASKED;
  const pending = distinct(subjects).filter((s) => {
    const ref = refOf(tenantId, s);
    // The verdicts of the checks' own deployment, as `ensureScreened` writes them.
    const state = deps.repo.subjectState(
      ref,
      deps.environment,
      nowMs,
      deps.maxAgeMs[periodOf(s.kind)],
    );
    if (state !== "clear") return true;
    if (isFresh(deps.repo.latestScreened(ref, deps.environment), nowMs, DOOR_FRESH_MS))
      return false;
    // Older than a day: it passes only when this door has just asked about it.
    return !asked.has(askedId(tenantId, s));
  });
  if (pending.length > 0) throw new ScreeningPending(pending);
}

/**
 * The five codes a door's checks answer, each with its fixed sentence: a tool that passes a door's
 * refusal on answers the sentence of these, as it is.
 */
export const DOOR_CHECK_CODES: ReadonlySet<string> = new Set([
  "request_under_review",
  "request_not_served",
  "country_not_served",
  "request_check_pending",
  "request_too_many",
]);

/**
 * The country rule of the party doors: an address in a country this deployment does not serve
 * (`SCREENING_BLOCKED_COUNTRIES`, ISO alpha-3 in upper case) is refused, 403. A rule, not a match:
 * it writes nothing and holds nobody.
 */
export function assertCountryServed(blocked: ReadonlySet<string>, country: string): void {
  if (blocked.has(country.trim().toUpperCase())) throw refusal("country_not_served", 403);
}

/**
 * Ask at the moment `door` for the subjects that need it, then run the gate with those subjects
 * as the asked ones. A held account asks nothing new, so nothing counts as asked: the gate answers
 * its hold, as the first pass of a synchronous door would.
 */
export async function screenAtDoor(
  deps: ScreeningDeps | undefined,
  environment: "sandbox" | "production",
  tenantId: string,
  subjects: readonly Subject[],
): Promise<void> {
  const held = tenantHoldOf(deps, environment, tenantId) !== "none";
  if (!held) await ensureScreened(deps, tenantId, subjects, "door");
  const asked = held ? NONE_ASKED : askedIds(tenantId, subjects);
  askedAtDoor.run(asked, () => assertScreeningClear(deps, environment, tenantId, subjects));
}

/**
 * Run a synchronous door, whose gate sits before any write, as a first pass, nothing asked. On
 * `ScreeningPending`, ask at the moment `door` for the subjects its gate named, then run the door
 * once more as a second pass with those subjects of this account as the asked ones; its
 * `ScreeningPending` is the answer. Anything else passes through.
 */
export async function withScreening<T>(
  deps: ScreeningDeps | undefined,
  tenantId: string,
  run: () => T | Promise<T>,
): Promise<T> {
  try {
    return await askedAtDoor.run(NONE_ASKED, run);
  } catch (err) {
    if (!(err instanceof ScreeningPending)) throw err;
    await ensureScreened(deps, tenantId, err.subjects, "door");
    return await askedAtDoor.run(askedIds(tenantId, err.subjects), run);
  }
}
