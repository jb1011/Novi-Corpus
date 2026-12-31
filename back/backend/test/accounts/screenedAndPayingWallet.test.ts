/**
 * THE WALLET THAT IS SCREENED AND THE WALLET THAT PAYS ARE WALLETS, WHATEVER THE ACCOUNT ID IS.
 * Every test here acts for an account whose id is not its wallet (`newAccountId()`): its session
 * was made with the wallet `W`, a test signer, and its rows in the wallet table are written by
 * plain SQL, as a sign-in writes them.
 *
 * - 6.1 the doors' checks ask the screener about `W`, recorded under the account id;
 * - 6.2 a formation quote names its payer, `W`, and stores it;
 * - 6.3 the settle takes a signature from the wallet the quote names, sent by a caller of that
 *   wallet, and no other;
 * - 6.4 a re-quote names the wallet of the caller that asked for it;
 * - 6.5 the paths with no session read the payer off the row, never the company's account id;
 * - 6.6 the re-check screens each current wallet of the account, from the wallet table;
 * - 6.7 a live quote that names no payer is refused by a throw, never served.
 *
 * The database is real (in memory, or a file for the command); the chain is a fake. The order and
 * the customer company are on a sandbox with the checks' test switch on, the formation company on
 * production. Every name, company and filing number is an invention, every key one of anvil's
 * published test accounts, and every session id and answer of World made up.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, type Hex, keccak256, toHex, zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AccountId,
  NEW_ACCOUNT_ID,
  accountIdLower,
  newAccountId,
} from "../../src/accounts/accountId";
import type { Caller } from "../../src/accounts/caller";
import { CANCEL_AUTHORIZATION_TYPES } from "../../src/adapters/arc/usdcToken";
import { buildCli } from "../../src/cli/index";
import {
  type CompanyIntakeInput,
  type CreateCompanyDeps,
  createCompany,
} from "../../src/formation/company";
import { DEFAULT_INDUSTRY } from "../../src/formation/intake";
import {
  FORMATION_PRODUCT,
  type FormationPaymentConfig,
  insertQuote,
  paymentView,
  quoteOf,
} from "../../src/formation/payment";
import { parsePiiKey } from "../../src/formation/pii";
import { guardianFactsOf } from "../../src/founder/wiring";
import {
  CUSTOMER_COMPANY_PLACEHOLDER,
  createCustomerCompany,
  prepareCustomerStatement,
} from "../../src/legalBody/customerCompany";
import { createOrder } from "../../src/legalBody/orders";
import { CUSTOMER_PROVIDER } from "../../src/legalBody/provider";
import { buildStatementMessage, statementTypedDataWire } from "../../src/legalBody/statement";
import { octoberLegalTexts } from "../../src/legalBody/texts/sets";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import {
  type CompanyRecord,
  SqliteCompanyRepository,
} from "../../src/persistence/companyRepository";
import { backfillAccounts, migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import {
  type FormationPaymentRecord,
  SqliteFormationPaymentRepository,
} from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteLegalBodyPotRepository } from "../../src/persistence/legalBodyPotRepository";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import { type RecheckDeps, recheckScreenings, subjectsInUse } from "../../src/screening/recheck";
import { withScreening } from "../../src/screening/screen";
import type { NameScreener, WalletScreener } from "../../src/screening/screeners";
import { type Subject, subjectKey } from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";
import {
  type FormationPaymentDeps,
  advancePaymentOnChain,
  cancelFormationPayment,
  flagMineableTerminalRows,
  requoteFormationPayment,
  settleFormationPayment,
} from "../../src/workflow/formationPayment";
import { OPEN_ACCESS } from "../helpers/accessFixtures";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  ANVIL_ACCOUNT_5,
  CHAIN_ID,
  FACTORY,
  SANDBOX_TYPED,
  type Signer,
  identityOver,
  recordIdentity,
  sandboxCustomerCompanyDeps,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import {
  REVENUE,
  USDC_DOMAIN,
  fakeChain,
  paymentCfg,
  settlementLogs,
} from "../helpers/formationPayment";
import {
  type LegalBodyStores,
  appendCheck,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

/** The publicClient the command `formation:reconcile` is handed: the test's fake. */
const cli = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("../../src/adapters/arc/clients", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/adapters/arc/clients")>();
  return { ...real, publicClientFor: () => cli.client };
});

const DAY = 24 * 60 * 60 * 1000;
const RING = { current: parsePiiKey(Buffer.alloc(32, 4).toString("base64"), "FORMATION_PII_KEY") };
const SCOPE = "default@logic-v2@0.8";
const SENTENCE_FROM = "the payment must be signed by this company's guardian wallet";

/** The wallet the caller signed in with; a second wallet of the same account; two keys that are
 *  no wallet of the account. */
const W = ANVIL_ACCOUNT_2;
const W2 = ANVIL_ACCOUNT_3;
const stranger = ANVIL_ACCOUNT_4;
const OTHER_PAYER = ANVIL_ACCOUNT_5;
/** The caller's verification as a human: made up. */
const NULLIFIER = "6601";

