/**
 * `npm run act:check`: the script a counterparty runs on an agent's signed act (section 3.9 of the
 * plan), and the node reader it asks about an Agent Key that is an account holding code (3.5).
 *
 * The script's run function, over the test app: `fetch` bound to the app's own requests (every
 * address asked is kept, so a test pins what was read and what was not), the clock fixed a minute
 * after the statement, the files and the output in memory. The app is the statement service over a
 * real in-memory database and a fake chain, with the Charter record and the form's address, as the
 * form's route test builds it. Every key that signs is one of anvil's published test accounts, taken
 * from the helpers: the Agent Key is account 3, the Guardian Wallet account 2 (the statement
 * fixtures' tenant), the attestor the statement fixtures' own; account 4 is an attestor this record
 * does not use. The account holding code is the helpers' placeholder owner, whose key nobody holds.
 * Every other address is a placeholder of the helpers, and every name, company, filing number and
 * amount an invention.
 *
 * The node reader over a stub transport (viem's `custom`), never a live node.
 */
import {
  type Address,
  type Hex,
  RpcRequestError,
  custom,
  encodeErrorResult,
  encodeFunctionData,
  hashTypedData,
  keccak256,
  parseAbi,
  stringToBytes,
  toHex,
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApiApp } from "../../src/api/app";
import { runActCheck } from "../../src/cli/actCheck";
import { type AgentActKind, agentActWire, buildAgentAct } from "../../src/legalBody/agentAct";
import {
  ACT_CHECK_NOT_TOLD,
  ACT_CHECK_NOT_TOLD_ALWAYS,
  ACT_CHECK_SENTENCES,
} from "../../src/legalBody/agentActCheck";
import { agentActNodeReader } from "../../src/legalBody/agentActNode";
import type { GrantChoices } from "../../src/legalBody/grant";
import { charterBody, octoberBody, recordDeps } from "../helpers/charterRecordFixtures";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
} from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { B } from "../helpers/grantFixtures";
import {
  CLOCK_MS,
  CLOCK_S,
  FakeStatementChain,
  OWNER,
  SNAPSHOT_HEAD,
  type StatementStores,
  TEST_ATTESTOR,
  bodyAddressOf,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";

// biome-ignore lint/suspicious/noExplicitAny: an answer read from the wire is any JSON value.
type Json = any;

/** The record's base address, as the counterparty pins it. */
const BASE = "https://api.example.test";
/** The lookup by agent of agent 42 on that base: what the script reads, and what an act names. */
const RECORD = `${BASE}/legal-bodies/by-agent/42`;
/** Another host, which no read may reach. */
const OTHER_HOST = "records.example.test";
/** The checker's clock: a minute after the statement, the grant's first showing and the act. */
const NOW_S = CLOCK_S + 60;
/** The bytes of what the act is about, as the two parties hold them. */
const CONTENT = stringToBytes("purchase order 1: two hours of compute");
const ACT_FILE = "/acts/act.json";
const CONTENT_FILE = "/acts/order.txt";
/** The pins a counterparty gives: the record's base and the attestor. */
const PINS = ["--record-base", BASE, "--attestor", TEST_ATTESTOR.address];
/** The script's own refusal when a statement does not verify (section 3.9 of the plan). */
const NOT_VERIFIED_SENTENCE =
  "The record's statement is not signed by the attestor given, or is not valid now.";
/** What an account answers when it accepts a signature (ERC-1271): the selector, then zeros. */
const MAGIC_WORD: Hex = `0x1626ba7e${"00".repeat(28)}`;
/** Code at the account: a few bytes of a contract's start. */
const CODE: Hex = "0x6080604052";
/** The node's block, as the stub answers it: the fake chain's head. */
const BLOCK = SNAPSHOT_HEAD.number;

let s: StatementStores;
let chain: FakeStatementChain;
let clock: number;

beforeEach(() => {
  s = openStatementStores();
  chain = new FakeStatementChain();
  clock = CLOCK_MS;
  // The app's ops lines (a 503's, an unknown's) are not this test's output.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

/** The lookups, the Charter's text door and the form's address on the base, as the form's route
 *  test builds them. */
function makeApp() {
  return buildApiApp({
    webOrigin: "https://www.example.test",
    jwtSecret: "s",
    now: () => clock,
    legalBody: {
      resolver: { resolve: async () => ({ kind: "none" }) },
      readBudget: { take: () => true },
      links: { transparency: "https://www.example.test/transparency", metadataBase: BASE },
      network: "testnet",
    },
    legalBodyStatements: statementDeps(s, chain, {
      now: () => clock,
      links: {
        transparency: "https://www.example.test/transparency",
        statementBase: `${BASE}/legal-bodies/by-agent/`,
        actForm: `${BASE}/legal-bodies/act-form/1`,
      },
    }),
    legalBodyCharter: recordDeps(s),
  } as never);
}
type App = ReturnType<typeof makeApp>;

/** A legal body of a checked company under the Charter, for agent 42, with a grant of `choices`
 *  (the grant fixtures' A unless told otherwise), linked on chain with `wallet` as the agent's: the
 *  Agent Key (anvil's account 3) unless told otherwise. */
function linkedCharterBody(o: { choices?: GrantChoices; wallet?: Address } = {}) {
  const companyId = readyCompany(s);
  s.checks.append(passedCheck(companyId));
  const made = charterBody(s, companyId, { choices: o.choices });
  chain.link(made.row, { wallet: o.wallet ?? ANVIL_ACCOUNT_3.address });
  return made;
}

/** The answer of the lookup by agent, as a counterparty reads it. */
async function lookup(app: App): Promise<Json> {
  const res = await app.request(RECORD);
  expect(res.status).toBe(200);
  return res.json();
}

interface ActOptions {
  kind?: AgentActKind;
  amountUsd?: string;
  /** Made with the Guardian Wallet's signature beside the agent's. */
  withGuardian?: boolean;
  /** The document's own word for where the record is read: the block's unless told otherwise. */
  record?: string;
  counterpartyLegalBody?: Address;
}

/**
 * An act made from the answer of the lookup by agent, as an agent makes it: the values the record
 * gives (the statement's company, agent, legal body, chain and factory; the block's record, grant
 * digest and Guardian Wallet), a purchase of `CONTENT` for 150.00 unless told otherwise, issued at
 * the fixed clock, to be signed within the hour; signed by the Agent Key, and by the Guardian
 * Wallet when the act names it, each over the document as a wallet receives it. The file's text,
 * and the digest every signer signs.
 */
async function actFrom(answer: Json, o: ActOptions = {}): Promise<{ text: string; digest: Hex }> {
  const m = answer.statement.message;
  const typedData = buildAgentAct({
    chainId: Number(m.chainId),
    factory: m.factory,
    legalName: m.legalName,
    filingNumber: m.filingNumber,
    agentId: BigInt(m.agentId),
    legalBody: m.legalBody,
    record: o.record ?? answer.charter.actForm.record,
    grantDigest: answer.charter.grants[0].digest,
    kind: o.kind ?? "buy",
    amountUsd: o.amountUsd ?? "150.00",
    counterpartyLegalBody: o.counterpartyLegalBody ?? zeroAddress,
    contentHash: keccak256(CONTENT),
    guardianWallet: o.withGuardian ? answer.charter.guardianWallet : zeroAddress,
    issuedAt: BigInt(CLOCK_S),
    signBefore: BigInt(CLOCK_S + 3_600),
  });
  // As a wallet receives it: JSON, signed as it arrives.
  const received = JSON.parse(JSON.stringify(typedData));
  const agentKey = await ANVIL_ACCOUNT_3.signTypedData(received);
  const guardianWallet = o.withGuardian ? await ANVIL_ACCOUNT_2.signTypedData(received) : null;
  return {
    text: JSON.stringify(agentActWire(typedData, { agentKey, guardianWallet })),
    digest: hashTypedData(received),
  };
}

/** A run of the script: its exit code, what it printed on each stream, and every address it asked
 *  the record for, in order. */
interface Ran {
  code: number;
  out: string[];
  err: string[];
  asked: string[];
  nodes: string[];
}

/**
 * Runs `npm run act:check -- <args>` over `app`, with `files` as the files it may read, the fixed
 * clock, and `node` as the reader of the node given with `--rpc` (none unless told otherwise).
 */
async function run(
  app: App,
  args: string[],
  files: Record<string, string | Uint8Array>,
  node?: (rpcUrl: string) => ReturnType<typeof agentActNodeReader>,
): Promise<Ran> {
  const ran: Ran = { code: -1, out: [], err: [], asked: [], nodes: [] };
  ran.code = await runActCheck(args, {
    fetch: async (url, init) => {
      ran.asked.push(url);
      return app.request(url, init);
    },
    nowMs: () => NOW_S * 1000,
    out: (line) => ran.out.push(line),
    err: (line) => ran.err.push(line),
    readFile: async (path) => {
      const file = files[path];
      if (file === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
      return typeof file === "string" ? stringToBytes(file) : file;
    },
    node: (rpcUrl) => {
      ran.nodes.push(rpcUrl);
      if (node === undefined) throw new Error("this test gives no node");
      return node(rpcUrl);
    },
  });
  return ran;
}

/** The lines that close every result the check made: the heading, then its sentences. */
const notTold = (...sentences: string[]) => [
  "What this check does not tell:",
  ...sentences.map((sentence) => `- ${sentence}`),
];

/** The first three lines of an act of the fixed clock: the agent, the act, the digest. */
const head = (legalBody: Address, digest: Hex, kind = "buy", amount = "150.00 US dollars") => [
  `Agent 42, legal body ${legalBody}, chain ${CHAIN_ID}`,
  `Kind: ${kind}. Amount: ${amount}. Issued 2026-10-07 18:00:00 UTC, to be signed before 2026-10-07 19:00:00 UTC.`,
  `Digest: ${digest}`,
];

describe("npm run act:check", () => {
  test("an act the agent signs alone, under the grant as it stands: Result: PASSES, exit 0, and the one record it read", async () => {
    const { row } = linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app));

    const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
      [ACT_FILE]: act.text,
      [CONTENT_FILE]: CONTENT,
    });
    expect(ran.code).toBe(0);
    expect(ran.out).toEqual([
      ...head(row.bodyAddress as Address, act.digest),
      "Result: PASSES",
      "Signed by: the Agent Key, with a plain signature of its key.",
      "What the grant says: the agent may make this act alone.",
      "This is a test record.",
      ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS, ACT_CHECK_NOT_TOLD.thirtyDays),
    ]);
    expect(ran.err).toEqual([]);
    // The lookup by agent, built from the pinned base: no other read, and no node.
    expect(ran.asked).toEqual([RECORD]);
    expect(ran.nodes).toEqual([]);
  });

  test("a revoked grant: Result: FAILS (grant_revoked), its sentence, exit 1", async () => {
    const { row, grant } = linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app));
    // The Guardian revokes the grant after the act was made (anvil's account 2, the tenant here).
    await signedChange(s.grantChanges, row, grant, null, {
      signer: ANVIL_ACCOUNT_2,
      issuedAt: CLOCK_S + 10,
      changedAt: CLOCK_S + 20,
    });
    clock = CLOCK_MS + 30_000;

    const ran = await run(app, ["--act", ACT_FILE, ...PINS], { [ACT_FILE]: act.text });
    expect(ran.code).toBe(1);
    expect(ran.out.slice(0, 5)).toEqual([
      ...head(row.bodyAddress as Address, act.digest),
      "Result: FAILS (grant_revoked)",
      "The Guardian revoked the grant.",
    ]);
    expect(ran.out.slice(5)).toEqual([
      "Signed by: the Agent Key, with a plain signature of its key.",
      "What the grant says: the agent may make this act alone.",
      "This is a test record.",
      ...notTold(
        ...ACT_CHECK_NOT_TOLD_ALWAYS,
        ACT_CHECK_NOT_TOLD.contentNotGiven,
        ACT_CHECK_NOT_TOLD.thirtyDays,
      ),
    ]);
    expect(ran.err).toEqual([]);
  });

  test("an Agent Key that is an account holding code, and no --rpc: Result: CANNOT TELL (node_needed), exit 2", async () => {
    // The agent's wallet is an address no key in the helpers holds: the signature of account 3 is
    // not its own, and only a node can say whether the account accepts it.
    const { row } = linkedCharterBody({ wallet: OWNER });
    const app = makeApp();
    const act = await actFrom(await lookup(app));

    const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
      [ACT_FILE]: act.text,
      [CONTENT_FILE]: CONTENT,
    });
    expect(ran.code).toBe(2);
    expect(ran.out).toEqual([
      ...head(row.bodyAddress as Address, act.digest),
      "Result: CANNOT TELL (node_needed)",
      ACT_CHECK_SENTENCES.node_needed,
      "Signed by: no signature this check accepts.",
      "What the grant says: the agent may make this act alone.",
      "This is a test record.",
      ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS, ACT_CHECK_NOT_TOLD.thirtyDays),
    ]);
    expect(ran.nodes).toEqual([]);
  });

  test("a record that answers 503: exit 3, the address and the status on standard error, no result", async () => {
    linkedCharterBody();
    const act = await actFrom(await lookup(makeApp()));
    // A database read that fails: the lookup's 503. A new app, so no memo replays the answer.
    vi.spyOn(s.repo, "listPublicByAgent").mockImplementation(() => {
      throw Object.assign(new Error("SQLITE_IOERR: disk I/O error"), { name: "SqliteError" });
    });

    const ran = await run(makeApp(), ["--act", ACT_FILE, ...PINS], { [ACT_FILE]: act.text });
    expect(ran.code).toBe(3);
    expect(ran.out).toEqual([]);
    expect(ran.err).toEqual([`The record could not be read: GET ${RECORD} answered 503.`]);
    expect(ran.asked).toEqual([RECORD]);
  });

  test("a record that cannot be reached, or that could not read the chain: exit 3", async () => {
    linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app));

    // The record cannot be reached at all.
    const out: string[] = [];
    const err: string[] = [];
    const code = await runActCheck(["--act", ACT_FILE, ...PINS], {
      fetch: async () => {
        throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
      },
      nowMs: () => NOW_S * 1000,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      readFile: async () => stringToBytes(act.text),
      node: () => {
        throw new Error("this test gives no node");
      },
    });
    expect(code).toBe(3);
    expect(out).toEqual([]);
    expect(err).toEqual([
      `The record could not be read: GET ${RECORD} failed (fetch failed: connect ECONNREFUSED).`,
    ]);

    // The record answers that it could not read the chain: no statement, the standing unknown.
    chain.beforeSnapshot = () => {
      throw Object.assign(new Error("HTTP request failed."), { name: "HttpRequestError" });
    };
    const ran = await run(makeApp(), ["--act", ACT_FILE, ...PINS], { [ACT_FILE]: act.text });
    expect(ran.code).toBe(3);
    expect(ran.out).toEqual([]);
    expect(ran.err).toEqual([
      `The record could not read the chain just now: its answer at ${RECORD} carries no statement. Try again.`,
    ]);
  });

  test("a document whose record names another host than --record-base: record_mismatch, and the other host is never read", async () => {
    const { row } = linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app), {
      record: `https://${OTHER_HOST}/legal-bodies/by-agent/42`,
    });

    const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
      [ACT_FILE]: act.text,
      [CONTENT_FILE]: CONTENT,
    });
    expect(ran.code).toBe(1);
    expect(ran.out.slice(0, 5)).toEqual([
      ...head(row.bodyAddress as Address, act.digest),
      "Result: FAILS (record_mismatch)",
      "The document does not name the place where this record is read.",
    ]);
    // Only the pinned base was read: the lookup by agent built from it.
    expect(ran.asked).toEqual([RECORD]);
    expect(ran.asked.join(" ")).not.toContain(OTHER_HOST);
  });

  test("a document whose record names another host, and that names the Guardian Wallet and a counterparty's legal body: record_mismatch, and all three reads stay on the pinned base", async () => {
    const { row } = linkedCharterBody();
    const app = makeApp();
    const counterparty = bodyAddressOf(999);
    const act = await actFrom(await lookup(app), {
      amountUsd: "200.01",
      withGuardian: true,
      counterpartyLegalBody: counterparty,
      record: `https://${OTHER_HOST}/legal-bodies/by-agent/42`,
    });

    const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
      [ACT_FILE]: act.text,
      [CONTENT_FILE]: CONTENT,
    });
    expect(ran.code).toBe(1);
    expect(ran.out.slice(0, 5)).toEqual([
      ...head(row.bodyAddress as Address, act.digest, "buy", "200.01 US dollars"),
      "Result: FAILS (record_mismatch)",
      "The document does not name the place where this record is read.",
    ]);
    // The lookup by agent, the Charter's text door beside it and the counterparty's lookup by
    // address: each built from the pinned base, none from the document's own record.
    expect(ran.asked).toEqual([
      RECORD,
      `${RECORD}/charter`,
      `${BASE}/legal-bodies/${counterparty}`,
    ]);
    expect(ran.asked.join(" ")).not.toContain(OTHER_HOST);
  });

  test("a wrong --attestor: Result: FAILS (statement_not_verified), its sentence, exit 1, and nothing more is read or told", async () => {
    const { row } = linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app), { amountUsd: "200.01", withGuardian: true });

    const ran = await run(
      app,
      ["--act", ACT_FILE, "--record-base", BASE, "--attestor", ANVIL_ACCOUNT_4.address],
      { [ACT_FILE]: act.text },
    );
    expect(ran.code).toBe(1);
    expect(ran.out).toEqual([
      ...head(row.bodyAddress as Address, act.digest, "buy", "200.01 US dollars"),
      "Result: FAILS (statement_not_verified)",
      NOT_VERIFIED_SENTENCE,
    ]);
    expect(ran.err).toEqual([]);
    // The Charter text door is not read beside a statement that does not verify.
    expect(ran.asked).toEqual([RECORD]);
  });

  test("an act made with the Guardian Wallet's signature beside the agent's: the Charter text door is read, its manifest holds the wallet, Result: PASSES", async () => {
    const { row } = linkedCharterBody();
    const app = makeApp();
    // Grant A lets the agent buy alone up to 200, and above it with the Guardian's signature.
    const act = await actFrom(await lookup(app), { amountUsd: "200.01", withGuardian: true });

    const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
      [ACT_FILE]: act.text,
      [CONTENT_FILE]: CONTENT,
    });
    expect(ran.code).toBe(0);
    expect(ran.out).toEqual([
      ...head(row.bodyAddress as Address, act.digest, "buy", "200.01 US dollars"),
      "Result: PASSES",
      "Signed by: the Agent Key, with a plain signature of its key; and the Guardian Wallet beside it, with a plain signature of its key.",
      "What the grant says: only with the Guardian Wallet's signature beside the agent's.",
      "This is a test record.",
      // The manifest was read: the sentence that says it was not is absent.
      ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS),
    ]);
    expect(ran.asked).toEqual([RECORD, `${RECORD}/charter`]);
  });

  test("a document that names a counterparty's legal body: its lookup by address is read on the pinned base", async () => {
    const { row } = linkedCharterBody();
    const app = makeApp();
    // A placeholder address the record knows nothing of; grant A covers any counterparty.
    const counterparty = bodyAddressOf(999);
    const act = await actFrom(await lookup(app), { counterpartyLegalBody: counterparty });

    const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
      [ACT_FILE]: act.text,
      [CONTENT_FILE]: CONTENT,
    });
    expect(ran.code).toBe(0);
    expect(ran.out.slice(0, 4)).toEqual([
      ...head(row.bodyAddress as Address, act.digest),
      "Result: PASSES",
    ]);
    expect(ran.asked).toEqual([RECORD, `${BASE}/legal-bodies/${counterparty}`]);
  });

  describe("under a grant that covers only a party whose own legal body reads active (fixture B)", () => {
    /** Sentence 37, written out. */
    const NOT_NAMED =
      "The grant covers only a party whose own legal body reads active in the record, and the document names no legal body of the counterparty: it names none, or it names the agent's own.";

    /** Another legal body: agent 43's, of another checked company under the October agreement,
     *  linked on chain with the helpers' placeholder owner as its agent's wallet; active, or
     *  pending while its company is a draft. Its address. */
    function counterpartyBody(o: { status?: "draft" | "ready" } = {}): Address {
      const companyId = readyCompany(s, { status: o.status });
      s.checks.append(passedCheck(companyId));
      const { row } = octoberBody(s, companyId, { agentId: "43" });
      chain.link(row);
      return row.bodyAddress as Address;
    }

    /** Services provided for 100.00, under fixture B, to the legal body the act names. */
    const servicesTo = async (app: App, counterpartyLegalBody: Address) =>
      actFrom(await lookup(app), {
        kind: "provideServices",
        amountUsd: "100.00",
        counterpartyLegalBody,
      });

    /** The first three lines of such an act. */
    const servicesHead = (legalBody: Address, digest: Hex) =>
      head(legalBody, digest, "provideServices", "100.00 US dollars");

    /** The lines after the reason, for an act the agent signed alone that the grant allows alone. */
    const signedAlone = [
      "Signed by: the Agent Key, with a plain signature of its key.",
      "What the grant says: the agent may make this act alone.",
      "This is a test record.",
    ];

    /** `app`, with `before` run around the read of `url` only: the answers stay the app's. */
    function around(app: App, url: string, before: () => () => void): App {
      return {
        request: async (input: string, init?: RequestInit) => {
          if (input !== url) return app.request(input, init);
          const after = before();
          try {
            return await app.request(input, init);
          } finally {
            after();
          }
        },
      } as unknown as App;
    }

    /** `app`, with the JSON answer at `url` changed by `change` on its way to the script. */
    function altering(app: App, url: string, change: (answer: Json) => void): App {
      return {
        request: async (input: string, init?: RequestInit) => {
          const res = await app.request(input, init);
          if (input !== url) return res;
          const answer = await res.json();
          change(answer);
          return new Response(JSON.stringify(answer), { status: res.status, headers: res.headers });
        },
      } as unknown as App;
    }

    test("the act names another agent's active legal body: Result: PASSES, exit 0, the two lookups read, the counterparty's sentence last", async () => {
      const { row } = linkedCharterBody({ choices: B });
      const theirs = counterpartyBody();
      const app = makeApp();
      const act = await servicesTo(app, theirs);

      const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
        [ACT_FILE]: act.text,
        [CONTENT_FILE]: CONTENT,
      });
      expect(ran.code).toBe(0);
      expect(ran.out).toEqual([
        ...servicesHead(row.bodyAddress as Address, act.digest),
        "Result: PASSES",
        ...signedAlone,
        ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS, ACT_CHECK_NOT_TOLD.counterpartyAsStated),
      ]);
      expect(ran.err).toEqual([]);
      // The lookup by agent, then the lookup by the legal body's own address, on the pinned base.
      expect(ran.asked).toEqual([RECORD, `${BASE}/legal-bodies/${theirs}`]);
    });

    test("the act names that agent's wallet in place of its legal body: Result: FAILS (counterparty_not_active), exit 1", async () => {
      const { row } = linkedCharterBody({ choices: B });
      counterpartyBody();
      const app = makeApp();
      // The other agent's wallet answers that agent's statement, about its legal body's address.
      const act = await servicesTo(app, OWNER);

      const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
        [ACT_FILE]: act.text,
        [CONTENT_FILE]: CONTENT,
      });
      expect(ran.code).toBe(1);
      expect(ran.out).toEqual([
        ...servicesHead(row.bodyAddress as Address, act.digest),
        "Result: FAILS (counterparty_not_active)",
        ACT_CHECK_SENTENCES.counterparty_not_active,
        ...signedAlone,
        ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS, ACT_CHECK_NOT_TOLD.counterpartyAsStated),
      ]);
      expect(ran.asked).toEqual([RECORD, `${BASE}/legal-bodies/${OWNER}`]);
    });

    test("the act names an address the record does not know: Result: FAILS (counterparty_not_active), exit 1", async () => {
      const { row } = linkedCharterBody({ choices: B });
      const app = makeApp();
      const unknown = bodyAddressOf(999);
      const act = await servicesTo(app, unknown);

      const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
        [ACT_FILE]: act.text,
        [CONTENT_FILE]: CONTENT,
      });
      expect(ran.code).toBe(1);
      expect(ran.out.slice(3, 5)).toEqual([
        "Result: FAILS (counterparty_not_active)",
        ACT_CHECK_SENTENCES.counterparty_not_active,
      ]);
      expect(ran.out.at(-1)).toBe(`- ${ACT_CHECK_NOT_TOLD.counterpartyAsStated}`);
      expect(ran.out[0]).toBe(servicesHead(row.bodyAddress as Address, act.digest)[0]);
      expect(ran.asked).toEqual([RECORD, `${BASE}/legal-bodies/${unknown}`]);
    });

    test("the act names the acting legal body itself: Result: FAILS (counterparty_not_named), its sentence, exit 1, no sentence of the counterparty", async () => {
      const { row } = linkedCharterBody({ choices: B });
      const own = row.bodyAddress as Address;
      const app = makeApp();
      const act = await servicesTo(app, own);

      const ran = await run(app, ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE], {
        [ACT_FILE]: act.text,
        [CONTENT_FILE]: CONTENT,
      });
      expect(ran.code).toBe(1);
      expect(ran.out).toEqual([
        ...servicesHead(own, act.digest),
        "Result: FAILS (counterparty_not_named)",
        NOT_NAMED,
        ...signedAlone,
        ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS),
      ]);
      expect(ACT_CHECK_SENTENCES.counterparty_not_named).toBe(NOT_NAMED);
      // The script reads the address the act names: the record answers the acting body's own
      // statement there, which verifies, and the check refuses it.
      expect(ran.asked).toEqual([RECORD, `${BASE}/legal-bodies/${own}`]);
    });

    test("a counterparty's statement changed on its way, a pending legal body shown as active: Result: FAILS (statement_not_verified), exit 1, nothing more told", async () => {
      const { row } = linkedCharterBody({ choices: B });
      const theirs = counterpartyBody({ status: "draft" });
      const app = makeApp();
      const theirUrl = `${BASE}/legal-bodies/${theirs}`;
      expect((await (await app.request(theirUrl)).json()).statement.message.standing).toBe(
        "pending",
      );
      const act = await servicesTo(app, theirs);
      const changed = altering(app, theirUrl, (answer) => {
        answer.standing = "active";
        answer.statement.message.standing = "active";
      });

      const ran = await run(changed, ["--act", ACT_FILE, ...PINS], { [ACT_FILE]: act.text });
      expect(ran.code).toBe(1);
      expect(ran.out).toEqual([
        ...servicesHead(row.bodyAddress as Address, act.digest),
        "Result: FAILS (statement_not_verified)",
        NOT_VERIFIED_SENTENCE,
      ]);
      expect(ran.err).toEqual([]);
      expect(ran.asked).toEqual([RECORD, theirUrl]);
    });

    test("a counterparty's statement no longer valid at the checker's clock: Result: FAILS (statement_not_verified), exit 1", async () => {
      const { row } = linkedCharterBody({ choices: B });
      const theirs = counterpartyBody();
      const app = makeApp();
      const theirUrl = `${BASE}/legal-bodies/${theirs}`;
      const act = await servicesTo(app, theirs);
      // The counterparty's statement is made 400 seconds before the clock: it expired 100 seconds
      // before it, and the agent's own statement is still valid.
      const stale = around(app, theirUrl, () => {
        const at = clock;
        clock = CLOCK_MS - 400_000;
        return () => {
          clock = at;
        };
      });

      const ran = await run(stale, ["--act", ACT_FILE, ...PINS], { [ACT_FILE]: act.text });
      expect(ran.code).toBe(1);
      expect(ran.out).toEqual([
        ...servicesHead(row.bodyAddress as Address, act.digest),
        "Result: FAILS (statement_not_verified)",
        NOT_VERIFIED_SENTENCE,
      ]);
      expect(ran.asked).toEqual([RECORD, theirUrl]);
    });
  });

  test("a document not in the form: refused before anything is read", async () => {
    const { row } = linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app));
    const lend = JSON.parse(act.text);
    lend.typedData.message.kind = "lend";

    const kind = await run(app, ["--act", ACT_FILE, ...PINS], {
      [ACT_FILE]: JSON.stringify(lend),
    });
    expect(kind.code).toBe(1);
    expect(kind.out).toEqual([
      `Agent 42, legal body ${row.bodyAddress}, chain ${CHAIN_ID}`,
      "Kind: lend. Amount: 150.00 US dollars. Issued 2026-10-07 18:00:00 UTC, to be signed before 2026-10-07 19:00:00 UTC.",
      // The digest is taken once the domain, the type and the words are the form's.
      `Digest: ${keccakOfChanged(lend)}`,
      "Result: FAILS (kind_unknown)",
      ACT_CHECK_SENTENCES.kind_unknown,
      "Signed by: no signature this check accepts.",
      "What the grant says: nothing read in the record allows this act.",
      ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS),
    ]);
    expect(kind.asked).toEqual([]);

    // A file that is not JSON at all, and one whose kind carries a terminal's control character.
    const notJson = await run(app, ["--act", ACT_FILE, ...PINS], { [ACT_FILE]: "not json" });
    expect(notJson.code).toBe(1);
    expect(notJson.out.slice(0, 3)).toEqual([
      "Digest: none: the document is not in the form",
      "Result: FAILS (act_malformed)",
      ACT_CHECK_SENTENCES.act_malformed,
    ]);
    lend.typedData.message.kind = "le\u001b[2Jnd\u009b";
    const escaped = await run(app, ["--act", ACT_FILE, ...PINS], {
      [ACT_FILE]: JSON.stringify(lend),
    });
    expect(escaped.out[1]).toBe(
      'Kind: "le\\u001b[2Jnd\\u009b". Amount: 150.00 US dollars. Issued 2026-10-07 18:00:00 UTC, to be signed before 2026-10-07 19:00:00 UTC.',
    );
    expect(notJson.asked).toEqual([]);
    expect(escaped.asked).toEqual([]);
  });

  test("a command that is not well formed: exit 3, the usage on standard error, nothing read", async () => {
    const app = makeApp();
    const files = { [ACT_FILE]: "{}", [CONTENT_FILE]: "x" };
    const cases: [string, string[], string][] = [
      ["no flag at all", [], "--act, --record-base and --attestor are required"],
      [
        "no attestor",
        ["--act", ACT_FILE, "--record-base", BASE],
        "--act, --record-base and --attestor are required",
      ],
      [
        "an attestor that is not an address",
        ["--act", ACT_FILE, "--record-base", BASE, "--attestor", "0xabc"],
        "--attestor must be an address: 40 hex digits, in lower case or with their EIP-55 checksum",
      ],
      [
        "an attestor with a wrong checksum",
        [
          "--act",
          ACT_FILE,
          "--record-base",
          BASE,
          "--attestor",
          TEST_ATTESTOR.address.replace(/[a-f]/, (c) => c.toUpperCase()),
        ],
        "--attestor must be an address: 40 hex digits, in lower case or with their EIP-55 checksum",
      ],
      [
        "a base that is no address",
        ["--act", ACT_FILE, "--record-base", "api.example.test", "--attestor", OWNER],
        "--record-base must be the http or https address the record is served at, with no query",
      ],
      [
        "a base with a query",
        ["--act", ACT_FILE, "--record-base", `${BASE}/?x=1`, "--attestor", OWNER],
        "--record-base must be the http or https address the record is served at, with no query",
      ],
      [
        "a base with a user and a password",
        [
          "--act",
          ACT_FILE,
          "--record-base",
          "https://user:pw@api.example.test",
          "--attestor",
          OWNER,
        ],
        "--record-base must be the http or https address the record is served at, with no query",
      ],
      [
        "a plain http base off this machine",
        ["--act", ACT_FILE, "--record-base", "http://api.example.test", "--attestor", OWNER],
        "--record-base must be an https address; plain http is taken only for a record on this machine (localhost)",
      ],
      [
        "a node that is no http address",
        ["--act", ACT_FILE, ...PINS, "--rpc", "file:///node"],
        "--rpc must be the http or https address of a node of the chain",
      ],
      [
        "a plain http node off this machine",
        ["--act", ACT_FILE, ...PINS, "--rpc", "http://node.example.test/v2/key-in-path"],
        "--rpc must be an https address; plain http is taken only for a node on this machine (localhost)",
      ],
      [
        "a clock that is not whole seconds",
        ["--act", ACT_FILE, ...PINS, "--now", "1791000000.5"],
        "--now must be unix seconds: a whole number, at most 15 digits",
      ],
      [
        "a flag given twice",
        ["--act", ACT_FILE, ...PINS, "--record-base", `https://${OTHER_HOST}`],
        "--record-base is given twice",
      ],
      [
        "an act file that cannot be read",
        ["--act", "/acts/missing.json", ...PINS],
        "the file given with --act could not be read: /acts/missing.json",
      ],
      [
        "a content file that cannot be read",
        ["--act", ACT_FILE, ...PINS, "--content", "/acts/missing.txt"],
        "the file given with --content could not be read: /acts/missing.txt",
      ],
    ];
    for (const [name, args, problem] of cases) {
      const ran = await run(app, args, files);
      expect(ran.code, name).toBe(3);
      expect(ran.out, name).toEqual([]);
      expect(ran.err, name).toEqual([`act:check: ${problem}`, USAGE]);
      expect(ran.asked, name).toEqual([]);
      expect(ran.nodes, name).toEqual([]);
    }

    // An option the command does not take, and a value with no option: node's own words.
    for (const args of [
      ["--act", ACT_FILE, ...PINS, "--verbose"],
      ["--act", ACT_FILE, ...PINS, "extra"],
    ]) {
      const ran = await run(app, args, files);
      expect(ran.code).toBe(3);
      expect(ran.err).toHaveLength(2);
      expect(ran.err[0]).toMatch(/^act:check: /);
      expect(ran.err[1]).toBe(USAGE);
      expect(ran.asked).toEqual([]);
    }
  });

  test("a plain http base on this machine (localhost): taken, and the lookup by agent is read on it", async () => {
    linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app));
    const local = "http://localhost:8787";

    const ran = await run(
      app,
      ["--act", ACT_FILE, "--record-base", local, "--attestor", TEST_ATTESTOR.address],
      { [ACT_FILE]: act.text },
    );
    expect(ran.code).not.toBe(3);
    expect(ran.err).toEqual([]);
    expect(ran.asked[0]).toBe(`${local}/legal-bodies/by-agent/42`);
  });

  test("--now: the checker's clock for the statement and the act alike", async () => {
    linkedCharterBody();
    const app = makeApp();
    const act = await actFrom(await lookup(app));
    // Past the document's time and the statement's: the statement no longer verifies.
    const late = await run(app, ["--act", ACT_FILE, ...PINS, "--now", String(CLOCK_S + 3_600)], {
      [ACT_FILE]: act.text,
    });
    expect(late.code).toBe(1);
    expect(late.out.slice(3, 5)).toEqual([
      "Result: FAILS (statement_not_verified)",
      NOT_VERIFIED_SENTENCE,
    ]);
    // Within both: the same act passes.
    const inTime = await run(app, ["--act", ACT_FILE, ...PINS, "--now", String(CLOCK_S + 120)], {
      [ACT_FILE]: act.text,
    });
    expect(inTime.code).toBe(0);
  });

  describe("with --rpc, an Agent Key that is an account holding code", () => {
    /** The node given with --rpc: its address holds a key, which no line may print. */
    const RPC = "https://node.example.test/v2/key-in-path";

    test("the node's account accepts the signature: Result: PASSES, and the block it was read at", async () => {
      const { row } = linkedCharterBody({ wallet: OWNER });
      const app = makeApp();
      const act = await actFrom(await lookup(app));
      const node = stubNode();

      const ran = await run(
        app,
        ["--act", ACT_FILE, ...PINS, "--content", CONTENT_FILE, "--rpc", RPC],
        { [ACT_FILE]: act.text, [CONTENT_FILE]: CONTENT },
        () => agentActNodeReader(node.transport),
      );
      expect(ran.code).toBe(0);
      expect(ran.out).toEqual([
        ...head(row.bodyAddress as Address, act.digest),
        "Result: PASSES",
        `Signed by: the Agent Key, an account that holds code, which accepted the signature under ERC-1271 at block ${BLOCK}.`,
        "What the grant says: the agent may make this act alone.",
        "This is a test record.",
        ...notTold(
          ...ACT_CHECK_NOT_TOLD_ALWAYS,
          ACT_CHECK_NOT_TOLD.thirtyDays,
          ACT_CHECK_NOT_TOLD.accountAccepted,
        ),
      ]);
      expect(ran.nodes).toEqual([RPC]);
      // The account asked is the Agent Key, about the document's digest.
      const call = node.calls.find((c) => c.method === "eth_call");
      expect((call?.params as [{ to: string; data: Hex }])[0]).toMatchObject({
        to: OWNER,
        data: isValidSignatureCall(act.digest, JSON.parse(act.text).signatures.agentKey),
      });
    });

    test("a node on this machine over plain http (localhost): taken, and asked", async () => {
      linkedCharterBody({ wallet: OWNER });
      const app = makeApp();
      const act = await actFrom(await lookup(app));
      const node = stubNode();
      const local = "http://localhost:8545";

      const ran = await run(
        app,
        ["--act", ACT_FILE, ...PINS, "--rpc", local],
        { [ACT_FILE]: act.text },
        () => agentActNodeReader(node.transport),
      );
      expect(ran.code).toBe(0);
      expect(ran.err).toEqual([]);
      expect(ran.nodes).toEqual([local]);
    });

    test("a node on another chain: Result: CANNOT TELL (node_other_chain), exit 2", async () => {
      linkedCharterBody({ wallet: OWNER });
      const app = makeApp();
      const act = await actFrom(await lookup(app));
      const node = stubNode({ chainId: toHex(1) });

      const ran = await run(
        app,
        ["--act", ACT_FILE, ...PINS, "--rpc", RPC],
        { [ACT_FILE]: act.text },
        () => agentActNodeReader(node.transport),
      );
      expect(ran.code).toBe(2);
      expect(ran.out.slice(3, 5)).toEqual([
        "Result: CANNOT TELL (node_other_chain)",
        ACT_CHECK_SENTENCES.node_other_chain,
      ]);
    });

    test("a node that fails: exit 3, and the node's address is never printed", async () => {
      linkedCharterBody({ wallet: OWNER });
      const app = makeApp();
      const act = await actFrom(await lookup(app));
      const node = stubNode({
        call: () => {
          throw new RpcRequestError({
            body: { method: "eth_call" },
            error: { code: -32603, message: `internal error at ${RPC}` },
            url: RPC,
          });
        },
      });

      const ran = await run(
        app,
        ["--act", ACT_FILE, ...PINS, "--rpc", RPC],
        { [ACT_FILE]: act.text },
        () => agentActNodeReader(node.transport),
      );
      expect(ran.code).toBe(3);
      expect(ran.out).toEqual([]);
      expect(ran.err).toHaveLength(1);
      expect(ran.err[0]).toMatch(/^The node given with --rpc could not be read: /);
      expect(ran.err.join("\n")).not.toContain("key-in-path");
    });
  });
});

