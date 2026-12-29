"use client";

import { useState } from "react";
import { CHAPTERS } from "@/lib/journey/steps";
import { ARRIVE, BACK, NAV, PATH, QUESTIONS } from "@/lib/journey/words";
import { ChapterMark, Cord } from "../Engraving";
import { NotYet } from "../NotYet";
import { namesIn } from "../Question";
import type { JourneyActions } from "../useJourney";

/** The first screen: what this is, what it takes, what it costs. No sign-in. */
export function ArriveScreen({ journey }: { journey: JourneyActions }) {
  const [covers, setCovers] = useState(false);
  const { title, line } = QUESTIONS.arrive;
  const names = namesIn(journey.state);
  return (
    <div className="j-arrive">
      <h1 data-part tabIndex={-1}>
        {title(names)}
      </h1>
      <p className="j-lead" data-part>
        {line?.(names)}
      </p>
      <div className="j-arrive-start" data-part>
        <button type="button" className="j-go" onClick={journey.next}>
          <span>{NAV.start}</span>
        </button>
        <div>
          <p className="j-hint">{ARRIVE.price}</p>
          <button
            type="button"
            className="j-quiet"
            aria-expanded={covers}
            onClick={() => setCovers(!covers)}
          >
            {covers ? ARRIVE.yearlyClose : ARRIVE.yearlyOpen}
          </button>
          {covers && <p className="j-hint j-appear">{ARRIVE.yearly}</p>}
        </div>
      </div>
      <ol className="j-arrive-chapters" data-part>
        {CHAPTERS.map((chapter, i) => (
          <li key={chapter} data-chapter={chapter}>
            <span className="j-arrive-mark">
              <ChapterMark chapter={chapter} number={i + 1} />
              {i < CHAPTERS.length - 1 && <Cord />}
            </span>
            <span className="j-arrive-says">
              <strong>{PATH.chapters[chapter]}</strong>
              <span className="j-hint">{PATH.chapterLines[chapter]}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="j-arrive-doors" data-part>
        <button type="button" className="j-quiet" onClick={() => journey.go("comeBack")}>
          {BACK.door}
        </button>
        <NotYet door="lostSignIn" />
      </div>
    </div>
  );
}
