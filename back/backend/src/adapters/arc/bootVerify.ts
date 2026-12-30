import {
  type Abi,
  type Address,
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type Hex,
  type PublicClient,
  concatHex,
  getAbiItem,
  getContractAddress,
  hexToBigInt,
  isAddressEqual,
  keccak256,
  pad,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import {
  agentTreasuryAbi,
  iIdentityRegistryAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
  legalManagerAbi,
  legalManagerFactoryAbi,
  noviControllerAbi,
} from "../../abis/generated";
import {
  FACTORY_ADOPTION_TYPE,
  FACTORY_MAX_ADOPTION_AGE_SECONDS,
  MAX_ADOPTION_STATEMENT_BYTES,
} from "../../legalBody/factoryAdoption";
import type { LegalBodyContractFacts } from "../../legalBody/texts/sets";
import { versionCountOf } from "./legalBodyVersions";

/**
 * Boot-time verification that the CHAIN agrees with the env (NoviController design §5/§7).
 *
 * `loadConfig` stays pure — it can only check that the env vars are internally consistent, which
 * catches a missing variable and nothing else. The mistakes that actually hurt are relational and
 * live on-chain: pointing at a factory the controller does not own, flipping the factory but
 * forgetting the controller, a deploy whose `acceptOwnership` ceremony never completed, an executor
 * key rotated without re-granting, a pin that was never set. Every one of those boots green today
 * and fails at the FIRST ONBOARDING, in front of a user, as an opaque `OwnableUnauthorizedAccount`
 * or `NotManager`. These checks move that to the boot log, named.
 *
 * Chain I/O belongs here (api/main.ts already has a PublicClient), not in loadConfig.
 */

/** One entry of the executor's standing grant set, with the name a human can check it by. */
export interface GrantedSelector {
  /** `Contract.function` as the deploy script logs it. */
  readonly name: string;
  readonly selector: Hex;
}

function selectorOf(abi: unknown, contract: string, name: string): Hex {
  const item = getAbiItem({ abi: abi as Abi, name });
  if (!item || item.type !== "function")
    throw new Error(`bootVerify: ${contract}.${name} is not a function in the generated ABI`);
  return toFunctionSelector(item);
}

/**
 * The seven selectors granted to the executor at deploy — DERIVED from the same generated ABIs the
 * adapter encodes calls with, never hardcoded hex. This is the TypeScript mirror of
 * `src/libraries/ControllerSelectors.sol`, which the deploy script and the Foundry suites share; a
 * signature change moves both sides together, and bootVerify.test.ts pins the set to exactly these
 * seven so a silent addition on either side is caught.
 */
export const CONTROLLER_GRANTED_SELECTORS: readonly GrantedSelector[] = [
  {
    name: "AgentTreasury.schedulePolicyUpdate",
    selector: selectorOf(agentTreasuryAbi, "AgentTreasury", "schedulePolicyUpdate"),
  },
  {
    name: "AgentTreasury.executePolicyUpdate",
    selector: selectorOf(agentTreasuryAbi, "AgentTreasury", "executePolicyUpdate"),
  },
  {
    name: "LegalManager.scheduleOperatingAgreementUpdate",
    selector: selectorOf(legalManagerAbi, "LegalManager", "scheduleOperatingAgreementUpdate"),
  },
  {
    name: "LegalManager.executeOperatingAgreementUpdate",
    selector: selectorOf(legalManagerAbi, "LegalManager", "executeOperatingAgreementUpdate"),
  },
  {
    name: "LegalManagerFactory.createEntity",
    selector: selectorOf(legalManagerFactoryAbi, "LegalManagerFactory", "createEntity"),
  },
  {
    name: "IdentityRegistry.setAgentWallet",
    selector: selectorOf(iIdentityRegistryAbi, "IIdentityRegistry", "setAgentWallet"),
  },
  {
    name: "IdentityRegistry.setMetadata",
    selector: selectorOf(iIdentityRegistryAbi, "IIdentityRegistry", "setMetadata"),
  },
] as const;

/** The two selectors M5 pins to the identity registry (design §3). */
export const CONTROLLER_PINNED_SELECTORS: readonly GrantedSelector[] =
  CONTROLLER_GRANTED_SELECTORS.filter((s) => s.name.startsWith("IdentityRegistry."));

/**
 * The executor's two grants on the legal-body factory: create a body with the identity owner's
 * signature, and schedule an amendment the body's guardian signed. Derived from the generated ABI,
 * never hardcoded. When the factory is configured, boot refuses to start unless both are pinned to
 * the factory (setBoundTarget) and granted to the executor.
 */
export const LEGAL_BODY_GRANTED_SELECTORS: readonly GrantedSelector[] = [
  {
    name: "LegalBodyFactory.createLegalBody",
    selector: selectorOf(legalBodyFactoryAbi, "LegalBodyFactory", "createLegalBody"),
  },
  {
    name: "LegalBodyFactory.scheduleOperatingAgreementUpdate",
    selector: selectorOf(
      legalBodyFactoryAbi,
      "LegalBodyFactory",
      "scheduleOperatingAgreementUpdate",
    ),
  },
] as const;

/**
 * The factory's two release functions: list a version of the legal body's code, and withdraw one.
 * Derived from the generated ABI, never hardcoded. Both are pinned to the factory on the controller
 * and granted to no one: a listed version is code a guardian can move a legal body to, so listing
 * one is a cold-key ceremony, and the executor key must never be able to list code. When the
 * factory lists versions, boot refuses to start unless both are pinned to it and the executor
 * holds neither.
 */
export const LEGAL_BODY_RELEASE_SELECTORS: readonly GrantedSelector[] = [
  {
    name: "LegalBodyFactory.publishVersion",
    selector: selectorOf(legalBodyFactoryAbi, "LegalBodyFactory", "publishVersion"),
  },
  {
    name: "LegalBodyFactory.withdrawVersion",
    selector: selectorOf(legalBodyFactoryAbi, "LegalBodyFactory", "withdrawVersion"),
  },
] as const;

/** The take-back by name, as the start's refusals say it ({LEGAL_BODY_TAKE_BACK_SELECTORS}). */
const LEGAL_BODY_TAKE_BACK: readonly GrantedSelector[] = [
  {
    name: "LegalBodyFactory.disavowLegalBody",
    selector: selectorOf(legalBodyFactoryAbi, "LegalBodyFactory", "disavowLegalBody"),
  },
];

/**
 * The factory's take-back: its owner takes back, for good, what the factory says of a body it
 * created, within fourteen days of its creation. Derived from the generated ABI, never hardcoded.
 * Pinned to the factory on the controller and granted to no one, as the release selectors are: a
 * take-back is a cold-key ceremony, and the executor key must never be able to take a legal body
 * back. When the factory lists versions, boot refuses to start unless it is pinned to the factory
 * and the executor does not hold it.
 */
export const LEGAL_BODY_TAKE_BACK_SELECTORS: readonly Hex[] = LEGAL_BODY_TAKE_BACK.map(
  (s) => s.selector,
);

/**
 * `role id = bytes32(bytes4 selector)` — the selector LEFT-aligned in a bytes32 (the Euler shape
 * the controller uses). Right-padding is what makes the selector namespace disjoint from
 * DEFAULT_ADMIN_ROLE (0x00) and from the right-aligned WILDCARD_ROLE.
 */
export function selectorRole(selector: Hex): Hex {
  return pad(selector, { dir: "right", size: 32 });
}

/** Anything that failed to READ is a verification outage, not a misconfiguration. */
export function unreadable(what: string, err: unknown): Error {
  return new Error(
    `boot: could not verify ${what} on-chain (RPC read failed against ARC_TESTNET_RPC_URL) — the deployment may be fine, but it cannot be confirmed; fix connectivity and restart`,
    { cause: err },
  );
}

/**
 * Tell "the contract refused the read" apart from "the read never got there". A call that comes
 * back empty (no code at the address) or reverted (a contract with no such function) was answered
 * by the chain: the ADDRESS is wrong, and telling the operator to fix connectivity sends them the
 * wrong way. Returns which address refused and how, or undefined for anything else (a transport
 * failure, a timeout), which stays a verification outage.
 */
function contractRefusal(err: unknown): { address?: Address; reason: string } | undefined {
  if (!(err instanceof BaseError)) return undefined;
  const refused = err.walk(
    (e) => e instanceof ContractFunctionZeroDataError || e instanceof ContractFunctionRevertedError,
  );
  if (!(refused instanceof BaseError)) return undefined;
  const call = err.walk((e) => e instanceof ContractFunctionExecutionError);
  return {
    address: call instanceof ContractFunctionExecutionError ? call.contractAddress : undefined,
    // One line: a revert with an unknown error carries its signature on a second line.
    reason: refused.shortMessage.replace(/\s+/g, " "),
  };
}

/**
 * Controller mode: prove the factory is the controller's, the executor still holds all seven
 * grants, and the M5 registry pins are in place. Throws naming the failing check and the env vars
 * that produced it.
 */
export async function assertControllerWiring(
  publicClient: PublicClient,
  p: { controller: Address; factory: Address; identityRegistry: Address; executor: Address },
): Promise<void> {
  let factoryOwner: Address;
  let grants: readonly boolean[];
  let pins: readonly Address[];
  try {
    [factoryOwner, grants, pins] = await Promise.all([
      publicClient.readContract({
        address: p.factory,
        abi: legalManagerFactoryAbi,
        functionName: "owner",
      }) as Promise<Address>,
      Promise.all(
        CONTROLLER_GRANTED_SELECTORS.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "hasRole",
              args: [selectorRole(s.selector), p.executor],
            }) as Promise<boolean>,
        ),
      ),
      Promise.all(
        CONTROLLER_PINNED_SELECTORS.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "boundTarget",
              args: [s.selector],
            }) as Promise<Address>,
        ),
      ),
    ]);
  } catch (err) {
    throw unreadable(
      `the controller wiring (controller ${p.controller}, factory ${p.factory})`,
      err,
    );
  }

  // 1. The factory must be the one the controller owns, or every relayed createEntity reverts
  //    OwnableUnauthorizedAccount. Also catches a deploy whose acceptOwnership never completed.
  if (!isAddressEqual(factoryOwner, p.controller))
    throw new Error(
      `boot: FACTORY_ADDRESS ${p.factory} is owned by ${factoryOwner}, not by CONTROLLER_ADDRESS ${p.controller} — this is not the controller's factory (or the acceptOwnership ceremony has not completed; the controller must ACCEPT the two-step transfer before it can create entities)`,
    );

  // 2. Every standing grant, by name: a rotated executor key, or a revoke-sweep that went too far,
  //    otherwise surfaces as NotAuthorized on whichever onboarding step needs the missing one.
  const missing = CONTROLLER_GRANTED_SELECTORS.filter((_, i) => !grants[i]);
  if (missing.length > 0)
    throw new Error(
      `boot: executor ${p.executor} (the address of PLATFORM_PRIVATE_KEY) is missing ${missing.length} of ${CONTROLLER_GRANTED_SELECTORS.length} selector grants on CONTROLLER_ADDRESS ${p.controller}: ${missing
        .map((s) => `${s.name} (${s.selector})`)
        .join(
          ", ",
        )} — grant them from the controller admin, or check that PLATFORM_PRIVATE_KEY is the key the deploy granted`,
    );

  // 3. M5 pins. An unpinned registry selector is relayable at ANY contract, which is the exact
  //    third-party-upgradeable-proxy risk the pin exists to bound.
  const badPins = CONTROLLER_PINNED_SELECTORS.map((s, i) => ({ s, actual: pins[i] })).filter(
    ({ actual }) => !actual || !isAddressEqual(actual, p.identityRegistry),
  );
  if (badPins.length > 0)
    throw new Error(
      `boot: M5 target pins on CONTROLLER_ADDRESS ${p.controller} do not point at IDENTITY_REGISTRY ${p.identityRegistry}: ${badPins
        .map(({ s, actual }) => `${s.name} -> ${actual}`)
        .join(
          ", ",
        )} — an unpinned registry selector may be relayed at any contract; set it via controller.setBoundTarget from the admin`,
    );
}

