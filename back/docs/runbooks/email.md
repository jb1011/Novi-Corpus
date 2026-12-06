# Runbook: email (the outbox, Resend, the operator's email commands)

Every email the product sends is a row in the outbox (`email_outbox`) first. One path sends it:
the scheduler's `email_deliver` job, inside the API, every 30 seconds, through the deployment's
sender. The mainnet box sends through **Resend** (US region). The staging instance runs the
**console sender**, which sends nothing and writes one `email_console` ops line per email. The
testnet box has no email system at all (it sets no `PUBLIC_APP_URL`) and sends nothing.

**What is live in this build:** four emails, the identity link an operator sends (section 6,
`email:send-link`), the filing email (section 10), and the Guardian's two notices about a grant:
the notice before a grant is served for the Guardian Wallet's signature, and the notice at a
narrowing or a revocation (section 5; their doors, codes and ops lines are in
docs/runbooks/legal-body-check.md, "Before a grant is signed"). The other kinds this runbook
names (the waitlist confirmation, invite codes, the marketing contacts) arrive with the pull
requests that add them.

Every command below runs on the box, from the backend directory:

```bash
npm run cli -- email:list --status failed
```

**Never put an address in a ticket, a chat or a commit.** Not a customer's, not a guardian's, not
in a screenshot of the provider's dashboard. Ops lines and `email:list` carry ids, kinds, states
and codes, never an address or a body. The outbox keeps the address only while an email waits
to be sent, and the body until it is sent: a sent row keeps its subject, kind, ids and states; a
failed row keeps its body for `email:resend` and no address, and is deleted 30 days after it
failed. Only two commands take an
address, `email:send-link` and `email:resend`, and neither prints it back.

**Type the address at the prompt, `--to-prompt`**, never on the command line: an address on the
command line stays in the shell history and shows in the process list. At a terminal the command
asks `Email address: ` on standard error; from a pipe it reads the first line. `--to <address>`
exists for scripts and is refused together with `--to-prompt`. A configuration without the email
system is refused before the prompt.

Code: `back/backend/src/email/` (the outbox, the senders, the identity-link template),
`back/backend/src/api/routes/emailWebhook.ts`, `back/backend/src/cli/email.ts`.

## 1. The settings

`PUBLIC_APP_URL` turns the email system on. Without it there is no sender, no `email_deliver` job,
no webhook route, and the `email:*` commands refuse (`email is not configured on this deployment
(PUBLIC_APP_URL)`).

| Setting                       | Where                    | What it is                                                                                     |
| ----------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------- |
| `PUBLIC_APP_URL`              | staging, mainnet         | The app's public origin: the links an email gives to the website are built on it. https with `resend`. |
| `EMAIL_FROM`                  | staging, mainnet         | `Name <address>` on a sending domain (section 2), or an address.                               |
| `EMAIL_POSTAL_ADDRESS`        | staging, mainnet         | The company's postal address, one line, at the foot of every email.                            |
| `EMAIL_REPLY_TO`              | optional                 | A plain address for replies, when not `EMAIL_FROM`. The identity-link email asks for a reply (section 6). |
| `EMAIL_PROVIDER`              | mainnet: written out     | `resend` or `console` (the default off mainnet). On mainnet it must be written out (`resend`, or `console` for the staging proof). |
| `RESEND_API_KEY`              | the box that sends       | A secret: a sending key limited to `novicorpus.com`. Required with `resend`; refused with `console`. The mainnet box, and the box of the first live send (section 9) for that send only. |
| `RESEND_WEBHOOK_SECRET`       | the box that sends       | A secret, `whsec_` then base64 (section 3). Required with `resend`; refused with `console`.    |
| `RESEND_MARKETING_SEGMENT_ID` | optional                 | The campaign's segment. Without it contact writes are skipped (section 6).                    |
| `EMAIL_CONSOLE_SHOW_BODY`     | staging only             | `true`: the console sender prints each text body (section 7). Refused with the provider sender (`resend`). |

