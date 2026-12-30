/**
 * The adoption in the factory's own form: the EIP-712 message `LegalBodyFactory` checks itself
 * when it creates a legal body (`LegalBodyAdoption`), how the server builds it from an order, the
 * wire form a wallet signs, and the local check of the guardian's signature.
 *
 * No database and no chain: the order is a record written out here. Every value is made up, and
 * every key is one of anvil's published test accounts.
 */
import {
  type Address,
  type Hex,
  concat,
  encodeAbiParameters,
  getAddress,
  hashStruct,
  hashTypedData,
  hexToBigInt,
  keccak256,
  maxUint256,
  numberToHex,
  parseSignature,
  serializeSignature,
  toHex,
  zeroAddress,
} from "viem";
import { describe, expect, test } from "vitest";
import { ApiError } from "../../src/errors";
import { ADOPTION_MAX_AHEAD_SECONDS } from "../../src/legalBody/adoption";
import {
  FACTORY_ADOPTION_FIELDS,
  FACTORY_ADOPTION_PRIMARY_TYPE,
  FACTORY_ADOPTION_TYPE,
  FACTORY_MAX_ADOPTION_AGE_SECONDS,
  type FactoryAdoptionMessage,
  MAX_ADOPTION_STATEMENT_BYTES,
  buildFactoryAdoption,
  factoryAdoptionDigest,
  factoryAdoptionTypedDataWire,
  verifyFactoryAdoption,
} from "../../src/legalBody/factoryAdoption";
import { LINK_DOMAIN_NAME, LINK_DOMAIN_VERSION, linkDomain } from "../../src/legalBody/link";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { acct } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  FACTORY,
} from "../helpers/customerCompanyFixtures";

/** The guardian, a second key that is not its signer, and the agent's wallet. */
const guardian = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
const AGENT_KEY = ANVIL_ACCOUNT_4.address;
const OTHER_FACTORY = getAddress("0x00000000000000000000000000000000000fac71");
/** The implementation of the version the body starts on: a made-up address. */
const IMPLEMENTATION = getAddress("0x00000000000000000000000000000000000b0d12");
/** The server's clock in these tests, in unix seconds, the adoption's greatest age, and the
 *  second before which no adoption of the order is taken. */
const NOW = 1_800_000_000;
const MAX_AGE = 600;
const NOT_BEFORE = NOW - 3_600;
const STATEMENT =
  "I control the wallet this message names as guardian, and for the Company I adopt the agreement whose hash this message holds.";

/** A draft order of the guardian, written out field by field. */
const ORDER: LegalBodyRecord = {
  legalBodyId: "lb_00000000-0000-4000-8000-000000000002",
  publicId: "lbp_test_0002",
  tenantId: acct(guardian.address),
  companyId: "co_00000000-0000-4000-8000-000000000002",
  chainId: CHAIN_ID,
  factory: FACTORY,
  guardian: guardian.address,
  amendmentDelay: 172_800,
  oaManifestHash: `0x${"d6".repeat(32)}`,
  oaManifestVersion: 1,
  agentId: null,
  identityOwner: null,
  linkDigest: null,
  linkDeadline: null,
  linkSignature: null,
  bodyAddress: null,
  createTxHash: null,
  deployedAt: null,
  bindingState: "draft",
  pointerSeenAt: null,
  nextBindingCheckAt: null,
  bindingCheckIntervalMs: null,
  createdAt: "2027-01-15 08:00:00",
  updatedAt: "2027-01-15 08:00:00",
};

/** What the door gives the builder beside the order. */
const PARAMS = {
  statement: STATEMENT,
  agentId: 42n,
  agentKey: AGENT_KEY,
  version: 1n,
  implementation: IMPLEMENTATION,
  issuedAt: BigInt(NOW),
};

const message = (over: Partial<typeof PARAMS> = {}): FactoryAdoptionMessage =>
  buildFactoryAdoption(ORDER, { ...PARAMS, ...over });

/** The wire form as a wallet receives it: JSON, signed as it arrives. */
const asReceived = (wire: object) => JSON.parse(JSON.stringify(wire));

