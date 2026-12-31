/**
 * The company's pot on REST: `POST /legal-body-orders/:id/pot`, the guardian's note of the pot's
 * address with its birth details and declaration, before the setup transaction; and
 * `GET /legal-body-orders/:id/pot`, the note as the guardian's page reads it; and
 * `POST /legal-body-orders/:id/pot/off-record`, the guardian's note that takes the pot off the
 * public record, the pot itself untouched. Mounted beside the
 * order doors only where the deployment wires the pot, and answering only while the pot's seven
 * contracts are verified (Rulings R1 and R11).
 *
 * The doors over a real in-memory database, a fake registry and a fake chain port, on a fixed
 * clock that a test moves only past a grant's last day. G, A and P are the real run's public
 * addresses, never a key, and V3 the pinned vector;
 * every other key is one of anvil's published test accounts, every other address a placeholder.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import { type Grant, type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import type { LegalBodyOrderDeps } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A as GRANT_A } from "../helpers/grantFixtures";
import {
  JWT_SECRET,
  type LegalBodyStores,
  OTHER_FACTORY,
  answerOf,
  call,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import {
  A,
  G,
  SOME_CODE,
  V3_ADDRESS,
  V3_INPUT,
  fakePotChain,
  fakeRegistry,
  potAddressOf,
  potBody,
  potDeps,
} from "../helpers/potFixtures";

/** The clock: 2026-11-24T12:00:00Z. */
const NOW_MS = Date.parse("2026-11-24T12:00:00.000Z");
const NOW_S = NOW_MS / 1000;

/** anvil's published accounts #3 and #4: a stranger with a verified human, and a tenant with
 *  none, never real wallets. */
const stranger = ANVIL_ACCOUNT_3;

const potPath = (id: string) => `/legal-body-orders/${id}/pot`;

let s: LegalBodyStores;
let registry: ReturnType<typeof fakeRegistry>;
let chain: ReturnType<typeof fakePotChain>;
let offered: boolean;
/** The clock every door reads: NOW_MS, unless a test moves it. */
let clock: number;
/** G's session: G is the real run's guardian, whose key no test holds, so it signs in by its
 *  address (`signInAs`); and the account that sign-in opened, under which G's bodies are seeded. */
let guardianToken: string;
let guardianAccount: AccountId;
/** The stranger's account, opened by its sign-in before each test. */
let strangerAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: { address: Address }) =>
  (await signInAs(sessionDepsOf(s.db), who)).token;

beforeEach(async () => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  registry = fakeRegistry();
  chain = fakePotChain();
  offered = true;
  clock = NOW_MS;
  vi.spyOn(console, "log").mockImplementation(() => {});
  strangerAccount = (await signInAs(sessionDepsOf(db), stranger)).accountId;
  recordHuman(s.store, strangerAccount, "pot-stranger", NOW_MS - 60_000);
  const signedIn = await signInAs(sessionDepsOf(db), { address: G });
  guardianToken = signedIn.token;
  guardianAccount = signedIn.accountId;
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

/** The API over this test's database: the order doors (with `orders` over their defaults), and
 *  the pot's deps unless `pot` is false. */
function makeApp(o: { orders?: Partial<LegalBodyOrderDeps>; pot?: boolean } = {}) {
  const requests = new SqliteFormationRepository(s.db);
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(s.db),
    chainId: CHAIN_ID,
    now: () => clock,
    repo: new SqliteEntityRepository(s.db),
    companies: s.companies,
    docStore: s.docStore,
    formationSteps: (id: string) => requests.stepsOf(id),
    customerFacts: { declarations: s.declarations, checks: s.checks },
    legalBodyOrders: legalBodyOrderDeps(s, { now: () => clock, ...o.orders }),
    legalBodyPot:
      o.pot === false
        ? undefined
        : potDeps(s, {
            registry: { getAgentWallet: registry.getAgentWallet },
            chain: chain.port,
            now: () => clock,
            offered: () => offered,
          }),
    apiKeys: new SqliteApiKeyStore(s.db),
    passkeys: new SqlitePasskeyStore(s.db),
    jobs: new SqliteJobRepository(s.db),
    runner: {} as never,
    platformManagerAddress: "0x000000000000000000000000000000000000000A",
    walletProviderDefault: "turnkey",
    circleCustodyAvailable: false,
    fullProductAvailable: true,
    turnkeyCustodyAvailable: true,
  };
  return buildApiApp(deps as ApiDeps);
}
type App = ReturnType<typeof makeApp>;

/** A linked body of G whose agent's wallet the registry names as A. */
function linkedBody(): LegalBodyRecord {
  const row = potBody(s, { account: guardianAccount, nowMs: NOW_MS });
  registry.wallets.set(row.agentId as string, A);
  return row;
}

const post = async (app: App, id: string, body: unknown, token = guardianToken) =>
  answerOf(await call(app, "POST", potPath(id), token, body as object));
const read = async (app: App, id: string, token = guardianToken) =>
  answerOf(await call(app, "GET", potPath(id), token));

const rows = () => s.db.prepare("SELECT * FROM pot_declarations").all();
/** The acts of the pot's notes, oldest first. */
const acts = () =>
  (
    s.db.prepare("SELECT act FROM pot_declarations ORDER BY declared_at").all() as {
      act: string;
    }[]
  ).map((r) => r.act);

