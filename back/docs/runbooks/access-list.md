# Runbook: the access list (who may start something in the beta)

Where the access list is on, only the sign-in wallets an operator put on the list start anything.
Everyone else reads one sentence, "by invitation", before World ID, before the identity check, and
before anything of theirs is signed or stored.

**The list changes while the server runs.** Add and remove people at any time during the beta: each
write counts from the person's next request, with no restart and no deploy.

Every command below runs on the box, from the backend directory:

```bash
npm run cli -- access:list
```

**A label is a reference of your own, never the person's name.** The list is a plain table, copied
to the backup as it is. Keep the link between a label and a person in your own notes.

Code: `back/backend/src/access/access.ts` (the gate),
`back/backend/src/api/requireListed.ts` (the gate on the routes),
`back/backend/src/persistence/accessListRepository.ts` (the rows),
`back/backend/src/cli/access.ts` (the commands).

## 1. What the list is, and the switch

One row per account, in the `access_list` table: the wallet the person signs in with, stored
checksummed, with a label, when, and who added it. A row is on the list until it is removed. A
removal is kept on the row, with when, who and why, and an address added again reuses its row.

The list is checked first wherever something starts: the declared company (its statement and its
creation), the order, the formed company, a new party of a formed company, the identity check's
start, the declaration of where the Guardian lives (`POST /guardian-residence`), and the World ID
routes that start a verification. The agents' tools meet the same gate: an agent acts for its
owner's account, so a tool that starts one of these for an owner who is not on the list is refused
with the same sentence.

The list is also checked first where a signed-in account creates an API key, a passkey or an agent
connection (`POST /api-keys`, `GET /passkey/challenge`, `POST /passkey`,
`POST /connection-package`, `POST /bootstrap-connection`). These routes take a signed-in session
only, never an agent's key.

Everything else is not gated: reads; listing and revoking API keys and passkeys; the keys and
passkeys already made, which keep working; and the later steps of what the account already made
(section 3). The World ID attestation
(`GET /world-id/attest/context`, `POST /world-id/attest/verify`) is not gated either, on purpose:
it adds to a World ID already on record, so an account with none is answered
`guardian_not_verified` and nothing is stored, and a Guardian taken off the list can still renew
its attestation.

**What a person who is not on the list reads.** Every gated door answers 403
`access_by_invitation`, the same words on the website and through the agents' tools:

> This beta is by invitation, and this account's wallet is not on the list. To ask for access,
> write to support@novicorpus.com.

Sign-in is not refused: the website needs it to know whom to tell. A wallet that is not on the
list is not noted at sign-in; one ops line with no address, `sign_in_not_listed`, counts it. So,
where the list is on, the funnel's `signed_in` stage (`funnel:export`) counts listed accounts
only, each from its first sign-in once listed; the others are the `sign_in_not_listed` lines, one
per sign-in, not per wallet. A list that cannot be read at sign-in prints
`access_list_unreadable`, with the error's name only, and the sign-in goes on: look at the
database. `GET /world-id/me` says `access: { required, listed }` and `GET /config` says
`legalBodies.accessListRequired`.

**The switch, `ACCESS_LIST_REQUIRED`.** Unset, the list is on with `ARC_NETWORK=mainnet` and off
elsewhere. Set it to `true` or `false` (`1`, `0`, `yes` and `no` are read the same way, in any
case); a value that cannot be read as true or false stops the server at start. After each start,
the boot line `access_list_configured` says `required: true` or `false`, and a production
deployment with the list off also prints a warning, `⚠ ACCESS_LIST_REQUIRED=false on a production
deployment`. Where the list is off, it is never read: no door changes what it does.

**Turned off on a production server, the formed company path is hidden** (`formed_door_not_offered`,
`formed-companies.md` section 1): opening it to everyone is its own change, never this switch.

## 2. The three commands

Each opens the database through the box's configuration, prints one JSON object that carries
`required` (the switch), and refuses with a line starting `refusing:`. None migrates: on a
database the API of this build has not started on, each says "the access list table is not here
yet". On a server whose switch is off, the commands still write, so the list can be ready before
the switch is turned on, and they print `required: false`. Every time printed is a date in UTC.

