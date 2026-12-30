/**
 * The stored lineage of an order's grant on the Charter: every version and every change, read from
 * their rows and checked against the frozen text (`storedOrderGrant`), then against the Guardian's
 * signature on each change (`readStoredGrant`), by readers that answer instead of refusing: a
 * lineage that does not check is answered by the one word that says why, with no ops line written
 * and nothing thrown. The order's own doors read the same checks through `readOrderGrant`, and a
 * draft's doors through `readDraftGrant`, which still write their error line and refuse.
 *
 * The database is real (in memory). A lineage that must read as good is signed for real by the
 * legal body's Guardian, a key made for this run, over the message the server builds. A row or a
 * change no door would write is written through the repository where no guard of the database
 * refuses it; else straight into its table while the guards of the lineage are dropped
 * (`pastTheLineageGuards`), as the pot's tests write past theirs, and put back by the next
 * migration. Every amount is a made-up fixture; every company and filing number is an invention,
 * and every other key is one of anvil's published test accounts.
 */
import { type Address, type Hex, getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "../../src/errors";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import {
  type Grant,
  type GrantChoices,
  SCHEDULE_A_DECLARED_SENTENCE,
  SCHEDULE_A_WORDING,
  buildGrant,
} from "../../src/legalBody/grant";
import { assertOpenDraft } from "../../src/legalBody/linkDoor";
import {
  type GrantUnverifiable,
  type StoredGrant,
  readDraftGrant,
  readOrderGrant,
  readStoredGrant,
  storedOrderGrant,
} from "../../src/legalBody/orderGrant";
import { createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { GRANT_CHANGE_STATEMENTS } from "../../src/legalBody/texts/grantChangeStatement";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import type {
  CharterGrantChangeRow,
  GrantChangeAct,
} from "../../src/persistence/charterGrantChangeRepository";
import type { CharterGrantRow } from "../../src/persistence/charterGrantRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { legacyCaller } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, recordHuman } from "../helpers/customerCompanyFixtures";
import {
  insertChangeRow,
  insertGrantRow,
  pastTheLineageGuards,
  signedChange,
} from "../helpers/grantChangeFixtures";
import { A, B } from "../helpers/grantFixtures";
import {
  H,
  type LegalBodyStores,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";

/** The Guardian of every draft order here, a verified human. */
const guardian: Address = getAddress(ANVIL_ACCOUNT_2.address);
/** The Guardian of every legal body created here, and a key that is not its signer: both made for
 *  this run. */
const keyed = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
/** 2026-12-02T00:00:00Z, in unix seconds: when every change here is issued. */
const AT = Date.parse("2026-12-02T00:00:00.000Z") / 1000;
/** A placeholder of the shape of a signature, 65 bytes, that is no one's. */
const NO_ONES = `0x${"ab".repeat(65)}` as Hex;

/** The grant as adopted (`A`), two narrowings of it (counterparties restricted, then an end set),
 *  another narrowing into version 2, a version 2 wider than `A`, and a version 2 that is `A`
 *  again. */
const NARROWED: GrantChoices = { ...A, counterparties: "active_legal_body" };
const NARROWED_AGAIN: GrantChoices = { ...NARROWED, endsOn: "2027-06-30" };
const WIDER: GrantChoices = {
  ...A,
  acts: {
    ...A.acts,
    buy: { allowed: true, perAct: 200, per30Days: 2000, above: "guardian_signature" },
  },
};
const v1 = buildGrant(A, { number: 1, version: 1 });
const v2 = buildGrant(NARROWED, { number: 1, version: 2 });
const v3 = buildGrant(NARROWED_AGAIN, { number: 1, version: 3 });
const v2Other = buildGrant({ ...A, endsOn: "2027-06-30" }, { number: 1, version: 2 });
const v2Wider = buildGrant(WIDER, { number: 1, version: 2 });
const v2Same = buildGrant(A, { number: 1, version: 2 });

let s: LegalBodyStores;
/** Every line written to stdout since the last reset: the ops lines among them. */
let lines: string[];

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  recordHuman(s.store, guardian, "3001", Date.now());
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

/** The agreement an order froze, re-verified. */
function verifiedOf(row: LegalBodyRecord) {
  if (row.oaManifestHash === null) throw new Error(`order ${row.legalBodyId} froze no agreement`);
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error(`order ${row.legalBodyId}: unreadable agreement`);
  return verified;
}

/** A draft order on the Charter pair with fixture `A`, its company declared under the pair's own
 *  declaration: its row, its one grant row and its frozen agreement, re-verified. */
function charterOrder() {
  const companyId = customerCompany(s, guardian, {
    wordingVersion: CHARTER_LEGAL_TEXTS.declaration.version,
  });
  const view = createOrder(
    legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS }),
    legacyCaller(guardian),
    {
      companyId,
      grant: structuredClone(A),
    },
  );
  const body = s.repo.findById(view.id);
  if (body === undefined) throw new Error(`order ${view.id} is not stored`);
  const rows = s.grants.list(view.id);
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) throw new Error(`order ${view.id}: not one grant`);
  return { legalBodyId: view.id, body, row, verified: verifiedOf(body) };
}

