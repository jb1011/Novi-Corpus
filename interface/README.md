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
the backend (`src/app/backend/[[...path]]/route.ts`). Set `APP_ENV=local` to talk to the
API on this machine, where World ID runs in World's sandbox. Set `APP_ENV=production` to
talk to the live API and real World ID. `API_PROXY_TARGET` still overrides the production
target. `NEXT_PUBLIC_API_URL` bypasses the proxy.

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
