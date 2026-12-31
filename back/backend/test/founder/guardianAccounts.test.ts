/**
 * The guardian account planned for a founder's next company: whose wallet owns it, which address of
 * the kit it takes, and what puts it away. An owner or a kit address chosen wrong is for life once
 * the account is on chain.
 */
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Caller } from "../../src/accounts/caller";
import {
  type GuardianAccountView,
  guardianAccountInUse,
  ownerToPlan,
  planGuardianAccount,
  writeForOwners,
} from "../../src/founder/guardianAccounts";
import {
  accountAddresses,
  guardianAccountInitializer,
  predictGuardianAccount,
} from "../../src/guardianAccount/safeAccount";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { type FounderHarness, deferred, founderHarness, newKey } from "../helpers/founderFakes";
import {
  KIT_CHAIN,
  type TestFounder,
  doorFailed,
  founderKits,
  kit,
  ruleOfTables,
} from "../helpers/founderKits";
import { clearScreening } from "../helpers/screeningFixtures";

let h: FounderHarness;
let k: ReturnType<typeof founderKits>;
/** The accounts' own bucket, which runs on the machine's clock: only its own test spends it. */
let bucket: FounderHarness["founder"]["planBucket"];
function start(p: Parameters<typeof founderHarness>[0] = {}) {
  h = founderHarness({ invitationRequired: false, ...p });
  k = founderKits(h);
  bucket = h.founder.planBucket;
  h.founder.planBucket = () => ({ take: () => true });
}
beforeEach(() => start());
afterEach(() => h.close());

const refused = (code: string, status: number) => ({
  status,
  body: { error: { code, message: LEGAL_BODY_SENTENCES[code] } },
});
const coded = (code: string) => expect.objectContaining({ code });
/** What a call refuses with. */
function refusalOf(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error("it was not refused");
}
const plan = (caller: Caller) => planGuardianAccount(h.founder, caller, h.clock.ms);
const release = (who: TestFounder) =>
  h.founder.guardianAccounts.releaseAbandoned(who.accountId, h.clock.ms);
/** A founder with a kit. */
async function withKit(who: TestFounder, n = 0): Promise<GuardianAccountView> {
  const { status, body } = await k.keep(who, kit(n));
  if (status !== 201) throw new Error(`no kit: ${JSON.stringify(body)}`);
  return body.planned;
}
/** The planned account goes to a new company, and the next one is planned. */
async function nextCompany(who: TestFounder, status: "draft" | "ready" = "draft") {
  const { id } = (await k.plan(who)).body;
  const companyId = k.company(who.accountId, status);
  k.bind(id, companyId);
  return { id, companyId };
}

