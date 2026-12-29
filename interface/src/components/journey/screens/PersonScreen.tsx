"use client";

import { LOCKS, NAV, PERSON } from "@/lib/journey/words";
import { Facts, Passed, Problem } from "../checks";
import { Question, type Act } from "../Question";
import { SquareToCome } from "../SquareCode";
import type { JourneyActions } from "../useJourney";
import { WorldCode, useWorldApp } from "../WorldApp";

/** The founder shows, in the World App, that they are one real person. */
export function PersonScreen({ journey }: { journey: JourneyActions }) {
  const result = journey.state.checks.person;
  const { request, asking, ask } = useWorldApp(journey, "person", (reading) =>
    journey.send({ type: "check", check: "person", result: reading }),
  );

  if (result === "passed")
    return (
      <Question journey={journey}>
        <Passed check="person" lead={PERSON.passed}>
          <p>{PERSON.passedNote}</p>
        </Passed>
      </Question>
    );

  const act: Act =
    request !== null
      ? { label: NAV.next, lock: LOCKS.check.person, run: () => {} }
      : {
          label: asking ? PERSON.showBusy : result === "failed" ? PERSON.again : PERSON.show,
          busy: asking,
          run: ask,
        };

  return (
    <Question journey={journey} act={act}>
      {request !== null ? (
        <WorldCode journey={journey} check="person" request={request} />
      ) : (
        <div className="j-check">
          <div className="j-square">
            <SquareToCome />
          </div>
          <div className="j-check-says">
            {result === "failed" && <Problem lead={PERSON.failed} note={PERSON.failedNote} />}
            <Facts check="person" />
          </div>
        </div>
      )}
    </Question>
  );
}
