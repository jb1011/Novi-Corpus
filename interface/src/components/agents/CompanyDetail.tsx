"use client";

import Link from "next/link";
import { useCompanyComplianceQuery, useCompanyQuery } from "@/lib/api/hooks";
import type { CompanyDetailView } from "@/lib/api/types";
import { companyLabel } from "@/lib/formation/companyIntake";
import { companyPill, mayRenderConfirmed } from "@/lib/formation/honesty";
import { requiredActionCopy } from "@/lib/formation/documents";
import { DocumentList } from "@/components/agents/DocumentList";
import { FactRow } from "@/components/agents/FactRow";
import { formatDate } from "@/lib/format";
import { CompanyStatePill } from "@/components/agents/CompanyStatePill";
import { CompanyParkPanel } from "@/components/agents/CompanyParkPanel";
import { CompanyPaymentPanel } from "@/components/agents/CompanyPaymentPanel";

/**
 * ONE LEGAL BODY (design §7): everything about a filing, in the place it belongs.
 *
 * The four things a company's own page can show that an agent's dashboard never could: the
 * agents SHARING it, its documents (which exist whether or not any agent is attached), its
 * compliance calendar, and the PARK STATE, with the form that clears it.
 */
export function CompanyDetail({ companyId }: { companyId: string }) {
  const { data: company, isPending, error } = useCompanyQuery(companyId);
  const message =
    error instanceof Error ? error.message : error ? "Failed to load this company." : null;

  return (
    <>
      <p className="back-link">
        <Link href="/agents/companies">All companies</Link>
      </p>
      {isPending && !message ? (
        <div className="note">Loading company…</div>
      ) : message || !company ? (
        <div className="note warn">{message ?? "Company not found."}</div>
      ) : (
        <CompanyBody company={company} />
      )}
    </>
  );
}

function CompanyBody({ company }: { company: CompanyDetailView }) {
  return (
    <div className="co-detail">
      <div className="page-head">
        <div>
          <h1>{companyLabel(company)}</h1>
          <p>
            {company.industryLabel} · created {formatDate(company.createdAt)}
          </p>
        </div>
        <CompanyStatePill state={company.state} environment={company.environment} look="dash" />
      </div>

      <CompanyParkPanel company={company} />
      <CompanyPaymentPanel companyId={company.companyId} />

      {company.intakeSynthesized ? (
        <div className="panel">
          <div className="note warn">
            These details were derived, not typed. This company&apos;s name, purpose and industry
            were filled in automatically when it was migrated from an older record. Check them
            before it files. Nobody chose them.
          </div>
        </div>
      ) : null}

      <div className="co-grid">
        <div className="co-main">
          <FilingFacts company={company} />
          <Documents company={company} />
          <Compliance company={company} />
        </div>
        <div className="co-side">
          <AttachedAgents company={company} />
          <IntakeCard company={company} />
        </div>
      </div>
    </div>
  );
}

