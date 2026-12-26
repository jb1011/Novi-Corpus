/**
 * The link in a notice to the Guardian's recorded email address (`grantNoticeLink.ts`): where a
 * notice stands, read with the token alone; the cancel that abandons a draft not yet created, as
 * the Guardian's own abandon does; and the report that tells Novi Corpus and changes nothing else.
 *
 * Over a real in-memory database, on a sandbox deployment on the Charter pair. Every token is made
 * in the test (`links.mint`), as the notices' queues make them. The Guardian's key is made by this
 * run, so a narrowing or a revocation of its grant is signed for real. Every name, company and
 * filing number is an invention, and every amount of a grant a made-up fixture.
 */
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { getAddress, keccak256, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "../../src/errors";
import { type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import {
  GRANT_NOTICE_CANCEL_REASON,
  type GrantNoticeLinkDeps,
  cancelGrantRequest,
  readGrantNotice,
  reportGrantNotice,
} from "../../src/legalBody/grantNoticeLink";
import { createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  GRANT_NOTICE_LINK_SECONDS,
  type GrantNoticeLinkKind,
  SqliteGrantNoticeLinkRepository,
  grantNoticeTokenHash,
} from "../../src/persistence/grantNoticeLinkRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { parseSqliteUtc } from "../../src/util/sqliteTime";
import { legacyCaller } from "../helpers/accounts";
import { recordHuman } from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A } from "../helpers/grantFixtures";
import {
  DAY_MS,
  type LegalBodyStores,
  adoptFor,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";

/** The Guardian, whose key this run makes, so its changes are signed for real. A verified human. */
const guardian = privateKeyToAccount(generatePrivateKey());

/** Grant A narrowed: only counterparties with an active legal body. */
const Y: GrantChoices = { ...A, counterparties: "active_legal_body" };
const v1 = buildGrant(A, { number: 1, version: 1 });
const v2 = buildGrant(Y, { number: 1, version: 2 });

/** The server's clock, in milliseconds: the real time, which a draft's `createdAt` is stamped
 *  with, unless a test moves it. */
let nowMs: number;
const nowSec = () => Math.floor(nowMs / 1000);
let db: Database.Database;
let s: LegalBodyStores;
let links: SqliteGrantNoticeLinkRepository;
let lines: string[];
let made = 0;

beforeEach(() => {
  nowMs = Date.now();
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  links = new SqliteGrantNoticeLinkRepository(db);
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  recordHuman(s.store, guardian.address, "notice-link-guardian", Date.now());
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const deps = (): GrantNoticeLinkDeps => ({
  orders: legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS, now: () => nowMs }),
  links,
});

/** The ops lines of `event`, parsed. */
const opsLines = (event: string) =>
  lines
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l.opslog === event);

/** A draft of the Guardian on the Charter with grant A, placed through the order's own door. */
function draft(): LegalBodyRecord {
  made += 1;
  const companyId = customerCompany(s, guardian.address, {
    filingNumber: `TEST-N${String(made).padStart(4, "0")}`,
    wordingVersion: CHARTER_LEGAL_TEXTS.declaration.version,
  });
  const view = createOrder(deps().orders, legacyCaller(guardian.address), {
    companyId,
    grant: structuredClone(A),
  });
  const row = s.repo.findById(view.id);
  if (row === undefined) throw new Error("the draft is not stored");
  return row;
}

/** `row` reserved for a link: the creation is on its way. */
function reserve(row: LegalBodyRecord): void {
  const outcome = s.repo.reserve(row.legalBodyId, {
    agentId: String(9_100 + made),
    identityOwner: getAddress("0x00000000000000000000000000000000000a0003"),
    linkDigest: keccak256(toHex(`notice-link:${made}`)),
    linkDeadline: 1_900_000_000,
    linkSignature: "0x01",
    bodyAddress: getAddress(`0x${(0xd07000 + made).toString(16).padStart(40, "0")}`),
    observedAtBlock: 1,
    firstCheckAt: nowMs,
  });
  if (outcome !== "reserved") throw new Error(`reserve gave ${outcome}`);
}

/** A legal body of the Guardian, created under the Charter with grant A and linked. */
const created = () => potBody(s, { tenant: guardian.address, grant: structuredClone(A), nowMs });

/** A token of `kind` for `row`, made at `at` (unix seconds, now unless told otherwise). */
function token(
  row: LegalBodyRecord,
  kind: GrantNoticeLinkKind = "signature",
  o: { version?: number; at?: number } = {},
): string {
  return links.mint({
    legalBodyId: row.legalBodyId,
    kind,
    grantNumber: 1,
    grantVersion: o.version ?? 1,
    at: o.at ?? nowSec(),
  }).token;
}

/** The refusal a call answered, as the house envelope carries it. */
async function refusalOf(run: () => unknown): Promise<{
  code: string;
  status: number;
  message: string;
  details: unknown;
}> {
  try {
    await run();
  } catch (err) {
    if (err instanceof ApiError)
      return { code: err.code, status: err.status, message: err.message, details: err.details };
    throw err;
  }
  throw new Error("the call was not refused");
}

const NOT_FOUND = {
  code: "notice_not_found",
  status: 404,
  message: LEGAL_BODY_SENTENCES.notice_not_found,
  details: undefined,
};
const cannotCancel = (state: string) => ({
  code: "notice_cannot_cancel",
  status: 409,
  message: LEGAL_BODY_SENTENCES.notice_cannot_cancel,
  details: { state },
});

describe("the sentences of the two codes", () => {
  test("word for word", () => {
    expect(LEGAL_BODY_SENTENCES.notice_not_found).toBe(
      "This link is not valid, or it is more than 30 days old.",
    );
    expect(LEGAL_BODY_SENTENCES.notice_cannot_cancel).toBe(
      "This request can no longer be cancelled from this link.",
    );
  });
});

describe("read: each state, by a token made in the test", () => {
  test("waiting: a draft not adopted, read whole", async () => {
    const row = draft();
    const at = nowSec() - 60;
    const t = token(row, "signature", { at });
    expect(await readGrantNotice(deps(), t)).toEqual({
      kind: "signature",
      state: "waiting",
      company: "Example Holdings LLC",
      grant: { number: 1, version: 1, digest: v1.digest, scheduleA: v1.scheduleA, revokedAt: null },
      askedAt: at,
      changedAt: null,
      can: { cancel: true, report: true },
      cancelledAt: null,
      reportedAt: null,
      expiresAt: at + GRANT_NOTICE_LINK_SECONDS,
    });
    // A read writes nothing and says nothing.
    expect(links.findByToken(t)).toMatchObject({ cancelledAt: null, reportedAt: null });
    expect(lines).toEqual([]);
  });

  test("adopted: a draft whose agreement the Guardian adopted", async () => {
    const row = draft();
    adoptFor(s, row, nowMs);
    const view = await readGrantNotice(deps(), token(row));
    expect(view.state).toBe("adopted");
    expect(view.can).toEqual({ cancel: true, report: true });
    expect(view.grant.digest).toBe(v1.digest);
  });

  test("creating: the draft reserved, its creation on its way", async () => {
    const row = draft();
    adoptFor(s, row, nowMs);
    reserve(row);
    const view = await readGrantNotice(deps(), token(row));
    expect(view.state).toBe("creating");
    expect(view.can).toEqual({ cancel: false, report: true });
  });

  test("created: the legal body exists, deployed or linked, and the grant is shown as it was asked for, with when it was changed since", async () => {
    const linked = created();
    const view = await readGrantNotice(deps(), token(linked));
    expect(view).toMatchObject({
      kind: "signature",
      state: "created",
      grant: { number: 1, version: 1, digest: v1.digest, scheduleA: v1.scheduleA, revokedAt: null },
      changedAt: null,
      can: { cancel: false, report: true },
    });
    const deployed = potBody(s, {
      tenant: guardian.address,
      grant: structuredClone(A),
      state: "deployed",
      nowMs,
    });
    expect((await readGrantNotice(deps(), token(deployed))).state).toBe("created");
    // Narrowed since: still the version asked for, not revoked, and when it changed.
    await signedChange(s.grantChanges, linked, v1, v2, {
      signer: guardian,
      issuedAt: nowSec() - 40,
      changedAt: nowSec() - 30,
    });
    expect(await readGrantNotice(deps(), token(linked))).toMatchObject({
      state: "created",
      grant: { version: 1, digest: v1.digest, scheduleA: v1.scheduleA, revokedAt: null },
      changedAt: nowSec() - 30,
    });
    // Revoked since: still the version asked for, and the revocation's second, in both fields.
    await signedChange(s.grantChanges, linked, v2, null, {
      signer: guardian,
      issuedAt: nowSec() - 20,
      changedAt: nowSec() - 10,
    });
    expect(await readGrantNotice(deps(), token(linked))).toMatchObject({
      state: "created",
      grant: { version: 1, digest: v1.digest, revokedAt: nowSec() - 10 },
      changedAt: nowSec() - 10,
    });
  });

  test("closed: abandoned by the Guardian, lapsed, or a draft past its 24 hours", async () => {
    const abandoned = draft();
    const toAbandon = token(abandoned);
    expect(s.repo.abandon(abandoned.legalBodyId, "tenant_request", "tenant")).toBe(true);
    const lapsed = draft();
    reserve(lapsed);
    expect(
      s.repo.lapse(lapsed.legalBodyId, { reason: "deadline_passed", blockTime: nowSec() }),
    ).toBe(true);
    const expired = draft();
    const toExpire = token(expired);
    const toLapse = token(lapsed);
    for (const t of [toAbandon, toLapse]) {
      const view = await readGrantNotice(deps(), t);
      expect(view.state).toBe("closed");
      expect(view.can).toEqual({ cancel: false, report: true });
    }
    expect((await readGrantNotice(deps(), toExpire)).state).toBe("waiting");
    // A day and a second after the draft's own createdAt: the database stamps it with the real
    // clock, cut to the second, at the insert, so the clock read in beforeEach can fall in the
    // second before it.
    nowMs = parseSqliteUtc(expired.createdAt) + DAY_MS + 1000;
    expect((await readGrantNotice(deps(), toExpire)).state).toBe("closed");
  });

  test("cancelled: by this link; another link of the same order reads it closed", async () => {
    const row = draft();
    const first = token(row);
    const second = token(row);
    await cancelGrantRequest(deps(), first);
    expect(await readGrantNotice(deps(), first)).toMatchObject({
      state: "cancelled",
      cancelledAt: nowSec(),
      can: { cancel: false, report: true },
      grant: { version: 1, digest: v1.digest },
    });
    expect(await readGrantNotice(deps(), second)).toMatchObject({
      state: "closed",
      cancelledAt: null,
    });
  });

  test("narrowed: the version the narrowing made, and when", async () => {
    const body = created();
    await signedChange(s.grantChanges, body, v1, v2, {
      signer: guardian,
      issuedAt: nowSec() - 20,
      changedAt: nowSec() - 10,
    });
    const at = nowSec() - 5;
    expect(await readGrantNotice(deps(), token(body, "narrowed", { version: 1, at }))).toEqual({
      kind: "narrowed",
      state: "narrowed",
      company: "Example Holdings LLC",
      grant: { number: 1, version: 2, digest: v2.digest, scheduleA: v2.scheduleA, revokedAt: null },
      askedAt: at,
      changedAt: nowSec() - 10,
      can: { cancel: false, report: true },
      cancelledAt: null,
      reportedAt: null,
      expiresAt: at + GRANT_NOTICE_LINK_SECONDS,
    });
  });

  test("revoked: the version revoked, and when", async () => {
    const body = created();
    await signedChange(s.grantChanges, body, v1, v2, {
      signer: guardian,
      issuedAt: nowSec() - 40,
      changedAt: nowSec() - 30,
    });
    await signedChange(s.grantChanges, body, v2, null, {
      signer: guardian,
      issuedAt: nowSec() - 20,
      changedAt: nowSec() - 10,
    });
    expect(await readGrantNotice(deps(), token(body, "revoked", { version: 2 }))).toMatchObject({
      kind: "revoked",
      state: "revoked",
      grant: { version: 2, digest: v2.digest, revokedAt: nowSec() - 10 },
      changedAt: nowSec() - 10,
      can: { cancel: false, report: true },
    });
    // The earlier notice of the narrowing still shows the version it made, revoked since.
    expect(await readGrantNotice(deps(), token(body, "narrowed", { version: 1 }))).toMatchObject({
      state: "narrowed",
      grant: { version: 2, revokedAt: nowSec() - 10 },
      changedAt: nowSec() - 30,
    });
  });
});

describe("cancel", () => {
  test.each([
    ["waiting", false],
    ["adopted", true],
  ])(
    "in %s: abandons the draft as the Guardian's abandon does, with the link's reason and the system as actor",
    async (_state, adopted) => {
      const row = draft();
      if (adopted) adoptFor(s, row, nowMs);
      const t = token(row);
      const before = s.repo.listEvents(row.legalBodyId).length;
      expect(await cancelGrantRequest(deps(), t)).toEqual({
        state: "cancelled",
        cancelledAt: nowSec(),
      });
      expect(s.repo.findById(row.legalBodyId)?.bindingState).toBe("abandoned");
      const events = s.repo.listEvents(row.legalBodyId);
      expect(events).toHaveLength(before + 1);
      expect(events.at(-1)).toMatchObject({
        kind: "abandoned",
        actor: "system",
        detail: { reason: GRANT_NOTICE_CANCEL_REASON },
      });
      expect(GRANT_NOTICE_CANCEL_REASON).toBe("guardian_notice_link");
      expect(links.findByToken(t)?.cancelledAt).toBe(nowSec());
      expect(opsLines("grant_request_cancelled_by_link")).toEqual([
        {
          opslog: "grant_request_cancelled_by_link",
          at: expect.any(String),
          level: "info",
          publicId: row.publicId,
        },
      ]);
    },
  );

  test("a second cancel answers the first, and writes nothing", async () => {
    const row = draft();
    const t = token(row);
    const first = await cancelGrantRequest(deps(), t);
    const events = s.repo.listEvents(row.legalBodyId).length;
    nowMs += 60_000;
    expect(await cancelGrantRequest(deps(), t)).toEqual(first);
    expect(s.repo.listEvents(row.legalBodyId)).toHaveLength(events);
    expect(opsLines("grant_request_cancelled_by_link")).toHaveLength(1);
  });

  test("two cancels at once: one abandon, one line, the same answer", async () => {
    const row = draft();
    const t = token(row);
    const [a, b] = await Promise.all([
      cancelGrantRequest(deps(), t),
      cancelGrantRequest(deps(), t),
    ]);
    expect(a).toEqual(b);
    expect(s.repo.listEvents(row.legalBodyId).filter((e) => e.kind === "abandoned")).toHaveLength(
      1,
    );
    expect(opsLines("grant_request_cancelled_by_link")).toHaveLength(1);
  });

  test("in creating, created and closed: notice_cannot_cancel with the state, and nothing written", async () => {
    const creating = draft();
    adoptFor(s, creating, nowMs);
    reserve(creating);
    const linked = created();
    const closed = draft();
    expect(s.repo.abandon(closed.legalBodyId, "tenant_request", "tenant")).toBe(true);
    for (const [row, state] of [
      [creating, "creating"],
      [linked, "created"],
      [closed, "closed"],
    ] as const) {
      const t = token(row);
      const before = {
        row: s.repo.findById(row.legalBodyId),
        events: s.repo.listEvents(row.legalBodyId),
      };
      expect(await refusalOf(() => cancelGrantRequest(deps(), t))).toEqual(cannotCancel(state));
      expect(s.repo.findById(row.legalBodyId)).toEqual(before.row);
      expect(s.repo.listEvents(row.legalBodyId)).toEqual(before.events);
      expect(links.findByToken(t)?.cancelledAt).toBeNull();
    }
    expect(opsLines("grant_request_cancelled_by_link")).toEqual([]);
  });

  test("a token of a change notice cannot cancel, whatever its order's state", async () => {
    const body = created();
    await signedChange(s.grantChanges, body, v1, v2, {
      signer: guardian,
      issuedAt: nowSec() - 20,
      changedAt: nowSec() - 10,
    });
    const narrowed = token(body, "narrowed");
    expect(await refusalOf(() => cancelGrantRequest(deps(), narrowed))).toEqual(
      cannotCancel("narrowed"),
    );
    // Even one minted for a draft: the kind decides, before the order is read.
    const row = draft();
    const revoked = token(row, "revoked");
    expect(await refusalOf(() => cancelGrantRequest(deps(), revoked))).toEqual(
      cannotCancel("revoked"),
    );
    expect(s.repo.findById(row.legalBodyId)?.bindingState).toBe("draft");
  });
});

describe("report", () => {
  test("once: the report's time, a note on the legal body's events, and one CRITICAL line with the kind and the state, no address", async () => {
    const row = draft();
    adoptFor(s, row, nowMs);
    const t = token(row);
    expect(reportGrantNotice(deps(), t)).toEqual({ reportedAt: nowSec() });
    expect(links.findByToken(t)?.reportedAt).toBe(nowSec());
    expect(s.repo.listEvents(row.legalBodyId).at(-1)).toMatchObject({
      kind: "note",
      actor: "system",
      txHash: null,
      detail: { act: "grant_notice_disputed" },
    });
    const disputed = opsLines("grant_notice_disputed");
    expect(disputed).toEqual([
      {
        opslog: "grant_notice_disputed",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        kind: "signature",
        code: "adopted",
        publicId: row.publicId,
      },
    ]);
    const written = lines.join("\n");
    expect(written).not.toContain(t);
    expect(written).not.toContain(grantNoticeTokenHash(t));
    expect(written.toLowerCase()).not.toContain(guardian.address.toLowerCase());
    expect(written).not.toContain(row.legalBodyId);
    expect(written).not.toMatch(/0x[0-9a-fA-F]{40}/);
    expect(written).not.toContain("@");
    // It changes nothing else: the draft stands as it was.
    expect(s.repo.findById(row.legalBodyId)?.bindingState).toBe("draft");
    expect((await readGrantNotice(deps(), t)).state).toBe("adopted");
  });

  test("a second report answers the first, with no second note and no second line", () => {
    const row = draft();
    const t = token(row);
    const first = reportGrantNotice(deps(), t);
    const events = s.repo.listEvents(row.legalBodyId).length;
    nowMs += 60_000;
    expect(reportGrantNotice(deps(), t)).toEqual(first);
    expect(s.repo.listEvents(row.legalBodyId)).toHaveLength(events);
    expect(opsLines("grant_notice_disputed")).toHaveLength(1);
  });

  test("in every state: the line's code is the state, and the read says it was reported", async () => {
    const waiting = draft();
    const cancelled = draft();
    const tCancelled = token(cancelled);
    await cancelGrantRequest(deps(), tCancelled);
    const creating = draft();
    reserve(creating);
    const linked = created();
    const closed = draft();
    expect(s.repo.abandon(closed.legalBodyId, "tenant_request", "tenant")).toBe(true);
    const changed = created();
    await signedChange(s.grantChanges, changed, v1, null, {
      signer: guardian,
      issuedAt: nowSec() - 20,
      changedAt: nowSec() - 10,
    });
    const cases: [string, string, string][] = [
      [token(waiting), "signature", "waiting"],
      [tCancelled, "signature", "cancelled"],
      [token(creating), "signature", "creating"],
      [token(linked), "signature", "created"],
      [token(closed), "signature", "closed"],
      [token(changed, "revoked"), "revoked", "revoked"],
    ];
    for (const [t] of cases) reportGrantNotice(deps(), t);
    expect(opsLines("grant_notice_disputed").map((l) => [l.kind, l.code])).toEqual(
      cases.map(([, kind, code]) => [kind, code]),
    );
    for (const [t] of cases)
      expect(await readGrantNotice(deps(), t)).toMatchObject({
        reportedAt: nowSec(),
        can: { report: false },
      });
  });
});

describe("one 404 for a token that names no working link", () => {
  test("unknown, malformed, and 30 days old or more: the same refusal at each door, nothing written", async () => {
    const row = draft();
    const live = token(row);
    const old = token(row, "signature", { at: nowSec() - 31 * 86_400 });
    const atTheEnd = token(row, "signature", { at: nowSec() - GRANT_NOTICE_LINK_SECONDS });
    const bad: unknown[] = [
      randomBytes(32).toString("base64url"),
      old,
      atTheEnd,
      "",
      "short",
      `${live}A`,
      live.slice(1),
      `${live.slice(0, 42)}+`,
      `${live.slice(0, 42)}=`,
      grantNoticeTokenHash(live),
      ` ${live.slice(1)}`,
      42,
      null,
      undefined,
      { token: live },
      [live],
    ];
    for (const value of bad) {
      expect(await refusalOf(() => readGrantNotice(deps(), value))).toEqual(NOT_FOUND);
      expect(await refusalOf(() => cancelGrantRequest(deps(), value))).toEqual(NOT_FOUND);
      expect(await refusalOf(() => reportGrantNotice(deps(), value))).toEqual(NOT_FOUND);
    }
    expect(s.repo.findById(row.legalBodyId)?.bindingState).toBe("draft");
    expect(links.findByToken(old)).toMatchObject({ cancelledAt: null, reportedAt: null });
    expect(lines).toEqual([]);
    // One second before its end, a link still works.
    const lastSecond = token(row, "signature", { at: nowSec() - GRANT_NOTICE_LINK_SECONDS + 1 });
    expect((await readGrantNotice(deps(), lastSecond)).state).toBe("waiting");
  });
});
