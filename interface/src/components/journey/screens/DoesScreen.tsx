import { DOES_MAX } from "@/lib/journey/state";
import { DOES } from "@/lib/journey/words";
import { WriteLine } from "../fields";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";

/** From here the founder is told how much room is left. */
const NEAR_THE_END = 25;

export function DoesScreen({ journey }: { journey: JourneyActions }) {
  const { agentDoes } = journey.state;
  const write = (value: string) => journey.send({ type: "agentDoes", value });
  const left = DOES_MAX - agentDoes.length;
  return (
    <Question journey={journey}>
      <WriteLine
        first
        label={DOES.label}
        value={agentDoes}
        onChange={write}
        placeholder={DOES.placeholder}
        max={DOES_MAX}
      />
      <div className="j-under">
        <p className="j-hint">{DOES.record}</p>
        {left <= NEAR_THE_END && <p className="j-hint j-count">{DOES.left(left)}</p>}
      </div>
      <div className="j-ideas">
        <p className="j-label">{DOES.ideasLead}</p>
        <div className="j-chips">
          {DOES.ideas.map((idea) => (
            <button
              key={idea}
              type="button"
              className="j-chip j-chip-tall"
              aria-pressed={agentDoes === idea}
              onClick={() => write(idea)}
            >
              {idea}
            </button>
          ))}
        </div>
      </div>
    </Question>
  );
}
