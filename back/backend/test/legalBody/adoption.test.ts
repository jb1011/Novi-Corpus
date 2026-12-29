/**
 * The operating agreement adoption as EIP-712 typed data: what a guardian signs to adopt the
 * agreement frozen for its order, and how that signature is checked. The message is built by the
 * server from the order and the agreement it was frozen with, never taken from the client, and the
 * signature is checked by local ECDSA recovery against the signed-in wallet.
 *
 * The database is real (in memory). Every name, company and filing number is an invention, and
 * every key is one of anvil's published test accounts.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  type Address,
  type Hex,
  getAddress,
  hashTypedData,
  recoverAddress,
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type EmailOutbox, SqliteEmailOutbox } from "../../src/email/outbox";
import { ConsoleEmailSender, EmailSendError, type EmailSender } from "../../src/email/sender";
import { grantSignatureNoticeIdempotencyKey } from "../../src/email/templates/grantSignatureNotice";
import { ApiError } from "../../src/errors";
import {
  ADOPTION_DOMAIN_NAME,
  ADOPTION_DOMAIN_VERSION,
  ADOPTION_FIELDS,
  ADOPTION_PRIMARY_TYPE,
  type AdoptionMessage,
  CHARTER_ADOPTION_FIELDS,
  adoptAgreement,
  adoptionDigest,
  adoptionDomain,
  adoptionMessage,
  adoptionTypedDataWire,
  buildAdoptionMessage,
  orderGuardianNotice,
  recordAdoption,
  storedAdoptionChecks,
  verifyAdoption,
} from "../../src/legalBody/adoption";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import {
  type FactoryAdoptionMessage,
  buildFactoryAdoption,
  factoryAdoptionDigest,
  factoryAdoptionTypedDataWire,
} from "../../src/legalBody/factoryAdoption";
import { utcDay } from "../../src/legalBody/grant";
import type { GrantSafetyDeps } from "../../src/legalBody/grantSafety";
import { grantSafetyView } from "../../src/legalBody/grantSafetyDoors";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { STATEMENT_DOMAIN_NAME } from "../../src/legalBody/statement";
import { CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1 } from "../../src/legalBody/texts/adoptionStatement";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { LEGAL_BODY_OPERATING_AGREEMENT } from "../../src/legalBody/texts/operatingAgreement";
import { CHARTER_LEGAL_TEXTS, adoptionStatementOfVersion } from "../../src/legalBody/texts/sets";
import {
  addAdoptionAgentIdColumn,
  addAdoptionAgentKeyColumn,
  addAdoptionAmendmentDelayColumn,
  addAdoptionImplementationColumn,
  addAdoptionNoticeColumn,
  addAdoptionStartVersionColumn,
  addAdoptionStatementColumn,
  migrate,
  openDatabase,
} from "../../src/persistence/db";
import type { GrantPresenceCheck } from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import type { GuardianSigner } from "../../src/persistence/guardianSigner";
import {
  type AgreementAdoption,
  type NewAgreementAdoption,
  SqliteLegalBodyAdoptionRepository,
} from "../../src/persistence/legalBodyAdoptionRepository";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqliteResidenceRepository } from "../../src/persistence/residenceRepository";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import { parseSqliteUtc } from "../../src/util/sqliteTime";
import { acct, legacyCaller } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  FACTORY,
  type Signer,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { earlierShapeDb } from "../helpers/earlierShapeDb";
import { A } from "../helpers/grantFixtures";
import {
  AGENT_WALLET,
  type FakeLinkChainMembers,
  H,
  LINK_HEAD,
  type LegalBodyStores,
  OTHER_FACTORY,
  PLACEHOLDER_ADOPTION_SIGNATURE,
  START_VERSION,
  TEST_ADOPTION_WORDS,
  TransportFailure,
  adoptFor,
  approvedCharterTexts,
  asChainPort,
  customerCompany,
  fakeLinkChainMembers,
  grantSafetyDepsOf,
  headFollowing,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  noChain,
  openLegalBodyStores,
  passPresenceCheck,
} from "../helpers/legalBodyFixtures";
import { clearScreening } from "../helpers/screeningFixtures";

/**
 * The Guardian's notice, approved: a production deployment serves it once its words are approved,
 * so this file's production doors serve a copy marked approved, as `approvedCharterTexts` copies
 * the Charter. The test of the draft's 503 turns `noticeApproval.approved` off. The rest of the
 * module is the real one.
 */
const noticeApproval = vi.hoisted(() => ({ approved: true }));
vi.mock("../../src/legalBody/texts/guardianNotice", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/legalBody/texts/guardianNotice")>();
  const approved = Object.freeze({ ...real.GUARDIAN_PRIVACY_NOTICE, status: "approved" as const });
  return {
    ...real,
    get GUARDIAN_PRIVACY_NOTICE() {
      return noticeApproval.approved ? approved : real.GUARDIAN_PRIVACY_NOTICE;
    },
  };
});

/** The guardian, and a second verified human who is not its signer. */
const guardian = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
/** The server's clock in these tests, in unix seconds, and the adoption's greatest age. */
const NOW = 1_800_000_000;
const MAX_AGE = 600;
/** The implementation of the version a body starts on, in the factory's form: a made-up address. */
const IMPLEMENTATION = getAddress("0x00000000000000000000000000000000000b0d12");

/** The columns of `agreement_adoptions` on `handle`, in their order. */
const columnsOf = (handle: Database.Database) =>
  (handle.prepare("PRAGMA table_info(agreement_adoptions)").all() as { name: string }[]).map(
    (c) => c.name,
  );

/** The guardian as a row names it for its signer: in lower case. */
const GUARDIAN_KEY = guardian.address.toLowerCase() as Address;
/** The signer of an adoption the guardian's own key signed. */
const SIGNED_BY_THE_GUARDIAN: GuardianSigner = { kind: "key", key: guardian.address };

/** The signer's columns an insert by hand names, and their values: a key's row, signed by its
 *  guardian. Both empty on a table made before the columns. */
const signerIn = (handle: Database.Database): { columns: string; values: string } =>
  columnsOf(handle).includes("signer_key")
    ? { columns: ", signer_kind, signer_key", values: `, 'key', '${GUARDIAN_KEY}'` }
    : { columns: "", values: "" };

/** The repository over a table of an older shape, after what the rebuild gives such a table: the
 *  signer's three columns, every row a key's, signed by its guardian. */
function repositoryOver(old: Database.Database): SqliteLegalBodyAdoptionRepository {
  const held = columnsOf(old);
  for (const [name, definition] of [
    ["signer_kind", "TEXT NOT NULL DEFAULT 'key'"],
    ["signature_checked_block", "INTEGER"],
    ["signer_key", "TEXT"],
  ] as const)
    if (!held.includes(name))
      old.exec(`ALTER TABLE agreement_adoptions ADD COLUMN ${name} ${definition}`);
  old.exec("UPDATE agreement_adoptions SET signer_key = lower(guardian) WHERE signer_key IS NULL");
  return new SqliteLegalBodyAdoptionRepository(old);
}

let db: Database.Database;
let s: LegalBodyStores;
let filings = 0;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  recordHuman(s.store, guardian.address, "3001", Date.now());
  recordHuman(s.store, stranger.address, "3002", Date.now());
});
afterEach(() => {
  noticeApproval.approved = true;
  db.close();
});

function rowOf(id: string): LegalBodyRecord {
  const row = s.repo.findById(id);
  if (!row) throw new Error(`order ${id} is not stored`);
  return row;
}

/** A draft of the guardian, placed through the order door for a checked company of its own. */
function draft(): LegalBodyRecord {
  const companyId = customerCompany(s, guardian.address, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
  });
  return rowOf(
    createOrder(legalBodyOrderDeps(s), legacyCaller(guardian.address), { companyId }).id,
  );
}

/** A draft of the guardian on the Charter pair, with fixture `A`, for a company declared under the
 *  pair's declaration, placed through the order door. */
function charterOrder(): LegalBodyRecord {
  const companyId = customerCompany(s, guardian.address, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    wordingVersion: "2026-11-draft-3",
  });
  const orderDoor = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 20 });
  return rowOf(
    createOrder(orderDoor, legacyCaller(guardian.address), { companyId, grant: structuredClone(A) })
      .id,
  );
}

/** The text id and version the order's stored agreement was frozen with. */
function frozenOf(row: LegalBodyRecord): { textId: string; textVersion: string } {
  if (row.oaManifestHash === null) throw new Error("no agreement");
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error("unreadable agreement");
  return verified.terms;
}

/** The wire form as a wallet receives it: JSON, signed as it arrives. */
const asReceived = (wire: object) => JSON.parse(JSON.stringify(wire));

/** The adoption of `row` at `issuedAt`, as a wallet signs the served typed data. */
async function signed(
  row: LegalBodyRecord,
  issuedAt: bigint,
  signer: Signer = guardian,
  domain: { chainId: number; factory: Address } = { chainId: CHAIN_ID, factory: FACTORY },
): Promise<{ message: AdoptionMessage; signature: Hex }> {
  const message = buildAdoptionMessage(row, frozenOf(row), issuedAt);
  const wire = adoptionTypedDataWire(domain.chainId, domain.factory, message);
  return { message, signature: (await signer.signTypedData(asReceived(wire))) as Hex };
}

/** `verifyAdoption` of `row` on this test's deployment and clock, with the given parts. */
function verify(
  row: LegalBodyRecord,
  issuedAt: string,
  signature: Hex,
  over: Partial<Parameters<typeof verifyAdoption>[0]> = {},
) {
  return verifyAdoption({
    chainId: CHAIN_ID,
    factory: FACTORY,
    order: row,
    terms: row.oaManifestHash === null ? { textId: "", textVersion: "" } : frozenOf(row),
    issuedAt,
    signature,
    nowSec: NOW,
    maxAgeSec: MAX_AGE,
    ...over,
  });
}

async function refused(run: () => Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await run();
  } catch (err) {
    caught = err;
  }
  expect(caught, `expected the refusal ${code}`).toBeInstanceOf(ApiError);
  const err = caught as ApiError;
  expect(err.code).toBe(code);
  expect(err.status).toBe(400);
  expect(err.message).toBe(LEGAL_BODY_SENTENCES[code]);
}

describe("the typed data", () => {
  test("the domain, the primary type and the fields are the adoption's own", () => {
    expect(ADOPTION_DOMAIN_NAME).toBe("Novi Corpus Operating Agreement Adoption");
    expect(ADOPTION_DOMAIN_NAME).not.toBe(STATEMENT_DOMAIN_NAME);
    expect(ADOPTION_DOMAIN_VERSION).toBe("1");
    expect(ADOPTION_PRIMARY_TYPE).toBe("OperatingAgreementAdoption");
    // The order is the type string's: a field moved changes the digest a wallet signs.
    expect(ADOPTION_FIELDS).toEqual([
      { name: "orderId", type: "string" },
      { name: "manifestHash", type: "bytes32" },
      { name: "textId", type: "string" },
      { name: "textVersion", type: "string" },
      { name: "guardian", type: "address" },
      { name: "issuedAt", type: "uint256" },
    ]);
    expect(adoptionDomain(CHAIN_ID, FACTORY)).toEqual({
      name: ADOPTION_DOMAIN_NAME,
      version: ADOPTION_DOMAIN_VERSION,
      chainId: CHAIN_ID,
      verifyingContract: FACTORY,
    });
  });

  test("the message is the order's: its id, its frozen manifest hash, its agreement's text id and version, its guardian", () => {
    const row = draft();
    const m = buildAdoptionMessage(row, frozenOf(row), BigInt(NOW));
    expect(m).toEqual({
      orderId: row.legalBodyId,
      manifestHash: row.oaManifestHash,
      textId: LEGAL_BODY_OPERATING_AGREEMENT.id,
      textVersion: LEGAL_BODY_OPERATING_AGREEMENT.version,
      guardian: getAddress(guardian.address),
      issuedAt: BigInt(NOW),
      statement: null,
    });
  });

  test("the wire form is JSON-safe, declares EIP712Domain, and a wallet signing it as it arrives signs adoptionDigest", () => {
    const row = draft();
    const m = buildAdoptionMessage(row, frozenOf(row), BigInt(NOW));
    const wire = adoptionTypedDataWire(CHAIN_ID, FACTORY, m);
    expect(wire.primaryType).toBe(ADOPTION_PRIMARY_TYPE);
    if (wire.primaryType !== ADOPTION_PRIMARY_TYPE) throw new Error("not the six-field form");
    expect(wire.types.OperatingAgreementAdoption).toEqual(ADOPTION_FIELDS);
    expect(wire.types.EIP712Domain.map((f) => f.name)).toEqual([
      "name",
      "version",
      "chainId",
      "verifyingContract",
    ]);
    expect(wire.message.issuedAt).toBe(String(NOW));
    expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
    expect(hashTypedData(asReceived(wire))).toBe(adoptionDigest(CHAIN_ID, FACTORY, m));
  });
});

describe("verifyAdoption", () => {
  test("a round trip: the guardian signs the typed data with its wallet, and the check answers the digest", async () => {
    const row = draft();
    const { message, signature } = await signed(row, BigInt(NOW));
    expect(await verify(row, String(NOW), signature)).toEqual({
      digest: adoptionDigest(CHAIN_ID, FACTORY, message),
    });
  });

  test("issuedAt is accepted from maxAge seconds before the server's clock to 60 seconds after it, and is stale outside", async () => {
    const row = draft();
    for (const at of [NOW - MAX_AGE, NOW, NOW + 60]) {
      const { signature } = await signed(row, BigInt(at));
      await expect(verify(row, String(at), signature)).resolves.toHaveProperty("digest");
    }
    for (const at of [NOW - MAX_AGE - 1, NOW + 61, 1]) {
      const { signature } = await signed(row, BigInt(at));
      await refused(() => verify(row, String(at), signature), "adoption_stale");
    }
    // The age is the deployment's setting.
    const { signature } = await signed(row, BigInt(NOW - 700));
    await refused(() => verify(row, String(NOW - 700), signature), "adoption_stale");
    await expect(
      verify(row, String(NOW - 700), signature, { maxAgeSec: 700 }),
    ).resolves.toHaveProperty("digest");
  });

  test("another signer's signature of the same message is not valid", async () => {
    const row = draft();
    const { signature } = await signed(row, BigInt(NOW), stranger);
    await refused(() => verify(row, String(NOW), signature), "adoption_not_valid");
    // Nor is the guardian's own signature valid for an order whose guardian is another wallet.
    const own = await signed(row, BigInt(NOW));
    await refused(
      () => verify({ ...row, guardian: stranger.address }, String(NOW), own.signature),
      "adoption_not_valid",
    );
  });

  test("a signature over another order, chain or factory is not valid", async () => {
    const row = draft();
    const other = draft();
    const forOther = await signed(other, BigInt(NOW));
    await refused(() => verify(row, String(NOW), forOther.signature), "adoption_not_valid");
    const otherChain = await signed(row, BigInt(NOW), guardian, {
      chainId: CHAIN_ID + 1,
      factory: FACTORY,
    });
    await refused(() => verify(row, String(NOW), otherChain.signature), "adoption_not_valid");
    const otherFactory = await signed(row, BigInt(NOW), guardian, {
      chainId: CHAIN_ID,
      factory: OTHER_FACTORY,
    });
    await refused(() => verify(row, String(NOW), otherFactory.signature), "adoption_not_valid");
  });

  test("a signature over another text version than the one the order was frozen with is not valid", async () => {
    const row = draft();
    const message = { ...buildAdoptionMessage(row, frozenOf(row), BigInt(NOW)), textVersion: "x" };
    const signature = (await guardian.signTypedData(
      asReceived(adoptionTypedDataWire(CHAIN_ID, FACTORY, message)),
    )) as Hex;
    await refused(() => verify(row, String(NOW), signature), "adoption_not_valid");
  });

  test("a signature that is not 65 bytes of hex is not valid", async () => {
    const row = draft();
    const { signature } = await signed(row, BigInt(NOW));
    for (const bad of [
      "0x",
      signature.slice(0, -2),
      `${signature}00`,
      `0x${"zz".repeat(65)}`,
      signature.slice(2),
      // r and s out of range: 65 bytes that recover nothing.
      `0x${"ff".repeat(64)}1b`,
    ])
      await refused(() => verify(row, String(NOW), bad as Hex), "adoption_not_valid");
    await refused(() => verify(row, String(NOW), 42 as unknown as Hex), "adoption_not_valid");
  });

  test("an issuedAt that is not a whole number of seconds in canonical decimal is not valid", async () => {
    const row = draft();
    const { signature } = await signed(row, BigInt(NOW));
    for (const bad of ["", "0x6b49d200", `0${NOW}`, `${NOW}.0`, `-${NOW}`, ` ${NOW}`, "1e9"])
      await refused(() => verify(row, bad, signature), "adoption_not_valid");
    await refused(() => verify(row, NOW as unknown as string, signature), "adoption_not_valid");
  });

  test("an order with no frozen agreement has nothing to adopt", async () => {
    const companyId = customerCompany(s, guardian.address, { filingNumber: "TEST-0900" });
    const unfrozen = s.repo.create({
      tenantId: acct(guardian.address),
      guardian: guardian.address,
      companyId,
      chainId: CHAIN_ID,
      factory: FACTORY,
      amendmentDelay: 172_800,
    });
    await refused(
      () => verify(unfrozen, String(NOW), `0x${"11".repeat(65)}`),
      "adoption_not_valid",
    );
  });
});

