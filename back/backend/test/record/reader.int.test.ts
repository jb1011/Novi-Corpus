/**
 * THE RECORD READ FROM THE REAL CONTRACTS, on a local anvil: a Guardian Wallet records grants, a
 * treasury, a key and its company's line on the frozen build, and the reader says what they hold.
 *
 * Every read is made twice, through Multicall3 and with single reads, and both must agree. One
 * chain for the whole file; each test has a legal body of its own.
 */
import {
  http,
  type Address,
  type Hex,
  type PublicClient,
  type TestClient,
  bytesToHex,
  concat,
  createPublicClient,
  createTestClient,
  createWalletClient,
  custom,
  encodeFunctionData,
  keccak256,
  parseEventLogs,
  zeroAddress,
} from "viem";
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  agentReceiverFactoryAbi,
  companyRecordAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
  mockIdentityRegistryAbi,
  treasuryRecordAbi,
} from "../../src/abis/generated";
import { anvilChain } from "../../src/chains";
import { type RecordContracts, gatewayOf } from "../../src/record/contracts";
import { type GrantRead, type RecordRead, RecordReader } from "../../src/record/reader";
import { type AnvilHandle, startAnvil } from "../helpers/anvil";
import { textOfLength } from "../helpers/fakePublisherChain";
import { deployContract } from "../helpers/legalBodyStack";
import { MULTICALL3_ADDRESS, installMulticall3 } from "../helpers/multicall3";
import { deployRecordStack } from "../helpers/recordStack";

/** This file's own port. */
const PORT = 8563;

/** anvil's published test keys (accounts #0 to #6): never real wallets. */
const novi = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const identityOwner = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const guardian = privateKeyToAccount(
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
);
/** A guardian whose company's line one test writes. */
const companyGuardian = privateKeyToAccount(
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
);
const treasury = privateKeyToAccount(
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
);
/** The two wallets of the test that changes a guardian. */
const formerGuardian = privateKeyToAccount(
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
);
const newGuardian = privateKeyToAccount(
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
);

/** The delay every legal body here is created with: 48 hours, the shortest. */
const DELAY = 172_800n;
/** The texts the grants and the company's line name. */
const [TEXT_A, TEXT_B, DETAILS_1, DETAILS_2] = ["words A", "words B", "details 1", "details 2"].map(
  (words) => new TextEncoder().encode(words),
) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
const [A, B] = [keccak256(TEXT_A), keccak256(TEXT_B)];

let anvil: AnvilHandle | undefined;
let pub: PublicClient;
let node: TestClient;
let factory: Address;
let implementation: Address;
let registry: Address;
let contracts: RecordContracts;

const walletOf = (account: PrivateKeyAccount) =>
  createWalletClient({ account, chain: anvilChain, transport: http(anvil!.rpcUrl) });

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  const transport = http(anvil.rpcUrl);
  pub = createPublicClient({ chain: anvilChain, transport, pollingInterval: 20 });
  node = createTestClient({ mode: "anvil", chain: anvilChain, transport });
  await installMulticall3(node);
  const wallet = walletOf(novi);
  registry = await deployContract(wallet, pub, "MockIdentityRegistry");
  implementation = await deployContract(wallet, pub, "LegalBody");
  // Owned by a key, so a test creates a legal body, and takes one back, with one call.
  factory = await deployContract(wallet, pub, "LegalBodyFactory", [
    implementation,
    registry,
    novi.address,
  ]);
  contracts = await deployRecordStack({
    wallet,
    pub,
    factory,
    usdc: "0x3600000000000000000000000000000000000000",
    gateway: gatewayOf(5042002)!,
    owner: novi.address,
  });
  for (const text of [TEXT_A, TEXT_B, DETAILS_1, DETAILS_2]) await publish(text);
}, 60_000);

afterAll(() => anvil?.stop());

/** One call, mined. A revert throws. Returns its receipt and its block's time. */
async function send(account: PrivateKeyAccount, to: Address, data: Hex) {
  const hash = await walletOf(account).sendTransaction({ to, data, gas: 16_000_000n });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
  const { timestamp } = await pub.getBlock({ blockNumber: receipt.blockNumber });
  return { receipt, time: Number(timestamp) };
}

