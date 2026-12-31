/**
 * THE DIRECT CALL: a call the platform sends to a contract itself, with data and no value. It is
 * simulated and prepared OUTSIDE the sender lock, then signed, recorded and sent INSIDE it, as a
 * relayed call is. These cases are about what it refuses: a signature is the one step that cannot
 * be taken back.
 *
 * Every case runs against two fake nodes behind viem's real `http` transport (`helpers/
 * nodeTransport`): one without `eth_fillTransaction`, where viem asks the single calls, and one
 * that fills a transaction the way Arc testnet does, nonce included.
 */
import {
  type Account,
  type Address,
  BaseError,
  type Hex,
  type TransactionSerialized,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  encodeErrorResult,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  zeroAddress,
} from "viem";
import { beforeEach, describe, expect, test } from "vitest";
import {
  ArcAdapter,
  type DirectCall,
  type PreparedDirectCall,
  type PreparedPlatformTx,
} from "../../../src/adapters/arc/arcAdapter";
import {
  DirectCallOutOfGasError,
  DirectCallRevertedError,
} from "../../../src/adapters/arc/directCall";
import type { LocalSendClient } from "../../../src/adapters/arc/localSend";
import {
  nextSenderNonce,
  resetSenderNonces,
  withSenderLock,
} from "../../../src/adapters/arc/senderLock";
import {
  FAKE_NODE_CHAIN,
  type FakeRpcNode,
  LOCAL_TEST_ACCOUNT,
  causeChain,
  failureOf,
  nodeRevert,
} from "../../helpers/fakeRpcNode";
import {
  NODE_GAS_ESTIMATE,
  type NodeTransportOptions,
  type PresetNode,
  fillLikeArc,
  fillUnavailable,
} from "../../helpers/nodeTransport";

// The nonce floors are process-wide, so each test starts from a fresh ledger (see senderLock.ts).
beforeEach(() => resetSenderNonces());

/** The one contract a direct call may go to here. Checksummed with capitals, so a lower-case
 *  spelling of it is a different string. */
const TARGET = "0x000000000000000000000000000000000000c0DE" as Address;
const CONTROLLER = "0x00000000000000000000000000000000000000C1" as Address;
const REGISTRY = "0x0000000000000000000000000000000000000002" as Address;
/** A contract nobody listed. */
const ELSEWHERE = "0x00000000000000000000000000000000000000dd" as Address;

/** The platform key: anvil's account #1, a local account, as production signs. */
const PLATFORM = LOCAL_TEST_ACCOUNT;
/** What the node reports as the platform's pending count. It does not move on its own. */
const PENDING = 7;
/** The gas limit the caller decided on, from an estimate plus whatever headroom it applies. */
const GAS = 300_000n;

const DATA: Hex = `0x1688f0b9${"ab".repeat(64)}`;
const CALL: DirectCall = { to: TARGET, data: DATA, label: "test_call" };

/**
 * The real `ArcAdapter` over `node`, allowed to call `TARGET` directly unless told otherwise.
 *
 * `preparedGas` puts a gas of its own into every prepared request, after viem's preparation: the
 * shape of any preparation step (a chain hook, a library change) that decides the gas itself.
 */
function adapterOver(
  node: FakeRpcNode,
  opts: {
    targets?: readonly Address[] | null;
    account?: Account | null;
    sendClient?: LocalSendClient;
    preparedGas?: bigint;
  } = {},
): ArcAdapter {
  const account = opts.account === null ? undefined : (opts.account ?? PLATFORM);
  const wallet = createWalletClient({ account, chain: FAKE_NODE_CHAIN, transport: node.transport });
  const { preparedGas } = opts;
  const managerWallet: WalletClient =
    preparedGas === undefined
      ? wallet
      : ({
          ...wallet,
          prepareTransactionRequest: async (args: never) => ({
            ...(await wallet.prepareTransactionRequest(args)),
            gas: preparedGas,
          }),
        } as unknown as WalletClient);
  return new ArcAdapter({
    publicClient: createPublicClient({ chain: FAKE_NODE_CHAIN, transport: node.transport }),
    managerWallet,
    sendClient: opts.sendClient,
    chainId: FAKE_NODE_CHAIN.id,
    identityRegistry: REGISTRY,
    controller: CONTROLLER,
    ...(opts.targets === null ? {} : { directCallTargets: opts.targets ?? [TARGET] }),
  });
}

