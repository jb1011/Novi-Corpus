import { isAddressEqual } from "viem";
import type { ChangeNoticeChainPort, FactoryChange } from "../adapters/arc/legalBodyChain";
import type { GrantNoticeDeps } from "../email/grantNotice";
import { queueLegalBodyChangeNotice } from "../email/legalBodyChangeNotice";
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
 * scheduled, the recovery wallet set, the body linked again to its agent, a change of guardian
 * completed. The sweeper runs it every tick (`sweeper.ts`), on every deployment that has a
 * legal-body factory, with no setting.
 *
 * One run:
 *  1. It reads the head. With no cursor yet, it records the cursor at the head plus one and stops.
 *     A first start tells of nothing that happened before it: a change recorded before the
 *     reader's first run on a deployment is never told.
 *  2. From the cursor towards the head, it reads up to `NOTICE_WINDOWS_PER_TICK` windows of at
 *     most `NOTICE_WINDOW_BLOCKS` blocks, one after the other.
 *  3. In a window, each change in the chain's order: the body's row (`findByBodyAddress`). No row,
 *     or a row of another factory: a body created elsewhere, not ours to tell of, skipped with no
 *     line. For a body of ours, the order's agreement is read and checked
 *     (`readVerifiedAgreement`), for the company's name the notice prints. Once every change of
 *     ours in the window has its agreement, the notice of each is queued, and each is noted on its
 *     order, by the system: `{ act: "chain_change", kind, txHash }`.
 *  4. The window's notes and the cursor's move to the block after the window are written in ONE
 *     transaction. The queue writes the outbox before it, in a transaction of its own, idempotent
 *     by its key (the legal body, the transaction, the log): a window read twice, after a crash
 *     between the two or a notice the store failed to write, queues nothing twice, and its notes
 *     are written once.
 *
 * IT ONLY EVER ESCALATES, and its cursor never passes a block it did not read, nor a notice the
 * database failed to keep:
 *  - a read that fails (the head, the window's changes, a log that does not decode) stops the
 *    run, leaves the cursor where it was, and writes one line, `legal_body_change_read_failed`,
 *    with the error's name, never its message, which can quote a log's data. The next tick reads
 *    the same window again;
 *  - an agreement that cannot be read or does not re-hash is a read that fails too: the run stops
 *    before any notice or note of its window, of any body, and the line names the stop
 *    (`AgreementUnverifiable`), after the agreement's own error line. Until that agreement is put
 *    right, no change the factory records after the cursor is told;
 *  - a notice the queue could not write for a fault of the database (`failed: "store"`: its
 *    repeat check, the read of the recorded address, its write) stops the run as a failed read
 *    does: no note of the window, the cursor where it was, the queue's line and one
 *    `legal_body_change_read_failed` line naming the stop (`NoticeNotStored`). The fault may pass,
 *    and the next tick reads the window again; the outbox's keys make that safe: a notice already
 *    written is not written twice. Moving on would lose that notice for good;
 *  - a notice that is skipped (no email system, no address recorded) or whose words cannot be
 *    written (`failed: "words"`: no company name, no agent, a recovery wallet from none to none, a
 *    shape the words refuse) writes the queue's own line; the change is still noted, and the window
 *    moves on. Those answers are the same each time the change is asked about: holding the window
 *    for them would hold every change after it, for good;
 *  - a fault of the database (the cursor, a note) is thrown to the caller, whose line names it,
 *    and the window's transaction keeps nothing of it;
 *  - a cursor that another run moved meanwhile is left where that run put it: this run writes
 *    nothing of the window, says so in one line, `legal_body_change_cursor_moved`, and stops.
 * No line holds an email address, a token, a signature or words of a change.
 *
 * It takes no order lock: it writes no order state, only a note and the outbox.
 *
 * Not done here, and left as seams:
 *  - a notice of a scheduled upgrade of the body's code (`LegalBodyUpgradeScheduled`), which the
 *    design does not list;
 *  - moving an order to the new guardian's account after a change of guardian;
 *  - the factory's cancels, `GuardianChangeCancelled` and `OperatingAgreementUpdateCancelled`,
 *    which are not read. The factory emits `GuardianChangeCancelled` when a `setRecoveryWallet`
 *    cancels a pending recovery, whatever wallet it sets: the notice of that call's
 *    `RecoveryWalletSet` is sent, and says nothing of the cancel.
 */

/** How many blocks one window asks the node about: the width a search for a creation's log uses
 *  (`CREATION_LOG_WINDOW_BLOCKS`), one Arc's public node serves. */
export const NOTICE_WINDOW_BLOCKS = 5_000n;
/** The most windows one run reads. */
export const NOTICE_WINDOWS_PER_TICK = 3;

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

  let next: bigint = recorded;
  while (done.windows < NOTICE_WINDOWS_PER_TICK && next <= head) {
    const fromBlock: bigint = next;
    const last = fromBlock + NOTICE_WINDOW_BLOCKS - 1n;
    const toBlock = last < head ? last : head;
    const window = { fromBlock: Number(fromBlock), toBlock: Number(toBlock) };

    let changes: FactoryChange[];
    try {
      changes = await chain.factoryChanges({ fromBlock, toBlock });
    } catch (err) {
      opsLog("legal_body_change_read_failed", {
        level: "warn",
        stage: "changes",
        errorName: nameOf(err),
        ...window,
      });
      return done;
    }

    const ours = oursOf(deps, changes);
    if ("unverifiable" in ours) {
      opsLog("legal_body_change_read_failed", {
        level: "error",
        stage: "agreement",
        errorName: AGREEMENT_UNVERIFIABLE,
        legalBodyId: ours.unverifiable,
        ...window,
      });
      return done;
    }

    for (const { row, found, termsDoc } of ours.told) {
      const { change, txHash, logIndex, blockTime } = found;
      const notice = queueLegalBodyChangeNotice(deps.notice, row, {
        change,
        txHash,
        logIndex,
        blockTime,
        termsDoc,
      });
      if (notice.failed === "store") {
        // The queue's line is written; the window is read again, from the same block, next tick.
        opsLog("legal_body_change_read_failed", {
          level: "warn",
          stage: "notice",
          errorName: NOTICE_NOT_STORED,
          legalBodyId: row.legalBodyId,
          ...window,
        });
        return done;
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
      opsLog("legal_body_change_cursor_moved", { level: "info", ...window });
      return done;
    }
    done.windows++;
    next = toBlock + 1n;
  }
  return done;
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
