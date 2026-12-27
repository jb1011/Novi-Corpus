/**
 * The two adoption doors on REST: the typed data a guardian signs to adopt the operating agreement
 * frozen for its order, and the signed adoption, stored once: an order already adopted answers its
 * stored time, whatever is posted. Mounted with the other order doors, under the session
 * protection, each starting with the real-human check. A company Novi formed goes through them as
 * a declared one does.
 *
 * The adoption is the factory's own form: for the agent the message door is posted, its wallet as
 * the registry names it and the version of the code the factory offers, all read at one head, and
 * dated by that head's time. The database is real (in memory); the chain is a fake whose head
 * follows the test's clock. Every name, company and filing number is an invention, and every key is
 * one of anvil's published test accounts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, type Hex, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { CHAIN_UNAVAILABLE_RETRY_AFTER_SECONDS } from "../../src/api/routes/legalBodyOrders";
import { SqliteEmailOutbox } from "../../src/email/outbox";
import { ConsoleEmailSender, EmailSendError } from "../../src/email/sender";
import { grantSignatureNoticeIdempotencyKey } from "../../src/email/templates/grantSignatureNotice";
import { companyNameOptions } from "../../src/formation/intake";
import type { GuardianResidenceDoorDeps } from "../../src/identity/residenceDoors";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import {
  agreementDocNames,
  agreementNotice,
  buildAgreement,
  storeAgreement,
} from "../../src/legalBody/agreement";
import {
  buildFactoryAdoption,
  factoryAdoptionTypedDataWire,
} from "../../src/legalBody/factoryAdoption";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1 } from "../../src/legalBody/texts/adoptionStatement";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { LEGAL_BODY_OPERATING_AGREEMENT } from "../../src/legalBody/texts/operatingAgreement";
import {
  CHARTER_LEGAL_TEXTS,
  type LegalTextSet,
  octoberLegalTexts,
} from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteGrantPresenceCheckRepository } from "../../src/persistence/grantPresenceCheckRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { SqliteResidenceRepository } from "../../src/persistence/residenceRepository";
import { parseSqliteUtc } from "../../src/util/sqliteTime";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  FACTORY,
  type Signer,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { seedCompany } from "../helpers/formationFakes";
import { A } from "../helpers/grantFixtures";
import {
  AGENT_WALLET,
  DAY_MS,
  type FakeLinkChainMembers,
  JWT_SECRET,
  type Json,
  LINK_HEAD,
  type LegalBodyStores,
  OTHER_FACTORY,
  REGISTRY,
  START_VERSION,
  TransportFailure,
  adoptFor,
  answerOf,
  appendCheck,
  approvedCharterTexts,
  asChainPort,
  call,
  customerCompany,
  fakeLinkChainMembers,
  grantSafetyDepsOf,
  headFollowing,
  legalBodyOrderDeps,
  legalTextsWithStatus,
  linkFor,
  openLegalBodyStores,
  passPresenceCheck,
  signedLink,
} from "../helpers/legalBodyFixtures";

/**
 * The Guardian's notice, approved: a production deployment serves it once its words are approved,
 * so this file's production doors serve a copy marked approved, as `approvedCharterTexts` copies
 * the Charter. The test of the draft's 503 turns `noticeApproval.approved` off. The rest of the
 * module is the real one.
 */
const noticeApproval = vi.hoisted(() => ({ approved: true }));
vi.mock("../../src/legalBody/texts/guardianNotice", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/legalBody/texts/guardianNotice")>();
  const approved = Object.freeze({ ...real.GUARDIAN_PRIVACY_NOTICE, status: "approved" as const });
  return {
    ...real,
    get GUARDIAN_PRIVACY_NOTICE() {
      return noticeApproval.approved ? approved : real.GUARDIAN_PRIVACY_NOTICE;
    },
  };
});

/** anvil's published accounts #2, #3 and #4: test keys, never real wallets. The guardian and a
 *  stranger are verified humans; #4 holds a waiver. */
const guardian = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
const waived = ANVIL_ACCOUNT_4;

const messagePath = (id: string) => `/legal-body-orders/${id}/adoption-message`;
const adoptionPath = (id: string) => `/legal-body-orders/${id}/adoption`;
const orderPath = (id: string) => `/legal-body-orders/${id}`;
/** The agent every adoption here is for: the one the fake registry knows. */
const AGENT_ID = "42";

/** The server's clock, in milliseconds: each test moves it. It starts two seconds after the real
 *  time, the one a draft's `createdAt` is stamped with, so a draft is linkable until a test moves
 *  it, and the head that follows it is never before the second a draft was placed. */
let nowMs: number;
let db: Database.Database;
let s: LegalBodyStores;
let lines: string[];
/** The fake chain of every door here: its head follows the server's clock. */
let chain: FakeLinkChainMembers;

/** The account of each signer, opened by its sign-in before each test (`signInAs`). */
let guardianAccount: AccountId;
let strangerAccount: AccountId;
let waivedAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: { address: Address }) => (await signInAs(sessionDepsOf(db), who)).token;

beforeEach(async () => {
  nowMs = Date.now() + 2_000;
  chain = fakeLinkChainMembers();
  chain.head.mockImplementation(headFollowing(() => nowMs));
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  guardianAccount = (await signInAs(sessionDepsOf(db), guardian)).accountId;
  strangerAccount = (await signInAs(sessionDepsOf(db), stranger)).accountId;
  waivedAccount = (await signInAs(sessionDepsOf(db), waived)).accountId;
  recordHuman(s.store, guardianAccount, "3001", Date.now());
  recordHuman(s.store, strangerAccount, "3002", Date.now());
  recordHuman(s.store, waivedAccount, "3003", Date.now(), "waiver");
});
afterEach(() => {
  noticeApproval.approved = true;
  vi.restoreAllMocks();
  db.close();
});

/** The doors of a sandbox deployment on the Charter pair, on this test's clock and fake chain. */
function orderDeps(over: Partial<LegalBodyOrderDeps> = {}): LegalBodyOrderDeps {
  return legalBodyOrderDeps(s, {
    texts: CHARTER_LEGAL_TEXTS,
    chain: asChainPort(chain),
    now: () => nowMs,
    ...over,
  });
}

function makeApp(
  legalBodyOrders: LegalBodyOrderDeps = orderDeps(),
  guardianResidence?: GuardianResidenceDoorDeps,
) {
  const requests = new SqliteFormationRepository(db);
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    chainId: CHAIN_ID,
    repo: new SqliteEntityRepository(db),
    companies: s.companies,
    docStore: s.docStore,
    formationSteps: (id: string) => requests.stepsOf(id),
    customerFacts: {
      declarations: s.declarations,
      checks: s.checks,
      hasLinkedLegalBody: (companyId) => s.repo.hasLinkedForCompany(companyId),
    },
    legalBodyOrders,
    ...(guardianResidence === undefined ? {} : { guardianResidence }),
    apiKeys: new SqliteApiKeyStore(db),
    passkeys: new SqlitePasskeyStore(db),
    jobs: new SqliteJobRepository(db),
    runner: {} as never,
    platformManagerAddress: "0x000000000000000000000000000000000000000A",
    walletProviderDefault: "turnkey",
    circleCustodyAvailable: false,
    turnkeyCustodyAvailable: true,
  };
  return buildApiApp(deps as ApiDeps);
}
type App = ReturnType<typeof makeApp>;

let filings = 0;
/** A draft of `who` on the Charter pair with grant `A`, for a checked company of its own declared
 *  under the pair's declaration, as the order door makes one. */
async function ordered(app: App, who: Signer = guardian): Promise<LegalBodyRecord> {
  const { token, accountId } = await signInAs(sessionDepsOf(db), who);
  const companyId = customerCompany(s, accountId, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    wordingVersion: "2026-11-draft-3",
  });
  const res = await answerOf(
    await call(app, "POST", "/legal-body-orders", token, { companyId, grant: A }),
  );
  expect(res.status).toBe(201);
  const row = s.repo.findById(res.body.id);
  if (!row) throw new Error("the order is not stored");
  return row;
}

