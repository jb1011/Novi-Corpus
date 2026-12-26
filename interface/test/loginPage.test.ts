/**
 * Header Sign in opens the login page, not the creation form. After a session is on,
 * that page opens the agents dashboard.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const src = (path: string) => readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), "utf8");

describe("the dashboard Records link", () => {
  test("opens records inside the dashboard, not the public records page", () => {
    const shell = src("components/agents/AgentShell.tsx");
    expect(shell).toContain('href: "/agents/records"');
    expect(shell).not.toContain('href: "/records"');
  });
});

describe("the dashboard Guardian, Companies, and Settings pages", () => {
  test("stay in the dashboard frame, without the old inner surface", () => {
    const shell = src("components/agents/AgentShell.tsx");
    expect(shell).toContain('path === "/guardian"');
    expect(shell).toContain('path.startsWith("/agents/companies")');
    expect(shell).toContain('path.startsWith("/agents/account")');
    expect(src("components/guardian/GuardianRecord.tsx")).toContain('className="page-head"');
    expect(src("components/agents/CompaniesList.tsx")).toContain('className="page-head"');
    expect(src("components/agents/CompanyDetail.tsx")).toContain('look="dash"');
    expect(src("components/agents/TenantRecord.tsx")).toContain('className="page-head"');
    expect(src("app/agents/account/page.tsx")).toContain('look="dash"');
    expect(src("app/agents/account/page.tsx")).toContain("session?.address");
  });
});

describe("the header Sign in", () => {
  test("opens the login page, and Get started still opens the start", () => {
    const shell = src("components/home/HomeShell.tsx");
    expect(shell).toContain('href="/login"');
    expect(shell).toContain("Sign in");
    expect(shell).toContain('href="/start">Get started');
    expect(shell).not.toContain('href="/start">Sign in');
    expect(shell).toContain('href="/agents"');
    expect(shell).toContain("Dashboard");
    expect(shell).toContain("shortAddress(session.address)");
  });

  test("the login page sends a signed in wallet to the agents page", () => {
    const page = src("components/home/LoginPage.tsx");
    expect(page).toContain('router.replace("/agents")');
    expect(page).not.toContain("/start");
  });
});