/** A legal body created under the Charter, its Guardian `keyed`, with fixture `A` as version 1 of
 *  its grant: its row and its frozen agreement, re-verified. */
function createdBody() {
  const body = potBody(s, { tenant: keyed.address, grant: structuredClone(A) });
  return { body, verified: verifiedOf(body) };
}
type Made = ReturnType<typeof createdBody>;

/** The change of `from` into `to` (null: a revocation), signed by the Guardian unless told
 *  otherwise, over the message the server builds, and written through the repository `n` seconds
 *  after it was issued. */
const changed = (
  body: LegalBodyRecord,
  from: Grant,
  to: Grant | null,
  o: { n?: number; signer?: typeof keyed; guardian?: Address } = {},
) =>
  signedChange(s.grantChanges, body, from, to, {
    signer: o.signer ?? keyed,
    guardian: o.guardian,
    issuedAt: AT,
    changedAt: AT + (o.n ?? 1),
  });

/** The Guardian's act on version 1 of grant 1, as the repository takes it, its signature no
 *  one's. */
const unsignedAct = (
  body: LegalBodyRecord,
  over: Partial<GrantChangeAct> = {},
): GrantChangeAct => ({
  grantNumber: 1,
  fromVersion: 1,
  fromDigest: v1.digest,
  guardian: body.guardian,
  signer: { kind: "key", key: body.guardian },
  issuedAt: AT,
  signature: NO_ONES,
  signedDigest: H("5"),
  statement: GRANT_CHANGE_STATEMENTS.narrowed,
  changedAt: AT + 1,
  ...over,
});

/** A change row of the body's grant 1 as no door writes it: a narrowing of version 1 into `v2`,
 *  in the Guardian's name, its signature no one's, unless told otherwise. */
const changeRow = (
  body: LegalBodyRecord,
  over: Partial<CharterGrantChangeRow> = {},
): CharterGrantChangeRow => ({
  legalBodyId: body.legalBodyId,
  grantNumber: 1,
  fromVersion: 1,
  kind: "narrowed",
  fromDigest: v1.digest,
  toDigest: v2.digest,
  guardian: body.guardian.toLowerCase() as Address,
  signer: { kind: "key", key: body.guardian },
  issuedAt: AT,
  signature: NO_ONES,
  signedDigest: H("5"),
  statement: GRANT_CHANGE_STATEMENTS.narrowed,
  changedAt: AT + 1,
  ...over,
});

/** The refusal an async read throws, as code, status and sentence. */
async function refusalOf(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return { code: err.code, status: err.status, message: err.message };
  }
  throw new Error("expected a refusal");
}

