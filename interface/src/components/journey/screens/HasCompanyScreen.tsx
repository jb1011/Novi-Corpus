import { COMPANY, OWN } from "@/lib/journey/words";
import { NewCompanyDrawing, OwnCompanyDrawing, TickIcon } from "../icons";
import { Question } from "../Question";
import { SignInIfMissing } from "../SignIn";
import type { JourneyActions } from "../useJourney";

const KINDS = [
  { kind: "new", Drawing: NewCompanyDrawing },
  { kind: "existing", Drawing: OwnCompanyDrawing },
] as const;

export function HasCompanyScreen({ journey }: { journey: JourneyActions }) {
  const chosen = journey.state.companyKind;
  return (
    <Question journey={journey}>
      <div className="j-choices" role="radiogroup" aria-labelledby="j-question-title">
        {KINDS.map(({ kind, Drawing }, i) => (
          <label key={kind} className="j-choice" data-on={chosen === kind}>
            <input
              type="radio"
              name="j-company-kind"
              data-first={i === 0 || undefined}
              checked={chosen === kind}
              onChange={() => journey.send({ type: "companyKind", value: kind })}
            />
            <Drawing />
            <span className="j-choice-title">{COMPANY.kinds[kind].title}</span>
            <span className="j-choice-line">{COMPANY.kinds[kind].line}</span>
            <span className="j-choice-tick" aria-hidden="true">
              {chosen === kind && <TickIcon size={14} />}
            </span>
          </label>
        ))}
      </div>
      {chosen === "existing" && <SignInIfMissing journey={journey} lead={OWN.saveLead} />}
    </Question>
  );
}
