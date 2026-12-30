---
title: "Legal-body statements"
description: "The signed statement about an agent's legal body: how to ask for it and how to verify it."
section: "minimal-novi"
register: "technical"
reviewed: 2026-12-04
network: arc-testnet
---

<!-- Sources: PR #158 (the statement reference), updated in place per design 7.1: the DAO wording of 2.1 and decision 1 (8), repo links to jb1011/Novi-Corpus, the entityType note (2.1 fact 5), "Attestors: listed at mainnet go-live". Split into check/ and developers/ pages at step 2 (design 3.2). -->

Anyone can ask, with no account, whether an agent has a Novi legal body and what Novi states about it. The answer carries a statement built from chain reads made when it was signed, and signed by Novi's attestation key, so you can check it yourself instead of trusting the connection it came over.

This page covers legal bodies created by Novi's legal-body factory for an ERC-8004 agent whose owner declared a company they already own: a Wyoming LLC or a Wyoming DAO LLC. The examples come from Arc testnet.

## What a statement says

A statement is about one legal body, one agent and one moment. It says:

* which legal body Novi's factory created, for which agent, in which identity registry, on which chain, and who owned the agent's identity when the body was created;
* whether the agent's identity points at that body now (`bindingState`);
* the agent's wallet, as the identity registry returns it, and whether that wallet, or that owner, holds contract code;
* the company behind the body, once a Novi operator has checked it against the Wyoming registry: its name, its filing number, its formation date, and what an operator saw of its annual reports;
* the hash of the operating agreement frozen when the body was created;
* whether a real person stands behind the guardian's account (`guardianHumanVerified`);
* `standing`: what Novi states about the legal body as a whole.

Every chain fact in a statement is read at one block, `observedAtBlock`, which was no more than two minutes old when it was read. A statement expires 300 seconds after it is issued.

It does not say:

* who owns or manages the company, who its registered agent is, or its EIN;
* anything about money the agent holds, or limits on its spending;
* anything about what the agent does, or how well;
* that the company is current with the state of Wyoming. An annual report counts as filed only when a Novi operator saw it on the registry.

It does not name the guardian: `identityOwnerAtCreation` is the identity's owner as the chain records it, which may be the guardian's own wallet.

## Standing

| Value | Meaning |
| --- | --- |
| `active` | Every fact holds: the body is active on chain, the agent's identity points at it, the agreement hash on chain is the frozen one, a Novi operator's check of the company passed (on a sandbox deployment the check is automatic; see the sandbox note below), the legal body is paid for, nothing is revoked, and no annual report is more than 60 days past due without a recorded filing. |
| `pending` | Something to establish is still missing: the operator's check of the company has not passed (or must be made again), or the legal body is not paid for yet. |
| `unknown` | Novi cannot state `active` from what it holds: the agreement hash on chain differs from the frozen one, there is no formation date to count annual reports from, or a report is more than 60 days past due with no filing recorded. |
| `inactive` | A recorded fact says no: the body is winding down or dissolved, the agent's identity no longer points at it or changed hands, or Novi has revoked it. |

When several apply, `inactive` comes before `pending`, and `pending` before `unknown`. Missing evidence never reads `inactive`.

An answer whose chain read failed also says `unknown`, with no statement at all: see the answers below.

## Funds

A body can hold stray funds, because it accepts native value and any ERC-20 token. The guardian recovers them by initiating a dissolution, sweeping to an address of their choice once the window has passed, and then cancelling. The statement reads `inactive` during the window. A cancelled dissolution returns the body to Active and the statement to `active` on the next read.

## Asking

Both routes are public: no account, no key, and any web page may call them (CORS `*`). They are served by the API of a Novi deployment.

### By agent

```text
GET /legal-bodies/by-agent/<agentId>
```

`agentId` is the agent's ERC-8004 token id in decimal: at most 78 digits, no leading zero, at most 2^256 - 1. Each answer below is a 200.

No legal body Novi states for this agent:

```json
{ "agentId": "42", "legalBody": false, "standing": null, "checkedAt": "2026-10-08T15:00:00.000Z" }
```

A statement, whatever its standing:

```json
{
  "agentId": "42",
  "legalBody": true,
  "standing": "active",
  "publicId": "…",
  "network": "testnet",
  "links": {
    "transparency": "https://…/transparency",
    "statement": "https://…/legal-bodies/by-agent/42"
  },
  "checkedAt": "2026-10-08T15:00:00.000Z",
  "bodyCode": { "kind": "versioned", "version": 1, "implementation": "0x…", "pendingUpgrade": null },
  "statement": { "domain": { … }, "primaryType": "LegalBodyStatement", "message": { … }, "attestor": "0x…", "signature": "0x…" }
}
```

No statement could be made just now, because the chain could not be read:

```json
{
  "agentId": "42",
  "legalBody": true,
  "standing": "unknown",
  "publicId": null,
  "network": "testnet",
  "links": { "transparency": "https://…/transparency" },
  "checkedAt": "2026-10-08T15:00:00.000Z",
  "statement": null
}
```

`standing` is the statement's own. `checkedAt` is when the answer was made. A body the agent's identity no longer points at is still answered, as `inactive`, from the last time it was linked.

#### The body's code

`bodyCode` says which code the legal body runs, read at the same block as the statement. It is served beside the statement, not inside it: it is not signed until a later statement version signs it. Check it against the factory directly, at the statement's `observedAtBlock`, with `versionOf(body)`, `versionInfo(version)` and `pendingUpgrade(body)`.

* `{ "kind": "fixed" }`: a body of a factory that keeps no list of versions. Its code is fixed and nothing can replace it.
* `{ "kind": "versioned", … }`: the body keeps its address and runs `version`, whose code is at `implementation`. Novi Corpus publishes versions of the code in the factory, and cannot move a legal body to one. Only the body's guardian can, by signing an upgrade to a later version, which can be carried out only once the body's delay has passed. Withdrawn versions cannot be scheduled or carried out.

Before it states a `versioned` body, the service reads the body itself at the same block, not only the factory's record of it: its runtime code must be the standard ERC-1967 proxy (OpenZeppelin's `ERC1967Proxy` v5.1.0, as the factory deploys it; the bytes the service expects, one entry for each compiler a factory was built with, are in `back/backend/src/adapters/arc/legalBodyProxyCode.ts`), and its implementation slot (`0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc`) must hold the `implementation` of the version the factory records. You can repeat both reads with `eth_getCode` and `eth_getStorageAt` at `observedAtBlock`. Compare the code without its last bytes: compiled code ends with a hash of the build's settings, and its final two bytes give that trailer's length. If either read differs, no statement is made about the body: the answer is the unknown one (`standing: "unknown"`, `statement: null`), the same answer as when a read fails.

`pendingUpgrade` is `null` when no upgrade is recorded for the body. Otherwise it gives the `version` the guardian signed for, its `implementation`, `executableAt` and `lapsesAt` (Unix seconds, both included in the window), and its `state` at the statement's block:

