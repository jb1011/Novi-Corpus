/**
 * Simplified or Pro on the form a company path: when the choice is asked, what a stored value
 * may be, and the defaults the simplified path fills in.
 */
import { describe, expect, test } from "vitest";
import {
  SIMPLIFIED_INDUSTRY,
  SIMPLIFIED_PURPOSE,
  resolvedFormMode,
  askFormModeBeforeGrant,
  simplifiedCapProblem,
  simplifiedCompanyIntake,
  simplifiedGrantState,
  simplifiedNames,
  withSimplifiedFirstName,
} from "@/lib/legalBody/formMode";
import { emptyCompanyIntake, isCompanyIntakeValid, industryIndex } from "@/lib/formation/companyIntake";
import { emptyGrantFormState, grantFromState } from "@/lib/legalBody/grantForm";
import { FALLBACK_INTAKE_RULES } from "@/lib/formation/companyIntake";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";

const KNOWN = industryIndex(["Software development", "Consulting"]);

describe("resolvedFormMode", () => {
  test("the declare door never asks, and never simplifies", () => {
    expect(resolvedFormMode({ door: "declare", formMode: null, companyId: null })).toBe("pro");
    expect(resolvedFormMode({ door: "declare", formMode: "simplified", companyId: null })).toBe("pro");
  });

  test("the form door with no pick and no company yet asks", () => {
    expect(resolvedFormMode({ door: "form", formMode: null, companyId: null })).toBe("ask");
  });

  test("a pick is kept, and a company already there with no pick keeps the full forms", () => {
    expect(resolvedFormMode({ door: "form", formMode: "simplified", companyId: null })).toBe("simplified");
    expect(resolvedFormMode({ door: "form", formMode: "pro", companyId: "co_1" })).toBe("pro");
    expect(resolvedFormMode({ door: "form", formMode: null, companyId: "co_1" })).toBe("pro");
  });
});

describe("askFormModeBeforeGrant", () => {
  test("a formed company with no pick and no order still asks, before the grant is placed", () => {
    expect(askFormModeBeforeGrant({ door: "form", formMode: null, orderId: null })).toBe(true);
  });

  test("a pick, a placed order, or the declare door does not ask", () => {
    expect(askFormModeBeforeGrant({ door: "form", formMode: "simplified", orderId: null })).toBe(false);
    expect(askFormModeBeforeGrant({ door: "form", formMode: "pro", orderId: null })).toBe(false);
    expect(askFormModeBeforeGrant({ door: "form", formMode: null, orderId: "lbo_1" })).toBe(false);
    expect(askFormModeBeforeGrant({ door: "declare", formMode: null, orderId: null })).toBe(false);
  });
});