/** A draft of the guardian on the October pair, whose text has no words of adoption, placed through
 *  the order door of a test deployment that serves that pair. */
async function octoberOrdered(): Promise<string> {
  const companyId = customerCompany(s, guardianAccount, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
  });
  const res = await answerOf(
    await call(octoberApp(), "POST", "/legal-body-orders", await tokenOf(guardian), {
      companyId,
    }),
  );
  expect(res.status).toBe(201);
  return res.body.id as string;
}
/** The doors of a test deployment that serves the October pair. */
const octoberApp = () => makeApp(orderDeps({ texts: octoberLegalTexts() }));

/** The served adoption message for the order, for agent 42, signed as it arrives by `signer`; the
 *  message door posted `body` beside the agent. Answers what the acting door is posted. */
async function servedAndSigned(
  app: App,
  id: string,
  signer: Signer = guardian,
  body: object = {},
): Promise<{ agentId: string; issuedAt: string; signature: Hex; typedData: Json }> {
  const served = await answerOf(
    await call(app, "POST", messagePath(id), await tokenOf(guardian), {
      agentId: AGENT_ID,
      ...body,
    }),
  );
  expect(served.status).toBe(200);
  return {
    agentId: AGENT_ID,
    issuedAt: served.body.issuedAt,
    typedData: served.body.typedData,
    signature: (await signer.signTypedData(served.body.typedData)) as Hex,
  };
}

async function adopt(app: App, id: string, body: object, who: Signer = guardian) {
  return answerOf(await call(app, "POST", adoptionPath(id), await tokenOf(who), body));
}

/** Every adoption row and every event, to show that a call wrote nothing. */
function snapshot() {
  return {
    adoptions: db.prepare("SELECT * FROM agreement_adoptions ORDER BY legal_body_id").all(),
    events: db.prepare("SELECT * FROM legal_body_events ORDER BY id").all(),
  };
}

function adoptionEvents(id: string) {
  return s.repo.listEvents(id).filter((e) => e.kind === "agreement_adopted");
}

const expectRefusal = (res: { status: number; body: Json }, code: string, status: number) => {
  expect(res.status, code).toBe(status);
  expect(res.body).toEqual({ error: { code, message: LEGAL_BODY_SENTENCES[code] } });
};

describe("POST /legal-body-orders/:id/adoption-message", () => {
  test("serves the factory's LegalBodyAdoption typed data of the order's frozen agreement, for the agent posted and the wallet the registry names for it, on the version the factory offers, dated by the head block's time, and writes nothing", async () => {
    const app = makeApp();
    const row = await ordered(app);
    // A head half a minute behind the server's clock, at the second the order was placed (the
    // door serves no message dated before it): the message is dated by the head.
    const headTime = Math.floor(parseSqliteUtc(row.createdAt) / 1000);
    nowMs = (headTime + 30) * 1000;
    chain.head.mockResolvedValue({ number: LINK_HEAD.number, timestamp: BigInt(headTime) });
    const before = snapshot();

    const res = await answerOf(
      await call(app, "POST", messagePath(row.legalBodyId), await tokenOf(guardian), {
        agentId: AGENT_ID,
      }),
    );
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["issuedAt", "typedData"]);
    expect(res.body.issuedAt).toBe(String(headTime));
    const message = buildFactoryAdoption(row, {
      statement: CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
      agentId: 42n,
      agentKey: AGENT_WALLET,
      version: START_VERSION.version,
      implementation: START_VERSION.implementation,
      issuedAt: BigInt(headTime),
    });
    expect(res.body.typedData).toEqual(
      JSON.parse(JSON.stringify(factoryAdoptionTypedDataWire(CHAIN_ID, FACTORY, message))),
    );
    expect(res.body.typedData).toMatchObject({
      domain: { name: "Novi LegalBodyFactory", version: "1", chainId: CHAIN_ID },
      primaryType: "LegalBodyAdoption",
      message: {
        agentId: AGENT_ID,
        agentKey: AGENT_WALLET,
        guardian: getAddress(guardian.address),
        operatingAgreementHash: row.oaManifestHash,
        issuedAt: String(headTime),
      },
    });
    expect(Object.keys(res.body.typedData.types).sort()).toEqual([
      "EIP712Domain",
      "LegalBodyAdoption",
    ]);
    expect(snapshot()).toEqual(before);
  });

  test("the agent is read from the body: none, no body at all, or one that is not a decimal string of a uint256, is a 400 invalid_agent_id, and nothing is written", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const token = await tokenOf(guardian);
    const before = snapshot();
    for (const body of [undefined, {}, { agentId: 42 }, { agentId: "042" }, { agentId: "" }]) {
      const res = await answerOf(await call(app, "POST", messagePath(id), token, body));
      expectRefusal(res, "invalid_agent_id", 400);
    }
    // The acting door reads it first too, before the time and the signature.
    const { issuedAt, signature } = await servedAndSigned(app, id);
    expectRefusal(await adopt(app, id, { issuedAt, signature }), "invalid_agent_id", 400);
    expect(snapshot()).toEqual(before);
  });

  test("the chain's answers reach the screen as refusals with their codes and sentences, at both doors: an identity the registry does not know (422, as the link message door answers it), an agent with no wallet of its own, a start version the factory does not offer, and another agent than the one adopted for", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const token = await tokenOf(guardian);
    /** Both doors refused with `code` once the chain is steered: the acting door posted a
     *  message served and signed before. */
    const both = async (code: string, status: number, steer: () => void) => {
      const signed = await servedAndSigned(app, id);
      steer();
      expectRefusal(
        await answerOf(await call(app, "POST", messagePath(id), token, { agentId: AGENT_ID })),
        code,
        status,
      );
      expectRefusal(await adopt(app, id, signed), code, status);
    };
    await both("identity_not_found", 422, () => {
      chain.identityOwner.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    });
    await both("agent_wallet_required", 409, () => {
      chain.agentWallet.mockResolvedValueOnce(guardian.address);
      chain.agentWallet.mockResolvedValueOnce(guardian.address);
    });
    const young = { ...START_VERSION, version: 2n, publishedAt: BigInt(Math.floor(nowMs / 1000)) };
    await both("start_version_not_offered", 409, () => {
      chain.startVersion.mockResolvedValueOnce(young).mockResolvedValueOnce(young);
    });
    expect(s.adoptions.find(id)).toBeUndefined();

    // Adopted for agent 42: the message for agent 43 is refused.
    expect((await adopt(app, id, await servedAndSigned(app, id))).status).toBe(200);
    expectRefusal(
      await answerOf(await call(app, "POST", messagePath(id), token, { agentId: "43" })),
      "agent_differs_from_adoption",
      409,
    );
  });
  test("every 503 chain_unavailable of both doors carries Retry-After: 2, whatever its cause: the message door's head before the second the order was placed (the stage head_time), or a chain read that throws at either door; a refusal with another code carries none", async () => {
    expect(CHAIN_UNAVAILABLE_RETRY_AFTER_SECONDS).toBe(2);
    const app = makeApp();
    const row = await ordered(app);
    const id = row.legalBodyId;
    const token = await tokenOf(guardian);
    const signed = await servedAndSigned(app, id);
    const post = async (path: string, body: object) => {
      const res = await call(app, "POST", path, token, body);
      return { retryAfter: res.headers.get("retry-after"), ...(await answerOf(res)) };
    };

    // The message door's stage head_time: the head is still before the order's second.
    const placedAt = Math.floor(parseSqliteUtc(row.createdAt) / 1000);
    chain.head.mockResolvedValueOnce({ number: LINK_HEAD.number, timestamp: BigInt(placedAt - 1) });
    const early = await post(messagePath(id), { agentId: AGENT_ID });
    expectRefusal(early, "chain_unavailable", 503);
    expect(early.retryAfter).toBe("2");

    // A read the node could not answer, at either door.
    for (const [path, body] of [
      [messagePath(id), { agentId: AGENT_ID }],
      [adoptionPath(id), signed],
    ] as const) {
      chain.identityOwner.mockRejectedValueOnce(new TransportFailure());
      const res = await post(path, body);
      expectRefusal(res, "chain_unavailable", 503);
      expect(res.retryAfter, path).toBe("2");
    }

    // Another code: no hint, from the chain's answer or before the chain is read.
    chain.identityOwner.mockResolvedValueOnce(undefined);
    const unknown = await post(messagePath(id), { agentId: AGENT_ID });
    expectRefusal(unknown, "identity_not_found", 422);
    expect(unknown.retryAfter).toBeNull();
    const malformed = await post(messagePath(id), { agentId: "042" });
    expectRefusal(malformed, "invalid_agent_id", 400);
    expect(malformed.retryAfter).toBeNull();
    expect(s.adoptions.find(id)).toBeUndefined();
  });
});

