# Runbook — the legal-body check

A seller on World's AgentKit can ask whether a verified unique human vouches for the address
about to pay it; this ships the second question, "does a registered legal body stand behind
that address, and does Novi state its standing as active?", as a public lookup, a
seller policy and a demo (design 2026-09-10, D1–D8). The configured seller is untouched: the wall pins its own.

## The public lookup

`GET /legal-bodies/:address` is mounted on the API app at the root, beside `/transparency` (`api/app.ts` →
`mountLegalBodyRoutes`), so it answers wherever the API answers. Two hosts reach it.
`https://api.novicorpus.com/legal-bodies/<address>` is the box directly, and the URL the code hands out wherever
`PUBLIC_API_URL` is set (`main.ts` composes `how.lookup` from `cfg.publicApiUrl ?? cfg.metadataBaseUrl`) — use it for
anything that reads headers, caches or runs in a browser. `https://www.novicorpus.com/backend/legal-bodies/<address>`,
the Vercel proxy other public surfaces use, forwards allowlists only (`interface/src/lib/proxyHeaders.ts`): no CORS
header (a browser-side seller gets a CORS error, not an answer), no `Cache-Control`, and no `X-NOVI-LEGAL-BODY` until
the interface at HEAD is deployed. `links.metadata` stays on `METADATA_BASE_URL` either way.

**A known active body** — agent 843704 (TestMB2), the first Novi legal body registered in AgentBook (2026-09-09). An
address we have no entity for answers 200 with four keys and nothing else, echoed EIP-55-checksummed; a bad one
answers 400 (all-lowercase or EIP-55 only, viem `isAddress(a, {strict:true})`, never silently re-cased).

```bash
curl -s https://api.novicorpus.com/legal-bodies/0xeE85Fd00521d1Aa4c510BDdAb78F375830119354
# {"address":"0xeE85Fd00521d1Aa4c510BDdAb78F375830119354","legalBody":true,"standing":"active",
#  "agentId":"843704","publicId":null,"name":"TestMB2","network":"testnet","links":{"transparency":
#  "https://www.novicorpus.com/transparency","metadata":null},"formation":null,"checkedAt":"…"}
curl -s https://api.novicorpus.com/legal-bodies/0x000000000000000000000000000000000000dead
# {"address":"0x000000000000000000000000000000000000dEaD","legalBody":false,"standing":null,"checkedAt":"…"}
curl -s https://api.novicorpus.com/legal-bodies/0xnope
# {"error":"validation_error","message":"address must be a 20-byte hex address, either all-lowercase or EIP-55 checksummed"}
```

**Every field of the 200 for a body**: `address` (echoed EIP-55), `legalBody`, `standing`, `agentId` (a decimal STRING
— a uint256 token id), `publicId`, `name`, `network`, `links` (`transparency`, plus `metadata` =
`<METADATA_BASE_URL>/metadata/<publicId>`, null when the row has no `publicId`, as above), `formation`, `checkedAt`,
and nothing else. `formation` is null when the entity has no company and otherwise carries FOUR fields — `filed`,
`einIssued`, `status`, `environment` (`sandbox` beside the status on purpose, so a sandbox filing can never read as a
Wyoming company) — never the EIN, never the filing number. `standing` is what the chain says at that moment: `active`
only when `legalStatus == 0` and the treasury is not paused, `inactive` on a definitive negative, `unknown` when the
read failed — never guessed, never memoised.

**Throttling, freshness, 503, 404.** Two token buckets, both spent on a memo MISS only (a hit reads no chain): a
per-client `TokenBucket(10, 0.5)` keyed by the LAST `X-Forwarded-For` entry, the one the proxy in front of the API
appended (`"direct"` if none; 2000 keys), in front of one process-wide `TokenBucket(30, 1)`. Either refuses identically —
`{"error":"rate_limited","message":"try again in a few seconds"}`, 429 — so a caller never learns which, and one ops
line per 60 s names it. A definitive 200 carries `Cache-Control: public, max-age=15`, matching the 15-second
per-address memo; `standing: "unknown"`, the 400, the 429 and the 503 carry `no-store`. The 503 —
`{"error":"unavailable","message":"could not check right now; try again shortly"}` — comes only from the local
database: a failed read, or for a Minimal legal body (below) a failed write of a Charter's first publication; every
chain failure is `unknown`, not a throw. A deployment with NO resolver wired never mounts the
route, so it answers 404 — a fourth non-200, read as `null` by the checker like the other three.

**A Minimal legal body** (one the legal-body factory created for an ERC-8004 agent whose owner brought a company they
already own: a Wyoming LLC or a Wyoming DAO LLC). The branch exists only where the legal-body feature is on
(`LEGAL_BODY_FACTORY_ADDRESS` and `CONTROLLER_ADDRESS`) AND `NOVI_ATTESTATION_KEY` is set: `main.ts` builds
`legalBodyStatements` from those. Without it
the address route answers exactly as above and `GET /legal-bodies/by-agent/:agentId` is a 404. It is asked only for an
address the full-product resolver does not know, so every full-product answer is unchanged. Its candidates are the
agents whose legal-body rows record the address as the identity owner, then those whose logged statements record it
as the agent's wallet (at most 5); one snapshot reads their wallets, and only an agent whose `getAgentWallet` is that
address, read fresh and again at the statement's own block, gets a statement (the first 3 confirmed; an `active` one
is preferred). An address for which neither the agent's wallet nor a pot (below) answers is asked last as a legal
body's own address: `GET /legal-bodies/<legal body's address>` answers that body's statement, made fresh for the row's
agent, with `treasury: null` (the treasury block is always about the address asked) and the pot on the record, unless
the agent now states a newer legal body: a replaced body's address answers `legalBody: false`. An address no row
records as a legal body costs one indexed database read and no chain read. The answer then carries the signed
statement (`docs/identity/legal-body-statement.md`): `standing` may
also be `pending`, `name` is the statement's `legalName` (empty until it may be shown), `links.metadata` and
`formation` are null, and `links.statement` is the by-agent URL. A signed statement is memoised whatever its
standing, a signed `unknown` included, and served `public, max-age=15`, except beside a `charter` block that reads
`published`, `not_published` or `unavailable`: that answer is `no-store`, memo hit or not. A memoised answer about a
legal body is replayed only if no change of its grant (the Guardian's narrowing or revocation) was written in or after
the second it was made: one database read per such hit, on both routes, whose failure is the 503. A chain failure answers
`unknown` with `statement: null` and `agentId: null`: `no-store`, never memoised, no statement-log row. It can rest on
candidates the chain could not confirm, so it is not a yes. The 503 still means the local database. The by-agent route
has its own 15-second memo, and shares both token buckets: one token from each per miss, however many reads the miss
makes. Its 400 is
`{"error":"validation_error","message":"agentId must be a decimal token id of at most 78 digits, without leading zeros"}`.
A wallet that is not the identity owner is found by address only after a by-agent miss has logged it, and after the
address's own 15-second memo of `legalBody: false` has passed.

```bash
curl -s https://api.novicorpus.com/legal-bodies/by-agent/<agentId> | jq '.legalBody, .standing, .statement.message.bindingState'
curl -s https://api.novicorpus.com/legal-bodies/by-agent/<agentId> | jq '.charter.status, .charter.grants[0].state'
curl -s https://api.novicorpus.com/legal-bodies/by-agent/<agentId> | jq '{status: .charter.status} + ((.charter.grants[0] // {}) | {version, state, revokedAt, history: [(.history // [])[] | {version, until}]})'
```

## The agent's own wallet at the link

A legal body is created only for an agent whose identity names a wallet of its own: the wallet the identity
registry answers for `getAgentWallet` must be set, and it must not be the guardian's wallet. A guardian who registered
the identity from their own wallet leaves that wallet named as the agent's, so the link waits until the identity's
owner sets the agent's wallet with `setAgentWallet` and that wallet's signature.

The refusal code is `agent_wallet_required`. The link message door (`POST /legal-body-orders/:id/link-message`)
answers it as a 409, and the MCP tool `get_link_message` passes the same code and sentence through; the submit
(`POST /legal-body-orders/:id/link`, and `submit_link`) answers `status: "refused"` with that code and a `detail`
naming the identity's owner and the wallet it read. Nothing is written either way: the order stays a draft. What an
operator answers: the guardian sets the agent's wallet from the website's step "Your agent's wallet", which shows
before the link; for a legal body that already exists, from its done page, the card "Set your agent's wallet". The
rule is at the link only: it does not touch a legal body created before it.

To read the wallet an identity names (here on Arc testnet, with the public RPC):

```bash
cast call 0x8004A818BFB912233c491871b3d84c89A494BD9e "getAgentWallet(uint256)(address)" <agentId> \
  --rpc-url https://rpc.testnet.arc.io
# the zero address, or the guardian's own address: the link answers agent_wallet_required
# any other address: the agent has a wallet of its own
```

## The company's pot

**What the `pot` block says.** The guardian of a linked legal body may create the company's pot: a Safe
(v1.4.1) whose only owner is the guardian, with Safe's AllowanceModule (v0.1.1) letting the agent's own key take USDC
from it up to a ceiling in each thirty-day period. The guardian's wallet signs and sends every transaction from the
web app; Novi Corpus holds no key to the Safe or to the agent's key, holds none of the money, and only notes the
Safe's address and reads the Safe from the chain. The `pot` block of a lookup is what that read found, at the
statement's own block: it sits beside the signed statement, outside it, and is not signed.

It is served by `GET /legal-bodies/by-agent/<agentId>` and by `GET /legal-bodies/<agent's wallet>` (the body's pot on
the record), and `GET /legal-bodies/<pot address>` answers the same legal body for a pot that body declared once
that address holds a pot's code (an address noted and never created leads nowhere; the ops line says
`"matchedBy":"pot"`), unless the body's agent now states a newer legal body (a replaced body's pot leads nowhere by
its address) or the pot, still on the record, no longer reads as the guardian's alone. An answer found by a pot's
address carries `treasury: null`: the treasury block is always about the address asked. Its states:

- `ceiling_read`: the ceiling (`ceilingUnits`), what was taken in the current period (`spentUnits`), the period's
  end (`periodEndsAt`, unix seconds), what the pot holds (`balanceUnits`), `readAtBlock`, `readAt`, `declaredAt`
  and `birth`. Units are USDC's 6 decimals, as decimal strings.
