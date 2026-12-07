# Runbook: the access list (who may start something in the beta)

Where the access list is on, only the sign-in wallets an operator put on the list start anything.
Everyone else reads one sentence, "by invitation", before World ID, before the identity check, and
before anything of theirs is signed or stored.

Every command below runs on the box, from the backend directory:

```bash
npm run cli -- access:list
```

**A label is a reference of your own, never the person's name.** The list is a plain table, copied
to the backup as it is. Keep the link between a label and a person in your own notes.

Code: `back/backend/src/access/access.ts` (the gate),
`back/backend/src/persistence/accessListRepository.ts` (the rows),
`back/backend/src/cli/access.ts` (the commands).

## 1. What the list is, and the switch

One row per account, in the `access_list` table: the wallet the person signs in with, stored
checksummed, with a label, when, and who added it. A row is on the list until it is removed. A
removal is kept on the row, with when, who and why, and an address added again reuses its row.

The list is checked first wherever something starts: the declared company (its statement and its
creation), the order, the formed company, a new party of a formed company, the identity check's
start, and the World ID routes that start a verification. An agent's key acts for its owner's
account, so it meets the same gate. Everything else is not gated: reads, and the later steps of
what the account already made (section 3).

**What a person who is not on the list reads.** Every gated door answers 403
`access_by_invitation`, the same words on the website and through the agents' tools:

> This beta is by invitation, and this account's wallet is not on the list. To ask for access,
> write to support@novicorpus.com.

Sign-in is not refused: the website needs it to know whom to tell. A wallet that is not on the
list is not noted at sign-in; one ops line with no address, `sign_in_not_listed`, counts it.
`GET /world-id/me` says `access: { required, listed }` and `GET /config` says
`legalBodies.accessListRequired`.

**The switch, `ACCESS_LIST_REQUIRED`.** Unset, the list is on with `ARC_NETWORK=mainnet` and off
elsewhere. Set it to `true` or `false`; a value that is not one of those stops the server at
start. After each start, the boot line `access_list_configured` says `required: true` or `false`.
Where the list is off, it is never read: no door changes what it does.

**Turned off on a production server, the formed company path is hidden** (`formed_door_not_offered`,
`formed-companies.md` section 1): opening it to everyone is its own change, never this switch.

## 2. The three commands

Each opens the database through the box's configuration, prints one JSON object, and refuses with
a line starting `refusing:`. None migrates: on a database the API of this build has not started
on, each says "the access list table is not here yet". On a server whose switch is off, the
commands still write, so the list can be ready before the switch is turned on, and they print
`required: false`. Every time printed is a date in UTC.

`access:add` and `access:remove` take `--operator <name>` (2 to 40 of `a-z 0-9 . _ -`) and record
the OS user beside it. Without `--yes` they print what they would write, refuse what the write
would refuse, and write nothing. With it: the row, and one `access_list_changed` ops line (`act`,
the first ten characters of the address, the operator and the OS user; never the label or the
reason). Each command is its own process, so that line lands on your terminal, not in the
server's journal: the row is the record that lasts.

**The address**: paste it as the person sent it, in lower case or checksummed. An address whose
capital letters do not match its checksum is refused: a character is probably wrong. Ask for it
again; do not type it in lower case to make the refusal go away.

**`access:add <address>`**: puts the wallet on the list. `--label` is required: 2 to 40 of
`a-z 0-9 . _ -`, such as `pilot-a` or `beta-07`. It refuses an address already on the list,
naming when and by whom it was added. An address removed earlier is added again on its row: it
prints `previous`, the earlier dates it was added and removed.

```bash
npm run cli -- access:add 0xacce550000000000000000000000000000a0001a --label pilot-a --operator martin --yes
```

**`access:remove <address>`**: takes the wallet off the list (section 3). `--reason` is required:
at most 300 characters, kept, so no personal data. Write what happened ("pilot ended"), never a
name or an email. It refuses an address that is not on the list: one never added, or one already
removed, with when and by whom.

```bash
npm run cli -- access:remove 0xacce550000000000000000000000000000a0001a --reason "pilot ended" --operator martin --yes
```

**`access:list`**: `required` (this server's switch) and `listed`, the wallets on the list, the
oldest first, each with its label, when and who added it. `--all` adds `removed`, with when, who
and why. It writes nothing.

```bash
npm run cli -- access:list --all
```

## 3. What a removal does, and what it does not

**It stops what is new.** From the removal on, the account starts no company, no order, no party,
no identity check and no World ID verification: each answers `access_by_invitation`. A session
already open is refused at its next new request.

**It changes nothing the account already made.** Its companies, orders, legal bodies, grants and
pot stay as they are, and are read and finished as before: the adoption and the link of an order,
the payment of a company already created. The Guardian can still narrow or revoke a grant, stop
the allowance and take the pot off the record. A removal never closes a way out.

**To stop what exists, use the commands that stop it**, each with its own runbook:
`legal-body:revoke <legalBodyId>` for an order or a legal body (`legal-body-check.md`),
`formation:abandon <entityKey>` for a company being formed (`doola-deploy.md`), and the screening
decisions (`screening.md`). `access:remove` prints this reminder in its `note`.

## 4. When a person writes in

1. Ask for the wallet address they sign in with on the website, the one their wallet shows when
   they are signed in. Not another of their wallets, and not their name for the list.
2. Look it up: `access:list --all`. It is listed, removed (with when and by whom), or absent.
3. Add it, or not, with `access:add`. It counts from the write: no restart, they reload the page.
4. **A World ID verification belongs to one wallet.** A person who already verified on this server
   with one wallet is refused at World ID with any other: the person is already the Guardian of
   that first account. Ask which wallet they verified with, and list that one.

Answer in the words of the sentence above, and never say who else is on the list.
