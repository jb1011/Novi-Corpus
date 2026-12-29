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
| `safeModuleSetup` | SafeModuleSetup | Safe modules | none in the code | LGPL-3.0 (*) | https://github.com/safe-global/safe-modules |
| `recoveryModule` | Social Recovery Module | Candide contracts | 0.2.0 | GPL-3.0 (*) | https://github.com/candidelabs/candide-contracts |
| `multicall3` | Multicall3 | Multicall | 3 | MIT | https://github.com/mds1/multicall3 |

(*) Not yet confirmed against the project's own licence file.
