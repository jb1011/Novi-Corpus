/**
 * THE CHAIN AND THE PLATFORM'S KEY IN MEMORY, for the creation of guardian accounts: a chain of
 * numbered blocks where an account appears at the block it was created in, and a relay that signs,
 * sends and answers for its nonces and receipts. Each answers what a node would at the block it is
 * asked about, so a question at another block than the one named gives another answer. Every call is
 * noted in order (`asked`), with whether the platform's send lock was held.
 */
import { type Address, type Hex, keccak256, toHex, zeroAddress } from "viem";
import type { PreparedDirectCall } from "../../src/adapters/arc/directCall";
import type { GuardianAccountChainPort } from "../../src/adapters/arc/guardianAccountChain";
import { senderLockHeld } from "../../src/adapters/arc/senderLock";
import type { AccountRelay } from "../../src/founder/accountCreation";
import {
  type AccountAddresses,
  type GuardianAccountReading,
  accountAddresses,
} from "../../src/guardianAccount/safeAccount";
import { SAFE_PROXY_RUNTIME_CODE_HASH } from "../../src/legalBody/safePot";
import type { GuardianAccountRow } from "../../src/persistence/guardianAccountRepository";

export const RELAY = "0x00000000000000000000000000000000000Fee01" as Address;
/** What a creation is estimated at, and the fee per gas a prepared one carries, unless changed. */
export const ESTIMATE = 420_000n;
export const FEE_PER_GAS = 50_000_000_000n;

export function fakeAccountNode(chainId: number) {
  const table = accountAddresses(chainId) as AccountAddresses;
  const node = {
    block: 1_000n,
    /** How many transactions of the relay are mined, by the block that mined them. */
    mined: [{ block: 0n, count: 5 }],
    estimate: ESTIMATE,
    feePerGas: FEE_PER_GAS as bigint | undefined,
  };
  const accounts = new Map<string, { from: bigint; reading: Partial<GuardianAccountReading> }>();
  const receipts = new Map<Hex, "success" | "reverted">();
  const asked: { call: string; locked: boolean }[] = [];
  /** Each address read as an account, and each block a nonce or a code was asked at. */
  const reads: { call: string; address?: Address; block?: bigint }[] = [];
  const sent: Hex[] = [];
  const prepared: PreparedDirectCall[] = [];
  const signed: { rawTx: Hex; nonce: number; gas: bigint; to: Address; data: Hex }[] = [];
  /** What a test puts in place of an answer: it runs first, and a throw is the answer. */
  const before: Partial<Record<keyof AccountRelay | "read" | "codeHash", () => unknown>> = {};
  const note = async (call: Exclude<keyof typeof before, "platformAddress">) => {
    asked.push({ call, locked: senderLockHeld(RELAY) });
    await before[call]?.();
  };

  const codeAt = (address: Address, block: bigint) => {
    const account = accounts.get(address.toLowerCase());
    return account !== undefined && account.from <= block ? account : undefined;
  };
  const chain: GuardianAccountChainPort = {
    read: async (account, blockNumber) => {
      const block = blockNumber ?? node.block;
      reads.push({ call: "read", address: account, block });
      await note("read");
      return {
        chainId,
        block,
        account,
        codeHash: null,
        masterCopy: null,
        owners: [],
        threshold: 0n,
        modules: [],
        modulesComplete: false,
        guard: zeroAddress,
        fallbackHandler: zeroAddress,
        nonce: 0n,
        kits: [],
        kitThreshold: 0n,
        ...codeAt(account, block)?.reading,
      };
    },
    codeHash: async (address, blockNumber) => {
      const block = blockNumber ?? node.block;
      reads.push({ call: "codeHash", address, ...(blockNumber === undefined ? {} : { block }) });
      await note("codeHash");
      return codeAt(address, block)?.reading.codeHash ?? null;
    },
  };
  const relay: AccountRelay = {
    platformAddress: RELAY,
    estimateDirectCall: async () => {
      await note("estimateDirectCall");
      return node.estimate;
    },
    prepareDirectCall: async (call, gas) => {
      await note("prepareDirectCall");
      const { to, data } = call;
      const request = { to, data, gas, maxFeePerGas: node.feePerGas, chainId, type: "eip1559" };
      const made: PreparedDirectCall = { call, gas, request: request as never };
      prepared.push(made);
      return made;
    },
    signDirectCall: async ({ call, gas }) => {
      if (!senderLockHeld(RELAY)) throw new Error("signed outside the send lock");
      await note("signDirectCall");
      const nonce = (node.mined.at(-1)?.count ?? 0) as number;
      const rawTx = toHex(`bytes ${signed.length} ${Math.random()}`);
      signed.push({ rawTx, nonce, gas, to: call.to, data: call.data });
      return { rawTx, txHash: keccak256(rawTx), nonce };
    },
    sendRawDirectCall: async (rawTx) => {
      sent.push(rawTx);
      await note("sendRawDirectCall");
      return keccak256(rawTx);
    },
    platformNonce: async (blockNumber) => {
      reads.push({
        call: "platformNonce",
        ...(blockNumber === undefined ? {} : { block: blockNumber }),
      });
      await note("platformNonce");
      const at = blockNumber ?? node.block;
      return node.mined.filter((m) => m.block <= at).at(-1)?.count ?? 0;
    },
    receiptOutcome: async (txHash) => {
      await note("receiptOutcome");
      return receipts.get(txHash) ?? "absent";
    },
  };

  /** The next block, in which `mine` of the relay's transactions are mined. */
  function nextBlock(mine = 0): bigint {
    node.block += 1n;
    if (mine > 0)
      node.mined.push({ block: node.block, count: (node.mined.at(-1)?.count ?? 0) + mine });
    return node.block;
  }

  /** The account of `row` appears on chain in a new block, as planned but for `change`. */
  function create(
    row: Pick<GuardianAccountRow, "address" | "owner" | "kitAddress">,
    change: Partial<GuardianAccountReading> = {},
  ): bigint {
    const from = nextBlock();
    accounts.set(row.address.toLowerCase(), {
      from,
      reading: {
        codeHash: SAFE_PROXY_RUNTIME_CODE_HASH,
        masterCopy: table.safeSingleton,
        owners: [row.owner],
        threshold: 1n,
        modules: [table.recoveryModule],
        modulesComplete: true,
        fallbackHandler: table.fallbackHandler,
        kits: [row.kitAddress],
        kitThreshold: 1n,
        ...change,
      },
    });
    return from;
  }

  return {
    chain,
    relay,
    table,
    node,
    asked,
    calls: () => asked.map((a) => a.call),
    reads,
    sent,
    prepared,
    signed,
    receipts,
    before,
    nextBlock,
    create,
  };
}
export type FakeAccountNode = ReturnType<typeof fakeAccountNode>;
