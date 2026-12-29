/**
 * A CONTRACT ACCOUNT AS THE AGENT KEY, ON A LOCAL CHAIN: an agent whose wallet in the identity
 * registry is an account that holds code signs an act in the form `novi.agent-act/1`, and the
 * check a counterparty runs (`npm run act:check`) accepts it by asking a node of the chain whether
 * the account accepts the signature, under ERC-1271.
 *
 * The real API app with its order doors, the statement by agent and the Charter record; the real
 * repositories over a database file and a file document store; the real sweeper; and the real
 * chain adapter over anvil, where the real NoviController relays the create to the real
 * LegalBodyFactory. The deployment serves the Charter pair of the changeable guardian
 * (`2026-12-draft-8`), once the checks the server runs at start for that pair pass against this
 * file's factory: the Guardian's company is declared under its declaration and checked as the
 * operator records a passed check, and the order carries grant `A` of the grant fixtures. The
 * identity registry is the mock registry the factory reads. The agent's wallet is a
 * `MockERC1271Wallet` whose one signer is a key made in this file: the identity's owner sets the
 * wallet as the agent's with the signer's signature, which the registry asks the wallet to accept
 * under ERC-1271.
 *
 * The check runs as the script runs it (`runActCheck`): its reads of the record go to the app at
 * the record's base, every request from a client of its own, and the node of `--rpc` is the anvil
 * node, read by the reader the script wires (`agentActNodeReader`). Every question put to that
 * reader is kept with its answer, so a case pins whether the node was asked and what it said.
 * The builder of `scripts/contract-wallet-act.mts build-act` (`actFromRecord`) reads the same app
 * the same way, with this file's contract account in the place of the Safe and this chain's id in
 * the place of Arc testnet's.
 *
 * One chain, one deployment and one linked legal body for the file. Each case mines a block
 * first, since the adapter believes no head more than 120 seconds old. The last case changes the
 * wallet's answer, then changes it back: it stays last.
 *
 * The platform's keys, the identity's owner and the Guardian are derived from anvil's published
 * test mnemonic; the wallet's signer and the other key are made in this file. Every name and
 * filing number is an invention.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import {
  http,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type TestClient,
  createPublicClient,
  createTestClient,
  hashTypedData,
  keccak256,
  parseAbi,
  parseEther,
  serializeErc6492Signature,
  size,
  stringToBytes,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type ActFromRecordInput,
  Refusal,
  actFromRecord,
} from "../../scripts/contract-wallet-act.mjs";
import { iIdentityRegistryAbi, mockIdentityRegistryAbi } from "../../src/abis/generated";
import { ArcAdapter } from "../../src/adapters/arc/arcAdapter";
import { LegalBodyChain } from "../../src/adapters/arc/legalBodyChain";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { TokenBucket } from "../../src/api/routes/agentBook";
import { anvilChain } from "../../src/chains";
import { runActCheck } from "../../src/cli/actCheck";
import {
  DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS,
  LEGAL_BODY_FLOW_DEFAULTS,
} from "../../src/config/env";
import { guardianFactsOf } from "../../src/founder/wiring";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import {
  AGENT_ACT_FORM,
  type AgentActTypedData,
  agentActWire,
  buildAgentAct,
} from "../../src/legalBody/agentAct";
import {
  ACT_CHECK_NOT_TOLD,
  ACT_CHECK_NOT_TOLD_ALWAYS,
  ACT_CHECK_SENTENCES,
  type ActChainReader,
  checkAgentAct,
} from "../../src/legalBody/agentActCheck";
import { agentActNodeReader } from "../../src/legalBody/agentActNode";
import type { CharterRecordDeps } from "../../src/legalBody/charterRecord";
import { expireStaleCustomerCompanies } from "../../src/legalBody/customerCompany";
import { expireEvidenceBytes } from "../../src/legalBody/evidence";
import type { LegalBodyOrderDeps } from "../../src/legalBody/orders";
import type { LegalBodyStatementDeps } from "../../src/legalBody/statements";
import {
  HOUSEKEEPING_BATCH,
  LEGAL_BODY_SWEEP_MAX_PER_TICK,
  LegalBodySweeper,
} from "../../src/legalBody/sweeper";
import { legalTextsOf } from "../../src/legalBody/texts/sets";
import { SqliteCharterGrantChangeRepository } from "../../src/persistence/charterGrantChangeRepository";
import { SqliteCharterGrantRepository } from "../../src/persistence/charterGrantRepository";
import { SqliteCharterPublicationRepository } from "../../src/persistence/charterPublicationRepository";
import { SqliteCompanyCheckRepository } from "../../src/persistence/companyCheckRepository";
import { SqliteCompanyDeclarationRepository } from "../../src/persistence/companyDeclarationRepository";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteDocumentIndexRepository } from "../../src/persistence/documentIndexRepository";
import { FileDocumentStore } from "../../src/persistence/documentStore";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteLegalBodyAdoptionRepository } from "../../src/persistence/legalBodyAdoptionRepository";
import { SqliteLegalBodyRepository } from "../../src/persistence/legalBodyRepository";
import { SqliteLegalBodyStatementRepository } from "../../src/persistence/legalBodyStatementRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { sessionDepsOf } from "../helpers/accounts";
import { type AnvilHandle, startAnvil } from "../helpers/anvil";
import { sandboxCustomerCompanyDeps, worldFor } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import { type Json, answerOf, call } from "../helpers/legalBodyFixtures";
import {
  COMPANY_NAME,
  type Guardian,
  JWT_SECRET,
  type LinkedHarness,
  assertServedAtStart,
  identityOfKey,
  keyAt,
  mined,
  newGuardian,
  pointerFrom,
  setPointer,
  walletOf,
} from "../helpers/legalBodyLinkedHarness";
import {
  type LegalBodyStack,
  deployContract,
  deployLegalBodyStack,
} from "../helpers/legalBodyStack";

/** This file's own port: 8545 to 8556 belong to the other anvil-based files and the local chain. */
const PORT = 8557;

