"use client";

import { companyOf } from "@/lib/journey/ways";
import { FILED } from "@/lib/journey/words";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";
import { OtherName, TaxForm } from "./WaitScreen";

/** The company is filed, with no agent in it. There is no seal and nothing is live: a company alone
 *  does nothing yet. */
export function FiledScreen({ journey }: { journey: JourneyActions }) {
  const { state } = journey;
  const add = () => journey.addAgent(companyOf(state));
  return (
    <Question journey={journey} act={{ label: FILED.add, run: add }}>
      <OtherName state={state} />
      <div className="j-filed">
        <div className="j-filed-ground">
          <p className="j-label">{state.filingNumber}</p>
          <button type="button" className="j-open-place" onClick={add}>
            {FILED.place}
          </button>
        </div>
        <div>
          <h2>{FILED.noteLead}</h2>
          <p>{FILED.note}</p>
          <p className="j-hint">{FILED.later}</p>
        </div>
      </div>
      <TaxForm journey={journey} />
    </Question>
  );
}
