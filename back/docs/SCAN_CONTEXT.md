# Scan context

This page is for the engineer who configures and triages an automated scan of these contracts.
It says what is in scope, who can do what, what we assume about other people's contracts, what the code is meant to guarantee, and what it does on purpose that can look like a fault.

All paths are relative to `back/`, the Foundry project. Line numbers are those of the commit named below, in `src/`, `script/` and `test/` alike.

## 1. What this is

- Novi Corpus gives an AI agent a legal body on chain: one contract per agent, with a guardian wallet that answers for it, and a treasury side that says when the agent may pay and where its earnings go.
- The legal body half is `LegalBody`, `LegalBodyFactory`, `NoviController` and `BreakGlassOneShot`. The treasury half is `TreasuryRecord` (with `TextStore`), `CompanyRecord`, `AgentReceiver` and `AgentReceiverFactory`.
- Our contracts hold no customer money at rest. A company's money sits in a Safe that the company owns. The one contract of ours that money passes through is `AgentReceiver`, which can send it only to that Safe.
- The target chain is Arc (mainnet chain id 5042, testnet 5042002). On Arc, USDC is also the gas coin, and one transaction is capped at 16,777,216 gas.
- Commit: the frozen commit, on branch `novi-2`, is named when the scan is requested (to fill at the freeze). This page was checked against `d1f822681b872fd7cc2d5d8733e606b8872d6eca` (short `d1f82268`), branch `feat/freeze-prep-treasury`, which holds the legal body's own branch too. Its contracts, deploy scripts and tests are the ones to freeze. Solidity 0.8.38, OpenZeppelin 5.1.0, Foundry.

## 2. Scope

### 2.1 In scope: contracts

| File | Lines | Its job |
|---|---|---|
| `src/LegalBody.sol` | 351 | The legal body of one agent. Holds the fingerprint of its operating agreement, its guardian, its status (Active, WindingDown, Dissolved). Runs behind an ERC-1967 proxy (UUPS). |
| `src/LegalBodyFactory.sol` | 1635 | Creates every legal body and is its `registrar`. Carries out amendments, version moves and guardian changes that the guardian approved. Lists the published versions of the body's code. Answers `isLegalBody` and `linkedLegalBody`. |
| `src/NoviController.sol` | 211 | Owns the factory. Relays a call to a target when the caller holds the role for that call's selector. |
| `src/BreakGlassOneShot.sol` | 99 | A helper that relays one fixed call through the controller once, then gives its role back. |
| `src/TreasuryRecord.sol` | 941 | For each legal body: the treasury its guardian named, the agent's key, and its grants (what the agent may do, as a published text with dates). Answers `check` to a Safe's rule layer before a payment, and `checkAct` to anyone who holds an agent's signature. No owner. |
| `src/TextStore.sol` | 148 | Abstract. A store of texts by fingerprint, open to anyone. Inherited by `TreasuryRecord`. |
| `src/CompanyRecord.sol` | 233 | For each company, keyed by its guardian wallet's address: the fingerprint of the company's details, written by that address, and Novi Corpus's dated confirmation of them. Moves no money. |
| `src/AgentReceiver.sol` | 338 | The address an agent is paid at. Sends whatever arrives to the legal body's treasury. Approves one shape of Circle Gateway exit request by ERC-1271. No storage. |
| `src/AgentReceiverFactory.sol` | 104 | Creates one `AgentReceiver` per legal body by CREATE2, on the guardian's own call. |

### 2.2 In scope: libraries and interfaces

| File | Its job |
|---|---|
| `src/libraries/SignatureRule.sol` | The one signature rule: the account's own ECDSA key first, then ERC-1271 when the account has code. `isValid` (line 20) and `tryIsValid` (line 36). Internal library. |
| `src/libraries/GatewayBurnIntent.sol` | Circle Gateway's exit request ("burn intent") and its EIP-712 digest. Internal library. |
| `src/libraries/ControllerSelectors.sol` | The lists of selectors the deploy script grants and pins on the controller. Internal library. See 2.5 for what it imports. |
| `src/interfaces/ILegalBody.sol` | What the factory and the treasury record call on a body. |
| `src/interfaces/ILegalBodyVersion.sol` | `migrate(uint256 fromVersion)`, the one-time step of a later version. |
| `src/interfaces/ILegalBodyFactoryReads.sol` | `bodyRecord`, `isLegalBody`, `linkedLegalBody`: the three reads the treasury half makes on the factory. |
| `src/interfaces/ITreasuryRecord.sol`, `src/interfaces/ITextStore.sol` | The reads other contracts make on the record and its store. |
| `src/interfaces/IIdentityRegistry.sol` | The ERC-8004 identity registry, a third party. |
| `src/interfaces/IGatewayWallet.sol` | Three calls on Circle Gateway's wallet contract, a third party. |

### 2.3 In scope: deploy scripts

| File | What it deploys |
|---|---|
| `script/DeployMinimal.s.sol` | `LegalBody` (the logic contract, version 1), `LegalBodyFactory`, `NoviController`. |
| `script/DeployTreasury.s.sol` | `TreasuryRecord`, `CompanyRecord`, `AgentReceiverFactory`. On Arc mainnet and Arc testnet only. |

### 2.4 What is deployed, and by what

| Contract | Deployed by | When |
|---|---|---|
| `LegalBody` logic contract | `DeployMinimal.deploy()` (lines 111-134) | Once. Its constructor disables initializers. |
| `LegalBodyFactory` | `DeployMinimal.deploy()` | Once. Its owner is the controller from the first block: the controller's address is predicted from the deployer's nonce and given to the factory's constructor. |
| `NoviController` | `DeployMinimal.deploy()` | Once, with its grants and pins set in the constructor. |
| One ERC-1967 proxy per legal body | `LegalBodyFactory.createLegalBody` (line 491), by CREATE2 | Per agent. The salt is the digest of the identity owner's link message. |
| `TreasuryRecord`, `CompanyRecord`, `AgentReceiverFactory` | `DeployTreasury.deploy()` (lines 213-268) | Once, after the factory exists, in this order. |
| One `AgentReceiver` per legal body | `AgentReceiverFactory.create` (line 80), by CREATE2 | Per legal body, on its guardian's call. The salt is the body's address. |
| `BreakGlassOneShot` | By hand, by the operator of an emergency step | Only when needed. Not deployed by any script in scope. |
| The three libraries | Never | All their functions are `internal`. |

`DeployMinimal.s.sol` checks before it deploys (lines 143-159): the chain id, that the registry is the one pinned for that chain and has code, that admin and executor are set and differ, that the deployer is neither of them.
It checks after (lines 161-243): the factory's owner is the controller with no pending owner; the executor holds `createLegalBody` and `scheduleOperatingAgreementUpdate`, both pinned to the factory, and the admin and the deployer hold neither; `publishVersion`, `withdrawVersion` and `disavowLegalBody` are pinned to the factory and held by none of the admin, the executor and the deployer; the executor holds none of the seven selectors of the earlier product and none of them is pinned; one version is listed, and it is the logic contract; none of those three addresses holds `WILDCARD_ROLE`; the default admin is the admin given, with the delay given and no handover pending.
`verify(implementation, factory, controller)` (lines 78-98) runs the same checks against a live chain.

`DeployTreasury.s.sol` runs on Arc mainnet and Arc testnet only.
`run()` (lines 146-178) reads nine values from the environment. It refuses a connected chain other than `EXPECTED_CHAIN_ID` and a `GATEWAY_DOMAIN` that does not fit in 32 bits, then prints the inputs, before the checks that follow.
`_requirePinned` (lines 302-310) then refuses a chain with no pins, and a `USDC`, `GATEWAY_WALLET`, `GATEWAY_MINTER` or `GATEWAY_DOMAIN` other than the value pinned in the script for that chain (lines 102-109).
`_requireDeployMinimalShape` (lines 319-331) refuses a factory that is not shaped as `DeployMinimal` leaves it: its identity registry must be the one pinned for the chain (lines 112-113, the same two values as in `DeployMinimal`), and its owner must be a contract whose `boundTarget` for `createLegalBody` is that factory.
The three creations are sent from `DEPLOYER`, the ninth value (line 166).
`deploy(...)` (lines 213-268) makes the checks that need no pin before any creation (lines 239-258), and reads every contract back before it returns (`_requirePostConditions`, lines 338-377). It makes no check of the pins, so that a test can drive it with stand-ins.
`verify(treasuryRecord, companyRecord, receiverFactory)` (lines 187-206) is the read-back after the broadcast: the checks of `run` on the factory, then the same post-conditions, on the contracts on the connected chain.
See 6.7 for what these checks cannot prove.
The script creates no Safe, no rule layer and no receiving contract, and it grants nothing on the controller.

### 2.5 Out of scope, but they must stay in the build

These files belong to the earlier product. They are not deployed with this release and are not for review.

