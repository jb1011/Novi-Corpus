/**
 * The operating agreement adoption as EIP-712 typed data: what a guardian signs to adopt the
 * agreement frozen for its order, and how that signature is checked. The message is built by the
 * server from the order and the agreement it was frozen with, never taken from the client, and the
 * signature is checked by local ECDSA recovery against the signed-in wallet.
 *
 * The database is real (in memory). Every name, company and filing number is an invention, and
 * every key is one of anvil's published test accounts.
 */
import Database from "better-sqlite3";
import { type Address, type Hex, getAddress, hashTypedData } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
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
  storedAdoptionChecks,
  verifyAdoption,
} from "../../src/legalBody/adoption";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import type { GrantSafetyDeps } from "../../src/legalBody/grantSafety";
import { grantSafetyView } from "../../src/legalBody/grantSafetyDoors";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { STATEMENT_DOMAIN_NAME } from "../../src/legalBody/statement";
import { CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1 } from "../../src/legalBody/texts/adoptionStatement";
import { LEGAL_BODY_OPERATING_AGREEMENT } from "../../src/legalBody/texts/operatingAgreement";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { addAdoptionStatementColumn, migrate, openDatabase } from "../../src/persistence/db";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import {
  type AgreementAdoption,
  SqliteLegalBodyAdoptionRepository,
} from "../../src/persistence/legalBodyAdoptionRepository";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  CHAIN_ID,
  FACTORY,
  type Signer,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  H,
  type LegalBodyStores,
  OTHER_FACTORY,
  PLACEHOLDER_ADOPTION_SIGNATURE,
  adoptFor,
  approvedCharterTexts,
  customerCompany,
  grantSafetyDepsOf,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { clearScreening } from "../helpers/screeningFixtures";