/**
 * Minimal-only mode (a controller with no FACTORY_ADDRESS): prove the controller carries none of
 * the full product's standing authority. The executor must hold none of the seven full-product
 * grants and neither registry selector may be pinned. A controller that still has them is a
 * full-product controller, and pointing a Minimal-only deployment at it would leave live grants
 * this box neither uses nor watches. Throws naming every offending selector.
 */
export async function assertNoFullProductGrants(
  publicClient: PublicClient,
  p: { controller: Address; executor: Address },
): Promise<void> {
  let grants: readonly boolean[];
  let pins: readonly Address[];
  try {
    [grants, pins] = await Promise.all([
      Promise.all(
        CONTROLLER_GRANTED_SELECTORS.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "hasRole",
              args: [selectorRole(s.selector), p.executor],
            }) as Promise<boolean>,
        ),
      ),
      Promise.all(
        CONTROLLER_PINNED_SELECTORS.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "boundTarget",
              args: [s.selector],
            }) as Promise<Address>,
        ),
      ),
    ]);
  } catch (err) {
    throw unreadable(`the absence of full-product grants (controller ${p.controller})`, err);
  }

  const held = CONTROLLER_GRANTED_SELECTORS.filter((_, i) => grants[i] !== false);
  const pinned = CONTROLLER_PINNED_SELECTORS.map((s, i) => ({ s, actual: pins[i] })).filter(
    ({ actual }) => !actual || !isAddressEqual(actual, zeroAddress),
  );
  if (held.length === 0 && pinned.length === 0) return;
  const parts: string[] = [];
  if (held.length > 0)
    parts.push(
      `executor ${p.executor} (the address of PLATFORM_PRIVATE_KEY) holds ${held.map((s) => `${s.name} (${s.selector})`).join(", ")}`,
    );
  if (pinned.length > 0)
    parts.push(`${pinned.map(({ s, actual }) => `${s.name} is pinned to ${actual}`).join(", ")}`);
  throw new Error(
    `boot: CONTROLLER_ADDRESS ${p.controller} carries full-product authority while FACTORY_ADDRESS is unset: ${parts.join("; ")} — this deployment is pointed at a full-product controller; deploy a Minimal-only controller, or set FACTORY_ADDRESS to run the full product`,
  );
}

/**
 * The typed-data domain the legal-body factory signs under (its name and version are fixed in the
 * contract's constructor). Link and amendment signatures are built against exactly this domain.
 */
export const LEGAL_BODY_FACTORY_DOMAIN = { name: "Novi LegalBodyFactory", version: "1" } as const;

/**
 * Legal-body mode: prove the factory belongs to the controller with no handover pending, reads the
 * configured identity registry, signs under the expected typed-data domain on the configured chain,
 * and that both executor grants exist and are pinned to it. Every mismatch otherwise surfaces at a
 * customer's first order as an opaque relay revert.
 *
 * A factory that lists versions of the legal body's code gets three more checks: it lists at least
 * one version (its constructor lists the first, so a count of zero is not this build's factory),
 * both release selectors and the take-back selector are pinned to it, and the executor holds none
 * of the three (a release and a take-back are cold-key ceremonies). A factory with no list of
 * versions gets none of these checks, and boots only once it shows it creates fixed copies
 * ({assertCreatesFixedCopies}): a `versionCount()` that comes back refused is not, alone, taken
 * for a factory without versions. The result says which kind stands at the address: the number of
 * versions listed, or `null` for a factory proved to create fixed copies. The backend states each
 * legal body's code from that result for as long as it runs.
 *
 * An executor that holds the controller's WILDCARD_ROLE, so that no pinned selector is kept from
 * it, is refused before this check, by `assertNoWildcardHolder` (`wildcardLedger.ts`).
 *
 * Why the domain and the chain id: every legal-body record stores its chain id, write-once, and
 * every link signature is bound to this domain (name, version, chain id, the factory's address).
 * The factory reports the chain it actually runs on, so a chain id in the config that is not the
 * chain behind the RPC is caught here. Left unchecked, it would surface at a customer's first
 * order as a bad signature, after records carrying the wrong chain id had already been written.
 */
