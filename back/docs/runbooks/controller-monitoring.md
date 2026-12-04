# Runbook — NoviController monitoring

Watcher process: `back/backend/src/monitor` · run with `npm run monitor` · unit file
`docs/runbooks/legalbody-monitor.service`.

Why it exists: `grantRole` on the controller is instant, and the 24h admin delay only gates admin
HANDOVER. The controller's delay and the treasury's policy timelock are **reaction windows, not
defenses** — they help only if a human notices inside them. This process is the noticing.
(Design: `docs/design/2026-08-13-novi-controller-design.md` §8.)

The monitor is read-only. It holds no keys, sends no transactions, opens `legalbody.db`
**read-only** and writes only its own `${DATA_DIR}/monitor.db`.

---

## Install on the box

```bash
# 1. unit
sudo cp back/docs/runbooks/legalbody-monitor.service /etc/systemd/system/
sudo systemctl cat legalbody-api          # copy User=, WorkingDirectory=, EnvironmentFile= across
sudoedit /etc/systemd/system/legalbody-monitor.service

# 2. env (all optional; the monitor refuses to start without CONTROLLER_ADDRESS, which the API
#    already sets in controller mode). Legacy pair on this box:
#      MONITOR_WATCH_FACTORIES=0x91997dFcDE0046eA4AbE67a5De9E1DF54c9B6902
#      MONITOR_WATCH_BEACONS=0xCbE36eC37673805a185a6883f9597613ABB41c97
#      ALERT_WEBHOOK_URL=https://discord.com/api/webhooks/...
sudoedit <REPO_DIR>/back/backend/.env

# 3. start
sudo systemctl daemon-reload
sudo systemctl enable --now legalbody-monitor
journalctl -u legalbody-monitor -f
```

Healthy start looks like:

```
{"opslog":"monitor_start", ... "controller":"0x9526…","factories":[…],"webhook":"configured"}
{"opslog":"monitor_beacon_resolved", ...}
{"opslog":"monitor_scanned","from":"…","to":"…","watched":16,"agents":14}
```

### ⚠ DEPLOY ORDER: the API first, then the monitor

**Before restarting `legalbody-api` after a long uptime, run `npm run ledger:prefill` in the
backend directory, as the service user, while the old API still serves.** The boot then reads only
the blocks since. Without it, a boot after 13 days read about 2.1 million blocks and kept the API
down for about 7 minutes (27 November 2026).

**On any release that adds a column to `entities`, restart `legalbody-api` BEFORE
`legalbody-monitor`.** The API migrates the schema at boot; the monitor only reads it.

The monitor refuses to start against a database missing the columns its rules read, and says so:

```
EntityLookupError: monitor: the main database is missing columns this monitor reads
  (no such column: oa_manifest_pending_version). DEPLOY ORDER: restart the API (which migrates
  the schema on boot) BEFORE the monitor. Refusing to start blind — …
```

That refusal is the desired outcome: systemd restarts the unit, and it keeps refusing until the
API has run. The alternative — which is what it used to do — is a process that starts, scans, logs
`monitor_scanned` every tick and watches **no treasury and no LegalManager proxy at all**, because
the entity query fails and the entity set is empty. Silence that looks like health is the one
failure mode this process must not have.

Mid-run the opposite rule applies and the monitor is deliberately forgiving: a lookup failure of
any kind (a locked DB, a file replaced by a restore or a litestream recovery) logs
`monitor_entity_lookup_failed` and **reuses the last known entity set** for that tick.

### Discord / Slack webhook

Discord: server → **Edit Channel → Integrations → Webhooks → New Webhook → Copy URL**.
Slack: **Incoming Webhooks** app → **Add New Webhook to Workspace** → copy URL.
Put it in `ALERT_WEBHOOK_URL` and restart. The POST body carries
`severity/rule/subject/detail/ts/dedupKey/attempt` plus `content` (Discord) and `text` (Slack), so
one URL works for either.

**The webhook URL is a bearer credential** — anyone holding it can post to the channel. It is
redacted from `redact()` and never logged. `chmod 600 .env`.

Only `WARN` and `CRITICAL` are posted. `INFO` is recorded and logged only.

**The channel down.** A post the channel does not take (a timeout, any status that is not 2xx, a
429 included) is not lost. The alert waits in `monitor.db` and is posted again:

- **When:** after 30 seconds, then 1, 2 and 4 minutes, then every 5 minutes.
- **How many:** at most 5 waiting alerts a tick, oldest first. A tick stops at the first post that
  fails, so a dead channel costs one timeout a tick, and a recovered one gets the backlog a few at
  a time.
- **What it says:** a late post's text ends with `(posted late: attempt N, alert of <time>)`.
- **Duplicates:** a page can repeat, for two reasons. A post that timed out may have arrived, and
  a post the channel took whose mark could not be written is posted once more after a restart.
  Two pages are safe; a lost one is not.
- **The cap:** after 1,000 failed posts (about 3.5 days), one `webhook_gave_up` line, and that
  alert is not posted again.
- **The heartbeat** (below) starts failing once an alert has failed five posts, about 8 minutes,
  and Healthchecks emails about 10 minutes after that: a dead webhook becomes an email some 18
  minutes after the first refused post. It keeps failing for 24 hours after an alert is given up
  on, so the cap is not read as a recovery.
