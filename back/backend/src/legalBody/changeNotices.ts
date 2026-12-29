import { isAddressEqual, zeroAddress } from "viem";
import type { ChangeNoticeChainPort, FactoryChange } from "../adapters/arc/legalBodyChain";
import type { GrantNoticeDeps } from "../email/grantNotice";
import { queueLegalBodyChangeNotice } from "../email/legalBodyChangeNotice";
import { isRangeTooLargeError } from "../monitor/scan";
import { opsLog } from "../observability/opsLog";
import type { DocumentStore } from "../persistence/documentStore";
import type { LegalBodyNoticeCursorStore } from "../persistence/legalBodyNoticeCursorRepository";
import type { LegalBodyRecord, LegalBodyRepository } from "../persistence/legalBodyRepository";
import { readVerifiedAgreement } from "./agreement";

/**
 * THE READER OF THE FACTORY'S CHANGES: it finds on chain each change the factory records on a
 * legal body this deployment created, whoever sent it, and queues the notice to the body's
 * Guardian (`queueLegalBodyChangeNotice`). The changes are the factory's six events
 * (`LegalBodyChain.factoryChanges`): an amendment recorded, a change of guardian or a recovery
 * scheduled, the recovery wallet set, a re-link of the body to its agent's identity, a change of
 * guardian completed. The sweeper runs it every tick (`sweeper.ts`), on every deployment that has a
 * legal-body factory, with no setting.
 *
 * One run:
 *  1. It reads the head. With no cursor yet, it records the cursor at the head plus one and stops.
 *     A first start tells of nothing that happened before it: a change recorded before the
 *     reader's first run on a deployment is never told. The start is the head as read, not the
 *     head less the margin of step 2: the blocks after it are read once the margin is past them,
 *     like every other block, so nothing after the start is passed and nothing before it is told.
 *  2. From the cursor towards the head LESS `NOTICE_HEAD_MARGIN_BLOCKS`, it reads up to
 *     `NOTICE_WINDOWS_PER_TICK` windows of at most `NOTICE_WINDOW_BLOCKS` blocks, one after the
 *     other. The head and the logs are two calls, which a load-balanced node can answer from two
 *     machines, the second a block or two behind; such a node can answer a window above its own
 *     head with a short list and no error. Read the margin behind the head, a window is never
 *     above the head of a node that is a little behind. A head less the margin below the cursor
 *     reads nothing and moves nothing. A window the node refuses as too wide
 *     (`isRangeTooLargeError`) is halved for the rest of the run, as the search for a creation's
 *     log halves its own, down to `NOTICE_WINDOW_FLOOR_BLOCKS`; refused at the floor too, it is a
 *     read that fails.
 *  3. In a window, each change in the chain's order: the body's row (`findByBodyAddress`). No row,
 *     or a row of another factory: a body created elsewhere, not ours to tell of, skipped with no
 *     line. For a body of ours, the order's agreement is read and checked
 *     (`readVerifiedAgreement`), for the company's name the notice prints. Once every change of
 *     ours in the window has its agreement, the notice of each is queued, and each is noted on its
 *     order, by the system: `{ act: "chain_change", kind, txHash }`. One change is noted and not
 *     told: the removal of the recovery wallet in a transaction that also completed a change of
 *     Guardian Wallet of the same body (`toldByTheGuardianChange`). The factory removes the
 *     recovery wallet itself when it completes a change, and the Guardian-changed email of that
 *     transaction, which is always sent, says so: the guardian gets one email for one act. Both
 *     events are among the six read, and one transaction sits in one block, so in one window.
 *  4. The window's notes and the cursor's move to the block after the window are written in ONE
 *     transaction. The queue writes the outbox before it, in a transaction of its own, idempotent
 *     by its key (the legal body, the transaction, the log): a window read twice, after a crash
 *     between the two or a notice the store failed to write, queues nothing twice, and its notes
 *     are written once.
 *
 * IT ONLY EVER ESCALATES, and its cursor never passes a block it did not read, nor a notice the
 * database failed to keep:
 *  - a read that fails (the head, the window's changes, a log that does not decode, a window
 *    refused at the floor) stops the run, leaves the cursor where it was, and writes one warn
 *    line, `legal_body_change_read_failed`, with the error's name, never its message, which can
 *    quote a log's data. The next tick reads the same window again; a read that keeps failing
 *    pages through the stall alarm below;
 *  - an agreement that cannot be read or does not re-hash is a read that fails too: the run stops
 *    before any notice or note of its window, of any body, and the line, CRITICAL, names the stop
 *    (`AgreementUnverifiable`), after the agreement's own error line. Until that agreement is put
 *    right, no change the factory records after the cursor is told;
 *  - a notice the queue could not write for a fault of the database (`failed: "store"`: its
 *    repeat check, the read of the recorded address, its write) stops the run as a failed read
 *    does: no note of the window, the cursor where it was, the queue's line and one CRITICAL
 *    `legal_body_change_read_failed` line naming the stop (`NoticeNotStored`). The fault may pass,
 *    and the next tick reads the window again; the outbox's keys make that safe: a notice already
 *    written is not written twice. Moving on would lose that notice for good;
 *  - a notice that is skipped (no email system, no address recorded) or whose words cannot be
 *    written (`failed: "words"`: no company name, no agent, a shape the words refuse) writes the
 *    queue's own line, CRITICAL for the words, and for a skip for no email system or no address on
 *    a production deployment (`environment`); the change is still noted, and the window moves on.
 *    Those answers are the same each time the change is asked about: holding the window for them
 *    would hold every change after it, for good;
 *  - a fault of the database (the cursor, a note) is thrown to the caller, whose line names it,
 *    and the window's transaction keeps nothing of it;
 *  - a cursor that another run moved meanwhile is left where that run put it: this run writes
 *    nothing of the window, says so in one line, `legal_body_change_cursor_moved`, and stops.
 *
 * THE STALL ALARM. After every run that read a head and a cursor, whatever ended it (a window
 * the node refuses, a failed read, either stop above, a fault of the database thrown out of the
 * window's transaction), a cursor more than `NOTICE_BEHIND_ALARM_BLOCKS` behind that head writes
 * one CRITICAL line, `legal_body_change_reader_behind`, with the lag in blocks (the blocks from
 * the cursor to the head, both included). It is written once a run, and the forwarder of
 * CRITICAL lines limits the pages (`criticalAlerts.ts`): the key is the line's name alone, so a
 * stall pages once, then at most once an hour while it lasts, saying how many runs it held back.
 * A run that found the cursor moved by another run writes none: that run knows the lag. No stored
 * column: the lag is the head less the cursor.
 *
 * No line holds an email address, a token, a signature or words of a change.
 *
 * It takes no order lock: it writes no order state, only a note and the outbox.
 *
 * THE NOTE OF A COMPLETED CHANGE OF GUARDIAN IS NOT ONLY A RECORD. The standing reads it
 * (`guardianChangeNoted`), and the doors that serve or take a narrowing or a revocation of a grant
 * (`grantChangeDoors.ts`), that take a treasury declaration (`declareTreasury`) or a pot
 * declaration (`declarePot`), and that prepare a pot take (`prepareTake`) refuse on it, for good, a
 * wallet changed back included. Those doors learn of a change of guardian from the note alone, not
 * from the chain, so they follow this reader. It runs on each tick of the sweeper
 * (`LEGAL_BODY_SWEEP_INTERVAL_MS`, or `DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS` when unset) and reads
 * up to `NOTICE_HEAD_MARGIN_BLOCKS` behind the head: a reader at work writes the note, and the
 * doors refuse, about one tick plus the margin after the change is completed. While a stop above
 * holds the cursor, no note after it is written and the doors do not refuse at all; the stall
 * alarm above pages once the cursor is more than `NOTICE_BEHIND_ALARM_BLOCKS` behind. The standing
 * does not wait for this reader: each statement compares the guardian the factory records, in its
 * own snapshot, with the order's, and reads inactive while they differ. Nothing moves an order to
 * the new guardian's account: once the note is written, those doors serve and take nothing more
 * for that legal body, whatever the pair.
 *
 * Not done here, and left as seams:
 *  - a notice of a scheduled upgrade of the body's code (`LegalBodyUpgradeScheduled`), which the
 *    design does not list;
 *  - the factory's cancels, `GuardianChangeCancelled` and `OperatingAgreementUpdateCancelled`,
 *    which are not read. The factory emits `GuardianChangeCancelled` when a `setRecoveryWallet`
 *    cancels a pending recovery, whatever wallet it sets: the notice of that call's
 *    `RecoveryWalletSet` is sent, and says "If a recovery was waiting, this cancelled it." wherever
 *    a wallet was set before, which is true without reading the cancel.
 */