describe("whose wallet owns the next account", () => {
  test("a Face ID founder: the first of the wallets kept for them, then the next", async () => {
    const who = await k.faceId();
    const first = await withKit(who);
    expect(first).toMatchObject({ owner: who.org.keys[1]?.address, ownerIs: "owner_wallet" });
    expect(ownerToPlan(h.founder, who.caller)).toBe(first.owner);
    k.bind(first.id, k.company(who.accountId));
    expect(ownerToPlan(h.founder, who.caller)).toBe(who.org.keys[2]?.address);
    const { status, body } = await k.plan(who);
    expect(status).toBe(200);
    expect(body).toMatchObject({ owner: who.org.keys[2]?.address, ownerIs: "owner_wallet" });
  });

  test("a founder with their own wallet: that wallet, for every company", async () => {
    const who = await k.ownWallet();
    const first = await withKit(who);
    k.bind(first.id, k.company(who.accountId));
    const second = (await k.plan(who)).body;
    for (const account of [first, second])
      expect(account).toMatchObject({ owner: who.key.address, ownerIs: "sign_in_wallet" });
    expect(second.id).not.toBe(first.id);
    expect(second.guardianAccount).not.toBe(first.guardianAccount);
  });

  test("another wallet of the account signs in: the account is planned for that one instead", async () => {
    const who = await k.ownWallet();
    const first = await withKit(who);
    const second = newKey();
    k.addWallet(who.accountId, second.address);
    const as = await k.ownWallet(second);
    expect(ownerToPlan(h.founder, as.caller)).toBe(second.address);
    h.clock.ms += 1_000;
    const { body } = await k.plan(as);
    expect(body).toMatchObject({ owner: second.address, ownerIs: "sign_in_wallet", inUse: true });
    expect(k.account(first.id).out_of_use_at).toBe(h.clock.ms);
    // Its number of the kit is free again, and the salt is another one.
    expect(k.account(body.id).kit_index).toBe(0);
    expect(k.account(body.id).salt_nonce).not.toBe(k.account(first.id).salt_nonce);
  });

  test("an account with a Face ID sign-in, opened with another wallet of its own: that wallet", async () => {
    const who = await k.faceId();
    const own = newKey();
    k.addWallet(who.accountId, own.address);
    const as = await k.ownWallet(own);
    expect(await withKit(as)).toMatchObject({ owner: own.address, ownerIs: "sign_in_wallet" });
    // And back with Face ID, a wallet kept for the founder.
    expect((await k.plan(who)).body).toMatchObject({
      owner: who.org.keys[1]?.address,
      ownerIs: "owner_wallet",
    });
  });

  test("a wallet kept for a company that joined the account's list and signs in still serves one", async () => {
    const who = await k.faceId();
    const joined = who.org.keys[2];
    if (joined === undefined) throw new Error("no key");
    k.addWallet(who.accountId, joined.address);
    const as = await k.ownWallet(joined);
    expect(await withKit(as)).toMatchObject({
      owner: who.org.keys[1]?.address,
      ownerIs: "owner_wallet",
    });
  });

  test("the last wallet, already planned, is answered; with four companies none is left", async () => {
    const who = await k.faceId();
    await withKit(who);
    for (let i = 0; i < 3; i += 1) await nextCompany(who);
    const last = (await k.plan(who)).body;
    expect(last.owner).toBe(who.org.keys[4]?.address);
    expect((await k.plan(who)).body).toEqual(last);
    expect(ownerToPlan(h.founder, who.caller)).toBe(last.owner);

    k.bind(last.id, k.company(who.accountId, "ready"));
    for (const row of k.rows("guardian_accounts")) k.created(row.guardian_account_id as string);
    const before = k.rows("guardian_accounts");
    expect(await k.plan(who)).toEqual(refused("owner_wallet_needed", 409));
    expect(h.linesOf("founder_door_failed")).toEqual([]);
    expect(refusalOf(() => ownerToPlan(h.founder, who.caller))).toEqual(
      coded("owner_wallet_needed"),
    );
    expect(k.rows("guardian_accounts")).toEqual(before);
  });

  test("wallets kept for an account that was closed own nothing for another one", async () => {
    const who = await k.faceId();
    k.close(who.accountId);
    // Its first wallet joined another account, and nobody moved what was kept with it.
    const other = await k.ownWallet();
    k.addWallet(other.accountId, who.key.address);
    const as = await k.ownWallet(who.key);
    expect(as.accountId).toBe(other.accountId);
    const { status, body } = await k.keep(as, kit(0));
    expect([status, body.planned]).toEqual([201, null]);
    expect(await k.plan(as)).toEqual(refused("owner_wallet_needed", 409));
  });

  test("a wallet whose account is on chain is not free, though the account is no longer used", async () => {
    const who = await k.faceId();
    await withKit(who);
    const { id } = await nextCompany(who, "ready");
    k.created(id);
    k.putAway(id);
    const { body } = await k.plan(who);
    expect(body.owner).toBe(who.org.keys[2]?.address);
    expect(k.account(body.id).kit_index).toBe(1);
  });
});

