# Novi Corpus — web interface (`interface/`)

The Next.js app for [Novi Corpus](../README.md): the landing page, the SIWE-authenticated
onboarding wizard, and the agent dashboard. It is a **thin face** — all real logic lives in
the backend "brain" ([`back/backend`](../back/backend/README.md)); this app only renders
state and calls its API. Live-demo link: see the [root README](../README.md).

## Stack

Next.js 16 (App Router) · React 19 · Tailwind CSS 4 · wagmi + viem (wallet / SIWE) ·
TanStack Query · Turnkey (passkey signing).

## Getting started

```bash
npm install
npm run dev     # http://localhost:3000
```

The landing page and wizard UI run standalone, but onboarding/dashboard flows need a
reachable backend. API calls go to the same-origin `/backend/*` route, which proxies to
the backend (`src/app/backend/[[...path]]/route.ts`) — by default the team's hosted
instance, which may be down. To run against your own, start the brain locally (see
[`back/backend`](../back/backend/README.md)) and set `API_PROXY_TARGET`
(server-side, e.g. `http://localhost:8789`), or bypass the proxy entirely with
`NEXT_PUBLIC_API_URL`.

`WEBSITE_CALLER_SECRET` (server-side) is the secret with which the proxy tells the API
which visitor is calling: it signs the visitor's address and sends it in the
`x-novi-caller` header. It is 32 bytes written as 64 hex characters (`openssl rand -hex 32`),
and it must be the same value the API holds in its own `WEBSITE_CALLER_SECRET`. In
production the proxy refuses to run without it, as it does without `API_PROXY_TARGET`: every
request through it fails. Unset in development, the proxy sends no such header. Never commit
it. The proxy signs an address only on Vercel, where the platform writes the visitor's address
and `VERCEL` is `1` (the project must expose its system environment variables), and only when
the platform's two address headers, `x-forwarded-for` and `x-vercel-forwarded-for`, name the
same address. Anywhere else, a local run included, no such header is sent, even with the secret
set.

Other env vars (all optional, sensible testnet defaults in `src/lib/chain.ts` and
`src/lib/api/config.ts`): `NEXT_PUBLIC_CHAIN_ID`, `NEXT_PUBLIC_ARC_RPC_URL`,
`NEXT_PUBLIC_ARC_EXPLORER`, `NEXT_PUBLIC_SIWE_DOMAIN`, `NEXT_PUBLIC_MANAGER_ADDRESS`,
`NEXT_PUBLIC_PUBLIC_API_ORIGIN` (the API's own origin for the two public legal-body reads and
for the page where the Guardian signs an act, which reads the record through it; unset, they
follow `NEXT_PUBLIC_API_URL` (the proxy by default)),
`NEXT_PUBLIC_RECORD_ATTESTOR` (the address that signs the record's statements; without it, or
without a well-formed absolute API origin (see the
[legal-body runbook](../back/docs/runbooks/legal-body-check.md)), the page where the Guardian
signs an act, `/legal-body/sign-act`, checks and signs nothing).

## Layout

```
src/app/            routes: landing (/), /onboarding, /agents (+ [id], account, connect),
                    /backend/* (API proxy to the brain)
src/components/     landing, onboarding wizard steps, agent dashboard, providers
src/lib/            chain config, API client + SIWE session, onboarding + treasury helpers
```

The proxy route forwards the MCP (`mcp-session-id`, `accept`) and x402 (`x-payment`)
headers end-to-end — the backend 406s / re-challenges without them. Keep that list in
sync if the backend grows new header requirements.
