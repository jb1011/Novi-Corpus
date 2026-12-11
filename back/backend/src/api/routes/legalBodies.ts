import type { Context, Hono } from "hono";
import { getAddress, isAddress } from "viem";
import type { AuthVars } from "../../auth/middleware";
import type { FormationSummary } from "../../formation/status";
import { type CharterBlock, charterOfStatement } from "../../legalBody/charterRecord";
import { type PotBlock, potOfStatement, statementForPotAddress } from "../../legalBody/pot";
import type { SignedStatementJson } from "../../legalBody/publicStatement";
import type { Standing } from "../../legalBody/standing";
import {
  type StatementOutcome,
  statementForAddress,
  statementForBodyAddress,
} from "../../legalBody/statements";
import { type TreasuryBlock, treasuryOfStatement } from "../../legalBody/treasury";
import { opsLog } from "../../observability/opsLog";
import type {
  LegalBodyChainReads,
  LegalBodyResolution,
  LegalBodyResolver,
} from "../../payments/legalBody";
import type { CharterGrantChangeRepository } from "../../persistence/charterGrantChangeRepository";
import type { EntityRecord } from "../../types";
import type { ApiDeps } from "../app";
import { TokenBucket } from "./agentBook";

/**
 * GET /legal-bodies/:address — "is this address the payment address of a Novi legal body whose
 * standing Novi states as active?".
 *
 * PUBLIC and unauthenticated by design: the caller is a seller on someone else's stack who has
 * never heard of us and holds nothing but the address that is about to pay it. AgentBook answers
 * "is there a human?"; this answers the second question, and a seller that has to sign up for an
 * API key before it can ask is a seller that will not ask.
 *
 * Nothing here is new information about the ENTITY (§4): every one that resolves is already
 * listed on `/transparency` with its treasury, its agent id and its name. The payer→entity link is
 * the one new association — `/transparency` never publishes a pocket address — and it costs the
 * caller the address to obtain, which is an address AgentBook already binds in public.
 *
 * What a full-product answer DOES NOT carry, and must never (D7): who the guardian is, whether a
 * human vouched, anything from AgentBook, the EIN, the filing number, the tenant. The legal-body
 * question only — and in the vocabulary the chain actually carries: "a registered legal body
 * stands behind this address, and Novi states its standing as active", never "verified company",
 * "KYC'd" or "licensed".
 *
 * A Minimal legal body's answer carries the signed statement instead, under the statement's own
 * rules (`legalBody/publicStatement.ts`): its `filingNumber` and `legalName` only by the names rule
 * of `assembleStatement` (a passed check, or for a company Novi formed its confirmed filing; a
 * linked binding; nothing revoked), and
 * `guardianHumanVerified`, a flag. It does not name the guardian: `identityOwnerAtCreation` is the
 * identity's owner as the chain records it, which may be the guardian's own wallet. It never
 * carries the EIN.
 *
 * Beside that statement, outside it and unsigned, a Minimal answer carries `treasury`: the
 * treasury of record its guardian declared (`legalBody/treasury.ts`), only while its address is the
 * agent's wallet the statement signs, so always the address asked about, and only while that
 * statement is in force (`active` or `pending`); null otherwise, null whenever there is no
 * statement, and null on an answer found by a pot's address (Ruling R30) or by a legal body's own
 * address.
 *
 * After `treasury`, a Minimal answer carries `pot`, outside the statement and NOT SIGNED: the
 * company's pot its guardian declared (`legalBody/pot.ts`, `PotBlock`), as read from the chain at
 * the statement's own block, with the birth details anyone recomputes its address from. The
 * agent's key may take up to the ceiling in each thirty-day period; the periods are fixed, each
 * starting where the last one ended. On an answer by the agent's
 * wallet, or by the legal body's own address, it is the pot on the record, or null (no pot's deps,
 * a statement not in force, no pot on the record, no pot's code at its address, a Safe not the
 * guardian's alone); null whenever there is no statement. While the pot is not offered it is still
 * named, its limits not read.
 *
 * A POT'S ADDRESS LEADS TO THE COMPANY THAT DECLARED IT. When neither the full product nor an
 * agent's wallet answers the address, and the pot is wired, the address is looked up among the
 * pots the bodies declared (`statementForPotAddress`): the answer is the body's own signed
 * statement, about its agent, with `address` the address asked and `pot` that same address's
 * block: the pot on the record, `former` for a pot the body declared that is no longer the one on
 * the record, or null beside a statement not in force. It leads there while the address holds a
 * pot's code, unless the body's agent now states a newer legal body (a replaced body's pot leads
 * nowhere by its address) or the pot, still on the record, no longer reads as the guardian's
 * alone. The server reads only addresses it recomputed itself from its notes, never one a request
 * named; an address nobody noted costs no chain read.
 *
 * A LEGAL BODY'S OWN ADDRESS LEADS TO ITS STATEMENT. It is asked last, only when neither the full
 * product, nor an agent's wallet, nor a pot (where the pot is wired) answers the address, so every
 * answer of those stays as it was. The row this chain records for the body proposes its agent, and
 * the agent's own statement, made fresh (`statementForBodyAddress`), confirms it: the answer is that
 * statement, with `address` the address asked and the statement's `legalBody` that same address.
 * A legal body the agent has replaced leads nowhere by its address, since the agent's statement now
 * names the newer one. Such an answer carries `treasury` null, the treasury block being always
 * about the address asked, and `pot` the pot on the record, as by the agent's wallet. An address no
 * row records as a legal body costs no chain read.
 *
 * An answer whose `pot` is `{ state: "unavailable" }` (the chain could not be read for it) is sent
 * `no-store` and never memoised, like `unknown`.
 *
 * Where the deployment wires the Charter record (`deps.legalBodyCharter`), a Minimal answer also
 * carries `charter` after `pot`, outside the statement and unsigned: where the Legal Body
 * Charter of the stated legal body stands in this record (`legalBody/charterRecord.ts`), read for
 * the agent the statement names. It reads the statement's own facts and makes no chain read of its
 * own. The Charter's text is shown only where the statement shows the company's name. It is null
 * whenever there is no statement. A database read or write of it that fails is this route's 503.
 * A full-product answer carries no such key.
 *
 * A CHANGE OF A GRANT SHOWS AT ONCE. The Guardian's narrowing or revocation takes effect the second
 * it is written, so no answer older than it is served: the memo replays an answer about a legal
 * body only when the body has no change, or the answer was made in a later second than its last
 * change (`replayable`), and an answer whose `charter` block reads `published`, `not_published` or
 * `unavailable` is sent `no-store`, replayed or not (`lookupCacheControl`), so no shared cache holds
 * it either. Every other definitive answer keeps `public, max-age=15`.
 */