- `stopped`: the allowance is switched off (the module is off, or the agent's key is no longer listed); what it holds.
- `limits_not_read`: a pot of the guardian's alone with something the rules do not read past (another add-on, a
  guard, another fallback handler, an approval to the agent's key, another key, another token, another period), or
  any pot while the pot is switched off on this deployment (below). No amount.
- `former`: a pot the body declared that is no longer the one on the record (taken off it, or replaced by a later
  note), with `declaredAt` and `endedAt`. Served only by a lookup by that pot's own address, which still leads to the
  body.
- `unavailable`: the chain could not be read just now. No claim at all, never memoised.

`pot` is null when no pot is on the record (none noted, or taken off), when the noted address holds no code yet,
when the Safe is not the guardian's alone (another owner, another threshold, other code), and beside a statement not
in force.

**The periods are fixed.** Each thirty-day period starts where the last one ended, counted from the minute the
ceiling was first set (the module's `lastResetMin`); what was not taken does not carry over. So the agent's key can
take the whole ceiling in the last minutes of one period and the whole ceiling again at the start of the next: twice
the ceiling within a few minutes is possible around a period's end. A change of the ceiling keeps the current period
and what was taken in it; "Start again" and a new key start a new period at the minute they are mined, with
nothing taken yet. That holds even for a key someone removed outside the site with `removeDelegate(key, false)`
(which keeps the key's allowance, its period's start and what was taken in it): the guardian's click reads that key's
allowance, and when any of its amount, spent, period or last reset is not 0, the restore deletes it first
(`deleteAllowance`, the nonce kept). A key still listed is removed with its allowance first, as before.

**The reading rules**, in this order, the first that applies decides (`potReading` in
`back/backend/src/legalBody/safePot.ts`; the website holds the same list):

1. No code at the address: `absent` (the record serves nothing).
2. The code is not a Safe proxy's, or its singleton is not SafeL2 v1.4.1, or its owners are not exactly the
   guardian, or its threshold is not 1: `not_the_guardians` (the record serves nothing).
3. Its modules are neither none nor exactly the AllowanceModule, or the list goes on: `limits_not_read`
   (`other_module`).
4. A guard is set: `limits_not_read` (`guard_set`).
5. The fallback handler is not Safe's CompatibilityFallbackHandler v1.4.1: `limits_not_read` (`other_handler`).
6. The pot has approved the agent's key on USDC: `limits_not_read` (`usdc_approved`).
7. No module: `stopped` (`module_off`).
8. No delegate, and the list ends there: `stopped` (`no_delegate`).
9. The delegates are not exactly the agent's wallet, or the list goes on, or the agent's wallet is the guardian's:
   `limits_not_read` (`other_delegate`).
10. The key's tokens are not exactly USDC: `limits_not_read` (`other_token`). This also closes an allowance on the
    native coin.
11. The period is not 43,200 minutes: `limits_not_read` (`other_period`).
12. Any of the allowance's five fields is not a number: `limits_not_read` (`other_period`). Otherwise
    `ceiling_read`.

The module's own answers are never enough: after `disableModule` it still answers the key and a live-looking
allowance, and after `removeDelegate` it still lists the token. Rules 3 and 7 read the Safe's own module list first
for that reason. The rules are applied only to an address the server recomputed itself from the birth details.

**Recomputing a pot's address from `birth`, without trusting Novi Corpus.** `birth` gives the guardian, the agent's
wallet it was set up for (its first key), the token, the first ceiling in units, the period (43,200), the salt
number, and the five contracts. The initializer is
`setup([guardian], 1, multiSendCallOnly, multiSend(enableModule(allowanceModule) to the zero address, addDelegate(agentWallet), setAllowance(agentWallet, token, ceilingUnits, 43200, 0)), fallbackHandler, 0x0, 0, 0x0)`,
each part of the batch packed as operation 0 (uint8), to (address), value 0 (uint256), the data's length (uint256)
and the data. The salt is keccak256 of keccak256(initializer) followed by the salt number as 32 bytes. The address is
CREATE2 of `proxyFactory` with that salt and keccak256 of the factory's `proxyCreationCode()` followed by `singleton`
as a 32-byte word. With `cast` alone (these values are vector V3, whose address is
`0x4A13bC20E8596009CA37B897Aaf654C5e0b8e87D`; put the `birth` values in their place):

```bash
GUARDIAN=0x15D4EE6F84b6bf8ceE5A24cCb19FDF8257c22b0A AGENT=0x2dDcf8da463526614b9FA5E87Db259a3Bf06667C
TOKEN=0x3600000000000000000000000000000000000000 CEILING=50000000 SALT=1
FACTORY=0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 SINGLETON=0x29fcB43b46531BcA003ddC8FCB67FFE91900C762
HANDLER=0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99 MULTISEND=0xA83c336B20401Af773B6219BA5027174338D1836
MODULE=0xAA46724893dedD72658219405185Fb0Fc91e091C RPC=https://rpc.testnet.arc.io
ZERO=0x0000000000000000000000000000000000000000
part() { local data=$(cast calldata "$2" "${@:3}"); cast abi-encode --packed "f(uint8,address,uint256,uint256,bytes)" 0 "$1" 0 $(( (${#data} - 2) / 2 )) "$data"; }
BATCH=$(cast calldata "multiSend(bytes)" $(cast concat-hex \
  $(part $ZERO "enableModule(address)" $MODULE) \
  $(part $MODULE "addDelegate(address)" $AGENT) \
  $(part $MODULE "setAllowance(address,address,uint96,uint16,uint32)" $AGENT $TOKEN $CEILING 43200 0)))
INIT=$(cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" \
  "[$GUARDIAN]" 1 $MULTISEND $BATCH $HANDLER $ZERO 0 $ZERO)
SALTHASH=$(cast keccak $(cast concat-hex $(cast keccak $INIT) $(cast to-uint256 $SALT)))
INITCODEHASH=$(cast keccak $(cast concat-hex $(cast call $FACTORY "proxyCreationCode()(bytes)" --rpc-url $RPC) \
  $(cast abi-encode "f(address)" $SINGLETON)))
cast compute-address $FACTORY --salt $SALTHASH --init-code-hash $INITCODEHASH
# Computed Address: 0x4A13bC20E8596009CA37B897Aaf654C5e0b8e87D
# INITCODEHASH is 0xe298282cefe913ab5d282047161268a8222e4bd4ed106300c547894bbefd31ee on Arc testnet and mainnet
```

**The read for an operator** (run on 24 Nov against the real Safe of the testnet run): the five numbers are the
ceiling, what was taken in the current period, the period in minutes, the minute the period started, and a counter.
The module answers them even when the Safe has switched it off, so read the Safe's modules too
(`getModulesPaginated(0x0000000000000000000000000000000000000001,10)`).

```bash
cast call 0xAA46724893dedD72658219405185Fb0Fc91e091C "getTokenAllowance(address,address,address)(uint256[5])" \
  <pot> <agent wallet> 0x3600000000000000000000000000000000000000 --rpc-url <rpc>
```

**The start-up check, and the pot's switch.** At boot the server reads the code of the seven contracts the pot is
built from (SafeL2, the proxy factory, the fallback handler, MultiSendCallOnly v1.5.0, the AllowanceModule,
Multicall3, and USDC's proxy) and compares keccak256 of each with the pinned hash. It never stops the server: it is
started and not awaited, so legal bodies, formation and everything else run whatever it finds, and only the pot is
switched on or off. Every failed check is tried again, and the pot is offered only once one check verifies all seven
hashes. The boot log says which, at every check:

- `[boot] pot contracts verified on-chain: 7 code hashes on chain <id>`: the pot is offered,
  `/config.legalBodies.pot` is `true`.
- `[boot] pot contracts NOT verified: unreadable: ...`: a node could not be read. The pot is off, and the check is
  tried again a minute later.
- `[boot] pot contracts NOT verified: mismatch: ...`: a contract holds no code or other code (the line names it, its
  address and both hashes). The pot is off, and the check is tried again ten minutes later.
  Investigate a mismatch first: a restart only checks again.
- `[boot] pot contracts NOT verified: unexpected <Name>: ...`: the check threw an error of another kind (its name
  and the first line of its message follow; a line ending in "not an error" means it threw something else). It is
  a bug or an environment fault, never a verdict on the contracts. The pot is off, and the check is tried again ten
  minutes later. Investigate first.
- `[boot] pot kept off by LEGAL_BODY_POT=off: its seven contracts are not checked`: the setting below.

Each check also writes one ops line (and the setting one, at boot), with a level, a code and counts, never a
contract, an address or a hash. The API's forwarder, when it is on, posts the CRITICAL ones to the alert channel
(`controller-monitoring.md`, "The API's CRITICAL lines"):

- `legal_body_pot_off` `{"level":"error","severity":"CRITICAL","code":"mismatch"}`, or `"code":"unexpected"`: at
  every such check, so every ten minutes while it lasts. CRITICAL from the first.
- `legal_body_pot_off` `{"level":"warn","code":"unreadable","consecutive":<n>}`: at every check that could not read
  the node, `n` counting them in a row. A warning for the first four; from the fifth in a row, four minutes or more
  after the first (a read that fails can take the node's timeout before the minute's wait starts),
  `"level":"error","severity":"CRITICAL"`. Any other outcome, a mismatch or another error included, starts the count
  again.
- `legal_body_pot_off` `{"level":"warn","code":"setting"}`: once at boot, with `LEGAL_BODY_POT=off`. An operator's
  choice, not CRITICAL, so never posted.
- `legal_body_pot_on` `{"level":"info","afterFailures":<n>}`: a check verified and the pot is offered; `n` is the
  failed checks of every kind since the boot (0 when the first check verified). Not posted.

The channel posts each key (`legal_body_pot_off|code=mismatch`, `|code=unexpected`, `|code=unreadable`; the count is
not part of it) once, then at most once an hour with `repeats`: a mismatch that lasts is one post an hour, and six
`legal_body_pot_off` lines an hour in the journal.

In short: the pot comes back by itself. Whatever failed (a node that cannot be read, tried again once a minute; a
mismatch or another error, every ten minutes), the first check that verifies the seven hashes offers the pot with no
restart and writes `legal_body_pot_on`. Nothing posts that it came back: read `/config.legalBodies.pot`, or the last
pot line of the journal, `journalctl -u legalbody-api | grep -E 'legal_body_pot_(on|off)' | tail -1`, which also
says why the pot is off.

**Keeping the pot off.** Set `LEGAL_BODY_POT=off` in the backend's `.env` and restart `legalbody-api` (after a long
uptime, run `npm run ledger:prefill` first: `controller-monitoring.md`, the deploy order). The setting makes the note
door and the agent's two MCP tools answer `pot_not_offered`, and stops no take on the chain (next paragraph). No
check is run and the pot is off for the life of the process, whatever the contracts say; the boot writes its line and
one `setting` warning. `on`, blank or unset is the default; any other value (`OFF`, `false`, `0`) refuses the boot
with a line that holds `Invalid config: LEGAL_BODY_POT`. The setting is read at boot only: to offer the pot again,
set it to `on` (or remove it) and restart. Nothing reminds an operator that the setting is `off`: its warning is
written once, at boot, and never posted, and `/config.legalBodies.pot` reads `false` as it does after a failed check.

While the pot is off, after a failed check or by the setting: `/config.legalBodies.pot` is `false` and the website
offers no pot and no action on one, apart from the exit card below; the note door and the agent's two MCP tools
answer 409 `pot_not_offered`; the Guardian's read of the body's notes (`GET /legal-body-orders/:id/pot`) and the
take-off door still answer, so a pot on the record can always be taken off it; and the record still names a pot
that holds a pot's code, with "Its limits were not read." and no amount. This holds for every pot on the record, one
the Guardian stopped included: while the pot is off the record gives no ceiling, no amount taken and no balance. Off
changes nothing on the chain: a pot that exists keeps its allowance, and the agent's key can still take from it by
calling the allowance contract itself. Only the Guardian stops an allowance, with "Stop the allowance" on the exit
card, which works while the pot is off.

**The doors and their refusal codes.** The sentences are in `back/backend/src/legalBody/sentences.ts`.

- `POST /legal-body-orders/:id/pot`, the note, before the setup transaction (after the real-human check and the
  doors' throttle): 409 `pot_not_offered`; 404 `not_found`; 409 `order_closed`, `legal_body_revoked`,
  `other_deployment`; 400 `pot_invalid`, `pot_declaration_required`; 409 `pot_chain_unsupported`; 500
  `agreement_unreadable`, `grant_unreadable` (the body's stored agreement, or its grant, no longer reads back: for
  any address, a re-post and a put-back included; on the October texts only the first can occur); 409
  `grant_revoked`, `pot_grant_ended`, `grant_allows_no_spending` (the grant holds the pot, see "The pot and the
  grant" below: no new pot, where new is an address the body has not declared, or one it declared that holds no
  code yet), `ceiling_above_grant` (an address the body has not declared, against the grant as it stands: version
  1, or its last narrowing), `pot_address_mismatch` (also a first key that is not the registry's), `pot_taken`
  (another legal body noted this address), `pot_exists` (one pot for life: another noted pot of this body holds
  code), `pot_pending` (a pot noted earlier is still being set up: it is finished at its own address),
  `agent_wallet_required`; 503 `chain_unavailable`; 429 `rate_limited`.
- `GET /legal-body-orders/:id/pot`: 404 `not_found`; otherwise `{ "pot": null }` or the latest note.
- `POST /legal-body-orders/:id/pot/off-record`: 404 `not_found`; 409 `pot_not_on_record`. Any state, any deployment,
  whatever the switch: a guardian may always take a claim back. The pot itself, its money and its allowance are
  untouched.
- MCP `get_pot` and `prepare_pot_take`: 409 `pot_not_offered`; 404 `not_found`; 409 `pot_not_declared`; 400
  `pot_take_invalid`; 409 `pot_take_body_not_in_force`, `pot_chain_unsupported`, `pot_take_bad_payee`,
  `pot_not_readable` (the reading is not `ceiling_read`), `pot_take_over_ceiling`, `pot_take_over_balance`; 500
  `internal_error` (a note whose birth details do not give its address); 503 `chain_unavailable`.
  `prepare_pot_take` also reads the grant as it stands, after the payee and before any read of the registry or the
  chain: 409 `pot_take_grant_not_in_force` (the Guardian revoked the grant, or its last day has passed),
  `pot_take_grant_allows_no_spending`; 500 `agreement_unreadable`, `grant_unreadable` (as at the note door: the
  agreement is read for every body, the October texts included). Before any of these, an argument of the wrong type
  or a missing one (an amount sent as a number, no payee) is refused by the tool's schema: an input error that names
  the field, with no code. `pot_take_invalid` is for a text the door's rule refuses ("1.5", "0", the zero
  address). `get_pot` is a read and answers for a body in any state and under any grant, and reads no grant; a take
  is prepared only for a body in force whose grant, if it has one, does not hold the pot. The prepared take is sent
  by the agent's key itself, to the AllowanceModule, with an empty signature and a gas limit of 200,000.

**The pot and the grant.** The grant holds the pot when the Guardian revoked it, or its last day (UTC) has passed, or
it allows none of buying, paying and engaging contractors: checked in that order, the first that applies names it
(`revoked`, `ended`, `no_spending`). A body whose agreement states no grant, every body on the October texts, is
never held. The server reads the grant as it stands in full, every change's signature included, on every take and
every note, and remembers nothing between reads (`grantStanding` in `back/backend/src/legalBody/pot.ts`). Under a
hold:

- `prepare_pot_take` prepares no take (409 `pot_take_grant_not_in_force` or `pot_take_grant_allows_no_spending`,
  one info line `legal_body_pot_take_refused`) and reads neither the registry nor the chain. `get_pot` still reads
  the pot.
- The note door notes no pot that is not on the chain yet. A new address is refused (`grant_revoked`,
  `pot_grant_ended`, `grant_allows_no_spending`). An address the body declared before, re-posted or put back, is
  answered as before only when it holds code (one more read of its code, stage `pot_code`), and gets the same
  refusal when it holds none, with nothing written. So the note of a pot noted before the revocation and never set
  up is refused after it, and the web app does not set it up, whether it was taken off the record and put back or
  never left it; its setup on the chain was never this door's to stop. A grant narrowed and still
  allowing spending caps the ceiling of a new address only, as before. Not closed: a revocation written in the few
  hundred milliseconds between a note's grant read and its write does not stop that one note; the next is refused.
- Nothing on the chain changes. The pot's allowance runs until the Guardian changes or stops it, and the agent's key
  can still call the AllowanceModule itself, with any tool: no refusal of this server reaches that call.
- The website reads the grant from `GET /legal-body-orders/:id/grant`, which answers `ended` beside `revokedAt`, at
  the server's clock. It offers no setup, a setup step left open says why no pot is set up and shows no form, and the
  card of a pot that exists keeps what the chain reads and offers only the ways out: Stop the allowance, Take the
  money back, and the record's take off or put back. Its first line says why the grant holds the pot (revoked,
  ended with its last day, or allowing no buying, paying or engaging of contractors); its second is "That does not
  stop the pot's allowance. Stop the allowance too." while Stop the allowance is offered, or "This page now offers
  only the ways out of the pot." once it is not. No new ceiling, no Start again, no new key, no money in, no
  fee money, no commands for the agent. A note refused for a hold sends the page back to read the grant, so it does
  not loop on "try again". While the pot is off (a failed check or `LEGAL_BODY_POT=off`), the page shows the exit
  card in place of the card: the same ways out, without the two lines that say why the grant holds the pot.

An agreement or a grant that no longer reads back is never read as "no grant", which would lift the hold: the take
and the note answer 500 (`agreement_unreadable`, `grant_unreadable`), for any address. On the October texts this is
new for the take and for a re-post or put-back of a declared address: a body whose stored agreement is lost answers
them 500 until the agreement is restored. The Guardian's take off the record reads no grant and still answers.

What support tells a Guardian whose grant is revoked, over, or allows no spending, and whose pot still runs: "Stop
the allowance, then Take the money back", on the legal body's page, with the Guardian's wallet. No operator can stop
the allowance.

**The exit card: Stop the allowance and Take the money back are always reachable.** They only remove rights or
pay the guardian's own wallet, so the legal body's page keeps them whatever happens to the legal body (revoked,
broken, winding down, dissolved, replaced, superseded), whatever the registry now names as the agent's wallet (none,
the zero address, the guardian's, a new key) and whatever the pot's switch says. A body still on the done page with
its full card (the switch on, linked, not revoked, no notice, a record naming a wallet of the agent's own) has "Stop
the allowance" there, and "Take the money back" while no module is on and the pot holds money: once it is stopped, and
also for a pot whose limits cannot be read with its module off and money in it (a guard, another fallback handler or
a direct USDC approval to the agent's key keeps that reading after the stop). Both cards follow that one rule.
Everywhere else the page shows the exit card:
on the done page in place of the full card, and under the closed notice (another deployment on the same chain,
replaced, superseded) or under the pointer step (its pointer cleared) that a fallen body lands on, where no public
record is read and the pot is read against the note's first key. "My agents" gives a replaced or superseded body
for which a pot was ever noted (on the record or taken off it) a row that needs attention and opens its page,
`/legal-body?order=<its id>`, where the exit card stands; the list reads the notes and no chain, so a pot noted and
never created gives the row too, and its page then offers nothing. The exit card offers "Stop the allowance" while a
key or the pot's module is listed, "Take the money back" while no module is on and the pot holds money, and "Take the
pot off the public record" while it is on the record. What it needs: a noted pot (on the record or taken off it)
whose address the browser recomputes itself from the note's birth details and the guardian, an order on the
configured chain, the pot holding a pot's code and reading as the guardian's alone. Its chain reads are the
browser's own, whatever the switch; of the server it asks only the noted pot (`GET /legal-body-orders/:id/pot`). The
website's allowlist takes the two exits for any order of this chain with the same guardian, whatever its state or
factory; every other pot call still needs a linked, not revoked order of this deployment. A noted address the browser
does not recompute shows "The address noted for this legal body is not a pot that only your wallet owns." and offers
no wallet action at all, only the take off while it is on the record, whose line says only that the record stops
showing the address and that nothing on the chain changes. The take off shows wherever the server says the pot is on
the record and the full card is not shown, except for a noted pot the page has read on the chain and found never
created: nothing of it is on the record.

**A guardian who declined the setup in the wallet.** The note is written before the wallet opens, so a guardian who
declined (or whose setup was dropped) keeps the noted pot, its address and its first ceiling: the page then asks for
that same ceiling, because another would make a second pot. The way out, said on the page: create the pot with that
ceiling and no money, then use "Change the allowance" to set the ceiling wanted, then add money. Under a grant that
holds the pot this way out is not offered: the note door refuses that note again and the page offers no setup (see
"The pot and the grant" above). No operator can clear
or change a note: the notes are append-only on purpose (one pot for life), and the database refuses a note of an
address another legal body declared.

**One action at a time on the card.** While any wallet action or record action of the pot's card is in flight, every
other button of the card is disabled. A wallet prompt that never answers holds that lock until the prompt settles
(the person approves or rejects it in the wallet) or the page is reloaded: tell a guardian whose buttons stay grey to
look for an open prompt in the wallet, then reload.

**Wording rules of the record.** Never "enforced", "guarantee" or "guaranteed" about the pot: the ceiling is "read
from the chain". Every sentence about the pot's ceiling says "in each thirty-day period" (or "the current period"),
never "per thirty days", which stays for a grant's own amounts. The stopped sentence is exactly "The agent's key
cannot take from it: its allowance is switched off." and never more: no read can show that no key at all can move
the pot's money.

**What to watch.** `legal_body_pot_declared` and `legal_body_pot_removed` (`{"legalBodyId"}`), one per note;
`legal_body_pot_unavailable` (`{"legalBodyId","errorName"}`), a chain read of the record failed;
`legal_body_pot_note_unrecomputable` (level error, `{"legalBodyId"}`), a note whose birth details do not give its
address, never served: worth an alarm; `legal_body_chain_unavailable` with a `stage` of `pot_code`,
`pot_agent_wallet` or `pot_read`, the 503 of a door or a tool; `legal_body_pot_take_refused` (level info,
`{"legalBodyId","grant"}`, `grant` one of `revoked`, `ended`, `no_spending`), one per take refused for the grant: an
agent still asking for takes under a grant that holds the pot, worth telling its Guardian to stop the allowance. The
switch's lines (above): `legal_body_pot_off` (`{"level","code"}`, with `"severity":"CRITICAL"` for `mismatch` and
`unexpected` and for `unreadable` from the fifth in a row, and `consecutive` on `unreadable`), the pot is off and the
check is tried again; with `"code":"setting"`, the operator keeps it off; `legal_body_pot_on`
(`{"level","afterFailures"}`), the pot is offered. After a deploy with the pot on, the last of these lines in the
journal is `legal_body_pot_on` (the `tail -1` command above). A `legal_body_pot_off` warning with
`"code":"unreadable"` just before it is a node that could not be read at boot and was tried again. The lines of
earlier boots stay in the journal.

## An agent's signed act

**The form's address.** `GET /legal-bodies/act-form/1` serves the form of an agent's signed act, `novi.agent-act/1`:
one fixed JSON document built from the form's module (`legalBody/agentAct.ts`), served with `Cache-Control: public,
max-age=3600`. It reads no database, no chain and no key, and takes no token of the lookups' budgets. It is mounted
wherever the Charter record is wired (`api/routes/legalBodyActForm.ts`): every deployment that serves statements, the
ones on the October texts included, where no legal body has a Charter; where statements are off, the path is a 404.
Its address is `<PUBLIC_API_URL, else METADATA_BASE_URL>/legal-bodies/act-form/1`, the same base as `text.url`, and the
`charter` block of both lookups names it as `actForm.url`, beside `actForm.record` (the agent's lookup by agent, what an
act names as its `record`) and `guardianWallet`. Any other number after `/act-form/` answers 404
`{"error":"not_found","message":"This record publishes no form under that number."}`, `no-store`;
`/legal-bodies/act-form` alone is the lookup by address's own 400 where that lookup is mounted (a resolver is wired),
and a 404 where it is not.

```bash
curl -s https://api.novicorpus.com/legal-bodies/act-form/1 | jq -r '.form, .words.version, .maxSignWindowSeconds'
# novi.agent-act/1
# 2026-12-draft-1
# 259200
curl -s https://api.novicorpus.com/legal-bodies/by-agent/<agentId> | jq '.charter.guardianWallet, .charter.actForm'
```

**The server stores no act.** No table, no door that takes an act, no list of an agent's acts, and no ops line for an
act: nothing in the API's log or database says an act was made or checked. A counterparty checks an act itself,
against the public record, with the docs page (`docs/src/content/docs/identity/agent-act.md`), the reference check
(`legalBody/agentActCheck.ts`) or the script below. An operator asked about an act reads the lookups, as the
counterparty does; the log has nothing to add.

**The script, `npm run act:check`.** From `back/backend`, on any machine with the repository: it reads no `.env` and
nothing of the box but the public record.

```bash
npm run act:check -- --act act.json --record-base https://api.novicorpus.com --attestor <attestor address> \
  [--rpc <node>] [--content <file>] [--now <unix seconds>]
```

`--record-base` and `--attestor` are the two pins: the base is https (plain http only for localhost), and the attestor
is the address `attestation_key_loaded` logs at boot, the address in the ENS record `com.novicorpus.attestor`. The
script reads the lookup by agent on the base (never the act's own `record`), the Charter text door when the act names a
Guardian Wallet, and, once the agent's statement verifies, the lookup by address of the counterparty's legal body when
the act names one, whatever the grant's counterparties line reads, with no redirect; verifies the agent's statement
against the attestor for the chain that statement names, and the counterparty's against the same attestor for that
same chain (compare it with the chain on the first line of the output); runs `checkAgentAct`; and prints the result.
Exit codes: 0 passes; 1 fails, `statement_not_verified` included
(a statement that does not verify against the attestor given: the output stops after its sentence); 2 cannot tell; 3
the record or the node could not be read, or the command is not well formed, with why on standard error. Exit 3 covers
a lookup that answers 503, a lookup that could not read the chain (`statement: null` beside `legalBody: true`, the
counterparty's included: ask again later), and a contract account whose signature check fails at the node without a
revert, an invalid opcode for example (how a node words running out of gas varies, and some wordings read as a revert,
which refuses; neither is ever read as an acceptance). `--rpc` is https too (plain http only for localhost), since the
check believes the node about an account that holds code, and it is never printed: a node's address may hold a key. Each
read is an ordinary public request, counted against the lookups' rate limits like any other.

**The page where the Guardian signs.** The website serves `/legal-body/sign-act`, where the Guardian of a legal body
signs, with the Guardian Wallet, an act the agent already signed. Everything runs in the browser, on a click: the page
reads what the script reads, with plain public GETs built from the base the website pins (never the act's own
`record`), checks the statements against the attestor it pins, runs the reference check (the website's copy,
`interface/src/lib/legalBody/actCheck/reference.gen.js`, made by `npm run gen:act-check` from `back/backend`), and
opens the wallet only when the check's one finding is `guardian_signature_missing`. When the Agent Key's signature is
not a plain signature of its key (an Agent Key that holds code, or a signature that does not recover to it), the page
asks the website's own node (`NEXT_PUBLIC_ARC_RPC_URL`, Arc testnet's public node by default), which sees the
document's digest and that signature, not the document. The server sees only those public reads, as it sees a
counterparty's (the lookups' own lines and rate limits), and writes no line for an act: the page sends it no act and
stores nothing. The page has two settings it needs, read when the website is built (a change takes a new build):

- `NEXT_PUBLIC_PUBLIC_API_ORIGIN`: the API's own absolute address, https (plain http only on this machine:
  `localhost`, `127.0.0.1` or `[::1]`), with no user, query or fragment. It must equal the base of `actForm.record`
  in the lookup's `charter` block, that is the API's `PUBLIC_API_URL`, else `METADATA_BASE_URL`: with another base
  every act fails `record_mismatch`. Unset, it follows `NEXT_PUBLIC_API_URL`, whose default `/backend` is not an
  absolute address. Setting it also moves the website's two existing public reads from the `/backend` proxy to the
  API's own origin.
- `NEXT_PUBLIC_RECORD_ATTESTOR`: the address that signs the record's statements, the address `attestation_key_loaded`
  logs at boot, in lower case or EIP-55. With another address, a check stops at "The record's statement is not signed
  by the address this website pins, or is not valid now. Nothing is signed."

With either missing or not well formed, the page shows only "This website is not set up to read the record here, so
this page checks and signs nothing." **After a deploy of the website**, open `<website>/legal-body/sign-act`: it must
not say it is not set up.

## A contract wallet as the agent's wallet: the recorded run

**What it proves.** A Safe, a wallet that is a contract account, is the agent's wallet on Arc testnet: the identity
registry accepts its signature of the wallet message, and the act check accepts its signature of one act, by asking
the Safe through a node (`Signed by: the Agent Key, an account that holds code, which accepted the signature under
ERC-1271 at block N`). The script is `back/backend/scripts/contract-wallet-act.mts`. It runs on Arc testnet only
(chain id 5042002, read from the node) and refuses any other chain before it creates or sends anything. Run it from
`back/backend`; `--rpc` is given every time. `--state` is the folder for its files and defaults to
`~/.cache/novi-contract-wallet-act`.

**Keys.** The Safe's owner key is made by `create-safe` into `<state>/owner.key`, mode 600 (the folder 700). It stays
there. Never paste it, send it or print it; the script never shows it, and refuses a key file other users can read.
Whoever holds the file controls the Safe. This is a testnet Safe that holds no money.

**1. The rehearsal, before the live run.** On a local fork of Arc testnet, with a fresh key funded by the fork itself.
It creates a Safe, sets it as a new identity's wallet, signs a wallet message and one act as the Safe, and checks both
through the same reader `act:check --rpc` uses. Paste the four lines as they are: the fork runs in the background on
port 8558 (no chain test uses it), the second line waits until it answers, and the last stops it (`$!` is the fork's
process, whatever other jobs the shell has):

```bash
anvil --fork-url https://rpc.testnet.arc.io --port 8558 --silent &
until cast chain-id --rpc-url http://127.0.0.1:8558 >/dev/null 2>&1; do sleep 1; done
npx tsx scripts/contract-wallet-act.mts rehearse --rpc http://127.0.0.1:8558
kill $!
```

It takes a few seconds and ends with one JSON object and exit 0. What must read: `"ok": true`, `"chainId": 5042002`;
`walletMessage.ownerPlainSignatureAccepted` and `act.ownerPlainSignature.accepted` both `false` (the owner's own plain
signature of the digest is not what the Safe accepts: it signs the Safe's message over the digest); `act.reader`
with `"hasCode": true, "accepted": true`; and `walletMessage.registryWallet` equal to `safe`. A node that is not an
anvil fork is refused, and the rehearsal works in its own folder under `<state>`, never touching the live
`owner.key`. The rehearsal does not use `build-act`: no legal body exists on the fork, so its act names placeholders
and only the Safe's signature is under test there.

**2. The live run.** It needs a deployment whose Charter block reads `published` (the act form exists only there), a
person with World ID and a browser, and an RPC for Arc testnet. Keep the same `--state` for all steps.

1. Make the Safe:

   ```bash
   npx tsx scripts/contract-wallet-act.mts create-safe --rpc https://rpc.testnet.arc.io
   ```

   The first run makes the owner key and, with no fee money, prints `"state": "fund"`, the owner's address and
   `needUsdc`, and exits 2. Send at least that much USDC to the owner on Arc testnet. The amount moves with the base
   fee, and each run checks again; if it is still short, it says so again. Then run the same command again: it
   prints `"state": "created"` with the Safe's address and the creation's transaction (a run after that prints
   `"state": "found"`). Keep the address.
2. In the website, on the deployment, create a legal body as usual. At the step "Your agent's wallet", choose "My
   agent has a wallet with a provider", give the Safe's address and press "Prepare the message". The page then shows
   the message to copy and how many seconds it stays valid. Save the copy to a file, `wallet-message.json`, in the
   state folder.
3. The message lives about 270 seconds, and the page offers the send only while at least 30 seconds are left: under
   that, it reads the message as expired. Run, at once:

   ```bash
   npx tsx scripts/contract-wallet-act.mts sign-message --rpc https://rpc.testnet.arc.io --file <state>/wallet-message.json
   ```

   It refuses any file that is not the page's message as copied, a message that does not name this Safe, and a
   deadline that has passed. It asks the Safe itself and simulates the registry's `setAgentWallet` before it prints,
   so a `signature` is printed only if both accept, with the `registry` it was made for. Paste that `signature` in
   the page's field "The signature" and press "Write the wallet on the identity" while at least 30 seconds are left.
   If the time runs out, press "Prepare the message" again, save the new copy over `wallet-message.json`, and run the
   command again. The page checks the signature against the Safe once more before it sends.
4. Finish the legal body as usual. When it is active, read `GET /legal-bodies/by-agent/<agentId>` on the
   deployment: the statement must name the Safe as `agentWallet` with `agentWalletIsContract` true, and the `charter`
   block must read `published`.
5. Write what the act is about to a file, for example one line in `<state>/act-content.txt` ("purchase order 1: two
   hours of compute"). Then build the act from the live record, and sign it as the Safe:

   ```bash
   npx tsx scripts/contract-wallet-act.mts build-act --rpc https://rpc.testnet.arc.io \
     --record-base <the deployment's API address> --agent <agentId> --kind buy --amount 150.00 \
     --content <state>/act-content.txt --out <state>/act-typed-data.json
   npx tsx scripts/contract-wallet-act.mts sign-act --rpc https://rpc.testnet.arc.io \
     --file <state>/act-typed-data.json --out <state>/act.json
   ```

   `build-act` reads `<record-base>/legal-bodies/by-agent/<agentId>` (https; plain http only for localhost, as
   `act:check` takes it) and refuses unless the statement is for Arc testnet and names this Safe as the agent's wallet,
   and the Charter block reads `published`, shows the Agent Key `separate` at the Safe, and names its lookup at the
   very address read: give `--record-base` exactly as step 6 gives it. Every other value comes from that record (the
   chain and the factory, the legal name, the filing number, the agent and the legal body, the record's address, the
   grant's digest). Only the act's own choices are given: a kind and an amount the grant lets the agent make alone
   (`buy` and `150.00` here; step 6's line "What the grant says" reads it), and the content's file, whose keccak256
   the act carries. The act is issued at this machine's clock and is to be signed within the hour
   (`--sign-within <seconds>`, at most 259200). `--counterparty <address>` names a counterparty's own legal body, and
   `--with-guardian` names the record's Guardian Wallet, whose signature must then sit beside the agent's. It prints
   the act's digest and writes its typed data, never over a file that exists; nothing is signed or sent.

   `sign-act` takes the act's `typedData` alone (not the wire form), as `build-act` writes it. It refuses a chain, a
   form or a primary type that is not the act's, and an `--out` that already exists. It signs as the Safe, asks the
   Safe, and writes the wire form to `act.json` with `guardianWallet: null`. An act that names a Guardian Wallet still
   needs the Guardian's signature beside it.
6. Check the act, with the node and the content, from `back/backend`:

   ```bash
   npm run act:check -- --act <state>/act.json --record-base <the deployment's API address> \
     --attestor <attestor address> --rpc https://rpc.testnet.arc.io --content <state>/act-content.txt
   ```

   The line that must be printed is `Result: PASSES`, with `Signed by: the Agent Key, an account that holds code,
   which accepted the signature under ERC-1271 at block N.` and exit 0. `Result: CANNOT TELL` with `node_needed` means
   `--rpc` was missing; `FAILS (agent_signature_not_valid)` means the Safe refused.

**What to keep as the record.** The agent id; the Safe's address; the transaction of `setAgentWallet` (on the
explorer, the last transaction of the wallet that owns the identity, to the identity registry); the Safe's creation
transaction and block; `act.json` and the content's file; and the check's whole output with its date. `owner.key` is
not part of the record: it stays in the state folder.

**What the run does not prove.** Only a Safe 1.4.1 with the compatibility fallback handler. A provider's own wallet may
encode its signatures another way, or wrap them (a signature wrapped under ERC-6492 is refused as
`agent_signature_wrapped`, and the node is not asked). Each kind of wallet a customer brings is asked by the website
before anything is sent, and by the check at every act: the answer is for the block read, and who controls a
contract account can change it later. The run also does not prove that a Guardian Wallet's signature sits beside the
agent's. An act built with `--with-guardian` is then signed by the Guardian on the page where the Guardian signs,
`/legal-body/sign-act` (see "An agent's signed act", above).

## Before a grant is signed: the Guardian's notice by email

**What it is.** Before a Charter order's adoption message is served for the Guardian Wallet's signature, and before
an adoption is stored, Novi Corpus sends a notice to the Guardian's recorded email address, and waits until the
provider took it: the notice's outbox row for the recorded address reads `sent`. The notice says that a grant was
asked for with the Guardian Wallet, what it allows (its Schedule A), that nothing is in force yet and that it can be
within minutes; its link opens the website's page `/legal-body/notice`, which reads where the request stands and can
cancel it while the order is a draft. Every grant a Charter order can hold allows something, so every adoption on
the Charter waits for the notice where it is required. On the October texts no order takes a grant: nothing waits,
and the notice's tables stay empty. Each narrowing or revocation the Guardian signs is told by email too (below).
The presence check in World App, the other step the Charter names before a grant is served, is not in this build:
the view below reads it as not required on every deployment.

**Where it is required: the setting.** `LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX` (`true` or `false`; unset or blank is
off; any other value refuses the boot):

- On a production deployment (`ARC_NETWORK=mainnet`) the notice is always required, and the setting is refused at
  start whatever its value, `false` included: unset it there.
- On a test deployment, off: the notice is sent when it can be. Where the deployment has an email system and the
  Guardian a recorded address, the adoption message door queues it and serves the message at once; the acting door
  does not look; a notice that cannot be sent writes `grant_notice_skipped`. Nothing waits for it.
- On a test deployment, `true`: required, as on production, so the whole flow can be rehearsed off mainnet. The boot
  then needs World ID (`WORLD_APP_ID`, `WORLD_RP_ID`, `WORLD_RP_SIGNING_KEY`) and an email system (`PUBLIC_APP_URL`,
  `EMAIL_FROM`, `EMAIL_POSTAL_ADDRESS`; the console sender is enough).

A production deployment whose pair of texts names these steps also needs, at start, World ID set for production
(`WORLD_ENVIRONMENT=production`) and the email system with the provider's sender (`EMAIL_PROVIDER=resend`, its key and
its webhook secret). Today that start check is never reached: a production deployment that names the Charter is
refused first by the one need it has not built, with "Not built: the presence check before a grant is served for
signature".

**The Guardian's recorded email address.** One per Guardian, by the Guardian Wallet (`guardian_emails`), whatever the
door the company came through. Two doors, behind sign-in, mounted wherever the order doors are (elsewhere a 404):

- `GET /guardian-email?orderId=<id>`: `{ email, recordedAt, alsoNotifiedUntil, proposed }`. `proposed` is offered
  only while no address is recorded, and only for the tenant's own order of a company formed through Novi Corpus
  whose party still holds a usable address; it is recorded only once the Guardian sends it to the next door. An
  order id that does not qualify (another tenant's, unknown, a declared company) answers `proposed: null`, never a
  404. It takes no token.
- `PUT /guardian-email` with `{ email }`: `{ email, recordedAt, alsoNotifiedUntil }`. The real-human check first (401
  without a session, 403 `guardian_not_verified`, 403 `waiver_not_accepted`), then the order doors' tokens (429
  `rate_limited`), then the address: trimmed, one address by the formation party's own rule, at most 254
  characters, else 400 `guardian_email_not_valid`. A body over 8 KiB is 413 `payload_too_large`, and one that is not
  JSON 400 `validation_error`. The same address again writes nothing. Any other is a change: the version moves by
  one, and the address it replaces is told too for seven days (`alsoNotifiedUntil`, unix seconds). A second change
  inside those seven days keeps the oldest replaced address and moves the end to seven days from the new change.
  The address replaced by that second change is then no longer told. A change (not a first recording, not the same
  address again) also spends a budget of its own, three in a burst and one more every hour per Guardian: an empty
  one is 429 `guardian_email_too_many_changes`.

The address is the Guardian's own entry: no code confirms it. No door deletes a row, and the database refuses a
delete. The replaced address is cleared from the row by the legal-body sweeper's hourly housekeeping once its seven
days are over, at most 50 a run (`previousEmailsCleared` on the `legal_body_housekeeping` line). No answer but the
Guardian's own, and no line, holds an address.

**The adoption doors.** `POST /legal-body-orders/:id/adoption-message` and `POST /legal-body-orders/:id/adoption`,
where the notice is required and the order's agreement takes a grant, after the grant's end is checked and before
the message is built or the signature read, in this order:

Where the deployment shows the Guardian's privacy notice ("Before the identity check and before the adoption",
below), the version of it the screen showed, posted as `guardianNoticeVersion`, is read first, while the order holds
no adoption yet, whether or not the grant needs the steps: missing or not a string is 409 `guardian_notice_required`,
another version 409 `guardian_notice_outdated`, and on production a draft notice is 503 `legal_text_not_approved`. So
a screen that did not show it causes no email and reads no hold. The acting door keeps the version in the adoption's
row (`agreement_adoptions.guardian_notice_version`, null where no notice is shown, whatever the client sent).

Where the grant needs the steps and the door checks enforce (production, or a test deployment with
`SCREENING_ON_SANDBOX`), the account's hold is read next, whatever the notice's mode: an undecided match is 409
`request_under_review`, a confirmed one 403 `request_not_served`, and nothing is queued (screening runbook, section
2).

1. No recorded address: 409 `guardian_email_missing`.
2. The notice, queued here if it is not yet: once per order and per version of the address, under the key
   `grant_signature_notice:<publicId>:<version>`, and `...:<version>:previous` for the replaced address inside its
   seven days. The two emails carry one link.
3. The row for the recorded address not yet `sent`: 409 `grant_notice_pending`, with `Retry-After: 5`. The delivery
   job runs every 30 seconds.
4. That row failed for good: 409 `grant_notice_failed`. The Guardian corrects the address, and the next version is
   told under a key of its own; for a notice failed while the address is right, see the email runbook (section 5).
5. A notice that cannot be queued at all: 500 `internal_error`. Either the deployment has no email system (which the
   start refuses where the notice is required: a wiring fault), or the queue failed and wrote
   `grant_notice_enqueue_failed`; then nothing was written, and the Guardian's next try queues it again.

The row for the replaced address is waited for while it is `pending` (409 `grant_notice_pending`); one that failed
for good does not hold the doors. The acting door also holds the time: an `issuedAt` before the second the notice was
sent (the later of the two sends, when the replaced address was told too) is 400 `adoption_stale` (the remedy is the
same as for any stale message: ask for a new one), so the signature is over a message dated after the notice, a
message the client built itself included. The
adoption writes one note beside `agreement_adopted`, in its transaction, actor `system`: `{"act":"grant_safety",
"noticeEmailId","noticeSentAt"}`. An order already adopted is answered its stored time by the acting door, with no
check, as before.

**The view the Guardian's screen reads.** `GET /legal-body-orders/:id/grant-safety`, behind sign-in: `{ needed,
presence, notice, ready }`, with `notice` `{ required, address: "recorded"|"missing", status:
"none"|"queued"|"sent"|"failed"|"skipped", sentAt, delivery }` (`delivery` is the provider's event on the sent email,
a bounce included) and `presence` `{ required: false, enrolled: false, status: "none", passedAt: null, validUntil:
null }`. It writes nothing, queues nothing, takes no token and never names the address. It refuses what the adoption
doors refuse (404 for an order that is not the tenant's, 409 `order_closed` once the draft is closed). Where the
notice is required, `status` reads `queued`, with no `sentAt`, while the email to the replaced address is on its
way, and `sentAt` is then the later of the two sends, as at the doors. For a draft already adopted, `ready` is true
and the message door serves with no new notice.

**The link.** `<PUBLIC_APP_URL>/legal-body/notice#t=<token>`: 32 random bytes in base64url (43 characters), after
the `#`, so it is never in an address a server receives; the page posts it in a body. The database keeps its SHA-256
only (`grant_notice_links`), with the notice's kind, the grant's number and version, and the times. It works for 30
days. Three public doors, outside sign-in, each taking `{ token }` and nothing else:

- `POST /legal-body-notices/read`: `{ kind, state, company, grant: { number, version, digest, scheduleA,
  revokedAt }, askedAt, changedAt, can: { cancel, report }, cancelledAt, reportedAt, expiresAt }`. `state`, for the
  notice before a grant (kind `signature`): `waiting` (a draft, not adopted), `adopted` (a draft, adopted),
  `creating` (reserved), `created`, `cancelled` (by this link), `closed` (abandoned, lapsed, past its 24 hours, or
  revoked by an operator: nothing is in force). For a change notice: `narrowed` or `revoked`. A link of kind
  `signature` shows the grant as it was asked for; `changedAt` and `grant.revokedAt` say whether the Guardian
  changed it since.
- `POST /legal-body-notices/cancel`: `{ state: "cancelled", cancelledAt }`. In `waiting` and `adopted` only: under
  the order's lock the draft is abandoned as the Guardian's own abandon does it, with the reason
  `guardian_notice_link` and the actor `system`, in one transaction with the link's cancel. An adoption already
  signed for it leads nowhere: the link door refuses an abandoned order, so no legal body is created for it. The
  Guardian's order view then reads `abandoned` with `abandonReason: "guardian_notice_link"`. A second cancel answers
  the first. Any other state, and any change notice, is 409 `notice_cannot_cancel` with the state.
- `POST /legal-body-notices/report`: `{ reportedAt }`, once, in every state, for both kinds: Novi Corpus is told
  (below). A second report answers the first.

A token that is missing, not of the link's form, unknown, or 30 days old or more is one 404 `notice_not_found`, a
body that is not JSON included. The three share one budget, one bucket per caller address (the last
`X-Forwarded-For` entry, as for the public lookups: 10 in a burst, then one every 6 seconds), spent before the body
is read, so a 404 spends it too: an empty bucket is 429 `rate_limited`. Every answer is `Cache-Control: no-store`; a
body over 8 KiB is 413 `payload_too_large`. Where the order doors are not wired, the three are a 404.

What the link cannot do: revoke a grant in force. After creation only the Guardian Wallet's signed revocation does
that, on the Guardian's own screens; the page says so and offers "I cannot sign: tell Novi Corpus".

**Where the page is served, and how it reaches the doors.** The email's link is built on `PUBLIC_APP_URL`: it must
be the website's own address. The three doors answer any origin (`Access-Control-Allow-Origin: *`, as the public
lookups do): they take no session and no cookie, only the token in the body. Set the website's
`NEXT_PUBLIC_PUBLIC_API_ORIGIN` to the API's own origin, as for the public reads: the browser then calls the API
itself and each reader spends a bucket of their own. Without it the page calls through the website's `/backend` proxy
and every reader shares one bucket: one caller sending a request every 6 seconds then keeps every Guardian's page at
429, the cancel included. A production deployment that serves the Charter must not run that way. After a deploy, from
any machine (it spends one token of the budget):

```bash
curl -si -X POST https://api.novicorpus.com/legal-body-notices/read -H 'Origin: <WEB_ORIGIN>' \
  -H 'content-type: application/json' -d '{"token":"0"}' | grep -iE '^HTTP|^access-control-allow-origin|"code"'
# HTTP/1.1 404 ..., access-control-allow-origin: *, and "code":"notice_not_found"
```

**The notice at a narrowing or a revocation.** Right after each narrowing or revocation the Guardian signed is
written (never on a re-post of a change already applied), the change doors queue a `grant_change_notice` to the
recorded address, and to the replaced one inside its seven days: key
`grant_change_notice:<publicId>:<grantNumber>:<fromVersion>`, and `...:previous`. It is sent wherever the deployment
has an email system and the Guardian a recorded address, on every deployment, and required nowhere: the change never
waits for it, and a failure is one error line. Its link is of kind `narrowed` or `revoked`: it reads and reports,
and cannot cancel. When a pot was noted for the legal body (the order view's `potNoted`), the email carries the pot's
paragraph. No command queues a change notice again: after a `grant_change_notice_enqueue_failed`, reach the Guardian
the same day through the identity record (email runbook, section 5).

**What to watch.** One JSON line each, with ids, versions and codes, never an address or a token:

- `guardian_email_recorded` `{"level":"info","tenant","version"}`, the tenant cut to its first ten characters: an
  address recorded or changed.
- `grant_notice_queued` `{"level":"info","publicId","version","emailId","previousEmailId"}`: the notice before a
  grant, queued (`previousEmailId` null when no replaced address is told). A repeat writes no line.
- `grant_notice_skipped` `{"level":"info","publicId","reason":"no_email_system"|"no_address"}`: where the notice is
  sent when possible, none could be.
- `grant_notice_enqueue_failed` `{"level":"error","publicId"}`: the queue failed; nothing was written.
- `grant_request_cancelled_by_link` `{"level":"info","publicId"}`: a request cancelled from its link.
- `grant_notice_disputed` `{"level":"error","severity":"CRITICAL","kind","code","publicId"}`, `code` being the state
  the link read: a Guardian says a request or a change was not theirs (below). The API's forwarder posts it to the
  alert channel with `kind` and `code`. The public id is never posted: it shapes the alert's key, so a second legal
  body's report is a post of its own, and it is read in the journal.
- `grant_change_notice_queued` `{"level":"info","publicId","kind","grantNumber","fromVersion","emailId",
  "previousEmailId"}`: the notice of a narrowing or a revocation, queued.
- `grant_change_notice_skipped` `{"level":"info","publicId","reason":"no_email_system"|"no_address"}`.
- `grant_change_notice_enqueue_failed` `{"level":"error","publicId"}`: the change is written, and no email is queued
  for it.
- `legal_body_housekeeping` gains `previousEmailsCleared`. The emails themselves (`email_failed`, `email_bounced`)
  are the email runbook's.

**A Guardian tells us a request was not theirs.** The CRITICAL `grant_notice_disputed` on the alert channel, or a
Guardian who writes in. The report changes nothing in the record, and nothing of Novi Corpus's can revoke a grant:
what follows is the operator's act.

1. **Read.** The line's public id in the journal (`journalctl -u legalbody-api | grep grant_notice_disputed`), then
   the order, its events (the dispute's note, `grant_safety`, `agreement_adopted`, an abandon and its reason, the
   grant's changes), the notices' links and the notices' emails:

   ```bash
   DB="$DATA_DIR/legalbody.db"; P='<publicId>'
   sqlite3 -header "$DB" "SELECT legal_body_id, tenant_id, company_id, agent_id, binding_state
     FROM legal_bodies WHERE public_id = '$P';"
   sqlite3 -header "$DB" "SELECT e.id, e.kind, e.actor, e.detail, e.created_at
     FROM legal_body_events e JOIN legal_bodies b ON b.legal_body_id = e.legal_body_id
    WHERE b.public_id = '$P' ORDER BY e.id;"
   sqlite3 -header "$DB" "SELECT l.kind, l.grant_number, l.grant_version, l.created_at, l.expires_at,
          l.cancelled_at, l.reported_at
     FROM grant_notice_links l JOIN legal_bodies b ON b.legal_body_id = l.legal_body_id
    WHERE b.public_id = '$P' ORDER BY l.created_at;"
   sqlite3 -header "$DB" "SELECT email_id, kind, status, delivery_state, datetime(created_at / 1000, 'unixepoch')
          AS created_utc, CASE WHEN idempotency_key LIKE '%:previous' THEN 'previous' ELSE 'recorded' END AS sent_to
     FROM email_outbox WHERE subject_ref = '$P' ORDER BY created_at;"
   ```

   For a created legal body, its grant's changes are read with the query under "What to watch" below.
2. **Reach the Guardian**, the same day: at the recorded address and, while the record still holds one, at the
   replaced address too (inside its seven days it got the same link, and the report may have come from it; the
   recorded address may not be the Guardian's), and through the identity record (`identity:show <tenantId>`,
   docs/runbooks/guardian-identity.md), by a way that does not rest on the recorded address. Never put the address
   in a ticket or a chat.
3. **Decide.** While the order is a draft, the request ends with the link's cancel or the Guardian's own abandon;
   `legal-body:revoke <legalBodyId>` also stops it for good (the link door then refuses it `order_revoked`). Once the
   legal body is created, only the Guardian Wallet's signed revocation ends the grant: if the Guardian cannot sign,
   decide whether Novi Corpus revokes its own statement while it is looked at. `company:revoke <companyId>` records
   Novi Corpus's revocation of the company: the signed statement of its legal body then reads `attestationState`
   `revoked` and `standing` `inactive`. `company:reinstate` undoes a revocation made by mistake (guardian-identity.md,
   section 3: a live company is its own decision); both take `--expect-latest`, the company's latest check id as
   `company:show` prints it (`none` for a company with none, at the revocation). `legal-body:revoke <legalBodyId>`
   is never undone. Each takes `--operator`, a `--reason` with ids and facts and no personal data, and `--yes`.

## Before the identity check and before the adoption: the Guardian's privacy notice and where the Guardian lives

**What it is.** On a deployment that asks (below), the Guardian is shown the Guardian's privacy notice (what Novi
Corpus holds about them) and says where they live, a country and for the United States a state, before the identity
check starts; and is shown the notice again before the adoption is signed. A Guardian who lives outside the beta's
scope is refused at the identity check's start and at every door that creates a company or an order. The declared
place is never published: no answer but the Guardian's own holds it, and no ops line; the operator reads it on the
box (`identity:show`). On the October texts, every deployment today, nothing is asked: the residence door answers
`required: false`, the notice's door is a 404, the two tables stay empty and the adoption's new column stays null.
The operator's side (reading a Guardian's declarations, the held answers, the commands) is in guardian-identity.md,
section 9.

**Where it applies: the setting.** Both steps apply only where the deployment's pair of texts names them (the
Charter names both; the October pair neither), and then by the setting `LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX`
(`true` or `false`; unset or blank is off; any other value refuses the boot):

- On a production deployment (`ARC_NETWORK=mainnet`) both always apply, and the setting is refused at start whatever
  its value, `false` included: unset it there.
- On a test deployment, off: no notice is shown and nothing is asked.
- On a test deployment, `true`: the notice is shown and the declaration asked at the same doors as production, and a
  place out of the scope is refused there too, so the whole flow can be rehearsed off mainnet. The identity gate stays
  skipped, as on every test deployment. It needs no other setting. Set it on a private test deployment only: on one
  that others use, it would show a notice written for the production service.

The formed door and its party doors read the formed door's own mode (production where the formation provider's
production pin or the network is production); every other door reads the network. A box with the formation
provider's production pin on a test network keeps its formed door closed: the identity gate there refuses every
Guardian before the residence check is read.

