/**
 * The queue of the notice to the Guardian of a change recorded on a legal body
 * (`queueLegalBodyChangeNotice`, src/email/legalBodyChangeNotice.ts): one email to the address
 * recorded for the order's tenant, and one to the address it replaced while its seven days run,
 * each saying why its address receives it, once per change (the key names the legal body, the
 * transaction and the log), with no link and no token. It never throws: a skip and a failure are
 * each one line, and a repeat writes nothing and no line. A failure names its class: the words (what
 * cannot be told truthfully), or the store (a fault of a read or a write of the database).
 *
 * On a real in-memory database, a legal body created on the Charter for the fixtures' company, a
 * fixed clock and the console sender. Every key is one of anvil's published test accounts, every
 * email address an invention under example.test.
 */
import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GrantNoticeDeps } from "../../src/email/grantNotice";
import {
  type LegalBodyChange,
  type LegalBodyChangeNoticeEvent,
  queueLegalBodyChangeNotice,
} from "../../src/email/legalBodyChangeNotice";
import { type EmailOutbox, SqliteEmailOutbox } from "../../src/email/outbox";
import { legalBodyChangeNoticeEmail } from "../../src/email/templates/legalBodyChangeNotice";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteGrantNoticeLinkRepository } from "../../src/persistence/grantNoticeLinkRepository";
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

const NEW_GUARDIAN: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const RECOVERY: Address = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const OTHER: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const RELAYER: Address = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc";
const ZERO: Address = "0x0000000000000000000000000000000000000000";

const FIRST = "first@example.test";
const SECOND = "second@example.test";
const APP = "https://www.example.com";
const POSTAL = "1 Example Street, Suite 100, Dover, DE 19901, USA";
const COMPANY = "Example Holdings LLC";

/** Unix seconds: the address's first recording; the change's block comes later. */
const T = 1_800_000_000;
/** The time of the block that recorded the change. */
const BLOCK_TIME = T + 100;
const TX: Hex = "0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060";
const NEW_HASH: Hex = "0x8f2a559490c8b4f6f2c5d2a1e7b3f4e5d6c7b8a9f0e1d2c3b4a5968778695a4b";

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
const linkRows = () => db.prepare("SELECT * FROM grant_notice_links").all();
const ops = () => printed.map((l) => JSON.parse(l) as Record<string, unknown>);

/** A legal body of `owner`, created on the Charter, linked, and its frozen text. */
function createdBody(owner = guardian.address): { row: LegalBodyRecord; termsDoc: string } {
  const row = potBody(s, { tenant: owner, grant: structuredClone(A), nowMs: T * 1000 });
  if (row.oaManifestHash === null) throw new Error("no agreement");
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  if (verified === undefined) throw new Error("no agreement");
  printed = [];
  return { row, termsDoc: verified.termsDoc };
}

/** The change `change`, recorded in TX at log `logIndex`, at BLOCK_TIME. */
const event = (
  body: { termsDoc: string },
  change: LegalBodyChange,
  logIndex = 4,
): LegalBodyChangeNoticeEvent => ({
  change,
  txHash: TX,
  logIndex,
  blockTime: BLOCK_TIME,
  termsDoc: body.termsDoc,
});

/** One change of each kind and form, and the subject it is sent under: a constant, with no
 *  company name. */
