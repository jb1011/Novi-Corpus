/** The rules of what the agent may do, and of the company's names and purpose. */
import { describe, expect, test } from "vitest";
import { ACT_LINES, type GrantFormState } from "@/lib/legalBody/grantForm";
import {
  NAME_MAX,
  PURPOSE_MAX,
  filedNameOf,
  nameProblems,
  purposeProblem,
} from "@/lib/journey/company";
import {
  actsOn,
  emptyPermissions,
  calendarDay,
  fullFromShort,
  fullSaysMore,
  grantJson,
  grantProblems,
  permissionsProblem,
  sharedLimits,
  toggleLine,
  toggleAct,
  wholeDollars,
  type Permissions,
} from "@/lib/journey/permissions";
import { samplePermissions } from "@/lib/journey/samples";

const problemOf = (permissions: Permissions) => permissionsProblem(permissions)?.problem ?? null;
const having = (...acts: (typeof ACT_LINES)[number]["key"][]): Permissions =>
  acts.reduce(toggleAct, emptyPermissions());

describe("what the agent may do", () => {
  test("starts with nothing switched on and nothing filled in", () => {
    const empty = emptyPermissions();
    expect(actsOn(empty)).toEqual([]);
    expect([empty.perAct, empty.per30Days, empty.above]).toEqual(["", "", ""]);
    expect(problemOf(empty)).toBe("noAct");
  });

  test("invoices bring payments with them, and leave with them", () => {
    const invoices = having("issueInvoice");
    expect(actsOn(invoices)).toEqual(["issueInvoice", "receivePayment"]);
    expect(actsOn(toggleAct(invoices, "receivePayment"))).toEqual([]);
    const forced = { ...invoices, acts: { ...invoices.acts, receivePayment: false } };
    expect(problemOf(forced)).toBe("invoicesNeedPayments");
  });

  test("receiving payments alone needs no amount", () => {
    expect(problemOf(having("receivePayment"))).toBeNull();
  });

  test("every other act needs an amount per act and a choice above it", () => {
    const jobs = having("acceptEngagement");
    expect(problemOf(jobs)).toBe("perAct");
    expect(problemOf({ ...jobs, perAct: "500" })).toBe("above");
    expect(problemOf({ ...jobs, perAct: "500", above: "not_allowed" })).toBeNull();
  });

  test.each(["buy", "pay", "engageContractor"] as const)(
    "%s also needs thirty days, never below one act",
    (act) => {
      const spend = { ...having(act), perAct: "500", above: "guardian_signature" as const };
      expect(problemOf(spend)).toBe("per30Days");
      expect(problemOf({ ...spend, per30Days: "499" })).toBe("per30DaysBelowPerAct");
      expect(problemOf({ ...spend, per30Days: "500" })).toBeNull();
    },
  );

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
    const jobs = { ...having("acceptEngagement"), above: "not_allowed" as const };
    expect(problemOf({ ...jobs, perAct: "1,000,000,000" })).toBeNull();
    expect(problemOf({ ...jobs, perAct: "1000000001" })).toBe("tooMuch");
  });

  test("the preview's sample follows the rules", () => {
    expect(problemOf(samplePermissions())).toBeNull();
  });
});

describe("the full form", () => {
  const short = samplePermissions();
  const full = fullFromShort(short);
  const TODAY = "2026-12-29";
  const problems = (more: Partial<GrantFormState>) => grantProblems({ ...full, ...more }, TODAY);

  test("opens as what the short form stands for, so nothing changes by opening it", () => {
    expect(problems({})).toEqual([]);
    expect([full.counterparties, full.ends]).toEqual(["anyone", "none"]);
    expect(Object.values(full.heavyActs).every(({ mode }) => mode === "not_allowed")).toBe(true);
    expect(grantJson({ ...short, full })).toEqual(grantJson(short));
    expect(fullSaysMore({ ...short, full })).toBe(false);
    expect(fullSaysMore({ ...short, full: { ...full, ends: "" } })).toBe(true);
  });

  test("opened with nothing chosen, it has nothing switched on and no amount", () => {
    const empty = fullFromShort(emptyPermissions());
    expect(grantProblems(empty, TODAY)).toEqual([{ problem: "noAct", line: null }]);
    expect(JSON.stringify(grantJson(emptyPermissions()))).not.toMatch(/perAct|per30Days/);
  });

  test("the grant is sent as the server takes it", () => {
    const typed = { ...short, perAct: "1,500", per30Days: "20 000" };
    const grant = grantJson({
      ...typed,
      full: { ...fullFromShort(typed), ends: "date", endsOn: "2027-6-3" },
    });
    expect(grant.endsOn).toBe("2027-06-03");
    expect(grant.acts).toMatchObject({
      buy: { allowed: true, perAct: 1500, per30Days: 20000, above: "guardian_signature" },
      receivePayment: { allowed: true },
      pay: { allowed: false },
    });
  });

  test("says which line is wrong, one problem a line, in the order of the form", () => {
    const acts = {
      ...full.acts,
      provideServices: { ...full.acts.provideServices, above: "" as const },
      buy: { ...full.acts.buy, per30Days: "10" },
    };
    const heavyActs = { ...full.heavyActs, borrow: { mode: "alone" as const, perAct: "" } };
    expect(problems({ acts, heavyActs, counterparties: "", ends: "" })).toEqual([
      { problem: "above", line: "provideServices" },
      { problem: "per30DaysBelowPerAct", line: "buy" },
      { problem: "perAct", line: "borrow" },
      { problem: "counterparties", line: "counterparties" },
      { problem: "ends", line: "ends" },
    ]);
  });

  test("a heavier act alone is enough", () => {
    const none = fullFromShort(emptyPermissions());
    const heavyActs = { ...none.heavyActs, employ: { mode: "guardian_signature" as const, perAct: "" } };
    expect(grantProblems({ ...none, heavyActs }, TODAY)).toEqual([]);
  });

  test("the last day exists, and comes after today", () => {
    const ends = (endsOn: string) => problems({ ends: "date", endsOn })[0]?.problem ?? null;
    expect(ends("2027-6-30")).toBeNull();
    expect(ends("2026-12-30")).toBeNull();
    expect(ends("2026-12-29")).toBe("endsPast");
    for (const typed of ["", "--", "2027-2-30", "2027-13-1", "27-1-1", "2027-1-"])
      expect(ends(typed), typed).toBe("endsOn");
    expect(calendarDay("2028-2-29")).toBe("2028-02-29");
  });

  test("invoices bring payments with them here too", () => {
    const none = fullFromShort(emptyPermissions());
    const invoices = toggleLine(none, "issueInvoice");
    expect(invoices.acts.receivePayment.allowed).toBe(true);
    expect(toggleLine(invoices, "receivePayment").acts.issueInvoice.allowed).toBe(false);
  });

  test("one sentence holds for all the acts only when they all have the same limits", () => {
    expect(sharedLimits(full)).toEqual({ perAct: 500, per30Days: 2000, above: "guardian_signature" });
    const other = { ...full.acts, buy: { ...full.acts.buy, above: "not_allowed" as const } };
    expect(sharedLimits({ ...full, acts: other })).toBeNull();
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
