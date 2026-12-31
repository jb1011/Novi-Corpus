import { type Address, type Hex, getAddress, pad, toEventSelector, toFunctionSelector } from "viem";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { legalBodyAbi, legalBodyFactoryAbi, noviControllerAbi } from "../../src/abis/generated";
import { LEGAL_BODY_GRANTED_SELECTORS, selectorRole } from "../../src/adapters/arc/bootVerify";
import type { BodyCodeFault } from "../../src/adapters/arc/legalBodyProxyCode";
import { type Alert, type AlertSink, buildAlertSink } from "../../src/monitor/alerts";
import type { BodyCodeReader } from "../../src/monitor/bodyCode";
import type {
  EntityLookup,
  LegalBodyRecord,
  MonitoredEntity,
} from "../../src/monitor/entityLookup";
import { EntityLookupError } from "../../src/monitor/errors";
import { DEFAULT_ADMIN_ROLE, WILDCARD_ROLE, beaconUpgradedEvent } from "../../src/monitor/events";
import {
  Monitor,
  type MonitorConfig,
  provedControllerDeploy,
  watchedLegalBodyFactories,
} from "../../src/monitor/monitor";
import type { LogQuery, MonitorRpc, RawLog } from "../../src/monitor/rpc";
import { type MonitorStore, SqliteMonitorStore } from "../../src/monitor/store";
import { ADDR, entity, makeLog, placeholderAddresses } from "./helpers";

const BASE_CFG: MonitorConfig = {
  controller: ADDR.controller,
  registry: ADDR.registry,
  factories: [ADDR.factory],
  beacons: [],
  legalBodyFactories: [],
  executor: ADDR.executor,
  pollMs: 30_000,
  grantTtlMs: 15 * 60_000,
  lookbackBlocks: 5000,
};

function collectingSink() {
  const alerts: Alert[] = [];
  const sink: AlertSink = {
    emit: async (a) => void alerts.push(a),
    deliverPending: async () => {},
  };
  return { sink, alerts };
}

function lookup(
  entities: MonitoredEntity[] = [entity()],
  legalBodies: LegalBodyRecord[] = [],
): EntityLookup {
  return { all: () => entities, legalBodies: () => legalBodies, close: () => {} };
}

function failingLookup(): EntityLookup {
  return {
    all: () => {
      throw new EntityLookupError("database is locked");
    },
    legalBodies: () => {
      throw new EntityLookupError("database is locked");
    },
    close: () => {},
  };
}

interface RpcStub extends MonitorRpc {
  queries: LogQuery[];
}

function rpcStub(over: {
  head?: bigint;
  logsFor?: (q: LogQuery) => RawLog[];
  failLogs?: boolean;
  blockTimestamp?: bigint;
  payout?: Address;
  read?: (p: Parameters<MonitorRpc["readContract"]>[0]) => Promise<unknown>;
}): RpcStub {
  const queries: LogQuery[] = [];
  return {
    queries,
    getBlockNumber: async () => over.head ?? 1000n,
    getLogs: async (q) => {
      queries.push(q);
      if (over.failLogs) throw new Error("requested range too large");
      return over.logsFor?.(q) ?? [];
    },
    getBlockTimestamp: async () => over.blockTimestamp ?? 1_700_000_000n,
    readContract: async (p) => (over.read ? over.read(p) : (over.payout ?? ADDR.operator)),
  };
}

function wildcardGrant(block: bigint, logIndex = 0): RawLog {
  return makeLog({
    abi: noviControllerAbi,
    eventName: "RoleGranted",
    args: { role: WILDCARD_ROLE, account: ADDR.helper, sender: ADDR.admin },
    address: ADDR.controller,
    blockNumber: block,
    transactionHash: `0x${"cd".repeat(32)}`,
    logIndex,
  });
}

describe("cold start", () => {
  test("scans back MONITOR_LOOKBACK_BLOCKS, never genesis", async () => {
    const rpc = rpcStub({ head: 57_731_006n });
    const store = SqliteMonitorStore.open(":memory:");
    const { sink } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    }).tick();

    expect(rpc.queries[0]?.fromBlock).toBe(57_726_006n);
    expect(store.getCursor()).toBe(57_731_006n);
  });
});

describe("chunked scanning", () => {
  test("a window over the RPC ceiling is issued as consecutive chunks", async () => {
    // 200k blocks behind head => 3 chunks at the 90k cap.
    const rpc = rpcStub({ head: 200_000n });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(0n);
    const { sink } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    }).tick();

    // Two queries per chunk here (own + registry metadata; no Transfer query would appear without
    // agentIds, but our fixture entity has one, so three).
    const ownQueries = rpc.queries.filter((q) => Array.isArray(q.address));
    expect(ownQueries.map((q) => [q.fromBlock, q.toBlock])).toEqual([
      [1n, 90_000n],
      [90_001n, 180_000n],
      [180_001n, 200_000n],
    ]);
    expect(store.getCursor()).toBe(200_000n);
  });

  test("the cursor advances per CHUNK, so a mid-window failure loses nothing", async () => {
    let call = 0;
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(0n);
    const rpc: MonitorRpc = {
      getBlockNumber: async () => 200_000n,
      getLogs: async (q) => {
        // Fail once the second chunk starts.
        if ((q.fromBlock as bigint) > 90_000n) throw new Error("RPC 502");
        call++;
        return [];
      },
      getBlockTimestamp: async () => 0n,
      readContract: async () => ADDR.operator,
    };
    const { sink } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    }).tick();
    expect(call).toBeGreaterThan(0);
    // First chunk committed; second did not, so the next tick re-reads from 90_001.
    expect(store.getCursor()).toBe(90_000n);
  });

  test("a REJECTED range halves the window so the next tick can make progress", async () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(0n);
    const seen: bigint[] = [];
    const rpc: MonitorRpc = {
      getBlockNumber: async () => 200_000n,
      getLogs: async (q) => {
        const width = (q.toBlock as bigint) - (q.fromBlock as bigint) + 1n;
        seen.push(width);
        if (width > 10_000n) throw new Error("Details: requested range too large");
        return [];
      },
      getBlockTimestamp: async () => 0n,
      readContract: async () => ADDR.operator,
    };
    const { sink } = collectingSink();
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    });

    // 90k -> 45k -> 22.5k -> 11.25k -> 5625: five ticks to find a window this endpoint serves.
    for (let i = 0; i < 5; i++) await monitor.tick();
    expect(monitor.logRange()).toBe(5625n);
    expect(seen.at(-1)).toBeLessThanOrEqual(10_000n);
    // Nothing was committed while the queries were rejected; the tick that finally found a
    // workable window then walked the whole backlog in 5625-block chunks.
    expect(store.getCursor()).toBe(200_000n);
    // Four shrink steps, three parallel queries each (own + registry metadata + registry transfer).
    expect(seen.filter((w) => w > 10_000n)).toHaveLength(12);
  });

  test("shrinking stops at the floor rather than spinning to zero", async () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(0n);
    const rpc: MonitorRpc = {
      getBlockNumber: async () => 200_000n,
      getLogs: async () => {
        throw new Error("requested range too large");
      },
      getBlockTimestamp: async () => 0n,
      readContract: async () => ADDR.operator,
    };
    const { sink } = collectingSink();
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    });
    for (let i = 0; i < 20; i++) await monitor.tick();
    expect(monitor.logRange()).toBe(1000n);
    expect(store.getCursor()).toBe(0n);
  });

  test("an ordinary RPC outage does NOT shrink the window", async () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(0n);
    const rpc: MonitorRpc = {
      getBlockNumber: async () => 200_000n,
      getLogs: async () => {
        throw new Error("ECONNRESET");
      },
      getBlockTimestamp: async () => 0n,
      readContract: async () => ADDR.operator,
    };
    const { sink } = collectingSink();
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    });
    await monitor.tick();
    await monitor.tick();
    expect(monitor.logRange()).toBe(90_000n);
  });

  test("no new blocks since the last tick issues no query at all", async () => {
    const rpc = rpcStub({ head: 1000n });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(1000n);
    const { sink } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    }).tick();
    expect(rpc.queries).toHaveLength(0);
  });

  test("a head-read failure is survived and leaves the cursor untouched", async () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(500n);
    const rpc: MonitorRpc = {
      getBlockNumber: async () => {
        throw new Error("ECONNRESET");
      },
      getLogs: async () => [],
      getBlockTimestamp: async () => 0n,
      readContract: async () => ADDR.operator,
    };
    const { sink } = collectingSink();
    await expect(
      new Monitor({ rpc, store, entities: lookup(), sink, cfg: BASE_CFG, log: () => {} }).tick(),
    ).resolves.toBeUndefined();
    expect(store.getCursor()).toBe(500n);
  });
});

