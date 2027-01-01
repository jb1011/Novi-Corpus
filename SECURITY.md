# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through
GitHub: the **Security** tab of this repository, then **Report a vulnerability**.

If you find a secret (a key, token or password) in this repository or its history, report it
the same way and do not post it anywhere.

## How we keep secrets out of the repo

This repository is public. The rules below apply to people and to AI coding tools alike.

- **Real values never go in git.** They live in 1Password (the `op run` templates such as
  `back/hedera-client/.env.tpl` hold references only) or in the host's environment settings
  (Vercel, the backend box). Local `.env` files are ignored by git and by the AI tools.
- **`.env.example` files list names only**: `back/.env.example` (Foundry scripts),
  `back/backend/.env.example` (backend) and `interface/.env.example` (website). Add every new
  variable there, without its value. `NEXT_PUBLIC_*` values are public by design.
- **AI coding tools are fenced off from secrets.** `.cursorignore` and `.cursorindexingignore`
  keep env files, keys, keystores and secret folders out of Cursor. `.claude/settings.json`
  stops Claude Code reading them and makes it ask before `curl`, `wget` and `git push`.
  `CLAUDE.md` and `.cursor/rules/secrets.mdc` tell both tools never to print, log or commit a
  secret. Start Claude Code from the repo root so its settings apply.
- **Secret scanning.** The `Secret scan` workflow runs gitleaks on every push and pull request
  and fails when new commits add a secret. Set up the same check locally, once per machine:

  ```bash
  pipx install pre-commit   # or: brew install pre-commit
  pre-commit install
  ```

  To scan by hand: `gitleaks git . --config .gitleaks.toml --redact`.
  A few fake values in the test suite are reported by a full-tree scan; they are not secrets.
- **Deployer and treasury keys never sit on a dev laptop.** Mainnet deployments and treasury
  operations are signed with a hardware wallet or through a multisig. `PRIVATE_KEY` in
  `back/.env.example` is for anvil and throwaway testnet keys only.
- **Tests use fake values only**: anvil's published dev accounts and obviously fake strings.

## If a secret leaks

1. Rotate it first, at the provider. Deleting the file or rewriting history does not help once
   it has been pushed to a public repo.
2. Then tell the team privately, say where it was, and check the provider's logs for misuse.
3. Only after rotation, clean it out of the current files.
