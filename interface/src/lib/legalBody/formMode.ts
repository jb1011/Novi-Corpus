/**
 * Simplified or Pro on the form a company path.
 *
 * The declare door keeps the full forms. On the form door, a new company with no pick asks;
 * a company already there with no pick keeps the full forms, so a thread started before this
 * choice is not interrupted. The simplified path fills in the usual company intake and a
 * common case grant; the person still names the company, gives their details, and sets one cap.
 */
import {
  canonicalizeIntakeText,
  stripEntityEnding,
  type CompanyIntakeForm,
  type IntakeRules,
} from "@/lib/formation/companyIntake";
import { emptyGrantFormState, type GrantFormState } from "@/lib/legalBody/grantForm";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import type { DoorChoice, FormMode } from "@/lib/legalBody/storage";

export type { FormMode };

/** The purpose the product already suggests on the company form. */
export const SIMPLIFIED_PURPOSE = "Operating autonomous software agents.";

/** The industry doola published for this product's common case, used only when the served list holds it. */
export const SIMPLIFIED_INDUSTRY = "Software development";

export type ResolvedFormMode = FormMode | "ask";

/** What the form door does with the stored pick. */
export function resolvedFormMode(p: {
  door: DoorChoice;
  formMode: FormMode | null;
  companyId: string | null;
}): ResolvedFormMode {
  if (p.door !== "form") return "pro";
  if (p.formMode !== null) return p.formMode;
  if (p.companyId !== null) return "pro";
  return "ask";
}

/**
 * A formed company that never picked still asks, until an order freezes the grant.
 * The company form is already past, so the grant, identity and wallet can still take the pick.
 */
export function askFormModeBeforeGrant(p: {
  door: DoorChoice;
  formMode: FormMode | null;
  orderId: string | null;
}): boolean {
  return p.door === "form" && p.formMode === null && p.orderId === null;
}

/** Three ranked names from the first: the first as typed, then two numbered alternates. */
export function simplifiedNames(first: string, maxLength: number): [string, string, string] {
  const base = canonicalizeIntakeText(first);
  if (!base) return ["", "", ""];
  const stem = stripEntityEnding(base) || base;
  const alternate = (n: 2 | 3): string => {
    const suffix = ` ${n}`;
    const room = Math.max(0, maxLength - suffix.length);
    const cut = stem.slice(0, room).trim();
    return `${cut}${suffix}`;
  };
  return [base, alternate(2), alternate(3)];
}

/** Purpose and industry filled when empty; names left as they are. */
export function simplifiedCompanyIntake(
  form: CompanyIntakeForm,
  known: ReadonlySet<string>,
): CompanyIntakeForm {
  return {
    names: form.names.length === 3 ? [...form.names] : ["", "", ""],
    businessPurpose: form.businessPurpose.trim() ? form.businessPurpose : SIMPLIFIED_PURPOSE,
    industryLabel: form.industryLabel.trim()
      ? form.industryLabel
      : known.has(SIMPLIFIED_INDUSTRY)
        ? SIMPLIFIED_INDUSTRY
        : "",
  };
}

/**
 * The first name changed: alternates that still match the previous derived pair are refreshed,
 * and an alternate the person edited is kept.
 */
export function withSimplifiedFirstName(
  form: CompanyIntakeForm,
  first: string,
  rules: IntakeRules,
): CompanyIntakeForm {
  const previous = simplifiedNames(form.names[0] ?? "", rules.nameMaxLength);
  const next = simplifiedNames(first, rules.nameMaxLength);
  const keep = (index: 1 | 2): string => {
    const current = form.names[index] ?? "";
    if (current === "" || current === previous[index]) return next[index];
    return current;
  };
  return { ...form, names: [first, keep(1), keep(2)] };
}

/** The common case grant: work, jobs, invoices and payment, one cap, until revoked. */
export function simplifiedGrantState(cap: string): GrantFormState {
  const state = emptyGrantFormState();
  const line = {
    allowed: true,
    perAct: cap,
    per30Days: "",
    above: "guardian_signature" as const,
  };
  state.acts.provideServices = { ...line };
  state.acts.acceptEngagement = { ...line };
  state.acts.issueInvoice = { ...line };
  state.acts.receivePayment = { allowed: true, perAct: "", per30Days: "", above: "" };
  state.counterparties = "anyone";
  state.ends = "none";
  return state;
}

const WHOLE = /^(?:[1-9][0-9]*)$/;

/** The one cap the simplified grant asks for. */
export function simplifiedCapProblem(cap: string, amountMax: number): string | null {
  if (!WHOLE.test(cap)) return LEGAL_BODY_COPY.formMode.capProblem;
  const n = Number(cap);
  if (!Number.isSafeInteger(n) || n > amountMax)
    return fillCopy(LEGAL_BODY_COPY.formMode.capMax, { max: String(amountMax) });
  return null;
}
