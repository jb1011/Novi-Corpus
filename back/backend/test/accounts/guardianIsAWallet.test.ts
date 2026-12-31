/**
 * AN ORDER'S GUARDIAN WALLET IS THE WALLET THAT PLACED IT, WHATEVER THE ACCOUNT ID IS. Every test
 * here acts for a caller whose account id is not its wallet (`newAccountId()`), the wallet a test
 * signer's address. Each door loads its order by the account, as it always did, and checks every
 * signature against that order's guardian. None of these doors reads the wallet table, so no
 * account row is written.
 *
 * The database is real (in memory); the chain, where a door reads one, is a fake. Every name,
 * company and filing number is an invention, every key one of anvil's published test accounts, and
 * every session id and answer of World made up.
 */
import type Database from "better-sqlite3";
import { type Hex, keccak256, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type AccountId, NEW_ACCOUNT_ID, newAccountId } from "../../src/accounts/accountId";
import type { Caller } from "../../src/accounts/caller";
import type { CreateAdoption } from "../../src/adapters/arc/legalBodyChain";
import { bucketsByKey } from "../../src/api/routes/legalBodyOrders";
import { ApiError } from "../../src/errors";
import {
  adoptAgreement,
  adoptionMessage,
  adoptionTypedDataWire,
  buildAdoptionMessage,
  verifyAdoption,
} from "../../src/legalBody/adoption";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import { checkLink } from "../../src/legalBody/checkLink";
import {
  CUSTOMER_COMPANY_PLACEHOLDER,
  type CustomerCompanyDeps,
  type CustomerCompanyInput,
  createCustomerCompany,
  prepareCustomerStatement,
} from "../../src/legalBody/customerCompany";
import type { GrantChoices } from "../../src/legalBody/grant";
import {
  grantNarrowingMessage,
  grantRevocationMessage,
  narrowGrant,
  revokeGrant,
} from "../../src/legalBody/grantChangeDoors";
import {
  type GrantPresenceWorld,
  type PresenceOutcome,
  grantPresenceSignal,
} from "../../src/legalBody/grantPresence";
import { requestPresenceCheck } from "../../src/legalBody/grantPresenceDoors";
import { linkTypedDataWire } from "../../src/legalBody/link";
import { type LinkSubmitResult, linkMessage, submitLink } from "../../src/legalBody/linkDoor";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { CUSTOMER_PROVIDER } from "../../src/legalBody/provider";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import {
  buildStatementMessage,
  statementTypedDataWire,
  verifyStatement,
} from "../../src/legalBody/statement";
import { CHARTER_LEGAL_TEXTS, octoberLegalTexts } from "../../src/legalBody/texts/sets";
import type { StatementFields } from "../../src/legalBody/texts/statementOfAuthority";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteGrantPresenceCheckRepository } from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianWorldSessionRepository } from "../../src/persistence/guardianWorldSessionRepository";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import {
  ACTION,
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  CHAIN_ID,
  FACTORY,
  SANDBOX_TYPED,
  type Signer,
  sandboxCustomerCompanyDeps,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  AGENT_WALLET,
  type FakeLinkChainMembers,
  type LegalBodyStores,
  adoptFor,
  appendCheck,
  asChainPort,
  fakeLinkChainMembers,
  grantSafetyDepsOf,
  headFollowing,
  legalBodyOrderDeps,
  linkFor,
  openLegalBodyStores,
  orderViewOf,
  signedLink,
} from "../helpers/legalBodyFixtures";

/** The wallet the caller signed in with, and another key that is not the caller's. */
const W = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
/** The caller's verification as a human, and the World ID session made inside it: made up. */
const NULLIFIER = "5001";
const SESSION_ID = `session_${"5b".repeat(64)}`;
/** Grant A narrowed: only counterparties with an active legal body. */
const Y: GrantChoices = { ...A, counterparties: "active_legal_body" };

