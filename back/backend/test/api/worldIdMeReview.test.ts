import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import type { WorldIdDeps } from "../../src/api/routes/worldId";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteDocumentIndexRepository } from "../../src/persistence/documentIndexRepository";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import type { ScreeningRow } from "../../src/persistence/screeningRepository";
import type { ScreeningDeps } from "../../src/screening/wiring";
import { sessionDepsOf, signInAs } from "../helpers/accounts";
import { customerCompanyDeps, recordHuman, worldFor } from "../helpers/customerCompanyFixtures";
import { DeletableMemoryDocumentStore } from "../helpers/deletableDocumentStore";
import {
  type Json,
  type LegalBodyStores,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { clearScreening } from "../helpers/screeningFixtures";

/**
 * `GET /world-id/me` carries a `review` block beside `identity`, under the same condition (a
 * legal-body door mounted): whether the account has an open hold of the door checks, so the
 * website can say so before the customer spends a door. The state only: never why, never a list
 * entry, a name or an address. On a sandbox it reads `none` unless the test switch is on.
 *
 * The database is real (in memory). Every name is a made-up fixture, every account an invented
 * address.
 */

const JWT_SECRET = "test-jwt-secret-that-is-long-enough-to-be-plausible";
/** 10 November 2026, 12:00 UTC. */
const T0 = Date.UTC(2026, 10, 10, 12);
/** The wallets that sign in, EIP-55 checksummed; their rows are under the accounts they open. */
const HELD = getAddress("0x00000000000000000000000000000000000000f1");
const OTHER = getAddress("0x00000000000000000000000000000000000000f2");
/** The subjects of the hits, and what the operator wrote: none of it may reach the answer. */
const COMPANY_NAME = "Example Harbour Trading DAO LLC";
const WALLET = "0x00000000000000000000000000000000c0ffee01";
const ENTRY_ID = "entry-example-4711";
const REASON = "matched the listed entry by name and address";
const OPERATOR = "ops.example";

type Environment = "sandbox" | "production";
type Door = "legalBodyOrders" | "customerCompanies";

let db: Database.Database;
let s: LegalBodyStores;
let world: WorldIdDeps;
let heldAccount: AccountId;
let otherAccount: AccountId;

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db);
  heldAccount = (await signInAs(sessionDepsOf(db), { address: HELD }, JWT_SECRET)).accountId;
  otherAccount = (await signInAs(sessionDepsOf(db), { address: OTHER }, JWT_SECRET)).accountId;
  s = openLegalBodyStores(db);
  world = worldFor(s.store);
  recordHuman(s.store, heldAccount, "0xnullifier-held", T0);
  recordHuman(s.store, otherAccount, "0xnullifier-other", T0);
});
afterEach(() => {
  db.close();
});

/** The door checks over this test's database: production's, or a sandbox's with the switch. */
function screeningOn(environment: Environment, switchOn = false): ScreeningDeps {
  const production = clearScreening(db, () => T0);
  if (environment === "production") return production;
  return { ...production, environment: "sandbox", enforce: switchOn };
}

/** The API with World ID, the door checks `screening`, and the one door named on `environment`
 *  (no door when `door` is undefined). */
function makeApp(
  door: Door | undefined,
  environment: Environment,
  screening: ScreeningDeps | undefined,
) {
  const documents = new SqliteDocumentIndexRepository(db);
  const docStore = new DeletableMemoryDocumentStore();
  const deps: Partial<ApiDeps> = {
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    ...sessionDepsOf(db),
    repo: new SqliteEntityRepository(db),
    docStore,
    worldId: world,
    screening,
    legalBodyOrders:
      door === "legalBodyOrders" ? legalBodyOrderDeps(s, { world, environment }) : undefined,
    customerCompanies:
      door === "customerCompanies"
        ? { ...customerCompanyDeps(s, Date.now, { world, environment }), documents, docStore }
        : undefined,
  };
  return buildApiApp(deps as ApiDeps);
}

