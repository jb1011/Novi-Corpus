"use client";

import { useState } from "react";
import { placeInWords, type ResidencePlace } from "@/lib/legalBody/residence";
import { ownsCompany } from "@/lib/journey/state";
import { LOCKS, NAV, PREVIEW, RESIDENCE } from "@/lib/journey/words";
import { Facts, Passed, PlacePicker, Problem } from "../checks";
import { Question } from "../Question";
import { useFounder } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

/** One choice, answered at once. The place itself is never kept in the browser. */
export function ResidenceScreen({ journey }: { journey: JourneyActions }) {
  const { server } = journey;
  const result = journey.state.checks.residence;
  const own = ownsCompany(journey.state);
  const [chosen, setChosen] = useState<ResidencePlace | null>(null);
  const [asking, setAsking] = useState(false);
  const [changing, setChanging] = useState(false);
  const [inUnitedStates, setInUnitedStates] = useState(false);
  const known = useFounder(server)?.place ?? null;
  const place = chosen ?? known;
  const said = place === null ? null : placeInWords(place.country, place.region);

  function choose(next: ResidencePlace) {
    setChosen(next);
    setAsking(true);
    void journey.after(server.declareResidence(next), (answer) => {
      setAsking(false);
      setChanging(false);
      setInUnitedStates(false);
      journey.send({
        type: "check",
        check: "residence",
        result: answer === "served" ? "passed" : "failed",
      });
    });
  }

  if (asking)
    return (
      <Question journey={journey} act={{ label: RESIDENCE.busy, busy: true, run: () => {} }}>
        <p className="j-chosen">
          <strong>{said}</strong>
        </p>
      </Question>
    );

  const change = (
    <button type="button" className="j-quiet" onClick={() => setChanging(true)}>
      {RESIDENCE.change}
    </button>
  );
  if (result === "passed" && !changing)
    return (
      <Question journey={journey}>
        <Passed check="residence" lead={(own ? RESIDENCE.servedOwn : RESIDENCE.served)(said)}>
          {change}
        </Passed>
      </Question>
    );
  if (result === "failed" && !changing)
    return (
      <Question journey={journey}>
        <Problem lead={(own ? RESIDENCE.notServedOwn : RESIDENCE.notServed)(said)} note={RESIDENCE.notServedNote} />
        {change}
      </Question>
    );

  return (
    <Question
      journey={journey}
      act={{
        label: NAV.next,
        lock: inUnitedStates ? LOCKS.state : LOCKS.check.residence,
        run: () => {},
      }}
    >
      <Facts check="residence" />
      <PlacePicker
        label={RESIDENCE.list}
        labelled={false}
        first
        inUnitedStates={inUnitedStates}
        onUnitedStates={setInUnitedStates}
        onChoose={choose}
      />
      <p className="j-hint">{PREVIEW.places}</p>
    </Question>
  );
}
