/**
 * THE START CHECK OF THE 2.0 CONTRACTS, on a local anvil: the three contracts are deployed from
 * the build in `back/out` on the real legal body stack, and the check reads them there. It passes
 * only if the pins are the code these contracts really deploy.
 *
 * One chain for the whole file. No case changes a contract another one reads: a case that needs a
 * contract in another state deploys its own.
 */
import {
  http,
  type Address,
  type Hex,
  HttpRequestError,
  type PublicClient,
  type TestClient,
  type WalletClient,
  createPublicClient,
  createTestClient,
  createWalletClient,
  custom,
  pad,
  stringToHex,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from "viem";
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { anvilChain } from "../../src/chains";
import { RECORD_CODE_PINS } from "../../src/record/codePins";
import {
  type RecordContracts,
  TREASURY_RECORD_DOMAIN,
  gatewayOf,
} from "../../src/record/contracts";
import { assertRecordContracts } from "../../src/record/startChecks";
import { type AnvilHandle, startAnvil } from "../helpers/anvil";
import {
  type LegalBodyStack,
  deployContract,
  deployLegalBodyStack,
} from "../helpers/legalBodyStack";
import { deployRecordStack } from "../helpers/recordStack";

/** This file's own port. */
const PORT = 8561;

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

const USDC = "0x3600000000000000000000000000000000000000" as Address;
const GATEWAY = gatewayOf(5042002)!;
/** An address where nothing was ever deployed. */
const NOWHERE = "0x00000000000000000000000000000000000000E7" as Address;

let anvil: AnvilHandle | undefined;
let pub: PublicClient;
let node: TestClient;
let wallet: WalletClient;
let stack: LegalBodyStack;
/** Another legal body factory of the same build. */
let otherFactory: Address;
/** The three contracts on `stack.factory`, and the three on `otherFactory`. */
let records: RecordContracts;
let others: RecordContracts;

/** The three contracts on the legal body factory `factory`. */
const deployOn = (factory: Address) =>
  deployRecordStack({ wallet, pub, factory, usdc: USDC, gateway: GATEWAY, owner: owner.address });

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  const transport = http(anvil.rpcUrl);
  const walletOf = (account: PrivateKeyAccount) =>
    createWalletClient({ account, chain: anvilChain, transport });
  pub = createPublicClient({ chain: anvilChain, transport });
  node = createTestClient({ mode: "anvil", chain: anvilChain, transport });
  wallet = walletOf(deployer);
  stack = await deployLegalBodyStack({
    deployer: wallet,
    admin: walletOf(admin),
    pub,
    executor: executor.address,
  });
  otherFactory = await deployContract(wallet, pub, "LegalBodyFactory", [
    stack.implementation,
    stack.registry,
    stack.controller,
  ]);
  records = await deployOn(stack.factory);
  others = await deployOn(otherFactory);
}, 60_000);

afterAll(() => anvil?.stop());

type Subject = Parameters<typeof assertRecordContracts>[1];

/** The check on this deployment, with `changed` in place of what it is given. */
function check(changed: Partial<Subject> = {}, client: PublicClient = pub): Promise<void> {
  return assertRecordContracts(client, {
    contracts: records,
    legalBodyFactory: stack.factory,
    chainId: anvilChain.id,
    usdc: USDC,
    gateway: GATEWAY,
    ...changed,
  });
}

/** The message the check fails with. */
async function refusal(changed: Partial<Subject>, client?: PublicClient): Promise<string> {
  const failed = await check(changed, client).then(
    () => undefined,
    (err: unknown) => err,
  );
  if (!(failed instanceof Error)) throw new Error("the check passed");
  return failed.message;
}

test("three contracts deployed from the frozen build, wired to each other, pass", async () => {
  await expect(check()).resolves.toBeUndefined();
  // The same code on another legal body factory passes for that factory.
  await expect(
    check({ contracts: others, legalBodyFactory: otherFactory }),
  ).resolves.toBeUndefined();
});