/** How many blocks one window asks the node about: the width a search for a creation's log uses
 *  (`CREATION_LOG_WINDOW_BLOCKS`), one Arc's public node serves. */
export const NOTICE_WINDOW_BLOCKS = 5_000n;
/** The most windows one run reads. */
export const NOTICE_WINDOWS_PER_TICK = 3;
/** How far behind the head a run stops reading: 20 blocks, about 10 seconds on Arc, which makes
 *  about 2 blocks a second. Nothing against a wait of 14 or 30 days that a notice tells of. */
export const NOTICE_HEAD_MARGIN_BLOCKS = 20n;
/** The narrowest window a node's "range too large" answer halves a window to: the floor of the
 *  search for a creation's log (`findCreation`). */
export const NOTICE_WINDOW_FLOOR_BLOCKS = 500n;
/** How far behind the head the cursor may be after a run before the stall alarm is written:
 *  about 15 minutes of blocks, at Arc's 2 blocks a second (15 x 60 x 2). A reader at work is
 *  about the margin and one tick's blocks behind (30 seconds, about 60 blocks). */
export const NOTICE_BEHIND_ALARM_BLOCKS = 1_800n;

export interface ChangeNoticeDeps {
  /** The legal bodies: whose body a change is on, and the notes of its order. */
  repo: Pick<LegalBodyRepository, "findByBodyAddress" | "recordEvent">;
  /** The chain and factory whose changes are read. */
  chain: ChangeNoticeChainPort;
  /** The orders' agreements. */
  docStore: DocumentStore;
  /** The next block to read, for the chain's factory. */
  cursor: LegalBodyNoticeCursorStore;
  /** The notice's queue; undefined where the deployment has no email system. */
  notice: GrantNoticeDeps | undefined;
  /** One IMMEDIATE transaction on the database the repository and the cursor write to. */
  transaction: <T>(fn: () => T) => T;
  /** The deployment's environment (`legalBodyEnvironment`): on production a notice skipped for
   *  no email system or no address is a CRITICAL line. */
  environment: "sandbox" | "production";
}