const CLEAR: MatchOutcome = { verdict: "clear", matches: [], partial: false };

/** A name screener that answers clear and keeps what it was asked. */
function fakeNames() {
  const fake = {
    provider: "opensanctions" as const,
    scope: SCOPE,
    asked: [] as string[],
    async screenName(q: { schema: "Company" | "Person"; name: string }): Promise<MatchOutcome> {
      fake.asked.push(q.name);
      return CLEAR;
    },
  };
  return fake satisfies NameScreener;
}

/** A wallet screener that answers clear and keeps what it was asked. */
function fakeWallets() {
  const fake = {
    provider: "opensanctions" as const,
    scope: SCOPE,
    asked: [] as string[],
    async screenWallet(address: string): Promise<MatchOutcome> {
      fake.asked.push(address);
      return CLEAR;
    },
  };
  return fake satisfies WalletScreener;
}

let db: Database.Database;
let s: LegalBodyStores;
let clock: { now: number };
let parties: SqliteFormationPartyRepository;
let requests: SqliteFormationRepository;
let payments: SqliteFormationPaymentRepository;
let entities: SqliteEntityRepository;
let identityRepo: SqliteIdentityRepository;
let payment: FormationPaymentConfig;
let fake: { names: ReturnType<typeof fakeNames>; wallets: ReturnType<typeof fakeWallets> };
/** An account whose id is not its wallet, and the wallet `W` its session was made with. */
let caller: Caller;
let filings = 0;

const nowSec = () => Math.floor(clock.now / 1000);

/** The door checks of `environment`, enforced (on a sandbox: the test switch), over the fakes. */
function screeningOn(
  environment: "sandbox" | "production",
): ScreeningDeps & { repo: SqliteScreeningRepository } {
  return {
    repo: new SqliteScreeningRepository(db),
    names: fake.names,
    wallets: fake.wallets,
    environment,
    enforce: true,
    recheckMs: { name: 30 * DAY, wallet: DAY },
    maxAgeMs: { name: 36 * DAY, wallet: 7 * DAY },
    now: () => clock.now,
  };
}

/** The account's row and one current wallet row, as a sign-in writes them: plain SQL. */
function accountRow(accountId: AccountId, wallet: Address): void {
  db.prepare("INSERT INTO accounts (account_id, origin, created_at) VALUES (?, 'sign_in', ?)").run(
    accountId,
    clock.now,
  );
  walletRow(accountId, wallet);
}

/** Another current wallet row of the account: plain SQL. */
function walletRow(accountId: AccountId, wallet: Address): void {
  db.prepare(
    `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
     VALUES (?, ?, 'sign_in', ?)`,
  ).run(accountId, wallet, clock.now);
}

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  clock = { now: Math.floor(Date.now() / 1000) * 1000 };
  parties = new SqliteFormationPartyRepository(db);
  requests = new SqliteFormationRepository(db);
  payments = new SqliteFormationPaymentRepository(db);
  entities = new SqliteEntityRepository(db);
  identityRepo = new SqliteIdentityRepository(db);
  payment = paymentCfg(payments);
  fake = { names: fakeNames(), wallets: fakeWallets() };
  caller = { accountId: newAccountId(), wallet: W.address };
  accountRow(caller.accountId, W.address);
  const recorded = s.store.recordVerification({
    nullifier: NULLIFIER,
    action: ACTION,
    tenantId: caller.accountId,
    issuerSchemaId: 1,
    credential: "proof_of_human",
    environment: "production",
    verifiedAt: clock.now - DAY,
    expiresAtMin: null,
  });
  if (!recorded) throw new Error("the verification row was not recorded");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const lower = (values: readonly string[]) => values.map((v) => v.toLowerCase());

/** The wallet rows the checks wrote: under which account, and for which wallet. */
const walletVerdicts = () =>
  db
    .prepare(
      "SELECT tenant_id, subject_key FROM screenings WHERE subject_kind = 'wallet' ORDER BY screening_id",
    )
    .all();

/** The screener was asked about `W` and about no other wallet, the account id least of all; its
 *  verdict is kept under the account id, both in lower case. */
function expectScreenedWalletIsW(): void {
  expect(lower(fake.wallets.asked)).toEqual([W.address.toLowerCase()]);
  expect(lower(fake.wallets.asked)).not.toContain(caller.accountId.toLowerCase());
  expect(walletVerdicts()).toEqual([
    { tenant_id: accountIdLower(caller.accountId), subject_key: W.address.toLowerCase() },
  ]);
}

/**
 * A customer company of `accountId` on a sandbox, declared under the October pair's declaration
 * and passed by its operator's check, written as Task 5's fixture writes one for an account id
 * that is not an address.
 */
