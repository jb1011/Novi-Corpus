# Scan context

This page is for the engineer who configures and triages an automated scan of these contracts.
It says what is in scope, who can do what, what we assume about other people's contracts, what the code is meant to guarantee, and what it does on purpose that can look like a fault.

All paths are relative to `back/`, the Foundry project. Line numbers are those of the commit named below.

## 1. What this is

- Novi Corpus gives an AI agent a legal body on chain: one contract per agent, with a guardian wallet that answers for it, and a treasury side that says when the agent may pay and where its earnings go.
- The legal body half is `LegalBody`, `LegalBodyFactory`, `NoviController` and `BreakGlassOneShot`. The treasury half is `TreasuryRecord` (with `TextStore`), `CompanyRecord`, `AgentReceiver` and `AgentReceiverFactory`.
- Our contracts hold no customer money at rest. A company's money sits in a Safe that the company owns. The one contract of ours that money passes through is `AgentReceiver`, which can send it only to that Safe.
- The target chain is Arc (mainnet chain id 5042, testnet 5042002). On Arc, USDC is also the gas coin, and one transaction is capped at 16,777,216 gas.
- Commit: `f722795993751b3c9ee098b7b6d4865fe73df51b` (short `f7227959`), branch `novi-2`. Solidity 0.8.24, OpenZeppelin 5.1.0, Foundry.

## 2. Scope

### 2.1 In scope: contracts

| File | Lines | Its job |
|---|---|---|
| `src/LegalBody.sol` | 351 | The legal body of one agent. Holds the fingerprint of its operating agreement, its guardian, its status (Active, WindingDown, Dissolved). Runs behind an ERC-1967 proxy (UUPS). |
| `src/LegalBodyFactory.sol` | 1626 | Creates every legal body and is its `registrar`. Carries out amendments, version moves and guardian changes that the guardian approved. Lists the published versions of the body's code. Answers `isLegalBody` and `linkedLegalBody`. |
| `src/NoviController.sol` | 199 | Owns the factory. Relays a call to a target when the caller holds the role for that call's selector. |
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
| `script/DeployTreasury.s.sol` | `TreasuryRecord`, `CompanyRecord`, `AgentReceiverFactory`. |

### 2.4 What is deployed, and by what

| Contract | Deployed by | When |
|---|---|---|
| `LegalBody` logic contract | `DeployMinimal.deploy()` (lines 111-134) | Once. Its constructor disables initializers. |
| `LegalBodyFactory` | `DeployMinimal.deploy()` | Once. Its owner is the controller from the first block: the controller's address is predicted from the deployer's nonce and given to the factory's constructor. |
| `NoviController` | `DeployMinimal.deploy()` | Once, with its grants and pins set in the constructor. |
| One ERC-1967 proxy per legal body | `LegalBodyFactory.createLegalBody` (line 490), by CREATE2 | Per agent. The salt is the digest of the identity owner's link message. |
| `TreasuryRecord`, `CompanyRecord`, `AgentReceiverFactory` | `DeployTreasury.deploy()` | Once, after the factory exists. |
| One `AgentReceiver` per legal body | `AgentReceiverFactory.create` (line 80), by CREATE2 | Per legal body, on its guardian's call. The salt is the body's address. |
| `BreakGlassOneShot` | By hand, by the operator of an emergency step | Only when needed. Not deployed by any script in scope. |
| The three libraries | Never | All their functions are `internal`. |

`DeployMinimal.s.sol` checks before it deploys (lines 143-159): the chain id, that the registry is the one pinned for that chain and has code, that admin and executor are set and differ, that the deployer is neither of them.
It checks after (lines 161-243): the factory's owner is the controller with no pending owner; the executor holds exactly `createLegalBody` and `scheduleOperatingAgreementUpdate`; `publishVersion`, `withdrawVersion` and `disavowLegalBody` are pinned to the factory and granted to no one; the seven selectors of the earlier product are neither granted nor pinned; one version is listed; nobody holds `WILDCARD_ROLE`.
`verify(implementation, factory, controller)` (lines 78-98) runs the same checks against a live chain.

`DeployTreasury.s.sol` takes every address from the environment and pins none in code. See 6.7 for what that means.
It creates no Safe, no rule layer and no receiving contract, and it grants nothing on the controller.

### 2.5 Out of scope, but they must stay in the build