let db: Database.Database;
let s: LegalBodyStores;
/** An account whose id is not its wallet, and the wallet `W` its session was made with. */
let caller: Caller;
let filings = 0;
let bodies = 0;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  caller = { accountId: newAccountId(), wallet: W.address };
  const recorded = s.store.recordVerification({
    nullifier: NULLIFIER,
    action: ACTION,
    tenantId: caller.accountId,
    issuerSchemaId: 1,
    credential: "proof_of_human",
    environment: "production",
    verifiedAt: Date.now(),
    expiresAtMin: null,
  });
  if (!recorded) throw new Error("the verification row was not recorded");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** The wire form as a wallet receives it: JSON, signed as it arrives. */
const asReceived = (wire: object) => JSON.parse(JSON.stringify(wire));

function rowOf(id: string): LegalBodyRecord {
  const row = s.repo.findById(id);
  if (!row) throw new Error(`order ${id} is not stored`);
  return row;
}

async function refusedAs(run: () => unknown, code: string, status: number): Promise<void> {
  let caught: unknown;
  try {
    await run();
  } catch (err) {
    caught = err;
  }
  expect(caught, `expected the refusal ${code}`).toBeInstanceOf(ApiError);
  const err = caught as ApiError;
  expect({ code: err.code, status: err.status }).toEqual({ code, status });
  if (Object.hasOwn(LEGAL_BODY_SENTENCES, code))
    expect(err.message).toBe(LEGAL_BODY_SENTENCES[code]);
}

/**
 * A customer company of `accountId`, declared under `wordingVersion` (the October pair's
 * declaration unless told otherwise) and passed by its operator's check, written as the fixture
 * `customerCompany` writes one, but for an account id that is not an address.
 */
function companyOf(
  accountId: AccountId,
  wordingVersion: string = octoberLegalTexts().declaration.version,
): string {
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
    wordingVersion,
    chainId: CHAIN_ID,
    factory: FACTORY,
    issuedAt: Math.floor(Date.now() / 1000),
    synthetic: true,
  });
  appendCheck(s.checks, companyId, "passed");
  return companyId;
}

/** A draft of the caller on the October pair, placed through the order door. */
function octoberDraft(over: Partial<LegalBodyOrderDeps> = {}): LegalBodyRecord {
  const deps = legalBodyOrderDeps(s, { maxOpenPerTenant: 10, ...over });
  return rowOf(createOrder(deps, caller, { companyId: companyOf(caller.accountId) }).id);
}

/** A draft of the caller on the Charter pair with grant `A`, placed through the order door. */
function charterDraft(): LegalBodyRecord {
  const companyId = companyOf(caller.accountId, CHARTER_LEGAL_TEXTS.declaration.version);
  const deps = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 10 });
  return rowOf(createOrder(deps, caller, { companyId, grant: structuredClone(A) }).id);
}

/** The text id and version the order's stored agreement was frozen with. */
function frozenOf(row: LegalBodyRecord): { textId: string; textVersion: string } {
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash as Hex);
  if (verified === undefined) throw new Error("unreadable agreement");
  return verified.terms;
}

describe("the caller of these tests", () => {
  test("has an account id that is not its wallet", () => {
    expect(caller.accountId).toMatch(NEW_ACCOUNT_ID);
    expect(caller.accountId.toLowerCase()).not.toBe(W.address.toLowerCase());
  });
});

describe("5.1 the order", () => {
  test("createOrder: the row's guardian is the caller's wallet and its tenant the account id; the manifest's guardian is the wallet", () => {
    const row = octoberDraft();
    expect(row.tenantId).toBe(caller.accountId);
    expect(row.guardian).toBe(W.address);
    expect(
      db
        .prepare("SELECT tenant_id, guardian FROM legal_bodies WHERE legal_body_id = ?")
        .get(row.legalBodyId),
    ).toEqual({ tenant_id: caller.accountId, guardian: W.address });
    const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash as Hex);
    expect(JSON.parse(verified?.manifest ?? "{}").guardian).toBe(W.address);
  });

  test("the repository stores the guardian it is given, checksummed, and refuses one that is not an address before writing", () => {
    const companyId = companyOf(caller.accountId);
    const order = {
      tenantId: caller.accountId,
      companyId,
      chainId: CHAIN_ID,
      factory: FACTORY,
      amendmentDelay: 172_800,
    };
    const count = () => db.prepare("SELECT COUNT(*) AS n FROM legal_bodies").get();
    for (const guardian of ["0x1234", "nope", "", undefined, caller.accountId])
      expect(
        () => s.repo.create({ ...order, guardian: guardian as `0x${string}` }),
        String(guardian),
      ).toThrow(new LegalBodyInputError("guardian must be a 0x address"));
    expect(count()).toEqual({ n: 0 });

    const row = s.repo.create({ ...order, guardian: W.address.toLowerCase() as `0x${string}` });
    expect(row.guardian).toBe(W.address);
    expect(row.tenantId).toBe(caller.accountId);
    expect(count()).toEqual({ n: 1 });
  });
});