/** The lookup's own dependencies. Optional on `ApiDeps` as a whole, so a deployment that never
 *  wires a resolver simply has no such route (404) rather than a route that answers dishonestly. */
export interface LegalBodyLookupDeps {
  /** The ONE resolver (D1) — the same instance the buyer dial and the seller policy hold, so a
   *  suspension cannot mean one thing here and another there. It caches nothing. */
  resolver: LegalBodyResolver;
  /** The route's own read allowance, spent only on a MEMO MISS: two Arc reads per miss, and this
   *  is an unauthenticated surface where nothing else bounds the volume (§4, RPC drain). */
  readBudget: TokenBucket;
  /**
   * The two Arc reads standing is made of, UNWRAPPED — the same pair `resolver` was built from.
   *
   * This route does not use them (it asks the resolver, which owns the address indexes too); the
   * Hedera `check_policy` tool does. That tool holds an entity record already, so it needs the
   * READS and not the address lookup, and taking them from here rather than from a second object
   * is what keeps one deployment from answering "suspended" on Arc and "active" on Hedera.
   *
   * Optional so every existing construction of this object still compiles; a deployment without
   * it cannot confirm standing, and `check_policy` fails CLOSED rather than guessing (D8).
   */
  chainReads?: LegalBodyChainReads;
  links: {
    /** Absolute url of the human-readable transparency page. */
    transparency: string;
    /** Base the per-entity metadata url is composed from — `<base>/metadata/<publicId>`, exactly
     *  the shape `workflow/onboarding.ts` bakes on chain as the entity's `metadataURI`. */
    metadataBase: string;
    /**
     * This API's OWN public origin (`PUBLIC_API_URL`), for the links a STRANGER'S x402 client
     * follows — the same base the demo wall and the lookup in a refusal are built from.
     *
     * Separate from `metadataBase` because in production that one is the www/backend proxy, and
     * that proxy's header allowlist (`interface/src/lib/proxyHeaders.ts`) forwards neither the
     * `payment-required` challenge nor `payment-signature`/`payment-response`: an x402 buyer
     * following a paid url through it gets a 402 with an empty body and nothing to pay against.
     *
     * Optional so every existing construction of this object still compiles; absent -> the
     * metadata base, which is exactly today's behaviour on a single-host deployment.
     */
    publicApiBase?: string;
  };
  /** The SHARED formation projection (`formation/status.ts`), keyed by company. Optional: absent,
   *  every answer's `formation` is null — the honest shape for a box that cannot read filings,
   *  and the same rule `/transparency` and `/metadata` apply. */
  formationSummary?: (companyId: string) => FormationSummary | null;
  /** Which Arc the entities in this deployment live on. Derived exactly as the AgentBook status
   *  route derives it, so the two public surfaces cannot name different chains. */
  network: "testnet" | "mainnet";
}

