"use client";

import type { ReactNode } from "react";
import { CheckIcon, cx } from "@/components/onboarding/primitives";

/** The formation rail: heading, numbered steps, and an optional note under them. */
export function FormationRail<P extends string>({
  phases,
  current,
  done,
  onJump,
  heading,
  footer,
  currentTag,
  preview = false,
}: {
  phases: { id: P; label: string }[];
  current: P;
  done: Record<string, boolean>;
  onJump: (phase: P) => void;
  heading: ReactNode;
  footer?: ReactNode;
  currentTag?: ReactNode;
  /** When true, every step opens, including ones the thread has not reached. */
  preview?: boolean;
}) {
  const currentIndex = phases.findIndex((p) => p.id === current);

  return (
    <nav className="frail" aria-label="Setup progress">
      <h2>{heading}</h2>
      <ol>
        {phases.map((p, i) => {
          const isCurrent = p.id === current;
          const isDone = !!done[p.id];
          const isReachable = preview || isDone || i < currentIndex;
          return (
            <li key={p.id}>
              <button
                type="button"
                className={cx(isCurrent && "on", isDone && "done")}
                disabled={!isReachable && !isCurrent}
                onClick={() => {
                  if (isReachable || isCurrent) onJump(p.id);
                }}
              >
                <span className="n">{isDone ? <CheckIcon className="h-3 w-3" /> : i + 1}</span>
                <span>
                  {p.label}
                  {isCurrent && currentTag != null && currentTag !== "" && (
                    <span className="tag">{currentTag}</span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {footer ? <p className="frail-foot">{footer}</p> : null}
    </nav>
  );
}
