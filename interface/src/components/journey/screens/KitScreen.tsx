"use client";

import { useId, useState } from "react";
import {
  KIT_FILE,
  kitMail,
  kitPdf,
  placesAsked,
  wordsMatch,
  type Kit,
} from "@/lib/journey/kit";
import { KIT, LOCKS } from "@/lib/journey/words";
import { Problem } from "../checks";
import { SmallMark } from "../Engraving";
import { useFocusNext } from "../fields";
import {
  Courthouse,
  DownloadIcon,
  MailIcon,
  PrintIcon,
  ShieldIcon,
} from "../icons";
import { Question, type Act } from "../Question";
import type { JourneyActions } from "../useJourney";

/** One page that gets the account back. It is a document, not a warning. */
export function KitScreen({ journey }: { journey: JourneyActions }) {
  const [again, setAgain] = useState(false);
  if (!journey.state.kitKept || again)
    return <KitMaking journey={journey} onKept={() => setAgain(false)} />;
  return (
    <Question journey={journey}>
      <div className="j-kit-kept" role="status">
        <span className="j-kit-shield">
          <ShieldIcon size={72} />
        </span>
        <div className="j-passed-says">
          <p className="j-made-lead">{KIT.done}</p>
          <p>{KIT.doneNote}</p>
          <button type="button" className="j-quiet" onClick={() => setAgain(true)}>
            {KIT.another}
          </button>
          <p className="j-hint">{KIT.anotherNote}</p>
        </div>
      </div>
      <Coverage />
    </Question>
  );
}

/** Hands the page to the browser as a file. It is written in this browser and goes nowhere else. */
function download(kit: Kit) {
  const address = URL.createObjectURL(new Blob([kitPdf(kit)], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = address;
  link.download = KIT_FILE;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 10_000);
}

/**
 * The page with its words, then two of them asked back. While they are asked the page is turned
 * over, so that they are read from what the founder kept.
 *
 * The words are in the memory of this part, and gone with it.
 */
function KitMaking({ journey, onKept }: { journey: JourneyActions; onKept: () => void }) {
  const { server, state } = journey;
  const [kit] = useState(() => journey.kits.make());
  const [places, setPlaces] = useState<readonly number[] | null>(null);
  const [given, setGiven] = useState<readonly string[]>(["", ""]);
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [word, focusWord] = useFocusNext<HTMLInputElement>();

  function ask() {
    setPlaces(placesAsked());
    setGiven(["", ""]);
    setWrong(false);
    focusWord();
  }

  function check(asked: readonly number[]) {
    if (!wordsMatch(kit, asked, given)) {
      setWrong(true);
      focusWord();
      return;
    }
    setBusy(true);
    void journey.after(server.keepKitAddresses(kit.addresses), () => {
      journey.send({ type: "kitKept" });
      onKept();
    });
  }

  const act: Act =
    places === null
      ? { label: KIT.kept, run: ask }
      : {
          label: busy ? KIT.checking : KIT.check,
          busy,
          lock: given.some((typed) => typed.trim() === "") ? LOCKS.kitWords : null,
          run: () => check(places),
        };

  return (
    <Question journey={journey} act={act}>
      {places === null ? (
        <>
          <div className="j-kit-ways" role="group" aria-label={KIT.ways}>
            <button type="button" className="j-ghost" data-first onClick={() => download(kit)}>
              <DownloadIcon />
              {KIT.download}
            </button>
            <button type="button" className="j-ghost" onClick={() => window.print()}>
              <PrintIcon />
              {KIT.print}
            </button>
            <a className="j-ghost" href={kitMail(kit)}>
              <MailIcon />
              {KIT.mail}
            </a>
          </div>
          <KitPage kit={kit} />
          <p className="j-hint">{KIT.mailNote}</p>
          {state.account?.keptOn === "thisDevice" && <p className="j-note">{KIT.oneDevice}</p>}
          <Coverage />
        </>
      ) : (
        <div className="j-kit-ask j-appear">
          <h2>{KIT.askLead}</h2>
          <p className="j-hint">{KIT.askNote}</p>
          <div className="j-kit-words">
            {places.map((place, i) => (
              <label key={place} className="j-field">
                <span>{KIT.word(place)}</span>
                <input
                  ref={i === 0 ? word : undefined}
                  data-first={i === 0 || undefined}
                  type="text"
                  value={given[i]}
                  maxLength={40}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  readOnly={busy}
                  aria-invalid={wrong || undefined}
                  onChange={(event) => {
                    setGiven(given.map((typed, at) => (at === i ? event.target.value : typed)));
                    setWrong(false);
                  }}
                />
              </label>
            ))}
          </div>
          {wrong && <Problem lead={KIT.wrong} note={KIT.wrongNote} />}
          <button
            type="button"
            className="j-quiet"
            disabled={busy}
            onClick={() => setPlaces(null)}
          >
            {KIT.show}
          </button>
        </div>
      )}
    </Question>
  );
}

function KitPage({ kit }: { kit: Kit }) {
  return (
    <article className="j-kit-page">
      <header>
        <Courthouse width="22" height="21" />
        <h2>{KIT.page.title}</h2>
        <SmallMark name={KIT.page.title} filled={false} />
      </header>
      <p className="j-hint">{KIT.page.sample}</p>
      <ol aria-label={KIT.words}>
        {kit.words.map((word, i) => (
          <li key={i}>
            <span>{i + 1}</span>
            {word}
          </li>
        ))}
      </ol>
      {/* On paper the page has to explain itself. On the screen the same is said beside it. */}
      <div className="j-kit-paper">
        {KIT.page.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </article>
  );
}

function Coverage() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="j-kit-says">
      <p>
        <strong>{KIT.both}</strong>
      </p>
      <p>{KIT.warn}</p>
      <p>{KIT.stolen}</p>
      <button
        type="button"
        className="j-quiet"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {open ? KIT.moreClose : KIT.moreOpen}
      </button>
      {open && (
        <dl id={id} className="j-public-lines j-appear">
          {KIT.more.map(({ lead, text }) => (
            <div key={lead}>
              <dt>{lead}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
