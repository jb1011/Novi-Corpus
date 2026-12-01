import {
  type Abi,
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  type Hex,
  HttpRequestError,
  type PublicClient,
  getContractAddress,
  hexToBigInt,
  keccak256,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { expect, test } from "vitest";
import {
  LEGAL_BODY_CONTRACT_FACTS_PROVED,
  assertLegalBodyContractFacts,
} from "../../../src/adapters/arc/bootVerify";

/**
 * The start check for an agreement written for legal bodies their guardian can upgrade: what it
 * reads, in which order, and what each refusal says.
 */

const FACTORY = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
const CODE = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;
const OTHER_CODE = "0x000000000000000000000000000000000000dEaD" as Address;
const VERSION = "an-agreement-for-upgradeable-bodies";

/** The slot an ERC-1967 proxy keeps its code's address in. */
const SLOT = toHex(hexToBigInt(keccak256(toHex("eip1967.proxy.implementation"))) - 1n, {
  size: 32,
});
const OTHER_SLOT = toHex(1n, { size: 32 });

/** The hash the factory keeps for the creation code of its legal bodies, and the address it
 *  creates one at with a salt of 32 zero bytes. */
const INIT_CODE_HASH = keccak256(toHex("the creation code of a legal body"));
const PROXY = getContractAddress({
  opcode: "CREATE2",
  from: FACTORY,
  salt: zeroHash,
  bytecodeHash: INIT_CODE_HASH,
});

/** What the Guardian Wallet signs for an upgrade, and for its cancel. */
const UPGRADE_TYPEHASH = keccak256(
  toHex(
    "LegalBodyUpgrade(address legalBody,uint256 version,address implementation,uint256 nonce,uint256 deadline)",
  ),
);
const CANCEL_TYPEHASH = keccak256(
  toHex("LegalBodyUpgradeCancel(address legalBody,uint256 version,uint256 nonce,uint256 deadline)"),
);
const LOCKED = 2n ** 64n - 1n;
const upper = (hex: Hex) => hex.toUpperCase().replace("0X", "0x") as Hex;

/** A function the contract does not have: the read reverts. */
const REVERTS = Symbol("reverts");
type VersionInfo = {
  implementation: Address;
  publishedAt: bigint;
  withdrawn: boolean;
  codehash: Hex;
};
type Answer = Address | Hex | bigint | VersionInfo | typeof REVERTS | Error;

/** What the fifteen reads answer: eleven at the factory, four at the code. */
interface Answers {
  implementation: Answer;
  versionCount: Answer;
  versionInfo: Answer;
  versionOfImplementation: Answer;
  proxyInitCodeHash: Answer;
  predictLegalBody: Answer;
  window: Answer;
  upgradeTypehash: Answer;
  cancelTypehash: Answer;
  factoryMinDelay: Answer;
  factoryMaxDelay: Answer;
  proxiableUUID: Answer;
  initializedVersion: Answer;
  manager: Answer;
  codeMaxDelay: Answer;
}

const firstVersion = (over: Partial<VersionInfo> = {}): VersionInfo => ({
  implementation: CODE,
  publishedAt: 1n,
  withdrawn: false,
  codehash: toHex(2n, { size: 32 }),
  ...over,
});

const at = (address: Address, functionName: string) => `${address.toLowerCase()} ${functionName}`;

/**
 * A chain that answers by address and function name. Every other read reverts, as a contract
 * without that function answers. `calls`, when given, records each read in the order it was made.
 */
function chain(over: Partial<Answers> = {}, calls?: string[]): PublicClient {
  const a: Answers = {
    implementation: CODE,
    versionCount: 1n,
    versionInfo: firstVersion(),
    versionOfImplementation: 1n,
    proxyInitCodeHash: INIT_CODE_HASH,
    predictLegalBody: PROXY,
    window: 2_592_000n,
    upgradeTypehash: UPGRADE_TYPEHASH,
    cancelTypehash: CANCEL_TYPEHASH,
    factoryMinDelay: 172_800n,
    factoryMaxDelay: 2_592_000n,
    proxiableUUID: SLOT,
    initializedVersion: LOCKED,
    manager: zeroAddress,
    codeMaxDelay: 31_536_000n,
    ...over,
  };
  const answers = new Map<string, Answer>([
    [at(FACTORY, "implementation"), a.implementation],
    [at(FACTORY, "versionCount"), a.versionCount],
    [at(FACTORY, "versionInfo"), a.versionInfo],
    [at(FACTORY, "versionOfImplementation"), a.versionOfImplementation],
    [at(FACTORY, "proxyInitCodeHash"), a.proxyInitCodeHash],
    [at(FACTORY, "predictLegalBody"), a.predictLegalBody],
    [at(FACTORY, "UPGRADE_EXECUTION_WINDOW"), a.window],
    [at(FACTORY, "UPGRADE_TYPEHASH"), a.upgradeTypehash],
    [at(FACTORY, "UPGRADE_CANCEL_TYPEHASH"), a.cancelTypehash],
    [at(FACTORY, "MIN_AMENDMENT_DELAY"), a.factoryMinDelay],
    [at(FACTORY, "MAX_AMENDMENT_DELAY"), a.factoryMaxDelay],
    [at(CODE, "proxiableUUID"), a.proxiableUUID],
    [at(CODE, "initializedVersion"), a.initializedVersion],
    [at(CODE, "manager"), a.manager],
    [at(CODE, "MAX_AMENDMENT_DELAY"), a.codeMaxDelay],
  ]);
  const readContract = async (call: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  }) => {
    calls?.push(at(call.address, call.functionName));
    if (call.functionName === "versionInfo") expect(call.args).toEqual([1n]);
    if (call.functionName === "versionOfImplementation") expect(call.args).toEqual([CODE]);
    if (call.functionName === "predictLegalBody") expect(call.args).toEqual([zeroHash]);
    const answer = answers.get(at(call.address, call.functionName));
    if (answer instanceof Error) throw answer;
    if (answer !== undefined && answer !== REVERTS) return answer;
    const { abi, functionName } = call;
    throw new ContractFunctionExecutionError(
      new ContractFunctionRevertedError({ abi, functionName, data: "0x972dd626" }),
      { abi, functionName, args: call.args, contractAddress: call.address },
    );
  };
  return { readContract } as unknown as PublicClient;
}

