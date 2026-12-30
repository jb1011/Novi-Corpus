import {
  type Abi,
  type AbiEvent,
  type Hex,
  getAbiItem,
  keccak256,
  pad,
  parseAbiItem,
  toEventSelector,
  toHex,
} from "viem";
import { legalBodyAbi, legalBodyFactoryAbi, legalManagerAbi } from "../abis/generated";
import {
  CONTROLLER_GRANTED_SELECTORS,
  LEGAL_BODY_GRANTED_SELECTORS,
  selectorRole,
} from "../adapters/arc/bootVerify";

/**
 * Every event topic the monitor keys off, in one place.
 *
 * Where a generated ABI carries the event we use it (controller, factories, treasury, legal body)
 * so a contract change moves the monitor with it. Three fragments are declared INLINE because no generated ABI
 * has them:
 *
 *  - `UpgradeableBeacon.Upgraded` — the beacon is an OpenZeppelin contract we deploy but do not
 *    compile into our ABI set.
 *  - The identity registry's `MetadataSet` / ERC-721 `Transfer` — `iIdentityRegistryAbi` is a
 *    hand-written FUNCTION-ONLY subset (see src/interfaces/IIdentityRegistry.sol) and declares no
 *    events at all.
 *
 * ⚠ The wallet-bind event is `MetadataSet`, NOT `AgentWalletSet`. Verified 2026-08-18 against the
 * live verified implementation behind the registry proxy 0x8004A818…BD9e (impl
 * 0x7274e874ca62410a93bd8bf61c69d8045e399c02, `IdentityRegistryUpgradeable`): the registry has NO
 * `AgentWalletSet` event. `setAgentWallet` writes `_metadata[agentId]["agentWallet"]` and emits
 * `MetadataSet(agentId, "agentWallet", "agentWallet", abi.encodePacked(newWallet))`. Watching a
 * non-existent `AgentWalletSet` topic would have produced a rule that can never fire — a silent
 * blind spot on the one granted operation with no timelock and no guardian veto (design §8).
 */

/**
 * `event Upgraded(address indexed implementation)`: OZ UpgradeableBeacon, and every ERC-1967 proxy.
 * A legal body of a factory that lists versions is such a proxy, so the same fragment decodes the
 * log a body emits when its code is set: once when it is created, then at each upgrade.
 */
export const beaconUpgradedEvent = parseAbiItem(
  "event Upgraded(address indexed implementation)",
) as AbiEvent;

/**
 * The live registry's metadata event. `indexedMetadataKey` is an INDEXED string, so topic[2] is
 * keccak256 of the key rather than the key itself — that is what lets us filter server-side on
 * "agentWallet" instead of pulling every metadata write on a registry we share with the whole chain.
 *
 * Confirmed against live logs (2026-08-18): topic0 `0x2c149ed5…`, topic[1] = agentId,
 * topic[2] = `0x2ac61093…` = keccak256("agentWallet").
 */
export const registryMetadataSetEvent = parseAbiItem(
  "event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue)",
) as AbiEvent;

/** ERC-721 transfer on the identity registry: agentId == tokenId. Live topic0 `0xddf252ad…`. */
export const registryTransferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
) as AbiEvent;

/**
 * One event fragment out of the GENERATED LegalManager ABI, by name.
 *
 * Derived rather than written as a signature string, deliberately: a `bytes32` that quietly
 * became a `bytes32[]` would move topic0 and leave a hand-written signature watching a topic
 * nothing emits — a silent blind spot on the one governance path the guardian is expected to
 * police. This way `forge build` + `gen:abis` moves the monitor with the contract, and an event
 * that is renamed or removed fails HERE, at import time, instead of at 3am.
 */
export function legalManagerEvent(name: string): AbiEvent {
  return generatedEvent(legalManagerAbi, "LegalManager", name);
}

/**
 * One event fragment out of the GENERATED LegalBodyFactory ABI, by name. Same reasoning as
 * `legalManagerEvent`: the topic moves with the contract, and a removed event fails at import.
 */
export function legalBodyFactoryEvent(name: string): AbiEvent {
  return generatedEvent(legalBodyFactoryAbi, "LegalBodyFactory", name);
}