/** The refusal a read throws, as code, status and sentence. */
function syncRefusalOf(run: () => unknown) {
  try {
    run();
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return { code: err.code, status: err.status, message: err.message };
  }
  throw new Error("expected a refusal");
}

const UNREADABLE = {
  code: "grant_unreadable",
  status: 500,
  message: LEGAL_BODY_SENTENCES.grant_unreadable,
};

/** The one error line a reader that refuses writes for `legalBodyId` and `reason`. */
const unverifiableLine = (legalBodyId: string, reason: GrantUnverifiable) => ({
  opslog: "legal_body_grant_unverifiable",
  at: expect.any(String),
  level: "error",
  legalBodyId,
  reason,
});

/**
 * What each reader answers for the body's lineage as stored, when it does not check by `word`: the
 * read of steps 1 to 5 answers the word, but for a signature, which it does not check, so it
 * answers the lineage; the full read answers the word; neither writes a line. The order's reader
 * refuses `grant_unreadable` after one error line naming the body and the word.
 */
async function expectWord(made: Made, word: GrantUnverifiable): Promise<void> {
  const { body, verified } = made;
  lines = [];
  const read = storedOrderGrant(s, body, verified.termsDoc);
  if (word === "change_not_signed") expect(read).toHaveProperty("versions");
  else expect(read).toEqual({ problem: word });
  expect(await readStoredGrant(s, body, verified.termsDoc)).toEqual({ problem: word });
  expect(lines).toEqual([]);

  expect(await refusalOf(() => readOrderGrant(s, body, verified))).toEqual(UNREADABLE);
  expect(lines.map((line) => JSON.parse(line))).toEqual([unverifiableLine(body.legalBodyId, word)]);
}

/** The grant rows and change rows a stub answers in place of the order's own, from its real row:
 *  one case for each word, held to the type by the compiler. */
type Stored = { rows: CharterGrantRow[]; changes: CharterGrantChangeRow[] };
/** `grant` as a row of the order's, under its own key. */
const rowOf = (row: CharterGrantRow, grant: Grant): CharterGrantRow => ({
  ...row,
  number: grant.value.number,
  version: grant.value.version,
  canonical: grant.canonical,
  digest: grant.digest,
  wording: SCHEDULE_A_WORDING,
});
/** A narrowing of the order's version 1 into `to`, in its Guardian's name, its signature no
 *  one's. */
const stubNarrowing = (row: CharterGrantRow, to: Grant): CharterGrantChangeRow => ({
  legalBodyId: row.legalBodyId,
  grantNumber: 1,
  fromVersion: 1,
  kind: "narrowed",
  fromDigest: row.digest,
  toDigest: to.digest,
  guardian: guardian.toLowerCase() as Address,
  signer: { kind: "key", key: guardian },
  issuedAt: AT,
  signature: NO_ONES,
  signedDigest: H("5"),
  statement: GRANT_CHANGE_STATEMENTS.narrowed,
  changedAt: AT + 1,
});
const STORED: Record<GrantUnverifiable, (row: CharterGrantRow) => Stored> = {
  no_row: () => ({ rows: [], changes: [] }),
  rows_unknown: (row) => ({
    rows: [row, rowOf(row, buildGrant(B, { number: 2, version: 1 }))],
    changes: [],
  }),
  wording_unknown: (row) => ({ rows: [{ ...row, wording: "not-a-wording" }], changes: [] }),
  not_canonical: (row) => ({ rows: [{ ...row, canonical: `${row.canonical} ` }], changes: [] }),
  digest_mismatch: (row) => ({
    rows: [{ ...row, digest: buildGrant(B, { number: 1, version: 1 }).digest }],
    changes: [],
  }),
  // Version 1's canonical form, stored as version 2.
  key_mismatch: (row) => ({ rows: [row, { ...row, version: 2 }], changes: [] }),
  not_in_terms: (row) => ({
    rows: [rowOf(row, buildGrant(B, { number: 1, version: 1 }))],
    changes: [],
  }),
  // A version 2 with no change that made it.
  lineage_broken: (row) => ({ rows: [row, rowOf(row, v2)], changes: [] }),
  not_narrower: (row) => ({
    rows: [row, rowOf(row, v2Wider)],
    changes: [stubNarrowing(row, v2Wider)],
  }),
  change_not_signed: (row) => ({ rows: [row, rowOf(row, v2)], changes: [stubNarrowing(row, v2)] }),
};
const PROBLEMS = Object.keys(STORED) as GrantUnverifiable[];

