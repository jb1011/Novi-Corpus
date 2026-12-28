import { isDone, screenIndex } from "@/lib/journey/steps";
import { PREVIEW } from "@/lib/journey/words";
import { TickIcon } from "../icons";
import { Question } from "../Question";
import type { JourneyActions } from "../useJourney";

/** The round of work that draws a screen. */
const roundOf = (index: number): number =>
  index <= screenIndex("built") ? 2 : index <= screenIndex("receipt") ? 3 : 4;

/** A screen that is not drawn yet: its question, its place on the path and its lock are real. */
export function EmptyScreen({ journey }: { journey: JourneyActions }) {
  const { state, busy, paymentFailed } = journey;
  const answered = isDone(state, state.screen);
  return (
    <Question journey={journey}>
      <div className="j-empty">
        <p>
          <strong>{PREVIEW.emptyTitle}</strong>
        </p>
        <p className="j-hint">{PREVIEW.emptyLine(roundOf(screenIndex(state.screen)))}</p>
        {answered ? (
          <p className="j-empty-done">
            <TickIcon size={15} />
            {PREVIEW.sampleDone}
          </p>
        ) : (
          <button
            type="button"
            className="j-ghost"
            aria-busy={busy}
            disabled={busy}
            onClick={journey.giveSample}
          >
            {busy && <span className="j-spin" aria-hidden="true" />}
            {busy ? PREVIEW.sampleBusy : PREVIEW.sample}
          </button>
        )}
        {paymentFailed && (
          <p className="j-problem" role="alert">
            {PREVIEW.paymentFailed}
          </p>
        )}
      </div>
    </Question>
  );
}