const CHANGES: { name: string; change: LegalBodyChange; subject: string }[] = [
  {
    name: "amendment_scheduled",
    change: {
      kind: "amendment_scheduled",
      newHash: NEW_HASH,
      recordedBy: RELAYER,
      executableAt: BLOCK_TIME + 172_800,
    },
    subject: "Guardian notice: an amendment is waiting on a legal body",
  },
  {
    name: "guardian_change_scheduled",
    change: {
      kind: "guardian_change_scheduled",
      currentGuardian: guardian.address,
      newGuardian: NEW_GUARDIAN,
      executableAt: BLOCK_TIME + 1_209_600,
    },
    subject: "Guardian notice: a change of Guardian Wallet is waiting on a legal body",
  },
  {
    name: "guardian_recovery_scheduled",
    change: {
      kind: "guardian_recovery_scheduled",
      currentGuardian: guardian.address,
      recoveryWallet: RECOVERY,
      executableAt: BLOCK_TIME + 2_592_000,
    },
    subject: "Guardian notice: a recovery of the Guardian Wallet is waiting on a legal body",
  },
  {
    name: "recovery_wallet_set (set)",
    change: { kind: "recovery_wallet_set", previousWallet: ZERO, wallet: RECOVERY },
    subject: "Guardian notice: the recovery wallet of a legal body was set",
  },
  {
    name: "recovery_wallet_set (set again)",
    change: { kind: "recovery_wallet_set", previousWallet: RECOVERY, wallet: RECOVERY },
    subject: "Guardian notice: the recovery wallet of a legal body was set again",
  },
  {
    name: "recovery_wallet_set (changed)",
    change: { kind: "recovery_wallet_set", previousWallet: RECOVERY, wallet: OTHER },
    subject: "Guardian notice: the recovery wallet of a legal body was changed",
  },
  {
    name: "recovery_wallet_set (removed)",
    change: { kind: "recovery_wallet_set", previousWallet: RECOVERY, wallet: ZERO },
    subject: "Guardian notice: the recovery wallet of a legal body was removed",
  },
  {
    name: "recovery_wallet_set (none to none)",
    change: { kind: "recovery_wallet_set", previousWallet: ZERO, wallet: ZERO },
    subject: "Guardian notice: a call left a legal body with no recovery wallet, as before",
  },
  {
    name: "relinked",
    change: { kind: "relinked", previousOwner: OTHER, newOwner: RELAYER },
    subject: "Guardian notice: a re-link of a legal body was recorded",
  },
  {
    name: "guardian_changed",
    change: {
      kind: "guardian_changed",
      previousGuardian: guardian.address,
      newGuardian: NEW_GUARDIAN,
      byRecovery: false,
    },
    subject: "Guardian notice: the Guardian Wallet of a legal body has changed",
  },
];

