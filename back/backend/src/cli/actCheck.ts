import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  http,
  type Address,
  BaseError,
  getAddress,
  isAddress,
  isAddressEqual,
  zeroAddress,
} from "viem";
import {
  AGENT_ACT_AMOUNT_NOT_STATED,
  AGENT_ACT_AMOUNT_PATTERN,
  type AgentActWire,
  readAgentAct,
} from "../legalBody/agentAct";
import {
  ACT_CHECK_REASONS,
  ACT_CHECK_SENTENCES,
  type ActChainReader,
  type ActCheckReason,
  type ActCheckResult,
  type ActCheckVerdict,
  checkAgentAct,
} from "../legalBody/agentActCheck";
import { agentActNodeReader } from "../legalBody/agentActNode";
import { verifyPublicStatement } from "../legalBody/publicStatement";

/**
 * `npm run act:check -- --act <file> --record-base <url> --attestor <address> [--rpc <url>]
 * [--content <file>] [--now <unix seconds>]`: the check a counterparty runs on an agent's signed
 * act in the form `novi.agent-act/1`, against the public record, with the reference check
 * (`checkAgentAct`). It stores nothing and sends nothing but reads.
 *
 * THE TWO PINS ARE THE CALLER'S. `--record-base` is the address the record is served at, and
 * `--attestor` the key that signs its statements, both taken from where the caller trusts them,
 * never from the act. The base is https, or http on this machine only: the Charter block is not
 * signed, so the connection is what keeps it whole. Every address read is built from the base: the
 * lookup by agent (`<base>/legal-bodies/by-agent/<agentId>`), the Charter's text door beside it,
 * the lookup by address of a counterparty's legal body. The act's own `record`, which anyone can
 * write, is never followed: the check holds it to the address read (`record_mismatch`). A redirect
 * is not followed either.
 *
 * IN THIS ORDER:
 *  1. the command: the three pins and flags, each once; else exit 3 and the usage;
 *  2. the files: the act, and the content when given; one that cannot be read is exit 3. An act
 *     that is not JSON is taken as received, and the check refuses it (`act_malformed`);
 *  3. the document alone (checks 1 to 7 of the check): one that is not in the form is answered
 *     before anything is read;
 *  4. the lookup by agent, at the agent the document names. A record that cannot be reached,
 *     answers another status than 200, or answers that it could not read the chain (an answer with
 *     no statement beside a legal body) is exit 3: no answer about the act;
 *  5. the statement, verified with `verifyPublicStatement` against the pinned attestor, for the
 *     chain it names and at the checker's clock. One that does not verify is the script's own
 *     refusal, `statement_not_verified`, exit 1, and nothing more is read or told. The chain is the
 *     one the attestor signed: the check holds the document's domain to it (`other_deployment`) and
 *     a node's chain to it (`node_other_chain`);
 *  6. beside a verified statement only: the Charter's text door when the document names a Guardian
 *     Wallet (its manifest; a 404 is no manifest, and the check says the wallet was not held to
 *     it), and the lookup by address of the counterparty's legal body when the document names one,
 *     its statement verified against the same attestor and chain (`statement_not_verified` if not);
 *  7. the check, with the node of `--rpc` as its reader when given (`agentActNode.ts`). The check
 *     believes the node about an account that holds code, so the node too is https, or http on
 *     this machine only. A node that could not be read is exit 3; its address, which may hold a
 *     key, is never printed.
 *
 * WHAT IT PRINTS, on standard output, in this order: the agent, the legal body and the chain the
 * document names; its kind, its amount and its times in UTC; its digest; `Result: PASSES`,
 * `Result: FAILS (<reason>)` or `Result: CANNOT TELL (<reason>)`, then the reason's sentence; who
 * signed and how; what the grant says; `This is a test record.` when the statement's environment is
 * `sandbox`; then "What this check does not tell:" and its sentences. A value of the document that
 * is not the form's is printed quoted, every character outside printable ASCII escaped, so an act
 * cannot write to the terminal. Why the command could not run, or what could not be read, goes to
 * standard error.
 *
 * EXIT CODES: 0 passes, 1 fails, 2 cannot tell, 3 the record or the node could not be read, or the
 * command is not well formed.
 *
 * The run function takes its reads, its clock and its output as dependencies, so the tests bind
 * `fetch` to the test app; the entry point at the end wires the global fetch, the system clock,
 * the two streams and the files.
 */

