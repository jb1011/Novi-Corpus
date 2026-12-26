export function IdentityLinkPage() {
  return (
    <>
      <section className="split-hero wrap">
        <div>
          <p className="kicker">Identity link</p>
          <h1>The agent and the company name each other.</h1>
          <p className="lead">The legal body is the public link. The agent identity names the company, and the company names the agent, so neither side can claim the link alone.</p>
        </div>
        <div className="link-stage" aria-hidden="true">
          <svg viewBox="0 0 520 280" role="img">
            <g className="node node-co">
              <rect x="18" y="48" width="180" height="120" rx="18" fill="var(--panel)" stroke="var(--line-2)" />
              <text x="40" y="98" fill="var(--ink)" fontFamily="Archivo, sans-serif" fontSize="18">Company</text>
              <text x="40" y="124" fill="var(--dim)" fontFamily="Archivo, sans-serif" fontSize="13">Wyoming DAO LLC</text>
            </g>
            <g className="node node-ag">
              <rect x="322" y="48" width="180" height="120" rx="18" fill="var(--panel)" stroke="var(--line-2)" />
              <text x="344" y="98" fill="var(--ink)" fontFamily="Archivo, sans-serif" fontSize="18">Agent</text>
              <text x="344" y="124" fill="var(--dim)" fontFamily="Archivo, sans-serif" fontSize="13">its identity</text>
            </g>
            <path className="link-draw" d="M198 108 H322" stroke="var(--blue)" strokeWidth="2" strokeDasharray="7 7" />
            <g className="link-plus">
              <circle cx="260" cy="108" r="16" fill="var(--bg)" stroke="var(--line-2)" />
              <path d="M252 108h16M260 100v16" stroke="var(--mint)" strokeWidth="1.6" />
            </g>
            <g className="link-record">
              <rect x="150" y="196" width="220" height="56" rx="14" fill="var(--panel-2)" stroke="var(--line)" />
              <text x="170" y="220" fill="var(--dim)" fontFamily="Archivo, sans-serif" fontSize="11">PUBLIC RECORD</text>
              <text x="170" y="240" fill="var(--mint)" fontFamily="Archivo, sans-serif" fontSize="14">Link stands</text>
            </g>
          </svg>
        </div>
      </section>

      <section className="answer-spec wrap">
        <h2>A signed answer anyone can open.</h2>
        <p className="lead" style={{ marginTop: 14, maxWidth: "38rem" }}>Novi Corpus reads both sides and signs an answer. The answer is good for five minutes.</p>
        <div className="specimen">
          <div className="top"><i /><i /><i /><span>Signed answer</span></div>
          <div className="rows">
            <div className="srow"><span className="k">Company</span><span className="v">Names the agent</span></div>
            <div className="srow"><span className="k">Agent</span><span className="v">Names the company</span></div>
            <div className="srow"><span className="k">Standing</span><span className="v ok">Link stands</span></div>
            <div className="srow"><span className="k">Good for</span><span className="v">Five minutes</span></div>
          </div>
        </div>
      </section>

      <section className="seq wrap">
        <article>
          <h3>Two names, one link</h3>
          <p>The agent public identity on Arc names its legal body. The legal body names the agent. A reader can check both sides.</p>
        </article>
        <article>
          <h3>A change waits in public</h3>
          <p>A change to the agreement needs the guardian signature, then a public wait. The guardian can stop the change during that wait.</p>
        </article>
        <article>
          <h3>What we hold</h3>
          <p>Novi Corpus reads the link and signs the answer. It holds no money, keys, or identity.</p>
        </article>
      </section>
    </>
  );
}
