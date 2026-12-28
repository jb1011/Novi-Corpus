/** The rules of what the agent may do, and of the company's names and purpose. */
import { describe, expect, test } from "vitest";
import { ACT_LINES } from "@/lib/legalBody/grantForm";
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
  permissionsProblem,
  toggleAct,
  wholeDollars,
  type Permissions,
} from "@/lib/journey/permissions";
import { samplePermissions } from "@/lib/journey/samples";

const having = (...acts: (typeof ACT_LINES)[number]["key"][]): Permissions =>
  acts.reduce(toggleAct, emptyPermissions());

describe("what the agent may do", () => {
  test("starts with nothing switched on and nothing filled in", () => {
    const empty = emptyPermissions();
    expect(actsOn(empty)).toEqual([]);
    expect([empty.perAct, empty.per30Days, empty.above]).toEqual(["", "", ""]);
    expect(permissionsProblem(empty)).toBe("noAct");
  });

  test("invoices bring payments with them, and leave with them", () => {
    const invoices = having("issueInvoice");
    expect(actsOn(invoices)).toEqual(["issueInvoice", "receivePayment"]);
    expect(actsOn(toggleAct(invoices, "receivePayment"))).toEqual([]);
    const forced = { ...invoices, acts: { ...invoices.acts, receivePayment: false } };
    expect(permissionsProblem(forced)).toBe("invoicesNeedPayments");
  });

  test("receiving payments alone needs no amount", () => {
    expect(permissionsProblem(having("receivePayment"))).toBeNull();
  });

  test("every other act needs an amount per act and a choice above it", () => {
    const jobs = having("acceptEngagement");
    expect(permissionsProblem(jobs)).toBe("perAct");
    expect(permissionsProblem({ ...jobs, perAct: "500" })).toBe("above");
    expect(permissionsProblem({ ...jobs, perAct: "500", above: "not_allowed" })).toBeNull();
  });

  test.each(["buy", "pay", "engageContractor"] as const)(
    "%s also needs thirty days, never below one act",
    (act) => {
      const spend = { ...having(act), perAct: "500", above: "guardian_signature" as const };
      expect(permissionsProblem(spend)).toBe("per30Days");
      expect(permissionsProblem({ ...spend, per30Days: "499" })).toBe("per30DaysBelowPerAct");
      expect(permissionsProblem({ ...spend, per30Days: "500" })).toBeNull();
    },
  );

  test("an amount is a whole number of dollars", () => {
    expect(["1", " 500 ", "0", "05", "1.5", "1,000", "-3", "", "9".repeat(20)].map(wholeDollars)).toEqual(
      [1, 500, null, null, null, null, null, null, null],
    );
  });

  test("the preview's sample follows the rules", () => {
    expect(permissionsProblem(samplePermissions())).toBeNull();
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