const facts = {
  factory: FACTORY,
  facts: "guardian_signed_upgrades_cancellable_dissolution" as const,
  agreementVersion: VERSION,
};

/** The error the check fails with. Fails if it passes. */
async function failure(over: Partial<Answers>): Promise<Error> {
  return assertLegalBodyContractFacts(chain(over), facts).then(
    () => {
      throw new Error("expected the start check to fail, but it passed");
    },
    (err: unknown) => err as Error,
  );
}

const REFUSED = `boot: LEGAL_BODY_AGREEMENT_VERSION ${VERSION} cannot be served: `;
const NOT_FIRST = (first: string) =>
  `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} creates each legal body on the code at ${CODE}, and its first version is ${first}, while this version says a legal body is created on the factory's first version`;
const NOT_PROXY_LOGIC = `${REFUSED}the legal bodies of LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} run the code at ${CODE}, which does not answer proxiableUUID() with the ERC-1967 implementation slot, and this version says a legal body keeps one address while its code moves to a later version`;
const NOT_ONE_CREATION_CODE = (how: string) =>
  `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not create every legal body from one creation code at the address it predicts (${how}), and this version says a legal body keeps one address for its whole life`;
const NOT_LOCKED = (answers: string) =>
  `${REFUSED}the legal bodies of LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} run the code at ${CODE}, which ${answers}, while locked legal-body code answers initializedVersion() with 18446744073709551615 and manager() with the zero address, and this version says an upgrade is carried out only if the version's one-time setup step is counted under its number`;
