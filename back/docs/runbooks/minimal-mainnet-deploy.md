# Runbook — Minimal Novi mainnet deploy

Last revised: 2026-11-20

Script: `back/script/DeployMinimal.s.sol` · tests: `back/test/DeployMinimal.t.sol` (local) and
`back/test/DeployMinimalFork.t.sol` (live Arc testnet) · addresses: `back/addresses.arc-mainnet.json`.

## What gets deployed

One `forge script` broadcast sends three contract creations from a throwaway deployer, in this order:

| Order | Contract | Constructed with | Ends up |
|---|---|---|---|
| 1 | `LegalBody` | nothing | The locked implementation every legal body starts on: version 1 of the body's code. Each body is an ERC-1967 proxy that points at it. |
| 2 | `LegalBodyFactory` | the implementation, the identity registry, the controller's predicted address | Owned by the controller from construction, with no pending owner. |
| 3 | `NoviController` | admin delay, admin, executor, the two legal-body selectors as the executor's grants, and four pins to the factory: those two and the two release selectors | The executor may relay `createLegalBody` and `scheduleOperatingAgreementUpdate` to the factory, and nothing else. `publishVersion` and `withdrawVersion` are pinned to the factory and granted to no one. |

No admin transaction follows: there is no `acceptOwnership`, no pin ceremony and no break-glass.
Publishing a later version of the body's code is a separate ceremony of the admin, described in
[legal-body-version-release.md](./legal-body-version-release.md). This deploy publishes nothing
beyond version 1.
No contract in this deploy holds funds. The deployer holds no role once the script finishes.

The script refuses to run, and a dry run reverts before anything is sent, when any of these fails:

| Check | Refusal message |
|---|---|
| `CHAIN_ID` equals the connected chain | `CHAIN_ID does not match the connected chain` |
| The chain has a pinned registry (Arc mainnet or Arc testnet) | `no identity registry is pinned for this chain` |
| `IDENTITY_REGISTRY` equals that pinned registry | `IDENTITY_REGISTRY is not the registry pinned for this chain` |
| The registry has code | `IDENTITY_REGISTRY is not a contract` |
| Admin and executor are set and differ | `admin and executor are required`, `admin and executor must differ` |
| The deployer is neither admin nor executor | `the deployer must hold no role` |
| On Arc mainnet, the admin delay is at least 1 hour | `CONTROLLER_ADMIN_DELAY is under 1 hour` |
| On Arc mainnet, the admin delay is at most 30 days | `CONTROLLER_ADMIN_DELAY is over 30 days (a value in milliseconds?)` |

A zero delay lets a mistaken or stolen admin key hand the role over at once. An oversized delay
takes as long to shorten as it is long, because the controller waits out the difference before a
shorter delay applies. Arc testnet keeps no bound.

## Preconditions

1. **Prove the hardware wallet signs on Arc mainnet.** From the admin address on the hardware
   wallet, send one zero-value transaction to itself on Arc mainnet (chain id 5042). The gas token
   is USDC, so the address needs a little USDC first. Confirm the transaction on the explorer.
   This address becomes the controller's only admin, so prove it signs before it holds anything.
2. **Check the chain and the registry.**

   ```bash
   cast chain-id --rpc-url <arc mainnet rpc url>          # 5042
   cast code 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432 --rpc-url <arc mainnet rpc url>   # non-empty
   ```

3. **Have the three keys ready.**

   | Key | Role after the deploy | Where it lives |
   |---|---|---|
   | Deployer | None. It pays for three creations and is then retired. | A fresh throwaway key, funded with about 1 USDC. |
   | Admin | `DEFAULT_ADMIN_ROLE` on the controller: grants, revokes, pins. | The hardware wallet from step 1. |
   | Executor | The two legal-body selector roles. | The mainnet box's `PLATFORM_PRIVATE_KEY`; only its derived address is needed here. |

   Use a fresh deployer: the Arc RPC refuses well-known development accounts, and a reused key
   could already hold a role somewhere.
