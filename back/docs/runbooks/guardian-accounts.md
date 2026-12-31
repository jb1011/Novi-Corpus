# Runbook: the guardian accounts and the Face ID sign-in

Where the setting is on, the Guardian of each new company is an account of its own on chain: a Safe
with one owner, a wallet of the founder, and one address of the founder's recovery kit, which can
give the account another owner after a wait of seven days. This server plans the account when the
company is created, and pays for its creation once the company is cleared. A founder can sign up with
Face ID, and Turnkey then holds their wallets. This page is for the operator: the settings, each line
that can page you, and what may be repaired by hand.

Code: `back/backend/src/founder/` (the sign-in, the recovery kit, the accounts and their creation),
`back/backend/src/guardianAccount/` (what an account is, and the check of its contracts),
`back/backend/src/adapters/turnkey/founderOrg.ts` (what is asked of Turnkey),
`back/backend/src/api/routes/founder.ts` (the doors).

**Never put these in a ticket, a chat or a commit:** an address of a recovery kit, a kit's number, an
account's salt, or a founder's wallet beside their name. No line of the server holds any of them. An
account is named by its id (`ga_…`), a kit by its own (`kit_…`).

## 1. The settings

| Setting | Default | What it is |
| ------- | ------- | ---------- |
| `LEGAL_BODY_GUARDIAN_ACCOUNTS` | `off` | `on`: each new company for a legal body gets a guardian account. |
| `GUARDIAN_ACCOUNT_MAX_CREATES_PER_DAY` | 20 | How many creations the whole deployment signs in 24 hours. Beside it, one account has three at most, and one creation costs 0.1 USDC at most. |
| `TURNKEY_FOUNDER_ORGANIZATION_ID`, `TURNKEY_FOUNDER_API_PUBLIC_KEY`, `TURNKEY_FOUNDER_API_PRIVATE_KEY` | none | The Turnkey organization that holds the founders' accounts and nothing else. All three or none: with none, Face ID is not offered. The private one is a secret. |
| `FOUNDER_PASSKEY_RP_ID`, `FOUNDER_PASSKEY_ORIGINS` | none | The site the passkeys belong to. Required with the three above. |
| `FOUNDER_KEY_SLOTS` | 5 | How many wallets a Face ID sign-up makes, 2 to 10: the first signs in, each other one owns the account of one company. |

Every change is read at the API's start. `.env.example` says what form each value has.

**Turning the accounts on** needs:

- the legal-body feature (`LEGAL_BODY_FACTORY_ADDRESS`, `CONTROLLER_ADDRESS`), and a chain this build
  has the account's contracts for. The API does not start otherwise, and says which one is missing. On
  mainnet it needs the Face ID settings too;
- a platform wallet that holds USDC: it pays for each creation;
- with Face ID, the founders' Turnkey organization set to our origins. `scripts/founder-org-check.mts`,
  run from `back/backend`, reads what the live organization answers and changes nothing.

After the start, look for `guardian_account_gate_on` (section 3): until it comes, nothing is planned
and nothing is created.

**While the accounts are on, no order for a legal body is taken, from anybody.** `POST
/legal-body-orders` answers 503 `orders_not_open`: an order still names the sign-in wallet as the
Guardian, which is not the company's account.

**Turning them off again** is a restart with `off`. What it does:

- The doors under `/founder/` are gone (404): nobody signs up with Face ID, keeps a kit or reads an
  account.
- **Two doors refuse a founder who signed up with Face ID**, since their wallet only signs in and must
  never be a Guardian: an order (`POST /legal-body-orders`) answers 503 `orders_not_open`, and a new
  company for a legal body (`POST /companies`) answers 503 `guardian_accounts_closed`. An order for a
  company that has an account already is refused too, whoever its founder is.
- A founder with a wallet of their own creates companies as before this feature. A company made then
  has no guardian account, and is given none when the setting is on again.

What it does not do:

- It does not sign anybody out, and it does not stop Face ID founders from signing in. That is the
  three `TURNKEY_FOUNDER_*` settings: without them each sign-in of a Face ID founder answers 503. Do
  not remove them while one founder has signed up with Face ID.