These two steps add no start check of their own. A production deployment that names the Charter is refused at start
by the one need left unbuilt ("Not built: the presence check before a grant is served for signature"); and starting
is not serving: while the Charter, the declaration of authority, the notice and the declaration's words are drafts,
every door of the flow answers 503 `legal_text_not_approved` on production, the notice's door and the residence door
included.

**The notice.** One text the server holds (`legalBody/texts/guardianNotice.ts`): id `guardian-privacy-notice`, a
version and a status. Its words name every address it gives, so a new address is a new version. Every place that
shows it reads one builder, so none can show another:

- `GET /legal-bodies/texts/guardian-notice`, public, beside the act form's door, any origin as the lookups:
  `{ id, version, status, text }` with `Cache-Control: public, max-age=300`. Where the deployment shows no notice, 404
  `guardian_notice_not_shown`; on production a draft is 503 `legal_text_not_approved`; both `no-store`.
- `guardianNotice` in the answer of `GET /guardian-residence` (below) and in the agreement's answer (`GET
  /legal-body-orders/:id/agreement`), beside the agreement's own `notice`, which keeps its meaning (the Charter's first
  line). Null where no notice is shown. On production a draft notice makes the agreement's read a 503 too.
- The docs page `docs/src/content/docs/policies/guardian-notice.md`: a status line, then the same text. A backend
  test holds the page equal to the served text, so a new version fails CI until the page follows.

The version the screen showed is posted back and kept twice: before the identity check, on the declaration's row
(`notice_version`); before the adoption, on the adoption's row (`agreement_adoptions.guardian_notice_version`; the
adoption doors' check is under "The adoption doors", above). It is not signed. Where no notice is shown, both are
null whatever the client sent.

**Where the Guardian lives: the door.** Behind sign-in, mounted on every deployment, every answer `Cache-Control:
private, no-store`, its refusals included:

- `GET /guardian-residence`: `{ required, wording, guardianNotice, declared }`. Where nothing is asked, exactly
  `{ required: false, wording: null, guardianNotice: null, declared: null }`. `wording` is the declaration's words, a
  screen shows them word for word: `{ id, version, status, question, help, statement }`. `declared` is the
  Guardian's current declaration, `{ country, region, declaredAt, served, held, sentence, noticeCurrent, toConfirm
  }`: `served` is false for a place out of scope and for an account an operator refused; `held`, the answer waits for
  an operator; `sentence`, the same sentence the post answers for the same standing (the sentence of
  `residence_not_served` when `served` is false, the held sentence below when `held`, else null); `noticeCurrent`, the
  notice it was made with is the one shown now; `toConfirm`, a passed identity check is as new as it or newer, so the
  next check waits for a new declaration. It takes no real-human check: it shows public words and the caller's own
  row.
- `POST /guardian-residence` with `{ country, region?, wordingVersion, guardianNoticeVersion? }`, in this order, after the
  access list where it is on (403 `access_by_invitation`, `access-list.md`):
  1. nothing asked on this deployment: 409 `residence_not_asked`;
  2. the real-human check (401 without a session, 403 `guardian_not_verified`, 403 `waiver_not_accepted`);
  3. five declarations of the Guardian in the last 24 hours already: 429 `residence_declared_too_often`;
  4. on production, a draft of the declaration's words or of the notice: 503 `legal_text_not_approved`;
  5. `wordingVersion` not the version served: 409 `residence_wording_outdated`;
  6. where the notice is shown, `guardianNoticeVersion` missing or not a string: 409 `guardian_notice_required`;
     another version: 409 `guardian_notice_outdated`;
  7. the place: `country` three letters, one of the ISO 3166-1 alpha-3 codes, and `region` given exactly when the
     country is `USA`, one of the fifty states and `DC`, both trimmed and upper-cased; else 400 `residence_not_valid`.

  Then one row in `guardian_residence_declarations`, and 200 `{ country, region, declaredAt, served, held, sentence
  }`. A body over 8 KiB is 413 `payload_too_large`, one that is not JSON 400 `validation_error`.

Every post the checks take is a row, the same place again included: that is how a Guardian confirms the place at a
renewal. A place out of the scope is recorded and answered 200, `served: false`, with the sentence of
`residence_not_served`: it is the Guardian's own statement, kept for the operator, and the refusals proper are at the
doors that read it. A served place after one out of the scope is answered 200, `served: true`, `held: true`, with
"We are checking by hand what you told us about where you live, which can take up to two working days." Otherwise
`sentence` is null. The table takes no update and no delete; each row holds the wallet, the World ID nullifier of the
moment, the place, whether this build served it, the two versions shown, the environment and the time, and no name.

**The scope.** Two constants in `identity/residence.ts`: the United States and the United Kingdom are served (`USA`,
`GBR`), North Carolina is not (`NC`). Puerto Rico, Guam, the United States Virgin Islands, American Samoa, the
Northern Mariana Islands and the United States Minor Outlying Islands, Jersey, Guernsey and the Isle of Man, and the
British overseas territories (Gibraltar, Bermuda, the Cayman Islands and the others) each have a code of their own,
and none is in the scope. The doors read the scope of the running build, never the flag stored on a row. The scope
changes only by a reviewed pull request, which changes the docs' lines with it (`live/guardian.md`,
`live/bring-your-own-company.mdx`, `live/bring-your-own-agent.mdx`); it is not a setting.

**The gate at the doors.** One check (`assertGuardianResidence`), right after the identity gate, before a draft's 503
and before every screening check, writing nothing and asking no provider. The Guardian's current declaration is their
latest of the deployment's environment, while the World ID nullifier it was made under is the account's current one
(a second person who verified on the account since did not make it):

- none: 409 `residence_not_declared`;
- a place this build does not serve, or an account an operator refused: 403 `residence_not_served` ("During the beta,
  we do not offer this service where you live.", the same at every door, naming no place);
- a served answer after one out of the scope, with no operator's decision since: 409 `residence_under_review`.

Where the access list is on (`access-list.md`), each of these doors but the party edit and the payment of a formed
company reads the list first, before the real-human check: an account that is not on it is answered
`access_by_invitation` and its declaration is never read.

| Door | Where the check sits |
| --- | --- |
| The identity check's start, `POST /identity-check/sessions` | after a Guardian already verified is told so, before the names are read. Then 409 `residence_to_confirm` when a passed check is as new as the declaration or newer (a renewal starts with the place confirmed again), and 409 `guardian_notice_outdated` when the declaration was made with a notice no longer shown |
| The formed door, `POST /companies` for a legal body | after the access list and the identity record, before the drafts' 503 and before the access list's switch, which ends the door with `formed_door_not_offered` on production where the list is not required |
| The party doors, `POST /formation-party` and `PATCH /companies/:companyId/party`, and the `create_formation_party` and `update_company_party` tools | after the identity gate (at the edit, after the company is found to be the caller's), before the body's own refusals |
| The payment of a formed company, `POST /companies/:companyId/payment/settle` and `/payment/requote`, and the `submit_company_payment` and `requote_company_payment` tools | first, before the door checks and before anything of the payment is read; the cancel never asks; a company for agents and a customer's own company are never asked |
| The declared door, `POST /companies/customer/statement-message` and `POST /companies/customer` | after the identity gate |
| The order door, `POST /legal-body-orders` | after the identity gate |

The `create_company` tool refuses a legal body (`create_company_agents_only`) before any gate: it is no way into the
formed door. `identity:record` refuses the same Guardians (guardian-identity.md, section 9). Not checked at: the
adoption doors, the link, the pot, a narrowing or a revocation, the dissolution. A Guardian who moves out of the scope
keeps everything that exists, and can still adopt and link an order already placed within its 24 hours, narrow,
revoke and dissolve; nothing new is started while the declared place is out of the scope.

Screening's own rule is unchanged and separate: an address in a country of `SCREENING_BLOCKED_COUNTRIES` at the party
doors is still 403 `country_not_served` (screening runbook). A Guardian out of the scope is refused before it; a
Guardian in the scope with such an address meets it.

**After a deploy**, on the October texts, from any machine and on the box:

```bash
curl -s https://api.novicorpus.com/legal-bodies/texts/guardian-notice | jq -r .error.code
# guardian_notice_not_shown
sqlite3 -readonly "$DATA_DIR/legalbody.db" "SELECT count(*) FROM guardian_residence_declarations;"
# 0
```

**What to watch.** One JSON line each, with ids, codes and the tenant cut to its first ten characters; never a
country, a state or a name:

- `guardian_residence_declared` `{"tenant","served"}`: a declaration recorded. The key `excepted` (`true`) is there only
  when an operator's exception lets the account through for that place; `served` is then the build's own answer.
- `guardian_residence_held` `{"level":"error","severity":"CRITICAL","tenant","declarationId"}`: a served answer after
  one out of the scope waits for an operator. Answer within two working days (guardian-identity.md, section 9).
- `guardian_residence_blocked_country` `{"level":"error","severity":"CRITICAL","tenant","declarationId"}`: a declared
  home in a country of `SCREENING_BLOCKED_COUNTRIES`. Read it the same hour (guardian-identity.md, section 9).
- `guardian_residence_party_not_served` `{"level":"error","severity":"CRITICAL","tenant","partyId"}`: an address
  given or corrected at a party door is in a place the beta does not serve, or its state could not be read. Read it
  the same working day (guardian-identity.md, section 9).
- The API's forwarder posts the three CRITICAL lines to the alert channel with the event's name alone:
  `declarationId`, or `partyId` for an address, shapes the alert's key, so a second Guardian's line inside the hour
  is a post of its own, and the id itself is never posted.
- `guardian_residence_differs` `{"level":"warn","tenant","checkId"}`: an identity row was written whose document
  country is not the declared country. Nothing follows from it.
- `guardian_residence_party_differs` `{"level":"warn","tenant","partyId"}`: an address given or corrected at a party
  door is in a served place that is not the declared one. Nothing follows from it.
- `guardian_residence_accepted` and `guardian_residence_refused` `{"decisionId","declarationId","tenant","operator"}`:
  an operator's decision on a held answer.
- `guardian_residence_exception_granted` and `guardian_residence_exception_withdrawn`
  `{"exceptionId","tenant","operator"}`: an operator's exception for a named account, or its withdrawal
  (guardian-identity.md, section 9).
- `legal_body_door_failed` with `door` `guardian_residence_read`, `guardian_residence_declare` or
  `guardian_notice_read`: an error the door did not expect, answered 500. Report it.

## The seller policy

`X402_TRUST_POLICY=legal-bodies-only` (third value, `config/env.ts`) applies to the deployment's configured wall at
`/x402-demo/quote`. It requires, in order: an `agentkit` config AND a resolver wired — either one missing and EVERY
request is refused 503, ahead of the no-proof 403 (`accountable-only` still degrades to `open` without it —
pre-existing); an `agentkit` header; a valid proof of a verified unique human (that AgentBook answer is memoised 1 h
positive / 60 s negative, as under `accountable-only`, so a REVOKED vouch can clear this first gate for up to an
hour); then `resolveLegalBody()` on the PROOF'S SIGNER, read fresh every time, never anything the caller asserted,
returning a public-on-chain Novi entity — matched by pocket or treasury — whose `legalStatus == 0` and treasury is not
paused. The four refusal bodies, verbatim (`payments/seller.ts`):

- **403** no proof, an invalid proof or no human — unchanged from `accountable-only` (`reason` is then the
  verifier's own):
  `{"error":"human_backing_required","detail":"this seller trades only with agents a verified unique human answers for","reason":"no-proof-presented","how":{"register":"npx @worldcoin/agentkit-cli register <your-agent-address>","agentBook":"<configured AgentBook address>","chain":"world-chain"},"extensions":{…}}`
- **429** the per-human budget, unchanged: `{"error":"rate-capped","detail":"per-human request budget exhausted for this window"}`, with `X-AGENTKIT-HUMAN` set.
- **403** human-backed, no legal body:
  `{"error":"legal_body_required","detail":"this seller trades only with agents that a registered legal body stands behind, one whose standing Novi states as active","reason":"not-legal-body","how":{"lookup":"https://api.novicorpus.com/legal-bodies/<checked address>","onboard":"https://www.novicorpus.com/","transparency":"https://www.novicorpus.com/transparency"},"extensions":{…}}`
  — `reason` is `legal-body-inactive` for a suspended body; everything else is identical, and
  `how.lookup` is `<PUBLIC_API_URL or METADATA_BASE_URL>/legal-bodies/<the proof's signer>`.
