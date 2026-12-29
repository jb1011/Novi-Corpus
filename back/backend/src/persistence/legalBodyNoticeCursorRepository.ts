import type Database from "better-sqlite3";
import { type Address, getAddress, isAddress } from "viem";

/**
 * THE CURSOR OF THE READER OF A FACTORY'S CHANGES, in `legal_body_notice_cursor` (see
 * `LEGAL_BODY_NOTICE_CURSOR_DDL`): for each chain and factory, the next block the reader
 * (`legalBody/changeNotices.ts`) reads the factory's changes from.
 *
 * It never moves back, and never moves over a block no run read:
 *  - `start` writes the first cursor, and leaves one that is already there as it is;
 *  - `advance` moves it from the block a run read from to the block after the window that run
 *    read, and only while it is still at the first: a cursor another run moved meanwhile is left
 *    where that run put it, and the caller is told.
 * The reader calls `advance` inside the transaction that notes the window's changes on their
 * orders, so the move and the notes are kept together or not at all.
 *
 * Blocks are `bigint`s, read back exactly (`safeIntegers`). Each call refuses, before anything is
 * read or written, a chain id that is not a positive whole number, a factory that is not an
 * address, and a block below zero or above the largest whole number the table holds. The factory
 * is matched and stored checksummed, so any letter case names the same cursor.
 */
export interface LegalBodyNoticeCursorStore {
  /** The next block to read for the factory, or undefined when no cursor is recorded. */
  get(chainId: number, factory: Address): bigint | undefined;
  /** Records the factory's first cursor at `nextBlock`; a cursor already recorded stays as it
   *  is. Answers whether it wrote. */
  start(chainId: number, factory: Address, nextBlock: bigint): boolean;
  /** Moves the cursor from `from` to `to`, a later block, only if it is at `from`. Answers
   *  whether it moved: false when no cursor is recorded or another run moved it. */
  advance(chainId: number, factory: Address, from: bigint, to: bigint): boolean;
}

/** The largest value an SQLite INTEGER holds. */
const MAX_INTEGER = 2n ** 63n - 1n;

function key(chainId: number, factory: Address): { chain_id: number; factory: Address } {
  if (!Number.isSafeInteger(chainId) || chainId < 1)
    throw new Error(
      `legal body notice cursor: a chain id is a positive whole number, not ${chainId}`,
    );
  if (typeof factory !== "string" || !isAddress(factory, { strict: false }))
    throw new Error("legal body notice cursor: the factory is not an address");
  return { chain_id: chainId, factory: getAddress(factory) };
}

function block(name: string, value: bigint): bigint {
  if (typeof value !== "bigint" || value < 0n || value > MAX_INTEGER)
    throw new Error(
      `legal body notice cursor: the ${name} block is a whole number from 0 to ${MAX_INTEGER}`,
    );
  return value;
}

export class SqliteLegalBodyNoticeCursorRepository implements LegalBodyNoticeCursorStore {
  private readonly stmts;

  constructor(db: Database.Database) {
    this.stmts = {
      get: db
        .prepare(
          `SELECT next_block FROM legal_body_notice_cursor
            WHERE chain_id = @chain_id AND factory = @factory`,
        )
        .pluck()
        .safeIntegers(true),
      start: db.prepare(
        `INSERT INTO legal_body_notice_cursor (chain_id, factory, next_block)
         VALUES (@chain_id, @factory, @next_block)
         ON CONFLICT (chain_id, factory) DO NOTHING`,
      ),
      advance: db.prepare(
        `UPDATE legal_body_notice_cursor SET next_block = @to
          WHERE chain_id = @chain_id AND factory = @factory AND next_block = @from`,
      ),
    };
  }

  get(chainId: number, factory: Address): bigint | undefined {
    const next = this.stmts.get.get(key(chainId, factory)) as bigint | undefined;
    return next ?? undefined;
  }

  start(chainId: number, factory: Address, nextBlock: bigint): boolean {
    const at = key(chainId, factory);
    return this.stmts.start.run({ ...at, next_block: block("next", nextBlock) }).changes === 1;
  }

  advance(chainId: number, factory: Address, from: bigint, to: bigint): boolean {
    const at = key(chainId, factory);
    if (block("to", to) <= block("from", from))
      throw new Error("legal body notice cursor: a cursor moves forward only");
    return this.stmts.advance.run({ ...at, from, to }).changes === 1;
  }
}
