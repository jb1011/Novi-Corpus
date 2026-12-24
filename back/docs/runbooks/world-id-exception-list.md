# Runbook: the World ID exception list (accounts admitted without World ID)

Some people cannot get a World ID where they live. An operator can put such a person's sign-in
wallet on this list: while it is on it, the account goes through the legal body flow as if it had
passed the World ID check. Nobody can ask for, buy or find an exception on the website, and no code
or secret travels: the list is kept from the box, one wallet at a time.

**What an add vouches for.** Before it writes, `world-exception:add` prints this sentence back,
and an operator adds an address only when it is true:

> Adding this address says: Novi Corpus knows the person behind this wallet, that person is one
> person, and no other account on this list or with a World ID is theirs.

The per-person limits (companies and legal bodies per person) count one listed wallet as one
person, so this sentence is what keeps them true.

Every command below runs on the box, from the backend directory:

```bash
npm run cli -- world-exception:list
```

**A label is a reference of your own, never the person's name.** The list is a plain table, copied
to the backup as it is. Keep the link between a label and a person in your own notes. A reason is
kept too: write what happened, never a name or an email.

Code: `back/backend/src/persistence/worldIdExceptionRepository.ts` (the list and its history),
`back/backend/src/persistence/worldStore.ts` (the store that follows it),
`back/backend/src/cli/worldException.ts` (the commands).

## 1. What the list is

One row per account, in the `world_id_exceptions` table: the wallet the person signs in with,
stored checksummed, with a label, a reason, the environment of the deployment, when, and who added
it. A row is on the list until it is removed. A removal is kept on the row, with when, who and why,
and an address added again reuses its row. Every add and every removal is also a line of its own in
`world_id_exception_changes`, which only grows.

An add also writes the account's human record, the row every door reads to know that a real person
stands behind the account. Its kind is `novi_exception`, never a World ID kind, and its reference is
random: it never holds the address. The store serves that record only while the list entry is
active, so every reader of the human record follows the list: the legal body doors, the answer to
where the Guardian lives, the identity check and the per-person limits. A waiver code is still
refused where it was refused before.

**An entry made on one deployment never counts on another.** The entry and its record carry the
environment of the deployment they were made on, and one made on a test deployment is refused on
mainnet like a World ID verification made in a test environment. To admit an account on mainnet,
add it on the mainnet server itself.

**The commands of this build need the API of this build to have started once on the database.**
None migrates: before that, each says "the World ID exception table is not here yet: start the API
of this build once, then run this again", and writes nothing. Until then every operator command
that reads the human record fails too, with "no such table", not only these three:
`identity:record`, `identity:show`, the residence commands, and on production `identity:accept`
and `identity:correct-name`.

After each start, a production deployment with accounts on the list prints one boot line,
`⚠ 2 accounts are admitted without World ID on this production deployment (world-exception:list)`.

## 2. The three commands

Each opens the database through the box's configuration, prints one JSON object, and refuses with
a line starting `refusing:`. Every time printed is a date in UTC. No output prints an entry's
reference.

`world-exception:add` and `world-exception:remove` take `--operator <name>` (2 to 40 of
`a-z 0-9 . _ -`) and `--reason <text>` (at most 300 characters), and record the OS user beside the
operator. Without `--yes` they print what they would write, refuse what the write would refuse, and
write nothing. With it: the change, and one `world_id_exception_changed` ops line (`act`, the first
ten characters of the address, the operator and the OS user; never the label, the reason or the
reference). Each command is its own process, so that line lands on your terminal, not in the
server's journal: the rows are the record that lasts.

**The address**: paste it as the person sent it, all in lower case, all in capitals, or
checksummed, as for the access list (`access-list.md` section 2). A mixed-case address whose
capitals do not match its checksum is refused: ask for it again.

**`world-exception:add <address>`**: admits the wallet. `--label` is required: 2 to 40 of
`a-z 0-9 . _ -`, such as `entry-a`. The dry run prints `wouldAdd` (with the environment the entry
will carry), `everSignedIn` and, when it did, `firstSeenAt`, the wallet's first sign-in on this
server (a wallet that never signed in is often a wrong paste), `onAccessList`, and `vouch`, the
sentence above. It refuses:

- an address already on the list, naming when and by whom it was added;
- an account with a World ID verification on record: there is nothing to except;
- on a server where World ID is not configured: there is no check to except an account from;
- on a production deployment, an address not on the access list (section 4).

An address removed earlier is added again on its row: it prints `previous`, the earlier dates it
was added and removed, and its human record comes back under the same reference, so the answer to
where the Guardian lives and the identity record made under it count again.

```bash
npm run cli -- world-exception:add 0xacce550000000000000000000000000000a0001a --label entry-a --reason "no World ID where the person lives" --operator op-a
npm run cli -- world-exception:add 0xacce550000000000000000000000000000a0001a --label entry-a --reason "no World ID where the person lives" --operator op-a --yes
```

**`world-exception:remove <address>`**: takes the wallet off the list (section 3). It prints
`legalBodies`, each legal body of the account with its status, and a `note` that says what the
removal does. It refuses an address that is not on the list: one never added (check that it is the
address you meant), or one already removed, with when and by whom.