describe("the stored grant, read without a throw", () => {
  test.each(PROBLEMS)(
    "a lineage that does not check is answered by its word, with no line written: %s",
    async (problem) => {
      const { legalBodyId, body, row, verified } = charterOrder();
      const answered = STORED[problem](row);
      const grants = { list: vi.fn((_id: string) => answered.rows) };
      const grantChanges = { list: vi.fn((_id: string) => answered.changes) };
      lines = [];

      const read = storedOrderGrant({ grants, grantChanges }, body, verified.termsDoc);
      // Steps 1 to 5 check no signature: a lineage whose only fault is one reads.
      if (problem === "change_not_signed") expect(read).toHaveProperty("versions");
      else expect(read).toEqual({ problem });
      expect(await readStoredGrant({ grants, grantChanges }, body, verified.termsDoc)).toEqual({
        problem,
      });
      expect(grants.list).toHaveBeenCalledWith(legalBodyId);
      expect(lines).toEqual([]);
    },
  );

  test("a stored grant of one row that checks is answered as a lineage of one version, with no line written", async () => {
    const { body, row, verified } = charterOrder();
    lines = [];
    const one = { row, grant: v1, change: null };
    const expected: StoredGrant = { versions: [one], current: one, revocation: null };

    expect(storedOrderGrant(s, body, verified.termsDoc)).toEqual(expected);
    expect(await readStoredGrant(s, body, verified.termsDoc)).toEqual(expected);
    expect(lines).toEqual([]);
  });

  test("every row is read: a later row that does not check is answered by its word, never the earlier grant", () => {
    const { body, row, verified } = charterOrder();
    const later: CharterGrantRow = { ...rowOf(row, v2), wording: "not-a-wording" };

    expect(
      storedOrderGrant(
        { grants: { list: () => [row, later] }, grantChanges: { list: () => [] } },
        body,
        verified.termsDoc,
      ),
    ).toEqual({ problem: "wording_unknown" });
  });
});

