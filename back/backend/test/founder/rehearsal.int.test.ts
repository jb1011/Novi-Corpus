/**
 * ONE FOUNDER, TWO COMPANIES, ONE RECOVERY KIT, on a local chain and over a database file: from the
 * sign-up to two guardian accounts, with a server that stops while the first creation is stored and
 * not yet on chain.
 *
 * The real app with the founder doors, the party and the company doors, their payment and the abandon
 * door; the real repositories over a file; the real sweeper; the real chain adapter over anvil, where
 * the seven contracts of an account run the public chain's own code (`safeStack.ts`). Outside the
 * server, and all that is there after it comes back: the database file, that chain, the service that
 * holds the founders' passkeys (in memory, `founderFakes.ts`), the clock, and the chain the fee is
 * paid on, which is the payment tests' own (`formationPayment.ts`) and never anvil. Two more things
 * stand in for the real ones: the screening of wallets answers clear for every one, and the proof that
 * a founder is a human is written to its table (`recordHuman`), with no proof made.
 *
 * Each `describe` is one story, and its tests are its steps: each goes on from where the last one
 * stopped, so none runs alone. The last test of the file reads the lines of both stories.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  http,
  type Address,
  type Hex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  keccak256,
} from "viem";
import { type PrivateKeyAccount, mnemonicToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { accessDepsOf } from "../../src/access/access";
import { ArcAdapter } from "../../src/adapters/arc/arcAdapter";
import {
  GuardianAccountChain,
  assertAccountContracts,
} from "../../src/adapters/arc/guardianAccountChain";
import { resetSenderNonces } from "../../src/adapters/arc/senderLock";
import { anvilChain } from "../../src/chains";
import { DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS } from "../../src/config/env";
import { DEFAULT_INDUSTRY } from "../../src/formation/intake";
import { guardianAccountInUse } from "../../src/founder/guardianAccounts";
import { guardianFactsOf } from "../../src/founder/wiring";
import { type AccountAddresses, differencesFromPlan } from "../../src/guardianAccount/safeAccount";
import { expireStaleCustomerCompanies } from "../../src/legalBody/customerCompany";
import { expireEvidenceBytes } from "../../src/legalBody/evidence";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import {
  HOUSEKEEPING_BATCH,
  LEGAL_BODY_SWEEP_MAX_PER_TICK,
  LegalBodySweeper,
} from "../../src/legalBody/sweeper";
import { octoberLegalTexts } from "../../src/legalBody/texts/sets";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { openDatabase } from "../../src/persistence/db";
import { SqliteDocumentIndexRepository } from "../../src/persistence/documentIndexRepository";
import { FileDocumentStore } from "../../src/persistence/documentStore";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import type { GuardianAccountRow } from "../../src/persistence/guardianAccountRepository";
import { SqliteGuardianAccountSendRepository } from "../../src/persistence/guardianAccountSendRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import { type AnvilHandle, startAnvil } from "../helpers/anvil";
import {
  recordHuman,
  sandboxCustomerCompanyDeps,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import { fakeChain, paymentCfg } from "../helpers/formationPayment";
import {
  fakeFounderTurnkey,
  founderHarness,
  hearConsole,
  newKey,
  newPhrase,
  passkeyFor,
  privateKeyOf,
} from "../helpers/founderFakes";
import {
  KIT_CHAIN,
  type TestFounder,
  type TestKit,
  founderKits,
  kitOf,
} from "../helpers/founderKits";
import { legalBodyOrderDeps, openLegalBodyStores } from "../helpers/legalBodyFixtures";
import { installSafeStack } from "../helpers/safeStack";

const PORT = 8564;
const RPC = `http://127.0.0.1:${PORT}`;
const MINUTE = 60_000;

// ── The chain, and the node in front of it ────────────────────────────────────────────────────

/** The platform's key, which pays for every creation, and how often it signed a transaction. */
const relayKey = newKey();
let signed = 0;
const relayAccount: PrivateKeyAccount = {
  ...relayKey,
  signTransaction: ((...args: Parameters<PrivateKeyAccount["signTransaction"]>) => {
    signed += 1;
    return relayKey.signTransaction(...args);
  }) as PrivateKeyAccount["signTransaction"],
};

