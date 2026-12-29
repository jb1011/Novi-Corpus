"use client";

import { filedNameOf } from "@/lib/journey/company";
import { isFiled, type JourneyState } from "@/lib/journey/state";
import { filedChoice, filingOf } from "@/lib/journey/steps";
import { COMPANY, PREVIEW, WAIT } from "@/lib/journey/words";
import { PenIcon, TickIcon } from "../icons";
import { Question, type Act } from "../Question";
import { SampleButton, SampleChoice } from "../sample";
import { Track, type TrackStop } from "../Track";
import { useAnswer } from "../useAnswer";
import { useConnect } from "../useConnect";
import type { JourneyActions } from "../useJourney";

/** Wyoming files the company, and the agent connects in the meantime, where there is one. */
export function WaitScreen({ journey }: { journey: JourneyActions }) {
  const { state } = journey;
  const connect = useConnect(journey);
  const refused = state.filing === "refused";
  const connects = state.way !== "companyFirst" && !refused;
  // Three other names come before everything else: until they are there, nothing is filed.
  const act: Act | undefined = refused
    ? { label: WAIT.giveNames, run: () => journey.go("companyName") }
    : connects
      ? connect.act
      : undefined;
  return (
    <Question journey={journey} act={act} says={saysOf(state)}>
      <Filing journey={journey} />
      {connects && (
        <section className="j-connect" aria-labelledby="j-connect-title">
          <h2 id="j-connect-title">{WAIT.connect(state.agentName)}</h2>
          {connect.body}
        </section>
      )}
      <TaxForm journey={journey} />
    </Question>
  );
}

/** What is left, in the line under the title. */
function saysOf(state: JourneyState): string | undefined {
  if (isFiled(state)) {
    if (state.way === "companyFirst") return WAIT.aloneLine;
    return state.walletWritten ? WAIT.readyLine(state.agentName) : WAIT.filedLine(state.agentName);
  }
  return state.walletWritten && state.filing !== "refused" ? WAIT.waitLine : undefined;
}

/** Wyoming filed another of the three names than the one the founder wanted most. */
export function OtherName({ state }: { state: JourneyState }) {
  const at = filedChoice(state);
  return at === null || at === 0 ? null : <p className="j-note">{WAIT.otherName(at)}</p>;
}

/** The stages of the filing, as the server knows them. */
function Filing({ journey: { state, controls } }: { journey: JourneyActions }) {
  const refused = state.filing === "refused";
  const stops = filingOf(state).map(({ stage, kind }): TrackStop => {
    const { title, note } = WAIT.stages[stage];
    return {
      id: stage,
      kind,
      title,
      note: stage === "filed" && state.filingNumber !== null ? state.filingNumber : note,
      status: kind === "now" ? WAIT.now : kind === "stopped" ? WAIT.stopped : undefined,
    };
  });
  return (
    <div className="j-filing">
      <Track label={WAIT.filing} stops={stops} />
      <OtherName state={state} />
      {refused ? (
        <RefusedNames names={state.refusedNames} />
      ) : (
        <p className="j-hint">{WAIT.email}</p>
      )}
      {!refused && !isFiled(state) && (
        <SampleChoice
          who={PREVIEW.wyoming}
          can={[
            ...PREVIEW.files.map((says, i) => ({ says, run: () => controls.wyomingFiles(i) })),
            { says: PREVIEW.refusesAll, run: controls.wyomingRefuses },
          ]}
        />
      )}
    </div>
  );
}

/** What Wyoming has refused, so that nobody gives it again. */
export function RefusedNames({ names }: { names: readonly string[] }) {
  return (
    <div className="j-refused">
      <p className="j-label">{COMPANY.refused}</p>
      <ul>
        {names.map((name) => (
          <li key={name}>
            <s>{filedNameOf(name)}</s>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The form that asks for the company's tax number, for a founder who gave no Social Security
 *  number. It holds nothing up. */
export function TaxForm({ journey }: { journey: JourneyActions }) {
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
