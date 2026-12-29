import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import type { Address, Hex } from "viem";
import type { AccountId } from "../accounts/accountId";
import { CUSTOMER_PROVIDER } from "../legalBody/provider";

/**
 * THE GUARDIAN ACCOUNTS OF THE FOUNDERS' COMPANIES (`guardian_accounts` in db.ts, whose triggers
 * hold the rules whatever writes them). A row is planned first: its owner, its kit address and its
 * salt give the address the account will have. It is bound to a company once, and `created` once the
 * chain shows it. A row COUNTS while it is in use or `created`: its owner wallet, where that serves
 * one company, and its kit address are then taken. A planned row that goes out of use frees both, and
 * it may only while nothing sent for it can still land (`guardian_account_sends`, a send that is not
 * dead, called live here). One whose address was read to hold code is not put away with its company:
 * there is an account there, whatever it is.
 *
 * A row holds a kit address, its place in the kit and a salt: it goes into no log line and no
 * answer. A wallet is compared in lower case. Times are unix milliseconds.
 */

/** `sign_in_wallet`: the founder's own, which may own all their companies' accounts. `owner_wallet`:
 *  one kept for a Face ID founder, which serves one company. */
export type OwnerKind = "sign_in_wallet" | "owner_wallet";

export interface GuardianAccountRow {
  /** `ga_` and 32 hex digits. */
  guardianAccountId: string;
  accountId: AccountId;
  /** Null until it is bound. */
  companyId: string | null;
  chainId: number;
  address: Address;
  owner: Address;
  ownerKind: OwnerKind;
  kitId: string;
  kitIndex: number;
  kitAddress: Address;
  /** Decimal, below 2^128. */
  saltNonce: string;
  state: "planned" | "created";
  plannedAt: number;
  boundAt: number | null;
  createdAt: number | null;
  createdBlock: number | null;
  createTxHash: Hex | null;
  /** When code was first read at the address, as planned or not. */
  codeSeenAt: number | null;
  outOfUseAt: number | null;
  nextCheckAt: number;
  checks: number;
}

/** What a planned row is made of. */
export type NewGuardianAccount = Pick<
  GuardianAccountRow,
  | "accountId"
  | "companyId"
  | "chainId"
  | "address"
  | "owner"
  | "ownerKind"
  | "kitId"
  | "kitIndex"
  | "kitAddress"
  | "saltNonce"
  | "plannedAt"
>;

export interface GuardianAccountRepository {
  /** A planned row in use, bound from the start when it names a company. Throws, by the table's own
   *  rules, for a company of another account, a second row in use for one company or a second
   *  unbound one for one account, an owner that is not a wallet the account may give, an owner wallet
   *  or a kit address that is taken, and a kit that is not the account's current one. */
  plan(i: NewGuardianAccount): GuardianAccountRow;
  find(guardianAccountId: string): GuardianAccountRow | undefined;
  /** The row when it is one of the account's. */
  findOwned(accountId: AccountId, guardianAccountId: string): GuardianAccountRow | undefined;
  /** Every row of the account, newest first. */
  list(accountId: AccountId): GuardianAccountRow[];
  /** The account's row in use that no company has yet. */
  unbound(accountId: AccountId): GuardianAccountRow | undefined;
  /** The one row in use of the company. */
  inUseOf(companyId: string): GuardianAccountRow | undefined;
  /** Every row that names an address of the kit. */
  ofKit(kitId: string): GuardianAccountRow[];
  /** Whether something sent for the row can still land. */
  hasLiveSend(guardianAccountId: string): boolean;
  /** Whether a row that counts has this owner, one `releaseAbandoned` would put away left out. */
  ownerTaken(wallet: string): boolean;
  /** Puts away the account's planned rows whose company is abandoned, those with a live send and
   *  those with code at their address left as they are. How many. */
  releaseAbandoned(accountId: AccountId, at: number): number;
  /** Out of use, once: false for a row that already is. Throws for a planned row with a live send. */
  putOutOfUse(guardianAccountId: string, at: number): boolean;
  /** Gives the row to a company, once: false for one that is out of use or has a company, as every
   *  created one does. Throws, by the table's own rules, for a company of another account or one
   *  that has a row in use, and for an owner that is no longer one the account may give. */
  bind(guardianAccountId: string, companyId: string, at: number): boolean;
  /** Code was read at the account's address: kept once, the first time, for a planned row in use.
   *  False when nothing was written. */
  noteCode(guardianAccountId: string, at: number): boolean;
  /** The chain shows the account at `block`, made by `txHash` where that is ours: once, and only for
   *  a planned row in use. With `outOfUse` it goes out of use in the same write. */
  markCreated(
    guardianAccountId: string,
    p: { at: number; block: number; txHash: Hex | null; outOfUse: boolean },
  ): boolean;
  /** When the row is looked at next, and how many times it was held in a row. */
  schedule(guardianAccountId: string, p: { nextCheckAt: number; checks: number }): void;
  /** Up to `limit` planned rows in use of `chainId` that are due and have something to do, soonest
   *  first: something sent for them can still land, whatever their company; or their company is
   *  cleared (`companyCleared` in `founder/accountCreation.ts`); or it is abandoned, and the row is
   *  to be put away. The others keep their schedule. */
  listDue(chainId: number, nowMs: number, limit: number): GuardianAccountRow[];
}

