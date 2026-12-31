import type { ArcAdapter } from "../adapters/arc/arcAdapter";
import {
  type DirectCall,
  DirectCallOutOfGasError,
  DirectCallRevertedError,
  type PreparedDirectCall,
} from "../adapters/arc/directCall";
import type { GuardianAccountChainPort } from "../adapters/arc/guardianAccountChain";
import { nodeAlreadyHasBytes, nodeHoldsBytes } from "../adapters/arc/legalBodyChain";
import { withSenderLock } from "../adapters/arc/senderLock";
import {
  type GuardianAccountReading,
  accountAddresses,
  createAccountCall,
  differencesFromPlan,
  guardianAccountInitializer,
  predictGuardianAccount,
} from "../guardianAccount/safeAccount";
import type { LegalBodyOrderDeps } from "../legalBody/orders";
import { CUSTOMER_PROVIDER } from "../legalBody/provider";
import { opsLog } from "../observability/opsLog";
import { withKeyedLock } from "../payments/keyedMutex";
import type {
  GuardianAccountRepository,
  GuardianAccountRow,
} from "../persistence/guardianAccountRepository";
import type {
  GuardianAccountSend,
  GuardianAccountSendRepository,
} from "../persistence/guardianAccountSendRepository";
import { ensureScreened, tenantHoldOf } from "../screening/screen";
import { type Subject, subjectKey } from "../screening/subjects";
import type { ScreeningDeps } from "../screening/wiring";
import { nameOf } from "./turnkeyLimits";

/**
 * A COMPANY'S GUARDIAN ACCOUNT CREATED ON CHAIN. Our relay pays for the creation, once the company
 * is cleared and never before, and the row says `created` only when the chain is read to hold the
 * account exactly as it was planned.
 *
 * Anyone can send the creation of a planned account, and it gives the same account, so each pass
 * reads the chain first and asks who sent it afterwards. A receipt creates nothing here.
 *
 * What is signed is rebuilt from the row, simulated, then stored before it is sent: a process that
 * stops between any two steps leaves either nothing, or the bytes a later pass sends again. While
 * those can still land nothing else is signed for the account. They are given up only when the
 * chain, at one block, has passed their nonce and holds no account.
 *
 * No line here names an address, a kit's number or a salt.
 */

/** The gas limit of a creation, at most. */
export const ACCOUNT_CREATE_GAS_CEILING = 600_000n;
/** What a creation may cost at most, in the chain's 18-decimal USDC: 0.1 USDC. */
export const ACCOUNT_CREATE_MAX_FEE_WEI = 100_000_000_000_000_000n;
/** How many creations are signed for one account in 24 hours. */
export const ACCOUNT_SENDS_PER_ROW_PER_DAY = 3;
/** How long after its last broadcast a creation the chain does not show is sent again. One that
 *  never left does not wait: it is tried at each pass. */
export const ACCOUNT_REBROADCAST_AFTER_MS = 600_000;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The relay's part of the chain adapter. */
export type AccountRelay = Pick<
  ArcAdapter,
  | "platformAddress"
  | "estimateDirectCall"
  | "prepareDirectCall"
  | "signDirectCall"
  | "sendRawDirectCall"
  | "platformNonce"
  | "receiptOutcome"
>;

export interface AccountCreationDeps
  extends Pick<LegalBodyOrderDeps, "companies" | "checks" | "transaction"> {
  accounts: GuardianAccountRepository;
  sends: GuardianAccountSendRepository;
  chain: GuardianAccountChainPort;
  relay: AccountRelay;
  /** The chain whose rows are worked on. */
  chainId: number;
  /** Whether this process has verified the contracts an account is built from. */
  offered: () => boolean;
  /** GUARDIAN_ACCOUNT_MAX_CREATES_PER_DAY: how many creations are signed in 24 hours, in all. */
  maxCreatesPerDay: number;
  screening: ScreeningDeps;
}

