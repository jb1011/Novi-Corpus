import Link from "next/link";

export function CareersPage() {
  return (
    <>
      <section className="sparse wrap">
        <p className="kicker">Careers</p>
        <h1>Work on legal bodies for agents.</h1>
        <p className="lead">We are a small team building the company, the guardian record, and the public link. Open roles will be listed on this page.</p>
      </section>

      <section className="role-empty wrap">
        <p className="kicker">Open roles</p>
        <h2>More roles coming soon.</h2>
        <p>When a role opens, this page will name the work, the place, and how to apply.</p>
      </section>

      <section className="ink-band">
        <div className="wrap">
          <p className="kicker">Write to us</p>
          <h2>Talk before a role is listed.</h2>
          <p>
            Use <Link href="/demo">the demo form</Link> on the live site and say you are writing about work.
          </p>
        </div>
      </section>
    </>
  );
}
