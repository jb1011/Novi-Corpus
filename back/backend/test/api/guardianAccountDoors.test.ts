/**
 * The two doors of a company's guardian account: `POST /companies`, which binds one to the company
 * it creates, and the reading door, which answers what the chain says of one. Over the founders'
 * harness, with the formed door of a test deployment mounted beside it.
 */
import { zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { AccessDeps } from "../../src/access/access";
import { DEFAULT_INDUSTRY } from "../../src/formation/intake";
import { planGuardianAccount } from "../../src/founder/guardianAccounts";
import { guardianFactsOf } from "../../src/founder/wiring";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { octoberLegalTexts } from "../../src/legalBody/texts/sets";
import { SqliteCompanyRepository } from "../../src/persistence/companyRepository";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../../src/persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteWorldStore } from "../../src/persistence/worldStore";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import { listedOnly } from "../helpers/accessFixtures";
import { type FakeAccountNode, fakeAccountNode } from "../helpers/accountCreationFakes";
import { recordHuman, worldFor } from "../helpers/customerCompanyFixtures";
import { paymentCfg } from "../helpers/formationPayment";
import { type FounderHarness, deferred, founderHarness } from "../helpers/founderFakes";
import {
  KIT_CHAIN,
  type TestFounder,
  bearer,
  doorFailed,
  founderKits,
  kit,
  ruleOfTables,
} from "../helpers/founderKits";
import { clearScreening } from "../helpers/screeningFixtures";

let h: FounderHarness;
let k: ReturnType<typeof founderKits>;
let n: FakeAccountNode;
let parties: SqliteFormationPartyRepository;
let companies: SqliteCompanyRepository;
/** What the screener answers of a wallet, and whom it was asked about. */
let checks: { answer: (address: string) => Promise<MatchOutcome>; asked: string[] };
const CLEAR: MatchOutcome = { verdict: "clear", matches: [], partial: false };

function start(p: { setting?: boolean; access?: AccessDeps; payment?: boolean } = {}) {
  n = fakeAccountNode(KIT_CHAIN);
  checks = { answer: async () => CLEAR, asked: [] };
  h = founderHarness({
    invitationRequired: false,
    accountChain: n.chain,
    screening: (db, now) => ({
      ...clearScreening(db, now),
      wallets: {
        provider: "sandbox",
        scope: null,
        screenWallet: async (address: string) => {
          checks.asked.push(address.toLowerCase());
          return checks.answer(address);
        },
      },
    }),
    api: ({ db, founder, gate }) => {
      companies = new SqliteCompanyRepository(db);
      parties = new SqliteFormationPartyRepository(db);
      const requests = new SqliteFormationRepository(db);
      const pin = { provider: "doola", environment: "sandbox" } as const;
      const access = p.access === undefined ? {} : { access: p.access };
      const limits = { maxPerTenant: 9, dailyCeiling: 90, sandboxSyntheticPii: false };
      const payment = paymentCfg(new SqliteFormationPaymentRepository(db));
      return {
        ...access,
        repo: new SqliteEntityRepository(db),
        companies,
        formation: {
          environment: "sandbox",
          required: true,
          maxAgentsPerCompany: 10,
          parties,
          requests,
          companies,
          pin,
          ...limits,
          companyDeps: {
            companies,
            parties,
            requests,
            pin,
            ...limits,
            legalTexts: octoberLegalTexts(),
            world: worldFor(new SqliteWorldStore(db), { maxCompaniesPerHuman: 9 }),
            screening: founder.screening,
            now: founder.now,
            guardianFacts: guardianFactsOf(db),
            ...access,
            ...(p.payment === true ? { payment, maxPerTenant: 1, dailyCeiling: 1 } : {}),
            ...(p.setting === false
              ? {}
              : { guardianAccounts: { founder, offered: () => gate.offered } }),
          },
        } as never,
      };
    },
  });
  k = founderKits(h);
}
beforeEach(() => start());
afterEach(() => h.close());