export async function assertLegalBodyFactoryWiring(
  publicClient: PublicClient,
  p: {
    factory: Address;
    controller: Address;
    identityRegistry: Address;
    executor: Address;
    /** The configured chain id (ARC_CHAIN_ID). */
    chainId: number;
  },
): Promise<{ versionCount: bigint | null }> {
  let owner: Address;
  let pendingOwner: Address;
  let registry: Address;
  // eip712Domain() returns (fields, name, version, chainId, verifyingContract, salt, extensions).
  let domain: readonly [Hex, string, string, bigint, Address, Hex, readonly bigint[]];
  let pins: readonly Address[];
  let grants: readonly boolean[];
  try {
    [owner, pendingOwner, registry, domain, pins, grants] = await Promise.all([
      publicClient.readContract({
        address: p.factory,
        abi: legalBodyFactoryAbi,
        functionName: "owner",
      }) as Promise<Address>,
      publicClient.readContract({
        address: p.factory,
        abi: legalBodyFactoryAbi,
        functionName: "pendingOwner",
      }) as Promise<Address>,
      publicClient.readContract({
        address: p.factory,
        abi: legalBodyFactoryAbi,
        functionName: "identityRegistry",
      }) as Promise<Address>,
      publicClient.readContract({
        address: p.factory,
        abi: legalBodyFactoryAbi,
        functionName: "eip712Domain",
      }) as Promise<typeof domain>,
      Promise.all(
        LEGAL_BODY_GRANTED_SELECTORS.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "boundTarget",
              args: [s.selector],
            }) as Promise<Address>,
        ),
      ),
      Promise.all(
        LEGAL_BODY_GRANTED_SELECTORS.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "hasRole",
              args: [selectorRole(s.selector), p.executor],
            }) as Promise<boolean>,
        ),
      ),
    ]);
  } catch (err) {
    const refused = contractRefusal(err);
    if (!refused) throw unreadable(`the legal-body factory wiring (factory ${p.factory})`, err);
    // The two controller reads (pins and grants) are the only ones not made at the factory.
    const atController =
      refused.address !== undefined &&
      isAddressEqual(refused.address, p.controller) &&
      !isAddressEqual(p.controller, p.factory);
    throw new Error(
      atController
        ? `boot: CONTROLLER_ADDRESS ${p.controller} does not answer as the controller of LEGAL_BODY_FACTORY_ADDRESS ${p.factory} on this chain (${refused.reason})`
        : `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} does not answer as a legal-body factory on this chain (${refused.reason})`,
      { cause: err },
    );
  }

  if (!isAddressEqual(owner, p.controller))
    throw new Error(
      `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} is owned by ${owner}, not by CONTROLLER_ADDRESS ${p.controller} — this is not the controller's legal-body factory`,
    );
  if (!isAddressEqual(pendingOwner, zeroAddress))
    throw new Error(
      `boot: an ownership handover of LEGAL_BODY_FACTORY_ADDRESS ${p.factory} to ${pendingOwner} is pending — refusing to boot until it is accepted or cancelled (the executor's grants would stop reaching it)`,
    );
  if (!isAddressEqual(registry, p.identityRegistry))
    throw new Error(
      `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} reads identity registry ${registry}, not IDENTITY_REGISTRY ${p.identityRegistry}`,
    );
  const [, domainName, domainVersion, domainChainId, verifyingContract] = domain;
  if (domainChainId !== BigInt(p.chainId))
    throw new Error(
      `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} signs for chain id ${domainChainId}, not ARC_CHAIN_ID ${p.chainId} — the configured chain id is not the chain this factory runs on; every legal-body record would store the wrong chain and every link signature would be refused`,
    );
  if (!isAddressEqual(verifyingContract, p.factory))
    throw new Error(
      `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} names ${verifyingContract} as the verifying contract of its typed-data domain, not itself — link signatures built for this address would be refused`,
    );
  if (domainName !== LEGAL_BODY_FACTORY_DOMAIN.name)
    throw new Error(
      `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} has typed-data domain name ${JSON.stringify(domainName)}, not ${JSON.stringify(LEGAL_BODY_FACTORY_DOMAIN.name)} — this is not the legal-body factory this build signs for`,
    );
  if (domainVersion !== LEGAL_BODY_FACTORY_DOMAIN.version)
    throw new Error(
      `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} has typed-data domain version ${JSON.stringify(domainVersion)}, not ${JSON.stringify(LEGAL_BODY_FACTORY_DOMAIN.version)} — this build signs for another version of the factory`,
    );
  const badPins = LEGAL_BODY_GRANTED_SELECTORS.filter(
    (_, i) => !pins[i] || !isAddressEqual(pins[i]!, p.factory),
  );
  if (badPins.length > 0)
    throw new Error(
      `boot: ${badPins.map((s) => `${s.name} (${s.selector})`).join(", ")} not pinned to LEGAL_BODY_FACTORY_ADDRESS ${p.factory} on CONTROLLER_ADDRESS ${p.controller} — pin each selector to the factory (setBoundTarget) before granting it`,
    );
  const missing = LEGAL_BODY_GRANTED_SELECTORS.filter((_, i) => !grants[i]);
  if (missing.length > 0)
    throw new Error(
      `boot: executor ${p.executor} (the address of PLATFORM_PRIVATE_KEY) is missing ${missing.map((s) => `${s.name} (${s.selector})`).join(", ")} on CONTROLLER_ADDRESS ${p.controller} — grant it from the controller admin`,
    );

  let versionCount: bigint | null;
  try {
    versionCount = await versionCountOf(publicClient, p.factory);
  } catch (err) {
    throw unreadable(`the versions listed by the legal-body factory (factory ${p.factory})`, err);
  }
  if (versionCount === null) {
    await assertCreatesFixedCopies(publicClient, p.factory);
    return { versionCount };
  }
  if (versionCount < 1n)
    throw new Error(
      `boot: LEGAL_BODY_FACTORY_ADDRESS ${p.factory} lists no version of the legal body's code, though a legal-body factory lists its first version when it is deployed — this is not a factory this build can serve`,
    );
  await assertPinnedAndNotGranted(
    publicClient,
    p,
    LEGAL_BODY_RELEASE_SELECTORS,
    "the release selectors",
    "a release of legal-body code is a cold-key ceremony",
  );
  await assertPinnedAndNotGranted(
    publicClient,
    p,
    LEGAL_BODY_TAKE_BACK,
    "the take-back selector",
    "a take-back of a legal body is a cold-key ceremony",
  );
  return { versionCount };
}

/**
 * The rule for a selector only a cold key may use: each of `selectors` is pinned to the factory on
 * the controller, and the executor does not hold it. `what` names the list when a read fails;
 * `ceremony` says, in the refusal of a grant, why no executor may hold it.
 */
async function assertPinnedAndNotGranted(
  publicClient: PublicClient,
  p: { factory: Address; controller: Address; executor: Address },
  selectors: readonly GrantedSelector[],
  what: string,
  ceremony: string,
): Promise<void> {
  let pins: readonly Address[];
  let grants: readonly boolean[];
  try {
    [pins, grants] = await Promise.all([
      Promise.all(
        selectors.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "boundTarget",
              args: [s.selector],
            }) as Promise<Address>,
        ),
      ),
      Promise.all(
        selectors.map(
          (s) =>
            publicClient.readContract({
              address: p.controller,
              abi: noviControllerAbi,
              functionName: "hasRole",
              args: [selectorRole(s.selector), p.executor],
            }) as Promise<boolean>,
        ),
      ),
    ]);
  } catch (err) {
    const refused = contractRefusal(err);
    if (!refused) throw unreadable(`${what} of the legal-body factory (factory ${p.factory})`, err);
    throw new Error(
      `boot: CONTROLLER_ADDRESS ${p.controller} does not answer as the controller of LEGAL_BODY_FACTORY_ADDRESS ${p.factory} on this chain (${refused.reason})`,
      { cause: err },
    );
  }
  const unpinned = selectors.filter((_, i) => !pins[i] || !isAddressEqual(pins[i]!, p.factory));
  if (unpinned.length > 0)
    throw new Error(
      `boot: ${unpinned.map((s) => `${s.name} (${s.selector})`).join(", ")} not pinned to LEGAL_BODY_FACTORY_ADDRESS ${p.factory} on CONTROLLER_ADDRESS ${p.controller} — pin each selector to the factory (setBoundTarget) from the controller admin`,
    );
  const held = selectors.filter((_, i) => grants[i]);
  if (held.length > 0)
    throw new Error(
      `boot: executor ${p.executor} (the address of PLATFORM_PRIVATE_KEY) holds ${held.map((s) => `${s.name} (${s.selector})`).join(", ")} on CONTROLLER_ADDRESS ${p.controller} — ${ceremony} and no executor may hold it; revoke the grant from the controller admin`,
    );
}

/**
 * The proof that a factory answering no `versionCount()` creates each legal body as a fixed copy:
 * `predictLegalBody` with a salt of 32 zero bytes answers the CREATE2 address of a minimal proxy
 * (EIP-1167) to the code `implementation()` names. A factory that lists versions predicts the
 * address of an ERC-1967 proxy instead, so a `versionCount()` refused by a node that reports a
 * failure as a revert stops the start here. Without this, the checks of the release selectors and
 * of the take-back selector would be skipped, and every legal body of an upgradeable factory would
 * be stated as fixed code.
 */