describe("a node that limits the addresses in one getLogs", () => {
  // 65 watched addresses: the controller, one factory, one beacon, and a treasury plus a
  // LegalManager proxy for each of 31 entities.
  const TREASURIES = placeholderAddresses(31, "aa");
  const PROXIES = placeholderAddresses(31, "bb");
  const ENTITIES = TREASURIES.map((treasury, i) =>
    entity({
      idempotencyKey: `key-${i}`,
      publicId: `pub-${i}`,
      agentId: String(1000 + i),
      treasury,
      proxy: PROXIES[i]!,
    }),
  );
  const CFG: MonitorConfig = { ...BASE_CFG, beacons: [ADDR.beacon] };
  const REDUCED_REASON = "rpc rejected a small window: too many addresses in one query";

  /**
   * A node that refuses a getLogs carrying more than `maxAddresses` addresses, or (when set)
   * spanning more than `maxBlocks` blocks, and reports BOTH with the same range error.
   */
  function strictNode(p: { head: bigint; maxAddresses: number; maxBlocks?: bigint }) {
    const queries: LogQuery[] = [];
    const rpc: MonitorRpc = {
      getBlockNumber: async () => p.head,
      getLogs: async (q) => {
        queries.push(q);
        const addresses = Array.isArray(q.address) ? q.address.length : q.address ? 1 : 0;
        const blocks = q.toBlock - q.fromBlock + 1n;
        if (addresses > p.maxAddresses || (p.maxBlocks !== undefined && blocks > p.maxBlocks))
          throw new Error("requested range too large");
        return [];
      },
      getBlockTimestamp: async () => 0n,
      readContract: async () => ADDR.operator,
    };
    return { rpc, queries };
  }

  function watcher(rpc: MonitorRpc, store: MonitorStore) {
    const lines: { event: string; fields?: Record<string, unknown> }[] = [];
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(ENTITIES),
      sink: collectingSink().sink,
      cfg: CFG,
      log: (event, fields) => void lines.push({ event, fields }),
    });
    const named = (event: string) => lines.filter((l) => l.event === event);
    return { monitor, named };
  }

  const ownQueries = (queries: LogQuery[]) =>
    queries.filter((q) => Array.isArray(q.address)).map((q) => q.address as Address[]);

  test("at 20 addresses per query, 65 watched addresses are scanned on the FIRST tick", async () => {
    const { rpc, queries } = strictNode({ head: 999_300n, maxAddresses: 20 });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999_000n);
    const { monitor, named } = watcher(rpc, store);

    await monitor.tick();

    expect(store.getCursor()).toBe(999_300n);
    expect(named("monitor_address_chunk_reduced")).toHaveLength(0);
    expect(named("monitor_range_reduced")).toHaveLength(0);
    expect(monitor.logRange()).toBe(90_000n);
    expect(ownQueries(queries).map((a) => a.length)).toEqual([20, 20, 20, 5]);
    expect(named("monitor_scanned")[0]?.fields).toMatchObject({
      watched: 65,
      range: "90000",
      addressChunk: 20,
    });
  });

  test("a stricter node shrinks the ADDRESS chunk, not the block window, until a tick scans", async () => {
    const { rpc, queries } = strictNode({ head: 999_300n, maxAddresses: 8 });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999_000n);
    const { monitor, named } = watcher(rpc, store);
    const reduced = () => named("monitor_address_chunk_reduced").map((l) => l.fields);

    await monitor.tick();
    expect(reduced()).toEqual([{ addressChunk: 10, reason: REDUCED_REASON }]);
    expect(monitor.logRange()).toBe(90_000n);
    expect(store.getCursor()).toBe(999_000n);

    await monitor.tick();
    expect(reduced()).toEqual([
      { addressChunk: 10, reason: REDUCED_REASON },
      { addressChunk: 5, reason: REDUCED_REASON },
    ]);
    expect(monitor.logRange()).toBe(90_000n);
    expect(store.getCursor()).toBe(999_000n);

    const before = queries.length;
    await monitor.tick();
    expect(store.getCursor()).toBe(999_300n);
    expect(reduced()).toHaveLength(2);
    const scanned = ownQueries(queries.slice(before));
    for (const a of scanned) expect(a.length).toBeLessThanOrEqual(5);
    expect(new Set(scanned.flat()).size).toBe(65);
    expect(named("monitor_scanned")[0]?.fields).toMatchObject({ addressChunk: 5 });

    expect(named("monitor_range_reduced")).toHaveLength(0);
    expect(monitor.logRange()).toBe(90_000n);
  });

  test("a WIDE window refused for its range still shrinks the range and leaves the address chunk alone", async () => {
    // The measured node: 20 addresses at most, and 10,000 blocks at most.
    const { rpc, queries } = strictNode({ head: 200_000n, maxAddresses: 20, maxBlocks: 10_000n });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(0n);
    const { monitor, named } = watcher(rpc, store);

    // 90k -> 45k -> 22.5k -> 11.25k -> 5625: the fifth tick walks the backlog.
    for (let i = 0; i < 5; i++) await monitor.tick();

    expect(named("monitor_range_reduced").map((l) => l.fields?.range)).toEqual([
      "45000",
      "22500",
      "11250",
      "5625",
    ]);
    expect(monitor.logRange()).toBe(5625n);
    expect(store.getCursor()).toBe(200_000n);
    expect(named("monitor_address_chunk_reduced")).toHaveLength(0);
    for (const a of ownQueries(queries)) expect(a.length).toBeLessThanOrEqual(20);
    expect(named("monitor_scanned")[0]?.fields).toMatchObject({
      range: "5625",
      addressChunk: 20,
    });
  });

  test("an address chunk of 1 still refused on a small window is the floor, logged as an error", async () => {
    // Refuses every query, whatever it carries.
    const { rpc } = strictNode({ head: 999_300n, maxAddresses: 0 });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999_000n);
    const { monitor, named } = watcher(rpc, store);

    // 20 -> 10 -> 5 -> 2 -> 1, one step per tick, and the floor is not reported on the way down.
    for (let i = 0; i < 4; i++) await monitor.tick();
    expect(named("monitor_address_chunk_reduced").map((l) => l.fields?.addressChunk)).toEqual([
      10, 5, 2, 1,
    ]);
    expect(named("monitor_range_floor_reached")).toHaveLength(0);

    await monitor.tick();
    const floor = named("monitor_range_floor_reached");
    expect(floor).toHaveLength(1);
    expect(floor[0]?.fields).toMatchObject({
      level: "error",
      range: "90000",
      message: "requested range too large",
    });
    expect(named("monitor_address_chunk_reduced")).toHaveLength(4);
    expect(named("monitor_range_reduced")).toHaveLength(0);
    expect(monitor.logRange()).toBe(90_000n);
    expect(store.getCursor()).toBe(999_000n);
  });
});

describe("watch targets", () => {
  test("the configured factory's beacon is read once and then watched", async () => {
    const readBeacon = vi.fn(async () => ADDR.beacon);
    const rpc = rpcStub({ head: 1000n });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    const { sink } = collectingSink();
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      beaconSource: ADDR.factory,
      readBeacon,
      log: () => {},
    });
    await monitor.tick();
    await monitor.tick();
    expect(readBeacon).toHaveBeenCalledTimes(1);
    const own = rpc.queries.find((q) => Array.isArray(q.address))?.address as Address[];
    expect(own).toContain(ADDR.beacon);
    expect(own).toContain(ADDR.controller);
    expect(own).toContain(ADDR.factory);
    expect(own).toContain(ADDR.treasury);
    // PR 3: the LegalManager proxies. Until they were watched, the one governance path with a
    // timelock AND a guardian veto emitted its events into a monitor that was not looking.
    expect(own).toContain("0x8888888888888888888888888888888888888888");
  });

  test("a failed beacon read is RETRIED next tick rather than silently disabling rule 6", async () => {
    const readBeacon = vi
      .fn<(f: Address) => Promise<Address>>()
      .mockRejectedValueOnce(new Error("RPC down"))
      .mockResolvedValueOnce(ADDR.beacon);
    const rpc = rpcStub({ head: 1000n });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    const { sink } = collectingSink();
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      beaconSource: ADDR.factory,
      readBeacon,
      log: () => {},
    });
    await monitor.tick();
    await monitor.tick();
    expect(readBeacon).toHaveBeenCalledTimes(2);
  });
});

describe("entity lookup resilience", () => {
  test("a locked main DB does not stop the tick, and controller rules still fire", async () => {
    const rpc = rpcStub({ head: 1000n, logsFor: () => [wildcardGrant(1000n)] });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    const { sink, alerts } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: failingLookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    }).tick();
    expect(alerts.map((a) => a.rule)).toContain("controller_role_granted");
  });

  test("F4: a MID-RUN schema error keeps the last entity set — it does not blind the watch", async () => {
    // The startup case is fatal (`assertLookupSchema`, review F4): a monitor booted against a
    // database the API has not migrated must stop rather than scan blind. Mid-run is the opposite
    // situation and gets the opposite answer — a column that vanishes under a RUNNING monitor
    // means the file was replaced (a restore, a litestream recovery), the next tick reconnects,
    // and dropping every treasury and proxy in the meantime is exactly the blindness to avoid.
    let calls = 0;
    const entities: EntityLookup = {
      all: () => {
        if (calls++ === 0) return [entity()];
        throw new EntityLookupError("no such column: oa_manifest_pending_version", {
          schemaMismatch: true,
        });
      },
      legalBodies: () => [],
      close: () => {},
    };
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    const rpc = rpcStub({ head: 1000n });
    const monitor = new Monitor({
      rpc,
      store,
      entities,
      sink: collectingSink().sink,
      cfg: BASE_CFG,
      log: () => {},
    });

    await monitor.tick(); // the good read
    const afterFirst = rpc.queries.length;
    store.setCursor(999n); // give the second tick blocks to scan, so it really issues queries
    await monitor.tick(); // the schema error
    expect(calls).toBe(2);
    expect(rpc.queries.length).toBeGreaterThan(afterFirst);
    // The treasury the first tick learned is still being watched: it is in the address filter of
    // the SECOND tick's getLogs queries, which an empty entity set would have dropped.
    const own = rpc.queries
      .slice(afterFirst)
      .flatMap((q) => (Array.isArray(q.address) ? q.address : q.address ? [q.address] : []));
    expect(own.map((a) => a.toLowerCase())).toContain(ADDR.treasury.toLowerCase());
  });
});

