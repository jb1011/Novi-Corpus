/**
 * What the Guardian signs to narrow or revoke a grant: the two fixed statements, the two EIP-712
 * messages the server builds (never the client), their digest, the check of a posted signature and
 * the check of a stored change, made again from its row at every read.
 *
 * The keys are made in the test (`generatePrivateKey`); a stored change is written through the
 * repository of a real in-memory database, so its row holds what the doors will write (lower-case
 * hex, the Guardian in lower case). Every name, company and filing number is an invention, and every
 * amount of the grants a made-up fixture (`grantFixtures.ts`).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import {
  type Address,
  type Hex,
  concat,
  encodeAbiParameters,
  getAddress,
  hashTypedData,
  keccak256,
  toHex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ApiError } from "../../src/errors";
import { ADOPTION_DOMAIN_NAME, ADOPTION_MAX_AHEAD_SECONDS } from "../../src/legalBody/adoption";
import { type Grant, type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import {
  GRANT_CHANGE_DOMAIN_NAME,
  GRANT_CHANGE_DOMAIN_VERSION,
  GRANT_CHANGE_MAX_AHEAD_SECONDS,
  GRANT_NARROWING_FIELDS,
  GRANT_NARROWING_PRIMARY_TYPE,
  GRANT_REVOCATION_FIELDS,
  GRANT_REVOCATION_PRIMARY_TYPE,
  type GrantChangeBody,
  type GrantChangeMessage,
  type GrantChangeSubject,
  buildGrantNarrowingMessage,
  buildGrantRevocationMessage,
  grantChangeDigest,
  grantChangeDomain,
  grantChangeTypedDataWire,
  storedGrantChangeChecks,
  storedGrantChangeMessage,
  verifyGrantChange,
} from "../../src/legalBody/grantChange";
import { createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { STATEMENT_DOMAIN_NAME } from "../../src/legalBody/statement";
import {
  GRANT_CHANGE_STATEMENTS,
  GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1,
  GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1,
} from "../../src/legalBody/texts/grantChangeStatement";
import {
  type CharterGrantChangeRow,
  SqliteCharterGrantChangeRepository,
} from "../../src/persistence/charterGrantChangeRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { legacyCaller } from "../helpers/accounts";
import { CHAIN_ID, FACTORY, recordHuman } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  BODY,
  H,
  type LegalBodyStores,
  OTHER_FACTORY,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

/** The Guardian, and a second key that is not its signer: both made for this run. */
const guardian = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
type Signer = typeof guardian;
/** The server's clock in these tests, in unix seconds, and the deployment's greatest age. */
const NOW = 1_800_000_000;
const MAX_AGE = 600;
/** A legal body's public id of the right shape, another one, another legal body's row id, and
 *  another legal body's contract. */
const PUBLIC_ID = "00000000-0000-4000-8000-0000000000a1";
const OTHER_PUBLIC_ID = "00000000-0000-4000-8000-0000000000a2";
const OTHER_ORDER = "lb_00000000-0000-4000-8000-000000000002";
const OTHER_BODY = getAddress("0x00000000000000000000000000000000000b0d1f");

/** The grant as adopted, and two narrowings of it: counterparties restricted, then an end set. */
const NARROWED: GrantChoices = { ...A, counterparties: "active_legal_body" };
const NARROWED_AGAIN: GrantChoices = { ...NARROWED, endsOn: "2027-06-30" };
const v1 = buildGrant(A, { number: 1, version: 1 });
const v2 = buildGrant(NARROWED, { number: 1, version: 2 });
const v3 = buildGrant(NARROWED_AGAIN, { number: 1, version: 3 });

/** The wire form as a wallet receives it: JSON, signed as it arrives. */
const asReceived = (wire: object) => JSON.parse(JSON.stringify(wire));

/** Version 1 of grant 1 of the test's legal body, changed by the Guardian. */
const subjectOf = (over: Partial<GrantChangeSubject> = {}): GrantChangeSubject => ({
  legalBody: BODY,
  publicId: PUBLIC_ID,
  grantNumber: 1,
  fromVersion: 1,
  fromDigest: v1.digest,
  guardian: guardian.address,
  ...over,
});

