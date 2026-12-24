import Link from "next/link";
import { PricingPlans } from "@/components/home/PricingPlans";

export function PricingPage() {
  return (
    <>
      <section className="p-hero wrap">
        <div className="eyebrow" style={{ justifyContent: "center" }}>
          <span className="bar" />
          <span>Pricing</span>
          <span className="bar" />
        </div>
        <h1>
          Pay for the company.
          <br />
          Not for the theatre.
        </h1>
        <p className="lead">
          One price to form it, one yearly check to keep it standing, and a platform plan when you run many agents. We do not take a cut of what your agent earns.
        </p>
        <div className="sample">
          <span className="dot" />
          Sample pricing for layout. Numbers to confirm.
        </div>
      </section>

      <section className="wrap p-body">
        <PricingPlans />

        <div className="compare">
          <table>
            <thead>
              <tr>
                <th>What is included</th>
                <th>Formation</th>
                <th>Plus</th>
                <th>Platform</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Wyoming DAO LLC filing</td><td className="yes">✓</td><td className="yes">✓</td><td className="yes">✓</td></tr>
              <tr><td>Registered agent, year one</td><td className="yes">✓</td><td className="yes">✓</td><td className="yes">✓</td></tr>
              <tr><td>Guardian verification</td><td className="yes">✓</td><td className="yes">✓</td><td className="yes">✓</td></tr>
              <tr><td>USDC treasury on Arc</td><td className="yes">✓</td><td className="yes">✓</td><td className="yes">✓</td></tr>
              <tr><td>Public record</td><td className="yes">✓</td><td className="yes">✓</td><td className="yes">✓</td></tr>
              <tr><td>Agents per company</td><td>1</td><td>3</td><td>Unlimited</td></tr>
              <tr><td>Custom agreement and spend rules</td><td className="no">—</td><td className="yes">✓</td><td className="yes">✓</td></tr>
              <tr><td>Filing speed</td><td>3 to 5 days</td><td>1 to 2 days</td><td>Priority queue</td></tr>
              <tr><td>API and webhooks</td><td className="no">—</td><td className="no">—</td><td className="yes">✓</td></tr>
              <tr><td>Support</td><td>Email</td><td>Email and call</td><td>Named contact, SLA</td></tr>
              <tr><td>Yearly verification, from year two</td><td>$99</td><td>$99</td><td>Included</td></tr>
            </tbody>
          </table>
        </div>

        <div className="addons">
          <div className="addon"><b>Extra agent</b><span>Link another agent to an existing company.</span><div className="pr">$29 each</div></div>
          <div className="addon"><b>Bring your own company</b><span>We check standing and link the agent.</span><div className="pr">From $199</div></div>
          <div className="addon"><b>Expedited filing</b><span>Same day where the state allows it.</span><div className="pr">$150</div></div>
          <div className="addon"><b>Custom custody</b><span>Your own treasury setup, reviewed with you.</span><div className="pr">Quoted</div></div>
        </div>
      </section>

      <section className="sec wrap" style={{ borderTop: "1px solid var(--line)" }}>
        <div className="sec-head center">
          <div className="eyebrow" style={{ justifyContent: "center" }}>
            <span className="bar" />
            <span>Questions</span>
            <span className="bar" />
          </div>
          <h2 style={{ marginTop: 16 }}>The things owners ask first.</h2>
        </div>
        <div className="faq">
          <details open>
            <summary>What does the state fee cover?</summary>
            <p>The Wyoming filing fee, paid to the state, passed through at cost. It is separate from our fee because it is not ours.</p>
          </details>
          <details>
            <summary>Can I use a company I already own?</summary>
            <p>Yes. We check its standing and attach the agent to it, so you do not pay for a second filing. That path is priced separately from formation.</p>
          </details>
          <details>
            <summary>What happens if I stop paying?</summary>
            <p>The company is yours and stays yours. You keep the entity, but the public attestation and the managed record stop, so counterparties can no longer check standing through us.</p>
          </details>
          <details>
            <summary>Do you take a percentage of what the agent earns?</summary>
            <p>No. We charge for the company, the record and the platform. Payments between your agent and its counterparties are not our revenue.</p>
          </details>
          <details>
            <summary>Is this legal advice?</summary>
            <p>No. We handle formation and records, and we work with counsel for the agreements. For advice about your own situation, speak to a lawyer.</p>
          </details>
        </div>
      </section>

      <section className="cta2">
        <div className="glow" />
        <div className="wrap" style={{ position: "relative" }}>
          <div className="eyebrow" style={{ justifyContent: "center" }}>
            <span className="bar" />
            <span>Start</span>
            <span className="bar" />
          </div>
          <h2 style={{ marginTop: 22 }}>Start with one company.</h2>
          <p>Add agents, companies and custody when you need them, not before.</p>
          <div className="cta" style={{ justifyContent: "center", marginTop: 34 }}>
            <Link className="btn primary" href="/start">Create a legal body</Link>
            <Link className="btn" href="/#how">How it works</Link>
          </div>
        </div>
      </section>
    </>
  );
}
