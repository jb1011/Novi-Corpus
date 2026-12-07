/**
 * The Guardian's declarations of where they live and the operator's decisions on a held answer:
 * the two append-only tables, the guards the database holds, and the repository's shape check.
 *
 * The database is real (in memory). Every tenant is an invented address.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  type NewResidenceDecision,
  type NewResidenceDeclaration,
  SqliteResidenceRepository,
} from "../../src/persistence/residenceRepository";

/** 7 December 2026, 12:00 UTC. */
const T0 = Date.UTC(2026, 11, 7, 12);
/** A tenant id as the session spells it: EIP-55 checksummed, with letters for the checksum to case. */
const tenant = (n: number) => getAddress(`0x${"ef".repeat(18)}${n.toString(16).padStart(4, "0")}`);

let db: Database.Database;
let repo: SqliteResidenceRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteResidenceRepository(db);
});
afterEach(() => db.close());

function declaration(
  tenantId: string,
  over: Partial<NewResidenceDeclaration> = {},
): NewResidenceDeclaration {
  return {
    tenantId,
    nullifier: "0xnullifier-1",
    country: "USA",
    region: "TX",
    served: true,
    wordingVersion: "wording-1",
    noticeVersion: "notice-1",
    environment: "production",
    declaredAt: T0,
    ...over,
  };
}

function decision(
  tenantId: string,
  declarationId: number,
  over: Partial<NewResidenceDecision> = {},
): NewResidenceDecision {
  return {
    tenantId,
    declarationId,
    decision: "accepted",
    reason: "a slip in the first answer",
    operator: "ops.example",
    operatorOsUser: "ops",
    decidedAt: T0,
    ...over,
  };
}

