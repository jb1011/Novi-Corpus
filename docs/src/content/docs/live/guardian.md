---
title: "The guardian"
description: "The one person who answers for the company, how World ID checks them, and what they can do."
section: "minimal-novi"
register: "plain"
network: "arc-mainnet"
reviewed: 2026-12-07
---

<!-- Sources: the HonKit pages product/guardian.md and identity/world.md, with the fact fixes of audit note B (guardian rows 1, 15, 16; World rows 1 to 9; "the mainnet guardian"); LegalBodyFactory.sol (guardian-signed amendments, 48 hours to 30 days, only the guardian dissolves). The testnet controls moved to /testnet/treasury-product/ and AgentBook to /testnet/agentbook/. Rewritten in full at step 2 (design 3.3). -->

The guardian is the one person who answers for the company and its agents. In the record, the guardian is a wallet: the one you sign in with. World ID shows the guardian is one real person; an identity check says who. The name is held, never published.

## World ID

- World ID gives Novi Corpus a number that is the same each time you prove yourself to us, and different for any other app. It sends us no name, image or document.
- One person can hold one account. That account can be the guardian of several companies and agents.
- A legal body needs a World ID credential from an Orb, a passport or a Japanese My Number Card, unless Novi Corpus admitted the account without World ID (below). Credentials that only prove a device are refused.
- A waiver is never accepted for a legal body.
- Novi Corpus can admit an account without World ID, as an exception it grants one account at a time. On mainnet that guardian still passes the identity check.

## Before the identity check

- **The notice.** Before the identity check starts, you are shown [what Novi Corpus holds about you](/policies/guardian-notice/). It is shown to you again before you sign the adoption message.
- **Where you live.** You are asked with the identity check: the country where you have your home and, in the United States, the state.
- **Who the beta takes.** Guardians who live in the United States or the United Kingdom. During the beta the service is not offered in North Carolina.
- **If you move.** Tell Novi Corpus before your next order. What you already recorded stays.
- **A second answer.** If you first told Novi Corpus a place where the service is not offered, and then one where it is, the second answer is checked by hand, which can take up to two working days.

## What the guardian can do

- **Approve the agreement**, and sign every change to it. A change waits in public at least two days and at most a month, and the guardian can stop it. A change the guardian did not sign cannot happen.
- **Approve an upgrade of the legal body's code.** Novi Corpus publishes versions of the code. Only the guardian's signature moves a legal body to one, after the same wait as a change to the agreement, and the guardian can cancel it. See [Change, revoke or dissolve](/live/lifecycle/).
- **Close the legal body.** Only the guardian can start it. Closing the legal body does not dissolve the company.
- **Run the company's pot, and stop it.** The pot is a wallet only your wallet owns, with an allowance for your agent's key. Revoking or narrowing a grant (what you declare your agent may do), and a grant's last day, do not stop that allowance: stop the allowance too, from the legal body's page.

Novi Corpus cannot change, close or empty a legal body on its own.

## Before a grant is signed

A grant is what you declare your agent may do. Before your wallet is asked to sign one, Novi Corpus emails you.

- **Your address.** You record it yourself, signed in, before you sign. If Novi Corpus formed your company, the address you gave then is offered; it is used once you confirm it. Novi Corpus sends no code to confirm it: keep it right.
- **The notice.** It says a grant was asked for with your wallet, what it allows, and that nothing is in force yet but can be within minutes. Your wallet is asked to sign only once the notice is sent.
- **A new address.** The address it replaces is told too, for seven days. Change it on a Monday: a grant asked for that Wednesday is told to both. So one change of address does not cut off the address you had. If it is changed again within those seven days, the address that stays told is the one from before the first change.
- **The link.** It works for 30 days. Until the creation of the legal body starts, it can cancel the request. After that, only your wallet's signature can revoke the grant: the page shows how, and lets you tell Novi Corpus if you cannot sign. Anyone with the link can cancel, so do not forward the email.
- **Later changes.** Novi Corpus also emails you when your wallet narrows or revokes a grant, with a link to tell Novi Corpus if it was not you. When a pot was noted, it says what to do about the pot's allowance.

## Keep the wallet safe

The guardian's wallet is fixed. If you lose it, you lose the power to approve changes and upgrades and to close the legal body. A hardware wallet is advised.
