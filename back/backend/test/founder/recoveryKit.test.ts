/**
 * A founder's recovery kit, kept: the hundred addresses it makes, under one approval that their
 * sign-in wallet and each of the hundred sign. What decides here is for life once a company's
 * account is on chain, so each case looks at every row the door may write.
 */
import { type Address, concat, keccak256, zeroAddress } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  KIT_APPROVAL_MAX_AGE_SECONDS,
  KIT_SIZE,
  KIT_STATEMENT,
  kitAddressesHash,
  kitApprovalTypedData,
  moveReservations,
} from "../../src/founder/recoveryKit";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { withKeyedLock } from "../../src/payments/keyedMutex";
import {
  type FounderHarness,
  deferred,
  founderHarness,
  newKey,
  passkeyFor,
} from "../helpers/founderFakes";
import {
  type TestFounder,
  type TestKit,
  approval,
  founderKits,
  kit,
  kitOf,
  ruleOfTables,
} from "../helpers/founderKits";
import { clearScreening } from "../helpers/screeningFixtures";

let h: FounderHarness;
let k: ReturnType<typeof founderKits>;
/** The accounts' own bucket, which runs on the machine's clock: only its own test spends it. */
let bucket: FounderHarness["founder"]["kitBucket"];
function start(p: Parameters<typeof founderHarness>[0] = {}) {
  h = founderHarness({ invitationRequired: false, ...p });
  k = founderKits(h);
  bucket = h.founder.kitBucket;
  h.founder.kitBucket = () => ({ take: () => true });
}
beforeEach(() => start());
afterEach(() => h.close());

const TABLES = ["recovery_kits", "recovery_kit_addresses", "guardian_accounts"] as const;
/** Every row a kept kit writes, for a before and an after. */
const stored = () => TABLES.map((table) => k.rows(table));
const refused = (code: string, status: number) => ({
  status,
  body: { error: { code, message: LEGAL_BODY_SENTENCES[code] } },
});
/** The kit with the address at `place` made by another key. */
const withKey = (from: TestKit, place: number, key = newKey()): TestKit =>
  kitOf(from.keys.map((own, i) => (i === place ? key : own)));
/** Restarts the server with another answer of the screener of wallets. */
type Screener = NonNullable<ReturnType<typeof clearScreening>["wallets"]>;
const withScreener = (screenWallet: Screener["screenWallet"]) => {
  h.close();
  start({
    screening: (db, now) => ({
      ...clearScreening(db, now),
      wallets: { provider: "sandbox", scope: null, screenWallet },
    }),
  });
};

describe("what is approved", () => {
  test("the hash is of the addresses, 20 bytes each, in order", () => {
    const { addresses } = kit(0);
    expect(kitAddressesHash(addresses)).toBe(keccak256(concat(addresses)));
    expect(kitAddressesHash(addresses.map((a) => a.toLowerCase() as Address))).toBe(kit(0).hash);
    expect(kitAddressesHash([...addresses].reverse())).not.toBe(kit(0).hash);
    expect([KIT_SIZE, KIT_APPROVAL_MAX_AGE_SECONDS]).toEqual([100, 600]);
  });

  test("names the account, the list and the time, in words the founder reads", async () => {
    const who = await k.ownWallet();
    const p = { chainId: 7, accountId: who.accountId, addressesHash: kit(0).hash, issuedAt: 9 };
    expect(kitApprovalTypedData(p)).toMatchObject({
      domain: { name: "Novi Corpus", version: "1", chainId: 7 },
      primaryType: "RecoveryKit",
      types: {
        RecoveryKit: [
          { name: "statement", type: "string" },
          { name: "account", type: "string" },
          { name: "addresses", type: "bytes32" },
          { name: "issuedAt", type: "uint256" },
        ],
      },
      message: { statement: KIT_STATEMENT, account: who.accountId, addresses: kit(0).hash },
    });
    expect(KIT_STATEMENT).toBe(
      "I keep this recovery kit for my account with Novi Corpus. It can bring my account back if I lose my sign-in.",
    );
  });

  test("the door gives it ready for a wallet, and what the wallet signs is accepted", async () => {
    const who = await k.ownWallet();
    const given = await k.post(who, "/founder/kit/message", { addressesHash: kit(0).hash });
    expect(given.status).toBe(200);
    const { typedData, issuedAt } = given.body;
    expect(issuedAt).toBe(k.nowSec());
    const kept = await k.post(who, "/founder/kit", {
      addresses: kit(0).addresses,
      signatures: await Promise.all(kit(0).keys.map((key) => key.signTypedData(typedData))),
      issuedAt,
      signature: await who.key.signTypedData(typedData),
    });
    expect(kept.status).toBe(201);
    // Nothing is written for the asking.
    expect(h.count("recovery_kits")).toBe(1);
  });
});

