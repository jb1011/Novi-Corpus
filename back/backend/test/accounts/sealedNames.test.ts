/**
 * TWO SEALS CARRY THE ACCOUNT ID INSIDE THEM: the names of record (`identity|<id>|<field>`, the
 * id as the session spells it) and the name a company-name hit checked
 * (`screening|company_name|<id in lower case>|<key>`). A name sealed before accounts had ids of
 * their own carries the wallet's address there, and still opens for the account whose legacy id
 * that address is. A name sealed for a new-style account carries the id as it is. A name sealed
 * under one id never opens under another.
 *
 * The seals here are made from literal texts, not through the functions that make them, so a
 * change of either spelling fails here. The PII key is a constant test key, every address a
 * placeholder and every name an invention.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type AccountId, newAccountId } from "../../src/accounts/accountId";
import { type PiiKeyring, encryptText, parsePiiKey } from "../../src/formation/pii";
import { type IdentityDeps, namesOfRecord } from "../../src/identity/state";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  type GuardianIdentityCheck,
  SqliteIdentityRepository,
} from "../../src/persistence/identityRepository";
import { openCheckedName } from "../../src/screening/sealedName";
import { subjectKey } from "../../src/screening/subjects";
import { acct } from "../helpers/accounts";

const RING: PiiKeyring = {
  current: parsePiiKey(Buffer.alloc(32, 7).toString("base64"), "FORMATION_PII_KEY"),
};
/** 10 November 2026, 12:00 UTC. */
const T0 = Date.UTC(2026, 10, 10, 12);
const THREE_YEARS = 3 * 365 * 86_400_000;
const FIRST = "Ottilie";
const LAST = "Brandwick";
const COMPANY = "Quiet Harbor Example DAO LLC";
const KEY = subjectKey({ kind: "company_name", name: COMPANY });

/** The legacy account of the wallet `0x…A1`: its id is the address in EIP-55. */
const LEGACY = acct("0x00000000000000000000000000000000000000A1");

let db: Database.Database;
let repo: SqliteIdentityRepository;
let identity: IdentityDeps;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  repo = new SqliteIdentityRepository(db);
  identity = {
    repo,
    pii: RING,
    reverifyYears: 3,
    blockedCountries: new Set(),
    now: () => T0,
  };
});
afterEach(() => db.close());

const seal = (value: string, aad: string) => {
  const { ciphertext, iv } = encryptText(RING, value, aad);
  return { ciphertext, iv };
};

/** A passed record of `tenantId` whose first and last names were sealed with these two texts. */
function recordSealedWith(
  tenantId: AccountId,
  aad: { first: string; last: string },
): GuardianIdentityCheck {
  return repo.append(
    {
      nullifier: `0xnullifier-${tenantId}`,
      tenantId,
      provider: "stripe",
      providerRef: "vs_example",
      subject: null,
      status: "passed",
      supersedesCheckId: null,
      startedAt: T0,
      completedAt: T0,
      expiresAt: T0 + THREE_YEARS,
      names: {
        first: seal(FIRST, aad.first),
        last: seal(LAST, aad.last),
        full: null,
        keyId: RING.current.id,
      },
      nameHmac: "e".repeat(64),
      documentCountry: "FRA",
      documentType: "passport",
      documentExpired: false,
      liveness: "passed",
      watchlist: "clear",
      reviewReasons: [],
      environment: "production",
      synthetic: false,
      operator: "ops.example",
      operatorOsUser: "ops",
    },
    {
      kind: "recorded",
      at: T0,
      actor: "ops.example",
      actorOsUser: "ops",
      reasonCode: null,
      reason: null,
    },
  );
}

/** A company-name row of the account, as `screenings` keeps it (the id in lower case), and as
 *  the account spells it. */
const rowsOf = (tenantId: AccountId) => [
  { tenantId: tenantId.toLowerCase(), kind: "company_name" as const, key: KEY },
  { tenantId, kind: "company_name" as const, key: KEY },
];

describe("a name sealed under a legacy id", () => {
  test("a first name sealed as `identity|0x…A1|first` opens for the account acct(0x…A1)", () => {
    const record = recordSealedWith(LEGACY, {
      first: "identity|0x00000000000000000000000000000000000000A1|first",
      last: "identity|0x00000000000000000000000000000000000000A1|last",
    });
    expect(repo.latest(LEGACY)?.checkId).toBe(record.checkId);
    expect(namesOfRecord(identity, record)).toEqual({ first: FIRST, last: LAST, full: null });
  });

  test("a company name sealed as `screening|company_name|0x…a1|<key>` opens for a row of that account", () => {
    const sealed = encryptText(
      RING,
      COMPANY,
      `screening|company_name|0x00000000000000000000000000000000000000a1|${KEY}`,
    );
    for (const row of rowsOf(LEGACY)) expect(openCheckedName(RING, row, sealed)).toBe(COMPANY);
  });
});

describe("a name sealed under a new-style id", () => {
  test("both seals carry the id as it is, and open for that account", () => {
    const id = newAccountId();
    const record = recordSealedWith(id, {
      first: `identity|${id}|first`,
      last: `identity|${id}|last`,
    });
    expect(repo.latest(id)?.checkId).toBe(record.checkId);
    expect(namesOfRecord(identity, record)).toEqual({ first: FIRST, last: LAST, full: null });

    const sealed = encryptText(RING, COMPANY, `screening|company_name|${id}|${KEY}`);
    for (const row of rowsOf(id)) expect(openCheckedName(RING, row, sealed)).toBe(COMPANY);
  });
});

describe("a name sealed under one id does not open under another", () => {
  test("the names of record", () => {
    const a = newAccountId();
    const b = newAccountId();
    // Sealed for A, kept on B's record; and sealed for the legacy account, kept on A's.
    const onB = recordSealedWith(b, { first: `identity|${a}|first`, last: `identity|${a}|last` });
    expect(() => namesOfRecord(identity, onB)).toThrow(/unable to authenticate data/);
    const onA = recordSealedWith(a, {
      first: "identity|0x00000000000000000000000000000000000000A1|first",
      last: "identity|0x00000000000000000000000000000000000000A1|last",
    });
    expect(() => namesOfRecord(identity, onA)).toThrow(/unable to authenticate data/);
  });

  test("the company name", () => {
    const a = newAccountId();
    const b = newAccountId();
    const forA = encryptText(RING, COMPANY, `screening|company_name|${a}|${KEY}`);
    for (const row of rowsOf(b)) expect(openCheckedName(RING, row, forA)).toBeUndefined();
    for (const row of rowsOf(LEGACY)) expect(openCheckedName(RING, row, forA)).toBeUndefined();
    const forLegacy = encryptText(
      RING,
      COMPANY,
      `screening|company_name|0x00000000000000000000000000000000000000a1|${KEY}`,
    );
    for (const row of rowsOf(a)) expect(openCheckedName(RING, row, forLegacy)).toBeUndefined();
  });
});
