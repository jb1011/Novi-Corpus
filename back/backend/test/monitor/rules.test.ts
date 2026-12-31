import {
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
  pad,
  toEventSelector,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { describe, expect, test } from "vitest";
import {
  agentTreasuryAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
  legalManagerAbi,
  legalManagerFactoryAbi,
  noviControllerAbi,
} from "../../src/abis/generated";
import {
  CONTROLLER_GRANTED_SELECTORS,
  LEGAL_BODY_GRANTED_SELECTORS,
  LEGAL_BODY_TAKE_BACK_SELECTORS,
  selectorRole,
} from "../../src/adapters/arc/bootVerify";
import { indexEntities } from "../../src/monitor/entityLookup";
import {
  DEFAULT_ADMIN_ROLE,
  WILDCARD_ROLE,
  beaconUpgradedEvent,
  registryMetadataSetEvent,
  registryTransferEvent,
} from "../../src/monitor/events";
import type { RawLog } from "../../src/monitor/rpc";
import {
  SILENT_LEGAL_BODY_EVENTS,
  evaluateLog,
  grantNowStandingAlert,
  isPermanentGrant,
  roleLabel,
  selectorName,
  ttlEscalations,
} from "../../src/monitor/rules";
import type { OpenGrant } from "../../src/monitor/store";
import { ADDR, entity, legalBody, makeLog, ruleContext, ruleDeps } from "./helpers";

const STANDING_ROLE = selectorRole(CONTROLLER_GRANTED_SELECTORS[0]!.selector);
const UNKNOWN_ROLE = pad(toFunctionSelector("function upgradeTo(address)"), {
  dir: "right",
  size: 32,
});
const LEGAL_BODY_ROLE = selectorRole(LEGAL_BODY_GRANTED_SELECTORS[0]!.selector);

function roleGrantedLog(args: { role: string; account: string; sender?: string }, over = {}) {
  return makeLog({
    abi: noviControllerAbi,
    eventName: "RoleGranted",
    args: { sender: ADDR.admin, ...args },
    address: ADDR.controller,
    ...over,
  });
}

describe("rule 1 — controller RoleGranted", () => {
  test("a standing selector role granted to the executor is WARN and is NOT TTL-tracked", async () => {
    const out = await evaluateLog(
      roleGrantedLog({ role: STANDING_ROLE, account: ADDR.executor }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]?.severity).toBe("WARN");
    expect(out.alerts[0]?.rule).toBe("controller_role_granted");
    expect(out.alerts[0]?.detail.roleLabel).toBe(CONTROLLER_GRANTED_SELECTORS[0]?.name);
    // The permanent, boot-verified pairing: paging on it every TTL would train the on-call to
    // ignore this rule.
    expect(out.grants).toHaveLength(0);
  });

  test("a legal-body grant to the executor is WARN and is NOT TTL-tracked", async () => {
    const out = await evaluateLog(
      roleGrantedLog({ role: LEGAL_BODY_ROLE, account: ADDR.executor }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts.map((a) => a.severity)).toEqual(["WARN"]);
    expect(out.alerts[0]?.detail.standingExecutorRole).toBe(true);
    expect(out.alerts[0]?.detail.roleLabel).toBe("LegalBodyFactory.createLegalBody");
    expect(out.grants).toHaveLength(0);
  });

  test("a standing selector role granted to a DIFFERENT account is TTL-tracked", async () => {
    const out = await evaluateLog(
      roleGrantedLog({ role: STANDING_ROLE, account: ADDR.attacker }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.grants).toEqual([
      {
        kind: "open",
        role: STANDING_ROLE.toLowerCase(),
        account: ADDR.attacker.toLowerCase(),
        block: 100n,
        ts: 1_700_000_000_000,
      },
    ]);
  });

  test("WILDCARD is CRITICAL immediately", async () => {
    const out = await evaluateLog(
      roleGrantedLog({ role: WILDCARD_ROLE, account: ADDR.helper }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.detail.wildcard).toBe(true);
    expect(out.alerts[0]?.detail.roleLabel).toBe("WILDCARD_ROLE");
    expect(out.grants).toHaveLength(1);
  });

  test("a role outside the standing set is CRITICAL immediately", async () => {
    const out = await evaluateLog(
      roleGrantedLog({ role: UNKNOWN_ROLE, account: ADDR.helper }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.detail.standingExecutorRole).toBe(false);
  });

  test("rule 5 — DEFAULT_ADMIN_ROLE granted raises a second, distinct CRITICAL", async () => {
    const out = await evaluateLog(
      roleGrantedLog({ role: DEFAULT_ADMIN_ROLE, account: ADDR.attacker }),
      ruleContext(),
      ruleDeps(),
    );
    const rules = out.alerts.map((a) => a.rule);
    expect(rules).toContain("controller_role_granted");
    expect(rules).toContain("controller_default_admin_granted");
    expect(out.alerts.every((a) => a.severity === "CRITICAL")).toBe(true);
    // Distinct dedup keys, or the second alert would be swallowed by the first.
    expect(new Set(out.alerts.map((a) => a.dedupKey)).size).toBe(2);
    // The admin role is permanent by design — never a TTL row.
    expect(out.grants).toHaveLength(0);
  });

  test("dedup key is derived from the log, so a re-scan produces the same key", async () => {
    const log = roleGrantedLog({ role: WILDCARD_ROLE, account: ADDR.helper });
    const a = await evaluateLog(log, ruleContext(), ruleDeps({ now: 1 }));
    const b = await evaluateLog(log, ruleContext(), ruleDeps({ now: 999_999 }));
    expect(a.alerts[0]?.dedupKey).toBe(b.alerts[0]?.dedupKey);
  });
});

describe("rule 3 — controller RoleRevoked", () => {
  test("INFO, and closes the open grant", async () => {
    const log = makeLog({
      abi: noviControllerAbi,
      eventName: "RoleRevoked",
      args: { role: WILDCARD_ROLE, account: ADDR.helper, sender: ADDR.admin },
      address: ADDR.controller,
    });
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts[0]?.severity).toBe("INFO");
    expect(out.grants).toEqual([
      { kind: "close", role: WILDCARD_ROLE.toLowerCase(), account: ADDR.helper.toLowerCase() },
    ]);
  });
});

describe("isPermanentGrant — the one definition rule 2 and the TTL sweep share", () => {
  // Mixed-case on purpose: the executor comes from config checksummed, while the monitor store
  // keeps every account lowercased. The two must still match.
  const EXECUTOR = "0x00000000000000000000000000000000000e1E1E" as const;
  const ctx = ruleContext({ executor: EXECUTOR });

  test("DEFAULT_ADMIN_ROLE is permanent whoever holds it", () => {
    expect(isPermanentGrant(DEFAULT_ADMIN_ROLE, EXECUTOR, ctx)).toBe(true);
    expect(isPermanentGrant(DEFAULT_ADMIN_ROLE, ADDR.attacker, ctx)).toBe(true);
  });

  test("a standing role is permanent only in the executor's hands, in any casing", () => {
    for (const role of [STANDING_ROLE, LEGAL_BODY_ROLE]) {
      expect(isPermanentGrant(role, EXECUTOR, ctx)).toBe(true);
      expect(isPermanentGrant(role.toLowerCase(), EXECUTOR.toLowerCase(), ctx)).toBe(true);
      expect(isPermanentGrant(role, ADDR.attacker, ctx)).toBe(false);
    }
  });

  test("a role outside the standing set is never permanent, even for the executor", () => {
    expect(isPermanentGrant(UNKNOWN_ROLE, EXECUTOR, ctx)).toBe(false);
    expect(isPermanentGrant(WILDCARD_ROLE, EXECUTOR, ctx)).toBe(false);
  });

  test("an account that is not an address is not the executor, and does not throw", () => {
    // The sweep walks stored rows; one bad row must not stop it from paging on the others.
    expect(isPermanentGrant(LEGAL_BODY_ROLE, "not-an-address", ctx)).toBe(false);
  });
});

describe("grantNowStandingAlert — the record of a row the sweep closed", () => {
  test("INFO, keyed by the grant alone, with the role named", () => {
    const role = LEGAL_BODY_ROLE.toLowerCase();
    const account = ADDR.executor.toLowerCase();
    const a = grantNowStandingAlert({ role, account }, ADDR.controller, 1_700_000_000_000);
    expect(a).toEqual({
      severity: "INFO",
      rule: "controller_grant_now_standing",
      subject: ADDR.controller,
      detail: { role, roleLabel: "LegalBodyFactory.createLegalBody", account },
      ts: 1_700_000_000_000,
      // No clock and no interval in the key: a grant becomes standing once.
      dedupKey: `controller_grant_now_standing:${role}:${account}`,
    });
    expect(() => JSON.stringify(a.detail)).not.toThrow();
  });
});

describe("rule 2 — open-grant TTL", () => {
  const ttlMs = 15 * 60_000;
  const grant = (over: Partial<OpenGrant> = {}): OpenGrant => ({
    role: WILDCARD_ROLE.toLowerCase(),
    account: ADDR.helper.toLowerCase(),
    grantedAtBlock: 100n,
    grantedAtTs: 0,
    alertedCount: 0,
    ...over,
  });

  test("silent before the TTL elapses", () => {
    expect(ttlEscalations([grant()], ttlMs - 1, ttlMs, ADDR.controller)).toHaveLength(0);
  });

  test("fires CRITICAL once the TTL elapses", () => {
    const out = ttlEscalations([grant()], ttlMs, ttlMs, ADDR.controller);
    expect(out).toHaveLength(1);
    expect(out[0]?.alert.severity).toBe("CRITICAL");
    expect(out[0]?.alert.rule).toBe("controller_grant_ttl_exceeded");
    expect(out[0]?.alertedCount).toBe(1);
  });

  test("does NOT re-fire inside the same interval (injected clock)", () => {
    const alreadyPaged = grant({ alertedCount: 1 });
    expect(ttlEscalations([alreadyPaged], ttlMs + 1, ttlMs, ADDR.controller)).toHaveLength(0);
    expect(ttlEscalations([alreadyPaged], 2 * ttlMs - 1, ttlMs, ADDR.controller)).toHaveLength(0);
  });

  test("re-fires once per further interval, with a fresh dedup key", () => {
    const first = ttlEscalations([grant()], ttlMs, ttlMs, ADDR.controller)[0];
    const second = ttlEscalations(
      [grant({ alertedCount: 1 })],
      2 * ttlMs,
      ttlMs,
      ADDR.controller,
    )[0];
    expect(second?.alertedCount).toBe(2);
    expect(second?.alert.dedupKey).not.toBe(first?.alert.dedupKey);
    expect(second?.alert.detail.escalation).toBe(2);
  });

  test("a long-dead monitor catches up in one step rather than one interval at a time", () => {
    const out = ttlEscalations([grant()], 10 * ttlMs, ttlMs, ADDR.controller);
    expect(out[0]?.alertedCount).toBe(10);
  });
});

describe("rule 4 — admin lifecycle", () => {
  test("DefaultAdminTransferScheduled is CRITICAL and names the acceptance time", async () => {
    const log = makeLog({
      abi: noviControllerAbi,
      eventName: "DefaultAdminTransferScheduled",
      args: { newAdmin: ADDR.attacker, acceptSchedule: 1_700_086_400n },
      address: ADDR.controller,
    });
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.rule).toBe("controller_admin_transfer_scheduled");
    expect(out.alerts[0]?.detail.acceptableAt).toBe("2023-11-15T22:13:20.000Z");
    expect(out.alerts[0]?.detail.renounce).toBe(false);
  });

  test("a transfer to address(0) is flagged as a RENOUNCE", async () => {
    const log = makeLog({
      abi: noviControllerAbi,
      eventName: "DefaultAdminTransferScheduled",
      args: { newAdmin: zeroAddress, acceptSchedule: 1n },
      address: ADDR.controller,
    });
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts[0]?.detail.renounce).toBe(true);
  });

  test("cancel and delay-change events are CRITICAL", async () => {
    for (const eventName of [
      "DefaultAdminTransferCanceled",
      "DefaultAdminDelayChangeCanceled",
    ] as const) {
      const out = await evaluateLog(
        makeLog({ abi: noviControllerAbi, eventName, args: {}, address: ADDR.controller }),
        ruleContext(),
        ruleDeps(),
      );
      expect(out.alerts[0]?.severity).toBe("CRITICAL");
    }
    const delay = await evaluateLog(
      makeLog({
        abi: noviControllerAbi,
        eventName: "DefaultAdminDelayChangeScheduled",
        args: { newDelay: 60n, effectSchedule: 1_700_000_000n },
        address: ADDR.controller,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(delay.alerts[0]?.severity).toBe("CRITICAL");
    expect(delay.alerts[0]?.detail.newDelaySeconds).toBe("60");
  });
});

describe("rule 11 — Relayed", () => {
  test("recorded as INFO, never paged", async () => {
    const log = makeLog({
      abi: noviControllerAbi,
      eventName: "Relayed",
      args: {
        caller: ADDR.executor,
        target: ADDR.treasury,
        selector: toFunctionSelector("function spend(address,uint256)"),
      },
      address: ADDR.controller,
    });
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts[0]?.severity).toBe("INFO");
    expect(out.alerts[0]?.rule).toBe("controller_relayed");
  });
});

describe("rule 6 — beacon Upgraded", () => {
  test("CRITICAL on a watched beacon", async () => {
    const log = makeLog({
      abi: [beaconUpgradedEvent],
      eventName: "Upgraded",
      args: { implementation: ADDR.attacker },
      address: ADDR.beacon,
    });
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.rule).toBe("beacon_upgraded");
    expect(out.alerts[0]?.detail.implementation).toBe(ADDR.attacker);
  });

  test("ignored on an address nobody asked us to watch", async () => {
    const log = makeLog({
      abi: [beaconUpgradedEvent],
      eventName: "Upgraded",
      args: { implementation: ADDR.attacker },
      // Not `ADDR.body`: a watched legal body's own `Upgraded` has a rule.
      address: "0x0909090909090909090909090909090909090909",
    });
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts).toHaveLength(0);
  });
});

describe("rule 7 — factory ownership", () => {
  test("both the offer and the completion are CRITICAL, on every watched factory", async () => {
    for (const address of [ADDR.factory, ADDR.legacyFactory]) {
      for (const eventName of ["OwnershipTransferStarted", "OwnershipTransferred"] as const) {
        const out = await evaluateLog(
          makeLog({
            abi: legalManagerFactoryAbi,
            eventName,
            args: { previousOwner: ADDR.controller, newOwner: ADDR.attacker },
            address,
          }),
          ruleContext(),
          ruleDeps(),
        );
        expect(out.alerts[0]?.severity).toBe("CRITICAL");
        expect(out.alerts[0]?.subject).toBe(address);
      }
    }
  });
});

describe("the deployment's own events: recognised only in the proved creation transaction", () => {
  const DEPLOY = { tx: `0x${"de".repeat(32)}`, block: 500n };
  const inDeploy = { transactionHash: DEPLOY.tx as `0x${string}`, blockNumber: DEPLOY.block };
  const withDeploy = () => ruleContext({ controllerDeploy: DEPLOY });
  const PIN = LEGAL_BODY_GRANTED_SELECTORS[0]!.selector;

  function boundTargetLog(target: string, over = {}) {
    return makeLog({
      abi: noviControllerAbi,
      eventName: "BoundTargetSet",
      args: { selector: PIN, target },
      address: ADDR.controller,
      ...over,
    });
  }

  function ownershipLog(address: `0x${string}`, previousOwner: string, newOwner: string) {
    return makeLog({
      abi: legalManagerFactoryAbi,
      eventName: "OwnershipTransferred",
      args: { previousOwner, newOwner },
      address,
    });
  }

  const severities = (out: Awaited<ReturnType<typeof evaluateLog>>) =>
    out.alerts.map((a) => `${a.severity} ${a.rule}`);

  test("the seven that paged at a deploy are INFO there: the first admin (two records), the four pins and the factory's first owner", async () => {
    const admin = await evaluateLog(
      roleGrantedLog({ role: DEFAULT_ADMIN_ROLE, account: ADDR.admin }, inDeploy),
      withDeploy(),
      ruleDeps(),
    );
    expect(severities(admin)).toEqual([
      "INFO controller_role_granted",
      "INFO controller_default_admin_granted",
    ]);
    expect(admin.alerts.every((a) => a.detail.atDeploy === true)).toBe(true);
    // Permanent by design, as everywhere: no TTL row.
    expect(admin.grants).toEqual([]);

    for (let i = 0; i < 4; i++) {
      const pin = await evaluateLog(
        boundTargetLog(ADDR.legalBodyFactory, { ...inDeploy, logIndex: i + 1 }),
        withDeploy(),
        ruleDeps(),
      );
      expect(severities(pin)).toEqual(["INFO controller_bound_target_set"]);
      expect(pin.alerts[0]?.detail).toMatchObject({ atDeploy: true, unpinned: false });
    }

    for (const factory of [ADDR.legalBodyFactory, ADDR.factory]) {
      const owned = await evaluateLog(
        ownershipLog(factory, zeroAddress, ADDR.controller),
        ruleContext(),
        ruleDeps(),
      );
      expect(severities(owned)).toEqual(["INFO factory_ownership_transferred"]);
      expect(owned.alerts[0]?.detail.atCreation).toBe(true);
    }
  });

  test("the executor's standing grants in the deploy are INFO, not WARN, and still open no TTL row", async () => {
    for (const role of [STANDING_ROLE, LEGAL_BODY_ROLE]) {
      const out = await evaluateLog(
        roleGrantedLog({ role, account: ADDR.executor }, inDeploy),
        withDeploy(),
        ruleDeps(),
      );
      expect(severities(out)).toEqual(["INFO controller_role_granted"]);
      expect(out.grants).toEqual([]);
    }
  });

  test("the transaction hash is compared in any case", async () => {
    const out = await evaluateLog(
      boundTargetLog(ADDR.legalBodyFactory, {
        transactionHash: DEPLOY.tx.toUpperCase().replace("0X", "0x"),
        blockNumber: DEPLOY.block,
      }),
      withDeploy(),
      ruleDeps(),
    );
    expect(severities(out)).toEqual(["INFO controller_bound_target_set"]);
  });

  test("the same events page as before in another transaction, at another block, or with no proved deploy", async () => {
    const elsewhere = [
      { transactionHash: `0x${"ee".repeat(32)}`, blockNumber: DEPLOY.block },
      { transactionHash: DEPLOY.tx, blockNumber: DEPLOY.block + 1n },
    ];
    for (const [over, ctx] of [
      ...elsewhere.map((o) => [o, withDeploy()] as const),
      [inDeploy, ruleContext()] as const,
    ]) {
      const admin = await evaluateLog(
        roleGrantedLog({ role: DEFAULT_ADMIN_ROLE, account: ADDR.admin }, over),
        ctx,
        ruleDeps(),
      );
      expect(severities(admin)).toEqual([
        "CRITICAL controller_role_granted",
        "CRITICAL controller_default_admin_granted",
      ]);
      const pin = await evaluateLog(boundTargetLog(ADDR.legalBodyFactory, over), ctx, ruleDeps());
      expect(severities(pin)).toEqual(["CRITICAL controller_bound_target_set"]);
      const standing = await evaluateLog(
        roleGrantedLog({ role: STANDING_ROLE, account: ADDR.executor }, over),
        ctx,
        ruleDeps(),
      );
      expect(severities(standing)).toEqual(["WARN controller_role_granted"]);
    }
  });

  test("inside the deploy transaction, WILDCARD, any other role, a standing role to another account and an unpin still page", async () => {
    const wildcard = await evaluateLog(
      roleGrantedLog({ role: WILDCARD_ROLE, account: ADDR.executor }, inDeploy),
      withDeploy(),
      ruleDeps(),
    );
    expect(severities(wildcard)).toEqual(["CRITICAL controller_role_granted"]);
    const unknown = await evaluateLog(
      roleGrantedLog({ role: UNKNOWN_ROLE, account: ADDR.executor }, inDeploy),
      withDeploy(),
      ruleDeps(),
    );
    expect(severities(unknown)).toEqual(["CRITICAL controller_role_granted"]);
    const toAnother = await evaluateLog(
      roleGrantedLog({ role: STANDING_ROLE, account: ADDR.attacker }, inDeploy),
      withDeploy(),
      ruleDeps(),
    );
    expect(severities(toAnother)).toEqual(["WARN controller_role_granted"]);
    const unpin = await evaluateLog(
      boundTargetLog(zeroAddress, inDeploy),
      withDeploy(),
      ruleDeps(),
    );
    expect(severities(unpin)).toEqual(["CRITICAL controller_bound_target_set"]);
  });

  test("a factory's first owner other than the controller, and every later transfer, still page", async () => {
    for (const [previousOwner, newOwner] of [
      [zeroAddress, ADDR.attacker],
      [ADDR.controller, ADDR.attacker],
      [ADDR.attacker, ADDR.controller],
    ]) {
      const out = await evaluateLog(
        ownershipLog(ADDR.legalBodyFactory, previousOwner!, newOwner!),
        withDeploy(),
        ruleDeps(),
      );
      expect(severities(out)).toEqual(["CRITICAL factory_ownership_transferred"]);
    }
  });
});

describe("rule 8 — registry wallet bind (MetadataSet 'agentWallet')", () => {
  const bind = (agentId: bigint, value: string, address = ADDR.registry) =>
    makeLog({
      abi: [registryMetadataSetEvent],
      eventName: "MetadataSet",
      args: {
        agentId,
        indexedMetadataKey: "agentWallet",
        metadataKey: "agentWallet",
        metadataValue: value,
      },
      address,
    });

  test("a bind matching the recorded operator is INFO", async () => {
    const out = await evaluateLog(bind(881938n, ADDR.operator), ruleContext(), ruleDeps());
    expect(out.alerts[0]?.severity).toBe("INFO");
    expect(out.alerts[0]?.detail.outcome).toBe("match");
    expect(out.alerts[0]?.subject).toBe("pub-1");
  });

  test("a bind to any other wallet is CRITICAL — this op has no timelock and no veto", async () => {
    const out = await evaluateLog(bind(881938n, ADDR.attacker), ruleContext(), ruleDeps());
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.detail.outcome).toBe("unexpected_rebind");
    expect(out.alerts[0]?.detail.newWallet).toBe(ADDR.attacker);
  });

  test("a CLEARED binding is CRITICAL", async () => {
    const out = await evaluateLog(bind(881938n, "0x"), ruleContext(), ruleDeps());
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.detail.outcome).toBe("cleared");
  });

  test("another operator's agent on the shared registry is ignored", async () => {
    const out = await evaluateLog(bind(4242n, ADDR.attacker), ruleContext(), ruleDeps());
    expect(out.alerts).toHaveLength(0);
  });

  test("a non-wallet metadata key is ignored", async () => {
    const log = makeLog({
      abi: [registryMetadataSetEvent],
      eventName: "MetadataSet",
      args: {
        agentId: 881938n,
        indexedMetadataKey: "ens",
        metadataKey: "ens",
        metadataValue: "0xdeadbeef",
      },
      address: ADDR.registry,
    });
    expect((await evaluateLog(log, ruleContext(), ruleDeps())).alerts).toHaveLength(0);
  });
});

