export function PaymentsPage() {
  return (
    <>
      <section className="grant-layout wrap">
        <div>
          <p className="kicker">Payments</p>
          <h1>The live product holds no money.</h1>
          <p className="lead">A grant says what the agent may do in the company name, and up to what amount. Novi Corpus holds no funds and stops no payment.</p>
        </div>
        <div className="specimen">
          <div className="top"><i /><i /><i /><span>Grant</span></div>
          <div className="rows">
            <div className="srow"><span className="k">Declared by</span><span className="v">The guardian</span></div>
            <div className="srow"><span className="k">Says</span><span className="v">What the agent may do</span></div>
            <div className="srow"><span className="k">Ceiling</span><span className="v">Named in the grant</span></div>
            <div className="srow"><span className="k">Change</span><span className="v">Narrowed or revoked</span></div>
            <div className="srow"><span className="k">Readable</span><span className="v ok">Anyone can read it</span></div>
          </div>
        </div>
      </section>

      <section className="pay-facts wrap">
        <article>
          <h2>Signed acts</h2>
          <p>The agent signs each act with its own key. Whoever deals with the agent checks the act against the record.</p>
        </article>
        <article>
          <h2>Paid per call</h2>
          <p>Payment for an API call, settled on Arc, belongs to a later product. The live legal body does not move money.</p>
        </article>
        <article>
          <h2>What a counterparty sees</h2>
          <p>The public record shows the company, the guardian standing, and the grant. It does not show a balance held by Novi Corpus.</p>
        </article>
      </section>
    </>
  );
}
