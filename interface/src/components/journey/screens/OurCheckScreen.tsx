"use client";

import { OUR_CHECK, PREVIEW } from "@/lib/journey/words";
import { Problem } from "../checks";
import { Question, type Act } from "../Question";
import { SampleChoice } from "../sample";
import { Track, type TrackStop } from "../Track";
import { useAnswer } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

/** Novi Corpus checks a company that the founder already has. A person does it. The founder pays only
 *  after it, so a company we refuse costs them nothing. */
export function OurCheckScreen({ journey }: { journey: JourneyActions }) {
  const { state, server, controls } = journey;
  const { ourCheck, refusedFor } = state;
  useAnswer(
    ourCheck === "sent",
    async () => {
      const reading = await server.readOurCheck();
      return reading.kind === "sent" ? null : reading;
    },
    ({ kind, why }) =>
      journey.send(
        kind === "accepted"
          ? { type: "ourCheck", result: "accepted" }
          : { type: "ourCheck", result: "refused", why: why ?? "other" },
      ),
  );

  const refused = ourCheck === "refused" && refusedFor !== null;
  const accepted = ourCheck === "accepted";
  const { sent, checking, accepted: last } = OUR_CHECK.stops;
  const stops: TrackStop[] = [
    { id: "sent", kind: "done", ...sent },
    {
      id: "checking",
      kind: accepted ? "done" : refused ? "stopped" : "now",
      ...checking,
      status: accepted || refused ? undefined : OUR_CHECK.now,
    },
    { id: "accepted", kind: accepted ? "done" : "next", ...last },
  ];
  const act: Act | undefined = refused
    ? { label: OUR_CHECK.correct, run: () => journey.send({ type: "corrects" }) }
    : undefined;
  return (
    <Question
      journey={journey}
      act={act}
      says={accepted ? OUR_CHECK.acceptedLine : refused ? OUR_CHECK.refusedLine : OUR_CHECK.sent}
    >
      <div className="j-filing">
        <Track label={OUR_CHECK.label} stops={stops} />
        {refused && <Problem {...OUR_CHECK.why[refusedFor]} />}
        {refused && (
          <button
            type="button"
            className="j-quiet j-other-way"
            onClick={() => journey.send({ type: "formsInstead" })}
          >
            {OUR_CHECK.instead}
          </button>
        )}
        {ourCheck === "sent" && (
          <>
            <p className="j-hint">{OUR_CHECK.email}</p>
            <SampleChoice
              who={PREVIEW.novi}
              can={[
                { says: PREVIEW.accepts, run: () => controls.weAnswer() },
                { says: PREVIEW.refuses, run: () => controls.weAnswer("control_not_shown") },
              ]}
            />
          </>
        )}
      </div>
    </Question>
  );
}
