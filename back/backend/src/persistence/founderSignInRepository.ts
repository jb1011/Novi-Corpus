import type Database from "better-sqlite3";
import type { Address } from "viem";
import type { AccountId } from "../accounts/accountId";

/**
 * A FOUNDER'S FACE ID SIGN-INS and the challenges their passkeys are made for (`founder_sign_ins`
 * and `founder_challenges` in db.ts, whose triggers hold the rules whatever writes them).
 *
 * A row is `noted` before Turnkey is asked for the account, and holds the invitation it was opened
 * with until it is released; it is `ready` once the account exists on both sides. A credential id
 * is in one form here, base64url without padding, and never in a log line: the callers bring it to
 * that form. Times are unix milliseconds.
 */

/** Where the browser said the passkey is kept. As told: it only drives a warning. */
export const KEPT_ON = ["password_manager", "this_device"] as const;
export type KeptOn = (typeof KEPT_ON)[number];

export interface FounderSignIn {
  credentialId: string;
  state: "noted" | "ready";
  /** The challenge the passkey was made for. */
  challenge: string;
  /** The invitation it was opened with; null where none was asked for. */
  inviteHash: string | null;
  rpId: string;
  keptOn: KeptOn;
  notedAt: number;
  /** When it stopped holding its invitation; null while it holds it. */
  releasedAt: number | null;
  /** When a request to make its account last left us; null until one did. */
  creationSentAt: number | null;
  // The rest is null on a noted row, the login's check aside set on a ready one.
  accountId: AccountId | null;
  subOrganizationId: string | null;
  userId: string | null;
  walletId: string | null;
  /** The wallet's first key: the only one that signs in from the start. */
  signInWallet: Address | null;
  readyAt: number | null;
  loginCheckedAt: number | null;
  /** Whether the last check found the passkey to be the only way in. */
  loginClean: boolean | null;
}

/** What Turnkey's account adds to a row when it becomes ready. */
export interface ReadyFacts {
  accountId: AccountId;
  subOrganizationId: string;
  userId: string;
  walletId: string;
  signInWallet: Address;
  at: number;
}

export interface FounderSignInRepository {
  /** Keeps a challenge until it is taken, and drops the ones that expired. */
  issueChallenge(i: { challenge: string; boundTo: string; at: number; expiresAt: number }): void;
  /** Takes a challenge: true once, for what it was bound to, before it expires. */
  consumeChallenge(challenge: string, boundTo: string, at: number): boolean;
  /** Throws for a credential that has a row, and for an invitation another row holds. */
  note(i: {
    credentialId: string;
    challenge: string;
    inviteHash: string | null;
    rpId: string;
    keptOn: KeptOn;
    at: number;
  }): void;
  find(credentialId: string): FounderSignIn | undefined;
  /** The row that holds the invitation now, noted or ready. */
  holderOf(inviteHash: string): FounderSignIn | undefined;
  /** The ready row whose sign-in wallet this is, in any letter case. */
  findByWallet(wallet: string): FounderSignIn | undefined;
  findBySubOrganization(subOrganizationId: string): FounderSignIn | undefined;
  /** A noted row whose last creation left at `sentAt`, null for none, stops holding its invitation.
   *  False when another left since, and when it does not hold it. */
  release(credentialId: string, at: number, sentAt: number | null): boolean;
  /** A released row holds its invitation again. Throws when another row holds it. */
  takeBack(credentialId: string): boolean;
  /** Keeps when a request to make the account leaves. `before` is the last one as the caller read
   *  it, null for none. False when another left since, and for a row that is not noted or was
   *  released: its invitation may be another passkey's by now. */
  creationSent(credentialId: string, at: number, before: number | null): boolean;
  /** Deletes a noted row whose last creation left at `sentAt`, null for none. False when another
   *  left since, and for any other row. */
  forget(credentialId: string, sentAt: number | null): boolean;
  /** Noted to ready, once: false for a row that is not noted. The account was just found clean, so
   *  the login's check is kept with it. */
  markReady(credentialId: string, facts: ReadyFacts): boolean;
  /** Keeps the last look at a ready row's login. */
  recordLogin(subOrganizationId: string, check: { at: number; clean: boolean }): boolean;
  /** Every sign-in of `from` signs in to `to`. How many. Throws, by the table's own rule, unless
   *  `from` is closed and `to` is open. */
  moveAccount(from: AccountId, to: AccountId): number;
}

interface Row {
  credential_id: string;
  state: FounderSignIn["state"];
  challenge: string;
  invite_hash: string | null;
  rp_id: string;
  kept_on: KeptOn;
  noted_at: number;
  released_at: number | null;
  creation_sent_at: number | null;
  account_id: string | null;
  sub_organization_id: string | null;
  user_id: string | null;
  wallet_id: string | null;
  sign_in_wallet: string | null;
  ready_at: number | null;
  login_checked_at: number | null;
  login_clean: number | null;
}

const toSignIn = (r: Row): FounderSignIn => ({
  credentialId: r.credential_id,
  state: r.state,
  challenge: r.challenge,
  inviteHash: r.invite_hash,
  rpId: r.rp_id,
  keptOn: r.kept_on,
  notedAt: r.noted_at,
  releasedAt: r.released_at,
  creationSentAt: r.creation_sent_at,
  accountId: r.account_id as AccountId | null,
  subOrganizationId: r.sub_organization_id,
  userId: r.user_id,
  walletId: r.wallet_id,
  signInWallet: r.sign_in_wallet as Address | null,
  readyAt: r.ready_at,
  loginCheckedAt: r.login_checked_at,
  loginClean: r.login_clean === null ? null : r.login_clean === 1,
});