/** The note a change on chain leaves on its order. */
const CHAIN_CHANGE_NOTE = "chain_change";
/** The name `legal_body_change_read_failed` gives an agreement that cannot be read or does not
 *  re-hash. */
const AGREEMENT_UNVERIFIABLE = "AgreementUnverifiable";
/** The name `legal_body_change_read_failed` gives a notice the queue could not write for a fault of
 *  the database. */
const NOTICE_NOT_STORED = "NoticeNotStored";

const nameOf = (err: unknown) => (err instanceof Error ? err.name : "not_an_error");

/** A change of the window on a body of ours, with its order and the order's agreement. */
interface Told {
  row: LegalBodyRecord;
  found: FactoryChange;
  termsDoc: string;
}

/** One run: the windows it read in full, and how many of their changes have their notice in the
 *  outbox, written now or before. */
export async function readChangeNotices(
  deps: ChangeNoticeDeps,
): Promise<{ windows: number; queued: number }> {
  const { chain, cursor } = deps;
  const done = { windows: 0, queued: 0 };
  let head: bigint;
  try {
    head = (await chain.head()).number;
  } catch (err) {
    opsLog("legal_body_change_read_failed", {
      level: "warn",
      stage: "head",
      errorName: nameOf(err),
    });
    return done;
  }

  const recorded = cursor.get(chain.chainId, chain.factory);
  if (recorded === undefined) {
    cursor.start(chain.chainId, chain.factory, head + 1n);
    return done;
  }

  // The cursor as this run left it, for the stall alarm; undefined once another run moved it.
  const run: { next: bigint | undefined } = { next: recorded };
  try {
    await readWindows(deps, head, run, done);
  } finally {
    // After the run, whatever ended it, a fault thrown out of a window's transaction included.
    if (run.next !== undefined) stallAlarm(head, run.next);
  }
  return done;
}

