import {
  type Abi,
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  type Hex,
  HttpRequestError,
  type PublicClient,
  getAddress,
  getContractAddress,
  hexToBigInt,
  keccak256,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { describe, expect, test } from "vitest";
import {
  LEGAL_BODY_CONTRACT_FACTS_PROVED,
  assertLegalBodyContractFacts,
} from "../../../src/adapters/arc/bootVerify";

/**
 * The start check for an agreement written for legal bodies their guardian can upgrade, on the
 * legal body contract with a changeable Guardian Wallet, a recovery wallet and the adoption on
 * chain (`guardian_signed_changes_adoption_on_chain`): what it reads, in which order, and what
 * each refusal says. And the facts name of the earlier contract, which this build refuses.
 */

const FACTORY = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
const CODE = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;
const OTHER_CODE = "0x000000000000000000000000000000000000dEaD" as Address;
/** The code of a later version, the one a deployment offers when its start version is 2. */
const START_CODE = getAddress("0x00000000000000000000000000000000000c0de2");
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

/** The type strings of `back/src/LegalBodyFactory.sol`, copied character for character. */
const UPGRADE_TYPE =
  "LegalBodyUpgrade(address legalBody,uint256 version,address implementation,uint256 nonce,uint256 deadline)";
const UPGRADE_CANCEL_TYPE =
  "LegalBodyUpgradeCancel(address legalBody,uint256 version,uint256 nonce,uint256 deadline)";
const ADOPTION_TYPE =
  "LegalBodyAdoption(string statement,uint256 agentId,address agentKey,address guardian,uint256 amendmentDelay,bytes32 operatingAgreementHash,uint256 version,address implementation,uint256 issuedAt)";
const AMENDMENT_TYPE =
  "OperatingAgreementUpdate(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)";
const AMENDMENT_CANCEL_TYPE =
  "OperatingAgreementUpdateCancel(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)";
const GUARDIAN_CHANGE_TYPE =
  "GuardianChange(string statement,address legalBody,address currentGuardian,address newGuardian,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)";
const GUARDIAN_CHANGE_CANCEL_TYPE =
  "GuardianChangeCancel(address legalBody,address newGuardian,uint256 nonce,uint256 deadline)";
const RECOVERY_WALLET_TYPE =
  "RecoveryWallet(address legalBody,address recoveryWallet,uint256 nonce,uint256 deadline)";
const GUARDIAN_RECOVERY_TYPE =
  "GuardianRecovery(string statement,address legalBody,address currentGuardian,address recoveryWallet,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)";
const RELINK_TYPE =
  "LegalBodyRelink(address legalBody,uint256 agentId,address identityOwner,uint256 nonce,uint256 deadline)";

const hashOf = (type: string) => keccak256(toHex(type));
/** The hash of the same type with its last field typed otherwise: a form one field away. */
const nearMiss = (type: string) => hashOf(type.replace(/uint256 (\w+)\)$/, "uint64 $1)"));

/** What the Guardian Wallet signs for an upgrade, and for its cancel. */
const UPGRADE_TYPEHASH = hashOf(UPGRADE_TYPE);
const CANCEL_TYPEHASH = hashOf(UPGRADE_CANCEL_TYPE);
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

/** What the thirty reads answer, twenty-six at the factory and four at the code, and the four
 *  reads at the start version's code, made when the start version is not the first. */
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
  registrar: Answer;
  codeMaxDelay: Answer;
  guardianChangeMinDelay: Answer;
  guardianRecoveryDelay: Answer;
  maxAdoptionAge: Answer;
  minVersionAge: Answer;
  maxStatementBytes: Answer;
  adoptionTypehash: Answer;
  amendmentTypehash: Answer;
  amendmentCancelTypehash: Answer;
  guardianChangeTypehash: Answer;
  guardianChangeCancelTypehash: Answer;
  guardianRecoveryTypehash: Answer;
  recoveryWalletTypehash: Answer;
  relinkTypehash: Answer;
  disavowalWindow: Answer;
  signatureWindow: Answer;
  startProxiableUUID: Answer;
  startInitializedVersion: Answer;
  startRegistrar: Answer;
  startCodeMaxDelay: Answer;
}

/**
 * The seven other signatures the factory takes, in the order the proof compares them: the answer
 * that holds the factory's type hash, its getter, the type string it is the hash of, and how a
 * refusal names the signature and what it names.
 */