function customerCompanyOf(accountId: AccountId): string {
  const filingNumber = `TEST-${String(++filings).padStart(4, "0")}`;
  const companyName = "Example Holdings LLC";
  const companyId = s.companies.create({
    tenantId: accountId,
    status: "ready",
    provider: CUSTOMER_PROVIDER,
    environment: "sandbox",
    synthetic: true,
    nameOptions: [{ name: companyName, entityTypeEnding: "", position: 1 }],
    businessPurpose: CUSTOMER_COMPANY_PLACEHOLDER,
    industryLabel: CUSTOMER_COMPANY_PLACEHOLDER,
    intakeSynthesized: false,
    purposeKind: "legal_body",
  });
  s.declarations.insert({
    companyId,
    tenantId: accountId,
    humanNullifier: NULLIFIER,
    declarantName: "Novi Sandbox Declarant",
    declarantTitle: "Manager",
    statementText: "An invented statement, written for a test.",
    statementHash: keccak256(toHex(`statement:${companyId}`)),
    statementDigest: keccak256(toHex(`digest:${companyId}`)),
    signature: "0x01",
    companyName,
    jurisdiction: "WY",
    filingNumber,
    wordingVersion: octoberLegalTexts().declaration.version,
    chainId: CHAIN_ID,
    factory: FACTORY,
    issuedAt: nowSec(),
    synthetic: true,
  });
  appendCheck(s.checks, companyId, "passed");
  return companyId;
}

/** The formed door of a production deployment that charges, every gate met for the account. */
function createDeps(over: Partial<CreateCompanyDeps> = {}): CreateCompanyDeps {
  return {
    companies: s.companies,
    parties,
    requests,
    pin: { provider: "doola", environment: "production" },
    guardianFacts: guardianFactsOf(db),
    legalBodyEnvironment: "production",
    legalTexts: legalTextsWithStatus({ agreement: "approved" }),
    sandboxSyntheticPii: false,
    maxPerTenant: 10,
    dailyCeiling: 100,
    pii: RING,
    world: worldFor(s.store),
    identity: identityOver(identityRepo, () => clock.now),
    access: OPEN_ACCESS,
    payment,
    screening: screeningOn("production"),
    transaction: (fn) => db.transaction(fn)(),
    now: () => clock.now,
    ...over,
  };
}

/** The account's passed identity record, as the formed door asks it on production. */
function identityRecorded(): void {
  recordIdentity(identityRepo, caller.accountId, {
    at: clock.now - 30 * DAY,
    expiresAt: clock.now + 3 * 365 * DAY,
    nullifier: NULLIFIER,
  });
}

function newParty(): string {
  return parties.create({
    tenantId: caller.accountId,
    legalFirstName: "Ada",
    legalLastName: "Example",
    email: "person@example.com",
    phone: "+12125550100",
    line1: "1 Example Way",
    line2: null,
    city: "Cheyenne",
    region: "WY",
    postalCode: "82001",
    country: "USA",
    synthetic: false,
  });
}

const formedIntake = (partyId: string): CompanyIntakeInput => ({
  partyId,
  names: ["Acme One", "Acme Two", "Acme Three"],
  businessPurpose: "Operating software agents.",
  industryLabel: DEFAULT_INDUSTRY,
  for: "legal_body",
});

/** A formed legal-body company of the caller, created through the door's two passes. */
async function formedCompany(deps: CreateCompanyDeps = createDeps()) {
  identityRecorded();
  const res = await withScreening(deps.screening, caller.accountId, () =>
    createCompany(deps, caller, formedIntake(newParty())),
  );
  if (!("companyId" in res)) throw new Error(res.error);
  return res;
}

/** A company for agents of `accountId`, in draft: its payment path reads no door check. */
function agentCompany(accountId: AccountId = caller.accountId): CompanyRecord {
  const id = s.companies.create({
    tenantId: accountId,
    status: "draft",
    provider: "doola",
    environment: "production",
    synthetic: false,
    nameOptions: [{ name: "Acme", entityTypeEnding: "LLC", position: 1 }],
    businessPurpose: "software",
    industryLabel: "Software development",
    intakeSynthesized: false,
    purposeKind: "agent",
  });
  const company = s.companies.find(id);
  if (!company) throw new Error("the company was not stored");
  return company;
}

function liveRow(companyId: string): FormationPaymentRecord {
  const row = payments.findLive(companyId, FORMATION_PRODUCT);
  if (!row) throw new Error(`no live payment for ${companyId}`);
  return row;
}

/** `signer`'s signature over the quote served for `row`, its `from` replaced when given. */
async function signQuote(
  signer: Signer,
  row: FormationPaymentRecord,
  from?: Address,
): Promise<Hex> {
  const served = quoteOf(row, USDC_DOMAIN).typedData;
  return (await signer.signTypedData({
    domain: served.domain,
    types: served.types,
    primaryType: served.primaryType,
    message: {
      from: from ?? served.message.from,
      to: served.message.to,
      value: BigInt(served.message.value),
      validAfter: BigInt(served.message.validAfter),
      validBefore: BigInt(served.message.validBefore),
      nonce: served.message.nonce,
    },
  })) as Hex;
}

