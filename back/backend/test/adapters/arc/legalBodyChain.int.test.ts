import { readFileSync } from "node:fs";
import { resolve } from "node:path";
/**
 * THE LEGAL-BODY CREATE AGAINST REAL CONTRACTS, on a local anvil.
 *
 * The real NoviController checks the executor's grant and the selector's pin and forwards the call
 * to the real LegalBodyFactory, which reads the identity's owner from the registry, checks the
 * owner's signature and deploys the body. Every other test of this path fakes the node or the
 * controller; this one fakes neither.
 *
 * Owners are a key, a plain contract wallet (`MockERC1271Wallet`), and a policy wallet
 * (`MockPolicyWallet`) whose signature check can approve a digest for an empty signature, check a
 * wrapped digest, or spend a set amount of gas.
 *
 * One chain and one stack for the whole file, deployed once in `beforeAll`. Every case registers
 * its own identity and signs its own link, so the cases share nothing but the contracts. A case
 * that changes a controller grant or switches automine off puts it back before it ends.
 */
import {
  http,
  type Abi,
  type Address,
  type Hex,
  type Log,
  type PrivateKeyAccount,
  type PublicClient,
  type TestClient,
  type WalletClient,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  hexToBigInt,
  isAddressEqual,
  keccak256,
  numberToHex,
  parseAbi,
  parseEventLogs,
  parseSignature,
  serializeCompactSignature,
  signatureToCompactSignature,
  stringToHex,
  toFunctionSelector,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  iIdentityRegistryAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
  mockIdentityRegistryAbi,
} from "../../../src/abis/generated";
import { ArcAdapter } from "../../../src/adapters/arc/arcAdapter";
import {
  assertLegalBodyContractFacts,
  assertLegalBodyFactoryWiring,
  assertStartVersionOffered,
} from "../../../src/adapters/arc/bootVerify";
import {
  CREATE_GAS_CEILING,
  CREATE_GAS_HEADROOM_PERCENT,
  CREATE_MAX_FEE_WEI,
  type CreateAdoption,
  LegalBodyChain,
  LegalBodyChainFaultError,
  LegalBodyCodeMismatchError,
  type LegalBodyCreated,
  LegalBodyGasTooHighError,
  type SubmitCreateResult,
} from "../../../src/adapters/arc/legalBodyChain";
import {
  ERC1967_IMPLEMENTATION_SLOT,
  STANDARD_PROXY_RUNTIMES,
  implementationInSlot,
  isStandardProxyRuntime,
  withoutMetadataTrailer,
} from "../../../src/adapters/arc/legalBodyProxyCode";
import { ContractRevertError } from "../../../src/adapters/arc/relay";
import { withSenderLock } from "../../../src/adapters/arc/senderLock";
import { anvilChain } from "../../../src/chains";
import { type LinkCheck, checkLink } from "../../../src/legalBody/checkLink";
import {
  type FactoryAdoptionMessage,
  MAX_ADOPTION_STATEMENT_BYTES,
  factoryAdoptionDigest,
  factoryAdoptionTypedDataWire,
} from "../../../src/legalBody/factoryAdoption";
import {
  type LegalBodyLink,
  buildLinkTypedData,
  linkDeadline,
  linkFromWire,
  linkTypedDataWire,
  offChainLinkDigest,
} from "../../../src/legalBody/link";
import { legalTextsOf } from "../../../src/legalBody/texts/sets";
import { publicBodyCodeReader } from "../../../src/monitor/bodyCode";
import { type AnvilHandle, startAnvil } from "../../helpers/anvil";
import {
  LEGAL_BODY_FACTORY_SELECTORS,
  type LegalBodyStack,
  deployContract,
  deployLegalBodyStack,
  grantSelector,
  revokeSelector,
} from "../../helpers/legalBodyStack";

/** This file's own port: 8545–8552 belong to the other anvil-based files. */
const PORT = 8553;

/** anvil's published test keys (accounts #0 to #5): never real wallets. */
const KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
] as const;
/** Signs and pays for every create: the backend's platform key. */
const executor = privateKeyToAccount(KEYS[0]);
/** The controller's role administrator. */
const admin = privateKeyToAccount(KEYS[1]);
/** The identity owner's key, and the signer of both contract wallets. */
const owner = privateKeyToAccount(KEYS[2]);
/** The tenant: every link names it as the body's guardian. */
const guardianAccount = privateKeyToAccount(KEYS[3]);
const guardian = guardianAccount.address;
/** A key that owns nothing here. */
const stranger = privateKeyToAccount(KEYS[4]);
/** Deploys the contracts, so the executor's nonce moves only for creates. */
const deployer = privateKeyToAccount(KEYS[5]);

/** The ArcAdapter's entity-factory address, a placeholder: the legal-body path never calls it. */
const UNUSED_ENTITY_FACTORY = "0x00000000000000000000000000000000000000f1" as Address;
const AGREEMENT_HASH = `0x${"ab".repeat(32)}` as Hex;
/** 48 hours: the factory's shortest amendment delay. */
const DELAY = 172_800n;
const expected = {
  guardian,
  operatingAgreementHash: AGREEMENT_HASH,
  amendmentDelay: DELAY,
};

/** `MockPolicyWallet.WRAP_TYPEHASH`, computed here from its type string. */
const WRAP_TYPEHASH = keccak256(stringToHex("Wrap(address account,bytes32 digest)"));
/** The gas `MockPolicyWallet` spends in its check: the ceiling itself, so the create's estimate is
 *  above the highest one the ceiling allows (the ceiling less its headroom) whatever the rest of
 *  the create costs. */
const BURN_GAS = CREATE_GAS_CEILING;
/** ERC-1271's answer for a valid signature. */
const ERC1271_MAGIC = "0x1626ba7e";

const contractWalletAbi = parseAbi([
  "function execute(address target, bytes data) returns (bytes)",
  "function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)",
]);
const policyWalletAbi = parseAbi([
  "function approve(bytes32 digest)",
  "function setBurn(uint256 gas_)",
  "function setWrap(bool on)",
]);
/** `MockERC1271Wallet`'s switch: when on, its check refuses every signature. */
const refusingWalletAbi = parseAbi(["function setRefuseAll(bool v)"]);

let anvil: AnvilHandle | undefined;
let pub: PublicClient;
let stack: LegalBodyStack;
let arc: ArcAdapter;
let lb: LegalBodyChain;

function walletOf(account: PrivateKeyAccount): WalletClient {
  if (!anvil) throw new Error("anvil is not running");
  return createWalletClient({ account, chain: anvilChain, transport: http(anvil.rpcUrl) });
}

beforeAll(async () => {
  anvil = await startAnvil(PORT);
  pub = createPublicClient({ chain: anvilChain, transport: http(anvil.rpcUrl) });
  stack = await deployLegalBodyStack({
    deployer: walletOf(deployer),
    admin: walletOf(admin),
    pub,
    executor: executor.address,
  });
  arc = new ArcAdapter({
    publicClient: pub,
    managerWallet: walletOf(executor),
    sendClient: pub,
    chainId: anvilChain.id,
    factory: UNUSED_ENTITY_FACTORY,
    identityRegistry: stack.registry,
    controller: stack.controller,
  });
  lb = new LegalBodyChain({
    publicClient: pub,
    arc,
    chainId: anvilChain.id,
    factory: stack.factory,
    identityRegistry: stack.registry,
    // The stack deploys a factory that lists versions, proved so at start in production.
    factoryListsVersions: true,
    // The version offered to new legal bodies, as the setting gives it by default.
    startVersion: 1n,
  });
}, 60_000);

afterAll(() => anvil?.stop());

const linkContext = () => ({ chainId: anvilChain.id, factory: stack.factory });