- **The store down:** an alert that can be neither recorded nor posted is kept in memory (at most
  100, the oldest dropped with `alert_delivery_dropped`) and posted by the same rounds, until a
  restart.
- Alerts recorded before this delivery existed are never posted again, including posts that failed
  before it.

After a restart, `journalctl -u legalbody-monitor -n 20 | grep monitor_start` shows
`"webhook":"configured"`. Post one test message to the URL with `curl` and see it land.

Two rules once the webhook is on:

- **Deploy before you grant.** A role counts as standing only in a build that lists it. Grant a new
  standing role on chain only after the monitor that knows it is running. Granted earlier, it is
  treated as a ceremony grant and `controller_grant_ttl_exceeded` re-pages every TTL until that
  build ships.
- **Ceremony days page.** Planned CRITICALs (wallet binds, role grants, pins) still post. Say so in
  the channel before you start. A post the chat service rate-limits is logged as
  `webhook_rejected` and posted again later ("The channel down" above), so a burst reaches the
  channel late rather than not at all; the `alerts` table in `monitor.db` has them all at once.

#### The API's CRITICAL lines

The API posts its own CRITICAL ops lines to the same `ALERT_WEBHOOK_URL`: the identity check, the
person search, the scheduler's `job_failed`, the email system, formation, the company's pot's
check (`legal_body_pot_off`, in `legal-body-check.md`). Each post is in the
monitor's shape, marked `api testnet` or `api mainnet` as its subject.

- **What it carries:** the event name and, from the line, only ids, codes and counts
  (`sessionId`, `emailId`, `kind`, `op`, `status`, `code`, `field`, `consecutive`,
  `consecutiveSkips`, `attempts`, `hours`, `ageHours`, and the job's `name` on `job_failed` and
  `job_skipped`). Never an error text, a tenant or anything about a person. **The journal stays
  the record:** read the full line with `journalctl -u legalbody-api | grep <event>`.
- **A standing condition** (a session waiting for an operator, a job failing at every run) posts
  once, then at most once an hour, with `repeats`: how many were held back. A restart forgets it,
  so it posts once more after a restart.
- **Bounded:** posts are 2 seconds apart and at most 50 wait; the rest are counted in one
  `alerts_not_posted { count }` post.
- **The channel down:** a post that fails is tried once more after 30 seconds, then dropped with
  one `alert_post_failed { rule, status }` warning in the API's journal (not posted). The next
  occurrence posts again.
- **The switch:** `ALERT_API_CRITICAL=false` stops the API's posts and leaves the monitor's. The
  boot line says which, `on` or `off`:
  `journalctl -u legalbody-api --since '7 days ago' | grep 'CRITICAL lines to the alert channel' | tail -1`.
- **Before the first deploy with it:** count a week of the API's CRITICAL lines, to know what the
  channel will see: `journalctl -u legalbody-api --since '7 days ago' | grep -c '"severity":"CRITICAL"'`
  (and without `-c`, by event, to see which repeat).
- **Not covered:** an API that is down or crash-looping posts nothing. The dead-man's switch below
  is what sees it.

### Config

| Var | Default | Notes |
|---|---|---|
| `CONTROLLER_ADDRESS` | — | **Required.** Refuses to start without it. |
| `ALERT_WEBHOOK_URL` | none | Discord/Slack. Secret. The API posts its CRITICAL lines to it too. |
| `ALERT_API_CRITICAL` | true | `false` stops the API's posts; the monitor's are unchanged. |
| `MONITOR_POLL_SEC` | 30 | Poll interval. |
| `MONITOR_GRANT_TTL_MIN` | 15 | How long a break-glass grant may stand before paging. |
| `MONITOR_LOOKBACK_BLOCKS` | 5000 | Cold-start window only (never genesis). |
| `MONITOR_WATCH_FACTORIES` | none | Extra factories. Configured `FACTORY_ADDRESS` is watched anyway. |
| `MONITOR_WATCH_BEACONS` | none | Extra beacons. The configured factory's `beacon()` is read at startup. |
| `MONITOR_WATCH_LEGAL_BODY_FACTORIES` | none | Extra legal-body factories. Configured `LEGAL_BODY_FACTORY_ADDRESS` is watched anyway. After a factory redeploy, the old factory goes here so the bodies it created stay watched. |

---

## Rules

Severity: **INFO** = recorded, never paged · **WARN** = look today · **CRITICAL** = look now.

