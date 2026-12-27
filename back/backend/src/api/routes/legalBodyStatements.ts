import type { Context, Hono } from "hono";
import type { AccountId } from "../../accounts/accountId";
import type { AuthVars } from "../../auth/middleware";
import { verifySession } from "../../auth/session";
import { type CharterBlock, charterOfStatement } from "../../legalBody/charterRecord";
import { type PotBlock, potOfStatement } from "../../legalBody/pot";
import type { SignedStatementJson } from "../../legalBody/publicStatement";
import type { Standing } from "../../legalBody/standing";
import {
  type BodyCodeView,
  type StatementOutcome,
  isCanonicalAgentId,
  statementForAgent,
} from "../../legalBody/statements";
import { type TreasuryBlock, treasuryOfStatement } from "../../legalBody/treasury";
import { opsLog } from "../../observability/opsLog";
import {
  type StatementRead,
  type StatementReadCaller,
  callerDayHash,
  utcDay,
} from "../../persistence/statementReadRepository";
import type { ApiDeps } from "../app";
import { TokenBucket } from "./agentBook";
import {
  AnswerMemo,
  MEMO_MAX_ENTRIES,
  MEMO_TTL_MS,
  type MemoEntry,
  NO_STORE,
  RATE_LIMITED_BODY,
  THROTTLE_LOG_WINDOW_MS,
  UNAVAILABLE_BODY,
  clientKeyOf,
  createClientLimiter,
  errorNameOf,
  lookupCacheControl,
  replayable,
} from "./legalBodies";