async function assertCreatesFixedCopies(publicClient: PublicClient, factory: Address) {
  const notFixedCopies = `boot: LEGAL_BODY_FACTORY_ADDRESS ${factory} answers no versionCount(), and does not show that it creates each legal body as a fixed copy of its code: this build serves a factory that lists versions or one that creates fixed copies, and cannot tell which this is`;
  let code: Address;
  let predicted: Address;
  try {
    [code, predicted] = await Promise.all([
      publicClient.readContract({
        address: factory,
        abi: legalBodyFactoryAbi,
        functionName: "implementation",
      }) as Promise<Address>,
      publicClient.readContract({
        address: factory,
        abi: legalBodyFactoryAbi,
        functionName: "predictLegalBody",
        args: [zeroHash],
      }) as Promise<Address>,
    ]);
  } catch (err) {
    const refused = contractRefusal(err);
    if (!refused) throw unreadable(`the kind of the legal-body factory (factory ${factory})`, err);
    throw new Error(`${notFixedCopies} (${refused.reason})`, { cause: err });
  }
  const fixedCopy = getContractAddress({
    opcode: "CREATE2",
    from: factory,
    salt: zeroHash,
    bytecode: concatHex([MINIMAL_PROXY_CREATION_HEAD, code, MINIMAL_PROXY_CREATION_TAIL]),
  });
  if (!isAddressEqual(predicted, fixedCopy)) throw new Error(notFixedCopies);
}

/** The creation code of a minimal proxy (EIP-1167), before and after the address of the code it
 *  runs. */
const MINIMAL_PROXY_CREATION_HEAD: Hex = "0x3d602d80600a3d3981f3363d3d373d3d3d363d73";
const MINIMAL_PROXY_CREATION_TAIL: Hex = "0x5af43d82803e903d91602b57fd5bf3";

/** How long, in seconds, a version other than the first must have been published before the
 *  factory creates a legal body on it, as this build states the factory's `MIN_VERSION_AGE()`:
 *  seven days. */
export const STATED_MIN_VERSION_AGE = 604_800n;

/**
 * Prove that the factory would create a legal body on the version this deployment offers
 * (LEGAL_BODY_START_VERSION), by the factory's own rules for the version of a creation; else
 * throws. The version offered is the setting's, never the latest the factory lists. In order:
 * 1. `versionCount()`: the factory keeps a list of versions. A factory that does not answer it
 *    keeps none, and is refused.
 * 2. The start version is on the list: not above the count.
 * 3. `versionInfo` of the start version: it is not withdrawn.
 * 4. A version other than the first was published at least {STATED_MIN_VERSION_AGE} before the
 *    latest block's time: the factory refuses a creation on a younger one. The refusal says from
 *    when the factory accepts one.
 * 5. The code at the version's implementation: there is some.
 * 6. That code is the code the factory recorded for the version: its hash is `versionInfo`'s
 *    `codehash`. The factory moves no legal body to a version whose code has changed since it was
 *    published (`VersionCodeChanged`), at a creation or at an upgrade.
 *
 * Each refusal starts `boot: LEGAL_BODY_START_VERSION <n> cannot be offered: `. A read the node
 * could not answer is `unreadable`: an outage, not a refusal. A later version on the list does
 * not stop the start: it is said in one line, and it is not offered until the setting names it.
 *
 * Returns the start version and its implementation, for the start line.
 */
export async function assertStartVersionOffered(
  publicClient: PublicClient,
  p: { factory: Address; startVersion: bigint },
): Promise<{ version: bigint; implementation: Address }> {
  const n = p.startVersion;
  const what = `LEGAL_BODY_START_VERSION ${n} on the legal-body factory (factory ${p.factory})`;
  const notOffered = (why: string, cause?: unknown) =>
    new Error(
      `boot: LEGAL_BODY_START_VERSION ${n} cannot be offered: ${why}`,
      cause === undefined ? undefined : { cause },
    );

  // 1. The factory keeps a list of versions.
  let count: bigint | null;
  try {
    count = await versionCountOf(publicClient, p.factory);
  } catch (err) {
    throw unreadable(what, err);
  }
  if (count === null) throw notOffered("this factory keeps no list of versions");

  // 2. The start version is on the list.
  if (n > count) throw notOffered(`the factory lists ${count} version(s)`);

  // 3. It is not withdrawn.
  let info: { implementation: Address; publishedAt: bigint; withdrawn: boolean; codehash: Hex };
  try {
    info = await publicClient.readContract({
      address: p.factory,
      abi: legalBodyFactoryAbi,
      functionName: "versionInfo",
      args: [n],
    });
  } catch (err) {
    const refused = contractRefusal(err);
    if (!refused) throw unreadable(what, err);
    // A listed version the factory will not describe: nothing says a creation on it would pass.
    throw notOffered(`the factory does not answer versionInfo(${n}) (${refused.reason})`, err);
  }
  if (info.withdrawn) throw notOffered("it was withdrawn");

  // 4. A version other than the first is old enough.
  if (n !== 1n) {
    let now: bigint;
    try {
      now = (await publicClient.getBlock({ blockTag: "latest" })).timestamp;
    } catch (err) {
      throw unreadable(what, err);
    }
    const acceptedFrom = info.publishedAt + STATED_MIN_VERSION_AGE;
    if (now < acceptedFrom)
      throw notOffered(
        `it was published less than 7 days ago; the factory accepts a creation on it from ${new Date(Number(acceptedFrom) * 1000).toISOString()}`,
      );
  }

  // 5. Its implementation holds code.
  let code: Hex | undefined;
  try {
    code = await publicClient.getCode({ address: info.implementation });
  } catch (err) {
    throw unreadable(what, err);
  }
  if (code === undefined || code === "0x")
    throw notOffered(`the factory lists it at ${info.implementation}, where there is no code`);

  // 6. That code is the code the factory recorded for it.
  const codeHash = keccak256(code);
  if (codeHash !== info.codehash.toLowerCase())
    throw notOffered(
      `the code at its implementation, ${info.implementation}, is no longer the code the factory recorded for it (the code there hashes to ${codeHash}, and the factory recorded ${info.codehash})`,
    );

  if (count > n)
    console.log(
      `[boot] legal-body start version ${n} of ${count} listed: a later version is listed and is not offered`,
    );
  return { version: n, implementation: info.implementation };
}

/** The bounds of the amendment delay a factory takes, in seconds, as the version states them. */
const STATED_MIN_AMENDMENT_DELAY = 172_800n;
const STATED_MAX_AMENDMENT_DELAY = 2_592_000n;

/** What `MAX_AMENDMENT_DELAY()` answers on legal-body code under which the wallet that started a
 *  dissolution can cancel it. */
const CANCELLABLE_DISSOLUTION_CODE_MAX_AMENDMENT_DELAY = 31_536_000n;

/** How long, in seconds, a scheduled amendment, upgrade or change of guardian can be carried out
 *  once its wait has passed, as the version states the factory's `EXECUTION_WINDOW()`: thirty
 *  days. */
const STATED_EXECUTION_WINDOW = 2_592_000n;

/** The waits of a change of guardian, in seconds, as the version states them: a change the
 *  Guardian Wallet and the new wallet approve waits the body's delay or fourteen days, whichever
 *  is longer (`GUARDIAN_CHANGE_MIN_DELAY()`); a recovery its recovery wallet starts waits thirty
 *  days (`GUARDIAN_RECOVERY_DELAY()`). */
const STATED_GUARDIAN_CHANGE_MIN_DELAY = 1_209_600n;
const STATED_GUARDIAN_RECOVERY_DELAY = 2_592_000n;

/** How long, in seconds, after a legal body's creation the factory's owner can take it back, as
 *  the version states the factory's `DISAVOWAL_WINDOW()`: fourteen days. */
const STATED_DISAVOWAL_WINDOW = 1_209_600n;

/** How long, in seconds, before its time limit the factory accepts a signed approval other than
 *  the adoption, as the version states the factory's `MAX_SIGNATURE_WINDOW()`: twenty-four
 *  hours. */
const STATED_SIGNATURE_WINDOW = 86_400n;

/** What a factory's `UPGRADE_TYPEHASH()` and `UPGRADE_CANCEL_TYPEHASH()` are the hashes of: what
 *  the Guardian Wallet signs for an upgrade, and for its cancel, as the version states them. */
const STATED_UPGRADE_TYPE =
  "LegalBodyUpgrade(address legalBody,uint256 version,address implementation,uint256 nonce,uint256 deadline)";
const STATED_UPGRADE_CANCEL_TYPE =
  "LegalBodyUpgradeCancel(address legalBody,uint256 version,uint256 nonce,uint256 deadline)";

/** What the factory's other type hashes are the hashes of, as the version states them, each copied
 *  from `LegalBodyFactory.sol` character for character: the Guardian Wallet's approval of an
 *  amendment and its cancel, the approval of a change of guardian by the Guardian Wallet and the
 *  new wallet and the Guardian Wallet's cancel of it, the recovery wallet's start of a recovery,
 *  the Guardian Wallet's naming of a recovery wallet, and the approval of a re-link by the
 *  identity owner and the Guardian Wallet. What the Guardian Wallet signs to adopt is
 *  `FACTORY_ADOPTION_TYPE`, the one string the adoption message the server serves is built on. */
