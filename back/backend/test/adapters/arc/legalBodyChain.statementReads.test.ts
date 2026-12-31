/**
 * LegalBodyChain's statement reads: the snapshot, which reads every chain fact a statement rests on
 * at ONE block, the kind of code an address holds at a block, and the code a body runs.
 *
 * Against a fake node behind viem's real `http` transport (`helpers/fakeRpcNode`), every answer
 * built with viem's own encoders. The node plays a small chain: the factory, the identity registry,
 * the bodies, and Multicall3, whose `aggregate3` it runs as the contract does, one sub-call at a
 * time. The relay seam is a real ArcAdapter over the same node; nothing here sends a transaction.
 *
 * Every address is a placeholder.
 */
import {
  type Abi,
  type Address,
  type Hex,
  type Transport,
  createPublicClient,
  decodeFunctionData,
  encodeFunctionResult,
  getAddress,
  isAddressEqual,
  multicall3Abi,
  toHex,
  zeroAddress,
} from "viem";
import { describe, expect, test, vi } from "vitest";
import {
  iIdentityRegistryAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
} from "../../../src/abis/generated";
import {
  type AgentSnapshot,
  type CodeKind,
  LegalBodyChain,
  type LegalBodyChainDeps,
  type LegalBodyChainPort,
  LegalBodyCodeMismatchError,
  type SnapshotRequest,
  type StatementChainPort,
  codeKindOf,
} from "../../../src/adapters/arc/legalBodyChain";
import {
  ERC1967_IMPLEMENTATION_SLOT,
  STANDARD_PROXY_RUNTIMES,
} from "../../../src/adapters/arc/legalBodyProxyCode";
import { MULTICALL3_BY_CHAIN } from "../../../src/chains";
import {
  FAKE_NODE_CHAIN,
  type FakeRpcNode,
  type NodeAnswer,
  type NodeRequest,
  causeChain,
  failureOf,
  fakeRpcNode,
  nodeRevert,
  relayingAdapter,
} from "../../helpers/fakeRpcNode";

/** Placeholder contracts and parties, checksummed. */
const FACTORY = getAddress("0x00000000000000000000000000000000000000fb");
const REGISTRY = getAddress("0x0000000000000000000000000000000000000002");
const CONTROLLER = getAddress("0x000000000000000000000000000000000000c0de");
const OWNER = getAddress("0x000000000000000000000000000000000000b0b0");
const WALLET = getAddress("0x00000000000000000000000000000000000a11e7");
/** Two guardians the factory records. */
const GUARDIAN = getAddress("0x00000000000000000000000000000000000a0a01");
const OTHER_GUARDIAN = getAddress("0x00000000000000000000000000000000000a0a02");
/** The canonical Multicall3 deployment's address. */
const MULTICALL3 = getAddress("0xcA11bde05977b3631167028862bE2a173976CA11");

/** The n-th placeholder body. */
const bodyAt = (n: number): Address =>
  getAddress(`0x${(0xb0d1e000 + n).toString(16).padStart(40, "0")}`);
/** A bytes32 of one byte, given as two hex digits, repeated. */
const word = (byte: string): Hex => `0x${byte.repeat(32)}`;

/** The node's head, and how its number goes on the wire. */
const HEAD = { number: 77n, timestamp: 1_900_000_000n };
const HEAD_ON_WIRE = "0x4d";
const HEAD_BLOCK = {
  number: HEAD_ON_WIRE,
  hash: word("11"),
  baseFeePerGas: "0x1",
  timestamp: toHex(HEAD.timestamp),
  transactions: [],
};
/** The head-age limit production builds the chain with. */
const MAX_HEAD_AGE_SECONDS = 120;

/** A body as the fake chain holds it. */
interface FakeBody {
  creator: Address;
  /** The guardian `bodyRecord(body)` returns first: the zero address for a body the factory did
   *  not create, as the factory's empty record. */
  guardian: Address;
  /** The raw `status()`. The contract's enum is Active, WindingDown, Dissolved. */
  status: number;
  /** `agentId()`: the agent the body names itself. */
  agentId: bigint;
  /** `operatingAgreementHash()`. */
  oaHash: Hex;
}

/** A factory's list of versions: each published version, from version 1, and per body the version
 *  it runs and the upgrade recorded for it. */
interface FakeVersions {
  versions: { implementation: Address; withdrawn: boolean }[];
  versionOf: Map<Address, bigint>;
  pending: Map<Address, { version: bigint; executableAt: bigint }>;
}

/** What the fake chain holds. A view named in `failing` reverts, wherever it is called. Without
 *  `versions`, the factory is one with no list of versions: it reverts `versionCount()`. */
interface FakeChain {
  linked: Map<bigint, Address>;
  wallets: Map<bigint, Address>;
  bodies: Map<Address, FakeBody>;
  code: Map<Address, Hex>;
  /** Per body, the word in its ERC-1967 implementation slot. Absent = an empty slot. */
  slots: Map<Address, Hex>;
  failing: Set<string>;
  versions?: FakeVersions;
}

function emptyChain(): FakeChain {
  return {
    linked: new Map(),
    wallets: new Map(),
    bodies: new Map(),
    code: new Map(),
    slots: new Map(),
    failing: new Set(),
  };
}

/** The factory's window for executing an upgrade once its delay has passed: 30 days. */
const EXECUTION_WINDOW = 30n * 24n * 60n * 60n;

type Contract = "factory" | "registry" | "body";
const ABI: Record<Contract, Abi> = {
  factory: legalBodyFactoryAbi,
  registry: iIdentityRegistryAbi,
  body: legalBodyAbi,
};

function contractAt(chain: FakeChain, to: Address): Contract | undefined {
  if (isAddressEqual(to, FACTORY)) return "factory";
  if (isAddressEqual(to, REGISTRY)) return "registry";
  return chain.bodies.has(getAddress(to)) ? "body" : undefined;
}

