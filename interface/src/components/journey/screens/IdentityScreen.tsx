"use client";

import { useState } from "react";
import { ownsCompany } from "@/lib/journey/state";
import { IDENTITY, LOCKS, NAV, PREVIEW } from "@/lib/journey/words";
import { Facts, Passed, Problem } from "../checks";
import { CameraIcon, CheckIcon } from "../icons";
import { Question, type Act } from "../Question";
import { StripeWindow } from "../sample";
import { useAnswer, useFounder } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

const NEED_ICONS = [<CheckIcon key="document" check="identity" size={22} />, <CameraIcon key="camera" size={22} />];

/** The founder's document, checked on Stripe's own page. Their name comes back from it: nobody
 *  types it. */
export function IdentityScreen({ journey }: { journey: JourneyActions }) {
  const { server, controls } = journey;
  const result = journey.state.checks.identity;
  const own = ownsCompany(journey.state);
  const [stage, setStage] = useState<"idle" | "opening" | "away" | "reading">("idle");
  const name = useFounder(server, result)?.name ?? null;

  useAnswer(
    stage === "reading",
    async () => {
      const reading = await server.readCheck("identity");
      return reading === "running" ? null : reading;
    },
    (reading) => {
      setStage("idle");
      journey.send({ type: "check", check: "identity", result: reading });
    },
  );

  if (result === "passed")
    return (
      <Question journey={journey}>
        <Passed check="identity" lead={IDENTITY.passed}>
          {name !== null && <p>{(own ? IDENTITY.passedNameOwn : IDENTITY.passedName)(name)}</p>}
          <p className="j-hint">{IDENTITY.passedNote}</p>
        </Passed>
      </Question>
    );

  function open() {
    setStage("opening");
    void journey.after(server.openIdentityCheck(), () => setStage("away"));
  }

  const act: Act =
    stage === "reading"
      ? { label: NAV.next, lock: LOCKS.reading, run: () => {} }
      : {
          label:
            stage === "idle"
              ? result === "failed"
                ? IDENTITY.again
                : IDENTITY.start
              : IDENTITY.opening,
          busy: stage !== "idle",
          run: open,
        };

  return (
    <Question journey={journey} act={act}>
      {stage === "reading" ? (
        <div className="j-reading" role="status">
          <span className="j-spin" aria-hidden="true" />
          <div>
            <p className="j-check-lead">{IDENTITY.reading}</p>
            <p className="j-hint">{IDENTITY.readingNote}</p>
          </div>
        </div>
      ) : (
        <>
          {result === "failed" && <Problem lead={IDENTITY.failed} note={IDENTITY.failedNote} />}
          <Facts check="identity" />
          <ul className="j-needs" aria-label={IDENTITY.need}>
            {IDENTITY.needs.map(({ lead, text }, i) => (
              <li key={lead}>
                {NEED_ICONS[i]}
                <strong>{lead}</strong>
                <span>{text}</span>
              </li>
            ))}
          </ul>
          <p>{IDENTITY.name}</p>
        </>
      )}
      {stage === "away" && (
        <StripeWindow
          says={PREVIEW.stripeDocument}
          done={PREVIEW.stripeDocumentDone}
          onDone={() => {
            controls.checkAnswers("identity");
            setStage("reading");
          }}
          onClose={() => setStage("idle")}
        />
      )}
    </Question>
  );
}