describe("queueLegalBodyChangeNotice", () => {
  test.each(CHANGES)(
    "$name: one email to the recorded address, under the change's key, with the template's words for the fixture row, and no link",
    ({ change, subject }) => {
      emails.record(guardian.address, FIRST, T);
      const body = createdBody();
      const { publicId, agentId } = body.row;
      if (agentId === null) throw new Error("the fixture row has no agent");

      expect(queueLegalBodyChangeNotice(deps(), body.row, event(body, change), "sandbox")).toEqual({
        queued: true,
      });

      const rows = outboxRows();
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({
        kind: "legal_body_change_notice",
        subject_ref: publicId,
        idempotency_key: `legal-body-change:${publicId}:${TX}:4`,
        to_address: FIRST,
        subject,
        status: "pending",
      });
      const words = legalBodyChangeNoticeEmail({
        change,
        legalName: COMPANY,
        agentId,
        recordedAt: BLOCK_TIME,
        txHash: TX,
        postalAddress: POSTAL,
      });
      expect(row?.subject).toBe(words.subject);
      expect(row?.text).toBe(words.text);
      expect(row?.html).toBe(words.html);
      expect(String(row?.subject)).not.toContain(COMPANY);
      expect(String(row?.text)).toContain(COMPANY);
      expect(String(row?.text)).toContain(
        "You receive this because this address is recorded as the Guardian's contact for this legal body.",
      );
      expect(String(row?.text)).toContain(`agent ${agentId}`);
      expect(String(row?.text)).toContain(`Transaction: ${TX}.`);
      expect(String(row?.text)).not.toContain(APP);
      expect(linkRows()).toEqual([]);
      expect(ops()).toEqual([
        {
          opslog: "legal_body_change_notice_queued",
          at: expect.any(String),
          level: "info",
          publicId,
          kind: change.kind,
          emailId: row?.email_id,
          previousEmailId: null,
        },
      ]);
    },
  );

  test("the same recovery wallet set again: one email, told as set again, with the recovery it may have cancelled, never as changed from it to itself", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const publicId = body.row.publicId;
    const again: LegalBodyChange = {
      kind: "recovery_wallet_set",
      previousWallet: RECOVERY.toUpperCase().replace("0X", "0x") as Address,
      wallet: RECOVERY,
    };

    expect(queueLegalBodyChangeNotice(deps(), body.row, event(body, again), "sandbox")).toEqual({
      queued: true,
    });

    const rows = outboxRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "legal_body_change_notice",
      subject_ref: publicId,
      idempotency_key: `legal-body-change:${publicId}:${TX}:4`,
      to_address: FIRST,
      subject: "Guardian notice: the recovery wallet of a legal body was set again",
      status: "pending",
    });
    expect(String(rows[0]?.text)).toContain(
      `(agent ${body.row.agentId}) was set again to ${RECOVERY}, the wallet it already was. A recovery wallet can do one thing:`,
    );
    expect(String(rows[0]?.text)).toContain("If a recovery was waiting, this cancelled it.");
    expect(String(rows[0]?.text)).not.toContain("changed from");
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "legal_body_change_notice_queued",
        kind: "recovery_wallet_set",
      }),
    ]);
  });

  test("inside the previous address's seven days: two emails, the same subject and body, each with its own sentences of why its address receives it; no link", () => {
    emails.record(guardian.address, FIRST, T);
    emails.record(guardian.address, SECOND, T + 50);
    const body = createdBody();
    const publicId = body.row.publicId;
    const change = CHANGES[1]?.change as LegalBodyChange;

    queueLegalBodyChangeNotice(deps(), body.row, event(body, change), "sandbox");

    const byKey = Object.fromEntries(outboxRows().map((r) => [r.idempotency_key, r]));
    const key = `legal-body-change:${publicId}:${TX}:4`;
    expect(Object.keys(byKey)).toEqual([key, `${key}:previous`]);
    const current = byKey[key];
    const previous = byKey[`${key}:previous`];
    expect(current).toMatchObject({ to_address: SECOND, subject_ref: publicId });
    expect(previous).toMatchObject({
      to_address: FIRST,
      subject_ref: publicId,
      kind: "legal_body_change_notice",
    });
    // Each copy carries the template's words for its own address.
    const wordsFor = (recipient: "current" | "previous") =>
      legalBodyChangeNoticeEmail({
        change,
        legalName: COMPANY,
        agentId: body.row.agentId as string,
        recordedAt: BLOCK_TIME,
        txHash: TX,
        postalAddress: POSTAL,
        recipient,
      });
    for (const [row, recipient] of [
      [current, "current"],
      [previous, "previous"],
    ] as const) {
      const words = wordsFor(recipient);
      expect(row?.subject, recipient).toBe(words.subject);
      expect(row?.text, recipient).toBe(words.text);
      expect(row?.html, recipient).toBe(words.html);
    }
    expect(previous?.subject).toBe(current?.subject);
    expect(String(current?.text)).toContain(
      "You receive this because this address is recorded as the Guardian's contact for this legal body.",
    );
    expect(String(previous?.text)).toContain(
      "You receive this because this address was the Guardian's contact for this legal body before it was changed. For seven days after a change of contact, notices also go to an earlier address.",
    );
    expect(String(previous?.text)).not.toContain("is recorded as the Guardian's contact");
    expect(linkRows()).toEqual([]);
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "legal_body_change_notice_queued",
        emailId: current?.email_id,
        previousEmailId: previous?.email_id,
      }),
    ]);
  });

  test("once the seven days are over at the block's second, only the recorded address is told", () => {
    emails.record(guardian.address, FIRST, T - GUARDIAN_EMAIL_PREVIOUS_SECONDS);
    emails.record(guardian.address, SECOND, BLOCK_TIME - GUARDIAN_EMAIL_PREVIOUS_SECONDS);
    const body = createdBody();
    queueLegalBodyChangeNotice(
      deps(),
      body.row,
      event(body, CHANGES[0]?.change as LegalBodyChange),
      "sandbox",
    );
    expect(outboxRows()).toEqual([
      expect.objectContaining({
        idempotency_key: `legal-body-change:${body.row.publicId}:${TX}:4`,
        to_address: SECOND,
      }),
    ]);
  });

  test("after a completed change of Guardian Wallet, the notice still goes to the address recorded for the order's tenant", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const changed = CHANGES.find((c) => c.name === "guardian_changed")?.change as LegalBodyChange;
    queueLegalBodyChangeNotice(deps(), body.row, event(body, changed), "sandbox");
    // And so does every later change, though the Guardian Wallet is now another.
    queueLegalBodyChangeNotice(
      deps(),
      body.row,
      event(body, { kind: "recovery_wallet_set", previousWallet: ZERO, wallet: RECOVERY }, 9),
      "sandbox",
    );
    expect(outboxRows().map((r) => r.to_address)).toEqual([FIRST, FIRST]);
  });

  test("asked again for the same change: nothing more is written and no line; another log of the same transaction is its own notice", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const change = CHANGES[0]?.change as LegalBodyChange;
    expect(queueLegalBodyChangeNotice(deps(), body.row, event(body, change), "sandbox")).toEqual({
      queued: true,
    });
    const first = outboxRows();
    printed = [];

    expect(queueLegalBodyChangeNotice(deps(), body.row, event(body, change), "sandbox")).toEqual({
      queued: true,
    });
    expect(outboxRows()).toEqual(first);
    expect(printed).toEqual([]);

    // The same key under any letter case of the hash.
    const upper = { ...event(body, change), txHash: TX.toUpperCase().replace("0X", "0x") as Hex };
    expect(queueLegalBodyChangeNotice(deps(), body.row, upper, "sandbox")).toEqual({
      queued: true,
    });
    expect(outboxRows()).toEqual(first);
    expect(printed).toEqual([]);

    queueLegalBodyChangeNotice(deps(), body.row, event(body, change, 5), "sandbox");
    expect(outboxRows()).toHaveLength(2);
  });

  test("no recorded address: skipped, with its line, and nothing written", () => {
    const body = createdBody(silent.address);
    expect(
      queueLegalBodyChangeNotice(
        deps(),
        body.row,
        event(body, CHANGES[0]?.change as LegalBodyChange),
        "sandbox",
      ),
    ).toEqual({ queued: false, skipped: "no_address" });
    expect(ops()).toEqual([
      {
        opslog: "legal_body_change_notice_skipped",
        at: expect.any(String),
        level: "info",
        publicId: body.row.publicId,
        kind: "amendment_scheduled",
        reason: "no_address",
      },
    ]);
    expect(outboxRows()).toEqual([]);
  });

  test("no email system: skipped, with its line, and nothing written", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    expect(
      queueLegalBodyChangeNotice(
        undefined,
        body.row,
        event(body, CHANGES[2]?.change as LegalBodyChange),
        "sandbox",
      ),
    ).toEqual({ queued: false, skipped: "no_email_system" });
    expect(ops()).toEqual([
      {
        opslog: "legal_body_change_notice_skipped",
        at: expect.any(String),
        level: "info",
        publicId: body.row.publicId,
        kind: "guardian_recovery_scheduled",
        reason: "no_email_system",
      },
    ]);
    expect(outboxRows()).toEqual([]);
  });

  /** A fault of the database, with a text that must never reach a line. */
  const storeFault = () => {
    const err = new Error(`database is locked while writing ${FIRST}`);
    err.name = "SqliteError";
    return err;
  };

  test.each<{ name: string; broken: () => GrantNoticeDeps }>([
    {
      name: "the repeat check (the outbox's read by key)",
      broken: () => {
        vi.spyOn(outbox, "findByKey").mockImplementation(() => {
          throw storeFault();
        });
        return deps();
      },
    },
    {
      name: "the read of the recorded address",
      broken: () => {
        vi.spyOn(emails, "recipientsAt").mockImplementation(() => {
          throw storeFault();
        });
        return deps();
      },
    },
    {
      name: "the write (the outbox throws)",
      broken: () =>
        deps({
          findByKey: () => undefined,
          find: () => undefined,
          enqueue: () => {
            throw storeFault();
          },
        } as unknown as EmailOutbox),
    },
    {
      name: "the write transaction itself (busy past its timeout)",
      broken: () => ({
        ...deps(),
        transaction: () => {
          throw storeFault();
        },
      }),
    },
  ])(
    "a fault of the database in $name is a failure of the store: one error line naming the legal body and the class, never the error's text, nothing written, no throw",
    ({ broken }) => {
      emails.record(guardian.address, FIRST, T);
      const body = createdBody();
      const brokenDeps = broken();
      expect(
        queueLegalBodyChangeNotice(
          brokenDeps,
          body.row,
          event(body, CHANGES[0]?.change as LegalBodyChange),
          "sandbox",
        ),
      ).toEqual({ queued: false, failed: "store" });
      expect(ops()).toEqual([
        {
          opslog: "legal_body_change_notice_enqueue_failed",
          at: expect.any(String),
          level: "error",
          publicId: body.row.publicId,
          kind: "amendment_scheduled",
          failed: "store",
        },
      ]);
      expect(outboxRows()).toEqual([]);
      expect(printed.join("\n")).not.toContain(FIRST);
      expect(printed.join("\n")).not.toContain("locked");
    },
  );

  test("a failure after the first email is written takes it back, both rows or none, and is a failure of the store", () => {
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
    expect(
      queueLegalBodyChangeNotice(
        deps(failsSecond),
        body.row,
        event(body, CHANGES[0]?.change as LegalBodyChange),
        "sandbox",
      ),
    ).toEqual({ queued: false, failed: "store" });
    expect(calls).toBe(2);
    expect(outboxRows()).toEqual([]);
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "legal_body_change_notice_enqueue_failed",
        level: "error",
        failed: "store",
      }),
    ]);
  });

  test("what cannot be told truthfully is a failure of the words, with one CRITICAL line, never a guess: no company name, no agent, a bad hash, a bad address, a bad log index", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const amendment = CHANGES[0]?.change as LegalBodyChange;
    const cases: [LegalBodyRecord, LegalBodyChangeNoticeEvent][] = [
      [body.row, { ...event(body, amendment), termsDoc: "no title" }],
      [{ ...body.row, agentId: null }, event(body, amendment)],
      [body.row, { ...event(body, amendment), txHash: "0x1234" as Hex }],
      [
        body.row,
        event(body, {
          kind: "guardian_changed",
          previousGuardian: guardian.address,
          newGuardian: "0x1234" as Address,
          byRecovery: false,
        }),
      ],
      [body.row, { ...event(body, amendment), logIndex: -1 }],
    ];
    for (const environment of ["sandbox", "production"] as const)
      for (const [row, e] of cases)
        expect(queueLegalBodyChangeNotice(deps(), row, e, environment)).toEqual({
          queued: false,
          failed: "words",
        });
    expect(ops()).toHaveLength(2 * cases.length);
    for (const line of ops())
      expect(line).toMatchObject({
        opslog: "legal_body_change_notice_enqueue_failed",
        level: "error",
        severity: "CRITICAL",
        publicId: body.row.publicId,
        failed: "words",
      });
    expect(outboxRows()).toEqual([]);
  });

  test("a recovery wallet set from none to none is told as any other change, on every deployment: one email in its own words, its queued line; with no email system, the skip of any other change", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const noneToNone: LegalBodyChange = {
      kind: "recovery_wallet_set",
      previousWallet: ZERO,
      wallet: ZERO,
    };
    for (const [i, environment] of (["sandbox", "production"] as const).entries()) {
      expect(
        queueLegalBodyChangeNotice(deps(), body.row, event(body, noneToNone, i), environment),
      ).toEqual({ queued: true });
      expect(
        queueLegalBodyChangeNotice(
          undefined,
          body.row,
          event(body, noneToNone, 7 + i),
          environment,
        ),
      ).toEqual({ queued: false, skipped: "no_email_system" });
    }
    const rows = outboxRows();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        kind: "legal_body_change_notice",
        to_address: FIRST,
        subject: "Guardian notice: a call left a legal body with no recovery wallet, as before",
        status: "pending",
      });
      expect(String(row.text)).toContain(
        `the Guardian Wallet approved a call to remove the recovery wallet of the legal body of ${COMPANY} (agent ${body.row.agentId}). The legal body had no recovery wallet before the call and none after it. The call voided the approvals for a change of Guardian Wallet or for a recovery wallet that were signed before it and not yet sent.`,
      );
    }
    expect(ops().map((l) => [l.opslog, l.level, l.severity, l.reason])).toEqual([
      ["legal_body_change_notice_queued", "info", undefined, undefined],
      ["legal_body_change_notice_skipped", "info", undefined, "no_email_system"],
      ["legal_body_change_notice_queued", "info", undefined, undefined],
      ["legal_body_change_notice_skipped", "error", "CRITICAL", "no_email_system"],
    ]);
    expect(ops().every((l) => l.kind === "recovery_wallet_set")).toBe(true);
  });

  test("on a production deployment, no recorded address and no email system are each a CRITICAL skip, with its reason; nothing written", () => {
    const silentBody = createdBody(silent.address);
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    const amendment = CHANGES[0]?.change as LegalBodyChange;
    expect(
      queueLegalBodyChangeNotice(
        deps(),
        silentBody.row,
        event(silentBody, amendment),
        "production",
      ),
    ).toEqual({ queued: false, skipped: "no_address" });
    expect(
      queueLegalBodyChangeNotice(undefined, body.row, event(body, amendment), "production"),
    ).toEqual({ queued: false, skipped: "no_email_system" });
    expect(ops()).toEqual([
      {
        opslog: "legal_body_change_notice_skipped",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        publicId: silentBody.row.publicId,
        kind: "amendment_scheduled",
        reason: "no_address",
      },
      {
        opslog: "legal_body_change_notice_skipped",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        publicId: body.row.publicId,
        kind: "amendment_scheduled",
        reason: "no_email_system",
      },
    ]);
    expect(outboxRows()).toEqual([]);
  });

  test("a failure of the store is no CRITICAL line of the queue's own, on production too: the reader's stop pages for it", () => {
    emails.record(guardian.address, FIRST, T);
    const body = createdBody();
    vi.spyOn(emails, "recipientsAt").mockImplementation(() => {
      throw new Error("database is locked");
    });
    expect(
      queueLegalBodyChangeNotice(
        deps(),
        body.row,
        event(body, CHANGES[0]?.change as LegalBodyChange),
        "production",
      ),
    ).toEqual({ queued: false, failed: "store" });
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "legal_body_change_notice_enqueue_failed",
        failed: "store",
      }),
    ]);
    expect(ops()[0]?.severity).toBeUndefined();
  });

  test("the lines hold no email address, no wallet address, no hash and no words of the email", () => {
    emails.record(guardian.address, FIRST, T);
    emails.record(guardian.address, SECOND, T + 50);
    const silentBody = createdBody(silent.address);
    const body = createdBody();
    const amendment = CHANGES[0]?.change as LegalBodyChange;
    CHANGES.forEach(({ change }, i) => {
      queueLegalBodyChangeNotice(deps(), body.row, event(body, change, i), "sandbox");
    });
    queueLegalBodyChangeNotice(undefined, body.row, event(body, amendment), "sandbox");
    queueLegalBodyChangeNotice(deps(), silentBody.row, event(silentBody, amendment), "sandbox");
    queueLegalBodyChangeNotice(
      deps(),
      body.row,
      {
        ...event(body, amendment, 99),
        termsDoc: "no title",
      },
      "sandbox",
    );
    expect(ops().map((l) => l.opslog)).toEqual([
      ...CHANGES.map(() => "legal_body_change_notice_queued"),
      "legal_body_change_notice_skipped",
      "legal_body_change_notice_skipped",
      "legal_body_change_notice_enqueue_failed",
    ]);
    for (const line of printed) {
      expect(line).not.toContain("@");
      expect(line).not.toMatch(/0x[0-9a-fA-F]{40}/);
      expect(line.toLowerCase()).not.toContain(TX.slice(2, 18));
      expect(line).not.toContain(COMPANY);
      expect(line.toLowerCase()).not.toContain(guardian.address.toLowerCase());
    }
  });
});
