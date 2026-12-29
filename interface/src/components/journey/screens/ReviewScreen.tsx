"use client";

import { mayInShort } from "@/lib/journey/card";
import { filedNameOf } from "@/lib/journey/company";
import { draftOf } from "@/lib/journey/server";
import { PAY_METHODS, type Screen } from "@/lib/journey/state";
import { charterIsRead } from "@/lib/journey/steps";
import { ARRIVE, BUILT, PRICE, REVIEW } from "@/lib/journey/words";
import { placeInWords } from "@/lib/legalBody/residence";
import { BankCardIcon, RecordIcon, TickIcon, WalletIcon } from "../icons";
import { Question } from "../Question";
import { Reader } from "../Reader";
import { useFounder } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

const METHOD_ICONS = { card: BankCardIcon, usdc: WalletIcon };

/** Everything the founder said, the one long text, the price and how they pay. Nothing moves here. */
export function ReviewScreen({ journey }: { journey: JourneyActions }) {
  const { state, server } = journey;
  const founder = useFounder(server);
  const [first, second, third] = state.companyNames.map((name) => filedNameOf(name));
  const read = charterIsRead(state);
  const lines: { line: keyof typeof REVIEW.lines; says: string; more: string[]; opens: Screen }[] = [
    {
      line: "agent",
      says: state.agentName.trim(),
      more: [`${state.agentDoes.trim()}.`, `${mayInShort(state.permissions)}.`],
      opens: "name",
    },
    {
      line: "company",
      says: first,
      more: [`${BUILT.backups(second, third)}.`, `${state.companyPurpose.trim()}. ${state.companyIndustry}.`],
      opens: "companyName",
    },
    {
      line: "you",
      says: founder?.name ?? REVIEW.person,
      more: [
        founder?.place ? REVIEW.place(placeInWords(founder.place.country, founder.place.region)) : "",
        founder?.email ? REVIEW.email(founder.email) : "",
        REVIEW.kit,
      ],
      opens: "person",
    },
  ];

  return (
    <Question journey={journey}>
      <ul className="j-recap">
        {lines.map(({ line, says, more, opens }) => (
          <li key={line}>
            <span className="j-dot">
              <TickIcon size={14} />
            </span>
            <span className="j-label">{REVIEW.lines[line]}</span>
            <span className="j-recap-says">
              {says}
              {more.filter(Boolean).map((text) => (
                <span key={text} className="j-hint">
                  {text}
                </span>
              ))}
            </span>
            <button
              type="button"
              className="j-quiet"
              aria-label={BUILT.change(REVIEW.lines[line])}
              onClick={() => journey.go(opens)}
            >
              {BUILT.changeShort}
            </button>
          </li>
        ))}
      </ul>

      <section className="j-charter" data-read={read}>
        <span className="j-charter-icon">{read ? <TickIcon size={22} /> : <RecordIcon size={26} />}</span>
        <div>
          <h2>{REVIEW.charter}</h2>
          <p className="j-hint">{REVIEW.charterNote}</p>
          {state.charterReadOf !== null && !read && <p>{REVIEW.charterChanged}</p>}
          {read && (
            <p>
              <strong>{REVIEW.read}</strong>
            </p>
          )}
          <Reader
            label={read ? REVIEW.readAgain : REVIEW.open}
            title={REVIEW.charter}
            first={!read}
            read={() => server.readCharterPreview(draftOf(state))}
            confirm={REVIEW.confirm}
            onConfirm={() => journey.send({ type: "charterRead" })}
          />
        </div>
      </section>

      <section className="j-price">
        <h2>{REVIEW.price}</h2>
        <p className="j-price-number">{PRICE}</p>
        <p>{ARRIVE.yearly}</p>
        <p className="j-note">{REVIEW.final}</p>
      </section>

      <section>
        <h2 id="j-method">{REVIEW.method}</h2>
        <div className="j-choices j-methods" role="radiogroup" aria-labelledby="j-method">
          {PAY_METHODS.map((method, i) => {
            const chosen = state.payMethod === method;
            const MethodIcon = METHOD_ICONS[method];
            return (
              <label key={method} className="j-choice" data-on={chosen}>
                <input
                  type="radio"
                  name="j-pay-method"
                  data-first={(read && i === 0) || undefined}
                  checked={chosen}
                  onChange={() => journey.send({ type: "payMethod", value: method })}
                />
                <MethodIcon size={26} />
                <span className="j-choice-title">{REVIEW.methods[method].title}</span>
                <span className="j-choice-line">{REVIEW.methods[method].line}</span>
                <span className="j-choice-tick" aria-hidden="true">
                  {chosen && <TickIcon size={14} />}
                </span>
              </label>
            );
          })}
        </div>
      </section>
    </Question>
  );
}
