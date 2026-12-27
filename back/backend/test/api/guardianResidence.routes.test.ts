/**
 * Where the Guardian lives, on REST: `GET /guardian-residence` serves the declaration's words, the
 * Guardian's notice and the Guardian's current declaration; `POST /guardian-residence` takes a
 * declaration, in the plan's order of checks, and writes one row for each one it takes. The public
 * `GET /legal-bodies/texts/guardian-notice` serves the notice the residence door shows.
 *
 * The two residence doors sit under a session protection of their own, with `Cache-Control:
 * private, no-store`. A declaration out of the beta's scope is recorded and answered 200 with the
 * one sentence of `residence_not_served`; a served one that follows it waits for an operator, and
 * the door writes the CRITICAL line that says so. An account with an operator's live exception for
 * exactly the place declared is answered served, while the row keeps the build's own answer for
 * the place. A declared home in a country of the blocked list writes its own CRITICAL line. No ops
 * line holds a country or a state.
 *
 * The database is real (in memory) and no provider or chain is called. Every key is one of anvil's
 * published test accounts, and every reason a made-up one that names nobody.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import type { Address } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { loadConfig } from "../../src/config/env";
import {
  type GuardianResidenceDoorDeps,
  RESIDENCE_DECLARATIONS_PER_DAY,
} from "../../src/identity/residenceDoors";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import {
  GUARDIAN_RESIDENCE_DECLARATION,
  GUARDIAN_RESIDENCE_HELD_SENTENCE,
  GUARDIAN_RESIDENCE_HELP,
  GUARDIAN_RESIDENCE_QUESTION,
} from "../../src/legalBody/texts/residenceDeclaration";
import { CHARTER_LEGAL_TEXTS, octoberLegalTexts } from "../../src/legalBody/texts/sets";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteResidenceRepository } from "../../src/persistence/residenceRepository";
import { listedOnly } from "../helpers/accessFixtures";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  ANVIL_ACCOUNT_4,
  recordHuman,
  recordIdentity,
  worldFor,
} from "../helpers/customerCompanyFixtures";
import {
  JWT_SECRET,
  type Json,
  type LegalBodyStores,
  answerOf,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { recordException } from "../helpers/residenceFixtures";

/** anvil's published accounts #2 and #3, both verified humans; #4 holds no World row. Test keys,
 *  never real wallets. */
const owner = ANVIL_ACCOUNT_2;
const other = ANVIL_ACCOUNT_3;
const unverified = ANVIL_ACCOUNT_4;
const OWNER_NULLIFIER = "0xnullifier-owner";

const PATH = "/guardian-residence";
const NOTICE_PATH = "/legal-bodies/texts/guardian-notice";
const DAY_MS = 24 * 60 * 60 * 1000;
/** 7 December 2026, 12:00 UTC. */
const T0 = Date.UTC(2026, 11, 7, 12);

/** The blocked set a deployment reads when SCREENING_BLOCKED_COUNTRIES is not set. */
const DEFAULT_BLOCKED = loadConfig({
  ARC_TESTNET_RPC_URL: "https://rpc.example",
  PLATFORM_PRIVATE_KEY: `0x${"a".repeat(64)}`,
}).identity.blockedCountries;

/** Every country and state the tests post: none may appear in an ops line. */
const PLACES = ["USA", "GBR", "ESP", "IRN", "TX", "CA", "NC"];

let db: Database.Database;
let s: LegalBodyStores;
let residences: SqliteResidenceRepository;
let identities: SqliteIdentityRepository;
let clock: number;
/** Every console line written in the test: the ops lines among them. */
let printed: string[];

/** The account of each signer, opened by its sign-in before each test (`signInAs`). */
let ownerAccount: AccountId;
let otherAccount: AccountId;
let unverifiedAccount: AccountId;

/** A session of `who`, signed in as the API signs a wallet in. */
const tokenOf = async (who: { address: Address }) => (await signInAs(sessionDepsOf(db), who)).token;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  residences = new SqliteResidenceRepository(db);
  identities = new SqliteIdentityRepository(db);
  clock = T0;
  printed = [];
  for (const stream of ["log", "warn", "error", "info"] as const)
    vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    });
  ownerAccount = (await signInAs(sessionDepsOf(db), owner)).accountId;
  otherAccount = (await signInAs(sessionDepsOf(db), other)).accountId;
  unverifiedAccount = (await signInAs(sessionDepsOf(db), unverified)).accountId;
  recordHuman(s.store, ownerAccount, OWNER_NULLIFIER, T0);
  recordHuman(s.store, otherAccount, "0xnullifier-other", T0);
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

