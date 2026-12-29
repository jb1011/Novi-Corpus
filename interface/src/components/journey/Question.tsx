"use client";

import { useState, type ReactNode } from "react";
import { filedNameOf } from "@/lib/journey/company";
import { lockOf } from "@/lib/journey/locks";
import { placeInStep, previousScreen, stepOf } from "@/lib/journey/steps";
import type { JourneyState } from "@/lib/journey/state";
import { NAV, PATH, QUESTIONS } from "@/lib/journey/words";
import { LockIcon } from "./icons";
import type { JourneyActions } from "./useJourney";

/** The names a question can say. */
export function namesIn(state: JourneyState): { agent: string; company: string } {
  return {
    agent: state.agentName,
    company: state.filedName ?? filedNameOf(state.companyNames[0]),
  };
}

/**
 * One question: where it sits, the question, what answers it, and the way forward.
 *
 * The button is never dead. While it is locked it says why beside it, and pressing it points at the
 * reason and at the field. The moment the answer is there, the lock opens.
 */
export function Question({
  journey,
  children,
}: {
  journey: JourneyActions;
  children: ReactNode;
}) {
  const { state } = journey;
  const [nudges, setNudges] = useState(0);
  const { title, line } = QUESTIONS[state.screen];
  const names = namesIn(state);
  const lock = lockOf(state);
  const step = stepOf(state.screen);
  const place = placeInStep(state.screen);
  const back = previousScreen(state);

  return (
    <form
      className="j-ask"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (lock === null) journey.next();
        else {
          setNudges(nudges + 1);
          event.currentTarget.querySelector<HTMLElement>("[data-first]")?.focus();
        }
      }}
    >
      <div className="j-ask-head">
        {step !== null && (
          <p className="j-where" data-part>
            {PATH.steps[step]}
            {place && (
              <>
                <span className="j-where-ticks" aria-hidden="true">
                  {Array.from({ length: place.of }, (_, i) => (
                    <span key={i} data-on={i < place.at} />
                  ))}
                </span>
                <span className="j-where-count">{PATH.place(place.at, place.of)}</span>
              </>
            )}
          </p>
        )}
        <h1 id="j-question-title" data-part tabIndex={-1}>
          {title(names)}
        </h1>
        {line && (
          <p className="j-lead" data-part>
            {line(names)}
          </p>
        )}
      </div>
      <div className="j-ask-body" data-part>
        {children}
      </div>
      {state.screen !== "live" && (
        <div className="j-nav">
          {back !== null && (
            <button type="button" className="j-back" onClick={() => journey.go(back)}>
              {NAV.back}
            </button>
          )}
          <button
            type="submit"
            className="j-go"
            data-locked={lock !== null}
            aria-disabled={lock !== null}
            aria-describedby={lock === null ? undefined : "j-reason"}
          >
            <span>{NAV.nextOn[state.screen] ?? NAV.next}</span>
            <LockIcon open={lock === null} />
          </button>
          {/* Always in the page, so that a screen reader hears the reason change. */}
          <p id="j-reason" className="j-reason" role="status">
            {lock !== null && (
              <span key={nudges} data-nudged={nudges > 0}>
                {lock}
              </span>
            )}
          </p>
        </div>
      )}
    </form>
  );
}