/**
 * The memo (D3): the LAST DEFINITIVE answer per address, for 15 seconds.
 *
 * A judge refreshing a page, or a seller's dashboard polling, must not be able to drain the RPC —
 * but a guardian suspension has to become visible fast, so the window is seconds and not minutes.
 * `unknown` is NEVER stored (D8): a read that failed is not an answer, and remembering it would
 * turn one RPC blip into fifteen seconds of "we cannot tell" for an address that is fine.
 *
 * The statement route by agent keeps a memo of its own on the same window and bound.
 */
export const MEMO_TTL_MS = 15_000;
/**
 * …and the SAME window stated on the wire (R1).
 *
 * Every other public read route sets `Cache-Control` explicitly (`/transparency` and `/metadata`
 * 300 s, `/ensgateway` 30 s), and this one has to: the CORS `*` exists so a seller's browser page
 * can ask, and a shared cache left to its own heuristics would serve `standing: "active"` for a
 * body the guardian has since suspended. 15 seconds matches the memo, so the worst case is a
 * downstream cache holding an answer this process had already memoised — 30 s of staleness, the
 * cost D3's window was chosen against. Everything that is NOT a definitive answer — `unknown`, a
 * 400, a 429, a 503 — is `no-store`: none of them may be reused for anything.
 */
export const FRESH_CACHE_CONTROL = "public, max-age=15";
export const NO_STORE = "no-store";
/**
 * The PER-CLIENT budget, in front of the shared one (R2).
 *
 * The shared bucket protects the RPC; on an unauthenticated route it protects it from everyone at
 * once, so one scanner walking random addresses at a couple of requests a second could hold it
 * empty and every honest seller's lookup would 429 — which the copy-ready checker (D6) reads as
 * `null`, i.e. our own agents refused by every seller using it. A small budget per caller means a
 * scanner exhausts ITS OWN allowance first.
 *
 * Keyed by the LAST `X-Forwarded-For` entry, which is the one the reverse proxy in front of this
 * API appended; every entry before it is whatever the request arrived carrying, so keying on the
 * first let a caller mint a fresh allowance per request by writing a fresh fake one. It is still
 * best-effort — the shared bucket below is the backstop that holds whatever the key does not.
 */
const CLIENT_BURST = 10;
const CLIENT_REFILL_PER_SECOND = 0.5;
/** Bounded like the memo, and for the same reason: the key is caller-supplied. */
const CLIENT_MAX_KEYS = 2000;
/** A throttle is an ops signal, not a per-request log line: one line per window, whatever the
 *  volume, so a scanner cannot turn journald into its second victim. */
export const THROTTLE_LOG_WINDOW_MS = 60_000;
/** Bounded so a walk over random addresses cannot grow this map without limit. Oldest first —
 *  insertion order, re-inserted on every refresh, so the entry evicted is the coldest one. */
export const MEMO_MAX_ENTRIES = 1000;
/**
 * The two refusals of the public legal-body routes, in their flat shape. Public contract texts,
 * written once for this route, the statement route by agent beside it and the Charter's text
 * route. The 429 is the same whichever budget ran out. In the two lookups the 503 is a failed
 * DATABASE read or write only: a chain that cannot be read is `unknown` there, never a 503. The
 * Charter's text route has no `unknown` answer, and answers a chain it cannot read with this 503.
 * The pilot's cases routes (`pilotCases.ts`) reuse the 503, for a table they cannot read or a
 * case they cannot show.
 */
export const RATE_LIMITED_BODY = {
  error: "rate_limited",
  message: "try again in a few seconds",
} as const;
export const UNAVAILABLE_BODY = {
  error: "unavailable",
  message: "could not check right now; try again shortly",
} as const;

/** The filing facts this surface reports (D1: reported, never gating). */
export interface FormationFacts {
  /** The STATE has filed the company: it legally exists. */
  filed: boolean;
  /** The IRS has issued the EIN. The EIN ITSELF is never on a public surface. */
  einIssued: boolean;
  status: FormationSummary["status"];
  environment: FormationSummary["environment"];
}

