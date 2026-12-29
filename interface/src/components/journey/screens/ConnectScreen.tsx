"use client";

import { WAIT } from "@/lib/journey/words";
import { Question } from "../Question";
import { useConnect } from "../useConnect";
import type { JourneyActions } from "../useJourney";

/** The agent connects, where nothing is being filed: the company was there before. */
export function ConnectScreen({ journey }: { journey: JourneyActions }) {
  const { act, body } = useConnect(journey);
  return (
    <Question journey={journey} act={act}>
      <section className="j-connect" aria-label={WAIT.connect(journey.state.agentName)}>
        {body}
      </section>
    </Question>
  );
}