// ── The node reader ───────────────────────────────────────────────────────────────────────────

const ERC1271 = parseAbi([
  "function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)",
]);
const OFFCHAIN_LOOKUP = parseAbi([
  "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
]);
const DIGEST = keccak256(stringToBytes("an act"));
/** A signature that is not 65 bytes: a contract account's own form. */
const SIGNATURE: Hex = `0x${"5a".repeat(97)}`;

function isValidSignatureCall(digest: Hex, signature: Hex): Hex {
  return encodeFunctionData({
    abi: ERC1271,
    functionName: "isValidSignature",
    args: [digest, signature],
  });
}

/** The digest of a document changed by hand, as the check takes it: viem's, over the object. */
function keccakOfChanged(act: Json): Hex {
  return hashTypedData(act.typedData);
}

/** A revert as a node answers one over JSON-RPC: code 3, with the revert's data. */
const revert = (data: Hex = "0x") =>
  new RpcRequestError({
    body: { method: "eth_call" },
    error: { code: 3, message: "execution reverted", data },
    url: "https://node.example.test",
  });

interface NodeAnswers {
  chainId?: Hex;
  block?: Hex;
  code?: Hex;
  /** The answer of eth_call, or a throw. */
  call?: () => Hex;
}

/** A node that answers the four reads of the reader from `o`, and records every request. */
function stubNode(o: NodeAnswers = {}) {
  const calls: { method: string; params: unknown }[] = [];
  const transport = custom(
    {
      async request({ method, params }: { method: string; params?: unknown }) {
        calls.push({ method, params });
        switch (method) {
          case "eth_chainId":
            return o.chainId ?? toHex(CHAIN_ID);
          case "eth_blockNumber":
            return o.block ?? toHex(BLOCK);
          case "eth_getCode":
            return o.code ?? CODE;
          case "eth_call":
            return (o.call ?? (() => MAGIC_WORD))();
          default:
            throw new Error(`the stub node does not answer ${method}`);
        }
      },
    },
    { retryCount: 0 },
  );
  return { transport, calls };
}

