/**
 * The Guardian's changes of a grant on REST (section 5.8 of the Charter): the four doors by which
 * the Guardian of a legal body narrows or revokes its agent's grant. Two serve the typed data to
 * sign and write nothing; two take the signed change and write it at once.
 *
 *  - `POST /legal-body-orders/:id/grant/narrowing-message` with `{ grant }`;
 *  - `POST /legal-body-orders/:id/grant/narrowing` with `{ grant, issuedAt, signature }`;
 *  - `POST /legal-body-orders/:id/grant/revocation-message`, with no body;
 *  - `POST /legal-body-orders/:id/grant/revocation` with `{ issuedAt, signature }`.
 *
 * The database is real (in memory), the server's clock is fixed by each test, and the chain is
 * never called: every member of the chain port throws. The Guardian's key is made by this run, so
 * every change is signed for real, as a wallet signs the served typed data. Every amount is a
 * made-up fixture; every name, company and filing number is an invention, and every other key is
 * one of anvil's published test accounts.
 */
import type Database from "better-sqlite3";
import { type Address, type Hex, getAddress, keccak256, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { type EmailOutbox, SqliteEmailOutbox } from "../../src/email/outbox";
import {
  GRANT_NARROWED_NOTICE_SUBJECT,
  GRANT_REVOKED_NOTICE_SUBJECT,
  POT_AFTER_NARROWING,
  POT_AFTER_REVOCATION,
  grantChangeNoticeEmail,
} from "../../src/email/templates/grantChangeNotice";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import { type Grant, type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import {
  buildGrantNarrowingMessage,
  buildGrantRevocationMessage,
  grantChangeDigest,
  grantChangeTypedDataWire,
} from "../../src/legalBody/grantChange";
import { GRANT_VERSIONS_MAX } from "../../src/legalBody/grantChangeDoors";
import { toGrantView } from "../../src/legalBody/grantDoors";
import { readGrantNotice } from "../../src/legalBody/grantNoticeLink";
import { type LegalBodyOrderDeps, createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { GRANT_CHANGE_STATEMENTS } from "../../src/legalBody/texts/grantChangeStatement";
import { CHARTER_LEGAL_TEXTS, octoberLegalTexts } from "../../src/legalBody/texts/sets";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import type {
  CharterGrantChangeRepository,
  CharterGrantChangeRow,
  GrantChangeAct,
} from "../../src/persistence/charterGrantChangeRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import { SqliteGrantNoticeLinkRepository } from "../../src/persistence/grantNoticeLinkRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteLegalBodyPotRepository } from "../../src/persistence/legalBodyPotRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  FACTORY,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A } from "../helpers/grantFixtures";
import {
  H,
  JWT_SECRET,
  type Json,
  type LegalBodyStores,
  NOTICE_APP_URL,
  NOTICE_POSTAL_ADDRESS,
  OTHER_FACTORY,
  answerOf,
  call,
  customerCompany,
  grantSafetyDepsOf,
  legalBodyOrderDeps,
  openLegalBodyStores,
  orderViewOf,
} from "../helpers/legalBodyFixtures";
import { notePot, potBody } from "../helpers/potFixtures";

/** The Guardian of every legal body here, whose key this run makes, so its changes are signed for
 *  real. A verified human. */
const keyed = privateKeyToAccount(generatePrivateKey());
/** anvil's published accounts #3 and #4: a stranger, a verified human; and a tenant holding a
 *  waiver. Test keys, never real wallets. */
const stranger = ANVIL_ACCOUNT_3;
const waived = ANVIL_ACCOUNT_4;
/** anvil's published account #1: a test key, signed in and never verified here. */
const unverified = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);

/** The server's clock: 2026-12-02T12:00:00Z, unless a test moves it. */
const NOW_MS = Date.parse("2026-12-02T12:00:00.000Z");
const NOW_S = NOW_MS / 1000;
const TODAY = "2026-12-02";
const YESTERDAY = "2026-12-01";

const ORDERS = "/legal-body-orders";
const narrowingMessagePath = (id: string) => `${ORDERS}/${id}/grant/narrowing-message`;
const narrowingPath = (id: string) => `${ORDERS}/${id}/grant/narrowing`;
const revocationMessagePath = (id: string) => `${ORDERS}/${id}/grant/revocation-message`;
const revocationPath = (id: string) => `${ORDERS}/${id}/grant/revocation`;
const grantPath = (id: string) => `${ORDERS}/${id}/grant`;

/** Grant A narrowed: only counterparties with an active legal body. */
const Y: GrantChoices = { ...A, counterparties: "active_legal_body" };
/** Y narrowed: buying capped at 400 in thirty days. */
const X: GrantChoices = {
  ...Y,
  acts: {
    ...Y.acts,
    buy: { allowed: true, perAct: 200, per30Days: 400, above: "guardian_signature" },
  },
};
/** Choices with every line not allowed. */
const NONE: GrantChoices = {
  acts: {
    provideServices: { allowed: false },
    acceptEngagement: { allowed: false },
    issueInvoice: { allowed: false },
    receivePayment: { allowed: false },
    buy: { allowed: false },
    pay: { allowed: false },
    engageContractor: { allowed: false },
  },
  heavyActs: {
    employ: { mode: "not_allowed" },
    borrow: { mode: "not_allowed" },
    guarantee: { mode: "not_allowed" },
    transferProperty: { mode: "not_allowed" },
  },
  counterparties: "anyone",
  endsOn: null,
};

const v1 = buildGrant(A, { number: 1, version: 1 });
const at = (choices: GrantChoices, version: number) => buildGrant(choices, { number: 1, version });

/** A signature of the one accepted shape, 65 bytes, that is nobody's signature of anything. */
const PLACEHOLDER = `0x${"ab".repeat(65)}` as Hex;

let nowMs: number;
let db: Database.Database;
let s: LegalBodyStores;
/** Every console line written in the test: the ops lines among them. */
let lines: string[];
let made = 0;
/** The account of each signer, opened by its sign-in before each test (`signInAs`). */
let keyedAccount: AccountId;
let strangerAccount: AccountId;
let waivedAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: { address: Address }) => (await signInAs(sessionDepsOf(db), who)).token;

