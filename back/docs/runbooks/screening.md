# Runbook: the checks of names and wallets (the hold queue, the operator's screening commands)

Every company name and every wallet that the product acts on is checked with a provider before
the act, and again on a schedule. The Guardian's name is checked at the identity check
(`guardian-identity.md`). The automatic check's verdict is recorded here too, as a row that holds
nobody; a check recorded by hand (`identity:record`) keeps its result on the identity record. Each
answer is one row in the `screenings` table: a verdict (`clear` or `hit`) or an operator's
decision on a hit (`cleared` or `confirmed`). Rows are never changed or deleted.

For a company name's hit, the name that was checked is kept beside the rows, sealed under the
box's PII key (`FORMATION_PII_KEY`), in `screening_names`. It is erased when the hit is cleared,
and after 30 days if nobody decided it. A confirmed hit keeps it. A later check of the same name
erases nothing. `screening:show` is the only reader.

**What erased means.** The sealed copy is deleted from its table, no command can read it, and its
bytes are overwritten with zeros in the database file when the write-ahead log is next written
into it (a checkpoint). Until then, and in copies made before the erasure, the sealed bytes can
remain for a time: the database file, until that checkpoint; the database's write-ahead log, until
it is written over; an older copy that SQLite may have left in the unused space of a page when it
moved rows, until that space is written over; and the replica's history, for up to three days
after the bytes have left the database file. Those bytes are sealed: they open only with the PII
key they were sealed under. The same holds for the names an identity record erases**How long the replica keeps them: up to three days.** The box's replica runs on Litestream's
defaults: a full snapshot every 24 hours, and a snapshot deleted from the bucket, by Litestream
itself, once it is more than 24 hours old and a newer one exists. Litestream looks once a day,
right after the new snapshot, and the changes written between two snapshots go only when the later
of the two goes. So a copy made before an erasure is usually gone by the second daily snapshot
after it, one to two days later; when that day's look finds a snapshot a few seconds short of 24
hours old, the copy waits one more day: three days at most. The count starts when the bytes have
left the database file: a snapshot copies the file's pages as they stand, so a copy left in a
page's unused space is in every new snapshot until that space is written over. Read on the testnet
box on 7 December 2026 (Litestream 0.5.16, no retention or snapshot line in its settings) and in
that version's source. This holds while Litestream runs, the database is written every day (a day
with no write takes no snapshot) and the deletes succeed; the bucket's own settings (a rule that
keeps or locks deleted files) were not read. A change to the replica's settings or to Litestream's
version changes this paragraph, and the same check is due on the mainnet box.e same check is due on the mainnet box.

A **hit** is a possible match: the provider found an entry close to the subject. A hit that no
operator has decided **holds the account**: the doors refuse its next act until an operator
clears or confirms it. The hits that hold are **the hold queue**.

**The queue is answered within two working days.** One named person, chosen by the company, is on
the queue each week. The customer is told "up to two working days" by the doors (section 2), so a
hit left longer breaks that promise.

Every command below runs on the box, from the backend directory:

```bash
npm run cli -- screening:list --open
```

**Never put a subject in a ticket, a chat or a commit**: not a company name, not an address, not
an entry's name. Ops lines and `screening:list` carry ids, kinds, moments, results and counts
only. `screening:show` is the only command that prints a subject, and it writes no ops line.