describe("5.2 the customer company", () => {
  let nowMs: number;
  beforeEach(() => {
    nowMs = Date.now();
  });
  const deps = () => sandboxCustomerCompanyDeps(s, () => nowMs, { paymentRequired: false });

  /** The body a client sends once `who` signed the statement served for `fields`. */
  async function signedBy(
    d: CustomerCompanyDeps,
    fields: StatementFields,
    who: Signer,
  ): Promise<CustomerCompanyInput> {
    const issuedAt = BigInt(Math.floor(nowMs / 1000));
    const served = statementTypedDataWire(
      d.chainId,
      d.factory,
      buildStatementMessage(fields, d.text, issuedAt),
    );
    const signature = (await who.signTypedData(asReceived(served))) as Hex;
    return { ...SANDBOX_TYPED, issuedAt: served.message.issuedAt, signature };
  }

  test("the statement names the caller's wallet as guardian; signed by that wallet, the company is declared under the account", async () => {
    const d = deps();
    const { fields } = prepareCustomerStatement(d, caller, SANDBOX_TYPED);
    expect(fields.guardian).toBe(W.address);
    const { companyId, created } = await createCustomerCompany(
      d,
      caller,
      await signedBy(d, fields, W),
    );
    expect(created).toBe(true);
    expect(s.companies.find(companyId)?.tenantId).toBe(caller.accountId);
    expect(s.declarations.find(companyId)?.tenantId).toBe(caller.accountId);
  });

  test("signed by another key, the create door refuses it as today; the check calls it bad_signature, and a guardian other than the wallet wrong_wording", async () => {
    const d = deps();
    const { fields } = prepareCustomerStatement(d, caller, SANDBOX_TYPED);
    await refusedAs(
      async () => createCustomerCompany(d, caller, await signedBy(d, fields, stranger)),
      "statement_not_valid",
      400,
    );
    expect(s.declarations.countCreatedSince(caller.accountId, "1970-01-01 00:00:00")).toBe(0);

    const issuedAt = BigInt(Math.floor(nowMs / 1000));
    const verify = async (f: StatementFields, who: Signer) => {
      const { signature } = await signedBy(d, f, who);
      return verifyStatement({
        chainId: d.chainId,
        factory: d.factory,
        guardian: caller.wallet,
        text: d.text,
        fields: f,
        issuedAt,
        signature: signature as Hex,
        nowSeconds: issuedAt,
      });
    };
    expect((await verify(fields, W)).ok).toBe(true);
    expect(await verify(fields, stranger)).toEqual({ ok: false, problem: "bad_signature" });
    const theirs = { ...fields, guardian: stranger.address };
    expect(await verify(theirs, stranger)).toEqual({ ok: false, problem: "wrong_wording" });
    expect(await verify(theirs, W)).toEqual({ ok: false, problem: "wrong_wording" });
  });
});

