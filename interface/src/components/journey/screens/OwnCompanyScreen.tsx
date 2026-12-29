"use client";

import { useRef, useState, type DragEvent } from "react";
import { PROOF_TYPES, isProof, ownCompanyProblem } from "@/lib/journey/company";
import { LOCKS, OUR_CHECK, OWN, PREVIEW } from "@/lib/journey/words";
import { Problem } from "../checks";
import { WriteLine } from "../fields";
import { RecordIcon, TickIcon } from "../icons";
import { Question } from "../Question";
import { SampleButton } from "../sample";
import type { JourneyActions } from "../useJourney";

/** The company the founder already has: its name, its number, and what shows that it is theirs. */
export function OwnCompanyScreen({ journey }: { journey: JourneyActions }) {
  const { ownCompany, refusedFor } = journey.state;
  const problem = ownCompanyProblem(ownCompany);
  const wrongName = problem === "nameCharacter" || problem === "nameLength";
  const wrongNumber = problem === "numberCharacter";
  const send = (more: Partial<typeof ownCompany>) =>
    journey.send({ type: "ownCompany", ...ownCompany, ...more });
  return (
    <Question journey={journey}>
      {refusedFor !== null && (
        <section className="j-note" aria-label={OWN.correct}>
          <p>
            <strong>{OUR_CHECK.why[refusedFor].lead}</strong>
          </p>
          <p>{OUR_CHECK.why[refusedFor].note}</p>
        </section>
      )}
      <div className="j-own">
        <span className="j-label">{OWN.name}</span>
        <WriteLine
          label={OWN.name}
          value={ownCompany.name}
          onChange={(name) => send({ name })}
          placeholder={OWN.namePlaceholder}
          max={200}
          first={problem === "name" || wrongName}
          invalid={wrongName}
          describedBy="j-own-name"
        />
        <p id="j-own-name" className={wrongName ? "j-problem" : "j-hint"}>
          {wrongName ? LOCKS.ownCompany[problem] : OWN.nameNote}
        </p>
      </div>
      <label className="j-field j-long-field">
        <span>{OWN.number}</span>
        <input
          type="text"
          value={ownCompany.number}
          placeholder={OWN.numberPlaceholder}
          maxLength={32}
          data-first={problem === "number" || wrongNumber || problem === "numberLength" || undefined}
          aria-invalid={wrongNumber || undefined}
          aria-describedby="j-own-number"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          onChange={(event) => send({ number: event.target.value })}
        />
        <span id="j-own-number" className={wrongNumber ? "j-problem" : "j-hint"}>
          {wrongNumber ? LOCKS.ownCompany.numberCharacter : OWN.numberNote}
        </span>
      </label>
      <Proof journey={journey} first={problem === null} />
    </Question>
  );
}

/** The document that shows the company is theirs. It goes to the server once; the page keeps its
 *  name on the screen, and only while this screen is open. */
function Proof({ journey, first }: { journey: JourneyActions; first: boolean }) {
  const { server, state } = journey;
  const words = OWN.proof;
  const picker = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [over, setOver] = useState(false);
  const [name, setName] = useState<string | null>(null);

  function give(document: Blob, called: string) {
    setWrong(!isProof(document));
    if (!isProof(document) || sending) return;
    setSending(true);
    void journey.after(server.keepProof(document), () => {
      setSending(false);
      setName(called);
      journey.send({ type: "proof", given: true });
    });
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files.item(0);
    if (file) give(file, file.name);
  }

  const given = state.proofGiven && !sending;
  return (
    <section className="j-proof" aria-label={words.title}>
      <h2>{words.title}</h2>
      <p>{words.note}</p>
      <div
        className="j-drop"
        data-over={over}
        data-given={given}
        aria-busy={sending || undefined}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <span className="j-charter-icon">
          {given ? <TickIcon size={22} /> : <RecordIcon size={26} />}
        </span>
        <div>
          <p role="status">
            {sending ? words.sending : given ? <strong>{words.given}</strong> : words.drop}
          </p>
          {given && name !== null && <p className="j-file">{name}</p>}
          {given && <p className="j-hint">{words.givenNote}</p>}
        </div>
        {sending ? (
          <span className="j-spin" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className={given ? "j-quiet" : "j-ink"}
            data-first={(first && !given) || undefined}
            onClick={() => picker.current?.click()}
          >
            {given ? words.another : words.choose}
          </button>
        )}
        <input
          ref={picker}
          type="file"
          hidden
          accept={PROOF_TYPES.join(",")}
          aria-label={words.choose}
          onChange={(event) => {
            const file = event.target.files?.item(0);
            event.target.value = "";
            if (file) give(file, file.name);
          }}
        />
      </div>
      {wrong && <Problem lead={words.wrongType} note={words.wrongTypeNote} />}
      {!state.proofGiven && !sending && (
        <SampleButton
          onClick={() => give(new Blob(["Sample"], { type: "application/pdf" }), "sample.pdf")}
        >
          {PREVIEW.sampleProof}
        </SampleButton>
      )}
    </section>
  );
}