beforeEach(async () => {
  nowMs = NOW_MS;
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  keyedAccount = (await signInAs(sessionDepsOf(db), keyed)).accountId;
  strangerAccount = (await signInAs(sessionDepsOf(db), stranger)).accountId;
  waivedAccount = (await signInAs(sessionDepsOf(db), waived)).accountId;
  recordHuman(s.store, keyedAccount, "grant-change-guardian", Date.now());
  recordHuman(s.store, strangerAccount, "grant-change-stranger", Date.now());
  recordHuman(s.store, waivedAccount, "grant-change-waived", Date.now(), "waiver");
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** The API over this test's database, its order doors those of a sandbox deployment on the Charter
 *  pair, on this test's clock, with room in every throttle, unless `over` says otherwise. */
function makeApp(over: Partial<LegalBodyOrderDeps> = {}) {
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
    legalBodyOrders: legalBodyOrderDeps(s, {
      texts: CHARTER_LEGAL_TEXTS,
      now: () => nowMs,
      ...over,
    }),
    apiKeys: new SqliteApiKeyStore(db),
    passkeys: new SqlitePasskeyStore(db),
    jobs: new SqliteJobRepository(db),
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

/** A legal body of the Guardian, created under the Charter with `grant` (A unless told otherwise),
 *  its order placed at `placedAtMs` (now unless told otherwise), `linked` unless told otherwise. */
function created(
  o: { grant?: GrantChoices; state?: "linked" | "deployed"; placedAtMs?: number } = {},
): LegalBodyRecord {
  return potBody(s, {
    tenant: keyed.address,
    account: keyedAccount,
    grant: structuredClone(o.grant ?? A),
    state: o.state,
    nowMs: o.placedAtMs ?? nowMs,
  });
}

/** A legal body of the Guardian created on the October pair, whose agreement takes no grant. */
const createdOnOctober = (): LegalBodyRecord =>
  potBody(s, { tenant: keyed.address, account: keyedAccount, nowMs: NOW_MS });

/** A draft of the Guardian, placed through the order's own domain function: on the Charter with
 *  grant A, or on the October pair. No legal body is created for it. */
function draft(on: "charter" | "october"): LegalBodyRecord {
  made += 1;
  const charter = on === "charter";
  const companyId = customerCompany(s, keyedAccount, {
    filingNumber: `TEST-GC${String(made).padStart(4, "0")}`,
    ...(charter ? { wordingVersion: CHARTER_LEGAL_TEXTS.declaration.version } : {}),
  });
  const view = createOrder(
    legalBodyOrderDeps(s, {
      texts: charter ? CHARTER_LEGAL_TEXTS : octoberLegalTexts(),
      now: () => nowMs,
    }),
    { accountId: keyedAccount, wallet: keyed.address },
    { companyId, ...(charter ? { grant: structuredClone(A) } : {}) },
  );
  const row = s.repo.findById(view.id);
  if (row === undefined) throw new Error("the draft is not stored");
  return row;
}

/** A Charter draft reserved for a link: its row names a body address, and no body is created. */
function reserved(): LegalBodyRecord {
  const row = draft("charter");
  const outcome = s.repo.reserve(row.legalBodyId, {
    agentId: String(9_000 + made),
    identityOwner: getAddress("0x00000000000000000000000000000000000a0002"),
    linkDigest: keccak256(toHex(`grant-change-link:${made}`)),
    linkDeadline: 1_900_000_000,
    linkSignature: "0x01",
    bodyAddress: getAddress(`0x${(0xc07000 + made).toString(16).padStart(40, "0")}`),
    observedAtBlock: 1,
    firstCheckAt: nowMs,
  });
  if (outcome !== "reserved") throw new Error(`reserve gave ${outcome}`);
  const found = s.repo.findById(row.legalBodyId);
  if (found === undefined) throw new Error("the reserved order vanished");
  return found;
}

const token = () => tokenOf(keyed);

async function post(app: App, path: string, body?: object, who = keyed) {
  return answerOf(await call(app, "POST", path, await tokenOf(who), body));
}

/** The narrowing message served for `choices`, signed as it arrives by `signer` (the Guardian
 *  unless told otherwise): the acting door's body, and what the message door answered. */
async function servedNarrowing(
  app: App,
  id: string,
  choices: unknown,
  signer = keyed,
): Promise<{ body: { grant: unknown; issuedAt: string; signature: Hex }; served: Json }> {
  const served = await post(app, narrowingMessagePath(id), { grant: choices });
  expect(served.status, JSON.stringify(served.body)).toBe(200);
  return {
    body: {
      grant: choices,
      issuedAt: served.body.issuedAt,
      signature: (await signer.signTypedData(served.body.typedData)) as Hex,
    },
    served: served.body,
  };
}

/** The revocation message served now, signed as it arrives by `signer`. */
async function servedRevocation(
  app: App,
  id: string,
  signer = keyed,
): Promise<{ body: { issuedAt: string; signature: Hex }; served: Json }> {
  const served = await post(app, revocationMessagePath(id));
  expect(served.status, JSON.stringify(served.body)).toBe(200);
  return {
    body: {
      issuedAt: served.body.issuedAt,
      signature: (await signer.signTypedData(served.body.typedData)) as Hex,
    },
    served: served.body,
  };
}

/** A narrowing through both doors: the message served, signed and posted. */
async function narrowed(app: App, id: string, choices: GrantChoices) {
  const { body } = await servedNarrowing(app, id, choices);
  const res = await post(app, narrowingPath(id), body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { body, answer: res.body };
}

/** A revocation through both doors. */
async function revoked(app: App, id: string) {
  const { body } = await servedRevocation(app, id);
  const res = await post(app, revocationPath(id), body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { body, answer: res.body };
}

/** A REST refusal: the house envelope, with the code's fixed sentence and its details, if any. */
const refused = (status: number, code: string, details?: unknown) => ({
  status,
  body: {
    error: {
      code,
      message: LEGAL_BODY_SENTENCES[code],
      ...(details === undefined ? {} : { details }),
    },
  },
});

/** Every grant row, change row and event: to show that a call wrote nothing. */
const snapshot = () => ({
  grants: db
    .prepare("SELECT * FROM charter_grants ORDER BY legal_body_id, grant_number, grant_version")
    .all(),
  changes: db
    .prepare(
      "SELECT * FROM charter_grant_changes ORDER BY legal_body_id, grant_number, from_version",
    )
    .all(),
  events: db.prepare("SELECT * FROM legal_body_events ORDER BY id").all(),
});

/** The note the reader of the factory's changes writes on an order once the factory completes a
 *  change of its Guardian Wallet (`changeNotices.ts`), for the transaction numbered `n`. */
const noteGuardianChanged = (id: string, n = 1) =>
  s.repo.recordEvent(id, "note", "system", null, {
    act: "chain_change",
    kind: "guardian_changed",
    txHash: keccak256(toHex(`guardian-changed:${n}`)),
  });

/** The ops lines of `name` written so far, parsed. */
const opsLines = (name: string) =>
  lines
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .filter((line) => line.opslog === name);

/** The two narrowing doors' requests for `choices`. The acting door carries a placeholder
 *  signature: any refusal before the signature is read. */
const narrowingDoors = (id: string, choices: unknown) => [
  { path: narrowingMessagePath(id), body: { grant: choices } },
  {
    path: narrowingPath(id),
    body: { grant: choices, issuedAt: String(NOW_S), signature: PLACEHOLDER },
  },
];
/** The two revocation doors' requests, the acting door's with a placeholder signature. */
const revocationDoors = (id: string) => [
  { path: revocationMessagePath(id), body: undefined },
  { path: revocationPath(id), body: { issuedAt: String(NOW_S), signature: PLACEHOLDER } },
];
/** The four doors' requests, each with a body that passes every check but the one under test. */
const fourDoors = (id: string) => [...narrowingDoors(id, Y), ...revocationDoors(id)];

async function expectEachRefused(
  app: App,
  doors: { path: string; body: object | undefined }[],
  expected: ReturnType<typeof refused>,
) {
  for (const door of doors)
    expect(await post(app, door.path, door.body), door.path).toMatchObject(expected);
}

// ── A narrowing ──────────────────────────────────────────────────────────────────────────────

describe("a narrowing, end to end", () => {
  test("the message door serves the typed data, both versions and the narrower lines, and writes nothing; the signed narrowing is written at once; a second narrowing narrows version 2", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const before = snapshot();

    const served = await post(app, narrowingMessagePath(id), { grant: Y });
    expect(served.status).toBe(200);
    expect(Object.keys(served.body).sort()).toEqual([
      "from",
      "issuedAt",
      "narrower",
      "to",
      "typedData",
    ]);
    const v2 = at(Y, 2);
    const message = buildGrantNarrowingMessage({
      legalBody: row.bodyAddress as Address,
      // The legal body's public id, as both public lookups serve it: never its row's id.
      publicId: row.publicId,
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      toDigest: v2.digest,
      guardian: keyed.address,
      issuedAt: BigInt(NOW_S),
    });
    expect(served.body).toEqual({
      typedData: JSON.parse(JSON.stringify(grantChangeTypedDataWire(CHAIN_ID, FACTORY, message))),
      issuedAt: String(NOW_S),
      from: toGrantView(v1),
      to: toGrantView(v2),
      narrower: ["counterparties"],
    });
    expect(served.body.typedData.message.statement).toBe(GRANT_CHANGE_STATEMENTS.narrowed);
    // The legal body is named by its public id; its row's id is in nothing the Guardian signs.
    expect(served.body.typedData.message.publicId).toBe(row.publicId);
    expect(JSON.stringify(served.body.typedData)).not.toContain(id);
    expect(snapshot()).toEqual(before);

    const signature = (await keyed.signTypedData(served.body.typedData)) as Hex;
    const res = await post(app, narrowingPath(id), {
      grant: Y,
      issuedAt: served.body.issuedAt,
      signature,
    });
    expect(res).toMatchObject({ status: 200 });
    expect(res.body).toEqual({ grant: toGrantView(v2), changedAt: NOW_S });

    // From that second, the order's grant door serves version 2.
    expect(await answerOf(await call(app, "GET", grantPath(id), await token()))).toMatchObject({
      status: 200,
      body: { grant: toGrantView(v2), revokedAt: null },
    });
    // The change as stored: the Guardian's signed act, and the time it was written.
    expect(s.grantChanges.list(id)).toEqual([
      {
        legalBodyId: id,
        grantNumber: 1,
        fromVersion: 1,
        kind: "narrowed",
        fromDigest: v1.digest,
        toDigest: v2.digest,
        guardian: keyed.address.toLowerCase() as Address,
        signer: { kind: "key", key: keyed.address.toLowerCase() as Address },
        issuedAt: NOW_S,
        signature: signature.toLowerCase() as Hex,
        signedDigest: grantChangeDigest(CHAIN_ID, FACTORY, message),
        statement: GRANT_CHANGE_STATEMENTS.narrowed,
        changedAt: NOW_S,
      } satisfies CharterGrantChangeRow,
    ]);
    // The Guardian's note in the event log, and one ops line: ids, numbers, versions, digests.
    expect(
      s.repo
        .listEvents(id)
        .filter((e) => e.kind === "note")
        .map((e) => e.detail)
        .filter((detail) => String((detail as { act?: unknown }).act).startsWith("grant_")),
    ).toEqual([
      { act: "grant_narrowed", grantNumber: 1, fromVersion: 1, toVersion: 2, toDigest: v2.digest },
    ]);
    expect(opsLines("legal_body_grant_narrowed")).toEqual([
      {
        opslog: "legal_body_grant_narrowed",
        at: expect.any(String),
        legalBodyId: id,
        grantNumber: 1,
        fromVersion: 1,
        toVersion: 2,
        fromDigest: v1.digest,
        toDigest: v2.digest,
      },
    ]);

    // A second narrowing, a few seconds on, narrows version 2 into version 3.
    nowMs += 5_000;
    const v3 = at(X, 3);
    const second = await servedNarrowing(app, id, X);
    expect(second.served).toMatchObject({
      issuedAt: String(NOW_S + 5),
      from: toGrantView(v2),
      to: toGrantView(v3),
      narrower: ["acts.buy"],
    });
    expect(second.served.typedData.message).toMatchObject({
      fromVersion: 2,
      fromDigest: v2.digest,
      toVersion: 3,
      toDigest: v3.digest,
    });
    expect(await post(app, narrowingPath(id), second.body)).toMatchObject({
      status: 200,
      body: { grant: toGrantView(v3), changedAt: NOW_S + 5 },
    });
    expect(await answerOf(await call(app, "GET", grantPath(id), await token()))).toMatchObject({
      status: 200,
      body: { grant: toGrantView(v3), revokedAt: null },
    });
    expect(s.grantChanges.list(id).map((c) => [c.kind, c.fromVersion, c.toDigest])).toEqual([
      ["narrowed", 1, v2.digest],
      ["narrowed", 2, v3.digest],
    ]);
  });
});

// ── A revocation ─────────────────────────────────────────────────────────────────────────────

describe("a revocation, end to end", () => {
  test("the message door serves the typed data and the grant as it stands; the signed revocation is written at once, and every door then answers grant_revoked", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const before = snapshot();

    const served = await post(app, revocationMessagePath(id));
    expect(served.status).toBe(200);
    expect(Object.keys(served.body).sort()).toEqual(["from", "issuedAt", "typedData"]);
    const message = buildGrantRevocationMessage({
      legalBody: row.bodyAddress as Address,
      // The legal body's public id, as both public lookups serve it: never its row's id.
      publicId: row.publicId,
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      guardian: keyed.address,
      issuedAt: BigInt(NOW_S),
    });
    expect(served.body).toEqual({
      typedData: JSON.parse(JSON.stringify(grantChangeTypedDataWire(CHAIN_ID, FACTORY, message))),
      issuedAt: String(NOW_S),
      from: toGrantView(v1),
    });
    expect(served.body.typedData.message.statement).toBe(GRANT_CHANGE_STATEMENTS.revoked);
    // The legal body is named by its public id; its row's id is in nothing the Guardian signs.
    expect(served.body.typedData.message.publicId).toBe(row.publicId);
    expect(JSON.stringify(served.body.typedData)).not.toContain(id);
    expect(snapshot()).toEqual(before);

    const signature = (await keyed.signTypedData(served.body.typedData)) as Hex;
    const res = await post(app, revocationPath(id), { issuedAt: served.body.issuedAt, signature });
    expect(res).toMatchObject({ status: 200 });
    expect(res.body).toEqual({ revokedAt: NOW_S });

    expect(await answerOf(await call(app, "GET", grantPath(id), await token()))).toMatchObject({
      status: 200,
      body: { grant: toGrantView(v1), revokedAt: NOW_S },
    });
    expect(s.grantChanges.list(id)).toEqual([
      {
        legalBodyId: id,
        grantNumber: 1,
        fromVersion: 1,
        kind: "revoked",
        fromDigest: v1.digest,
        toDigest: null,
        guardian: keyed.address.toLowerCase() as Address,
        signer: { kind: "key", key: keyed.address.toLowerCase() as Address },
        issuedAt: NOW_S,
        signature: signature.toLowerCase() as Hex,
        signedDigest: grantChangeDigest(CHAIN_ID, FACTORY, message),
        statement: GRANT_CHANGE_STATEMENTS.revoked,
        changedAt: NOW_S,
      } satisfies CharterGrantChangeRow,
    ]);
    expect(
      s.repo
        .listEvents(id)
        .filter((e) => e.kind === "note")
        .map((e) => e.detail)
        .filter((detail) => String((detail as { act?: unknown }).act).startsWith("grant_")),
    ).toEqual([{ act: "grant_revoked", grantNumber: 1, fromVersion: 1 }]);
    expect(opsLines("legal_body_grant_revoked")).toEqual([
      {
        opslog: "legal_body_grant_revoked",
        at: expect.any(String),
        legalBodyId: id,
        grantNumber: 1,
        fromVersion: 1,
        fromDigest: v1.digest,
      },
    ]);

    // A revoked grant takes no further change: the four doors answer 409 grant_revoked.
    const after = snapshot();
    await expectEachRefused(app, fourDoors(id), refused(409, "grant_revoked"));
    expect(snapshot()).toEqual(after);
  });

  test("a narrowed grant is revoked as it stands: the revocation names its latest version", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    await narrowed(app, id, Y);
    nowMs += 1_000;
    const { served, body } = await servedRevocation(app, id);
    expect(served.from).toEqual(toGrantView(at(Y, 2)));
    expect(served.typedData.message).toMatchObject({
      fromVersion: 2,
      fromDigest: at(Y, 2).digest,
    });
    expect(await post(app, revocationPath(id), body)).toMatchObject({
      status: 200,
      body: { revokedAt: NOW_S + 1 },
    });
    expect(await answerOf(await call(app, "GET", grantPath(id), await token()))).toMatchObject({
      status: 200,
      body: { grant: toGrantView(at(Y, 2)), revokedAt: NOW_S + 1 },
    });
  });
});

// ── The time a change is written at ──────────────────────────────────────────────────────────

describe("the time of a change: the server's clock read right before the write", () => {
  /**
   * Once armed, the next read of the grant's changes moves the server's clock 601 seconds on: a
   * read the acting door makes after it read its clock at its start (the lineage, step 3), before
   * its write. 601 seconds is past the signature's window (600 by default), so a door that checked
   * the window at the moved clock would refuse the post as expired.
   */
  function clockMovesInsideTheDoor(): { arm(): void } {
    let armed = false;
    const list = s.grantChanges.list.bind(s.grantChanges);
    vi.spyOn(s.grantChanges, "list").mockImplementation((legalBodyId) => {
      if (armed) {
        armed = false;
        nowMs += 601_000;
      }
      return list(legalBodyId);
    });
    return {
      arm: () => {
        armed = true;
      },
    };
  }

  test("a narrowing is written at the clock read before its write; the signature's window is the clock at the post's arrival", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const moves = clockMovesInsideTheDoor();
    const { body } = await servedNarrowing(app, id, Y);
    moves.arm();
    const res = await post(app, narrowingPath(id), body);
    expect(res).toMatchObject({ status: 200, body: { changedAt: NOW_S + 601 } });
    expect(s.grantChanges.list(id).map((change) => change.changedAt)).toEqual([NOW_S + 601]);
    expect(s.grantChanges.latestChangedAt(id)).toBe(NOW_S + 601);
  });

  test("a revocation is written at the clock read before its write; the signature's window is the clock at the post's arrival", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const moves = clockMovesInsideTheDoor();
    const { body } = await servedRevocation(app, id);
    moves.arm();
    const res = await post(app, revocationPath(id), body);
    expect(res).toMatchObject({ status: 200, body: { revokedAt: NOW_S + 601 } });
    expect(s.grantChanges.list(id).map((change) => change.changedAt)).toEqual([NOW_S + 601]);
  });
});