/** Signs and pays for every create: the backend's platform key. */
const executor = keyAt(0);
/** The controller's role administrator. */
const admin = keyAt(1);
/** The identity's owner. It sets the contract account as the agent's wallet. */
const owner = keyAt(2);
/** Deploys the contracts. */
const deployer = keyAt(4);
/** Signs every statement: an anvil test key, and no other role here. */
const attestor = keyAt(6);
/** The Guardian: a key anvil does not fund. */
const GUARDIAN_INDEX = 10;
/** The one signer of the agent's contract account: a key made for this file. */
const signer: PrivateKeyAccount = privateKeyToAccount(generatePrivateKey());
/** A key the agent's contract account does not answer for, made for this file. */
const otherKey: PrivateKeyAccount = privateKeyToAccount(generatePrivateKey());

/** The links the deployment serves: placeholders. */
const TRANSPARENCY = "https://www.example.test/transparency";
/** The record's base, as a counterparty pins it, and the statement by agent on it. */
const RECORD_BASE = "https://api.example.test";
const STATEMENT_BASE = `${RECORD_BASE}/legal-bodies/by-agent/`;
/** The form's address on the same base. */
const ACT_FORM = `${RECORD_BASE}/legal-bodies/act-form/1`;

/** The Charter pair, by its agreement's version, as a deployment names it: the Charter of the
 *  changeable guardian. */
const CHARTER_VERSION = "2026-12-draft-8";
const ORDERS = "/legal-body-orders";
/** A wallet change's deadline, after the latest block: the identity registry takes at most 300
 *  seconds. */
const WALLET_SET_DEADLINE_SECONDS = 120n;

/** The bytes of what the act is about, as the two parties hold them. */
const CONTENT = stringToBytes("purchase order 1: two hours of compute");
const ACT_FILE = "/acts/act.json";
const CONTENT_FILE = "/acts/order.txt";
/** A purchase grant `A` lets the agent make alone: up to 200.00 per act. */
const ACT_KIND = "buy";
const ACT_AMOUNT = "150.00";
/** The account factory an ERC-6492 wrapper names: a placeholder, since the check refuses a
 *  wrapped signature on its marker alone. */
const WRAPPER_FACTORY: Address = "0x00000000000000000000000000000000000000f2";

const walletAbi = parseAbi(["function setRefuseAll(bool v)"]);

let anvil: AnvilHandle | undefined;
let rpcUrl = "";
let pub: PublicClient;
/** anvil's own controls: mine a block, set a balance. */
let node: TestClient;
let stack: LegalBodyStack;
let dir: string;
let d: Deployment;

/** What the file's one setup made: the Guardian, the identity, its contract account, the linked
 *  legal body, the statement's first answer, and the act the signer signed. */
let g: Guardian;
let agentId: bigint;
let wallet: Address;
let made: { id: string; body: Address };
let answer: Json;
let act: { typedData: AgentActTypedData; digest: Hex; signature: Hex; text: string };

// ── The deployment ────────────────────────────────────────────────────────────────────────────