describe("the first kit", () => {
  test("is kept with its hundred addresses, and the first account is planned with it", async () => {
    const who = await k.ownWallet();
    const reply = await k.keep(who, kit(0));
    const [account] = k.rows("guardian_accounts");
    expect(reply).toEqual({
      status: 201,
      body: {
        kit: { keptAt: h.clock.ms, addressesHash: kit(0).hash, used: 1, size: 100 },
        planned: {
          id: account?.guardian_account_id,
          guardianAccount: account?.address,
          owner: who.key.address,
          ownerIs: "sign_in_wallet",
          companyId: null,
          state: "planned",
          inUse: true,
        },
        rebound: [],
        replaced: false,
      },
    });
    expect(k.rows("recovery_kits")).toEqual([
      {
        kit_id: expect.stringMatching(/^kit_[0-9a-f]{32}$/),
        account_id: who.accountId,
        state: "current",
        addresses_hash: kit(0).hash,
        kept_at: h.clock.ms,
        replaced_at: null,
      },
    ]);
    const kitId = k.rows("recovery_kits")[0]?.kit_id;
    expect(k.rows("recovery_kit_addresses")).toEqual(
      kit(0).addresses.map((address, kit_index) => ({ kit_id: kitId, kit_index, address })),
    );
    expect(account).toMatchObject({
      kit_id: kitId,
      kit_index: 0,
      kit_address: kit(0).addresses[0],
    });
  });

  test("a Face ID founder keeps one too, and their first owner wallet is planned", async () => {
    const who = await k.faceId();
    const { status, body } = await k.keep(who, kit(0));
    expect(status).toBe(201);
    expect(body.planned).toMatchObject({
      owner: who.org.keys[1]?.address,
      ownerIs: "owner_wallet",
    });
  });

  test("where Face ID is not configured, a founder with their own wallet keeps one", async () => {
    h.close();
    start({ faceId: false });
    const who = await k.ownWallet();
    expect((await k.keep(who, kit(0))).status).toBe(201);
  });

  test("an address typed in another letter case is the same, and is stored checksummed", async () => {
    const who = await k.ownWallet();
    const body = await approval(who, kit(0), k.nowSec());
    body.addresses = body.addresses.map((a) => a.toLowerCase());
    expect((await k.post(who, "/founder/kit", body)).status).toBe(201);
    expect(k.rows("recovery_kit_addresses").map((r) => r.address)).toEqual(kit(0).addresses);
  });

  test("nothing is written when the last row cannot be: the kit and the account come together", async () => {
    const who = await k.ownWallet();
    h.db.exec(
      `CREATE TRIGGER stop BEFORE INSERT ON guardian_accounts
       BEGIN SELECT RAISE(ABORT, 'stop'); END`,
    );
    const reply = await k.keep(who, kit(0));
    expect([reply.status, reply.body.error.code]).toEqual([500, "internal_error"]);
    expect(h.linesOf("founder_door_failed")).toEqual([ruleOfTables("founder_kit_keep")]);
    expect(stored()).toEqual([[], [], []]);
    h.db.exec("DROP TRIGGER stop");
    expect((await k.keep(who, kit(0))).status).toBe(201);
  });
});

describe("a list that is not a kit", () => {
  /** The one answer of every list that cannot be kept, and nothing written. */
  async function notAccepted(who: TestFounder, list: TestKit, why: string) {
    const before = stored();
    const reply = await k.post(who, "/founder/kit", await approval(who, list, k.nowSec()));
    expect(reply, why).toEqual(refused("kit_not_accepted", 409));
    expect(stored(), why).toEqual(before);
  }

  test("99 addresses, 101, one twice, one twice in two spellings, the zero address, no address", async () => {
    const who = await k.ownWallet();
    const { keys, addresses } = kit(0);
    const first = addresses[0] as Address;
    const typed = (list: string[]): TestKit => ({ ...kit(0), addresses: list as Address[] });
    const lists: [string, TestKit][] = [
      ["99", kitOf(keys.slice(1))],
      ["101", kitOf([...keys, newKey()])],
      ["one twice", withKey(kit(0), 7, keys[3])],
      ["two spellings", typed([...addresses.slice(0, 99), first.toLowerCase()])],
      ["zero", typed([...addresses.slice(0, 99), zeroAddress])],
      ["no address", typed([...addresses.slice(0, 99), "0x12"])],
    ];
    for (const [why, list] of lists) await notAccepted(who, list, why);
    // A shape is no news to an operator.
    expect(h.linesOf("recovery_kit_not_accepted")).toEqual([]);
  });

  test("an address that is something to us already, whatever it is: one answer, and a count for the operator", async () => {
    const platform = newKey();
    h.close();
    start({ platform: [platform.address] });
    const who = await k.ownWallet();
    const stranger = await k.ownWallet();
    const face = await k.faceId();
    expect((await k.keep(stranger, kit(1))).status).toBe(201);
    // A kit that was replaced stays taken too.
    expect((await k.keep(stranger, kit(2))).status).toBe(201);

    const taken = {
      "the founder's own wallet": who.key,
      "another founder's wallet": stranger.key,
      "an owner wallet kept for a founder": face.org.keys[3],
      "an address of another founder's kit": kit(2).keys[40],
      "an address of a kit that was replaced": kit(1).keys[99],
      "the platform's": platform,
    };
    for (const [why, key] of Object.entries(taken))
      await notAccepted(who, withKey(kit(0), 50, key), why);
    const lines = h.linesOf("recovery_kit_not_accepted");
    expect(lines).toHaveLength(Object.keys(taken).length);
    for (const line of lines) expect(line).toMatchObject({ level: "warn", taken: 1 });
  });

  test("an address that becomes an account's wallet while the owner is screened is found out", async () => {
    const called = deferred<void>();
    const answer = deferred<void>();
    withScreener(async () => {
      called.resolve();
      await answer.promise;
      return { verdict: "clear", matches: [], partial: false };
    });
    const who = await k.ownWallet();
    const other = newKey();
    const keeping = k.keep(who, withKey(kit(0), 12, other));
    await called.promise;
    await k.ownWallet(other);
    answer.resolve();
    expect(await keeping).toEqual(refused("kit_not_accepted", 409));
    expect(stored()).toEqual([[], [], []]);
  });
});

