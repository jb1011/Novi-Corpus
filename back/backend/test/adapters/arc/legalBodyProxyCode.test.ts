import { type Hex, getAddress, keccak256 } from "viem";
import { describe, expect, test } from "vitest";
import {
  ERC1967_IMPLEMENTATION_SLOT,
  STANDARD_PROXY_RUNTIMES,
  bodyCodeFault,
  implementationInSlot,
  isStandardProxyRuntime,
  withoutMetadataTrailer,
} from "../../../src/adapters/arc/legalBodyProxyCode";

/** The pinned 80 bytes of the solc 0.8.24 build, without `0x`. */
const PIN = STANDARD_PROXY_RUNTIMES[0]!.slice(2);
/**
 * The full runtime of OpenZeppelin's ERC1967Proxy v5.1.0 from a clean build of the repo with solc
 * 0.8.24 (paris, optimizer 200, via IR), the build of the factory on Arc testnet: the pinned 80
 * bytes and a 53-byte metadata trailer.
 */
const REAL_RUNTIME: Hex = `0x${PIN}a2646970667358221220298b2f014fa60a20c28887c2d118d7e0514fa1ff4b6c9304e072e013a54cc73764736f6c63430008180033`;
/** The pinned 81 bytes of the solc 0.8.38 build, without `0x`. */
const PIN_0838 = STANDARD_PROXY_RUNTIMES[1]!.slice(2);
/**
 * The same proxy from a build of the repo with solc 0.8.38 (paris, optimizer 200, via IR), from
 * `back/out/ERC1967Proxy.sol/ERC1967Proxy.json`: the pinned 81 bytes and a 53-byte trailer.
 */
const REAL_RUNTIME_0838: Hex = `0x${PIN_0838}a2646970667358221220f487a877d8ac7b85c2e11795ae497b0e41ecf111b7188a6648991a72c3f4946064736f6c63430008260033`;
/** The same code with the trailer of another build: another hash of the settings. */
const OTHER_BUILD: Hex = `0x${PIN}a2646970667358221220${"ab".repeat(32)}64736f6c63430008180033`;
/** An EIP-1167 minimal proxy to 0x…c2e8, the code of a body of a factory of fixed copies. */
const MINIMAL_PROXY: Hex =
  "0x363d3d373d3d3d363d73c2e89abf562f2eb366e4dde42325af16eef542a65af43d82803e903d91602b57fd5bf3";

describe("the pinned proxy code", () => {
  test("is 80 bytes and reads the implementation slot", () => {
    expect(PIN.length).toBe(160);
    expect(PIN).toContain(ERC1967_IMPLEMENTATION_SLOT.slice(2));
  });

  test("the real runtime, its 53-byte trailer cut, is the pin", () => {
    expect((REAL_RUNTIME.length - 2) / 2).toBe(133);
    expect(withoutMetadataTrailer(REAL_RUNTIME)).toBe(`0x${PIN}`);
    expect(isStandardProxyRuntime(REAL_RUNTIME)).toBe(true);
  });

  test("two entries: the 0.8.24 build first, kept, and the 0.8.38 build, 81 bytes, reading the same slot", () => {
    expect(STANDARD_PROXY_RUNTIMES).toHaveLength(2);
    expect(PIN_0838.length).toBe(162);
    expect(PIN_0838).toContain(ERC1967_IMPLEMENTATION_SLOT.slice(2));
    expect(PIN_0838).not.toBe(PIN);
  });

  test("the 0.8.38 runtime, its 53-byte trailer cut, is the second entry", () => {
    expect((REAL_RUNTIME_0838.length - 2) / 2).toBe(134);
    expect(withoutMetadataTrailer(REAL_RUNTIME_0838)).toBe(`0x${PIN_0838}`);
    expect(isStandardProxyRuntime(REAL_RUNTIME_0838)).toBe(true);
  });

  test("another build's trailer passes: only the hash of the settings differs", () => {
    expect(isStandardProxyRuntime(OTHER_BUILD)).toBe(true);
    expect(
      isStandardProxyRuntime(
        `0x${PIN_0838}a2646970667358221220${"ab".repeat(32)}64736f6c63430008260033`,
      ),
    ).toBe(true);
  });

  test("the comparison ignores the case of the hex", () => {
    expect(isStandardProxyRuntime(REAL_RUNTIME.toUpperCase().replace("0X", "0x") as Hex)).toBe(
      true,
    );
  });

  test("one changed byte of code fails", () => {
    // The final INVALID (fe) of the proxy becomes STOP (00).
    const changed = REAL_RUNTIME.replace("fdfea264", "fd00a264") as Hex;
    expect(changed).not.toBe(REAL_RUNTIME);
    expect(isStandardProxyRuntime(changed)).toBe(false);
    const changed0838 = REAL_RUNTIME_0838.replace("fdfea264", "fd00a264") as Hex;
    expect(changed0838).not.toBe(REAL_RUNTIME_0838);
    expect(isStandardProxyRuntime(changed0838)).toBe(false);
  });

  test("an EIP-1167 copy, the code of a fixed-copy body, fails", () => {
    expect(isStandardProxyRuntime(MINIMAL_PROXY)).toBe(false);
  });

  test("no code, too little code, and a trailer longer than the code all fail", () => {
    expect(isStandardProxyRuntime(undefined)).toBe(false);
    expect(isStandardProxyRuntime("0x")).toBe(false);
    expect(isStandardProxyRuntime("0x00")).toBe(false);
    expect(withoutMetadataTrailer("0x0033")).toBeUndefined();
    // The length field announces a trailer longer than everything before it.
    expect(withoutMetadataTrailer(`0x${PIN}ffff`)).toBeUndefined();
    expect(isStandardProxyRuntime(`0x${PIN}ffff`)).toBe(false);
  });

  test("code that is not hex, wholly or in part, or of an odd length, is refused", () => {
    expect(withoutMetadataTrailer(`0x${PIN}zzzz` as Hex)).toBeUndefined();
    expect(withoutMetadataTrailer(`0x${PIN}00zz` as Hex)).toBeUndefined();
    expect(withoutMetadataTrailer(`${REAL_RUNTIME}0` as Hex)).toBeUndefined();
  });

  test("the pin with no trailer at all fails: its last two bytes are code, not a length", () => {
    expect(isStandardProxyRuntime(`0x${PIN}`)).toBe(false);
    expect(isStandardProxyRuntime(`0x${PIN_0838}`)).toBe(false);
  });
});

