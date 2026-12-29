/**
 * The dashboard groups live companies with the legal bodies that act for each one.
 * Sample names from the mock stay off.
 */
import { describe, expect, test } from "vitest";
import type { CompanyView, LegalBodyOrderView } from "@/lib/api/types";
import { dashboardCompanies, dashboardCounts } from "@/lib/dashboard/overview";

const NOW = Date.parse("2026-12-20T12:00:00Z");

function company(over: Partial<CompanyView> & Pick<CompanyView, "companyId">): CompanyView {
  return {
    environment: "sandbox",
    nameOptions: [{ name: "Northwind", entityTypeEnding: "DAO LLC", position: 0 }],
    legalNameFiled: "Northwind DAO LLC",
    businessPurpose: "Research",
    industryLabel: "Software",
    state: "filed",
    filedAt: 1,
    filingNumber: "1",
    agents: 1,
    createdAt: NOW,
    purpose: "legal_body",
    provider: "doola",
    ...over,
  };
}

function order(over: Partial<LegalBodyOrderView> & Pick<LegalBodyOrderView, "id" | "companyId">): LegalBodyOrderView {
  return {
    publicId: over.id,
    state: "linked",
    chainId: 5042002,
    factory: "0x0000000000000000000000000000000000000001",
    guardian: "0x0000000000000000000000000000000000000002",
    amendmentDelay: 0,
    agreement: null,
    agentId: "42",
    identityOwner: null,
    bodyAddress: null,
    linkDeadline: null,
    createTxHash: null,
    deployedAt: null,
    pointerSeenAt: null,
    createdAt: "2026-12-19T12:00:00Z",
    lapseReason: null,
    brokenReason: null,
    revoked: false,
    supersededBy: null,
    replacedBy: null,
    companyName: "Northwind DAO LLC",
    ...over,
  };
}

describe("dashboardCompanies", () => {
  test("a filed company carries its linked agent, and abandoned companies stay off", () => {
    const grouped = dashboardCompanies({
      companies: [
        company({ companyId: "c1" }),
        company({ companyId: "c2", state: "abandoned", legalNameFiled: "Gone DAO LLC" }),
      ],
      orders: [order({ id: "o1", companyId: "c1" })],
      nowMs: NOW,
      where: null,
    });
    expect(grouped.map((c) => c.key)).toEqual(["c1"]);
    expect(grouped[0]?.name).toBe("Northwind DAO LLC");
    expect(grouped[0]?.agents).toEqual([
      expect.objectContaining({ name: "Agent #42", badge: "Active", href: "/legal-body?order=o1" }),
    ]);
    expect(dashboardCounts(grouped)).toEqual({ companies: 1, agents: 1, active: 1 });
  });

  test("a company still being formed says so, with no agent yet", () => {
    const grouped = dashboardCompanies({
      companies: [company({ companyId: "c3", state: "in_progress", legalNameFiled: null })],
      orders: [],
      nowMs: NOW,
      where: null,
    });
    expect(grouped[0]?.sub).toBe("Being formed · no agent yet");
    expect(grouped[0]?.agents).toEqual([]);
    expect(grouped[0]?.badge).toBe("Filing in progress");
  });
});