const OTHER_SIGNATURE = (how: string) =>
  `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} ${how}, and this version says an upgrade's signature names the legal body, the version, the address of that version's code, a number that works once and a time limit, and a cancel's names the legal body, the version, that number and a time limit`;
const NOT_CANCELLABLE = `${REFUSED}the legal bodies of LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} run code under which the wallet that started a dissolution cannot cancel it, and this version says the Guardian Wallet can`;

test("the facts hold on a factory that lists versions and creates each legal body as a proxy on the first", async () => {
  await expect(assertLegalBodyContractFacts(chain(), facts)).resolves.toBeUndefined();
});

test("a factory with more than one version still holds: only the first is the code a body is created on", async () => {
  await expect(
    assertLegalBodyContractFacts(chain({ versionCount: 3n }), facts),
  ).resolves.toBeUndefined();
});

test.each<[string, Partial<Answers>, string]>([
  [
    "1, implementation() reverts",
    { implementation: REVERTS },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer implementation(), the code its legal bodies run`,
  ],
  [
    "2, versionCount() reverts: a factory whose legal bodies are fixed copies",
    { versionCount: REVERTS },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} keeps no list of versions of the legal body's code, so its legal bodies are fixed copies, and this version is written for legal bodies whose code moves to a later version with the Guardian Wallet's signature`,
  ],
  ["3a, versionCount() answers 0", { versionCount: 0n }, NOT_FIRST("not listed")],
  ["3b, versionInfo(1) reverts", { versionInfo: REVERTS }, NOT_FIRST("not readable")],
  [
    "3c, versionInfo(1) names other code",
    { versionInfo: firstVersion({ implementation: OTHER_CODE }) },
    NOT_FIRST(`the code at ${OTHER_CODE}`),
  ],
  [
    "3d, versionInfo(1) is withdrawn",
    { versionInfo: firstVersion({ withdrawn: true }) },
    NOT_FIRST("withdrawn"),
  ],
  [
    "4a, versionOfImplementation reverts",
    { versionOfImplementation: REVERTS },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer which version the code at ${CODE} is, and this version says a legal body is created on the factory's first version`,
  ],
  [
    "4b, the list files the code under version 2",
    { versionOfImplementation: 2n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} lists the code at ${CODE} as its first version and files that code under version 2, while this version says a legal body is created on the factory's first version`,
  ],
  [
    "5a, proxyInitCodeHash() reverts",
    { proxyInitCodeHash: REVERTS },
    NOT_ONE_CREATION_CODE("it does not answer proxyInitCodeHash() and predictLegalBody"),
  ],
  [
    "5b, predictLegalBody reverts",
    { predictLegalBody: REVERTS },
    NOT_ONE_CREATION_CODE("it does not answer proxyInitCodeHash() and predictLegalBody"),
  ],
  [
    "5c, predictLegalBody answers another address",
    { predictLegalBody: OTHER_CODE },
    NOT_ONE_CREATION_CODE(
      "predictLegalBody does not answer the CREATE2 address of proxyInitCodeHash()",
    ),
  ],
  [
    "5d, the factory keeps the hash of another creation code than the one it predicts with",
    { proxyInitCodeHash: OTHER_SLOT },
    NOT_ONE_CREATION_CODE(
      "predictLegalBody does not answer the CREATE2 address of proxyInitCodeHash()",
    ),
  ],
  ["6a, the code's proxiableUUID() reverts", { proxiableUUID: REVERTS }, NOT_PROXY_LOGIC],
  [
    "6b, the code's proxiableUUID() names another slot",
    { proxiableUUID: OTHER_SLOT },
    NOT_PROXY_LOGIC,
  ],
  [
    "7a, the code's initializedVersion() reverts",
    { initializedVersion: REVERTS },
    NOT_LOCKED("does not answer initializedVersion() and manager()"),
  ],
  [
    "7b, the code's manager() reverts",
    { manager: REVERTS },
    NOT_LOCKED("does not answer initializedVersion() and manager()"),
  ],
  [
    "7c, the code was set up once and can be set up again",
    { initializedVersion: 1n },
    NOT_LOCKED(`answers initializedVersion() with 1 and manager() with ${zeroAddress}`),
  ],
  [
    "7d, the code has a manager",
    { manager: OTHER_CODE },
    NOT_LOCKED(
      `answers initializedVersion() with 18446744073709551615 and manager() with ${OTHER_CODE}`,
    ),
  ],
  [
    "8a, UPGRADE_EXECUTION_WINDOW() reverts",
    { window: REVERTS },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer how long an upgrade can be carried out once its delay has passed, and this version states 2592000 seconds`,
  ],
  [
    "8b, UPGRADE_EXECUTION_WINDOW() answers 7 days",
    { window: 604_800n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} leaves 604800 seconds to carry out an upgrade once its delay has passed, and this version states 2592000`,
  ],
  [
    "9a, UPGRADE_TYPEHASH() reverts",
    { upgradeTypehash: REVERTS },
    OTHER_SIGNATURE(
      "does not answer what the Guardian Wallet signs for an upgrade and for its cancel",
    ),
  ],
  [
    "9b, UPGRADE_CANCEL_TYPEHASH() reverts",
    { cancelTypehash: REVERTS },
    OTHER_SIGNATURE(
      "does not answer what the Guardian Wallet signs for an upgrade and for its cancel",
    ),
  ],
  [
    "9c, an upgrade is signed in another form",
    { upgradeTypehash: CANCEL_TYPEHASH },
    OTHER_SIGNATURE("takes the Guardian Wallet's signature for an upgrade in another form"),
  ],
  [
    "9d, a cancel is signed in another form",
    { cancelTypehash: UPGRADE_TYPEHASH },
    OTHER_SIGNATURE("takes the Guardian Wallet's signature to cancel an upgrade in another form"),
  ],
  [
    "10a, the factory's MIN_AMENDMENT_DELAY() reverts",
    { factoryMinDelay: REVERTS },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer the bounds of its amendment delay, and this version states 172800 to 2592000`,
  ],
  [
    "10b, the factory's MAX_AMENDMENT_DELAY() answers 31536000",
    { factoryMaxDelay: 31_536_000n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} takes an amendment delay from 172800 to 31536000 seconds, and this version states 172800 to 2592000`,
  ],
  ["11a, the code's MAX_AMENDMENT_DELAY() reverts", { codeMaxDelay: REVERTS }, NOT_CANCELLABLE],
  [
    "11b, the code's MAX_AMENDMENT_DELAY() answers 2592000",
    { codeMaxDelay: 2_592_000n },
    NOT_CANCELLABLE,
  ],
])("a fact that does not hold refuses the start, read %s", async (_, over, message) => {
  await expect(assertLegalBodyContractFacts(chain(over), facts)).rejects.toThrow(
    new Error(message),
  );
});

