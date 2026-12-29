import {
  type Abi,
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type Hex,
  HttpRequestError,
  type PublicClient,
  createPublicClient,
  decodeFunctionData,
  encodeErrorResult,
  encodeFunctionResult,
  isAddressEqual,
  keccak256,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { afterEach, describe, expect, test, vi } from "vitest";
import { legalBodyFactoryAbi } from "../../../src/abis/generated";
import {
  CONTROLLER_GRANTED_SELECTORS,
  LEGAL_BODY_GRANTED_SELECTORS,
  LEGAL_BODY_RELEASE_SELECTORS,
  LEGAL_BODY_TAKE_BACK_SELECTORS,
  STATED_MIN_VERSION_AGE,
  assertLegalBodyContractFacts,
  assertLegalBodyFactoryWiring,
  assertStartVersionOffered,
  selectorRole,
} from "../../../src/adapters/arc/bootVerify";
import { standingRoles } from "../../../src/monitor/events";
import {
  FAKE_NODE_CHAIN,
  type FakeRpcNode,
  type NodeAnswer,
  fakeRpcNode,
  nodeRevert,
} from "../../helpers/fakeRpcNode";

const CONTROLLER = "0x9526E228E94A125843B2d010c1155780CBBAFb5c" as Address;
const LB_FACTORY = "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456" as Address;
const REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as Address;
const EXECUTOR = "0x000000000000000000000000000000000000000b" as Address;
const OTHER = "0x00000000000000000000000000000000000000ff" as Address;
const NO_CODE = "0x00000000000000000000000000000000000dead1" as Address;
const CHAIN_ID = 5042002;
/** What the public testnet factory at LB_FACTORY answers: `implementation()`, and
 *  `predictLegalBody(0)`, the address of a minimal proxy to that code (read on Arc testnet,
 *  1 Dec 2026). The address a factory that creates fixed copies predicts. */
const FIXED_COPY_CODE = "0xc2e89ABf562f2EB366e4dde42325af16EeF542a6" as Address;
const FIXED_COPY_AT_ZERO_SALT = "0xdd86Dca1D42E365eEAb5535078560e1098d7c722" as Address;

test("the legal-body grant set is exactly the factory's two relayed functions, in order", () => {
  expect(LEGAL_BODY_GRANTED_SELECTORS.map((s) => s.name)).toEqual([
    "LegalBodyFactory.createLegalBody",
    "LegalBodyFactory.scheduleOperatingAgreementUpdate",
  ]);
  expect(LEGAL_BODY_GRANTED_SELECTORS[0]!.selector).toBe(
    toFunctionSelector(
      "createLegalBody((uint256,address,uint256,bytes32,uint256),bytes,(string,address,uint256,uint256,bytes))",
    ),
  );
  expect(LEGAL_BODY_GRANTED_SELECTORS[1]!.selector).toBe(
    toFunctionSelector("scheduleOperatingAgreementUpdate(address,bytes32,uint256,bytes)"),
  );
});

test("no legal-body selector collides with a standing controller grant", () => {
  const standing = new Set(CONTROLLER_GRANTED_SELECTORS.map((s) => s.selector));
  for (const s of LEGAL_BODY_GRANTED_SELECTORS) expect(standing.has(s.selector)).toBe(false);
});

test("the monitor treats the two legal-body grants as standing roles (WARN, not CRITICAL)", () => {
  const roles = standingRoles();
  expect(roles.size).toBe(
    CONTROLLER_GRANTED_SELECTORS.length + LEGAL_BODY_GRANTED_SELECTORS.length,
  );
  for (const s of LEGAL_BODY_GRANTED_SELECTORS)
    expect(roles.has(selectorRole(s.selector).toLowerCase() as `0x${string}`)).toBe(true);
});

const CREATE = LEGAL_BODY_GRANTED_SELECTORS[0]!;
const SCHEDULE = LEGAL_BODY_GRANTED_SELECTORS[1]!;

/**
 * What the chain holds. The boot check is a security gate, so the double has to be able to tell
 * WHICH contract, account and selector it was asked about: a check that read the owner from the
 * wrong contract, asked about the wrong account, or read one pin twice must fail these tests.
 */
interface World {
  owner: Address;
  pendingOwner: Address;
  registry: Address;
  /** The factory's typed-data domain, as `eip712Domain()` reports it. */
  domain: { name: string; version: string; chainId: bigint; verifyingContract: Address };
  /** selector -> the contract it is pinned to on the controller. Absent = never pinned. */
  pins: ReadonlyMap<Hex, Address>;
  /** The (selector, account) grants the controller holds. */
  grants: readonly (readonly [selector: Hex, account: Address])[];
  /** What the factory's `versionCount()` answers: a factory that lists versions. Unset, the read
   *  reverts, as a factory of fixed copies answers. */
  versionCount?: bigint;
  /** The factory's `implementation()` and `predictLegalBody(0)`. Unset, the read reverts. A
   *  factory that reverts `versionCount()` gets these read, to prove it creates fixed copies. */
  implementation?: Address;
  predicted?: Address;
  /** Those two reads fail with this, as a node failing mid-check would. */
  kindDown?: Error;
  /** The controller's two reads of this selector, its pin and the executor's grant of it, fail
   *  with this error, as a node failing mid-check would. */
  selectorDown?: { readonly selector: Hex; readonly error: Error };
  /** Every read fails with this, as a dead RPC would. */
  down?: Error;
}

const sameHex = (a: unknown, b: Hex) => String(a).toLowerCase() === b.toLowerCase();

const grantKey = (role: string, account: string) =>
  `${role.toLowerCase()}:${account.toLowerCase()}`;

/**
 * A small chain with two contracts. The factory's reads answer only at the factory address and
 * the controller's only at the controller address. Anything else fails the way the real client
 * does: "returned no data" at an address with no code, "reverted" at a contract that has no such
 * function. Pins are looked up by selector and grants by (role, account).
 */
function chain(over: Partial<World> = {}): PublicClient {
  const world: World = {
    owner: CONTROLLER,
    pendingOwner: zeroAddress,
    registry: REGISTRY,
    domain: {
      name: "Novi LegalBodyFactory",
      version: "1",
      chainId: BigInt(CHAIN_ID),
      verifyingContract: LB_FACTORY,
    },
    pins: new Map(LEGAL_BODY_GRANTED_SELECTORS.map((s) => [s.selector, LB_FACTORY])),
    grants: LEGAL_BODY_GRANTED_SELECTORS.map((s) => [s.selector, EXECUTOR] as const),
    implementation: FIXED_COPY_CODE,
    predicted: FIXED_COPY_AT_ZERO_SALT,
    ...over,
  };
  const granted = new Set(
    world.grants.map(([selector, account]) => grantKey(selectorRole(selector), account)),
  );
  const readContract = async (call: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  }) => {
    if (world.down) throw world.down;
    const args = call.args ?? [];
    if (isAddressEqual(call.address, LB_FACTORY))
      switch (call.functionName) {
        case "owner":
          return world.owner;
        case "pendingOwner":
          return world.pendingOwner;
        case "identityRegistry":
          return world.registry;
        case "eip712Domain":
          // (fields, name, version, chainId, verifyingContract, salt, extensions)
          return [
            "0x0f",
            world.domain.name,
            world.domain.version,
            world.domain.chainId,
            world.domain.verifyingContract,
            zeroHash,
            [],
          ];
        case "versionCount":
          if (world.versionCount !== undefined) return world.versionCount;
          break;
        case "implementation":
          if (world.kindDown) throw world.kindDown;
          if (world.implementation) return world.implementation;
          break;
        case "predictLegalBody":
          if (world.kindDown) throw world.kindDown;
          if (world.predicted && args[0] === zeroHash) return world.predicted;
          break;
      }
    if (isAddressEqual(call.address, CONTROLLER))
      switch (call.functionName) {
        case "boundTarget":
          if (world.selectorDown && sameHex(args[0], world.selectorDown.selector))
            throw world.selectorDown.error;
          return world.pins.get((args[0] as string).toLowerCase() as Hex) ?? zeroAddress;
        case "hasRole":
          if (world.selectorDown && sameHex(args[0], selectorRole(world.selectorDown.selector)))
            throw world.selectorDown.error;
          return granted.has(grantKey(args[0] as string, args[1] as string));
      }
    const { abi, functionName } = call;
    const hasCode = [LB_FACTORY, CONTROLLER].some((a) => isAddressEqual(a, call.address));
    throw new ContractFunctionExecutionError(
      hasCode
        ? // A custom error the ABI does not know, as a contract without this function answers.
          new ContractFunctionRevertedError({ abi, functionName, data: "0x972dd626" })
        : new ContractFunctionZeroDataError({ functionName }),
      { abi, functionName, args: call.args, contractAddress: call.address },
    );
  };
  return { readContract } as unknown as PublicClient;
}