describe("the account that is planned", () => {
  test("is the one its owner, its kit address and its salt give", async () => {
    const who = await k.faceId();
    const { id, guardianAccount } = await withKit(who);
    const row = k.account(id);
    const table = accountAddresses(KIT_CHAIN);
    if (table === null) throw new Error("no contracts are pinned");
    const owner = who.org.keys[1]?.address as Address;
    const initializer = guardianAccountInitializer(table, {
      owner,
      kit: kit(0).addresses[0] as Address,
    });
    expect(guardianAccount).toBe(
      predictGuardianAccount(table, initializer, BigInt(row.salt_nonce as string)),
    );
    expect(guardianAccount).toBe(getAddress(guardianAccount));
    expect(row).toMatchObject({
      account_id: who.accountId,
      company_id: null,
      chain_id: KIT_CHAIN,
      owner,
      owner_kind: "owner_wallet",
      kit_index: 0,
      state: "planned",
      planned_at: h.clock.ms,
      bound_at: null,
      next_check_at: h.clock.ms,
      checks: 0,
    });
  });

  test("takes the first number of the kit that no account has", async () => {
    // Another founder's accounts take none of this kit's.
    await withKit(await k.ownWallet(), 1);
    const who = await k.ownWallet();
    const first = await withKit(who);
    const ids = [first.id];
    for (let i = 0; i < 2; i += 1) {
      k.bind(ids[i] as string, k.company(who.accountId, "ready"));
      ids.push((await k.plan(who)).body.id);
    }
    expect(ids.map((id) => k.account(id).kit_index)).toEqual([0, 1, 2]);
    // The second one's number is free once it is put away; the first one's is on chain for good.
    k.created(ids[0] as string);
    k.putAway(ids[0] as string);
    k.putAway(ids[1] as string);
    k.bind(ids[2] as string, k.company(who.accountId));
    expect(k.account((await k.plan(who)).body.id).kit_index).toBe(1);
  });

  test("is planned once: asked again, and twice at once, it is the same row", async () => {
    const who = await k.ownWallet();
    const first = await withKit(who);
    k.bind(first.id, k.company(who.accountId));
    const replies = await Promise.all([k.plan(who), k.plan(who)]);
    expect(replies[0]).toEqual(replies[1]);
    expect((await k.plan(who)).body).toEqual(replies[0]?.body);
    expect(h.count("guardian_accounts")).toBe(2);
    expect(plan(who.caller).guardianAccountId).toBe(replies[0]?.body.id);
  });

  test("two for one owner have two salts and two addresses", async () => {
    const who = await k.ownWallet();
    const first = await withKit(who);
    k.bind(first.id, k.company(who.accountId));
    k.putAway(first.id);
    const second = (await k.plan(who)).body;
    const [a, b] = [k.account(first.id), k.account(second.id)];
    // The same owner and the same kit address: only the salt tells them apart.
    expect([b.owner, b.kit_address]).toEqual([a.owner, a.kit_address]);
    expect(b.salt_nonce).not.toBe(a.salt_nonce);
    expect(b.address).not.toBe(a.address);
  });

  test("no kit: nothing is planned, and the founder is told first of all", async () => {
    const who = await k.faceId();
    expect(await k.plan(who)).toEqual(refused("recovery_kit_required", 409));
    expect(refusalOf(() => ownerToPlan(h.founder, who.caller))).toEqual(
      coded("recovery_kit_required"),
    );
    expect(refusalOf(() => plan(who.caller))).toEqual(coded("recovery_kit_required"));
    expect(h.count("guardian_accounts")).toBe(0);
  });

  test("a chain whose contracts are not pinned plans nothing", async () => {
    const who = await k.ownWallet();
    await withKit(who);
    k.bind(k.rows("guardian_accounts")[0]?.guardian_account_id as string, k.company(who.accountId));
    h.founder.chainId = 1;
    expect((await k.plan(who)).status).toBe(500);
    expect(h.linesOf("founder_door_failed")).toEqual([doorFailed("founder_accounts_plan")]);
    expect(h.count("guardian_accounts")).toBe(1);
  });

  test("a rule of the tables that refuses it is a critical line, and the page hears nothing of it", async () => {
    const who = await k.ownWallet();
    await withKit(who);
    k.bind(k.rows("guardian_accounts")[0]?.guardian_account_id as string, k.company(who.accountId));
    h.db.exec(
      `CREATE TRIGGER stop BEFORE INSERT ON guardian_accounts
       BEGIN SELECT RAISE(ABORT, 'stop'); END`,
    );
    expect(await k.plan(who)).toEqual({
      status: 500,
      body: { error: { code: "internal_error", message: "internal error" } },
    });
    expect(h.linesOf("founder_door_failed")).toEqual([ruleOfTables("founder_accounts_plan")]);
  });

  test("a kit with no number left throws, with one critical line that names the kit only", async () => {
    const who = await k.ownWallet();
    await withKit(who);
    h.founder.kits.firstFree = () => undefined;
    k.bind(k.rows("guardian_accounts")[0]?.guardian_account_id as string, k.company(who.accountId));
    expect((await k.plan(who)).status).toBe(500);
    expect(h.linesOf("recovery_kit_full")).toEqual([
      expect.objectContaining({
        level: "error",
        severity: "CRITICAL",
        kitId: k.rows("recovery_kits")[0]?.kit_id,
      }),
    ]);
    // The door's own line is one more, and not a second critical one.
    expect(h.linesOf("founder_door_failed")).toEqual([doorFailed("founder_accounts_plan")]);
  });

  /** Whether the row was put away and another one, of the same owner, stands in its place. */
  async function plannedAgain(who: TestFounder, stale: Record<string, unknown>) {
    h.clock.ms += 1_000;
    const { status, body } = await k.plan(who);
    expect(status).toBe(200);
    expect(body.id).not.toBe(stale.guardian_account_id);
    expect(k.account(stale.guardian_account_id as string).out_of_use_at).toBe(h.clock.ms);
    const now = k.account(body.id);
    expect(now).toMatchObject({ owner: stale.owner, owner_kind: stale.owner_kind });
    expect((await k.plan(who)).body).toEqual(body);
    return now;
  }

  test.each(["ownWallet", "faceId"] as const)(
    "for another chain is not answered: it goes out of use, and one is planned for ours (%s)",
    async (founder) => {
      const who = await k[founder]();
      const { id } = await withKit(who);
      k.putAway(id);
      const stale: Record<string, unknown> = {
        ...k.account(id),
        guardian_account_id: `ga_${"a".repeat(32)}`,
        chain_id: KIT_CHAIN + 1,
        address: newKey().address,
        out_of_use_at: null,
      };
      const columns = Object.keys(stale);
      h.db
        .prepare(
          `INSERT INTO guardian_accounts (${columns.join(", ")})
           VALUES (${columns.map((c) => `@${c}`).join(", ")})`,
        )
        .run(stale);
      expect(await plannedAgain(who, stale)).toMatchObject({ chain_id: KIT_CHAIN });
    },
  );

  test("under a kit that was replaced is not answered: it goes out of use, and one is planned with the current kit", async () => {
    const who = await k.ownWallet();
    const stale = k.account((await withKit(who)).id);
    const { kits } = h.founder;
    kits.replace(stale.kit_id as string, h.clock.ms);
    const { accountId } = who;
    const { addresses, hash } = kit(1);
    const { kitId } = kits.keep({ accountId, addresses, addressesHash: hash, at: h.clock.ms });
    expect(await plannedAgain(who, stale)).toMatchObject({
      kit_id: kitId,
      kit_address: addresses[0],
    });
  });
});