test("a hash is compared whatever the case of the answer", async () => {
  await expect(
    assertLegalBodyContractFacts(
      chain({
        proxiableUUID: upper(SLOT),
        proxyInitCodeHash: upper(INIT_CODE_HASH),
        upgradeTypehash: upper(UPGRADE_TYPEHASH),
        cancelTypehash: upper(CANCEL_TYPEHASH),
      }),
      facts,
    ),
  ).resolves.toBeUndefined();
});

const transportFault = (functionName: string, address: Address) =>
  new ContractFunctionExecutionError(
    new HttpRequestError({ url: "http://127.0.0.1:1", details: "fetch failed" }),
    { abi: [], functionName, contractAddress: address },
  );

test.each<[string, Partial<Answers>]>([
  ["1", { implementation: transportFault("implementation", FACTORY) }],
  ["2", { versionCount: transportFault("versionCount", FACTORY) }],
  ["3", { versionInfo: transportFault("versionInfo", FACTORY) }],
  ["4", { versionOfImplementation: transportFault("versionOfImplementation", FACTORY) }],
  ["5", { predictLegalBody: transportFault("predictLegalBody", FACTORY) }],
  ["6", { proxiableUUID: transportFault("proxiableUUID", CODE) }],
  ["7", { manager: transportFault("manager", CODE) }],
  ["8", { window: transportFault("UPGRADE_EXECUTION_WINDOW", FACTORY) }],
  ["9", { cancelTypehash: transportFault("UPGRADE_CANCEL_TYPEHASH", FACTORY) }],
  ["10", { factoryMinDelay: transportFault("MIN_AMENDMENT_DELAY", FACTORY) }],
  ["11", { codeMaxDelay: transportFault("MAX_AMENDMENT_DELAY", CODE) }],
  ["2, a bare error", { versionCount: new Error("socket hang up") }],
])("a node that cannot answer read %s is a fault, not a refusal", async (_, over) => {
  const down = Object.values(over)[0];
  const failed = await failure(over);
  expect(failed.message).toMatch(/could not verify.*RPC read failed/s);
  expect(failed.message).toContain(VERSION);
  expect(failed.message).not.toContain("cannot be served");
  expect(failed.cause).toBe(down);
});