const wiring = {
  factory: LB_FACTORY,
  controller: CONTROLLER,
  identityRegistry: REGISTRY,
  executor: EXECUTOR,
  chainId: CHAIN_ID,
};
const DOMAIN = {
  name: "Novi LegalBodyFactory",
  version: "1",
  chainId: BigInt(CHAIN_ID),
  verifyingContract: LB_FACTORY,
};

/** The message the boot check refuses with. Fails if it does not refuse. */
async function refusal(world: Partial<World>, p = wiring): Promise<string> {
  try {
    await assertLegalBodyFactoryWiring(chain(world), p);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected the boot check to refuse, but it passed");
}

test("a fully wired legal-body factory verifies clean", async () => {
  await expect(assertLegalBodyFactoryWiring(chain(), wiring)).resolves.toEqual({
    versionCount: null,
  });
});

test("a factory that answers no versionCount() but predicts another address than a fixed copy's is refused, not taken for a factory of fixed copies", async () => {
  // A factory that lists versions, behind a node that reports a failure of versionCount() as a
  // revert: it predicts an ERC-1967 proxy's address, so it cannot pass for one of fixed copies.
  const message = await refusal({ predicted: OTHER });
  expect(message).toContain(
    `LEGAL_BODY_FACTORY_ADDRESS ${LB_FACTORY} answers no versionCount(), and does not show that it creates each legal body as a fixed copy of its code`,
  );
  expect(message).not.toMatch(/could not verify|RPC read failed/);
});

test("a factory that answers neither versionCount() nor implementation() is refused, with the contract's refusal", async () => {
  const message = await refusal({ implementation: undefined });
  expect(message).toContain(`LEGAL_BODY_FACTORY_ADDRESS ${LB_FACTORY} answers no versionCount()`);
  expect(message).toMatch(/\(The contract function "implementation" reverted/);
});

test("a node failing while the boot check proves fixed copies is 'could not verify', never a refusal", async () => {
  const message = await refusal({ kindDown: new Error("socket hang up") });
  expect(message).toMatch(/could not verify the kind of the legal-body factory.*RPC read failed/s);
  expect(message).not.toContain("answers no versionCount()");
});

test("a factory the controller does not own is refused, naming both env vars", async () => {
  expect(await refusal({ owner: OTHER })).toMatch(
    /LEGAL_BODY_FACTORY_ADDRESS.*owned by.*CONTROLLER_ADDRESS/s,
  );
});

test("a pending ownership handover is refused: the executor would lose its grants' target", async () => {
  expect(await refusal({ pendingOwner: OTHER })).toMatch(
    /ownership handover of LEGAL_BODY_FACTORY_ADDRESS.*pending/s,
  );
});

test("a factory bound to another identity registry is refused", async () => {
  expect(await refusal({ registry: OTHER })).toMatch(
    /LEGAL_BODY_FACTORY_ADDRESS.*identity registry.*IDENTITY_REGISTRY/s,
  );
});

test("a factory on another chain than the configured one is refused, naming ARC_CHAIN_ID", async () => {
  // The chain behind the RPC is not the one in the config: either side being wrong refuses.
  const onChain = await refusal({ domain: { ...DOMAIN, chainId: 1n } });
  expect(onChain).toMatch(/LEGAL_BODY_FACTORY_ADDRESS.*chain id 1\b.*ARC_CHAIN_ID 5042002/s);
  const inConfig = await refusal({}, { ...wiring, chainId: 1 });
  expect(inConfig).toMatch(/LEGAL_BODY_FACTORY_ADDRESS.*chain id 5042002\b.*ARC_CHAIN_ID 1\b/s);
});

test("a typed-data domain that verifies for another contract is refused", async () => {
  const message = await refusal({ domain: { ...DOMAIN, verifyingContract: OTHER } });
  expect(message).toMatch(/LEGAL_BODY_FACTORY_ADDRESS.*verifying contract/s);
  expect(message).toContain(OTHER);
});

test("a typed-data domain with another name is refused", async () => {
  const message = await refusal({ domain: { ...DOMAIN, name: "Novi LegalManagerFactory" } });
  expect(message).toMatch(/LEGAL_BODY_FACTORY_ADDRESS.*domain name/s);
  expect(message).toContain('"Novi LegalManagerFactory"');
  expect(message).toContain('"Novi LegalBodyFactory"');
});

test("a typed-data domain with another version is refused", async () => {
  const message = await refusal({ domain: { ...DOMAIN, version: "2" } });
  expect(message).toMatch(/LEGAL_BODY_FACTORY_ADDRESS.*domain version/s);
  expect(message).toContain('"2"');
  expect(message).toContain('"1"');
});

test("a pin set on only the first selector is refused, and the message names only the second", async () => {
  const message = await refusal({ pins: new Map([[CREATE.selector, LB_FACTORY]]) });
  expect(message).toMatch(/not pinned to LEGAL_BODY_FACTORY_ADDRESS/);
  expect(message).toContain(SCHEDULE.name);
  expect(message).not.toContain(CREATE.name);
});

test("a pin set on only the second selector is refused, and the message names only the first", async () => {
  const message = await refusal({ pins: new Map([[SCHEDULE.selector, LB_FACTORY]]) });
  expect(message).toMatch(/not pinned to LEGAL_BODY_FACTORY_ADDRESS/);
  expect(message).toContain(CREATE.name);
  expect(message).not.toContain(SCHEDULE.name);
});

test("a selector pinned to another contract is refused and named", async () => {
  const message = await refusal({
    pins: new Map([
      [CREATE.selector, OTHER],
      [SCHEDULE.selector, LB_FACTORY],
    ]),
  });
  expect(message).toMatch(/not pinned to LEGAL_BODY_FACTORY_ADDRESS/);
  expect(message).toContain(CREATE.name);
  expect(message).not.toContain(SCHEDULE.name);
});

test("a missing executor grant is refused, naming only that selector and the key", async () => {
  const message = await refusal({ grants: [[CREATE.selector, EXECUTOR]] });
  expect(message).toMatch(/PLATFORM_PRIVATE_KEY.*is missing.*CONTROLLER_ADDRESS/s);
  expect(message).toContain(SCHEDULE.name);
  expect(message).not.toContain(CREATE.name);
});

test("grants held by another account are refused", async () => {
  // Whoever else holds them (a stranger, the factory, the controller itself), the executor does
  // not, and the executor is the account that sends the relayed calls.
  for (const holder of [OTHER, LB_FACTORY, CONTROLLER]) {
    const message = await refusal({
      grants: LEGAL_BODY_GRANTED_SELECTORS.map((s) => [s.selector, holder] as const),
    });
    expect(message).toMatch(/PLATFORM_PRIVATE_KEY.*is missing/s);
    expect(message).toContain(EXECUTOR);
    expect(message).toContain(CREATE.name);
    expect(message).toContain(SCHEDULE.name);
  }
});

test("the grants are read for the configured executor, whichever account that is", async () => {
  const grants = LEGAL_BODY_GRANTED_SELECTORS.map((s) => [s.selector, OTHER] as const);
  await expect(
    assertLegalBodyFactoryWiring(chain({ grants }), { ...wiring, executor: OTHER }),
  ).resolves.toEqual({ versionCount: null });
});

test("a factory address with no code is a wrong address, not an RPC outage", async () => {
  const message = await refusal({}, { ...wiring, factory: NO_CODE });
  expect(message).toContain(
    `LEGAL_BODY_FACTORY_ADDRESS ${NO_CODE} does not answer as a legal-body factory on this chain`,
  );
  expect(message).toContain("returned no data");
  expect(message).not.toMatch(/could not verify|RPC read failed/);
});

test("a contract that is not a legal-body factory is a wrong address, not an RPC outage", async () => {
  // The controller is a real contract, but it has no owner() to answer with.
  const message = await refusal({}, { ...wiring, factory: CONTROLLER });
  expect(message).toContain(
    `LEGAL_BODY_FACTORY_ADDRESS ${CONTROLLER} does not answer as a legal-body factory on this chain`,
  );
  // The cause is on one line, with the revert signature named once.
  expect(message).toMatch(/\(The contract function "\w+" reverted[^\n]*0x972dd626\)$/);
  expect(message.match(/0x972dd626/g)).toHaveLength(1);
  expect(message).not.toMatch(/could not verify|RPC read failed/);
});

test("a controller address that does not answer is named as the controller, not as the factory", async () => {
  const message = await refusal({}, { ...wiring, controller: NO_CODE });
  expect(message).toContain(`CONTROLLER_ADDRESS ${NO_CODE} does not answer as the controller`);
  expect(message).not.toMatch(/could not verify|does not answer as a legal-body factory/);
});

test("an RPC failure is reported as 'could not verify', never as misconfiguration", async () => {
  // The shape the real client throws when the transport fails, and a bare error for good measure.
  const transport = new ContractFunctionExecutionError(
    new HttpRequestError({ url: "http://127.0.0.1:1", details: "fetch failed" }),
    { abi: [], functionName: "owner", contractAddress: LB_FACTORY },
  );
  for (const down of [transport, new Error("socket hang up")]) {
    const message = await refusal({ down });
    expect(message).toMatch(/could not verify.*RPC read failed/s);
    expect(message).not.toContain("does not answer");
  }
});

/**
 * THE SELECTORS ONLY A COLD KEY MAY USE, on a factory that lists versions: the two release
 * selectors and the take-back, the factory's `disavowLegalBody(address,string)`, by which its owner
 * takes back a body it created. Boot treats the take-back as it treats the release selectors:
 * pinned to the factory on the controller, and not granted to the executor. Each selector is
 * spelled from its Solidity signature, not read from the lists the check uses.
 */
const PUBLISH = toFunctionSelector("publishVersion(address)");
const WITHDRAW = toFunctionSelector("withdrawVersion(uint256)");
const TAKE_BACK = toFunctionSelector("disavowLegalBody(address,string)");
const TAKE_BACK_NAMED = `LegalBodyFactory.disavowLegalBody (${TAKE_BACK})`;
/** The long dash of the start's sentences, U+2014, written as its code. */
const DASH = String.fromCharCode(0x2014);

/** Every selector pinned to the factory, as a real deploy leaves the controller. */
const PINNED: ReadonlyMap<Hex, Address> = new Map<Hex, Address>([
  ...LEGAL_BODY_GRANTED_SELECTORS.map((s) => [s.selector, LB_FACTORY] as const),
  [PUBLISH, LB_FACTORY],
  [WITHDRAW, LB_FACTORY],
  [TAKE_BACK, LB_FACTORY],
]);
/** A factory that lists one version, every selector pinned to it, and the executor holding the
 *  two legal-body grants and nothing else. */
const listing = (over: Partial<World> = {}): Partial<World> => ({
  versionCount: 1n,
  pins: PINNED,
  ...over,
});
/** The pins with `selector` pinned to `target`, or left out when `target` is undefined. */
const pinnedTo = (selector: Hex, target: Address | undefined): ReadonlyMap<Hex, Address> => {
  const pins = new Map(PINNED);
  if (target === undefined) pins.delete(selector);
  else pins.set(selector, target);
  return pins;
};
/** The executor's two legal-body grants, and `selector` granted to it as well. */
const executorAlsoHolds = (selector: Hex) => [
  ...LEGAL_BODY_GRANTED_SELECTORS.map((s) => [s.selector, EXECUTOR] as const),
  [selector, EXECUTOR] as const,
];

describe("the release selectors", () => {
  test("one not pinned: the start is refused, naming only that one", async () => {
    expect(await refusal(listing({ pins: pinnedTo(WITHDRAW, undefined) }))).toBe(
      `boot: LegalBodyFactory.withdrawVersion (${WITHDRAW}) not pinned to LEGAL_BODY_FACTORY_ADDRESS ${LB_FACTORY} on CONTROLLER_ADDRESS ${CONTROLLER} ${DASH} pin each selector to the factory (setBoundTarget) from the controller admin`,
    );
  });

  test("one granted to the executor: the start is refused, naming that one and the key", async () => {
    expect(await refusal(listing({ grants: executorAlsoHolds(PUBLISH) }))).toBe(
      `boot: executor ${EXECUTOR} (the address of PLATFORM_PRIVATE_KEY) holds LegalBodyFactory.publishVersion (${PUBLISH}) on CONTROLLER_ADDRESS ${CONTROLLER} ${DASH} a release of legal-body code is a cold-key ceremony and no executor may hold it; revoke the grant from the controller admin`,
    );
  });
});

describe("the take-back selector", () => {
  const notPinned = `boot: ${TAKE_BACK_NAMED} not pinned to LEGAL_BODY_FACTORY_ADDRESS ${LB_FACTORY} on CONTROLLER_ADDRESS ${CONTROLLER} ${DASH} pin each selector to the factory (setBoundTarget) from the controller admin`;

  test("the take-back list is exactly the factory's disavowLegalBody(address,string)", () => {
    expect(LEGAL_BODY_TAKE_BACK_SELECTORS).toEqual([TAKE_BACK]);
  });

  test("pinned to the factory and granted to no one: the start passes, with the versions listed", async () => {
    await expect(assertLegalBodyFactoryWiring(chain(listing()), wiring)).resolves.toEqual({
      versionCount: 1n,
    });
  });

  test("not pinned: the start is refused, naming the take-back and no release selector", async () => {
    const message = await refusal(listing({ pins: pinnedTo(TAKE_BACK, undefined) }));
    expect(message).toBe(notPinned);
    for (const s of LEGAL_BODY_RELEASE_SELECTORS) expect(message).not.toContain(s.name);
  });

  test("pinned to another contract: the start is refused, naming the take-back", async () => {
    expect(await refusal(listing({ pins: pinnedTo(TAKE_BACK, OTHER) }))).toBe(notPinned);
  });

  test("granted to the executor: the start is refused, naming the take-back and the key", async () => {
    const message = await refusal(listing({ grants: executorAlsoHolds(TAKE_BACK) }));
    expect(message).toBe(
      `boot: executor ${EXECUTOR} (the address of PLATFORM_PRIVATE_KEY) holds ${TAKE_BACK_NAMED} on CONTROLLER_ADDRESS ${CONTROLLER} ${DASH} a take-back of a legal body is a cold-key ceremony and no executor may hold it; revoke the grant from the controller admin`,
    );
    for (const s of LEGAL_BODY_RELEASE_SELECTORS) expect(message).not.toContain(s.name);
  });

  test("a node failing while the take-back is read is 'could not verify', never a refusal", async () => {
    const error = new Error("socket hang up");
    expect(await refusal(listing({ selectorDown: { selector: TAKE_BACK, error } }))).toBe(
      `boot: could not verify the take-back selector of the legal-body factory (factory ${LB_FACTORY}) on-chain (RPC read failed against ARC_TESTNET_RPC_URL) ${DASH} the deployment may be fine, but it cannot be confirmed; fix connectivity and restart`,
    );
  });
});

/**
 * THE CONTRACT FACTS a pair's agreement states, proved at start. Two vectors: a factory, the code
 * it answers `implementation()` with, and the address of the minimal proxy to that code the
 * factory creates with a salt of 32 zero bytes. The second is a public testnet factory, where
 * `predictLegalBody(0)` answers that address.
 */
const VECTORS = [
  {
    factory: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    code: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
    predicted: "0x9607306e6e88c09e86859847E039AF86D18c1FC7",
  },
  {
    factory: "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456",
    code: "0xc2e89ABf562f2EB366e4dde42325af16EeF542a6",
    predicted: "0xdd86Dca1D42E365eEAb5535078560e1098d7c722",
  },
] as const satisfies readonly { factory: Address; code: Address; predicted: Address }[];
type Vector = (typeof VECTORS)[number];

/** A function the contract does not have: the read reverts. */
const REVERTS = Symbol("reverts");
/** What one read answers: a value, a revert, or an error the node throws. */
type Answer = Address | bigint | typeof REVERTS | Error;

/** What the five reads of the facts answer, at the factory and at its code. */
interface FactAnswers {
  implementation: Answer;
  predictLegalBody: Answer;
  factoryMinDelay: Answer;
  factoryMaxDelay: Answer;
  codeMaxDelay: Answer;
}

const readKey = (address: string, functionName: string, args: readonly unknown[]) =>
  `${address.toLowerCase()} ${functionName}(${args.map(String).join(",")})`;

/**
 * A chain that answers by address, function name and arguments: the factory's four functions at
 * the factory, `MAX_AMENDMENT_DELAY()` at the code, `predictLegalBody` only for a salt of 32 zero
 * bytes. Every other read reverts, as a contract without that function answers. `calls`, when
 * given, records each read as `<address> <function>`, in the order it was made.
 */
function factsChain(v: Vector, over: Partial<FactAnswers> = {}, calls?: string[]): PublicClient {
  const a: FactAnswers = {
    implementation: v.code,
    predictLegalBody: v.predicted,
    factoryMinDelay: 172_800n,
    factoryMaxDelay: 2_592_000n,
    codeMaxDelay: 31_536_000n,
    ...over,
  };
  const answers = new Map<string, Answer>([
    [readKey(v.factory, "implementation", []), a.implementation],
    [readKey(v.factory, "predictLegalBody", [zeroHash]), a.predictLegalBody],
    [readKey(v.factory, "MIN_AMENDMENT_DELAY", []), a.factoryMinDelay],
    [readKey(v.factory, "MAX_AMENDMENT_DELAY", []), a.factoryMaxDelay],
    [readKey(v.code, "MAX_AMENDMENT_DELAY", []), a.codeMaxDelay],
  ]);
  const readContract = async (call: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  }) => {
    calls?.push(`${call.address.toLowerCase()} ${call.functionName}`);
    const answer = answers.get(readKey(call.address, call.functionName, call.args ?? []));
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

const factsOf = (v: Vector) => ({
  factory: v.factory,
  facts: "fixed_copy_cancellable_dissolution" as const,
  agreementVersion: "2026-11-draft-5",
  // Read only by the proof of the upgradeable contract's facts.
  start: { version: 1n, implementation: v.code },
});

test("the facts hold", async () => {
  for (const v of VECTORS)
    await expect(assertLegalBodyContractFacts(factsChain(v), factsOf(v))).resolves.toBeUndefined();
});

test.each<[string, Partial<FactAnswers>, string]>([
  [
    "1, implementation() reverts",
    { implementation: REVERTS },
    "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-5 cannot be served: LEGAL_BODY_FACTORY_ADDRESS 0x5FbDB2315678afecb367f032d93F642f64180aa3 does not answer implementation(), the code its legal bodies run",
  ],
  [
    "2, predictLegalBody(0) answers another address",
    { predictLegalBody: "0x000000000000000000000000000000000000dEaD" },
    "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-5 cannot be served: LEGAL_BODY_FACTORY_ADDRESS 0x5FbDB2315678afecb367f032d93F642f64180aa3 does not create each legal body as a fixed copy of the code at 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512, and this version is written for legal bodies whose code is never replaced",
  ],
  [
    "3, the factory's MAX_AMENDMENT_DELAY() answers 31536000",
    { factoryMaxDelay: 31_536_000n },
    "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-5 cannot be served: LEGAL_BODY_FACTORY_ADDRESS 0x5FbDB2315678afecb367f032d93F642f64180aa3 takes an amendment delay from 172800 to 31536000 seconds, and this version states 172800 to 2592000",
  ],
  [
    "4a, the code's MAX_AMENDMENT_DELAY() reverts",
    { codeMaxDelay: REVERTS },
    "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-5 cannot be served: the legal bodies of LEGAL_BODY_FACTORY_ADDRESS 0x5FbDB2315678afecb367f032d93F642f64180aa3 run code under which the wallet that started a dissolution cannot cancel it, and this version says the Guardian Wallet can",
  ],
  [
    "4b, the code's MAX_AMENDMENT_DELAY() answers 2592000",
    { codeMaxDelay: 2_592_000n },
    "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-5 cannot be served: the legal bodies of LEGAL_BODY_FACTORY_ADDRESS 0x5FbDB2315678afecb367f032d93F642f64180aa3 run code under which the wallet that started a dissolution cannot cancel it, and this version says the Guardian Wallet can",
  ],
])("a fact that does not hold refuses the start, read %s", async (_, over, message) => {
  const v = VECTORS[0];
  await expect(assertLegalBodyContractFacts(factsChain(v, over), factsOf(v))).rejects.toThrow(
    new Error(message),
  );
});

test("a node that cannot answer is a fault, not a refusal", async () => {
  const v = VECTORS[0];
  // The shape the real client throws when the transport fails, and a bare error for good measure.
  const transport = new ContractFunctionExecutionError(
    new HttpRequestError({ url: "http://127.0.0.1:1", details: "fetch failed" }),
    { abi: [], functionName: "implementation", contractAddress: v.factory },
  );
  for (const down of [transport, new Error("socket hang up")]) {
    const failed = await assertLegalBodyContractFacts(
      factsChain(v, { implementation: down }),
      factsOf(v),
    ).then(
      () => {
        throw new Error("expected the boot check to fail, but it passed");
      },
      (err: unknown) => err as Error,
    );
    expect(failed.message).toMatch(/could not verify.*RPC read failed/s);
    expect(failed.message).not.toContain("cannot be served");
    expect(failed.cause).toBe(down);
  }
});

/** What the node throws when the transport fails, for a read of `functionName` at `address`. */
const transportFault = (functionName: string, address: Address) =>
  new ContractFunctionExecutionError(
    new HttpRequestError({ url: "http://127.0.0.1:1", details: "fetch failed" }),
    { abi: [], functionName, contractAddress: address },
  );

/** The error the check fails with. Fails if it passes. */
async function factsFailure(over: Partial<FactAnswers>, v: Vector = VECTORS[0]): Promise<Error> {
  return assertLegalBodyContractFacts(factsChain(v, over), factsOf(v)).then(
    () => {
      throw new Error("expected the boot check to fail, but it passed");
    },
    (err: unknown) => err as Error,
  );
}

test("a contract refusal at the second read is the second row's refusal", async () => {
  const failed = await factsFailure({ predictLegalBody: REVERTS });
  expect(failed.message).toBe(
    "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-5 cannot be served: LEGAL_BODY_FACTORY_ADDRESS 0x5FbDB2315678afecb367f032d93F642f64180aa3 does not create each legal body as a fixed copy of the code at 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512, and this version is written for legal bodies whose code is never replaced",
  );
  expect(failed.cause).toBeInstanceOf(ContractFunctionExecutionError);
});

test("a contract refusal at the third read is a refusal, not a fault", async () => {
  for (const over of [{ factoryMinDelay: REVERTS }, { factoryMaxDelay: REVERTS }] as const) {
    const failed = await factsFailure(over);
    expect(failed.message, Object.keys(over)[0]).toBe(
      "boot: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-5 cannot be served: LEGAL_BODY_FACTORY_ADDRESS 0x5FbDB2315678afecb367f032d93F642f64180aa3 does not answer the bounds of its amendment delay, and this version states 172800 to 2592000",
    );
    expect(failed.cause, Object.keys(over)[0]).toBeInstanceOf(ContractFunctionExecutionError);
  }
});

test.each<[string, Partial<FactAnswers>]>([
  ["2", { predictLegalBody: transportFault("predictLegalBody", VECTORS[0].factory) }],
  ["3", { factoryMinDelay: transportFault("MIN_AMENDMENT_DELAY", VECTORS[0].factory) }],
  ["4", { codeMaxDelay: transportFault("MAX_AMENDMENT_DELAY", VECTORS[0].code) }],
])("a node that cannot answer read %s is a fault, not a refusal", async (_, over) => {
  const down = Object.values(over)[0];
  const failed = await factsFailure(over);
  expect(failed.message).toMatch(/could not verify.*RPC read failed/s);
  expect(failed.message).not.toContain("cannot be served");
  expect(failed.cause).toBe(down);
});

test("the reads are made in order, and a refusal stops them", async () => {
  const v = VECTORS[0];
  const at = (address: Address, functionName: string) => `${address.toLowerCase()} ${functionName}`;
  const calls: string[] = [];
  await assertLegalBodyContractFacts(factsChain(v, {}, calls), factsOf(v));
  expect(calls).toHaveLength(5);
  expect(calls.slice(0, 2)).toEqual([
    at(v.factory, "implementation"),
    at(v.factory, "predictLegalBody"),
  ]);
  // The factory's two bounds are read together, so their order between them is not fixed.
  expect(new Set(calls.slice(2, 4))).toEqual(
    new Set([at(v.factory, "MIN_AMENDMENT_DELAY"), at(v.factory, "MAX_AMENDMENT_DELAY")]),
  );
  expect(calls[4]).toBe(at(v.code, "MAX_AMENDMENT_DELAY"));

  const stopped: string[] = [];
  await expect(
    assertLegalBodyContractFacts(factsChain(v, { implementation: REVERTS }, stopped), factsOf(v)),
  ).rejects.toThrow(/does not answer implementation\(\)/);
  expect(stopped).toEqual([at(v.factory, "implementation")]);
});

/**
 * THE START VERSION a deployment offers new legal bodies (LEGAL_BODY_START_VERSION), checked at
 * start on a fake node behind viem's real `http` transport (`helpers/fakeRpcNode`): the node
 * answers on the wire and viem builds every error itself, so a revert, an empty answer and a
 * transport failure reach the check as they reach it in production.
 */
describe("assertStartVersionOffered", () => {
  /** The implementations of three listed versions, checksummed, as the node's answers decode. */
  const V1_CODE = "0x00000000000000000000000000000000000c0dE1" as Address;
  const V2_CODE = "0x00000000000000000000000000000000000C0dE2" as Address;
  const V3_CODE = "0x00000000000000000000000000000000000c0de3" as Address;
  /** The latest block's time on the node. */
  const HEAD_TIME = 1_900_000_000n;
  /** Long enough ago for any version to be offered. */
  const LONG_AGO = HEAD_TIME - 30n * 86_400n;
  /** The code at every address that holds code, and its hash. */
  const RUNTIME: Hex = "0x6080604052";
  const RUNTIME_HASH = keccak256(RUNTIME);

  interface Listed {
    implementation: Address;
    publishedAt: bigint;
    withdrawn: boolean;
    /** The code hash the factory recorded for the version: by default, the hash of the code at its
     *  implementation. */
    codehash?: Hex;
  }
  interface StartWorld {
    /** What `versionCount()` answers: a count, or the node's answer as it goes on the wire. */
    versionCount: bigint | NodeAnswer;
    /** The versions the factory lists, by number. `versionInfo` of any other reverts. */
    versions: Readonly<Record<string, Listed>>;
    /** How the node answers `versionInfo`, the latest block and `eth_getCode`, instead. */
    versionInfo?: NodeAnswer;
    head?: NodeAnswer;
    code?: NodeAnswer;
    /** The addresses that hold code. */
    withCode: readonly Address[];
  }

  const WORLD: StartWorld = {
    versionCount: 3n,
    versions: {
      "1": { implementation: V1_CODE, publishedAt: LONG_AGO, withdrawn: false },
      "2": { implementation: V2_CODE, publishedAt: LONG_AGO, withdrawn: false },
      "3": { implementation: V3_CODE, publishedAt: LONG_AGO, withdrawn: false },
    },
    withCode: [V1_CODE, V2_CODE, V3_CODE],
  };

  /** The factory's view an `eth_call` asks for. */
  const viewOf = (params: unknown[]) => {
    const { data } = params[0] as { to: Address; data: Hex };
    const { functionName, args } = decodeFunctionData({ abi: legalBodyFactoryAbi, data });
    return { functionName, args: args ?? [] };
  };

  function startNode(over: Partial<StartWorld> = {}): FakeRpcNode {
    const w: StartWorld = { ...WORLD, ...over };
    return fakeRpcNode({
      answer: (method, params) => {
        if (method === "eth_call") {
          const { to } = params[0] as { to: Address };
          if (!isAddressEqual(to, LB_FACTORY)) throw new Error(`eth_call to ${to}`);
          const { functionName, args } = viewOf(params);
          if (functionName === "versionCount")
            return typeof w.versionCount === "bigint"
              ? {
                  result: encodeFunctionResult({
                    abi: legalBodyFactoryAbi,
                    functionName: "versionCount",
                    result: w.versionCount,
                  }),
                }
              : w.versionCount;
          if (functionName === "versionInfo") {
            if (w.versionInfo) return w.versionInfo;
            const listed = w.versions[String(args[0])];
            if (!listed)
              return nodeRevert(
                encodeErrorResult({
                  abi: legalBodyFactoryAbi,
                  errorName: "UnknownVersion",
                  args: [args[0] as bigint],
                }),
              );
            return {
              result: encodeFunctionResult({
                abi: legalBodyFactoryAbi,
                functionName: "versionInfo",
                result: { ...listed, codehash: listed.codehash ?? RUNTIME_HASH },
              }),
            };
          }
          return { error: { code: -32601, message: `no answer for ${functionName}` } };
        }
        if (method === "eth_getBlockByNumber")
          return (
            w.head ?? {
              result: {
                number: "0x2a",
                hash: `0x${"11".repeat(32)}`,
                baseFeePerGas: "0x1",
                timestamp: toHex(HEAD_TIME),
                transactions: [],
              },
            }
          );
        if (method === "eth_getCode")
          return (
            w.code ?? {
              result: w.withCode.some((a) => isAddressEqual(a, params[0] as Address))
                ? RUNTIME
                : "0x",
            }
          );
        return undefined;
      },
    });
  }

  const clientOver = (node: FakeRpcNode) =>
    createPublicClient({ chain: FAKE_NODE_CHAIN, transport: node.transport });

  /** Each request as the view it asked the factory for, or its method. */
  const reads = (node: FakeRpcNode) =>
    node.requests.map(({ method, params }) =>
      method === "eth_call" ? viewOf(params).functionName : method,
    );

  const check = (node: FakeRpcNode, startVersion: bigint) =>
    assertStartVersionOffered(clientOver(node), { factory: LB_FACTORY, startVersion });

  /** The error the check fails with. Fails if it passes. */
  const failureOf = (node: FakeRpcNode, startVersion: bigint) =>
    check(node, startVersion).then(
      () => {
        throw new Error("expected the start check to refuse, but it passed");
      },
      (err: unknown) => err as Error,
    );

  const laterListedLine = (n: bigint, count: bigint) =>
    `[boot] legal-body start version ${n} of ${count} listed: a later version is listed and is not offered`;

  /** console.log, caught and kept quiet for one test. */
  let log: ReturnType<typeof vi.spyOn> | undefined;
  const quietLog = () => {
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    return log;
  };
  afterEach(() => {
    log?.mockRestore();
    log = undefined;
  });

  test("the factory's own minimum age of a later version, as this build states it, is 7 days", () => {
    expect(STATED_MIN_VERSION_AGE).toBe(604_800n);
  });

  test("a listed version, not withdrawn, 7 days old and with code is offered: its number and its code", async () => {
    quietLog();
    const node = startNode();
    await expect(check(node, 2n)).resolves.toEqual({ version: 2n, implementation: V2_CODE });
    // versionInfo is asked for the configured number.
    const info = node.requests.find(
      (r) => r.method === "eth_call" && viewOf(r.params).functionName === "versionInfo",
    );
    expect(viewOf(info!.params).args).toEqual([2n]);
    expect(reads(node)).toContain("versionCount");
    expect(reads(node)).toContain("eth_getCode");
  });

  test("rule 1: a factory that does not answer versionCount() keeps no list of versions, and is refused", async () => {
    // A revert (a contract with no such function) and an empty answer (no code at the address).
    for (const versionCount of [nodeRevert(), { result: "0x" }] satisfies NodeAnswer[]) {
      const failed = await failureOf(startNode({ versionCount }), 1n);
      expect(failed.message).toBe(
        "boot: LEGAL_BODY_START_VERSION 1 cannot be offered: this factory keeps no list of versions",
      );
    }
  });

  test("rule 2: a start version above the factory's count is refused, naming the count", async () => {
    const node = startNode({ versionCount: 2n });
    const failed = await failureOf(node, 3n);
    expect(failed.message).toBe(
      "boot: LEGAL_BODY_START_VERSION 3 cannot be offered: the factory lists 2 version(s)",
    );
    // Nothing is asked about a version the factory does not list.
    expect(reads(node)).toEqual(["versionCount"]);
  });

  test("rule 3: a withdrawn version is refused", async () => {
    const failed = await failureOf(
      startNode({
        versions: {
          ...WORLD.versions,
          "2": { implementation: V2_CODE, publishedAt: LONG_AGO, withdrawn: true },
        },
      }),
      2n,
    );
    expect(failed.message).toBe(
      "boot: LEGAL_BODY_START_VERSION 2 cannot be offered: it was withdrawn",
    );
  });

  test("rule 4: a version other than the first published less than 7 days before the latest block is refused, naming the time the factory accepts it from", async () => {
    const young = HEAD_TIME - STATED_MIN_VERSION_AGE + 1n;
    const failed = await failureOf(
      startNode({
        versions: {
          ...WORLD.versions,
          "2": { implementation: V2_CODE, publishedAt: young, withdrawn: false },
        },
      }),
      2n,
    );
    expect(failed.message).toBe(
      "boot: LEGAL_BODY_START_VERSION 2 cannot be offered: it was published less than 7 days ago; the factory accepts a creation on it from 2030-03-17T17:46:41.000Z",
    );
  });

  test("rule 4: exactly 7 days old is old enough, as the factory counts it", async () => {
    quietLog();
    const node = startNode({
      versions: {
        ...WORLD.versions,
        "2": {
          implementation: V2_CODE,
          publishedAt: HEAD_TIME - STATED_MIN_VERSION_AGE,
          withdrawn: false,
        },
      },
    });
    await expect(check(node, 2n)).resolves.toEqual({ version: 2n, implementation: V2_CODE });
  });

  test("rule 4: the first version is offered however recently it was published", async () => {
    const node = startNode({
      versionCount: 1n,
      versions: { "1": { implementation: V1_CODE, publishedAt: HEAD_TIME, withdrawn: false } },
    });
    await expect(check(node, 1n)).resolves.toEqual({ version: 1n, implementation: V1_CODE });
  });

  test("rule 5: a version whose implementation has no code is refused", async () => {
    const failed = await failureOf(startNode({ withCode: [V1_CODE, V3_CODE] }), 2n);
    expect(failed.message).toBe(
      "boot: LEGAL_BODY_START_VERSION 2 cannot be offered: the factory lists it at 0x00000000000000000000000000000000000C0dE2, where there is no code",
    );
  });

  test("rule 6: a version whose implementation holds other code than the factory recorded is refused, the code at its implementation no longer the code the factory recorded", async () => {
    const node = startNode({
      versions: {
        ...WORLD.versions,
        "2": {
          implementation: V2_CODE,
          publishedAt: LONG_AGO,
          withdrawn: false,
          codehash: `0x${"c0".repeat(32)}`,
        },
      },
    });
    const failed = await failureOf(node, 2n);
    expect(failed.message).toBe(
      `boot: LEGAL_BODY_START_VERSION 2 cannot be offered: the code at its implementation, 0x00000000000000000000000000000000000C0dE2, is no longer the code the factory recorded for it (the code there hashes to ${RUNTIME_HASH}, and the factory recorded 0x${"c0".repeat(32)})`,
    );
  });

  test("rule 6: the code at the implementation of the version, hashed, is the hash the factory recorded: offered", async () => {
    quietLog();
    const node = startNode({
      versions: {
        ...WORLD.versions,
        "2": {
          implementation: V2_CODE,
          publishedAt: LONG_AGO,
          withdrawn: false,
          codehash: keccak256(RUNTIME),
        },
      },
    });
    await expect(check(node, 2n)).resolves.toEqual({ version: 2n, implementation: V2_CODE });
  });

  test("rule 6: a code read the node could not answer is an outage, not a mismatch of the recorded hash", async () => {
    for (const down of [{ httpStatus: 503, body: "busy" }, { hang: true }] satisfies NodeAnswer[]) {
      const failed = await failureOf(
        startNode({
          code: down,
          versions: {
            ...WORLD.versions,
            "2": {
              implementation: V2_CODE,
              publishedAt: LONG_AGO,
              withdrawn: false,
              codehash: `0x${"c0".repeat(32)}`,
            },
          },
        }),
        2n,
      );
      expect(failed.message).toMatch(/could not verify.*RPC read failed/s);
      expect(failed.message).not.toContain("cannot be offered");
    }
  });

  test("a read the node could not answer is an outage, never a refusal", async () => {
    const outages: NodeAnswer[] = [{ httpStatus: 503, body: "busy" }, { hang: true }];
    for (const down of outages)
      for (const over of [
        { versionCount: down },
        { versionInfo: down },
        { head: down },
        { code: down },
      ] satisfies Partial<StartWorld>[]) {
        const what = `${Object.keys(over)[0]} ${JSON.stringify(down)}`;
        const failed = await failureOf(startNode(over), 2n);
        expect(failed.message, what).toMatch(/could not verify.*RPC read failed/s);
        expect(failed.message, what).not.toContain("cannot be offered");
        expect(failed.cause, what).toBeDefined();
      }
  });

  test("a versionInfo the factory refuses, though it lists the version, is a refusal, not an outage", async () => {
    const failed = await failureOf(startNode({ versionInfo: nodeRevert() }), 2n);
    expect(failed.message.startsWith("boot: LEGAL_BODY_START_VERSION 2 cannot be offered: ")).toBe(
      true,
    );
    expect(failed.message).toContain("versionInfo(2)");
    expect(failed.message).not.toMatch(/could not verify|RPC read failed/);
  });

  test("a later version listed is said in one line, and is not a refusal", async () => {
    const said = quietLog();
    await expect(check(startNode({ versionCount: 3n }), 2n)).resolves.toEqual({
      version: 2n,
      implementation: V2_CODE,
    });
    expect(said.mock.calls).toEqual([[laterListedLine(2n, 3n)]]);
  });

  test("no line when the start version is the last one listed", async () => {
    const said = quietLog();
    await expect(check(startNode({ versionCount: 2n }), 2n)).resolves.toEqual({
      version: 2n,
      implementation: V2_CODE,
    });
    expect(said).not.toHaveBeenCalled();
  });
});
