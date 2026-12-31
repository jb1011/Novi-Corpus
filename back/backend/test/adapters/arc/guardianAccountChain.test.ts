/**
 * The server's reads of a guardian account (`GuardianAccountChain`) and the check of its pieces'
 * code (`assertAccountContracts`), over a hand-made client of `vi.fn`s: no network. The real
 * contracts answer the same reads in `test/guardianAccount/create.int.test.ts`.
 */
import {
  type Address,
  type Hex,
  type PublicClient,
  encodeFunctionData,
  getAddress,
  keccak256,
  pad,
  zeroAddress,
} from "viem";
import { describe, expect, test, vi } from "vitest";
import {
  AccountContractsNotVerifiedError,
  GuardianAccountChain,
  assertAccountContracts,
} from "../../../src/adapters/arc/guardianAccountChain";
import {
  ACCOUNT_CODE_HASHES,
  type AccountAddresses,
  differencesFromPlan,
} from "../../../src/guardianAccount/safeAccount";
import {
  SAFE_FALLBACK_HANDLER_SLOT,
  SAFE_GUARD_SLOT,
  SAFE_PROXY_RUNTIME_CODE_HASH,
  SAFE_SENTINEL,
} from "../../../src/legalBody/safePot";
import { SAFE_STACK_CODES, SAFE_STACK_PIECES, safeStackAddresses } from "../../helpers/safeStack";

const T = safeStackAddresses();
const CHAIN_ID = 5_042_002;
/** An account Arc testnet holds, its owner and its kit. */
const ACCOUNT = "0x2B50CEbEF5c97CC8EAC40C3f042ec661c490A090" as const;
const OWNER = "0x30a1B9Bbc114E4A94AE7963aA303663A4d6c4389" as const;
const KIT = "0x616c5874f7BDaF12adDAC27413b12f6c2Fc25Bb8" as const;
const HEAD = 78_500_000n;
const lower = <X extends string>(x: X): X => x.toLowerCase() as X;

/** A Safe 1.4.1 proxy's runtime code (171 bytes): the same for every account. */
const PROXY_CODE: Hex =
  "0x608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033";

type Contract = { address: Address; abi: unknown; functionName: string; args?: readonly unknown[] };

/** Answers of a node that are not code: a page, characters that are not hex, half a byte. */
const NOT_CODE = ["<html>", "0xzz", "0x123"] as Hex[];

/** What an account as it was created answers at `block`, per function (and slot). */
function answerOf(c: Contract, block: bigint = HEAD): unknown {
  switch (c.functionName) {
    case "masterCopy":
      return T.safeSingleton;
    case "getOwners":
      return [OWNER];
    case "getThreshold":
      return 1n;
    case "getModulesPaginated":
      return [[T.recoveryModule], SAFE_SENTINEL];
    case "getStorageAt":
      return c.args?.[0] === BigInt(SAFE_GUARD_SLOT)
        ? pad("0x", { size: 32 })
        : pad(lower(T.fallbackHandler), { size: 32 });
    case "nonce":
      return 3n;
    case "getGuardians":
      return [KIT];
    case "threshold":
      return 1n;
    case "getBlockNumber":
      return block;
    default:
      throw new Error(`no answer for ${c.functionName}`);
  }
}

function fakeClient(
  over: { code?: Hex | undefined; answer?: (c: Contract, block?: bigint) => unknown } = {},
) {
  const code = "code" in over ? over.code : PROXY_CODE;
  const client = {
    getBlockNumber: vi.fn(async (options?: { cacheTime?: number }) => {
      void options;
      return HEAD;
    }),
    getCode: vi.fn(async (p: { address: Address; blockNumber?: bigint }) => {
      void p;
      return code;
    }),
    multicall: vi.fn(
      async (p: {
        contracts: readonly Contract[];
        allowFailure: false;
        multicallAddress: Address;
        blockNumber?: bigint;
      }) => {
        // As viem's own multicall does: each call encoded against its fragment.
        for (const c of p.contracts)
          encodeFunctionData(c as Parameters<typeof encodeFunctionData>[0]);
        return p.contracts.map((c) => (over.answer ?? answerOf)(c, p.blockNumber));
      },
    ),
  };
  const chain = new GuardianAccountChain({
    publicClient: client as unknown as PublicClient,
    addresses: T,
    chainId: CHAIN_ID,
  });
  return { client, chain };
}

