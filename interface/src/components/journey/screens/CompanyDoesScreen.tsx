"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { industryIndex, industryMatches } from "@/lib/formation/companyIntake";
import { PURPOSE_MAX, industriesNear, purposeProblem } from "@/lib/journey/company";
import { COMPANY } from "@/lib/journey/words";
import { WriteLine, useFocusNext } from "../fields";
import { SearchIcon, TickIcon } from "../icons";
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

/** The industry, from the filing service's own list: a search and the list under it, always in
 *  sight. Once it is chosen, the list gives way to the choice. */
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
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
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

  const index = useMemo(() => industryIndex(industries ?? undefined), [industries]);
  const found = useMemo(() => industryMatches(index, query), [index, query]);
  const near = useMemo(() => industriesNear(purpose, index.options), [purpose, index]);

  function choose(label: string) {
    onChoose(label);
    setChanging(false);
    setQuery("");
    setAt(0);
    focusChange();
  }

  function move(to: number) {
    const next = Math.max(0, Math.min(found.length - 1, to));
    setAt(next);
    list.current?.children[next]?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const moves: Record<string, () => void> = {
      ArrowDown: () => move(at + 1),
      ArrowUp: () => move(at - 1),
      Enter: () => found[at] !== undefined && choose(found[at]),
      Escape: () => {
        setQuery("");
        setAt(0);
      },
    };
    // An empty search leaves Escape to whatever else is open.
    if (!moves[event.key] || (event.key === "Escape" && query === "")) return;
    event.preventDefault();
    moves[event.key]();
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
      <div className="j-directory">
        <div className="j-search">
          <SearchIcon />
          <input
            ref={search}
            data-first={first || undefined}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={found[at] === undefined ? undefined : `${id}-${at}`}
            aria-labelledby={`${id}-title`}
            placeholder={COMPANY.industryPlaceholder}
            value={query}
            maxLength={80}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              setAt(0);
              list.current?.scrollTo({ top: 0 });
            }}
            onKeyDown={onKeyDown}
          />
          <span className="j-hint" role="status">
            {industries === null
              ? COMPANY.industryLoading
              : query.trim() === ""
                ? COMPANY.industryCount(found.length)
                : COMPANY.industryFound(found.length)}
          </span>
        </div>
        <ul ref={list} id={`${id}-list`} role="listbox" aria-labelledby={`${id}-title`}>
          {found.map((label, i) => (
            <li
              key={label}
              id={`${id}-${i}`}
              role="option"
              aria-selected={label === chosen}
              data-at={i === at}
              // The search keeps the focus, so that the keys go on working.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(label)}
            >
              {label}
              {label === chosen && <TickIcon size={15} />}
            </li>
          ))}
        </ul>
        {industries !== null && found.length === 0 && (
          <p className="j-hint j-none">{COMPANY.industryNone}</p>
        )}
      </div>
      <p className="j-hint">{COMPANY.industrySample}</p>
    </section>
  );
}
