import type Database from "better-sqlite3";
import { type Address, type Hex, getAddress, keccak256, toHex } from "viem";
import { vi } from "vitest";
import type { LegalBodyChainPort } from "../../src/adapters/arc/legalBodyChain";
import { signSession } from "../../src/auth/session";
import type { EmailOutbox } from "../../src/email/outbox";
import { recordAdoption } from "../../src/legalBody/adoption";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import { type BindingView, toBindingView } from "../../src/legalBody/binding";
import type { LinkChainPort } from "../../src/legalBody/checkLink";
import { CUSTOMER_COMPANY_PLACEHOLDER } from "../../src/legalBody/customerCompany";
import { buildFactoryAdoption, factoryAdoptionDigest } from "../../src/legalBody/factoryAdoption";
import type { GrantSafetyDeps } from "../../src/legalBody/grantSafety";
import {
  type LegalBodyLink,
  buildLinkTypedData,
  linkTypedDataWire,
  offChainLinkDigest,
} from "../../src/legalBody/link";
import {
  type LegalBodyOrderDeps,
  type LegalBodyOrderView,
  orderViewFacts,
  toOrderView,
} from "../../src/legalBody/orders";
import { CUSTOMER_PROVIDER } from "../../src/legalBody/provider";
import type { LegalTextStatus } from "../../src/legalBody/texts/index";
import {
  CHARTER_LEGAL_TEXTS,
  type LegalTextSet,
  adoptionStatementOfVersion,
  octoberLegalTexts,
} from "../../src/legalBody/texts/sets";
import { SqliteCharterGrantChangeRepository } from "../../src/persistence/charterGrantChangeRepository";
import { SqliteCharterGrantRepository } from "../../src/persistence/charterGrantRepository";
import {
  type CompanyCheckRepository,
  type CompanyCheckResult,
  SqliteCompanyCheckRepository,
} from "../../src/persistence/companyCheckRepository";
import {
  type CompanyDeclarationRepository,
  SqliteCompanyDeclarationRepository,
} from "../../src/persistence/companyDeclarationRepository";
import {
  type CompanyRepository,
  SqliteCompanyRepository,
} from "../../src/persistence/companyRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteGrantNoticeLinkRepository } from "../../src/persistence/grantNoticeLinkRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteLegalBodyAdoptionRepository } from "../../src/persistence/legalBodyAdoptionRepository";
import {
  type LegalBodyRecord,
  SqliteLegalBodyRepository,
} from "../../src/persistence/legalBodyRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import {
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  FACTORY,
  type Signer,
  worldFor,
} from "./customerCompanyFixtures";
import { MemoryDocumentStore } from "./formationFakes";
import { clearScreening } from "./screeningFixtures";

/**
 * The fixtures every test of the legal-body order doors shares: the stores over one test database,
 * the doors' dependencies on a sandbox deployment, a customer company its operator checked, a
 * chain on which a link is valid, a signed link, and the pieces of a request to the API.
 *
 * Every key is one of anvil's published test accounts, never a real wallet, and every name,
 * company and filing number is an invention.
 */

/** Placeholders: the identity registry the agreement names, a factory of another deployment, and
 *  a body address. */
export const REGISTRY = getAddress("0x0000000000000000000000000000000000008004");
export const OTHER_FACTORY = getAddress("0x00000000000000000000000000000000000fac71");
export const BODY = getAddress("0x00000000000000000000000000000000000b0d1e");
export const DAY_MS = 24 * 60 * 60 * 1000;
/** A 32-byte hash made of one repeated hex digit. */
export const H = (c: string) => `0x${c.repeat(64)}` as Hex;

/** The stores the order doors read and write, over one test database. */
export interface LegalBodyStores {
  db: Database.Database;
  companies: SqliteCompanyRepository;
  declarations: SqliteCompanyDeclarationRepository;
  checks: SqliteCompanyCheckRepository;
  store: SqliteWorldStore;
  repo: SqliteLegalBodyRepository;
  adoptions: SqliteLegalBodyAdoptionRepository;
  grants: SqliteCharterGrantRepository;
  grantChanges: SqliteCharterGrantChangeRepository;
  docStore: MemoryDocumentStore;
}