describe("POST /legal-body-orders/:id/adoption", () => {
  test("stores the guardian's signed adoption once, with its event, and answers its time", async () => {
    const app = makeApp();
    const row = await ordered(app);
    const id = row.legalBodyId;
    const { issuedAt, signature } = await servedAndSigned(app, id);
    nowMs += 30_000;

    const res = await adopt(app, id, { agentId: AGENT_ID, issuedAt, signature });
    expect(res.status).toBe(200);
    const adoptedAt = Math.floor(nowMs / 1000);
    expect(res.body).toEqual({ adoptedAt });

    const stored = s.adoptions.find(id);
    expect(stored).toMatchObject({
      legalBodyId: id,
      manifestHash: row.oaManifestHash,
      guardian: getAddress(guardian.address),
      issuedAt: Number(issuedAt),
      signature: signature.toLowerCase(),
      adoptedAt,
    });
    const events = adoptionEvents(id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "agreement_adopted",
      actor: "tenant",
      txHash: null,
      detail: { digest: stored?.digest },
    });
    // The event says which signature adopted the agreement, and nothing about who signed it.
    expect(Object.keys((events[0]?.detail ?? {}) as object)).toEqual(["digest"]);
  });

  test("a second adoption of the same order answers the stored time, 200, and writes nothing", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const first = await adopt(app, id, await servedAndSigned(app, id));
    expect(first.status).toBe(200);
    const before = snapshot();

    nowMs += 120_000;
    const second = await adopt(app, id, await servedAndSigned(app, id));
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(snapshot()).toEqual(before);
    expect(adoptionEvents(id)).toHaveLength(1);
  });

  test("a re-post 11 minutes later, past the window, or with another signature, answers the stored time and writes nothing", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const signed = await servedAndSigned(app, id);
    const first = await adopt(app, id, signed);
    expect(first.status).toBe(200);
    const before = snapshot();

    // Past the deployment's window of 600 seconds: the stored adoption answers before the
    // signature's age is read.
    nowMs += 11 * 60_000;
    for (const body of [
      signed,
      await servedAndSigned(app, id, stranger),
      { issuedAt: signed.issuedAt, signature: "0x01" },
    ]) {
      const again = await adopt(app, id, body);
      expect(again.status).toBe(200);
      expect(again.body).toEqual(first.body);
    }
    expect(snapshot()).toEqual(before);
    expect(adoptionEvents(id)).toHaveLength(1);
  });

  test("an adopted order since reserved answers its stored time, as the link door answers its state; one abandoned answers order_closed, as before", async () => {
    const app = makeApp();
    const token = await tokenOf(guardian);
    const row = await ordered(app);
    const id = row.legalBodyId;
    const signed = await servedAndSigned(app, id);
    const first = await adopt(app, id, signed);
    expect(first.status).toBe(200);
    const served = await answerOf(
      await call(app, "POST", `${orderPath(id)}/link-message`, token, { agentId: "42" }),
    );
    expect(served.status).toBe(200);
    const link = await signedLink(linkFor(row, { deadline: BigInt(served.body.deadline) }));
    const reserved = await answerOf(await call(app, "POST", `${orderPath(id)}/link`, token, link));
    expect(reserved.status).toBe(202);
    expect(s.repo.findById(id)?.bindingState).toBe("reserved");

    const before = snapshot();
    nowMs += 11 * 60_000;
    const again = await adopt(app, id, signed);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(snapshot()).toEqual(before);

    const abandoned = (await ordered(app)).legalBodyId;
    const own = await servedAndSigned(app, abandoned);
    expect((await adopt(app, abandoned, own)).status).toBe(200);
    expect((await call(app, "POST", `${orderPath(abandoned)}/abandon`, token)).status).toBe(200);
    expectRefusal(await adopt(app, abandoned, own), "order_closed", 409);
  });

  test("the order's view carries adoptedAt: null until the adoption, then its time, in the read and the list", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const token = await tokenOf(guardian);
    const read = async () => (await answerOf(await call(app, "GET", orderPath(id), token))).body;
    const list = async () =>
      (await answerOf(await call(app, "GET", "/legal-body-orders", token))).body.orders[0];
    expect((await read()).adoptedAt).toBeNull();
    expect((await list()).adoptedAt).toBeNull();

    const adopted = await adopt(app, id, await servedAndSigned(app, id));
    expect((await read()).adoptedAt).toBe(adopted.body.adoptedAt);
    expect((await list()).adoptedAt).toBe(adopted.body.adoptedAt);
  });

  test("an issuedAt older than the deployment's window, or ahead of the clock, is a 400 adoption_stale, and nothing is stored", async () => {
    const app = makeApp(orderDeps({ adoptionMaxAgeSeconds: 300 }));
    const id = (await ordered(app)).legalBodyId;
    const signedNow = await servedAndSigned(app, id);
    const before = snapshot();

    nowMs += 301_000;
    expectRefusal(await adopt(app, id, signedNow), "adoption_stale", 400);
    nowMs -= 301_000 + 61_000;
    expectRefusal(await adopt(app, id, signedNow), "adoption_stale", 400);
    expect(snapshot()).toEqual(before);
  });

  test("another wallet's signature, a tampered issuedAt or a malformed body for the agent is a 400 adoption_not_valid, and nothing is stored", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const byStranger = await servedAndSigned(app, id, stranger);
    const own = await servedAndSigned(app, id);
    const before = snapshot();

    expectRefusal(await adopt(app, id, byStranger), "adoption_not_valid", 400);
    expectRefusal(
      await adopt(app, id, {
        agentId: AGENT_ID,
        issuedAt: String(Number(own.issuedAt) - 1),
        signature: own.signature,
      }),
      "adoption_not_valid",
      400,
    );
    for (const body of [
      {},
      { issuedAt: own.issuedAt },
      { signature: own.signature },
      { issuedAt: Number(own.issuedAt), signature: own.signature },
      { issuedAt: own.issuedAt, signature: "0x01" },
    ])
      expectRefusal(
        await adopt(app, id, { agentId: AGENT_ID, ...body }),
        "adoption_not_valid",
        400,
      );
    expect(snapshot()).toEqual(before);
  });
});

describe("the throttle", () => {
  test("both adoption doors take a token from the tenant's bucket and the doors' budget, as the link doors do: either empty is a 429 rate_limited at each, and nothing is stored", async () => {
    // Open while the message is served and signed, then empty.
    let open = true;
    const gate = { take: () => open };
    for (const over of [{ tenantBucket: () => gate }, { doorBudget: gate }]) {
      open = true;
      const app = makeApp(orderDeps(over));
      const id = (await ordered(app)).legalBodyId;
      const signedNow = await servedAndSigned(app, id);
      open = false;
      const before = snapshot();
      const message = await answerOf(
        await call(app, "POST", messagePath(id), await tokenOf(guardian), { agentId: AGENT_ID }),
      );
      expectRefusal(message, "rate_limited", 429);
      expectRefusal(await adopt(app, id, signedNow), "rate_limited", 429);
      expect(snapshot()).toEqual(before);
      expect(s.adoptions.find(id)).toBeUndefined();
    }
  });

  test("the bucket is asked only once the tenant is a real human, and once at each door: the message, then the adoption", async () => {
    let asked = 0;
    const app = makeApp(
      orderDeps({
        tenantBucket: () => ({
          take: () => {
            asked += 1;
            return true;
          },
        }),
      }),
    );
    const id = (await ordered(app)).legalBodyId;
    const waiverMessage = await call(app, "POST", messagePath(id), await tokenOf(waived), {
      agentId: AGENT_ID,
    });
    expect(waiverMessage.status).toBe(403);
    const waiver = await adopt(app, id, {}, waived);
    expect(waiver.status).toBe(403);
    expect(asked).toBe(0);
    const signedNow = await servedAndSigned(app, id);
    expect(asked).toBe(1);
    await adopt(app, id, signedNow);
    expect(asked).toBe(2);
  });
});