/** The signature of `m`, by `signer`, of the wire form served for the given deployment. */
async function signed(
  m: FactoryAdoptionMessage,
  signer = guardian,
  deployment: { chainId: number; factory: Address } = { chainId: CHAIN_ID, factory: FACTORY },
): Promise<Hex> {
  const wire = factoryAdoptionTypedDataWire(deployment.chainId, deployment.factory, m);
  return (await signer.signTypedData(asReceived(wire))) as Hex;
}

/** `verifyFactoryAdoption` of `m` on this test's deployment and clock. */
function verify(
  m: FactoryAdoptionMessage,
  signature: unknown,
  over: Partial<Parameters<typeof verifyFactoryAdoption>[0]> = {},
) {
  return verifyFactoryAdoption({
    chainId: CHAIN_ID,
    factory: FACTORY,
    message: m,
    signature,
    nowSec: NOW,
    maxAgeSeconds: MAX_AGE,
    notBeforeSec: NOT_BEFORE,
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

/** The UTF-8 length of `text`, in bytes. */
const bytesOf = (text: string) => new TextEncoder().encode(text).length;

describe("the type", () => {
  test("the primary type, the nine fields in the contract's order, the type string, and the factory's limits", () => {
    expect(FACTORY_ADOPTION_PRIMARY_TYPE).toBe("LegalBodyAdoption");
    // The order is the type string's: a field moved changes the digest a wallet signs.
    expect(FACTORY_ADOPTION_FIELDS).toEqual([
      { name: "statement", type: "string" },
      { name: "agentId", type: "uint256" },
      { name: "agentKey", type: "address" },
      { name: "guardian", type: "address" },
      { name: "amendmentDelay", type: "uint256" },
      { name: "operatingAgreementHash", type: "bytes32" },
      { name: "version", type: "uint256" },
      { name: "implementation", type: "address" },
      { name: "issuedAt", type: "uint256" },
    ]);
    // Copied from `ADOPTION_TYPEHASH` in back/src/LegalBodyFactory.sol, character for character.
    expect(FACTORY_ADOPTION_TYPE).toBe(
      "LegalBodyAdoption(string statement,uint256 agentId,address agentKey,address guardian,uint256 amendmentDelay,bytes32 operatingAgreementHash,uint256 version,address implementation,uint256 issuedAt)",
    );
    expect(FACTORY_ADOPTION_TYPE).toBe(
      `${FACTORY_ADOPTION_PRIMARY_TYPE}(${FACTORY_ADOPTION_FIELDS.map((f) => `${f.type} ${f.name}`).join(",")})`,
    );
    expect(MAX_ADOPTION_STATEMENT_BYTES).toBe(2048);
    expect(FACTORY_MAX_ADOPTION_AGE_SECONDS).toBe(604_800n);
  });

  test("keccak256 of the type string is the type hash viem derives from the nine fields", () => {
    const m = message();
    // viem's struct hash is keccak256 of its type hash and the encoded fields; the same fields
    // after keccak256 of the type string give the same hash only if the two type hashes agree.
    const byViem = hashStruct({
      data: m,
      primaryType: FACTORY_ADOPTION_PRIMARY_TYPE,
      types: { LegalBodyAdoption: FACTORY_ADOPTION_FIELDS },
    });
    const byTypeString = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "address" },
          { type: "address" },
          { type: "uint256" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "address" },
          { type: "uint256" },
        ],
        [
          keccak256(toHex(FACTORY_ADOPTION_TYPE)),
          keccak256(toHex(m.statement)),
          m.agentId,
          m.agentKey,
          m.guardian,
          m.amendmentDelay,
          m.operatingAgreementHash,
          m.version,
          m.implementation,
          m.issuedAt,
        ],
      ),
    );
    expect(byViem).toBe(byTypeString);
  });

  test("the digest is the factory's adoptionDigest, computed by hand: its domain, then its abi.encode of the type hash and the fields", () => {
    const m = message();
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "address" },
        ],
        [
          keccak256(
            toHex(
              "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)",
            ),
          ),
          keccak256(toHex("Novi LegalBodyFactory")),
          keccak256(toHex("1")),
          BigInt(CHAIN_ID),
          FACTORY,
        ],
      ),
    );
    const structHash = hashStruct({
      data: m,
      primaryType: FACTORY_ADOPTION_PRIMARY_TYPE,
      types: { LegalBodyAdoption: FACTORY_ADOPTION_FIELDS },
    });
    expect(factoryAdoptionDigest(CHAIN_ID, FACTORY, m)).toBe(
      keccak256(concat(["0x1901", domainSeparator, structHash])),
    );
  });

  test("the domain is the link's: the factory's own signing name and version, the chain and the factory", () => {
    const wire = factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, message());
    expect(wire.domain).toEqual(linkDomain(CHAIN_ID, FACTORY));
    expect(wire.domain).toEqual({
      name: "Novi LegalBodyFactory",
      version: "1",
      chainId: CHAIN_ID,
      verifyingContract: FACTORY,
    });
    expect([LINK_DOMAIN_NAME, LINK_DOMAIN_VERSION]).toEqual(["Novi LegalBodyFactory", "1"]);
  });
});

