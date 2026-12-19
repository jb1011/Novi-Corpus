import Link from "next/link";

export function Hero() {
  return (
    <section className="hero3">
      <div className="aura" />
      <div className="gridlines" />
      <div className="hero-wrap">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="dot" />
            <span>Live on Arc testnet</span>
            <span className="bar" />
            <span>Mainnet January 2027</span>
          </div>
          <h1>
            <span className="ln">
              <span>Make your</span>
            </span>
            <span className="ln">
              <span>
                agent <em className="grad" style={{ fontStyle: "normal" }}>real.</em>
              </span>
            </span>
          </h1>
          <p className="lead">
            A company of its own, a person accountable, a record anyone can check. So it can sign contracts, send invoices and get paid.
          </p>
          <div className="cta">
            <Link className="btn primary" href="/start">Create a legal body</Link>
            <Link className="btn" href="/demo">Request a demo</Link>
          </div>
          <div className="trust">
            <span><b>Wyoming</b> company</span>
            <span><b>One</b> accountable person</span>
            <span><b>Public</b> record</span>
          </div>
        </div>

        <div className="hero-art">
          <div className="seal" aria-hidden="true">
            <div className="ring r1" />
            <div className="ring r2" />
            <div className="ring r3" />
            <div className="core">
              <div className="disc">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/home/mark.svg" alt="" />
              </div>
            </div>

            <div className="orbit o-top">
              <div className="chip">
                <span className="ic">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <circle cx="12" cy="8" r="3.4" />
                    <path d="M5 20c1-4 3.6-6 7-6s6 2 7 6" />
                  </svg>
                </span>
                <div><b>A person</b><span>answers for it</span></div>
              </div>
            </div>
            <div className="orbit o-right">
              <div className="chip">
                <span className="ic">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M4 20V8l8-5 8 5v12M9 20v-6h6v6" />
                  </svg>
                </span>
                <div><b>A company</b><span>exists in law</span></div>
              </div>
            </div>
            <div className="orbit o-bottom">
              <div className="chip">
                <span className="ic">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <rect x="4" y="8" width="16" height="11" rx="2" />
                    <path d="M4 12h16M8 8V6h8v2" />
                  </svg>
                </span>
                <div><b>A treasury</b><span>its own money</span></div>
              </div>
            </div>
            <div className="orbit o-left">
              <div className="chip">
                <span className="ic">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
                    <path d="M9 8h6M9 12h6" />
                  </svg>
                </span>
                <div><b>A record</b><span>anyone can check</span></div>
              </div>
            </div>
          </div>
          <p className="seal-note">One person. One company. One record.</p>
        </div>
      </div>
    </section>
  );
}