const ACT_CHECK_EXIT = Object.freeze({ passes: 0, fails: 1, cannotTell: 2, notRead: 3 });

/** The script's own refusal: a statement of the record that does not verify. */
const STATEMENT_NOT_VERIFIED = "statement_not_verified";
const STATEMENT_NOT_VERIFIED_SENTENCE =
  "The record's statement is not signed by the attestor given, or is not valid now.";

const ACT_CHECK_USAGE =
  "Usage: npm run act:check -- --act <file> --record-base <url> --attestor <address> [--rpc <url>] [--content <file>] [--now <unix seconds>]";

export interface ActCheckCommandDeps {
  /** Reads an address of the record: the global fetch, or a test app's requests. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The checker's clock, in milliseconds; `--now` takes its place. */
  nowMs: () => number;
  /** One line of the result, on standard output. */
  out: (line: string) => void;
  /** One line of why the command could not run, or what could not be read, on standard error. */
  err: (line: string) => void;
  /** The bytes of a file the command names. */
  readFile: (path: string) => Promise<Uint8Array>;
  /** The reader of the node given with `--rpc`. */
  node: (rpcUrl: string) => ActChainReader;
}

/** How long one read of the record may take. */
const RECORD_TIMEOUT_MS = 30_000;
/** The checks about the document alone: one that refuses is answered before anything is read. */
const DOCUMENT_ALONE: readonly ActCheckReason[] = ACT_CHECK_REASONS.slice(0, 7);
const UNIX_SECONDS = /^(?:0|[1-9][0-9]{0,14})$/;
const CANONICAL_CHAIN_ID = /^[1-9][0-9]{0,15}$/;
/** The latest instant a `Date` holds, in milliseconds. */
const MAX_DATE_MS = 8.64e15;
/** The hosts of this machine, the only ones a plain http base or node is taken for. */
const THIS_MACHINE: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

const OPTIONS = {
  act: { type: "string" },
  "record-base": { type: "string" },
  attestor: { type: "string" },
  rpc: { type: "string" },
  content: { type: "string" },
  now: { type: "string" },
} as const;

/** The command, its flags read. */
interface Command {
  act: string;
  /** The record's base: its origin and path, no slash at the end. */
  base: string;
  attestor: Address;
  rpc?: string;
  content?: string;
  now?: number;
}

/** What stops the run with exit 3: the lines written to standard error. */
class NotRead extends Error {
  constructor(readonly lines: string[]) {
    super(lines.join("\n"));
  }
}

const notWellFormed = (problem: string) => new NotRead([`act:check: ${problem}`, ACT_CHECK_USAGE]);

/** Runs the command `argv` (the words after `npm run act:check --`); answers its exit code. */
export async function runActCheck(
  argv: readonly string[],
  deps: ActCheckCommandDeps,
): Promise<number> {
  try {
    return await run(argv, deps);
  } catch (e) {
    if (!(e instanceof NotRead)) throw e;
    for (const line of e.lines) deps.err(line);
    return ACT_CHECK_EXIT.notRead;
  }
}

async function run(argv: readonly string[], deps: ActCheckCommandDeps): Promise<number> {
  // 1. and 2.
  const cmd = parseCommand(argv);
  const act = actOf(await readNamed(deps, cmd.act, "--act"));
  const content =
    cmd.content === undefined ? undefined : await readNamed(deps, cmd.content, "--content");
  const nowSeconds = cmd.now ?? Math.floor(deps.nowMs() / 1000);
  const wire = readAgentAct(act);

  // 3. The document alone: nothing is read for a document that is not in the form.
  const alone = await checkAgentAct({ act, answer: undefined, recordUrl: "", nowSeconds });
  if (wire === null || (alone.reason !== null && DOCUMENT_ALONE.includes(alone.reason))) {
    printResult(deps.out, wire, alone, false);
    return exitOf(alone.verdict);
  }
  const m = wire.typedData.message;

  // 4.
  const recordUrl = `${cmd.base}/legal-bodies/by-agent/${m.agentId}`;
  const answer = await readAnswer(deps, recordUrl);

  // 5.
  const statement = field(answer, "statement");
  let manifest: string | undefined;
  let counterparty: unknown;
  if (statement !== undefined && statement !== null) {
    const chainId = chainIdOf(statement);
    if (
      chainId === null ||
      !(await verifyPublicStatement(statement, {
        attestor: cmd.attestor,
        expectedChainId: chainId,
        nowSeconds,
      }))
    )
      return notVerified(deps.out, wire, alone);

    // 6.
    if (!isAddressEqual(m.guardianWallet, zeroAddress))
      manifest = await readManifest(deps, `${recordUrl}/charter`);
    if (!isAddressEqual(m.counterpartyLegalBody, zeroAddress)) {
      counterparty = await readAnswer(deps, `${cmd.base}/legal-bodies/${m.counterpartyLegalBody}`);
      const theirs = field(counterparty, "statement");
      if (
        theirs !== undefined &&
        theirs !== null &&
        !(await verifyPublicStatement(theirs, {
          attestor: cmd.attestor,
          expectedChainId: chainId,
          nowSeconds,
        }))
      )
        return notVerified(deps.out, wire, alone);
    }
  }

  // 7.
  const result = await checkAgentAct({
    act,
    answer,
    recordUrl,
    nowSeconds,
    manifest,
    counterparty,
    chain: cmd.rpc === undefined ? undefined : nodeOf(deps, cmd.rpc),
    content,
  });
  printResult(deps.out, wire, result, isSandbox(statement));
  return exitOf(result.verdict);
}