describe("the node reader", () => {
  test("code and the magic value: accepted; the code and the call read at the one block it names", async () => {
    const node = stubNode();
    expect(await agentActNodeReader(node.transport).erc1271(OWNER, DIGEST, SIGNATURE)).toEqual({
      chainId: CHAIN_ID,
      block: BLOCK,
      hasCode: true,
      accepted: true,
    });
    expect(node.calls.map((c) => c.method)).toEqual([
      "eth_blockNumber",
      "eth_chainId",
      "eth_getCode",
      "eth_call",
    ]);
    const [, , getCode, call] = node.calls;
    expect(getCode?.params).toEqual([OWNER, toHex(BLOCK)]);
    const [request, at] = call?.params as [{ to: Address; data: Hex }, Hex];
    expect(at).toBe(toHex(BLOCK));
    expect(request).toMatchObject({ to: OWNER, data: isValidSignatureCall(DIGEST, SIGNATURE) });
  });

  test("a revert: refused, at the block read", async () => {
    // Code 3 with data, as most nodes answer; and -32000 with the words, as some answer a revert
    // with no data.
    for (const thrown of [
      revert(),
      new RpcRequestError({
        body: { method: "eth_call" },
        error: { code: -32000, message: "execution reverted" },
        url: "https://node.example.test",
      }),
    ]) {
      const node = stubNode({
        call: () => {
          throw thrown;
        },
      });
      expect(await agentActNodeReader(node.transport).erc1271(OWNER, DIGEST, SIGNATURE)).toEqual({
        chainId: CHAIN_ID,
        block: BLOCK,
        hasCode: true,
        accepted: false,
      });
    }
  });

  test("no code: refused, and the account is not called", async () => {
    const node = stubNode({ code: "0x" });
    expect(await agentActNodeReader(node.transport).erc1271(OWNER, DIGEST, SIGNATURE)).toEqual({
      chainId: CHAIN_ID,
      block: BLOCK,
      hasCode: false,
      accepted: false,
    });
    expect(node.calls.map((c) => c.method)).not.toContain("eth_call");
  });

  test("another chain id: reported as the node gives it, for the check to compare", async () => {
    const node = stubNode({ chainId: toHex(1) });
    expect(await agentActNodeReader(node.transport).erc1271(OWNER, DIGEST, SIGNATURE)).toEqual({
      chainId: 1,
      block: BLOCK,
      hasCode: true,
      accepted: true,
    });
  });

  test("an answer that is not the magic value in its first word: refused; the factory's rule reads only that word", async () => {
    const answers: [Hex, boolean][] = [
      ["0x", false],
      ["0x1626ba7e", false],
      [`0x${"00".repeat(28)}1626ba7e`, false],
      [`0xffffffff${"00".repeat(28)}`, false],
      [`0x1626ba7e${"00".repeat(27)}01`, false],
      [`0x${"1626BA7E"}${"00".repeat(28)}`, true],
      [`${MAGIC_WORD}${"00".repeat(32)}`, true],
    ];
    for (const [answer, accepted] of answers) {
      const node = stubNode({ call: () => answer });
      const read = await agentActNodeReader(node.transport).erc1271(OWNER, DIGEST, SIGNATURE);
      expect(read.accepted, answer).toBe(accepted);
    }
  });

  test("a revert that asks for an offchain lookup (EIP-3668): refused, and nothing is fetched", async () => {
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ data: MAGIC_WORD })));
    const lookupData = encodeErrorResult({
      abi: OFFCHAIN_LOOKUP,
      errorName: "OffchainLookup",
      args: [OWNER, [`https://${OTHER_HOST}/{sender}/{data}`], "0x", "0x1626ba7e", "0x"],
    });
    let calls = 0;
    const node = stubNode({
      call: () => {
        calls += 1;
        if (calls === 1) throw revert(lookupData);
        return MAGIC_WORD;
      },
    });
    const read = await agentActNodeReader(node.transport).erc1271(OWNER, DIGEST, SIGNATURE);
    expect(read).toEqual({ chainId: CHAIN_ID, block: BLOCK, hasCode: true, accepted: false });
    expect(fetched).not.toHaveBeenCalled();
    expect(calls).toBe(1);
  });

  test("a node that fails: the reader throws, never an answer", async () => {
    const failing: NodeAnswers[] = [
      {
        call: () => {
          throw new RpcRequestError({
            body: { method: "eth_call" },
            error: { code: -32603, message: "internal error" },
            url: "https://node.example.test",
          });
        },
      },
      {
        call: () => {
          throw new Error("socket hang up");
        },
      },
    ];
    for (const answers of failing) {
      const node = stubNode(answers);
      await expect(
        agentActNodeReader(node.transport).erc1271(OWNER, DIGEST, SIGNATURE),
      ).rejects.toThrow();
    }
    const noCode = custom(
      {
        async request({ method }: { method: string }) {
          if (method === "eth_getCode") throw new Error("socket hang up");
          return method === "eth_chainId" ? toHex(CHAIN_ID) : toHex(BLOCK);
        },
      },
      { retryCount: 0 },
    );
    await expect(agentActNodeReader(noCode).erc1271(OWNER, DIGEST, SIGNATURE)).rejects.toThrow();
  });
});

/** The usage line the script prints after a command it cannot run. */
const USAGE =
  "Usage: npm run act:check -- --act <file> --record-base <url> --attestor <address> [--rpc <url>] [--content <file>] [--now <unix seconds>]";
