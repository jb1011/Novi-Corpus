/**
 * The links of the Guardian's notices (`grant_notice_links`): one row per link an email to the
 * Guardian carries, holding the SHA-256 of its token and never the token, the legal body and the
 * grant the notice is about, its kind, and when it was made and stops working (30 days later).
 * The token is minted here, 32 random bytes in base64url, and answered once, to the caller that
 * puts it in the email.
 *
 * Over a real in-memory database. Every key is one of anvil's published test accounts.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { migrate, openDatabase } from "../../src/persistence/db";
import {
  GRANT_NOTICE_LINK_KINDS,
  GRANT_NOTICE_LINK_SECONDS,
  SqliteGrantNoticeLinkRepository,
  grantNoticeTokenHash,
} from "../../src/persistence/grantNoticeLinkRepository";
import { LegalBodyInputError } from "../../src/persistence/legalBodyInput";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { acct } from "../helpers/accounts";
import { ANVIL_ACCOUNT_2, CHAIN_ID, FACTORY } from "../helpers/customerCompanyFixtures";
import {
  type LegalBodyStores,
  customerCompany,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

const guardian = ANVIL_ACCOUNT_2.address;
/** Unix seconds: the notice's second. */
const T = 1_800_000_000;
const BASE64URL_TOKEN = /^[A-Za-z0-9_-]{43}$/;

let s: LegalBodyStores;
let links: SqliteGrantNoticeLinkRepository;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  links = new SqliteGrantNoticeLinkRepository(db);
});
afterEach(() => {
  s.db.close();
});

/** A draft legal body of the guardian: the links' foreign key needs a body, in any state. */
function body(): LegalBodyRecord {
  return s.repo.create({
    tenantId: acct(guardian),
    guardian: guardian,
    companyId: customerCompany(s, guardian),
    chainId: CHAIN_ID,
    factory: FACTORY,
    amendmentDelay: 172_800,
  });
}