/** What the file runs on: its database, its app, and the harness the linked order is made with. */
interface Deployment {
  db: Database.Database;
  app: ReturnType<typeof buildApiApp>;
  h: LinkedHarness;
}

/** A throttle that always has a token: the order doors' caps are not under test here. */
const open = () => ({ take: () => true });

/**
 * The deployment as the composition root wires it where the legal-body feature is on, the
 * attestation key is set and the agreement's version names the Charter pair: the order doors and
 * the sweeper on that pair, the declared company's doors on its declaration, the statement by
 * agent, and the Charter record beside it. The chain adapter reads each fact of a statement with a
 * call of its own.
 */
function deploy(lb: LegalBodyChain): Deployment {
  const db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  const texts = legalTextsOf(CHARTER_VERSION);
  const companies = new SqliteCompanyRepository(db);
  const declarations = new SqliteCompanyDeclarationRepository(db);
  const checks = new SqliteCompanyCheckRepository(db);
  const documents = new SqliteDocumentIndexRepository(db);
  const docStore = new FileDocumentStore(join(dir, "documents"));
  const store = new SqliteWorldStore(db);
  const legalBodies = new SqliteLegalBodyRepository(db);
  const grants = new SqliteCharterGrantRepository(db);
  const grantChanges = new SqliteCharterGrantChangeRepository(db);
  const requests = new SqliteFormationRepository(db);
  const world = worldFor(store);
  const deployment = { chainId: anvilChain.id, factory: stack.factory };

  const orderDeps: LegalBodyOrderDeps = {
    repo: legalBodies,
    adoptions: new SqliteLegalBodyAdoptionRepository(db),
    grants,
    grantChanges,
    companies,
    declarations,
    checks,
    formationSteps: (companyId) => requests.stepsOf(companyId),
    world,
    // A sandbox: the Guardian's identity record is never read, and the testnet box holds none.
    identity: undefined,
    chain: lb,
    docStore,
    deployment,
    identityRegistry: stack.registry,
    texts,
    // The Charter's wording is a draft, which only a sandbox serves.
    environment: "sandbox",
    ...LEGAL_BODY_FLOW_DEFAULTS,
    doorBudget: open(),
    tenantBucket: open,
    identityBucket: open,
    transaction: (fn) => legalBodies.transaction(fn),
    sleep: async () => {},
    ordersNotOpen: false,
    guardianFacts: guardianFactsOf(db),
  };
  const customerDeps = sandboxCustomerCompanyDeps(
    { db, companies, declarations, checks, store },
    Date.now,
    {
      chainId: anvilChain.id,
      factory: stack.factory,
      paymentRequired: false,
      world,
      text: texts.declaration,
      productionNeeds: texts.productionNeeds,
    },
  );
  const sweeper = new LegalBodySweeper({
    ...orderDeps,
    intervalMs: DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS,
    maxPerTick: LEGAL_BODY_SWEEP_MAX_PER_TICK,
    housekeeping: {
      expireEvidence: () => expireEvidenceBytes({ documents, docStore }, HOUSEKEEPING_BATCH),
      expireStaleCompanies: () =>
        expireStaleCustomerCompanies(
          {
            companies,
            declarations,
            checks,
            hasOpenLegalBody: (companyId: string) =>
              legalBodies.hasOpenForCompany(companyId, Date.now()),
            transaction: (fn) => legalBodies.transaction(fn),
          },
          HOUSEKEEPING_BATCH,
        ),
    },
  });

  const legalBodyStatements: LegalBodyStatementDeps = {
    repo: legalBodies,
    statements: new SqliteLegalBodyStatementRepository(db),
    companies,
    checks,
    declarations,
    formationSteps: (companyId) => requests.stepsOf(companyId),
    world,
    // A sandbox: the Guardian's identity record is never read, and the testnet box holds none.
    identity: undefined,
    chain: lb,
    deployment,
    identityRegistry: stack.registry,
    environment: "sandbox",
    signer: attestor,
    readBudget: new TokenBucket(30, 1),
    network: "testnet",
    links: { transparency: TRANSPARENCY, statementBase: STATEMENT_BASE, actForm: ACT_FORM },
  };
  const legalBodyCharter: CharterRecordDeps = {
    bodies: legalBodies,
    grants,
    grantChanges,
    publications: new SqliteCharterPublicationRepository(db),
    docStore,
  };
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    chainId: anvilChain.id,
    identityRegistry: stack.registry,
    repo: new SqliteEntityRepository(db),
    jobs: new SqliteJobRepository(db),
    companies,
    documents,
    docStore,
    formationSteps: (id: string) => requests.stepsOf(id),
    customerFacts: {
      declarations,
      checks,
      hasLinkedLegalBody: (companyId: string) => legalBodies.hasLinkedForCompany(companyId),
    },
    legalBodyOrders: orderDeps,
    legalBodyStatements,
    legalBodyCharter,
    runner: {} as never,
    platformManagerAddress: "0x000000000000000000000000000000000000000A",
    walletProviderDefault: "turnkey",
    circleCustodyAvailable: false,
    fullProductAvailable: true,
    turnkeyCustodyAvailable: true,
  };
  const app = buildApiApp(deps as ApiDeps);
  return {
    db,
    app,
    h: {
      rpcUrl,
      pub,
      stack,
      app,
      tick: () => sweeper.tick(),
      checks,
      store,
      sessionStores: sessionDepsOf(db),
      customerDeps,
      now: Date.now,
    },
  };
}

