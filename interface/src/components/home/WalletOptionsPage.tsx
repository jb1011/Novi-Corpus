export function WalletOptionsPage() {
  return (
    <>
      <section className="ed wrap">
        <p className="kicker">Wallet options</p>
        <h1>The guardian wallet signs.</h1>
        <p className="lead">On the live product, the wallet you sign in with is the guardian. It signs the declaration and the link. Novi Corpus does not take custody of that wallet.</p>
      </section>

      <section className="holders wrap">
        <article>
          <h2>Guardian wallet</h2>
          <p>You connect the wallet that will answer for the company. Signing in asks for a signature. It sends nothing and approves nothing.</p>
        </article>
        <article>
          <h2>Agent key</h2>
          <p>The agent signs its own acts with its own key. A counterparty checks the act against the public record.</p>
        </article>
        <article>
          <h2>Novi Corpus</h2>
          <p>Holds no keys for the guardian or the agent. The company wallet stays with the person who controls it.</p>
        </article>
      </section>

      <section className="ink-band">
        <div className="wrap">
          <p className="kicker">Custody</p>
          <h2>The keys stay with you.</h2>
          <p>A managed treasury, with caps and a pause, belongs to a later product. It is not part of the live legal body.</p>
        </div>
      </section>
    </>
  );
}
