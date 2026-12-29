import type { JourneyState } from "@/lib/journey/state";
import { companyOf } from "@/lib/journey/ways";
import { LIVE } from "@/lib/journey/words";
import { Cord, SmallMark } from "./Engraving";
import { CheckIcon } from "./icons";
import type { JourneyActions } from "./useJourney";

/** The map around the card, above it: the founder, and the ground of their company. The card itself
 *  is the page's own: it moves here from beside the questions. */
export function MapAbove({ state }: { state: JourneyState }) {
  return (
    <>
      <div className="j-map-you j-map-part">
        <span className="j-map-face">
          <CheckIcon check="person" size={30} />
        </span>
        <p>
          <strong>{LIVE.you}</strong>
          <span className="j-hint">{LIVE.guardian}</span>
        </p>
      </div>
      <div className="j-map-cord j-map-part">
        <Cord />
      </div>
      <div className="j-plot j-map-part" aria-hidden="true" />
      <div className="j-plot-head j-map-part">
        <p className="j-label">{LIVE.company}</p>
        <h2>{state.filedName}</h2>
        {state.filingNumber !== null && <p className="j-hint">{state.filingNumber}</p>}
      </div>
    </>
  );
}

/** What else stands on that ground: the company's other agents, and a place for the next. */
export function MapBeside({ journey }: { journey: JourneyActions }) {
  const { state } = journey;
  return (
    <div className="j-plot-more j-map-part">
      <div className="j-plot-places">
        {state.otherAgents.length > 0 && (
          <ul className="j-plot-others" aria-label={LIVE.others}>
            {state.otherAgents.map((agent) => (
              <li key={agent}>
                <SmallMark name={agent} filled />
                <span>{agent}</span>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="j-open-place"
          onClick={() => journey.addAgent(companyOf(state))}
        >
          {LIVE.addAgent}
        </button>
      </div>
      <p className="j-hint">{LIVE.treasury}</p>
    </div>
  );
}