/** The `GET /world-id/me` answer to a session of `wallet`, and its raw text. */
async function me(
  app: ReturnType<typeof makeApp>,
  wallet: Address,
): Promise<{ body: Json; text: string }> {
  const { token } = await signInAs(sessionDepsOf(db), { address: wallet }, JWT_SECRET);
  const res = await app.request("/world-id/me", { headers: { authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  const text = await res.text();
  return { body: JSON.parse(text), text };
}

/** A verdict on the account, as a door's check writes it. */
function verdict(
  deps: ScreeningDeps,
  tenantId: string,
  result: "clear" | "hit",
  subject: { kind: "company_name" | "wallet"; key: string } = {
    kind: "company_name",
    key: COMPANY_NAME,
  },
): ScreeningRow {
  return deps.repo.appendScreened({
    tenantId,
    ...subject,
    moment: "door",
    provider: "sandbox",
    providerScope: null,
    result,
    matches: result === "hit" ? [{ id: ENTRY_ID, score: 0.93 }] : [],
    partial: false,
    environment: deps.environment,
    at: T0,
  });
}

/** An operator's decision on a hit. */
function decide(deps: ScreeningDeps, hit: ScreeningRow, result: "cleared" | "confirmed"): void {
  deps.repo.appendDecision({
    decides: hit.screeningId,
    result,
    reasonCode: result === "confirmed" ? "listed_party" : "not_the_listed_party",
    reason: REASON,
    operator: OPERATOR,
    operatorOsUser: "ops",
    at: T0 + 1,
  });
}

describe.each(["legalBodyOrders", "customerCompanies"] as const)(
  "GET /world-id/me with only %s mounted",
  (door) => {
    test("an account with no hold reads none", async () => {
      const screening = screeningOn("production");
      const app = makeApp(door, "production", screening);
      // No row at all.
      expect((await me(app, HELD)).body.review).toEqual({ state: "none" });
      // A clear verdict.
      verdict(screening, heldAccount, "clear");
      expect((await me(app, HELD)).body.review).toEqual({ state: "none" });
      // A hit an operator cleared.
      const hit = verdict(screening, otherAccount, "hit");
      decide(screening, hit, "cleared");
      expect((await me(app, OTHER)).body.review).toEqual({ state: "none" });
    });

    test("an open hit reads under_review, a confirmed one not_served", async () => {
      const screening = screeningOn("production");
      const app = makeApp(door, "production", screening);
      const hit = verdict(screening, heldAccount, "hit");
      expect((await me(app, HELD)).body.review).toEqual({ state: "under_review" });
      // Another account's hold is not this one's.
      expect((await me(app, OTHER)).body.review).toEqual({ state: "none" });

      decide(screening, hit, "confirmed");
      expect((await me(app, HELD)).body.review).toEqual({ state: "not_served" });
      expect((await me(app, OTHER)).body.review).toEqual({ state: "none" });
    });

    test("a sandbox reads none whatever the table says", async () => {
      const screening = screeningOn("sandbox");
      const app = makeApp(door, "sandbox", screening);
      // Rows written by hand: an open hit on one account, a confirmed one on the other.
      verdict(screening, heldAccount, "hit");
      decide(screening, verdict(screening, otherAccount, "hit"), "confirmed");
      expect(screening.repo.tenantHold(heldAccount)).toBe("under_review");
      expect(screening.repo.tenantHold(otherAccount)).toBe("not_served");

      expect((await me(app, HELD)).body.review).toEqual({ state: "none" });
      expect((await me(app, OTHER)).body.review).toEqual({ state: "none" });
    });

    test("a sandbox with the test switch on reads the table", async () => {
      const screening = screeningOn("sandbox", true);
      const app = makeApp(door, "sandbox", screening);
      verdict(screening, heldAccount, "hit");
      decide(screening, verdict(screening, otherAccount, "hit"), "confirmed");

      expect((await me(app, HELD)).body.review).toEqual({ state: "under_review" });
      expect((await me(app, OTHER)).body.review).toEqual({ state: "not_served" });
    });

    test("the block carries the state and nothing else", async () => {
      const screening = screeningOn("production");
      const app = makeApp(door, "production", screening);
      verdict(screening, heldAccount, "hit");
      verdict(screening, heldAccount, "hit", { kind: "wallet", key: WALLET });
      decide(screening, verdict(screening, otherAccount, "hit"), "confirmed");

      for (const [tenantId, state] of [
        [HELD, "under_review"],
        [OTHER, "not_served"],
      ] as const) {
        const { body, text } = await me(app, tenantId);
        expect(Object.keys(body.review), tenantId).toEqual(["state"]);
        expect(body.review.state, tenantId).toBe(state);
        // Never why: no entry, no name, no address, nothing the operator wrote, anywhere.
        for (const secret of [
          ENTRY_ID,
          COMPANY_NAME,
          COMPANY_NAME.toLowerCase(),
          WALLET,
          REASON,
          OPERATOR,
          "listed_party",
          "sandbox",
        ])
          expect(text, `${tenantId} ${secret}`).not.toContain(secret);
      }
    });

    test("without the door checks wired: none", async () => {
      for (const environment of ["sandbox", "production"] as const) {
        const { body } = await me(makeApp(door, environment, undefined), HELD);
        expect(body.review, environment).toEqual({ state: "none" });
      }
    });
  },
);

describe("GET /world-id/me with neither legal-body door mounted", () => {
  test("the answer carries no review block, as it carries no identity", async () => {
    const screening = screeningOn("production");
    verdict(screening, heldAccount, "hit");
    const { body } = await me(makeApp(undefined, "production", screening), HELD);
    expect(body).not.toHaveProperty("review");
    expect(body).not.toHaveProperty("identity");
  });
});

/**
 * main.ts boots against a chain and has no injectable seam, so this reads the file, as the other
 * composition guards do: the app is handed the one wiring the doors read.
 */
test("the composition root hands the checks it built once to the app", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "src", "api", "main.ts"), "utf8");
  const builtAt = main.indexOf("const screening = screeningWiringOf(cfg, db);");
  const appAt = main.indexOf("const app = buildApiApp({");
  expect(builtAt, "the wiring was not found").toBeGreaterThan(0);
  expect(builtAt).toBeLessThan(appAt);
  expect(main.slice(appAt, main.indexOf("\n  });", appAt))).toMatch(/^ {4}screening,$/m);
});
