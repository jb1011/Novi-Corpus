export function GuardianshipPage() {
  return (
    <>
      <section className="one-hero wrap">
        <div className="one-mark" aria-hidden="true">1</div>
        <div>
          <p className="kicker">Guardianship</p>
          <h1>One person answers for the company.</h1>
          <p className="lead">The guardian is the wallet you sign in with. World ID shows that wallet is backed by one real person. An identity check says who.</p>
        </div>
      </section>

      <section className="spec-list wrap">
        <article>
          <h2>World ID</h2>
          <p>World ID gives Novi Corpus a number that stays the same for this service. It sends no name, image, or document. A legal body needs a credential from an Orb, a passport, or a Japanese My Number Card.</p>
        </article>
        <article>
          <h2>Who the beta takes</h2>
          <p>Guardians who live in the United States or the United Kingdom. During the beta the service is not offered in North Carolina.</p>
        </article>
        <article>
          <h2>What the guardian can do</h2>
          <ul>
            <li>Approve the agreement and sign every change.</li>
            <li>Approve an upgrade of the legal body code.</li>
            <li>Close the legal body.</li>
            <li>Declare what the agent may do, in a grant anyone can read.</li>
          </ul>
        </article>
        <article>
          <h2>What stays private</h2>
          <p>The guardian name is held for the filing and the identity check. The public record does not publish it.</p>
        </article>
      </section>

      <section className="ink-band">
        <div className="wrap">
          <p className="kicker">The public record</p>
          <h2>The name stays unpublished.</h2>
          <p>Anyone can see that a verified person stands behind the company. The name itself is held for the filing, not shown on the record.</p>
        </div>
      </section>
    </>
  );
}