describe("5.3 and 5.7 the link", () => {
  let chain: FakeLinkChainMembers;
  beforeEach(() => {
    chain = fakeLinkChainMembers();
  });
  const linkDeps = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, { chain: asChainPort(chain), ...over });

  /** A draft of the caller, its agreement adopted for agent 42 and its wallet. */
  function adoptedDraft(): LegalBodyRecord {
    const row = octoberDraft({ chain: asChainPort(chain) });
    adoptFor(s, row);
    return rowOf(row.legalBodyId);
  }
  /** What the reserve hands on: here, nothing but the answer `reserved`. */
  const afterReserve = () => ({
    create: vi.fn(
      async (row: LegalBodyRecord): Promise<LinkSubmitResult> => ({
        status: "reserved",
        order: orderViewOf(linkDeps(), row),
      }),
    ),
  });
  /** The guardian's adoption the create carries: the fake chain's simulation never judges it. */
  const ADOPTION: CreateAdoption = {
    statement: "Words of adoption, written for a test.",
    agentKey: AGENT_WALLET,
    version: 1n,
    issuedAt: 1_800_000_000n - 60n,
    signature: `0x${"6b".repeat(65)}`,
  };
  const expectedOf = (row: LegalBodyRecord) => ({
    guardian: row.guardian,
    operatingAgreementHash: row.oaManifestHash as Hex,
    amendmentDelay: BigInt(row.amendmentDelay),
  });

  test("5.3 the message names the order's guardian, the caller's wallet", async () => {
    const row = adoptedDraft();
    const served = await linkMessage(linkDeps(), caller.accountId, row.legalBodyId, {
      agentId: "42",
    });
    expect(served.typedData.message.guardian).toBe(W.address);
    expect(served.typedData).toEqual(
      linkTypedDataWire({ chainId: CHAIN_ID, factory: FACTORY, link: linkFor(row) }),
    );
  });

  test("5.3 a link whose guardian is another address is refused guardian_mismatch, by the check and at the submit door; the order's own link is reserved", async () => {
    const row = adoptedDraft();
    const other = { ...linkFor(row), guardian: stranger.address };
    const signedOther = await signedLink(other);
    expect(
      await checkLink(chain, {
        link: other,
        signature: signedOther.signature,
        adoption: ADOPTION,
        expected: expectedOf(row),
      }),
    ).toStrictEqual({ ok: false, code: "guardian_mismatch" });
    expect(
      await submitLink(linkDeps(), caller.accountId, row.legalBodyId, signedOther, afterReserve()),
    ).toMatchObject({ status: "refused", code: "guardian_mismatch" });
    expect(rowOf(row.legalBodyId).bindingState).toBe("draft");

    const own = await signedLink(linkFor(row));
    const reserved = await submitLink(
      linkDeps(),
      caller.accountId,
      row.legalBodyId,
      own,
      afterReserve(),
    );
    expect(reserved.status).toBe("reserved");
    expect(rowOf(row.legalBodyId).bindingState).toBe("reserved");
  });

  test("5.3 an agent wallet that is the caller's wallet is refused agent_wallet_required, at the message door and by the check; one the account does not hold is not", async () => {
    const row = adoptedDraft();
    chain.agentWallet.mockResolvedValue(W.address);
    await refusedAs(
      () => linkMessage(linkDeps(), caller.accountId, row.legalBodyId, { agentId: "42" }),
      "agent_wallet_required",
      409,
    );
    const link = linkFor(row);
    const { signature } = await signedLink(link);
    expect(
      await checkLink(chain, { link, signature, adoption: ADOPTION, expected: expectedOf(row) }),
    ).toMatchObject({ ok: false, code: "agent_wallet_required", agentWallet: W.address });

    chain.agentWallet.mockResolvedValue(AGENT_WALLET);
    await expect(
      linkMessage(linkDeps(), caller.accountId, row.legalBodyId, { agentId: "42" }),
    ).resolves.toHaveProperty("typedData");
    expect(
      await checkLink(chain, { link, signature, adoption: ADOPTION, expected: expectedOf(row) }),
    ).toMatchObject({ ok: true, agentWallet: AGENT_WALLET });
  });

  test("5.7 the identity's bucket is keyed by the account id as it is: two orders of one account share one bucket", async () => {
    const asked: string[] = [];
    const buckets = bucketsByKey(1, 0);
    const d = linkDeps({
      identityBucket: (key) => {
        asked.push(key);
        return buckets(key);
      },
    });
    const first = adoptedDraft();
    const second = adoptedDraft();
    // The first order's link takes the one token, then is refused by the check.
    const mismatched = await signedLink({ ...linkFor(first), guardian: stranger.address });
    expect(
      await submitLink(d, caller.accountId, first.legalBodyId, mismatched, afterReserve()),
    ).toMatchObject({ status: "refused", code: "guardian_mismatch" });
    // The second order's own link finds the same bucket empty.
    const own = await signedLink(linkFor(second));
    await refusedAs(
      () => submitLink(d, caller.accountId, second.legalBodyId, own, afterReserve()),
      "rate_limited",
      429,
    );
    expect(asked).toEqual(Array(2).fill(`${CHAIN_ID}:42:${caller.accountId}`));
    expect(rowOf(second.legalBodyId).bindingState).toBe("draft");
  });
});