describe("the preconditions both doors share", () => {
  test("an order that is not the tenant's is the uniform 404 on both doors", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const token = await tokenOf(stranger);
    for (const path of [messagePath(id), adoptionPath(id), messagePath("lb_missing")])
      expectRefusal(await answerOf(await call(app, "POST", path, token, {})), "not_found", 404);
  });

  test("an adoption of another account's order, signed by that order's own guardian, is the same 404 for the account that posts it, and nothing is stored", async () => {
    // Account A is the guardian; account B is the stranger, a verified human signed in with its
    // own wallet, who posts A's own signed adoption.
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const signed = await servedAndSigned(app, id);
    const before = snapshot();
    expectRefusal(await adopt(app, id, signed, stranger), "not_found", 404);
    expect(snapshot()).toEqual(before);
    expect(adoptionEvents(id)).toEqual([]);
    // It is A's valid adoption: posted by A, it is accepted.
    expect((await adopt(app, id, signed)).status).toBe(200);
  });

  test("an order that is no longer a draft is a 409 order_closed on both doors", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const own = await servedAndSigned(app, id);
    const token = await tokenOf(guardian);
    expect((await call(app, "POST", `${orderPath(id)}/abandon`, token)).status).toBe(200);
    const before = snapshot();
    expectRefusal(
      await answerOf(await call(app, "POST", messagePath(id), token, {})),
      "order_closed",
      409,
    );
    expectRefusal(await adopt(app, id, own), "order_closed", 409);
    expect(snapshot()).toEqual(before);
  });

  test("a stored agreement that no longer reads back is a 500 agreement_unreadable on both doors", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const own = await servedAndSigned(app, id);
    const names = agreementDocNames(id);
    const bytes = Buffer.from(s.docStore.getBytes(names.manifest));
    bytes.writeUInt8(bytes.readUInt8(10) ^ 0x01, 10);
    s.docStore.putBytes(names.manifest, bytes);
    const token = await tokenOf(guardian);
    expectRefusal(
      await answerOf(await call(app, "POST", messagePath(id), token, {})),
      "agreement_unreadable",
      500,
    );
    expectRefusal(await adopt(app, id, own), "agreement_unreadable", 500);
    expect(s.adoptions.find(id)).toBeUndefined();
  });

  test("a tenant with a waiver, or with no session, is refused before anything is read", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    for (const path of [messagePath(id), adoptionPath(id)]) {
      const waiver = await answerOf(await call(app, "POST", path, await tokenOf(waived), {}));
      expect(waiver.status).toBe(403);
      expect(waiver.body.error.code).toBe("waiver_not_accepted");
      expect((await call(app, "POST", path, undefined, {})).status).toBe(401);
    }
  });

  test("no line the doors write names the company, the guardian or the signature", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    const own = await servedAndSigned(app, id);
    await adopt(app, id, own);
    await adopt(app, id, await servedAndSigned(app, id, stranger));
    const written = lines.join("\n");
    expect(written).not.toContain("Example Holdings");
    expect(written.toLowerCase()).not.toContain(guardian.address.toLowerCase());
    expect(written).not.toContain(own.signature.slice(2, 40));
  });
});

describe("the adoption doors accept no draft the link would refuse", () => {
  /** Both doors on the order, with a body of the right shape: each refusal comes before the
   *  signature is read. */
  async function bothDoors(app: App, id: string) {
    const token = await tokenOf(guardian);
    const body = { issuedAt: String(Math.floor(nowMs / 1000)), signature: `0x${"11".repeat(65)}` };
    return [
      await answerOf(await call(app, "POST", messagePath(id), token, {})),
      await answerOf(await call(app, "POST", adoptionPath(id), token, body)),
    ];
  }

  async function refusedOnBoth(app: App, id: string, code: string, status: number) {
    const before = snapshot();
    for (const res of await bothDoors(app, id)) expectRefusal(res, code, status);
    expect(snapshot()).toEqual(before);
    expect(s.adoptions.find(id)).toBeUndefined();
  }

  test("an order frozen on an older version of the wording is a 409 agreement_outdated on both doors, and no row is written", async () => {
    const app = makeApp();
    const companyId = customerCompany(s, guardianAccount, { filingNumber: "TEST-0800" });
    const created = s.repo.create({
      tenantId: guardianAccount,
      guardian: guardian.address,
      companyId,
      chainId: CHAIN_ID,
      factory: FACTORY,
      amendmentDelay: 172_800,
    });
    const built = buildAgreement(
      {
        companyName: "Example Holdings LLC",
        filingNumber: "TEST-0800",
        jurisdiction: "WY",
        guardian: guardian.address,
        amendmentDelaySeconds: 172_800,
        chainId: CHAIN_ID,
        factory: FACTORY,
        identityRegistry: REGISTRY,
      },
      { ...LEGAL_BODY_OPERATING_AGREEMENT, version: "2026-09-draft-0" },
      { source: "customer" },
    );
    storeAgreement(s.docStore, created.legalBodyId, built);
    expect(
      s.repo.freezeAgreement(created.legalBodyId, { hash: built.manifestHash, version: 1 }),
    ).toBe(true);
    await refusedOnBoth(app, created.legalBodyId, "agreement_outdated", 409);
  });

  test("a production deployment, which does not serve the draft wording, answers agreement_outdated on both doors", async () => {
    const id = (await ordered(makeApp())).legalBodyId;
    await refusedOnBoth(
      makeApp(orderDeps({ environment: "production" })),
      id,
      "agreement_outdated",
      409,
    );
  });

  test("a draft placed more than 24 hours ago is a 409 order_expired on both doors", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    // A day and a second after the draft was placed, read from the real clock AFTER placing it:
    // its createdAt is stamped by the real clock, cut to the second, at the insert, so a clock read
    // in beforeEach can fall in the second before it.
    nowMs = Date.now() + DAY_MS + 1_000;
    await refusedOnBoth(app, id, "order_expired", 409);
  });

  test("a draft the operator revoked is a 409 order_revoked on both doors", async () => {
    const app = makeApp();
    const id = (await ordered(app)).legalBodyId;
    s.repo.recordEvent(id, "revoked", "operator:ops.example", null, {
      reason: "Recorded for a test.",
    });
    await refusedOnBoth(app, id, "order_revoked", 409);
  });

  test("a draft whose company is no longer eligible is a 409 company_not_eligible on both doors", async () => {
    const app = makeApp();
    const row = await ordered(app);
    appendCheck(s.checks, row.companyId, "revoked");
    await refusedOnBoth(app, row.legalBodyId, "company_not_eligible", 409);
  });

  test("an order made under another factory or chain is a 409 other_deployment on both doors", async () => {
    const companyId = customerCompany(s, guardianAccount, {
      filingNumber: "TEST-0700",
      wordingVersion: "2026-11-draft-3",
    });
    for (const deployment of [
      { chainId: CHAIN_ID, factory: OTHER_FACTORY },
      { chainId: CHAIN_ID + 1, factory: FACTORY },
    ]) {
      const elsewhere = createOrder(
        orderDeps({ deployment }),
        { accountId: guardianAccount, wallet: guardian.address },
        {
          companyId,
          grant: structuredClone(A),
        },
      );
      await refusedOnBoth(makeApp(), elsewhere.id, "other_deployment", 409);
    }
  });
});