/** The message of a narrowing to version 2 (a `toDigest`) or of a revocation (null), at `issuedAt`. */
function messageOf(
  toDigest: Hex | null,
  issuedAt: bigint,
  over: Partial<GrantChangeSubject> = {},
): GrantChangeMessage {
  const subject = subjectOf(over);
  return toDigest === null
    ? buildGrantRevocationMessage({ ...subject, issuedAt })
    : buildGrantNarrowingMessage({ ...subject, toDigest, issuedAt });
}

/** `message` signed as a wallet signs the served typed data. */
async function signedBy(
  signer: Signer,
  message: GrantChangeMessage,
  domain: { chainId: number; factory: Address } = { chainId: CHAIN_ID, factory: FACTORY },
): Promise<Hex> {
  const wire = grantChangeTypedDataWire(domain.chainId, domain.factory, message);
  return (await signer.signTypedData(asReceived(wire))) as Hex;
}

/** `verifyGrantChange` of a change of the test's subject on this test's deployment and clock. */
function verify(
  toDigest: Hex | null,
  issuedAt: string,
  signature: Hex,
  over: Partial<Parameters<typeof verifyGrantChange>[0]> = {},
) {
  return verifyGrantChange({
    chainId: CHAIN_ID,
    factory: FACTORY,
    subject: subjectOf(),
    toDigest,
    issuedAt,
    signature,
    nowSec: NOW,
    maxAgeSec: MAX_AGE,
    ...over,
  });
}