/** The fields of the ops lines printed for `event`, without `opslog` and `at`. */
const linesOf = (event: string): Record<string, unknown>[] =>
  vi.mocked(console.log).mock.calls.flatMap(([line]) => {
    try {
      const { opslog, at: _at, ...fields } = JSON.parse(String(line));
      return opslog === event ? [fields] : [];
    } catch {
      return [];
    }
  });

/** A REST refusal: the house envelope, with the code's fixed sentence. */
const refused = (status: number, code: string) => ({
  status,
  body: { error: { code, message: LEGAL_BODY_SENTENCES[code] } },
});

const V3_VIEW = {
  address: V3_ADDRESS,
  onRecord: true,
  declaredAt: NOW_S,
  birth: { saltNonce: "1", agentWallet: A, ceilingUnits: "50000000" },
};

describe("POST and GET /legal-body-orders/:id/pot", () => {
  test("the note: 200 with the view, and the read answers the same; before it, { pot: null }", async () => {
    const row = linkedBody();
    const app = makeApp();
    expect(await read(app, row.legalBodyId)).toEqual({
      status: 200,
      body: { pot: null },
      text: JSON.stringify({ pot: null }),
    });
    const noted = await post(app, row.legalBodyId, V3_INPUT);
    expect(noted).toMatchObject({ status: 200, body: V3_VIEW });
    expect(await read(app, row.legalBodyId)).toMatchObject({ status: 200, body: { pot: V3_VIEW } });
    expect(rows()).toHaveLength(1);
  });

  test("the refusals: 400 pot_invalid, 400 pot_declaration_required, 409 pot_address_mismatch, each with its sentence and nothing else", async () => {
    const row = linkedBody();
    const app = makeApp();
    expect(
      await post(app, row.legalBodyId, { ...V3_INPUT, ceilingUnits: "2500000" }),
    ).toMatchObject(refused(400, "pot_invalid"));
    expect(
      await post(app, row.legalBodyId, { ...V3_INPUT, declarationVersion: "pot-declaration-0" }),
    ).toMatchObject(refused(400, "pot_declaration_required"));
    const mismatch = await post(app, row.legalBodyId, { ...V3_INPUT, saltNonce: "2" });
    expect(mismatch).toMatchObject(refused(409, "pot_address_mismatch"));
    // The answer names no address and no hash.
    expect(Object.keys(mismatch.body.error).sort()).toEqual(["code", "message"]);
    expect(mismatch.text).not.toMatch(/0x/i);
    expect(rows()).toEqual([]);
  });

  test("a body that is not linked: 409 order_closed; a row of another factory: 409 other_deployment; neither reads the chain", async () => {
    const app = makeApp();
    const deployed = potBody(s, { account: guardianAccount, nowMs: NOW_MS, state: "deployed" });
    expect(await post(app, deployed.legalBodyId, V3_INPUT)).toMatchObject(
      refused(409, "order_closed"),
    );
    const row = linkedBody();
    const elsewhere = makeApp({
      orders: { deployment: { chainId: CHAIN_ID, factory: OTHER_FACTORY } },
    });
    expect(await post(elsewhere, row.legalBodyId, V3_INPUT)).toMatchObject(
      refused(409, "other_deployment"),
    );
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  test("another tenant's body and an unknown id: one 404 on both doors", async () => {
    const row = linkedBody();
    const app = makeApp();
    const token = await tokenOf(stranger);
    for (const id of [row.legalBodyId, `lb_${"0".repeat(36)}`]) {
      expect(await post(app, id, V3_INPUT, token), id).toMatchObject(refused(404, "not_found"));
      expect(await read(app, id, token), id).toMatchObject(refused(404, "not_found"));
    }
  });

  test("the throttle: an empty tenant bucket is 429 rate_limited, with no read of the order, the registry or the chain, and nothing stored", async () => {
    const row = linkedBody();
    const findOwned = vi.spyOn(s.repo, "findOwned");
    const app = makeApp({ orders: { tenantBucket: () => ({ take: () => false }) } });
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject(refused(429, "rate_limited"));
    expect(findOwned).not.toHaveBeenCalled();
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  test("the token is taken after the real-human check and before the order is read: a probe of an unknown id spends one", async () => {
    const row = linkedBody();
    let tokens = 1;
    const take = vi.fn(() => tokens-- > 0);
    const app = makeApp({ orders: { tenantBucket: () => ({ take }) } });
    // A tenant with no verification is refused first, and spends nothing.
    const unverified = await tokenOf(ANVIL_ACCOUNT_4);
    expect(await post(app, row.legalBodyId, V3_INPUT, unverified)).toMatchObject({
      status: 403,
      body: { error: { code: "guardian_not_verified" } },
    });
    expect(take).not.toHaveBeenCalled();
    expect(await post(app, `lb_${"0".repeat(36)}`, V3_INPUT)).toMatchObject(
      refused(404, "not_found"),
    );
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject(refused(429, "rate_limited"));
    expect(take).toHaveBeenCalledTimes(2);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  test("the read takes no token and checks the real human first", async () => {
    const row = linkedBody();
    const take = vi.fn(() => false);
    const app = makeApp({ orders: { tenantBucket: () => ({ take }) } });
    expect(await read(app, row.legalBodyId)).toMatchObject({ status: 200, body: { pot: null } });
    expect(take).not.toHaveBeenCalled();
    const unverified = await tokenOf(ANVIL_ACCOUNT_4);
    expect(await read(app, row.legalBodyId, unverified)).toMatchObject({
      status: 403,
      body: { error: { code: "guardian_not_verified" } },
    });
  });

  test("no session: 401; a body that is not JSON: 400; one over 8 KiB: 413", async () => {
    const row = linkedBody();
    const app = makeApp();
    expect((await call(app, "POST", potPath(row.legalBodyId), undefined, V3_INPUT)).status).toBe(
      401,
    );
    expect((await call(app, "GET", potPath(row.legalBodyId), undefined)).status).toBe(401);
    expect(
      await answerOf(await call(app, "POST", potPath(row.legalBodyId), guardianToken, "{not json")),
    ).toMatchObject({ status: 400, body: { error: { code: "validation_error" } } });
    expect(
      await post(app, row.legalBodyId, { ...V3_INPUT, saltNonce: "1".repeat(9_000) }),
    ).toMatchObject(refused(413, "payload_too_large"));
    expect(rows()).toEqual([]);
  });

  test("without the pot's deps neither door is mounted: 404", async () => {
    const row = linkedBody();
    const app = makeApp({ pot: false });
    expect(
      (await call(app, "POST", potPath(row.legalBodyId), guardianToken, V3_INPUT)).status,
    ).toBe(404);
    expect((await call(app, "GET", potPath(row.legalBodyId), guardianToken)).status).toBe(404);
  });

  test("while the pot's contracts are not verified the note door answers 409 pot_not_offered, before the token and any read, and answers again once they are", async () => {
    const row = linkedBody();
    const take = vi.fn(() => true);
    const findOwned = vi.spyOn(s.repo, "findOwned");
    const app = makeApp({ orders: { tenantBucket: () => ({ take }) } });
    offered = false;
    const answer = await post(app, row.legalBodyId, V3_INPUT);
    expect(answer).toMatchObject(refused(409, "pot_not_offered"));
    // The sentence is fixed: no hash, no address, no reason of the check.
    expect(answer.text).not.toMatch(/0x|mismatch|unreadable/i);
    expect(take).not.toHaveBeenCalled();
    expect(findOwned).not.toHaveBeenCalled();
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
    offered = true;
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject({
      status: 200,
      body: V3_VIEW,
    });
  });

  test("Ruling R27: while the pot's contracts are not verified the read answers the noted pot as before, reading no chain and no registry, so the guardian can always take it off the record", async () => {
    const row = linkedBody();
    const app = makeApp();
    offered = false;
    expect(await read(app, row.legalBodyId)).toMatchObject({ status: 200, body: { pot: null } });
    offered = true;
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject({ status: 200 });
    registry.getAgentWallet.mockClear();
    offered = false;
    expect(await read(app, row.legalBodyId)).toMatchObject({ status: 200, body: { pot: V3_VIEW } });
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(chain.port.readPot).not.toHaveBeenCalled();
    // The real-human check still comes first, and one 404 for a body that is not the tenant's.
    expect(await read(app, row.legalBodyId, await tokenOf(ANVIL_ACCOUNT_4))).toMatchObject({
      status: 403,
      body: { error: { code: "guardian_not_verified" } },
    });
    expect(await read(app, row.legalBodyId, await tokenOf(stranger))).toMatchObject(
      refused(404, "not_found"),
    );
    expect(await read(app, `lb_${"0".repeat(36)}`)).toMatchObject(refused(404, "not_found"));
    // The note door stays behind the flag.
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject(
      refused(409, "pot_not_offered"),
    );
    expect(rows()).toHaveLength(1);
  });
});

describe("the ceiling under the grant as it stands: the Guardian's narrowing or revocation", () => {
  /** A Guardian whose key this run makes, so its changes are signed for real. */
  const keyed = privateKeyToAccount(generatePrivateKey());
  /** Grant A narrowed: buying capped at 400 in thirty days, so buying, paying and engaging
   *  contractors total 2,400 where grant A's total 3,000. */
  const NARROWED: GrantChoices = {
    ...GRANT_A,
    acts: {
      ...GRANT_A.acts,
      buy: { allowed: true, perAct: 200, per30Days: 400, above: "guardian_signature" },
    },
  };
  /** Grant A narrowed until it allows no buying, no paying and no engaging of contractors. */
  const NARROWED_TO_NO_SPENDING: GrantChoices = {
    ...GRANT_A,
    acts: {
      ...GRANT_A.acts,
      buy: { allowed: false },
      pay: { allowed: false },
      engageContractor: { allowed: false },
    },
  };
  const v1 = buildGrant(GRANT_A, { number: 1, version: 1 });
  const v2 = buildGrant(NARROWED, { number: 1, version: 2 });
  const v2NoSpending = buildGrant(NARROWED_TO_NO_SPENDING, { number: 1, version: 2 });
  /** Grant A with a last day of 30 November 2026: ended from 1 December, 00:00:00 UTC. */
  const ENDING: GrantChoices = { ...GRANT_A, endsOn: "2026-11-30" };
  /** The last second of ENDING's last day, and the first second after it. */
  const LAST_SECOND_MS = Date.parse("2026-11-30T23:59:59.000Z");
  const ENDED_MS = Date.parse("2026-12-01T00:00:00.000Z");

  /** A linked body of `keyed` under `grant` (grant A unless told otherwise), whose agent's wallet
   *  the registry names as A, and the Guardian's session. */
  async function keyedBody(grant: GrantChoices = GRANT_A) {
    const { token, accountId } = await signInAs(sessionDepsOf(s.db), keyed);
    const row = potBody(s, {
      tenant: keyed.address,
      account: accountId,
      grant: structuredClone(grant),
      nowMs: NOW_MS,
    });
    registry.wallets.set(row.agentId as string, A);
    return { row, token };
  }
  /** The note door's body for a pot of `keyed` with a ceiling in whole USDC and a salt number (1
   *  unless told otherwise), its address recomputed to match. */
  const keyedInput = (usdc: bigint, saltNonce = 1n) => {
    const ceilingUnits = usdc * 1_000_000n;
    return {
      address: potAddressOf({ guardian: keyed.address, ceilingUnits, saltNonce }),
      saltNonce: saltNonce.toString(),
      ceilingUnits: ceilingUnits.toString(),
      agentWallet: A,
      declarationVersion: "pot-declaration-1",
    };
  };
  /** The Guardian's signed change of `from` into `to` (null: a revocation), written a minute ago. */
  const changed = (row: LegalBodyRecord, from: Grant, to: Grant | null) =>
    signedChange(s.grantChanges, row, from, to, {
      signer: keyed,
      issuedAt: NOW_S - 90,
      changedAt: NOW_S - 60,
    });

  test("a grant the Guardian revoked takes no pot: 409 grant_revoked, before the registry or the chain is read, and nothing is noted", async () => {
    const { row, token } = await keyedBody();
    await changed(row, v1, null);
    const res = await post(makeApp(), row.legalBodyId, keyedInput(50n), token);
    expect(res).toMatchObject(refused(409, "grant_revoked"));
    expect(rows()).toEqual([]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(chain.port.codeHash).not.toHaveBeenCalled();
  });

  test("a narrowed grant caps the ceiling by its current version: above the narrowed total is 409 ceiling_above_grant, at it the pot is noted", async () => {
    const { row, token } = await keyedBody();
    await changed(row, v1, v2);
    const app = makeApp();
    // 2,401 USDC is within the grant as adopted (3,000), and above the grant as narrowed (2,400).
    expect(await post(app, row.legalBodyId, keyedInput(2_401n), token)).toMatchObject(
      refused(409, "ceiling_above_grant"),
    );
    expect(rows()).toEqual([]);
    const at = await post(app, row.legalBodyId, keyedInput(2_400n), token);
    expect(at).toMatchObject({
      status: 200,
      body: { onRecord: true, birth: { agentWallet: A, ceilingUnits: "2400000000" } },
    });
    expect(rows()).toHaveLength(1);
  });

  /** The off-record door, for the body's pot. */
  const takeOff = async (app: App, id: string, token: string) =>
    answerOf(await call(app, "POST", `${potPath(id)}/off-record`, token));

  /** The Guardian's wallet set the pot at `address` up: it holds code. */
  const holdsCode = (address: string) => chain.codes.set(address.toLowerCase(), SOME_CODE);
  /** Forget the registry's and the chain's reads so far. */
  const forgetReads = () => {
    registry.getAgentWallet.mockClear();
    chain.port.codeHash.mockClear();
  };

  test("after a revocation, a pot that exists is answered as before: a re-post answers its note and writes nothing, taken off the record it is put back, each after one read of its own code and none of the registry; a NEW address is 409 grant_revoked", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    holdsCode(noted.body.address);
    await changed(row, v1, null);
    forgetReads();

    // A retry of the note on the record: the note is answered, and nothing is written.
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject({
      status: 200,
      body: noted.body,
    });
    expect(acts()).toEqual(["declared"]);
    // Taken off the record, then put back: the address the body declared before.
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: false },
    });
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: true },
    });
    expect(acts()).toEqual(["declared", "removed", "declared"]);
    // The code of that address was read once for each post, and of no other.
    expect(chain.port.codeHash.mock.calls).toEqual([[noted.body.address], [noted.body.address]]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    // Any other address is a new pot, and a revoked grant takes none: no chain read.
    expect(await post(app, row.legalBodyId, keyedInput(50n, 2n), token)).toMatchObject(
      refused(409, "grant_revoked"),
    );
    expect(acts()).toEqual(["declared", "removed", "declared"]);
    expect(chain.port.codeHash).toHaveBeenCalledTimes(2);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("R13's open case: after a revocation, a pot noted and never set up is not noted again: the re-post of the note on the record is 409 grant_revoked, the take off the record answers, the put-back is 409 grant_revoked; nothing else is written", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    await changed(row, v1, null);
    forgetReads();

    // The site's step before the setup: the note on the record, posted again. No code there.
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(409, "grant_revoked"),
    );
    expect(acts()).toEqual(["declared"]);
    // The take off the record needs no grant.
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: false },
    });
    const before = rows();
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(409, "grant_revoked"),
    );
    expect(rows()).toEqual(before);
    expect(acts()).toEqual(["declared", "removed"]);
    expect(chain.port.codeHash.mock.calls).toEqual([[noted.body.address], [noted.body.address]]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("after the grant's last day, a pot that exists is answered as before: a re-post and a put-back, each after one read of its own code; a NEW address is 409 pot_grant_ended, with no chain read", async () => {
    const { row, token } = await keyedBody(ENDING);
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    holdsCode(noted.body.address);
    clock = ENDED_MS;
    forgetReads();

    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject({
      status: 200,
      body: noted.body,
    });
    expect(acts()).toEqual(["declared"]);
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: false },
    });
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: true },
    });
    expect(acts()).toEqual(["declared", "removed", "declared"]);
    expect(chain.port.codeHash.mock.calls).toEqual([[noted.body.address], [noted.body.address]]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    // Any other address is a new pot, and a grant past its last day takes none.
    forgetReads();
    expect(await post(app, row.legalBodyId, keyedInput(50n, 2n), token)).toMatchObject(
      refused(409, "pot_grant_ended"),
    );
    expect(acts()).toEqual(["declared", "removed", "declared"]);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("after the grant's last day, a pot noted and never set up is not noted again: the re-post and the put-back are 409 pot_grant_ended, the take off the record answers; nothing else is written", async () => {
    const { row, token } = await keyedBody(ENDING);
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    clock = ENDED_MS;
    forgetReads();

    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(409, "pot_grant_ended"),
    );
    expect(acts()).toEqual(["declared"]);
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: false },
    });
    const before = rows();
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(409, "pot_grant_ended"),
    );
    expect(rows()).toEqual(before);
    expect(acts()).toEqual(["declared", "removed"]);
    expect(chain.port.codeHash.mock.calls).toEqual([[noted.body.address], [noted.body.address]]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("one second before the end of the grant's last day a NEW address is noted; from the first second after it, another NEW address is 409 pot_grant_ended, before any chain read", async () => {
    const { row, token } = await keyedBody(ENDING);
    const app = makeApp();
    clock = LAST_SECOND_MS;
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject({
      status: 200,
      body: { onRecord: true, declaredAt: LAST_SECOND_MS / 1000 },
    });
    expect(acts()).toEqual(["declared"]);
    clock = ENDED_MS;
    forgetReads();
    expect(await post(app, row.legalBodyId, keyedInput(50n, 2n), token)).toMatchObject(
      refused(409, "pot_grant_ended"),
    );
    expect(acts()).toEqual(["declared"]);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("a grant narrowed to no buying, paying or engaging: a pot noted and never set up is 409 grant_allows_no_spending, and nothing is written; once its address holds code it is answered as before", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    await changed(row, v1, v2NoSpending);
    forgetReads();

    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(409, "grant_allows_no_spending"),
    );
    expect(acts()).toEqual(["declared"]);
    expect(chain.port.codeHash.mock.calls).toEqual([[noted.body.address]]);
    // The Guardian's wallet sets the pot up after all: the pot that exists is answered.
    holdsCode(noted.body.address);
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject({
      status: 200,
      body: noted.body,
    });
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { onRecord: false },
    });
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: true },
    });
    expect(acts()).toEqual(["declared", "removed", "declared"]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("after a revocation, a failed read of the code of an address declared before is 503 chain_unavailable at the stage pot_code, and nothing is written", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    holdsCode(noted.body.address);
    await changed(row, v1, null);
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { onRecord: false },
    });
    chain.port.codeHash.mockRejectedValueOnce(new Error("the node did not answer"));
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(503, "chain_unavailable"),
    );
    expect(acts()).toEqual(["declared", "removed"]);
    expect(linesOf("legal_body_chain_unavailable")).toEqual([
      { level: "warn", orderId: row.legalBodyId, stage: "pot_code", errorName: "Error" },
    ]);
  });

  test("a 503 chain_unavailable of the pot's note carries Retry-After: 2, and nothing is noted; a refusal of another code carries none", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    registry.getAgentWallet.mockRejectedValueOnce(new Error("the node did not answer"));
    const res = await call(app, "POST", potPath(row.legalBodyId), token, keyedInput(50n));
    expect(res.headers.get("retry-after")).toBe("2");
    expect(await answerOf(res)).toMatchObject(refused(503, "chain_unavailable"));
    expect(rows()).toEqual([]);
    const above = await call(app, "POST", potPath(row.legalBodyId), token, keyedInput(3_001n));
    expect(above.headers.get("retry-after")).toBeNull();
    expect(await answerOf(above)).toMatchObject(refused(409, "ceiling_above_grant"));
  });

  test("an address declared before, under a grant row that no longer checks: 500 grant_unreadable before any chain read, and nothing is written; the take off the record still answers", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    const real = s.grants.list(row.legalBodyId);
    vi.spyOn(s.grants, "list").mockImplementation(() =>
      real.map((r) => ({ ...r, digest: `0x${"00".repeat(32)}` as typeof r.digest })),
    );
    forgetReads();

    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(500, "grant_unreadable"),
    );
    expect(acts()).toEqual(["declared"]);
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: false },
    });
    expect(await post(app, row.legalBodyId, keyedInput(50n), token)).toMatchObject(
      refused(500, "grant_unreadable"),
    );
    expect(acts()).toEqual(["declared", "removed"]);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("a body on the October texts, whose agreement states no grant: a re-post and a put-back read no chain and no registry, as before", async () => {
    const row = linkedBody();
    const app = makeApp();
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject({
      status: 200,
      body: V3_VIEW,
    });
    forgetReads();
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject({
      status: 200,
      body: V3_VIEW,
    });
    expect(await takeOff(app, row.legalBodyId, guardianToken)).toMatchObject({
      status: 200,
      body: { onRecord: false },
    });
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject({
      status: 200,
      body: { address: V3_ADDRESS, onRecord: true },
    });
    expect(acts()).toEqual(["declared", "removed", "declared"]);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  test("a body on the October texts whose agreement no longer reads back: a re-post and a put-back are 500 agreement_unreadable before any chain read, and nothing is written; the take off the record still answers", async () => {
    const row = linkedBody();
    const app = makeApp();
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject({ status: 200 });
    vi.spyOn(s.docStore, "getBytes").mockImplementation(() => {
      throw new Error("no such file");
    });
    forgetReads();
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject(
      refused(500, "agreement_unreadable"),
    );
    expect(await takeOff(app, row.legalBodyId, guardianToken)).toMatchObject({
      status: 200,
      body: { onRecord: false },
    });
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject(
      refused(500, "agreement_unreadable"),
    );
    expect(acts()).toEqual(["declared", "removed"]);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
  });

  /** The note door's body for the address `input` names, with another ceiling in whole USDC: the
   *  details no longer give that address. */
  const withCeiling = (input: ReturnType<typeof keyedInput>, usdc: bigint) => ({
    ...input,
    ceilingUnits: (usdc * 1_000_000n).toString(),
  });

  test("after a revocation, the address the body declared before, put back with another ceiling, is 409 pot_address_mismatch: the address is recomputed on that path too, and no note is written", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(50n), token);
    expect(noted).toMatchObject({ status: 200, body: { onRecord: true } });
    await changed(row, v1, null);
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: false },
    });
    expect(rows()).toHaveLength(2);

    const other = withCeiling(keyedInput(50n), 40n);
    expect(other.address.toLowerCase()).toBe(noted.body.address.toLowerCase());
    expect(await post(app, row.legalBodyId, other, token)).toMatchObject(
      refused(409, "pot_address_mismatch"),
    );
    expect(rows()).toHaveLength(2);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
  });

  test("after a narrowing below its ceiling, the address the body declared before, put back with another ceiling the grant as it stands allows, is 409 pot_address_mismatch, and no note is written", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    const noted = await post(app, row.legalBodyId, keyedInput(3_000n), token);
    expect(noted).toMatchObject({
      status: 200,
      body: { onRecord: true, birth: { ceilingUnits: "3000000000" } },
    });
    await changed(row, v1, v2);
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { address: noted.body.address, onRecord: false },
    });
    expect(rows()).toHaveLength(2);

    // 2,400 USDC: the whole of the grant as narrowed, which a new pot may have.
    const other = withCeiling(keyedInput(3_000n), 2_400n);
    expect(other.address.toLowerCase()).toBe(noted.body.address.toLowerCase());
    expect(await post(app, row.legalBodyId, other, token)).toMatchObject(
      refused(409, "pot_address_mismatch"),
    );
    expect(rows()).toHaveLength(2);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
  });

  test("after a narrowing below its ceiling, the pot already noted is answered as before: a re-post and a put-back; a NEW pot above the narrowed total is 409 ceiling_above_grant", async () => {
    const { row, token } = await keyedBody();
    const app = makeApp();
    // 3,000 USDC: the whole of the grant as adopted, above the grant as narrowed (2,400).
    const noted = await post(app, row.legalBodyId, keyedInput(3_000n), token);
    expect(noted).toMatchObject({
      status: 200,
      body: { onRecord: true, birth: { ceilingUnits: "3000000000" } },
    });
    await changed(row, v1, v2);

    expect(await post(app, row.legalBodyId, keyedInput(3_000n), token)).toMatchObject({
      status: 200,
      body: noted.body,
    });
    expect(rows()).toHaveLength(1);
    expect(await takeOff(app, row.legalBodyId, token)).toMatchObject({
      status: 200,
      body: { onRecord: false },
    });
    expect(await post(app, row.legalBodyId, keyedInput(3_000n), token)).toMatchObject({
      status: 200,
      body: {
        address: noted.body.address,
        onRecord: true,
        birth: { ceilingUnits: "3000000000" },
      },
    });
    expect(rows()).toHaveLength(3);
    // Any other address is a new pot, held to the grant as it stands.
    expect(await post(app, row.legalBodyId, keyedInput(2_401n, 2n), token)).toMatchObject(
      refused(409, "ceiling_above_grant"),
    );
    expect(rows()).toHaveLength(3);
    expect(chain.port.codeHash).not.toHaveBeenCalled();
  });
});