// ── A re-post ────────────────────────────────────────────────────────────────────────────────

describe("a second post of a change already applied", () => {
  test("a narrowing posted again answers the first answer and writes nothing, after its window, and after the grant changed again", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const first = await narrowed(app, id, Y);
    expect(first.answer).toEqual({ grant: toGrantView(at(Y, 2)), changedAt: NOW_S });
    const once = snapshot();

    expect(await post(app, narrowingPath(id), first.body)).toEqual(
      expect.objectContaining({ status: 200, body: first.answer }),
    );
    // Past the window: the stored answer all the same.
    nowMs += 601_000;
    expect(await post(app, narrowingPath(id), first.body)).toEqual(
      expect.objectContaining({ status: 200, body: first.answer }),
    );
    expect(snapshot()).toEqual(once);
    expect(opsLines("legal_body_grant_narrowed")).toHaveLength(1);

    // The grant narrowed again and revoked since: still the first answer, and nothing written.
    await narrowed(app, id, X);
    await revoked(app, id);
    const later = snapshot();
    expect(await post(app, narrowingPath(id), first.body)).toEqual(
      expect.objectContaining({ status: 200, body: first.answer }),
    );
    expect(snapshot()).toEqual(later);
  });

  test("a revocation posted again answers its time and writes nothing, after its window too", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const first = await revoked(app, id);
    expect(first.answer).toEqual({ revokedAt: NOW_S });
    const once = snapshot();

    expect(await post(app, revocationPath(id), first.body)).toEqual(
      expect.objectContaining({ status: 200, body: { revokedAt: NOW_S } }),
    );
    nowMs += 3_600_000;
    expect(await post(app, revocationPath(id), first.body)).toEqual(
      expect.objectContaining({ status: 200, body: { revokedAt: NOW_S } }),
    );
    expect(snapshot()).toEqual(once);
    expect(opsLines("legal_body_grant_revoked")).toHaveLength(1);
  });

  test("the same signature with other inputs is no second post: it is checked as a new change", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const first = await narrowed(app, id, Y);
    const once = snapshot();
    // Other choices under the first signature: narrower than version 2, so the signature is read,
    // and it is no signature of a narrowing into these choices.
    expect(await post(app, narrowingPath(id), { ...first.body, grant: X })).toMatchObject(
      refused(400, "grant_change_not_valid"),
    );
    // Another time under the first signature, the first choices: the grant as it stands.
    expect(
      await post(app, narrowingPath(id), {
        ...first.body,
        issuedAt: String(Number(first.body.issuedAt) + 1),
      }),
    ).toMatchObject(refused(409, "grant_change_same"));
    // A revocation under the narrowing's signature.
    expect(
      await post(app, revocationPath(id), {
        issuedAt: first.body.issuedAt,
        signature: first.body.signature,
      }),
    ).toMatchObject(refused(400, "grant_change_not_valid"));
    expect(snapshot()).toEqual(once);
  });
});