/** What a reading holds beside a code hash that is not the proxy's. */
const NOTHING_READ = {
  chainId: CHAIN_ID,
  block: HEAD,
  account: ACCOUNT,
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
};

describe("GuardianAccountChain.read: an account at one block", () => {
  test("an account as it was created", async () => {
    const { chain } = fakeClient();
    const reading = await chain.read(ACCOUNT);
    expect(reading).toEqual({
      chainId: CHAIN_ID,
      block: HEAD,
      account: ACCOUNT,
      codeHash: SAFE_PROXY_RUNTIME_CODE_HASH,
      masterCopy: T.safeSingleton,
      owners: [OWNER],
      threshold: 1n,
      modules: [T.recoveryModule],
      modulesComplete: true,
      guard: zeroAddress,
      fallbackHandler: T.fallbackHandler,
      nonce: 3n,
      kits: [KIT],
      kitThreshold: 1n,
    });
    expect(differencesFromPlan(T, { owner: OWNER, kit: KIT }, reading)).toEqual([]);
  });

  test("with no block asked, the head is read once, fresh, and every read is at it", async () => {
    const { client, chain } = fakeClient();
    await chain.read(ACCOUNT);
    expect(client.getBlockNumber.mock.calls).toEqual([[{ cacheTime: 0 }]]);
    expect(client.getCode.mock.calls).toEqual([[{ address: ACCOUNT, blockNumber: HEAD }]]);
    expect(client.multicall.mock.calls[0]?.[0].blockNumber).toBe(HEAD);
  });

  test("at the block asked, the head is not read", async () => {
    const { client, chain } = fakeClient();
    const reading = await chain.read(lower(ACCOUNT), 78_498_686n);
    expect(reading.block).toBe(78_498_686n);
    // The address is answered with its checksum, whatever case it came in.
    expect(reading.account).toBe(ACCOUNT);
    expect(client.getBlockNumber).not.toHaveBeenCalled();
    expect(client.getCode.mock.calls).toEqual([[{ address: ACCOUNT, blockNumber: 78_498_686n }]]);
    expect(client.multicall.mock.calls[0]?.[0].blockNumber).toBe(78_498_686n);
  });

  test("one multicall through the table's Multicall3, no failure allowed: the Safe's seven reads, the add-on's two and the block they were made at", async () => {
    const { client, chain } = fakeClient();
    await chain.read(ACCOUNT);
    expect(client.multicall).toHaveBeenCalledTimes(1);
    const asked = client.multicall.mock.calls[0]?.[0];
    expect(asked?.multicallAddress).toBe(T.multicall3);
    expect(asked?.allowFailure).toBe(false);
    expect(
      asked?.contracts.map((c) => ({
        address: c.address,
        functionName: c.functionName,
        args: c.args ?? [],
      })),
    ).toEqual([
      { address: ACCOUNT, functionName: "masterCopy", args: [] },
      { address: ACCOUNT, functionName: "getOwners", args: [] },
      { address: ACCOUNT, functionName: "getThreshold", args: [] },
      { address: ACCOUNT, functionName: "getModulesPaginated", args: [SAFE_SENTINEL, 10n] },
      { address: ACCOUNT, functionName: "getStorageAt", args: [BigInt(SAFE_GUARD_SLOT), 1n] },
      {
        address: ACCOUNT,
        functionName: "getStorageAt",
        args: [BigInt(SAFE_FALLBACK_HANDLER_SLOT), 1n],
      },
      { address: ACCOUNT, functionName: "nonce", args: [] },
      { address: T.recoveryModule, functionName: "getGuardians", args: [ACCOUNT] },
      { address: T.recoveryModule, functionName: "threshold", args: [ACCOUNT] },
      { address: T.multicall3, functionName: "getBlockNumber", args: [] },
    ]);
  });

  test("a node that answers from another block fails the read, whether the block was asked or was the head", async () => {
    const behind = (c: Contract, block: bigint = HEAD) => answerOf(c, block - 1n);
    await expect(fakeClient({ answer: behind }).chain.read(ACCOUNT)).rejects.toThrow(
      "The guardian account was read at block 78499999, not at block 78500000.",
    );
    await expect(fakeClient({ answer: behind }).chain.read(ACCOUNT, 78_498_686n)).rejects.toThrow(
      "The guardian account was read at block 78498685, not at block 78498686.",
    );
  });

  test("no code answers a null hash and makes no other read", async () => {
    for (const code of [undefined, "0x" as Hex]) {
      const { client, chain } = fakeClient({ code });
      expect(await chain.read(ACCOUNT)).toEqual({ ...NOTHING_READ, codeHash: null });
      expect(client.getCode).toHaveBeenCalledTimes(1);
      expect(client.multicall).not.toHaveBeenCalled();
    }
  });

  test("code that is not the proxy's answers its hash and makes no other read", async () => {
    const { client, chain } = fakeClient({ code: "0x1234" });
    expect(await chain.read(ACCOUNT)).toEqual({ ...NOTHING_READ, codeHash: keccak256("0x1234") });
    expect(client.getCode).toHaveBeenCalledTimes(1);
    expect(client.multicall).not.toHaveBeenCalled();
  });

  test("an answer that is not code fails the read, never reads as other code", async () => {
    for (const code of NOT_CODE) {
      const { client, chain } = fakeClient({ code });
      await expect(chain.read(ACCOUNT), code).rejects.toThrow(/not code/);
      expect(client.multicall).not.toHaveBeenCalled();
    }
  });

  test("ten add-ons that do not hold the end of the list are not a complete list", async () => {
    const ten = Array.from({ length: 10 }, (_, i) =>
      getAddress(pad(`0x${(i + 16).toString(16)}`, { size: 20 })),
    );
    const { chain } = fakeClient({
      answer: (c) => (c.functionName === "getModulesPaginated" ? [ten, ten[9]] : answerOf(c)),
    });
    const reading = await chain.read(ACCOUNT);
    expect(reading.modules).toEqual(ten);
    expect(reading.modulesComplete).toBe(false);
  });

  test("a slot that does not hold an address fails the read: a failure is never an answer", async () => {
    for (const word of ["0x", `0x01${"00".repeat(31)}`] as Hex[]) {
      const { chain } = fakeClient({
        answer: (c) =>
          c.functionName === "getStorageAt" && c.args?.[0] === BigInt(SAFE_GUARD_SLOT)
            ? word
            : answerOf(c),
      });
      await expect(chain.read(ACCOUNT)).rejects.toThrow(/guard slot/);
    }
  });

  test("a read the node refuses throws", async () => {
    const { client, chain } = fakeClient();
    client.multicall.mockRejectedValueOnce(new Error("a call reverted"));
    await expect(chain.read(ACCOUNT)).rejects.toThrow("a call reverted");
  });
});

