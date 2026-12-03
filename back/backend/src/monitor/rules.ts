import {
  type Abi,
  type Address,
  type Hex,
  decodeEventLog,
  getAddress,
  isAddress,
  isAddressEqual,
  zeroAddress,
} from "viem";
import {
  agentTreasuryAbi,
  legalBodyFactoryAbi,
  legalManagerAbi,
  legalManagerFactoryAbi,
  noviControllerAbi,
} from "../abis/generated";
import {
  CONTROLLER_GRANTED_SELECTORS,
  LEGAL_BODY_GRANTED_SELECTORS,
  LEGAL_BODY_RELEASE_SELECTORS,
  selectorRole,
} from "../adapters/arc/bootVerify";
import type { Alert, Severity } from "./alerts";
import type { EntityIndex, MonitoredEntity, WatchedLegalBody } from "./entityLookup";
import {
  AGENT_WALLET_KEY,
  DEFAULT_ADMIN_ROLE,
  TOPIC,
  WILDCARD_ROLE,
  beaconUpgradedEvent,
  registryMetadataSetEvent,
  registryTransferEvent,
} from "./events";
import type { RawLog } from "./rpc";
import { logKey } from "./scan";
import type { OpenGrant, SeenLegalBody } from "./store";

/**
 * The rule set from docs/design/2026-08-13-novi-controller-design.md §8.
 *
 * Design premise, stated once because every severity below follows from it: the controller's 24h
 * admin delay and the treasury's policy timelock are REACTION WINDOWS, not automatic defenses.
 * `grantRole` is instant; a breached backend can schedule a policy and then spend to it. Nothing
 * here prevents an attack — it exists so a human is looking during the window in which a human can
 * still act. That is why so many rules are CRITICAL and why INFO rows are written at all (they are
 * the trail you read afterwards to answer "was this us?").
 */

export interface RuleContext {
  controller: Address;
  registry: Address;
  /** lowercased */
  factories: ReadonlySet<string>;
  /** lowercased */
  beacons: ReadonlySet<string>;
  /** lowercased LegalBodyFactory addresses: the configured one plus the watch list. */
  legalBodyFactories: ReadonlySet<string>;
  /** lowercased body address -> the legal body as the monitor knows it. */
  legalBodies: ReadonlyMap<string, WatchedLegalBody>;
  /** The platform signing key's ADDRESS. Needed to tell the permanent standing grant apart from a
   *  ceremony grant; the monitor never holds the key itself (see main.ts). */
  executor: Address;
  /** lowercased role ids of the standing executor selectors. */
  standingRoles: ReadonlySet<string>;
  entities: EntityIndex;
  /**
   * The transaction that created `controller` (hash lowercased) and its block, set only once the
   * monitor proved at its start that this transaction created it (`verifyDeployByBlock`). The
   * grants and pins its constructor emitted are the deployment, recorded at INFO
   * ({atControllerDeploy}). Unset, nothing is recognised and they page as any other.
   */
  controllerDeploy?: { tx: string; block: bigint };
}

export interface RuleDeps {
  now(): number;
  /** Current on-chain `payoutAddress` of a treasury; undefined when the read failed. */
  currentPayout(treasury: Address): Promise<Address | undefined>;
  /** `factory.pendingAmendment(body)` on chain; undefined when the read failed. */
  pendingAmendment(factory: Address, body: Address): Promise<Hex | undefined>;
  /** Every log the monitor read from the transaction of `log`, `log` included. */
  sameTransaction(log: RawLog): readonly RawLog[];
  /** `factory.implementation()` on chain: version 1 of the body's code, the one every body is
   *  created on. undefined when the read failed. */
  firstVersion(factory: Address): Promise<Address | undefined>;
}

/** A grant to start tracking for TTL, or one to close. */
export type GrantOp =
  | { kind: "open"; role: string; account: string; block: bigint; ts: number }
  | { kind: "close"; role: string; account: string };

export interface RuleOutcome {
  alerts: Alert[];
  grants: GrantOp[];
  /** Legal bodies whose creation this log records; the monitor appends them to its own set. */
  legalBodies?: SeenLegalBody[];
}

const EMPTY: RuleOutcome = { alerts: [], grants: [] };

/** JSON.stringify throws on BigInt, and every alert detail is persisted as JSON. */
function s(v: bigint | number | string): string {
  return v.toString();
}

/** uint48/uint256 chain seconds -> ISO, so an operator reads a deadline instead of an epoch. */
function isoFromSeconds(seconds: bigint): string {
  return new Date(Number(seconds) * 1000).toISOString();
}

/**
 * Every selector this build can name: the executor's standing grants (the controller's seven and
 * the two legal-body grants) and the two release selectors, which are pinned and granted to no
 * one. Naming a release selector does not make it standing: a grant of one still pages as a role
 * outside the standing set, and the page then says which function it opens.
 */
const NAMED_SELECTORS = [
  ...CONTROLLER_GRANTED_SELECTORS,
  ...LEGAL_BODY_GRANTED_SELECTORS,
  ...LEGAL_BODY_RELEASE_SELECTORS,
];

/** "AgentTreasury.schedulePolicyUpdate" for a selector role this build can name
 *  ({NAMED_SELECTORS}); a label for the specials. */
export function roleLabel(role: Hex): string {
  const lower = role.toLowerCase();
  if (lower === DEFAULT_ADMIN_ROLE) return "DEFAULT_ADMIN_ROLE";
  if (lower === WILDCARD_ROLE) return "WILDCARD_ROLE";
  const known = NAMED_SELECTORS.find((g) => selectorRole(g.selector).toLowerCase() === lower);
  return known ? known.name : "UNKNOWN_SELECTOR_ROLE";
}

/** "LegalBodyFactory.createLegalBody" for a selector this build can name ({NAMED_SELECTORS}); the
 *  bare hex otherwise. */
export function selectorName(selector: Hex): string {
  const lower = selector.toLowerCase();
  const known = NAMED_SELECTORS.find((g) => g.selector.toLowerCase() === lower);
  return known ? known.name : selector;
}

/** One entity's stable public handle for an alert subject. */
function entitySubject(e: MonitoredEntity): string {
  return e.publicId ?? e.idempotencyKey;
}