/** What a view returns on the fake chain, or `undefined` for a view it does not answer. */
function viewValue(
  chain: FakeChain,
  contract: Contract,
  to: Address,
  functionName: string,
  args: readonly unknown[],
): unknown {
  switch (`${contract}.${functionName}`) {
    case "factory.linkedLegalBody":
      return chain.linked.get(args[0] as bigint) ?? zeroAddress;
    case "factory.identityOwnerOf":
      return chain.bodies.get(getAddress(args[0] as Address))?.creator ?? zeroAddress;
    case "factory.bodyRecord": {
      // (guardian, delay, version): the delay and the version are not the snapshot's.
      const held = chain.bodies.get(getAddress(args[0] as Address));
      return held === undefined ? [zeroAddress, 0n, 0] : [held.guardian, 172_800n, 1];
    }
    case "registry.getAgentWallet":
      return chain.wallets.get(args[0] as bigint) ?? zeroAddress;
    case "body.status":
      return chain.bodies.get(getAddress(to))?.status;
    case "body.agentId":
      return chain.bodies.get(getAddress(to))?.agentId;
    case "body.operatingAgreementHash":
      return chain.bodies.get(getAddress(to))?.oaHash;
  }
  const versions = chain.versions;
  if (contract !== "factory" || versions === undefined) return undefined;
  switch (functionName) {
    case "versionCount":
      return BigInt(versions.versions.length);
    case "versionOf":
      return versions.versionOf.get(getAddress(args[0] as Address)) ?? 0n;
    case "pendingUpgrade": {
      const pending = versions.pending.get(getAddress(args[0] as Address));
      return pending === undefined ? [0n, 0n] : [pending.version, pending.executableAt];
    }
    case "EXECUTION_WINDOW":
      return EXECUTION_WINDOW;
    case "versionInfo": {
      // An unlisted version reverts, as the factory's `UnknownVersion` does.
      const listed = versions.versions[Number(args[0] as bigint) - 1];
      return (
        listed && {
          implementation: listed.implementation,
          publishedAt: 1_800_000_000n,
          withdrawn: listed.withdrawn,
          codehash: word("c0"),
        }
      );
    }
    default:
      return undefined;
  }
}

/**
 * One call on the fake chain, as Multicall3 reports a sub-call. An address with no code answers
 * any call with empty bytes, as the EVM does. A contract reverts a view it does not answer, and
 * one named in `failing`.
 */
function run(chain: FakeChain, to: Address, data: Hex): { success: boolean; returnData: Hex } {
  const contract = contractAt(chain, to);
  if (!contract) return { success: true, returnData: "0x" };
  const abi = ABI[contract];
  const { functionName, args } = decodeFunctionData({ abi, data });
  const value = chain.failing.has(functionName)
    ? undefined
    : viewValue(chain, contract, to, functionName, args ?? []);
  if (value === undefined) return { success: false, returnData: "0x" };
  return { success: true, returnData: encodeFunctionResult({ abi, functionName, result: value }) };
}

/**
 * Multicall3's `aggregate3`, run as the contract runs it: every sub-call, in order. A failed
 * sub-call is reported as failed when it allows failure, and reverts the whole call when it does
 * not.
 */
function aggregate3(chain: FakeChain, data: Hex): NodeAnswer {
  const call = decodeFunctionData({ abi: multicall3Abi, data });
  if (call.functionName !== "aggregate3") return nodeRevert();
  const results: { success: boolean; returnData: Hex }[] = [];
  for (const sub of call.args[0]) {
    const result = run(chain, sub.target, sub.callData);
    if (!result.success && !sub.allowFailure) return nodeRevert();
    results.push(result);
  }
  return {
    result: encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: results,
    }),
  };
}

/**
 * A node over `chain`: the head, every `eth_call` (Multicall3's `aggregate3` included),
 * `eth_getCode`, and `eth_getStorageAt` of the ERC-1967 implementation slot. `first` is asked
 * before anything else, for a test that changes one answer.
 */
function nodeOver(
  chain: FakeChain,
  first?: (method: string, params: unknown[]) => NodeAnswer | undefined,
): FakeRpcNode {
  return fakeRpcNode({
    answer: (method, params) => {
      const answer = first?.(method, params);
      if (answer) return answer;
      if (method === "eth_getBlockByNumber") return { result: HEAD_BLOCK };
      if (method === "eth_getCode")
        return { result: chain.code.get(getAddress(params[0] as Address)) ?? "0x" };
      if (method === "eth_getStorageAt") {
        if ((params[1] as Hex).toLowerCase() !== ERC1967_IMPLEMENTATION_SLOT) return undefined;
        return { result: chain.slots.get(getAddress(params[0] as Address)) ?? word("00") };
      }
      if (method !== "eth_call") return undefined;
      const { to, data } = params[0] as { to: Address; data: Hex };
      if (isAddressEqual(to, MULTICALL3)) return aggregate3(chain, data);
      const result = run(chain, to, data);
      return result.success ? { result: result.returnData } : nodeRevert();
    },
  });
}

/**
 * A LegalBodyChain whose every RPC goes to `node`, through `transport` when one is given. Its
 * clock is 5 s past the head, within the limit production builds it with.
 */
function chainOver(
  node: FakeRpcNode,
  deps: Partial<LegalBodyChainDeps> = {},
  transport: Transport = node.transport,
): LegalBodyChain {
  return new LegalBodyChain({
    publicClient: createPublicClient({ chain: FAKE_NODE_CHAIN, transport }),
    arc: relayingAdapter(node, { controller: CONTROLLER }),
    chainId: FAKE_NODE_CHAIN.id,
    factory: FACTORY,
    identityRegistry: REGISTRY,
    maxHeadAgeSeconds: MAX_HEAD_AGE_SECONDS,
    now: () => Number(HEAD.timestamp + 5n) * 1000,
    // A factory that lists versions, as the start checks prove it; a test of a fixed one says so.
    factoryListsVersions: true,
    // The version offered to new legal bodies, as the setting gives it by default.
    startVersion: 1n,
    ...deps,
  });
}

/**
 * `node`'s transport, counting the requests in flight at once: a request is in flight from the
 * moment it leaves until its answer is back. Each request is held for 0 to 3 ms before it goes, so
 * requests started together are in flight together, and their answers come back out of order.
 */
