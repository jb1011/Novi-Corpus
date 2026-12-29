"use client";

import { useState } from "react";
import type { OutsideCheck, PersonRequest } from "@/lib/journey/server";
import { PERSON, PREVIEW } from "@/lib/journey/words";
import { SampleButton } from "./sample";
import { SquareCode } from "./SquareCode";
import { useAnswer } from "./useAnswer";
import type { JourneyActions } from "./useJourney";

type WorldCheck = Exclude<OutsideCheck, "identity">;

/** Something the founder confirms in the World App: that they are one person, or that they are here
 *  now. `request` is the code while it is open. */
export function useWorldApp(
  journey: JourneyActions,
  check: WorldCheck,
  then: (reading: "passed" | "failed") => void,
) {
  const { server } = journey;
  const [request, setRequest] = useState<PersonRequest | null>(null);
  const [asking, setAsking] = useState(false);
  useAnswer(
    request !== null,
    async () => {
      const reading = await server.readCheck(check);
      return reading === "running" ? null : reading;
    },
    (reading) => {
      setRequest(null);
      then(reading);
    },
  );
  function ask() {
    setAsking(true);
    const answer = check === "person" ? server.askPerson() : server.askPresence();
    void journey.after(answer, (given) => {
      setAsking(false);
      setRequest(given);
    });
  }
  return { request, asking, ask };
}

/** The open code. One to type is offered beside the one to scan: a phone that first has to install
 *  the app loses the scanned one. */
export function WorldCode({
  journey: { controls },
  check,
  request,
}: {
  journey: JourneyActions;
  check: WorldCheck;
  request: PersonRequest;
}) {
  const [typing, setTyping] = useState(false);
  const confirm = () => controls.checkAnswers(check);
  return (
    <div className="j-check">
      <div className="j-square" data-ready="true">
        <SquareCode says={request.link} label={PERSON.square} />
      </div>
      <div className="j-check-says">
        <p className="j-check-lead">{typing ? PERSON.codeLead : PERSON.lead}</p>
        {typing && <p className="j-code">{request.code}</p>}
        <p className="j-waits" role="status">
          <span className="j-spin" aria-hidden="true" />
          {PERSON.waiting}
        </p>
        <div className="j-check-ways">
          {/* A phone cannot scan its own screen. */}
          <button type="button" className="j-ghost j-on-phone" onClick={confirm}>
            {PERSON.onPhone}
          </button>
          <button type="button" className="j-ghost" onClick={() => setTyping(!typing)}>
            {typing ? PERSON.codeBack : PERSON.codeOpen}
          </button>
        </div>
        <p className="j-hint">{PERSON.codeNote}</p>
        <SampleButton onClick={confirm}>{PREVIEW.worldConfirms}</SampleButton>
      </div>
    </div>
  );
}