export function openLegalBodyStores(
  db: Database.Database,
  docStore = new MemoryDocumentStore(),
): LegalBodyStores {
  return {
    db,
    companies: new SqliteCompanyRepository(db),
    declarations: new SqliteCompanyDeclarationRepository(db),
    checks: new SqliteCompanyCheckRepository(db),
    store: new SqliteWorldStore(db),
    repo: new SqliteLegalBodyRepository(db),
    adoptions: new SqliteLegalBodyAdoptionRepository(db),
    grants: new SqliteCharterGrantRepository(db),
    grantChanges: new SqliteCharterGrantChangeRepository(db),
    docStore,
  };
}

/** A chain port every member of which throws: for doors that never read the chain. */
export const noChain = new Proxy({} as LegalBodyChainPort, {
  get: (_target, member) => {
    throw new Error(`the chain was asked for ${String(member)}`);
  },
});

/** The order deps of a sandbox deployment (the agreement's wording is a draft, which only a
 *  sandbox serves), with no identity record, as on the testnet box, which holds no PII key; with
 *  room in every throttle and a sleep that returns at once, so a door's wait for a receipt takes
 *  no real time. A formed company's formation steps are read from the same database. The chain is
 *  whatever `over` gives. Given a production deployment and no checks of its own, the door checks
 *  answer clear on the same database and clock (`clearScreening`), as a production door with none
 *  would answer 503. */
export function legalBodyOrderDeps(
  s: LegalBodyStores,
  over: Partial<LegalBodyOrderDeps> = {},
): LegalBodyOrderDeps {
  const requests = new SqliteFormationRepository(s.db);
  const checks =
    over.environment === "production" ? { screening: clearScreening(s.db, over.now) } : {};
  return {
    repo: s.repo,
    adoptions: s.adoptions,
    grants: s.grants,
    grantChanges: s.grantChanges,
    companies: s.companies,
    declarations: s.declarations,
    checks: s.checks,
    formationSteps: (companyId) => requests.stepsOf(companyId),
    world: worldFor(s.store),
    identity: undefined,
    chain: noChain,
    docStore: s.docStore,
    deployment: { chainId: CHAIN_ID, factory: FACTORY },
    identityRegistry: REGISTRY,
    // The October pair; a test that needs a status gives a copy (`legalTextsWithStatus`).
    texts: octoberLegalTexts(),
    environment: "sandbox",
    amendmentDelaySeconds: 172_800,
    maxOpenPerTenant: 3,
    maxOrdersPerTenantPerDay: 10,
    maxCreatesPerTenantPerDay: 5,
    maxCreatesPerDay: 100,
    adoptionMaxAgeSeconds: 600,
    doorBudget: { take: () => true },
    tenantBucket: () => ({ take: () => true }),
    identityBucket: () => ({ take: () => true }),
    transaction: (fn) => s.repo.transaction(fn),
    sleep: async () => {},
    ...checks,
    ...over,
  };
}

/** The October pair with the statuses given: a copy, so no module is replaced. */
export function legalTextsWithStatus(over: {
  agreement?: LegalTextStatus;
  declaration?: LegalTextStatus;
}): LegalTextSet {
  const { agreement, declaration, contractFacts, productionNeeds, onlyStartVersion } =
    octoberLegalTexts();
  if (agreement.kind !== "plain") throw new Error("the October agreement is a plain text");
  return Object.freeze({
    agreement: Object.freeze({
      kind: "plain",
      text: Object.freeze({ ...agreement.text, status: over.agreement ?? agreement.text.status }),
    }),
    declaration: Object.freeze({ ...declaration, status: over.declaration ?? declaration.status }),
    contractFacts,
    productionNeeds,
    onlyStartVersion,
  });
}

/** The Charter pair with its agreement copied as approved, as a production deployment serves a
 *  pair once it may: a copy, so no module is replaced. */
export function approvedCharterTexts(): LegalTextSet {
  const charter = CHARTER_LEGAL_TEXTS.agreement;
  if (charter.kind !== "charter") throw new Error("the Charter pair holds no Charter");
  return Object.freeze({
    ...CHARTER_LEGAL_TEXTS,
    agreement: Object.freeze({
      ...charter,
      text: Object.freeze({ ...charter.text, status: "approved" as const }),
    }),
  });
}