4. **Build the commit you deploy.** From a clean checkout, build in `back/` with the repo's own
   `foundry.toml` and Foundry v1.5.1, the version CI pins. A clean checkout is a full clone of the
   commit with its dependencies installed at the versions `back/README.md` pins. The repo has no
   submodules: `lib/` is git-ignored and installed by hand.

   ```bash
   cd back
   forge install foundry-rs/forge-std@v1.16.1 --no-git
   forge install OpenZeppelin/openzeppelin-contracts@v5.1.0 --no-git
   forge install OpenZeppelin/openzeppelin-contracts-upgradeable@v5.1.0 --no-git
   forge build
   ```

   It is not a git worktree whose `lib` is a link to another checkout: compiled code ends with a
   hash of the build's settings, which include the paths of the libraries. Do not set
   `FOUNDRY_EVM_VERSION`: the repo pins its deploy EVM version there, and another version produces
   different bytecode from the one the tests ran on.
5. **Rehearse on Arc testnet with this build.** Run the same script on Arc testnet first, with
   fresh keys for all three roles, and follow every section of this runbook with these values.
   This is a gate, not a nicety: the fork job runs on the shanghai EVM while `foundry.toml`
   deploys paris, so the rehearsal is the only real broadcast of the paris build against the live
   registry.

   ```bash
   export CHAIN_ID=5042002
   export IDENTITY_REGISTRY=0x8004A818BFB912233c491871b3d84c89A494BD9e
   export ARC_TESTNET_RPC_URL=<arc testnet rpc url>   # foundry.toml's arc_testnet endpoint reads it
   forge script script/DeployMinimal.s.sol --rpc-url arc_testnet               # dry run
   forge script script/DeployMinimal.s.sol --rpc-url arc_testnet --broadcast
   ```

   The rehearsal deploys a new controller, factory and implementation at new addresses. It never
   calls the testnet controller the testnet box uses, which stays untouched, as do its factory and
   its bodies. Record the rehearsal addresses apart from the ones in use, and write down every
   deviation from this runbook so the mainnet run does not meet it for the first time.
6. **Have a backend build with the Minimal-only boot mode.** The mainnet box runs the legal-body
   product only, so its configuration names a controller, a legal-body factory and the
   controller's deployment transaction, and no full-product factory. Confirm the backend release
   you deploy documents `CONTROLLER_DEPLOY_TX` and `CONTROLLER_DEPLOY_BLOCK` in its `.env.example`
   before starting.
7. **Have an agreement the backend can prove against this factory.** At start the backend proves
   on chain what the agreement it serves says of the legal body's contract, and refuses to start
   when a sentence does not hold. An agreement that says each legal body is a fixed copy of its
   code is refused against this factory, whose legal bodies are proxies that a guardian can move
   to a later version. Confirm the backend release carries an agreement written for such legal
   bodies, and that `LEGAL_BODY_AGREEMENT_VERSION` names it, before starting.

## Environment

Type the deployer key into the shell from the password manager. Never paste it into a chat, a
ticket or a file under version control. The `read -rs` line waits for the key: type or paste it
and press Enter. The shell does not echo it, and it never lands in the shell history.

```bash
cd back
read -rs PRIVATE_KEY && export PRIVATE_KEY
export CHAIN_ID=5042
export IDENTITY_REGISTRY=0x8004A169FB4a3325136EB29fA0ceB6D2e539a432
export CONTROLLER_ADMIN=<admin address>
export CONTROLLER_EXECUTOR=<executor address>
# Optional, in seconds. The admin handover delay; defaults to 86400 (24 hours).
# On Arc mainnet it must lie between 3600 (1 hour) and 2592000 (30 days).
# export CONTROLLER_ADMIN_DELAY=86400
```

## Dry run, then broadcast

1. Run the dry run. It simulates all three creations and every post-condition against the live
   chain and sends nothing.

   ```bash
   forge script script/DeployMinimal.s.sol --rpc-url <arc mainnet rpc url>
   ```

2. If it prints a refusal message, fix the input it names and run step 1 again.
3. Read the output. It must show the `Inputs:` block, `All post-conditions hold`, the addresses
   block and `SIMULATION COMPLETE`. Read the `deployer (from PRIVATE_KEY)` line of the `Inputs:`
   block: it must be the throwaway deployer, and neither the admin nor the executor.
4. Compare the `CONTROLLER_ADMIN` line of the `Inputs:` block with the address on the hardware
   wallet's screen, character by character. Do not broadcast until they match. A typo in the
   executor is recoverable with a role change; a typo in the admin means a redeploy, because no
   one else can ever change the controller's roles.
5. Broadcast.

   ```bash
   forge script script/DeployMinimal.s.sol --rpc-url <arc mainnet rpc url> --broadcast
   ```

