/**
 * A company's guardian account created on chain by our relay: when it is, what is signed for it,
 * what a pass that breaks off leaves, and what makes a row `created`. The platform pays for each
 * creation, so a signature is asked for once the company is cleared and never twice for one
 * account; and only the chain says that an account is there.
 *
 * The database, the tables' rules and the founders are the real ones; the chain and the platform's
 * key are in memory (`helpers/accountCreationFakes.ts`).
 */
import { type Address, decodeFunctionData, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  type DirectCall,
  DirectCallOutOfGasError,
  DirectCallRevertedError,
} from "../../src/adapters/arc/directCall";
import { resetSenderNonces, withSenderLock } from "../../src/adapters/arc/senderLock";
import { abandonFormedCompany } from "../../src/formation/abandonFormed";
import {
  ACCOUNT_CREATE_GAS_CEILING,
  ACCOUNT_CREATE_MAX_FEE_WEI,
  ACCOUNT_REBROADCAST_AFTER_MS,
  ACCOUNT_SENDS_PER_ROW_PER_DAY,
  type AccountCreationDeps,
  companyCleared,
  settleDueAccounts,
  settleGuardianAccount,
} from "../../src/founder/accountCreation";
import { guardianAccountInUse, planGuardianAccount } from "../../src/founder/guardianAccounts";
import {
  createAccountCall,
  guardianAccountInitializer,
  proxyFactoryAbi,
} from "../../src/guardianAccount/safeAccount";
import { CUSTOMER_PROVIDER } from "../../src/legalBody/provider";
import { alertOf } from "../../src/observability/criticalAlerts";
import {
  type CompanyCheckResult,
  SqliteCompanyCheckRepository,
} from "../../src/persistence/companyCheckRepository";
import {
  type CompanyStatus,
  SqliteCompanyRepository,
} from "../../src/persistence/companyRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import type { GuardianAccountRow } from "../../src/persistence/guardianAccountRepository";
import { SqliteGuardianAccountSendRepository } from "../../src/persistence/guardianAccountSendRepository";
import { abandonFormation } from "../../src/workflow/formationStep";
import {
  ESTIMATE,
  type FakeAccountNode,
  RELAY,
  fakeAccountNode,
} from "../helpers/accountCreationFakes";
import { type FounderHarness, deferred, founderHarness } from "../helpers/founderFakes";
import { KIT_CHAIN, type TestFounder, founderKits, kit } from "../helpers/founderKits";
import { appendCheck } from "../helpers/legalBodyFixtures";
import { clearScreening, clearedAtDoor } from "../helpers/screeningFixtures";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let h: FounderHarness;
let k: ReturnType<typeof founderKits>;
let n: FakeAccountNode;
let deps: AccountCreationDeps;
let companies: SqliteCompanyRepository;
let checks: SqliteCompanyCheckRepository;

function start(p: Parameters<typeof founderHarness>[0] = {}) {
  h = founderHarness({ invitationRequired: false, ...p });
  k = founderKits(h);
  h.founder.planBucket = () => ({ take: () => true });
  n = fakeAccountNode(KIT_CHAIN);
  companies = new SqliteCompanyRepository(h.db);
  checks = new SqliteCompanyCheckRepository(h.db);
  deps = {
    accounts: h.founder.guardianAccounts,
    sends: new SqliteGuardianAccountSendRepository(h.db),
    companies,
    checks,
    chain: n.chain,
    relay: n.relay,
    chainId: KIT_CHAIN,
    offered: () => h.gate.offered,
    maxCreatesPerDay: 20,
    screening: h.founder.screening,
    transaction: (fn) => h.db.transaction(fn).immediate(),
  };
}
beforeEach(() => {
  resetSenderNonces();
  start();
});
afterEach(() => h.close());

/** The kit of a founder, kept without its doors: a hundred signatures are another file's subject. */
function keepKit(who: TestFounder, i = 0): void {
  const { hash, addresses } = kit(i);
  h.founder.kits.keep({
    accountId: who.accountId,
    addressesHash: hash,
    addresses,
    at: h.clock.ms,
  });
}
const rowOf = (id: string): GuardianAccountRow => {
  const row = h.founder.guardianAccounts.find(id);
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
};
const clear = (who: TestFounder, address: Address) =>
  clearedAtDoor(h.founder.screening, who.accountId, [{ kind: "wallet", address }]);

/** What a check writes when it finds a subject of the founder's account on a list. */
const holdFounder = (who: TestFounder) =>
  h.founder.screening.repo.appendScreened({
    tenantId: who.accountId,
    kind: "company_name",
    key: "example works",
    moment: "door",
    provider: "sandbox",
    providerScope: null,
    result: "hit",
    matches: [],
    partial: false,
    environment: "production",
    at: h.clock.ms,
  });

interface Bound {
  who: TestFounder;
  id: string;
  companyId: string;
}
/** The founder's next account, bound to a new company, with its owner's clear verdict. */
function bindNext(who: TestFounder, status: CompanyStatus = "ready"): Bound {
  const row = planGuardianAccount(h.founder, who.caller, h.clock.ms);
  const companyId = k.company(who.accountId, status);
  expect(h.founder.guardianAccounts.bind(row.guardianAccountId, companyId, h.clock.ms)).toBe(true);
  clear(who, row.owner);
  return { who, id: row.guardianAccountId, companyId };
}
/** A founder with a kit and a wallet of their own, and the account of their company. */
async function bound(status: CompanyStatus = "ready", i = 0): Promise<Bound> {
  const who = await k.ownWallet();
  keepKit(who, i);
  return bindNext(who, status);
}
const settle = (id: string) => settleGuardianAccount(deps, rowOf(id), h.clock.ms);
const tick = (limit = 5) => settleDueAccounts(deps, h.clock.ms, limit);
const due = () => deps.accounts.listDue(KIT_CHAIN, h.clock.ms, 50).map((r) => r.guardianAccountId);
const sends = () => k.rows("guardian_account_sends");
const inMs = (id: string) => rowOf(id).nextCheckAt - h.clock.ms;
const critical = () => h.lines.filter((line) => line.severity === "CRITICAL");
/** The accounts a line was written for, in the order of the lines. */
const told = (event: string) => h.linesOf(event).map((line) => line.guardianAccountId);
/** The next creation of the relay is refused by the node. */
const failSends = (err: Error = new Error("the node did not answer")) => {
  n.before.sendRawDirectCall = () => {
    throw err;
  };
};

/** A company its owner declared, bound to the founder's next account. */
function bindDeclared(who: TestFounder, results: CompanyCheckResult[] = []): Bound {
  const made = bindNext(who);
  h.db
    .prepare("UPDATE companies SET provider = ? WHERE company_id = ?")
    .run(CUSTOMER_PROVIDER, made.companyId);
  for (const result of results) appendCheck(checks, made.companyId, result);
  return made;
}

/** The two ways a company is abandoned once it is paid: by its founder, and by the sweeper or an
 *  operator's own process after a filing that was refused. */
const ABANDONS: [string, (b: Bound) => void][] = [
  [
    "by its founder",
    ({ who, companyId }) =>
      abandonFormedCompany(
        {
          companies,
          parties: new SqliteFormationPartyRepository(h.db),
          requests: new SqliteFormationRepository(h.db),
          transaction: (fn) => h.db.transaction(fn)(),
        },
        who.accountId,
        companyId,
      ),
  ],
  [
    "after its filing failed",
    ({ companyId }) => {
      const requests = new SqliteFormationRepository(h.db);
      requests.claimAllSteps(companyId);
      requests.transition(companyId, "create_provider", "pending", "failed", { error: "refused" });
      expect(
        abandonFormation(requests, companies, companyId, "operator abandon", {
          transaction: (fn) => h.db.transaction(fn)(),
        }),
      ).toBe(true);
    },
  ],
];

// ---------------------------------------------------------------------------------------------
// The company is cleared
// ---------------------------------------------------------------------------------------------

