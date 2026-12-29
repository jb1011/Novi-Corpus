# Audit context: Novi Corpus smart contracts

For a security reviewer of the contracts in `back/src`. It says what is in scope, how to build and
test it, who holds which power, which behaviours are intended even though they may look risky
(and why), what the contracts depend on, and what has been reviewed before. Written 2026-10-21;
it describes the code at the commit it ships in.

Novi Corpus gives an AI agent a legal body: a company bound on chain to the agent's ERC-8004
identity, with a person verified with World ID (the **guardian**) who answers for it. The
contracts are deployed on **Arc testnet** (chain 5042002) and verified on
[explorer.testnet.arc.io](https://explorer.testnet.arc.io); they are not deployed on Arc mainnet
yet. When this document was written, the code of every contract in scope was identical to what
is deployed. The fixes made after the automated security scan by Olympix, arranged by Circle
(2026-10-23), are in the tree ahead of a redeploy, so until then the deployed addresses in the
scope table run the pre-fix code, except `LegalBody` and `LegalBodyFactory` (next paragraph); the
differences are the commits that cite the scan.

The upgrade path of bring-your-own bodies (`src/LegalBody.sol`, and the version and upgrade
functions of `src/LegalBodyFactory.sol`, section 5 item 18) was written after that scan and was not
part of it. It is deployed on Arc testnet since 2026-12-14, built from commit `fbac7b13` (the
contracts' source has not changed since), and its factory creates the testnet's bring-your-own
bodies since 2026-12-15. The bodies of the first `LegalBodyFactory` are fixed EIP-1167 clones of the
`LegalManager` and stay so (section 7).

---

## 1. Scope

| File | What it is | Deployed (Arc testnet) |
|---|---|---|
| `src/NoviController.sol` | The governed root of platform authority: a selector-allowlisted relay with an admin and an executor. | `0x9526E228E94A125843B2d010c1155780CBBAFb5c` |
| `src/LegalManagerFactory.sol` | Creates a full-product agent: registers its ERC-8004 identity, deploys its `LegalManager` (beacon proxy) and its `AgentTreasury`, and hands the identity to the controller. Deploys the beacon in its constructor. | `0x83D529E813Fe825b84250034A7A63f460A2ECA77` (beacon `0x432ed0814FcDDd03330add098093482128Ad2CfD`) |
| `src/LegalManager.sol` | One agent's legal body: the operating-agreement hash, timelocked amendments with a guardian veto, and dissolution. Used behind the beacon (full product) and, through `LegalBody`, behind the proxy of each bring-your-own body. | implementation `0xc2e89ABf562f2EB366e4dde42325af16EeF542a6` |
| `src/AgentTreasury.sol` | One agent's USDC vault: a per-period cap in a fixed window, an optional allowlist, guardian safety powers, timelocked policy changes. Immutable, one per agent. | one per agent, e.g. `0x11FCfd8d6DeB1BC820f7123989fD05EdA245a973` |
| `src/LegalBody.sol` | The logic contract of a bring-your-own body: `LegalManager`, unchanged, plus the UUPS upgrade entry point, open to the body's manager only. No storage of its own. | implementation, version 1: `0x20Ebe161e675b18c646DA42af38E21C742845aFE` |
| `src/LegalBodyFactory.sol` | Creates a legal body for an identity the customer owns and keeps: an ERC-1967 proxy of `LegalBody`, with no treasury, authorised by the identity owner's EIP-712 signature. Keeps the list of published versions of the body's code and carries out an upgrade only with the signature of the body's guardian. | `0xa578B5f1ded68483e650628569c109FeeF8DeD16` (since 2026-12-15; the first factory, replaced: section 7) |
| `src/BreakGlassOneShot.sol` | A single-use helper for one admin action through the controller (grant, act and revoke in one transaction). | one instance (`0x17dfFf8963E18a731f7Ec1c74e49f9d427057Dd1`), used once on 2026-08-18 to accept the factory's ownership |
| `src/libraries/ControllerSelectors.sol` | The selectors the executor is granted, derived from the ABIs. | (library) |
| `src/interfaces/*.sol` | The ERC-8004 identity registry and ERC-8183 interfaces we call or describe. | (interfaces) |

**Out of scope:** `src/ens/*` (an ENS offchain resolver, deployed for names on Ethereum Sepolia, not
on Arc), `test/` and its mocks, the deploy scripts in `script/` (in scope only if you want to
review deployment), the off-chain backend, and the June 2026 legacy contracts (section 7).

All addresses, with owners and deployers: [`../addresses.arc-testnet.json`](../addresses.arc-testnet.json).

## 2. Build and test

Foundry project at `back/` (`foundry.toml`): Solidity 0.8.24, optimizer 200 runs, `via_ir = true`,
`evm_version = "paris"`. Dependencies (no submodules, `lib/` is gitignored), as CI installs them:

```bash
forge install foundry-rs/forge-std@v1.16.1 --no-git
forge install OpenZeppelin/openzeppelin-contracts@v5.1.0 --no-git
forge install OpenZeppelin/openzeppelin-contracts-upgradeable@v5.1.0 --no-git
forge build && forge test
```

The main CI job pins Foundry v1.5.1 (the nightly fork-test workflow does not). The suite has unit, fuzz, invariant (`*Invariant.t.sol`), security and
fork tests; the fork tests run against the live Arc testnet registry
(`ARC_TESTNET_RPC_URL=https://rpc.testnet.arc.io FOUNDRY_EVM_VERSION=shanghai forge test --match-contract Fork`;
shanghai because the live registry uses PUSH0; without the RPC variable the fork tests skip instead
of failing). `slither.config.json` is the static-analysis configuration used before.

## 3. How the pieces fit

- **Full product:** the backend asks `NoviController` to relay `LegalManagerFactory.createEntity`.
  The factory registers the identity, deploys a `LegalManager` beacon proxy and an `AgentTreasury`,
  and transfers the identity NFT to the controller. The controller is the `manager` of
  both: immutable on the treasury; set once at initialisation, with no setter, on the legal body,
  which sits behind the beacon (item 16). The agent's wallet (the treasury's `operator`) spends within the treasury's rules.
- **Bring your own:** the identity stays with its owner. The owner signs a `LegalBodyLink`; the
  backend asks the controller to relay `LegalBodyFactory.createLegalBody`, which creates a proxy
  of `LegalBody` with the factory as its `manager`. The owner then writes a pointer to the body in
  their identity's metadata, and `linkedLegalBody(agentId)` is the one predicate anyone uses to
  read the binding.

## 4. Privileged roles

| Role | Held by (testnet) | Can | Limited by |
|---|---|---|---|
| Controller admin (`DEFAULT_ADMIN_ROLE`) | `0x48191Ac42649274C4b3cbeBd16a76B8178e6F6e0`, a single key on testnet; a hardware wallet is planned for mainnet | Grant and revoke any selector role or `WILDCARD_ROLE` (to anyone, including itself), set target pins, start an admin handover | OpenZeppelin `AccessControlDefaultAdminRules`: handing the admin role over takes 24 hours (`defaultAdminDelay`); grants, revocations and pins take effect at once, so the delay protects the handover, not against a compromised admin key; the controller cannot hold a role itself |
| Executor | `0xb43CbdA374e3CD2a3d67827683F81462BaCF703b`, the backend's key | Relay exactly its granted selectors: `AgentTreasury.schedulePolicyUpdate`, `executePolicyUpdate`; `LegalManager.scheduleOperatingAgreementUpdate`, `executeOperatingAgreementUpdate`; `LegalManagerFactory.createEntity`; the registry's `setAgentWallet`, `setMetadata`; `LegalBodyFactory.createLegalBody`, `scheduleOperatingAgreementUpdate` | The selector list; `setAgentWallet`/`setMetadata` are pinned to the identity registry, and the `LegalBodyFactory` selectors to that factory (the two granted, and `publishVersion`, `withdrawVersion`, which are not); it holds no role to upgrade, dissolve, sweep, withdraw or transfer ownership; nobody holds `WILDCARD_ROLE` |
| Owner of `LegalManagerFactory`, the beacon, `LegalBodyFactory` | `NoviController` | Factory: `createEntity`. Beacon: `upgradeTo` (every full-product `LegalManager` at once). `LegalBodyFactory`: `createLegalBody`, `scheduleOperatingAgreementUpdate`, and `publishVersion`, `withdrawVersion` (neither granted to the executor). The controller also holds every full-product identity NFT (it accepts any ERC-721); moving one needs a `transferFrom` or `approve` grant the executor does not hold | Only through the relay; `upgradeTo` and ownership transfers are not granted to the executor, so they need an admin ceremony; renouncing ownership is disabled on both factories; the beacon is plain `Ownable` (single-step transfer, renounce allowed, which would freeze the implementation for good) |
| Manager of a full-product `LegalManager` and `AgentTreasury` | `NoviController` (immutable on the treasury) | Schedule and execute policy and operating-agreement changes; initiate, cancel, sweep and finalize a dissolution | Every change waits out the delay and the guardian can veto it; the executor has no grant for the dissolution functions |
| Manager of a bring-your-own body | `LegalBodyFactory` | Schedule an amendment the body's guardian signed; execute the last scheduled one; carry out an upgrade of the body's code the body's guardian signed | The factory exposes no dissolution or sweep function, so the platform cannot dissolve or sweep a body; it upgrades a body only to a published version, with the guardian's signature, after the body's delay |
| Guardian | A person verified with World ID, an EOA today, one per agent | Treasury: `pause`, `unpause`, `setOperator`, `setAllowlistEntry`, `emergencyWithdraw` (to the current `payoutAddress`, which the manager can change through a timelocked, vetoable policy update, item 6), `vetoPolicyUpdate`, `liftVeto`. Legal body: veto (`cancelOperatingAgreementUpdate`) and `liftVeto`; initiate, cancel, sweep and finalize a dissolution; sign amendments of a bring-your-own body; sign, and cancel, an upgrade of its code | Roles must differ (constructor checks); the guardian cannot spend; the guardian cannot be changed on either contract (immutable on the treasury, no setter on the legal body): there is no guardian recovery path, by design |
| Operator | The agent's wallet, run by the platform: a Circle smart account or a Turnkey EOA | `spend`, within the per-period cap and, if on, the allowlist; `fundOperator` (to itself), within the same cap, allowlist not applied | Stops when paused or when the `LegalManager` is not Active; the guardian can rotate it |
| Identity owner (bring your own) | The customer | Sign the `LegalBodyLink`; write and change the pointer in their own identity's metadata | A link names one identity, one guardian, one agreement hash and a deadline at most 24 hours ahead |

## 5. Intended behaviours that may look risky

1. **The controller relays to any target for unpinned selectors.** Our own contracts (treasuries,
   legal managers, the factory) are reached with one grant per selector, with no per-agent setup.
   Only the selectors that land on a third-party, upgradeable contract (the identity registry) or on
   `LegalBodyFactory` are pinned to one target, so a selector added there later cannot be relayed
   elsewhere.
2. **The controller has no timelock and no pause.** The timelocks and the veto live in each
   `AgentTreasury` and `LegalManager`, and the guardian pauses its own treasury; a second layer in
   the controller would only delay the guardian's own safety actions.
3. **The controller is not upgradeable.** It is small enough to replace. Because a treasury's
   `manager` is immutable, replacing it means a new factory and new agents; that is the same
   immutability the vaults rely on.
4. **The admin can grant itself any role, including `WILDCARD_ROLE`.** That is the break-glass path.
   `BreakGlassOneShot` makes one such action atomic: the grant is used and renounced in the same
   transaction, and `execute` reports a failed action instead of reverting, because a revert would
   undo the renounce and leave the grant standing.
5. **`bytes4(0)` and the wildcard value are refused as selectors everywhere** (grants, pins, relay):
   `bytes32(bytes4(0))` is `DEFAULT_ADMIN_ROLE`, so a zero selector would let the admin relay without
   a grant.
6. **The manager can propose a new `payoutAddress`** (the sink `emergencyWithdraw` sends to). It
   takes effect only after `policyDelay`, the guardian can veto it, `executePolicyUpdate` refuses a
   payout equal to the current operator, and only the guardian can trigger `emergencyWithdraw`.
7. **A raised cap applies to the current spending window at once** (the window is not reset). Spend
   within any window never exceeds the cap in effect; this is stated at `executePolicyUpdate`.
8. **Either role of a `LegalManager` can initiate a dissolution, and after the window either can
   sweep to an address it chooses.** Either role can also cancel while the body is winding down,
   at any time before it is finalized: the role that did not initiate vetoes the dissolution and
   the initiator withdraws it. Nothing moves until the window (the amendment delay, between one
   hour and 365 days) has passed. A sweep made during the window stays made after a cancel, which
   is how a guardian recovers stray funds without finalizing. Sweeping stays open after dissolution
   so late assets are never stranded and a lost key does not lock them. In the full product the
   executor holds no grant for these functions. In bring-your-own bodies the factory exposes none
   of them, so only the guardian can initiate, cancel, sweep and finalize.
9. **A guardian veto is permanent for that hash or policy tuple** until the guardian lifts it, so a
   vetoed change cannot simply be scheduled again.
10. **`LegalBodyFactory` is the manager of every body it creates, on purpose.** Its only power over a
    body is to schedule an amendment the guardian signed, and to execute the last scheduled one;
    `executeOperatingAgreementUpdate` is callable by anyone, because the body only executes a hash
    that was scheduled, not vetoed, and has waited out its delay. A new schedule supersedes any
    older pending one, so an old approval cannot be replayed to roll the agreement back.
11. **`LegalBodyFactory` probes every version of the body's code**, in its constructor and in
    `publishVersion` (`initialize` must revert with `InvalidInitialization`, `manager()` must be
    empty, `proxiableUUID()` must return the ERC-1967 implementation slot), so a body only ever
    points at a locked `LegalBody` logic contract, never at a proxy that someone else could
    upgrade.
12. **Signatures are checked ECDSA first, then ERC-1271**, the same rule the ERC-8004 registry uses.
    A plain ECDSA signature from an address that has code is accepted, which is what an EIP-7702
    delegated account looks like; nobody holds a key for an ordinary contract address.
13. **Bodies are deterministic proxies salted by the link digest**, so one signature creates at most
    one body; an identity may have several bodies over time, and the live one is the one its
    owner's pointer names. The identity owner is read from the registry at creation, so a link
    signed before an identity transfer stops working after it.
14. **`linkedLegalBody` decodes the pointer by hand and never reverts on anything the identity owner
    can write**, returning `address(0)` instead. It still relies on the registry returning
    well-formed data.
15. **`LegalManagerFactory.createEntity` requires `manager == owner`** (the controller), so a stolen
    owner key could not mint a body whose manager sits outside the controller's roles; it transfers
    the identity NFT last, after all state is written.
16. **The beacon owner can upgrade every full-product `LegalManager` at once.** The owner is the
    controller, and `upgradeTo` is not granted to the executor, so an upgrade needs an admin
    ceremony. A bring-your-own body is never upgraded that way: each one moves alone, with its own
    guardian's signature (item 18).
17. **Native value.** The controller has no `receive` and is not payable, so it never holds native
    USDC. A `LegalManager` can receive native value and sweeps it with `sweepNative`.
18. **The code of a bring-your-own body changes only with its guardian's signature, and only to a
    version the factory's owner published.** Publishing a version changes no body. The guardian
    signs for one body, one version and its implementation address; anyone may send the signature;
    the delay recorded for the body at creation then runs, and the guardian can cancel during it,
    by a transaction or by a signature anyone may send; after it, anyone may execute, for 30 days.
    Either cancel uses up the body's upgrade nonce, so every upgrade signature the guardian made
    before it is void, sent or not.
    An upgrade only moves forward, versions may be skipped, only the upgrade scheduled last can
    execute, and a withdrawn version can be neither scheduled nor executed. A version runs a
    one-time step when a body moves to it, and the upgrade reverts unless that step ran under the
    version's own number, so the steps a body has run always match the list. Upgrades are allowed in
    any status, so the code a dissolving or dissolved body still needs stays repairable. The
    factory reads the guardian and the delay from its own record, written at creation, never from
    the body, so no version of a body's code can change who approves its next upgrade. Amendments
    are different on purpose: scheduling one reads `guardian()` from the body, as it did before
    bodies could be upgraded. Every body
    is created on version 1, whatever was published since. Known limits: nothing on chain can
    prove that a published version keeps the upgrade lock, so a version is only as sound as its
    review and its verified source; a guardian who never signs stays on the old version; and the
    wallet that approves a body's upgrades is the guardian recorded at creation, for the body's
    whole life on this factory.

Comment-only changes do not alter runtime code. The fork test `LegalBodyFactoryDeployCheckForkTest`
compares the live implementation's code with the metadata stripped, so a changed comment does not
trip it. Deploys go through `script/DeployMinimal.s.sol`. The testnet treasuries were
compiled at commit `a6ecb26`; their source differs from the current tree only in comments.

## 6. External dependencies

- **ERC-8004 IdentityRegistry** on Arc (`0x8004A818BFB912233c491871b3d84c89A494BD9e`), a third-party
  **upgradeable** proxy. In-scope contracts call `register`, `transferFrom`, `ownerOf` and
  `getMetadata`; the controller relays `setAgentWallet` and `setMetadata` to it. We assume it
  behaves as the ERC-8004 standard describes; its upgradeability is why those two selectors are
  pinned.
- **USDC on Arc** (`0x3600000000000000000000000000000000000000`): the ERC-20 interface of Arc's
  native gas token, 6 decimals as a token (native amounts use 18). `AgentTreasury` uses it through
  `SafeERC20`.
- **OpenZeppelin Contracts 5.1.0** and **Contracts Upgradeable 5.1.0**:
  `AccessControlDefaultAdminRules`, `Ownable2Step`, `UpgradeableBeacon`, `BeaconProxy`, `ERC1967Proxy`,
  `UUPSUpgradeable`, `Create2`,
  `EIP712`, `ECDSA`, `SignatureChecker`, `SafeERC20`, `ReentrancyGuard`, `ReentrancyGuardUpgradeable`,
  `Initializable`.
- **ERC-8183:** the job interface in `src/interfaces/` describes Arc's job contract for the backend;
  no in-scope contract calls it.
- **The backend** holds the executor key and assembles every relayed call; signatures it relays
  (the identity owner's link, the guardian's amendment, a wallet's `setAgentWallet`) are produced by
  those parties, not by the backend.

## 7. Legacy generation (out of scope)

The first factory (`0x91997dFcDE0046eA4AbE67a5De9E1DF54c9B6902`, June 2026) and its beacon
(`0xCbE36eC37673805a185a6883f9597613ABB41c97`) predate the controller. The platform no longer
creates agents with them, but they still govern the 35 test agents created before 2026-08-17:

- the legacy factory's owner is the June key `0xb43CbdA374e3CD2a3d67827683F81462BaCF703b` (the
  controller's executor today), and that key holds directly, with no selector limit, the manager
  role of those agents' legal managers and treasuries, and their identity NFTs;
- the legacy beacon is owned directly by the admin key `0x48191Ac42649274C4b3cbeBd16a76B8178e6F6e0`,
  which can upgrade those 35 proxies without the relay.

Both beacons point at the same `LegalManager` implementation. The legacy factory's code is the
earlier version of `LegalManagerFactory` (before the `manager == owner` rule) in this repository's
git history, not in `src/`.

The first `LegalBodyFactory` (`0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456`, deployed 2026-09-29,
replaced on 2026-12-15) is out of scope too. It created bring-your-own bodies as fixed EIP-1167
clones of the `LegalManager` implementation, with no upgrade path; its code is the version of
`src/LegalBodyFactory.sol` before the upgrade path, in this repository's git history. The
controller still owns it. Since 2026-12-15 the controller's pins for `createLegalBody` and
`scheduleOperatingAgreementUpdate` name the new factory, so the executor can relay neither call to
the first one.

## 8. Prior reviews

- [`docs/audit/2026-06-09-internal-security-audit.md`](./audit/2026-06-09-internal-security-audit.md):
  internal review of `AgentTreasury`, `LegalManager`, `LegalManagerFactory` and the interfaces, with
  remediation.
- [`docs/audit/2026-06-30-contracts-security-pass.md`](./audit/2026-06-30-contracts-security-pass.md):
  static analysis with Slither and Aderyn, and triage.
- Later internal reviews (team-run, AI-assisted), not published: an adversarial review of
  `NoviController` and the factory changes (August 2026; its findings M1 to M5 are named in the code
  comments where they were addressed), and reviews of `LegalBodyFactory` including fork tests
  against the live registry (late September 2026). The deployed code is the version that followed
  those reviews, except the upgrade path in `LegalBody` and `LegalBodyFactory`, written after them
  (see the top of this document).
- **No external audit has been done.**