async function refused(run: () => Promise<unknown>, code: string, label = code): Promise<void> {
  let caught: unknown;
  try {
    await run();
  } catch (err) {
    caught = err;
  }
  expect(caught, `${label}: expected the refusal ${code}`).toBeInstanceOf(ApiError);
  const err = caught as ApiError;
  expect(err.code, label).toBe(code);
  expect(err.status, label).toBe(400);
  expect(err.message, label).toBe(LEGAL_BODY_SENTENCES[code]);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

describe("the words", () => {
  test("the words of a narrowing, character for character", () => {
    const s = GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1;
    expect(s).toBe(
      "As the Guardian, I narrow the grant named in this message to the version named in this message, under section 5.8 of the Legal Body Charter of the Legal Body named in this message. I understand that the narrowing takes effect when Novi Corpus publishes it in its record, that it does not undo an act that was within the grant when it was made, and that widening the grant again is an amendment of the Charter under section 5.3(b).",
    );
    expect(s).toHaveLength(430);
    expect(sha256(s)).toBe("d23360835b96d656e8ee4459c4de4e1a23af075f574d8a6570fab6d47c5e7217");
    expect(s).toMatch(/^[\x20-\x7e]+$/);
    expect(s).not.toMatch(/[{}]/);
  });

  test("the words of a revocation, character for character", () => {
    const s = GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1;
    expect(s).toBe(
      "As the Guardian, I revoke the grant named in this message, under section 5.8 of the Legal Body Charter of the Legal Body named in this message. I understand that the revocation takes effect when Novi Corpus publishes it in its record, that it does not undo an act that was within the grant when it was made, and that giving the agent authority again is an amendment of the Charter under section 5.3(b).",
    );
    expect(s).toHaveLength(402);
    expect(sha256(s)).toBe("c645bb6660542e0d7f0ded32dac6918e1ac82e6c65cf9698d54025def10f904c");
    expect(s).toMatch(/^[\x20-\x7e]+$/);
    expect(s).not.toMatch(/[{}]/);
  });

  test("each kind of change is signed in its own words", () => {
    // Before a later wording replaces either entry, the stored check (`storedGrantChangeMessage`,
    // `grantChange.ts`) must first accept the earlier words for the rows signed under them; until
    // it does, every stored change of that kind reads `change_not_signed`.
    expect(GRANT_CHANGE_STATEMENTS).toEqual({
      narrowed: GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1,
      revoked: GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1,
    });
    expect(Object.isFrozen(GRANT_CHANGE_STATEMENTS)).toBe(true);
  });
});

describe("the typed data", () => {
  /** The type strings: the two messages field by field. */
  const NARROWING_TYPE =
    "GrantNarrowing(string statement,address legalBody,string publicId,uint256 grantNumber,uint256 fromVersion,bytes32 fromDigest,uint256 toVersion,bytes32 toDigest,address guardian,uint256 issuedAt)";
  const REVOCATION_TYPE =
    "GrantRevocation(string statement,address legalBody,string publicId,uint256 grantNumber,uint256 fromVersion,bytes32 fromDigest,address guardian,uint256 issuedAt)";
  const DOMAIN_TYPE =
    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)";
  const word = (s: string) => keccak256(toHex(s));

  /** The EIP-712 digest of `m`, worked out by hand from the type strings above: what a
   *  counterparty recomputes from the record without this code. */
  function byHand(m: GrantChangeMessage, chainId: number, factory: Address): Hex {
    const domain = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "address" },
        ],
        [word(DOMAIN_TYPE), word("Novi Corpus Grant Change"), word("1"), BigInt(chainId), factory],
      ),
    );
    const head = [
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "address" },
      { type: "bytes32" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
    ] as const;
    const struct =
      m.kind === "narrowed"
        ? keccak256(
            encodeAbiParameters(
              [
                ...head,
                { type: "uint256" },
                { type: "bytes32" },
                { type: "address" },
                { type: "uint256" },
              ],
              [
                word(NARROWING_TYPE),
                word(m.statement),
                m.legalBody,
                word(m.publicId),
                BigInt(m.grantNumber),
                BigInt(m.fromVersion),
                m.fromDigest,
                BigInt(m.toVersion),
                m.toDigest,
                m.guardian,
                m.issuedAt,
              ],
            ),
          )
        : keccak256(
            encodeAbiParameters(
              [...head, { type: "address" }, { type: "uint256" }],
              [
                word(REVOCATION_TYPE),
                word(m.statement),
                m.legalBody,
                word(m.publicId),
                BigInt(m.grantNumber),
                BigInt(m.fromVersion),
                m.fromDigest,
                m.guardian,
                m.issuedAt,
              ],
            ),
          );
    return keccak256(concat(["0x1901", domain, struct]));
  }

  test("the domain is the grant change's own: its name, its version, the chain and the factory", () => {
    expect(GRANT_CHANGE_DOMAIN_NAME).toBe("Novi Corpus Grant Change");
    expect(GRANT_CHANGE_DOMAIN_VERSION).toBe("1");
    expect(GRANT_CHANGE_DOMAIN_NAME).not.toBe(ADOPTION_DOMAIN_NAME);
    expect(GRANT_CHANGE_DOMAIN_NAME).not.toBe(STATEMENT_DOMAIN_NAME);
    expect(grantChangeDomain(CHAIN_ID, FACTORY)).toEqual({
      name: "Novi Corpus Grant Change",
      version: "1",
      chainId: CHAIN_ID,
      verifyingContract: FACTORY,
    });
  });

  test("the two primary types and their fields, in the order of their type strings", () => {
    expect(GRANT_NARROWING_PRIMARY_TYPE).toBe("GrantNarrowing");
    expect(GRANT_REVOCATION_PRIMARY_TYPE).toBe("GrantRevocation");
    // The order is the type string's: a field moved changes the digest a wallet signs.
    expect(GRANT_NARROWING_FIELDS).toEqual([
      { name: "statement", type: "string" },
      { name: "legalBody", type: "address" },
      { name: "publicId", type: "string" },
      { name: "grantNumber", type: "uint256" },
      { name: "fromVersion", type: "uint256" },
      { name: "fromDigest", type: "bytes32" },
      { name: "toVersion", type: "uint256" },
      { name: "toDigest", type: "bytes32" },
      { name: "guardian", type: "address" },
      { name: "issuedAt", type: "uint256" },
    ]);
    expect(GRANT_REVOCATION_FIELDS).toEqual([
      { name: "statement", type: "string" },
      { name: "legalBody", type: "address" },
      { name: "publicId", type: "string" },
      { name: "grantNumber", type: "uint256" },
      { name: "fromVersion", type: "uint256" },
      { name: "fromDigest", type: "bytes32" },
      { name: "guardian", type: "address" },
      { name: "issuedAt", type: "uint256" },
    ]);
  });

  test("a narrowing message: its words, the body, its public id, the grant, the version it changes and the next, the Guardian, the time", () => {
    const lower = {
      legalBody: BODY.toLowerCase() as Address,
      guardian: guardian.address.toLowerCase() as Address,
      fromDigest: v1.digest.toUpperCase().replace("0X", "0x") as Hex,
    };
    const m = buildGrantNarrowingMessage({
      ...subjectOf(lower),
      toDigest: v2.digest,
      issuedAt: BigInt(NOW),
    });
    expect(m).toStrictEqual({
      kind: "narrowed",
      statement: GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1,
      legalBody: BODY,
      publicId: PUBLIC_ID,
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      toVersion: 2,
      toDigest: v2.digest,
      guardian: getAddress(guardian.address),
      issuedAt: BigInt(NOW),
    });
    // The version a narrowing makes is always the next one.
    const later = buildGrantNarrowingMessage({
      ...subjectOf({ fromVersion: 2, fromDigest: v2.digest }),
      toDigest: v3.digest,
      issuedAt: BigInt(NOW),
    });
    expect([later.fromVersion, later.toVersion]).toEqual([2, 3]);
  });

  test("a revocation message: its words, the body, its public id, the grant, the version it changes, the Guardian, the time", () => {
    const m = buildGrantRevocationMessage({ ...subjectOf(), issuedAt: BigInt(NOW) });
    expect(m).toStrictEqual({
      kind: "revoked",
      statement: GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1,
      legalBody: BODY,
      publicId: PUBLIC_ID,
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      guardian: getAddress(guardian.address),
      issuedAt: BigInt(NOW),
    });
  });

  test.each([
    ["narrowing", v2.digest],
    ["revocation", null],
  ])(
    "the wire form of a %s is JSON-safe, declares EIP712Domain, and a wallet signing it as it arrives signs grantChangeDigest",
    (_kind, toDigest) => {
      const m = messageOf(toDigest, BigInt(NOW));
      const wire = grantChangeTypedDataWire(CHAIN_ID, FACTORY, m);
      expect(Object.keys(wire)).toEqual(["domain", "types", "primaryType", "message"]);
      expect(wire.domain).toEqual(grantChangeDomain(CHAIN_ID, FACTORY));
      expect(wire.types.EIP712Domain.map((f) => f.name)).toEqual([
        "name",
        "version",
        "chainId",
        "verifyingContract",
      ]);
      const fields = toDigest === null ? GRANT_REVOCATION_FIELDS : GRANT_NARROWING_FIELDS;
      const primaryType =
        toDigest === null ? GRANT_REVOCATION_PRIMARY_TYPE : GRANT_NARROWING_PRIMARY_TYPE;
      expect(wire.primaryType).toBe(primaryType);
      expect(Object.keys(wire.types)).toEqual(["EIP712Domain", primaryType]);
      expect((wire.types as Record<string, unknown>)[primaryType]).toEqual(fields);
      // The message holds exactly the signed fields, in the type string's order.
      expect(Object.keys(wire.message)).toEqual(fields.map((f) => f.name));
      expect(wire.message.issuedAt).toBe(String(NOW));
      expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
      expect(hashTypedData(asReceived(wire))).toBe(grantChangeDigest(CHAIN_ID, FACTORY, m));
    },
  );

  test("the digest is the one worked out by hand from the two type strings, on any chain and factory", () => {
    for (const toDigest of [v2.digest, null]) {
      const m = messageOf(toDigest, BigInt(NOW));
      expect(grantChangeDigest(CHAIN_ID, FACTORY, m)).toBe(byHand(m, CHAIN_ID, FACTORY));
      expect(grantChangeDigest(CHAIN_ID + 1, OTHER_FACTORY, m)).toBe(
        byHand(m, CHAIN_ID + 1, OTHER_FACTORY),
      );
    }
  });

  test("the golden: the digests of a narrowing and a revocation of made-up values", () => {
    // A made-up public id, body and time; the Guardian is anvil's published account 2; the digests of
    // the two versions are made of one repeated digit.
    const subject: GrantChangeSubject = {
      legalBody: BODY,
      publicId: PUBLIC_ID,
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: H("1"),
      guardian: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    };
    const narrowing = buildGrantNarrowingMessage({
      ...subject,
      toDigest: H("2"),
      issuedAt: 1_800_000_000n,
    });
    const revocation = buildGrantRevocationMessage({ ...subject, issuedAt: 1_800_000_000n });
    expect(grantChangeDigest(CHAIN_ID, FACTORY, narrowing)).toBe(
      "0xcf83668e82a93af688633764b47e6d40092c3049cc6fedff18b3f53ac2c478e1",
    );
    expect(grantChangeDigest(CHAIN_ID, FACTORY, revocation)).toBe(
      "0x74f1a8cff7e739df8d5d21f4dd02856ca09507227afc2b3db4aacb6a57073280",
    );
  });

  test("a narrowing and a revocation of the same version are two different digests", () => {
    const narrowing = messageOf(v2.digest, BigInt(NOW));
    const revocation = messageOf(null, BigInt(NOW));
    expect(grantChangeDigest(CHAIN_ID, FACTORY, narrowing)).not.toBe(
      grantChangeDigest(CHAIN_ID, FACTORY, revocation),
    );
  });
});

