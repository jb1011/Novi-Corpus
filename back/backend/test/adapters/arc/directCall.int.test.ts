/**
 * THE DIRECT CALL ON A LOCAL CHAIN: the platform creates guardian accounts through the real Safe
 * proxy factory (`test/helpers/safeStack.ts` places the code Arc testnet runs), from a local key,
 * as production signs. The owners and the kits are addresses only: neither signs in a creation.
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
import { ArcAdapter, type DirectCall } from "../../../src/adapters/arc/arcAdapter";
import { DirectCallRevertedError } from "../../../src/adapters/arc/directCall";
import { withSenderLock } from "../../../src/adapters/arc/senderLock";
import { anvilChain } from "../../../src/chains";
import {
  type AccountAddresses,
  createAccountCall,
  guardianAccountInitializer,
  newSaltNonce,
  predictGuardianAccount,
  proxyFactoryAbi,
} from "../../../src/guardianAccount/safeAccount";
import { safeAbi } from "../../../src/legalBody/safePot";
import { type AnvilHandle, startAnvil } from "../../helpers/anvil";
import { LOCAL_TEST_ACCOUNT, failureOf } from "../../helpers/fakeRpcNode";
import { installSafeStack } from "../../helpers/safeStack";

const PORT = 8562;
const OWNER = "0x30a1B9Bbc114E4A94AE7963aA303663A4d6c4389" as const;
const KIT = "0x616c5874f7BDaF12adDAC27413b12f6c2Fc25Bb8" as const;
const PLATFORM = LOCAL_TEST_ACCOUNT;

const transport = http(`http://127.0.0.1:${PORT}`);
const pub = createPublicClient({ chain: anvilChain, transport });
const node = createTestClient({ chain: anvilChain, mode: "anvil", transport });

let anvil: AnvilHandle;
let table: AccountAddresses;
let adapter: ArcAdapter;

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  table = await installSafeStack(node);
  adapter = new ArcAdapter({
    publicClient: pub,
    managerWallet: createWalletClient({ account: PLATFORM, chain: anvilChain, transport }),
    chainId: anvilChain.id,
    identityRegistry: "0x0000000000000000000000000000000000000002",
    directCallTargets: [table.proxyFactory],
  });
}, 30_000);
afterAll(() => anvil?.stop());

/** A creation with a salt of its own, and the address it will create the account at. */
function creation(): { call: DirectCall; account: Address } {
  const initializer = guardianAccountInitializer(table, { owner: OWNER, kit: KIT });
  const salt = newSaltNonce();
  return {
    call: { ...createAccountCall(table, initializer, salt), label: "create_account" },
    account: predictGuardianAccount(table, initializer, salt),
  };
}

/** The whole path once: simulate and prepare with no lock, then sign and send inside it. */
async function send(call: DirectCall) {
  const gas = ((await adapter.estimateDirectCall(call)) * 12n) / 10n;
  const prepared = await adapter.prepareDirectCall(call, gas);
  return withSenderLock(PLATFORM.address, async () => {
    const signed = await adapter.signDirectCall(prepared);
    await adapter.sendRawDirectCall(signed.rawTx);
    return { ...signed, gas };
  });
}

/** The account the factory's event names, in a creation that was mined. */
async function createdIn(txHash: Hex): Promise<Address | undefined> {
  const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
  expect(receipt.status).toBe("success");
  const [event] = parseEventLogs({
    abi: proxyFactoryAbi,
    logs: receipt.logs,
    eventName: "ProxyCreation",
  });
  return event?.args.proxy;
}

const counts = async () => ({
  mined: await adapter.platformNonce(),
  pending: await adapter.platformPendingNonce(),
});

describe("the direct call on a local chain", () => {
  test("a call to the proxy factory is mined as it was prepared", async () => {
    const { call, account } = creation();
    const sent = await send(call);
    expect(await createdIn(sent.txHash)).toBe(account);

    const tx = await pub.getTransaction({ hash: sent.txHash });
    expect(getAddress(tx.from)).toBe(PLATFORM.address);
    expect(getAddress(tx.to ?? zeroAddress)).toBe(table.proxyFactory);
    expect(tx).toMatchObject({ input: call.data, value: 0n, gas: sent.gas, nonce: sent.nonce });
  });

  test("two calls at once take consecutive nonces, and both are mined", async () => {
    const before = await adapter.platformNonce();
    const [first, second] = [creation(), creation()];
    const sent = await Promise.all([send(first.call), send(second.call)]);
    expect(sent.map((s) => s.nonce).sort((a, b) => a - b)).toEqual([before, before + 1]);
    expect(await createdIn(sent[0].txHash)).toBe(first.account);
    expect(await createdIn(sent[1].txHash)).toBe(second.account);
  });

  test("a call that reverts in the estimate sends nothing", async () => {
    const { call } = creation();
    await createdIn((await send(call)).txHash);
    const before = await counts();

    // The same creation again: its address is taken, and the factory says so.
    const taken = await failureOf(send(call));
    expect(taken).toBeInstanceOf(DirectCallRevertedError);
    expect(taken).toMatchObject({ label: "create_account", reason: "Create2 call failed" });

    // A setup the new account refuses, two signatures asked of one owner: the factory then
    // reverts with no data at all.
    const setup = encodeFunctionData({
      abi: safeAbi,
      functionName: "setup",
      args: [[OWNER], 2n, zeroAddress, "0x", table.fallbackHandler, zeroAddress, 0n, zeroAddress],
    });
    const refused = await failureOf(
      send({ ...createAccountCall(table, setup, newSaltNonce()), label: "create_account" }),
    );
    expect(refused).toBeInstanceOf(DirectCallRevertedError);
    expect(refused).toMatchObject({ reason: "no reason given" });

    expect(await counts()).toEqual(before);
  });
});