// ── A change of a version that changed meanwhile ─────────────────────────────────────────────

describe("a change of a version already changed", () => {
  test("a narrowing message made for version 1, posted after version 2 exists, is 409 grant_changed_meanwhile, and nothing is written", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const stale = await servedNarrowing(app, id, X);
    expect(stale.served.typedData.message.fromVersion).toBe(1);
    await narrowed(app, id, Y);
    const once = snapshot();

    expect(await post(app, narrowingPath(id), stale.body)).toMatchObject(
      refused(409, "grant_changed_meanwhile"),
    );
    expect(snapshot()).toEqual(once);
  });

  test("a revocation message made for version 1, posted after version 2 exists, is 409 grant_changed_meanwhile, and nothing is written", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const stale = await servedRevocation(app, id);
    await narrowed(app, id, Y);
    const once = snapshot();

    expect(await post(app, revocationPath(id), stale.body)).toMatchObject(
      refused(409, "grant_changed_meanwhile"),
    );
    expect(snapshot()).toEqual(once);
  });

  test("of two narrowings of version 1 into the same choices, signed a second apart, the second is written; the first, posted after, meets the grant as it now stands and is 409 grant_change_same, and nothing more is written", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const first = await servedNarrowing(app, id, Y);
    nowMs += 1_000;
    const second = await servedNarrowing(app, id, Y);
    expect(first.served.typedData.message.fromVersion).toBe(1);
    expect(second.served.typedData.message.fromVersion).toBe(1);
    expect(second.body.signature).not.toBe(first.body.signature);
    expect(await post(app, narrowingPath(id), second.body)).toMatchObject({
      status: 200,
      body: { grant: toGrantView(at(Y, 2)), changedAt: NOW_S + 1 },
    });
    const once = snapshot();

    expect(await post(app, narrowingPath(id), first.body)).toMatchObject(
      refused(409, "grant_change_same"),
    );
    expect(snapshot()).toEqual(once);
    expect(opsLines("legal_body_grant_narrowed")).toHaveLength(1);
  });

  test("a narrowing message made for version 1, posted after the grant was revoked, is 409 grant_revoked, and nothing is written", async () => {
    const row = created();
    const app = makeApp();
    const id = row.legalBodyId;
    const stale = await servedNarrowing(app, id, Y);
    expect(stale.served.typedData.message.fromVersion).toBe(1);
    await revoked(app, id);
    const once = snapshot();

    expect(await post(app, narrowingPath(id), stale.body)).toMatchObject(
      refused(409, "grant_revoked"),
    );
    expect(snapshot()).toEqual(once);
    expect(opsLines("legal_body_grant_narrowed")).toEqual([]);
  });

  /** The change store, whose `narrow` and `revoke` first run `meanwhile`: another request's write
   *  landing between this door's read and its own write. */
  function racing(meanwhile: {
    narrow?: (legalBodyId: string, grant: Grant, change: GrantChangeAct) => void;
    revoke?: (legalBodyId: string, change: GrantChangeAct) => void;
  }): CharterGrantChangeRepository {
    const real = s.grantChanges;
    return {
      list: (id) => real.list(id),
      latestChangedAt: (id) => real.latestChangedAt(id),
      findBySignedDigest: (id, digest) => real.findBySignedDigest(id, digest),
      narrow: (id, grant, change) => {
        meanwhile.narrow?.(id, grant, change);
        return real.narrow(id, grant, change);
      },
      revoke: (id, change) => {
        meanwhile.revoke?.(id, change);
        return real.revoke(id, change);
      },
    };
  }

  test("another narrowing written between the read and the write is 409 grant_changed_meanwhile, and this one is not written", async () => {
    const row = created();
    const id = row.legalBodyId;
    // The other request's change, signed now and written when this door is about to write.
    let writeOther = (): void => {
      throw new Error("the other change was not signed");
    };
    await signedChange(
      {
        narrow: (bodyId, grant, act) => {
          writeOther = () => {
            s.grantChanges.narrow(bodyId, grant, act);
          };
          return undefined as never;
        },
        revoke: () => {
          throw new Error("not a revocation");
        },
      },
      row,
      v1,
      at(Y, 2),
      { signer: keyed, issuedAt: NOW_S, changedAt: NOW_S },
    );
    const app = makeApp({ grantChanges: racing({ narrow: () => writeOther() }) });
    const { body } = await servedNarrowing(app, id, X);

    expect(await post(app, narrowingPath(id), body)).toMatchObject(
      refused(409, "grant_changed_meanwhile"),
    );
    // The other change alone: version 2 is Y, and X was never written.
    expect(s.grants.list(id).map((r) => r.digest)).toEqual([v1.digest, at(Y, 2).digest]);
    expect(opsLines("legal_body_grant_narrowed")).toEqual([]);
  });

  test("the same change written meanwhile by a first post is answered as that post was", async () => {
    const row = created();
    const id = row.legalBodyId;
    const app = makeApp({
      grantChanges: racing({
        narrow: (bodyId, grant, change) => {
          s.grantChanges.narrow(bodyId, grant, change);
        },
        revoke: (bodyId, change) => {
          s.grantChanges.revoke(bodyId, change);
        },
      }),
    });
    const narrowing = await servedNarrowing(app, id, Y);
    expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject({
      status: 200,
      body: { grant: toGrantView(at(Y, 2)), changedAt: NOW_S },
    });
    nowMs += 1_000;
    const revocation = await servedRevocation(app, id);
    expect(await post(app, revocationPath(id), revocation.body)).toMatchObject({
      status: 200,
      body: { revokedAt: NOW_S + 1 },
    });
    expect(s.grantChanges.list(id).map((c) => c.kind)).toEqual(["narrowed", "revoked"]);
  });
});

// ── Each refusal, in its order ───────────────────────────────────────────────────────────────

