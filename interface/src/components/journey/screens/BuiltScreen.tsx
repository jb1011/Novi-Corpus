import { mayInShort } from "@/lib/journey/card";
import { filedNameOf } from "@/lib/journey/company";
import { ownsCompany } from "@/lib/journey/state";
import { BUILT } from "@/lib/journey/words";
import { Question } from "../Question";
import { Recap, type RecapLine } from "../Recap";
import { SignInIfMissing } from "../SignIn";
import type { JourneyActions } from "../useJourney";

/** The end of the first chapter: what was made, and what the second one asks. */
export function BuiltScreen({ journey }: { journey: JourneyActions }) {
  const { state } = journey;
  const own = ownsCompany(state);
  const [first, second, third] = state.companyNames.map((name) => filedNameOf(name));
  const lines: RecapLine[] = [
    { label: BUILT.lines.name, says: state.agentName.trim(), opens: "name" },
    { label: BUILT.lines.does, says: state.agentDoes.trim(), opens: "does" },
    { label: BUILT.lines.may, says: mayInShort(state.permissions), opens: "may" },
    own
      ? {
          label: BUILT.lines.company,
          says: state.ownCompany.name.trim(),
          more: [BUILT.ownLine(state.ownCompany.number.trim())],
          opens: "ownCompany",
        }
      : {
          label: BUILT.lines.company,
          says: first,
          more: [BUILT.backups(second, third)],
          opens: "companyName",
        },
  ];
  // The checks and the kit are done once, for every company.
  const [check, kit, pay] = BUILT.steps;
  const last = own ? BUILT.ownStep : pay;
  const steps = state.known ? [last] : [check, kit, last];
  return (
    <Question journey={journey}>
      <Recap journey={journey} lines={lines} />
      <SignInIfMissing journey={journey} lead={BUILT.saveLead} />
      <section className="j-next" aria-label={BUILT.next}>
        <h2>{BUILT.next}</h2>
        <ol>
          {steps.map(({ lead, text }) => (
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