let humans = 0;
async function founder(kept = true, how: "faceId" | "ownWallet" = "faceId"): Promise<TestFounder> {
  const who = await k[how]();
  humans += 1;
  recordHuman(new SqliteWorldStore(h.db), who.accountId, `d${humans}`, h.clock.ms);
  const { hash, addresses } = kit(0);
  if (kept)
    h.founder.kits.keep({
      accountId: who.accountId,
      addressesHash: hash,
      addresses,
      at: h.clock.ms,
    });
  return who;
}
let made = 0;
/** A body of the formed door, with a party of its own. */
function body(who: TestFounder, over: Record<string, unknown> = {}) {
  made += 1;
  const partyId = parties.create({
    tenantId: who.accountId,
    legalFirstName: "Ada",
    legalLastName: "Example",
    email: "ada@example.com",
    phone: "+12125550100",
    line1: "1 Example Way",
    line2: null,
    city: "Cheyenne",
    region: "WY",
    postalCode: "82001",
    country: "USA",
    synthetic: false,
  });
  return {
    partyId,
    names: [`Example Works ${made}`, `Example Labs ${made}`, `Example Studio ${made}`],
    businessPurpose: "Operating software agents.",
    industryLabel: DEFAULT_INDUSTRY,
    for: "legal_body",
    ...over,
  };
}
const create = (who: TestFounder, over?: Record<string, unknown>) =>
  k.post(who, "/companies", body(who, over));
const accountsOf = (who: TestFounder) => h.founder.guardianAccounts.list(who.accountId);
const refusal = (status: number, code: keyof typeof LEGAL_BODY_SENTENCES) => ({
  status,
  body: { error: { code, message: LEGAL_BODY_SENTENCES[code] } },
});