/**
 * One event fragment out of the GENERATED LegalBody ABI, by name: the legal bodies a
 * LegalBodyFactory creates. Same reasoning as `legalManagerEvent`.
 */
export function legalBodyEvent(name: string): AbiEvent {
  return generatedEvent(legalBodyAbi, "LegalBody", name);
}

function generatedEvent(abi: readonly unknown[], contract: string, name: string): AbiEvent {
  // viem's own ABI accessor rather than a hand-rolled `.find`: it already knows that a name can be
  // overloaded and that `type` has to be matched too, and it is the thing that stays right when
  // the ABI shape changes under us. Widened to `Abi` on purpose — against the generated const-ABI
  // viem narrows `name` to the union of every member, and taking a name it cannot know at compile
  // time is this helper's entire job.
  const found = getAbiItem({ abi: abi as Abi, name });
  if (!found || found.type !== "event")
    throw new Error(`monitor: ${contract} ABI has no event ${name}`);
  return found as AbiEvent;
}

/** The reserved metadata key the registry uses for the bound agent wallet. */
export const AGENT_WALLET_KEY = "agentWallet";
/** topic[2] of a wallet-bind `MetadataSet` — the indexed string is stored as its keccak256. */
export const AGENT_WALLET_KEY_TOPIC: Hex = keccak256(toHex(AGENT_WALLET_KEY));

