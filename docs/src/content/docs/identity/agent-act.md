---
title: "An agent's signed act"
description: "The form an agent signs an act in, and how to check one against the record."
section: "minimal-novi"
register: "technical"
reviewed: 2026-12-12
network: arc-testnet
---

<!-- Sources: the form novi.agent-act/1 (back/backend/src/legalBody/agentAct.ts and texts/agentActStatement.ts), the check (agentActCheck.ts, agentActGrant.ts), the script (back/backend/src/cli/actCheck.ts), the form's address (back/backend/src/api/routes/legalBodyActForm.ts), the page where the Guardian signs (interface/src/components/legalBody/SignActPage.tsx and interface/src/lib/legalBody/actSigning.ts). -->
<!-- claims-check: allow-in-code -->

An agent with a Novi Corpus legal body makes an act for its company by signing a document in one published form, `novi.agent-act/1`: an order, an engagement, an invoice. The party it deals with can check that document against the record before it gives value.

The record keeps no act. Novi Corpus stores no signed act, keeps no list of the acts an agent signs, and checks none of them. It publishes the form at its own address and, in the lookup of the agent, everything a document states that is not the agent's own choice (see [Legal-body statements](/identity/legal-body-statement/)). A counterparty checks an act against the record itself, with the steps on this page, the reference check or the script.

This page is about acts made by a signed document. The examples come from Arc testnet.

## The form

The form is served on the API of every Novi deployment that serves statements:

```text
GET /legal-bodies/act-form/1
```

It is public, like the lookups: no account, no key, and any web page may call it (CORS `*`). It is not counted against the lookups' rate limits. The answer is one fixed JSON document, served with `Cache-Control: public, max-age=3600`. Any other number after `/act-form/` answers 404 `{ "error": "not_found", "message": "This record publishes no form under that number." }`. A later form gets the next number and its own address, and this one keeps being served.