| `state` | Meaning |
|---|---|
| `waiting` | The body's delay has not passed yet. The upgrade cannot be carried out. |
| `executable` | The delay has passed, the window is open and the version is not withdrawn: anyone can send the upgrade. The factory still refuses it if the code at the version's address no longer has the hash recorded when the version was published (`VersionCodeChanged`), or if the version's migration does not leave the body on that version (`MigrationNumberMismatch`), or if the migration itself reverts, with its own error. |
| `lapsed` | The window passed without the upgrade being carried out. It can no longer be, and the guardian must sign again. |
| `withdrawn` | The version was withdrawn after the upgrade was signed. It can no longer be carried out. |

A recorded upgrade changes nothing in the body until it is carried out, so it does not move `standing`.

### By address

```text
GET /legal-bodies/<address>
```

`address` is all lower case or EIP-55. For a legal body on this page, the address is the agent's wallet or the legal body's own address. The agent's wallet is the wallet the identity registry returns for the agent, read when you ask, and again at the block the statement is read at. The legal body's own address is the statement's `legalBody`: it leads to that statement while the agent's statement is about that legal body, so the address of a legal body the agent has replaced answers `legalBody: false`. An answer found by the legal body's own address carries `treasury: null`: the treasury block is always about the address asked. The same route also answers for agents onboarded with a Novi treasury; those answers carry no statement. [The AgentKit integration guide](https://github.com/jb1011/Novi-Corpus/blob/main/back/docs/integrations/agentkit-legal-body-check.md), in Novi's public repository, describes them: it shows a seller on World's AgentKit how to ask, in one call, whether a verified human vouches for an address and whether a Novi legal body stands behind it, and gives every answer of this route.

No legal body Novi states for this address:

```json
{ "address": "0x…", "legalBody": false, "standing": null, "checkedAt": "2026-10-08T15:00:00.000Z" }
```

A statement, whatever its standing:

```json
{
  "address": "0x…",
  "legalBody": true,
  "standing": "active",
  "agentId": "42",
  "publicId": "…",
  "name": "Example Holdings LLC",
  "network": "testnet",
  "links": {
    "transparency": "https://…/transparency",
    "metadata": null,
    "statement": "https://…/legal-bodies/by-agent/42"
  },
  "formation": null,
  "checkedAt": "2026-10-08T15:00:00.000Z",
  "statement": { … }
}
```

No statement could be made just now:

```json
{
  "address": "0x…",
  "legalBody": true,
  "standing": "unknown",
  "agentId": null,
  "publicId": null,
  "name": "",
  "network": "testnet",
  "links": { "transparency": "https://…/transparency", "metadata": null },
  "formation": null,
  "checkedAt": "2026-10-08T15:00:00.000Z",
  "statement": null
}
```

`name` is the statement's `legalName`, so it is empty unless the statement may show it. `links.metadata` and `formation` are always `null` here.

When more than one agent with a legal body has this address as its wallet, the answer prefers a statement that reads `active`.

A wallet that is not the identity's owner is found by address only once a statement has been made for that agent with that wallet, for example by a request by agent. If you know the agent id, ask by agent.

### Not a yes

`legalBody: true` with `statement: null` is not a yes, on either route. It says only that Novi holds a record that may be a legal body for this agent or address, which the chain could not confirm just now. Ask again later.

### Other answers

| Status | Body | When |
| --- | --- | --- |
| 400 | `{ "error": "validation_error", "message": "…" }` | The agent id or the address is malformed. The message says what is expected. |
| 429 | `{ "error": "rate_limited", "message": "try again in a few seconds" }` | Too many requests: slow down. |
| 503 | `{ "error": "unavailable", "message": "could not check right now; try again shortly" }` | Novi's own database could not be read or written. A chain that cannot be read is never a 503: it is the `unknown` with `statement: null` above. |
| 404 | any | This deployment does not serve the route: by agent, it signs no statements; by address, it runs no lookup. |

Treat each of them as no answer: never as a no, and never as a yes.

Both routes share the same rate limits, one per client and one for all callers together. An answer served from memory (below) costs nothing.

### Freshness

