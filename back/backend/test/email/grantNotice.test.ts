/**
 * The queue of the notice sent before a grant is served for the Guardian Wallet's signature
 * (`queueGrantSignatureNotice`, src/email/grantNotice.ts): one email to the Guardian's recorded
 * address, and one to the address it replaced while its seven days run, once per order and per
 * address version, both carrying the same link, whose token's hash only is stored. It never
 * throws: a skip and a failure are each one line.
 *
 * On a real in-memory database, a Charter order placed through the order door for the fixtures'
 * company with grant `A`, a fixed clock and the console sender. Every key is one of anvil's
 * published test accounts, every address an invention under example.test.
 */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  GRANT_NOTICE_PATH,
  type GrantNoticeDeps,
  type GrantSignatureNoticeRequest,
  grantNoticeDepsOf,
  grantNoticeUrl,
  queueGrantSignatureNotice,
} from "../../src/email/grantNotice";
import { type EmailOutbox, SqliteEmailOutbox } from "../../src/email/outbox";
import { ConsoleEmailSender } from "../../src/email/sender";
import {
  GRANT_SIGNATURE_NOTICE_SUBJECT,
  grantSignatureNoticeEmail,
} from "../../src/email/templates/grantSignatureNotice";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import { readDraftGrant } from "../../src/legalBody/orderGrant";
import { createOrder } from "../../src/legalBody/orders";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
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
import { legacyCaller } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, ANVIL_ACCOUNT_3, recordHuman } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  type LegalBodyStores,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

const guardian = ANVIL_ACCOUNT_2;
/** A Guardian with no recorded address. */
const silent = ANVIL_ACCOUNT_3;

const FIRST = "first@example.test";
const SECOND = "second@example.test";
const APP = "https://www.example.com";
const POSTAL = "1 Example Street, Suite 100, Dover, DE 19901, USA";
/** Unix seconds: the address's first recording; the notice is asked for later. */
const T = 1_800_000_000;
const BASE64URL_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** The link in a body, its token captured: after `#t=`, then the end of the line or the attribute. */
const LINK_IN_TEXT = new RegExp(
  `\\n${APP.replaceAll(".", "\\.")}/legal-body/notice#t=([A-Za-z0-9_-]+)\\n`,
);

let db: Database.Database;
let s: LegalBodyStores;
let outbox: SqliteEmailOutbox;
let emails: SqliteGuardianEmailRepository;
let links: SqliteGrantNoticeLinkRepository;
let printed: string[];
let filings = 0;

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
  recordHuman(s.store, guardian.address, "3001", Date.now());
  recordHuman(s.store, silent.address, "3002", Date.now());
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

/** The Schedule A the frozen text states, cut from it between its heading and the next. */
function scheduleAOf(termsDoc: string): string {
  const after = termsDoc.split("\n## Schedule A. Grants in force\n\n")[1];
  const scheduleA = after?.split("\n\n## Schedule B.")[0];
  if (scheduleA === undefined) throw new Error("the text holds no Schedule A");
  return scheduleA;
}

/** A Charter order of `owner`, placed through the order door with grant `A`, for a checked
 *  company of its own (the fixtures' company unless named), and what the doors hold of it: the
 *  row, the frozen text and the grant read back. */
function charterOrder(
  owner = guardian.address,
  companyName?: string,
): GrantSignatureNoticeRequest & { row: LegalBodyRecord } {
  const orderDeps = legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS });
  const companyId = customerCompany(s, owner, {
    filingNumber: `TEST-${String(++filings).padStart(4, "0")}`,
    wordingVersion: "2026-11-draft-3",
    ...(companyName === undefined ? {} : { companyName }),
  });
  const view = createOrder(orderDeps, legacyCaller(owner), {
    companyId,
    grant: structuredClone(A),
  });
  const row = s.repo.findById(view.id);
  if (row === undefined || row.oaManifestHash === null) throw new Error("no order");
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error("no agreement");
  const grant = readDraftGrant(orderDeps, row, verified);
  if (grant === null) throw new Error("no grant");
  printed = [];
  return { row, order: row, termsDoc: verified.termsDoc, grant };
}