/**
 * GET /legal-bodies/by-agent/:agentId: what Novi states about an agent's legal body, signed on
 * each request from one block's chain reads by the statement service (`legalBody/statements.ts`).
 *
 * PUBLIC and unauthenticated, like the lookup by address beside it, for the same caller: a seller
 * that has never heard of us. Bounded the same way, and by the same instances:
 *  - a 15-second memo of definitive answers, checked before any budget, so a memo hit costs no
 *    token and no read;
 *  - on a miss, one token from the caller's own bucket (the lookup's per-client limiter, so a
 *    caller that spent its allowance on one route is refused by the other), then one from the
 *    shared read budget (the lookup's).
 *
 * A chain read that failed answers `unknown`, unsigned, `no-store` and never memoised: it is the
 * absence of an answer. Only a failed DATABASE read or write answers 503. No error text reaches
 * an answer or an ops line.
 *
 * On production a body answer also carries `guardianIdentityVerified`, beside the statement and
 * outside it: the signed statement is untouched (statement v3 signs the fact).
 *
 * Every body answer, on both environments, carries `bodyCode` just before the statement, outside it
 * and unsigned until a later statement version signs it: the code the body runs, read at the
 * statement's block (`fixed` for a body whose code nothing can replace, `versioned` with its
 * version, that version's code, and the upgrade waiting for it with its state at that block). It
 * moves nothing in the standing. The memo keeps it with the rest of the answer, so a replay carries
 * it too.
 *
 * EVERY ANSWER THAT IS A BODY'S SIGNED STATEMENT IS A READ (the funnel's last stage), the memo's
 * replays included, recorded in `statement_reads` where FUNNEL_SALT is set (`deps.statementReads`)
 * and nowhere else: once per body, UTC day, caller kind and caller. The caller is the per-client
 * limiter's key, kept only as sha256 of the key, the day and the salt. It is `owner` when the
 * request carries a valid session of the body's own tenant, else `anonymous`. The route stays
 * public: a bearer is read when present, never required, and one that is missing, malformed,
 * expired or signed with another secret is no session, so the caller reads as anonymous and
 * nothing else changes. The record changes nothing in the answer, for any caller, and a record
 * that fails is an ops line naming the error, never the answer's failure.
 *
 * THE ROW IS WRITTEN AFTER THE ANSWER IS HANDED BACK (`setImmediate`), so a busy database never
 * delays a public read; the caller kind and the hash are decided before, while the request is in
 * hand. A memo replay takes no token, so the writes are bounded on their own:
 *  - a repeat of a recent (body, day, kind, caller) is skipped before the database and the budget
 *    (the last 4096 keys, least recently seen evicted first);
 *  - every other write takes one token from the route's own budget, 600 at once and 1 a second
 *    for all callers together, so a caller who changes its key on every request (a new last
 *    X-Forwarded-For entry) cannot write without bound, while a burst of real readers (a page
 *    shared to an audience) is counted. A write the budget refuses is dropped and counted; the
 *    answer is the same either way.
 * A failed write and a dropped one each have one ops line per minute at most, counting how many
 * since the last: `legal_body_statement_read_failed` (with the error's name) and
 * `legal_body_statement_read_dropped`. Neither names a caller. A count held back is printed when
 * its minute ends, with no further event needed (`StatementReadLines`), and at the API's shutdown.
 *
 * Every body answer carries `treasury` after the statement, outside it and unsigned, on both
 * environments: the treasury of record its guardian declared (`legalBody/treasury.ts`), only while
 * its address is the agent's wallet the statement signs (Ruling 3) and that statement is in force
 * (`active` or `pending`); null otherwise, and null on the unsigned `unknown`.
 *
 * Every body answer carries `pot` after `treasury`, outside the statement and NOT SIGNED, on both
 * environments: the company's pot its guardian declared (`legalBody/pot.ts`, `PotBlock`), as read
 * from the chain at the statement's own block, against the agent's wallet the statement signs and
 * the body's guardian, with the birth details anyone recomputes its address from. The agent's key
 * may take up to the ceiling in each thirty-day period; the periods are fixed, each starting where
 * the last one ended. Null without the pot's deps, beside a statement
 * not in force, for no pot on the record (none noted, or taken off), for a noted address with no
 * pot's code, and for a Safe that is not the guardian's alone; null on the unsigned `unknown`. While
 * the pot is not offered it is still named, its limits not read. A former pot is never served here:
 * the lookup by that pot's own address leads to the body, by the rules of `statementForPotAddress`
 * (not for a replaced body's pot, nor for one that holds no pot's code). A pot the chain could not
 * be read for is `{ state: "unavailable" }`: that answer is sent `no-store` and never memoised,
 * like `unknown`.
 * One read of the pot per statement, none for a body without one on the record.
 *
 * Where the deployment wires the Charter record (`deps.legalBodyCharter`), every body answer also
 * carries `charter` after `pot`, outside the statement and unsigned: where the Legal Body
 * Charter of the stated legal body stands in this record (`legalBody/charterRecord.ts`). It reads
 * the statement's own facts and makes no chain read of its own. The Charter's text is shown only
 * where the statement shows the company's name. It is null on the unsigned `unknown`. A database
 * read or write of it that fails is this route's 503, like any other.
 *
 * A change of a grant shows at once, as on the lookup by address and by the same two rules: the
 * memo replays an answer about a legal body only when the body has no change of its grant, or the
 * answer was made in a later second than its last change (`replayable`, one database read on each
 * hit, whose failure is the same 503; the rule holds with one API process, as the box runs, and
 * its comment says what a second would need); and an answer whose `charter` block reads
 * `published`, `not_published` or `unavailable` is sent `no-store`, replayed or not
 * (`lookupCacheControl`). Every other definitive answer keeps `public, max-age=15`.
 */

/** The read rows the route may write, for all callers together: 600 at once, then 1 a second. */
const READ_ROW_BURST = 600;
const READ_ROW_REFILL_PER_SECOND = 1;
/** How many recent read keys are remembered, so a repeat never reaches the database. */
const RECENT_READ_KEYS = 4096;

/** A bounded set of keys, the least recently seen evicted first. */
class RecentKeys {
  private readonly keys = new Set<string>();

  constructor(private readonly max: number) {}

  /** Whether `key` was seen; a key seen again becomes the most recent. */
  has(key: string): boolean {
    if (!this.keys.has(key)) return false;
    this.keys.delete(key);
    this.keys.add(key);
    return true;
  }

  add(key: string): void {
    this.keys.delete(key);
    this.keys.add(key);
    while (this.keys.size > this.max) {
      const oldest = this.keys.values().next().value;
      if (oldest === undefined) break;
      this.keys.delete(oldest);
    }
  }
}

/**
 * At most one `event` ops line per window, carrying how many happened since the last line, the
 * held ones with the fields of the last of them. A count held back is printed when its window
 * closes, by a timer that never keeps the process alive, or at once by `flush`: never left waiting
 * for a next event that may not come.
 */
