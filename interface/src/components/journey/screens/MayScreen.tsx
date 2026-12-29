import {
  ACT_GROUPS,
  AMOUNT_MAX,
  fullFromShort,
  needsPer30Days,
  needsPerAct,
  permissionsProblem,
  toggleAct,
  wholeDollars,
  type Permissions,
  type PermissionsProblem,
} from "@/lib/journey/permissions";
import { groupDigits } from "@/lib/journey/card";
import { MAY } from "@/lib/journey/words";
import { ABOVE_VALUES } from "@/lib/legalBody/grantForm";
import { ActSwitch, Amount, Reveal, Segments, useFocusNext } from "../fields";
import { LockIcon, NarrowIcon, RecordIcon } from "../icons";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";
import { FullForm } from "./FullForm";

export const ABOVE_OPTIONS = ABOVE_VALUES.map((value) => ({ value, label: MAY.above[value] }));

/** An amount that is typed and wrong. One that is still missing is not an error. */
export const isWrong = (typed: string): boolean => {
  const amount = wholeDollars(typed);
  return typed.trim() !== "" && (amount === null || amount > AMOUNT_MAX);
};

export function MayScreen({ journey }: { journey: JourneyActions }) {
  const { permissions, agentName } = journey.state;
  const [form, focusForm] = useFocusNext<HTMLDivElement>();
  const change = (value: Permissions) => journey.send({ type: "permissions", value });
  /** One form gives way to the other: the founder starts at its top. */
  function swap(value: Permissions) {
    change(value);
    focusForm();
    requestAnimationFrame(() => form.current?.scrollIntoView({ block: "start" }));
  }
  return (
    <Question journey={journey}>
      <div ref={form} tabIndex={-1}>
        {permissions.full === null ? (
          <ShortForm
            permissions={permissions}
            onChange={change}
            onFull={() => swap({ ...permissions, full: fullFromShort(permissions) })}
            agent={agentName}
          />
        ) : (
          <FullForm
            permissions={permissions}
            full={permissions.full}
            onChange={change}
            onShort={() => swap({ ...permissions, full: null })}
            agent={agentName}
          />
        )}
      </div>
    </Question>
  );
}

function ShortForm({
  permissions,
  onChange,
  onFull,
  agent,
}: {
  permissions: Permissions;
  onChange: (permissions: Permissions) => void;
  onFull: () => void;
  agent: string;
}) {
  const problem = permissionsProblem(permissions)?.problem ?? null;
  const first = (...problems: PermissionsProblem[]) => problem !== null && problems.includes(problem);
  const spends = needsPer30Days(permissions);
  return (
    <div className="j-may j-appear">
      <div className="j-acts">
        {(["work", "spend"] as const).map((group) => (
          <section key={group} aria-label={MAY.groups[group].title}>
            <h2>{MAY.groups[group].title}</h2>
            {ACT_GROUPS[group].map((act, i) => (
              <ActSwitch
                key={act}
                on={permissions.acts[act]}
                title={MAY.names[act]}
                note={
                  act === "receivePayment" && permissions.acts.issueInvoice
                    ? MAY.neededForInvoices
                    : MAY.notes[act]
                }
                onToggle={() => onChange(toggleAct(permissions, act))}
                first={group === "work" && i === 0 && first("noAct", "invoicesNeedPayments")}
              />
            ))}
            {MAY.groups[group].line && <p className="j-hint">{MAY.groups[group].line}</p>}
          </section>
        ))}
      </div>

      <Reveal open={needsPerAct(permissions)}>
        <section className="j-limits" aria-label={MAY.limits}>
          <p className="j-sentence">
            {MAY.upTo}{" "}
            <Amount
              label={MAY.perActLabel}
              value={permissions.perAct}
              onChange={(perAct) => onChange({ ...permissions, perAct })}
              placeholder={MAY.amount}
              first={first("perAct", "tooMuch")}
              invalid={isWrong(permissions.perAct)}
            />{" "}
            {MAY.perAct(spends)}
          </p>
          <Reveal open={spends}>
            <p className="j-sentence">
              {MAY.andUpTo}{" "}
              <Amount
                label={MAY.per30DaysLabel}
                value={permissions.per30Days}
                onChange={(per30Days) => onChange({ ...permissions, per30Days })}
                placeholder={MAY.amount}
                first={first("per30Days", "per30DaysBelowPerAct")}
                invalid={isWrong(permissions.per30Days) || problem === "per30DaysBelowPerAct"}
              />{" "}
              {MAY.per30Days}
            </p>
          </Reveal>
          <div className="j-above">
            <span>{MAY.aboveLead}</span>
            <Segments
              legend={MAY.aboveLead}
              options={ABOVE_OPTIONS}
              value={permissions.above}
              onChange={(above) => onChange({ ...permissions, above })}
              first={first("above")}
            />
          </div>
          <Scale permissions={permissions} />
          <p className="j-hint">{MAY.usdc}</p>
        </section>
      </Reveal>

      <FinePrint agent={agent} />

      <div className="j-other-form">
        <p className="j-hint">{MAY.shortLeaves}</p>
        <button type="button" className="j-quiet" onClick={onFull}>
          {MAY.openFull}
        </button>
      </div>
    </div>
  );
}

/** The limit as a picture: what the agent does alone, and what is above. It repeats the sentence. */
function Scale({ permissions }: { permissions: Permissions }) {
  const perAct = isWrong(permissions.perAct) ? null : wholeDollars(permissions.perAct);
  return (
    <div className="j-scale" aria-hidden="true" data-above={permissions.above || "open"}>
      <span>
        <strong>{MAY.scale.alone}</strong>
        {perAct === null ? MAY.scale.blank : MAY.scale.upTo(groupDigits(perAct))}
      </span>
      <span key={permissions.above}>
        <strong>{MAY.scale[permissions.above || "open"]}</strong>
      </span>
    </div>
  );
}

/** The three things that are true whatever the founder chooses. */
export function FinePrint({ agent }: { agent: string }) {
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
        {MAY.declared}
      </li>
    </ul>
  );
}