// ── The command ─────────────────────────────────────────────────────────────────────────────

/** node's own reader of the flags: each flag takes a value, and nothing else is taken. */
const parseFlags = (argv: readonly string[]) =>
  parseArgs({
    args: [...argv],
    options: OPTIONS,
    strict: true,
    allowPositionals: false,
    tokens: true,
  });

function parseCommand(argv: readonly string[]): Command {
  let parsed: ReturnType<typeof parseFlags>;
  try {
    parsed = parseFlags(argv);
  } catch (e) {
    throw notWellFormed(e instanceof Error ? e.message : String(e));
  }
  const seen = new Set<string>();
  for (const token of parsed.tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw notWellFormed(`--${token.name} is given twice`);
    seen.add(token.name);
  }
  const v = parsed.values;
  if (v.act === undefined || v["record-base"] === undefined || v.attestor === undefined)
    throw notWellFormed("--act, --record-base and --attestor are required");
  if (!isAddress(v.attestor, { strict: true }))
    throw notWellFormed(
      "--attestor must be an address: 40 hex digits, in lower case or with their EIP-55 checksum",
    );
  const base = webAddress(v["record-base"]);
  // The record's base carries no user, no password, no query: it is the address the record is
  // served at, and each read adds a path to it. A node's address may carry a key in any part.
  if (
    base === null ||
    base.username !== "" ||
    base.password !== "" ||
    base.search !== "" ||
    base.hash !== ""
  )
    throw notWellFormed(
      "--record-base must be the http or https address the record is served at, with no query",
    );
  if (!isHttpsOrThisMachine(base))
    throw notWellFormed(
      "--record-base must be an https address; plain http is taken only for a record on this machine (localhost)",
    );
  const rpc = v.rpc === undefined ? undefined : webAddress(v.rpc);
  if (rpc === null)
    throw notWellFormed("--rpc must be the http or https address of a node of the chain");
  // The check believes the node about an account that holds code, so the node is held to the
  // base's rule. The sentence names no value: a node's address may hold a key.
  if (rpc !== undefined && !isHttpsOrThisMachine(rpc))
    throw notWellFormed(
      "--rpc must be an https address; plain http is taken only for a node on this machine (localhost)",
    );
  if (v.now !== undefined && !UNIX_SECONDS.test(v.now))
    throw notWellFormed("--now must be unix seconds: a whole number, at most 15 digits");
  return {
    act: v.act,
    base: `${base.origin}${base.pathname.replace(/\/+$/, "")}`,
    attestor: getAddress(v.attestor),
    rpc: v.rpc,
    content: v.content,
    now: v.now === undefined ? undefined : Number(v.now),
  };
}

/** `url`, an http or https address, is https, or plain http to a host of this machine. */
function isHttpsOrThisMachine(url: URL): boolean {
  return url.protocol === "https:" || THIS_MACHINE.includes(url.hostname);
}

/** `value` as an http or https address, or null. */
function webAddress(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === "https:" || url.protocol === "http:" ? url : null;
}

async function readNamed(
  deps: ActCheckCommandDeps,
  path: string,
  flag: string,
): Promise<Uint8Array> {
  try {
    return await deps.readFile(path);
  } catch {
    throw notWellFormed(`the file given with ${flag} could not be read: ${path}`);
  }
}