/** Steps 2 to 4 of a run, from `run.next`, which each window's move advances. */
async function readWindows(
  deps: ChangeNoticeDeps,
  head: bigint,
  run: { next: bigint | undefined },
  done: { windows: number; queued: number },
): Promise<void> {
  const { chain, cursor } = deps;
  const readTo = head - NOTICE_HEAD_MARGIN_BLOCKS;
  let width = NOTICE_WINDOW_BLOCKS;
  let next = run.next as bigint;
  while (done.windows < NOTICE_WINDOWS_PER_TICK && next <= readTo) {
    const fromBlock: bigint = next;
    const last = fromBlock + width - 1n;
    const toBlock = last < readTo ? last : readTo;
    const window = { fromBlock: Number(fromBlock), toBlock: Number(toBlock) };

    let changes: FactoryChange[];
    try {
      changes = await chain.factoryChanges({ fromBlock, toBlock });
    } catch (err) {
      // Halved from the window asked, which the head less the margin may have cut.
      const asked = toBlock - fromBlock + 1n;
      if (isRangeTooLargeError(err) && asked > NOTICE_WINDOW_FLOOR_BLOCKS) {
        const halved = asked / 2n;
        width = halved < NOTICE_WINDOW_FLOOR_BLOCKS ? NOTICE_WINDOW_FLOOR_BLOCKS : halved;
        continue;
      }
      opsLog("legal_body_change_read_failed", {
        level: "warn",
        stage: "changes",
        errorName: nameOf(err),
        ...window,
      });
      return;
    }

    const ours = oursOf(deps, changes);
    if ("unverifiable" in ours) {
      opsLog("legal_body_change_read_failed", {
        level: "error",
        severity: "CRITICAL",
        stage: "agreement",
        errorName: AGREEMENT_UNVERIFIABLE,
        legalBodyId: ours.unverifiable,
        ...window,
      });
      return;
    }

    const toldElsewhere = toldByTheGuardianChange(ours.told);
    for (const told of ours.told) {
      // Noted below with the rest; its fact is in the Guardian-changed email.
      if (toldElsewhere.has(told)) continue;
      const { row, found, termsDoc } = told;
      const { change, txHash, logIndex, blockTime } = found;
      const notice = queueLegalBodyChangeNotice(
        deps.notice,
        row,
        { change, txHash, logIndex, blockTime, termsDoc },
        deps.environment,
      );
      if (notice.failed === "store") {
        // The queue's line is written; the window is read again, from the same block, next tick.
        opsLog("legal_body_change_read_failed", {
          level: "error",
          severity: "CRITICAL",
          stage: "notice",
          errorName: NOTICE_NOT_STORED,
          legalBodyId: row.legalBodyId,
          ...window,
        });
        return;
      }
      if (notice.queued) done.queued++;
    }

    const moved = deps.transaction(() => {
      if (!cursor.advance(chain.chainId, chain.factory, fromBlock, toBlock + 1n)) return false;
      for (const { row, found } of ours.told)
        deps.repo.recordEvent(row.legalBodyId, "note", "system", null, {
          act: CHAIN_CHANGE_NOTE,
          kind: found.change.kind,
          txHash: found.txHash,
        });
      return true;
    });
    if (!moved) {
      run.next = undefined;
      opsLog("legal_body_change_cursor_moved", { level: "info", ...window });
      return;
    }
    done.windows++;
    next = toBlock + 1n;
    run.next = next;
  }
}

