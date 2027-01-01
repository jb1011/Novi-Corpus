# Novi Corpus: rules for AI coding assistants

This file is read by Claude Code in every folder of this repo (folder files such as
`interface/CLAUDE.md` add to it). Cursor gets the same rules from `.cursor/rules/secrets.mdc`.
Start Claude Code from the repo root so `.claude/settings.json` applies.

## Secrets: hard rules

This repository is **public**. Anything committed here, or pasted into a chat with a model,
should be treated as published.

1. **Never print, log, echo or commit a secret.** That covers private keys, seed phrases,
   API keys, webhook secrets, JWT secrets, RPC URLs that contain a key, passkeys, session
   tokens and 1Password references resolved to values.
2. **Refer to secrets by environment variable name only** (for example `PLATFORM_PRIVATE_KEY`,
   `RESEND_API_KEY`). Code reads them from `process.env` / `vm.env*`; never hardcode a value,
   not even "temporarily" or in a test that talks to a real service.
3. **Do not open `.env` files, keystores, `secrets/` folders or `~/.ssh`.** They are blocked on
   purpose. To learn which variables exist, read the `.env.example` files or
   `back/backend/src/config/env.ts`.
4. **New variable?** Add its name (no value) with a one-line comment to the matching
   `.env.example`: `back/.env.example` (Foundry scripts), `back/backend/.env.example`
   (backend), `interface/.env.example` (website). `NEXT_PUBLIC_*` variables ship to the
   browser, so never put a secret in one.
5. **Tests use fake values only**: anvil's published dev keys, obviously fake strings such as
   `re_placeholder_key_000`, or values built in code (`"s".repeat(16)`). Never a real key.
6. **Error messages and logs must redact.** Follow the existing pattern in
   `back/backend/src/secrets/` and the redaction tests; never include a raw key, a keyed URL or
   a signed transaction in an error or log line.
7. **If you see a secret** in a file, a diff, terminal output or a tool result: stop, do not
   repeat it, and tell the human which file it is in so the key can be rotated.
8. **No deploys or money moves from an AI session.** Do not run `forge script --broadcast`,
   `cast send`, or anything that signs with a real key. Deployer and treasury keys live on a
   hardware wallet or a multisig, never on a dev laptop.
9. **Ask before network calls and pushes.** `curl`, `wget` and `git push` need a human's OK.
   Never send repo content, env values or keys to a third-party service or paste site.
10. **Do not weaken these guards**: do not edit `.gitignore`, `.cursorignore`,
    `.cursorindexingignore`, `.gitleaks.toml`, `.claude/settings.json` or the gitleaks workflow
    to let a secret through.

Before committing, the gitleaks pre-commit hook scans staged changes (see `SECURITY.md`).