/** `signer`'s cancellation of `authorizer`'s authorization `nonce`. */
async function signCancel(signer: Signer, authorizer: Address, nonce: Hex): Promise<Hex> {
  return (await signer.signTypedData({
    domain: USDC_DOMAIN,
    types: CANCEL_AUTHORIZATION_TYPES,
    primaryType: "CancelAuthorization",
    message: { authorizer, nonce },
  })) as Hex;
}

/**
 * The fake chain, wound to the test's clock, that keeps every authorizer it is asked about: in a
 * log query (`logs`) and in an `authorizationState` read (`reads`).
 */
function recordingChain(opts: Parameters<typeof fakeChain>[0] = {}) {
  const chain = fakeChain({ blockTimestamp: nowSec(), ...opts });
  const asked = { logs: [] as string[], reads: [] as string[] };
  // The fake's two reads, by the shape the fake gives them.
  const client = chain.executor.publicClient as unknown as {
    getLogs: (q: { args?: Record<string, unknown> }) => Promise<unknown>;
    readContract: (q: { args: unknown[] }) => Promise<unknown>;
  };
  const getLogs = client.getLogs;
  const readContract = client.readContract;
  client.getLogs = async (q) => {
    if (q.args?.authorizer !== undefined) asked.logs.push(String(q.args.authorizer));
    return getLogs(q);
  };
  client.readContract = async (q) => {
    asked.reads.push(String(q.args[0]));
    return readContract(q);
  };
  return { ...chain, asked };
}

function runner(
  chain: ReturnType<typeof fakeChain>,
  over: Partial<FormationPaymentDeps> = {},
): FormationPaymentDeps {
  return {
    companies: s.companies,
    entities,
    payment,
    executor: chain.executor,
    transaction: <T>(fn: () => T) => db.transaction(fn)(),
    now: () => clock.now,
    ...over,
  };
}

/** A quote for `company`, of the payer given, with its own nonce. */
function quoteFor(company: CompanyRecord, payer: Address): FormationPaymentRecord {
  const paymentId = insertQuote(payment, company.companyId, payer, clock.now);
  const row = payments.find(paymentId);
  if (!row) throw new Error("the quote was not stored");
  return row;
}