const rows = () =>
  s.db.prepare("SELECT * FROM grant_notice_links ORDER BY created_at, token_hash").all() as Record<
    string,
    unknown
  >[];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("the constants", () => {
  test("a link works for 30 days, in seconds; three kinds of link", () => {
    expect(GRANT_NOTICE_LINK_SECONDS).toBe(2_592_000);
    expect(GRANT_NOTICE_LINK_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(GRANT_NOTICE_LINK_KINDS).toEqual(["signature", "narrowed", "revoked"]);
  });

  test("the token's hash is SHA-256 of the token as written, in lower-case hex", () => {
    expect(grantNoticeTokenHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("mint", () => {
  test("answers a token of 32 random bytes in base64url, and stores its hash only, with the link's facts", () => {
    const b = body();
    const { token, link } = links.mint({
      legalBodyId: b.legalBodyId,
      kind: "signature",
      grantNumber: 1,
      grantVersion: 1,
      at: T,
    });
    expect(token).toMatch(BASE64URL_TOKEN);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(link).toEqual({
      tokenHash: sha256(token),
      legalBodyId: b.legalBodyId,
      kind: "signature",
      grantNumber: 1,
      grantVersion: 1,
      createdAt: T,
      expiresAt: T + GRANT_NOTICE_LINK_SECONDS,
      cancelledAt: null,
      reportedAt: null,
    });
    expect(rows()).toEqual([
      {
        token_hash: sha256(token),
        legal_body_id: b.legalBodyId,
        kind: "signature",
        grant_number: 1,
        grant_version: 1,
        created_at: T,
        expires_at: T + GRANT_NOTICE_LINK_SECONDS,
        cancelled_at: null,
        reported_at: null,
      },
    ]);
    // No column holds the token.
    for (const value of Object.values(rows()[0] ?? {})) expect(String(value)).not.toContain(token);
  });

  test("each link has a token of its own", () => {
    const b = body();
    const made = new Set<string>();
    for (const kind of GRANT_NOTICE_LINK_KINDS)
      for (let i = 0; i < 3; i += 1)
        made.add(
          links.mint({ legalBodyId: b.legalBodyId, kind, grantNumber: 1, grantVersion: 1, at: T })
            .token,
        );
    expect(made.size).toBe(9);
    expect(rows()).toHaveLength(9);
  });

  test("findByToken reads the link by its token, and nothing by its hash or another string", () => {
    const b = body();
    const { token, link } = links.mint({
      legalBodyId: b.legalBodyId,
      kind: "narrowed",
      grantNumber: 1,
      grantVersion: 2,
      at: T,
    });
    expect(links.findByToken(token)).toEqual(link);
    expect(links.findByToken(link.tokenHash)).toBeUndefined();
    expect(links.findByToken(`${token}x`)).toBeUndefined();
    expect(links.findByToken("")).toBeUndefined();
    expect(links.findByToken(42 as unknown as string)).toBeUndefined();
  });

  test.each([
    ["an empty legal body id", { legalBodyId: "" }],
    ["a kind that is not a link's", { kind: "cancelled" }],
    ["a grant number of 0", { grantNumber: 0 }],
    ["a fractional grant version", { grantVersion: 1.5 }],
    ["a time in milliseconds", { at: T * 1000 }],
  ])("%s is refused before anything is written", (_what, over) => {
    const b = body();
    expect(() =>
      links.mint({
        legalBodyId: b.legalBodyId,
        kind: "signature",
        grantNumber: 1,
        grantVersion: 1,
        at: T,
        ...(over as object),
      } as Parameters<typeof links.mint>[0]),
    ).toThrow(LegalBodyInputError);
    expect(rows()).toEqual([]);
  });

  test("a legal body that does not exist is refused by the foreign key", () => {
    expect(() =>
      links.mint({
        legalBodyId: "lb_00000000-0000-4000-8000-000000000999",
        kind: "signature",
        grantNumber: 1,
        grantVersion: 1,
        at: T,
      }),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe("cancel and report", () => {
  const mintFor = (kind: "signature" | "narrowed" | "revoked" = "signature") =>
    links.mint({ legalBodyId: body().legalBodyId, kind, grantNumber: 1, grantVersion: 1, at: T });

  test("a cancel is written once: the first answers true and sets the second, a second answers false and leaves the first", () => {
    const { token, link } = mintFor();
    expect(links.cancel(link.tokenHash, T + 10)).toBe(true);
    expect(links.findByToken(token)).toEqual({ ...link, cancelledAt: T + 10 });
    expect(links.cancel(link.tokenHash, T + 11)).toBe(false);
    expect(links.findByToken(token)?.cancelledAt).toBe(T + 10);
  });

  test("a report is written once, beside a cancel or without one", () => {
    const { token, link } = mintFor();
    expect(links.report(link.tokenHash, T + 20)).toBe(true);
    expect(links.report(link.tokenHash, T + 21)).toBe(false);
    expect(links.cancel(link.tokenHash, T + 30)).toBe(true);
    expect(links.findByToken(token)).toEqual({ ...link, cancelledAt: T + 30, reportedAt: T + 20 });
  });

  test("a change notice's link is reported, and its cancel is refused by the table", () => {
    for (const kind of ["narrowed", "revoked"] as const) {
      const { token, link } = mintFor(kind);
      expect(() => links.cancel(link.tokenHash, T + 10)).toThrow(/CHECK constraint failed/);
      expect(links.report(link.tokenHash, T + 10)).toBe(true);
      expect(links.findByToken(token)).toEqual({ ...link, reportedAt: T + 10 });
    }
  });

  test("a hash no link holds writes nothing and answers false", () => {
    const { link } = mintFor();
    expect(links.cancel(sha256("no such token"), T + 10)).toBe(false);
    expect(links.report(sha256("no such token"), T + 10)).toBe(false);
    expect(rows()).toEqual([
      expect.objectContaining({
        token_hash: link.tokenHash,
        cancelled_at: null,
        reported_at: null,
      }),
    ]);
  });

  test.each([
    ["milliseconds", T * 1000],
    ["a fraction", T + 0.5],
    ["zero", 0],
  ])("a time in %s is refused before anything is written", (_what, at) => {
    const { link } = mintFor();
    expect(() => links.cancel(link.tokenHash, at)).toThrow(LegalBodyInputError);
    expect(() => links.report(link.tokenHash, at)).toThrow(LegalBodyInputError);
    expect(rows()).toEqual([expect.objectContaining({ cancelled_at: null, reported_at: null })]);
  });
});

describe("what the database itself refuses", () => {
  /** A row straight into the table, every column given. */
  const insert = (over: Record<string, unknown> = {}) =>
    s.db
      .prepare(
        `INSERT INTO grant_notice_links (token_hash, legal_body_id, kind, grant_number,
           grant_version, created_at, expires_at, cancelled_at, reported_at)
         VALUES (@token_hash, @legal_body_id, @kind, @grant_number, @grant_version, @created_at,
           @expires_at, @cancelled_at, @reported_at)`,
      )
      .run({
        token_hash: sha256("a token"),
        legal_body_id: body().legalBodyId,
        kind: "signature",
        grant_number: 1,
        grant_version: 1,
        created_at: T,
        expires_at: T + GRANT_NOTICE_LINK_SECONDS,
        cancelled_at: null,
        reported_at: null,
        ...over,
      });

  test("a row of the right shape is taken", () => {
    expect(() => insert()).not.toThrow();
  });

  test.each([
    ["a raw token in place of its hash", { token_hash: "A".repeat(43) }],
    ["a hash in upper case", { token_hash: sha256("a token").toUpperCase() }],
    ["a hash with 0x", { token_hash: `0x${sha256("a token").slice(2)}` }],
    ["a kind that is not a link's", { kind: "cancelled" }],
    ["a grant number of 0", { grant_number: 0 }],
    ["a grant version as text", { grant_version: "v1" }],
    ["a time in milliseconds", { created_at: T * 1000, expires_at: T * 1000 + 1 }],
    ["an end that is not after the start", { expires_at: T }],
    ["a cancel on a change notice's link", { kind: "revoked", cancelled_at: T + 1 }],
    ["a report time that is not seconds", { reported_at: 1.5 }],
  ])("%s", (_what, over) => {
    expect(() => insert(over)).toThrow(/CHECK constraint failed/);
    expect(rows()).toEqual([]);
  });

  test("a link keeps its facts; its cancel and its report are each set once", () => {
    insert();
    const hash = sha256("a token");
    const set = (sql: string) =>
      s.db.prepare(`UPDATE grant_notice_links SET ${sql} WHERE token_hash = ?`).run(hash);
    for (const change of [
      "kind = 'narrowed'",
      "grant_version = 2",
      `created_at = ${T + 1}`,
      `expires_at = ${T + GRANT_NOTICE_LINK_SECONDS + 1}`,
      `token_hash = '${sha256("another token")}'`,
    ])
      expect(() => set(change), change).toThrow(/grant_notice_links: a link keeps its facts/);
    expect(() => set(`cancelled_at = ${T + 10}`)).not.toThrow();
    expect(() => set(`reported_at = ${T + 20}`)).not.toThrow();
    expect(() => set(`cancelled_at = ${T + 11}`)).toThrow(/set once/);
    expect(() => set("cancelled_at = NULL")).toThrow(/set once/);
    expect(() => set(`reported_at = ${T + 21}`)).toThrow(/set once/);
    expect(rows()).toEqual([
      expect.objectContaining({ token_hash: hash, cancelled_at: T + 10, reported_at: T + 20 }),
    ]);
  });

  test("migrate run twice leaves the table, its trigger and its rows as they were", () => {
    const b = body();
    const { token } = links.mint({
      legalBodyId: b.legalBodyId,
      kind: "signature",
      grantNumber: 1,
      grantVersion: 1,
      at: T,
    });
    const schema = () =>
      s.db
        .prepare(
          "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'grant_notice_links' ORDER BY type, name",
        )
        .all();
    const before = { schema: schema(), rows: rows() };
    expect(before.schema.map((o) => (o as { name: string }).name)).toEqual([
      "grant_notice_links",
      "trg_grant_notice_links_set_once",
    ]);
    migrate(s.db);
    migrate(s.db);
    expect({ schema: schema(), rows: rows() }).toEqual(before);
    expect(links.findByToken(token)?.legalBodyId).toBe(b.legalBodyId);
  });
});