The two secrets go into the environment file of the box that sends only (the mainnet box, and
for its one send the box of the first live send, section 9), never into a chat, a ticket, a
commit or the staging instance. The box refuses to boot on a half-configured block: `resend` without
its key, its secret, `EMAIL_FROM`, `EMAIL_POSTAL_ADDRESS` or `PUBLIC_APP_URL`; any email setting
without `PUBLIC_APP_URL`; the key or the secret with `console`; with `resend`, an http
`PUBLIC_APP_URL` or `EMAIL_CONSOLE_SHOW_BODY`, on any deployment. The console sender may run in
production mode (`ARC_NETWORK=mainnet`, the staging proof) with both. On mainnet,
`EMAIL_PROVIDER` must be written out: the email system with no `EMAIL_PROVIDER` there is refused,
so a forgotten line can never leave the box on the console sender, marking every email sent while
nothing leaves. The commands that queue an email name the sender in their output (`sender`), and
on the console sender they say that nothing leaves the box.

A deployment that charges for formation with the legal-body feature on (`FORMATION_PAYMENT_REQUIRED`
and `LEGAL_BODY_FACTORY_ADDRESS`) refuses to boot without the email system on the provider's sender
(`EMAIL_PROVIDER=resend`): its formed door may sell a company, and the guardian learns that the
State filed it only from the filing email (section 10).

## 2. The two sending domains and their records

Two domains in Resend's US region, each with its own records on Cloudflare:

| Domain                | Sends                                                              |
| --------------------- | ------------------------------------------------------------------ |
| `novicorpus.com`      | The product's own email: filings, the waitlist, invites, identity links. `EMAIL_FROM` is on it. |
| `news.novicorpus.com` | The campaign to the marketing segment, and nothing else.          |

The campaign is kept on its own domain so that its complaints never weigh on the reputation of
the filing and account mail.

For each domain, add in Cloudflare exactly the records the provider's domain page shows. They are
per domain and per region: copy them from that page, never from memory or from this file.

- **DKIM**: the TXT record under `_domainkey` that carries the provider's public key.
- **SPF**: the records on the return-path subdomain the provider names (an MX and a TXT). A name
  holds one SPF record: where one exists already, merge the provider's `include:` into it, never
  add a second.
