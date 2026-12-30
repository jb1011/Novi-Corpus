/**
 * WHAT THE READER ASKS A NODE, AND WHAT IT DOES WITH A BAD ANSWER.
 *
 * The node is a fake behind viem's real `http` transport (`helpers/fakeRpcNode`): every request is
 * counted on the wire, and every answer is made with viem's own encoders. It plays the contracts
 * the reader calls, and Multicall3. What the contracts really answer is `reader.int.test.ts`.
 */
import { inspect } from "node:util";
import {
  type Abi,
  type Address,
  type Hex,
  type Transport,
  createPublicClient,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  getAddress,
  keccak256,
  multicall3Abi,
  parseAbi,
  parseAbiParameters,
  slice,
  stringToHex,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  agentReceiverFactoryAbi,
  companyRecordAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
  treasuryRecordAbi,
} from "../../src/abis/generated";
import { LegalBodyChain } from "../../src/adapters/arc/legalBodyChain";
import { RecordReader } from "../../src/record/reader";
import {
  FAKE_NODE_CHAIN,
  FAKE_RPC_URL,
  type FakeRpcNode,
  type NodeAnswer,
  fakeRpcNode,
  relayingAdapter,
} from "../helpers/fakeRpcNode";
import { MULTICALL3_ADDRESS } from "../helpers/multicall3";

const placeholder = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const BODY = placeholder(0xb0d1);
const FACTORY = placeholder(0xfac1);
const CONTRACTS = {
  treasuryRecord: placeholder(0x7ec1),
  companyRecord: placeholder(0xc0a1),
  receiverFactory: placeholder(0x5ec1),
};
const RECEIVER = placeholder(0x5ec2);
/** The guardian the factory records, and one the legal body had before. */
const GUARDIAN = placeholder(0xa01);
const FORMER_GUARDIAN = placeholder(0xa02);

const HEAD = { number: 77n, timestamp: 1_900_000_000n };
const HEAD_ON_WIRE = "0x4d";
/** Words only a node or a contract says here: no error of ours may repeat them. */
const FOREIGN_WORDS = "words of somebody else";

/** A company's line, as `companyOf` returns it. */
const line = (
  details: Hex,
  over: { guardianConfirmedAt?: bigint; confirmedUntil?: bigint } = {},
) => ({
  details,
  guardianConfirmedAt: 0n,
  confirmedUntil: 0n,
  confirmedAt: 0n,
  confirmedBy: zeroAddress,
  confirmedDetails: zeroHash,
  ...over,
});

/** What the fake contracts hold. */
interface FakeChain {
  /** The guardian of the factory's `bodyRecord`. */
  guardian: Address;
  status: number;
  lines: Map<Address, ReturnType<typeof line>>;
  /** The company whose confirmation holds. */
  confirmed?: Address;
  /** How many grants the legal body has, and how many texts each has. All are in force. */
  grants: number;
  versions: number;
  /** The reason `grantInForce` gives, when no grant is in force. */
  reason?: Hex;
  /** What `grantOf` says of whose grant it is, in place of the truth. */
  grantOf?: { legalBody?: Address; number?: number };
  texts: Map<Hex, { parts: bigint; bytes: Hex }>;
  /** A view that reverts, as `contract.view`. */
  failing?: string;
}

const emptyRecord = (over: Partial<FakeChain> = {}): FakeChain => ({
  guardian: GUARDIAN,
  status: 0,
  lines: new Map(),
  grants: 0,
  versions: 0,
  texts: new Map(),
  ...over,
});

const PLACES: Record<Address, { contract: string; abi: Abi }> = {
  [FACTORY]: { contract: "factory", abi: legalBodyFactoryAbi },
  [BODY]: { contract: "body", abi: legalBodyAbi },
  [CONTRACTS.treasuryRecord]: { contract: "record", abi: treasuryRecordAbi },
  [CONTRACTS.companyRecord]: { contract: "company", abi: companyRecordAbi },
  [CONTRACTS.receiverFactory]: { contract: "creator", abi: agentReceiverFactoryAbi },
};

const TEXT = keccak256(toHex("a text"));