**Rows are kept for ever, so a reason holds no personal data.** Write what you compared ("another
country, another year of incorporation"), never a name, an address or an entry's text.

Code: `back/backend/src/screening/` (the checks, the gate, the wiring),
`back/backend/src/persistence/screeningRepository.ts` (the rows and the states they add up to),
`back/backend/src/cli/screening.ts` (the commands).

## 1. What is checked, and when

| Subject | Sent to the provider | Checked |
| ------- | -------------------- | ------- |
| The Guardian's wallet (the account's address) | The address | At the formed create, the payment, the declared statement and create, the order; and on the re-check |
| A company's names | Each full name as it would be filed | At the create and at each edit of the names (formed), at the statement and the create (declared), at the payment and the order; and on the re-check |
| The agent's own wallet (the treasury of record names it), the identity's owner | The address | At the link message and the link; the agent's wallet again at the treasury of record, and the first key at the pot; and on the re-check |
| The pot | The address | At the pot door, before the note is written; and on the re-check while the note stands |
| The Guardian's name | Name and birth date | At the identity check and at each renewal of it (a record only here, decided on the identity record). Not on the re-check |
| The account's hold (no subject) | Nothing | At the adoption message and the adoption (`POST /legal-body-orders/:id/adoption-message`, `.../adoption`): the hold only, when the grant needs the notice to the Guardian. A held account is sent no notice, and a draft not yet adopted is served no grant for signature (a draft already adopted is answered as before: its signature adopts nothing new, and the link doors read the hold) |

**The gas seed checks nothing new.** Before it sends, it reads the account's hold, once before its
chain reads and once as it records the request. A held account is refused with the answers of
section 2, nothing is recorded, and its one seed is not spent: it can ask again once every open
hit of the account is cleared.

**At a door, a verdict more than a day old is asked again.** So every new act is checked that
day, whatever the re-check period. If the provider does not answer at a door, a subject whose
clear verdict is younger than its re-check period plus six days still passes; an older one, or
one never checked, gets the 503 below.

**An account has 50 subjects asked about at the doors in 24 hours.** A subject is a name or a
wallet with no verdict of that day. Past 50, the door asks nothing, writes nothing and answers
`request_too_many` (section 2), with all the subjects of that act or none. A name or a wallet the
account already had checked that day costs nothing, so an act on them still passes. The re-check
and `screening:run` are not counted.

**The re-check** (`screening_recheck`, in the API, every hour) checks again each subject in use
whose latest verdict is older than its kind's period: names every `SCREENING_NAME_RECHECK_DAYS`,
wallets every `SCREENING_WALLET_RECHECK_DAYS`. At most 500 subjects a run, the oldest first: the
rest wait for the next hour. In use, for each account with a row in the table: the names of each
of its companies that stands behind a legal body, on this deployment, and is not abandoned; the
identity's owner, the agent's wallet as the registry names it at that run, and the pot while its
note stands, of each legal body of this deployment that is reserved, deployed or linked and not
revoked; and the Guardian's wallet while the account has one of those.

The re-check runs where the doors check (production, or a sandbox with the test switch) and the
legal-body feature is configured (`LEGAL_BODY_FACTORY_ADDRESS` and `CONTROLLER_ADDRESS`). It reads
each agent's wallet from the registry, so it runs in the API only: `scheduler:list` names it,
`scheduler:run` refuses it, and you check one subject by hand with `screening:run` (section 3).
Each run writes `job_ran` with its counts: `subjects` (in use), `screened` (verdicts written),
`hits` (new holds), `errors` (a subject that got no verdict, and every read that failed: an
agent's wallet the registry did not give, an account that could not be read), `unread` (those
failed reads alone), `stale`, `staleNames` and `staleWallets` (section 6).

**A subject on hold is never sent again** until an operator decides its hit. **Only a decision
lifts a hold.** A check that was already on its way when the hit was written can still be written
after it, clear or not: it lifts nothing, and the hit stays on the queue. **Nothing is revoked
automatically**: a hold stops new acts; what already stands on the public record stays until you
revoke it (section 5).

**A clearance carries.** A new hit whose every entry was in a hit of the same subject that an
operator cleared holds nobody: it is written with `carried` set to that clearance. A hit with an
entry nobody cleared, a hit with no entry id (`trm` gives none) and a partial hit (section 4) hold
again.

**The Guardian's name is not checked again between two identity checks.** The identity check
searches the name with the birth date, and each renewal searches again (`IDENTITY_REVERIFY_YEARS`,
`guardian-identity.md`). The re-check sends no person's name: a name alone matches too many
entries to be decided on. The Guardian's wallet is on the re-check, as every wallet in use is.