const STATED_AMENDMENT_TYPE =
  "OperatingAgreementUpdate(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)";
const STATED_AMENDMENT_CANCEL_TYPE =
  "OperatingAgreementUpdateCancel(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)";
const STATED_GUARDIAN_CHANGE_TYPE =
  "GuardianChange(string statement,address legalBody,address currentGuardian,address newGuardian,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)";
const STATED_GUARDIAN_CHANGE_CANCEL_TYPE =
  "GuardianChangeCancel(address legalBody,address newGuardian,uint256 nonce,uint256 deadline)";
const STATED_GUARDIAN_RECOVERY_TYPE =
  "GuardianRecovery(string statement,address legalBody,address currentGuardian,address recoveryWallet,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)";
const STATED_RECOVERY_WALLET_TYPE =
  "RecoveryWallet(address legalBody,address recoveryWallet,uint256 nonce,uint256 deadline)";
const STATED_RELINK_TYPE =
  "LegalBodyRelink(address legalBody,uint256 agentId,address identityOwner,uint256 nonce,uint256 deadline)";

/**
 * The seven other signatures the factory takes, in the order the proof compares them: the getter
 * of the factory's type hash, the type string it is the hash of, and how a refusal names the
 * signature and what the version says it names.
 */
const STATED_SIGNATURES = [
  {
    getter: "AMENDMENT_TYPEHASH",
    type: STATED_AMENDMENT_TYPE,
    signature: "the Guardian Wallet's approval of an amendment",
    names:
      "the legal body, the fingerprint of the new operating agreement, a number that works once and a time limit",
  },
  {
    getter: "AMENDMENT_CANCEL_TYPEHASH",
    type: STATED_AMENDMENT_CANCEL_TYPE,
    signature: "the Guardian Wallet's cancel of an amendment",
    names:
      "the legal body, the fingerprint of the amendment it cancels, a number that works once and a time limit",
  },
  {
    getter: "GUARDIAN_CHANGE_TYPEHASH",
    type: STATED_GUARDIAN_CHANGE_TYPE,
    signature: "the Guardian Wallet's and the new wallet's approval of a change of guardian",
    names:
      "the words by which the new wallet takes the legal body over, the legal body, the Guardian Wallet, the new wallet, the fingerprint of the operating agreement in force, a number that works once and a time limit",
  },
  {
    getter: "GUARDIAN_CHANGE_CANCEL_TYPEHASH",
    type: STATED_GUARDIAN_CHANGE_CANCEL_TYPE,
    signature: "the Guardian Wallet's cancel of a change of guardian",
    names: "the legal body, the new wallet, a number that works once and a time limit",
  },
  {
    getter: "GUARDIAN_RECOVERY_TYPEHASH",
    type: STATED_GUARDIAN_RECOVERY_TYPE,
    signature: "the recovery wallet's start of a recovery",
    names:
      "the words by which the recovery wallet takes the legal body over, the legal body, the Guardian Wallet, the recovery wallet, the fingerprint of the operating agreement in force, a number that works once and a time limit",
  },
  {
    getter: "RECOVERY_WALLET_TYPEHASH",
    type: STATED_RECOVERY_WALLET_TYPE,
    signature: "the Guardian Wallet's naming of a recovery wallet",
    names: "the legal body, the recovery wallet, a number that works once and a time limit",
  },
  {
    getter: "RELINK_TYPEHASH",
    type: STATED_RELINK_TYPE,
    signature: "the identity owner's and the Guardian Wallet's approval of a re-link",
    names:
      "the legal body, the agent, the identity owner, a number that works once and a time limit",
  },
] as const;

/** What `initializedVersion()` answers on locked code: the largest count, which no setup step can
 *  follow. */
const LOCKED_CODE_INITIALIZED_VERSION = 2n ** 64n - 1n;

/** The storage slot an ERC-1967 proxy keeps the address of its code in:
 *  `keccak256("eip1967.proxy.implementation") - 1`. */
const ERC1967_IMPLEMENTATION_SLOT: Hex = toHex(
  hexToBigInt(keccak256(toHex("eip1967.proxy.implementation"))) - 1n,
  { size: 32 },
);

/**
 * What the start line says was proved, for each named set of facts. A name without a line here,
 * or without a proof in {assertLegalBodyContractFacts}, does not compile. The line of
 * `guardian_signed_upgrades_cancellable_dissolution` says what those facts were; this build never
 * prints it, as its proof always refuses ({refuseEarlierContract}).
 */
export const LEGAL_BODY_CONTRACT_FACTS_PROVED: Readonly<Record<LegalBodyContractFacts, string>> =
  Object.freeze({
    fixed_copy_cancellable_dissolution:
      "fixed copies of one code, amendment delay bounds, a dissolution its starter can cancel",
    guardian_signed_upgrades_cancellable_dissolution:
      "a list of versions whose first is the code a legal body is created on, one creation code for every legal body at the address the factory predicts, locked code a legal body can leave by an upgrade, thirty days to carry out an upgrade, what the Guardian Wallet signs for an upgrade and for its cancel, amendment delay bounds, a dissolution its starter can cancel",
    guardian_signed_changes_adoption_on_chain:
      "a list of versions whose first is the code every legal body is created from, one creation code for every legal body at the address the factory predicts, locked code a legal body can leave by an upgrade, thirty days to carry out a scheduled amendment, upgrade or change of guardian, what the Guardian Wallet signs for an upgrade and for its cancel, amendment delay bounds, a dissolution its starter can cancel, a change of guardian that waits at least fourteen days and a recovery thirty, the adoption the factory checks with its age, the age of its version, the length of its words and its form, what each other signature names, a take-back that closes fourteen days after creation",
  });

/** One proof's subject, and how it words a refusal and a read the node could not answer. */
interface ContractFactsSubject {
  readonly factory: Address;
  /** The version a legal body is created on, and its code, as {assertStartVersionOffered} offered
   *  them. */
  readonly start: { readonly version: bigint; readonly implementation: Address };
  /** Names the facts being read, for a verification outage. */
  readonly what: string;
  /** A refusal: the version cannot be served, and `fact` is why. */
  readonly notServable: (fact: string, cause?: unknown) => Error;
}

