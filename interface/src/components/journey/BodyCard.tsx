"use client";

import { useState, type PointerEvent, type ReactNode } from "react";
import { LINE_OPENS, cardOf, type Card, type CardLine } from "@/lib/journey/card";
import { initialOf } from "@/lib/journey/mark";
import type { JourneyState, Screen } from "@/lib/journey/state";
import { canOpen } from "@/lib/journey/steps";
import { CARD } from "@/lib/journey/words";
import { Engraving, Seal, SmallMark } from "./Engraving";
import { CheckIcon, Courthouse, ShieldIcon } from "./icons";

/** The mark on the arrival, before there is a name: any weave, with no letter in it. */
const UNNAMED = "legal body";
/** How far the card leans, in degrees. */
const LEAN = 3.5;

/** Between -1 and 1. */
const held = (n: number): number => Math.max(-1, Math.min(1, n));

/**
 * The card leans towards the pointer, and the engraving takes a second colour around it. On the
 * card itself the lean is measured from its edges; from the page around it, as on the arrival, it
 * is measured across the window.
 */
export function leanTowards(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return;
  const card = event.currentTarget.closest(".j-card") ?? event.currentTarget.querySelector(".j-card");
  if (!(card instanceof HTMLElement)) return;
  const box = card.getBoundingClientRect();
  const over = event.currentTarget === card;
  const x = held((event.clientX - box.left - box.width / 2) / ((over ? box.width : innerWidth) / 2));
  const y = held((event.clientY - box.top - box.height / 2) / ((over ? box.height : innerHeight) / 2));
  card.style.setProperty("--lean-x", `${(-y * LEAN).toFixed(2)}deg`);
  card.style.setProperty("--lean-y", `${(x * LEAN).toFixed(2)}deg`);
  const engraving = card.querySelector<SVGSVGElement>(".j-engraving");
  const head = engraving?.getBoundingClientRect();
  if (!engraving || !head) return;
  const scale = engraving.viewBox.baseVal.width / head.width;
  for (const foil of engraving.querySelectorAll("[data-foil]")) {
    foil.setAttribute("cx", ((event.clientX - head.left) * scale).toFixed(1));
    foil.setAttribute("cy", ((event.clientY - head.top) * scale).toFixed(1));
  }
}

function settle(event: PointerEvent<HTMLElement>) {
  event.currentTarget.style.removeProperty("--lean-x");
  event.currentTarget.style.removeProperty("--lean-y");
}