/** Wait for a transaction and refuse a revert, so a failed setup step cannot pass for a refusal. */
async function mined(hash: Hex) {
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`setup transaction ${hash} reverted`);
  return receipt;
}

/** The identity id the registry minted in this receipt. */
function mintedId(logs: Log[]): bigint {
  const minted = parseEventLogs({ abi: mockIdentityRegistryAbi, eventName: "Transfer", logs }).find(
    (l) => isAddressEqual(l.address, stack.registry),
  );
  if (!minted) throw new Error("the registry minted no identity");
  return minted.args.tokenId;
}

/** Register an identity owned by the key `account`. */
async function registerByKey(account: PrivateKeyAccount): Promise<bigint> {
  const hash = await walletOf(account).writeContract({
    address: stack.registry,
    abi: iIdentityRegistryAbi,
    functionName: "register",
    args: ["ipfs://legal-body-int"],
    account,
    chain: anvilChain,
  });
  return mintedId((await mined(hash)).logs);
}

/** Register an identity owned by the contract wallet `wallet`, through its signer's passthrough. */
async function registerByWallet(wallet: Address): Promise<bigint> {
  const hash = await walletOf(owner).writeContract({
    address: wallet,
    abi: contractWalletAbi,
    functionName: "execute",
    args: [
      stack.registry,
      encodeFunctionData({
        abi: iIdentityRegistryAbi,
        functionName: "register",
        args: ["ipfs://legal-body-int"],
      }),
    ],
    account: owner,
    chain: anvilChain,
  });
  const agentId = mintedId((await mined(hash)).logs);
  expect(await lb.identityOwner(agentId)).toBe(wallet);
  return agentId;
}

/** A `MockPolicyWallet` whose signer is `owner`, with the behaviours `setup` switches on. */
async function policyWallet(setup: { wrap?: boolean; burnGas?: bigint } = {}): Promise<Address> {
  const wallet = await deployContract(walletOf(deployer), pub, "MockPolicyWallet", [owner.address]);
  if (setup.wrap) await asPolicySigner(wallet, "setWrap", [true]);
  if (setup.burnGas !== undefined) await asPolicySigner(wallet, "setBurn", [setup.burnGas]);
  return wallet;
}

async function asPolicySigner(
  wallet: Address,
  ...[functionName, args]:
    | ["setWrap", readonly [boolean]]
    | ["setBurn", readonly [bigint]]
    | ["approve", readonly [Hex]]
): Promise<void> {
  const hash = await walletOf(owner).writeContract({
    address: wallet,
    abi: policyWalletAbi,
    functionName,
    // biome-ignore lint/suspicious/noExplicitAny: three functions, three argument shapes
    args: args as any,
    account: owner,
    chain: anvilChain,
  });
  await mined(hash);
}

/** A link for `agentId` with a deadline served from the CHAIN's clock, not this machine's. */
async function newLink(agentId: bigint): Promise<LegalBodyLink> {
  const { timestamp } = await lb.head();
  return {
    agentId,
    guardian,
    amendmentDelay: DELAY,
    operatingAgreementHash: AGREEMENT_HASH,
    deadline: linkDeadline(timestamp),
  };
}

const signLink = (account: PrivateKeyAccount, link: LegalBodyLink) =>
  account.signTypedData(buildLinkTypedData({ ...linkContext(), link }));

/** The guardian's words of adoption in these tests. */
const STATEMENT = "Words of adoption, written for a test.";

/** The implementation of the factory's version `version`, as the factory lists it. */
async function implementationOf(version: bigint): Promise<Address> {
  const info = await pub.readContract({
    address: stack.factory,
    abi: legalBodyFactoryAbi,
    functionName: "versionInfo",
    args: [version],
  });
  return info.implementation;
}

/** The adoption's message in the factory's form, for `link` and the adoption's own values. */
async function adoptionMessage(
  link: LegalBodyLink,
  a: { agentKey: Address; version: bigint; issuedAt: bigint; statement?: string },
): Promise<FactoryAdoptionMessage> {
  return {
    statement: a.statement ?? STATEMENT,
    agentId: link.agentId,
    agentKey: a.agentKey,
    guardian: link.guardian,
    amendmentDelay: link.amendmentDelay,
    operatingAgreementHash: link.operatingAgreementHash,
    version: a.version,
    implementation: await implementationOf(a.version),
    issuedAt: a.issuedAt,
  };
}

/**
 * The guardian's adoption for `link`, as the create carries it beside the link: by default the
 * test's words, for the agent's wallet as the registry names it, on version 1, issued at the head's
 * time, and signed by the guardian's key from the wire form a wallet is served, as it arrives.
 */
async function adopt(
  link: LegalBodyLink,
  over: {
    agentKey?: Address;
    version?: bigint;
    issuedAt?: bigint;
    signer?: PrivateKeyAccount;
    statement?: string;
  } = {},
): Promise<CreateAdoption> {
  const message = await adoptionMessage(link, {
    agentKey: over.agentKey ?? (await lb.agentWallet(link.agentId)),
    version: over.version ?? 1n,
    issuedAt: over.issuedAt ?? (await lb.head()).timestamp,
    statement: over.statement,
  });
  const wire = JSON.parse(
    JSON.stringify(factoryAdoptionTypedDataWire(anvilChain.id, stack.factory, message)),
  );
  return {
    statement: message.statement,
    agentKey: message.agentKey,
    version: message.version,
    issuedAt: message.issuedAt,
    signature: await (over.signer ?? guardianAccount).signTypedData(wire),
  };
}

type Accepted = Extract<LinkCheck, { ok: true }>;

function accepted(check: LinkCheck): Accepted {
  if (!check.ok) throw new Error(`expected the link to be accepted, got ${check.code}`);
  return check;
}

/** What a refusal carries once the link's identity, digest and body address are known. */
async function knownFacts(link: LegalBodyLink, identityOwner: Address) {
  const linkDigest = await lb.linkDigest(link);
  return { identityOwner, linkDigest, bodyAddress: await lb.predictLegalBody(linkDigest) };
}

/** The executor's mined and pending transaction counts. */
async function executorCounts() {
  return {
    mined: await lb.executorNonce(),
    pending: await pub.getTransactionCount({ address: executor.address, blockTag: "pending" }),
  };
}

/**
 * Create the body for an accepted link and its adoption the way a caller does: `submitCreate` with
 * a `record` that keeps what it is handed, then `confirmCreate`. Checks that what was recorded is
 * what was sent, and that the chain names the body at the address the check predicted.
 */
async function createAccepted(
  link: LegalBodyLink,
  check: Accepted,
  adoption: CreateAdoption,
): Promise<{ txHash: Hex; created: LegalBodyCreated }> {
  const recorded: { txHash: Hex; rawTx: Hex; nonce: number }[] = [];
  const sent = await lb.submitCreate({
    link,
    signature: check.signature,
    adoption,
    record: (signed) => {
      recorded.push(signed);
      return true;
    },
  });
  if (sent.status !== "sent") throw new Error(`expected the create to be sent, got ${sent.status}`);
  expect(recorded).toEqual([{ txHash: sent.txHash, rawTx: sent.rawTx, nonce: sent.nonce }]);

  const created = await lb.confirmCreate(sent.txHash, { bodyAddress: check.bodyAddress });
  expect(created).toMatchObject({
    legalBody: check.bodyAddress,
    agentId: link.agentId,
    identityOwner: check.identityOwner,
    guardian,
    linkDigest: check.linkDigest,
    txHash: sent.txHash,
  });
  await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("created");
  return { txHash: sent.txHash, created };
}

/** The same signature with its last byte replaced by the raw recovery bit (0 or 1). */
function withRecoveryBit(signature: Hex): Hex {
  const { yParity } = parseSignature(signature);
  return `${signature.slice(0, 130)}0${yParity}` as Hex;
}

