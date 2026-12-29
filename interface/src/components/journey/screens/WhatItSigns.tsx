import { groupDigits } from "@/lib/journey/card";
import { signingExamples, type Permissions } from "@/lib/journey/permissions";
import { MAY } from "@/lib/journey/words";
import { CloseIcon, PenIcon, TickIcon } from "../icons";

/** What the agent's signature is worth for the company. Nothing is chosen here: it follows from the
 *  acts above, so it is shown on examples that carry the founder's own amounts. */
export function WhatItSigns({ agent, permissions }: { agent: string; permissions: Permissions }) {
  const { signs } = MAY;
  const { on, notOn } = signingExamples(permissions);
  const amount = on === null ? "" : groupDigits(on.perAct);
  const lines = [
    {
      kind: "counts",
      icon: <TickIcon size={14} />,
      what: on === null ? signs.within : signs.upTo(signs.one[on.act], amount),
      says: signs.counts,
    },
    {
      kind: on?.above === "not_allowed" ? "not" : "beside",
      icon: on?.above === "not_allowed" ? <CloseIcon size={14} /> : <PenIcon size={14} />,
      what: on === null ? signs.beyond : signs.over(signs.one[on.act], amount),
      says:
        on === null
          ? signs.asChosen
          : on.above === "not_allowed"
            ? signs.countsNot
            : signs.countsBeside,
    },
    {
      kind: "not",
      icon: <CloseIcon size={14} />,
      what: on === null || notOn === null ? signs.other : signs.one[notOn],
      says: on === null || notOn === null ? signs.countsNot : signs.notOn,
    },
  ];
  return (
    <section className="j-signs" aria-label={signs.title(agent)}>
      <h2>{signs.title(agent)}</h2>
      <p className="j-hint">{signs.line(agent)}</p>
      <ul>
        {lines.map(({ kind, icon, what, says }, i) => (
          <li key={i} data-kind={kind}>
            <span className="j-signs-mark">{icon}</span>
            <span key={what} className="j-word">
              {what}
            </span>
            <span key={says} className="j-signs-says j-word">
              {says}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