function countingInFlight(node: FakeRpcNode): { transport: Transport; peak: () => number } {
  let inFlight = 0;
  let peak = 0;
  let sent = 0;
  const transport: Transport = (params) => {
    const inner = node.transport(params);
    const send = inner.request as unknown as (args: unknown, options?: unknown) => Promise<unknown>;
    const request = async (args: unknown, options?: unknown): Promise<unknown> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      const holdMs = 3 - (sent++ % 4);
      try {
        await new Promise((resolve) => setTimeout(resolve, holdMs));
        return await send(args, options);
      } finally {
        inFlight -= 1;
      }
    };
    return { ...inner, request: request as unknown as typeof inner.request };
  };
  return { transport, peak: () => peak };
}

const ethCalls = (node: FakeRpcNode): NodeRequest[] =>
  node.requests.filter((r) => r.method === "eth_call");
const targetOf = (request: NodeRequest): Address => (request.params[0] as { to: Address }).to;

/** A call as `contract.view(args)`, a body named by its address, decoded against the ABI of the
 *  contract it went to. */
function described(chain: FakeChain, to: Address, data: Hex): string {
  const contract = contractAt(chain, to);
  if (!contract) return `${to}.(${data})`;
  const { functionName, args } = decodeFunctionData({ abi: ABI[contract], data });
  const who = contract === "body" ? getAddress(to) : contract;
  return `${who}.${functionName}(${(args ?? []).join(",")})`;
}

/** Every view the node was asked, in the order sent: each `aggregate3`'s sub-calls, and each call
 *  sent on its own. */
function viewsRead(chain: FakeChain, node: FakeRpcNode): string[] {
  return ethCalls(node).flatMap(({ params }) => {
    const { to, data } = params[0] as { to: Address; data: Hex };
    if (!isAddressEqual(to, MULTICALL3)) return [described(chain, to, data)];
    const call = decodeFunctionData({ abi: multicall3Abi, data });
    if (call.functionName !== "aggregate3") throw new Error(`Multicall3.${call.functionName}`);
    return call.args[0].map((sub) => described(chain, sub.target, sub.callData));
  });
}

/** The views a snapshot of `requests` reads, in order: per agent, its linked body and its wallet;
 *  per body, its creator, its record (the guardian), its status, its agent and its agreement's
 *  hash. */
function viewsOf(requests: readonly SnapshotRequest[]): string[] {
  return requests.flatMap(({ agentId, bodies }) => [
    `factory.linkedLegalBody(${agentId})`,
    `registry.getAgentWallet(${agentId})`,
    ...bodies.flatMap((b) => [
      `factory.identityOwnerOf(${b})`,
      `factory.bodyRecord(${b})`,
      `${b}.status()`,
      `${b}.agentId()`,
      `${b}.operatingAgreementHash()`,
    ]),
  ]);
}

/**
 * Two agents and three bodies, every fact distinct:
 * - agent 1000 is linked to its body 1 and has a wallet; its body 2 is dissolved, and the factory
 *   recorded no creator and no guardian for it;
 * - agent 1001 is linked to nothing and has no wallet; its body 3 is winding down, names agent
 *   4242 as its own, and has another guardian than body 1.
 */
function twoAgentsThreeBodies(): { chain: FakeChain; requests: SnapshotRequest[] } {
  const chain = emptyChain();
  chain.linked.set(1000n, bodyAt(1));
  chain.wallets.set(1000n, WALLET);
  chain.bodies.set(bodyAt(1), {
    creator: OWNER,
    guardian: GUARDIAN,
    status: 0,
    agentId: 1000n,
    oaHash: word("AB"),
  });
  chain.bodies.set(bodyAt(2), {
    creator: zeroAddress,
    guardian: zeroAddress,
    status: 2,
    agentId: 1000n,
    oaHash: word("cd"),
  });
  chain.bodies.set(bodyAt(3), {
    creator: OWNER,
    guardian: OTHER_GUARDIAN,
    status: 1,
    agentId: 4242n,
    oaHash: word("ef"),
  });
  return {
    chain,
    requests: [
      { agentId: 1000n, bodies: [bodyAt(1), bodyAt(2)] },
      { agentId: 1001n, bodies: [bodyAt(3)] },
    ],
  };
}

/** What a snapshot of {twoAgentsThreeBodies} reads. */
const TWO_AGENTS: AgentSnapshot[] = [
  {
    agentId: 1000n,
    linked: bodyAt(1),
    agentWallet: WALLET,
    bodies: [
      {
        body: bodyAt(1),
        creator: OWNER,
        guardian: GUARDIAN,
        status: "active",
        bodyAgentId: 1000n,
        oaHash: word("ab"),
      },
      {
        body: bodyAt(2),
        creator: undefined,
        guardian: zeroAddress,
        status: "dissolved",
        bodyAgentId: 1000n,
        oaHash: word("cd"),
      },
    ],
  },
  {
    agentId: 1001n,
    linked: undefined,
    agentWallet: zeroAddress,
    bodies: [
      {
        body: bodyAt(3),
        creator: OWNER,
        guardian: OTHER_GUARDIAN,
        status: "winding_down",
        bodyAgentId: 4242n,
        oaHash: word("ef"),
      },
    ],
  },
];

/** The views a snapshot of {twoAgentsThreeBodies} reads, in order. The identity's owner is not
 *  among them. */
const TWO_AGENTS_VIEWS = [
  "factory.linkedLegalBody(1000)",
  "registry.getAgentWallet(1000)",
  `factory.identityOwnerOf(${bodyAt(1)})`,
  `factory.bodyRecord(${bodyAt(1)})`,
  `${bodyAt(1)}.status()`,
  `${bodyAt(1)}.agentId()`,
  `${bodyAt(1)}.operatingAgreementHash()`,
  `factory.identityOwnerOf(${bodyAt(2)})`,
  `factory.bodyRecord(${bodyAt(2)})`,
  `${bodyAt(2)}.status()`,
  `${bodyAt(2)}.agentId()`,
  `${bodyAt(2)}.operatingAgreementHash()`,
  "factory.linkedLegalBody(1001)",
  "registry.getAgentWallet(1001)",
  `factory.identityOwnerOf(${bodyAt(3)})`,
  `factory.bodyRecord(${bodyAt(3)})`,
  `${bodyAt(3)}.status()`,
  `${bodyAt(3)}.agentId()`,
  `${bodyAt(3)}.operatingAgreementHash()`,
];