type LookupAnswer =
  | { address: string; legalBody: false; standing: null; checkedAt: string }
  | {
      address: string;
      legalBody: true;
      standing: "active" | "inactive" | "unknown";
      agentId: string | null;
      publicId: string | null;
      name: string;
      network: "testnet" | "mainnet";
      links: { transparency: string; metadata: string | null };
      formation: FormationFacts | null;
      checkedAt: string;
    }
  | MinimalAnswer;

/**
 * The answer for a Minimal legal body: the full product's shape, with the signed statement beside
 * it. A Minimal body has no metadata document and no filing of ours, so both of those are null.
 */
type MinimalAnswer =
  | {
      // No statement could be made just now (a chain read failed): nothing is signed and no agent
      // is named, since an address names an agent only through a statement made about it.
      address: string;
      legalBody: true;
      standing: "unknown";
      agentId: null;
      publicId: null;
      name: "";
      network: "testnet" | "mainnet";
      links: { transparency: string; metadata: null };
      formation: null;
      checkedAt: string;
      statement: null;
      treasury: null;
      pot: null;
      /** NOT SIGNED, both environments: null, served wherever the deployment wires the Charter
       *  record. Optional in the type for a deployment that wires none. */
      charter?: null;
    }
  | {
      address: string;
      legalBody: true;
      standing: Standing;
      agentId: string;
      publicId: string;
      name: string;
      network: "testnet" | "mainnet";
      links: { transparency: string; metadata: null; statement: string };
      formation: null;
      checkedAt: string;
      statement: SignedStatementJson;
      /** Not signed: the treasury of record, while the registry shows its address (Ruling 3) and
       *  the statement is in force. */
      treasury: TreasuryBlock | null;
      /** Not signed: the company's pot, read from the chain at the statement's block; on an answer
       *  by a pot's own address, that pot's block, whose address is the address asked. */
      pot: PotBlock | null;
      /** NOT SIGNED, both environments: where the Legal Body Charter of the stated legal body
       *  stands in this record, served wherever the deployment wires the Charter record. Optional
       *  in the type for a deployment that wires none. */
      charter?: CharterBlock;
    };

/**
 * The memo of a public legal-body route: the last DEFINITIVE answer per key, for `ttlMs`.
 * Deciding what is definitive is the caller's: `unknown` is never handed to it.
 *
 * A plain `Map`, in the order of first writes. An answer read after its window is deleted by that
 * read. A hit is not re-inserted, so reading an answer neither renews its window nor moves its
 * place. A key written again while live keeps its first slot, with a window from the new write.
 * Above `maxEntries` the oldest write is evicted: the key is the caller's, and a walk over random
 * keys must not grow the map without limit.
 */
export class AnswerMemo<T> {
  private readonly entries = new Map<string, { at: number; answer: T }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number,
  ) {}

  get(key: string): T | undefined {
    const hit = this.entries.get(key);
    if (hit === undefined) return undefined;
    if (this.now() - hit.at < this.ttlMs) return hit.answer;
    this.entries.delete(key);
    return undefined;
  }

  set(key: string, answer: T): void {
    this.entries.set(key, { at: this.now(), answer });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Drops the answer of `key`, if any: one the caller will not replay. */
  delete(key: string): void {
    this.entries.delete(key);
  }
}

/**
 * What the memo of a public legal-body lookup keeps for a key: the answer, the legal body it states
 * (null for an answer that states none), and the second it was made.
 */
export interface MemoEntry<T> {
  answer: T;
  legalBodyId: string | null;
  /** Unix seconds: the server's clock read before the answer read anything, so every change of a
   *  grant written in an earlier second is in the answer. */
  madeAt: number;
}

/**
 * Whether a memo entry may be replayed: always for an answer that states no legal body, or where
 * the deployment wires no Charter record (no answer then shows a grant); else only when the legal
 * body has no change of its grant, or the entry was made in a LATER second than its last change.
 * An entry made in the same second as the change may have been made before it, so it is not
 * replayed. One read of the database; a failed read throws, and the lookups answer it with their
 * 503.
 *
 * The rule holds with ONE API process, which is how the box runs: the door reads a change's time
 * and writes the change with nothing waiting in between (`writeTime`, grantChangeDoors.ts), and the
 * entry's second and the change's second are read from the same clock, so an entry stamped in a
 * later second was made after the change was written. With a second API process it would not: a
 * change's write can wait on the database's lock into a later second, after another process has
 * read its clock and the old lineage. A second process would need another rule, with no clock in
 * it: for example the number of the body's changes, read before the lineage, kept with the entry
 * and compared on a hit.
 */