test("the reads are made in order, and a refusal stops them", async () => {
  const calls: string[] = [];
  await assertLegalBodyContractFacts(chain({}, calls), facts);
  expect(calls).toHaveLength(15);
  // Reads made together have no fixed order between them: each step is compared as a set.
  const steps: [number, string[]][] = [
    [1, [at(FACTORY, "implementation")]],
    [1, [at(FACTORY, "versionCount")]],
    [1, [at(FACTORY, "versionInfo")]],
    [1, [at(FACTORY, "versionOfImplementation")]],
    [2, [at(FACTORY, "proxyInitCodeHash"), at(FACTORY, "predictLegalBody")]],
    [1, [at(CODE, "proxiableUUID")]],
    [2, [at(CODE, "initializedVersion"), at(CODE, "manager")]],
    [1, [at(FACTORY, "UPGRADE_EXECUTION_WINDOW")]],
    [2, [at(FACTORY, "UPGRADE_TYPEHASH"), at(FACTORY, "UPGRADE_CANCEL_TYPEHASH")]],
    [2, [at(FACTORY, "MIN_AMENDMENT_DELAY"), at(FACTORY, "MAX_AMENDMENT_DELAY")]],
    [1, [at(CODE, "MAX_AMENDMENT_DELAY")]],
  ];
  let from = 0;
  for (const [count, reads] of steps) {
    expect(new Set(calls.slice(from, from + count))).toEqual(new Set(reads));
    from += count;
  }

  const stopped: string[] = [];
  await expect(
    assertLegalBodyContractFacts(chain({ versionCount: REVERTS }, stopped), facts),
  ).rejects.toThrow(/keeps no list of versions/);
  expect(stopped).toEqual([at(FACTORY, "implementation"), at(FACTORY, "versionCount")]);
});

test("the two sets of facts exclude each other on one factory", async () => {
  // This factory lists versions and predicts the address of an ERC-1967 proxy, not of a minimal
  // proxy: the proof written for fixed copies refuses it at its second read.
  await expect(
    assertLegalBodyContractFacts(chain(), {
      factory: FACTORY,
      facts: "fixed_copy_cancellable_dissolution",
      agreementVersion: "an-agreement-for-fixed-copies",
    }),
  ).rejects.toThrow(/does not create each legal body as a fixed copy/);
});

test("each named set of facts has a line for the start log", () => {
  expect(Object.keys(LEGAL_BODY_CONTRACT_FACTS_PROVED).sort()).toEqual([
    "fixed_copy_cancellable_dissolution",
    "guardian_signed_upgrades_cancellable_dissolution",
  ]);
  for (const line of Object.values(LEGAL_BODY_CONTRACT_FACTS_PROVED)) {
    expect(line).toContain("amendment delay bounds");
    expect(line).toContain("a dissolution its starter can cancel");
  }
});