/** The number of the grant with this id, one of the newest 30. */
function numberOf(id: Hex, grants: number): number {
  for (let number = grants - 1; number >= Math.max(0, grants - 30); number--) {
    const key = encodeAbiParameters(parseAbiParameters("address, uint256"), [BODY, BigInt(number)]);
    if (slice(keccak256(key), 0, 12) === id) return number;
  }
  throw new Error("the fake chain has no grant with this id");
}

/** What a view of the contracts returns. */
function answerOf(chain: FakeChain, view: string, args: readonly unknown[]): unknown {
  const lineOf = (company: Address) => chain.lines.get(company) ?? line(zeroHash);
  switch (view) {
    case "factory.bodyRecord":
      return [chain.guardian, 172_800n, 1];
    case "body.status":
      return chain.status;
    // The body's own word on its guardian, which the reader must not take.
    case "body.guardian":
      return FORMER_GUARDIAN;
    case "record.agentKeyOf":
    case "record.namedTreasuryOf":
    case "record.treasuryOf":
      return zeroAddress;
    case "record.grantCount":
      return chain.grants;
    case "record.grantVersionCount":
      return BigInt(chain.versions);
    case "record.grantOf":
      return [
        chain.grantOf?.legalBody ?? BODY,
        chain.grantOf?.number ?? numberOf(args[0] as Hex, chain.grants),
        ...[0, TEXT, 1, 2_000_000_000, false, zeroHash, 0, 0],
      ];
    case "record.grantInForce":
      return [chain.reason === undefined, chain.reason ?? zeroHash];
    case "record.grantVersion":
      return { text: TEXT, from: 1, until: 2_000_000_000, approvedBy: GUARDIAN };
    case "record.partsOf":
      return chain.texts.get(args[0] as Hex)?.parts ?? 0n;
    case "record.textOf":
      return chain.texts.get(args[0] as Hex)?.bytes ?? "0x";
    case "company.companyOf":
      return lineOf(args[0] as Address);
    case "company.confirmationOf":
      return [
        chain.guardian,
        lineOf(chain.guardian).confirmedUntil,
        chain.confirmed === chain.guardian,
      ];
    case "creator.receiverOf":
      return [RECEIVER, false];
    default:
      throw new Error(`the fake chain has no ${view}`);
  }
}

/** One call, as Multicall3 reports a sub-call. */
function run(chain: FakeChain, to: Address, data: Hex): { success: boolean; returnData: Hex } {
  const place = PLACES[getAddress(to)];
  if (!place) return { success: true, returnData: "0x" };
  const { functionName, args } = decodeFunctionData({ abi: place.abi, data });
  const view = `${place.contract}.${functionName}`;
  if (view === chain.failing)
    return {
      success: false,
      returnData: encodeErrorResult({
        abi: parseAbi(["error Error(string)"]),
        errorName: "Error",
        args: [FOREIGN_WORDS],
      }),
    };
  const result = answerOf(chain, view, args ?? []);
  return {
    success: true,
    returnData: encodeFunctionResult({ abi: place.abi, functionName, result }),
  };
}

function answerTo(chain: FakeChain, to: Address, data: Hex): NodeAnswer {
  if (getAddress(to) !== MULTICALL3_ADDRESS) {
    const { success, returnData } = run(chain, to, data);
    if (success) return { result: returnData };
    return {
      error: { code: 3, message: `execution reverted: ${FOREIGN_WORDS}`, data: returnData },
    };
  }
  const call = decodeFunctionData({ abi: multicall3Abi, data });
  if (call.functionName !== "aggregate3") throw new Error("the reader calls aggregate3 only");
  return {
    result: encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: call.args[0].map((sub) => run(chain, sub.target, sub.callData)),
    }),
  };
}

/** A node over `chain`. `ethCall`, when it answers, is asked before the contracts. */
function nodeOver(chain: FakeChain, ethCall?: () => NodeAnswer): FakeRpcNode {
  return fakeRpcNode({
    answer: (method, params) => {
      if (method === "eth_getBlockByNumber")
        return {
          result: {
            number: HEAD_ON_WIRE,
            hash: zeroHash,
            timestamp: toHex(HEAD.timestamp),
            transactions: [],
          },
        };
      if (method !== "eth_call") return undefined;
      const { to, data } = params[0] as { to: Address; data: Hex };
      return ethCall?.() ?? answerTo(chain, to, data);
    },
  });
}

