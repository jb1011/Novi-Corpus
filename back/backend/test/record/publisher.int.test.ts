/**
 * TEXTS PUBLISHED ON THE REAL CONTRACT, on a local anvil: `publishText` runs on the very chain
 * object production runs on, against the Treasury Record of the frozen build. The gas of each send
 * is logged.
 */
import {
  http,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type TestClient,
  bytesToHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  keccak256,
} from "viem";
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { treasuryRecordAbi } from "../../src/abis/generated";
import { ArcAdapter } from "../../src/adapters/arc/arcAdapter";
import { anvilChain } from "../../src/chains";
import { gatewayOf } from "../../src/record/contracts";
import {
  type PublishOutcome,
  type PublisherChain,
  draftIdOf,
  partsOfText,
  publishText,
  publisherChainOf,
} from "../../src/record/publisher";
import { type AnvilHandle, startAnvil } from "../helpers/anvil";
import { FakeProgressStore, textOfLength } from "../helpers/fakePublisherChain";
import { deployLegalBodyStack } from "../helpers/legalBodyStack";
import { deployRecordStack } from "../helpers/recordStack";

/** This file's own port. */
const PORT = 8562;

/** anvil's published test keys (accounts #0 to #3): never real wallets. */
const executor = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const admin = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const deployer = privateKeyToAccount(
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
);
const owner = privateKeyToAccount(
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
);

/** The length of the Charter once filled in. */
const CHARTER = textOfLength(83_500);
/** What every send of a text offers to pay. */
const FEES = { maxFeePerGas: 100_000_000_000n, maxPriorityFeePerGas: 5_000_000_000n };

let anvil: AnvilHandle | undefined;
let pub: PublicClient;
let node: TestClient;
let record: Address;
let arc: ArcAdapter;
let chain: PublisherChain;

const walletOf = (account: PrivateKeyAccount) =>
  createWalletClient({ account, chain: anvilChain, transport: http(anvil!.rpcUrl) });

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  const transport = http(anvil.rpcUrl);
  pub = createPublicClient({ chain: anvilChain, transport });
  node = createTestClient({ mode: "anvil", chain: anvilChain, transport });
  const stack = await deployLegalBodyStack({
    deployer: walletOf(deployer),
    admin: walletOf(admin),
    pub,
    executor: executor.address,
  });
  const contracts = await deployRecordStack({
    wallet: walletOf(deployer),
    pub,
    factory: stack.factory,
    usdc: "0x3600000000000000000000000000000000000000",
    gateway: gatewayOf(5042002)!,
    owner: owner.address,
  });
  record = contracts.treasuryRecord;
  arc = new ArcAdapter({
    publicClient: pub,
    managerWallet: walletOf(executor),
    chainId: anvilChain.id,
    identityRegistry: stack.registry,
    recordCallTarget: record,
  });
  chain = publisherChainOf({ arc, client: pub, treasuryRecord: record });
}, 60_000);

afterAll(() => anvil?.stop());

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One pass of the real thing. `stopAt`: its time is up once the draft holds that many parts. */
function pass(
  text: Uint8Array,
  store: FakeProgressStore,
  stopAt = Number.POSITIVE_INFINITY,
): Promise<PublishOutcome> {
  const until = Date.now() + 60_000;
  return publishText(chain, text, {
    beforeSend: store.beforeSend,
    onProgress: store.onProgress,
    until,
    now: () => ((store.told.at(-1)?.staged ?? 0) >= stopAt ? until : Date.now()),
    sleep,
  });
}

const read = {
  textOf: (fingerprint: Hex) =>
    pub.readContract({
      address: record,
      abi: treasuryRecordAbi,
      functionName: "textOf",
      args: [fingerprint],
    }),
  partsOf: (fingerprint: Hex) =>
    pub.readContract({
      address: record,
      abi: treasuryRecordAbi,
      functionName: "partsOf",
      args: [fingerprint],
    }),
};

/** The gas each transaction used, in order, and what it offered to pay. */
async function paid(hashes: readonly Hash[]) {
  const gas: bigint[] = [];
  for (const hash of hashes) {
    const [receipt, tx] = await Promise.all([
      pub.getTransactionReceipt({ hash }),
      pub.getTransaction({ hash }),
    ]);
    expect(receipt.status).toBe("success");
    expect(tx.to?.toLowerCase()).toBe(record.toLowerCase());
    expect(tx).toMatchObject(FEES);
    expect(tx.gas).toBeLessThanOrEqual(16_777_216n);
    gas.push(receipt.gasUsed);
  }
  return gas;
}

test("83,500 bytes, stopped at part 5 and resumed: the same bytes, 12 transactions", async () => {
  const [store, resumed] = [new FakeProgressStore(), new FakeProgressStore()];
  const nonceBefore = await arc.platformNonce();

  const at = { attempt: 1, staged: 5, of: 12 };
  expect(await pass(CHARTER, store, 5)).toEqual({ status: "pending", why: "time", at });
  const fingerprint = keccak256(CHARTER);
  expect(await read.textOf(fingerprint)).toBe("0x");

  // By a caller that knows nothing of the first pass.
  expect(await pass(CHARTER, resumed)).toEqual({ status: "published", fingerprint, sent: 7 });
  expect(resumed.told[0]).toEqual(at);
  expect(await read.textOf(fingerprint)).toBe(bytesToHex(CHARTER));
  expect(await read.partsOf(fingerprint)).toBe(11n);
  const hashes = [...store.hashes, ...resumed.hashes];
  expect(hashes).toHaveLength(12);
  expect(await arc.platformNonce()).toBe(nonceBefore + 12);

  const gas = await paid(hashes);
  const total = gas.reduce((sum, used) => sum + used, 0n);
  console.log(
    `gas of the Charter's 12 sends: ${gas.join(", ")}; ${total} in all, ${gas.at(-1)} of it the seal`,
  );

  // Asked again: published, and nothing is sent.
  expect(await pass(CHARTER, resumed)).toEqual({ status: "published", fingerprint, sent: 0 });
  expect(await arc.platformNonce()).toBe(nonceBefore + 12);
}, 120_000);

