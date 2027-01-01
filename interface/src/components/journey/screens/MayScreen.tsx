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
import type { ActKey, ActLineState } from "@/lib/legalBody/grantForm";
import { LineProblem } from "../LineProblem";
import { ActSwitch, Amount, Reveal } from "../fields";
import { LockIcon, NarrowIcon, RecordIcon, TickIcon } from "../icons";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";
import { MoreSettings } from "./MoreSettings";
import { WhatItSigns } from "./WhatItSigns";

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

        <MoreSettings permissions={permissions} onChange={change} />
        {/* What the choices above add up to: after all of them, and before what never changes. */}
        <WhatItSigns agent={agentName} permissions={permissions} />
        <FinePrint agent={agentName} />
      </div>
    </Question>
  );
}

/** The limit of one act: what the agent does on its own, as a sentence to fill in, and one box for
 *  what is above it. Unticked, nothing above the limit is allowed; the act's own switch already says
 *  whether it is allowed at all. */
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
  const signed = line.above === "guardian_signature";
  return (
    <div className="j-limit" role="group" aria-label={MAY.limitOf(name)}>
      <div className="j-limit-alone">
        <p>
          {MAY.alone}{" "}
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
      <label className="j-limit-sign" data-on={signed}>
        <input
          type="checkbox"
          data-first={problem === "above" || undefined}
          checked={signed}
          aria-describedby={`${id}-note`}
          onChange={(event) =>
            onChange({ above: event.target.checked ? "guardian_signature" : "not_allowed" })
          }
        />
        <span className="j-box" aria-hidden="true">
          <TickIcon size={12} />
        </span>
        <span>
          <span className="j-limit-sign-says">{MAY.withSignature}</span>
          <span className="j-limit-sign-note" id={`${id}-note`}>
            {MAY.aboveNote[signed ? "guardian_signature" : "not_allowed"]}
          </span>
        </span>
      </label>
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