export function replayable(
  changes: Pick<CharterGrantChangeRepository, "latestChangedAt"> | undefined,
  entry: Pick<MemoEntry<unknown>, "legalBodyId" | "madeAt">,
): boolean {
  if (changes === undefined || entry.legalBodyId === null) return true;
  const last = changes.latestChangedAt(entry.legalBodyId);
  return last === null || entry.madeAt > last;
}

/**
 * The `Cache-Control` of a definitive answer of a public legal-body lookup, fresh or replayed:
 * `no-store` beside a `charter` block that reads `published`, `not_published` or `unavailable`, so
 * no shared cache holds an answer older than a change of the grant; `public, max-age=15` beside
 * none, or beside `no_charter` (a body under the October agreement), as before.
 */
export function lookupCacheControl(charter: CharterBlock | null | undefined): string {
  return charter === null || charter === undefined || charter.status === "no_charter"
    ? FRESH_CACHE_CONTROL
    : NO_STORE;
}

/** Anything with a request header bag — a Hono `Context`, and nothing more than that. */
type HeaderBearing = { req: { header(name: string): string | undefined } };

/**
 * The per-client limiter's key for a request (R2, see `createClientLimiter`): its LAST non-empty
 * `X-Forwarded-For` entry, trimmed and in lower case, or `"direct"` for a request with none.
 *
 * The last NON-EMPTY entry. Trimmed and lowercased so one caller cannot hold two buckets by
 * spelling itself two ways — and non-empty because a trailing comma is legal here and is what a
 * proxy appending to an empty inbound value leaves behind. Read literally, that empty tail became
 * the key, which is falsy, so those callers fell through to the shared `direct` bucket and pooled
 * one allowance between them. Only a header with nothing in it at all is `direct`.
 *
 * Exported for the statement route's read record, which counts callers by this same key and keeps
 * only a salted hash of it. The key is a client's network address: never a log line.
 */
export function clientKeyOf(c: HeaderBearing): string {
  const appended = c.req
    .header("x-forwarded-for")
    ?.split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "")
    .pop();
  return appended ?? "direct";
}

/**
 * ONE per-client allowance per deployment, shared by every public read surface that asks for it
 * (audit C9). Keyed on the dependency object, which is the composition root's single instance, so
 * `/legal-bodies/:address` and the paid `/verify/:publicId` draw from the SAME bucket per caller:
 * a scanner that has spent its allowance on one of them cannot walk round to the other.
 */
const clientLimiters = new WeakMap<ApiDeps, (c: HeaderBearing) => TokenBucket>();

/**
 * The per-client limiter (R2): hand it a request, get that caller's bucket.
 *
 * Who is asking, as well as this can know: the LAST `X-Forwarded-For` entry, or `"direct"` for a
 * request that reached the process without one (localhost, a health check, a misconfigured proxy)
 * — one shared bucket for all of those, deliberately.
 *
 * LAST rather than first, and the difference is whether the limit binds at all: every entry
 * before the last is a value the request arrived carrying, so a caller rotating a fake first
 * entry was handed a fresh bucket on every request and this allowance never refused it. The last
 * entry is the one appended by the proxy that received the connection, which is the only entry in
 * the header nobody upstream of it could have chosen. (The bounded map below still caps memory
 * either way — memory was never the thing keying on the first entry cost us.)
 */
export function createClientLimiter(deps: ApiDeps): (c: HeaderBearing) => TokenBucket {
  const existing = clientLimiters.get(deps);
  if (existing) return existing;

  /** One bucket per caller (R2), bounded and least-recently-used-first. */
  const clients = new Map<string, TokenBucket>();
  const limiter = (c: HeaderBearing): TokenBucket => {
    const key = clientKeyOf(c);
    const found = clients.get(key);
    // Re-inserted on every use, so insertion order IS least-recently-used order and the entry
    // evicted below is the coldest one — never the scanner's own exhausted bucket.
    if (found) {
      clients.delete(key);
      clients.set(key, found);
      return found;
    }
    const fresh = new TokenBucket(CLIENT_BURST, CLIENT_REFILL_PER_SECOND);
    clients.set(key, fresh);
    while (clients.size > CLIENT_MAX_KEYS) {
      const oldest = clients.keys().next().value;
      if (oldest === undefined) break;
      clients.delete(oldest);
    }
    return fresh;
  };
  clientLimiters.set(deps, limiter);
  return limiter;
}

