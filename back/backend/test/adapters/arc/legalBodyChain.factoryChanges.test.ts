/**
 * The factory's changes over one window of blocks (`LegalBodyChain.factoryChanges`), against a
 * fake node behind viem's real `http` transport (`helpers/fakeRpcNode`): one `eth_getLogs` on the
 * factory's address with the six events' topics, each log decoded with the generated ABI into its
 * change, in the logs' order, and the time of each block read once. A log that does not decode,
 * a log of another event or of another address, and a read that fails each throw: nothing is
 * passed over as if it were not there.
 */
import {
  type AbiEvent,
  type Address,
  type Hex,
  createPublicClient,
  encodeAbiParameters,
  encodeEventTopics,
  getAbiItem,
  getAddress,
  keccak256,
  toEventSelector,
  toHex,
  zeroAddress,
} from "viem";
import { afterEach, describe, expect, test } from "vitest";
import { legalBodyFactoryAbi } from "../../../src/abis/generated";
import { LegalBodyChain, type LegalBodyChainDeps } from "../../../src/adapters/arc/legalBodyChain";
import { resetSenderNonces } from "../../../src/adapters/arc/senderLock";
import {
  FAKE_NODE_CHAIN,
  type FakeRpcNode,
  type NodeAnswer,
  failureOf,
  fakeRpcNode,
  relayingAdapter,
} from "../../helpers/fakeRpcNode";

/** Placeholder contracts and wallets, checksummed. */
const FACTORY = getAddress("0x00000000000000000000000000000000000000fb");
const REGISTRY = getAddress("0x0000000000000000000000000000000000000002");
const CONTROLLER = getAddress("0x000000000000000000000000000000000000c0de");
const BODY = getAddress("0x0000000000000000000000000000000000000b0d");
const OTHER_BODY = getAddress("0x0000000000000000000000000000000000000b0e");
const GUARDIAN = getAddress("0x00000000000000000000000000000000000000a1");
const NEW_GUARDIAN = getAddress("0x00000000000000000000000000000000000000a2");
const RECOVERY = getAddress("0x00000000000000000000000000000000000000a3");
const OWNER = getAddress("0x00000000000000000000000000000000000000a4");
const NEW_OWNER = getAddress("0x00000000000000000000000000000000000000a5");
const STRANGER = getAddress("0x00000000000000000000000000000000000000a6");
const NEW_HASH = keccak256(toHex("the amended text"));
const AGREEMENT_HASH = keccak256(toHex("the text in force"));

const FROM = 100n;
const TO = 5_099n;

/** The six events the reader asks for, by name. */
const SIX = [
  "OperatingAgreementUpdateRecorded",
  "GuardianChangeScheduled",
  "GuardianRecoveryScheduled",
  "RecoveryWalletSet",
  "LegalBodyRelinked",
  "GuardianChanged",
] as const;
const eventOf = (name: string) =>
  getAbiItem({ abi: legalBodyFactoryAbi, name } as never) as unknown as AbiEvent;

afterEach(() => resetSenderNonces());

/** The topics and data the factory's event `name` is logged with, for `args`. */
function encoded(name: string, args: Record<string, unknown>): { topics: Hex[]; data: Hex } {
  const item = eventOf(name);
  const indexed = Object.fromEntries(
    item.inputs.filter((i) => i.indexed).map((i) => [i.name, args[i.name as string]]),
  );
  const topics = encodeEventTopics({
    abi: [item],
    eventName: item.name,
    args: indexed,
  } as never) as Hex[];
  const dataInputs = item.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(
    dataInputs,
    dataInputs.map((i) => args[i.name as string]),
  );
  return { topics, data };
}