describe("an approval that is not the founder's, or not of now", () => {
  async function notValid(who: TestFounder, body: unknown, why: string) {
    expect(await k.post(who, "/founder/kit", body), why).toEqual(
      refused("kit_approval_not_valid", 400),
    );
    expect(stored(), why).toEqual([[], [], []]);
  }

  test("a stolen session keeps nothing: the sign-in wallet has not signed", async () => {
    const who = await k.ownWallet();
    const thief = newKey();
    // The kit and every one of its signatures are the thief's own, the session is the founder's.
    const stolen = { ...who, key: thief };
    await notValid(stolen, await approval(stolen, kit(0), k.nowSec()), "another wallet signed");
    const body = await approval(who, kit(0), k.nowSec());
    await notValid(who, { ...body, signature: "0x" }, "nobody signed");
    await notValid(who, { ...body, signature: `0x${"00".repeat(65)}` }, "zeros");
    // A signature the wallet did make, longer than a wallet's own.
    await notValid(who, { ...body, signature: `${body.signature}00` }, "66 bytes");
  });

  test("another wallet of the same account did not sign in here", async () => {
    const who = await k.ownWallet();
    const second = newKey();
    k.addWallet(who.accountId, second.address);
    const as = { ...who, key: second };
    await notValid(who, await approval(as, kit(0), k.nowSec()), "the account's other wallet");
    // Signed in with it, it may.
    const again = await k.ownWallet(second);
    expect(again.accountId).toBe(who.accountId);
    expect((await k.keep(again, kit(0))).status).toBe(201);
  });

  test("older than ten minutes, or of a time that has not come", async () => {
    const who = await k.ownWallet();
    await notValid(who, await approval(who, kit(0), k.nowSec() - 601), "601 seconds old");
    await notValid(who, await approval(who, kit(0), k.nowSec() + 1), "of a second from now");
    expect(
      (await k.post(who, "/founder/kit", await approval(who, kit(0), k.nowSec() - 600))).status,
    ).toBe(201);
  });

  test("made for another chain, another account, another list, or another time than it says", async () => {
    const who = await k.ownWallet();
    const other = await k.ownWallet();
    const at = k.nowSec();
    await notValid(who, await approval(who, kit(0), at, { chainId: 1 }), "another chain");
    await notValid(
      who,
      await approval(who, kit(0), at, { accountId: other.accountId }),
      "another account",
    );
    await notValid(who, await approval(who, kit(0), at, { hash: kit(1).hash }), "another list");
    const body = await approval(who, kit(0), at);
    await notValid(who, { ...body, issuedAt: at + 1 }, "another time");
    const [a, b, ...rest] = body.addresses;
    await notValid(who, { ...body, addresses: [b, a, ...rest] }, "another order");
  });

  test("one of the hundred signed by its neighbour, by the founder, or not at all", async () => {
    const who = await k.ownWallet();
    const body = await approval(who, kit(0), k.nowSec());
    const { signatures } = body;
    const last = signatures.slice(0, 99);
    await notValid(
      who,
      { ...body, signatures: [...last, signatures[98]] },
      "the last by its neighbour",
    );
    const swapped = [signatures[1], signatures[0], ...signatures.slice(2)];
    await notValid(who, { ...body, signatures: swapped }, "the first two swapped");
    await notValid(who, { ...body, signatures: [...last, body.signature] }, "by the founder");
    await notValid(who, { ...body, signatures: last }, "one missing");
    await notValid(who, { ...body, signatures: [] }, "none");
    await notValid(who, { ...body, signatures: [...signatures, signatures[0]] }, "one too many");
  });

  test("so nobody writes down a founder's public wallet and shuts them out", async () => {
    const founder = newKey();
    const stranger = await k.ownWallet();
    const addresses = [founder.address, ...kit(0).addresses.slice(1)];
    // Only the signature of the founder's wallet is missing: the stranger does not hold it.
    const hash = kitAddressesHash(addresses);
    const body = await approval(stranger, kit(0), k.nowSec(), { hash });
    await notValid(stranger, { ...body, addresses }, "a wallet the stranger does not hold");
    expect((await h.signIn(founder)).status).toBe(200);
  });
});