- **DMARC**: the TXT record at `_dmarc`, which the provider does not create. A domain holds one.
  If `_dmarc.novicorpus.com` exists already (the company's own mailbox), keep it and do not add a
  second; `news.novicorpus.com` follows it (its `sp=` tag) unless it has its own. Start with
  `p=none` and a reporting address; move to `p=quarantine` once the reports show only our own
  senders passing.

Any CNAME the provider gives is set to **DNS only** (grey cloud), never proxied. MX and TXT
records are never proxied anyway.

Then wait until the provider's domain page shows every record verified, and make the first live
send (section 9).

## 3. The delivery webhook

The provider tells us what happened to each sent email through a Svix-signed webhook:

```
POST https://<api host>/webhooks/resend
```

**The backend's own origin, never the web proxy.** The proxy forwards a fixed list of headers and
the `svix-*` signature headers are not on it: every event through it would be refused (the doola
webhook's lesson, docs/runbooks/doola-webhooks.md).

In the provider's dashboard, create the endpoint and subscribe it to the six delivery events, and
only those:

| Event                    | Recorded on the row as |
| ------------------------ | ---------------------- |
| `email.delivered`        | `delivered`            |
| `email.delivery_delayed` | `delayed`              |
| `email.bounced`          | `bounced`              |
| `email.complained`       | `complained`           |
| `email.failed`           | `failed`               |
| `email.suppressed`       | `suppressed`           |

Any other event (sent, opened, clicked and the rest) is answered 200 and written nowhere: we do not
track opens or clicks, so do not subscribe to them.

Copy the endpoint's signing secret (`whsec_` then base64) into `RESEND_WEBHOOK_SECRET` in the
environment of the box that sends only (section 1), then restart the API. Its key must decode to at least 16 bytes: the box
refuses to boot on a shorter one. The route exists only with `EMAIL_PROVIDER=resend`; elsewhere
the path answers 404.

| Case                                                        | Answer | Ops line                              |
| ----------------------------------------------------------- | ------ | ------------------------------------- |
| Body over 16 KiB                                            | 413    | `email_webhook_oversize` (warn)       |
| A missing header, a timestamp more than 5 minutes off, a wrong signature | 401 | `email_webhook_unauthorized` (warn) with the reason code |
| Signed, but not an event, or a delivery event without an email id | 200 | `email_webhook_unparsable` (warn) |
| Signed, any other event (sent, opened, clicked, ...)        | 200    | none                                  |
| Signed, a delivery event for an id no sent email carries    | 200    | `email_delivery_unmatched` (info); the event is kept (below) |
| Signed, a delivery event                                    | 200    | `email_bounced` (WARN) for bounced, complained, failed, suppressed |

The row keeps the newest event by the event's own time; an older or redelivered event changes
nothing and writes no line, and `delayed` never overwrites an outcome.

A delivery event can arrive before its email's row holds the provider's id: the send's answer
was lost (the provider took the email; the row is still pending and is retried under the same
key, which the provider answers with the same id), or an `email.suppressed` raced the send. Such
an event is kept in `email_delivery_orphans` (the id, the state, two times; never the address).
When the delivery job marks a row sent with that id, it applies the kept events by the same
rules and deletes them, and an undelivered end state writes its `email_bounced` WARN line then.
The kept events no row ever claims (the campaign's emails reach the same endpoint) are deleted by
the delivery job 7 days after they arrived.

To rotate the secret: rotate it in the dashboard, set the new value, restart the API. Events
refused in between are retried by the provider (immediately, then after 5 s, 5 min, 30 min, 2 h,
5 h, 10 h and 10 h), so a restart within minutes loses none.

## 4. How an email moves, and the daily check

- **pending**: queued, due now or at its next attempt.
- **sent**: the provider took it (or, on the console sender, its line was written). The address
  and the body are cleared. The webhook then records its **delivery state**.
- **failed**: the provider refused it for good (a 4xx, but for a 429 and a 409
  `concurrent_idempotent_requests`), or a retryable error (a timeout, a network error, a 429, a
  5xx) came back nine times. The row keeps its body for `email:resend`, not its address (the
  operator gives it again, re-read from the row the email is about); `email:list` shows when it
  failed (`failedAt`), and the delivery job deletes it 30 days after that. Retries wait 2, 4, 8, 16, 32, 60, 60 and 60 minutes; each writes an
  `email_retry` warning, and the failure writes a CRITICAL `email_failed` line with the HTTP
  status and the provider's code. A 429 `daily_quota_exceeded` or `monthly_quota_exceeded` will
  not clear by waiting: raise the plan, then re-queue.

A row's `failed` status (the outbox's) is not a `failed` delivery state (the provider's event on
a sent email). A failed row may still be one whose send the provider took: an answer lost on the
way, then refusals, look the same from here, and the provider holds the row's key for 24 hours
(section 6, `email:resend`). Either way, treat it as an email the customer did not get.

**Every working day**, look at what did not arrive:

```bash
npm run cli -- email:list --status failed --since <yesterday, 2026-11-09>
npm run cli --silent -- email:list --status sent --since <yesterday, 2026-11-09> \
  | jq '.emails[] | select(.deliveryState != null and .deliveryState != "delivered" and .deliveryState != "delayed")'
journalctl -u legalbody-api --since yesterday | grep -E '"opslog":"(email_failed|email_bounced)"'
```

The second line keeps the sent emails whose delivery state is an outcome other than `delivered`;
without `jq` on the box, read `deliveryState` in the list by eye. Each line or row names the email
id, its kind and its subject reference (a company id, a waitlist entry, an invite hash, a tenant
id cut to ten characters in the log, a legal body's public id for the Guardian's two notices). Act on each by its kind (section 5). `email:list` takes `--kind <kind>` and `--since <date or ISO time>` too, and writes
nothing.

A manual delivery run, in the CLI's own process: `npm run cli -- scheduler:run email_deliver
--yes`. The API's job keeps running beside it; the idempotency key and the guarded writes keep the
two from sending an email twice. When both sent the same row, the one that recorded it second
writes an `email_sent_unrecorded` warning (the email id and kind) and does not count it: the
provider answered both under the same key, with one email.

## 5. What an undelivered email means, by kind

A **bounce** is an address that does not take mail. A **complaint** is the person marking the email
as spam. A **suppression** is the provider not sending to an address on its suppression list (an
earlier hard bounce or complaint). A **failed** delivery is the provider unable to send at all.

| Kind               | What did not arrive                          | What to do                                                                                                       |
| ------------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `filing_landed`    | The customer's news that their filing landed | **Reach the customer another way the same day** (the contact on the company's record, the contact mailbox): nothing else in the product tells them. |
| `identity_link`    | The guardian's link to the identity check    | Confirm the address with the guardian another way, then send a new link the same day with `email:send-link --again` (section 6): it queues a new row under the day's key and the next number (`identity_link:<digest>:<day>:2`, then `:3`), so the provider never answers it with the earlier send. `--again` is taken only when the day's latest link failed, or was sent and bounced, complained, failed or was suppressed; it is refused while that link is pending, sent with no outcome yet, delayed or delivered, and on a day with no link yet. Without `--again` the command stays one link per guardian per UTC day. Meanwhile the contact mailbox may send the same link. |
| `invite_code`      | The person's invite                          | Confirm the address another way and invite them again to the right one.                                          |
| `waitlist_confirm` | The confirmation of a waitlist entry         | Nothing: the entry stays unconfirmed. The person typed a wrong address, or will write in.                       |
| `contact_upsert`   | Not an email: an address for the campaign's segment | No delivery events. A failed row means the address is not in the segment; re-queue it under its own address, or leave it. |
| `grant_signature_notice` | The Guardian's notice that a grant was asked for with their Guardian Wallet, sent before the grant is served for that wallet's signature, with its link to cancel the request | **Reach the Guardian the same day through the identity record** (`identity:show <tenantId>`, docs/runbooks/guardian-identity.md), by a way that does not rest on the recorded address: someone else may be using their wallet. Ask them to record an address that works. A row that **failed** for good, to the recorded address, holds the Guardian at `grant_notice_failed` (below). |
| `grant_change_notice` | The Guardian's notice that a grant was narrowed or revoked with their Guardian Wallet's signature, with its link to tell Novi Corpus | **The same: reach the Guardian the same day through the identity record.** A change they did not sign means someone else signs with their wallet. Nothing waits for this email: the change is written and the record shows it already. |

**The Guardian's two notices.** Each is sent to the address the Guardian recorded with Novi
Corpus (`guardian_emails`), and, for seven days after a change of it, to the address it replaced
too: two rows, one link. The row for the replaced address has a key that ends `:previous`, and
the adoption doors wait for it only while it is `pending`. The row's `subjectRef` is the legal
body's public id; this read gives the Guardian's account and which address the row was for, and
prints no address:

```bash
sqlite3 -header "$DATA_DIR/legalbody.db" \
  "SELECT o.email_id, o.kind, o.status, o.delivery_state, o.subject_ref AS public_id, b.tenant_id,
          CASE WHEN o.idempotency_key LIKE '%:previous' THEN 'previous' ELSE 'recorded' END AS sent_to
     FROM email_outbox o JOIN legal_bodies b ON b.public_id = o.subject_ref
    WHERE o.email_id = '<emailId>';"
```

**A notice failed for good while the address is right.** The provider refused it, or an outage
outlasted the nine tries. Both adoption doors then answer the Guardian 409 `grant_notice_failed`
for that order. Typing the same address again writes nothing, so its version does not move and no
new notice is queued: the way on is the operator's `email:resend` (section 6) of the failed row,
to the recorded address, once the cause is cleared. Read the address into the prompt from the
record, so it is never shown:

```bash
sqlite3 "$DATA_DIR/legalbody.db" \
  "SELECT email FROM guardian_emails WHERE tenant_id = lower('<tenantId>');" \
  | npm run cli -- email:resend <emailId> --to-prompt --operator <your operator name>
```

Read the dry run, then the same line with `--yes`. The row goes back to pending, the doors answer
`grant_notice_pending` until it is sent, then serve the grant. For a `previous` row, the same with
`previous_email` in place of `email`, while the record still holds it (the hourly housekeeping
clears it once its seven days are over). A Guardian whose address was wrong records the right one
instead: its next version is told under a key of its own.

**The link's token is in the email's body.** A row that waits (`pending`) or failed holds the
email's body, and so the token of its link, until it is sent (the body is then cleared) or the
outbox deletes it, 30 days after it failed. Anyone who reads that body can use the link as the
Guardian can, for its 30 days. The links table (`grant_notice_links`) keeps only the token's
SHA-256. On a deployment with the console sender and `EMAIL_CONSOLE_SHOW_BODY`, the `email_console`
line prints the text body, the token with it: set it on a test deployment only. Never copy a
notice's body out of the outbox, and never print it.

After a **complaint**, send that person nothing more by email unless they ask; for a filing,
reach them another way. After a **suppression**, remove the address from the provider's
suppression list only once the person has confirmed in writing that it works (and, after a
complaint, that they want our email). Several **failed** deliveries in a row point at the domain:
check its records first (section 2).

## 6. The commands

### `email:list`

```bash
npm run cli -- email:list [--status pending|sent|failed] [--kind <kind>] [--since <date>]
```

The newest `--limit` rows (100 by default, at most 1000), printed the oldest first: `emailId`,
`kind`, `subjectRef`, `subject`, `status`, `attempts`, `nextAttemptAt`, `providerMessageId`,
`deliveryState`, `deliveryAt`, `lastError`, `createdAt`, `sentAt`. When older rows were left out
the output says `more: true`: narrow the list or raise `--limit`. Never an address, a body or an
idempotency key. `--since` is a UTC date (`2026-11-10`, from its midnight) or an ISO-8601 time
with its zone. It writes nothing and no ops line.

### `email:resend`

```bash
npm run cli -- email:resend <emailId> --to-prompt --operator <your operator name>
```

Puts a **failed** row back to pending, due now, its attempts counted from zero, under the address
you type at the prompt. Re-read the address from the row the email is about (the waitlist entry,
the company's party, the guardian's own message, the Guardian's recorded address for the two
notices about a grant: section 5), never from a ticket. Without `--yes` it prints
what it would do and writes nothing; run the same line with `--yes` (the prompt asks again). It
writes one ops line, `email_requeued { emailId, operator, operatorOsUser }`.

It refuses a row that is pending (it is on its way) or sent (a sent email is never sent again from
here: section 5 says what to do), an unknown id, and a contact write under any address but the one
it was written for (its consent is that address's).

**The same idempotency key, so never a double send.** The email goes again under its row's own key,
which the provider keeps 24 hours. A failed row may still be one whose send the provider took
(section 4). To the same address, such a send is answered with the first send's id and sent once.
To **a different address within 24 hours of that send**, the provider refuses it (409
`invalid_idempotent_request`): the row fails again, and nothing is sent twice. The fix, after 24
hours: for an invite, a filing or any other email, the same `email:resend`. For an identity link,
`email:send-link --again` the same UTC day (a plain `email:send-link` on a later day): a new key,
so the provider takes it as a new email.

### `email:send-link`

```bash
npm run cli -- email:send-link <tenantId> --url '<the full link>' --to-prompt \
  --operator <your operator name>
```

Queues the operator's identity-check email to a guardian, the path for when the automatic check is
not there (docs/runbooks/guardian-identity.md, section 1, step 2). **Until the Guardian's privacy
notice on the docs site has its text, send no link to a real guardian:** the email links to it,
and today it says only that it is being written.
subject "Confirm who you are", what is checked, what we keep and what we never keep, the link and
how to copy it, the request for the guardian's legal name exactly as printed on the document they
will use, the request not to attach the document or a photo of it, a link to the Guardian's
privacy notice on the docs site, the postal address. It names no provider and promises no expiry.

**The replies.** The guardian answers with their name by replying, so the reply goes to
`EMAIL_REPLY_TO`, or to `EMAIL_FROM` where it is not set. That mailbox must be watched before the
first `email:send-link`, and by someone who may read a name. Once `identity:record` is written,
delete the reply and any attachment it came with (a guardian may send the document anyway), from
the inbox and the trash: the record is then the only place the name is kept.

`--url` is the full link you built; it must be https, and it must carry neither the person's
address (a `prefilled_email` parameter, or the address anywhere in the link, escaped or not, is
refused: the guardian types their address in the check) nor the account id (the tenant, with or
without its 0x, in any case) nor any other wallet address (`0x` and 40 hex characters, anyone's,
escaped or not): the link carries the opaque reference. `<tenantId>` is the
guardian's wallet address in any case; anything else is refused.

One link per guardian per UTC day (the idempotency key is `identity_link:`, a digest of the tenant
and the day): a second the same day writes nothing and prints the first one's id and state. When
the day's latest link failed or was not delivered, add `--again` for a new one the same day
(section 5, `identity_link`); its output and its ops line name the row it `replaces`.
Without `--yes` it prints the email it would queue (subject, key, link) and writes nothing. It
writes one ops line, `identity_link_queued { emailId, tenant, operator, operatorOsUser }`, the
tenant cut to its first ten characters.

### `email:queue-filing`

```bash
npm run cli -- email:queue-filing <companyId> --operator <your operator name>
```

Queues a company's filing email (section 10) that no writer queued, after a
`filing_email_enqueue_failed` line: the queue failed, so there is no row for `email:resend`.
Without `--yes` it says what it would do (`filingEmail`: `due`, `already_queued`, or why none is
due) and writes nothing; with `--yes` it queues it under the company's key, the same one the
writers use, so it never queues a second. It writes `filing_email_queued` and
`filing_email_queued_by_operator { companyId, operator, operatorOsUser }`.

## 7. Staging: following the links

The staging instance runs the console sender: no email leaves, and each one is an `email_console`
line with its subject and key. To click the links an email holds (the waitlist confirmation, an
invite, an identity link), set `EMAIL_CONSOLE_SHOW_BODY=true` on the staging instance: each line
then carries the text body, the recipient's address printed as `<recipient>`. It is refused with
the provider sender: a box with `EMAIL_PROVIDER=resend` refuses to boot with it, on any
deployment, and so does an http `PUBLIC_APP_URL` there. The staging proof, the console sender in
production mode (`ARC_NETWORK=mainnet`), may set it and may build its links on
`http://localhost`. The filing email's body names a person (the Guardian's first name) and a
company: never run the staging proof with the body shown on a real person's company.

## 8. The marketing segment, and contacts from before it

A consenting address becomes one `contact_upsert` row, keyed by a digest of the address, which
writes the address into `RESEND_MARKETING_SEGMENT_ID`'s segment. **Without that setting, the
sender skips the write**: the row ends `sent` with `providerMessageId` `skipped`, and a
`contact_upsert_skipped` line. The consent itself stays proven in our own tables.

Its key is used: a later consent from the same address writes nothing. So once a segment is
configured, the contacts from before it are **backfilled from the waitlist table** (its confirmed
entries, whose consent it records): a one-off import into the segment, never by re-running the
skipped rows.

## 9. The first live send

Before the email system's pull request leaves draft: one real email, from a box that is not the
mainnet box, through the provider. It proves the domain, the key, the sender and the webhook.

**What is set up first (Martin):**

1. The provider account, and in it the domain `novicorpus.com` in the US region (section 2).
2. The DNS records of section 2 on Cloudflare, until the provider's domain page shows each one
   verified.
3. An API key with sending access only, limited to `novicorpus.com`. Name it for the test.
4. The sender, `EMAIL_FROM`, on `novicorpus.com`, and a mailbox that receives replies
   (`EMAIL_REPLY_TO`, or `EMAIL_FROM` itself if it is a real mailbox): the identity-link email
   asks the person to reply.
5. The company's postal address, one line, for `EMAIL_POSTAL_ADDRESS`.
6. A webhook endpoint at the provider on the six delivery events, pointed at
   `https://<that box's API origin>/webhooks/resend`, never the website's proxy. Its signing
   secret goes into `RESEND_WEBHOOK_SECRET`. The box does not boot with the provider without it,
   so the endpoint comes first. A local box needs a tunnel to its API port for the events to
   reach it; without one the send still works and the row stays `sent` with no delivery state.

**On the box:** `PUBLIC_APP_URL` (https), `EMAIL_FROM`, `EMAIL_POSTAL_ADDRESS`,
`EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, and `EMAIL_REPLY_TO` if used.
No `EMAIL_CONSOLE_SHOW_BODY`. The box's clock within five minutes of real time, or every event is
refused (`bad_timestamp`). Start the API once with this build: it creates the tables and logs
`Email ENABLED (sender resend, ...)`. Use a database this build created, or drop the two email
tables first: a database from an earlier build of this branch holds an older `email_outbox`, and
the boot then refuses with "no such column: failed_at".

**The send:**

```bash
npm run cli -- email:send-link <a test wallet address> --url '<an https link>' --to-prompt \
  --operator <your operator name>
```

Read the dry run, then the same line with `--yes`, typing a founder's own address at the prompt.
Its output names `sender: resend`. The delivery job sends it within a minute
(`npm run cli -- scheduler:run email_deliver --yes` sends it at once).

**The checks:**

- the email arrives, and its headers show `dkim=pass`, `spf=pass` and `dmarc=pass`;
- `email:list --kind identity_link` shows it `sent`, then `delivered` once the webhook is reached;
- no ops line holds the address;
- a reply lands in the reply mailbox;
- the email's privacy link opens the Guardian's notice on the docs site;
- the same `--yes` line again writes nothing and names the first email.

**After it:** delete the test key at the provider and the endpoint of that box (the provider
sends every event of the account to every endpoint), and remove both secrets from the box.

The contact write (a consenting address added to the marketing segment) has no caller in this
build: its live check moves to the pull request that adds the first one (the waitlist).

## 10. The filing email

One email per company Novi formed through the formed door for a legal body, when the State has
filed it: the guardian's first name, the company's name as the State filed it, its filing number,
its filing day when known, the link back to `<PUBLIC_APP_URL>/legal-body` to finish the agent's
legal body, and that the EIN comes later and is not needed to finish it. Its subject, `Your company is filed`, names no company: a sent row
keeps its subject. Transactional: no consent condition and no unsubscribe line.

**When it is queued.** Once the company holds the two facts the order door needs (the name the
State filed it under, and its filing number), by whichever writer completes them:

- the processor, when doola's filing is confirmed, or when a later read fills a fact in (a name
  doola lists after the confirmation);
- `company:filed-name`, when doola's name matched none of ours (formed-companies.md, section 2);
- `formation:record-filed`, for a filing doola did by hand (formed-companies.md, section 5);
- the hourly job `filing_email_reconcile`, for any a writer missed (below).

Only for a company pinned to production, for a legal body, whose party still holds an address.
The key is `filing_landed:<companyId>`: one email per company, ever. A corrected name
(`company:filed-name --replace`) sends no second one.

**What says it happened.** `filing_email_queued { companyId, emailId }`. Both commands print a
`filingEmail` field: `queued`, `already_queued`, or why none was queued (`sandbox`,
`not_a_legal_body`, `not_filed_yet`, `no_party_address`, `no_email_system`, `failed`).

**The reconcile.** Every hour, `filing_email_reconcile` looks for production companies for a
legal body, created in the last 30 days, holding their filed name and number, with no filing
email queued, and asks the queue again. 30 days is how long a failed email is kept: a failed
filing email, deleted then, is never queued again. It catches a process stopped between a filing's write
and its email, and a queue that failed. A company with no address to write to (its party erased,
or none) is one warning per pass, `filing_email_not_queued { companyId, reason }`, until someone
looks: reach the Guardian another way. `scheduler:run filing_email_reconcile --yes` runs it at
once.

**If queuing failed.** It never holds the filing up: the filing is recorded, and one error line,
`filing_email_enqueue_failed { companyId }`, says no row was written. The reconcile asks again
within the hour; `email:queue-filing` (section 6) asks at once. Once a row exists, an
undelivered email is section 5's `filing_landed` row: reach the customer another way the same
day.