const count = (table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** A declaration's row as raw SQL writes it, the database's guards alone in its way. */
function rawDeclaration(over: Record<string, unknown> = {}, verb = "INSERT") {
  return db
    .prepare(
      `${verb} INTO guardian_residence_declarations
         (declaration_id, tenant_id, nullifier, country, region, served, wording_version,
          notice_version, environment, declared_at)
       VALUES (@declaration_id, @tenant_id, @nullifier, @country, @region, @served,
               @wording_version, @notice_version, @environment, @declared_at)`,
    )
    .run({
      declaration_id: null,
      tenant_id: "0xabc",
      nullifier: null,
      country: "USA",
      region: "TX",
      served: 1,
      wording_version: "wording-1",
      notice_version: null,
      environment: "production",
      declared_at: T0,
      ...over,
    });
}

/** A decision's row as raw SQL writes it. */
function rawDecision(over: Record<string, unknown> = {}, verb = "INSERT") {
  return db
    .prepare(
      `${verb} INTO guardian_residence_decisions
         (decision_id, tenant_id, declaration_id, decision, reason, operator, operator_os_user,
          decided_at)
       VALUES (@decision_id, @tenant_id, @declaration_id, @decision, @reason, @operator,
               @operator_os_user, @decided_at)`,
    )
    .run({
      decision_id: null,
      tenant_id: "0xabc",
      declaration_id: 1,
      decision: "accepted",
      reason: "a slip in the first answer",
      operator: "ops.example",
      operator_os_user: null,
      decided_at: T0,
      ...over,
    });
}

describe("SqliteResidenceRepository", () => {
  test("a declaration appends and reads back, its wallet in lower case, under any spelling of it", () => {
    const stored = repo.appendDeclaration(declaration(tenant(1)));
    expect(stored).toEqual({
      ...declaration(tenant(1).toLowerCase()),
      declarationId: 1,
    });
    expect(repo.latestDeclaration(tenant(1), "production")).toEqual(stored);
    expect(repo.latestDeclaration(tenant(1).toLowerCase(), "production")).toEqual(stored);
    expect(repo.declarations(tenant(1).toLowerCase())).toEqual([stored]);
  });

  test("the latest declaration is the highest id of the tenant on the environment asked", () => {
    repo.appendDeclaration(declaration(tenant(1), { country: "ESP", region: null, served: false }));
    const sandbox = repo.appendDeclaration(declaration(tenant(1), { environment: "sandbox" }));
    const latest = repo.appendDeclaration(declaration(tenant(1), { country: "GBR", region: null }));
    repo.appendDeclaration(declaration(tenant(2)));
    expect(repo.latestDeclaration(tenant(1), "production")).toEqual(latest);
    expect(repo.latestDeclaration(tenant(1), "sandbox")).toEqual(sandbox);
    expect(repo.latestDeclaration(tenant(3), "production")).toBeUndefined();
    expect(repo.declarations(tenant(1)).map((d) => d.declarationId)).toEqual([1, 2, 3]);
  });

  test("the latest answer not served before a declaration, by its stored flag, on its environment", () => {
    const esp = repo.appendDeclaration(
      declaration(tenant(1), { country: "ESP", region: null, served: false }),
    );
    repo.appendDeclaration(
      declaration(tenant(1), {
        country: "ESP",
        region: null,
        served: false,
        environment: "sandbox",
      }),
    );
    const tx = repo.appendDeclaration(declaration(tenant(1)));
    const nc = repo.appendDeclaration(declaration(tenant(1), { region: "NC", served: false }));
    expect(repo.latestNotServed(tenant(1), "production", tx.declarationId)).toEqual(esp);
    expect(repo.latestNotServed(tenant(1), "production", nc.declarationId + 1)).toEqual(nc);
    expect(repo.latestNotServed(tenant(1), "production", esp.declarationId)).toBeUndefined();
    expect(repo.latestNotServed(tenant(1), "sandbox", tx.declarationId)?.environment).toBe(
      "sandbox",
    );
    expect(repo.latestNotServed(tenant(2), "production", 100)).toBeUndefined();
  });

  test("the count of a tenant's declarations made at or after a time, of every environment, under any spelling of the wallet", () => {
    repo.appendDeclaration(declaration(tenant(1), { declaredAt: T0 - 1 }));
    repo.appendDeclaration(declaration(tenant(1), { declaredAt: T0 }));
    repo.appendDeclaration(declaration(tenant(1), { declaredAt: T0 + 5, environment: "sandbox" }));
    repo.appendDeclaration(
      declaration(tenant(1), { declaredAt: T0 + 9, country: "ESP", region: null, served: false }),
    );
    repo.appendDeclaration(declaration(tenant(2), { declaredAt: T0 + 9 }));
    expect(repo.countDeclaredSince(tenant(1), T0)).toBe(3);
    expect(repo.countDeclaredSince(tenant(1).toLowerCase(), T0)).toBe(3);
    expect(repo.countDeclaredSince(tenant(1), T0 - 1)).toBe(4);
    expect(repo.countDeclaredSince(tenant(1), T0 + 10)).toBe(0);
    expect(repo.countDeclaredSince(tenant(3), 0)).toBe(0);
  });

  test("the tenants that declared on an environment, in lower case, in the order of their first declaration, each once", () => {
    repo.appendDeclaration(declaration(tenant(2)));
    repo.appendDeclaration(declaration(tenant(1)));
    repo.appendDeclaration(declaration(tenant(2), { country: "FRA", region: null, served: false }));
    repo.appendDeclaration(declaration(tenant(3), { environment: "sandbox" }));

    expect(repo.declaredTenants("production")).toEqual([
      tenant(2).toLowerCase(),
      tenant(1).toLowerCase(),
    ]);
    expect(repo.declaredTenants("sandbox")).toEqual([tenant(3).toLowerCase()]);
  });

  test("a decision appends on the tenant's latest declaration and reads back; the latest after a declaration is the highest id", () => {
    const first = repo.appendDeclaration(declaration(tenant(1)));
    const refused = repo.appendDecision(
      decision(tenant(1), first.declarationId, { decision: "refused" }),
    );
    expect(refused).toEqual({
      ...decision(tenant(1).toLowerCase(), first.declarationId, { decision: "refused" }),
      decisionId: 1,
    });
    const accepted = repo.appendDecision(decision(tenant(1), first.declarationId));
    expect(repo.latestDecisionAfter(tenant(1), 0)).toEqual(accepted);
    expect(repo.latestDecisionAfter(tenant(1), first.declarationId)).toBeUndefined();
    expect(repo.latestDecisionAfter(tenant(2), 0)).toBeUndefined();
    expect(repo.decisions(tenant(1))).toEqual([refused, accepted]);
  });

  test("a decision names the tenant's latest declaration, of that tenant, or nothing is written", () => {
    const first = repo.appendDeclaration(declaration(tenant(1)));
    const other = repo.appendDeclaration(declaration(tenant(2)));
    repo.appendDeclaration(declaration(tenant(1), { country: "GBR", region: null }));
    for (const declarationId of [first.declarationId, other.declarationId, 99])
      expect(
        () => repo.appendDecision(decision(tenant(1), declarationId)),
        String(declarationId),
      ).toThrow("residence decision: declarationId must be the tenant's latest declaration");
    expect(() => repo.appendDecision(decision(tenant(3), other.declarationId))).toThrow(
      /latest declaration/,
    );
    expect(count("guardian_residence_decisions")).toBe(0);
  });

  test("the shape check refuses a declaration no row may hold, names the field and never the value, and writes nothing", () => {
    const cases: [Partial<NewResidenceDeclaration>, RegExp][] = [
      [{ tenantId: "not-a-wallet" }, /tenantId/],
      [{ country: "XXX", region: null, served: false }, /country/],
      [{ country: "usa" }, /country/],
      [{ country: "US" }, /country/],
      [{ region: null }, /region/],
      [{ region: "ZZ", served: false }, /region/],
      [{ region: "tx" }, /region/],
      [{ country: "GBR", region: "TX" }, /region/],
      [{ country: "PRI", region: "PR", served: false }, /region/],
      // The flag is what this build's scope says of the place.
      [{ region: "NC", served: true }, /served/],
      [{ country: "GBR", region: null, served: false }, /served/],
      [{ served: 1 as unknown as boolean }, /served/],
      [{ wordingVersion: "" }, /wordingVersion/],
      [{ wordingVersion: "w".repeat(101) }, /wordingVersion/],
      [{ noticeVersion: "" }, /noticeVersion/],
      [{ noticeVersion: "n".repeat(101) }, /noticeVersion/],
      [{ nullifier: "" }, /nullifier/],
      [{ nullifier: "0xnull\u0000" }, /nullifier/],
      [{ environment: "staging" as "production" }, /environment/],
      // Seconds, not milliseconds.
      [{ declaredAt: Math.floor(T0 / 1000) }, /declaredAt/],
      [{ declaredAt: T0 + 0.5 }, /declaredAt/],
    ];
    for (const [over, field] of cases) {
      let message = "";
      try {
        repo.appendDeclaration(declaration(tenant(1), over));
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, JSON.stringify(over)).toMatch(field);
      expect(message, JSON.stringify(over)).toMatch(/^residence declaration: /);
      for (const value of Object.values(over))
        if (typeof value === "string" && value.length > 2)
          expect(message, JSON.stringify(over)).not.toContain(value);
    }
    expect(count("guardian_residence_declarations")).toBe(0);
    // The edges are taken: 100 characters, no notice version, no nullifier.
    expect(
      repo.appendDeclaration(
        declaration(tenant(1), {
          wordingVersion: "w".repeat(100),
          noticeVersion: null,
          nullifier: null,
        }),
      ).declarationId,
    ).toBe(1);
  });

  test("the shape check refuses a decision no row may hold, and writes nothing", () => {
    const first = repo.appendDeclaration(declaration(tenant(1)));
    const cases: [Partial<NewResidenceDecision>, RegExp][] = [
      [{ tenantId: "0x1234" }, /tenantId/],
      [{ declarationId: 0 }, /declarationId/],
      [{ declarationId: 1.5 }, /declarationId/],
      [{ decision: "maybe" as "accepted" }, /decision/],
      [{ reason: "" }, /reason/],
      [{ reason: "r".repeat(501) }, /reason/],
      [{ reason: "line one\nline two" }, /reason/],
      [{ operator: "Ops Example" }, /operator/],
      [{ operator: "" }, /operator/],
      [{ operatorOsUser: "" }, /operatorOsUser/],
      [{ decidedAt: Math.floor(T0 / 1000) }, /decidedAt/],
    ];
    for (const [over, field] of cases) {
      let message = "";
      try {
        repo.appendDecision(decision(tenant(1), first.declarationId, over));
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, JSON.stringify(over)).toMatch(field);
      expect(message, JSON.stringify(over)).toMatch(/^residence decision: /);
    }
    expect(count("guardian_residence_decisions")).toBe(0);
    // A reason of 500 characters, and no OS user, are taken.
    expect(
      repo.appendDecision(
        decision(tenant(1), first.declarationId, { reason: "r".repeat(500), operatorOsUser: null }),
      ).decisionId,
    ).toBe(1);
  });

  test("a throw inside the caller's transaction takes the appended rows with it", () => {
    expect(() =>
      repo.transaction(() => {
        const row = repo.appendDeclaration(declaration(tenant(1)));
        repo.appendDecision(decision(tenant(1), row.declarationId));
        throw new Error("the caller's rule failed");
      }),
    ).toThrow("the caller's rule failed");
    expect(count("guardian_residence_declarations")).toBe(0);
    expect(count("guardian_residence_decisions")).toBe(0);
  });
});

describe("the database guards the declarations against raw SQL", () => {
  test("its CHECKs: a United States row without a state, a United Kingdom row with one, a lower-case code", () => {
    expect(rawDeclaration().changes).toBe(1);
    expect(() => rawDeclaration({ region: null })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ country: "GBR", region: "TX" })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ country: "gbr", region: null })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ region: "tx" })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ country: "US" })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ region: "TXS" })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ served: 2 })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ wording_version: "" })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ notice_version: "n".repeat(101) })).toThrow(/CHECK/);
    expect(() => rawDeclaration({ environment: "staging" })).toThrow(/CHECK/);
    for (const id of [-1, 0]) expect(() => rawDeclaration({ declaration_id: id })).toThrow(/CHECK/);
    expect(count("guardian_residence_declarations")).toBe(1);
  });

  test("an update, a delete and an insert over an existing id abort", () => {
    repo.appendDeclaration(declaration(tenant(1)));
    const before = db.prepare("SELECT * FROM guardian_residence_declarations").all();
    expect(() =>
      db.prepare("UPDATE guardian_residence_declarations SET country = 'GBR', region = NULL").run(),
    ).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM guardian_residence_declarations").run()).toThrow(
      /append-only/,
    );
    for (const verb of ["INSERT OR REPLACE", "REPLACE", "INSERT OR IGNORE", "INSERT"])
      expect(
        () => rawDeclaration({ declaration_id: 1, country: "GBR", region: null }, verb),
        verb,
      ).toThrow(/append-only/);
    expect(db.prepare("SELECT * FROM guardian_residence_declarations").all()).toEqual(before);
  });

  test("an id written out by hand is at most the next one", () => {
    repo.appendDeclaration(declaration(tenant(1)));
    for (const id of [3, 1000])
      for (const verb of ["INSERT", "INSERT OR REPLACE", "INSERT OR IGNORE"])
        expect(() => rawDeclaration({ declaration_id: id }, verb), `${verb} ${id}`).toThrow(
          /ids are assigned in order/,
        );
    expect(rawDeclaration({ declaration_id: 2 }).changes).toBe(1);
    expect(repo.appendDeclaration(declaration(tenant(1))).declarationId).toBe(3);
  });
});

