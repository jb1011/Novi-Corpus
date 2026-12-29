"use client";

import { isFiled, type JourneyState } from "@/lib/journey/state";
import { filingOf } from "@/lib/journey/steps";
import { PREVIEW, WAIT } from "@/lib/journey/words";
import { Cord } from "../Engraving";
import { PenIcon, TickIcon } from "../icons";
import { Question } from "../Question";
import { SampleButton } from "../sample";
import { useAnswer } from "../useAnswer";
import { useConnect } from "../useConnect";
import type { JourneyActions } from "../useJourney";

/** Wyoming files the company, and the agent connects in the meantime. */
export function WaitScreen({ journey }: { journey: JourneyActions }) {
  const { state } = journey;
  const { act, body } = useConnect(journey);
  return (
    <Question journey={journey} act={act} says={saysOf(state)}>
      <Filing journey={journey} />
      <section className="j-connect" aria-labelledby="j-connect-title">
        <h2 id="j-connect-title">{WAIT.connect(state.agentName)}</h2>
        {body}
      </section>
      <TaxForm journey={journey} />
    </Question>
  );
}

/** What is left, in the line under the title. */
function saysOf(state: JourneyState): string | undefined {
  if (isFiled(state))
    return state.walletWritten ? WAIT.readyLine(state.agentName) : WAIT.filedLine(state.agentName);
  return state.walletWritten ? WAIT.waitLine : undefined;
}

/** The stages of the filing, as the server knows them. */
function Filing({ journey: { state, controls } }: { journey: JourneyActions }) {
  return (
    <div className="j-filing">
      <ol className="j-track" aria-label={WAIT.filing}>
        {filingOf(state).map(({ stage, kind }) => (
          <li key={stage} data-kind={kind} aria-current={kind === "now" ? "step" : undefined}>
            <span className="j-track-line" aria-hidden="true">
              <span className="j-track-node">{kind === "done" && <TickIcon size={13} />}</span>
              {kind === "now" && <Cord />}
            </span>
            <span className="j-track-says">
              <strong>{WAIT.stages[stage].title}</strong>
              {stage === "filed" && state.filingNumber !== null ? (
                <span>{state.filingNumber}</span>
              ) : (
                <span>{WAIT.stages[stage].note}</span>
              )}
              {kind === "now" && <span className="j-status">{WAIT.now}</span>}
            </span>
          </li>
        ))}
      </ol>
      <p className="j-hint">{WAIT.email}</p>
      {!isFiled(state) && (
        <SampleButton onClick={controls.wyomingFiles}>{PREVIEW.sampleFiled}</SampleButton>
      )}
    </div>
  );
}

/** The form that asks for the company's tax number, for a founder who gave no Social Security
 *  number. It holds nothing up. */
function TaxForm({ journey }: { journey: JourneyActions }) {
  const { server, controls, state } = journey;
  const toSign = state.taxNumber === "form" || state.taxNumber === "declined";
  useAnswer(
    toSign,
    async () => ((await server.readTaxForm()) === "signed" ? true : null),
    () => journey.send({ type: "taxNumber", value: "signed" }),
  );
  if (!toSign && state.taxNumber !== "signed") return null;
  return (
    <section className="j-form" data-signed={!toSign}>
      <span className="j-form-icon">{toSign ? <PenIcon size={20} /> : <TickIcon size={18} />}</span>
      <div>
        <h2>{WAIT.form.title}</h2>
        <p className="j-hint">{WAIT.form.note}</p>
        {toSign && (
          <SampleButton onClick={controls.formIsSigned}>{PREVIEW.sampleForm}</SampleButton>
        )}
      </div>
      <span className="j-status" role="status">
        {toSign ? WAIT.form.todo : WAIT.form.signed}
      </span>
    </section>
  );
}