const now = async () => Number((await pub.getBlock()).timestamp);
/** Mine an empty block whose time is `time`. */
async function mineAt(time: number): Promise<void> {
  await node.setNextBlockTimestamp({ timestamp: BigInt(time) });
  await node.mine({ blocks: 1 });
}

const publish = (text: Uint8Array) =>
  send(
    novi,
    contracts.treasuryRecord,
    encodeFunctionData({
      abi: treasuryRecordAbi,
      functionName: "publish",
      args: [bytesToHex(text)],
    }),
  );

/** A text published as these parts. */
async function publishInParts(...parts: readonly Uint8Array[]): Promise<void> {
  const draft = keccak256(concat(parts.map((part) => keccak256(part))));
  const onRecord = (data: Hex) => send(novi, contracts.treasuryRecord, data);
  for (const part of parts)
    await onRecord(
      encodeFunctionData({
        abi: treasuryRecordAbi,
        functionName: "stagePart",
        args: [draft, bytesToHex(part)],
      }),
    );
  await onRecord(
    encodeFunctionData({ abi: treasuryRecordAbi, functionName: "publishStaged", args: [draft] }),
  );
}

/** A legal body of the factory, whose guardian is `who`. */
async function newLegalBody(who: PrivateKeyAccount = guardian): Promise<Address> {
  const { receipt: registered } = await send(
    identityOwner,
    registry,
    encodeFunctionData({
      abi: mockIdentityRegistryAbi,
      functionName: "register",
      args: ["ipfs://record-reader-int"],
    }),
  );
  const [minted] = parseEventLogs({
    abi: mockIdentityRegistryAbi,
    eventName: "Transfer",
    logs: registered.logs,
  });
  const issuedAt = BigInt(await now());
  const link = {
    agentId: minted!.args.tokenId,
    guardian: who.address,
    amendmentDelay: DELAY,
    operatingAgreementHash: keccak256("0x0a"),
    deadline: issuedAt + 3_600n,
  };
  const adoption = {
    statement: "Words of adoption, written for a test.",
    agentKey: treasury.address,
    version: 1n,
    issuedAt,
  };
  const reads = { address: factory, abi: legalBodyFactoryAbi } as const;
  const linkDigest = await pub.readContract({
    ...reads,
    functionName: "linkDigest",
    args: [
      link.agentId,
      link.guardian,
      link.amendmentDelay,
      link.operatingAgreementHash,
      link.deadline,
    ],
  });
  const adoptionDigest = await pub.readContract({
    ...reads,
    functionName: "adoptionDigest",
    args: [link, adoption.statement, adoption.agentKey, 1n, implementation, issuedAt],
  });
  const { receipt } = await send(
    novi,
    factory,
    encodeFunctionData({
      abi: legalBodyFactoryAbi,
      functionName: "createLegalBody",
      args: [
        link,
        await identityOwner.sign({ hash: linkDigest }),
        { ...adoption, signature: await who.sign({ hash: adoptionDigest }) },
      ],
    }),
  );
  const [created] = parseEventLogs({
    abi: legalBodyFactoryAbi,
    eventName: "LegalBodyCreated",
    logs: receipt.logs,
  });
  return created!.args.legalBody;
}