**Two hits on one subject are two rows, and each holds until you decide it.** Two requests at the
same moment can write two hits on one subject, and their entries can differ.
`screening:list --open` lists both. Look at each with `screening:show` (each keeps its own copy of
a company name) and decide each on the entries it shows, even when you have just cleared the same
entries on the other: a clearance carries to the hits written after it, never to one written
before. Hits on other subjects of the account hold on their own. After each decision, read the
`hold` it prints: while it is not `none`, `screening:list --open --tenant <tenantId>` lists what
still holds, and each needs its own decision.

## 2. What a held customer sees

Five fixed answers, the same through the website and the agent tools:

| Code | Status | When |
| ---- | ------ | ---- |
| `request_under_review` | 409 | The account has a hit nobody decided. "Up to two working days." |
| `request_not_served` | 403 | An operator confirmed a hit of the account. It ends with "write to us": the website gives `support@novicorpus.com`. |
| `country_not_served` | 403 | A formation party's address is in a country of `SCREENING_BLOCKED_COUNTRIES`. A rule, not a match: no row, no hold. |
| `request_check_pending` | 503 | A subject has no verdict young enough and the provider did not answer. "Try again in a few minutes." |
| `request_too_many` | 429 | The account had 50 subjects asked about at the doors in the last 24 hours. "Try again later": the count frees itself as the day passes. Nothing was asked. |

The gas seed's door (`POST /legal-body-orders/:id/gas-seed`) gives the first, the second and the
fourth of these answers too, and so do the two adoption doors when the order's grant needs the
notice to the Guardian: no notice is sent while the account is held.

At the link door, a 503 comes after the door spent one token of the identity's bucket: **a retry
within 20 seconds may be refused as `rate_limited`**. Tell a customer who writes in to wait a
minute before trying again.

`GET /world-id/me` shows the account's hold to the website: `review.state` is `none`,
`under_review` or `not_served`.

A held customer reads that there is nothing they need to do for now, so **you write first**:
when you need something from them (the company name they tried, when `screening:show` cannot print
it: section 4, step 2, second case), write to them the same day the hit appears. When a customer writes to `support@novicorpus.com` about one of
these answers: look the account up (`screening:list --tenant <tenantId>`), answer in the words of
the answer they got, and never name the provider, an entry or a list. A new fact they send
(another country of incorporation, a date) is a reason to look at the hit again (section 4). For
`request_too_many`, look at what the account sent (`screening:list --tenant <tenantId>`) before
you answer: an honest customer reaches it only on an unusual day, and can go on the next day.

## 3. The five commands

Each opens the database through the box's configuration, prints one JSON object, and refuses
with a line starting `refusing:`. None migrates: on a database the API of this build has not
started on, each says "the screenings table is not here yet". The writing commands
(`screening:clear`, `screening:confirm`, `screening:run`) take `--operator <name>` (2 to 40 of
`a-z 0-9 . _ -`) and record the OS user beside it: a decision on its row, a run on each verdict
row it writes, and on its `screening_run` ops line (section 6). Each command is its own process,
so its ops lines land on your terminal, not in the server's journal: the rows are the record that
lasts. A run that writes no row (the subject is on hold, or no verdict came) leaves that line
only. Without `--yes` they print what they would write, refuse what the write would refuse, and
write nothing: no row, no ops line.