- It does not undo or finish what was begun. An account that was planned stays planned, also where the
  founder has paid: it is created once the setting is on again. A creation that was sent can still
  land, and is then read and noted only once the setting is on again. Meanwhile it is not sent again
  and no line speaks of it. Before you turn the setting off, look for one with the query of section 5
  that lists what is on its way.

## 2. When you are paged

The channel shows the event and a code, never an id of an account (`controller-monitoring.md`, "The
API's CRITICAL lines"). The journal has the full line:

```bash
journalctl -u legalbody-api --since '2 hours ago' | grep '"severity":"CRITICAL"' \
  | grep -E '"opslog":"(guardian_account|founder|recovery_kit)_'
```

Each company's account in trouble is a post of its own, once an hour at most. Then read the account's
row and what was sent for it:

```bash
ID=ga_00000000000000000000000000000000   # from the line
sqlite3 -readonly -header -cmd ".timeout 5000" "$DATA_DIR/legalbody.db" \
  "SELECT g.guardian_account_id, g.account_id, g.company_id, c.status, g.state, g.address,
          datetime(g.code_seen_at / 1000, 'unixepoch') AS code_seen_utc,
          datetime(g.out_of_use_at / 1000, 'unixepoch') AS out_of_use_utc,
          datetime(g.next_check_at / 1000, 'unixepoch') AS next_check_utc
     FROM guardian_accounts g LEFT JOIN companies c USING (company_id)
    WHERE g.guardian_account_id = '$ID';
   SELECT tx_hash, nonce, datetime(signed_at / 1000, 'unixepoch') AS signed_utc,
          datetime(last_broadcast_at / 1000, 'unixepoch') AS last_sent_utc,
          datetime(dead_at / 1000, 'unixepoch') AS dead_utc
     FROM guardian_account_sends WHERE guardian_account_id = '$ID' ORDER BY signed_at;"
```

An account is `planned` until the chain is read to hold it exactly as it was planned, then `created`. A
row of the second list with no `dead_utc` can still land. The founder reads `planned`, then `creating`
once a creation was signed, then `created`.

**A company that is paid for, with an account that stays `planned` and no line.** The founder is on
hold, or their owner wallet has no clear verdict yet: `screening:list --open` (`screening.md`). The
account is looked at again by itself, within an hour of the decision.

## 3. The check of the contracts

At its start the API reads the code of the seven contracts an account is built from, and offers the
accounts only once all seven are the ones this build knows. The API runs in every case.

While they are not verified, the founder reads "Your account cannot be prepared just now. Try again in
a few minutes." (503 `guardian_accounts_closed`) where they keep a kit, plan an account or create a
company, and no account is created or read. Signing in and up goes on.

| Line | Level | Fields | What it means, and what to do |
| ---- | ----- | ------ | ----------------------------- |
| `guardian_account_gate_off` | CRITICAL for `mismatch` and `unexpected`, and for `unreadable` from the fifth in a row; warn before | `code`, `consecutive` | A check did not verify. The boot line just before it, `[boot] guardian account contracts NOT verified: …`, names the contract and both hashes. `unreadable`: the node did not answer; the check runs again each minute. Look at the box's node (its RPC URL). `mismatch`: a contract does not hold the code this build knows; tried again every ten minutes. Do not change a pinned hash to make it pass. Check the network and the node first: a node of another chain says the same. If the code really is another one, turn the accounts off. `unexpected`: a fault of ours; every ten minutes too. An engineer reads the boot line. |
| `guardian_account_gate_on` | info | `afterFailures` | Verified: the accounts are offered. It comes back by itself, with no restart. |

## 4. The lines that page

| Line | Fields | What it means, and what the founder sees | What to look at, and what to do |
| ---- | ------ | ---------------------------------------- | ------------------------------- |
| `guardian_account_not_as_planned` | `guardianAccountId`, `code`, `differences` | There is code at the account's address, and it is not the account that was planned: `code` says how (`owners`, `kits`, `modules`, `other_code`, …, joined by a dot). It is never counted as created. The founder reads `planned` or `creating`. Read again every hour, once a day for an abandoned company. | Read the address on another node. If that one says something else, our node was behind or wrong: the next reading mends it. If it says the same, it can still be the right account, changed by its owner before we read it for the first time (the API or the setting was off meanwhile), but never with `other_code`. Tell the founder not to use it before that is known, and hand it to an engineer. Never change the row to fit the chain. |
| `guardian_account_creation_not_sent` | `guardianAccountId` | The creation was signed ten minutes ago or more, and the node refused it again just now. The founder has paid and reads `creating`. Tried at each pass, every minute. | The platform's wallet may be empty, or the node may refuse everything: read its balance, and the `guardian_account_send_failed` lines. Fund the wallet, or mend the node. The next pass sends the same transaction, and nothing else is needed. |
| `guardian_account_creation_stuck` | `guardianAccountId`, `hours` | The creation left, and an hour or more after its signature it has neither landed nor become impossible. The founder has paid and reads `creating`. | Section 5. It is urgent: every later transaction of the platform's wallet waits behind it. |
| `guardian_account_creates_capped` | `kind`; `guardianAccountId` or `waitingAccountId` | No creation was signed, since a cap of 24 hours is reached; looked at again in an hour. `account`: three were signed for this one account and none gave it. `all`: `GUARDIAN_ACCOUNT_MAX_CREATES_PER_DAY` is reached, and every account waits. The founders read `planned`. | `account`: read what was sent for it (section 2) and what became of each hash. The same cause will stop the next one, so find it before the cap ends. `all`: if as many founders really paid, raise the setting and restart. If not, find out where the companies come from before you raise it. |
| `guardian_account_not_created` | `code`; `guardianAccountId` or `waitingAccountId` | The creation was prepared and is not signed. Nothing was spent. The founder has paid and reads `planned`. Tried again every hour. | `other_address`: what this build would create for the row is not at the address that was planned. The build and the row disagree: go back to the build before, and hand it to an engineer. `reverted`: the chain refuses this creation in a simulation: an engineer looks. `out_of_gas`, `gas_too_high`, `fee_too_high`: the same for every account, not this one's fault. `fee_too_high` ends when the network's fee comes down; the other two do not end by themselves, and an engineer looks. |
| `recovery_kit_full` | `kitId` | All hundred addresses of one founder's kit protect an account, so no other can be planned. The founder gets an error 500 where they create a company or plan an account. | See how many companies that founder has, and why. A kit cannot be replaced while one of its accounts is on chain, so an engineer decides what comes next. |
| `founder_account_not_clean` | `reasons`, `madeOrganizationId` | Turnkey made an account for a new founder, and something else than their Face ID opens it (`reasons`: `login_feature_on`, `policy_present`, `extra_user`, …). They were not signed in: they read that we could not check their sign-in (503). Turnkey is likely to do the same at each sign-up. | Read the founders' organization and the account that was made with `scripts/founder-org-check.mts <madeOrganizationId>`, and turn off at Turnkey what was turned on. That account cannot be used: the founder makes a new Face ID, with a new invitation (`access:invite`) where one is asked for. |
| `founder_sign_in_provider_changed` | `reasons`; `subOrganizationId` or `claimedOrganizationId` | A sign-in was refused: Turnkey does not confirm that the founder's Face ID, and nothing else, opens the account. They read "We could not confirm that only your Face ID opens your account, so we did not sign you in", with our support address (403). | `claimedOrganizationId` means the page sent an id that is not one of ours: often somebody trying, and nothing to do for one. `subOrganizationId` is one of ours: read it with `scripts/founder-org-check.mts <id>`. `user_has_email`, `user_has_phone`, `oauth_provider`, `lasting_api_key`, `extra_user`, `policy_present`, `quorum_changed`, `login_feature_on`: another way in was added. Treat the account as taken until the founder says they did it, by a way of reaching them that you had before. `account_closed`: they sign in with an account we closed. `no_sign_up`, `another_wallet`, `wallet_known_outside`: a sign-up that broke off, and that this sign-in cannot finish. No command of ours lets anybody past this check. |
| `founder_sign_in_blocked` | `subOrganizationId` | The account at Turnkey exists, and a rule of our own tables refuses to write whose it is. It will at each try, until somebody acts: the founder reads "We could not check your sign-in just now. Try again in a minute." | Tell them we are on it, and hand it to an engineer, who compares the organization with our rows. Do not have them make another Face ID: the first one still holds their wallets. |
| `founder_origins_not_ours` | `state` | Once at a start: the founders' organization at Turnkey does not list exactly our origins for its passkeys (`not_set`: none, `other`: another list). Nobody is refused for it. | At Turnkey, set the organization's origins to the very list of `FOUNDER_PASSKEY_ORIGINS`. The next start reads it again. |
| `founder_door_failed` | `door`, `errorName`, `code` | A door of the kit, of the accounts or of a new company failed for a reason nobody foresaw, and the founder got an error 500. It pages only when `code` begins with `SQLITE_CONSTRAINT`: a rule of the tables refused what our code wrote, and will again. One post an hour for each code, however many founders try. | Nothing was written. Note `door` and `code` and hand it to an engineer. Do not drop the rule. Without `severity` it is another fault (the node did not answer, a full disk, a locked database, or a kit that is full): read the lines around it. |

**The lines that do not page**, for reading the journal around them:

| Line | Level | What it means |
| ---- | ----- | ------------- |
| `guardian_account_creation_sent`, `guardian_account_created` | info | The creation left for the first time; the account was read on chain as planned. `guardian_account_created` with no `txHash`: somebody else sent it, which is allowed and gives the same account. |
| `guardian_account_send_failed` | warn | The node did not take a creation. Tried again a minute later when it never left, ten minutes later when it had. |
| `legal_body_sweep_row_failed` with `"leg":"guardian_accounts"` | warn | One account could not be looked at, most often because the node did not answer. Again in a minute. |
| `founder_check_unavailable` | warn | Turnkey did not answer, or not in a form we accept: section 6. |
| `founder_sign_in_unfinished` | warn | Turnkey has the account and our rows are not written yet. The founder's next sign-in finishes it. |
| `founder_passkey_refused` | warn | Turnkey refused a new passkey, and nothing was made. The founder starts again. |
| `founder_invite_released` | info | An invitation held by a sign-up that was not finished is free again. |
| `founder_login_unknown_features` | warn | Turnkey names a setting this build does not know. Nothing is refused for it. An engineer reads what it is, since a new way to sign in would have to be refused. |
| `founder_origins_unread` | warn | The look at the origins, at the start, had no answer. |
| `founder_write_gave_up` | warn | The same founder wrote from several pages at once, five times in a row. They read that the account cannot be prepared just now, and try again. |
| `recovery_kit_not_accepted` | warn | A kit was refused because `taken` of its addresses have another use here. The founder makes a new one. |
| `new_account_limited` | none | The limit on new accounts refused a new wallet or a new Face ID (`website-caller-address.md`). |

## 5. A creation that is stuck

`guardian_account_creation_stuck` says that a creation left and did not land. The server sends the same
bytes again every ten minutes. **Nothing here raises a fee**, and nothing signs another creation while
the first one can still land. It gives the creation up by itself only when the chain has passed its
nonce and holds no account; it then signs a new one, within the caps.

The platform's address is the `executor` of the boot line `NoviController mode`. This lists every
creation that is on its way, the oldest first:

```bash
sqlite3 -readonly -header -cmd ".timeout 5000" "$DATA_DIR/legalbody.db" \
  "SELECT guardian_account_id, tx_hash, nonce, datetime(signed_at / 1000, 'unixepoch') AS signed_utc,
          datetime(last_broadcast_at / 1000, 'unixepoch') AS last_sent_utc
     FROM guardian_account_sends WHERE dead_at IS NULL
      AND guardian_account_id IN (SELECT guardian_account_id FROM guardian_accounts WHERE state = 'planned')
    ORDER BY nonce;"
cast nonce <platform address> --rpc-url "$ARC_TESTNET_RPC_URL"                   # the next nonce to land
cast nonce <platform address> --block pending --rpc-url "$ARC_TESTNET_RPC_URL"
cast tx <tx_hash> --rpc-url "$ARC_TESTNET_RPC_URL"                               # does the node know it?
cast base-fee --rpc-url "$ARC_TESTNET_RPC_URL"
```

- **The next nonce to land is higher than the creation's.** The creation landed, or another transaction
  took its place. The server finds which within ten minutes, and signs a new one if there is no account.
- **It is lower.** An earlier transaction of the platform's wallet is missing, and the creation waits
  for it. Find that one: another feature sent it, and has lines of its own. The creation lands once the
  gap is filled.
- **It is the creation's, and the node does not know the hash.** The node that took it dropped it or
  never passed it on. It is sent again within ten minutes. If it is lost each time, set another node
  and restart.
- **It is the creation's, and the base fee is above the `maxFeePerGas` of the transaction.** It
  lands when the base fee comes down. If that takes too long, whoever holds the platform's wallet sends
  another transaction from it with **the very same nonce** and a higher fee, for example a transfer of
  zero to itself. It takes the place of the creation. Within ten minutes of it landing the server finds
  the creation given up, and signs a new one at today's fee.

## 6. Turnkey does not answer

Only where the Face ID settings are set. We wait ten seconds at most, then answer 503
`sign_in_check_unavailable`, "We could not check your sign-in just now. Try again in a minute.", with one
`founder_check_unavailable` line. "We could not tell" is never a yes. While it lasts:

| Who signs in | What happens |
| ------------ | ------------ |
| a founder who signed up with Face ID | 503, at each sign-in: we ask Turnkey each time whether their Face ID is still the only way in |
| a wallet no account of ours has ever held | 503 too, whoever the person is: it may be the first wallet of a Face ID sign-up that broke off, and only Turnkey can say |
| a wallet of the founder's own that has an account here | signs in: Turnkey is not asked, unless the page says that they came with Face ID |
| anybody who is signed in already | goes on until their session ends |

Nobody signs up with Face ID either. Nothing is lost, and nothing has to be repaired afterwards: a
sign-up that broke off is finished by the founder's next sign-in.

Wait for Turnkey. Do not remove the `TURNKEY_FOUNDER_*` settings to let people in: Face ID founders are
refused all the same, the first wallet of a sign-up that broke off would be taken for a plain one, and on
mainnet the API does not start without them while the accounts are on.

## 7. Repairs by hand

The tables hold facts that cannot be taken back, since an account on chain is for good. So most of a row
is written once, and a trigger refuses any edit of it (`a column is written once`). A repair by hand is
rare. Try it on a copy of the database first, and have a second person read it.

**Never, for whatever reason:**

- give a wallet or an address of a kit to another company while the account it was planned for may exist
  on chain. Two companies would then have one owner wallet that was meant for one, or one kit address, and
  whoever looks at the chain could tie them together;
- write `dead_at` on a creation by hand: the server alone says that one can no longer land, from the
  chain;
- drop a trigger to make an edit pass, except as said below.

**`code_seen_at` cannot be cleared by a plain edit.** It is written the first time code is read at an
account's address, as planned or not, and the trigger `trg_guardian_accounts_written_once` refuses any
change of it. From then on the account's wallet and its address of the kit go to no other company, though
the company is abandoned, and the founder's kit can no longer be replaced. That is right: one reading that
showed code is a reason to believe that the account exists. It is wrong only when a node answered for
another chain or from a damaged state.

**`out_of_use_at` gives back the wallet, never the kit.** For a company that is abandoned, whose account
was once read to hold code by such a mistake, setting it by hand lets another company of the founder have
the wallet, and this one address of their kit. It does not make the kit itself replaceable: the kit door
reads every row of the kit, those out of use too. Do it only when all of this is true:

1. the company is `abandoned`, the account is `planned`, and no creation is on its way (section 2);
2. two nodes, one of them not ours, show no code at the account's address (`cast code <address>`), now and
   at the block of the mistake if a node still has it;
3. every hash that was ever sent for the account has no receipt, or one that failed.

```bash
sqlite3 -cmd ".timeout 5000" "$DATA_DIR/legalbody.db" \
  "UPDATE guardian_accounts SET out_of_use_at = CAST(strftime('%s','now') AS INTEGER) * 1000
    WHERE guardian_account_id = '$ID' AND state = 'planned' AND out_of_use_at IS NULL
      AND company_id IN (SELECT company_id FROM companies WHERE status = 'abandoned');
   SELECT changes();"
# 1
```

`what was sent for it can still land` means that a creation is on its way: stop there, and let the server
end it. It cannot be undone: a row that is out of use stays so.

Making the kit replaceable again means clearing `code_seen_at` itself: the trigger is dropped, the one
column of the one row set to null, and the trigger created again with its own text (`src/persistence/db.ts`),
in one transaction, with the API stopped. That is for an engineer, under the same three conditions. It is
needed only when the founder lost that kit: otherwise they go on with the one they have.