/**
 * The SHARED read allowance, which is the one that protects the RPC itself.
 *
 * Deliberately the very instance on `deps.legalBody` and never a copy: two surfaces with two
 * budgets would let a caller spend the RPC twice over. Callers guard on `deps.legalBody` before
 * asking — the throw below is the type system's price for that, not a reachable path.
 */
export function sharedReadBudget(deps: ApiDeps): TokenBucket {
  const lb = deps.legalBody;
  if (!lb) throw new Error("sharedReadBudget requires deps.legalBody");
  return lb.readBudget;
}

/**
 * The filing, as much of it as is safe anywhere (D1: reported, never gating).
 *
 * Two booleans and the two fields `/transparency` publishes. Deliberately NOT here: the filing
 * number and doola's company id (the filing's own identifiers), the EIN (a tax identifier,
 * authenticated views only), and the open required-action codes (an operational detail of our
 * relationship with the provider, not a fact about the legal body).
 *
 * Exported because the paid attestation (`hedera/attestation.ts`) reports the same facts, and two
 * public surfaces describing one filing differently is the drift this projection exists to stop.
 */
export function formationOf(lb: LegalBodyLookupDeps, e: EntityRecord): FormationFacts | null {
  if (!e.companyId || !lb.formationSummary) return null;
  const s = lb.formationSummary(e.companyId);
  if (!s) return null;
  return {
    filed: s.status === "filed" || s.status === "complete",
    einIssued: s.status === "complete",
    status: s.status,
    // Inseparable from the rest (the honesty invariant): a sandbox filing must never be
    // readable as a Wyoming company by omission.
    environment: s.environment,
  };
}

/**
 * The lookup's answer for a Minimal legal body, from what the statement service made of the
 * address. `network` and the transparency link are the lookup's, as on every answer of this
 * route; the statement link is the statement route's, for the agent stated. `treasury` and `pot`
 * are the blocks served beside a statement (null without one). `charter` is the Charter block
 * beside a statement, where the record is wired (`charterWired`); without a statement a wired
 * record's answer carries null, and an answer of a deployment that wires none carries no such key.
 */
function minimalAnswer(
  lb: LegalBodyLookupDeps,
  statementBase: string,
  address: string,
  outcome: Exclude<StatementOutcome, { kind: "none" }>,
  checkedAt: string,
  treasury: TreasuryBlock | null,
  pot: PotBlock | null,
  charter: CharterBlock | undefined,
  charterWired: boolean,
): MinimalAnswer {
  if (outcome.kind === "unknown")
    return {
      address,
      legalBody: true,
      standing: "unknown",
      agentId: null,
      publicId: null,
      name: "",
      network: lb.network,
      links: { transparency: lb.links.transparency, metadata: null },
      formation: null,
      checkedAt,
      statement: null,
      treasury: null,
      pot: null,
      ...(charterWired ? { charter: null } : {}),
    };
  return {
    address,
    legalBody: true,
    standing: outcome.standing,
    agentId: outcome.agentId,
    publicId: outcome.publicId,
    // The name the statement carries: empty unless the statement may show it.
    name: outcome.statement.message.legalName,
    network: lb.network,
    links: {
      transparency: lb.links.transparency,
      metadata: null,
      statement: `${statementBase}${outcome.agentId}`,
    },
    formation: null,
    checkedAt,
    statement: outcome.statement,
    treasury,
    pot,
    ...(charter === undefined ? {} : { charter }),
  };
}

/** The one thing of an error an ops line carries: its message can quote a value we hold. Shared
 *  with the statement route by agent. */
export const errorNameOf = (e: unknown): string => (e instanceof Error ? e.name : "not_an_error");