**`world-exception:list`**: `accessListRequired` (this server's access list switch) and `listed`,
the wallets on the list, the oldest first, each with its label, reason, environment, when and who
added it. `--all` adds `removed`, with when, who and why. `--history` adds `history`, every add and
removal, oldest first. It writes nothing.

```bash
npm run cli -- world-exception:list --all --history
```

## 3. Removing someone: revoke first, then remove

From the account's next request the legal body doors refuse it, and that includes the Guardian's
own ways to narrow or revoke a grant. **A removed Guardian can no longer stop their own agent: its
grants stay in force until an operator revokes them.** So the order is always:

1. Run the dry run of the removal (no `--yes`): it writes nothing and prints `legalBodies`, each
   legal body of the account with its status and `revoked`, and `notRevoked`, how many of them are
   not revoked. Every legal body is listed, a draft too: an order in flight is still finished after
   a removal.

   ```bash
   npm run cli -- world-exception:remove 0xacce550000000000000000000000000000a0001a --reason "entry ended" --operator op-a
   ```

2. Revoke each legal body it lists with `revoked` false, with `legal-body:revoke <legalBodyId>`
   (`legal-body-check.md`). A revocation cannot be undone. This step is done when the dry run, run
   again, prints `notRevoked` 0.
3. Then remove, with the same line and `--yes`.

The account's legal bodies read `guardianHumanVerified` false on their next statement. Nothing on
chain changes.

**What a removal does not end.** It does not end the account's sessions, its API keys or its agent
connections, as the access list's removal does not (`access-list.md` section 3). The access list
is a separate list: a removal here does not take the address off the access list
(`access-list.md` section 3 does that).

The `note` says which of four cases the account is in:

- the account holds nothing else: the doors refuse it from its next request, as above; while
  `notRevoked` is above 0, the note also says to revoke each legal body listed with `revoked`
  false;
- the account also holds a waiver code: the note adds that a door that accepts a waiver still
  accepts it;
- the account has since verified with World ID the normal way: that verification stands, the
  removal changes nothing the account can do, and its statements read as before. A new add of such
  an account is refused;
- World ID is not configured on this server: the note says only that what else is on record for
  this account was not read.

## 4. On mainnet

- **The access list first.** On a production deployment `world-exception:add` refuses an address
  that is not on the access list: add it there first with `access:add` (`access-list.md`). On a test
  deployment the add only says whether it is (`onAccessList`).
- **The identity check stays required, and must be the automatic one.** An admitted account
  replaces World ID only: on mainnet the Guardian passes the identity check like everyone else, and
  its legal bodies read "verified human" only while that check stands. A check typed in by hand
  does not count for it: on production `identity:record` refuses the account ("this account is
  admitted without World ID: its identity check must be the automatic one, so no check is recorded
  by hand for it"), and the Guardian takes the automatic check (`guardian-identity.md`
  section 0).
- **A decision by hand turns the public flag off.** Settling an admitted Guardian's check by hand
  (`identity:accept`, `identity:correct-name`, `guardian-identity.md` section 0.5) keeps the doors
  open, but that Guardian's legal bodies then read `guardianHumanVerified` false: on production
  the flag counts an identity record only when the provider wrote it. Both commands warn about it
  in their output (`warning`), in the dry run as in the write. The flag comes back only with a
  later check the provider passes on its own.
- **Where the Guardian lives.** Where the Guardian lives outside the countries the residence step
  serves, the existing residence exception is needed too, `identity:residence-exception`
  (`guardian-identity.md` section 9).

## 5. Before starting an older build on this database

An older build does not know the list: it serves an exception record whether or not its entry is
active, and its public pages (the metadata, the transparency list, the paid attestation) read every
exception record as a verified human, removed or not. Its legal body doors do not take the
`novi_exception` kind:
there the admitted accounts are refused, and their statements read `guardianHumanVerified` false.

**Required: delete the records** before starting an older build on a database that holds exception
records. This is what protects the older build's public pages:

```bash
sqlite3 "$DATA_DIR/legalbody.db" "DELETE FROM guardian_verifications WHERE credential = 'novi_exception'"
```

The list and its history stay. Removing the entries first is not needed for the rollback: it only
changes what to do back on this build.

- **Entries removed first** (section 3): back on this build, `world-exception:add --yes` for an
  address writes its record again, under the reference its row kept.
- **Entries left on the list**: back on this build they are still listed and the boot line counts
  them, but with no record the doors refuse them. An add of an address on the list is refused, so
  for each address run `world-exception:remove --yes`, then `world-exception:add --yes`: the add
  writes its record again, under the reference its row kept. The removal's note may say to revoke:
  here the add follows at once.

While the older build runs, as while an account is off the list, its Guardian cannot narrow or
revoke a grant. A long stay on the older build is a reason to revoke first (section 3): that is an
operator's call.

## 6. What the funnel counts

The funnel export's World ID stage (`funnel:export`, `world_verified`) counts World ID
verifications only: an admitted account is not counted there.