describe("grant tracking and the TTL sweep", () => {
  let store: SqliteMonitorStore;
  beforeEach(() => {
    store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
  });

  test("a ceremony grant is stamped with the BLOCK time, not the observation time", async () => {
    const rpc = rpcStub({
      head: 1000n,
      logsFor: (q) => (Array.isArray(q.address) ? [wildcardGrant(1000n)] : []),
      blockTimestamp: 1_700_000_000n,
    });
    const { sink } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      // Observation clock is deliberately much later than the block clock.
      now: () => 9_999_999_999_999,
      log: () => {},
    }).tick();
    const [g] = store.listOpenGrants();
    expect(g?.grantedAtTs).toBe(1_700_000_000_000);
  });

  test("a grant older than the TTL pages on the very next tick", async () => {
    const rpc = rpcStub({
      head: 1000n,
      logsFor: (q) => (Array.isArray(q.address) ? [wildcardGrant(1000n)] : []),
      blockTimestamp: 1_700_000_000n,
    });
    const { sink, alerts } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      now: () => 1_700_000_000_000 + 16 * 60_000,
      log: () => {},
    }).tick();
    const ttl = alerts.filter((a) => a.rule === "controller_grant_ttl_exceeded");
    expect(ttl).toHaveLength(1);
    expect(ttl[0]?.severity).toBe("CRITICAL");
    expect(store.listOpenGrants()[0]?.alertedCount).toBe(1);
  });

  test("the same standing grant pages once per TTL interval, not once per tick", async () => {
    store.openGrant({
      role: WILDCARD_ROLE.toLowerCase(),
      account: ADDR.helper.toLowerCase(),
      grantedAtBlock: 1n,
      grantedAtTs: 0,
    });
    const rpc = rpcStub({ head: 1000n });
    const { sink, alerts } = collectingSink();
    let clock = 16 * 60_000;
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      now: () => clock,
      log: () => {},
    });
    await monitor.tick();
    await monitor.tick(); // same interval — silent
    clock = 31 * 60_000; // next interval — pages again
    await monitor.tick();
    expect(alerts.filter((a) => a.rule === "controller_grant_ttl_exceeded")).toHaveLength(2);
  });

  test("a revoke closes the row and ends the paging", async () => {
    const revoke = makeLog({
      abi: noviControllerAbi,
      eventName: "RoleRevoked",
      args: { role: WILDCARD_ROLE, account: ADDR.helper, sender: ADDR.admin },
      address: ADDR.controller,
      blockNumber: 1000n,
      logIndex: 1,
    });
    const rpc = rpcStub({
      head: 1000n,
      logsFor: (q) => (Array.isArray(q.address) ? [wildcardGrant(1000n), revoke] : []),
      blockTimestamp: 1_700_000_000n,
    });
    const { sink, alerts } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      now: () => 1_700_000_000_000 + 60 * 60_000,
      log: () => {},
    }).tick();
    expect(store.listOpenGrants()).toHaveLength(0);
    expect(alerts.filter((a) => a.rule === "controller_grant_ttl_exceeded")).toHaveLength(0);
  });
});

describe("TTL sweep: rows whose role became standing after they were opened", () => {
  // The live shape: a legal-body grant to the executor was stored while the monitor did not yet
  // count the legal-body roles as standing. The executor never revokes a standing grant, so unless
  // the sweep closes the row it pages CRITICAL once per TTL interval, forever.
  const LEGAL_BODY_ROLE = selectorRole(LEGAL_BODY_GRANTED_SELECTORS[0]!.selector).toLowerCase();
  const UNKNOWN_ROLE = pad(toFunctionSelector("function upgradeTo(address)"), {
    dir: "right",
    size: 32,
  }).toLowerCase();
  // Checksummed, as the monitor's config carries it; the store keeps accounts lowercased.
  const EXECUTOR = "0x00000000000000000000000000000000000e1E1E" as Address;
  const CFG: MonitorConfig = { ...BASE_CFG, executor: EXECUTOR };
  const TTL = BASE_CFG.grantTtlMs;

  let store: SqliteMonitorStore;
  beforeEach(() => {
    store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
  });

  function open(role: string, account: string, alertedCount = 0): void {
    store.openGrant({ role, account: account.toLowerCase(), grantedAtBlock: 1n, grantedAtTs: 0 });
    if (alertedCount > 0) store.setGrantAlertedCount(role, account, alertedCount);
  }

  function sweeper(now: number, over: { store?: MonitorStore; sink?: AlertSink } = {}) {
    const { sink, alerts } = collectingSink();
    const lines: { event: string; fields?: Record<string, unknown> }[] = [];
    const monitor = new Monitor({
      rpc: rpcStub({ head: 1000n }),
      store: over.store ?? store,
      entities: lookup(),
      sink: over.sink ?? sink,
      cfg: CFG,
      now: () => now,
      log: (event, fields) => void lines.push({ event, fields }),
    });
    const nowStanding = () => lines.filter((l) => l.event === "monitor_grant_now_standing");
    return { monitor, alerts, lines, nowStanding };
  }

  /** The store, with the named writes failing the way a full disk or a read-only remount does. */
  function failingWrites(methods: readonly (keyof MonitorStore)[]): MonitorStore {
    return new Proxy(store, {
      get(target, prop) {
        if ((methods as readonly (string | symbol)[]).includes(prop))
          return () => {
            throw new Error("attempt to write a readonly database");
          };
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  test("a legal-body role held by the executor is closed by the sweep, with no page", async () => {
    open(LEGAL_BODY_ROLE, EXECUTOR, 24); // it has already paged for 24 intervals
    const { monitor, alerts, nowStanding } = sweeper(30 * TTL);
    await monitor.tick();
    await monitor.tick();
    expect(store.listOpenGrants()).toHaveLength(0);
    // Nothing that pages. The one alert is the INFO record of the close, emitted once.
    expect(alerts).toEqual([
      {
        severity: "INFO",
        rule: "controller_grant_now_standing",
        subject: ADDR.controller,
        detail: {
          role: LEGAL_BODY_ROLE,
          roleLabel: "LegalBodyFactory.createLegalBody",
          account: EXECUTOR.toLowerCase(),
        },
        ts: 30 * TTL,
        dedupKey: `controller_grant_now_standing:${LEGAL_BODY_ROLE}:${EXECUTOR.toLowerCase()}`,
      },
    ]);
    // One trail line, not one per tick: the row is gone after the first sweep.
    expect(nowStanding()).toEqual([
      {
        event: "monitor_grant_now_standing",
        fields: { role: LEGAL_BODY_ROLE, account: EXECUTOR.toLowerCase() },
      },
    ]);
  });

  test("the close is recorded as an INFO alert, and nothing about it reaches the webhook", async () => {
    open(LEGAL_BODY_ROLE, EXECUTOR, 24);
    open(LEGAL_BODY_ROLE, ADDR.attacker); // the control: this one must reach the webhook
    const paged: { severity: string; rule: string }[] = [];
    const sink = buildAlertSink({
      store,
      webhookUrl: "http://webhook.invalid/x",
      fetchImpl: async (_url, init) => {
        paged.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      },
      writeLine: () => {},
    });
    const { monitor } = sweeper(30 * TTL, { sink });
    await monitor.tick();
    await monitor.tick();
    const recorded = store.listAlerts().filter((a) => a.rule === "controller_grant_now_standing");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      severity: "INFO",
      subject: ADDR.controller,
      detail: {
        role: LEGAL_BODY_ROLE,
        roleLabel: "LegalBodyFactory.createLegalBody",
        account: EXECUTOR.toLowerCase(),
      },
    });
    expect(paged.map((a) => `${a.severity} ${a.rule}`)).toEqual([
      "CRITICAL controller_grant_ttl_exceeded",
    ]);
  });

  test("the same role held by any other account still pages, in the same sweep", async () => {
    open(LEGAL_BODY_ROLE, EXECUTOR);
    open(LEGAL_BODY_ROLE, ADDR.attacker);
    const { monitor, alerts, nowStanding } = sweeper(TTL + 60_000);
    await monitor.tick();
    const ttl = alerts.filter((a) => a.rule === "controller_grant_ttl_exceeded");
    expect(ttl).toHaveLength(1);
    expect(ttl[0]?.severity).toBe("CRITICAL");
    expect(ttl[0]?.detail.account).toBe(ADDR.attacker.toLowerCase());
    expect(store.listOpenGrants().map((g) => [g.account, g.alertedCount])).toEqual([
      [ADDR.attacker.toLowerCase(), 1],
    ]);
    expect(nowStanding()).toHaveLength(1);
  });

  test("a close that fails does not silence the pages of the same sweep", async () => {
    open(LEGAL_BODY_ROLE, EXECUTOR);
    open(WILDCARD_ROLE.toLowerCase(), ADDR.attacker);
    const { monitor, alerts, lines } = sweeper(TTL + 60_000, {
      store: failingWrites(["closeGrant"]),
    });
    await monitor.tick(); // and the tick itself survives
    const ttl = alerts.filter((a) => a.rule === "controller_grant_ttl_exceeded");
    expect(ttl.map((a) => [a.severity, a.detail.account])).toEqual([
      ["CRITICAL", ADDR.attacker.toLowerCase()],
    ]);
    // A row that was not closed is not recorded as closed.
    expect(alerts.filter((a) => a.rule === "controller_grant_now_standing")).toHaveLength(0);
    // The failure is named, and the row is left for the next tick to try again.
    const failed = lines.filter((l) => l.event === "monitor_grant_now_standing_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]?.fields).toMatchObject({
      role: LEGAL_BODY_ROLE,
      account: EXECUTOR.toLowerCase(),
      message: "attempt to write a readonly database",
    });
    expect(store.listOpenGrants().map((g) => [g.account, g.alertedCount])).toEqual([
      [EXECUTOR.toLowerCase(), 0],
      [ADDR.attacker.toLowerCase(), 1],
    ]);
  });

  test("with every store write failing, an overdue grant still reaches the webhook each tick", async () => {
    open(LEGAL_BODY_ROLE, EXECUTOR);
    open(WILDCARD_ROLE.toLowerCase(), ADDR.attacker);
    const broken = failingWrites([
      "closeGrant",
      "setGrantAlertedCount",
      "recordAlert",
      "openGrant",
    ]);
    const paged: { severity: string; rule: string }[] = [];
    const sink = buildAlertSink({
      store: broken,
      webhookUrl: "http://webhook.invalid/x",
      fetchImpl: async (_url, init) => {
        paged.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      },
      writeLine: () => {},
    });
    const { monitor } = sweeper(TTL + 60_000, { store: broken, sink });
    // The sweep cannot persist that it paged, so each tick ends in an error; the loop that drives
    // the monitor catches it and schedules the next one.
    for (let i = 0; i < 3; i++) await monitor.tick().catch(() => {});
    expect(paged.map((a) => `${a.severity} ${a.rule}`)).toEqual([
      "CRITICAL controller_grant_ttl_exceeded",
      "CRITICAL controller_grant_ttl_exceeded",
      "CRITICAL controller_grant_ttl_exceeded",
    ]);
  });

  test("a role outside the standing set still pages, even when the executor holds it", async () => {
    open(UNKNOWN_ROLE, EXECUTOR);
    open(WILDCARD_ROLE.toLowerCase(), EXECUTOR);
    const { monitor, alerts, nowStanding } = sweeper(TTL + 60_000);
    await monitor.tick();
    const ttl = alerts.filter((a) => a.rule === "controller_grant_ttl_exceeded");
    expect(ttl.map((a) => a.severity)).toEqual(["CRITICAL", "CRITICAL"]);
    expect(new Set(ttl.map((a) => a.detail.role))).toEqual(
      new Set([UNKNOWN_ROLE, WILDCARD_ROLE.toLowerCase()]),
    );
    expect(store.listOpenGrants()).toHaveLength(2);
    expect(nowStanding()).toHaveLength(0);
  });
});

describe("failure isolation", () => {
  test("one undecodable log does not abort the rest of the window", async () => {
    const garbage: RawLog = {
      address: ADDR.controller,
      // A topic0 the controller ABI does not know is simply ignored; a MALFORMED one that matches
      // a known topic0 but carries no data is what actually throws.
      topics: [wildcardGrant(1000n).topics[0]!],
      data: "0x",
      blockNumber: 1000n,
      transactionHash: `0x${"ee".repeat(32)}`,
      logIndex: 0,
    };
    const rpc = rpcStub({
      head: 1000n,
      logsFor: (q) => (Array.isArray(q.address) ? [garbage, wildcardGrant(1000n, 5)] : []),
    });
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    const { sink, alerts } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    }).tick();
    expect(alerts.map((a) => a.rule)).toContain("controller_role_granted");
    expect(store.getCursor()).toBe(1000n);
  });

  test("start() keeps polling after a tick that throws", async () => {
    vi.useFakeTimers();
    const store = SqliteMonitorStore.open(":memory:");
    let ticks = 0;
    const rpc: MonitorRpc = {
      getBlockNumber: async () => {
        ticks++;
        throw new Error("boom");
      },
      getLogs: async () => [],
      getBlockTimestamp: async () => 0n,
      readContract: async () => ADDR.operator,
    };
    const { sink } = collectingSink();
    const monitor = new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: { ...BASE_CFG, pollMs: 10 },
      log: () => {},
    });
    monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(40);
    monitor.stop();
    expect(ticks).toBeGreaterThan(1);
    vi.useRealTimers();
  });
});