describe("a company the founder drops", () => {
  test("six planned and dropped one after another leave the founder all their wallets", async () => {
    const who = await k.faceId();
    await withKit(who);
    for (let i = 0; i < 6; i += 1) {
      const { status, body } = await k.plan(who);
      expect([status, body.owner], `company ${i}`).toEqual([200, who.org.keys[1]?.address]);
      const company = k.company(who.accountId);
      k.bind(body.id, company);
      k.abandon(company);
      expect(ownerToPlan(h.founder, who.caller), `company ${i}`).toBe(who.org.keys[1]?.address);
    }
    await k.plan(who);
    const counting = k.rows("guardian_accounts").filter((r) => r.out_of_use_at === null);
    expect(counting).toHaveLength(1);
    expect(counting[0]?.kit_index).toBe(0);
  });

  test("something sent for it that can still land: its wallet stays taken until that is dead", async () => {
    const who = await k.faceId();
    await withKit(who);
    const { id, companyId } = await nextCompany(who, "ready");
    const hash = k.send(id);
    k.abandon(companyId);
    expect(release(who)).toBe(0);
    expect(ownerToPlan(h.founder, who.caller)).toBe(who.org.keys[2]?.address);
    expect((await k.plan(who)).body.owner).toBe(who.org.keys[2]?.address);
    expect(k.account(id).out_of_use_at).toBeNull();
    k.dead(hash);
    expect(release(who)).toBe(1);
    expect(k.account(id).out_of_use_at).toBe(h.clock.ms);
  });

  test("code read at its address, as planned or not: its wallet and its number of the kit stay taken for good", async () => {
    const who = await k.faceId();
    await withKit(who);
    const { id, companyId } = await nextCompany(who, "ready");
    const hash = k.send(id);
    k.codeSeen(id);
    k.dead(hash);
    k.abandon(companyId);
    expect(release(who)).toBe(0);
    expect(ownerToPlan(h.founder, who.caller)).toBe(who.org.keys[2]?.address);
    // The next company gets another of each.
    const next = await nextCompany(who);
    expect(k.account(id)).toMatchObject({ state: "planned", out_of_use_at: null });
    expect(k.account(next.id)).toMatchObject({ owner: who.org.keys[2]?.address, kit_index: 1 });
    // Created and out of use, as a dropped company's account ends: as taken as before.
    k.created(id);
    k.putAway(id);
    expect((await k.plan(who)).body.owner).toBe(who.org.keys[3]?.address);
    expect(k.rows("guardian_accounts").map((r) => r.kit_index)).toEqual(
      expect.arrayContaining([0, 1, 2]),
    );
  });

  test("puts away nothing of a company that goes on, of an account on chain, or of another founder", async () => {
    const who = await k.ownWallet();
    await withKit(who);
    const kept = await nextCompany(who);
    const onChain = await nextCompany(who, "ready");
    k.created(onChain.id);
    k.abandon(onChain.companyId);
    const other = await k.ownWallet();
    await withKit(other, 1);
    const theirs = await nextCompany(other);
    k.abandon(theirs.companyId);
    expect(release(who)).toBe(0);
    for (const { id } of [kept, onChain, theirs]) expect(k.account(id).out_of_use_at).toBeNull();
  });
});