| Rule | Severity | Fires on |
|---|---|---|
| `controller_role_granted` | WARN, **CRITICAL** if WILDCARD or a role outside the 7 standing selectors; INFO for the first admin and the executor's standing grants in the controller's creation transaction (below) | controller `RoleGranted` |
| `controller_grant_ttl_exceeded` | CRITICAL, re-pages every TTL | a grant still open after `MONITOR_GRANT_TTL_MIN` |
| `controller_role_revoked` | INFO | controller `RoleRevoked` (closes the TTL row) |
| `controller_admin_transfer_scheduled` | CRITICAL | `DefaultAdminTransferScheduled` |
| `controller_admin_transfer_canceled` | CRITICAL | `DefaultAdminTransferCanceled` |
| `controller_admin_delay_change_scheduled` | CRITICAL | `DefaultAdminDelayChangeScheduled` |
| `controller_admin_delay_change_canceled` | CRITICAL | `DefaultAdminDelayChangeCanceled` |
| `controller_default_admin_granted` | CRITICAL; INFO for the first admin in the controller's creation transaction (below) | `DEFAULT_ADMIN_ROLE` granted = handover COMPLETED |
| `controller_bound_target_set` | CRITICAL; INFO for a pin, never an unpin, in the controller's creation transaction (below) | `BoundTargetSet` (a selector pin changed or unpinned; the detail names the selector when the executor holds it) |
| `controller_relayed` | INFO | `Relayed` — audit trail only, never paged |
| `beacon_upgraded` | CRITICAL | `Upgraded` on any watched beacon |
| `factory_ownership_transfer_started` | CRITICAL | `OwnershipTransferStarted` on any watched factory, legal-body factories included |
| `factory_ownership_transferred` | CRITICAL; INFO when the zero address hands the factory to `CONTROLLER_ADDRESS`, which only its constructor does (neither factory can renounce) | `OwnershipTransferred` on any watched factory, legal-body factories included |
| `registry_agent_wallet_set` | INFO on match, **CRITICAL** on rebind or clear | registry wallet bind for one of our agents |
| `registry_identity_transfer` | INFO if it lands on the recorded manager, else **CRITICAL** | identity NFT moved (mints ignored) |
| `treasury_policy_update_scheduled` | WARN, **CRITICAL** if the payout address changes | `PolicyUpdateScheduled` on any of our treasuries |
| `treasury_guardian_notification` | same as above | the guardian-facing copy — subject is the ENTITY |
| `treasury_policy_update_vetoed` / `treasury_policy_updated` | INFO | veto / settle |
| `legal_amendment_scheduled` | **WARN always**, **CRITICAL** if the hash is not the one we have pending | `AmendmentScheduled` on any of our `LegalManager` proxies |
| `legal_amendment_guardian_notification` | same as above | the guardian-facing copy — subject is the ENTITY |
| `legal_amendment_vetoed` | WARN | `AmendmentVetoed` — the guardian stopped an amendment |
| `legal_veto_lifted` | INFO | `VetoLifted` — the guardian re-allowed a hash they had blocked |
| `legal_amendment_executed` | INFO on match, **CRITICAL** if the executed hash is not the pending one | `OperatingAgreementUpdated` |
| `legal_body_created` | INFO | `LegalBodyCreated` on a watched legal-body factory; the body joins the watch set (`legal_bodies_seen` in `monitor.db`) |
| `legal_body_dissolution_initiated` | CRITICAL | `DissolutionInitiated` on a legal body: the guardian acted, or someone holds the guardian's key |
| `legal_body_dissolution_cancelled` | WARN | `DissolutionVetoed` on a legal body: the body is Active again |
| `legal_body_dissolved` | WARN | `Dissolved` on a legal body: final |
| `legal_body_amendment_scheduled` | WARN if the hash is the factory's `pendingAmendment(body)`, else **CRITICAL** | `AmendmentScheduled` on a legal body; CRITICAL also when the pending slot cannot be read or the body's factory is unknown |
| `legal_body_version_published` | **CRITICAL**; INFO for version 1 | `VersionPublished` on a watched legal-body factory. Version 1 is listed by the factory's constructor and by nothing else |
| `legal_body_version_withdrawn` | CRITICAL | `VersionWithdrawn` on a watched legal-body factory |
| `legal_body_upgrade_scheduled` | WARN | `LegalBodyUpgradeScheduled`: the guardian signed an upgrade of the body's code, or someone holds the guardian's key |
| `legal_body_upgrade_cancelled` | INFO | `LegalBodyUpgradeCancelled`: the guardian cancelled the waiting upgrade |
| `legal_body_upgraded` | INFO | `LegalBodyUpgraded`: the factory moved the body to the version its guardian signed for |
| `legal_body_upgraded_outside_factory` | CRITICAL | `Upgraded` on a legal body with no matching record from its factory in the same transaction; also when the body's factory is unknown or not watched, or when a body is created on code that is not its factory's version 1 |
| `legal_body_code_mismatch` | CRITICAL, once per body and wrong code seen | A legal body of a watched factory that lists versions whose own code is not the standard ERC-1967 proxy (`check: "runtime"`), or whose implementation slot names other code than the version its factory records (`check: "implementation"`). Checked for each body seen created or upgraded, then for every watched body in turn, four a tick |

**The deployment's own events.** At its start the monitor proves, as the API does, that `CONTROLLER_DEPLOY_TX` in `CONTROLLER_DEPLOY_BLOCK` created `CONTROLLER_ADDRESS`. The controller's constructor emits its first admin's grant, the executor's standing grants and its selector pins in that transaction, and no later transaction can carry its hash, so those are recorded at INFO with `atDeploy: true` in the detail. WILDCARD, any other role, a standing role to another account and an unpin stay at their usual severity even there. If the proof fails or cannot be read, the monitor logs `monitor_deploy_tx_unproved` (error) and starts anyway: it then recognises nothing, and those events page as any other. The proof runs at every start, so once the node no longer serves the deploy block's receipts, every start logs that line; the deployment's events are then long scanned, and the line is harmless unless a scan still has to reach the deploy block.