**`screening:list`**: the newest 200 rows, or with `--open` every hit that holds, oldest first;
`--tenant <tenantId>` keeps one account. Each row: `screeningId`, `act` (`screened` or
`decided`), `kind` (`wallet`, `company_name`, `person`), `moment` (`door`, `recheck`, `operator`,
`identity_check`), `result`, `partial`, `at` (UTC), `decision` (a hit's latest, or null), `carried`
(the clearance that carries it, or null), `decides` (the hit a decision decides). No ops line.
`--open` lists the confirmed hits too, since they hold for good: a row whose decision is
`confirmed` waits on nobody (section 5 says what follows it). The queue is the rows whose
`decision` is null.

```bash
npm run cli -- screening:list --open
```

**`screening:show <screeningId>`**: one row with the account (`tenantId`), the `subject`, the
provider and its scope (dataset, algorithm, threshold), `matches` (each entry id and its score),
`partial`, and every decision on it. A verdict written by `screening:run` also prints `operator`
and `operatorOsUser`. The subject is the address for a wallet; for a company name,
`{ companyId, name }`, where `name` is the name the check sent, opened from its sealed copy, and
`companyId` the account's company that holds that name now, or null (the door refused the act
before anything was stored); for the Guardian's name, only "the Guardian's name of record" (the
name is printed by `identity:show <tenantId>`). A company name's row also prints `sealedName`:

- `shown`: `subject.name` is the name the check sent;
- `none`: no sealed copy (the hit is cleared, or carried; or the hourly run erased the copy
  after 30 days; or it was written before names were kept, or on a box with no PII key, or its
  name could not be sealed); `subject` is then the company's own row, or null;
- `expired`: the copy is older than 30 days and the hourly run has not erased it yet: it is not
  printed; `subject` as for `none`. Only an undecided hit's copy expires; a confirmed hit's name
  is printed whatever its age;
- `unreadable`: this box does not hold the key that sealed it (section 7); `subject` as for
  `none`.

`--name "<name>"` is for a company name's row with no readable copy: it adds `nameMatches`, `true`
when the name typed is the name the row checked, in any case and spacing, else `false`. The name
typed is never printed back. No ops line.

**A name typed with `--name` stays in the shell's history.** Start the line with a space where the
shell leaves such lines out of it (`echo $HISTCONTROL` prints `ignorespace` or `ignoreboth`), or
delete the line after you ran it: `history | tail` shows its number, `history -d <number>`
deletes it. This holds until a prompt replaces `--name`.

```bash
npm run cli -- screening:show 12
# The leading space keeps the name out of the history, where the shell ignores such lines.
 npm run cli -- screening:show 12 --name "<the name the customer tried>"
```

**`screening:clear <screeningId>`**: the hit is not the listed party. The hold it puts on the
account lifts. The account is free when the `hold` it prints is `none`: until then another hit of
the account still holds (section 1). Reason codes: `not_the_listed_party`, `list_entry_removed`,
`test_subject`.

```bash
npm run cli -- screening:clear 12 --reason-code not_the_listed_party \
  --reason "another country, incorporated 30 years earlier" --operator martin --yes
```

**`screening:confirm <screeningId>`**: the hit is the listed party, or a company a listed party
controls. The account answers `request_not_served` from then on. Reason codes: `listed_party`,
`controlled_by_listed_party`. It prints `next`: the revoke lines to run (section 5).

```bash
npm run cli -- screening:confirm 12 --reason-code listed_party \
  --reason "same entry: country, dates and owners agree" --operator martin --yes
```

**A clearance erases the name kept for the hit; a confirmation keeps it.** The dry run prints
`wouldEraseName`, a written clearance `nameErased`, a written confirmation `nameKept`. Look at the
hit with `screening:show` before you decide it.

A decision names a hit by its id, so a command run twice, or replayed from the shell history, is
refused by the row itself: `refusing: hit 12 is already cleared`. The opposite decision may follow
to correct a mistake, with its own reason: the latest decision of a hit stands. A clearance that
corrects a confirmation erases the name. A confirmation that corrects a clearance finds no name,
since the clearance erased it: it goes through section 4, step 2, second case. A carried hit, a
clear row and an identity check's row are refused (the last is decided with `identity:accept` or
`identity:refuse`, `guardian-identity.md` section 3).