describe("the account of a company", () => {
  test("is its one row in use", async () => {
    const who = await k.ownWallet();
    await withKit(who);
    const { id, companyId } = await nextCompany(who);
    const repo = h.founder.guardianAccounts;
    expect(guardianAccountInUse(repo, companyId)).toMatchObject({
      guardianAccountId: id,
      companyId,
      accountId: who.accountId,
      ownerKind: "sign_in_wallet",
    });
    expect(guardianAccountInUse(repo, k.company(who.accountId))).toBeUndefined();
    k.putAway(id);
    expect(guardianAccountInUse(repo, companyId)).toBeUndefined();
  });
});

describe("GET /founder/guardian-accounts", () => {
  test("every account of the founder, newest first, with what has become of each", async () => {
    const who = await k.ownWallet();
    const list = async (as = who) => (await h.get("/founder/guardian-accounts", as.token)).body;
    expect(await list()).toEqual({ accounts: [] });
    await withKit(who);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push((await nextCompany(who, "ready")).id);
      h.clock.ms += 1_000;
    }
    const [onChain, sent, gone] = ids as [string, string, string];
    k.created(onChain);
    const hash = k.send(sent);
    k.putAway(gone);
    const planned = (await k.plan(who)).body.id;
    const seen = async () =>
      (await list()).accounts.map((a: GuardianAccountView) => [a.id, a.state, a.inUse]);
    expect(await seen()).toEqual([
      [planned, "planned", true],
      [gone, "planned", false],
      [sent, "creating", true],
      [onChain, "created", true],
    ]);
    k.dead(hash);
    expect((await seen())[2]).toEqual([sent, "planned", true]);
    // Another founder sees their own only.
    const other = await k.ownWallet();
    expect(await list(other)).toEqual({ accounts: [] });
  });
});

test("two writes that name the same accounts in another order both finish", async () => {
  const who = await k.ownWallet();
  const named = (...ids: string[]) =>
    writeForOwners(h.founder, who.caller, { owners: () => [], rows: () => ids, write: () => ids });
  expect(await Promise.all([named("a", "b"), named("b", "a")])).toEqual([
    ["a", "b"],
    ["b", "a"],
  ]);
}, 5_000);

describe("what changes while a door checks the owners", () => {
  const seen: string[] = [];
  beforeEach(() => {
    seen.length = 0;
  });
  /** Two reads at each start: another row at each of the first `changes`. */
  const movingRows = (who: TestFounder, changes: number) => {
    let reads = 0;
    return writeForOwners(h.founder, who.caller, {
      owners: () => [],
      rows: () => {
        const id = `row ${Math.min(reads, changes)}`;
        reads += 1;
        seen.push(id);
        return [id];
      },
      write: () => "written",
    });
  };
  const gaveUp = () => h.linesOf("founder_write_gave_up");

  test("makes it start over, five times at most", async () => {
    const who = await k.ownWallet();
    expect(await movingRows(who, 8)).toBe("written");
    expect(seen).toHaveLength(10);
    expect(gaveUp()).toEqual([]);
  });

  test("and then it writes nothing, with one warning line that names nobody", async () => {
    const who = await k.ownWallet();
    await expect(movingRows(who, 9)).rejects.toMatchObject({
      code: "guardian_accounts_closed",
      status: 503,
    });
    expect(seen).toHaveLength(10);
    const line = {
      opslog: "founder_write_gave_up",
      at: expect.any(String),
      level: "warn",
      starts: 5,
    };
    expect(gaveUp()).toEqual([line]);
  });

  test("an owner that is another one each time ends the same way", async () => {
    const who = await k.ownWallet();
    let written = false;
    const writing = writeForOwners(h.founder, who.caller, {
      owners: () => [newKey().address],
      write: () => {
        written = true;
      },
    });
    await expect(writing).rejects.toMatchObject({ code: "guardian_accounts_closed" });
    expect([written, gaveUp().length]).toEqual([false, 1]);
  });
});

