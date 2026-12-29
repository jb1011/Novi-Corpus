import { type Hex, keccak256, toHex } from "viem";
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
      hash: "0x5dfa74822407c9eeea4ab94a4cee37196260202c098fecef659db3cc7bc78c0a",
    },
  ] as const)("$name", ({ name, bytes, hash }) => {
    const pin = RECORD_CODE_PINS[name];
    expect(pin.bytes).toBe(bytes);
    expect(pin.hash).toBe(hash);
    expect(pin.immutables.length).toBeGreaterThan(0);
    for (const { start, length } of [...pin.immutables.flat(), ...pin.embeddedMetadata]) {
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

  test("only the creator holds the source hash of another contract, in one place", () => {
    expect(RECORD_CODE_PINS.TreasuryRecord.embeddedMetadata).toEqual([]);
    expect(RECORD_CODE_PINS.CompanyRecord.embeddedMetadata).toEqual([]);
    expect(RECORD_CODE_PINS.AgentReceiverFactory.embeddedMetadata).toEqual([
      { start: 8_815, length: 32 },
    ]);
  });
});

/**
 * A short runtime with two immutables, each in one place. It ends with the metadata of a contract
 * it creates, as the creation code it holds does, and then its own. Both are of solc's form.
 */
const HEAD = "6080604052";
const MIDDLE = "50565b";
const TAIL = "5b5ffdfe";
const EMPTY = "00".repeat(32);
const metadataOf = (sourceHash: string) =>
  `a2646970667358221220${sourceHash}64736f6c63430008260033`;
const INNER = metadataOf("33".repeat(32));
const OWN = metadataOf("11".repeat(32));
const codeOf = (
  p: { first?: string; second?: string; tail?: string; inner?: string; own?: string } = {},
): Hex =>
  `0x${HEAD}${p.first ?? EMPTY}${MIDDLE}${p.second ?? EMPTY}${p.tail ?? TAIL}${p.inner ?? INNER}${p.own ?? OWN}`;
const PIN: CodePin = {
  bytes: 129,
  hash: keccak256(`0x${HEAD}${EMPTY}${MIDDLE}${EMPTY}${TAIL}${metadataOf(EMPTY)}`),
  immutables: [[{ start: 5, length: 32 }], [{ start: 40, length: 32 }]],
  embeddedMetadata: [{ start: 86, length: 32 }],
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
    expect(matchesPin(codeOf({ own: metadataOf("22".repeat(32)) }), PIN)).toBe(true);
  });

  test("another build of the contract it creates: only the 32 bytes of its source hash differ", () => {
    expect(matchesPin(codeOf({ inner: metadataOf("44".repeat(32)) }), PIN)).toBe(true);
    expect(matchesPin(changedAt(codeOf(), 86), PIN)).toBe(true);
    expect(matchesPin(changedAt(codeOf(), 117), PIN)).toBe(true);
    // One byte on either side of them.
    expect(matchesPin(changedAt(codeOf(), 85), PIN)).toBe(false);
    expect(matchesPin(changedAt(codeOf(), 118), PIN)).toBe(false);
  });

  test("the case of the hex does not count", () => {
    expect(matchesPin(codeOf().toUpperCase().replace("0X", "0x") as Hex, PIN)).toBe(true);
  });

  test("any other byte changed fails, the ones next to a blanked place included", () => {
    const blanked = [...PIN.immutables.flat(), ...PIN.embeddedMetadata];
    const others = Array.from({ length: PIN.bytes }, (_, at) => at).filter(
      (at) => !blanked.some(({ start, length }) => at >= start && at < start + length),
    );
    expect(others).toHaveLength(33);
    for (const at of others) expect(matchesPin(changedAt(codeOf(), at), PIN)).toBe(false);
  });

  test("a code one byte longer or shorter fails, and so does one that ends in a place", () => {
    expect(matchesPin(codeOf({ tail: `${TAIL}00` }), PIN)).toBe(false);
    expect(matchesPin(codeOf({ tail: TAIL.slice(2) }), PIN)).toBe(false);
    expect(matchesPin(`0x${HEAD}${EMPTY.slice(20)}${OWN}`, PIN)).toBe(false);
  });

  test("no code at all fails", () => {
    expect(matchesPin(undefined, PIN)).toBe(false);
    expect(matchesPin("0x", PIN)).toBe(false);
  });
});

describe("one immutable in several places", () => {
  /** Where the Treasury Record keeps its legal body factory. */
  const FACTORY_PLACES = [1_558, 3_826, 9_262, 10_231];
  const real = RECORD_CODE_PINS.TreasuryRecord;
  /** A code of the Treasury Record's length and places, every other byte an `fe`. */
  const filler = Buffer.alloc(real.bytes, 0xfe);
  for (const { start, length } of real.immutables.flat()) filler.fill(0, start, start + length);
  const pin: CodePin = { ...real, hash: keccak256(toHex(filler)) };
  /** That code with the word of `bytes[i]` repeated in the factory's place `i`. */
  const withFactories = (bytes: number[]): Hex => {
    const code = Buffer.from(filler);
    FACTORY_PLACES.forEach((start, i) => code.fill(bytes[i]!, start, start + 32));
    return `${toHex(code)}${OWN}`;
  };

  test("the Treasury Record keeps its factory in four places, listed together", () => {
    expect(real.immutables).toContainEqual(FACTORY_PLACES.map((start) => ({ start, length: 32 })));
  });

  test("the same value in the four passes; another in any one of them fails", () => {
    expect(matchesPin(withFactories([0xaa, 0xaa, 0xaa, 0xaa]), pin)).toBe(true);
    for (const i of [0, 1, 2, 3]) {
      const bytes = [0xaa, 0xaa, 0xaa, 0xaa];
      bytes[i] = 0xbb;
      expect(matchesPin(withFactories(bytes), pin)).toBe(false);
    }
  });
});