// ── The chain, as the identity's owner and the wallet's signer use it ─────────────────────────

/**
 * The owner sets the contract account `account` as its identity's wallet. The registry wants a
 * signature over the raw digest it computes (`walletSetDigest`) that the new wallet accepts: the
 * signer's own, which the account accepts under ERC-1271. The deadline is two minutes after the
 * latest block.
 */
async function setContractAsAgentWallet(account: Address, by: PrivateKeyAccount): Promise<void> {
  const { timestamp } = await pub.getBlock({ blockTag: "latest" });
  const deadline = timestamp + WALLET_SET_DEADLINE_SECONDS;
  const digest = await pub.readContract({
    address: stack.registry,
    abi: mockIdentityRegistryAbi,
    functionName: "walletSetDigest",
    args: [agentId, account, owner.address, deadline],
  });
  await mined(
    pub,
    await walletOf(rpcUrl, owner).writeContract({
      address: stack.registry,
      abi: iIdentityRegistryAbi,
      functionName: "setAgentWallet",
      args: [agentId, account, deadline, await by.sign({ hash: digest })],
      account: owner,
      chain: anvilChain,
    }),
  );
}

/** The signer turns the account's refusal of every signature on or off. */
async function refuseAll(on: boolean): Promise<void> {
  await mined(
    pub,
    await walletOf(rpcUrl, signer).writeContract({
      address: wallet,
      abi: walletAbi,
      functionName: "setRefuseAll",
      args: [on],
      account: signer,
      chain: anvilChain,
    }),
  );
}

// ── The doors, as the Guardian's client calls them ────────────────────────────────────────────

/** One request of the Guardian to an order door. */
async function door(method: "GET" | "POST", path: string, body?: object) {
  return answerOf(await call(d.app, method, path, g.token, body));
}

/**
 * The Guardian's order on the Charter with grant `A`, adopted with the Guardian's own wallet for
 * the identity (the served adoption message, in the factory's form, naming the contract account as
 * the agent's key, signed as it arrives), linked for the identity by the owner's signature of the
 * served link message as it arrives, then pointed at by the owner as the binding door's intent
 * describes: the sweeper's next tick sees it linked. The steps of the harness's `linkedOrder`, with
 * the grant the Charter requires on the order.
 */
async function linkedCharterOrder(): Promise<{ id: string; body: Address }> {
  const ordered = await door("POST", ORDERS, { companyId: g.companyId, grant: structuredClone(A) });
  expect(ordered.status).toBe(201);
  const id: string = ordered.body.id;
  // A block after the order is placed, as the chain makes one every half second: the message door
  // dates the adoption by the head, and takes no head from before the second the order was placed.
  await node.mine({ blocks: 1 });
  const adoption = await door("POST", `${ORDERS}/${id}/adoption-message`, {
    agentId: agentId.toString(),
  });
  expect(adoption.status).toBe(200);
  expect(adoption.body.typedData.primaryType).toBe("LegalBodyAdoption");
  expect(adoption.body.typedData.message).toMatchObject({
    agentId: agentId.toString(),
    agentKey: wallet,
    guardian: g.address,
  });
  const adopted = await door("POST", `${ORDERS}/${id}/adoption`, {
    agentId: agentId.toString(),
    issuedAt: adoption.body.issuedAt,
    signature: await g.account.signTypedData(adoption.body.typedData),
  });
  expect(adopted.status).toBe(200);
  const served = await door("POST", `${ORDERS}/${id}/link-message`, {
    agentId: agentId.toString(),
    ttlSeconds: 3_600,
  });
  expect(served.status).toBe(200);
  const { typedData } = served.body;
  const linked = await door("POST", `${ORDERS}/${id}/link`, {
    message: typedData.message,
    signature: await owner.signTypedData(typedData),
  });
  expect(linked.status).toBe(200);
  expect(linked.body).toMatchObject({ id, state: "deployed", agentId: agentId.toString() });
  const body: Address = linked.body.bodyAddress;

  const binding = await door("GET", `${ORDERS}/${id}/binding`);
  expect(binding.status).toBe(200);
  await setPointer(d.h, owner, agentId, pointerFrom(binding.body.intent));
  await d.h.tick();
  const after = await door("GET", `${ORDERS}/${id}/binding`);
  expect(after.body).toMatchObject({ state: "linked", bodyAddress: body, intent: null });
  return { id, body };
}