const MODES: { name: string; make: (opts?: NodeTransportOptions) => PresetNode }[] = [
  { name: "a node without eth_fillTransaction", make: fillUnavailable },
  { name: "a node that fills like Arc", make: fillLikeArc },
];

describe.each(MODES)("direct call, $name", (mode) => {
  const node = () => mode.make({ lockKey: PLATFORM.address, pendingNonce: PENDING });

  test.each<{ what: string; call: DirectCall; targets?: readonly Address[] | null; why: RegExp }>([
    {
      what: "a target nobody listed",
      call: { ...CALL, to: ELSEWHERE },
      why: /test_call: .* is not a contract this server may call directly/,
    },
    {
      what: "any target, on a server with no list",
      call: CALL,
      targets: null,
      why: /is not a contract this server may call directly/,
    },
    {
      what: "any target, on a server with an empty list",
      call: CALL,
      targets: [],
      why: /is not a contract this server may call directly/,
    },
    {
      what: "the controller, listed or not",
      call: { ...CALL, to: CONTROLLER.toLowerCase() as Address },
      targets: [TARGET, CONTROLLER],
      why: /test_call: the controller is never called directly/,
    },
    {
      what: "the zero address, listed or not",
      call: { ...CALL, to: zeroAddress },
      targets: [TARGET, zeroAddress],
      why: /test_call: the target is the zero address/,
    },
    {
      what: "empty data",
      call: { ...CALL, data: "0x" },
      why: /test_call: the call has no data/,
    },
    {
      what: "data that is not whole bytes",
      call: { ...CALL, data: "0x1688f0b" },
      why: /test_call: the call's data is not whole bytes/,
    },
    {
      what: "data that is not hex",
      call: { ...CALL, data: "0x1688f0bz" },
      why: /test_call: the call's data is not whole bytes/,
    },
  ])("estimate and prepare refuse $what, before anything is read", async (c) => {
    const n = node();
    const adapter = adapterOver(n, { targets: c.targets });
    await expect(adapter.estimateDirectCall(c.call)).rejects.toThrow(c.why);
    await expect(adapter.prepareDirectCall(c.call, GAS)).rejects.toThrow(c.why);
    expect(n.requests).toEqual([]);
  });

  test("estimate, prepare and sign refuse without an account to send as", async () => {
    const n = node();
    const prepared = await adapterOver(n).prepareDirectCall(CALL, GAS);
    const asked = n.requests.length;
    const noAccount = adapterOver(n, { account: null });
    const why = /manager wallet has no account/;
    await expect(noAccount.estimateDirectCall(CALL)).rejects.toThrow(why);
    await expect(noAccount.prepareDirectCall(CALL, GAS)).rejects.toThrow(why);
    await expect(noAccount.signDirectCall(prepared)).rejects.toThrow(why);
    expect(n.requests.length).toBe(asked);
  });

  test("the estimate is one question: the exact bytes, from the platform's address, and no fee", async () => {
    const n = node();
    await expect(adapterOver(n).estimateDirectCall(CALL)).resolves.toBe(NODE_GAS_ESTIMATE);
    expect(n.calls).toEqual(["eth_estimateGas"]);
    // Nothing about money in the question, so the platform's balance cannot shape the answer.
    expect(n.requests[0]?.params).toEqual([{ from: PLATFORM.address, to: TARGET, data: DATA }]);
  });

  test("a target listed in another letter case is the same target", async () => {
    const n = node();
    const adapter = adapterOver(n, { targets: [TARGET.toLowerCase() as Address] });
    await expect(adapter.estimateDirectCall(CALL)).resolves.toBe(NODE_GAS_ESTIMATE);
  });

  test.each<{ what: string; data: Hex | undefined; reason: string }>([
    {
      what: "with a reason",
      data: encodeErrorResult({
        abi: parseAbi(["error Error(string)"]),
        args: ["Create2 call failed"],
      }),
      reason: "Create2 call failed",
    },
    {
      what: "with a panic",
      data: encodeErrorResult({ abi: parseAbi(["error Panic(uint256)"]), args: [17n] }),
      reason: "Panic(17)",
    },
    {
      what: "with an error of the contract's own",
      data: `0x1a2b3c4d${"ef".repeat(32)}`,
      reason: "error 0x1a2b3c4d",
    },
    {
      what: "with a long reason, with lines of its own",
      data: encodeErrorResult({
        abi: parseAbi(["error Error(string)"]),
        args: [`first\nsecond\u001b[31m\u2028\u202e${"x".repeat(500)}`],
      }),
      reason: `first second [31m  ${"x".repeat(100 - 19)}`,
    },
    { what: "with empty data", data: "0x", reason: "no reason given" },
    { what: "with no data at all", data: undefined, reason: "no reason given" },
  ])(
    "a revert $what is a DirectCallRevertedError, and never repeats the call's bytes",
    async (c) => {
      const n = mode.make({ preflight: nodeRevert(c.data) });
      const err = await failureOf(adapterOver(n).estimateDirectCall(CALL));
      expect(err).toBeInstanceOf(DirectCallRevertedError);
      expect(err).toMatchObject({ label: "test_call", reason: c.reason });
      expect((err as Error).message).toBe(`test_call reverted in simulation: ${c.reason}`);
      // viem's own error spells the call out in full, so it is not carried along.
      expect(causeChain(err)).toEqual(["DirectCallRevertedError"]);
      expect(n.calls).not.toContain("eth_sendRawTransaction");
    },
  );

  test("a timeout is rethrown untouched", async () => {
    const n = mode.make({ preflight: { hang: true }, timeoutMs: 50 });
    const err = await failureOf(adapterOver(n).estimateDirectCall(CALL));
    expect(err).toBeInstanceOf(BaseError);
    expect(causeChain(err)[0]).toBe("EstimateGasExecutionError");
    expect(causeChain(err)).toContain("TimeoutError");
  });

  test.each([
    { what: "code 3", code: 3 },
    { what: "code -32000", code: -32000 },
  ])(
    "a call that runs out of the node's own gas is a DirectCallOutOfGasError ($what)",
    async ({ code }) => {
      // viem raises this answer as `ExecutionRevertedError` too, and the contract said nothing. No
      // fee is in the estimate, so it is not the sender's balance that ran out either.
      const n = mode.make({
        preflight: { error: { code, message: "gas required exceeds allowance (50000000)" } },
      });
      const err = await failureOf(adapterOver(n).estimateDirectCall(CALL));
      expect(err).toBeInstanceOf(DirectCallOutOfGasError);
      expect(err).not.toBeInstanceOf(DirectCallRevertedError);
      expect(err).toMatchObject({ label: "test_call" });
      expect((err as Error).message).not.toContain(DATA.slice(2, 20));
      expect(causeChain(err)).toEqual(["DirectCallOutOfGasError"]);
    },
  );

  test("the platform's mined nonce is read at the block it is asked at, else at the latest", async () => {
    const n = node();
    const adapter = adapterOver(n);
    await adapter.platformNonce(77n);
    await adapter.platformNonce();
    expect(
      n.requests.filter((r) => r.method === "eth_getTransactionCount").map((r) => r.params),
    ).toEqual([
      [PLATFORM.address, "0x4d"],
      [PLATFORM.address, "latest"],
    ]);
  });

  test("prepareDirectCall keeps the given gas, picks no nonce, and holds no lock", async () => {
    const n = node();
    const prepared = await adapterOver(n).prepareDirectCall(CALL, GAS);
    expect(prepared.call).toBe(CALL);
    expect(prepared.gas).toBe(GAS);
    expect(prepared.request).toMatchObject({
      to: TARGET,
      data: DATA,
      gas: GAS,
      type: "eip1559",
      chainId: FAKE_NODE_CHAIN.id,
    });
    expect(typeof prepared.request.maxFeePerGas).toBe("bigint");

    expect(n.requests.length).toBeGreaterThan(0);
    expect(n.requests.filter((r) => r.locked)).toEqual([]);
    expect(n.calls).not.toContain("eth_estimateGas");
    expect(n.calls).not.toContain("eth_getTransactionCount");
  });

  test("the gas prepared and signed is the caller's, whatever the preparation filled in", async () => {
    const adapter = adapterOver(node(), { preparedGas: NODE_GAS_ESTIMATE });
    const prepared = await adapter.prepareDirectCall(CALL, GAS);
    expect(prepared.request.gas).toBe(GAS);
    const signed = await withSenderLock(PLATFORM.address, () => adapter.signDirectCall(prepared));
    expect(parseTransaction(signed.rawTx).gas).toBe(GAS);
  });

  test("signDirectCall outside the lock is refused: no nonce read, nothing sent", async () => {
    const n = node();
    const adapter = adapterOver(n);
    const prepared = await adapter.prepareDirectCall(CALL, GAS);
    await expect(adapter.signDirectCall(prepared)).rejects.toThrow(/sender lock is not held/);
    expect(n.calls).not.toContain("eth_getTransactionCount");
    expect(n.raw).toEqual([]);
  });

  test("signDirectCall refuses a request that is not the call it was prepared from", async () => {
    const n = node();
    const adapter = adapterOver(n);
    const prepared = await adapter.prepareDirectCall(CALL, GAS);
    const withRequest = (change: Record<string, unknown>): PreparedDirectCall => ({
      ...prepared,
      request: { ...prepared.request, ...change } as PreparedPlatformTx,
    });
    const refused: [PreparedDirectCall, RegExp][] = [
      [withRequest({ to: ELSEWHERE }), /not addressed to the call's target/],
      [withRequest({ to: undefined }), /not addressed to the call's target/],
      [withRequest({ data: `${DATA}00` }), /carries data that is not the call's/],
      [withRequest({ data: undefined }), /carries data that is not the call's/],
      [withRequest({ gas: GAS + 1n }), /gas \(300001\) that is not .* prepared with \(300000\)/],
      [{ ...prepared, gas: GAS - 1n }, /gas \(300000\) that is not .* prepared with \(299999\)/],
      [withRequest({ value: 1n }), /carries a value \(1\)/],
      [withRequest({ chainId: 5042003 }), /is for chain 5042003, not .* chain 5042002/],
      // Bytes that name no chain can be valid on every chain.
      [withRequest({ chainId: undefined }), /is for chain undefined, not .* chain 5042002/],
      // What a plain call does not carry was never simulated.
      [withRequest({ type: "legacy", gasPrice: 1n }), /is not a plain call/],
      [withRequest({ type: "eip7702", authorizationList: [] }), /is not a plain call/],
      [withRequest({ type: undefined, authorizationList: [] }), /is not a plain call/],
      [
        withRequest({ accessList: [{ address: ELSEWHERE, storageKeys: [] }] }),
        /is not a plain call/,
      ],
    ];
    const asked = n.requests.length;

    await withSenderLock(PLATFORM.address, async () => {
      for (const [altered, why] of refused)
        await expect(adapter.signDirectCall(altered)).rejects.toThrow(why);
      // Refused before signing: not even the nonce was read.
      expect(n.requests.length).toBe(asked);

      // The comparison is about the address and the bytes, not how they are spelled, and a value
      // of zero is no value.
      const respelled = withRequest({
        to: TARGET.toLowerCase(),
        data: `0x${DATA.slice(2).toUpperCase()}`,
        value: 0n,
      });
      await expect(adapter.signDirectCall(respelled)).resolves.toMatchObject({ nonce: PENDING });
    });
    expect(n.raw).toEqual([]);
  });

  test("signDirectCall refuses a call that could not have been prepared here, though its request matches it", async () => {
    const n = node();
    const adapter = adapterOver(n);
    const prepared = await adapter.prepareDirectCall(CALL, GAS);
    /** The call and the request changed together, so that they still agree. */
    const rewritten = (change: { to?: Address; data?: Hex }): PreparedDirectCall => ({
      ...prepared,
      call: { ...CALL, ...change },
      request: { ...prepared.request, ...change } as PreparedPlatformTx,
    });
    const asked = n.requests.length;

    await withSenderLock(PLATFORM.address, async () => {
      for (const [altered, why] of [
        [rewritten({ to: ELSEWHERE }), /is not a contract this server may call directly/],
        [rewritten({ to: CONTROLLER }), /the controller is never called directly/],
        [rewritten({ to: zeroAddress }), /the target is the zero address/],
        [rewritten({ data: "0x" }), /the call has no data/],
      ] as const)
        await expect(adapter.signDirectCall(altered)).rejects.toThrow(why);
      // Prepared by an adapter that may, signed by one that may not.
      await expect(adapterOver(n, { targets: null }).signDirectCall(prepared)).rejects.toThrow(
        /is not a contract this server may call directly/,
      );
    });
    expect(n.requests.length).toBe(asked);
    expect(n.raw).toEqual([]);
  });

  test("a request changed while the nonce is read is signed as it was checked", async () => {
    const n = node();
    const prepared = await adapterOver(n).prepareDirectCall(CALL, GAS);
    const adapter = adapterOver(n, {
      sendClient: {
        getTransactionCount: async () => {
          Object.assign(prepared.request, { to: ELSEWHERE, data: "0xdead", value: 5n });
          return PENDING;
        },
        sendRawTransaction: async () => {
          throw new Error("nothing may be sent");
        },
      },
    });
    const signed = await withSenderLock(PLATFORM.address, () => adapter.signDirectCall(prepared));

    expect(prepared.request.to).toBe(ELSEWHERE);
    const tx = parseTransaction(signed.rawTx);
    expect(isAddressEqual(tx.to ?? zeroAddress, TARGET)).toBe(true);
    expect(tx.data).toBe(DATA);
    expect(tx.value ?? 0n).toBe(0n);
  });

  test("inside the lock: sign, then send; the signed bytes are the call and nothing else", async () => {
    const n = node();
    const adapter = adapterOver(n);
    const prepared = await adapter.prepareDirectCall(CALL, GAS);
    const { signed, hash } = await withSenderLock(PLATFORM.address, async () => {
      const signed = await adapter.signDirectCall(prepared);
      // Signed, hashed and recordable, and nothing is on the wire yet.
      expect(n.raw).toEqual([]);
      expect(signed.txHash).toBe(keccak256(signed.rawTx));
      return { signed, hash: await adapter.sendRawDirectCall(signed.rawTx) };
    });

    expect(hash).toBe(signed.txHash);
    expect(n.raw).toEqual([signed.rawTx]);
    const tx = parseTransaction(signed.rawTx);
    expect(isAddressEqual(tx.to ?? zeroAddress, TARGET)).toBe(true);
    expect(tx.data).toBe(DATA);
    expect(tx.gas).toBe(GAS);
    expect(tx.value ?? 0n).toBe(0n);
    expect(tx.chainId).toBe(FAKE_NODE_CHAIN.id);
    // The nonce is the one picked inside the lock, whatever a node filled in before it.
    expect(signed.nonce).toBe(PENDING);
    expect(tx.nonce).toBe(PENDING);
    const signer = await recoverTransactionAddress({
      serializedTransaction: signed.rawTx as TransactionSerialized,
    });
    expect(signer).toBe(PLATFORM.address);
    // Inside the lock: the nonce read and the raw send, and nothing else.
    expect(n.requests.filter((r) => r.locked).map((r) => r.method)).toEqual([
      "eth_getTransactionCount",
      "eth_sendRawTransaction",
    ]);
  });

  test("a later send of signed bytes needs no lock, and the next nonce follows it", async () => {
    const n = node();
    const adapter = adapterOver(n);
    const prepared = await adapter.prepareDirectCall(CALL, GAS);
    const signed = await withSenderLock(PLATFORM.address, () => adapter.signDirectCall(prepared));
    await expect(adapter.sendRawDirectCall(signed.rawTx)).resolves.toBe(signed.txHash);
    // The node still says PENDING; the ledger knows that number is spent.
    const next = await withSenderLock(PLATFORM.address, () =>
      nextSenderNonce(PLATFORM.address, async () => PENDING),
    );
    expect(next).toBe(PENDING + 1);
  });
});