describe("a lineage that checks", () => {
  test("one row reads as before: version 1 alone, with no change and no revocation", async () => {
    const made = createdBody();
    const [row] = s.grants.list(made.body.legalBodyId);
    if (row === undefined) throw new Error("no grant row");
    const one = { row, grant: v1, change: null };
    const expected: StoredGrant = { versions: [one], current: one, revocation: null };
    lines = [];

    expect(storedOrderGrant(s, made.body, made.verified.termsDoc)).toEqual(expected);
    expect(await readStoredGrant(s, made.body, made.verified.termsDoc)).toEqual(expected);
    expect(await readOrderGrant(s, made.body, made.verified)).toEqual({
      grant: v1,
      revokedAt: null,
    });
    expect(lines).toEqual([]);
  });

  test("two versions and the narrowing between them read as a lineage, and version 2 is not held to the adopted text", async () => {
    const made = createdBody();
    const narrowing = await changed(made.body, v1, v2);
    const [row1, row2] = s.grants.list(made.body.legalBodyId);
    if (row1 === undefined || row2 === undefined) throw new Error("not two grant rows");
    const current = { row: row2, grant: v2, change: narrowing };
    const expected: StoredGrant = {
      versions: [{ row: row1, grant: v1, change: null }, current],
      current,
      revocation: null,
    };
    // The adopted text states version 1, and never version 2.
    expect(made.verified.termsDoc).toContain(v1.scheduleA);
    expect(made.verified.termsDoc).not.toContain(v2.scheduleA);
    lines = [];

    expect(storedOrderGrant(s, made.body, made.verified.termsDoc)).toEqual(expected);
    expect(await readStoredGrant(s, made.body, made.verified.termsDoc)).toEqual(expected);
    expect(await readOrderGrant(s, made.body, made.verified)).toEqual({
      grant: v2,
      revokedAt: null,
    });
    expect(lines).toEqual([]);
  });

  test("three versions, then a revocation: the current version is the last narrowed one, and revokedAt is the revocation's time", async () => {
    const made = createdBody();
    const first = await changed(made.body, v1, v2, { n: 1 });
    const second = await changed(made.body, v2, v3, { n: 2 });
    const revocation = await changed(made.body, v3, null, { n: 3 });
    const rows = s.grants.list(made.body.legalBodyId);
    expect(rows.map((r) => r.version)).toEqual([1, 2, 3]);
    const versions = [
      { row: rows[0], grant: v1, change: null },
      { row: rows[1], grant: v2, change: first },
      { row: rows[2], grant: v3, change: second },
    ];
    const expected = { versions, current: versions[2], revocation };

    expect(storedOrderGrant(s, made.body, made.verified.termsDoc)).toEqual(expected);
    expect(await readStoredGrant(s, made.body, made.verified.termsDoc)).toEqual(expected);
    expect(await readOrderGrant(s, made.body, made.verified)).toEqual({
      grant: v3,
      revokedAt: AT + 3,
    });
    expect(lines).toEqual([]);
  });

  test("a revocation of version 1: version 1 stays the current version, revoked", async () => {
    const made = createdBody();
    const revocation = await changed(made.body, v1, null, { n: 5 });
    const [row] = s.grants.list(made.body.legalBodyId);
    const one = { row, grant: v1, change: null };

    expect(await readStoredGrant(s, made.body, made.verified.termsDoc)).toEqual({
      versions: [one],
      current: one,
      revocation,
    });
    expect(await readOrderGrant(s, made.body, made.verified)).toEqual({
      grant: v1,
      revokedAt: AT + 5,
    });
  });
});