/** The same signature in its 64-byte EIP-2098 compact form. */
function compact(signature: Hex): Hex {
  return serializeCompactSignature(signatureToCompactSignature(parseSignature(signature)));
}

/** The secp256k1 group order, written out here. */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** The same signature with `s` replaced by its high twin `n - s` and the recovery bit flipped. */
function highS(signature: Hex): Hex {
  const { r, s, yParity } = parseSignature(signature);
  const twin = numberToHex(SECP256K1_N - hexToBigInt(s), { size: 32 });
  return `${r}${twin.slice(2)}${yParity === 0 ? "1c" : "1b"}` as Hex;
}

describe("the create, relayed through the real controller to the real factory", () => {
  test("the boot-time wiring check passes: the controller owns the factory, which reads this registry and signs for this chain, both factory selectors are pinned to it and granted to the executor, and it lists one version with both release selectors and the take-back selector pinned and granted to no one", async () => {
    await expect(
      assertLegalBodyFactoryWiring(pub, {
        factory: stack.factory,
        controller: stack.controller,
        identityRegistry: stack.registry,
        executor: executor.address,
        chainId: anvilChain.id,
      }),
    ).resolves.toEqual({ versionCount: 1n });
  });

  test("the start version check offers version 1 on the real factory: listed, not withdrawn, and the code at its implementation is the code the factory recorded for it", async () => {
    await expect(
      assertStartVersionOffered(pub, { factory: stack.factory, startVersion: 1n }),
    ).resolves.toEqual({ version: 1n, implementation: stack.implementation });
  });

  test("an agreement that says each legal body is a fixed copy of its code is refused at start: this factory's legal bodies are proxies", async () => {
    await expect(
      assertLegalBodyContractFacts(pub, {
        factory: stack.factory,
        facts: "fixed_copy_cancellable_dissolution",
        agreementVersion: "an-agreement-for-fixed-copies",
        start: { version: 1n, implementation: stack.implementation },
      }),
    ).rejects.toThrow(/does not create each legal body as a fixed copy/);
  });

  test("an agreement written for the legal body contract before the change of guardian wallet, the recovery wallet and the adoption on chain is refused at start on this factory", async () => {
    await expect(
      assertLegalBodyContractFacts(pub, {
        factory: stack.factory,
        facts: "guardian_signed_upgrades_cancellable_dissolution",
        agreementVersion: "an-agreement-for-upgradeable-bodies",
        start: { version: 1n, implementation: stack.implementation },
      }),
    ).rejects.toThrow(
      new Error(
        "boot: LEGAL_BODY_AGREEMENT_VERSION an-agreement-for-upgradeable-bodies cannot be served: this agreement was written for the legal body contract before the change of guardian wallet, the recovery wallet and the adoption on chain, and this server serves the factory of the later contract",
      ),
    );
  });

  test("an agreement written for legal bodies with a changeable guardian and an adoption on chain is proved at start against the real factory: its versions and code, every wait and limit, the adoption's form and the form of every other signature it takes, each type hash equal to the hash of the type string this build states", async () => {
    // The Charter served with this factory states these facts.
    expect(legalTextsOf("2026-12-draft-8").contractFacts).toBe(
      "guardian_signed_changes_adoption_on_chain",
    );
    for (const agreementVersion of ["an-agreement-for-the-later-contract", "2026-12-draft-8"])
      await expect(
        assertLegalBodyContractFacts(pub, {
          factory: stack.factory,
          facts: "guardian_signed_changes_adoption_on_chain",
          agreementVersion,
          start: { version: 1n, implementation: stack.implementation },
        }),
        agreementVersion,
      ).resolves.toBeUndefined();
  });

  test("the off-chain digest, the digest a wallet signs from the wire form, and the digest of the link parsed back from the wire all equal the factory's linkDigest", async () => {
    const link = await newLink(await registerByKey(owner));
    const factoryDigest = await lb.linkDigest(link);

    expect(offChainLinkDigest({ ...linkContext(), link })).toBe(factoryDigest);

    const wire = JSON.parse(JSON.stringify(linkTypedDataWire({ ...linkContext(), link })));
    expect(hashTypedData(wire)).toBe(factoryDigest);

    const parsed = linkFromWire(wire.message);
    expect(parsed).toEqual(link);
    expect(offChainLinkDigest({ ...linkContext(), link: parsed })).toBe(factoryDigest);
    await expect(lb.linkDigest(parsed)).resolves.toBe(factoryDigest);
  });

  test("the adoption's digest computed here, and the digest a wallet signs from the wire form, equal the factory's adoptionDigest for the same values, whatever the link's deadline", async () => {
    const link = await newLink(await registerByKey(owner));
    const values = { agentKey: owner.address, version: 1n, issuedAt: (await lb.head()).timestamp };
    const message = await adoptionMessage(link, values);
    expect(message.implementation).toBe(stack.implementation);
    const asked = {
      ...values,
      statement: message.statement,
      implementation: message.implementation,
    };
    const factoryDigest = await lb.adoptionDigest(link, asked);

    expect(factoryAdoptionDigest(anvilChain.id, stack.factory, message)).toBe(factoryDigest);
    const wire = JSON.parse(
      JSON.stringify(factoryAdoptionTypedDataWire(anvilChain.id, stack.factory, message)),
    );
    expect(hashTypedData(wire)).toBe(factoryDigest);
    // The deadline is the link's alone: the adoption does not sign it.
    await expect(
      lb.adoptionDigest({ ...link, deadline: link.deadline + 60n }, asked),
    ).resolves.toBe(factoryDigest);
  });

  test("the create carries the guardian's adoption: the factory emits LegalBodyCreated with the link it took, then LegalBodyAdopted with the adoption's digest, words, key, version and signature", async () => {
    const agentId = await registerByKey(owner);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const signature = await signLink(owner, link);
    const check = accepted(await checkLink(lb, { adoption, link, signature, expected }));
    const { txHash, created } = await createAccepted(link, check, adoption);

    const receipt = await pub.getTransactionReceipt({ hash: txHash });
    const events = parseEventLogs({
      abi: legalBodyFactoryAbi,
      logs: receipt.logs.filter((l) => isAddressEqual(l.address, stack.factory)),
    });
    expect(events.map((e) => e.eventName)).toEqual(["LegalBodyCreated", "LegalBodyAdopted"]);
    expect(events[0]?.args).toMatchObject({
      agentId,
      legalBody: created.legalBody,
      identityOwner: owner.address,
      guardian,
      linkDigest: check.linkDigest,
      amendmentDelay: DELAY,
      operatingAgreementHash: AGREEMENT_HASH,
      deadline: link.deadline,
      linkSignature: check.signature,
    });
    const message = await adoptionMessage(link, adoption);
    expect(events[1]?.args).toStrictEqual({
      legalBody: created.legalBody,
      guardian,
      agentKey: owner.address,
      adoptionDigest: factoryAdoptionDigest(anvilChain.id, stack.factory, message),
      statement: STATEMENT,
      version: 1n,
      implementation: stack.implementation,
      issuedAt: adoption.issuedAt,
      signature: adoption.signature,
    });
  });

  test("the factory's refusals of the adoption are refusals of the link, each with its code: signed by another key, issued ahead of the block, naming the guardian as the agent's key, and used a second time", async () => {
    /** The code checkLink answers for `link` and `adoption`, and the name the factory reverts with. */
    async function refusal(link: LegalBodyLink, adoption: CreateAdoption) {
      const signature = await signLink(owner, link);
      const check = await checkLink(lb, { adoption, link, signature, expected });
      expect(check).toEqual({
        ok: false,
        code: (check as { code: string }).code,
        ...(await knownFacts(link, owner.address)),
      });
      const reverted = await lb.estimateCreate(link, signature, adoption).catch((e: unknown) => e);
      expect(reverted).toBeInstanceOf(ContractRevertError);
      return [(check as { code: string }).code, (reverted as ContractRevertError).errorName];
    }

    const byStranger = await newLink(await registerByKey(owner));
    expect(await refusal(byStranger, await adopt(byStranger, { signer: stranger }))).toEqual([
      "adoption_not_accepted",
      "BadAdoptionSignature",
    ]);

    const early = await newLink(await registerByKey(owner));
    const ahead = (await lb.head()).timestamp + 3_600n;
    expect(await refusal(early, await adopt(early, { issuedAt: ahead }))).toEqual([
      "adoption_expired",
      "BadAdoptionTime",
    ]);

    const guardianAsKey = await newLink(await registerByKey(owner));
    expect(
      await refusal(guardianAsKey, await adopt(guardianAsKey, { agentKey: guardian })),
    ).toEqual(["agent_wallet_required", "BadAgentKey"]);

    // Two links for one agent that differ only by their deadline share the adoption's digest.
    const first = await newLink(await registerByKey(owner));
    const adoption = await adopt(first);
    const check = accepted(
      await checkLink(lb, {
        adoption,
        link: first,
        signature: await signLink(owner, first),
        expected,
      }),
    );
    await createAccepted(first, check, adoption);
    const second = { ...first, deadline: first.deadline + 60n };
    expect(await refusal(second, adoption)).toEqual([
      "adoption_already_used",
      "AdoptionAlreadyUsed",
    ]);
  });

  test("a create through the controller on version 1, with a key's signature of the link and a key's of an adoption in the longest words the factory takes, is estimated low enough that the ceiling leaves about 190,000 gas to each of two contract signature checks", async () => {
    const link = await newLink(await registerByKey(owner));
    const longest = "a".repeat(MAX_ADOPTION_STATEMENT_BYTES);
    const adoption = await adopt(link, { statement: longest });
    const signature = await signLink(owner, link);

    const simulate = vi.spyOn(arc, "estimateRelayedCall");
    let estimate: bigint;
    try {
      const limit = await lb.estimateCreate(link, signature, adoption);
      estimate = await (simulate.mock.results[0]?.value as Promise<bigint>);
      expect(limit).toBe(estimate + (estimate * CREATE_GAS_HEADROOM_PERCENT) / 100n);
    } finally {
      simulate.mockRestore();
    }
    // The highest estimate the ceiling admits, less this one: the room two contract signers share.
    const admitted = (CREATE_GAS_CEILING * 100n) / (100n + CREATE_GAS_HEADROOM_PERCENT);
    expect(admitted - estimate).toBeGreaterThanOrEqual(380_000n);
  });

  test("a key owner: the link is accepted, the create is recorded then sent, the controller relays it, and the agent is linked once the owner writes the pointer", async () => {
    const agentId = await registerByKey(owner);
    // The owner signs the wire form as it arrives, and the link is read back from it.
    const wire = JSON.parse(
      JSON.stringify(linkTypedDataWire({ ...linkContext(), link: await newLink(agentId) })),
    );
    const signature = await owner.signTypedData(wire);
    const link = linkFromWire(wire.message);
    const adoption = await adopt(link);

    const check = accepted(await checkLink(lb, { adoption, link, signature, expected }));
    expect(check).toMatchObject({
      ...(await knownFacts(link, owner.address)),
      signature,
    });
    expect(check.gasLimit).toBeLessThanOrEqual(CREATE_GAS_CEILING);
    await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("absent");

    const before = await executorCounts();
    const order: string[] = [];
    const realSend = arc.sendRawRelayedCall.bind(arc);
    const sendSpy = vi.spyOn(arc, "sendRawRelayedCall").mockImplementation(async (rawTx) => {
      order.push("send");
      return realSend(rawTx);
    });
    let sent: Awaited<ReturnType<LegalBodyChain["submitCreate"]>>;
    try {
      sent = await lb.submitCreate({
        link,
        signature: check.signature,
        adoption,
        record: () => {
          order.push("record");
          return true;
        },
      });
    } finally {
      sendSpy.mockRestore();
    }
    expect(order).toEqual(["record", "send"]);
    if (sent.status !== "sent")
      throw new Error(`expected the create to be sent, got ${sent.status}`);
    expect(sent.nonce).toBe(before.pending);

    const created = await lb.confirmCreate(sent.txHash, { bodyAddress: check.bodyAddress });
    expect(created).toMatchObject({
      legalBody: check.bodyAddress,
      agentId,
      identityOwner: owner.address,
      guardian,
      linkDigest: check.linkDigest,
      txHash: sent.txHash,
    });

    const receipt = await pub.getTransactionReceipt({ hash: sent.txHash });
    expect(isAddressEqual(receipt.from, executor.address)).toBe(true);
    expect(receipt.to && isAddressEqual(receipt.to, stack.controller)).toBe(true);
    expect(receipt.gasUsed).toBeLessThan(check.gasLimit);
    const tx = await pub.getTransaction({ hash: sent.txHash });
    expect(tx.gas).toBeLessThanOrEqual(CREATE_GAS_CEILING);
    expect(receipt.gasUsed).toBeLessThan(tx.gas);
    await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("created");

    // The body's registrar is the factory, read from the body itself.
    await expect(
      pub.readContract({
        address: created.legalBody,
        abi: legalBodyAbi,
        functionName: "registrar",
      }),
    ).resolves.toBe(stack.factory);
    await expect(
      pub.readContract({
        address: created.legalBody,
        abi: legalBodyAbi,
        functionName: "guardian",
      }),
    ).resolves.toBe(guardian);

    // Not linked until the OWNER writes the pointer in its own identity's metadata.
    await expect(lb.linkedLegalBody(agentId)).resolves.toBeUndefined();
    const pointer = await lb.encodePointer(created.legalBody);
    await mined(
      await walletOf(owner).writeContract({
        address: stack.registry,
        abi: iIdentityRegistryAbi,
        functionName: "setMetadata",
        args: [agentId, "legalBody", pointer],
        account: owner,
        chain: anvilChain,
      }),
    );
    await expect(lb.linkedLegalBody(agentId)).resolves.toBe(created.legalBody);
  });

  test("a contract owner is accepted through its own ERC-1271 check", async () => {
    const wallet = await deployContract(walletOf(deployer), pub, "MockERC1271Wallet", [
      owner.address,
    ]);
    const agentId = await registerByWallet(wallet);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const signature = await signLink(owner, link);
    const facts = await knownFacts(link, wallet);

    // The signature is the wallet signer's, not a key for the wallet's address: only the wallet's
    // own check can vouch for it.
    await expect(
      pub.readContract({
        address: wallet,
        abi: contractWalletAbi,
        functionName: "isValidSignature",
        args: [facts.linkDigest, signature],
      }),
    ).resolves.toBe(ERC1271_MAGIC);

    const check = accepted(await checkLink(lb, { adoption, link, signature, expected }));
    expect(check).toMatchObject({ ...facts, signature });
    const { created } = await createAccepted(link, check, adoption);
    expect(created.identityOwner).toBe(wallet);
  });

  test("a contract owner that checks a wrapped digest: a signature over the wrapped hash is accepted, and one over the plain digest is bad_signature", async () => {
    const wallet = await policyWallet({ wrap: true });
    const agentId = await registerByWallet(wallet);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const facts = await knownFacts(link, wallet);
    const wrapped = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "bytes32" }],
        [WRAP_TYPEHASH, wallet, facts.linkDigest],
      ),
    );

    await expect(
      checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    ).resolves.toEqual({ ok: false, code: "bad_signature", ...facts });

    const wrappedSignature = await owner.sign({ hash: wrapped });
    const check = accepted(
      await checkLink(lb, { adoption, link, signature: wrappedSignature, expected }),
    );
    expect(check).toMatchObject({ ...facts, signature: wrappedSignature });
    await createAccepted(link, check, adoption);
  });

  test("a contract owner that refuses a stranger's signature: bad_signature, decided by the simulation of the relayed create", async () => {
    const wallet = await deployContract(walletOf(deployer), pub, "MockERC1271Wallet", [
      owner.address,
    ]);
    const agentId = await registerByWallet(wallet);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const signature = await signLink(stranger, link);

    const simulate = vi.spyOn(arc, "estimateRelayedCall");
    let result: LinkCheck;
    let simulations: number;
    try {
      result = await checkLink(lb, { adoption, link, signature, expected });
      simulations = simulate.mock.calls.length;
    } finally {
      simulate.mockRestore();
    }
    expect(result).toEqual({
      ok: false,
      code: "bad_signature",
      ...(await knownFacts(link, wallet)),
    });
    expect(simulations).toBe(1);

    // The verdict is the contract's: the relayed create itself reverts with the factory's error.
    const refusal = await lb.estimateCreate(link, signature, adoption).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ContractRevertError);
    expect((refusal as ContractRevertError).errorName).toBe("BadSignature");
  });

  test("four encodings of the key owner's signature (v 27/28, v 0/1, EIP-2098, high s) come back as the same canonical signature, and one create is made with it", async () => {
    const agentId = await registerByKey(owner);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const canonical = await signLink(owner, link);
    const encodings = [canonical, withRecoveryBit(canonical), compact(canonical), highS(canonical)];
    expect(new Set(encodings).size).toBe(4);

    // The factory itself accepts only the canonical form.
    for (const other of encodings.slice(1)) {
      const refusal = await lb.estimateCreate(link, other, adoption).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ContractRevertError);
      expect((refusal as ContractRevertError).errorName).toBe("BadSignature");
    }

    const checks: Accepted[] = [];
    for (const signature of encodings)
      checks.push(accepted(await checkLink(lb, { adoption, link, signature, expected })));
    expect(checks.map((c) => c.signature)).toEqual([canonical, canonical, canonical, canonical]);
    expect(new Set(checks.map((c) => c.bodyAddress)).size).toBe(1);

    const { created } = await createAccepted(link, checks[3]!, adoption);
    expect(created.identityOwner).toBe(owner.address);
  });

  test("an empty signature on a digest the contract owner approved is accepted", async () => {
    const wallet = await policyWallet();
    const agentId = await registerByWallet(wallet);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const facts = await knownFacts(link, wallet);

    // Before the approval, the same empty signature is refused.
    await expect(checkLink(lb, { adoption, link, signature: "0x", expected })).resolves.toEqual({
      ok: false,
      code: "bad_signature",
      ...facts,
    });

    await asPolicySigner(wallet, "approve", [facts.linkDigest]);
    const check = accepted(await checkLink(lb, { adoption, link, signature: "0x", expected }));
    expect(check).toMatchObject({ ...facts, signature: "0x" });
    const { created } = await createAccepted(link, check, adoption);
    expect(created.identityOwner).toBe(wallet);
  });

  test("gas_too_high for real: an owner whose check burns gas past the ceiling is refused with the estimate, and nothing is sent", async () => {
    const wallet = await policyWallet({ burnGas: BURN_GAS });
    const agentId = await registerByWallet(wallet);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const signature = await signLink(owner, link);
    const before = await executorCounts();

    const result = await checkLink(lb, { adoption, link, signature, expected });
    expect(result).toMatchObject({
      ok: false,
      code: "gas_too_high",
      ...(await knownFacts(link, wallet)),
    });
    const estimate = (result as { gasEstimate?: bigint }).gasEstimate;
    if (estimate === undefined) throw new Error("the refusal carries no estimate");
    expect(estimate).toBeGreaterThan(BURN_GAS);
    expect(estimate + (estimate * CREATE_GAS_HEADROOM_PERCENT) / 100n).toBeGreaterThan(
      CREATE_GAS_CEILING,
    );

    // The create path refuses before anything is signed or recorded.
    let recordCalls = 0;
    const refusal = await lb
      .submitCreate({
        link,
        signature,
        adoption,
        record: () => {
          recordCalls++;
          return true;
        },
      })
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(LegalBodyGasTooHighError);
    expect((refusal as LegalBodyGasTooHighError).estimate).toBeGreaterThan(BURN_GAS);
    expect(recordCalls).toBe(0);
    expect(await executorCounts()).toEqual(before);

    // The gas was the only objection: with the burn off, the same link is accepted.
    await asPolicySigner(wallet, "setBurn", [0n]);
    accepted(await checkLink(lb, { adoption, link, signature, expected }));
  });

  test("an identity that does not exist answers identity_not_found", async () => {
    const link = await newLink(999_999n);
    // The identity is refused before the factory is asked anything: the adoption is never read.
    const adoption = await adopt(link, { agentKey: stranger.address });
    await expect(
      checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    ).resolves.toEqual({ ok: false, code: "identity_not_found" });
  });

  test("a link signed before the identity changed hands answers bad_signature", async () => {
    const agentId = await registerByKey(owner);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const signature = await signLink(owner, link);
    await mined(
      await walletOf(owner).writeContract({
        address: stack.registry,
        abi: iIdentityRegistryAbi,
        functionName: "transferFrom",
        args: [owner.address, stranger.address, agentId],
        account: owner,
        chain: anvilChain,
      }),
    );
    expect(await lb.identityOwner(agentId)).toBe(stranger.address);

    await expect(checkLink(lb, { adoption, link, signature, expected })).resolves.toEqual({
      ok: false,
      code: "bad_signature",
      ...(await knownFacts(link, stranger.address)),
    });
  });
});

