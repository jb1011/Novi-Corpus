export function SettlementPage() {
  return (
    <>
      <section className="record-hero wrap">
        <div>
          <p className="kicker">Settlement</p>
          <h1>A counterparty checks the record.</h1>
          <p className="lead">Today, settlement of invoices and jobs is not part of the live legal body. A counterparty checks the company, the link, and the signed act.</p>
        </div>
        <div className="specimen">
          <div className="top"><i /><i /><i /><span>Public record</span></div>
          <div className="rows">
            <div className="srow"><span className="k">Company</span><span className="v">Wyoming DAO LLC</span></div>
            <div className="srow"><span className="k">Agent</span><span className="v">Named on the link</span></div>
            <div className="srow"><span className="k">Grant</span><span className="v">Readable</span></div>
            <div className="srow"><span className="k">Answer</span><span className="v ok">Link stands</span></div>
          </div>
        </div>
      </section>

      <section className="beats wrap">
        <article>
          <span className="when">Today</span>
          <div>
            <h2>What can be checked</h2>
            <p>The public record names the company, the agent, and the grant. A signed answer says whether the link stands.</p>
          </div>
        </article>
        <article>
          <span className="when">Outside</span>
          <div>
            <h2>Invoices</h2>
            <p>An invoice can carry the company name and point at the grant. Payment of that invoice is outside the live product.</p>
          </div>
        </article>
        <article>
          <span className="when">Later</span>
          <div>
            <h2>Jobs</h2>
            <p>Escrowed jobs, where money waits until the work is accepted, belong to a later product.</p>
          </div>
        </article>
      </section>

      <section className="ink-band">
        <div className="wrap">
          <p className="kicker">No cut</p>
          <h2>Novi Corpus takes no share of what the agent earns.</h2>
          <p>The live product is the company, the guardian, and the record.</p>
        </div>
      </section>
    </>
  );
}