describe("the database guards the decisions against raw SQL", () => {
  test("its CHECKs: the decision, the reason's length, a positive id", () => {
    expect(rawDecision().changes).toBe(1);
    expect(() => rawDecision({ decision: "maybe" })).toThrow(/CHECK/);
    expect(() => rawDecision({ reason: "" })).toThrow(/CHECK/);
    expect(() => rawDecision({ reason: "r".repeat(501) })).toThrow(/CHECK/);
    expect(() => rawDecision({ operator: null })).toThrow(/NOT NULL/);
    for (const id of [-1, 0]) expect(() => rawDecision({ decision_id: id })).toThrow(/CHECK/);
    expect(count("guardian_residence_decisions")).toBe(1);
  });

  test("an update, a delete and an insert over an existing id abort", () => {
    rawDecision();
    const before = db.prepare("SELECT * FROM guardian_residence_decisions").all();
    expect(() =>
      db.prepare("UPDATE guardian_residence_decisions SET decision = 'refused'").run(),
    ).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM guardian_residence_decisions").run()).toThrow(
      /append-only/,
    );
    for (const verb of ["INSERT OR REPLACE", "REPLACE", "INSERT OR IGNORE", "INSERT"])
      expect(() => rawDecision({ decision_id: 1, decision: "refused" }, verb), verb).toThrow(
        /append-only/,
      );
    expect(db.prepare("SELECT * FROM guardian_residence_decisions").all()).toEqual(before);
  });

  test("an id written out by hand is at most the next one", () => {
    rawDecision();
    for (const id of [3, 1000])
      for (const verb of ["INSERT", "INSERT OR REPLACE", "INSERT OR IGNORE"])
        expect(() => rawDecision({ decision_id: id }, verb), `${verb} ${id}`).toThrow(
          /ids are assigned in order/,
        );
    expect(rawDecision({ decision_id: 2 }).changes).toBe(1);
  });
});

test("migrate run twice keeps the rows and the guards, and adds nothing", () => {
  const objects = () =>
    db
      .prepare(
        `SELECT type, name FROM sqlite_master
          WHERE tbl_name IN ('guardian_residence_declarations', 'guardian_residence_decisions')
          ORDER BY type, name`,
      )
      .all();
  const before = objects();
  // Two tables, their two indexes, and four triggers each.
  expect(before.filter((o) => (o as { type: string }).type === "table")).toHaveLength(2);
  expect(before.filter((o) => (o as { type: string }).type === "trigger")).toHaveLength(8);
  const row = repo.appendDeclaration(declaration(tenant(1)));
  repo.appendDecision(decision(tenant(1), row.declarationId));
  migrate(db);
  migrate(db);
  expect(objects()).toEqual(before);
  expect(count("guardian_residence_declarations")).toBe(1);
  expect(count("guardian_residence_decisions")).toBe(1);
  expect(() => db.prepare("DELETE FROM guardian_residence_decisions").run()).toThrow(/append-only/);
});