describe("each word, from a row or a change written past the doors", () => {
  test("rows_unknown: a row of another grant number, written through the repository", async () => {
    const made = createdBody();
    s.grants.insert(made.body.legalBodyId, buildGrant(B, { number: 2, version: 1 }));
    await expectWord(made, "rows_unknown");
  });

  test("key_mismatch: a row whose grant states another version, or another number, than its key", async () => {
    const asVersion2 = createdBody();
    // Version 1's canonical form, under the key of version 2: no guard reads the canonical form.
    insertGrantRow(s.db, asVersion2.body.legalBodyId, v1, { number: 1, version: 2 });
    await expectWord(asVersion2, "key_mismatch");

    const ofGrant2 = createdBody();
    insertGrantRow(
      s.db,
      ofGrant2.body.legalBodyId,
      buildGrant(NARROWED, { number: 2, version: 2 }),
      {
        number: 1,
        version: 2,
      },
    );
    await expectWord(ofGrant2, "key_mismatch");
  });

  const broken: [string, (made: Made) => unknown][] = [
    [
      "a version that no change made, written through the repository",
      ({ body }) => s.grants.insert(body.legalBodyId, v2),
    ],
    [
      "a gap in the versions: version 3 narrowed from version 1",
      ({ body }) =>
        pastTheLineageGuards(s.db, () => {
          insertGrantRow(s.db, body.legalBodyId, v3);
          insertChangeRow(s.db, changeRow(body, { toDigest: v3.digest }));
        }),
    ],
    [
      "a narrowing that names another digest of the version it changes",
      ({ body }) =>
        pastTheLineageGuards(s.db, () => {
          insertGrantRow(s.db, body.legalBodyId, v2);
          insertChangeRow(s.db, changeRow(body, { fromDigest: H("a") }));
        }),
    ],
    [
      "a narrowing that names another digest of the version it made",
      ({ body }) =>
        pastTheLineageGuards(s.db, () => {
          insertGrantRow(s.db, body.legalBodyId, v2);
          insertChangeRow(s.db, changeRow(body, { toDigest: v2Other.digest }));
        }),
    ],
    [
      "a narrowing of the latest version, which made no version",
      ({ body }) => pastTheLineageGuards(s.db, () => insertChangeRow(s.db, changeRow(body))),
    ],
    [
      "a revocation of a version after the latest",
      ({ body }) =>
        pastTheLineageGuards(s.db, () =>
          insertChangeRow(
            s.db,
            changeRow(body, { kind: "revoked", fromVersion: 2, toDigest: null }),
          ),
        ),
    ],
    [
      "a revocation that names another digest of the latest version",
      ({ body }) =>
        pastTheLineageGuards(s.db, () =>
          insertChangeRow(
            s.db,
            changeRow(body, { kind: "revoked", fromDigest: H("a"), toDigest: null }),
          ),
        ),
    ],
    [
      "a change of another grant",
      ({ body }) =>
        pastTheLineageGuards(s.db, () =>
          insertChangeRow(
            s.db,
            changeRow(body, { kind: "revoked", grantNumber: 2, toDigest: null }),
          ),
        ),
    ],
    [
      // No guard of the database reads the Guardian: the repository writes it. The signature is
      // the stranger's own, over the message that names it, so only the Guardian is wrong.
      "a narrowing in the name of another Guardian, signed by it",
      ({ body }) => changed(body, v1, v2, { signer: stranger, guardian: stranger.address }),
    ],
    [
      "a revocation in the name of another Guardian, signed by it",
      ({ body }) => changed(body, v1, null, { signer: stranger, guardian: stranger.address }),
    ],
  ];
  for (const [name, write] of broken)
    test(`lineage_broken: ${name}`, async () => {
      const made = createdBody();
      await write(made);
      await expectWord(made, "lineage_broken");
    });

  const wider: [string, (made: Made) => Promise<unknown>][] = [
    ["a version 2 wider than version 1", ({ body }) => changed(body, v1, v2Wider)],
    ["a version 2 that changes nothing", ({ body }) => changed(body, v1, v2Same)],
    [
      "a version 3 that widens again what version 2 narrowed",
      async ({ body }) => {
        await changed(body, v1, v2, { n: 1 });
        await changed(body, v2, buildGrant(A, { number: 1, version: 3 }), { n: 2 });
      },
    ],
    [
      // The versions are compared before any signature is read.
      "a version 2 wider than version 1, under a signature that is no one's",
      async ({ body }) => s.grantChanges.narrow(body.legalBodyId, v2Wider, unsignedAct(body)),
    ],
  ];
  for (const [name, write] of wider)
    test(`not_narrower, under the Guardian's signature: ${name}`, async () => {
      const made = createdBody();
      await write(made);
      await expectWord(made, "not_narrower");
    });

  const unsigned: [string, (made: Made) => Promise<unknown>][] = [
    [
      "a narrowing whose signature is no one's",
      async ({ body }) => s.grantChanges.narrow(body.legalBodyId, v2, unsignedAct(body)),
    ],
    [
      "a revocation signed by another key, over the message that names the Guardian",
      ({ body }) => changed(body, v1, null, { signer: stranger }),
    ],
    [
      "a second narrowing whose signature is no one's, after one the Guardian signed",
      async ({ body }) => {
        await changed(body, v1, v2, { n: 1 });
        s.grantChanges.narrow(
          body.legalBodyId,
          v3,
          unsignedAct(body, { fromVersion: 2, fromDigest: v2.digest, changedAt: AT + 2 }),
        );
      },
    ],
    [
      "a revocation whose words are not a revocation's, after a narrowing the Guardian signed",
      async ({ body }) => {
        await changed(body, v1, v2, { n: 1 });
        s.grantChanges.revoke(
          body.legalBodyId,
          unsignedAct(body, { fromVersion: 2, fromDigest: v2.digest, changedAt: AT + 2 }),
        );
      },
    ],
  ];
  for (const [name, write] of unsigned)
    test(`change_not_signed: ${name}`, async () => {
      const made = createdBody();
      await write(made);
      await expectWord(made, "change_not_signed");
    });
});