- `src/AgentTreasury.sol`, `src/LegalManager.sol`, `src/LegalManagerFactory.sol`, everything under `src/ens/`
- `src/interfaces/IERC8183Job.sol`, `src/interfaces/IERC8183Reputation.sol` (no in-scope file imports them)
- `script/Deploy.s.sol`, `script/DeployController.s.sol`
- Tests: `test/AgentTreasury*.t.sol`, `test/BeaconUpgrade.t.sol`, `test/LegalManager*.t.sol`, `test/MockERC8183Job.t.sol`

Do not delete them from the tree before the run. The in-scope code and its tests do not compile without them:

- `src/libraries/ControllerSelectors.sol` lines 4-6 import `AgentTreasury`, `LegalManager` and `LegalManagerFactory`. Its function `granted()` (line 17) lists seven selectors of the earlier product.
- `script/DeployMinimal.s.sol` line 181 and `test/DeployMinimal.t.sol` line 85 call `granted()`, to prove those seven selectors are not granted.
- `test/NoviController.t.sol` imports the three old contracts. That same file holds `BreakGlassOneShotTest` (line 980) and `NoviControllerConstructorTest` (line 1399). Without it, `BreakGlassOneShot` and the controller's constructor have no tests.
- `test/LegalBodyFactory.t.sol`, `test/LegalBodyFactoryRelay.t.sol`, `test/LegalBodyUpgrade.t.sol` and `test/DeployMinimal.t.sol` each import one of them.
- `test/LegalBody.t.sol` imports `test/mocks/ReentrantLegalManagerActor.sol`.

The header of `src/NoviController.sol` (lines 9-38), the comment of `boundTarget` (lines 48-57), the note on the controller's constructor (lines 101-104) and the `via_ir` comment in `foundry.toml` now describe this release. Two places in the in-scope sources still carry the earlier product. Read the code:

- `src/NoviController.sol` keeps the function `onERC721Received` (line 189). Its comment (lines 185-188) says that it is kept from the earlier product and that nothing sends the controller a token in this release. Today's factory never holds, moves or is approved for an identity (`src/LegalBodyFactory.sol` lines 24-25).
- `ControllerSelectors.granted()` (line 17) is the grant set of the earlier product, as the comment on `minimalGrants()` says (lines 28-33). This release grants `minimalGrants()` (line 34) and nothing else.

## 3. Roles and trust model

A wallet "approves" in one of two ways, everywhere: by an EIP-712 signature that anyone may send, or by its own call with an empty signature.
A signature is checked under one rule (`SignatureRule`, copied in `LegalBodyFactory._isValidSignature`, line 1620): ECDSA first, then ERC-1271 if the signer has code.
The guardian is always read from the factory's record, `LegalBodyFactory.bodyRecord(legalBody).guardian`, never from the body and never from a stored copy.

### 3.1 Keys we hold (the platform)

| Role | Can | Cannot |
|---|---|---|
| Controller admin (`DEFAULT_ADMIN_ROLE` on `NoviController`) | Grant or revoke any selector role or `WILDCARD_ROLE`, at once. Set or clear a pin with `setBoundTarget` (line 141), at once. So, by granting itself selectors, reach every owner function of the factory, and `transferOwnership` of the factory. Hand the admin role over, after the delay set at deploy. | Act on a body without its guardian. Every factory function that changes a body asks the guardian's approval, whoever calls. |
| Executor (a hot key) | Relay `createLegalBody` and `scheduleOperatingAgreementUpdate` to the factory through the controller. | Create a body without the identity owner's link signature and the guardian's adoption signature. Schedule an amendment the guardian did not approve. Relay any other selector. |
| Factory owner (the controller) | Four functions only: `createLegalBody` (line 491), `publishVersion` (713), `withdrawVersion` (725), `disavowLegalBody` (1170). Plus the two-step ownership transfer of `Ownable2Step`. | Amend, upgrade, dissolve, sweep or re-link a body, or change its guardian. Withdraw version 1. Take a body back after its first 14 days. Renounce ownership (`renounceOwnership` reverts, line 1632). |
| `CompanyRecord` owner | `setConfirmer`, `voidConfirmer`, `setConfirmation`, two-step ownership transfer. | Write a company's own line. Move money (the contract has none). Renounce ownership. |
| `CompanyRecord` confirmer | `setConfirmation`: confirm a company's details until a date at most 400 days ahead. | Confirm details other than the ones the company wrote. Confirm once voided. |
| Deployer keys | Deploy. `DeployMinimal` requires that the deployer is neither the admin nor the executor. `DeployTreasury` sends from the account given as `DEPLOYER`. | Anything after the deploy, on Arc, unless the operator gave the deployer itself as `COMPANY_RECORD_OWNER` or `COMPANY_RECORD_CONFIRMER`. See 6.7 for other chains. |
| `BreakGlassOneShot.admin` (whoever deployed that helper) | Call `execute()` once, if the controller admin granted the helper its selector. | Run it twice. Change the call or the target, which are fixed at construction. |

`TreasuryRecord`, `AgentReceiverFactory` and every `AgentReceiver` have no owner, no admin, no pause and no upgrade.

### 3.2 The company's side