/**
 * `agents` agents from id 2000, each with `perAgent` bodies of its own, the facts varied enough
 * that a fact read for the wrong agent or body would show: each agent is linked to its first body,
 * every other agent has a wallet of its own; each body has its own status, hash and guardian, and
 * every other one has no creator and no guardian.
 */
function manyAgents(
  agents: number,
  perAgent: number,
): { chain: FakeChain; requests: SnapshotRequest[] } {
  const chain = emptyChain();
  const requests: SnapshotRequest[] = [];
  let n = 0;
  for (let a = 0; a < agents; a++) {
    const agentId = BigInt(2000 + a);
    const bodies: Address[] = [];
    for (let b = 0; b < perAgent; b++) {
      n += 1;
      const body = bodyAt(n);
      bodies.push(body);
      chain.bodies.set(body, {
        creator: n % 2 === 0 ? zeroAddress : OWNER,
        guardian:
          n % 2 === 0
            ? zeroAddress
            : getAddress(`0x${(0x9a0000000 + n).toString(16).padStart(40, "0")}`),
        status: n % 3,
        agentId,
        oaHash: word(n.toString(16).padStart(2, "0")),
      });
    }
    if (bodies[0]) chain.linked.set(agentId, bodies[0]);
    if (a % 2 === 0)
      chain.wallets.set(
        agentId,
        getAddress(`0x${(0xa11e70000 + a).toString(16).padStart(40, "0")}`),
      );
    requests.push({ agentId, bodies });
  }
  return { chain, requests };
}

const STATUS_NAMES = ["active", "winding_down", "dissolved"] as const;

/** The agents of a snapshot of `requests`, as the fake chain holds them. */
function heldBy(chain: FakeChain, requests: readonly SnapshotRequest[]): AgentSnapshot[] {
  return requests.map(({ agentId, bodies }) => ({
    agentId,
    linked: chain.linked.get(agentId),
    agentWallet: chain.wallets.get(agentId) ?? zeroAddress,
    bodies: bodies.map((body) => {
      const held = chain.bodies.get(body);
      const status = held && STATUS_NAMES[held.status];
      if (!held || !status) throw new Error(`the fake chain holds no body ${body} with a status`);
      return {
        body,
        creator: isAddressEqual(held.creator, zeroAddress) ? undefined : held.creator,
        guardian: held.guardian,
        status,
        bodyAgentId: held.agentId,
        oaHash: held.oaHash.toLowerCase() as Hex,
      };
    }),
  }));
}

describe("the Multicall3 address", () => {
  test("is the canonical deployment, listed for Arc testnet only", () => {
    expect(MULTICALL3_BY_CHAIN).toStrictEqual({ 5042002: MULTICALL3 });
    expect(MULTICALL3_BY_CHAIN[FAKE_NODE_CHAIN.id]).toBe(MULTICALL3);
  });
});

/** The two ways a snapshot reads: through Multicall3, or with a read per call. */
const MODES = [
  { mode: "through Multicall3", deps: { multicall3: MULTICALL3 } },
  { mode: "with separate reads", deps: {} },
] as const;

describe.each(MODES)("readStatementSnapshot $mode", ({ deps }) => {
  test("one head read, then every call at the head's block, and the facts decoded", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    const node = nodeOver(chain);

    const snapshot = await chainOver(node, deps).readStatementSnapshot(requests);

    expect(snapshot).toStrictEqual({
      blockNumber: HEAD.number,
      blockTimestamp: HEAD.timestamp,
      agents: TWO_AGENTS,
    });
    expect(node.requests[0]).toMatchObject({
      method: "eth_getBlockByNumber",
      params: ["latest", false],
    });
    expect(node.calls.slice(1).every((method) => method === "eth_call")).toBe(true);
    for (const call of ethCalls(node)) expect(call.params[1]).toBe(HEAD_ON_WIRE);
    // The views of the rule, each once, and nothing else.
    expect([...viewsRead(chain, node)].sort()).toEqual([...TWO_AGENTS_VIEWS].sort());
  });

  test("each body's guardian is the first of the three values of the factory's bodyRecord(body), read at the head's block: the zero address for a body the factory did not create", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    const node = nodeOver(chain);

    const snapshot = await chainOver(node, deps).readStatementSnapshot(requests);

    expect(snapshot.agents.flatMap((a) => a.bodies.map((b) => [b.body, b.guardian]))).toEqual([
      [bodyAt(1), GUARDIAN],
      [bodyAt(2), zeroAddress],
      [bodyAt(3), OTHER_GUARDIAN],
    ]);
    // Asked once per body, of the factory, and every call that carried it was at the head's block.
    expect(viewsRead(chain, node).filter((v) => v.startsWith("factory.bodyRecord("))).toEqual([
      `factory.bodyRecord(${bodyAt(1)})`,
      `factory.bodyRecord(${bodyAt(2)})`,
      `factory.bodyRecord(${bodyAt(3)})`,
    ]);
    for (const call of ethCalls(node)) expect(call.params[1]).toBe(HEAD_ON_WIRE);
  });

  test("each snapshot makes exactly one head read", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    const node = nodeOver(chain);
    const reader = chainOver(node, deps);

    await reader.readStatementSnapshot(requests);
    await reader.readStatementSnapshot(requests);

    expect(node.calls.filter((method) => method === "eth_getBlockByNumber")).toHaveLength(2);
    expect(node.calls.filter((method) => method !== "eth_call")).toEqual([
      "eth_getBlockByNumber",
      "eth_getBlockByNumber",
    ]);
  });

  test.each([3, 255])("a status of %i, outside the contract's enum, throws", async (value) => {
    const { chain, requests } = twoAgentsThreeBodies();
    chain.bodies.get(bodyAt(3))!.status = value;
    await expect(chainOver(nodeOver(chain), deps).readStatementSnapshot(requests)).rejects.toThrow(
      `reports status ${value}, outside its contract's enum`,
    );
  });

  test("a stale head throws, and nothing else is read", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    const node = nodeOver(chain);
    const stale = chainOver(node, {
      ...deps,
      now: () => Number(HEAD.timestamp + 121n) * 1000,
    });

    await expect(stale.readStatementSnapshot(requests)).rejects.toThrow("above the 120 s limit");
    expect(node.calls).toEqual(["eth_getBlockByNumber"]);
  });

  test.each([
    "linkedLegalBody",
    "getAgentWallet",
    "identityOwnerOf",
    "bodyRecord",
    "status",
    "agentId",
    "operatingAgreementHash",
  ])("one failing call throws: a reverted %s is no answer", async (view) => {
    const { chain, requests } = twoAgentsThreeBodies();
    chain.failing.add(view);
    const err = await failureOf(chainOver(nodeOver(chain), deps).readStatementSnapshot(requests));
    expect(causeChain(err)).toContain("ContractFunctionRevertedError");
  });

  test("a body with no code throws: its empty answer is no status", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    chain.bodies.delete(bodyAt(3));
    const err = await failureOf(chainOver(nodeOver(chain), deps).readStatementSnapshot(requests));
    expect(causeChain(err)).toContain("ContractFunctionZeroDataError");
  });

  test("the limits: 1 to 100 requests, at most 4 bodies each and 100 in all, refused before any read", async () => {
    const node = nodeOver(emptyChain());
    const reader = chainOver(node, deps);
    const agent = (id: number, bodies: number): SnapshotRequest => ({
      agentId: BigInt(id),
      bodies: Array.from({ length: bodies }, (_, i) => bodyAt(id * 10 + i)),
    });
    const refused: [string, SnapshotRequest[], string][] = [
      ["no request", [], "1 to 100 agents"],
      ["101 requests", Array.from({ length: 101 }, (_, i) => agent(i, 0)), "1 to 100 agents"],
      ["5 bodies for one agent", [agent(1, 5)], "at most 4 bodies per agent"],
      [
        "101 bodies in all",
        [...Array.from({ length: 25 }, (_, i) => agent(i, 4)), agent(99, 1)],
        "at most 100 bodies in all",
      ],
    ];

    for (const [label, requests, message] of refused)
      await expect(reader.readStatementSnapshot(requests), label).rejects.toThrow(message);
    expect(node.requests).toEqual([]);
  });
});

