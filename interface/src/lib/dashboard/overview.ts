/**
 * The dashboard overview: companies, with the legal bodies that act for each one.
 *
 * Pure. The lists come in as the server served them. Sample names from the mock stay off.
 */
import type { Address, CompanyView, LegalBodyOrderView } from "@/lib/api/types";
import { isKnownCompanyState } from "@/lib/api/types";
import { companyLabel } from "@/lib/formation/companyIntake";
import { COMPANY_STATE_LABEL } from "@/lib/formation/honesty";
import { accountLegalBodyRows, type AccountRow } from "@/lib/legalBody/accountRows";
import { isFormedCompany } from "@/lib/legalBody/flow";
import { legalBodyTitle } from "@/lib/legalBody/resume";

export type DashboardTone = "ok" | "pending" | "attention";

export type DashboardAgent = {
  key: string;
  href: string;
  name: string;
  sub: string;
  badge: string;
  tone: DashboardTone;
};

export type DashboardCompany = {
  key: string;
  href: string;
  name: string;
  sub: string;
  badge: string;
  tone: DashboardTone;
  agents: DashboardAgent[];
  linkHref: string;
};

function companyTone(company: CompanyView): DashboardTone {
  if (company.state === "failed" || company.verification?.state === "failed") return "attention";
  if (company.state === "filed" || company.state === "complete") return "ok";
  if (company.verification?.state === "verified") return "ok";
  return "pending";
}

function companyBadge(company: CompanyView): string {
  if (company.verification?.state === "failed") return "Needs attention";
  if (company.verification?.state === "verified") return "Checked";
  if (isKnownCompanyState(company.state)) return COMPANY_STATE_LABEL[company.state];
  return "Unrecognised state";
}

function companyKind(company: CompanyView): string {
  if (isFormedCompany(company)) return "Wyoming DAO LLC";
  if (company.declared?.companyName) return "Wyoming LLC or DAO LLC";
  return "Company";
}

function agentCountLabel(n: number): string {
  if (n === 0) return "no agent yet";
  if (n === 1) return "1 agent";
  return `${n} agents`;
}

function agentTone(row: AccountRow): DashboardTone {
  if (row.state === "attention") return "attention";
  if (row.state === "linked") return "ok";
  return "pending";
}

function agentBadge(row: AccountRow): string {
  if (row.state === "linked") return "Active";
  if (row.state === "attention") return "Needs attention";
  return "In progress";
}

function agentName(row: AccountRow, order: LegalBodyOrderView | undefined): string {
  if (row.agentId !== null) return `Agent #${row.agentId}`;
  if (order?.agentId) return `Agent #${order.agentId}`;
  return "Legal body";
}

function agentSub(row: AccountRow): string {
  if (row.state === "linked") return "Legal body active · ERC-8004";
  if (row.state === "attention") return "Legal body needs attention";
  return "Legal body in progress";
}

/** Companies as served, each with the legal bodies that still have a row. Abandoned companies stay off. */
export function dashboardCompanies(p: {
  companies: CompanyView[];
  orders: LegalBodyOrderView[];
  nowMs: number;
  where: { chainId: number; factory: Address } | null;
}): DashboardCompany[] {
  const rows = accountLegalBodyRows({
    companies: p.companies,
    orders: p.orders,
    nowMs: p.nowMs,
    where: p.where,
  });
  const ordersById = new Map(p.orders.map((o) => [o.id, o]));
  const rowsByCompany = new Map<string, AccountRow[]>();
  for (const row of rows) {
    const orderId = row.key.startsWith("order:") ? row.key.slice("order:".length) : null;
    const companyId =
      orderId !== null
        ? (ordersById.get(orderId)?.companyId ?? null)
        : row.key.startsWith("company:")
          ? row.key.slice("company:".length)
          : null;
    if (companyId === null) continue;
    const list = rowsByCompany.get(companyId) ?? [];
    list.push(row);
    rowsByCompany.set(companyId, list);
  }

  return p.companies
    .filter((c) => c.state !== "abandoned")
    .map((company) => {
      const companyRows = rowsByCompany.get(company.companyId) ?? [];
      const agents = companyRows
        .filter((row) => row.key.startsWith("order:"))
        .map((row) => {
          const order = ordersById.get(row.key.slice("order:".length));
          return {
            key: row.key,
            href: row.href,
            name: agentName(row, order),
            sub: agentSub(row),
            badge: agentBadge(row),
            tone: agentTone(row),
          };
        });
      const forming = company.state !== "filed" && company.state !== "complete";
      const n = agents.length;
      return {
        key: company.companyId,
        href: `/agents/companies/${encodeURIComponent(company.companyId)}`,
        name: legalBodyTitle({ order: null, company }) || companyLabel(company),
        sub: forming
          ? `Being formed · ${agentCountLabel(n)}`
          : `${companyKind(company)} · ${agentCountLabel(n)}`,
        badge: companyBadge(company),
        tone: companyTone(company),
        agents,
        linkHref: `/legal-body?company=${encodeURIComponent(company.companyId)}`,
      };
    });
}

export function dashboardCounts(companies: DashboardCompany[]): {
  companies: number;
  agents: number;
  active: number;
} {
  const agents = companies.reduce((n, c) => n + c.agents.length, 0);
  const active = companies.reduce(
    (n, c) => n + c.agents.filter((a) => a.tone === "ok").length,
    0,
  );
  return { companies: companies.length, agents, active };
}
