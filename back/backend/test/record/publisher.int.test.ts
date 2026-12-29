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
  keccak256,
} from "viem";
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, test } from "vitest";
import { treasuryRecordAbi } from "../../src/abis/generated";
import { ArcAdapter } from "../../src/adapters/arc/arcAdapter";
import { anvilChain } from "../../src/chains";
import { gatewayOf } from "../../src/record/contracts";
import {
  type PublishKnown,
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

let anvil: AnvilHandle | undefined;
let pub: PublicClient;
let node: TestClient;
let record: Address;
let arc: ArcAdapter;
let chain: PublisherChain;

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  const transport = http(anvil.rpcUrl);
  const walletOf = (account: PrivateKeyAccount) =>
    createWalletClient({ account, chain: anvilChain, transport });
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

/** One pass of the real thing. `hashes` gets each transaction, `stopAfter` ends the time once that
 *  many parts are mined. */
function pass(
  text: Uint8Array,
  store: FakeProgressStore,
  hashes: Hash[] = [],
  stopAfter = Number.POSITIVE_INFINITY,
): Promise<PublishOutcome> {
  const until = Date.now() + 60_000;
  return publishText(chain, text, {
    known: store.known,
    beforeSend: store.beforeSend,
    onSent: (send: NonNullable<PublishKnown["lastSend"]>) => {
      hashes.push(send.hash);
      store.onSent(send);
    },
    onProgress: store.onProgress,
    until,
    now: () => ((store.at?.staged ?? 0) >= stopAfter ? until : Date.now()),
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
    expect(tx.maxFeePerGas).toBe(100_000_000_000n);
    expect(tx.maxPriorityFeePerGas).toBe(5_000_000_000n);
    expect(tx.gas).toBeLessThanOrEqual(16_777_216n);
    gas.push(receipt.gasUsed);
  }
  return gas;
}

test("83,500 bytes, stopped at part 5 and resumed: the same bytes, 12 transactions", async () => {
  const store = new FakeProgressStore();
  const hashes: Hash[] = [];
  const nonceBefore = await arc.platformNonce();

  const at = { attempt: 1, staged: 5, of: 12 };
  expect(await pass(CHARTER, store, hashes, 5)).toEqual({ status: "pending", why: "time", at });
  expect(await read.textOf(keccak256(CHARTER))).toBe("0x");

  const fingerprint = keccak256(CHARTER);
  expect(await pass(CHARTER, store, hashes)).toEqual({ status: "published", fingerprint, sent: 7 });
  expect(await read.textOf(fingerprint)).toBe(bytesToHex(CHARTER));
  expect(await read.partsOf(fingerprint)).toBe(11n);
  expect(hashes).toHaveLength(12);
  expect(await arc.platformNonce()).toBe(nonceBefore + 12);

  const gas = await paid(hashes);
  const total = gas.reduce((sum, used) => sum + used, 0n);
  console.log(
    `gas of the Charter's 12 sends: ${gas.join(", ")}; ${total} in all, ${gas.at(-1)} of it the seal`,
  );

  // Asked again, by a caller that knows nothing: published, and nothing is sent.
  expect(await pass(CHARTER, new FakeProgressStore())).toEqual({
    status: "published",
    fingerprint,
    sent: 0,
  });
  expect(await arc.platformNonce()).toBe(nonceBefore + 12);
}, 120_000);

test("a text of one part: one transaction", async () => {
  const text = textOfLength(3_715);
  const hashes: Hash[] = [];
  expect(await pass(text, new FakeProgressStore(), hashes)).toMatchObject({
    status: "published",
    sent: 1,
  });
  expect(await read.textOf(keccak256(text))).toBe(bytesToHex(text));
  expect(await read.partsOf(keccak256(text))).toBe(1n);
  console.log(`gas of a publish of ${text.length} bytes: ${(await paid(hashes)).join(", ")}`);
});

test("part 1 twice in the first draft: the second draft is published", async () => {
  const text = textOfLength(8_200);
  const first = draftIdOf(keccak256(text), 1);
  const [part] = partsOfText(text);
  const gas = 7_000_000n;
  const fees = { maxFeePerGas: 100_000_000_000n, maxPriorityFeePerGas: 5_000_000_000n };
  for (let i = 0; i < 2; i++)
    await chain.send({ fn: "stagePart", args: [first, bytesToHex(part!)] }, gas, fees);
  await expect.poll(() => chain.hasUnminedSends()).toBe(false);

  const store = new FakeProgressStore();
  expect(await pass(text, store)).toMatchObject({ status: "published", sent: 3 });
  expect(store.at).toEqual({ attempt: 2, staged: 2, of: 3 });
  expect(await read.textOf(keccak256(text))).toBe(bytesToHex(text));
});

test("what the chain says of a draft, a call it would refuse, and a send not mined yet", async () => {
  const draft = draftIdOf(keccak256("0x0123"), 1);
  expect(await chain.stagedFingerprint(draft)).toBeNull();
  expect(await chain.estimate({ fn: "publishStaged", args: [draft] })).toBeNull();
  expect(await chain.estimate({ fn: "publish", args: ["0x"] })).toBeNull();

  expect(await chain.hasUnminedSends()).toBe(false);
  await node.setAutomine(false);
  try {
    const call = { fn: "stagePart", args: [draft, "0x0123"] } as const;
    const gas = await chain.estimate(call);
    const fees = { maxFeePerGas: 100_000_000_000n, maxPriorityFeePerGas: 5_000_000_000n };
    const hash = await chain.send(call, gas!, fees);
    expect(await chain.hasUnminedSends()).toBe(true);
    expect(await chain.outcome(hash)).toBe("absent");
    await node.mine({ blocks: 1 });
    expect(await chain.hasUnminedSends()).toBe(false);
    expect(await chain.outcome(hash)).toBe("success");
    expect(await chain.stagedFingerprint(draft)).toBe(keccak256("0x0123"));
  } finally {
    await node.setAutomine(true);
  }
});