interface Row {
  guardian_account_id: string;
  account_id: string;
  company_id: string | null;
  chain_id: number;
  address: string;
  owner: string;
  owner_kind: OwnerKind;
  kit_id: string;
  kit_index: number;
  kit_address: string;
  salt_nonce: string;
  state: GuardianAccountRow["state"];
  planned_at: number;
  bound_at: number | null;
  created_at: number | null;
  created_block: number | null;
  create_tx_hash: string | null;
  code_seen_at: number | null;
  out_of_use_at: number | null;
  next_check_at: number;
  checks: number;
}

const toRow = (r: Row): GuardianAccountRow => ({
  guardianAccountId: r.guardian_account_id,
  accountId: r.account_id as AccountId,
  companyId: r.company_id,
  chainId: r.chain_id,
  address: r.address as Address,
  owner: r.owner as Address,
  ownerKind: r.owner_kind,
  kitId: r.kit_id,
  kitIndex: r.kit_index,
  kitAddress: r.kit_address as Address,
  saltNonce: r.salt_nonce,
  state: r.state,
  plannedAt: r.planned_at,
  boundAt: r.bound_at,
  createdAt: r.created_at,
  createdBlock: r.created_block,
  createTxHash: r.create_tx_hash as Hex | null,
  codeSeenAt: r.code_seen_at,
  outOfUseAt: r.out_of_use_at,
  nextCheckAt: r.next_check_at,
  checks: r.checks,
});

/** The rows nothing holds any more: planned, in use, for an abandoned company, with no live send and
 *  no code ever read at their address. */
const ABANDONED = `state = 'planned' AND out_of_use_at IS NULL AND code_seen_at IS NULL
  AND EXISTS (SELECT 1 FROM companies c
               WHERE c.company_id = guardian_accounts.company_id AND c.status = 'abandoned')
  AND NOT EXISTS (SELECT 1 FROM guardian_account_sends s
                   WHERE s.guardian_account_id = guardian_accounts.guardian_account_id
                     AND s.dead_at IS NULL)`;

/** `companyCleared` (`founder/accountCreation.ts`) for the company `c`, or the company is abandoned.
 *  The latest check counts, as `companyCheckRepository.latest` reads it. */
const CLEARED_OR_ABANDONED = `(c.status = 'abandoned'
  OR CASE WHEN c.provider = '${CUSTOMER_PROVIDER}'
       THEN (${latestResult("c.company_id")}) IS 'passed'
       ELSE c.status = 'ready' AND (${latestResult("c.company_id")}) IS NOT 'revoked' END)`;

function latestResult(companyId: string): string {
  return `SELECT k.result FROM company_checks k WHERE k.company_id = ${companyId}
           ORDER BY k.check_id DESC LIMIT 1`;
}