/** The node as the server reaches it. `sends` is what becomes of a transaction it is handed: it
 *  lands; the node is down and refuses it; or it answers its hash and the bytes are lost. `handed` is
 *  each one, in order. */
const node = { sends: "land" as "land" | "refused" | "lost", handed: [] as Hex[] };
const wire = http(RPC, {
  retryCount: 0,
  fetchFn: async (input, init) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    if (method !== "eth_sendRawTransaction") return fetch(input, init);
    const [bytes] = params as [Hex];
    node.handed.push(bytes);
    if (node.sends === "refused") return new Response("unavailable", { status: 503 });
    if (node.sends === "lost")
      return Response.json({ jsonrpc: "2.0", id, result: keccak256(bytes) });
    return fetch(input, init);
  },
});

/** What the tests read themselves, past the server. */
const pub = createPublicClient({ chain: anvilChain, transport: http(RPC) });
const relayNonce = () => pub.getTransactionCount({ address: relayKey.address });

let anvil: AnvilHandle | undefined;
let contracts: AccountAddresses;
let ear: ReturnType<typeof hearConsole>;
let dir: string;

beforeAll(async () => {
  ear = hearConsole();
  dir = mkdtempSync(join(tmpdir(), "founder-rehearsal-"));
  anvil = await startAnvil(PORT);
  const chain = createTestClient({ chain: anvilChain, mode: "anvil", transport: http(RPC) });
  contracts = await installSafeStack(chain);
  await chain.setBalance({ address: relayKey.address, value: 10n ** 18n });
}, 60_000);
afterAll(() => {
  anvil?.stop();
  ear.stop();
  rmSync(dir, { recursive: true, force: true });
});

// ── The server ────────────────────────────────────────────────────────────────────────────────

/** What is outside the server, and stays when it stops. */
interface Outside {
  file: string;
  clock: { ms: number };
  passkeys: ReturnType<typeof fakeFounderTurnkey>;
  fees: ReturnType<typeof fakeChain>;
}

/** A server over the file, built from nothing else than what is outside: a sandbox that asks for an
 *  invitation, charges, and has guardian accounts on, wired as the composition root wires it. */
