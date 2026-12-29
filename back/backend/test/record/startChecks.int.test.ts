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
  zeroAddress,
  zeroHash,
} from "viem";
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { anvilChain } from "../../src/chains";
import { RECORD_CODE_PINS } from "../../src/record/codePins";
import { type RecordContracts, gatewayOf } from "../../src/record/contracts";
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
  const common = { wallet, pub, usdc: USDC, gateway: GATEWAY, owner: owner.address };
  records = await deployRecordStack({ ...common, factory: stack.factory });
  others = await deployRecordStack({ ...common, factory: otherFactory });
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
  /** The code at `from` with `word` at byte `start`, put at the address `to`. */
  async function copyWith(from: Address, start: number, word: Hex, to: Address) {
    const code = (await pub.getCode({ address: from })) as Hex;
    const i = 2 + start * 2;
    const bytecode = `${code.slice(0, i)}${word.slice(2)}${code.slice(i + 64)}` as Hex;
    expect(bytecode).not.toBe(code);
    await node.setCode({ address: to, bytecode });
  }

  test("the Treasury Record's factory, in any one of its four places: refused", async () => {
    const places = RECORD_CODE_PINS.TreasuryRecord.immutables.find((list) => list.length === 4)!;
    const treasuryRecord = "0x00000000000000000000000000000000000000F3" as Address;
    for (const { start } of places) {
      await copyWith(records.treasuryRecord, start, pad(otherFactory), treasuryRecord);
      expect(await refusal({ contracts: { ...records, treasuryRecord } })).toMatch(
        `boot: TREASURY_RECORD_ADDRESS ${treasuryRecord} does not run the code of `,
      );
    }
  });

  test("the source hash inside the creator, as another machine builds it: passes", async () => {
    const [place] = RECORD_CODE_PINS.AgentReceiverFactory.embeddedMetadata;
    const receiverFactory = "0x00000000000000000000000000000000000000F4" as Address;
    await copyWith(records.receiverFactory, place!.start, `0x${"44".repeat(32)}`, receiverFactory);
    await expect(check({ contracts: { ...records, receiverFactory } })).resolves.toBeUndefined();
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
    expect(await refusal({ chainId: 5042002 })).toMatch(
      `boot: TREASURY_RECORD_ADDRESS ${records.treasuryRecord} does not sign under the typed-data domain "Novi Corpus Treasury Record", version "1", on ARC_CHAIN_ID 5042002`,
    );
  });
});

describe("a node that does not answer is a fault, never a refusal", () => {
  const down = () => new HttpRequestError({ url: "http://127.0.0.1:1", details: "fetch failed" });
  /** The local chain behind a node that fails every method in `failing`. */
  const failingOn = (failing: (method: string) => boolean): PublicClient =>
    createPublicClient({
      chain: anvilChain,
      transport: custom(
        {
          request: async ({ method, params }) => {
            if (failing(method)) throw down();
            return pub.request({ method, params });
          },
        },
        { retryCount: 0 },
      ),
    });

  test.each([
    ["every call", () => true],
    ["the reads made once the code is proved", (method: string) => method === "eth_call"],
  ] as const)("%s", async (_, failing) => {
    const message = await refusal({}, failingOn(failing));
    expect(message).toMatch(/^boot: could not verify .*RPC read failed/);
    for (const address of Object.values(records)) expect(message).toContain(address);
  });
});