/** `implementation()` on the factory: the address of the code its legal bodies are created from. */
async function legalBodyCodeOf(publicClient: PublicClient, s: ContractFactsSubject) {
  try {
    return (await publicClient.readContract({
      address: s.factory,
      abi: legalBodyFactoryAbi,
      functionName: "implementation",
    })) as Address;
  } catch (err) {
    if (!contractRefusal(err)) throw unreadable(s.what, err);
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer implementation(), the code its legal bodies run`,
      err,
    );
  }
}

/** `MIN_AMENDMENT_DELAY()` and `MAX_AMENDMENT_DELAY()` on the factory: the bounds of the amendment
 *  delay a legal body is created with are the ones the version states. */
async function assertStatedDelayBounds(publicClient: PublicClient, s: ContractFactsSubject) {
  let minDelay: bigint;
  let maxDelay: bigint;
  try {
    [minDelay, maxDelay] = await Promise.all([
      publicClient.readContract({
        address: s.factory,
        abi: legalBodyFactoryAbi,
        functionName: "MIN_AMENDMENT_DELAY",
      }) as Promise<bigint>,
      publicClient.readContract({
        address: s.factory,
        abi: legalBodyFactoryAbi,
        functionName: "MAX_AMENDMENT_DELAY",
      }) as Promise<bigint>,
    ]);
  } catch (err) {
    if (!contractRefusal(err)) throw unreadable(s.what, err);
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer the bounds of its amendment delay, and this version states ${STATED_MIN_AMENDMENT_DELAY} to ${STATED_MAX_AMENDMENT_DELAY}`,
      err,
    );
  }
  if (minDelay !== STATED_MIN_AMENDMENT_DELAY || maxDelay !== STATED_MAX_AMENDMENT_DELAY)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} takes an amendment delay from ${minDelay} to ${maxDelay} seconds, and this version states ${STATED_MIN_AMENDMENT_DELAY} to ${STATED_MAX_AMENDMENT_DELAY}`,
    );
}

/** `MAX_AMENDMENT_DELAY()` on the code: a constant the contract gained in the same change as the
 *  rule that lets the wallet that started a dissolution cancel it. Code that does not answer it,
 *  or answers another value, is refused as code without that rule. */
async function assertCancellableDissolution(
  publicClient: PublicClient,
  s: ContractFactsSubject,
  code: Address,
  notCancellable: string,
) {
  let codeMaxDelay: bigint;
  try {
    codeMaxDelay = (await publicClient.readContract({
      address: code,
      abi: legalBodyAbi,
      functionName: "MAX_AMENDMENT_DELAY",
    })) as bigint;
  } catch (err) {
    if (!contractRefusal(err)) throw unreadable(s.what, err);
    throw s.notServable(notCancellable, err);
  }
  if (codeMaxDelay !== CANCELLABLE_DISSOLUTION_CODE_MAX_AMENDMENT_DELAY)
    throw s.notServable(notCancellable);
}

/**
 * `fixed_copy_cancellable_dissolution`, in four reads and one local computation, in this order:
 * 1. `implementation()` on the factory: the address of the code its legal bodies run.
 * 2. `predictLegalBody` on the factory, with a salt of 32 zero bytes, against the address computed
 *    here: the CREATE2 address of a minimal proxy (EIP-1167) to that code, created by the factory
 *    with that salt. Equal, the factory says it creates each legal body as a fixed copy: its
 *    bytecode holds the code's address, and no call can point it at other code.
 * 3. `MIN_AMENDMENT_DELAY()` and `MAX_AMENDMENT_DELAY()` on the factory: the bounds of the
 *    amendment delay a legal body is created with are the ones the version states.
 * 4. `MAX_AMENDMENT_DELAY()` on the code: a constant the contract gained in the same change as the
 *    rule that lets the wallet that started a dissolution cancel it. Code that does not answer it,
 *    or answers another value, is refused as code without that rule.
 */
async function proveFixedCopies(publicClient: PublicClient, s: ContractFactsSubject) {
  // 1. The code the factory's legal bodies run.
  const code = await legalBodyCodeOf(publicClient, s);

  // 2. Each legal body is a fixed copy of that code.
  const notFixedCopies = `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not create each legal body as a fixed copy of the code at ${code}, and this version is written for legal bodies whose code is never replaced`;
  let predicted: Address;
  try {
    predicted = (await publicClient.readContract({
      address: s.factory,
      abi: legalBodyFactoryAbi,
      functionName: "predictLegalBody",
      args: [zeroHash],
    })) as Address;
  } catch (err) {
    if (!contractRefusal(err)) throw unreadable(s.what, err);
    throw s.notServable(notFixedCopies, err);
  }
  const fixedCopy = getContractAddress({
    opcode: "CREATE2",
    from: s.factory,
    salt: zeroHash,
    bytecode: concatHex([MINIMAL_PROXY_CREATION_HEAD, code, MINIMAL_PROXY_CREATION_TAIL]),
  });
  if (!isAddressEqual(predicted, fixedCopy)) throw s.notServable(notFixedCopies);

  // 3. The bounds of the amendment delay the factory takes.
  await assertStatedDelayBounds(publicClient, s);

  // 4. The code lets the wallet that started a dissolution cancel it.
  await assertCancellableDissolution(
    publicClient,
    s,
    code,
    `the legal bodies of LEGAL_BODY_FACTORY_ADDRESS ${s.factory} run code under which the wallet that started a dissolution cannot cancel it, and this version says the Guardian Wallet can`,
  );
}

/** One read of a proof: the contract's answer. A read the contract refuses is a refusal worded
 *  `refusal`; a read the node could not answer is a verification outage. */
async function factRead<T>(
  s: ContractFactsSubject,
  refusal: string,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!contractRefusal(err)) throw unreadable(s.what, err);
    throw s.notServable(refusal, err);
  }
}

/**
 * `guardian_signed_changes_adoption_on_chain`, in thirty reads and one local computation, and
 * four reads more when the start version is not the first, in this order:
 * 1. `implementation()` on the factory: the address of the code every legal body is created from.
 * 2. `versionCount()` on the factory: it keeps a list of versions of that code. A factory that
 *    does not answer creates each legal body as a fixed copy, and is refused.
 * 3. `versionInfo(1)` on the factory: the first version on the list is the code of read 1 and is
 *    not withdrawn. Every legal body is created from that code and, in the same transaction,
 *    moved to the version its Guardian Wallet adopted when that is a later one. The version this
 *    deployment offers new legal bodies is the configured start version
 *    (LEGAL_BODY_START_VERSION), which {assertStartVersionOffered} checks; this proof reads its
 *    code at step 17.
 * 4. `versionOfImplementation` on the factory, for that code: the list files it under version 1
 *    and under no other number.
 * 5. `proxyInitCodeHash()` and `predictLegalBody` on the factory, with a salt of 32 zero bytes,
 *    against the CREATE2 address computed here from the factory, that salt and that hash. Equal,
 *    the factory says it creates every legal body from one creation code, fixed when the factory
 *    was deployed, at an address the request alone decides.
 * 6. `proxiableUUID()` on the code: it names the ERC-1967 slot, so the code is one a legal body
 *    can leave by an upgrade.
 * 7. `initializedVersion()` and `registrar()` on the code: the code itself is locked, set up by no
 *    one, and it answers the count of setup steps an upgrade is checked against.
 * 8. `EXECUTION_WINDOW()` on the factory: a scheduled amendment, upgrade or change of guardian can
 *    be carried out for thirty days once its wait has passed.
 * 9. `UPGRADE_TYPEHASH()` and `UPGRADE_CANCEL_TYPEHASH()` on the factory: what the Guardian
 *    Wallet's signature names for an upgrade and for its cancel.
 * 10. `MIN_AMENDMENT_DELAY()` and `MAX_AMENDMENT_DELAY()` on the factory: the bounds of the
 *    amendment delay, which is also the delay of an upgrade.
 * 11. `MAX_AMENDMENT_DELAY()` on the code: the wallet that started a dissolution can cancel it.
 * 12. `GUARDIAN_CHANGE_MIN_DELAY()` and `GUARDIAN_RECOVERY_DELAY()` on the factory: the waits of a
 *    change of guardian, fourteen days at least, and of a recovery, thirty days.
 * 13. `MAX_ADOPTION_AGE()`, `MIN_VERSION_AGE()`, `MAX_STATEMENT_BYTES()` and `ADOPTION_TYPEHASH()`
 *    on the factory: the rules by which it takes the Guardian Wallet's adoption are the ones the
 *    server checks an adoption against before it is sent (`FACTORY_MAX_ADOPTION_AGE_SECONDS`,
 *    {STATED_MIN_VERSION_AGE}, `MAX_ADOPTION_STATEMENT_BYTES`), and its type hash is the hash of
 *    `FACTORY_ADOPTION_TYPE`, the type string of the adoption message the server serves.
 * 14. The seven other type hashes on the factory ({STATED_SIGNATURES}): what each other signature
 *    it takes names.
 * 15. `DISAVOWAL_WINDOW()` on the factory: its owner can take a legal body back only in the
 *    body's first fourteen days.
 * 16. `MAX_SIGNATURE_WINDOW()` on the factory: it accepts a signed approval other than the
 *    adoption only in the twenty-four hours before its time limit.
 * 17. When the start version is not the first: reads 6, 7 and 11 again, on the start version's
 *    code ({assertStartVersionOffered}'s answer), which a legal body created now runs from its
 *    creation, with the same rules. Each refusal of reads 6, 7 and 11 names the code it read: the
 *    first version's, or the start version's.
 *
 * Four limits. What a version other than the first and the start version does is not proved: a
 * legal body upgraded to it runs code this proof does not read. Neither code read here is compared
 * with a hash this build holds: a logic contract of this kind holds its own address, so its code
 * differs at each deployment, and reads 6, 7 and 11 are the proof of what it is (the start
 * version's code is compared with the hash the factory recorded when it was published, by
 * {assertStartVersionOffered}). The creation code of read 5 is not compared with the ERC-1967
 * proxy's either: compiled code ends with a hash of its build's settings, which differs between
 * two builds of the same source, so that comparison holds only in the build that deployed the
 * factory, where the deploy script makes it (`DeployMinimal.s.sol`). What the factory created is
 * checked on each body instead, when the statement states its code (`LegalBodyChain.bodyCode`):
 * the runtime, its trailer cut, is the pinned standard proxy, and the implementation slot names
 * the version the factory records. And that the factory's own code cannot be changed rests on
 * which contract stands at the address, as {assertLegalBodyContractFacts} says.
 *
 * That only the controller's admin can add a version to the list, withdraw one or take a legal
 * body back, through selectors pinned to the factory and granted to no one, is proved with the
 * factory's wiring ({assertLegalBodyFactoryWiring}), not here.
 */
async function proveGuardianSignedChanges(publicClient: PublicClient, s: ContractFactsSubject) {
  const factory = { address: s.factory, abi: legalBodyFactoryAbi } as const;

  // 1. The code every legal body is created from.
  const code = await legalBodyCodeOf(publicClient, s);

  // 2. The factory keeps a list of versions.
  let versionCount: bigint | null;
  try {
    versionCount = await versionCountOf(publicClient, s.factory);
  } catch (err) {
    throw unreadable(s.what, err);
  }
  if (versionCount === null)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} keeps no list of versions of the legal body's code, so its legal bodies are fixed copies, and this version is written for legal bodies whose code moves to a later version with the Guardian Wallet's signature`,
    );

  // 3. The first version on the list is that code, and is not withdrawn.
  const notCreatedOnFirst = (first: string) =>
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} creates each legal body from the code at ${code}, and its first version is ${first}, while this version says a legal body is created from the code of the factory's first version`;
  if (versionCount < 1n) throw s.notServable(notCreatedOnFirst("not listed"));
  const first = await factRead(s, notCreatedOnFirst("not readable"), () =>
    publicClient.readContract({ ...factory, functionName: "versionInfo", args: [1n] }),
  );
  if (!isAddressEqual(first.implementation, code))
    throw s.notServable(notCreatedOnFirst(`the code at ${first.implementation}`));
  if (first.withdrawn) throw s.notServable(notCreatedOnFirst("withdrawn"));

  // 4. The list files that code under version 1.
  const filedUnder = await factRead(
    s,
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer which version the code at ${code} is, and this version says a legal body is created from the code of the factory's first version`,
    () =>
      publicClient.readContract({
        ...factory,
        functionName: "versionOfImplementation",
        args: [code],
      }),
  );
  if (filedUnder !== 1n)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} lists the code at ${code} as its first version and files that code under version ${filedUnder}, while this version says a legal body is created from the code of the factory's first version`,
    );

  // 5. Every legal body is created from one creation code, at an address the factory predicts.
  const notOneCreationCode = (how: string) =>
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not create every legal body from one creation code at the address it predicts (${how}), and this version says a legal body keeps one address for its whole life`;
  const [initCodeHash, predicted] = await factRead(
    s,
    notOneCreationCode("it does not answer proxyInitCodeHash() and predictLegalBody"),
    () =>
      Promise.all([
        publicClient.readContract({ ...factory, functionName: "proxyInitCodeHash" }),
        publicClient.readContract({
          ...factory,
          functionName: "predictLegalBody",
          args: [zeroHash],
        }),
      ]),
  );
  const createdAt = getContractAddress({
    opcode: "CREATE2",
    from: s.factory,
    salt: zeroHash,
    bytecodeHash: initCodeHash,
  });
  if (!isAddressEqual(predicted, createdAt))
    throw s.notServable(
      notOneCreationCode(
        "predictLegalBody does not answer the CREATE2 address of proxyInitCodeHash()",
      ),
    );

  // 6. The code is the logic of a proxy: a legal body can leave it by an upgrade.
  const firstCode = `every legal body of LEGAL_BODY_FACTORY_ADDRESS ${s.factory} is created from the code of its first version, at ${code}`;
  await assertProxyLogic(publicClient, s, code, firstCode);

  // 7. The code itself is locked, and answers the count of setup steps.
  await assertLockedCode(publicClient, s, code, firstCode);

  // 8. How long a scheduled amendment, upgrade or change of guardian can be carried out once its
  //    wait has passed.
  const window = await factRead(
    s,
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer how long a scheduled amendment, upgrade or change of guardian can be carried out once its wait has passed, and this version states ${STATED_EXECUTION_WINDOW} seconds`,
    () => publicClient.readContract({ ...factory, functionName: "EXECUTION_WINDOW" }),
  );
  if (window !== STATED_EXECUTION_WINDOW)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} leaves ${window} seconds to carry out a scheduled amendment, upgrade or change of guardian once its wait has passed, and this version states ${STATED_EXECUTION_WINDOW}`,
    );

  // 9. What the Guardian Wallet's signature names, for an upgrade and for its cancel.
  const otherSignature = (how: string) =>
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} ${how}, and this version says an upgrade's signature names the legal body, the version, the address of that version's code, a number that works once and a time limit, and a cancel's names the legal body, the version, that number and a time limit`;
  const [upgradeType, cancelType] = await factRead(
    s,
    otherSignature(
      "does not answer what the Guardian Wallet signs for an upgrade and for its cancel",
    ),
    () =>
      Promise.all([
        publicClient.readContract({ ...factory, functionName: "UPGRADE_TYPEHASH" }),
        publicClient.readContract({ ...factory, functionName: "UPGRADE_CANCEL_TYPEHASH" }),
      ]),
  );
  if (upgradeType.toLowerCase() !== keccak256(toHex(STATED_UPGRADE_TYPE)))
    throw s.notServable(
      otherSignature("takes the Guardian Wallet's signature for an upgrade in another form"),
    );
  if (cancelType.toLowerCase() !== keccak256(toHex(STATED_UPGRADE_CANCEL_TYPE)))
    throw s.notServable(
      otherSignature("takes the Guardian Wallet's signature to cancel an upgrade in another form"),
    );

  // 10. The bounds of the amendment delay the factory takes.
  await assertStatedDelayBounds(publicClient, s);

  // 11. The code lets the wallet that started a dissolution cancel it.
  await assertCancellableDissolution(publicClient, s, code, notCancellable(firstCode));

  // 12. The waits of a change of guardian and of a recovery.
  const [changeMinDelay, recoveryDelay] = await factRead(
    s,
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer how long a change of guardian waits, and this version states at least ${STATED_GUARDIAN_CHANGE_MIN_DELAY} seconds for a change and ${STATED_GUARDIAN_RECOVERY_DELAY} seconds for a recovery`,
    () =>
      Promise.all([
        publicClient.readContract({ ...factory, functionName: "GUARDIAN_CHANGE_MIN_DELAY" }),
        publicClient.readContract({ ...factory, functionName: "GUARDIAN_RECOVERY_DELAY" }),
      ]),
  );
  if (
    changeMinDelay !== STATED_GUARDIAN_CHANGE_MIN_DELAY ||
    recoveryDelay !== STATED_GUARDIAN_RECOVERY_DELAY
  )
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} makes a change of guardian wait at least ${changeMinDelay} seconds and a recovery ${recoveryDelay} seconds, and this version states ${STATED_GUARDIAN_CHANGE_MIN_DELAY} and ${STATED_GUARDIAN_RECOVERY_DELAY}`,
    );

  // 13. The rules by which the factory takes the Guardian Wallet's adoption, and its form.
  const maxStatementBytes = BigInt(MAX_ADOPTION_STATEMENT_BYTES);
  const [adoptionAge, versionAge, statementBytes, adoptionType] = await factRead(
    s,
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer the rules by which it takes the Guardian Wallet's adoption, and this version says a legal body is created only from that adoption, checked by the factory`,
    () =>
      Promise.all([
        publicClient.readContract({ ...factory, functionName: "MAX_ADOPTION_AGE" }),
        publicClient.readContract({ ...factory, functionName: "MIN_VERSION_AGE" }),
        publicClient.readContract({ ...factory, functionName: "MAX_STATEMENT_BYTES" }),
        publicClient.readContract({ ...factory, functionName: "ADOPTION_TYPEHASH" }),
      ]),
  );
  if (adoptionAge !== FACTORY_MAX_ADOPTION_AGE_SECONDS)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} creates a legal body from an adoption up to ${adoptionAge} seconds after it was signed, and this version states ${FACTORY_MAX_ADOPTION_AGE_SECONDS}`,
    );
  if (versionAge !== STATED_MIN_VERSION_AGE)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} creates a legal body on a version other than the first once that version has been published ${versionAge} seconds, and this version states ${STATED_MIN_VERSION_AGE}`,
    );
  if (statementBytes !== maxStatementBytes)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} takes words of adoption, of a change of guardian and of a recovery of up to ${statementBytes} bytes, and this version states ${maxStatementBytes}`,
    );
  if (adoptionType.toLowerCase() !== keccak256(toHex(FACTORY_ADOPTION_TYPE)))
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} takes the Guardian Wallet's adoption in another form, and this version says the adoption names its words, the agent, the agent's key, the Guardian Wallet, the amendment delay, the fingerprint of the operating agreement, the version the legal body starts on and the address of its code, and the time it was signed`,
    );

  // 14. What each other signature the factory takes names.
  const otherTypes = await factRead(
    s,
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer the form of the signatures it takes for an amendment and its cancel, a change of guardian and its cancel, a recovery, a recovery wallet and a re-link, and this version says what each names`,
    () =>
      Promise.all(
        STATED_SIGNATURES.map((stated) =>
          publicClient.readContract({ ...factory, functionName: stated.getter }),
        ),
      ),
  );
  for (const [i, stated] of STATED_SIGNATURES.entries())
    if (otherTypes[i]?.toLowerCase() !== keccak256(toHex(stated.type)))
      throw s.notServable(
        `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} takes ${stated.signature} in another form, and this version says it names ${stated.names}`,
      );

  // 15. How long after its creation a legal body can be taken back.
  const takeBackWindow = await factRead(
    s,
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer how long after its creation a legal body can be taken back, and this version states ${STATED_DISAVOWAL_WINDOW} seconds`,
    () => publicClient.readContract({ ...factory, functionName: "DISAVOWAL_WINDOW" }),
  );
  if (takeBackWindow !== STATED_DISAVOWAL_WINDOW)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} lets a legal body be taken back up to ${takeBackWindow} seconds after its creation, and this version states ${STATED_DISAVOWAL_WINDOW}`,
    );

  // 16. How long before its time limit a signed approval other than the adoption is accepted.
  const signatureWindow = await factRead(
    s,
    `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} does not answer how long before its time limit it accepts a signed approval other than the adoption, and this version states ${STATED_SIGNATURE_WINDOW} seconds`,
    () => publicClient.readContract({ ...factory, functionName: "MAX_SIGNATURE_WINDOW" }),
  );
  if (signatureWindow !== STATED_SIGNATURE_WINDOW)
    throw s.notServable(
      `LEGAL_BODY_FACTORY_ADDRESS ${s.factory} accepts a signed approval other than the adoption up to ${signatureWindow} seconds before its time limit, and this version states ${STATED_SIGNATURE_WINDOW}`,
    );

  // 17. A start version other than the first: reads 6, 7 and 11 on its code, which a legal body
  //     created now runs from its creation.
  if (s.start.version > 1n) {
    const startCode = s.start.implementation;
    const named = `a legal body of LEGAL_BODY_FACTORY_ADDRESS ${s.factory} created now runs the code of the start version, LEGAL_BODY_START_VERSION ${s.start.version}, at ${startCode}`;
    await assertProxyLogic(publicClient, s, startCode, named);
    await assertLockedCode(publicClient, s, startCode, named);
    await assertCancellableDissolution(publicClient, s, startCode, notCancellable(named));
  }
}

/** The refusal of read 11, for the legal-body code `named` names: what it is and where it is. */
const notCancellable = (named: string) =>
  `${named}, under which the wallet that started a dissolution cannot cancel it, and this version says the Guardian Wallet can`;

/**
 * Read 6 of {proveGuardianSignedChanges}: `proxiableUUID()` on `code` names the ERC-1967 slot, so
 * it is code a legal body can leave by an upgrade. A refusal starts with `named`, which says
 * which code it is.
 */
async function assertProxyLogic(
  publicClient: PublicClient,
  s: ContractFactsSubject,
  code: Address,
  named: string,
) {
  const notProxyLogic = `${named}, which does not answer proxiableUUID() with the ERC-1967 implementation slot, and this version says a legal body keeps one address while its code moves to a later version`;
  const slot = await factRead(s, notProxyLogic, () =>
    publicClient.readContract({ address: code, abi: legalBodyAbi, functionName: "proxiableUUID" }),
  );
  if (slot.toLowerCase() !== ERC1967_IMPLEMENTATION_SLOT) throw s.notServable(notProxyLogic);
}

/**
 * Read 7 of {proveGuardianSignedChanges}: `initializedVersion()` and `registrar()` on `code`: the
 * code itself is locked, set up by no one, and it answers the count of setup steps an upgrade is
 * checked against. Code whose constructor locks it answers the same count whatever its version
 * ({LOCKED_CODE_INITIALIZED_VERSION}). A refusal starts with `named`, which says which code it
 * is.
 */
async function assertLockedCode(
  publicClient: PublicClient,
  s: ContractFactsSubject,
  code: Address,
  named: string,
) {
  const logic = { address: code, abi: legalBodyAbi } as const;
  const notLocked = (answers: string) =>
    `${named}, which ${answers}, while locked legal-body code answers initializedVersion() with ${LOCKED_CODE_INITIALIZED_VERSION} and registrar() with the zero address, and this version says an upgrade is carried out only if the version's one-time setup step is counted under its number`;
  const [initialized, registrar] = await factRead(
    s,
    notLocked("does not answer initializedVersion() and registrar()"),
    () =>
      Promise.all([
        publicClient.readContract({ ...logic, functionName: "initializedVersion" }),
        publicClient.readContract({ ...logic, functionName: "registrar" }),
      ]),
  );
  if (initialized !== LOCKED_CODE_INITIALIZED_VERSION || !isAddressEqual(registrar, zeroAddress))
    throw s.notServable(
      notLocked(
        `answers initializedVersion() with ${initialized} and registrar() with ${registrar}`,
      ),
    );
}