These files belong to the earlier product. They are not deployed with this release and are not for review.

- `src/AgentTreasury.sol`, `src/LegalManager.sol`, `src/LegalManagerFactory.sol`, everything under `src/ens/`
- `src/interfaces/IERC8183Job.sol`, `src/interfaces/IERC8183Reputation.sol` (no in-scope file imports them)
- `script/Deploy.s.sol`, `script/DeployController.s.sol`
- Tests: `test/AgentTreasury*.t.sol`, `test/BeaconUpgrade.t.sol`, `test/LegalManager*.t.sol`, `test/MockERC8183Job.t.sol`

Do not delete them from the tree before the run. The in-scope code and its tests do not compile without them:

- `src/libraries/ControllerSelectors.sol` lines 4-6 import `AgentTreasury`, `LegalManager` and `LegalManagerFactory`. Its function `granted()` (line 17) lists seven selectors of the earlier product.
- `script/DeployMinimal.s.sol` line 181 and `test/DeployMinimal.t.sol` line 85 call `granted()`, to prove those seven selectors are not granted.
- `test/NoviController.t.sol` imports the three old contracts. That same file holds `BreakGlassOneShotTest` (line 980) and `NoviControllerConstructorTest` (line 1375). Without it, `BreakGlassOneShot` and the controller's constructor have no tests.
- `test/LegalBodyFactory.t.sol`, `test/LegalBodyFactoryRelay.t.sol`, `test/LegalBodyUpgrade.t.sol` and `test/DeployMinimal.t.sol` import them too.
- `test/LegalBody.t.sol` imports `test/mocks/ReentrantLegalManagerActor.sol`.

Two things in the in-scope sources still speak of the earlier product. Read the code, not these comments:

- The header comment of `src/NoviController.sol` (lines 9-27 and 37-46) and the comment on `onERC721Received` (line 177) speak of vaults and of identity tokens handed to the controller. Today's factory never holds, moves or is approved for an identity (`src/LegalBodyFactory.sol` lines 24-25).
- `foundry.toml` explains `via_ir` by an out-of-scope contract.

## 3. Roles and trust model

A wallet "approves" in one of two ways, everywhere: by an EIP-712 signature that anyone may send, or by its own call with an empty signature.
A signature is checked under one rule (`SignatureRule`, copied in `LegalBodyFactory._isValidSignature`, line 1611): ECDSA first, then ERC-1271 if the signer has code.
The guardian is always read from the factory's record, `LegalBodyFactory.bodyRecord(legalBody).guardian`, never from the body and never from a stored copy.

### 3.1 Keys we hold (the platform)

| Role | Can | Cannot |
|---|---|---|
| Controller admin (`DEFAULT_ADMIN_ROLE` on `NoviController`) | Grant or revoke any selector role or `WILDCARD_ROLE`, at once. Set or clear a pin with `setBoundTarget` (line 130), at once. So, by granting itself selectors, reach every owner function of the factory, and `transferOwnership` of the factory. Hand the admin role over, after the delay set at deploy. | Act on a body without its guardian. Every factory function that changes a body asks the guardian's approval, whoever calls. |
| Executor (a hot key) | Relay `createLegalBody` and `scheduleOperatingAgreementUpdate` to the factory through the controller. | Create a body without the identity owner's link signature and the guardian's adoption signature. Schedule an amendment the guardian did not approve. Relay any other selector. |
| Factory owner (the controller) | Four functions only: `createLegalBody` (line 490), `publishVersion` (712), `withdrawVersion` (724), `disavowLegalBody` (1169). Plus the two-step ownership transfer of `Ownable2Step`. | Amend, upgrade, dissolve, sweep or re-link a body, or change its guardian. Withdraw version 1. Take a body back after its first 14 days. Renounce ownership (`renounceOwnership` reverts, line 1623). |
| `CompanyRecord` owner | `setConfirmer`, `voidConfirmer`, `setConfirmation`, two-step ownership transfer. | Write a company's own line. Move money (the contract has none). Renounce ownership. |
| `CompanyRecord` confirmer | `setConfirmation`: confirm a company's details until a date at most 400 days ahead. | Confirm details other than the ones the company wrote. Confirm once voided. |
| Deployer keys | Deploy. `DeployMinimal` requires that the deployer is neither the admin nor the executor. | Anything after the deploy, on Arc. See 6.7 for other chains. |
| `BreakGlassOneShot.admin` (whoever deployed that helper) | Call `execute()` once, if the controller admin granted the helper its selector. | Run it twice. Change the call or the target, which are fixed at construction. |

