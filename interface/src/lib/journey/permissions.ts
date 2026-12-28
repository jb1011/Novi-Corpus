/**
 * The short form of what the agent may do: seven kinds of act, one amount per act, one amount over
 * thirty days, and what happens above them.
 *
 * It starts empty, and nothing here proposes a value. The acts and the kind of amount each takes
 * are the server's (`ACT_LINES`). The rules are the server's too, checked here so that the founder
 * sees them while choosing: one act at least; invoices need payments; an amount in whole US
 * dollars; thirty days never below one act; a choice for what is above.
 */
import { ACT_LINES, type Above, type ActKey } from "@/lib/legalBody/grantForm";

export type Permissions = {
  acts: Record<ActKey, boolean>;
  /** The text typed. */
  perAct: string;
  per30Days: string;
  above: "" | Above;
};

export type PermissionsProblem =
  | "noAct"
  | "invoicesNeedPayments"
  | "perAct"
  | "per30Days"
  | "per30DaysBelowPerAct"
  | "above";

export function emptyPermissions(): Permissions {
  return {
    acts: {
      provideServices: false,
      acceptEngagement: false,
      issueInvoice: false,
      receivePayment: false,
      buy: false,
      pay: false,
      engageContractor: false,
    },
    perAct: "",
    per30Days: "",
    above: "",
  };
}

/** Switches one act. Invoices bring payments with them, and leave with them. */
export function toggleAct(permissions: Permissions, act: ActKey): Permissions {
  const on = !permissions.acts[act];
  const acts = { ...permissions.acts, [act]: on };
  if (act === "issueInvoice" && on) acts.receivePayment = true;
  if (act === "receivePayment" && !on) acts.issueInvoice = false;
  return { ...permissions, acts };
}

export function actsOn(permissions: Permissions): ActKey[] {
  return ACT_LINES.filter(({ key }) => permissions.acts[key]).map(({ key }) => key);
}

/** Receiving payments takes no amount. Every other act does. */
export function needsPerAct(permissions: Permissions): boolean {
  return ACT_LINES.some(({ key, kind }) => kind !== "flag" && permissions.acts[key]);
}

/** Buying, paying and hiring also take an amount over thirty days. */
export function needsPer30Days(permissions: Permissions): boolean {
  return ACT_LINES.some(({ key, kind }) => kind === "spend" && permissions.acts[key]);
}

/** A whole number of US dollars, at least 1, or null. */
export function wholeDollars(typed: string): number | null {
  const text = typed.trim();
  if (!/^[1-9][0-9]*$/.test(text)) return null;
  const amount = Number(text);
  return Number.isSafeInteger(amount) ? amount : null;
}

/** The first thing missing or wrong, in the order the form shows it, or null. */
export function permissionsProblem(permissions: Permissions): PermissionsProblem | null {
  if (actsOn(permissions).length === 0) return "noAct";
  if (permissions.acts.issueInvoice && !permissions.acts.receivePayment)
    return "invoicesNeedPayments";
  if (!needsPerAct(permissions)) return null;
  const perAct = wholeDollars(permissions.perAct);
  if (perAct === null) return "perAct";
  if (needsPer30Days(permissions)) {
    const per30Days = wholeDollars(permissions.per30Days);
    if (per30Days === null) return "per30Days";
    if (per30Days < perAct) return "per30DaysBelowPerAct";
  }
  return permissions.above === "" ? "above" : null;
}
