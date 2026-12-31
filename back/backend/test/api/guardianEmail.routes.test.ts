/**
 * The Guardian's recorded email address on REST: `GET /guardian-email?orderId=<id>` reads it, and
 * `PUT /guardian-email` with `{ email }` records it. Mounted beside the order doors, and only with
 * them, under a session protection of their own; each door starts with the real-human check, and
 * the recording takes the doors' tokens before the address is read. An address is held to the rule
 * the formation party's email passes, trimmed and at most 254 characters, else 400
 * `guardian_email_not_valid`. `proposed` offers a formed company's party address while none is
 * recorded, for the tenant's own order only; it is never recorded by the read. A change of the
 * address spends a budget of its own, per Guardian, else 429 `guardian_email_too_many_changes`. No
 * ops line holds an address.
 *
 * The database is real (in memory) and the chain is never called. Every name, company and address
 * is an invention, and every key is one of anvil's published test accounts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import type { Address } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { bucketsByKey } from "../../src/api/routes/legalBodyOrders";
import { SqliteJobRepository } from "../../src/jobs/jobRepository";
import type { GuardianEmailDeps } from "../../src/legalBody/guardianEmail";
import type { LegalBodyOrderDeps } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../../src/persistence/formationPartyRepository";
import { SqliteFormationRepository } from "../../src/persistence/formationRepository";
import {
  GUARDIAN_EMAIL_PREVIOUS_SECONDS,
  SqliteGuardianEmailRepository,
} from "../../src/persistence/guardianEmailRepository";
import { SqlitePasskeyStore } from "../../src/persistence/passkeyStore";
import { sessionDepsOf, signInAs, signedInAccountOf } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  CHAIN_ID,
  FACTORY,
  recordHuman,
} from "../helpers/customerCompanyFixtures";
import {
  JWT_SECRET,
  type LegalBodyStores,
  answerOf,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

/** anvil's published accounts #2 and #3, both verified humans; #4 holds no verification unless a
 *  test records one. Test keys, never real wallets. */
const owner = ANVIL_ACCOUNT_2;
const stranger = ANVIL_ACCOUNT_3;
const unverified = ANVIL_ACCOUNT_4;

const PATH = "/guardian-email";
const NOT_VALID = "This is not an email address.";

/** The test's clock: unix milliseconds, and the second the doors read off it. */
const CLOCK_MS = 1_800_000_000_000;
const CLOCK_S = CLOCK_MS / 1000;

const FIRST = "guardian.first@example.test";
const SECOND = "guardian.second@example.test";
const PARTY_ADDRESS = "party.person@example.test";

let db: Database.Database;
let s: LegalBodyStores;
let parties: SqliteFormationPartyRepository;
let emails: SqliteGuardianEmailRepository;
let clock: number;
/** Every console line written in the test: the ops lines among them. */
let printed: string[];

/** The account of each signer, opened by its sign-in before each test (`signInAs`). */
let ownerAccount: AccountId;
let strangerAccount: AccountId;
let unverifiedAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: { address: Address }) => (await signInAs(sessionDepsOf(db), who)).token;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  parties = new SqliteFormationPartyRepository(db);
  emails = new SqliteGuardianEmailRepository(db);
  clock = CLOCK_MS;
  printed = [];
  for (const stream of ["log", "warn", "error", "info"] as const)
    vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    });
  ownerAccount = (await signInAs(sessionDepsOf(db), owner)).accountId;
  strangerAccount = (await signInAs(sessionDepsOf(db), stranger)).accountId;
  unverifiedAccount = (await signInAs(sessionDepsOf(db), unverified)).accountId;
  recordHuman(s.store, ownerAccount, "4101", Date.now());
  recordHuman(s.store, strangerAccount, "4102", Date.now());
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

// biome-ignore lint/suspicious/noExplicitAny: an ops line, read field by field
type OpsLine = Record<string, any>;