async function start({ file, clock, passkeys, fees }: Outside) {
  const now = () => clock.ms;
  const publicClient = createPublicClient({ chain: anvilChain, transport: wire });
  // The check a start makes before the server offers an account.
  await assertAccountContracts(publicClient, contracts);
  const relay = new ArcAdapter({
    publicClient,
    managerWallet: createWalletClient({
      account: relayAccount,
      chain: anvilChain,
      transport: wire,
    }),
    chainId: anvilChain.id,
    identityRegistry: "0x0000000000000000000000000000000000000002",
    directCallTargets: [contracts.proxyFactory],
  });
  // The rows are of the chain the contracts are pinned for, which the local one stands for.
  const accountChain = new GuardianAccountChain({
    publicClient,
    addresses: contracts,
    chainId: KIT_CHAIN,
  });
  const built: { sweeper?: LegalBodySweeper } = {};
  const h = founderHarness({
    after: { db: openDatabase(file), clock, turnkey: passkeys },
    accountChain,
    api: ({ db, founder, gate }) => {
      const s = openLegalBodyStores(db);
      const { companies, declarations, checks } = s;
      const docStore = new FileDocumentStore(join(dirname(file), "documents"));
      const documents = new SqliteDocumentIndexRepository(db);
      const requests = new SqliteFormationRepository(db);
      const parties = new SqliteFormationPartyRepository(db);
      const access = accessDepsOf(true, new SqliteAccessListRepository(db), founder.accounts);
      const payment = paymentCfg(new SqliteFormationPaymentRepository(db));
      const pin = { provider: "doola", environment: "sandbox" } as const;
      const limits = { sandboxSyntheticPii: true, maxPerTenant: 3, dailyCeiling: 10 };
      const hasOpenLegalBody = (id: string) => s.repo.hasOpenForCompany(id, now());
      // No order is placed here, so the legal bodies' own chain is never asked: it would throw.
      const orders = legalBodyOrderDeps(s, { now, access, docStore, ordersNotOpen: true });
      built.sweeper = new LegalBodySweeper({
        ...orders,
        intervalMs: DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS,
        maxPerTick: LEGAL_BODY_SWEEP_MAX_PER_TICK,
        guardianAccounts: {
          accounts: founder.guardianAccounts,
          sends: new SqliteGuardianAccountSendRepository(db),
          companies,
          checks,
          chain: accountChain,
          relay,
          chainId: KIT_CHAIN,
          offered: () => gate.offered,
          maxCreatesPerDay: 20,
          screening: founder.screening,
          transaction: orders.transaction,
        },
        housekeeping: {
          expireEvidence: () =>
            expireEvidenceBytes({ documents, docStore, now }, HOUSEKEEPING_BATCH),
          expireStaleCompanies: () =>
            expireStaleCustomerCompanies(
              {
                companies,
                declarations,
                checks,
                hasOpenLegalBody,
                transaction: orders.transaction,
                now,
              },
              HOUSEKEEPING_BATCH,
            ),
        },
      });
      return {
        access,
        repo: new SqliteEntityRepository(db),
        companies,
        customerCompanies: {
          ...sandboxCustomerCompanyDeps(s, now, { access, hasOpenLegalBody }),
          documents,
          docStore,
        },
        formation: {
          ...limits,
          environment: pin.environment,
          required: true,
          maxAgentsPerCompany: 10,
          parties,
          requests,
          companies,
          pin,
          companyDeps: {
            ...limits,
            companies,
            parties,
            requests,
            pin,
            access,
            payment,
            world: worldFor(s.store),
            legalTexts: octoberLegalTexts(),
            screening: founder.screening,
            guardianAccounts: { founder, offered: () => gate.offered },
            guardianFacts: guardianFactsOf(db),
            now,
          },
          payment,
          feeUsdc: payment.feeUsdc,
          paymentExecutor: fees.executor,
        },
      };
    },
  });
  const { sweeper } = built;
  if (sweeper === undefined) throw new Error("the sweeper was not built");
  return {
    h,
    k: founderKits(h),
    tick: () => sweeper.tick(),
    accountChain,
    sends: new SqliteGuardianAccountSendRepository(h.db),
  };
}
type Server = Awaited<ReturnType<typeof start>>;

// ── What is looked for, on chain and in the lines ─────────────────────────────────────────────

/** Hex as it is found inside other hex: no 0x, lower case. */
const bare = (hex: string): string => hex.replace(/^0x/i, "").toLowerCase();

/** What a transaction of the relay's left on chain. */
async function leftBy(hash: Hex) {
  const tx = await pub.getTransaction({ hash });
  const { status, logs } = await pub.getTransactionReceipt({ hash });
  const words = logs.flatMap((log) => [log.address, ...log.topics, log.data]);
  return { tx, status, all: [tx.to ?? "", tx.input, ...words].map(bare).join(" ") };
}
/** Those of `addresses` that `text` names, wherever they stand in it. */
const named = (text: string, addresses: readonly Address[]): Address[] =>
  addresses.filter((address) => text.includes(bare(address)));

/** Of both stories: what no line may hold. The server is given the kits' addresses and the relay's
 *  key, so those two test the server. The phrases and the founders' own keys never reach it: they
 *  test this file and its helpers, whose lines are heard too. */