describe("treasury payout read", () => {
  test("an unreadable payoutAddress degrades the alert instead of the tick", async () => {
    const scheduled = makeLog({
      abi: (await import("../../src/abis/generated")).agentTreasuryAbi,
      eventName: "PolicyUpdateScheduled",
      args: {
        policyId: `0x${"11".repeat(32)}`,
        cap: 1n,
        period: 2n,
        allowlistOn: false,
        payoutAddress: ADDR.attacker,
        executableAt: 1_700_003_600n,
      },
      address: ADDR.treasury,
      blockNumber: 1000n,
    });
    const rpc: MonitorRpc = {
      getBlockNumber: async () => 1000n,
      getLogs: async (q) => (Array.isArray(q.address) ? [scheduled] : []),
      getBlockTimestamp: async () => 0n,
      readContract: async () => {
        throw new Error("execution reverted");
      },
    };
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    const { sink, alerts } = collectingSink();
    await new Monitor({
      rpc,
      store,
      entities: lookup(),
      sink,
      cfg: BASE_CFG,
      log: () => {},
    }).tick();
    const policy = alerts.find((a) => a.rule === "treasury_policy_update_scheduled");
    expect(policy?.severity).toBe("WARN");
    expect(policy?.detail.currentPayoutAddress).toBe("unreadable");
    expect(alerts.some((a) => a.rule === "treasury_guardian_notification")).toBe(true);
  });
});