describe("a company Novi formed, through the adoption doors", () => {
  /** The filed name the State's record prints, and the number it gave: inventions. */
  const FILED_NAME = "Lantern Works LLC";
  let formed = 0;

  /**
   * A company formed through doola for a legal body, for the guardian, filed with both facts, as
   * the formed-company tests of the order door seed one: `seedCompany`, its formation steps
   * opened, `create_provider` confirmed, `await_filing` confirmed, and the filing facts the
   * processor writes when it confirms that step.
   */
  function formedCompany(): string {
    const requests = new SqliteFormationRepository(db);
    const companyId = seedCompany(s.companies, {
      companyId: `formed-${++formed}`,
      tenantId: guardianAccount,
      purposeKind: "legal_body",
      nameOptions: companyNameOptions(FILED_NAME, "Lantern Works Two LLC"),
      businessPurpose: "Software services.",
    });
    expect(requests.claimAllSteps(companyId)).toBe(true);
    expect(
      requests.transition(companyId, "create_provider", "pending", "confirmed", {
        providerRef: `doola-${companyId}`,
      }),
    ).toBe(true);
    expect(requests.transition(companyId, "await_filing", "pending", "confirmed")).toBe(true);
    s.companies.recordFilingFacts(companyId, {
      filedAt: 1_793_664_000,
      filingNumber: `2026-00045120${formed}`,
      legalNameFiled: FILED_NAME,
    });
    return companyId;
  }

  async function place(app: App, companyId: string): Promise<{ id: string; hash: string }> {
    const res = await answerOf(
      await call(app, "POST", "/legal-body-orders", await tokenOf(guardian), {
        companyId,
        grant: A,
      }),
    );
    expect(res.status).toBe(201);
    return { id: res.body.id, hash: res.body.agreement.hash };
  }

  test("filed with both facts: the adoption message, a signed adoption, then the link message passes", async () => {
    const app = makeApp();
    const { id, hash } = await place(app, formedCompany());

    const adopted = await adopt(app, id, await servedAndSigned(app, id));
    expect(adopted.status).toBe(200);
    expect(s.adoptions.find(id)?.manifestHash).toBe(hash);

    const served = await answerOf(
      await call(app, "POST", `${orderPath(id)}/link-message`, await tokenOf(guardian), {
        agentId: "42",
      }),
    );
    expect(served.status).toBe(200);
    expect(served.body.typedData.message).toMatchObject({
      agentId: "42",
      operatingAgreementHash: hash,
    });
  });

  test("revoked by the operator: both adoption doors answer company_not_eligible, on an adopted order and on one not yet adopted, and no row is written", async () => {
    const app = makeApp();
    const token = await tokenOf(guardian);
    const companyId = formedCompany();
    const adopted = (await place(app, companyId)).id;
    const adoptedBody = await servedAndSigned(app, adopted);
    expect((await adopt(app, adopted, adoptedBody)).status).toBe(200);
    const pending = (await place(app, companyId)).id;
    const pendingBody = await servedAndSigned(app, pending);

    appendCheck(s.checks, companyId, "revoked");
    const before = snapshot();
    for (const [id, body] of [
      [adopted, adoptedBody],
      [pending, pendingBody],
    ] as const) {
      expectRefusal(
        await answerOf(await call(app, "POST", messagePath(id), token, {})),
        "company_not_eligible",
        409,
      );
      expectRefusal(await adopt(app, id, body), "company_not_eligible", 409);
    }
    expect(snapshot()).toEqual(before);
    expect(s.adoptions.find(pending)).toBeUndefined();
  });
});

describe("the adoption in words", () => {
  test("an order on the Charter is served the factory's typed data with the words of adoption, and the guardian's signature of it is stored with them and the agent", async () => {
    const app = makeApp(orderDeps({ texts: CHARTER_LEGAL_TEXTS }));
    const companyId = customerCompany(s, guardianAccount, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
      wordingVersion: "2026-11-draft-3",
    });
    const placed = await answerOf(
      await call(app, "POST", "/legal-body-orders", await tokenOf(guardian), {
        companyId,
        grant: A,
      }),
    );
    expect(placed.status).toBe(201);
    const id = placed.body.id as string;

    const { agentId, issuedAt, signature, typedData } = await servedAndSigned(app, id);
    expect(typedData.primaryType).toBe("LegalBodyAdoption");
    expect(typedData.message.statement).toBe(CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1);

    const res = await adopt(app, id, { agentId, issuedAt, signature });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ adoptedAt: Math.floor(nowMs / 1000) });
    expect(s.adoptions.find(id)).toMatchObject({
      statement: CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1,
      factory: { agentId: AGENT_ID, agentKey: AGENT_WALLET },
    });
  });
});