/** The guardian's own call on the Treasury Record. Returns its block's time. */
async function setGrant(
  body: Address,
  number: number,
  text: Hex,
  from: number,
  until: number,
  who = guardian,
): Promise<number> {
  const { time } = await send(
    who,
    contracts.treasuryRecord,
    encodeFunctionData({
      abi: treasuryRecordAbi,
      functionName: "setGrant",
      args: [
        body,
        BigInt(number),
        text,
        BigInt(from),
        BigInt(until),
        "Words of approval, written for a test.",
        BigInt(await now()) + 7_200n,
        "0x",
      ],
    }),
  );
  return time;
}
async function removeGrant(body: Address, number: number): Promise<number> {
  const { time } = await send(
    guardian,
    contracts.treasuryRecord,
    encodeFunctionData({
      abi: treasuryRecordAbi,
      functionName: "removeGrant",
      args: [body, BigInt(number), BigInt(await now()) + 7_200n, "0x"],
    }),
  );
  return time;
}
/** The guardian names the treasury, or the agent's key. */
const name = async (
  functionName: "setTreasury" | "setAgentKey",
  body: Address,
  address: Address,
  who = guardian,
): Promise<unknown> =>
  send(
    who,
    contracts.treasuryRecord,
    encodeFunctionData({
      abi: treasuryRecordAbi,
      functionName,
      args: [body, address, BigInt(await now()) + 7_200n, "0x"],
    }),
  );

type ReaderDeps = ConstructorParameters<typeof RecordReader>[0];
const readerWith = (deps: Partial<ReaderDeps> = {}) =>
  new RecordReader({
    client: pub,
    head: () => pub.getBlock(),
    contracts,
    legalBodyFactory: factory,
    multicall3: MULTICALL3_ADDRESS,
    ...deps,
  });

/** The record of `body` at the block `head`, the latest unless given, read in both ways. */
async function read(body: Address, head?: { number: bigint; timestamp: bigint }) {
  const at = head ?? (await pub.getBlock());
  const both = [MULTICALL3_ADDRESS, undefined].map((multicall3) =>
    readerWith({ head: async () => at, multicall3 }).read(body),
  );
  const [batched, single] = (await Promise.all(both)) as [RecordRead, RecordRead];
  expect(single).toEqual(batched);
  expect(batched.blockNumber).toBe(at.number);
  expect(batched.blockTime).toBe(Number(at.timestamp));
  return batched;
}

/** What a grant's state is, without its texts. */
const stateOf = ({ inForce, reason, current, waiting }: GrantRead) => ({
  inForce,
  reason,
  current,
  waiting,
});

describe("a legal body with nothing recorded", () => {
  test("no grant, no key, no treasury, no line", async () => {
    const body = await newLegalBody();
    expect(await read(body)).toEqual({
      blockNumber: expect.any(BigInt),
      blockTime: expect.any(Number),
      guardian: guardian.address,
      bodyStatus: "active",
      agentKey: null,
      namedTreasury: null,
      treasury: null,
      receiver: { address: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/), created: false },
      company: {
        address: guardian.address,
        details: null,
        guardianConfirmedAt: null,
        confirmedUntil: null,
        confirmed: false,
      },
      grantsTotal: 0,
      grants: [],
    });
  });

  test("an address the factory did not create: it throws", async () => {
    // A key, and the legal body's own code with no record of it in the factory.
    for (const address of [treasury.address, implementation])
      for (const multicall3 of [MULTICALL3_ADDRESS, undefined])
        await expect(readerWith({ multicall3 }).read(address)).rejects.toThrow("no guardian");
  });
});

test("a treasury named and not accepted, then accepted; the agent's key", async () => {
  const body = await newLegalBody();
  await name("setTreasury", body, treasury.address);
  await name("setAgentKey", body, identityOwner.address);
  expect(await read(body)).toMatchObject({
    agentKey: identityOwner.address,
    namedTreasury: treasury.address,
    treasury: null,
  });
  await send(
    treasury,
    contracts.treasuryRecord,
    encodeFunctionData({ abi: treasuryRecordAbi, functionName: "acceptLegalBody", args: [body] }),
  );
  expect(await read(body)).toMatchObject({
    namedTreasury: treasury.address,
    treasury: treasury.address,
  });
  await name("setTreasury", body, zeroAddress);
  expect(await read(body)).toMatchObject({ namedTreasury: null, treasury: null });
});

