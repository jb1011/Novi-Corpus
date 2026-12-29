"use client";

import { ownsCompany } from "@/lib/journey/state";
import { CHECKOUT, PRICE, RECEIPT } from "@/lib/journey/words";
import { Courthouse } from "../icons";
import { Question } from "../Question";
import { useFounder } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

/** What was paid, and what each one does from here. */
export function ReceiptScreen({ journey }: { journey: JourneyActions }) {
  const { state, server } = journey;
  const founder = useFounder(server);
  const own = ownsCompany(state);
  const steps = own
    ? RECEIPT.stepsOwn(state.agentName)
    : state.way === "companyFirst"
      ? RECEIPT.stepsAlone
      : RECEIPT.steps(state.agentName);
  const lines = [
    [RECEIPT.item, own ? CHECKOUT.itemOwn : CHECKOUT.item],
    [RECEIPT.method, state.payMethod === null ? null : RECEIPT.methods[state.payMethod]],
    [RECEIPT.reference, state.paymentReference],
  ] as const;
  return (
    <Question journey={journey}>
      <article className="j-receipt" aria-label={RECEIPT.title}>
        <header>
          <span>
            <Courthouse width="20" height="19" />
            {RECEIPT.title}
          </span>
          <strong>{PRICE}</strong>
        </header>
        <dl>
          {lines.map(([label, says]) =>
            says === null ? null : (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{says}</dd>
              </div>
            ),
          )}
        </dl>
        <p className="j-hint">{RECEIPT.copy(founder?.email ?? null)}</p>
      </article>
      <section className="j-after" aria-label={RECEIPT.next}>
        <h2>{RECEIPT.next}</h2>
        <ol>
          {steps.map(({ lead, text }, i) => (
            <li key={lead}>
              <span className="j-dot">{i + 1}</span>
              <div>
                <strong>{lead}</strong>
                <p>{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </Question>
  );
}