// ── Asking, as a counterparty does ────────────────────────────────────────────────────────────

/** How many public requests the file has made: each comes from a client of its own, so the
 *  per-client limiter is not what a case reads. */
let clients = 0;

/** The client of the next public request: the proxy appends the client's address last. */
function nextClient(): string {
  clients += 1;
  return `198.51.100.7, 2001:db8::${clients.toString(16)}`;
}

/** The statement by agent for this file's agent, as anyone asks for it. */
async function lookup(): Promise<{ status: number; body: Json }> {
  const res = await d.app.request(`/legal-bodies/by-agent/${agentId}`, {
    headers: { "x-forwarded-for": nextClient() },
  });
  return { status: res.status, body: await res.json() };
}

/** One read of the record, as a counterparty's client sends it: to the app, from a client of its
 *  own. */
async function recordFetch(url: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-forwarded-for", nextClient());
  return d.app.request(url, { ...init, headers });
}

/** The wire form of the act `typedData` with `agentKey` as the Agent Key's signature, as the
 *  file a counterparty is handed. */
function actText(typedData: AgentActTypedData, agentKey: Hex): string {
  return JSON.stringify(agentActWire(typedData, { agentKey, guardianWallet: null }));
}

/** The node reader the script wires, over the anvil node. */
const nodeReader = (): ActChainReader => agentActNodeReader(http(rpcUrl));

/** One question put to the node's reader, and its answer. */
interface NodeRead {
  address: Address;
  digest: Hex;
  signature: Hex;
  answer?: Awaited<ReturnType<ActChainReader["erc1271"]>>;
}

/** A run of the script: its exit code, what it printed on each stream, and what the node was
 *  asked. */
interface Ran {
  code: number;
  out: string[];
  err: string[];
  node: NodeRead[];
}

/**
 * Runs `npm run act:check -- --act <file> --record-base <base> --attestor <the statement's>
 * --content <file>`, with `--rpc <the anvil node>` unless `rpc` is false. The reads of the record
 * go to the app; the node's reader is the one the script wires, its questions kept.
 */
