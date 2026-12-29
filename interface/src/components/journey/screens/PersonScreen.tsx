"use client";

import { useState } from "react";
import type { PersonRequest } from "@/lib/journey/server";
import { LOCKS, NAV, PERSON, PREVIEW } from "@/lib/journey/words";
import { Facts, Passed, Problem } from "../checks";
import { Question, type Act } from "../Question";
import { SampleButton } from "../sample";
import { SquareCode, SquareToCome } from "../SquareCode";
import { useAnswer } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

/** The founder shows, in the World App, that they are one real person. A code to type is offered
 *  beside the one to scan: a phone that first has to install the app loses the scanned one. */
export function PersonScreen({ journey }: { journey: JourneyActions }) {
  const { server, controls } = journey;
  const result = journey.state.checks.person;
  const [request, setRequest] = useState<PersonRequest | null>(null);
  const [asking, setAsking] = useState(false);
  const [typing, setTyping] = useState(false);

  useAnswer(
    request !== null,
    async () => {
      const reading = await server.readCheck("person");
      return reading === "running" ? null : reading;
    },
    (reading) => {
      setRequest(null);
      journey.send({ type: "check", check: "person", result: reading });
    },
  );

  if (result === "passed")
    return (
      <Question journey={journey}>
        <Passed check="person" lead={PERSON.passed}>
          <p>{PERSON.passedNote}</p>
        </Passed>
      </Question>
    );

  function ask() {
    setAsking(true);
    void journey.after(server.askPerson(), (given) => {
      setAsking(false);
      setRequest(given);
    });
  }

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
      <div className="j-check">
        <div className="j-square" data-ready={request !== null}>
          {request === null ? (
            <SquareToCome />
          ) : (
            <SquareCode says={request.link} label={PERSON.square} />
          )}
        </div>
        <div className="j-check-says">
          {request === null ? (
            <>
              {result === "failed" && <Problem lead={PERSON.failed} note={PERSON.failedNote} />}
              <Facts check="person" />
            </>
          ) : (
            <>
              <p className="j-check-lead">{typing ? PERSON.codeLead : PERSON.lead}</p>
              {typing && <p className="j-code">{request.code}</p>}
              <p className="j-waits" role="status">
                <span className="j-spin" aria-hidden="true" />
                {PERSON.waiting}
              </p>
              <div className="j-check-ways">
                {/* A phone cannot scan its own screen. */}
                <button
                  type="button"
                  className="j-ghost j-on-phone"
                  onClick={() => controls.checkAnswers("person")}
                >
                  {PERSON.onPhone}
                </button>
                <button type="button" className="j-ghost" onClick={() => setTyping(!typing)}>
                  {typing ? PERSON.codeBack : PERSON.codeOpen}
                </button>
              </div>
              <p className="j-hint">{PERSON.codeNote}</p>
              <SampleButton onClick={() => controls.checkAnswers("person")}>
                {PREVIEW.worldConfirms}
              </SampleButton>
            </>
          )}
        </div>
      </div>
    </Question>
  );
}