/**
 * `guardian_signed_upgrades_cancellable_dissolution`, on this build: refused, whatever the factory
 * answers, with no read. These are the facts of the legal body contract before the change of
 * guardian wallet, the recovery wallet and the adoption on chain, and this build serves the
 * factory of the later contract. The text that names them says the factory is the body's
 * "manager" and that a lost Guardian Wallet can never be replaced: both are false on the later
 * contract, and the facts name cannot say so.
 */
async function refuseEarlierContract(
  _publicClient: PublicClient,
  s: ContractFactsSubject,
): Promise<void> {
  throw s.notServable(
    "this agreement was written for the legal body contract before the change of guardian wallet, the recovery wallet and the adoption on chain, and this server serves the factory of the later contract",
  );
}

/** The proof of each named set of facts. */
const CONTRACT_FACTS_PROOFS: Readonly<
  Record<LegalBodyContractFacts, (c: PublicClient, s: ContractFactsSubject) => Promise<void>>
> = {
  fixed_copy_cancellable_dissolution: proveFixedCopies,
  guardian_signed_upgrades_cancellable_dissolution: refuseEarlierContract,
  guardian_signed_changes_adoption_on_chain: proveGuardianSignedChanges,
};

/**
 * Proves on chain what a pair's agreement says of the legal body's contract; else throws.
 * Each fact is read from the contracts' own answers. So the proof tells a factory of another kind
 * from this one, and it does not test a contract written to answer falsely: which contract stands
 * at LEGAL_BODY_FACTORY_ADDRESS is the operator's to know.
 *
 * Run at start, after the factory's wiring and the start version's check, whose answer it takes
 * (`p.start`), for a pair whose agreement states such facts. Each refusal names the version, the
 * factory and the fact that does not hold. A read the contract refused, at any of the reads (no
 * code at the address, or no such function), is a refusal with that read's message. Only a read
 * the node could not answer is a fault: `unreadable`, a verification outage.
 *
 * Each named set of facts has its own proof, and a name with none does not compile. The facts of
 * fixed copies ({proveFixedCopies}) and those of the later upgradeable contract
 * ({proveGuardianSignedChanges}) exclude each other: a factory whose legal bodies are fixed
 * copies fails the proof written for upgradeable ones, and the reverse. The facts of the earlier
 * upgradeable contract are refused on this build with no read ({refuseEarlierContract}).
 */
