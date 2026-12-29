"use client";

import { useId, useLayoutEffect, useMemo, useRef, type PointerEvent } from "react";
import {
  BAND_LINES,
  bandLines,
  between,
  curveData,
  houseLines,
  initialOf,
  pathData,
  ringLines,
  type Line,
} from "@/lib/journey/mark";
import { MOTION, easeOut, prefersStill } from "@/lib/journey/motion";
import type { Chapter } from "@/lib/journey/steps";
import { CourthouseShape } from "./icons";

const WIDTH = 320;
const HEIGHT = 156;
const RING_SCALE = 0.7;

const linesOf = (name: string): Line[] => [...bandLines(name, WIDTH, 116), ...ringLines(name)];
const dataOf = (line: Line, index: number): string => pathData(line, index >= BAND_LINES);

/**
 * The engraved head of the card: the woven band, the agent's mark over it, and its first letter.
 *
 * When the name changes the lines move from the mark that is on screen into the new one, so a name
 * being typed weaves the mark under the founder's eyes. The gradient named `data-foil` is a second
 * inking of the same lines, seen only around the pointer; the card moves it.
 */
export function Engraving({ name, letter, filled }: { name: string; letter: string; filled: boolean }) {
  const id = useId();
  const drawing = useRef<SVGSVGElement>(null);
  const shown = useRef<Line[] | null>(null);
  const target = useMemo(() => linesOf(name), [name]);

  useLayoutEffect(() => {
    const paths = drawing.current?.querySelectorAll<SVGPathElement>("[data-line]");
    if (!paths || prefersStill()) {
      shown.current = target;
      return;
    }
    const from = shown.current ?? linesOf("");
    const start = performance.now();
    let frame = 0;
    const draw = (time: number) => {
      const share = Math.min(1, Math.max(0, time - start) / MOTION.weave);
      const lines = share === 1 ? target : between(from, target, easeOut(share));
      shown.current = lines;
      paths.forEach((path, i) => path.setAttribute("d", dataOf(lines[i], i)));
      if (share < 1) frame = requestAnimationFrame(draw);
    };
    draw(start);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return (
    <svg
      ref={drawing}
      className="j-engraving"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      aria-hidden="true"
      data-filled={filled}
    >
      <defs>
        <g id={`${id}band`}>
          {target.slice(0, BAND_LINES).map((line, i) => (
            <path key={i} data-line d={dataOf(line, i)} />
          ))}
        </g>
        <g id={`${id}ring`}>
          {target.slice(BAND_LINES).map((line, i) => (
            <path key={i} data-line d={dataOf(line, BAND_LINES + i)} />
          ))}
        </g>
        <radialGradient id={`${id}foil`} data-foil gradientUnits="userSpaceOnUse" cx="160" cy="78" r="92">
          <stop offset="0" stopColor="var(--foil-1)" />
          <stop offset=".45" stopColor="var(--foil-2)" />
          <stop offset="1" stopColor="var(--foil-2)" stopOpacity="0" />
        </radialGradient>
        {/* The same light in the ring's own space. */}
        <radialGradient
          id={`${id}foil-ring`}
          data-foil
          href={`#${id}foil`}
          gradientUnits="userSpaceOnUse"
          cx="160"
          cy="78"
          r="92"
          gradientTransform={`scale(${1 / RING_SCALE}) translate(${-WIDTH / 2} ${-HEIGHT / 2})`}
        />
        <linearGradient id={`${id}fade`} x1="0" x2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".15" />
          <stop offset=".17" stopColor="#fff" />
          <stop offset=".285" stopColor="#fff" stopOpacity="0" />
          <stop offset=".715" stopColor="#fff" stopOpacity="0" />
          <stop offset=".83" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity=".15" />
        </linearGradient>
        <mask id={`${id}edges`}>
          <rect width={WIDTH} height={HEIGHT} fill={`url(#${id}fade)`} />
        </mask>
      </defs>
      <g mask={`url(#${id}edges)`} fill="none" strokeWidth=".65">
        <g transform={`translate(0 ${HEIGHT / 2})`}>
          <use href={`#${id}band`} stroke="var(--engrave)" />
        </g>
        <g className="j-foil" transform={`translate(0 ${HEIGHT / 2})`}>
          <use href={`#${id}band`} stroke={`url(#${id}foil)`} />
        </g>
      </g>
      <g transform={`translate(${WIDTH / 2} ${HEIGHT / 2}) scale(${RING_SCALE})`}>
        <g fill="none" strokeWidth="1">
          <use href={`#${id}ring`} stroke="var(--engrave-strong)" />
        </g>
        <circle className="j-heart" r="38" />
        <text className="j-letter" textAnchor="middle" dominantBaseline="central" y="1">
          {letter}
        </text>
      </g>
      <g
        className="j-foil"
        transform={`translate(${WIDTH / 2} ${HEIGHT / 2}) scale(${RING_SCALE})`}
        fill="none"
        strokeWidth="1"
      >
        <use href={`#${id}ring`} stroke={`url(#${id}foil-ring)`} />
      </g>
    </svg>
  );
}

/** The mark alone, small and still: on the strip of the phone. */
export function SmallMark({ name, filled }: { name: string; filled: boolean }) {
  const lines = useMemo(() => ringLines(name).filter((_, i) => i % 2 === 0), [name]);
  return (
    <svg className="j-small-mark" viewBox="-100 -100 200 200" aria-hidden="true" data-filled={filled}>
      <g fill="none" stroke="var(--engrave-strong)" strokeWidth="2.6">
        {lines.map((line, i) => (
          <path key={i} d={pathData(line, true)} />
        ))}
      </g>
      <circle className="j-heart" r="40" />
      <text className="j-letter" textAnchor="middle" dominantBaseline="central" y="2">
        {initialOf(name)}
      </text>
    </svg>
  );
}

/** The rings of the large engraving, in two families that turn against each other. */
const HOUSE = [0, 1].map((family) =>
  houseLines()
    .filter((_, i) => i % 2 === family)
    .map(curveData),
);

function HouseRings() {
  return HOUSE.map((rings, family) => (
    <svg key={family} viewBox="-104 -104 208 208">
      <g fill="none" stroke="currentColor" strokeWidth=".17">
        {rings.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
    </svg>
  ));
}

/**
 * The large engraving behind the card. It turns a notch with each screen, and in between its two
 * families of rings turn slowly against each other, so that the weave opens and closes. Each family
 * is one picture that the browser turns as a whole: nothing is drawn again while it moves.
 *
 * `j-backdrop-light` is the same engraving in the colours of the foil, seen through a round window
 * that follows the pointer (`lightBackdrop`), as on the card.
 */
export function Backdrop({ notch }: { notch: number }) {
  const turned = { rotate: `${notch * 5}deg` };
  return (
    <div className="j-backdrop" aria-hidden="true">
      <div className="j-backdrop-rings" style={turned}>
        <HouseRings />
      </div>
      <div className="j-backdrop-light">
        <div>
          <div className="j-backdrop-rings" style={turned}>
            <HouseRings />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Brings the light of the large engraving under the pointer. */
export function lightBackdrop(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return;
  const backdrop = event.currentTarget.querySelector<HTMLElement>(".j-backdrop");
  const box = backdrop?.getBoundingClientRect();
  if (!backdrop || !box || box.width === 0) return;
  backdrop.style.setProperty("--light-x", `${(event.clientX - box.left).toFixed(0)}px`);
  backdrop.style.setProperty("--light-y", `${(event.clientY - box.top).toFixed(0)}px`);
}

/** What each chapter leaves on the legal body, as three states of one mark: drawn, stamped, sealed. */
const CHAPTER_LINES = ringLines("Novi").map((line) => pathData(line, true));
const STAMPS = [45, 135, 225, 315];

export function ChapterMark({ chapter, number }: { chapter: Chapter; number: number }) {
  return (
    <svg className="j-chapter-mark" data-chapter={chapter} viewBox="-104 -104 208 208" aria-hidden="true">
      {chapter === "life" && <path d={EDGE} className="j-seal-disc" />}
      <g className="j-chapter-ring">
        {CHAPTER_LINES.filter((_, i) => chapter !== "build" || i % 2 === 0).map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
      {chapter === "official" &&
        STAMPS.map((turn) => (
          <g key={turn} transform={`rotate(${turn}) translate(0 -80)`}>
            <circle r="19" className="j-chapter-stamp" />
            <path d="M-7.5 .5l5 5L7.5 -5" transform={`rotate(${-turn})`} className="j-chapter-tick" />
          </g>
        ))}
      <text textAnchor="middle" dominantBaseline="central" y="3">
        {number}
      </text>
    </svg>
  );
}

/** The woven cord from one chapter to the next. */
const CORD = (() => {
  const wave = (turn: number) =>
    `M${Array.from({ length: 161 }, (_, i) => {
      const at = (i / 160) * 400;
      return `${at.toFixed(1)} ${(8 + 5 * Math.sin((at / 25) * Math.PI + turn)).toFixed(2)}`;
    }).join("L")}`;
  return [0, 2.1, 4.2].map(wave);
})();

export function Cord() {
  return (
    <svg className="j-cord" viewBox="0 0 400 16" preserveAspectRatio="xMinYMid slice" aria-hidden="true">
      <g fill="none" stroke="var(--engrave)">
        {CORD.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** The scalloped edge of the seal: a circle of small teeth around 0,0. */
const EDGE = (() => {
  const teeth = 44;
  const steps = teeth * 6;
  return `M${Array.from({ length: steps }, (_, i) => {
    const angle = (Math.PI * 2 * i) / steps;
    const radius = 95 + 3.2 * Math.cos(teeth * angle);
    return `${(radius * Math.cos(angle)).toFixed(1)} ${(radius * Math.sin(angle)).toFixed(1)}`;
  }).join("L")}Z`;
})();

/** The seal of the legal body: the agent's woven ring around our courthouse. An outline until the
 *  server confirms that the legal body exists. */
export function Seal({ name, closed, label }: { name: string; closed: boolean; label: string }) {
  const lines = useMemo(() => ringLines(name), [name]);
  return (
    <span className="j-seal" data-closed={closed} role="img" aria-label={label}>
      <svg viewBox="-100 -100 200 200" aria-hidden="true">
        {closed ? (
          <>
            <path d={EDGE} className="j-seal-disc" />
            <g fill="none" stroke="var(--panel)" strokeWidth="1" opacity=".8" transform="scale(.9)">
              {lines.map((line, i) => (
                <path key={i} d={pathData(line, true)} />
              ))}
            </g>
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