test("the receiving address is the same before and after its creation", async () => {
  const body = await newLegalBody();
  const { receiver } = await read(body);
  expect(receiver.created).toBe(false);
  const { receipt } = await send(
    guardian,
    contracts.receiverFactory,
    encodeFunctionData({ abi: agentReceiverFactoryAbi, functionName: "create", args: [body] }),
  );
  const [created] = parseEventLogs({
    abi: agentReceiverFactoryAbi,
    eventName: "ReceiverCreated",
    logs: receipt.logs,
  });
  expect(created!.args.receiver).toBe(receiver.address);
  expect((await read(body)).receiver).toEqual({ address: receiver.address, created: true });
});

describe("grants", () => {
  test("in force, waiting, ended, paused, removed, and removed with a text waiting", async () => {
    const body = await newLegalBody();
    const t = await now();
    const [soon, later, far] = [t + 1_000, t + 5_000, t + 100_000];
    const inForceFrom = await setGrant(body, 0, A, 0, far);
    await setGrant(body, 1, B, later, far);
    const endedFrom = await setGrant(body, 2, A, 0, soon);
    const pausedFrom = await setGrant(body, 3, A, 0, far);
    const pausedAt = await setGrant(body, 3, A, 0, 0);
    const removedFrom = await setGrant(body, 4, A, 0, far);
    const removedAt = await removeGrant(body, 4);
    const lastFrom = await setGrant(body, 5, A, 0, far);
    await setGrant(body, 5, B, later, far);
    const lastRemovedAt = await removeGrant(body, 5);
    await mineAt(soon + 1);

    const approvedBy = guardian.address;
    const ids = await Promise.all(
      [0, 1, 2, 3, 4, 5].map((number) =>
        pub.readContract({
          address: contracts.treasuryRecord,
          abi: treasuryRecordAbi,
          functionName: "grantId",
          args: [body, BigInt(number)],
        }),
      ),
    );
    const { grantsTotal, grants } = await read(body);
    expect(grantsTotal).toBe(6);
    expect(grants).toEqual([
      {
        id: ids[5],
        number: 5,
        removedAt: lastRemovedAt,
        inForce: false,
        reason: "removed",
        // Its list as the contract keeps it: the text at 1 waits, and will never apply.
        current: 0,
        waiting: 1,
        versionsTotal: 2,
        versions: [
          { index: 1, text: B, from: later, until: far, approvedBy },
          { index: 0, text: A, from: lastFrom, until: far, approvedBy },
        ],
      },
      {
        id: ids[4],
        number: 4,
        removedAt,
        inForce: false,
        reason: "removed",
        current: 0,
        waiting: null,
        versionsTotal: 1,
        versions: [{ index: 0, text: A, from: removedFrom, until: far, approvedBy }],
      },
      {
        id: ids[3],
        number: 3,
        removedAt: null,
        inForce: false,
        reason: "ended",
        current: 1,
        waiting: null,
        versionsTotal: 2,
        versions: [
          { index: 1, text: A, from: pausedAt, until: pausedAt - 1, approvedBy },
          { index: 0, text: A, from: pausedFrom, until: far, approvedBy },
        ],
      },
      {
        id: ids[2],
        number: 2,
        removedAt: null,
        inForce: false,
        reason: "ended",
        current: 0,
        waiting: null,
        versionsTotal: 1,
        versions: [{ index: 0, text: A, from: endedFrom, until: soon, approvedBy }],
      },
      {
        id: ids[1],
        number: 1,
        removedAt: null,
        inForce: false,
        reason: "not_started",
        current: null,
        waiting: 0,
        versionsTotal: 1,
        versions: [{ index: 0, text: B, from: later, until: far, approvedBy }],
      },
      {
        id: ids[0],
        number: 0,
        removedAt: null,
        inForce: true,
        reason: null,
        current: 0,
        waiting: null,
        versionsTotal: 1,
        versions: [{ index: 0, text: A, from: inForceFrom, until: far, approvedBy }],
      },
    ]);

    // Past the date of the text that waited on the removed grant: the contract names it as the
    // last one started, though the grant was removed before.
    await mineAt(later);
    const [removed] = (await read(body)).grants;
    expect(stateOf(removed!)).toEqual({
      inForce: false,
      reason: "removed",
      current: 1,
      waiting: null,
    });
    expect(removed!.versions[0]!.from).toBeGreaterThan(removed!.removedAt!);
  });

  test("each state changes at its own second, with no transaction", async () => {
    const body = await newLegalBody();
    const t = (await now()) + 1_000;
    // Until t+40. From t+10. One text, then another from t+20. Until t+25, then another from t+30.
    await setGrant(body, 0, A, 0, t + 40);
    await setGrant(body, 1, A, t + 10, t + 1_000);
    await setGrant(body, 2, A, 0, t + 1_000);
    await setGrant(body, 2, B, t + 20, t + 1_000);
    await setGrant(body, 3, A, 0, t + 25);
    await setGrant(body, 3, B, t + 30, t + 1_000);

    /** The state of grant `number` in a block of that time. */
    const stateAt = async (number: number, time: number) => {
      await mineAt(time);
      const { blockTime, grants } = await read(body);
      expect(blockTime).toBe(time);
      return stateOf(grants.find((grant) => grant.number === number)!);
    };
    const yes = { inForce: true, reason: null };
    const no = (reason: string) => ({ inForce: false, reason });
    expect(await stateAt(1, t + 9)).toEqual({ ...no("not_started"), current: null, waiting: 0 });
    expect(await stateAt(1, t + 10)).toEqual({ ...yes, current: 0, waiting: null });
    expect(await stateAt(2, t + 19)).toEqual({ ...yes, current: 0, waiting: 1 });
    expect(await stateAt(2, t + 20)).toEqual({ ...yes, current: 1, waiting: null });
    expect(await stateAt(3, t + 25)).toEqual({ ...yes, current: 0, waiting: 1 });
    expect(await stateAt(3, t + 26)).toEqual({ ...no("ended"), current: 0, waiting: 1 });
    expect(await stateAt(3, t + 30)).toEqual({ ...yes, current: 1, waiting: null });
    expect(await stateAt(0, t + 40)).toEqual({ ...yes, current: 0, waiting: null });
    expect(await stateAt(0, t + 41)).toEqual({ ...no("ended"), current: 0, waiting: null });
  });

  test("paused, then resumed: in force again, with every text in the list", async () => {
    const body = await newLegalBody();
    const far = (await now()) + 100_000;
    await setGrant(body, 0, A, 0, far);
    await setGrant(body, 0, A, 0, 0);
    expect(stateOf((await read(body)).grants[0]!)).toMatchObject({ inForce: false, current: 1 });
    await setGrant(body, 0, B, 0, far);
    const [grant] = (await read(body)).grants;
    expect(stateOf(grant!)).toEqual({ inForce: true, reason: null, current: 2, waiting: null });
    expect(grant!.versions.map(({ index, text }) => [index, text])).toEqual([
      [2, B],
      [1, A],
      [0, A],
    ]);
  });

  test("23 grants: the newest 20, and 12 texts of one: the newest 10", async () => {
    const body = await newLegalBody();
    const far = (await now()) + 100_000;
    for (let number = 0; number < 23; number++) await setGrant(body, number, A, 0, far);
    // Text `index` ends `index` seconds after `far`. The last one waits.
    for (let index = 1; index < 11; index++) await setGrant(body, 22, B, 0, far + index);
    await setGrant(body, 22, B, far, far + 11);

    const { grantsTotal, grants } = await read(body);
    expect(grantsTotal).toBe(23);
    expect(grants.map(({ number }) => number)).toEqual(
      Array.from({ length: 20 }, (_, i) => 22 - i),
    );
    const [newest, ...others] = grants;
    expect(newest).toMatchObject({ versionsTotal: 12, current: 10, waiting: 11, inForce: true });
    expect(newest!.versions.map(({ index, until }) => [index, until - far])).toEqual(
      Array.from({ length: 10 }, (_, i) => [11 - i, 11 - i]),
    );
    for (const grant of others)
      expect(grant).toMatchObject({ versionsTotal: 1, versions: [{ index: 0, until: far }] });
  });
});

