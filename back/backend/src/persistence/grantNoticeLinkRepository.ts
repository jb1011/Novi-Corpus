import { createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { LegalBodyInputError, isIntegerWithin, requireSeconds } from "./legalBodyInput";

/**
 * THE LINKS OF THE GUARDIAN'S NOTICES: one row per link an email to the Guardian carries. The
 * notice sent before a grant is served for the Guardian Wallet's signature carries a link of kind
 * `signature`; the email on a narrowing or a revocation, one of kind `narrowed` or `revoked`. The
 * link is `<PUBLIC_APP_URL>/legal-body/notice#t=<token>` (`src/email/grantNotice.ts`): the token
 * sits after the `#`, so it is never sent to a server inside an address, and the page posts it in
 * a body.
 *
 * The token is minted here, 32 random bytes in base64url (43 characters), and answered once, to
 * the caller that puts it in the email. The table keeps its SHA-256 only (`grantNoticeTokenHash`),
 * so this table alone lets no one act with a link (the outbox holds the email's body, and so the
 * token, while the email waits or after it failed), and a token is found again only by hashing the
 * one a page posts. The table, and the guards the database itself holds (the shapes, a
 * link's facts never change, its cancel and its report each set once), are `grant_notice_links` in
 * db.ts.
 *
 * Like the legal-body repositories, and by the same rules (`legalBodyInput.ts`), a value no row may
 * hold (an empty legal body id, a kind that is not a link's, a grant number or version that is not
 * a whole number from 1, a time that is not unix seconds) throws a `LegalBodyInputError` before
 * anything is written: a bug in the caller.
 */

/** How long a notice's link works, in seconds: 30 days from the notice. */
export const GRANT_NOTICE_LINK_SECONDS = 2_592_000;

/** The kinds of link: the notice before a grant is signed, and the emails on a change of a grant. */
export const GRANT_NOTICE_LINK_KINDS = ["signature", "narrowed", "revoked"] as const;
export type GrantNoticeLinkKind = (typeof GRANT_NOTICE_LINK_KINDS)[number];

/** A link, as stored. Times are unix seconds. */
export interface GrantNoticeLink {
  /** SHA-256 of the token, lower-case hex: never the token. */
  tokenHash: string;
  legalBodyId: string;
  kind: GrantNoticeLinkKind;
  grantNumber: number;
  /** The version asked for, or the version the change was made from. */
  grantVersion: number;
  createdAt: number;
  /** The first second the link no longer works: 30 days after `createdAt`. */
  expiresAt: number;
  /** When the link cancelled the request; a link of kind `signature` only. */
  cancelledAt: number | null;
  reportedAt: number | null;
}

/** The token's fingerprint, the only form of it the database holds: SHA-256 of the token as
 *  written (its 43 characters), in lower-case hex. */
export function grantNoticeTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface GrantNoticeLinkRepository {
  /**
   * Mints a link for a notice made at `at` (unix seconds): a new token, whose hash is stored with
   * the link's facts and an end 30 days later. Answers the token, which nothing else holds, and the
   * row as stored. The database refuses a legal body that does not exist.
   */
  mint(input: {
    legalBodyId: string;
    kind: GrantNoticeLinkKind;
    grantNumber: number;
    grantVersion: number;
    at: number;
  }): { token: string; link: GrantNoticeLink };
  /** The link a token names, whether it still works or not (its end is the reader's to compare);
   *  undefined for any other string, a hash included. */
  findByToken(token: string): GrantNoticeLink | undefined;
  /**
   * Writes that the link of `tokenHash` cancelled its request at `at` (unix seconds), once: true
   * when this call wrote it, false when the link was cancelled before (its first time stays) or no
   * link holds that hash. The table refuses a cancel on a change notice's link, which throws.
   */
  cancel(tokenHash: string, at: number): boolean;
  /** Writes that the link of `tokenHash` was used to tell Novi Corpus at `at` (unix seconds),
   *  once, on a link of any kind: true when this call wrote it, as `cancel`. */
  report(tokenHash: string, at: number): boolean;
}

interface Row {
  token_hash: string;
  legal_body_id: string;
  kind: GrantNoticeLinkKind;
  grant_number: number;
  grant_version: number;
  created_at: number;
  expires_at: number;
  cancelled_at: number | null;
  reported_at: number | null;
}

function toLink(r: Row): GrantNoticeLink {
  return {
    tokenHash: r.token_hash,
    legalBodyId: r.legal_body_id,
    kind: r.kind,
    grantNumber: r.grant_number,
    grantVersion: r.grant_version,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    cancelledAt: r.cancelled_at,
    reportedAt: r.reported_at,
  };
}

function requireWholeFromOne(field: string, value: unknown): number {
  if (!isIntegerWithin(value, 1, Number.MAX_SAFE_INTEGER))
    throw new LegalBodyInputError(`${field} must be a whole number of at least 1`);
  return value;
}

export class SqliteGrantNoticeLinkRepository implements GrantNoticeLinkRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      insert: db.prepare(
        `INSERT INTO grant_notice_links
           (token_hash, legal_body_id, kind, grant_number, grant_version, created_at, expires_at)
         VALUES (@token_hash, @legal_body_id, @kind, @grant_number, @grant_version, @created_at,
           @expires_at)`,
      ),
      find: db.prepare("SELECT * FROM grant_notice_links WHERE token_hash = ?"),
      // Guarded on the column still being empty, so a second call writes nothing and the first
      // time stays; the table's trigger refuses a second set all the same.
      cancel: db.prepare(
        "UPDATE grant_notice_links SET cancelled_at = ? WHERE token_hash = ? AND cancelled_at IS NULL",
      ),
      report: db.prepare(
        "UPDATE grant_notice_links SET reported_at = ? WHERE token_hash = ? AND reported_at IS NULL",
      ),
    };
  }

  mint(input: Parameters<GrantNoticeLinkRepository["mint"]>[0]): {
    token: string;
    link: GrantNoticeLink;
  } {
    if (typeof input.legalBodyId !== "string" || input.legalBodyId === "")
      throw new LegalBodyInputError("legalBodyId must be a legal body's id");
    if (!(GRANT_NOTICE_LINK_KINDS as readonly unknown[]).includes(input.kind))
      throw new LegalBodyInputError(`kind must be one of ${GRANT_NOTICE_LINK_KINDS.join(", ")}`);
    const grantNumber = requireWholeFromOne("grantNumber", input.grantNumber);
    const grantVersion = requireWholeFromOne("grantVersion", input.grantVersion);
    const at = requireSeconds("at", input.at);
    const token = randomBytes(32).toString("base64url");
    const row: Row = {
      token_hash: grantNoticeTokenHash(token),
      legal_body_id: input.legalBodyId,
      kind: input.kind,
      grant_number: grantNumber,
      grant_version: grantVersion,
      created_at: at,
      expires_at: at + GRANT_NOTICE_LINK_SECONDS,
      cancelled_at: null,
      reported_at: null,
    };
    this.stmts.insert.run({
      token_hash: row.token_hash,
      legal_body_id: row.legal_body_id,
      kind: row.kind,
      grant_number: row.grant_number,
      grant_version: row.grant_version,
      created_at: row.created_at,
      expires_at: row.expires_at,
    });
    return { token, link: toLink(row) };
  }

  findByToken(token: string): GrantNoticeLink | undefined {
    if (typeof token !== "string" || token === "") return undefined;
    const r = this.stmts.find.get(grantNoticeTokenHash(token)) as Row | undefined;
    return r ? toLink(r) : undefined;
  }

  cancel(tokenHash: string, at: number): boolean {
    return this.stmts.cancel.run(requireSeconds("at", at), tokenHash).changes === 1;
  }

  report(tokenHash: string, at: number): boolean {
    return this.stmts.report.run(requireSeconds("at", at), tokenHash).changes === 1;
  }
}
