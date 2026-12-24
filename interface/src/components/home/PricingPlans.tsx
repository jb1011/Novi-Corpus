import Link from "next/link";

function Tick() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

export function PricingPlans() {
  return (
    <div className="plans">
      <article className="plan">
        <h3>Formation</h3>
        <p className="desc">One company for one agent. The common case, handled end to end.</p>
        <div className="amount">
          <b>$99</b>
          <span>+ $100 state fee</span>
        </div>
        <ul>
          <li><Tick /><span>Wyoming DAO LLC filing and registered agent, year one</span></li>
          <li><Tick /><span>Operating agreement and guardian verification</span></li>
          <li><Tick /><span>USDC treasury on Arc and public record</span></li>
          <li><Tick /><span>One agent linked, spending limits set</span></li>
        </ul>
        <Link className="btn primary" href="/start?path=form">Start formation</Link>
        <div className="fine">Filed in 3 to 5 business days</div>
      </article>

      <article className="plan featured">
        <span className="flag">Most owners</span>
        <h3>Formation Plus</h3>
        <p className="desc">A custom structure, faster filing, and room for several agents.</p>
        <div className="amount">
          <b>$499</b>
          <span>+ $100 state fee</span>
        </div>
        <ul>
          <li><Tick /><span>Everything in Formation</span></li>
          <li><Tick /><span>Custom operating agreement and spend rules</span></li>
          <li><Tick /><span>Priority filing, 1 to 2 business days</span></li>
          <li><Tick /><span>Up to three agents on the same body</span></li>
        </ul>
        <Link className="btn primary" href="/start?path=form">Start formation</Link>
        <div className="fine">Onboarding call included</div>
      </article>

      <article className="plan">
        <h3>Platform</h3>
        <p className="desc">For a product with many agents, or many companies behind them.</p>
        <div className="amount">
          <b>Custom</b>
        </div>
        <ul>
          <li><Tick /><span>Bulk formation and agent linking</span></li>
          <li><Tick /><span>API and webhooks for records and standing</span></li>
          <li><Tick /><span>Named support and an SLA</span></li>
          <li><Tick /><span>Custom custody and treasury setup</span></li>
        </ul>
        <Link className="btn" href="/demo">Talk to us</Link>
        <div className="fine">Priced per company, per year</div>
      </article>
    </div>
  );
}