- **503** the check could not be MADE (fail closed, nothing remembered):
  `{"error":"legal_body_check_unavailable","detail":"the legal-body check could not be completed just now"}` — and
  with no resolver or no `agentkit` config: `"detail":"this seller's legal-body check is not configured right now"`.

**The per-human meter: one unit per purchase, one per refusal, zero on a 503.** Exhaustion is checked BEFORE any chain
read (the 429 above), and the unit is spent once the legal answer is DEFINITIVE. The 402 a passing check leads to is
charged; the paid request that follows is exempt ONLY because it is SERVED — that skip needs a payment we can verify
locally (recipient, amount, expiry, signature, unspent nonce) AND a settlement that succeeds. Everything else charges:
both legal 403s whatever rode along, and a payment that fails to settle; only the 503 charges nothing, so
`X-AGENTKIT-AUTHORIZATION` is absent from it. Each issued 402 buys exactly ONE paid attempt: past that a
payment-carrying request is refused 429 before the facilitator and before the Arc reads, capping settle attempts per
human per window at the allowance. `accountable-only` gets that bound and one unit per PURCHASE, refusals unchanged.

Served: `X-AGENTKIT-HUMAN`, `X-AGENTKIT-AUTHORIZATION: <used>/<limit>` and `X-NOVI-LEGAL-BODY: <agentId>` (omitted,
never blank, when the record has no agent id) — all three already on the 402 invoice a passing check leads to. The 200
body adds `humanBacked: true` and `legalBody: {"agentId": …}`; `X-PAYMENT-RESPONSE` carries the transfer id.

