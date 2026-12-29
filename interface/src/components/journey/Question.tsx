"use client";

import { useState, type ReactNode } from "react";
import { filedNameOf } from "@/lib/journey/company";
import { lockOf } from "@/lib/journey/locks";
import { placeInStep, previousScreen, stepOf } from "@/lib/journey/steps";
import { ownsCompany, type JourneyState } from "@/lib/journey/state";
import { BACK, NAV, PATH, QUESTIONS, type Names } from "@/lib/journey/words";
import { LockIcon } from "./icons";
import type { JourneyActions } from "./useJourney";

function companyIn(state: JourneyState): string {
  if (state.filedName !== null) return state.filedName;
  if (ownsCompany(state)) return state.ownCompany.name.trim();
  const first = state.companyNames[0].trim() || (state.refusedNames[0] ?? "");
  return first === "" ? "" : filedNameOf(first);
}

/** What a question can say. */
export function namesIn(state: JourneyState): Names {
  return {
    agent: state.agentName,
    company: companyIn(state),
    way: state.way,
    own: ownsCompany(state),
    refused: state.filing === "refused",
  };
}

/** What the founder is making, by its name: the agent, or the company that comes before it. */
export const subjectOf = (state: JourneyState): string =>
  state.way === "companyFirst" ? companyIn(state) : state.agentName;

/** What the button says where it only goes on. */
function goesTo(state: JourneyState): string {
  const { screen, agentName, way, refusedFor } = state;
  if (screen === "receipt" && ownsCompany(state)) return NAV.toConnect(agentName);
  if (screen === "wait" && way === "companyFirst") return NAV.toCompany;
  if (screen === "ownCompany" && refusedFor !== null) return NAV.toReview;
  return NAV.nextOn[screen] ?? NAV.next;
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
  const step = stepOf(state);
  const place = placeInStep(state);
  const lead = says ?? line?.(names) ?? "";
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
      <Landed journey={journey} />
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
        {lead !== "" && (
          <p className="j-lead" data-part>
            {lead}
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
          <span>{act?.label ?? goesTo(state)}</span>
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

/** Over the question a founder comes back to: that it is theirs, as they left it. What only this
 *  browser has can be cleared, for someone else who uses it. */
function Landed({ journey }: { journey: JourneyActions }) {
  const [sure, setSure] = useState(false);
  const { landed, state } = journey;
  if (landed === null) return null;
  return (
    <div className="j-landed" role="status">
      <p>{BACK[landed]}</p>
      {landed === "found" && state.account === null && (
        <button
          type="button"
          className="j-quiet"
          onClick={() => (sure ? journey.startOver() : setSure(true))}
        >
          {sure ? NAV.startOverSure : NAV.startOver}
        </button>
      )}
    </div>
  );
}
