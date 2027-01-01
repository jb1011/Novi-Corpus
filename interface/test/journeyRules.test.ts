/** The rules of what the agent may do, and of the company's names and purpose. */
import { describe, expect, test } from "vitest";
import type { ActKey, ActLineState, GrantFormState } from "@/lib/legalBody/grantForm";
import {
  NAME_MAX,
  PURPOSE_MAX,
  filedNameOf,
  nameProblems,
  purposeProblem,
} from "@/lib/journey/company";
import {
  actsOn,
  calendarDay,
  emptyPermissions,
  grantJson,
  heavierOn,
  limitsToRepeat,
  permissionsProblem,
  permissionsProblems,
  repeatLimits,
  sharedLimits,
  signingExamples,
  toggleAct,
  wholeDollars,
  type Permissions,
} from "@/lib/journey/permissions";
import { samplePermissions } from "@/lib/journey/samples";

const TODAY = "2026-12-29";
const problemOf = (permissions: Permissions) => permissionsProblem(permissions, TODAY)?.problem ?? null;
const having = (...acts: ActKey[]): Permissions => acts.reduce(toggleAct, emptyPermissions());
const giving = (permissions: Permissions, act: ActKey, more: Partial<ActLineState>): Permissions => ({
  ...permissions,
  acts: { ...permissions.acts, [act]: { ...permissions.acts[act], ...more } },
});

describe("what the agent may do", () => {
  test("starts with nothing switched on and nothing filled in", () => {
    const empty = emptyPermissions();
    expect(actsOn(empty)).toEqual([]);
    for (const line of Object.values(empty.acts))
      expect(line).toEqual({ allowed: false, perAct: "", per30Days: "", above: "" });
    expect(permissionsProblems(empty, TODAY)).toEqual([{ problem: "noAct", line: null }]);
    expect(JSON.stringify(grantJson(empty))).not.toMatch(/perAct|per30Days/);
  });

  test("invoices bring payments with them, and leave with them", () => {
    const invoices = having("issueInvoice");
    expect(actsOn(invoices)).toEqual(["issueInvoice", "receivePayment"]);
    expect(actsOn(toggleAct(invoices, "receivePayment"))).toEqual([]);
    const whole = giving(invoices, "issueInvoice", { perAct: "500", above: "not_allowed" });
    expect(permissionsProblems(giving(whole, "receivePayment", { allowed: false }), TODAY)).toEqual([
      { problem: "invoicesNeedPayments", line: "receivePayment" },
    ]);
  });

  test("receiving payments alone needs no amount", () => {
    expect(problemOf(having("receivePayment"))).toBeNull();
  });

  test("every other act needs an amount per act, and allows nothing above it until the box is ticked", () => {
    const jobs = having("acceptEngagement");
    expect(jobs.acts.acceptEngagement.above).toBe("not_allowed");
    expect(problemOf(jobs)).toBe("perAct");
    const amount = giving(jobs, "acceptEngagement", { perAct: "500" });
    expect(problemOf(amount)).toBeNull();
    expect(problemOf(giving(amount, "acceptEngagement", { above: "guardian_signature" }))).toBeNull();
    // A line with no answer above it, as an older preview kept it, is still asked about.
    expect(problemOf(giving(amount, "acceptEngagement", { above: "" }))).toBe("above");
  });

  test("turning an act off and on again keeps the founder's answer above its limit", () => {
    const signed = giving(having("acceptEngagement"), "acceptEngagement", { above: "guardian_signature" });
    const again = toggleAct(toggleAct(signed, "acceptEngagement"), "acceptEngagement");
    expect(again.acts.acceptEngagement.above).toBe("guardian_signature");
    expect(having("receivePayment").acts.receivePayment.above).toBe("");
  });

  test.each(["buy", "pay", "engageContractor"] as const)(
    "%s also needs thirty days, never below one act",
    (act) => {
      const spend = giving(having(act), act, { perAct: "500", above: "guardian_signature" });
      expect(problemOf(spend)).toBe("per30Days");
      expect(problemOf(giving(spend, act, { per30Days: "499" }))).toBe("per30DaysBelowPerAct");
      expect(problemOf(giving(spend, act, { per30Days: "500" }))).toBeNull();
    },
  );

  test("each act has its own amount: one says nothing about another", () => {
    const both = giving(having("issueInvoice", "pay"), "issueInvoice", {
      perAct: "5,000",
      above: "guardian_signature",
    });
    expect(permissionsProblems(both, TODAY)).toEqual([{ problem: "perAct", line: "pay" }]);
    const whole = giving(both, "pay", { perAct: "200", per30Days: "20 000", above: "not_allowed" });
    expect(grantJson(whole).acts).toMatchObject({
      issueInvoice: { allowed: true, perAct: 5000, above: "guardian_signature" },
      receivePayment: { allowed: true },
      pay: { allowed: true, perAct: 200, per30Days: 20000, above: "not_allowed" },
      buy: { allowed: false },
    });
  });

  test("an amount is a whole number of dollars", () => {
    for (const [typed, read] of [
      ["1", 1],
      [" 500 ", 500],
      ["1,000", 1000],
      ["1 250 000", 1250000],
      ["0", null],
      ["05", null],
      ["1.5", null],
      ["1,5", null],
      ["1,00", null],
      ["-3", null],
      ["", null],
      ["9".repeat(20), null],
    ] as const)
      expect(wholeDollars(typed), typed).toBe(read);
  });

  test("a limit has a most", () => {
    const jobs = giving(having("acceptEngagement"), "acceptEngagement", { above: "not_allowed" });
    expect(problemOf(giving(jobs, "acceptEngagement", { perAct: "1,000,000,000" }))).toBeNull();
    expect(problemOf(giving(jobs, "acceptEngagement", { perAct: "1000000001" }))).toBe("tooMuch");
  });

  test("the preview's sample follows the rules, with amounts that differ", () => {
    expect(problemOf(samplePermissions())).toBeNull();
    expect(sharedLimits(samplePermissions())).toBeNull();
  });
});