const SIGNATURES = [
  {
    key: "amendmentTypehash",
    getter: "AMENDMENT_TYPEHASH",
    type: AMENDMENT_TYPE,
    signature: "the Guardian Wallet's approval of an amendment",
    names:
      "the legal body, the fingerprint of the new operating agreement, a number that works once and a time limit",
  },
  {
    key: "amendmentCancelTypehash",
    getter: "AMENDMENT_CANCEL_TYPEHASH",
    type: AMENDMENT_CANCEL_TYPE,
    signature: "the Guardian Wallet's cancel of an amendment",
    names:
      "the legal body, the fingerprint of the amendment it cancels, a number that works once and a time limit",
  },
  {
    key: "guardianChangeTypehash",
    getter: "GUARDIAN_CHANGE_TYPEHASH",
    type: GUARDIAN_CHANGE_TYPE,
    signature: "the Guardian Wallet's and the new wallet's approval of a change of guardian",
    names:
      "the words by which the new wallet takes the legal body over, the legal body, the Guardian Wallet, the new wallet, the fingerprint of the operating agreement in force, a number that works once and a time limit",
  },
  {
    key: "guardianChangeCancelTypehash",
    getter: "GUARDIAN_CHANGE_CANCEL_TYPEHASH",
    type: GUARDIAN_CHANGE_CANCEL_TYPE,
    signature: "the Guardian Wallet's cancel of a change of guardian",
    names: "the legal body, the new wallet, a number that works once and a time limit",
  },
  {
    key: "guardianRecoveryTypehash",
    getter: "GUARDIAN_RECOVERY_TYPEHASH",
    type: GUARDIAN_RECOVERY_TYPE,
    signature: "the recovery wallet's start of a recovery",
    names:
      "the words by which the recovery wallet takes the legal body over, the legal body, the Guardian Wallet, the recovery wallet, the fingerprint of the operating agreement in force, a number that works once and a time limit",
  },
  {
    key: "recoveryWalletTypehash",
    getter: "RECOVERY_WALLET_TYPEHASH",
    type: RECOVERY_WALLET_TYPE,
    signature: "the Guardian Wallet's naming of a recovery wallet",
    names: "the legal body, the recovery wallet, a number that works once and a time limit",
  },
  {
    key: "relinkTypehash",
    getter: "RELINK_TYPEHASH",
    type: RELINK_TYPE,
    signature: "the identity owner's and the Guardian Wallet's approval of a re-link",
    names:
      "the legal body, the agent, the identity owner, a number that works once and a time limit",
  },
] as const satisfies readonly {
  key: keyof Answers;
  getter: string;
  type: string;
  signature: string;
  names: string;
}[];

const firstVersion = (over: Partial<VersionInfo> = {}): VersionInfo => ({
  implementation: CODE,
  publishedAt: 1n,
  withdrawn: false,
  codehash: toHex(2n, { size: 32 }),
  ...over,
});

const at = (address: Address, functionName: string) => `${address.toLowerCase()} ${functionName}`;

/** Every answer as the factory and its code answer, each value written out here. */
const STATED: Answers = {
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
  registrar: zeroAddress,
  codeMaxDelay: 31_536_000n,
  guardianChangeMinDelay: 1_209_600n,
  guardianRecoveryDelay: 2_592_000n,
  maxAdoptionAge: 604_800n,
  minVersionAge: 604_800n,
  maxStatementBytes: 2_048n,
  adoptionTypehash: hashOf(ADOPTION_TYPE),
  amendmentTypehash: hashOf(AMENDMENT_TYPE),
  amendmentCancelTypehash: hashOf(AMENDMENT_CANCEL_TYPE),
  guardianChangeTypehash: hashOf(GUARDIAN_CHANGE_TYPE),
  guardianChangeCancelTypehash: hashOf(GUARDIAN_CHANGE_CANCEL_TYPE),
  guardianRecoveryTypehash: hashOf(GUARDIAN_RECOVERY_TYPE),
  recoveryWalletTypehash: hashOf(RECOVERY_WALLET_TYPE),
  relinkTypehash: hashOf(RELINK_TYPE),
  disavowalWindow: 1_209_600n,
  signatureWindow: 86_400n,
  startProxiableUUID: SLOT,
  startInitializedVersion: LOCKED,
  startRegistrar: zeroAddress,
  startCodeMaxDelay: 31_536_000n,
};

/** The reads the later contract added: a factory of the earlier contract answers none of them. */
const LATER_READS = [
  "guardianChangeMinDelay",
  "guardianRecoveryDelay",
  "maxAdoptionAge",
  "minVersionAge",
  "maxStatementBytes",
  "adoptionTypehash",
  ...SIGNATURES.map((s) => s.key),
  "disavowalWindow",
] as const satisfies readonly (keyof Answers)[];

