"use client";

import Link from "next/link";
import { useCompaniesQuery } from "@/lib/api/hooks";
import type { CompanyView } from "@/lib/api/types";
import { companyLabel } from "@/lib/formation/companyIntake";
import { formatDate } from "@/lib/format";
import { CompanyStatePill } from "@/components/agents/CompanyStatePill";

/**
 * THE COMPANIES SECTION (design §7): the legal bodies, as their own thing.
 *
 * Until A3 a company existed only as a block on an agent's dashboard, which was the wrong shape
 * in both directions: a company can be filed, have its documents fetched and its EIN issued
 * before any agent attaches to it (nothing could show it), and ten agents can share one (each
 * showed it separately, and none of them said so).
 *
 * `empty` is §7's ninth state and the only one that belongs to the LIST rather than to a row.
 */
export function CompaniesList() {
  const { data, isPending, error } = useCompaniesQuery();
  const message = error instanceof Error ? error.message : error ? "Failed to load companies." : null;
  const companies = data?.companies ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Companies</h1>
          <p>The Wyoming LLCs your agents are filed under. One company can carry several agents.</p>
        </div>
      </div>

      <div className="panel">
        {isPending && !message ? (
          <div className="note">Loading companies…</div>
        ) : message ? (
          <div className="note warn">{message}</div>
        ) : companies.length === 0 ? (
          <div className="note">
            No companies yet. A company is created as part of onboarding an agent. Agents you add
            afterwards can attach to the same company.{" "}
            <Link className="btn sm primary" href="/start">
              Create an agent
            </Link>
          </div>
        ) : (
          <div className="co-list">
            {companies.map((company) => (
              <CompanyRow key={company.companyId} company={company} />
            ))}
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
      </div>
    </>
  );
}

function CompanyRow({ company }: { company: CompanyView }) {
  return (
    <Link className="co-row" href={`/agents/companies/${encodeURIComponent(company.companyId)}`}>
      <span className="acc-name">
        <b>{companyLabel(company)}</b>
        <span>
          {company.agents === 0
            ? "No agents attached"
            : `${company.agents} agent${company.agents === 1 ? "" : "s"}`}
          {" · "}
          {company.industryLabel}
          {" · "}
          {company.filedAt ? `Filed ${formatDate(company.filedAt * 1000)}` : "Not filed yet"}
        </span>
      </span>
      <CompanyStatePill state={company.state} environment={company.environment} look="dash" />
      <span className="go">→</span>
    </Link>
  );
}