describe("each refusal, in its order, on a message door and its acting door alike", () => {
  test("1. an order with no grant row is 409 grant_none: an order on the October texts, created or not", async () => {
    const app = makeApp();
    for (const row of [createdOnOctober(), draft("october")]) {
      const before = snapshot();
      await expectEachRefused(app, fourDoors(row.legalBodyId), refused(409, "grant_none"));
      expect(snapshot()).toEqual(before);
    }
  });

  test("2. an order whose legal body was not created is 409 legal_body_not_created: a draft, and an order reserved for its link", async () => {
    const app = makeApp();
    const rows = [draft("charter"), reserved()];
    expect(rows[1]?.bodyAddress).not.toBeNull();
    for (const row of rows) {
      const before = snapshot();
      await expectEachRefused(
        app,
        fourDoors(row.legalBodyId),
        refused(409, "legal_body_not_created"),
      );
      expect(snapshot()).toEqual(before);
    }
  });

  test("3. a lineage that does not check is 500 grant_unreadable, after one error line, before a revocation is read", async () => {
    const row = created();
    // A revocation written through the repository, with a signature that is nobody's.
    s.grantChanges.revoke(row.legalBodyId, {
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      guardian: keyed.address,
      signer: { kind: "key", key: keyed.address },
      issuedAt: NOW_S,
      signature: PLACEHOLDER,
      signedDigest: H("5"),
      statement: GRANT_CHANGE_STATEMENTS.revoked,
      changedAt: NOW_S,
    });
    lines = [];
    const app = makeApp();
    await expectEachRefused(app, fourDoors(row.legalBodyId), refused(500, "grant_unreadable"));
    expect(opsLines("legal_body_grant_unverifiable")).toEqual(
      Array.from({ length: 4 }, () => ({
        opslog: "legal_body_grant_unverifiable",
        at: expect.any(String),
        level: "error",
        legalBodyId: row.legalBodyId,
        reason: "change_not_signed",
      })),
    );
  });

  test("4. a revoked grant is 409 grant_revoked, before its end is read", async () => {
    // Placed on 20 November, its last day 30 November: ended by the server's clock.
    const row = created({
      grant: { ...A, endsOn: "2026-11-30" },
      placedAtMs: NOW_MS - 12 * 86_400_000,
    });
    await signedChange(s.grantChanges, row, at({ ...A, endsOn: "2026-11-30" }, 1), null, {
      signer: keyed,
      issuedAt: NOW_S - 60,
      changedAt: NOW_S - 30,
    });
    await expectEachRefused(makeApp(), fourDoors(row.legalBodyId), refused(409, "grant_revoked"));
  });

  test("5. a grant whose last day is over is 409 grant_ended on the narrowing doors, before the new choices are read; it is still revoked", async () => {
    const ending = { ...A, endsOn: "2026-11-30" };
    const row = created({ grant: ending, placedAtMs: NOW_MS - 12 * 86_400_000 });
    const id = row.legalBodyId;
    // The last second of its last day: not over, and a narrowing message is served.
    nowMs = Date.parse("2026-11-30T23:59:59.000Z");
    const app = makeApp();
    expect(
      (await post(app, narrowingMessagePath(id), { grant: { ...Y, endsOn: "2026-11-30" } })).status,
    ).toBe(200);
    // The first second after it: over.
    nowMs = Date.parse("2026-12-01T00:00:00.000Z");
    await expectEachRefused(
      app,
      narrowingDoors(id, { ...Y, endsOn: "2026-11-30" }),
      refused(409, "grant_ended"),
    );
    // Before the choices: choices that are not a grant at all are refused the same.
    await expectEachRefused(app, narrowingDoors(id, "not a grant"), refused(409, "grant_ended"));
    // A revocation of an ended grant is taken.
    expect((await revoked(app, id)).answer).toEqual({ revokedAt: nowMs / 1000 });
  });

  describe("6. the new choices, in this order", () => {
    test("their shape: 400 grant_not_valid with its problems, the order's own rule of an end after today aside", async () => {
      const id = created().legalBodyId;
      const app = makeApp();
      const badAmount = { ...Y, acts: { ...Y.acts, buy: { ...Y.acts.buy, perAct: "200" } } };
      await expectEachRefused(
        app,
        narrowingDoors(id, badAmount),
        refused(400, "grant_not_valid", [
          {
            field: "acts.buy.perAct",
            problem: "must be a whole number of US dollars from 1 to 1,000,000,000",
          },
        ]),
      );
      for (const absent of [undefined, null])
        await expectEachRefused(
          app,
          narrowingDoors(id, absent),
          refused(400, "grant_not_valid", [{ field: "grant", problem: "must be an object" }]),
        );
      // Choices that allow nothing AND break a rule of the shape: the shape is answered.
      await expectEachRefused(
        app,
        narrowingDoors(id, { ...NONE, counterparties: "nobody" }),
        refused(400, "grant_not_valid", [
          { field: "counterparties", problem: "must be anyone or active_legal_body" },
        ]),
      );
    });

    test("choices that allow nothing: 409 grant_change_allows_nothing, the revocation's to make", async () => {
      const id = created().legalBodyId;
      await expectEachRefused(
        makeApp(),
        narrowingDoors(id, NONE),
        refused(409, "grant_change_allows_nothing"),
      );
      expect(LEGAL_BODY_SENTENCES.grant_change_allows_nothing).toContain(
        "To allow nothing, revoke the grant.",
      );
    });

    test("what the product offers: 400 grant_not_valid, before the change is compared", async () => {
      const id = created().legalBodyId;
      // Employing alone: not offered, and wider too; the offer is answered.
      const employAlone = {
        ...Y,
        heavyActs: { ...Y.heavyActs, employ: { mode: "alone", perAct: 10 } },
      };
      await expectEachRefused(
        makeApp(),
        narrowingDoors(id, employAlone),
        refused(400, "grant_not_valid", [
          { field: "heavyActs.employ.mode", problem: "must be not_allowed or guardian_signature" },
        ]),
      );
    });

    test("choices that are the grant as it stands: 409 grant_change_same", async () => {
      const id = created().legalBodyId;
      await expectEachRefused(makeApp(), narrowingDoors(id, A), refused(409, "grant_change_same"));
    });

    test("any wider line: 409 grant_change_not_narrower with the wider lines, a change that narrows another line too included", async () => {
      const id = created().legalBodyId;
      const app = makeApp();
      const mixed = {
        ...Y,
        acts: {
          ...Y.acts,
          buy: { allowed: true, perAct: 200, per30Days: 2000, above: "guardian_signature" },
        },
        endsOn: null,
      };
      await expectEachRefused(
        app,
        narrowingDoors(id, mixed),
        refused(409, "grant_change_not_narrower", { wider: ["acts.buy"] }),
      );
      const twoWider = {
        ...A,
        acts: {
          ...A.acts,
          pay: { allowed: true, perAct: 300, per30Days: 1000, above: "not_allowed" },
        },
        heavyActs: { ...A.heavyActs, borrow: { mode: "guardian_signature" } },
      };
      await expectEachRefused(
        app,
        narrowingDoors(id, twoWider),
        refused(409, "grant_change_not_narrower", { wider: ["acts.pay", "heavyActs.borrow"] }),
      );
    });

    test("a changed end must be today (UTC) or a later day: an earlier day is 400 grant_not_valid with the end's problem; today is taken", async () => {
      const id = created().legalBodyId;
      const app = makeApp();
      await expectEachRefused(
        app,
        narrowingDoors(id, { ...A, endsOn: YESTERDAY }),
        refused(400, "grant_not_valid", [
          { field: "endsOn", problem: "must be today (UTC) or a later day" },
        ]),
      );
      const { answer } = await narrowed(app, id, { ...A, endsOn: TODAY });
      expect(answer.grant.choices.endsOn).toBe(TODAY);
    });

    test("an end that does not change is never refused, though the order's own rule would refuse it", async () => {
      // Placed yesterday, its last day today.
      const endsToday = { ...A, endsOn: TODAY };
      const row = created({ grant: endsToday, placedAtMs: NOW_MS - 86_400_000 });
      const app = makeApp();
      // The order's rule: an end after today.
      const preview = await post(app, `${ORDERS}/grant-preview`, { grant: endsToday });
      expect(preview).toMatchObject(
        refused(400, "grant_not_valid", [
          { field: "endsOn", problem: "must be after today (UTC)" },
        ]),
      );
      const { answer } = await narrowed(app, row.legalBodyId, {
        ...endsToday,
        counterparties: "active_legal_body",
      });
      expect(answer.grant.choices).toEqual({ ...Y, endsOn: TODAY });
    });
  });

  describe("7. the signature, on the acting doors", () => {
    test("a message issued past the window, or too far ahead, is 400 grant_change_expired", async () => {
      const id = created().legalBodyId;
      const app = makeApp();
      const narrowing = await servedNarrowing(app, id, Y);
      const revocation = await servedRevocation(app, id);
      nowMs += 601_000;
      expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject(
        refused(400, "grant_change_expired"),
      );
      expect(await post(app, revocationPath(id), revocation.body)).toMatchObject(
        refused(400, "grant_change_expired"),
      );
      // Ahead of the clock by more than 60 seconds.
      nowMs = NOW_MS - 61_000;
      expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject(
        refused(400, "grant_change_expired"),
      );
      expect(await post(app, revocationPath(id), revocation.body)).toMatchObject(
        refused(400, "grant_change_expired"),
      );
      expect(s.grantChanges.list(id)).toEqual([]);
    });

    test("a signature that is not the Guardian's of the message served is 400 grant_change_not_valid", async () => {
      const id = created().legalBodyId;
      const app = makeApp();
      const byStranger = await servedNarrowing(app, id, Y, stranger);
      const revokedByStranger = await servedRevocation(app, id, stranger);
      const good = await servedNarrowing(app, id, Y);
      const bodies = [
        { path: narrowingPath(id), body: byStranger.body },
        { path: revocationPath(id), body: revokedByStranger.body },
        { path: narrowingPath(id), body: { ...good.body, signature: PLACEHOLDER } },
        { path: narrowingPath(id), body: { ...good.body, signature: "0x1234" } },
        { path: narrowingPath(id), body: { ...good.body, signature: undefined } },
        { path: narrowingPath(id), body: { ...good.body, issuedAt: `0${good.body.issuedAt}` } },
        { path: narrowingPath(id), body: { ...good.body, issuedAt: Number(good.body.issuedAt) } },
        { path: revocationPath(id), body: { signature: good.body.signature } },
      ];
      for (const { path, body } of bodies)
        expect(await post(app, path, body), JSON.stringify(body)).toMatchObject(
          refused(400, "grant_change_not_valid"),
        );
      expect(s.grantChanges.list(id)).toEqual([]);
    });
  });
});

// ── The limit on versions ────────────────────────────────────────────────────────────────────