test("one read is of one block: a removal made after it is not seen, and all else is of its time", async () => {
  const body = await newLegalBody();
  await setGrant(body, 0, A, 0, (await now()) + 100_000);
  const before = await pub.getBlock();
  await removeGrant(body, 0);
  await setGrant(body, 1, B, 0, (await now()) + 100_000);
  await name("setAgentKey", body, identityOwner.address);
  await name("setTreasury", body, treasury.address);

  const then = await read(body, before);
  expect(then).toMatchObject({ agentKey: null, namedTreasury: null, grantsTotal: 1 });
  expect(then.grants).toHaveLength(1);
  expect(then.grants[0]).toMatchObject({ inForce: true, removedAt: null });

  const today = await read(body);
  expect(today).toMatchObject({ agentKey: identityOwner.address, grantsTotal: 2 });
  expect(today.grants[1]).toMatchObject({ number: 0, inForce: false, reason: "removed" });

  const ahead = { number: today.blockNumber + 5n, timestamp: before.timestamp };
  for (const multicall3 of [MULTICALL3_ADDRESS, undefined])
    await expect(readerWith({ head: async () => ahead, multicall3 }).read(body)).rejects.toThrow();
});

describe("the company's line", () => {
  const onLine = (who: PrivateKeyAccount, data: Hex) => send(who, contracts.companyRecord, data);
  const setCompany = (details: Hex, who = companyGuardian) =>
    onLine(
      who,
      encodeFunctionData({ abi: companyRecordAbi, functionName: "setCompany", args: [details] }),
    );
  /** Novi Corpus confirms `details` on `company`'s line until `until`. */
  const confirm = (company: Address, details: Hex, until: number) =>
    onLine(
      novi,
      encodeFunctionData({
        abi: companyRecordAbi,
        functionName: "setConfirmation",
        args: [company, details, BigInt(until)],
      }),
    );
  const [first, second] = [keccak256(DETAILS_1), keccak256(DETAILS_2)];

  test("its details, its own confirmation, and Novi Corpus's until its date", async () => {
    const [body, other] = [
      await newLegalBody(companyGuardian),
      await newLegalBody(companyGuardian),
    ];
    const companyOf = async (legalBody: Address) => (await read(legalBody)).company;
    const address = companyGuardian.address;

    await setCompany(first);
    const written = {
      address,
      details: first,
      guardianConfirmedAt: null,
      confirmedUntil: null,
      confirmed: false,
    };
    expect(await companyOf(body)).toEqual(written);

    const { time } = await onLine(
      companyGuardian,
      encodeFunctionData({ abi: companyRecordAbi, functionName: "confirmCompany" }),
    );
    expect(await companyOf(body)).toEqual({ ...written, guardianConfirmedAt: time });

    const until = time + 1_000;
    await confirm(address, first, until);
    const confirmed = {
      ...written,
      guardianConfirmedAt: time,
      confirmedUntil: until,
      confirmed: true,
    };
    expect(await companyOf(body)).toEqual(confirmed);

    // Other details on the line: the confirmation is not of them, and its date stays.
    await setCompany(second);
    expect(await companyOf(body)).toEqual({ ...confirmed, details: second, confirmed: false });
    await setCompany(first);
    expect(await companyOf(body)).toEqual(confirmed);

    // A legal body the factory's owner took back: the confirmation does not count for it.
    await send(
      novi,
      factory,
      encodeFunctionData({
        abi: legalBodyFactoryAbi,
        functionName: "disavowLegalBody",
        args: [other, "Taken back by a test."],
      }),
    );
    expect(await companyOf(other)).toEqual({ ...confirmed, confirmed: false });
    expect(await companyOf(body)).toEqual(confirmed);

    await mineAt(until);
    expect(await companyOf(body)).toEqual(confirmed);
    await mineAt(until + 1);
    expect(await companyOf(body)).toEqual({ ...confirmed, confirmed: false });
  });

  test("a change of guardian: the record stays, and the line is the new guardian's", async () => {
    const [from, to] = [formerGuardian, newGuardian];
    const body = await newLegalBody(from);
    const far = (await now()) + 10_000_000;
    const grantedAt = await setGrant(body, 0, A, 0, far, from);
    await name("setAgentKey", body, identityOwner.address, from);
    await name("setTreasury", body, treasury.address, from);
    await send(
      treasury,
      contracts.treasuryRecord,
      encodeFunctionData({ abi: treasuryRecordAbi, functionName: "acceptLegalBody", args: [body] }),
    );
    await setCompany(first, from);
    await confirm(from.address, first, far);
    await setCompany(second, to);

    // The former guardian sends the change itself; the new one signs it.
    const statement = "Words of a change of guardian, written for a test.";
    const deadline = BigInt(await now()) + 7_200n;
    const digest = await pub.readContract({
      address: factory,
      abi: legalBodyFactoryAbi,
      functionName: "guardianChangeDigest",
      args: [statement, body, from.address, to.address, keccak256("0x0a"), 0n, deadline],
    });
    const { time } = await send(
      from,
      factory,
      encodeFunctionData({
        abi: legalBodyFactoryAbi,
        functionName: "scheduleGuardianChange",
        args: [body, to.address, statement, deadline, "0x", await to.sign({ hash: digest })],
      }),
    );
    await mineAt(time + 14 * 24 * 60 * 60);
    const before = await read(body);
    expect(before.guardian).toBe(from.address);
    expect(before.company).toMatchObject({
      address: from.address,
      details: first,
      confirmed: true,
    });

    await send(
      novi,
      factory,
      encodeFunctionData({
        abi: legalBodyFactoryAbi,
        functionName: "executeGuardianChange",
        args: [body],
      }),
    );
    const after = await read(body);
    expect(after).toEqual({
      ...before,
      blockNumber: before.blockNumber + 1n,
      blockTime: after.blockTime,
      guardian: to.address,
      company: {
        address: to.address,
        details: second,
        guardianConfirmedAt: null,
        confirmedUntil: null,
        confirmed: false,
      },
    });
    expect(after).toMatchObject({
      agentKey: identityOwner.address,
      treasury: treasury.address,
      grants: [
        {
          inForce: true,
          versions: [{ index: 0, text: A, from: grantedAt, until: far, approvedBy: from.address }],
        },
      ],
    });
  });
});