describe("readStatementSnapshot through Multicall3", () => {
  const withMulticall = { multicall3: MULTICALL3 };

  test("two agents and three bodies: ONE eth_call, to Multicall3, at the head's block", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    const node = nodeOver(chain);

    await chainOver(node, withMulticall).readStatementSnapshot(requests);

    const calls = ethCalls(node);
    expect(calls).toHaveLength(1);
    expect(isAddressEqual(targetOf(calls[0]!), MULTICALL3)).toBe(true);
    expect(calls[0]!.params[1]).toBe(HEAD_ON_WIRE);
    expect(viewsRead(chain, node)).toEqual(TWO_AGENTS_VIEWS);
  });

  test("100 agents with one body each: four eth_calls, all to Multicall3 at the head's block", async () => {
    const { chain, requests } = manyAgents(100, 1);
    const node = nodeOver(chain);

    const snapshot = await chainOver(node, withMulticall).readStatementSnapshot(requests);

    expect(snapshot.agents).toStrictEqual(heldBy(chain, requests));
    const calls = ethCalls(node);
    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(isAddressEqual(targetOf(call), MULTICALL3)).toBe(true);
      expect(call.params[1]).toBe(HEAD_ON_WIRE);
    }
    expect(viewsRead(chain, node)).toEqual(viewsOf(requests));
    expect(node.calls.filter((method) => method === "eth_getBlockByNumber")).toHaveLength(1);
  });

  test("the most a snapshot reads, 25 agents with four bodies each, all at the head's block", async () => {
    const { chain, requests } = manyAgents(25, 4);
    const node = nodeOver(chain);

    const snapshot = await chainOver(node, withMulticall).readStatementSnapshot(requests);

    expect(snapshot.agents).toStrictEqual(heldBy(chain, requests));
    expect(snapshot.agents.flatMap((a) => a.bodies)).toHaveLength(100);
    const calls = ethCalls(node);
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.params[1]).toBe(HEAD_ON_WIRE);
    expect(viewsRead(chain, node)).toEqual(viewsOf(requests));
  });

  test("a 429 on the multicall's eth_call throws", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    const node = nodeOver(chain, (method) =>
      method === "eth_call" ? { httpStatus: 429, body: "Too Many Requests" } : undefined,
    );

    const err = await failureOf(chainOver(node, withMulticall).readStatementSnapshot(requests));

    expect(causeChain(err)).toContain("HttpRequestError");
    const calls = ethCalls(node);
    expect(calls).toHaveLength(1);
    expect(isAddressEqual(targetOf(calls[0]!), MULTICALL3)).toBe(true);
  });

  test("a failed sub-call fails the snapshot in its one eth_call", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    chain.failing.add("agentId");
    const node = nodeOver(chain);

    await expect(chainOver(node, withMulticall).readStatementSnapshot(requests)).rejects.toThrow();
    expect(ethCalls(node)).toHaveLength(1);
  });
});