function alert(
  severity: Severity,
  rule: string,
  subject: string,
  detail: Record<string, unknown>,
  ts: number,
  dedupKey: string,
): Alert {
  return { severity, rule, subject, detail, ts, dedupKey };
}

/**
 * Route one log to its rule. Unknown addresses and unknown topics are silently ignored: we read
 * every log our own contracts emit (cheap, and it means a new event never needs a filter change),
 * so most of what arrives here legitimately has no rule.
 */
export async function evaluateLog(
  log: RawLog,
  ctx: RuleContext,
  deps: RuleDeps,
): Promise<RuleOutcome> {
  const address = log.address.toLowerCase();
  const topic0 = log.topics[0]?.toLowerCase();
  if (!topic0) return EMPTY;

  if (address === ctx.controller.toLowerCase()) return controllerRule(log, topic0, ctx, deps);
  if (ctx.beacons.has(address)) return beaconRule(log, topic0, deps);
  // Before the full-product factories: an address on both lists must not lose its creation log.
  if (ctx.legalBodyFactories.has(address)) return legalBodyFactoryRule(log, topic0, ctx, deps);
  if (ctx.factories.has(address)) return factoryRule(log, topic0, ctx, deps);
  if (address === ctx.registry.toLowerCase()) return registryRule(log, topic0, ctx, deps);
  const treasuryOwner = ctx.entities.byTreasury.get(address);
  if (treasuryOwner) return treasuryRule(log, topic0, treasuryOwner, deps);
  const proxyOwner = ctx.entities.byProxy.get(address);
  if (proxyOwner) return legalManagerRule(log, topic0, proxyOwner, deps);
  const body = ctx.legalBodies.get(address);
  if (body) return legalBodyRule(log, topic0, body, ctx, deps);
  return EMPTY;
}

// --- Rules 1, 3, 4, 5, 11: the controller itself -----------------------------------------------

/**
 * Whether the controller's constructor emitted `log`: its transaction is the proved creation
 * transaction, in the proved block. A creation transaction runs the constructor and nothing else,
 * and no later transaction can carry its hash, so nothing an attacker sends can pass for it.
 */
function atControllerDeploy(log: RawLog, ctx: RuleContext): boolean {
  const deploy = ctx.controllerDeploy;
  return (
    deploy !== undefined &&
    log.transactionHash.toLowerCase() === deploy.tx &&
    log.blockNumber === deploy.block
  );
}

