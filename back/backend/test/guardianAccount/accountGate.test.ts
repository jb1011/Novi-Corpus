/**
 * Whether this process offers guardian accounts: one live flag over the check of the seven pieces'
 * code, on the pot's timing and alert rule, with its own events. The check that runs here is the
 * real one, over a hand-made client that answers the codes read from Arc testnet; fake timers.
 */
import type { Address, Hex } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { assertAccountContracts } from "../../src/adapters/arc/guardianAccountChain";
import { startAccountGate } from "../../src/guardianAccount/accountGate";
import { alertOf } from "../../src/observability/criticalAlerts";
import { setOpsLineTap } from "../../src/observability/opsLog";
import { SAFE_STACK_CODES, SAFE_STACK_PIECES, safeStackAddresses } from "../helpers/safeStack";

const SECOND = 1_000;
const MINUTE = 60_000;
const T = safeStackAddresses();
const CHAIN_ID = 5_042_002;

/** The code at each piece's address, which a test can change, and whether the node answers. */
let codes: Map<string, Hex | undefined>;
let nodeAnswers: boolean;
const getCode = vi.fn(async ({ address }: { address: Address }) => {
  if (!nodeAnswers) throw new Error("the node did not answer");
  return codes.get(address.toLowerCase());
});
const check = vi.fn(() =>
  assertAccountContracts({ getCode } as Parameters<typeof assertAccountContracts>[0], T),
);

let printed: string[];
let errors: string[];
let opsLines: { event: string; fields: Readonly<Record<string, unknown>> }[];

beforeEach(() => {
  vi.useFakeTimers();
  codes = new Map(SAFE_STACK_PIECES.map((p) => [T[p].toLowerCase(), SAFE_STACK_CODES[p]]));
  nodeAnswers = true;
  check.mockClear();
  printed = [];
  errors = [];
  opsLines = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    // The ops lines are read through their tap: the console keeps the boot lines.
    if (!line.startsWith("{")) printed.push(line);
  });
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    errors.push(line);
  });
  setOpsLineTap((event, fields) => {
    opsLines.push({ event, fields });
  });
});
afterEach(() => {
  setOpsLineTap(undefined);
  vi.useRealTimers();
  vi.mocked(console.log).mockRestore();
  vi.mocked(console.error).mockRestore();
});

const off = (fields: Record<string, unknown>) => ({ event: "guardian_account_gate_off", fields });
const on = (afterFailures: number) => ({
  event: "guardian_account_gate_on",
  fields: { level: "info", afterFailures },
});
const MISMATCH = { level: "error", severity: "CRITICAL", code: "mismatch" };

describe("the gate on the guardian account's pieces", () => {
  test("every code is the pinned one: closed until the check ends, then offered, and never checked again", async () => {
    const gate = startAccountGate({ check, chainId: CHAIN_ID });
    expect(gate.offered()).toBe(false);
    await gate.firstCheck;
    expect(gate.offered()).toBe(true);
    expect(printed).toEqual([
      "[boot] guardian account contracts verified on-chain: 7 code hashes on chain 5042002",
    ]);
    expect(errors).toEqual([]);
    expect(opsLines).toEqual([on(0)]);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(check).toHaveBeenCalledTimes(1);
  });

  test("one other code: closed, one critical line that alerts, tried again ten minutes later", async () => {
    codes.set(T.recoveryModule.toLowerCase(), "0x1234");
    const gate = startAccountGate({ check, chainId: CHAIN_ID });
    await gate.firstCheck;
    expect(gate.offered()).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^\[boot\] guardian account contracts NOT verified: mismatch: /);
    expect(errors[0]).toContain(T.recoveryModule);
    expect(opsLines).toEqual([off(MISMATCH)]);
    expect(alertOf("guardian_account_gate_off", opsLines[0]?.fields ?? {})?.key).toBe(
      "guardian_account_gate_off|code=mismatch",
    );
    await vi.advanceTimersByTimeAsync(10 * MINUTE - SECOND);
    expect(check).toHaveBeenCalledTimes(1);
    codes.set(T.recoveryModule.toLowerCase(), SAFE_STACK_CODES.recoveryModule);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(check).toHaveBeenCalledTimes(2);
    expect(gate.offered()).toBe(true);
    expect(opsLines).toEqual([off(MISMATCH), on(1)]);
  });

  test("a node that cannot be read: tried again once a minute, a warning four times, critical from the fifth, then offered", async () => {
    nodeAnswers = false;
    const gate = startAccountGate({ check, chainId: CHAIN_ID });
    await gate.firstCheck;
    expect(gate.offered()).toBe(false);
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1 + 2 * MINUTE);
    expect(check).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(opsLines).toEqual([
      ...[1, 2, 3, 4].map((n) => off({ level: "warn", code: "unreadable", consecutive: n })),
      off({ level: "error", severity: "CRITICAL", code: "unreadable", consecutive: 5 }),
    ]);
    expect(errors[0]).toMatch(/^\[boot\] guardian account contracts NOT verified: unreadable: /);
    nodeAnswers = true;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(gate.offered()).toBe(true);
    expect(opsLines.at(-1)).toEqual(on(5));
  });

  test("any other error closes it too, critical, with the code unexpected", async () => {
    check.mockRejectedValueOnce(new TypeError("a bug in the check"));
    const gate = startAccountGate({ check, chainId: CHAIN_ID });
    await gate.firstCheck;
    expect(gate.offered()).toBe(false);
    expect(errors).toEqual([
      "[boot] guardian account contracts NOT verified: unexpected TypeError: a bug in the check",
    ]);
    expect(opsLines).toEqual([off({ level: "error", severity: "CRITICAL", code: "unexpected" })]);
    gate.stop();
  });

  test("no ops line holds an address or a hash", async () => {
    codes.set(T.multiSend141.toLowerCase(), undefined);
    const gate = startAccountGate({ check, chainId: CHAIN_ID });
    await gate.firstCheck;
    gate.stop();
    expect(opsLines).toHaveLength(1);
    expect(JSON.stringify(opsLines)).not.toMatch(/0x/i);
  });

  test("stop ends the retry", async () => {
    nodeAnswers = false;
    const gate = startAccountGate({ check, chainId: CHAIN_ID });
    await gate.firstCheck;
    gate.stop();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(check).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
