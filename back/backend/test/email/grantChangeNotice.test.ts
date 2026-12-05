/**
 * The queue of the notice sent when the Guardian narrows or revokes a grant
 * (`queueGrantChangeNotice`, src/email/grantChangeNotice.ts): one email to the Guardian's recorded
 * address, and one to the address it replaced while its seven days run, once per change, both
 * carrying the same link (of the change's kind, minted with the version the change was made from),
 * whose token's hash only is stored. It never throws: a skip and a failure are each one line.
 *
 * On a real in-memory database, a legal body created on the Charter with grant `A` for the
 * fixtures' company, a fixed clock and the console sender. Every key is one of anvil's published
 * test accounts, every address an invention under example.test.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type GrantChangeNoticeRequest,
  queueGrantChangeNotice,
} from "../../src/email/grantChangeNotice";
import type { GrantNoticeDeps } from "../../src/email/grantNotice";
import { type EmailOutbox, SqliteEmailOutbox } from "../../src/email/outbox";
import {
  GRANT_NARROWED_NOTICE_SUBJECT,
  GRANT_REVOKED_NOTICE_SUBJECT,
  grantChangeNoticeEmail,
} from "../../src/email/templates/grantChangeNotice";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import { type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  GRANT_NOTICE_LINK_SECONDS,
  SqliteGrantNoticeLinkRepository,
} from "../../src/persistence/grantNoticeLinkRepository";
import {
  GUARDIAN_EMAIL_PREVIOUS_SECONDS,
  SqliteGuardianEmailRepository,
} from "../../src/persistence/guardianEmailRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { ANVIL_ACCOUNT_2, ANVIL_ACCOUNT_3 } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import { type LegalBodyStores, openLegalBodyStores } from "../helpers/legalBodyFixtures";
import { potBody } from "../helpers/potFixtures";

const guardian = ANVIL_ACCOUNT_2;
/** A Guardian with no recorded address. */
const silent = ANVIL_ACCOUNT_3;

const FIRST = "first@example.test";
const SECOND = "second@example.test";
const APP = "https://www.example.com";
const POSTAL = "1 Example Street, Suite 100, Dover, DE 19901, USA";
/** Unix seconds: the address's first recording; the change is written later. */
const T = 1_800_000_000;
/** The second the change was written. */
const CHANGED_AT = T + 100;
const BASE64URL_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** The link in a body, its token captured: after `#t=`, then the end of the line. */
const LINK_IN_TEXT = new RegExp(
  `\\n${APP.replaceAll(".", "\\.")}/legal-body/notice#t=([A-Za-z0-9_-]+)\\n`,
);

/** Grant A narrowed: only counterparties with an active legal body. */
const Y: GrantChoices = { ...A, counterparties: "active_legal_body" };
const v1 = buildGrant(A, { number: 1, version: 1 });
const v2 = buildGrant(Y, { number: 1, version: 2 });

let db: Database.Database;
let s: LegalBodyStores;
let outbox: SqliteEmailOutbox;
let emails: SqliteGuardianEmailRepository;
let links: SqliteGrantNoticeLinkRepository;
let printed: string[];

const deps = (o: EmailOutbox = outbox): GrantNoticeDeps => ({
  outbox: o,
  emails,
  links,
  publicAppUrl: APP,
  postalAddress: POSTAL,
  transaction: (fn) => db.transaction(fn).immediate(),
});

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  outbox = new SqliteEmailOutbox(db, { now: () => (T + 500) * 1000 });
  emails = new SqliteGuardianEmailRepository(db);
  links = new SqliteGrantNoticeLinkRepository(db);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const outboxRows = () =>
  db.prepare("SELECT * FROM email_outbox ORDER BY idempotency_key").all() as Record<
    string,
    unknown
  >[];
const linkRows = () =>
  db.prepare("SELECT * FROM grant_notice_links ORDER BY created_at, token_hash").all() as Record<
    string,
    unknown
  >[];
const ops = () => printed.map((l) => JSON.parse(l) as Record<string, unknown>);
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** The token a body's link carries. */
function tokenIn(text: unknown): string {
  const m = LINK_IN_TEXT.exec(String(text));
  if (m?.[1] === undefined) throw new Error("no link in the body");
  return m[1];
}