describe("simplified company defaults", () => {
  test("two alternate names follow the first, stay unique, and stay inside the length", () => {
    expect(simplifiedNames("Northwind", 120)).toEqual(["Northwind", "Northwind 2", "Northwind 3"]);
    const long = "A".repeat(120);
    const names = simplifiedNames(long, 120);
    expect(names[0]).toBe(long);
    expect(names[1].length).toBeLessThanOrEqual(120);
    expect(names[2].length).toBeLessThanOrEqual(120);
    expect(new Set(names).size).toBe(3);
  });

  test("an empty first name leaves the three names empty", () => {
    expect(simplifiedNames("", 120)).toEqual(["", "", ""]);
    expect(simplifiedNames("   ", 120)).toEqual(["", "", ""]);
  });

  test("purpose and industry are filled when empty, and a typed value is kept", () => {
    const filled = simplifiedCompanyIntake(emptyCompanyIntake(), KNOWN.known);
    expect(filled.businessPurpose).toBe(SIMPLIFIED_PURPOSE);
    expect(filled.industryLabel).toBe(SIMPLIFIED_INDUSTRY);
    const kept = simplifiedCompanyIntake(
      { names: ["", "", ""], businessPurpose: "Consulting for agents.", industryLabel: "Consulting" },
      KNOWN.known,
    );
    expect(kept.businessPurpose).toBe("Consulting for agents.");
    expect(kept.industryLabel).toBe("Consulting");
  });

  test("an industry the served list does not hold is not filled in", () => {
    const filled = simplifiedCompanyIntake(emptyCompanyIntake(), new Set(["Consulting"]));
    expect(filled.industryLabel).toBe("");
  });

  test("filling purpose and industry leaves names the person already typed", () => {
    const filled = simplifiedCompanyIntake(
      {
        names: ["Northwind", "Northwind Labs", "Northwind 3"],
        businessPurpose: "",
        industryLabel: "",
      },
      KNOWN.known,
    );
    expect(filled.names).toEqual(["Northwind", "Northwind Labs", "Northwind 3"]);
    expect(filled.businessPurpose).toBe(SIMPLIFIED_PURPOSE);
    expect(filled.industryLabel).toBe(SIMPLIFIED_INDUSTRY);
  });

  test("changing the first name refreshes alternates that were still the derived ones", () => {
    const start = withSimplifiedFirstName(emptyCompanyIntake(), "Northwind", FALLBACK_INTAKE_RULES);
    expect(start.names).toEqual(["Northwind", "Northwind 2", "Northwind 3"]);
    const next = withSimplifiedFirstName(start, "Southwind", FALLBACK_INTAKE_RULES);
    expect(next.names).toEqual(["Southwind", "Southwind 2", "Southwind 3"]);
  });

  test("an alternate the person edited is kept when the first name changes", () => {
    const start = withSimplifiedFirstName(emptyCompanyIntake(), "Northwind", FALLBACK_INTAKE_RULES);
    const edited = { ...start, names: ["Northwind", "Northwind Labs", "Northwind 3"] };
    const next = withSimplifiedFirstName(edited, "Southwind", FALLBACK_INTAKE_RULES);
    expect(next.names).toEqual(["Southwind", "Northwind Labs", "Southwind 3"]);
  });

  test("a filled simplified intake with a first name is valid once the industry is known", () => {
    const form = withSimplifiedFirstName(
      simplifiedCompanyIntake(emptyCompanyIntake(), KNOWN.known),
      "Northwind",
      FALLBACK_INTAKE_RULES,
    );
    expect(isCompanyIntakeValid(form, FALLBACK_INTAKE_RULES, KNOWN.known)).toBe(true);
  });
});

describe("simplified grant", () => {
  test("the preset allows work, jobs, invoices and payment, and nothing else", () => {
    const sent = grantFromState(simplifiedGrantState("500"));
    expect(sent).toEqual({
      acts: {
        provideServices: { allowed: true, perAct: 500, above: "guardian_signature" },
        acceptEngagement: { allowed: true, perAct: 500, above: "guardian_signature" },
        issueInvoice: { allowed: true, perAct: 500, above: "guardian_signature" },
        receivePayment: { allowed: true },
        buy: { allowed: false },
        pay: { allowed: false },
        engageContractor: { allowed: false },
      },
      heavyActs: {
        employ: { mode: "not_allowed" },
        borrow: { mode: "not_allowed" },
        guarantee: { mode: "not_allowed" },
        transferProperty: { mode: "not_allowed" },
      },
      counterparties: "anyone",
      endsOn: null,
    });
  });

  test("an empty cap is not a grant the form can send as a number", () => {
    const sent = grantFromState(simplifiedGrantState(""));
    expect(sent.acts).toMatchObject({
      provideServices: { allowed: true, above: "guardian_signature" },
    });
    expect((sent.acts as { provideServices: { perAct?: unknown } }).provideServices.perAct).toBeUndefined();
  });

  test("the cap is a whole number of dollars from 1 to the served greatest amount", () => {
    expect(simplifiedCapProblem("500", 1_000_000_000)).toBeNull();
    expect(simplifiedCapProblem("", 1_000_000_000)).toBe(LEGAL_BODY_COPY.formMode.capProblem);
    expect(simplifiedCapProblem("0", 1_000_000_000)).toBe(LEGAL_BODY_COPY.formMode.capProblem);
    expect(simplifiedCapProblem("1.5", 1_000_000_000)).toBe(LEGAL_BODY_COPY.formMode.capProblem);
    expect(simplifiedCapProblem("1000000001", 1_000_000_000)).toBe(
      fillCopy(LEGAL_BODY_COPY.formMode.capMax, { max: "1000000000" }),
    );
  });

  test("the empty grant form is unchanged: simplified is a separate state", () => {
    expect(emptyGrantFormState().acts.provideServices.allowed).toBe(false);
  });
});