const secrets = { phrases: [] as string[], keys: [relayKey], kitAddresses: [] as Address[] };
/** How many of them `lines` hold: a private key or an address of a kit, with 0x or without and in any
 *  letter case, and three words of a phrase that follow each other. A number, so that a test that
 *  fails prints none of them. */
function leaks(lines: readonly string[]): number {
  const text = lines.join("\n").toLowerCase();
  const words = ` ${text.replace(/\\[a-z]/g, " ").replace(/[^a-z]+/g, " ")} `;
  const threes = secrets.phrases.flatMap((phrase) => {
    const list = phrase.split(" ");
    return list.slice(2).map((_, i) => ` ${list.slice(i, i + 3).join(" ")} `);
  });
  const hexes = [...secrets.keys.map(privateKeyOf), ...secrets.kitAddresses].map(bare);
  return (
    hexes.filter((hex) => text.includes(hex)).length +
    threes.filter((three) => words.includes(three)).length
  );
}

// ── The two stories ───────────────────────────────────────────────────────────────────────────

/** A founder signed in, with the wallets kept for their companies, in order: none for one who signs in
 *  with a wallet of their own. */
interface Founder extends TestFounder {
  kept: PrivateKeyAccount[];
}
/** A company created at its door: its quote, and the account it was born with. */
interface Company {
  companyId: string;
  // biome-ignore lint/suspicious/noExplicitAny: signed as it is served.
  quote: any;
  account: GuardianAccountRow;
}

const founderFrom = (
  key: PrivateKeyAccount,
  kept: PrivateKeyAccount[],
  body: Pick<Founder, "token" | "accountId">,
): Founder => ({
  key,
  kept,
  token: body.token,
  accountId: body.accountId,
  caller: { accountId: body.accountId, wallet: key.address },
});

/** The sign-up breaks off once the founder's account was made: the page is closed, and the answer goes
 *  nowhere. The founder then signs in with the first wallet of that account. */
async function comesBackWithFaceId({ h }: Server, { passkeys }: Outside): Promise<Founder> {
  const code = h.invite();
  const passkey = passkeyFor(await h.challenge(code));
  passkeys.loseAnswer();
  expect((await h.register(passkey, code)).status).toBe(503);
  const nothing = ["accounts", "auth_sessions", "reserved_owner_wallets"].map(h.count);
  expect(nothing).toEqual([0, 0, 0]);

  const [org] = passkeys.orgs.values();
  const [key, ...kept] = org?.keys ?? [];
  if (org === undefined || key === undefined) throw new Error("no account was made");
  const { status, body } = await h.signIn(key, { subOrganizationId: org.id });
  expect(status).toBe(200);
  expect(h.sign_ins()).toMatchObject([{ state: "ready", account_id: body.accountId }]);
  expect([h.count("reserved_owner_wallets"), kept.length]).toEqual([4, 4]);
  expect([passkeys.calls("createSubOrganization"), passkeys.orgs.size]).toEqual([1, 1]);
  return founderFrom(key, kept, body);
}

/** An operator puts the founder's wallet on the access list, and the founder signs in with it. */
async function signsInWithTheirOwn({ h }: Server, { clock }: Outside): Promise<Founder> {
  const key = newKey();
  h.accessList.add({
    address: key.address,
    label: "pilot-b",
    operator: "op-a",
    osUser: "os-a",
    at: clock.ms,
  });
  const { status, body } = await h.signIn(key);
  expect(status).toBe(200);
  return founderFrom(key, [], body);
}