describe("the caller of these tests", () => {
  test("has an account id that is not its wallet, and that wallet in the wallet table", () => {
    expect(caller.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(caller.accountId.toLowerCase()).not.toBe(W.address.toLowerCase());
    expect(
      new SqliteAccountRepository(db).currentWallets(caller.accountId).map((w) => w.wallet),
    ).toEqual([W.address]);
  });
});

// ── 6.1 the wallet that is screened ──────────────────────────────────────────────────────────

describe("6.1 each door asks the screener about the caller's wallet, recorded under the account id", () => {
  test("createOrder", async () => {
    const screening = screeningOn("sandbox");
    const deps = legalBodyOrderDeps(s, { maxOpenPerTenant: 10, screening });
    const companyId = customerCompanyOf(caller.accountId);
    const view = await withScreening(screening, caller.accountId, () =>
      createOrder(deps, caller, { companyId }),
    );
    expect(view.state).toBe("draft");
    expectScreenedWalletIsW();
  });

  test("the customer company: the statement door and the create", async () => {
    const screening = screeningOn("sandbox");
    const d = sandboxCustomerCompanyDeps(s, () => clock.now, {
      paymentRequired: false,
      screening,
    });
    const { fields } = await withScreening(screening, caller.accountId, () =>
      prepareCustomerStatement(d, caller, SANDBOX_TYPED),
    );
    expectScreenedWalletIsW();

    const issuedAt = BigInt(nowSec());
    const served = statementTypedDataWire(
      d.chainId,
      d.factory,
      buildStatementMessage(fields, d.text, issuedAt),
    );
    const signature = (await W.signTypedData(JSON.parse(JSON.stringify(served)))) as Hex;
    const out = await withScreening(screening, caller.accountId, () =>
      createCustomerCompany(d, caller, {
        ...SANDBOX_TYPED,
        issuedAt: served.message.issuedAt,
        signature,
      }),
    );
    expect(out.created).toBe(true);
    // The verdict of a moment ago answers the create: nothing more is asked, of no other wallet.
    expectScreenedWalletIsW();
  });

  test("createCompany", async () => {
    const res = await formedCompany();
    expect(s.companies.find(res.companyId)?.tenantId).toBe(caller.accountId);
    expectScreenedWalletIsW();
  });
});

// ── 6.2 the quote names its payer ────────────────────────────────────────────────────────────

describe("6.2 a quote names its payer", () => {
  test("createCompany for a paying company stores quote_payer W; quoteOf and paymentView name W", async () => {
    const res = await formedCompany();
    expect(
      db
        .prepare("SELECT quote_payer FROM formation_payments WHERE company_id = ?")
        .all(res.companyId),
    ).toEqual([{ quote_payer: W.address }]);
    expect(res.quote?.typedData.message.from).toBe(W.address);

    const row = liveRow(res.companyId);
    expect(row.quotePayer).toBe(W.address);
    expect(quoteOf(row, USDC_DOMAIN).typedData.message.from).toBe(W.address);
    const view = paymentView(row, payment, nowSec());
    expect(view.quote?.typedData.message.from).toBe(W.address);
    expect(view.cancelTypedData?.message.authorizer).toBe(W.address);
    expect(view.payerAddress).toBeNull();
  });
});

// ── 6.3 the settle ───────────────────────────────────────────────────────────────────────────

describe("6.3 the quote is settled by the wallet it names, sent by a caller of that wallet", () => {
  test("from W, signed by W, by the caller of W: it goes on as today", async () => {
    const company = agentCompany();
    const row = quoteFor(company, W.address);
    const chain = recordingChain();
    const result = await settleFormationPayment(runner(chain), company, caller, {
      signature: await signQuote(W, row),
      from: W.address,
    });
    expect(result).toMatchObject({ ok: true, status: "settled" });
    expect(chain.sent).toHaveLength(1);
    expect(payments.find(row.paymentId)).toMatchObject({
      status: "settled",
      payerAddress: W.address,
      quotePayer: W.address,
    });
  });

  test("from W in lower case, for a quote that keeps W in EIP-55, by the caller of W: it goes on as the EIP-55 one does", async () => {
    const company = agentCompany();
    const row = quoteFor(company, W.address);
    expect(row.quotePayer).toBe(W.address);
    const chain = recordingChain();
    const result = await settleFormationPayment(runner(chain), company, caller, {
      signature: await signQuote(W, row),
      from: W.address.toLowerCase() as Address,
    });
    expect(result).toMatchObject({ ok: true, status: "settled" });
    expect(chain.sent).toHaveLength(1);
    expect(payments.find(row.paymentId)).toMatchObject({
      status: "settled",
      payerAddress: W.address,
      quotePayer: W.address,
    });
  });

  test("another from is refused with today's sentence, and nothing is broadcast", async () => {
    const company = agentCompany();
    const row = quoteFor(company, W.address);
    const chain = recordingChain();
    const result = await settleFormationPayment(runner(chain), company, caller, {
      signature: await signQuote(stranger, row, stranger.address),
      from: stranger.address,
    });
    expect(result).toEqual({ ok: false, reason: SENTENCE_FROM });
    expect(chain.sent).toHaveLength(0);
    expect(payments.find(row.paymentId)).toMatchObject({ status: "quoted", payerAddress: null });
  });

  test("a caller whose wallet is another wallet of the same account is refused with the same sentence, and nothing is broadcast", async () => {
    walletRow(caller.accountId, W2.address);
    expect(new SqliteAccountRepository(db).holdsCurrent(caller.accountId, W2.address)).toBe(true);
    const company = agentCompany();
    const row = quoteFor(company, W.address);
    const chain = recordingChain();
    const other: Caller = { accountId: caller.accountId, wallet: W2.address };
    const result = await settleFormationPayment(runner(chain), company, other, {
      signature: await signQuote(W, row),
      from: W.address,
    });
    expect(result).toEqual({ ok: false, reason: SENTENCE_FROM });
    expect(chain.sent).toHaveLength(0);
    expect(payments.find(row.paymentId)).toMatchObject({ status: "quoted", payerAddress: null });
  });

  test("a legal-body company's settle asks the screener about the caller's wallet, not the account id", async () => {
    const deps = createDeps();
    const res = await formedCompany(deps);
    // A day and more later: the create's verdicts are no longer fresh at the door.
    clock.now += DAY + 60_000;
    fake.wallets.asked.length = 0;
    const company = s.companies.find(res.companyId);
    if (!company) throw new Error("the company was not stored");
    const row = liveRow(company.companyId);
    const chain = recordingChain();
    // The quote's window has passed by now: the settle is refused, after its checks asked.
    const result = await settleFormationPayment(
      runner(chain, { companyDeps: deps }),
      company,
      caller,
      {
        signature: await signQuote(W, row),
        from: W.address,
      },
    );
    expect(result).toEqual({ ok: false, reason: "this quote has expired — request a new one" });
    expect(lower(fake.wallets.asked)).toEqual([W.address.toLowerCase()]);
  });
});

// ── 6.4 the re-quote ─────────────────────────────────────────────────────────────────────────

describe("6.4 a re-quote names the wallet of the caller that asked for it", () => {
  test("the new quote and its row name that wallet", () => {
    walletRow(caller.accountId, W2.address);
    const company = agentCompany();
    const first = quoteFor(company, W.address);
    expect(payments.markExpired(first.paymentId, "quoted")).toBe(true);
    const chain = recordingChain();
    const other: Caller = { accountId: caller.accountId, wallet: W2.address };
    const result = requoteFormationPayment(runner(chain), company, other);
    if (!result.ok) throw new Error(result.reason);
    expect(result.quote.typedData.message.from).toBe(W2.address);
    expect(payments.find(result.quote.paymentId)?.quotePayer).toBe(W2.address);
  });
});

// ── 6.5 the paths with no session ────────────────────────────────────────────────────────────

describe("6.5 the paths with no session read the payer off the row", () => {
  test("advancePaymentOnChain: a quoted row asks the chain about its quotePayer", async () => {
    const company = agentCompany();
    const row = quoteFor(company, W.address);
    const chain = recordingChain();
    expect(await advancePaymentOnChain(runner(chain), company, row)).toBe("pending");
    expect(chain.asked.logs.length).toBeGreaterThan(0);
    expect(new Set(chain.asked.logs)).toEqual(new Set([W.address]));
    expect(chain.asked.reads).toEqual([W.address]);
  });

  test("advancePaymentOnChain: a row a settle was sent for asks the chain about its payerAddress", async () => {
    const company = agentCompany();
    const quoted = quoteFor(company, W.address);
    payments.markSettling(quoted.paymentId, {
      payerAddress: OTHER_PAYER.address,
      signature: `0x${"11".repeat(65)}`,
    });
    const row = payments.find(quoted.paymentId);
    if (!row) throw new Error("the row was not stored");
    const tx = `0x${"cd".repeat(32)}` as Hex;
    const chain = recordingChain({
      logs: settlementLogs({
        authorizer: OTHER_PAYER.address,
        payTo: REVENUE,
        nonce: row.nonce,
        txHash: tx,
      }),
    });
    expect(await advancePaymentOnChain(runner(chain), company, row)).toBe("settled");
    expect(new Set(chain.asked.logs)).toEqual(new Set([OTHER_PAYER.address]));
    expect(payments.find(row.paymentId)).toMatchObject({ status: "settled", txHash: tx });
  });

  test("flagMineableTerminalRows: a written-off quote asks about its quotePayer, a written-off settle about its payerAddress", async () => {
    const company = agentCompany();
    const expired = quoteFor(company, W.address);
    payments.markExpired(expired.paymentId, "quoted");
    const failed = quoteFor(company, W.address);
    payments.markSettling(failed.paymentId, {
      payerAddress: OTHER_PAYER.address,
      signature: `0x${"11".repeat(65)}`,
    });
    payments.markFailed(failed.paymentId);
    const rows = [payments.find(expired.paymentId), payments.find(failed.paymentId)].map((r) => {
      if (!r) throw new Error("a row was not stored");
      return r;
    });
    const chain = recordingChain({ spent: rows.map((r) => r.nonce) });
    expect(await flagMineableTerminalRows(runner(chain), rows)).toEqual([
      expired.paymentId,
      failed.paymentId,
    ]);
    expect(chain.asked.reads).toEqual([W.address, OTHER_PAYER.address]);
  });

  test("cancelFormationPayment: a quoted row is cancelled by its quotePayer, a row a settle was sent for by its payerAddress", async () => {
    const quotedCompany = agentCompany();
    const quoted = quoteFor(quotedCompany, W.address);
    const chain = recordingChain();
    expect(
      await cancelFormationPayment(runner(chain), quotedCompany, {
        signature: await signCancel(W, W.address, quoted.nonce),
      }),
    ).toMatchObject({ ok: true });
    expect(payments.find(quoted.paymentId)?.status).toBe("expired");

    const settlingCompany = agentCompany();
    const settling = quoteFor(settlingCompany, W.address);
    payments.markSettling(settling.paymentId, {
      payerAddress: OTHER_PAYER.address,
      signature: `0x${"11".repeat(65)}`,
    });
    expect(
      await cancelFormationPayment(runner(chain), settlingCompany, {
        signature: await signCancel(W, W.address, settling.nonce),
      }),
    ).toEqual({
      ok: false,
      reason: "the cancellation must be signed by this company's guardian wallet",
    });
    expect(
      await cancelFormationPayment(runner(chain), settlingCompany, {
        signature: await signCancel(OTHER_PAYER, OTHER_PAYER.address, settling.nonce),
      }),
    ).toMatchObject({ ok: true });
    expect(payments.find(settling.paymentId)?.status).toBe("expired");
  });

  describe("formation:reconcile", () => {
    let dir: string;
    const savedEnv = { ...process.env };
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "reconcile-"));
      process.env.DATA_DIR = dir;
      process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
      process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
    });
    afterEach(() => {
      process.env = { ...savedEnv };
      cli.client = undefined;
    });

    /**
     * The command's own database: a company of an account whose id is not a wallet, and its rows.
     */
    function seedFile(live: "quoted" | "settling") {
      const file = openDatabase(join(dir, "legalbody.db"));
      migrate(file);
      const repo = new SqliteFormationPaymentRepository(file);
      const cfg = paymentCfg(repo);
      const companyId = new SqliteCompanyRepository(file).create({
        tenantId: caller.accountId,
        status: "draft",
        provider: "doola",
        environment: "production",
        synthetic: false,
        nameOptions: [{ name: "Acme", entityTypeEnding: "LLC", position: 1 }],
        businessPurpose: "software",
        industryLabel: "Software development",
        intakeSynthesized: false,
        purposeKind: "agent",
      });
      // Two written-off rows: a quote nobody signed, and a settle that failed.
      const expired = insertQuote(cfg, companyId, W.address, clock.now);
      repo.markExpired(expired, "quoted");
      const failed = insertQuote(cfg, companyId, W.address, clock.now);
      repo.markSettling(failed, { payerAddress: OTHER_PAYER.address, signature: "0x11" });
      repo.markFailed(failed);
      // The live row the command is asked about.
      const current = insertQuote(cfg, companyId, W2.address, clock.now);
      if (live === "settling")
        repo.markSettling(current, { payerAddress: stranger.address, signature: "0x11" });
      file.close();
      return { current };
    }

    const run = (args: string[]) =>
      buildCli(() => {
        throw new Error("this command must not build a chain context");
      }).parseAsync(["node", "cli", ...args]);

    test("the written-off rows report payerAddress or quotePayer; a live quote its quotePayer", async () => {
      const seeded = seedFile("quoted");
      const chain = recordingChain();
      cli.client = chain.executor.publicClient;
      await run(["formation:reconcile", seeded.current]);
      expect(new Set(chain.asked.reads)).toEqual(new Set([W.address, OTHER_PAYER.address]));
      expect(chain.asked.reads).toHaveLength(2);
      expect(new Set(chain.asked.logs)).toEqual(new Set([W2.address]));
      const printed = vi.mocked(console.log).mock.calls.map((c) => String(c[0]));
      expect(printed.some((l) => l.includes(`authorizer ${W2.address}`))).toBe(true);
      expect(printed.join("\n")).not.toContain(caller.accountId);
    });

    test("a live row a settle was sent for reports its payerAddress", async () => {
      const seeded = seedFile("settling");
      const chain = recordingChain();
      cli.client = chain.executor.publicClient;
      await run(["formation:reconcile", seeded.current]);
      expect(new Set(chain.asked.logs)).toEqual(new Set([stranger.address]));
      const printed = vi.mocked(console.log).mock.calls.map((c) => String(c[0]));
      expect(printed.some((l) => l.includes(`authorizer ${stranger.address}`))).toBe(true);
    });
  });
});