describe("the message names the text the order was frozen with (Ruling 1)", () => {
  /** A text version this deployment does not serve: what an order frozen earlier would state. */
  const EARLIER = { textId: LEGAL_BODY_OPERATING_AGREEMENT.id, textVersion: "2026-09-draft-0" };
  const CURRENT = {
    textId: LEGAL_BODY_OPERATING_AGREEMENT.id,
    textVersion: LEGAL_BODY_OPERATING_AGREEMENT.version,
  };

  test("buildAdoptionMessage puts the frozen text id and version in the message, not the current text's", () => {
    const row = draft();
    expect(EARLIER.textVersion).not.toBe(CURRENT.textVersion);
    const m = buildAdoptionMessage(row, EARLIER, BigInt(NOW));
    expect(m.textId).toBe(EARLIER.textId);
    expect(m.textVersion).toBe("2026-09-draft-0");
    expect(adoptionTypedDataWire(CHAIN_ID, FACTORY, m).message.textVersion).toBe("2026-09-draft-0");
  });

  test("verifyAdoption accepts a signature over that message given the same text, and refuses it given the current text", async () => {
    const row = draft();
    const m = buildAdoptionMessage(row, EARLIER, BigInt(NOW));
    const signature = (await guardian.signTypedData(
      asReceived(adoptionTypedDataWire(CHAIN_ID, FACTORY, m)),
    )) as Hex;
    await expect(verify(row, String(NOW), signature, { terms: EARLIER })).resolves.toEqual({
      digest: adoptionDigest(CHAIN_ID, FACTORY, m),
    });
    await refused(
      () => verify(row, String(NOW), signature, { terms: CURRENT }),
      "adoption_not_valid",
    );
  });
});

describe("the adoption door's write", () => {
  /** The doors' clock, two seconds after the real time a draft is stamped with, and the fake chain
   *  whose head follows it. */
  let clock: number;
  let chain: FakeLinkChainMembers;
  beforeEach(() => {
    clock = Date.now() + 2_000;
    chain = fakeLinkChainMembers();
    chain.head.mockImplementation(headFollowing(() => clock));
  });
  /** The doors of a sandbox deployment on the Charter pair, on that clock and chain. */
  const doors = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      chain: asChainPort(chain),
      now: () => clock,
      ...over,
    });

  test("a draft abandoned between the check of the signature and the write is refused order_closed by the read under the lock, and no row is written", async () => {
    const row = charterOrder();
    const served = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    // The adoption's one transaction is its write: the draft is abandoned just before it opens,
    // after the signature was checked against the draft as it stood.
    let abandoned = false;
    const deps = doors({
      transaction: (fn) => {
        if (!abandoned) {
          abandoned = true;
          expect(s.repo.abandon(row.legalBodyId, "tenant_request", "tenant")).toBe(true);
        }
        return s.repo.transaction(fn);
      },
    });

    let caught: unknown;
    try {
      await adoptAgreement(deps, acct(guardian.address), row.legalBodyId, {
        agentId: "42",
        issuedAt: served.issuedAt,
        signature,
      });
    } catch (err) {
      caught = err;
    }
    expect(abandoned).toBe(true);
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe("order_closed");
    expect((caught as ApiError).status).toBe(409);
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    expect(
      s.repo.listEvents(row.legalBodyId).filter((e) => e.kind === "agreement_adopted"),
    ).toEqual([]);
  });

  test("the same adoption, with nothing in between, is stored", async () => {
    const row = charterOrder();
    const served = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    const { adoptedAt } = await adoptAgreement(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
      issuedAt: served.issuedAt,
      signature,
    });
    expect(s.adoptions.find(row.legalBodyId)?.adoptedAt).toBe(adoptedAt);
  });
});