export type SettleOutcome =
  | "created"
  | "sent"
  | "waiting"
  | "held"
  | "capped"
  | "not_as_planned"
  | "out_of_use";

/**
 * Whether a company's guardian account may be paid for. One we form: it is `ready`, which its
 * settled payment writes where we charge, and its latest check is no revocation. One its owner
 * declared: its latest check passed. An abandoned company never.
 */
export function companyCleared(
  deps: Pick<LegalBodyOrderDeps, "companies" | "checks">,
  companyId: string,
): boolean {
  const company = deps.companies.find(companyId);
  if (company === undefined || company.status === "abandoned") return false;
  const latest = deps.checks.latest(companyId)?.result;
  if (company.provider === CUSTOMER_PROVIDER) return latest === "passed";
  return company.status === "ready" && latest !== "revoked";
}

/**
 * One pass over one row, alone on it: reads the account, then does the one thing that is due and
 * says when to look again. The order is the rule:
 *  a. the contracts are not verified: nothing;
 *  b. the chain has code at the address: `created`, or one critical line when it is not the account
 *     as it was planned. That code was seen is kept either way;
 *  c. the company is abandoned: the row is put away as soon as nothing sent can land, unless code
 *     was ever seen at its address;
 *  d. a creation was signed and can still land: it is looked at every minute whatever became of the
 *     company or the founder, so that it is found dead, or its account found. The same bytes are
 *     sent again, at each pass until they leave and every ten minutes from then on, only while the
 *     company is cleared and its founder and owner are;
 *  e. nothing can land and the company is not cleared: nothing, and the schedule stays, so the tick
 *     after the payment takes it. The founder is held, or the owner wallet has no clear verdict: it
 *     is asked about;
 *  f. a creation is signed and sent.
 * A read that fails, or a node that says nothing of the creation, throws: the row's next pass is
 * its caller's to set.
 */
export async function settleGuardianAccount(
  deps: AccountCreationDeps,
  row: GuardianAccountRow,
  nowMs: number,
): Promise<SettleOutcome> {
  const id = row.guardianAccountId;
  return withKeyedLock(`guardian-account:${id}`, async () => {
    const current = deps.accounts.find(id);
    if (current === undefined) throw new Error("guardian_accounts: no such row");
    return new Pass(deps, current, nowMs).run();
  });
}

/** The due rows, soonest first, `limit` at most, each on its own: one that throws is one warning
 *  line and is looked at again in a minute, after the others. */
export async function settleDueAccounts(
  deps: AccountCreationDeps,
  nowMs: number,
  limit: number,
): Promise<void> {
  for (const row of deps.accounts.listDue(deps.chainId, nowMs, limit)) {
    const { guardianAccountId } = row;
    try {
      await settleGuardianAccount(deps, row, nowMs);
    } catch (err) {
      opsLog("legal_body_sweep_row_failed", {
        level: "warn",
        guardianAccountId,
        leg: "guardian_accounts",
        errorName: nameOf(err),
        rescheduled: movedForward(deps, guardianAccountId, nowMs),
      });
    }
  }
}

function movedForward(deps: AccountCreationDeps, id: string, nowMs: number): boolean {
  try {
    deps.accounts.schedule(id, { nextCheckAt: nowMs + MINUTE_MS, checks: 0 });
    return true;
  } catch {
    return false;
  }
}

/** When each line that is written once an hour at most was last written, within the hour, per table
 *  of sends: a process has one, and two test databases never share it. */
const lineAt = new WeakMap<GuardianAccountSendRepository, Map<string, number>>();

/** True once an hour for each `line`. One that speaks of an account names it. */
function onceAnHour(sends: GuardianAccountSendRepository, line: string, nowMs: number): boolean {
  const lines = lineAt.get(sends) ?? new Map<string, number>();
  lineAt.set(sends, lines);
  for (const [written, at] of lines) if (nowMs - at >= HOUR_MS) lines.delete(written);
  if (lines.has(line)) return false;
  lines.set(line, nowMs);
  return true;
}