describe("how often", () => {
  test("six posts a minute for an account, before a signature is looked at", async () => {
    h.founder.kitBucket = bucket;
    const who = await k.ownWallet();
    const other = await k.ownWallet();
    const good = await approval(who, kit(0), k.nowSec());
    const bad = { ...good, signature: "0x" };
    for (let i = 0; i < 6; i += 1)
      expect((await k.post(who, "/founder/kit", bad)).status, `post ${i}`).toBe(400);
    expect(await k.post(who, "/founder/kit", good)).toEqual(refused("rate_limited", 429));
    expect(stored()).toEqual([[], [], []]);
    // Another account has its own.
    expect((await k.keep(other, kit(1))).status).toBe(201);
  });

  test("three kits a day for an account; the same list again is not one", async () => {
    const who = await k.ownWallet();
    for (const n of [0, 1, 2]) expect((await k.keep(who, kit(n))).status).toBe(201);
    expect((await k.keep(who, kit(2))).status).toBe(200);
    const before = stored();
    expect(await k.keep(who, kit(3))).toEqual(refused("request_too_many", 429));
    expect(stored()).toEqual(before);
    h.clock.ms += 24 * 60 * 60 * 1000 - 1;
    expect((await k.keep(who, kit(3))).status).toBe(429);
    // Another account has its own count.
    expect((await k.keep(await k.ownWallet(), kit(4))).status).toBe(201);
    h.clock.ms += 1;
    expect((await k.keep(who, kit(3))).status).toBe(201);
  });

  test("three a day too for kits that are sent together", async () => {
    const who = await k.ownWallet();
    const bodies = await Promise.all([0, 1, 2, 3].map((n) => approval(who, kit(n), k.nowSec())));
    const replies = await Promise.all(bodies.map((body) => k.post(who, "/founder/kit", body)));
    expect(replies.map((r) => r.status).sort()).toEqual([201, 201, 201, 429]);
    expect(h.count("recovery_kits")).toBe(3);
  });
});