describe("POST /legal-body-orders/:id/pot/off-record", () => {
  const offRecordPath = (id: string) => `${potPath(id)}/off-record`;
  const takeOff = async (app: App, id: string, token = guardianToken, body?: string | object) =>
    answerOf(await call(app, "POST", offRecordPath(id), token, body));

  test("takes the pot off: 200 with the view, onRecord false, and the read answers the same; no body is read", async () => {
    const row = linkedBody();
    const app = makeApp();
    await post(app, row.legalBodyId, V3_INPUT);
    registry.getAgentWallet.mockClear();
    // Whatever is posted, even a body that is not JSON, is not read.
    const off = await takeOff(app, row.legalBodyId, guardianToken, "{not json");
    expect(off).toMatchObject({ status: 200, body: { ...V3_VIEW, onRecord: false } });
    expect(await read(app, row.legalBodyId)).toMatchObject({
      status: 200,
      body: { pot: { ...V3_VIEW, onRecord: false } },
    });
    expect(acts()).toEqual(["declared", "removed"]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(chain.port.readPot).not.toHaveBeenCalled();
  });

  test("409 pot_not_on_record with no note and for a second removal, with its sentence and nothing else", async () => {
    const row = linkedBody();
    const app = makeApp();
    const none = await takeOff(app, row.legalBodyId);
    expect(none).toMatchObject(refused(409, "pot_not_on_record"));
    expect(Object.keys(none.body.error).sort()).toEqual(["code", "message"]);
    expect(none.text).not.toMatch(/0x/i);
    expect(rows()).toEqual([]);
    await post(app, row.legalBodyId, V3_INPUT);
    expect((await takeOff(app, row.legalBodyId)).status).toBe(200);
    const again = await takeOff(app, row.legalBodyId);
    expect(again).toMatchObject(refused(409, "pot_not_on_record"));
    expect(again.text).not.toMatch(/0x/i);
    expect(acts()).toEqual(["declared", "removed"]);
  });

  test("another tenant's body and an unknown id: one 404, and nothing is written", async () => {
    const row = linkedBody();
    const app = makeApp();
    await post(app, row.legalBodyId, V3_INPUT);
    const token = await tokenOf(stranger);
    for (const id of [row.legalBodyId, `lb_${"0".repeat(36)}`])
      expect(await takeOff(app, id, token), id).toMatchObject(refused(404, "not_found"));
    expect(acts()).toEqual(["declared"]);
  });

  test("takes no token, reads no chain, and checks the real human first", async () => {
    const row = linkedBody();
    const take = vi.fn(() => true);
    const app = makeApp({ orders: { tenantBucket: () => ({ take }) } });
    await post(app, row.legalBodyId, V3_INPUT);
    take.mockClear();
    take.mockImplementation(() => false);
    const unverified = await tokenOf(ANVIL_ACCOUNT_4);
    expect(await takeOff(app, row.legalBodyId, unverified)).toMatchObject({
      status: 403,
      body: { error: { code: "guardian_not_verified" } },
    });
    expect(acts()).toEqual(["declared"]);
    // An empty bucket does not stop it: the door takes no token.
    expect(await takeOff(app, row.legalBodyId)).toMatchObject({
      status: 200,
      body: { onRecord: false },
    });
    expect(take).not.toHaveBeenCalled();
  });

  test("no session: 401; a body over 8 KiB: 413; nothing is written", async () => {
    const row = linkedBody();
    const app = makeApp();
    await post(app, row.legalBodyId, V3_INPUT);
    expect((await call(app, "POST", offRecordPath(row.legalBodyId), undefined)).status).toBe(401);
    expect(
      await takeOff(app, row.legalBodyId, guardianToken, { padding: "x".repeat(9_000) }),
    ).toMatchObject(refused(413, "payload_too_large"));
    expect(acts()).toEqual(["declared"]);
  });

  test("while the pot's contracts are not verified it is taken off all the same, with no chain read: a guardian may always withdraw a claim (Ruling R15 a)", async () => {
    const row = linkedBody();
    const app = makeApp();
    await post(app, row.legalBodyId, V3_INPUT);
    registry.getAgentWallet.mockClear();
    offered = false;
    expect(await takeOff(app, row.legalBodyId)).toMatchObject({
      status: 200,
      body: { ...V3_VIEW, onRecord: false },
    });
    expect(acts()).toEqual(["declared", "removed"]);
    expect(registry.getAgentWallet).not.toHaveBeenCalled();
    expect(chain.port.codeHash).not.toHaveBeenCalled();
    expect(chain.port.readPot).not.toHaveBeenCalled();
    // The real-human check still comes first, flag or not.
    expect(await takeOff(app, row.legalBodyId, await tokenOf(ANVIL_ACCOUNT_4))).toMatchObject({
      status: 403,
      body: { error: { code: "guardian_not_verified" } },
    });
    // The note door still answers pot_not_offered while it is off; the read answers the pot, off
    // the record (Ruling R27).
    expect(await read(app, row.legalBodyId)).toMatchObject({
      status: 200,
      body: { pot: { ...V3_VIEW, onRecord: false } },
    });
    expect(await post(app, row.legalBodyId, V3_INPUT)).toMatchObject(
      refused(409, "pot_not_offered"),
    );
    expect(acts()).toEqual(["declared", "removed"]);
  });

  test("a row of another factory is taken off all the same: a guardian may always withdraw a claim", async () => {
    const row = linkedBody();
    await post(makeApp(), row.legalBodyId, V3_INPUT);
    const elsewhere = makeApp({
      orders: { deployment: { chainId: CHAIN_ID, factory: OTHER_FACTORY } },
    });
    expect(await takeOff(elsewhere, row.legalBodyId)).toMatchObject({
      status: 200,
      body: { address: V3_ADDRESS, onRecord: false },
    });
    expect(acts()).toEqual(["declared", "removed"]);
  });

  test("without the pot's deps the door is not mounted: 404", async () => {
    const row = linkedBody();
    const app = makeApp({ pot: false });
    expect((await call(app, "POST", offRecordPath(row.legalBodyId), guardianToken)).status).toBe(
      404,
    );
  });

  test("taken off, the address is still the body's: another body's note door is pot_taken, and this body's puts it back", async () => {
    const row = linkedBody();
    const other = linkedBody();
    const app = makeApp();
    await post(app, row.legalBodyId, V3_INPUT);
    expect((await takeOff(app, row.legalBodyId)).status).toBe(200);
    expect(await post(app, other.legalBodyId, V3_INPUT)).toMatchObject(refused(409, "pot_taken"));
    const back = await post(app, row.legalBodyId, V3_INPUT);
    expect(back).toMatchObject({ status: 200, body: { address: V3_ADDRESS, onRecord: true } });
    expect(acts()).toEqual(["declared", "removed", "declared"]);
  });
});

/**
 * The composition root boots against a chain and has no injectable seam, so this reads the file,
 * as the treasury's composition guard does: the pot's start-up check is started, never awaited, so
 * the server boots in every outcome, and not started at all under LEGAL_BODY_POT=off; its flag is
 * what the pot's deps answer; the deps exist only where the order doors' do and the chain has a pot
 * table; the pot's notes are ONE repository, built with the order doors' deps (their view says
 * whether a pot was ever noted, `potNoted`) and given from there to the pot's; and the deps are
 * handed to the API after the treasury's, the check's retry stopped at shutdown.
 */
test("the composition root starts the pot's check without waiting for it, and wires the pot's deps over its flag", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  expect(main).not.toMatch(/await\s+assertPotContracts/);
  expect(main).toMatch(/^ {2}const potTable = potAddresses\(cfg\.chainId\);$/m);
  const gateAt = main.indexOf("const potGate");
  expect(gateAt, "the pot's gate was not found").toBeGreaterThan(0);
  const gate = main.slice(gateAt, main.indexOf(": undefined;", gateAt));
  expect(gate).toMatch(/legalBodyOrders && potTable/);
  // LEGAL_BODY_POT=off: the gate that never checks, never offers; the check is not started.
  expect(gate).toMatch(
    /legalBodyOrders && potTable\s*\?\s*cfg\.legalBodyPot === "off"\s*\?\s*potGateOff\(\)\s*:\s*startPotContractsGate\(\{/,
  );
  expect(gate).toMatch(/startPotContractsGate\(\{/);
  expect(gate).toMatch(/check: \(\) => assertPotContracts\(publicClient, potTable\)/);
  const potAt = main.indexOf("const legalBodyPot");
  expect(potAt, "the pot's deps were not found").toBeGreaterThan(gateAt);
  const built = main.slice(potAt, main.indexOf(": undefined;", potAt));
  expect(built).toMatch(/legalBodyOrders && potTable && potGate/);
  // One repository of the notes: the order doors' deps build it, the pot's deps take it from them.
  expect(main.match(/new SqliteLegalBodyPotRepository\(/g)).toHaveLength(1);
  const ordersAt = main.indexOf("const legalBodyOrders =");
  expect(ordersAt, "the order doors' deps were not found").toBeGreaterThan(0);
  const orders = main.slice(ordersAt, main.indexOf(": undefined;", ordersAt));
  expect(orders).toMatch(/^ {10}pots: new SqliteLegalBodyPotRepository\(db\),$/m);
  expect(built).toMatch(/repo: legalBodyOrders\.pots,/);
  expect(built).toMatch(/registry: arc,/);
  expect(built).toMatch(/bodies: legalBodyOrders\.repo,/);
  expect(built).toMatch(/chain: new SafePotChain\(\{ publicClient, addresses: potTable \}\)/);
  expect(built).toMatch(/chainId: cfg\.chainId,/);
  expect(built).toMatch(/grants: legalBodyOrders\.grants,/);
  expect(built).toMatch(/grantChanges: legalBodyOrders\.grantChanges,/);
  expect(built).toMatch(/docStore,/);
  expect(built).toMatch(/offered: potGate\.offered,/);
  expect(main).toMatch(/^ {4}legalBodyTreasury,\n(?: {4}\/\/.*\n)* {4}legalBodyPot,$/m);
  expect(main).toMatch(/\.\.\.\(potGate \? \[potGate\] : \[\]\)/);
});
