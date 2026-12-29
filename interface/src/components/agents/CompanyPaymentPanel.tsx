"use client";

import { FEE_BREAKDOWN, formatAtomicUsdc, paymentExplanation } from "@/lib/formation/payment";
import { useFormationPayment } from "@/lib/formation/useFormationPayment";

/**
 * THE FORMATION FEE, on the Companies page (design §7 "Companies section": payment state + the
 * same actions).
 *
 * The SAME CONTROLLER the wizard's `PaymentStep` uses: `useFormationPayment` (finding C3). Two
 * components deciding for themselves whether a payment may be signed is how a page ends up
 * offering "pay" for a transfer that is already in flight, which is a guardian charged twice.
 *
 * It renders NOTHING at all where there is no payment: the query 404s on a company that owes
 * nothing, and a section that appeared empty would tell every owner in the beta that this system
 * takes money.
 */
export function CompanyPaymentPanel({ companyId }: { companyId: string }) {
  const p = useFormationPayment(companyId);
  const { payment, action, busy, problem, address } = p;

  // A 404 is the ordinary answer here (no payment, or a box that does not charge), and it must
  // render nothing rather than an error: an owner in the beta has no fee and no reason to read
  // about one.
  if (p.isError || !payment) return null;

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Formation fee</h2>
      </div>
      <div className="panel-body">
        <p className="fee">${formatAtomicUsdc(payment.amountUsdc)} USDC</p>
        <p className="quiet">{FEE_BREAKDOWN}</p>
        <p>{paymentExplanation(payment)}</p>

        {payment.txHash ? <p className="mono quiet">{payment.txHash}</p> : null}
        {payment.refundTxHash ? (
          <p className="quiet">
            Refunded. <span className="mono">{payment.refundTxHash}</span>
          </p>
        ) : null}

        {action === "wait" ? <p className="quiet">Waiting for confirmation…</p> : null}

        {problem ? <p className="note warn">{problem}</p> : null}

        {action !== "wait" && action !== "done" && action !== "unknown" ? (
          <div className="park-actions">
            {action === "sign" && payment.quote ? (
              <button type="button" className="btn sm primary" disabled={busy || !address} onClick={() => void p.sign()}>
                {p.settling ? "Submitting…" : "Sign and pay"}
              </button>
            ) : null}
            {action === "cancel" && payment.cancelTypedData ? (
              <button type="button" className="btn sm" disabled={busy || !address} onClick={() => void p.cancel()}>
                {p.cancelling ? "Cancelling…" : "Cancel this payment"}
              </button>
            ) : null}
            {action === "requote" ? (
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => void p.requote()}>
                {p.requoting ? "Requesting…" : "Request a new quote"}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