describe("the adoption doors serve the factory's form, for one agent and its key", () => {
  /** The words of adoption of the Charter pair's text. */
  const WORDS = CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1;
  /** A later version's implementation, as a fake factory lists it: a made-up address. */
  const LATER_IMPLEMENTATION = getAddress("0x00000000000000000000000000000000000c0de3");
  const SEVEN_DAYS = 604_800n;

  /** The doors' clock, two seconds after the real time a draft is stamped with, so that a head
   *  that follows it is never before the second the draft was placed; each test moves it. */
  let clock: number;
  let chain: FakeLinkChainMembers;
  beforeEach(() => {
    clock = Date.now() + 2_000;
    chain = fakeLinkChainMembers();
    chain.head.mockImplementation(headFollowing(() => clock));
  });
  const seconds = () => Math.floor(clock / 1000);

  /** The doors of a sandbox deployment on the Charter pair, on this test's clock and fake chain. */
  const doors = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      chain: asChainPort(chain),
      now: () => clock,
      ...over,
    });

  /** The factory's adoption of `row`: by default for agent 42, the wallet the fake registry
   *  names, version 1 and its implementation, at this test's second. */
  const factoryFormOf = (row: LegalBodyRecord, p: Partial<FactoryAdoptionMessage> = {}) =>
    buildFactoryAdoption(row, {
      statement: WORDS,
      agentId: 42n,
      agentKey: AGENT_WALLET,
      version: START_VERSION.version,
      implementation: START_VERSION.implementation,
      issuedAt: BigInt(seconds()),
      ...p,
    });

  /** What the acting door is posted for `message`: its agent and time, and the guardian's
   *  signature of its wire form, as a wallet signs it. */
  async function postedFor(message: FactoryAdoptionMessage, signer: Signer = guardian) {
    const wire = factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, message);
    return {
      agentId: message.agentId.toString(),
      issuedAt: message.issuedAt.toString(),
      signature: (await signer.signTypedData(asReceived(wire))) as Hex,
    };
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
    expect({ code: err.code, status: err.status, message: err.message }).toEqual({
      code,
      status,
      message: LEGAL_BODY_SENTENCES[code],
    });
  }

  /** Both doors on `row`, each refused with `code`: the message door posted `agentId`, the acting
   *  door the same with a signature of the message of agent 42 issued now. Nothing is stored. */
  async function bothRefuse(
    d: LegalBodyOrderDeps,
    row: LegalBodyRecord,
    agentId: unknown,
    code: string,
    status: number,
  ): Promise<void> {
    await refusedAs(
      () => adoptionMessage(d, acct(guardian.address), row.legalBodyId, { agentId }),
      code,
      status,
    );
    const posted = { ...(await postedFor(factoryFormOf(row))), agentId };
    await refusedAs(
      () => adoptAgreement(d, acct(guardian.address), row.legalBodyId, posted),
      code,
      status,
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
  }

  /** How many times the fake chain was read. */
  const chainReads = () =>
    Object.values(chain).reduce<number>(
      (n, m) => n + (vi.isMockFunction(m) ? m.mock.calls.length : 0),
      0,
    );

  /** Every row of every table, to show what a call wrote. */
  function everyTable(): Record<string, unknown[]> {
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    return Object.fromEntries(
      names.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
    );
  }

  test("rule 1 comes first, as before: an abandoned order is 409 order_closed, and one whose grant's last day has begun 409 grant_ends_too_soon, at both doors with no agentId, and the chain is not read", async () => {
    const closed = charterOrder();
    expect(s.repo.abandon(closed.legalBodyId, "tenant_request", "tenant")).toBe(true);
    await bothRefuse(doors(), closed, undefined, "order_closed", 409);

    const lastDay = utcDay(Date.now() + 24 * 60 * 60 * 1000);
    const companyId = customerCompany(s, guardian.address, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
      wordingVersion: "2026-11-draft-3",
    });
    const ending = rowOf(
      createOrder(
        legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 20 }),
        legacyCaller(guardian.address),
        { companyId, grant: { ...structuredClone(A), endsOn: lastDay } },
      ).id,
    );
    clock = Date.parse(`${lastDay}T00:00:00Z`);
    await bothRefuse(doors(), ending, undefined, "grant_ends_too_soon", 409);
    expect(chainReads()).toBe(0);
  });

  test("the message door serves the factory's LegalBodyAdoption: the words, the agent posted and the wallet the registry names for it, the order's guardian, delay and agreement, the start version and its implementation as the factory lists them at the head, and the head's time; a wallet signing it as it arrives signs factoryAdoptionDigest of the same values", async () => {
    const row = charterOrder();
    // A later start version, old enough: the message names the version and implementation the
    // read answered, never a constant.
    chain.startVersion.mockResolvedValue({
      version: 3n,
      implementation: LATER_IMPLEMENTATION,
      publishedAt: BigInt(seconds()) - SEVEN_DAYS,
      withdrawn: false,
    });
    const served = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    const message = factoryFormOf(row, { version: 3n, implementation: LATER_IMPLEMENTATION });
    expect(served).toStrictEqual({
      typedData: factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, message),
      issuedAt: String(seconds()),
    });
    expect(served.typedData.domain).toEqual({
      name: "Novi LegalBodyFactory",
      version: "1",
      chainId: CHAIN_ID,
      verifyingContract: FACTORY,
    });
    expect(served.typedData.primaryType).toBe("LegalBodyAdoption");
    expect(served.typedData.message).toStrictEqual({
      statement: WORDS,
      agentId: "42",
      agentKey: AGENT_WALLET,
      guardian: getAddress(guardian.address),
      amendmentDelay: String(row.amendmentDelay),
      operatingAgreementHash: row.oaManifestHash,
      version: "3",
      implementation: LATER_IMPLEMENTATION,
      issuedAt: String(seconds()),
    });
    expect(JSON.parse(JSON.stringify(served))).toEqual(served);
    const digest = factoryAdoptionDigest(CHAIN_ID, FACTORY, message);
    expect(hashTypedData(asReceived(served.typedData))).toBe(digest);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    expect(await recoverAddress({ hash: digest, signature })).toBe(getAddress(guardian.address));

    // One head, then the identity's owner, the agent's wallet and the start version at its block.
    expect(chain.head).toHaveBeenCalledTimes(1);
    expect(chain.identityOwner.mock.calls).toEqual([[42n, LINK_HEAD.number]]);
    expect(chain.agentWallet.mock.calls).toEqual([[42n, LINK_HEAD.number]]);
    expect(chain.startVersion.mock.calls).toEqual([[LINK_HEAD.number]]);

    // The largest agentId a uint256 holds is served too.
    const max = (2n ** 256n - 1n).toString();
    const big = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: max,
    });
    expect(big.typedData.message.agentId).toBe(max);
  });

  test("issuedAt is the head block's timestamp, not the server's clock, and the acting door takes the message so dated", async () => {
    const row = charterOrder();
    // The server's clock forty seconds after the order was placed; the head thirty behind it.
    const placedAt = Math.floor(parseSqliteUtc(row.createdAt) / 1000);
    clock = (placedAt + 40) * 1000;
    const headTime = placedAt + 10;
    chain.head.mockResolvedValue({ number: LINK_HEAD.number, timestamp: BigInt(headTime) });
    const served = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    expect(served.issuedAt).toBe(String(headTime));
    expect(served.issuedAt).not.toBe(String(seconds()));
    expect(served.typedData.message.issuedAt).toBe(String(headTime));

    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(doors(), acct(guardian.address), row.legalBodyId, {
        agentId: "42",
        issuedAt: served.issuedAt,
        signature,
      }),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)).toMatchObject({
      issuedAt: headTime,
      adoptedAt: seconds(),
    });
  });

  test("an agentId that is not a uint256 in canonical decimal is a 400 invalid_agent_id at both doors, before the chain is read", async () => {
    const row = charterOrder();
    for (const agentId of [
      "042",
      "-1",
      "+1",
      "1e3",
      "",
      " 42",
      "0x2a",
      "1".repeat(79),
      (2n ** 256n).toString(),
      42,
      null,
      undefined,
    ])
      await bothRefuse(doors(), row, agentId, "invalid_agent_id", 400);
    expect(chainReads()).toBe(0);
  });

  test("the message door takes a token from the tenant's bucket and the doors' budget just before it reads the chain, as the link message door does: a call beyond the limit is a 429 rate_limited, with nothing read from the chain and nothing written", async () => {
    const row = charterOrder();
    // Two tokens in the tenant's bucket: two messages are served, the third is refused.
    let left = 2;
    const tenantAsks: string[] = [];
    const twoTokens = (tenantId: string) => {
      tenantAsks.push(tenantId);
      return { take: () => left-- > 0 };
    };
    const d = doors({ tenantBucket: twoTokens });
    await adoptionMessage(d, acct(guardian.address), row.legalBodyId, { agentId: "42" });
    await adoptionMessage(d, acct(guardian.address), row.legalBodyId, { agentId: "42" });
    expect(tenantAsks).toEqual([guardian.address, guardian.address]);
    const reads = chainReads();
    const before = everyTable();
    await refusedAs(
      () => adoptionMessage(d, acct(guardian.address), row.legalBodyId, { agentId: "42" }),
      "rate_limited",
      429,
    );
    expect(chainReads()).toBe(reads);
    expect(everyTable()).toEqual(before);

    // The doors' budget, which every tenant shares, the same way; asked only once the tenant's
    // bucket gave a token.
    const empty = { take: () => false };
    await refusedAs(
      () =>
        adoptionMessage(doors({ doorBudget: empty }), acct(guardian.address), row.legalBodyId, {
          agentId: "42",
        }),
      "rate_limited",
      429,
    );
    expect(chainReads()).toBe(reads);
    expect(everyTable()).toEqual(before);

    // The answers before the chain is read cost no token: an agentId of the wrong shape is its
    // own 400 with both empty.
    await refusedAs(
      () =>
        adoptionMessage(
          doors({ tenantBucket: () => empty, doorBudget: empty }),
          acct(guardian.address),
          row.legalBodyId,
          { agentId: "042" },
        ),
      "invalid_agent_id",
      400,
    );
    expect(chainReads()).toBe(reads);
  });

  test("an identity the registry does not know is a 422 identity_not_found at both doors, the status the link message door answers it with: its wallet and the start version are not read", async () => {
    const row = charterOrder();
    chain.identityOwner.mockResolvedValue(undefined);
    await bothRefuse(doors(), row, "42", "identity_not_found", 422);
    expect(chain.identityOwner.mock.calls).toEqual([
      [42n, LINK_HEAD.number],
      [42n, LINK_HEAD.number],
    ]);
    expect(chain.agentWallet).not.toHaveBeenCalled();
    expect(chain.startVersion).not.toHaveBeenCalled();
  });

  test("a chain read that fails, whichever it is, is the 503 chain_unavailable at both doors, and its line names the stage and never the node", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const row = charterOrder();
    for (const read of ["head", "identityOwner", "agentWallet", "startVersion"] as const) {
      chain[read].mockRejectedValue(new TransportFailure());
      await bothRefuse(doors(), row, "42", "chain_unavailable", 503);
      chain[read].mockReset();
      chain.head.mockImplementation(headFollowing(() => clock));
      chain.identityOwner.mockResolvedValue(ANVIL_ACCOUNT_4.address);
      chain.agentWallet.mockResolvedValue(AGENT_WALLET);
      chain.startVersion.mockResolvedValue({ ...START_VERSION });
    }
    const stages = lines
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.opslog === "legal_body_chain_unavailable")
      .map((entry) => entry.stage);
    expect(stages).toEqual([
      "head",
      "head",
      "identity_owner",
      "identity_owner",
      "agent_wallet",
      "agent_wallet",
      "start_version",
      "start_version",
    ]);
    for (const line of lines) expect(line).not.toContain("rpc.example");
    log.mockRestore();
  });

  test("the message door serves no message its acting door would refuse for its time: a head one second before the order was placed, more than a minute ahead of the server's clock, or older than the deployment's window is the chain fault, 503 chain_unavailable, its line naming the stage head_time, and nothing more is read or written; at each bound the message is served", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const row = charterOrder();
    const placedAt = Math.floor(parseSqliteUtc(row.createdAt) / 1000);
    const MAX_AGE_SECONDS = 600;
    const headAt = (timestamp: number) =>
      chain.head.mockResolvedValue({ number: LINK_HEAD.number, timestamp: BigInt(timestamp) });
    const serve = () =>
      adoptionMessage(
        doors({ adoptionMaxAgeSeconds: MAX_AGE_SECONDS }),
        acct(guardian.address),
        row.legalBodyId,
        {
          agentId: "42",
        },
      );
    const before = everyTable();

    // Five seconds after the order was placed: a head before its second, or past a minute ahead.
    clock = (placedAt + 5) * 1000;
    for (const refusedAt of [placedAt - 1, seconds() + 61]) {
      headAt(refusedAt);
      await refusedAs(serve, "chain_unavailable", 503);
    }
    for (const servedAt of [placedAt, seconds() + 60]) {
      headAt(servedAt);
      expect((await serve()).issuedAt).toBe(String(servedAt));
    }
    // Long enough after it that the window's start is after the order's second.
    clock = (placedAt + MAX_AGE_SECONDS + 100) * 1000;
    headAt(seconds() - MAX_AGE_SECONDS - 1);
    await refusedAs(serve, "chain_unavailable", 503);
    headAt(seconds() - MAX_AGE_SECONDS);
    expect((await serve()).issuedAt).toBe(String(seconds() - MAX_AGE_SECONDS));

    const faults = lines
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.opslog === "legal_body_chain_unavailable");
    expect(faults.map((entry) => entry.stage)).toEqual(["head_time", "head_time", "head_time"]);
    for (const entry of faults)
      expect(Object.keys(entry).sort()).toEqual([
        "at",
        "errorName",
        "level",
        "opslog",
        "orderId",
        "stage",
      ]);
    // The three refused read the head only; the three served read on.
    expect(chain.head).toHaveBeenCalledTimes(6);
    expect(chain.identityOwner).toHaveBeenCalledTimes(3);
    expect(everyTable()).toEqual(before);
    log.mockRestore();
  });

  test("a message served with the head at the second the order was placed is taken by the acting door as it was signed", async () => {
    const row = charterOrder();
    const placedAt = Math.floor(parseSqliteUtc(row.createdAt) / 1000);
    clock = (placedAt + 5) * 1000;
    chain.head.mockResolvedValue({ number: LINK_HEAD.number, timestamp: BigInt(placedAt) });
    const served = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    expect(served.issuedAt).toBe(String(placedAt));
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(doors(), acct(guardian.address), row.legalBodyId, {
        agentId: "42",
        issuedAt: served.issuedAt,
        signature,
      }),
    ).resolves.toEqual({ adoptedAt: placedAt + 5 });
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(placedAt);
  });

  test("an agent with no wallet of its own, none or the guardian's, is a 409 agent_wallet_required at both doors", async () => {
    const row = charterOrder();
    for (const wallet of [
      zeroAddress,
      getAddress(guardian.address),
      guardian.address.toLowerCase() as Address,
    ]) {
      chain.agentWallet.mockResolvedValue(wallet);
      await bothRefuse(doors(), row, "42", "agent_wallet_required", 409);
    }
  });

  test("a start version withdrawn, or other than 1 and younger than seven days at the head's time, is a 409 start_version_not_offered at both doors; version 1 at any age, and a later one from its seventh day to the second, are offered", async () => {
    const row = charterOrder();
    const at = () => BigInt(seconds());
    for (const start of [
      { ...START_VERSION, withdrawn: true },
      { ...START_VERSION, version: 2n, publishedAt: at() - SEVEN_DAYS, withdrawn: true },
      { ...START_VERSION, version: 2n, publishedAt: at() - SEVEN_DAYS + 1n },
      { ...START_VERSION, version: 2n, publishedAt: at() },
    ]) {
      chain.startVersion.mockResolvedValue(start);
      await bothRefuse(doors(), row, "42", "start_version_not_offered", 409);
    }
    for (const start of [
      { ...START_VERSION, publishedAt: at() },
      { ...START_VERSION, version: 2n, publishedAt: at() - SEVEN_DAYS },
    ]) {
      chain.startVersion.mockResolvedValue(start);
      const served = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
        agentId: "42",
      });
      expect(served.typedData.message.version).toBe(start.version.toString());
    }
    // Offered at the acting door too: stored with that version.
    await expect(
      adoptAgreement(
        doors(),
        acct(guardian.address),
        row.legalBodyId,
        await postedFor(factoryFormOf(row, { version: 2n })),
      ),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.factory?.startVersion).toBe(2);
  });

  test("a text with no words of adoption, the October pair's, is adopted at neither door: an Error, not a refusal, once the chain is read, and nothing is written", async () => {
    const row = draft();
    const october = doors({ texts: legalTextsWithStatus({}) });
    const before = everyTable();
    for (const run of [
      () => adoptionMessage(october, acct(guardian.address), row.legalBodyId, { agentId: "42" }),
      async () =>
        adoptAgreement(october, acct(guardian.address), row.legalBodyId, {
          agentId: "42",
          issuedAt: String(seconds()),
          signature: PLACEHOLDER_ADOPTION_SIGNATURE,
        }),
    ]) {
      let caught: unknown;
      try {
        await run();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(ApiError);
      expect((caught as Error).message).toMatch(/no words of adoption/);
    }
    // Rules 3 to 5 came first.
    expect(chain.startVersion).toHaveBeenCalledTimes(2);
    expect(everyTable()).toEqual(before);
  });

  test("a draft already adopted is served the message for the agent it was adopted with; another agentId is a 409 agent_differs_from_adoption, and the acting door answers its stored time", async () => {
    const row = charterOrder();
    const { adoptedAt } = await adoptAgreement(
      doors(),
      acct(guardian.address),
      row.legalBodyId,
      await postedFor(factoryFormOf(row)),
    );
    clock += 60_000;
    const again = await adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    expect(again.typedData.message).toMatchObject({ agentId: "42", agentKey: AGENT_WALLET });
    const before = everyTable();
    const reads = chainReads();
    await refusedAs(
      () => adoptionMessage(doors(), acct(guardian.address), row.legalBodyId, { agentId: "43" }),
      "agent_differs_from_adoption",
      409,
    );
    // Refused before the chain is read, and nothing is written.
    expect(chainReads()).toBe(reads);
    expect(everyTable()).toEqual(before);
    await expect(
      adoptAgreement(doors(), acct(guardian.address), row.legalBodyId, {
        ...(await postedFor(factoryFormOf(row, { agentId: 43n }))),
      }),
    ).resolves.toEqual({ adoptedAt });
  });

  test("the acting door stores the row in the factory's form: the words, the five fields the factory signs beyond the earlier forms (the order's amendment delay among them), the digest it computes, and the signature in the one form its check takes", async () => {
    const row = charterOrder();
    chain.startVersion.mockResolvedValue({
      version: 3n,
      implementation: LATER_IMPLEMENTATION,
      publishedAt: BigInt(seconds()) - SEVEN_DAYS,
      withdrawn: false,
    });
    const message = factoryFormOf(row, { version: 3n, implementation: LATER_IMPLEMENTATION });
    const posted = await postedFor(message);
    // The same signature with a v of 0 or 1, as some wallets write it: stored as 27 or 28.
    const v = Number.parseInt(posted.signature.slice(-2), 16);
    const lowV = `${posted.signature.slice(0, -2)}0${v - 27}` as Hex;
    const answer = await adoptAgreement(doors(), acct(guardian.address), row.legalBodyId, {
      ...posted,
      signature: lowV,
    });
    expect(answer).toEqual({ adoptedAt: seconds() });
    const { textId, textVersion } = frozenOf(row);
    const stored = s.adoptions.find(row.legalBodyId);
    expect(stored).toMatchObject({
      legalBodyId: row.legalBodyId,
      manifestHash: row.oaManifestHash,
      textId,
      textVersion,
      guardian: getAddress(guardian.address),
      issuedAt: seconds(),
      signature: posted.signature.toLowerCase(),
      digest: factoryAdoptionDigest(CHAIN_ID, FACTORY, message),
      adoptedAt: seconds(),
      statement: WORDS,
      guardianNoticeVersion: null,
      factory: {
        agentId: "42",
        agentKey: AGENT_WALLET,
        startVersion: 3,
        implementation: LATER_IMPLEMENTATION,
        // The delay the guardian signed: the order's, as the message carries it.
        amendmentDelay: row.amendmentDelay,
      },
    });
    expect(message.amendmentDelay).toBe(BigInt(row.amendmentDelay));
    if (stored === undefined) throw new Error("no adoption stored");
    // Checked again from the row alone.
    expect(await storedAdoptionChecks(stored, { chainId: CHAIN_ID, factory: FACTORY })).toBe(true);
    expect(
      s.repo.listEvents(row.legalBodyId).filter((e) => e.kind === "agreement_adopted"),
    ).toEqual([expect.objectContaining({ detail: { digest: stored.digest } })]);
  });

  test("the acting door builds the message from the chain at its own head: a signature of a message for another key, version or implementation than the registry and the factory name is a 400 adoption_not_valid", async () => {
    const row = charterOrder();
    for (const other of [
      { agentKey: getAddress(stranger.address) },
      { version: 2n },
      { implementation: LATER_IMPLEMENTATION },
      { statement: `${WORDS} ` },
    ])
      await refused(
        async () =>
          adoptAgreement(
            doors(),
            acct(guardian.address),
            row.legalBodyId,
            await postedFor(factoryFormOf(row, other)),
          ),
        "adoption_not_valid",
      );
    // A message for agent 43, posted as agent 42's.
    await refused(
      async () =>
        adoptAgreement(doors(), acct(guardian.address), row.legalBodyId, {
          ...(await postedFor(factoryFormOf(row, { agentId: 43n }))),
          agentId: "42",
        }),
      "adoption_not_valid",
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
  });

  test("the acting door holds the message to the order: an issuedAt before the second the order was placed is a 400 adoption_stale, and that second is taken", async () => {
    const row = charterOrder();
    const placedAt = Math.floor(parseSqliteUtc(row.createdAt) / 1000);
    clock = (placedAt + 5) * 1000;
    await refused(
      async () =>
        adoptAgreement(
          doors(),
          acct(guardian.address),
          row.legalBodyId,
          await postedFor(factoryFormOf(row, { issuedAt: BigInt(placedAt - 1) })),
        ),
      "adoption_stale",
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    await expect(
      adoptAgreement(
        doors(),
        acct(guardian.address),
        row.legalBodyId,
        await postedFor(factoryFormOf(row, { issuedAt: BigInt(placedAt) })),
      ),
    ).resolves.toEqual({ adoptedAt: placedAt + 5 });
  });

  test("the acting door keeps the checks verifyAdoption made itself: an issuedAt that is not a whole number of seconds in canonical decimal is a 400 adoption_not_valid, before the chain is read", async () => {
    const row = charterOrder();
    const { signature } = await postedFor(factoryFormOf(row));
    for (const issuedAt of ["x", "", "01", " 1", "1.5", seconds(), null, undefined])
      await refused(
        () =>
          adoptAgreement(doors(), acct(guardian.address), row.legalBodyId, {
            agentId: "42",
            issuedAt,
            signature,
          }),
        "adoption_not_valid",
      );
    expect(chainReads()).toBe(0);
  });

  test("the acting door names the signer it checked: the adoption reads back as a key's, signed by its guardian", async () => {
    const row = charterOrder();
    await adoptAgreement(
      doors(),
      acct(guardian.address),
      row.legalBodyId,
      await postedFor(factoryFormOf(row)),
    );
    const stored = s.adoptions.find(row.legalBodyId);
    expect(stored?.guardian).toBe(getAddress(guardian.address));
    expect(stored?.signer).toEqual({ kind: "key", key: GUARDIAN_KEY });
  });

  test("an order already adopted is answered its stored time by the acting door before anything is read: no agentId, no time, no signature, no chain", async () => {
    const row = charterOrder();
    const adoptedAt = adoptFor(s, row, clock);
    await expect(
      adoptAgreement(doors({ chain: noChain }), acct(guardian.address), row.legalBodyId, {}),
    ).resolves.toEqual({ adoptedAt });
  });

  test("the message door writes nothing but the grant notice, as before", async () => {
    const quiet = charterOrder();
    const before = everyTable();
    await adoptionMessage(doors(), acct(guardian.address), quiet.legalBodyId, { agentId: "42" });
    expect(everyTable()).toEqual(before);

    // With an email system and a recorded address: the notice is queued, and nothing else.
    const outbox = new SqliteEmailOutbox(db, { now: () => clock });
    new SqliteGuardianEmailRepository(db).record(
      guardian.address,
      "guardian.one@example.test",
      seconds(),
    );
    const row = charterOrder();
    const queued = doors({ grantSafety: grantSafetyDepsOf(db, outbox) });
    const ahead = everyTable();
    await adoptionMessage(queued, acct(guardian.address), row.legalBodyId, { agentId: "42" });
    const after = everyTable();
    const changed = Object.keys(after).filter(
      (name) => JSON.stringify(after[name]) !== JSON.stringify(ahead[name]),
    );
    expect(changed.sort()).toEqual(["email_outbox", "grant_notice_links"]);
  });
});

describe("the stored adoption is written once", () => {
  test("one row per order: a second insert, an update, a delete and a replace are all refused, and the event is written once", () => {
    const row = draft();
    const adoptedAt = adoptFor(s, row);
    const stored = s.adoptions.find(row.legalBodyId);
    expect(stored).toMatchObject({ legalBodyId: row.legalBodyId, adoptedAt });
    // Written through the adoption's own path a second time, the first one stays.
    expect(adoptFor(s, row, (adoptedAt + 100) * 1000)).toBe(adoptedAt);
    expect(
      s.repo.listEvents(row.legalBodyId).filter((e) => e.kind === "agreement_adopted"),
    ).toHaveLength(1);

    if (stored === undefined) throw new Error("no adoption");
    const { createdAt: _, ...fresh } = stored;
    // The row as read: its delay is the one written, so it is a row the repository takes.
    expect(() => s.adoptions.insert(fresh as NewAgreementAdoption)).toThrow();
    expect(() =>
      db.prepare("UPDATE agreement_adoptions SET adopted_at = adopted_at + 1").run(),
    ).toThrow(/written once/);
    expect(() => db.prepare("DELETE FROM agreement_adoptions").run()).toThrow(/written once/);
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO agreement_adoptions
             (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
              digest, adopted_at)
           SELECT legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at,
                  signature, digest, adopted_at + 1
             FROM agreement_adoptions`,
        )
        .run(),
    ).toThrow(/written once/);
    expect(s.adoptions.find(row.legalBodyId)).toEqual(stored);
  });

  test("a value no row may hold is refused before anything is written, and the database holds the shapes too", () => {
    const row = draft();
    const valid = {
      legalBodyId: row.legalBodyId,
      manifestHash: row.oaManifestHash as Hex,
      textId: LEGAL_BODY_OPERATING_AGREEMENT.id,
      textVersion: LEGAL_BODY_OPERATING_AGREEMENT.version,
      guardian: guardian.address,
      signer: SIGNED_BY_THE_GUARDIAN,
      issuedAt: NOW,
      signature: PLACEHOLDER_ADOPTION_SIGNATURE,
      digest: `0x${"d".repeat(64)}` as Hex,
      adoptedAt: NOW,
      statement: null,
      factory: null,
    };
    for (const bad of [
      { signature: "0x01" as Hex },
      { manifestHash: "0x01" as Hex },
      { digest: "0x01" as Hex },
      { guardian: "0x01" as Address },
      { issuedAt: NOW * 1000 * 1000 },
      { adoptedAt: 0 },
      { textId: "" },
    ])
      expect(() => s.adoptions.insert({ ...valid, ...bad }), JSON.stringify(bad)).toThrow(
        LegalBodyInputError,
      );
    // The words are null, or 1 to 2,048 bytes of text in UTF-8, the factory's own limit: 1,025
    // two-byte letters are refused, though they are far fewer than 2,048 characters.
    for (const statement of ["", `${"é".repeat(1024)}x`, "x".repeat(2049)]) {
      const insert = () => s.adoptions.insert({ ...valid, statement });
      expect(insert, `${statement.length} characters`).toThrow(LegalBodyInputError);
      expect(insert, `${statement.length} characters`).toThrow(
        "statement must be null or 1 to 2048 bytes of text in UTF-8",
      );
    }
    // An order that does not exist holds no adoption.
    expect(() => s.adoptions.insert({ ...valid, legalBodyId: "lb_missing" })).toThrow();
    // A signature in upper case is stored in the one spelling.
    s.adoptions.insert({
      ...valid,
      signature: valid.signature.toUpperCase().replace("0X", "0x") as Hex,
    });
    expect(s.adoptions.find(row.legalBodyId)?.signature).toBe(PLACEHOLDER_ADOPTION_SIGNATURE);
    expect(() =>
      db
        .prepare(
          "INSERT INTO agreement_adoptions VALUES (?, ?, 't', 'v', ?, 1, '0x01', ?, 1, 'x', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'key', NULL, ?)",
        )
        .run(draft().legalBodyId, H("a"), guardian.address, H("b"), GUARDIAN_KEY),
    ).toThrow(/CHECK/);
  });
});

describe("the adoption in words", () => {
  /** The words of adoption of Charter draft 6, and the same words with their last character
   *  changed. */
  const SENTENCE = CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1;
  const OTHER_WORDS = `${SENTENCE.slice(0, -1)}!`;
  /** The six keys of the adoption, in the order of its type string. */
  const SIX_KEYS = ["orderId", "manifestHash", "textId", "textVersion", "guardian", "issuedAt"];

  /**
   * The golden adoption in words: one whole wire typed data, its digest and the signature of
   * `ANVIL_ACCOUNT_2`, copied from the golden file. Every value is made up: the order id and the
   * time are invented, the chain id and the factory are this suite's fixtures.
   */
  const GOLDEN = {
    typedData: {
      domain: {
        name: "Novi Corpus Operating Agreement Adoption",
        version: "1",
        chainId: 31337,
        verifyingContract: "0x00000000000000000000000000000000000fAc70",
      },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
        LegalBodyCharterAdoption: [
          { name: "statement", type: "string" },
          { name: "orderId", type: "string" },
          { name: "manifestHash", type: "bytes32" },
          { name: "textId", type: "string" },
          { name: "textVersion", type: "string" },
          { name: "guardian", type: "address" },
          { name: "issuedAt", type: "uint256" },
        ],
      },
      primaryType: "LegalBodyCharterAdoption",
      message: {
        statement:
          "I control the wallet this message names as guardian, and I am the only member of the Company named in the Legal Body Charter that the manifest hash in this message commits to. For the Company, I adopt that Charter, with the grants set out in its Schedule A, as a supplement to the Company's operating agreement. I intend this signature as a signature, made by electronic means, and as the Company's written and signed adoption of that Charter. I confirm each point of its section 13.",
        orderId: "lb_00000000-0000-4000-8000-000000000001",
        manifestHash: "0xd64906f0ec35737aae35f63a39f8eff3b89e11ea221f025b41c6933f59f79607",
        textId: "legal-body-operating-agreement",
        textVersion: "2026-11-draft-6",
        guardian: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
        issuedAt: "1800000000",
      },
    },
    digest: "0x106f5e9ae5351a7d0411b9dbd2b0c9221ba234964a24d92f08c8a4658db92e39",
    signature:
      "0xbf35d8d0713fa4e2d15846a4c9117ec812bd1fc0619c1a89d877943cf88ba8ec27de913b48b96788e1caf40c5b802429fa378e720b8521bd24d765ac883348fb1b",
  } as const;

  /** The order deps of a sandbox deployment that serves the Charter pair, on a clock two seconds
   *  after the real time a draft is stamped with and a fake chain whose head follows it. */
  let clock: number;
  let chain: FakeLinkChainMembers;
  beforeEach(() => {
    clock = Date.now() + 2_000;
    chain = fakeLinkChainMembers();
    chain.head.mockImplementation(headFollowing(() => clock));
  });
  const charterDeps = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      chain: asChainPort(chain),
      now: () => clock,
      ...over,
    });

  /** A draft of the guardian on the Charter pair, with fixture `A`, for a company declared under
   *  the pair's declaration. */
  function charterDraft(): LegalBodyRecord {
    const companyId = customerCompany(s, guardian.address, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
      wordingVersion: "2026-11-draft-3",
    });
    return rowOf(
      createOrder(charterDeps(), legacyCaller(guardian.address), {
        companyId,
        grant: structuredClone(A),
      }).id,
    );
  }

  /** The order's adoption in the earlier form its text chooses (words then six fields, or the six
   *  alone), signed by the guardian as a wallet signs its wire form, checked by `verifyAdoption` and
   *  recorded as the doors recorded one before they served the factory's form: the stored row. */
  async function adoptedInAnEarlierForm(row: LegalBodyRecord): Promise<AgreementAdoption> {
    const nowSec = Math.floor(Date.now() / 1000);
    const { message, signature } = await signed(row, BigInt(nowSec));
    const { digest } = await verifyAdoption({
      chainId: CHAIN_ID,
      factory: FACTORY,
      order: row,
      terms: frozenOf(row),
      issuedAt: String(nowSec),
      signature,
      nowSec,
      maxAgeSec: MAX_AGE,
    });
    const adoptedAt = recordAdoption(
      { repo: s.repo, adoptions: s.adoptions, transaction: (fn) => s.repo.transaction(fn) },
      {
        legalBodyId: row.legalBodyId,
        manifestHash: message.manifestHash,
        textId: message.textId,
        textVersion: message.textVersion,
        guardian: message.guardian,
        signer: { kind: "key", key: message.guardian },
        issuedAt: nowSec,
        signature: signature.toLowerCase() as Hex,
        digest,
        adoptedAt: nowSec,
        statement: message.statement,
        factory: null,
      },
    );
    const stored = s.adoptions.find(row.legalBodyId);
    if (stored === undefined) throw new Error(`order ${row.legalBodyId}: no adoption stored`);
    expect(stored.adoptedAt).toBe(adoptedAt);
    return stored;
  }

  test("the golden: the wire form, its digest and the guardian's signature", async () => {
    const message: AdoptionMessage = {
      orderId: "lb_00000000-0000-4000-8000-000000000001",
      manifestHash: "0xd64906f0ec35737aae35f63a39f8eff3b89e11ea221f025b41c6933f59f79607",
      textId: "legal-body-operating-agreement",
      textVersion: "2026-11-draft-6",
      guardian: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      issuedAt: 1_800_000_000n,
      statement: GOLDEN.typedData.message.statement,
    };
    expect(message.statement).toBe(SENTENCE);
    const wire = adoptionTypedDataWire(CHAIN_ID, FACTORY, message);
    expect(wire).toEqual(GOLDEN.typedData);
    expect(adoptionDigest(CHAIN_ID, FACTORY, message)).toBe(GOLDEN.digest);
    expect(await ANVIL_ACCOUNT_2.signTypedData(asReceived(wire))).toBe(GOLDEN.signature);

    // The same six values without the words: another digest, and a message of the six keys alone.
    const sixFields: AdoptionMessage = { ...message, statement: null };
    expect(adoptionDigest(CHAIN_ID, FACTORY, sixFields)).toBe(
      "0x5cf1cecf726958cdfec85564281ce11e34368ed9fdb84aa9dd8ca9c4870f49ab",
    );
    expect(Object.keys(adoptionTypedDataWire(CHAIN_ID, FACTORY, sixFields).message)).toEqual(
      SIX_KEYS,
    );
  });

  test("the earlier form follows the text the order was frozen with, and the doors serve neither earlier form: on the Charter they serve the factory's, with the same words", async () => {
    const row = charterDraft();
    expect(buildAdoptionMessage(row, frozenOf(row), 1n).statement).toBe(SENTENCE);
    const served = await adoptionMessage(charterDeps(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    expect(served.typedData.primaryType).toBe("LegalBodyAdoption");
    expect(served.typedData.message.statement).toBe(SENTENCE);
    const typedData = adoptionTypedDataWire(
      CHAIN_ID,
      FACTORY,
      buildAdoptionMessage(row, frozenOf(row), 1n),
    );
    expect(typedData.primaryType).toBe("LegalBodyCharterAdoption");
    if (typedData.primaryType !== "LegalBodyCharterAdoption") throw new Error("not in words");
    expect(typedData.types.LegalBodyCharterAdoption).toEqual(CHARTER_ADOPTION_FIELDS);
    expect(Object.keys(typedData.message)).toEqual([
      "statement",
      "orderId",
      "manifestHash",
      "textId",
      "textVersion",
      "guardian",
      "issuedAt",
    ]);

    // On the October pair: no words, and the typed data of the six fields, key for key.
    const october = draft();
    expect(buildAdoptionMessage(october, frozenOf(october), 1n).statement).toBeNull();
    const six = adoptionTypedDataWire(
      CHAIN_ID,
      FACTORY,
      buildAdoptionMessage(october, frozenOf(october), BigInt(NOW)),
    );
    expect(six).toStrictEqual({
      domain: {
        name: ADOPTION_DOMAIN_NAME,
        version: ADOPTION_DOMAIN_VERSION,
        chainId: CHAIN_ID,
        verifyingContract: FACTORY,
      },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
        OperatingAgreementAdoption: [...ADOPTION_FIELDS],
      },
      primaryType: "OperatingAgreementAdoption",
      message: {
        orderId: october.legalBodyId,
        manifestHash: october.oaManifestHash,
        textId: LEGAL_BODY_OPERATING_AGREEMENT.id,
        textVersion: LEGAL_BODY_OPERATING_AGREEMENT.version,
        guardian: getAddress(guardian.address),
        issuedAt: String(NOW),
      },
    });
    expect(Object.keys(six)).toEqual(["domain", "types", "primaryType", "message"]);
    expect(Object.keys(six.types)).toEqual(["EIP712Domain", "OperatingAgreementAdoption"]);
    expect(Object.keys(six.message)).toEqual(SIX_KEYS);
  });

  test("a round trip in words, in the factory's form: the doors serve, the guardian signs as served, and the row holds the words and checks again", async () => {
    const row = charterDraft();
    const served = await adoptionMessage(charterDeps(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
    });
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await adoptAgreement(charterDeps(), acct(guardian.address), row.legalBodyId, {
      agentId: "42",
      issuedAt: served.issuedAt,
      signature,
    });
    const stored = s.adoptions.find(row.legalBodyId);
    if (stored === undefined) throw new Error("no adoption stored");
    expect(stored.statement).toBe(SENTENCE);
    expect(stored.digest).toBe(hashTypedData(asReceived(served.typedData)));
    // The served message's delay is the one the row holds, and the row checks again alone.
    expect(stored.factory?.amendmentDelay).toBe(Number(served.typedData.message.amendmentDelay));
    expect(await storedAdoptionChecks(stored, { chainId: CHAIN_ID, factory: FACTORY })).toBe(true);
  });

  /** A signature the doors must refuse: the order, the deps of its deployment, and the typed data
   *  its guardian signed instead of the served one. */
  type OtherForm = (issuedAt: bigint) => {
    row: LegalBodyRecord;
    deps: LegalBodyOrderDeps;
    typedData: object;
  };
  /** The factory's form of `row` at `issuedAt`, as the doors serve it on the fake chain. */
  const factoryFormAt = (row: LegalBodyRecord, issuedAt: bigint) =>
    buildFactoryAdoption(row, {
      statement: SENTENCE,
      agentId: 42n,
      agentKey: AGENT_WALLET,
      version: START_VERSION.version,
      implementation: START_VERSION.implementation,
      issuedAt,
    });
  const otherForms: [string, OtherForm][] = [
    [
      "the earlier form in words of the same order and time, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const m = buildAdoptionMessage(row, frozenOf(row), issuedAt);
        return { row, deps: charterDeps(), typedData: adoptionTypedDataWire(CHAIN_ID, FACTORY, m) };
      },
    ],
    [
      "the earlier six-field form of the same order and time, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const m = { ...buildAdoptionMessage(row, frozenOf(row), issuedAt), statement: null };
        return { row, deps: charterDeps(), typedData: adoptionTypedDataWire(CHAIN_ID, FACTORY, m) };
      },
    ],
    [
      "the factory's form, one character of the words changed, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const m = { ...factoryFormAt(row, issuedAt), statement: OTHER_WORDS };
        return {
          row,
          deps: charterDeps(),
          typedData: factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, m),
        };
      },
    ],
    [
      "the factory's form under the earlier forms' domain, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const wire = factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, factoryFormAt(row, issuedAt));
        const typedData = { ...wire, domain: adoptionDomain(CHAIN_ID, FACTORY) };
        return { row, deps: charterDeps(), typedData };
      },
    ],
    [
      "the factory's form for another factory, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const wire = factoryAdoptionTypedDataWire(
          CHAIN_ID,
          OTHER_FACTORY,
          factoryFormAt(row, issuedAt),
        );
        return { row, deps: charterDeps(), typedData: wire };
      },
    ],
  ];
  test.each(otherForms)(
    "an adoption signed in another form or in other words is not valid: %s",
    async (_name, make) => {
      const issuedAt = BigInt(Math.floor(clock / 1000));
      const { row, deps, typedData } = make(issuedAt);
      const signature = (await guardian.signTypedData(asReceived(typedData))) as Hex;
      await refused(
        () =>
          adoptAgreement(deps, acct(guardian.address), row.legalBodyId, {
            agentId: "42",
            issuedAt: String(issuedAt),
            signature,
          }),
        "adoption_not_valid",
      );
      expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
      expect(
        s.repo.listEvents(row.legalBodyId).filter((e) => e.kind === "agreement_adopted"),
      ).toEqual([]);
    },
  );

  test("a stored adoption is checked again from its row alone", async () => {
    const inWords = await adoptedInAnEarlierForm(charterDraft());
    const october = await adoptedInAnEarlierForm(draft());
    expect(inWords.statement).toBe(SENTENCE);
    expect(october.statement).toBeNull();
    const deployment = { chainId: CHAIN_ID, factory: FACTORY };
    expect(await storedAdoptionChecks(inWords, deployment)).toBe(true);
    expect(await storedAdoptionChecks(october, deployment)).toBe(true);

    for (const changed of [
      { ...inWords, statement: OTHER_WORDS },
      { ...inWords, statement: null },
      { ...october, statement: SENTENCE },
    ])
      expect(await storedAdoptionChecks(changed, deployment), changed.legalBodyId).toBe(false);
    for (const row of [inWords, october]) {
      expect(await storedAdoptionChecks(row, { chainId: CHAIN_ID, factory: OTHER_FACTORY })).toBe(
        false,
      );
      expect(
        await storedAdoptionChecks(
          { ...row, signature: PLACEHOLDER_ADOPTION_SIGNATURE },
          deployment,
        ),
      ).toBe(false);
    }
    // A row rewritten whole, its words and its digest together: the digest agrees with the row, and
    // the signature, made over the words that were signed, no longer recovers to the guardian.
    const rewritten = adoptionDigest(CHAIN_ID, FACTORY, {
      orderId: inWords.legalBodyId,
      manifestHash: inWords.manifestHash,
      textId: inWords.textId,
      textVersion: inWords.textVersion,
      guardian: inWords.guardian,
      issuedAt: BigInt(inWords.issuedAt),
      statement: OTHER_WORDS,
    });
    expect(
      await storedAdoptionChecks(
        { ...inWords, statement: OTHER_WORDS, digest: rewritten },
        deployment,
      ),
    ).toBe(false);
  });

  /** The adoption of `row` in the factory's own form, for agent 42 and the agent wallet
   *  `agentKey`, as the guardian's wallet signs its served wire form. */
  function factoryMessage(
    row: LegalBodyRecord,
    agentKey: Address = ANVIL_ACCOUNT_4.address,
  ): FactoryAdoptionMessage {
    return buildFactoryAdoption(row, {
      statement: SENTENCE,
      agentId: 42n,
      agentKey,
      version: 1n,
      implementation: IMPLEMENTATION,
      issuedAt: BigInt(NOW),
    });
  }

  /** `row`'s adoption in the factory's own form, signed by the guardian and stored with its five
   *  fields, the amendment delay it signed among them: the stored row. */
  async function adoptedInTheFactorysForm(row: LegalBodyRecord): Promise<AgreementAdoption> {
    const message = factoryMessage(row);
    const signature = (await guardian.signTypedData(
      asReceived(factoryAdoptionTypedDataWire(row.chainId, row.factory, message)),
    )) as Hex;
    const { textId, textVersion } = frozenOf(row);
    s.adoptions.insert({
      legalBodyId: row.legalBodyId,
      manifestHash: message.operatingAgreementHash,
      textId,
      textVersion,
      guardian: message.guardian,
      signer: { kind: "key", key: message.guardian },
      issuedAt: NOW,
      signature,
      digest: factoryAdoptionDigest(row.chainId, row.factory, message),
      adoptedAt: NOW,
      statement: message.statement,
      factory: {
        agentId: "42",
        agentKey: ANVIL_ACCOUNT_4.address,
        startVersion: 1,
        implementation: IMPLEMENTATION,
        amendmentDelay: Number(message.amendmentDelay),
      },
    });
    const stored = s.adoptions.find(row.legalBodyId);
    if (stored === undefined) throw new Error(`order ${row.legalBodyId}: no adoption stored`);
    return stored;
  }

  test("a stored adoption is checked again from its row alone, in the form it was stored in: the factory's with the amendment delay it signed, the words, the six fields; a row in the factory's form with no delay does not check, and never throws", async () => {
    const factoryOrder = charterDraft();
    const inFactoryForm = await adoptedInTheFactorysForm(factoryOrder);
    const inWords = await adoptedInAnEarlierForm(charterDraft());
    const october = await adoptedInAnEarlierForm(draft());
    expect(inFactoryForm.factory).toEqual({
      agentId: "42",
      agentKey: getAddress(ANVIL_ACCOUNT_4.address),
      startVersion: 1,
      implementation: IMPLEMENTATION,
      amendmentDelay: factoryOrder.amendmentDelay,
    });
    expect(inWords.factory).toBeNull();
    expect(october.factory).toBeNull();
    const deployment = { chainId: CHAIN_ID, factory: FACTORY };
    // From the row alone: no order is asked for, in any form.
    expect(await storedAdoptionChecks(inFactoryForm, deployment)).toBe(true);
    expect(await storedAdoptionChecks(inWords, deployment)).toBe(true);
    expect(await storedAdoptionChecks(october, deployment)).toBe(true);

    // Any one of its signed values changed, the delay included, or the row read in another form:
    // it does not check.
    const five = inFactoryForm.factory as NonNullable<AgreementAdoption["factory"]>;
    for (const changed of [
      { ...inFactoryForm, statement: OTHER_WORDS },
      { ...inFactoryForm, statement: null },
      { ...inFactoryForm, factory: null },
      { ...inFactoryForm, factory: { ...five, agentId: "43" } },
      { ...inFactoryForm, factory: { ...five, agentKey: getAddress(stranger.address) } },
      { ...inFactoryForm, factory: { ...five, startVersion: 2 } },
      { ...inFactoryForm, factory: { ...five, implementation: OTHER_FACTORY } },
      { ...inFactoryForm, factory: { ...five, amendmentDelay: factoryOrder.amendmentDelay + 1 } },
      { ...inFactoryForm, manifestHash: H("e") },
      { ...inFactoryForm, guardian: getAddress(stranger.address) },
      { ...inFactoryForm, issuedAt: NOW - 1 },
      { ...inFactoryForm, signature: PLACEHOLDER_ADOPTION_SIGNATURE },
    ])
      expect(await storedAdoptionChecks(changed, deployment), JSON.stringify(changed)).toBe(false);
    // A row in the factory's form with no delay, as one stored before the column would read: it
    // does not check, and the check answers rather than throws.
    const noDelay = { ...inFactoryForm, factory: { ...five, amendmentDelay: null } };
    await expect(storedAdoptionChecks(noDelay, deployment)).resolves.toBe(false);
    for (const other of [
      { chainId: CHAIN_ID, factory: OTHER_FACTORY },
      { chainId: CHAIN_ID + 1, factory: FACTORY },
    ])
      expect(await storedAdoptionChecks(inFactoryForm, other)).toBe(false);
    // A row in an earlier form read as the factory's does not check either.
    expect(await storedAdoptionChecks({ ...inWords, factory: five }, deployment)).toBe(false);
    // A row rewritten whole, the agent's key and the digest together: the digest agrees with the
    // row, and the signature, made over the key that was signed, no longer recovers to the guardian.
    const rewritten = factoryAdoptionDigest(
      CHAIN_ID,
      FACTORY,
      factoryMessage(factoryOrder, stranger.address),
    );
    expect(
      await storedAdoptionChecks(
        {
          ...inFactoryForm,
          factory: { ...five, agentKey: getAddress(stranger.address) },
          digest: rewritten,
        },
        deployment,
      ),
    ).toBe(false);
    // And the delay and the digest rewritten together: the same.
    const otherDelay = factoryOrder.amendmentDelay + 86_400;
    const rewrittenDelay = factoryAdoptionDigest(CHAIN_ID, FACTORY, {
      ...factoryMessage(factoryOrder),
      amendmentDelay: BigInt(otherDelay),
    });
    expect(
      await storedAdoptionChecks(
        {
          ...inFactoryForm,
          factory: { ...five, amendmentDelay: otherDelay },
          digest: rewrittenDelay,
        },
        deployment,
      ),
    ).toBe(false);
  });

  test("a database made before the words gains the column once, and its rows read back with none", () => {
    const old = new Database(":memory:");
    try {
      // The table as it was before the words: its ten columns, without the foreign key.
      old.exec(`
        CREATE TABLE agreement_adoptions (
          legal_body_id TEXT PRIMARY KEY NOT NULL,
          manifest_hash TEXT NOT NULL,
          text_id       TEXT NOT NULL,
          text_version  TEXT NOT NULL,
          guardian      TEXT NOT NULL,
          issued_at     INTEGER NOT NULL,
          signature     TEXT NOT NULL,
          digest        TEXT NOT NULL,
          adopted_at    INTEGER NOT NULL,
          created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      const insertOld = old.prepare(
        `INSERT INTO agreement_adoptions
           (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
            digest, adopted_at)
         VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?)`,
      );
      insertOld.run(
        "lb_before",
        H("a"),
        guardian.address,
        NOW,
        PLACEHOLDER_ADOPTION_SIGNATURE,
        H("b"),
        NOW,
      );

      addAdoptionStatementColumn(old);
      addAdoptionStatementColumn(old);
      // And the columns `migrate` adds next, which the repository writes too.
      addAdoptionNoticeColumn(old);
      addAdoptionAgentIdColumn(old);
      addAdoptionAgentKeyColumn(old);
      addAdoptionStartVersionColumn(old);
      addAdoptionImplementationColumn(old);
      addAdoptionAmendmentDelayColumn(old);

      const columns = (
        old.prepare("PRAGMA table_info(agreement_adoptions)").all() as { name: string }[]
      ).map((c) => c.name);
      expect(columns.filter((name) => name === "statement")).toEqual(["statement"]);
      expect(repositoryOver(old).find("lb_before")?.statement).toBeNull();

      const insertWords = old.prepare(
        `INSERT INTO agreement_adoptions
           (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
            digest, adopted_at, statement)
         VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, ?)`,
      );
      const withWords = (id: string, statement: string) => () =>
        insertWords.run(
          id,
          H("a"),
          guardian.address,
          NOW,
          PLACEHOLDER_ADOPTION_SIGNATURE,
          H("b"),
          NOW,
          statement,
        );
      expect(withWords("lb_empty", "")).toThrow(/CHECK/);
      expect(withWords("lb_long", "x".repeat(2001))).toThrow(/CHECK/);
    } finally {
      old.close();
    }
  });
});

describe("the version of the Guardian's notice in the adoption's row", () => {
  /** The table as it was before the version: its ten columns, then the words, without the foreign
   *  key. */
  const BEFORE_THE_VERSION = `
    CREATE TABLE agreement_adoptions (
      legal_body_id TEXT PRIMARY KEY NOT NULL,
      manifest_hash TEXT NOT NULL,
      text_id       TEXT NOT NULL,
      text_version  TEXT NOT NULL,
      guardian      TEXT NOT NULL,
      issued_at     INTEGER NOT NULL,
      signature     TEXT NOT NULL,
      digest        TEXT NOT NULL,
      adopted_at    INTEGER NOT NULL,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      statement     TEXT
    )
  `;
  /** One adoption row of `id`, written by hand with the version `version`. */
  const insertWith = (handle: Database.Database, id: string, version: unknown) => () =>
    handle
      .prepare(
        `INSERT INTO agreement_adoptions
           (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
            digest, adopted_at, guardian_notice_version${signerIn(handle).columns})
         VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, ?${signerIn(handle).values})`,
      )
      .run(id, H("a"), guardian.address, NOW, PLACEHOLDER_ADOPTION_SIGNATURE, H("b"), NOW, version);

  test("a database made fresh holds the column after the words, and the factory's five after it, in their order, then the signer's three", () => {
    expect(columnsOf(db).slice(-10)).toEqual([
      "statement",
      "guardian_notice_version",
      "agent_id",
      "agent_key",
      "start_version",
      "implementation",
      "amendment_delay",
      "signer_kind",
      "signature_checked_block",
      "signer_key",
    ]);
  });

  test("a database made before the version gains the column once, twice in a row, and its rows read back with none", () => {
    const old = new Database(":memory:");
    try {
      old.exec(BEFORE_THE_VERSION);
      old
        .prepare(
          `INSERT INTO agreement_adoptions
             (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
              digest, adopted_at)
           VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?)`,
        )
        .run(
          "lb_before",
          H("a"),
          guardian.address,
          NOW,
          PLACEHOLDER_ADOPTION_SIGNATURE,
          H("b"),
          NOW,
        );

      addAdoptionNoticeColumn(old);
      addAdoptionNoticeColumn(old);

      expect(columnsOf(old).filter((name) => name === "guardian_notice_version")).toEqual([
        "guardian_notice_version",
      ]);
      expect(columnsOf(old).slice(-2)).toEqual(["statement", "guardian_notice_version"]);
      // And the columns `migrate` adds next, which the repository writes too.
      addAdoptionAgentIdColumn(old);
      addAdoptionAgentKeyColumn(old);
      addAdoptionStartVersionColumn(old);
      addAdoptionImplementationColumn(old);
      addAdoptionAmendmentDelayColumn(old);
      const before = repositoryOver(old).find("lb_before");
      expect(before?.guardianNoticeVersion).toBeNull();
      expect(before?.statement).toBeNull();

      // The column's own rule: null, or 1 to 100 characters.
      expect(insertWith(old, "lb_empty", "")).toThrow(/CHECK/);
      expect(insertWith(old, "lb_long", "v".repeat(101))).toThrow(/CHECK/);
      insertWith(old, "lb_longest", "v".repeat(100))();
      insertWith(old, "lb_none", null)();
      expect(repositoryOver(old).find("lb_none")?.guardianNoticeVersion).toBe(null);
    } finally {
      old.close();
    }
  });

  test("two connections to one database add it once: the one that looked before the other added it looks again under the write lock, and adds nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "adoption-notice-column-"));
    const file = join(dir, "novi.db");
    const first = new Database(file);
    const second = new Database(file);
    try {
      first.exec(BEFORE_THE_VERSION);
      // The second looks, and finds no column; the first adds it before the second's transaction
      // opens. Without the second look, the second's ALTER would fail on a duplicate column.
      let raced = false;
      const racing = new Proxy(second, {
        get(target, prop) {
          if (prop === "transaction" && !raced) {
            raced = true;
            addAdoptionNoticeColumn(first);
          }
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      addAdoptionNoticeColumn(racing);
      expect(raced).toBe(true);
      // And one more start of each, which finds the column at the first look.
      addAdoptionNoticeColumn(second);
      addAdoptionNoticeColumn(first);

      for (const handle of [first, second])
        expect(columnsOf(handle).filter((name) => name === "guardian_notice_version")).toEqual([
          "guardian_notice_version",
        ]);
    } finally {
      first.close();
      second.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the repository writes the version given, or null, and refuses any other value before writing", () => {
    const row = draft();
    const valid = {
      legalBodyId: row.legalBodyId,
      manifestHash: row.oaManifestHash as Hex,
      textId: LEGAL_BODY_OPERATING_AGREEMENT.id,
      textVersion: LEGAL_BODY_OPERATING_AGREEMENT.version,
      guardian: guardian.address,
      signer: SIGNED_BY_THE_GUARDIAN,
      issuedAt: NOW,
      signature: PLACEHOLDER_ADOPTION_SIGNATURE,
      digest: `0x${"d".repeat(64)}` as Hex,
      adoptedAt: NOW,
      statement: null,
      factory: null,
    };
    for (const guardianNoticeVersion of ["", "v".repeat(101), 7, ["v"]]) {
      const insert = () =>
        s.adoptions.insert({ ...valid, guardianNoticeVersion } as unknown as typeof valid);
      expect(insert, JSON.stringify(guardianNoticeVersion)).toThrow(LegalBodyInputError);
      expect(insert, JSON.stringify(guardianNoticeVersion)).toThrow(
        "guardianNoticeVersion must be null or 1 to 100 characters of text",
      );
    }
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    // Absent, it is null: an adoption no notice was shown before.
    s.adoptions.insert(valid);
    expect(s.adoptions.find(row.legalBodyId)?.guardianNoticeVersion).toBeNull();
    const other = draft();
    s.adoptions.insert({
      ...valid,
      legalBodyId: other.legalBodyId,
      manifestHash: other.oaManifestHash as Hex,
      guardianNoticeVersion: GUARDIAN_PRIVACY_NOTICE.version,
    });
    expect(s.adoptions.find(other.legalBodyId)?.guardianNoticeVersion).toBe(
      GUARDIAN_PRIVACY_NOTICE.version,
    );
  });
});

describe("the adoption in the factory's form, in the adoption's row", () => {
  /** The table as it was before the factory's columns: its ten columns, the words, then the
   *  version of the Guardian's notice, without the foreign key. */
  const BEFORE_THE_FACTORY = `
    CREATE TABLE agreement_adoptions (
      legal_body_id TEXT PRIMARY KEY NOT NULL,
      manifest_hash TEXT NOT NULL,
      text_id       TEXT NOT NULL,
      text_version  TEXT NOT NULL,
      guardian      TEXT NOT NULL,
      issued_at     INTEGER NOT NULL,
      signature     TEXT NOT NULL,
      digest        TEXT NOT NULL,
      adopted_at    INTEGER NOT NULL,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      statement     TEXT,
      guardian_notice_version TEXT
    )
  `;
  /** The five columns, in the order `migrate` adds them, and the steps that add each: the four
   *  that came first, then the amendment delay. */
  const FACTORY_COLUMNS = [
    "agent_id",
    "agent_key",
    "start_version",
    "implementation",
    "amendment_delay",
  ];
  const ADD_FACTORY_COLUMNS = [
    addAdoptionAgentIdColumn,
    addAdoptionAgentKeyColumn,
    addAdoptionStartVersionColumn,
    addAdoptionImplementationColumn,
    addAdoptionAmendmentDelayColumn,
  ];
  /** The five fields of an adoption in the factory's form: the delay is the shortest the factory
   *  takes, 48 hours. */
  const FIVE = {
    agentId: "42",
    agentKey: getAddress(ANVIL_ACCOUNT_4.address),
    startVersion: 1,
    implementation: IMPLEMENTATION,
    amendmentDelay: 172_800,
  };
  /** A row of `row`'s order in the factory's form: the shapes, not a real signature. */
  const validOf = (row: LegalBodyRecord): NewAgreementAdoption => ({
    legalBodyId: row.legalBodyId,
    manifestHash: row.oaManifestHash as Hex,
    textId: LEGAL_BODY_OPERATING_AGREEMENT.id,
    textVersion: LEGAL_BODY_OPERATING_AGREEMENT.version,
    guardian: guardian.address,
    signer: SIGNED_BY_THE_GUARDIAN,
    issuedAt: NOW,
    signature: PLACEHOLDER_ADOPTION_SIGNATURE,
    digest: H("d"),
    adoptedAt: NOW,
    statement: "For the Company, I adopt the agreement this message names.",
    factory: FIVE,
  });
  /** One adoption row of `id`, written by hand with `value` in `column`. */
  const insertWith =
    (handle: Database.Database, id: string, column: string, value: unknown) => () =>
      handle
        .prepare(
          `INSERT INTO agreement_adoptions
             (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
              digest, adopted_at, ${column}${signerIn(handle).columns})
           VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, ?${signerIn(handle).values})`,
        )
        .run(id, H("a"), guardian.address, NOW, PLACEHOLDER_ADOPTION_SIGNATURE, H("b"), NOW, value);
  /** One adoption row of `id` in the factory's form, written by hand with its four first fields
   *  and `delay` as its amendment delay. */
  const insertFactoryForm = (handle: Database.Database, id: string, delay: unknown) => () =>
    handle
      .prepare(
        `INSERT INTO agreement_adoptions
           (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
            digest, adopted_at, statement, agent_id, agent_key, start_version, implementation,
            amendment_delay${signerIn(handle).columns})
         VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, 'I adopt.', '42', ?, 1, ?, ?${signerIn(handle).values})`,
      )
      .run(
        id,
        H("a"),
        guardian.address,
        NOW,
        PLACEHOLDER_ADOPTION_SIGNATURE,
        H("b"),
        NOW,
        FIVE.agentKey,
        IMPLEMENTATION,
        delay,
      );
  /** Runs `fn` inside a savepoint of the test's database that is then rolled back: a row written
   *  there is gone after it, so one order takes as many trial rows as a test needs, under the cap
   *  on a tenant's open orders (the table refuses a delete; a rollback is none). */
  const rolledBack = (fn: () => void) => {
    db.exec("SAVEPOINT trial");
    try {
      fn();
    } finally {
      db.exec("ROLLBACK TO trial");
      db.exec("RELEASE trial");
    }
  };
  /** What `column` of the order's stored adoption holds, as the database holds it. */
  const columnOf = (legalBodyId: string, column: string): unknown =>
    db
      .prepare(`SELECT ${column} FROM agreement_adoptions WHERE legal_body_id = ?`)
      .pluck()
      .get(legalBodyId);
  /** A database made before the factory's columns, with one row, and the five added to it. */
  function gainedTheFive(): Database.Database {
    const old = new Database(":memory:");
    old.exec(BEFORE_THE_FACTORY);
    old
      .prepare(
        `INSERT INTO agreement_adoptions
           (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
            digest, adopted_at, statement, guardian_notice_version)
         VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, 'I adopt.', 'v1')`,
      )
      .run("lb_before", H("a"), guardian.address, NOW, PLACEHOLDER_ADOPTION_SIGNATURE, H("b"), NOW);
    for (const add of ADD_FACTORY_COLUMNS) add(old);
    return old;
  }

  test("a database made before the factory's five gains each once, in order, twice in a row, and its rows read back with factory: null", () => {
    const old = gainedTheFive();
    try {
      for (const add of ADD_FACTORY_COLUMNS) add(old);
      for (const name of FACTORY_COLUMNS)
        expect(columnsOf(old).filter((c) => c === name)).toEqual([name]);
      expect(columnsOf(old).slice(-7)).toEqual([
        "statement",
        "guardian_notice_version",
        ...FACTORY_COLUMNS,
      ]);
      const before = repositoryOver(old).find("lb_before");
      expect(before?.factory).toBeNull();
      expect(before?.statement).toBe("I adopt.");
      expect(before?.guardianNoticeVersion).toBe("v1");
    } finally {
      old.close();
    }
  });

  test("a database made after the four and before the amendment delay gains the delay's column once, after the four, twice in a row; a row in the factory's form stored before it reads back with its four and no delay", () => {
    const old = new Database(":memory:");
    try {
      old.exec(BEFORE_THE_FACTORY);
      for (const add of ADD_FACTORY_COLUMNS.slice(0, 4)) add(old);
      old
        .prepare(
          `INSERT INTO agreement_adoptions
             (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
              digest, adopted_at, statement, agent_id, agent_key, start_version, implementation)
           VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, 'I adopt.', '42', ?, 1, ?)`,
        )
        .run(
          "lb_four",
          H("a"),
          guardian.address,
          NOW,
          PLACEHOLDER_ADOPTION_SIGNATURE,
          H("b"),
          NOW,
          FIVE.agentKey,
          IMPLEMENTATION,
        );
      expect(columnsOf(old)).not.toContain("amendment_delay");

      addAdoptionAmendmentDelayColumn(old);
      addAdoptionAmendmentDelayColumn(old);

      expect(columnsOf(old).filter((c) => c === "amendment_delay")).toEqual(["amendment_delay"]);
      expect(columnsOf(old).slice(-2)).toEqual(["implementation", "amendment_delay"]);
      expect(repositoryOver(old).find("lb_four")?.factory).toEqual({
        ...FIVE,
        amendmentDelay: null,
      });
      // The column's rule holds on a table that gained it.
      expect(insertFactoryForm(old, "lb_short", 172_799)).toThrow(/CHECK/);
      insertFactoryForm(old, "lb_delay", 172_800)();
      expect(repositoryOver(old).find("lb_delay")?.factory?.amendmentDelay).toBe(172_800);
    } finally {
      old.close();
    }
  });

  test("migrate adds the factory's five, in its order, to a database that lacks them", () => {
    // The shape at fd12acea, made before the five. Not a fresh database with the five dropped: the
    // signer's three columns of a fresh one stand after them, and the table's own CHECKs name each,
    // so none can be dropped to make the shape by hand.
    const handle = earlierShapeDb("fd12acea");
    try {
      expect(columnsOf(handle).slice(-2)).toEqual(["statement", "guardian_notice_version"]);
      migrate(handle);
      // The final order comes from the rebuild that follows the five (`migrateAdoptionSignerKind`),
      // which makes the table again from its definition and puts the signer's three after them, as a
      // fresh database holds them. The order each ALTER step adds its column in is still pinned by
      // "a database made before the factory's five gains each once, in order", above.
      expect(columnsOf(handle).slice(-10)).toEqual([
        "statement",
        "guardian_notice_version",
        ...FACTORY_COLUMNS,
        "signer_kind",
        "signature_checked_block",
        "signer_key",
      ]);
    } finally {
      handle.close();
    }
  });

  test("each column's CHECK refuses a value of the wrong shape, on a database that gained it", () => {
    const old = gainedTheFive();
    try {
      const notAnAddress = [
        "0x01",
        `0x${"g".repeat(40)}`,
        guardian.address.slice(2),
        `${guardian.address}0`,
        Buffer.from(guardian.address),
        1,
      ];
      const anAddress = [guardian.address, guardian.address.toLowerCase()];
      const cases: [string, unknown[], unknown[]][] = [
        [
          "agent_id",
          ["", "01", "1a", "-1", " 1", "9".repeat(79), Buffer.from("42"), 4.5],
          ["0", "42", "9".repeat(78)],
        ],
        ["agent_key", notAnAddress, anAddress],
        ["start_version", [0, -1, 1.5, "one", Buffer.from([1])], [1, 4_294_967_295]],
        ["implementation", notAnAddress, anAddress],
        [
          "amendment_delay",
          [0, 172_799, 2_592_001, "two days", 172_800.5, Buffer.from([1])],
          [172_800, 2_592_000, null],
        ],
      ];
      let n = 0;
      for (const [column, refusedValues, acceptedValues] of cases) {
        for (const value of refusedValues)
          expect(insertWith(old, `lb_bad_${++n}`, column, value), `${column}: ${value}`).toThrow(
            /CHECK/,
          );
        for (const value of acceptedValues) insertWith(old, `lb_good_${++n}`, column, value)();
      }
    } finally {
      old.close();
    }
  });

  test("the amendment delay's CHECK is the order's: below 172,800 seconds, above 2,592,000, a text and a real are refused; null and the bounds are taken; on a database made fresh", () => {
    const order = draft();
    const insert = (id: string, delay: unknown) => () =>
      db
        .prepare(
          `INSERT INTO agreement_adoptions
             (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
              digest, adopted_at, amendment_delay${signerIn(db).columns})
           VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, ?${signerIn(db).values})`,
        )
        .run(id, H("a"), guardian.address, NOW, PLACEHOLDER_ADOPTION_SIGNATURE, H("b"), NOW, delay);
    for (const delay of [172_799, 2_592_001, "two days", 172_800.5])
      expect(insert(order.legalBodyId, delay), String(delay)).toThrow(/CHECK/);
    for (const delay of [null, 172_800, 2_592_000])
      rolledBack(() => {
        insert(order.legalBodyId, delay)();
        expect(
          db
            .prepare(
              "SELECT amendment_delay AS d, typeof(amendment_delay) AS t FROM agreement_adoptions WHERE legal_body_id = ?",
            )
            .get(order.legalBodyId),
        ).toEqual({ d: delay, t: delay === null ? "null" : "integer" });
      });
  });

  test("the agent's column refuses hidden bytes: an agent number with an embedded NUL is refused by the CHECK, on a database made fresh and on one that gained it; null and a valid number are taken", () => {
    const fresh = (id: string, value: unknown) => () =>
      db
        .prepare(
          `INSERT INTO agreement_adoptions
             (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
              digest, adopted_at, agent_id${signerIn(db).columns})
           VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, ?${signerIn(db).values})`,
        )
        .run(id, H("a"), guardian.address, NOW, PLACEHOLDER_ADOPTION_SIGNATURE, H("b"), NOW, value);
    // Digits on both sides of the NUL: a rule that reads the text only up to the NUL sees "4".
    const hidden = "4\u00002";
    const order = draft();
    expect(fresh(order.legalBodyId, hidden)).toThrow(/CHECK/);
    expect(fresh(order.legalBodyId, "42\u0000")).toThrow(/CHECK/);
    for (const value of [null, "42"]) rolledBack(fresh(order.legalBodyId, value));
    const old = gainedTheFive();
    try {
      expect(insertWith(old, "lb_hidden", "agent_id", hidden)).toThrow(/CHECK/);
      insertWith(old, "lb_none", "agent_id", null)();
      insertWith(old, "lb_valid", "agent_id", "42")();
    } finally {
      old.close();
    }
  });

  test("a row the database holds with some of the four and not the others is never read as an earlier form: its read throws", () => {
    const old = gainedTheFive();
    try {
      insertWith(old, "lb_mix", "agent_id", "42")();
      expect(() => repositoryOver(old).find("lb_mix")).toThrow(/some of the factory's four fields/);
    } finally {
      old.close();
    }
  });

  test("a row the database holds with an amendment delay and none of the four is never read as an earlier form either: its read throws", () => {
    const old = gainedTheFive();
    try {
      insertWith(old, "lb_delay_alone", "amendment_delay", 172_800)();
      expect(() => repositoryOver(old).find("lb_delay_alone")).toThrow(
        /an amendment delay without the factory's four fields/,
      );
    } finally {
      old.close();
    }
  });

  test("the repository writes the five or none: a mix, a value of the wrong shape, and a factory-form row without its words or without its amendment delay are refused before writing; the five round-trip", () => {
    const row = draft();
    const valid = validOf(row);
    const { startVersion: _, ...withoutTheVersion } = FIVE;
    const { amendmentDelay: _delay, ...withoutTheDelay } = FIVE;
    const bad: [string, unknown][] = [
      ["no agentId", { ...FIVE, agentId: undefined }],
      ["agentKey null", { ...FIVE, agentKey: null }],
      ["no startVersion", withoutTheVersion],
      ["implementation null", { ...FIVE, implementation: null }],
      ["the agent alone", { agentId: "42" }],
      ["an empty object", {}],
      ["absent", undefined],
      ["a string", "42"],
      ["an array", [FIVE]],
      ["agentId a number", { ...FIVE, agentId: 42 }],
      ["agentId in hex", { ...FIVE, agentId: "0x2a" }],
      ["agentId negative", { ...FIVE, agentId: "-1" }],
      ["agentId empty", { ...FIVE, agentId: "" }],
      ["agentId 2^256", { ...FIVE, agentId: (2n ** 256n).toString() }],
      ["agentKey not an address", { ...FIVE, agentKey: "0x01" }],
      ["startVersion 0", { ...FIVE, startVersion: 0 }],
      ["startVersion 1.5", { ...FIVE, startVersion: 1.5 }],
      ["startVersion as text", { ...FIVE, startVersion: "1" }],
      ["implementation not an address", { ...FIVE, implementation: "0x01" }],
      // The amendment delay the guardian signed: always there, and within the factory's bounds.
      ["no amendmentDelay", withoutTheDelay],
      ["amendmentDelay null", { ...FIVE, amendmentDelay: null }],
      ["amendmentDelay below 48 hours", { ...FIVE, amendmentDelay: 172_799 }],
      ["amendmentDelay above 30 days", { ...FIVE, amendmentDelay: 2_592_001 }],
      ["amendmentDelay 1.5", { ...FIVE, amendmentDelay: 172_800.5 }],
      ["amendmentDelay as text", { ...FIVE, amendmentDelay: "172800" }],
      ["amendmentDelay a bigint", { ...FIVE, amendmentDelay: 172_800n }],
    ];
    for (const [name, factory] of bad)
      expect(
        () => s.adoptions.insert({ ...valid, factory } as unknown as NewAgreementAdoption),
        name,
      ).toThrow(LegalBodyInputError);
    // A factory-form adoption without its delay is refused, with a sentence naming the field.
    expect(() =>
      s.adoptions.insert({ ...valid, factory: withoutTheDelay } as unknown as NewAgreementAdoption),
    ).toThrow("factory.amendmentDelay must be a whole number of seconds from 172800 to 2592000");
    // An adoption in the factory's form always holds its words.
    const noWords = () => s.adoptions.insert({ ...valid, statement: null });
    expect(noWords).toThrow(LegalBodyInputError);
    expect(noWords).toThrow("an adoption in the factory's form must hold its words");
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();

    // The longest delay the factory takes, written and read back (and rolled back, to keep the
    // order for the five below).
    rolledBack(() => {
      s.adoptions.insert({ ...valid, factory: { ...FIVE, amendmentDelay: 2_592_000 } });
      expect(s.adoptions.find(row.legalBodyId)?.factory?.amendmentDelay).toBe(2_592_000);
    });
    // The five, written: the agent id in its one spelling, the addresses checksummed, the delay
    // as given.
    s.adoptions.insert({
      ...valid,
      factory: {
        ...FIVE,
        agentId: "042",
        agentKey: FIVE.agentKey.toLowerCase() as Address,
        implementation: IMPLEMENTATION.toLowerCase() as Address,
      },
    });
    expect(s.adoptions.find(row.legalBodyId)?.factory).toEqual(FIVE);
    // And none: an adoption in an earlier form, with or without words, written with no delay.
    for (const statement of [null, "I adopt."]) {
      const other = draft();
      s.adoptions.insert({ ...validOf(other), statement, factory: null });
      expect(s.adoptions.find(other.legalBodyId)?.factory).toBeNull();
      expect(
        db
          .prepare("SELECT amendment_delay FROM agreement_adoptions WHERE legal_body_id = ?")
          .get(other.legalBodyId),
      ).toEqual({ amendment_delay: null });
    }
  });

  /** The single owner of a guardian that is a contract account: a placeholder, with letters to
   *  case. */
  const OWNER = getAddress(`0x${"cd".repeat(18)}00a2`);

  test("a contract's adoption whose agent's wallet is its signer, in either letter case, is refused by the table; with another agent's wallet, or with none, it is taken; the rule does not read a key's row", () => {
    const { legalBodyId } = draft();
    const insert =
      (agentKey: string | null, kind: "key" | "contract", block: number | null, signer: string) =>
      () =>
        db
          .prepare(
            `INSERT INTO agreement_adoptions
               (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
                digest, adopted_at, agent_key, signer_kind, signature_checked_block, signer_key)
             VALUES (?, ?, 't', 'v', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            legalBodyId,
            H("a"),
            guardian.address,
            NOW,
            PLACEHOLDER_ADOPTION_SIGNATURE,
            H("b"),
            NOW,
            agentKey,
            kind,
            block,
            signer,
          );
    const byTheOwner = (agentKey: string | null) =>
      insert(agentKey, "contract", 7, OWNER.toLowerCase());
    for (const agentKey of [OWNER, OWNER.toLowerCase()]) {
      expect(byTheOwner(agentKey), agentKey).toThrow(/CHECK constraint failed/);
      expect(s.adoptions.find(legalBodyId), agentKey).toBeUndefined();
    }
    for (const agentKey of [FIVE.agentKey, FIVE.agentKey.toLowerCase(), null])
      rolledBack(() => {
        byTheOwner(agentKey)();
        expect(columnOf(legalBodyId, "agent_key"), String(agentKey)).toBe(agentKey);
      });
    // A key's row that names the guardian as the agent's wallet is refused by the door, not here:
    // no row stored before the rule can break it.
    rolledBack(() => {
      insert(guardian.address, "key", null, GUARDIAN_KEY)();
      expect(columnOf(legalBodyId, "agent_key")).toBe(guardian.address);
    });
  });

  test("an adoption signed by the owner of a contract account reads back with its kind, its owner and its block, its guardian still the account", () => {
    const row = draft();
    s.adoptions.insert({
      ...validOf(row),
      signer: { kind: "contract", key: OWNER, checkedBlock: 7 },
    });
    const stored = s.adoptions.find(row.legalBodyId);
    expect(stored?.signer).toEqual({
      kind: "contract",
      key: OWNER.toLowerCase(),
      checkedBlock: 7,
    });
    expect(stored?.guardian).toBe(getAddress(guardian.address));
  });

  test("an adoption whose signer is not named, or is not the guardian for a key's, is refused before anything is written", () => {
    const row = draft();
    for (const [signer, sentence] of [
      [undefined, "signer must name its kind: key or contract"],
      [{ kind: "key", key: OWNER }, "signer.key must be the guardian for a key's signature"],
      [
        { kind: "contract", key: guardian.address, checkedBlock: 7 },
        "signer.key must not be the guardian for a contract's signature",
      ],
    ] as [GuardianSigner, string][]) {
      const insert = () => s.adoptions.insert({ ...validOf(row), signer });
      expect(insert, sentence).toThrow(LegalBodyInputError);
      expect(insert, sentence).toThrow(sentence);
    }
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
  });

  test("words of 2,048 bytes in UTF-8 are stored, multi-byte text included", () => {
    const row = draft();
    const words = "é".repeat(1024);
    expect(new TextEncoder().encode(words).length).toBe(2048);
    s.adoptions.insert({ ...validOf(row), statement: words });
    expect(s.adoptions.find(row.legalBodyId)?.statement).toBe(words);
  });

  test("words over 2,000 characters are refused by the repository's own rule before the database, even within 2,048 bytes; characters are counted as the column counts them, one for each code point", () => {
    /** Two bytes in UTF-8, one code point, one UTF-16 unit. */
    const e = "é";
    /** Four bytes in UTF-8, one code point, two UTF-16 units. */
    const astral = "\u{1F600}";
    const bytesOf = (text: string) => new TextEncoder().encode(text).length;
    const charactersOf = (text: string) => [...text].length;
    const taken: [string, string][] = [
      ["2,000 plain characters", "a".repeat(2000)],
      [
        "2,000 characters in 2,048 bytes, 48 of them of two bytes",
        `${e.repeat(48)}${"a".repeat(1952)}`,
      ],
      // 2,016 UTF-16 units but 2,000 code points, which the column counts.
      [
        "2,000 code points in 2,048 bytes, 16 of them of four bytes",
        `${astral.repeat(16)}${"a".repeat(1984)}`,
      ],
    ];
    const refused: [string, string][] = [
      ["2,001 plain characters", "a".repeat(2001)],
      [
        "2,001 characters in 2,048 bytes, 47 of them of two bytes",
        `${e.repeat(47)}${"a".repeat(1954)}`,
      ],
      [
        "2,001 code points in 2,046 bytes, 15 of them of four bytes",
        `${astral.repeat(15)}${"a".repeat(1986)}`,
      ],
    ];
    expect(taken.map(([, w]) => [charactersOf(w), bytesOf(w)])).toEqual([
      [2000, 2000],
      [2000, 2048],
      [2000, 2048],
    ]);
    expect(refused.map(([, w]) => [charactersOf(w), bytesOf(w)])).toEqual([
      [2001, 2001],
      [2001, 2048],
      [2001, 2046],
    ]);
    const row = draft();
    for (const [name, words] of taken)
      rolledBack(() => {
        s.adoptions.insert({ ...validOf(row), statement: words });
        expect(s.adoptions.find(row.legalBodyId)?.statement, name).toBe(words);
      });
    for (const [name, words] of refused) {
      const insert = () => s.adoptions.insert({ ...validOf(row), statement: words });
      // The repository's own refusal, which names the rule, never the database's CHECK.
      expect(insert, name).toThrow(LegalBodyInputError);
      expect(insert, name).toThrow(
        "statement must be null or 1 to 2048 bytes of text in UTF-8, and at most 2000 characters",
      );
      expect(s.adoptions.find(row.legalBodyId), name).toBeUndefined();
    }
  });

  test("a row in the factory's form is written once: a second insert, an update of any of the five, a delete and a replace are all refused", () => {
    const row = draft();
    s.adoptions.insert(validOf(row));
    const stored = s.adoptions.find(row.legalBodyId);
    expect(stored?.factory).toEqual(FIVE);
    expect(() => s.adoptions.insert(validOf(row))).toThrow();
    for (const set of [
      "agent_id = '43'",
      `agent_key = '${getAddress(stranger.address)}'`,
      "start_version = start_version + 1",
      `implementation = '${OTHER_FACTORY}'`,
      "amendment_delay = amendment_delay + 1",
    ])
      expect(() => db.prepare(`UPDATE agreement_adoptions SET ${set}`).run(), set).toThrow(
        /written once/,
      );
    expect(() => db.prepare("DELETE FROM agreement_adoptions").run()).toThrow(/written once/);
    expect(() =>
      db
        .prepare(
          `INSERT OR REPLACE INTO agreement_adoptions
             (legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at, signature,
              digest, adopted_at, statement, agent_id, agent_key, start_version, implementation,
              amendment_delay)
           SELECT legal_body_id, manifest_hash, text_id, text_version, guardian, issued_at,
                  signature, digest, adopted_at, statement, '43', agent_key, start_version,
                  implementation, amendment_delay
             FROM agreement_adoptions`,
        )
        .run(),
    ).toThrow(/written once/);
    expect(s.adoptions.find(row.legalBodyId)).toEqual(stored);
  });
});

describe("the notice before a grant is served for signature", () => {
  /** The Guardian's recorded address, the one it replaces, and the database's own clock. */
  const ADDRESS = "guardian.one@example.test";
  const OLD_ADDRESS = "guardian.old@example.test";

  /** The agent every adoption here is for: the one the fake registry knows. */
  const AGENT_ID = "42";
  /** The server's clock in milliseconds, which the outbox writes with too: it starts two seconds
   *  after the real time, the one a draft is stamped with, and each test moves it. The fake
   *  chain's head follows it, so the adoption, dated by the head, is never before the second a
   *  draft was placed. */
  let clock: number;
  let outbox: SqliteEmailOutbox;
  let emails: SqliteGuardianEmailRepository;
  let safety: GrantSafetyDeps;
  let chain: FakeLinkChainMembers;

  beforeEach(() => {
    clock = Date.now() + 2_000;
    chain = fakeLinkChainMembers();
    chain.head.mockImplementation(headFollowing(() => clock));
    outbox = new SqliteEmailOutbox(db, { now: () => clock });
    emails = new SqliteGuardianEmailRepository(db);
    safety = grantSafetyDepsOf(db, outbox);
  });

  const seconds = () => Math.floor(clock / 1000);

  /** The order deps of a production deployment that serves the Charter pair (its agreement copied
   *  as approved), with an email system, on this test's clock and fake chain. */
  const production = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, {
      environment: "production",
      texts: approvedCharterTexts(),
      grantSafety: safety,
      chain: asChainPort(chain),
      now: () => clock,
      ...over,
    });

  /** The same on a test deployment, which serves the Charter pair as a draft. */
  const sandbox = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      grantSafety: safety,
      chain: asChainPort(chain),
      now: () => clock,
      ...over,
    });
  /** The same, on a production deployment that serves the October pair (its agreement copied as
   *  approved), whose text takes no grant and has no words of adoption. */
  const octoberProduction = () =>
    legalBodyOrderDeps(s, {
      environment: "production",
      texts: legalTextsWithStatus({ agreement: "approved" }),
      grantSafety: safety,
      chain: asChainPort(chain),
      now: () => clock,
    });

  /** What a screen posts back to both doors of `deps`: the version of the Guardian's notice the
   *  agreement's answer carried, and nothing where it carried none. */
  const shown = (deps: LegalBodyOrderDeps): { guardianNoticeVersion?: string } => {
    const notice = orderGuardianNotice(deps);
    return notice === null ? {} : { guardianNoticeVersion: notice.version };
  };
  /** What a screen posts back to both doors of a production deployment on the Charter pair. */
  const SHOWN = { guardianNoticeVersion: GUARDIAN_PRIVACY_NOTICE.version };

  /** A draft of the guardian on the Charter pair with grant `A`, placed through the order door of
   *  a test deployment (the production door needs the identity record), for its own company, with
   *  room for a few open orders. The Guardian confirms in World App that they are present as it is
   *  placed (`passPresenceCheck`, at this test's clock): where the presence check is required, the
   *  doors find it in time; where it is not, they do not look. The presence check's own rules at
   *  these doors are test/legalBody/grantPresenceAdoption.test.ts's. */
  function charterDraft(): LegalBodyRecord {
    const companyId = customerCompany(s, guardian.address, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
      wordingVersion: "2026-11-draft-3",
    });
    const orderDoor = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 10 });
    const row = rowOf(
      createOrder(orderDoor, legacyCaller(guardian.address), {
        companyId,
        grant: structuredClone(A),
      }).id,
    );
    passPresenceCheck(production(), row, seconds());
    return row;
  }
  /** The presence check `charterDraft` passed for `row`, as stored now. */
  const presenceOf = (row: LegalBodyRecord) =>
    safety.presence.checks.newestOf(row.legalBodyId) as GrantPresenceCheck;

  const record = (email = ADDRESS) => emails.record(guardian.address, email, seconds());
  /** One run of the delivery job at this test's clock. */
  const deliver = (sender: EmailSender = new ConsoleEmailSender()) =>
    outbox.deliverDue(sender, clock);
  /** A sender that refuses every email for good, as the provider refuses an address it will never
   *  take. */
  const refusing: EmailSender = {
    kind: "console",
    send: async () => {
      throw new EmailSendError(422, "validation_error", false);
    },
    upsertContact: async () => ({ providerContactId: "unused" }),
  };

  /** What the acting door is posted for the order's adoption issued at `issuedAt`, in the factory's
   *  form, for agent 42 and the wallet the fake registry names, on the version the fake factory
   *  offers: the agent, the time and the guardian's signature. A text with no words of its own is
   *  signed with the test's words: no door adopts it. */
  async function signedAt(row: LegalBodyRecord, issuedAt: number) {
    const message = buildFactoryAdoption(row, {
      statement: adoptionStatementOfVersion(frozenOf(row).textVersion) ?? TEST_ADOPTION_WORDS,
      agentId: BigInt(AGENT_ID),
      agentKey: AGENT_WALLET,
      version: START_VERSION.version,
      implementation: START_VERSION.implementation,
      issuedAt: BigInt(issuedAt),
    });
    const wire = factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, message);
    const signature = (await guardian.signTypedData(asReceived(wire))) as Hex;
    return { agentId: AGENT_ID, issuedAt: String(issuedAt), signature };
  }
  /** The same, with what a screen of a production deployment posts back of the Guardian's notice. */
  async function signedShownAt(row: LegalBodyRecord, issuedAt: number) {
    return { ...(await signedAt(row, issuedAt)), ...SHOWN };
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
    expect({ code: err.code, status: err.status, message: err.message }).toEqual({
      code,
      status,
      message: LEGAL_BODY_SENTENCES[code],
    });
  }

  /** Both doors on `row` with `deps`, each refused with `code`; the acting door with a signature
   *  of a message issued now; each with what a screen posts back of the Guardian's notice. */
  async function bothRefuse(
    deps: LegalBodyOrderDeps,
    row: LegalBodyRecord,
    code: string,
    status = 409,
  ): Promise<void> {
    await refusedAs(
      () =>
        adoptionMessage(deps, acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          ...shown(deps),
        }),
      code,
      status,
    );
    const posted = { ...(await signedAt(row, seconds())), ...shown(deps) };
    await refusedAs(
      () => adoptAgreement(deps, acct(guardian.address), row.legalBodyId, posted),
      code,
      status,
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
  }

  /** Both doors on `row`, an order on the October pair, past every step, each with `posted`: each
   *  reads the chain, then throws the Error of a text with no words of adoption, and nothing is
   *  stored. */
  async function noWordsAtBothDoors(
    deps: LegalBodyOrderDeps,
    row: LegalBodyRecord,
    posted: object = {},
  ): Promise<void> {
    const reads = chain.startVersion.mock.calls.length;
    await expect(
      adoptionMessage(deps, acct(guardian.address), row.legalBodyId, {
        agentId: AGENT_ID,
        ...posted,
      }),
    ).rejects.toThrow(/no words of adoption/);
    const signedNow = await signedAt(row, seconds());
    await expect(
      adoptAgreement(deps, acct(guardian.address), row.legalBodyId, { ...signedNow, ...posted }),
    ).rejects.toThrow(/no words of adoption/);
    expect(chain.startVersion.mock.calls.length).toBe(reads + 2);
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
  }

  const outboxRows = () =>
    db.prepare("SELECT idempotency_key, status FROM email_outbox ORDER BY idempotency_key").all();
  const linkCount = () =>
    (db.prepare("SELECT COUNT(*) AS n FROM grant_notice_links").get() as { n: number }).n;
  const safetyNotes = (id: string) =>
    s.repo
      .listEvents(id)
      .filter((e) => e.kind === "note" && (e.detail as { act?: string })?.act === "grant_safety");

  test("with no recorded address, both doors answer 409 guardian_email_missing, and nothing is queued or stored", async () => {
    const row = charterDraft();
    await bothRefuse(production(), row, "guardian_email_missing");
    // A deployment that wires no record of the addresses reads none: refused, never served.
    await bothRefuse(production({ grantSafety: undefined }), row, "guardian_email_missing");
    expect(outboxRows()).toEqual([]);
    expect(linkCount()).toBe(0);
  });

  test("a queued notice is 409 grant_notice_pending at both doors, the acting door queuing it too; once the provider took it, the message is served and the adoption stored with its note", async () => {
    const row = charterDraft();
    record();
    // The acting door first: it queues the notice as the message door does.
    const early = { ...(await signedAt(row, seconds())), ...SHOWN };
    await refusedAs(
      () => adoptAgreement(production(), acct(guardian.address), row.legalBodyId, early),
      "grant_notice_pending",
      409,
    );
    const key = grantSignatureNoticeIdempotencyKey(row.publicId, 1);
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    expect(linkCount()).toBe(1);
    // Asked again, at either door: the same notice, nothing more written.
    await bothRefuse(production(), row, "grant_notice_pending");
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    expect(linkCount()).toBe(1);

    clock += 3_000;
    expect(await deliver()).toMatchObject({ sent: 1 });
    const sentRow = outbox.findByKey(key);
    if (sentRow?.sentAt == null) throw new Error("the notice is not sent");
    const sentAt = Math.floor(sentRow.sentAt / 1000);

    clock += 2_000;
    const served = await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
      agentId: AGENT_ID,
      ...SHOWN,
    });
    expect(served.issuedAt).toBe(String(seconds()));
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    const answer = await adoptAgreement(production(), acct(guardian.address), row.legalBodyId, {
      agentId: AGENT_ID,
      issuedAt: served.issuedAt,
      signature,
      ...SHOWN,
    });
    expect(answer).toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.adoptedAt).toBe(seconds());

    // The adoption's event keeps its one field; the note beside it names the presence check and
    // the second it passed, the notice's row and the second the provider took it.
    const adopted = s.repo
      .listEvents(row.legalBodyId)
      .filter((e) => e.kind === "agreement_adopted");
    expect(adopted).toHaveLength(1);
    expect(Object.keys((adopted[0]?.detail ?? {}) as object)).toEqual(["digest"]);
    const notes = safetyNotes(row.legalBodyId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ actor: "system", txHash: null });
    expect(notes[0]?.detail).toStrictEqual({
      act: "grant_safety",
      presenceCheckId: presenceOf(row).checkId,
      presencePassedAt: presenceOf(row).passedAt,
      noticeEmailId: sentRow.emailId,
      noticeSentAt: sentAt,
    });
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "sent" }]);
  });

  test("a screen that asks the message door while the notice is pending costs no token: grant_notice_pending is answered before the chain is read, with both throttles empty; once the notice is sent, the message takes its token", async () => {
    const row = charterDraft();
    record();
    let asked = 0;
    const empty = {
      take: () => {
        asked += 1;
        return false;
      },
    };
    const throttled = production({ tenantBucket: () => empty, doorBudget: empty });
    for (let poll = 0; poll < 3; poll += 1)
      await refusedAs(
        () =>
          adoptionMessage(throttled, acct(guardian.address), row.legalBodyId, {
            agentId: AGENT_ID,
            ...SHOWN,
          }),
        "grant_notice_pending",
        409,
      );
    expect(asked).toBe(0);
    expect(chain.head).not.toHaveBeenCalled();

    clock += 3_000;
    expect(await deliver()).toMatchObject({ sent: 1 });
    clock += 2_000;
    await refusedAs(
      () =>
        adoptionMessage(throttled, acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          ...SHOWN,
        }),
      "rate_limited",
      429,
    );
    // The tenant's bucket refused: the doors' budget was not asked.
    expect(asked).toBe(1);
    expect(chain.head).not.toHaveBeenCalled();
    const served = await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
      agentId: AGENT_ID,
      ...SHOWN,
    });
    expect(served.issuedAt).toBe(String(seconds()));
  });

  test("a notice that failed for good is 409 grant_notice_failed at both doors; a new address is told under its own key, and an email to the replaced one that failed for good does not hold the doors", async () => {
    const row = charterDraft();
    record(OLD_ADDRESS);
    await bothRefuse(production(), row, "grant_notice_pending");
    clock += 1_000;
    expect(await deliver(refusing)).toMatchObject({ failed: 1 });
    await bothRefuse(production(), row, "grant_notice_failed");

    // The Guardian corrects the address: its next version, a notice of its own, to the new address
    // and to the replaced one, which fails again, for good, and so does not hold the doors.
    clock += 1_000;
    record();
    await bothRefuse(production(), row, "grant_notice_pending");
    const current = grantSignatureNoticeIdempotencyKey(row.publicId, 2);
    const previous = grantSignatureNoticeIdempotencyKey(row.publicId, 2, "previous");
    expect(outboxRows()).toEqual([
      { idempotency_key: grantSignatureNoticeIdempotencyKey(row.publicId, 1), status: "failed" },
      { idempotency_key: current, status: "pending" },
      { idempotency_key: previous, status: "pending" },
    ]);
    const onlyTheNewAddress: EmailSender = {
      kind: "console",
      send: async (e) => {
        if (e.to === OLD_ADDRESS) throw new EmailSendError(422, "validation_error", false);
        return { providerMessageId: `console:${e.idempotencyKey}` };
      },
      upsertContact: async () => ({ providerContactId: "unused" }),
    };
    clock += 1_000;
    expect(await deliver(onlyTheNewAddress)).toMatchObject({ sent: 1, failed: 1 });
    expect(outbox.findByKey(previous)?.status).toBe("failed");
    const sentRow = outbox.findByKey(current);
    if (sentRow?.sentAt == null) throw new Error("the notice is not sent");
    const sentAt = Math.floor(sentRow.sentAt / 1000);
    // The view reads the recorded address's own send, and ready.
    const view = grantSafetyView(production(), acct(guardian.address), row.legalBodyId);
    expect(view.notice).toMatchObject({ required: true, status: "sent", sentAt });
    expect(view.ready).toBe(true);
    clock += 1_000;
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          ...SHOWN,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
    // The acting door holds the time to that send, and stores the adoption with its note.
    await expect(
      adoptAgreement(
        production(),
        acct(guardian.address),
        row.legalBodyId,
        await signedShownAt(row, sentAt),
      ),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toEqual([
      {
        act: "grant_safety",
        presenceCheckId: presenceOf(row).checkId,
        presencePassedAt: presenceOf(row).passedAt,
        noticeEmailId: sentRow.emailId,
        noticeSentAt: sentAt,
      },
    ]);
  });

  test("the email to the replaced address is waited for while it is on its way: both doors answer grant_notice_pending though the recorded one's is sent, then serve, the time held to the later send; the view at each step", async () => {
    const row = charterDraft();
    record(OLD_ADDRESS);
    clock += 1_000;
    // A change inside the seven days' reach: the notice goes to the new address and the replaced one.
    record();
    const view = () => grantSafetyView(production(), acct(guardian.address), row.legalBodyId);
    await bothRefuse(production(), row, "grant_notice_pending");
    const current = grantSignatureNoticeIdempotencyKey(row.publicId, 2);
    const previous = grantSignatureNoticeIdempotencyKey(row.publicId, 2, "previous");
    expect(outboxRows()).toEqual([
      { idempotency_key: current, status: "pending" },
      { idempotency_key: previous, status: "pending" },
    ]);
    expect(view().notice).toMatchObject({ status: "queued", sentAt: null });
    expect(view().ready).toBe(false);

    // The provider takes the recorded address's email; the replaced one's meets a passing failure
    // and waits for its retry.
    const laterForTheOld: EmailSender = {
      kind: "console",
      send: async (e) => {
        if (e.to === OLD_ADDRESS) throw new EmailSendError(503, "unavailable", true);
        return { providerMessageId: `console:${e.idempotencyKey}` };
      },
      upsertContact: async () => ({ providerContactId: "unused" }),
    };
    clock += 1_000;
    expect(await deliver(laterForTheOld)).toMatchObject({ sent: 1, retried: 1 });
    const first = outbox.findByKey(current);
    if (first?.sentAt == null) throw new Error("the notice is not sent");
    expect(outbox.findByKey(previous)?.status).toBe("pending");
    await bothRefuse(production(), row, "grant_notice_pending");
    expect(view().notice).toMatchObject({ status: "queued", sentAt: null, delivery: null });
    expect(view().ready).toBe(false);
    // Waited for, nothing more is queued and no link minted.
    expect(outboxRows()).toHaveLength(2);
    expect(linkCount()).toBe(1);

    // The retry is taken, minutes later: the doors serve, and the time is held to that later send.
    clock += 3 * 60_000;
    expect(await deliver()).toMatchObject({ sent: 1 });
    const second = outbox.findByKey(previous);
    if (second?.sentAt == null) throw new Error("the notice to the replaced address is not sent");
    const laterAt = Math.floor(second.sentAt / 1000);
    expect(laterAt).toBeGreaterThan(Math.floor(first.sentAt / 1000));
    expect(view().notice).toMatchObject({ status: "sent", sentAt: laterAt });
    expect(view().ready).toBe(true);
    clock += 2_000;
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          ...SHOWN,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
    // An issuedAt one second before the later send is stale, though after the first; the same
    // second is taken, and the note names the recorded address's row with the later second.
    await refused(
      async () =>
        adoptAgreement(
          production(),
          acct(guardian.address),
          row.legalBodyId,
          await signedShownAt(row, laterAt - 1),
        ),
      "adoption_stale",
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    await expect(
      adoptAgreement(
        production(),
        acct(guardian.address),
        row.legalBodyId,
        await signedShownAt(row, laterAt),
      ),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(laterAt);
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toEqual([
      {
        act: "grant_safety",
        presenceCheckId: presenceOf(row).checkId,
        presencePassedAt: presenceOf(row).passedAt,
        noticeEmailId: first.emailId,
        noticeSentAt: laterAt,
      },
    ]);
  });

  test("the acting door holds the times: an issuedAt one second before the notice was sent is a 400 adoption_stale, and the same second is taken", async () => {
    const row = charterDraft();
    record();
    await bothRefuse(production(), row, "grant_notice_pending");
    clock += 1_500;
    await deliver();
    const sentRow = outbox.findByKey(grantSignatureNoticeIdempotencyKey(row.publicId, 1));
    if (sentRow?.sentAt == null) throw new Error("the notice is not sent");
    const sentAt = Math.floor(sentRow.sentAt / 1000);
    clock += 5_000;

    // A message the client built itself, dated before the notice left: inside the adoption's
    // window, signed by the guardian, and still refused.
    await refused(
      async () =>
        adoptAgreement(
          production(),
          acct(guardian.address),
          row.legalBodyId,
          await signedShownAt(row, sentAt - 1),
        ),
      "adoption_stale",
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    expect(safetyNotes(row.legalBodyId)).toEqual([]);

    const answer = await adoptAgreement(
      production(),
      acct(guardian.address),
      row.legalBodyId,
      await signedShownAt(row, sentAt),
    );
    expect(answer).toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(sentAt);
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toEqual([
      {
        act: "grant_safety",
        presenceCheckId: presenceOf(row).checkId,
        presencePassedAt: presenceOf(row).passedAt,
        noticeEmailId: sentRow.emailId,
        noticeSentAt: sentAt,
      },
    ]);
  });

  test("the message door serves no message its acting door would refuse for its time: with the notice required, a head one second before the notice was sent is 409 grant_notice_pending, and nothing is stored; at that second the message is served, and the acting door takes it as it was signed", async () => {
    const row = charterDraft();
    record();
    await bothRefuse(production(), row, "grant_notice_pending");
    clock += 1_500;
    await deliver();
    const sentRow = outbox.findByKey(grantSignatureNoticeIdempotencyKey(row.publicId, 1));
    if (sentRow?.sentAt == null) throw new Error("the notice is not sent");
    const sentAt = Math.floor(sentRow.sentAt / 1000);
    clock += 5_000;

    // The chain's head one second behind the notice's sending second: the screen waits, as it
    // waits for a notice on its way.
    chain.head.mockResolvedValue({ number: LINK_HEAD.number, timestamp: BigInt(sentAt - 1) });
    await refusedAs(
      () =>
        adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          ...SHOWN,
        }),
      "grant_notice_pending",
      409,
    );
    expect(chain.identityOwner).not.toHaveBeenCalled();
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();

    chain.head.mockResolvedValue({ number: LINK_HEAD.number, timestamp: BigInt(sentAt) });
    const served = await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
      agentId: AGENT_ID,
      ...SHOWN,
    });
    expect(served.issuedAt).toBe(String(sentAt));
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    const answer = await adoptAgreement(production(), acct(guardian.address), row.legalBodyId, {
      agentId: AGENT_ID,
      issuedAt: served.issuedAt,
      signature,
      ...SHOWN,
    });
    expect(answer).toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(sentAt);
  });

  test("a draft adopted, then the address changed: the message door serves with no new notice and no new link, and the view reads ready", async () => {
    const row = charterDraft();
    record(OLD_ADDRESS);
    await bothRefuse(production(), row, "grant_notice_pending");
    clock += 1_000;
    await deliver();
    clock += 1_000;
    const served = await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
      agentId: AGENT_ID,
      ...SHOWN,
    });
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(production(), acct(guardian.address), row.legalBodyId, {
        agentId: AGENT_ID,
        issuedAt: served.issuedAt,
        signature,
        ...SHOWN,
      }),
    ).resolves.toEqual({ adoptedAt: seconds() });

    // The address changes after the adoption: its next version has no notice of this draft.
    clock += 60_000;
    record();
    const rows = outboxRows();
    const links = linkCount();
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
    expect(outboxRows()).toEqual(rows);
    expect(linkCount()).toBe(links);
    const view = grantSafetyView(production(), acct(guardian.address), row.legalBodyId);
    expect(view.notice).toMatchObject({ required: true, address: "recorded", status: "none" });
    expect(view.ready).toBe(true);

    // An adoption stored over another frozen agreement adopts nothing: the view is not ready, and
    // the message door asks for the new notice.
    const stored = s.adoptions.find(row.legalBodyId);
    if (stored === undefined) throw new Error("the adoption is not stored");
    const otherHash = Object.assign(Object.create(s.adoptions), {
      find: () => ({ ...stored, manifestHash: `0x${"ab".repeat(32)}` }),
    });
    expect(
      grantSafetyView(production({ adoptions: otherHash }), acct(guardian.address), row.legalBodyId)
        .ready,
    ).toBe(false);
    // The adoption used the draft's presence check: the Guardian confirms again in World App.
    passPresenceCheck(production(), row, seconds());
    await refusedAs(
      () =>
        adoptionMessage(
          production({ adoptions: otherHash }),
          acct(guardian.address),
          row.legalBodyId,
          {
            agentId: AGENT_ID,
            ...SHOWN,
          },
        ),
      "grant_notice_pending",
      409,
    );
  });

  test("an order that already holds its adoption is answered its stored time, with no check", async () => {
    const row = charterDraft();
    const adoptedAt = adoptFor(s, row, clock);
    clock += 60_000;
    // No address recorded, no notice: the stored time all the same, and nothing queued or written.
    const posted = await signedAt(row, seconds());
    await expect(
      adoptAgreement(production(), acct(guardian.address), row.legalBodyId, posted),
    ).resolves.toEqual({ adoptedAt });
    expect(outboxRows()).toEqual([]);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("an order whose agreement takes no grant meets no step at either door, on production too: both go on to the agent and the chain, and adopt nothing, since its text has no words of adoption", async () => {
    const row = draft();
    await noWordsAtBothDoors(octoberProduction(), row);
    expect(outboxRows()).toEqual([]);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("on a test deployment with an email system, the message door queues the notice and serves at once; the acting door does not look", async () => {
    // With no address recorded: served, and nothing queued.
    const unrecorded = charterDraft();
    expect(
      (
        await adoptionMessage(sandbox(), acct(guardian.address), unrecorded.legalBodyId, {
          agentId: AGENT_ID,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
    expect(outboxRows()).toEqual([]);

    record();
    // The acting door alone queues nothing, and stores the adoption.
    const direct = charterDraft();
    await expect(
      adoptAgreement(
        sandbox(),
        acct(guardian.address),
        direct.legalBodyId,
        await signedAt(direct, seconds()),
      ),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(outboxRows()).toEqual([]);

    // The message door queues the notice and serves the message without waiting for it; the
    // adoption is stored while the notice still waits, with no note.
    const row = charterDraft();
    const served = await adoptionMessage(sandbox(), acct(guardian.address), row.legalBodyId, {
      agentId: AGENT_ID,
    });
    const key = grantSignatureNoticeIdempotencyKey(row.publicId, 1);
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(sandbox(), acct(guardian.address), row.legalBodyId, {
        agentId: AGENT_ID,
        issuedAt: served.issuedAt,
        signature,
      }),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);

    // With no email system at all: served, nothing queued.
    const quiet = charterDraft();
    expect(
      (
        await adoptionMessage(
          sandbox({ grantSafety: grantSafetyDepsOf(db, undefined) }),
          acct(guardian.address),
          quiet.legalBodyId,
          { agentId: AGENT_ID },
        )
      ).issuedAt,
    ).toBe(String(seconds()));
    expect(outboxRows()).toHaveLength(1);
  });

  test("a test deployment with LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX requires the notice as production does", async () => {
    const on = sandbox({ grantSafety: grantSafetyDepsOf(db, outbox, true) });
    const row = charterDraft();
    await bothRefuse(on, row, "guardian_email_missing");
    record();
    await bothRefuse(on, row, "grant_notice_pending");
    clock += 1_000;
    await deliver();
    expect(
      (await adoptionMessage(on, acct(guardian.address), row.legalBodyId, { agentId: AGENT_ID }))
        .issuedAt,
    ).toBe(String(seconds()));
  });

  test("where the notice is required and it cannot be queued, both doors answer 500 internal_error, never the message", async () => {
    const row = charterDraft();
    record();
    // No email system: a deployment the start refuses where the notice is required.
    await bothRefuse(
      production({ grantSafety: grantSafetyDepsOf(db, undefined) }),
      row,
      "internal_error",
      500,
    );
    // An outbox that cannot write: the queue's own error line, and the door's refusal.
    const broken: EmailOutbox = Object.assign(Object.create(outbox), {
      enqueue: () => {
        throw new Error("disk full");
      },
    });
    await bothRefuse(
      production({ grantSafety: grantSafetyDepsOf(db, broken) }),
      row,
      "internal_error",
      500,
    );
    expect(outboxRows()).toEqual([]);
    expect(linkCount()).toBe(0);
  });

  /** A hit on the Guardian's wallet that no operator has decided, written by a re-check after the
   *  draft was placed: the account is held. Answers the hit's id. */
  function holdUnderReview(): number {
    return new SqliteScreeningRepository(db).appendScreened({
      tenantId: guardian.address,
      kind: "wallet",
      key: guardian.address,
      moment: "recheck",
      provider: "sandbox",
      providerScope: null,
      result: "hit",
      matches: [],
      partial: false,
      environment: "production",
      at: clock,
    }).screeningId;
  }

  /** An operator's decision on the hit `decides`. */
  function decide(decides: number, result: "cleared" | "confirmed"): void {
    new SqliteScreeningRepository(db).appendDecision({
      decides,
      result,
      reasonCode: result === "cleared" ? "different_party" : "listed_party",
      reason: "Decided for a test.",
      operator: "ops.example",
      operatorOsUser: "ops",
      at: clock,
    });
  }

  test("an account held by a match not decided yet is 409 request_under_review at both doors, and nothing is queued, linked or stored; once the match is cleared, the doors go on as before", async () => {
    const row = charterDraft();
    record();
    const hit = holdUnderReview();
    await bothRefuse(production(), row, "request_under_review", 409);
    expect(outboxRows()).toEqual([]);
    expect(linkCount()).toBe(0);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);

    // The hold lifted: the notice is queued and waited for, as with no hold at all.
    decide(hit, "cleared");
    await bothRefuse(production(), row, "grant_notice_pending");
    const key = grantSignatureNoticeIdempotencyKey(row.publicId, 1);
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    clock += 1_000;
    await deliver();
    expect(
      (
        await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          ...SHOWN,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
  });

  test("an account whose match an operator confirmed is 403 request_not_served at both doors, and nothing is queued or linked", async () => {
    const row = charterDraft();
    record();
    decide(holdUnderReview(), "confirmed");
    await bothRefuse(production(), row, "request_not_served", 403);
    expect(outboxRows()).toEqual([]);
    expect(linkCount()).toBe(0);
  });

  test("a test deployment whose checks do not enforce reads no hold: the message door queues the notice and serves at once; one whose checks enforce refuses as production does", async () => {
    record();
    holdUnderReview();
    // No checks wired, and checks wired with the switch off (as on the testnet box): both serve.
    const unwired = charterDraft();
    expect(
      (
        await adoptionMessage(sandbox(), acct(guardian.address), unwired.legalBodyId, {
          agentId: AGENT_ID,
        })
      ).issuedAt,
    ).toBe(String(seconds()));
    const off = {
      ...clearScreening(db, () => clock),
      environment: "sandbox" as const,
      enforce: false,
    };
    const switchedOff = charterDraft();
    expect(
      (
        await adoptionMessage(
          sandbox({ screening: off }),
          acct(guardian.address),
          switchedOff.legalBodyId,
          { agentId: AGENT_ID },
        )
      ).issuedAt,
    ).toBe(String(seconds()));
    const queued = outboxRows();
    expect(queued).toHaveLength(2);
    expect(queued).toEqual(
      expect.arrayContaining(
        [unwired, switchedOff].map((r) => ({
          idempotency_key: grantSignatureNoticeIdempotencyKey(r.publicId, 1),
          status: "pending",
        })),
      ),
    );

    // The test checks switched on (SCREENING_ON_SANDBOX): the hold is read, and nothing is queued.
    const on = { ...off, enforce: true };
    const enforced = charterDraft();
    const before = outboxRows();
    await bothRefuse(sandbox({ screening: on }), enforced, "request_under_review", 409);
    expect(outboxRows()).toEqual(before);
  });

  test("a held account whose agreement takes no grant is not held at either door, on production too: both go on to the agent and the chain, and adopt nothing, since its text has no words of adoption", async () => {
    const row = draft();
    holdUnderReview();
    await noWordsAtBothDoors(octoberProduction(), row);
    expect(outboxRows()).toEqual([]);
  });

  describe("the Guardian's notice, read before the steps", () => {
    const VERSION = GUARDIAN_PRIVACY_NOTICE.version;
    /** What the acting door's column holds for `row`, read as written. */
    const storedVersion = (row: LegalBodyRecord) =>
      (
        db
          .prepare(
            "SELECT guardian_notice_version FROM agreement_adoptions WHERE legal_body_id = ?",
          )
          .get(row.legalBodyId) as { guardian_notice_version: string | null } | undefined
      )?.guardian_notice_version;

    /** Both doors on `row` with `deps`, each with `posted` (the acting door with a signature of a
     *  message issued now too), each refused with `code`, and no adoption stored. */
    async function bothRefuseWith(
      deps: LegalBodyOrderDeps,
      row: LegalBodyRecord,
      posted: { guardianNoticeVersion?: unknown },
      code: string,
      status = 409,
    ): Promise<void> {
      await refusedAs(
        () =>
          adoptionMessage(deps, acct(guardian.address), row.legalBodyId, {
            agentId: AGENT_ID,
            ...posted,
          }),
        code,
        status,
      );
      const signedNow = await signedAt(row, seconds());
      await refusedAs(
        () =>
          adoptAgreement(deps, acct(guardian.address), row.legalBodyId, {
            ...signedNow,
            ...posted,
          }),
        code,
        status,
      );
      expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    }

    test("the sentences of the two refusals, word for word", () => {
      expect(LEGAL_BODY_SENTENCES.guardian_notice_required).toBe(
        "Read the notice about what we hold about you before this step.",
      );
      expect(LEGAL_BODY_SENTENCES.guardian_notice_outdated).toBe(
        "The notice about what we hold about you changed: read it again before this step.",
      );
    });

    test("on production, no version is 409 guardian_notice_required and another one 409 guardian_notice_outdated at both doors, before the steps: no notice email is queued and nothing is stored", async () => {
      const row = charterDraft();
      // An address recorded: past the version, the doors would queue the email to it.
      record();
      // A message door asked as before, with nothing posted.
      await refusedAs(
        () =>
          adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
            agentId: AGENT_ID,
          }),
        "guardian_notice_required",
        409,
      );
      for (const posted of [
        {},
        { guardianNoticeVersion: undefined },
        { guardianNoticeVersion: null },
        { guardianNoticeVersion: 2 },
        { guardianNoticeVersion: [VERSION] },
        { guardianNoticeVersion: { version: VERSION } },
      ])
        await bothRefuseWith(production(), row, posted, "guardian_notice_required");
      for (const version of [
        "",
        "an earlier version",
        `${VERSION}-earlier`,
        ` ${VERSION}`,
        `${VERSION} `,
        VERSION.toUpperCase(),
      ])
        await bothRefuseWith(
          production(),
          row,
          { guardianNoticeVersion: version },
          "guardian_notice_outdated",
        );
      expect(outboxRows()).toEqual([]);
      expect(linkCount()).toBe(0);
      expect(safetyNotes(row.legalBodyId)).toEqual([]);
    });

    test("an account the screening holds reads guardian_notice_required with no version, and request_under_review with the right one, at both doors; nothing is queued", async () => {
      const row = charterDraft();
      record();
      holdUnderReview();
      await bothRefuseWith(production(), row, {}, "guardian_notice_required");
      await bothRefuseWith(
        production(),
        row,
        { guardianNoticeVersion: "older" },
        "guardian_notice_outdated",
      );
      await bothRefuseWith(
        production(),
        row,
        { guardianNoticeVersion: VERSION },
        "request_under_review",
      );
      expect(outboxRows()).toEqual([]);
      expect(linkCount()).toBe(0);
    });

    test("with the right version, the notice email is queued and waited for, then the message is served and the adoption stored, its row holding the version", async () => {
      const row = charterDraft();
      record();
      const posted = { guardianNoticeVersion: VERSION };
      await bothRefuseWith(production(), row, posted, "grant_notice_pending");
      expect(outboxRows()).toEqual([
        { idempotency_key: grantSignatureNoticeIdempotencyKey(row.publicId, 1), status: "pending" },
      ]);
      clock += 1_000;
      await deliver();
      clock += 1_000;
      const served = await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
        agentId: AGENT_ID,
        ...posted,
      });
      expect(served.issuedAt).toBe(String(seconds()));
      const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
      await expect(
        adoptAgreement(production(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          issuedAt: served.issuedAt,
          signature,
          ...posted,
        }),
      ).resolves.toEqual({ adoptedAt: seconds() });
      expect(s.adoptions.find(row.legalBodyId)?.guardianNoticeVersion).toBe(VERSION);
      expect(storedVersion(row)).toBe(VERSION);
      // The adoption's signed fields and words are as before: the version is not among them.
      expect(Object.keys(served.typedData.message)).not.toContain("guardianNoticeVersion");
      expect(
        await storedAdoptionChecks(s.adoptions.find(row.legalBodyId) as AgreementAdoption, {
          chainId: CHAIN_ID,
          factory: FACTORY,
        }),
      ).toBe(true);
    });

    test("an order already adopted answers its stored time with no version, and its row keeps the version it was adopted with", async () => {
      const row = charterDraft();
      record();
      const posted = { guardianNoticeVersion: VERSION };
      await bothRefuseWith(production(), row, posted, "grant_notice_pending");
      clock += 1_000;
      await deliver();
      clock += 1_000;
      const served = await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
        agentId: AGENT_ID,
        ...posted,
      });
      const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
      const { adoptedAt } = await adoptAgreement(
        production(),
        acct(guardian.address),
        row.legalBodyId,
        {
          agentId: AGENT_ID,
          issuedAt: served.issuedAt,
          signature,
          ...posted,
        },
      );

      clock += 60_000;
      // Nothing posted, or another version: the stored time, and the message, with no check.
      for (const again of [{}, { guardianNoticeVersion: "older" }]) {
        await expect(
          adoptAgreement(production(), acct(guardian.address), row.legalBodyId, {
            ...(await signedAt(row, seconds())),
            ...again,
          }),
        ).resolves.toEqual({ adoptedAt });
        expect(
          (
            await adoptionMessage(production(), acct(guardian.address), row.legalBodyId, {
              agentId: AGENT_ID,
              ...again,
            })
          ).issuedAt,
        ).toBe(String(seconds()));
      }
      expect(storedVersion(row)).toBe(VERSION);
    });

    test("the version is read after the draft rule and the grant's end: an order abandoned is order_closed, and one whose grant's last day has begun grant_ends_too_soon, with no version", async () => {
      const closed = charterDraft();
      expect(s.repo.abandon(closed.legalBodyId, "tenant_request", "tenant")).toBe(true);
      await bothRefuseWith(production(), closed, {}, "order_closed");

      // A grant whose last day is tomorrow (UTC), asked at the first second of that day.
      const lastDay = utcDay(Date.now() + 24 * 60 * 60 * 1000);
      const companyId = customerCompany(s, guardian.address, {
        filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
        wordingVersion: "2026-11-draft-3",
      });
      const ending = rowOf(
        createOrder(
          legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 10 }),
          legacyCaller(guardian.address),
          { companyId, grant: { ...structuredClone(A), endsOn: lastDay } },
        ).id,
      );
      clock = Date.parse(`${lastDay}T00:00:00Z`);
      await bothRefuseWith(production(), ending, {}, "grant_ends_too_soon");
      expect(outboxRows()).toEqual([]);
    });

    test("on a test deployment, a posted version is ignored, whatever it is, and the row holds null", async () => {
      expect(orderGuardianNotice(sandbox())).toBeNull();
      for (const posted of [
        { guardianNoticeVersion: VERSION },
        { guardianNoticeVersion: "older" },
        { guardianNoticeVersion: 2 },
      ]) {
        const row = charterDraft();
        const served = await adoptionMessage(sandbox(), acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          ...posted,
        });
        const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
        await expect(
          adoptAgreement(sandbox(), acct(guardian.address), row.legalBodyId, {
            agentId: AGENT_ID,
            issuedAt: served.issuedAt,
            signature,
            ...posted,
          }),
        ).resolves.toEqual({ adoptedAt: seconds() });
        expect(
          s.adoptions.find(row.legalBodyId)?.guardianNoticeVersion,
          JSON.stringify(posted),
        ).toBeNull();
        expect(storedVersion(row)).toBeNull();
      }
    });

    test("a test deployment with LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX asks for the version as production does, and serves the draft notice", async () => {
      noticeApproval.approved = false;
      const on = sandbox({
        guardianScope: { residences: new SqliteResidenceRepository(db), onSandbox: true },
      });
      expect(orderGuardianNotice(on)).toMatchObject({
        id: "guardian-privacy-notice",
        version: VERSION,
      });
      const row = charterDraft();
      await bothRefuseWith(on, row, {}, "guardian_notice_required");
      await bothRefuseWith(on, row, { guardianNoticeVersion: "older" }, "guardian_notice_outdated");
      const posted = { guardianNoticeVersion: VERSION };
      const served = await adoptionMessage(on, acct(guardian.address), row.legalBodyId, {
        agentId: AGENT_ID,
        ...posted,
      });
      const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
      await expect(
        adoptAgreement(on, acct(guardian.address), row.legalBodyId, {
          agentId: AGENT_ID,
          issuedAt: served.issuedAt,
          signature,
          ...posted,
        }),
      ).resolves.toEqual({ adoptedAt: seconds() });
      expect(storedVersion(row)).toBe(VERSION);
    });

    test("on production, a draft notice is 503 legal_text_not_approved at both doors, with the version or without it, before the steps", async () => {
      noticeApproval.approved = false;
      const row = charterDraft();
      record();
      for (const posted of [{}, { guardianNoticeVersion: VERSION }])
        await bothRefuseWith(production(), row, posted, "legal_text_not_approved", 503);
      await refusedAs(() => orderGuardianNotice(production()), "legal_text_not_approved", 503);
      expect(outboxRows()).toEqual([]);
      expect(linkCount()).toBe(0);
    });

    test("the October pair asks for no version on production: with none posted, or one, both doors go past the notice to the agent and the chain, and adopt nothing, since its text has no words of adoption", async () => {
      const october = octoberProduction();
      expect(orderGuardianNotice(october)).toBeNull();
      const row = draft();
      await noWordsAtBothDoors(october, row);
      await noWordsAtBothDoors(october, row, { guardianNoticeVersion: VERSION });
      expect(storedVersion(row)).toBeUndefined();
    });
  });
});