describe("at most GRANT_VERSIONS_MAX versions of one grant", () => {
  /** Grant A with the amount per act of providing services lowered by `k`: each version here
   *  lowers it by one. */
  const lowered = (k: number): GrantChoices => ({
    ...A,
    acts: {
      ...A.acts,
      provideServices: { allowed: true, perAct: 2000 - k, above: "guardian_signature" },
    },
  });
  /** Version `version` of the grant here: grant A for version 1. */
  const versionOf = (version: number) => (version === 1 ? v1 : at(lowered(version - 1), version));

  /** A legal body of the Guardian whose grant stands at `version`: `version - 1` narrowings written
   *  through the repository, each signed with the Guardian's key, each lowering one amount by one. */
  async function narrowedTo(version: number): Promise<LegalBodyRecord> {
    const row = created();
    for (let from = 1; from < version; from += 1)
      await signedChange(s.grantChanges, row, versionOf(from), versionOf(from + 1), {
        signer: keyed,
        issuedAt: NOW_S - 200 + from,
        changedAt: NOW_S - 200 + from,
      });
    return row;
  }

  test("the limit is 50 versions", () => {
    expect(GRANT_VERSIONS_MAX).toBe(50);
  });

  test("a grant at version 50 is refused on both narrowing doors, 409 grant_versions_exhausted, with nothing written; the revocation doors still take it, and the reader reads every version", async () => {
    const row = await narrowedTo(GRANT_VERSIONS_MAX);
    const app = makeApp();
    const id = row.legalBodyId;
    expect(s.grants.list(id)).toHaveLength(GRANT_VERSIONS_MAX);
    const before = snapshot();

    // A narrowing that would be taken but for the limit: one dollar less again.
    await expectEachRefused(
      app,
      narrowingDoors(id, lowered(GRANT_VERSIONS_MAX)),
      refused(409, "grant_versions_exhausted"),
    );
    expect(snapshot()).toEqual(before);
    expect(opsLines("legal_body_grant_narrowed")).toEqual([]);

    // The revocation is taken, of version 50.
    const revocation = await servedRevocation(app, id);
    expect(revocation.served.from.version).toBe(GRANT_VERSIONS_MAX);
    expect(await post(app, revocationPath(id), revocation.body)).toMatchObject({
      status: 200,
      body: { revokedAt: NOW_S },
    });
    expect(s.grantChanges.list(id).at(-1)).toMatchObject({
      kind: "revoked",
      fromVersion: GRANT_VERSIONS_MAX,
    });
    // The reader applies no limit: the order's grant door reads the whole lineage.
    expect(await answerOf(await call(app, "GET", grantPath(id), await token()))).toMatchObject({
      status: 200,
      body: { grant: { version: GRANT_VERSIONS_MAX }, revokedAt: NOW_S },
    });
  });

  test("a grant at version 49 is narrowed once more, to version 50; that narrowing posted again is answered as it was, the limit read after it; the next narrowing is 409 grant_versions_exhausted", async () => {
    const row = await narrowedTo(GRANT_VERSIONS_MAX - 1);
    const app = makeApp();
    const id = row.legalBodyId;

    const last = await narrowed(app, id, lowered(GRANT_VERSIONS_MAX - 1));
    expect(last.answer).toEqual({
      grant: toGrantView(versionOf(GRANT_VERSIONS_MAX)),
      changedAt: NOW_S,
    });
    const once = snapshot();
    expect(await post(app, narrowingPath(id), last.body)).toEqual(
      expect.objectContaining({ status: 200, body: last.answer }),
    );
    expect(snapshot()).toEqual(once);

    await expectEachRefused(
      app,
      narrowingDoors(id, lowered(GRANT_VERSIONS_MAX)),
      refused(409, "grant_versions_exhausted"),
    );
    expect(snapshot()).toEqual(once);
  });
});

// ── When a change is taken ───────────────────────────────────────────────────────────────────

describe("when a change is taken", () => {
  test("in each state from the creation of the legal body on, with or without the operator's revoked flag, and under a standing that is not active; no chain is read", async () => {
    const app = makeApp();
    const deployed = created({ state: "deployed" });
    const linked = created();
    // Winding down: the binding check found the body in dissolution, its standing not active.
    const broken = created();
    expect(s.repo.markBroken(broken.legalBodyId, { reason: "winding_down" })).toBe(true);
    const superseded = created({ state: "deployed" });
    expect(s.repo.supersede(superseded.legalBodyId, linked.legalBodyId)).toBe(true);
    // Linked, and revoked by the operator.
    const flagged = created();
    s.repo.recordEvent(flagged.legalBodyId, "revoked", "operator:ops.example", null, {
      reason: "Recorded for a test.",
    });
    expect(s.repo.isRevoked(flagged.legalBodyId)).toBe(true);

    for (const row of [deployed, linked, broken, superseded, flagged]) {
      const id = row.legalBodyId;
      const state = s.repo.findById(id)?.bindingState;
      const { answer } = await narrowed(app, id, Y);
      expect(answer, `${state}`).toEqual({ grant: toGrantView(at(Y, 2)), changedAt: nowMs / 1000 });
      expect((await revoked(app, id)).answer, `${state}`).toEqual({ revokedAt: nowMs / 1000 });
    }
    expect(
      [deployed, broken, superseded, flagged].map(
        (r) => s.repo.findById(r.legalBodyId)?.bindingState,
      ),
    ).toEqual(["deployed", "broken", "superseded", "linked"]);
  });
});

// ── Once the Guardian Wallet was changed on chain ───────────────────────────────────────────

describe("once a completed change of the Guardian Wallet is noted on the order", () => {
  test("with no note the four doors answer as before; with the note each is 409 guardian_wallet_changed, and nothing is written", async () => {
    const app = makeApp();
    // No note: a narrowing and a revocation are taken, as before.
    const plain = created().legalBodyId;
    expect((await narrowed(app, plain, Y)).answer).toEqual({
      grant: toGrantView(at(Y, 2)),
      changedAt: NOW_S,
    });
    expect((await revoked(app, plain)).answer).toEqual({ revokedAt: NOW_S });

    const id = created().legalBodyId;
    noteGuardianChanged(id);
    expect(s.repo.guardianChangeNoted(id)).toBe(true);
    const before = snapshot();
    await expectEachRefused(app, fourDoors(id), refused(409, "guardian_wallet_changed"));
    expect(snapshot()).toEqual(before);
    // The grant keeps its one version, and no change.
    expect(s.grants.list(id)).toHaveLength(1);
    expect(s.grantChanges.list(id)).toEqual([]);
  });

  test("the order's own Guardian, posting what it signed before the change, is refused all the same; two changes noted, away and back to its wallet, restore nothing", async () => {
    const app = makeApp();
    const id = created().legalBodyId;
    const narrowing = await servedNarrowing(app, id, Y);
    const revocation = await servedRevocation(app, id);
    // Changed to another wallet, then back to the order's own.
    noteGuardianChanged(id, 1);
    noteGuardianChanged(id, 2);
    const before = snapshot();
    expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject(
      refused(409, "guardian_wallet_changed"),
    );
    expect(await post(app, revocationPath(id), revocation.body)).toMatchObject(
      refused(409, "guardian_wallet_changed"),
    );
    expect(snapshot()).toEqual(before);
    expect(opsLines("legal_body_grant_narrowed")).toEqual([]);
    expect(opsLines("legal_body_grant_revoked")).toEqual([]);
  });

  test("the one 404 and other_deployment still come first; then the note, before a replay is looked up: a narrowing and a revocation applied before the change, posted again, are 409 guardian_wallet_changed", async () => {
    const app = makeApp();
    const id = created().legalBodyId;
    const narrowing = await narrowed(app, id, Y);
    const revocation = await revoked(app, id);
    // Before the note, each posted again answers what it answered.
    expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject({
      status: 200,
      body: narrowing.answer,
    });
    expect(await post(app, revocationPath(id), revocation.body)).toMatchObject({
      status: 200,
      body: revocation.answer,
    });

    noteGuardianChanged(id);
    const before = snapshot();
    expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject(
      refused(409, "guardian_wallet_changed"),
    );
    expect(await post(app, revocationPath(id), revocation.body)).toMatchObject(
      refused(409, "guardian_wallet_changed"),
    );
    for (const door of fourDoors(id))
      expect(await post(app, door.path, door.body, stranger), door.path).toMatchObject(
        refused(404, "not_found"),
      );
    const elsewhere = makeApp({ deployment: { chainId: CHAIN_ID, factory: OTHER_FACTORY } });
    await expectEachRefused(elsewhere, fourDoors(id), refused(409, "other_deployment"));
    expect(snapshot()).toEqual(before);
  });
});

// ── Who may use the doors ────────────────────────────────────────────────────────────────────