export class SqliteGuardianAccountRepository implements GuardianAccountRepository {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      plan: db.prepare(
        `INSERT INTO guardian_accounts
           (guardian_account_id, account_id, company_id, chain_id, address, owner, owner_kind,
            kit_id, kit_index, kit_address, salt_nonce, state, planned_at, bound_at, next_check_at)
         VALUES (@id, @accountId, @companyId, @chainId, @address, @owner, @ownerKind,
            @kitId, @kitIndex, @kitAddress, @saltNonce, 'planned', @plannedAt, @boundAt, @plannedAt)
         RETURNING *`,
      ),
      find: db.prepare("SELECT * FROM guardian_accounts WHERE guardian_account_id = ?"),
      list: db.prepare(
        `SELECT * FROM guardian_accounts WHERE account_id = ?
          ORDER BY planned_at DESC, guardian_account_id`,
      ),
      unbound: db.prepare(
        `SELECT * FROM guardian_accounts
          WHERE account_id = ? AND company_id IS NULL AND out_of_use_at IS NULL`,
      ),
      inUseOf: db.prepare(
        "SELECT * FROM guardian_accounts WHERE company_id = ? AND out_of_use_at IS NULL",
      ),
      ofKit: db.prepare("SELECT * FROM guardian_accounts WHERE kit_id = ? ORDER BY kit_index"),
      liveSend: db.prepare(
        "SELECT 1 FROM guardian_account_sends WHERE guardian_account_id = ? AND dead_at IS NULL",
      ),
      ownerTaken: db.prepare(
        `SELECT 1 FROM guardian_accounts
          WHERE lower(owner) = ? AND (state = 'created' OR out_of_use_at IS NULL)
            AND NOT (${ABANDONED}) LIMIT 1`,
      ),
      releaseAbandoned: db.prepare(
        `UPDATE guardian_accounts SET out_of_use_at = ? WHERE account_id = ? AND ${ABANDONED}`,
      ),
      putOutOfUse: db.prepare(
        `UPDATE guardian_accounts SET out_of_use_at = ?
          WHERE guardian_account_id = ? AND out_of_use_at IS NULL`,
      ),
      bind: db.prepare(
        `UPDATE guardian_accounts SET company_id = @companyId, bound_at = @at
          WHERE guardian_account_id = @id AND company_id IS NULL AND out_of_use_at IS NULL`,
      ),
      noteCode: db.prepare(
        `UPDATE guardian_accounts SET code_seen_at = ?
          WHERE guardian_account_id = ? AND code_seen_at IS NULL
            AND state = 'planned' AND out_of_use_at IS NULL`,
      ),
      markCreated: db.prepare(
        `UPDATE guardian_accounts
            SET state = 'created', created_at = @at, created_block = @block,
                create_tx_hash = @txHash, out_of_use_at = @outOfUseAt
          WHERE guardian_account_id = @id AND state = 'planned' AND out_of_use_at IS NULL`,
      ),
      schedule: db.prepare(
        `UPDATE guardian_accounts SET next_check_at = @nextCheckAt, checks = @checks
          WHERE guardian_account_id = @id`,
      ),
      listDue: db.prepare(
        `SELECT g.* FROM guardian_accounts g JOIN companies c USING (company_id)
          WHERE g.state = 'planned' AND g.out_of_use_at IS NULL AND g.chain_id = @chainId
            AND g.next_check_at <= @nowMs
            AND (${CLEARED_OR_ABANDONED}
              OR EXISTS (SELECT 1 FROM guardian_account_sends s
                          WHERE s.guardian_account_id = g.guardian_account_id
                            AND s.dead_at IS NULL))
          ORDER BY g.next_check_at, g.guardian_account_id LIMIT @limit`,
      ),
    };
  }

  plan(i: NewGuardianAccount): GuardianAccountRow {
    const row = this.stmts.plan.get({
      ...i,
      id: `ga_${randomBytes(16).toString("hex")}`,
      boundAt: i.companyId === null ? null : i.plannedAt,
    });
    return toRow(row as Row);
  }

  find(guardianAccountId: string): GuardianAccountRow | undefined {
    return this.one(this.stmts.find.get(guardianAccountId));
  }

  findOwned(accountId: AccountId, guardianAccountId: string): GuardianAccountRow | undefined {
    const row = this.find(guardianAccountId);
    return row?.accountId === accountId ? row : undefined;
  }

  list(accountId: AccountId): GuardianAccountRow[] {
    return (this.stmts.list.all(accountId) as Row[]).map(toRow);
  }

  unbound(accountId: AccountId): GuardianAccountRow | undefined {
    return this.one(this.stmts.unbound.get(accountId));
  }

  inUseOf(companyId: string): GuardianAccountRow | undefined {
    return this.one(this.stmts.inUseOf.get(companyId));
  }

  ofKit(kitId: string): GuardianAccountRow[] {
    return (this.stmts.ofKit.all(kitId) as Row[]).map(toRow);
  }

  hasLiveSend(guardianAccountId: string): boolean {
    return this.stmts.liveSend.get(guardianAccountId) !== undefined;
  }

  ownerTaken(wallet: string): boolean {
    return this.stmts.ownerTaken.get(wallet.toLowerCase()) !== undefined;
  }

  releaseAbandoned(accountId: AccountId, at: number): number {
    return this.stmts.releaseAbandoned.run(at, accountId).changes;
  }

  putOutOfUse(guardianAccountId: string, at: number): boolean {
    return this.stmts.putOutOfUse.run(at, guardianAccountId).changes === 1;
  }

  bind(guardianAccountId: string, companyId: string, at: number): boolean {
    return this.stmts.bind.run({ id: guardianAccountId, companyId, at }).changes === 1;
  }

  noteCode(guardianAccountId: string, at: number): boolean {
    return this.stmts.noteCode.run(at, guardianAccountId).changes === 1;
  }

  markCreated(
    guardianAccountId: string,
    p: { at: number; block: number; txHash: Hex | null; outOfUse: boolean },
  ): boolean {
    const { at, block, txHash } = p;
    return (
      this.stmts.markCreated.run({
        id: guardianAccountId,
        at,
        block,
        txHash,
        outOfUseAt: p.outOfUse ? at : null,
      }).changes === 1
    );
  }

  schedule(guardianAccountId: string, p: { nextCheckAt: number; checks: number }): void {
    this.stmts.schedule.run({ id: guardianAccountId, ...p });
  }

  listDue(chainId: number, nowMs: number, limit: number): GuardianAccountRow[] {
    return (this.stmts.listDue.all({ chainId, nowMs, limit }) as Row[]).map(toRow);
  }

  private one(row: unknown): GuardianAccountRow | undefined {
    return row === undefined ? undefined : toRow(row as Row);
  }
}
