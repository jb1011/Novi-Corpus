import {
  type Address,
  type Hex,
  type LocalAccount,
  getAddress,
  isAddress,
  isAddressEqual,
  zeroAddress,
} from "viem";
import { legacyWalletOf } from "../accounts/legacyWallet";
import {
  type AgentSnapshot,
  type BodyCode,
  type BodySnapshot,
  type CodeKind,
  LegalBodyCodeMismatchError,
  type PendingBodyUpgrade,
  type StatementChainPort,
  type StatementSnapshot,
} from "../adapters/arc/legalBodyChain";
import {
  type WorldIdDeps,
  exceptionCountsInPublic,
  humanBasisOf,
  publicHumanVerified,
  realHumanState,
} from "../api/routes/worldId";
import { redactPii } from "../formation/pii";
import { companyFiled, einIssued } from "../formation/status";
import { type IdentityDeps, agreesWithWorld, currentRecord } from "../identity/state";
import { opsLog } from "../observability/opsLog";
import type { CompanyCheckRepository } from "../persistence/companyCheckRepository";
import type { CompanyDeclarationRepository } from "../persistence/companyDeclarationRepository";
import type { CompanyRecord, CompanyRepository } from "../persistence/companyRepository";
import type { FormationRequestRecord } from "../persistence/formationRepository";
import {
  type Deployment,
  type LegalBodyPublicFinders,
  type LegalBodyRecord,
  type LegalBodyRepository,
  PUBLIC_ROW_STATES,
} from "../persistence/legalBodyRepository";
import type {
  LegalBodyStatementRepository,
  StatementEvidence,
} from "../persistence/legalBodyStatementRepository";
import { calendarDateOfUtcMidnight, wyomingDate } from "../util/wyomingCalendar";
import {
  type Attestation,
  deriveAttestationState,
  filedCompanyNames,
  publicCompanyNames,
} from "./attestation";
import { type FilingFacts, filingFacts } from "./filings";
import { CUSTOMER_PROVIDER, type CompanySource } from "./provider";
import {
  type LegalBodyStatement,
  type SignedStatementJson,
  StatementIntegrityError,
  assembleStatement,
  claimsHash,
  signStatement,
} from "./publicStatement";
import type { Standing } from "./standing";

/**
 * THE STATEMENT SERVICE: what Novi states, signed, about the legal body of an agent, found by the
 * agent's id or by an address, read fresh on every call. The public routes and the transparency
 * list are thin callers of it.
 *
 * NOTHING IS SIGNED THAT WAS NOT OBSERVED. Every chain fact of a statement is read at one block, by
 * one snapshot of the chain port (which believes no stale head), and the code reads are pinned to
 * that block. A chain read or a signature that fails answers `unknown`: nothing is signed and
 * nothing is logged. A database read that fails throws, and the caller answers that it could not
 * check. No failure is ever turned into an answer about the body.
 *
 * ONLY A BODY WITH A PUBLIC ROW IS STATED: a row of this chain and factory, in `deployed`,
 * `linked`, `broken` or `superseded`, that was linked once or that the chain links now. A body the
 * chain links with no such row gets no statement, and an ops line.
 *
 * THE GUARDIAN IS THE FACTORY'S: the "guardian verified" flags speak of the guardian the row
 * records, the wallet the World row and the identity record are about. Each statement reads the
 * guardian the factory records for the body in its own snapshot; once a change of guardian has
 * completed, the two differ, the standing reads `inactive` and both flags are false. ONCE CHANGED,
 * CHANGED FOR GOOD: once the reader of the factory's changes has noted the completed change on the
 * order (`guardianChangeNoted`), the standing stays `inactive` and both flags stay false, even if
 * the guardian goes back to the row's wallet.
 *
 * BY ADDRESS, THE DATABASE IS NEVER BELIEVED ALONE: an address is answered for an agent only when
 * the agent's wallet, read fresh, is that address, and again at the statement's own block. A legal
 * body's own address is answered only with the statement of the row's agent, made fresh, and only
 * while that statement names that address.
 *
 * Every list read is bounded, and an agent or an address with no candidate row costs no chain read.
 *
 * Ops lines carry ids, enums and error NAMES only: never a name of a person or a company, a filing
 * number, an address, or an error's text, which can quote any of them.
 */

export interface LegalBodyStatementDeps {
  repo: LegalBodyRepository & LegalBodyPublicFinders;
  statements: LegalBodyStatementRepository;
  companies: CompanyRepository;
  checks: CompanyCheckRepository;
  declarations: CompanyDeclarationRepository;
  /** A company's formation steps, as the order doors read them: whether the State has filed a
   *  company Novi formed (`companyFiled`), and whether the IRS issued its EIN (`einIssued`). A
   *  customer's company has none, and they are never read for one. */
  formationSteps: (companyId: string) => FormationRequestRecord[];
  world: WorldIdDeps | undefined;
  /** The guardian identity record, read on production only, for the unsigned
   *  `guardianIdentityVerified` fact; a sandbox never reads it, nor a statement whose body the
   *  factory records another guardian for than the row does, or whose order notes a completed
   *  change of guardian. */
  identity: IdentityDeps | undefined;
  chain: StatementChainPort;
  deployment: Deployment;
  identityRegistry: Address;
  environment: "sandbox" | "production";
  /** The attestor: the account of the deployment's attestation key, and of no other role. */
  signer: LocalAccount;
  /** The public lookup's shared read budget, the same instance. The routes spend it; this module
   *  does not. */
  readBudget: { take(): boolean };
  network: "testnet" | "mainnet";
  /** `statementBase` ends with "/legal-bodies/by-agent/". `actForm` is the address of the form of
   *  an agent's signed act on the same public base, ending with "/legal-bodies/act-form/1": the
   *  Charter block names it, and the statement does not. */
  links: { transparency: string; statementBase: string; actForm: string };
  /** The clock, in milliseconds. Defaults to `Date.now`. */
  now?: () => number;
}

export type StatementOutcome =
  | { kind: "none" }
  | {
      kind: "unknown";
      agentId: string | null;
      stage: "snapshot" | "code" | "sign";
      errorName: string;
    }
  | {
      kind: "statement";
      agentId: string;
      legalBodyId: string;
      publicId: string;
      standing: Standing;
      statement: SignedStatementJson;
      /** Not signed: whether the guardian's identity record is verified at the statement's issue,
       *  on production; always false on a sandbox. The lookup by agent states it beside the
       *  statement until statement v3 signs it. */
      guardianIdentityVerified: boolean;
      /** Not signed: the code the body runs and the upgrade waiting for it, read at the
       *  statement's block. The lookup by agent states it beside the statement, on every
       *  environment, until a later statement version signs it. */
      bodyCode: BodyCodeView;
    };