---

## Response by alert

### `controller_role_granted` (CRITICAL) / `controller_grant_ttl_exceeded`

**Meaning.** Someone gave an address the right to relay a selector through the controller.
CRITICAL means it was WILDCARD (relay ANY selector at ANY target) or a role outside the seven the
deploy granted. The TTL variant means the grant is still standing — a `BreakGlassOneShot` ceremony
grants, acts and renounces in ONE transaction, so a standing grant is either a broken ceremony or
not ours.

**Do.**
1. Is a ceremony in progress? Ask the admin key holder directly. Do not assume.
2. If yes — confirm the helper spent itself: the ceremony tx should also contain `RoleRevoked`.
   `BreakGlassOneShot.execute` returns `(ok, data)`; **read `ok`** — a failed action needs a fresh
   grant and a fresh helper, and the roles are renounced either way.
3. If no ceremony: the admin **revokes the role now**
   (`controller.revokeRole(role, account)`), then rotate the executor key
   (`PLATFORM_PRIVATE_KEY`) and re-grant the seven selectors to the new address. Restart the API —
   `bootVerify` will refuse to boot until all seven grants and both pins are correct on-chain.
4. Check `controller_relayed` INFO rows around the same block for what the grant was used for.

### `controller_admin_transfer_scheduled` / `_canceled`, `controller_default_admin_granted`

**Meaning.** The controller's DEFAULT_ADMIN is being handed over (or the handover completed).
`detail.acceptableAt` is when it can be accepted; `detail.renounce: true` means the new admin is
`address(0)` — **that permanently freezes governance** (manager is immutable, no one can ever
rotate a role again).

**Do.** If this is not a ceremony you are running, the current admin calls
`cancelDefaultAdminTransfer()` **before `acceptableAt`**. That window is the entire defense. If
`controller_default_admin_granted` already fired, the handover is done: verify `defaultAdmin()`
on-chain and treat an unrecognised address as a full compromise of platform authority.

### `controller_admin_delay_change_scheduled` / `_canceled`

**Meaning.** Someone is changing the length of the reaction window itself. A shortened delay is a
precursor move.

**Do.** Confirm with the admin holder. If unplanned, `rollbackDefaultAdminDelay()`.

### `controller_bound_target_set`

**Meaning.** An M5 pin changed. Pins are what stop a registry selector being relayed at an
arbitrary contract. `detail.unpinned: true` means the pin was removed entirely.

**Do.** Unless you just migrated the registry, re-pin from the admin
(`setBoundTarget(selector, IDENTITY_REGISTRY)`) and treat the admin key as suspect. Restarting the
API re-verifies both pins and refuses to boot if they are wrong.

### `beacon_upgraded`

**Meaning.** The implementation behind a beacon changed — **every agent behind it now runs
different logic**, with no per-agent consent and no timelock. Highest blast radius on the chain.

**Do.** If unplanned: this is an incident. Compare `detail.implementation` against the known-good
impl (`0xc2e89ABf562f2EB366e4dde42325af16EeF542a6` on testnet). The beacon owner (the controller,
or `0x4819…F6e0` for the legacy beacon) must upgrade back. Pause treasuries
(`AgentTreasury.pause()`, guardian or manager) while you assess.

### `factory_ownership_transfer_started` / `_transferred`

**Meaning.** Ownable2Step on a factory. `Started` is the OFFER, and it is the last cancellable
moment; `Transferred` is done. The factory owner controls `createEntity` and is the beacon owner's
counterpart in the deploy.

**Do.** If unplanned, the current owner re-calls `transferOwnership(currentOwner)` to void the
pending offer before it is accepted. After `Transferred`, verify `factory.owner()` — if it is not
the controller, no new entity can be created correctly and the API's `bootVerify` will refuse to
start.

### `registry_agent_wallet_set` (CRITICAL)

**Meaning.** `outcome: "unexpected_rebind"` — the agent's wallet was bound to something other than
the operator we recorded. This is the **one granted operation with no timelock and no guardian
veto**. `outcome: "cleared"` — the binding was removed (the registry does this on every transfer,
and on `unsetAgentWallet`).

**Do.**
1. Compare `detail.newWallet` with `detail.recordedOperator`. If the new wallet is an operator we
   rotated to and simply did not record, fix the DB row; otherwise treat as compromise.
2. Until resolved, the agent resolves to a wallet we do not control — **stop paying it**. Pause the
   treasury.
3. Re-bind through the normal path once ownership is confirmed (the bind needs an EIP-712
   `AgentWalletSet` signature from the new wallet AND the NFT owner as caller).

### `registry_identity_transfer` (CRITICAL)

**Meaning.** The agent's identity NFT moved to an address that is not the manager we recorded.
Note the registry **clears the `agentWallet` binding on transfer**, so the agent cannot be resolved
to a wallet until re-bound.

**Do.** Verify `ownerOf(agentId)`. If the NFT left our control, the identity is gone (ERC-721; we
cannot pull it back). Mark the entity, stop routing payments to it, and treat the executor/admin
keys as suspect — only the NFT owner could have moved it.