describe("buildFactoryAdoption", () => {
  test("the guardian, the amendment delay and the agreement's hash come from the order; the words, the agent, its key, the version, its implementation and the time as given", () => {
    expect(
      buildFactoryAdoption(ORDER, {
        ...PARAMS,
        agentKey: AGENT_KEY.toLowerCase() as Address,
        implementation: IMPLEMENTATION.toLowerCase() as Address,
      }),
    ).toStrictEqual({
      statement: STATEMENT,
      agentId: 42n,
      agentKey: getAddress(AGENT_KEY),
      guardian: getAddress(guardian.address),
      amendmentDelay: 172_800n,
      operatingAgreementHash: ORDER.oaManifestHash,
      version: 1n,
      implementation: IMPLEMENTATION,
      issuedAt: BigInt(NOW),
    });
    // The guardian is the order's, in whatever case the row gives it.
    expect(
      buildFactoryAdoption(
        { ...ORDER, guardian: guardian.address.toLowerCase() as Address },
        PARAMS,
      ).guardian,
    ).toBe(getAddress(guardian.address));
  });

  test("an order with no frozen agreement has nothing to adopt, and throws", () => {
    expect(() => buildFactoryAdoption({ ...ORDER, oaManifestHash: null }, PARAMS)).toThrow(
      /no frozen agreement/,
    );
  });

  test("words of 0 bytes and of 2,049 bytes in UTF-8 throw; 2,048 bytes pass, multi-byte text included", () => {
    // Two-byte letters: 1,024 of them are 2,048 bytes.
    const twoByte = "é".repeat(1024);
    expect([twoByte.length, bytesOf(twoByte)]).toEqual([1024, 2048]);
    // Three-byte letters and one two-byte letter: 682 * 3 + 2 = 2,048 bytes.
    const threeByte = `${"€".repeat(682)}é`;
    expect(bytesOf(threeByte)).toBe(2048);
    const ascii = "a".repeat(2048);
    for (const words of [twoByte, threeByte, ascii])
      expect(message({ statement: words }).statement).toBe(words);

    for (const words of ["", `${twoByte}a`, "€".repeat(683), `${ascii}a`]) {
      expect(bytesOf(words) === 0 || bytesOf(words) === 2049, `${bytesOf(words)} bytes`).toBe(true);
      expect(() => message({ statement: words }), `${bytesOf(words)} bytes`).toThrow(
        /1 to 2048 bytes/,
      );
    }
  });

  test("an agent key that is zero, or the guardian's own in any case, throws", () => {
    for (const agentKey of [
      zeroAddress,
      guardian.address,
      guardian.address.toLowerCase() as Address,
    ])
      expect(() => message({ agentKey }), agentKey).toThrow(/agent's key/);
  });
});

describe("the wire form", () => {
  test("JSON-safe, EIP712Domain declared, the nine fields in the type's order with the numbers as canonical decimal strings, and a wallet signing it as it arrives signs factoryAdoptionDigest", async () => {
    const m = message({ agentId: maxUint256 });
    const wire = factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, m);
    expect(Object.keys(wire)).toEqual(["domain", "types", "primaryType", "message"]);
    expect(Object.keys(wire.types)).toEqual(["EIP712Domain", "LegalBodyAdoption"]);
    expect(wire.types.EIP712Domain).toEqual([
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ]);
    expect(wire.types.LegalBodyAdoption).toEqual(FACTORY_ADOPTION_FIELDS);
    expect(wire.primaryType).toBe("LegalBodyAdoption");
    expect(wire.domain.chainId).toBe(CHAIN_ID);
    expect(wire.message).toStrictEqual({
      statement: STATEMENT,
      agentId: maxUint256.toString(),
      agentKey: getAddress(AGENT_KEY),
      guardian: getAddress(guardian.address),
      amendmentDelay: "172800",
      operatingAgreementHash: ORDER.oaManifestHash,
      version: "1",
      implementation: IMPLEMENTATION,
      issuedAt: String(NOW),
    });
    expect(Object.keys(wire.message)).toEqual(FACTORY_ADOPTION_FIELDS.map((f) => f.name));

    expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
    const digest = factoryAdoptionDigest(CHAIN_ID, FACTORY, m);
    expect(hashTypedData(asReceived(wire))).toBe(digest);
    // And the signature a wallet makes of it is the guardian's over that digest.
    await expect(verify(m, await signed(m))).resolves.toEqual({
      digest,
      signature: expect.any(String),
      signer: { kind: "key", key: guardian.address },
    });
  });
});

