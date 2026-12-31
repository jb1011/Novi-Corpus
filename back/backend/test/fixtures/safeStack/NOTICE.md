# Compiled code of third-party contracts

`runtime.json` holds the compiled code of seven contracts that are not ours. It is used in tests only:
`test/helpers/safeStack.ts` places it on a local chain. `scripts/read-safe-stack.mts` read it from Arc
testnet, and the hash of each code is pinned in `src/guardianAccount/safeAccount.ts`.

| In `runtime.json` | Contract | Project | Version | Licence | Source |
|---|---|---|---|---|---|
| `safeSingleton` | SafeL2 | Safe smart account | 1.4.1 | LGPL-3.0 | https://github.com/safe-global/safe-smart-account, tag `v1.4.1` |
| `proxyFactory` | SafeProxyFactory | Safe smart account | 1.4.1 | LGPL-3.0 | the same |
| `fallbackHandler` | CompatibilityFallbackHandler | Safe smart account | 1.4.1 | LGPL-3.0 | the same |
| `multiSend141` | MultiSend | Safe smart account | 1.4.1 | LGPL-3.0 | the same |
| `safeModuleSetup` | SafeModuleSetup | Safe modules | 0.3.0 of the 4337 package | LGPL-3.0 | https://github.com/safe-global/safe-modules, tag `4337/v0.3.0`, `modules/4337/contracts/SafeModuleSetup.sol` |
| `recoveryModule` | Social Recovery Module | Candide contracts | 0.2.0 | GPL-3.0 | https://github.com/candidelabs/candide-contracts, tag `recovery/v0.2.0`, `contracts/modules/social_recovery/SocialRecoveryModule.sol` |
| `multicall3` | Multicall3 | Multicall | 3 | MIT | https://github.com/mds1/multicall3 |