describe("who may use the four doors", () => {
  test("each starts with the session and the real human", async () => {
    const app = makeApp();
    for (const door of fourDoors("lb_any")) {
      const res = await call(app, "POST", door.path, undefined, door.body);
      expect(res.status, door.path).toBe(401);
    }
    for (const who of [waived, unverified]) {
      const list = await answerOf(await call(app, "GET", ORDERS, await tokenOf(who)));
      expect(list.status).toBe(403);
      for (const door of fourDoors("lb_any")) {
        const res = await post(app, door.path, door.body, who);
        expect(res.status, door.path).toBe(list.status);
        expect(res.body.error.code, door.path).toBe(list.body.error.code);
      }
    }
  });

  test("another tenant's order is the one 404, as an unknown id is", async () => {
    const id = created().legalBodyId;
    const app = makeApp();
    for (const door of fourDoors(id)) {
      const theirs = await post(app, door.path, door.body, stranger);
      expect(theirs, door.path).toMatchObject(refused(404, "not_found"));
    }
    for (const door of fourDoors("lb_unknown"))
      expect(await post(app, door.path, door.body), door.path).toMatchObject(
        refused(404, "not_found"),
      );
    expect(s.grantChanges.list(id)).toEqual([]);
  });

  test("a change of another account's legal body, signed by that body's own Guardian, is the same 404 at both acting doors, and nothing is stored", async () => {
    // Account A is the Guardian `keyed`, with two legal bodies; account B is `stranger`, a
    // verified human signed in with its own wallet, who posts A's own signed changes.
    const app = makeApp();
    const forNarrowing = created().legalBodyId;
    const forRevocation = created().legalBodyId;
    const narrowing = await servedNarrowing(app, forNarrowing, Y);
    const revocation = await servedRevocation(app, forRevocation);
    const before = snapshot();
    expect(await post(app, narrowingPath(forNarrowing), narrowing.body, stranger)).toMatchObject(
      refused(404, "not_found"),
    );
    expect(await post(app, revocationPath(forRevocation), revocation.body, stranger)).toMatchObject(
      refused(404, "not_found"),
    );
    expect(snapshot()).toEqual(before);
    expect(s.grantChanges.list(forNarrowing)).toEqual([]);
    expect(s.grantChanges.list(forRevocation)).toEqual([]);
    // Both are A's valid changes: posted by A, each is accepted.
    expect((await post(app, narrowingPath(forNarrowing), narrowing.body)).status).toBe(200);
    expect((await post(app, revocationPath(forRevocation), revocation.body)).status).toBe(200);
  });

  test("an order of another deployment is read-only here: 409 other_deployment", async () => {
    const id = created().legalBodyId;
    const app = makeApp({ deployment: { chainId: CHAIN_ID, factory: OTHER_FACTORY } });
    await expectEachRefused(app, fourDoors(id), refused(409, "other_deployment"));
  });

  test("the message doors take no token; the acting doors take one, before the order is read", async () => {
    const id = created().legalBodyId;
    const empty = { take: () => false };
    const app = makeApp({
      doorBudget: empty,
      tenantBucket: () => empty,
      identityBucket: () => empty,
    });
    const narrowing = await servedNarrowing(app, id, Y);
    const revocation = await servedRevocation(app, id);
    expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject(
      refused(429, "rate_limited"),
    );
    expect(await post(app, revocationPath(id), revocation.body)).toMatchObject(
      refused(429, "rate_limited"),
    );
    // Even for an id that is no order.
    expect(await post(app, revocationPath("lb_unknown"), revocation.body)).toMatchObject(
      refused(429, "rate_limited"),
    );
    expect(s.grantChanges.list(id)).toEqual([]);
  });
});

// ── The notice to the Guardian's recorded email address ─────────────────────────────────────