describe("readStatementSnapshot with separate reads", () => {
  test("two agents and three bodies: one eth_call per read, none to Multicall3", async () => {
    const { chain, requests } = twoAgentsThreeBodies();
    const node = nodeOver(chain);

    await chainOver(node).readStatementSnapshot(requests);

    const calls = ethCalls(node);
    expect(calls).toHaveLength(19);
    for (const call of calls) {
      expect(isAddressEqual(targetOf(call), MULTICALL3)).toBe(false);
      expect(call.params[1]).toBe(HEAD_ON_WIRE);
    }
  });

  test("100 agents with one body each: 700 reads, never more than 20 in flight", async () => {
    const { chain, requests } = manyAgents(100, 1);
    const node = nodeOver(chain);
    const counted = countingInFlight(node);

    const snapshot = await chainOver(node, {}, counted.transport).readStatementSnapshot(requests);

    expect(snapshot.agents).toStrictEqual(heldBy(chain, requests));
    const calls = ethCalls(node);
    expect(calls).toHaveLength(700);
    for (const call of calls) expect(call.params[1]).toBe(HEAD_ON_WIRE);
    expect([...viewsRead(chain, node)].sort()).toEqual(viewsOf(requests).sort());
    // 20 at once while more wait their turn, and never more.
    expect(counted.peak()).toBe(20);
  });

  test("a node refusing every read is asked 20 times, not 700", async () => {
    const { chain, requests } = manyAgents(100, 1);
    const node = nodeOver(chain, (method) =>
      method === "eth_call" ? { httpStatus: 429, body: "Too Many Requests" } : undefined,
    );

    const err = await failureOf(chainOver(node).readStatementSnapshot(requests));
    // Let any read still in flight land: none may start after the first failure.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(causeChain(err)).toContain("HttpRequestError");
    expect(ethCalls(node)).toHaveLength(20);
  });

  test("after one failed read, no further read starts, though the others succeed", async () => {
    const { chain, requests } = manyAgents(100, 1);
    let refused = false;
    const node = nodeOver(chain, (method) => {
      if (method !== "eth_call" || refused) return undefined;
      refused = true;
      return { httpStatus: 429, body: "Too Many Requests" };
    });
    const publicClient = createPublicClient({ chain: FAKE_NODE_CHAIN, transport: node.transport });
    const reads = vi.spyOn(publicClient, "readContract");

    const err = await failureOf(chainOver(node, { publicClient }).readStatementSnapshot(requests));
    const startedWhenItFailed = reads.mock.calls.length;
    // The reads in flight land; none may start after the failure.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(causeChain(err)).toContain("HttpRequestError");
    expect(reads.mock.calls.length).toBe(startedWhenItFailed);
    expect(startedWhenItFailed).toBeLessThan(700);
  });
});

describe("codeKindOf", () => {
  const delegation: Hex = `0xef0100${"ab".repeat(20)}`;
  const cases: { label: string; code: Hex | undefined; kind: CodeKind }[] = [
    { label: "no code (viem reads an empty account as undefined)", code: undefined, kind: "none" },
    { label: "empty code", code: "0x", kind: "none" },
    { label: "a 23-byte EIP-7702 delegation", code: delegation, kind: "delegated" },
    { label: "a delegation in upper case", code: `0xEF0100${"AB".repeat(20)}`, kind: "delegated" },
    { label: "23 bytes with another prefix", code: `0xef0200${"ab".repeat(20)}`, kind: "contract" },
    { label: "the delegation prefix on 24 bytes", code: `${delegation}00`, kind: "contract" },
    {
      label: "the delegation prefix on 22 bytes",
      code: delegation.slice(0, -2) as Hex,
      kind: "contract",
    },
    {
      label: "a contract's long code",
      code: `0x6080604052${"00".repeat(3_800)}`,
      kind: "contract",
    },
  ];

  test.each(cases)("$label is $kind", ({ code, kind }) => {
    expect(codeKindOf(code)).toBe(kind);
  });
});

describe("codeKind", () => {
  const KEY_ACCOUNT = getAddress("0x00000000000000000000000000000000000e0a01");
  const DELEGATED = getAddress("0x00000000000000000000000000000000000d1e7a");
  const CONTRACT = getAddress("0x00000000000000000000000000000000000c0c0a");

  test("reads the code at the given block, and names its kind", async () => {
    const chain = emptyChain();
    chain.code.set(DELEGATED, `0xef0100${"ab".repeat(20)}`);
    chain.code.set(CONTRACT, `0x6080604052${"00".repeat(64)}`);
    const node = nodeOver(chain);
    const reader = chainOver(node);

    await expect(reader.codeKind(KEY_ACCOUNT, HEAD.number)).resolves.toBe("none");
    await expect(reader.codeKind(DELEGATED, HEAD.number)).resolves.toBe("delegated");
    await expect(reader.codeKind(CONTRACT, HEAD.number)).resolves.toBe("contract");

    expect(node.requests.map((r) => [r.method, r.params])).toEqual([
      ["eth_getCode", [KEY_ACCOUNT, HEAD_ON_WIRE]],
      ["eth_getCode", [DELEGATED, HEAD_ON_WIRE]],
      ["eth_getCode", [CONTRACT, HEAD_ON_WIRE]],
    ]);
  });

  test("a failed read throws", async () => {
    const node = nodeOver(emptyChain(), (method) =>
      method === "eth_getCode" ? { error: { code: -32603, message: "Internal error" } } : undefined,
    );
    await expect(chainOver(node).codeKind(OWNER, HEAD.number)).rejects.toThrow();
  });
});

describe("StatementChainPort", () => {
  test("a plain object satisfies the port, and the real class is assignable to it", async () => {
    const plain = {
      chainId: FAKE_NODE_CHAIN.id,
      factory: FACTORY,
      readStatementSnapshot: vi.fn<StatementChainPort["readStatementSnapshot"]>(async () => ({
        blockNumber: HEAD.number,
        blockTimestamp: HEAD.timestamp,
        agents: [],
      })),
      codeKind: vi.fn<StatementChainPort["codeKind"]>(async () => "none"),
      bodyCode: vi.fn<StatementChainPort["bodyCode"]>(async () => ({ kind: "fixed" })),
      bodyCodeFaults: vi.fn<StatementChainPort["bodyCodeFaults"]>(async (bodies) =>
        bodies.map(() => undefined),
      ),
    } satisfies StatementChainPort;
    const port: StatementChainPort = plain;
    await expect(port.codeKind(OWNER, HEAD.number)).resolves.toBe("none");
    expect(plain.codeKind).toHaveBeenCalledWith(OWNER, HEAD.number);

    const node = nodeOver(emptyChain());
    const real: StatementChainPort = chainOver(node);
    expect(real.chainId).toBe(FAKE_NODE_CHAIN.id);
    expect(real.factory).toBe(FACTORY);
    expect(node.calls).toEqual([]);
  });

  test("the legal-body flow's port does not carry the statement reads", () => {
    // Checked by the type checker: these names are in this port and not in LegalBodyChainPort, so
    // the flow's fakes need not implement them.
    const statementOnly: Exclude<keyof StatementChainPort, keyof LegalBodyChainPort>[] = [
      "readStatementSnapshot",
      "codeKind",
      "bodyCode",
      "bodyCodeFaults",
    ];
    expect(statementOnly).toHaveLength(4);
  });
});

