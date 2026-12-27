/**
 * The one rule every public "verified human" reads, and what it rests on.
 *
 * `publicHumanVerified` says whether a public surface may call a guardian's record a verified
 * human: never without a record, never for a waiver; for an account Novi Corpus admits without
 * World ID, only when `backed` says so, and `backed` is asked of no other record; for any other
 * credential, yes. `exceptionCountsInPublic` is what `backed` answers: on a sandbox deployment
 * always, on any other only while the automatic identity check stands (`automaticIdentityStands`:
 * a verified record a provider's adapter wrote, of the account's current World row).
 * `humanBasisOf` names what a "verified" rested on, for the statement log.
 *
 * Every address is invented, never a real wallet.
 */
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newAccountId } from "../../src/accounts/accountId";
import {
  type WorldIdDeps,
  buildWorldIdDeps,
  exceptionCountsInPublic,
  humanBasisOf,
  publicHumanVerified,
} from "../../src/api/routes/worldId";
import { type IdentityDeps, automaticIdentityStands } from "../../src/identity/state";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteIdentityRepository } from "../../src/persistence/identityRepository";
import { SqliteWorldIdExceptionRepository } from "../../src/persistence/worldIdExceptionRepository";
import {
  EXCEPTION_CREDENTIAL,
  type GuardianVerification,
  SqliteWorldStore,
  newExceptionReference,
} from "../../src/persistence/worldStore";
import { seedLegacyAccount } from "../helpers/accounts";
import { identityOver, passedIdentityRow } from "../helpers/customerCompanyFixtures";

const ACTION = "guardian-verification";
/** An invented account, checksummed like the session's tenant. */
const TENANT = getAddress("0xe8ce990000000000000000000000000000a0004b");
/** 2026-12-23T10:00:00Z. */
const T0 = Date.parse("2026-12-23T10:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

/** World ID as the API configures it, for production. */
const WORLD = {
  appId: "app_test",
  rpId: "rp_test",
  rpSigningKey: `0x${"1".repeat(64)}`,
  action: ACTION,
  environment: "production" as const,
  attestMinAge: 18,
  requireGuardian: true,
};

/** A human record of the account with `credential`, under `nullifier`. */
function row(credential: string | null, nullifier = "nullifier-example"): GuardianVerification {
  return {
    nullifier,
    action: ACTION,
    tenantId: TENANT,
    issuerSchemaId: null,
    credential,
    environment: "production",
    verifiedAt: T0,
    expiresAtMin: null,
  };
}

/** A `backed` that must not be asked: it throws when it is. */
const notAsked = (): boolean => {
  throw new Error("backed was asked of a record that is not an exception");
};

describe("exceptionCountsInPublic", () => {
  test.each([
    ["sandbox", true, true],
    ["sandbox", false, true],
    ["production", true, true],
    ["production", false, false],
  ] as const)("on %s, the automatic check standing %s: %s", (environment, stands, counts) => {
    expect(exceptionCountsInPublic(environment, stands)).toBe(counts);
  });

  test("any environment but sandbox is held to the production rule", () => {
    expect(exceptionCountsInPublic("mainnet" as never, false)).toBe(false);
    expect(exceptionCountsInPublic("mainnet" as never, true)).toBe(true);
  });
});

describe("publicHumanVerified", () => {
  test("no record: false, and backed is not asked", () => {
    expect(publicHumanVerified(undefined, notAsked)).toBe(false);
  });

  test("a waiver: false, and backed is not asked", () => {
    expect(publicHumanVerified(row("waiver", "waiver:example"), notAsked)).toBe(false);
  });

  test.each(["orb", "passport", "proof_of_human"])(
    "the credential %s: true, and backed is not asked",
    (credential) => {
      expect(publicHumanVerified(row(credential), notAsked)).toBe(true);
    },
  );

  test.each([true, false])(
    "an exception record: what backed answers (%s), asked once",
    (answer) => {
      const backed = vi.fn(() => answer);
      expect(publicHumanVerified(row(EXCEPTION_CREDENTIAL, newExceptionReference()), backed)).toBe(
        answer,
      );
      expect(backed).toHaveBeenCalledTimes(1);
    },
  );
});

describe("humanBasisOf", () => {
  test("not verified: none, whatever the record", () => {
    for (const v of [undefined, row("orb"), row(EXCEPTION_CREDENTIAL), row("waiver")])
      expect(humanBasisOf(v, false)).toBe("none");
  });

  test("verified on an exception record: exception", () => {
    expect(humanBasisOf(row(EXCEPTION_CREDENTIAL, newExceptionReference()), true)).toBe(
      "exception",
    );
  });

  test.each(["orb", "passport", "proof_of_human"])(
    "verified on the credential %s: world_id",
    (c) => {
      expect(humanBasisOf(row(c), true)).toBe("world_id");
    },
  );
});

let db: Database.Database;
let store: SqliteWorldStore;
let list: SqliteWorldIdExceptionRepository;
let identityRepo: SqliteIdentityRepository;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  store = new SqliteWorldStore(db);
  list = new SqliteWorldIdExceptionRepository(db);
  identityRepo = new SqliteIdentityRepository(db);
});
afterEach(() => db.close());