export class SqliteFounderSignInRepository implements FounderSignInRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      sweep: db.prepare("DELETE FROM founder_challenges WHERE expires_at <= ?"),
      issue: db.prepare(
        `INSERT INTO founder_challenges (challenge, bound_to, issued_at, expires_at)
         VALUES (@challenge, @boundTo, @at, @expiresAt)`,
      ),
      consume: db.prepare(
        "DELETE FROM founder_challenges WHERE challenge = ? AND bound_to = ? AND expires_at > ?",
      ),
      note: db.prepare(
        `INSERT INTO founder_sign_ins
           (credential_id, state, challenge, invite_hash, rp_id, kept_on, noted_at)
         VALUES (@credentialId, 'noted', @challenge, @inviteHash, @rpId, @keptOn, @at)`,
      ),
      find: db.prepare("SELECT * FROM founder_sign_ins WHERE credential_id = ?"),
      holder: db.prepare(
        "SELECT * FROM founder_sign_ins WHERE invite_hash = ? AND released_at IS NULL",
      ),
      // The second condition is the index's own, which it needs to be used.
      byWallet: db.prepare(
        `SELECT * FROM founder_sign_ins
          WHERE lower(sign_in_wallet) = ? AND sign_in_wallet IS NOT NULL`,
      ),
      bySubOrganization: db.prepare("SELECT * FROM founder_sign_ins WHERE sub_organization_id = ?"),
      release: db.prepare(
        `UPDATE founder_sign_ins SET released_at = ?
          WHERE credential_id = ? AND state = 'noted' AND released_at IS NULL
            AND creation_sent_at IS ?`,
      ),
      takeBack: db.prepare(
        `UPDATE founder_sign_ins SET released_at = NULL
          WHERE credential_id = ? AND state = 'noted' AND released_at IS NOT NULL`,
      ),
      creationSent: db.prepare(
        `UPDATE founder_sign_ins SET creation_sent_at = ?
          WHERE credential_id = ? AND state = 'noted' AND creation_sent_at IS ?
            AND released_at IS NULL`,
      ),
      forget: db.prepare(
        `DELETE FROM founder_sign_ins
          WHERE credential_id = ? AND state = 'noted' AND creation_sent_at IS ?`,
      ),
      ready: db.prepare(
        `UPDATE founder_sign_ins
            SET state = 'ready', account_id = @accountId, sub_organization_id = @subOrganizationId,
                user_id = @userId, wallet_id = @walletId, sign_in_wallet = @signInWallet,
                ready_at = @at, login_checked_at = @at, login_clean = 1
          WHERE credential_id = @credentialId AND state = 'noted'`,
      ),
      login: db.prepare(
        `UPDATE founder_sign_ins SET login_checked_at = ?, login_clean = ?
          WHERE sub_organization_id = ? AND state = 'ready'`,
      ),
      moveAccount: db.prepare(
        "UPDATE founder_sign_ins SET account_id = @to WHERE account_id = @from",
      ),
    };
  }

  issueChallenge(i: { challenge: string; boundTo: string; at: number; expiresAt: number }): void {
    this.stmts.sweep.run(i.at);
    this.stmts.issue.run(i);
  }

  consumeChallenge(challenge: string, boundTo: string, at: number): boolean {
    return this.stmts.consume.run(challenge, boundTo, at).changes === 1;
  }

  note(i: {
    credentialId: string;
    challenge: string;
    inviteHash: string | null;
    rpId: string;
    keptOn: KeptOn;
    at: number;
  }): void {
    this.stmts.note.run(i);
  }

  find(credentialId: string): FounderSignIn | undefined {
    return this.one(this.stmts.find.get(credentialId));
  }

  holderOf(inviteHash: string): FounderSignIn | undefined {
    return this.one(this.stmts.holder.get(inviteHash));
  }

  findByWallet(wallet: string): FounderSignIn | undefined {
    return this.one(this.stmts.byWallet.get(wallet.toLowerCase()));
  }

  findBySubOrganization(subOrganizationId: string): FounderSignIn | undefined {
    return this.one(this.stmts.bySubOrganization.get(subOrganizationId));
  }

  release(credentialId: string, at: number, sentAt: number | null): boolean {
    return this.stmts.release.run(at, credentialId, sentAt).changes === 1;
  }

  takeBack(credentialId: string): boolean {
    return this.stmts.takeBack.run(credentialId).changes === 1;
  }

  creationSent(credentialId: string, at: number, before: number | null): boolean {
    return this.stmts.creationSent.run(at, credentialId, before).changes === 1;
  }

  forget(credentialId: string, sentAt: number | null): boolean {
    return this.stmts.forget.run(credentialId, sentAt).changes === 1;
  }

  markReady(credentialId: string, facts: ReadyFacts): boolean {
    return this.stmts.ready.run({ credentialId, ...facts }).changes === 1;
  }

  recordLogin(subOrganizationId: string, check: { at: number; clean: boolean }): boolean {
    return this.stmts.login.run(check.at, check.clean ? 1 : 0, subOrganizationId).changes === 1;
  }

  moveAccount(from: AccountId, to: AccountId): number {
    return this.stmts.moveAccount.run({ from, to }).changes;
  }

  private one(row: unknown): FounderSignIn | undefined {
    return row === undefined ? undefined : toSignIn(row as Row);
  }
}