describe("a company is cleared", () => {
  /** What the latest check may be, after others that no longer count. */
  const HISTORIES: CompanyCheckResult[][] = [
    [],
    ["passed"],
    ["failed"],
    ["passed", "failed"],
    ["failed", "passed"],
    ["passed", "revoked"],
    ["passed", "revoked", "reinstated"],
    ["passed", "revoked", "reinstated", "passed"],
  ];

  test("one we form: ready, and its latest check is no revocation; a declared one: its latest check passed; an abandoned one never. The list of the due rows says the same, and has every row with a creation on its way", async () => {
    const who = await k.ownWallet();
    keepKit(who);
    for (const provider of ["doola", CUSTOMER_PROVIDER])
      for (const status of ["draft", "ready", "abandoned"] as const)
        for (const history of HISTORIES) {
          const latest = history.at(-1);
          const expected =
            status !== "abandoned" &&
            (provider === CUSTOMER_PROVIDER
              ? latest === "passed"
              : status === "ready" && latest !== "revoked");
          const { id, companyId } = bindNext(who);
          const sent = k.send(id);
          for (const result of history) appendCheck(checks, companyId, result);
          h.db
            .prepare("UPDATE companies SET provider = ?, status = ? WHERE company_id = ?")
            .run(provider, status, companyId);
          const what = `${provider} ${status} ${history.join(",")}`;
          expect(companyCleared(deps, companyId), what).toBe(expected);
          expect(due(), `${what}, sent`).toEqual([id]);
          k.dead(sent);
          // A row of an abandoned company is in the list too: it is put away there.
          expect(due(), what).toEqual(expected || status === "abandoned" ? [id] : []);
          k.putAway(id);
        }
    expect(companyCleared(deps, "co_none")).toBe(false);
  });

  test("a company nobody paid for costs no pass and no schedule: paid three hours later, its account is sent at the next tick", async () => {
    const { id, companyId } = await bound("draft");
    const before = rowOf(id);
    for (let i = 0; i < 6; i += 1) {
      h.clock.ms += HOUR / 2;
      await tick();
      expect(await settle(id)).toBe("waiting");
    }
    expect(rowOf(id)).toEqual(before);
    expect([n.sent, n.calls().filter((call) => call !== "read")]).toEqual([[], []]);
    companies.setStatus(companyId, "draft", "ready");
    await tick();
    expect(n.sent).toHaveLength(1);
  });

  test("a declared company's account is sent only once its check passed", async () => {
    const who = await k.ownWallet();
    keepKit(who);
    const { id, companyId } = bindDeclared(who);
    await tick();
    expect(await settle(id)).toBe("waiting");
    appendCheck(checks, companyId, "failed");
    await tick();
    expect(await settle(id)).toBe("waiting");
    expect(n.sent).toEqual([]);
    appendCheck(checks, companyId, "passed");
    await tick();
    expect(n.sent).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// The creation
// ---------------------------------------------------------------------------------------------

describe("the creation", () => {
  test("is estimated, then prepared, then signed, then stored, then sent, and only the last three hold the send lock", async () => {
    const { id } = await bound();
    const seen: unknown[] = [];
    n.before.signDirectCall = () => seen.push(sends());
    n.before.sendRawDirectCall = () => seen.push(sends());
    expect(await settle(id)).toBe("sent");
    expect(n.asked).toEqual([
      { call: "read", locked: false },
      { call: "estimateDirectCall", locked: false },
      { call: "prepareDirectCall", locked: false },
      { call: "signDirectCall", locked: true },
      { call: "sendRawDirectCall", locked: true },
    ]);
    const stored = {
      tx_hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      guardian_account_id: id,
      nonce: 5,
      raw_tx: n.sent[0],
      gas: Number((ESTIMATE * 125n) / 100n),
      signed_at: h.clock.ms,
      last_broadcast_at: null,
      dead_at: null,
    };
    // Nothing is stored at the signature; the whole row is, before the bytes leave.
    expect(seen).toEqual([[], [stored]]);
    expect(sends()).toEqual([{ ...stored, last_broadcast_at: h.clock.ms }]);
    // Signed is not created.
    expect(rowOf(id)).toMatchObject({ state: "planned", createdAt: null, outOfUseAt: null });
    expect(inMs(id)).toBe(MINUTE);
    expect(h.lines).toEqual([
      {
        opslog: "guardian_account_creation_sent",
        at: expect.any(String),
        level: "info",
        guardianAccountId: id,
        txHash: sends()[0]?.tx_hash,
      },
    ]);
  });

  test("is the call the row's owner, kit address and salt give, to the factory", async () => {
    const { id } = await bound();
    await settle(id);
    const { owner, kitAddress, saltNonce } = rowOf(id);
    const initializer = guardianAccountInitializer(n.table, { owner, kit: kitAddress });
    const [call] = n.signed;
    expect(call).toMatchObject(createAccountCall(n.table, initializer, BigInt(saltNonce)));
    expect(decodeFunctionData({ abi: proxyFactoryAbi, data: call?.data ?? "0x" }).args).toEqual([
      n.table.safeSingleton,
      initializer,
      BigInt(saltNonce),
    ]);
    // What the prepared transaction carries is what was simulated: nobody can write into it.
    const carried = n.prepared[0]?.call as DirectCall;
    expect(() => Object.assign(carried, { to: RELAY })).toThrow(TypeError);
    expect(() => Object.assign(carried, { data: "0xdead" })).toThrow(TypeError);
  });

  test("the chain shows the account: created, with the block it was read at and our transaction, and its address is asked about at once", async () => {
    const { id, who } = await bound();
    await settle(id);
    const hash = sends()[0]?.tx_hash as `0x${string}`;
    const row = rowOf(id);
    const from = n.create(row);
    n.receipts.set(hash, "success");
    const block = n.nextBlock();
    expect(block).toBeGreaterThan(from);
    h.clock.ms += MINUTE;
    await tick();
    expect(rowOf(id)).toEqual({
      ...row,
      state: "created",
      createdAt: h.clock.ms,
      createdBlock: Number(block),
      createTxHash: hash,
      codeSeenAt: h.clock.ms,
    });
    expect(h.linesOf("guardian_account_created")).toEqual([
      {
        opslog: "guardian_account_created",
        at: expect.any(String),
        level: "info",
        guardianAccountId: id,
        txHash: hash,
      },
    ]);
    expect(
      h.founder.screening.repo.latestScreened(
        { tenantId: who.accountId, kind: "wallet", key: row.address },
        "production",
      ),
    ).toMatchObject({ moment: "recheck", at: h.clock.ms, result: "clear" });
    // And that is the end of it: nothing more is read or sent, asked for or not.
    const asked = n.asked.length;
    h.clock.ms += HOUR;
    expect(due()).toEqual([]);
    await tick();
    expect(await settle(id)).toBe("created");
    expect([n.asked.length, n.sent.length]).toEqual([asked, 1]);
  });

  test("a receipt creates nothing: the row waits until the account is read as planned", async () => {
    const { id } = await bound();
    await settle(id);
    n.receipts.set(sends()[0]?.tx_hash as `0x${string}`, "success");
    h.clock.ms += MINUTE;
    expect(await settle(id)).toBe("waiting");
    expect(rowOf(id).state).toBe("planned");
  });

  test("somebody else created the very account first: it is created, with no transaction of ours and nothing sent", async () => {
    const { id } = await bound();
    n.create(rowOf(id));
    expect(await settle(id)).toBe("created");
    expect(rowOf(id)).toMatchObject({ state: "created", createTxHash: null });
    expect(n.calls()).toEqual(["read"]);
    expect(h.lines).toEqual([
      {
        opslog: "guardian_account_created",
        at: expect.any(String),
        level: "info",
        guardianAccountId: id,
      },
    ]);
  });

  test("somebody else created it while ours was on its way: ours is not the one that did", async () => {
    const { id } = await bound();
    await settle(id);
    n.create(rowOf(id));
    n.receipts.set(sends()[0]?.tx_hash as `0x${string}`, "reverted");
    expect(await settle(id)).toBe("created");
    expect(rowOf(id).createTxHash).toBeNull();
  });

  test("another process puts the row away while the chain is read: it is not created over that", async () => {
    const { id } = await bound();
    n.create(rowOf(id));
    n.before.read = () => deps.accounts.putOutOfUse(id, h.clock.ms);
    expect(await settle(id)).toBe("out_of_use");
    expect(rowOf(id)).toMatchObject({ state: "planned", createdAt: null, outOfUseAt: h.clock.ms });
  });

  test("another process marks it created while the chain is read: what that one wrote stays", async () => {
    const { id } = await bound();
    n.create(rowOf(id));
    const theirs = { at: h.clock.ms - 1, block: 7, txHash: null, outOfUse: false };
    n.before.read = () => deps.accounts.markCreated(id, theirs);
    expect(await settle(id)).toBe("created");
    expect(rowOf(id)).toMatchObject({ createdAt: theirs.at, createdBlock: 7 });
    expect(h.linesOf("guardian_account_created")).toEqual([]);
  });

  test("a row that changed since it was listed is read again before anything is asked", async () => {
    const { id } = await bound();
    const listed = rowOf(id);
    deps.accounts.putOutOfUse(id, h.clock.ms);
    expect(await settleGuardianAccount(deps, listed, h.clock.ms)).toBe("out_of_use");
    expect(n.asked).toEqual([]);
  });

  test("the contracts not verified: nothing is read, and the row keeps its schedule", async () => {
    const { id } = await bound();
    const before = rowOf(id);
    h.gate.offered = false;
    expect(await settle(id)).toBe("waiting");
    await tick();
    expect([rowOf(id), n.asked]).toEqual([before, []]);
    h.gate.offered = true;
    await tick();
    expect(n.sent).toHaveLength(1);
  });

  test("a row no company has, or of another chain, is not worked on", async () => {
    const who = await k.ownWallet();
    keepKit(who);
    const row = planGuardianAccount(h.founder, who.caller, h.clock.ms);
    expect(await settle(row.guardianAccountId)).toBe("waiting");
    const { id } = bindNext(who);
    deps.chainId = KIT_CHAIN + 1;
    expect(await settle(id)).toBe("waiting");
    expect([n.asked, deps.accounts.listDue(KIT_CHAIN + 1, h.clock.ms, 5)]).toEqual([[], []]);
  });

  test("two passes at once sign one creation", async () => {
    const { id } = await bound();
    expect((await Promise.all([settle(id), settle(id)])).sort()).toEqual(["sent", "waiting"]);
    expect([n.signed.length, sends().length]).toEqual([1, 1]);
  });
});

describe("an account that is not as planned", () => {
  test.each([
    [
      "two add-ons",
      { modules: ["m", "n"].map((_, i) => getAddress(`0x${`${i + 1}`.repeat(40)}`)) },
      ["modules"],
    ],
    ["another owner", { owners: [getAddress(`0x${"3".repeat(40)}`)] }, ["owners"]],
    ["other code", { codeHash: `0x${"4".repeat(64)}` as const }, ["other_code"]],
  ])(
    "%s: the row stays planned, one critical line says what differs, and it is looked at an hour later",
    async (_, change, differences) => {
      const { id } = await bound();
      n.create(rowOf(id), change);
      expect(await settle(id)).toBe("not_as_planned");
      expect(rowOf(id)).toMatchObject({ state: "planned", outOfUseAt: null });
      expect(inMs(id)).toBe(HOUR);
      expect(h.lines).toEqual([
        {
          opslog: "guardian_account_not_as_planned",
          at: expect.any(String),
          level: "error",
          severity: "CRITICAL",
          guardianAccountId: id,
          code: differences.join("."),
          differences,
        },
      ]);
      expect(n.calls()).toEqual(["read"]);
      // The same row an hour later is the same alert; another that differs in the same way is not.
      const [{ opslog, at, ...fields } = {} as Record<string, unknown>] = h.lines;
      expect(alertOf(opslog as string, fields)?.key).toBe(
        `guardian_account_not_as_planned|code=${differences.join(".")}|guardianAccountId=${id}`,
      );
    },
  );

  test("the alert says everything that differs, even all of it at once, and no address", async () => {
    const { id } = await bound();
    const other = getAddress(`0x${"3".repeat(40)}`);
    n.create(rowOf(id), {
      masterCopy: other,
      owners: [other],
      threshold: 2n,
      modules: [other],
      kits: [other],
      kitThreshold: 2n,
      guard: other,
      fallbackHandler: other,
    });
    await settle(id);
    const [{ opslog, at, ...fields } = {} as Record<string, unknown>] = h.lines;
    expect(alertOf(opslog as string, fields)?.detail).toEqual({
      code: "master_copy.owners.threshold.modules.kits.kit_threshold.guard.fallback_handler",
    });
  });

  test("when code was first read there is kept, whatever the reading shows, and only that once", async () => {
    const { id } = await bound();
    await settle(id);
    expect(rowOf(id).codeSeenAt).toBeNull();
    n.create(rowOf(id), { kits: [] });
    h.clock.ms += MINUTE;
    const seen = h.clock.ms;
    expect(await settle(id)).toBe("not_as_planned");
    expect(rowOf(id)).toMatchObject({ state: "planned", codeSeenAt: seen });
    h.clock.ms += HOUR;
    await settle(id);
    expect(rowOf(id).codeSeenAt).toBe(seen);
  });
});

// ---------------------------------------------------------------------------------------------
// What was sent
// ---------------------------------------------------------------------------------------------

describe("what was sent", () => {
  test("a send that fails leaves its row, and the next passes send the same bytes again until they leave: one creation in all", async () => {
    const { id } = await bound();
    failSends();
    expect(await settle(id)).toBe("sent");
    const [stored] = sends();
    expect(stored).toMatchObject({ last_broadcast_at: null, dead_at: null });
    expect(h.lines).toEqual([
      {
        opslog: "guardian_account_send_failed",
        at: expect.any(String),
        level: "warn",
        guardianAccountId: id,
        errorName: "Error",
      },
    ]);
    h.clock.ms += MINUTE;
    expect(await settle(id)).toBe("waiting");
    expect([sends(), inMs(id), n.sent.length]).toEqual([[stored], MINUTE, 2]);
    n.before.sendRawDirectCall = undefined;
    h.clock.ms += MINUTE;
    expect(await settle(id)).toBe("waiting");
    expect(n.sent).toEqual([stored?.raw_tx, stored?.raw_tx, stored?.raw_tx]);
    expect(sends()).toEqual([{ ...stored, last_broadcast_at: h.clock.ms }]);
    expect([n.signed.length, inMs(id)]).toEqual([1, MINUTE]);
    expect(n.asked.at(-1)).toEqual({ call: "sendRawDirectCall", locked: true });
    // Once they left they are sent again ten minutes later, and looked at every minute until then.
    for (let waited = MINUTE; waited < ACCOUNT_REBROADCAST_AFTER_MS; waited += MINUTE) {
      h.clock.ms += MINUTE;
      expect(await settle(id)).toBe("waiting");
      expect(inMs(id)).toBe(MINUTE);
    }
    h.clock.ms += MINUTE - 1;
    await settle(id);
    expect(n.sent).toHaveLength(3);
    h.clock.ms += 1;
    await settle(id);
    expect(n.sent).toHaveLength(4);
  });

  test.each(["already known", "transaction already imported", "nonce too low"])(
    "bytes that left once, and a node that answers '%s': no failure",
    async (words) => {
      const { id } = await bound();
      await settle(id);
      failSends(new Error(words));
      h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
      expect(await settle(id)).toBe("waiting");
      expect(sends()[0]?.last_broadcast_at).toBe(h.clock.ms);
      // They had left once: that is said once.
      expect(h.lines).toMatchObject([{ opslog: "guardian_account_creation_sent" }]);
    },
  );

  test("the first time, a node that has the bytes already is no failure either: they left", async () => {
    const { id } = await bound();
    failSends(new Error("already known"));
    await settle(id);
    expect(sends()[0]?.last_broadcast_at).toBe(h.clock.ms);
    expect(h.lines).toMatchObject([{ opslog: "guardian_account_creation_sent" }]);
  });

  test("the first time, a nonce that is spent is a failure: nothing says they left, and the next pass finds them dead and signs anew", async () => {
    const { id } = await bound();
    // Another process of ours took the nonce between the signature and the send, and the node says
    // so in the error's cause.
    n.before.sendRawDirectCall = () => {
      n.nextBlock(1);
      n.before.sendRawDirectCall = undefined;
      throw new Error("the send failed", { cause: new Error("nonce too low") });
    };
    expect(await settle(id)).toBe("sent");
    const [first] = sends();
    expect(first).toMatchObject({ last_broadcast_at: null, dead_at: null });
    expect(h.lines).toMatchObject([{ opslog: "guardian_account_send_failed" }]);
    h.clock.ms += MINUTE;
    expect(await settle(id)).toBe("sent");
    expect(sends().find((send) => send.tx_hash === first?.tx_hash)?.dead_at).toBe(h.clock.ms);
    expect(n.sent).toHaveLength(2);
    expect(n.signed.map((send) => send.nonce)).toEqual([5, 6]);
    expect(h.linesOf("guardian_account_creation_sent")).toMatchObject([
      { txHash: sends().find((send) => send.dead_at === null)?.tx_hash },
    ]);
  });

  test("a node that does not take them leaves the row as it was, with one line", async () => {
    const { id } = await bound();
    await settle(id);
    const before = sends();
    failSends();
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    expect(await settle(id)).toBe("waiting");
    expect([sends(), inMs(id)]).toEqual([before, MINUTE]);
    expect(h.linesOf("guardian_account_send_failed")).toHaveLength(1);
  });

  test("its nonce passed and no account is there, both read at the block of the reading: it is dead, and a new one is signed at once", async () => {
    const { id } = await bound();
    await settle(id);
    const [first] = sends();
    const block = n.nextBlock(1);
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    n.reads.length = 0;
    expect(await settle(id)).toBe("sent");
    const { address } = rowOf(id);
    expect(n.reads).toEqual([
      { call: "read", address, block },
      { call: "platformNonce", block },
      { call: "codeHash", address, block },
    ]);
    expect(sends()).toHaveLength(2);
    expect(sends().find((s) => s.tx_hash === first?.tx_hash)?.dead_at).toBe(h.clock.ms);
    expect(n.sent).toHaveLength(2);
    expect(n.signed.map((s) => s.nonce)).toEqual([5, 6]);
    // The same creation, signed anew.
    expect(n.signed[1]?.data).toBe(n.signed[0]?.data);
  });

  test("a nonce that is the next one, or passed after that block, or an account at that block: not dead", async () => {
    const { id } = await bound();
    await settle(id);
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    expect(await settle(id)).toBe("waiting");
    // Mined while the pass runs, in a block after the one that was read.
    n.before.read = () => {
      n.nextBlock(1);
    };
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    expect(await settle(id)).toBe("waiting");
    // The account's own reading came from a node that is behind: the code at the block says more.
    n.before.read = undefined;
    const block = n.create(rowOf(id));
    const { read } = n.chain;
    n.chain.read = async (account) => ({ ...(await read(account, block - 1n)), block });
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    expect(await settle(id)).toBe("waiting");
    expect(sends()).toHaveLength(1);
    expect(sends()[0]?.dead_at).toBeNull();
    n.chain.read = read;
    expect(await settle(id)).toBe("created");
  });

  test("bytes that are tried and never leave, ten minutes after they were signed, are one critical line an hour for each account, until they leave", async () => {
    const [one, two] = [await bound("ready", 0), await bound("ready", 1)];
    const both = [one.id, two.id];
    const never = () => told("guardian_account_creation_not_sent");
    failSends();
    for (const id of both) await settle(id);
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS - 1;
    for (const id of both) await settle(id);
    expect(critical()).toEqual([]);
    h.clock.ms += 1;
    for (const id of both) await settle(id);
    expect(critical()).toEqual(
      both.map((guardianAccountId) => ({
        opslog: "guardian_account_creation_not_sent",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        guardianAccountId,
      })),
    );
    h.clock.ms += HOUR - 1;
    await settle(two.id);
    expect(never()).toEqual(both);
    h.clock.ms += 1;
    await settle(two.id);
    expect(never()).toEqual([...both, two.id]);
    // They leave at last, and that is their line.
    n.before.sendRawDirectCall = undefined;
    h.clock.ms += HOUR;
    for (const id of both) await settle(id);
    expect(never()).toHaveLength(3);
    expect(told("guardian_account_creation_sent")).toEqual(both);
  });

  test("bytes that left, and neither land nor die an hour after they were signed, are one critical line an hour for each account, with the hours", async () => {
    const both = [(await bound("ready", 0)).id, (await bound("ready", 1)).id];
    for (const id of both) await settle(id);
    const signedAt = h.clock.ms;
    /** A pass a minute, as the sweeper makes them. */
    const until = async (minutes: number) => {
      while (h.clock.ms < signedAt + minutes * MINUTE) {
        h.clock.ms += MINUTE;
        for (const id of both) expect(await settle(id)).toBe("waiting");
      }
    };
    await until(59);
    expect(critical()).toEqual([]);
    await until(60);
    const stuck = (guardianAccountId: string, hours: number) => ({
      opslog: "guardian_account_creation_stuck",
      at: expect.any(String),
      level: "error",
      severity: "CRITICAL",
      guardianAccountId,
      hours,
    });
    const first = both.map((id) => stuck(id, 1));
    expect(critical()).toEqual(first);
    await until(119);
    expect(critical()).toEqual(first);
    await until(120);
    expect(critical()).toEqual([...first, ...both.map((id) => stuck(id, 2))]);
    // Each account is an alert of its own, and the hours leave with it.
    const [{ opslog, at, ...fields } = {} as Record<string, unknown>] = critical();
    expect(alertOf(opslog as string, fields)).toEqual({
      rule: "guardian_account_creation_stuck",
      key: `guardian_account_creation_stuck|guardianAccountId=${both[0]}`,
      detail: { hours: 1 },
    });
    // It lands, or it dies and another is signed: nothing more is said of it.
    n.create(rowOf(both[0] as string));
    n.nextBlock(2);
    h.clock.ms += HOUR;
    expect(await settle(both[0] as string)).toBe("created");
    expect(await settle(both[1] as string)).toBe("sent");
    expect(critical()).toHaveLength(4);
  });

  test("a send that lands within the hour writes neither", async () => {
    const { id } = await bound();
    await settle(id);
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    await settle(id);
    n.create(rowOf(id));
    n.nextBlock(1);
    h.clock.ms += HOUR;
    expect(await settle(id)).toBe("created");
    expect(critical()).toEqual([]);
  });

  test.each([1, 600])(
    "bytes a stopped process left behind leave at the first pass, %i minutes later, with no critical line",
    async (minutes) => {
      const { id } = await bound();
      k.send(id, n.node.mined.at(-1)?.count);
      h.clock.ms += minutes * MINUTE;
      expect(await settle(id)).toBe("waiting");
      expect([n.sent.length, critical()]).toEqual([1, []]);
    },
  );

  test("three a day for one account; the fourth waits, with one critical line", async () => {
    const { id } = await bound();
    for (let i = 0; i < ACCOUNT_SENDS_PER_ROW_PER_DAY; i += 1) {
      expect(await settle(id), `${i}`).toBe("sent");
      n.nextBlock(1);
      h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    }
    const asked = n.calls().length;
    expect(await settle(id)).toBe("capped");
    expect(n.sent).toHaveLength(3);
    expect(sends().filter((s) => s.dead_at === null)).toEqual([]);
    // Nothing is asked for a creation that will not be signed.
    expect(n.calls().slice(asked)).toEqual(["read", "platformNonce", "codeHash"]);
    expect(inMs(id)).toBe(HOUR);
    expect(critical()).toEqual([
      {
        opslog: "guardian_account_creates_capped",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        kind: "account",
        guardianAccountId: id,
      },
    ]);
    // A day after the first one there is room again.
    h.clock.ms += 24 * HOUR - 3 * ACCOUNT_REBROADCAST_AFTER_MS;
    expect(await settle(id)).toBe("capped");
    h.clock.ms += 1;
    expect(await settle(id)).toBe("sent");
  });

  test("so many a day in all, whoever's; the line comes once an hour, not once a row", async () => {
    deps.maxCreatesPerDay = 2;
    const rows = [await bound("ready", 0), await bound("ready", 1), await bound("ready", 2)];
    const who = rows[2]?.who as TestFounder;
    rows.push(bindNext(who));
    const outcomes = [];
    for (const { id } of rows) outcomes.push(await settle(id));
    expect(outcomes).toEqual(["sent", "sent", "capped", "capped"]);
    // It speaks of the platform: the account that met the cap first is named, and shapes no alert.
    const [{ opslog, at, ...fields } = {} as Record<string, unknown>, ...more] = h.linesOf(
      "guardian_account_creates_capped",
    );
    expect(more).toEqual([]);
    expect(fields).toEqual({
      level: "error",
      severity: "CRITICAL",
      kind: "all",
      waitingAccountId: rows[2]?.id,
    });
    expect(alertOf(opslog as string, fields)?.key).toBe("guardian_account_creates_capped|kind=all");
    h.clock.ms += HOUR;
    await tick();
    expect(h.linesOf("guardian_account_creates_capped")).toHaveLength(2);
    expect(n.signed).toHaveLength(2);
  });

  test("each of the lines that come once an hour has an hour of its own, and so has each account that one speaks of", async () => {
    const made: string[] = [];
    for (let i = 0; i < 8; i += 1) made.push((await bound("ready", i)).id);
    const [often1, often2, never1, never2, stuck1, stuck2, wait1, wait2] = made as [
      string,
      ...string[],
    ];
    const pair = (a: string | undefined, b: string | undefined) => [a, b] as [string, string];
    for (const id of pair(often1, often2))
      for (let i = 0; i < ACCOUNT_SENDS_PER_ROW_PER_DAY; i += 1) k.dead(k.send(id));
    const next = n.node.mined.at(-1)?.count;
    for (const id of pair(never1, never2)) k.send(id, next);
    for (const id of pair(stuck1, stuck2))
      deps.sends.noteBroadcast(k.send(id, next) as `0x${string}`, h.clock.ms);
    deps.maxCreatesPerDay = sends().length;
    failSends();
    h.clock.ms += HOUR;
    // Twice: what was said once is not said again.
    for (const id of [...made, ...made]) await settle(id);
    expect(
      critical().map((l) => [l.opslog, l.kind, l.guardianAccountId ?? l.waitingAccountId]),
    ).toEqual([
      ["guardian_account_creates_capped", "account", often1],
      ["guardian_account_creates_capped", "account", often2],
      ["guardian_account_creation_not_sent", undefined, never1],
      ["guardian_account_creation_not_sent", undefined, never2],
      ["guardian_account_creation_stuck", undefined, stuck1],
      ["guardian_account_creation_stuck", undefined, stuck2],
      ["guardian_account_creates_capped", "all", wait1],
    ]);
    expect(rowOf(wait2 as string).nextCheckAt).toBe(h.clock.ms + HOUR);
  });

  test("one that is dead was signed all the same: it counts, and it is dead once", async () => {
    deps.maxCreatesPerDay = 1;
    const { id } = await bound();
    await settle(id);
    n.nextBlock(1);
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    const at = h.clock.ms;
    expect(await settle(id)).toBe("capped");
    expect(critical()).toMatchObject([{ kind: "all" }]);
    const [send] = deps.sends.list(id);
    expect(deps.sends.markDead(send?.txHash ?? "0x", at + 1)).toBe(false);
    expect(sends()).toMatchObject([{ dead_at: at }]);
  });

  test("the caps are counted again where the send is stored", async () => {
    deps.maxCreatesPerDay = 1;
    const [one, two] = [await bound("ready", 0), await bound("ready", 1)];
    // Another process stores one between our count and our signature.
    n.before.signDirectCall = () => {
      k.send(two.id);
    };
    expect(await settle(one.id)).toBe("waiting");
    expect([sends().length, n.sent]).toEqual([1, []]);
  });
});

// ---------------------------------------------------------------------------------------------
// The checks of the wallets
// ---------------------------------------------------------------------------------------------

describe("the checks of the wallets", () => {
  /** What the screener answers of a wallet, and whom it was asked about. */
  let verdict: "clear" | "hit" | "error";
  let asked: string[];
  const watched = () => {
    h.close();
    verdict = "clear";
    asked = [];
    start({
      screening: (db, now) => ({
        ...clearScreening(db, now),
        wallets: {
          provider: "sandbox",
          scope: null,
          screenWallet: async (address: string) => {
            asked.push(address.toLowerCase());
            return { verdict, matches: [], partial: false };
          },
        },
      }),
    });
  };
  /** Bound with no verdict of its owner. */
  const unchecked = async () => {
    const who = await k.ownWallet();
    keepKit(who);
    const row = planGuardianAccount(h.founder, who.caller, h.clock.ms);
    k.bind(row.guardianAccountId, k.company(who.accountId, "ready"));
    asked.length = 0;
    return { who, id: row.guardianAccountId };
  };

  test("an owner with no verdict is held and asked about: a minute, then twice as long each time, an hour at most", async () => {
    watched();
    const { id, who } = await unchecked();
    verdict = "error";
    const waits: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      expect(await settle(id)).toBe("held");
      waits.push(inMs(id) / MINUTE);
      h.clock.ms += inMs(id);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
    expect(asked).toEqual(waits.map(() => who.key.address.toLowerCase()));
    expect(n.calls().every((call) => call === "read")).toBe(true);
    // The answer comes with the next question; the pass after it goes on, and counts anew.
    verdict = "clear";
    expect(await settle(id)).toBe("held");
    expect(await settle(id)).toBe("sent");
    expect(rowOf(id).checks).toBe(0);
  });

  test("a verdict past its age is asked for again; within it nobody is", async () => {
    watched();
    const { id, who } = await unchecked();
    clear(who, who.key.address);
    // Older than a door takes it, and at its age exactly, it is still good.
    h.clock.ms += 7 * 24 * HOUR;
    n.node.estimate = 9_000_000n;
    expect(await settle(id)).toBe("waiting");
    n.node.estimate = ESTIMATE;
    expect(asked).toEqual([]);
    h.clock.ms += 1;
    expect(await settle(id)).toBe("held");
    expect(asked).toHaveLength(1);
    h.clock.ms += 6 * 24 * HOUR;
    expect(await settle(id)).toBe("sent");
    expect(asked).toHaveLength(1);
  });

  test("an account on hold for another subject is held, though its owner is clear", async () => {
    const { id, who } = await bound();
    holdFounder(who);
    expect(await settle(id)).toBe("held");
    expect(n.sent).toEqual([]);
  });

  test("a hold written while the creation is estimated: nothing is stored or sent, and the next pass holds the row", async () => {
    const { id, who } = await bound();
    n.before.estimateDirectCall = () => holdFounder(who);
    const before = rowOf(id);
    expect(await settle(id)).toBe("waiting");
    expect([n.signed.length, n.sent, sends()]).toEqual([1, [], []]);
    // Its schedule is not moved, so the next tick takes it.
    expect(rowOf(id)).toEqual(before);
    expect(await settle(id)).toBe("held");
    expect([n.sent, sends()]).toEqual([[], []]);
  });

  test("a hold written while the creation waits its turn to be signed and sent: the same", async () => {
    const { id, who } = await bound();
    const release = deferred<void>();
    const other = withSenderLock(RELAY, () => release.promise);
    const settling = settle(id);
    // Long enough for everything but the lock.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(n.calls().at(-1)).toBe("prepareDirectCall");
    holdFounder(who);
    release.resolve();
    await other;
    expect(await settling).toBe("waiting");
    expect([n.sent, sends()]).toEqual([[], []]);
    expect(await settle(id)).toBe("held");
  });

  test("a test deployment that checks nobody holds nobody; a production one with nothing that checks holds everybody", async () => {
    watched();
    const { id } = await unchecked();
    const { screening } = deps;
    deps.screening = { ...screening, enforce: false };
    expect(await settle(id)).toBe("held");
    deps.screening = { ...screening, enforce: false, environment: "sandbox" };
    expect(await settle(id)).toBe("sent");
    expect(asked).toEqual([]);
  });

  test("an account that is there is created whatever its founder's checks say", async () => {
    watched();
    const { id } = await unchecked();
    verdict = "hit";
    n.create(rowOf(id));
    expect(await settle(id)).toBe("created");
    expect(asked).toEqual([rowOf(id).address.toLowerCase()]);
    expect(h.linesOf("screening_hit")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// On its way, and no longer to be paid for
// ---------------------------------------------------------------------------------------------

/** What stops a creation from being paid for once one is on its way, how it ends, and what a pass
 *  then answers when nothing is on its way any more. */
const STOPS: [string, (b: Bound) => () => void, "waiting" | "held"][] = [
  [
    "its company's check is revoked",
    ({ companyId }) => {
      appendCheck(checks, companyId, "revoked");
      return () => appendCheck(checks, companyId, "reinstated");
    },
    "waiting",
  ],
  [
    "its founder is held, or its owner has no clear verdict",
    () => {
      const { screening } = deps;
      deps.screening = { ...screening, enforce: false };
      return () => {
        deps.screening = screening;
      };
    },
    "held",
  ],
];

describe.each(STOPS)("a creation on its way when %s", (_, stop, answer) => {
  test("is looked at every minute, is never sent again, and its account is created once it is there", async () => {
    const made = await bound();
    await settle(made.id);
    stop(made);
    for (let i = 1; i < 60; i += 1) {
      h.clock.ms += MINUTE;
      expect(due(), `${i}`).toEqual([made.id]);
      await tick();
      expect(inMs(made.id), `${i}`).toBe(MINUTE);
    }
    expect([n.sent.length, n.signed.length, critical()]).toEqual([1, 1, []]);
    // What the relay sends next waits behind it, whoever it is for.
    h.clock.ms += MINUTE;
    await tick();
    expect(critical()).toMatchObject([
      { opslog: "guardian_account_creation_stuck", guardianAccountId: made.id, hours: 1 },
    ]);
    n.create(rowOf(made.id));
    n.receipts.set(sends()[0]?.tx_hash as `0x${string}`, "success");
    h.clock.ms += MINUTE;
    await tick();
    expect(rowOf(made.id)).toMatchObject({
      state: "created",
      createTxHash: sends()[0]?.tx_hash,
      outOfUseAt: null,
    });
  });

  test("is found dead all the same, and nothing new is signed until that is over", async () => {
    const made = await bound();
    await settle(made.id);
    const over = stop(made);
    n.nextBlock(1);
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    expect(await settle(made.id)).toBe(answer);
    expect(sends()).toMatchObject([{ dead_at: h.clock.ms }]);
    expect(rowOf(made.id)).toMatchObject({ state: "planned", outOfUseAt: null });
    expect(n.signed).toHaveLength(1);
    over();
    h.clock.ms += MINUTE;
    await tick();
    expect(n.signed).toHaveLength(2);
  });

  test("bytes that never left stay where they are until that is over", async () => {
    const made = await bound();
    failSends();
    await settle(made.id);
    n.before.sendRawDirectCall = undefined;
    const over = stop(made);
    for (let i = 0; i < 3; i += 1) {
      h.clock.ms += HOUR;
      expect(await settle(made.id)).toBe("waiting");
    }
    expect(n.sent).toHaveLength(1);
    // Nothing was tried, so nothing is said of the platform's wallet or of the node.
    expect(critical()).toEqual([]);
    over();
    h.clock.ms += MINUTE;
    await tick();
    expect(n.sent).toHaveLength(2);
    expect(sends()).toMatchObject([{ last_broadcast_at: h.clock.ms }]);
  });

  test("while the bytes wait their turn to be sent again: they are not", async () => {
    const made = await bound();
    await settle(made.id);
    h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
    const release = deferred<void>();
    const other = withSenderLock(RELAY, () => release.promise);
    const settling = settle(made.id);
    // Long enough for everything but the lock.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const last = n.calls().at(-1);
    stop(made);
    release.resolve();
    await other;
    expect([last, await settling]).toEqual(["platformNonce", "waiting"]);
    expect(n.sent).toHaveLength(1);
  });
});

test("five creations on their way for companies that are no longer cleared leave the next account its turn", async () => {
  const who = await k.ownWallet();
  keepKit(who);
  const stopped = Array.from({ length: 5 }, () => bindNext(who));
  for (const { id, companyId } of stopped) {
    k.send(id, n.node.mined.at(-1)?.count);
    appendCheck(checks, companyId, "revoked");
  }
  h.clock.ms += 1;
  const next = bindNext(who);
  await tick();
  expect(n.sent).toEqual([]);
  await tick();
  expect(sends().filter((s) => s.guardian_account_id === next.id)).toHaveLength(1);
});

// ---------------------------------------------------------------------------------------------
// What a creation may cost
// ---------------------------------------------------------------------------------------------

describe("a creation that is not signed", () => {
  /** Nothing signed, one critical line with `code`, next look in an hour. What is wrong with one
   *  account is its own alert; what the gas or the fee says is one, however many rows. */
  const notSigned = async (id: string, code: string) => {
    const ofOne = ["other_address", "reverted"].includes(code);
    expect(await settle(id)).toBe("waiting");
    expect([n.signed, n.sent, sends()]).toEqual([[], [], []]);
    expect(h.lines).toEqual([
      {
        opslog: "guardian_account_not_created",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        code,
        ...(ofOne ? { guardianAccountId: id } : { waitingAccountId: id }),
      },
    ]);
    expect(inMs(id)).toBe(HOUR);
    const [{ opslog, at, ...fields } = {} as Record<string, unknown>] = h.lines;
    expect(alertOf(opslog as string, fields)?.key).toBe(
      `guardian_account_not_created|code=${code}${ofOne ? `|guardianAccountId=${id}` : ""}`,
    );
  };

  test("its gas above the ceiling; at the ceiling it is", async () => {
    const { id } = await bound();
    n.node.feePerGas = 1n;
    n.node.estimate = 480_001n;
    await notSigned(id, "gas_too_high");
    expect(n.calls()).toEqual(["read", "estimateDirectCall"]);
    n.node.estimate = 480_000n;
    expect(await settle(id)).toBe("sent");
    expect(n.signed[0]?.gas).toBe(ACCOUNT_CREATE_GAS_CEILING);
  });

  test("its fee above what we pay; at that it is", async () => {
    const { id } = await bound();
    n.node.estimate = 400_000n;
    const most = ACCOUNT_CREATE_MAX_FEE_WEI / 500_000n;
    n.node.feePerGas = most + 1n;
    await notSigned(id, "fee_too_high");
    n.node.feePerGas = most;
    expect(await settle(id)).toBe("sent");
  });

  test("a transaction with no fee to bound is not signed", async () => {
    const { id } = await bound();
    n.node.feePerGas = undefined;
    await expect(settle(id)).rejects.toThrow(/no fee/);
    expect([n.signed, sends()]).toEqual([[], []]);
  });

  test.each([
    ["reverts", new DirectCallRevertedError("create_guardian_account", "no"), "reverted"],
    [
      "runs out of the node's own gas",
      new DirectCallOutOfGasError("create_guardian_account"),
      "out_of_gas",
    ],
  ])("a simulation that %s", async (_, err, code) => {
    const { id } = await bound();
    n.before.estimateDirectCall = () => {
      throw err;
    };
    await notSigned(id, code);
  });

  test.each(["estimateDirectCall", "prepareDirectCall"] as const)(
    "a node that does not answer at %s says nothing of the creation: the row waits a minute, and the line names the error only",
    async (call) => {
      const { id } = await bound();
      const { owner, kitAddress } = rowOf(id);
      n.before[call] = () => {
        // As an empty platform wallet shows, with the call's bytes in the message.
        throw Object.assign(new Error(`insufficient funds ${owner} ${kitAddress}`), {
          name: "EstimateGasExecutionError",
        });
      };
      await tick();
      expect(inMs(id)).toBe(MINUTE);
      expect(h.lines).toEqual([
        {
          opslog: "legal_body_sweep_row_failed",
          at: expect.any(String),
          level: "warn",
          guardianAccountId: id,
          leg: "guardian_accounts",
          errorName: "EstimateGasExecutionError",
          rescheduled: true,
        },
      ]);
      n.before[call] = undefined;
      h.clock.ms += MINUTE;
      await tick();
      expect(n.sent).toHaveLength(1);
    },
  );

  test("the row's facts no longer give its address", async () => {
    const { id } = await bound();
    const { find } = deps.accounts;
    deps.accounts.find = (which) => {
      const row = find.call(deps.accounts, which);
      return row && { ...row, saltNonce: "7" };
    };
    await notSigned(id, "other_address");
    expect(n.calls()).toEqual(["read"]);
  });

  test.each<[string, (p: FakeAccountNode["prepared"][number]) => void]>([
    [
      "both gas limits",
      (p) => {
        p.gas = 3_000_000n;
        Object.assign(p.request, { gas: 3_000_000n });
      },
    ],
    ["the fee", (p) => Object.assign(p.request, { maxFeePerGas: 10n ** 12n })],
    ["the call", (p) => Object.assign(p, { call: { ...p.call, data: "0xdead" } })],
  ])("%s changed between the check and the signature", async (_, change) => {
    const { id } = await bound();
    const [prepared, release] = [deferred<void>(), deferred<void>()];
    n.before.prepareDirectCall = () => prepared.resolve();
    // Another send of the platform is on its way, so the signature waits its turn.
    const other = withSenderLock(RELAY, () => release.promise);
    const settling = settle(id);
    await prepared.promise;
    // The prepared transaction is made just after, and checked before it waits.
    while (n.prepared.length === 0) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 5));
    change(n.prepared[0] as FakeAccountNode["prepared"][number]);
    release.resolve();
    await other;
    await expect(settling).rejects.toThrow(/changed since/);
    expect([n.signed, n.sent, sends()]).toEqual([[], [], []]);
  });
});

// ---------------------------------------------------------------------------------------------
// The company is abandoned, the kit replaced
// ---------------------------------------------------------------------------------------------

describe.each(ABANDONS)("a company abandoned %s", (_, abandon) => {
  test("before anything was sent: its account goes out of use at the next tick", async () => {
    const made = await bound();
    abandon(made);
    await tick();
    expect(rowOf(made.id)).toMatchObject({ state: "planned", outOfUseAt: h.clock.ms });
    expect(n.calls()).toEqual(["read"]);
    expect(guardianAccountInUse(h.founder.guardianAccounts, made.companyId)).toBeUndefined();
    expect(await settle(made.id)).toBe("out_of_use");
    expect(due()).toEqual([]);
  });

  test("or as soon as its founder plans again", async () => {
    const who = await k.faceId();
    keepKit(who);
    const made = bindNext(who);
    abandon(made);
    const next = planGuardianAccount(h.founder, who.caller, h.clock.ms);
    expect(rowOf(made.id).outOfUseAt).toBe(h.clock.ms);
    expect(next).toMatchObject({ owner: rowOf(made.id).owner, kitIndex: 0 });
  });

  test("with a creation on its way: nothing more is sent, and it ends created and out of use", async () => {
    const made = await bound();
    await settle(made.id);
    abandon(made);
    for (let i = 0; i < 3; i += 1) {
      h.clock.ms += ACCOUNT_REBROADCAST_AFTER_MS;
      expect(await settle(made.id)).toBe("waiting");
      expect(inMs(made.id)).toBe(MINUTE);
    }
    expect([n.sent.length, rowOf(made.id).outOfUseAt, critical()]).toEqual([1, null, []]);
    h.clock.ms += HOUR;
    await settle(made.id);
    expect(told("guardian_account_creation_stuck")).toEqual([made.id]);
    n.create(rowOf(made.id));
    n.receipts.set(sends()[0]?.tx_hash as `0x${string}`, "success");
    await tick();
    h.clock.ms += MINUTE;
    await tick();
    expect(rowOf(made.id)).toMatchObject({
      state: "created",
      createTxHash: sends()[0]?.tx_hash,
      createdAt: rowOf(made.id).outOfUseAt,
    });
    expect(due()).toEqual([]);
  });

  test("with bytes that never left: they are not sent, and nothing is said of them", async () => {
    const made = await bound();
    failSends();
    await settle(made.id);
    abandon(made);
    h.clock.ms += HOUR;
    expect(await settle(made.id)).toBe("waiting");
    expect([n.sent.length, critical()]).toEqual([1, []]);
  });

  test("or its bytes are dead, at whatever age: dead and out of use together, and nothing new is signed", async () => {
    const made = await bound();
    await settle(made.id);
    abandon(made);
    n.nextBlock(1);
    h.clock.ms += MINUTE;
    expect(await settle(made.id)).toBe("out_of_use");
    expect(sends()).toMatchObject([{ dead_at: h.clock.ms }]);
    expect(rowOf(made.id)).toMatchObject({ state: "planned", outOfUseAt: h.clock.ms });
    expect(n.signed).toHaveLength(1);
  });

  test("between the signature and the store of the send: the bytes are dropped, and the next company may take the same wallet", async () => {
    const who = await k.faceId();
    keepKit(who);
    const made = bindNext(who);
    n.before.signDirectCall = () => abandon(made);
    expect(await settle(made.id)).toBe("waiting");
    expect([sends(), n.sent, n.signed.length]).toEqual([[], [], 1]);
    n.before.signDirectCall = undefined;
    await tick();
    expect(rowOf(made.id).outOfUseAt).toBe(h.clock.ms);
    const next = bindNext(who);
    expect(rowOf(next.id).owner).toBe(rowOf(made.id).owner);
    await tick();
    expect(sends()).toMatchObject([{ guardian_account_id: next.id }]);
  });

  test("with an account on chain that is not as planned: looked at once a day, and never put away, by the leg or at its founder's door", async () => {
    const who = await k.faceId();
    keepKit(who);
    const made = bindNext(who);
    await settle(made.id);
    const before = n.node.block;
    n.nextBlock(1);
    n.create(rowOf(made.id), { kits: [] });
    abandon(made);
    h.clock.ms += MINUTE;
    const seen = h.clock.ms;
    expect(await settle(made.id)).toBe("not_as_planned");
    expect(inMs(made.id)).toBe(24 * HOUR);
    const stays = { state: "planned", outOfUseAt: null, codeSeenAt: seen };
    expect(rowOf(made.id)).toMatchObject(stays);
    // A node that is behind shows no account, and the nonce passed: the bytes are dead, no more.
    const { read } = n.chain;
    deps.chain = { ...n.chain, read: (account) => read(account, before + 1n) };
    h.clock.ms += 24 * HOUR;
    expect(await settle(made.id)).toBe("waiting");
    expect(sends()).toMatchObject([{ dead_at: h.clock.ms }]);
    expect(rowOf(made.id)).toMatchObject(stays);
    expect(inMs(made.id)).toBe(24 * HOUR);
    // With nothing on its way, the founder plans again: another wallet, another number of the kit.
    const next = planGuardianAccount(h.founder, who.caller, h.clock.ms);
    expect(rowOf(made.id)).toMatchObject(stays);
    expect(next.owner).not.toBe(rowOf(made.id).owner);
    expect(next.kitIndex).toBe(1);
    // It reads as planned at last: created and out of use, and its wallet stays its own.
    deps.chain = n.chain;
    n.create(rowOf(made.id));
    h.clock.ms += 24 * HOUR;
    await tick();
    expect(rowOf(made.id)).toMatchObject({ state: "created", outOfUseAt: h.clock.ms });
    expect(h.founder.guardianAccounts.ownerTaken(rowOf(made.id).owner)).toBe(true);
  });

  test("code read at its address by another request while this pass reads none: it is not put away", async () => {
    const made = await bound();
    abandon(made);
    n.before.read = () => {
      k.codeSeen(made.id);
    };
    expect(await settle(made.id)).toBe("waiting");
    expect(rowOf(made.id)).toMatchObject({ outOfUseAt: null, codeSeenAt: h.clock.ms });
  });

  test("while its founder is not cleared, or the check is out: it is put away all the same", async () => {
    const made = await bound();
    abandon(made);
    deps.screening = { ...deps.screening, enforce: false };
    expect(await settle(made.id)).toBe("out_of_use");
  });
});

test("a company revoked between the signature and the store of the send: the bytes are dropped", async () => {
  const { id, companyId } = await bound();
  n.before.signDirectCall = () => appendCheck(checks, companyId, "revoked");
  const before = rowOf(id);
  expect(await settle(id)).toBe("waiting");
  expect([sends(), n.sent]).toEqual([[], []]);
  expect(rowOf(id)).toEqual(before);
});

test("an account another process found created between the signature and the store of the send: the bytes are dropped", async () => {
  const { id } = await bound();
  const theirs = { at: h.clock.ms, block: 7, txHash: null, outOfUse: false };
  n.before.signDirectCall = () => deps.accounts.markCreated(id, theirs);
  expect(await settle(id)).toBe("waiting");
  expect([sends(), n.sent]).toEqual([[], []]);
});

describe("a kit replaced", () => {
  test("by another process between the signature and the store of the send: the bytes are dropped, and the row in its place is sent", async () => {
    const { id, who, companyId } = await bound();
    n.before.signDirectCall = () => {
      n.before.signDirectCall = undefined;
      const { owner, ownerKind, kitId } = rowOf(id);
      deps.accounts.putOutOfUse(id, h.clock.ms);
      h.founder.kits.replace(kitId, h.clock.ms);
      keepKit(who, 1);
      const free = h.founder.kits.firstFree(h.founder.kits.current(who.accountId)?.kitId ?? "");
      if (free === undefined) throw new Error("no number of the kit is free");
      deps.accounts.plan({
        ...rowOf(id),
        companyId,
        address: getAddress(`0x${"9".repeat(40)}`),
        owner,
        ownerKind,
        kitId: h.founder.kits.current(who.accountId)?.kitId ?? "",
        kitIndex: free.kitIndex,
        kitAddress: free.address,
      });
    };
    expect(await settle(id)).toBe("waiting");
    expect([sends(), n.sent]).toEqual([[], []]);
    expect(await settle(id)).toBe("out_of_use");
    expect(due()).toEqual([
      guardianAccountInUse(h.founder.guardianAccounts, companyId)?.guardianAccountId,
    ]);
  });

  test("at its door while the creation is signed waits, and then finds the kit in use", async () => {
    const { id, who } = await bound();
    const [signing, release] = [deferred<void>(), deferred<void>()];
    n.before.signDirectCall = async () => {
      signing.resolve();
      await release.promise;
    };
    const settling = settle(id);
    await signing.promise;
    const keeping = k.keep(who, kit(1));
    let kept = false;
    void keeping.then(() => {
      kept = true;
    });
    // Long enough for the door's hundred signatures.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(kept).toBe(false);
    release.resolve();
    expect(await settling).toBe("sent");
    const { status, body } = await keeping;
    expect([status, body.error.code]).toEqual([409, "kit_in_use"]);
    expect(rowOf(id)).toMatchObject({ state: "planned", outOfUseAt: null });
  });
});

// ---------------------------------------------------------------------------------------------
// The pass over the due rows
// ---------------------------------------------------------------------------------------------

describe("the pass over the due rows", () => {
  test("takes so many, the soonest first, and one that throws stops none of the others", async () => {
    const rows = [await bound("ready", 0), await bound("ready", 1), await bound("ready", 2)];
    const [a, b, c] = rows.map((r) => r.id) as [string, string, string];
    deps.accounts.schedule(a, { nextCheckAt: h.clock.ms - 1, checks: 0 });
    deps.accounts.schedule(b, { nextCheckAt: h.clock.ms - 3, checks: 0 });
    deps.accounts.schedule(c, { nextCheckAt: h.clock.ms - 2, checks: 0 });
    expect(due()).toEqual([b, c, a]);
    n.before.read = () => {
      n.before.read = undefined;
      throw new Error(`rpc https://node.invalid/secret ${rowOf(b).kitAddress}`);
    };
    await tick(2);
    expect(sends()).toMatchObject([{ guardian_account_id: c }]);
    // The one that threw goes behind the others.
    expect(inMs(b)).toBe(MINUTE);
    expect(h.lines).toEqual([
      {
        opslog: "legal_body_sweep_row_failed",
        at: expect.any(String),
        level: "warn",
        guardianAccountId: b,
        leg: "guardian_accounts",
        errorName: "Error",
        rescheduled: true,
      },
      expect.objectContaining({ opslog: "guardian_account_creation_sent", guardianAccountId: c }),
    ]);
    expect(due()).toEqual([a]);
    // A row is due at its time, not before.
    h.clock.ms += MINUTE - 1;
    expect(due()).toEqual([a]);
    h.clock.ms += 1;
    // Two that are due at the same moment come by their ids, which are drawn at random.
    expect(due()).toEqual([a, ...[b, c].sort()]);
  });

  test("a schedule that cannot be moved is told, and the pass goes on", async () => {
    const [a, b] = [await bound("ready", 0), await bound("ready", 1)];
    const { schedule } = deps.accounts;
    deps.accounts.schedule = () => {
      deps.accounts.schedule = schedule;
      throw new Error("the disk is full");
    };
    n.before.read = () => {
      n.before.read = undefined;
      throw new Error("the node did not answer");
    };
    await tick();
    expect(h.linesOf("legal_body_sweep_row_failed")).toMatchObject([{ rescheduled: false }]);
    expect(sends()).toHaveLength(1);
    expect([a.id, b.id]).toContain(sends()[0]?.guardian_account_id);
  });

  test("the first one after a start finds what the last process left: stored bytes that never left", async () => {
    const { id } = await bound();
    failSends();
    await settle(id);
    const [stored] = sends();
    // The server is started again: another process, the same rows.
    const { clock, db, turnkey } = h;
    n.before.sendRawDirectCall = undefined;
    h = founderHarness({ invitationRequired: false, after: { db, clock, turnkey } });
    deps = { ...deps, accounts: h.founder.guardianAccounts, screening: h.founder.screening };
    clock.ms += MINUTE;
    await tick();
    expect(n.sent).toEqual([stored?.raw_tx, stored?.raw_tx]);
    expect(n.signed).toHaveLength(1);
  });

  test("no line of a whole life names an address, a kit's number, a salt or the bytes", async () => {
    const { id } = await bound();
    failSends();
    await settle(id);
    n.create(rowOf(id), { kits: [] });
    h.clock.ms += HOUR;
    await tick();
    const { address, owner, kitAddress, saltNonce } = rowOf(id);
    // And another one that works.
    n.before.sendRawDirectCall = undefined;
    const works = await bound("ready", 1);
    await settle(works.id);
    n.create(rowOf(works.id));
    await settle(works.id);
    const text = JSON.stringify(h.lines).toLowerCase();
    expect(h.lines.map((line) => line.opslog)).toEqual([
      "guardian_account_send_failed",
      "guardian_account_not_as_planned",
      "guardian_account_creation_sent",
      "guardian_account_created",
    ]);
    const { address: a, owner: o, kitAddress: kitOf, saltNonce: salt } = rowOf(works.id);
    for (const secret of [a, o, kitOf, salt, n.sent[1] ?? "none"])
      expect(text).not.toContain(secret.toLowerCase());
    for (const secret of [address, owner, kitAddress, saltNonce, n.sent[0] ?? "none"])
      expect(text).not.toContain(secret.toLowerCase());
  });
});

test("every order of a company finds one account, and a second one in use is refused", async () => {
  const { id, companyId, who } = await bound();
  for (let i = 0; i < 3; i += 1)
    expect(guardianAccountInUse(h.founder.guardianAccounts, companyId)?.guardianAccountId).toBe(id);
  const next = planGuardianAccount(h.founder, who.caller, h.clock.ms);
  expect(() =>
    h.founder.guardianAccounts.bind(next.guardianAccountId, companyId, h.clock.ms),
  ).toThrow(/never written over/);
  // A bind is once: a row a company has is lost to another one, and says so.
  const other = k.company(who.accountId);
  expect(h.founder.guardianAccounts.bind(id, other, h.clock.ms)).toBe(false);
  k.putAway(next.guardianAccountId);
  expect(h.founder.guardianAccounts.bind(next.guardianAccountId, other, h.clock.ms)).toBe(false);
  expect(rowOf(id).companyId).toBe(companyId);
});