describe("bodyCode", () => {
  const V1 = getAddress("0x0000000000000000000000000000000000000e01");
  const V2 = getAddress("0x0000000000000000000000000000000000000e02");
  const V3 = getAddress("0x0000000000000000000000000000000000000e03");

  /** The standard proxy's runtime as a node returns it: the pinned code and a metadata trailer. */
  const PROXY_RUNTIME: Hex = `${STANDARD_PROXY_RUNTIMES[0]!}a2646970667358221220${"5a".repeat(32)}64736f6c63430008180033`;
  /** The implementation slot's word for `implementation`. */
  const slotOf = (implementation: Address): Hex =>
    `0x${"0".repeat(24)}${implementation.slice(2).toLowerCase()}`;

  /** A factory that lists three versions, the third withdrawn, and body 1 on version 2: body 1 is
   *  the standard proxy, its slot naming version 2's code. */
  function versionedChain(): FakeChain {
    const chain = emptyChain();
    chain.versions = {
      versions: [
        { implementation: V1, withdrawn: false },
        { implementation: V2, withdrawn: false },
        { implementation: V3, withdrawn: true },
      ],
      versionOf: new Map([[bodyAt(1), 2n]]),
      pending: new Map(),
    };
    chain.code.set(bodyAt(1), PROXY_RUNTIME);
    chain.slots.set(bodyAt(1), slotOf(V2));
    return chain;
  }

  describe.each(MODES)("$mode", ({ deps }) => {
    test("a factory the start checks proved to create fixed copies: fixed, with no read at all", async () => {
      const chain = emptyChain();
      const node = nodeOver(chain);
      const reader = chainOver(node, { ...deps, factoryListsVersions: false });

      await expect(reader.bodyCode(bodyAt(1), HEAD.number)).resolves.toStrictEqual({
        kind: "fixed",
      });
      expect(node.calls).toEqual([]);
    });

    test("a factory the start checks proved to list versions is never asked its kind, so a refused versionCount() cannot make its bodies fixed", async () => {
      const chain = versionedChain();
      chain.failing.add("versionCount");
      const node = nodeOver(chain);
      const reader = chainOver(node, { ...deps, factoryListsVersions: true });

      await expect(reader.bodyCode(bodyAt(1), HEAD.number)).resolves.toMatchObject({
        kind: "versioned",
        version: 2n,
        implementation: V2,
      });
      expect(viewsRead(chain, node)).not.toContain("factory.versionCount()");
    });

    test("a versioned body with no upgrade recorded: its version and that version's code, at the block", async () => {
      const chain = versionedChain();
      const node = nodeOver(chain);

      await expect(chainOver(node, deps).bodyCode(bodyAt(1), HEAD.number)).resolves.toStrictEqual({
        kind: "versioned",
        version: 2n,
        implementation: V2,
        pendingUpgrade: null,
      });
      // The two rounds, the kind being the start checks'; nothing about a pending version is asked.
      expect(viewsRead(chain, node)).toEqual([
        `factory.versionOf(${bodyAt(1)})`,
        `factory.pendingUpgrade(${bodyAt(1)})`,
        "factory.EXECUTION_WINDOW()",
        "factory.versionInfo(2)",
      ]);
      // Every read is at the given block.
      for (const call of ethCalls(node)) expect(call.params[1]).toBe(HEAD_ON_WIRE);
    });

    test("a versioned body with an upgrade recorded: the pending version, its code, its window and whether it is withdrawn", async () => {
      const chain = versionedChain();
      chain.versions?.pending.set(bodyAt(1), { version: 3n, executableAt: 1_900_100_000n });
      const node = nodeOver(chain);

      await expect(chainOver(node, deps).bodyCode(bodyAt(1), HEAD.number)).resolves.toStrictEqual({
        kind: "versioned",
        version: 2n,
        implementation: V2,
        pendingUpgrade: {
          version: 3n,
          implementation: V3,
          executableAt: 1_900_100_000n,
          lapsesAt: 1_900_100_000n + EXECUTION_WINDOW,
          withdrawn: true,
        },
      });
      expect(viewsRead(chain, node).slice(-2)).toEqual([
        "factory.versionInfo(2)",
        "factory.versionInfo(3)",
      ]);
      for (const call of ethCalls(node)) expect(call.params[1]).toBe(HEAD_ON_WIRE);
    });

    test("the body's own code and implementation slot are read at the block, and a standard proxy on its recorded version passes", async () => {
      const chain = versionedChain();
      const node = nodeOver(chain);

      await expect(chainOver(node, deps).bodyCode(bodyAt(1), HEAD.number)).resolves.toMatchObject({
        kind: "versioned",
        version: 2n,
        implementation: V2,
      });
      const bodyReads = node.requests
        .filter((r) => r.method === "eth_getCode" || r.method === "eth_getStorageAt")
        .map((r) => [r.method, ...r.params]);
      expect(bodyReads).toEqual(
        expect.arrayContaining([
          ["eth_getCode", bodyAt(1), HEAD_ON_WIRE],
          ["eth_getStorageAt", bodyAt(1), ERC1967_IMPLEMENTATION_SLOT, HEAD_ON_WIRE],
        ]),
      );
      expect(bodyReads).toHaveLength(2);
    });

    test("a body whose code is not the standard proxy states nothing: a mismatch of its runtime", async () => {
      for (const code of [
        // An EIP-1167 copy, a proxy with one byte changed, and no code at all.
        `0x363d3d373d3d3d363d73${V2.slice(2)}5af43d82803e903d91602b57fd5bf3`,
        PROXY_RUNTIME.replace("fdfea264", "fd00a264"),
        "0x",
      ] as Hex[]) {
        const chain = versionedChain();
        chain.code.set(bodyAt(1), code);
        const err = await failureOf(
          chainOver(nodeOver(chain), deps).bodyCode(bodyAt(1), HEAD.number),
        );
        expect(err, code).toBeInstanceOf(LegalBodyCodeMismatchError);
        expect((err as LegalBodyCodeMismatchError).check).toBe("runtime");
        expect((err as LegalBodyCodeMismatchError).body).toBe(bodyAt(1));
      }
    });

    test("a body whose slot names other code than its recorded version states nothing: a mismatch of its implementation", async () => {
      for (const slot of [
        slotOf(V1),
        slotOf(V3),
        word("00"),
        // An address with a byte set above it: not a word the factory leaves.
        `0x${"0".repeat(23)}1${V2.slice(2).toLowerCase()}`,
      ] as Hex[]) {
        const chain = versionedChain();
        chain.slots.set(bodyAt(1), slot);
        const err = await failureOf(
          chainOver(nodeOver(chain), deps).bodyCode(bodyAt(1), HEAD.number),
        );
        expect(err, slot).toBeInstanceOf(LegalBodyCodeMismatchError);
        expect((err as LegalBodyCodeMismatchError).check).toBe("implementation");
      }
    });

    test("a failed read of the body's code or slot throws the node's error, never a mismatch", async () => {
      for (const failing of ["eth_getCode", "eth_getStorageAt"]) {
        const node = nodeOver(versionedChain(), (method) =>
          method === failing ? { error: { code: -32603, message: "Internal error" } } : undefined,
        );
        const err = await failureOf(chainOver(node, deps).bodyCode(bodyAt(1), HEAD.number));
        expect(err, failing).not.toBeInstanceOf(LegalBodyCodeMismatchError);
        expect(causeChain(err).join(" "), failing).toMatch(/Internal error|RpcRequestError/);
      }
    });

    test("many bodies at once: versionOf in one round, versionInfo once per distinct version, then each body's code and slot, all at the block; bodies that pass are undefined", async () => {
      const chain = versionedChain();
      // Body 2 on version 1, body 3 on version 2 like body 1.
      chain.versions?.versionOf.set(bodyAt(2), 1n);
      chain.versions?.versionOf.set(bodyAt(3), 2n);
      chain.code.set(bodyAt(2), PROXY_RUNTIME);
      chain.slots.set(bodyAt(2), slotOf(V1));
      chain.code.set(bodyAt(3), PROXY_RUNTIME);
      chain.slots.set(bodyAt(3), slotOf(V2));
      const node = nodeOver(chain);
      const bodies = [bodyAt(1), bodyAt(2), bodyAt(3)];

      await expect(chainOver(node, deps).bodyCodeFaults(bodies, HEAD.number)).resolves.toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      expect(viewsRead(chain, node)).toEqual([
        ...bodies.map((b) => `factory.versionOf(${b})`),
        "factory.versionInfo(2)",
        "factory.versionInfo(1)",
      ]);
      for (const call of ethCalls(node)) expect(call.params[1]).toBe(HEAD_ON_WIRE);
      const bodyReads = node.requests.filter(
        (r) => r.method === "eth_getCode" || r.method === "eth_getStorageAt",
      );
      expect(bodyReads).toHaveLength(6);
      for (const r of bodyReads) expect(r.params.at(-1)).toBe(HEAD_ON_WIRE);
    });

    test("many bodies at once: a body whose code or slot is off is named by its check, the others pass", async () => {
      const chain = versionedChain();
      chain.versions?.versionOf.set(bodyAt(2), 2n);
      chain.versions?.versionOf.set(bodyAt(3), 2n);
      chain.code.set(
        bodyAt(2),
        `0x363d3d373d3d3d363d73${V2.slice(2)}5af43d82803e903d91602b57fd5bf3`,
      );
      chain.code.set(bodyAt(3), PROXY_RUNTIME);
      chain.slots.set(bodyAt(3), slotOf(V1));

      await expect(
        chainOver(nodeOver(chain), deps).bodyCodeFaults(
          [bodyAt(1), bodyAt(2), bodyAt(3)],
          HEAD.number,
        ),
      ).resolves.toEqual([undefined, "runtime", "implementation"]);
    });

    test("many bodies at once: a body with no recorded version, or a failed read, fails the whole call", async () => {
      await expect(
        chainOver(nodeOver(versionedChain()), deps).bodyCodeFaults(
          [bodyAt(1), bodyAt(9)],
          HEAD.number,
        ),
      ).rejects.toThrow("the factory records no version for the body");
      for (const failing of ["eth_getCode", "eth_getStorageAt"]) {
        const node = nodeOver(versionedChain(), (method) =>
          method === failing ? { error: { code: -32603, message: "Internal error" } } : undefined,
        );
        await expect(
          chainOver(node, deps).bodyCodeFaults([bodyAt(1)], HEAD.number),
          failing,
        ).rejects.not.toBeInstanceOf(LegalBodyCodeMismatchError);
      }
    });

    test("many bodies at once: a factory of fixed copies, or no body, answers with no read", async () => {
      const node = nodeOver(emptyChain());
      await expect(
        chainOver(node, { ...deps, factoryListsVersions: false }).bodyCodeFaults(
          [bodyAt(1), bodyAt(2)],
          HEAD.number,
        ),
      ).resolves.toEqual([undefined, undefined]);
      await expect(chainOver(node, deps).bodyCodeFaults([], HEAD.number)).resolves.toEqual([]);
      expect(node.calls).toEqual([]);
    });

    test("a body the factory records no version for throws: the factory did not create it", async () => {
      const chain = versionedChain();
      await expect(
        chainOver(nodeOver(chain), deps).bodyCode(bodyAt(9), HEAD.number),
      ).rejects.toThrow("the factory records no version for the body");
    });

    test("a failed read in either round throws", async () => {
      for (const view of ["versionOf", "pendingUpgrade", "versionInfo"]) {
        const chain = versionedChain();
        chain.failing.add(view);
        await expect(
          chainOver(nodeOver(chain), deps).bodyCode(bodyAt(1), HEAD.number),
          view,
        ).rejects.toThrow();
      }
    });
  });
});