6. Read the deployment back from the chain. Take the three addresses from the broadcast output,
   export the deployer address from step 3, and run `verify`. It reads only the deployed
   contracts' state and re-runs every post-condition against them, so it is the check that the
   chain holds what the simulation predicted. It must print
   `Post-conditions hold on the deployed contracts`.

   Run it from the build that deployed. One post-condition compares the factory's proxy code with
   this build's, and a build from a checkout laid out differently fails it with
   `the factory's proxy code is not this repository's ERC1967Proxy` though the factory is right.

   ```bash
   export DEPLOYER=<deployer address>
   forge script script/DeployMinimal.s.sol --sig "verify(address,address,address)" \
     <legalBodyImpl> <legalBodyFactory> <noviController> --rpc-url <arc mainnet rpc url>
   ```

7. Clear the key from the shell with `unset PRIVATE_KEY`.

## If a transaction fails

If the broadcast stops partway, for example because the RPC dropped a transaction, pick one of
these:

- **Resume the same run.** Add `--resume` to the broadcast command. It re-sends only the
  transactions that were not sent and keeps their nonces, so the controller's predicted address
  still holds.
- **Start a fresh run.** Run the dry run and the broadcast again. The deployer's next nonce gives a
  new, consistent triple, and the post-conditions check it as before. Contracts from the earlier
  attempt become harmless orphans: a factory without its controller is owned by an address that
  nothing can create any more, so no one can ever call its owner functions, and a lone
  implementation is inert because it is locked and only a factory creates bodies on it.

If the RPC drops transactions sent back to back, add `--slow` to the broadcast command: it waits
for each transaction to land before sending the next.

Record only the final triple. Never point the backend at a factory from an earlier attempt.

## What the output means, and the explorer checks

The dry run's `All post-conditions hold` line comes from the local simulation, before anything is
sent, so it proves the inputs and the prediction, not the chain. The `verify` read-back in "Dry
run, then broadcast" runs the same checks against the deployed contracts. Together they establish:

- The controller sits at the predicted address, and it owns the factory with no pending owner.
- The factory uses the new implementation and the pinned registry.
- Both legal-body selectors are pinned to the factory and granted to the executor, and to no one else.
- `publishVersion` and `withdrawVersion` are pinned to the factory, and neither the executor, the
  admin nor the deployer holds them.
- The factory lists exactly one version, the implementation, and predicts body addresses for the
  proxy this repository compiles around it.
- None of the seven full-product selectors is granted to the executor or pinned.
- No one holds `WILDCARD_ROLE`.
- `defaultAdmin()` is the admin, with the configured delay and no pending handover; neither the
  deployer nor the executor holds `DEFAULT_ADMIN_ROLE`.

Then check on the explorer:

1. The deployer sent exactly three contract creations, in the order of the table in "What gets
   deployed", and nothing else.
2. The controller's creation transaction emits `RoleGranted` for `DEFAULT_ADMIN_ROLE` to the admin,
   two `RoleGranted` for the selector roles to the executor, and four `BoundTargetSet` naming the
   factory: the two legal-body selectors and the two release selectors. The factory's creation
   transaction emits `VersionPublished` for version 1.
3. Read the wiring back independently of the script, with `cast` rather than `verify`.

   ```bash
   RPC=<arc mainnet rpc url>
   CONTROLLER=<noviController>
   FACTORY=<legalBodyFactory>
   cast call $FACTORY "owner()(address)" --rpc-url $RPC            # the controller
   for SIG in "createLegalBody(uint256,address,uint256,bytes32,uint256,bytes)" \
              "scheduleOperatingAgreementUpdate(address,bytes32,uint256,bytes)"; do
     SEL=$(cast sig "$SIG")
     cast call $CONTROLLER "boundTarget(bytes4)(address)" $SEL --rpc-url $RPC            # the factory
     cast call $CONTROLLER "hasRole(bytes32,address)(bool)" \
       $(cast to-bytes32 $SEL) <executor address> --rpc-url $RPC                        # true
   done
   for SIG in "publishVersion(address)" "withdrawVersion(uint256)"; do
     SEL=$(cast sig "$SIG")
     cast call $CONTROLLER "boundTarget(bytes4)(address)" $SEL --rpc-url $RPC            # the factory
     cast call $CONTROLLER "hasRole(bytes32,address)(bool)" \
       $(cast to-bytes32 $SEL) <executor address> --rpc-url $RPC                        # false
   done
   cast call $FACTORY "versionCount()(uint256)" --rpc-url $RPC      # 1
   cast call $CONTROLLER "defaultAdmin()(address)" --rpc-url $RPC   # the admin
   ```

