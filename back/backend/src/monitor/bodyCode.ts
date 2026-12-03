import type { Address, PublicClient } from "viem";
import { legalBodyFactoryAbi } from "../abis/generated";
import {
  type BodyCodeFault,
  ERC1967_IMPLEMENTATION_SLOT,
  bodyCodeFault,
} from "../adapters/arc/legalBodyProxyCode";
import { versionCountOf } from "../adapters/arc/legalBodyVersions";
import type { Alert } from "./alerts";

/**
 * The monitor's check of a legal body's own code: the rule the public statement applies before it
 * states a body (`bodyCodeFault`), run here so that a body that fails it pages someone.
 *
 * The statement makes the same check on every request, but a statement cannot page. The monitor
 * can, once: CRITICAL `legal_body_code_mismatch`, keyed by the body, the check and what was seen,
 * so a restart or a second round stays silent and other wrong code pages again.
 *
 * Which bodies: first, every body the monitor sees created or sees emit `Upgraded` (its code is
 * set at those moments); then, in rotation, every watched body. Events alone would miss the
 * bodies created before this ran, or before a cold start's lookback, and a slot written without
 * an event. At most {BODY_CODE_CHECKS_PER_TICK} bodies a tick, all read at one block.
 */

/** The most bodies checked in one tick: four reads each, so at most 16 reads a tick. */
export const BODY_CODE_CHECKS_PER_TICK = 4;

/** What one check of a body found at a block. */
export type BodyCodeCheck =
  /** The factory records no version for the body: a reserved row whose create has not landed. */
  | { kind: "unrecorded" }
  | { kind: "ok" }
  | { kind: "fault"; fault: BodyCodeFault; version: bigint; recorded: Address };

/** The monitor's reads of a body's own code. Production: {publicBodyCodeReader}. */
export interface BodyCodeReader {
  /** The block every check of one tick reads at. */
  head(): Promise<bigint>;
  /** Whether `factory` lists versions of the body's code. A factory that does not creates fixed
   *  copies, whose code nothing can replace: its bodies are not checked. */
  listsVersions(factory: Address): Promise<boolean>;
  /** `body`'s recorded version and own code at `blockNumber`, against the rule. A read that fails
   *  throws: it says nothing about the body. */
  check(factory: Address, body: Address, blockNumber: bigint): Promise<BodyCodeCheck>;
}

type ReaderClient = Pick<
  PublicClient,
  "getBlockNumber" | "readContract" | "getCode" | "getStorageAt"
>;

/**
 * The reader over the chain: `versionOf(body)`, then `versionInfo` of that version, the body's
 * code and its implementation slot, every read at the given block. A factory's list of versions,
 * once seen, is kept; a refused `versionCount()` is asked again next time, since a node can
 * report a failure as a revert.
 */
export function publicBodyCodeReader(client: ReaderClient): BodyCodeReader {
  const listing = new Set<string>();
  return {
    head: () => client.getBlockNumber({ cacheTime: 0 }),
    async listsVersions(factory) {
      const key = factory.toLowerCase();
      if (listing.has(key)) return true;
      if ((await versionCountOf(client, factory)) === null) return false;
      listing.add(key);
      return true;
    },
    async check(factory, body, blockNumber) {
      const version = (await client.readContract({
        address: factory,
        abi: legalBodyFactoryAbi,
        functionName: "versionOf",
        args: [body],
        blockNumber,
      })) as bigint;
      if (version === 0n) return { kind: "unrecorded" };
      const [info, runtime, slot] = await Promise.all([
        client.readContract({
          address: factory,
          abi: legalBodyFactoryAbi,
          functionName: "versionInfo",
          args: [version],
          blockNumber,
        }) as Promise<{ implementation: Address }>,
        client.getCode({ address: body, blockNumber }),
        client.getStorageAt({ address: body, slot: ERC1967_IMPLEMENTATION_SLOT, blockNumber }),
      ]);
      const fault = bodyCodeFault(runtime, slot, info.implementation);
      return fault
        ? { kind: "fault", fault, version, recorded: info.implementation }
        : { kind: "ok" };
    },
  };
}

/**
 * The bodies to check, in order: those pushed (seen created or upgraded, or whose last read
 * failed), first come first, then the watched ones in turn. Held in memory: the rotation reaches
 * every watched body again after a restart.
 */
export class BodyCodeLine {
  private readonly pushed: string[] = [];
  /** The last watched body the turn reached, so the turn goes on after it whatever the watch set
   *  gained or lost meanwhile. */
  private lastTurn: string | undefined;

  /** `body` (any case) goes to the end of the pushed bodies, once. */
  push(body: string): void {
    const key = body.toLowerCase();
    if (!this.pushed.includes(key)) this.pushed.push(key);
  }

  /**
   * At most `n` distinct bodies: the pushed ones first, then the watched ones in turn, in address
   * order, from the first after the last one the turn reached. While anything is watched, one
   * place is kept for the turn: bodies whose reads keep failing, and so keep coming back, cannot
   * stop it.
   */
  take(watched: readonly string[], n: number): string[] {
    const sorted = [...new Set(watched.map((a) => a.toLowerCase()))].sort();
    const taken: string[] = [];
    const pushedRoom = sorted.length > 0 ? n - 1 : n;
    while (taken.length < pushedRoom && this.pushed.length > 0) {
      const body = this.pushed.shift() as string;
      if (!taken.includes(body)) taken.push(body);
    }
    const last = this.lastTurn;
    const after = last === undefined ? 0 : sorted.findIndex((a) => a > last);
    const start = after === -1 ? 0 : after;
    for (let i = 0; i < sorted.length && taken.length < n; i++) {
      const body = sorted[(start + i) % sorted.length] as string;
      this.lastTurn = body;
      if (!taken.includes(body)) taken.push(body);
    }
    return taken;
  }
}

/** The page of a body whose own code is not what its factory records. */
export function bodyCodeMismatchAlert(p: {
  body: Address;
  factory: Address;
  found: Extract<BodyCodeCheck, { kind: "fault" }>;
  blockNumber: bigint;
  ts: number;
}): Alert {
  const { check, seen } = p.found.fault;
  const recorded = p.found.recorded;
  return {
    severity: "CRITICAL",
    rule: "legal_body_code_mismatch",
    subject: p.body,
    detail: {
      body: p.body,
      factory: p.factory,
      check,
      seen,
      version: p.found.version.toString(),
      recorded,
      block: p.blockNumber.toString(),
      meaning:
        check === "runtime"
          ? "the body's code is not the standard ERC-1967 proxy the factory creates"
          : "the body's implementation slot names other code than the version its factory records",
    },
    ts: p.ts,
    // No block and no clock: the same wrong code pages once, across rounds and restarts; other
    // code seen pages again.
    dedupKey: `legal_body_code_mismatch:${p.body}:${check}:${seen}:${recorded}`.toLowerCase(),
  };
}
