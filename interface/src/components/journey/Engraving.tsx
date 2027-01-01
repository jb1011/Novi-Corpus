import type { Chapter } from "@/lib/journey/steps";
import { initialOf } from "@/lib/journey/mark";
import { CourthouseShape } from "./icons";

const WIDTH = 320;
const HEIGHT = 156;
/** The mark sits on a thin rule across the card, with a gap around it. */
const RULE_GAP = 52;

/**
 * The head of the card: the agent's initial in a circle, on a thin rule across the card. An outline
 * while the card is a draft, filled in once there is something to fill it with.
 */
export function Engraving({ letter, filled }: { letter: string; filled: boolean }) {
  const middle = WIDTH / 2;
  const level = HEIGHT / 2;
  return (
    <svg
      className="j-engraving"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      aria-hidden="true"
      data-filled={filled}
    >
      <g className="j-rule">
        <line x1="14" x2={middle - RULE_GAP} y1={level} y2={level} />
        <line x1={middle + RULE_GAP} x2={WIDTH - 14} y1={level} y2={level} />
      </g>
      <g transform={`translate(${middle} ${level}) scale(0.7)`}>
        <circle className="j-ring" r="58" />
        <circle className="j-heart" r="38" />
        <text className="j-letter" textAnchor="middle" dominantBaseline="central" y="1">
          {letter}
        </text>
      </g>
    </svg>
  );
}

/** The mark alone, small: on the strip of the phone, the kit and the map. */
export function SmallMark({ name, filled }: { name: string; filled: boolean }) {
  return (
    <svg className="j-small-mark" viewBox="-46 -46 92 92" aria-hidden="true" data-filled={filled}>
      <circle className="j-ring" r="45" />
      <circle className="j-heart" r="38" />
      <text className="j-letter" textAnchor="middle" dominantBaseline="central" y="2">
        {initialOf(name)}
      </text>
    </svg>
  );
}

/** What each chapter leaves on the legal body: an outline to fill in, the checks passed, the seal. */
export function ChapterMark({ chapter, number }: { chapter: Chapter; number: number }) {
  return (
    <svg className="j-chapter-mark" data-chapter={chapter} viewBox="-50 -50 100 100" aria-hidden="true">
      <circle className="j-chapter-disc" r="46" />
      <text textAnchor="middle" dominantBaseline="central" y="2">
        {number}
      </text>
      {chapter === "official" && (
        <g transform="translate(33 -33)">
          <circle className="j-chapter-stamp" r="15" />
          <path d="M-6 .5l4 4L6 -4.5" className="j-chapter-tick" />
        </g>
      )}
    </svg>
  );
}

/** The line from one chapter, or one stage, to the next. */
export function Cord() {
  return <span className="j-cord" aria-hidden="true" />;
}

/** The seal of the legal body: our courthouse in a circle. An outline until the server confirms that
 *  the legal body exists. */
export function Seal({ closed, label }: { closed: boolean; label: string }) {
  return (
    <span className="j-seal" data-closed={closed} role="img" aria-label={label}>
      <svg viewBox="-100 -100 200 200" aria-hidden="true">
        {closed ? (
          <>
            <circle r="94" className="j-seal-disc" />
            <circle r="80" className="j-seal-ring" />
          </>
        ) : (
          <circle r="92" className="j-seal-place" />
        )}
        <g
          transform="translate(-29 -28) scale(.81) translate(-14.12 -16.42)"
          fill={closed ? "var(--panel)" : "var(--line-2)"}
        >
          <CourthouseShape />
        </g>
      </svg>
    </span>
  );
}
