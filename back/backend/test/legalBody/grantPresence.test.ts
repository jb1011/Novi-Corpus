/**
 * The presence check before a grant is served for signature: the signal that binds World's proof
 * to one check of one grant, the two times, and the requests this process holds open with World.
 *
 * The worked example is written out by hand, byte for byte, as the manifest's golden vectors are:
 * a JS round trip would only prove the function agrees with itself. Its facts are the fixtures'
 * chain and factory, a made-up order (public id and manifest hash), grant `A` as number 1, version
 * 1, the fixtures' guardian, and a fixed nonce. Every value is made up; no answer of World is in
 * this file.
 */
import { hashSignal } from "@worldcoin/idkit-core";
import { type Hex, keccak256, stringToBytes } from "viem";
import { describe, expect, test } from "vitest";
import { buildGrant } from "../../src/legalBody/grant";
import {
  GRANT_PRESENCE_FAILURE_CODES,
  GRANT_PRESENCE_SIGNAL_SCHEMA,
  GRANT_PRESENCE_VALID_SECONDS,
  GrantPresenceRequests,
  type GrantPresenceSignalFacts,
  type PresenceOutcome,
  grantPresenceSignal,
  grantPresenceSignalText,
  newGrantPresenceNonce,
} from "../../src/legalBody/grantPresence";
import {
  GRANT_PRESENCE_REPLAYED,
  GRANT_PRESENCE_REQUEST_SECONDS,
} from "../../src/persistence/grantPresenceCheckRepository";
import { ANVIL_ACCOUNT_2, CHAIN_ID, FACTORY } from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";

/** Grant `A` as an order's first grant, version 1: its digest, written out. */
const GRANT_A_DIGEST = "0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1";

/** The worked example's facts: checksummed and upper-case where a caller may hold them so. */
const EXAMPLE: GrantPresenceSignalFacts = {
  chainId: CHAIN_ID,
  factory: FACTORY,
  publicId: "6f1c2a3b-4d5e-4f60-8a71-9b2c3d4e5f60",
  manifestHash: `0x${"5".repeat(64)}`,
  grantNumber: 1,
  grantVersion: 1,
  grantDigest: GRANT_A_DIGEST.toUpperCase().replace("0X", "0x") as Hex,
  guardian: ANVIL_ACCOUNT_2.address,
  nonce: "0x000102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D1E1F",
};

/** The JCS canonical form of the example's object: keys in code-unit order, no whitespace,
 *  addresses and hashes lower case. */
const EXAMPLE_TEXT =
  '{"chainId":31337,"factory":"0x00000000000000000000000000000000000fac70",' +
  '"grantDigest":"0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1",' +
  '"grantNumber":1,"grantVersion":1,"guardian":"0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc",' +
  '"manifestHash":"0x5555555555555555555555555555555555555555555555555555555555555555",' +
  '"nonce":"0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",' +
  '"publicId":"6f1c2a3b-4d5e-4f60-8a71-9b2c3d4e5f60","schema":"novi.grant-presence/1"}';

/** keccak256 of the UTF-8 bytes of `EXAMPLE_TEXT`. */
const EXAMPLE_SIGNAL = "0x6b2eaef468baba1149d3c70265e84211ec276b22deb95f7af600155557ddd398";

/** `hashSignal(EXAMPLE_SIGNAL)`: the 32 bytes hashed, shifted right by 8 bits. */
const EXAMPLE_SIGNAL_HASH = "0x00192cce14942258bd6fb413128a3dfd57458a2a4b1fdbd36aa85ebc1ceae52c";

