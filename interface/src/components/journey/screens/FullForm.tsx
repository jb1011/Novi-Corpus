"use client";

import { useState } from "react";
import {
  HEAVY_MODES_OFFERED,
  fullSaysMore,
  grantProblems,
  takesAmount,
  takesThirtyDays,
  toggleLine,
  type Permissions,
  type PermissionsLine,
  type PermissionsProblem,
} from "@/lib/journey/permissions";
import { LOCKS, MAY } from "@/lib/journey/words";
import {
  ACT_LINES,
  COUNTERPARTY_VALUES,
  HEAVY_ACTS,
  type ActKey,
  type ActLineState,
  type GrantFormState,
  type HeavyAct,
  type HeavyLineState,
} from "@/lib/legalBody/grantForm";
import { ActSwitch, Amount, Reveal, Segments, useFocusNext } from "../fields";
import { ABOVE_OPTIONS, FinePrint, isWrong } from "./MayScreen";

/** Problems worth saying beside the line while it is being filled. What is only missing is not one:
 *  the reason beside the button asks for it. */
const SAID_ON_THE_LINE: readonly PermissionsProblem[] = ["per30DaysBelowPerAct", "tooMuch", "endsPast"];

/** Every line of the grant on its own. */
export function FullForm({
  permissions,
  full,
  onChange,
  onShort,
  agent,
}: {
  permissions: Permissions;
  full: GrantFormState;
  onChange: (permissions: Permissions) => void;
  onShort: () => void;
  agent: string;
}) {
  const [leaving, setLeaving] = useState(false);
  const [back, focusBack] = useFocusNext<HTMLButtonElement>();
  const change = (grant: GrantFormState) => onChange({ ...permissions, full: grant });
  const problems = grantProblems(full);
  const problemOn = (line: PermissionsLine) => problems.find((p) => p.line === line)?.problem ?? null;
  const firstLine = problems[0]?.line ?? null;
  const nothing = problems[0]?.problem === "noAct";
  const says = (line: PermissionsLine) => {
    const problem = problemOn(line);
    return (
      problem !== null &&
      SAID_ON_THE_LINE.includes(problem) && (
        <p className="j-problem">{LOCKS.may[problem]}</p>
      )
    );
  };

  const setLine = (act: ActKey, more: Partial<ActLineState>) =>
    change({ ...full, acts: { ...full.acts, [act]: { ...full.acts[act], ...more } } });
  const setHeavy = (act: HeavyAct, more: Partial<HeavyLineState>) =>
    change({ ...full, heavyActs: { ...full.heavyActs, [act]: { ...full.heavyActs[act], ...more } } });

  return (
    <div className="j-may j-full j-appear">
      <div className="j-full-head">
        <p>{MAY.fullLead}</p>
        <button
          ref={back}
          type="button"
          className="j-quiet"
          onClick={() => (fullSaysMore(permissions) ? setLeaving(true) : onShort())}
        >
          {MAY.backToShort}
        </button>
      </div>
      <Reveal open={leaving}>
        <div className="j-note" role="status">
          <p>{MAY.forgets}</p>
          <div className="j-chips">
            <button type="button" className="j-ghost" onClick={onShort}>
              {MAY.forget}
            </button>
            <button
              type="button"
              className="j-quiet"
              onClick={() => {
                setLeaving(false);
                focusBack();
              }}
            >
              {MAY.stay}
            </button>
          </div>
        </div>
      </Reveal>

      <section className="j-lines" aria-label={MAY.fullLead}>
        {ACT_LINES.map(({ key }, i) => {
          const line = full.acts[key];
          const problem = firstLine === key ? problemOn(key) : null;
          return (
            <div key={key} className="j-act-line" data-on={line.allowed}>
              <ActSwitch
                on={line.allowed}
                title={MAY.names[key]}
                note={
                  key === "receivePayment" && full.acts.issueInvoice.allowed
                    ? MAY.neededForInvoices
                    : MAY.notes[key]
                }
                onToggle={() => change(toggleLine(full, key))}
                first={(nothing && i === 0) || problem === "invoicesNeedPayments"}
              />
              {takesAmount(key) && (
                <Reveal open={line.allowed}>
                  <div className="j-line-limits">
                    <p className="j-sentence">
                      {MAY.upTo}{" "}
                      <Amount
                        label={`${MAY.names[key]}: ${MAY.perActLabel}`}
                        value={line.perAct}
                        onChange={(perAct) => setLine(key, { perAct })}
                        placeholder={MAY.amount}
                        first={problem === "perAct" || problem === "tooMuch"}
                        invalid={isWrong(line.perAct)}
                      />{" "}
                      {MAY.linePerAct}
                      {takesThirtyDays(key) && (
                        <>
                          {", "}
                          {MAY.andUpTo}{" "}
                          <Amount
                            label={`${MAY.names[key]}: ${MAY.per30DaysLabel}`}
                            value={line.per30Days}
                            onChange={(per30Days) => setLine(key, { per30Days })}
                            placeholder={MAY.amount}
                            first={problem === "per30Days" || problem === "per30DaysBelowPerAct"}
                            invalid={
                              isWrong(line.per30Days) || problemOn(key) === "per30DaysBelowPerAct"
                            }
                          />{" "}
                          {MAY.linePer30Days}
                        </>
                      )}
                    </p>
                    {says(key)}
                    <div className="j-above">
                      <span>{MAY.aboveLead}</span>
                      <Segments
                        legend={`${MAY.names[key]}: ${MAY.aboveLead}`}
                        options={ABOVE_OPTIONS}
                        value={line.above}
                        onChange={(above) => setLine(key, { above })}
                        first={problem === "above"}
                      />
                    </div>
                  </div>
                </Reveal>
              )}
            </div>
          );
        })}
      </section>

      <section className="j-lines" aria-label={MAY.heavy}>
        <h2>{MAY.heavy}</h2>
        <p className="j-hint">{MAY.heavyLine}</p>
        {HEAVY_ACTS.map((act) => {
          const line = full.heavyActs[act];
          return (
            <div key={act} className="j-heavy">
              <span>
                <span className="j-act-name">{MAY.names[act]}</span>
                <span className="j-act-note">{MAY.notes[act]}</span>
              </span>
              <Segments
                legend={MAY.names[act]}
                options={HEAVY_MODES_OFFERED[act].map((mode) => ({
                  value: mode,
                  label: MAY.modes[mode],
                }))}
                value={line.mode}
                onChange={(mode) => setHeavy(act, { mode })}
              />
              {HEAVY_MODES_OFFERED[act].includes("alone") && (
                <Reveal open={line.mode === "alone"}>
                  <p className="j-sentence">
                    {MAY.upTo}{" "}
                    <Amount
                      label={`${MAY.names[act]}: ${MAY.perActLabel}`}
                      value={line.perAct}
                      onChange={(perAct) => setHeavy(act, { perAct })}
                      placeholder={MAY.amount}
                      first={firstLine === act}
                      invalid={isWrong(line.perAct)}
                    />{" "}
                    {MAY.linePerAct}
                  </p>
                  {says(act)}
                </Reveal>
              )}
            </div>
          );
        })}
      </section>

      <section className="j-lines" aria-label={MAY.terms}>
        <h2>{MAY.terms}</h2>
        <div className="j-heavy">
          <span className="j-act-name">{MAY.names.counterparties}</span>
          <Segments
            legend={MAY.names.counterparties}
            options={COUNTERPARTY_VALUES.map((value) => ({
              value,
              label: MAY.counterparties[value],
            }))}
            value={full.counterparties}
            onChange={(counterparties) => change({ ...full, counterparties })}
            first={firstLine === "counterparties"}
          />
          <Reveal open={full.counterparties === "active_legal_body"}>
            <p className="j-hint">{MAY.counterpartiesNote}</p>
          </Reveal>
        </div>
        <div className="j-heavy">
          <span className="j-act-name">{MAY.names.ends}</span>
          <Segments
            legend={MAY.names.ends}
            options={[
              { value: "none", label: MAY.ends.none },
              { value: "date", label: MAY.ends.date },
            ]}
            value={full.ends}
            onChange={(ends) => change({ ...full, ends })}
            first={firstLine === "ends" && full.ends === ""}
          />
          <Reveal open={full.ends === "date"}>
            <LastDay
              typed={full.endsOn}
              onChange={(endsOn) => change({ ...full, endsOn })}
              first={firstLine === "ends" && full.ends === "date"}
            />
            {says("ends")}
            <p className="j-hint">{MAY.endsNote}</p>
          </Reveal>
        </div>
      </section>

      <FinePrint agent={agent} />
    </div>
  );
}

/** A day in three small fields: the browser's own calendar would open dark on a light page. */
function LastDay({
  typed,
  onChange,
  first,
}: {
  typed: string;
  onChange: (typed: string) => void;
  first: boolean;
}) {
  const [year = "", month = "", day = ""] = typed.split("-");
  const parts = { day, month, year };
  const field = (part: keyof typeof parts, label: string, length: number) => (
    <label className="j-day" data-part-of={part}>
      <span className="j-label">{label}</span>
      <input
        data-first={(first && part === "day") || undefined}
        type="text"
        inputMode="numeric"
        maxLength={length}
        autoComplete="off"
        value={parts[part]}
        onChange={(event) => {
          const next = { ...parts, [part]: event.target.value.replace(/\D/g, "") };
          onChange(`${next.year}-${next.month}-${next.day}`);
        }}
      />
    </label>
  );
  return (
    <div className="j-days">
      {field("day", MAY.day, 2)}
      {field("month", MAY.month, 2)}
      {field("year", MAY.year, 4)}
    </div>
  );
}
