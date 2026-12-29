import type { CompanyView, LegalBodyOrderView } from "@/lib/api/types";
import { companyLabel } from "@/lib/formation/companyIntake";
import type { AgentWalletRead } from "@/lib/legalBody/agentWallet";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const S = LEGAL_BODY_COPY.summary;

const PAST_WALLET = new Set(["link", "pointer", "payment", "done"]);

function companyName(company: CompanyView | null): string {
  if (!company) return S.notCreated;
  if (company.declared?.companyName) return company.declared.companyName;
  return companyLabel(company);
}

function shortWallet(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

function walletLine(
  agentWallet: AgentWalletRead | null,
  identity: string | null,
  current: string,
): string {
  if (agentWallet && agentWallet !== "none" && agentWallet !== "unreadable") {
    return shortWallet(agentWallet);
  }
  if (agentWallet === "unreadable") return S.unreadable;
  if (identity && PAST_WALLET.has(current)) return S.set;
  return S.notSet;
}

/** The live facts of this setup, beside the current step. */
export function FormationSummary({
  company,
  order,
  agentId,
  agentWallet,
  signedIn,
  current,
  paymentRequired,
}: {
  company: CompanyView | null;
  order: LegalBodyOrderView | null;
  agentId: string | null;
  agentWallet: AgentWalletRead | null;
  signedIn: boolean;
  current: string;
  paymentRequired: boolean;
}) {
  const identity = order?.agentId ?? agentId;
  return (
    <aside className="sum">
      <h3>{S.heading}</h3>
      <div className="srow">
        <span>{S.company}</span>
        <b>{companyName(company)}</b>
      </div>
      <div className="srow">
        <span>{S.grant}</span>
        <b>{order ? S.declared : S.notChosen}</b>
      </div>
      <div className="srow">
        <span>{S.identity}</span>
        <b>{identity ?? S.notChosen}</b>
      </div>
      <div className="srow">
        <span>{S.wallet}</span>
        <b>{walletLine(agentWallet, identity, current)}</b>
      </div>
      <div className="srow">
        <span>{S.owner}</span>
        <b>{signedIn ? S.you : S.notSignedIn}</b>
      </div>
      <p className="hint">{paymentRequired ? S.keepsKeys : S.noPayment}</p>
    </aside>
  );
}