/** The website and the postal address the notices of `grantSafetyDepsOf` are written with. */
export const NOTICE_APP_URL = "https://www.example.com";
export const NOTICE_POSTAL_ADDRESS = "1 Example Street, Suite 100, Dover, DE 19901, USA";

/** The steps' deps over the test database, as the composition root builds them: the Guardians'
 *  addresses, and the notice's queue over `outbox`, with the links and the transaction of the same
 *  database (no outbox: a deployment with no email system). `onSandbox` is the setting that
 *  requires the steps on a test deployment. */
export function grantSafetyDepsOf(
  db: Database.Database,
  outbox: EmailOutbox | undefined,
  onSandbox = false,
): GrantSafetyDeps {
  const emails = new SqliteGuardianEmailRepository(db);
  return {
    onSandbox,
    emails,
    notice:
      outbox === undefined
        ? undefined
        : {
            outbox,
            emails,
            links: new SqliteGrantNoticeLinkRepository(db),
            publicAppUrl: NOTICE_APP_URL,
            postalAddress: NOTICE_POSTAL_ADDRESS,
            transaction: (fn) => db.transaction(fn).immediate(),
          },
  };
}

/** The order's view as a door answers it for the row as stored now, its facts read from the
 *  stores (the pot's notes only when `deps` holds them, as the order deps may). */
export function orderViewOf(
  deps: Pick<LegalBodyOrderDeps, "repo" | "adoptions" | "declarations" | "companies" | "pots">,
  row: LegalBodyRecord,
): LegalBodyOrderView {
  return toOrderView(row, orderViewFacts(deps, row));
}

/** The order's binding as a door answers it for the row as stored now, its facts read from the
 *  stores. */
export function bindingViewOf(
  deps: Pick<LegalBodyOrderDeps, "repo" | "adoptions" | "declarations" | "companies">,
  row: LegalBodyRecord,
): BindingView {
  return toBindingView(row, orderViewFacts(deps, row));
}

/** The signature `adoptFor` records: a placeholder of the one accepted shape, 65 bytes. */
export const PLACEHOLDER_ADOPTION_SIGNATURE = `0x${"ad".repeat(65)}` as Hex;
/** The words `adoptFor` records for a text that has none of its own (the October pair): an
 *  invention. The doors adopt no such text; a test of a link door needs only a row in the
 *  factory's form. */
export const TEST_ADOPTION_WORDS = "Words of adoption, written for a test.";

/** What `adoptFor` adopts for unless told otherwise: agent 42 and the wallet every fake chain's
 *  identity names, at the fake head's time, on the start version every fake chain offers. */
export interface AdoptForOptions {
  agentId?: bigint;
  agentKey?: Address;
  /** Unix seconds: when the adoption was issued, in chain time. */
  issuedAt?: bigint;
  version?: bigint;
  implementation?: Address;
}

/**
 * Records the guardian's adoption of the order's frozen agreement as the adoption door records
 * one (`recordAdoption`): the row in the factory's form and its `agreement_adopted` event, in one
 * transaction, and answers the adoption's time in unix seconds, `nowMs`'s second. The message is
 * built from the stored agreement (`buildFactoryAdoption`) with the words of its text, or
 * `TEST_ADOPTION_WORDS` for a text with none, for the agent, key, time and version of `p`, and its
 * digest computed over it. With no time in `p` it is dated the later of the fake head's time and
 * `nowMs`'s second, so a link whose deadline is near either one, the fake head's or the real
 * clock's, is within the age the factory accepts; the signature is a placeholder of the right shape, since the link doors
 * read the adoption's agent, key and time and never its signature. The adoption door's own tests
 * sign for real.
 */
