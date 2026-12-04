import {
  AGENT_ACT_AMOUNT_NOT_STATED,
  AGENT_ACT_AMOUNT_PATTERN,
  type AgentActKind,
} from "./agentAct";
import type { GrantChoices } from "./grant";

/**
 * WHAT A GRANT SAYS OF ONE ACT: for a grant's choices, the kind of act a document states and the
 * amount it states, whether the agent may make the act alone, only with the Guardian Wallet's
 * signature beside the agent's, or not at all. A pure function, beside the form
 * (`agentAct.ts`): the check of an act (`agentActCheck.ts`) reads the grant's choices from the
 * grant's canonical form and asks this.
 *
 * It reads the setting of the kind and its amount per act, and nothing else of the grant: the
 * counterparties, the end and the state of the grant are the check's own steps. It never reads the
 * amount per thirty days: this record keeps no list of an agent's acts, so one act cannot be held
 * to it, and the check says so in what it cannot tell. Every limit is declared.
 *
 * The answer does not look at signatures. A kind the grant does not allow, or an amount it does
 * not allow above, stays outside the grant also when the Guardian Wallet signed (section 5.1 of the
 * Charter: an act outside a grant is not the Company's act whether or not the Guardian Wallet also
 * signs it).
 *
 * Amounts are compared as whole cents in integers (BigInt), never as floating numbers. The grant's
 * amounts are whole US dollars; the document's is US dollars with two decimals, or the words
 * `not stated`, which is above every amount (section 5.2 of the Charter: the record names no price
 * source).
 */

/** How a grant allows an act: the agent alone, or only with the Guardian Wallet's signature beside
 *  the agent's. */
export type GrantAllows = "agent_alone" | "with_guardian_signature";
/** Why a grant does not allow an act: the check's own reason words. */
export type GrantRefuses = "kind_not_allowed" | "amount_above_limit";
/** What a grant says of one act. */
export type GrantSays = GrantAllows | GrantRefuses;

const CENTS_PER_DOLLAR = 100n;

/**
 * What the grant whose choices are `choices` says of an act of `kind` for `amountUsd`, as the table
 * of the check reads it:
 * - `provideServices`, `acceptEngagement`, `issueInvoice`, `buy`, `pay`, `engageContractor`: not
 *   allowed, `kind_not_allowed`; an amount at most the amount per act, `agent_alone`; above it, or
 *   not stated, `with_guardian_signature` or `amount_above_limit`, as the grant's `above` says.
 * - `receivePayment`: not allowed, `kind_not_allowed`; allowed, `agent_alone` for any amount, since
 *   the grant names none for it.
 * - `employ`, `borrow`, `guarantee`, `transferProperty`: `not_allowed`, `kind_not_allowed`;
 *   `guardian_signature`, `with_guardian_signature` for any amount; `alone`, `agent_alone` at most
 *   the amount per act and `with_guardian_signature` above it or not stated.
 *
 * Throws for a kind that is not one of the eleven, or an amount that is neither US dollars with two
 * decimals nor `not stated`: the check refuses both before it asks (`kind_unknown`,
 * `amount_malformed`), so either is a bug in the caller, never an answer.
 */
export function actUnderGrant(
  choices: GrantChoices,
  kind: AgentActKind,
  amountUsd: string,
): GrantSays {
  const cents = amountInCents(amountUsd);
  switch (kind) {
    case "provideServices":
    case "acceptEngagement":
    case "issueInvoice":
    case "buy":
    case "pay":
    case "engageContractor": {
      const setting = choices.acts[kind];
      if (!setting.allowed) return "kind_not_allowed";
      if (withinPerAct(cents, setting.perAct)) return "agent_alone";
      return setting.above === "guardian_signature"
        ? "with_guardian_signature"
        : "amount_above_limit";
    }
    case "receivePayment":
      return choices.acts.receivePayment.allowed ? "agent_alone" : "kind_not_allowed";
    case "employ":
    case "borrow":
    case "guarantee":
    case "transferProperty": {
      const setting = choices.heavyActs[kind];
      if (setting.mode === "not_allowed") return "kind_not_allowed";
      if (setting.mode === "guardian_signature") return "with_guardian_signature";
      if (setting.mode === "alone")
        return withinPerAct(cents, setting.perAct) ? "agent_alone" : "with_guardian_signature";
      throw new Error("actUnderGrant: the grant's mode for this act is not one a grant has");
    }
    default:
      throw new Error("actUnderGrant: the kind is not one of the eleven kinds a grant names");
  }
}

/** The amount in whole cents, or null for `not stated`. Throws for an amount not in the form. */
function amountInCents(amountUsd: string): bigint | null {
  if (amountUsd === AGENT_ACT_AMOUNT_NOT_STATED) return null;
  if (!AGENT_ACT_AMOUNT_PATTERN.test(amountUsd))
    throw new Error(
      "actUnderGrant: the amount is neither US dollars with two decimals nor the words: not stated",
    );
  return BigInt(amountUsd.replace(".", ""));
}

/** Whether an amount is stated and is at most `perAct` whole US dollars. Not stated is above every
 *  amount. */
function withinPerAct(cents: bigint | null, perAct: number): boolean {
  return cents !== null && cents <= BigInt(perAct) * CENTS_PER_DOLLAR;
}