function controllerRule(
  log: RawLog,
  topic0: string,
  ctx: RuleContext,
  deps: RuleDeps,
): RuleOutcome {
  const ts = deps.now();
  const base = { tx: log.transactionHash, block: s(log.blockNumber) };

  if (topic0 === TOPIC.roleGranted.toLowerCase()) {
    const { role, account, sender } = decode(log, noviControllerAbi) as {
      role: Hex;
      account: Address;
      sender: Address;
    };
    const roleHex = role.toLowerCase();
    const isWildcard = roleHex === WILDCARD_ROLE;
    const isAdmin = roleHex === DEFAULT_ADMIN_ROLE;
    const isStanding = ctx.standingRoles.has(roleHex);
    // The deployment's own grants: the first admin, and a standing role to the executor, set by
    // the constructor in the proved creation transaction. Recorded, not paged. WILDCARD and any
    // other role stay CRITICAL even there: no deployment of ours grants them.
    const atDeploy =
      atControllerDeploy(log, ctx) &&
      !isWildcard &&
      (isAdmin || (isStanding && isAddressEqual(account, ctx.executor)));
    // Rule 1. WARN is the floor — even a legitimate break-glass grant is worth seeing. CRITICAL the
    // moment the grant is WILDCARD (relay anything at anything) or a role outside the standing set,
    // because those two shapes have no routine cause.
    const severity: Severity = atDeploy ? "INFO" : isWildcard || !isStanding ? "CRITICAL" : "WARN";
    const alerts: Alert[] = [
      alert(
        severity,
        "controller_role_granted",
        ctx.controller,
        {
          ...base,
          role,
          roleLabel: roleLabel(role),
          account,
          grantedBy: sender,
          wildcard: isWildcard,
          standingExecutorRole: isStanding,
          ...(atDeploy ? { atDeploy: true } : {}),
        },
        ts,
        logKey("controller_role_granted", log),
      ),
    ];

    // Rule 5. A DEFAULT_ADMIN_ROLE grant is the COMPLETION of an admin handover — the 24h window
    // that started at DefaultAdminTransferScheduled has expired and someone accepted. Alerted
    // separately from rule 1 because the operator response is different (verify who holds the
    // controller now), and because the two must not share a dedup key.
    if (isAdmin)
      alerts.push(
        alert(
          atDeploy ? "INFO" : "CRITICAL",
          "controller_default_admin_granted",
          ctx.controller,
          atDeploy
            ? {
                ...base,
                newAdmin: account,
                grantedBy: sender,
                atDeploy: true,
                meaning: "the controller's first DEFAULT_ADMIN, set when it was created",
              }
            : {
                ...base,
                newAdmin: account,
                grantedBy: sender,
                meaning: "admin transfer COMPLETED — the controller has a new DEFAULT_ADMIN",
              },
          ts,
          logKey("controller_default_admin_granted", log),
        ),
      );

    // Rule 2 bookkeeping. Two classes are deliberately NOT tracked for TTL (`isPermanentGrant`):
    //  - DEFAULT_ADMIN_ROLE, whoever holds it: permanent by design, by policy the admin role is
    //    never renounced. A change of holder pages through rules 4 and 5 instead.
    //  - a standing selector role held by the EXECUTOR. What re-checks that pairing on chain
    //    differs by set: bootVerify asserts the seven controller grants at every API boot, but the
    //    two legal-body grants only when LEGAL_BODY_FACTORY_ADDRESS is set. When it is unset, their
    //    grant is seen once (the WARN above) and nothing re-checks it on chain.
    // Everything else is a ceremony grant that is supposed to be revoked in the same transaction.
    const permanent = isPermanentGrant(roleHex, account, ctx);
    const grants: GrantOp[] = permanent
      ? []
      : [
          {
            kind: "open",
            role: roleHex,
            account: account.toLowerCase(),
            block: log.blockNumber,
            ts,
          },
        ];
    return { alerts, grants };
  }

  if (topic0 === TOPIC.roleRevoked.toLowerCase()) {
    const { role, account, sender } = decode(log, noviControllerAbi) as {
      role: Hex;
      account: Address;
      sender: Address;
    };
    // Rule 3. INFO: a revoke is the ceremony ending correctly. It closes the TTL row, which is the
    // part that actually matters.
    return {
      alerts: [
        alert(
          "INFO",
          "controller_role_revoked",
          ctx.controller,
          { ...base, role, roleLabel: roleLabel(role), account, revokedBy: sender },
          ts,
          logKey("controller_role_revoked", log),
        ),
      ],
      grants: [{ kind: "close", role: role.toLowerCase(), account: account.toLowerCase() }],
    };
  }

  // Rule 4. The admin lifecycle. Every one of these is CRITICAL because the 24h delay IS the
  // defense: it only helps if somebody notices inside it.
  if (topic0 === TOPIC.defaultAdminTransferScheduled.toLowerCase()) {
    const { newAdmin, acceptSchedule } = decode(log, noviControllerAbi) as {
      newAdmin: Address;
      acceptSchedule: bigint;
    };
    return single(
      alert(
        "CRITICAL",
        "controller_admin_transfer_scheduled",
        ctx.controller,
        {
          ...base,
          newAdmin,
          acceptableAt: isoFromSeconds(acceptSchedule),
          renounce: isAddressEqual(newAdmin, zeroAddress),
        },
        ts,
        logKey("controller_admin_transfer_scheduled", log),
      ),
    );
  }
  if (topic0 === TOPIC.defaultAdminTransferCanceled.toLowerCase())
    return single(
      alert(
        "CRITICAL",
        "controller_admin_transfer_canceled",
        ctx.controller,
        base,
        ts,
        logKey("controller_admin_transfer_canceled", log),
      ),
    );
  if (topic0 === TOPIC.defaultAdminDelayChangeScheduled.toLowerCase()) {
    const { newDelay, effectSchedule } = decode(log, noviControllerAbi) as {
      newDelay: bigint;
      effectSchedule: bigint;
    };
    return single(
      alert(
        "CRITICAL",
        "controller_admin_delay_change_scheduled",
        ctx.controller,
        { ...base, newDelaySeconds: s(newDelay), effectiveAt: isoFromSeconds(effectSchedule) },
        ts,
        logKey("controller_admin_delay_change_scheduled", log),
      ),
    );
  }
  if (topic0 === TOPIC.defaultAdminDelayChangeCanceled.toLowerCase())
    return single(
      alert(
        "CRITICAL",
        "controller_admin_delay_change_canceled",
        ctx.controller,
        base,
        ts,
        logKey("controller_admin_delay_change_canceled", log),
      ),
    );

  // Not in the §8 list, added here: an M5 pin is what stops a registry selector being relayed at an
  // arbitrary contract. bootVerify proves the pins at BOOT; without this rule a runtime unpin would
  // go unseen until the next restart.
  if (topic0 === TOPIC.boundTargetSet.toLowerCase()) {
    const { selector, target } = decode(log, noviControllerAbi) as {
      selector: Hex;
      target: Address;
    };
    const unpinned = isAddressEqual(target, zeroAddress);
    // A pin the constructor set in the proved creation transaction is the deployment: recorded.
    // An unpin is never one, wherever it happens.
    const atDeploy = !unpinned && atControllerDeploy(log, ctx);
    return single(
      alert(
        atDeploy ? "INFO" : "CRITICAL",
        "controller_bound_target_set",
        ctx.controller,
        {
          ...base,
          selector,
          selectorName: selectorName(selector),
          target,
          unpinned,
          ...(atDeploy ? { atDeploy: true } : {}),
        },
        ts,
        logKey("controller_bound_target_set", log),
      ),
    );
  }

  // Rule 11. Recorded, never paged. Monitoring keys off TARGET events by design (§8) — a relay is
  // only evidence that the executor did something, and decoy relays at harmless targets are cheap.
  if (topic0 === TOPIC.relayed.toLowerCase()) {
    const { caller, target, selector } = decode(log, noviControllerAbi) as {
      caller: Address;
      target: Address;
      selector: Hex;
    };
    return single(
      alert(
        "INFO",
        "controller_relayed",
        ctx.controller,
        { ...base, caller, target, selector },
        ts,
        logKey("controller_relayed", log),
      ),
    );
  }

  return EMPTY;
}

// --- Rule 6: beacons ---------------------------------------------------------------------------

function beaconRule(log: RawLog, topic0: string, deps: RuleDeps): RuleOutcome {
  if (topic0 !== TOPIC.upgraded.toLowerCase()) return EMPTY;
  const { implementation } = decode(log, [beaconUpgradedEvent]) as { implementation: Address };
  // A beacon upgrade replaces the LOGIC OF EVERY AGENT behind it in one transaction. There is no
  // per-agent consent and no timelock; this is the single highest-blast-radius event on the chain
  // for this platform.
  return single({
    severity: "CRITICAL",
    rule: "beacon_upgraded",
    subject: log.address,
    detail: {
      tx: log.transactionHash,
      block: s(log.blockNumber),
      implementation,
      impact: "fleet-wide logic replacement for every agent behind this beacon",
    },
    ts: deps.now(),
    dedupKey: logKey("beacon_upgraded", log),
  });
}

// --- Rule 7: factories -------------------------------------------------------------------------

function factoryRule(log: RawLog, topic0: string, ctx: RuleContext, deps: RuleDeps): RuleOutcome {
  const ts = deps.now();
  const base = { tx: log.transactionHash, block: s(log.blockNumber) };
  if (topic0 === TOPIC.ownershipTransferStarted.toLowerCase()) {
    const { previousOwner, newOwner } = decode(log, legalManagerFactoryAbi) as {
      previousOwner: Address;
      newOwner: Address;
    };
    // Ownable2Step: this is the OFFER. The window between offer and acceptance is the one moment
    // an unwanted handover can still be cancelled by the current owner.
    return single(
      alert(
        "CRITICAL",
        "factory_ownership_transfer_started",
        log.address,
        { ...base, previousOwner, newOwner },
        ts,
        logKey("factory_ownership_transfer_started", log),
      ),
    );
  }
  if (topic0 === TOPIC.ownershipTransferred.toLowerCase()) {
    const { previousOwner, newOwner } = decode(log, legalManagerFactoryAbi) as {
      previousOwner: Address;
      newOwner: Address;
    };
    // The factory's creation: its constructor names the controller as its first owner. Neither
    // factory can renounce its ownership, so the zero address is the previous owner in the
    // constructor only. Recorded, not paged. Any other first owner, and every later transfer,
    // stays CRITICAL.
    const atCreation =
      isAddressEqual(previousOwner, zeroAddress) && isAddressEqual(newOwner, ctx.controller);
    return single(
      alert(
        atCreation ? "INFO" : "CRITICAL",
        "factory_ownership_transferred",
        log.address,
        { ...base, previousOwner, newOwner, ...(atCreation ? { atCreation: true } : {}) },
        ts,
        logKey("factory_ownership_transferred", log),
      ),
    );
  }
  return EMPTY;
}