export function adoptFor(
  s: Pick<LegalBodyStores, "repo" | "adoptions" | "docStore">,
  order: { legalBodyId: string },
  nowMs: number = Date.now(),
  p: AdoptForOptions = {},
): number {
  const row = s.repo.findById(order.legalBodyId);
  if (row === undefined) throw new Error(`order ${order.legalBodyId} is not stored`);
  if (row.oaManifestHash === null) throw new Error(`order ${row.legalBodyId} has no agreement`);
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error(`order ${row.legalBodyId}: unreadable agreement`);
  const nowSec = BigInt(Math.floor(nowMs / 1000));
  const message = buildFactoryAdoption(row, {
    statement: adoptionStatementOfVersion(verified.terms.textVersion) ?? TEST_ADOPTION_WORDS,
    agentId: p.agentId ?? 42n,
    agentKey: p.agentKey ?? AGENT_WALLET,
    version: p.version ?? START_VERSION.version,
    implementation: p.implementation ?? START_VERSION.implementation,
    issuedAt: p.issuedAt ?? (LINK_HEAD.timestamp > nowSec ? LINK_HEAD.timestamp : nowSec),
  });
  return recordAdoption(
    { repo: s.repo, adoptions: s.adoptions, transaction: (fn) => s.repo.transaction(fn) },
    {
      legalBodyId: row.legalBodyId,
      manifestHash: message.operatingAgreementHash,
      textId: verified.terms.textId,
      textVersion: verified.terms.textVersion,
      guardian: message.guardian,
      issuedAt: Number(message.issuedAt),
      signature: PLACEHOLDER_ADOPTION_SIGNATURE,
      digest: factoryAdoptionDigest(row.chainId, row.factory, message),
      adoptedAt: Math.floor(nowMs / 1000),
      statement: message.statement,
      factory: {
        agentId: message.agentId.toString(),
        agentKey: message.agentKey,
        startVersion: Number(message.version),
        implementation: message.implementation,
        amendmentDelay: Number(message.amendmentDelay),
      },
    },
  );
}

/** Appends a check with this result, as the operator records one. */
export function appendCheck(
  checks: CompanyCheckRepository,
  companyId: string,
  result: CompanyCheckResult,
): void {
  const common = {
    companyId,
    result,
    operator: "ops.example",
    operatorOsUser: "ops",
    checkedAt: Math.floor(Date.now() / 1000),
  };
  checks.append(
    result === "passed"
      ? {
          ...common,
          registryName: "Example Holdings LLC",
          registryFilingId: "TEST-0001",
          registryStatus: "Active",
          formationDate: "2024-02-29",
          registeredAgent: "Example Registered Agent LLC",
          existenceEvidenceSha256: `0x${"e1".repeat(32)}`,
          controlEvidenceSha256: `0x${"c1".repeat(32)}`,
          controlEvidenceKind: "ein_letter",
          reasonCode: null,
          reason: null,
        }
      : {
          ...common,
          registryName: null,
          registryFilingId: null,
          registryStatus: null,
          formationDate: null,
          registeredAgent: null,
          existenceEvidenceSha256: null,
          controlEvidenceSha256: null,
          controlEvidenceKind: null,
          reasonCode: result === "failed" ? "filing_not_found" : null,
          reason: "Recorded for a test.",
        },
  );
}

/**
 * A company of `owner`, with the checks given (one pass unless told otherwise). A customer company
 * carries its declaration, written straight to its table: the statement and its signature are
 * placeholders, since the order doors read only the company's name, its filing number and the
 * version of the wording it was declared under (the October statement's unless told otherwise).
 */