type ReaderDeps = ConstructorParameters<typeof RecordReader>[0];

/** The reader over `node`. Its head is the server's own, read `age` seconds after the block. */
function readerOver(
  node: FakeRpcNode,
  o: { age?: bigint; transport?: Transport } & Partial<ReaderDeps> = {},
): RecordReader {
  const { age = 5n, transport = node.transport, ...deps } = o;
  const client = createPublicClient({ chain: FAKE_NODE_CHAIN, transport });
  const chain = new LegalBodyChain({
    publicClient: client,
    arc: relayingAdapter(node, { controller: placeholder(0xc0de) }),
    chainId: FAKE_NODE_CHAIN.id,
    factory: FACTORY,
    identityRegistry: placeholder(0x8004),
    maxHeadAgeSeconds: 120,
    now: () => Number(HEAD.timestamp + age) * 1000,
    factoryListsVersions: true,
    startVersion: 1n,
  });
  return new RecordReader({
    client,
    head: () => chain.head(),
    contracts: CONTRACTS,
    legalBodyFactory: FACTORY,
    multicall3: MULTICALL3_ADDRESS,
    ...deps,
  });
}

/** Every view the node was asked, one by one, a batch taken apart. */
function viewsAsked(node: FakeRpcNode): string[][] {
  const viewOf = (to: Address, data: Hex) => {
    const { contract, abi } = PLACES[getAddress(to)]!;
    return `${contract}.${decodeFunctionData({ abi, data }).functionName}`;
  };
  return node.requests
    .filter(({ method }) => method === "eth_call")
    .map(({ params }) => {
      const { to, data } = params[0] as { to: Address; data: Hex };
      if (getAddress(to) !== MULTICALL3_ADDRESS) return [viewOf(to, data)];
      const { args } = decodeFunctionData({ abi: multicall3Abi, data });
      return (args![0] as readonly { target: Address; callData: Hex }[]).map((sub) =>
        viewOf(sub.target, sub.callData),
      );
    });
}

/** `node`'s transport, counting the most requests it had in flight at once. */
function countingInFlight(node: FakeRpcNode): { transport: Transport; peak: () => number } {
  let inFlight = 0;
  let peak = 0;
  const transport: Transport = (params) => {
    const inner = node.transport(params);
    const send = inner.request as (args: unknown) => Promise<unknown>;
    const request = async (args: unknown) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      return send(args).finally(() => inFlight--);
    };
    return { ...inner, request: request as typeof inner.request };
  };
  return { transport, peak: () => peak };
}

/** The block each call was made at. */
const blocksAsked = (node: FakeRpcNode) =>
  new Set(node.requests.filter((r) => r.method === "eth_call").map(({ params }) => params[1]));

/** What `p` failed with. */
async function failureOf(p: Promise<unknown>): Promise<Error> {
  const failed = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  if (!(failed instanceof Error)) throw new Error("it did not fail");
  return failed;
}

/** The error, printed whole as a log line would print it, has no words but ours. */
function expectOurWordsOnly(err: Error): void {
  const printed = inspect(err, { depth: 10 });
  expect(printed).not.toContain(FOREIGN_WORDS);
  expect(printed).not.toContain(FAKE_RPC_URL);
}

afterEach(() => {
  vi.useRealTimers();
});

const WAYS = [
  ["through Multicall3", MULTICALL3_ADDRESS],
  ["with single reads", undefined],
] as const;