### `treasury_policy_update_scheduled` + `treasury_guardian_notification`

**Meaning.** A new spend policy is scheduled on one of our treasuries. **CRITICAL means the PAYOUT
ADDRESS is changing** — that is exactly the shape a backend breach takes: point the money
elsewhere, wait out the timelock, drain. The guardian row carries `guardian` and `vetoDeadline`.

**Do.**
1. Did we schedule it? Check for a matching `controller_relayed` INFO row and a wizard/API action.
2. **Notify the guardian immediately** — the guardian is the user's own wallet and is the ONLY
   party outside the backend domain. Their veto is the designed line of defense.
   `AgentTreasury.vetoPolicyUpdate(policyId)` before `detail.vetoDeadline`.
3. If the backend is suspect, also `pause()` the treasury.

`currentPayoutAddress: "unreadable"` means the on-chain read failed — the alert stayed WARN, but
**it is not evidence the payout is unchanged**. Read `payoutAddress()` manually.

### `legal_amendment_scheduled` + `legal_amendment_guardian_notification`

**Meaning.** A new operating-agreement hash is scheduled on one of our `LegalManager` proxies —
the entity's legal terms are being amended, through the same timelock the treasury policy uses.

The notification fires **unconditionally at WARN**, even when everything is expected. INFO never
leaves the box, and a notification nobody receives is not a notification. Normal operation
produces one of these per anchored manifest version (v2 when the state files the company, v3 when
the IRS issues the EIN), so a WARN here is routine — the thing to read is `matchesPending`.

**CRITICAL means `detail.matchesPending` is false**: the hash on chain is not the one this
deployment records as pending (`entities.oa_manifest_pending_hash`). That is the shape a backend
compromise takes — a hash we did not choose, inside our own timelock. It is also what an empty
`expectedPendingHash` produces, deliberately: **the database comparison only ever ESCALATES**. A
match never downgrades below WARN, and a missing record never silences the alert.

**Do.**
1. Did we schedule it? `journalctl -u legalbody-api | grep anchor_step` — a legitimate amendment
   has `code:"opened"` then `code:"schedule_broadcast"` with the same `manifestHash`, and the
   manifest itself is at `${DATA_DIR}/documents/manifest-<entityKey>-v<n>.json`.
2. **Notify the guardian** — `detail.action` is the literal call:
   `cancelOperatingAgreementUpdate(<hash>)` on the proxy, before `detail.vetoDeadline`.
3. A veto is permanent for that hash until `liftVeto`, and the backend parks the entity's WHOLE
   anchor pipeline on it — that is the design (a veto is a stop sign, not a per-hash speed bump a
   re-versioning backend routes around). Anchoring for that entity resumes only after the guardian
   lifts it or an operator acknowledges the cycle (below).

### Ending an anchor HOLD — `anchor-ack`

Two cycle states park an entity's whole anchor pipeline until a human acts, and both are logged as
`anchor_held` in the API's journal (WARN, **once per entity per day**: the condition does not
change on its own, so it is not repeated every tick). They do not reach the alert webhook:

| `oa_anchors.state` | What happened | Ends by |
|---|---|---|
| `vetoed` | The guardian cancelled this manifest hash | `liftVeto` on chain (the loop notices within `VETO_RECHECK_CAP_MS`, 15 min), **or** an ack |
| `failed` | The stored manifest stopped re-hashing to the scheduled anchor (`anchor_rehash_mismatch`), or a manager call reverted deterministically until its attempts ran out (`anchor_revert_exhausted`) | an ack only |

```bash
# what is held, and why
sqlite3 -header data/legalbody.db \
  "SELECT entity_key, version, state, attempt, substr(error,1,80) FROM oa_anchors
    WHERE state IN ('vetoed','failed');"

# the ack: this version will never be anchored, move the pipeline on
cd back/backend && npm run cli -- anchor-ack <entityKey> <version>
```

**Read the caveat the command prints.** An ack is a statement about OUR records. If the amendment
is still scheduled on chain it stays executable there forever, and only the guardian can stop it —
so on a `failed` cycle whose hash must never land, the guardian must veto it as well.

`anchor_revert_exhausted` is worth reading before acking: a deterministic revert names itself
(`NotManager`, `NotActive`, a custom error) and the ack does not fix whatever it named. A legacy
agent whose `LegalManager` obeys an old EOA reverts `NotManager` forever, and its cycle should be
acked; a transient RPC problem never lands here at all (it parks with a backoff and burns no
attempt, by design).

⚠ **There is no manager-side cancel.** Once scheduled, a hash stays executable FOREVER after its
delay elapses, and only the guardian can stop it. That is why this alert exists and why the
backend never schedules a hash twice (a re-schedule would silently reset the clock and shorten
the window this alert just promised the guardian).

### `legal_amendment_executed` (CRITICAL)

**Meaning.** An operating-agreement hash landed that we did not have pending. Two shapes:
a superseded amendment that stayed executable and was then executed by someone, or a hash nobody
here proposed. `detail.regression: true` narrows it further — the chain re-anchored the version we
already had while a NEWER one was pending, i.e. the anchor went BACKWARDS.