// --- Legal-body factories ----------------------------------------------------------------------

/**
 * A LegalBodyFactory. Its ownership events take the full-product factory's rule unchanged (same
 * Ownable2Step events, same CRITICAL: the owner schedules every amendment and creates every body).
 * A `LegalBodyCreated` is recorded at INFO and hands the new body to the monitor's own watch set,
 * so the body is watched even if the API never records it.
 *
 * A factory that lists versions of the body's code also reports the list and each body's move
 * through it (`legalBodyVersionRule`).
 */
function legalBodyFactoryRule(
  log: RawLog,
  topic0: string,
  ctx: RuleContext,
  deps: RuleDeps,
): RuleOutcome {
  if (topic0 !== TOPIC.legalBodyCreated.toLowerCase())
    return legalBodyVersionRule(log, topic0, deps) ?? factoryRule(log, topic0, ctx, deps);
  const { agentId, legalBody, identityOwner, guardian } = decode(log, legalBodyFactoryAbi) as {
    agentId: bigint;
    legalBody: Address;
    identityOwner: Address;
    guardian: Address;
  };
  return {
    alerts: [
      alert(
        "INFO",
        "legal_body_created",
        legalBody,
        {
          tx: log.transactionHash,
          block: s(log.blockNumber),
          factory: log.address,
          body: legalBody,
          agentId: s(agentId),
          guardian,
          identityOwner,
        },
        deps.now(),
        logKey("legal_body_created", log),
      ),
    ],
    grants: [],
    legalBodies: [
      {
        address: legalBody.toLowerCase(),
        factory: log.address.toLowerCase(),
        agentId: s(agentId),
        guardian: guardian.toLowerCase(),
        block: log.blockNumber,
        tx: log.transactionHash,
      },
    ],
  };
}

/**
 * The versions of the body's code a LegalBodyFactory lists, and each body's move between them.
 * `undefined` for any other event.
 *
 * Listing a version and withdrawing one are owner-only, pinned to the factory on the controller
 * and granted to no key: each happens only in a release ceremony, so each is CRITICAL. The one
 * exception is version 1, which the factory's constructor lists and nothing can list again: INFO.
 * A listed version moves no body. Only a guardian's signature schedules an upgrade, so a scheduled
 * upgrade is the guardian acting or the guardian's key in the wrong hands: WARN, during the delay
 * in which the guardian can still cancel. A cancel and a completed upgrade are INFO: the trail.
 */
function legalBodyVersionRule(
  log: RawLog,
  topic0: string,
  deps: RuleDeps,
): RuleOutcome | undefined {
  const ts = deps.now();
  const base = { tx: log.transactionHash, block: s(log.blockNumber), factory: log.address };

  if (topic0 === TOPIC.versionPublished.toLowerCase()) {
    const { version, implementation, codehash } = decode(log, legalBodyFactoryAbi) as {
      version: bigint;
      implementation: Address;
      codehash: Hex;
    };
    const first = version === 1n;
    return single(
      alert(
        first ? "INFO" : "CRITICAL",
        "legal_body_version_published",
        log.address,
        {
          ...base,
          version: s(version),
          implementation,
          codehash,
          meaning: first
            ? "the factory listed version 1 of the legal body's code when it was deployed; every legal body is created on it"
            : "a new version of the legal body's code was listed; expected only during a release ceremony. No legal body moves to it without its guardian's signature",
        },
        ts,
        logKey("legal_body_version_published", log),
      ),
    );
  }

  if (topic0 === TOPIC.versionWithdrawn.toLowerCase()) {
    const { version, implementation } = decode(log, legalBodyFactoryAbi) as {
      version: bigint;
      implementation: Address;
    };
    return single(
      alert(
        "CRITICAL",
        "legal_body_version_withdrawn",
        log.address,
        {
          ...base,
          version: s(version),
          implementation,
          meaning:
            "a version of the legal body's code was withdrawn for good; expected only during a release ceremony. No legal body can move to it any more, and a body already on it stays on it",
        },
        ts,
        logKey("legal_body_version_withdrawn", log),
      ),
    );
  }

  if (topic0 === TOPIC.legalBodyUpgradeScheduled.toLowerCase()) {
    const { legalBody, version, implementation, executableAt } = decode(
      log,
      legalBodyFactoryAbi,
    ) as { legalBody: Address; version: bigint; implementation: Address; executableAt: bigint };
    return single(
      alert(
        "WARN",
        "legal_body_upgrade_scheduled",
        legalBody,
        {
          ...base,
          body: legalBody,
          version: s(version),
          implementation,
          executableAt: isoFromSeconds(executableAt),
          meaning:
            "the guardian of this legal body signed an upgrade of its code to a listed version, or someone holds the guardian's key; the guardian can cancel it until it is carried out",
        },
        ts,
        logKey("legal_body_upgrade_scheduled", log),
      ),
    );
  }

  if (topic0 === TOPIC.legalBodyUpgradeCancelled.toLowerCase()) {
    const { legalBody, version } = decode(log, legalBodyFactoryAbi) as {
      legalBody: Address;
      version: bigint;
    };
    return single(
      alert(
        "INFO",
        "legal_body_upgrade_cancelled",
        legalBody,
        {
          ...base,
          body: legalBody,
          version: s(version),
          meaning: "the guardian cancelled the upgrade that was waiting for this legal body",
        },
        ts,
        logKey("legal_body_upgrade_cancelled", log),
      ),
    );
  }

  if (topic0 === TOPIC.legalBodyUpgraded.toLowerCase()) {
    const { legalBody, version, implementation } = decode(log, legalBodyFactoryAbi) as {
      legalBody: Address;
      version: bigint;
      implementation: Address;
    };
    return single(
      alert(
        "INFO",
        "legal_body_upgraded",
        legalBody,
        {
          ...base,
          body: legalBody,
          version: s(version),
          implementation,
          meaning:
            "the upgrade its guardian signed was carried out: this legal body now runs this version",
        },
        ts,
        logKey("legal_body_upgraded", log),
      ),
    );
  }

  return undefined;
}