describe("the same list again", () => {
  test("answers the same, 200, and writes nothing", async () => {
    const who = await k.ownWallet();
    const first = await k.keep(who, kit(0));
    const before = stored();
    h.clock.ms += 5_000;
    const again = await k.keep(who, kit(0));
    expect(again).toEqual({ status: 200, body: first.body });
    expect(stored()).toEqual(before);
  });

  test("after a replacement whose answer was lost, says what was replaced and bound again", async () => {
    const who = await k.ownWallet();
    k.bind((await k.keep(who, kit(0))).body.planned.id, k.company(who.accountId));
    // Bound at the very moment the first kit was kept, and not again.
    expect((await k.keep(who, kit(0))).body).toMatchObject({ replaced: false, rebound: [] });
    h.clock.ms += 5_000;
    const first = await k.keep(who, kit(1));
    expect(first.body).toMatchObject({ replaced: true, rebound: [{}] });
    h.clock.ms += 5_000;
    expect(await k.keep(who, kit(1))).toEqual({ status: 200, body: first.body });
    // A company that came since was not bound again.
    k.bind(first.body.planned.id, k.company(who.accountId));
    expect((await k.keep(who, kit(1))).body.rebound).toEqual(first.body.rebound);
  });

  test("two posts at once are one kit", async () => {
    const who = await k.faceId();
    const body = await approval(who, kit(0), k.nowSec());
    const replies = await Promise.all([
      k.post(who, "/founder/kit", body),
      k.post(who, "/founder/kit", body),
    ]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(replies[0]?.body).toEqual(replies[1]?.body);
    expect(TABLES.map(h.count)).toEqual([1, 100, 1]);
  });

  test("another founder who posts it is refused", async () => {
    await k.keep(await k.ownWallet(), kit(0));
    const other = await k.ownWallet();
    expect(await k.keep(other, kit(0))).toEqual(refused("kit_not_accepted", 409));
  });
});

describe("another list while a kit is current", () => {
  test("before any company, it takes the kit's place, and the account's address changes", async () => {
    const who = await k.faceId();
    const first = (await k.keep(who, kit(0))).body;
    h.clock.ms += 1_000;
    const { status, body } = await k.keep(who, kit(1));
    expect(status).toBe(201);
    expect(body).toMatchObject({
      kit: { addressesHash: kit(1).hash, keptAt: h.clock.ms, used: 1 },
      planned: { owner: first.planned.owner, ownerIs: "owner_wallet", companyId: null },
      rebound: [],
      replaced: true,
    });
    expect(body.planned.guardianAccount).not.toBe(first.planned.guardianAccount);
    expect(k.rows("recovery_kits").map((r) => [r.state, r.replaced_at])).toEqual(
      expect.arrayContaining([
        ["replaced", h.clock.ms],
        ["current", null],
      ]),
    );
    expect(k.account(first.planned.id)).toMatchObject({
      state: "planned",
      out_of_use_at: h.clock.ms,
    });
    // The new account is protected by the new kit.
    expect(k.account(body.planned.id).kit_address).toBe(kit(1).addresses[0]);
  });

  test("each company bound to the old kit keeps its owner and gets the new kit", async () => {
    const who = await k.faceId();
    const one = (await k.keep(who, kit(0))).body.planned;
    const companies = [k.company(who.accountId), k.company(who.accountId, "ready")];
    k.bind(one.id, companies[0] as string);
    const two = (await k.plan(who)).body;
    k.bind(two.id, companies[1] as string);
    const three = (await k.plan(who)).body;
    h.clock.ms += 1_000;

    const { status, body } = await k.keep(who, kit(1));
    expect(status).toBe(201);
    expect(body.planned).toMatchObject({ owner: three.owner, companyId: null, inUse: true });
    const byCompany = new Map(
      body.rebound.map((v: { companyId: string }) => [v.companyId, v] as const),
    );
    expect(byCompany.size).toBe(2);
    for (const [i, old] of [one, two].entries()) {
      expect(byCompany.get(companies[i])).toMatchObject({
        owner: old.owner,
        ownerIs: "owner_wallet",
        state: "planned",
        inUse: true,
      });
      expect(k.account(old.id).out_of_use_at).toBe(h.clock.ms);
    }
    // Every row in use is under the new kit, each with an address of its own.
    const inUse = k.rows("guardian_accounts").filter((r) => r.out_of_use_at === null);
    expect(inUse).toHaveLength(3);
    expect(new Set(inUse.map((r) => r.address)).size).toBe(3);
    for (const row of inUse) expect(kit(1).addresses).toContain(row.kit_address);
  });

  test("a company the founder dropped is not bound again", async () => {
    const who = await k.ownWallet();
    const one = (await k.keep(who, kit(0))).body.planned;
    const company = k.company(who.accountId);
    k.bind(one.id, company);
    k.abandon(company);
    const { body } = await k.keep(who, kit(1));
    expect(body.rebound).toEqual([]);
    expect(k.account(one.id).out_of_use_at).toBe(h.clock.ms);
  });

  test("something sent that can still land: refused, and nothing changes; once it is dead, it is replaced", async () => {
    const who = await k.ownWallet();
    const { id } = (await k.keep(who, kit(0))).body.planned;
    k.bind(id, k.company(who.accountId, "ready"));
    const hash = k.send(id);
    const before = stored();
    expect(await k.keep(who, kit(1))).toEqual(refused("kit_in_use", 409));
    expect(stored()).toEqual(before);
    // The same list is still the kit they hold.
    expect((await k.keep(who, kit(0))).status).toBe(200);
    k.dead(hash);
    expect((await k.keep(who, kit(1))).status).toBe(201);
  });

  test("an account on chain: refused, and nothing changes", async () => {
    const who = await k.ownWallet();
    const { id } = (await k.keep(who, kit(0))).body.planned;
    k.bind(id, k.company(who.accountId, "ready"));
    k.created(id);
    const before = stored();
    expect(await k.keep(who, kit(1))).toEqual(refused("kit_in_use", 409));
    expect(stored()).toEqual(before);
  });

  test("code read at an account's address, whatever became of what was sent: refused, and nothing changes", async () => {
    const who = await k.ownWallet();
    const { id } = (await k.keep(who, kit(0))).body.planned;
    const company = k.company(who.accountId, "ready");
    k.bind(id, company);
    k.codeSeen(id);
    for (const dropped of [false, true]) {
      if (dropped) k.abandon(company);
      const before = stored();
      expect(await k.keep(who, kit(1)), `${dropped}`).toEqual(refused("kit_in_use", 409));
      expect(stored()).toEqual(before);
    }
  });

  test("something sent while the door waits for the account's turn is seen", async () => {
    const who = await k.ownWallet();
    const { id } = (await k.keep(who, kit(0))).body.planned;
    k.bind(id, k.company(who.accountId, "ready"));
    const held = deferred<void>();
    const sending = withKeyedLock(`guardian-account:${id}`, async () => {
      await held.promise;
      k.send(id);
    });
    let done = false;
    const keeping = k.keep(who, kit(1)).then((reply) => {
      done = true;
      return reply;
    });
    // Long enough for everything but the lock: the hundred signatures are checked by then.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(done).toBe(false);
    held.resolve();
    await sending;
    expect(await keeping).toEqual(refused("kit_in_use", 409));
    expect(h.count("recovery_kits")).toBe(1);
  });

  test("an account planned while the door waits is waited for too", async () => {
    const who = await k.ownWallet();
    const first = (await k.keep(who, kit(0))).body.planned.id;
    const turns = [deferred<void>(), deferred<void>()] as const;
    const one = withKeyedLock(`guardian-account:${first}`, () => turns[0].promise);
    const keeping = k.keep(who, kit(1));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    // Meanwhile a company takes the account, and the next one goes to a second company.
    k.bind(first, k.company(who.accountId));
    const second = (await k.plan(who)).body.id;
    k.bind(second, k.company(who.accountId, "ready"));
    const two = withKeyedLock(`guardian-account:${second}`, async () => {
      await turns[1].promise;
      k.send(second);
    });
    turns[0].resolve();
    await one;
    await new Promise((resolve) => setTimeout(resolve, 100));
    turns[1].resolve();
    await two;
    expect(await keeping).toEqual(refused("kit_in_use", 409));
    expect(h.count("recovery_kits")).toBe(1);
  });

  test("no owner wallet is left for one more company: the kit is replaced all the same", async () => {
    const who = await k.faceId();
    let planned = (await k.keep(who, kit(0))).body.planned;
    for (let i = 0; i < 4; i += 1) {
      k.bind(planned.id, k.company(who.accountId));
      if (i < 3) planned = (await k.plan(who)).body;
    }
    const { status, body } = await k.keep(who, kit(1));
    expect(status).toBe(201);
    expect(body.planned).toBeNull();
    expect(body.rebound).toHaveLength(4);
    expect(new Set(body.rebound.map((v: { owner: Address }) => v.owner)).size).toBe(4);
    expect((await k.keep(who, kit(1))).body).toEqual(body);
  });

  test("nothing changes when the last write fails", async () => {
    const who = await k.ownWallet();
    const { id } = (await k.keep(who, kit(0))).body.planned;
    k.bind(id, k.company(who.accountId));
    const before = stored();
    // The unbound account is the last row written.
    h.db.exec(
      `CREATE TRIGGER stop BEFORE INSERT ON guardian_accounts WHEN NEW.company_id IS NULL
       BEGIN SELECT RAISE(ABORT, 'stop'); END`,
    );
    expect((await k.keep(who, kit(1))).status).toBe(500);
    expect(h.linesOf("founder_door_failed")).toEqual([ruleOfTables("founder_kit_keep")]);
    expect(stored()).toEqual(before);
  });

  test("a founder whose first wallet was taken for one of their own: their company keeps that owner once the sign-up is finished", async () => {
    // Turnkey made the account, and our last step failed.
    vi.spyOn(h.founder.reserved, "reserve").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    expect((await h.register(passkeyFor(await h.challenge()))).status).toBe(503);
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);
    const org = [...h.turnkey.orgs.values()].at(-1);
    const [first, second, third] = org?.keys ?? [];
    if (!org || !first || !second || !third) throw new Error("no account was made");
    // Turnkey's filter misses the wallet and the page sends no id: anybody's own wallet.
    h.turnkey.blind();
    const who = await k.ownWallet(first);
    const own = { owner: first.address, ownerIs: "sign_in_wallet" };
    const { planned } = (await k.keep(who, kit(0))).body;
    expect(planned).toMatchObject(own);
    const companyId = k.company(who.accountId);
    k.bind(planned.id, companyId);
    // With the id, the sign-up is finished on that account.
    const signedIn = await h.signIn(first, { subOrganizationId: org.id });
    expect([signedIn.status, signedIn.body.accountId]).toEqual([200, who.accountId]);
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "ready" })]);

    // The kit is lost with nothing on chain. And the next one too.
    for (const n of [1, 2]) {
      const { status, body } = await k.keep({ ...who, token: signedIn.body.token }, kit(n));
      expect(status, `kit ${n}`).toBe(201);
      expect(body.rebound).toEqual([expect.objectContaining({ ...own, companyId, inUse: true })]);
      expect(k.account(body.rebound[0].id).kit_address).toBe(kit(n).addresses[0]);
      // The founder's next company is given a wallet kept for it.
      expect(body.planned).toMatchObject({ owner: second.address, ownerIs: "owner_wallet" });
    }
    const next = h.founder.guardianAccounts.unbound(who.accountId);
    k.bind(next?.guardianAccountId as string, k.company(who.accountId));
    expect((await k.plan({ token: signedIn.body.token })).body).toMatchObject({
      owner: third.address,
      ownerIs: "owner_wallet",
    });
  });
});