describe("POST /companies", () => {
  test("binds an account to the company, checks the wallet that owns it, and answers its address", async () => {
    const who = await founder();
    const { status, body: answer } = await create(who);
    expect(status).toBe(201);
    const [row, ...more] = accountsOf(who);
    expect(more).toEqual([]);
    expect(answer).toEqual({ companyId: row?.companyId, guardianAccount: row?.address });
    expect(checks.asked).toContain(row?.owner.toLowerCase());
    // The founder reads the same one.
    expect((await h.get("/founder/guardian-accounts", who.token)).body.accounts).toMatchObject([
      { guardianAccount: answer.guardianAccount, companyId: answer.companyId, state: "planned" },
    ]);
  });

  test("two at once: each company has an account, and a wallet, of its own", async () => {
    const who = await founder();
    const replies = await Promise.all([create(who), create(who)]);
    expect(replies.map((r) => r.status)).toEqual([201, 201]);
    const rows = accountsOf(who);
    expect(new Set(rows.map((r) => r.owner)).size).toBe(2);
    expect(rows.map((r) => r.address).sort()).toEqual(
      replies.map((r) => r.body.guardianAccount).sort(),
    );
  });

  test("the wallet it would own it with is taken while it is checked: another one is, and is checked too", async () => {
    const who = await founder();
    const first = h.founder.reserved.ofSignIn(
      h.sign_ins()[0]?.sub_organization_id as string,
      who.accountId,
    )[0]?.wallet;
    const [asked, release] = [deferred<void>(), deferred<void>()];
    checks.answer = async (address) => {
      if (address.toLowerCase() === first?.toLowerCase()) {
        asked.resolve();
        await release.promise;
      }
      return CLEAR;
    };
    const creating = create(who);
    await asked.promise;
    // Another request of the same founder gives it to a company of theirs.
    const { guardianAccountId } = planGuardianAccount(h.founder, who.caller, h.clock.ms);
    k.bind(guardianAccountId, k.company(who.accountId));
    release.resolve();
    const { status, body: answer } = await creating;
    expect(status).toBe(201);
    const row = accountsOf(who).find((r) => r.address === answer.guardianAccount);
    expect(row?.owner.toLowerCase()).not.toBe(first?.toLowerCase());
    expect(checks.asked).toContain(row?.owner.toLowerCase());
  });

  test("a wallet that is held stops it, and nothing is written", async () => {
    const who = await founder();
    checks.answer = async () => ({ verdict: "hit", matches: [], partial: false });
    expect(await create(who)).toEqual(refusal(409, "request_under_review"));
    expect([companies.listByTenant(who.accountId), accountsOf(who)]).toEqual([[], []]);
  });

  test("no kit, or contracts not verified: its code and its sentence, and nothing is asked or written", async () => {
    const who = await founder(false);
    expect(await create(who)).toEqual(refusal(409, "recovery_kit_required"));
    h.gate.offered = false;
    expect(await create(who)).toEqual(refusal(503, "guardian_accounts_closed"));
    expect(checks.asked).toEqual([]);
    expect(companies.listByTenant(who.accountId)).toEqual([]);
  });

  test("an account that is not on the access list hears of the list only, whatever its kit, and nobody is asked about its wallets", async () => {
    h.close();
    start({ access: listedOnly([]) });
    for (const kept of [false, true])
      expect(await create(await founder(kept))).toEqual(refusal(403, "access_by_invitation"));
    expect(checks.asked).toEqual([]);
  });

  /** Refuses each account's binding to a company, as a rule of the table would. */
  const refuseBinding = () =>
    h.db.exec(
      `CREATE TRIGGER t_refused BEFORE UPDATE OF company_id ON guardian_accounts
       BEGIN SELECT RAISE(ABORT, 'the owner is not one its account may give'); END`,
    );
  const FAILED = {
    status: 500,
    body: { error: { code: "internal_error", message: "internal error" } },
  };

  test("a rule of the tables that refuses the account: the answer of before, one critical line, and nothing is written", async () => {
    const who = await founder();
    refuseBinding();
    h.lines.length = 0;
    expect(await create(who)).toEqual(FAILED);
    expect(h.lines).toEqual([ruleOfTables("company_create")]);
    expect([companies.listByTenant(who.accountId), accountsOf(who)]).toEqual([[], []]);
  });

  test("another failure is that one line, not critical; a refusal writes none; and with no account to bind there is none, as ever", async () => {
    const who = await founder();
    const { create: insert } = SqliteCompanyRepository.prototype;
    companies.create = () => {
      throw new TypeError(`no such thing as ${who.caller.wallet}`);
    };
    const failed = () => h.linesOf("founder_door_failed");
    expect(await create(who)).toEqual(FAILED);
    expect(failed()).toEqual([doorFailed("company_create", { errorName: "TypeError" })]);
    expect((await create(who, { for: undefined })).status).toBe(500);
    expect(failed()).toHaveLength(1);
    companies.create = insert;
    expect((await create(await founder(false))).status).toBe(409);
    expect((await create(who, { names: ["", "", ""] })).status).toBe(400);
    expect(failed()).toHaveLength(1);
    h.close();
    start({ setting: false });
    companies.create = () => {
      throw new TypeError("no");
    };
    expect(await create(await founder(false, "ownWallet"))).toEqual(FAILED);
    expect(failed()).toEqual([]);
  });

  /** The lines a create writes of what it made, each with whether a transaction was still open. */
  const LINES = [
    "company_created",
    "formation_quota_warning",
    "formation_ceiling_warning",
    "formation_payment_quoted",
  ];
  function linesOfCreates(): [string, boolean][] {
    const said: [string, boolean][] = [];
    const { push } = h.lines;
    h.lines.push = (line) => {
      if (LINES.includes(line.opslog as string))
        said.push([line.opslog as string, h.db.inTransaction]);
      return push.call(h.lines, line);
    };
    return said;
  }

  test("what was made is said once it is committed, on both paths", async () => {
    for (const setting of [true, false]) {
      h.close();
      start({ setting, payment: true });
      const who = await founder(true, "ownWallet");
      const said = linesOfCreates();
      const { status, body: answer } = await create(who);
      expect([status, answer.payment?.amountUsdc !== undefined], `${setting}`).toEqual([201, true]);
      expect(said, `${setting}`).toEqual(LINES.map((line) => [line, false]));
      expect(h.linesOf("company_created")).toMatchObject([{ companyId: answer.companyId }]);
      expect(h.linesOf("formation_payment_quoted")).toMatchObject([
        { companyId: answer.companyId },
      ]);
    }
  });

  test("a commit that fails: nothing was made, and nothing is said of it, on both paths", async () => {
    for (const setting of [true, false]) {
      h.close();
      start({ setting, payment: true });
      const who = await founder(true, "ownWallet");
      // Nothing refuses before the commit itself.
      h.db.exec(
        `CREATE TABLE t_there (id INTEGER PRIMARY KEY);
         CREATE TABLE t_owed (id INTEGER REFERENCES t_there(id) DEFERRABLE INITIALLY DEFERRED);
         CREATE TRIGGER t_owes AFTER INSERT ON companies
         BEGIN INSERT INTO t_owed (id) VALUES (1); END`,
      );
      const said = linesOfCreates();
      expect(await create(who), `${setting}`).toEqual(FAILED);
      expect(companies.listByTenant(who.accountId)).toEqual([]);
      expect(said, `${setting}`).toEqual([]);
    }
  });

  test("with the setting off, and for a company for agents: as today", async () => {
    const agents = await founder(false);
    h.gate.offered = false;
    const { status, body: answer } = await create(agents, { for: undefined });
    expect([status, answer]).toEqual([201, { companyId: expect.any(String) }]);
    h.close();
    start({ setting: false });
    const who = await founder(false, "ownWallet");
    const reply = await create(who);
    expect([reply.status, reply.body]).toEqual([201, { companyId: expect.any(String) }]);
    expect(accountsOf(who)).toEqual([]);
  });

  test("with the setting off again, a founder whose wallet only signs in is told so before a company is made or a price given: no order of it would ever name a Guardian", async () => {
    h.close();
    start({ setting: false, payment: true });
    for (const kept of [true, false]) {
      const who = await founder(kept);
      h.lines.length = 0;
      expect(await create(who)).toEqual(refusal(503, "guardian_accounts_closed"));
      expect(companies.listByTenant(who.accountId)).toEqual([]);
      expect([h.count("formation_payments"), checks.asked, h.lines]).toEqual([0, [], []]);
    }
    // A company for agents never has a Guardian.
    const { status } = await create(await founder(false), { for: undefined });
    expect(status).toBe(201);
  });
});