let txs = 0;
/** One log as a node puts it on the wire. */
function wireLog(
  name: string,
  args: Record<string, unknown>,
  at: { block: bigint; logIndex: number; address?: Address; removed?: boolean; data?: Hex },
) {
  const { topics, data } = encoded(name, args);
  return {
    address: at.address ?? FACTORY,
    topics,
    data: at.data ?? data,
    blockNumber: toHex(at.block),
    blockHash: keccak256(toHex(`block-${at.block}`)),
    transactionHash: keccak256(toHex(`tx-${++txs}`)),
    transactionIndex: "0x0",
    logIndex: toHex(at.logIndex),
    removed: at.removed ?? false,
  };
}

/** The time of each block, unix seconds. */
const timeOf = (block: bigint) => 1_800_000_000 + Number(block);

/** A node that answers `eth_getLogs` with `logs` (or `getLogs`) and each block by its number. */
function nodeWith(
  logs: ReturnType<typeof wireLog>[],
  o: { getLogs?: NodeAnswer; getBlock?: NodeAnswer } = {},
): FakeRpcNode {
  return fakeRpcNode({
    answer: (method, params) => {
      if (method === "eth_getLogs") return o.getLogs ?? { result: logs };
      if (method === "eth_getBlockByNumber") {
        if (o.getBlock) return o.getBlock;
        const number = BigInt(params[0] as string);
        return {
          result: {
            number: toHex(number),
            hash: keccak256(toHex(`block-${number}`)),
            baseFeePerGas: "0x1",
            timestamp: toHex(timeOf(number)),
            transactions: [],
          },
        };
      }
      return undefined;
    },
  });
}

/** A LegalBodyChain whose every RPC goes to `node`. */
function chainOver(node: FakeRpcNode, deps: Partial<LegalBodyChainDeps> = {}): LegalBodyChain {
  return new LegalBodyChain({
    publicClient: createPublicClient({ chain: FAKE_NODE_CHAIN, transport: node.transport }),
    arc: relayingAdapter(node, { controller: CONTROLLER }),
    chainId: FAKE_NODE_CHAIN.id,
    factory: FACTORY,
    identityRegistry: REGISTRY,
    factoryListsVersions: true,
    startVersion: 1n,
    controller: CONTROLLER,
    ...deps,
  });
}

/** One change of each kind, at blocks 200, 200, 300, 300, 400 and 500. */
function sixLogs() {
  return [
    wireLog(
      "OperatingAgreementUpdateRecorded",
      {
        legalBody: BODY,
        newHash: NEW_HASH,
        recordedBy: CONTROLLER.toLowerCase(),
        nonce: 4n,
        executableAt: 1_800_172_800n,
      },
      { block: 200n, logIndex: 1 },
    ),
    wireLog(
      "GuardianChangeScheduled",
      {
        legalBody: BODY,
        currentGuardian: GUARDIAN,
        newGuardian: NEW_GUARDIAN,
        executableAt: 1_801_209_600n,
        operatingAgreementHash: AGREEMENT_HASH,
        statement: "The new wallet takes the legal body over.",
        currentGuardianSignature: `0x${"11".repeat(65)}`,
        newGuardianSignature: `0x${"22".repeat(65)}`,
      },
      { block: 200n, logIndex: 4 },
    ),
    wireLog(
      "GuardianRecoveryScheduled",
      {
        legalBody: OTHER_BODY,
        currentGuardian: GUARDIAN,
        recoveryWallet: RECOVERY,
        executableAt: 1_802_592_000n,
        operatingAgreementHash: AGREEMENT_HASH,
        statement: "The recovery wallet takes the legal body over.",
        recoverySignature: `0x${"33".repeat(65)}`,
      },
      { block: 300n, logIndex: 0 },
    ),
    wireLog(
      "RecoveryWalletSet",
      { legalBody: BODY, previousWallet: zeroAddress, wallet: RECOVERY },
      { block: 300n, logIndex: 2 },
    ),
    wireLog(
      "LegalBodyRelinked",
      { legalBody: BODY, agentId: 42n, previousOwner: OWNER, newOwner: NEW_OWNER },
      { block: 400n, logIndex: 7 },
    ),
    wireLog(
      "GuardianChanged",
      { legalBody: BODY, previousGuardian: GUARDIAN, newGuardian: NEW_GUARDIAN, byRecovery: true },
      { block: 500n, logIndex: 3 },
    ),
  ];
}

