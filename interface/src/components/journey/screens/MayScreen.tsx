import { useId } from "react";
import {
  ACT_GROUPS,
  amountIsWrong,
  limitsToRepeat,
  permissionsProblem,
  repeatLimits,
  takesAmount,
  takesThirtyDays,
  toggleAct,
  type Permissions,
  type PermissionsProblem,
} from "@/lib/journey/permissions";
import { MAY } from "@/lib/journey/words";
import { ABOVE_VALUES, type ActKey, type ActLineState } from "@/lib/legalBody/grantForm";
import { LineProblem } from "../LineProblem";
import { ActSwitch, Amount, Reveal } from "../fields";
import { LockIcon, NarrowIcon, PenIcon, RecordIcon, TickIcon } from "../icons";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";
import { TheRest } from "./TheRest";

/** What the agent may do: each act, and under it, once it is on, its own limit. */
export function MayScreen({ journey }: { journey: JourneyActions }) {
  const { permissions, agentName } = journey.state;
  const change = (value: Permissions) => journey.send({ type: "permissions", value });
  const found = permissionsProblem(permissions);
  const again = limitsToRepeat(permissions);
  const setLine = (act: ActKey, more: Partial<ActLineState>) =>
    change({
      ...permissions,
      acts: { ...permissions.acts, [act]: { ...permissions.acts[act], ...more } },
    });
  return (
    <Question journey={journey}>
      <div className="j-may j-appear">
        {(["work", "spend"] as const).map((group) => (
          <section key={group} className="j-acts" aria-label={MAY.groups[group].title}>
            <h2>{MAY.groups[group].title}</h2>
            {ACT_GROUPS[group].map((act, i) => {
              const line = permissions.acts[act];
              const problem = found?.line === act ? found.problem : null;
              return (
                <div key={act} className="j-act-line" data-on={line.allowed}>
                  <ActSwitch
                    on={line.allowed}
                    title={MAY.names[act]}
                    note={
                      act === "receivePayment" && permissions.acts.issueInvoice.allowed
                        ? MAY.neededForInvoices
                        : MAY.notes[act]
                    }
                    onToggle={() => change(toggleAct(permissions, act))}
                    first={
                      problem === "invoicesNeedPayments" ||
                      (found?.problem === "noAct" && group === "work" && i === 0)
                    }
                  />
                  {takesAmount(act) && (
                    <Reveal open={line.allowed}>
                      <Limit
                        act={act}
                        line={line}
                        problem={problem}
                        onChange={(more) => setLine(act, more)}
                      />
                      <LineProblem permissions={permissions} line={act} />
                      {again?.from === act && (
                        <button
                          type="button"
                          className="j-quiet"
                          onClick={() => change(repeatLimits(permissions, act))}
                        >
                          {MAY.repeat(again.to.length)}
                        </button>
                      )}
                    </Reveal>
                  )}
                </div>
              );
            })}
          </section>
        ))}

        <div className="j-signs">
          <PenIcon />
          <p>
            <span className="j-act-name">{MAY.signs.title}</span>
            <span className="j-act-note">{MAY.signs.line(agentName)}</span>
          </p>
          <span className="j-tag">{MAY.signs.tag}</span>
        </div>

        <TheRest permissions={permissions} onChange={change} />
        <FinePrint agent={agentName} />
      </div>
    </Question>
  );
}

/** The limit of one act, as a picture that is filled in: on the left what the agent does alone, on
 *  the right what is above it. */
function Limit({
  act,
  line,
  problem,
  onChange,
}: {
  act: ActKey;
  line: ActLineState;
  problem: PermissionsProblem | null;
  onChange: (more: Partial<ActLineState>) => void;
}) {
  const id = useId();
  const name = MAY.names[act];
  return (
    <div className="j-limit" role="group" aria-label={MAY.limitOf(name)}>
      <div>
        <span className="j-label">{MAY.alone}</span>
        <div className="j-limit-alone">
          <p>
            {MAY.upTo}{" "}
            <Amount
              label={`${name}: ${MAY.perActLabel}`}
              value={line.perAct}
              onChange={(perAct) => onChange({ perAct })}
              placeholder={MAY.amount}
              first={problem === "perAct" || problem === "tooMuch"}
              invalid={amountIsWrong(line.perAct)}
            />{" "}
            {MAY.perAct}
          </p>
          {takesThirtyDays(act) && (
            <p>
              {MAY.andUpTo}{" "}
              <Amount
                label={`${name}: ${MAY.per30DaysLabel}`}
                value={line.per30Days}
                onChange={(per30Days) => onChange({ per30Days })}
                placeholder={MAY.amount}
                first={problem === "per30Days" || problem === "per30DaysBelowPerAct"}
                invalid={amountIsWrong(line.per30Days) || problem === "per30DaysBelowPerAct"}
              />{" "}
              {MAY.per30Days}
            </p>
          )}
        </div>
      </div>
      <div>
        <span className="j-label" id={`${id}-above`}>
          {MAY.aboveLead}
        </span>
        <div className="j-limit-above" role="radiogroup" aria-labelledby={`${id}-above`}>
          {ABOVE_VALUES.map((value, i) => (
            <label key={value} data-above={value} data-on={line.above === value}>
              <input
                type="radio"
                name={id}
                data-first={(problem === "above" && i === 0) || undefined}
                checked={line.above === value}
                onChange={() => onChange({ above: value })}
              />
              <span>{MAY.above[value]}</span>
              {line.above === value && <TickIcon size={14} />}
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The things that are true whatever the founder chooses. */
function FinePrint({ agent }: { agent: string }) {
  return (
    <ul className="j-fine">
      <li>
        <LockIcon open={false} size={18} />
        <strong>{MAY.onlyYou(agent)}</strong>
      </li>
      <li>
        <NarrowIcon />
        {MAY.narrow}
      </li>
      <li>
        <RecordIcon />
        <span>
          {MAY.declared} {MAY.usdc}
        </span>
      </li>
    </ul>
  );
}
