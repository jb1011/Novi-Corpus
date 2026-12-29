"use client";

import { useRef, useState } from "react";
import { nameProblems } from "@/lib/journey/company";
import { EASE_OUT, MOTION, prefersStill } from "@/lib/journey/motion";
import { COMPANY, LOCKS } from "@/lib/journey/words";
import { UpIcon } from "../icons";
import { Question, type Act } from "../Question";
import type { JourneyActions } from "../useJourney";
import { RefusedNames } from "./WaitScreen";

type Names = readonly [string, string, string];

/** The most a name can be typed. The limit itself is checked, and said, before this. */
const TYPED_MAX = 160;

/** The name wanted is written as large as its length allows, so that it can be read whole. */
const sizeOf = (name: string): "large" | "middle" | "small" =>
  name.length <= 20 ? "large" : name.length <= 32 ? "middle" : "small";

/** Three names in order of preference: the one wanted, written large, and the two behind it. */
export function CompanyNameScreen({ journey }: { journey: JourneyActions }) {
  const { companyNames: names, refusedNames, filing, way } = journey.state;
  const problems = nameProblems(names, refusedNames);
  const firstOpen = problems.findIndex((problem) => problem !== null);
  const [sending, setSending] = useState(false);
  const refused = filing === "refused";
  const missing = firstOpen === -1 ? null : problems[firstOpen];

  /** Wyoming refused the three before these. They go to it at once, and nothing is paid again. */
  const act: Act | undefined = refused
    ? {
        label: sending ? COMPANY.sendingNames : COMPANY.sendNames,
        busy: sending,
        lock: missing && LOCKS.companyName[missing](firstOpen),
        run: () => {
          setSending(true);
          void journey.after(journey.server.fileAgain(names), () => {
            setSending(false);
            journey.send({ type: "namesSent" });
          });
        },
      }
    : undefined;
  const rows = useRef<(HTMLElement | null)[]>([]);

  const send = (value: Names) => journey.send({ type: "companyNames", value });
  const write = (at: number, typed: string) =>
    send(names.map((name, i) => (i === at ? typed : name)) as unknown as Names);

  /** The name takes the place of the one before it, and each moves to where it now is. */
  function prefer(at: number) {
    const next: [string, string, string] = [...names];
    [next[at - 1], next[at]] = [next[at], next[at - 1]];
    const was = [at - 1, at].map((i) => rows.current[i]?.getBoundingClientRect().top ?? 0);
    send(next);
    if (prefersStill()) return;
    const distance = Math.min(was[1] - was[0], 90);
    [distance, -distance].forEach((from, i) =>
      rows.current[at - 1 + i]?.animate(
        [
          { transform: `translateY(${from}px)`, opacity: 0.2 },
          { transform: "none", opacity: 1 },
        ],
        { duration: MOTION.arrive, easing: EASE_OUT },
      ),
    );
  }

  const field = (at: number) => {
    const placeholder = at === 0 ? COMPANY.firstPlaceholder : COMPANY.backupPlaceholder;
    const problem = problems[at];
    const wrong = names[at].trim() !== "" && problem !== null;
    const label = at === 0 ? COMPANY.firstLabel : COMPANY.backupLabels[at];
    return (
      <div className="j-company" data-at={at} data-size={at === 0 ? sizeOf(names[0]) : undefined}>
        {at > 0 && <span className="j-label">{label}</span>}
        <div className="j-company-line">
          <span
            className="j-company-name"
            ref={(row) => {
              rows.current[at] = row;
            }}
          >
            <span className="j-fit" data-words={names[at] || placeholder}>
              <input
                type="text"
                size={1}
                data-first={at === Math.max(firstOpen, 0) || undefined}
                aria-label={label}
                aria-invalid={wrong || undefined}
                aria-describedby={wrong ? `j-name-problem-${at}` : undefined}
                placeholder={placeholder}
                value={names[at]}
                maxLength={TYPED_MAX}
                autoComplete="off"
                autoCapitalize="words"
                spellCheck={false}
                onChange={(event) => write(at, event.target.value)}
              />
            </span>{" "}
            <span className="j-company-ending">{COMPANY.ending}</span>
          </span>
          {at > 0 && (
            <button
              type="button"
              className="j-prefer"
              disabled={names[at].trim() === ""}
              aria-label={COMPANY.prefer(names[at].trim())}
              title={COMPANY.prefer(names[at].trim())}
              onClick={() => prefer(at)}
            >
              <UpIcon />
            </button>
          )}
          <span className="j-write-line" aria-hidden="true" />
        </div>
        {wrong && (
          <p id={`j-name-problem-${at}`} className="j-problem">
            {LOCKS.companyName[problem](at)}
          </p>
        )}
      </div>
    );
  };

  return (
    <Question journey={journey} act={act}>
      {refused && <RefusedNames names={refusedNames} />}
      {field(0)}
      <p className="j-hint">{COMPANY.endingNote}</p>
      <section className="j-backups" aria-label={COMPANY.backups}>
        <h2>{COMPANY.backups}</h2>
        {field(1)}
        {field(2)}
      </section>
      {way === "companyFirst" && !refused && (
        <button
          type="button"
          className="j-quiet"
          onClick={() => journey.send({ type: "way", value: "agentFirst" })}
        >
          {COMPANY.startWithAgent}
        </button>
      )}
    </Question>
  );
}