/** The guardian, and a second verified human who is not its signer. */
const guardian = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
/** The server's clock in these tests, in unix seconds, and the adoption's greatest age. */
const NOW = 1_800_000_000;
const MAX_AGE = 600;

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
afterEach(() => db.close());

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
  return rowOf(createOrder(legalBodyOrderDeps(s), guardian.address, { companyId }).id);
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
    tenantId: guardian.address,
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
    // Nor is the guardian's own signature checked for another tenant.
    const own = await signed(row, BigInt(NOW));
    await refused(
      () => verify(row, String(NOW), own.signature, { tenantId: stranger.address }),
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
      tenantId: guardian.address,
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
  test("a draft abandoned between the check of the signature and the write is refused order_closed by the read under the lock, and no row is written", async () => {
    const row = draft();
    const served = adoptionMessage(legalBodyOrderDeps(s), guardian.address, row.legalBodyId);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    // The adoption's one transaction is its write: the draft is abandoned just before it opens,
    // after the signature was checked against the draft as it stood.
    let abandoned = false;
    const deps = legalBodyOrderDeps(s, {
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
      await adoptAgreement(deps, guardian.address, row.legalBodyId, {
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
    const row = draft();
    const served = adoptionMessage(legalBodyOrderDeps(s), guardian.address, row.legalBodyId);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    const { adoptedAt } = await adoptAgreement(
      legalBodyOrderDeps(s),
      guardian.address,
      row.legalBodyId,
      { issuedAt: served.issuedAt, signature },
    );
    expect(s.adoptions.find(row.legalBodyId)?.adoptedAt).toBe(adoptedAt);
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
    expect(() => s.adoptions.insert(fresh)).toThrow();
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
      issuedAt: NOW,
      signature: PLACEHOLDER_ADOPTION_SIGNATURE,
      digest: `0x${"d".repeat(64)}` as Hex,
      adoptedAt: NOW,
      statement: null,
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
    // The words are null, or 1 to 2,000 characters of text.
    for (const statement of ["", "x".repeat(2001)]) {
      const insert = () => s.adoptions.insert({ ...valid, statement });
      expect(insert, `${statement.length} characters`).toThrow(LegalBodyInputError);
      expect(insert, `${statement.length} characters`).toThrow(
        "statement must be null or 1 to 2000 characters of text",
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
          "INSERT INTO agreement_adoptions VALUES (?, ?, 't', 'v', ?, 1, '0x01', ?, 1, 'x', NULL)",
        )
        .run(draft().legalBodyId, H("a"), guardian.address, H("b")),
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

  /** The order deps of a sandbox deployment that serves the Charter pair. */
  const charterDeps = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, ...over });

  /** A draft of the guardian on the Charter pair, with fixture `A`, for a company declared under
   *  the pair's declaration. */
  function charterDraft(): LegalBodyRecord {
    const companyId = customerCompany(s, guardian.address, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
      wordingVersion: "2026-11-draft-3",
    });
    return rowOf(
      createOrder(charterDeps(), guardian.address, { companyId, grant: structuredClone(A) }).id,
    );
  }

  /** The order's adoption through both doors, the served typed data signed as it arrives: the
   *  stored row. */
  async function adoptedThroughTheDoors(
    row: LegalBodyRecord,
    deps: LegalBodyOrderDeps,
  ): Promise<AgreementAdoption> {
    const served = adoptionMessage(deps, guardian.address, row.legalBodyId);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    const answer = await adoptAgreement(deps, guardian.address, row.legalBodyId, {
      issuedAt: served.issuedAt,
      signature,
    });
    expect(answer).toEqual({ adoptedAt: expect.any(Number) });
    const stored = s.adoptions.find(row.legalBodyId);
    if (stored === undefined) throw new Error(`order ${row.legalBodyId}: no adoption stored`);
    expect(stored.adoptedAt).toBe(answer.adoptedAt);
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

  test("the form follows the text the order was frozen with", () => {
    const row = charterDraft();
    expect(buildAdoptionMessage(row, frozenOf(row), 1n).statement).toBe(SENTENCE);
    const { typedData } = adoptionMessage(charterDeps(), guardian.address, row.legalBodyId);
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
    const served = adoptionMessage(legalBodyOrderDeps(s), guardian.address, october.legalBodyId);
    expect(served.typedData).toStrictEqual({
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
        issuedAt: served.issuedAt,
      },
    });
    expect(Object.keys(served.typedData)).toEqual(["domain", "types", "primaryType", "message"]);
    expect(Object.keys(served.typedData.types)).toEqual([
      "EIP712Domain",
      "OperatingAgreementAdoption",
    ]);
    expect(Object.keys(served.typedData.message)).toEqual(SIX_KEYS);
  });

  test("a round trip in words", async () => {
    const row = charterDraft();
    const stored = await adoptedThroughTheDoors(row, charterDeps());
    expect(stored.statement).toBe(SENTENCE);
    expect(stored.digest).toBe(
      adoptionDigest(
        CHAIN_ID,
        FACTORY,
        buildAdoptionMessage(row, frozenOf(row), BigInt(stored.issuedAt)),
      ),
    );
  });

  /** A signature the doors must refuse: the order, the deps of its deployment, and the typed data
   *  its guardian signed instead of the served one. */
  type OtherForm = (issuedAt: bigint) => {
    row: LegalBodyRecord;
    deps: LegalBodyOrderDeps;
    typedData: object;
  };
  const otherForms: [string, OtherForm][] = [
    [
      "the six-field form of the same values, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const m = { ...buildAdoptionMessage(row, frozenOf(row), issuedAt), statement: null };
        return { row, deps: charterDeps(), typedData: adoptionTypedDataWire(CHAIN_ID, FACTORY, m) };
      },
    ],
    [
      "the form with words, one character of the sentence changed, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const m = { ...buildAdoptionMessage(row, frozenOf(row), issuedAt), statement: OTHER_WORDS };
        return { row, deps: charterDeps(), typedData: adoptionTypedDataWire(CHAIN_ID, FACTORY, m) };
      },
    ],
    [
      "the form with words under the primary type name OperatingAgreementAdoption, on the Charter",
      (issuedAt) => {
        const row = charterDraft();
        const { domain, types, message } = adoptionTypedDataWire(
          CHAIN_ID,
          FACTORY,
          buildAdoptionMessage(row, frozenOf(row), issuedAt),
        );
        const typedData = {
          domain,
          types: {
            EIP712Domain: types.EIP712Domain,
            OperatingAgreementAdoption: CHARTER_ADOPTION_FIELDS,
          },
          primaryType: "OperatingAgreementAdoption",
          message,
        };
        return { row, deps: charterDeps(), typedData };
      },
    ],
    [
      "the form with words, on the October pair",
      (issuedAt) => {
        const row = draft();
        const m = { ...buildAdoptionMessage(row, frozenOf(row), issuedAt), statement: SENTENCE };
        return {
          row,
          deps: legalBodyOrderDeps(s),
          typedData: adoptionTypedDataWire(CHAIN_ID, FACTORY, m),
        };
      },
    ],
  ];
  test.each(otherForms)(
    "an adoption signed in another form or in other words is not valid: %s",
    async (_name, make) => {
      const issuedAt = BigInt(Math.floor(Date.now() / 1000));
      const { row, deps, typedData } = make(issuedAt);
      const signature = (await guardian.signTypedData(asReceived(typedData))) as Hex;
      await refused(
        () =>
          adoptAgreement(deps, guardian.address, row.legalBodyId, {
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
    const inWords = await adoptedThroughTheDoors(charterDraft(), charterDeps());
    const october = await adoptedThroughTheDoors(draft(), legalBodyOrderDeps(s));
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

      const columns = (
        old.prepare("PRAGMA table_info(agreement_adoptions)").all() as { name: string }[]
      ).map((c) => c.name);
      expect(columns.filter((name) => name === "statement")).toEqual(["statement"]);
      expect(new SqliteLegalBodyAdoptionRepository(old).find("lb_before")?.statement).toBeNull();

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

describe("the notice before a grant is served for signature", () => {
  /** The Guardian's recorded address, the one it replaces, and the database's own clock. */
  const ADDRESS = "guardian.one@example.test";
  const OLD_ADDRESS = "guardian.old@example.test";

  /** The server's clock in milliseconds, which the outbox writes with too: it starts at the real
   *  time, the one a draft is stamped with, and each test moves it. */
  let clock: number;
  let outbox: SqliteEmailOutbox;
  let emails: SqliteGuardianEmailRepository;
  let safety: GrantSafetyDeps;

  beforeEach(() => {
    clock = Date.now();
    outbox = new SqliteEmailOutbox(db, { now: () => clock });
    emails = new SqliteGuardianEmailRepository(db);
    safety = grantSafetyDepsOf(db, outbox);
  });

  const seconds = () => Math.floor(clock / 1000);

  /** The order deps of a production deployment that serves the Charter pair (its agreement copied
   *  as approved), with an email system, on this test's clock. */
  const production = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, {
      environment: "production",
      texts: approvedCharterTexts(),
      grantSafety: safety,
      now: () => clock,
      ...over,
    });

  /** The same on a test deployment, which serves the Charter pair as a draft. */
  const sandbox = (over: Partial<LegalBodyOrderDeps> = {}) =>
    legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      grantSafety: safety,
      now: () => clock,
      ...over,
    });

  /** A draft of the guardian on the Charter pair with grant `A`, placed through the order door of
   *  a test deployment (the production door needs the identity record), for its own company, with
   *  room for a few open orders. */
  function charterDraft(): LegalBodyRecord {
    const companyId = customerCompany(s, guardian.address, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
      wordingVersion: "2026-11-draft-3",
    });
    const orderDoor = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, maxOpenPerTenant: 10 });
    return rowOf(
      createOrder(orderDoor, guardian.address, { companyId, grant: structuredClone(A) }).id,
    );
  }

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

  /** The guardian's signature of the order's adoption issued at `issuedAt`. */
  async function signedAt(row: LegalBodyRecord, issuedAt: number) {
    const { signature } = await signed(row, BigInt(issuedAt));
    return { issuedAt: String(issuedAt), signature };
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
   *  of a message issued now. */
  async function bothRefuse(
    deps: LegalBodyOrderDeps,
    row: LegalBodyRecord,
    code: string,
    status = 409,
  ): Promise<void> {
    await refusedAs(() => adoptionMessage(deps, guardian.address, row.legalBodyId), code, status);
    const posted = await signedAt(row, seconds());
    await refusedAs(
      () => adoptAgreement(deps, guardian.address, row.legalBodyId, posted),
      code,
      status,
    );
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
    const early = await signedAt(row, seconds());
    await refusedAs(
      () => adoptAgreement(production(), guardian.address, row.legalBodyId, early),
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
    const served = adoptionMessage(production(), guardian.address, row.legalBodyId);
    expect(served.issuedAt).toBe(String(seconds()));
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    const answer = await adoptAgreement(production(), guardian.address, row.legalBodyId, {
      issuedAt: served.issuedAt,
      signature,
    });
    expect(answer).toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.adoptedAt).toBe(seconds());

    // The adoption's event keeps its one field; the note beside it names the notice's row and
    // the second the provider took it.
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
      noticeEmailId: sentRow.emailId,
      noticeSentAt: sentAt,
    });
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "sent" }]);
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
    const view = grantSafetyView(production(), guardian.address, row.legalBodyId);
    expect(view.notice).toMatchObject({ required: true, status: "sent", sentAt });
    expect(view.ready).toBe(true);
    clock += 1_000;
    expect(adoptionMessage(production(), guardian.address, row.legalBodyId).issuedAt).toBe(
      String(seconds()),
    );
    // The acting door holds the time to that send, and stores the adoption with its note.
    await expect(
      adoptAgreement(production(), guardian.address, row.legalBodyId, await signedAt(row, sentAt)),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toEqual([
      { act: "grant_safety", noticeEmailId: sentRow.emailId, noticeSentAt: sentAt },
    ]);
  });

  test("the email to the replaced address is waited for while it is on its way: both doors answer grant_notice_pending though the recorded one's is sent, then serve, the time held to the later send; the view at each step", async () => {
    const row = charterDraft();
    record(OLD_ADDRESS);
    clock += 1_000;
    // A change inside the seven days' reach: the notice goes to the new address and the replaced one.
    record();
    const view = () => grantSafetyView(production(), guardian.address, row.legalBodyId);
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
    expect(adoptionMessage(production(), guardian.address, row.legalBodyId).issuedAt).toBe(
      String(seconds()),
    );
    // An issuedAt one second before the later send is stale, though after the first; the same
    // second is taken, and the note names the recorded address's row with the later second.
    await refused(
      async () =>
        adoptAgreement(
          production(),
          guardian.address,
          row.legalBodyId,
          await signedAt(row, laterAt - 1),
        ),
      "adoption_stale",
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    await expect(
      adoptAgreement(production(), guardian.address, row.legalBodyId, await signedAt(row, laterAt)),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(laterAt);
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toEqual([
      { act: "grant_safety", noticeEmailId: first.emailId, noticeSentAt: laterAt },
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
          guardian.address,
          row.legalBodyId,
          await signedAt(row, sentAt - 1),
        ),
      "adoption_stale",
    );
    expect(s.adoptions.find(row.legalBodyId)).toBeUndefined();
    expect(safetyNotes(row.legalBodyId)).toEqual([]);

    const answer = await adoptAgreement(
      production(),
      guardian.address,
      row.legalBodyId,
      await signedAt(row, sentAt),
    );
    expect(answer).toEqual({ adoptedAt: seconds() });
    expect(s.adoptions.find(row.legalBodyId)?.issuedAt).toBe(sentAt);
    expect(safetyNotes(row.legalBodyId).map((e) => e.detail)).toEqual([
      { act: "grant_safety", noticeEmailId: sentRow.emailId, noticeSentAt: sentAt },
    ]);
  });

  test("a draft adopted, then the address changed: the message door serves with no new notice and no new link, and the view reads ready", async () => {
    const row = charterDraft();
    record(OLD_ADDRESS);
    await bothRefuse(production(), row, "grant_notice_pending");
    clock += 1_000;
    await deliver();
    clock += 1_000;
    const served = adoptionMessage(production(), guardian.address, row.legalBodyId);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(production(), guardian.address, row.legalBodyId, {
        issuedAt: served.issuedAt,
        signature,
      }),
    ).resolves.toEqual({ adoptedAt: seconds() });

    // The address changes after the adoption: its next version has no notice of this draft.
    clock += 60_000;
    record();
    const rows = outboxRows();
    const links = linkCount();
    expect(adoptionMessage(production(), guardian.address, row.legalBodyId).issuedAt).toBe(
      String(seconds()),
    );
    expect(outboxRows()).toEqual(rows);
    expect(linkCount()).toBe(links);
    const view = grantSafetyView(production(), guardian.address, row.legalBodyId);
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
      grantSafetyView(production({ adoptions: otherHash }), guardian.address, row.legalBodyId)
        .ready,
    ).toBe(false);
    await refusedAs(
      () =>
        adoptionMessage(production({ adoptions: otherHash }), guardian.address, row.legalBodyId),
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
      adoptAgreement(production(), guardian.address, row.legalBodyId, posted),
    ).resolves.toEqual({ adoptedAt });
    expect(outboxRows()).toEqual([]);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("an order whose agreement takes no grant passes both doors with no step, on production too", async () => {
    const row = draft();
    const october = legalBodyOrderDeps(s, {
      environment: "production",
      texts: legalTextsWithStatus({ agreement: "approved" }),
      grantSafety: safety,
      now: () => clock,
    });
    const served = adoptionMessage(october, guardian.address, row.legalBodyId);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(october, guardian.address, row.legalBodyId, {
        issuedAt: served.issuedAt,
        signature,
      }),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(outboxRows()).toEqual([]);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);
  });

  test("on a test deployment with an email system, the message door queues the notice and serves at once; the acting door does not look", async () => {
    // With no address recorded: served, and nothing queued.
    const unrecorded = charterDraft();
    expect(adoptionMessage(sandbox(), guardian.address, unrecorded.legalBodyId).issuedAt).toBe(
      String(seconds()),
    );
    expect(outboxRows()).toEqual([]);

    record();
    // The acting door alone queues nothing, and stores the adoption.
    const direct = charterDraft();
    await expect(
      adoptAgreement(
        sandbox(),
        guardian.address,
        direct.legalBodyId,
        await signedAt(direct, seconds()),
      ),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(outboxRows()).toEqual([]);

    // The message door queues the notice and serves the message without waiting for it; the
    // adoption is stored while the notice still waits, with no note.
    const row = charterDraft();
    const served = adoptionMessage(sandbox(), guardian.address, row.legalBodyId);
    const key = grantSignatureNoticeIdempotencyKey(row.publicId, 1);
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(sandbox(), guardian.address, row.legalBodyId, {
        issuedAt: served.issuedAt,
        signature,
      }),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(outboxRows()).toEqual([{ idempotency_key: key, status: "pending" }]);
    expect(safetyNotes(row.legalBodyId)).toEqual([]);

    // With no email system at all: served, nothing queued.
    const quiet = charterDraft();
    expect(
      adoptionMessage(
        sandbox({ grantSafety: grantSafetyDepsOf(db, undefined) }),
        guardian.address,
        quiet.legalBodyId,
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
    expect(adoptionMessage(on, guardian.address, row.legalBodyId).issuedAt).toBe(String(seconds()));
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
    expect(adoptionMessage(production(), guardian.address, row.legalBodyId).issuedAt).toBe(
      String(seconds()),
    );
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
    expect(adoptionMessage(sandbox(), guardian.address, unwired.legalBodyId).issuedAt).toBe(
      String(seconds()),
    );
    const off = {
      ...clearScreening(db, () => clock),
      environment: "sandbox" as const,
      enforce: false,
    };
    const switchedOff = charterDraft();
    expect(
      adoptionMessage(sandbox({ screening: off }), guardian.address, switchedOff.legalBodyId)
        .issuedAt,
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

  test("a held account whose agreement takes no grant passes both doors as before, on production too", async () => {
    const row = draft();
    holdUnderReview();
    const october = legalBodyOrderDeps(s, {
      environment: "production",
      texts: legalTextsWithStatus({ agreement: "approved" }),
      grantSafety: safety,
      now: () => clock,
    });
    const served = adoptionMessage(october, guardian.address, row.legalBodyId);
    const signature = (await guardian.signTypedData(asReceived(served.typedData))) as Hex;
    await expect(
      adoptAgreement(october, guardian.address, row.legalBodyId, {
        issuedAt: served.issuedAt,
        signature,
      }),
    ).resolves.toEqual({ adoptedAt: seconds() });
    expect(outboxRows()).toEqual([]);
  });
});