**`screening:run`**: one check by hand, now, at the moment `operator`, with the deployment's
provider: `--tenant <tenantId>` and exactly one of `--wallet <address>` or `--company
<companyId>` (all the names of that company of the account). It is never skipped for age. A
subject on hold is not sent: it prints its state. It prints the counts (`screened`, `hits`,
`errors`) and `state` (`clear`, `pending`, `under_review`, `not_served`; for a company, the worst
of its names), never the address or a name. It refuses on a deployment that checks nothing. With
`--yes` it writes one `screening_run` ops line: the kind, the counts, your operator name and the
OS user. That line, and a `screening_hit` the run raises, land on your terminal, not in the
server's journal, and do not reach the alert channel.

**A wrong `--tenant` holds the wrong account.** The verdicts are written under `--tenant`, and
`--wallet` is recorded under it whatever the address: a hit on that wallet holds the account you
named. The row keeps who ran it. Copy the account from `screening:show`, never from memory.

```bash
npm run cli -- screening:run --tenant 0x<the account> --company <companyId> --operator martin --yes
```

Use it after a provider was down, to check one subject at once instead of waiting for the
re-check. It sends nothing for a subject on hold: a fact the customer sends about a hit goes
through section 4.

## 4. Looking at a possible match

1. Run `screening:show <screeningId>`. Note the kind, the subject and the entries.
2. **A company name's hit**, the usual case: `subject.name` is the name the check sent. Compare it
   with the entries (steps 3 to 5) and decide: you do not need the customer.

   **A company name's hit with `subject: null`** (`sealedName` is `none`, `expired` or
   `unreadable`, and no company of the account holds the name): then, and only then, the customer
   is the source. You cannot compare it without the name, and the customer was told there is
   nothing they need to do, so **write to them first, the same day**:
   - find a contact from the account (`tenantId`, as `screening:show` prints it). A formed
     company's party holds an email and a phone:

     ```bash
     sqlite3 "$DATA_DIR/legalbody.db" \
       "SELECT company_id, email, phone, created_at FROM formation_parties
         WHERE lower(tenant_id) = lower('<tenantId>') AND deleted_at IS NULL
         ORDER BY created_at DESC;"
     ```

     An identity-check email the product sent the account is listed by
     `npm run cli -- email:list --kind identity_link` with the account as `subjectRef`; the outbox
     keeps no address once an email is sent, so read the recipient in the email provider's log
     under its `providerMessageId`. The identity record (`identity:show <tenantId>`) gives the
     Guardian's name of record, not an address. `email:send-link` is not for this: it sends the
     identity check's own email, with its fixed text;
   - write from `support@novicorpus.com`, in the words of the answer they got: their request is
     being checked by hand, and you need the company name they tried, exactly as they typed it.
     Name no provider, entry or list;
   - no contact on record (a customer's own company has no party): raise it with the named person
     (head of this runbook) the same day, with the hit's id only;
   - check the name they give, with a leading space (section 3, `screening:show`):
     ` npm run cli -- screening:show <screeningId> --name "<the name they gave>"`;
   - `nameMatches: true`: that is the name this row checked. Compare it with the entries (steps 3
     to 5) and decide;
   - `nameMatches: false`: it is not. Ask again, and never decide on a guess. Until the name is
     known, the hit stays undecided and the account stays held.

   Do not copy the name or the contact into a ticket or a chat.
3. Open each entry id on the provider's site: for `opensanctions`,
   `https://www.opensanctions.org/entities/<id>/`. A wallet hit with no entry id (`trm`, and the
   test screener): look the address up in the provider's own tool.
4. Compare the entry with the subject:
   - **the country**: of incorporation for a company, the one the entry gives;
   - **the dates**: of incorporation, and when the entry was listed;
   - **the people named**: the owners, officers or holder the entry names, against the company's
     own record (`company:show <companyId>` for a declared company, the State's registry for a
     filed one) and the Guardian's name of record.
5. **`partial: true`** means the provider matched more than the row keeps (more than twenty
   entries, or one that could not be read). Before you clear it, search the subject on the
   provider's site and look at every result, not only the ids printed. A partial hit is never
   carried by an earlier clearance.

**Clear** when the entries are someone else: another country, other dates, other people
(`not_the_listed_party`); when the provider's page shows the entry removed (`list_entry_removed`);
or when the subject is one of our own test accounts or test names (`test_subject`). A `clear` row
of the same subject written after the hit is no reason to clear it: at a door, a re-check or a
check by hand it answers a request sent before the hit, and an identity check's row is a record
of another search. Decide on the entries.

**Confirm** when the subject is the entry: the name, the country, the dates and the people agree
(`listed_party`); or when the subject is not itself on the entry but a person or company the
entry names owns or controls it (`controlled_by_listed_party`).

**When you are not sure, do not decide.** The hold stays and the customer reads "under review".
Ask a second operator to look, within the two working days.

## 5. After a confirmation: the revoke lines

`screening:confirm` prints `next`, the lines to run for what the account already holds, ids only.
The name of a confirmed company name's hit stays readable with `screening:show <screeningId>`.
`next` holds:

- `company:revoke <companyId>` for each company not abandoned and not already revoked;
- `legal-body:revoke <legalBodyId>` for each legal body reserved, deployed, linked, broken or
  superseded and not already revoked;
- `identity:revoke <tenantId>` when the account has a passed identity check.

Each takes its own flags. Run each without `--yes` first, read what it would write, then again
with `--yes`:

```bash
npm run cli -- company:show <companyId>          # its latest check id, for --expect-latest
npm run cli -- company:revoke <companyId> --operator martin --expect-latest <checkId|none> \
  --reason "revoked after the decision on hit 12"
npm run cli -- legal-body:revoke <legalBodyId> --operator martin --reason "revoked after the decision on hit 12"
npm run cli -- identity:show <tenantId>           # its latest check id
npm run cli -- identity:revoke <tenantId> --reason-code watchlist_confirmed \
  --reason "revoked after the decision on hit 12" --operator martin --expect-latest <checkId>
```

An empty `next` means the account holds nothing yet: the hold alone stops it.

**Money the account paid stays where it is.** Do not refund a payment of a confirmed account, and
do not abandon its filing, on your own: raise it with the named person (head of this runbook),
with the hit's id only.

A confirmation made by mistake is corrected with `screening:clear` on the same hit. That lifts the
hold, unless another hit of the account is still open (below); it does not undo a revocation
already run (`company:reinstate` for a company; a legal body needs a new order; the Guardian
checks their identity again).

**Other open hits of a confirmed account stay on the queue.** The account answers
`request_not_served` from the confirmation on, and `screening:list --open --tenant <tenantId>`
still lists its hits whose `decision` is null. Decide each on what it shows (section 4), confirmed
or cleared: an open hit keeps the name it checked until then.

## 6. The ops lines

The API writes these lines to the server's journal, and its CRITICAL ones to the alert channel.
The operator's commands are their own processes: the lines they write (`screening_decided`,
`screening_run`, and the `screening_hit` or `screening_name_not_kept` of a run) land on the
operator's terminal only.