## The demo

Both demo URLs come from one base — `<PUBLIC_API_URL>/x402-demo`, falling back to the directory `resourceUrl` sits in
(`https://www.novicorpus.com/backend/x402-demo`) when the env is unset. With it set: the pinned wall (its own policy
regardless of `X402_TRUST_POLICY`; settles) is `https://api.novicorpus.com/x402-demo/legal-bodies-wall`, advertised
and signed against at the very URL it is served on; the run is `https://api.novicorpus.com/x402-demo/legal-bodies-run`
(one per 5 s, else `{"error":"slow-down","detail":"one run every 5 seconds"}`).

The run returns `{policy, resource, runUrl, statement, legs, expected, thirdLeg}`: leg 1 `anonymous` = 403
`human_backing_required` / `no-proof-presented`; leg 2 `human-backed, no legal body` = 403 `legal_body_required` /
`not-legal-body` with the `how` block, signed live by the Lisbon proof agent from leg 1's own challenge. It spends
neither money nor budget — no `settle`, its own rate key (`…#legal-bodies-run`), `allowancePerHuman: 10_000` — so runs
never turn leg 2 into a 429 and the real wall keeps `WORLD_ALLOWANCE_PER_HUMAN` (3 per 24 h). Record it any time.

**Leg 3, the payment that goes through — from the product.** Use agent 843704 (TestMB2): AgentBook-registered AND a
Novi legal body whose lookup answers yes: "a registered legal body stands behind this address, and Novi states
its standing as active". There is no dashboard button; the payment surface is the MCP tool `pay`, and the
pocket needs Gateway float (`fund_pocket`) first:

```
pay { id: "<the entity's idempotency key>", to: "https://api.novicorpus.com/x402-demo/legal-bodies-wall",
      amountUsdc: "10000",  /* atomic USDC = 0.01 */  idempotencyKey: "<fresh>" }
```

In order (`payments/buyer.ts`, the strict-wall recovery): (1) the first request carries NO `agentkit` header —
deliberately: a non-strict but AgentKit-aware seller would otherwise spend an allowance unit on every purchase — so
the wall answers **403** `human_backing_required` / `no-proof-presented`, challenge in `extensions.agentkit`; (2) the
buyer checks that challenge names the host it is buying from, mints the proof with the agent's own pocket AgentKit
signer (World Chain, `eip155:480`) and retries the SAME request ONCE, nothing signed for money; (3) human-backed AND a
legal body → **402** invoice, carrying `X-AGENTKIT-HUMAN`, `X-AGENTKIT-AUTHORIZATION` and `X-NOVI-LEGAL-BODY: 843704`;
(4) authorize → the paid retry carries a FRESH proof from the 402's own challenge (the seller consumes each nonce on
first use) plus `X-PAYMENT` → **200**, same header, `legalBody: {"agentId":"843704"}`, and `pay` returns
`{"ok":true,"txOrTransferId":"<id>"}`. Pay the `api.novicorpus.com` URL: on the proxy the header is dropped unless the
interface at HEAD is live.