**Do.** Compare `meta().operatingAgreementHash` on the proxy against `oa_manifest_anchored_hash`
and the `oa_anchors` rows for that entity. If the landed hash matches a `superseded` cycle, the
manifest for it is still on disk and the change is knowable; if it matches nothing, treat the
platform key as suspect.

### `legal_body_version_published` / `legal_body_version_withdrawn` (CRITICAL)

Listing a version of the legal body's code, and withdrawing one, happen only in a release ceremony:
both functions are pinned to the factory on the controller and granted to no key. A listed version
moves no legal body. Each guardian still has to sign, and then wait out the body's delay.

1. **Is a release ceremony running?** If yes, check the alert's `implementation` and `codehash`
   against the release's record (`docs/runbooks/legal-body-version-release.md`) and stop here.
2. **If not, the controller's admin authority was used outside a ceremony.** Treat it as a
   compromise of that key. To stop a version nobody meant to list, run the withdraw ceremony of
   the same runbook: a withdrawn version can no longer be scheduled or carried out, even for an
   upgrade already waiting.
3. Look for `legal_body_upgrade_scheduled` on the same version, and tell each of those guardians.

### `legal_body_upgrade_scheduled` (WARN)

Only a guardian's signature schedules an upgrade, and anyone may send it. Confirm with the guardian
that they signed. If they did not, the guardian's key is in someone else's hands: the guardian
cancels the upgrade (`cancelLegalBodyUpgrade`, or a signed cancel anyone can send) before
`executableAt`, and the version can be withdrawn as a second stop.

### `legal_body_upgraded_outside_factory` (CRITICAL)

A legal body's code was set and its factory holds no record of it in the same transaction. The
body accepts a new code only from its factory, so this should not be possible: read the alert's
`note` first, which says which check failed.

1. If the note says the factory is unknown or not on the watch list, add the factory to
   `MONITOR_WATCH_LEGAL_BODY_FACTORIES` and compare by hand: the factory's `versionOf(body)` and
   `versionInfo(version).implementation` against the alert's `implementation`.
2. If the note says version 1 could not be read: the monitor reads version 1 before it judges a
   window that holds a creation, and when that read fails it logs
   `monitor_first_version_read_failed`, pages nothing and reads the same window again at the next
   tick. So this note should not appear. If it does, compare the alert's `implementation` with the
   factory's `implementation()` by hand.
3. Otherwise treat the body as compromised: stop serving it, and check its code against the
   factory's list before anything else.

### `legal_body_code_mismatch` (CRITICAL)

A legal body's own code is not what its factory records. The public statement already refuses
it: every request about the body answers `unknown`, it is not on the `/transparency` list, and the
API logs `legal_body_code_mismatch` at most once an hour. The alert's `detail` says which check
failed, at which block, what was seen and what the factory records (`version`, `recorded`).

1. Read the body yourself at the alert's `block`, with `--block <block>` on each command:
   `cast code <body>` and
   `cast storage <body> 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc`, and
   the factory's `versionOf(body)` and `versionInfo(version)`. For `check: "runtime"` the alert's
   `seen` is the keccak256 of the code: compare it with `cast keccak $(cast code <body> --block
   <block>)`. For `check: "implementation"`, `seen` is the slot's word itself.
2. `check: "runtime"`: the body is not the standard proxy. If every new body of a factory pages
   this way, the factory was built with another proxy than the one the backend pins
   (`STANDARD_PROXY_RUNTIMES` in `back/backend/src/adapters/arc/legalBodyProxyCode.ts`): stop
   creating bodies on it until the build is understood.
3. `check: "implementation"`: the body runs other code than its recorded version. Treat it as
   compromised, as above: stop serving it, and compare the code it points to with the factory's
   list before anything else.

A read that fails pages nothing: the monitor logs `monitor_body_code_read_failed` and checks that
body again at the next tick. Lasting lines of it mean the RPC is the problem, not the body.

The page is sent once per body and wrong code seen. A post the channel does not take is posted
again until it does ("The channel down" above).

### `controller_relayed`, `treasury_policy_updated`, `treasury_policy_update_vetoed`, `legal_veto_lifted` (INFO)

Never paged. These are the trail you read to answer "was this us?" during any of the above.

---

## Querying the trail

```bash
# live pages
journalctl -u legalbody-monitor -f | grep monitor_alert

# everything critical today
journalctl -u legalbody-monitor --since today | grep '"severity":"CRITICAL"'

# the audit log itself (INFO included)
sqlite3 -header data/monitor.db \
  "SELECT datetime(ts/1000,'unixepoch') AS t, severity, rule, subject FROM alerts ORDER BY id DESC LIMIT 40;"

# alerts the channel has not taken yet, and those given up on
sqlite3 -header data/monitor.db \
  "SELECT datetime(ts/1000,'unixepoch') AS t, severity, rule, subject, delivery, delivery_attempts AS attempts FROM alerts WHERE delivery IN ('pending','gave_up') ORDER BY id;"

# grants the monitor believes are still open
sqlite3 -header data/monitor.db "SELECT * FROM open_grants;"

# where the scan is
sqlite3 data/monitor.db "SELECT last_scanned_block FROM cursor;"
```