describe("5.4 the adoption", () => {
  test("verifyAdoption: signed by the order's guardian it is accepted; by another key it is adoption_not_valid", async () => {
    const row = octoberDraft();
    const terms = frozenOf(row);
    const nowSec = Math.floor(Date.now() / 1000);
    const wire = adoptionTypedDataWire(
      CHAIN_ID,
      FACTORY,
      buildAdoptionMessage(row, terms, BigInt(nowSec)),
    );
    const signedBy = async (who: Signer) => (await who.signTypedData(asReceived(wire))) as Hex;
    const verify = (signature: Hex) =>
      verifyAdoption({
        chainId: CHAIN_ID,
        factory: FACTORY,
        order: row,
        terms,
        issuedAt: String(nowSec),
        signature,
        nowSec,
        maxAgeSec: 600,
      });
    await expect(verify(await signedBy(W))).resolves.toHaveProperty("digest");
    const theirs = await signedBy(stranger);
    await refusedAs(() => verify(theirs), "adoption_not_valid", 400);
  });

  test("the factory adoption door: the message names the caller's wallet; signed by another key it is adoption_not_valid and nothing is stored; signed by the wallet it is stored", async () => {
    const clock = Date.now() + 2_000;
    const chain = fakeLinkChainMembers();
    chain.head.mockImplementation(headFollowing(() => clock));
    const doors = legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      chain: asChainPort(chain),
      now: () => clock,
    });
    const row = charterDraft();
    const served = await adoptionMessage(doors, caller.accountId, row.legalBodyId, {
      agentId: "42",
    });
    expect(served.typedData.message.guardian).toBe(W.address);
    const postedBy = async (who: Signer) => ({
      agentId: "42",
      issuedAt: served.issuedAt,
      signature: (await who.signTypedData(asReceived(served.typedData))) as Hex,
    });

    const theirs = await postedBy(stranger);
    await refusedAs(
      () => adoptAgreement(doors, caller.accountId, row.legalBodyId, theirs),
      "adoption_not_valid",
      400,
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();

    const mine = await postedBy(W);
    await expect(adoptAgreement(doors, caller.accountId, row.legalBodyId, mine)).resolves.toEqual({
      adoptedAt: Math.floor(clock / 1000),
    });
    expect(s.adoptions.find(row.legalBodyId)?.guardian).toBe(W.address);
  });
});