describe("implementationInSlot", () => {
  const IMPL = getAddress("0xc2e89abf562f2eb366e4dde42325af16eef542a6");

  test("an address in the low 20 bytes", () => {
    expect(implementationInSlot(`0x${"0".repeat(24)}${IMPL.slice(2)}`)).toBe(IMPL);
  });

  test("an empty slot is the zero address", () => {
    expect(implementationInSlot(`0x${"0".repeat(64)}`)).toBe(
      "0x0000000000000000000000000000000000000000",
    );
  });

  test("a word with any of its upper 12 bytes set is not an address", () => {
    expect(implementationInSlot(`0x${"0".repeat(23)}1${IMPL.slice(2)}`)).toBeUndefined();
    expect(implementationInSlot(`0x${"ff".repeat(32)}`)).toBeUndefined();
  });

  test("a word longer than 32 bytes is not an address", () => {
    expect(implementationInSlot(`0x00${"0".repeat(64)}`)).toBeUndefined();
  });
});

describe("bodyCodeFault, the rule the statement and the monitor share", () => {
  const IMPL = getAddress("0xc2e89abf562f2eb366e4dde42325af16eef542a6");
  const OTHER = getAddress("0x00000000000000000000000000000000000000aa");
  const slotOf = (a: string): Hex => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}`;

  test("the standard proxy whose slot names the recorded code: no fault", () => {
    expect(bodyCodeFault(REAL_RUNTIME, slotOf(IMPL), IMPL)).toBeUndefined();
    expect(bodyCodeFault(OTHER_BUILD, slotOf(IMPL), IMPL)).toBeUndefined();
    expect(bodyCodeFault(REAL_RUNTIME_0838, slotOf(IMPL), IMPL)).toBeUndefined();
  });

  test("other runtime: a runtime fault, seen as the hash of the code read; checked before the slot", () => {
    expect(bodyCodeFault(MINIMAL_PROXY, slotOf(OTHER), IMPL)).toEqual({
      check: "runtime",
      seen: keccak256(MINIMAL_PROXY),
    });
    expect(bodyCodeFault(undefined, slotOf(IMPL), IMPL)).toEqual({ check: "runtime", seen: "0x" });
  });

  test("a slot that names other code, holds no address or was not read: an implementation fault, seen as the word", () => {
    expect(bodyCodeFault(REAL_RUNTIME, slotOf(OTHER), IMPL)).toEqual({
      check: "implementation",
      seen: slotOf(OTHER),
    });
    const notAnAddress = `0x${"ff".repeat(32)}` as Hex;
    expect(bodyCodeFault(REAL_RUNTIME, notAnAddress, IMPL)).toEqual({
      check: "implementation",
      seen: notAnAddress,
    });
    expect(bodyCodeFault(REAL_RUNTIME, undefined, IMPL)).toEqual({
      check: "implementation",
      seen: "0x",
    });
  });

  test("a slot's word is seen as 32 bytes: a short zero and the full zero word are one value", () => {
    const full = `0x${"0".repeat(64)}` as Hex;
    expect(bodyCodeFault(REAL_RUNTIME, "0x0", IMPL)?.seen).toBe(full);
    expect(bodyCodeFault(REAL_RUNTIME, full, IMPL)?.seen).toBe(full);
  });

  test("two different wrong codes are seen differently, so a change pages again", () => {
    const a = bodyCodeFault(MINIMAL_PROXY, undefined, IMPL);
    const b = bodyCodeFault(REAL_RUNTIME.replace("fdfea264", "fd00a264") as Hex, undefined, IMPL);
    expect(a?.seen).not.toBe(b?.seen);
  });
});
