/**
 * RECOVERY KITS IN TESTS, over the founders' harness (`founderFakes.ts`): a kit is a hundred keys
 * made in memory and never printed, its approval is signed as the page signs it, and a founder
 * signs in through the real doors. What another part of the server does to a planned account (its
 * binding to a company, a send stored for it, its creation) is written here by plain SQL, so the
 * tables' own rules decide whether it is a state that can exist.
 */
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { type Address, type Hex, concat, hashTypedData, keccak256 } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { expect } from "vitest";
import type { AccountId } from "../../src/accounts/accountId";
import type { Caller } from "../../src/accounts/caller";
import { kitApprovalTypedData } from "../../src/founder/recoveryKit";
import type { FakeFounderOrg, FounderHarness } from "./founderFakes";
import { newKey } from "./founderFakes";

export const KIT_CHAIN = 5042002;

export interface TestKit {
  keys: PrivateKeyAccount[];
  addresses: Address[];
  hash: Hex;
}

export const kitOf = (keys: PrivateKeyAccount[]): TestKit => {
  const addresses = keys.map((k) => k.address);
  return { keys, addresses, hash: keccak256(concat(addresses)) };
};
const newKit = (): TestKit => kitOf(Array.from({ length: 100 }, newKey));

/** Kits made once for a whole file: the keys are what takes time, and every test has a database of
 *  its own. */
const made: TestKit[] = [];
export function kit(n: number): TestKit {
  for (let i = made.length; i <= n; i += 1) made.push(newKit());
  return made[n] as TestKit;
}

export interface TestFounder {
  key: PrivateKeyAccount;
  token: string;
  accountId: AccountId;
  caller: Caller;
}

/** What the page posts to keep `kit`, each part replaced by `over` when given. */
export async function approval(
  who: { key: PrivateKeyAccount; accountId: AccountId },
  kit: TestKit,
  issuedAt: number,
  over: { chainId?: number; accountId?: AccountId; hash?: Hex } = {},
) {
  const digest = hashTypedData(
    kitApprovalTypedData({
      chainId: over.chainId ?? KIT_CHAIN,
      accountId: over.accountId ?? who.accountId,
      addressesHash: over.hash ?? kit.hash,
      issuedAt,
    }),
  );
  return {
    addresses: kit.addresses as string[],
    signatures: await Promise.all(kit.keys.map((k) => k.sign({ hash: digest }))),
    issuedAt,
    signature: await who.key.sign({ hash: digest }),
  };
}

const asFounder = (body: { token: string; address: Address; accountId: AccountId }) => ({
  token: body.token,
  accountId: body.accountId,
  caller: { accountId: body.accountId, wallet: body.address },
});
export const bearer = (who: { token: string }) => ({ authorization: `Bearer ${who.token}` });

/** The whole line of a door that failed for a reason of its own, and nothing else in it. */
export const doorFailed = (
  door: string,
  more: Record<string, unknown> = { errorName: "Error" },
) => ({
  opslog: "founder_door_failed",
  at: expect.any(String),
  level: "error",
  door,
  ...more,
});
/** That of a write a trigger refused: critical, since it is refused at each try. */
export const ruleOfTables = (door: string) =>
  doorFailed(door, {
    errorName: "SqliteError",
    code: "SQLITE_CONSTRAINT_TRIGGER",
    severity: "CRITICAL",
  });