export function mountLegalBodyRoutes(app: Hono<{ Variables: AuthVars }>, deps: ApiDeps): void {
  const lb = deps.legalBody;
  if (!lb) return;
  const now = () => (deps.now ?? Date.now)();
  const memo = new AnswerMemo<MemoEntry<LookupAnswer>>(MEMO_TTL_MS, MEMO_MAX_ENTRIES, now);
  const clientBucket = createClientLimiter(deps);
  const readBudget = sharedReadBudget(deps);
  /** When the last throttle line was written, so a sustained drain costs one line per minute. */
  let throttleLoggedAt: number | undefined;

  /** The same refusal whichever budget ran out — a caller learns that it should slow down, never
   *  which of our limits it is standing in front of — plus at most one ops line per window. */
  const throttled = (c: Context, bucket: "client" | "shared") => {
    const at = now();
    if (throttleLoggedAt === undefined || at - throttleLoggedAt >= THROTTLE_LOG_WINDOW_MS) {
      throttleLoggedAt = at;
      // WHICH budget, never who: the address is the caller's, and the key is an IP.
      opsLog("legal_body_lookup_throttled", { bucket });
    }
    c.header("Cache-Control", NO_STORE);
    return c.json(RATE_LIMITED_BODY, 429);
  };

  /** A DATABASE read failed, so we cannot tell whether the address is one of ours at all, or the
   *  write of a Charter's first publication did: the route's flat 503, never memoised and never
   *  reused. */
  const unavailable = (c: Context) => {
    c.header("Cache-Control", NO_STORE);
    return c.json(UNAVAILABLE_BODY, 503);
  };

  app.get("/legal-bodies/:address", async (c) => {
    const supplied = c.req.param("address");
    // EIP-55 or lowercase, and nothing else (D3). `getAddress` alone would NOT do it: viem
    // checksums without validating, so a caller's single mistyped case would silently become a
    // different address and come back as "not a legal body" — an answer they would act on.
    if (!isAddress(supplied, { strict: true })) {
      c.header("Cache-Control", NO_STORE);
      return c.json(
        {
          error: "validation_error",
          message:
            "address must be a 20-byte hex address, either all-lowercase or EIP-55 checksummed",
        },
        400,
      );
    }
    const address = getAddress(supplied);
    const key = address.toLowerCase();

    const hit = memo.get(key);
    if (hit !== undefined) {
      // Replayed only if no change of the stated body's grant was written since it was made (one
      // database read; a failure is the route's 503, like any other).
      let fresh: boolean;
      try {
        fresh = replayable(deps.legalBodyCharter?.grantChanges, hit);
      } catch (e) {
        opsLog("legal_body_statement_db_failed", { errorName: errorNameOf(e) });
        return unavailable(c);
      }
      if (fresh) {
        // A memo hit is a definitive answer by construction (`unknown` is never stored), so it
        // carries the same header as the read that produced it, and it costs a token from
        // NEITHER bucket, which is what lets a refreshing page ride the memo instead of a 429.
        c.header("Cache-Control", lookupCacheControl(charterOfAnswer(hit.answer)));
        return c.json(hit.answer);
      }
      // Older than a change: made again below, as a miss.
      memo.delete(key);
    }
    // Both budgets are spent on a MISS ONLY, like the AgentBook status route's read budget: they
    // exist to bound the CHAIN READS, and a memo hit makes none. The caller's own allowance is
    // asked first, so a scanner runs itself out before it can touch the shared one.
    if (!clientBucket(c).take()) return throttled(c, "client");
    if (!readBudget.take()) return throttled(c, "shared");

    // The second this answer is made in, read before it reads anything (`MemoEntry.madeAt`).
    const madeAt = Math.floor(now() / 1000);
    let resolved: LegalBodyResolution;
    try {
      resolved = await lb.resolver.resolve(address);
    } catch {
      // Only the LOCAL read can throw: `readStanding` catches every chain failure and returns
      // `unknown` (payments/legalBody.ts). So this is the database being unavailable, and with it
      // we cannot tell whether the address is one of ours at all — which `standing` has no value
      // for, and `legalBody: false` would be a lie. 503, in this route's flat error shape rather
      // than the house envelope a thrown error would have produced.
      return unavailable(c);
    }
    // A MINIMAL legal body: asked only for an address the full product does not know, and only
    // where the statement is wired, so every full-product answer stays exactly as it was. The
    // statement service answers a failed chain read with `unknown` and lets a failed database
    // read throw, which is this route's 503 like the resolver's.
    const statements = deps.legalBodyStatements;
    let minimal: StatementOutcome = { kind: "none" };
    let treasury: TreasuryBlock | null = null;
    let pot: PotBlock | null = null;
    /** The address is a pot a body declared, not an agent's wallet. */
    let byPot = false;
    /** The address is a legal body's own, neither an agent's wallet nor a pot. */
    let byBody = false;
    /** The Charter block: set beside a statement, where the record is wired. */
    let charter: CharterBlock | undefined;
    if (resolved.kind === "none" && statements) {
      try {
        minimal = await statementForAddress(statements, address);
        if (minimal.kind === "statement") {
          // The pot on the record, read from the chain at the statement's block.
          pot = await potOfStatement(deps.legalBodyPot, minimal);
        } else if (minimal.kind === "none" && deps.legalBodyPot) {
          // No agent's wallet: the pots the bodies declared. Its block is this address's.
          const found = await statementForPotAddress(statements, deps.legalBodyPot, address);
          minimal = found.outcome;
          pot = found.pot;
          byPot = minimal.kind !== "none";
        }
        if (minimal.kind === "none") {
          // Last, a legal body's own address: the statement of the agent its row records, kept
          // while it names this address. Beside it, the pot on the record, as by the wallet.
          minimal = await statementForBodyAddress(statements, address);
          byBody = minimal.kind !== "none";
          if (minimal.kind === "statement") pot = await potOfStatement(deps.legalBodyPot, minimal);
        }
        // The record, read only beside a statement, against the wallet that statement signs: no
        // chain read of its own. A failed read is the database's, so this route's 503. Never on
        // an answer found by a pot's address (Ruling R30) or by a legal body's own address: the
        // treasury block is always about the address asked, and neither is the agent's wallet.
        if (minimal.kind === "statement" && !byPot && !byBody)
          treasury = treasuryOfStatement(deps.legalBodyTreasury?.repo, minimal);
        // The Charter block, where the record is wired: read only beside a statement, for the
        // agent it names, from that statement's own facts, with no chain read of its own. A failed
        // database read or write throws, so this route's 503.
        if (minimal.kind === "statement" && deps.legalBodyCharter)
          charter = (
            await charterOfStatement(deps.legalBodyCharter, minimal, {
              textUrl: `${statements.links.statementBase}${minimal.agentId}/charter`,
              actFormUrl: statements.links.actForm,
              // The lookup by agent, also here: an agent has one address its acts name.
              recordUrl: `${statements.links.statementBase}${minimal.agentId}`,
            })
          ).block;
      } catch (e) {
        opsLog("legal_body_statement_db_failed", { errorName: errorNameOf(e) });
        return unavailable(c);
      }
    }
    const checkedAt = new Date(now()).toISOString();
    const answer: LookupAnswer =
      statements && minimal.kind !== "none"
        ? minimalAnswer(
            lb,
            statements.links.statementBase,
            address,
            minimal,
            checkedAt,
            treasury,
            pot,
            charter,
            deps.legalBodyCharter !== undefined,
          )
        : resolved.kind === "none"
          ? { address, legalBody: false, standing: null, checkedAt }
          : {
              address,
              legalBody: true,
              standing: resolved.standing,
              // A DECIMAL STRING, as every other public surface serves it (`/transparency`,
              // `/metadata`): an agent id is a uint256 token id, and a JSON number silently loses
              // precision above 2^53. The design sketch's unquoted `843704` would have been a lie
              // for any id big enough to matter.
              agentId: resolved.entity.agentId ?? null,
              publicId: resolved.entity.publicId ?? null,
              name: resolved.entity.name,
              network: lb.network,
              links: {
                transparency: lb.links.transparency,
                metadata: resolved.entity.publicId
                  ? `${lb.links.metadataBase.replace(/\/+$/, "")}/metadata/${resolved.entity.publicId}`
                  : null,
              },
              formation: formationOf(lb, resolved.entity),
              checkedAt,
            };

    // DEFINITIVE answers only (D8). "Not one of ours" is definitive too — it is a local read that
    // asked the chain nothing — so it is memoised like the rest; `unknown` never is. A Minimal
    // body's signed statement is definitive whatever standing it states: only the unsigned
    // `unknown` of a failed chain read is not an answer, nor a pot the chain could not be read for.
    const definitive =
      !(resolved.kind === "body" && resolved.standing === "unknown") &&
      minimal.kind !== "unknown" &&
      pot?.state !== "unavailable";
    if (definitive)
      memo.set(key, {
        answer,
        legalBodyId: minimal.kind === "statement" ? minimal.legalBodyId : null,
        madeAt,
      });

    // One line per MISS (a hit costs nothing and says nothing new). No address: this is a
    // high-volume public route and the two fields that matter for ops — which index matched and
    // what the chain said — keep the line short and greppable. A Minimal body is matched by its
    // statement, by a pot it declared, or by its own address.
    opsLog("legal_body_lookup", {
      matchedBy:
        resolved.kind === "body"
          ? resolved.matchedBy
          : minimal.kind === "none"
            ? "none"
            : byPot
              ? "pot"
              : byBody
                ? "body"
                : "statement",
      standing: answer.standing,
    });
    // `unknown` is not an answer anything may reuse — it is the absence of one (D8).
    c.header("Cache-Control", definitive ? lookupCacheControl(charter) : NO_STORE);
    return c.json(answer);
  });
}

/** The `charter` block an answer of this lookup carries, if any. */
function charterOfAnswer(answer: LookupAnswer): CharterBlock | null | undefined {
  return "charter" in answer ? answer.charter : undefined;
}