describe("how much one read asks", () => {
  test("an empty record: the head and at most 3 more requests", async () => {
    const node = nodeOver(emptyRecord());
    expect(await readerOver(node).read(BODY)).toEqual({
      blockNumber: HEAD.number,
      blockTime: Number(HEAD.timestamp),
      guardian: GUARDIAN,
      bodyStatus: "active",
      agentKey: null,
      namedTreasury: null,
      treasury: null,
      receiver: { address: RECEIVER, created: false },
      company: {
        address: GUARDIAN,
        details: null,
        guardianConfirmedAt: null,
        confirmedUntil: null,
        confirmed: false,
      },
      grantsTotal: 0,
      grants: [],
    });
    expect(node.requests.length).toBeLessThanOrEqual(4);
  });

  test("a full record, and one with far more: at most 7 requests", async () => {
    for (const [grants, versions] of [
      [20, 10],
      [4_000, 900],
    ] as const) {
      const node = nodeOver(emptyRecord({ grants, versions }));
      const read = await readerOver(node).read(BODY);
      expect(read.grantsTotal).toBe(grants);
      expect(read.grants).toHaveLength(20);
      for (const grant of read.grants) {
        expect(grant.versionsTotal).toBe(versions);
        expect(grant.versions).toHaveLength(10);
      }
      expect(node.requests.length).toBeLessThanOrEqual(7);
    }
  });

  test("a full record with single reads: 20 at once, never more", async () => {
    const node = nodeOver(emptyRecord({ grants: 20, versions: 10 }));
    const { transport, peak } = countingInFlight(node);
    await readerOver(node, { transport, multicall3: undefined }).read(BODY);
    expect(peak()).toBe(20);
  });
});

describe.each(WAYS)("one block for every read, %s", (_, multicall3) => {
  test("the head is asked for once, and every call names its number", async () => {
    const node = nodeOver(emptyRecord({ grants: 2, versions: 2 }));
    await readerOver(node, { multicall3 }).read(BODY);
    expect(node.calls.filter((method) => method !== "eth_call")).toEqual(["eth_getBlockByNumber"]);
    expect(blocksAsked(node)).toEqual(new Set([HEAD_ON_WIRE]));
  });

  test("a node that does not have that block: it throws, and no other block is asked", async () => {
    const node = nodeOver(emptyRecord(), () => ({
      error: { code: -32014, message: `header not found, ${FOREIGN_WORDS}` },
    }));
    const reader = readerOver(node, { multicall3 });
    expectOurWordsOnly(await failureOf(reader.read(BODY)));
    expectOurWordsOnly(await failureOf(reader.texts([TEXT], HEAD.number)));
    expect(blocksAsked(node)).toEqual(new Set([HEAD_ON_WIRE]));
  });

  test("texts are read at the block the caller names", async () => {
    const texts = new Map([textOf("in one part"), textOf("in two parts", 2n)]);
    const node = nodeOver(emptyRecord({ texts }));
    await readerOver(node, { multicall3 }).texts([...texts.keys()], 70n);
    expect(viewsAsked(node).flat().sort()).toEqual([
      ...["record.partsOf", "record.partsOf"],
      ...["record.textOf", "record.textOf"],
    ]);
    expect(blocksAsked(node)).toEqual(new Set(["0x46"]));
  });
});

/** Every view one `read` asks. */
const VIEWS = [
  "factory.bodyRecord",
  "record.agentKeyOf",
  "record.namedTreasuryOf",
  "record.treasuryOf",
  "creator.receiverOf",
  "company.confirmationOf",
  "record.grantCount",
  "company.companyOf",
  "body.status",
  "record.grantOf",
  "record.grantInForce",
  "record.grantVersionCount",
  "record.grantVersion",
];