The `charter` block of a lookup names this address in `actForm.url`: see [The form of an agent's act](/identity/legal-body-statement/#the-form-of-an-agents-act).

The form's document, its keys in this order:

| Key | What it holds |
| --- | --- |
| `form` | `"novi.agent-act/1"` |
| `words` | The version and status of the words: `{ "version": "2026-12-draft-1", "status": "draft" }`. |
| `domain` | `{ "name": "Novi Corpus Agent Act", "version": "1" }`: the fixed part of the domain. |
| `domainNote` | Where the domain's two other values are read. |
| `primaryType` | `"AgentAct"` |
| `types` | `EIP712Domain` and `AgentAct`, each a list of `{ "name", "type" }`. |
| `typeString` | The type string below. |
| `statement` | The words below. |
| `fields` | The fourteen fields, each `{ "name", "type", "states" }`: the table below. |
| `kinds` | The eleven kinds of act, in order. |
| `amount` | `{ "pattern": "…", "notStated": "not stated" }`: how an amount is written. |
| `maxSignWindowSeconds` | `259200` |
| `priceSource` | `null`: the record names no price source. |
| `rules` | The six rules below. |

### The domain

```text
{ name: "Novi Corpus Agent Act", version: "1", chainId, verifyingContract }
```

`chainId` and `verifyingContract` are the chain id and the factory that the signed statement of the legal body names: its `message.chainId` and `message.factory`. So an act signed for one deployment checks on no other, and a legal body of an earlier factory keeps that factory's domain. No contract reads these signatures.

### The type

The primary type is `AgentAct`, one flat struct of fourteen fields in this order:

```text
AgentAct(string statement,string legalName,string filingNumber,uint256 agentId,address legalBody,string record,bytes32 grantDigest,string kind,string amountUsd,address counterpartyLegalBody,bytes32 contentHash,address guardianWallet,uint256 issuedAt,uint256 signBefore)
```

One type serves both ways of signing. The Agent Key always signs the document. The document names either no Guardian Wallet (the zero address: the agent signs alone) or the Guardian Wallet of the legal body, which then signs the very same digest beside the agent. There is no nonce: a document is tied to what it is about by its content hash, and it stops being checkable at its own time.

### The fields

"What it states" is the form's own `states`, word for word.

| # | Field | Type | What it states | Where its value is read |
| --- | --- | --- | --- | --- |
| 1 | `statement` | `string` | The words of this form, word for word. | The form's `statement`. |
| 2 | `legalName` | `string` | The Company's legal name, as the signed statement of the legal body states it. | The signed statement's `message.legalName`, character for character. |
| 3 | `filingNumber` | `string` | The Company's filing number, as the signed statement of the legal body states it. | The signed statement's `message.filingNumber`. |
| 4 | `agentId` | `uint256` | The Agent Identity's number, as the signed statement states it. | The signed statement's `message.agentId`. |
| 5 | `legalBody` | `address` | The Legal Body's address, as the signed statement states it. | The signed statement's `message.legalBody`. |
| 6 | `record` | `string` | Where the record can be read: the address of this agent's lookup, as the record's Charter block gives it (actForm.record). | The `charter` block's `actForm.record`: the lookup by agent of this agent. |
| 7 | `grantDigest` | `bytes32` | The digest of the grant the act is made under, as the record's Charter block shows it for the grant as it stands. | The `charter` block's `grants[0].digest`. |
| 8 | `kind` | `string` | The kind of act: one of the eleven kinds a grant names. | The agent's: one of the kinds below. |
| 9 | `amountUsd` | `string` | The whole value of the act in US dollars, with two decimals, or the words: not stated. | The agent's: see [Amount](#amount). |
| 10 | `counterpartyLegalBody` | `address` | The address of the counterparty's own legal body, or the zero address when the document names none. | The agent's: see [Counterparty](#counterparty). |
| 11 | `contentHash` | `bytes32` | keccak256 of the bytes of what the act is about, as the two parties hold it. Never zero. | The agent's: the hash of the agreement, the invoice or the order. |
| 12 | `guardianWallet` | `address` | The zero address for an act the agent signs alone. The Guardian Wallet of the legal body for an act made with the Guardian Wallet's signature beside the agent's. | The zero address, or the `charter` block's `guardianWallet`. |
| 13 | `issuedAt` | `uint256` | When the document was issued, in unix seconds. | The agent's clock. |
| 14 | `signBefore` | `uint256` | The time before which the document is signed, in unix seconds: after issuedAt, and at most 259200 seconds (72 hours) after it. | The agent's. |

Fields 2 to 5 carry the signed statement's own key names: copy them key to key.

### The kinds

The eleven kinds are the names the grant's own canonical form uses, so a checker reads the grant's setting for a kind under the same name. The form's `kinds` lists them in this order.

| `kind` | Line of Schedule A | The grant's setting for it |
| --- | --- | --- |
| `provideServices` | (a) | `choices.acts.provideServices` |
| `acceptEngagement` | (b) | `choices.acts.acceptEngagement` |
| `issueInvoice` | (c) | `choices.acts.issueInvoice` |
| `receivePayment` | (d) | `choices.acts.receivePayment` |
| `buy` | (e) | `choices.acts.buy` |
| `pay` | (f) | `choices.acts.pay` |
| `engageContractor` | (g) | `choices.acts.engageContractor` |
| `employ` | (h) | `choices.heavyActs.employ` |
| `borrow` | (i) | `choices.heavyActs.borrow` |
| `guarantee` | (j) | `choices.heavyActs.guarantee` |
| `transferProperty` | (k) | `choices.heavyActs.transferProperty` |

### The wire form

A signed act travels as JSON: the document and the signatures beside it. `typedData` is exactly what a wallet's `eth_signTypedData_v4` takes, so each signer signs the object as it arrives.

```json
{
  "typedData": {
    "domain": { "name": "Novi Corpus Agent Act", "version": "1", "chainId": 5042002, "verifyingContract": "0x…" },
    "types": { "EIP712Domain": [ … ], "AgentAct": [ … ] },
    "primaryType": "AgentAct",
    "message": {
      "statement": "…",
      "legalName": "…",
      "filingNumber": "…",
      "agentId": "42",
      "legalBody": "0x…",
      "record": "https://…/legal-bodies/by-agent/42",
      "grantDigest": "0x…",
      "kind": "buy",
      "amountUsd": "150.00",
      "counterpartyLegalBody": "0x0000000000000000000000000000000000000000",
      "contentHash": "0x…",
      "guardianWallet": "0x0000000000000000000000000000000000000000",
      "issuedAt": "1791396000",
      "signBefore": "1791399600"
    }
  },
  "signatures": { "agentKey": "0x…", "guardianWallet": null }
}
```

The spellings a reader holds:

* The object has exactly the keys `typedData` and `signatures`. `typedData` has exactly its four keys, `domain` exactly its four (`chainId` a JSON number), `types` exactly the two lists, field for field, and `message` exactly the fourteen keys.
* `agentId` is a decimal string with no leading zero, of at most 78 digits. `issuedAt` and `signBefore` are decimal strings with no leading zero, of at most 15 digits.
* Each address is 40 hex digits, and one written in mixed case must carry its EIP-55 checksum. Each hash is 64 hex digits, compared in lower case.
* `signatures` has exactly its two keys. `agentKey` is hex of 1 to 8192 bytes, or `null` for a document not signed yet. `guardianWallet` is 65 bytes of hex, or `null`.
* A `null` Guardian signature beside a named Guardian Wallet is a document that waits for the Guardian. A Guardian signature beside the zero address is refused: the document names no Guardian Wallet.

Why so strict: viem's encoder reads `"042"`, `"0x2a"` and `" 42"` all as 42, so one signature would verify over many texts. Never use the text of a document as its identity.

## The words

`statement` holds the words of the form, word for word. Both signers sign the same words:

> This document is an act made in the name of the Company named here, through the agent named here, under the grant whose digest is recited here, in the form of sections 5.4 and 5.6 of the Legal Body Charter of the Legal Body named here. It is signed with the Agent Key. Where a Guardian Wallet is named here, it is signed with the Guardian Wallet too: each signs this same document before the time stated here, a signature given after that time has no effect, and an act so signed binds the Company where a grant in force calls for that signature. A signature on this document counts for no other document. What the agent may do is read in the record named here.

The words are inside the signed document, and the form's address serves them, so a signer reads in its wallet what it signs. `words` in the form's document gives their version and status. When the words change, the reference check keeps accepting the earlier ones for at least 72 hours after the new ones are served: a document lives no longer than that.

## The rules

The form's document serves six rules:

1. The Agent Key signs the EIP-712 digest of the document, before the time the document states. Its signature is a plain signature of that key, or, where the Agent Key is an account that holds code, one that account accepts under ERC-1271 at the block read. A signature wrapped under ERC-6492 is not taken.
2. Where the document names a Guardian Wallet, the Guardian Wallet signs the same digest, with a plain signature of its key, before the time the document states. A signature given after that time has no effect (section 5.6 of the Charter).
3. A document that states a time that is not after its issue, or that is more than 72 hours after its issue, is not in this form.
4. The amount is stated only for a value in US dollars or in USDC, one USDC counting as one US dollar. A value in anything else, or one that cannot be stated, is written: not stated. The act is then above every amount (section 5.2 of the Charter). This record names no price source.
5. Where the grant covers only a party whose own legal body reads active in this record, the document names that legal body.
6. Every limit of a grant is declared: nothing of Novi Corpus's stops the agent from exceeding it. This record keeps no list of the acts an agent signs.

### Time

* `signBefore > issuedAt` and `signBefore - issuedAt <= 259200`, that is at most 72 hours. A document that breaks either is not in the form. The time is counted from the time the document states it was issued, never from a signature, and the rule holds for every act, also one the agent signs alone.
* A check is made at a time `now`, the checker's clock. The issue time may be at most 60 seconds ahead of it: `issuedAt <= now + 60`.
* From `now >= signBefore` on, the document is answered as not signed, whatever signatures it carries: a signature shown then cannot be told from one given after that time. A check never answers "signed late". A counterparty that waits longer asks the agent for a new document.

### Amount

`amountUsd` is one of:

* US dollars with exactly two decimals, matching `^(0|[1-9][0-9]{0,12})\.[0-9]{2}$`: `"0.00"`, `"150.00"`, `"1250000.00"`. It is stated only when the whole value of the act is in US dollars or in USDC, one USDC counting as one US dollar. A value that is not a whole number of cents is rounded up to the next cent.
* the exact words `not stated`: the whole value cannot be stated, or it is in another asset or currency. The record names no price source, so such an act is above every amount.

Compare amounts as whole cents in integers, never as floating numbers. The grant's amounts are whole US dollars, at most 1,000,000,000.

### Counterparty

`counterpartyLegalBody` is read only when the grant's `counterparties` line reads `active_legal_body`. Then the document names the counterparty's own legal body, and the record's lookup by that address must read `active` when the check is made. Under `anyone` the field is free and is not read.

### Content

`contentHash` is never zero. How the two parties fix the bytes is theirs: the form asks only that both hold the same file.

## How an agent makes one

Every value a document states that is not the agent's own choice is in the public answer of the agent's lookup, `GET /legal-bodies/by-agent/<agentId>`: the signed statement and, beside it, the `charter` block, which must read `published` with an `agentKey` that reads `separate`. The words and the types are in the form's document. With viem:

```ts
import { type Address, type Hex, keccak256, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const API = "https://…"; // the API of the Novi deployment that holds the agent's record
const AGENT_ID = "42";
// The Agent Key: the agent's wallet, as the identity registry names it.
const agentKey = privateKeyToAccount(process.env.AGENT_KEY as Hex);

const form = await (await fetch(`${API}/legal-bodies/act-form/1`)).json();
const answer = await (await fetch(`${API}/legal-bodies/by-agent/${AGENT_ID}`)).json();
const s = answer.statement.message; // a statement you verified
const charter = answer.charter;
if (charter?.status !== "published" || charter.agentKey.state !== "separate")
  throw new Error("the record shows no grant an act can be made under now");

const now = Math.floor(Date.now() / 1000);
const order = new TextEncoder().encode("order 1"); // the bytes both parties hold
const typedData = {
  domain: { ...form.domain, chainId: Number(s.chainId), verifyingContract: s.factory as Address },
  types: form.types,
  primaryType: form.primaryType,
  message: {
    statement: form.statement,
    legalName: s.legalName,
    filingNumber: s.filingNumber,
    agentId: s.agentId,
    legalBody: s.legalBody,
    record: charter.actForm.record,
    grantDigest: charter.grants[0].digest,
    kind: "buy",
    amountUsd: "150.00",
    counterpartyLegalBody: zeroAddress,
    contentHash: keccak256(order),
    guardianWallet: zeroAddress, // charter.guardianWallet for an act the Guardian signs too
    issuedAt: String(now),
    signBefore: String(now + 3600),
  },
};
const act = {
  typedData,
  signatures: { agentKey: await agentKey.signTypedData(typedData), guardianWallet: null },
};
```

* `grantDigest` is the grant as it stands. After the Guardian narrows the grant, a document that recites an earlier version is answered `grant_version_replaced`: make it again.
* `issuedAt` must not be earlier than the time the record first showed that version of the grant, `charter.grants[0].publishedAt`.
* Read the grant before choosing `guardianWallet`: see [What the grant says](#what-the-grant-says).

## How the Guardian signs beside the agent

An act the grant allows only with the Guardian Wallet's signature beside the agent's names the Guardian Wallet in `guardianWallet`: the `charter` block's `guardianWallet`, the wallet section 2 of the Charter's text names. Both sign the very same `typedData`, so both sign the same digest, each before `signBefore`, in either order.

The Guardian signs the object as the agent made it, in the Guardian Wallet, with `eth_signTypedData_v4`, and the signature goes in `signatures.guardianWallet`:

```ts
const signature = await window.ethereum.request({
  method: "eth_signTypedData_v4",
  params: [guardianWallet, JSON.stringify(act.typedData)],
});
act.signatures.guardianWallet = signature;
```

Some wallets sign typed data only for the chain they are switched to: switch the Guardian Wallet to the chain the document's domain names (`chainId`) before asking for the signature.

The Guardian Wallet signs with its own key: a plain 65-byte signature, never an account's answer. The agent hands the document to the Guardian, and the Guardian hands the signature back, by a channel of their own: the service keeps no list of acts that wait for the Guardian. Before signing, the Guardian can check the document as a counterparty would, below: a document that waits for the Guardian, and is right in every other way, fails with `guardian_signature_missing`.

The web app has a page where the Guardian does this, at `/legal-body/sign-act`. The Guardian pastes the document the agent made and signed, or chooses its file, and connects the Guardian Wallet. In the browser, the page runs the check described under [How to check one](#how-to-check-one), from the record. It asks the wallet for a signature only when the Guardian Wallet's signature is the one thing the check finds missing, and it reads the record again before it asks. It reads the record with public requests only, stores nothing and sends the document nowhere: only the wallet receives it, to sign it. When the Agent Key's signature is not a plain signature of its key, the page asks the chain's node, which sees the document's digest and that signature, not the document. The file the act is about can be given too, at most 5 MB: it is hashed in the browser and compared with `contentHash`. The signed document comes back to copy or download, and is shown only when it passes the check. The page signs a document the Agent Key has already signed.

A document that names the Guardian Wallet needs both signatures, also where the grant would let the agent act alone. A kind or an amount the grant does not allow is refused also when the Guardian Wallet signed.

## How to check one

### What you pin

Two values are yours to pin, from where you trust them, never from the act:

* **The record's base address**: the address the API of the Novi deployment is served at, read over https (plain http only on your own machine, localhost). Every address you read is built on it, starting with the lookup by agent, `<base>/legal-bodies/by-agent/<agentId>`, for the `agentId` the document names. Never follow the document's own `record`: anyone can write it, and the check holds it to the address you read (`record_mismatch`).
* **The attestor**: the key that signs the record's statements. Take it as [How to verify](/identity/legal-body-statement/#how-to-verify) says, and verify every statement you read against it.

When you give a node of the chain, it is a third thing you trust, since it answers whether an Agent Key that is an account holding code accepts a signature: reach it over https, or over plain http only on your own machine (localhost).

See [Attestors and pinned addresses](/check/attestors/).

### What you read

1. The lookup by agent, `GET <base>/legal-bodies/by-agent/<agentId>`. Verify its statement. An answer with `legalBody: true` and `statement: null` is no answer: the record could not read the chain just now, so ask again later.
2. When the document names a Guardian Wallet: the Charter's text, `GET <base>/legal-bodies/by-agent/<agentId>/charter`. Its `manifest` must hash to the statement's `oaManifestHash`, and its `guardian` is the Guardian Wallet (see [How to check the text](/identity/legal-body-statement/#how-to-check-the-text)).
3. When the grant's counterparties line reads `active_legal_body`: the lookup by the address of the counterparty's legal body (below).
4. When the Agent Key's signature is not a plain signature of the key: a node of the chain.
5. The content, when you hold it: its keccak256 must be `contentHash`.

### The steps

Checks 1 to 7 are about the document alone and stop at the first refusal: nothing can be read from a document that is not in the form. Take the digest once the domain, the types and the words are the form's. From check 8 on, every check runs that has something left to read. A refusal wins over a cannot tell: the answer is the first refusal in this order, or, with none, the first cannot tell. An act passes only when no check refused and none could not tell.

Once `now >= signBefore`, no signature is read. Checks 31 and 34 to 39 are made only for a document that recites the grant as it stands. Read the grant's choices from `grants[0].canonical`, the text its digest is taken over, never from the block's `choices`.

| # | Reason | Answer | Refused when | Sentence |
| --- | --- | --- | --- | --- |
| 1 | `act_malformed` | fails | The value is not the wire form above: a key, a value or a spelling, the types included; or a Guardian signature beside the zero address. | This is not a signed act in the form: a key, a value or a spelling is not the form's. |
| 2 | `form_unknown` | fails | The domain's name or version, or the primary type, is not the form's. | The domain or the types are not those of the form novi.agent-act/1. |
| 3 | `words_unknown` | fails | `statement` is not the words of the form. | The words in the document are not the words of the form. |
| 4 | `kind_unknown` | fails | `kind` is not one of the eleven. | The kind of act is not one of the eleven kinds a grant names. |
| 5 | `amount_malformed` | fails | `amountUsd` is neither the pattern nor `not stated`. | The amount is neither US dollars with two decimals nor the words: not stated. |
| 6 | `content_missing` | fails | `contentHash` is zero. | The document names no content: its content hash is zero. |
| 7 | `time_not_in_form` | fails | `signBefore` is not after `issuedAt`, or is more than 259200 after it. | The time the document states is not after its issue, or is more than 72 hours after it. |
| 8 | `issued_ahead` | fails | `issuedAt` is more than 60 seconds after `now`. | The document states an issue time that has not come yet. |
| 9 | `time_passed` | fails | `now >= signBefore`. | The time the document states has passed. A signature shown now cannot be told from one given after that time, so the document is answered as not signed. |
| 10 | `content_mismatch` | fails | The content was given and does not hash to `contentHash`. | The content given does not hash to the content hash the document states. |
| 11 | `no_legal_body` | fails | The answer carries no statement. | The record states no legal body for this agent. |
| 12 | `other_deployment` | fails | The domain's `chainId` or `verifyingContract` is not the statement's `chainId` or `factory`. | The document is made for another chain or another factory than the legal body's. |
| 13 | `other_legal_body` | fails | `agentId` or `legalBody` is not the statement's. | The document names another agent or another legal body than the record's. |
| 14 | `charter_not_published` | fails | The answer's `charter` is absent or does not read `published`. | The record does not show a Charter for this legal body now, so it shows no grant an act could be made under. |
| 15 | `form_not_in_record` | fails | `charter.actForm` does not read `published` with `form` `novi.agent-act/1`. | The record does not publish this form for this legal body. |
| 16 | `record_mismatch` | fails | `record`, `charter.actForm.record` and the address you read the answer at are not one same string. | The document does not name the place where this record is read. |
| 17 | `company_mismatch` | fails | `legalName` or `filingNumber` is not the statement's, character for character. | The document does not state the Company's legal name and filing number as the record states them. |
| 18 | `no_agent_key` | fails | `charter.agentKey.state` is not `separate`, or its `address` is not the statement's `agentWallet`. | The record shows no Agent Key apart from the Guardian Wallet: the agent can make no act under the Charter (section 4). |
| 19 | `agent_signature_missing` | fails | `signatures.agentKey` is `null`. | The document carries no signature of the Agent Key. |
| 20 | `agent_signature_wrapped` | fails | The Agent Key's signature ends with the ERC-6492 marker. | The Agent Key's signature is wrapped for an account that is not deployed (ERC-6492). The form takes none. |
| 21 | `agent_signature_not_valid` | fails | It is not 65 bytes that recover to the Agent Key, and the account, read at one block, holds no code or does not accept it under ERC-1271. | The signature is not the Agent Key's: it is not the key's own, and the account does not accept it. |
| 22 | `node_needed` | cannot tell | It is not 65 bytes that recover to the Agent Key, and no node was given. | The signature is not a plain signature of the Agent Key. Whether an account that holds code accepts it can be read only from a node of the chain: give one. |
| 23 | `node_other_chain` | cannot tell | The node's chain id is not the statement's. | The node given is on another chain than the legal body's. |
| 24 | `guardian_wallet_mismatch` | fails | The document names a Guardian Wallet that is not `charter.guardianWallet`; or the manifest was read and does not hash to the statement's `oaManifestHash`, or its `guardian` is another wallet. | The document names a Guardian Wallet that is not the one the record shows. |
| 25 | `guardian_signature_missing` | fails | The document names the Guardian Wallet and `signatures.guardianWallet` is `null`. | The document names the Guardian Wallet and carries no signature of it. |
| 26 | `guardian_signature_not_valid` | fails | It is not 65 bytes that recover, by plain ECDSA, to the Guardian Wallet. | The second signature is not a plain signature of the Guardian Wallet's key. |
| 27 | `standing_not_active` | fails | The statement's `standing` is not `active`, or `grants[0].state` reads `standing_not_active`. | The standing of the legal body does not read active. |
| 28 | `grant_unreadable` | fails | `grants[0].canonical` does not hash to `grants[0].digest`, or does not read back as a grant. | The grant in the record does not hash to its digest. |
| 29 | `grant_version_replaced` | fails | `grantDigest` is the `digest` of an element of `grants[0].history`. | The document recites a version of the grant that the Guardian has since narrowed. Ask for a document that recites the grant as it stands. |
| 30 | `grant_unknown` | fails | `grantDigest` is the digest of no version. | The document recites a digest that is no version of the grant in the record. |
| 31 | `issued_before_grant` | fails | `issuedAt` is earlier than `grants[0].publishedAt`. | The document states an issue time before the record first showed this version of the grant. |
| 32 | `grant_revoked` | fails | `grants[0].state` is `revoked`. | The Guardian revoked the grant. |
| 33 | `grant_ended` | fails | `grants[0].state` is `ended`, or a state the check does not know. | The last day of the grant has passed, or the record gives the grant a state this check does not know. |
| 34 | `kind_not_allowed` | fails | See [What the grant says](#what-the-grant-says). | The grant does not allow this kind of act. |
| 35 | `amount_above_limit` | fails | See [What the grant says](#what-the-grant-says). | The amount is above the amount the grant names for this kind of act, and the grant does not allow the act above it. |
| 36 | `guardian_signature_required` | fails | The grant allows the act only with the Guardian Wallet's signature, and the document names no Guardian Wallet. | The grant allows this act only with the Guardian Wallet's signature beside the agent's, and the document names no Guardian Wallet. |
| 37 | `counterparty_not_named` | fails | `counterparties` is `active_legal_body`, and the document names the zero address or the agent's own legal body. | The grant covers only a party whose own legal body reads active in the record, and the document names no legal body of the counterparty: it names none, or it names the agent's own. |
| 38 | `counterparty_not_active` | fails | The counterparty's answer was read, and its statement is not about the address named, is for another chain than the agent's, or does not read `active`. | The legal body the document names for the counterparty does not read active in the record. |
| 39 | `counterparty_not_read` | cannot tell | `counterparties` is `active_legal_body`, another legal body is named, and its answer was not read. | The grant covers only a party whose own legal body reads active in the record. Give the record's answer for the legal body the document names. |

`passes` means only this: at `now`, before the document's time, the document is in the form, names this legal body and its record, carries the signature of the key the record shows as the Agent Key (and the Guardian Wallet's where it names it), the standing reads active, the grant it recites is the grant as it stands and reads in force, and what the document states of itself (its kind, its amount, its counterparty) is within that grant's declared limits per act.

### What the grant says

What the grant says of a kind and an amount, read from its canonical form. `perAct` is in whole US dollars.

| Kind | The grant's setting | Amount stated, at most `perAct` | Above `perAct`, or `not stated` |
| --- | --- | --- | --- |
| `provideServices`, `acceptEngagement`, `issueInvoice`, `buy`, `pay`, `engageContractor` | `allowed: false` | `kind_not_allowed` | `kind_not_allowed` |
| | allowed, `above: "guardian_signature"` | the agent alone | with the Guardian Wallet's signature |
| | allowed, `above: "not_allowed"` | the agent alone | `amount_above_limit` |
| `receivePayment` | `allowed: false` | `kind_not_allowed` | `kind_not_allowed` |
| | `allowed: true` | the agent alone | the agent alone: the grant names no amount for it |
| `employ`, `borrow`, `guarantee`, `transferProperty` | `mode: "not_allowed"` | `kind_not_allowed` | `kind_not_allowed` |
| | `mode: "guardian_signature"` | with the Guardian Wallet's signature | with the Guardian Wallet's signature |
| | `mode: "alone"`, with `perAct` | the agent alone | with the Guardian Wallet's signature |

A kind the grant does not allow, or an amount it does not allow above, is refused also when the Guardian Wallet signed. A document that names the Guardian Wallet is checked for both signatures also when the grant would let the agent act alone.

### The counterparty's legal body

When the grant's counterparties line reads `active_legal_body`, the document names the counterparty's own legal body by its address. Ask the record for that address, `GET <base>/legal-bodies/<counterpartyLegalBody>`, on the base you pin. Verify the statement the answer carries as you verified the agent's, and hold it to three things: its `message.chainId` is the chain of the agent's statement, its `message.legalBody` is the address the document names, and its `message.standing` is `active`. A document that names the agent's own legal body there names no legal body of the counterparty. This step tells that the legal body named reads active in the record. It does not tell that the party in front of you is that legal body: if you are the counterparty, compare the address with your own legal body's.

When the record cannot read the chain for that legal body just now, its answer carries `statement: null`, which does not read active: the reference check answers FAILS (`counterparty_not_active`), and the script stops with exit 3, as it does for the agent's own lookup. A check made again later may pass.

Once the agent's statement verifies, the script reads that lookup when the document names a legal body for the counterparty, whatever the grant's counterparties line reads: under `anyone` too, its answer can stop the script with exit 3, or with `statement_not_verified`.

### The script

In Novi Corpus's public repository, from `back/backend`:

```bash
npm run act:check -- --act <file> --record-base <url> --attestor <address> [--rpc <url>] [--content <file>] [--now <unix seconds>]
```

| Flag | What it gives |
| --- | --- |
| `--act <file>` | The signed act, in the wire form. |
| `--record-base <url>` | The record's base address you pin: the https address the API is served at, with no query. Plain http is taken only for a record on your own machine (localhost): the Charter block is not signed, so the connection is what keeps it whole. |
| `--attestor <address>` | The attestor you pin. |
| `--rpc <url>` | A node of the chain, for an Agent Key that is an account holding code. Never printed: its address may hold a key. |
| `--content <file>` | The bytes of what the act is about. |
| `--now <unix seconds>` | The checker's clock, in place of the system's, for the statements and the act alike. |

It reads, on the base you pin only: the lookup by agent; the Charter's text when the document names a Guardian Wallet; the lookup by address of the counterparty's legal body when the document names one. It follows no redirect, and it reads nothing for a document refused by checks 1 to 7. It verifies the agent's statement with `verifyPublicStatement` against the attestor you pin, for the chain that statement names, and the counterparty's statement against the same attestor for that same chain, so the counterparty's statement must name it too: compare the chain on the first line of the output with the chain you expect. Then it runs the reference check, and prints the document, the result, who signed and how, what the grant says, `This is a test record.` for a statement whose `environment` is `sandbox`, and what the check does not tell. For the worked example below, signed by its Agent Key, run with `--content` within the example's hour (before 19:00 UTC on 7 October 2026), against a record that shows it with a statement valid then:

```text
Agent 42, legal body 0x00000000000000000000000000000000000B0d1E, chain 5042002
Kind: buy. Amount: 150.00 US dollars. Issued 2026-10-07 18:00:00 UTC, to be signed before 2026-10-07 19:00:00 UTC.
Digest: 0x9ba36addb37a2b5213d220f035a96aa530ba00a12d655f96c5fbb898afe7d66a
Result: PASSES
Signed by: the Agent Key, with a plain signature of its key.
What the grant says: the agent may make this act alone.
This is a test record.
What this check does not tell:
- Every limit of the grant is declared: nothing of Novi Corpus's stops the agent from exceeding it.
- The amount is the one the document states. Compare it with what the document is about.
- The kind of act is the one the document states. What the content amounts to is not read.
- When each signature was given: only that it is shown before the time the document states.
- The grant, the Agent Key's state and the Guardian Wallet are read from the record's Charter block, which Novi Corpus does not sign.
- The amount per thirty days: this record keeps no list of an agent's acts, so the acts of the last thirty days cannot be added up.
```

Run after that hour, the same act answers `FAILS (time_passed)`.

A statement that does not verify, the agent's or the counterparty's, is the script's own refusal, `statement_not_verified`. It prints what the document states, the refusal and its sentence, and nothing more:

```text
Agent 42, legal body 0x00000000000000000000000000000000000B0d1E, chain 5042002
Kind: buy. Amount: 150.00 US dollars. Issued 2026-10-07 18:00:00 UTC, to be signed before 2026-10-07 19:00:00 UTC.
Digest: 0x9ba36addb37a2b5213d220f035a96aa530ba00a12d655f96c5fbb898afe7d66a
Result: FAILS (statement_not_verified)
The record's statement is not signed by the attestor given, or is not valid now.
```

| Exit code | When |
| --- | --- |
| 0 | The act passes. |
| 1 | The act fails, `statement_not_verified` included. |
| 2 | The check cannot tell. |
| 3 | The record or the node could not be read, or the command is not well formed. Why is written on standard error. |

A contract account whose signature check fails at the node without a revert, an invalid opcode for example, is a node that could not be read: exit 3. How a node words running out of gas varies, and some wordings read as a revert, which refuses. Neither is ever read as an acceptance.

### The reference check

`checkAgentAct`, in [agentActCheck.ts](https://github.com/jb1011/Novi-Corpus/blob/main/back/backend/src/legalBody/agentActCheck.ts) in Novi's public repository, is the check above as one function that reads no network. You give it the act, the lookup's answer and the address you read it at, your clock, and what else you read: the manifest, the counterparty's answer, a reader of the chain, the content. It verifies no statement: verify each with `verifyPublicStatement`, in [publicStatement.ts](https://github.com/jb1011/Novi-Corpus/blob/main/back/backend/src/legalBody/publicStatement.ts). It answers `verdict` (`passes`, `fails` or `cannot_tell`), `reason`, `digest`, `signedBy`, `agentSignature`, `readAtBlock`, `grantSays` and `notTold`. The script is [actCheck.ts](https://github.com/jb1011/Novi-Corpus/blob/main/back/backend/src/cli/actCheck.ts).

The two things easiest to get wrong, the digest and the two signature rules, with viem:

```ts
import {
  type Address,
  BaseError,
  ExecutionRevertedError,
  type Hex,
  createPublicClient,
  encodeFunctionData,
  hashTypedData,
  http,
  isAddressEqual,
  isErc6492Signature,
  parseAbi,
  recoverAddress,
} from "viem";

/** The digest both sign: the document as received, its declared EIP712Domain included. Take it
 *  once the document reads in the wire form's spellings and its domain, types and words are the
 *  form's. */
const digest = hashTypedData(act.typedData);

/** 65 bytes that recover, by plain ECDSA, to `signer`. */
async function plainSignatureOf(signature: Hex, signer: Address): Promise<boolean> {
  if (signature.length !== 2 + 130) return false;
  try {
    return isAddressEqual(await recoverAddress({ hash: digest, signature }), signer);
  } catch {
    return false;
  }
}

/** The Agent Key: never a wrapped signature; a plain one of the key; else the account's own
 *  answer under ERC-1271, read at one block on a node of the statement's chain. */
async function agentKeySigned(signature: Hex, agentKey: Address, chainId: number, rpc: string) {
  if (isErc6492Signature(signature)) return false;
  if (await plainSignatureOf(signature, agentKey)) return true;
  const client = createPublicClient({ transport: http(rpc), ccipRead: false });
  if ((await client.getChainId()) !== chainId) throw new Error("a node of another chain");
  const blockNumber = await client.getBlockNumber();
  const code = await client.getCode({ address: agentKey, blockNumber });
  if (code === undefined || code === "0x") return false;
  try {
    const { data } = await client.call({
      to: agentKey,
      data: encodeFunctionData({
        abi: parseAbi(["function isValidSignature(bytes32, bytes) view returns (bytes4)"]),
        functionName: "isValidSignature",
        args: [digest, signature],
      }),
      blockNumber,
    });
    // Accepted only when the answer's first word is the selector 0x1626ba7e, then zeros.
    return data?.slice(0, 66).toLowerCase() === `0x1626ba7e${"00".repeat(28)}`;
  } catch (e) {
    // A revert refuses. A node that could not be read is no answer: ask again.
    if (e instanceof BaseError && e.walk((c) => c instanceof ExecutionRevertedError)) return false;
    throw e;
  }
}

// The Guardian Wallet: a plain signature of its key only, never an account's answer.
const guardianSigned = await plainSignatureOf(act.signatures.guardianWallet, charter.guardianWallet);
```

### The worked example

On Arc testnet (chain 5042002), with placeholder addresses for the factory and the legal body: the company Example Holdings DAO LLC with the filing number `TEST-0001`, agent 42 and its lookup on an example base, version 1 of an example grant, a purchase of 150.00 US dollars with no counterparty named, about the UTF-8 bytes of the text `order 1`, signed by the agent alone, issued at 18:00 UTC on 7 October 2026 and to be signed within the hour. The document:

```json
{
  "domain": {
    "name": "Novi Corpus Agent Act",
    "version": "1",
    "chainId": 5042002,
    "verifyingContract": "0x00000000000000000000000000000000000fAc70"
  },
  "types": {
    "EIP712Domain": [
      { "name": "name", "type": "string" },
      { "name": "version", "type": "string" },
      { "name": "chainId", "type": "uint256" },
      { "name": "verifyingContract", "type": "address" }
    ],
    "AgentAct": [
      { "name": "statement", "type": "string" },
      { "name": "legalName", "type": "string" },
      { "name": "filingNumber", "type": "string" },
      { "name": "agentId", "type": "uint256" },
      { "name": "legalBody", "type": "address" },
      { "name": "record", "type": "string" },
      { "name": "grantDigest", "type": "bytes32" },
      { "name": "kind", "type": "string" },
      { "name": "amountUsd", "type": "string" },
      { "name": "counterpartyLegalBody", "type": "address" },
      { "name": "contentHash", "type": "bytes32" },
      { "name": "guardianWallet", "type": "address" },
      { "name": "issuedAt", "type": "uint256" },
      { "name": "signBefore", "type": "uint256" }
    ]
  },
  "primaryType": "AgentAct",
  "message": {
    "statement": "This document is an act made in the name of the Company named here, through the agent named here, under the grant whose digest is recited here, in the form of sections 5.4 and 5.6 of the Legal Body Charter of the Legal Body named here. It is signed with the Agent Key. Where a Guardian Wallet is named here, it is signed with the Guardian Wallet too: each signs this same document before the time stated here, a signature given after that time has no effect, and an act so signed binds the Company where a grant in force calls for that signature. A signature on this document counts for no other document. What the agent may do is read in the record named here.",
    "legalName": "Example Holdings DAO LLC",
    "filingNumber": "TEST-0001",
    "agentId": "42",
    "legalBody": "0x00000000000000000000000000000000000B0d1E",
    "record": "https://api.example.test/legal-bodies/by-agent/42",
    "grantDigest": "0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1",
    "kind": "buy",
    "amountUsd": "150.00",
    "counterpartyLegalBody": "0x0000000000000000000000000000000000000000",
    "contentHash": "0x4546e7db6864556e5d3a2e46b6fdac369ebba7567908fe56f93e354bf22d8f3d",
    "guardianWallet": "0x0000000000000000000000000000000000000000",
    "issuedAt": "1791396000",
    "signBefore": "1791399600"
  }
}
```

Its EIP-712 digest, what the Agent Key signs:

```text
0x9ba36addb37a2b5213d220f035a96aa530ba00a12d655f96c5fbb898afe7d66a
```

Compute it yourself from the document above (with viem, `hashTypedData(typedData)`) before you rely on your own code.

## What a check does not tell

A check answers about the document as it states itself: "within the grant" is always "within what the document states of itself", and every limit is declared. Every result holds the five sentences marked always, then each other one whose case applies, in this order. A document refused by one of checks 1 to 7 gets the five only.

| When | Sentence |
| --- | --- |
| always | Every limit of the grant is declared: nothing of Novi Corpus's stops the agent from exceeding it. |
| always | The amount is the one the document states. Compare it with what the document is about. |
| always | The kind of act is the one the document states. What the content amounts to is not read. |
| always | When each signature was given: only that it is shown before the time the document states. |
| always | The grant, the Agent Key's state and the Guardian Wallet are read from the record's Charter block, which Novi Corpus does not sign. |
| The content was not given | The content was not given, so its hash was not compared. |
| The kind is `buy`, `pay` or `engageContractor`, and the grant lets the agent make the act alone | The amount per thirty days: this record keeps no list of an agent's acts, so the acts of the last thirty days cannot be added up. |
| The Agent Key's signature was accepted under ERC-1271 | An account that holds code accepted the signature at the block read. Who controls such an account can change. |
| The document names a Guardian Wallet, and the manifest was not read | The Guardian Wallet was read from the record's Charter block and was not held to the manifest the legal body commits to. |
| The grant the document recites reads `active_legal_body`, and the document names a legal body that is neither the zero address nor the agent's own, whatever the verdict | The counterparty's legal body is the one the document states. The check tells whether it reads active in the record, not whether it is the legal body of the party the agent deals with: compare the two. |

## What to keep

A check tells what the record showed at the moment it was made. A check made later tells nothing about an earlier moment, and the record gives no receipt of a check. When you rely on an act, keep what you read then:

* the signed act, as received;
* the whole answer of the lookup by agent: its statement is signed by Novi Corpus and dated;
* the answer of the lookup by address for the counterparty's legal body, when one was read;
* the Charter's text, when it was read;
* the form's document;
* the content the act is about.

## What is not offered yet

| What | What stands in for it |
| --- | --- |
| A list of the acts that wait for the Guardian | The agent hands the document to the Guardian by a channel of their own, and the Guardian signs it on the page `/legal-body/sign-act` (see [How the Guardian signs beside the agent](#how-the-guardian-signs-beside-the-agent)) and hands it back. |
| Receipts of a check, signed by the record | Your own check, at the moment you rely on the act, and what you keep. |
| A route of the API or an MCP tool that checks an act | The script, the reference check and this page. |
| Invoices: their numbers, a page to pay, matching a payment to an invoice | An invoice is an act of kind `issueInvoice` whose content is the invoice. The form says nothing of where it is paid: read the wallet to pay in the record at the time of payment, in the `treasury` block of the lookup. |
| A price source | `not stated`, above every amount. |
| A signed grant | The `charter` block is not signed, and the check says so. |

## Contract accounts

The Agent Key may be a contract account: the statement's `agentWalletIsContract` is then `true`. An account whose only code is an EIP-7702 delegation keeps the flag `false`, and its own key still signs with a plain signature. The Agent Key's signature is checked as the identity registry and the legal-body factory check one: a signature wrapped under ERC-6492 is refused; 65 bytes that recover, by plain ECDSA, to the Agent Key are accepted, which covers a key that delegated its account under EIP-7702; any other signature is taken to a node, which reads at one block whether the account holds code and asks its `isValidSignature(digest, signature)`, and only the answer `0x1626ba7e` accepts. A check with no node cannot tell (`node_needed`), and never answers yes or no. The answer holds for the block read, which the result names, and who controls such an account can change. The Guardian Wallet is always a key: its signature is a plain one.
