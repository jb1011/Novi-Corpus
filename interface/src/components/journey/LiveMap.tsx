import type { JourneyState } from "@/lib/journey/state";
import { LIVE } from "@/lib/journey/words";
import { Cord } from "./Engraving";
import { CheckIcon } from "./icons";
import { NotYet } from "./NotYet";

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

/** What else will stand on that ground. */
export function MapBeside() {
  return (
    <div className="j-plot-more j-map-part">
      <NotYet door="anotherAgent" />
      <p className="j-hint">{LIVE.treasury}</p>
    </div>
  );
}