export function customerCompany(
  s: {
    companies: CompanyRepository;
    declarations: CompanyDeclarationRepository;
    checks: CompanyCheckRepository;
  },
  owner: Address,
  opts: {
    checks?: CompanyCheckResult[];
    companyName?: string;
    filingNumber?: string;
    provider?: string;
    status?: "draft" | "ready";
    humanNullifier?: string;
    wordingVersion?: string;
  } = {},
): string {
  const provider = opts.provider ?? CUSTOMER_PROVIDER;
  const companyName = opts.companyName ?? "Example Holdings LLC";
  const filingNumber = opts.filingNumber ?? "TEST-0001";
  const companyId = s.companies.create({
    tenantId: owner,
    status: opts.status ?? "ready",
    provider,
    environment: "sandbox",
    synthetic: true,
    nameOptions: [{ name: companyName, entityTypeEnding: "", position: 1 }],
    businessPurpose: CUSTOMER_COMPANY_PLACEHOLDER,
    industryLabel: CUSTOMER_COMPANY_PLACEHOLDER,
    intakeSynthesized: false,
    purposeKind: provider === CUSTOMER_PROVIDER ? "legal_body" : "agent",
  });
  if (provider === CUSTOMER_PROVIDER)
    s.declarations.insert({
      companyId,
      tenantId: owner,
      humanNullifier: opts.humanNullifier ?? `nullifier-${companyId}`,
      declarantName: "Novi Sandbox Declarant",
      declarantTitle: "Manager",
      statementText: "An invented statement, written for a test.",
      statementHash: keccak256(toHex(`statement:${companyId}`)),
      statementDigest: keccak256(toHex(`digest:${companyId}`)),
      signature: "0x01",
      companyName,
      jurisdiction: "WY",
      filingNumber,
      wordingVersion: opts.wordingVersion ?? "2026-10-draft-1",
      chainId: CHAIN_ID,
      factory: FACTORY,
      issuedAt: Math.floor(Date.now() / 1000),
      synthetic: true,
    });
  for (const result of opts.checks ?? ["passed"]) appendCheck(s.checks, companyId, result);
  return companyId;
}

/** A transport failure as a node client throws one: a numeric status and the node's URL. */
export class TransportFailure extends Error {
  readonly status = 429;
  constructor() {
    super("HTTP request failed. URL: https://rpc.example/v2/key-in-path Status: 429");
    this.name = "HttpRequestError";
  }
}

// ── A chain on which a link is valid ────────────────────────────────────────────────────────

/** The identity owner of every fake chain unless told otherwise: anvil's published account #4. */
export const IDENTITY_OWNER = ANVIL_ACCOUNT_4;
/** The wallet every fake chain's identity names unless told otherwise: a placeholder of the
 *  agent's own, neither the owner nor any guardian. */
export const AGENT_WALLET = "0x00000000000000000000000000000000000000A1" as Address;
/** The head a fake chain reads: its number pins the reads, its timestamp is chain time. */
export const LINK_HEAD = { number: 7_777n, timestamp: 1_800_000_000n };
/** The version every fake chain offers new legal bodies unless told otherwise
 *  (`LegalBodyChain.startVersion`): the first, a placeholder implementation, published long before
 *  any test's time, not withdrawn. */
export const START_VERSION = Object.freeze({
  version: 1n,
  implementation: getAddress("0x00000000000000000000000000000000000c0de1"),
  publishedAt: 1_700_000_000n,
  withdrawn: false,
});

/** A head read that follows `now`, the clock a test gives its doors: the fake head's number, and
 *  the clock's second, `aheadSeconds` later, as chain time. The adoption doors date their message
 *  by the head, so a round trip through them needs a head near the doors' clock. */
export function headFollowing(
  now: () => number,
  aheadSeconds = 0,
): () => Promise<{ number: bigint; timestamp: bigint }> {
  return async () => ({
    number: LINK_HEAD.number,
    timestamp: BigInt(Math.floor(now() / 1000) + aheadSeconds),
  });
}
/** The gas limit a fake chain's simulation answers. */
export const LINK_GAS_LIMIT = 362_500n;

/** A create as the fake chain signs it: a placeholder hash, bytes and nonce. */
export const FAKE_SIGNED_CREATE = { txHash: H("5"), rawTx: "0x02" as Hex, nonce: 0 };

/**
 * The members of a fake chain the link and adoption doors read, and the create's two calls, each
 * a mock a test can steer. By default the create is recorded (through the caller's `record`) and
 * sent, and the node has no receipt for it yet, so the door answers `reserved`.
 */