describe("legal bodies", () => {
  const NEW_BODY = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB" as Address;
  const CFG: MonitorConfig = { ...BASE_CFG, legalBodyFactories: [ADDR.legalBodyFactory] };
  const RECORDED: LegalBodyRecord = {
    address: ADDR.body,
    agentId: "4242",
    guardian: ADDR.guardian,
    factory: ADDR.legalBodyFactory,
  };

  /** A chain that serves `logs` to any own-contracts query whose address filter names them. */
  function chain(logs: RawLog[]) {
    return (q: LogQuery) => {
      if (q.event) return [];
      const wanted = new Set(
        (Array.isArray(q.address) ? q.address : q.address ? [q.address] : []).map((a) =>
          a.toLowerCase(),
        ),
      );
      return logs.filter(
        (l) =>
          wanted.has(l.address.toLowerCase()) &&
          l.blockNumber >= q.fromBlock &&
          l.blockNumber <= q.toBlock,
      );
    };
  }

  function created(factory: Address, block: bigint, body: Address = NEW_BODY): RawLog {
    return makeLog({
      abi: legalBodyFactoryAbi,
      eventName: "LegalBodyCreated",
      args: {
        agentId: 77n,
        legalBody: body,
        identityOwner: ADDR.operator,
        guardian: ADDR.guardian,
        linkDigest: `0x${"cd".repeat(32)}`,
        amendmentDelay: 172_800n,
        operatingAgreementHash: `0x${"ab".repeat(32)}`,
        deadline: 1_900_000_000n,
        linkSignature: `0x${"5e".repeat(65)}`,
        number: 1n,
        previousCreationBlock: 0n,
      },
      address: factory,
      blockNumber: block,
      transactionHash: `0x${"e1".repeat(32)}`,
    });
  }

  function dissolution(body: Address, block: bigint): RawLog {
    return makeLog({
      abi: legalBodyAbi,
      eventName: "DissolutionInitiated",
      args: { initiator: ADDR.guardian, executableAt: 1_800_000_000n },
      address: body,
      blockNumber: block,
      transactionHash: `0x${"e2".repeat(32)}`,
    });
  }

  function ownAddresses(rpc: RpcStub, from = 0): string[] {
    return rpc.queries
      .slice(from)
      .filter((q) => !q.event)
      .flatMap((q) => (Array.isArray(q.address) ? q.address : q.address ? [q.address] : []))
      .map((a) => a.toLowerCase());
  }

  function watcher(p: {
    rpc: RpcStub;
    store?: MonitorStore;
    recorded?: LegalBodyRecord[];
    cfg?: MonitorConfig;
  }) {
    const store = p.store ?? SqliteMonitorStore.open(":memory:");
    if (store.getCursor() === undefined) store.setCursor(999n);
    const { sink, alerts } = collectingSink();
    const monitor = new Monitor({
      rpc: p.rpc,
      store,
      entities: lookup([entity()], p.recorded ?? []),
      sink,
      cfg: p.cfg ?? CFG,
      log: () => {},
    });
    return { monitor, store, alerts };
  }

  test("a body the API recorded is watched from the first tick, with the factory", async () => {
    const rpc = rpcStub({ head: 1000n });
    const { monitor } = watcher({ rpc, recorded: [RECORDED] });
    await monitor.tick();
    const own = ownAddresses(rpc);
    expect(own).toContain(ADDR.body.toLowerCase());
    expect(own).toContain(ADDR.legalBodyFactory.toLowerCase());
  });

  test("a body seen created on chain but absent from the API's record is stored and watched next tick", async () => {
    const rpc = rpcStub({ head: 1000n, logsFor: chain([created(ADDR.legalBodyFactory, 1000n)]) });
    const { monitor, store, alerts } = watcher({ rpc });
    await monitor.tick();
    expect(alerts.map((a) => a.rule)).toContain("legal_body_created");
    expect(store.listLegalBodies()).toEqual([
      {
        address: NEW_BODY.toLowerCase(),
        factory: ADDR.legalBodyFactory.toLowerCase(),
        agentId: "77",
        guardian: ADDR.guardian.toLowerCase(),
        block: 1000n,
        tx: `0x${"e1".repeat(32)}`,
      },
    ]);

    // A restarted monitor, same monitor.db, still no API record: the body is in `own`.
    const next = rpcStub({ head: 1001n });
    const { monitor: restarted } = watcher({ rpc: next, store });
    await restarted.tick();
    expect(ownAddresses(next)).toContain(NEW_BODY.toLowerCase());
  });

  test("a body created and dissolving inside one window pages before the cursor passes it", async () => {
    const rpc = rpcStub({
      head: 1010n,
      logsFor: chain([created(ADDR.legalBodyFactory, 1001n), dissolution(NEW_BODY, 1005n)]),
    });
    const { monitor, store, alerts } = watcher({ rpc });
    await monitor.tick();
    expect(alerts.find((a) => a.rule === "legal_body_dissolution_initiated")?.severity).toBe(
      "CRITICAL",
    );
    expect(store.getCursor()).toBe(1010n);
  });

  test("if that catch-up read fails the cursor stays, and the next tick pages from the stored body", async () => {
    const logs = [created(ADDR.legalBodyFactory, 1001n), dissolution(NEW_BODY, 1005n)];
    let failNewBody = true;
    const serve = chain(logs);
    const rpc = rpcStub({
      head: 1010n,
      logsFor: (q) => {
        const only = Array.isArray(q.address) && q.address.length === 1 ? q.address[0] : undefined;
        if (failNewBody && only?.toLowerCase() === NEW_BODY.toLowerCase())
          throw new Error("rpc unavailable");
        return serve(q);
      },
    });
    const { monitor, store, alerts } = watcher({ rpc });
    await monitor.tick();
    expect(store.getCursor()).toBe(999n);
    expect(alerts.map((a) => a.rule)).not.toContain("legal_body_dissolution_initiated");

    failNewBody = false;
    await monitor.tick();
    expect(alerts.map((a) => a.rule)).toContain("legal_body_dissolution_initiated");
    expect(store.getCursor()).toBe(1010n);
  });

  test("a store that cannot record the body still leaves it watched for this process", async () => {
    const real = SqliteMonitorStore.open(":memory:");
    real.setCursor(999n);
    const broken = new Proxy(real, {
      get(target, prop) {
        if (prop === "recordLegalBody")
          return () => {
            throw new Error("attempt to write a readonly database");
          };
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const rpc = rpcStub({ head: 1000n, logsFor: chain([created(ADDR.legalBodyFactory, 1000n)]) });
    const { monitor } = watcher({ rpc, store: broken });
    await monitor.tick();
    const before = rpc.queries.length;
    real.setCursor(999n);
    await monitor.tick();
    expect(ownAddresses(rpc, before)).toContain(NEW_BODY.toLowerCase());
  });

  test("a body on the old factory keeps being watched when MONITOR_WATCH_LEGAL_BODY_FACTORIES names it", async () => {
    const legalBodyFactories = watchedLegalBodyFactories(ADDR.legalBodyFactory, [
      ADDR.oldLegalBodyFactory,
    ]);
    const cfg: MonitorConfig = { ...BASE_CFG, legalBodyFactories };
    const rpc = rpcStub({
      head: 1000n,
      logsFor: chain([created(ADDR.oldLegalBodyFactory, 1000n)]),
    });
    const { monitor, store } = watcher({ rpc, cfg });
    await monitor.tick();
    expect(ownAddresses(rpc)).toContain(ADDR.oldLegalBodyFactory.toLowerCase());
    const before = rpc.queries.length;
    store.setCursor(999n);
    await monitor.tick();
    expect(ownAddresses(rpc, before)).toContain(NEW_BODY.toLowerCase());
  });

  test("an amendment on a body reads pendingAmendment(body) from the body's factory, and compares both values of the pair it answers", async () => {
    const hash = `0x${"5a".repeat(32)}` as const;
    const at = 1_800_000_000n;
    const reads: { address: string; functionName: string; args?: readonly unknown[] }[] = [];
    const scheduled = (answer: readonly [Hex, bigint]) =>
      rpcStub({
        head: 1000n,
        logsFor: chain([
          makeLog({
            abi: legalBodyAbi,
            eventName: "AmendmentScheduled",
            args: { newHash: hash, executableAt: at },
            address: ADDR.body,
            blockNumber: 1000n,
          }),
        ]),
        // The factory answers its pending amendment as a pair: the hash and when it may execute.
        read: async (p) => {
          reads.push({ address: p.address, functionName: p.functionName, args: p.args });
          return answer;
        },
      });

    const held = watcher({ rpc: scheduled([hash, at]), recorded: [RECORDED] });
    await held.monitor.tick();
    expect(reads).toEqual([
      {
        address: ADDR.legalBodyFactory,
        functionName: "pendingAmendment",
        args: [ADDR.body],
      },
    ]);
    const warned = held.alerts.find((a) => a.rule === "legal_body_amendment_scheduled");
    expect(warned?.severity).toBe("WARN");
    expect(warned?.detail).toMatchObject({
      pendingHash: hash,
      matchesPending: true,
      matchesExecutableAt: true,
    });

    // Another hash in the pair is CRITICAL.
    const other = `0x${"6b".repeat(32)}` as const;
    const elsewhere = watcher({ rpc: scheduled([other, at]), recorded: [RECORDED] });
    await elsewhere.monitor.tick();
    const raised = elsewhere.alerts.find((a) => a.rule === "legal_body_amendment_scheduled");
    expect(raised?.severity).toBe("CRITICAL");
    expect(raised?.detail).toMatchObject({ pendingHash: other, matchesPending: false });

    // The same hash from another time is CRITICAL too.
    const later = watcher({ rpc: scheduled([hash, at + 60n]), recorded: [RECORDED] });
    await later.monitor.tick();
    const timed = later.alerts.find((a) => a.rule === "legal_body_amendment_scheduled");
    expect(timed?.severity).toBe("CRITICAL");
    expect(timed?.detail).toMatchObject({
      pendingHash: hash,
      matchesPending: true,
      matchesExecutableAt: false,
    });
  });

  test("a body the API records on a factory that is not on the watch list is not watched", async () => {
    const rpc = rpcStub({ head: 1000n });
    const { monitor } = watcher({
      rpc,
      recorded: [RECORDED, { ...RECORDED, address: NEW_BODY, factory: ADDR.oldLegalBodyFactory }],
    });
    await monitor.tick();
    const own = ownAddresses(rpc);
    expect(own).toContain(ADDR.body.toLowerCase());
    expect(own).not.toContain(NEW_BODY.toLowerCase());
  });

  describe("a change of guardian on the factory", () => {
    const NEW_GUARDIAN = "0x6767676767676767676767676767676767676767" as Address;
    const CHANGE_TX = "c7";

    function factoryChanged(block: bigint): RawLog {
      return makeLog({
        abi: legalBodyFactoryAbi,
        eventName: "GuardianChanged",
        args: {
          legalBody: ADDR.body,
          previousGuardian: ADDR.guardian,
          newGuardian: NEW_GUARDIAN,
          byRecovery: false,
        },
        address: ADDR.legalBodyFactory,
        blockNumber: block,
        transactionHash: `0x${CHANGE_TX.repeat(32)}`,
        logIndex: 3,
      });
    }

    function bodyChanged(block: bigint): RawLog {
      return makeLog({
        abi: legalBodyAbi,
        eventName: "GuardianChanged",
        args: { previousGuardian: ADDR.guardian, newGuardian: NEW_GUARDIAN },
        address: ADDR.body,
        blockNumber: block,
        transactionHash: `0x${CHANGE_TX.repeat(32)}`,
        logIndex: 1,
      });
    }

    test("pages once, from the factory; the watch set then names the new guardian, in the same window, at the next tick and after a restart", async () => {
      const rpc = rpcStub({
        head: 1010n,
        logsFor: chain([bodyChanged(1002n), factoryChanged(1002n), dissolution(ADDR.body, 1005n)]),
      });
      const { monitor, store, alerts } = watcher({ rpc, recorded: [RECORDED] });
      await monitor.tick();
      expect(alerts.map((a) => `${a.severity} ${a.rule}`)).toEqual([
        "CRITICAL legal_body_guardian_changed",
        "CRITICAL legal_body_dissolution_initiated",
      ]);
      // A body alert later in the same window names the new guardian.
      expect(alerts[1]?.detail.guardian).toBe(NEW_GUARDIAN.toLowerCase());
      expect(store.listLegalBodyGuardians()).toEqual([
        {
          address: ADDR.body.toLowerCase(),
          guardian: NEW_GUARDIAN.toLowerCase(),
          block: 1002n,
          tx: `0x${CHANGE_TX.repeat(32)}`,
        },
      ]);

      // A restarted monitor, same monitor.db, the API's record still naming the old guardian.
      const next = rpcStub({
        head: 1020n,
        logsFor: chain([{ ...dissolution(ADDR.body, 1015n), logIndex: 7 }]),
      });
      const restarted = watcher({ rpc: next, store, recorded: [RECORDED] });
      await restarted.monitor.tick();
      expect(restarted.alerts).toHaveLength(1);
      expect(restarted.alerts[0]?.detail.guardian).toBe(NEW_GUARDIAN.toLowerCase());
    });

    test("a store that cannot record the change still names the new guardian for this process", async () => {
      const real = SqliteMonitorStore.open(":memory:");
      real.setCursor(999n);
      const broken = new Proxy(real, {
        get(target, prop) {
          if (prop === "recordLegalBodyGuardian")
            return () => {
              throw new Error("attempt to write a readonly database");
            };
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const serve = chain([factoryChanged(1002n), dissolution(ADDR.body, 1015n)]);
      let head = 1010n;
      const rpc = rpcStub({ head: 1010n, logsFor: serve });
      rpc.getBlockNumber = async () => head;
      const { monitor, alerts } = watcher({ rpc, store: broken, recorded: [RECORDED] });
      await monitor.tick();
      head = 1020n;
      await monitor.tick();
      const dissolving = alerts.find((a) => a.rule === "legal_body_dissolution_initiated");
      expect(dissolving?.detail.guardian).toBe(NEW_GUARDIAN.toLowerCase());
    });

    test("a log that does not decode still escalates: the body's change with an unreadable record from its factory pages, and the factory's log is itself an alert", async () => {
      const lines: string[] = [];
      const broken = { ...factoryChanged(1002n), topics: factoryChanged(1002n).topics.slice(0, 2) };
      const rpc = rpcStub({ head: 1010n, logsFor: chain([bodyChanged(1002n), broken]) });
      const store = SqliteMonitorStore.open(":memory:");
      store.setCursor(999n);
      const { sink, alerts } = collectingSink();
      await new Monitor({
        rpc,
        store,
        entities: lookup([entity()], [RECORDED]),
        sink,
        cfg: CFG,
        log: (event) => void lines.push(event),
      }).tick();
      expect(alerts.map((a) => `${a.severity} ${a.rule}`)).toEqual([
        "CRITICAL legal_body_guardian_changed_outside_factory",
        "WARN legal_body_log_unreadable",
      ]);
      expect(alerts[1]?.detail.reason).toBe("decode_failed");
      // The factory's log is also the failed evaluation it always was: a line too.
      expect(lines).toContain("monitor_log_eval_failed");
      // Nothing names a guardian the factory's record did not.
      expect(store.listLegalBodyGuardians()).toEqual([]);
    });
  });

  describe("a log of a watched legal-body contract this build cannot read", () => {
    const TX = `0x${"d3".repeat(32)}` as const;
    const UNKNOWN = toEventSelector(
      "event SomethingElse(address indexed legalBody, uint256 value)",
    );

    /** The factory's GuardianChanged for the body, with data that does not decode. */
    function badFactoryLog(block: bigint): RawLog {
      const good = makeLog({
        abi: legalBodyFactoryAbi,
        eventName: "GuardianChanged",
        args: {
          legalBody: ADDR.body,
          previousGuardian: ADDR.guardian,
          newGuardian: ADDR.attacker,
          byRecovery: false,
        },
        address: ADDR.legalBodyFactory,
      });
      return { ...good, data: "0x1234", blockNumber: block, transactionHash: TX, logIndex: 2 };
    }

    test("reaches the sink as WARN, the ops line is still written, and the window goes on to the next log", async () => {
      const lines: { event: string; fields?: Record<string, unknown> }[] = [];
      const unknown: RawLog = {
        address: ADDR.body,
        topics: [UNKNOWN, pad(ADDR.guardian)],
        data: pad("0x01"),
        blockNumber: 1003n,
        transactionHash: `0x${"d4".repeat(32)}`,
        logIndex: 5,
      };
      const rpc = rpcStub({
        head: 1010n,
        logsFor: chain([badFactoryLog(1002n), unknown, dissolution(ADDR.body, 1005n)]),
      });
      const store = SqliteMonitorStore.open(":memory:");
      store.setCursor(999n);
      const { sink, alerts } = collectingSink();
      await new Monitor({
        rpc,
        store,
        entities: lookup([entity()], [RECORDED]),
        sink,
        cfg: CFG,
        log: (event, fields) => void lines.push({ event, fields }),
      }).tick();
      expect(alerts.map((a) => `${a.severity} ${a.rule} ${a.detail.reason ?? ""}`.trim())).toEqual([
        "WARN legal_body_log_unreadable decode_failed",
        "WARN legal_body_log_unreadable unknown_topic",
        "CRITICAL legal_body_dissolution_initiated",
      ]);
      expect(alerts[0]).toMatchObject({
        subject: ADDR.body,
        detail: { address: ADDR.legalBodyFactory },
      });
      expect(alerts[1]).toMatchObject({ subject: ADDR.body, detail: { address: ADDR.body } });
      // The decode failure is the ops line it always was, once, with the error text there only.
      const failed = lines.filter((l) => l.event === "monitor_log_eval_failed");
      expect(failed).toHaveLength(1);
      expect(failed[0]?.fields).toMatchObject({ tx: TX, logIndex: 2 });
      expect(typeof failed[0]?.fields?.message).toBe("string");
      expect(JSON.stringify(alerts)).not.toContain(failed[0]?.fields?.message as string);
      // The window was read to its end, and no guardian was taken from the broken log.
      expect(store.getCursor()).toBe(1010n);
      expect(store.listLegalBodyGuardians()).toEqual([]);
    });

    /** A tick over `logs` with the API's record of the body; the alerts and the ops lines. */
    async function tickOver(logs: RawLog[]) {
      const lines: { event: string; fields?: Record<string, unknown> }[] = [];
      const store = SqliteMonitorStore.open(":memory:");
      store.setCursor(999n);
      const { sink, alerts } = collectingSink();
      await new Monitor({
        rpc: rpcStub({ head: 1010n, logsFor: chain(logs) }),
        store,
        entities: lookup([entity()], [RECORDED]),
        sink,
        cfg: CFG,
        log: (event, fields) => void lines.push({ event, fields }),
      }).tick();
      return { alerts, lines, store };
    }

    test("a change of guardian whose data does not decode: the ops line holds the error's name and short message, never the log's data", async () => {
      // Too short to decode, and the only words of it are the marker.
      const MARKER = "dead".repeat(16);
      const good = makeLog({
        abi: legalBodyFactoryAbi,
        eventName: "GuardianChangeScheduled",
        args: {
          legalBody: ADDR.body,
          currentGuardian: ADDR.guardian,
          newGuardian: ADDR.attacker,
          executableAt: 1_800_000_000n,
          operatingAgreementHash: `0x${"ab".repeat(32)}`,
          statement: "a statement",
          currentGuardianSignature: `0x${"5f".repeat(65)}`,
          newGuardianSignature: `0x${"6f".repeat(65)}`,
        },
        address: ADDR.legalBodyFactory,
      });
      const { alerts, lines } = await tickOver([
        { ...good, data: `0x${MARKER}`, blockNumber: 1002n, transactionHash: TX, logIndex: 2 },
      ]);
      expect(alerts.map((a) => `${a.severity} ${a.rule} ${a.detail.reason}`)).toEqual([
        "WARN legal_body_log_unreadable decode_failed",
      ]);
      const failed = lines.filter((l) => l.event === "monitor_log_eval_failed");
      expect(failed).toHaveLength(1);
      expect(failed[0]?.fields).toEqual({
        tx: TX,
        logIndex: 2,
        error: "DecodeLogDataMismatch",
        message: "Data size of 32 bytes is too small for non-indexed event parameters.",
      });
      expect(JSON.stringify(lines).toLowerCase()).not.toContain(MARKER);
      expect(JSON.stringify(alerts).toLowerCase()).not.toContain(MARKER);
    });

    test("a log of another watched contract that does not decode: the ops line of the catch holds the error's name and short message, never the log's data", async () => {
      const MARKER = "dead".repeat(8);
      const good = makeLog({
        abi: noviControllerAbi,
        eventName: "DefaultAdminTransferScheduled",
        args: { newAdmin: ADDR.attacker, acceptSchedule: 1_800_000_000n },
        address: ADDR.controller,
      });
      const { alerts, lines } = await tickOver([
        { ...good, data: `0x${MARKER}`, blockNumber: 1002n, transactionHash: TX, logIndex: 6 },
      ]);
      // The controller's rules are not the legal body's: no alert, the line as before.
      expect(alerts).toEqual([]);
      const failed = lines.filter((l) => l.event === "monitor_log_eval_failed");
      expect(failed).toHaveLength(1);
      expect(failed[0]?.fields).toEqual({
        tx: TX,
        logIndex: 6,
        error: "DecodeLogDataMismatch",
        message: "Data size of 16 bytes is too small for non-indexed event parameters.",
      });
      expect(JSON.stringify(lines).toLowerCase()).not.toContain(MARKER);
    });
  });

  describe("a body that is a proxy", () => {
    const V1 = "0x1010101010101010101010101010101010101010" as Address;
    const V2 = "0x2020202020202020202020202020202020202020" as Address;
    const OUTSIDE = "legal_body_upgraded_outside_factory";

    /** The `Upgraded` a proxy emits when its code is set, in the transaction `tx`. */
    function upgraded(body: Address, implementation: Address, block: bigint, tx: string): RawLog {
      return makeLog({
        abi: [beaconUpgradedEvent],
        eventName: "Upgraded",
        args: { implementation },
        address: body,
        blockNumber: block,
        transactionHash: `0x${tx.repeat(32)}`,
        logIndex: 1,
      });
    }

    function factoryUpgraded(body: Address, block: bigint, tx: string): RawLog {
      return makeLog({
        abi: legalBodyFactoryAbi,
        eventName: "LegalBodyUpgraded",
        args: { legalBody: body, version: 2n, implementation: V2 },
        address: ADDR.legalBodyFactory,
        blockNumber: block,
        transactionHash: `0x${tx.repeat(32)}`,
        logIndex: 2,
      });
    }

    /** Answers `implementation()` on the factory with `first`, and counts the reads. */
    function firstVersion(first: Address) {
      const reads: string[] = [];
      return {
        reads,
        read: async (p: Parameters<MonitorRpc["readContract"]>[0]) => {
          reads.push(`${p.address}.${p.functionName}`);
          return first;
        },
      };
    }

    test("the Upgraded of a body's creation raises nothing, though the body's logs are read after its factory's", async () => {
      const first = firstVersion(V1);
      const rpc = rpcStub({
        head: 1010n,
        // `created` is in the transaction e1, and so is the body's own log.
        logsFor: chain([
          created(ADDR.legalBodyFactory, 1001n),
          upgraded(NEW_BODY, V1, 1001n, "e1"),
        ]),
        read: first.read,
      });
      const { monitor, store, alerts } = watcher({ rpc });
      await monitor.tick();
      expect(alerts.map((a) => a.rule)).toEqual(["legal_body_created"]);
      expect(first.reads).toEqual([`${ADDR.legalBodyFactory}.implementation`]);
      expect(store.getCursor()).toBe(1010n);
    });

    test("the same creation raises nothing when the window is read again with the body already watched", async () => {
      const logs = [created(ADDR.legalBodyFactory, 1001n), upgraded(NEW_BODY, V1, 1001n, "e1")];
      let failNewBody = true;
      const serve = chain(logs);
      const rpc = rpcStub({
        head: 1010n,
        logsFor: (q) => {
          const only =
            Array.isArray(q.address) && q.address.length === 1 ? q.address[0] : undefined;
          if (failNewBody && only?.toLowerCase() === NEW_BODY.toLowerCase())
            throw new Error("rpc unavailable");
          return serve(q);
        },
        read: firstVersion(V1).read,
      });
      const { monitor, store, alerts } = watcher({ rpc });
      await monitor.tick();
      expect(store.getCursor()).toBe(999n);
      failNewBody = false;
      await monitor.tick();
      expect(store.getCursor()).toBe(1010n);
      expect(alerts.map((a) => a.rule)).not.toContain(OUTSIDE);
    });

    test("a creation on a later version raises one INFO creation, one INFO 'created on this version' and no page", async () => {
      // As the factory emits it: the proxy is built on version 1 and moved to version 2 in the
      // same transaction, then the factory records the move and the creation.
      const rpc = rpcStub({
        head: 1010n,
        logsFor: chain([
          upgraded(NEW_BODY, V1, 1001n, "e1"),
          { ...upgraded(NEW_BODY, V2, 1001n, "e1"), logIndex: 2 },
          { ...factoryUpgraded(NEW_BODY, 1001n, "e1"), logIndex: 3 },
          { ...created(ADDR.legalBodyFactory, 1001n), logIndex: 4 },
        ]),
        read: firstVersion(V1).read,
      });
      const { monitor, store, alerts } = watcher({ rpc });
      await monitor.tick();
      expect(alerts.map((a) => `${a.severity} ${a.rule}`)).toEqual([
        "INFO legal_body_upgraded",
        "INFO legal_body_created",
      ]);
      expect(alerts[0]?.detail.meaning).toBe("this legal body was created on this version");
      expect(alerts.some((a) => a.severity === "CRITICAL")).toBe(false);
      expect(store.getCursor()).toBe(1010n);
    });

    test("a body created on code that is not its factory's version 1 pages", async () => {
      const rpc = rpcStub({
        head: 1010n,
        logsFor: chain([
          created(ADDR.legalBodyFactory, 1001n),
          upgraded(NEW_BODY, V2, 1001n, "e1"),
        ]),
        read: firstVersion(V1).read,
      });
      const { monitor, alerts } = watcher({ rpc });
      await monitor.tick();
      expect(alerts.find((a) => a.rule === OUTSIDE)?.severity).toBe("CRITICAL");
    });

    test("an upgrade its factory recorded leaves one INFO record and no page", async () => {
      const rpc = rpcStub({
        head: 1010n,
        logsFor: chain([
          factoryUpgraded(ADDR.body, 1004n, "e3"),
          upgraded(ADDR.body, V2, 1004n, "e3"),
        ]),
      });
      const { monitor, alerts } = watcher({ rpc, recorded: [RECORDED] });
      await monitor.tick();
      expect(alerts.map((a) => `${a.severity} ${a.rule}`)).toEqual(["INFO legal_body_upgraded"]);
    });

    test("an Upgraded its factory did not record pages", async () => {
      const rpc = rpcStub({
        head: 1010n,
        // The factory recorded an upgrade of this body, in another transaction.
        logsFor: chain([
          factoryUpgraded(ADDR.body, 1003n, "e3"),
          upgraded(ADDR.body, V2, 1004n, "e4"),
        ]),
      });
      const { monitor, alerts } = watcher({ rpc, recorded: [RECORDED] });
      await monitor.tick();
      expect(alerts.find((a) => a.rule === OUTSIDE)?.severity).toBe("CRITICAL");
    });

    test("a failed read of version 1 pages nothing and keeps the cursor; the next tick reads it once for both creations", async () => {
      let fail = true;
      const reads: string[] = [];
      const second = "0x3030303030303030303030303030303030303030" as Address;
      const rpc = rpcStub({
        head: 1010n,
        logsFor: chain([
          created(ADDR.legalBodyFactory, 1001n),
          upgraded(NEW_BODY, V1, 1001n, "e1"),
          {
            ...created(ADDR.legalBodyFactory, 1002n, second),
            transactionHash: `0x${"e5".repeat(32)}`,
          },
          upgraded(second, V1, 1002n, "e5"),
        ]),
        read: async (p) => {
          reads.push(p.functionName);
          if (fail) {
            fail = false;
            throw new Error("rpc unavailable");
          }
          return V1;
        },
      });
      const { monitor, store, alerts } = watcher({ rpc });
      await monitor.tick();
      // The read failed: the creations are recorded from the factory's logs, but no body's code
      // is judged, so nothing pages, and the cursor stays so the next tick reads the window again.
      expect(alerts.filter((a) => a.rule === OUTSIDE)).toHaveLength(0);
      expect(store.getCursor()).toBe(999n);
      await monitor.tick();
      // It answers, is kept, and serves both creations: still no page.
      expect(alerts.filter((a) => a.rule === OUTSIDE)).toHaveLength(0);
      expect(new Set(alerts.map((a) => a.dedupKey)).size).toBe(2);
      expect(store.getCursor()).toBe(1010n);
      expect(reads).toEqual(["implementation", "implementation"]);
    });
  });

  test("a failed legal-body lookup keeps the last known bodies watched", async () => {
    let calls = 0;
    const entities: EntityLookup = {
      all: () => [entity()],
      legalBodies: () => {
        if (calls++ === 0) return [RECORDED];
        throw new EntityLookupError("database is locked");
      },
      close: () => {},
    };
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    const rpc = rpcStub({ head: 1000n });
    const monitor = new Monitor({
      rpc,
      store,
      entities,
      sink: collectingSink().sink,
      cfg: CFG,
      log: () => {},
    });
    await monitor.tick();
    const before = rpc.queries.length;
    store.setCursor(999n);
    await monitor.tick();
    expect(calls).toBe(2);
    expect(ownAddresses(rpc, before)).toContain(ADDR.body.toLowerCase());
  });

  describe("the check of each body's own code", () => {
    const IMPL = getAddress("0x00000000000000000000000000000000000000c1");
    const fault = (seen: string): BodyCodeFault => ({
      check: "runtime",
      seen: seen as `0x${string}`,
    });

    /** A reader over a small world: per body, what its check finds. Records the bodies checked. */
    function fakeReader(world: {
      lists?: boolean;
      faults?: Map<string, BodyCodeFault>;
      unrecorded?: Set<string>;
      failing?: Set<string>;
      /** The heads answered in turn, the last one kept; 1010 by default. */
      heads?: bigint[];
    }) {
      const checked: string[] = [];
      const listed: string[] = [];
      const atBlocks: bigint[] = [];
      let headReads = 0;
      const reader: BodyCodeReader = {
        head: async () => {
          headReads++;
          return (
            (world.heads && world.heads.length > 1 ? world.heads.shift() : world.heads?.[0]) ??
            1010n
          );
        },
        listsVersions: async (factory) => {
          listed.push(factory.toLowerCase());
          return world.lists ?? true;
        },
        check: async (_factory, body, blockNumber) => {
          atBlocks.push(blockNumber);
          const key = body.toLowerCase();
          checked.push(key);
          if (world.failing?.has(key)) throw new Error("rpc unavailable");
          if (world.unrecorded?.has(key)) return { kind: "unrecorded" };
          const found = world.faults?.get(key);
          return found
            ? { kind: "fault", fault: found, version: 1n, recorded: IMPL }
            : { kind: "ok" };
        },
      };
      return { reader, checked, listed, atBlocks, headReads: () => headReads };
    }

    function codeWatcher(p: {
      rpc: RpcStub;
      store: MonitorStore;
      reader: BodyCodeReader;
      recorded?: LegalBodyRecord[];
    }) {
      if (p.store.getCursor() === undefined) p.store.setCursor(999n);
      const lines: { event: string; fields?: Record<string, unknown> }[] = [];
      const monitor = new Monitor({
        rpc: p.rpc,
        store: p.store,
        entities: lookup([entity()], p.recorded ?? []),
        sink: buildAlertSink({ store: p.store, writeLine: () => {} }),
        cfg: CFG,
        log: (event, fields) => void lines.push({ event, fields }),
        bodyCode: p.reader,
      });
      return { monitor, lines };
    }

    const pages = (store: MonitorStore) =>
      store.listAlerts().filter((a) => a.rule === "legal_body_code_mismatch");

    test("a body created with wrong code pages once, CRITICAL, over two ticks, and not again after a restart on the same store", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const world = { faults: new Map([[NEW_BODY.toLowerCase(), fault(`0x${"aa".repeat(32)}`)]]) };
      const rpc = rpcStub({ head: 1010n, logsFor: chain([created(ADDR.legalBodyFactory, 1001n)]) });
      const first = codeWatcher({ rpc, store, reader: fakeReader(world).reader });
      await first.monitor.tick();
      expect(pages(store)).toHaveLength(1);
      expect(pages(store)[0]).toMatchObject({
        severity: "CRITICAL",
        subject: getAddress(NEW_BODY),
      });
      expect(pages(store)[0]?.detail).toMatchObject({ check: "runtime", recorded: IMPL });
      await first.monitor.tick();
      expect(pages(store)).toHaveLength(1);

      const again = fakeReader(world);
      const restarted = codeWatcher({ rpc: rpcStub({ head: 1010n }), store, reader: again.reader });
      await restarted.monitor.tick();
      // The body the monitor recorded is checked again after the restart, and stays silent.
      expect(again.checked).toContain(NEW_BODY.toLowerCase());
      expect(pages(store)).toHaveLength(1);
    });

    test("other wrong code seen on the same body pages again", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const faults = new Map([[ADDR.body.toLowerCase(), fault(`0x${"aa".repeat(32)}`)]]);
      const { monitor } = codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: fakeReader({ faults }).reader,
        recorded: [RECORDED],
      });
      await monitor.tick();
      faults.set(ADDR.body.toLowerCase(), fault(`0x${"bb".repeat(32)}`));
      await monitor.tick();
      expect(pages(store)).toHaveLength(2);
    });

    test("a failed read pages nothing, puts the body first in line at the next tick, and does not hold the cursor", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const failing = new Set([ADDR.body.toLowerCase()]);
      const fake = fakeReader({ failing });
      const { monitor, lines } = codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: fake.reader,
        recorded: [RECORDED],
      });
      await monitor.tick();
      expect(pages(store)).toEqual([]);
      expect(lines.filter((l) => l.event === "monitor_body_code_read_failed")).toHaveLength(1);
      expect(store.getCursor()).toBe(1010n);
      failing.clear();
      const before = fake.checked.length;
      await monitor.tick();
      expect(fake.checked[before]).toBe(ADDR.body.toLowerCase());
      expect(pages(store)).toEqual([]);
    });

    test("a body its factory records no version for, and a factory of fixed copies: no page, and no check of a fixed one's bodies", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const unrecorded = fakeReader({ unrecorded: new Set([ADDR.body.toLowerCase()]) });
      await codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: unrecorded.reader,
        recorded: [RECORDED],
      }).monitor.tick();
      expect(unrecorded.checked).toEqual([ADDR.body.toLowerCase()]);

      const fixed = fakeReader({ lists: false });
      await codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: fixed.reader,
        recorded: [RECORDED],
      }).monitor.tick();
      expect(fixed.checked).toEqual([]);
      expect(pages(store)).toEqual([]);
    });

    test("a body seen created above the head the reader reports is not read there; it is checked first at the next tick, and pages", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const fake = fakeReader({
        heads: [1010n, 1012n],
        faults: new Map([[NEW_BODY.toLowerCase(), fault(`0x${"aa".repeat(32)}`)]]),
      });
      const { monitor } = codeWatcher({
        rpc: rpcStub({ head: 1012n, logsFor: chain([created(ADDR.legalBodyFactory, 1011n)]) }),
        store,
        reader: fake.reader,
      });
      await monitor.tick();
      expect(fake.checked).not.toContain(NEW_BODY.toLowerCase());
      expect(pages(store)).toEqual([]);
      await monitor.tick();
      expect(fake.checked[0]).toBe(NEW_BODY.toLowerCase());
      expect(fake.atBlocks[0]).toBe(1012n);
      expect(pages(store)).toHaveLength(1);
    });

    test("a scan that throws still lets the bodies' code be checked, and its error still surfaces", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const fake = fakeReader({});
      const { monitor } = codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: fake.reader,
        recorded: [RECORDED],
      });
      vi.spyOn(store, "setCursor").mockImplementation(() => {
        throw new Error("disk I/O error");
      });
      await expect(monitor.tick()).rejects.toThrow("disk I/O error");
      expect(fake.checked).toEqual([ADDR.body.toLowerCase()]);
    });

    test("a box whose factory creates fixed copies reads one versionCount() a tick, and never the head", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const fake = fakeReader({ lists: false });
      const { monitor } = codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: fake.reader,
        recorded: [RECORDED, { ...RECORDED, address: NEW_BODY, agentId: "4243" }],
      });
      await monitor.tick();
      await monitor.tick();
      expect(fake.listed).toHaveLength(2);
      expect(fake.headReads()).toBe(0);
      expect(fake.checked).toEqual([]);
    });

    test("four bodies whose reads keep failing do not stop the rotation over the others", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const bodies = placeholderAddresses(8, "c0");
      const failing = new Set(bodies.slice(0, 4).map((b) => b.toLowerCase()));
      const fake = fakeReader({ failing });
      const { monitor } = codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: fake.reader,
        recorded: bodies.map((address, i) => ({ ...RECORDED, address, agentId: `${i + 1}` })),
      });
      for (let i = 0; i < 6; i++) await monitor.tick();
      expect(new Set(fake.checked)).toEqual(new Set(bodies.map((b) => b.toLowerCase())));
      expect(pages(store)).toEqual([]);
    });

    test("never more than four bodies a tick, and the rotation reaches every watched body, none with an event", async () => {
      const store = SqliteMonitorStore.open(":memory:");
      const bodies = placeholderAddresses(6, "b0");
      const fake = fakeReader({});
      const { monitor } = codeWatcher({
        rpc: rpcStub({ head: 1010n }),
        store,
        reader: fake.reader,
        recorded: bodies.map((address, i) => ({ ...RECORDED, address, agentId: `${i + 1}` })),
      });
      await monitor.tick();
      expect(fake.checked).toHaveLength(4);
      await monitor.tick();
      expect(fake.checked).toHaveLength(8);
      expect(new Set(fake.checked)).toEqual(new Set(bodies.map((b) => b.toLowerCase())));
      // One answer about the factory a tick, whatever the number of its bodies.
      expect(fake.listed).toHaveLength(2);
    });
  });
});

