import type { CSSProperties } from "react";
import type { JourneyState, Screen } from "@/lib/journey/state";
import { chapterOf, pathOf, type PathStep } from "@/lib/journey/steps";
import { PATH } from "@/lib/journey/words";
import { ChevronIcon, TickIcon } from "./icons";
import { Sheet } from "./Sheet";

function noteOf({ step, state, current }: PathStep, saved: boolean): string {
  if (state.kind === "waiting") return PATH.waiting[state.on];
  if (state.kind === "todo" && state.because) return PATH.because[state.because];
  if (current) return PATH.now;
  if (state.kind === "done") return (step === "agent" || step === "yourCompany") && !saved ? PATH.notSaved : PATH.done;
  if (state.kind === "notYet") return PATH.after[state.after];
  return PATH.todo;
}

/** The chapters of the way the founder is on, and their steps. The line between two steps fills by
 *  the questions that are answered. */
export function Path({ state, onOpen }: { state: JourneyState; onOpen: (screen: Screen) => void }) {
  return (
    <ol className="j-path">
      {pathOf(state).map(({ chapter, steps, done }, i) => (
        <li key={chapter} className="j-chapter" data-done={done === steps.length}>
          <div className="j-chapter-head">
            <span>
              {i + 1}. {PATH.chapters[chapter]}
            </span>
            <span className="j-hint">{PATH.count(done, steps.length)}</span>
          </div>
          <ol>
            {steps.map((step) => (
              <li
                key={step.step}
                className="j-step"
                data-kind={step.state.kind}
                data-again={(step.state.kind === "todo" && step.state.because) || undefined}
                data-current={step.current}
                style={{ "--share": step.share } as CSSProperties}
              >
                <button
                  type="button"
                  data-goes
                  disabled={step.opens === null}
                  aria-current={step.current ? "step" : undefined}
                  onClick={() => step.opens !== null && onOpen(step.opens)}
                >
                  <span className="j-node">
                    {step.state.kind === "done" && <TickIcon size={11} />}
                  </span>
                  <span>
                    <span className="j-step-name">{PATH.steps[step.step]}</span>
                    <span className="j-step-note">{noteOf(step, state.account !== null)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ol>
  );
}

/** The path folded into one line, where the page has no room for it. */
export function FoldedPath({
  state,
  onOpen,
}: {
  state: JourneyState;
  onOpen: (screen: Screen) => void;
}) {
  const path = pathOf(state);
  const chapter = chapterOf(state);
  const at = path.findIndex((each) => each.chapter === chapter);
  return (
    <Sheet
      side="top"
      label={PATH.heading}
      openLabel={PATH.open}
      closeLabel={PATH.close}
      className="j-folded"
      trigger={
        <>
          <span className="j-folded-text">
            {PATH.folded(at + 1, path.length, PATH.chapters[chapter])}
          </span>
          <span className="j-folded-bars" aria-hidden="true">
            {path.flatMap(({ steps }) =>
              steps.map(({ step, share, current }) => (
                <span
                  key={step}
                  data-current={current}
                  style={{ "--share": share } as CSSProperties}
                />
              )),
            )}
          </span>
          <ChevronIcon />
        </>
      }
    >
      <Path state={state} onOpen={onOpen} />
    </Sheet>
  );
}