describe("the same limit for the other acts", () => {
  const on = having("provideServices", "issueInvoice", "buy");
  const first = giving(on, "provideServices", { perAct: "500", above: "guardian_signature" });

  test("is offered once one limit is whole and another act has none", () => {
    expect(limitsToRepeat(on)).toBeNull();
    // An amount is a whole limit: above it, nothing until the box is ticked.
    expect(limitsToRepeat(giving(on, "provideServices", { perAct: "500" }))).toEqual({
      from: "provideServices",
      to: ["issueInvoice", "buy"],
    });
    expect(limitsToRepeat(first)).toEqual({ from: "provideServices", to: ["issueInvoice", "buy"] });
  });

  test("gives what the founder typed, and never writes over what they typed elsewhere", () => {
    const started = giving(first, "issueInvoice", { perAct: "9000" });
    const repeated = repeatLimits(started, "provideServices");
    expect(repeated.acts.issueInvoice).toEqual(started.acts.issueInvoice);
    expect(repeated.acts.buy).toMatchObject({ perAct: "500", above: "guardian_signature" });
    // Nobody typed an amount over thirty days, so it is still asked for.
    expect(repeated.acts.buy.per30Days).toBe("");
    expect(repeated.acts.pay).toEqual(emptyPermissions().acts.pay);
    expect(limitsToRepeat(repeated)).toBeNull();
  });

  test("an amount over thirty days goes to the acts that spend, and only there", () => {
    const spend = giving(having("buy", "pay", "acceptEngagement"), "buy", {
      perAct: "300",
      per30Days: "2000",
      above: "not_allowed",
    });
    const repeated = repeatLimits(spend, "buy");
    expect(repeated.acts.pay.per30Days).toBe("2000");
    expect(repeated.acts.acceptEngagement.per30Days).toBe("");
    expect(permissionsProblems(repeated, TODAY)).toEqual([]);
  });

  test("one sentence holds for all the acts only when they all have the same limit", () => {
    const same = repeatLimits(first, "provideServices");
    const whole = giving(same, "buy", { per30Days: "2000" });
    expect(sharedLimits(whole)).toEqual({
      perAct: 500,
      per30Days: 2000,
      above: "guardian_signature",
    });
    expect(sharedLimits(giving(whole, "buy", { above: "not_allowed" }))).toBeNull();
  });
});

describe("the examples of what a signature is worth", () => {
  const { notOn } = signingExamples(emptyPermissions());

  test("carry no amount before a whole limit is given", () => {
    expect(signingExamples(emptyPermissions()).on).toBeNull();
    expect(notOn).not.toBeNull();
    expect(signingExamples(giving(having("buy"), "buy", { perAct: "300" })).on).toBeNull();
  });

  test("take an act that is on with its own amount, and one that is not on", () => {
    const sample = samplePermissions();
    const { on, notOn: off } = signingExamples(sample);
    expect(on).toEqual({ act: "issueInvoice", perAct: 5000, above: "guardian_signature" });
    expect(sample.heavyActs[off as "borrow"].mode).toBe("not_allowed");
  });

  test("name nothing as not turned on once the founder turned everything on", () => {
    const sample = samplePermissions();
    const all: Permissions = {
      ...sample,
      acts: { ...sample.acts, pay: sample.acts.buy, engageContractor: sample.acts.buy },
      heavyActs: {
        employ: { mode: "guardian_signature", perAct: "" },
        borrow: { mode: "guardian_signature", perAct: "" },
        guarantee: { mode: "guardian_signature", perAct: "" },
        transferProperty: { mode: "guardian_signature", perAct: "" },
      },
    };
    expect(signingExamples(all).notOn).toBeNull();
  });
});

