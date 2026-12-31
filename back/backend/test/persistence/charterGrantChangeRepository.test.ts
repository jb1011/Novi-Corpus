/**
 * The table of a grant's changes: one row per narrowing or revocation the Guardian signs, written
 * once, and the triggers that hold a grant's lineage in the database (a change changes the latest
 * version of its grant, a version is changed once, a revoked grant takes no further change and no
 * further version). The repository writes a change, its grant row (a narrowing) and its event in
 * one transaction.
 *
 * A real in-memory database, and an order placed through the order door for a checked company, its
 * first grant row written directly. The digests and signatures of the changes are placeholders of
 * the right shape: the database checks shapes and lineage, and the reader of a grant's versions
 * checks signatures. Every key is one of anvil's published test accounts, every name,
 * company and filing number an invention, and every amount of the grants a made-up fixture
 * (`grantFixtures.ts`).
 */
import type Database from "better-sqlite3";
import { type Address, type Hex, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Grant, type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import {
  grantNarrowingMessage,
  grantRevocationMessage,
  narrowGrant,
  revokeGrant,
} from "../../src/legalBody/grantChangeDoors";
import { createOrder } from "../../src/legalBody/orders";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import {
  type CharterGrantChangeRow,
  type GrantChangeAct,
  GrantChangeConflict,
  SqliteCharterGrantChangeRepository,
} from "../../src/persistence/charterGrantChangeRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import { acct, legacyCaller } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, recordHuman } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  H,
  type LegalBodyStores,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";

const guardian = ANVIL_ACCOUNT_2;
/** The Guardian as a change row stores it: lower case. */
const GUARDIAN = guardian.address.toLowerCase();
/** A legal body id of the right shape that no order holds. */
const NO_ORDER = "lb_00000000-0000-4000-8000-000000000000";
/** 2026-12-02T00:00:00Z, in unix seconds. */
const AT_MS = Date.parse("2026-12-02T00:00:00.000Z");
const AT = AT_MS / 1000;
/** The single owner of a Guardian that is a contract account: a placeholder, with letters to
 *  case. */
const OWNER = getAddress(`0x${"cd".repeat(18)}00a2`);
/** A placeholder signature of 65 bytes, and placeholder words of the right shape. */
const SIG = `0x${"ab".repeat(65)}` as Hex;
const STATEMENT = "As the Guardian of this test, I sign the words of a test.";

const APPEND_ONLY = "charter_grant_changes is append-only";
const CHANGED_ONCE = "charter_grant_changes is append-only: a version of a grant is changed once";
const NOT_AFTER_REVOCATION = "charter_grant_changes: a revoked grant takes no further change";
const REVOKE_LATEST =
  "charter_grant_changes: a revocation names the latest version of its grant and its digest";
const NARROW_NEXT =
  "charter_grant_changes: a narrowing names a version and its digest, and the next version, the latest, and its digest";
const NO_VERSION_AFTER_REVOCATION = "charter_grants: a revoked grant takes no further version";

/** The grant as adopted, and two narrowings of it: counterparties restricted, then an end set. */
const NARROWED: GrantChoices = { ...A, counterparties: "active_legal_body" };
const NARROWED_AGAIN: GrantChoices = { ...NARROWED, endsOn: "2027-06-30" };
const v1 = buildGrant(A, { number: 1, version: 1 });
const v2 = buildGrant(NARROWED, { number: 1, version: 2 });
const v3 = buildGrant(NARROWED_AGAIN, { number: 1, version: 3 });
/** Another version 2: a narrowing of version 1 that ends the grant instead. */
const v2Other = buildGrant({ ...A, endsOn: "2027-06-30" }, { number: 1, version: 2 });

let db: Database.Database;
let s: LegalBodyStores;
let changes: SqliteCharterGrantChangeRepository;
let id: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  recordHuman(s.store, guardian.address, "3001", Date.now());
  const companyId = customerCompany(s, guardian.address);
  id = createOrder(legalBodyOrderDeps(s), legacyCaller(guardian.address), { companyId }).id;
  s.grants.insert(id, v1);
  changes = new SqliteCharterGrantChangeRepository(db);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** The Guardian's act on version `fromVersion` of grant 1, whose digest is `fromDigest`. */
const act = (over: Partial<GrantChangeAct> = {}): GrantChangeAct => ({
  grantNumber: 1,
  fromVersion: 1,
  fromDigest: v1.digest,
  guardian: guardian.address,
  signer: { kind: "key", key: guardian.address },
  issuedAt: AT - 30,
  signature: SIG,
  signedDigest: H("5"),
  statement: STATEMENT,
  changedAt: AT,
  ...over,
});

/** The row a change is stored as. */
const rowOf = (
  kind: "narrowed" | "revoked",
  a: GrantChangeAct,
  to: Grant | null,
): CharterGrantChangeRow => ({
  legalBodyId: id,
  grantNumber: a.grantNumber,
  fromVersion: a.fromVersion,
  kind,
  fromDigest: a.fromDigest,
  toDigest: to === null ? null : to.digest,
  guardian: GUARDIAN as CharterGrantChangeRow["guardian"],
  signer: { ...a.signer, key: a.signer.key.toLowerCase() as Address },
  issuedAt: a.issuedAt,
  signature: a.signature.toLowerCase() as Hex,
  signedDigest: a.signedDigest,
  statement: a.statement,
  changedAt: a.changedAt,
});

/** The notes of a grant's changes in the body's event log, actor and detail: the order's own note
 *  (`ordered`) is left out. */
const notes = () =>
  s.repo
    .listEvents(id)
    .filter(
      (e) =>
        e.kind === "note" &&
        String((e.detail as { act?: unknown } | null)?.act).startsWith("grant_"),
    )
    .map((e) => ({ actor: e.actor, txHash: e.txHash, detail: e.detail }));

/** Everything a change writes: the grant rows, the change rows and the whole event log. */
const written = () => ({
  grants: s.grants.list(id),
  changes: changes.list(id),
  events: s.repo.listEvents(id),
});

/** The grant row of `grant`, as `list` reads it, but its time. */
const grantRowOf = (grant: Grant) => ({
  legalBodyId: id,
  number: grant.value.number,
  version: grant.value.version,
  canonical: grant.canonical,
  digest: grant.digest,
  wording: "2026-11-draft-4",
});
const grantRows = () => s.grants.list(id).map(({ createdAt: _, ...row }) => row);

/** A change row written around the repository, every value in shape: a revocation of version 1. */
const rawInsert = (over: Record<string, unknown> = {}, verb = "INSERT") =>
  db
    .prepare(
      `${verb} INTO charter_grant_changes
         (legal_body_id, grant_number, from_version, kind, from_digest, to_digest, guardian,
          issued_at, signature, signed_digest, statement, changed_at, signer_kind,
          signature_checked_block, signer_key)
       VALUES (@legal_body_id, @grant_number, @from_version, @kind, @from_digest, @to_digest,
               @guardian, @issued_at, @signature, @signed_digest, @statement, @changed_at,
               @signer_kind, @signature_checked_block, @signer_key)`,
    )
    .run({
      legal_body_id: id,
      grant_number: 1,
      from_version: 1,
      kind: "revoked",
      from_digest: v1.digest,
      to_digest: null,
      guardian: GUARDIAN,
      issued_at: AT - 30,
      signature: SIG,
      signed_digest: H("5"),
      statement: STATEMENT,
      changed_at: AT,
      signer_kind: "key",
      signature_checked_block: null,
      signer_key: GUARDIAN,
      ...over,
    });

/** The Guardian's signature of typed data as a door serves it: JSON, signed as it arrives. */
const signedAsServed = (typedData: object) =>
  guardian.signTypedData(JSON.parse(JSON.stringify(typedData)));

/** What `fn` throws, so a test can read its type and its fields. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("nothing was thrown");
}

describe("the repository", () => {
  test("a narrowing writes the next version, the change and the Guardian's note, and returns the change", () => {
    const a = act();
    const stored = changes.narrow(id, v2, a);
    expect(stored).toEqual(rowOf("narrowed", a, v2));
    expect(grantRows()).toEqual([grantRowOf(v1), grantRowOf(v2)]);
    expect(changes.list(id)).toEqual([stored]);
    expect(notes()).toEqual([
      {
        actor: "tenant",
        txHash: null,
        detail: {
          act: "grant_narrowed",
          grantNumber: 1,
          fromVersion: 1,
          toVersion: 2,
          toDigest: v2.digest,
        },
      },
    ]);
  });

  test("a revocation writes the change and the Guardian's note, and no grant row", () => {
    const a = act({ signedDigest: H("6") });
    const stored = changes.revoke(id, a);
    expect(stored).toEqual(rowOf("revoked", a, null));
    expect(grantRows()).toEqual([grantRowOf(v1)]);
    expect(changes.list(id)).toEqual([stored]);
    expect(notes()).toEqual([
      {
        actor: "tenant",
        txHash: null,
        detail: { act: "grant_revoked", grantNumber: 1, fromVersion: 1 },
      },
    ]);
  });

  test("the changes of a grant are listed in order, and each body has its own", () => {
    const first = changes.narrow(id, v2, act());
    const second = changes.narrow(
      id,
      v3,
      act({ fromVersion: 2, fromDigest: v2.digest, signedDigest: H("6"), changedAt: AT + 60 }),
    );
    const third = changes.revoke(
      id,
      act({ fromVersion: 3, fromDigest: v3.digest, signedDigest: H("7"), changedAt: AT + 120 }),
    );
    expect(changes.list(id)).toEqual([first, second, third]);
    expect(grantRows()).toEqual([grantRowOf(v1), grantRowOf(v2), grantRowOf(v3)]);
    expect(notes().map((n) => (n.detail as { act: string }).act)).toEqual([
      "grant_narrowed",
      "grant_narrowed",
      "grant_revoked",
    ]);
    expect(changes.list(NO_ORDER)).toEqual([]);
  });

  test("hashes, the address and the signature are stored in lower case", () => {
    const upper = (h: Hex) => h.toUpperCase().replace("0X", "0x") as Hex;
    const stored = changes.narrow(
      id,
      v2,
      act({
        fromDigest: upper(v1.digest),
        guardian: upper(guardian.address) as GrantChangeAct["guardian"],
        signature: `0x${"AB".repeat(65)}` as Hex,
        signedDigest: upper(H("c")),
      }),
    );
    expect(stored).toMatchObject({
      fromDigest: v1.digest,
      guardian: GUARDIAN,
      signature: SIG,
      signedDigest: H("c"),
    });
    expect(changes.list(id)).toEqual([stored]);
  });

  test("a change signed by the owner of a contract account reads back with its kind, its owner and its block", () => {
    const narrowing = act({ signer: { kind: "contract", key: OWNER, checkedBlock: 7 } });
    const narrowed = changes.narrow(id, v2, narrowing);
    const revocation = act({
      fromVersion: 2,
      fromDigest: v2.digest,
      signer: { kind: "contract", key: OWNER, checkedBlock: 9 },
      signedDigest: H("6"),
    });
    const revoked = changes.revoke(id, revocation);
    expect(changes.list(id)).toEqual([narrowed, revoked]);
    expect(narrowed).toEqual(rowOf("narrowed", narrowing, v2));
    expect(revoked).toEqual(rowOf("revoked", revocation, null));
    const key = OWNER.toLowerCase();
    expect(changes.list(id).map((c) => c.signer)).toEqual([
      { kind: "contract", key, checkedBlock: 7 },
      { kind: "contract", key, checkedBlock: 9 },
    ]);
    expect(changes.findBySignedDigest(id, H("6"))?.signer).toEqual(revoked.signer);
    // The Guardian of the row is still the contract account, never its owner.
    expect(changes.list(id).map((c) => c.guardian)).toEqual([GUARDIAN, GUARDIAN]);
  });

  test("a change whose signer is not named, or is not the Guardian for a key's, is refused before anything is written", () => {
    const before = written();
    for (const [signer, sentence] of [
      [undefined, "signer must name its kind: key or contract"],
      [{ kind: "key", key: OWNER }, "signer.key must be the guardian for a key's signature"],
      [
        { kind: "contract", key: guardian.address, checkedBlock: 7 },
        "signer.key must not be the guardian for a contract's signature",
      ],
    ] as [GrantChangeAct["signer"], string][])
      for (const write of [
        () => changes.revoke(id, act({ signer })),
        () => changes.narrow(id, v2, act({ signer })),
      ]) {
        const err = thrownBy(write);
        expect(err, sentence).toBeInstanceOf(LegalBodyInputError);
        expect((err as Error).message).toBe(sentence);
      }
    expect(written()).toEqual(before);
  });

  test("a change through each door, a narrowing then a revocation, reads back as a key's, signed by its Guardian", async () => {
    const row = potBody(s, { tenant: guardian.address, grant: structuredClone(A), nowMs: AT_MS });
    const deps = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, now: () => AT_MS });
    const account = acct(guardian.address);
    vi.spyOn(console, "log").mockImplementation(() => {});

    const toNarrow = await grantNarrowingMessage(deps, account, row.legalBodyId, {
      grant: NARROWED,
    });
    await narrowGrant(deps, account, row.legalBodyId, {
      grant: NARROWED,
      issuedAt: toNarrow.issuedAt,
      signature: await signedAsServed(toNarrow.typedData),
    });
    const toRevoke = await grantRevocationMessage(deps, account, row.legalBodyId);
    await revokeGrant(deps, account, row.legalBodyId, {
      issuedAt: toRevoke.issuedAt,
      signature: await signedAsServed(toRevoke.typedData),
    });

    expect(changes.list(row.legalBodyId).map((c) => [c.kind, c.guardian, c.signer])).toEqual([
      ["narrowed", GUARDIAN, { kind: "key", key: GUARDIAN }],
      ["revoked", GUARDIAN, { kind: "key", key: GUARDIAN }],
    ]);
  });

  test("latestChangedAt: null before any change, then the latest time of the body's changes", () => {
    expect(changes.latestChangedAt(id)).toBeNull();
    changes.narrow(id, v2, act());
    expect(changes.latestChangedAt(id)).toBe(AT);
    changes.revoke(
      id,
      act({ fromVersion: 2, fromDigest: v2.digest, signedDigest: H("6"), changedAt: AT + 90 }),
    );
    expect(changes.latestChangedAt(id)).toBe(AT + 90);
    expect(changes.latestChangedAt(NO_ORDER)).toBeNull();
  });

  test("latestChangedAt is the latest time, even when a later change was written with an earlier clock", () => {
    changes.narrow(id, v2, act({ changedAt: AT + 90 }));
    changes.revoke(
      id,
      act({ fromVersion: 2, fromDigest: v2.digest, signedDigest: H("6"), changedAt: AT + 30 }),
    );
    expect(changes.latestChangedAt(id)).toBe(AT + 90);
  });

  test("findBySignedDigest finds the change a message made, in either letter case", () => {
    const stored = changes.narrow(id, v2, act({ signedDigest: H("c") }));
    expect(changes.findBySignedDigest(id, H("c"))).toEqual(stored);
    expect(changes.findBySignedDigest(id, H("C"))).toEqual(stored);
    expect(changes.findBySignedDigest(id, H("d"))).toBeUndefined();
    expect(changes.findBySignedDigest(NO_ORDER, H("c"))).toBeUndefined();
  });

  test.each(["charter_grants", "charter_grant_changes", "legal_body_events"])(
    "a narrowing whose write into %s fails writes nothing",
    (table) => {
      const before = written();
      db.exec(`CREATE TRIGGER test_fails BEFORE INSERT ON ${table}
               BEGIN SELECT RAISE(ABORT, 'test: the write into ${table} fails'); END;`);
      expect(() => changes.narrow(id, v2, act())).toThrow(`test: the write into ${table} fails`);
      expect(written()).toEqual(before);
      // The same narrowing is taken once the write can be made.
      db.exec("DROP TRIGGER test_fails");
      changes.narrow(id, v2, act());
      expect(changes.list(id)).toHaveLength(1);
      expect(grantRows()).toEqual([grantRowOf(v1), grantRowOf(v2)]);
      expect(notes()).toHaveLength(1);
    },
  );

  test.each(["charter_grant_changes", "legal_body_events"])(
    "a revocation whose write into %s fails writes nothing",
    (table) => {
      const before = written();
      db.exec(`CREATE TRIGGER test_fails BEFORE INSERT ON ${table}
               BEGIN SELECT RAISE(ABORT, 'test: the write into ${table} fails'); END;`);
      expect(() => changes.revoke(id, act())).toThrow(`test: the write into ${table} fails`);
      expect(written()).toEqual(before);
      db.exec("DROP TRIGGER test_fails");
      changes.revoke(id, act());
      expect(changes.list(id)).toHaveLength(1);
      expect(notes()).toHaveLength(1);
    },
  );

  test("two narrowings of the same version: the second is refused, and the first is whole", () => {
    const first = changes.narrow(id, v2, act());
    const after = written();
    const err = thrownBy(() => changes.narrow(id, v2Other, act({ signedDigest: H("6") })));
    expect(err).toBeInstanceOf(GrantChangeConflict);
    expect(err).toMatchObject({
      name: "GrantChangeConflict",
      legalBodyId: id,
      grantNumber: 1,
      fromVersion: 1,
      latestVersion: 2,
      revoked: false,
    });
    expect(written()).toEqual(after);
    expect(changes.list(id)).toEqual([first]);
    expect(grantRows()).toEqual([grantRowOf(v1), grantRowOf(v2)]);
    expect(notes()).toHaveLength(1);
    // A revocation that names the version already narrowed is refused the same way.
    expect(() => changes.revoke(id, act({ signedDigest: H("7") }))).toThrow(GrantChangeConflict);
    expect(written()).toEqual(after);
  });

  test("a revoked grant takes no further change: both are refused as changed meanwhile", () => {
    changes.revoke(id, act());
    const after = written();
    for (const attempt of [
      () => changes.narrow(id, v2, act({ signedDigest: H("6") })),
      () => changes.revoke(id, act({ signedDigest: H("7") })),
    ]) {
      const err = thrownBy(attempt);
      expect(err).toBeInstanceOf(GrantChangeConflict);
      expect(err).toMatchObject({ fromVersion: 1, latestVersion: 1, revoked: true });
    }
    expect(written()).toEqual(after);
  });

  test("a change of a grant the body does not have is refused as changed meanwhile", () => {
    const before = written();
    const err = thrownBy(() => changes.revoke(id, act({ grantNumber: 2 })));
    expect(err).toBeInstanceOf(GrantChangeConflict);
    expect(err).toMatchObject({ grantNumber: 2, latestVersion: null, revoked: false });
    expect(() => changes.revoke(NO_ORDER, act())).toThrow(GrantChangeConflict);
    expect(written()).toEqual(before);
  });

  test("a value no row may hold is refused before anything is written", () => {
    const before = written();
    for (const over of [
      { grantNumber: 0 },
      { fromVersion: 1.5 },
      { fromDigest: "0x01" as Hex },
      { guardian: "0x01" as GrantChangeAct["guardian"] },
      { issuedAt: AT * 1000 },
      { signature: `0x${"ab".repeat(64)}` as Hex },
      { signedDigest: "0x" as Hex },
      { statement: "" },
      { statement: "As the Guardian, I sign words that are not ASCII: é." },
      { statement: "x".repeat(2001) },
      { changedAt: 0 },
    ] as Partial<GrantChangeAct>[]) {
      expect(() => changes.revoke(id, act(over)), JSON.stringify(over)).toThrow(
        LegalBodyInputError,
      );
      expect(() => changes.narrow(id, v2, act(over)), JSON.stringify(over)).toThrow(
        LegalBodyInputError,
      );
    }
    expect(() => changes.revoke("", act())).toThrow(LegalBodyInputError);
    expect(written()).toEqual(before);
  });

  test("a narrowing whose grant is not the next version of the grant it names is refused", () => {
    const before = written();
    for (const grant of [v3, buildGrant(NARROWED, { number: 2, version: 2 }), v1]) {
      const err = thrownBy(() => changes.narrow(id, grant, act()));
      expect(err).toBeInstanceOf(LegalBodyInputError);
      expect((err as Error).message).toBe(
        "grant must be the version after the one the change names, of the same grant",
      );
    }
    // A grant whose fingerprint is not the one its canonical form states: the checks of the grant
    // rows' own repository, inside the transaction, so nothing is written.
    const lastDigit = v2.digest.slice(-1) === "0" ? "1" : "0";
    const err = thrownBy(() =>
      changes.narrow(id, { ...v2, digest: `${v2.digest.slice(0, -1)}${lastDigit}` as Hex }, act()),
    );
    expect(err).toBeInstanceOf(LegalBodyInputError);
    expect((err as Error).message).toBe("grant must be the grant its canonical form states");
    expect(written()).toEqual(before);
  });
});

describe("charter_grant_changes", () => {
  test("a change is never updated, removed or replaced", () => {
    const stored = changes.narrow(id, v2, act());
    expect(() =>
      db.prepare("UPDATE charter_grant_changes SET changed_at = changed_at + 1").run(),
    ).toThrow(APPEND_ONLY);
    expect(() => db.prepare("DELETE FROM charter_grant_changes").run()).toThrow(APPEND_ONLY);
    // A second change of version 1, as the lineage would take it but for the stored key.
    const again = { kind: "narrowed", to_digest: v2.digest, signed_digest: H("6") };
    expect(() => rawInsert(again)).toThrow(CHANGED_ONCE);
    expect(() => rawInsert(again, "INSERT OR REPLACE")).toThrow(CHANGED_ONCE);
    expect(changes.list(id)).toEqual([stored]);
  });

  test("nothing after a revocation: neither a change nor a grant row", () => {
    // Versions 1 and 2 written directly, so version 1 has no change, and version 2 revoked.
    s.grants.insert(id, v2);
    changes.revoke(id, act({ fromVersion: 2, fromDigest: v2.digest }));
    const after = written();
    // The narrowing of version 1 to version 2 that the lineage would otherwise take.
    expect(() =>
      rawInsert({ kind: "narrowed", to_digest: v2.digest, signed_digest: H("6") }),
    ).toThrow(NOT_AFTER_REVOCATION);
    // No further version of the revoked grant, through the repository or around it.
    expect(() => s.grants.insert(id, v3)).toThrow(NO_VERSION_AFTER_REVOCATION);
    expect(() =>
      db
        .prepare(
          `INSERT INTO charter_grants
             (legal_body_id, grant_number, grant_version, canonical, digest, wording)
           VALUES (?, 1, 3, ?, ?, '2026-11-draft-4')`,
        )
        .run(id, v3.canonical, v3.digest),
    ).toThrow(NO_VERSION_AFTER_REVOCATION);
    expect(written()).toEqual(after);
    // Another grant of the same body is not this one: the amendment flow's, and not refused here.
    s.grants.insert(id, buildGrant(A, { number: 2, version: 1 }));
    expect(grantRows().map((r) => [r.number, r.version])).toEqual([
      [1, 1],
      [1, 2],
      [2, 1],
    ]);
  });

  test("a revocation names the latest version of its grant and that version's digest", () => {
    s.grants.insert(id, v2);
    for (const over of [
      { from_version: 1, from_digest: v1.digest },
      { from_version: 2, from_digest: v1.digest },
      { from_version: 3, from_digest: v3.digest },
    ])
      expect(() => rawInsert(over), JSON.stringify(over)).toThrow(REVOKE_LATEST);
    expect(changes.list(id)).toEqual([]);
    rawInsert({ from_version: 2, from_digest: v2.digest });
    expect(changes.list(id)).toHaveLength(1);
  });

  test("a narrowing names a version and its digest, and the next version, the latest, and its digest", () => {
    const narrowing = {
      kind: "narrowed",
      from_version: 1,
      from_digest: v1.digest,
      to_digest: v2.digest,
    };
    // No version 2 yet.
    expect(() => rawInsert(narrowing)).toThrow(NARROW_NEXT);
    s.grants.insert(id, v2);
    for (const over of [
      // A to_digest that is not the next row's digest.
      { to_digest: H("e") },
      { to_digest: v1.digest },
      // A from_digest that is not the changed row's digest.
      { from_digest: v2.digest },
    ])
      expect(() => rawInsert({ ...narrowing, ...over }), JSON.stringify(over)).toThrow(NARROW_NEXT);
    expect(changes.list(id)).toEqual([]);
    // A version after the next one: the change no longer makes the latest version.
    const withThird = () => {
      s.grants.insert(id, v3);
      return rawInsert(narrowing);
    };
    db.exec("SAVEPOINT third");
    expect(withThird).toThrow(NARROW_NEXT);
    db.exec("ROLLBACK TO third");
    db.exec("RELEASE third");
    expect(grantRows()).toEqual([grantRowOf(v1), grantRowOf(v2)]);
    // The same narrowing, its digests the rows', is taken.
    rawInsert(narrowing);
    expect(changes.list(id)).toHaveLength(1);
  });

  test("the database refuses a shape the repository never writes", () => {
    for (const over of [
      { kind: "removed" },
      // A revocation makes no version, so it names none.
      { to_digest: H("e") },
      { guardian: guardian.address },
      // A contract's row, whose signer is not its guardian: the guardian's shape alone refuses it.
      {
        guardian: "0x01",
        signer_kind: "contract",
        signature_checked_block: 7,
        signer_key: OWNER.toLowerCase(),
      },
      { issued_at: (AT - 30) * 1000 },
      { issued_at: AT + 0.5 },
      { signature: SIG.toUpperCase().replace("0X", "0x") },
      { signature: `0x${"ab".repeat(64)}` },
      { signed_digest: H("C") },
      { statement: "" },
      { statement: "As the Guardian, I sign words that are not ASCII: é." },
      { statement: "x".repeat(2001) },
      { changed_at: 0 },
    ])
      expect(() => rawInsert(over), JSON.stringify(over)).toThrow(/CHECK constraint failed/);
    expect(changes.list(id)).toEqual([]);
    // The same row with every value in shape is taken.
    rawInsert();
    expect(changes.list(id)).toHaveLength(1);
  });

  test("migrate run again leaves the table, its triggers and its rows as they were", () => {
    changes.narrow(id, v2, act());
    const state = () => ({
      schema: db
        .prepare(
          `SELECT type, name, sql FROM sqlite_master
            WHERE (tbl_name = 'charter_grant_changes' OR name = 'trg_charter_grants_not_after_revocation')
              AND sql IS NOT NULL ORDER BY type, name`,
        )
        .all(),
      rows: db.prepare("SELECT * FROM charter_grant_changes").all(),
      grants: db.prepare("SELECT * FROM charter_grants").all(),
    });
    const before = state();
    expect(before.schema.map((o) => (o as { name: string }).name)).toEqual([
      "charter_grant_changes",
      "trg_charter_grant_changes_narrow_next",
      "trg_charter_grant_changes_no_delete",
      "trg_charter_grant_changes_no_replace",
      "trg_charter_grant_changes_no_update",
      "trg_charter_grant_changes_not_after_revocation",
      "trg_charter_grant_changes_revoke_latest",
      "trg_charter_grants_not_after_revocation",
    ]);
    migrate(db);
    expect(state()).toEqual(before);
    expect(changes.list(id)).toHaveLength(1);
  });
});
