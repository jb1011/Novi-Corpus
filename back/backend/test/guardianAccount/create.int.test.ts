/**
 * A GUARDIAN ACCOUNT CREATED AND READ ON A LOCAL CHAIN, through the real contracts: the seven
 * pieces hold the code Arc testnet runs (`test/helpers/safeStack.ts`), at the same addresses.
 *
 * The owner and the kit are addresses only: neither signs anything in a creation. The sender is one
 * of anvil's published test wallets, and the node signs for it.
 */
import {
  http,
  type Address,
  type Hex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  parseEventLogs,
  zeroAddress,
} from "viem";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  GuardianAccountChain,
  assertAccountContracts,
} from "../../src/adapters/arc/guardianAccountChain";
import { anvilChain } from "../../src/chains";
import {
  type AccountAddresses,
  createAccountCall,
  differencesFromPlan,
  guardianAccountInitializer,
  newSaltNonce,
  predictGuardianAccount,
  proxyFactoryAbi,
} from "../../src/guardianAccount/safeAccount";
import { safeAbi } from "../../src/legalBody/safePot";
import { type AnvilHandle, startAnvil } from "../helpers/anvil";
import { installSafeStack } from "../helpers/safeStack";

const PORT = 8561;
const OWNER = "0x30a1B9Bbc114E4A94AE7963aA303663A4d6c4389" as const;
const KIT = "0x616c5874f7BDaF12adDAC27413b12f6c2Fc25Bb8" as const;
/** What the creation used on Arc testnet: the figure the local one is logged beside. */
const ARC_TESTNET_GAS = 421_847n;

const transport = http(`http://127.0.0.1:${PORT}`);
const pub = createPublicClient({ chain: anvilChain, transport });
const wallet = createWalletClient({ chain: anvilChain, transport });
const node = createTestClient({ chain: anvilChain, mode: "anvil", transport });

let anvil: AnvilHandle;
let table: AccountAddresses;
let chain: GuardianAccountChain;
let sender: Address;

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  table = await installSafeStack(node);
  chain = new GuardianAccountChain({
    publicClient: pub,
    addresses: table,
    chainId: anvilChain.id,
  });
  const [first] = await wallet.getAddresses();
  if (first === undefined) throw new Error("the node has no wallet of its own");
  sender = first;
}, 30_000);
afterAll(() => anvil?.stop());

/** Sends a creation and answers its receipt and the account the factory's event names. */
async function create(call: { to: Address; data: Hex }) {
  const hash = await wallet.sendTransaction({ account: sender, ...call });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  const events = parseEventLogs({
    abi: proxyFactoryAbi,
    logs: receipt.logs,
    eventName: "ProxyCreation",
  });
  expect(events).toHaveLength(1);
  return { receipt, event: events[0]?.args };
}

describe("the guardian account on a local chain", () => {
  test("the seven pieces pass the start-up check", async () => {
    await expect(assertAccountContracts(pub, table)).resolves.toBeUndefined();
  });

  test("the account is created at its predicted address, reads as planned, and cannot be created twice", async () => {
    const plan = { owner: OWNER, kit: KIT };
    const initializer = guardianAccountInitializer(table, plan);
    const salt = newSaltNonce();
    const predicted = predictGuardianAccount(table, initializer, salt);
    const call = createAccountCall(table, initializer, salt);

    const before = await chain.read(predicted);
    expect(before.codeHash).toBeNull();
    expect(differencesFromPlan(table, plan, before)).toEqual(["no_code"]);

    const { receipt, event } = await create(call);
    expect(receipt.status).toBe("success");
    expect(event).toEqual({ proxy: predicted, singleton: table.safeSingleton });
    console.log(
      `[guardian account] creation gas: ${receipt.gasUsed} here, ${ARC_TESTNET_GAS} on Arc testnet`,
    );

    const reading = await chain.read(predicted);
    expect(differencesFromPlan(table, plan, reading)).toEqual([]);
    expect(reading).toMatchObject({
      chainId: anvilChain.id,
      block: receipt.blockNumber,
      account: predicted,
      nonce: 0n,
    });

    // The same call again: the address is taken, so the factory reverts and nothing changes.
    await expect(pub.call({ account: sender, ...call })).rejects.toThrow(/revert/i);
    const again = await wallet.sendTransaction({ account: sender, ...call, gas: 1_000_000n });
    const refused = await pub.waitForTransactionReceipt({ hash: again });
    expect(refused.status).toBe("reverted");
    const after = await chain.read(predicted);
    expect(after).toEqual({ ...reading, block: refused.blockNumber });
    // The block asked for is the block read, though the chain has moved on: the account as it was
    // created, and no account before.
    expect(await chain.read(predicted, receipt.blockNumber)).toEqual(reading);
    const earlier = await chain.read(predicted, receipt.blockNumber - 1n);
    expect(earlier.codeHash).toBeNull();
  });

  test("a Safe of the same owner without the add-on reads as what it lacks", async () => {
    const bare = encodeFunctionData({
      abi: safeAbi,
      functionName: "setup",
      args: [[OWNER], 1n, zeroAddress, "0x", table.fallbackHandler, zeroAddress, 0n, zeroAddress],
    });
    const { event } = await create(createAccountCall(table, bare, 1n));
    const reading = await chain.read(getAddress(event?.proxy ?? zeroAddress));
    expect(reading).toMatchObject({ owners: [OWNER], modules: [], modulesComplete: true });
    expect(differencesFromPlan(table, { owner: OWNER, kit: KIT }, reading)).toEqual([
      "modules",
      "kits",
      "kit_threshold",
    ]);
  });
});