/** Why a creation is not signed, as its critical line says it. The first two speak of one account;
 *  the others of the gas and the fee, which are the same for every account. */
type NotCreated = "other_address" | "reverted" | "out_of_gas" | "gas_too_high" | "fee_too_high";
const OF_ONE_ACCOUNT: ReadonlySet<NotCreated> = new Set(["other_address", "reverted"]);

/** One pass over `row`, under its lock. */
class Pass {
  private readonly id: string;

  constructor(
    private readonly deps: AccountCreationDeps,
    private readonly row: GuardianAccountRow,
    private readonly nowMs: number,
  ) {
    this.id = row.guardianAccountId;
  }

  async run(): Promise<SettleOutcome> {
    const { deps, row } = this;
    if (row.state === "created") return "created";
    if (row.outOfUseAt !== null) return "out_of_use";
    // a.
    if (row.companyId === null || row.chainId !== deps.chainId || !deps.offered()) return "waiting";
    // b.
    const reading = await deps.chain.read(row.address);
    if (reading.codeHash !== null) return this.found(reading);
    // c.
    const { companyId } = row;
    if (deps.companies.find(companyId)?.status === "abandoned")
      return this.abandoned(reading.block);
    // d.
    const live = deps.sends.live(this.id);
    if (live !== undefined) {
      const { lastBroadcastAt } = live;
      if (lastBroadcastAt !== null && this.nowMs - lastBroadcastAt < ACCOUNT_REBROADCAST_AFTER_MS)
        return this.lookAgain("waiting");
      if (!(await this.isDead(live, reading.block))) {
        const refused = await withSenderLock(deps.relay.platformAddress, async () => {
          // Read once it is this send's turn: the wait may have been long.
          if (!companyCleared(deps, companyId) || !this.founderClear()) return false;
          return !(await this.broadcast(live));
        });
        return this.stillSent(live, refused);
      }
      deps.sends.markDead(live.txHash, this.nowMs);
    }
    // e.
    if (!companyCleared(deps, companyId)) return "waiting";
    if (!this.founderClear()) return this.held();
    // f.
    return this.create();
  }

  /** The next pass, `ms` from now, and the holds counted anew. */
  private lookAgain(outcome: SettleOutcome, ms = MINUTE_MS): SettleOutcome {
    this.deps.accounts.schedule(this.id, { nextCheckAt: this.nowMs + ms, checks: 0 });
    return outcome;
  }

  // -------------------------------------------------------------------------------------------
  // The account is there
  // -------------------------------------------------------------------------------------------

  private async found(reading: GuardianAccountReading): Promise<SettleOutcome> {
    const { deps, row } = this;
    deps.accounts.noteCode(this.id, this.nowMs);
    const abandoned = () => deps.companies.find(row.companyId as string)?.status === "abandoned";
    const plan = { owner: row.owner, kit: row.kitAddress };
    const differences = differencesFromPlan(this.contracts(), plan, reading);
    if (differences.length > 0) {
      opsLog("guardian_account_not_as_planned", {
        level: "error",
        severity: "CRITICAL",
        guardianAccountId: this.id,
        // The alert keeps a short text and drops a list.
        code: differences.join("."),
        differences,
      });
      // Nobody waits for the account of an abandoned company.
      return this.lookAgain("not_as_planned", abandoned() ? DAY_MS : HOUR_MS);
    }
    const txHash = await this.ownCreation();
    const marked = deps.transaction(() =>
      deps.accounts.markCreated(this.id, {
        at: this.nowMs,
        block: Number(reading.block),
        txHash,
        outOfUse: abandoned(),
      }),
    );
    // Another process marked it, or put it away, while the chain was read.
    if (!marked) return deps.accounts.find(this.id)?.state === "created" ? "created" : "out_of_use";
    opsLog("guardian_account_created", {
      level: "info",
      guardianAccountId: this.id,
      ...(txHash === null ? {} : { txHash }),
    });
    await this.ask(row.address);
    return "created";
  }