export function founderKits(h: FounderHarness) {
  const nowSec = () => Math.floor(h.clock.ms / 1000);

  /** A founder who signs in with a wallet of their own. */
  async function ownWallet(key = newKey()): Promise<TestFounder> {
    const { status, body } = await h.signIn(key);
    if (status !== 200) throw new Error(`no sign-in: ${JSON.stringify(body)}`);
    return { key, ...asFounder(body) };
  }
  /** A founder who signed up with Face ID: key 0 signs in, keys 1 to 4 are owner wallets. */
  async function faceId(): Promise<TestFounder & { org: FakeFounderOrg }> {
    const { reply, org } = await h.signUp();
    return { key: org.keys[0] as PrivateKeyAccount, org, ...asFounder(reply.body) };
  }
  const post = (who: { token: string }, path: string, body: unknown = {}) =>
    h.post(path, body, bearer(who));
  /** Keeps `kit` through its door, as the page does. */
  const keep = async (who: TestFounder, kit: TestKit) =>
    post(who, "/founder/kit", await approval(who, kit, nowSec()));
  const plan = (who: { token: string }) => post(who, "/founder/guardian-accounts/plan");

  /** One more wallet on the account's list, as an account's statement adds it. */
  const addWallet = (accountId: AccountId, wallet: Address) =>
    h.db
      .prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         VALUES (?, ?, 'statement', ?)`,
      )
      .run(accountId, wallet, h.clock.ms);
  /** Ends a wallet on its account's list, as an operator's screening does. */
  const endWallet = (accountId: AccountId, wallet: Address) =>
    h.stores.accounts.endWallet(accountId, wallet, "screening", h.clock.ms);

  return {
    nowSec,
    ownWallet,
    faceId,
    post,
    keep,
    plan,
    addWallet,
    endWallet,
    ...accountStates(h.db, () => h.clock.ms),
  };
}

/** The states other parts of the server bring a planned account to, by plain SQL. */
export function accountStates(db: Database.Database, now: () => number) {
  const run = (sql: string, ...values: unknown[]) => db.prepare(sql).run(...values).changes;

  /** A company of the account. */
  function company(accountId: string, status: "draft" | "ready" | "abandoned" = "draft"): string {
    const companyId = `co_${randomBytes(8).toString("hex")}`;
    run(
      `INSERT INTO companies (company_id, tenant_id, status, provider, environment, name_options,
         business_purpose, industry_label, purpose_kind)
       VALUES (?, ?, ?, 'doola', 'sandbox', '[]', 'p', 'i', 'legal_body')`,
      companyId,
      accountId,
      status,
    );
    return companyId;
  }
  const abandon = (companyId: string) =>
    run("UPDATE companies SET status = 'abandoned' WHERE company_id = ?", companyId);
  const bind = (id: string, companyId: string) =>
    run(
      "UPDATE guardian_accounts SET company_id = ?, bound_at = ? WHERE guardian_account_id = ?",
      companyId,
      now(),
      id,
    );
  /** Signed bytes stored for the row; the transaction's hash. */
  function send(id: string, nonce = 1): string {
    const hash = `0x${randomBytes(32).toString("hex")}`;
    run(
      `INSERT INTO guardian_account_sends (tx_hash, guardian_account_id, nonce, raw_tx, gas, signed_at)
       VALUES (?, ?, ?, '0x02', 400000, ?)`,
      hash,
      id,
      nonce,
      now(),
    );
    return hash;
  }
  const dead = (hash: string) =>
    run("UPDATE guardian_account_sends SET dead_at = ? WHERE tx_hash = ?", now(), hash);
  /** The chain shows the account. */
  const created = (id: string) =>
    run(
      `UPDATE guardian_accounts SET state = 'created', created_at = ?, created_block = 7
        WHERE guardian_account_id = ?`,
      now(),
      id,
    );
  /** Code was read at the account's address. */
  const codeSeen = (id: string) =>
    run("UPDATE guardian_accounts SET code_seen_at = ? WHERE guardian_account_id = ?", now(), id);
  const putAway = (id: string) =>
    run("UPDATE guardian_accounts SET out_of_use_at = ? WHERE guardian_account_id = ?", now(), id);
  /** Closes an account, as the joining of two accounts does. */
  const close = (accountId: string) =>
    run("UPDATE accounts SET closed_at = ? WHERE account_id = ?", now(), accountId);
  const rows = <T = Record<string, unknown>>(table: string): T[] =>
    db.prepare(`SELECT * FROM ${table}`).all() as T[];
  const account = (id: string) =>
    db.prepare("SELECT * FROM guardian_accounts WHERE guardian_account_id = ?").get(id) as Record<
      string,
      unknown
    >;

  return { company, abandon, bind, send, dead, created, codeSeen, putAway, close, rows, account };
}