export async function assertLegalBodyContractFacts(
  publicClient: PublicClient,
  p: {
    factory: Address;
    facts: LegalBodyContractFacts;
    agreementVersion: string;
    /** The start version and its code, as {assertStartVersionOffered} returned them. */
    start: { version: bigint; implementation: Address };
  },
): Promise<void> {
  const prove = CONTRACT_FACTS_PROOFS[p.facts];
  if (prove === undefined)
    throw new Error(`boot: no proof is written for the contract facts ${String(p.facts)}`);
  await prove(publicClient, {
    factory: p.factory,
    start: p.start,
    what: `the legal-body contract facts of agreement ${p.agreementVersion} (factory ${p.factory})`,
    notServable: (fact, cause) =>
      new Error(
        `boot: LEGAL_BODY_AGREEMENT_VERSION ${p.agreementVersion} cannot be served: ${fact}`,
        cause === undefined ? undefined : { cause },
      ),
  });
}

/**
 * Legacy mode (no controller) with a factory configured: the signing key must still BE the
 * factory's owner. Catches the flipped-factory-forgot-CONTROLLER_ADDRESS case, and the window
 * where ownership was transferred to a controller that this deployment does not know about.
 */
export async function assertLegacyFactoryOwner(
  publicClient: PublicClient,
  p: { factory: Address; signer: Address },
): Promise<void> {
  let owner: Address;
  try {
    owner = (await publicClient.readContract({
      address: p.factory,
      abi: legalManagerFactoryAbi,
      functionName: "owner",
    })) as Address;
  } catch (err) {
    throw unreadable(`the factory owner (FACTORY_ADDRESS ${p.factory})`, err);
  }
  if (!isAddressEqual(owner, p.signer))
    throw new Error(
      `boot: FACTORY_ADDRESS ${p.factory} owner is ${owner}, not the signing key ${p.signer} — factory owner is not the signing key; is CONTROLLER_ADDRESS missing? (if this factory was handed to a NoviController, set CONTROLLER_ADDRESS to it; if the handover is still pending, complete or cancel it before starting)`,
    );
}