describe("verifyFactoryAdoption", () => {
  test("a round trip: the guardian signs the served wire form with its wallet, and the check answers the digest and the signature", async () => {
    const m = message();
    const signature = await signed(m);
    expect(await verify(m, signature)).toEqual({
      digest: factoryAdoptionDigest(CHAIN_ID, FACTORY, m),
      signature: signature.toLowerCase(),
      signer: { kind: "key", key: guardian.address },
    });
  });

  test("a good signature comes back with its signer: a key's, the address that signed", async () => {
    const m = message();
    const { signer } = await verify(m, await signed(m));
    expect(signer).toEqual({ kind: "key", key: guardian.address });
    // Read from the signature, not from the message: one that names the guardian in lower case
    // hashes to the same digest, and the signer is still the address the recovery answers.
    const named = { ...m, guardian: m.guardian.toLowerCase() as Address };
    expect(named.guardian).not.toBe(guardian.address);
    expect((await verify(named, await signed(m))).signer).toEqual({
      kind: "key",
      key: guardian.address,
    });
  });

  /** Each of the nine fields, changed to another value the builder accepts, within the window. */
  const CHANGED: [
    keyof FactoryAdoptionMessage,
    (m: FactoryAdoptionMessage) => FactoryAdoptionMessage,
  ][] = [
    ["statement", (m) => ({ ...m, statement: `${m.statement.slice(0, -1)}!` })],
    ["agentId", (m) => ({ ...m, agentId: m.agentId + 1n })],
    ["agentKey", (m) => ({ ...m, agentKey: getAddress(stranger.address) })],
    ["guardian", (m) => ({ ...m, guardian: getAddress(stranger.address) })],
    ["amendmentDelay", (m) => ({ ...m, amendmentDelay: m.amendmentDelay + 1n })],
    ["operatingAgreementHash", (m) => ({ ...m, operatingAgreementHash: `0x${"e7".repeat(32)}` })],
    ["version", (m) => ({ ...m, version: m.version + 1n })],
    ["implementation", (m) => ({ ...m, implementation: OTHER_FACTORY })],
    ["issuedAt", (m) => ({ ...m, issuedAt: m.issuedAt - 1n })],
  ];

  test("the nine fields are listed once each", () => {
    expect(CHANGED.map(([name]) => name)).toEqual(FACTORY_ADOPTION_FIELDS.map((f) => f.name));
  });

  test.each(CHANGED)(
    "with %s changed, the guardian's signature of one message does not verify the other",
    async (_name, change) => {
      const m = message();
      const other = change(m);
      expect(other).not.toEqual(m);
      // The guardian signed the message, and the check is of the changed one.
      await refused(async () => verify(other, await signed(m)), "adoption_not_valid");
      // The guardian signed the changed message, and the check is of the one built.
      await refused(async () => verify(m, await signed(other)), "adoption_not_valid");
    },
  );

  test("a signature over another chain or another factory is not valid", async () => {
    const m = message();
    const otherChain = await signed(m, guardian, { chainId: CHAIN_ID + 1, factory: FACTORY });
    await refused(() => verify(m, otherChain), "adoption_not_valid");
    const otherFactory = await signed(m, guardian, { chainId: CHAIN_ID, factory: OTHER_FACTORY });
    await refused(() => verify(m, otherFactory), "adoption_not_valid");
    // And the guardian's own signature, checked on another deployment.
    const own = await signed(m);
    await refused(() => verify(m, own, { factory: OTHER_FACTORY }), "adoption_not_valid");
    await refused(() => verify(m, own, { chainId: CHAIN_ID + 1 }), "adoption_not_valid");
  });

  test("another signer's signature of the same message is not valid", async () => {
    const m = message();
    await refused(async () => verify(m, await signed(m, stranger)), "adoption_not_valid");
  });

  test("issuedAt is accepted from maxAgeSeconds before the server's clock to ADOPTION_MAX_AHEAD_SECONDS after it, and is stale outside", async () => {
    expect(ADOPTION_MAX_AHEAD_SECONDS).toBe(60);
    for (const at of [NOW - MAX_AGE, NOW, NOW + ADOPTION_MAX_AHEAD_SECONDS]) {
      const m = message({ issuedAt: BigInt(at) });
      await expect(verify(m, await signed(m)), String(at)).resolves.toHaveProperty("digest");
    }
    for (const at of [NOW - MAX_AGE - 1, NOW + ADOPTION_MAX_AHEAD_SECONDS + 1, 1]) {
      const m = message({ issuedAt: BigInt(at) });
      const signature = await signed(m);
      await refused(() => verify(m, signature), "adoption_stale");
    }
    // The age is the deployment's setting.
    const old = message({ issuedAt: BigInt(NOW - 700) });
    const signature = await signed(old);
    await refused(() => verify(old, signature), "adoption_stale");
    await expect(verify(old, signature, { maxAgeSeconds: 700 })).resolves.toHaveProperty("digest");
  });

  test("issuedAt before notBeforeSec is stale, and at it is accepted", async () => {
    const before = message({ issuedAt: BigInt(NOW - 100) });
    await refused(
      async () => verify(before, await signed(before), { notBeforeSec: NOW - 99 }),
      "adoption_stale",
    );
    await expect(
      verify(before, await signed(before), { notBeforeSec: NOW - 100 }),
    ).resolves.toHaveProperty("digest");
  });

  test("the time is checked before the signature, in verifyAdoption's order", async () => {
    const stale = message({ issuedAt: BigInt(NOW - MAX_AGE - 1) });
    await refused(() => verify(stale, "0x01"), "adoption_stale");
  });

  test("a signature that is not 65 bytes of hex is not valid", async () => {
    const m = message();
    const signature = await signed(m);
    for (const bad of [
      "0x",
      signature.slice(0, -2),
      `${signature}00`,
      `0x${"zz".repeat(65)}`,
      signature.slice(2),
      // r and s out of range: 65 bytes that recover nothing.
      `0x${"ff".repeat(64)}1b`,
      42,
      null,
      undefined,
    ])
      await refused(() => verify(m, bad), "adoption_not_valid");
  });

  test("the signature comes back in the one form the factory's ECDSA check takes: v of 27 or 28, low s", async () => {
    const m = message();
    const signature = await signed(m);
    const { r, s, yParity } = parseSignature(signature);
    // Its high twin: the same key over the same digest, with s mirrored and v flipped.
    const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const high = serializeSignature({
      r,
      s: numberToHex(N - hexToBigInt(s), { size: 32 }),
      yParity: 1 - (yParity ?? 0),
    });
    // The same signature with v as 0 or 1.
    const lowV = `${signature.slice(0, -2)}${signature.endsWith("1b") ? "00" : "01"}` as Hex;
    for (const given of [high, lowV, signature.toUpperCase().replace("0X", "0x")])
      expect(await verify(m, given), given).toEqual({
        digest: factoryAdoptionDigest(CHAIN_ID, FACTORY, m),
        signature: signature.toLowerCase(),
        signer: { kind: "key", key: guardian.address },
      });
  });
});