describe("faults, races and recovery of the create, on the same chain", () => {
  /** anvil's own controls: automine, mining a block, taking a transaction out of the pool. */
  let node: TestClient;

  beforeAll(() => {
    if (!anvil) throw new Error("anvil is not running");
    node = createTestClient({ chain: anvilChain, mode: "anvil", transport: http(anvil.rpcUrl) });
  });

  /**
   * Run `fn` with automine off, so transactions wait in the pool until the case mines a block.
   * Automine is always switched back on, and a block is mined if anything is still pending, so a
   * case that failed half-way leaves nothing to the next one.
   */
  async function withAutomineOff<T>(fn: () => Promise<T>): Promise<T> {
    await node.setAutomine(false);
    try {
      return await fn();
    } finally {
      await node.setAutomine(true);
      if ((await node.getTxpoolStatus()).pending > 0) await node.mine({ blocks: 1 });
    }
  }

  /** The controller grant of `selector` to the executor, as the admin gives or withdraws it. */
  const executorGrant = (selector: Hex) => ({
    admin: walletOf(admin),
    pub,
    controller: stack.controller,
    selector,
    account: executor.address,
  });

  /** A fresh identity owned by `owner`, its link, signed by `owner` and accepted, and the
   *  guardian's adoption it was accepted with. */
  async function acceptedKeyLink(): Promise<{
    link: LegalBodyLink;
    check: Accepted;
    adoption: CreateAdoption;
  }> {
    const link = await newLink(await registerByKey(owner));
    const adoption = await adopt(link);
    const check = accepted(
      await checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    );
    return { link, check, adoption };
  }

  function sentOf(result: SubmitCreateResult): Extract<SubmitCreateResult, { status: "sent" }> {
    if (result.status !== "sent")
      throw new Error(`expected the create to be sent, got ${result.status}`);
    return result;
  }

  /** What a relay seam's revert names, after its "reverted in simulation: " prefix. */
  function revertDetail(e: unknown): string {
    if (!(e instanceof ContractRevertError)) throw new Error(`expected a revert, got ${String(e)}`);
    const marker = "reverted in simulation: ";
    const at = e.message.indexOf(marker);
    if (at < 0) throw new Error(`a revert without its detail: ${e.message}`);
    return e.message.slice(at + marker.length);
  }

  test("a missing grant is a fault of the platform, not a refusal of the link: with createLegalBody revoked from the executor, checkLink throws LegalBodyChainFaultError(NotAuthorized)", async () => {
    const link = await newLink(await registerByKey(owner));
    const adoption = await adopt(link);
    const signature = await signLink(owner, link);
    const grant = executorGrant(LEGAL_BODY_FACTORY_SELECTORS.createLegalBody);

    await revokeSelector(grant);
    let fault: unknown;
    try {
      fault = await checkLink(lb, { adoption, link, signature, expected }).catch((e: unknown) => e);
    } finally {
      await grantSelector(grant);
    }
    expect(fault).toBeInstanceOf(LegalBodyChainFaultError);
    expect((fault as LegalBodyChainFaultError).errorName).toBe("NotAuthorized");
    // The refusal is the controller's, naming the selector and the executor.
    expect(revertDetail((fault as LegalBodyChainFaultError).cause)).toBe(
      `NotAuthorized(${LEGAL_BODY_FACTORY_SELECTORS.createLegalBody}, ${executor.address})`,
    );

    // With the grant back, the same link is accepted.
    accepted(await checkLink(lb, { adoption, link, signature, expected }));
  });

  test("the executor cannot dissolve a body through the controller: without a grant the controller refuses, and with one the body refuses", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    const { created } = await createAccepted(link, check, adoption);
    const dissolve = {
      target: created.legalBody,
      abi: legalBodyAbi as Abi,
      functionName: "initiateDissolution",
      args: [],
    };
    const selector = toFunctionSelector("initiateDissolution()");

    // The controller's refusal names the selector and the caller; the body's says only that the
    // caller is not its guardian.
    const byController = await arc.estimateRelayedCall(dissolve).catch((e: unknown) => e);
    expect(byController).toBeInstanceOf(ContractRevertError);
    expect((byController as ContractRevertError).errorName).toBe("NotAuthorized");
    expect(revertDetail(byController)).toBe(`NotAuthorized(${selector}, ${executor.address})`);

    const grant = executorGrant(selector);
    await grantSelector(grant);
    let byBody: unknown;
    try {
      byBody = await arc.estimateRelayedCall(dissolve).catch((e: unknown) => e);
    } finally {
      await revokeSelector(grant);
    }
    expect(byBody).toBeInstanceOf(ContractRevertError);
    expect((byBody as ContractRevertError).errorName).toBe("NotGuardian");
    expect(revertDetail(byBody)).toBe("NotGuardian()");
  });

  test("an identity that changes hands after the check: submitCreate's own fresh simulation refuses the link, and nothing is recorded or sent", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    await mined(
      await walletOf(owner).writeContract({
        address: stack.registry,
        abi: iIdentityRegistryAbi,
        functionName: "transferFrom",
        args: [owner.address, stranger.address, link.agentId],
        account: owner,
        chain: anvilChain,
      }),
    );
    expect(await lb.identityOwner(link.agentId)).toBe(stranger.address);
    const before = await executorCounts();

    const recorded: unknown[] = [];
    const refusal = await lb
      .submitCreate({
        link,
        signature: check.signature,
        adoption,
        record: (signed) => {
          recorded.push(signed);
          return true;
        },
      })
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ContractRevertError);
    expect((refusal as ContractRevertError).errorName).toBe("BadSignature");
    expect(recorded).toEqual([]);
    expect(await executorCounts()).toEqual(before);
    await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("absent");
  });

  test("a create that reverts when it is mined costs a bounded amount and leaves no body", async () => {
    const wallet = await deployContract(walletOf(deployer), pub, "MockERC1271Wallet", [
      owner.address,
    ]);
    const agentId = await registerByWallet(wallet);
    const link = await newLink(agentId);
    const adoption = await adopt(link);
    const check = accepted(
      await checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    );
    const before = await executorCounts();

    // Automine off: the create is sent, then dropped from the pool; a state change is mined in a
    // block of its own; the same signed bytes are sent again and mined in the next block.
    const sent = await withAutomineOff(async () => {
      const result = sentOf(
        await lb.submitCreate({ link, signature: check.signature, adoption, record: () => true }),
      );
      await node.dropTransaction({ hash: result.txHash });
      const change = await walletOf(owner).writeContract({
        address: wallet,
        abi: refusingWalletAbi,
        functionName: "setRefuseAll",
        args: [true],
        account: owner,
        chain: anvilChain,
      });
      await node.mine({ blocks: 1 });
      expect((await pub.getTransactionReceipt({ hash: change })).status).toBe("success");
      await lb.rebroadcastCreate(result.rawTx);
      await node.mine({ blocks: 1 });
      return result;
    });

    await expect(
      lb.createOutcome(sent.txHash, { bodyAddress: check.bodyAddress }),
    ).resolves.toEqual({ status: "reverted" });
    await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("absent");

    // One transaction, bounded by its gas limit and its fee cap.
    const receipt = await pub.getTransactionReceipt({ hash: sent.txHash });
    const tx = await pub.getTransaction({ hash: sent.txHash });
    expect(tx.gas).toBeLessThanOrEqual(CREATE_GAS_CEILING);
    expect(receipt.gasUsed).toBeLessThan(tx.gas);
    expect(receipt.gasUsed * receipt.effectiveGasPrice).toBeLessThanOrEqual(CREATE_MAX_FEE_WEI);
    expect(await lb.executorNonce()).toBe(before.mined + 1);
  });

  test("two creates for one link, one after the other: one body, and the second is refused by its own simulation with LegalBodyExists", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    await createAccepted(link, check, adoption);
    const before = await executorCounts();

    const recorded: unknown[] = [];
    const second = await lb
      .submitCreate({
        link,
        signature: check.signature,
        adoption,
        record: (signed) => {
          recorded.push(signed);
          return true;
        },
      })
      .catch((e: unknown) => e);
    expect(second).toBeInstanceOf(ContractRevertError);
    expect((second as ContractRevertError).errorName).toBe("LegalBodyExists");
    expect(recorded).toEqual([]);
    expect(await executorCounts()).toEqual(before);
    await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("created");
  });

  test("a body whose record the factory moved to another owner, by a re-link after a transfer of the identity, still reads created at its address: the factory records the new owner, and no owner is compared", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    const { created } = await createAccepted(link, check, adoption);
    const body = created.legalBody;
    const factory = { address: stack.factory, abi: legalBodyFactoryAbi } as const;

    // The identity moves to another wallet, which re-links the body with the guardian's approval.
    await mined(
      await walletOf(owner).writeContract({
        address: stack.registry,
        abi: iIdentityRegistryAbi,
        functionName: "transferFrom",
        args: [owner.address, stranger.address, link.agentId],
        account: owner,
        chain: anvilChain,
      }),
    );
    const { timestamp } = await pub.getBlock({ blockTag: "latest" });
    const deadline = timestamp + 600n;
    const nonce = await pub.readContract({ ...factory, functionName: "relinkNonce", args: [body] });
    const digest = await pub.readContract({
      ...factory,
      functionName: "relinkDigest",
      args: [body, link.agentId, stranger.address, nonce, deadline],
    });
    await mined(
      await walletOf(stranger).writeContract({
        ...factory,
        functionName: "relink",
        args: [body, deadline, "0x", await guardianAccount.sign({ hash: digest })],
        account: stranger,
        chain: anvilChain,
      }),
    );

    await expect(lb.bodyCreator(body)).resolves.toBe(stranger.address);
    expect(check.identityOwner).toBe(owner.address);
    await expect(lb.createdState({ bodyAddress: body })).resolves.toBe("created");
  });

  test("two creates for one link at the same time: both pass their simulation and are sent with consecutive nonces, and once mined one created the body and the other reverted", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    const before = await executorCounts();
    const recorded: { txHash: Hex; rawTx: Hex; nonce: number }[] = [];
    const create = () =>
      lb.submitCreate({
        link,
        signature: check.signature,
        adoption,
        record: (signed) => {
          recorded.push(signed);
          return true;
        },
      });

    const sent = await withAutomineOff(async () => {
      // Both simulations pass because the simulation runs outside the sender lock, and the lock
      // then gives the two creates consecutive nonces. Whichever takes it first gets the lower one.
      const both = (await Promise.all([create(), create()]))
        .map(sentOf)
        .sort((a, b) => a.nonce - b.nonce);
      expect(both.map((s) => s.nonce)).toEqual([before.pending, before.pending + 1]);
      expect([...recorded].sort((a, b) => a.nonce - b.nonce)).toEqual(
        both.map(({ txHash, rawTx, nonce }) => ({ txHash, rawTx, nonce })),
      );
      await node.mine({ blocks: 1 });
      return both;
    });

    const outcomes = await Promise.all(
      sent.map((s) => lb.createOutcome(s.txHash, { bodyAddress: check.bodyAddress })),
    );
    expect(outcomes.map((o) => o.status).sort()).toEqual(["created", "reverted"]);
    const winner = outcomes.find((o) => o.status === "created");
    expect(winner).toMatchObject({
      created: { legalBody: check.bodyAddress, agentId: link.agentId },
    });
    await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("created");
    expect(await lb.executorNonce()).toBe(before.mined + 2);
  });

  test("a lost response: the same bytes sent again while pending are the same transaction, so there is one receipt and the executor's nonce moves by one", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    const before = await executorCounts();

    const sent = await withAutomineOff(async () => {
      const result = sentOf(
        await lb.submitCreate({ link, signature: check.signature, adoption, record: () => true }),
      );
      await expect(
        lb.createOutcome(result.txHash, { bodyAddress: check.bodyAddress }),
      ).resolves.toEqual({ status: "absent" });
      await expect(lb.rebroadcastCreate(result.rawTx)).resolves.toBeUndefined();
      await node.mine({ blocks: 1 });
      return result;
    });

    const receipt = await pub.getTransactionReceipt({ hash: sent.txHash });
    expect(receipt.status).toBe("success");
    const block = await pub.getBlock({ blockNumber: receipt.blockNumber });
    expect(block.transactions).toEqual([sent.txHash]);
    expect(await lb.executorNonce()).toBe(before.mined + 1);
    await expect(
      lb.createOutcome(sent.txHash, { bodyAddress: check.bodyAddress }),
    ).resolves.toMatchObject({ status: "created", created: { legalBody: check.bodyAddress } });
  });

  test("a record that answers false: nothing is sent, and the executor's pending nonce is unchanged", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    const before = await executorCounts();

    const handed: { txHash: Hex; rawTx: Hex; nonce: number }[] = [];
    const result = await lb.submitCreate({
      link,
      signature: check.signature,
      adoption,
      record: (signed) => {
        handed.push(signed);
        return false;
      },
    });
    expect(result).toEqual({ status: "not_recorded" });
    expect(handed).toHaveLength(1);
    expect(handed[0]?.nonce).toBe(before.pending);
    expect(await executorCounts()).toEqual(before);
    await expect(lb.createdState({ bodyAddress: check.bodyAddress })).resolves.toBe("absent");

    // The nonce was not skipped: the next create from the executor takes it.
    const next = sentOf(
      await lb.submitCreate({ link, signature: check.signature, adoption, record: () => true }),
    );
    expect(next.nonce).toBe(before.pending);
    await lb.confirmCreate(next.txHash, { bodyAddress: check.bodyAddress });
  });

  test("findCreation finds the creating transaction from the block the link was checked at, with the digest of the adoption the factory used up in it, and returns undefined for a range before it", async () => {
    const { link, check, adoption } = await acceptedKeyLink();
    const { txHash, created } = await createAccepted(link, check, adoption);
    expect(created.blockNumber).toBeGreaterThan(check.observedAtBlock);

    const found = await lb.findCreation({
      bodyAddress: check.bodyAddress,
      fromBlock: BigInt(check.observedAtBlock),
    });
    expect(found).toEqual({
      created,
      adoptionDigest: factoryAdoptionDigest(
        anvilChain.id,
        stack.factory,
        await adoptionMessage(link, adoption),
      ),
    });
    expect(found?.created.txHash).toBe(txHash);

    await expect(
      lb.findCreation({
        bodyAddress: check.bodyAddress,
        fromBlock: 0n,
        toBlock: BigInt(created.blockNumber - 1),
      }),
    ).resolves.toBeUndefined();
  });
});

