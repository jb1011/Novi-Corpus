/**
 * Whether this process offers the company's pot: one live flag, turned on only when the start-up
 * check of the seven contracts resolves (Rulings R1 and R11). Any error turns the pot off and only
 * the pot, and every failed check is tried again: a node that could not be read once a minute, a
 * mismatch and any other error every ten minutes. The flag still turns on only through a check in
 * which all seven hashes verify. The server itself boots in every case, so the check is never
 * awaited by it. A process told to keep the pot off (`LEGAL_BODY_POT=off`) runs no check at all.
 *
 * The gate writes its console boot lines (they name contracts, addresses and hashes) and one ops
 * line per outcome (ids, numbers and codes only): a mismatch or another error is CRITICAL at once,
 * a node that cannot be read from the fifth failed read in a row. CRITICAL ops lines are what the
 * API's forwarder posts to the alert channel.
 *
 * Fake timers and a check whose answers the test sets; no chain.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PotContractsNotVerifiedError } from "../../src/adapters/arc/safePotChain";
import {
  POT_CONTRACTS_RETRY_MS,
  POT_CONTRACTS_SLOW_RETRY_MS,
  POT_UNREADABLE_CRITICAL_FROM,
  potGateOff,
  startPotContractsGate,
} from "../../src/legalBody/potOffer";
import { alertOf } from "../../src/observability/criticalAlerts";
import { setOpsLineTap } from "../../src/observability/opsLog";

const SECOND = 1_000;
const MINUTE = 60_000;

const unreadable = () =>
  new PotContractsNotVerifiedError({
    reason: "unreadable",
    contract: "allowanceModule",
    address: "0xAA46724893dedD72658219405185Fb0Fc91e091C",
    cause: new Error("the node did not answer"),
  });
const mismatch = () =>
  new PotContractsNotVerifiedError({
    reason: "mismatch",
    contract: "safeSingleton",
    address: "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762",
    expected: `0x${"b1".repeat(32)}`,
    actual: `0x${"00".repeat(32)}`,
  });

const VERIFIED = (chainId: number) =>
  `[boot] pot contracts verified on-chain: 7 code hashes on chain ${chainId}`;

const MISMATCH_OFF = { level: "error", severity: "CRITICAL", code: "mismatch" };
const UNEXPECTED_OFF = { level: "error", severity: "CRITICAL", code: "unexpected" };
const unreadableOff = (consecutive: number) =>
  consecutive >= 5
    ? { level: "error", severity: "CRITICAL", code: "unreadable", consecutive }
    : { level: "warn", code: "unreadable", consecutive };

let lines: { level: "info" | "error"; line: string }[];
const log = (level: "info" | "error", line: string) => {
  lines.push({ level, line });
};
let opsLines: { event: string; fields: Record<string, unknown> }[];
const ops = (event: string, fields: Record<string, unknown>) => {
  opsLines.push({ event, fields });
};
const off = (fields: Record<string, unknown>) => ({ event: "legal_body_pot_off", fields });
const on = (afterFailures: number) => ({
  event: "legal_body_pot_on",
  fields: { level: "info", afterFailures },
});

beforeEach(() => {
  vi.useFakeTimers();
  lines = [];
  opsLines = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the pot's flag", () => {
  test("a node that could not be read is tried again once a minute, anything else every ten minutes; the fifth failed read in a row is CRITICAL", () => {
    expect(POT_CONTRACTS_RETRY_MS).toBe(MINUTE);
    expect(POT_CONTRACTS_SLOW_RETRY_MS).toBe(10 * MINUTE);
    expect(POT_UNREADABLE_CRITICAL_FROM).toBe(5);
  });

  test("off until the check resolves, then on, with the verified line and one on line", async () => {
    let resolve: () => void = () => {};
    const check = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    const gate = startPotContractsGate({ check, chainId: 5_042_002, log, ops });
    // Off while the check is on its way: the flag is set only when it resolves.
    expect(gate.offered()).toBe(false);
    expect(opsLines).toEqual([]);
    resolve();
    await gate.firstCheck;
    expect(gate.offered()).toBe(true);
    expect(lines).toEqual([{ level: "info", line: VERIFIED(5_042_002) }]);
    expect(opsLines).toEqual([on(0)]);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(check).toHaveBeenCalledTimes(1);
  });

  test("a mismatch: off, the loud boot line, one CRITICAL line; tried again ten minutes later, and on once a check resolves", async () => {
    const check = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(mismatch())
      .mockResolvedValue(undefined);
    const gate = startPotContractsGate({ check, chainId: 5_042_002, log, ops });
    await gate.firstCheck;
    expect(gate.offered()).toBe(false);
    expect(lines).toEqual([
      { level: "error", line: `[boot] pot contracts NOT verified: ${mismatch().message}` },
    ]);
    expect(lines[0]?.line).toMatch(/^\[boot\] pot contracts NOT verified: mismatch: /);
    expect(opsLines).toEqual([off(MISMATCH_OFF)]);
    // No check at 9 minutes 59 seconds.
    await vi.advanceTimersByTimeAsync(10 * MINUTE - SECOND);
    expect(check).toHaveBeenCalledTimes(1);
    expect(gate.offered()).toBe(false);
    // One at 10 minutes, and it resolves.
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(check).toHaveBeenCalledTimes(2);
    expect(gate.offered()).toBe(true);
    expect(lines[1]).toEqual({ level: "info", line: VERIFIED(5_042_002) });
    expect(opsLines).toEqual([off(MISMATCH_OFF), on(1)]);
    // Once on, never tried again.
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(check).toHaveBeenCalledTimes(2);
  });

  test("a mismatch that lasts: one check every ten minutes, each its loud line and its CRITICAL line, and the pot stays off", async () => {
    const check = vi.fn(async () => {
      throw mismatch();
    });
    const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
    await gate.firstCheck;
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(check).toHaveBeenCalledTimes(7);
    expect(gate.offered()).toBe(false);
    expect(lines).toHaveLength(7);
    for (const l of lines) expect(l.level).toBe("error");
    expect(opsLines).toEqual(Array.from({ length: 7 }, () => off(MISMATCH_OFF)));
    gate.stop();
  });

  test("unreadable: off, then tried again once a minute, a warning each time, and on after a later resolve", async () => {
    let answers = 0;
    const check = vi.fn(async () => {
      answers += 1;
      if (answers <= 2) throw unreadable();
    });
    const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
    await gate.firstCheck;
    expect(gate.offered()).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);
    // Not before the minute.
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    expect(gate.offered()).toBe(false);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(check).toHaveBeenCalledTimes(3);
    expect(gate.offered()).toBe(true);
    expect(lines.map((l) => l.level)).toEqual(["error", "error", "info"]);
    expect(lines[0]?.line).toMatch(/^\[boot\] pot contracts NOT verified: unreadable: /);
    expect(lines[2]?.line).toBe(VERIFIED(5_042));
    expect(opsLines).toEqual([off(unreadableOff(1)), off(unreadableOff(2)), on(2)]);
    // Once on, never tried again.
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(check).toHaveBeenCalledTimes(3);
  });

  test("unreadable, then a mismatch on the retry: the next check is ten minutes after the mismatch, not one minute; then it resolves and the flag turns on", async () => {
    const check = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(unreadable())
      .mockRejectedValueOnce(mismatch())
      .mockResolvedValue(undefined);
    const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
    await gate.firstCheck;
    await vi.advanceTimersByTimeAsync(MINUTE);
    // The retry a minute later found a mismatch.
    expect(check).toHaveBeenCalledTimes(2);
    expect(gate.offered()).toBe(false);
    // Not one minute after the mismatch, nor at 9 minutes 59 seconds after it.
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9 * MINUTE - 2 * SECOND);
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(check).toHaveBeenCalledTimes(2);
    expect(gate.offered()).toBe(false);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(check).toHaveBeenCalledTimes(3);
    expect(gate.offered()).toBe(true);
    expect(opsLines).toEqual([off(unreadableOff(1)), off(MISMATCH_OFF), on(2)]);
  });

  test("an error of another kind turns the pot off too, CRITICAL with the code unexpected, and is tried again after ten minutes: a check that throws at once, or a rejection that is not the named error", async () => {
    for (const check of [
      vi.fn((): Promise<void> => {
        throw new TypeError("a bug in the check");
      }),
      vi.fn(async (): Promise<void> => {
        throw new RangeError("another bug");
      }),
      vi.fn(async (): Promise<void> => {
        throw "not an error";
      }),
    ]) {
      lines = [];
      opsLines = [];
      const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
      await gate.firstCheck;
      expect(gate.offered()).toBe(false);
      expect(lines).toHaveLength(1);
      expect(lines[0]?.level).toBe("error");
      expect(lines[0]?.line).toMatch(/^\[boot\] pot contracts NOT verified: unexpected/);
      expect(opsLines).toEqual([off(UNEXPECTED_OFF)]);
      await vi.advanceTimersByTimeAsync(10 * MINUTE - SECOND);
      expect(check).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(SECOND);
      expect(check).toHaveBeenCalledTimes(2);
      expect(gate.offered()).toBe(false);
      expect(opsLines).toEqual([off(UNEXPECTED_OFF), off(UNEXPECTED_OFF)]);
      gate.stop();
    }
  });

  test("a node that cannot be read five times in a row: four warnings counting 1 to 4 and none CRITICAL, then CRITICAL from the fifth", async () => {
    const check = vi.fn(async () => {
      throw unreadable();
    });
    const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
    await gate.firstCheck;
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(check).toHaveBeenCalledTimes(6);
    expect(opsLines).toEqual([1, 2, 3, 4, 5, 6].map((n) => off(unreadableOff(n))));
    for (const l of opsLines.slice(0, 4)) {
      expect(l.fields.level).toBe("warn");
      expect(l.fields).not.toHaveProperty("severity");
    }
    expect(opsLines[4]?.fields).toEqual({
      level: "error",
      severity: "CRITICAL",
      code: "unreadable",
      consecutive: 5,
    });
    gate.stop();
  });

  test("the count is of failed reads in a row: a check that reaches the node starts it again, and the on line counts every failed check", async () => {
    const answers: (Error | undefined)[] = [
      unreadable(),
      unreadable(),
      unreadable(),
      unreadable(),
      mismatch(),
      unreadable(),
      unreadable(),
      unreadable(),
      unreadable(),
      unreadable(),
      undefined,
    ];
    const check = vi.fn(async () => {
      const next = answers.shift();
      if (next !== undefined) throw next;
    });
    const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
    await gate.firstCheck;
    // Four reads that failed, a minute apart; the mismatch at 4 minutes; ten minutes later five
    // more reads that failed, a minute apart; the check that resolves a minute after the last.
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 10 * MINUTE + 5 * MINUTE);
    expect(check).toHaveBeenCalledTimes(11);
    expect(gate.offered()).toBe(true);
    expect(opsLines).toEqual([
      off(unreadableOff(1)),
      off(unreadableOff(2)),
      off(unreadableOff(3)),
      off(unreadableOff(4)),
      off(MISMATCH_OFF),
      off(unreadableOff(1)),
      off(unreadableOff(2)),
      off(unreadableOff(3)),
      off(unreadableOff(4)),
      off(unreadableOff(5)),
      on(10),
    ]);
  });

  test("stop ends both kinds of retry: no check after it, no timer left, and the pot stays off", async () => {
    for (const err of [unreadable, mismatch, () => new TypeError("a bug")]) {
      const check = vi.fn(async () => {
        throw err();
      });
      const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
      await gate.firstCheck;
      expect(vi.getTimerCount()).toBe(1);
      gate.stop();
      await vi.advanceTimersByTimeAsync(60 * MINUTE);
      expect(check).toHaveBeenCalledTimes(1);
      expect(gate.offered()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  test("a check that fails after stop sets no timer", async () => {
    let reject: (e: unknown) => void = () => {};
    const check = vi.fn(
      () =>
        new Promise<void>((_, r) => {
          reject = r;
        }),
    );
    const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
    gate.stop();
    reject(mismatch());
    await gate.firstCheck;
    expect(vi.getTimerCount()).toBe(0);
    expect(gate.offered()).toBe(false);
  });

  test("firstCheck never rejects, whatever the check does", async () => {
    const gate = startPotContractsGate({
      check: async () => {
        throw mismatch();
      },
      chainId: 5_042,
      log,
      ops,
    });
    await expect(gate.firstCheck).resolves.toBeUndefined();
    gate.stop();
  });

  test("no ops line holds an address, a hash or the error's message: only the level, the severity, the code and the counts", async () => {
    const answers: unknown[] = [
      mismatch(),
      unreadable(),
      new TypeError(`a bug at 0x${"cd".repeat(20)} with the node did not answer`),
      undefined,
    ];
    const check = vi.fn(async () => {
      const next = answers.shift();
      if (next !== undefined) throw next;
    });
    const gate = startPotContractsGate({ check, chainId: 5_042, log, ops });
    await gate.firstCheck;
    await vi.advanceTimersByTimeAsync(10 * MINUTE + MINUTE + 10 * MINUTE);
    expect(gate.offered()).toBe(true);
    potGateOff({ log, ops });
    expect(opsLines).toHaveLength(5);
    for (const l of opsLines) {
      const text = JSON.stringify(l);
      expect(text).not.toMatch(/0x/i);
      expect(text).not.toMatch(/node did not answer|a bug|safeSingleton|allowanceModule|b1b1/);
      for (const [k, v] of Object.entries(l.fields)) {
        expect(["level", "severity", "code", "consecutive", "afterFailures"]).toContain(k);
        expect(typeof v === "number" || /^[a-zA-Z]{1,20}$/.test(String(v))).toBe(true);
      }
    }
    // The boot lines, on the console, still name what an operator needs.
    expect(lines[0]?.line).toContain("0x29fcB43b46531BcA003ddC8FCB67FFE91900C762");
  });

  test("the default log writes the verified line to the console and the NOT verified line as an error", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await startPotContractsGate({ check: async () => {}, chainId: 5_042, ops }).firstCheck;
    const failing = startPotContractsGate({
      check: async () => {
        throw mismatch();
      },
      chainId: 5_042,
      ops,
    });
    await failing.firstCheck;
    failing.stop();
    expect(info.mock.calls).toEqual([[VERIFIED(5_042)]]);
    expect(error.mock.calls).toEqual([
      [`[boot] pot contracts NOT verified: ${mismatch().message}`],
    ]);
  });

  test("the default ops writer is the process's opsLog: a mismatch reaches the alert channel's tap as one CRITICAL line; the setting's warning makes no alert", async () => {
    const printed: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    });
    const tapped: { event: string; fields: Readonly<Record<string, unknown>> }[] = [];
    setOpsLineTap((event, fields) => {
      tapped.push({ event, fields });
    });
    try {
      const gate = startPotContractsGate({
        check: async () => {
          throw mismatch();
        },
        chainId: 5_042,
        log,
      });
      await gate.firstCheck;
      gate.stop();
      potGateOff({ log });
    } finally {
      setOpsLineTap(undefined);
    }
    expect(tapped).toEqual([
      { event: "legal_body_pot_off", fields: MISMATCH_OFF },
      { event: "legal_body_pot_off", fields: { level: "warn", code: "setting" } },
    ]);
    const alert = alertOf("legal_body_pot_off", tapped[0]?.fields ?? {});
    expect(alert?.key).toBe("legal_body_pot_off|code=mismatch");
    expect(alert?.detail).toEqual({ code: "mismatch" });
    expect(alertOf("legal_body_pot_off", tapped[1]?.fields ?? {})).toBeUndefined();
    expect(printed.map((l) => JSON.parse(l).opslog)).toEqual([
      "legal_body_pot_off",
      "legal_body_pot_off",
    ]);
  });
});

describe("the pot kept off by the setting (LEGAL_BODY_POT=off)", () => {
  test("never offered, no check, no timer, firstCheck settles, one warning with the code setting and one boot line", async () => {
    const gate = potGateOff({ log, ops });
    expect(gate.offered()).toBe(false);
    await expect(gate.firstCheck).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(gate.offered()).toBe(false);
    expect(opsLines).toEqual([off({ level: "warn", code: "setting" })]);
    expect(lines).toEqual([
      {
        level: "info",
        line: "[boot] pot kept off by LEGAL_BODY_POT=off: its seven contracts are not checked",
      },
    ]);
    gate.stop();
    expect(gate.offered()).toBe(false);
    expect(opsLines).toHaveLength(1);
    expect(lines).toHaveLength(1);
  });

  test("its default log is the console", () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    potGateOff({ ops });
    expect(info.mock.calls).toEqual([
      ["[boot] pot kept off by LEGAL_BODY_POT=off: its seven contracts are not checked"],
    ]);
  });
});