test("a text of one part: one transaction", async () => {
  const text = textOfLength(3_715);
  const store = new FakeProgressStore();
  expect(await pass(text, store)).toMatchObject({ status: "published", sent: 1 });
  expect(await read.textOf(keccak256(text))).toBe(bytesToHex(text));
  expect(await read.partsOf(keccak256(text))).toBe(1n);
  console.log(`gas of a publish of ${text.length} bytes: ${(await paid(store.hashes)).join(", ")}`);
});

test("90,112 bytes: the seal's estimate at the block of its state is enough, one block before it is not", async () => {
  const text = textOfLength(90_112);
  const fingerprint = keccak256(text);
  const draft = draftIdOf(fingerprint, 1);
  const store = new FakeProgressStore(11);
  expect(await pass(text, store)).toMatchObject({ why: "sends", at: { staged: 11, of: 12 } });

  // The block of the last part, and the one before it, where the draft was a part shorter.
  const { block, staged } = await chain.stateOf(fingerprint, draft);
  expect(staged).toBe(fingerprint);
  const seal = { fn: "publishStaged", args: [draft] } as const;
  const [before, limit] = [
    await chain.estimate(seal, block - 1n),
    await chain.estimate(seal, block),
  ];

  store.limit = 12;
  expect(await pass(text, store)).toMatchObject({ status: "published", sent: 1 });
  expect(await read.textOf(fingerprint)).toBe(bytesToHex(text));
  const [used] = await paid(store.hashes.slice(-1));
  expect((await pub.getTransaction({ hash: store.hashes.at(-1)! })).gas).toBe(limit);
  expect(used).toBeLessThanOrEqual(limit!);
  expect(used).toBeGreaterThan(before!);
  console.log(
    `gas of the seal of ${text.length} bytes: ${used}; its limit ${limit}, one block before ${before}`,
  );
}, 120_000);

test("part 1 twice in the first draft: the second draft is published", async () => {
  const text = textOfLength(8_200);
  const first = draftIdOf(keccak256(text), 1);
  const call = { fn: "stagePart", args: [first, bytesToHex(partsOfText(text)[0]!)] } as const;
  for (let i = 0; i < 2; i++) {
    const nonce = await arc.platformNonce();
    const leaves = () => true;
    const send = await chain.send(call, { nonce, gas: 7_000_000n, ...FEES, leaves });
    if (send.status !== "sent") throw new Error(send.status);
    await expect.poll(() => chain.outcome(send.hash)).toBe("success");
  }

  const store = new FakeProgressStore();
  expect(await pass(text, store)).toMatchObject({ status: "published", sent: 3 });
  expect(store.told.at(-1)).toEqual({ attempt: 2, staged: 2, of: 3 });
  expect(await read.textOf(keccak256(text))).toBe(bytesToHex(text));
});

test("the state is that of its block, and a nonce is used once", async () => {
  const text = keccak256("0x0123");
  const draft = draftIdOf(text, 1);
  const call = { fn: "stagePart", args: [draft, "0x0123"] } as const;
  const old = await chain.stateOf(text, draft);
  expect(old).toMatchObject({ published: false, staged: null });
  // What the contract would refuse has no estimate.
  expect(await chain.estimate({ fn: "publishStaged", args: [draft] }, old.block)).toBeNull();
  expect(await chain.estimate({ fn: "publish", args: ["0x"] }, old.block)).toBeNull();
  const gas = (await chain.estimate(call, old.block))!;

  const leaves = vi.fn(() => true);
  const send = (nonce: number) => chain.send(call, { nonce, gas, ...FEES, leaves });
  await node.setAutomine(false);
  try {
    const first = await send(old.nonce);
    if (first.status !== "sent") throw new Error(first.status);
    // Sent and not mined: the state has not moved, and the key's next nonce has.
    expect(await chain.outcome(first.hash)).toBe("absent");
    expect(await chain.stateOf(text, draft)).toEqual(old);
    expect(await send(old.nonce)).toEqual({ status: "moved" });

    await node.mine({ blocks: 1 });
    expect(await chain.outcome(first.hash)).toBe("success");
    expect(await chain.stateOf(text, draft)).toEqual({
      block: old.block + 1n,
      published: false,
      nonce: old.nonce + 1,
      staged: text,
    });
    // Asked at the old block, the chain still answers as it was; at one to come, it does not.
    expect(await chain.estimate({ fn: "publishStaged", args: [draft] }, old.block)).toBeNull();
    await expect(chain.estimate(call, old.block + 9n)).rejects.toThrow();
  } finally {
    await node.setAutomine(true);
  }

  // The used nonce again: nothing is signed here, and the node refuses what another server signs.
  expect(await send(old.nonce)).toEqual({ status: "moved" });
  expect(leaves).toHaveBeenCalledOnce();
  await expect(
    walletOf(executor).sendTransaction({
      to: record,
      data: encodeFunctionData({ abi: treasuryRecordAbi, functionName: call.fn, args: call.args }),
      gas,
      nonce: old.nonce,
      ...FEES,
    }),
  ).rejects.toThrow(/nonce/i);
  expect(await chain.stateOf(text, draft)).toMatchObject({ nonce: old.nonce + 1, staged: text });
});