/**
 * The code a legal body runs, as an answer states it: `fixed` for a body whose code nothing can
 * replace, `versioned` for a body that runs a version its factory lists and can move to a later
 * one only with its guardian's signature, after its delay. Numbers and addresses in their JSON
 * form: the versions and the times are small enough for a JSON number, the addresses checksummed.
 */
export type BodyCodeView =
  | { kind: "fixed" }
  | {
      kind: "versioned";
      version: number;
      /** EIP-55. */
      implementation: Address;
      pendingUpgrade: null | {
        version: number;
        /** EIP-55. */
        implementation: Address;
        /** Unix seconds: the first second the upgrade may execute. */
        executableAt: number;
        /** Unix seconds: the last second the upgrade may execute. */
        lapsesAt: number;
        state: PendingUpgradeState;
      };
    };

/**
 * Where a recorded upgrade stands at a block: `waiting` for its delay to pass, `executable` by
 * anyone now, `lapsed` past its window, `withdrawn` because its version was withdrawn. Only an
 * `executable` upgrade can move the body; the other three stay recorded until a new schedule or a
 * cancel replaces them.
 */
export type PendingUpgradeState = "waiting" | "executable" | "lapsed" | "withdrawn";

/**
 * The state of `pending` at a block whose timestamp is `blockTimestamp`, by the factory's own
 * checks in `executeLegalBodyUpgrade`, in this order: a withdrawn version first, then a window that
 * has passed (`blockTimestamp > lapsesAt`), then a delay still running
 * (`blockTimestamp < executableAt`). Both ends of the window are executable.
 */
export function pendingUpgradeState(
  pending: Pick<PendingBodyUpgrade, "executableAt" | "lapsesAt" | "withdrawn">,
  blockTimestamp: bigint,
): PendingUpgradeState {
  if (pending.withdrawn) return "withdrawn";
  if (blockTimestamp > pending.lapsesAt) return "lapsed";
  if (blockTimestamp < pending.executableAt) return "waiting";
  return "executable";
}

/** `code` as an answer states it (see {BodyCodeView}), its pending upgrade's state at
 *  `blockTimestamp`. */
export function bodyCodeView(code: BodyCode, blockTimestamp: bigint): BodyCodeView {
  if (code.kind === "fixed") return { kind: "fixed" };
  const pending = code.pendingUpgrade;
  return {
    kind: "versioned",
    version: Number(code.version),
    implementation: getAddress(code.implementation),
    pendingUpgrade:
      pending === null
        ? null
        : {
            version: Number(pending.version),
            implementation: getAddress(pending.implementation),
            executableAt: Number(pending.executableAt),
            lapsesAt: Number(pending.lapsesAt),
            state: pendingUpgradeState(pending, blockTimestamp),
          },
  };
}

/** The stage of a statement that reads the chain, or signs. */
type Stage = "snapshot" | "code" | "sign";

/** The most rows of one agent a statement chooses from: the body on its way, then the latest
 *  linked stretches, the current one first (the order of `listPublicByAgent`). */
const ROWS_PER_AGENT = 4;
/** The most candidate agents an address is checked for. */
const IDS_PER_ADDRESS = 5;
/** The most of them a statement is made for. */
const STATED_PER_ADDRESS = 3;

const UINT256_MAX = 2n ** 256n - 1n;
/** A decimal of at most 78 digits, with no sign, no space and no leading zero. */
const CANONICAL_AGENT_ID = /^(0|[1-9][0-9]{0,77})$/;

/** The route's rule and the service's: `^(0|[1-9][0-9]{0,77})$` and at most 2^256 − 1. */
export function isCanonicalAgentId(value: string): boolean {
  return (
    typeof value === "string" && CANONICAL_AGENT_ID.test(value) && BigInt(value) <= UINT256_MAX
  );
}

/** A chain read, or the signature, that failed, with the error behind it as its `cause`: the
 *  statement ends unsigned, as `unknown`. */
class StageFailed extends Error {
  constructor(
    readonly stage: Stage,
    cause: unknown,
  ) {
    super(`legal-body statement: the ${stage} stage failed`, { cause });
    this.name = "StageFailed";
  }
}

/** A row no statement is made about: the chain disagrees with it, or it is not one this
 *  deployment states. The statement ends unsigned, as `none`. `problem` is a code, never a value. */
class RowRefused extends Error {
  constructor(
    readonly legalBodyId: string,
    readonly problem: string,
  ) {
    super(`legal-body statement refused: ${problem}`);
    this.name = "RowRefused";
  }
}

/** A snapshot that does not hold exactly the agent and the bodies asked for: a failed read. */
class IncompleteSnapshotError extends Error {
  constructor() {
    super("the statement snapshot does not hold the agent and the bodies asked for");
    this.name = "IncompleteSnapshotError";
  }
}

/** `run`, any failure of it a failure of `stage`. */
async function attempt<T>(stage: Stage, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw new StageFailed(stage, e);
  }
}

/** The one thing of an error an ops line or an answer carries: its message can quote a node's URL,
 *  a key inside it, or an address. */
const nameOf = (e: unknown): string => (e instanceof Error ? e.name : "not_an_error");

/**
 * What a failed read's errors say beneath the outer name, flat, as its ops line carries it: the
 * names down the chain, then one of each fact, from the deepest error that has it (the one nearest
 * the node). Never an error's message, which quotes the node's URL and the request.
 */
export type ErrorFacts = {
  /** The error's name, then each `cause`'s that is an `Error`, at most {ERROR_CHAIN_LIMIT}. */
  errorNames: string[];
  /** A JSON-RPC error's code (as `-32005`), or a system error's (as `ECONNRESET`). */
  errorCode?: number | string;
  /** The HTTP status the node's server answered. */
  httpStatus?: number;
  /** The node's own words, from an error with a JSON-RPC code: remote text, cleaned (`cleaned`). */
  nodeSaid?: string;
  /** What a contract reverted with: its reason, or else its custom error's name. The reason can be
   *  the node's text too (viem sets it from the node's message when no revert data came back), so
   *  it is cleaned the same way. */
  revert?: string;
};

/** How many errors down a chain are named, and how long a remote text may be. */
const ERROR_CHAIN_LIMIT = 12;
/** How far a chain is walked for its facts and its URLs: a bound against a pathological chain. */
const ERROR_CHAIN_WALK_BOUND = 64;
const ERROR_TEXT_CHARS = 120;

/** The fields read off an error of the chain: viem's, and a system error's `code`. */
type ErrorFields = Error & {
  code?: unknown;
  status?: unknown;
  details?: unknown;
  reason?: unknown;
  data?: unknown;
  url?: unknown;
};

