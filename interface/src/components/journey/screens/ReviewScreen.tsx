"use client";

import { useState } from "react";
import { mayInShort } from "@/lib/journey/card";
import { filedNameOf } from "@/lib/journey/company";
import { NO_ANSWER, socialSecurityProblem } from "@/lib/journey/contact";
import { draftOf } from "@/lib/journey/server";
import { PAY_METHODS } from "@/lib/journey/state";
import { charterIsRead } from "@/lib/journey/steps";
import { ARRIVE, BUILT, LOCKS, NAV, PATH, PRICE, REVIEW, TAX_NUMBER } from "@/lib/journey/words";
import { placeInWords } from "@/lib/legalBody/residence";
import { BankCardIcon, TickIcon, WalletIcon } from "../icons";
import { Question, type Act } from "../Question";
import { Recap, type RecapLine } from "../Recap";
import { SocialSecurity } from "../SocialSecurity";
import { ToRead } from "../ToRead";
import { useFounder } from "../useAnswer";
import type { JourneyActions } from "../useJourney";

const METHOD_ICONS = { card: BankCardIcon, usdc: WalletIcon };

/** The founder's own line of a review: what we know of them, said back. */
export function useFounderLine({ server }: JourneyActions): RecapLine {
  const founder = useFounder(server);
  return {
    label: REVIEW.lines.you,
    says: founder?.name ?? REVIEW.person,
    more: [
      founder?.place ? REVIEW.place(placeInWords(founder.place.country, founder.place.region)) : "",
      founder?.email ? REVIEW.email(founder.email) : "",
      REVIEW.kit,
    ],
    opens: "person",
  };
}

/** Everything the founder said, the one long text, the price and how they pay. Nothing moves here. */
export function ReviewScreen({ journey }: { journey: JourneyActions }) {
  const { state, server } = journey;
  const founder = useFounderLine(journey);
  const alone = state.way === "companyFirst";
  const [first, second, third] = state.companyNames.map((name) => filedNameOf(name));
  const read = charterIsRead(state);
  /** The number is here and nowhere else, until the button sends it. */
  const [number, setNumber] = useState(NO_ANSWER);
  const [sending, setSending] = useState(false);
  const asked = state.taxNumber === "asked";
  const missing = asked ? socialSecurityProblem(number) : null;

  /** Sends the number, or the founder's word that they prefer not to give it, and goes on. */
  function goOn() {
    if (number.gives === "no") {
      journey.send({ type: "taxNumber", value: "declined" });
      journey.next();
      return;
    }
    setSending(true);
    void journey.after(server.keepSocialSecurity(number.number), () => {
      journey.send({ type: "taxNumber", value: "given" });
      journey.next();
    });
  }
  const act: Act | undefined =
    !asked || !read
      ? undefined
      : {
          label: sending ? TAX_NUMBER.sending : NAV.nextOn.review!,
          busy: sending,
          lock:
            missing !== null
              ? LOCKS.number[missing]
              : state.payMethod === null
                ? LOCKS.payMethod
                : null,
          run: goOn,
        };
  const agent: RecapLine = {
    label: REVIEW.lines.agent,
    says: state.agentName.trim(),
    more: [`${state.agentDoes.trim()}.`, `${mayInShort(state.permissions)}.`],
    opens: "name",
  };
  const company: RecapLine = {
    label: alone ? PATH.steps.yourCompany : REVIEW.lines.company,
    says: first,
    more: [
      `${BUILT.backups(second, third)}.`,
      `${state.companyPurpose.trim()}. ${state.companyIndustry}.`,
    ],
    opens: "companyName",
  };

  return (
    <Question journey={journey} act={act}>
      <Recap journey={journey} lines={alone ? [company, founder] : [agent, company, founder]} />
      {alone && <p className="j-note">{REVIEW.noAgent}</p>}

      <ToRead
        title={REVIEW.charter}
        note={REVIEW.charterNote}
        read={read}
        says={REVIEW.read}
        open={REVIEW.open}
        again={REVIEW.readAgain}
        confirm={REVIEW.confirm}
        first={!read}
        serve={() => server.readCharterPreview(draftOf(state))}
        onRead={() => journey.send({ type: "charterRead" })}
      >
        {alone && <p className="j-hint">{REVIEW.charterNoAgent}</p>}
        {state.charterReadOf !== null && !read && <p>{REVIEW.charterChanged}</p>}
      </ToRead>

      {(asked || state.taxNumber === "given" || state.taxNumber === "declined") && (
        <section className="j-tax" aria-label={TAX_NUMBER.title}>
          <h2>{TAX_NUMBER.title}</h2>
          <p>{TAX_NUMBER.note}</p>
          {asked ? (
            <SocialSecurity
              answer={number}
              first={read && missing !== null}
              busy={sending}
              onChange={setNumber}
            />
          ) : (
            <p className="j-chosen">
              <strong>{state.taxNumber === "given" ? TAX_NUMBER.given : TAX_NUMBER.declined}</strong>
              <button
                type="button"
                className="j-quiet"
                aria-label={`${TAX_NUMBER.change}: ${TAX_NUMBER.title}`}
                onClick={() => journey.send({ type: "taxNumber", value: "asked" })}
              >
                {TAX_NUMBER.change}
              </button>
            </p>
          )}
        </section>
      )}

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
                  data-first={(read && missing === null && i === 0) || undefined}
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