  /** The transaction of ours that created the account; null when somebody else's did. One we held
   *  for dead counts too. */
  private async ownCreation(): Promise<GuardianAccountSend["txHash"] | null> {
    for (const { txHash } of this.deps.sends.list(this.id))
      if ((await this.deps.relay.receiptOutcome(txHash)) === "success") return txHash;
    return null;
  }

  // -------------------------------------------------------------------------------------------
  // The company, the founder
  // -------------------------------------------------------------------------------------------

  /** Nothing more is sent for an abandoned company: its row is put away at once, or with the end of
   *  the bytes that could still create the account. One whose address was seen to hold code stays,
   *  though this reading shows none: a node may be behind, and its wallet would go to another
   *  company. It is looked at once a day. */
  private async abandoned(block: bigint): Promise<SettleOutcome> {
    const { deps, id, nowMs } = this;
    const live = deps.sends.live(id);
    if (live !== undefined && !(await this.isDead(live, block))) return this.stillSent(live, false);
    const stays = deps.transaction(() => {
      if (live !== undefined) deps.sends.markDead(live.txHash, nowMs);
      // Read here: the founder's own reading door may have seen the code since.
      if (typeof deps.accounts.find(id)?.codeSeenAt === "number") return true;
      deps.accounts.putOutOfUse(id, nowMs);
      return false;
    });
    return stays ? this.lookAgain("waiting", DAY_MS) : "out_of_use";
  }

  /** The founder is not held, and the wallet that will own the account has a clear verdict. As at a
   *  door, a test deployment that checks nobody holds nobody, and a production one with nothing
   *  that checks lets nobody through. */
  private founderClear(): boolean {
    const { screening } = this.deps;
    const { environment, enforce, repo, maxAgeMs } = screening;
    const { accountId: tenantId, owner } = this.row;
    if (tenantHoldOf(screening, environment, tenantId) !== "none") return false;
    if (!enforce) return environment === "sandbox";
    const wallet: Subject = { kind: "wallet", address: owner };
    const ref = { tenantId, kind: wallet.kind, key: subjectKey(wallet) };
    return repo.subjectState(ref, environment, this.nowMs, maxAgeMs.wallet) === "clear";
  }

  private async held(): Promise<SettleOutcome> {
    const { checks, owner } = this.row;
    await this.ask(owner);
    const wait = Math.min(MINUTE_MS * 2 ** checks, HOUR_MS);
    this.deps.accounts.schedule(this.id, { nextCheckAt: this.nowMs + wait, checks: checks + 1 });
    return "held";
  }

  private async ask(address: GuardianAccountRow["address"]): Promise<void> {
    const { screening } = this.deps;
    await ensureScreened(screening, this.row.accountId, [{ kind: "wallet", address }], "recheck");
  }

  // -------------------------------------------------------------------------------------------
  // What was sent
  // -------------------------------------------------------------------------------------------

  /** The bytes can no longer land: at `block`, the block the account was read at, their nonce is
   *  spent and nothing is at the address. */
  private async isDead(send: GuardianAccountSend, block: bigint): Promise<boolean> {
    const { chain, relay } = this.deps;
    if ((await relay.platformNonce(block)) <= send.nonce) return false;
    return (await chain.codeHash(this.row.address, block)) === null;
  }

  /** `send` can still land: the next pass is in a minute, and an operator is told when somebody
   *  should look. */
  private stillSent(send: GuardianAccountSend, refused: boolean): SettleOutcome {
    const line = this.toTell(send, refused);
    if (line !== undefined && onceAnHour(this.deps.sends, `${line.event}:${this.id}`, this.nowMs))
      opsLog(line.event, {
        level: "error",
        severity: "CRITICAL",
        guardianAccountId: this.id,
        ...line.fields,
      });
    return this.lookAgain("waiting");
  }