/**
 * A chain that answers by address and function name. Every other read reverts, as a contract
 * without that function answers. `calls`, when given, records each read in the order it was made.
 */
function chain(over: Partial<Answers> = {}, calls?: string[]): PublicClient {
  const a: Answers = { ...STATED, ...over };
  const answers = new Map<string, Answer>([
    [at(FACTORY, "implementation"), a.implementation],
    [at(FACTORY, "versionCount"), a.versionCount],
    [at(FACTORY, "versionInfo"), a.versionInfo],
    [at(FACTORY, "versionOfImplementation"), a.versionOfImplementation],
    [at(FACTORY, "proxyInitCodeHash"), a.proxyInitCodeHash],
    [at(FACTORY, "predictLegalBody"), a.predictLegalBody],
    [at(FACTORY, "EXECUTION_WINDOW"), a.window],
    [at(FACTORY, "UPGRADE_TYPEHASH"), a.upgradeTypehash],
    [at(FACTORY, "UPGRADE_CANCEL_TYPEHASH"), a.cancelTypehash],
    [at(FACTORY, "MIN_AMENDMENT_DELAY"), a.factoryMinDelay],
    [at(FACTORY, "MAX_AMENDMENT_DELAY"), a.factoryMaxDelay],
    [at(FACTORY, "GUARDIAN_CHANGE_MIN_DELAY"), a.guardianChangeMinDelay],
    [at(FACTORY, "GUARDIAN_RECOVERY_DELAY"), a.guardianRecoveryDelay],
    [at(FACTORY, "MAX_ADOPTION_AGE"), a.maxAdoptionAge],
    [at(FACTORY, "MIN_VERSION_AGE"), a.minVersionAge],
    [at(FACTORY, "MAX_STATEMENT_BYTES"), a.maxStatementBytes],
    [at(FACTORY, "ADOPTION_TYPEHASH"), a.adoptionTypehash],
    ...SIGNATURES.map((s) => [at(FACTORY, s.getter), a[s.key]] as const),
    [at(FACTORY, "DISAVOWAL_WINDOW"), a.disavowalWindow],
    [at(FACTORY, "MAX_SIGNATURE_WINDOW"), a.signatureWindow],
    [at(CODE, "proxiableUUID"), a.proxiableUUID],
    [at(CODE, "initializedVersion"), a.initializedVersion],
    [at(CODE, "registrar"), a.registrar],
    [at(CODE, "MAX_AMENDMENT_DELAY"), a.codeMaxDelay],
    [at(START_CODE, "proxiableUUID"), a.startProxiableUUID],
    [at(START_CODE, "initializedVersion"), a.startInitializedVersion],
    [at(START_CODE, "registrar"), a.startRegistrar],
    [at(START_CODE, "MAX_AMENDMENT_DELAY"), a.startCodeMaxDelay],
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

/** The facts, for a deployment whose start version is the first. */
const facts = {
  factory: FACTORY,
  facts: "guardian_signed_changes_adoption_on_chain" as const,
  agreementVersion: VERSION,
  start: { version: 1n, implementation: CODE },
};

/** The facts, for a deployment whose start version is 2, at its own code. */
const onStartVersion2 = { ...facts, start: { version: 2n, implementation: START_CODE } };

/** The error the check fails with. Fails if it passes. */
async function failure(over: Partial<Answers>, p: typeof facts = facts): Promise<Error> {
  return assertLegalBodyContractFacts(chain(over), p).then(
    () => {
      throw new Error("expected the start check to fail, but it passed");
    },
    (err: unknown) => err as Error,
  );
}

const REFUSED = `boot: LEGAL_BODY_AGREEMENT_VERSION ${VERSION} cannot be served: `;
const NOT_FIRST = (first: string) =>
  `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} creates each legal body from the code at ${CODE}, and its first version is ${first}, while this version says a legal body is created from the code of the factory's first version`;
/** How a refusal of reads 6, 7 and 11 names the code it read: the first version's, or the start
 *  version's when the start version is not the first. */
const FIRST_CODE = `every legal body of LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} is created from the code of its first version, at ${CODE}`;
const START_VERSION_CODE = `a legal body of LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} created now runs the code of the start version, LEGAL_BODY_START_VERSION 2, at ${START_CODE}`;
const NOT_PROXY_LOGIC = (named: string) =>
  `${REFUSED}${named}, which does not answer proxiableUUID() with the ERC-1967 implementation slot, and this version says a legal body keeps one address while its code moves to a later version`;
const NOT_ONE_CREATION_CODE = (how: string) =>
  `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not create every legal body from one creation code at the address it predicts (${how}), and this version says a legal body keeps one address for its whole life`;
const NOT_LOCKED = (answers: string, named = FIRST_CODE) =>
  `${REFUSED}${named}, which ${answers}, while locked legal-body code answers initializedVersion() with 18446744073709551615 and registrar() with the zero address, and this version says an upgrade is carried out only if the version's one-time setup step is counted under its number`;
const OTHER_SIGNATURE = (how: string) =>
  `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} ${how}, and this version says an upgrade's signature names the legal body, the version, the address of that version's code, a number that works once and a time limit, and a cancel's names the legal body, the version, that number and a time limit`;
const NOT_CANCELLABLE = (named: string) =>
  `${REFUSED}${named}, under which the wallet that started a dissolution cannot cancel it, and this version says the Guardian Wallet can`;
const NO_WINDOW = `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer how long a scheduled amendment, upgrade or change of guardian can be carried out once its wait has passed, and this version states 2592000 seconds`;
const NO_GUARDIAN_WAITS = `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer how long a change of guardian waits, and this version states at least 1209600 seconds for a change and 2592000 seconds for a recovery`;
const GUARDIAN_WAITS = (change: bigint, recovery: bigint) =>
  `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} makes a change of guardian wait at least ${change} seconds and a recovery ${recovery} seconds, and this version states 1209600 and 2592000`;
const NO_ADOPTION_RULES = `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer the rules by which it takes the Guardian Wallet's adoption, and this version says a legal body is created only from that adoption, checked by the factory`;
const OTHER_FORMS = `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer the form of the signatures it takes for an amendment and its cancel, a change of guardian and its cancel, a recovery, a recovery wallet and a re-link, and this version says what each names`;
const NO_TAKE_BACK_WINDOW = `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer how long after its creation a legal body can be taken back, and this version states 1209600 seconds`;
const NO_SIGNATURE_WINDOW = `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer how long before its time limit it accepts a signed approval other than the adoption, and this version states 86400 seconds`;

test("the facts hold on a factory that lists versions, creates each legal body as a proxy from the first, and answers every wait, limit and form as stated", async () => {
  await expect(assertLegalBodyContractFacts(chain(), facts)).resolves.toBeUndefined();
});

test("a factory with more than one version still holds: only the first is the code every legal body is created from", async () => {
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
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} does not answer which version the code at ${CODE} is, and this version says a legal body is created from the code of the factory's first version`,
  ],
  [
    "4b, the list files the code under version 2",
    { versionOfImplementation: 2n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} lists the code at ${CODE} as its first version and files that code under version 2, while this version says a legal body is created from the code of the factory's first version`,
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
  [
    "6a, the code's proxiableUUID() reverts",
    { proxiableUUID: REVERTS },
    NOT_PROXY_LOGIC(FIRST_CODE),
  ],
  [
    "6b, the code's proxiableUUID() names another slot",
    { proxiableUUID: OTHER_SLOT },
    NOT_PROXY_LOGIC(FIRST_CODE),
  ],
  [
    "7a, the code's initializedVersion() reverts",
    { initializedVersion: REVERTS },
    NOT_LOCKED("does not answer initializedVersion() and registrar()"),
  ],
  [
    "7b, the code's registrar() reverts",
    { registrar: REVERTS },
    NOT_LOCKED("does not answer initializedVersion() and registrar()"),
  ],
  [
    "7c, the code was set up once and can be set up again",
    { initializedVersion: 1n },
    NOT_LOCKED(`answers initializedVersion() with 1 and registrar() with ${zeroAddress}`),
  ],
  [
    "7d, the code has a registrar",
    { registrar: OTHER_CODE },
    NOT_LOCKED(
      `answers initializedVersion() with 18446744073709551615 and registrar() with ${OTHER_CODE}`,
    ),
  ],
  ["8a, EXECUTION_WINDOW() reverts", { window: REVERTS }, NO_WINDOW],
  [
    "8b, EXECUTION_WINDOW() answers 7 days",
    { window: 604_800n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} leaves 604800 seconds to carry out a scheduled amendment, upgrade or change of guardian once its wait has passed, and this version states 2592000`,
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
  [
    "11a, the code's MAX_AMENDMENT_DELAY() reverts",
    { codeMaxDelay: REVERTS },
    NOT_CANCELLABLE(FIRST_CODE),
  ],
  [
    "11b, the code's MAX_AMENDMENT_DELAY() answers 2592000",
    { codeMaxDelay: 2_592_000n },
    NOT_CANCELLABLE(FIRST_CODE),
  ],
  [
    "12a, GUARDIAN_CHANGE_MIN_DELAY() reverts",
    { guardianChangeMinDelay: REVERTS },
    NO_GUARDIAN_WAITS,
  ],
  ["12b, GUARDIAN_RECOVERY_DELAY() reverts", { guardianRecoveryDelay: REVERTS }, NO_GUARDIAN_WAITS],
  [
    "12c, GUARDIAN_CHANGE_MIN_DELAY() answers 2 days",
    { guardianChangeMinDelay: 172_800n },
    GUARDIAN_WAITS(172_800n, 2_592_000n),
  ],
  [
    "12d, GUARDIAN_RECOVERY_DELAY() answers 14 days",
    { guardianRecoveryDelay: 1_209_600n },
    GUARDIAN_WAITS(1_209_600n, 1_209_600n),
  ],
  ["13a, MAX_ADOPTION_AGE() reverts", { maxAdoptionAge: REVERTS }, NO_ADOPTION_RULES],
  ["13b, MIN_VERSION_AGE() reverts", { minVersionAge: REVERTS }, NO_ADOPTION_RULES],
  ["13c, MAX_STATEMENT_BYTES() reverts", { maxStatementBytes: REVERTS }, NO_ADOPTION_RULES],
  ["13d, ADOPTION_TYPEHASH() reverts", { adoptionTypehash: REVERTS }, NO_ADOPTION_RULES],
  [
    "13e, MAX_ADOPTION_AGE() answers 1 day",
    { maxAdoptionAge: 86_400n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} creates a legal body from an adoption up to 86400 seconds after it was signed, and this version states 604800`,
  ],
  [
    "13f, MIN_VERSION_AGE() answers 0",
    { minVersionAge: 0n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} creates a legal body on a version other than the first once that version has been published 0 seconds, and this version states 604800`,
  ],
  [
    "13g, MAX_STATEMENT_BYTES() answers 1024",
    { maxStatementBytes: 1_024n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} takes words of adoption, of a change of guardian and of a recovery of up to 1024 bytes, and this version states 2048`,
  ],
  [
    "13h, the adoption is signed in another form",
    { adoptionTypehash: nearMiss(ADOPTION_TYPE) },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} takes the Guardian Wallet's adoption in another form, and this version says the adoption names its words, the agent, the agent's key, the Guardian Wallet, the amendment delay, the fingerprint of the operating agreement, the version the legal body starts on and the address of its code, and the time it was signed`,
  ],
  ...SIGNATURES.map(
    (s, i) =>
      [`14${"abcdefg"[i]}, ${s.getter}() reverts`, { [s.key]: REVERTS }, OTHER_FORMS] as [
        string,
        Partial<Answers>,
        string,
      ],
  ),
  ...SIGNATURES.map(
    (s, i) =>
      [
        `14${"hijklmn"[i]}, ${s.getter}() is the hash of another form`,
        { [s.key]: nearMiss(s.type) },
        `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} takes ${s.signature} in another form, and this version says it names ${s.names}`,
      ] as [string, Partial<Answers>, string],
  ),
  ["15a, DISAVOWAL_WINDOW() reverts", { disavowalWindow: REVERTS }, NO_TAKE_BACK_WINDOW],
  [
    "15b, DISAVOWAL_WINDOW() answers 30 days",
    { disavowalWindow: 2_592_000n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} lets a legal body be taken back up to 2592000 seconds after its creation, and this version states 1209600`,
  ],
  ["16a, MAX_SIGNATURE_WINDOW() reverts", { signatureWindow: REVERTS }, NO_SIGNATURE_WINDOW],
  [
    "16b, MAX_SIGNATURE_WINDOW() answers 7 days",
    { signatureWindow: 604_800n },
    `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} accepts a signed approval other than the adoption up to 604800 seconds before its time limit, and this version states 86400`,
  ],
])(
  "a fact that does not hold refuses the start, read %s; a refusal of reads 6, 7 and 11 names the first version's code",
  async (_, over, message) => {
    await expect(assertLegalBodyContractFacts(chain(over), facts)).rejects.toThrow(
      new Error(message),
    );
  },
);