describe("a wrong address", () => {
  test("two addresses swapped: the first of the two is named", async () => {
    const { treasuryRecord, companyRecord, receiverFactory } = records;
    expect(
      await refusal({
        contracts: { ...records, treasuryRecord: companyRecord, companyRecord: treasuryRecord },
      }),
    ).toMatch(`boot: TREASURY_RECORD_ADDRESS ${companyRecord} does not run the code of `);
    expect(
      await refusal({
        contracts: { ...records, treasuryRecord: receiverFactory, receiverFactory: treasuryRecord },
      }),
    ).toMatch(`boot: TREASURY_RECORD_ADDRESS ${receiverFactory} does not run the code of `);
    expect(
      await refusal({
        contracts: { ...records, companyRecord: receiverFactory, receiverFactory: companyRecord },
      }),
    ).toMatch(`boot: COMPANY_RECORD_ADDRESS ${receiverFactory} does not run the code of `);
  });

  test("the creator's address alone is wrong: it is named", async () => {
    expect(
      await refusal({ contracts: { ...records, receiverFactory: records.companyRecord } }),
    ).toMatch(
      `boot: AGENT_RECEIVER_FACTORY_ADDRESS ${records.companyRecord} does not run the code of `,
    );
  });

  test.each([
    ["TREASURY_RECORD_ADDRESS", "treasuryRecord"],
    ["COMPANY_RECORD_ADDRESS", "companyRecord"],
    ["AGENT_RECEIVER_FACTORY_ADDRESS", "receiverFactory"],
  ] as const)("%s where there is no code", async (setting, contract) => {
    expect(await refusal({ contracts: { ...records, [contract]: NOWHERE } })).toBe(
      `boot: ${setting} ${NOWHERE} has no code on this chain`,
    );
  });
});

describe("a deployed code with 32 bytes changed", () => {
  const codeAt = async (address: Address) => (await pub.getCode({ address })) as Hex;
  /** `code` with `word` at byte `start`. */
  function withWord(code: Hex, start: number, word: Hex): Hex {
    const i = 2 + start * 2;
    const changed = `${code.slice(0, i)}${word.slice(2)}${code.slice(i + 64)}` as Hex;
    expect(changed).not.toBe(code);
    return changed;
  }

  test("the Treasury Record's factory, in any one of its four places: refused", async () => {
    const places = RECORD_CODE_PINS.TreasuryRecord.immutables.find((list) => list.length === 4)!;
    const treasuryRecord = "0x00000000000000000000000000000000000000F3" as Address;
    const code = await codeAt(records.treasuryRecord);
    for (const { start } of places) {
      const bytecode = withWord(code, start, pad(otherFactory));
      await node.setCode({ address: treasuryRecord, bytecode });
      expect(await refusal({ contracts: { ...records, treasuryRecord } })).toMatch(
        `boot: TREASURY_RECORD_ADDRESS ${treasuryRecord} does not run the code of `,
      );
    }
  });

  test("the source hash inside the creator, as another machine builds it: passes", async () => {
    const [place] = RECORD_CODE_PINS.AgentReceiverFactory.embeddedMetadata;
    const receiverFactory = "0x00000000000000000000000000000000000000F4" as Address;
    const code = await codeAt(records.receiverFactory);
    const bytecode = withWord(code, place!.start, `0x${"44".repeat(32)}`);
    await node.setCode({ address: receiverFactory, bytecode });
    await expect(check({ contracts: { ...records, receiverFactory } })).resolves.toBeUndefined();
  });

  describe("what the Treasury Record keeps of its typed-data domain", () => {
    /** Where its code keeps each value. */
    const PLACE = {
      name: 2_522,
      version: 2_563,
      separator: 11_800,
      nameHash: 11_879,
      versionHash: 11_917,
    };
    const GARBAGE: Hex = `0x${"ab".repeat(32)}`;
    /** A string as the contract keeps it: its bytes, then its length in the last byte. */
    const kept = (text: string): Hex =>
      `${pad(stringToHex(text), { dir: "right", size: 31 })}${text.length.toString(16).padStart(2, "0")}`;

    /** Three contracts of this group's own, wired to each other, and its record's code. */
    let own: RecordContracts;
    let code: Hex;
    beforeAll(async () => {
      own = await deployOn(stack.factory);
      code = await codeAt(own.treasuryRecord);
    });
    /** Put `word` at `start` in the record's code, where the record is. */
    const change = (start: number, word: Hex) =>
      node.setCode({ address: own.treasuryRecord, bytecode: withWord(code, start, word) });

    test("the check compares it with the one a signature is built from", async () => {
      expect(TREASURY_RECORD_DOMAIN).toEqual({ name: "Novi Corpus Treasury Record", version: "1" });
      vi.resetModules();
      vi.doMock("../../src/record/contracts", () => ({
        TREASURY_RECORD_DOMAIN: { ...TREASURY_RECORD_DOMAIN, version: "9" },
      }));
      const { assertRecordContracts: onAnother } = await import("../../src/record/startChecks");
      vi.doUnmock("../../src/record/contracts");
      await expect(
        onAnother(pub, {
          contracts: records,
          legalBodyFactory: stack.factory,
          chainId: anvilChain.id,
          usdc: USDC,
          gateway: GATEWAY,
        }),
      ).rejects.toThrow('has typed-data domain version "1", not "9"');
    });

    test("another name, or another version: refused", async () => {
      await change(PLACE.name, kept("Another Record"));
      expect(await refusal({ contracts: own })).toBe(
        `boot: TREASURY_RECORD_ADDRESS ${own.treasuryRecord} has typed-data domain name "Another Record", not "Novi Corpus Treasury Record"`,
      );
      await change(PLACE.version, kept("2"));
      expect(await refusal({ contracts: own })).toBe(
        `boot: TREASURY_RECORD_ADDRESS ${own.treasuryRecord} has typed-data domain version "2", not "1"`,
      );
    });

    test("a malformed name or version makes the read revert: a refusal, not a fault", async () => {
      for (const start of [PLACE.name, PLACE.version]) {
        await change(start, GARBAGE);
        expect(await refusal({ contracts: own })).toBe(
          `boot: TREASURY_RECORD_ADDRESS ${own.treasuryRecord} does not give its typed-data domain: a malformed name or version makes its eip712Domain() revert`,
        );
      }
    });

    test("the right words and the separator of another domain: refused", async () => {
      await change(PLACE.separator, GARBAGE);
      expect(await refusal({ contracts: own })).toBe(
        `boot: TREASURY_RECORD_ADDRESS ${own.treasuryRecord} does not make its digests under its own typed-data domain: a signature built for this deployment would be refused`,
      );
    });

    test("the two stored hashes are not used on the chain it was deployed on: not seen", async () => {
      for (const start of [PLACE.nameHash, PLACE.versionHash]) {
        await change(start, GARBAGE);
        await expect(check({ contracts: own })).resolves.toBeUndefined();
      }
    });
  });
});