## Operating notes

- **Re-scanning is safe.** Every alert carries a dedup key derived from `(rule, txHash, logIndex)`,
  so a re-read chunk or a restart never double-pages. To force a re-scan of recent history:
  `sqlite3 data/monitor.db "UPDATE cursor SET last_scanned_block = <block>;"` and restart.
- **Deleting `monitor.db` is a cold start**, not a disaster: the monitor resumes from
  `latest - MONITOR_LOOKBACK_BLOCKS`. It will re-alert on anything in that window, and it forgets
  which grants were open and which alerts were waiting for the channel.
- **`getLogs` block-range caps differ per endpoint.** The token'd RPC the box once used accepted
  100,000. Arc's public RPC rejected 90,000 and 50,000 but served 5,000 (measured 2026-08-18 at its
  old address `rpc.testnet.arc.network`). At its current address `rpc.testnet.arc.io`, Arc's docs
  put the cap at 10,000 blocks per query: a 10,001-block window is refused and a 10,000-block one
  served (measured
  2026-10-19). It also refuses a query that lists more than 20 addresses, with the same
  `requested range too large` error. The monitor starts at 90,000 and **halves on every
  `requested range too large`** down to a 1,000-block floor, logging `monitor_range_reduced`. It
  needs one tick per halving, so after a switch to a stricter endpoint expect a few minutes of
  `monitor_range_reduced` before `monitor_scanned` resumes: that is the monitor tuning itself, not
  an outage. The cursor advances per chunk, so a failed chunk is simply re-read.
- **The public RPC rate-limits.** viem reports it as `Request exceeds defined limit` with the
  detail `rate limit exceeded`. After any downtime the catch-up hits it: expect a burst of
  `monitor_scan_failed` while the cursor keeps advancing, then `monitor_scanned` once a tick reaches
  the head (on 2026-10-19, 31 failures over about 20 minutes for three days of blocks). The
  heartbeat measures cursor progress, so a burst like that does not alert.
- `monitor_range_floor_reached` means shrinking did not help: the endpoint is refusing even a
  1,000-block window. Check the RPC, do not wait it out.
- **What is NOT tracked for TTL:** `DEFAULT_ADMIN_ROLE` (permanent by design — never renounce) and
  the seven standing selector roles **held by the executor address** (the exact pairing
  `bootVerify` asserts at every API boot). Anything else is treated as a ceremony grant.
- **Silence is not proof.** If `monitor_scanned` stops appearing, the watcher is not watching:
  `systemctl status legalbody-monitor`. Persistent `monitor_scan_failed` /
  `monitor_head_read_failed` / `monitor_first_version_read_failed` lines mean the RPC is the
  problem, not the chain: the last one holds the cursor on a window that holds a legal body's
  creation until version 1 of its factory can be read. The heartbeat below turns a frozen cursor
  into an alert.

## Dead-man's switch

The monitor cannot report its own death, nor the box's. Two checks from outside cover that.

**1. The heartbeat.** `novi-heartbeat.sh`, run every 2 minutes by `novi-heartbeat.timer` as the
`novi` user. When every check passes it pings a Healthchecks.io check. When one fails it writes the
reasons to that check's event log (`/log`, which does not change the check's state) and skips the
ping. The check is set to a period of 5 minutes and a grace of 5 minutes, so it goes down, and
alerts, about 10 minutes after the last good run. A failure that clears inside that window never
alerts.

| Check | Fails when |
|---|---|
| `/transparency` over the public hostname | the API does not answer, DNS or TLS is broken, or it reports `"legalBodiesAvailable":false` (it cannot read the chain) |
| Monitor progress | `last_scanned_block` in `monitor.db` has not moved since the previous run. It moves on every tick that reads a window, rate-limited catch-up included, and freezes when the chain head cannot be read, or when version 1 of a legal-body factory cannot be read for a window that holds a creation (`monitor_first_version_read_failed`). |
| Units | `legalbody-api`, `legalbody-monitor` or `litestream` is not active |
| Disk | the filesystem holding `DATA_DIR` is 90% full or more |
| Certificate | the public certificate expires within 7 days |
| Gas (optional) | a chosen address holds less native USDC than a floor |
| Alert channel | an alert in `monitor.db` has failed five posts or more (about 8 minutes of failures), or one was given up on in the last 24 hours ("The channel down"). A count that cannot be read, as before the monitor added its delivery columns, is only logged |

With no linked legal body, `/transparency` reports `true` without reading the chain; the monitor
progress check still covers a dead RPC.

**Reading a down alert.** Open the check in Healthchecks: the latest `log` events carry the
reasons, one per line. Then go to the matching place: `systemctl status <unit>`, the RPC
(`journalctl -u legalbody-monitor -n 50`), `df -h`. No recent `log` event at all means the script
did not run or could not reach Healthchecks: the box, its network or the timer itself is down
(`systemctl list-timers novi-heartbeat.timer`). The check comes back up, with a notice, on the
first good run after the fix.

**`N alert(s) wait for the alert channel`.** The channel is refusing the monitor's posts.
1. Read why: `journalctl -u legalbody-monitor --since '1 hour ago' | grep -E 'webhook_(failed|rejected|gave_up)'`.
   A `status` of 401 or 404 means the URL is wrong or the webhook was deleted; a 429 means the
   channel is rate-limiting; a timeout means it cannot be reached.