// ── 6.6 the re-check ─────────────────────────────────────────────────────────────────────────

describe("6.6 the re-check screens each current wallet of the account, from the wallet table", () => {
  const COMPANY_NAME = "Acme One DAO LLC";
  let screening: ScreeningDeps & { repo: SqliteScreeningRepository };
  let recheck: RecheckDeps;
  beforeEach(() => {
    screening = screeningOn("production");
    recheck = {
      screening,
      companies: s.companies,
      declarations: s.declarations,
      bodies: s.repo,
      pots: new SqliteLegalBodyPotRepository(db),
      deployment: { chainId: CHAIN_ID, factory: FACTORY },
      agentWallet: async () => zeroAddress,
      accounts: new SqliteAccountRepository(db),
    };
  });

  /** A company of the account behind a legal body on production, in use, with one door verdict
   *  of its name, old: so the account is one the re-check reads. */
  function inUse(tenantId: string): void {
    s.companies.create({
      tenantId,
      status: "ready",
      provider: CUSTOMER_PROVIDER,
      environment: "production",
      synthetic: false,
      nameOptions: [{ name: COMPANY_NAME, entityTypeEnding: "", position: 1 }],
      businessPurpose: "An invented purpose.",
      industryLabel: "An invented industry.",
      intakeSynthesized: false,
      purposeKind: "legal_body",
    });
    const subject: Subject = { kind: "company_name", name: COMPANY_NAME };
    screening.repo.appendScreened({
      tenantId,
      kind: subject.kind,
      key: subjectKey(subject),
      moment: "door",
      provider: "opensanctions",
      providerScope: SCOPE,
      result: "clear",
      matches: [],
      partial: false,
      environment: "production",
      at: clock.now - 40 * DAY,
    });
  }

  test("an account with two current wallets has both screened; an ended wallet is not", async () => {
    walletRow(caller.accountId, W2.address);
    walletRow(caller.accountId, stranger.address);
    expect(
      new SqliteAccountRepository(db).endWallet(
        caller.accountId,
        stranger.address,
        "retired",
        clock.now,
      ),
    ).toBe(true);
    inUse(caller.accountId);

    const run = await recheckScreenings(recheck, clock.now);
    expect(run).toMatchObject({ subjects: 3, screened: 3, errors: 0, accountsWithoutWallets: 0 });
    expect(lower(fake.wallets.asked).sort()).toEqual(lower([W.address, W2.address]).sort());
    expect(lower(fake.wallets.asked)).not.toContain(stranger.address.toLowerCase());
    expect(lower(fake.wallets.asked)).not.toContain(caller.accountId.toLowerCase());
    expect(
      (walletVerdicts() as { tenant_id: string }[]).every(
        (r) => r.tenant_id === accountIdLower(caller.accountId),
      ),
    ).toBe(true);
  });

  test("a legacy account from the backfill has its one wallet screened exactly as before", async () => {
    // A database of before: the account is a wallet, known only by its company.
    const legacy = OTHER_PAYER.address;
    db.prepare("DELETE FROM meta WHERE key = 'accounts_backfill_2026_12'").run();
    inUse(legacy);
    expect(backfillAccounts(db)).toMatchObject({ accounts: 1 });
    expect(
      new SqliteAccountRepository(db).currentWallets(legacy).map((w) => [w.wallet, w.provenBy]),
    ).toEqual([[legacy, "backfill"]]);

    // The subjects the re-check read of it before this build: its company's name, and its id as
    // its wallet, checksummed.
    const read = await subjectsInUse(recheck, legacy.toLowerCase(), clock.now);
    expect(read.subjects).toEqual([
      { kind: "company_name", name: COMPANY_NAME },
      { kind: "wallet", address: legacy },
    ]);
    const run = await recheckScreenings(recheck, clock.now);
    expect(run).toMatchObject({ subjects: 2, screened: 2, errors: 0, accountsWithoutWallets: 0 });
    expect(fake.wallets.asked).toEqual([legacy]);
  });

  test("an account with no row in the wallet table gets no wallet subject, and the run counts it", async () => {
    const walletless = newAccountId();
    inUse(walletless);
    const run = await recheckScreenings(recheck, clock.now);
    expect(run).toMatchObject({ subjects: 1, screened: 1, errors: 0, accountsWithoutWallets: 1 });
    expect(fake.wallets.asked).toEqual([]);
    expect(fake.names.asked).toEqual([COMPANY_NAME]);
  });

  /** The ops lines of `event` the run wrote, without their time. */
  const linesOf = (event: string) =>
    vi
      .mocked(console.log)
      .mock.calls.map((c) => {
        try {
          return JSON.parse(String(c[0])) as Record<string, unknown>;
        } catch {
          return {};
        }
      })
      .filter((line) => line.opslog === event)
      .map(({ at: _at, ...rest }) => rest);

  test("accounts in use with no wallet: one screening_accounts_without_wallets line with their count, at the level of screening_stale", async () => {
    inUse(newAccountId());
    inUse(newAccountId());
    const run = await recheckScreenings(recheck, clock.now);
    expect(run.accountsWithoutWallets).toBe(2);
    expect(linesOf("screening_accounts_without_wallets")).toEqual([
      {
        opslog: "screening_accounts_without_wallets",
        level: "error",
        severity: "CRITICAL",
        count: 2,
      },
    ]);
  });

  test("no account without a wallet: no such line", async () => {
    inUse(caller.accountId);
    const run = await recheckScreenings(recheck, clock.now);
    expect(run.accountsWithoutWallets).toBe(0);
    expect(linesOf("screening_accounts_without_wallets")).toEqual([]);
  });
});