describe("the link", () => {
  test("is the notice page with the token after the #", () => {
    expect(GRANT_NOTICE_PATH).toBe("/legal-body/notice");
    expect(grantNoticeUrl(APP, "tok")).toBe("https://www.example.com/legal-body/notice#t=tok");
  });
});

describe("grantNoticeDepsOf", () => {
  test("none without an email system; else the system's outbox, origin and postal address", () => {
    const stores = { emails, links, transaction: deps().transaction };
    expect(grantNoticeDepsOf(undefined, stores)).toBeUndefined();
    const sender = new ConsoleEmailSender();
    expect(
      grantNoticeDepsOf({ sender, outbox, publicAppUrl: APP, postalAddress: POSTAL }, stores),
    ).toEqual({ ...stores, outbox, publicAppUrl: APP, postalAddress: POSTAL });
  });
});

describe("queueGrantSignatureNotice", () => {
  test("one email to the recorded address, under the order's key, its words the template's on the frozen text", () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder();
    const publicId = order.row.publicId;

    const result = queueGrantSignatureNotice(deps(), order, T + 100);

    const rows = outboxRows();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      kind: "grant_signature_notice",
      subject_ref: publicId,
      idempotency_key: `grant_signature_notice:${publicId}:1`,
      to_address: FIRST,
      subject: GRANT_SIGNATURE_NOTICE_SUBJECT,
      status: "pending",
    });
    expect(result).toEqual({
      status: "queued",
      version: 1,
      written: true,
      email: outbox.findByKey(`grant_signature_notice:${publicId}:1`),
    });
    if (result.status !== "queued") throw new Error("not queued");
    expect(result.email.emailId).toBe(row?.email_id);

    // The words: the template's, on the company's name the agreement prints and the Schedule A
    // the frozen text states, whole, digest line included.
    const token = tokenIn(row?.text);
    const scheduleA = scheduleAOf(order.termsDoc);
    expect(scheduleA).toBe(order.grant.scheduleA);
    expect(scheduleA.startsWith(`Grant 1, version 1. Digest ${order.grant.digest}.`)).toBe(true);
    const words = grantSignatureNoticeEmail({
      legalName: "Example Holdings LLC",
      scheduleA,
      link: `${APP}/legal-body/notice#t=${token}`,
      postalAddress: POSTAL,
    });
    expect(row?.text).toBe(words.text);
    expect(row?.html).toBe(words.html);

    expect(ops()).toEqual([
      {
        opslog: "grant_notice_queued",
        at: expect.any(String),
        level: "info",
        publicId,
        version: 1,
        emailId: row?.email_id,
        previousEmailId: null,
      },
    ]);
  });

  test("the token: 43 characters of base64url, after #t= in both bodies; only its hash is stored, and no line holds it", () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder();
    queueGrantSignatureNotice(deps(), order, T + 100);

    const [row] = outboxRows();
    const token = tokenIn(row?.text);
    expect(token).toMatch(BASE64URL_TOKEN);
    expect(row?.html).toContain(`href="${APP}/legal-body/notice#t=${token}"`);
    expect(String(row?.idempotency_key)).not.toContain(token);

    expect(linkRows()).toEqual([
      {
        token_hash: sha256(token),
        legal_body_id: order.row.legalBodyId,
        kind: "signature",
        grant_number: 1,
        grant_version: 1,
        created_at: T + 100,
        expires_at: T + 100 + GRANT_NOTICE_LINK_SECONDS,
        cancelled_at: null,
        reported_at: null,
      },
    ]);
    expect(links.findByToken(token)?.legalBodyId).toBe(order.row.legalBodyId);
    for (const line of printed) {
      expect(line).not.toContain(token);
      expect(line).not.toContain(FIRST);
    }
  });

  test("once per order and address version: asked again, nothing is written and no link is minted, before and after the send", async () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder();
    const first = queueGrantSignatureNotice(deps(), order, T + 100);
    if (first.status !== "queued") throw new Error("not queued");
    printed = [];

    const again = queueGrantSignatureNotice(deps(), order, T + 105);
    expect(again).toEqual({ ...first, written: false });
    expect(outboxRows()).toHaveLength(1);
    expect(linkRows()).toHaveLength(1);
    expect(printed).toEqual([]);

    // Once the job has sent it, a repeat answers the row as it stands: sent, at its second.
    await outbox.deliverDue(new ConsoleEmailSender(), (T + 500) * 1000);
    printed = [];
    const afterSend = queueGrantSignatureNotice(deps(), order, T + 600);
    expect(afterSend).toMatchObject({
      status: "queued",
      version: 1,
      written: false,
      email: { emailId: first.email.emailId, status: "sent", sentAt: (T + 500) * 1000 },
    });
    expect(outboxRows()).toHaveLength(1);
    expect(linkRows()).toHaveLength(1);
    expect(printed).toEqual([]);
  });

  test("a changed address queues a second notice under the next version; inside the seven days two rows, one link", () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder();
    const publicId = order.row.publicId;
    const first = queueGrantSignatureNotice(deps(), order, T + 100);
    if (first.status !== "queued") throw new Error("not queued");
    emails.record(guardian.address, SECOND, T + 200);
    printed = [];

    const second = queueGrantSignatureNotice(deps(), order, T + 300);

    const byKey = Object.fromEntries(outboxRows().map((r) => [r.idempotency_key, r]));
    expect(Object.keys(byKey)).toEqual([
      `grant_signature_notice:${publicId}:1`,
      `grant_signature_notice:${publicId}:2`,
      `grant_signature_notice:${publicId}:2:previous`,
    ]);
    const current = byKey[`grant_signature_notice:${publicId}:2`];
    const previous = byKey[`grant_signature_notice:${publicId}:2:previous`];
    expect(current).toMatchObject({ to_address: SECOND, subject_ref: publicId });
    expect(previous).toMatchObject({ to_address: FIRST, subject_ref: publicId });
    // The same notice to both addresses: one link, the same words.
    expect(previous?.text).toBe(current?.text);
    expect(previous?.html).toBe(current?.html);
    const token = tokenIn(current?.text);
    expect(token).not.toBe(tokenIn(byKey[`grant_signature_notice:${publicId}:1`]?.text));
    expect(linkRows()).toHaveLength(2);
    expect(links.findByToken(token)).toMatchObject({ kind: "signature", createdAt: T + 300 });

    expect(second).toMatchObject({
      status: "queued",
      version: 2,
      written: true,
      email: { emailId: current?.email_id, status: "pending" },
    });
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "grant_notice_queued",
        publicId,
        version: 2,
        emailId: current?.email_id,
        previousEmailId: previous?.email_id,
      }),
    ]);

    // Asked again for version 2: still three rows and two links.
    queueGrantSignatureNotice(deps(), order, T + 400);
    expect(outboxRows()).toHaveLength(3);
    expect(linkRows()).toHaveLength(2);
  });

  test("once the seven days are over, only the recorded address is told", () => {
    emails.record(guardian.address, FIRST, T);
    emails.record(guardian.address, SECOND, T + 10);
    const order = charterOrder();
    queueGrantSignatureNotice(deps(), order, T + 10 + GUARDIAN_EMAIL_PREVIOUS_SECONDS);
    expect(outboxRows()).toEqual([
      expect.objectContaining({
        idempotency_key: `grant_signature_notice:${order.row.publicId}:2`,
        to_address: SECOND,
      }),
    ]);
    expect(linkRows()).toHaveLength(1);
  });

  test("the HTML escapes the company's name the agreement prints; the text holds it as it is", () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder(guardian.address, "Smith & <Sons> LLC");
    queueGrantSignatureNotice(deps(), order, T + 100);
    const [row] = outboxRows();
    expect(row?.text).toContain("authority to act for Smith & <Sons> LLC.\n");
    expect(row?.html).toContain("authority to act for Smith &amp; &lt;Sons&gt; LLC.</p>");
    expect(row?.html).not.toContain("<Sons>");
  });

  test("no email system: skipped, with its line, and nothing written", () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder();
    expect(queueGrantSignatureNotice(undefined, order, T + 100)).toEqual({
      status: "skipped",
      reason: "no_email_system",
    });
    expect(ops()).toEqual([
      {
        opslog: "grant_notice_skipped",
        at: expect.any(String),
        level: "info",
        publicId: order.row.publicId,
        reason: "no_email_system",
      },
    ]);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
  });

  test("no recorded address: skipped, with its line, and nothing written", () => {
    const order = charterOrder(silent.address);
    expect(queueGrantSignatureNotice(deps(), order, T + 100)).toEqual({
      status: "skipped",
      reason: "no_address",
    });
    expect(ops()).toEqual([
      {
        opslog: "grant_notice_skipped",
        at: expect.any(String),
        level: "info",
        publicId: order.row.publicId,
        reason: "no_address",
      },
    ]);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
  });

  test("an outbox that throws: one error line naming the order, no throw, and no link left behind", () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder();
    const broken = {
      findByKey: () => undefined,
      find: () => undefined,
      enqueue: () => {
        throw new Error(`disk full while writing ${FIRST}`);
      },
    } as unknown as EmailOutbox;
    expect(queueGrantSignatureNotice(deps(broken), order, T + 100)).toEqual({ status: "failed" });
    expect(ops()).toEqual([
      {
        opslog: "grant_notice_enqueue_failed",
        at: expect.any(String),
        level: "error",
        publicId: order.row.publicId,
      },
    ]);
    for (const line of printed) expect(line).not.toContain(FIRST);
    expect(linkRows()).toEqual([]);
  });

  test("a failure after the first email is written takes it back with the link: both rows or none", () => {
    emails.record(guardian.address, FIRST, T);
    emails.record(guardian.address, SECOND, T + 10);
    const order = charterOrder();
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
    expect(queueGrantSignatureNotice(deps(failsSecond), order, T + 100)).toEqual({
      status: "failed",
    });
    expect(calls).toBe(2);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
    expect(ops()).toEqual([
      expect.objectContaining({ opslog: "grant_notice_enqueue_failed", level: "error" }),
    ]);

    // Asked again with a working outbox: the notice is written whole.
    printed = [];
    expect(queueGrantSignatureNotice(deps(), order, T + 200)).toMatchObject({
      status: "queued",
      version: 2,
      written: true,
    });
    expect(outboxRows()).toHaveLength(2);
    expect(linkRows()).toHaveLength(1);
  });

  test("an outbox whose read throws, or an agreement that prints no name: one error line, no throw", () => {
    emails.record(guardian.address, FIRST, T);
    const order = charterOrder();
    const unreadable = {
      findByKey: () => {
        throw new Error("database is locked");
      },
    } as unknown as EmailOutbox;
    expect(queueGrantSignatureNotice(deps(unreadable), order, T + 100)).toEqual({
      status: "failed",
    });
    expect(queueGrantSignatureNotice(deps(), { ...order, termsDoc: "no title" }, T + 100)).toEqual({
      status: "failed",
    });
    expect(ops().map((line) => line.opslog)).toEqual([
      "grant_notice_enqueue_failed",
      "grant_notice_enqueue_failed",
    ]);
    expect(outboxRows()).toEqual([]);
    expect(linkRows()).toEqual([]);
  });
});