**What a failed leg 3 looks like.** A second 403 (proof in hand, no body behind the payer) is terminal and `pay`
quotes the seller:
`{"ok":false,"txOrTransferId":null,"reason":"resource-403-after-proof: legal_body_required (not-legal-body): this seller trades only with agents that a registered legal body stands behind, one whose standing Novi states as active"}`.
Nothing was signed, so the claim is released and the key retries once the agent has a body. A bare `resource-403`
means no usable challenge (or no World layer: no signer, no recovery); `challenge-origin-mismatch`, a challenge naming
another site; `resource-503`, that the check could not be made — retry, it costs no allowance.

## Acceptance (design §6)

```bash
API=https://api.novicorpus.com
# 1, 2 — a known active body, then an address we have no entity for
curl -s $API/legal-bodies/0xeE85Fd00521d1Aa4c510BDdAb78F375830119354 | jq '.legalBody, .standing, .agentId'
curl -s $API/legal-bodies/0x000000000000000000000000000000000000dead | jq '.legalBody, .standing'
# 3 — the two refusal legs
curl -s $API/x402-demo/legal-bodies-run | jq '.legs[] | {name, status, error: .body.error, reason: .body.reason}'
# 4 — the third leg, from the product: MCP `pay` from 843704 to $API/x402-demo/legal-bodies-wall, amountUsdc "10000"
# 5 — the buyer dial is unchanged by the refactor
cd back/backend && npx vitest run test/payments/sellerTrust.test.ts
```

