import { createHash, randomInt } from "node:crypto";
import type Database from "better-sqlite3";
import type { AccountId } from "../accounts/accountId";

/**
 * THE INVITATIONS TO SIGN UP WITH FACE ID (`access_invites` in db.ts, whose triggers hold the rule
 * that one is used once): made by an operator (`access:invite`), used by the sign-in it opens.
 *
 * The code is shown once, on the operator's terminal, and only its SHA-256 is kept, so this table
 * alone opens nothing. Neither the code nor its hash is ever in a log line. Times are unix
 * milliseconds.
 */

/** Lower-case letters and digits, without the ones that are read for another (0, 1, i, l, o). */
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const CODE_LENGTH = 20;

export const newInviteCode = (): string =>
  Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(
    "",
  );

/** The only form of a code that is stored: its SHA-256, in lower-case hex. */
export const inviteCodeHash = (code: string): string =>
  createHash("sha256").update(code).digest("hex");

export interface AccessInvite {
  codeHash: string;
  /** The operator's reference, by the access list's label rule. */
  label: string;
  createdBy: string;
  createdOsUser: string;
  createdAt: number;
  /** When it was used and by which account, or both null. */
  usedAt: number | null;
  accountId: AccountId | null;
}

export interface AccessInviteRepository {
  /** Throws for a hash that has a row. */
  create(i: {
    codeHash: string;
    label: string;
    operator: string;
    osUser: string;
    at: number;
  }): void;
  find(codeHash: string): AccessInvite | undefined;
  /** True when this call used it; false when it was used before, or there is none. */
  use(codeHash: string, accountId: AccountId, at: number): boolean;
}

interface Row {
  code_hash: string;
  label: string;
  created_by: string;
  created_os_user: string;
  created_at: number;
  used_at: number | null;
  account_id: string | null;
}

export class SqliteAccessInviteRepository implements AccessInviteRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      create: db.prepare(
        `INSERT INTO access_invites (code_hash, label, created_by, created_os_user, created_at)
         VALUES (@codeHash, @label, @operator, @osUser, @at)`,
      ),
      find: db.prepare("SELECT * FROM access_invites WHERE code_hash = ?"),
      use: db.prepare(
        `UPDATE access_invites SET used_at = ?, account_id = ?
          WHERE code_hash = ? AND used_at IS NULL`,
      ),
    };
  }

  create(i: { codeHash: string; label: string; operator: string; osUser: string; at: number }) {
    this.stmts.create.run(i);
  }

  find(codeHash: string): AccessInvite | undefined {
    const r = this.stmts.find.get(codeHash) as Row | undefined;
    return r === undefined
      ? undefined
      : {
          codeHash: r.code_hash,
          label: r.label,
          createdBy: r.created_by,
          createdOsUser: r.created_os_user,
          createdAt: r.created_at,
          usedAt: r.used_at,
          accountId: r.account_id as AccountId | null,
        };
  }

  use(codeHash: string, accountId: AccountId, at: number): boolean {
    return this.stmts.use.run(at, accountId, codeHash).changes === 1;
  }
}