describe("GuardianAccountChain.codeHash", () => {
  test("the hash at the block asked, or at the latest; null for no code", async () => {
    const { client, chain } = fakeClient();
    expect(await chain.codeHash(lower(ACCOUNT), 5n)).toBe(SAFE_PROXY_RUNTIME_CODE_HASH);
    expect(await chain.codeHash(ACCOUNT)).toBe(SAFE_PROXY_RUNTIME_CODE_HASH);
    expect(client.getCode.mock.calls).toEqual([
      [{ address: ACCOUNT, blockNumber: 5n }],
      [{ address: ACCOUNT }],
    ]);
    expect(await fakeClient({ code: undefined }).chain.codeHash(ACCOUNT)).toBeNull();
    expect(await fakeClient({ code: "0x" }).chain.codeHash(ACCOUNT)).toBeNull();
  });

  test("an answer that is not code throws, never a hash of it", async () => {
    for (const code of NOT_CODE)
      await expect(fakeClient({ code }).chain.codeHash(ACCOUNT), code).rejects.toThrow(/not code/);
  });
});

describe("assertAccountContracts: the check of the seven pieces", () => {
  type Answer = Hex | undefined | Error;
  /** A client that answers the pieces' own codes, except what `over` says. */
  const clientOf = (over: Partial<Record<keyof AccountAddresses, Answer>> = {}) => {
    const getCode = vi.fn(async ({ address }: { address: Address }) => {
      const piece = SAFE_STACK_PIECES.find((p) => T[p] === address);
      if (piece === undefined) throw new Error(`no piece at ${address}`);
      const answer: Answer = piece in over ? over[piece] : SAFE_STACK_CODES[piece];
      if (answer instanceof Error) throw answer;
      return answer;
    });
    return { getCode } as { getCode: typeof getCode } & Pick<PublicClient, "getCode">;
  };
  const failureOf = async (over: Partial<Record<keyof AccountAddresses, Answer>>) => {
    const err = await assertAccountContracts(clientOf(over), T).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AccountContractsNotVerifiedError);
    return err as AccountContractsNotVerifiedError;
  };

  test("resolves when all seven hold the pinned code, each read once", async () => {
    const client = clientOf();
    await expect(assertAccountContracts(client, T)).resolves.toBeUndefined();
    expect(client.getCode.mock.calls.map(([p]) => p.address).sort()).toEqual(
      SAFE_STACK_PIECES.map((p) => T[p]).sort(),
    );
  });

  test("each piece alone with other code, or with none, is a mismatch that names it", async () => {
    for (const piece of SAFE_STACK_PIECES) {
      const other = await failureOf({ [piece]: "0x1234" });
      expect(other).toMatchObject({ reason: "mismatch", piece });
      expect(other.message).toContain(T[piece]);
      expect(other.message).toContain(keccak256("0x1234"));
      expect(other.message).toContain(ACCOUNT_CODE_HASHES[piece]);
      for (const none of [undefined, "0x" as Hex]) {
        const absent = await failureOf({ [piece]: none });
        expect(absent).toMatchObject({ reason: "mismatch", piece });
        expect(absent.message).toContain("holds no code");
      }
    }
  });

  test("a failed read, or an answer that is not code, is unreadable and keeps its cause", async () => {
    const down = new Error("the node did not answer");
    const failed = await failureOf({ proxyFactory: down });
    expect(failed).toMatchObject({ reason: "unreadable", piece: "proxyFactory", cause: down });
    expect(failed.message).toMatch(/^unreadable: .*the node did not answer$/);
    const garbled = await failureOf({ proxyFactory: "not hex" as Hex });
    expect(garbled).toMatchObject({ reason: "unreadable", piece: "proxyFactory" });
  });

  test("a table entry that is not an address is a mismatch that names it, with no read: never tried again for ever", async () => {
    for (const bad of [undefined, null, 42, "", "0x1234", `0x${"g".repeat(40)}`]) {
      const client = clientOf();
      const table = { ...T, safeModuleSetup: bad } as unknown as AccountAddresses;
      const err = await assertAccountContracts(client, table).catch((e: unknown) => e);
      expect(err, String(bad)).toBeInstanceOf(AccountContractsNotVerifiedError);
      expect(err).toMatchObject({ reason: "mismatch", piece: "safeModuleSetup" });
      expect((err as Error).message).toBe(
        "mismatch: the guardian account's SafeModuleSetup (safeModuleSetup) has no address in the table",
      );
      expect(client.getCode).not.toHaveBeenCalled();
    }
  });

  test("a mismatch is said before a failed read: the chain's answer is a stop", async () => {
    const err = await failureOf({
      safeSingleton: new Error("the node did not answer"),
      recoveryModule: "0x1234",
    });
    expect(err).toMatchObject({ reason: "mismatch", piece: "recoveryModule" });
  });
});