describe("factoryChanges", () => {
  test("one eth_getLogs on the factory's address with the six events' topics in one list; each log its change, in the logs' order; each block's time read once", async () => {
    const logs = sixLogs();
    const node = nodeWith(logs);

    const changes = await chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO });

    expect(node.requests.map((r) => r.method)).toEqual([
      "eth_getLogs",
      "eth_getBlockByNumber",
      "eth_getBlockByNumber",
      "eth_getBlockByNumber",
      "eth_getBlockByNumber",
    ]);
    const [filter] = node.requests[0]?.params as [
      { address: Address; topics: Hex[][]; fromBlock: Hex; toBlock: Hex },
    ];
    expect(filter.address).toBe(FACTORY);
    expect(filter.fromBlock).toBe(toHex(FROM));
    expect(filter.toBlock).toBe(toHex(TO));
    expect(filter.topics).toHaveLength(1);
    expect([...(filter.topics[0] as Hex[])].sort()).toEqual(
      SIX.map((name) => toEventSelector(eventOf(name))).sort(),
    );
    expect(node.requests.slice(1).map((r) => r.params[0])).toEqual([
      "0xc8",
      "0x12c",
      "0x190",
      "0x1f4",
    ]);

    const at = (i: number) => ({
      txHash: logs[i]?.transactionHash,
      logIndex: Number(logs[i]?.logIndex),
      blockNumber: BigInt(logs[i]?.blockNumber as string),
      blockTime: timeOf(BigInt(logs[i]?.blockNumber as string)),
    });
    expect(changes).toEqual([
      {
        body: BODY,
        change: {
          kind: "amendment_scheduled",
          newHash: NEW_HASH,
          recordedBy: CONTROLLER,
          byPlatform: true,
          executableAt: 1_800_172_800,
        },
        ...at(0),
      },
      {
        body: BODY,
        change: {
          kind: "guardian_change_scheduled",
          currentGuardian: GUARDIAN,
          newGuardian: NEW_GUARDIAN,
          executableAt: 1_801_209_600,
        },
        ...at(1),
      },
      {
        body: OTHER_BODY,
        change: {
          kind: "guardian_recovery_scheduled",
          currentGuardian: GUARDIAN,
          recoveryWallet: RECOVERY,
          executableAt: 1_802_592_000,
        },
        ...at(2),
      },
      {
        body: BODY,
        change: { kind: "recovery_wallet_set", previousWallet: zeroAddress, wallet: RECOVERY },
        ...at(3),
      },
      {
        body: BODY,
        change: { kind: "relinked", previousOwner: OWNER, newOwner: NEW_OWNER },
        ...at(4),
      },
      {
        body: BODY,
        change: {
          kind: "guardian_changed",
          previousGuardian: GUARDIAN,
          newGuardian: NEW_GUARDIAN,
          byRecovery: true,
        },
        ...at(5),
      },
    ]);
  });

  test("logs the node gives out of order come back in the chain's order, by block and then by index", async () => {
    const logs = sixLogs();
    const node = nodeWith([logs[5], logs[1], logs[3], logs[0], logs[4], logs[2]] as typeof logs);

    const changes = await chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO });

    expect(changes.map((c) => c.change.kind)).toEqual([
      "amendment_scheduled",
      "guardian_change_scheduled",
      "guardian_recovery_scheduled",
      "recovery_wallet_set",
      "relinked",
      "guardian_changed",
    ]);
  });

  test("an amendment recorded by any other sender than this deployment's controller is not the platform's", async () => {
    const node = nodeWith([
      wireLog(
        "OperatingAgreementUpdateRecorded",
        {
          legalBody: BODY,
          newHash: NEW_HASH,
          recordedBy: STRANGER,
          nonce: 1n,
          executableAt: 1_800_172_800n,
        },
        { block: 200n, logIndex: 0 },
      ),
    ]);

    const [only] = await chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO });

    expect(only?.change).toEqual({
      kind: "amendment_scheduled",
      newHash: NEW_HASH,
      recordedBy: STRANGER,
      byPlatform: false,
      executableAt: 1_800_172_800,
    });
  });

  test("no log: no change, and no block is read", async () => {
    const node = nodeWith([]);
    await expect(chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO })).resolves.toEqual(
      [],
    );
    expect(node.calls).toEqual(["eth_getLogs"]);
  });

  test("a log a reorg removed is not a change", async () => {
    const logs = sixLogs();
    const node = nodeWith([
      { ...(logs[3] as (typeof logs)[number]), removed: true },
      logs[4] as (typeof logs)[number],
    ]);
    const changes = await chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO });
    expect(changes.map((c) => c.change.kind)).toEqual(["relinked"]);
  });

  test("a log whose data does not decode throws, and no block is read", async () => {
    const node = nodeWith([
      wireLog(
        "RecoveryWalletSet",
        { legalBody: BODY, previousWallet: zeroAddress, wallet: RECOVERY },
        { block: 300n, logIndex: 2 },
      ),
      wireLog(
        "GuardianChangeScheduled",
        {
          legalBody: BODY,
          currentGuardian: GUARDIAN,
          newGuardian: NEW_GUARDIAN,
          executableAt: 1n,
          operatingAgreementHash: AGREEMENT_HASH,
          statement: "words",
          currentGuardianSignature: "0x",
          newGuardianSignature: "0x",
        },
        { block: 300n, logIndex: 3, data: "0x1234" },
      ),
    ]);

    const failure = await failureOf(
      chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO }),
    );

    expect(failure).toBeInstanceOf(Error);
    expect(node.calls).toEqual(["eth_getLogs"]);
  });

  test("a log of another event of the factory throws: it is not one the window asked for", async () => {
    const node = nodeWith([
      wireLog(
        "GuardianChangeCancelled",
        { legalBody: BODY, newGuardian: NEW_GUARDIAN },
        { block: 300n, logIndex: 1 },
      ),
    ]);
    await expect(
      chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO }),
    ).rejects.toBeInstanceOf(Error);
  });

  test("a log of another address throws: the node answered for a contract it was not asked about", async () => {
    const logs = sixLogs();
    const node = nodeWith([
      { ...(logs[3] as (typeof logs)[number]), address: STRANGER },
    ] as typeof logs);
    await expect(chainOver(node).factoryChanges({ fromBlock: FROM, toBlock: TO })).rejects.toThrow(
      /not the factory/,
    );
  });

  test("a failed eth_getLogs throws, and a failed block read throws", async () => {
    const refused = nodeWith([], { getLogs: { error: { code: -32000, message: "unavailable" } } });
    await expect(
      chainOver(refused).factoryChanges({ fromBlock: FROM, toBlock: TO }),
    ).rejects.toBeInstanceOf(Error);

    const noBlock = nodeWith(sixLogs(), {
      getBlock: { error: { code: -32000, message: "unavailable" } },
    });
    await expect(
      chainOver(noBlock).factoryChanges({ fromBlock: FROM, toBlock: TO }),
    ).rejects.toBeInstanceOf(Error);
  });

  test("without this deployment's controller, or with a window that holds no block, it throws before asking the node anything", async () => {
    const node = nodeWith(sixLogs());
    await expect(
      chainOver(node, { controller: undefined }).factoryChanges({ fromBlock: FROM, toBlock: TO }),
    ).rejects.toThrow(/controller/);
    await expect(chainOver(node).factoryChanges({ fromBlock: TO, toBlock: FROM })).rejects.toThrow(
      /fromBlock/,
    );
    expect(node.calls).toEqual([]);
  });
});