describe("5.5 a narrowing and a revocation", () => {
  /** A Charter body of the caller, brought to `linked` through the repository's own moves. */
  function linkedBody(): LegalBodyRecord {
    const row = charterDraft();
    const n = ++bodies;
    const reserved = s.repo.reserve(row.legalBodyId, {
      agentId: String(8_000 + n),
      identityOwner: stranger.address,
      linkDigest: keccak256(toHex(`guardian-is-a-wallet-link:${n}`)),
      linkDeadline: 1_900_000_000,
      linkSignature: "0x01",
      bodyAddress: `0x${(0xd07000 + n).toString(16).padStart(40, "0")}`,
      observedAtBlock: 1,
      firstCheckAt: Date.now(),
    });
    if (reserved !== "reserved") throw new Error(`reserve gave ${reserved}`);
    if (
      !s.repo.markDeployed(row.legalBodyId, {
        txHash: keccak256(toHex(`guardian-is-a-wallet-create:${n}`)),
        deployedAt: 1_790_000_000 + n,
      })
    )
      throw new Error("markDeployed was not made");
    if (s.repo.markLinked(row.legalBodyId, 1_791_000_000 + n).outcome !== "linked")
      throw new Error("markLinked was not made");
    return rowOf(row.legalBodyId);
  }
  const doors = () => legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS });

  test("a narrowing signed by the order's guardian is accepted; by another key it is grant_change_not_valid and nothing is written", async () => {
    const row = linkedBody();
    const served = await grantNarrowingMessage(doors(), caller.accountId, row.legalBodyId, {
      grant: structuredClone(Y),
    });
    expect(served.typedData.message.guardian).toBe(W.address);
    const postedBy = async (who: Signer) => ({
      grant: structuredClone(Y),
      issuedAt: served.issuedAt,
      signature: (await who.signTypedData(asReceived(served.typedData))) as Hex,
    });

    const theirs = await postedBy(stranger);
    await refusedAs(
      () => narrowGrant(doors(), caller.accountId, row.legalBodyId, theirs),
      "grant_change_not_valid",
      400,
    );
    expect(s.grantChanges.list(row.legalBodyId)).toEqual([]);

    const answer = await narrowGrant(doors(), caller.accountId, row.legalBodyId, await postedBy(W));
    expect(answer.grant).toMatchObject({ number: 1, version: 2, choices: Y });
    expect(s.grantChanges.list(row.legalBodyId)).toHaveLength(1);
  });

  test("a revocation signed by the order's guardian is accepted; by another key it is grant_change_not_valid and nothing is written", async () => {
    const row = linkedBody();
    const served = await grantRevocationMessage(doors(), caller.accountId, row.legalBodyId);
    expect(served.typedData.message.guardian).toBe(W.address);
    const postedBy = async (who: Signer) => ({
      issuedAt: served.issuedAt,
      signature: (await who.signTypedData(asReceived(served.typedData))) as Hex,
    });

    const theirs = await postedBy(stranger);
    await refusedAs(
      () => revokeGrant(doors(), caller.accountId, row.legalBodyId, theirs),
      "grant_change_not_valid",
      400,
    );
    expect(s.grantChanges.list(row.legalBodyId)).toEqual([]);

    const answer = await revokeGrant(doors(), caller.accountId, row.legalBodyId, await postedBy(W));
    expect(answer.revokedAt).toEqual(expect.any(Number));
    expect(s.grantChanges.list(row.legalBodyId)).toHaveLength(1);
  });
});

describe("5.6 the presence check", () => {
  test("the signal carries the order's guardian, the caller's wallet, and the check is the account's", async () => {
    const clock = Math.floor(Date.now() / 1000) * 1000;
    const opened: { sessionId: string; signal: Hex; expiresAt: number }[] = [];
    const world = {
      open: async (input: { sessionId: string; signal: Hex; expiresAt: number }) => {
        opened.push(input);
        return {
          connectorURI: "https://world.org/verify?t=wld&i=made-up-1",
          completion: new Promise<PresenceOutcome>(() => {}),
        };
      },
      settle: async () => {
        throw new Error("nothing here settles a check");
      },
    } as GrantPresenceWorld;
    new SqliteGuardianWorldSessionRepository(db).record({
      nullifier: NULLIFIER,
      action: ACTION,
      tenantId: caller.accountId,
      sessionId: SESSION_ID,
      environment: "staging",
      createdAt: Math.floor(clock / 1000),
    });
    const row = charterDraft();
    const deps = legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      grantSafety: grantSafetyDepsOf(db, undefined, false, world),
      now: () => clock,
    });

    const answer = await requestPresenceCheck(deps, caller.accountId, row.legalBodyId);
    const stored = new SqliteGrantPresenceCheckRepository(db).find(answer.checkId);
    expect(stored?.tenantId).toBe(caller.accountId);
    const signal = grantPresenceSignal({
      chainId: CHAIN_ID,
      factory: FACTORY,
      publicId: row.publicId,
      manifestHash: row.oaManifestHash as Hex,
      grantNumber: 1,
      grantVersion: 1,
      grantDigest: s.grants.list(row.legalBodyId)[0]?.digest as Hex,
      guardian: W.address,
      nonce: stored?.nonce as Hex,
    });
    expect(stored?.signal).toBe(signal);
    expect(opened).toEqual([{ sessionId: SESSION_ID, signal, expiresAt: stored?.expiresAt }]);
  });
});
