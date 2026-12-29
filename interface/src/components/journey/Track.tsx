import type { ReactNode } from "react";
import { Cord } from "./Engraving";
import { CloseIcon, TickIcon } from "./icons";

/** One stage of something that somebody else does. `now`: they are at it. `stopped`: it came back,
 *  and the founder has something to do. */
export type TrackStop = {
  id: string;
  kind: "done" | "now" | "stopped" | "next";
  title: string;
  note: string;
  status?: string;
};

/** The stages of a wait, one after another, with a cord that runs while one of them is at work. */
export function Track({ label, stops }: { label: string; stops: readonly TrackStop[] }): ReactNode {
  return (
    <ol className="j-track" data-stops={stops.length} aria-label={label}>
      {stops.map(({ id, kind, title, note, status }) => (
        <li key={id} data-kind={kind} aria-current={kind === "now" ? "step" : undefined}>
          <span className="j-track-line" aria-hidden="true">
            <span className="j-track-node">
              {kind === "done" && <TickIcon size={13} />}
              {kind === "stopped" && <CloseIcon size={11} />}
            </span>
            {kind === "now" && <Cord />}
          </span>
          <span className="j-track-says">
            <strong>{title}</strong>
            <span>{note}</span>
            {status && <span className="j-status">{status}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