/** The shortest path segment or query value taken for a possible key: a provider's key is far
 *  longer, and a short segment such as `v2` or `rpc` is a word a node's text may hold. */
const KEY_LIKE_CHARS = 8;

const escapedForRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Every part of the node URLs the chain names that could be a secret, longest first: each URL
 * whole, its host, its user and password, and of key length ({KEY_LIKE_CHARS} or more) its host's
 * labels, its path segments and its query values, each as written and decoded. Shorter segments
 * and values are kept: they are words such as `v2`, not keys. viem's `HttpRequestError`, `RpcRequestError` and `TimeoutError` carry the
 * URL they called (`url`), so this does not depend on the node writing it with its scheme.
 */
function urlPartsOf(urls: readonly string[]): string[] {
  const parts = new Set<string>();
  const add = (part: string, min: number): void => {
    for (const p of [part, safeDecode(part)]) if (p.length >= min) parts.add(p);
  };
  for (const raw of urls) {
    add(raw, 1);
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    add(url.host, 1);
    add(url.hostname, 1);
    // Some providers put the key in a label of the host.
    for (const label of url.hostname.split(".")) add(label, KEY_LIKE_CHARS);
    add(url.username, 1);
    add(url.password, 1);
    for (const segment of url.pathname.split("/")) add(segment, KEY_LIKE_CHARS);
    // The query's values as written (`add` also takes each decoded): `searchParams` only gives
    // them decoded, and a node may echo a key as it was sent.
    for (const pair of url.search.replace(/^\?/, "").split("&"))
      add(pair.slice(pair.indexOf("=") + 1), KEY_LIKE_CHARS);
  }
  return [...parts].sort((a, b) => b.length - a.length);
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** A remote text as an ops line may carry it: each part of the node's URL taken out wherever it
 *  appears, then any URL at all, anything SSN-shaped (`redactPii`), on one line, cut short. */
function cleaned(text: string, urlParts: readonly string[]): string {
  let out = text;
  for (const part of urlParts) out = out.replace(new RegExp(escapedForRegExp(part), "gi"), "<url>");
  out = out
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
    .replace(/\s+/g, " ")
    .trim();
  return redactPii(out).slice(0, ERROR_TEXT_CHARS);
}

/**
 * The facts of `failure` and the errors beneath it (`cause`, while each is an `Error`): the names
 * of the first {ERROR_CHAIN_LIMIT}, and from the deepest error that has each, the code a node or the
 * system gave it, the HTTP status, the node's own words beside a JSON-RPC code (viem's `details`
 * of such an error is the node's error message), and a contract's revert. `details` beside no
 * JSON-RPC code is never read: there it can be an HTTP body or a fetch error, quoting the URL.
 * The URLs of the whole chain are gathered first, so every text is cleaned of all of them.
 */
export function errorFactsOf(failure: unknown): ErrorFacts {
  // The whole chain, each error once (a loop ends it), up to a bound no real chain nears: the
  // facts and the URLs come from all of it, only the names are cut at {ERROR_CHAIN_LIMIT}.
  const chain: ErrorFields[] = [];
  const seen = new Set<unknown>();
  for (let e: unknown = failure; e instanceof Error && !seen.has(e); e = e.cause) {
    if (chain.length === ERROR_CHAIN_WALK_BOUND) break;
    seen.add(e);
    chain.push(e as ErrorFields);
  }
  const urlParts = urlPartsOf(
    chain.flatMap((e) => (typeof e.url === "string" && e.url !== "" ? [e.url] : [])),
  );

  const facts: ErrorFacts = {
    errorNames: chain.slice(0, ERROR_CHAIN_LIMIT).map((e) => e.name),
  };
  for (const e of [...chain].reverse()) {
    const { code, status, details } = e;
    const jsonRpcCode = typeof code === "number" && Number.isInteger(code);
    if (facts.errorCode === undefined) {
      if (jsonRpcCode) facts.errorCode = code;
      else if (typeof code === "string" && /^[A-Z][A-Z0-9_]{0,39}$/.test(code))
        facts.errorCode = code;
    }
    if (facts.httpStatus === undefined && typeof status === "number" && Number.isInteger(status))
      facts.httpStatus = status;
    if (
      facts.nodeSaid === undefined &&
      jsonRpcCode &&
      typeof details === "string" &&
      details !== ""
    )
      facts.nodeSaid = cleaned(details, urlParts);
    if (facts.revert === undefined && e.name === "ContractFunctionRevertedError") {
      // The reason first: a `require` with a message decodes as the error `Error`, whose name says
      // nothing; a custom error has no reason, and its name is what it says.
      const decoded = e.data as { errorName?: unknown } | undefined;
      const revert =
        typeof e.reason === "string" && e.reason !== ""
          ? e.reason
          : typeof decoded?.errorName === "string" && decoded.errorName !== ""
            ? decoded.errorName
            : undefined;
      if (revert !== undefined) facts.revert = cleaned(revert, urlParts);
    }
  }
  return facts;
}

/** How often a limited line is written again for the same key, in this process. */
const LIMITED_LINE_EVERY_MS = 60 * 60 * 1000;
/** How many keys a limited line remembers; the oldest is forgotten first. */
const LIMITED_LINE_KEYS_REMEMBERED = 1024;

/**
 * The limit of a line that every request about one thing would write again: due at once for a key,
 * then at most once an hour per key in this process, remembering the last
 * {LIMITED_LINE_KEYS_REMEMBERED} keys. Each line has a limit, and so keys, of its own.
 */
class LineLimit {
  /** Key → when its line was last written, oldest first. */
  private readonly writtenAt = new Map<string, number>();

  /** Whether the line of `key` is to be written at `now`; if so, `now` is remembered for it. */
  due(key: string, now: number): boolean {
    const last = this.writtenAt.get(key);
    if (last !== undefined && now - last < LIMITED_LINE_EVERY_MS) return false;
    this.writtenAt.delete(key);
    this.writtenAt.set(key, now);
    if (this.writtenAt.size > LIMITED_LINE_KEYS_REMEMBERED) {
      const oldest = this.writtenAt.keys().next().value;
      if (oldest !== undefined) this.writtenAt.delete(oldest);
    }
    return true;
  }

  forget(): void {
    this.writtenAt.clear();
  }
}

/** Keyed by `body:check`. */
const codeMismatchLines = new LineLimit();
/** Keyed by the legal body's id. */
const guardianDiffersLines = new LineLimit();

/**
 * The error line of a body whose own code is not what its factory records: written at once, then
 * at most once an hour per body and check in this process. Every request about such a body answers
 * unknown and writes the statement's own line; this one says what is wrong with the body, and an
 * hour keeps a lasting mismatch visible without a line per request. The page is the monitor's
 * (`legal_body_code_mismatch`, CRITICAL, once per body and code seen).
 */
function codeMismatchLine(body: Address, check: "runtime" | "implementation", now: number): void {
  if (!codeMismatchLines.due(`${body.toLowerCase()}:${check}`, now)) return;
  opsLog("legal_body_code_mismatch", { level: "error", body, check });
}

/**
 * The warn line of a legal body whose guardian on the factory's record is not the guardian its row
 * records, so its statements no longer call the guardian verified: written at once, then at most
 * once an hour per legal body in this process, as the mismatch line is, so a busy lookup does not
 * flood the log. It holds the legal body's id only: never a wallet.
 */
function guardianDiffersLine(legalBodyId: string, now: number): void {
  if (!guardianDiffersLines.due(legalBodyId, now)) return;
  opsLog("legal_body_guardian_differs", { level: "warn", legalBodyId });
}

/** Forgets every mismatch line written. For tests, which run many cases in one process. */
export function forgetCodeMismatchLines(): void {
  codeMismatchLines.forget();
}

/** Forgets every line written of a guardian that differs. For tests, as above. */
export function forgetGuardianDiffersLines(): void {
  guardianDiffersLines.forget();
}

/** The deps' clock, in milliseconds. */
const nowOf = (deps: LegalBodyStatementDeps): number => (deps.now ?? Date.now)();

function unavailable(
  agentId: string | null,
  stage: Stage,
  failure: unknown,
  now: number,
): StatementOutcome {
  const errorName = nameOf(failure);
  // The errors beneath the name, when they say more than it: why the node refused (a code, a
  // status, its own words) is there, and the name alone cannot tell a node that lags from one
  // that throttles or a call that reverts.
  const facts = errorFactsOf(failure);
  const saysMore = facts.errorNames.length > 1 || Object.keys(facts).length > 1;
  opsLog("legal_body_statement_unavailable", { stage, errorName, ...(saysMore ? facts : {}) });
  // A body that is not the proxy its factory creates, or that runs other code than the factory
  // records: unlike a failed read, it points at the body itself, so it is said once more, as an
  // error, at most once an hour.
  if (failure instanceof LegalBodyCodeMismatchError)
    codeMismatchLine(failure.body, failure.check, now);
  return { kind: "unknown", agentId, stage, errorName };
}

/** The ops line of a row no statement is made about: the row's id and the problem's code. */
function refusedLine(e: RowRefused): void {
  opsLog("legal_body_statement_integrity", { legalBodyId: e.legalBodyId, problem: e.problem });
}

/** A row in a public state, with the fields the table's CHECKs require there. */
type PublicRow = LegalBodyRecord & {
  bodyAddress: Address;
  agentId: string;
  identityOwner: Address;
  oaManifestHash: Hex;
  oaManifestVersion: number;
};

/** The row, narrowed; refused as `row_incomplete` when a field the CHECKs require is missing
 *  (unreachable while they hold). */
function publicRow(r: LegalBodyRecord): PublicRow {
  const { bodyAddress, agentId, identityOwner, oaManifestHash, oaManifestVersion } = r;
  if (
    bodyAddress === null ||
    agentId === null ||
    identityOwner === null ||
    oaManifestHash === null ||
    oaManifestVersion === null
  )
    throw new RowRefused(r.legalBodyId, "row_incomplete");
  return { ...r, bodyAddress, agentId, identityOwner, oaManifestHash, oaManifestVersion };
}

/** A row of this chain and factory in a public state (`PUBLIC_ROW_STATES`, the list the public
 *  finders select by). */
function isPublicRowOf(d: Deployment, r: LegalBodyRecord): boolean {
  return (
    r.chainId === d.chainId &&
    isAddressEqual(r.factory, d.factory) &&
    PUBLIC_ROW_STATES.includes(r.bindingState)
  );
}

/** The agents, each a canonical decimal id, and the bodies to read for each, read at one block.
 *  The answer must hold exactly those agents and those bodies, in order; anything else is a failed
 *  read. */
function snapshotAt(
  chain: StatementChainPort,
  asked: readonly { agentId: string; bodies: readonly Address[] }[],
): Promise<StatementSnapshot> {
  return attempt("snapshot", async () => {
    const snap = await chain.readStatementSnapshot(
      asked.map((a) => ({ agentId: BigInt(a.agentId), bodies: a.bodies })),
    );
    const holdsAll =
      snap.agents.length === asked.length &&
      asked.every((a, i) => {
        const agent = snap.agents[i];
        return (
          agent !== undefined &&
          agent.agentId === BigInt(a.agentId) &&
          agent.bodies.length === a.bodies.length &&
          agent.bodies.every((b, j) => isAddressEqual(b.body, a.bodies[j] as Address))
        );
      });
    if (!holdsAll) throw new IncompleteSnapshotError();
    return snap;
  });
}

/** One agent and its bodies, read at one block (see `snapshotAt`). */
async function snapshotOf(
  chain: StatementChainPort,
  agentId: string,
  bodies: readonly Address[],
): Promise<{ blockNumber: bigint; blockTimestamp: bigint; agent: AgentSnapshot }> {
  const snap = await snapshotAt(chain, [{ agentId, bodies }]);
  // `snapshotAt` answered: the snapshot holds exactly the one agent asked for.
  return {
    blockNumber: snap.blockNumber,
    blockTimestamp: snap.blockTimestamp,
    agent: snap.agents[0] as AgentSnapshot,
  };
}

/**
 * The statement about the agent's legal body, read fresh.
 *
 *  1. An agent id that is not canonical (`isCanonicalAgentId`): `none`.
 *  2. The agent's public rows of this deployment, at most 4. None: `none`, with no chain read. A
 *     row missing a field its state requires is refused (`row_incomplete`).
 *  3. One snapshot: the agent and every candidate's body, at one block.
 *  4. The row: when the chain links a body, the candidate holding it; failing that, the row of
 *     this deployment recorded for that body in a public state, whose body is read again in a
 *     snapshot of its own so every fact is of one block; failing that, `none` and an ops line.
 *     When the chain links nothing, the most recent linked stretch: the first candidate ever
 *     linked, or `none`. A body never linked is stated only while the chain links it.
 *  5. The codes at the identity owner the factory records for the body (after a re-link, the
 *     identity's new owner, whom the row does not record) and at the agent's wallet, at the
 *     snapshot's block (no read for the zero wallet, one for a wallet that is that owner), then
 *     the code the body runs and the upgrade waiting for it, at the same block. A body the factory
 *     records no owner for is refused (`not_ours`) before anything more is read.
 *  6. The recorded facts, each row read once, with the guardian the factory records for the body
 *     in the same snapshot and whether the order notes a completed change of guardian
 *     (`recordedFacts`).
 *  7. The statement, assembled and signed. A row the chain disagrees with, or a company this
 *     deployment does not state, is refused, unsigned: `none` and an ops line.
 *  8. The log: one row per distinct set of claims. A failed write is an ops line, and the
 *     statement still stands: the signature proves what was signed.
 *
 * A chain read or a signature that fails answers `unknown`, unsigned and unlogged. A database read
 * that fails throws.
 */
export async function statementForAgent(
  deps: LegalBodyStatementDeps,
  agentId: string,
): Promise<StatementOutcome> {
  if (!isCanonicalAgentId(agentId)) return { kind: "none" };
  try {
    return await stateAgent(deps, agentId);
  } catch (e) {
    if (e instanceof StageFailed) return unavailable(agentId, e.stage, e.cause, nowOf(deps));
    if (e instanceof RowRefused) {
      refusedLine(e);
      return { kind: "none" };
    }
    throw e;
  }
}

/** Steps 2 to 4 of `statementForAgent`: the row, and the one block its chain facts are read at. */
async function stateAgent(
  deps: LegalBodyStatementDeps,
  agentId: string,
): Promise<StatementOutcome> {
  const listed = deps.repo.listPublicByAgent(deps.deployment, agentId, ROWS_PER_AGENT);
  if (listed.length === 0) return { kind: "none" };
  const candidates = listed.map(publicRow);

  let { blockNumber, blockTimestamp, agent } = await snapshotOf(
    deps.chain,
    agentId,
    candidates.map((r) => r.bodyAddress),
  );
  let row: PublicRow | undefined;
  const linked = agent.linked;
  if (linked !== undefined) {
    // By the address the chain links, never by a place in the listing.
    row = candidates.find((r) => isAddressEqual(r.bodyAddress, linked));
    if (row === undefined) {
      // The owner can point back at an older body before the binding check has recorded it.
      const recorded = deps.repo.findByBodyAddress(deps.deployment.chainId, linked);
      if (recorded === undefined || !isPublicRowOf(deps.deployment, recorded)) {
        opsLog("legal_body_statement_unlisted_body", { agentId });
        return { kind: "none" };
      }
      row = publicRow(recorded);
      ({ blockNumber, blockTimestamp, agent } = await snapshotOf(deps.chain, agentId, [linked]));
    }
  } else {
    row = candidates.find((r) => r.pointerSeenAt !== null);
    if (row === undefined) return { kind: "none" };
  }
  const bodyAddress = row.bodyAddress;
  const body = agent.bodies.find((b) => isAddressEqual(b.body, bodyAddress));
  // Unreachable: the snapshot that answered holds the row's body.
  if (body === undefined) throw new StageFailed("snapshot", new IncompleteSnapshotError());
  return stateRow(deps, agentId, row, { blockNumber, blockTimestamp, agent, body });
}

/** Steps 5 to 8 of `statementForAgent`, for the chosen row. */
async function stateRow(
  deps: LegalBodyStatementDeps,
  agentId: string,
  row: PublicRow,
  observed: {
    blockNumber: bigint;
    blockTimestamp: bigint;
    agent: AgentSnapshot;
    body: BodySnapshot;
  },
): Promise<StatementOutcome> {
  const { blockNumber, blockTimestamp, agent, body } = observed;
  const creator = body.creator;
  if (creator === undefined) throw new RowRefused(row.legalBodyId, "not_ours");
  const wallet = agent.agentWallet;
  const { ownerCode, walletCode, code } = await attempt("code", async () => {
    const ownerCode = await deps.chain.codeKind(creator, blockNumber);
    const walletCode: CodeKind = isAddressEqual(wallet, zeroAddress)
      ? "none"
      : isAddressEqual(wallet, creator)
        ? ownerCode
        : await deps.chain.codeKind(wallet, blockNumber);
    // The body's own code, at the same block: stated beside the statement, never signed in it.
    const code = await deps.chain.bodyCode(body.body, blockNumber);
    return { ownerCode, walletCode, code };
  });

  const facts = recordedFacts(deps, row, body.guardian);
  const statement = assembled(
    deps,
    row,
    { blockNumber, agent, body, ownerCode, walletCode },
    facts,
  );
  const signed = await attempt("sign", () => signStatement(statement, deps.signer));

  try {
    deps.statements.appendIfChanged({
      legalBodyId: row.legalBodyId,
      chainId: deps.chain.chainId,
      factory: deps.chain.factory,
      agentId,
      agentWallet: wallet,
      attestor: deps.signer.address,
      standing: statement.standing,
      claimsHash: claimsHash(statement),
      observedAtBlock: Number(blockNumber),
      issuedAt: facts.issuedAt,
      evidence: facts.evidence,
    });
  } catch (e) {
    opsLog("legal_body_statement_log_failed", {
      legalBodyId: row.legalBodyId,
      errorName: nameOf(e),
    });
  }
  opsLog("legal_body_statement", {
    agentId,
    standing: statement.standing,
    bindingState: statement.bindingState,
  });
  return {
    kind: "statement",
    agentId,
    legalBodyId: row.legalBodyId,
    publicId: row.publicId,
    standing: statement.standing,
    statement: signed,
    guardianIdentityVerified: facts.guardianIdentityVerified,
    // A scheduled upgrade moves nothing in the body until it executes, so the standing ignores it.
    bodyCode: bodyCodeView(code, blockTimestamp),
  };
}

/** What the deployment recorded about a row: its company, its body and its guardian. */
interface RecordedFacts {
  provider: string;
  attestation: Attestation;
  names: { legalName: string; filingNumber: string } | null;
  filing: FilingFacts;
  /** For a company Novi formed, the IRS issued its EIN; false for a customer's own company. */
  einIssued: boolean;
  guardianHumanVerified: boolean;
  /** Not signed (statement v3 will sign it): on production, whether the guardian's identity record
   *  is verified at the issue. */
  guardianIdentityVerified: boolean;
  /** The order notes a completed change of guardian: the standing reads `inactive`, for good. */
  guardianChangeNoted: boolean;
  /** Unix seconds: the statement's issue, the day the filing facts are counted on. */
  issuedAt: number;
  /** The ids and values the claims rest on, for the log. */
  evidence: StatementEvidence;
}

/**
 * The recorded facts of a row, EACH ROW READ ONCE, in this order, so the attestation, the names
 * and the filing facts all rest on the same reads:
 *  - the company: refused when missing (`company_missing`), and, for a company Novi formed, when
 *    it was formed for agents (`unsupported_purpose`): such a company never stands behind a legal
 *    body. Both before anything more is read;
 *  - its latest check: a revocation revokes any company; a pass establishes a customer's own;
 *  - for a company Novi formed only, its formation steps: whether the State filed it, and whether
 *    the IRS issued its EIN. A customer's company has none, and they are never read for one;
 *  - the body's first `revoked` event, if any: that one row, never the body's whole event log;
 *  - the attestation, from those reads, as the attestation's own rule derives it: a customer's
 *    company by its passed check, a formed one by its confirmed filing; paid once the company is
 *    `ready`. No control check is ever made of a formed company;
 *  - the names a public surface may show: a customer's from the declaration and that same check
 *    (`publicCompanyNames`); a formed company's from its row (`filedCompanyNames`, the rule
 *    `companyNamesForOrder` applies), and only once the State filed it and while it is not
 *    abandoned. That rule reads the row alone, eligible or not, so these two gates are kept here;
 *  - the filing facts on the Wyoming date of the issue: a customer's from the formation date and
 *    the last annual report of the latest check when it is a pass; a formed company's from the
 *    date the State filed it (`filed_at`, the day doola reported, stored at its UTC midnight) once
 *    the filing is confirmed, with no report recorded (`formedOn`: a filed company whose `filed_at`
 *    is missing or not such a date reads `unverified`, and writes an ops line);
 *  - whether the order notes a completed change of guardian (`guardianChangeNoted`), and whether
 *    `chainGuardian`, the guardian the factory records for the body in the statement's own
 *    snapshot (`bodyRecord`), is the guardian the row records, in any letter case. When it is
 *    not, a change of guardian has completed, and one limited line names the legal body
 *    (`guardianDiffersLine`). When it is not, or the change is noted (a wallet changed away and
 *    back), the records below are not known to be about the wallet that guards the body: both
 *    flags are false, and neither the World row nor the identity record is read. Otherwise both
 *    are read as below;
 *  - on production, whether the guardian's identity record is verified at the issue
 *    (`currentRecord`) and is the person of the account's current World row (`agreesWithWorld`):
 *    false when the tenant has no record, the record is another person's, or the record is not
 *    wired on this deployment. A sandbox never reads it, and states false. Not signed: the lookup
 *    by agent states it beside the statement;
 *  - whether the guardian is a verified human (`publicHumanVerified`), where an account Novi
 *    Corpus admits without World ID counts on production only while that identity record stands
 *    and a provider's adapter wrote it. A failed read of it throws: it says nothing about the
 *    guardian.
 * A database read that fails throws.
 */
function recordedFacts(
  deps: LegalBodyStatementDeps,
  row: PublicRow,
  chainGuardian: Address,
): RecordedFacts {
  const company = deps.companies.find(row.companyId);
  if (company === undefined) throw new RowRefused(row.legalBodyId, "company_missing");
  const customer = company.provider === CUSTOMER_PROVIDER;
  if (!customer && company.purposeKind !== "legal_body")
    throw new RowRefused(row.legalBodyId, "unsupported_purpose");
  const latest = deps.checks.latest(row.companyId);
  const steps = customer ? [] : deps.formationSteps(row.companyId);
  const filed = !customer && companyFiled(steps);
  const revocationEventId = deps.repo.firstRevocationEventId(row.legalBodyId);
  const attestation = deriveAttestationState({
    provider: company.provider,
    latestCheck: latest,
    formationFiled: filed,
    paid: company.status === "ready",
    bodyRevoked: revocationEventId !== null,
  });
  const names = customer
    ? publicCompanyNames(deps.declarations.find(row.companyId), latest)
    : filed && company.status !== "abandoned"
      ? filedCompanyNames(company)
      : null;
  // A pass is the evidence of a customer's company only: a formed company's facts are its own.
  const passed = customer && latest?.result === "passed" ? latest : undefined;
  const lastReport =
    passed?.lastReportPeriod === undefined
      ? null
      : { period: passed.lastReportPeriod, filedOn: passed.lastReportFiledOn ?? null };
  const nowMs = (deps.now ?? Date.now)();
  const issuedAt = Math.floor(nowMs / 1000);
  const filing = filingFacts({
    formationDate: customer
      ? (passed?.formationDate ?? null)
      : filed
        ? formedOn(row, company)
        : null,
    lastReport,
    today: wyomingDate(issuedAt),
  });
  // "The guardian is a verified human" is false while we do not know who holds the wallet that now
  // guards the body, and for good once a completed change is noted: the wallet changed hands once.
  const guardianChangeNoted = deps.repo.guardianChangeNoted(row.legalBodyId);
  const guardianDiffers = !isAddressEqual(chainGuardian, row.guardian);
  if (guardianDiffers) guardianDiffersLine(row.legalBodyId, nowMs);
  const guardianKnown = !guardianDiffers && !guardianChangeNoted;
  // On the statement's own clock, so the fact is of the instant the statement is issued at. The
  // record is keyed by the checksummed tenant id, and the repository refuses any other spelling:
  // a row an older version stored unchecksummed must not make the answer throw. A record of
  // another person than the account's current World row does not count (`agreesWithWorld`), nor
  // a test record (written on a sandbox, or synthetic) on production.
  const identityTenant = getAddress(legacyWalletOf(row.tenantId));
  const record =
    guardianKnown && deps.environment === "production" && deps.identity !== undefined
      ? currentRecord(deps.identity.repo, identityTenant, nowMs, deps.environment)
      : undefined;
  const guardianIdentityVerified =
    record !== undefined && agreesWithWorld(record, deps.world, identityTenant);
  // The one rule of every public "verified human" (`publicHumanVerified`): the record of an account
  // Novi Corpus admits without World ID counts on production only while the record above stands
  // and a provider's adapter wrote it (`exceptionCountsInPublic`). Read only while the guardian is
  // known, as the record above is.
  const human = guardianKnown
    ? realHumanState(deps.world, row.tenantId, deps.environment)
    : undefined;
  const guardianHumanVerified =
    human?.ok === true &&
    publicHumanVerified(human.verification, () =>
      exceptionCountsInPublic(
        deps.environment,
        guardianIdentityVerified && record?.operator === null,
      ),
    );
  return {
    provider: company.provider,
    attestation,
    names,
    filing,
    einIssued: !customer && einIssued(steps),
    guardianHumanVerified,
    guardianIdentityVerified,
    guardianChangeNoted,
    issuedAt,
    evidence: {
      checkId: passed?.checkId ?? null,
      revocationEventId,
      companyStatus: company.status,
      humanVerified: guardianHumanVerified,
      identityVerified: guardianIdentityVerified,
      humanBasis: humanBasisOf(
        human?.ok === true ? human.verification : undefined,
        guardianHumanVerified,
      ),
    },
  };
}

/**
 * The date the State filed a formed company whose filing is confirmed: the calendar date its
 * `filed_at` stores (the day doola reported, kept at its UTC midnight), or null when `filed_at` is
 * missing (doola reported no date with the filing) or is not such a date. A null makes the filing
 * facts `unverified`, so the standing reads `unknown`, and writes one ops line naming the body, the
 * company and the reason's code, never the stored value, so an operator knows why. Like this
 * module's other lines but two it is written by every statement and listing that reads it: the
 * module limits only the lines of a body's code mismatch (`codeMismatchLine`) and of a guardian
 * that differs (`guardianDiffersLine`), the statement routes spend the shared read budget, and
 * `/transparency` computes its listing at most once per its ten-second cache.
 */
function formedOn(row: PublicRow, company: CompanyRecord): string | null {
  const date = company.filedAt === null ? null : calendarDateOfUtcMidnight(company.filedAt);
  if (date === null)
    opsLog("legal_body_statement_filing_date_unusable", {
      level: "warn",
      legalBodyId: row.legalBodyId,
      companyId: row.companyId,
      problem: company.filedAt === null ? "filed_at_missing" : "filed_at_not_a_stored_date",
    });
  return date;
}

/** The statement, unsigned, from one block's chain facts and the row's recorded facts. The chain
 *  and the factory are the chain port's: what was observed. A refusal of the assembly refuses the
 *  row. */
function assembled(
  deps: LegalBodyStatementDeps,
  row: PublicRow,
  chainFacts: {
    blockNumber: bigint;
    agent: AgentSnapshot;
    body: BodySnapshot;
    ownerCode: CodeKind;
    walletCode: CodeKind;
  },
  facts: RecordedFacts,
): LegalBodyStatement {
  try {
    return assembleStatement({
      chainId: deps.chain.chainId,
      identityRegistry: deps.identityRegistry,
      factory: deps.chain.factory,
      row,
      agent: chainFacts.agent,
      body: chainFacts.body,
      observedAtBlock: chainFacts.blockNumber,
      ownerCode: chainFacts.ownerCode,
      walletCode: chainFacts.walletCode,
      provider: facts.provider,
      attestation: facts.attestation,
      names: facts.names,
      filing: facts.filing,
      einIssued: facts.einIssued,
      guardianHumanVerified: facts.guardianHumanVerified,
      guardianChangeNoted: facts.guardianChangeNoted,
      environment: deps.environment,
      issuedAt: facts.issuedAt,
    }).statement;
  } catch (e) {
    if (e instanceof StatementIntegrityError) throw new RowRefused(row.legalBodyId, e.problem);
    throw e;
  }
}

/**
 * The statement for an address: the legal body of an agent whose wallet is that address, read
 * fresh. The database only proposes candidates; the chain confirms them.
 *
 *  1. The candidate agents: those whose rows record the address as the identity owner, then those
 *     whose logged statements record it as the agent's wallet; each once, at most 5, in that order.
 *     None: `none`, with no chain read. A value that is not an address reads nothing at all. The
 *     row's owner is the one the link was accepted from: after a re-link the first list still
 *     names the agent under that owner, not the new one (see `assembleStatement`).
 *  2. One snapshot of their wallets. Confirmed: the candidates whose wallet is the address, in any
 *     letter case. A failed read, or a snapshot that does not hold exactly the candidates asked
 *     for (`snapshotAt`, as by agent): `unknown`, with no agent id.
 *  3. None confirmed: `none`.
 *  4. A statement for each of the first 3 confirmed, in order, kept only if the wallet it states,
 *     read at its own block, is still the address. An `unknown` ends the loop.
 *  5. The first kept statement that is `active`; else, after an `unknown`, that `unknown`; else the
 *     first kept statement; else `none`.
 *
 * So an `unknown` here can rest on candidates the chain could not confirm: it means "a candidate
 * that could not be checked right now", not a yes. A database read that fails throws.
 */
export async function statementForAddress(
  deps: LegalBodyStatementDeps,
  address: Address,
): Promise<StatementOutcome> {
  if (!isAddress(address, { strict: false })) return { kind: "none" };
  const ids: string[] = [];
  for (const id of [
    ...deps.repo.listAgentIdsByIdentityOwner(deps.deployment, address, IDS_PER_ADDRESS),
    ...deps.statements.agentIdsByWallet(deps.deployment, address, IDS_PER_ADDRESS),
  ])
    if (ids.length < IDS_PER_ADDRESS && !ids.includes(id)) ids.push(id);
  if (ids.length === 0) return { kind: "none" };

  let snap: StatementSnapshot;
  try {
    snap = await snapshotAt(
      deps.chain,
      ids.map((id) => ({ agentId: id, bodies: [] })),
    );
  } catch (e) {
    if (!(e instanceof StageFailed)) throw e;
    return unavailable(null, e.stage, e.cause, nowOf(deps));
  }
  // `snapshotAt` answered: the snapshot holds every candidate, in the candidates' order, so an
  // agent missing from it is a failed read above, never an agent the chain does not confirm.
  const confirmed = ids.filter((_, i) =>
    isAddressEqual((snap.agents[i] as AgentSnapshot).agentWallet, address),
  );
  if (confirmed.length === 0) return { kind: "none" };

  const kept: Extract<StatementOutcome, { kind: "statement" }>[] = [];
  let unknown: Extract<StatementOutcome, { kind: "unknown" }> | undefined;
  for (const id of confirmed.slice(0, STATED_PER_ADDRESS)) {
    const out = await statementForAgent(deps, id);
    if (out.kind === "unknown") {
      unknown = out;
      break;
    }
    // Kept only while the wallet, read again at the statement's own block, is still the address:
    // a wallet that moved in between makes it a statement about another wallet.
    if (out.kind === "statement" && isAddressEqual(out.statement.message.agentWallet, address))
      kept.push(out);
  }
  return kept.find((k) => k.standing === "active") ?? unknown ?? kept[0] ?? { kind: "none" };
}

/**
 * The statement for a legal body's own address: the statement of the agent whose row records that
 * body, read fresh, while it states that body. The database only proposes the agent; the agent's
 * own statement confirms it.
 *
 *  1. A value that is not an address reads nothing at all: `none`.
 *  2. The row this chain records for the body. None, a row that is not a public row of this
 *     deployment, or a row with no agent: `none`, with no chain read.
 *  3. The agent's statement (`statementForAgent`). An `unknown` is answered as it is, and so is a
 *     `none`.
 *  4. Kept only while the legal body it states is the address, in any letter case. An agent that
 *     now states a newer legal body leaves the replaced body's address leading nowhere, as a
 *     replaced body's pot does.
 *  5. Whatever its standing, as by agent.
 *
 * A database read that fails throws.
 */
export async function statementForBodyAddress(
  deps: LegalBodyStatementDeps,
  address: Address,
): Promise<StatementOutcome> {
  if (!isAddress(address, { strict: false })) return { kind: "none" };
  const row = deps.repo.findByBodyAddress(deps.deployment.chainId, address);
  if (row === undefined || !isPublicRowOf(deps.deployment, row) || row.agentId === null)
    return { kind: "none" };
  const out = await statementForAgent(deps, row.agentId);
  if (out.kind !== "statement") return out;
  return isAddressEqual(out.statement.message.legalBody, address) ? out : { kind: "none" };
}

/** One linked legal body whose statement reads `active`, as `/transparency` lists it. */
export interface TransparencyLegalBody {
  agentId: string;
  publicId: string;
  legalBody: Address;
  chainId: number;
  legalName: string;
  filingNumber: string;
  jurisdiction: "WY";
  entityType: "LLC";
  /** The statement's: `customer` for a customer's own company, `novi` for one Novi formed. */
  source: CompanySource;
  environment: "sandbox" | "production";
  standing: "active";
  /** ISO 8601: when the binding check first saw the current link. */
  linkedSince: string;
  links: { statement: string };
}

/** A linked row: a public row with the sighting that opened its current linked stretch. */
type LinkedRow = PublicRow & { pointerSeenAt: number };

/** The linked row, narrowed; refused as `row_incomplete` when a field the table's CHECKs require
 *  of a linked row is missing (unreachable while they hold). */
function linkedRow(r: LegalBodyRecord): LinkedRow {
  const row = publicRow(r);
  const { pointerSeenAt } = row;
  if (pointerSeenAt === null) throw new RowRefused(r.legalBodyId, "row_incomplete");
  return { ...row, pointerSeenAt };
}

/**
 * The deployment's linked legal bodies whose statement would read `active`, for `/transparency`,
 * worked out as a statement is and never signed.
 *
 *  1. The rows of this deployment recorded as linked, the most recent sighting first, at most
 *     `limit` (the repository allows 1 to 100). None: an empty list, with no chain read. A row
 *     missing a field its state requires is skipped (`row_incomplete`).
 *  2. ONE snapshot: every row's agent and body, at one block.
 *  3. For each row, its recorded facts (`recordedFacts`, with the guardian the snapshot holds for
 *     its body, and the order's note of a completed change of guardian) and its statement,
 *     assembled unsigned (`assembled`) with no code read: the two flags the codes set do not move
 *     the standing, and are not listed. A row is listed exactly when that statement reads
 *     `active`, with the body and the names it states, so the statement's integrity refusals and
 *     its names rule decide here too. A refused row is skipped, with the statement's ops line.
 *  4. ONE check of the listed bodies' own code (`bodyCodeFaults`), at the snapshot's block: a body
 *     that is not the standard proxy, or whose slot names other code than its recorded version,
 *     has no statement, so it is not listed either, with the limited `legal_body_code_mismatch`
 *     line. A factory of fixed copies costs no read here.
 *
 * No signature, no row of the statement log, no read of the owners' and wallets' code. A chain
 * read that fails, the code check's included, answers "unavailable", with the statement's ops
 * line: a check that could not be made says nothing about a body. A database read that fails
 * throws.
 *
 * A body the chain links before the binding check has recorded the link is listed once it has: only
 * rows recorded as linked are read.
 */
export async function activeLegalBodies(
  deps: LegalBodyStatementDeps,
  limit: number,
): Promise<TransparencyLegalBody[] | "unavailable"> {
  const rows: LinkedRow[] = [];
  for (const record of deps.repo.listLinked(deps.deployment, limit)) {
    try {
      rows.push(linkedRow(record));
    } catch (e) {
      if (!(e instanceof RowRefused)) throw e;
      refusedLine(e);
    }
  }
  if (rows.length === 0) return [];

  let snap: StatementSnapshot;
  try {
    snap = await snapshotAt(
      deps.chain,
      rows.map((r) => ({ agentId: r.agentId, bodies: [r.bodyAddress] })),
    );
  } catch (e) {
    if (!(e instanceof StageFailed)) throw e;
    // The ops line of any statement whose chain read failed; a listing has no outcome to carry.
    unavailable(null, e.stage, e.cause, nowOf(deps));
    return "unavailable";
  }

  const listed: TransparencyLegalBody[] = [];
  for (const [i, row] of rows.entries()) {
    // `snapshotAt` answered: the snapshot holds every row's agent and body, in the rows' order.
    const agent = snap.agents[i] as AgentSnapshot;
    const body = agent.bodies[0] as BodySnapshot;
    let statement: LegalBodyStatement;
    try {
      const facts = recordedFacts(deps, row, body.guardian);
      statement = assembled(
        deps,
        row,
        { blockNumber: snap.blockNumber, agent, body, ownerCode: "none", walletCode: "none" },
        facts,
      );
    } catch (e) {
      if (!(e instanceof RowRefused)) throw e;
      refusedLine(e);
      continue;
    }
    if (statement.standing !== "active") continue;
    listed.push({
      agentId: row.agentId,
      publicId: row.publicId,
      legalBody: statement.legalBody,
      chainId: deps.chain.chainId,
      legalName: statement.legalName,
      filingNumber: statement.filingNumber,
      jurisdiction: statement.jurisdiction,
      entityType: statement.entityType,
      source: statement.source,
      environment: statement.environment,
      standing: "active",
      linkedSince: new Date(row.pointerSeenAt * 1000).toISOString(),
      links: { statement: `${deps.links.statementBase}${row.agentId}` },
    });
  }
  if (listed.length === 0) return listed;

  let faults: readonly ("runtime" | "implementation" | undefined)[];
  try {
    faults = await attempt("code", () =>
      deps.chain.bodyCodeFaults(
        listed.map((entry) => entry.legalBody),
        snap.blockNumber,
      ),
    );
  } catch (e) {
    if (!(e instanceof StageFailed)) throw e;
    unavailable(null, e.stage, e.cause, nowOf(deps));
    return "unavailable";
  }
  const now = nowOf(deps);
  return listed.filter((entry, i) => {
    const check = faults[i];
    if (check === undefined) return true;
    codeMismatchLine(entry.legalBody, check, now);
    return false;
  });
}
