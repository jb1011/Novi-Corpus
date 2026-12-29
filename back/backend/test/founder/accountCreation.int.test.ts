/**
 * A COMPANY'S GUARDIAN ACCOUNT CREATED ON A LOCAL CHAIN: the row bound to a company of a founder,
 * the real contracts (`test/helpers/safeStack.ts`), the adapter that signs in production, and what
 * the server reads back. The owner and the kit are addresses only: neither signs in a creation.
 */
import {
  http,
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ArcAdapter } from "../../src/adapters/arc/arcAdapter";
import { GuardianAccountChain } from "../../src/adapters/arc/guardianAccountChain";
import { resetSenderNonces } from "../../src/adapters/arc/senderLock";
import { anvilChain } from "../../src/chains";
import { type AccountCreationDeps, settleDueAccounts } from "../../src/founder/accountCreation";
import { planGuardianAccount } from "../../src/founder/guardianAccounts";
import {
  type AccountAddresses,
  createAccountCall,
  differencesFromPlan,
  guardianAccountInitializer,
} from "../../src/guardianAccount/safeAccount";
import { SqliteCompanyCheckRepository } from "../../src/persistence/companyCheckRepository";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import type { GuardianAccountRow } from "../../src/persistence/guardianAccountRepository";
import { SqliteGuardianAccountSendRepository } from "../../src/persistence/guardianAccountSendRepository";
import { type AnvilHandle, startAnvil } from "../helpers/anvil";
import { LOCAL_TEST_ACCOUNT } from "../helpers/fakeRpcNode";
import { type FounderHarness, founderHarness } from "../helpers/founderFakes";
import { KIT_CHAIN, founderKits, kit } from "../helpers/founderKits";
import { installSafeStack } from "../helpers/safeStack";
import { clearedAtDoor } from "../helpers/screeningFixtures";

const PORT = 8563;
const transport = http(`http://127.0.0.1:${PORT}`);
const pub = createPublicClient({ chain: anvilChain, transport });
const node = createTestClient({ chain: anvilChain, mode: "anvil", transport });

let anvil: AnvilHandle;
let table: AccountAddresses;
let relay: ArcAdapter;
let h: FounderHarness;
let deps: AccountCreationDeps;

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  table = await installSafeStack(node);
  relay = new ArcAdapter({
    publicClient: pub,
    managerWallet: createWalletClient({
      account: LOCAL_TEST_ACCOUNT,
      chain: anvilChain,
      transport,
    }),
    chainId: anvilChain.id,
    identityRegistry: "0x0000000000000000000000000000000000000002",
    directCallTargets: [table.proxyFactory],
  });
}, 30_000);
afterAll(() => anvil?.stop());

beforeEach(() => {
  resetSenderNonces();
  h = founderHarness({ invitationRequired: false });
  deps = {
    accounts: h.founder.guardianAccounts,
    sends: new SqliteGuardianAccountSendRepository(h.db),
    companies: new SqliteCompanyRepository(h.db),
    checks: new SqliteCompanyCheckRepository(h.db),
    // The rows are of the chain the contracts are pinned for, which the local one stands for.
    chain: new GuardianAccountChain({ publicClient: pub, addresses: table, chainId: KIT_CHAIN }),
    relay,
    chainId: KIT_CHAIN,
    offered: () => true,
    maxCreatesPerDay: 20,
    screening: h.founder.screening,
    transaction: (fn) => h.db.transaction(fn).immediate(),
  };
});
afterEach(() => h.close());

/** The row of a `ready` company of a new founder. */
async function bound(): Promise<GuardianAccountRow> {
  const k = founderKits(h);
  const who = await k.faceId();
  const { hash, addresses } = kit(0);
  const { accountId } = who;
  h.founder.kits.keep({ accountId, addressesHash: hash, addresses, at: h.clock.ms });
  const row = planGuardianAccount(h.founder, who.caller, h.clock.ms);
  k.bind(row.guardianAccountId, k.company(accountId, "ready"));
  clearedAtDoor(h.founder.screening, accountId, [{ kind: "wallet", address: row.owner }]);
  return rowOf(row.guardianAccountId);
}
const rowOf = (id: string): GuardianAccountRow => {
  const row = deps.accounts.find(id);
  if (row === undefined) throw new Error("no row");
  return row;
};
const tick = () => settleDueAccounts(deps, h.clock.ms, 5);
/** The account at `address` as the chain has it, held against the row's plan. */
async function differences(row: GuardianAccountRow) {
  const reading = await deps.chain.read(row.address);
  return differencesFromPlan(table, { owner: row.owner, kit: row.kitAddress }, reading);
}

describe("a bound row of a ready company", () => {
  test("is created in one tick, and reads created at the next", async () => {
    const row = await bound();
    await tick();
    const [send, ...more] = deps.sends.list(row.guardianAccountId);
    expect(more).toEqual([]);
    if (send === undefined) throw new Error("nothing was sent");
    const receipt = await pub.waitForTransactionReceipt({ hash: send.txHash });
    expect(receipt.status).toBe("success");
    expect(await differences(row)).toEqual([]);
    // Signed is not created, and nor is mined: the row waits for the reading.
    expect(rowOf(row.guardianAccountId).state).toBe("planned");
    const tx = await pub.getTransaction({ hash: send.txHash });
    expect(getAddress(tx.to ?? zeroAddress)).toBe(table.proxyFactory);
    expect(tx).toMatchObject({ value: 0n, nonce: send.nonce, input: expect.any(String) });
    expect(Number(tx.gas)).toBe(send.gas);
    expect(receipt.gasUsed).toBeLessThan(600_000n);

    h.clock.ms += 60_000;
    await tick();
    expect(rowOf(row.guardianAccountId)).toMatchObject({
      state: "created",
      createTxHash: send.txHash,
      outOfUseAt: null,
    });
    expect(rowOf(row.guardianAccountId).createdBlock).toBeGreaterThanOrEqual(
      Number(receipt.blockNumber),
    );
    const line = { level: "info", guardianAccountId: row.guardianAccountId, txHash: send.txHash };
    expect(h.lines).toMatchObject([
      { opslog: "guardian_account_creation_sent", ...line },
      { opslog: "guardian_account_created", ...line },
    ]);
  });

  test("somebody else sends the same creation first: found and created, with no send of ours", async () => {
    const row = await bound();
    const stranger = privateKeyToAccount(generatePrivateKey());
    await node.setBalance({ address: stranger.address, value: 10n ** 18n });
    const initializer = guardianAccountInitializer(table, {
      owner: row.owner,
      kit: row.kitAddress,
    });
    const { to, data } = createAccountCall(table, initializer, BigInt(row.saltNonce));
    const hash = await createWalletClient({
      account: stranger,
      chain: anvilChain,
      transport,
    }).sendTransaction({ to: to as Address, data });
    await pub.waitForTransactionReceipt({ hash });
    const nonce = await relay.platformNonce();
    await tick();
    expect(rowOf(row.guardianAccountId)).toMatchObject({ state: "created", createTxHash: null });
    expect(deps.sends.list(row.guardianAccountId)).toEqual([]);
    expect(await relay.platformNonce()).toBe(nonce);
  });
});