describe("the notice of a change, to the Guardian's recorded email address", () => {
  const ADDRESS = "guardian@example.test";
  const APP_URL = NOTICE_APP_URL;
  /** The link in a body, its token captured. */
  const LINK_IN_TEXT = /\nhttps:\/\/www\.example\.com\/legal-body\/notice#t=([A-Za-z0-9_-]+)\n/;
  /** The opening words of the pot's paragraph, in both notices. */
  const POT_WORDS = "A company pot was noted for this legal body.";

  let outbox: SqliteEmailOutbox;
  let pots: SqliteLegalBodyPotRepository;

  beforeEach(() => {
    outbox = new SqliteEmailOutbox(db, { now: () => nowMs });
    pots = new SqliteLegalBodyPotRepository(db);
  });

  /** The Guardian's address, recorded an hour before the server's clock. */
  const recordAddress = () =>
    new SqliteGuardianEmailRepository(db).record(keyedAccount, ADDRESS, NOW_S - 3_600);

  /** The API with the notice's queue over this test's database and `box` (this test's outbox
   *  unless told otherwise), and the pot's notes, as the composition root wires the order deps. */
  const appWithNotice = (box: EmailOutbox = outbox, over: Partial<LegalBodyOrderDeps> = {}) =>
    makeApp({ grantSafety: grantSafetyDepsOf(db, box), pots, ...over });

  const noticeRows = () =>
    db
      .prepare("SELECT * FROM email_outbox WHERE kind = 'grant_change_notice' ORDER BY created_at")
      .all() as Record<string, unknown>[];
  const linkRows = () =>
    db.prepare("SELECT * FROM grant_notice_links ORDER BY created_at").all() as Record<
      string,
      unknown
    >[];
  const links = () => new SqliteGrantNoticeLinkRepository(db);
  /** What the page the email's link opens reads for `token` (`POST /legal-body-notices/read`). */
  const pageOf = (token: string) =>
    readGrantNotice(
      {
        orders: legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, now: () => nowMs }),
        links: links(),
      },
      token,
    );
  const tokenIn = (text: unknown): string => {
    const m = LINK_IN_TEXT.exec(String(text));
    if (m?.[1] === undefined) throw new Error("no link in the body");
    return m[1];
  };

  test("a narrowing is told once, right after it is written: the new version's Schedule A and the change's time; a post of it again tells nothing; the next narrowing is told under its own key", async () => {
    recordAddress();
    const row = created();
    const id = row.legalBodyId;
    const app = appWithNotice();
    const first = await narrowed(app, id, Y);

    const [notice] = noticeRows();
    expect(noticeRows()).toHaveLength(1);
    expect(notice).toMatchObject({
      subject_ref: row.publicId,
      idempotency_key: `grant_change_notice:${row.publicId}:1:1`,
      to_address: ADDRESS,
      subject: GRANT_NARROWED_NOTICE_SUBJECT,
      status: "pending",
    });
    const token = tokenIn(notice?.text);
    const words = grantChangeNoticeEmail({
      kind: "narrowed",
      legalName: "Example Holdings LLC",
      changedAt: NOW_S,
      fromVersion: 1,
      toVersion: 2,
      scheduleA: at(Y, 2).scheduleA,
      potPage: null,
      link: `${APP_URL}/legal-body/notice#t=${token}`,
      postalAddress: NOTICE_POSTAL_ADDRESS,
    });
    expect(notice?.text).toBe(words.text);
    expect(notice?.html).toBe(words.html);
    expect(String(notice?.text)).toContain(
      "was narrowed on December 2, 2026 at 12:00 UTC, with your Guardian Wallet's signature, from version 1 to version 2.",
    );
    // The new version's Schedule A as the stored grant states it.
    expect(String(notice?.text)).toContain(`The grant now reads:\n${at(Y, 2).scheduleA}\n\n`);
    expect(linkRows()).toEqual([
      expect.objectContaining({
        legal_body_id: id,
        kind: "narrowed",
        grant_number: 1,
        grant_version: 1,
        created_at: NOW_S,
      }),
    ]);
    // The change's line, then the notice's, each once.
    expect(
      lines
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line).opslog)
        .filter((name) => name === "legal_body_grant_narrowed" || name.startsWith("grant_change")),
    ).toEqual(["legal_body_grant_narrowed", "grant_change_notice_queued"]);
    for (const line of lines) {
      expect(line).not.toContain(token);
      expect(line).not.toContain(ADDRESS);
    }
    // The link's page reads the narrowing: the version it made, at the change's second, and it can
    // only report.
    expect(await pageOf(token)).toMatchObject({
      kind: "narrowed",
      state: "narrowed",
      company: "Example Holdings LLC",
      grant: { number: 1, version: 2, digest: at(Y, 2).digest },
      changedAt: NOW_S,
      can: { cancel: false, report: true },
    });

    // Posted again: the first answer, and no second notice.
    expect(await post(app, narrowingPath(id), first.body)).toMatchObject({ status: 200 });
    expect(noticeRows()).toHaveLength(1);
    expect(linkRows()).toHaveLength(1);
    expect(opsLines("grant_change_notice_queued")).toHaveLength(1);

    // Version 2 narrowed: a notice of its own.
    nowMs += 5_000;
    await narrowed(app, id, X);
    expect(noticeRows().map((r) => r.idempotency_key)).toEqual([
      `grant_change_notice:${row.publicId}:1:1`,
      `grant_change_notice:${row.publicId}:1:2`,
    ]);
    expect(String(noticeRows()[1]?.text)).toContain(
      `from version 2 to version 3.\n\nThe grant now reads:\n${at(X, 3).scheduleA}\n\n`,
    );
    expect(linkRows().map((r) => [r.kind, r.grant_version])).toEqual([
      ["narrowed", 1],
      ["narrowed", 2],
    ]);
  });

  test("a revocation is told once, right after it is written: the version revoked and its digest; a post of it again tells nothing", async () => {
    recordAddress();
    const row = created();
    const id = row.legalBodyId;
    const app = appWithNotice();
    await narrowed(app, id, Y);
    nowMs += 60_000;
    const first = await revoked(app, id);

    const notices = noticeRows();
    expect(notices.map((r) => r.idempotency_key)).toEqual([
      `grant_change_notice:${row.publicId}:1:1`,
      `grant_change_notice:${row.publicId}:1:2`,
    ]);
    const notice = notices[1];
    expect(notice).toMatchObject({
      subject_ref: row.publicId,
      to_address: ADDRESS,
      subject: GRANT_REVOKED_NOTICE_SUBJECT,
    });
    const token = tokenIn(notice?.text);
    const words = grantChangeNoticeEmail({
      kind: "revoked",
      legalName: "Example Holdings LLC",
      changedAt: NOW_S + 60,
      grantNumber: 1,
      fromVersion: 2,
      fromDigest: at(Y, 2).digest,
      potPage: null,
      link: `${APP_URL}/legal-body/notice#t=${token}`,
      postalAddress: NOTICE_POSTAL_ADDRESS,
    });
    expect(notice?.text).toBe(words.text);
    expect(notice?.html).toBe(words.html);
    expect(String(notice?.text)).toContain(
      `was revoked on December 2, 2026 at 12:01 UTC, with your Guardian Wallet's signature.\n\nGrant 1, version 2. Digest ${at(Y, 2).digest}.\n\n`,
    );
    expect(links().findByToken(token)).toMatchObject({
      kind: "revoked",
      grantNumber: 1,
      grantVersion: 2,
      createdAt: NOW_S + 60,
    });
    // The link's page reads the revocation: the version revoked, at the change's second.
    expect(await pageOf(token)).toMatchObject({
      kind: "revoked",
      state: "revoked",
      grant: { number: 1, version: 2, digest: at(Y, 2).digest },
      changedAt: NOW_S + 60,
      can: { cancel: false, report: true },
    });

    expect(await post(app, revocationPath(id), first.body)).toMatchObject({ status: 200 });
    nowMs += 3_600_000;
    expect(await post(app, revocationPath(id), first.body)).toMatchObject({ status: 200 });
    expect(noticeRows()).toHaveLength(2);
    expect(linkRows()).toHaveLength(2);
    expect(opsLines("grant_change_notice_queued")).toHaveLength(2);
  });

  test("the same change written meanwhile by a first post: the post answered from it tells nothing", async () => {
    recordAddress();
    const row = created();
    const id = row.legalBodyId;
    const real = s.grantChanges;
    // Another request writes this very change between this door's read and its own write.
    const app = appWithNotice(outbox, {
      grantChanges: {
        list: (bodyId) => real.list(bodyId),
        latestChangedAt: (bodyId) => real.latestChangedAt(bodyId),
        findBySignedDigest: (bodyId, digest) => real.findBySignedDigest(bodyId, digest),
        narrow: (bodyId, grant, change) => {
          real.narrow(bodyId, grant, change);
          return real.narrow(bodyId, grant, change);
        },
        revoke: (bodyId, change) => {
          real.revoke(bodyId, change);
          return real.revoke(bodyId, change);
        },
      },
    });
    const narrowing = await servedNarrowing(app, id, Y);
    expect(await post(app, narrowingPath(id), narrowing.body)).toMatchObject({ status: 200 });
    nowMs += 1_000;
    const revocation = await servedRevocation(app, id);
    expect(await post(app, revocationPath(id), revocation.body)).toMatchObject({ status: 200 });
    expect(s.grantChanges.list(id).map((c) => c.kind)).toEqual(["narrowed", "revoked"]);
    expect(noticeRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
    expect(opsLines("grant_change_notice_queued")).toEqual([]);
  });

  /** The pot's notes of `row`: none, one, or one taken off the record after it was noted. */
  function withPot(row: LegalBodyRecord, pot: "none" | "noted" | "noted_then_removed"): void {
    if (pot === "none") return;
    notePot(pots, row, { at: NOW_S - 600 });
    if (pot === "noted_then_removed") notePot(pots, row, { at: NOW_S - 300, act: "removed" });
  }

  test.each([
    ["narrowed", "linked", "none", false],
    ["narrowed", "linked", "noted", true],
    ["narrowed", "linked", "noted_then_removed", true],
    ["narrowed", "deployed", "noted", false],
    ["revoked", "linked", "none", false],
    ["revoked", "linked", "noted", true],
    ["revoked", "linked", "noted_then_removed", true],
    ["revoked", "deployed", "noted", false],
  ] as const)(
    "%s, a %s body, pot %s: the pot's paragraph is there exactly when the order's view reads potNoted (%s)",
    async (kind, state, pot, expected) => {
      recordAddress();
      const row = created({ state });
      withPot(row, pot);
      expect(orderViewOf({ ...s, pots }, row).potNoted).toBe(expected);
      const app = appWithNotice();
      if (kind === "narrowed") await narrowed(app, row.legalBodyId, Y);
      else await revoked(app, row.legalBodyId);

      expect(noticeRows()).toHaveLength(1);
      const [notice] = noticeRows();
      const text = String(notice?.text);
      const sentence = kind === "narrowed" ? POT_AFTER_NARROWING : POT_AFTER_REVOCATION;
      if (expected) {
        expect(text).toContain(`\n\n${sentence}\n${APP_URL}/legal-body\n\n`);
        expect(String(notice?.html)).toContain(
          `<br><a href="${APP_URL}/legal-body">${APP_URL}/legal-body</a></p>`,
        );
      } else {
        expect(text).not.toContain(POT_WORDS);
        expect(String(notice?.html)).not.toContain(POT_WORDS);
      }
    },
  );

  test("order deps that hold no pot notes: no pot's paragraph, as the order's view reads none", async () => {
    recordAddress();
    const row = created();
    withPot(row, "noted");
    expect(orderViewOf(s, row).potNoted).toBe(false);
    await revoked(appWithNotice(outbox, { pots: undefined }), row.legalBodyId);
    expect(noticeRows()).toHaveLength(1);
    expect(String(noticeRows()[0]?.text)).not.toContain(POT_WORDS);
  });

  test("an outbox that throws: each change is written and answered all the same, with one error line each, and no link left behind", async () => {
    recordAddress();
    const row = created();
    const id = row.legalBodyId;
    const broken = {
      findByKey: () => {
        throw new Error(`database is locked while reading ${ADDRESS}`);
      },
      find: () => undefined,
      enqueue: () => {
        throw new Error("disk full");
      },
    } as unknown as EmailOutbox;
    const app = appWithNotice(broken);

    expect((await narrowed(app, id, Y)).answer).toEqual({
      grant: toGrantView(at(Y, 2)),
      changedAt: NOW_S,
    });
    nowMs += 1_000;
    expect((await revoked(app, id)).answer).toEqual({ revokedAt: NOW_S + 1 });
    expect(s.grantChanges.list(id).map((c) => c.kind)).toEqual(["narrowed", "revoked"]);
    expect(opsLines("legal_body_grant_narrowed")).toHaveLength(1);
    expect(opsLines("legal_body_grant_revoked")).toHaveLength(1);
    expect(opsLines("grant_change_notice_enqueue_failed")).toEqual([
      {
        opslog: "grant_change_notice_enqueue_failed",
        at: expect.any(String),
        level: "error",
        publicId: row.publicId,
      },
      {
        opslog: "grant_change_notice_enqueue_failed",
        at: expect.any(String),
        level: "error",
        publicId: row.publicId,
      },
    ]);
    for (const line of lines) expect(line).not.toContain(ADDRESS);
    expect(linkRows()).toEqual([]);
  });

  test("no email system, or no recorded address: each change is written, with one info line saying why no notice left", async () => {
    // No email system: the order deps' notice queue is undefined.
    const first = created();
    const noSystem = makeApp({ grantSafety: grantSafetyDepsOf(db, undefined) });
    await narrowed(noSystem, first.legalBodyId, Y);
    // No order deps' steps at all: as no email system.
    const second = created();
    await revoked(makeApp(), second.legalBodyId);
    // An email system, and a Guardian with no recorded address.
    const third = created();
    await revoked(appWithNotice(), third.legalBodyId);

    expect(s.grantChanges.list(first.legalBodyId)).toHaveLength(1);
    expect(s.grantChanges.list(second.legalBodyId)).toHaveLength(1);
    expect(s.grantChanges.list(third.legalBodyId)).toHaveLength(1);
    expect(opsLines("grant_change_notice_skipped")).toEqual([
      expect.objectContaining({
        level: "info",
        publicId: first.publicId,
        reason: "no_email_system",
      }),
      expect.objectContaining({
        level: "info",
        publicId: second.publicId,
        reason: "no_email_system",
      }),
      expect.objectContaining({ level: "info", publicId: third.publicId, reason: "no_address" }),
    ]);
    expect(noticeRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
  });
});
