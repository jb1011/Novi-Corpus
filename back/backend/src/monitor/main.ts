import "dotenv/config";
import type { Address } from "viem";
import { legalManagerFactoryAbi } from "../abis/generated";
import { managerAccount, publicClientFor } from "../adapters/arc/clients";
import { verifyDeployByBlock } from "../adapters/arc/wildcardLedger";
import { loadConfig } from "../config/env";
import { opsLog } from "../observability/opsLog";
import { buildAlertSink } from "./alerts";
import { publicBodyCodeReader } from "./bodyCode";
import { SqliteEntityLookup, assertLookupSchema } from "./entityLookup";
import { MonitorConfigError } from "./errors";
import {
  Monitor,
  provedControllerDeploy,
  uniqueAddresses,
  watchedLegalBodyFactories,
} from "./monitor";
import { fromPublicClient } from "./rpc";
import { SqliteMonitorStore } from "./store";

/**
 * `npm run monitor` — the NoviController watcher (design §8, a DEPLOY PREREQUISITE).
 *
 * Composition root, in the shape of api/main.ts: everything is built here and injected, so the
 * loop, the rules and the sinks are all testable without a chain, a webhook or a real database.
 *
 * What this process is NOT: it builds no WalletClient, signs nothing and sends no transaction. It
 * reads the chain, reads legalbody.db READ-ONLY, writes only its own monitor.db, and shouts.
 *
 * It does read the platform key's ADDRESS (`managerAccount(cfg).address`) — the executor identity.
 * That is needed to tell the permanent standing grants apart from a break-glass grant that
 * outlived its ceremony; without it rule 2 would either page forever on the standing set or go
 * blind on grants to an attacker's address. The key material never leaves this function.
 */
async function main() {
  const cfg = loadConfig();

  if (!cfg.controllerAddress)
    throw new MonitorConfigError(
      "CONTROLLER_ADDRESS is required to run the monitor — this watcher exists to observe the NoviController, and a deployment with no controller has nothing for it to watch (start it on the box AFTER the controller cutover, with the same .env as the API)",
    );
  const monitorCfg = cfg.monitor;
  if (!monitorCfg)
    throw new MonitorConfigError("monitor config missing from loadConfig — this is a bug");

  const publicClient = publicClientFor(cfg);
  const rpc = fromPublicClient(publicClient);

  // The configured factory is always watched; MONITOR_WATCH_FACTORIES adds the legacy one, which
  // still owns every pre-cutover agent's creation path.
  const factories: Address[] = uniqueAddresses([
    ...(cfg.factoryAddress ? [cfg.factoryAddress] : []),
    ...monitorCfg.watchFactories,
  ]);
  // The same for the legal-body factory, in its own list: after a redeploy of the same contract
  // the old factory goes in MONITOR_WATCH_LEGAL_BODY_FACTORIES, so the bodies it created stay
  // watched. A factory from before this contract must not: it is read with this build's ABIs.
  const legalBodyFactories = watchedLegalBodyFactories(
    cfg.legalBodyFactory,
    monitorCfg.watchLegalBodyFactories,
  );

  // The controller's creation transaction, proved as the API proves it: its constructor's grants
  // and pins are then recorded at INFO instead of paging. Not proved, they page; the monitor runs.
  const controllerDeploy = await provedControllerDeploy(
    cfg.controllerAddress,
    cfg.controllerDeployTx && cfg.controllerDeployBlock
      ? { tx: cfg.controllerDeployTx, block: BigInt(cfg.controllerDeployBlock) }
      : undefined,
    (controller, tx, block) => verifyDeployByBlock(publicClient, controller, tx, block),
  );

  const store = SqliteMonitorStore.open(monitorCfg.dbPath);
  const entities = new SqliteEntityLookup(cfg.dbPath);
  // Before the loop, and deliberately fatal: a monitor whose entity query cannot run is a monitor
  // that scans, logs `monitor_scanned`, and sees no treasury and no LegalManager proxy at all.
  // The `.catch` at the bottom of this file turns the throw into a non-zero exit (F4).
  assertLookupSchema(entities);
  const sink = buildAlertSink({ store, webhookUrl: cfg.alertWebhookUrl });

  const monitor = new Monitor({
    rpc,
    store,
    entities,
    sink,
    beaconSource: cfg.factoryAddress,
    // The check of each legal body's own code, over the same node (`bodyCode.ts`).
    bodyCode: publicBodyCodeReader(publicClient),
    readBeacon: async (factory) =>
      (await publicClient.readContract({
        address: factory,
        abi: legalManagerFactoryAbi,
        functionName: "beacon",
      })) as Address,
    cfg: {
      controller: cfg.controllerAddress,
      registry: cfg.identityRegistry,
      factories,
      beacons: monitorCfg.watchBeacons,
      legalBodyFactories,
      executor: managerAccount(cfg).address as Address,
      pollMs: monitorCfg.pollSec * 1000,
      grantTtlMs: monitorCfg.grantTtlMin * 60_000,
      lookbackBlocks: monitorCfg.lookbackBlocks,
      controllerDeploy,
    },
  });

  // Addresses and knobs only — never the webhook URL (it is a bearer credential) and never a key.
  opsLog("monitor_start", {
    controller: cfg.controllerAddress,
    registry: cfg.identityRegistry,
    factories,
    legalBodyFactories,
    extraBeacons: monitorCfg.watchBeacons,
    pollSec: monitorCfg.pollSec,
    grantTtlMin: monitorCfg.grantTtlMin,
    lookbackBlocks: monitorCfg.lookbackBlocks,
    controllerDeploy: controllerDeploy ? "proved" : "not proved",
    webhook: cfg.alertWebhookUrl ? "configured" : "none",
    monitorDb: monitorCfg.dbPath,
  });

  const shutdown = (signal: string) => {
    opsLog("monitor_stop", { signal });
    monitor.stop();
    store.close();
    entities.close();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  monitor.start();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
