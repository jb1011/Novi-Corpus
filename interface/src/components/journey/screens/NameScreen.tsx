import { NAME } from "@/lib/journey/words";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";

/** The first question. The name is written on a line, as on a certificate, and the card follows. */
export function NameScreen({ journey }: { journey: JourneyActions }) {
  return (
    <Question journey={journey}>
      <div className="j-write">
        <input
          data-first
          type="text"
          aria-label={NAME.label}
          placeholder={NAME.placeholder}
          value={journey.state.agentName}
          onChange={(event) => journey.send({ type: "agentName", value: event.target.value })}
          autoComplete="off"
          autoCapitalize="words"
          spellCheck={false}
          maxLength={60}
        />
        <span className="j-write-line" aria-hidden="true" />
      </div>
      <p className="j-hint">{NAME.hint}</p>
      <p className="j-hint">{NAME.record}</p>
      {journey.state.way === "agentFirst" && (
        <button
          type="button"
          className="j-quiet"
          onClick={() => journey.send({ type: "way", value: "companyFirst" })}
        >
          {NAME.later}
        </button>
      )}
    </Question>
  );
}