test("each other signature's form is the contract's own: a near miss of one field is refused, the hash of another signature's type too", async () => {
  // Every pair of the seven, each answered with the other's hash: no two are taken for each other.
  for (const s of SIGNATURES)
    for (const other of SIGNATURES) {
      if (other === s) continue;
      const failed = await failure({ [s.key]: hashOf(other.type) } as Partial<Answers>);
      expect(failed.message, `${s.getter} answers ${other.getter}`).toBe(
        `${REFUSED}LEGAL_BODY_FACTORY_ADDRESS ${FACTORY} takes ${s.signature} in another form, and this version says it names ${s.names}`,
      );
    }
});

test("a hash is compared whatever the case of the answer", async () => {
  await expect(
    assertLegalBodyContractFacts(
      chain({
        proxiableUUID: upper(SLOT),
        proxyInitCodeHash: upper(INIT_CODE_HASH),
        upgradeTypehash: upper(UPGRADE_TYPEHASH),
        cancelTypehash: upper(CANCEL_TYPEHASH),
        adoptionTypehash: upper(hashOf(ADOPTION_TYPE)),
        ...Object.fromEntries(SIGNATURES.map((s) => [s.key, upper(hashOf(s.type))])),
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
  ["7", { registrar: transportFault("registrar", CODE) }],
  ["8", { window: transportFault("EXECUTION_WINDOW", FACTORY) }],
  ["9", { cancelTypehash: transportFault("UPGRADE_CANCEL_TYPEHASH", FACTORY) }],
  ["10", { factoryMinDelay: transportFault("MIN_AMENDMENT_DELAY", FACTORY) }],
  ["11", { codeMaxDelay: transportFault("MAX_AMENDMENT_DELAY", CODE) }],
  ["12", { guardianRecoveryDelay: transportFault("GUARDIAN_RECOVERY_DELAY", FACTORY) }],
  ["13", { adoptionTypehash: transportFault("ADOPTION_TYPEHASH", FACTORY) }],
  ["14", { relinkTypehash: transportFault("RELINK_TYPEHASH", FACTORY) }],
  ["15", { disavowalWindow: transportFault("DISAVOWAL_WINDOW", FACTORY) }],
  ["16", { signatureWindow: transportFault("MAX_SIGNATURE_WINDOW", FACTORY) }],
  ["2, a bare error", { versionCount: new Error("socket hang up") }],
])("a node that cannot answer read %s is a fault, not a refusal", async (_, over) => {
  const down = Object.values(over)[0];
  const failed = await failure(over);
  expect(failed.message).toMatch(/could not verify.*RPC read failed/s);
  expect(failed.message).toContain(VERSION);
  expect(failed.message).not.toContain("cannot be served");
  expect(failed.cause).toBe(down);
});

/** The thirty reads, step by step: how many reads each step makes, and which. Reads made
 *  together have no fixed order between them: each step is compared as a set. */
const STEPS: [number, string[]][] = [
  [1, [at(FACTORY, "implementation")]],
  [1, [at(FACTORY, "versionCount")]],
  [1, [at(FACTORY, "versionInfo")]],
  [1, [at(FACTORY, "versionOfImplementation")]],
  [2, [at(FACTORY, "proxyInitCodeHash"), at(FACTORY, "predictLegalBody")]],
  [1, [at(CODE, "proxiableUUID")]],
  [2, [at(CODE, "initializedVersion"), at(CODE, "registrar")]],
  [1, [at(FACTORY, "EXECUTION_WINDOW")]],
  [2, [at(FACTORY, "UPGRADE_TYPEHASH"), at(FACTORY, "UPGRADE_CANCEL_TYPEHASH")]],
  [2, [at(FACTORY, "MIN_AMENDMENT_DELAY"), at(FACTORY, "MAX_AMENDMENT_DELAY")]],
  [1, [at(CODE, "MAX_AMENDMENT_DELAY")]],
  [2, [at(FACTORY, "GUARDIAN_CHANGE_MIN_DELAY"), at(FACTORY, "GUARDIAN_RECOVERY_DELAY")]],
  [
    4,
    [
      at(FACTORY, "MAX_ADOPTION_AGE"),
      at(FACTORY, "MIN_VERSION_AGE"),
      at(FACTORY, "MAX_STATEMENT_BYTES"),
      at(FACTORY, "ADOPTION_TYPEHASH"),
    ],
  ],
  [7, SIGNATURES.map((s) => at(FACTORY, s.getter))],
  [1, [at(FACTORY, "DISAVOWAL_WINDOW")]],
  [1, [at(FACTORY, "MAX_SIGNATURE_WINDOW")]],
];

/** The calls made, compared step by step with `steps`. */
function expectSteps(calls: readonly string[], steps: readonly [number, string[]][]) {
  let from = 0;
  for (const [count, reads] of steps) {
    expect(new Set(calls.slice(from, from + count))).toEqual(new Set(reads));
    from += count;
  }
}

test("the reads are made in order, and a refusal stops them", async () => {
  const calls: string[] = [];
  await assertLegalBodyContractFacts(chain({}, calls), facts);
  expect(calls).toHaveLength(30);
  expectSteps(calls, STEPS);

  const stopped: string[] = [];
  await expect(
    assertLegalBodyContractFacts(chain({ versionCount: REVERTS }, stopped), facts),
  ).rejects.toThrow(/keeps no list of versions/);
  expect(stopped).toEqual([at(FACTORY, "implementation"), at(FACTORY, "versionCount")]);
});

describe("a start version other than the first: reads 6, 7 and 11 are made on its code too", () => {
  /** The four reads at the start version's code, after read 16. */
  const START_STEPS: [number, string[]][] = [
    [1, [at(START_CODE, "proxiableUUID")]],
    [2, [at(START_CODE, "initializedVersion"), at(START_CODE, "registrar")]],
    [1, [at(START_CODE, "MAX_AMENDMENT_DELAY")]],
  ];

  test("the facts hold when both codes answer as stated, in thirty-four reads: the thirty, then the four at the start version's code", async () => {
    const calls: string[] = [];
    await expect(
      assertLegalBodyContractFacts(chain({ versionCount: 2n }, calls), onStartVersion2),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(34);
    expectSteps(calls, [...STEPS, ...START_STEPS]);
  });

  test("a start version that is the first: no read at any other code, even code that would be refused", async () => {
    const calls: string[] = [];
    await expect(
      assertLegalBodyContractFacts(
        chain(
          {
            versionCount: 2n,
            startProxiableUUID: REVERTS,
            startInitializedVersion: 1n,
            startCodeMaxDelay: REVERTS,
          },
          calls,
        ),
        facts,
      ),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(30);
    expect(calls.filter((call) => call.startsWith(START_CODE.toLowerCase()))).toEqual([]);
  });

  test.each<[string, Partial<Answers>, string]>([
    [
      "6a, its proxiableUUID() reverts",
      { startProxiableUUID: REVERTS },
      NOT_PROXY_LOGIC(START_VERSION_CODE),
    ],
    [
      "6b, its proxiableUUID() names another slot",
      { startProxiableUUID: OTHER_SLOT },
      NOT_PROXY_LOGIC(START_VERSION_CODE),
    ],
    [
      "7a, its initializedVersion() reverts",
      { startInitializedVersion: REVERTS },
      NOT_LOCKED("does not answer initializedVersion() and registrar()", START_VERSION_CODE),
    ],
    [
      "7b, its registrar() reverts",
      { startRegistrar: REVERTS },
      NOT_LOCKED("does not answer initializedVersion() and registrar()", START_VERSION_CODE),
    ],
    [
      "7c, it was set up and can be set up again",
      { startInitializedVersion: 2n },
      NOT_LOCKED(
        `answers initializedVersion() with 2 and registrar() with ${zeroAddress}`,
        START_VERSION_CODE,
      ),
    ],
    [
      "7d, it has a registrar",
      { startRegistrar: OTHER_CODE },
      NOT_LOCKED(
        `answers initializedVersion() with 18446744073709551615 and registrar() with ${OTHER_CODE}`,
        START_VERSION_CODE,
      ),
    ],
    [
      "11a, its MAX_AMENDMENT_DELAY() reverts",
      { startCodeMaxDelay: REVERTS },
      NOT_CANCELLABLE(START_VERSION_CODE),
    ],
    [
      "11b, its MAX_AMENDMENT_DELAY() answers 2592000",
      { startCodeMaxDelay: 2_592_000n },
      NOT_CANCELLABLE(START_VERSION_CODE),
    ],
  ])(
    "a fact that does not hold on the start version's code refuses the start, naming that code, though the first version's holds: read %s",
    async (_, over, message) => {
      const calls: string[] = [];
      await expect(
        assertLegalBodyContractFacts(chain({ versionCount: 2n, ...over }, calls), onStartVersion2),
      ).rejects.toThrow(new Error(message));
      // Each read of the first version's code was made, and answered as stated.
      expectSteps(calls, STEPS);
    },
  );

  test("the first version's code is read first: when both fail the same read, the refusal names the first version's", async () => {
    const failed = await failure(
      { versionCount: 2n, proxiableUUID: REVERTS, startProxiableUUID: REVERTS },
      onStartVersion2,
    );
    expect(failed.message).toBe(NOT_PROXY_LOGIC(FIRST_CODE));
  });

  test.each<[string, Partial<Answers>]>([
    ["6", { startProxiableUUID: transportFault("proxiableUUID", START_CODE) }],
    ["7", { startRegistrar: transportFault("registrar", START_CODE) }],
    ["11", { startCodeMaxDelay: transportFault("MAX_AMENDMENT_DELAY", START_CODE) }],
  ])(
    "a node that cannot answer read %s at the start version's code is a fault, not a refusal",
    async (_, over) => {
      const down = Object.values(over)[0];
      const failed = await failure({ versionCount: 2n, ...over }, onStartVersion2);
      expect(failed.message).toMatch(/could not verify.*RPC read failed/s);
      expect(failed.message).toContain(VERSION);
      expect(failed.message).not.toContain("cannot be served");
      expect(failed.cause).toBe(down);
    },
  );
});

test("the two sets of facts the proofs read exclude each other on one factory", async () => {
  // This factory lists versions and predicts the address of an ERC-1967 proxy, not of a minimal
  // proxy: the proof written for fixed copies refuses it at its second read.
  await expect(
    assertLegalBodyContractFacts(chain(), {
      factory: FACTORY,
      facts: "fixed_copy_cancellable_dissolution",
      agreementVersion: "an-agreement-for-fixed-copies",
      start: { version: 1n, implementation: CODE },
    }),
  ).rejects.toThrow(/does not create each legal body as a fixed copy/);
});

describe("the facts of the legal body contract before the change of guardian wallet, the recovery wallet and the adoption on chain", () => {
  const earlier = {
    factory: FACTORY,
    facts: "guardian_signed_upgrades_cancellable_dissolution" as const,
    agreementVersion: VERSION,
    start: { version: 1n, implementation: CODE },
  };
  const EARLIER = `${REFUSED}this agreement was written for the legal body contract before the change of guardian wallet, the recovery wallet and the adoption on chain, and this server serves the factory of the later contract`;

  /** The error the check fails with. Fails if it passes. */
  const refusedOn = (client: PublicClient) =>
    assertLegalBodyContractFacts(client, earlier).then(
      () => {
        throw new Error("expected the start check to refuse, but it passed");
      },
      (err: unknown) => err as Error,
    );

  test.each<[string, Partial<Answers>]>([
    ["a factory that answers every read of the later contract's facts as stated", {}],
    [
      "a factory that answers the reads the earlier contract's facts were proved by, and none the later contract added",
      Object.fromEntries(LATER_READS.map((k) => [k, REVERTS])) as Partial<Answers>,
    ],
    ["a factory of fixed copies, with no list of versions", { versionCount: REVERTS }],
    [
      "a node that answers no read",
      Object.fromEntries(
        (Object.keys(STATED) as (keyof Answers)[]).map((k) => [k, new Error("socket hang up")]),
      ) as Partial<Answers>,
    ],
  ])("are refused at start, before any read, on %s", async (_, over) => {
    const calls: string[] = [];
    const failed = await refusedOn(chain(over, calls));
    expect(failed.message).toBe(EARLIER);
    expect(failed.message).not.toMatch(/could not verify|RPC read failed/);
    expect(calls).toEqual([]);
  });
});

test("a facts name with no proof does not compile, and stops the start if it is reached anyway", async () => {
  const calls: string[] = [];
  await expect(
    assertLegalBodyContractFacts(chain({}, calls), {
      factory: FACTORY,
      // @ts-expect-error a name with no proof is not a facts name
      facts: "guardian_signed_changes",
      agreementVersion: VERSION,
      start: { version: 1n, implementation: CODE },
    }),
  ).rejects.toThrow(
    new Error("boot: no proof is written for the contract facts guardian_signed_changes"),
  );
  expect(calls).toEqual([]);
});

test("each named set of facts has a line for the start log", () => {
  expect(Object.keys(LEGAL_BODY_CONTRACT_FACTS_PROVED).sort()).toEqual([
    "fixed_copy_cancellable_dissolution",
    "guardian_signed_changes_adoption_on_chain",
    "guardian_signed_upgrades_cancellable_dissolution",
  ]);
  for (const line of Object.values(LEGAL_BODY_CONTRACT_FACTS_PROVED)) {
    expect(line).toContain("amendment delay bounds");
    expect(line).toContain("a dissolution its starter can cancel");
  }
  expect(LEGAL_BODY_CONTRACT_FACTS_PROVED.guardian_signed_changes_adoption_on_chain).toBe(
    "a list of versions whose first is the code every legal body is created from, one creation code for every legal body at the address the factory predicts, locked code a legal body can leave by an upgrade, thirty days to carry out a scheduled amendment, upgrade or change of guardian, what the Guardian Wallet signs for an upgrade and for its cancel, amendment delay bounds, a dissolution its starter can cancel, a change of guardian that waits at least fourteen days and a recovery thirty, the adoption the factory checks with its age, the age of its version, the length of its words and its form, what each other signature names, a take-back that closes fourteen days after creation",
  );
});
