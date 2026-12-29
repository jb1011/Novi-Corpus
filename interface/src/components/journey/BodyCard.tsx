"use client";

import { useState, type PointerEvent, type ReactNode } from "react";
import { cardOf, opensFrom, type Card, type CardLine, type CardMay } from "@/lib/journey/card";
import { initialOf } from "@/lib/journey/mark";
import { ownsCompany, type JourneyState, type Screen } from "@/lib/journey/state";
import { canOpen } from "@/lib/journey/steps";
import { CARD } from "@/lib/journey/words";
import { Engraving, Seal, SmallMark } from "./Engraving";
import { CheckIcon, Courthouse, PenIcon, ShieldIcon, TickIcon } from "./icons";
import { isOpening } from "./Stage";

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
  const opening = isOpening(state.screen);
  const engraved = card.name ?? (opening ? UNNAMED : "");
  const line = (key: CardLine, filled: boolean, children: ReactNode, className = "") => {
    const screen = opensFrom(state, key);
    const goes =
      filled && !opening && card.writing !== key && canOpen(state, screen);
    // The line is the same element whether it can be opened or not: made anew, it would land again.
    // The button is under its words, and a press on them is a press on the line.
    return (
      <div
        className={`j-line ${className}`}
        data-of={key}
        data-writing={card.writing === key}
        data-filled={filled}
        data-goes={goes || undefined}
        onClick={goes ? () => onOpen(screen) : undefined}
      >
        {goes && (
          <button
            type="button"
            className="j-line-open"
            aria-label={CARD.change(CARD.lines[key])}
          />
        )}
        {/* It lands on the card when it is first filled, not at every letter typed. */}
        <span key={filled ? "filled" : "blank"} className="j-line-in">
          {children}
        </span>
      </div>
    );
  };

  return (
    <article
      className="j-card"
      data-still={card.still}
      data-status={card.status}
      aria-label={CARD.heading}
      onPointerMove={card.still || opening ? undefined : leanTowards}
      onPointerLeave={settle}
    >
      <div className="j-card-frame">
        <header className="j-card-top">
          <span className="j-card-kind">
            <Courthouse width="17" height="16" />
            {CARD.title[card.of]}
          </span>
          <span key={card.status} className="j-status">
            {CARD.status[card.status]}
          </span>
        </header>

        {card.of === "agent" ? (
          <>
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
          </>
        ) : (
          <>
            <div className="j-card-place">
              <span>{CARD.noAgent}</span>
              <span className="j-hint">{CARD.noAgentNote}</span>
            </div>
            <div className="j-card-who">
              {line(
                "company",
                card.company !== null,
                <>
                  <span className="j-card-name">{card.company?.name ?? CARD.noCompanyName}</span>
                  {card.company?.number && (
                    <span className="j-card-does">{CARD.filingNumber(card.company.number)}</span>
                  )}
                </>,
              )}
            </div>
          </>
        )}

        <div className="j-card-lines">
          {card.of === "agent" &&
            line(
              "may",
              card.may !== null,
              card.may === null ? (
                <>
                  <span className="j-label">{CARD.lines.may}</span>
                  <span className="j-value">{CARD.blank.may}</span>
                </>
              ) : (
                <MayTable may={card.may} />
              ),
            )}
          {card.of === "agent" &&
            line(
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
          <span>{CARD.foot[card.foot]}</span>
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

/** What the agent may do, as a table: one line an act, its amounts in columns. Each line lands as it
 *  is turned on, and its amounts when its whole limit is given. It is made of spans, because the
 *  line of the card around it is a button. */
function MayTable({ may }: { may: CardMay }) {
  const limited = may.rows.some((row) => row.limited);
  return (
    <span className="j-may-table" data-thirty={may.thirty}>
      <span className="j-may-row j-may-head">
        <span className="j-label">{CARD.lines.may}</span>
        {limited && <span className="j-label">{CARD.perAct}</span>}
        {limited && may.thirty && <span className="j-label">{CARD.per30Days}</span>}
      </span>
      {may.rows.map(({ of, says, limited: takes, perAct, per30Days, words, signed }) => (
        <span key={of} className="j-may-row j-word">
          <span className="j-may-says">
            {says}
            {may.above === "some" && signed && <PenIcon size={13} />}
          </span>
          {words !== null ? (
            <span key={words} className="j-may-words j-word">
              {words}
            </span>
          ) : takes ? (
            <>
              <span key={perAct} className="j-may-amount j-word" data-blank={perAct === null}>
                {perAct}
              </span>
              {per30Days !== null && (
                <span key={`${per30Days} over`} className="j-may-amount j-word">
                  {per30Days}
                </span>
              )}
            </>
          ) : (
            <span className="j-may-amount">
              <TickIcon size={14} />
              <span className="j-sr">{CARD.allowed}</span>
            </span>
          )}
        </span>
      ))}
      {may.above !== null && (
        <span key={may.above} className="j-may-foot j-word">
          {may.above === "some" && <PenIcon size={13} />}
          {CARD.unit} {CARD.above[may.above]}
        </span>
      )}
    </span>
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
export function WhatIsPublic({ state }: { state: JourneyState }) {
  const [open, setOpen] = useState(false);
  const price = state.way === "agentOnly" ? "agent" : ownsCompany(state) ? "own" : "new";
  return (
    <div className="j-public">
      <p className="j-hint">{CARD.price[price]}</p>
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
  const [name, under] =
    card.of === "company"
      ? [card.company?.name ?? CARD.noCompanyName, CARD.noAgent]
      : [card.name ?? CARD.noName, card.company?.name ?? CARD.foot[card.foot]];
  return (
    <>
      <SmallMark name={card.name ?? ""} filled={card.filled} />
      <span className="j-strip-text">
        <span className="j-strip-name">{name}</span>
        <span className="j-hint">{under}</span>
      </span>
      <span key={card.status} className="j-status" data-status={card.status}>
        {CARD.status[card.status]}
      </span>
    </>
  );
}
