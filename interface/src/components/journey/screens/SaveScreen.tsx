import { mayWaitToSave } from "@/lib/journey/steps";
import { SAVE } from "@/lib/journey/words";
import { useFocusNext } from "../fields";
import { Question } from "../Question";
import { SignIn } from "../SignIn";
import type { JourneyActions } from "../useJourney";

/** The first save: enough to come back to. A founder who is not ready says "Later", once. */
export function SaveScreen({ journey }: { journey: JourneyActions }) {
  const { account, saveLater, agentName } = journey.state;
  const [note, focusNote] = useFocusNext<HTMLParagraphElement>();
  return (
    <Question journey={journey}>
      <SignIn journey={journey} />
      {account === null &&
        mayWaitToSave(journey.state) &&
        (saveLater ? (
          <p ref={note} className="j-note j-appear" role="status" tabIndex={-1}>
            {SAVE.laterNote(agentName)}
          </p>
        ) : (
          <button
            type="button"
            className="j-quiet j-later"
            onClick={() => {
              journey.send({ type: "saveLater" });
              focusNote();
            }}
          >
            {SAVE.later}
          </button>
        ))}
    </Question>
  );
}