describe("the controller's creation transaction, proved at the monitor's start", () => {
  const DEPLOY = { tx: `0x${"de".repeat(32)}` as `0x${string}`, block: 1000n };

  test("proved: the transaction and block come back as given, from one check of them", async () => {
    const verify = vi.fn(async () => {});
    await expect(provedControllerDeploy(ADDR.controller, DEPLOY, verify)).resolves.toEqual(DEPLOY);
    expect(verify).toHaveBeenCalledWith(ADDR.controller, DEPLOY.tx, DEPLOY.block);
  });

  test("not proved: nothing comes back, and one error line says so; the monitor still starts", async () => {
    const printed: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    });
    try {
      const verify = vi.fn(async () => {
        throw new Error("boot: CONTROLLER_DEPLOY_TX is a call, not a contract creation");
      });
      await expect(
        provedControllerDeploy(ADDR.controller, DEPLOY, verify),
      ).resolves.toBeUndefined();
      const lines = printed
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((l) => l.opslog === "monitor_deploy_tx_unproved");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        level: "error",
        controller: ADDR.controller,
        tx: DEPLOY.tx,
        block: "1000",
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("not configured: nothing to prove, nothing checked", async () => {
    const verify = vi.fn(async () => {});
    await expect(
      provedControllerDeploy(ADDR.controller, undefined, verify),
    ).resolves.toBeUndefined();
    expect(verify).not.toHaveBeenCalled();
  });

  /** The controller's constructor logs: its first admin and one pin, in the deploy transaction. */
  const constructorLogs: RawLog[] = [
    makeLog({
      abi: noviControllerAbi,
      eventName: "RoleGranted",
      args: { role: DEFAULT_ADMIN_ROLE, account: ADDR.admin, sender: ADDR.admin },
      address: ADDR.controller,
      blockNumber: DEPLOY.block,
      transactionHash: DEPLOY.tx,
      logIndex: 0,
    }),
    makeLog({
      abi: noviControllerAbi,
      eventName: "BoundTargetSet",
      args: { selector: LEGAL_BODY_GRANTED_SELECTORS[0]!.selector, target: ADDR.legalBodyFactory },
      address: ADDR.controller,
      blockNumber: DEPLOY.block,
      transactionHash: DEPLOY.tx,
      logIndex: 1,
    }),
  ];

  async function tickOver(cfg: MonitorConfig) {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(DEPLOY.block - 1n);
    const { sink, alerts } = collectingSink();
    const monitor = new Monitor({
      rpc: rpcStub({
        head: DEPLOY.block,
        logsFor: (q) =>
          q.event
            ? []
            : constructorLogs.filter(
                (l) =>
                  (Array.isArray(q.address) ? q.address : [q.address]).some(
                    (a) => a?.toLowerCase() === l.address.toLowerCase(),
                  ) &&
                  l.blockNumber >= q.fromBlock &&
                  l.blockNumber <= q.toBlock,
              ),
      }),
      store,
      entities: lookup([]),
      sink,
      cfg,
      log: () => {},
    });
    await monitor.tick();
    return alerts.map((a) => `${a.severity} ${a.rule}`).sort();
  }

  test("a monitor given the proved transaction records the constructor's grant and pin at INFO; one without it pages them", async () => {
    expect(await tickOver({ ...BASE_CFG, controllerDeploy: DEPLOY })).toEqual([
      "INFO controller_bound_target_set",
      "INFO controller_default_admin_granted",
      "INFO controller_role_granted",
    ]);
    expect(await tickOver(BASE_CFG)).toEqual([
      "CRITICAL controller_bound_target_set",
      "CRITICAL controller_default_admin_granted",
      "CRITICAL controller_role_granted",
    ]);
  });
});

describe("the alerts the webhook has not taken are posted again at the end of every tick", () => {
  function deliveringMonitor(
    over: { store?: MonitorStore; deliverPending?: () => Promise<void> } = {},
  ) {
    const store = over.store ?? SqliteMonitorStore.open(":memory:");
    if (store.getCursor() === undefined) store.setCursor(999n);
    const deliverPending = vi.fn(over.deliverPending ?? (async () => {}));
    const lines: { event: string; fields?: Record<string, unknown> }[] = [];
    const monitor = new Monitor({
      rpc: rpcStub({ head: 1000n }),
      store,
      entities: lookup(),
      sink: { emit: async () => {}, deliverPending },
      cfg: BASE_CFG,
      log: (event, fields) => void lines.push({ event, fields }),
    });
    return { monitor, store, deliverPending, lines };
  }

  test("once a tick", async () => {
    const { monitor, deliverPending } = deliveringMonitor();
    await monitor.tick();
    await monitor.tick();
    expect(deliverPending).toHaveBeenCalledTimes(2);
  });

  test("still when the scan or the grant sweep throws, whose error still surfaces", async () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    vi.spyOn(store, "setCursor").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    const { monitor, deliverPending } = deliveringMonitor({ store });
    await expect(monitor.tick()).rejects.toThrow("disk I/O error");
    expect(deliverPending).toHaveBeenCalledTimes(1);
  });

  test("a scan and a sweep that both throw: the scan's error surfaces, the sweep's is one line", async () => {
    const store = SqliteMonitorStore.open(":memory:");
    store.setCursor(999n);
    vi.spyOn(store, "setCursor").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    const { monitor, lines } = deliveringMonitor({
      store,
      deliverPending: async () => {
        throw new Error("database is locked");
      },
    });
    await expect(monitor.tick()).rejects.toThrow("disk I/O error");
    expect(lines.filter((l) => l.event === "monitor_alert_delivery_failed")).toHaveLength(1);
  });

  test("a sweep that throws is one line, and the tick goes on", async () => {
    const { monitor, lines } = deliveringMonitor({
      deliverPending: async () => {
        throw new Error("database is locked");
      },
    });
    await expect(monitor.tick()).resolves.toBeUndefined();
    expect(lines.filter((l) => l.event === "monitor_alert_delivery_failed")).toEqual([
      { event: "monitor_alert_delivery_failed", fields: { message: "database is locked" } },
    ]);
  });
});
