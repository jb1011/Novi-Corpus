"use client";

import Link from "next/link";
import { useState } from "react";
import { AgentCards } from "@/components/agents/AgentCards";
import { LoadingState } from "@/components/agents/RequireAuth";
import { useAuth } from "@/components/onboarding/AuthProvider";
import { shortAddress } from "@/components/onboarding/types";
import {
  useCompaniesQuery,
  useEntitiesQuery,
  usePasskeysQuery,
  usePublicConfigQuery,
  useWorldIdMeQuery,
} from "@/lib/api/hooks";
import { useLegalBodyConfig, useLegalBodyOrdersQuery } from "@/lib/api/legalBodyHooks";
import { dashboardCompanies, dashboardCounts } from "@/lib/dashboard/overview";
import { agentsPageView } from "@/lib/legalBody/accountRows";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import { flowNowMs } from "@/lib/legalBody/resume";
import { legalBodiesView } from "@/lib/legalBody/accountRows";
import { fullProductGate } from "@/lib/start/paths";

const A = LEGAL_BODY_COPY.account;

function initials(address: string | undefined): string {
  if (!address) return "G";
  return address.slice(2, 4).toUpperCase();
}

export function DashboardOverview() {
  const { session } = useAuth();
  const address = session?.address;
  const companiesQuery = useCompaniesQuery();
  const ordersQuery = useLegalBodyOrdersQuery();
  const entitiesQuery = useEntitiesQuery();
  const passkeysQuery = usePasskeysQuery();
  const { data: me } = useWorldIdMeQuery();
  const { data: publicConfig } = usePublicConfigQuery();
  const { config } = useLegalBodyConfig();
  const [mountedAt] = useState(() => Date.now());
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const nowMs = flowNowMs(mountedAt, [ordersQuery.dataUpdatedAt, companiesQuery.dataUpdatedAt]);

  const companies = companiesQuery.data?.companies;
  const orders = ordersQuery.data?.orders;
  const loading =
    (companiesQuery.isPending && !companies) || (ordersQuery.isPending && !orders);
  const unreadable =
    (!companies && companiesQuery.error) || (!orders && ordersQuery.error);

  const grouped =
    companies && orders
      ? dashboardCompanies({
          companies,
          orders,
          nowMs,
          where:
            config?.available === true
              ? { chainId: config.chainId, factory: config.factory }
              : null,
        })
      : [];
  const counts = dashboardCounts(grouped);
  const legalBodies = legalBodiesView({
    orders: { data: ordersQuery.data, error: ordersQuery.error },
    companies: { data: companiesQuery.data, error: companiesQuery.error },
    config,
    nowMs,
  });
  const page = agentsPageView({
    legalBodies,
    entities: { data: entitiesQuery.data, error: entitiesQuery.error },
    gate: fullProductGate(publicConfig),
  });
  const verified = me?.verified === true && me.realHuman !== false;
  const passkeys = passkeysQuery.data?.filter((p) => !p.revokedAt).length;

  function toggle(key: string) {
    setOpen((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p>Every agent under your guardian, grouped by the company it acts for.</p>
        </div>
      </div>

      <div className="panel">
        <div className="guard-card">
          <div className="av">{initials(address)}</div>
          <div className="gc-name">
            <b>{address ? shortAddress(address) : "Guardian"}</b>
            <span>
              {verified
                ? "Guardian · verified · signs for everything below"
                : "Guardian · signs for everything below"}
            </span>
          </div>
          <div className="gc-facts">
            <span>
              <b>{counts.companies}</b> companies
            </span>
            <span>
              <b>{counts.agents}</b> agents
            </span>
            {typeof passkeys === "number" && (
              <span>
                <b>{passkeys}</b> passkeys
              </span>
            )}
          </div>
          <Link className="gc-open" href="/guardian">
            Open guardian view
          </Link>
        </div>

        {loading ? (
          <div className="note">
            <LoadingState label="Loading companies…" />
          </div>
        ) : unreadable ? (
          <div className="note warn">
            {A.unreadable}{" "}
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                void companiesQuery.refetch();
                void ordersQuery.refetch();
              }}
            >
              {LEGAL_BODY_COPY.done.retry}
            </button>
          </div>
        ) : grouped.length === 0 ? (
          <div className="note">
            {A.emptyBody}{" "}
            <Link className="btn sm primary" href="/start">
              {A.getStarted}
            </Link>
          </div>
        ) : (
          <div className="acc">
            {grouped.map((company) => {
              const isOpen = !!open[company.key];
              return (
                <div key={company.key} className={isOpen ? "acc-item open" : "acc-item"}>
                  <div
                    className="acc-btn"
                    role="button"
                    tabIndex={0}
                    aria-expanded={isOpen}
                    onClick={() => toggle(company.key)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggle(company.key);
                      }
                    }}
                  >
                    <span className="chev">›</span>
                    <span className="acc-name">
                      <b>{company.name}</b>
                      <span>{company.sub}</span>
                    </span>
                    <span className={`badge ${company.tone}`}>{company.badge}</span>
                    <Link
                      className="row-open"
                      href={company.href}
                      onClick={(e) => e.stopPropagation()}
                    >
                      Open
                    </Link>
                  </div>
                  {isOpen && (
                    <div className="acc-panel">
                      {company.agents.length === 0 ? (
                        <div className="ag-empty">
                          No agent linked yet. A company can carry several.
                          <Link href={company.linkHref}>Link an agent</Link>
                        </div>
                      ) : (
                        company.agents.map((agent) => (
                          <Link key={agent.key} className="ag-row" href={agent.href}>
                            <span className="av">{agent.name.slice(0, 1)}</span>
                            <span className="ag-name">
                              <b>{agent.name}</b>
                              <span className="sub">{agent.sub}</span>
                            </span>
                            <span className={`badge ${agent.tone}`}>{agent.badge}</span>
                            <span className="go">→</span>
                          </Link>
                        ))
                      )}
                      <Link className="add-row" href={company.linkHref}>
                        <span className="plus">+</span> Link an agent to this company
                      </Link>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <Link className="new-co" href="/start?path=form">
          <span className="plus">+</span>
          <span className="nc-text">
            <b>Form a new company</b>
            <span>A filed entity, or one you already have. An agent gets its legal body from it.</span>
          </span>
          <span className="nc-go">→</span>
        </Link>

        <div className="panel-foot">
          <span>
            <b>{counts.agents}</b> agents · <b>{counts.companies}</b> companies · <b>{counts.active}</b>{" "}
            legal bodies active
          </span>
          <span>Open a company to see its agents</span>
        </div>
      </div>

      {page.treasury !== "hidden" && (
        <section style={{ marginTop: 26 }}>
          <h2 style={{ margin: "0 0 12px", fontSize: 16, fontWeight: 500 }}>{A.treasuryAgents}</h2>
          {page.treasury === "cards" ? (
            <AgentCards entities={entitiesQuery.data ?? []} />
          ) : page.treasury === "loading" ? (
            <LoadingState label="Loading agents…" />
          ) : page.treasury === "unreadable" ? (
            <div className="note warn">{A.treasuryUnreadable}</div>
          ) : (
            <p className="note">{A.treasuryNone}</p>
          )}
        </section>
      )}
    </>
  );
}
