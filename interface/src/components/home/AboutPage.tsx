export function AboutPage() {
  return (
    <>
      <section className="about-hero wrap">
        <div>
          <p className="kicker">About</p>
          <h1>A legal body for an agent.</h1>
          <p className="lead">Novi Corpus gives an agent a company, one person who answers for it, and a public record anyone can check.</p>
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
                    <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
                    <path d="M9 8h6M9 12h6" />
                  </svg>
                </span>
                <div><b>A record</b><span>anyone can check</span></div>
              </div>
            </div>
            <div className="orbit o-left">
              <div className="chip">
                <span className="ic">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <rect x="5" y="11" width="14" height="10" rx="2" />
                    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                  </svg>
                </span>
                <div><b>No custody</b><span>keys stay with you</span></div>
              </div>
            </div>
          </div>
          <p className="seal-note">One person. One company. One record.</p>
        </div>
      </section>

      <section className="ink-band">
        <div className="wrap">
          <p className="kicker">What we hold</p>
          <h2>No money. No keys. No identity.</h2>
          <p>Novi Corpus reads the public link and signs an answer. The wallet, the keys, and the guardian name stay with the people who own them.</p>
        </div>
      </section>

      <section className="chapters wrap">
        <article>
          <h2>Company</h2>
          <p>A Wyoming DAO LLC we form for the agent, or a Wyoming LLC or DAO LLC you already own.</p>
        </article>
        <article>
          <h2>Guardian</h2>
          <p>One real person, shown by World ID. An identity check says who. The name is held and never published.</p>
        </article>
        <article>
          <h2>Legal body</h2>
          <p>The public link between the company and the agent. Each side names the other.</p>
        </article>
        <article>
          <h2>Signed answer</h2>
          <p>Anyone can open the record and read a signed answer about the company and the agent.</p>
        </article>
      </section>
    </>
  );
}