`access:add` and `access:remove` take `--operator <name>` (2 to 40 of `a-z 0-9 . _ -`) and record
the OS user beside it. Without `--yes` they print what they would write, refuse what the write
would refuse, and write nothing. With it: the row, and one `access_list_changed` ops line (`act`,
the first ten characters of the address, the operator and the OS user; never the label or the
reason). Each command is its own process, so that line lands on your terminal, not in the
server's journal: the row is the record that lasts.

**The address**: paste it as the person sent it: all in lower case, all in capitals, or
checksummed. An address all in one case carries no checksum, and is taken as it is. One that mixes
capital and lower-case letters carries a checksum, and is refused when its capitals do not match
it: a character is probably wrong. Ask for it again; do not type it in lower case to make the
refusal go away.

**`access:add <address>`**: puts the wallet on the list. `--label` is required: 2 to 40 of
`a-z 0-9 . _ -`, such as `pilot-a` or `beta-07`. It refuses an address already on the list,
naming when and by whom it was added. An address removed earlier is added again on its row: it
prints `previous`, the earlier dates it was added and removed.

```bash
npm run cli -- access:add 0xacce550000000000000000000000000000a0001a --label pilot-a --operator martin --yes
```

**`access:remove <address>`**: takes the wallet off the list (section 3). `--reason` is required:
at most 300 characters, kept, so no personal data. Write what happened ("pilot ended"), never a
name or an email. It refuses an address that is not on the list: one never added (check that it
is the address you meant), or one already removed, with when and by whom.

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
no identity check, no declaration of where the Guardian lives and no World ID verification, and
creates no new API key, passkey or agent connection: each answers `access_by_invitation`. A
session already open is refused at its next new request. The API keys and passkeys it already has
keep working, and can be listed and revoked.

**It changes nothing the account already made.** Its companies, orders, legal bodies, grants and
pot stay as they are, and are read and finished as before: the adoption and the link of an order,
the payment of a company already created. The Guardian can still narrow or revoke a grant, stop
the allowance and take the pot off the record. A removal never closes a way out.

**To stop what exists, use the commands that stop it**, each with its own runbook:

- `legal-body:revoke <legalBodyId>` stops an order or a legal body, for good
  (`legal-body-check.md`).
- `company:revoke <companyId>` records the revocation of a company of any provider: it takes no
  new order, and its legal body's signed statement reads revoked. It stops neither the payment nor
  the filing of a company Novi Corpus forms, sent or not. It takes `--expect-latest`, the
  company's latest check id as `company:show` prints it (`legal-body-check.md`, `screening.md`
  section 5).
- `formation:abandon <entityKey>` clears only a filing parked before it reached the provider, and
  refuses one that reached it (`doola-deploy.md`).
- The screening decisions (`screening.md`).

`access:remove` prints this reminder in its `note`.

## 4. When a person writes in

1. Ask for the wallet address they sign in with on the website, the one their wallet shows when
   they are signed in. Not another of their wallets, and not their name for the list.
2. Look it up exactly, with the dry run of `access:add` (no `--yes`: it writes nothing):
   `npm run cli -- access:add <address> --label lookup --operator martin`. It refuses an address
   already on the list, naming when and by whom it was added; for one removed earlier it prints
   `previous`, the dates it was added and removed; for one never added, `previous` is `null`.
   `access:list --all` shows the whole list.
3. Add it, or not, with `access:add`. It counts from the write: no restart, they reload the page.
   Answer in the words of the sentence above, and never say who else is on the list.
4. **A World ID verification belongs to one wallet.** A person who already verified on this server
   with one wallet is refused at World ID with any other: the person is already the Guardian of
   that first account. Ask which wallet they verified with, and list that one.
5. **A person taken off the list whose identity record has since expired or been revoked** is held
   by the website at the human step, and the Guardian's ways out (narrow or revoke a grant, stop
   the allowance, the pot) are past that step. The server refuses the renewal of the record for an
   account not on the list. To let them reach what they made: add them again with `access:add`,
   let them renew the record, then remove them again with `access:remove` and the same reason as
   soon as the renewal is done: while they are on the list, they can start new things too.
