# Runbook: the caller's address through the website

The website's server tells the API which visitor is calling, in one header it signs with a secret
both sides hold. This page is for the person who deploys the website and the API.

Code: `back/backend/src/api/callerAddress.ts` (the API's reader),
`back/backend/src/api/websiteCaller.ts` (its three log lines),
`back/backend/src/config/env.ts` (the API's two settings),
`interface/src/lib/callerHop.ts` (the website's signer),
`interface/src/app/backend/[[...path]]/route.ts` (the website's proxy, `/backend`).

## 1. What this is

Every request the website makes to the API goes through the website's server, so the API sees that
server's address for every visitor, and its limits kept per caller would count them all as one.
So the website's server signs the visitor's address and sends it to the API as `x-novi-caller`.
The API believes it only when the signature matches and its time is within five minutes of the
API's clock. Otherwise it reads the caller as before. No request is refused, no address is logged.

**The website signs only on Vercel.** There the platform writes the visitor's address into the
request's headers itself. Anywhere else nothing overwrites those headers, so a browser could
choose the address that gets signed: off Vercel the website sends no `x-novi-caller` at all. The
website knows it runs on Vercel when the setting `VERCEL` is `1`, which the platform sets only
when the project's setting that exposes its system environment variables is on. If that setting
is off, nothing is signed, and the `website_caller_seen` line of section 4 never comes.

## 2. Making the secret

```bash
openssl rand -hex 32
```

That prints 32 bytes as 64 hex characters: that is the secret. One value, the same on both sides.
Paste it straight into the website's host settings and the box's environment file. Never in chat,
never in a commit, never in a ticket or a log. Both sides trim it and read upper and lower case
alike. Any other shape stops it from being used: on the API, the API does not start; on the
website, every request through `/backend` fails.

## 3. The order of a first deploy

1. **On the website's host**, add `WEBSITE_CALLER_SECRET` for Production and for Preview. Check
   that the project's setting that exposes the system environment variables is on (section 1).

   Preview deployments run with `NODE_ENV=production`, as Production does. So a preview without
   the secret fails every request through `/backend`, as it does without `API_PROXY_TARGET`. And a
   preview that has the secret holds the same signing key as Production, for whatever branch it
   builds: code on any branch that gets a preview can sign an address the API believes.

2. **On the box**, add `WEBSITE_CALLER_SECRET` to the API's environment file. On mainnet
   (`ARC_NETWORK=mainnet`) the API of this build does not start without it, and says:
   `Invalid config: WEBSITE_CALLER_SECRET is required on a production deployment
   (ARC_NETWORK=mainnet): without it every website visitor is one caller`. On testnet it starts
   without it, and believes no header.

3. **The API**: deploy and restart it.

4. **The website**: deploy it. The host gives a changed setting to new deployments only.

Either order of the last two is safe. An API of this build before the new website: no header comes
yet, and every website visitor is the website's server, as before. The new website before the API
of this build: the older API does not read the header, and the same holds. Only step 1 must come
before the website: in production, a website of this build without the secret fails every request.

## 4. What to look for after

On the box, after the API's start:

```bash
journalctl -u legalbody-api --since '10 min ago' | grep '"opslog":"website_caller_'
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

If the seen line does not come within a few minutes, the hop is not working. Run the `journalctl`
command again and read what came instead:

- A `website_caller_refused` line: section 6 says what its reason means. `bad_signature` means the
  two sides hold different values: set the one value you made on both again, restart the API and
  redeploy the website.
- No line at all after the start line: the website sends no header. The website was not deployed
  again after its setting was added, or the project's system environment variables are not exposed
  (`VERCEL` is not `1`, section 1).

**Then check that a browser cannot choose the signed address.** Run this only once the seen line
has come. It makes 20 public lookups through the website, each with a different made-up
`x-vercel-forwarded-for` and `x-forwarded-for`, and each asking about a different address, so that
no answer is replayed from the lookup's memory (a replayed answer costs no allowance):

```bash
WEBSITE=https://website.example   # a placeholder: the website's own address
base=$(date +%s)
for i in $(seq 1 20); do
  curl -s -o /dev/null -w '%{http_code}\n' \
    -H "x-vercel-forwarded-for: 192.0.2.$i" \
    -H "x-forwarded-for: 198.51.100.$i" \
    "$WEBSITE/backend/legal-bodies/$(printf '0x%040x' $((base * 100 + i)))"
done
```

The public lookup, `GET /legal-bodies/:address`, gives each caller 10 lookups at once, then one
more every two seconds. So the first ten or so answer `200`, and from about the 11th on the answers
are `429`: all 20 counted as one caller, you. If none of the 20 is a `429`, the website signed the
addresses the browser made up: every per-caller limit can be walked round through the website. On
a testnet box, remove `WEBSITE_CALLER_SECRET` from the API's environment file and restart it: the
API then believes no header, and counts every website visitor as the website's server, as before.
(A mainnet API does not start without it.)

The lookups share one more allowance, for all callers at once (30 at once, then one more a
second), so the loop holds part of it for some seconds: run it at a quiet time. The API writes
which allowance ran out, at most once a minute:

```bash
journalctl -u legalbody-api --since '5 min ago' | grep '"opslog":"legal_body_lookup_throttled"'
```

`"bucket":"client"` is the caller's own allowance: the check passed. `"bucket":"shared"` is the one
for all callers: others were using it at the same time; wait a minute and run the check again.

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
use.

## 6. What a `website_caller_refused` line means

`{"opslog":"website_caller_refused","at":"…","reason":"…"}` comes when a request carried an
`x-novi-caller` that the API did not believe. The request is still answered: its caller is then
the address the box's reverse proxy wrote, as if the header had not been sent. There is at most one
line a minute for each reason (and one at once if the box's clock steps back), and no line holds an
address or the header's value.

| Reason | What it means |
|---|---|
| `not_configured` | The API holds no secret, and a header came. The website has its secret and the API does not (set it on the box, section 3, step 2, and restart the API), or a caller wrote its own header straight to the API. |
| `malformed` | The header is not of the website's shape: longer than 200 characters, not four parts separated by `;`, not version `v1`, a time that is not whole seconds in digits, or an address that is not an IP address. The website never sends one: it is a caller writing its own header straight to the API, or something on the way changing it. |
| `bad_signature` | No secret the API holds signed it. The two sides hold different values (a typo, a previous secret removed too early, a preview deployed before a change of secret), or a caller made the header up. |
| `stale` | The website signed it, but its time is more than five minutes from the API's clock, before or after. A request that arrived late, or a clock that is off on one side. `stale` is only ever said of a header that was really signed: the API checks the signature before the time. |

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