describe("GET /founder/guardian-accounts/:id/reading", () => {
  const read = (who: { token: string }, id: string) =>
    h.get(`/founder/guardian-accounts/${id}/reading`, who.token);
  async function planned() {
    const who = await founder();
    const { body: view } = await k.plan(who);
    const row = h.founder.guardianAccounts.list(who.accountId)[0];
    if (row === undefined) throw new Error("no account was planned");
    return { who, id: view.id as string, row };
  }

  test("nothing there yet, then the account as it stands, with no kit address and no salt", async () => {
    const { who, id, row } = await planned();
    const none = await read(who, id);
    expect(none).toEqual({
      status: 200,
      body: {
        reading: {
          chainId: KIT_CHAIN,
          block: "1000",
          account: row.address,
          codeHash: null,
          masterCopy: null,
          owners: [],
          threshold: "0",
          modules: [],
          modulesComplete: false,
          guard: zeroAddress,
          fallbackHandler: zeroAddress,
          nonce: "0",
          kitThreshold: "0",
        },
        asPlanned: false,
      },
    });
    expect(h.founder.guardianAccounts.list(who.accountId)[0]).toEqual(row);
    n.create(row);
    const there = await read(who, id);
    expect(there.body).toMatchObject({
      asPlanned: true,
      reading: { block: "1001", owners: [row.owner], threshold: "1", kitThreshold: "1" },
    });
    for (const { body: answer } of [none, there]) {
      const text = JSON.stringify(answer).toLowerCase();
      expect(text).not.toContain(row.kitAddress.toLowerCase());
      expect(text).not.toContain(row.saltNonce);
    }
    // It is a reading: the row is settled elsewhere. Only that code is there is kept, the first
    // time it is.
    const seen = { ...row, codeSeenAt: h.clock.ms };
    expect(h.founder.guardianAccounts.list(who.accountId)[0]).toEqual(seen);
    h.clock.ms += 1;
    await read(who, id);
    expect(h.founder.guardianAccounts.list(who.accountId)[0]).toEqual(seen);
  });

  test("the wallet and the number of the kit of an account seen there, as planned or not, go to no other company", async () => {
    const { who, id, row } = await planned();
    const company = k.company(who.accountId);
    k.bind(id, company);
    n.create(row, { kits: [zeroAddress] });
    await read(who, id);
    k.abandon(company);
    const next = planGuardianAccount(h.founder, who.caller, h.clock.ms);
    expect(k.account(id).out_of_use_at).toBeNull();
    expect([next.owner !== row.owner, next.kitIndex]).toEqual([true, row.kitIndex + 1]);
  });

  test("an account that is not as planned", async () => {
    const { who, id, row } = await planned();
    n.create(row, { modules: [] });
    expect((await read(who, id)).body).toMatchObject({ asPlanned: false });
    n.create(row, { kits: [zeroAddress] });
    expect((await read(who, id)).body).toMatchObject({ asPlanned: false });
  });

  test("somebody else's, or none: the same 404, and the chain is not asked", async () => {
    const { id } = await planned();
    const other = await k.ownWallet();
    for (const which of [id, "ga_none", encodeURIComponent("' OR 1=1")])
      expect(await read(other, which), which).toEqual(refusal(404, "not_found"));
    expect(n.reads).toEqual([]);
  });

  test("six at once, six a minute, for each account", async () => {
    const { who, id } = await planned();
    const statuses = [];
    for (let i = 0; i < 7; i += 1) statuses.push((await read(who, id)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429]);
    expect(await read(who, id)).toEqual(refusal(429, "rate_limited"));
    // One that names no account of theirs takes a token too.
    const other = await k.ownWallet();
    for (let i = 0; i < 6; i += 1) expect((await read(other, id)).status).toBe(404);
    expect((await read(other, id)).status).toBe(429);
  });

  test("closed while the contracts are not verified, and behind the session", async () => {
    const { who, id } = await planned();
    h.gate.offered = false;
    expect(await read(who, id)).toEqual(refusal(503, "guardian_accounts_closed"));
    h.gate.offered = true;
    expect((await read({ token: "none" }, id)).status).toBe(401);
    expect(n.reads).toEqual([]);
    const res = await h.app.request(`/founder/guardian-accounts/${id}/reading`, {
      headers: bearer(who),
    });
    expect(res.status).toBe(200);
  });

  test("a chain that does not answer is one line of ours, and the page hears no more", async () => {
    const { who, id, row } = await planned();
    n.before.read = () => {
      throw Object.assign(new Error(`https://node.invalid/secret ${row.address}`), {
        name: "HttpRequestError",
      });
    };
    h.lines.length = 0;
    expect(await read(who, id)).toEqual({
      status: 500,
      body: { error: { code: "internal_error", message: "internal error" } },
    });
    expect(h.lines).toEqual([
      doorFailed("founder_account_reading", { errorName: "HttpRequestError" }),
    ]);
  });
});