function story(p: {
  who: string;
  arrives: { title: string; run: (s: Server, o: Outside) => Promise<Founder> };
  /** The wallet that owns the account of the founder's first company, and of the second. */
  owners: (who: Founder) => [Address, Address];
  /** What the node does with the first creation. */
  firstSend: { title: string; sends: "refused" | "lost" };
  second: string;
  onChain: string;
}) {
  describe(p.who, () => {
    let outside: Outside;
    let s: Server;
    let who: Founder;
    let kit: TestKit;
    let nonce: number;
    let dropped: Company;
    let a: Company;
    let b: Company;

    beforeAll(async () => {
      outside = {
        file: join(mkdtempSync(join(dir, "db-")), "founder.db"),
        clock: { ms: Date.now() },
        passkeys: fakeFounderTurnkey(),
        fees: fakeChain(),
      };
      node.sends = "land";
      node.handed.length = 0;
      signed = 0;
      nonce = await relayNonce();
      s = await start(outside);
    });
    afterAll(() => s?.h.close());

    /** The clock goes on `n` minutes, and the sweeper ticks at each. */
    async function minutes(n: number): Promise<void> {
      for (let i = 0; i < n; i += 1) {
        outside.clock.ms += MINUTE;
        await s.tick();
      }
    }
    const rowOf = ({ account }: Company): GuardianAccountRow => {
      const row = s.h.founder.guardianAccounts.find(account.guardianAccountId);
      if (row === undefined) throw new Error("the account's row is gone");
      return row;
    };
    const sendsOf = ({ account }: Company) => s.sends.list(account.guardianAccountId);
    const codeAt = (address: Address) => pub.getCode({ address });
    const get = async (path: string) => (await s.h.get(path, who.token)).body;
    /** The account as the founder reads it. */
    const viewOf = async ({ account }: Company) =>
      (await get("/founder/guardian-accounts")).accounts.find(
        (view: { id: string }) => view.id === account.guardianAccountId,
      );
    const statusOf = ({ companyId }: Company) =>
      s.h.db.prepare("SELECT status FROM companies WHERE company_id = ?").pluck().get(companyId);

    let made = 0;
    /** The founder creates a company at its door: it owes its fee, and has a planned account. */
    async function create(): Promise<Company> {
      made += 1;
      const party = await s.k.post(who, "/formation-party", { synthetic: true });
      expect(party.status).toBe(201);
      const { status, body } = await s.k.post(who, "/companies", {
        partyId: party.body.partyId,
        names: [`Example Works ${made}`, `Example Labs ${made}`, `Example Studio ${made}`],
        businessPurpose: "Operating software agents.",
        industryLabel: DEFAULT_INDUSTRY,
        synthetic: true,
        for: "legal_body",
      });
      expect(status).toBe(201);
      const { companyId, guardianAccount, payment } = body;
      const account = guardianAccountInUse(s.h.founder.guardianAccounts, companyId);
      if (account === undefined) throw new Error("the company has no account");
      expect([account.address, account.state]).toEqual([guardianAccount, "planned"]);
      const company = { companyId, quote: payment.typedData, account };
      expect(statusOf(company)).toBe("draft");
      return company;
    }
    /** The founder signs the quote as it was served, and the payment settles. */
    async function pay(company: Company): Promise<void> {
      const { status, body } = await s.k.post(
        who,
        `/companies/${company.companyId}/payment/settle`,
        {
          signature: await who.key.signTypedData(company.quote),
          from: who.key.address,
        },
      );
      expect([status, body.status]).toEqual([200, "settled"]);
      expect(statusOf(company)).toBe("ready");
    }
    /** Created, and what the chain holds is what was planned, for us and for the founder. */
    async function expectCreated(company: Company, txHash: Hex): Promise<void> {
      const row = rowOf(company);
      expect([row.state, row.createTxHash, row.outOfUseAt]).toEqual(["created", txHash, null]);
      const reading = await s.accountChain.read(row.address);
      const plan = { owner: company.account.owner, kit: company.account.kitAddress };
      expect(differencesFromPlan(contracts, plan, reading)).toEqual([]);
      expect(
        await get(`/founder/guardian-accounts/${row.guardianAccountId}/reading`),
      ).toMatchObject({
        asPlanned: true,
        reading: { owners: [company.account.owner] },
      });
      expect(await viewOf(company)).toMatchObject({
        state: "created",
        inUse: true,
        companyId: company.companyId,
      });
    }

    test(p.arrives.title, async () => {
      who = await p.arrives.run(s, outside);
      secrets.keys.push(who.key, ...who.kept);
      recordHuman(new SqliteWorldStore(s.h.db), who.accountId, who.accountId, outside.clock.ms);
    });

    test("the hundred addresses of one phrase are kept, and the account of the first company is planned", async () => {
      const { phrase, keys } = newPhrase();
      kit = kitOf(keys);
      secrets.phrases.push(phrase);
      secrets.keys.push(...keys);
      secrets.kitAddresses.push(...kit.addresses);
      expect(mnemonicToAccount(phrase, { addressIndex: 99 }).address).toBe(kit.addresses[99]);

      const served = await s.k.post(who, "/founder/kit/message", { addressesHash: kit.hash });
      expect(served.status).toBe(200);
      const { typedData, issuedAt } = served.body;
      const { status, body } = await s.k.post(who, "/founder/kit", {
        addresses: kit.addresses,
        signatures: await Promise.all(keys.map((key) => key.signTypedData(typedData))),
        issuedAt,
        signature: await who.key.signTypedData(typedData),
      });
      expect(status).toBe(201);
      expect(body).toMatchObject({
        kit: { size: 100, used: 1 },
        planned: { state: "planned", owner: p.owners(who)[0], companyId: null },
      });
    });

    test("a company dropped before it is paid for gives back its wallet and its address of the kit", async () => {
      dropped = await create();
      expect([dropped.account.owner, dropped.account.kitIndex]).toEqual([p.owners(who)[0], 0]);
      const abandoned = await s.k.post(who, `/companies/${dropped.companyId}/abandon`);
      expect([abandoned.status, statusOf(dropped)]).toEqual([204, "abandoned"]);
      expect(rowOf(dropped).outOfUseAt).toBeNull();
      await s.tick();
      expect(rowOf(dropped).outOfUseAt).toBe(outside.clock.ms);
    });

    test("the next company takes both, at another address, and nothing is on chain while it is not paid for", async () => {
      a = await create();
      expect([a.account.owner, a.account.kitIndex]).toEqual([p.owners(who)[0], 0]);
      expect(a.account.kitAddress).toBe(kit.addresses[0]);
      expect(a.account.address).not.toBe(dropped.account.address);
      await minutes(2);
      expect(await codeAt(a.account.address)).toBeUndefined();
      expect([signed, node.handed.length, await relayNonce()]).toEqual([0, 0, nonce]);
      expect(await viewOf(a)).toMatchObject({ state: "planned", companyId: a.companyId });
    });

    test(p.firstSend.title, async () => {
      node.sends = p.firstSend.sends;
      await pay(a);
      await s.tick();
      const [send, ...more] = sendsOf(a);
      expect(more).toEqual([]);
      expect([signed, send?.nonce, send?.deadAt]).toEqual([1, nonce, null]);
      expect(node.handed).toEqual([send?.rawTx]);
      const left = p.firstSend.sends === "lost" ? outside.clock.ms : null;
      expect(send?.lastBroadcastAt).toBe(left);
      expect(await codeAt(a.account.address)).toBeUndefined();
      expect(await relayNonce()).toBe(nonce);
      expect(await viewOf(a)).toMatchObject({ state: "creating" });
    });

    test("the server that comes back sends those very bytes, signs nothing, and reads the account as it was planned", async () => {
      const stored = sendsOf(a);
      const [{ txHash, rawTx }] = stored as [(typeof stored)[number]];
      s.h.close();
      resetSenderNonces();
      node.sends = "land";
      s = await start(outside);
      expect(sendsOf(a)).toEqual(stored);

      // Bytes the node took may still land for ten minutes: they are looked at, and nothing is sent.
      // Bytes it refused never left, and wait for nothing.
      if (p.firstSend.sends === "lost") {
        await minutes(9);
        expect([signed, node.handed.length, await relayNonce()]).toEqual([1, 1, nonce]);
      }
      await minutes(1);
      expect([signed, node.handed]).toEqual([1, [rawTx, rawTx]]);
      expect(await relayNonce()).toBe(nonce + 1);
      // On chain, and not counted before it is read.
      expect((await pub.getTransactionReceipt({ hash: txHash })).status).toBe("success");
      expect(rowOf(a).state).toBe("planned");
      await minutes(1);
      await expectCreated(a, txHash);
      expect([signed, sendsOf(a).length, node.handed.length]).toEqual([1, 1, 2]);
    });

    test(p.second, async () => {
      const kept = await get("/founder/kit");
      expect(kept).toMatchObject({ kept: true, addressesHash: kit.hash, used: 1 });
      // The session and the kit are those of before the restart: no door that writes either is called.
      b = await create();
      expect([b.account.owner, b.account.kitIndex]).toEqual([p.owners(who)[1], 1]);
      expect(b.account.kitAddress).toBe(kit.addresses[1]);
      await pay(b);
      await s.tick();
      const [send, ...more] = sendsOf(b);
      if (send === undefined) throw new Error("nothing was sent");
      expect([more, send.nonce]).toEqual([[], nonce + 1]);
      await minutes(1);
      await expectCreated(b, send.txHash);
      expect(await get("/founder/kit")).toEqual({ ...kept, used: 2 });
    });

    test(p.onChain, async () => {
      const [one, two] = [a.account, b.account];
      const each = (of: keyof GuardianAccountRow) => new Set([one[of], two[of]]).size;
      const ownersInAll = new Set(p.owners(who)).size;
      const apart = ["address", "kitAddress", "kitIndex", "saltNonce"] as const;
      expect(apart.map(each)).toEqual([2, 2, 2, 2]);
      expect(each("owner")).toBe(ownersInAll);

      const [onA, onB] = await Promise.all(
        [a, b].map((company) => leftBy(rowOf(company).createTxHash as Hex)),
      );
      if (onA === undefined || onB === undefined) throw new Error("nothing was left");
      // Every address of the founder: the wallet that signs in, those kept, the hundred, the accounts.
      const founders = [
        ...[who.key, ...who.kept].map((key) => key.address),
        ...kit.addresses,
        ...[dropped, a, b].map((company) => company.account.address),
      ];
      const own = (row: GuardianAccountRow) => [row.owner, row.kitAddress, row.address];
      // The same look finds an owner in its own creation, where it has no 0x and no capital.
      expect(named(bare(onA.tx.input), [one.owner])).toEqual([one.owner]);
      expect(named(onA.all, founders)).toEqual(own(one));
      expect(named(onB.all, founders)).toEqual(own(two));
      const shared = named(onA.all, founders).filter((x) => named(onB.all, founders).includes(x));
      expect(shared).toEqual(ownersInAll === 1 ? [who.key.address] : []);
    });

    test("the relay sent two creations, and nothing else", async () => {
      expect([signed, s.h.count("guardian_account_sends")]).toEqual([2, 2]);
      expect(await relayNonce()).toBe(nonce + 2);
      const both = await Promise.all([a, b].map((c) => leftBy(rowOf(c).createTxHash as Hex)));
      expect(
        both.map(({ tx, status }) => [
          getAddress(tx.from),
          tx.to && getAddress(tx.to),
          tx.nonce,
          status,
        ]),
      ).toEqual(
        [nonce, nonce + 1].map((n) => [relayKey.address, contracts.proxyFactory, n, "success"]),
      );
      expect(await codeAt(dropped.account.address)).toBeUndefined();
    });

    test("no wallet kept for a company and no address of the kit signs in, and the founder still does", async () => {
      const opened = () => ["accounts", "auth_sessions"].map(s.h.count);
      const before = opened();
      const refused = [
        ...who.kept.map((key) => [key, "owner_wallet_does_not_sign_in"] as const),
        [kit.keys[0], "kit_address_does_not_sign_in"] as const,
        [kit.keys[1], "kit_address_does_not_sign_in"] as const,
      ];
      for (const [key, code] of refused)
        expect(await s.h.signIn(key as PrivateKeyAccount)).toEqual({
          status: 403,
          body: { error: { code, message: LEGAL_BODY_SENTENCES[code] } },
        });
      expect(opened()).toEqual(before);
      const { status, body } = await s.h.signIn(who.key);
      expect([status, body.accountId]).toEqual([200, who.accountId]);
    });

    test("whoever asks for a company's account is given the same one", () => {
      const inUse = () => guardianAccountInUse(s.h.founder.guardianAccounts, a.companyId);
      expect(inUse()).toEqual(rowOf(a));
      expect(inUse()).toEqual(inUse());
      expect(inUse()?.address).toBe(a.account.address);
    });
  });
}

