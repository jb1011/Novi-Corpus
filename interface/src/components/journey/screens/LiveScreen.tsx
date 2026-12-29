"use client";

import { useEffect, useState } from "react";
import { walletProblem } from "@/lib/journey/agent";
import { cardOf } from "@/lib/journey/card";
import { cardFile, cardPicture } from "@/lib/journey/cardPicture";
import { SAMPLE } from "@/lib/journey/samples";
import type { ReadBack } from "@/lib/journey/server";
import { APPROVE, LIVE, LOCKS, PREVIEW, QUESTIONS } from "@/lib/journey/words";
import { Problem } from "../checks";
import { useFocusNext } from "../fields";
import { DownloadIcon, TickIcon } from "../icons";
import { NotYet } from "../NotYet";
import { namesIn } from "../Question";
import { SampleButton } from "../sample";
import { saveFile } from "../saveFile";
import { useApproval } from "../useApproval";
import type { JourneyActions } from "../useJourney";
import { WalletAddress } from "../wallet";

/** The agent has its legal body. The card is on the map now, and beside it is what comes first. */
export function LiveScreen({ journey }: { journey: JourneyActions }) {
  const { state } = journey;
  const names = namesIn(state);

  async function saveCard(page: Element) {
    const picture = await cardPicture(cardOf(state), page);
    if (picture) saveFile(picture, cardFile(state.agentName));
  }

  return (
    <div className="j-live">
      <div className="j-live-head">
        <h1 id="j-question-title" tabIndex={-1}>
          {QUESTIONS.live.title(names)}
        </h1>
        <p className="j-lead">{QUESTIONS.live.line?.(names)}</p>
      </div>
      <div className="j-live-more">
        <PaidTo journey={journey} />
        <Chain journey={journey} />
        <div className="j-live-ways">
          <button
            type="button"
            className="j-ghost"
            onClick={(event) => void saveCard(event.currentTarget.closest(".journey")!)}
          >
            <DownloadIcon />
            {LIVE.image}
          </button>
          <NotYet door="publicRecord" />
          <button type="button" className="j-quiet" onClick={journey.addCompany}>
            {LIVE.addCompany}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The one wallet the agent's invoices are paid to. */
function PaidTo({ journey }: { journey: JourneyActions }) {
  const { state, server } = journey;
  const words = LIVE.paidTo;
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState(false);
  const [writing, setWriting] = useState(false);
  const approval = useApproval(journey);
  const [field, focusField] = useFocusNext<HTMLInputElement>();
  const missing = walletProblem(typed, null);
  const busy = writing || approval.asking;

  function declare() {
    if (busy) return;
    if (missing !== null) {
      setAsked(true);
      field.current?.focus();
      return;
    }
    const wallet = typed.trim();
    approval.approve("paidTo", (signature) => {
      setWriting(true);
      void journey.after(server.declarePaidTo(wallet, signature), () => {
        setWriting(false);
        journey.send({ type: "paidTo", wallet });
      });
    });
  }

  return (
    <section className="j-live-part">
      <h2>{words.title(state.agentName)}</h2>
      <p>{words.note}</p>
      {state.paidTo !== null ? (
        <div className="j-paid" role="status">
          <span className="j-dot">
            <TickIcon size={14} />
          </span>
          <span>{words.done(state.agentName)}</span>
          <WalletAddress address={state.paidTo} />
        </div>
      ) : !open ? (
        <button
          type="button"
          className="j-ink"
          onClick={() => {
            setOpen(true);
            focusField();
          }}
        >
          {words.open}
        </button>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            declare();
          }}
        >
          <label className="j-field j-long-field">
            <span>{words.label}</span>
            <input
              ref={field}
              type="text"
              value={typed}
              placeholder="0x..."
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              readOnly={busy}
              aria-invalid={(asked && missing !== null) || undefined}
              aria-describedby="j-paid-reason"
              onChange={(event) => {
                setTyped(event.target.value);
                setAsked(false);
              }}
            />
          </label>
          <p id="j-paid-reason" className="j-hint" role="status">
            {asked && missing !== null && LOCKS.wallet[missing]}
          </p>
          {approval.closed && <Problem lead={words.closed} note={words.closedNote} />}
          <div className="j-check-ways">
            <button
              type="submit"
              className="j-ink"
              aria-disabled={missing !== null || busy}
              aria-busy={busy || undefined}
            >
              {writing ? APPROVE.writing : approval.label}
            </button>
            <SampleButton onClick={() => setTyped(SAMPLE.paidTo)}>
              {PREVIEW.sampleWallet}
            </SampleButton>
          </div>
        </form>
      )}
    </section>
  );
}

const CHAIN_LINES = ["account", "legalBody", "identity"] as const satisfies readonly (keyof ReadBack)[];

/** What is on the chain, read from it and not from what this page did. */
function Chain({ journey: { server, state } }: { journey: JourneyActions }) {
  const words = LIVE.chain;
  const [times, setTimes] = useState(0);
  const [found, setFound] = useState<{ time: number; read: ReadBack } | null>(null);
  useEffect(() => {
    let on = true;
    void server.readBack().then((read) => {
      if (on) setFound({ time: times, read });
    });
    return () => {
      on = false;
    };
  }, [server, times]);
  const read = found?.time === times ? found.read : null;
  return (
    <section className="j-live-part">
      <div className="j-place-head">
        <h2>{words.title}</h2>
        <button
          type="button"
          className="j-quiet"
          aria-disabled={read === null}
          onClick={() => read !== null && setTimes(times + 1)}
        >
          {words.again}
        </button>
      </div>
      <ul className="j-chain" aria-busy={read === null}>
        {CHAIN_LINES.map((line) => (
          <li key={line} data-done={read?.[line] === true}>
            <span className="j-dot">{read?.[line] && <TickIcon size={14} />}</span>
            <span>
              {words.lines[line](state.agentName)}
              {read?.[line] === false && <span className="j-hint">{words.missing}</span>}
            </span>
          </li>
        ))}
      </ul>
      <p className="j-sr" role="status">
        {read === null ? words.reading : ""}
      </p>
    </section>
  );
}