/**
 * Whether `log`, a body's own `Upgraded(implementation)`, is one its factory accounts for, read
 * from the factory's logs of the same transaction. `matched` when the factory accounts for it; a
 * sentence saying why not otherwise.
 *
 * A body's code is set in two places only, both inside its factory. An executed upgrade: the
 * factory emits `LegalBodyUpgraded` for this body and this code in the same transaction. The
 * creation: the proxy emits `Upgraded` once as it is built, in the transaction of the factory's
 * `LegalBodyCreated` for this body, and always to version 1. The second case matters because the
 * monitor reads a new body's own logs over the window it was created in: without it, every
 * creation would look like an upgrade nobody recorded.
 *
 * The comparison only ever escalates: a factory that is unknown or not watched, a log that does
 * not decode, a first version that could not be read, each leaves the upgrade unmatched.
 */
async function bodyUpgradeMatch(
  log: RawLog,
  implementation: Address,
  body: WatchedLegalBody,
  ctx: RuleContext,
  deps: RuleDeps,
): Promise<"matched" | string> {
  const factory = body.factory;
  if (factory === null)
    return "the factory of this legal body is unknown, so its record of the upgrade could not be read";
  if (!ctx.legalBodyFactories.has(factory))
    return "the factory of this legal body is not on the watch list, so its record of the upgrade was not read";

  const fromFactory = deps.sameTransaction(log).filter((l) => l.address.toLowerCase() === factory);
  const names = (l: RawLog, topic: Hex, sameCode: boolean): boolean => {
    if (l.topics[0]?.toLowerCase() !== topic.toLowerCase()) return false;
    try {
      const args = decode(l, legalBodyFactoryAbi) as {
        legalBody?: Address;
        implementation?: Address;
      };
      if (!args.legalBody || !isAddressEqual(args.legalBody, log.address)) return false;
      return (
        !sameCode ||
        (args.implementation !== undefined && isAddressEqual(args.implementation, implementation))
      );
    } catch {
      return false;
    }
  };

  if (fromFactory.some((l) => names(l, TOPIC.legalBodyUpgraded, true))) return "matched";
  if (fromFactory.some((l) => names(l, TOPIC.legalBodyCreated, false))) {
    const first = await deps.firstVersion(getAddress(factory));
    if (first === undefined)
      return "this legal body was created in this transaction, but version 1 of its factory's code could not be read to compare";
    return isAddressEqual(first, implementation)
      ? "matched"
      : "this legal body was created in this transaction on code that is not version 1 of its factory";
  }
  return "its factory recorded no upgrade of this legal body to this code in the same transaction: the code was replaced outside the factory";
}

// --- Legal bodies ------------------------------------------------------------------------------

/**
 * A legal body (a LegalManager clone the LegalBodyFactory made). The guardian alone can start a
 * dissolution, so `DissolutionInitiated` is either the guardian acting or the guardian's key in the
 * wrong hands, and a human looks at once. A cancel and the final dissolution are WARN: neither
 * removes a control, but the platform must know a body it serves changed state.
 *
 * An amendment on a body is scheduled only through its factory, which records the hash as the
 * body's single pending amendment in the same call. So the factory's `pendingAmendment(body)` is
 * the second opinion: a scheduled hash it does not hold means a path outside the factory, which is
 * CRITICAL. As with the full product's amendment rule, the comparison only ever escalates: an
 * unreadable pending slot, or a body whose factory is unknown, is CRITICAL too.
 *
 * A body that is a proxy emits `Upgraded` when its code is set. Its factory is the only caller the
 * body's code accepts, so an `Upgraded` the factory does not account for in the same transaction
 * means the lock on the body's code failed: CRITICAL. One the factory accounts for raises nothing
 * here: the factory's own event is the record (`legalBodyVersionRule`, `bodyUpgradeMatch`).
 */
async function legalBodyRule(
  log: RawLog,
  topic0: string,
  body: WatchedLegalBody,
  ctx: RuleContext,
  deps: RuleDeps,
): Promise<RuleOutcome> {
  const ts = deps.now();
  const bodyAddress = log.address;
  const base = {
    tx: log.transactionHash,
    block: s(log.blockNumber),
    body: bodyAddress,
    factory: body.factory,
    agentId: body.agentId,
    guardian: body.guardian,
  };

  if (topic0 === TOPIC.dissolutionInitiated.toLowerCase()) {
    const { initiator, executableAt } = decode(log, legalManagerAbi) as {
      initiator: Address;
      executableAt: bigint;
    };
    return single(
      alert(
        "CRITICAL",
        "legal_body_dissolution_initiated",
        bodyAddress,
        {
          ...base,
          initiator,
          executableAt: isoFromSeconds(executableAt),
          meaning:
            "the guardian started dissolving this legal body, or someone holds the guardian's key; confirm with the guardian before the delay runs out",
        },
        ts,
        logKey("legal_body_dissolution_initiated", log),
      ),
    );
  }

  if (topic0 === TOPIC.dissolutionVetoed.toLowerCase()) {
    const { vetoedBy } = decode(log, legalManagerAbi) as { vetoedBy: Address };
    return single(
      alert(
        "WARN",
        "legal_body_dissolution_cancelled",
        bodyAddress,
        {
          ...base,
          caller: vetoedBy,
          meaning: "the dissolution was cancelled; the body is Active again",
        },
        ts,
        logKey("legal_body_dissolution_cancelled", log),
      ),
    );
  }

  if (topic0 === TOPIC.dissolved.toLowerCase())
    return single(
      alert(
        "WARN",
        "legal_body_dissolved",
        bodyAddress,
        { ...base, meaning: "the legal body is dissolved; this is final" },
        ts,
        logKey("legal_body_dissolved", log),
      ),
    );

  if (topic0 === TOPIC.amendmentScheduled.toLowerCase()) {
    const { newHash, executableAt } = decode(log, legalManagerAbi) as {
      newHash: Hex;
      executableAt: bigint;
    };
    const pending =
      body.factory === null
        ? undefined
        : await deps.pendingAmendment(getAddress(body.factory), bodyAddress);
    const matchesPending = pending !== undefined && pending.toLowerCase() === newHash.toLowerCase();
    const note =
      body.factory === null
        ? "the factory of this legal body is unknown, so the scheduled hash could not be checked against its pending amendment"
        : pending === undefined
          ? "the factory's pending amendment for this body could not be read"
          : matchesPending
            ? "this is the amendment the factory holds as pending for this body"
            : "the factory does not hold this hash as pending: the amendment was scheduled outside the factory";
    return single(
      alert(
        matchesPending ? "WARN" : "CRITICAL",
        "legal_body_amendment_scheduled",
        bodyAddress,
        {
          ...base,
          newHash,
          pendingHash: body.factory === null ? null : (pending ?? "unreadable"),
          matchesPending,
          vetoDeadline: isoFromSeconds(executableAt),
          note,
        },
        ts,
        logKey("legal_body_amendment_scheduled", log),
      ),
    );
  }

  if (topic0 === TOPIC.upgraded.toLowerCase()) {
    const { implementation } = decode(log, [beaconUpgradedEvent]) as { implementation: Address };
    const match = await bodyUpgradeMatch(log, implementation, body, ctx, deps);
    if (match === "matched") return EMPTY;
    return single(
      alert(
        "CRITICAL",
        "legal_body_upgraded_outside_factory",
        bodyAddress,
        {
          ...base,
          implementation,
          note: match,
          meaning:
            "the code this legal body runs was set with no matching record from its factory; treat the body as compromised until its code is checked against the factory's list",
        },
        ts,
        logKey("legal_body_upgraded_outside_factory", log),
      ),
    );
  }

  return EMPTY;
}

