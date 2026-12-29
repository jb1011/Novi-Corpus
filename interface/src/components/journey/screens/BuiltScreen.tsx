import { groupDigits } from "@/lib/journey/card";
import { filedNameOf } from "@/lib/journey/company";
import {
  actsOn,
  grantOf,
  needsPerAct,
  sharedLimits,
  type Permissions,
} from "@/lib/journey/permissions";
import type { Screen } from "@/lib/journey/state";
import { BUILT } from "@/lib/journey/words";
import { HEAVY_ACTS } from "@/lib/legalBody/grantForm";
import { TickIcon } from "../icons";
import { Question } from "../Question";
import { SignInIfMissing } from "../SignIn";
import type { JourneyActions } from "../useJourney";

function mayInShort(permissions: Permissions): string {
  const grant = grantOf(permissions);
  const heavy = HEAVY_ACTS.filter((act) => grant.heavyActs[act].mode !== "not_allowed");
  const shared = sharedLimits(grant);
  const limits = !needsPerAct(permissions)
    ? ""
    : shared === null
      ? BUILT.mayOwn
      : BUILT.mayUpTo(groupDigits(shared.perAct));
  return `${BUILT.mayCount(actsOn(permissions).length + heavy.length)}${limits}`;
}

/** The end of the first chapter: what was made, and what the second one asks. */
export function BuiltScreen({ journey }: { journey: JourneyActions }) {
  const { state } = journey;
  const [first, second, third] = state.companyNames.map((name) => filedNameOf(name));
  const lines: { line: keyof typeof BUILT.lines; says: string; more?: string; opens: Screen }[] = [
    { line: "name", says: state.agentName.trim(), opens: "name" },
    { line: "does", says: state.agentDoes.trim(), opens: "does" },
    { line: "may", says: mayInShort(state.permissions), opens: "may" },
    { line: "company", says: first, more: BUILT.backups(second, third), opens: "companyName" },
  ];
  return (
    <Question journey={journey}>
      <ul className="j-recap">
        {lines.map(({ line, says, more, opens }) => (
          <li key={line}>
            <span className="j-dot">
              <TickIcon size={14} />
            </span>
            <span className="j-label">{BUILT.lines[line]}</span>
            <span className="j-recap-says">
              {says}
              {more && <span className="j-hint">{more}</span>}
            </span>
            <button
              type="button"
              className="j-quiet"
              aria-label={BUILT.change(BUILT.lines[line])}
              onClick={() => journey.go(opens)}
            >
              {BUILT.changeShort}
            </button>
          </li>
        ))}
      </ul>
      <SignInIfMissing journey={journey} lead={BUILT.saveLead} />
      <section className="j-next" aria-label={BUILT.next}>
        <h2>{BUILT.next}</h2>
        <ol>
          {BUILT.steps.map(({ lead, text }) => (
            <li key={lead}>
              <strong>{lead}</strong>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      </section>
    </Question>
  );
}