4. Verify the three contracts' source on the explorer ("Verify the source on the explorer"
   below).
5. After the first legal body is created, open it on the explorer: it is an ERC-1967 proxy whose
   implementation is the `LegalBody` of this deploy. Verify the proxy's source once, and have the
   explorer match every later body (same section); every body has the same code. Then ask the
   service for that body's statement: a `bodyCode` of kind `versioned` on version 1 means the
   backend read the body's own code and implementation slot and found the standard proxy on
   version 1. An unknown answer (`standing: "unknown"`) with an error line
   `legal_body_code_mismatch` in the API's log, and the monitor's CRITICAL alert of that name,
   means it did not: stop, and compare the body's code with the factory's before anything
   else.

## Verify the source on the explorer

Run it from the build that deployed, in `back/`: the explorer compares the code at each address
with what this build compiles. One contract at a time, two seconds apart. The explorer's API
without a key limits how fast it answers: on a `429`, wait a minute and repeat that command.

```bash
EXPLORER=https://explorer.testnet.arc.io    # Arc testnet; on mainnet, <arc mainnet explorer url>
IMPL=<legalBodyImpl>; FACTORY=<legalBodyFactory>; CONTROLLER=<noviController>
REGISTRY=<identity registry>; ADMIN=<admin address>; EXECUTOR=<executor address>
DELAY=<CONTROLLER_ADMIN_DELAY of the deploy, in seconds; 86400 when unset>
# An array, so bash and zsh both pass the flags as separate words.
VERIFY=(--verifier blockscout --verifier-url "$EXPLORER/api/" --skip-is-verified-check)

forge verify-contract $IMPL src/LegalBody.sol:LegalBody "${VERIFY[@]}"
sleep 2
forge verify-contract $FACTORY src/LegalBodyFactory.sol:LegalBodyFactory "${VERIFY[@]}" \
  --constructor-args $(cast abi-encode "constructor(address,address,address)" \
    $IMPL $REGISTRY $CONTROLLER)
sleep 2
CREATE=$(cast sig "createLegalBody(uint256,address,uint256,bytes32,uint256,bytes)")
SCHEDULE=$(cast sig "scheduleOperatingAgreementUpdate(address,bytes32,uint256,bytes)")
PUBLISH=$(cast sig "publishVersion(address)")
WITHDRAW=$(cast sig "withdrawVersion(uint256)")
forge verify-contract $CONTROLLER src/NoviController.sol:NoviController "${VERIFY[@]}" \
  --constructor-args $(cast abi-encode \
    "constructor(uint48,address,address,bytes4[],bytes4[],address[])" \
    $DELAY $ADMIN $EXECUTOR "[$CREATE,$SCHEDULE]" "[$CREATE,$SCHEDULE,$PUBLISH,$WITHDRAW]" \
    "[$FACTORY,$FACTORY,$FACTORY,$FACTORY]")
```

The constructor arguments are the deploy's own, in the order `DeployMinimal.s.sol` passes them:
the controller is given the executor's two grants, then the four pins (the two grants and the two
release selectors), each pinned to the factory.

The legal bodies are copies of one proxy. Verify the first one created as the standard
`ERC1967Proxy`, built with the implementation and no setup data:

```bash
forge verify-contract <first legal body> ERC1967Proxy "${VERIFY[@]}" \
  --constructor-args $(cast abi-encode "constructor(address,bytes)" $IMPL 0x)
```

Every later body has the same code, and the explorer matches it from its own records once asked.
Ask for each one, two seconds apart; the command prints the explorer's status, and a `429` means
ask for that body again a minute later:

```bash
curl -s -o /dev/null -w "%{http_code}\n" "$EXPLORER/api/v2/smart-contracts/<legal body>"
```

## Record the deployment

1. Fill `back/addresses.arc-mainnet.json` from the printed block: `legalBodyImpl`,
   `legalBodyFactory`, `noviController`. Fill `rpc`, `explorer` and `updatedAt` too.
2. Fill `controllerDeployTx` and `controllerDeployBlock` from the controller's receipt. The printed
   block leaves both empty: the simulation knows neither the hash nor the block the transaction
   lands in.

   ```bash
   TX=$(jq -r '.transactions[] | select(.contractName=="NoviController") | .hash' \
     broadcast/DeployMinimal.s.sol/5042/run-latest.json)
   echo $TX                                                         # controllerDeployTx
   cast receipt $TX blockNumber --rpc-url <arc mainnet rpc url>     # controllerDeployBlock
   ```

