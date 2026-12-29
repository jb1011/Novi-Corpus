import { type Hex, keccak256 } from "viem";
import { describe, expect, test } from "vitest";
import { type CodePin, RECORD_CODE_PINS } from "../../src/record/codePins";
import { matchesPin } from "../../src/record/startChecks";

// No artifact is read here: this file also runs where the contracts are not built. That the pins
// are the code the contracts really deploy is proved in `startChecks.int.test.ts`.

describe("the pins of the frozen contracts", () => {
  test.each([
    {
      name: "TreasuryRecord",
      bytes: 12_661,
      hash: "0x35a8b6aa1311dd540029393a6dc0dad46e74ddc1416031bf66743e74f073837b",
    },
    {
      name: "CompanyRecord",
      bytes: 3_021,
      hash: "0x77217d0e9579d0323196bc003040a8f2d9472cf1c56c21903c22e6c0aef15b6c",
    },
    {
      name: "AgentReceiverFactory",
      bytes: 8_858,
      hash: "0x9dc92139b8e89c41ffebd8b324356abbeb454d356e4b97ac50dc1ae5fc792022",
    },
  ] as const)("$name", ({ name, bytes, hash }) => {
    const pin = RECORD_CODE_PINS[name];
    expect(pin.bytes).toBe(bytes);
    expect(pin.hash).toBe(hash);
    expect(pin.immutables.length).toBeGreaterThan(0);
    for (const { start, length } of pin.immutables) {
      expect(length).toBe(32);
      expect(start + length).toBeLessThanOrEqual(bytes);
    }
  });

  test("three contracts, no more", () => {
    expect(Object.keys(RECORD_CODE_PINS)).toEqual([
      "TreasuryRecord",
      "CompanyRecord",
      "AgentReceiverFactory",
    ]);
  });
});

/** A short runtime with two immutable places and a metadata trailer of solc's form. */
const HEAD = "6080604052";
const MIDDLE = "50565b";
const TAIL = "5b5ffdfe";
const EMPTY = "00".repeat(32);
const trailerOf = (digest: string) => `a2646970667358221220${digest}64736f6c63430008260033`;
const codeOf = (p: { first?: string; second?: string; digest?: string } = {}): Hex =>
  `0x${HEAD}${p.first ?? EMPTY}${MIDDLE}${p.second ?? EMPTY}${TAIL}${trailerOf(p.digest ?? "11".repeat(32))}`;
const PIN: CodePin = {
  bytes: 76,
  hash: keccak256(`0x${HEAD}${EMPTY}${MIDDLE}${EMPTY}${TAIL}`),
  immutables: [
    { start: 5, length: 32 },
    { start: 40, length: 32 },
  ],
};
/** `code` with the byte at `at` changed. */
const changedAt = (code: Hex, at: number): Hex => {
  const i = 2 + at * 2;
  const byte = Number.parseInt(code.slice(i, i + 2), 16) ^ 0xff;
  return `${code.slice(0, i)}${byte.toString(16).padStart(2, "0")}${code.slice(i + 2)}` as Hex;
};

describe("a code against its pin", () => {
  test("the build itself, its immutable places empty", () => {
    expect(matchesPin(codeOf(), PIN)).toBe(true);
  });

  test("a deployed code: only what the constructor wrote in the immutable places differs", () => {
    expect(matchesPin(codeOf({ first: "ab".repeat(32) }), PIN)).toBe(true);
    expect(matchesPin(codeOf({ first: "ab".repeat(32), second: "cd".repeat(32) }), PIN)).toBe(true);
  });

  test("another build of the same source: only the final metadata differs", () => {
    expect(matchesPin(codeOf({ digest: "22".repeat(32) }), PIN)).toBe(true);
  });

  test("the case of the hex does not count", () => {
    expect(matchesPin(codeOf().toUpperCase().replace("0X", "0x") as Hex, PIN)).toBe(true);
  });

  test("any other byte changed fails, the ones next to an immutable place included", () => {
    const inPlace = (at: number) =>
      PIN.immutables.some(({ start, length }) => at >= start && at < start + length);
    const others = Array.from({ length: PIN.bytes }, (_, at) => at).filter((at) => !inPlace(at));
    expect(others).toHaveLength(12);
    for (const at of others) expect(matchesPin(changedAt(codeOf(), at), PIN)).toBe(false);
  });

  test("a code one byte longer or shorter fails, and so does one that ends in a place", () => {
    const trailer = trailerOf("11".repeat(32));
    expect(matchesPin(`0x${HEAD}${EMPTY}${MIDDLE}${EMPTY}${TAIL}00${trailer}` as Hex, PIN)).toBe(
      false,
    );
    expect(
      matchesPin(`0x${HEAD}${EMPTY}${MIDDLE}${EMPTY}${TAIL.slice(2)}${trailer}` as Hex, PIN),
    ).toBe(false);
    expect(matchesPin(`0x${HEAD}${EMPTY.slice(20)}${trailer}` as Hex, PIN)).toBe(false);
  });

  test("no code at all fails", () => {
    expect(matchesPin(undefined, PIN)).toBe(false);
    expect(matchesPin("0x", PIN)).toBe(false);
  });
});