/** The residence doors' deps of a test deployment with the switch on, serving the Charter pair
 *  (which names both needs), on the test's clock. */
function residenceDeps(over: Partial<GuardianResidenceDoorDeps> = {}): GuardianResidenceDoorDeps {
  return {
    repo: residences,
    environment: "sandbox",
    world: worldFor(s.store),
    identity: { repo: identities },
    texts: CHARTER_LEGAL_TEXTS,
    onSandbox: true,
    blockedCountries: DEFAULT_BLOCKED,
    now: () => clock,
    ...over,
  };
}

/** The API with the residence doors over `deps` (none when undefined), and whatever else `extra`
 *  wires. The website's origin is not `*`, so the public door's own CORS answer shows. */
function makeApp(deps: GuardianResidenceDoorDeps | undefined, extra: Partial<ApiDeps> = {}) {
  return buildApiApp({
    webOrigin: "https://app.example",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    guardianResidence: deps,
    ...extra,
  } as ApiDeps);
}
type App = ReturnType<typeof makeApp>;

async function read(app: App, who = owner) {
  const res = await app.request(PATH, {
    headers: { authorization: `Bearer ${await tokenOf(who)}` },
  });
  return { ...(await answerOf(res)), cache: res.headers.get("cache-control") };
}

async function post(app: App, body: unknown, who = owner) {
  const res = await app.request(PATH, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${await tokenOf(who)}`,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { ...(await answerOf(res)), cache: res.headers.get("cache-control") };
}

/** A declaration's body as the screen sends it, with the versions served. */
const declaring = (
  country: string,
  region?: string | null,
  over: Record<string, unknown> = {},
) => ({
  country,
  ...(region === undefined ? {} : { region }),
  wordingVersion: GUARDIAN_RESIDENCE_DECLARATION.version,
  guardianNoticeVersion: GUARDIAN_PRIVACY_NOTICE.version,
  ...over,
});

/** A REST refusal: the house envelope, with the code's fixed sentence. */
const refused = (status: number, code: string) => ({
  status,
  body: { error: { code, message: LEGAL_BODY_SENTENCES[code] } },
});

const rows = () => residences.declarations(ownerAccount);

/** The one sentence of a place out of scope. */
const NOT_SERVED = LEGAL_BODY_SENTENCES.residence_not_served;

describe("GET /guardian-residence", () => {
  test("where not required: nothing asked and nothing shown, private and not stored", async () => {
    const notAsked: GuardianResidenceDoorDeps[] = [
      // a test deployment with the switch off
      residenceDeps({ onSandbox: false }),
      // the October pair, which names no need, on a test deployment with the switch on…
      residenceDeps({ texts: octoberLegalTexts() }),
      // …and on production
      residenceDeps({ texts: octoberLegalTexts(), environment: "production" }),
    ];
    for (const deps of notAsked) {
      const answer = await read(makeApp(deps));
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({
        required: false,
        wording: null,
        guardianNotice: null,
        declared: null,
      });
      expect(answer.cache).toBe("private, no-store");
    }
  });

  test("where required: the declaration's words and the notice, word for word, and nothing declared yet", async () => {
    const answer = await read(makeApp(residenceDeps()));
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      required: true,
      wording: {
        id: "guardian-residence-declaration",
        version: GUARDIAN_RESIDENCE_DECLARATION.version,
        status: "draft",
        question: "Where do you live?",
        help: "Choose the country where you have your home. It is not always the country of your passport. If you live in the United States, choose your state too.",
        statement:
          "I live in the country, and for the United States the state, that I have chosen here. If that changes, I will tell Novi Corpus before I place another order.",
      },
      guardianNotice: {
        id: "guardian-privacy-notice",
        version: GUARDIAN_PRIVACY_NOTICE.version,
        status: "draft",
        text: GUARDIAN_PRIVACY_NOTICE.template,
      },
      declared: null,
    });
    expect(answer.body.wording.question).toBe(GUARDIAN_RESIDENCE_QUESTION);
    expect(answer.body.wording.help).toBe(GUARDIAN_RESIDENCE_HELP);
    expect(answer.cache).toBe("private, no-store");
  });

  test("on production with the draft texts, the door that would show them is 503 legal_text_not_approved", async () => {
    const answer = await read(makeApp(residenceDeps({ environment: "production" })));
    expect(answer).toMatchObject(refused(503, "legal_text_not_approved"));
    expect(answer.cache).toBe("private, no-store");
  });

  test("both doors need a session, and are not mounted without their deps", async () => {
    const app = makeApp(residenceDeps());
    expect((await app.request(PATH)).status).toBe(401);
    expect((await app.request(PATH, { method: "POST", body: "{}" })).status).toBe(401);
    const bare = makeApp(undefined);
    const token = await tokenOf(owner);
    expect(
      (await bare.request(PATH, { headers: { authorization: `Bearer ${token}` } })).status,
    ).toBe(404);
  });

  test("the current declaration: where it stands with the hold, the notice it was made with, and whether a later pass asks for it again", async () => {
    const app = makeApp(residenceDeps());
    expect((await post(app, declaring("USA", "TX"))).status).toBe(200);
    expect((await read(app)).body.declared).toEqual({
      country: "USA",
      region: "TX",
      declaredAt: T0,
      served: true,
      held: false,
      sentence: null,
      noticeCurrent: true,
      toConfirm: false,
    });

    // A pass completed after the declaration asks for it again at the next start.
    recordIdentity(identities, ownerAccount, { at: T0 + 1_000, expiresAt: T0 + 365 * DAY_MS });
    expect((await read(app)).body.declared.toConfirm).toBe(true);
    clock = T0 + 2_000;
    expect((await post(app, declaring("USA", "TX"))).status).toBe(200);
    expect((await read(app)).body.declared.toConfirm).toBe(false);

    // A declaration made with a notice no longer served.
    residences.appendDeclaration({
      tenantId: ownerAccount,
      nullifier: OWNER_NULLIFIER,
      country: "GBR",
      region: null,
      served: true,
      wordingVersion: GUARDIAN_RESIDENCE_DECLARATION.version,
      noticeVersion: "an-earlier-notice",
      environment: "sandbox",
      declaredAt: T0 + 3_000,
    });
    expect((await read(app)).body.declared).toMatchObject({
      country: "GBR",
      region: null,
      noticeCurrent: false,
    });
  });

  test("a declaration of another tenant, or written on another environment, is not read", async () => {
    const app = makeApp(residenceDeps());
    await post(app, declaring("USA", "TX"), other);
    residences.appendDeclaration({
      tenantId: ownerAccount,
      nullifier: OWNER_NULLIFIER,
      country: "GBR",
      region: null,
      served: true,
      wordingVersion: GUARDIAN_RESIDENCE_DECLARATION.version,
      noticeVersion: null,
      environment: "production",
      declaredAt: T0,
    });
    expect((await read(app)).body.declared).toBeNull();
  });

  test("the current declaration's sentence is the one the post answered for the same standing: not served, refused, held, accepted or served", async () => {
    const app = makeApp(residenceDeps());
    /** After each post, the read says what the post said. */
    const readsAsPosted = async (body: unknown) => {
      clock += 60_000;
      const answer = await post(app, body);
      expect(answer.status).toBe(200);
      const { served, held, sentence } = answer.body;
      expect((await read(app)).body.declared).toMatchObject({ served, held, sentence });
      return answer.body;
    };

    // Served and not held: no sentence.
    expect(await readsAsPosted(declaring("USA", "TX"))).toMatchObject({ sentence: null });
    // A place out of scope, a country and a state the beta does not serve.
    expect(await readsAsPosted(declaring("ESP"))).toMatchObject({ sentence: NOT_SERVED });
    expect(await readsAsPosted(declaring("USA", "NC"))).toMatchObject({ sentence: NOT_SERVED });
    // Served after one out of scope: held.
    expect(await readsAsPosted(declaring("GBR"))).toMatchObject({
      sentence: GUARDIAN_RESIDENCE_HELD_SENTENCE,
    });

    // Refused by an operator: the read says not served at once, as the next post does.
    residences.appendDecision({
      tenantId: ownerAccount,
      declarationId: 4,
      decision: "refused",
      reason: "the answers do not agree",
      operator: "ops.example",
      operatorOsUser: "ops",
      decidedAt: clock,
    });
    expect((await read(app)).body.declared).toMatchObject({
      served: false,
      held: false,
      sentence: NOT_SERVED,
    });
    expect(await readsAsPosted(declaring("USA", "CA"))).toMatchObject({ sentence: NOT_SERVED });

    // Accepted: no sentence on the read. No post follows: the day's five declarations are taken.
    residences.appendDecision({
      tenantId: ownerAccount,
      declarationId: 5,
      decision: "accepted",
      reason: "a slip in the first answer",
      operator: "ops.example",
      operatorOsUser: "ops",
      decidedAt: clock,
    });
    expect((await read(app)).body.declared).toMatchObject({
      served: true,
      held: false,
      sentence: null,
    });
  });
});

describe("POST /guardian-residence, in its order", () => {
  test("where not asked, 409 residence_not_asked, before anything else is read", async () => {
    for (const deps of [
      residenceDeps({ onSandbox: false }),
      residenceDeps({ texts: octoberLegalTexts(), environment: "production" }),
    ]) {
      const app = makeApp(deps);
      // An account with no World row, and a body that is not a declaration: still this refusal.
      expect(await post(app, { country: "XXX" }, unverified)).toMatchObject(
        refused(409, "residence_not_asked"),
      );
    }
    expect(residences.declarations(unverifiedAccount)).toEqual([]);
  });

  test("an account with no World row is refused by the real-human check, and nothing is written", async () => {
    const answer = await post(makeApp(residenceDeps()), declaring("USA", "TX"), unverified);
    expect(answer.status).toBe(403);
    expect(answer.body.error.code).toBe("guardian_not_verified");
    expect(answer.cache).toBe("private, no-store");
    expect(residences.declarations(unverifiedAccount)).toEqual([]);
  });

  test("five declarations in 24 hours; the sixth is 429 residence_declared_too_often, before its words are read; the count frees itself", async () => {
    expect(RESIDENCE_DECLARATIONS_PER_DAY).toBe(5);
    const app = makeApp(residenceDeps());
    for (let i = 0; i < 5; i += 1) {
      clock = T0 + i * 60_000;
      // A place out of scope is a declaration too.
      const body = i === 2 ? declaring("ESP") : declaring("USA", "TX");
      expect((await post(app, body)).status, String(i)).toBe(200);
    }
    // The first post is 24 hours old: still within the day.
    clock = T0 + DAY_MS;
    expect(await post(app, declaring("USA", "TX"))).toMatchObject(
      refused(429, "residence_declared_too_often"),
    );
    // Before the words: a stale version is not what it is told.
    expect(
      await post(app, declaring("USA", "TX", { wordingVersion: "an-earlier-wording" })),
    ).toMatchObject(refused(429, "residence_declared_too_often"));
    expect(rows()).toHaveLength(5);
    // The first post is more than 24 hours old: one more is taken.
    clock = T0 + DAY_MS + 1;
    expect((await post(app, declaring("USA", "TX"))).status).toBe(200);
    expect(rows()).toHaveLength(6);
    // Another tenant's count is its own.
    expect((await post(app, declaring("GBR"), other)).status).toBe(200);
  });

  test("the declaration's words must be the version served, else 409 residence_wording_outdated", async () => {
    const app = makeApp(residenceDeps());
    for (const wordingVersion of ["an-earlier-wording", undefined, 7, null])
      expect(
        await post(app, declaring("USA", "TX", { wordingVersion })),
        String(wordingVersion),
      ).toMatchObject(refused(409, "residence_wording_outdated"));
    // Before the notice and the place.
    expect(
      await post(app, {
        country: "XXX",
        wordingVersion: "an-earlier-wording",
      }),
    ).toMatchObject(refused(409, "residence_wording_outdated"));
    expect(rows()).toEqual([]);
  });

  test("where the notice is shown, its version must be sent back, else 409 guardian_notice_required, and be the one served, else 409 guardian_notice_outdated", async () => {
    const app = makeApp(residenceDeps());
    for (const guardianNoticeVersion of [undefined, null, 7, ["x"]])
      expect(
        await post(app, declaring("USA", "TX", { guardianNoticeVersion })),
        String(guardianNoticeVersion),
      ).toMatchObject(refused(409, "guardian_notice_required"));
    expect(
      await post(app, declaring("USA", "TX", { guardianNoticeVersion: "an-earlier-notice" })),
    ).toMatchObject(refused(409, "guardian_notice_outdated"));
    // Before the place.
    expect(
      await post(app, declaring("XXX", null, { guardianNoticeVersion: undefined })),
    ).toMatchObject(refused(409, "guardian_notice_required"));
    expect(rows()).toEqual([]);
  });

  test("the country and the state by the rule, else 400 residence_not_valid; a code is trimmed and upper-cased", async () => {
    const app = makeApp(residenceDeps());
    const notValid: [unknown, unknown][] = [
      ["US", "TX"], // two letters
      ["XXX", null], // not an assigned code
      ["USA", "ZZ"], // not a state
      ["USA", undefined], // the United States with no state
      ["USA", null],
      ["GBR", "TX"], // a state for another country
      ["GBR", ""],
      ["ESP", "CA"],
      ["U SA", "TX"],
      ["ÜSA", "TX"],
      [undefined, undefined],
      [840, "TX"],
      ["USA", 12],
      ["USA", "T"],
      ["USA", "TXX"],
    ];
    for (const [country, region] of notValid) {
      const body = { ...declaring("x"), country, region };
      expect(await post(app, body), `${String(country)} ${String(region)}`).toMatchObject(
        refused(400, "residence_not_valid"),
      );
    }
    expect(rows()).toEqual([]);
    const passed = await post(app, declaring("usa ", " tx"));
    expect(passed.status).toBe(200);
    expect(passed.body).toMatchObject({ country: "USA", region: "TX" });
    expect(rows().map((r) => [r.country, r.region])).toEqual([["USA", "TX"]]);
  });

  test("on production with the draft texts, 503 legal_text_not_approved, and nothing is written", async () => {
    const app = makeApp(residenceDeps({ environment: "production" }));
    const answer = await post(app, declaring("USA", "TX"));
    expect(answer).toMatchObject(refused(503, "legal_text_not_approved"));
    expect(answer.cache).toBe("private, no-store");
    expect(rows()).toEqual([]);
  });

  test("a body that is not JSON is the house's 400, and nothing is written", async () => {
    const answer = await post(makeApp(residenceDeps()), "{not json");
    expect(answer.status).toBe(400);
    expect(answer.body.error.code).toBe("validation_error");
    expect(rows()).toEqual([]);
  });

  test("where the access list is required, an account not on it is answered 403 access_by_invitation first, private and not stored: no row, no ops line", async () => {
    const app = makeApp(residenceDeps(), { access: listedOnly([]) });
    const answer = await post(app, declaring("USA", "TX"));
    expect(answer).toMatchObject(refused(403, "access_by_invitation"));
    expect(answer.cache).toBe("private, no-store");
    expect(rows()).toEqual([]);
    expect(printed.filter((line) => line.includes('"opslog"'))).toEqual([]);
  });

  test("the list comes before residence_not_asked, and before the real-human check", async () => {
    const notAsked = makeApp(residenceDeps({ onSandbox: false }), { access: listedOnly([]) });
    expect(await post(notAsked, declaring("USA", "TX"))).toMatchObject(
      refused(403, "access_by_invitation"),
    );
    const app = makeApp(residenceDeps(), { access: listedOnly([]) });
    expect(await post(app, declaring("USA", "TX"), unverified)).toMatchObject(
      refused(403, "access_by_invitation"),
    );
    expect(residences.declarations(unverifiedAccount)).toEqual([]);
    expect(rows()).toEqual([]);
  });

  test("an account on the list declares as before: 200 and one row", async () => {
    const app = makeApp(residenceDeps(), { access: listedOnly([ownerAccount]) });
    expect((await post(app, declaring("USA", "TX"))).status).toBe(200);
    expect(rows()).toHaveLength(1);
  });

  test("the read stays open to an account not on the list", async () => {
    const app = makeApp(residenceDeps(), { access: listedOnly([]) });
    expect((await read(app)).status).toBe(200);
  });

  test("where the list is not required, the post goes on as before and the list is never read", async () => {
    const isListed = vi.fn(() => false);
    const app = makeApp(residenceDeps(), { access: { required: false, isListed } });
    expect((await post(app, declaring("USA", "TX"))).status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(isListed).not.toHaveBeenCalled();
  });
});

describe("POST /guardian-residence, what it writes and answers", () => {
  test("a served declaration: one row, answered served and not held, with no sentence", async () => {
    const answer = await post(makeApp(residenceDeps()), declaring("USA", "TX"));
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      country: "USA",
      region: "TX",
      declaredAt: T0,
      served: true,
      held: false,
      sentence: null,
    });
    expect(answer.cache).toBe("private, no-store");
    expect(rows()).toEqual([
      {
        declarationId: 1,
        tenantId: ownerAccount.toLowerCase(),
        nullifier: OWNER_NULLIFIER,
        country: "USA",
        region: "TX",
        served: true,
        wordingVersion: GUARDIAN_RESIDENCE_DECLARATION.version,
        noticeVersion: GUARDIAN_PRIVACY_NOTICE.version,
        environment: "sandbox",
        declaredAt: T0,
      },
    ]);
    expect(opsLines("guardian_residence_declared")).toEqual([
      { tenant: ownerAccount.slice(0, 13), served: true },
    ]);
  });

  test("a place out of scope is recorded and answered 200, not served, with the one sentence", async () => {
    const answer = await post(makeApp(residenceDeps()), declaring("ESP"));
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      country: "ESP",
      region: null,
      declaredAt: T0,
      served: false,
      held: false,
      sentence: NOT_SERVED,
    });
    expect(rows()).toMatchObject([{ country: "ESP", region: null, served: false }]);
    // North Carolina is a state the declaration takes, and the beta does not serve.
    clock += 60_000;
    expect((await post(makeApp(residenceDeps()), declaring("USA", "NC"))).body).toMatchObject({
      served: false,
      sentence: NOT_SERVED,
    });
    expect(opsLines("guardian_residence_declared")).toEqual([
      { tenant: ownerAccount.slice(0, 13), served: false },
      { tenant: ownerAccount.slice(0, 13), served: false },
    ]);
  });

  test("a repeat of the same place writes a second row", async () => {
    const app = makeApp(residenceDeps());
    await post(app, declaring("GBR"));
    clock += 60_000;
    const again = await post(app, declaring("GBR"));
    expect(again.body).toMatchObject({ served: true, held: false, sentence: null });
    expect(rows().map((r) => [r.declarationId, r.country])).toEqual([
      [1, "GBR"],
      [2, "GBR"],
    ]);
  });

  test("a served declaration after one out of scope is held: 200 with the held sentence, a CRITICAL line with no place, and GET reads it held", async () => {
    const app = makeApp(residenceDeps());
    await post(app, declaring("ESP"));
    clock += 60_000;
    const held = await post(app, declaring("USA", "TX"));
    expect(held.status).toBe(200);
    expect(held.body).toEqual({
      country: "USA",
      region: "TX",
      declaredAt: clock,
      served: true,
      held: true,
      sentence: GUARDIAN_RESIDENCE_HELD_SENTENCE,
    });
    expect(GUARDIAN_RESIDENCE_HELD_SENTENCE).toBe(
      "We are checking by hand what you told us about where you live, which can take up to two working days.",
    );
    expect(opsLines("guardian_residence_held")).toEqual([
      {
        level: "error",
        severity: "CRITICAL",
        tenant: ownerAccount.slice(0, 13),
        declarationId: 2,
      },
    ]);
    expect((await read(app)).body.declared).toMatchObject({ served: true, held: true });

    // Still held: a second served answer is held, and said again.
    clock += 60_000;
    expect((await post(app, declaring("GBR"))).body).toMatchObject({ held: true });
    expect(opsLines("guardian_residence_held")).toHaveLength(2);

    // Accepted: GET reads it not held, and a further served post writes no such line.
    residences.appendDecision({
      tenantId: ownerAccount,
      declarationId: 3,
      decision: "accepted",
      reason: "a slip in the first answer",
      operator: "ops.example",
      operatorOsUser: "ops",
      decidedAt: clock,
    });
    expect((await read(app)).body.declared).toMatchObject({ served: true, held: false });
    clock += 60_000;
    expect((await post(app, declaring("USA", "CA"))).body).toMatchObject({
      served: true,
      held: false,
      sentence: null,
    });
    expect(opsLines("guardian_residence_held")).toHaveLength(2);
  });

  test("refused by an operator, the answers say not served, as the gate does, until an operator accepts", async () => {
    const app = makeApp(residenceDeps());
    await post(app, declaring("ESP"));
    clock += 60_000;
    await post(app, declaring("USA", "TX"));
    residences.appendDecision({
      tenantId: ownerAccount,
      declarationId: 2,
      decision: "refused",
      reason: "the answers do not agree",
      operator: "ops.example",
      operatorOsUser: "ops",
      decidedAt: clock,
    });
    expect((await read(app)).body.declared).toMatchObject({
      country: "USA",
      served: false,
      held: false,
    });
    clock += 60_000;
    expect((await post(app, declaring("GBR"))).body).toMatchObject({
      country: "GBR",
      served: false,
      held: false,
      sentence: NOT_SERVED,
    });
    // The row records the place's own flag; no held line is written for a refused account.
    expect(rows().at(-1)?.served).toBe(true);
    expect(opsLines("guardian_residence_held")).toHaveLength(1);
  });

  test("with an operator's live exception for Spain: the post answers served, not held, with no sentence; the row keeps served false; the line says excepted; GET reads it served", async () => {
    // The deployment's environment: the doors read only the rows written with it.
    recordException(residences, ownerAccount, { country: "ESP" }, "granted", {
      environment: "sandbox",
    });
    const app = makeApp(residenceDeps());
    const answer = await post(app, declaring("ESP"));
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      country: "ESP",
      region: null,
      declaredAt: T0,
      served: true,
      held: false,
      sentence: null,
    });
    expect(rows()).toMatchObject([{ country: "ESP", region: null, served: false }]);
    expect(opsLines("guardian_residence_declared")).toStrictEqual([
      { tenant: ownerAccount.slice(0, 13), served: false, excepted: true },
    ]);
    expect(opsLines("guardian_residence_held")).toEqual([]);
    expect((await read(app)).body.declared).toMatchObject({
      country: "ESP",
      region: null,
      served: true,
      held: false,
      sentence: null,
    });
    // No line holds the place.
    for (const line of printed.filter((l) => l.includes('"opslog"')))
      for (const place of PLACES) expect(line, line).not.toMatch(new RegExp(`\\b${place}\\b`, "i"));
  });

  test("Spain declared before the exception, then the exception, then Spain again: served, never held", async () => {
    const app = makeApp(residenceDeps());
    expect((await post(app, declaring("ESP"))).body).toMatchObject({
      served: false,
      held: false,
      sentence: NOT_SERVED,
    });
    recordException(residences, ownerAccount, { country: "ESP" }, "granted", {
      environment: "sandbox",
    });
    clock += 60_000;
    expect((await post(app, declaring("ESP"))).body).toMatchObject({
      served: true,
      held: false,
      sentence: null,
    });
    expect(rows().map((r) => r.served)).toEqual([false, false]);
    expect(opsLines("guardian_residence_declared")).toStrictEqual([
      { tenant: ownerAccount.slice(0, 13), served: false },
      { tenant: ownerAccount.slice(0, 13), served: false, excepted: true },
    ]);
    expect(opsLines("guardian_residence_held")).toEqual([]);
  });

  test("without a live exception for the place declared, on this environment, the post and the read answer as before, and the line carries no excepted key", async () => {
    // One for another place, one withdrawn, one written on another environment.
    recordException(residences, ownerAccount, { country: "FRA" }, "granted", {
      environment: "sandbox",
    });
    recordException(residences, ownerAccount, { country: "ESP" }, "granted", {
      environment: "production",
    });
    recordException(residences, otherAccount, { country: "ESP" }, "granted", {
      environment: "sandbox",
    });
    recordException(residences, otherAccount, { country: "ESP" }, "withdrawn", {
      environment: "sandbox",
    });
    const app = makeApp(residenceDeps());
    for (const who of [owner, other]) {
      const answer = await post(app, declaring("ESP"), who);
      expect(answer.body).toEqual({
        country: "ESP",
        region: null,
        declaredAt: T0,
        served: false,
        held: false,
        sentence: NOT_SERVED,
      });
      expect((await read(app, who)).body.declared).toMatchObject({
        served: false,
        held: false,
        sentence: NOT_SERVED,
      });
    }
    expect(opsLines("guardian_residence_declared")).toStrictEqual([
      { tenant: ownerAccount.slice(0, 13), served: false },
      { tenant: otherAccount.slice(0, 13), served: false },
    ]);
    // A served place, with an exception for another place: as before, no key.
    clock += 60_000;
    expect((await post(app, declaring("USA", "TX"), other)).body).toMatchObject({
      served: true,
      held: true,
    });
    expect(opsLines("guardian_residence_declared").at(-1)).toStrictEqual({
      tenant: otherAccount.slice(0, 13),
      served: true,
    });
  });

  test("a home in a country of the default blocked list writes its CRITICAL line, with no place; Spain writes neither line", async () => {
    expect(DEFAULT_BLOCKED.has("IRN")).toBe(true);
    const app = makeApp(residenceDeps());
    await post(app, declaring("ESP"));
    expect(opsLines("guardian_residence_blocked_country")).toEqual([]);
    expect(opsLines("guardian_residence_held")).toEqual([]);
    clock += 60_000;
    const iran = await post(app, declaring("IRN"));
    expect(iran.body).toMatchObject({ served: false, sentence: NOT_SERVED });
    expect(opsLines("guardian_residence_blocked_country")).toEqual([
      {
        level: "error",
        severity: "CRITICAL",
        tenant: ownerAccount.slice(0, 13),
        declarationId: 2,
      },
    ]);
    expect(opsLines("guardian_residence_held")).toEqual([]);
  });

  test("no ops line holds a country or a state", async () => {
    const app = makeApp(residenceDeps());
    for (const body of [
      declaring("ESP"),
      declaring("USA", "TX"),
      declaring("IRN"),
      declaring("USA", "NC"),
      declaring("GBR"),
    ]) {
      clock += 60_000;
      expect((await post(app, body)).status).toBe(200);
    }
    const lines = printed.filter((line) => line.includes('"opslog"'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines)
      for (const place of PLACES) expect(line, line).not.toMatch(new RegExp(`\\b${place}\\b`, "i"));
  });

  test("where the notice is not shown, no version is asked and none is stored, whatever the client sent", async () => {
    // A pair naming the residence alone: the declaration asked, no notice shown.
    const app = makeApp(
      residenceDeps({ texts: { productionNeeds: ["guardian_residence_scope"] } }),
    );
    const view = await read(app);
    expect(view.body).toMatchObject({ required: true, guardianNotice: null });
    const answer = await post(app, declaring("USA", "TX", { guardianNoticeVersion: "anything" }));
    expect(answer.status).toBe(200);
    expect(rows()).toMatchObject([{ noticeVersion: null }]);
    expect((await read(app)).body.declared.noticeCurrent).toBe(true);
  });
});

describe("GET /legal-bodies/texts/guardian-notice", () => {
  test("where the notice is shown: its four fields, public for five minutes, the same text the residence door shows, to any origin", async () => {
    const app = makeApp(residenceDeps());
    const res = await app.request(NOTICE_PATH, {
      headers: { origin: "https://elsewhere.example" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as Json;
    expect(body).toEqual({
      id: "guardian-privacy-notice",
      version: GUARDIAN_PRIVACY_NOTICE.version,
      status: "draft",
      text: GUARDIAN_PRIVACY_NOTICE.template,
    });
    expect(body.text).toBe((await read(app)).body.guardianNotice.text);
  });

  test("where none is shown, 404 guardian_notice_not_shown, not stored", async () => {
    for (const deps of [
      residenceDeps({ onSandbox: false }),
      residenceDeps({ texts: octoberLegalTexts(), environment: "production" }),
    ]) {
      const res = await makeApp(deps).request(NOTICE_PATH);
      expect(await answerOf(res)).toMatchObject(refused(404, "guardian_notice_not_shown"));
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("on production, a draft notice is 503 legal_text_not_approved, not stored", async () => {
    const res = await makeApp(residenceDeps({ environment: "production" })).request(NOTICE_PATH);
    expect(await answerOf(res)).toMatchObject(refused(503, "legal_text_not_approved"));
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("a deployment that wires no residence deps does not mount it", async () => {
    expect((await makeApp(undefined).request(NOTICE_PATH)).status).toBe(404);
  });
});

test("/world-id/me gains no key from a declaration", async () => {
  const world = worldFor(s.store);
  const app = makeApp(residenceDeps({ world }), {
    worldId: world,
    legalBodyOrders: legalBodyOrderDeps(s, { world }),
  });
  const me = async () =>
    answerOf(
      await app.request("/world-id/me", {
        headers: { authorization: `Bearer ${await tokenOf(owner)}` },
      }),
    );
  const before = await me();
  expect(before.status).toBe(200);
  await post(app, declaring("USA", "TX"));
  const after = await me();
  expect(after.body).toEqual(before.body);
  expect(after.text).not.toMatch(/residence|declar|"USA"|"TX"/i);
});

test("main.ts wires the doors on every deployment: one record of declarations, the deployment's environment, the switch, and the blocked set the identity record reads", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  expect(main.match(/new SqliteResidenceRepository\(/g)).toHaveLength(1);
  const at = main.indexOf("const guardianResidence: GuardianResidenceDoorDeps = {");
  expect(at).toBeGreaterThan(-1);
  const wiring = main.slice(at, main.indexOf("};", at));
  expect(wiring).toContain("repo: residences,");
  expect(wiring).toContain("environment: legalBodyEnvironment(cfg),");
  expect(wiring).toContain("world: worldId,");
  expect(wiring).toContain("identity,");
  expect(wiring).toContain("texts: legalTexts,");
  expect(wiring).toContain("onSandbox: cfg.legalBodyGuardianScopeOnSandbox ?? false,");
  expect(wiring).toContain("blockedCountries: cfg.identity.blockedCountries,");
  expect(main).toContain("    guardianResidence,\n");
});