/** The legal body as it stands. Each line that can still be changed opens its question again. */
export function BodyCard({
  state,
  onOpen,
}: {
  state: JourneyState;
  onOpen: (screen: Screen) => void;
}) {
  const card = cardOf(state);
  const engraved = card.name ?? (state.screen === "arrive" ? UNNAMED : "");
  const line = (key: CardLine, filled: boolean, children: ReactNode, className = "") => {
    const screen = LINE_OPENS[key];
    const props = {
      className: `j-line ${className}`,
      "data-of": key,
      "data-writing": card.writing === key,
      "data-filled": filled,
    };
    const body = (
      // A line lands on the card when it is first filled, not at every letter typed.
      <span key={filled ? "filled" : "blank"} className="j-line-in">
        {children}
      </span>
    );
    return filled && state.screen !== "arrive" && card.writing !== key && canOpen(state, screen) ? (
      <button type="button" data-goes {...props} onClick={() => onOpen(screen)}>
        {body}
        <span className="j-sr">{CARD.change(CARD.lines[key])}</span>
      </button>
    ) : (
      <div {...props}>{body}</div>
    );
  };

  return (
    <article
      className="j-card"
      data-still={card.still}
      data-status={card.status}
      aria-label={CARD.heading}
      onPointerMove={card.still || state.screen === "arrive" ? undefined : leanTowards}
      onPointerLeave={settle}
    >
      <div className="j-card-frame">
        <header className="j-card-top">
          <span className="j-card-kind">
            <Courthouse width="17" height="16" />
            {CARD.title}
          </span>
          <span key={card.status} className="j-status">
            {CARD.status[card.status]}
          </span>
        </header>

        <Engraving name={engraved} letter={initialOf(card.name ?? "")} filled={card.filled} />

        <div className="j-card-who">
          {line(
            "name",
            card.name !== null,
            <span className="j-card-name">{card.name ?? CARD.noName}</span>,
          )}
          {line(
            "does",
            card.does !== null,
            <span className="j-card-does">{card.does ?? CARD.blank.does}</span>,
          )}
        </div>

        <div className="j-card-lines">
          {line(
            "may",
            card.may !== null,
            <>
              <span className="j-label">{CARD.lines.may}</span>
              <span className="j-value">
                {card.may === null
                  ? CARD.blank.may
                  : card.may.acts.map(({ act, says, limit }, i, acts) => (
                      // Each act lands by itself as it is switched on, and its limit when it is whole.
                      <span key={act} className="j-word">
                        {says}
                        {limit && (
                          <span key={limit} className="j-word">
                            {limit}
                          </span>
                        )}
                        {i === acts.length - 1 ? ". " : ", "}
                      </span>
                    ))}
                {card.may?.terms.map((term) => (
                  <span key={term} className="j-word">
                    {term}{" "}
                  </span>
                ))}
              </span>
            </>,
          )}
          {line(
            "company",
            card.company !== null,
            <>
              <span className="j-label">{CARD.lines.company}</span>
              <span className="j-value">{card.company?.name ?? CARD.blank.company}</span>
              {card.company?.number && (
                <span className="j-value-note">{CARD.filingNumber(card.company.number)}</span>
              )}
            </>,
          )}
          {line(
            "guardian",
            card.checks.some(({ passed }) => passed),
            <>
              <span className="j-label">{CARD.lines.guardian}</span>
              <span className="j-value">{card.guardian}</span>
              <Stamps checks={card.checks} />
            </>,
            "j-line-guardian",
          )}
          {line(
            "kit",
            card.kit !== "none",
            <>
              <span className="j-label">{CARD.lines.kit}</span>
              <span className="j-value">{CARD.kit[card.kit]}</span>
              <span className="j-line-icon" data-on={card.kit !== "none"}>
                <ShieldIcon size={20} />
              </span>
            </>,
            "j-line-kit",
          )}
        </div>

        <footer className="j-card-foot">
          <span>{CARD.foot[card.status]}</span>
          <Seal
            name={engraved}
            closed={card.sealed}
            label={card.sealed ? CARD.seal : CARD.sealEmpty}
          />
        </footer>
      </div>
    </article>
  );
}

function Stamps({ checks }: { checks: Card["checks"] }) {
  return (
    <span className="j-stamps">
      {checks.map(({ check, passed }) => (
        <span
          key={check}
          className="j-stamp"
          data-passed={passed}
          role="img"
          title={CARD.checks[check]}
          aria-label={passed ? CARD.checkPassed(CARD.checks[check]) : CARD.checkTodo(CARD.checks[check])}
        >
          <CheckIcon check={check} />
        </span>
      ))}
    </span>
  );
}

/** What anyone will be able to read, under the card. */
export function WhatIsPublic() {
  const [open, setOpen] = useState(false);
  return (
    <div className="j-public">
      <p className="j-hint">{CARD.price}</p>
      <button type="button" className="j-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? CARD.publicClose : CARD.publicOpen}
      </button>
      {open && (
        <dl className="j-public-lines j-appear">
          {CARD.publicLines.map(({ lead, text }) => (
            <div key={lead}>
              <dt>{lead}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** The card folded into a strip, for a phone. */
export function CardStrip({ state }: { state: JourneyState }) {
  const card = cardOf(state);
  return (
    <>
      <SmallMark name={card.name ?? ""} filled={card.filled} />
      <span className="j-strip-text">
        <span className="j-strip-name">{card.name ?? CARD.noName}</span>
        <span className="j-hint">{card.company?.name ?? CARD.foot[card.status]}</span>
      </span>
      <span key={card.status} className="j-status" data-status={card.status}>
        {CARD.status[card.status]}
      </span>
    </>
  );
}
