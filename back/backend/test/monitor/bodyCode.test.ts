import {
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  type Hex,
  getAddress,
  keccak256,
} from "viem";
import { describe, expect, test } from "vitest";
import {
  ERC1967_IMPLEMENTATION_SLOT,
  STANDARD_PROXY_RUNTIMES,
} from "../../src/adapters/arc/legalBodyProxyCode";
import {
  BodyCodeLine,
  bodyCodeMismatchAlert,
  publicBodyCodeReader,
} from "../../src/monitor/bodyCode";

const FACTORY = getAddress("0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1");
const BODY = getAddress("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
const V1 = getAddress("0x00000000000000000000000000000000000000c1");
const V2 = getAddress("0x00000000000000000000000000000000000000c2");
const PROXY: Hex = `${STANDARD_PROXY_RUNTIMES[0]!}a2646970667358221220${"5a".repeat(32)}64736f6c63430008180033`;
const slotOf = (a: Address): Hex => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}`;

/** A client over one body: its recorded version, the versions' code, its runtime and its slot. */
function client(world: {
  versionOf?: bigint;
  runtime?: Hex;
  slot?: Hex;
  versionCount?: bigint | "reverts";
}) {
  const reads: string[] = [];
  const c = {
    getBlockNumber: async () => 1234n,
    readContract: async (p: {
      functionName: string;
      args?: readonly unknown[];
      blockNumber?: bigint;
    }) => {
      reads.push(`${p.functionName}@${p.blockNumber ?? "latest"}`);
      if (p.functionName === "versionCount") {
        if (world.versionCount === "reverts" || world.versionCount === undefined) {
          throw new ContractFunctionExecutionError(
            new ContractFunctionRevertedError({ abi: [], functionName: "versionCount" }),
            { abi: [], functionName: "versionCount" },
          );
        }
        return world.versionCount;
      }
      if (p.functionName === "versionOf") return world.versionOf ?? 1n;
      if (p.functionName === "versionInfo") return { implementation: p.args?.[0] === 2n ? V2 : V1 };
      throw new Error(`unexpected ${p.functionName}`);
    },
    getCode: async (p: { blockNumber?: bigint }) => {
      reads.push(`getCode@${p.blockNumber}`);
      return world.runtime ?? PROXY;
    },
    getStorageAt: async (p: { slot: Hex; blockNumber?: bigint }) => {
      expect(p.slot).toBe(ERC1967_IMPLEMENTATION_SLOT);
      reads.push(`getStorageAt@${p.blockNumber}`);
      return world.slot ?? slotOf(V1);
    },
  };
  return { client: c as never, reads };
}

describe("publicBodyCodeReader", () => {
  test("a standard proxy on its recorded version passes; every read is at the given block", async () => {
    const { client: c, reads } = client({});
    await expect(publicBodyCodeReader(c).check(FACTORY, BODY, 77n)).resolves.toEqual({
      kind: "ok",
    });
    expect(reads.sort()).toEqual(
      ["getCode@77", "getStorageAt@77", "versionInfo@77", "versionOf@77"].sort(),
    );
  });

  test("a body its factory records no version for: unrecorded, and nothing else is read", async () => {
    const { client: c, reads } = client({ versionOf: 0n });
    await expect(publicBodyCodeReader(c).check(FACTORY, BODY, 77n)).resolves.toEqual({
      kind: "unrecorded",
    });
    expect(reads).toEqual(["versionOf@77"]);
  });

  test("other runtime, and a slot naming another version's code, are faults with the recorded code", async () => {
    const minimal: Hex = `0x363d3d373d3d3d363d73${V1.slice(2)}5af43d82803e903d91602b57fd5bf3`;
    await expect(
      publicBodyCodeReader(client({ runtime: minimal }).client).check(FACTORY, BODY, 77n),
    ).resolves.toEqual({
      kind: "fault",
      fault: { check: "runtime", seen: keccak256(minimal) },
      version: 1n,
      recorded: V1,
    });
    await expect(
      publicBodyCodeReader(client({ versionOf: 2n, slot: slotOf(V1) }).client).check(
        FACTORY,
        BODY,
        77n,
      ),
    ).resolves.toMatchObject({
      kind: "fault",
      fault: { check: "implementation", seen: slotOf(V1) },
      version: 2n,
      recorded: V2,
    });
  });

  test("a factory's list of versions, once seen, is kept; a refused versionCount() is asked again", async () => {
    const listing = client({ versionCount: 3n });
    const reader = publicBodyCodeReader(listing.client);
    expect(await reader.listsVersions(FACTORY)).toBe(true);
    expect(await reader.listsVersions(FACTORY)).toBe(true);
    expect(listing.reads.filter((r) => r.startsWith("versionCount"))).toHaveLength(1);

    const fixed = client({ versionCount: "reverts" });
    const fixedReader = publicBodyCodeReader(fixed.client);
    expect(await fixedReader.listsVersions(FACTORY)).toBe(false);
    expect(await fixedReader.listsVersions(FACTORY)).toBe(false);
    expect(fixed.reads.filter((r) => r.startsWith("versionCount"))).toHaveLength(2);
  });
});

describe("BodyCodeLine", () => {
  test("the bodies pushed come first, in order and once, then the watched ones in turn", () => {
    const line = new BodyCodeLine();
    line.push("0xB");
    line.push("0xa");
    line.push("0xb");
    expect(line.take(["0xc", "0xd", "0xe"], 4)).toEqual(["0xb", "0xa", "0xc", "0xd"]);
    // The turn goes on where it stopped, and wraps.
    expect(line.take(["0xc", "0xd", "0xe"], 4)).toEqual(["0xe", "0xc", "0xd"]);
  });

  test("never more than asked, and nothing when nothing is watched or pushed", () => {
    const line = new BodyCodeLine();
    for (const b of ["0x1", "0x2", "0x3", "0x4", "0x5"]) line.push(b);
    expect(line.take([], 4)).toEqual(["0x1", "0x2", "0x3", "0x4"]);
    expect(line.take([], 4)).toEqual(["0x5"]);
    expect(line.take([], 4)).toEqual([]);
  });

  test("while anything is watched, one place stays for the turn: bodies that keep coming back cannot stop it", () => {
    const line = new BodyCodeLine();
    const failing = ["0x1", "0x2", "0x3", "0x4"];
    const watched = ["0xa", "0xb", "0xc"];
    const reached = new Set<string>();
    for (let tick = 0; tick < 3; tick++) {
      for (const b of failing) line.push(b);
      const taken = line.take(watched, 4);
      expect(taken).toHaveLength(4);
      for (const b of taken) if (watched.includes(b)) reached.add(b);
    }
    expect([...reached].sort()).toEqual(watched);
  });

  test("the turn goes on after the last body it reached, whatever the watch set gained or lost", () => {
    const line = new BodyCodeLine();
    expect(line.take(["0xa", "0xb", "0xc", "0xd"], 2)).toEqual(["0xa", "0xb"]);
    // 0xa left, 0xbb joined after 0xb: the turn goes on at 0xbb, then 0xc.
    expect(line.take(["0xb", "0xbb", "0xc", "0xd"], 2)).toEqual(["0xbb", "0xc"]);
  });

  test("a pushed body met again in the turn is taken once", () => {
    const line = new BodyCodeLine();
    line.push("0xc");
    expect(line.take(["0xc", "0xd"], 4)).toEqual(["0xc", "0xd"]);
  });
});

describe("bodyCodeMismatchAlert", () => {
  const found = {
    kind: "fault" as const,
    fault: { check: "runtime" as const, seen: `0x${"aa".repeat(32)}` as Hex },
    version: 1n,
    recorded: V1,
  };

  test("CRITICAL, about the body, with what was seen and what is recorded", () => {
    const alert = bodyCodeMismatchAlert({
      body: BODY,
      factory: FACTORY,
      found,
      blockNumber: 9n,
      ts: 5,
    });
    expect(alert).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_code_mismatch",
      subject: BODY,
      ts: 5,
      detail: {
        body: BODY,
        factory: FACTORY,
        check: "runtime",
        version: "1",
        recorded: V1,
        block: "9",
      },
    });
    expect(JSON.parse(JSON.stringify(alert.detail))).toEqual(alert.detail);
  });

  test("the key holds the body, the check, what was seen and what is recorded, never the block or the clock", () => {
    const a = bodyCodeMismatchAlert({
      body: BODY,
      factory: FACTORY,
      found,
      blockNumber: 9n,
      ts: 5,
    });
    const later = bodyCodeMismatchAlert({
      body: BODY,
      factory: FACTORY,
      found,
      blockNumber: 99n,
      ts: 50,
    });
    expect(later.dedupKey).toBe(a.dedupKey);
    expect(a.dedupKey).toBe(a.dedupKey.toLowerCase());
    const other = bodyCodeMismatchAlert({
      body: BODY,
      factory: FACTORY,
      found: { ...found, fault: { check: "runtime", seen: `0x${"bb".repeat(32)}` } },
      blockNumber: 9n,
      ts: 5,
    });
    expect(other.dedupKey).not.toBe(a.dedupKey);
  });
});