describe("a draft's grant, read with no signature checked", () => {
  test("a draft with no change reads its grant, as the doors that act on a draft read it", () => {
    const { body, verified } = charterOrder();
    lines = [];
    expect(readDraftGrant(s, body, verified)).toEqual(v1);
    expect(
      assertOpenDraft(legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS }), body, Date.now())
        .grant,
    ).toEqual(v1);
    expect(lines).toEqual([]);
  });

  // A change needs a created legal body, so no door writes one for a draft: the repository does
  // here, as no guard of the database reads the body's state.
  const changes: [string, (body: LegalBodyRecord) => unknown][] = [
    ["a narrowing", (body) => s.grantChanges.narrow(body.legalBodyId, v2, unsignedAct(body))],
    [
      "a revocation",
      (body) =>
        s.grantChanges.revoke(
          body.legalBodyId,
          unsignedAct(body, { statement: GRANT_CHANGE_STATEMENTS.revoked }),
        ),
    ],
  ];
  for (const [name, write] of changes)
    test(`a draft whose lineage holds ${name} is grant_unreadable, after one error line`, () => {
      const { body, verified } = charterOrder();
      write(body);
      lines = [];

      expect(syncRefusalOf(() => readDraftGrant(s, body, verified))).toEqual(UNREADABLE);
      expect(
        syncRefusalOf(() =>
          assertOpenDraft(legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS }), body, Date.now()),
        ),
      ).toEqual(UNREADABLE);
      // No signature is checked on this path, and a body not created makes no message to check
      // one against: the word is the one the full read answers for it.
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        unverifiableLine(body.legalBodyId, "change_not_signed"),
        unverifiableLine(body.legalBodyId, "change_not_signed"),
      ]);
    });
});

describe("the order's own doors", () => {
  test("readOrderGrant still refuses a stored grant that does not check, after one error line", async () => {
    const { legalBodyId, body, row, verified } = charterOrder();
    const answered = STORED.not_in_terms(row);
    const deps = {
      grants: { list: () => answered.rows },
      grantChanges: { list: () => answered.changes },
    };
    lines = [];

    expect(await refusalOf(() => readOrderGrant(deps, body, verified))).toEqual(UNREADABLE);
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      unverifiableLine(legalBodyId, "not_in_terms"),
    ]);
  });
});

describe("the sentence that closes every Schedule A", () => {
  /** Fixture `A` with no act that names an amount: only receiving payment is allowed. */
  const receiveOnly = structuredClone(A);
  for (const kind of [
    "provideServices",
    "acceptEngagement",
    "issueInvoice",
    "buy",
    "pay",
    "engageContractor",
  ] as const)
    receiveOnly.acts[kind] = { allowed: false };

  const lastLine = (choices: typeof A) =>
    buildGrant(choices, { number: 1, version: 1 }).scheduleA.split("\n").at(-1);

  test("is exported under its name, and closes the last line of a Schedule A, with or without an amount", () => {
    expect(SCHEDULE_A_DECLARED_SENTENCE).toBe(
      "Every limit in this grant is declared (section 5.5): nothing of Novi Corpus's stops the agent from exceeding it.",
    );
    expect(lastLine(A)?.endsWith(` ${SCHEDULE_A_DECLARED_SENTENCE}`)).toBe(true);
    expect(lastLine(receiveOnly)).toBe(SCHEDULE_A_DECLARED_SENTENCE);
  });
});