`TreasuryRecord`, `AgentReceiverFactory` and every `AgentReceiver` have no owner, no admin, no pause and no upgrade.

### 3.2 The company's side

| Role | Can | Cannot |
|---|---|---|
| Guardian (the wallet that answers for the body; in practice a Safe) | On the body, directly: veto an amendment and lift the veto, start, cancel and finish a dissolution, sweep every token and coin the body holds to any address, in any status (`LegalBody.sweep` 246, `sweepNative` 259). Through the factory: approve an amendment, a version move, a guardian change, a recovery wallet, a re-link. In the treasury record: `setTreasury`, `setAgentKey`, `setGrant`, `removeGrant`. Create the body's receiving contract. Start the slow Gateway exit. Approve a Gateway exit request. | Move the body to code the factory's owner did not publish. Leave `Dissolved`. Become the body's treasury or its agent key (refused at naming, and again in `check`). Make the receiving contract pay anyone but the treasury. |
| New guardian (the wallet taking over) | Approve its own taking over. No wallet becomes guardian without its own approval. | Take over before the wait (the body's delay or 14 days, whichever is longer). |
| Recovery wallet (named by the guardian, optional) | One thing: `scheduleGuardianRecovery` (line 1022), a change of guardian to itself that waits 30 days and that the guardian can cancel. | Anything else. Start a recovery while another change is pending and can still complete. |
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
| ERC-8004 identity registry | Pinned in `script/DeployMinimal.s.sol` lines 37-38: Arc mainnet `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, Arc testnet `0x8004A818BFB912233c491871b3d84c89A494BD9e`. Fixed in the factory for life. | `ownerOf` (factory lines 503, 1129, 1283), `getMetadata` (line 1254). | It is an upgradeable ERC-721 that others control (`src/interfaces/IIdentityRegistry.sol` lines 5-7). `ownerOf` names the identity's real owner. It returns well-formed data. If it reverts, `createLegalBody` and `relink` stop and `linkedLegalBody` answers zero. No payment path reads it. |
| USDC | Environment variable `USDC` of `DeployTreasury.s.sol`. A comment there gives `0x3600000000000000000000000000000000000000` as the value known when the script was written, to be checked again at deploy. | `balanceOf`, `transfer`, `decimals` (deploy only). | Six decimals. `transfer` returns a bool. On Arc the coin and USDC are one balance. USDC can refuse a transfer to or from a blocked address; a sweep then reverts and the money waits. |
| Circle Gateway wallet | Environment variable `GATEWAY_WALLET`. The script's comment gives testnet `0x0077777d7EBA4688BDeF3E311b846F25870A19B9` and mainnet `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE`, to be checked again at deploy. | `availableBalance`, `initiateWithdrawal`, `withdraw` (`src/interfaces/IGatewayWallet.sol`), `domain()` (deploy only). | `withdraw(usdc)` pays the caller its withdrawing balance once the Gateway's wait is over. Circle can change this contract's code; each receiving contract keeps its address for life. |
| Circle Gateway minter | Environment variable `GATEWAY_MINTER`. Comment: testnet `0x0022222ABE238Cc2C7Bb1f21003F0a260052475B`, mainnet `0x2222222d7164433c4C09B0b0D809a9b52C04C205`. | Never called. Its address is compared in `AgentReceiver.check`. | It pays an approved request to the request's recipient. |
| Circle's Gateway service (off chain) | None. | It calls `AgentReceiver.isValidSignature`. | It asks once, on a recent block, and uses a request once. Its signing domain is `{name: "GatewayWallet", version: "1"}` with no chain id and no verifying contract (`src/libraries/GatewayBurnIntent.sol`); the chain is bound inside the message, by the two domain fields and the two contract fields. The Gateway domain number comes from `GATEWAY_DOMAIN` (comment: 26) and the script checks it against the wallet's `domain()`. |
| The company's Safe and its rule layer (Zodiac Roles v2.1.1) | No address in this repository. Set up per company, outside these contracts. | The record calls `avatar()` on its caller (selector `0x5aef7de6`). The rule layer calls `TreasuryRecord.check` (selector `0xb0acb980`). Both selectors are pinned in `test/TreasurySurface.t.sol` lines 239-248. | The rule layer enforces amount, payee, token and who pays. Its avatar and its target are both the treasury Safe. It treats a `false` from `check` as a refusal. |
| OpenZeppelin Contracts and Contracts Upgradeable v5.1.0 | Installed by tag into `lib/`. | `Ownable2Step`, `AccessControlDefaultAdminRules`, `EIP712`, `ECDSA`, `SignatureChecker`, `ERC1967Proxy`, `ERC1967Utils`, `UUPSUpgradeable`, `Initializable`, `ReentrancyGuardUpgradeable`, `SafeERC20`, `Create2`. | They behave as documented for 5.1.0. `DeployMinimal` checks that the factory's `proxyInitCodeHash` matches this repository's `ERC1967Proxy`. |
| Arc | None. | The chain itself. | Osaka rules. One transaction is capped at 2^24 gas. A call passes on all but a 64th of the gas left. Contracts are compiled for `paris` (no PUSH0). |

A guardian or an agent key may be a plain key, a contract account, or a key with EIP-7702 delegated code. For a key with code, the rule tries the key's own ECDSA signature first, then asks the code.

## 5. Intended invariants

Each line is one statement a test can check, then the functions that carry it.

### 5.1 Legal body and factory

1. A body is created only by the factory's owner, and only with the identity owner's link signature and the guardian's adoption signature. `LegalBodyFactory.createLegalBody` (490), `_useAdoption` (1323).
2. One link signature creates at most one body, and one adoption is used at most once. CREATE2 salt in `createLegalBody`; `adoptionUsed` in `_useAdoption`.
3. An adoption is refused when it is older than 7 days, dated in the future, names a withdrawn version, names a version other than 1 published less than 7 days ago, or names an agent key that is zero or the guardian. `_useAdoption` (1323-1345).
4. An amendment executes only if the guardian approved that exact hash, it is the one scheduled last, it was not cancelled, and the time is within `[executableAt, executableAt + 30 days]`; it executes at most once. `scheduleOperatingAgreementUpdate` (607), `cancelOperatingAgreementUpdate` (637), `executeOperatingAgreementUpdate` (667).
5. A body's code changes only through `LegalBodyFactory._applyVersion` (1364): at creation, to the version the guardian adopted, or later, to a strictly newer, not withdrawn version the guardian approved, after the body's delay. `scheduleLegalBodyUpgrade` (745), `executeLegalBodyUpgrade` (812), `LegalBody.upgradeToAndCall` (278), `_authorizeUpgrade` (318).
6. After every version move, the body's `guardian()` equals the factory's record, its `agentId()` and `operatingAgreementHash()` read what they read before, and `initializedVersion()` equals the version's number; otherwise the move reverts. `_applyVersion` (1364-1392), `_stillReads` (1546).
7. The implementation at a version's address must be the code that was published: a changed codehash is refused. `_applyVersion` (`VersionCodeChanged`), `_requireLockedImplementation` (1574).
8. The guardian in the factory's record changes only in `_completeGuardianChange` (1402), and after it the body names the same guardian, or the whole step reverts. `executeGuardianChange` (920), `LegalBody.setGuardian` (196).
9. A change of guardian completes only after its wait: at least 14 days, or the body's delay if longer, for a change both wallets approved; 30 days for a recovery. `_recordGuardianChange` (1460), `scheduleGuardianRecovery` (1022).
10. A new guardian is never the zero address, the current guardian, the factory, the factory's owner or the body. Checked when scheduled and again when executed. `_checkNewGuardian` (1506).
11. A completed change of guardian voids what the old wallet approved through the factory and did not finish: all four nonces move on, and the pending amendment, the pending upgrade and the recovery wallet are cleared. `_completeGuardianChange` (1402-1432).
12. A change of guardian does not complete if the body's operating agreement fingerprint moved since it was scheduled. `executeGuardianChange` (`AgreementChanged`).
13. Only the guardian dissolves or sweeps a body; the registrar cannot. `LegalBody.initiateDissolution` (211), `finalizeDissolution` (232), `sweep` (246), `sweepNative` (259).
14. `Dissolved` is final: no function changes a body's status once it is `Dissolved`. `LegalBody.cancelDissolution` (222) and `finalizeDissolution` (232) both require `WindingDown`.
15. On a body, registrar and guardian are never the same address. `LegalBody.initialize` (`RolesMustDiffer`), `_checkNewGuardian`.
16. A body cannot be initialized twice, and the logic contract cannot be initialized at all. `LegalBody.initialize` (123), the constructor's `_disableInitializers`.
17. The factory's owner can change what the factory says about an existing body only by `disavowLegalBody`, only within 14 days of the body's creation, and that changes only the answers of `isLegalBody` and `linkedLegalBody`. `disavowLegalBody` (1169).
18. `linkedLegalBody(agentId)` answers a body only when the identity's pointer is the exact 96-byte encoding for this chain, the body was created here and not taken back, its `agentId()` matches, it is Active, its `registrar()` is this factory, and the identity's current owner is the recorded one. It does not revert on anything the identity owner can write. `linkedLegalBody` (1252-1289).
19. A re-link changes the recorded identity owner only, and needs the approval of both the identity's current owner and the guardian. `relink` (1119).
20. `renounceOwnership` reverts on the factory and on `CompanyRecord`.

### 5.2 Controller

21. The controller relays a call only when the caller holds the role of that selector or `WILDCARD_ROLE`, the selector is not zero, a pinned selector goes to its pinned target, and the target has code. `NoviController.fallback` (142-172), `_requireRelayableSelector` (187).
22. The controller never holds a role on itself. `_grantRole` (195, `SelfRoleForbidden`).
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
5. In a body's first 14 days the owner can take it back, with a public reason of 1 to 512 bytes. The body and every right of its guardian stay. A body taken back still passes `_requireCreatedHere` (1515), keeps every write in the treasury record, and still pays from its own treasury.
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
27. `check` runs out of gas when given very little, below about 17,500 gas (to confirm). The rule layer then sees a failed call.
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
40. The code is a body's receiving contract only at `AgentReceiverFactory.receiverOf(legalBody)`. A copy created by another account reads whatever that account names.
41. A Gateway credit on another chain is out of reach of a receiving contract on Arc.
42. `finishExit` assumes that the Gateway wallet's `withdraw(usdc)` pays the caller. The repository's tests use a mock wallet (`test/mocks/MockGatewayWallet.sol`).
43. A USDC transfer that USDC itself refuses makes the sweep revert. The money waits in the receiving contract.

### 6.5 Dependencies and frozen code

44. The factory depends on an ERC-8004 registry that others can upgrade. See section 4 for what fails if it does.
45. The identity's owner can replace the agent wallet in the registry. That is why the record keeps its own agent key, named by the guardian.
46. A hostile later version of the body's code could make `linkedLegalBody` costly, by burning gas or by a long answer that is copied (`_readWord`, 1538). A contract that calls it passes a gas limit of its own.
47. The factory, the record, the company record, the receiver factory and every receiving contract cannot be upgraded. Only a legal body can, by the rules of 5.1.
48. After a version move the factory checks guardian, agent, fingerprint and the initialisation number. It does not read `status()`, `registrar()` or the delay (`src/LegalBodyFactory.sol` lines 1361-1363). A faulty published version could leave a body not Active, which stops every payment (`check` fails closed) and unlinks it, or hand it to another registrar, which would strand it. At creation on a later version, `createLegalBody` does check Active and registrar (`VersionBrokeBody`). See section 9 for the planned check.
49. A later version must be built on `LegalBody`. Its one-time step must never change the agent number or the fingerprint (`src/interfaces/ILegalBodyVersion.sol`). `LegalBody` has no `virtual` function, so a version that inherits it cannot replace the upgrade lock.
50. Constructor inputs are checked for zero in the contracts. Code and shape are checked in the deploy scripts. USDC is asked for its decimals and not for code, since Arc's USDC may be a system address.

### 6.6 Size, time, history

51. A text holds at most 16 parts of 8,192 bytes, 131,072 bytes. The comment in `src/TextStore.sol` (lines 29-34) gives about 13.5 million gas to seal the longest text and 14.9 million to read it back, under the cap of 16,777,216. The exact figures are 13,522,672 and 14,885,115 (to confirm). No in-scope contract reads a text on chain.
52. The store is open to anyone and keeps every text for good. Texts are public.
53. A grant's history is by second, not by block. Two texts recorded in one second both stay in the list, and the later one is the text of that second. A text replaced while it still waited is kept only in its event.
54. A grant's id is 12 bytes of a hash. Another body's grant lands on a taken id only after about 2^96 tries, and `GrantIdTaken` then refuses it.
55. Every wait reads the block's time. Signature deadlines are at most 24 hours ahead. The factory accepts a body delay of 48 hours to 30 days.
56. Tokens sent by mistake to the record, the company record, the factory or the controller are lost. None has a function that moves a token.
57. Events not to take at face value: `Swept` for any token (item 38); `LegalBodyAccepted` and `AcceptanceWithdrawn`, which any caller can emit for any body; for a body created on a later version, `LegalBodyUpgraded` (line 1391) comes before `LegalBodyCreated` (line 535) in the same transaction. Signature bytes in events are not identifiers.

### 6.7 Deploy scripts

58. `DeployTreasury.s.sol` pins no address in code. All eight inputs come from the environment. It checks shape: the factory has code and answers `bodyRecord(address(0))` and `isLegalBody(address(0))` as ours does; the Gateway contracts have code; USDC, wallet and minter differ; `decimals()` is 6; the wallet's `domain()` equals `GATEWAY_DOMAIN`. It does not prove the factory is ours, and any 6-decimal token passes as USDC. The operator checks the addresses.
59. `DeployTreasury.run()` calls `vm.startBroadcast()` with no key named, and the script has no read-back `verify` function, unlike `DeployMinimal`. Its post-conditions run in the same simulation as the deploy.
60. On another EVM chain, the key that broadcast `DeployTreasury` could put code of its own at the same `AgentReceiverFactory` address (same deployer, same nonce), and so at each receiving address there. On Arc this changes nothing. Money sent to a receiving address on another chain is not covered by these contracts.

### 6.8 For the mutation report

61. Two mutants in `src/LegalBody.sol` are equivalent: removing `onlyRegistrar` at line 283 (`upgradeToAndCall`) or at line 318 (`_authorizeUpgrade`). Each check alone still refuses every caller but the registrar.
62. The constant 63 in `TreasuryRecord.checkAct` (lines 747 and 757) is near-equivalent under small changes. It separates "the callee ran out of gas" from "the callee refused", and a neighbouring number gives the same answer in almost every run.

## 7. Build and test from a clean clone

### 7.1 Tools and settings

- Foundry `v1.5.1`, the version `.github/workflows/ci.yml` pins. The tests use `vm.cool`, `vm.snapshotState`, `vm.setEvmVersion`, `vm.getEvmVersion` and the EVM name `osaka`, so an older Foundry may not run them.
- Settings, all in `foundry.toml`: `solc = "0.8.24"`, `evm_version = "paris"`, optimizer on with 200 runs, `via_ir = true`, `extra_output = ["storageLayout"]`. Keep them. The sources say `pragma solidity ^0.8.24`; the compiler is fixed by `foundry.toml`.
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
- Contract sizes, from our own build reports: `LegalBodyFactory` 23,679 bytes, 897 under the 24,576 limit (to confirm); `TreasuryRecord` 12,733 (to confirm); `AgentReceiverFactory` 8,964 (to confirm); `AgentReceiver` 6,634 (to confirm); `LegalBody` 4,947 (to confirm); `CompanyRecord` 3,059 (to confirm). The factory is close to the limit: a tool that adds code to it may push it over.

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
| `test/LegalBodyFactory.t.sol` (line 969) | `out/LegalBodyFactory.sol/LegalBodyFactory.json` |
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
| `LegalBodyFactoryConstructorRefusalTest` in `test/LegalBodyFactory.t.sol` (line 280) | `LegalBodyFactory` |
| `NoviControllerConstructorTest` in `test/NoviController.t.sol` (line 1375) | `NoviController` |
| `NoviControllerConstructorPinsTest` in `test/NoviControllerPins.t.sol` (line 10) | `NoviController`, the pins |

In-scope suites, by contract:

- `LegalBody`, `LegalBodyFactory`: `test/LegalBody.t.sol`, `test/LegalBodyAdoption.t.sol`, `test/LegalBodyAmendment.t.sol`, `test/LegalBodyDisavow.t.sol`, `test/LegalBodyFactory.t.sol`, `test/LegalBodyFactoryRelay.t.sol`, `test/LegalBodyGuardianChange.t.sol`, `test/LegalBodyRecovery.t.sol`, `test/LegalBodyRelink.t.sol`, `test/LegalBodyUpgrade.t.sol`, `test/LegalBodyUpgradeFuzz.t.sol`, `test/LegalBodyUpgradeInvariant.t.sol`, `test/LegalBodyUpgradeStorage.t.sol`, `test/LegalBodyReleaseRehearsal.t.sol`
- `NoviController`, `BreakGlassOneShot`, `ControllerSelectors`: `test/NoviController.t.sol`, `test/NoviControllerPins.t.sol`, `test/DeployMinimal.t.sol`
- `TreasuryRecord`, `TextStore`: `test/TreasuryRecordNaming.t.sol`, `test/TreasuryRecordGrants.t.sol`, `test/TreasuryRecordCheck.t.sol`, `test/TreasuryRecordAct.t.sol`, `test/TextStore.t.sol`, `test/TreasuryFuzz.t.sol`, `test/TreasuryInvariant.t.sol`, `test/TreasurySurface.t.sol`
- `AgentReceiver`, `AgentReceiverFactory`, `GatewayBurnIntent`, `SignatureRule`: `test/AgentReceiver.t.sol`, `test/AgentReceiverFactory.t.sol`, `test/TreasurySurface.t.sol`
- `CompanyRecord`: `test/CompanyRecord.t.sol`, `test/TreasurySurface.t.sol`
- Deploy scripts: `test/DeployMinimal.t.sol`, `test/DeployTreasury.t.sol`

Some tests measure gas (`gasleft`, `vm.cool`) in `test/TextStore.t.sol`, `test/TreasuryRecordCheck.t.sol`, `test/TreasuryRecordAct.t.sol`, `test/TreasuryRecordGrants.t.sol`, `test/AgentReceiverFactory.t.sol`, `test/NoviController.t.sol` and `test/LegalBodyFactory.t.sol`. They depend on the compiler settings above. With another optimizer setting or without `via_ir` they can fail on an unchanged source.

## 8. Where to look first

1. **`AgentReceiver.check` and `isValidSignature`** (`src/AgentReceiver.sol` lines 166-214), with `GatewayBurnIntent.digest`. This is the one place where a signature of ours releases money held by a third party. Any request shape that gets a yes and does not pay the treasury is a critical finding.
2. **`AgentReceiver.sweep`, `sweepToken`, `finishExit`** (lines 233-290). Open to anyone, they make external calls, and `sweepToken` calls an address the caller gives. The claim to break is invariant 38.
3. **`LegalBodyFactory.createLegalBody` with `_useAdoption`** (lines 490-550 and 1323-1345). Two signatures, a CREATE2 proxy, and an optional version move in one transaction. Look for replay across bodies, chains or factories, and for a body created without one of the two approvals.
4. **The version path**: `publishVersion`, `scheduleLegalBodyUpgrade`, `executeLegalBodyUpgrade`, `_applyVersion`, `_requireLockedImplementation` in the factory, with `LegalBody.upgradeToAndCall` and `_authorizeUpgrade`. The claims to break are invariants 5, 6 and 7.
5. **Guardian change and recovery**: `scheduleGuardianChange`, `scheduleGuardianRecovery`, `cancelGuardianChange`, `executeGuardianChange`, `_completeGuardianChange`, `setRecoveryWallet`. Look for a way to become guardian without the wait, without the new wallet's approval, or past a cancel; and for a nonce that lets an old signature be used again.
6. **`TreasuryRecord.check` and `checkAct`** (lines 609-656 and 732-785), with `_readWord` (888) and the gas rule. Look for a yes that should be a no, and for a revert where `check` promises an answer.
7. **`NoviController.fallback`** (lines 142-172). Look for a call relayed without the selector's role, a pinned selector reaching another target, or a way for the controller to hold a role.

## 9. Planned before the freeze (not in this commit)

These two changes are planned and are not in `f7227959`. This page will be updated when they land.

1. **Pragma pinned.** The in-scope sources say `pragma solidity ^0.8.24`. They will say `pragma solidity 0.8.24`. The compiler is already fixed to 0.8.24 by `foundry.toml`, so the bytecode does not change.
2. **A status check after a version move.** `LegalBodyFactory._applyVersion` will also check that the body's `status()` reads the same word after the move as before it, under the same `_stillReads` rule as guardian, agent and fingerprint. A version that changes a body's status will then be refused with `VersionBrokeBody`. This closes the first half of item 48 in section 6.
