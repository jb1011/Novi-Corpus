import type { Screen } from "@/lib/journey/state";
import { canOpen } from "@/lib/journey/steps";
import { BUILT } from "@/lib/journey/words";
import { TickIcon } from "./icons";
import type { JourneyActions } from "./useJourney";

export type RecapLine = {
  label: string;
  says: string;
  /** Smaller, under it. What is empty is left out. */
  more?: readonly string[];
  /** The question it changes. Without a button where that question is closed. */
  opens: Screen;
};

/** What the founder has said, line by line, each with the way back to its question. */
export function Recap({ journey, lines }: { journey: JourneyActions; lines: readonly RecapLine[] }) {
  return (
    <ul className="j-recap">
      {lines.map(({ label, says, more = [], opens }) => (
        <li key={label}>
          <span className="j-dot">
            <TickIcon size={14} />
          </span>
          <span className="j-label">{label}</span>
          <span className="j-recap-says">
            {says}
            {more.filter(Boolean).map((text) => (
              <span key={text} className="j-hint">
                {text}
              </span>
            ))}
          </span>
          {canOpen(journey.state, opens) && (
            <button
              type="button"
              className="j-quiet"
              aria-label={BUILT.change(label)}
              onClick={() => journey.go(opens)}
            >
              {BUILT.changeShort}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