describe("rule 9 — identity NFT transfer", () => {
  const transfer = (from: string, to: string, tokenId: bigint) =>
    makeLog({
      abi: [registryTransferEvent],
      eventName: "Transfer",
      args: { from, to, tokenId },
      address: ADDR.registry,
    });

  test("a move away from the recorded manager is CRITICAL and warns about the cleared binding", async () => {
    const out = await evaluateLog(
      transfer(ADDR.controller, ADDR.attacker, 881938n),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.rule).toBe("registry_identity_transfer");
    expect(String(out.alerts[0]?.detail.note)).toContain("CLEARS the agentWallet binding");
  });

  test("the MINT leg of our own onboarding is not an alert at all", async () => {
    const out = await evaluateLog(
      transfer(zeroAddress, ADDR.factory, 881938n),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(0);
  });

  test("the factory handing the NFT to the recorded manager is INFO, not a page", async () => {
    const out = await evaluateLog(
      transfer(ADDR.factory, ADDR.controller, 881938n),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]?.severity).toBe("INFO");
  });

  test("a token that is not ours is ignored", async () => {
    const out = await evaluateLog(
      transfer(ADDR.controller, ADDR.attacker, 1n),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(0);
  });
});

describe("rule 10 — treasury policy updates", () => {
  const scheduled = (payout: string) =>
    makeLog({
      abi: agentTreasuryAbi,
      eventName: "PolicyUpdateScheduled",
      args: {
        policyId: `0x${"11".repeat(32)}`,
        cap: 5_000_000n,
        period: 86_400n,
        allowlistOn: false,
        payoutAddress: payout,
        executableAt: 1_700_003_600n,
      },
      address: ADDR.treasury,
    });

  test("WARN when only cap/period move, plus a guardian-notification row", async () => {
    const out = await evaluateLog(
      scheduled(ADDR.operator),
      ruleContext(),
      ruleDeps({ payout: ADDR.operator }),
    );
    expect(out.alerts).toHaveLength(2);
    const [policy, guardian] = out.alerts;
    expect(policy?.severity).toBe("WARN");
    expect(policy?.subject).toBe(ADDR.treasury);
    expect(guardian?.rule).toBe("treasury_guardian_notification");
    // Subject is the ENTITY: this row is what a guardian-facing surface reads.
    expect(guardian?.subject).toBe("pub-1");
    expect(guardian?.detail.guardian).toBe(ADDR.guardian);
    expect(guardian?.detail.vetoDeadline).toBe("2023-11-14T23:13:20.000Z");
    expect(String(guardian?.detail.action)).toContain("vetoPolicyUpdate");
  });

  test("CRITICAL when the scheduled payout differs from the CURRENT on-chain payout", async () => {
    const out = await evaluateLog(
      scheduled(ADDR.attacker),
      ruleContext(),
      ruleDeps({ payout: ADDR.operator }),
    );
    expect(out.alerts.every((a) => a.severity === "CRITICAL")).toBe(true);
    expect(out.alerts[0]?.detail.payoutChanged).toBe(true);
  });

  test("an unreadable current payout stays WARN and says so — never 'unchanged'", async () => {
    const out = await evaluateLog(
      scheduled(ADDR.attacker),
      ruleContext(),
      ruleDeps({ payout: undefined }),
    );
    expect(out.alerts[0]?.severity).toBe("WARN");
    expect(out.alerts[0]?.detail.currentPayoutAddress).toBe("unreadable");
  });

  test("veto and settle are INFO", async () => {
    const vetoed = await evaluateLog(
      makeLog({
        abi: agentTreasuryAbi,
        eventName: "PolicyUpdateVetoed",
        args: { policyId: `0x${"11".repeat(32)}` },
        address: ADDR.treasury,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(vetoed.alerts[0]?.severity).toBe("INFO");

    const updated = await evaluateLog(
      makeLog({
        abi: agentTreasuryAbi,
        eventName: "PolicyUpdated",
        args: {
          cap: 1n,
          period: 2n,
          allowlistOn: true,
          payoutAddress: ADDR.operator,
        },
        address: ADDR.treasury,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(updated.alerts[0]?.severity).toBe("INFO");
  });

  test("a treasury that is not in legalbody.db is ignored", async () => {
    const ctx = ruleContext({ entities: indexEntities([entity({ treasury: null })]) });
    expect((await evaluateLog(scheduled(ADDR.attacker), ctx, ruleDeps())).alerts).toHaveLength(0);
  });
});

describe("alert details are JSON-safe", () => {
  test("every bigint is stringified (JSON.stringify throws on BigInt)", async () => {
    const out = await evaluateLog(
      makeLog({
        abi: agentTreasuryAbi,
        eventName: "PolicyUpdateScheduled",
        args: {
          policyId: `0x${"11".repeat(32)}`,
          cap: 5_000_000n,
          period: 86_400n,
          allowlistOn: false,
          payoutAddress: ADDR.operator,
          executableAt: 1_700_003_600n,
        },
        address: ADDR.treasury,
      }),
      ruleContext(),
      ruleDeps({ payout: ADDR.operator }),
    );
    for (const a of out.alerts) expect(() => JSON.stringify(a.detail)).not.toThrow();
  });
});

describe("roleLabel", () => {
  test("names the standing selectors and the two specials", () => {
    expect(roleLabel(DEFAULT_ADMIN_ROLE)).toBe("DEFAULT_ADMIN_ROLE");
    expect(roleLabel(WILDCARD_ROLE)).toBe("WILDCARD_ROLE");
    expect(roleLabel(STANDING_ROLE)).toBe(CONTROLLER_GRANTED_SELECTORS[0]?.name);
    expect(roleLabel(UNKNOWN_ROLE)).toBe("UNKNOWN_SELECTOR_ROLE");
  });

  test("names the two legal-body roles", () => {
    // Role ids built from the function signatures, independently of the list roleLabel reads.
    const role = (sig: string) => pad(toFunctionSelector(sig), { dir: "right", size: 32 });
    expect(
      roleLabel(
        role(
          "createLegalBody((uint256,address,uint256,bytes32,uint256),bytes,(string,address,uint256,uint256,bytes))",
        ),
      ),
    ).toBe("LegalBodyFactory.createLegalBody");
    expect(roleLabel(role("scheduleOperatingAgreementUpdate(address,bytes32,uint256,bytes)"))).toBe(
      "LegalBodyFactory.scheduleOperatingAgreementUpdate",
    );
  });
});

// ── the OA amendment path (doola design §8) ─────────────────────────────────────────────────

describe("legal manager — the OA amendment path", () => {
  const PROXY = "0x8888888888888888888888888888888888888888";
  const PENDING = `0x${"22".repeat(32)}` as const;
  const STRANGER = `0x${"99".repeat(32)}` as const;
  const EXECUTABLE_AT = 1_700_086_400n;

  const scheduledLog = (newHash: string) =>
    makeLog({
      abi: legalManagerAbi,
      eventName: "AmendmentScheduled",
      args: { newHash, executableAt: EXECUTABLE_AT },
      address: PROXY,
    });

  const pendingCtx = (over: Parameters<typeof entity>[0] = {}) =>
    ruleContext({
      entities: indexEntities([
        entity({ oaManifestPendingHash: PENDING, oaManifestPendingVersion: 2, ...over }),
      ]),
    });

  test("A-monitor-1: a scheduled amendment ALWAYS notifies the guardian, at WARN minimum", async () => {
    const out = await evaluateLog(scheduledLog(PENDING), pendingCtx(), ruleDeps());
    // Two alerts, exactly like the treasury twin: the event, and the notification the guardian is
    // supposed to act on. INFO would never leave the box, so WARN is the floor even when the
    // amendment is entirely expected (audit H3).
    expect(out.alerts).toHaveLength(2);
    const [scheduled, notification] = out.alerts;
    expect(scheduled?.rule).toBe("legal_amendment_scheduled");
    expect(scheduled?.severity).toBe("WARN");
    expect(scheduled?.subject).toBe(PROXY);
    expect(notification?.rule).toBe("legal_amendment_guardian_notification");
    expect(notification?.severity).toBe("WARN");
    // Subject-keyed on the ENTITY, and it names the exact call plus the deadline.
    expect(notification?.subject).toBe("pub-1");
    expect(notification?.detail.guardian).toBe(ADDR.guardian);
    expect(notification?.detail.action).toMatch(
      new RegExp(`cancelOperatingAgreementUpdate\\(${PENDING}\\) on ${PROXY}`),
    );
    expect(notification?.detail.vetoDeadline).toBe(new Date(1_700_086_400_000).toISOString());
    expect(scheduled?.detail.matchesPending).toBe(true);
  });

  test("A-monitor-2: a hash we do not have pending is CRITICAL — on BOTH alerts", async () => {
    const out = await evaluateLog(scheduledLog(STRANGER), pendingCtx(), ruleDeps());
    expect(out.alerts.map((a) => a.severity)).toEqual(["CRITICAL", "CRITICAL"]);
    expect(out.alerts[0]?.detail.matchesPending).toBe(false);
    expect(out.alerts[0]?.detail.expectedPendingHash).toBe(PENDING);
    expect(String(out.alerts[0]?.detail.note)).toMatch(/possible backend compromise/);
  });

  test("A-monitor-3: the DB comparison only ESCALATES — an absent record never suppresses", async () => {
    // Nothing recorded as pending (a stub entity, a lagging write, a wiped row): the chain says an
    // amendment was scheduled, and that is what the guardian must react to.
    const out = await evaluateLog(
      scheduledLog(STRANGER),
      ruleContext({
        entities: indexEntities([
          entity({ oaManifestPendingHash: null, oaManifestPendingVersion: null }),
        ]),
      }),
      ruleDeps(),
    );
    expect(out.alerts.map((a) => a.severity)).toEqual(["CRITICAL", "CRITICAL"]);
    // …and a MATCH still never drops below WARN.
    const matched = await evaluateLog(scheduledLog(PENDING), pendingCtx(), ruleDeps());
    expect(matched.alerts.every((a) => a.severity === "WARN")).toBe(true);
  });

  test("A-monitor-4: a veto is WARN and says what it means for anchoring", async () => {
    const out = await evaluateLog(
      makeLog({
        abi: legalManagerAbi,
        eventName: "AmendmentVetoed",
        args: { newHash: PENDING },
        address: PROXY,
      }),
      pendingCtx(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]?.rule).toBe("legal_amendment_vetoed");
    expect(out.alerts[0]?.severity).toBe("WARN");
    expect(String(out.alerts[0]?.detail.meaning)).toMatch(/blacklisted on chain until liftVeto/);
  });

  test("A-monitor-5: a lifted veto is recorded, not paged — only the guardian can do it", async () => {
    const out = await evaluateLog(
      makeLog({
        abi: legalManagerAbi,
        eventName: "VetoLifted",
        args: { newHash: PENDING },
        address: PROXY,
      }),
      pendingCtx(),
      ruleDeps(),
    );
    expect(out.alerts[0]?.rule).toBe("legal_veto_lifted");
    expect(out.alerts[0]?.severity).toBe("INFO");
  });

  test("A-monitor-6: an execute of the pending hash is INFO; anything else is CRITICAL", async () => {
    const executed = (newHash: string, over: Parameters<typeof entity>[0] = {}) =>
      evaluateLog(
        makeLog({
          abi: legalManagerAbi,
          eventName: "OperatingAgreementUpdated",
          args: { newHash },
          address: PROXY,
        }),
        pendingCtx(over),
        ruleDeps(),
      );

    const ok = await executed(PENDING);
    expect(ok.alerts[0]?.rule).toBe("legal_amendment_executed");
    expect(ok.alerts[0]?.severity).toBe("INFO");

    // The failure the monotonic rules exist to prevent, seen from the outside: a superseded
    // amendment stayed executable forever (contract property 4) and someone executed it.
    const stale = await executed(STRANGER);
    expect(stale.alerts[0]?.severity).toBe("CRITICAL");
    expect(String(stale.alerts[0]?.detail.meaning)).toMatch(/did not have pending/);
  });

  test("A-monitor-7: an anchor that goes BACKWARDS is flagged as a regression", async () => {
    const anchored = `0x${"11".repeat(32)}`;
    const out = await evaluateLog(
      makeLog({
        abi: legalManagerAbi,
        eventName: "OperatingAgreementUpdated",
        args: { newHash: anchored },
        address: PROXY,
      }),
      pendingCtx({ oaManifestAnchoredHash: anchored }),
      ruleDeps(),
    );
    // The chain re-anchored the version we already had while a NEWER one is pending.
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.detail.regression).toBe(true);
    expect(out.alerts[0]?.detail.pendingVersion).toBe(2);
    expect(out.alerts[0]?.detail.anchoredVersion).toBe(1);
  });

  test("A-monitor-8: another operator's LegalManager on the same chain is ignored", async () => {
    const out = await evaluateLog(
      makeLog({
        abi: legalManagerAbi,
        eventName: "AmendmentScheduled",
        args: { newHash: PENDING, executableAt: EXECUTABLE_AT },
        address: "0x1111111111111111111111111111111111111111",
      }),
      pendingCtx(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(0);
  });
});

describe("legal-body factories", () => {
  const NEW_BODY = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB";

  function createdLog(address = ADDR.legalBodyFactory) {
    return makeLog({
      abi: legalBodyFactoryAbi,
      eventName: "LegalBodyCreated",
      args: {
        agentId: 77n,
        legalBody: NEW_BODY,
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
      address,
      blockNumber: 321n,
    });
  }

  test("LegalBodyCreated is INFO, names the body, agent id and guardian, and hands the body over", async () => {
    const out = await evaluateLog(createdLog(), ruleContext(), ruleDeps());
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "INFO",
      rule: "legal_body_created",
      subject: NEW_BODY,
      detail: { body: NEW_BODY, agentId: "77", guardian: ADDR.guardian },
    });
    expect(out.legalBodies).toEqual([
      {
        address: NEW_BODY.toLowerCase(),
        factory: ADDR.legalBodyFactory.toLowerCase(),
        agentId: "77",
        guardian: ADDR.guardian.toLowerCase(),
        block: 321n,
        tx: `0x${"ab".repeat(32)}`,
      },
    ]);
  });

  test("a creation on an address that is not a watched legal-body factory is ignored", async () => {
    const out = await evaluateLog(createdLog(ADDR.helper), ruleContext(), ruleDeps());
    expect(out.alerts).toHaveLength(0);
    expect(out.legalBodies).toBeUndefined();
  });

  describe("the guardian's adoption, read with its creation", () => {
    const AGENT_KEY = "0x4545454545454545454545454545454545454545";
    const OTHER_BODY = "0x5656565656565656565656565656565656565656";
    const STATEMENT = "I adopt the operating agreement of this legal body as its guardian.";
    const SIGNATURE = `0x${"5f".repeat(65)}` as const;

    function adoptedLog(over: { body?: string; address?: Address; tx?: Hex } = {}) {
      return makeLog({
        abi: legalBodyFactoryAbi,
        eventName: "LegalBodyAdopted",
        args: {
          legalBody: over.body ?? NEW_BODY,
          guardian: ADDR.guardian,
          agentKey: AGENT_KEY,
          adoptionDigest: `0x${"ad".repeat(32)}`,
          statement: STATEMENT,
          version: 1n,
          implementation: "0x1010101010101010101010101010101010101010",
          issuedAt: 1_700_000_000n,
          signature: SIGNATURE,
        },
        address: over.address ?? ADDR.legalBodyFactory,
        blockNumber: 321n,
        transactionHash: over.tx ?? `0x${"ab".repeat(32)}`,
        logIndex: 1,
      });
    }

    test("LegalBodyAdopted raises nothing of its own and creates no body", async () => {
      const out = await evaluateLog(adoptedLog(), ruleContext(), ruleDeps());
      expect(out.alerts).toEqual([]);
      expect(out.grants).toEqual([]);
      expect(out.legalBodies).toBeUndefined();
    });

    test("the creation's alert carries the agent's key from the adoption of the same transaction, never its words or its signature", async () => {
      const out = await evaluateLog(
        createdLog(),
        ruleContext(),
        ruleDeps({ siblings: [adoptedLog()] }),
      );
      expect(out.alerts).toHaveLength(1);
      expect(out.alerts[0]).toMatchObject({
        severity: "INFO",
        rule: "legal_body_created",
        detail: { body: NEW_BODY, agentKey: AGENT_KEY },
      });
      const json = JSON.stringify(out.alerts[0]?.detail);
      expect(json).not.toContain(STATEMENT);
      expect(json).not.toContain("5f5f5f5f");
      // The creation's own link signature stays out too.
      expect(json).not.toContain("5e5e5e5e");
    });

    test("an adoption of another body, from another address, in another transaction or that does not decode names no key", async () => {
      const broken = { ...adoptedLog(), topics: adoptedLog().topics.slice(0, 2) };
      for (const sibling of [
        adoptedLog({ body: OTHER_BODY }),
        adoptedLog({ address: ADDR.attacker }),
        adoptedLog({ tx: `0x${"ac".repeat(32)}` }),
        broken,
      ]) {
        const out = await evaluateLog(
          createdLog(),
          ruleContext(),
          ruleDeps({ siblings: [sibling] }),
        );
        expect(out.alerts).toHaveLength(1);
        expect(out.alerts[0]).toMatchObject({
          severity: "INFO",
          rule: "legal_body_created",
          detail: { agentKey: null },
        });
      }
    });
  });

  test("the factory ownership rules fire on a legal-body factory as on the full-product one", async () => {
    for (const address of [ADDR.legalBodyFactory, ADDR.oldLegalBodyFactory]) {
      for (const [eventName, rule] of [
        ["OwnershipTransferStarted", "factory_ownership_transfer_started"],
        ["OwnershipTransferred", "factory_ownership_transferred"],
      ] as const) {
        const out = await evaluateLog(
          makeLog({
            abi: legalBodyFactoryAbi,
            eventName,
            args: { previousOwner: ADDR.controller, newOwner: ADDR.attacker },
            address,
          }),
          ruleContext(),
          ruleDeps(),
        );
        expect(out.alerts).toHaveLength(1);
        expect(out.alerts[0]).toMatchObject({
          severity: "CRITICAL",
          rule,
          subject: address,
          detail: { previousOwner: ADDR.controller, newOwner: ADDR.attacker },
        });
      }
    }
  });
});

describe("legal bodies", () => {
  const HASH = `0x${"5a".repeat(32)}` as const;
  const OTHER_HASH = `0x${"6b".repeat(32)}` as const;

  const AT = 1_800_000_000n;

  /** A legal body's own event, built from the legal body's own generated ABI. */
  function bodyLog(eventName: string, args: Record<string, unknown>) {
    return makeLog({ abi: legalBodyAbi, eventName, args, address: ADDR.body });
  }

  test("DissolutionInitiated is CRITICAL and names the body and the initiator", async () => {
    const out = await evaluateLog(
      bodyLog("DissolutionInitiated", { initiator: ADDR.guardian, executableAt: 1_800_000_000n }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_dissolution_initiated",
      subject: ADDR.body,
      detail: { body: ADDR.body, initiator: ADDR.guardian },
    });
  });

  test("DissolutionCancelled is WARN and names who cancelled it", async () => {
    const out = await evaluateLog(
      bodyLog("DissolutionCancelled", { cancelledBy: ADDR.guardian }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "WARN",
      rule: "legal_body_dissolution_cancelled",
      subject: ADDR.body,
      detail: { body: ADDR.body, cancelledBy: ADDR.guardian },
    });
  });

  test("Recorded, the record each change of a body leaves, raises nothing", async () => {
    const out = await evaluateLog(
      bodyLog("Recorded", { number: 2n, previousBlock: 90n }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out).toEqual({ alerts: [], grants: [] });
  });

  test("Dissolved is WARN", async () => {
    const out = await evaluateLog(bodyLog("Dissolved", {}), ruleContext(), ruleDeps());
    expect(out.alerts[0]).toMatchObject({
      severity: "WARN",
      rule: "legal_body_dissolved",
      detail: { body: ADDR.body },
    });
  });

  test("an amendment the factory holds as pending, with the same time, is WARN, read from the body's own factory", async () => {
    const reads: [string, string][] = [];
    const out = await evaluateLog(
      bodyLog("AmendmentScheduled", { newHash: HASH, executableAt: AT }),
      ruleContext(),
      ruleDeps({
        pending: { newHash: HASH.toUpperCase().replace("0X", "0x") as Hex, executableAt: AT },
        onPendingRead: (f, b) => void reads.push([f, b]),
      }),
    );
    expect(reads).toEqual([[ADDR.legalBodyFactory, ADDR.body]]);
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "WARN",
      rule: "legal_body_amendment_scheduled",
      detail: {
        body: ADDR.body,
        newHash: HASH,
        matchesPending: true,
        vetoDeadline: new Date(Number(AT) * 1000).toISOString(),
        pendingExecutableAt: new Date(Number(AT) * 1000).toISOString(),
        matchesExecutableAt: true,
      },
    });
  });

  test("an amendment whose hash the factory does not hold as pending is CRITICAL: it came from outside the factory", async () => {
    const out = await evaluateLog(
      bodyLog("AmendmentScheduled", { newHash: HASH, executableAt: AT }),
      ruleContext(),
      ruleDeps({ pending: { newHash: OTHER_HASH, executableAt: AT } }),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_amendment_scheduled",
      detail: { newHash: HASH, pendingHash: OTHER_HASH, matchesPending: false },
    });
    expect(String(out.alerts[0]?.detail.note)).toContain("scheduled outside the factory");
  });

  test("an amendment the factory holds as pending from another time is CRITICAL, with its own note", async () => {
    const out = await evaluateLog(
      bodyLog("AmendmentScheduled", { newHash: HASH, executableAt: AT }),
      ruleContext(),
      ruleDeps({ pending: { newHash: HASH, executableAt: AT + 3600n } }),
    );
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_amendment_scheduled",
      detail: {
        newHash: HASH,
        pendingHash: HASH,
        matchesPending: true,
        pendingExecutableAt: new Date(Number(AT + 3600n) * 1000).toISOString(),
        matchesExecutableAt: false,
      },
    });
    const note = String(out.alerts[0]?.detail.note);
    expect(note).toContain("another time");
    expect(note).not.toContain("does not hold this hash");
  });

  test("an unreadable pending slot is CRITICAL, not a match", async () => {
    const out = await evaluateLog(
      bodyLog("AmendmentScheduled", { newHash: HASH, executableAt: AT }),
      ruleContext(),
      ruleDeps({ pending: undefined }),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      detail: {
        pendingHash: "unreadable",
        matchesPending: false,
        pendingExecutableAt: "unreadable",
        matchesExecutableAt: false,
      },
    });
  });

  test("a body whose factory is unknown is CRITICAL, says so, and reads nothing", async () => {
    let reads = 0;
    const out = await evaluateLog(
      bodyLog("AmendmentScheduled", { newHash: HASH, executableAt: AT }),
      ruleContext({
        legalBodies: new Map([[ADDR.body.toLowerCase(), legalBody({ factory: null })]]),
      }),
      ruleDeps({ pending: { newHash: HASH, executableAt: AT }, onPendingRead: () => void reads++ }),
    );
    expect(reads).toBe(0);
    expect(out.alerts[0]?.severity).toBe("CRITICAL");
    expect(out.alerts[0]?.detail).toMatchObject({
      factory: null,
      pendingHash: null,
      pendingExecutableAt: null,
    });
    expect(String(out.alerts[0]?.detail.note)).toMatch(/factory of this legal body is unknown/);
  });

  test("an address outside the body set is ignored", async () => {
    const out = await evaluateLog(
      makeLog({
        abi: legalBodyAbi,
        eventName: "DissolutionInitiated",
        args: { initiator: ADDR.guardian, executableAt: 1n },
        address: ADDR.helper,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(0);
  });
});

describe("legal bodies: a change of the guardian a body names", () => {
  const TX = `0x${"f3".repeat(32)}` as const;
  const OTHER_TX = `0x${"f4".repeat(32)}` as const;
  const NEW_GUARDIAN = "0x6767676767676767676767676767676767676767";
  const OTHER_WALLET = "0x6868686868686868686868686868686868686868";
  const OTHER_BODY = "0x5656565656565656565656565656565656565656";

  /** The body's own `GuardianChanged`, as `setGuardian` emits it. */
  function bodyChanged() {
    return makeLog({
      abi: legalBodyAbi,
      eventName: "GuardianChanged",
      args: { previousGuardian: ADDR.guardian, newGuardian: NEW_GUARDIAN },
      address: ADDR.body,
      transactionHash: TX,
      logIndex: 1,
    });
  }

  /** The factory's `GuardianChanged`, emitted after the body's in the same transaction. */
  function factoryChanged(
    over: { body?: string; newGuardian?: string; tx?: Hex; address?: Address } = {},
  ): RawLog {
    return makeLog({
      abi: legalBodyFactoryAbi,
      eventName: "GuardianChanged",
      args: {
        legalBody: over.body ?? ADDR.body,
        previousGuardian: ADDR.guardian,
        newGuardian: over.newGuardian ?? NEW_GUARDIAN,
        byRecovery: false,
      },
      address: over.address ?? ADDR.legalBodyFactory,
      transactionHash: over.tx ?? TX,
      logIndex: 3,
    });
  }

  async function outsideNote(deps: ReturnType<typeof ruleDeps>, ctx = ruleContext()) {
    const out = await evaluateLog(bodyChanged(), ctx, deps);
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_guardian_changed_outside_factory",
      subject: ADDR.body,
      detail: {
        body: ADDR.body,
        previousGuardian: ADDR.guardian,
        newGuardian: NEW_GUARDIAN,
      },
    });
    expect(out.guardians).toBeUndefined();
    return out.alerts[0]?.detail.note as string;
  }

  test("a change its factory recorded for this body and this wallet in the same transaction raises nothing here", async () => {
    const out = await evaluateLog(
      bodyChanged(),
      ruleContext(),
      ruleDeps({ siblings: [factoryChanged()] }),
    );
    expect(out.alerts).toEqual([]);
  });

  test("with no record from the factory it is CRITICAL", async () => {
    expect(await outsideNote(ruleDeps())).toContain("outside the factory");
  });

  test("the factory's record of another body, of another wallet, or in another transaction does not match", async () => {
    for (const sibling of [
      factoryChanged({ body: OTHER_BODY }),
      factoryChanged({ newGuardian: OTHER_WALLET }),
      factoryChanged({ tx: OTHER_TX }),
    ])
      expect(await outsideNote(ruleDeps({ siblings: [sibling] }))).toContain("outside the factory");
  });

  test("the same event from an address that is not the body's factory does not match", async () => {
    const forged = factoryChanged({ address: ADDR.attacker });
    expect(await outsideNote(ruleDeps({ siblings: [forged] }))).toContain("outside the factory");
  });

  test("a body whose factory is unknown is CRITICAL", async () => {
    const ctx = ruleContext({
      legalBodies: new Map([[ADDR.body.toLowerCase(), legalBody({ factory: null })]]),
    });
    const note = await outsideNote(ruleDeps({ siblings: [factoryChanged()] }), ctx);
    expect(note).toContain("unknown");
  });

  test("a body whose factory is not on the watch list is CRITICAL", async () => {
    const ctx = ruleContext({ legalBodyFactories: new Set() });
    const note = await outsideNote(ruleDeps({ siblings: [factoryChanged()] }), ctx);
    expect(note).toContain("not on the watch list");
  });

  test("a log of the factory that does not decode still escalates: the change stays unmatched", async () => {
    const broken = { ...factoryChanged(), topics: factoryChanged().topics.slice(0, 2) };
    expect(await outsideNote(ruleDeps({ siblings: [broken] }))).toContain("outside the factory");
  });
});

describe("legal-body factories: the changes of a body", () => {
  const TX = `0x${"c1".repeat(32)}` as const;
  const HASH = `0x${"5a".repeat(32)}` as const;
  const OA_HASH = `0x${"ab".repeat(32)}` as const;
  const AT = 1_800_000_000n;
  const AT_ISO = new Date(Number(AT) * 1000).toISOString();
  const NEW_GUARDIAN = "0x6767676767676767676767676767676767676767";
  const RECOVERY = "0x6868686868686868686868686868686868686868";
  const STATEMENT = "I take over as the guardian of this legal body and accept its agreement.";
  const SIGNATURE = `0x${"5f".repeat(65)}` as const;

  /** One of the factory's events about the watched body, in block 600 of transaction TX. */
  function change(eventName: string, args: Record<string, unknown>): RawLog {
    return makeLog({
      abi: legalBodyFactoryAbi,
      eventName,
      args: { legalBody: ADDR.body, ...args },
      address: ADDR.legalBodyFactory,
      blockNumber: 600n,
      transactionHash: TX,
      logIndex: 3,
    });
  }

  async function only(log: RawLog) {
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts).toHaveLength(1);
    expect(out.grants).toEqual([]);
    const a = out.alerts[0]!;
    expect(a.subject).toBe(ADDR.body);
    expect(a.dedupKey).toBe(`${a.rule}:${TX}:3`);
    expect(a.detail).toMatchObject({
      tx: TX,
      block: "600",
      factory: ADDR.legalBodyFactory,
      body: ADDR.body,
    });
    // Every detail is persisted as JSON, and none holds a signature or the words of a statement.
    const json = JSON.stringify(a.detail);
    expect(json).not.toContain(STATEMENT);
    expect(json).not.toContain("5f5f5f5f");
    return { alert: a, out };
  }

  test("an amendment recorded is WARN and says whether this platform relayed it", async () => {
    for (const [recordedBy, byPlatform, phrase] of [
      [ADDR.controller, true, "relayed by this platform"],
      [ADDR.guardian, false, "recorded directly"],
    ] as const) {
      const { alert } = await only(
        change("OperatingAgreementUpdateRecorded", {
          newHash: HASH,
          recordedBy,
          nonce: 3n,
          executableAt: AT,
        }),
      );
      expect(alert).toMatchObject({
        severity: "WARN",
        rule: "legal_body_amendment_recorded",
        detail: { newHash: HASH, recordedBy, byPlatform, nonce: "3", executableAt: AT_ISO },
      });
      expect(String(alert.detail.meaning)).toContain(phrase);
    }
  });

  test("a cancelled amendment is INFO", async () => {
    const { alert } = await only(change("OperatingAgreementUpdateCancelled", { newHash: HASH }));
    expect(alert).toMatchObject({
      severity: "INFO",
      rule: "legal_body_amendment_cancelled",
      detail: { newHash: HASH },
    });
  });

  test("a scheduled change of guardian is CRITICAL, with the two wallets and the time, never the words or the signatures", async () => {
    const { alert } = await only(
      change("GuardianChangeScheduled", {
        currentGuardian: ADDR.guardian,
        newGuardian: NEW_GUARDIAN,
        executableAt: AT,
        operatingAgreementHash: OA_HASH,
        statement: STATEMENT,
        currentGuardianSignature: SIGNATURE,
        newGuardianSignature: `0x${"5f".repeat(64)}1b`,
      }),
    );
    expect(alert).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_guardian_change_scheduled",
      detail: {
        currentGuardian: ADDR.guardian,
        newGuardian: NEW_GUARDIAN,
        executableAt: AT_ISO,
        operatingAgreementHash: OA_HASH,
      },
    });
    expect(alert.detail).not.toHaveProperty("statement");
    expect(alert.detail).not.toHaveProperty("currentGuardianSignature");
    expect(alert.detail).not.toHaveProperty("newGuardianSignature");
  });

  test("a scheduled recovery is CRITICAL, with the recovery wallet and the time, never the words or the signature", async () => {
    const { alert } = await only(
      change("GuardianRecoveryScheduled", {
        currentGuardian: ADDR.guardian,
        recoveryWallet: RECOVERY,
        executableAt: AT,
        operatingAgreementHash: OA_HASH,
        statement: STATEMENT,
        recoverySignature: SIGNATURE,
      }),
    );
    expect(alert).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_guardian_recovery_scheduled",
      detail: {
        currentGuardian: ADDR.guardian,
        recoveryWallet: RECOVERY,
        executableAt: AT_ISO,
        operatingAgreementHash: OA_HASH,
      },
    });
    expect(alert.detail).not.toHaveProperty("statement");
    expect(alert.detail).not.toHaveProperty("recoverySignature");
  });

  test("a cancelled change of guardian is WARN", async () => {
    const { alert } = await only(change("GuardianChangeCancelled", { newGuardian: NEW_GUARDIAN }));
    expect(alert).toMatchObject({
      severity: "WARN",
      rule: "legal_body_guardian_change_cancelled",
      detail: { newGuardian: NEW_GUARDIAN },
    });
  });

  test("a completed change of guardian is CRITICAL and hands the new guardian to the watch set", async () => {
    for (const byRecovery of [false, true]) {
      const { alert, out } = await only(
        change("GuardianChanged", {
          previousGuardian: ADDR.guardian,
          newGuardian: NEW_GUARDIAN,
          byRecovery,
        }),
      );
      expect(alert).toMatchObject({
        severity: "CRITICAL",
        rule: "legal_body_guardian_changed",
        detail: { previousGuardian: ADDR.guardian, newGuardian: NEW_GUARDIAN, byRecovery },
      });
      expect(out.guardians).toEqual([
        {
          address: ADDR.body.toLowerCase(),
          guardian: NEW_GUARDIAN.toLowerCase(),
          block: 600n,
          tx: TX,
        },
      ]);
    }
  });

  test("a recovery wallet set, replaced or removed is WARN and says which", async () => {
    for (const [previousWallet, wallet, outcome] of [
      [zeroAddress, RECOVERY, "set"],
      [RECOVERY, ADDR.helper, "replaced"],
      [RECOVERY, zeroAddress, "removed"],
    ] as const) {
      const { alert } = await only(change("RecoveryWalletSet", { previousWallet, wallet }));
      expect(alert).toMatchObject({
        severity: "WARN",
        rule: "legal_body_recovery_wallet_set",
        detail: { previousWallet, wallet, outcome },
      });
    }
  });

  test("a re-link is WARN, with the agent and both owners", async () => {
    const { alert } = await only(
      change("LegalBodyRelinked", {
        agentId: 4242n,
        previousOwner: ADDR.operator,
        newOwner: ADDR.helper,
      }),
    );
    expect(alert).toMatchObject({
      severity: "WARN",
      rule: "legal_body_relinked",
      detail: { agentId: "4242", previousOwner: ADDR.operator, newOwner: ADDR.helper },
    });
  });

  test("a take-back is CRITICAL, with its public reason", async () => {
    const { alert } = await only(
      change("LegalBodyDisavowed", { reason: "created for the wrong agent" }),
    );
    expect(alert).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_disavowed",
      detail: { reason: "created for the wrong agent" },
    });
  });

  test("the same events from an address that is not a watched legal-body factory are ignored", async () => {
    const log = {
      ...change("GuardianChanged", {
        previousGuardian: ADDR.guardian,
        newGuardian: NEW_GUARDIAN,
        byRecovery: false,
      }),
      address: ADDR.helper,
    };
    const out = await evaluateLog(log, ruleContext(), ruleDeps());
    expect(out.alerts).toEqual([]);
    expect(out.guardians).toBeUndefined();
  });
});