/** A legal body of `owner`, created on the Charter with grant `A`, linked, and its frozen text. */
function createdBody(owner = guardian.address): { row: LegalBodyRecord; termsDoc: string } {
  const row = potBody(s, { tenant: owner, grant: structuredClone(A), nowMs: T * 1000 });
  if (row.oaManifestHash === null) throw new Error("no agreement");
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error("no agreement");
  printed = [];
  return { row, termsDoc: verified.termsDoc };
}

/** The notice of the revocation of version 1 of the body's grant, written at CHANGED_AT. */
function revocation(
  body: { row: LegalBodyRecord; termsDoc: string },
  potNoted = false,
): GrantChangeNoticeRequest {
  return {
    order: body.row,
    termsDoc: body.termsDoc,
    change: {
      kind: "revoked",
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      changedAt: CHANGED_AT,
    },
    potNoted: () => potNoted,
  };
}

/** The notice of the narrowing of version 1 of the body's grant into `v2`, written at CHANGED_AT. */
function narrowing(
  body: { row: LegalBodyRecord; termsDoc: string },
  potNoted = false,
): GrantChangeNoticeRequest {
  return {
    order: body.row,
    termsDoc: body.termsDoc,
    change: { kind: "narrowed", grantNumber: 1, fromVersion: 1, changedAt: CHANGED_AT, grant: v2 },
    potNoted: () => potNoted,
  };
}