// --- Rules 8 + 9: the shared identity registry -------------------------------------------------

function registryRule(log: RawLog, topic0: string, ctx: RuleContext, deps: RuleDeps): RuleOutcome {
  const ts = deps.now();

  if (topic0 === TOPIC.metadataSet.toLowerCase()) {
    const { agentId, metadataKey, metadataValue } = decode(log, [registryMetadataSetEvent]) as {
      agentId: bigint;
      metadataKey: string;
      metadataValue: Hex;
    };
    if (metadataKey !== AGENT_WALLET_KEY) return EMPTY;
    const entity = ctx.entities.byAgentId.get(agentId.toString());
    if (!entity) return EMPTY; // another operator's agent on a registry we share.

    const base = {
      tx: log.transactionHash,
      block: s(log.blockNumber),
      agentId: s(agentId),
      entity: entity.name,
      recordedOperator: entity.operator,
    };

    // `abi.encodePacked(address)` = 20 bytes. Empty = the binding was CLEARED, which the registry
    // does on every transfer and on unsetAgentWallet.
    if (metadataValue === "0x" || metadataValue.length !== 42)
      return single(
        alert(
          "CRITICAL",
          "registry_agent_wallet_set",
          entitySubject(entity),
          {
            ...base,
            outcome: "cleared",
            newWallet: null,
            meaning:
              "the agent's wallet binding was removed — x402/job paths that resolve the agent wallet will fail until it is re-bound",
          },
          ts,
          logKey("registry_agent_wallet_set", log),
        ),
      );

    const newWallet = getAddress(metadataValue);
    const matches = entity.operator ? isAddressEqual(newWallet, entity.operator as Address) : false;
    // The one granted operation with NO timelock and NO guardian veto (design §8). If the wallet
    // does not match the operator we provisioned, either the bind is not ours or our own record is
    // stale — both need a human before any payment routes to it.
    return single(
      alert(
        matches ? "INFO" : "CRITICAL",
        "registry_agent_wallet_set",
        entitySubject(entity),
        {
          ...base,
          outcome: matches ? "match" : "unexpected_rebind",
          newWallet,
        },
        ts,
        logKey("registry_agent_wallet_set", log),
      ),
    );
  }

  if (topic0 === TOPIC.transfer.toLowerCase()) {
    const { from, to, tokenId } = decode(log, [registryTransferEvent]) as {
      from: Address;
      to: Address;
      tokenId: bigint;
    };
    const entity = ctx.entities.byAgentId.get(tokenId.toString());
    if (!entity) return EMPTY;
    // The MINT leg of our own onboarding (registry._safeMints to the caller). Not a custody change.
    if (isAddressEqual(from, zeroAddress)) return EMPTY;
    const expected = entity.manager as Address;
    const landedWhereExpected = isAddressEqual(to, expected);
    return single(
      alert(
        landedWhereExpected ? "INFO" : "CRITICAL",
        "registry_identity_transfer",
        entitySubject(entity),
        {
          tx: log.transactionHash,
          block: s(log.blockNumber),
          agentId: s(tokenId),
          entity: entity.name,
          from,
          to,
          recordedManager: expected,
          // Worth repeating in every alert: this is not only a custody change, it also silently
          // breaks the agent's wallet resolution.
          note: "the live registry CLEARS the agentWallet binding on transfer — the agent cannot be resolved to a wallet until it is re-bound",
        },
        ts,
        logKey("registry_identity_transfer", log),
      ),
    );
  }

  return EMPTY;
}

// --- Rule 10: treasuries -----------------------------------------------------------------------