describe("controller BoundTargetSet", () => {
  function boundTargetLog(selector: string, target: string) {
    return makeLog({
      abi: noviControllerAbi,
      eventName: "BoundTargetSet",
      args: { selector, target },
      address: ADDR.controller,
    });
  }

  test("an unpin is CRITICAL and names a legal-body selector by name", async () => {
    const create = LEGAL_BODY_GRANTED_SELECTORS.find(
      (g) => g.name === "LegalBodyFactory.createLegalBody",
    )!;
    const out = await evaluateLog(
      boundTargetLog(create.selector, zeroAddress),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "controller_bound_target_set",
      detail: {
        selector: create.selector,
        selectorName: "LegalBodyFactory.createLegalBody",
        unpinned: true,
      },
    });
  });

  test("a controller selector is named too", async () => {
    const pinned = CONTROLLER_GRANTED_SELECTORS.find(
      (g) => g.name === "IdentityRegistry.setAgentWallet",
    )!;
    const out = await evaluateLog(
      boundTargetLog(pinned.selector, ADDR.registry),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]?.detail).toMatchObject({
      selectorName: "IdentityRegistry.setAgentWallet",
      unpinned: false,
    });
  });

  test("an unknown selector keeps the bare hex", async () => {
    const unknown = toFunctionSelector("function upgradeTo(address)");
    const out = await evaluateLog(boundTargetLog(unknown, zeroAddress), ruleContext(), ruleDeps());
    expect(out.alerts[0]?.detail).toMatchObject({ selectorName: unknown, unpinned: true });
  });
});

