"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { PURPOSE_MAX, industriesNear, purposeProblem } from "@/lib/journey/company";
import { COMPANY } from "@/lib/journey/words";
import { Directory } from "../Directory";
import { WriteLine, useFocusNext } from "../fields";
import { TickIcon } from "../icons";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";

export function CompanyDoesScreen({ journey }: { journey: JourneyActions }) {
  const { agentName, agentDoes, companyPurpose: purpose, companyIndustry: industry } = journey.state;
  const send = (more: { purpose?: string; industry?: string }) =>
    journey.send({ type: "companyDoes", purpose, industry, ...more });
  const tooLong = purposeProblem(purpose) === "tooLong";
  const taken = purpose.trim() !== "" && purpose.trim() === agentDoes.trim();
  return (
    <Question journey={journey}>
      <WriteLine
        first={purposeProblem(purpose) !== null}
        label={COMPANY.purposeLabel}
        value={purpose}
        onChange={(value) => send({ purpose: value })}
        placeholder={COMPANY.purposeLabel}
        invalid={tooLong}
        describedBy="j-purpose-count"
      />
      <div className="j-under">
        <p className="j-hint">{taken && COMPANY.purposeFrom(agentName)}</p>
        <p id="j-purpose-count" className="j-hint j-count" data-over={tooLong}>
          {COMPANY.purposeCount(purpose.trim().length, PURPOSE_MAX)}
        </p>
      </div>
      <Industry
        journey={journey}
        purpose={purpose}
        chosen={industry}
        onChoose={(label) => send({ industry: label })}
        first={purposeProblem(purpose) === null}
      />
    </Question>
  );
}

/** The industry, from the filing service's own list. Once it is chosen, the list gives way to the
 *  choice. */
function Industry({
  journey,
  purpose,
  chosen,
  onChoose,
  first,
}: {
  journey: JourneyActions;
  purpose: string;
  chosen: string;
  onChoose: (label: string) => void;
  first: boolean;
}) {
  const { server } = journey;
  const id = useId();
  const [industries, setIndustries] = useState<readonly string[] | null>(null);
  const [changing, setChanging] = useState(false);
  const [search, focusSearch] = useFocusNext<HTMLInputElement>();
  const [change, focusChange] = useFocusNext<HTMLButtonElement>();

  useEffect(() => {
    let asking = true;
    void server.readIndustries().then((labels) => {
      if (asking) setIndustries(labels);
    });
    return () => {
      asking = false;
    };
  }, [server]);

  const near = useMemo(() => industriesNear(purpose, industries ?? []), [purpose, industries]);

  function choose(label: string) {
    onChoose(label);
    setChanging(false);
    focusChange();
  }

  if (chosen !== "" && !changing)
    return (
      <section className="j-industry" aria-label={COMPANY.industry}>
        <h2>{COMPANY.industry}</h2>
        <p className="j-chosen j-appear">
          <span className="j-dot">
            <TickIcon size={14} />
          </span>
          <strong>{chosen}</strong>
          <button
            ref={change}
            type="button"
            className="j-quiet"
            onClick={() => {
              setChanging(true);
              focusSearch();
            }}
          >
            {COMPANY.industryChange}
          </button>
        </p>
      </section>
    );

  return (
    <section className="j-industry" aria-label={COMPANY.industry}>
      <h2 id={`${id}-title`}>{COMPANY.industry}</h2>
      {near.length > 0 && (
        <div className="j-chips">
          <span className="j-label">{COMPANY.industryNear}</span>
          {near.map((label) => (
            <button
              key={label}
              type="button"
              className="j-chip j-chip-tall"
              onClick={() => choose(label)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <Directory
        labelledBy={`${id}-title`}
        options={industries}
        chosen={chosen}
        onChoose={choose}
        first={first}
        search={search}
      />
      <p className="j-hint">{COMPANY.industrySample}</p>
    </section>
  );
}