async function actCheck(text: string, o: { rpc?: boolean } = {}): Promise<Ran> {
  const ran: Ran = { code: -1, out: [], err: [], node: [] };
  const args = [
    "--act",
    ACT_FILE,
    "--record-base",
    RECORD_BASE,
    "--attestor",
    answer.statement.attestor,
    "--content",
    CONTENT_FILE,
  ];
  if (o.rpc !== false) args.push("--rpc", rpcUrl);
  const files: Record<string, Uint8Array> = {
    [ACT_FILE]: stringToBytes(text),
    [CONTENT_FILE]: CONTENT,
  };
  ran.code = await runActCheck(args, {
    fetch: recordFetch,
    nowMs: Date.now,
    out: (line) => ran.out.push(line),
    err: (line) => ran.err.push(line),
    readFile: async (path) => {
      const file = files[path];
      if (file === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
      return file;
    },
    node: (url) => {
      const reader = agentActNodeReader(http(url));
      return {
        async erc1271(address, digest, signature) {
          const read: NodeRead = { address, digest, signature };
          ran.node.push(read);
          read.answer = await reader.erc1271(address, digest, signature);
          return read.answer;
        },
      };
    },
  });
  return ran;
}

/** The head of the chain, read uncached: viem keeps a block number for a few seconds. */
const head = () => pub.getBlockNumber({ cacheTime: 0 });

/** The lines that close every result: the heading, then its sentences. */
const notTold = (...sentences: string[]) => [
  "What this check does not tell:",
  ...sentences.map((sentence) => `- ${sentence}`),
];

/** What `build-act` is given for this file's act: the act's own choices, as the setup makes
 *  them, the contract account as the wallet the record must name, and the act's issue time. */
function buildActInput(o: Partial<ActFromRecordInput> = {}): ActFromRecordInput {
  return {
    recordBase: RECORD_BASE,
    agentId,
    kind: ACT_KIND,
    amountUsd: ACT_AMOUNT,
    content: CONTENT,
    counterparty: null,
    withGuardian: false,
    signWithinSeconds: 3_600n,
    wallet,
    chainId: anvilChain.id,
    nowSeconds: BigInt(act.typedData.message.issuedAt),
    fetch: recordFetch,
    ...o,
  };
}

// ── The setup ─────────────────────────────────────────────────────────────────────────────────

beforeAll(async () => {
  // The app's ops lines are not this file's output.
  vi.spyOn(console, "log").mockImplementation(() => {});
  anvil = await startAnvil(PORT);
  rpcUrl = anvil.rpcUrl;
  pub = createPublicClient({ chain: anvilChain, transport: http(rpcUrl, { retryCount: 0 }) });
  node = createTestClient({ chain: anvilChain, mode: "anvil", transport: http(rpcUrl) });
  stack = await deployLegalBodyStack({
    deployer: walletOf(rpcUrl, deployer),
    admin: walletOf(rpcUrl, admin),
    pub,
    executor: executor.address,
  });
  // Before any order: the checks the server runs at start for the pair it serves pass against
  // this file's factory.
  await assertServedAtStart(pub, { factory: stack.factory, agreementVersion: CHARTER_VERSION });
  const arc = new ArcAdapter({
    publicClient: pub,
    managerWallet: walletOf(rpcUrl, executor),
    sendClient: pub,
    chainId: anvilChain.id,
    // The entity factory, a placeholder: the legal-body path never calls it.
    factory: "0x00000000000000000000000000000000000000f1",
    identityRegistry: stack.registry,
    controller: stack.controller,
  });
  const lb = new LegalBodyChain({
    publicClient: pub,
    arc,
    chainId: anvilChain.id,
    factory: stack.factory,
    identityRegistry: stack.registry,
    // The stack deploys a factory that lists versions, proved so at start in production.
    factoryListsVersions: true,
    // The version offered to new legal bodies, as the setting gives it by default.
    startVersion: 1n,
    maxHeadAgeSeconds: 120,
  });
  dir = mkdtempSync(join(tmpdir(), "legal-body-contract-wallet-act-"));
  d = deploy(lb);

  // The Guardian, the identity of the owner's key, and the contract account as its wallet.
  g = await newGuardian(d.h, GUARDIAN_INDEX);
  agentId = await identityOfKey(d.h, owner);
  wallet = await deployContract(walletOf(rpcUrl, deployer), pub, "MockERC1271Wallet", [
    signer.address,
  ]);
  await setContractAsAgentWallet(wallet, signer);

  // The order on the Charter, linked; the statement's first answer publishes the Charter.
  made = await linkedCharterOrder();
  const first = await lookup();
  expect(first.status).toBe(200);
  answer = first.body;

  // The act, made from that answer as an agent makes it, and the signer's signature of its
  // digest: the document as a wallet receives it, hashed as EIP-712 hashes it.
  const m = answer.statement.message;
  const issuedAt = BigInt(Math.floor(Date.now() / 1_000));
  const typedData = buildAgentAct({
    chainId: Number(m.chainId),
    factory: m.factory,
    legalName: m.legalName,
    filingNumber: m.filingNumber,
    agentId: BigInt(m.agentId),
    legalBody: m.legalBody,
    record: answer.charter.actForm.record,
    grantDigest: answer.charter.grants[0].digest,
    kind: ACT_KIND,
    amountUsd: ACT_AMOUNT,
    counterpartyLegalBody: zeroAddress,
    contentHash: keccak256(CONTENT),
    guardianWallet: zeroAddress,
    issuedAt,
    signBefore: issuedAt + 3_600n,
  });
  const digest = hashTypedData(JSON.parse(JSON.stringify(typedData)));
  const signature = await signer.sign({ hash: digest });
  act = { typedData, digest, signature, text: actText(typedData, signature) };
}, 120_000);

afterAll(() => {
  vi.restoreAllMocks();
  d?.db.close();
  anvil?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  // A head more than 120 seconds old is not believed: every case starts on a fresh block.
  await node.mine({ blocks: 1 });
});

// ── The cases ─────────────────────────────────────────────────────────────────────────────────

describe("a contract account as the Agent Key signs an act, on a local chain", () => {
  test("the statement names the contract as the agent's wallet and publishes the form", async () => {
    // The registry names the contract as the agent's wallet, and the contract holds code.
    await expect(
      pub.readContract({
        address: stack.registry,
        abi: iIdentityRegistryAbi,
        functionName: "getAgentWallet",
        args: [agentId],
      }),
    ).resolves.toBe(wallet);
    expect(size((await pub.getCode({ address: wallet })) ?? "0x")).toBeGreaterThan(0);

    const res = await lookup();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ agentId: agentId.toString(), legalBody: true });
    const m = res.body.statement.message;
    expect(res.body.statement.attestor).toBe(attestor.address);
    expect(m).toMatchObject({
      chainId: String(anvilChain.id),
      factory: stack.factory,
      legalBody: made.body,
      agentId: agentId.toString(),
      agentWallet: wallet,
      agentWalletIsContract: true,
      identityOwnerIsContract: false,
      identityOwnerAtCreation: owner.address,
      bindingState: "linked",
      standing: "active",
      legalName: COMPANY_NAME,
      filingNumber: g.filingNumber,
      environment: "sandbox",
    });

    expect(res.body.charter).toMatchObject({
      status: "published",
      text: { version: CHARTER_VERSION },
      grants: [{ number: 1, version: 1, state: "in_force" }],
      agentKey: { state: "separate", address: wallet, readAtBlock: m.observedAtBlock, note: null },
      guardianWallet: g.address,
      actForm: {
        status: "published",
        form: AGENT_ACT_FORM,
        url: ACT_FORM,
        record: `${STATEMENT_BASE}${agentId}`,
      },
    });
  });

  test("an act signed by the wallet's signer passes the check through the node", async () => {
    expect(size(act.signature)).toBe(65);

    const ran = await actCheck(act.text);
    const at = await head();

    expect(ran.err).toEqual([]);
    expect(ran.code).toBe(0);
    expect(ran.out[2]).toBe(`Digest: ${act.digest}`);
    expect(ran.out.slice(3)).toEqual([
      "Result: PASSES",
      `Signed by: the Agent Key, an account that holds code, which accepted the signature under ERC-1271 at block ${at}.`,
      "What the grant says: the agent may make this act alone.",
      "This is a test record.",
      ...notTold(
        ...ACT_CHECK_NOT_TOLD_ALWAYS,
        ACT_CHECK_NOT_TOLD.thirtyDays,
        ACT_CHECK_NOT_TOLD.accountAccepted,
      ),
    ]);
    // The node was asked once, about the contract, at the head of this chain: it holds code and
    // accepted the signer's signature.
    expect(ran.node).toEqual([
      {
        address: wallet,
        digest: act.digest,
        signature: act.signature,
        answer: { chainId: anvilChain.id, block: at, hasCode: true, accepted: true },
      },
    ]);

    // The check itself, given the same record's answer and the same node: the signature was
    // accepted under ERC-1271, read at that block.
    const res = await lookup();
    expect(res.status).toBe(200);
    const result = await checkAgentAct({
      act: JSON.parse(act.text),
      answer: res.body,
      recordUrl: `${STATEMENT_BASE}${agentId}`,
      nowSeconds: Math.floor(Date.now() / 1_000),
      chain: nodeReader(),
      content: CONTENT,
    });
    expect(result).toMatchObject({
      verdict: "passes",
      reason: null,
      digest: act.digest,
      signedBy: "agent_key",
      agentSignature: "erc1271",
      readAtBlock: at.toString(),
      grantSays: "agent_alone",
    });
  });

  test("without a node the same act is not accepted", async () => {
    const ran = await actCheck(act.text, { rpc: false });

    expect(ran.err).toEqual([]);
    expect(ran.code).toBe(2);
    expect(ran.out.slice(3)).toEqual([
      "Result: CANNOT TELL (node_needed)",
      ACT_CHECK_SENTENCES.node_needed,
      "Signed by: no signature this check accepts.",
      "What the grant says: the agent may make this act alone.",
      "This is a test record.",
      ...notTold(...ACT_CHECK_NOT_TOLD_ALWAYS, ACT_CHECK_NOT_TOLD.thirtyDays),
    ]);
    expect(ran.node).toEqual([]);
  });

  test("another key's signature is refused by the wallet", async () => {
    const signature = await otherKey.sign({ hash: act.digest });
    const ran = await actCheck(actText(act.typedData, signature));
    const at = await head();

    expect(ran.err).toEqual([]);
    expect(ran.code).toBe(1);
    expect(ran.out.slice(3, 6)).toEqual([
      "Result: FAILS (agent_signature_not_valid)",
      ACT_CHECK_SENTENCES.agent_signature_not_valid,
      "Signed by: no signature this check accepts.",
    ]);
    // The node was asked, and the contract, which holds code, did not accept it.
    expect(ran.node).toEqual([
      {
        address: wallet,
        digest: act.digest,
        signature,
        answer: { chainId: anvilChain.id, block: at, hasCode: true, accepted: false },
      },
    ]);
  });

  test("an account with code and no isValidSignature: the node reader reads a refusal", async () => {
    // The identity registry holds code and has no isValidSignature and no fallback, so the call
    // reverts at the node: the reader reads it as the account's refusal, never as an error.
    const read = await nodeReader().erc1271(stack.registry, act.digest, act.signature);
    const at = await head();
    expect(read).toEqual({ chainId: anvilChain.id, block: at, hasCode: true, accepted: false });
  });

  test("a signature wrapped under ERC-6492 is refused before the node is asked", async () => {
    const wrapped = serializeErc6492Signature({
      address: WRAPPER_FACTORY,
      data: "0x",
      signature: act.signature,
    });
    const ran = await actCheck(actText(act.typedData, wrapped));

    expect(ran.err).toEqual([]);
    expect(ran.code).toBe(1);
    expect(ran.out.slice(3, 6)).toEqual([
      "Result: FAILS (agent_signature_wrapped)",
      ACT_CHECK_SENTENCES.agent_signature_wrapped,
      "Signed by: no signature this check accepts.",
    ]);
    // `--rpc` was given, and the node was never asked.
    expect(ran.node).toEqual([]);
  });

  test("the script's build-act makes, from the record alone, the act this file makes, and it passes the check", async () => {
    const built = await actFromRecord(buildActInput());

    // The very typed data this file built from the statement's answer, and the record read.
    expect(built).toEqual({ typedData: act.typedData, record: `${STATEMENT_BASE}${agentId}` });
    // Written to a file and read back as sign-act reads it, then hashed as EIP-712 hashes it.
    const fromFile = JSON.parse(JSON.stringify(built.typedData));
    const digest = hashTypedData(fromFile);
    expect(digest).toBe(act.digest);

    const ran = await actCheck(actText(fromFile, await signer.sign({ hash: digest })));
    expect(ran.err).toEqual([]);
    expect(ran.code).toBe(0);
    expect(ran.out[3]).toBe("Result: PASSES");
  });

  test("build-act refuses a record that names another wallet, or another chain, than the one given", async () => {
    // The record names the contract account as the agent's wallet, not the other key.
    const otherWallet = actFromRecord(buildActInput({ wallet: otherKey.address }));
    await expect(otherWallet).rejects.toBeInstanceOf(Refusal);
    await expect(otherWallet).rejects.toThrow(
      `The record names ${wallet} as the agent's wallet, not ${otherKey.address}: write the wallet on the identity first, and wait for the legal body to read active.`,
    );
    // The statement is for this chain, not Arc testnet's: the script's guard holds the node to
    // 5042002, so a record of any other chain is refused.
    const otherChain = actFromRecord(buildActInput({ chainId: 5042002 }));
    await expect(otherChain).rejects.toBeInstanceOf(Refusal);
    await expect(otherChain).rejects.toThrow(
      `The record's statement is for chain id "${anvilChain.id}", not this node's (5042002).`,
    );
  });

  test("the wallet's answer changes after the act was signed: the same act is refused, agent_signature_not_valid", async () => {
    // The signer, a key made for this file, needs gas to send the account's one setting.
    await node.setBalance({ address: signer.address, value: parseEther("1") });
    await refuseAll(true);

    const ran = await actCheck(act.text);
    const at = await head();
    expect(ran.err).toEqual([]);
    expect(ran.code).toBe(1);
    expect(ran.out.slice(3, 6)).toEqual([
      "Result: FAILS (agent_signature_not_valid)",
      ACT_CHECK_SENTENCES.agent_signature_not_valid,
      "Signed by: no signature this check accepts.",
    ]);
    expect(ran.node).toEqual([
      {
        address: wallet,
        digest: act.digest,
        signature: act.signature,
        answer: { chainId: anvilChain.id, block: at, hasCode: true, accepted: false },
      },
    ]);

    // Once the signer turns the refusal off, the account accepts the same act again: the refusal
    // was the account's answer at the block read.
    await refuseAll(false);
    const again = await actCheck(act.text);
    expect(again.err).toEqual([]);
    expect(again.code).toBe(0);
    expect(again.out[3]).toBe("Result: PASSES");
  });
});