export function fakeLinkChainMembers() {
  return {
    chainId: CHAIN_ID,
    factory: FACTORY,
    head: vi.fn<LinkChainPort["head"]>(async () => LINK_HEAD),
    identityOwner: vi.fn<LinkChainPort["identityOwner"]>(async () => IDENTITY_OWNER.address),
    agentWallet: vi.fn<LinkChainPort["agentWallet"]>(async () => AGENT_WALLET),
    startVersion: vi.fn<LegalBodyChainPort["startVersion"]>(async () => ({ ...START_VERSION })),
    hasCode: vi.fn<LinkChainPort["hasCode"]>(async () => false),
    linkDigest: vi.fn<LinkChainPort["linkDigest"]>(async (l) =>
      offChainLinkDigest({ chainId: CHAIN_ID, factory: FACTORY, link: l }),
    ),
    // One body per digest, as the factory derives it: two links that differ in anything (their
    // deadline included) predict two bodies.
    predictLegalBody: vi.fn<LinkChainPort["predictLegalBody"]>(async (digest) =>
      getAddress(`0x${digest.slice(-40)}`),
    ),
    bodyCreator: vi.fn<LinkChainPort["bodyCreator"]>(async () => undefined),
    estimateCreate: vi.fn<LinkChainPort["estimateCreate"]>(async () => LINK_GAS_LIMIT),
    submitCreate: vi.fn<LegalBodyChainPort["submitCreate"]>(async (p) =>
      p.record({ ...FAKE_SIGNED_CREATE })
        ? { status: "sent", ...FAKE_SIGNED_CREATE }
        : { status: "not_recorded" },
    ),
    createOutcome: vi.fn<LegalBodyChainPort["createOutcome"]>(async () => ({ status: "absent" })),
  } satisfies LinkChainPort &
    Pick<LegalBodyChainPort, "submitCreate" | "createOutcome" | "startVersion">;
}
export type FakeLinkChainMembers = ReturnType<typeof fakeLinkChainMembers>;

/** The members above as the doors' chain port. Any other member throws when it is read, so a door
 *  that reaches past them fails loudly. */
export function asChainPort(members: FakeLinkChainMembers): LegalBodyChainPort {
  return new Proxy(members, {
    get: (target, member) => {
      if (typeof member !== "string" || member === "then") return undefined;
      if (Object.hasOwn(target, member)) return target[member as keyof FakeLinkChainMembers];
      throw new Error(`the chain was asked for ${member}`);
    },
  }) as unknown as LegalBodyChainPort;
}

/** The link an order's draft is linked with: its agreement, its delay, its guardian. */
export function linkFor(
  row: LegalBodyRecord,
  p: { agentId?: bigint; deadline?: bigint } = {},
): LegalBodyLink {
  if (row.oaManifestHash === null) throw new Error(`order ${row.legalBodyId} has no agreement`);
  return {
    agentId: p.agentId ?? 42n,
    guardian: row.guardian,
    amendmentDelay: BigInt(row.amendmentDelay),
    operatingAgreementHash: row.oaManifestHash,
    deadline: p.deadline ?? LINK_HEAD.timestamp + 3_600n,
  };
}

/** The link's wire message and the identity owner's signature of it. */
export async function signedLink(
  link: LegalBodyLink,
  signer: Signer = IDENTITY_OWNER,
): Promise<{ message: Record<string, string>; signature: Hex }> {
  const p = { chainId: CHAIN_ID, factory: FACTORY, link };
  return {
    message: linkTypedDataWire(p).message,
    signature: (await signer.signTypedData(buildLinkTypedData(p))) as Hex,
  };
}

// ── A request to the API ────────────────────────────────────────────────────────────────────

export const JWT_SECRET = "test-jwt-secret-that-is-long-enough-to-be-plausible";

export async function sessionOf(who: Signer): Promise<string> {
  const { token } = await signSession(who.address, JWT_SECRET, 3600, Math.floor(Date.now() / 1000));
  return token;
}

/** What `call` needs of an app: Hono's `request`. */
export interface RequestTarget {
  request(path: string, init: RequestInit): Response | Promise<Response>;
}

export async function call(
  app: RequestTarget,
  method: "GET" | "POST",
  path: string,
  token: string | undefined,
  body?: string | object,
): Promise<Response> {
  return app.request(path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
  });
}

// biome-ignore lint/suspicious/noExplicitAny: a JSON answer, read field by field
export type Json = any;

/** The answer's status and JSON body, and its raw text, to show what it does not carry. */
export async function answerOf(
  res: Response,
): Promise<{ status: number; body: Json; text: string }> {
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}