describe("a read that fails is never an answer", () => {
  test("these are all the views a read asks", async () => {
    const node = nodeOver(emptyRecord({ grants: 1, versions: 1 }));
    await readerOver(node).read(BODY);
    expect(viewsAsked(node).flat()).toEqual(VIEWS);
  });

  for (const [way, multicall3] of WAYS)
    test.each(VIEWS)(`%s reverts, ${way}: it throws, in our words`, async (failing) => {
      const node = nodeOver(emptyRecord({ grants: 1, versions: 1, failing }));
      expectOurWordsOnly(await failureOf(readerOver(node, { multicall3 }).read(BODY)));
    });

  test.each([
    ["record.partsOf", 1n],
    ["record.textOf", 1n],
    ["record.textOf", 2n],
  ])("%s reverts for a text in %d part(s): it throws, in our words", async (failing, parts) => {
    const [fingerprint, text] = textOf("words", parts);
    const node = nodeOver(emptyRecord({ texts: new Map([[fingerprint, text]]), failing }));
    expectOurWordsOnly(await failureOf(readerOver(node).texts([fingerprint], HEAD.number)));
  });

  test("a node that is down: it throws, and the message has the class of the error", async () => {
    const node = fakeRpcNode({ everyCall: { httpStatus: 503, body: FOREIGN_WORDS } });
    const failed = await failureOf(readerOver(node).read(BODY));
    expect(failed.message).toContain("HttpRequestError");
    expectOurWordsOnly(failed);
  });

  test.each(WAYS)("an address the factory does not know is never called, %s", async (_, way) => {
    const node = nodeOver(emptyRecord({ guardian: zeroAddress, failing: "body.status" }));
    await expect(readerOver(node, { multicall3: way }).read(BODY)).rejects.toThrow("no guardian");
    expect(
      viewsAsked(node)
        .flat()
        .filter((view) => view.startsWith("body.")),
    ).toEqual([]);
  });

  test("a status the contract does not have", async () => {
    await expect(readerOver(nodeOver(emptyRecord({ status: 3 }))).read(BODY)).rejects.toThrow(
      "status 3",
    );
  });

  test.each([FOREIGN_WORDS, "no grant"])(
    "a reason that no grant the record counts can have: %s",
    async (words) => {
      const reason = stringToHex(words, { size: 32 });
      const node = nodeOver(emptyRecord({ grants: 1, versions: 1, reason }));
      const failed = await failureOf(readerOver(node).read(BODY));
      expect(failed.message).toContain("reason");
      expectOurWordsOnly(failed);
    },
  );

  test.each([{ legalBody: placeholder(0xb0d2) }, { legalBody: zeroAddress }, { number: 1 }])(
    "another grant than the one asked for: %o",
    async (grantOf) => {
      const node = nodeOver(emptyRecord({ grants: 3, versions: 1, grantOf }));
      await expect(readerOver(node).read(BODY)).rejects.toThrow("another grant");
    },
  );
});

test("after a change of guardian, the company's line is the new guardian's", async () => {
  const [before, now] = [keccak256("0x01"), keccak256("0x02")];
  const lines = new Map([
    [FORMER_GUARDIAN, line(before, { guardianConfirmedAt: 11n, confirmedUntil: 1_950_000_000n })],
    [GUARDIAN, line(now, { guardianConfirmedAt: 22n })],
  ]);
  const node = nodeOver(emptyRecord({ lines, confirmed: FORMER_GUARDIAN }));
  const read = await readerOver(node).read(BODY);
  expect(read.guardian).toBe(GUARDIAN);
  expect(read.company).toEqual({
    address: GUARDIAN,
    details: now,
    guardianConfirmedAt: 22,
    confirmedUntil: null,
    confirmed: false,
  });
});

describe("the head", () => {
  test("120 seconds old is read; 121 is refused, and nothing is read at it", async () => {
    const node = nodeOver(emptyRecord());
    await expect(readerOver(node, { age: 120n }).read(BODY)).resolves.toBeDefined();
    const behind = nodeOver(emptyRecord());
    await expect(readerOver(behind, { age: 121n }).read(BODY)).rejects.toThrow("121 s old");
    expect(behind.calls).toEqual(["eth_getBlockByNumber"]);
  });

  /** The reader on a head that is each of `numbers` in turn. */
  function readerOnHeads(...numbers: bigint[]) {
    const node = nodeOver(emptyRecord());
    const head = vi.fn<ReaderDeps["head"]>();
    for (const number of numbers) head.mockResolvedValueOnce({ ...HEAD, number });
    return { node, head, reader: readerOver(node, { head }) };
  }

  test("below the block asked for, twice: refused, and nothing is read at it", async () => {
    vi.useFakeTimers();
    const { node, head, reader } = readerOnHeads(76n, 76n, 77n);
    const failed = failureOf(reader.read(BODY, 77n));
    await vi.advanceTimersByTimeAsync(999);
    expect(head).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await failed).message).toContain("behind");
    expect(head).toHaveBeenCalledTimes(2);
    expect(node.calls).toEqual([]);
  });

  test("below it once: asked for again after one second, and read there", async () => {
    vi.useFakeTimers();
    const { node, head, reader } = readerOnHeads(76n, 78n);
    const read = reader.read(BODY, 77n);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await read).blockNumber).toBe(78n);
    expect(head).toHaveBeenCalledTimes(2);
    expect(blocksAsked(node)).toEqual(new Set(["0x4e"]));
  });

  test("at the block asked for: read at once", async () => {
    const { head, reader } = readerOnHeads(77n);
    expect((await reader.read(BODY, 77n)).blockNumber).toBe(77n);
    expect(head).toHaveBeenCalledTimes(1);
  });
});