export const TOPIC = {
  // Controller (noviControllerAbi)
  roleGranted: sel("RoleGranted(bytes32,address,address)"),
  roleRevoked: sel("RoleRevoked(bytes32,address,address)"),
  defaultAdminTransferScheduled: sel("DefaultAdminTransferScheduled(address,uint48)"),
  defaultAdminTransferCanceled: sel("DefaultAdminTransferCanceled()"),
  defaultAdminDelayChangeScheduled: sel("DefaultAdminDelayChangeScheduled(uint48,uint48)"),
  defaultAdminDelayChangeCanceled: sel("DefaultAdminDelayChangeCanceled()"),
  relayed: sel("Relayed(address,address,bytes4)"),
  boundTargetSet: sel("BoundTargetSet(bytes4,address)"),
  // Factory (legalManagerFactoryAbi)
  ownershipTransferStarted: sel("OwnershipTransferStarted(address,address)"),
  ownershipTransferred: sel("OwnershipTransferred(address,address)"),
  // Beacon
  upgraded: toEventSelector(beaconUpgradedEvent),
  // Treasury (agentTreasuryAbi)
  policyUpdateScheduled: sel("PolicyUpdateScheduled(bytes32,uint256,uint256,bool,address,uint256)"),
  policyUpdateVetoed: sel("PolicyUpdateVetoed(bytes32)"),
  policyUpdated: sel("PolicyUpdated(uint256,uint256,bool,address)"),
  // Registry
  metadataSet: toEventSelector(registryMetadataSetEvent),
  transfer: toEventSelector(registryTransferEvent),
  // LegalManager — the OA amendment path (design 2026-08-19 §8). Topic0 comes from the generated
  // ABI, never from a hand-written signature: see `legalManagerEvent`. A legal body emits an
  // `AmendmentScheduled` of the same signature, so this one entry serves both contracts; a test
  // holds the two ABIs' selectors equal.
  amendmentScheduled: toEventSelector(legalManagerEvent("AmendmentScheduled")),
  amendmentVetoed: toEventSelector(legalManagerEvent("AmendmentVetoed")),
  vetoLifted: toEventSelector(legalManagerEvent("VetoLifted")),
  operatingAgreementUpdated: toEventSelector(legalManagerEvent("OperatingAgreementUpdated")),
  // LegalManager: the full product's cancel of a dissolution. A legal body has no such event.
  dissolutionVetoed: toEventSelector(legalManagerEvent("DissolutionVetoed")),
  // A legal body (a LegalBody the LegalBodyFactory created), from its own generated ABI: the
  // guardian's dissolution path, the replacement of its guardian, and the record each change of
  // the body leaves. `DissolutionInitiated` and `Dissolved` have the same signature on the full
  // product's LegalManager, so one entry serves both contracts; a test holds them equal.
  dissolutionInitiated: toEventSelector(legalBodyEvent("DissolutionInitiated")),
  dissolutionCancelled: toEventSelector(legalBodyEvent("DissolutionCancelled")),
  dissolved: toEventSelector(legalBodyEvent("Dissolved")),
  bodyGuardianChanged: toEventSelector(legalBodyEvent("GuardianChanged")),
  recorded: toEventSelector(legalBodyEvent("Recorded")),
  // LegalBodyFactory: a new body to add to the watch set, and the guardian's adoption it was
  // created with.
  legalBodyCreated: toEventSelector(legalBodyFactoryEvent("LegalBodyCreated")),
  legalBodyAdopted: toEventSelector(legalBodyFactoryEvent("LegalBodyAdopted")),
  // LegalBodyFactory: the versions of the body's code it lists, and each body's move between them.
  versionPublished: toEventSelector(legalBodyFactoryEvent("VersionPublished")),
  versionWithdrawn: toEventSelector(legalBodyFactoryEvent("VersionWithdrawn")),
  legalBodyUpgradeScheduled: toEventSelector(legalBodyFactoryEvent("LegalBodyUpgradeScheduled")),
  legalBodyUpgradeCancelled: toEventSelector(legalBodyFactoryEvent("LegalBodyUpgradeCancelled")),
  legalBodyUpgraded: toEventSelector(legalBodyFactoryEvent("LegalBodyUpgraded")),
  // LegalBodyFactory: what changes a body through it after its creation. An amendment and its
  // cancel, a change of the guardian and a recovery by the recovery wallet, the recovery wallet,
  // a re-link to the identity's new owner, and the take-back.
  operatingAgreementUpdateRecorded: toEventSelector(
    legalBodyFactoryEvent("OperatingAgreementUpdateRecorded"),
  ),
  operatingAgreementUpdateCancelled: toEventSelector(
    legalBodyFactoryEvent("OperatingAgreementUpdateCancelled"),
  ),
  guardianChangeScheduled: toEventSelector(legalBodyFactoryEvent("GuardianChangeScheduled")),
  guardianRecoveryScheduled: toEventSelector(legalBodyFactoryEvent("GuardianRecoveryScheduled")),
  guardianChangeCancelled: toEventSelector(legalBodyFactoryEvent("GuardianChangeCancelled")),
  guardianChanged: toEventSelector(legalBodyFactoryEvent("GuardianChanged")),
  recoveryWalletSet: toEventSelector(legalBodyFactoryEvent("RecoveryWalletSet")),
  legalBodyRelinked: toEventSelector(legalBodyFactoryEvent("LegalBodyRelinked")),
  legalBodyDisavowed: toEventSelector(legalBodyFactoryEvent("LegalBodyDisavowed")),
} as const;

function sel(signature: string): Hex {
  return toEventSelector(signature);
}

/** OZ AccessControl's admin role — `bytes32(0)`. Granting it means an admin handover COMPLETED. */
export const DEFAULT_ADMIN_ROLE: Hex = pad("0x00", { size: 32 });

/** NoviController.WILDCARD_ROLE — `bytes32(uint256(1))`, i.e. right-aligned, deliberately outside
 *  the left-aligned selector-role namespace. Holding it means "relay ANY selector at ANY target". */
export const WILDCARD_ROLE: Hex = pad("0x01", { size: 32 });

/**
 * The standing executor roles: the seven granted at the controller's deploy, plus the two
 * legal-body grants added by the factory ceremony. Derived from the SAME generated-ABI selector
 * lists bootVerify asserts on-chain, never hardcoded, so "expected grant" cannot drift from
 * "verified grant": always for the seven, and for the two legal-body grants when the legal-body
 * factory is configured. A grant of anything else still pages as CRITICAL.
 */
export function standingRoles(): Set<Hex> {
  return new Set(
    [...CONTROLLER_GRANTED_SELECTORS, ...LEGAL_BODY_GRANTED_SELECTORS].map(
      (s) => selectorRole(s.selector).toLowerCase() as Hex,
    ),
  );
}