/** The ops lines printed for `event`, each without its `opslog` and `at` fields. */
function opsLines(event: string): OpsLine[] {
  return printed.flatMap((line) => {
    try {
      const { opslog, at: _at, ...fields } = JSON.parse(line) as OpsLine;
      return opslog === event ? [fields] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The API over this test's database: the order doors (with `orders` over their defaults, on the
 * test's clock) and, unless `guardianEmail` is false, the address's deps beside them, their budget
 * of changes the one main.ts wires unless `changeBucket` is given. Without `withOrders`, neither is
 * wired.
 */
function makeApp(
  o: {
    orders?: Partial<LegalBodyOrderDeps>;
    guardianEmail?: boolean;
    withOrders?: boolean;
    changeBucket?: GuardianEmailDeps["changeBucket"];
  } = {},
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
    legalBodyOrders:
      o.withOrders === false ? undefined : legalBodyOrderDeps(s, { now: () => clock, ...o.orders }),
    legalBodyGuardianEmail:
      o.guardianEmail === false
        ? undefined
        : { emails, parties, changeBucket: o.changeBucket ?? bucketsByKey(3, 1 / 3600) },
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

const read = async (app: App, who = owner, orderId?: string) =>
  answerOf(
    await app.request(
      orderId === undefined ? PATH : `${PATH}?orderId=${encodeURIComponent(orderId)}`,
      { headers: { authorization: `Bearer ${await tokenOf(who)}` } },
    ),
  );

const record = async (app: App, body: unknown, who = owner) =>
  answerOf(
    await app.request(PATH, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await tokenOf(who)}`,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const rows = () => db.prepare("SELECT * FROM guardian_emails").all();

/** A REST refusal: the house envelope, with the code's fixed sentence. */
const refused = (status: number, code: string) => ({
  status,
  body: { error: { code, message: LEGAL_BODY_SENTENCES[code] } },
});

/** A company formed through Novi Corpus for the account `who` signed in to, its party holding
 *  `email` (or the party left out), and a draft order of that account, `who` its guardian, for it. */
function formedOrder(
  who: Address,
  party: { email: string; synthetic?: boolean } | undefined = { email: PARTY_ADDRESS },
) {
  const account = signedInAccountOf(db, who);
  const companyId = s.companies.create({
    tenantId: account,
    status: "ready",
    provider: "doola",
    environment: "sandbox",
    synthetic: party?.synthetic ?? false,
    nameOptions: [{ name: "Lantern Works", entityTypeEnding: "LLC", position: 1 }],
    businessPurpose: "An invented purpose, written for a test.",
    industryLabel: "Software development",
    intakeSynthesized: false,
    purposeKind: "legal_body",
  });
  let partyId: string | undefined;
  if (party !== undefined) {
    partyId = parties.create({
      tenantId: account,
      legalFirstName: "Ada",
      legalLastName: "Example",
      email: party.email,
      phone: "+1 555 0100",
      line1: "1 Example Street",
      line2: null,
      city: "Exampleville",
      region: "WY",
      postalCode: "82001",
      country: "USA",
      synthetic: party.synthetic ?? false,
    });
    expect(parties.bindToCompany(partyId, companyId, account)).toBe(true);
  }
  const order = s.repo.create({
    tenantId: account,
    guardian: who,
    companyId,
    chainId: CHAIN_ID,
    factory: FACTORY,
    amendmentDelay: 172_800,
  });
  return { orderId: order.legalBodyId, partyId };
}

/** A draft order of the account `who` signed in to, `who` its guardian, for a company that account
 *  declared, which has no party. */
function declaredOrder(who: Address): string {
  const account = signedInAccountOf(db, who);
  const companyId = customerCompany(s, account);
  return s.repo.create({
    tenantId: account,
    guardian: who,
    companyId,
    chainId: CHAIN_ID,
    factory: FACTORY,
    amendmentDelay: 172_800,
  }).legalBodyId;
}

describe("where the doors are mounted", () => {
  test("under their own session protection: no session is 401 on the bare path and below it, whatever the method", async () => {
    const app = makeApp();
    for (const path of [PATH, `${PATH}/anything`])
      for (const method of ["GET", "PUT", "POST"]) {
        const res = await app.request(path, { method });
        expect(res.status, `${method} ${path}`).toBe(401);
      }
  });

  test("only beside the order doors, and only where the deployment wires the address: else a 404", async () => {
    const authorization = `Bearer ${await tokenOf(owner)}`;
    for (const app of [makeApp({ guardianEmail: false }), makeApp({ withOrders: false })]) {
      expect((await app.request(PATH, { headers: { authorization } })).status).toBe(404);
      const put = await app.request(PATH, {
        method: "PUT",
        headers: { authorization, "content-type": "application/json" },
        body: JSON.stringify({ email: FIRST }),
      });
      expect(put.status).toBe(404);
    }
    expect(rows()).toEqual([]);
  });
});

describe("PUT /guardian-email", () => {
  test("records the address, trimmed: 200 with the address, its time and no previous address; the read answers the same", async () => {
    const app = makeApp();
    const res = await record(app, { email: `  ${FIRST}\t` });
    expect(res).toMatchObject({ status: 200 });
    expect(res.body).toEqual({ email: FIRST, recordedAt: CLOCK_S, alsoNotifiedUntil: null });
    expect(emails.find(ownerAccount)).toMatchObject({ email: FIRST, version: 1 });
    const again = await read(app);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      email: FIRST,
      recordedAt: CLOCK_S,
      alsoNotifiedUntil: null,
      proposed: null,
    });
  });

  test("the same address again writes nothing: the same answer, the same row, no ops line", async () => {
    const app = makeApp();
    await record(app, { email: FIRST });
    const before = rows();
    clock += 60_000;
    const res = await record(app, { email: ` ${FIRST} ` });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ email: FIRST, recordedAt: CLOCK_S, alsoNotifiedUntil: null });
    expect(rows()).toEqual(before);
    expect(opsLines("guardian_email_recorded")).toHaveLength(1);
  });

  test("a change: the previous address is told for seven days from the change, which both doors answer; after them it is not", async () => {
    const app = makeApp();
    await record(app, { email: FIRST });
    clock += 3_600_000;
    const changedAt = CLOCK_S + 3600;
    const res = await record(app, { email: SECOND });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      email: SECOND,
      recordedAt: changedAt,
      alsoNotifiedUntil: changedAt + GUARDIAN_EMAIL_PREVIOUS_SECONDS,
    });
    expect((await read(app)).body).toEqual({
      email: SECOND,
      recordedAt: changedAt,
      alsoNotifiedUntil: changedAt + GUARDIAN_EMAIL_PREVIOUS_SECONDS,
      proposed: null,
    });
    clock = (changedAt + GUARDIAN_EMAIL_PREVIOUS_SECONDS) * 1000;
    expect((await read(app)).body).toEqual({
      email: SECOND,
      recordedAt: changedAt,
      alsoNotifiedUntil: null,
      proposed: null,
    });
    expect(emails.recipientsAt(ownerAccount, changedAt + GUARDIAN_EMAIL_PREVIOUS_SECONDS)).toEqual({
      version: 2,
      current: SECOND,
      previous: null,
    });
  });

  test("each Guardian records its own address: another tenant's recording changes nothing of this one's", async () => {
    const app = makeApp();
    await record(app, { email: FIRST });
    await record(app, { email: SECOND }, stranger);
    expect((await read(app)).body.email).toBe(FIRST);
    expect((await read(app, stranger)).body.email).toBe(SECOND);
  });

  test("anything but one address of at most 254 characters is 400 guardian_email_not_valid, with its sentence, and nothing is written", async () => {
    const app = makeApp();
    // The longest address the rule takes: 254 characters.
    const longest = `${"a".repeat(241)}@example.test`;
    expect(longest).toHaveLength(254);
    for (const body of [
      {},
      { email: null },
      { email: 42 },
      { email: ["a@example.test"] },
      { email: "" },
      { email: "   " },
      { email: "no-at-sign.example.test" },
      { email: "two@@example.test" },
      { email: "one@two@example.test" },
      { email: "a space@example.test" },
      { email: "name@localhost" },
      { email: "<name@example.test>" },
      { email: "Name <name@example.test>" },
      { email: "name@example.test, other@example.test" },
      { email: "name@example.test\nBcc: other@example.test" },
      { email: `a${longest}` },
      "just a string",
      null,
      [FIRST],
    ]) {
      // Sent as JSON, whatever it is: a JSON string or null is a body, just not an object.
      const res = await record(app, JSON.stringify(body));
      expect(res, JSON.stringify(body)).toEqual({
        ...refused(400, "guardian_email_not_valid"),
        text: res.text,
      });
      expect(res.text, JSON.stringify(body)).not.toContain("example.test");
    }
    expect(rows()).toEqual([]);
    expect(opsLines("guardian_email_recorded")).toEqual([]);
    // The boundary is taken.
    expect((await record(app, { email: longest })).body.email).toBe(longest);
  });

  test("the refusal's sentence, as written", () => {
    expect(LEGAL_BODY_SENTENCES.guardian_email_not_valid).toBe(NOT_VALID);
  });

  test("a body that is not JSON is the doors' own 400, and one over 8 KiB is 413; nothing is written", async () => {
    const app = makeApp();
    const malformed = await record(app, "{ not json");
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("validation_error");
    const large = await record(app, { email: FIRST, pad: "x".repeat(9000) });
    expect(large).toMatchObject(refused(413, "payload_too_large"));
    expect(rows()).toEqual([]);
  });

  test("the real-human check comes first: an unverified tenant and a waiver are refused before the tokens and the address, and nothing is written", async () => {
    const empty = { take: () => false };
    const app = makeApp({ orders: { tenantBucket: () => empty, doorBudget: empty } });
    const notVerified = await record(app, { email: "not an address" }, unverified);
    expect(notVerified.status).toBe(403);
    expect(notVerified.body.error.code).toBe("guardian_not_verified");
    recordHuman(s.store, unverifiedAccount, "4103", Date.now(), "waiver");
    const waived = await record(app, { email: FIRST }, unverified);
    expect(waived.status).toBe(403);
    expect(waived.body.error.code).toBe("waiver_not_accepted");
    expect(rows()).toEqual([]);
  });

  test("the doors' tokens come before the address: an empty tenant bucket, or an empty budget, is 429 rate_limited, and nothing is written", async () => {
    const empty = { take: () => false };
    let budgetAsked = 0;
    const counting = {
      take: () => {
        budgetAsked += 1;
        return true;
      },
    };
    const noBucket = makeApp({ orders: { tenantBucket: () => empty, doorBudget: counting } });
    expect(await record(noBucket, { email: "not an address" })).toMatchObject(
      refused(429, "rate_limited"),
    );
    // A tenant that has spent its own bucket does not spend the budget every tenant shares.
    expect(budgetAsked).toBe(0);
    const noBudget = makeApp({ orders: { doorBudget: empty } });
    expect(await record(noBudget, { email: FIRST })).toMatchObject(refused(429, "rate_limited"));
    expect(rows()).toEqual([]);
  });
});

describe("the budget of changes of the address", () => {
  const address = (n: number) => `guardian.change${n}@example.test`;

  test("three changes pass and the fourth is 429 guardian_email_too_many_changes, with its sentence, and nothing is written", async () => {
    const app = makeApp();
    expect((await record(app, { email: FIRST })).status).toBe(200);
    for (const n of [1, 2, 3]) {
      const changed = await record(app, { email: address(n) });
      expect(changed.status, address(n)).toBe(200);
      expect(changed.body.email).toBe(address(n));
    }
    const before = rows();
    const refusedChange = await record(app, { email: address(4) });
    expect(refusedChange).toEqual({
      ...refused(429, "guardian_email_too_many_changes"),
      text: refusedChange.text,
    });
    expect(refusedChange.body.error.message).toBe(
      "The address for your notices was changed several times in a short while: try again in an hour.",
    );
    expect(refusedChange.text).not.toContain("example.test");
    expect(rows()).toEqual(before);
    expect(emails.find(ownerAccount)).toMatchObject({ email: address(3), version: 4 });
    expect(opsLines("guardian_email_recorded")).toHaveLength(4);
    // The same address again still answers as the record stands.
    expect((await record(app, { email: address(3) })).status).toBe(200);
  });

  test("a first recording and the same address again spend nothing; a change spends one token, by the account in lower case", async () => {
    const asked: string[] = [];
    const app = makeApp({
      changeBucket: (key) => {
        asked.push(key);
        return { take: () => true };
      },
    });
    await record(app, { email: FIRST });
    for (let i = 0; i < 5; i += 1) await record(app, { email: ` ${FIRST} ` });
    expect(asked).toEqual([]);
    await record(app, { email: SECOND });
    expect(asked).toEqual([ownerAccount.toLowerCase()]);
    // With the budget main.ts wires: the first recording and the same address again, as often as
    // asked, leave the three changes whole.
    const wired = makeApp();
    await record(wired, { email: FIRST }, stranger);
    for (let i = 0; i < 5; i += 1)
      expect((await record(wired, { email: FIRST }, stranger)).status).toBe(200);
    for (const n of [1, 2, 3])
      expect((await record(wired, { email: address(n) }, stranger)).status).toBe(200);
  });

  test("an empty bucket of changes refuses only a change: a first recording, the same address again and an address not valid answer as without it", async () => {
    let asked = 0;
    const app = makeApp({
      changeBucket: () => ({
        take: () => {
          asked += 1;
          return false;
        },
      }),
    });
    expect(await record(app, { email: "not an address" })).toMatchObject(
      refused(400, "guardian_email_not_valid"),
    );
    expect((await record(app, { email: FIRST })).status).toBe(200);
    expect((await record(app, { email: FIRST })).status).toBe(200);
    expect(asked).toBe(0);
    expect(await record(app, { email: SECOND })).toMatchObject(
      refused(429, "guardian_email_too_many_changes"),
    );
    expect(asked).toBe(1);
    expect(emails.find(ownerAccount)).toMatchObject({ email: FIRST, version: 1 });
  });

  test("each Guardian has a bucket of its own", async () => {
    const app = makeApp();
    await record(app, { email: FIRST });
    for (const n of [1, 2, 3]) await record(app, { email: address(n) });
    expect(await record(app, { email: address(4) })).toMatchObject(
      refused(429, "guardian_email_too_many_changes"),
    );
    await record(app, { email: SECOND }, stranger);
    for (const n of [1, 2, 3])
      expect((await record(app, { email: address(n) }, stranger)).status).toBe(200);
    expect(await record(app, { email: address(4) }, stranger)).toMatchObject(
      refused(429, "guardian_email_too_many_changes"),
    );
  });

  test("main.ts wires the budget of changes beside the record: three in a burst, one more every hour", () => {
    const main = readFileSync(
      join(import.meta.dirname, "..", "..", "src", "api", "main.ts"),
      "utf8",
    );
    expect(main).toContain(
      "        // three changes in a burst, one more every hour, per Guardian\n        changeBucket: bucketsByKey(3, 1 / 3600),\n",
    );
  });
});

describe("GET /guardian-email", () => {
  test("none recorded and no order named: every field null", async () => {
    const res = await read(makeApp());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      email: null,
      recordedAt: null,
      alsoNotifiedUntil: null,
      proposed: null,
    });
  });

  test("the real-human check comes first, a waiver is refused, and the read takes no token", async () => {
    const empty = { take: () => false };
    const app = makeApp({ orders: { tenantBucket: () => empty, doorBudget: empty } });
    const notVerified = await read(app, unverified);
    expect(notVerified.status).toBe(403);
    expect(notVerified.body.error.code).toBe("guardian_not_verified");
    recordHuman(s.store, unverifiedAccount, "4103", Date.now(), "waiver");
    const waived = await read(app, unverified);
    expect(waived.status).toBe(403);
    expect(waived.body.error.code).toBe("waiver_not_accepted");
    expect((await read(app)).status).toBe(200);
  });

  test("proposed: the party address of a company formed through Novi Corpus, for the tenant's own order, while none is recorded; the read records nothing", async () => {
    const app = makeApp();
    const { orderId } = formedOrder(owner.address);
    const res = await read(app, owner, orderId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      email: null,
      recordedAt: null,
      alsoNotifiedUntil: null,
      proposed: PARTY_ADDRESS,
    });
    expect(rows()).toEqual([]);
    // Confirmed by the Guardian, it is recorded as any address is; then nothing is proposed.
    expect((await record(app, { email: PARTY_ADDRESS })).status).toBe(200);
    expect((await read(app, owner, orderId)).body).toEqual({
      email: PARTY_ADDRESS,
      recordedAt: CLOCK_S,
      alsoNotifiedUntil: null,
      proposed: null,
    });
  });

  test("proposed is never another tenant's: another tenant naming this tenant's order is answered as for an unknown id", async () => {
    const app = makeApp();
    const { orderId } = formedOrder(owner.address);
    for (const id of [orderId, "lb_00000000-0000-0000-0000-000000000000", "", "x".repeat(300)]) {
      const res = await read(app, stranger, id);
      expect(res.status, id).toBe(200);
      expect(res.body, id).toEqual({
        email: null,
        recordedAt: null,
        alsoNotifiedUntil: null,
        proposed: null,
      });
      expect(res.text, id).not.toContain("example.test");
    }
  });

  test("proposed is null once an address is recorded, for a declared company, for a party erased or labeled synthetic, and for a party address the rule does not take", async () => {
    const app = makeApp();
    // A declared company has no party.
    expect((await read(app, owner, declaredOrder(owner.address))).body.proposed).toBeNull();
    // A formed company whose party was erased.
    const erased = formedOrder(owner.address);
    expect(parties.erase(erased.partyId as string)).toBe(true);
    expect((await read(app, owner, erased.orderId)).body.proposed).toBeNull();
    // A labeled sandbox fixture is not a person: its address is not the Guardian's.
    const synthetic = formedOrder(owner.address, {
      email: "sandbox+fixture@example.test",
      synthetic: true,
    });
    expect((await read(app, owner, synthetic.orderId)).body.proposed).toBeNull();
    // A party address over 254 characters would be refused at the recording: it is not offered.
    const long = formedOrder(owner.address, { email: `${"p".repeat(250)}@example.test` });
    expect((await read(app, owner, long.orderId)).body.proposed).toBeNull();
    // Once an address is recorded, nothing is proposed, whatever the order.
    const formed = formedOrder(owner.address);
    expect((await read(app, owner, formed.orderId)).body.proposed).toBe(PARTY_ADDRESS);
    await record(app, { email: FIRST });
    expect((await read(app, owner, formed.orderId)).body).toEqual({
      email: FIRST,
      recordedAt: CLOCK_S,
      alsoNotifiedUntil: null,
      proposed: null,
    });
  });
});

describe("the ops line", () => {
  test("one guardian_email_recorded per write, carrying the version and the tenant shortened, and no line holds an address", async () => {
    const app = makeApp();
    const { orderId } = formedOrder(owner.address);
    await read(app, owner, orderId);
    await record(app, { email: FIRST });
    await record(app, { email: FIRST });
    await record(app, { email: SECOND });
    await record(app, { email: "not an address" });
    await read(app);
    expect(opsLines("guardian_email_recorded")).toEqual([
      { level: "info", tenant: ownerAccount.slice(0, 13), version: 1 },
      { level: "info", tenant: ownerAccount.slice(0, 13), version: 2 },
    ]);
    expect(printed.length).toBeGreaterThan(0);
    for (const line of printed) {
      expect(line).not.toContain("example.test");
      expect(line).not.toContain("@");
    }
  });
});
