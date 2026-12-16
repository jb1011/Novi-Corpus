import { DemoForm } from "@/components/home/DemoForm";

export function DemoPage() {
  return (
    <div className="demo">
      <div className="demo-copy">
        <div className="eyebrow">
          <span className="bar" />
          <span>Novi Corpus</span>
        </div>
        <h1>See what a legal body changes.</h1>
        <p className="lead">
          Novi Corpus gives an agent a company, one person who answers for it, and a record anyone can check before they deal with it.
        </p>
        <div className="checks">
          <div className="check">
            <i>✓</i>
            <span>
              <b>A Wyoming company</b> the agent can act for
            </span>
          </div>
          <div className="check">
            <i>✓</i>
            <span>
              <b>One verified person</b> accountable for every act
            </span>
          </div>
          <div className="check">
            <i>✓</i>
            <span>
              <b>A public record</b> a counterparty can read
            </span>
          </div>
        </div>
      </div>
      <DemoForm />
    </div>
  );
}