describe("the signal", () => {
  test("the worked example: its facts, its canonical form, its signal and the hash World App proves", () => {
    // The example's facts are the fixtures' own.
    expect(buildGrant(A, { number: 1, version: 1 }).digest).toBe(GRANT_A_DIGEST);
    expect(ANVIL_ACCOUNT_2.address.toLowerCase()).toBe(
      "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc",
    );
    expect(GRANT_PRESENCE_SIGNAL_SCHEMA).toBe("novi.grant-presence/1");

    expect(grantPresenceSignalText(EXAMPLE)).toBe(EXAMPLE_TEXT);
    expect(keccak256(stringToBytes(EXAMPLE_TEXT))).toBe(EXAMPLE_SIGNAL);
    expect(grantPresenceSignal(EXAMPLE)).toBe(EXAMPLE_SIGNAL);
    // A `0x` string of 32 bytes: the package hashes it as bytes, not as text.
    expect(EXAMPLE_SIGNAL).toMatch(/^0x[0-9a-f]{64}$/);
    expect(hashSignal(EXAMPLE_SIGNAL)).toBe(EXAMPLE_SIGNAL_HASH);
    expect(hashSignal(EXAMPLE_SIGNAL)).not.toBe(
      hashSignal(new TextEncoder().encode(EXAMPLE_SIGNAL)),
    );
  });

  test("letter case is not information: the same facts in any case make the same signal", () => {
    const lower = {
      ...EXAMPLE,
      factory: EXAMPLE.factory.toLowerCase(),
      grantDigest: EXAMPLE.grantDigest.toLowerCase(),
      guardian: EXAMPLE.guardian.toLowerCase(),
      nonce: EXAMPLE.nonce.toLowerCase(),
    } as GrantPresenceSignalFacts;
    expect(grantPresenceSignal(lower)).toBe(EXAMPLE_SIGNAL);
  });

  test("each fact is bound: changing any one changes the signal", () => {
    const changed: Partial<GrantPresenceSignalFacts>[] = [
      { chainId: CHAIN_ID + 1 },
      { factory: "0x00000000000000000000000000000000000fac71" },
      { publicId: "6f1c2a3b-4d5e-4f60-8a71-9b2c3d4e5f61" },
      { manifestHash: `0x${"6".repeat(64)}` },
      { grantNumber: 2 },
      { grantVersion: 2 },
      { grantDigest: `0x${"7".repeat(64)}` },
      { guardian: "0x90F79bf6EB2c4f870365E785982E1f101E93b906" },
      { nonce: `0x${"0f".repeat(32)}` },
    ];
    const signals = new Set(changed.map((c) => grantPresenceSignal({ ...EXAMPLE, ...c })));
    expect(signals.size).toBe(changed.length);
    expect(signals.has(EXAMPLE_SIGNAL)).toBe(false);
  });

  test("facts no check can hold are refused, never hashed", () => {
    const bad: Partial<GrantPresenceSignalFacts>[] = [
      { chainId: 0 },
      { chainId: 1.5 },
      { factory: "0x1234" as GrantPresenceSignalFacts["factory"] },
      { guardian: "not an address" as unknown as GrantPresenceSignalFacts["guardian"] },
      { publicId: "" },
      { manifestHash: "0x55" },
      { grantNumber: 0 },
      { grantVersion: -1 },
      { grantDigest: `0x${"g".repeat(64)}` as Hex },
      { nonce: `0x${"00".repeat(31)}` },
    ];
    for (const b of bad)
      expect(() => grantPresenceSignal({ ...EXAMPLE, ...b }), JSON.stringify(b)).toThrow();
  });

  test("a nonce is 32 random bytes, lower-case hex, new each time", () => {
    const nonces = new Set(Array.from({ length: 20 }, () => newGrantPresenceNonce()));
    expect(nonces.size).toBe(20);
    for (const nonce of nonces) expect(nonce).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe("the times and the codes", () => {
  test("a request lives 300 seconds; a passed check is good for 900", () => {
    expect(GRANT_PRESENCE_REQUEST_SECONDS).toBe(300);
    expect(GRANT_PRESENCE_VALID_SECONDS).toBe(900);
  });

  test("a failed check carries one of nine codes, the clash at the table's UNIQUE among them", () => {
    expect(GRANT_PRESENCE_FAILURE_CODES).toEqual([
      "presence_not_approved",
      "presence_verify_failed",
      "presence_wrong_environment",
      "presence_other_session",
      "presence_signal_mismatch",
      "presence_not_completed",
      "presence_credential_not_accepted",
      "presence_replayed",
      "presence_request_lost",
    ]);
    expect(GRANT_PRESENCE_FAILURE_CODES).toContain(GRANT_PRESENCE_REPLAYED);
  });
});

describe("the requests this process holds", () => {
  /** A completion the test settles by hand. */
  function deferred() {
    let resolve: (v: PresenceOutcome) => void = () => {};
    let reject: (e: unknown) => void = () => {};
    const promise = new Promise<PresenceOutcome>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  const T = 1_800_000_000;
  const CONNECTOR = "https://world.org/verify?t=wld&i=example";

  test("a held request reads its link and its end, and World's answer once it came, with the second it came at", async () => {
    let clock = T * 1000;
    const requests = new GrantPresenceRequests();
    const completion = deferred();
    requests.hold(
      "c1",
      { connectorURI: CONNECTOR, completion: completion.promise },
      T + 300,
      () => clock,
    );
    expect(requests.peek("c1")).toEqual({
      connectorURI: CONNECTOR,
      expiresAt: T + 300,
      answer: null,
    });
    clock += 42_000;
    completion.resolve({ success: true, result: { made: "up" } });
    await Promise.resolve();
    await Promise.resolve();
    expect(requests.peek("c1")).toEqual({
      connectorURI: CONNECTOR,
      expiresAt: T + 300,
      answer: { outcome: { success: true, result: { made: "up" } }, atSec: T + 42 },
    });
    requests.drop("c1");
    expect(requests.peek("c1")).toBeUndefined();
    expect(requests.peek("never held")).toBeUndefined();
  });

  test("a completion that rejects is held as World's failure, and never thrown", async () => {
    const requests = new GrantPresenceRequests();
    const completion = deferred();
    requests.hold(
      "c1",
      { connectorURI: CONNECTOR, completion: completion.promise },
      T + 300,
      () => T * 1000,
    );
    completion.reject(new Error("bridge closed"));
    await Promise.resolve();
    await Promise.resolve();
    expect(requests.peek("c1")?.answer?.outcome.success).toBe(false);
  });

  test("a request held past its end by as long again as its life is forgotten at the next hold", () => {
    let clock = T * 1000;
    const requests = new GrantPresenceRequests();
    const open = () => ({ connectorURI: CONNECTOR, completion: deferred().promise });
    requests.hold("old", open(), T + 300, () => clock);
    clock = (T + 599) * 1000;
    requests.hold("second", open(), T + 899, () => clock);
    expect(requests.peek("old")).toBeDefined();
    clock = (T + 600) * 1000;
    requests.hold("third", open(), T + 900, () => clock);
    expect(requests.peek("old")).toBeUndefined();
    expect(requests.peek("second")).toBeDefined();
    expect(requests.peek("third")).toBeDefined();
  });
});