## Deploy

ONE env addition on the box, then the usual deploy (pull, build) and a restart:

```bash
# in the backend directory, as the service user
echo 'PUBLIC_API_URL=https://api.novicorpus.com' >> .env
sudo systemctl restart legalbody-api
```

It is optional — unset, the lookup's and the wall's links fall back to `METADATA_BASE_URL` (the www proxy) and nothing fails to boot
— but without it `how.lookup` and the advertised wall point at the hop that strips CORS, `Cache-Control` and
`X-NOVI-LEGAL-BODY`, and the paid `/verify` quote names the request's own `http://` address. The wall mints its
challenges for whatever base it advertises. `X402_TRUST_POLICY` stays `open`
(the demo wall pins its own), and **redeploy the interface too** (Vercel): only that lets `X-NOVI-LEGAL-BODY` survive
the `www/backend` hop. Then run the acceptance legs.

**After a deploy, and after any move or restore of the API's document store: where each Charter stands.** The
`charter` block is read from each legal body's stored agreement. Read it for every legal body the transparency
list names, a few seconds apart, since each read takes one token of the lookup's budgets:

```bash
curl -s https://api.novicorpus.com/transparency | jq -r '.legalBodies[].links.statement' | while read -r url; do
  curl -s "$url" | jq -r '[.agentId, .charter.status] | @tsv'; sleep 3
done
```

On a deployment that has never served the Charter, every line reads `no_charter`. On one that serves it,
`published` or `not_published`. A line that reads `unavailable` means the stored agreement or grant of that legal
body is missing or no longer checks: the API's log names it (`legal_body_agreement_unverifiable`,
`legal_body_grant_unverifiable` or `legal_body_charter_unavailable`, below) and writes the line again on every
lookup not served from memory, until the stored file is put right. An empty status beside `statement: null` means
the chain could not be read: ask again. A legal body the list does not name is read the same way, by its agent id.

**After a deploy: the form's address and the lookup by a legal body's own address.** On every deployment that serves
statements, `curl -s https://api.novicorpus.com/legal-bodies/act-form/1 | jq -r .form` prints `novi.agent-act/1`. For
a legal body the transparency list names, its own address answers its statement:

```bash
curl -s https://api.novicorpus.com/transparency | jq -r '.legalBodies[0].links.statement' | xargs curl -s \
  | jq -r '.statement.message.legalBody' | xargs -I{} curl -s https://api.novicorpus.com/legal-bodies/{} \
  | jq '{legalBody, standing, legalBodyStated: .statement.message.legalBody, treasury}'
# legalBody true, the standing, the address asked, treasury null
```

## What to watch — `journalctl -u legalbody-api -f | grep opslog`

- `legal_body_lookup`: one JSON line per memo MISS: `{"matchedBy":"pocket"|"treasury"|"statement"|"pot"|"body"|"none","standing":…}`
  (`statement` for a Minimal legal body found by its agent's wallet, `pot` for one found by a pot it declared, `body`
  for one found by its own address). Never the address.
- `legal_body_lookup_throttled` — `{"bucket":"client"|"shared"}`, at most once per 60 s whatever the volume.
- `attestation_key_loaded`: once at boot, `{"attestor":"0x…"}`, the attestor's public address; compare it with the ENS
  record `com.novicorpus.attestor`. `legal_body_statements_off` `{"reason":"no_attestation_key"}` instead: the
  legal-body feature is on and no statement can be signed.
- `legal_body_statement`: one line per signed statement, `{"agentId","standing","bindingState"}`.
- `legal_body_statement_unavailable`: `{"stage":"snapshot"|"code"|"sign","errorName"}`, a chain read or the signature
  failed, so the answer was an unsigned `unknown` (or `/transparency` could not read its legal-body section).
  Repeating: a node problem. When the error says more than its name, the line also carries `errorNames` (the error and
  each error beneath it) and, from the deepest error that has it, `errorCode` (a JSON-RPC code such as `-32005`, or a
  system code such as `ECONNREFUSED`), `httpStatus`, `nodeSaid` (the node's own words beside a JSON-RPC code, with the
  node's URL, its host and its key-like parts taken out) and `revert` (a contract's revert reason or error name). Read
  them as: `-32005` or `httpStatus` 429, the node throttles; `-32000` with words such as "header not found", the node
  does not have the block yet; `TimeoutError` in `errorNames`, the node did not answer in time; `revert`, the call
  itself failed. Never an error's message, the node's URL or the request.
- `legal_body_statement_integrity` (`{"legalBodyId","problem"}`: the chain disagrees with a row, or the row is not one
  this deployment states) and `legal_body_statement_unlisted_body` (`{"agentId"}`: the chain links a body with no
  public row here): no statement is made. Both are worth an alarm.
- `legal_body_statement_log_failed`: `{"legalBodyId","errorName"}`, the statement was served and its log row not
  written.
- `legal_body_statement_throttled`: the by-agent route's throttle line, `{"bucket"}`, at most once per 60 s.
- `legal_body_statement_db_failed`: `{"errorName"}`, a database read of the statement, or a read or write of a record
  served beside it (the treasury of record, the company's pot, the Charter record), or the read of a grant's last
  change on a memo hit, failed: the 503 of the by-agent route, or of the address route's Minimal branch (the
  full-product resolver's own 503 writes no line).
- `legal_body_charter_published`: `{"legalBodyId"}`, once per text of a legal body: the first answer that showed its
  Charter wrote when the record first showed it.
- `legal_body_charter_unavailable`: `{"level":"error","legalBodyId","reason":"row_incomplete"|"version_unknown"}`,
  the `charter` block read `unavailable`: in a lookup, beside the statement served as before; at the Charter text
  route, which reads the same block, its 404. An operator looks at the stored
  agreement of that body. A stored file that no longer checks writes `legal_body_agreement_unverifiable` instead, and
  a grant that does not check `legal_body_grant_unverifiable`; the block reads `unavailable` either way.
- `legal_body_grant_unverifiable`: `{"level":"error","legalBodyId","reason"}`, a grant whose versions or changes do
  not check, so it is neither served nor acted on: in a lookup the `charter` block reads `unavailable`; at the
  order's grant door, the doors that act on a draft (adoption, link), the four doors that narrow or revoke a grant
  and the pot's note door (any address), 500 `grant_unreadable`, with nothing written, and the pot's take tool,
  `grant_unreadable` with nothing prepared. No door writes a grant like
  this, and the database's triggers refuse much of it, so a word means rows written or changed past the doors, a
  database put back from copies of different times, or (`change_not_signed`) a build that reads the stored changes
  otherwise. The rows are append-only: read them (the grant's versions in `charter_grants`, its changes with the
  query below) and the restore history, and change nothing by hand. The `reason`:
  - `no_row`: the agreement takes a grant and the order has no grant row.
  - `rows_unknown`: a row of a grant other than number 1. A legal body has one grant; no door writes a second.
  - `wording_unknown`, `not_canonical`, `digest_mismatch`: a row in a wording this build does not write, a canonical
    form that does not read back as a grant, or one whose digest is not the row's.
  - `key_mismatch`: a row whose canonical form states another grant number or version than the row's own key.
  - `not_in_terms`: the Schedule A of version 1 is not, whole, in the frozen text.
  - `lineage_broken`: the versions are not 1, 2, 3 and so on without a gap; or the changes are not exactly one
    narrowing from each version below the latest into the next, naming both versions' digests, and at most one
    revocation, of the latest version, naming its digest; or a change names another Guardian than the body's.
  - `not_narrower`: a version is not a narrowing of the one before it: some line allows more, or nothing changed.
  - `change_not_signed`: a change whose signature does not recover to the body's Guardian over the message rebuilt
    from its row, or whose signed digest or words are not the ones rebuilt; or, on an order whose legal body was not
    created, any change at all. A build whose words of a change differ from the words stored with the changes reads
    every such change this way: check what the build changed before anything else.
- `legal_body_grant_narrowed`: `{"legalBodyId","grantNumber","fromVersion","toVersion","fromDigest","toDigest"}`,
  once per narrowing the Guardian signed: the grant's next version, the change and the Guardian's note in the body's
  event log (`{"act":"grant_narrowed",…}`) were written in one transaction, and every answer of the record shows the
  narrowing from that second.
- `legal_body_grant_revoked`: `{"legalBodyId","grantNumber","fromVersion","fromDigest"}`, once per revocation: the
  change and the Guardian's note (`{"act":"grant_revoked",…}`) were written in one transaction, and the record reads
  `revoked` from that second. A post of a change already written answers as the first post did and writes no line.
- The lines of the Guardian's recorded email address, the notice before a grant, its link and the notice at a
  narrowing or a revocation (`guardian_email_recorded`, `grant_notice_*`, `grant_request_cancelled_by_link`, the
  CRITICAL `grant_notice_disputed`, `grant_change_notice_*`): "Before a grant is signed", above.
- The lines of where the Guardian lives (`guardian_residence_declared`, the CRITICAL `guardian_residence_held`,
  `guardian_residence_blocked_country` and `guardian_residence_party_not_served`, `guardian_residence_differs`,
  `guardian_residence_party_differs`, `guardian_residence_accepted`, `guardian_residence_refused`,
  `guardian_residence_exception_granted`, `guardian_residence_exception_withdrawn`): "Before the identity check and
  before the adoption", above.
- `legal_body_charter_text_throttled`: the Charter text route's throttle line
  (`GET /legal-bodies/by-agent/:agentId/charter`), `{"bucket":"client"|"shared"}`, at most once per 60 s.
- `legal_body_charter_text_db_failed`: `{"errorName"}`, a database read or write failed while the Charter text route
  answered: its 503. In the two lookups, the same failure is `legal_body_statement_db_failed`.
- The seller logs nothing per request. It warns ONCE at boot (`console.warn`, same unit log) when
  `legal-bodies-only` has no `agentkit` config or no resolver: "every request is refused 503", and it is.

**A legal body's changes of its grant.** One row per narrowing or revocation the Guardian signed, oldest first, with
ids, versions, digests and times only (never the signature or the words). `changed_at` is the `at` the record shows,
in unix seconds; `to_digest` is the digest of the version a narrowing made. By the agent id the lookups answer for
(`b.public_id = '<publicId>'` works too):

```bash
sqlite3 -header "$DATA_DIR/legalbody.db" \
  "SELECT c.legal_body_id, c.grant_number, c.from_version,
          CASE c.kind WHEN 'narrowed' THEN c.from_version + 1 END AS to_version, c.kind,
          c.from_digest, c.to_digest, c.signed_digest, c.issued_at, c.changed_at,
          datetime(c.changed_at, 'unixepoch') AS changed_utc
     FROM charter_grant_changes c JOIN legal_bodies b ON b.legal_body_id = c.legal_body_id
    WHERE b.agent_id = '<agentId>'
    ORDER BY c.legal_body_id, c.grant_number, c.from_version;"
```

A grant has at most 50 versions (`GRANT_VERSIONS_MAX`, `grantChangeDoors.ts`): once its latest version is 50, the
two narrowing doors answer 409 `grant_versions_exhausted`, with nothing written, and the revocation is still taken.
The reader applies no limit: a lineage is never refused for its length.

On a deployment on the October texts the table is empty: no agreement there takes a grant, and the four doors that
narrow or revoke one answer 409 `grant_none`.

## Records

| Date (UTC) | Agent | Wall | Payer address | Settlement id | Header seen | Notes |
|---|---|---|---|---|---|---|
| _(first successful third leg goes here)_ | | | | | | |