/**
 * The window's removals of a recovery wallet that the Guardian-changed email of their transaction
 * tells (see the header, step 3): a `RecoveryWalletSet` to no wallet, on a body whose
 * `GuardianChanged` the same transaction holds. The factory emits the removal before the change, in
 * the same transaction, when it completes a change of a body that had a recovery wallet. A batch
 * that holds the guardian's own removal and a completion is the same pair, and after a completed
 * change the body has no recovery wallet either way.
 */
function toldByTheGuardianChange(told: readonly Told[]): ReadonlySet<Told> {
  const changed = new Set(
    told
      .filter((t) => t.found.change.kind === "guardian_changed")
      .map((t) => sameBodyAndTransaction(t)),
  );
  return new Set(
    told.filter(
      (t) =>
        t.found.change.kind === "recovery_wallet_set" &&
        // As text, which never throws: a value that is no address is not a removal, and the
        // words refuse it as they refuse any shape they cannot tell.
        String(t.found.change.wallet).toLowerCase() === zeroAddress &&
        changed.has(sameBodyAndTransaction(t)),
    ),
  );
}

/** A change's order and transaction, as one key; a hash's letter case is not information. */
const sameBodyAndTransaction = (t: Told) =>
  `${t.row.legalBodyId}:${String(t.found.txHash).toLowerCase()}`;

/** The stall alarm (see the header): one CRITICAL line when the cursor `next` is more than
 *  `NOTICE_BEHIND_ALARM_BLOCKS` behind `head`. Block numbers and the lag only. */
function stallAlarm(head: bigint, next: bigint): void {
  const lag = head + 1n - next;
  if (lag <= NOTICE_BEHIND_ALARM_BLOCKS) return;
  opsLog("legal_body_change_reader_behind", {
    level: "error",
    severity: "CRITICAL",
    lagBlocks: Number(lag),
    nextBlock: Number(next),
    headBlock: Number(head),
  });
}

/**
 * The window's changes on bodies of ours, in its order, each with its order's agreement; or the
 * first order whose agreement cannot be read or does not re-hash. Each agreement is read once.
 */
function oursOf(
  deps: ChangeNoticeDeps,
  changes: readonly FactoryChange[],
): { told: Told[] } | { unverifiable: string } {
  const terms = new Map<string, string>();
  const told: Told[] = [];
  for (const found of changes) {
    const row = deps.repo.findByBodyAddress(deps.chain.chainId, found.body);
    // A body created elsewhere is not ours to tell of.
    if (row === undefined || !isAddressEqual(row.factory, deps.chain.factory)) continue;
    let termsDoc = terms.get(row.legalBodyId);
    if (termsDoc === undefined) {
      termsDoc = agreementOf(deps, row);
      if (termsDoc === undefined) return { unverifiable: row.legalBodyId };
      terms.set(row.legalBodyId, termsDoc);
    }
    told.push({ row, found, termsDoc });
  }
  return { told };
}

/** The order's frozen agreement, read and checked; undefined after its error line. */
function agreementOf(deps: ChangeNoticeDeps, row: LegalBodyRecord): string | undefined {
  const hash = row.oaManifestHash;
  if (hash === null) {
    // A legal body is created from its frozen agreement: a row without one was not made here.
    opsLog("legal_body_agreement_unverifiable", {
      level: "error",
      legalBodyId: row.legalBodyId,
      reason: "not_frozen",
    });
    return undefined;
  }
  // A failure has written its error line, naming the order and a fixed reason.
  return readVerifiedAgreement(deps.docStore, row.legalBodyId, hash)?.termsDoc;
}