describe("verifyGrantChange", () => {
  test.each([
    ["narrowing", v2.digest],
    ["revocation", null],
  ])(
    "a round trip, a %s: the Guardian signs the typed data, and the check answers the message and its digest",
    async (_kind, toDigest) => {
      const message = messageOf(toDigest, BigInt(NOW));
      const signature = await signedBy(guardian, message);
      expect(await verify(toDigest, String(NOW), signature)).toEqual({
        message,
        digest: grantChangeDigest(CHAIN_ID, FACTORY, message),
        signer: { kind: "key", key: guardian.address },
      });
    },
  );

  test("a good signature comes back with its signer: a key's, the address that signed", async () => {
    for (const toDigest of [v2.digest, null]) {
      const signature = await signedBy(guardian, messageOf(toDigest, BigInt(NOW)));
      const { signer } = await verify(toDigest, String(NOW), signature);
      expect(signer, String(toDigest)).toEqual({ kind: "key", key: guardian.address });
      // Read from the signature, not from the subject: one that names the Guardian in lower case
      // makes the same digest, and the signer is still the address the recovery answers.
      const subject = subjectOf({ guardian: guardian.address.toLowerCase() as Address });
      const found = await verify(toDigest, String(NOW), signature, { subject });
      expect(found.signer, String(toDigest)).toEqual({ kind: "key", key: guardian.address });
    }
  });

  test("the time window is the adoption's: from the greatest age before the clock to 60 seconds after it", async () => {
    expect(GRANT_CHANGE_MAX_AHEAD_SECONDS).toBe(ADOPTION_MAX_AHEAD_SECONDS);
    for (const at of [NOW - MAX_AGE, NOW, NOW + 60]) {
      const signature = await signedBy(guardian, messageOf(v2.digest, BigInt(at)));
      await expect(verify(v2.digest, String(at), signature)).resolves.toHaveProperty("digest");
    }
    for (const at of [NOW - MAX_AGE - 1, NOW + 61, 1]) {
      const signature = await signedBy(guardian, messageOf(v2.digest, BigInt(at)));
      await refused(() => verify(v2.digest, String(at), signature), "grant_change_expired");
    }
    // The greatest age is the deployment's setting.
    const signature = await signedBy(guardian, messageOf(null, BigInt(NOW - 700)));
    await refused(() => verify(null, String(NOW - 700), signature), "grant_change_expired");
    await expect(
      verify(null, String(NOW - 700), signature, { maxAgeSec: 700 }),
    ).resolves.toHaveProperty("digest");
  });

  test("another key's signature of the same message is not valid", async () => {
    for (const toDigest of [v2.digest, null]) {
      const signature = await signedBy(stranger, messageOf(toDigest, BigInt(NOW)));
      await refused(() => verify(toDigest, String(NOW), signature), "grant_change_not_valid");
    }
    // Nor is the Guardian's own signature valid for a body whose Guardian is another wallet.
    const own = await signedBy(guardian, messageOf(v2.digest, BigInt(NOW)));
    await refused(
      () =>
        verify(v2.digest, String(NOW), own, {
          subject: subjectOf({ guardian: stranger.address }),
        }),
      "grant_change_not_valid",
    );
  });

  test("a signature over another message is not valid: the other kind, another body, public id, grant, version, digest, chain or factory", async () => {
    const at = BigInt(NOW);
    const others: [string, Hex | null, Hex][] = [
      [
        "a revocation posted as the narrowing",
        v2.digest,
        await signedBy(guardian, messageOf(null, at)),
      ],
      [
        "a narrowing posted as the revocation",
        null,
        await signedBy(guardian, messageOf(v2.digest, at)),
      ],
      [
        "another legal body",
        v2.digest,
        await signedBy(guardian, messageOf(v2.digest, at, { legalBody: OTHER_BODY })),
      ],
      [
        "another public id",
        v2.digest,
        await signedBy(guardian, messageOf(v2.digest, at, { publicId: OTHER_PUBLIC_ID })),
      ],
      [
        "another grant",
        v2.digest,
        await signedBy(guardian, messageOf(v2.digest, at, { grantNumber: 2 })),
      ],
      ["another version", null, await signedBy(guardian, messageOf(null, at, { fromVersion: 2 }))],
      [
        "another digest of the version changed",
        null,
        await signedBy(guardian, messageOf(null, at, { fromDigest: H("a") })),
      ],
      ["another version made", v2.digest, await signedBy(guardian, messageOf(v3.digest, at))],
      [
        "another chain",
        v2.digest,
        await signedBy(guardian, messageOf(v2.digest, at), {
          chainId: CHAIN_ID + 1,
          factory: FACTORY,
        }),
      ],
      [
        "another factory",
        null,
        await signedBy(guardian, messageOf(null, at), {
          chainId: CHAIN_ID,
          factory: OTHER_FACTORY,
        }),
      ],
    ];
    for (const [name, toDigest, signature] of others)
      await refused(() => verify(toDigest, String(NOW), signature), "grant_change_not_valid", name);
  });

  test("a message signed in other words is not valid", async () => {
    const m = messageOf(null, BigInt(NOW));
    const signature = await signedBy(guardian, {
      ...m,
      statement: `${m.statement.slice(0, -1)}!`,
    });
    await refused(() => verify(null, String(NOW), signature), "grant_change_not_valid");
  });

  test("a signature that is not 65 bytes of hex is not valid", async () => {
    const signature = await signedBy(guardian, messageOf(v2.digest, BigInt(NOW)));
    for (const bad of [
      "0x",
      signature.slice(0, -2),
      `${signature}00`,
      `0x${"zz".repeat(65)}`,
      signature.slice(2),
      // r and s out of range: 65 bytes that recover nothing.
      `0x${"ff".repeat(64)}1b`,
      // a v that is no recovery bit.
      `${signature.slice(0, -2)}05`,
    ])
      await refused(() => verify(v2.digest, String(NOW), bad as Hex), "grant_change_not_valid");
    await refused(
      () => verify(v2.digest, String(NOW), 42 as unknown as Hex),
      "grant_change_not_valid",
    );
  });

  test("an issuedAt that is not a whole number of seconds in canonical decimal is not valid", async () => {
    const signature = await signedBy(guardian, messageOf(v2.digest, BigInt(NOW)));
    for (const bad of ["", "0x6b49d200", `0${NOW}`, `${NOW}.0`, `-${NOW}`, ` ${NOW}`, "1e9"])
      await refused(() => verify(v2.digest, bad, signature), "grant_change_not_valid");
    await refused(
      () => verify(v2.digest, NOW as unknown as string, signature),
      "grant_change_not_valid",
    );
  });

  test("a change is checked against the subject's own guardian, whatever the account is", async () => {
    // The subject's Guardian is another wallet than the account's (`guardian`, the wallet every
    // other test here signs with): the check knows no account, only the subject's own Guardian.
    for (const toDigest of [v2.digest, null]) {
      const subject = subjectOf({ guardian: stranger.address });
      const message = messageOf(toDigest, BigInt(NOW), { guardian: stranger.address });
      const own = await signedBy(stranger, message);
      expect(await verify(toDigest, String(NOW), own, { subject }), String(toDigest)).toEqual({
        message,
        digest: grantChangeDigest(CHAIN_ID, FACTORY, message),
        signer: { kind: "key", key: stranger.address },
      });
      // Signed by any other key it is not valid, the account's own wallet included.
      for (const other of [guardian, privateKeyToAccount(generatePrivateKey())]) {
        const signature = await signedBy(other, message);
        await refused(
          () => verify(toDigest, String(NOW), signature, { subject }),
          "grant_change_not_valid",
        );
      }
    }
  });
});