function windowedLine(event: string, now: () => number) {
  let loggedAt: number | undefined;
  let count = 0;
  let held: Record<string, unknown> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const print = (fields: Record<string, unknown>): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    loggedAt = now();
    opsLog(event, { ...fields, count });
    count = 0;
  };
  const note = (fields: Record<string, unknown> = {}): void => {
    count += 1;
    const at = now();
    if (loggedAt === undefined || at - loggedAt >= THROTTLE_LOG_WINDOW_MS) {
      print(fields);
      return;
    }
    held = fields;
    if (timer !== undefined) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (count > 0) print(held);
      },
      loggedAt + THROTTLE_LOG_WINDOW_MS - at,
    );
    timer.unref?.();
  };
  const flush = (): void => {
    if (count > 0) print(held);
  };
  return { note, flush };
}

/**
 * The route's two once-a-minute lines, a failed read write and a dropped one. The composition root
 * builds them and hands the same object to the API's shutdown, which flushes what they hold before
 * the process exits; a route given none makes its own.
 */
export class StatementReadLines {
  readonly failed;
  readonly dropped;

  constructor(now: () => number = Date.now) {
    this.failed = windowedLine("legal_body_statement_read_failed", now);
    this.dropped = windowedLine("legal_body_statement_read_dropped", now);
  }

  /** Prints every count held back, now. */
  flush(): void {
    this.failed.flush();
    this.dropped.flush();
  }
}

/** The three answers. The agent id is the canonical decimal the caller supplied. */
export type ByAgentAnswer =
  | { agentId: string; legalBody: false; standing: null; checkedAt: string }
  | {
      agentId: string;
      legalBody: true;
      standing: "unknown";
      publicId: null;
      network: "testnet" | "mainnet";
      links: { transparency: string };
      checkedAt: string;
      statement: null;
      /** Always served, null. Optional in the type only: an answer stored before this key existed
       *  (the pilot's filed records) has none. */
      treasury?: null;
      /** Always served, null. Optional in the type only, as `treasury`. */
      pot?: null;
      /** NOT SIGNED, both environments: null, served wherever the deployment wires the Charter
       *  record. Optional in the type for an answer stored before this key existed and for a
       *  deployment that wires none. */
      charter?: null;
    }
  | {
      agentId: string;
      legalBody: true;
      standing: Standing;
      publicId: string;
      network: "testnet" | "mainnet";
      links: { transparency: string; statement: string };
      checkedAt: string;
      /** Production only, and NOT SIGNED: whether the guardian's identity record is verified at
       *  the statement's issue. Absent on a sandbox. Statement v3 signs the fact and removes this
       *  key; until then this is the fact. */
      guardianIdentityVerified?: boolean;
      /** NOT SIGNED, both environments: the code the body runs and the upgrade waiting for it, at
       *  the statement's block, until a later statement version signs it. Always served; optional
       *  in the type only, for an answer stored before this key existed. */
      bodyCode?: BodyCodeView;
      statement: SignedStatementJson;
      /** NOT SIGNED, both environments: the treasury of record while the registry shows its address
       *  as the agent's wallet the statement signs and the statement is in force, else null.
       *  Always served; optional in the type only, for an answer stored before this key existed
       *  (the pilot's filed records). */
      treasury?: TreasuryBlock | null;
      /** NOT SIGNED, both environments: the company's pot on the record, read from the chain at
       *  the statement's block (`PotBlock`), or null. Always served; optional in the type only, as
       *  `treasury`. */
      pot?: PotBlock | null;
      /** NOT SIGNED, both environments: where the Legal Body Charter of the stated legal body
       *  stands in this record, served wherever the deployment wires the Charter record. Optional
       *  in the type for an answer stored before this key existed and for a deployment that wires
       *  none. */
      charter?: CharterBlock;
    };

/** What the memo keeps for an agent: the answer, the legal body it states when it states one (so
 *  that a replay is recorded as a read like the answer it replays, and is replayed only while no
 *  change of that body's grant is newer than it), and the second it was made. */
type Memoised = MemoEntry<ByAgentAnswer>;

/**
 * The tenant of the request's session, when it carries one that counts (`verifySession`): read,
 * never required. The header is parsed as `requireAuth` parses it. A missing, malformed, expired,
 * ended or foreign bearer, or one made before this build, is no session at all, and fails nothing.
 */
async function sessionTenantOf(c: Context, deps: ApiDeps): Promise<AccountId | undefined> {
  const header = c.req.header("authorization");
  if (header === undefined) return undefined;
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) return undefined;
  try {
    // Read on the real clock, as `requireAuth` reads a session (`sessionAuthOf`).
    const nowSec = Math.floor(Date.now() / 1000);
    return (await verifySession(deps, token, deps.jwtSecret, nowSec)).tenantId;
  } catch {
    return undefined;
  }
}