/** The act as received: the JSON value of the file, or its text when it is not JSON, which the
 *  check refuses as not in the form. */
function actOf(bytes: Uint8Array): unknown {
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ── The reads ───────────────────────────────────────────────────────────────────────────────

/** The JSON answer at `url`, a 404 as undefined when `missing` allows it; anything else that is
 *  not a 200 with a JSON body is the record not read. */
async function readJson(
  deps: ActCheckCommandDeps,
  url: string,
  o: { missing?: boolean } = {},
): Promise<unknown> {
  let res: Response;
  try {
    res = await deps.fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(RECORD_TIMEOUT_MS),
    });
  } catch (e) {
    throw new NotRead([`The record could not be read: GET ${url} failed (${describe(e)}).`]);
  }
  if (res.status === 404 && o.missing === true) return undefined;
  if (res.status !== 200)
    throw new NotRead([`The record could not be read: GET ${url} answered ${res.status}.`]);
  try {
    return await res.json();
  } catch {
    throw new NotRead([`The record could not be read: GET ${url} answered no JSON.`]);
  }
}

/** A lookup's answer: an object. One with no statement beside a legal body is the record's answer
 *  when it could not read the chain: not an answer about the act. */
async function readAnswer(deps: ActCheckCommandDeps, url: string): Promise<unknown> {
  const answer = await readJson(deps, url);
  if (typeof answer !== "object" || answer === null || Array.isArray(answer))
    throw new NotRead([`The record could not be read: GET ${url} answered no lookup.`]);
  if (field(answer, "legalBody") === true && field(answer, "statement") === null)
    throw new NotRead([
      `The record could not read the chain just now: its answer at ${url} carries no statement. Try again.`,
    ]);
  return answer;
}

/** The manifest the Charter's text door serves, or undefined when the door shows no text. */
async function readManifest(deps: ActCheckCommandDeps, url: string): Promise<string | undefined> {
  const door = await readJson(deps, url, { missing: true });
  if (door === undefined) return undefined;
  const manifest = field(door, "manifest");
  if (typeof manifest !== "string")
    throw new NotRead([`The record could not be read: GET ${url} answered no manifest.`]);
  return manifest;
}

/** The reader of the node at `rpcUrl`, whose every failure is the node not read: its address is
 *  never printed, since it may hold a key. */
function nodeOf(deps: ActCheckCommandDeps, rpcUrl: string): ActChainReader {
  const unread = (e: unknown) =>
    new NotRead([
      `The node given with --rpc could not be read: ${describe(e).split(rpcUrl).join("<the node>")}`,
    ]);
  return {
    async erc1271(address, digest, signature) {
      try {
        return await deps.node(rpcUrl).erc1271(address, digest, signature);
      } catch (e) {
        throw unread(e);
      }
    },
  };
}

/** An error in a few words: viem's short message (no address, no request), else the message and
 *  its cause's. */
function describe(e: unknown): string {
  if (e instanceof BaseError) return e.shortMessage;
  if (!(e instanceof Error)) return String(e);
  return e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message;
}

// ── The answers ─────────────────────────────────────────────────────────────────────────────

function field(v: unknown, key: string): unknown {
  return typeof v === "object" && v !== null && !Array.isArray(v) && Object.hasOwn(v, key)
    ? (v as Record<string, unknown>)[key]
    : undefined;
}

/** The chain the statement names, when its message spells one; else null (it cannot verify). */
function chainIdOf(statement: unknown): number | null {
  const chainId = field(field(statement, "message"), "chainId");
  return typeof chainId === "string" &&
    CANONICAL_CHAIN_ID.test(chainId) &&
    Number.isSafeInteger(Number(chainId))
    ? Number(chainId)
    : null;
}

function isSandbox(statement: unknown): boolean {
  return field(field(statement, "message"), "environment") === "sandbox";
}

// ── The output ──────────────────────────────────────────────────────────────────────────────

function exitOf(verdict: ActCheckVerdict): number {
  return verdict === "passes"
    ? ACT_CHECK_EXIT.passes
    : verdict === "fails"
      ? ACT_CHECK_EXIT.fails
      : ACT_CHECK_EXIT.cannotTell;
}