describe("legal-body factories: the versions of the body's code", () => {
  const V2 = "0x2020202020202020202020202020202020202020";
  const CODEHASH = `0x${"7c".repeat(32)}` as const;

  function factoryLog(eventName: string, args: Record<string, unknown>) {
    return makeLog({
      abi: legalBodyFactoryAbi,
      eventName,
      args,
      address: ADDR.legalBodyFactory,
      blockNumber: 500n,
    });
  }

  test("a version listed after the first is CRITICAL and names the version and its code", async () => {
    const out = await evaluateLog(
      factoryLog("VersionPublished", { version: 2n, implementation: V2, codehash: CODEHASH }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_version_published",
      subject: ADDR.legalBodyFactory,
      detail: { version: "2", implementation: V2, codehash: CODEHASH },
    });
  });

  test("version 1, which only the factory's constructor lists, is INFO", async () => {
    const out = await evaluateLog(
      factoryLog("VersionPublished", { version: 1n, implementation: V2, codehash: CODEHASH }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "INFO",
      rule: "legal_body_version_published",
      detail: { version: "1" },
    });
  });

  test("a withdrawn version is CRITICAL", async () => {
    const out = await evaluateLog(
      factoryLog("VersionWithdrawn", { version: 2n, implementation: V2 }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_version_withdrawn",
      subject: ADDR.legalBodyFactory,
      detail: { version: "2", implementation: V2 },
    });
  });

  test("a scheduled upgrade is WARN, on the body, with the time it can be carried out", async () => {
    const out = await evaluateLog(
      factoryLog("LegalBodyUpgradeScheduled", {
        legalBody: ADDR.body,
        version: 2n,
        implementation: V2,
        executableAt: 1_800_000_000n,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "WARN",
      rule: "legal_body_upgrade_scheduled",
      subject: ADDR.body,
      detail: {
        body: ADDR.body,
        factory: ADDR.legalBodyFactory,
        version: "2",
        implementation: V2,
        executableAt: new Date(1_800_000_000_000).toISOString(),
      },
    });
  });

  test("a cancelled upgrade and a completed one are INFO, on the body", async () => {
    const cancelled = await evaluateLog(
      factoryLog("LegalBodyUpgradeCancelled", { legalBody: ADDR.body, version: 2n }),
      ruleContext(),
      ruleDeps(),
    );
    expect(cancelled.alerts[0]).toMatchObject({
      severity: "INFO",
      rule: "legal_body_upgrade_cancelled",
      subject: ADDR.body,
      detail: { version: "2" },
    });
    const upgraded = await evaluateLog(
      factoryLog("LegalBodyUpgraded", { legalBody: ADDR.body, version: 2n, implementation: V2 }),
      ruleContext(),
      ruleDeps(),
    );
    expect(upgraded.alerts[0]).toMatchObject({
      severity: "INFO",
      rule: "legal_body_upgraded",
      subject: ADDR.body,
      detail: { version: "2", implementation: V2 },
    });
    expect(String(upgraded.alerts[0]?.detail.meaning)).toContain(
      "the upgrade its guardian signed was carried out",
    );
  });

  describe("a creation on a later version", () => {
    const OTHER_BODY = "0x5656565656565656565656565656565656565656";

    function createdHere(over: { body?: string; address?: Address; tx?: Hex } = {}): RawLog {
      return makeLog({
        abi: legalBodyFactoryAbi,
        eventName: "LegalBodyCreated",
        args: {
          agentId: 4242n,
          legalBody: over.body ?? ADDR.body,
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
        address: over.address ?? ADDR.legalBodyFactory,
        blockNumber: 500n,
        transactionHash: over.tx ?? `0x${"ab".repeat(32)}`,
        logIndex: 4,
      });
    }

    const upgradedAtCreation = () =>
      factoryLog("LegalBodyUpgraded", { legalBody: ADDR.body, version: 2n, implementation: V2 });

    test("the factory's LegalBodyUpgraded in the transaction of the body's creation reads as the version it was created on", async () => {
      const out = await evaluateLog(
        upgradedAtCreation(),
        ruleContext(),
        ruleDeps({ siblings: [createdHere()] }),
      );
      expect(out.alerts).toHaveLength(1);
      expect(out.alerts[0]).toMatchObject({
        severity: "INFO",
        rule: "legal_body_upgraded",
        subject: ADDR.body,
        detail: {
          version: "2",
          implementation: V2,
          atCreation: true,
          meaning: "this legal body was created on this version",
        },
      });
    });

    test("the creation of another body, from another address, in another transaction or that does not decode leaves the upgrade's meaning", async () => {
      const broken = { ...createdHere(), topics: createdHere().topics.slice(0, 2) };
      for (const sibling of [
        createdHere({ body: OTHER_BODY }),
        createdHere({ address: ADDR.attacker }),
        createdHere({ tx: `0x${"ac".repeat(32)}` }),
        broken,
      ]) {
        const out = await evaluateLog(
          upgradedAtCreation(),
          ruleContext(),
          ruleDeps({ siblings: [sibling] }),
        );
        expect(out.alerts[0]?.severity).toBe("INFO");
        expect(out.alerts[0]?.detail).not.toHaveProperty("atCreation");
        expect(String(out.alerts[0]?.detail.meaning)).toContain(
          "the upgrade its guardian signed was carried out",
        );
      }
    });
  });

  test("the ownership events of a factory still page", async () => {
    const out = await evaluateLog(
      factoryLog("OwnershipTransferStarted", {
        previousOwner: ADDR.controller,
        newOwner: ADDR.attacker,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "factory_ownership_transfer_started",
    });
  });

  test("every detail survives JSON", async () => {
    const out = await evaluateLog(
      factoryLog("LegalBodyUpgradeScheduled", {
        legalBody: ADDR.body,
        version: 2n,
        implementation: V2,
        executableAt: 1_800_000_000n,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(() => JSON.stringify(out.alerts)).not.toThrow();
  });
});

describe("legal bodies: the Upgraded a body emits when its code is set", () => {
  const V1 = "0x1010101010101010101010101010101010101010";
  const V2 = "0x2020202020202020202020202020202020202020";
  const TX = `0x${"f1".repeat(32)}` as const;
  const OTHER_TX = `0x${"f2".repeat(32)}` as const;
  const OTHER_BODY = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB";

  function bodyUpgraded(implementation: string) {
    return makeLog({
      abi: [beaconUpgradedEvent],
      eventName: "Upgraded",
      args: { implementation },
      address: ADDR.body,
      transactionHash: TX,
      logIndex: 1,
    });
  }

  function factoryUpgraded(over: { body?: string; implementation?: string; tx?: `0x${string}` }) {
    return makeLog({
      abi: legalBodyFactoryAbi,
      eventName: "LegalBodyUpgraded",
      args: {
        legalBody: over.body ?? ADDR.body,
        version: 2n,
        implementation: over.implementation ?? V2,
      },
      address: ADDR.legalBodyFactory,
      transactionHash: over.tx ?? TX,
      logIndex: 2,
    });
  }

  function factoryCreated(over: { body?: string; tx?: `0x${string}` } = {}) {
    return makeLog({
      abi: legalBodyFactoryAbi,
      eventName: "LegalBodyCreated",
      args: {
        agentId: 4242n,
        legalBody: over.body ?? ADDR.body,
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
      address: ADDR.legalBodyFactory,
      transactionHash: over.tx ?? TX,
      logIndex: 2,
    });
  }

  async function outsideNote(deps: ReturnType<typeof ruleDeps>, ctx = ruleContext()) {
    const out = await evaluateLog(bodyUpgraded(V2), ctx, deps);
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "legal_body_upgraded_outside_factory",
      subject: ADDR.body,
      detail: { body: ADDR.body, implementation: V2 },
    });
    return out.alerts[0]?.detail.note as string;
  }

  test("an upgrade its factory recorded in the same transaction raises nothing here", async () => {
    const out = await evaluateLog(
      bodyUpgraded(V2),
      ruleContext(),
      ruleDeps({ siblings: [factoryUpgraded({})] }),
    );
    expect(out.alerts).toEqual([]);
  });

  test("with no record from the factory it is CRITICAL", async () => {
    expect(await outsideNote(ruleDeps())).toContain("outside the factory");
  });

  test("the factory's record of another body's upgrade does not match", async () => {
    const note = await outsideNote(ruleDeps({ siblings: [factoryUpgraded({ body: OTHER_BODY })] }));
    expect(note).toContain("outside the factory");
  });

  test("the factory's record of an upgrade to other code does not match", async () => {
    const note = await outsideNote(
      ruleDeps({ siblings: [factoryUpgraded({ implementation: V1 })] }),
    );
    expect(note).toContain("outside the factory");
  });

  test("the factory's record in another transaction does not match", async () => {
    const note = await outsideNote(ruleDeps({ siblings: [factoryUpgraded({ tx: OTHER_TX })] }));
    expect(note).toContain("outside the factory");
  });

  test("the same event from an address that is not the body's factory does not match", async () => {
    const forged = { ...factoryUpgraded({}), address: ADDR.attacker };
    expect(await outsideNote(ruleDeps({ siblings: [forged] }))).toContain("outside the factory");
  });

  test("the Upgraded of a body's creation, to version 1 of its factory, raises nothing", async () => {
    const asked: string[] = [];
    const out = await evaluateLog(
      bodyUpgraded(V1),
      ruleContext(),
      ruleDeps({
        siblings: [factoryCreated()],
        firstVersion: V1,
        onFirstVersionRead: (f) => asked.push(f),
      }),
    );
    expect(out.alerts).toEqual([]);
    expect(asked).toEqual([ADDR.legalBodyFactory]);
  });

  test("both Upgraded of a creation on a later version raise nothing: the first through the creation, the second through the factory's LegalBodyUpgraded", async () => {
    // As the factory creates a body on version 2: the proxy is built on version 1, then moved to
    // version 2 in the same transaction, and the factory records both.
    const siblings = [factoryUpgraded({}), factoryCreated()];
    const deps = ruleDeps({ siblings, firstVersion: V1 });
    const first = await evaluateLog(bodyUpgraded(V1), ruleContext(), deps);
    const second = await evaluateLog({ ...bodyUpgraded(V2), logIndex: 2 }, ruleContext(), deps);
    expect(first.alerts).toEqual([]);
    expect(second.alerts).toEqual([]);
  });

  test("a creation on code that is not version 1 is CRITICAL", async () => {
    const note = await outsideNote(ruleDeps({ siblings: [factoryCreated()], firstVersion: V1 }));
    expect(note).toContain("not version 1");
  });

  test("a creation whose version 1 could not be read is CRITICAL, not assumed", async () => {
    const note = await outsideNote(ruleDeps({ siblings: [factoryCreated()] }));
    expect(note).toContain("could not be read");
  });

  test("the creation of another body in the same transaction does not match", async () => {
    const note = await outsideNote(
      ruleDeps({ siblings: [factoryCreated({ body: OTHER_BODY })], firstVersion: V2 }),
    );
    expect(note).toContain("outside the factory");
  });

  test("a body whose factory is unknown is CRITICAL", async () => {
    const ctx = ruleContext({
      legalBodies: new Map([[ADDR.body.toLowerCase(), legalBody({ factory: null })]]),
    });
    const note = await outsideNote(ruleDeps({ siblings: [factoryUpgraded({})] }), ctx);
    expect(note).toContain("unknown");
  });

  test("a body whose factory is not on the watch list is CRITICAL", async () => {
    const ctx = ruleContext({ legalBodyFactories: new Set() });
    const note = await outsideNote(ruleDeps({ siblings: [factoryUpgraded({})] }), ctx);
    expect(note).toContain("not on the watch list");
  });

  test("a log of the factory that does not decode leaves the upgrade unmatched", async () => {
    const broken = { ...factoryUpgraded({}), topics: factoryUpgraded({}).topics.slice(0, 2) };
    expect(await outsideNote(ruleDeps({ siblings: [broken] }))).toContain("outside the factory");
  });
});

describe("the two release selectors: named, never standing", () => {
  // Role ids built from the function signatures, independently of the list the rules read.
  const role = (sig: string) => pad(toFunctionSelector(sig), { dir: "right", size: 32 });
  const PUBLISH = role("publishVersion(address)");
  const WITHDRAW = role("withdrawVersion(uint256)");

  test("roleLabel names them", () => {
    expect(roleLabel(PUBLISH)).toBe("LegalBodyFactory.publishVersion");
    expect(roleLabel(WITHDRAW)).toBe("LegalBodyFactory.withdrawVersion");
  });

  test("a grant of one is CRITICAL at once, even to the executor, and is tracked for its TTL", async () => {
    for (const r of [PUBLISH, WITHDRAW]) {
      const out = await evaluateLog(
        roleGrantedLog({ role: r, account: ADDR.executor }),
        ruleContext(),
        ruleDeps(),
      );
      expect(out.alerts[0]).toMatchObject({
        severity: "CRITICAL",
        rule: "controller_role_granted",
        detail: { standingExecutorRole: false },
      });
      expect(out.grants).toHaveLength(1);
      expect(isPermanentGrant(r, ADDR.executor, ruleContext())).toBe(false);
    }
  });
});

describe("the take-back selector: named, never standing", () => {
  // Built from the function signature, independently of the list the rules read.
  const TAKE_BACK = toFunctionSelector("disavowLegalBody(address,string)");
  const TAKE_BACK_ROLE = pad(TAKE_BACK, { dir: "right", size: 32 });

  test("it is the selector the start check pins", () => {
    expect(LEGAL_BODY_TAKE_BACK_SELECTORS).toEqual([TAKE_BACK]);
  });

  test("roleLabel and selectorName name it", () => {
    expect(roleLabel(TAKE_BACK_ROLE)).toBe("LegalBodyFactory.disavowLegalBody");
    expect(selectorName(TAKE_BACK)).toBe("LegalBodyFactory.disavowLegalBody");
  });

  test("a grant of it is CRITICAL at once, even to the executor, and is tracked for its TTL", async () => {
    const out = await evaluateLog(
      roleGrantedLog({ role: TAKE_BACK_ROLE, account: ADDR.executor }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "controller_role_granted",
      detail: { roleLabel: "LegalBodyFactory.disavowLegalBody", standingExecutorRole: false },
    });
    expect(out.grants).toHaveLength(1);
    expect(isPermanentGrant(TAKE_BACK_ROLE, ADDR.executor, ruleContext())).toBe(false);
  });

  test("its unpin on the controller is CRITICAL and names it", async () => {
    const out = await evaluateLog(
      makeLog({
        abi: noviControllerAbi,
        eventName: "BoundTargetSet",
        args: { selector: TAKE_BACK, target: zeroAddress },
        address: ADDR.controller,
      }),
      ruleContext(),
      ruleDeps(),
    );
    expect(out.alerts[0]).toMatchObject({
      severity: "CRITICAL",
      rule: "controller_bound_target_set",
      detail: { selectorName: "LegalBodyFactory.disavowLegalBody", unpinned: true },
    });
  });
});

describe("a log this build cannot read, from a watched legal-body contract", () => {
  const KIND = "legal_body_log_unreadable";
  // Exactly these: no data words, no other topics, no error text.
  const KEYS = ["address", "block", "logIndex", "reason", "topic0", "tx"];
  const TX = `0x${"d1".repeat(32)}` as const;
  const UNKNOWN = toEventSelector("event SomethingElse(address indexed legalBody, uint256 value)");

  /** A log at block 700, index 4 of TX, with topics and data as given. */
  function raw(address: Address, topics: Hex[], data: Hex = "0x"): RawLog {
    return { address, topics, data, blockNumber: 700n, transactionHash: TX, logIndex: 4 };
  }

  function only(out: Awaited<ReturnType<typeof evaluateLog>>) {
    expect(out.alerts).toHaveLength(1);
    const a = out.alerts[0]!;
    expect(Object.keys(a.detail).sort()).toEqual(KEYS);
    expect(a.dedupKey).toBe(`${KIND}:${TX}:4`);
    expect(out.grants).toEqual([]);
    expect(out.legalBodies ?? []).toEqual([]);
    expect(out.guardians ?? []).toEqual([]);
    return a;
  }

  test("an unknown topic from a watched factory is WARN unknown_topic, on the factory", async () => {
    const out = await evaluateLog(
      raw(ADDR.legalBodyFactory, [UNKNOWN, pad(ADDR.body)], pad("0x01")),
      ruleContext(),
      ruleDeps(),
    );
    expect(only(out)).toMatchObject({
      severity: "WARN",
      rule: KIND,
      subject: ADDR.legalBodyFactory,
      detail: {
        tx: TX,
        block: "700",
        logIndex: 4,
        address: ADDR.legalBodyFactory,
        topic0: UNKNOWN,
        reason: "unknown_topic",
      },
    });
    expect(out.unreadable).toBeUndefined();
  });

  test("an unknown topic from a watched body is WARN unknown_topic, on the body", async () => {
    const out = await evaluateLog(
      raw(ADDR.body, [UNKNOWN, pad(ADDR.guardian)], pad("0x01")),
      ruleContext(),
      ruleDeps(),
    );
    expect(only(out)).toMatchObject({
      severity: "WARN",
      rule: KIND,
      subject: ADDR.body,
      detail: { address: ADDR.body, topic0: UNKNOWN, reason: "unknown_topic" },
    });
  });

  test("an event of the full product's LegalManager that a body does not have is unknown_topic", async () => {
    const vetoed = makeLog({
      abi: legalManagerAbi,
      eventName: "DissolutionVetoed",
      args: { vetoedBy: ADDR.guardian },
      address: ADDR.body,
      blockNumber: 700n,
      transactionHash: TX,
      logIndex: 4,
    });
    const a = only(await evaluateLog(vetoed, ruleContext(), ruleDeps()));
    expect(a).toMatchObject({ severity: "WARN", subject: ADDR.body });
    expect(a.detail.reason).toBe("unknown_topic");
  });

  test("a log with no topic from a watched factory or body is unknown_topic, with no topic0", async () => {
    for (const address of [ADDR.legalBodyFactory, ADDR.body]) {
      const a = only(await evaluateLog(raw(address, [], pad("0x01")), ruleContext(), ruleDeps()));
      expect(a).toMatchObject({ severity: "WARN", rule: KIND, subject: address });
      expect(a.detail).toMatchObject({ topic0: null, reason: "unknown_topic", address });
    }
  });

  test("a known factory topic whose data does not decode is WARN decode_failed, on the body its topics name; the error stays out of the alert", async () => {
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
    const out = await evaluateLog(
      raw(ADDR.legalBodyFactory, [...good.topics], "0x1234"),
      ruleContext(),
      ruleDeps(),
    );
    expect(only(out)).toMatchObject({
      severity: "WARN",
      rule: KIND,
      subject: ADDR.body,
      detail: {
        address: ADDR.legalBodyFactory,
        topic0: good.topics[0],
        reason: "decode_failed",
      },
    });
    // The error is for the ops line only.
    expect(out.unreadable).toBeInstanceOf(Error);
    expect(JSON.stringify(out.alerts)).not.toContain((out.unreadable as Error).message);
    // No change of guardian is handed on from a log that does not decode.
    expect(out.guardians ?? []).toEqual([]);
  });

  test("a known factory topic whose topics name no body is decode_failed on the factory", async () => {
    const good = makeLog({
      abi: legalBodyFactoryAbi,
      eventName: "LegalBodyDisavowed",
      args: { legalBody: ADDR.body, reason: "a reason" },
      address: ADDR.legalBodyFactory,
    });
    const a = only(
      await evaluateLog(
        raw(ADDR.legalBodyFactory, [good.topics[0]!], good.data),
        ruleContext(),
        ruleDeps(),
      ),
    );
    expect(a).toMatchObject({ severity: "WARN", subject: ADDR.legalBodyFactory });
    expect(a.detail.reason).toBe("decode_failed");
  });

  test("a known body topic whose data does not decode is WARN decode_failed, on the body", async () => {
    const good = makeLog({
      abi: legalBodyAbi,
      eventName: "DissolutionInitiated",
      args: { initiator: ADDR.guardian, executableAt: 1_800_000_000n },
      address: ADDR.body,
    });
    const out = await evaluateLog(
      raw(ADDR.body, [...good.topics], "0x12"),
      ruleContext(),
      ruleDeps(),
    );
    expect(only(out)).toMatchObject({
      severity: "WARN",
      rule: KIND,
      subject: ADDR.body,
      detail: { address: ADDR.body, topic0: good.topics[0], reason: "decode_failed" },
    });
    expect(out.unreadable).toBeInstanceOf(Error);
  });

  test("the known topics with no rule raise nothing: the body's six and the factory's EIP712DomainChanged", async () => {
    const H = `0x${"5a".repeat(32)}` as const;
    const silent = [
      makeLog({
        abi: legalBodyAbi,
        eventName: "OperatingAgreementUpdated",
        args: { newHash: H },
        address: ADDR.body,
      }),
      makeLog({
        abi: legalBodyAbi,
        eventName: "AmendmentVetoed",
        args: { newHash: H },
        address: ADDR.body,
      }),
      makeLog({
        abi: legalBodyAbi,
        eventName: "VetoLifted",
        args: { newHash: H },
        address: ADDR.body,
      }),
      makeLog({
        abi: legalBodyAbi,
        eventName: "AssetsSwept",
        args: { token: ADDR.helper, payoutTo: ADDR.operator, amount: 5n },
        address: ADDR.body,
      }),
      makeLog({
        abi: legalBodyAbi,
        eventName: "NativeSwept",
        args: { payoutTo: ADDR.operator, amount: 5n },
        address: ADDR.body,
      }),
      makeLog({
        abi: legalBodyAbi,
        eventName: "Initialized",
        args: { version: 1n },
        address: ADDR.body,
      }),
      makeLog({
        abi: legalBodyFactoryAbi,
        eventName: "EIP712DomainChanged",
        args: {},
        address: ADDR.legalBodyFactory,
      }),
    ];
    for (const log of silent) {
      const out = await evaluateLog(log, ruleContext(), ruleDeps());
      expect(out.alerts, log.topics[0]).toEqual([]);
      expect(out.unreadable).toBeUndefined();
    }
  });

  test("every event of the two generated ABIs is known: none is unreadable", async () => {
    const sample = (type: string, name: string): unknown => {
      if (name === "legalBody") return ADDR.body;
      if (type === "address") return ADDR.helper;
      if (type === "bool") return false;
      if (type === "string") return "";
      if (type === "bytes") return "0x";
      if (type.startsWith("bytes")) return `0x${"00".repeat(Number(type.slice(5)))}`;
      return 1n;
    };
    for (const [abi, address] of [
      [legalBodyFactoryAbi, ADDR.legalBodyFactory],
      [legalBodyAbi, ADDR.body],
    ] as const) {
      const events = (abi as Abi).filter((i): i is AbiEvent => i.type === "event");
      expect(events.length).toBeGreaterThan(0);
      for (const item of events) {
        const args = Object.fromEntries(
          item.inputs.map((i) => [i.name, sample(i.type, i.name ?? "")]),
        );
        const log = makeLog({ abi, eventName: item.name, args, address });
        const out = await evaluateLog(log, ruleContext(), ruleDeps());
        expect(
          out.alerts.filter((a) => a.rule === KIND),
          item.name,
        ).toEqual([]);
        expect(out.unreadable, item.name).toBeUndefined();
      }
    }
  });

  test("every event of the two generated ABIs raises an alert of its own, or is on the one list of silent events the rules state (SILENT_LEGAL_BODY_EVENTS), and then raises none: an event a regenerated ABI adds with no rule fails here", async () => {
    // The values of the test above: the body for `legalBody`, a helper for every other address,
    // none of them the body's recorded guardian, so a rule that compares sees a change.
    const sample = (type: string, name: string): unknown => {
      if (name === "legalBody") return ADDR.body;
      if (type === "address") return ADDR.helper;
      if (type === "bool") return false;
      if (type === "string") return "";
      if (type === "bytes") return "0x";
      if (type.startsWith("bytes")) return `0x${"00".repeat(Number(type.slice(5)))}`;
      return 1n;
    };
    for (const [abi, address, silent] of [
      [legalBodyFactoryAbi, ADDR.legalBodyFactory, SILENT_LEGAL_BODY_EVENTS.factory],
      [legalBodyAbi, ADDR.body, SILENT_LEGAL_BODY_EVENTS.body],
    ] as const) {
      const events = (abi as Abi).filter((i): i is AbiEvent => i.type === "event");
      const names = events.map((e) => e.name);
      // The list names events of its own ABI only, once each: a name an ABI no longer has fails.
      for (const name of silent) expect(names, name).toContain(name);
      expect(new Set(silent).size).toBe(silent.length);
      for (const item of events) {
        const args = Object.fromEntries(
          item.inputs.map((i) => [i.name, sample(i.type, i.name ?? "")]),
        );
        const log = makeLog({ abi, eventName: item.name, args, address });
        const out = await evaluateLog(log, ruleContext(), ruleDeps());
        const own = out.alerts.filter((a) => a.rule !== KIND);
        if ((silent as readonly string[]).includes(item.name))
          expect(own, `${item.name} is on the silent list`).toEqual([]);
        else expect(own.length, `${item.name} has no rule`).toBeGreaterThan(0);
      }
    }
  });

  test("an unknown topic from an address that is not watched, or from the other watched contracts, still raises nothing", async () => {
    for (const address of [
      ADDR.attacker,
      ADDR.controller,
      ADDR.beacon,
      ADDR.factory,
      ADDR.registry,
      ADDR.treasury,
      "0x8888888888888888888888888888888888888888" as Address,
    ]) {
      const out = await evaluateLog(
        raw(address, [UNKNOWN, pad(ADDR.body)], pad("0x01")),
        ruleContext(),
        ruleDeps(),
      );
      expect(out.alerts, address).toEqual([]);
      const none = await evaluateLog(raw(address, [], "0x"), ruleContext(), ruleDeps());
      expect(none.alerts, address).toEqual([]);
    }
  });

  test("a body off the watch set, or a factory off the watch list, raises nothing for an unknown topic", async () => {
    const ctx = ruleContext({ legalBodies: new Map(), legalBodyFactories: new Set() });
    for (const address of [ADDR.body, ADDR.legalBodyFactory]) {
      const out = await evaluateLog(raw(address, [UNKNOWN], pad("0x01")), ctx, ruleDeps());
      expect(out.alerts, address).toEqual([]);
    }
  });
});