async function treasuryRule(
  log: RawLog,
  topic0: string,
  entity: MonitoredEntity,
  deps: RuleDeps,
): Promise<RuleOutcome> {
  const ts = deps.now();
  const base = { tx: log.transactionHash, block: s(log.blockNumber), entity: entity.name };

  if (topic0 === TOPIC.policyUpdateScheduled.toLowerCase()) {
    const { policyId, cap, period, allowlistOn, payoutAddress, executableAt } = decode(
      log,
      agentTreasuryAbi,
    ) as {
      policyId: Hex;
      cap: bigint;
      period: bigint;
      allowlistOn: boolean;
      payoutAddress: Address;
      executableAt: bigint;
    };
    const treasury = log.address as Address;
    const current = await deps.currentPayout(treasury);
    // A payout change is the shape a backend breach takes: schedule the money somewhere else, wait
    // out the timelock, drain. Everything else is a cap/period tuning we still want to see.
    const payoutChanged = current !== undefined && !isAddressEqual(current, payoutAddress);
    const severity: Severity = payoutChanged ? "CRITICAL" : "WARN";
    const vetoDeadline = isoFromSeconds(executableAt);
    const shared = {
      ...base,
      treasury,
      policyId,
      cap: s(cap),
      period: s(period),
      allowlistOn,
      scheduledPayoutAddress: payoutAddress,
      currentPayoutAddress: current ?? "unreadable",
      payoutChanged,
      vetoDeadline,
    };

    return {
      alerts: [
        alert(
          severity,
          "treasury_policy_update_scheduled",
          treasury,
          shared,
          ts,
          logKey("treasury_policy_update_scheduled", log),
        ),
        // Design §8: "the guardian veto is the designed line of defense, and it only works if the
        // guardian NOTICES" — so the notification is its own record, subject-keyed on the ENTITY
        // and carrying the guardian address and the deadline they have to act by.
        alert(
          severity,
          "treasury_guardian_notification",
          entitySubject(entity),
          {
            ...shared,
            guardian: entity.guardian,
            action: `guardian may call vetoPolicyUpdate(${policyId}) on ${treasury} before ${vetoDeadline}`,
          },
          ts,
          logKey("treasury_guardian_notification", log),
        ),
      ],
      grants: [],
    };
  }

  if (topic0 === TOPIC.policyUpdateVetoed.toLowerCase()) {
    const { policyId } = decode(log, agentTreasuryAbi) as { policyId: Hex };
    return single(
      alert(
        "INFO",
        "treasury_policy_update_vetoed",
        log.address,
        { ...base, policyId },
        ts,
        logKey("treasury_policy_update_vetoed", log),
      ),
    );
  }

  if (topic0 === TOPIC.policyUpdated.toLowerCase()) {
    const { cap, period, allowlistOn, payoutAddress } = decode(log, agentTreasuryAbi) as {
      cap: bigint;
      period: bigint;
      allowlistOn: boolean;
      payoutAddress: Address;
    };
    return single(
      alert(
        "INFO",
        "treasury_policy_updated",
        log.address,
        { ...base, cap: s(cap), period: s(period), allowlistOn, payoutAddress },
        ts,
        logKey("treasury_policy_updated", log),
      ),
    );
  }

  return EMPTY;
}

// --- The OA amendment path (doola design §8) ---------------------------------------------------

/**
 * The four LegalManager events that move an entity's operating-agreement anchor.
 *
 * The premise is the treasury twin's, restated for a different asset: the timelock and the
 * guardian veto are REACTION WINDOWS, and they only work if the guardian notices. So an
 * `AmendmentScheduled` fires the notification UNCONDITIONALLY at WARN minimum — INFO never leaves
 * the box (`buildAlertSink` posts nothing at INFO), which would make a "notification" nobody receives (audit H3).
 *
 * The DB comparison ONLY EVER ESCALATES. If the scheduled hash is not the one this deployment
 * says is pending, that is the shape a backend compromise takes — a hash we did not choose,
 * inside our own timelock — and it goes CRITICAL. But a MATCH never downgrades the alert below
 * WARN, and an entity with nothing recorded as pending escalates rather than falls silent. The
 * monitor's independence is the whole point: it reads the chain, and the database is a second
 * opinion that can only make it louder.
 */
function legalManagerRule(
  log: RawLog,
  topic0: string,
  entity: MonitoredEntity,
  deps: RuleDeps,
): RuleOutcome {
  const ts = deps.now();
  const proxy = log.address;
  const base = {
    tx: log.transactionHash,
    block: s(log.blockNumber),
    entity: entity.name,
    proxy,
    anchoredVersion: entity.oaManifestVersion,
    anchoredHash: entity.oaManifestAnchoredHash,
    pendingVersion: entity.oaManifestPendingVersion,
    expectedPendingHash: entity.oaManifestPendingHash,
  };

  if (topic0 === TOPIC.amendmentScheduled.toLowerCase()) {
    const { newHash, executableAt } = decode(log, legalManagerAbi) as {
      newHash: Hex;
      executableAt: bigint;
    };
    const expected = entity.oaManifestPendingHash;
    const matchesPending = expected !== null && expected.toLowerCase() === newHash.toLowerCase();
    const severity: Severity = matchesPending ? "WARN" : "CRITICAL";
    const vetoDeadline = isoFromSeconds(executableAt);
    const shared = {
      ...base,
      newHash,
      matchesPending,
      vetoDeadline,
      // Said out loud in the alert, because it is the fact that decides whether the guardian has
      // to act: nothing on chain enforces ordering between two scheduled amendments, and a
      // scheduled hash stays executable forever once its delay elapses.
      note: matchesPending
        ? "this is the amendment this deployment has pending"
        : "this hash is NOT the one this deployment records as pending — treat as a possible backend compromise",
    };
    return {
      alerts: [
        alert(
          severity,
          "legal_amendment_scheduled",
          proxy,
          shared,
          ts,
          logKey("legal_amendment_scheduled", log),
        ),
        // The treasury twin's shape: its own record, subject-keyed on the ENTITY, carrying the
        // guardian's address, the exact call they make, and the deadline they have to make it by.
        alert(
          severity,
          "legal_amendment_guardian_notification",
          entitySubject(entity),
          {
            ...shared,
            guardian: entity.guardian,
            action: `guardian may call cancelOperatingAgreementUpdate(${newHash}) on ${proxy} before ${vetoDeadline}`,
          },
          ts,
          logKey("legal_amendment_guardian_notification", log),
        ),
      ],
      grants: [],
    };
  }

  if (topic0 === TOPIC.amendmentVetoed.toLowerCase()) {
    const { newHash } = decode(log, legalManagerAbi) as { newHash: Hex };
    // WARN, not INFO: a veto is the guardian stopping a change the platform proposed, and the
    // platform's own operators need to know that happened — the backend parks the entity's whole
    // anchor pipeline on it, so anchoring for that entity has stopped until a human acts.
    return single(
      alert(
        "WARN",
        "legal_amendment_vetoed",
        proxy,
        {
          ...base,
          newHash,
          meaning:
            "the guardian vetoed this operating-agreement hash — it is blacklisted on chain until liftVeto, and the backend parks this entity's anchoring until then",
        },
        ts,
        logKey("legal_amendment_vetoed", log),
      ),
    );
  }

  if (topic0 === TOPIC.vetoLifted.toLowerCase()) {
    const { newHash } = decode(log, legalManagerAbi) as { newHash: Hex };
    // The guardian re-allowing what they blocked. Recorded, not paged: only the guardian can do
    // it, and it restores normal operation rather than removing a control.
    return single(
      alert(
        "INFO",
        "legal_veto_lifted",
        proxy,
        { ...base, newHash },
        ts,
        logKey("legal_veto_lifted", log),
      ),
    );
  }

  if (topic0 === TOPIC.operatingAgreementUpdated.toLowerCase()) {
    const { newHash } = decode(log, legalManagerAbi) as { newHash: Hex };
    const expected = entity.oaManifestPendingHash;
    const matchesPending = expected !== null && expected.toLowerCase() === newHash.toLowerCase();
    // An execute of a hash we do not have pending is the failure mode the monotonic rules exist to
    // prevent, observed from the outside: a superseded version that stayed executable forever, or
    // a hash the platform never chose at all.
    const regression =
      entity.oaManifestAnchoredHash !== null &&
      entity.oaManifestAnchoredHash.toLowerCase() === newHash.toLowerCase() &&
      expected !== null;
    return single(
      alert(
        matchesPending ? "INFO" : "CRITICAL",
        "legal_amendment_executed",
        proxy,
        {
          ...base,
          newHash,
          matchesPending,
          // True when the chain just re-anchored the version we already had while a NEWER one is
          // pending — an anchor that went BACKWARDS.
          regression,
          ...(matchesPending
            ? {}
            : {
                meaning:
                  "an operating-agreement hash landed that this deployment did not have pending — a superseded amendment that stayed executable, or one nobody here proposed",
              }),
        },
        ts,
        logKey("legal_amendment_executed", log),
      ),
    );
  }

  return EMPTY;
}