2. Fix `ALERT_WEBHOOK_URL` if needed and restart the monitor. The waiting alerts then go out by
   themselves, a few a tick, marked late. Read them all at once in `monitor.db` with the query
   under "Querying the trail".
3. To stand them down instead (the webhook was removed on purpose, or the alerts were handled
   another way), with the monitor running or not:
   `sqlite3 data/monitor.db "UPDATE alerts SET delivery = 'gave_up', next_attempt_at = 0 WHERE delivery = 'pending' OR (delivery = 'gave_up' AND next_attempt_at > 0);"`.
   Without a webhook URL nothing is ever posted again, so waiting alerts would otherwise keep the
   check failed.

**Tuning.** If rate-limit bursts after downtime ever last longer than 10 minutes, raise the grace,
not the period. Before a planned stop longer than 10 minutes (an upgrade, a restore), pause the
check in Healthchecks, and resume it after.

**Create the check, once, in Healthchecks:** Simple schedule, period 5 minutes, grace 5 minutes.
Add the chat and the email integrations with both the down and the up notifications on. Copy the
check's ping URL. The defaults (a period of one day) would keep the switch silent for a day.

**Install, once, on the box:**

```bash
sudo install -m 0755 <REPO_DIR>/back/docs/runbooks/novi-heartbeat.sh /usr/local/bin/novi-heartbeat
sudo install -m 0644 <REPO_DIR>/back/docs/runbooks/novi-heartbeat.service \
  <REPO_DIR>/back/docs/runbooks/novi-heartbeat.timer /etc/systemd/system/
sudo install -d -m 0750 -o root -g root /etc/novi
sudo install -m 0600 -o root -g root /dev/null /etc/novi/heartbeat.env
sudoedit /etc/novi/heartbeat.env      # the settings below
sudo systemctl daemon-reload
sudo systemctl enable --now novi-heartbeat.timer
sleep 5; journalctl -u novi-heartbeat -n 20
```

Enabling the timer runs the service at once. Expect no `heartbeat:` line in the journal; any line
there names a real problem to fix first. One exception: installed before the monitor runs a build
with alert delivery, the script logs `heartbeat: waiting alerts unreadable` at every run until the
monitor restarts on that build and adds its columns. Restart the monitor first, then install the
script. To run it by hand later, `sudo systemctl start
novi-heartbeat.service`, but not within 30 seconds of the previous run: the monitor polls every
30 seconds, so a second run that soon reports the cursor stuck (and logs it, without alerting).

Settings (`/etc/novi/heartbeat.env`, root only: systemd reads it before switching to `novi`, so
the API and the monitor, which also run as `novi`, never see the ping URL):

```bash
HC_PING_URL=https://hc-ping.com/<check-uuid>   # secret: whoever holds it can keep the check green
DATA_DIR=<REPO_DIR>/back/backend/data
# Optional, all three or none:
# GAS_ADDRESS=<an address that pays gas>
# GAS_FLOOR_USDC=1
# ARC_RPC_URL=https://rpc.testnet.arc.io
```

The heartbeat has its own settings file on purpose: it must not read the backend's `.env`, which
holds keys. After an update of the script, run the `install` line for it again.

**Acceptance test** (after install, and before any event where an outage would matter):
`sudo systemctl stop legalbody-monitor`, wait about 12 minutes, see the alert arrive with the
reasons in the event log, `sudo systemctl start legalbody-monitor`, see the recovery notice within
a few minutes. Repeat once with `legalbody-api` at a quiet hour: it is a public outage of about
12 minutes.

**2. The outside keyword check.** A keyword monitor on `https://api.novicorpus.com/transparency`
that alerts when `"legalBodiesAvailable":true` is missing, every 5 minutes. It watches the public
path from outside the box, independently of the heartbeat script.

Both send to the same chat channel as the webhook, with email as a second route, so a muted
channel never hides an alert.

## Known gaps

- The heartbeat checks that `litestream` is running, not that its replicas are fresh. Restore one
  by hand (`sudo litestream restore -o /tmp/check.db <DATA_DIR>/legalbody.db`, then delete the
  copy) before an event where data loss would matter.
- No alerting on `AgentTreasury` `Paused`/`OperatorRotated`/`EmergencyWithdrawn`, or on
  `LegalManager` **dissolution** events (`DissolutionInitiated`, `DissolutionVetoed`, `Dissolved`,
  `AssetsSwept`, `NativeSwept`). The operating-agreement AMENDMENT gap named here is closed as of
  PR 3 of the doola formation work (`legal_amendment_*`); the dissolution gap is NOT, and stays
  listed. Add if the §8 set proves too narrow in practice.
- The wallet-bind rule keys off the registry's `MetadataSet(agentId, "agentWallet", …)` event —
  the live ERC-8004 registry has **no** `AgentWalletSet` event (verified 2026-08-18 against the
  verified implementation `0x7274e874ca62410a93bd8bf61c69d8045e399c02`). If the registry proxy is
  ever upgraded, re-confirm that event before trusting this rule.