| Role | Can | Cannot |
|---|---|---|
| Guardian (the wallet that answers for the body; in practice a Safe) | On the body, directly: veto an amendment and lift the veto, start, cancel and finish a dissolution, sweep every token and coin the body holds to any address, in any status (`LegalBody.sweep` 246, `sweepNative` 259). Through the factory: approve an amendment, a version move, a guardian change, a recovery wallet, a re-link. In the treasury record: `setTreasury`, `setAgentKey`, `setGrant`, `removeGrant`. Create the body's receiving contract. Start the slow Gateway exit. Approve a Gateway exit request. | Move the body to code the factory's owner did not publish. Leave `Dissolved`. Become the body's treasury or its agent key (refused at naming, and again in `check`). Make the receiving contract pay anyone but the treasury. |
| New guardian (the wallet taking over) | Approve its own taking over. No wallet becomes guardian without its own approval. | Take over before the wait (the body's delay or 14 days, whichever is longer). |
| Recovery wallet (named by the guardian, optional) | One thing: `scheduleGuardianRecovery` (line 1023), a change of guardian to itself that waits 30 days and that the guardian can cancel. | Anything else. Start a recovery while another change is pending and can still complete. |
| Identity owner (owner of the ERC-8004 identity, per the registry) | Sign the link that creates a body. Write the pointer to the body in its identity's metadata. Approve a re-link with the guardian. | Reach the body's assets or change its guardian. Make `linkedLegalBody` revert by what it writes in the metadata. |
| Agent key (named by the guardian in `TreasuryRecord.agentKeyOf`) | Sign acts that `checkAct` verifies. Approve a Gateway exit request whose recipient is the treasury. Call `AgentReceiver.startExit`. | Write anything in the record. Name or accept a treasury. Be the guardian. Send the receiving contract's money anywhere but the treasury. |
| Treasury (a Safe the company owns) | `acceptLegalBody` and `withdrawAcceptance` in the record, by its own call. Receives everything the receiving contract sends. | Become a body's treasury without the guardian naming it. |
| Anyone | Execute a pending amendment, version move or guardian change once its wait is over. Send a signature a guardian made. Publish a text in the store. Call `sweep`, `sweepToken`, `finishExit` on a receiving contract. Ask `check`, `checkAct` and every view. Write a company line under its own address. | Change who is paid, or what was approved. |

Three points an attacker model should hold:

1. Whoever can make the guardian wallet call, or produce its ERC-1271 yes, is the guardian. That includes every module and the fallback handler of a guardian Safe.
2. The treasury's acceptance is the treasury's own call. A Safe's role for its agent must never let the agent make the Safe call the record (`src/TreasuryRecord.sol` lines 257-263).
3. `check` answers about the Safe that its caller names as `avatar()`. It is meaningful only when the caller is the rule layer that is turned on on that same Safe, which the Safe's owners decide.

## 4. Third-party contracts and what we assume

| Contract | Where its address comes from | What we call | What we assume |
|---|---|---|---|
| ERC-8004 identity registry | Pinned in `script/DeployMinimal.s.sol` lines 37-38: Arc mainnet `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, Arc testnet `0x8004A818BFB912233c491871b3d84c89A494BD9e`. `script/DeployTreasury.s.sol` lines 112-113 pin the same two values. Fixed in the factory for life. | `ownerOf` (factory lines 504, 1130, 1284), `getMetadata` (line 1255). | It is an upgradeable ERC-721 that others control (`src/interfaces/IIdentityRegistry.sol` lines 5-7). `ownerOf` names the identity's real owner. It returns well-formed data. If it reverts, `createLegalBody` and `relink` stop and `linkedLegalBody` answers zero. No payment path reads it. |
| USDC | Pinned in `script/DeployTreasury.s.sol` (lines 102 and 106): `0x3600000000000000000000000000000000000000` on Arc mainnet and on Arc testnet. The environment variable `USDC` must equal the pin. Fixed in the receiver factory for life. | `balanceOf`, `transfer`, `decimals` (deploy only). | Six decimals. `transfer` returns a bool. On Arc the coin and USDC are one balance. USDC can refuse a transfer to or from a blocked address; a sweep then reverts and the money waits. |
| Circle Gateway wallet | Pinned in the same script (lines 103 and 107): mainnet `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE`, testnet `0x0077777d7EBA4688BDeF3E311b846F25870A19B9`. `GATEWAY_WALLET` must equal the pin. | `availableBalance`, `initiateWithdrawal`, `withdraw` (`src/interfaces/IGatewayWallet.sol`), `domain()` (deploy only). | `withdraw(usdc)` pays the caller its withdrawing balance once the Gateway's wait is over. Circle can change this contract's code; each receiving contract keeps its address for life. |
| Circle Gateway minter | Pinned in the same script (lines 104 and 108): mainnet `0x2222222d7164433c4C09B0b0D809a9b52C04C205`, testnet `0x0022222ABE238Cc2C7Bb1f21003F0a260052475B`. `GATEWAY_MINTER` must equal the pin. | Never called. Its address is compared in `AgentReceiver.check`. | It pays an approved request to the request's recipient. |
| Circle's Gateway service (off chain) | None. | It calls `AgentReceiver.isValidSignature`. | It asks once, on a recent block, and uses a request once. Its signing domain is `{name: "GatewayWallet", version: "1"}` with no chain id and no verifying contract (`src/libraries/GatewayBurnIntent.sol`); the chain is bound inside the message, by the two domain fields and the two contract fields. The Gateway domain number is pinned as 26 for both chains (`script/DeployTreasury.s.sol` lines 105 and 109). `GATEWAY_DOMAIN` must equal the pin, and the script also checks it against the wallet's `domain()` (lines 253-256). |
| The company's Safe and its rule layer (Zodiac Roles v2.1.1) | No address in this repository. Set up per company, outside these contracts. | The record calls `avatar()` on its caller (selector `0x5aef7de6`). The rule layer calls `TreasuryRecord.check` (selector `0xb0acb980`). Both selectors are pinned in `test/TreasurySurface.t.sol` lines 239-248. | The rule layer enforces amount, payee, token and who pays. Its avatar and its target are both the treasury Safe. It treats a `false` from `check` as a refusal. |
| OpenZeppelin Contracts and Contracts Upgradeable v5.1.0 | Installed by tag into `lib/`. | `Ownable2Step`, `AccessControlDefaultAdminRules`, `EIP712`, `ECDSA`, `SignatureChecker`, `ERC1967Proxy`, `ERC1967Utils`, `UUPSUpgradeable`, `Initializable`, `ReentrancyGuardUpgradeable`, `SafeERC20`, `Create2`. | They behave as documented for 5.1.0. `DeployMinimal` checks that the factory's `proxyInitCodeHash` matches this repository's `ERC1967Proxy`. |
| Arc | None. | The chain itself. | Osaka rules. One transaction is capped at 2^24 gas. A call passes on all but a 64th of the gas left. Contracts are compiled for `paris` (no PUSH0). |

A guardian or an agent key may be a plain key, a contract account, or a key with EIP-7702 delegated code. For a key with code, the rule tries the key's own ECDSA signature first, then asks the code.

## 5. Intended invariants

Each line is one statement a test can check, then the functions that carry it.

### 5.1 Legal body and factory

1. A body is created only by the factory's owner, and only with the identity owner's link signature and the guardian's adoption signature. `LegalBodyFactory.createLegalBody` (491), `_useAdoption` (1324).
2. One link signature creates at most one body, and one adoption is used at most once. CREATE2 salt in `createLegalBody`; `adoptionUsed` in `_useAdoption`.
3. An adoption is refused when it is older than 7 days, dated in the future, names a withdrawn version, names a version other than 1 published less than 7 days ago, or names an agent key that is zero or the guardian. `_useAdoption` (1324-1346).
4. An amendment executes only if the guardian approved that exact hash, it is the one scheduled last, it was not cancelled, and the time is within `[executableAt, executableAt + 30 days]`; it executes at most once. `scheduleOperatingAgreementUpdate` (608), `cancelOperatingAgreementUpdate` (638), `executeOperatingAgreementUpdate` (668).
5. A body's code changes only through `LegalBodyFactory._applyVersion` (1370): at creation, to the version the guardian adopted, or later, to a strictly newer, not withdrawn version the guardian approved, after the body's delay. `scheduleLegalBodyUpgrade` (746), `executeLegalBodyUpgrade` (813), `LegalBody.upgradeToAndCall` (278), `_authorizeUpgrade` (318).
6. After every version move, the body's `initializedVersion()` equals the version's number, its `guardian()` equals the factory's record, and its `agentId()`, `operatingAgreementHash()` and `status()` read the same word as before the move; otherwise the move reverts, with `MigrationNumberMismatch` for the number and `VersionBrokeBody` for the rest. So a version's one-time step cannot change a body's status. The status is compared with the word it had before, not with Active: a body moves in any status. A read that already failed before the move is not compared; the guardian always is. `_applyVersion` (1370-1400), `_stillReads` (1554).
7. The implementation at a version's address must be the code that was published: a changed codehash is refused. `_applyVersion` (`VersionCodeChanged`, line 1373), `_requireLockedImplementation` (1583).
8. The guardian in the factory's record changes only in `_completeGuardianChange` (1410), and after it the body names the same guardian, or the whole step reverts. `executeGuardianChange` (921), `LegalBody.setGuardian` (196).
9. A change of guardian completes only after its wait: at least 14 days, or the body's delay if longer, for a change both wallets approved; 30 days for a recovery. `_recordGuardianChange` (1468), `scheduleGuardianRecovery` (1023).
10. A new guardian is never the zero address, the current guardian, the factory, the factory's owner or the body. Checked when scheduled and again when executed. `_checkNewGuardian` (1514).
11. A completed change of guardian voids what the old wallet approved through the factory and did not finish: all four nonces move on, and the pending amendment, the pending upgrade and the recovery wallet are cleared. `_completeGuardianChange` (1410-1440).
12. A change of guardian does not complete if the body's operating agreement fingerprint moved since it was scheduled. `executeGuardianChange` (`AgreementChanged`, line 929).
13. Only the guardian dissolves or sweeps a body; the registrar cannot. `LegalBody.initiateDissolution` (211), `finalizeDissolution` (232), `sweep` (246), `sweepNative` (259).
14. `Dissolved` is final: no function changes a body's status once it is `Dissolved`. `LegalBody.cancelDissolution` (222) and `finalizeDissolution` (232) both require `WindingDown`.
15. On a body, registrar and guardian are never the same address. `LegalBody.initialize` (`RolesMustDiffer`), `_checkNewGuardian`.
16. A body cannot be initialized twice, and the logic contract cannot be initialized at all. `LegalBody.initialize` (123), the constructor's `_disableInitializers`.
17. The factory's owner can change what the factory says about an existing body only by `disavowLegalBody`, only within 14 days of the body's creation, and that changes only the answers of `isLegalBody` and `linkedLegalBody`. `disavowLegalBody` (1170).
18. `linkedLegalBody(agentId)` answers a body only when the identity's pointer is the exact 96-byte encoding for this chain, the body was created here and not taken back, its `agentId()` matches, it is Active, its `registrar()` is this factory, and the identity's current owner is the recorded one. It does not revert on anything the identity owner can write. `linkedLegalBody` (1253-1290).
19. A re-link changes the recorded identity owner only, and needs the approval of both the identity's current owner and the guardian. `relink` (1120).
20. `renounceOwnership` reverts on the factory and on `CompanyRecord`.

### 5.2 Controller

21. The controller relays a call only when the caller holds the role of that selector or `WILDCARD_ROLE`, the selector is not zero, a pinned selector goes to its pinned target, and the target has code. `NoviController.fallback` (153-183), `_requireRelayableSelector` (199).
22. The controller never holds a role on itself. `_grantRole` (207, `SelfRoleForbidden`).
23. The controller never takes or forwards the chain's coin: its `fallback` is not payable and it has no `receive`.
24. A `BreakGlassOneShot` relays at most once, and when `execute()` returns it holds neither its selector role nor the wildcard. `BreakGlassOneShot.execute` (80-98).

### 5.3 Treasury record and text store

25. Every write to a body's lines in the record needs the approval of the guardian the factory records at that moment, uses up one `recordNonce`, and adds one to the body's `thread`. So `recordNonce[body]` equals the body's thread count. `setTreasury` (231), `setAgentKey` (308), `setGrant` (360), `removeGrant` (414).
26. `treasuryOf(body)` is not zero only when the guardian named that address and that address accepted the body by its own call. `treasuryOf` (281), `acceptLegalBody` (264).
27. The treasury a guardian names is never the guardian, the body, the factory or the record; the agent key is never the guardian, the body or the record. `setTreasury`, `setAgentKey`.
28. `check` only reads, and answers yes only when all five hold: the grant under `extra` is in force; the body's `status()` reads Active; the caller's `avatar()` is `treasuryOf(body)`; the guardian is not that Safe; the agent key, if one is named, is not the guardian. `check` (609-656).
29. `check` answers no, and does not revert, whatever the caller's `avatar()` and the body's `status()` answer or do, short of running out of gas. `check`, `_readWord` (888).
30. `check` says nothing about amount, payee, token or payer. It does not read its six payment arguments. This is by design and is stated so that no test expects otherwise.
31. `checkAct` answers yes only when: the grant is in force; the factory's `linkedLegalBody` for the body's `agentId()` answers that body; the body has an agent key; that key is not the guardian; and the signature is that key's over `Act(legalBody, grant, text, act)` for the grant's text in force now. `checkAct` (732-785), `actDigest` (801).
32. `checkAct` never takes its caller as the key's approval: an empty signature is not a yes. `checkAct`, `SignatureRule.tryIsValid`.
33. A removed grant is never in force again and is never changed. `removeGrant` (414), `setGrant` (`GrantIsRemoved`).
34. A new grant never overwrites another grant. `setGrant` (`GrantIdTaken`).
35. A grant's text is always a text the store holds. `setGrant` (`TextNotPublished`).
36. A published text never changes and is never removed, and no account can touch another account's draft. `TextStore.publish` (61), `stagePart` (78), `publishStaged` (96).
37. The record has no owner and no function that moves a token. `test/TreasurySurface.t.sol` (`test_treasuryRecord_hasNoOwnerAndNoTokenFunction`, `test_treasuryRecord_stateChangingFunctionsAreExactlyThese`).

### 5.4 Receiving contract

38. Every token and every coin that leaves an `AgentReceiver` by its own transfer goes to `record.treasuryOf(legalBody)`, read at that moment. `sweep` (233), `sweepToken` (254), `finishExit` (287), `_sweepUsdc` (308).
39. When the record names no treasury, nothing leaves: `sweep`, `sweepToken` and `finishExit` revert `NoTreasury`, and `check` answers `NO_TREASURY`. `_treasury` (301), `check` (188).
40. `isValidSignature` answers the ERC-1271 yes only for a Gateway request that: hashes to `hash`; has version 1; leaves from and arrives on this chain's Gateway domain; names the Gateway wallet and minter; is USDC in and out; draws on this contract's balance; pays the treasury; names this contract as signer; names no caller; carries no hook data; has a fee ceiling of at most a tenth of its amount; moves at least 0.50 USDC; and carries the signature of the agent key or of the guardian over `hash`. `isValidSignature` (166), `check` (188-214).
41. Only the agent key or the guardian can start the slow exit. `startExit` (273, `NotAgentOrGuardian`).
42. A receiving contract has no storage and exactly four state-changing functions plus `receive`. `test/TreasurySurface.t.sol` (`test_receiver_stateChangingFunctionsAreExactlyThese`).
43. A body has at most one receiving contract from the factory, at the address `receiverOf(body)` gives before and after its creation, and only the recorded guardian creates it. `AgentReceiverFactory.create` (80), `receiverOf` (93).

### 5.5 Company record

44. A company's line is written only by that address itself. `CompanyRecord.setCompany`, `confirmCompany`.
45. A confirmation is written only by the confirmer or the owner, only for the details the company wrote, never more than 400 days ahead, and never by a confirmer from its voided time on. `setConfirmation`.
46. `isConfirmed` is false once the company changes its details, once the date passes, or when the confirmation was made at or after the confirmer's voided time. `isConfirmed`.

### 5.6 Treasury deploy script

The first version of this page listed these two as limitations (items 58 and 59). The script now enforces them. What remains is in 6.7.

47. `DeployTreasury.run` sends nothing unless all of these hold: the connected chain is Arc mainnet or Arc testnet; `USDC`, `GATEWAY_WALLET`, `GATEWAY_MINTER` and `GATEWAY_DOMAIN` are the values pinned in the script for that chain; the factory's identity registry is the one pinned for that chain; and the factory's owner is a contract that pins `createLegalBody` to that factory. `run` (146-178), `_requirePinned` (302-310), `_requireDeployMinimalShape` (319-331), tested in `test/DeployTreasury.t.sol`.
48. Each of the three contracts holds the inputs it was given, or the script reverts: in the local simulation, before anything is sent (`deploy`, 213-268), and again on chain when `verify` is called (187-206). `_requirePostConditions` (338-377).

Two statements we do not claim, so that no test is written for them:

- "A guardian can be replaced and no address changes." This holds only for a swap of owners inside the guardian's Safe. A change of guardian through the factory changes the address every contract reads. See 6.2.
- "`check` covers the payment." It covers the grant, the body's status, the naming of the treasury and the two guardian rules. Amount, payee and payer belong to the Safe's rule layer.

## 6. Known and accepted limitations

Each item is what the code does, and why that is intended. A finding that restates one of these is expected.

### 6.1 Keys we hold

1. The controller admin can grant any selector, or the wildcard, to any address, and set or clear a pin, at once. The delay on the admin role slows only a change of the admin itself. This is the design of the relay: the admin is a cold key.
2. The admin can therefore grant the factory's `transferOwnership` selector and move the factory's ownership for good. What the new owner gains is the four owner functions of 3.1, no more.
3. A selector can be granted at run time without a pin. `setBoundTarget` makes no code check on the target, and zero unpins. Pins are a tightening tool, and the deploy sets the ones that matter in the constructor.
4. The factory's owner creates bodies, and publishes and withdraws versions. A body moves to a version only with its guardian's approval and a wait, or at creation on a version the adoption names and that is at least 7 days old. `_requireLockedImplementation` guards against publishing a version by mistake. It does not guard against the publishing key.
5. In a body's first 14 days the owner can take it back, with a public reason of 1 to 512 bytes. The body and every right of its guardian stay. A body taken back still passes `_requireCreatedHere` (1523), keeps every write in the treasury record, and still pays from its own treasury.
6. The confirmer key writes company confirmations. No money rule reads them. `TreasuryRecord` does not read `CompanyRecord`.
7. `BreakGlassOneShot.execute` does not revert when the relayed call fails: it reports `ok` and the revert data in its event, so that the roles are given back either way. If the whole transaction runs out of gas, nothing is given back and the grant stands, like any reverted transaction. The helper's `admin` is whoever deployed it, not the controller's admin. Its constructor reads the selector with `mload` into a `bytes4` (line 55), which keeps the first four bytes.

### 6.2 The guardian's powers

8. The guardian sweeps everything a body holds, to any address, in any status. The body is not a vault, and whatever reaches it belongs to the company.
9. A stolen guardian key can capture a body if the real guardian lets the whole wait pass (14 days or more) without cancelling. Completing a change needs the thief's new wallet too, which the thief has.
10. A lost guardian key is cured only if a recovery wallet was named before. The recovery wallet shares the guardian nonce. A stolen guardian key can remove the recovery wallet at once.
11. A change of guardian through the factory changes the address that every contract reads. Three things follow, all intended:
    - `TreasuryRecord` clears nothing. The treasury named before stays named, `hasAccepted` stays, the agent key and the grants stay. The new guardian changes what it wants to change (`src/TreasuryRecord.sol` lines 261-263).
    - `CompanyRecord` keys its lines by guardian address. After the change, `confirmationOf(legalBody)` reads the new guardian's line, which is empty until the new guardian writes it and it is confirmed.
    - The treasury Safe is not recovered by the change. Who owns that Safe is the Safe's own business.
12. A swap of owners inside the guardian's Safe changes no address and voids nothing. What a thief planted before the swap stays in force: a recovery wallet, a pending guardian change, a treasury naming, an agent key, grants, a dissolution. The new owners must read and clear them.
13. The agent's own key can be made guardian by a guardian change. `check` and `checkAct` then answer `AGENT_IS_GUARDIAN` and refuse, until the guardian names another agent key.
14. A guardian that is a contract with no signing (no ERC-1271) approves by its own call only. It cannot adopt at creation, where a signature is required, and two such wallets cannot hand a body over to each other.
15. The guardian amends without us. The factory checks no content: an amendment is a 32-byte fingerprint.
16. `setTreasury` and `setAgentKey` take effect at once, with no wait. A naming alone moves nothing: the treasury must also accept.
17. A newly scheduled amendment, upgrade or guardian change replaces the pending one of its kind, and no cancel event is emitted for the one replaced. The schedule event of the new one is the signal. A recovery that replaces a lapsed change does the same.
18. Pending entries that lapsed stay in storage, with no event, until replaced or cleared. A reader checks `executableAt + EXECUTION_WINDOW`.
19. Amendments need an Active body. A version move can be scheduled and executed in any status.

### 6.3 What an answer does not say

20. A yes from `checkAct` does not say when the key signed. The signature carries no date and no nonce. It binds the body, the grant and the fingerprint of the grant's text. The asker puts an expiry and a number inside `act`.
21. A yes from `checkAct` does not say the act is within the grant's words. The asker compares them.
22. A signature checks out again whenever the same text is in force again under the same key: after a pause, after an end and a new start. Removing the grant ends it for good.
23. `checkAct` can revert: `InsufficientGas` (lines 747 and 757) when a read failed and the gas left is under a 63rd of the gas before it, `AgentKeyDidNotAnswer` (780) when an agent key contract's call fails, and plain out of gas. Anything but a yes means "not proven".
24. A yes from `check` speaks only of the Safe its caller names as `avatar()`. Any contract can name any Safe. This is harmless: `check` can only refuse, and only the rule layer turned on on a Safe can move that Safe's money.
25. `check` does not look at who pays. The agent key lives in three places: the adoption event at creation, `agentKeyOf` in the record, and the member of the agent's role on the Safe. `setAgentKey` alone does not stop the old key from paying: the Safe's role must be changed too.
26. `check` does not read `isLegalBody` or the identity link. A body taken back, or whose identity moved, still pays from its own treasury.
27. `check` runs out of gas when given very little. The rule layer then sees a failed call. Our test asks it through a caller whose `avatar()` burns all the gas it is given: from 20,000 gas up `check` answers no, and below that it answers no or fails with no data (`test_check_burningAvatarAtEveryGasAmount` in `test/TreasuryRecordCheck.t.sol`). Measured with solc 0.8.38 and warm slots, `check` runs out of gas at every amount up to 18,352 gas and answers no at every amount above it (17,511 with solc 0.8.24). Accounts it finds cold raise that edge.
28. The chain does not judge whether a grant's new text is wider or narrower than the one before.
29. An adoption proves a wallet, not a person.
30. `CompanyRecord.confirmationOf` does not read the body's status. It can answer valid for a body that is winding down or dissolved, while the factory still counts it.

### 6.4 Receiving contract and Circle

31. Anyone can call `sweep`, `sweepToken` and `finishExit`. They pay only the treasury.
32. A Gateway request is approved with a fee ceiling of up to a tenth of its amount, and only from 0.50 USDC. The fee goes to Circle. The agent key or the guardian chooses the ceiling within that cap.
33. The fast road depends on Circle's service. The slow road (`startExit`, then `finishExit`) needs no Circle service.
34. `AgentReceiver.check` reads no block height. The request's `maxBlockHeight` enters the digest only. We assume Circle asks once on a recent block. A request already checked is honoured by Circle even if the treasury changes a moment later.
35. The agent key or the guardian can delay earnings held at the Gateway by calling `startExit` again: each call starts the Gateway's wait over. No stranger can.
36. A failed send of the coin does not fail `sweep`. The coin stays and the USDC still moves. A treasury that burns the gas it is passed can make its own `sweep` run out of gas; `sweepToken(usdc)` makes no call to the treasury and still moves the USDC.
37. On Arc the coin and USDC are one balance, so the coin step of `sweep` moves at most dust.
38. `Swept` for a token other than USDC shows only what that token's contract answered. Anyone can name any contract as `token`.
39. A Gateway balance in a token other than USDC, and NFTs sent to a receiving contract, have no way out.
40. The code is a body's receiving contract only at `AgentReceiverFactory.receiverOf(legalBody)`. A copy created by another account reads whatever that account names. The address is computed with CREATE2 from the factory's address, the body's address and `AgentReceiver`'s creation code (`src/AgentReceiverFactory.sol` line 95). That code ends with the compiler's metadata, which changes with the source text. So a factory built from another text of `AgentReceiver.sol`, or of a file it imports (`AgentReceiverFactory.sol` is one of them), a comment included, or with another compiler setting, computes other receiving addresses for every body. A deployed factory keeps the code it was built with. After the freeze these files do not change, and an address published from one build holds only for a factory of that build.
41. A Gateway credit on another chain is out of reach of a receiving contract on Arc.
42. `finishExit` assumes that the Gateway wallet's `withdraw(usdc)` pays the caller. The repository's tests use a mock wallet (`test/mocks/MockGatewayWallet.sol`).
43. A USDC transfer that USDC itself refuses makes the sweep revert. The money waits in the receiving contract.

### 6.5 Dependencies and frozen code

44. The factory depends on an ERC-8004 registry that others can upgrade. See section 4 for what fails if it does.
45. The identity's owner can replace the agent wallet in the registry. That is why the record keeps its own agent key, named by the guardian.
46. A hostile later version of the body's code could make `linkedLegalBody` costly, by burning gas or by a long answer that is copied (`_readWord`, 1546). A contract that calls it passes a gas limit of its own.
47. The factory, the record, the company record, the receiver factory and every receiving contract cannot be upgraded. Only a legal body can, by the rules of 5.1.
48. After a version move the factory checks the initialisation number, the guardian, the agent, the fingerprint and, since this round, the status (invariant 6: the status half of this item moved there). It still does not read `registrar()` or the delay (`src/LegalBodyFactory.sol` lines 1367-1369). A faulty published version could hand a body to another registrar, which would strand it, or change its delay. The status check compares one word before the move with one word after it, no more. It does not stop a version whose other functions change the status later, which would stop every payment (`check` fails closed) and unlink the body. It cannot see a version that renumbers the statuses (item 49). A status read that already failed before the move is not compared. At creation on a later version, `createLegalBody` also checks Active and registrar (`VersionBrokeBody`, line 532).
49. A later version must be built on `LegalBody`. Its one-time step must never change the agent number, the fingerprint or the body's status (`src/interfaces/ILegalBodyVersion.sol` lines 19-21); the factory refuses a move that does (invariant 6). A later version may add a status after the three that exist. It must never renumber them: `linkedLegalBody`, the creation check and `TreasuryRecord.check` read the status as one word and take Active as a fixed word (`src/LegalBodyFactory.sol` lines 1362-1366, `src/interfaces/ILegalBodyVersion.sol` lines 10-12). No code checks the numbering: a renumbered status reads the same word before and after the move. `LegalBody` has no `virtual` function, so a version that inherits it cannot replace the upgrade lock.
50. Constructor inputs are checked for zero in the contracts. Code and shape are checked in the deploy scripts. USDC is asked for its decimals and not for code, since Arc's USDC may be a system address; `DeployTreasury.run` also requires the address pinned for the chain.

### 6.6 Size, time, history

51. A text holds at most 16 parts of 8,192 bytes, 131,072 bytes. The comment in `src/TextStore.sol` (lines 29-34) gives about 13.5 million gas to seal the longest text and 14.9 million to read it back, under the cap of 16,777,216. Measured with solc 0.8.38, the figures are 13,509,860 and 14,872,316 (`test_gas_sealOfSixteenFullParts` in `test/TextStore.t.sol` logs both). They were measured before the status check landed in the factory, which does not touch the store. No in-scope contract reads a text on chain.
52. The store is open to anyone and keeps every text for good. Texts are public.
53. A grant's history is by second, not by block. Two texts recorded in one second both stay in the list, and the later one is the text of that second. A text replaced while it still waited is kept only in its event.
54. A grant's id is 12 bytes of a hash. Another body's grant lands on a taken id only after about 2^96 tries, and `GrantIdTaken` then refuses it.
55. Every wait reads the block's time. Signature deadlines are at most 24 hours ahead. The factory accepts a body delay of 48 hours to 30 days.
56. Tokens sent by mistake to the record, the company record, the factory or the controller are lost. None has a function that moves a token.
57. Events not to take at face value: `Swept` for any token (item 38); `LegalBodyAccepted` and `AcceptanceWithdrawn`, which any caller can emit for any body; for a body created on a later version, `LegalBodyUpgraded` (line 1399) comes before `LegalBodyCreated` (line 536) in the same transaction. Signature bytes in events are not identifiers.

### 6.7 Deploy scripts

58. `DeployTreasury.run` now pins USDC, the Gateway wallet, the Gateway minter and the Gateway domain for Arc mainnet and Arc testnet, and refuses every other chain (invariant 47). Four things stay with the operator:
    - The factory. The shape check proves a factory on the pinned registry whose owner is a contract that pins `createLegalBody` to it. It does not tell our factory from another one `DeployMinimal` created, by us or by anyone, nor from a contract written to answer these reads (`script/DeployTreasury.s.sol` lines 312-318). The operator compares `LEGAL_BODY_FACTORY` with the addresses file.
    - `COMPANY_RECORD_OWNER` and `COMPANY_RECORD_CONFIRMER`. They come from the environment and are not pinned. The script refuses a zero owner and a confirmer that is the owner, no more.
    - The pins themselves. The script's comment says they come from Circle's published pages and were read on both chains on 24 December 2026 (lines 46-55). The contracts keep them for life.
    - `deploy(...)` called on its own. It makes no check of the pins, so that a test can drive it with stand-ins on a local chain. There it checks shape only: the factory has code and answers `bodyRecord(address(0))` and `isLegalBody(address(0))` as ours does; the Gateway contracts have code; USDC, wallet and minter differ; `decimals()` is 6; the wallet's `domain()` equals the domain given. Any 6-decimal token passes as USDC there.
59. `DeployTreasury.run` now broadcasts from `DEPLOYER` (line 166), and the script has a read-back `verify` function, like `DeployMinimal` (invariant 48). What stays: the script names the account, not the key, and forge must hold that key (for example with `--account` or `--ledger`). The post-conditions of `run` hold in the local simulation, before anything is sent. The check of what is on chain is `verify` (lines 187-206), a second call the operator makes after the broadcast, with the three addresses and the same environment values. Nothing forces that call. `verify` reads the three contracts through their getters. It does not compare the code at those addresses with this build.
60. On another EVM chain, the key that broadcast `DeployTreasury` could put code of its own at the same `AgentReceiverFactory` address (same deployer, same nonce), and so at each receiving address there. `run` refuses every chain but Arc, which does not bind the key. On Arc this changes nothing. Money sent to a receiving address on another chain is not covered by these contracts.

### 6.8 For the mutation report

Our own mutation run was made on these sources on 26 December 2026, with solc 0.8.38 and every test but the eleven written after it (item 64). It used the mutators of Slither 0.11.6 and three of our own (comparison operators, starting values, the removal of one modifier), and ran each mutant against the suites of its file (7.4). Of 5,419 mutants, 1,771 did not compile, 3,293 were caught and 355 were not. No mutant timed out and none was lost. We read each of the 355. The items below say what a mutation report on this code should expect.

61. Two mutants in `src/LegalBody.sol` are equivalent: removing `onlyRegistrar` at line 283 (`upgradeToAndCall`) or at line 318 (`_authorizeUpgrade`). Each check alone still refuses every caller but the registrar. Both survived in our run.
62. The constant 63 in `TreasuryRecord.checkAct` (lines 747 and 757) is near-equivalent under small changes. It separates "the callee ran out of gas" from "the callee refused", and a neighbouring number gives the same answer in almost every run. Our tool changes a number only where a loop counter starts, so it did not move 63. It changed the operators around it, and caught every change but one: `<` into `<=` on both lines, which differs only when the gas left equals a 63rd of the gas before, to the unit.
63. One mutant in `src/LegalBody.sol` is harmless: removing `__ReentrancyGuard_init()` at line 134 (`initialize`). The guard of OpenZeppelin 5.1.0 refuses only when its slot holds the value for "entered", so an unset slot passes like a set one, and the first sweep sets it. Only the raw slot before that sweep, and that sweep's gas, differ. It survived in our run.
64. A comparison turned from `!=` or `==` into `<`, `<=`, `>` or `>=` is caught only by a test with a wrong value on the side the mutant lets through. Every mutant of `AgentReceiver.sol` moves the receiving addresses (item 40), and every mutant of `LegalBodyFactory.sol` changes the code hash of the version mocks in `test/mocks/LegalBodyVersions.sol`, which import it, so with a test on one side only the result would turn on the order of two values that change with every build. The comparisons of this kind at `src/AgentReceiver.sol` lines 202 and 206 and `src/LegalBodyFactory.sol` line 1373 have tests on both sides, and every mutant of them was caught. Twelve mutants survived in our run because a check was proven from one side only, or, in `SignatureRule`, only through callers that never pass the zero address: `src/libraries/SignatureRule.sol` lines 22 and 42, `src/BreakGlassOneShot.sol` line 81, `src/LegalBody.sol` line 233, `src/LegalBodyFactory.sol` lines 531, 1036, 1269 (two) and 1438, and `src/TreasuryRecord.sol` lines 239, 524 and 652. Eleven tests written after the run close them (section 9, item 5). Each was checked by putting its mutant in the contract by hand: the test fails with it and passes without it.
65. Nine mutants cut a stored time or block number from 64 bits to 32 (Slither's SBR). They survive because no test runs to the day it would matter: 7 February 2106 for a time, block 4,294,967,296 for a block number (around the year 2095, at Arc's half a second a block). Times: `src/CompanyRecord.sol` line 231 and `src/LegalBodyFactory.sol` lines 518, 625, 768, 1053, 1298 and 1476. Block numbers: `src/LegalBody.sol` line 349 and `src/LegalBodyFactory.sol` line 526. We accept this limit. At line 768 the mutant also cuts the version number, which alone would change nothing: `_addVersion` keeps every version within 32 bits (line 1308).
66. Sixteen mutants do not matter. They differ only in gas, in a case the system never meets, or past a far limit:
    - Gas only: a `storage` reference that is only read becomes `memory` (`src/CompanyRecord.sol` line 209, `src/TextStore.sol` line 142, `src/TreasuryRecord.sol` line 832); `<` becomes `<=` against a 63rd of the gas (`src/TreasuryRecord.sol` lines 747 and 757, item 62); the second `gasBefore = gasleft()` of `checkAct` is removed (line 753), which moves the line between a failed read and too little gas by about a hundred gas, towards `InsufficientGas`.
    - Never met: `answer.length == 32` becomes `<= 32` or `>= 32` (`src/TreasuryRecord.sol` line 756), which differs only for a factory answer that is not one word, while the record's factory is ours and fixed at deploy; `pointer.length != POINTER_LENGTH` becomes `>` (`src/LegalBodyFactory.sol` line 1260), so a shorter pointer is read as if padded with zeros, and it links only to the body the full pointer names, after every later check; `identityOwner == address(0)` becomes `< address(0)` (line 1275), seen only with a registry whose `ownerOf` answers zero instead of reverting; the factory's private copy of the signature rule, `err == NoError` into `>=` (line 1622), whose callers all pass a signer they checked is not zero, while `test/SignatureRule.t.sol` pins the library it repeats; and item 63.
    - Far limits: the bound on the number of versions (`src/LegalBodyFactory.sol` line 1308: the `assert` with `!=`, with `<`, or with `uint16`) and the stored version number (line 1379, `uint16`) differ only from the 65,536th or the 4,294,967,295th published version.
67. The other 318 are equivalent: no test can tell them from the original. Most are of a few kinds: a comparison with zero on an unsigned value (`== 0` into `<= 0`, `!= 0` into `> 0`, and back); a loop's `i < n` into `i != n`; a loop counter's `= 0` removed; a `storage` struct that is only read made `memory`; a constant made `immutable`, or narrower with the same value; a check made twice (item 61).
68. What our run does not show: fuzz and invariant tests ran short (64 and 16 runs, fixed seed); a mutant of a legal body file ran against the legal body suites only, not against the treasury suites; Slither's function-header mutator (340 mutants) never compiles, and its comment-out and replace-by-revert mutators did not compile in 761 and 442 cases. 350 of the caught mutants were caught first by a failing `setUp()`, not by a test body, most of them in `src/libraries/ControllerSelectors.sol` (79 of 85). A tool that counts such a mutant as survived will report more survivors there (see 7.4).

### 6.9 For a static analysis report

We ran Slither 0.11.6 on these sources. It reports 85 findings whose first element is in an in-scope file, and one more, `pragma`, through a later element. Each row answers one detector, for every finding it made.

| Detector (impact, count) | Where | Answer |
|---|---|---|
| `arbitrary-send-eth` (High, 1) | `AgentReceiver.sweep`, line 238 | The coin goes to `treasury`, which is `record.treasuryOf(legalBody)` (`_treasury`, line 301): the Safe the guardian named and that accepted the body by its own call. No caller chooses it. Invariant 38. |
| `reentrancy-balance` (High, 1) | `AgentReceiver._sweepUsdc`, lines 309-310 | It reads its USDC balance and sends exactly that, to the treasury, by USDC's own `transfer`. USDC makes no call back, so no other code runs between the read and the transfer. |
| `incorrect-equality` (Medium, 7) | `LegalBodyFactory` lines 642, 779, 816, 1539, 1548, 1561, 1622 | Each compares a stored marker or a decoded word with an exact value: no pending entry (`== 0`), the status word Active, an answer of exactly one word, the word read before a version move, the `NoError` of `tryRecover`. None compares a balance or a time. Exact equality is meant. |
| `reentrancy-no-eth` (Medium, 1) | `LegalBodyFactory.publishVersion`, lines 713-718 | The external calls are the probe of `_requireLockedImplementation` (line 1583) on the implementation being published: `registrar()`, an `initialize` that must revert, `proxiableUUID()`. Only the factory's owner publishes. A call back from the candidate reaches only what any caller reaches: every owner function needs the controller, and every change to a body needs its guardian. |
| `unused-return` (Medium, 7) | `bodyRecord` in `AgentReceiver` line 316, `AgentReceiverFactory` line 81, `CompanyRecord` line 222, `TreasuryRecord` line 868; `ECDSA.tryRecover` in `LegalBodyFactory` line 1621, `SignatureRule` lines 21 and 41 | `bodyRecord` returns the guardian, the delay and the version, and these callers need the guardian alone. The third value of `tryRecover` is the detail of an error (a length or an `s`); the kind of error is enough. |
| `calls-loop` (Low, 1) | `LegalBody.sweep`, line 249 | The guardian's own sweep, over the tokens the guardian lists. A token that reverts makes that sweep revert, and the guardian sweeps again without it. No one else can call it. |
| `missing-zero-check` (Low, 4) | Constructors of `AgentReceiver` (line 145), `BreakGlassOneShot` (line 50) and `CompanyRecord` (line 101); `CompanyRecord.setConfirmer` (line 170) | `AgentReceiverFactory.create` makes a receiving contract only for an address with a recorded guardian, never zero, and a copy made by anyone else is not a body's receiving contract (item 40). A helper with a zero target is refused by the controller, which relays only to code (`TargetNotContract`), and it reports `ok` false (item 7). A zero confirmer is allowed on purpose: there is none, and the owner alone confirms. |
| `reentrancy-benign` (Low, 2) and `reentrancy-events` (Low, 10) | `LegalBodyFactory.createLegalBody`, `publishVersion`, `scheduleOperatingAgreementUpdate`, `_applyVersion`, `_completeGuardianChange`; `AgentReceiver.sweep`, `startExit`, `finishExit`, `_sweepUsdc`; `BreakGlassOneShot.execute` | The calls go to our own new proxy and the code the owner published, to a body this factory created, to USDC, to Circle's Gateway wallet, to the treasury, or to the controller. `_applyVersion` compares the body's reads after the move, and `_completeGuardianChange` reads the guardian back after `setGuardian`. A call back could at most change the order of events; the money paths pay only the treasury. |
| `timestamp` (Low, 36) | 36 functions of `LegalBodyFactory`, `LegalBody`, `TreasuryRecord`, `CompanyRecord` and `NoviController` | Every wait, deadline and grant date reads the block's time on purpose (item 55). The waits are 48 hours or more, and signature deadlines are at most 24 hours ahead. A grant's dates are by the second (item 53), so the block's time decides a grant that starts or ends in that second, as intended. Many of the lines named compare no time at all: the detector marks the whole function. |
| `assembly` (Informational, 4) | `BreakGlassOneShot` constructor (lines 53-56), `LegalBodyFactory.linkedLegalBody` (lines 1264-1268), `NoviController.fallback` (lines 176-178 and 180-182), `TreasuryRecord._readWord` (lines 890-894) | Small and read: the first four bytes of the payload as the selector (item 7); the three words of a pointer whose length was checked just before; the relayed call's return or revert data passed back as it is; and one word of a call's answer, read only when the answer is exactly one word, so a long answer is never copied. |
| `low-level-calls` (Informational, 7) | `AgentReceiver.sweep` (line 238), `BreakGlassOneShot.execute` (line 90), `LegalBody.sweepNative` (line 263), `LegalBodyFactory._readWord` (line 1547), `NoviController.fallback` (line 174), `TreasuryRecord.checkAct` (lines 754-755), `SignatureRule.tryIsValid` (lines 44-45) | Each is meant, and each result is read: the coin to the treasury, whose failure does not stop the USDC (item 36); the relay that reports `ok` (item 7); the guardian's coin sweep, which reverts when the payee refuses; reads of a body that must not revert whatever the body does (invariant 18); the controller's relay; the factory read whose failure `checkAct` tells from a no (item 23); the ERC-1271 call whose failure `tryIsValid` tells from a no, which `checkAct` reports as `AgentKeyDidNotAnswer` (item 23). |
| `missing-inheritance` (Informational, 1) | `AgentReceiver` | It declares `isValidSignature(bytes32,bytes)` itself, so it answers on the ERC-1271 selector without inheriting the interface. |
| `unimplemented-functions` (Informational, 1) | `LegalBody` | Not so: `_authorizeUpgrade` is implemented at line 318. |
| `dead-code` (Informational, 1) | `LegalBody._authorizeUpgrade`, line 318 | Not so: OpenZeppelin's `upgradeToAndCall`, which `LegalBody.upgradeToAndCall` calls (line 286), calls it. |
| `too-many-digits` (Informational, 1) | `AgentReceiverFactory.receiverOf`, line 95 | The literal is `type(AgentReceiver).creationCode`, the compiler's bytecode. No number is written there. |
| `pragma` (Informational, 1) | Reported through an OpenZeppelin file | The in-scope files say `pragma solidity 0.8.38;`, OpenZeppelin `^0.8.20` and the out-of-scope files `^0.8.24`. One compiler, 0.8.38, builds them all (7.1). |

## 7. Build and test from a clean clone

### 7.1 Tools and settings

- Foundry `v1.5.1`, the version `.github/workflows/ci.yml` pins. The tests use `vm.cool`, `vm.snapshotState`, `vm.setEvmVersion`, `vm.getEvmVersion` and the EVM name `osaka`, so an older Foundry may not run them.
- Settings, all in `foundry.toml`: `solc = "0.8.38"`, `evm_version = "paris"`, optimizer on with 200 runs, `via_ir = true`, `extra_output = ["storageLayout"]`. Keep them.
- The in-scope sources, their interfaces and the two in-scope deploy scripts say `pragma solidity 0.8.38;`, so no other compiler version builds them. The out-of-scope files and the tests keep `^0.8.24` (`^0.8.4` under `src/ens/`).
- solc 0.8.38 warns that `error` and `at` will become keywords in a later version. The warnings come from OpenZeppelin's `ECDSA.sol` (a variable named `error`), from `src/CompanyRecord.sol` (an event field and a variable named `at`, lines 62 and 135) and from test files. They are expected and change nothing in the build.
- The Solidity project lists five known bugs for 0.8.38. Under these settings three can apply. Two need code we do not have: `NestedSubassemblyOffsetTruncation` needs `type(C).runtimeCode`, which no in-scope file uses (they use `creationCode` only), and `OverlappingRecursiveStorageStructCopyCorruptionViaIR` needs a struct in storage that contains itself, which no in-scope file declares. The third, `UnusedStoreEliminatorStaleOverlap` (low), depends on what the optimizer does with a write, not on a construct the source can be searched for; the tests run on the optimized code.
- `via_ir` makes a full build slow and heavy on memory.
- `lib/` is not in git and there are no submodules. Install by tag:

```bash
cd back
forge install foundry-rs/forge-std@v1.16.1 --no-git
forge install OpenZeppelin/openzeppelin-contracts@v5.1.0 --no-git
forge install OpenZeppelin/openzeppelin-contracts-upgradeable@v5.1.0 --no-git
forge build
forge test
```

- CI runs `forge build`, then `forge test -vv`, with 256 fuzz runs and 256 invariant runs when contract files changed, and 64 and 32 otherwise.
- Contract sizes, in runtime bytes, measured on our own builds with solc 0.8.38: `LegalBodyFactory` 22,156, which is 2,420 under the 24,576 limit; `TreasuryRecord` 12,714; `AgentReceiverFactory` 8,911; `AgentReceiver` 6,634; `LegalBody` 4,913; `NoviController` 4,682; `CompanyRecord` 3,074; `BreakGlassOneShot` 2,132. The factory is the one near the limit: a tool that adds much code to it may push it over.

### 7.2 Tests that need a network

A plain `forge test` needs no network and no key. These suites skip themselves unless an environment variable is set:

| Suite | Needs |
|---|---|
| `test/DeployMinimalFork.t.sol`, `test/IdentityRegistryFork.t.sol`, `test/LegalBodyFactoryFork.t.sol`, `test/NoviControllerFork.t.sol` | `ARC_TESTNET_RPC_URL`, and an EVM version with PUSH0. CI runs them with `forge test --match-contract "Fork"`, `FOUNDRY_EVM_VERSION=shanghai` and `FORK_TESTS_REQUIRED=true`. |
| `LegalBodyReleaseRehearsalTest` in `test/LegalBodyReleaseRehearsal.t.sol` | `REHEARSAL_RPC_URL`, `REHEARSAL_FACTORY`, `REHEARSAL_EXECUTOR`, and a candidate. The three `LegalBodyReleaseRehearsalLocal...` contracts in the same file run with no network. |

Leave `FORK_TESTS_REQUIRED` unset. When it is true and the RPC variable is missing, the fork suites fail on purpose.
`foundry.toml` names `${ARC_TESTNET_RPC_URL}` under `[rpc_endpoints]`; the plain test run does not use it.

### 7.3 Tests that read files

`foundry.toml` grants read access to `./out` and `./test/layout`. These tests read build output, so they need a finished `forge build` of the same sources, and they fail if `out/` is missing, stale or moved:

| Test file | Reads |
|---|---|
| `test/NoviController.t.sol` (line 164) | `out/NoviController.sol/NoviController.json` |
| `test/LegalBodyFactory.t.sol` (line 972) | `out/LegalBodyFactory.sol/LegalBodyFactory.json` |
| `test/TreasuryFuzz.t.sol` (line 215) | `out/TreasuryRecord.sol/TreasuryRecord.json` |
| `test/TreasurySurface.t.sol` (line 54) | `out/<name>.sol/<name>.json` for the treasury contracts |
| `test/LegalBodyUpgradeStorage.t.sol` (lines 36 and 92) | The storage layouts in the build artifacts, and `test/layout/LegalBody.v1.json` |

If the tool builds each mutant into another folder, these five files must still find the mutant's artifacts under `out/`.
A mutant that changes a contract's function list or storage layout is caught by these tests, not by a behaviour test.

### 7.4 Tests that must be in the run

A mutant in a constructor that only makes a test's `setUp()` revert may be reported as survived. These fixtures build the contract inside the test body, so they kill constructor mutants properly. Keep them in the run:

| Fixture | Kills constructor mutants of |
|---|---|
| `DeployTreasuryTest` in `test/DeployTreasury.t.sol` | `TreasuryRecord`, `CompanyRecord`, `AgentReceiverFactory` |
| `LegalBodyFactoryConstructorRefusalTest` in `test/LegalBodyFactory.t.sol` (line 281) | `LegalBodyFactory` |
| `NoviControllerConstructorTest` in `test/NoviController.t.sol` (line 1399) | `NoviController` |
| `NoviControllerConstructorPinsTest` in `test/NoviControllerPins.t.sol` (line 10) | `NoviController`, the pins |

In-scope suites, by contract:

- `LegalBody`, `LegalBodyFactory`: `test/LegalBody.t.sol`, `test/LegalBodyAdoption.t.sol`, `test/LegalBodyAmendment.t.sol`, `test/LegalBodyDisavow.t.sol`, `test/LegalBodyFactory.t.sol`, `test/LegalBodyFactoryRelay.t.sol`, `test/LegalBodyGuardianChange.t.sol`, `test/LegalBodyRecovery.t.sol`, `test/LegalBodyRelink.t.sol`, `test/LegalBodyUpgrade.t.sol`, `test/LegalBodyUpgradeFuzz.t.sol`, `test/LegalBodyUpgradeInvariant.t.sol`, `test/LegalBodyUpgradeStorage.t.sol`, `test/LegalBodyReleaseRehearsal.t.sol`
- `NoviController`, `BreakGlassOneShot`, `ControllerSelectors`: `test/NoviController.t.sol`, `test/NoviControllerPins.t.sol`, `test/DeployMinimal.t.sol`
- `TreasuryRecord`, `TextStore`: `test/TreasuryRecordNaming.t.sol`, `test/TreasuryRecordGrants.t.sol`, `test/TreasuryRecordCheck.t.sol`, `test/TreasuryRecordAct.t.sol`, `test/TextStore.t.sol`, `test/TreasuryFuzz.t.sol`, `test/TreasuryInvariant.t.sol`, `test/TreasurySurface.t.sol`
- `AgentReceiver`, `AgentReceiverFactory`, `GatewayBurnIntent`: `test/AgentReceiver.t.sol`, `test/AgentReceiverFactory.t.sol`, `test/TreasurySurface.t.sol`
- `SignatureRule`: `test/SignatureRule.t.sol`, and through its two callers the `TreasuryRecord` and `AgentReceiver` suites above
- `CompanyRecord`: `test/CompanyRecord.t.sol`, `test/CompanyRecordConfirmer.t.sol` (both built on `test/helpers/CompanyRecordTestBase.sol`), `test/TreasurySurface.t.sol`
- Deploy scripts: `test/DeployMinimal.t.sol`, `test/DeployTreasury.t.sol`

Some tests measure gas (`gasleft`, `vm.cool`) in `test/TextStore.t.sol`, `test/TreasuryRecordCheck.t.sol`, `test/TreasuryRecordAct.t.sol`, `test/TreasuryRecordGrants.t.sol`, `test/AgentReceiverFactory.t.sol`, `test/NoviController.t.sol` and `test/LegalBodyFactory.t.sol`. They depend on the compiler settings above. With another optimizer setting or without `via_ir` they can fail on an unchanged source.

## 8. Where to look first

1. **`AgentReceiver.check` and `isValidSignature`** (`src/AgentReceiver.sol` lines 166-214), with `GatewayBurnIntent.digest`. This is the one place where a signature of ours releases money held by a third party. Any request shape that gets a yes and does not pay the treasury is a critical finding.
2. **`AgentReceiver.sweep`, `sweepToken`, `finishExit`** (lines 233-290). Open to anyone, they make external calls, and `sweepToken` calls an address the caller gives. The claim to break is invariant 38.
3. **`LegalBodyFactory.createLegalBody` with `_useAdoption`** (lines 491-560 and 1324-1346). Two signatures, a CREATE2 proxy, and an optional version move in one transaction. Look for replay across bodies, chains or factories, and for a body created without one of the two approvals.
4. **The version path**: `publishVersion`, `scheduleLegalBodyUpgrade`, `executeLegalBodyUpgrade`, `_applyVersion`, `_requireLockedImplementation` in the factory, with `LegalBody.upgradeToAndCall` and `_authorizeUpgrade`. The claims to break are invariants 5, 6 and 7. The status check of invariant 6 is new in this round (`_applyVersion`, lines 1383 and 1397).
5. **Guardian change and recovery**: `scheduleGuardianChange`, `scheduleGuardianRecovery`, `cancelGuardianChange`, `executeGuardianChange`, `_completeGuardianChange`, `setRecoveryWallet`. Look for a way to become guardian without the wait, without the new wallet's approval, or past a cancel; and for a nonce that lets an old signature be used again.
6. **`TreasuryRecord.check` and `checkAct`** (lines 609-656 and 732-785), with `_readWord` (888) and the gas rule. Look for a yes that should be a no, and for a revert where `check` promises an answer.
7. **`NoviController.fallback`** (lines 153-183). Look for a call relayed without the selector's role, a pinned selector reaching another target, or a way for the controller to hold a role.

## 9. What changed since `f7227959`

The first version of this page described commit `f7227959` and listed two changes as planned. Both are in the code now, with three more. This page describes the code after them.

1. **Compiler, and pragma pinned.** `foundry.toml` names solc 0.8.38, where it named 0.8.24. The in-scope sources, their interfaces and the two in-scope deploy scripts say `pragma solidity 0.8.38;`, where they said `^0.8.24`. The bytecode of every contract changed with the compiler.
2. **A status check after a version move.** `LegalBodyFactory._applyVersion` reads the body's `status()` before the move (line 1383) and requires the same word after it (line 1397), under the same `_stillReads` rule as agent and fingerprint. A version that changes a body's status in its one-time step is refused with `VersionBrokeBody`. This closed the first half of item 48 in section 6: see invariant 6, and items 48 and 49 for what remains.
3. **Comments.** The header of `src/NoviController.sol`, the comments of `boundTarget`, of the `Relayed` event, of the fallback, of `onERC721Received` and of the constructor's pins, and the `via_ir` comment in `foundry.toml` describe this release. The comments that list the checks after a version move name the status. No code changed with them.
4. **The treasury deploy script.** `script/DeployTreasury.s.sol` pins USDC and Circle Gateway for Arc mainnet and Arc testnet, refuses every other chain, checks the factory's shape, sends from `DEPLOYER` and has a `verify` read-back. See 2.4, invariants 47 and 48, and 6.7.
5. **Tests.** Tests only: no contract changed with them. `test/CompanyRecord.t.sol` was split into `test/helpers/CompanyRecordTestBase.sol`, `test/CompanyRecord.t.sol` and `test/CompanyRecordConfirmer.t.sol`. New tests are in `test/AgentReceiver.t.sol`, `test/AgentReceiverFactory.t.sol`, `test/CompanyRecord.t.sol`, `test/DeployTreasury.t.sol`, `test/LegalBody.t.sol`, `test/LegalBodyAdoption.t.sol`, `test/LegalBodyFactory.t.sol`, `test/LegalBodyGuardianChange.t.sol`, `test/LegalBodyRecovery.t.sol`, `test/LegalBodyRelink.t.sol`, `test/LegalBodyUpgrade.t.sol`, `test/NoviController.t.sol`, `test/TreasuryRecordCheck.t.sol`, `test/TreasuryRecordGrants.t.sol` and `test/TreasuryRecordNaming.t.sol`, and in one new file, `test/SignatureRule.t.sol`, which tests the signature rule directly through a small harness. `test/mocks/LegalBodyVersions.sol` has a new faulty version for the status check, `LegalBodyChangesStatusMock`. Many of the new tests close gaps found by our two mutation runs (6.8). Each of those was checked by putting its mutant in the contract by hand: the test fails with it and passes without it. One out-of-scope test, `test/LegalManager.t.sol`, now reads the time with `vm.getBlockTimestamp()`.