describe("the check of the owner's wallet", () => {
  test("a wallet under review keeps nothing, and the wallet asked about is the owner", async () => {
    const asked: string[] = [];
    withScreener(async (address) => {
      asked.push(address.toLowerCase());
      return { verdict: "hit", matches: [], partial: false };
    });
    const who = await k.faceId();
    const reply = await k.keep(who, kit(0));
    expect([reply.status, reply.body.error.code]).toEqual([409, "request_under_review"]);
    expect(asked).toEqual([who.org.keys[1]?.address.toLowerCase()]);
    expect(stored()).toEqual([[], [], []]);
  });

  test("is made for the owner of each company that is bound again too", async () => {
    const asked: string[] = [];
    withScreener(async (address) => {
      asked.push(address.toLowerCase());
      return { verdict: "clear", matches: [], partial: false };
    });
    const who = await k.faceId();
    k.bind((await k.keep(who, kit(0))).body.planned.id, k.company(who.accountId));
    // The verdict of a day ago no longer counts.
    h.clock.ms += 25 * 60 * 60 * 1000;
    asked.length = 0;
    expect((await k.keep(who, kit(1))).status).toBe(201);
    expect(asked.sort()).toEqual(
      [1, 2].map((n) => String(who.org.keys[n]?.address.toLowerCase())).sort(),
    );
  });

  test("no answer of the screener keeps nothing", async () => {
    withScreener(async () => ({ verdict: "error", matches: [], partial: false }));
    const reply = await k.keep(await k.ownWallet(), kit(0));
    expect([reply.status, reply.body.error.code]).toEqual([503, "request_check_pending"]);
    expect(stored()).toEqual([[], [], []]);
  });
});