/** Version 2 of the legal body's code, published on the factory once for the whole file. */
let v2Published: Promise<Address> | undefined;

/**
 * The factory's version 2, `LegalBodyV2Mock`, published by the owner through the controller with a
 * grant held only for the call, the first time it is asked for; the same address every time after,
 * so the cases that use it all mean one version 2. The mock versions share one source file, so
 * their artifacts sit under its name.
 */
function publishedV2(): Promise<Address> {
  v2Published ??= (async () => {
    const artifact = JSON.parse(
      readFileSync(
        resolve(process.cwd(), "..", "out", "LegalBodyVersions.sol", "LegalBodyV2Mock.json"),
        "utf8",
      ),
    ) as { abi: Abi; bytecode: { object: Hex } };
    const deployed = await mined(
      await walletOf(deployer).deployContract({
        abi: artifact.abi,
        bytecode: artifact.bytecode.object,
        account: deployer,
        chain: anvilChain,
      }),
    );
    if (!deployed.contractAddress) throw new Error("LegalBodyV2Mock deploy produced no address");
    const v2 = getAddress(deployed.contractAddress);
    const publish = {
      target: stack.factory,
      abi: legalBodyFactoryAbi as Abi,
      functionName: "publishVersion",
      args: [v2],
    };
    const grant = {
      admin: walletOf(admin),
      pub,
      controller: stack.controller,
      selector: toFunctionSelector("publishVersion(address)"),
      account: executor.address,
    };
    await grantSelector(grant);
    try {
      const gas = await arc.estimateRelayedCall(publish);
      const prepared = await arc.prepareRelayedCall(publish, gas + gas / 4n);
      const txHash = await withSenderLock(executor.address, async () => {
        const signed = await arc.signRelayedCall(prepared);
        await arc.sendRawRelayedCall(signed.rawTx);
        return signed.txHash;
      });
      await mined(txHash);
    } finally {
      await revokeSelector(grant);
    }
    await expect(
      pub.readContract({
        address: stack.factory,
        abi: legalBodyFactoryAbi,
        functionName: "versionOfImplementation",
        args: [v2],
      }),
    ).resolves.toBe(2n);
    return v2;
  })();
  return v2Published;
}