// --- Rule 2: the open-grant TTL sweep ----------------------------------------------------------

/**
 * Rule 2's single definition of a grant that is permanent by design and so never TTL-tracked:
 * DEFAULT_ADMIN_ROLE whoever holds it, or a standing selector role held by the executor. The
 * RoleGranted rule uses it to decide whether to open a row; the sweep uses it to close a row that
 * was opened before its role joined the standing set.
 *
 * Total on purpose: an `account` that is not an address is simply not the executor. The sweep
 * walks stored rows, and a throw there would stop it paging on every other row.
 */
export function isPermanentGrant(
  role: string,
  account: string,
  ctx: Pick<RuleContext, "executor" | "standingRoles">,
): boolean {
  const roleHex = role.toLowerCase();
  if (roleHex === DEFAULT_ADMIN_ROLE) return true;
  return (
    ctx.standingRoles.has(roleHex) &&
    isAddress(account, { strict: false }) &&
    isAddressEqual(account, ctx.executor)
  );
}

/**
 * The durable record of a row the sweep closed because its grant is now permanent. INFO: it is
 * written to the alert log and never sent to the webhook, so it pages nobody. Without it the log
 * would show a run of TTL pages for the grant that simply stops, with nothing to say why.
 */
export function grantNowStandingAlert(
  g: Pick<OpenGrant, "role" | "account">,
  controller: Address,
  now: number,
): Alert {
  return alert(
    "INFO",
    "controller_grant_now_standing",
    controller,
    { role: g.role, roleLabel: roleLabel(g.role as Hex), account: g.account },
    now,
    // The grant alone, no interval: a grant becomes standing once.
    `controller_grant_now_standing:${g.role}:${g.account}`,
  );
}

export interface TtlEscalation {
  alert: Alert;
  /** New alertedCount to persist, so the next interval fires exactly once more. */
  alertedCount: number;
  role: string;
  account: string;
}

/**
 * Rule 2. A break-glass grant is meant to live for one transaction — `BreakGlassOneShot.execute`
 * grants, acts and renounces atomically. A grant still standing after the TTL means either the
 * ceremony went wrong or nobody granted it on purpose, and both are pages.
 *
 * Re-alerts once per elapsed TTL interval (not once per tick): `alertedCount` is the number of
 * intervals already paged, so the dedup key advances only when a new interval is crossed.
 */
export function ttlEscalations(
  open: readonly OpenGrant[],
  now: number,
  ttlMs: number,
  controller: Address,
): TtlEscalation[] {
  const out: TtlEscalation[] = [];
  for (const g of open) {
    const elapsedIntervals = Math.floor((now - g.grantedAtTs) / ttlMs);
    if (elapsedIntervals <= g.alertedCount) continue;
    const ageMin = Math.round((now - g.grantedAtTs) / 60_000);
    out.push({
      role: g.role,
      account: g.account,
      alertedCount: elapsedIntervals,
      alert: {
        severity: "CRITICAL",
        rule: "controller_grant_ttl_exceeded",
        subject: controller,
        detail: {
          role: g.role,
          roleLabel: roleLabel(g.role as Hex),
          account: g.account,
          grantedAtBlock: s(g.grantedAtBlock),
          grantedAt: new Date(g.grantedAtTs).toISOString(),
          ageMinutes: ageMin,
          escalation: elapsedIntervals,
          meaning:
            "break-glass grant outlived its ceremony — it should have been revoked in the same transaction",
        },
        ts: now,
        // Interval-scoped: the same standing grant pages once per TTL, not once per poll.
        dedupKey: `controller_grant_ttl_exceeded:${g.role}:${g.account}:${elapsedIntervals}`,
      },
    });
  }
  return out;
}

// --- helpers -----------------------------------------------------------------------------------

function single(a: Alert): RuleOutcome {
  return { alerts: [a], grants: [] };
}

/**
 * Decode a log against whichever ABI its address belongs to. Widened to `Abi` on purpose: the
 * generated ABIs are `as const` tuples of different shapes, and each caller has already dispatched
 * on topic0 and therefore knows exactly which named args it is reading back.
 */
function decode(log: RawLog, abi: readonly unknown[]): Record<string, unknown> {
  const decoded = decodeEventLog({
    abi: abi as Abi,
    topics: log.topics as [Hex, ...Hex[]],
    data: log.data,
  }) as { args?: Record<string, unknown> };
  return decoded.args ?? {};
}
