import { useState } from "react";
import {
  HEAVY_MODES_OFFERED,
  amountIsWrong,
  leaveRest,
  permissionsProblem,
  restIsLeft,
  type Permissions,
} from "@/lib/journey/permissions";
import { MAY } from "@/lib/journey/words";
import {
  COUNTERPARTY_VALUES,
  HEAVY_ACTS,
  type HeavyAct,
  type HeavyLineState,
} from "@/lib/legalBody/grantForm";
import { LineProblem } from "../LineProblem";
import { Amount, Reveal, Segments } from "../fields";

/** What stands as it is unless the founder opens it: the heavier acts, who the agent deals with, and
 *  until when. Once something in it is changed it stays in sight. */
export function TheRest({
  permissions,
  onChange,
}: {
  permissions: Permissions;
  onChange: (permissions: Permissions) => void;
}) {
  const [asked, setAsked] = useState(false);
  const left = restIsLeft(permissions);
  const open = asked || !left;
  const firstLine = permissionsProblem(permissions)?.line ?? null;
  const setHeavy = (act: HeavyAct, more: Partial<HeavyLineState>) =>
    onChange({
      ...permissions,
      heavyActs: { ...permissions.heavyActs, [act]: { ...permissions.heavyActs[act], ...more } },
    });

  return (
    <section className="j-rest" aria-label={MAY.rest}>
      <div className="j-rest-head">
        <h2>{MAY.rest}</h2>
        <button
          type="button"
          className="j-quiet"
          aria-expanded={open}
          onClick={() => {
            setAsked(!open);
            if (!left) onChange(leaveRest(permissions));
          }}
        >
          {!open ? MAY.restOpen : left ? MAY.restClose : MAY.restBack}
        </button>
      </div>
      {left && <p className="j-hint">{MAY.restLeft}</p>}
      <Reveal open={open}>
        <section className="j-lines" aria-label={MAY.heavy}>
          <h2>{MAY.heavy}</h2>
          <p className="j-hint">{MAY.heavyLine}</p>
          {HEAVY_ACTS.map((act) => {
            const line = permissions.heavyActs[act];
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
                        invalid={amountIsWrong(line.perAct)}
                      />{" "}
                      {MAY.perAct}
                    </p>
                    <LineProblem permissions={permissions} line={act} />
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
              value={permissions.counterparties}
              onChange={(counterparties) => onChange({ ...permissions, counterparties })}
              first={firstLine === "counterparties"}
            />
            <Reveal open={permissions.counterparties === "active_legal_body"}>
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
              value={permissions.ends}
              onChange={(ends) => onChange({ ...permissions, ends })}
              first={firstLine === "ends" && permissions.ends === ""}
            />
            <Reveal open={permissions.ends === "date"}>
              <LastDay
                typed={permissions.endsOn}
                onChange={(endsOn) => onChange({ ...permissions, endsOn })}
                first={firstLine === "ends" && permissions.ends === "date"}
              />
              <LineProblem permissions={permissions} line="ends" />
              <p className="j-hint">{MAY.endsNote}</p>
            </Reveal>
          </div>
        </section>
      </Reveal>
    </section>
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