describe("a stored change", () => {
  let db: Database.Database;
  let s: LegalBodyStores;
  let changes: SqliteCharterGrantChangeRepository;
  let body: GrantChangeBody;

  beforeEach(() => {
    db = openDatabase(":memory:");
    migrate(db);
    s = openLegalBodyStores(db);
    recordHuman(s.store, guardian.address, "3001", Date.now());
    const companyId = customerCompany(s, guardian.address);
    const id = createOrder(legalBodyOrderDeps(s), legacyCaller(guardian.address), { companyId }).id;
    s.grants.insert(id, v1);
    changes = new SqliteCharterGrantChangeRepository(db);
    const order = s.repo.findById(id);
    if (order === undefined) throw new Error(`order ${id} is not stored`);
    // The order's own facts, and a legal body created for it.
    body = {
      legalBodyId: order.legalBodyId,
      publicId: order.publicId,
      guardian: order.guardian,
      chainId: order.chainId,
      factory: order.factory,
      bodyAddress: BODY,
    };
  });
  afterEach(() => db.close());

  /** The subject of a change of version `fromVersion` of grant 1 of the test's body. */
  const storedSubject = (fromVersion: number, fromDigest: Hex): GrantChangeSubject => ({
    legalBody: BODY,
    publicId: body.publicId,
    grantNumber: 1,
    fromVersion,
    fromDigest,
    guardian: body.guardian,
  });

  /** A change signed by the Guardian, checked as the acting doors check it, and written through
   *  the repository: the row as the database holds it. */
  async function written(
    fromVersion: number,
    fromDigest: Hex,
    to: Grant | null,
  ): Promise<CharterGrantChangeRow> {
    const subject = storedSubject(fromVersion, fromDigest);
    const toDigest = to === null ? null : to.digest;
    const message =
      to === null
        ? buildGrantRevocationMessage({ ...subject, issuedAt: BigInt(NOW) })
        : buildGrantNarrowingMessage({ ...subject, toDigest: to.digest, issuedAt: BigInt(NOW) });
    const signature = await signedBy(guardian, message);
    const { digest } = await verify(toDigest, String(NOW), signature, { subject });
    const act = {
      grantNumber: 1,
      fromVersion,
      fromDigest,
      guardian: body.guardian,
      signer: { kind: "key" as const, key: body.guardian },
      issuedAt: NOW,
      signature,
      signedDigest: digest,
      statement: message.statement,
      changedAt: NOW + 1,
    };
    return to === null
      ? changes.revoke(body.legalBodyId, act)
      : changes.narrow(body.legalBodyId, to, act);
  }

  test("the message rebuilt from a stored row gives the stored signed digest, and the row checks", async () => {
    const narrowed = await written(1, v1.digest, v2);
    const narrowedAgain = await written(2, v2.digest, v3);
    const revoked = await written(3, v3.digest, null);
    expect(changes.list(body.legalBodyId)).toEqual([narrowed, narrowedAgain, revoked]);
    for (const row of [narrowed, narrowedAgain, revoked]) {
      // The database holds the hex in lower case, the Guardian too.
      expect(row.guardian).toBe(guardian.address.toLowerCase());
      expect(row.signature).toBe(row.signature.toLowerCase());
      const message = storedGrantChangeMessage(row, body);
      expect(message).not.toBeNull();
      expect(grantChangeDigest(CHAIN_ID, FACTORY, message as GrantChangeMessage)).toBe(
        row.signedDigest,
      );
      expect(message?.statement).toBe(row.statement);
      expect(await storedGrantChangeChecks(row, body), `version ${row.fromVersion}`).toBe(true);
    }
    expect(storedGrantChangeMessage(narrowedAgain, body)).toMatchObject({
      kind: "narrowed",
      fromVersion: 2,
      toVersion: 3,
      fromDigest: v2.digest,
      toDigest: v3.digest,
      issuedAt: BigInt(NOW),
    });
    expect(storedGrantChangeMessage(revoked, body)).toMatchObject({
      kind: "revoked",
      fromVersion: 3,
      fromDigest: v3.digest,
    });
  });

  test("a narrowing whose signature, words, signed digest or any signed field was altered does not check", async () => {
    const row = await written(1, v1.digest, v2);
    const strangerOverDigest = await stranger.sign({ hash: row.signedDigest });
    const otherWords = `${row.statement.slice(0, -1)}!`;
    const altered: [string, CharterGrantChangeRow][] = [
      ["another key's signature of the digest", { ...row, signature: strangerOverDigest }],
      [
        "a signature of the right shape that is no one's",
        { ...row, signature: `0x${"ab".repeat(65)}` },
      ],
      ["a signature cut short", { ...row, signature: row.signature.slice(0, -2) as Hex }],
      ["other words", { ...row, statement: otherWords }],
      ["the revocation's words", { ...row, statement: GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1 }],
      ["another signed digest", { ...row, signedDigest: H("5") }],
      ["another grant number", { ...row, grantNumber: 2 }],
      ["another version changed", { ...row, fromVersion: 2 }],
      ["another digest of the version changed", { ...row, fromDigest: H("a") }],
      ["another digest of the version made", { ...row, toDigest: H("b") }],
      ["no digest of the version made", { ...row, toDigest: null }],
      ["the other kind", { ...row, kind: "revoked" }],
      [
        "the other kind, with no digest of a version made",
        { ...row, kind: "revoked", toDigest: null },
      ],
      ["another Guardian", { ...row, guardian: stranger.address.toLowerCase() as Address }],
      ["another time", { ...row, issuedAt: NOW + 1 }],
      ["a row of another legal body", { ...row, legalBodyId: OTHER_ORDER }],
      ["a time that is no number of seconds", { ...row, issuedAt: 1.5 }],
      ["a digest that is no hash", { ...row, fromDigest: "0x01" as Hex }],
    ];
    for (const [name, changed] of altered)
      expect(await storedGrantChangeChecks(changed, body), name).toBe(false);
    // A row rewritten whole, its time and its signed digest together: the digest agrees with the
    // row, and the signature, made over the time that was signed, no longer recovers to the Guardian.
    const rebuilt = storedGrantChangeMessage({ ...row, issuedAt: NOW + 1 }, body);
    if (rebuilt === null) throw new Error("no message");
    const rewritten = {
      ...row,
      issuedAt: NOW + 1,
      signedDigest: grantChangeDigest(CHAIN_ID, FACTORY, rebuilt),
    };
    expect(await storedGrantChangeChecks(rewritten, body)).toBe(false);
  });

  test("a change signed by the Guardian in words the server never served does not check", async () => {
    const row = await written(1, v1.digest, v2);
    const served = storedGrantChangeMessage(row, body);
    if (served === null) throw new Error("no message");
    const otherWords = { ...served, statement: `${served.statement.slice(0, -1)}!` };
    const signature = await signedBy(guardian, otherWords);
    const signedOtherWords = {
      ...row,
      statement: otherWords.statement,
      signedDigest: grantChangeDigest(CHAIN_ID, FACTORY, otherWords),
      signature: signature.toLowerCase() as Hex,
    };
    expect(await storedGrantChangeChecks(signedOtherWords, body)).toBe(false);
  });

  test("a change checked against another body's facts does not check", async () => {
    const row = await written(1, v1.digest, v2);
    const revoked = await written(2, v2.digest, null);
    const others: [string, GrantChangeBody][] = [
      ["another legal body", { ...body, bodyAddress: OTHER_BODY }],
      ["no legal body created", { ...body, bodyAddress: null }],
      ["another chain", { ...body, chainId: CHAIN_ID + 1 }],
      ["another factory", { ...body, factory: OTHER_FACTORY }],
      ["another Guardian", { ...body, guardian: stranger.address }],
      ["another legal body's row", { ...body, legalBodyId: OTHER_ORDER }],
      ["another public id", { ...body, publicId: OTHER_PUBLIC_ID }],
    ];
    for (const stored of [row, revoked])
      for (const [name, other] of others)
        expect(await storedGrantChangeChecks(stored, other), `${stored.kind}: ${name}`).toBe(false);
    // The rebuild names no message for a body not created, or a row of another legal body.
    expect(storedGrantChangeMessage(row, { ...body, bodyAddress: null })).toBeNull();
    expect(storedGrantChangeMessage({ ...row, legalBodyId: OTHER_ORDER }, body)).toBeNull();
  });

  test("a revocation whose words, kind or digest of a version made was altered does not check", async () => {
    const row = await written(1, v1.digest, null);
    expect(await storedGrantChangeChecks(row, body)).toBe(true);
    const altered: [string, CharterGrantChangeRow][] = [
      ["the narrowing's words", { ...row, statement: GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1 }],
      ["a digest of a version made", { ...row, toDigest: v2.digest }],
      ["the other kind", { ...row, kind: "narrowed", toDigest: v2.digest }],
      ["another time", { ...row, issuedAt: NOW - 1 }],
    ];
    for (const [name, changed] of altered)
      expect(await storedGrantChangeChecks(changed, body), name).toBe(false);
  });
});

test("the module reads none of the doors, so the reader of a grant's versions can import it", () => {
  const source = readFileSync(
    join(import.meta.dirname, "..", "..", "src", "legalBody", "grantChange.ts"),
    "utf8",
  );
  const imported = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]).sort();
  expect(imported).toEqual([
    "../persistence/charterGrantChangeRepository",
    "../persistence/legalBodyInput",
    "../persistence/legalBodyRepository",
    "./sentences",
    "./statement",
    "./texts/grantChangeStatement",
    "viem",
  ]);
});
