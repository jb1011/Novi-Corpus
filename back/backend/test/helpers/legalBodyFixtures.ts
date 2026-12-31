import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { type Address, type Hex, getAddress, keccak256, toHex } from "viem";
import { vi } from "vitest";
import { type AccountId, accountIdFromStored } from "../../src/accounts/accountId";
import type { LegalBodyChainPort } from "../../src/adapters/arc/legalBodyChain";
import type { EmailOutbox } from "../../src/email/outbox";
import { guardianFactsOf } from "../../src/founder/wiring";
import { recordAdoption } from "../../src/legalBody/adoption";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import { type BindingView, toBindingView } from "../../src/legalBody/binding";
import type { LinkChainPort } from "../../src/legalBody/checkLink";
import { CUSTOMER_COMPANY_PLACEHOLDER } from "../../src/legalBody/customerCompany";
import { buildFactoryAdoption, factoryAdoptionDigest } from "../../src/legalBody/factoryAdoption";
import {
  GrantPresenceRequests,
  type GrantPresenceWorld,
  grantPresenceSignal,
  newGrantPresenceNonce,
} from "../../src/legalBody/grantPresence";
import type { GrantSafetyDeps } from "../../src/legalBody/grantSafety";
import {
  type LegalBodyLink,
  buildLinkTypedData,
  linkTypedDataWire,
  offChainLinkDigest,
} from "../../src/legalBody/link";
import { assertOpenDraft } from "../../src/legalBody/linkDoor";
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
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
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
import {
  type GrantPresenceCheck,
  SqliteGrantPresenceCheckRepository,
} from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteGuardianWorldSessionRepository } from "../../src/persistence/guardianWorldSessionRepository";
import { SqliteLegalBodyAdoptionRepository } from "../../src/persistence/legalBodyAdoptionRepository";
import {
  type LegalBodyRecord,
  SqliteLegalBodyRepository,
} from "../../src/persistence/legalBodyRepository";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import {
  EXCEPTION_CREDENTIAL,
  SqliteWorldStore,
  newExceptionReference,
} from "../../src/persistence/worldStore";
import { JWT_SECRET } from "./accounts";
import {
  ACTION,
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
    ordersNotOpen: false,
    guardianFacts: guardianFactsOf(s.db),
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
 *  requires the steps on a test deployment. The presence check's deps are over the same database,
 *  with no request held yet and World behind `world`'s two seams (none: World cannot be reached).
 *  Unlike the composition root (`startGrantPresence`), building them fails no pending check, so a
 *  test may build several deps over one database; a test of the start calls it itself. */
export function grantSafetyDepsOf(
  db: Database.Database,
  outbox: EmailOutbox | undefined,
  onSandbox = false,
  world: GrantPresenceWorld | undefined = undefined,
): GrantSafetyDeps {
  const emails = new SqliteGuardianEmailRepository(db);
  return {
    onSandbox,
    emails,
    presence: {
      sessions: new SqliteGuardianWorldSessionRepository(db),
      checks: new SqliteGrantPresenceCheckRepository(db),
      requests: new GrantPresenceRequests(),
      world,
    },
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

/** Session nullifiers of the checks `passPresenceCheck` passes: made up, in decimal, one per
 *  check, so no two clash on the table's UNIQUE. */
let presenceNullifiers = 0n;

/**
 * A presence check of the order's draft, opened as the request door opens one: through the checks'
 * record of `deps` at `atSec` (unix seconds), pending, bound to the order's frozen manifest hash
 * and its grant as the draft rule reads them back on `deps` (`assertOpenDraft`), with its signal
 * and a nonce of its own. `over` binds it to another manifest hash or grant digest. No request is
 * held for it. Answers the check as stored.
 */
export function openPresenceCheck(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  atSec: number,
  over: { manifestHash?: Hex; grantDigest?: Hex } = {},
): GrantPresenceCheck {
  const checks = deps.grantSafety?.presence.checks;
  if (checks === undefined) throw new Error("the deps wire no record of the presence checks");
  const { hash, grant } = assertOpenDraft(deps, row, atSec * 1000);
  if (grant === null) throw new Error(`order ${row.legalBodyId} sets out no grant`);
  const nonce = newGrantPresenceNonce();
  const manifestHash = over.manifestHash ?? hash;
  const grantDigest = over.grantDigest ?? grant.digest;
  return checks.open({
    checkId: randomUUID(),
    legalBodyId: row.legalBodyId,
    tenantId: row.tenantId,
    manifestHash,
    grantNumber: grant.value.number,
    grantVersion: grant.value.version,
    grantDigest,
    nonce,
    signal: grantPresenceSignal({
      chainId: row.chainId,
      factory: row.factory,
      publicId: row.publicId,
      manifestHash,
      grantNumber: grant.value.number,
      grantVersion: grant.value.version,
      grantDigest,
      guardian: row.guardian,
      nonce,
    }),
    at: atSec,
  });
}

/**
 * A passed presence check of the order's draft, as the status door writes one once World answered
 * and every check of the settler passed: opened at `atSec` (unix seconds) as `openPresenceCheck`
 * opens one, then passed at the same second with a made-up session nullifier. Answers the check as
 * stored. The one helper by which the adoption doors' tests, on deployments where the check is
 * required, give the Guardian a check; nothing here talks to World.
 */
export function passPresenceCheck(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  atSec: number,
  over: { manifestHash?: Hex; grantDigest?: Hex } = {},
): GrantPresenceCheck {
  const opened = openPresenceCheck(deps, row, atSec, over);
  const checks = deps.grantSafety?.presence.checks as GrantSafetyDeps["presence"]["checks"];
  presenceNullifiers += 1n;
  const passed = checks.pass(opened.checkId, {
    sessionNullifier: String(10n ** 40n + presenceNullifiers),
    credential: "proof_of_human",
    worldEnvironment: "staging",
    at: atSec,
  });
  if (passed !== "passed") throw new Error(`the check was not passed: ${passed}`);
  return checks.find(opened.checkId) as GrantPresenceCheck;
}

/**
 * A person Novi Corpus admits without World ID, as the operator's add writes it
 * (`addWorldException`), at `atMs` (unix milliseconds): the account of `address` found (ever) or
 * opened, as the command opens it (`openForOperator`); its human record under that account
 * (credential `EXCEPTION_CREDENTIAL`, nullifier a new reference, recorded under production); and
 * its active entry on the list, naming `address`, through the real store and the real list, so the
 * store serves the record as the doors read it. Answers the reference. The label and the reason
 * are an operator's own words, made up.
 */
export function admitWithoutWorldId(s: LegalBodyStores, address: Address, atMs: number): string {
  const reference = newExceptionReference();
  const { accountId } = new SqliteAccountRepository(s.db).openForOperator(address, atMs).account;
  const recorded = s.store.recordVerification({
    nullifier: reference,
    action: ACTION,
    tenantId: accountId,
    issuerSchemaId: null,
    credential: EXCEPTION_CREDENTIAL,
    environment: "production",
    verifiedAt: atMs,
    expiresAtMin: null,
  });
  if (!recorded) throw new Error("the human record was not written");
  const added = new SqliteWorldIdExceptionRepository(s.db).add({
    address,
    reference,
    environment: "production",
    label: "entry-a",
    reason: "admitted by hand",
    at: atMs,
    operator: "op-a",
    osUser: "ops",
  });
  if (!added.written || added.entry.reference !== reference)
    throw new Error("the account is not on the exception list under its record's reference");
  return reference;
}

/**
 * The entry of `address` on the list moved to a new reference, with a human record of its own
 * under it, at `atMs`, under the account of `address` (ever): written straight to the tables, since
 * the operator's commands never make it (the list keeps an entry's reference through a removal
 * and a new add). For the rule that a check passed by the exception counts only under the
 * reference it was written for. Answers the new reference.
 */
export function exceptionUnderNewReference(
  s: LegalBodyStores,
  address: Address,
  atMs: number,
): string {
  const account = new SqliteAccountRepository(s.db).findByWalletEver(address);
  if (account === undefined) throw new Error("the wallet has no account");
  const reference = newExceptionReference();
  s.store.recordVerification({
    nullifier: reference,
    action: ACTION,
    tenantId: account.accountId,
    issuerSchemaId: null,
    credential: EXCEPTION_CREDENTIAL,
    environment: "production",
    verifiedAt: atMs,
    expiresAtMin: null,
  });
  const moved = s.db
    .prepare("UPDATE world_id_exceptions SET reference = ? WHERE address = ?")
    .run(reference, address).changes;
  if (moved !== 1) throw new Error("the account has no entry on the exception list");
  return reference;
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
      signer: { kind: "key", key: message.guardian },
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
 * A company of `owner` (an account id, or a wallet whose legacy id is the account), with the checks
 * given (one pass unless told otherwise). A customer company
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
  owner: Address | AccountId,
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
      tenantId: accountOf(owner),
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

/** The account id `owner` names: itself, or the legacy id of a wallet. */
function accountOf(owner: string): AccountId {
  const id = accountIdFromStored(owner);
  if (id === null) throw new Error(`${owner} names no account`);
  return id;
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

/** The session secret of the tests' apps (`test/helpers/accounts.ts`); a test signs in with
 *  `signInAs`. */
export { JWT_SECRET };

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