describe("the code a body runs, read from the real factory", () => {
  test("the pinned proxy code is the factory's own: the build's ERC1967Proxy and a body the real factory created both match it, and the body's slot names version 1", async () => {
    // The build the factory was deployed from: its ERC1967Proxy runtime, trailer cut, is the pin
    // of the compiler `back/foundry.toml` names, solc 0.8.38: the second entry.
    const proxyArtifact = JSON.parse(
      readFileSync(
        resolve(process.cwd(), "..", "out", "ERC1967Proxy.sol", "ERC1967Proxy.json"),
        "utf8",
      ),
    ) as { deployedBytecode: { object: Hex } };
    expect(withoutMetadataTrailer(proxyArtifact.deployedBytecode.object)).toBe(
      STANDARD_PROXY_RUNTIMES[1],
    );

    // A body the real factory created, read as any reader would read it.
    const link = await newLink(await registerByKey(owner));
    const adoption = await adopt(link);
    const check = accepted(
      await checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    );
    const { created } = await createAccepted(link, check, adoption);
    const body = created.legalBody;
    expect(isStandardProxyRuntime(await pub.getCode({ address: body }))).toBe(true);
    const slot = await pub.getStorageAt({ address: body, slot: ERC1967_IMPLEMENTATION_SLOT });
    expect(slot && implementationInSlot(slot)).toBe(stack.implementation);

    // The list-wise check and the monitor's reader pass it too, at the head.
    const head = (await pub.getBlock()).number;
    await expect(lb.bodyCodeFaults([body], head)).resolves.toEqual([undefined]);
    const reader = publicBodyCodeReader(pub);
    expect(await reader.listsVersions(stack.factory)).toBe(true);
    await expect(reader.check(stack.factory, body, head)).resolves.toEqual({ kind: "ok" });
  });

  test("a body whose slot was set to other code outside the factory: bodyCode refuses it as a mismatch of its implementation", async () => {
    if (!anvil) throw new Error("anvil is not running");
    const control = createTestClient({
      chain: anvilChain,
      mode: "anvil",
      transport: http(anvil.rpcUrl),
    });
    const link = await newLink(await registerByKey(owner));
    const adoption = await adopt(link);
    const check = accepted(
      await checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    );
    const { created } = await createAccepted(link, check, adoption);
    const body = created.legalBody;

    // anvil writes the slot directly: no factory call, no event, as a broken lock would leave it.
    await control.setStorageAt({
      address: body,
      index: ERC1967_IMPLEMENTATION_SLOT,
      value: `0x${"0".repeat(24)}${stranger.address.slice(2).toLowerCase()}`,
    });
    await control.mine({ blocks: 1 });

    const err = await lb.bodyCode(body, (await pub.getBlock()).number).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(LegalBodyCodeMismatchError);
    expect((err as LegalBodyCodeMismatchError).check).toBe("implementation");

    // The list-wise check and the monitor's reader name the same check.
    const head = (await pub.getBlock()).number;
    await expect(lb.bodyCodeFaults([body], head)).resolves.toEqual(["implementation"]);
    await expect(publicBodyCodeReader(pub).check(stack.factory, body, head)).resolves.toMatchObject(
      {
        kind: "fault",
        fault: { check: "implementation" },
        version: 1n,
        recorded: stack.implementation,
      },
    );
  });

  test("a fresh body runs version 1, the factory's own implementation, with no upgrade waiting; once its guardian schedules version 2 the upgrade is waiting for its delay", async () => {
    const link = await newLink(await registerByKey(owner));
    const adoption = await adopt(link);
    const check = accepted(
      await checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    );
    const { created } = await createAccepted(link, check, adoption);
    const body = created.legalBody;

    // The head from `getBlock`, never `getBlockNumber`: viem keeps that number for a few seconds,
    // and a number from before the create names a block where the body does not exist yet.
    const fresh = await lb.bodyCode(body, (await pub.getBlock()).number);
    expect(fresh).toStrictEqual({
      kind: "versioned",
      version: 1n,
      implementation: stack.implementation,
      pendingUpgrade: null,
    });

    const v2 = await publishedV2();

    // The guardian signs the upgrade; anyone may send it.
    const latest = await pub.getBlock();
    const deadline = latest.timestamp + 600n;
    const digest = await pub.readContract({
      address: stack.factory,
      abi: legalBodyFactoryAbi,
      functionName: "upgradeDigest",
      args: [body, 2n, v2, 0n, deadline],
    });
    const scheduled = await mined(
      await walletOf(stranger).writeContract({
        address: stack.factory,
        abi: legalBodyFactoryAbi,
        functionName: "scheduleLegalBodyUpgrade",
        args: [body, 2n, deadline, await guardianAccount.sign({ hash: digest })],
        account: stranger,
        chain: anvilChain,
      }),
    );
    const at = await pub.getBlock({ blockNumber: scheduled.blockNumber });

    const code = await lb.bodyCode(body, scheduled.blockNumber);
    expect(code).toStrictEqual({
      kind: "versioned",
      version: 1n,
      implementation: stack.implementation,
      pendingUpgrade: {
        version: 2n,
        implementation: v2,
        executableAt: at.timestamp + DELAY,
        lapsesAt: at.timestamp + DELAY + 30n * 86_400n,
        withdrawn: false,
      },
    });
    // At the block before, nothing was waiting: every read is at the block it is given.
    await expect(lb.bodyCode(body, scheduled.blockNumber - 1n)).resolves.toMatchObject({
      pendingUpgrade: null,
    });
  });
});