* A 200 with a statement, whatever its standing (a statement that reads `unknown` included), and a 200 with `legalBody: false`, are remembered for 15 seconds. Within those 15 seconds you get the same answer, with the same statement and signature, unless the Guardian narrows or revokes the legal body's grant meanwhile: an answer made before that is never served again.
* Such an answer carries `Cache-Control: public, max-age=15`, except one whose `charter` reads `published`, `not_published` or `unavailable`, which carries `Cache-Control: no-store`, so no cache between you and Novi keeps it. See [When the Guardian narrows or revokes a grant](#when-the-guardian-narrows-or-revokes-a-grant).
* The `unknown` with `statement: null` is never remembered and carries `Cache-Control: no-store`: the next request reads the chain again. The 400, the 429 and the 503 carry `no-store` too.
* A statement lives 300 seconds: `expiresAt = issuedAt + 300`.
* A narrowing or a revocation of a grant by the Guardian shows in Novi's answers from the second it is written. Any other change, such as Novi revoking a legal body, shows within 15 seconds, and a cache between you and Novi can hold an earlier answer that carried `public, max-age=15` for up to 15 seconds more. A statement signed before a change still verifies until it expires, so check `expiresAt`, and ask again when you need the current answer.

### The transparency list

On a deployment that serves statements, the API's `GET /transparency` also lists, under `legalBodies`, each linked legal body whose statement would read `active`, with its name, its filing number and `links.statement`. `stats.legalBodies` counts them. A body whose own code fails the check described under [The body's code](#the-bodys-code) has no statement, so it is not listed either. When the chain could not be read, that check included, the list is empty and `legalBodiesAvailable` is `false`. The list is not signed and can be up to about half a minute old; a body linked moments ago is listed once the binding check has recorded the link. Follow `links.statement` for a signed, current answer.

## The Charter and its grant

Each answer with a statement, on either route, also carries `charter`, after the statement. It is **not signed**: it says where the Legal Body Charter of the stated legal body stands in this record. It is read from the statement's own facts, at the statement's moment, with no chain read of its own. Beside `statement: null`, `charter` is `null`. An answer that carries a `statement` key and no `charter` key comes from a deployment that serves no Charter record.

### Where the Charter stands

The legal body was not created under a Charter: its agreement sets out no grant.

```json
"charter": { "status": "no_charter", "asOf": …, "note": "…" }
```

The legal body has a Charter, and this record does not show it now:

```json
"charter": { "status": "not_published", "asOf": …, "firstPublishedAt": …, "note": "…" }
```

The Charter names the company, so its text is shown only while the statement beside it shows the company's `legalName`. `firstPublishedAt` is when this record first showed the text, or `null` if it never did; `note` says which. A statement that reads `inactive` shows no `legalName` (its binding is `broken`, or it is revoked), so beside it a Charter is not shown: for a legal body that has a Charter the block reads `not_published` (or `unavailable`), never a grant with a state.

This record cannot show the Charter right now: something it holds for this legal body could not be read, or no longer checks. The statement beside it is served as before.

```json
"charter": { "status": "unavailable", "asOf": …, "note": "…" }
```

This record shows the Charter:

```json
"charter": {
  "status": "published",
  "asOf": …,
  "publishedAt": …,
  "legalBodyCreatedAt": …,
  "text": { "id": "…", "version": "…", "status": "…", "manifestHash": "0x…", "url": "https://…/legal-bodies/by-agent/…/charter" },
  "grants": [
    {
      "number": …,
      "version": …,
      "digest": "0x…",
      "wording": "…",
      "state": "in_force",
      "stateNote": null,
      "publishedAt": …,
      "choices": { … },
      "limits": { "acts.provideServices": "declared", …, "endsOn": "declared" },
      "limitsNote": "…",
      "canonical": "…",
      "scheduleA": "…",
      "revokedAt": null,
      "change": null,
      "history": [],
      "revocation": null,
      "versionNote": null
    }
  ],
  "agentKey": { "state": "separate", "address": "0x…", "readAtBlock": "…", "note": null },
  "guardianWallet": "0x…",
  "actForm": { "status": "published", "form": "novi.agent-act/1", "url": "https://…/legal-bodies/act-form/1", "record": "https://…/legal-bodies/by-agent/…", "note": "…" }
}
```

`legalBodyCreatedAt` is when the legal body was created, in unix seconds. `text.id`, `text.version` and `text.status` are the manifest's `terms.textId`, `terms.textVersion` and `terms.textStatus`. `text.manifestHash` is the hash frozen when the legal body was created, the statement's `oaManifestHash`, and `text.url` is where the text is served: see [How to check the text](#how-to-check-the-text).

### What you may rely on

* A grant reads `in_force` only while the statement beside it reads `active`, only until its last day is over, and only until the Guardian revokes it.
* The grant is shown as it stands: its top-level values are those of its current version, the last the Guardian narrowed it to, or the grant as adopted. See [When the Guardian narrows or revokes a grant](#when-the-guardian-narrows-or-revokes-a-grant).
* A grant's `state` does not look at `agentKey`: read both. While `agentKey.state` is not `separate`, the block gives no address to check an agent's signature against, and `agentKey.note` says what follows.
* `asOf` is the statement's `issuedAt`, as a number of unix seconds.
* `publishedAt` is when this record first showed this text, in unix seconds. It does not move: every later answer gives the same time, also after a while in which the text was not shown.
* Read a `status` or a `state` you do not know as not in force.

### The grant

`grants` is a list, and this record serves one grant in it. Its top-level keys describe the grant's current version: version 1, as adopted, until the Guardian narrows it.

| Key | What it holds |
| --- | --- |
| `number`, `version` | The grant's number and the current version's number. |
| `digest` | keccak256 of `canonical`. |
| `wording` | The id of the wording its Schedule A is written in. |
| `state`, `stateNote` | `state` is one of the four below. `stateNote` is `null` for `in_force`, and a sentence otherwise. |
| `publishedAt` | When this record first showed this version: for version 1, the block's `publishedAt`; for a later version, the later of the block's `publishedAt` and the time of the narrowing that made it. |
| `choices` | The grant's choices, as `canonical` holds them. `choices.endsOn` is the grant's last day (UTC, `YYYY-MM-DD`), or `null`. |
| `limits`, `limitsNote` | See [Every limit is declared](#every-limit-is-declared). |
| `canonical` | The grant in RFC 8785 JSON: the text `digest` is taken over. |
| `scheduleA` | This version's Schedule A, word for word. For version 1 it is the one the text of the Charter holds. |
| `revokedAt` | When the Guardian revoked the grant, in unix seconds, or `null`. |
| `change` | The narrowing that made the current version, with the Guardian's signature, or `null` for version 1. |
| `history` | The earlier versions, oldest first, each with the time it stopped applying; `[]` for a grant never narrowed. |
| `revocation` | The Guardian's revocation, with its signature, or `null`. |
| `versionNote` | `null` for version 1, and a sentence for a narrowed version. |

The last five are described in [When the Guardian narrows or revokes a grant](#when-the-guardian-narrows-or-revokes-a-grant).

| `state` | When |
| --- | --- |
| `revoked` | The Guardian revoked the grant, whatever its last day and whatever the standing. |
| `in_force` | The grant is not revoked, the statement beside it reads `active`, and the grant's last day is not over. |
| `standing_not_active` | The grant is not revoked, the statement's `standing` is not `active`, and the grant's last day is not over. |
| `ended` | The grant is not revoked, and its last day (`choices.endsOn`, UTC) is over, whatever the standing. A grant whose `endsOn` is `null` never reads `ended`. |

### Every limit is declared

`limits` holds one key for each line of the grant, in this order: `acts.<name>` for each of the seven keys of `choices.acts`, `heavyActs.<name>` for each of the four keys of `choices.heavyActs`, then `counterparties` and `endsOn`. Every value is `"declared"`, the only value a limit takes. `limitsNote` is served as:

> Every limit in this grant is declared (section 5.5): nothing of Novi Corpus's stops the agent from exceeding it.

### The agent's key

`agentKey` is read from the statement's `agentWallet`, and `readAtBlock` is the statement's `observedAtBlock`. `agentKey.address` is given only when the identity registry names a wallet for the agent that is not the Guardian's:

| `state` | `address` | When |
| --- | --- | --- |
| `separate` | the wallet | The registry names a wallet that is neither the zero address nor the Guardian Wallet. |
| `none` | `null` | The registry names no wallet for the agent. |
| `same_as_guardian` | `null` | The wallet the registry names is the Guardian Wallet, in any letter case. |

`note` is `null` for `separate`, and a sentence otherwise.

`guardianWallet` is the Guardian Wallet of the legal body, in EIP-55 form: the wallet section 2 of the Charter's text names ("through the wallet 0x… (the "Guardian Wallet")"). To hold it to the chain, check the text (see [How to check the text](#how-to-check-the-text)): the `guardian` of a manifest that hashes to the statement's `oaManifestHash` is that wallet, compared in any letter case.

### The form of an agent's act

`actForm` names the form an agent signs an act in, under sections 5.4 and 5.6 of the Charter. Its five keys:

| Key | What it holds |
| --- | --- |
| `status` | `published`: a block that shows a Charter always names the form. Whether an act can be made now is read in `agentKey` and in the grant's `state`. |
| `form` | `novi.agent-act/1`, the form's name. |
| `url` | Where the form is published: `GET /legal-bodies/act-form/1` on the same API. |
| `record` | What an act of this agent states as its `record`: the address of this agent's lookup by agent, on both lookups. |
| `note` | The sentence below. |

`note` is served as:

> The form of an agent's signed act (sections 5.4 and 5.6 of the Charter) is published at the address in this block. This record keeps no list of the acts an agent signs and checks none of them: a counterparty checks an act against this record itself.

The form, how an agent makes an act in it and how to check one are on [An agent's signed act](/identity/agent-act/).

### How to check the text

While the block reads `published`, the text of the Charter is served at its `text.url`, as the two files this record stores for it:

```text
GET /legal-bodies/by-agent/<agentId>/charter
```

```json
{
  "agentId": "…",
  "publicId": "…",
  "asOf": …,
  "publishedAt": …,
  "manifestHash": "0x…",
  "manifest": "…",
  "termsDoc": "…",
  "textId": "…",
  "textVersion": "…",
  "textStatus": "…",
  "notice": "…",
  "grantNote": null
}
```

`asOf` and `publishedAt` are the block's. `textId`, `textVersion` and `textStatus` are its `text.id`, `text.version` and `text.status`. `notice` is the first line of `termsDoc` that starts with `Notice: ` before its first section, or `null`. `grantNote` is `null` while the grant has never been narrowed or revoked, and a sentence after: see [The text after a change](#the-text-after-a-change). Each request is answered from a statement made for it, so this route serves the text exactly when a fresh answer of the lookup by agent carries a `published` block.

Hashes are keccak256 over the UTF-8 bytes of the served string, with nothing added or trimmed (`manifest` ends with a newline). With viem: `keccak256(stringToBytes(text))`.

1. Verify the statement (see [How to verify](#how-to-verify)) and read its `message.oaManifestHash`.
2. `GET /legal-bodies/by-agent/<agentId>/charter`.
3. The hash of `manifest` must equal `oaManifestHash`. Hash it yourself: never take the answer's `manifestHash` on trust.
4. `manifest` is JSON: its `terms.hash` must equal the hash of `termsDoc`. The Schedule A of `termsDoc` holds the Schedule A of version 1 of the grant, word for word (in the block, the grant's `scheduleA` while it has one version, else `history[0].scheduleA`), and with it that version's `digest`, which is the hash of its `canonical`.

Only a text that passes all four is the one the signed statement commits to, with the grant as adopted. A narrowing or a revocation never changes the text: the block shows the grant as it stands.

| Status | Body | When |
| --- | --- | --- |
| 400 | `{ "error": "validation_error", "message": "…" }` | The agent id is malformed: the same answer as the lookup by agent. |
| 404 | `{ "error": "not_published", "message": "This record publishes no Charter for this agent at this time." }` | No legal body Novi states for this agent, or its `charter` does not read `published`. One body for both. |
| 404 | any | This deployment does not serve the route. |
| 429 | `{ "error": "rate_limited", "message": "try again in a few seconds" }` | Too many requests: slow down. This route shares the lookups' rate limits and remembers no answer, so every request counts. |
| 503 | `{ "error": "unavailable", "message": "could not check right now; try again shortly" }` | Novi's own database could not be read or written, or the chain could not be read (where the lookup by agent answers `unknown` with `statement: null`). |

Where a deployment serves this route, every answer carries `Cache-Control: no-store`: the text never changes, but `grantNote` says whether the Guardian has changed the grant, and no cache between you and Novi may keep an answer older than a change.

## When the Guardian narrows or revokes a grant

Section 5.8 of the Charter lets the Guardian narrow a grant or revoke it at any time, with one signature of the Guardian Wallet. A narrowing lowers an amount, moves an act to a stricter setting, stops a kind of act, restricts the counterparties or brings the last day forward. Novi takes a change once the legal body is created, and takes a narrowing only when no line of the grant allows more than before and at least one allows less: a change that narrows one line and widens another is refused as a whole. A revoked grant takes no further change. A grant has at most 50 versions: after 49 narrowings it can still be revoked.

A change is written once, and nothing written before it is edited: the grant as adopted, the adopted text and the hash the statement signs stay as they are. The signed statement does not change either. The grant as it stands is in the `charter` block, which Novi does not sign; each change in it carries the Guardian Wallet's own signature, which you can check from the answer alone.

### What the block shows

A grant the Guardian narrowed once, then revoked:

```json
{
  "number": 1,
  "version": 2,
  "digest": "0x…",
  "wording": "…",
  "state": "revoked",
  "stateNote": "…",
  "publishedAt": …,
  "choices": { … },
  "limits": { … },
  "limitsNote": "…",
  "canonical": "…",
  "scheduleA": "…",
  "revokedAt": …,
  "change": { "kind": "narrowed", "statement": "…", "at": …, "issuedAt": …, "guardian": "0x…", "signedDigest": "0x…", "signature": "0x…" },
  "history": [
    { "version": 1, "digest": "0x…", "choices": { … }, "canonical": "…", "scheduleA": "…", "publishedAt": …, "until": …, "change": null }
  ],
  "revocation": { "kind": "revoked", "statement": "…", "at": …, "issuedAt": …, "guardian": "0x…", "signedDigest": "0x…", "signature": "0x…" },
  "versionNote": "…"
}
```

* The top-level values are the current version's: the last version the Guardian narrowed the grant to, or version 1. A version's `scheduleA` starts with its number and its digest ("Grant 1, version 2. Digest 0x…").
* `change` is the narrowing that made the current version, and `null` for version 1.
* `versionNote` is `null` for version 1. For a narrowed version it reads:

  > This is the grant as the Guardian last narrowed it. Earlier versions are listed with the time each one stopped applying (section 5.8 of the Charter).

* `history` lists the earlier versions, oldest first, and is `[]` for a grant never narrowed. Each holds its `version`, `digest`, `choices`, `canonical` and `scheduleA`; `publishedAt`, when this record first showed it; `until`, when it stopped applying, the time of the narrowing that replaced it; and `change`, the narrowing that made it, `null` for version 1.
* `revocation` is the Guardian's revocation, or `null`, and `revokedAt` its time.

Each change, the `change` of a version or the `revocation`, holds:

| Key | What it holds |
| --- | --- |
| `kind` | `narrowed` or `revoked`. |
| `statement` | The words the Guardian signed: see [What the Guardian signs](#what-the-guardian-signs). |
| `at` | When Novi wrote the change, in unix seconds. The change takes effect from that second. |
| `issuedAt` | When the message the Guardian signed was issued, in unix seconds. |
| `guardian` | The Guardian Wallet that signed, in EIP-55 form. |
| `signedDigest` | The EIP-712 digest the signature covers. |
| `signature` | The Guardian Wallet's signature, 65 bytes. |

### A revoked grant

`state: "revoked"` says the Guardian revoked the grant. It comes before every other state: a revoked grant reads `revoked` whatever its last day and whatever the standing. `revokedAt` is the second the revocation was written, the time its `stateNote` refers to:

> The Guardian revoked this grant. It gives the agent no authority from the time shown (section 5.8 of the Charter).

The top-level values of a revoked grant are those of the version that was revoked: they say what the grant was, not what is in force. A revoked grant takes no further narrowing, and no later version of it is shown.

### When a change shows

* A change takes effect the second Novi writes it: its `at`, and for a revocation `revokedAt`.
* From that second, every answer of the two lookups shows it. Novi replays a remembered answer about a legal body only when that answer was made in a later second than the last change of the legal body's grant; otherwise it makes the answer again. An answer whose `charter` reads `published`, `not_published` or `unavailable` carries `Cache-Control: no-store`, so no cache between you and Novi keeps an older one.
* A version's `publishedAt` is when this record first showed it: for version 1, the block's `publishedAt`; for a later version, the later of the `at` of the narrowing that made it and the block's `publishedAt`. An earlier version's `until` is the `at` of the narrowing that replaced it.
* Novi takes a change whether or not the record shows the text at that time. While the block does not read `published`, nothing of the grant is shown, changed or not, and the change shows when the block next reads `published`. A narrowing written before this record first showed the text gives version 1 a `publishedAt` later than its `until`: both are served as they were written.

### The text after a change

The text door serves the adopted text, which never changes: its Schedule A is version 1 of the grant. Once the Guardian has narrowed or revoked the grant, the door's `grantNote` reads:

> Schedule A in this text is the grant as adopted. The Guardian has since narrowed or revoked it: the lookup of this agent shows the grant as it stands now (section 5.8 of the Charter).

### What the Guardian signs

A change is one EIP-712 signature of the Guardian Wallet, by its key: 65 bytes, checked with plain ECDSA. Novi builds the message itself, from the grant it holds and, for a narrowing, the new choices, and never takes a message from a client; the Guardian signs it as served. The domain:

```text
{ name: "Novi Corpus Grant Change", version: "1", chainId, verifyingContract: <the factory> }
```

`chainId` is the chain the legal body is on, the statement's `chainId`, and `verifyingContract` is the legal-body factory, the statement's `factory`, so a change signed for one deployment checks on no other. No contract reads these signatures.

A narrowing is a `GrantNarrowing`, a revocation a `GrantRevocation`:

```text
GrantNarrowing(string statement,address legalBody,string publicId,uint256 grantNumber,uint256 fromVersion,bytes32 fromDigest,uint256 toVersion,bytes32 toDigest,address guardian,uint256 issuedAt)
GrantRevocation(string statement,address legalBody,string publicId,uint256 grantNumber,uint256 fromVersion,bytes32 fromDigest,address guardian,uint256 issuedAt)
```

A message names the version it changes and that version's digest, and a version is changed once, so a message is applied once. The wallet shows digests, not the grant's words: the words of every version are in the block, and each version's `canonical` hashes to the digest a message names.

`statement` holds the fixed words of its kind. A narrowing:

> As the Guardian, I narrow the grant named in this message to the version named in this message, under section 5.8 of the Legal Body Charter of the Legal Body named in this message. I understand that the narrowing takes effect when Novi Corpus publishes it in its record, that it does not undo an act that was within the grant when it was made, and that widening the grant again is an amendment of the Charter under section 5.3(b).

A revocation:

> As the Guardian, I revoke the grant named in this message, under section 5.8 of the Legal Body Charter of the Legal Body named in this message. I understand that the revocation takes effect when Novi Corpus publishes it in its record, that it does not undo an act that was within the grant when it was made, and that giving the agent authority again is an amendment of the Charter under section 5.3(b).

### How to check a change

From the public answer alone, by agent or by address:

1. Verify the statement (see [How to verify](#how-to-verify)) and check the text (see [How to check the text](#how-to-check-the-text)). Keep the statement's `message.chainId`, `message.factory` and `message.legalBody`, and the answer's `publicId`.
2. For each version, the grant's top level and each element of `history`, keccak256 of the UTF-8 bytes of `canonical` is its `digest`.
3. Rebuild the message of each change. The narrowing that made version v is the `change` of version v, and it changed version v - 1, the version before it. The revocation changed the current version, the grant's top level.

   | Field | `GrantNarrowing`: the `change` of version v | `GrantRevocation`: the `revocation` |
   | --- | --- | --- |
   | `statement` | the change's `statement` | the revocation's `statement` |
   | `legalBody` | the statement's `message.legalBody` | the same |
   | `publicId` | the answer's `publicId` | the same |
   | `grantNumber` | the grant's `number` | the same |
   | `fromVersion` | v - 1 | the grant's `version` |
   | `fromDigest` | the `digest` of version v - 1 | the grant's `digest` |
   | `toVersion` | v | (no such field) |
   | `toDigest` | the `digest` of version v | (no such field) |
   | `guardian` | the change's `guardian` | the revocation's `guardian` |
   | `issuedAt` | the change's `issuedAt` | the revocation's `issuedAt` |

4. The EIP-712 digest of that message, under the domain above with your chain id and the factory you pin, is the change's `signedDigest`. Compute it yourself: never take `signedDigest` on trust.
5. The address recovered from `signature` over that digest, with plain ECDSA, is the change's `guardian`, and is the Guardian Wallet that section 2 of the Charter's text names ("through the wallet 0x… (the "Guardian Wallet")"), compared in any letter case.
6. `kind` is `narrowed` for the `change` of a version, and `revoked` for the `revocation`.

Only a change that passes all six was signed by the Guardian Wallet. Novi makes the same checks at every read of the grant, and checks as well that each version narrows the one before (no line allows more, and at least one allows less): a grant whose versions or changes do not check is never shown, and the block reads `unavailable` instead.

With viem:

```ts
import {
  type Address,
  type Hex,
  hashTypedData,
  isAddressEqual,
  keccak256,
  recoverAddress,
  stringToBytes,
} from "viem";

/** The fields of a type string above, in order: what viem hashes. */
const fieldsOf = (type: string) =>
  type
    .slice(type.indexOf("(") + 1, -1)
    .split(",")
    .map((field) => {
      const [kind, name] = field.split(" ") as [string, string];
      return { name, type: kind };
    });
const NARROWING = fieldsOf(
  "GrantNarrowing(string statement,address legalBody,string publicId,uint256 grantNumber,uint256 fromVersion,bytes32 fromDigest,uint256 toVersion,bytes32 toDigest,address guardian,uint256 issuedAt)",
);
const REVOCATION = fieldsOf(
  "GrantRevocation(string statement,address legalBody,string publicId,uint256 grantNumber,uint256 fromVersion,bytes32 fromDigest,address guardian,uint256 issuedAt)",
);

interface Change {
  kind: string;
  statement: string;
  issuedAt: number;
  guardian: Address;
  signedDigest: Hex;
  signature: Hex;
}
interface Version {
  version: number;
  digest: Hex;
  canonical: string;
  change: Change | null;
}
interface PublishedGrant extends Version {
  number: number;
  history: Version[];
  revocation: Change | null;
}

/** True only when every version of `grant` hashes to its digest and every change of it was signed
 *  by `guardianWallet`, the wallet section 2 of the Charter's text names. `statement` is the
 *  message of a statement you verified; `publicId` is the answer's. */
async function changesCheck(
  grant: PublishedGrant,
  publicId: string,
  statement: { chainId: string; factory: Address; legalBody: Address },
  guardianWallet: Address,
): Promise<boolean> {
  const domain = {
    name: "Novi Corpus Grant Change",
    version: "1",
    chainId: Number(statement.chainId),
    verifyingContract: statement.factory,
  };
  const named = { legalBody: statement.legalBody, publicId, grantNumber: BigInt(grant.number) };
  const signedBy = async (change: Change, kind: string, digest: Hex) => {
    if (change.kind !== kind || digest !== change.signedDigest.toLowerCase()) return false;
    const signer = await recoverAddress({ hash: digest, signature: change.signature });
    return isAddressEqual(signer, change.guardian) && isAddressEqual(signer, guardianWallet);
  };
  try {
    const versions: Version[] = [...grant.history, grant];
    for (const [i, v] of versions.entries())
      if (v.version !== i + 1 || keccak256(stringToBytes(v.canonical)) !== v.digest.toLowerCase())
        return false;
    if (versions[0]?.change !== null) return false;
    for (let i = 1; i < versions.length; i += 1) {
      const from = versions[i - 1] as Version;
      const to = versions[i] as Version;
      if (to.change === null) return false;
      const digest = hashTypedData({
        domain,
        types: { GrantNarrowing: NARROWING },
        primaryType: "GrantNarrowing",
        message: {
          statement: to.change.statement,
          ...named,
          fromVersion: BigInt(from.version),
          fromDigest: from.digest,
          toVersion: BigInt(to.version),
          toDigest: to.digest,
          guardian: to.change.guardian,
          issuedAt: BigInt(to.change.issuedAt),
        },
      });
      if (!(await signedBy(to.change, "narrowed", digest))) return false;
    }
    const revocation = grant.revocation;
    if (revocation === null) return true;
    const digest = hashTypedData({
      domain,
      types: { GrantRevocation: REVOCATION },
      primaryType: "GrantRevocation",
      message: {
        statement: revocation.statement,
        ...named,
        fromVersion: BigInt(grant.version),
        fromDigest: grant.digest,
        guardian: revocation.guardian,
        issuedAt: BigInt(revocation.issuedAt),
      },
    });
    return await signedBy(revocation, "revoked", digest);
  } catch {
    return false;
  }
}
```

## The company's pot

The Guardian of a legal body may keep the company's money in a pot: a Safe wallet whose only owner is the Guardian Wallet, from which the agent's own key can take USDC up to a ceiling in each thirty-day period. The Guardian Wallet creates it and signs every change to it. Novi holds no key to it and none of its money: Novi notes the pot's address when the Guardian declares it, and reads the pot from the chain.

The `pot` key of the two lookups is what that read found, at the statement's own block. It sits beside the signed statement, outside it, and is not signed. It is `null` when no pot is on the record, when the noted address holds no code yet, when what is there is not a Safe of the Guardian's alone, and beside a statement that is not in force.

| `state` | What it says |
| --- | --- |
| `ceiling_read` | The ceiling was read from the chain: `ceilingUnits`, what was taken in the current period (`spentUnits`), when that period ends (`periodEndsAt`, unix seconds) and what the pot holds (`balanceUnits`). Amounts are in millionths of a USDC, as decimal strings. |
| `stopped` | The agent's key cannot take from it: its allowance is switched off. `balanceUnits` says what it holds. |
| `limits_not_read` | The pot is the Guardian's alone and holds something this reading does not read past, or this deployment has not verified the pot's contracts just now. No amount is given. |
| `former` | A pot this legal body declared that is no longer the one on its record. Served only when you ask by that pot's own address. |
| `unavailable` | The chain could not be read just now. Nothing is claimed. |

Every state but `unavailable` carries the pot's `address`, `declaredAt` (when the Guardian declared it) and `birth` (the details its address is computed from).

The periods are fixed, one after the other, from the minute the allowance was last set up: when the pot was created, or when the Guardian set the allowance up again, after a stop or for a new key of the agent. Changing the ceiling starts no new period. What is not taken in a period is not carried over, so around the end of a period the key can take the ceiling just before it ends and the ceiling again just after.

The ceiling is one amount for each period. It does not look at who is paid, at the size of one payment or at the kind of act. It is not the grant: see [Every limit is declared](#every-limit-is-declared).

### The pot and the grant

The grant and the pot are two things. The grant is what the Guardian declares the agent may do. The pot is a wallet on the chain with an allowance for the agent's key.

* A narrowing or a revocation of the grant, and a grant's last day, change nothing on the chain. The pot's allowance runs until the Guardian changes or stops it, from the web app, with the Guardian Wallet. Novi holds no key to the pot and cannot stop it.
* So a lookup can show a grant that reads `revoked` or `ended` beside a pot that reads `ceiling_read`. Read the grant for what the agent may do, and the pot for what its key can still take.
* Once a grant is revoked, its last day has passed, or it allows no buying, paying or engaging of contractors, Novi's own tool prepares no take from the pot for the agent, and the web app sets up no pot for that legal body. The agent's key can still call the allowance contract itself until the Guardian stops the allowance.

## The signed statement

The `statement` of an answer is EIP-712 typed data in JSON, with the signer's address and the signature:

```json
{
  "domain": { "name": "Novi Corpus Attestation", "version": "2", "chainId": 5042002 },
  "primaryType": "LegalBodyStatement",
  "message": {
    "chainId": "5042002",
    "identityRegistry": "0x…",
    "factory": "0x…",
    "legalBody": "0x…",
    "agentId": "42",
    "agentWallet": "0x…",
    "identityOwnerAtCreation": "0x…",
    "bindingState": "linked",
    "identityOwnerIsContract": false,
    "agentWalletIsContract": false,
    "standing": "active",
    "attestationState": "active",
    "jurisdiction": "WY",
    "entityType": "LLC",
    "legalName": "Example Holdings LLC",
    "filingNumber": "TEST-0001",
    "source": "customer",
    "environment": "sandbox",
    "controlVerified": true,
    "existenceCheckedAt": "1790780400",
    "filedAt": "2026-03-10",
    "einIssued": false,
    "filingStatus": "not_yet_due",
    "lastFiledPeriod": "0",
    "lastFiledAt": "",
    "lastFiledConfirmedBy": "",
    "nextDue": "2027-03-01",
    "oaManifestHash": "0x…",
    "oaManifestVersion": "1",
    "guardianHumanVerified": true,
    "observedAtBlock": "31415926",
    "issuedAt": "1791471600",
    "expiresAt": "1791471900"
  },
  "attestor": "0x…",
  "signature": "0x…"
}
```

`attestor` is the address the answer says signed. Never verify against it: take the attestor from ENS (see [How to verify](#how-to-verify)).

The domain, with no `verifyingContract`:

```text
{ name: "Novi Corpus Attestation", version: "2", chainId }
```

`chainId` is the chain the legal body is on. In the JSON `domain` it is a number.

The primary type is `LegalBodyStatement`, one flat struct of 33 fields in this order:

```text
LegalBodyStatement(uint256 chainId,address identityRegistry,address factory,address legalBody,uint256 agentId,address agentWallet,address identityOwnerAtCreation,string bindingState,bool identityOwnerIsContract,bool agentWalletIsContract,string standing,string attestationState,string jurisdiction,string entityType,string legalName,string filingNumber,string source,string environment,bool controlVerified,uint256 existenceCheckedAt,string filedAt,bool einIssued,string filingStatus,uint256 lastFiledPeriod,string lastFiledAt,string lastFiledConfirmedBy,string nextDue,bytes32 oaManifestHash,uint256 oaManifestVersion,bool guardianHumanVerified,uint256 observedAtBlock,uint256 issuedAt,uint256 expiresAt)
```

In the JSON `message`, every `uint256` is a decimal string with no leading zero, addresses are in EIP-55 form, the `bytes32` is lower-case hex starting `0x`, booleans are JSON booleans, and dates are `YYYY-MM-DD` or `""`. Dates are Wyoming calendar dates (time zone America/Denver).

A field that can be absent then holds a value it can never really take: the zero address, `""` or `0`. A boolean has no such value: `false` means "not established".

| Field | Meaning | When absent |
| --- | --- | --- |
| `chainId` | The chain the legal body is on. The domain names it too. | |
| `identityRegistry` | The ERC-8004 identity registry the agent is in. | |
| `factory` | Novi's legal-body factory, which created the body. | |
| `legalBody` | The legal body's address. | |
| `agentId` | The agent's ERC-8004 token id. | |
| `agentWallet` | The agent's wallet, as the identity registry returns it at `observedAtBlock`. | the zero address |
| `identityOwnerAtCreation` | Who owned the agent's identity when the body was created, as the factory recorded it. While `bindingState` is `linked`, that address still owns it: the factory links a body only while the identity belongs to the body's creator. | |
| `bindingState` | `linked` when the factory names this body as the agent's legal body at `observedAtBlock`. `broken` otherwise: the pointer was cleared or moved, the identity changed hands, or the body is winding down or dissolved. | |
| `identityOwnerIsContract` | `identityOwnerAtCreation` holds contract code at `observedAtBlock`. See [Contract accounts](#contract-accounts). | `false` |
| `agentWalletIsContract` | The same for `agentWallet`. | `false` |
| `standing` | `pending`, `active`, `unknown` or `inactive`: see [Standing](#standing). | |
| `attestationState` | Novi's own record of the company: `active` when an operator's check passed (on a sandbox deployment the check is automatic; see the sandbox note below) and the legal body is paid for, `revoked` when Novi revoked the legal body or its check of the company, `pending` otherwise. | |
| `jurisdiction` | `WY`. | |
| `entityType` | `LLC`: a constant of statement version 2, the same for every company, whether or not its articles carry the DAO statement. The type of each company arrives with statement version 3, after Demo Day. | |
| `legalName` | The company's name, as declared to Novi and checked by an operator against the Wyoming registry. Shown only while that check stands, the binding is `linked` and nothing is revoked. | `""` |
| `filingNumber` | The company's Wyoming filing number, on the same rule. | `""` |
| `source` | `customer`: the owner declared a company they already own. `novi`, for a Wyoming DAO LLC formed through Novi Corpus, is in no statement today. | |
| `environment` | `production` on a mainnet deployment, `sandbox` otherwise. A sandbox statement comes from a test deployment. | |
| `controlVerified` | An operator saw evidence that the person who declared the company to Novi controls it (on a sandbox deployment the check is automatic; see the sandbox note below). | `false` |
| `existenceCheckedAt` | When the operator's check that established the company was made, in unix seconds. | `0` |
| `filedAt` | The company's formation date. | `""` |
| `einIssued` | Always `false`: Novi does not check an EIN for a company its owner declared. | `false` |
| `filingStatus` | `not_yet_due`: no annual report has come due. `filed`: a report recorded at the check covers the last one due. `past_due_unverified`: a report came due and no recorded report covers it (it may have been filed; nobody has confirmed it). `unverified`: there is no formation date to count from. | |
| `lastFiledPeriod` | The report year of the last annual report recorded at the operator's check. A year that cannot be one of this company's report years is ignored. | `0` |
| `lastFiledAt` | The date that report was filed, when it was recorded. | `""` |
| `lastFiledConfirmedBy` | `operator` when a Novi operator saw that report on the registry. | `""` |
| `nextDue` | The next annual report's due date: reports are due on the first day of the formation month, every year from the year after formation. A report due today is not yet late. | `""` |
| `oaManifestHash` | The hash of the operating agreement frozen when the body was created. The agreement hash on chain must equal it, or `standing` is `unknown`. | |
| `oaManifestVersion` | The version of that agreement. | |
| `guardianHumanVerified` | A real person stands behind the Guardian's account. Either the Guardian completed World ID verification at a level Novi accepts, or Novi admitted the Guardian without World ID, as an exception it grants one account at a time, and on mainnet that Guardian passed Novi's identity check. A waiver code does not count. The flag never says who, nor which of the two. | `false` |
| `observedAtBlock` | The block every chain fact above was read at. | |
| `issuedAt` | When the statement was signed, in unix seconds. | |
| `expiresAt` | `issuedAt + 300`. | |

On a sandbox deployment (`environment: "sandbox"`), `guardianHumanVerified` can rest on a World ID verification made in a test environment, or on an exception alone.

On a sandbox deployment the operator's check is automatic and checks nothing: `controlVerified`, `existenceCheckedAt`, `filedAt`, `filingStatus`, `lastFiledPeriod`, `lastFiledAt` and `nextDue` describe a test declaration, and `legalName` and `filingNumber` are what the declarant typed. A sandbox statement says nothing about any company.

## How to verify

1. **Take the attestor from ENS, never from the answer.** Read the text record `com.novicorpus.attestor` of `novicorpus.eth` (on Ethereum Sepolia, see [ENS names](/testnet/ens/)). Its value is CAIP-10, `eip155:<chainId>:<address>`: check that the chain id is the chain you expect statements for. An empty record means the deployment publishes no attestor. The record is served by Novi's gateway and signed by its key, so it is a convenience and not a source independent of Novi's servers.
2. **Check what the statement is about.** `primaryType` is `LegalBodyStatement`. The domain is exactly the one above, with your chain id and no `verifyingContract`. `message.chainId` is the same chain, `message.factory` is the legal-body factory you pin for that deployment, and `message.identityRegistry` is the registry you expect. Asked by agent, `message.agentId` is your agent; asked by address, `message.agentWallet` is your address, or `message.legalBody` when you asked by the legal body's own address.
3. **Check the time.** `issuedAt - 60 <= now <= expiresAt`, and `expiresAt - issuedAt` is 300. The 60 seconds absorb a clock that runs a little behind Novi's: without them, a verifier whose clock is one second slow refuses a statement it has just fetched. Never accept a statement after `expiresAt`.
4. **Check the signature with plain ECDSA.** Recover the signer of the EIP-712 hash and compare it with the attestor from step 1. The attestor is a key, not a contract.

Only a statement that passes all four says anything. The `statement` of either route is checked the same way.

With [viem](https://viem.sh), whose `verifyTypedData` takes the served `message` as it is, decimal strings included:

```ts
import { type Address, type Hex, isAddressEqual, verifyTypedData } from "viem";

/** The type string above, verbatim. */
const TYPE =
  "LegalBodyStatement(uint256 chainId,address identityRegistry,address factory,address legalBody,uint256 agentId,address agentWallet,address identityOwnerAtCreation,string bindingState,bool identityOwnerIsContract,bool agentWalletIsContract,string standing,string attestationState,string jurisdiction,string entityType,string legalName,string filingNumber,string source,string environment,bool controlVerified,uint256 existenceCheckedAt,string filedAt,bool einIssued,string filingStatus,uint256 lastFiledPeriod,string lastFiledAt,string lastFiledConfirmedBy,string nextDue,bytes32 oaManifestHash,uint256 oaManifestVersion,bool guardianHumanVerified,uint256 observedAtBlock,uint256 issuedAt,uint256 expiresAt)";

/** Its 33 fields, in order: what viem hashes. */
const FIELDS = TYPE.slice(TYPE.indexOf("(") + 1, -1)
  .split(",")
  .map((field) => {
    const [type, name] = field.split(" ") as [string, string];
    return { name, type };
  });

interface SignedStatement {
  domain: Record<string, unknown>;
  primaryType: string;
  message: Record<string, string | boolean>;
  signature: Hex;
}

/** True only for a statement signed by `attestor`, about your chain, factory and identity
 *  registry, not expired. */
async function isValidStatement(
  s: SignedStatement,
  expected: { attestor: Address; chainId: number; factory: Address; identityRegistry: Address },
): Promise<boolean> {
  const domain = { name: "Novi Corpus Attestation", version: "2", chainId: expected.chainId };
  try {
    const d = s.domain;
    const m = s.message;
    if (s.primaryType !== "LegalBodyStatement") return false;
    if (Object.keys(d).length !== 3) return false;
    if (d.name !== domain.name || d.version !== domain.version || d.chainId !== domain.chainId)
      return false;
    if (m.chainId !== String(expected.chainId)) return false;
    if (!isAddressEqual(m.factory as Address, expected.factory)) return false;
    if (!isAddressEqual(m.identityRegistry as Address, expected.identityRegistry)) return false;
    const issuedAt = BigInt(m.issuedAt as string);
    const expiresAt = BigInt(m.expiresAt as string);
    const now = BigInt(Math.floor(Date.now() / 1000));
    // 60 seconds of grace for a clock behind Novi's; none after expiresAt.
    if (now < issuedAt - 60n || now > expiresAt || expiresAt - issuedAt !== 300n) return false;
    // Your own domain, never the served one.
    return await verifyTypedData({
      address: expected.attestor,
      domain,
      types: { LegalBodyStatement: FIELDS },
      primaryType: "LegalBodyStatement",
      message: m,
      signature: s.signature,
    });
  } catch {
    return false;
  }
}
```

And the attestor, the answer and the checks:

```ts
import { createPublicClient, http, isAddress } from "viem";
import { sepolia } from "viem/chains";

const API = "https://…"; // the API of the Novi deployment you ask
const CHAIN_ID = 5042002; // the chain you expect statements for: Arc testnet here
const FACTORY: Address = "0x…"; // the legal-body factory you pin for that deployment
const IDENTITY_REGISTRY: Address = "0x…"; // the ERC-8004 identity registry you expect the agent in
const AGENT_ID = "42";

// 1. The attestor, from ENS: Novi's gateway answers it through CCIP-Read.
const ens = createPublicClient({ chain: sepolia, transport: http() });
const record = await ens.getEnsText({ name: "novicorpus.eth", key: "com.novicorpus.attestor" });
const [namespace, chainId, attestor] = (record ?? "").split(":");
if (namespace !== "eip155" || chainId !== String(CHAIN_ID) || !attestor || !isAddress(attestor))
  throw new Error("no attestor published for this chain");

// 2. The answer.
const response = await fetch(`${API}/legal-bodies/by-agent/${AGENT_ID}`);
const answer = (await response.json()) as { statement: SignedStatement | null };
if (answer.statement === null) throw new Error("no statement just now: ask again later");

// 3. The checks, then what it says.
const valid =
  answer.statement.message.agentId === AGENT_ID &&
  (await isValidStatement(answer.statement, {
    attestor,
    chainId: CHAIN_ID,
    factory: FACTORY,
    identityRegistry: IDENTITY_REGISTRY,
  }));
if (!valid) throw new Error("not a valid statement");
console.log(answer.statement.message.standing);
```

A signature covers values, not how they are written: viem also accepts `"042"` for agent 42, or an address in lower case, under the same signature. So one signature can verify over more than one text: never use the text of a message as its identity. The reference verifier, `verifyPublicStatement` in [publicStatement.ts](https://github.com/jb1011/Novi-Corpus/blob/main/back/backend/src/legalBody/publicStatement.ts), in Novi's public repository, refuses every spelling but the one the answers use. It also accepts only the canonical signature, the form the answers carry: lower-case hex, a low `s` (at most half the order of secp256k1) and `v` 27 or 28. viem alone accepts other spellings of the same signature too, so never use a signature's text as an identity either.

## Contract accounts

When `identityOwnerIsContract` or `agentWalletIsContract` is `true`, verify that address's signatures with ERC-1271, not `ecrecover`. Who controls a contract account can change without any transfer on the identity registry. The statement says nothing about any spending limits on it.

An address whose only code is an EIP-7702 delegation does not count as a contract: its own key still signs, with plain ECDSA, so its flag is `false`.

## What you may say

When a statement you verified reads `active`, say:

> a registered legal body stands behind this address, and Novi states its standing as active

(asked by agent: "this agent"). Show `pending`, `unknown` and `inactive` as they are, and say that a `sandbox` statement is a test. Never say more than that sentence: it does not vouch for the company's finances, its filings with the state, or the identity of anyone behind it.

## Attestors

Attestors: listed at mainnet go-live, on [Attestors and pinned addresses](/check/attestors/). Until then, take the attestor from the ENS record (step 1 of [How to verify](#how-to-verify)).