story({
  who: "a founder who signs in with Face ID",
  arrives: {
    title:
      "a sign-up that broke off once the founder's account was made is finished by a sign-in, and no second one is made",
    run: comesBackWithFaceId,
  },
  owners: ({ kept }) => kept.slice(0, 2).map((key) => key.address) as [Address, Address],
  firstSend: {
    title:
      "once it is paid for, one tick signs the creation and stores it, and the node refuses it",
    sends: "refused",
  },
  second:
    "a second company needs no new kit: another wallet owns its account, and another address of the kit protects it",
  onChain:
    "neither creation names a wallet, an address of the kit or the account of the other company",
});

story({
  who: "a founder who signs in with a wallet of their own",
  arrives: {
    title: "a wallet on the access list signs in",
    run: signsInWithTheirOwn,
  },
  owners: ({ key }) => [key.address, key.address],
  firstSend: {
    title:
      "once it is paid for, one tick signs the creation and stores it, and the node takes it and loses it",
    sends: "lost",
  },
  second:
    "a second company needs no new kit: the same wallet owns its account, and another address of the kit protects it",
  onChain:
    "on chain the two companies share the founder's wallet, and no address of the kit and no account",
});

describe("the lines of both stories, the restarts included", () => {
  test("none is critical, and the only warnings are the sign-up that broke off and the send the node refused", () => {
    const lines = ear.lines.map((line) => JSON.parse(line));
    expect(lines.filter((line) => line.severity !== undefined)).toEqual([]);
    const warnings = lines.filter((line) => line.level !== undefined && line.level !== "info");
    expect(warnings.map((line) => [line.opslog, line.level])).toEqual([
      ["founder_check_unavailable", "warn"],
      ["guardian_account_send_failed", "warn"],
    ]);
  });

  test("none holds three words of a phrase, a private key or an address of a kit", () => {
    const events = ear.lines.flatMap((line) => /"opslog":"(\w+)"/.exec(line)?.[1] ?? []);
    const times = (event: string) => events.filter((e) => e === event).length;
    // They are the lines of the whole run: each story's, from before its restart and from after.
    expect([
      times("guardian_account_send_failed"),
      times("guardian_account_creation_sent"),
      times("guardian_account_created"),
    ]).toEqual([1, 4, 4]);
    expect([secrets.phrases.length, secrets.keys.length, secrets.kitAddresses.length]).toEqual([
      2, 207, 200,
    ]);
    expect(leaks(ear.lines)).toBe(0);

    // The same look finds each of them, however it is written.
    const [phrase = ""] = secrets.phrases;
    const [, , , , , , key] = secrets.keys;
    const [address = ""] = secrets.kitAddresses;
    const list = phrase.split(" ");
    const planted = [
      JSON.stringify({ words: list.slice(4, 7) }),
      `failed: ${list.slice(0, 3).join("\n")}`,
      key === undefined ? "" : bare(privateKeyOf(key)).toUpperCase(),
      `{"kit":"${address}"}`,
      bare(address),
    ];
    expect(planted.map((line) => leaks([...ear.lines, line]))).toEqual([1, 1, 1, 1, 1]);
  });
});
