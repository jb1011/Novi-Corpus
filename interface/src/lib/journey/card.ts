/** What the card shows: the legal body as it stands, drawn from the state. Nothing is on it that
 *  is not true yet. */
import { filedNameOf } from "./company";
import {
  CHECKS,
  isFiled,
  type CheckKey,
  type JourneyState,
  type Screen,
} from "./state";
import { actsOn, needsPer30Days, needsPerAct, permissionsProblem, wholeDollars } from "./permissions";
import { isStill } from "./steps";
import { CARD } from "./words";

export type CardLine = "name" | "does" | "may" | "company" | "guardian" | "kit";
export type CardStatus = "draft" | "filing" | "filed" | "live";

export type Card = {
  /** The name typed, or null while there is none. */
  name: string | null;
  does: string | null;
  may: string | null;
  company: { name: string; number: string | null } | null;
  checks: { check: CheckKey; passed: boolean }[];
  guardian: string;
  kit: "none" | "kept" | "recoverable";
  status: CardStatus;
  /** The agent's wallet is on its identity: its mark fills in. */
  filled: boolean;
  sealed: boolean;
  /** The line the open question writes on. */
  writing: CardLine | null;
  /** The card lies flat: nothing moves on this screen. */
  still: boolean;
};

const WRITES: Partial<Record<Screen, CardLine>> = {
  name: "name",
  does: "does",
  may: "may",
  hasCompany: "company",
  companyName: "company",
  person: "guardian",
  residence: "guardian",
  identity: "guardian",
  reach: "guardian",
  kit: "kit",
};

/** The question a line of the card opens again. */
export const LINE_OPENS: Record<CardLine, Screen> = {
  name: "name",
  does: "does",
  may: "may",
  company: "companyName",
  guardian: "person",
  kit: "kit",
};

/** 1250000 as 1,250,000. Not `toLocaleString`, whose output depends on the machine. */
export function groupDigits(amount: number): string {
  return String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function mayLine(state: JourneyState): string | null {
  const permissions = state.permissions;
  const acts = actsOn(permissions);
  if (acts.length === 0) return null;
  const list = CARD.acts(acts);
  // While an amount or a choice is still missing, the acts are said alone: half a limit is no limit.
  if (permissionsProblem(permissions) !== null || !needsPerAct(permissions)) return list;
  const perAct = groupDigits(wholeDollars(permissions.perAct)!);
  const per30Days = needsPer30Days(permissions)
    ? groupDigits(wholeDollars(permissions.per30Days)!)
    : null;
  return `${list} ${CARD.limits(perAct, per30Days, permissions.above === "guardian_signature")}`;
}

export function cardOf(state: JourneyState): Card {
  const passed = CHECKS.filter((check) => state.checks[check] === "passed").length;
  const firstName = state.companyNames[0].trim();
  const paid = state.paymentReference !== null;
  const status: CardStatus = state.live
    ? "live"
    : isFiled(state)
      ? "filed"
      : paid
        ? "filing"
        : "draft";
  return {
    name: state.agentName.trim() || null,
    does: state.agentDoes.trim() || null,
    may: mayLine(state),
    company:
      state.filedName !== null
        ? { name: state.filedName, number: state.filingNumber }
        : firstName === ""
          ? null
          : { name: filedNameOf(firstName), number: null },
    checks: CHECKS.map((check) => ({ check, passed: state.checks[check] === "passed" })),
    guardian: CARD.guardian(passed, CHECKS.length),
    // The account that the kit recovers exists only after the payment.
    kit: !state.kitKept ? "none" : paid ? "recoverable" : "kept",
    status,
    filled: state.walletWritten,
    sealed: state.live,
    writing: WRITES[state.screen] ?? null,
    still: isStill(state.screen),
  };
}
