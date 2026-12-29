import { ExternalMark } from "@/components/home/ExternalMark";

function Notice({ href, title }: { href: string; title: string }) {
  const words = title.split(" ");
  const last = words.pop() ?? title;
  return (
    <a href={href}>
      <b>
        {words.length > 0 ? `${words.join(" ")} ` : null}
        <span className="ext-keep">
          {last}
          <ExternalMark />
        </span>
      </b>
      <span>Docs site</span>
    </a>
  );
}

export function LegalPage() {
  return (
    <>
      <section className="solo wrap">
        <p className="kicker">Legal</p>
        <h1>The notices that govern the service.</h1>
        <p className="lead">These pages live on the docs site. Some of the full texts are still being written.</p>
      </section>

      <nav className="doc-index wrap" aria-label="Legal notices">
        <Notice href="https://docs.novicorpus.com/policies/terms/" title="Terms of use" />
        <Notice href="https://docs.novicorpus.com/policies/privacy/" title="Privacy notice" />
        <Notice href="https://docs.novicorpus.com/policies/guardian-notice/" title="Privacy notice for the guardian" />
        <Notice href="https://docs.novicorpus.com/policies/lawful-requests/" title="Lawful requests" />
        <Notice href="https://docs.novicorpus.com/policies/notices/" title="Notices" />
      </nav>

      <section className="legal-note wrap">
        <p>Novi Corpus is not a law firm. These pages describe the service. For advice about your company or your agent, ask your own lawyer.</p>
      </section>
    </>
  );
}
