# Runbook: the caller's address through the website

The website's server tells the API which visitor is calling, in one header it signs with a secret
both sides hold. This page is for the person who deploys the website and the API.

Code: `back/backend/src/api/callerAddress.ts` (the API's reader),
`back/backend/src/api/websiteCaller.ts` (its three log lines),
`back/backend/src/config/env.ts` (the API's two settings),
`interface/src/lib/callerHop.ts` (the website's signer),
`interface/src/app/backend/[[...path]]/route.ts` (the website's proxy, `/backend`).

A sentence marked *(host)* says how the website's host works. It is not in the code of this
repository: check it on the host.

## 1. What this is

Every request the website makes to the API goes through the website's server, so the API sees that
server's address for every visitor, and its limits kept per caller would count them all as one.
So the website's server signs the visitor's address and sends it to the API as `x-novi-caller`.
The API believes it only when the signature matches and its time is within five minutes of the
API's clock. Otherwise it reads the caller as before. No request is refused, no address is logged.

**The website signs only on Vercel, and only when the host's two address headers agree.** The
website reads the visitor's address from two headers the host writes, `x-forwarded-for` and
`x-vercel-forwarded-for`, and signs it only when both name the same address. The host documents
that it overwrites the first so that a caller cannot choose it, but not what it does with a second
one that a browser sends *(host)*: so a browser would have to choose both. Anywhere else than on
Vercel nothing overwrites those headers, so a browser could choose the address that gets signed:
off Vercel the website sends no `x-novi-caller` at all. The website knows it runs on Vercel when
the setting `VERCEL` is `1`, which the platform sets only when the project's setting that exposes
its system environment variables is on *(host)*. If that setting is off, nothing is signed, and
the `website_caller_seen` line of section 4 never comes.

## 2. Making the secret

```bash
openssl rand -hex 32
```

That prints 32 bytes as 64 hex characters: that is the secret. One value, the same on both sides.
Paste it straight into the website's host settings and the box's environment file. Never in chat,
never in a commit, never in a ticket or a log. Both sides trim it and read upper and lower case
alike. Any other shape stops it from being used: on the API, the API does not start; on the
website, every request through `/backend` fails.

**One secret per API.** Each API has its own secret: a testnet API and a mainnet API never share
one. Each environment on the website's host holds the secret of the API it calls: if the previews
call the testnet API, Preview holds the testnet API's secret.

Anyone can open a pull request from a fork of this repository. Check on the website's host that a
fork's pull request gets no deployment with the project's settings without a team member's
approval *(host)*.

## 3. The order of a first deploy

**The merge is the deploy.** The website's host builds every pushed branch, and deploys the main
branch when it changes *(host)*. So the secret must be on the host, for Production and for
Preview, before this build is merged. The preview of a pushed branch that holds this build fails
every `/backend` call until Preview has the secret. And every other branch that later takes main
in needs it for its previews too.

**Testnet first.** Deploy this build on testnet and run the checks of section 4 there. Do not
deploy this build to mainnet until they have passed on testnet.

1. **On the website's host**, add `WEBSITE_CALLER_SECRET` for Production and for Preview. Check
   that the project's setting that exposes the system environment variables is on (section 1).

   Preview deployments run with `NODE_ENV=production`, as Production does *(host)*. So a preview
   without the secret fails every request through `/backend`, as it does without
   `API_PROXY_TARGET`. And a preview that has the secret holds the signing key of the API it
   calls, for whatever branch it builds: code on any branch that gets a preview can sign an
   address that API believes.

2. **On the box**, add `WEBSITE_CALLER_SECRET` to the API's environment file. On mainnet
   (`ARC_NETWORK=mainnet`) the API of this build does not start without it, and says:

   ```text
   Invalid config: WEBSITE_CALLER_SECRET is required on a production deployment (ARC_NETWORK=mainnet): without it every website visitor is one caller
   ```

   On testnet it starts without it, and believes no header. All the website's visitors then share
   the limit on new accounts: ten at once, then ten an hour, for each address the website's server
   calls the API from. The next new wallet is refused with `429` and
   `Too many new accounts from this network`. Where Face ID is offered, they share the allowance of its
   sign-up as well (section 4). So set the secret on testnet too.

   The API is not the only program that loads these settings. On mainnet each program that loads
   them stops with the same error, before it does anything, when the secret is missing: the API
   (`npm run api`), the monitor (`npm run monitor`), the payment authority (`npm run authority`),
   the ledger prefill (`npm run ledger:prefill`), and the command line tool (`npm run cli`) for
   every command that loads the settings. The `waiver` commands of the command line tool open only
   the database and do not load them. So on a mainnet box the secret must be in the settings of
   each of these programs, not only in the API's.

   If the reverse proxy in front of the API is ever set to keep an access log that records
   request headers, leave `x-novi-caller` out of it: it holds a visitor's address.

3. **The API**: deploy and restart it.

4. **The website**: deploy it. The host gives a changed setting to new deployments only *(host)*.

Either order of the last two is safe. An API of this build before the new website: no header comes
yet, and every website visitor is the website's server, as before: until the website follows, they
share the limit on new accounts (step 2), so deploy the two close together. The new website before
the API of this build: the older API does not read the header, and every website visitor is the
website's server there too. Only step 1 must come before the website: in production, a website of
this build without the secret fails every request.

## 4. What to look for after

On the box, after the API's start, read the lines written since that start:

```bash
started=$(systemctl show -p ActiveEnterTimestamp --value legalbody-api)
journalctl -u legalbody-api --since "$started" | grep '"opslog":"website_caller_'
```

- `{"opslog":"website_caller_configured","at":"…","configured":true,"previous":false}`, once per
  start. `configured` says the API holds a secret, `previous` that it holds a previous one beside
  it (a change under way, section 5).
- `{"opslog":"website_caller_seen","at":"…"}`, once per start, the first time the API believes a
  header. Make one request through the website to bring it, for example one lookup:

  ```bash
  WEBSITE=https://website.example   # a placeholder: the website's own address
  curl -s -o /dev/null -w '%{http_code}\n' "$WEBSITE/backend/legal-bodies/0x0000000000000000000000000000000000000001"
  ```

The seen and refused lines are written only when a request that carries the header reaches a door
that keeps a limit or a count per caller:

- the sign-in (`POST /auth/verify`), once the wallet's signature is checked. A new wallet takes one
  from the limit on new accounts. A wallet that has an account takes nothing from it; when its page
  says that it came with Face ID, and we know no such sign-up for it, it takes one from an allowance
  of ten at once, then ten a minute;
- the two open doors of a founder's sign-up with Face ID, where the guardian accounts are on
  (`guardian-accounts.md`): the challenge (`POST /founder/passkey/challenge`), ten at once, then ten a
  minute, and the passkey (`POST /founder/passkey`), which takes one from the limit on new accounts
  the first time it is posted and one from the challenge's allowance each time after;
- founding applications, the public lookups and the doors that share their allowance (the statement by
  agent, its Charter and the paid verification), the three notice doors, and the statement read record.

The doors behind a sign-in keep no such limit, so that traffic writes no line. A website that stops
sending the header writes no line at all. So the lines must be looked for: nothing raises an alarm by
itself.

One more line can point at a broken hop: `{"opslog":"new_account_limited","at":"…"}`, one for each
new wallet, or new Face ID, that the limit on new accounts refused, with no address in it. Several of them from ordinary
sign-ups, with no seen line since the start, mean the website's visitors are counted as one caller.

If the seen line does not come within a few minutes of that lookup, the hop is not working. Run the
`journalctl` command again and read what came instead:

- A `website_caller_refused` line: section 6 says what its reason means. `bad_signature` means the
  two sides hold different values: set the one value you made on both again, restart the API and
  redeploy the website.
- No line at all after the start line: the website sends no header. The website was not deployed
  again after its setting was added, the project's system environment variables are not exposed
  (`VERCEL` is not `1`, section 1), or the host's two address headers did not name the same
  address (section 1).

**Then check that a browser cannot choose the signed address.** Run this only once the seen line
has come. It makes 20 public lookups through the website, all sent at once. Each lookup carries
one made-up address, different in each lookup, written the same in both address headers. The
website signs only when both headers name the same address, so a browser that wants its own value
signed must put the same one in both: this check does exactly that, 20 times with 20 values. Each
lookup asks about a different address, so that no answer is replayed from the lookup's memory (a
replayed answer costs no allowance). `curl -4`, here and in the next check, uses IPv4 only: a
computer that reaches the website over both IPv4 and IPv6 would otherwise count as two callers.

First, on the box, note the time:

```bash
start=$(date -u '+%F %T UTC')
```

Then, on your own computer:

```bash
WEBSITE=https://website.example   # a placeholder: the website's own address
base=$(date +%s)
{
  for i in $(seq 1 20); do
    curl -4 -s -o /dev/null -w '%{http_code}\n' \
      -H "x-vercel-forwarded-for: 192.0.2.$i" \
      -H "x-forwarded-for: 192.0.2.$i" \
      "$WEBSITE/backend/legal-bodies/$(printf '0x%040x' $((base * 100 + i)))" &
  done
  wait
} | sort | uniq -c
```

It prints how many lookups gave each answer. The public lookup, `GET /legal-bodies/:address`, gives
each caller 10 lookups at once, then one more every two seconds. Sent at once, about ten answer
`200` and about ten answer `429`, whatever the speed of the connection: all 20 were counted as one
caller, you, so the host replaced the made-up values.

If none of the 20 is a `429`, there are two possible causes. The website may have signed the
addresses the browser made up: every per-caller limit can then be walked round through the website.
Or the host may have replaced only one of the two headers: nothing was then signed, and the lookups
were counted under several addresses of the website's servers, each with its own allowance. From
outside the two look the same, so take the way back below at once.

A few `429`, but clearly fewer than about ten, can mean that the lookups were not signed at all and
were counted under the addresses of the website's servers, which can be several: the host replaced
only one of the two headers, so the two differed. The control still holds: nothing the browser
made up was signed. But the hop may then not be working for real visitors either. The check of two
networks below shows it, and so do the lines of section 4 (whether a seen line came after the
start) and section 6.

The lookups share one more allowance, for all callers at once (30 at once, then one more a
second). A lookup that the caller's own allowance refuses never draws from it, so the 20 take about
ten from it. The loop still holds part of it for some seconds: run it at a quiet time. The API
writes which allowance ran out. On the box, read only the lines written since the time you noted:

```bash
journalctl -u legalbody-api --since "$start" | grep '"opslog":"legal_body_lookup_throttled"'
```

`"bucket":"client"` is the caller's own allowance: the check passed. `"bucket":"shared"` is the one
for all callers: others were using it at the same time; wait a minute and run the check again.
This line is written at most once a minute, for both allowances together. So if one was written in
the minute before the loop, no line may come for it: wait a minute and run the loop again.

**Then check that two networks draw from two allowances.** The seen line proves only that a header
was believed, not that the address in it is the visitor's. Have a second burst ready on a second
computer on another network (for example on a phone's own connection, not the same Wi-Fi). It is
the same burst of 20, with no made-up headers at all this time: a plain visitor. Its lookups ask
about addresses that no burst on the first computer asks about (another offset in the address), so
no answer is replayed from memory.

Wait a minute after you last ran the check above, so that the allowance for all callers fills up
again. When the second computer is ready, run the burst of the check above once more on the first
computer. Run the whole block, so that it asks about new addresses, but this time without its two
`-H` lines: a plain visitor too. It may print fewer than ten `200`, if part of that computer's own
allowance was still used up. That does not matter: what matters is that this allowance is then
empty. Then, at once, run the second burst on the second computer. It proves something only within
about ten seconds of the burst on the first computer:

```bash
WEBSITE=https://website.example   # a placeholder: the website's own address
base=$(date +%s)
{
  for i in $(seq 1 20); do
    curl -4 -s -o /dev/null -w '%{http_code}\n' \
      "$WEBSITE/backend/legal-bodies/$(printf '0x%040x' $((base * 100 + 50 + i)))" &
  done
  wait
} | sort | uniq -c
```

About ten `200` on the second computer means the second network has its own allowance: two visitors
on two networks draw from two allowances. Only a few `200` means the two networks were counted as
one caller. The allowance gives back one lookup every two seconds, so that is about one `200` for
every two seconds since the burst on the first computer: about five at most, ten seconds after it.
Then check that the second computer really is on another network, read the lines of section 6, and
take the way back below if the answer stays the same.

The allowance for all callers holds these two bursts. It gives back one lookup a second, so after
the minute's wait it is full again, unless others are using it. Each burst then takes about ten of
its 30, since a lookup that the caller's own allowance refuses never draws from it.

**The way back, on either network.** One off switch: on the box, set `WEBSITE_CALLER_SECRET` to a
fresh `openssl rand -hex 32` that the website does not hold, with no
`WEBSITE_CALLER_SECRET_PREVIOUS` beside it, and restart the API. The API then believes no header
(a `bad_signature` line, at most one a minute) and counts every website visitor as the website's
server, as before this build. They then share the limit on new accounts too (section 3, step 2), so
new founders may be refused while this lasts. This works on mainnet, where the API does not start without a
secret; on testnet, removing the secret also works. Or roll the website back to its last
deployment before this build *(host)*.

## 5. Changing the secret

1. Make a new secret (section 2).
2. **On the box**: set `WEBSITE_CALLER_SECRET` to the new value and `WEBSITE_CALLER_SECRET_PREVIOUS`
   to the old one. Restart the API. The start line says `"configured":true,"previous":true`: the
   API now believes a header signed with either one.
3. **On the website's host**: set `WEBSITE_CALLER_SECRET` to the new value, for Production and
   Preview, and deploy the website again.
4. Wait ten minutes. A signed header is good for five minutes.
5. **On the box**: remove `WEBSITE_CALLER_SECRET_PREVIOUS` and restart the API. The start line says
   `"previous":false`.

`WEBSITE_CALLER_SECRET_PREVIOUS` without `WEBSITE_CALLER_SECRET` stops the API at start:
`Invalid config: WEBSITE_CALLER_SECRET_PREVIOUS is set but WEBSITE_CALLER_SECRET is missing`.

A preview deployed before step 3 keeps the old value. After step 5 its headers are refused as
`bad_signature`, and its visitors count as the website's server. Deploy it again if it is still in
use. A deployment the host is rolled back to holds the settings it was built with, so after a
change of secret a rolled-back website signs with the old secret, and once step 5 is done its
headers are refused as `bad_signature` *(host)*.

## 6. What a `website_caller_refused` line means

`{"opslog":"website_caller_refused","at":"…","reason":"…"}` comes when a request carried an
`x-novi-caller` that the API did not believe. The request is still answered: its caller is then
the address the box's reverse proxy wrote, as if the header had not been sent. There is at most one
line a minute for each reason (and one at once if the box's clock steps back), and no line holds an
address or the header's value.

| Reason | What it means |
|---|---|
| `not_configured` | The API holds no secret, and a header came. The website has its secret and the API does not (set it on the box, section 3, step 2, and restart the API), or a caller wrote its own header straight to the API. |
| `malformed` | The header is not of the website's shape: longer than 200 characters, not four parts separated by `;`, not version `v1`, a time that is not whole seconds in digits, or an address that is not an IP address (an address with a zone id, such as `fe80::1%eth0`, is not one). The website never sends one: it is a caller writing its own header straight to the API, or something on the way changing it. |
| `bad_signature` | No secret the API holds signed it. The two sides hold different values (a typo, a previous secret removed too early, a preview deployed before a change of secret), or a caller made the header up. |
| `stale` | The website signed it, but its time is more than five minutes from the API's clock, before or after. A request that arrived late, or a clock that is off on one side. `stale` is only ever said of a header that was really signed: the API checks the signature before the time. |

One refused line is not proof of a broken hop: anyone can write the header straight to the API.
What shows a broken hop is refused lines with `bad_signature` or `stale` that keep coming while no
seen line comes after a start.

## 7. A note for the funnel

Before the day of the first deploy, all website readers of a statement were counted as one reader a
day.

The funnel's statement reads (`npm run cli -- funnel:export`) count the distinct readers of a legal
body's statement each day, by the caller's address, kept only as a salted hash. Before this hop,
every reader who came through the website had the website server's address, so all of them were
one reader a day (or a few: one for each address the website's server called the API from).
From that day on, each website visitor is a reader of their own. A jump in that stage on that day
is the change in counting, not a change in readers. Readers who call the API directly were counted
as before. Write the day of the first deploy down beside the funnel's numbers.