function FilingFacts({ company }: { company: CompanyDetailView }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Filing</h2>
      </div>
      {company.requiredActions.length > 0 ? (
        <div className="note warn">
          The filing agent is waiting on something
          <ul className="action-list">
            {company.requiredActions.map((code) => (
              <li key={code}>
                {requiredActionCopy(code)} <span className="mono">{code}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="kv panel-body">
        <FactRow look="dash" k="Filing agent" v="doola" />
        <FactRow look="dash" k="Environment" v={company.environment} />
        {company.providerRef ? <FactRow look="dash" k="Provider reference" v={company.providerRef} mono /> : null}
        <FactRow look="dash" k="Filed" v={company.filedAt ? formatDate(company.filedAt * 1000) : "None"} />
        <FactRow look="dash" k="Filing number" v={company.filingNumber ?? "None"} mono={!!company.filingNumber} />
        <FactRow look="dash" k="Filed name" v={company.legalNameFiled ?? "None"} />
        <FactRow look="dash" k="EIN" v={company.ein ?? "None"} mono={!!company.ein} />
      </div>
    </div>
  );
}

function Documents({ company }: { company: CompanyDetailView }) {
  const { tone, environment } = companyPill(company.state, company.environment);
  const demo = environment === "sandbox";
  const unverified = !mayRenderConfirmed(tone);

  return (
    <div className={unverified ? "panel pending-panel" : "panel"}>
      <div className="panel-head">
        <h2>
          Legal documents
          {demo ? " (demo)" : unverified ? " (environment not reported)" : ""}
        </h2>
      </div>
      <div className="panel-body">
        <DocumentList
          look="dash"
          companyId={company.companyId}
          documents={company.documents}
          emptyNote="None yet. The filing agent produces the Articles of Organization and the Operating Agreement once the company is filed; they appear here, and their hashes go into the next version of each attached agent's on-chain anchor."
        />
      </div>
    </div>
  );
}

function Compliance({ company }: { company: CompanyDetailView }) {
  const { data, isPending, error, refetch, isFetching } = useCompanyComplianceQuery(
    company.companyId,
  );
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Compliance</h2>
      </div>
      <div className="panel-body">
        {isPending ? (
          <p className="quiet">Asking the filing agent…</p>
        ) : error ? (
          <>
            <p className="note warn">
              {error instanceof Error ? error.message : "The filing agent did not answer."}
            </p>
            <button type="button" className="btn sm" disabled={isFetching} onClick={() => void refetch()}>
              Try again
            </button>
          </>
        ) : (
          <>
            {data?.events.length === 0 ? (
              <p className="quiet">
                {data.recordedByHand
                  ? "This filing was recorded by hand. The calendar was not asked."
                  : data.providerRef
                    ? "The filing agent reports nothing due."
                    : "Nothing is due until the company is filed."}
              </p>
            ) : (
              <ul className="event-list">
                {(data?.events ?? []).map((e, i) => (
                  <li key={`${e.type ?? "event"}-${i}`}>
                    <b>{e.type ?? "Unnamed obligation"}</b>
                    <span>
                      {e.nextDueDate ? `due ${e.nextDueDate}` : "no date reported"}
                      {e.status ? ` · ${e.status}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {data ? (
              <div className="annual">
                <div>
                  <b>{data.annualReport.label}</b>
                  <span>
                    {data.annualReport.due} · handled by {data.annualReport.handledBy}
                  </span>
                </div>
                <p>{data.annualReport.note}</p>
              </div>
            ) : null}
            {data?.fetchedAt ? (
              <p className="quiet">From the filing agent, {formatDate(data.fetchedAt)}.</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function AttachedAgents({ company }: { company: CompanyDetailView }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Agents</h2>
      </div>
      {company.attachedAgents.length === 0 ? (
        <div className="panel-body">
          <p className="quiet">No agents are attached yet. A company can be filed before any agent joins it.</p>
          <Link className="btn sm" href={`/legal-body?company=${encodeURIComponent(company.companyId)}`}>
            Link an agent
          </Link>
        </div>
      ) : (
        <>
          {company.attachedAgents.map((a) => (
            <Link key={a.id} className="ag-row" href={`/agents/${encodeURIComponent(a.id)}`}>
              <span className="av">{a.name.slice(0, 1)}</span>
              <span className="ag-name">
                <b>{a.name}</b>
                <span className="sub">{a.status}</span>
              </span>
              <span className="go">→</span>
            </Link>
          ))}
          {company.attachedAgents.length > 1 ? (
            <div className="panel-body">
              <p className="quiet">
                These agents are publicly linkable: each one anchors a record naming this company.
              </p>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function IntakeCard({ company }: { company: CompanyDetailView }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Filed as</h2>
      </div>
      <div className="panel-body">
        <ol className="name-list">
          {company.nameOptions.map((o) => (
            <li key={o.position} className={company.legalNameFiled === o.name ? "on" : undefined}>
              <span>{o.position}.</span>
              {o.name} {o.entityTypeEnding}
            </li>
          ))}
        </ol>
        <div className="purpose">
          <span className="k">Purpose</span>
          <p>{company.businessPurpose}</p>
        </div>
      </div>
    </div>
  );
}