describe("queueGrantChangeNotice", () => {
  test("a revocation: one email to the recorded address under the change's key, the template's words, a link of kind revoked for the version revoked", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const publicId = body.row.publicId;

    const result = queueGrantChangeNotice(deps(), revocation(body));

    const rows = outboxRows();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      kind: "grant_change_notice",
      subject_ref: publicId,
      idempotency_key: `grant_change_notice:${publicId}:1:1`,
      to_address: FIRST,
      subject: GRANT_REVOKED_NOTICE_SUBJECT,
      status: "pending",
    });
    expect(result).toEqual({
      status: "queued",
      written: true,
      email: outbox.findByKey(`grant_change_notice:${publicId}:1:1`),
    });

    const token = tokenIn(row?.text);
    const words = grantChangeNoticeEmail({
      kind: "revoked",
      legalName: "Example Holdings LLC",
      changedAt: CHANGED_AT,
      grantNumber: 1,
      fromVersion: 1,
      fromDigest: v1.digest,
      potPage: null,
      link: `${APP}/legal-body/notice#t=${token}`,
      postalAddress: POSTAL,
    });
    expect(row?.text).toBe(words.text);
    expect(row?.html).toBe(words.html);
    expect(String(row?.text)).not.toContain("A company pot was noted");

    expect(linkRows()).toEqual([
      {
        token_hash: sha256(token),
        legal_body_id: body.row.legalBodyId,
        kind: "revoked",
        grant_number: 1,
        grant_version: 1,
        created_at: CHANGED_AT,
        expires_at: CHANGED_AT + GRANT_NOTICE_LINK_SECONDS,
        cancelled_at: null,
        reported_at: null,
      },
    ]);
    expect(ops()).toEqual([
      {
        opslog: "grant_change_notice_queued",
        at: expect.any(String),
        level: "info",
        publicId,
        kind: "revoked",
        grantNumber: 1,
        fromVersion: 1,
        emailId: row?.email_id,
        previousEmailId: null,
      },
    ]);
  });

  test("a narrowing: the new version's Schedule A, whole, and a link of kind narrowed minted with the version the change was made from", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const publicId = body.row.publicId;

    expect(queueGrantChangeNotice(deps(), narrowing(body))).toMatchObject({
      status: "queued",
      written: true,
    });

    const [row] = outboxRows();
    expect(row).toMatchObject({
      kind: "grant_change_notice",
      subject_ref: publicId,
      idempotency_key: `grant_change_notice:${publicId}:1:1`,
      to_address: FIRST,
      subject: GRANT_NARROWED_NOTICE_SUBJECT,
    });
    const token = tokenIn(row?.text);
    const words = grantChangeNoticeEmail({
      kind: "narrowed",
      legalName: "Example Holdings LLC",
      changedAt: CHANGED_AT,
      fromVersion: 1,
      toVersion: 2,
      scheduleA: v2.scheduleA,
      potPage: null,
      link: `${APP}/legal-body/notice#t=${token}`,
      postalAddress: POSTAL,
    });
    expect(row?.text).toBe(words.text);
    expect(row?.html).toBe(words.html);
    expect(String(row?.text)).toContain(`The grant now reads:\n${v2.scheduleA}\n\n`);
    expect(linkRows()).toEqual([
      expect.objectContaining({ kind: "narrowed", grant_number: 1, grant_version: 1 }),
    ]);
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "grant_change_notice_queued",
        kind: "narrowed",
        grantNumber: 1,
        fromVersion: 1,
      }),
    ]);
  });

  test.each([
    ["revoked", revocation],
    ["narrowed", narrowing],
  ] as const)(
    "a %s grant of a body whose pot was noted: the pot's paragraph, followed by the legal body's page",
    (kind, request) => {
      emails.record(guardian.address, FIRST, T);
      const body = createdBody();
      queueGrantChangeNotice(deps(), request(body, true));
      const [row] = outboxRows();
      const token = tokenIn(row?.text);
      const common = {
        legalName: "Example Holdings LLC",
        changedAt: CHANGED_AT,
        potPage: `${APP}/legal-body`,
        link: `${APP}/legal-body/notice#t=${token}`,
        postalAddress: POSTAL,
      };
      const words = grantChangeNoticeEmail(
        kind === "revoked"
          ? { ...common, kind, grantNumber: 1, fromVersion: 1, fromDigest: v1.digest }
          : { ...common, kind, fromVersion: 1, toVersion: 2, scheduleA: v2.scheduleA },
      );
      expect(row?.text).toBe(words.text);
      expect(row?.html).toBe(words.html);
      expect(String(row?.text)).toContain(
        "from the legal body's page:\nhttps://www.example.com/legal-body\n\n",
      );
    },
  );

  test("the token: 43 characters of base64url, after #t= in both bodies; only its hash is stored, and no line holds it or the address", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    queueGrantChangeNotice(deps(), revocation(body));

    const [row] = outboxRows();
    const token = tokenIn(row?.text);
    expect(token).toMatch(BASE64URL_TOKEN);
    expect(row?.html).toContain(`href="${APP}/legal-body/notice#t=${token}"`);
    expect(String(row?.idempotency_key)).not.toContain(token);
    expect(links.findByToken(token)).toMatchObject({
      legalBodyId: body.row.legalBodyId,
      kind: "revoked",
    });
    expect(printed).not.toHaveLength(0);
    for (const line of printed) {
      expect(line).not.toContain(token);
      expect(line).not.toContain(FIRST);
    }
  });

  test("inside the previous address's seven days: two emails, the same words, one link", () => {
    emails.record(guardian.address, FIRST, T);
    emails.record(guardian.address, SECOND, T + 50);
    const body = createdBody();
    const publicId = body.row.publicId;

    queueGrantChangeNotice(deps(), revocation(body));

    const byKey = Object.fromEntries(outboxRows().map((r) => [r.idempotency_key, r]));
    expect(Object.keys(byKey)).toEqual([
      `grant_change_notice:${publicId}:1:1`,
      `grant_change_notice:${publicId}:1:1:previous`,
    ]);
    const current = byKey[`grant_change_notice:${publicId}:1:1`];
    const previous = byKey[`grant_change_notice:${publicId}:1:1:previous`];
    expect(current).toMatchObject({ to_address: SECOND, subject_ref: publicId });
    expect(previous).toMatchObject({
      to_address: FIRST,
      subject_ref: publicId,
      kind: "grant_change_notice",
    });
    expect(previous?.text).toBe(current?.text);
    expect(previous?.html).toBe(current?.html);
    expect(linkRows()).toHaveLength(1);
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "grant_change_notice_queued",
        emailId: current?.email_id,
        previousEmailId: previous?.email_id,
      }),
    ]);
  });

  test("once the seven days are over at the change's second, only the recorded address is told", () => {
    emails.record(guardian.address, FIRST, T - GUARDIAN_EMAIL_PREVIOUS_SECONDS);
    emails.record(guardian.address, SECOND, CHANGED_AT - GUARDIAN_EMAIL_PREVIOUS_SECONDS);
    const body = createdBody();
    queueGrantChangeNotice(deps(), revocation(body));
    expect(outboxRows()).toEqual([
      expect.objectContaining({
        idempotency_key: `grant_change_notice:${body.row.publicId}:1:1`,
        to_address: SECOND,
      }),
    ]);
  });

  test("asked again for the same change: nothing more is written, no second link and no line", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const first = queueGrantChangeNotice(deps(), revocation(body));
    if (first.status !== "queued") throw new Error("not queued");
    printed = [];

    expect(queueGrantChangeNotice(deps(), revocation(body))).toEqual({ ...first, written: false });
    expect(outboxRows()).toHaveLength(1);
    expect(linkRows()).toHaveLength(1);
    expect(printed).toEqual([]);
  });

  test("the HTML escapes the company's name the agreement prints; the text holds it as it is", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const termsDoc = body.termsDoc.replace('"Example Holdings LLC"', '"Smith & <Sons> LLC"');
    queueGrantChangeNotice(deps(), revocation({ ...body, termsDoc }));
    const [row] = outboxRows();
    expect(row?.text).toContain("agent of Smith & <Sons> LLC was revoked");
    expect(row?.html).toContain("agent of Smith &amp; &lt;Sons&gt; LLC was revoked");
    expect(row?.html).not.toContain("<Sons>");
  });

  test("no email system: skipped, with its line, nothing written, and the pot's notes not read", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const potNoted = vi.fn(() => true);
    expect(queueGrantChangeNotice(undefined, { ...revocation(body), potNoted })).toEqual({
      status: "skipped",
      reason: "no_email_system",
    });
    expect(potNoted).not.toHaveBeenCalled();
    expect(ops()).toEqual([
      {
        opslog: "grant_change_notice_skipped",
        at: expect.any(String),
        level: "info",
        publicId: body.row.publicId,
        reason: "no_email_system",
      },
    ]);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
  });

  test("no recorded address: skipped, with its line, and nothing written", () => {
    const body = createdBody(silent.address);
    expect(queueGrantChangeNotice(deps(), narrowing(body))).toEqual({
      status: "skipped",
      reason: "no_address",
    });
    expect(ops()).toEqual([
      {
        opslog: "grant_change_notice_skipped",
        at: expect.any(String),
        level: "info",
        publicId: body.row.publicId,
        reason: "no_address",
      },
    ]);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
  });

  test("an outbox that throws: one error line naming the legal body, no throw, and no link left behind", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const broken = {
      findByKey: () => undefined,
      find: () => undefined,
      enqueue: () => {
        throw new Error(`disk full while writing ${FIRST}`);
      },
    } as unknown as EmailOutbox;
    expect(queueGrantChangeNotice(deps(broken), revocation(body))).toEqual({ status: "failed" });
    expect(ops()).toEqual([
      {
        opslog: "grant_change_notice_enqueue_failed",
        at: expect.any(String),
        level: "error",
        publicId: body.row.publicId,
      },
    ]);
    for (const line of printed) expect(line).not.toContain(FIRST);
    expect(linkRows()).toEqual([]);
  });

  test("a failure after the first email is written takes it back with the link: both rows or none", () => {
    emails.record(guardian.address, FIRST, T);
    emails.record(guardian.address, SECOND, T + 10);
    const body = createdBody();
    let calls = 0;
    const failsSecond = {
      findByKey: (key: string) => outbox.findByKey(key),
      find: (id: string) => outbox.find(id),
      enqueue: (e: Parameters<EmailOutbox["enqueue"]>[0]) => {
        calls += 1;
        if (calls === 2) throw new Error("disk full");
        return outbox.enqueue(e);
      },
    } as unknown as EmailOutbox;
    expect(queueGrantChangeNotice(deps(failsSecond), revocation(body))).toEqual({
      status: "failed",
    });
    expect(calls).toBe(2);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
    expect(ops()).toEqual([
      expect.objectContaining({ opslog: "grant_change_notice_enqueue_failed", level: "error" }),
    ]);
  });

  test("a read of the pot's notes that throws, or an agreement that prints no name: one error line, no throw, nothing written", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const potNoted = () => {
      throw new Error("database is locked");
    };
    expect(queueGrantChangeNotice(deps(), { ...revocation(body), potNoted })).toEqual({
      status: "failed",
    });
    expect(queueGrantChangeNotice(deps(), { ...narrowing(body), termsDoc: "no title" })).toEqual({
      status: "failed",
    });
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "grant_change_notice_enqueue_failed",
        publicId: body.row.publicId,
      }),
      expect.objectContaining({
        opslog: "grant_change_notice_enqueue_failed",
        publicId: body.row.publicId,
      }),
    ]);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
  });
});