test("a wallet its account let go of while the door waited keeps nothing", async () => {
  const called = deferred<void>();
  const answer = deferred<void>();
  withScreener(async () => {
    called.resolve();
    await answer.promise;
    return { verdict: "clear", matches: [], partial: false };
  });
  const who = await k.ownWallet();
  const keeping = k.keep(who, kit(0));
  await called.promise;
  k.endWallet(who.accountId, who.key.address);
  answer.resolve();
  expect((await keeping).status).toBe(401);
  expect(stored()).toEqual([[], [], []]);
});

describe("an address of a kit", () => {
  test("does not sign in, whoever's kit it is, current or replaced, and opens no account", async () => {
    const who = await k.ownWallet();
    await k.keep(who, kit(0));
    await k.keep(who, kit(1));
    const accounts = h.count("accounts");
    for (const key of [kit(0).keys[0], kit(0).keys[99], kit(1).keys[0], kit(1).keys[42]]) {
      if (key === undefined) throw new Error("no key");
      expect(await h.signIn(key)).toEqual(refused("kit_address_does_not_sign_in", 403));
    }
    expect(h.count("accounts")).toBe(accounts);
    expect(h.turnkey.calls("getSubOrgIds")).toBe(1);
  });

  test("that is kept while its sign-in is checked opens no account either", async () => {
    const who = await k.ownWallet();
    const late = kit(0).keys[5];
    if (late === undefined) throw new Error("no key");
    const called = deferred<void>();
    const answer = deferred<{ organizationIds: string[] }>();
    h.turnkey.over.getSubOrgIds = async () => {
      called.resolve();
      return answer.promise as never;
    };
    const signing = h.signIn(late);
    await called.promise;
    expect((await k.keep(who, kit(0))).status).toBe(201);
    answer.resolve({ organizationIds: [] });
    expect(await signing).toEqual(refused("kit_address_does_not_sign_in", 403));
    expect(h.db.prepare("SELECT 1 FROM account_wallets WHERE wallet = ?").get(late.address)).toBe(
      undefined,
    );
  });
});

