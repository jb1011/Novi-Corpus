import { useId, useState, type ReactNode } from "react";
import { dayInWords } from "@/lib/journey/card";
import {
  HEAVY_MODES_OFFERED,
  amountIsWrong,
  calendarDay,
  heavierOn,
  permissionsProblem,
  type Permissions,
} from "@/lib/journey/permissions";
import { CARD, MAY } from "@/lib/journey/words";
import {
  COUNTERPARTY_VALUES,
  HEAVY_ACTS,
  type HeavyAct,
  type HeavyLineState,
} from "@/lib/legalBody/grantForm";
import { LineProblem } from "../LineProblem";
import { Amount, Reveal, Segments } from "../fields";

/** The limits and safeguards that start with a value: each says plainly what it is now, and opens
 *  to be changed. */
export function MoreSettings({
  permissions,
  onChange,
}: {
  permissions: Permissions;
  onChange: (permissions: Permissions) => void;
}) {
  const { more } = MAY;
  const line = permissionsProblem(permissions)?.line ?? null;
  const heavier = heavierOn(permissions);
  const heavyLine = HEAVY_ACTS.find((act) => act === line);
  const lastDay = calendarDay(permissions.endsOn);
  const setHeavy = (act: HeavyAct, changed: Partial<HeavyLineState>) =>
    onChange({
      ...permissions,
      heavyActs: {
        ...permissions.heavyActs,
        [act]: { ...permissions.heavyActs[act], ...changed },
      },
    });

  return (
    <section className="j-more" aria-label={more.title}>
      <h2>{more.title}</h2>
      <p className="j-hint">{more.line}</p>
      <Setting
        {...more.heavier}
        now={
          heavier.length === 0
            ? more.noneHeavier
            : heavier.map((act) => CARD.acts[act]).join(", ")
        }
        changed={heavier.length > 0}
        held={heavyLine !== undefined}
      >
        {HEAVY_ACTS.map((act) => {
          const { mode, perAct } = permissions.heavyActs[act];
          return (
            <div key={act} className="j-heavy">
              <span>
                <span className="j-act-name">{MAY.names[act]}</span>
                <span className="j-act-note">{MAY.notes[act]}</span>
              </span>
              <Segments
                legend={MAY.names[act]}
                options={HEAVY_MODES_OFFERED[act].map((value) => ({
                  value,
                  label: MAY.modes[value],
                }))}
                value={mode}
                onChange={(value) => setHeavy(act, { mode: value })}
              />
              {HEAVY_MODES_OFFERED[act].includes("alone") && (
                <Reveal open={mode === "alone"}>
                  <p className="j-sentence">
                    {MAY.upTo}{" "}
                    <Amount
                      label={`${MAY.names[act]}: ${MAY.perActLabel}`}
                      value={perAct}
                      onChange={(value) => setHeavy(act, { perAct: value })}
                      placeholder={MAY.amount}
                      first={line === act}
                      invalid={amountIsWrong(perAct)}
                    />{" "}
                    {MAY.perAct}
                  </p>
                  <LineProblem permissions={permissions} line={act} />
                </Reveal>
              )}
            </div>
          );
        })}
      </Setting>

      <Setting
        {...more.counterparties}
        now={permissions.counterparties === "" ? "" : MAY.counterparties[permissions.counterparties]}
        changed={permissions.counterparties !== "anyone"}
        held={line === "counterparties"}
      >
        <Segments
          legend={more.counterparties.title}
          options={COUNTERPARTY_VALUES.map((value) => ({ value, label: MAY.counterparties[value] }))}
          value={permissions.counterparties}
          onChange={(counterparties) => onChange({ ...permissions, counterparties })}
          first={line === "counterparties"}
        />
        <p className="j-hint">{MAY.counterpartiesNote}</p>
      </Setting>

      <Setting
        {...more.ends}
        now={
          permissions.ends !== "date"
            ? more.noEnd
            : lastDay === null
              ? more.noDay
              : dayInWords(lastDay)
        }
        changed={permissions.ends === "date"}
        held={line === "ends"}
      >
        <Segments
          legend={more.ends.title}
          options={[
            { value: "none", label: MAY.ends.none },
            { value: "date", label: MAY.ends.date },
          ]}
          value={permissions.ends}
          onChange={(ends) => onChange({ ...permissions, ends })}
          first={line === "ends" && permissions.ends === ""}
        />
        <Reveal open={permissions.ends === "date"}>
          <LastDay
            typed={permissions.endsOn}
            onChange={(endsOn) => onChange({ ...permissions, endsOn })}
            first={line === "ends" && permissions.ends === "date"}
          />
          <LineProblem permissions={permissions} line="ends" />
        </Reveal>
        <p className="j-hint">{MAY.endsNote}</p>
      </Setting>
    </section>
  );
}

/** One setting: its name and what it is now, on a line that opens. `held`: something in it is
 *  missing, so it stays open. */
function Setting({
  title,
  note,
  now,
  changed,
  held,
  children,
}: {
  title: string;
  note: string;
  now: string;
  changed: boolean;
  held: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [asked, setAsked] = useState(false);
  const open = asked || held;
  return (
    <div className="j-setting" data-open={open}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setAsked(held || !open)}
      >
        <span>
          <span className="j-act-name">{title}</span>
          <span className="j-act-note">{note}</span>
        </span>
        <span key={now} className="j-setting-now j-word" data-changed={changed}>
          {now}
        </span>
        <span className="j-setting-open" aria-hidden="true">
          {held ? "" : open ? MAY.more.close : MAY.more.change}
        </span>
      </button>
      <div id={id}>
        <Reveal open={open}>{children}</Reveal>
      </div>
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