// ── 6.7 a live quote with no payer ───────────────────────────────────────────────────────────

describe("6.7 a live quote that names no payer is refused by a throw", () => {
  /** A quoted row, inside its window, written by plain SQL with no `quote_payer`. */
  function quoteWithoutPayer(company: CompanyRecord): FormationPaymentRecord {
    db.prepare(
      `INSERT INTO formation_payments
         (payment_id, company_id, product, status, amount_usdc, nonce, valid_before, ttl_at, pay_to)
       VALUES ('payment-no-payer', ?, 'formation', 'quoted', '399000000', ?, ?, ?, ?)`,
    ).run(company.companyId, `0x${"a7".repeat(32)}`, nowSec() + 1800, nowSec() + 1800, REVENUE);
    const row = payments.find("payment-no-payer");
    if (!row) throw new Error("the row was not stored");
    expect(row.quotePayer).toBeNull();
    return row;
  }
  const SENTENCE = "formation payment payment-no-payer: the quote names no payer";

  test("quoteOf, paymentView, the settle, the resume and the cancel throw the sentence", async () => {
    const company = agentCompany();
    const row = quoteWithoutPayer(company);
    expect(() => quoteOf(row, USDC_DOMAIN)).toThrow(new Error(SENTENCE));
    expect(() => paymentView(row, payment, nowSec())).toThrow(new Error(SENTENCE));
    const chain = recordingChain();
    await expect(
      settleFormationPayment(runner(chain), company, caller, {
        signature: `0x${"11".repeat(65)}`,
        from: W.address,
      }),
    ).rejects.toThrow(new Error(SENTENCE));
    await expect(advancePaymentOnChain(runner(chain), company, row)).rejects.toThrow(
      new Error(SENTENCE),
    );
    await expect(
      cancelFormationPayment(runner(chain), company, { signature: `0x${"11".repeat(65)}` }),
    ).rejects.toThrow(new Error(SENTENCE));
    expect(chain.sent).toHaveLength(0);
    expect(chain.asked).toEqual({ logs: [], reads: [] });
    expect(payments.find(row.paymentId)?.status).toBe("quoted");
  });
});