/** Mounts nothing without `deps.legalBodyStatements`: the route is then a 404. */
export function mountLegalBodyStatementRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: ApiDeps,
): void {
  const st = deps.legalBodyStatements;
  if (!st) return;
  const now = () => (deps.now ?? Date.now)();
  /** Keyed by the canonical agent id. */
  const memo = new AnswerMemo<Memoised>(MEMO_TTL_MS, MEMO_MAX_ENTRIES, now);
  const reads = deps.statementReads;
  const readBudget = new TokenBucket(READ_ROW_BURST, READ_ROW_REFILL_PER_SECOND);
  const recentReads = new RecentKeys(RECENT_READ_KEYS);
  const lines = reads?.lines ?? new StatementReadLines(now);

  /** Writes one read row, after the answer: a recent repeat is skipped, then the budget decides.
   *  Never throws. */
  const writeRead = (read: StatementRead): void => {
    if (reads === undefined) return;
    const key = `${read.legalBodyId}|${read.day}|${read.callerKind}|${read.callerDayHash}`;
    if (recentReads.has(key)) return;
    if (!readBudget.take()) {
      lines.dropped.note();
      return;
    }
    try {
      reads.repo.record(read);
      recentReads.add(key);
    } catch (e) {
      lines.failed.note({ errorName: errorNameOf(e) });
    }
  };

  /** Decides the read of the body's statement where FUNNEL_SALT is set (the caller kind and the
   *  caller's hash, while the request is in hand) and defers its write past the answer. Never
   *  throws: the answer is served whatever happens here. */
  const recordRead = async (c: Context, legalBodyId: string): Promise<void> => {
    if (reads === undefined) return;
    let read: StatementRead;
    try {
      const at = now();
      const day = utcDay(at);
      const tenant = await sessionTenantOf(c, deps);
      const callerKind: StatementReadCaller =
        tenant !== undefined && st.repo.findOwned(tenant, legalBodyId) !== undefined
          ? "owner"
          : "anonymous";
      read = {
        legalBodyId,
        day,
        callerKind,
        callerDayHash: callerDayHash(clientKeyOf(c), day, reads.salt),
        firstReadAt: at,
      };
    } catch (e) {
      lines.failed.note({ errorName: errorNameOf(e) });
      return;
    }
    setImmediate(() => writeRead(read));
  };
  const clientBucket = createClientLimiter(deps);
  /** When the last throttle line was written, so a sustained drain costs one line per minute. */
  let throttleLoggedAt: number | undefined;

  /** The same refusal whichever budget ran out, plus at most one ops line per window naming
   *  WHICH budget, never who asked. */
  const throttled = (c: Context, bucket: "client" | "shared") => {
    const at = now();
    if (throttleLoggedAt === undefined || at - throttleLoggedAt >= THROTTLE_LOG_WINDOW_MS) {
      throttleLoggedAt = at;
      opsLog("legal_body_statement_throttled", { bucket });
    }
    c.header("Cache-Control", NO_STORE);
    return c.json(RATE_LIMITED_BODY, 429);
  };

  app.get("/legal-bodies/by-agent/:agentId", async (c) => {
    const agentId = c.req.param("agentId");
    // One spelling per agent: the memo is keyed by it.
    if (!isCanonicalAgentId(agentId)) {
      c.header("Cache-Control", NO_STORE);
      return c.json(
        {
          error: "validation_error",
          message: "agentId must be a decimal token id of at most 78 digits, without leading zeros",
        },
        400,
      );
    }

    const hit = memo.get(agentId);
    if (hit !== undefined) {
      // Replayed only if no change of the stated body's grant was written since it was made.
      let fresh: boolean;
      try {
        fresh = replayable(deps.legalBodyCharter?.grantChanges, hit);
      } catch (e) {
        opsLog("legal_body_statement_db_failed", { errorName: errorNameOf(e) });
        c.header("Cache-Control", NO_STORE);
        return c.json(UNAVAILABLE_BODY, 503);
      }
      if (fresh) {
        // Definitive by construction: replayed as checked, with no token and no chain read, and
        // the header of the answer it replays. A replayed statement is a read of it all the same.
        if (hit.legalBodyId !== null) await recordRead(c, hit.legalBodyId);
        c.header("Cache-Control", lookupCacheControl(charterOfAnswer(hit.answer)));
        return c.json(hit.answer);
      }
      // Older than a change: made again below, as a miss.
      memo.delete(agentId);
    }
    // The caller's own allowance first, so a scanner runs itself out before the shared one.
    if (!clientBucket(c).take()) return throttled(c, "client");
    if (!st.readBudget.take()) return throttled(c, "shared");

    // The second this answer is made in, read before it reads anything (`MemoEntry.madeAt`).
    const madeAt = Math.floor(now() / 1000);
    let outcome: StatementOutcome;
    let treasury: TreasuryBlock | null = null;
    let pot: PotBlock | null = null;
    /** The Charter block: set beside a statement, where the record is wired. */
    let charter: CharterBlock | undefined;
    try {
      outcome = await statementForAgent(st, agentId);
      if (outcome.kind === "statement") {
        // The record, read only beside a statement, against the wallet that statement signs: no
        // chain read of its own. A failed read is the database's, so the same 503.
        treasury = treasuryOfStatement(deps.legalBodyTreasury?.repo, outcome);
        // The pot, read from the chain at the statement's block; a chain read that fails is its
        // `unavailable`, and only a failed database read throws, to the same 503.
        pot = await potOfStatement(deps.legalBodyPot, outcome);
      }
      // The Charter block, where the record is wired: read only beside a statement, from that
      // statement's own facts, with no chain read of its own. A failed database read or write
      // throws, so the same 503.
      if (outcome.kind === "statement" && deps.legalBodyCharter)
        charter = (
          await charterOfStatement(deps.legalBodyCharter, outcome, {
            textUrl: `${st.links.statementBase}${agentId}/charter`,
            actFormUrl: st.links.actForm,
            recordUrl: `${st.links.statementBase}${agentId}`,
          })
        ).block;
    } catch (e) {
      // Only the DATABASE throws here: a read by the statement service or of a record served beside
      // the statement, or the write of a Charter's first publication. No answer here has a value
      // for that.
      opsLog("legal_body_statement_db_failed", { errorName: errorNameOf(e) });
      c.header("Cache-Control", NO_STORE);
      return c.json(UNAVAILABLE_BODY, 503);
    }
    const checkedAt = new Date(now()).toISOString();

    if (outcome.kind === "unknown") {
      // Not an answer anything may reuse: never memoised, never stored downstream.
      const unknown: ByAgentAnswer = {
        agentId,
        legalBody: true,
        standing: "unknown",
        publicId: null,
        network: st.network,
        links: { transparency: st.links.transparency },
        checkedAt,
        statement: null,
        treasury: null,
        pot: null,
        ...(deps.legalBodyCharter ? { charter: null } : {}),
      };
      c.header("Cache-Control", NO_STORE);
      return c.json(unknown);
    }
    const answer: ByAgentAnswer =
      outcome.kind === "none"
        ? { agentId, legalBody: false, standing: null, checkedAt }
        : {
            agentId,
            legalBody: true,
            standing: outcome.standing,
            publicId: outcome.publicId,
            network: st.network,
            links: {
              transparency: st.links.transparency,
              statement: `${st.links.statementBase}${agentId}`,
            },
            checkedAt,
            // Production only, unsigned, outside the statement: a sandbox answer has no such key.
            ...(st.environment === "production"
              ? { guardianIdentityVerified: outcome.guardianIdentityVerified }
              : {}),
            // Both environments, unsigned, outside the statement.
            bodyCode: outcome.bodyCode,
            statement: outcome.statement,
            treasury,
            pot,
            ...(charter === undefined ? {} : { charter }),
          };
    const legalBodyId = outcome.kind === "statement" ? outcome.legalBodyId : null;
    // A pot the chain could not be read for is not an answer anything may reuse, as `unknown`: the
    // signed statement beside it is served, and recorded as a read, all the same.
    const definitive = pot?.state !== "unavailable";
    if (definitive) memo.set(agentId, { answer, legalBodyId, madeAt });
    if (legalBodyId !== null) await recordRead(c, legalBodyId);
    c.header("Cache-Control", definitive ? lookupCacheControl(charter) : NO_STORE);
    return c.json(answer);
  });
}

/** The `charter` block an answer of this lookup carries, if any. */
function charterOfAnswer(answer: ByAgentAnswer): CharterBlock | null | undefined {
  return "charter" in answer ? answer.charter : undefined;
}