describe("the right code, wired to something else", () => {
  test("a Treasury Record of another legal body factory", async () => {
    expect(
      await refusal({ contracts: { ...records, treasuryRecord: others.treasuryRecord } }),
    ).toBe(
      `boot: TREASURY_RECORD_ADDRESS ${others.treasuryRecord} answers ${otherFactory} to factory(), not LEGAL_BODY_FACTORY_ADDRESS ${stack.factory}`,
    );
  });

  test("a Company Record of another legal body factory", async () => {
    const companyRecord = await deployContract(wallet, pub, "CompanyRecord", [
      otherFactory,
      records.treasuryRecord,
      owner.address,
      zeroAddress,
    ]);
    expect(await refusal({ contracts: { ...records, companyRecord } })).toBe(
      `boot: COMPANY_RECORD_ADDRESS ${companyRecord} answers ${otherFactory} to factory(), not LEGAL_BODY_FACTORY_ADDRESS ${stack.factory}`,
    );
  });

  test("a Company Record of another Treasury Record", async () => {
    const companyRecord = await deployContract(wallet, pub, "CompanyRecord", [
      stack.factory,
      others.treasuryRecord,
      owner.address,
      zeroAddress,
    ]);
    expect(await refusal({ contracts: { ...records, companyRecord } })).toBe(
      `boot: COMPANY_RECORD_ADDRESS ${companyRecord} answers ${others.treasuryRecord} to treasuryRecord(), not TREASURY_RECORD_ADDRESS ${records.treasuryRecord}`,
    );
  });

  test("a Company Record with no owner", async () => {
    const companyRecord = await deployContract(wallet, pub, "CompanyRecord", [
      stack.factory,
      records.treasuryRecord,
      owner.address,
      zeroAddress,
    ]);
    await expect(check({ contracts: { ...records, companyRecord } })).resolves.toBeUndefined();
    // No call can do this: the constructor refuses a zero owner and nothing gives ownership up.
    await node.setStorageAt({ address: companyRecord, index: 0, value: zeroHash });
    expect(await refusal({ contracts: { ...records, companyRecord } })).toMatch(
      `boot: COMPANY_RECORD_ADDRESS ${companyRecord} has no owner`,
    );
  });

  test("a creator of another Treasury Record", async () => {
    expect(
      await refusal({ contracts: { ...records, receiverFactory: others.receiverFactory } }),
    ).toBe(
      `boot: AGENT_RECEIVER_FACTORY_ADDRESS ${others.receiverFactory} answers ${others.treasuryRecord} to record(), not TREASURY_RECORD_ADDRESS ${records.treasuryRecord}`,
    );
  });

  test("a creator that reads another legal body factory than its Treasury Record", async () => {
    // The constructor copies the factory from the record, so only a code written by hand is so.
    const receiverFactory = "0x00000000000000000000000000000000000000F2" as Address;
    const code = (await pub.getCode({ address: records.receiverFactory })) as Hex;
    const bytecode = code.replaceAll(
      stack.factory.slice(2).toLowerCase(),
      otherFactory.slice(2).toLowerCase(),
    ) as Hex;
    await node.setCode({ address: receiverFactory, bytecode });
    expect(await refusal({ contracts: { ...records, receiverFactory } })).toBe(
      `boot: AGENT_RECEIVER_FACTORY_ADDRESS ${receiverFactory} answers ${otherFactory} to legalBodyFactory(), not LEGAL_BODY_FACTORY_ADDRESS ${stack.factory}`,
    );
  });

  test("a creator on other money: USDC, the Gateway's two contracts and its domain", async () => {
    const at = `boot: AGENT_RECEIVER_FACTORY_ADDRESS ${records.receiverFactory} answers`;
    expect(await refusal({ usdc: NOWHERE })).toBe(
      `${at} ${USDC} to usdc(), not USDC_ADDRESS ${NOWHERE}`,
    );
    expect(await refusal({ gateway: { ...GATEWAY, wallet: NOWHERE } })).toBe(
      `${at} ${GATEWAY.wallet} to gatewayWallet(), not the Gateway wallet of ARC_CHAIN_ID ${anvilChain.id}, ${NOWHERE}`,
    );
    expect(await refusal({ gateway: { ...GATEWAY, minter: NOWHERE } })).toBe(
      `${at} ${GATEWAY.minter} to gatewayMinter(), not the Gateway minter of ARC_CHAIN_ID ${anvilChain.id}, ${NOWHERE}`,
    );
    expect(await refusal({ gateway: { ...GATEWAY, domain: 7 } })).toBe(
      `${at} 26 to gatewayDomain(), not the Gateway domain of ARC_CHAIN_ID ${anvilChain.id}, 7`,
    );
  });

  test("a chain id that is not the chain's: the record signs for another domain", async () => {
    expect(await refusal({ chainId: 5042002 })).toBe(
      `boot: TREASURY_RECORD_ADDRESS ${records.treasuryRecord} has typed-data domain chain id ${anvilChain.id}, not ARC_CHAIN_ID 5042002`,
    );
  });
});

describe("a node that does not answer is a fault, never a refusal", () => {
  const down = () => new HttpRequestError({ url: "http://127.0.0.1:1", details: "fetch failed" });
  /** The local chain behind a node that fails every request `failing` names. */
  const failingOn = (failing: (method: string, params: unknown) => boolean): PublicClient =>
    createPublicClient({
      chain: anvilChain,
      transport: custom(
        {
          request: async ({ method, params }) => {
            if (failing(method, params)) throw down();
            return pub.request({ method, params });
          },
        },
        { retryCount: 0 },
      ),
    });

  test.each([
    ["every call", () => true],
    ["the reads made once the code is proved", (method: string) => method === "eth_call"],
    [
      "the read of the typed-data domain alone",
      (_: string, params: unknown) =>
        JSON.stringify(params ?? null).includes(toFunctionSelector("eip712Domain()")),
    ],
  ] as const)("%s", async (_, failing) => {
    const message = await refusal({}, failingOn(failing));
    expect(message).toMatch(/^boot: could not verify .*RPC read failed/);
    for (const address of Object.values(records)) expect(message).toContain(address);
    expect(message).not.toContain("fetch failed");
    expect(message).not.toContain("127.0.0.1");
  });
});