describe("the notice before a grant is served for signature", () => {
  /** The Guardian's recorded address: an invention under example.test. */
  const ADDRESS = "guardian.one@example.test";
  /** The three sentences, word for word. */
  const MISSING = "Record the email address for your notices before this step.";
  const PENDING =
    "The notice to your recorded email address is being sent: try again in a few seconds.";
  const FAILED =
    "The notice could not be sent to your recorded email address: check the address, then try again.";
  const safetyPath = (id: string) => `/legal-body-orders/${id}/grant-safety`;

  let outbox: SqliteEmailOutbox;
  let emails: SqliteGuardianEmailRepository;
  beforeEach(() => {
    outbox = new SqliteEmailOutbox(db, { now: () => nowMs });
    emails = new SqliteGuardianEmailRepository(db);
  });

  const seconds = () => Math.floor(nowMs / 1000);
  const record = () => emails.record(guardianAccount, ADDRESS, seconds());
  const deliver = () => outbox.deliverDue(new ConsoleEmailSender(), nowMs);

  /** The doors of a production deployment that serves the Charter pair (its agreement copied as
   *  approved), with an email system, on this test's clock. */
  const production = (over: Partial<LegalBodyOrderDeps> = {}) =>
    makeApp(
      orderDeps({
        environment: "production",
        texts: approvedCharterTexts(),
        grantSafety: grantSafetyDepsOf(db, outbox),
        ...over,
      }),
    );

  /** What a screen posts back to both doors of a production deployment on the Charter pair: the
   *  version of the Guardian's notice the agreement's answer carried. */
  const SHOWN = { guardianNoticeVersion: GUARDIAN_PRIVACY_NOTICE.version };

  /** A draft of the guardian on the Charter pair with grant `A`, placed through the order door of a
   *  test deployment (the production door needs the identity record). The Guardian confirms in
   *  World App that they are present as it is placed (`passPresenceCheck`, at this test's clock):
   *  where the presence check is required, the doors find it in time; where it is not, they do not
   *  look. The presence check's own rules at these doors are
   *  test/legalBody/grantPresenceAdoption.test.ts's. */
  async function charterOrdered(): Promise<string> {
    const app = makeApp(orderDeps({ texts: CHARTER_LEGAL_TEXTS }));
    const companyId = customerCompany(s, guardianAccount, {
      filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
      wordingVersion: "2026-11-draft-3",
    });
    const placed = await answerOf(
      await call(app, "POST", "/legal-body-orders", await tokenOf(guardian), {
        companyId,
        grant: A,
      }),
    );
    expect(placed.status).toBe(201);
    const id = placed.body.id as string;
    passPresenceCheck(
      orderDeps({ texts: CHARTER_LEGAL_TEXTS, grantSafety: grantSafetyDepsOf(db, outbox) }),
      s.repo.findById(id) as LegalBodyRecord,
      seconds(),
    );
    return id;
  }
  /** The view's presence block on a production deployment for the draft `id`: required, and the
   *  check `charterOrdered` passed, in time. */
  const presencePassed = (id: string) => {
    const passedAt = new SqliteGrantPresenceCheckRepository(db).newestOf(id)?.passedAt as number;
    return {
      required: true,
      enrolled: false,
      admitted: false,
      status: "passed",
      passedAt,
      validUntil: passedAt + 900,
    };
  };

  /** Both doors' answers, with their Retry-After: the acting door with a body of the right shape,
   *  since each of these refusals comes before the signature is read; both with the version of the
   *  Guardian's notice the screen showed. */
  async function bothDoors(app: App, id: string) {
    const token = await tokenOf(guardian);
    const body = { issuedAt: String(seconds()), signature: `0x${"11".repeat(65)}`, ...SHOWN };
    const answers = [];
    for (const res of [
      await call(app, "POST", messagePath(id), token, SHOWN),
      await call(app, "POST", adoptionPath(id), token, body),
    ])
      answers.push({ retryAfter: res.headers.get("retry-after"), ...(await answerOf(res)) });
    return answers;
  }

  async function view(app: App, id: string, who: Signer = guardian) {
    return answerOf(await call(app, "GET", safetyPath(id), await tokenOf(who)));
  }

  const outboxCount = () =>
    (db.prepare("SELECT COUNT(*) AS n FROM email_outbox").get() as { n: number }).n;
  const linkCount = () =>
    (db.prepare("SELECT COUNT(*) AS n FROM grant_notice_links").get() as { n: number }).n;
  const PRESENCE = {
    required: false,
    enrolled: false,
    admitted: false,
    status: "none",
    passedAt: null,
    validUntil: null,
  };

  test("the three refusals' sentences, word for word", () => {
    expect(LEGAL_BODY_SENTENCES.guardian_email_missing).toBe(MISSING);
    expect(LEGAL_BODY_SENTENCES.grant_notice_pending).toBe(PENDING);
    expect(LEGAL_BODY_SENTENCES.grant_notice_failed).toBe(FAILED);
  });

  test("with no recorded address, both doors answer 409 guardian_email_missing with no Retry-After, and nothing is written", async () => {
    const app = production();
    const id = await charterOrdered();
    const before = snapshot();
    for (const res of await bothDoors(app, id)) {
      expectRefusal(res, "guardian_email_missing", 409);
      expect(res.body.error.message).toBe(MISSING);
      expect(res.retryAfter).toBeNull();
    }
    expect(snapshot()).toEqual(before);
    expect(outboxCount()).toBe(0);
  });

  test("a queued notice is 409 grant_notice_pending with Retry-After: 5 at both doors; once the provider took it, the message is served and the adoption stored", async () => {
    const app = production();
    const id = await charterOrdered();
    record();
    for (const res of await bothDoors(app, id)) {
      expectRefusal(res, "grant_notice_pending", 409);
      expect(res.body.error.message).toBe(PENDING);
      expect(res.retryAfter).toBe("5");
    }
    expect(outboxCount()).toBe(1);
    expect(s.adoptions.find(id)).toBeUndefined();

    nowMs += 4_000;
    await deliver();
    nowMs += 1_000;
    const res = await call(app, "POST", messagePath(id), await tokenOf(guardian), {
      agentId: AGENT_ID,
      ...SHOWN,
    });
    expect(res.headers.get("retry-after")).toBeNull();
    const served = await answerOf(res);
    expect(served.status).toBe(200);
    expect(served.body.issuedAt).toBe(String(seconds()));
    const signature = (await guardian.signTypedData(served.body.typedData)) as Hex;
    const adopted = await adopt(app, id, {
      agentId: AGENT_ID,
      issuedAt: served.body.issuedAt,
      signature,
      ...SHOWN,
    });
    expect(adopted).toMatchObject({ status: 200, body: { adoptedAt: seconds() } });
    expect(adoptionEvents(id)).toHaveLength(1);
    // The notice's lines name the order by its public id, never the address.
    expect(lines.join("\n")).toContain("grant_notice_queued");
    expect(lines.join("\n")).not.toContain(ADDRESS);
  });

  test("a notice that failed for good is 409 grant_notice_failed at both doors, with no Retry-After", async () => {
    const app = production();
    const id = await charterOrdered();
    record();
    await bothDoors(app, id);
    await outbox.deliverDue(
      {
        kind: "console",
        send: async () => {
          throw new EmailSendError(422, "validation_error", false);
        },
        upsertContact: async () => ({ providerContactId: "unused" }),
      },
      nowMs,
    );
    for (const res of await bothDoors(app, id)) {
      expectRefusal(res, "grant_notice_failed", 409);
      expect(res.body.error.message).toBe(FAILED);
      expect(res.retryAfter).toBeNull();
    }
    expect(s.adoptions.find(id)).toBeUndefined();
  });

  test("the acting door holds the times: an issuedAt one second before the notice was sent is a 400 adoption_stale, and the same second is taken", async () => {
    const app = production();
    const id = await charterOrdered();
    record();
    await bothDoors(app, id);
    nowMs += 2_500;
    await deliver();
    const sentAt = seconds();
    nowMs += 10_000;
    const served = await answerOf(
      await call(app, "POST", messagePath(id), await tokenOf(guardian), {
        agentId: AGENT_ID,
        ...SHOWN,
      }),
    );
    /** The served typed data, dated `issuedAt` by the client and signed by the guardian. */
    const datedAt = async (issuedAt: number) => {
      const typedData = {
        ...served.body.typedData,
        message: { ...served.body.typedData.message, issuedAt: String(issuedAt) },
      };
      return {
        agentId: AGENT_ID,
        issuedAt: String(issuedAt),
        signature: (await guardian.signTypedData(typedData)) as Hex,
        ...SHOWN,
      };
    };
    const before = snapshot();
    expectRefusal(await adopt(app, id, await datedAt(sentAt - 1)), "adoption_stale", 400);
    expect(snapshot()).toEqual(before);
    const taken = await adopt(app, id, await datedAt(sentAt));
    expect(taken).toMatchObject({ status: 200, body: { adoptedAt: seconds() } });
    expect(s.adoptions.find(id)?.issuedAt).toBe(sentAt);
  });

  test("the email to the replaced address is waited for while it is on its way: 409 grant_notice_pending with Retry-After: 5 at both doors though the recorded one's is sent; then served, the time held to the later send; one that failed for good holds nothing; the view at each step", async () => {
    const OLD = "guardian.old@example.test";
    const app = production();
    const id = await charterOrdered();
    const publicId = s.repo.findById(id)?.publicId ?? "";
    emails.record(guardianAccount, OLD, seconds());
    nowMs += 1_000;
    record();
    await bothDoors(app, id);
    const current = grantSignatureNoticeIdempotencyKey(publicId, 2);
    const previous = grantSignatureNoticeIdempotencyKey(publicId, 2, "previous");

    // The recorded address's email is taken; the replaced one's waits for a retry.
    nowMs += 1_000;
    await outbox.deliverDue(
      {
        kind: "console",
        send: async (e) => {
          if (e.to === OLD) throw new EmailSendError(503, "unavailable", true);
          return { providerMessageId: `console:${e.idempotencyKey}` };
        },
        upsertContact: async () => ({ providerContactId: "unused" }),
      },
      nowMs,
    );
    expect(outbox.findByKey(current)?.status).toBe("sent");
    expect(outbox.findByKey(previous)?.status).toBe("pending");
    for (const res of await bothDoors(app, id)) {
      expectRefusal(res, "grant_notice_pending", 409);
      expect(res.body.error.message).toBe(PENDING);
      expect(res.retryAfter).toBe("5");
    }
    expect(s.adoptions.find(id)).toBeUndefined();
    const waiting = await view(app, id);
    expect(waiting.body.notice).toMatchObject({ status: "queued", sentAt: null });
    expect(waiting.body.ready).toBe(false);
    expect(waiting.text).not.toContain(OLD);

    // Minutes later the retry is taken: served, and the time held to that later send.
    nowMs += 3 * 60_000;
    await deliver();
    const laterAt = seconds();
    expect(outbox.findByKey(previous)?.status).toBe("sent");
    expect((await view(app, id)).body).toMatchObject({
      notice: { status: "sent", sentAt: laterAt },
      ready: true,
    });
    nowMs += 5_000;
    const served = await answerOf(
      await call(app, "POST", messagePath(id), await tokenOf(guardian), {
        agentId: AGENT_ID,
        ...SHOWN,
      }),
    );
    expect(served.status).toBe(200);
    const datedAt = async (issuedAt: number) => {
      const typedData = {
        ...served.body.typedData,
        message: { ...served.body.typedData.message, issuedAt: String(issuedAt) },
      };
      return {
        agentId: AGENT_ID,
        issuedAt: String(issuedAt),
        signature: (await guardian.signTypedData(typedData)) as Hex,
        ...SHOWN,
      };
    };
    const before = snapshot();
    expectRefusal(await adopt(app, id, await datedAt(laterAt - 1)), "adoption_stale", 400);
    expect(snapshot()).toEqual(before);
    const taken = await adopt(app, id, await datedAt(laterAt));
    expect(taken).toMatchObject({ status: 200, body: { adoptedAt: seconds() } });
    expect(s.adoptions.find(id)?.issuedAt).toBe(laterAt);

    // Another draft, whose email to the replaced address fails for good: it holds nothing.
    const other = await charterOrdered();
    const otherPrevious = grantSignatureNoticeIdempotencyKey(
      s.repo.findById(other)?.publicId ?? "",
      2,
      "previous",
    );
    await bothDoors(app, other);
    nowMs += 1_000;
    await outbox.deliverDue(
      {
        kind: "console",
        send: async (e) => {
          if (e.to === OLD) throw new EmailSendError(422, "validation_error", false);
          return { providerMessageId: `console:${e.idempotencyKey}` };
        },
        upsertContact: async () => ({ providerContactId: "unused" }),
      },
      nowMs,
    );
    expect(outbox.findByKey(otherPrevious)?.status).toBe("failed");
    const otherSentAt = seconds();
    expect((await view(app, other)).body).toMatchObject({
      notice: { status: "sent", sentAt: otherSentAt },
      ready: true,
    });
    nowMs += 1_000;
    const res = await call(app, "POST", messagePath(other), await tokenOf(guardian), {
      agentId: AGENT_ID,
      ...SHOWN,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("retry-after")).toBeNull();
  });

  test("a draft adopted, then the address changed: the message door serves with no new notice and no new link, and the view reads ready", async () => {
    const app = production();
    const id = await charterOrdered();
    record();
    await bothDoors(app, id);
    nowMs += 2_000;
    await deliver();
    nowMs += 1_000;
    const { agentId, issuedAt, signature } = await servedAndSigned(app, id, guardian, SHOWN);
    expect((await adopt(app, id, { agentId, issuedAt, signature, ...SHOWN })).status).toBe(200);

    nowMs += 60_000;
    emails.record(guardianAccount, "guardian.two@example.test", seconds());
    const rows = outboxCount();
    const links = linkCount();
    const res = await call(app, "POST", messagePath(id), await tokenOf(guardian), {
      agentId: AGENT_ID,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("retry-after")).toBeNull();
    expect([outboxCount(), linkCount()]).toEqual([rows, links]);
    const read = await view(app, id);
    expect(read.body.notice).toMatchObject({ required: true, address: "recorded", status: "none" });
    expect(read.body.ready).toBe(true);
  });

  test("an order that already holds its adoption is answered its stored time, with no check", async () => {
    const id = await charterOrdered();
    const adoptedAt = adoptFor(s, { legalBodyId: id }, nowMs);
    nowMs += 60_000;
    const res = await adopt(production(), id, {
      issuedAt: String(seconds()),
      signature: `0x${"11".repeat(65)}`,
    });
    expect(res).toMatchObject({ status: 200, body: { adoptedAt } });
    expect(outboxCount()).toBe(0);
  });

  test("on a test deployment with an email system, the message door queues the notice and serves at once", async () => {
    const app = makeApp(
      orderDeps({ texts: CHARTER_LEGAL_TEXTS, grantSafety: grantSafetyDepsOf(db, outbox) }),
    );
    const id = await charterOrdered();
    record();
    const signed = await servedAndSigned(app, id);
    const key = grantSignatureNoticeIdempotencyKey(s.repo.findById(id)?.publicId ?? "", 1);
    expect(outbox.findByKey(key)?.status).toBe("pending");
    expect((await adopt(app, id, signed)).status).toBe(200);
  });

  test("GET /legal-body-orders/:id/grant-safety: what the Guardian's screen reads at each step, never the address, and nothing written", async () => {
    const app = production();
    const id = await charterOrdered();
    const notice = (over: object) => ({
      required: true,
      address: "recorded",
      status: "none",
      sentAt: null,
      delivery: null,
      ...over,
    });

    const unrecorded = await view(app, id);
    expect(unrecorded.status).toBe(200);
    expect(unrecorded.body).toStrictEqual({
      needed: true,
      presence: presencePassed(id),
      notice: notice({ address: "missing" }),
      ready: false,
    });

    record();
    expect((await view(app, id)).body).toStrictEqual({
      needed: true,
      presence: presencePassed(id),
      notice: notice({}),
      ready: false,
    });

    await bothDoors(app, id);
    const rows = outboxCount();
    const links = linkCount();
    const queued = await view(app, id);
    expect(queued.body.notice).toStrictEqual(notice({ status: "queued" }));
    expect(queued.body.ready).toBe(false);
    expect(queued.text).not.toContain(ADDRESS);
    // The view queues nothing and writes nothing.
    expect([outboxCount(), linkCount()]).toEqual([rows, links]);

    nowMs += 3_000;
    await deliver();
    const sentAt = seconds();
    expect((await view(app, id)).body).toStrictEqual({
      needed: true,
      presence: presencePassed(id),
      notice: notice({ status: "sent", sentAt }),
      ready: true,
    });
    const key = grantSignatureNoticeIdempotencyKey(s.repo.findById(id)?.publicId ?? "", 1);
    expect(outbox.recordDelivery(`console:${key}`, "delivered", nowMs + 1_000)).toBe(true);
    const delivered = await view(app, id);
    expect(delivered.body.notice).toStrictEqual(
      notice({ status: "sent", sentAt, delivery: "delivered" }),
    );
    expect(delivered.text).not.toContain(ADDRESS);

    // A test deployment with no email system: not required, skipped, ready.
    const quiet = makeApp(
      orderDeps({ texts: CHARTER_LEGAL_TEXTS, grantSafety: grantSafetyDepsOf(db, undefined) }),
    );
    expect((await view(quiet, id)).body).toStrictEqual({
      needed: true,
      presence: PRESENCE,
      notice: notice({ required: false, status: "skipped" }),
      ready: true,
    });
    // An agreement that takes no grant: nothing needed.
    const october = await octoberOrdered();
    expect((await view(octoberApp(), october)).body).toStrictEqual({
      needed: false,
      presence: PRESENCE,
      notice: { ...notice({ required: false, address: "missing" }) },
      ready: true,
    });
  });

  test("the view's preconditions are the doors': the uniform 404, the real human, and the draft rule", async () => {
    const app = production();
    const id = await charterOrdered();
    expectRefusal(await view(app, id, stranger), "not_found", 404);
    expect((await view(app, id, waived)).status).toBe(403);
    expect((await call(app, "GET", safetyPath(id), undefined)).status).toBe(401);
    expect(s.repo.abandon(id, "tenant_request", "tenant")).toBe(true);
    expectRefusal(await view(app, id), "order_closed", 409);
  });

  test("main.ts hands the order doors the steps' deps: one record of the addresses, and the notice's queue over the email system and the transaction of the same database", () => {
    const main = readFileSync(
      join(import.meta.dirname, "..", "..", "src", "api", "main.ts"),
      "utf8",
    );
    const emailAt = main.indexOf("const email = buildEmailDeps(db, cfg);");
    const ordersAt = main.indexOf("const legalBodyOrders =");
    expect(emailAt).toBeGreaterThan(-1);
    expect(emailAt).toBeLessThan(ordersAt);
    const noticeAt = main.indexOf("notice: grantNoticeDepsOf(email, {", ordersAt);
    expect(noticeAt).toBeGreaterThan(ordersAt);
    const notice = main.slice(noticeAt, main.indexOf("}),", noticeAt));
    expect(notice).toContain("emails: guardianEmails,");
    // The one record of links, built over the same handle and shared with the link's own doors.
    expect(notice).toContain("links: grantNoticeLinks,");
    expect(main).toContain("const grantNoticeLinks = new SqliteGrantNoticeLinkRepository(db);");
    expect(main.match(/new SqliteGrantNoticeLinkRepository\(/g)).toHaveLength(1);
    expect(notice).toContain("transaction: <T>(fn: () => T) => legalBodies.transaction(fn),");
    expect(main).toContain("onSandbox: cfg.legalBodyGrantSafetyOnSandbox ?? false,");
    // The address's own doors write the record the doors read.
    expect(main).toContain(
      "    ? {\n        emails: guardianEmails,\n        parties: formationParties,\n",
    );
    expect(main.match(/new SqliteGuardianEmailRepository\(/g)).toHaveLength(1);
  });

  describe("the Guardian's notice, before the adoption", () => {
    const VERSION = GUARDIAN_PRIVACY_NOTICE.version;
    const NOTICE_PATH = "/legal-bodies/texts/guardian-notice";
    const agreementPath = (id: string) => `${orderPath(id)}/agreement`;

    /** The residence doors of the deployment `orders` serves, as main.ts wires them beside the
     *  order doors: the same environment, pair and switch. The notice's public door reads them. */
    const residenceDoorsOf = (orders: LegalBodyOrderDeps): GuardianResidenceDoorDeps => ({
      repo: new SqliteResidenceRepository(db),
      environment: orders.environment,
      world: orders.world,
      texts: orders.texts,
      onSandbox: orders.guardianScope?.onSandbox ?? false,
      blockedCountries: new Set(),
    });
    /** The order doors of `orders` and the notice's public door of the same deployment. */
    const appOf = (orders: LegalBodyOrderDeps) => makeApp(orders, residenceDoorsOf(orders));
    /** The order doors of a deployment that serves `texts`, on `environment`, with the switch. */
    const deployment = (
      environment: "sandbox" | "production",
      texts: LegalTextSet,
      onSandbox = false,
    ) =>
      orderDeps({
        environment,
        texts,
        guardianScope: { residences: new SqliteResidenceRepository(db), onSandbox },
      });

    test("the agreement's answer carries guardianNotice, the public door's answer, where the deployment shows the notice, and null where it shows none; notice is still the agreement's own first line", async () => {
      const id = await charterOrdered();
      const token = await tokenOf(guardian);
      const cases: [where: string, orders: LegalBodyOrderDeps, shows: boolean][] = [
        ["production, the Charter pair", deployment("production", approvedCharterTexts()), true],
        [
          "a test deployment with the switch",
          deployment("sandbox", CHARTER_LEGAL_TEXTS, true),
          true,
        ],
        ["a test deployment", deployment("sandbox", CHARTER_LEGAL_TEXTS), false],
      ];
      for (const [where, orders, shows] of cases) {
        const app = appOf(orders);
        const agreement = await answerOf(await call(app, "GET", agreementPath(id), token));
        expect(agreement.status, where).toBe(200);
        const shown = await answerOf(await call(app, "GET", NOTICE_PATH, undefined));
        if (shows) {
          expect(shown.status, where).toBe(200);
          expect(agreement.body.guardianNotice, where).toStrictEqual(shown.body);
          expect(agreement.body.guardianNotice, where).toStrictEqual({
            id: "guardian-privacy-notice",
            version: VERSION,
            status: GUARDIAN_PRIVACY_NOTICE.status,
            text: GUARDIAN_PRIVACY_NOTICE.template,
          });
        } else {
          expect(shown.status, where).toBe(404);
          expect(agreement.body.guardianNotice, where).toBeNull();
        }
        // `notice` keeps its meaning: the stored terms' own first line, never the Guardian's.
        expect(agreement.body.notice, where).toBe(agreementNotice(agreement.body.termsDoc));
        expect(agreement.body.notice, where).toMatch(/^Notice: this document is a fixed form\./);
      }

      // The October pair names no notice: none on production either, and its own line unchanged.
      const october = await octoberOrdered();
      const read = await answerOf(
        await call(
          appOf(deployment("production", legalTextsWithStatus({ agreement: "approved" }))),
          "GET",
          agreementPath(october),
          token,
        ),
      );
      expect(read.status).toBe(200);
      expect(read.body.guardianNotice).toBeNull();
      expect(read.body.notice).toBe(agreementNotice(read.body.termsDoc));
    });

    test("on production, both doors read the version from their body: none, an empty body, or another version is refused before the steps, and nothing is queued; the version served is taken and the adoption's row keeps it", async () => {
      const app = production();
      const id = await charterOrdered();
      record();
      const token = await tokenOf(guardian);
      const signedBody = { issuedAt: String(seconds()), signature: `0x${"11".repeat(65)}` };
      const before = snapshot();
      const cases: [body: object | undefined, code: string][] = [
        [undefined, "guardian_notice_required"],
        [{}, "guardian_notice_required"],
        [{ guardianNoticeVersion: null }, "guardian_notice_required"],
        [{ guardianNoticeVersion: 7 }, "guardian_notice_required"],
        [{ guardianNoticeVersion: "older" }, "guardian_notice_outdated"],
      ];
      for (const [body, code] of cases) {
        const where = JSON.stringify(body);
        const message = await answerOf(await call(app, "POST", messagePath(id), token, body));
        expect(message.status, where).toBe(409);
        expectRefusal(message, code, 409);
        expectRefusal(await adopt(app, id, { ...signedBody, ...body }), code, 409);
      }
      expect(snapshot()).toEqual(before);
      expect(outboxCount()).toBe(0);
      expect(linkCount()).toBe(0);

      // The version served: the notice to the recorded address is queued and waited for, then the
      // message is served and the adoption stored with the version.
      for (const res of await bothDoors(app, id)) expectRefusal(res, "grant_notice_pending", 409);
      nowMs += 2_000;
      await deliver();
      nowMs += 1_000;
      const signed = await servedAndSigned(app, id, guardian, SHOWN);
      const adopted = await adopt(app, id, { ...signed, ...SHOWN });
      expect(adopted).toMatchObject({ status: 200, body: { adoptedAt: seconds() } });
      expect(s.adoptions.find(id)?.guardianNoticeVersion).toBe(VERSION);
    });

    test("on a test deployment, the message door takes the agent alone, with no version, and one posted to either door is ignored: the row holds null; with no body at all, or a blank one, it is a 400 invalid_agent_id", async () => {
      const app = makeApp(orderDeps({ texts: CHARTER_LEGAL_TEXTS }));
      const id = await charterOrdered();
      const token = await tokenOf(guardian);
      for (const body of [undefined, "  "]) {
        const bare = await answerOf(await call(app, "POST", messagePath(id), token, body));
        expectRefusal(bare, "invalid_agent_id", 400);
      }
      const alone = await answerOf(
        await call(app, "POST", messagePath(id), token, { agentId: AGENT_ID }),
      );
      expect(alone.status).toBe(200);
      const posted = { guardianNoticeVersion: "older" };
      const signed = await servedAndSigned(app, id, guardian, posted);
      const adopted = await adopt(app, id, { ...signed, ...posted });
      expect(adopted.status).toBe(200);
      expect(s.adoptions.find(id)?.guardianNoticeVersion).toBeNull();
    });

    test("a body that is not JSON is a 400 validation_error at the message door, as at every door that reads one, and nothing is written", async () => {
      const app = makeApp(orderDeps({ texts: CHARTER_LEGAL_TEXTS }));
      const id = await charterOrdered();
      const before = snapshot();
      const res = await answerOf(
        await call(app, "POST", messagePath(id), await tokenOf(guardian), "{not json"),
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_error");
      expect(snapshot()).toEqual(before);
    });

    test("on production, a draft notice is 503 legal_text_not_approved at the agreement's read and at both doors, and nothing is queued", async () => {
      noticeApproval.approved = false;
      const app = production();
      const id = await charterOrdered();
      record();
      const token = await tokenOf(guardian);
      expectRefusal(
        await answerOf(await call(app, "GET", agreementPath(id), token)),
        "legal_text_not_approved",
        503,
      );
      for (const res of await bothDoors(app, id))
        expectRefusal(res, "legal_text_not_approved", 503);
      expect(outboxCount()).toBe(0);
      expect(s.adoptions.find(id)).toBeUndefined();
    });
  });
});