describe("a legal body created on a later version", () => {
  test("a create on version 2 is start_version_not_offered while the version is younger than seven days; once older, the body is created on it, moved to version 2 before the factory records the creation", async () => {
    if (!anvil) throw new Error("anvil is not running");
    const v2 = await publishedV2();

    const young = await newLink(await registerByKey(owner));
    const youngAdoption = await adopt(young, { version: 2n });
    const youngSignature = await signLink(owner, young);
    await expect(
      checkLink(lb, { adoption: youngAdoption, link: young, signature: youngSignature, expected }),
    ).resolves.toEqual({
      ok: false,
      code: "start_version_not_offered",
      ...(await knownFacts(young, owner.address)),
    });
    const reverted = await lb
      .estimateCreate(young, youngSignature, youngAdoption)
      .catch((e: unknown) => e);
    expect((reverted as ContractRevertError).errorName).toBe("VersionTooYoung");

    // Seven days on, by the chain's clock. No case after it reads the chain's time but the next,
    // the start checks on version 2, which need it.
    const control = createTestClient({
      chain: anvilChain,
      mode: "anvil",
      transport: http(anvil.rpcUrl),
    });
    await control.increaseTime({ seconds: 7 * 86_400 + 1 });
    await control.mine({ blocks: 1 });

    const link = await newLink(await registerByKey(owner));
    const adoption = await adopt(link, { version: 2n });
    const check = accepted(
      await checkLink(lb, { adoption, link, signature: await signLink(owner, link), expected }),
    );
    const { txHash, created } = await createAccepted(link, check, adoption);

    const receipt = await pub.getTransactionReceipt({ hash: txHash });
    const events = parseEventLogs({
      abi: legalBodyFactoryAbi,
      logs: receipt.logs.filter((l) => isAddressEqual(l.address, stack.factory)),
    });
    expect(events.map((e) => e.eventName)).toEqual([
      "LegalBodyUpgraded",
      "LegalBodyCreated",
      "LegalBodyAdopted",
    ]);
    expect(events[0]?.args).toStrictEqual({
      legalBody: created.legalBody,
      version: 2n,
      implementation: v2,
    });
    expect(events[2]?.args).toMatchObject({ version: 2n, implementation: v2 });
    await expect(lb.bodyCode(created.legalBody, receipt.blockNumber)).resolves.toStrictEqual({
      kind: "versioned",
      version: 2n,
      implementation: v2,
      pendingUpgrade: null,
    });
  });

  test("once version 2 is seven days old, the start checks offer it, the code at its implementation the code the factory recorded, and prove the agreement's contract facts on the first version's code and on version 2's", async () => {
    const v2 = await publishedV2();
    const start = await assertStartVersionOffered(pub, {
      factory: stack.factory,
      startVersion: 2n,
    });
    expect(start).toEqual({ version: 2n, implementation: v2 });
    await expect(
      assertLegalBodyContractFacts(pub, {
        factory: stack.factory,
        facts: "guardian_signed_changes_adoption_on_chain",
        agreementVersion: "an-agreement-for-the-later-contract",
        start,
      }),
    ).resolves.toBeUndefined();
  });
});