describe("the three more settings", () => {
  const sample = samplePermissions();
  const problems = (more: Partial<GrantFormState>) =>
    permissionsProblems({ ...sample, ...more }, TODAY);

  test("stand as the screen says they do, until the founder changes them", () => {
    const empty = emptyPermissions();
    expect([empty.counterparties, empty.ends]).toEqual(["anyone", "none"]);
    expect(Object.values(empty.heavyActs).every(({ mode }) => mode === "not_allowed")).toBe(true);
    expect(heavierOn(sample)).toEqual([]);
    const borrow = { mode: "guardian_signature" as const, perAct: "" };
    expect(heavierOn({ ...sample, heavyActs: { ...sample.heavyActs, borrow } })).toEqual(["borrow"]);
  });

  test("says which line is wrong, one problem a line, in the order of the screen", () => {
    const acts = {
      ...sample.acts,
      provideServices: { ...sample.acts.provideServices, above: "" as const },
      buy: { ...sample.acts.buy, per30Days: "10" },
    };
    const heavyActs = { ...sample.heavyActs, borrow: { mode: "alone" as const, perAct: "" } };
    expect(problems({ acts, heavyActs, counterparties: "", ends: "" })).toEqual([
      { problem: "above", line: "provideServices" },
      { problem: "per30DaysBelowPerAct", line: "buy" },
      { problem: "perAct", line: "borrow" },
      { problem: "counterparties", line: "counterparties" },
      { problem: "ends", line: "ends" },
    ]);
  });

  test("a heavier act alone is enough", () => {
    const none = emptyPermissions();
    const employ = { mode: "guardian_signature" as const, perAct: "" };
    expect(problemOf({ ...none, heavyActs: { ...none.heavyActs, employ } })).toBeNull();
  });

  test("the last day exists, comes after today, and is sent as a calendar day", () => {
    const ends = (endsOn: string) => problems({ ends: "date", endsOn })[0]?.problem ?? null;
    expect(ends("2027-6-30")).toBeNull();
    expect(ends("2026-12-30")).toBeNull();
    expect(ends("2026-12-29")).toBe("endsPast");
    for (const typed of ["", "--", "2027-2-30", "2027-13-1", "27-1-1", "2027-1-"])
      expect(ends(typed), typed).toBe("endsOn");
    expect(calendarDay("2028-2-29")).toBe("2028-02-29");
    expect(grantJson({ ...sample, ends: "date", endsOn: "2027-6-3" }).endsOn).toBe("2027-06-03");
  });
});

describe("the company", () => {
  test("three different names are needed", () => {
    expect(nameProblems(["Atlas Freight", "", ""])).toEqual([null, "missing", "missing"]);
    expect(nameProblems(["Atlas Freight", "atlas  freight", "North"])).toEqual([
      null,
      "repeated",
      null,
    ]);
    expect(nameProblems(["Atlas Freight", "Atlas Desk", "North"])).toEqual([null, null, null]);
  });

  test("a name is typed without its ending", () => {
    for (const typed of ["Atlas DAO LLC", "Atlas LLC", "Atlas, L.L.C.", "Atlas DAO", "LLC", "Atlas limited liability company"])
      expect(nameProblems([typed])[0], typed).toBe("ending");
    // The letters inside a word are not an ending.
    expect(nameProblems(["Cacao"])[0]).toBeNull();
    expect(filedNameOf(" Atlas Freight ")).toBe("Atlas Freight DAO LLC");
  });

  test("a name fits the register with its ending, in letters the state takes", () => {
    expect(nameProblems(["a".repeat(NAME_MAX)])[0]).toBeNull();
    expect(nameProblems(["a".repeat(NAME_MAX + 1)])[0]).toBe("tooLong");
    expect(nameProblems(["Atlas_Freight"])[0]).toBe("character");
  });

  test("the purpose is 50 characters at most", () => {
    expect(PURPOSE_MAX).toBe(50);
    expect(purposeProblem(" ")).toBe("missing");
    expect(purposeProblem("a".repeat(50))).toBeNull();
    expect(purposeProblem("a".repeat(51))).toBe("tooLong");
  });
});