describe("buildWorldIdDeps", () => {
  test("without a third argument: no exceptionBacked", () => {
    expect(buildWorldIdDeps(WORLD, store).exceptionBacked).toBeUndefined();
  });

  test("with one: it carries that function", () => {
    const backed = (_tenantId: string): boolean => true;
    expect(buildWorldIdDeps(WORLD, store, backed).exceptionBacked).toBe(backed);
  });
});

describe("automaticIdentityStands", () => {
  const world = (): WorldIdDeps => buildWorldIdDeps(WORLD, store);
  const identity = (): IdentityDeps => identityOver(identityRepo, () => T0);

  // The account of before, as the backfill writes it: an exception record is served through the
  // wallet table.
  beforeEach(() => {
    seedLegacyAccount(db, TENANT);
  });

  /** The account admitted without World ID on production: its human record and its active list
   *  entry, under one reference, which is returned. */
  function admitted(): string {
    const reference = newExceptionReference();
    expect(store.recordVerification(row(EXCEPTION_CREDENTIAL, reference))).toBe(true);
    const added = list.add({
      address: TENANT,
      reference,
      environment: "production",
      label: "entry-a",
      reason: "no World ID path",
      at: T0 - 60 * DAY,
      operator: "op-a",
      osUser: "deploy",
    });
    expect(added.written).toBe(true);
    return reference;
  }

  /** A passed identity record of the account, completed a month before T0 and due at
   *  `expiresAt`, copying `nullifier`: written by a provider's adapter (`operator: null`), or by
   *  the operator `operator` names. */
  function identityRecord(o: { nullifier: string; expiresAt: number; operator?: string }): void {
    const at = T0 - 30 * DAY;
    const operator = o.operator ?? null;
    const osUser = operator === null ? null : "ops";
    identityRepo.append(
      {
        ...passedIdentityRow(TENANT, { at, expiresAt: o.expiresAt, nullifier: o.nullifier }),
        operator,
        operatorOsUser: osUser,
      },
      {
        kind: "recorded",
        at,
        actor: operator ?? "system",
        actorOsUser: osUser,
        reasonCode: null,
        reason: null,
      },
    );
  }

  test("no identity deps: false", () => {
    const reference = admitted();
    identityRecord({ nullifier: reference, expiresAt: T0 + 365 * DAY });
    expect(automaticIdentityStands(undefined, world(), TENANT, T0)).toBe(false);
  });

  test("a verified record of the account's World row, written by the adapter: true", () => {
    const reference = admitted();
    identityRecord({ nullifier: reference, expiresAt: T0 + 365 * DAY });
    expect(automaticIdentityStands(identity(), world(), TENANT, T0)).toBe(true);
  });

  test("the same record written with an operator's name: false", () => {
    const reference = admitted();
    identityRecord({ nullifier: reference, expiresAt: T0 + 365 * DAY, operator: "ops.example" });
    expect(automaticIdentityStands(identity(), world(), TENANT, T0)).toBe(false);
  });

  test("an expired record: false, at the clock it is given", () => {
    const reference = admitted();
    identityRecord({ nullifier: reference, expiresAt: T0 + DAY });
    expect(automaticIdentityStands(identity(), world(), TENANT, T0)).toBe(true);
    expect(automaticIdentityStands(identity(), world(), TENANT, T0 + 2 * DAY)).toBe(false);
  });

  test("a record under another reference than the account's World row: false", () => {
    admitted();
    identityRecord({ nullifier: newExceptionReference(), expiresAt: T0 + 365 * DAY });
    expect(automaticIdentityStands(identity(), world(), TENANT, T0)).toBe(false);
  });

  test("the entry removed: the store no longer serves the World row, so false", () => {
    const reference = admitted();
    identityRecord({ nullifier: reference, expiresAt: T0 + 365 * DAY });
    const removed = list.remove({
      address: TENANT,
      reason: "entry closed",
      at: T0 - DAY,
      operator: "op-b",
      osUser: "root",
    });
    expect(removed.written).toBe(true);
    expect(automaticIdentityStands(identity(), world(), TENANT, T0)).toBe(false);
  });

  test("a tenant id that is not an address: false, and no throw", () => {
    expect(automaticIdentityStands(identity(), world(), "tenant-a", T0)).toBe(false);
  });

  test("an account whose id is not an address, with a verified record of its World row written by the adapter: true", () => {
    const account = newAccountId();
    const nullifier = "nullifier-new-account";
    expect(
      store.recordVerification({ ...row("proof_of_human", nullifier), tenantId: account }),
    ).toBe(true);
    const at = T0 - 30 * DAY;
    identityRepo.append(
      {
        ...passedIdentityRow(account, { at, expiresAt: T0 + 365 * DAY, nullifier }),
        operator: null,
        operatorOsUser: null,
      },
      { kind: "recorded", at, actor: "system", actorOsUser: null, reasonCode: null, reason: null },
    );
    expect(automaticIdentityStands(identity(), world(), account, T0)).toBe(true);
  });

  test("a value that is not an account id: false, and no throw", () => {
    expect(automaticIdentityStands(identity(), world(), "not-an-id", T0)).toBe(false);
  });
});
