"use client";

import { useId, type ReactNode } from "react";
import { RESIDENCE_COUNTRIES, US_STATES, type ResidencePlace } from "@/lib/legalBody/residence";
import type { CheckKey } from "@/lib/journey/state";
import { FACTS, FACTS_LABELS, RESIDENCE, SEEN_BY_US } from "@/lib/journey/words";
import { Directory } from "./Directory";
import { useFocusNext } from "./fields";
import { CheckIcon, ClockIcon, EyeIcon } from "./icons";

/** What a check says before it starts: how long it takes, and who sees it. */
export function Facts({ check, byUsOnly = false }: { check: CheckKey; byUsOnly?: boolean }) {
  const { time, seen } = FACTS[check];
  return (
    <dl className="j-facts">
      <div>
        <dt>
          <ClockIcon />
          <span className="j-sr">{FACTS_LABELS.time}</span>
        </dt>
        <dd>{time}</dd>
      </div>
      <div>
        <dt>
          <EyeIcon />
          <span className="j-sr">{FACTS_LABELS.seen}</span>
        </dt>
        <dd>{byUsOnly ? SEEN_BY_US : seen}</dd>
      </div>
    </dl>
  );
}

/** The stamp that lands on the card, large. */
export function BigStamp({ check, size = 46 }: { check: CheckKey; size?: number }) {
  return (
    <span className="j-big-stamp" aria-hidden="true">
      <CheckIcon check={check} size={size} />
    </span>
  );
}

export function Passed({
  check,
  lead,
  children,
}: {
  check: CheckKey;
  lead: string;
  children?: ReactNode;
}) {
  return (
    <div className="j-passed" role="status">
      <BigStamp check={check} />
      <div className="j-passed-says">
        <p className="j-made-lead">{lead}</p>
        {children}
      </div>
    </div>
  );
}

/** What went wrong and what to do next, in plain words. It never moves. */
export function Problem({ lead, note }: { lead: string; note: string }) {
  return (
    <div className="j-problem" role="alert">
      <p>
        <strong>{lead}</strong>
      </p>
      <p>{note}</p>
    </div>
  );
}

const COUNTRIES = RESIDENCE_COUNTRIES.map(({ name }) => name);
const STATES = US_STATES.map(({ name }) => name);
const codeOf = (list: readonly { code: string; name: string }[], name: string): string =>
  list.find((place) => place.name === name)!.code;

/**
 * A country, and for the United States the state. Every country is on the list, in the order of
 * their names and with none before the others: the list does not say which ones we serve.
 */
export function PlacePicker({
  label,
  labelled = true,
  first,
  inUnitedStates,
  onUnitedStates,
  onChoose,
}: {
  label: string;
  /** False where the question itself says it: the label is then only heard. */
  labelled?: boolean;
  first: boolean;
  /** The United States were chosen, and the state is still open. */
  inUnitedStates: boolean;
  onUnitedStates: (chosen: boolean) => void;
  onChoose: (place: ResidencePlace) => void;
}) {
  const id = useId();
  const [search, focusSearch] = useFocusNext<HTMLInputElement>();
  return (
    <div className="j-place">
      <div className={labelled || inUnitedStates ? "j-place-head" : "j-sr"}>
        <p id={`${id}-label`} className="j-place-label">
          {inUnitedStates ? RESIDENCE.state : label}
        </p>
        {inUnitedStates && (
          <button
            type="button"
            className="j-quiet"
            onClick={() => {
              onUnitedStates(false);
              focusSearch();
            }}
          >
            {RESIDENCE.change}
          </button>
        )}
      </div>
      <Directory
        key={inUnitedStates ? "states" : "countries"}
        labelledBy={`${id}-label`}
        options={inUnitedStates ? STATES : COUNTRIES}
        chosen=""
        first={first}
        search={search}
        onChoose={(name) => {
          if (inUnitedStates) {
            onChoose({ country: "USA", region: codeOf(US_STATES, name) });
            return;
          }
          const country = codeOf(RESIDENCE_COUNTRIES, name);
          if (country !== "USA") onChoose({ country, region: null });
          else {
            onUnitedStates(true);
            focusSearch();
          }
        }}
      />
    </div>
  );
}