| Line | Level | Fields | What it means, and what to do |
| ---- | ----- | ------ | ----------------------------- |
| `screening_hit` | CRITICAL | `screeningId`, `kind`, `moment` | A new possible match holds an account. Run `screening:show <screeningId>` and decide it (sections 3 and 4) within two working days. |
| `screening_door_count_reached` | CRITICAL | `moment`, `count` | An account was refused at a door because its new subjects would pass the day's count. `count` is what it had used when it was refused: 50, or less when one act brought several new subjects. At most one line an hour, whatever the number of accounts refused in that hour, and the line names no account: find it as the paragraph below the table says. A client in a loop: write to the customer. Somebody trying names to spend the checks: the account's identity record is the lever (`identity:revoke`, `guardian-identity.md`). |
| `name_screen_error` | CRITICAL on `status` 401, 402 or 403; warn otherwise | `status` | The names' provider gave no verdict, for a company name (the identity check's own search writes `person_screen_error`, `guardian-identity.md`). 401 or 403: the key is refused; 402: the credits are spent. Nothing is checked while it lasts: a name never checked gets 503 at its door, one cleared within its period plus six days still passes. Renew the key or the credits, then `screening:run` the subjects a customer is waiting on. Another status (a timeout, a 5xx): the door answered as above and the customer retries; many in a row mean the provider is down. |
| `wallet_screen_error` | as above | `status` | The same for the wallet provider. |
| `screening_stale` | CRITICAL | `count`, `nameCount`, `walletCount`, `unreadCount`, `unreadWallets`, `unreadAccounts` | Written after an hourly run with a subject stale or a read that failed (a run the API's stop ended writes none). `count`: the subjects in use, not on hold, with no verdict or one older than their period plus a day; `nameCount` of them company names, `walletCount` wallets. Above zero, the re-check is not getting verdicts, and the line comes back every hour while it lasts: look for the error lines above, fix the key or wait for the provider; the next hourly runs catch up, 500 subjects a run, the oldest first. `unreadCount`: the reads that failed in that run, the sum of two counts. What sits behind them was not checked at all, the line does not say which account, and the run writes no other line about them. `unreadWallets`: an agent's wallet the registry did not give; check the box's chain settings (its RPC URL) and that its node answers. `unreadAccounts`: an account whose rows could not be read at all; check that the database answers (`screening:list` reads it) and that its disk is not full (`df -h "$DATA_DIR"`). The `job_ran` line of `screening_recheck` repeats the sum as `unread`. |
| `screening_not_wired` | CRITICAL | none | A production door found no checks wired, and answered 503: it answers 503 to everyone until this is fixed. Read the boot line `screening_configured` (below) and the box's settings, fix them, restart. |
| `screening_decided` | info | `screeningId`, `decision`, `reasonCode`, `operator` | An operator's decision was written. The record; nothing to do. |
| `screening_run` | info | `kind`, `screened`, `hits`, `errors`, `operator`, `operatorOsUser`; or `kind`, `failed: true`, `operator`, `operatorOsUser` | An operator ran `screening:run --yes`: who checked by hand, and what came of it. Written by the command on the operator's terminal, not in the server's journal. Nothing to do. `failed: true`: a write failed during the run and some verdicts may be written: the command's error, printed after the line, says why; fix it and run it again. |
| `identity_screen_not_recorded` | warn | `sessionId` | An identity check completed, but the row recording its screen was not written (the database refused the write). The check stands, and the identity record holds the screen's result. Nothing to do; several in a row mean the database is in trouble. |
| `screening_name_not_kept` | warn | `screeningId`, `kind`, `moment` | A company name's hit was written and holds, but its name could not be sealed. `screening:show` prints `sealedName: "none"`: follow section 4, step 2, second case. Several in a row: check the PII key's settings (section 7). |
| `screening_names_expired` | info | `count` | The hourly run erased that many sealed names. Each was either the copy of a hit nobody decided in 30 days, or a cleared hit's copy, of any age, that its clearance did not erase. For the first kind: run `screening:list --open` and decide what is there. |
| `screening_names_not_expired` | warn | (none) | The hourly run could not erase the sealed names older than 30 days; it tries again at the next run, and `screening:show` never prints an undecided hit's copy that old. Several in a row: check that the database answers (`screening:list` reads it) and that its disk is not full (`df -h "$DATA_DIR"`). |
| `formation_waits_review` | warn | `companyId` | A paid formed company's filing waits because its account has an open hold. Nothing was sent to the formation provider. Decide the account's open hits (`screening:list --open`): once every one is cleared, the filing goes on by itself. After a confirmation it keeps waiting (section 5 says what to do with the payment). |

**The account behind `screening_door_count_reached`.** Count each account's door verdicts of the
last 24 hours, on the box (a testnet box writes `'sandbox'`: put it in place of `'production'`):

```bash
sqlite3 -readonly -cmd ".timeout 5000" "$DATA_DIR/legalbody.db" \
  "SELECT tenant_id, COUNT(*) AS asked FROM screenings
    WHERE act = 'screened' AND moment = 'door' AND environment = 'production'
      AND at > (strftime('%s','now') - 86400) * 1000
    GROUP BY tenant_id ORDER BY asked DESC LIMIT 5;"
```

The accounts at or near 50 are the ones refused. `screening:list --tenant <tenantId>` then shows
what each sent.

The boot line `screening_configured` says what the box checks: `enforce`, `names` and `wallets`
(the providers, or null), `nameRecheckDays`, `walletRecheckDays`, `graceDays` (6), and
`keepsNames`: `true` when the box checks and holds a PII key. On production `enforce` and
`keepsNames` are `true`.

## 7. The settings

| Setting | Default | What it is |
| ------- | ------- | ---------- |
| `SCREENING_WALLET_PROVIDER` | none | `opensanctions`: who checks the wallets. Required on production. `trm` is not available in this build: a box with it refuses to start, saying "the trm wallet provider is not available in this build: set SCREENING_WALLET_PROVIDER=opensanctions". |
| `TRM_API_KEY` | none | A secret: the `trm` wallet provider's key, for when `trm` is available. |
| `SCREENING_NAME_RECHECK_DAYS` | 30 | Days between two checks of a company's name (1 to 90). |
| `SCREENING_WALLET_RECHECK_DAYS` | the names' period with `opensanctions`; 1 without a provider | Days between two checks of a wallet (1 to 90). |
| `SCREENING_ON_SANDBOX` | `false` | `true` turns the test screeners on, on a sandbox box only (section 8). Refused on production. |

The names go to the provider of the identity check: `OPENSANCTIONS_API_KEY`, required on
production, with `OPENSANCTIONS_DATASET` and `OPENSANCTIONS_THRESHOLD` (`guardian-identity.md`).
`SCREENING_BLOCKED_COUNTRIES` (default `CUB,IRN,PRK`) is the country rule of the formation party
doors on production (section 2), and the document countries the identity check never passes
without review.

**The key of the sealed names.** The names of section 3 are sealed under `FORMATION_PII_KEY`,
which a production box always holds. After a rotation, keep `FORMATION_PII_KEY_PREVIOUS` set until
every company name's hit written before the rotation is cleared, or 30 days old and undecided:
without it those names read `unreadable`. The name of a confirmed hit is kept with no end date:
while one is sealed under the previous key, keep `FORMATION_PII_KEY_PREVIOUS` set and do not
rotate a second time (`doola-deploy.md`, the rotation's step 4). A sandbox box with no PII key
keeps no name.

Production is `ARC_NETWORK=mainnet`, or `DOOLA_ENVIRONMENT=production` on any network with
`DOOLA_API_KEY` and `DOOLA_WEBHOOK_SECRET` both set (without those two the doola pin does not
count). A production box refuses to start without `OPENSANCTIONS_API_KEY` and
`SCREENING_WALLET_PROVIDER`, or with `SCREENING_ON_SANDBOX=true`; any box refuses `trm`. A sandbox
box needs none of them: without the test switch it checks nobody, and its doors and
`review.state` read as before. So a testnet box with `DOOLA_ENVIRONMENT=production` and the doola
key and secret needs the production settings: check those settings before you deploy this build
there.

## 8. The test switch, for a local run

On a sandbox box, `SCREENING_ON_SANDBOX=true` turns on the test screeners. They call nobody:

- a company name containing `REVIEWTEST` is a hit (one invented entry, `sandbox-entry`): the
  account is held, `request_under_review`;
- a company name containing `PENDINGTEST` gets no verdict: `request_check_pending`;
- an address ending in `0000dead` is a hit with no entry id: the account is held.

`screening:clear <screeningId> --reason-code test_subject` lifts the hold, as on production.

A local box usually has no PII key: the hit holds all the same, and `screening:show` prints
`sealedName: "none"`.

Decide the open hits before you turn the test switch off: the 30-day erasure of the sealed names
runs only on a box whose checks are on.
