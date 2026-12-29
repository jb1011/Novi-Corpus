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

/** What the button does while the question is being answered, where that is more than going on. */
export type Act = {
  label: string;
  /** Why it is locked, or null. */
  lock?: string | null;
  /** Something is being waited for: the button says what, and takes no other press. */
  busy?: boolean;
  run: () => void;
};

/**
 * One question: where it sits, the question, what answers it, and the way forward.
 *
 * The button is never dead. While it is locked it says why beside it, and pressing it points at the
 * reason and at the field. The moment the answer is there, the lock opens. Where answering takes a
 * step of its own (asking for a code, paying), the same button does it (`act`): there is one place
 * to press, and it always holds the next thing.
 */
export function Question({
  journey,
  act,
  says,
  children,
}: {
  journey: JourneyActions;
  act?: Act;
  /** The line under the title, where it follows what has happened since. */
  says?: string;
  children: ReactNode;
}) {
  const { state } = journey;
  const [nudges, setNudges] = useState(0);
  const { title, line } = QUESTIONS[state.screen];
  const names = namesIn(state);
  const lock = act ? (act.lock ?? null) : lockOf(state);
  const busy = act?.busy === true;
  const step = stepOf(state.screen);
  const place = placeInStep(state.screen);
  const back = previousScreen(state);

  return (
    <form
      className="j-ask"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (lock === null) (act?.run ?? journey.next)();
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
        {(says !== undefined || line) && (
          <p className="j-lead" data-part>
            {says ?? line?.(names)}
          </p>
        )}
      </div>
      <div className="j-ask-body" data-part>
        {children}
      </div>
      <div className="j-nav">
        {back !== null && (
          <button
            type="button"
            className="j-back"
            disabled={busy}
            onClick={() => journey.go(back)}
          >
            {NAV.back}
          </button>
        )}
        <button
          type="submit"
          className="j-go"
          data-locked={lock !== null}
          aria-disabled={lock !== null || busy}
          aria-busy={busy || undefined}
          aria-describedby={lock === null ? undefined : "j-reason"}
        >
          <span>{act?.label ?? NAV.nextOn[state.screen] ?? NAV.next}</span>
          {busy ? (
            <span className="j-spin" aria-hidden="true" />
          ) : (
            <LockIcon open={lock === null} />
          )}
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
    </form>
  );
}