3. Set the backend environment for the mainnet box. Leave `FACTORY_ADDRESS` unset: there is no
   full-product factory on mainnet, and the backend's Minimal-only mode is the one that boots
   without it.

   With `FACTORY_ADDRESS` unset the box creates no agent and no company for agents:
   `POST /onboard`, `POST /companies` with no `for`, and the tool `create_company` are refused
   before anything is created. A company for a legal body (`for: "legal_body"`) is the only company
   this box forms. After the start, check it once, signed in with any account (`TOKEN` is the
   `token` of the `auth/verify` answer, `back/backend/README.md`, "Auth"). The body has a `partyId`
   and no `for`. Any value will do: the refusal comes before the party is looked up.

   ```bash
   API=<the box's API origin>
   curl -s -w "\n%{http_code}\n" -X POST "$API/companies" -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{"partyId":"check"}'
   ```

   It answers `400`, code `validation_error`, with the message that begins "a company for agents
   is not available on this deployment: it serves the legal-body product only". Nothing is
   created. Another 400, such as `partyId is required`, is the body's own check and not this one:
   send the body as above.

   ```bash
   ARC_NETWORK=mainnet
   ARC_CHAIN_ID=5042
   # The backend reads its RPC endpoint from this variable on every network, mainnet included.
   ARC_TESTNET_RPC_URL=<arc mainnet rpc url>
   IDENTITY_REGISTRY=0x8004A169FB4a3325136EB29fA0ceB6D2e539a432
   LEGAL_BODY_FACTORY_ADDRESS=<legalBodyFactory>
   CONTROLLER_ADDRESS=<noviController>
   CONTROLLER_DEPLOY_TX=<the transaction hash from step 2>
   CONTROLLER_DEPLOY_BLOCK=<the block number from step 2>
   # FACTORY_ADDRESS stays unset
   ```

   `CONTROLLER_DEPLOY_BLOCK` is the block the controller's creation landed in, the same value as
   `controllerDeployBlock` in the addresses file. Boot looks `CONTROLLER_DEPLOY_TX` up in that
   block rather than by hash, because the public RPCs stop serving old transactions by hash. It
   refuses unless the transaction created exactly `CONTROLLER_ADDRESS`, and starts the
   `WILDCARD_ROLE` ledger at that block, so the pair is the proof of where the role history begins.

   This block is not the whole mainnet configuration. `ARC_NETWORK=mainnet` also requires the
   production formation provider block (the doola variables with `DOOLA_ENVIRONMENT=production`),
   `NOVI_ATTESTATION_KEY`, `FORMATION_PII_KEY` and `IDENTITY_NAME_HMAC_KEY`. The backend's
   `back/backend/.env.example` is the complete list, and where it disagrees with this runbook, it
   wins.

   It also requires the checks of names and wallets (`docs/runbooks/screening.md`, section 7):
   `OPENSANCTIONS_API_KEY`, and the five screening settings:

   | Setting                         | On mainnet                                                                 |
   | ------------------------------- | -------------------------------------------------------------------------- |
   | `SCREENING_WALLET_PROVIDER`     | Required: `opensanctions`. `trm` is not available in this build.           |
   | `TRM_API_KEY`                   | Unset: it is for `trm`, once that is available. A secret.                  |
   | `SCREENING_NAME_RECHECK_DAYS`   | Optional, default 30 (1 to 90).                                            |
   | `SCREENING_WALLET_RECHECK_DAYS` | Optional, default the names' period with `opensanctions`.                  |
   | `SCREENING_ON_SANDBOX`          | Unset or `false`: the box refuses to start with `true`.                    |

   With `SCREENING_WALLET_PROVIDER=trm` the box refuses to start ("the trm wallet provider is not
   available in this build: set SCREENING_WALLET_PROVIDER=opensanctions").

   A door asks the provider again whenever a verdict is more than a day old, and a clear verdict
   stays good for its period plus six days while the provider is down. After the start, check that
   the boot line `screening_configured` says `enforce: true` and names both providers, and that
   `npm run cli -- scheduler:list` names `screening_recheck`, the hourly re-check.

   The access list is on by default with `ARC_NETWORK=mainnet` (`ACCESS_LIST_REQUIRED` unset): add
   the first addresses with `access:add` before the opening, and check that the boot line
   `access_list_configured` says `required: true` (`docs/runbooks/access-list.md`).

   `CONTROLLER_EXECUTOR` from the deploy must be the address derived from the box's
   `PLATFORM_PRIVATE_KEY`; otherwise the box relays from a key the controller does not recognize.

   Put these variables in the box's environment before you deploy the backend release that needs
   them. Every backend process refuses to start when `CONTROLLER_ADDRESS` is set without its
   deploy transaction and block.

   At start the backend also reads the factory's list of versions. It refuses to start unless the
   factory lists at least one version of the legal body's code, both release selectors are pinned
   to the factory, and the executor holds neither. The boot line for the legal-body factory states
   the number of versions it found.

   If `LEGAL_BODY_AGREEMENT_VERSION` names the Legal Body Charter (`2026-11-draft-6`), the backend
   proves at start that this factory creates legal bodies as that text describes them, and refuses
   to start if one fact does not hold. The refusal names the fact. It reads that the factory's
   first version is the code a legal body is created on, that every legal body is created from
   one creation code at the address the factory predicts, that the code is locked, that an
   upgrade can be carried out for thirty days, what the guardian signs for an upgrade and for its
   cancel, and the bounds of the amendment delay. It does not compare that creation code with the
   ERC-1967 proxy's: the deploy script makes that comparison, in the build that deployed the
   factory. What the factory created is checked on each body instead, every time the service
   states one: its runtime code is the standard proxy and its implementation slot names the
   version the factory records. When not, the API logs `legal_body_code_mismatch` and the
   monitor, which checks every body in turn, pages CRITICAL under the same name.

   If the factory lists more than one version, the start goes on and logs a warning: the
   agreement describes the first version. Read the agreement against each later version before a
   guardian is offered an upgrade to it.

   The monitor records the factory's version 1 as `legal_body_version_published` at INFO when a
   scan reaches the deploy block. Its first scan starts `MONITOR_LOOKBACK_BLOCKS` (5,000 by
   default) before the head, so a monitor started later than that after the deploy never sees
   it. Neither does a monitor that already runs, its cursor past the deploy block, when the
   factory joins its watch list: it reads the factory from its cursor on. Any later
   `legal_body_version_published` or `legal_body_version_withdrawn` pages
   (`docs/runbooks/controller-monitoring.md`).

   A monitor whose scan reaches the deploy block records ten INFO lines for the deploy itself,
   and pages nothing for it: the controller's first admin (`controller_role_granted` and
   `controller_default_admin_granted`), its four selector pins (`controller_bound_target_set`),
   the executor's two standing grants (`controller_role_granted`), the factory's first owner
   (`factory_ownership_transferred`) and version 1 (`legal_body_version_published`). The
   controller's eight are recognised only once the monitor proved `CONTROLLER_DEPLOY_TX` at its
   start: check `monitor_start` says `controllerDeploy: "proved"`. If it says `"not proved"`,
   with a `monitor_deploy_tx_unproved` line before it, the six of the admin and the pins page as
   CRITICAL and the two grants as WARN. Fix `CONTROLLER_DEPLOY_TX` and `CONTROLLER_DEPLOY_BLOCK`,
   and compare each paged event with the deploy transaction by hand.

## Rollback

- **Replace the factory.** The replacement is a fresh run of `DeployMinimal.s.sol`, following this
  runbook from the top: a new controller, a new factory and a new version 1, each checked by the
  script before it reports success. The backend then names the new controller, its deployment
  transaction and block, and the new factory. The old controller and the old factory are not
  touched. Bodies created by the old factory keep their status, their pointer and their
  guardian's veto and dissolve, and an amendment already scheduled on one still executes. The
  backend serves one controller, so it schedules no new amendment on them: a factory replacement
  is a migration notice to every guardian. A guardian can still move such a body to a version the
  old factory already lists. On the old controller, `publishVersion(address)` and
  `withdrawVersion(uint256)` stay pinned to the old factory, so a version can still be published
  or withdrawn there with the same ceremony.
- **Re-key a role.** The admin can revoke and grant the selector roles, and hand the admin role
  over after the admin delay.
- **Nothing else is reversible.** The implementation, the factory's registry and its version 1,
  and the controller's code are fixed. A wrong registry or implementation needs a new deploy. The
  code of a body that exists changes only through a published version and that body's guardian's
  signature.
  No contract in this deploy holds funds, so nothing needs recovering.