  /**
   * What an operator is told of a send that can still land, each once an hour for each account.
   * `send` is as this pass found it, `refused` whether this pass tried it and it did not leave.
   *  - It never left, ten minutes after its signature, and was refused again just now: the platform's
   *    wallet may be empty. When nothing was tried, since the company is not cleared or the founder
   *    is held, nothing is wrong with the wallet or the node, and nothing is said.
   *  - It left at an earlier pass, and an hour after its signature it has neither landed nor died.
   *    That is said whatever became of the company: all that the relay sent after it waits behind
   *    its nonce.
   */
  private toTell(
    send: GuardianAccountSend,
    refused: boolean,
  ): { event: string; fields?: { hours: number } } | undefined {
    const age = this.nowMs - send.signedAt;
    if (send.lastBroadcastAt === null)
      return refused && age >= ACCOUNT_REBROADCAST_AFTER_MS
        ? { event: "guardian_account_creation_not_sent" }
        : undefined;
    if (age < HOUR_MS) return undefined;
    return {
      event: "guardian_account_creation_stuck",
      fields: { hours: Math.floor(age / HOUR_MS) },
    };
  }

  /** Puts stored bytes on the wire: one line the first time they leave. A failure is one line, and
   *  false: they are stored, and the chain says what became of them. A node that says their nonce is
   *  spent may mean the bytes themselves only when they left before; the first time it is another
   *  transaction's, and they never left. The caller holds the relay's send lock. */
  private async broadcast(
    send: Pick<GuardianAccountSend, "txHash" | "rawTx" | "lastBroadcastAt">,
  ): Promise<boolean> {
    try {
      await this.deps.relay.sendRawDirectCall(send.rawTx);
    } catch (err) {
      const left = send.lastBroadcastAt === null ? nodeHoldsBytes(err) : nodeAlreadyHasBytes(err);
      if (!left) {
        opsLog("guardian_account_send_failed", {
          level: "warn",
          guardianAccountId: this.id,
          errorName: nameOf(err),
        });
        return false;
      }
    }
    this.deps.sends.noteBroadcast(send.txHash, this.nowMs);
    if (send.lastBroadcastAt === null)
      opsLog("guardian_account_creation_sent", {
        level: "info",
        guardianAccountId: this.id,
        txHash: send.txHash,
      });
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // A creation
  // -------------------------------------------------------------------------------------------

  private async create(): Promise<SettleOutcome> {
    const { relay } = this.deps;
    const cap = this.capReached();
    if (cap !== undefined) return this.capped(cap);
    const call = this.creation();
    if (call === undefined) return this.notCreated("other_address");

    let estimate: bigint;
    try {
      estimate = await relay.estimateDirectCall(call);
    } catch (err) {
      if (err instanceof DirectCallRevertedError) return this.notCreated("reverted");
      if (err instanceof DirectCallOutOfGasError) return this.notCreated("out_of_gas");
      throw err;
    }
    const gas = (estimate * 125n) / 100n;
    if (gas > ACCOUNT_CREATE_GAS_CEILING) return this.notCreated("gas_too_high");
    const prepared = await relay.prepareDirectCall(call, gas);
    const { maxFeePerGas } = prepared.request;
    if (maxFeePerGas === undefined) throw new Error("the prepared creation names no fee");
    if (gas * maxFeePerGas > ACCOUNT_CREATE_MAX_FEE_WEI) return this.notCreated("fee_too_high");

    return withSenderLock(relay.platformAddress, async () => {
      // Nothing is awaited between this and the copy the signer takes.
      assertAsChecked(prepared, { call, gas, maxFeePerGas });
      const signed = await relay.signDirectCall(prepared);
      // Not stored: the bytes are dropped here and were seen by nobody, so their nonce is the next
      // send's.
      if (!this.stored({ ...signed, gas: Number(gas) })) return "waiting";
      await this.broadcast({ ...signed, lastBroadcastAt: null });
      return this.lookAgain("sent");
    });
  }

  /** The creation as the row's facts give it, frozen: the prepared transaction carries this very
   *  object. Undefined when they no longer give its address. */
  private creation(): DirectCall | undefined {
    const { owner, kitAddress, saltNonce, address } = this.row;
    const contracts = this.contracts();
    const salt = BigInt(saltNonce);
    const initializer = guardianAccountInitializer(contracts, { owner, kit: kitAddress });
    const predicted = predictGuardianAccount(contracts, initializer, salt);
    if (predicted.toLowerCase() !== address.toLowerCase()) return undefined;
    return Object.freeze({
      ...createAccountCall(contracts, initializer, salt),
      label: "create_guardian_account",
    });
  }

  private contracts() {
    const contracts = accountAddresses(this.row.chainId);
    if (contracts === null)
      throw new Error(`no contracts of a guardian account are pinned for ${this.row.chainId}`);
    return contracts;
  }

  /** Stores what was just signed, unless the row, its company, the founder's checks or the caps
   *  changed since they were read: other requests, and an operator's own process, write meanwhile. */
  private stored(send: {
    txHash: `0x${string}`;
    rawTx: `0x${string}`;
    nonce: number;
    gas: number;
  }) {
    const { deps, id, nowMs } = this;
    return deps.transaction(() => {
      const row = deps.accounts.find(id);
      if (row?.state !== "planned" || row.outOfUseAt !== null || row.companyId === null)
        return false;
      if (!companyCleared(deps, row.companyId) || !this.founderClear()) return false;
      if (this.capReached() !== undefined) return false;
      const { txHash, rawTx, nonce, gas } = send;
      deps.sends.insert({ txHash, guardianAccountId: id, nonce, rawTx, gas, signedAt: nowMs });
      return true;
    });
  }

  private capReached(): "account" | "all" | undefined {
    const { sends, maxCreatesPerDay } = this.deps;
    const since = this.nowMs - DAY_MS;
    if (sends.countSince(since, this.id) >= ACCOUNT_SENDS_PER_ROW_PER_DAY) return "account";
    return sends.countSince(since) >= maxCreatesPerDay ? "all" : undefined;
  }

  /** One critical line an hour for an account that met its own cap, and one for the cap of all,
   *  however many accounts wait behind it. */
  private capped(kind: "account" | "all"): SettleOutcome {
    const ofOne = kind === "account";
    if (onceAnHour(this.deps.sends, ofOne ? `capped:${this.id}` : "capped", this.nowMs))
      opsLog("guardian_account_creates_capped", {
        level: "error",
        severity: "CRITICAL",
        kind,
        ...this.named(ofOne),
      });
    return this.lookAgain("capped", HOUR_MS);
  }

  /** Nothing is signed, and the next pass, in an hour, finds the same unless somebody acts. */
  private notCreated(code: NotCreated): SettleOutcome {
    opsLog("guardian_account_not_created", {
      level: "error",
      severity: "CRITICAL",
      code,
      ...this.named(OF_ONE_ACCOUNT.has(code)),
    });
    return this.lookAgain("waiting", HOUR_MS);
  }

  /** The account of a critical line: under the name that makes it an alert of its own where the line
   *  speaks of it, and under one that does not where every account would say the same. */
  private named(ofOne: boolean): { guardianAccountId: string } | { waitingAccountId: string } {
    return ofOne ? { guardianAccountId: this.id } : { waitingAccountId: this.id };
  }
}

/** Throws unless what is about to be signed is the call, the gas and the fee that were checked. The
 *  prepared object waited for its turn since; the signer itself holds its transaction against its
 *  own call and its own gas. */
function assertAsChecked(
  prepared: PreparedDirectCall,
  checked: { call: DirectCall; gas: bigint; maxFeePerGas: bigint },
): void {
  const { call, request } = prepared;
  if (
    call !== checked.call ||
    request.gas !== checked.gas ||
    request.maxFeePerGas !== checked.maxFeePerGas
  )
    throw new Error("the prepared creation changed since it was checked");
}