describe("texts", () => {
  /** The reader with a client that keeps every request it makes. */
  function recorded(multicall3?: Address) {
    const requests: string[] = [];
    const client = createPublicClient({
      chain: anvilChain,
      transport: custom({
        request: (request) => {
          requests.push(JSON.stringify(request));
          return pub.request(request);
        },
      }),
    });
    return { requests, reader: readerWith({ client, multicall3 }) };
  }

  const headNumber = () => pub.getBlockNumber({ cacheTime: 0 });

  test("read however they were cut, up to 8,192 bytes; longer ones are asked for once", async () => {
    const [short, longest, long] = [900, 8_192, 8_193].map(textOfLength) as [
      Uint8Array,
      Uint8Array,
      Uint8Array,
    ];
    await publishInParts(short.subarray(0, 1), short.subarray(1));
    await publishInParts(longest.subarray(0, 5_000), longest.subarray(5_000));
    await publishInParts(long.subarray(0, 8_192), long.subarray(8_192));
    // Bytes that are no text in any encoding: read as they are.
    const noText = Uint8Array.from([0xff, 0xfe, 0x00, 0xc3]);
    await publish(noText);
    // Published again in one part by its owner: the first copy stays.
    await publish(short);

    const nowhere = keccak256("0xee");
    for (const multicall3 of [MULTICALL3_ADDRESS, undefined]) {
      const { requests, reader } = recorded(multicall3);
      const expected = new Map<Hex, unknown>([
        [keccak256(long), { status: "not_shown", reason: "too_long", parts: 2 }],
        [keccak256(short), { status: "read", bytes: short }],
        [keccak256(longest), { status: "read", bytes: longest }],
        [A, { status: "read", bytes: TEXT_A }],
        [keccak256(noText), { status: "read", bytes: noText }],
      ]);
      const asked = [...expected.keys()];
      const at = await headNumber();
      expect(await reader.texts([...asked, nowhere], at)).toEqual(
        new Map([...expected, [nowhere, { status: "not_published" }]]),
      );
      const before = requests.length;
      expect(await reader.texts(asked, at)).toEqual(expected);
      expect(requests).toHaveLength(before);
    }
  });

  test("the longest text the contract holds: not shown, and the others are read", async () => {
    const text = textOfLength(131_072);
    await publishInParts(
      ...Array.from({ length: 16 }, (_, i) => text.subarray(i * 8_192, (i + 1) * 8_192)),
    );
    const { requests, reader } = recorded(MULTICALL3_ADDRESS);
    for (let i = 0; i < 2; i++)
      expect(await reader.texts([keccak256(text), A], await headNumber())).toEqual(
        new Map<Hex, unknown>([
          [keccak256(text), { status: "not_shown", reason: "too_long", parts: 16 }],
          [A, { status: "read", bytes: TEXT_A }],
        ]),
      );
    expect(requests).toHaveLength(3);
  });

  test("25 texts of two parts: 20 in one call, the other 5 in the next", async () => {
    const texts = Array.from({ length: 25 }, (_, i) => Uint8Array.from([i, 1, 2, 3]));
    for (const text of texts) await publishInParts(text.subarray(0, 2), text.subarray(2));
    const reader = readerWith();
    const at = await headNumber();
    const asked = texts.map((text) => keccak256(text));
    const read = texts.map((text) => [keccak256(text), { status: "read", bytes: text }] as const);
    const later = { status: "not_shown", reason: "later", parts: 2 } as const;
    const left = asked.slice(20).map((text) => [text, later] as const);
    expect(await reader.texts(asked, at)).toEqual(
      new Map<Hex, unknown>([...read.slice(0, 20), ...left]),
    );
    expect(await reader.texts(asked, at)).toEqual(new Map<Hex, unknown>(read));
  });

  test("at a block before it was published: not published", async () => {
    const text = textOfLength(33);
    const before = await headNumber();
    await publish(text);
    const reader = readerWith();
    expect(await reader.texts([keccak256(text)], before)).toEqual(
      new Map([[keccak256(text), { status: "not_published" }]]),
    );
    expect((await reader.texts([keccak256(text)], before + 1n)).size).toBe(1);
  });

  test("40 texts of the longest part: all read, each request within one transaction's gas", async () => {
    const texts = Array.from({ length: 40 }, (_, i) => {
      const text = textOfLength(8_192);
      // Not 0: the longest text of the test above, published in two parts, starts with it.
      text[0] = i + 1;
      return text;
    });
    for (const text of texts) await publish(text);
    const { requests, reader } = recorded(MULTICALL3_ADDRESS);
    const read = await reader.texts(
      texts.map((text) => keccak256(text)),
      await headNumber(),
    );
    expect(read).toEqual(
      new Map(texts.map((text) => [keccak256(text), { status: "read", bytes: text }])),
    );
    const gas = await Promise.all(
      requests.map((request) => {
        const [{ to, data }] = JSON.parse(request).params as [{ to: Address; data: Hex }];
        return pub.estimateGas({ to, data, account: novi.address });
      }),
    );
    for (const used of gas) expect(used).toBeLessThan(16_777_216n);
  });
});

test("the legal body's own status: winding down, then dissolved", async () => {
  const body = await newLegalBody();
  const call = (functionName: "initiateDissolution" | "finalizeDissolution") =>
    send(guardian, body, encodeFunctionData({ abi: legalBodyAbi, functionName }));
  await setGrant(body, 0, A, 0, (await now()) + 1_000_000);
  const { time } = await call("initiateDissolution");
  expect((await read(body)).bodyStatus).toBe("winding_down");
  await mineAt(time + Number(DELAY));
  await call("finalizeDissolution");
  const { bodyStatus, grants } = await read(body);
  expect(bodyStatus).toBe("dissolved");
  // The Treasury Record's answer on a grant alone does not look at the status.
  expect(grants[0]).toMatchObject({ inForce: true });
});