/** A text with its fingerprint, as the store holds it: in one part unless told otherwise. */
function textOf(words: string, parts = 1n): [Hex, { parts: bigint; bytes: Hex }] {
  const bytes = stringToHex(words);
  return [keccak256(bytes), { parts, bytes }];
}
const bytesOf = (words: string) => new TextEncoder().encode(words);
/** `count` texts of `parts` parts, each of `length` bytes. */
const manyTexts = (count: number, parts: bigint, length: number) =>
  new Map(Array.from({ length: count }, (_, i) => textOf(`text ${i}`.padEnd(length, "."), parts)));

describe("texts", () => {
  const at = HEAD.number;
  const statusesOf = (read: ReadonlyMap<Hex, { status: string }>) =>
    [...read.values()].map(({ status }) => status);

  test("read twice, asked for once; a text named twice too", async () => {
    const [fingerprint, text] = textOf("the words of a grant");
    const node = nodeOver(emptyRecord({ texts: new Map([[fingerprint, text]]) }));
    const reader = readerOver(node);
    const read = new Map([
      [fingerprint, { status: "read", bytes: bytesOf("the words of a grant") }],
    ]);
    expect(await reader.texts([fingerprint, fingerprint], at)).toEqual(read);
    expect(viewsAsked(node)).toEqual([["record.partsOf"], ["record.textOf"]]);
    expect(await reader.texts([fingerprint], at)).toEqual(read);
    expect(node.requests).toHaveLength(2);
  });

  test("what a caller does to the bytes it was given changes no later answer", async () => {
    const [fingerprint, text] = textOf("the words of a grant");
    const reader = readerOver(nodeOver(emptyRecord({ texts: new Map([[fingerprint, text]]) })));
    for (let i = 0; i < 3; i++) {
      const read = (await reader.texts([fingerprint], at)).get(fingerprint);
      if (read?.status !== "read") throw new Error("not read");
      expect(read.bytes).toEqual(bytesOf("the words of a grant"));
      read.bytes.fill(0);
    }
  });

  test.each([1n, 2n])(
    "bytes that are not the text's, in %d part(s): it throws, and they are not kept",
    async (parts) => {
      const [fingerprint, text] = textOf("the words of a grant", parts);
      const texts = new Map<Hex, { parts: bigint; bytes: Hex }>();
      const reader = readerOver(nodeOver(emptyRecord({ texts })));
      // The last is above the length that is shown: it must not be remembered as such.
      for (const words of [FOREIGN_WORDS, "", FOREIGN_WORDS.padEnd(8_193)]) {
        texts.set(fingerprint, { parts, bytes: stringToHex(words) });
        const failed = await failureOf(reader.texts([fingerprint], at));
        expect(failed.message).toContain("fingerprint");
        expectOurWordsOnly(failed);
      }
      texts.set(fingerprint, text);
      expect((await reader.texts([fingerprint], at)).get(fingerprint)?.status).toBe("read");
    },
  );

  test("a text not published yet is asked about again", async () => {
    const [fingerprint, text] = textOf("published later");
    const texts = new Map<Hex, { parts: bigint; bytes: Hex }>();
    const reader = readerOver(nodeOver(emptyRecord({ texts })));
    expect(await reader.texts([fingerprint], at)).toEqual(
      new Map([[fingerprint, { status: "not_published" }]]),
    );
    texts.set(fingerprint, text);
    expect((await reader.texts([fingerprint], at)).get(fingerprint)?.status).toBe("read");
  });

  test("no text asked for: no request", async () => {
    const node = nodeOver(emptyRecord());
    expect(await readerOver(node).texts([], at)).toEqual(new Map());
    expect(node.requests).toHaveLength(0);
  });

  test("501 texts: all are answered, 16 to a request, and the last 500 are kept", async () => {
    const texts = manyTexts(501, 1n, 10);
    const fingerprints = [...texts.keys()];
    const node = nodeOver(emptyRecord({ texts }));
    const reader = readerOver(node);
    expect(statusesOf(await reader.texts(fingerprints, at))).toEqual(Array(501).fill("read"));
    const batches = viewsAsked(node).filter(([view]) => view === "record.textOf");
    expect(Math.max(...batches.map((views) => views.length))).toBe(16);

    const before = node.requests.length;
    await reader.texts(fingerprints.slice(1), at);
    expect(node.requests).toHaveLength(before);
    await reader.texts(fingerprints.slice(0, 1), at);
    expect(node.requests).toHaveLength(before + 2);
  });

  describe("of several parts", () => {
    test("read word for word, alone in its request, and asked for once", async () => {
      const words = "the details of a company ".repeat(36);
      const cut = textOf(words, 2n);
      const node = nodeOver(emptyRecord({ texts: new Map([textOf("a"), cut, textOf("b")]) }));
      const reader = readerOver(node);
      const asked = [textOf("a")[0], cut[0], textOf("b")[0]];
      for (let i = 0; i < 2; i++)
        expect((await reader.texts(asked, at)).get(cut[0])).toEqual({
          status: "read",
          bytes: bytesOf(words),
        });
      expect(viewsAsked(node)).toEqual([
        ["record.partsOf", "record.partsOf", "record.partsOf"],
        ["record.textOf", "record.textOf"],
        ["record.textOf"],
      ]);
    });

    test("8,192 bytes are shown; 8,193 are not, and are asked for once", async () => {
      const [shown, long] = [textOf("s".repeat(8_192), 3n), textOf("l".repeat(8_193), 3n)];
      const node = nodeOver(emptyRecord({ texts: new Map([shown, long]) }));
      const reader = readerOver(node);
      for (let i = 0; i < 2; i++)
        expect(await reader.texts([long[0], shown[0]], at)).toEqual(
          new Map<Hex, unknown>([
            [long[0], { status: "not_shown", parts: 3 }],
            [shown[0], { status: "read", bytes: bytesOf("s".repeat(8_192)) }],
          ]),
        );
      expect(node.requests).toHaveLength(3);
    });

    test("25 of them: 20 in one call, in the order given, 4 at once; the next call the other 5", async () => {
      const texts = manyTexts(25, 2n, 900);
      // Not the order of the store.
      const asked = [...texts.keys()].reverse();
      const node = nodeOver(emptyRecord({ texts }));
      const { transport, peak } = countingInFlight(node);
      const reader = readerOver(node, { transport });
      const first = await reader.texts(asked, at);
      for (const [i, fingerprint] of asked.entries())
        expect(first.get(fingerprint)).toEqual(
          i < 20
            ? { status: "read", bytes: expect.any(Uint8Array) }
            : { status: "not_shown", parts: 2 },
        );
      expect(peak()).toBe(4);
      expect(node.requests).toHaveLength(1 + 20);
      expect(statusesOf(await reader.texts(asked, at))).toEqual(Array(25).fill("read"));
      expect(node.requests).toHaveLength(1 + 20 + 1 + 5);
    });

    test("one that fails: it throws, and what was read before it is not read again", async () => {
      const [good, bad] = [textOf("good", 2n), textOf("bad", 2n)];
      const texts = new Map([good, [bad[0], { parts: 2n, bytes: "0x11" as Hex }]]);
      const node = nodeOver(emptyRecord({ texts }));
      const reader = readerOver(node);
      await expect(reader.texts([good[0], bad[0]], at)).rejects.toThrow("fingerprint");
      const before = node.requests.length;
      expect((await reader.texts([good[0]], at)).get(good[0])?.status).toBe("read");
      expect(node.requests).toHaveLength(before);
    });

    test("501 long ones: the last 500 are remembered", async () => {
      const texts = manyTexts(501, 2n, 8_193);
      const fingerprints = [...texts.keys()];
      const node = nodeOver(emptyRecord({ texts }));
      const reader = readerOver(node);
      for (let i = 0; i < fingerprints.length; i += 20)
        await reader.texts(fingerprints.slice(i, i + 20), at);

      const before = node.requests.length;
      expect(statusesOf(await reader.texts(fingerprints.slice(1), at))).toEqual(
        Array(500).fill("not_shown"),
      );
      expect(node.requests).toHaveLength(before);
      await reader.texts(fingerprints.slice(0, 1), at);
      expect(node.requests).toHaveLength(before + 2);
    });
  });
});