/** The first lines: what the document names and states, and its digest. */
function documentLines(wire: AgentActWire | null, digest: string | null): string[] {
  const lines: string[] = [];
  if (wire !== null) {
    const { domain, message: m } = wire.typedData;
    lines.push(`Agent ${m.agentId}, legal body ${m.legalBody}, chain ${domain.chainId}`);
    lines.push(
      `Kind: ${shown(m.kind)}. Amount: ${amountOf(m.amountUsd)}. Issued ${utc(m.issuedAt)}, to be signed before ${utc(m.signBefore)}.`,
    );
  }
  lines.push(`Digest: ${digest ?? "none: the document is not in the form"}`);
  return lines;
}

function printResult(
  out: (line: string) => void,
  wire: AgentActWire | null,
  r: ActCheckResult,
  sandbox: boolean,
): void {
  const lines = documentLines(wire, r.digest);
  if (r.verdict === "passes") lines.push("Result: PASSES");
  else if (r.reason !== null)
    lines.push(
      `Result: ${r.verdict === "fails" ? "FAILS" : "CANNOT TELL"} (${r.reason})`,
      ACT_CHECK_SENTENCES[r.reason],
    );
  lines.push(signedLine(r), grantLine(r));
  if (sandbox) lines.push("This is a test record.");
  lines.push("What this check does not tell:", ...r.notTold.map((sentence) => `- ${sentence}`));
  for (const line of lines) out(line);
}

/** The script's own refusal, beside what the document states: nothing more is told. */
function notVerified(
  out: (line: string) => void,
  wire: AgentActWire,
  alone: ActCheckResult,
): number {
  const lines = documentLines(wire, alone.digest);
  lines.push(`Result: FAILS (${STATEMENT_NOT_VERIFIED})`, STATEMENT_NOT_VERIFIED_SENTENCE);
  for (const line of lines) out(line);
  return ACT_CHECK_EXIT.fails;
}

function signedLine(r: ActCheckResult): string {
  if (r.signedBy === null) return "Signed by: no signature this check accepts.";
  const agent =
    r.agentSignature === "erc1271"
      ? `the Agent Key, an account that holds code, which accepted the signature under ERC-1271 at block ${r.readAtBlock}`
      : "the Agent Key, with a plain signature of its key";
  return r.signedBy === "agent_key_and_guardian_wallet"
    ? `Signed by: ${agent}; and the Guardian Wallet beside it, with a plain signature of its key.`
    : `Signed by: ${agent}.`;
}

function grantLine(r: ActCheckResult): string {
  switch (r.grantSays) {
    case "agent_alone":
      return "What the grant says: the agent may make this act alone.";
    case "with_guardian_signature":
      return "What the grant says: only with the Guardian Wallet's signature beside the agent's.";
    default:
      return "What the grant says: nothing read in the record allows this act.";
  }
}

function amountOf(amountUsd: string): string {
  if (amountUsd === AGENT_ACT_AMOUNT_NOT_STATED) return AGENT_ACT_AMOUNT_NOT_STATED;
  return AGENT_ACT_AMOUNT_PATTERN.test(amountUsd) ? `${amountUsd} US dollars` : shown(amountUsd);
}

/** A time of the document (a canonical decimal of at most 15 digits) in UTC, or as unix seconds
 *  when no calendar holds it. */
function utc(seconds: string): string {
  const ms = Number(seconds) * 1000;
  if (ms > MAX_DATE_MS) return `${seconds} (unix seconds)`;
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

/** A string of the document as the terminal may show it: as it is when it is printable ASCII,
 *  else quoted with every other character escaped. */
function shown(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `"${[...value]
    .map((c) => {
      const code = c.codePointAt(0) ?? 0;
      if (c === '"' || c === "\\") return `\\${c}`;
      if (code >= 0x20 && code <= 0x7e) return c;
      return code <= 0xffff
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : `\\u{${code.toString(16)}}`;
    })
    .join("")}"`;
}

// ── The entry point ─────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // A reader that stops early (`| head`) closes the pipe: the lines it did not take are dropped,
  // and the exit code stays the verdict's, never a crash's 1, which would read as "fails".
  for (const stream of [process.stdout, process.stderr])
    stream.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code !== "EPIPE") throw e;
    });
  process.exitCode = await runActCheck(process.argv.slice(2), {
    fetch: (url, init) => fetch(url, init),
    nowMs: Date.now,
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    readFile: (path) => readFile(path),
    node: (rpcUrl) => agentActNodeReader(http(rpcUrl)),
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    process.stderr.write(`act:check: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = ACT_CHECK_EXIT.notRead;
  });
}