describe("moveReservations", () => {
  /** A Face ID founder with a kit and two planned accounts, one of a company not paid for. */
  async function empty() {
    const from = await k.faceId();
    const bound = (await k.keep(from, kit(0))).body.planned;
    k.bind(bound.id, k.company(from.accountId));
    const unbound = (await k.plan(from)).body;
    const to = await k.ownWallet();
    return { from, to, bound, unbound };
  }
  const move = (from: TestFounder, to: TestFounder) =>
    h.db
      .transaction(() =>
        moveReservations(h.db, { from: from.accountId, to: to.accountId, nowMs: h.clock.ms }),
      )
      .immediate();

  test("moves the sign-in and the owner wallets, and puts the kit and the planned accounts away", async () => {
    const { from, to, bound, unbound } = await empty();
    const own = (await k.keep(to, kit(1))).body;
    // Another closed account, which nobody moves.
    const third = await k.faceId();
    k.close(third.accountId);
    const invites = k.rows("access_invites");
    h.clock.ms += 1_000;
    k.close(from.accountId);
    move(from, to);
    const held = (table: string) => k.rows(table).map((r) => String(r.account_id));
    const each = [to.accountId, third.accountId];
    expect(held("founder_sign_ins").sort()).toEqual([...each].sort());
    expect(held("reserved_owner_wallets").sort()).toEqual(
      each.flatMap((id) => Array(4).fill(id)).sort(),
    );
    expect(k.rows("recovery_kits").map((r) => [r.account_id, r.state, r.replaced_at])).toEqual(
      expect.arrayContaining([
        [from.accountId, "replaced", h.clock.ms],
        [to.accountId, "current", null],
      ]),
    );
    for (const { id } of [bound, unbound]) expect(k.account(id).out_of_use_at).toBe(h.clock.ms);
    // The account that stays keeps its own.
    expect(k.account(own.planned.id).out_of_use_at).toBeNull();
    // Which account used an invitation never changes.
    expect(k.rows("access_invites")).toEqual(invites);
  });

  test("the owner wallets serve the account that stays, each with the sign-in it was kept with", async () => {
    const { from } = await empty();
    const to = await k.faceId();
    k.close(from.accountId);
    move(from, to);
    // The founder's Face ID opens the account that stays, and its wallets are free again.
    k.addWallet(to.accountId, from.key.address);
    const again = await k.ownWallet(from.key);
    expect(again.accountId).toBe(to.accountId);
    const { status, body } = await k.keep(again, kit(1));
    expect(status).toBe(201);
    expect(body.planned).toMatchObject({
      owner: from.org.keys[1]?.address,
      ownerIs: "owner_wallet",
    });
    expect((await k.plan(to)).body.owner).toBe(to.org.keys[1]?.address);
  });

  test("an account with neither has nothing to move", async () => {
    const [from, to] = [await k.ownWallet(), await k.ownWallet()];
    k.close(from.accountId);
    const before = stored();
    move(from, to);
    expect(stored()).toEqual(before);
  });

  test("refuses an account that is open, one that is closed as the other end, and one with itself", async () => {
    const { from, to } = await empty();
    const all = () => [...stored(), k.rows("founder_sign_ins"), k.rows("reserved_owner_wallets")];
    const before = all();
    expect(() => move(from, to)).toThrow(/move from an account that is closed/);
    k.close(from.accountId);
    k.close(to.accountId);
    expect(() => move(from, to)).toThrow(/open/);
    expect(() => move(from, from)).toThrow(/open/);
    expect(() => move(from, { ...to, accountId: "acct_none" as never })).toThrow(/open/);
    expect(all()).toEqual(before);
  });

  test("refuses an account with something on chain, or something sent that can still land", async () => {
    const { from, to, bound } = await empty();
    const all = () => [...stored(), k.rows("founder_sign_ins"), k.rows("reserved_owner_wallets")];
    const hash = k.send(bound.id);
    k.close(from.accountId);
    const before = all();
    expect(() => move(from, to)).toThrow(/on chain/);
    expect(all()).toEqual(before);
    k.dead(hash);
    k.codeSeen(bound.id);
    const seen = all();
    expect(() => move(from, to)).toThrow(/on chain/);
    expect(all()).toEqual(seen);
    k.created(bound.id);
    const after = all();
    expect(() => move(from, to)).toThrow(/on chain/);
    expect(all()).toEqual(after);
  });

  test("refuses outside a transaction", async () => {
    const { from, to } = await empty();
    k.close(from.accountId);
    expect(() =>
      moveReservations(h.db, { from: from.accountId, to: to.accountId, nowMs: h.clock.ms }),
    ).toThrow(/transaction/);
  });
});

test("no answer and no line holds an address of a kit, its number, a signature or a salt", async () => {
  const who = await k.faceId();
  const said: string[] = [];
  const say = (reply: { status: number; body: unknown }, status: number) => {
    expect(reply.status, JSON.stringify(reply.body)).toBe(status);
    said.push(JSON.stringify(reply.body).toLowerCase());
  };
  say(await k.post(who, "/founder/kit/message", { addressesHash: kit(0).hash }), 200);
  const body = await approval(who, kit(0), k.nowSec());
  say(await k.post(who, "/founder/kit", body), 201);
  say(await k.post(who, "/founder/kit", { ...body, signature: "0x" }), 400);
  const first = await k.plan(who);
  say(first, 200);
  k.bind(first.body.id, k.company(who.accountId, "ready"));
  say(await k.plan(who), 200);
  const second = await k.keep(who, kit(1));
  say(second, 201);
  say(await k.keep(who, withKey(kit(2), 3, kit(0).keys[0])), 409);
  k.send(second.body.rebound[0].id);
  say(await k.keep(who, kit(2)), 409);
  say(await h.get("/founder/kit", who.token), 200);
  say(await h.get("/founder/guardian-accounts", who.token), 200);
  say(await h.signIn(kit(0).keys[9] as PrivateKeyAccount), 403);
  expect(h.lines.length).toBeGreaterThan(0);
  said.push(...h.lines.map((line) => JSON.stringify(line).toLowerCase()));

  const secrets = [
    ...[0, 1, 2].flatMap((n) => kit(n).addresses),
    ...k.rows("guardian_accounts").map((r) => String(r.salt_nonce)),
    body.signature,
    ...body.signatures,
  ].map((secret) => secret.toLowerCase().replace(/^0x/, ""));
  expect(secrets.length).toBeGreaterThan(400);
  for (const text of said) {
    expect(secrets.filter((secret) => text.includes(secret))).toEqual([]);
    expect(text).not.toMatch(/kit_?index|kit_?address\b|salt/);
  }
});