describe("the plan door", () => {
  test("six asked a minute for an account, before anything is read or written; its kit has its own count", async () => {
    h.founder.planBucket = bucket;
    const who = await k.ownWallet();
    const other = await k.ownWallet();
    for (let i = 0; i < 6; i += 1)
      expect(await k.plan(who), `${i}`).toEqual(refused("recovery_kit_required", 409));
    expect(await k.plan(who)).toEqual(refused("rate_limited", 429));
    await withKit(who);
    k.bind(k.rows("guardian_accounts")[0]?.guardian_account_id as string, k.company(who.accountId));
    const before = k.rows("guardian_accounts");
    expect(await k.plan(who)).toEqual(refused("rate_limited", 429));
    expect(k.rows("guardian_accounts")).toEqual(before);
    // Another account has its own, and the server itself takes none.
    expect((await k.plan(other)).status).toBe(409);
    expect(plan(who.caller)).toMatchObject({ companyId: null });
  });

  test("checks the owner's wallet before anything is planned", async () => {
    h.close();
    const asked: string[] = [];
    let verdict: "clear" | "hit" = "clear";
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
    const who = await k.faceId();
    const first = await withKit(who);
    k.bind(first.id, k.company(who.accountId));
    verdict = "hit";
    const reply = await k.plan(who);
    expect([reply.status, reply.body.error.code]).toEqual([409, "request_under_review"]);
    expect(h.count("guardian_accounts")).toBe(1);
    expect(asked).toEqual([1, 2].map((n) => who.org.keys[n]?.address.toLowerCase()));
  });

  test("a wallet its account let go of while the door waited plans nothing", async () => {
    h.close();
    let wait = false;
    const called = deferred<void>();
    const answer = deferred<void>();
    start({
      screening: (db, now) => ({
        ...clearScreening(db, now),
        wallets: {
          provider: "sandbox",
          scope: null,
          screenWallet: async () => {
            if (wait) {
              called.resolve();
              await answer.promise;
            }
            return { verdict: "clear", matches: [], partial: false };
          },
        },
      }),
    });
    const who = await k.faceId();
    const first = await withKit(who);
    k.addWallet(who.accountId, newKey().address);
    k.bind(first.id, k.company(who.accountId));
    wait = true;
    const planning = k.plan(who);
    await called.promise;
    k.endWallet(who.accountId, who.key.address);
    answer.resolve();
    expect((await planning).status).toBe(401);
    expect(h.count("guardian_accounts")).toBe(1);
    expect(h.linesOf("founder_door_failed")).toEqual([]);
  });

  test("the account it would answer was bound while the door waited: the next one is planned, for a wallet that was checked", async () => {
    h.close();
    const asked: string[] = [];
    let meanwhile = () => {};
    start({
      screening: (db, now) => ({
        ...clearScreening(db, now),
        wallets: {
          provider: "sandbox",
          scope: null,
          screenWallet: async (address: string) => {
            asked.push(address.toLowerCase());
            meanwhile();
            return { verdict: "clear", matches: [], partial: false };
          },
        },
      }),
    });
    const who = await k.faceId();
    const first = await withKit(who);
    // The verdict of a day ago no longer counts, so the wallet is asked about again.
    h.clock.ms += 25 * 60 * 60 * 1000;
    meanwhile = () => {
      meanwhile = () => {};
      k.bind(first.id, k.company(who.accountId));
    };
    const { status, body } = await k.plan(who);
    expect(status).toBe(200);
    expect(body).toMatchObject({ owner: who.org.keys[2]?.address, companyId: null });
    expect(k.account(first.id).out_of_use_at).toBeNull();
    expect(asked).toEqual([1, 1, 2].map((n) => who.org.keys[n]?.address.toLowerCase()));
  });

  test("a wallet that did not sign in to the account cannot be a caller of it", async () => {
    const who = await k.ownWallet();
    await withKit(who);
    const stranger = await k.ownWallet();
    expect(await k.plan(stranger)).toEqual(refused("recovery_kit_required", 409));
    expect((await k.plan({ token: "none" })).status).toBe(401);
  });
});
